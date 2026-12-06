import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import {
  ECOSYSTEM_QUALIFICATION_REGISTRY,
  NotAGitRepoError,
  ValidationError,
  type CoChangeEdgeRecord,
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
  DEFAULT_ATTACHMENT_MAX_AGE_MS,
  checkpointAndClose,
  openControlPlaneStore,
  openVectorPalaceStore,
  pruneStaleAttachments,
  rebuildControlPlane,
  resolveControlPlaneDbPath,
  resolveHivemindHome,
  resolveVectorDbPath,
  runEcosystemConnectivityCheck,
  runStoreMaintenance,
  writeMarkdownViews,
  type RebuildObserverData,
  type RebuildProjectInput,
} from "../../store/index.ts"
import { discoverDaemon, fetchDaemonApi } from "../../daemon/client.ts"
import { prefetchOnnxModel, resolveModelsCacheDir } from "../../daemon/index.ts"
import {
  closeReadOnlyControlPlane,
  openReadOnlyControlPlane,
  openReadOnlyVectorPalace,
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
  const epochRows = db
    .query("SELECT * FROM compaction_epoch WHERE project_id = ? ORDER BY ended_at DESC LIMIT 20")
    .all(projectId) as Array<Record<string, unknown>>
  const epochs: CompactionEpochRecord[] = epochRows.map((row) => ({
    ...(row as unknown as CompactionEpochRecord),
    created_at: Number(row.ended_at ?? row.started_at ?? 0),
  }))
  const cochangeEdges = db
    .query("SELECT * FROM cochange_edge WHERE project_id = ? ORDER BY co_commits DESC LIMIT 200")
    .all(projectId) as CoChangeEdgeRecord[]
  const decisions = hub.notes.filter((n) => n.kind === "decision")
  const views = writeMarkdownViews(homeDir, {
    project: hub.project,
    worktrees: hub.worktrees,
    workUnits: hub.workUnits,
    workstreams: hub.workstreams,
    workflowLoops: hub.workflowLoops,
    turnAnchors: hub.turnAnchors,
    taskDispatches: hub.taskDispatches,
    handoffBundles: hub.handoffBundles,
    runs: hub.runs,
    foreignRunLinks: hub.foreignRunLinks,
    epochs,
    patterns: hub.patterns,
    decisions,
    receipts: hub.receipts,
    modules: hub.modules,
    livingArtifacts: hub.livingArtifacts,
    cochangeEdges,
    deltas: hub.deltas,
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
      living_artifacts?: number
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
      living_artifacts: scan.livingArtifacts.length,
      cochange_edges: scan.cochangeEdges.length,
      repo_docs: scan.docs.length || scan.livingArtifacts.length,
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
                const epochRows = roDb
                  .query("SELECT * FROM compaction_epoch WHERE project_id = ? ORDER BY ended_at DESC")
                  .all(proj.project_id) as Array<Record<string, unknown>>
                const epochs: CompactionEpochRecord[] = epochRows.map((row) => ({
                  ...(row as unknown as CompactionEpochRecord),
                  created_at: Number(row.ended_at ?? row.started_at ?? 0),
                }))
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

function normalizeIgnoredCliPath(rawPath: string): string {
  const resolved = path.resolve(rawPath.trim() || ".")
  try {
    return safeRealpath(resolved)
  } catch {
    // intentional: fall back to path.resolve when target path does not exist yet
    return resolved
  }
}

function readIgnoredRepoList(filePath: string): string[] {
  if (!existsSync(filePath)) return []
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as unknown
    const list = Array.isArray(raw)
      ? raw
      : raw && typeof raw === "object" && Array.isArray((raw as { paths?: unknown }).paths)
        ? (raw as { paths: unknown[] }).paths
        : []
    const out = new Set<string>()
    for (const item of list) {
      if (typeof item === "string" && item.trim()) out.add(normalizeIgnoredCliPath(item))
    }
    return [...out].sort()
  } catch {
    // intentional: malformed ignored-repos.json degrades safely to empty ignore set
    return []
  }
}

function writeIgnoredRepoList(filePath: string, pathsList: readonly string[]): string[] {
  mkdirSync(path.dirname(filePath), { recursive: true })
  const deduped = [...new Set(pathsList.map(normalizeIgnoredCliPath).filter(Boolean))].sort()
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(
    tmpPath,
    `${JSON.stringify({ version: 1, updated_at: Date.now(), paths: deduped }, null, 2)}\n`,
    { encoding: "utf8", mode: 0o600 },
  )
  renameSync(tmpPath, filePath)
  return deduped
}

export function runIgnoreCommand(args: ParsedCliArgs, homeDirInput?: string): CliCommandOutcome {
  const homeDir = resolveHivemindHome(args.hivemindHome ?? homeDirInput)
  const filePath = path.join(homeDir, "ignored-repos.json")
  const existing = readIgnoredRepoList(filePath)

  if (args.list && args.positionals.length === 0) {
    const out = { ok: true, ignored_file: filePath, paths: existing, count: existing.length }
    return {
      exitCode: 0,
      stdout: args.json
        ? `${JSON.stringify(out)}\n`
        : existing.length === 0
          ? "No ignored repositories configured.\n"
          : `${existing.join("\n")}\n`,
      stderr: "",
    }
  }

  const rawTarget = args.positionals[0] ?? args.repo
  let targetPath = normalizeIgnoredCliPath(rawTarget)
  try {
    targetPath = inspectRepositoryGitIdentity(rawTarget).canonicalRoot
  } catch {
    // intentional: allow muting non-git directories or paths not yet initialized as git repos
  }

  if (args.unignore) {
    const rawResolved = path.resolve(rawTarget)
    const next = existing.filter((p) => p !== targetPath && p !== rawResolved)
    const removed = next.length !== existing.length
    const updated = removed ? writeIgnoredRepoList(filePath, next) : existing
    const out = {
      ok: true,
      action: "unignore",
      removed,
      path: targetPath,
      ignored_file: filePath,
      paths: updated,
    }
    return {
      exitCode: 0,
      stdout: args.json
        ? `${JSON.stringify(out)}\n`
        : `${removed ? "Unignored" : "Not ignored"}: ${targetPath} (${updated.length} ignored)\n`,
      stderr: "",
    }
  }

  const added = !existing.includes(targetPath)
  const updated = added ? writeIgnoredRepoList(filePath, [...existing, targetPath]) : existing
  const out = {
    ok: true,
    action: "ignore",
    added,
    path: targetPath,
    ignored_file: filePath,
    paths: updated,
  }
  return {
    exitCode: 0,
    stdout: args.json
      ? `${JSON.stringify(out)}\n`
      : `${added ? "Ignored" : "Already ignored"}: ${targetPath} (${updated.length} ignored)\n`,
    stderr: "",
  }
}

export function runDoctorCommand(args: ParsedCliArgs, homeDirInput?: string): CliCommandOutcome {
  const homeDir = resolveHivemindHome(args.hivemindHome ?? homeDirInput)
  const stage = args.stage ?? "full"
  const dbPath = path.join(homeDir, "control-plane.sqlite")
  const vecPath = path.join(homeDir, "vectors.sqlite")
  const dbWasExisting = existsSync(dbPath)
  const vecWasExisting = existsSync(vecPath)

  const dbReadOnly = dbWasExisting && !args.gc
  const vecReadOnly = vecWasExisting

  const db = dbReadOnly
    ? openReadOnlyControlPlane(dbPath) ?? openControlPlaneStore({ homeDir })
    : openControlPlaneStore({ homeDir })
  const vecDb = vecReadOnly
    ? openReadOnlyVectorPalace(vecPath) ?? openVectorPalaceStore({ homeDir })
    : openVectorPalaceStore({ homeDir })
  try {
    const maintenance = args.gc ? runStoreMaintenance(db) : null
    const attachmentsGc = args.gc ? pruneStaleAttachments(homeDir, DEFAULT_ATTACHMENT_MAX_AGE_MS, { db }) : null
    const audit = runEcosystemConnectivityCheck(db, vecDb, stage)
    let tunnelCount = 0
    try {
      const row = db
        .query("SELECT COUNT(*) AS cnt FROM ecosystem_edge WHERE is_tunnel = 1 AND valid_to IS NULL")
        .get() as { cnt?: number } | null
      tunnelCount = Number(row?.cnt ?? 0)
    } catch {
      // intentional: schema-drift or partial DB without ecosystem_edge falls back to 0 tunnels
    }
    const payload = {
      ok: audit.ok,
      strict: args.strict,
      ecosystem: args.ecosystem || true,
      stage: audit.stage,
      checked_objects: audit.checkedObjects,
      registry_objects: Object.keys(ECOSYSTEM_QUALIFICATION_REGISTRY).length,
      active_stage_objects: audit.activeStageObjects,
      missing_objects: audit.missingObjects,
      unexpected_objects: audit.unexpectedObjects,
      tunnel_count: tunnelCount,
      registry_violations: audit.registryViolations,
      runtime_violations: audit.runtimeViolations,
      warnings: audit.warnings,
      maintenance,
      attachments_gc: attachmentsGc,
      summary: audit.summary,
    }
    const exitCode = args.strict && !audit.ok ? 1 : 0
    if (args.json) {
      return { exitCode, stdout: `${JSON.stringify(payload)}\n`, stderr: "" }
    }
    const lines = [
      `${audit.summary} [registry=${payload.registry_objects}, checked=${audit.checkedObjects}, tunnels=${tunnelCount}]`,
      ...(attachmentsGc ? [`  [GC] attachments scanned=${attachmentsGc.scanned}, removed=${attachmentsGc.removed}, freed=${attachmentsGc.freedBytes}B`] : []),
      ...audit.registryViolations.map((v) => `  [${v.law}/${v.code}] ${v.message}`),
      ...audit.runtimeViolations.map((v) => `  [${v.law}/${v.code}] ${v.message}`),
      ...audit.warnings.map((w) => `  [WARN:${w.code}] ${w.message}`),
    ]
    return {
      exitCode,
      stdout: `${lines.join("\n")}\n`,
      stderr: exitCode === 0 ? "" : `${audit.summary}\n`,
    }
  } finally {
    if (vecReadOnly) closeReadOnlyControlPlane(vecDb)
    else checkpointAndClose(vecDb)
    if (dbReadOnly) closeReadOnlyControlPlane(db)
    else checkpointAndClose(db)
  }
}

export async function runModelsCommand(args: ParsedCliArgs, homeDirInput?: string): Promise<CliCommandOutcome> {
  const homeDir = resolveHivemindHome(args.hivemindHome ?? homeDirInput)
  const sub = args.positionals[0]?.trim().toLowerCase() ?? "status"

  if (sub === "prefetch") {
    const offlineFetch = Object.assign(
      async () => {
        throw new Error("Offline mode enabled (HIVEMIND_OFFLINE=1)")
      },
      { preconnect: fetch.preconnect },
    )
    const res = await prefetchOnnxModel(undefined, {
      homeDir,
      ...(process.env.HIVEMIND_OFFLINE === "1" ? { fetchImpl: offlineFetch } : {}),
    })
    const out = {
      ok: res.ok,
      action: "prefetch",
      models_dir: res.modelsDir,
      cached: res.cached,
      files: res.files,
      ...(res.error ? { error: res.error } : {}),
    }
    if (args.json) {
      return { exitCode: res.ok ? 0 : 1, stdout: `${JSON.stringify(out)}\n`, stderr: "" }
    }
    if (!res.ok) {
      return {
        exitCode: 1,
        stdout: "",
        stderr: `Model prefetch failed (${res.modelsDir}): ${res.error ?? "unknown error"}\n`,
      }
    }
    return {
      exitCode: 0,
      stdout: `${res.cached ? "Cached" : "Downloaded"} ONNX model artifacts (${res.files.length} files) at ${res.modelsDir}\n`,
      stderr: "",
    }
  }

  if (sub === "status") {
    const modelsDir = resolveModelsCacheDir(homeDir)
    const modelCandidates = [
      path.join(modelsDir, "model_quantized.onnx"),
      path.join(modelsDir, "onnx", "model_quantized.onnx"),
    ]
    const modelPath = modelCandidates.find((p) => existsSync(p))
    const tokenizerPath = path.join(modelsDir, "tokenizer.json")
    const files = [modelPath, existsSync(tokenizerPath) ? tokenizerPath : undefined].filter((p): p is string => Boolean(p))
    const cached = Boolean(modelPath && existsSync(tokenizerPath))
    const out = {
      ok: true,
      action: "status",
      models_dir: modelsDir,
      cached,
      files,
    }
    if (args.json) {
      return { exitCode: 0, stdout: `${JSON.stringify(out)}\n`, stderr: "" }
    }
    return {
      exitCode: 0,
      stdout: `Models (${modelsDir}): ${cached ? `cached (${files.length} files)` : "not cached (offline Tier-2 fallback active)"}\n`,
      stderr: "",
    }
  }

  throw new ValidationError(
    `Unsupported models subcommand "${sub}". Expected: hivemind models <prefetch|status>`,
    "models",
  )
}
