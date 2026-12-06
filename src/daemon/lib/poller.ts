import type { Database } from "bun:sqlite"
import { existsSync, lstatSync, readFileSync } from "node:fs"
import path from "node:path"
import {
  isExcludedNoisePath,
  mintPatternId,
  mintReceiptId,
  normalizeErrorSignature,
  normalizeRepoPath,
  scrubPortableText,
  validateLearnedPatternChain,
  type ExecutionRunRecord,
  type LearnedPatternCategory,
  type ProjectRecord,
  type VerificationReceiptRecord,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import {
  classifyDeltaMateriality,
  computeCoveredPathsSha256,
  computeDirtyTreeDigest,
  runStageADeterministicScan,
  watchGitRepository,
  type GitRepositoryWatcher,
} from "../../git-intel/index.ts"
import {
  ORPHAN_RUNNING_CEILING_MS,
  observeAntigravitySourcesAsync,
  observeOpenCodeDb,
  observeT3CodeDb,
  safeRealpath,
  type AntigravityCachedEntry,
  type DistilledTurnAnchor,
  type FileStatStamp,
  type ObservedAttachmentRef,
  type ObservedCommandEvent,
  type ObservedRunBundle,
  type ObservedTaskDispatch,
  type StewardBindingLink,
} from "../../observers/index.ts"
import {
  runImmediate,
  runStoreMaintenance,
  upsertLearnedPattern,
  upsertVerificationReceipt,
  writeWarmupView,
} from "../../store/index.ts"
import {
  closeDaemonVectorDb,
  createLocalEmbedder,
  enqueueProjectMemoryChunks,
  getOrOpenDaemonVectorDb,
  processPendingEmbeddingsBatch,
  type LocalEmbedder,
} from "./embedder.ts"
import { mineDualMemoryTunnels } from "./tunnels.ts"
import { craftSessionWarmup } from "./warmup.ts"
import {
  autoRegisterObservedRepos,
  invalidateStaleReceiptsInTx,
  isIgnoredRepoPath,
  isPortableEnabledForRepo,
  loadIgnoredRepos,
  persistObservedBundles,
  readFileHeadShaFast,
  refreshProjectViewsFromDb,
  setBoundedMapEntry,
} from "./poller-autoreg.ts"
import {
  distillEngineBInTx,
  reassignWorkstreamInTx,
  refreshEngineBProjectViews,
  stageHandoffBundleInTx,
} from "./poller-loops.ts"
import type { SseBroker } from "./sse.ts"

export {
  invalidateStaleReceiptsInTx,
  isPortableEnabledForRepo,
  persistObservedBundles,
  readFileHeadShaFast,
  reassignWorkstreamInTx,
  refreshEngineBProjectViews,
  refreshProjectViewsFromDb,
  stageHandoffBundleInTx,
}

export interface DaemonPollerOptions {
  readonly db: Database
  readonly homeDir: string
  readonly sse: SseBroker
  readonly runSerialWrite: <T>(fn: () => T | Promise<T>) => Promise<T>
  readonly trackBackgroundTask?: (promise: Promise<unknown>) => void
  readonly isStopping?: () => boolean
  readonly debounceMs?: number
  readonly pollIntervalMs?: number
  readonly maintenanceEveryPolls?: number
  readonly opencodeDbPath?: string
  readonly geminiDirs?: readonly string[]
  readonly stewardAccountsDir?: string
  readonly t3DbPath?: string
  readonly vecDb?: Database | null
  readonly embedder?: LocalEmbedder
}

export interface DaemonPoller {
  ensureWatched(canonicalRoot: string): void
  syncWatchedProjects(): void
  pollObserversNow(): Promise<{ readonly updated: boolean; readonly runsPersisted: number }>
  stop(): void
}

const DEFAULT_POLL_INTERVAL_MS = 15_000
const DEFAULT_MAINTENANCE_EVERY_POLLS = 5
const MAX_STEWARD_BINDINGS_CACHE = 4_096
const UNBORN_SHA = "0".repeat(40)

export interface LiveProjectGitSnapshot {
  readonly projectId: string
  readonly canonicalRoot: string
  readonly defaultBranch: string
  readonly headSha: string
  readonly dirtyTreeDigest: string
  readonly dirtyFiles: ReadonlyArray<{ readonly relPath: string; readonly kind: string }>
  readonly liveMaterialFileMtimes: ReadonlyMap<string, number>
  readonly liveHeadCommitMs: number | null
}

function readLiveHeadCommitMs(repoRoot: string): number | null {
  try {
    const proc = Bun.spawnSync(["git", "show", "-s", "--format=%ct", "HEAD"], { cwd: repoRoot, stdout: "pipe", stderr: "pipe" })
    if (proc.exitCode !== 0) return null
    const sec = Number.parseInt(proc.stdout.toString("utf8").trim(), 10)
    return Number.isFinite(sec) && sec > 0 ? sec * 1000 : null
  } catch {
    // intentional: unborn HEAD or unreadable repo returns null commit timestamp
    return null
  }
}

export async function prepareLiveProjectGitSnapshots(
  db: Database,
  projectIds: Iterable<string>,
): Promise<Map<string, LiveProjectGitSnapshot>> {
  const uniqueIds = [...new Set(projectIds)]
  const out = new Map<string, LiveProjectGitSnapshot>()
  if (uniqueIds.length === 0) return out
  const selectProj = db.query("SELECT project_id, canonical_root, default_branch, last_head_sha FROM project WHERE project_id = ?")
  for (const pid of uniqueIds) {
    const row = selectProj.get(pid) as { project_id: string; canonical_root: string; default_branch: string; last_head_sha: string | null } | null
    if (!row || !existsSync(row.canonical_root)) continue
    try {
      const digest = await computeDirtyTreeDigest(row.canonical_root, { includeUntracked: true })
      const liveMaterialFileMtimes = new Map<string, number>()
      for (const df of digest.dirtyFiles) {
        if ((df.kind !== "file" && df.kind !== "symlink") || isExcludedNoisePath(df.relPath, row.canonical_root)) continue
        if (classifyDeltaMateriality(df.relPath).materiality !== "material") continue
        try {
          liveMaterialFileMtimes.set(df.relPath, lstatSync(path.join(row.canonical_root, df.relPath)).mtimeMs)
        } catch {
          // intentional: file disappeared between git status and stat
        }
      }
      out.set(pid, {
        projectId: row.project_id,
        canonicalRoot: row.canonical_root,
        defaultBranch: row.default_branch,
        headSha: digest.headSha ?? row.last_head_sha ?? UNBORN_SHA,
        dirtyTreeDigest: digest.dirtyTreeDigest,
        dirtyFiles: digest.dirtyFiles,
        liveMaterialFileMtimes,
        liveHeadCommitMs: readLiveHeadCommitMs(row.canonical_root),
      })
    } catch {
      // intentional: non-git or unreadable repo checkout skips live snapshot
    }
  }
  return out
}

function collectPassiveDiffStats(
  repoRoot: string,
  fromHead: string,
  toHead: string,
  dirtyFiles: ReadonlyArray<{ readonly relPath: string; readonly kind: string }>,
): { readonly files: string[]; readonly loc: number } {
  const fileSet = new Set<string>()
  let totalLoc = 0
  const addNumstat = (raw: string) => {
    for (const line of raw.split(/\r?\n/)) {
      const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line.trim())
      if (!m) continue
      const adds = m[1] === "-" ? 0 : Number.parseInt(m[1]!, 10)
      const dels = m[2] === "-" ? 0 : Number.parseInt(m[2]!, 10)
      const rel = normalizeRepoPath(m[3]!)
      if (rel && !isExcludedNoisePath(rel, repoRoot)) {
        fileSet.add(rel)
        totalLoc += adds + dels
      }
    }
  }
  if (fromHead && toHead && fromHead !== UNBORN_SHA && toHead !== UNBORN_SHA && fromHead !== toHead) {
    const diff = Bun.spawnSync(["git", "diff", "--numstat", fromHead, toHead], { cwd: repoRoot, stdout: "pipe", stderr: "pipe" })
    if (diff.exitCode === 0) addNumstat(diff.stdout.toString("utf8"))
  }
  if (toHead && toHead !== UNBORN_SHA) {
    const wtDiff = Bun.spawnSync(["git", "diff", "--numstat", "HEAD"], { cwd: repoRoot, stdout: "pipe", stderr: "pipe" })
    if (wtDiff.exitCode === 0) addNumstat(wtDiff.stdout.toString("utf8"))
  }
  for (const df of dirtyFiles) {
    if (fileSet.has(df.relPath) || isExcludedNoisePath(df.relPath, repoRoot)) continue
    fileSet.add(df.relPath)
    if (df.kind === "file") {
      try {
        const abs = path.join(repoRoot, df.relPath)
        const st = lstatSync(abs)
        if (st.isFile() && st.size <= 512_000) totalLoc += readFileSync(abs, "utf8").split(/\r?\n/).length
      } catch {
        // intentional: unreadable dirty file contributes 0 LOC
      }
    }
  }
  return { files: [...fileSet].sort(), loc: totalLoc }
}

function inferPassivePatternCategory(command: string): LearnedPatternCategory {
  const lower = command.toLowerCase()
  if (/\b(?:test|vitest|jest|pytest|mocha)\b/.test(lower)) return "test"
  if (/\b(?:build|tsc|typecheck|compile|cargo\s+build|go\s+build)\b/.test(lower)) return "build"
  return "pitfall"
}

function resolveMatchingModuleId(
  modules: ReadonlyArray<{ readonly module_id: string; readonly root_path: string }>,
  candidatePaths: readonly string[],
): string | null {
  if (modules.length === 0) return null
  const sorted = [...modules].sort((a, b) => {
    const lenA = a.root_path === "." ? 0 : a.root_path.replace(/\/+$/, "").length
    const lenB = b.root_path === "." ? 0 : b.root_path.replace(/\/+$/, "").length
    return lenB - lenA
  })
  for (const rel of candidatePaths) {
    const cleanRel = normalizeRepoPath(rel)
    if (!cleanRel) continue
    for (const mod of sorted) {
      const root = mod.root_path.replace(/\/+$/, "")
      if (root !== "." && (cleanRel === root || cleanRel.startsWith(`${root}/`))) return mod.module_id
    }
  }
  return sorted.find((m) => m.root_path !== ".")?.module_id ?? sorted[0]?.module_id ?? null
}

function resolveProjectIdForCommandEvent(
  event: ObservedCommandEvent,
  runLookup: ReadonlyMap<string, { readonly project_id: string; readonly work_unit_id: string | null }>,
  projects: ReadonlyArray<{ readonly project_id: string; readonly realRoot: string }>,
  worktrees: ReadonlyArray<{ readonly project_id: string; readonly realPath: string }>,
  fallbackProjectId?: string,
): string | null {
  if (event.runId && runLookup.has(event.runId)) return runLookup.get(event.runId)!.project_id
  if (event.worktreePath) {
    const realWt = safeRealpath(event.worktreePath)
    for (const wt of worktrees) {
      if (realWt === wt.realPath || realWt.startsWith(`${wt.realPath}/`)) return wt.project_id
    }
    let bestPid: string | null = null
    let bestLen = -1
    for (const p of projects) {
      if ((realWt === p.realRoot || realWt.startsWith(`${p.realRoot}/`)) && p.realRoot.length > bestLen) {
        bestLen = p.realRoot.length
        bestPid = p.project_id
      }
    }
    if (bestPid) return bestPid
  }
  return fallbackProjectId ?? null
}

function computeMaxMaterialEditMs(
  canonicalRoot: string,
  snap: LiveProjectGitSnapshot | undefined,
  deltaRows: ReadonlyArray<{ readonly rel_path: string; readonly updated_at: number }>,
): number | null {
  let maxMs: number | null = null
  const bump = (ts: number) => {
    if (Number.isFinite(ts) && ts > 0 && (maxMs === null || ts > maxMs)) maxMs = ts
  }
  if (snap) for (const mtime of snap.liveMaterialFileMtimes.values()) bump(mtime)
  for (const d of deltaRows) {
    if (snap?.liveMaterialFileMtimes.has(d.rel_path)) {
      bump(snap.liveMaterialFileMtimes.get(d.rel_path)!)
      continue
    }
    const abs = path.join(canonicalRoot, d.rel_path)
    if (existsSync(abs)) {
      try {
        bump(lstatSync(abs).mtimeMs)
        continue
      } catch {
        // intentional: fall back to DB delta timestamp when lstat fails
      }
    }
    bump(d.updated_at)
  }
  return maxMs
}

export function persistObservedCommandEventsInTx(
  db: Database,
  events: readonly ObservedCommandEvent[],
  snapshotsByProjectId: ReadonlyMap<string, LiveProjectGitSnapshot>,
  fallbackProjectId?: string,
): { readonly receiptsPersisted: number; readonly patternsSynthesized: number } {
  if (events.length === 0) return { receiptsPersisted: 0, patternsSynthesized: 0 }
  const sortedEvents = [...events].sort((a, b) => a.completedAt - b.completedAt)
  const projects = (
    db.query("SELECT project_id, canonical_root, default_branch, last_head_sha FROM project").all() as Array<{
      project_id: string; canonical_root: string; default_branch: string; last_head_sha: string | null
    }>
  ).map((p) => ({ ...p, realRoot: safeRealpath(p.canonical_root) }))
  if (projects.length === 0) return { receiptsPersisted: 0, patternsSynthesized: 0 }

  const projectById = new Map(projects.map((p) => [p.project_id, p]))
  const worktrees = (db.query("SELECT project_id, path FROM worktree").all() as Array<{ project_id: string; path: string }>).map(
    (w) => ({ project_id: w.project_id, realPath: safeRealpath(w.path) }),
  )
  const runRows = db.query("SELECT run_id, project_id, workstream_id AS work_unit_id FROM execution_run").all() as Array<{
    run_id: string; project_id: string; work_unit_id: string | null
  }>
  const runLookup = new Map(runRows.map((r) => [r.run_id, r]))

  let receiptsPersisted = 0
  let patternsSynthesized = 0

  runImmediate(db, () => {
    const existingReceiptCheck = db.query("SELECT 1 AS ok FROM verification_receipt WHERE receipt_id = ?")
    const latestCommitQuery = db.query("SELECT MAX(committed_at) AS max_ts FROM commit_batch WHERE project_id = ? AND is_reachable = 1")
    const materialDeltasQuery = db.query(
      "SELECT d.rel_path, d.updated_at FROM working_tree_delta d JOIN worktree w ON w.worktree_id = d.worktree_id WHERE w.project_id = ? AND d.materiality = 'material'",
    )
    const modulesQuery = db.query("SELECT module_id, root_path FROM module_node WHERE project_id = ?")
    const prevSameCmdQuery = db.query("SELECT * FROM verification_receipt WHERE project_id = ? AND command = ? ORDER BY completed_at DESC LIMIT 1")
    const invalidatedProjects = new Set<string>()

    for (const ev of sortedEvents) {
      const projectId = resolveProjectIdForCommandEvent(ev, runLookup, projects, worktrees, fallbackProjectId)
      const proj = projectId ? projectById.get(projectId) : undefined
      if (!projectId || !proj) continue

      const snap = snapshotsByProjectId.get(projectId)
      if (snap && !invalidatedProjects.has(projectId)) {
        invalidatedProjects.add(projectId)
        invalidateStaleReceiptsInTx(db, proj.canonical_root, projectId, snap.headSha, snap.dirtyTreeDigest)
      }

      const receiptId = mintReceiptId(sha256Hex(`${projectId}:${ev.eventId}`).slice(0, 12))
      if ((existingReceiptCheck.get(receiptId) as { ok?: number } | null)?.ok === 1) continue

      const dbCommitAt = (latestCommitQuery.get(projectId) as { max_ts: number | null } | null)?.max_ts ?? null
      const liveCommitAt = snap?.liveHeadCommitMs ?? null
      const latestCommitAt = dbCommitAt !== null && liveCommitAt !== null ? Math.max(dbCommitAt, liveCommitAt) : (dbCommitAt ?? liveCommitAt)
      const maxMaterialEditAt = computeMaxMaterialEditMs(
        proj.canonical_root,
        snap,
        materialDeltasQuery.all(projectId) as Array<{ rel_path: string; updated_at: number }>,
      )

      const staleByCommit = latestCommitAt !== null && latestCommitAt > ev.completedAt
      const staleByEdit = maxMaterialEditAt !== null && maxMaterialEditAt > ev.completedAt
      const isStale: 0 | 1 = staleByCommit || staleByEdit ? 1 : 0
      const freshnessState = staleByCommit ? "stale_by_commit" : staleByEdit ? "stale_by_edit" : "current"
      const gitHeadSha = snap?.headSha ?? proj.last_head_sha ?? UNBORN_SHA
      const dirtyTreeDigest =
        isStale === 1 ? sha256Hex(`stale:${ev.eventId}:${ev.completedAt}`) : (snap?.dirtyTreeDigest ?? sha256Hex(`clean:${gitHeadSha}`))
      const coveredShaMap =
        isStale === 0 && snap
          ? computeCoveredPathsSha256(snap.canonicalRoot, snap.dirtyFiles.filter((f) => f.kind === "file").map((f) => f.relPath))
          : {}

      const scrubbedOutput = scrubPortableText(ev.outputExcerpt, { allowSecretOnly: true }).slice(0, 800)
      const scrubbedCommand = scrubPortableText(ev.command, { allowSecretOnly: true })
      const errorSig =
        ev.outcome === "pass"
          ? null
          : ev.errorSig
            ? scrubPortableText(ev.errorSig, { allowSecretOnly: true })
            : normalizeErrorSignature(scrubbedOutput || scrubbedCommand).normalizedSignature

      const projectModules = modulesQuery.all(projectId) as Array<{ module_id: string; root_path: string }>
      const moduleId = resolveMatchingModuleId(projectModules, snap?.dirtyFiles.map((f) => f.relPath) ?? [])
      const runInfo = ev.runId ? runLookup.get(ev.runId) : undefined
      const prevSameCmdRaw = prevSameCmdQuery.get(projectId, ev.command) as Record<string, unknown> | null
      const prevSameCmd: VerificationReceiptRecord | null = prevSameCmdRaw
        ? {
            ...(prevSameCmdRaw as unknown as VerificationReceiptRecord),
            work_unit_id: (prevSameCmdRaw.workstream_id as string | null | undefined) ?? null,
            executed_at: Number(prevSameCmdRaw.completed_at ?? prevSameCmdRaw.executed_at ?? 0),
          }
        : null

      if (isStale === 0) {
        invalidateStaleReceiptsInTx(db, proj.canonical_root, projectId, gitHeadSha, dirtyTreeDigest, ev.command)
      }

      const newReceipt: VerificationReceiptRecord = {
        receipt_id: receiptId,
        project_id: projectId,
        work_unit_id: runInfo?.work_unit_id ?? null,
        run_id: runInfo ? ev.runId : null,
        module_id: moduleId,
        command: ev.command,
        exit_code: ev.exitCode,
        outcome: ev.outcome,
        git_head_sha: gitHeadSha,
        dirty_tree_digest: dirtyTreeDigest,
        covered_paths_sha256_json: JSON.stringify(coveredShaMap),
        duration_ms: ev.durationMs,
        error_sig_normalized: errorSig,
        output_excerpt: scrubbedOutput,
        origin: ev.captureTiming === "synchronous" ? "hook" : "observed_tool",
        receipt_scope: ev.receiptScope,
        capture_timing: ev.captureTiming,
        freshness_state: freshnessState,
        started_at: ev.startedAt,
        completed_at: ev.completedAt,
        executed_at: ev.completedAt,
        is_stale: isStale,
      }
      upsertVerificationReceipt(db, newReceipt)
      receiptsPersisted += 1

      if (isStale === 0 && newReceipt.outcome === "pass" && prevSameCmd && (prevSameCmd.exit_code !== 0 || prevSameCmd.outcome === "fail")) {
        const diff = collectPassiveDiffStats(proj.canonical_root, prevSameCmd.git_head_sha, newReceipt.git_head_sha, snap?.dirtyFiles ?? [])
        const validation = validateLearnedPatternChain({
          failingReceipt: prevSameCmd,
          passingReceipt: newReceipt,
          rawErrorOutput: prevSameCmd.output_excerpt || prevSameCmd.error_sig_normalized || "",
          changedFiles: diff.files,
          changedLoc: diff.loc,
          repairDiffSummary: `${diff.files.length} file(s), ${diff.loc} LOC changed`,
          failingBranch: proj.default_branch,
          passingBranch: proj.default_branch,
        })
        if (validation.valid) {
          const category = inferPassivePatternCategory(ev.command)
          const patModuleId = resolveMatchingModuleId(projectModules, diff.files) ?? newReceipt.module_id ?? prevSameCmd.module_id
          upsertLearnedPattern(db, {
            pattern_id: mintPatternId(category, sha256Hex(`${projectId}:${validation.signature.errorSignatureHash}:${ev.command}`).slice(0, 10)),
            project_id: projectId,
            module_id: patModuleId,
            category,
            trigger_glob: diff.files.length === 1 ? diff.files[0]! : "**/*",
            normalized_sig: validation.signature.normalizedSignature,
            symptom: validation.signature.symptomSummary,
            root_cause: `Resolved failure on ${ev.command} (${validation.signature.errorClass})`,
            failing_receipt_id: prevSameCmd.receipt_id,
            repair_diff_summary: validation.repairDiffSummary,
            repair_commit_sha: newReceipt.git_head_sha !== UNBORN_SHA ? newReceipt.git_head_sha : null,
            passing_receipt_id: newReceipt.receipt_id,
            fix_rule: `Check ${diff.files.slice(0, 3).join(", ")} and re-run "${ev.command}"`,
            occurrences: 1,
            last_seen_at: newReceipt.executed_at,
          })
          patternsSynthesized += 1
        }
      }
    }
  })
  return { receiptsPersisted, patternsSynthesized }
}

export function reconcileOrphanRunningRunsInTx(db: Database, nowMs = Date.now(), protectedRunIds?: ReadonlySet<string>): number {
  const cutoffMs = nowMs - ORPHAN_RUNNING_CEILING_MS
  const staleRows = db
    .query("SELECT run_id FROM execution_run WHERE status IN ('running', 'compacting') AND MAX(last_event_at, active_started_at, created_at) < ?")
    .all(cutoffMs) as Array<{ run_id: string }>
  const toUpdate = staleRows.filter((r) => !protectedRunIds?.has(r.run_id))
  if (toUpdate.length === 0) return 0
  let updated = 0
  runImmediate(db, () => {
    const stmt = db.query("UPDATE execution_run SET status = 'stale_snapshot' WHERE run_id = ? AND status IN ('running', 'compacting')")
    for (const row of toUpdate) {
      stmt.run(row.run_id)
      updated += 1
    }
  })
  return updated
}

export function createDaemonPoller(options: DaemonPollerOptions): DaemonPoller {
  const watchers = new Map<string, GitRepositoryWatcher>()
  let stopped = false
  let observerTimer: ReturnType<typeof setInterval> | null = null
  let observerInFlight = false

  let openCodeStat: FileStatStamp | undefined
  let openCodeSinceMs: number | undefined
  let lastRegisteredProjectsKey = ""
  const cachedStewardBindingsByKey = new Map<string, StewardBindingLink>()
  let t3Stat: FileStatStamp | undefined
  const antigravityFileCache = new Map<string, AntigravityCachedEntry>()
  const persistedRunDigestById = new Map<string, string>()
  const attemptedFailedRoots = new Set<string>()
  let pollCount = 0
  const maintenanceEveryPolls = Math.max(1, Math.trunc(options.maintenanceEveryPolls ?? DEFAULT_MAINTENANCE_EVERY_POLLS))
  let cachedEmbedderPromise: Promise<LocalEmbedder> | null = options.embedder ? Promise.resolve(options.embedder) : null

  const isClosed = (): boolean => stopped || options.isStopping?.() === true
  const resolveVecDb = (): Database | null =>
    options.vecDb !== undefined ? options.vecDb : getOrOpenDaemonVectorDb(options.db, options.homeDir)
  const getEmbedder = (): Promise<LocalEmbedder> =>
    (cachedEmbedderPromise ??= createLocalEmbedder({ homeDir: options.homeDir }))

  const refreshPalaceProject = (projectId: string, runTunnels: boolean): void => {
    if (isClosed()) return
    const vecDb = resolveVecDb()
    if (vecDb) enqueueProjectMemoryChunks(options.db, vecDb, projectId)
    if (runTunnels) mineDualMemoryTunnels(options.db, vecDb, { projectId })
    const project = options.db.query("SELECT * FROM project WHERE project_id = ? LIMIT 1").get(projectId) as
      | ProjectRecord
      | null
    if (!project) return
    const warmup = craftSessionWarmup(options.db, vecDb, {
      repoPath: project.canonical_root,
      projectId: project.project_id,
      mode: "main",
    })
    writeWarmupView(options.homeDir, project, { mode: "main", summaryMarkdown: warmup.summaryMarkdown })
  }

  const handleGitChange = async (canonicalRoot: string): Promise<void> => {
    if (isClosed() || !existsSync(canonicalRoot)) return
    if (isIgnoredRepoPath(canonicalRoot, loadIgnoredRepos(options.homeDir))) return
    await options.runSerialWrite(async () => {
      if (isClosed()) return
      try {
        const digest = await computeDirtyTreeDigest(canonicalRoot)
        const scan = runStageADeterministicScan({
          repoRoot: canonicalRoot,
          db: options.db,
          computeAsyncPatchIds: true,
          scheduleAsyncWrite: (fn) =>
            options.runSerialWrite(() => {
              if (isClosed()) return
              fn()
            }),
        })
        if (scan.pendingPatchIdPromise) {
          options.trackBackgroundTask?.(scan.pendingPatchIdPromise)
        }
        const liveHead = digest.headSha ?? scan.project.last_head_sha ?? "0".repeat(40)
        runImmediate(options.db, () => {
          invalidateStaleReceiptsInTx(options.db, canonicalRoot, scan.project.project_id, liveHead, digest.dirtyTreeDigest)
        })
        distillEngineBInTx(options.db, options.homeDir, {
          turnAnchors: [],
          taskDispatches: [],
          commandEvents: [],
        })
        refreshEngineBProjectViews(options.db, options.homeDir, scan.project.project_id, canonicalRoot, false)
        refreshPalaceProject(scan.project.project_id, true)
        options.sse.publish("hubUpdated", {
          projectId: scan.project.project_id,
          kind: "git_watch",
          headSha: liveHead,
        })
      } catch (err) {
        console.warn(`[hivemind-daemon] git watch refresh skipped for ${canonicalRoot}: ${err instanceof Error ? err.message : String(err)}`)
      }
    })
  }

  const ensureWatched = (canonicalRoot: string): void => {
    if (isClosed() || watchers.has(canonicalRoot) || !existsSync(canonicalRoot)) return
    try {
      const watcher = watchGitRepository(canonicalRoot, {
        debounceMs: options.debounceMs ?? 500,
        onChange: () => {
          void handleGitChange(canonicalRoot)
        },
        onError: (err) => {
          console.warn(`[hivemind-daemon] watcher error on ${canonicalRoot}: ${err.message}`)
        },
      })
      watchers.set(canonicalRoot, watcher)
    } catch (err) {
      console.warn(`[hivemind-daemon] failed to watch ${canonicalRoot}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const syncWatchedProjects = (): void => {
    if (isClosed()) return
    const ignoredPaths = loadIgnoredRepos(options.homeDir)
    const rows = options.db.query("SELECT canonical_root FROM project").all() as Array<{ canonical_root: string }>
    for (const row of rows) {
      if (isIgnoredRepoPath(row.canonical_root, ignoredPaths)) continue
      ensureWatched(row.canonical_root)
    }
  }

  const pollObserversNow = async (): Promise<{ readonly updated: boolean; readonly runsPersisted: number }> => {
    if (isClosed() || observerInFlight) return { updated: false, runsPersisted: 0 }
    observerInFlight = true
    try {
      const autoRegistered = await options.runSerialWrite(() => {
        if (isClosed()) return []
        return autoRegisterObservedRepos({
          db: options.db,
          homeDir: options.homeDir,
          opencodeDbPath: options.opencodeDbPath,
          geminiDirs: options.geminiDirs,
          stewardAccountsDir: options.stewardAccountsDir,
          t3DbPath: options.t3DbPath,
          attemptedFailedRoots,
          ensureWatched,
          scheduleAsyncWrite: (fn) =>
            options.runSerialWrite(() => {
              if (isClosed()) return
              fn()
            }),
          trackBackgroundTask: options.trackBackgroundTask,
        })
      })
      if (autoRegistered.length > 0) {
        options.sse.publish("hubUpdated", {
          kind: "auto_register",
          projects: autoRegistered.map((r) => r.projectId),
        })
      }

      const ignoredPaths = loadIgnoredRepos(options.homeDir)
      const allProjects = options.db
        .query("SELECT project_id, canonical_root, last_head_sha FROM project")
        .all() as Array<{ project_id: string; canonical_root: string; last_head_sha: string | null }>
      const projects = allProjects.filter((p) => !isIgnoredRepoPath(p.canonical_root, ignoredPaths))
      if (projects.length === 0) return { updated: autoRegistered.length > 0, runsPersisted: 0 }

      const currentProjectsKey = projects
        .map((p) => p.project_id)
        .sort()
        .join(",")
      if (lastRegisteredProjectsKey && currentProjectsKey !== lastRegisteredProjectsKey) {
        openCodeStat = undefined
        openCodeSinceMs = undefined
        t3Stat = undefined
      }
      lastRegisteredProjectsKey = currentProjectsKey

      const projectIdsByRoot = new Map<string, string>()
      const headShaByProjectId = new Map<string, string | null>()
      for (const p of projects) {
        projectIdsByRoot.set(p.canonical_root, p.project_id)
        const real = safeRealpath(p.canonical_root)
        if (real && real !== p.canonical_root) {
          projectIdsByRoot.set(real, p.project_id)
        }
        headShaByProjectId.set(p.project_id, p.last_head_sha ?? null)
      }

      const openRunRows = options.db
        .query("SELECT * FROM execution_run WHERE status IN ('running', 'waiting_human', 'compacting')")
        .all() as Array<Record<string, unknown>>
      const openRuns: ExecutionRunRecord[] = openRunRows.map((row) => ({
        ...(row as unknown as ExecutionRunRecord),
        work_unit_id: (row.workstream_id as string | null | undefined) ?? null,
        last_head_sha: (row.end_head_sha as string | null | undefined) ?? null,
        started_at: Number(row.active_started_at || row.created_at || 0),
        last_active_at: Number(row.last_event_at ?? 0),
      }))
      const existingRunsByUri = new Map<string, ExecutionRunRecord>(openRuns.map((r) => [r.native_uri, r]))
      const activeOpenCodeSessionIds = openRuns
        .filter((r) => r.native_uri.startsWith("opencode://session/"))
        .map((r) => r.native_uri.slice("opencode://session/".length))

      const bundles: ObservedRunBundle[] = []
      const observedTurnAnchors: DistilledTurnAnchor[] = []
      const observedTaskDispatches: ObservedTaskDispatch[] = []
      const userUploadsBySessionId = new Map<string, ObservedAttachmentRef[]>()

      try {
        const oc = observeOpenCodeDb(options.opencodeDbPath, {
          projectIdsByRoot,
          headShaByProjectId,
          activeSessionIds: activeOpenCodeSessionIds,
          existingRunsByUri,
          includeRawKv: false,
          previousStat: openCodeStat,
          sinceMs: openCodeSinceMs !== undefined ? Math.max(0, openCodeSinceMs - 2000) : undefined,
        })
        if (oc.fileStat) openCodeStat = oc.fileStat
        if (oc.exists && !oc.skippedUnchanged) {
          openCodeSinceMs = Date.now()
          for (const binding of oc.stewardBindings) {
            setBoundedMapEntry(
              cachedStewardBindingsByKey,
              `${binding.hostRunId}\0${binding.foreignSessionId}`,
              binding,
              MAX_STEWARD_BINDINGS_CACHE,
            )
          }
          bundles.push(oc)
          if (oc.turnAnchors.length > 0) observedTurnAnchors.push(...oc.turnAnchors)
          if (oc.taskDispatches.length > 0) observedTaskDispatches.push(...oc.taskDispatches)
        }
      } catch (err) {
        console.warn(`[hivemind-daemon] OpenCode observer warning: ${err instanceof Error ? err.message : String(err)}`)
      }

      await Bun.sleep(0)
      if (isClosed()) return { updated: false, runsPersisted: 0 }

      try {
        const agy = await observeAntigravitySourcesAsync({
          projectIdsByRoot,
          headShaByProjectId,
          existingRunsByUri,
          stewardBindings: [...cachedStewardBindingsByKey.values()],
          fileCache: antigravityFileCache,
          yieldEvery: 10,
          ...(options.geminiDirs ? { geminiDirs: options.geminiDirs } : {}),
          ...(options.stewardAccountsDir ? { stewardAccountsDir: options.stewardAccountsDir } : {}),
        })
        if (
          agy.runs.length > 0 ||
          agy.foreignRunLinks.length > 0 ||
          agy.compactionEpochs.length > 0 ||
          agy.turnAnchors.length > 0 ||
          agy.taskDispatches.length > 0 ||
          (agy.commandEvents?.length ?? 0) > 0
        ) {
          bundles.push(agy)
        }
        if (agy.turnAnchors.length > 0) observedTurnAnchors.push(...agy.turnAnchors)
        if (agy.taskDispatches.length > 0) observedTaskDispatches.push(...agy.taskDispatches)
        for (const [convId, paths] of agy.userUploadsByConversationId) {
          if (paths.length === 0) continue
          const refs: ObservedAttachmentRef[] = paths.map((p) => ({
            name: path.basename(p),
            mime: null,
            path: p,
          }))
          userUploadsBySessionId.set(convId, refs)
          const mappedRunId = agy.conversationRunIds.get(convId)
          if (mappedRunId) userUploadsBySessionId.set(mappedRunId, refs)
        }
      } catch (err) {
        console.warn(`[hivemind-daemon] Antigravity observer warning: ${err instanceof Error ? err.message : String(err)}`)
      }

      await Bun.sleep(0)
      if (isClosed()) return { updated: false, runsPersisted: 0 }

      try {
        const t3 = observeT3CodeDb(options.t3DbPath, {
          projectIdsByRoot,
          headShaByProjectId,
          includeBatch: false,
          previousStat: t3Stat,
        })
        if (t3.fileStat) t3Stat = t3.fileStat
        if (t3.exists && !t3.skippedUnchanged && t3.runs.length > 0) {
          bundles.push(t3)
        }
      } catch (err) {
        console.warn(`[hivemind-daemon] T3 observer warning: ${err instanceof Error ? err.message : String(err)}`)
      }

      if (isClosed()) return { updated: false, runsPersisted: 0 }

      pollCount += 1
      const shouldRunMaintenance = pollCount % maintenanceEveryPolls === 0
      const observedCommandEvents: ObservedCommandEvent[] = []
      const refreshedActiveRunIds = new Set<string>()
      for (const b of bundles) {
        for (const r of b.runs) {
          if (r.status === "running" || r.status === "compacting") {
            refreshedActiveRunIds.add(r.run_id)
          }
        }
        if (b.commandEvents?.length) {
          observedCommandEvents.push(...b.commandEvents)
        }
      }

      const snapshotsByProjectId =
        observedCommandEvents.length > 0
          ? await prepareLiveProjectGitSnapshots(
              options.db,
              projects.map((p) => p.project_id),
            )
          : new Map<string, LiveProjectGitSnapshot>()

      if (isClosed()) return { updated: false, runsPersisted: 0 }

      const { runsPersisted, receiptsPersisted, orphansReconciled, distilledCount, handoffsStaged, affectedProjectIds } =
        await options.runSerialWrite(() => {
          if (isClosed()) {
            return {
              runsPersisted: 0,
              receiptsPersisted: 0,
              orphansReconciled: 0,
              distilledCount: 0,
              handoffsStaged: 0,
              affectedProjectIds: [] as readonly string[],
            }
          }
          const runsCount = bundles.length > 0 ? persistObservedBundles(options.db, bundles, persistedRunDigestById) : 0
          const orphans = reconcileOrphanRunningRunsInTx(options.db, Date.now(), refreshedActiveRunIds)
          const rcptRes = observedCommandEvents.length > 0
            ? persistObservedCommandEventsInTx(options.db, observedCommandEvents, snapshotsByProjectId)
            : { receiptsPersisted: 0, patternsSynthesized: 0 }
          const distilled = distillEngineBInTx(options.db, options.homeDir, {
            turnAnchors: observedTurnAnchors,
            taskDispatches: observedTaskDispatches,
            commandEvents: observedCommandEvents,
            userUploadsBySessionId,
            snapshotsByProjectId,
          })
          for (const projId of distilled.affectedProjectIds) {
            const root = projects.find((p) => p.project_id === projId)?.canonical_root
            if (root) refreshEngineBProjectViews(options.db, options.homeDir, projId, root, false)
          }
          const palaceRefreshIds = new Set<string>(distilled.affectedProjectIds)
          for (const reg of autoRegistered) palaceRefreshIds.add(reg.projectId)
          if (shouldRunMaintenance) {
            for (const p of projects) palaceRefreshIds.add(p.project_id)
          }
          for (const projId of palaceRefreshIds) {
            refreshPalaceProject(projId, true)
          }
          if (shouldRunMaintenance) runStoreMaintenance(options.db)
          return {
            runsPersisted: runsCount,
            receiptsPersisted: rcptRes.receiptsPersisted,
            orphansReconciled: orphans,
            distilledCount: distilled.distilledCount,
            handoffsStaged: distilled.handoffsStaged,
            affectedProjectIds: distilled.affectedProjectIds,
          }
        })
      const updated =
        autoRegistered.length > 0 ||
        runsPersisted > 0 ||
        receiptsPersisted > 0 ||
        orphansReconciled > 0 ||
        distilledCount > 0 ||
        handoffsStaged > 0
      if (updated) {
        options.sse.publish("hubUpdated", {
          kind: "observer_poll",
          runsPersisted,
          receiptsPersisted,
          orphansReconciled,
          distilledCount,
          handoffsStaged,
          affectedProjectIds,
        })
      }
      const vecDb = resolveVecDb()
      if (vecDb && !isClosed()) {
        const embedder = await getEmbedder()
        const embedRes = await processPendingEmbeddingsBatch(options.db, vecDb, embedder, { batchSize: 8 })
        if (!isClosed() && embedRes.embedded > 0) {
          await options.runSerialWrite(() => {
            if (!isClosed()) mineDualMemoryTunnels(options.db, vecDb)
          })
        }
      }
      return { updated, runsPersisted }
    } finally {
      observerInFlight = false
    }
  }

  syncWatchedProjects()
  const intervalMs = Math.max(250, Math.trunc(options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS))
  observerTimer = setInterval(() => {
    void pollObserversNow()
  }, intervalMs)
  observerTimer.unref?.()

  return {
    ensureWatched,
    syncWatchedProjects,
    pollObserversNow,
    stop(): void {
      if (stopped) return
      stopped = true
      if (observerTimer) {
        clearInterval(observerTimer)
        observerTimer = null
      }
      for (const watcher of watchers.values()) watcher.close()
      watchers.clear()
      if (options.vecDb === undefined) closeDaemonVectorDb(options.db)
    },
  }
}
