import { existsSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import {
  NotAGitRepoError,
  ValidationError,
  type CompactionEpochRecord,
  type ExecutionRunRecord,
  type ForeignRunLinkRecord,
  type GraphEdgeRecord,
  type LearnedPatternRecord,
  type ModuleNodeRecord,
  type ProjectInitStage,
  type ProjectRecord,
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
  defaultOpenCodeDbPath,
  defaultT3StateDbPath,
  observeAntigravitySources,
  observeOpenCodeDb,
  observeT3CodeDb,
  safeRealpath,
  type StewardBindingLink,
} from "../../observers/index.ts"
import {
  checkpointAndClose,
  openControlPlaneStore,
  rebuildControlPlane,
  resolveControlPlaneDbPath,
  resolveHivemindHome,
  writeMarkdownViews,
  type RebuildObserverData,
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
    foreignRunLinks: hub.foreignRunLinks,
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

  const liveDaemon = await discoverDaemon({ homeDir, timeoutMs: 1000 })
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

function collectRebuildObserverRows(
  projectInputs: readonly RebuildProjectInput[],
  userHomeOverride?: string,
): RebuildObserverData {
  if (process.env.HIVEMIND_SKIP_HOST_OBSERVERS === "1" || projectInputs.length === 0) {
    return {}
  }

  const userHome = userHomeOverride?.trim() || process.env.HOME?.trim() || homedir()
  const projectIdsByRoot = new Map<string, string>()
  const headShaByProjectId = new Map<string, string | null>()
  for (const input of projectInputs) {
    projectIdsByRoot.set(input.project.canonical_root, input.project.project_id)
    const real = safeRealpath(input.project.canonical_root)
    if (real && real !== input.project.canonical_root) {
      projectIdsByRoot.set(real, input.project.project_id)
    }
    headShaByProjectId.set(input.project.project_id, input.project.last_head_sha ?? null)
  }

  const runs: ExecutionRunRecord[] = []
  const foreignRunLinks: ForeignRunLinkRecord[] = []
  const compactionEpochs: CompactionEpochRecord[] = []
  const graphEdges: GraphEdgeRecord[] = []
  let stewardBindings: readonly StewardBindingLink[] = []

  try {
    const ocDbPath = defaultOpenCodeDbPath(userHome)
    if (existsSync(ocDbPath)) {
      const oc = observeOpenCodeDb(ocDbPath, {
        projectIdsByRoot,
        headShaByProjectId,
        includeRawKv: false,
      })
      if (oc.exists) {
        runs.push(...oc.runs)
        foreignRunLinks.push(...oc.foreignRunLinks)
        compactionEpochs.push(...oc.compactionEpochs)
        graphEdges.push(...oc.graphEdges)
        stewardBindings = oc.stewardBindings
      }
    }
  } catch {
    // intentional: fail-soft on unavailable or unreadable host OpenCode DB during rebuild
  }

  try {
    const agy = observeAntigravitySources({
      homeDir: userHome,
      projectIdsByRoot,
      headShaByProjectId,
      stewardBindings,
    })
    runs.push(...agy.runs)
    foreignRunLinks.push(...agy.foreignRunLinks)
    compactionEpochs.push(...agy.compactionEpochs)
    graphEdges.push(...agy.graphEdges)
  } catch {
    // intentional: fail-soft on unavailable or unreadable Antigravity roots during rebuild
  }

  try {
    const t3Path = defaultT3StateDbPath(userHome)
    if (existsSync(t3Path)) {
      const t3 = observeT3CodeDb(t3Path, {
        projectIdsByRoot,
        headShaByProjectId,
        includeBatch: false,
      })
      if (t3.exists) {
        runs.push(...t3.runs)
        foreignRunLinks.push(...t3.foreignRunLinks)
        compactionEpochs.push(...t3.compactionEpochs)
        graphEdges.push(...t3.graphEdges)
      }
    }
  } catch {
    // intentional: fail-soft on unavailable or unreadable T3 state DB during rebuild
  }

  return { runs, foreignRunLinks, compactionEpochs, graphEdges }
}

function mergePreservedEnrichedModules(
  scannedModules: readonly ModuleNodeRecord[],
  enrichedModules: readonly ModuleNodeRecord[] | undefined,
): readonly ModuleNodeRecord[] {
  if (!enrichedModules || enrichedModules.length === 0) return scannedModules
  const enrichedByRoot = new Map<string, ModuleNodeRecord>()
  for (const mod of enrichedModules) {
    enrichedByRoot.set(mod.root_path, mod)
  }
  const merged: ModuleNodeRecord[] = []
  const seenRoots = new Set<string>()
  for (const det of scannedModules) {
    seenRoots.add(det.root_path)
    const enriched = enrichedByRoot.get(det.root_path)
    if (!enriched) {
      merged.push(det)
      continue
    }
    merged.push({
      ...det,
      name: enriched.name,
      kind: enriched.kind,
      language_primary:
        enriched.language_primary !== "unknown" ? enriched.language_primary : det.language_primary,
      manifest_path: det.manifest_path ?? enriched.manifest_path,
      entrypoints_json: enriched.entrypoints_json,
      test_commands_json: enriched.test_commands_json,
      owner_hint: enriched.owner_hint,
      source: "agent_enriched",
    })
  }
  for (const enriched of enrichedModules) {
    if (!seenRoots.has(enriched.root_path)) {
      merged.push(enriched)
    }
  }
  return merged
}

export async function runRebuildCommand(
  args: ParsedCliArgs,
  homeDirInput?: string,
  userHomeOverride?: string,
): Promise<CliCommandOutcome> {
  const homeDir = resolveHivemindHome(args.hivemindHome ?? homeDirInput)
  const dbPath = resolveControlPlaneDbPath(path.join(homeDir, "control-plane.sqlite"))

  const repoRoots = new Set<string>()
  const existingHubByRoot = new Map<string, {
    initStage: ProjectInitStage
    enrichedModules: readonly ModuleNodeRecord[]
    workUnits: readonly WorkUnitRecord[]
    runs: readonly ExecutionRunRecord[]
    foreignRunLinks: readonly ForeignRunLinkRecord[]
    epochs: readonly CompactionEpochRecord[]
    receipts: readonly VerificationReceiptRecord[]
    patterns: readonly LearnedPatternRecord[]
    notes: readonly RetrospectiveNoteRecord[]
  }>()

  const explicitRepo = args.repo !== "." || args.positionals.includes("--repo")
  let explicitCanonicalRoot: string | null = null
  if (explicitRepo || args.repo !== ".") {
    const id = inspectRepositoryGitIdentity(args.repo)
    explicitCanonicalRoot = id.canonicalRoot
    repoRoots.add(id.canonicalRoot)
  }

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
                // Preserve ALL registered multi-project entries unless --only-repo was explicitly requested
                if (!args.onlyRepo || !explicitCanonicalRoot || id.canonicalRoot === explicitCanonicalRoot) {
                  repoRoots.add(id.canonicalRoot)
                }
                const projSnap = queryHubSnapshot(roDb, { projectId: proj.project_id })
                const epochs = roDb
                  .query("SELECT * FROM compaction_epoch WHERE project_id = ? ORDER BY created_at DESC")
                  .all(proj.project_id) as CompactionEpochRecord[]
                existingHubByRoot.set(id.canonicalRoot, {
                  initStage: proj.init_stage,
                  enrichedModules: projSnap.modules.filter((m) => m.source === "agent_enriched"),
                  workUnits: projSnap.workUnits,
                  runs: projSnap.runs,
                  foreignRunLinks: projSnap.foreignRunLinks,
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
      const id = inspectRepositoryGitIdentity(args.repo)
      repoRoots.add(id.canonicalRoot)
    }

    const projectInputs: RebuildProjectInput[] = []
    for (const root of repoRoots) {
      const scan = runStageADeterministicScan({ repoRoot: root, computeAsyncPatchIds: false })
      const preserved = existingHubByRoot.get(root)
      const project: ProjectRecord =
        preserved?.initStage === "B_enriched"
          ? { ...scan.project, init_stage: "B_enriched" }
          : scan.project
      const modules = mergePreservedEnrichedModules(scan.modules, preserved?.enrichedModules)
      projectInputs.push({
        project,
        worktrees: scan.worktrees,
        modules,
        docs: scan.docs,
        commitBatches: scan.commitBatches,
        gitFileEvents: scan.fileEvents,
        workingTreeDeltas: scan.deltas,
        cochangeEdges: scan.cochangeEdges,
        workUnits: preserved?.workUnits,
        runs: preserved?.runs,
        foreignRunLinks: preserved?.foreignRunLinks,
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

    const observerRows = collectRebuildObserverRows(projectInputs, userHomeOverride)
    const rebuilt = rebuildControlPlane({
      homeDir,
      dbPath,
      projects: projectInputs,
      observerRows,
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
      observer_runs_restored: observerRows.runs?.length ?? 0,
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

  // Pre-validate against live Git before sending to daemon or touching SQLite
  validateAndIngestStageBMap(identity.canonicalRoot, parsed)
  const portable = isPortableEnabled(identity.canonicalRoot, args.portable)

  const liveDaemon = await discoverDaemon({ homeDir, timeoutMs: 1000 })
  if (liveDaemon) {
    const res = await fetchDaemonApi<{
      ok: boolean
      project_id: string
      init_stage: string
      modules_updated: number
      docs_updated: number
      decisions_recorded: number
      base_commit_sha: string | null
    }>("/api/projects/by-path/ingest-map", {
      homeDir,
      method: "POST",
      body: {
        repo: identity.canonicalRoot,
        map: parsed,
        portable,
      },
    })
    const out = {
      ok: true,
      project_id: res.project_id,
      init_stage: res.init_stage,
      modules_updated: res.modules_updated,
      docs_updated: res.docs_updated,
      decisions_recorded: res.decisions_recorded,
      base_commit_sha: res.base_commit_sha,
      via_daemon: true,
      daemon_restarted: false,
    }
    if (args.json) {
      return { exitCode: 0, stdout: `${JSON.stringify(out)}\n`, stderr: "" }
    }
    return {
      exitCode: 0,
      stdout: `Ingested Stage B map for ${out.project_id} [daemon]: ${out.modules_updated} modules, ${out.decisions_recorded} decisions (HEAD ${out.base_commit_sha ?? "unborn"}).\n`,
      stderr: "",
    }
  }

  const db = openControlPlaneStore({ homeDir })
  let result: ReturnType<typeof validateAndIngestStageBMap>
  try {
    result = validateAndIngestStageBMap(identity.canonicalRoot, parsed, { db })
    refreshProjectViews(db, homeDir, result.projectId, identity.canonicalRoot, portable)
  } finally {
    checkpointAndClose(db)
  }

  const out = {
    ok: true,
    project_id: result.projectId,
    init_stage: "B_enriched",
    modules_updated: result.modulesUpdated,
    docs_updated: result.docsUpdated,
    decisions_recorded: result.decisionsRecorded,
    base_commit_sha: result.baseCommitSha,
    via_daemon: false,
    daemon_restarted: false,
  }
  if (args.json) {
    return { exitCode: 0, stdout: `${JSON.stringify(out)}\n`, stderr: "" }
  }
  return {
    exitCode: 0,
    stdout: `Ingested Stage B map for ${out.project_id}: ${out.modules_updated} modules, ${out.decisions_recorded} decisions (HEAD ${out.base_commit_sha ?? "unborn"}).\n`,
    stderr: "",
  }
}
