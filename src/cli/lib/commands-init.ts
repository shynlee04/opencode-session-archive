import { existsSync } from "node:fs"
import path from "node:path"
import {
  NotAGitRepoError,
  ValidationError,
  type CompactionEpochRecord,
  type ExecutionRunRecord,
  type LearnedPatternRecord,
  type RetrospectiveNoteRecord,
  type VerificationReceiptRecord,
  type WorkUnitRecord,
} from "../../core/index.ts"
import {
  exportPortableLayer,
  inspectRepositoryGitIdentity,
  runStageADeterministicScan,
  validateAndIngestStageBMap,
} from "../../git-intel/index.ts"
import {
  checkpointAndClose,
  openControlPlaneStore,
  rebuildControlPlane,
  resolveControlPlaneDbPath,
  resolveHivemindHome,
  writeMarkdownViews,
  type RebuildProjectInput,
} from "../../store/index.ts"
import { discoverDaemon, fetchDaemonApi } from "../../daemon/client.ts"
import {
  closeReadOnlyControlPlane,
  openReadOnlyControlPlane,
  queryHubSnapshot,
} from "../../store/readonly.ts"
import { quiesceLiveDaemon, startDaemonDetached } from "./commands-daemon.ts"
import type { ParsedCliArgs } from "./parse.ts"
import type { CliCommandOutcome } from "./render.ts"

export type { CliCommandOutcome }

export function isPortableEnabled(canonicalRoot: string, explicitFlag: boolean): boolean {
  if (explicitFlag) return true
  const portableDir = path.join(canonicalRoot, ".hivemind")
  return (
    existsSync(path.join(portableDir, "decisions.jsonl")) ||
    existsSync(path.join(portableDir, "patterns.jsonl")) ||
    existsSync(path.join(portableDir, "map.md"))
  )
}

export function refreshProjectViews(
  db: ReturnType<typeof openControlPlaneStore>,
  homeDir: string,
  projectId: string,
  canonicalRoot: string,
  portable: boolean,
): { readonly viewsWritten: readonly string[]; readonly portableExported: boolean } {
  const hub = queryHubSnapshot(db, { projectId })
  if (!hub.project) {
    return { viewsWritten: [], portableExported: false }
  }
  const epochs = db
    .query("SELECT * FROM compaction_epoch WHERE project_id = ? ORDER BY created_at DESC LIMIT 20")
    .all(projectId) as CompactionEpochRecord[]
  const decisions = hub.notes.filter((n) => n.kind === "decision")
  const views = writeMarkdownViews(homeDir, {
    project: hub.project,
    worktrees: hub.worktrees,
    workUnits: hub.workUnits,
    runs: hub.runs,
    epochs,
    patterns: hub.patterns,
    decisions,
    receipts: hub.receipts,
  })

  let portableExported = false
  if (portable) {
    exportPortableLayer({
      repoRoot: canonicalRoot,
      project: hub.project,
      modules: hub.modules,
      decisions,
      patterns: hub.patterns,
      ensureGitattributes: true,
    })
    portableExported = true
  }

  return { viewsWritten: views.filesWritten, portableExported }
}

export async function runInitCommand(args: ParsedCliArgs, homeDirInput?: string): Promise<CliCommandOutcome> {
  const homeDir = resolveHivemindHome(args.hivemindHome ?? homeDirInput)
  // Validate Git repository BEFORE touching control-plane.sqlite or daemon
  const identity = inspectRepositoryGitIdentity(args.repo)
  const dbPath = path.join(homeDir, "control-plane.sqlite")
  const portable = isPortableEnabled(identity.canonicalRoot, args.portable)

  const liveDaemon = await discoverDaemon({ homeDir })
  if (liveDaemon) {
    const res = await fetchDaemonApi<{
      ok: boolean
      project_id: string
      canonical_root: string
      name: string
      head_sha: string | null
      init_stage: string
      worktrees: number
      commits_indexed: number
      modules: number
      cochange_edges: number
      repo_docs: number
      deltas: number
    }>("/api/projects/by-path/init", {
      homeDir,
      method: "POST",
      body: { repo_path: identity.canonicalRoot, portable },
    })
    const summary = {
      ...res,
      portable,
      db_path: dbPath,
      via_daemon: true,
    }
    if (args.json) {
      return { exitCode: 0, stdout: `${JSON.stringify(summary)}\n`, stderr: "" }
    }
    const text = [
      `Initialized ${summary.name} (${summary.project_id}) [daemon]`,
      `HEAD: ${summary.head_sha ?? "unborn"} | Stage: ${summary.init_stage}`,
      `Worktrees: ${summary.worktrees} | Commits: ${summary.commits_indexed} | Modules: ${summary.modules} | Co-change: ${summary.cochange_edges} | Docs: ${summary.repo_docs}`,
    ].join("\n") + "\n"
    return { exitCode: 0, stdout: text, stderr: "" }
  }

  const db = openControlPlaneStore({ dbPath, homeDir })

  try {
    const scan = runStageADeterministicScan({
      repoRoot: identity.canonicalRoot,
      db,
      computeAsyncPatchIds: false,
    })
    const { viewsWritten, portableExported } = refreshProjectViews(
      db,
      homeDir,
      scan.project.project_id,
      identity.canonicalRoot,
      portable,
    )
    const runsBackfilled = (
      db
        .query("SELECT COUNT(*) AS cnt FROM execution_run WHERE project_id = ?")
        .get(scan.project.project_id) as { cnt?: number } | null
    )?.cnt ?? 0

    const summary = {
      ok: true,
      project_id: scan.project.project_id,
      canonical_root: scan.project.canonical_root,
      name: scan.project.name,
      head_sha: scan.project.last_head_sha,
      default_branch: scan.project.default_branch,
      init_stage: scan.project.init_stage,
      worktrees: scan.worktrees.length,
      commits_indexed: scan.commitBatches.length,
      modules: scan.modules.length,
      cochange_edges: scan.cochangeEdges.length,
      repo_docs: scan.docs.length,
      deltas: scan.deltas.length,
      runs_backfilled: Number(runsBackfilled),
      portable: portableExported,
      views_written: viewsWritten.length,
      db_path: dbPath,
      elapsed_ms: Math.round(scan.elapsedMs * 100) / 100,
    }

    if (args.json) {
      return { exitCode: 0, stdout: `${JSON.stringify(summary)}\n`, stderr: "" }
    }
    const text = [
      `Initialized ${summary.name} (${summary.project_id})`,
      `HEAD: ${summary.head_sha ?? "unborn"} (${summary.default_branch})`,
      `Worktrees: ${summary.worktrees} | Commits: ${summary.commits_indexed} | Modules: ${summary.modules} | Co-change: ${summary.cochange_edges} | Docs: ${summary.repo_docs}`,
      `Store: ${summary.db_path} (${summary.elapsed_ms} ms)${summary.portable ? " [portable]" : ""}`,
    ].join("\n") + "\n"
    return { exitCode: 0, stdout: text, stderr: "" }
  } finally {
    checkpointAndClose(db)
  }
}

export async function runRebuildCommand(args: ParsedCliArgs, homeDirInput?: string): Promise<CliCommandOutcome> {
  const homeDir = resolveHivemindHome(args.hivemindHome ?? homeDirInput)
  const dbPath = resolveControlPlaneDbPath(path.join(homeDir, "control-plane.sqlite"))

  const repoRoots = new Set<string>()
  const existingHubByRoot = new Map<string, {
    workUnits: readonly WorkUnitRecord[]
    runs: readonly ExecutionRunRecord[]
    epochs: readonly CompactionEpochRecord[]
    receipts: readonly VerificationReceiptRecord[]
    patterns: readonly LearnedPatternRecord[]
    notes: readonly RetrospectiveNoteRecord[]
  }>()

  const explicitRepo = args.repo !== "." || args.positionals.includes("--repo")
  if (explicitRepo || args.repo !== ".") {
    const id = inspectRepositoryGitIdentity(args.repo)
    repoRoots.add(id.canonicalRoot)
  }

  // Quiesce any live daemon holding daemon.lock / control-plane.sqlite before reading & replacing DB
  const quiesced = await quiesceLiveDaemon(homeDir)
  let daemonRestarted = false

  try {
    if (existsSync(dbPath)) {
      const roDb = openReadOnlyControlPlane(dbPath)
      try {
        if (roDb) {
          const snap = queryHubSnapshot(roDb)
          for (const proj of snap.projects) {
            if (existsSync(proj.canonical_root)) {
              try {
                const id = inspectRepositoryGitIdentity(proj.canonical_root)
                if (args.repo === "." || id.canonicalRoot === [...repoRoots][0]) {
                  repoRoots.add(id.canonicalRoot)
                }
                const projSnap = queryHubSnapshot(roDb, { projectId: proj.project_id })
                const epochs = roDb
                  .query("SELECT * FROM compaction_epoch WHERE project_id = ? ORDER BY created_at DESC")
                  .all(proj.project_id) as CompactionEpochRecord[]
                existingHubByRoot.set(id.canonicalRoot, {
                  workUnits: projSnap.workUnits,
                  runs: projSnap.runs,
                  epochs,
                  receipts: projSnap.receipts,
                  patterns: projSnap.patterns,
                  notes: projSnap.notes,
                })
              } catch {
                // intentional: skip stale project path that is no longer a valid git checkout during rebuild discovery
              }
            }
          }
        }
      } catch {
        // intentional: corrupted existing sqlite db is ignored during disposable rebuild
      } finally {
        closeReadOnlyControlPlane(roDb)
      }
    }

    if (repoRoots.size === 0) {
      // Fall back to cwd as a Git repo; throws NotAGitRepoError outside Git
      const id = inspectRepositoryGitIdentity(args.repo)
      repoRoots.add(id.canonicalRoot)
    }

    const projectInputs: RebuildProjectInput[] = []
    for (const root of repoRoots) {
      const scan = runStageADeterministicScan({ repoRoot: root, computeAsyncPatchIds: false })
      const preserved = existingHubByRoot.get(root)
      projectInputs.push({
        project: scan.project,
        worktrees: scan.worktrees,
        modules: scan.modules,
        docs: scan.docs,
        commitBatches: scan.commitBatches,
        gitFileEvents: scan.fileEvents,
        workingTreeDeltas: scan.deltas,
        cochangeEdges: scan.cochangeEdges,
        workUnits: preserved?.workUnits,
        runs: preserved?.runs,
        compactionEpochs: preserved?.epochs,
        verificationReceipts: preserved?.receipts,
        learnedPatterns: preserved?.patterns,
        retrospectiveNotes: preserved?.notes,
        portableDir: path.join(root, ".hivemind"),
      })
    }

    if (projectInputs.length === 0) {
      throw new NotAGitRepoError(args.repo, "No valid Git repository found for rebuild.")
    }

    const rebuilt = rebuildControlPlane({
      homeDir,
      dbPath,
      projects: projectInputs,
      loadPortable: true,
      writeViews: true,
      replaceExisting: true,
    })

    if (quiesced.wasRunning) {
      await startDaemonDetached(homeDir)
      daemonRestarted = true
    }

    const out = {
      ok: true,
      db_path: rebuilt.dbPath,
      projects_rebuilt: rebuilt.projectsRebuilt,
      decisions_restored: rebuilt.decisionsRestored,
      patterns_restored: rebuilt.patternsRestored,
      fts_indexed: rebuilt.ftsIndexed,
      views_written: rebuilt.viewsWritten.length,
      total_rows: rebuilt.rowCounts.totalRows,
      daemon_restarted: daemonRestarted,
    }

    if (args.json) {
      return { exitCode: 0, stdout: `${JSON.stringify(out)}\n`, stderr: "" }
    }
    return {
      exitCode: 0,
      stdout: `Rebuilt ${out.db_path}: ${out.projects_rebuilt} project(s), ${out.decisions_restored} portable decision(s), ${out.patterns_restored} portable pattern(s), ${out.fts_indexed} FTS rows.${daemonRestarted ? " [daemon restarted]" : ""}\n`,
      stderr: "",
    }
  } catch (err) {
    if (quiesced.wasRunning && !daemonRestarted) {
      try {
        await startDaemonDetached(homeDir)
      } catch {
        // intentional: best-effort daemon restart when rebuild fails
      }
    }
    throw err
  }
}

export async function runIngestMapCommand(
  args: ParsedCliArgs,
  stdinText: string | undefined,
  homeDirInput?: string,
): Promise<CliCommandOutcome> {
  const homeDir = resolveHivemindHome(args.hivemindHome ?? homeDirInput)
  const identity = inspectRepositoryGitIdentity(args.repo)

  let rawInput = args.payload ?? stdinText ?? ""
  if (!rawInput && args.stdin) {
    rawInput = await new Response(Bun.stdin.stream()).text()
  }
  if (!rawInput.trim()) {
    throw new ValidationError("ingest-map requires Stage B JSON via --stdin or --payload", "stdin")
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawInput)
  } catch (err) {
    throw new ValidationError(
      `Invalid Stage B JSON: ${err instanceof Error ? err.message : String(err)}`,
      "stdin",
    )
  }

  // Pre-validate against live Git before quiescing daemon or opening/mutating control-plane.sqlite
  validateAndIngestStageBMap(identity.canonicalRoot, parsed)

  // Coordinate single-writer WAL custody if a live daemon holds control-plane.sqlite
  const quiesced = await quiesceLiveDaemon(homeDir)
  let daemonRestarted = false

  try {
    const db = openControlPlaneStore({ homeDir })
    let result: ReturnType<typeof validateAndIngestStageBMap>
    try {
      result = validateAndIngestStageBMap(identity.canonicalRoot, parsed, { db })
      const portable = isPortableEnabled(identity.canonicalRoot, args.portable)
      refreshProjectViews(db, homeDir, result.projectId, identity.canonicalRoot, portable)
    } finally {
      checkpointAndClose(db)
    }

    if (quiesced.wasRunning) {
      await startDaemonDetached(homeDir)
      daemonRestarted = true
    }

    const out = {
      ok: true,
      project_id: result.projectId,
      modules_updated: result.modulesUpdated,
      docs_updated: result.docsUpdated,
      decisions_recorded: result.decisionsRecorded,
      base_commit_sha: result.baseCommitSha,
      ...(daemonRestarted ? { daemon_restarted: true } : {}),
    }
    if (args.json) {
      return { exitCode: 0, stdout: `${JSON.stringify(out)}\n`, stderr: "" }
    }
    return {
      exitCode: 0,
      stdout: `Ingested Stage B map for ${out.project_id}: ${out.modules_updated} modules, ${out.decisions_recorded} decisions (HEAD ${out.base_commit_sha ?? "unborn"}).\n`,
      stderr: "",
    }
  } catch (err) {
    if (quiesced.wasRunning && !daemonRestarted) {
      try {
        await startDaemonDetached(homeDir)
      } catch {
        // intentional: best-effort daemon restart when ingest-map fails
      }
    }
    throw err
  }
}
