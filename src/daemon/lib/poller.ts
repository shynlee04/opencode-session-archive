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
  type CompactionEpochRecord,
  type ExecutionRunRecord,
  type ForeignRunLinkRecord,
  type GraphEdgeRecord,
  type LearnedPatternCategory,
  type VerificationReceiptRecord,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import {
  classifyDeltaMateriality,
  computeCoveredPathsSha256,
  computeDirtyTreeDigest,
  exportPortableLayer,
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
  type FileStatStamp,
  type ObservedCommandEvent,
  type ObservedRunBundle,
  type StewardBindingLink,
} from "../../observers/index.ts"
import {
  runImmediate,
  runStoreMaintenance,
  upsertCompactionEpoch,
  upsertExecutionRun,
  upsertForeignRunLink,
  upsertGraphEdge,
  upsertLearnedPattern,
  upsertVerificationReceipt,
  writeMarkdownViews,
} from "../../store/index.ts"
import { queryHubSnapshot } from "../../store/readonly.ts"
import type { SseBroker } from "./sse.ts"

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
const MAX_PERSISTED_RUN_DIGESTS = 8_192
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

function setBoundedMapEntry<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (map.has(key)) map.delete(key)
  map.set(key, value)
  while (map.size > maxSize) {
    const oldestKey = map.keys().next().value
    if (oldestKey === undefined) break
    map.delete(oldestKey)
  }
}

export function isPortableEnabledForRepo(canonicalRoot: string, explicitFlag = false): boolean {
  if (explicitFlag) return true
  const portableDir = path.join(canonicalRoot, ".hivemind")
  return (
    existsSync(path.join(portableDir, "decisions.jsonl")) ||
    existsSync(path.join(portableDir, "patterns.jsonl")) ||
    existsSync(path.join(portableDir, "map.md"))
  )
}

export function refreshProjectViewsFromDb(
  db: Database,
  homeDir: string,
  projectId: string,
  canonicalRoot: string,
  explicitPortable = false,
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
  if (isPortableEnabledForRepo(canonicalRoot, explicitPortable)) {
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

export function invalidateStaleReceiptsInTx(
  db: Database,
  canonicalRoot: string,
  projectId: string,
  currentHeadSha: string,
  currentDirtyDigest?: string,
  currentCommand?: string,
): number {
  const activeReceipts = db
    .query("SELECT * FROM verification_receipt WHERE project_id = ? AND is_stale = 0")
    .all(projectId) as VerificationReceiptRecord[]
  if (activeReceipts.length === 0) return 0

  const allCoveredPaths = activeReceipts.flatMap((r) => {
    try {
      const parsed = JSON.parse(r.covered_paths_sha256_json) as Record<string, string>
      return parsed && typeof parsed === "object" ? Object.keys(parsed) : []
    } catch {
      // intentional: malformed covered_paths_sha256_json treated as stale below
      return []
    }
  })
  let liveCoveredMap: Record<string, string> = {}
  try {
    liveCoveredMap = computeCoveredPathsSha256(canonicalRoot, allCoveredPaths)
  } catch {
    // intentional: escaping or unreadable stored covered path fails closed to stale
    liveCoveredMap = {}
  }
  const markStale = db.query("UPDATE verification_receipt SET is_stale = 1 WHERE receipt_id = ?")

  let invalidated = 0
  for (const r of activeReceipts) {
    let coveredChanged = false
    try {
      const prevCovered = JSON.parse(r.covered_paths_sha256_json) as Record<string, string>
      for (const [relPath, expectedHash] of Object.entries(prevCovered)) {
        if (liveCoveredMap[relPath] !== expectedHash) {
          coveredChanged = true
          break
        }
      }
    } catch {
      // intentional: malformed covered map fails closed to stale
      coveredChanged = true
    }

    const headChanged = r.git_head_sha !== currentHeadSha
    const digestChanged = currentDirtyDigest !== undefined && r.dirty_tree_digest !== currentDirtyDigest
    const sameCmd = currentCommand !== undefined && r.command === currentCommand

    if (headChanged || digestChanged || coveredChanged || sameCmd) {
      markStale.run(r.receipt_id)
      invalidated += 1
    }
  }
  return invalidated
}

function orderRunsTopologically(runs: readonly ExecutionRunRecord[]): ExecutionRunRecord[] {
  const byId = new Map(runs.map((r) => [r.run_id, r]))
  const visited = new Set<string>()
  const visiting = new Set<string>()
  const ordered: ExecutionRunRecord[] = []
  const visit = (run: ExecutionRunRecord) => {
    if (visited.has(run.run_id) || visiting.has(run.run_id)) return
    visiting.add(run.run_id)
    if (run.parent_run_id && byId.has(run.parent_run_id)) visit(byId.get(run.parent_run_id)!)
    if (run.supersedes_run_id && byId.has(run.supersedes_run_id)) visit(byId.get(run.supersedes_run_id)!)
    visiting.delete(run.run_id)
    visited.add(run.run_id)
    ordered.push(run)
  }
  for (const r of runs) visit(r)
  return ordered
}

function computeRunFingerprint(run: ExecutionRunRecord): string {
  return [
    run.status,
    run.step_count,
    run.tok_in,
    run.tok_out,
    run.last_active_at,
    run.title,
    run.model_ref ?? "",
    run.last_head_sha ?? "",
    run.parent_run_id ?? "",
    run.supersedes_run_id ?? "",
  ].join("|")
}

export function persistObservedBundles(
  db: Database,
  bundles: readonly ObservedRunBundle[],
  persistedRunDigestById?: Map<string, string>,
): number {
  const registeredProjects = new Set(
    (db.query("SELECT project_id FROM project").all() as Array<{ project_id: string }>).map((r) => r.project_id),
  )
  if (registeredProjects.size === 0) return 0

  const allRuns: ExecutionRunRecord[] = []
  const allLinks: ForeignRunLinkRecord[] = []
  const allEpochs: CompactionEpochRecord[] = []
  const allEdges: GraphEdgeRecord[] = []
  for (const bundle of bundles) {
    for (const r of bundle.runs) {
      if (registeredProjects.has(r.project_id)) allRuns.push(r)
    }
    allLinks.push(...bundle.foreignRunLinks)
    for (const ep of bundle.compactionEpochs) {
      if (registeredProjects.has(ep.project_id)) allEpochs.push(ep)
    }
    allEdges.push(...bundle.graphEdges)
  }
  if (allRuns.length === 0 && allLinks.length === 0 && allEpochs.length === 0 && allEdges.length === 0) {
    return 0
  }

  let persisted = 0
  runImmediate(db, () => {
    const knownRunIds = new Set(
      (db.query("SELECT run_id FROM execution_run").all() as Array<{ run_id: string }>).map((r) => r.run_id),
    )
    const knownWorktreeIds = new Set(
      (db.query("SELECT worktree_id FROM worktree").all() as Array<{ worktree_id: string }>).map((r) => r.worktree_id),
    )

    for (const rawRun of orderRunsTopologically(allRuns)) {
      const parentRunId =
        rawRun.parent_run_id && rawRun.parent_run_id !== rawRun.run_id && knownRunIds.has(rawRun.parent_run_id)
          ? rawRun.parent_run_id
          : null
      const supersedesRunId =
        rawRun.supersedes_run_id &&
        rawRun.supersedes_run_id !== rawRun.run_id &&
        knownRunIds.has(rawRun.supersedes_run_id)
          ? rawRun.supersedes_run_id
          : null
      const worktreeId = rawRun.worktree_id && knownWorktreeIds.has(rawRun.worktree_id) ? rawRun.worktree_id : null
      const run: ExecutionRunRecord = {
        ...rawRun,
        parent_run_id: parentRunId,
        supersedes_run_id: supersedesRunId,
        worktree_id: worktreeId,
      }
      const fp = computeRunFingerprint(run)
      if (knownRunIds.has(run.run_id) && persistedRunDigestById?.get(run.run_id) === fp) {
        continue
      }
      upsertExecutionRun(db, run)
      knownRunIds.add(run.run_id)
      if (persistedRunDigestById) {
        setBoundedMapEntry(persistedRunDigestById, run.run_id, fp, MAX_PERSISTED_RUN_DIGESTS)
      }
      persisted += 1
    }

    for (const link of allLinks) {
      if (knownRunIds.has(link.host_run_id) && knownRunIds.has(link.foreign_run_id)) {
        upsertForeignRunLink(db, link)
      }
    }
    for (const ep of allEpochs) {
      if (knownRunIds.has(ep.run_id)) {
        upsertCompactionEpoch(db, ep)
      }
    }
    const isRegisteredEdgeEndpoint = (id: string): boolean => {
      if (id.startsWith("run_")) return knownRunIds.has(id)
      if (id.startsWith("prj_")) return registeredProjects.has(id)
      return knownRunIds.has(id) || registeredProjects.has(id)
    }
    for (const edge of allEdges) {
      if (isRegisteredEdgeEndpoint(edge.src_id) && isRegisteredEdgeEndpoint(edge.dst_id)) {
        upsertGraphEdge(db, edge)
      }
    }
  })
  return persisted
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
  const runRows = db.query("SELECT run_id, project_id, work_unit_id FROM execution_run").all() as Array<{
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
    const prevSameCmdQuery = db.query("SELECT * FROM verification_receipt WHERE project_id = ? AND command = ? ORDER BY executed_at DESC LIMIT 1")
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
      const prevSameCmd = prevSameCmdQuery.get(projectId, ev.command) as VerificationReceiptRecord | null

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
    .query("SELECT run_id FROM execution_run WHERE status IN ('running', 'compacting') AND MAX(last_active_at, started_at) < ?")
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
  let pollCount = 0
  const maintenanceEveryPolls = Math.max(1, Math.trunc(options.maintenanceEveryPolls ?? DEFAULT_MAINTENANCE_EVERY_POLLS))

  const isClosed = (): boolean => stopped || options.isStopping?.() === true

  const handleGitChange = async (canonicalRoot: string): Promise<void> => {
    if (isClosed() || !existsSync(canonicalRoot)) return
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
        refreshProjectViewsFromDb(options.db, options.homeDir, scan.project.project_id, canonicalRoot, false)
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
    const rows = options.db.query("SELECT canonical_root FROM project").all() as Array<{ canonical_root: string }>
    for (const row of rows) {
      ensureWatched(row.canonical_root)
    }
  }

  const pollObserversNow = async (): Promise<{ readonly updated: boolean; readonly runsPersisted: number }> => {
    if (isClosed() || observerInFlight) return { updated: false, runsPersisted: 0 }
    observerInFlight = true
    try {
      const projects = options.db
        .query("SELECT project_id, canonical_root, last_head_sha FROM project")
        .all() as Array<{ project_id: string; canonical_root: string; last_head_sha: string | null }>
      if (projects.length === 0) return { updated: false, runsPersisted: 0 }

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

      const openRuns = options.db
        .query("SELECT * FROM execution_run WHERE status IN ('running', 'waiting_human', 'compacting')")
        .all() as ExecutionRunRecord[]
      const existingRunsByUri = new Map<string, ExecutionRunRecord>(openRuns.map((r) => [r.native_uri, r]))
      const activeOpenCodeSessionIds = openRuns
        .filter((r) => r.native_uri.startsWith("opencode://session/"))
        .map((r) => r.native_uri.slice("opencode://session/".length))

      const bundles: ObservedRunBundle[] = []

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
          (agy.commandEvents?.length ?? 0) > 0
        ) {
          bundles.push(agy)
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

      const { runsPersisted, receiptsPersisted, orphansReconciled } = await options.runSerialWrite(() => {
        if (isClosed()) return { runsPersisted: 0, receiptsPersisted: 0, orphansReconciled: 0 }
        const runsCount = bundles.length > 0 ? persistObservedBundles(options.db, bundles, persistedRunDigestById) : 0
        const orphans = reconcileOrphanRunningRunsInTx(options.db, Date.now(), refreshedActiveRunIds)
        const rcptRes = observedCommandEvents.length > 0
          ? persistObservedCommandEventsInTx(options.db, observedCommandEvents, snapshotsByProjectId)
          : { receiptsPersisted: 0, patternsSynthesized: 0 }
        if (shouldRunMaintenance) runStoreMaintenance(options.db)
        return { runsPersisted: runsCount, receiptsPersisted: rcptRes.receiptsPersisted, orphansReconciled: orphans }
      })
      const updated = runsPersisted > 0 || receiptsPersisted > 0 || orphansReconciled > 0
      if (updated) {
        options.sse.publish("hubUpdated", { kind: "observer_poll", runsPersisted, receiptsPersisted, orphansReconciled })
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
    },
  }
}

export function readFileHeadShaFast(gitCommonDir: string, gitDir: string): { headSha: string | null; defaultBranch: string } | null {
  try {
    const headRaw = readFileSync(path.join(gitDir, "HEAD"), "utf8").trim()
    if (/^[0-9a-f]{40}$/i.test(headRaw)) {
      return { headSha: headRaw.toLowerCase(), defaultBranch: "HEAD" }
    }
    if (headRaw.startsWith("ref: ")) {
      const refRel = headRaw.slice("ref: ".length).trim()
      const branch = refRel.replace(/^refs\/heads\//, "") || "main"
      const refFile = path.join(gitCommonDir, refRel)
      if (existsSync(refFile)) {
        const sha = readFileSync(refFile, "utf8").trim().toLowerCase()
        if (/^[0-9a-f]{40}$/.test(sha)) {
          return { headSha: sha, defaultBranch: branch }
        }
      }
      return { headSha: null, defaultBranch: branch }
    }
    return null
  } catch {
    // intentional: packed-refs or unusual git layouts fall back to full git subprocess inspection
    return null
  }
}
