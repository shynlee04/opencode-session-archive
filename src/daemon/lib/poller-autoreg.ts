import type { Database } from "bun:sqlite"
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"
import {
  type CoChangeEdgeRecord,
  type CompactionEpochRecord,
  type ExecutionRunRecord,
  type ForeignRunLinkRecord,
  type GraphEdgeRecord,
  type VerificationReceiptRecord,
} from "../../core/index.ts"
import {
  computeCoveredPathsSha256,
  exportPortableLayer,
  inspectRepositoryGitIdentity,
  persistStageAScanResult,
  runStageADeterministicScan,
  type StageAScanResult,
} from "../../git-intel/index.ts"
import {
  assertExternalPathAllowed,
  defaultOpenCodeDbPath,
  defaultT3StateDbPath,
  discoverAntigravityRoots,
  queryExternalSqliteReadOnly,
  type ObservedRunBundle,
} from "../../observers/index.ts"
import {
  resolveHivemindHome,
  runImmediate,
  upsertCompactionEpoch,
  upsertExecutionRun,
  upsertForeignRunLink,
  upsertGraphEdge,
  writeMarkdownViews,
} from "../../store/index.ts"
import { queryHubSnapshot } from "../../store/readonly.ts"
import {
  IGNORED_REPOS_FILENAME,
  findEnclosingGitRoot,
  isAutoRegisterExcludedPath,
  isIgnoredRepoPath,
  normalizeRepoFilterPath,
  readIgnoredReposSync,
  setBoundedMapEntry,
} from "./client-autostart.ts"

export {
  IGNORED_REPOS_FILENAME,
  findEnclosingGitRoot,
  isAutoRegisterExcludedPath,
  isIgnoredRepoPath,
  normalizeRepoFilterPath,
  setBoundedMapEntry,
}

const MAX_CANDIDATE_ROOTS_PER_POLL = 64
const DEFAULT_MAX_AUTO_REGISTER_PER_POLL = 8
const MAX_PERSISTED_RUN_DIGESTS = 8_192

export interface IgnoredReposManifest {
  readonly version: 1
  readonly updated_at: number
  readonly paths: readonly string[]
}

export interface AutoRegisterObservedReposOptions {
  readonly db: Database
  readonly homeDir: string
  readonly opencodeDbPath?: string
  readonly geminiDirs?: readonly string[]
  readonly stewardAccountsDir?: string
  readonly t3DbPath?: string
  readonly allowAutoRegisterPrefixes?: readonly string[]
  readonly maxRegistrationsPerPoll?: number
  readonly attemptedFailedRoots?: Set<string>
  readonly ensureWatched?: (canonicalRoot: string) => void
  readonly scheduleAsyncWrite?: (fn: () => void) => Promise<void>
  readonly trackBackgroundTask?: (promise: Promise<unknown>) => void
}

export interface AutoRegisteredRepoEntry {
  readonly projectId: string
  readonly canonicalRoot: string
  readonly name: string
  readonly modulesCount: number
}

export function resolveIgnoredReposPath(homeDirInput?: string): string {
  return path.join(resolveHivemindHome(homeDirInput), IGNORED_REPOS_FILENAME)
}

export function loadIgnoredRepos(homeDirInput?: string): string[] {
  return readIgnoredReposSync(resolveHivemindHome(homeDirInput))
}

function writeIgnoredReposList(filePath: string, pathsList: readonly string[]): string[] {
  mkdirSync(path.dirname(filePath), { recursive: true })
  const normalized = [...new Set(pathsList.map(normalizeRepoFilterPath).filter(Boolean))].sort()
  const payload: IgnoredReposManifest = { version: 1, updated_at: Date.now(), paths: normalized }
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 })
  renameSync(tmpPath, filePath)
  return normalized
}

export function addIgnoredRepo(
  repoPath: string,
  homeDirInput?: string,
): { readonly added: boolean; readonly canonicalPath: string; readonly paths: readonly string[] } {
  const canonicalPath = normalizeRepoFilterPath(repoPath)
  if (!canonicalPath) throw new Error("Repo path must not be empty")
  const existing = loadIgnoredRepos(homeDirInput)
  const alreadyPresent = existing.includes(canonicalPath)
  const updated = alreadyPresent
    ? existing
    : writeIgnoredReposList(resolveIgnoredReposPath(homeDirInput), [...existing, canonicalPath])
  return { added: !alreadyPresent, canonicalPath, paths: updated }
}

export function removeIgnoredRepo(
  repoPath: string,
  homeDirInput?: string,
): { readonly removed: boolean; readonly canonicalPath: string; readonly paths: readonly string[] } {
  const canonicalPath = normalizeRepoFilterPath(repoPath)
  const rawResolved = path.resolve(repoPath.trim() || ".")
  const existing = loadIgnoredRepos(homeDirInput)
  const next = existing.filter((p) => p !== canonicalPath && p !== rawResolved)
  const removed = next.length !== existing.length
  const updated = removed ? writeIgnoredReposList(resolveIgnoredReposPath(homeDirInput), next) : existing
  return { removed, canonicalPath, paths: updated }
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
  if (!hub.project) return { viewsWritten: [], portableExported: false }
  const epochs: CompactionEpochRecord[] = (
    db.query("SELECT * FROM compaction_epoch WHERE project_id = ? ORDER BY ended_at DESC LIMIT 20").all(projectId) as Array<Record<string, unknown>>
  ).map((row) => ({ ...(row as unknown as CompactionEpochRecord), created_at: Number(row.ended_at ?? row.started_at ?? 0) }))
  const cochangeEdges = db
    .query("SELECT * FROM cochange_edge WHERE project_id = ? ORDER BY co_commits DESC LIMIT 200")
    .all(projectId) as CoChangeEdgeRecord[]
  const decisions = hub.notes.filter((n: { kind: string }) => n.kind === "decision")
  const views = writeMarkdownViews(homeDir, {
    project: hub.project, worktrees: hub.worktrees, workUnits: hub.workUnits, workstreams: hub.workstreams,
    runs: hub.runs, foreignRunLinks: hub.foreignRunLinks, epochs, patterns: hub.patterns, decisions,
    receipts: hub.receipts, modules: hub.modules, livingArtifacts: hub.livingArtifacts, cochangeEdges, deltas: hub.deltas,
  })
  let portableExported = false
  if (isPortableEnabledForRepo(canonicalRoot, explicitPortable)) {
    exportPortableLayer({
      repoRoot: canonicalRoot, project: hub.project, modules: hub.modules, decisions, patterns: hub.patterns, ensureGitattributes: true,
    })
    portableExported = true
  }
  return { viewsWritten: views.filesWritten, portableExported }
}

export function readFileHeadShaFast(
  gitCommonDir: string,
  gitDir: string,
): { headSha: string | null; defaultBranch: string } | null {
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

interface RankedCandidate {
  readonly rawPath: string
  readonly recency: number
  readonly seq: number
}

function getTableColumns(db: Database, tableName: string): Set<string> {
  const rows = db.query(`PRAGMA table_info(${tableName})`).all() as Array<{ name?: string }>
  return new Set(rows.map((r) => String(r.name ?? "").toLowerCase()).filter(Boolean))
}

function toRecencyEpochMs(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string" && value.trim()) {
    const num = Number(value)
    if (Number.isFinite(num)) return num
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

function collectTablePathCandidates(
  db: Database,
  table: string,
  pathCol: string,
  timeCol: string,
  whereSql: string,
  pushCandidate: (rawPath: string, recency: number) => void,
): void {
  const cols = getTableColumns(db, table)
  const sql = cols.has(timeCol)
    ? `SELECT ${pathCol} AS p, MAX(COALESCE(${timeCol}, 0)) AS recency FROM ${table} WHERE ${whereSql} GROUP BY ${pathCol} ORDER BY recency DESC`
    : `SELECT DISTINCT ${pathCol} AS p, 0 AS recency FROM ${table} WHERE ${whereSql}`
  const rows = db.query(sql).all() as Array<{ p: string; recency: unknown }>
  for (const r of rows) pushCandidate(r.p, toRecencyEpochMs(r.recency))
}

function collectOpenCodeCandidateRoots(
  opencodeDbPath: string,
  pushCandidate: (rawPath: string, recency: number) => void,
): void {
  if (!existsSync(opencodeDbPath)) return
  assertExternalPathAllowed(opencodeDbPath, "openCodeDbPath")
  queryExternalSqliteReadOnly(opencodeDbPath, (db) => {
    const tables = new Set(
      (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(
        (r) => r.name,
      ),
    )
    if (tables.has("project")) {
      collectTablePathCandidates(db, "project", "worktree", "time_updated", "worktree IS NOT NULL AND worktree != '' AND worktree != '/'", pushCandidate)
    }
    const sessionTable = tables.has("session_v2") ? "session_v2" : tables.has("session") ? "session" : null
    if (sessionTable) {
      collectTablePathCandidates(db, sessionTable, "directory", "time_updated", "directory IS NOT NULL AND directory != '' AND directory != '/'", pushCandidate)
    }
  })
}

function collectT3CandidateRoots(
  t3DbPath: string,
  pushCandidate: (rawPath: string, recency: number) => void,
): void {
  if (!existsSync(t3DbPath)) return
  assertExternalPathAllowed(t3DbPath, "t3StateDbPath")
  queryExternalSqliteReadOnly(t3DbPath, (db) => {
    const tables = new Set(
      (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(
        (r) => r.name,
      ),
    )
    if (tables.has("projection_projects")) {
      collectTablePathCandidates(db, "projection_projects", "workspace_root", "updated_at", "deleted_at IS NULL AND workspace_root IS NOT NULL AND workspace_root != ''", pushCandidate)
    }
    if (tables.has("projection_threads")) {
      collectTablePathCandidates(db, "projection_threads", "worktree_path", "updated_at", "deleted_at IS NULL AND worktree_path IS NOT NULL AND worktree_path != ''", pushCandidate)
    }
  })
}

function collectAntigravityCandidateRoots(
  geminiDirs: readonly string[] | undefined,
  stewardAccountsDir: string | undefined,
  pushCandidate: (rawPath: string, recency: number) => void,
): void {
  const roots = discoverAntigravityRoots({ geminiDirs, stewardAccountsDir })
  for (const spec of roots) {
    for (const sub of ["conversations", "implicit"]) {
      const subDir = path.join(spec.rootDir, sub)
      if (!existsSync(subDir)) continue
      try {
        for (const entry of readdirSync(subDir, { withFileTypes: true })) {
          if (!entry.isFile() || !entry.name.endsWith(".meta")) continue
          const metaPath = path.join(subDir, entry.name)
          assertExternalPathAllowed(metaPath, "antigravityMetaPath")
          try {
            const parsed = JSON.parse(readFileSync(metaPath, "utf8")) as { cwd?: unknown; workspace?: unknown }
            let mtime = 0
            try {
              mtime = statSync(metaPath).mtimeMs
            } catch {
              // intentional: unreadable mtime falls back to 0 recency
            }
            if (typeof parsed.cwd === "string" && parsed.cwd.trim()) pushCandidate(parsed.cwd.trim(), mtime)
            if (typeof parsed.workspace === "string" && parsed.workspace.trim()) {
              pushCandidate(parsed.workspace.trim(), mtime)
            }
          } catch {
            // intentional: skip malformed or partial Antigravity .meta files
          }
        }
      } catch {
        // intentional: skip unreadable Antigravity artifact subdirectories
      }
    }
  }
}

export function discoverCandidateRepoRootsFromHarnesses(options: {
  readonly opencodeDbPath?: string
  readonly geminiDirs?: readonly string[]
  readonly stewardAccountsDir?: string
  readonly t3DbPath?: string
  readonly ignoredPaths?: readonly string[]
  readonly allowAutoRegisterPrefixes?: readonly string[]
}): string[] {
  const rankedByNorm = new Map<string, RankedCandidate>()
  let seq = 0
  const pushCandidate = (rawPath: string, recency: number): void => {
    const trimmed = rawPath.trim()
    if (!trimmed) return
    const norm = normalizeRepoFilterPath(trimmed) || trimmed
    const prev = rankedByNorm.get(norm)
    if (!prev || recency > prev.recency) {
      rankedByNorm.set(norm, { rawPath: trimmed, recency, seq: prev ? prev.seq : seq++ })
    }
  }

  try {
    collectOpenCodeCandidateRoots(options.opencodeDbPath ?? defaultOpenCodeDbPath(), pushCandidate)
  } catch {
    // intentional: unreadable or absent OpenCode DB must not block auto-registration
  }
  try {
    collectT3CandidateRoots(options.t3DbPath ?? defaultT3StateDbPath(), pushCandidate)
  } catch {
    // intentional: unreadable or absent T3 DB must not block auto-registration
  }
  try {
    collectAntigravityCandidateRoots(options.geminiDirs, options.stewardAccountsDir, pushCandidate)
  } catch {
    // intentional: unreadable or absent Antigravity roots must not block auto-registration
  }

  const ignoredPaths = options.ignoredPaths ?? []
  const ordered = [...rankedByNorm.values()].sort((a, b) =>
    b.recency !== a.recency ? b.recency - a.recency : a.seq - b.seq,
  )

  const filtered: string[] = []
  for (const item of ordered) {
    if (isAutoRegisterExcludedPath(item.rawPath, options.allowAutoRegisterPrefixes)) continue
    if (isIgnoredRepoPath(item.rawPath, ignoredPaths)) continue
    filtered.push(item.rawPath)
    if (filtered.length >= MAX_CANDIDATE_ROOTS_PER_POLL) break
  }
  return filtered
}

function prepareAutoRegisterState(options: AutoRegisterObservedReposOptions) {
  const ignoredPaths = loadIgnoredRepos(options.homeDir)
  const existingRows = options.db
    .query("SELECT project_id, canonical_root FROM project")
    .all() as Array<{ project_id: string; canonical_root: string }>
  const knownRoots = new Set<string>(existingRows.map((r) => normalizeRepoFilterPath(r.canonical_root)))
  const knownIds = new Set<string>(existingRows.map((r) => r.project_id))
  const candidates = discoverCandidateRepoRootsFromHarnesses({
    opencodeDbPath: options.opencodeDbPath,
    geminiDirs: options.geminiDirs,
    stewardAccountsDir: options.stewardAccountsDir,
    t3DbPath: options.t3DbPath,
    ignoredPaths,
    allowAutoRegisterPrefixes: options.allowAutoRegisterPrefixes,
  })
  return { ignoredPaths, knownRoots, knownIds, candidates }
}

function resolveCandidateIdentity(
  candidate: string,
  ignoredPaths: readonly string[],
  knownRoots: Set<string>,
  knownIds: Set<string>,
  options: AutoRegisterObservedReposOptions,
): ReturnType<typeof inspectRepositoryGitIdentity> | null {
  if (
    isAutoRegisterExcludedPath(candidate, options.allowAutoRegisterPrefixes) ||
    isIgnoredRepoPath(candidate, ignoredPaths)
  ) {
    return null
  }
  const normalizedCandidate = normalizeRepoFilterPath(candidate)
  if (!normalizedCandidate || knownRoots.has(normalizedCandidate)) return null
  if (options.attemptedFailedRoots?.has(normalizedCandidate)) return null
  const gitRoot = findEnclosingGitRoot(normalizedCandidate, options.allowAutoRegisterPrefixes)
  if (!gitRoot) {
    options.attemptedFailedRoots?.add(normalizedCandidate)
    return null
  }
  if (knownRoots.has(gitRoot) || options.attemptedFailedRoots?.has(gitRoot)) return null
  let identity: ReturnType<typeof inspectRepositoryGitIdentity>
  try {
    identity = inspectRepositoryGitIdentity(gitRoot)
  } catch {
    // intentional: non-git or inaccessible directory is cached and skipped on future ticks
    options.attemptedFailedRoots?.add(normalizedCandidate)
    options.attemptedFailedRoots?.add(gitRoot)
    return null
  }
  if (
    isAutoRegisterExcludedPath(identity.canonicalRoot, options.allowAutoRegisterPrefixes) ||
    isIgnoredRepoPath(identity.canonicalRoot, ignoredPaths) ||
    knownRoots.has(identity.canonicalRoot) ||
    knownIds.has(identity.projectId)
  ) {
    knownRoots.add(identity.canonicalRoot)
    return null
  }
  return identity
}

function finalizeRegisteredScan(
  scan: StageAScanResult,
  knownRoots: Set<string>,
  knownIds: Set<string>,
  options: AutoRegisterObservedReposOptions,
): AutoRegisteredRepoEntry {
  refreshProjectViewsFromDb(options.db, options.homeDir, scan.project.project_id, scan.project.canonical_root, false)
  options.ensureWatched?.(scan.project.canonical_root)
  knownRoots.add(scan.project.canonical_root)
  knownIds.add(scan.project.project_id)
  return {
    projectId: scan.project.project_id,
    canonicalRoot: scan.project.canonical_root,
    name: scan.project.name,
    modulesCount: scan.modules.length,
  }
}

function registerResolvedIdentity(
  identity: ReturnType<typeof inspectRepositoryGitIdentity>,
  knownRoots: Set<string>,
  knownIds: Set<string>,
  options: AutoRegisterObservedReposOptions,
): AutoRegisteredRepoEntry {
  const scan = runStageADeterministicScan({
    repoRoot: identity.canonicalRoot,
    db: options.db,
    computeAsyncPatchIds: true,
    scheduleAsyncWrite: options.scheduleAsyncWrite,
  })
  if (scan.pendingPatchIdPromise) options.trackBackgroundTask?.(scan.pendingPatchIdPromise)
  return finalizeRegisteredScan(scan, knownRoots, knownIds, options)
}

function markFailedCandidate(attemptedFailedRoots: Set<string> | undefined, candidate: string, canonicalRoot?: string): void {
  if (!attemptedFailedRoots) return
  if (canonicalRoot) attemptedFailedRoots.add(canonicalRoot)
  const norm = normalizeRepoFilterPath(candidate)
  if (norm) attemptedFailedRoots.add(norm)
}

export function autoRegisterObservedRepos(
  options: AutoRegisterObservedReposOptions,
): AutoRegisteredRepoEntry[] {
  const { ignoredPaths, knownRoots, knownIds, candidates } = prepareAutoRegisterState(options)
  const maxPerPoll = Math.max(1, Math.trunc(options.maxRegistrationsPerPoll ?? MAX_CANDIDATE_ROOTS_PER_POLL))
  const registered: AutoRegisteredRepoEntry[] = []
  for (const candidate of candidates) {
    if (registered.length >= maxPerPoll) break
    const identity = resolveCandidateIdentity(candidate, ignoredPaths, knownRoots, knownIds, options)
    if (!identity) continue
    try {
      registered.push(registerResolvedIdentity(identity, knownRoots, knownIds, options))
    } catch {
      // intentional: corrupt or unreadable repo is cached as failed without aborting remaining candidates
      markFailedCandidate(options.attemptedFailedRoots, candidate, identity.canonicalRoot)
    }
  }
  return registered
}

export async function autoRegisterObservedReposAsync(
  options: AutoRegisterObservedReposOptions,
  helpers: {
    readonly runSerialWrite: <T>(fn: () => T | Promise<T>) => Promise<T>
    readonly yieldEventLoop: () => Promise<void>
    readonly isClosed: () => boolean
    readonly stageAScanOffThread?: (canonicalRoot: string) => Promise<StageAScanResult>
  },
): Promise<AutoRegisteredRepoEntry[]> {
  if (helpers.isClosed()) return []
  const { ignoredPaths, knownRoots, knownIds, candidates } = prepareAutoRegisterState(options)
  const maxPerPoll = Math.max(1, Math.trunc(options.maxRegistrationsPerPoll ?? DEFAULT_MAX_AUTO_REGISTER_PER_POLL))
  const registered: AutoRegisteredRepoEntry[] = []
  const runInThreadFallback = async (
    candidate: string,
    identity: ReturnType<typeof inspectRepositoryGitIdentity>,
  ): Promise<AutoRegisteredRepoEntry | null> => {
    try {
      return await helpers.runSerialWrite(() => {
        if (helpers.isClosed()) return null
        if (options.db.query("SELECT project_id FROM project WHERE project_id = ? LIMIT 1").get(identity.projectId)) {
          knownRoots.add(identity.canonicalRoot)
          knownIds.add(identity.projectId)
          options.ensureWatched?.(identity.canonicalRoot)
          return null
        }
        return registerResolvedIdentity(identity, knownRoots, knownIds, options)
      })
    } catch {
      // intentional: corrupt or unreadable repo is cached as failed without aborting remaining candidates
      if (!helpers.isClosed()) markFailedCandidate(options.attemptedFailedRoots, candidate, identity.canonicalRoot)
      return null
    }
  }
  for (const candidate of candidates) {
    if (helpers.isClosed() || registered.length >= maxPerPoll) break
    await helpers.yieldEventLoop()
    if (helpers.isClosed()) break
    const identity = resolveCandidateIdentity(candidate, ignoredPaths, knownRoots, knownIds, options)
    if (!identity || helpers.isClosed()) continue
    await helpers.yieldEventLoop()
    if (helpers.isClosed()) break
    let entry: AutoRegisteredRepoEntry | null = null
    if (helpers.stageAScanOffThread) {
      try {
        // Pure read-only Git/FS scan in worker (0 SQLite handles in worker, 0 writeChain lock during scan)
        const scan = await helpers.stageAScanOffThread(identity.canonicalRoot)
        if (!helpers.isClosed()) {
          entry = await helpers.runSerialWrite(() => {
            if (helpers.isClosed()) return null
            if (options.db.query("SELECT project_id FROM project WHERE project_id = ? LIMIT 1").get(scan.project.project_id)) {
              knownRoots.add(scan.project.canonical_root)
              knownIds.add(scan.project.project_id)
              options.ensureWatched?.(scan.project.canonical_root)
              return null
            }
            persistStageAScanResult(options.db, scan)
            return finalizeRegisteredScan(scan, knownRoots, knownIds, options)
          })
        }
      } catch (err) {
        if (!helpers.isClosed()) {
          if (err instanceof Error && err.name === "PollerWorkerUnavailableError") {
            entry = await runInThreadFallback(candidate, identity)
          } else {
            markFailedCandidate(options.attemptedFailedRoots, candidate, identity.canonicalRoot)
          }
        }
      }
    } else {
      entry = await runInThreadFallback(candidate, identity)
    }
    if (entry && !helpers.isClosed()) registered.push(entry)
    await helpers.yieldEventLoop()
  }
  return registered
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
    const existingRunRows = db
      .query(
        "SELECT run_id, status, step_count, tok_in, tok_out, last_event_at, title, model_ref, end_head_sha, parent_run_id, supersedes_run_id, worktree_id FROM execution_run",
      )
      .all() as Array<{
      run_id: string
      status: string
      step_count: number
      tok_in: number
      tok_out: number
      last_event_at: number
      title: string
      model_ref: string | null
      end_head_sha: string | null
      parent_run_id: string | null
      supersedes_run_id: string | null
      worktree_id: string | null
    }>
    const knownRunIds = new Set(existingRunRows.map((r) => r.run_id))
    const existingRunRowById = new Map(existingRunRows.map((r) => [r.run_id, r]))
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
      if (knownRunIds.has(run.run_id)) {
        if (persistedRunDigestById?.get(run.run_id) === fp) {
          continue
        }
        const prevRow = existingRunRowById.get(run.run_id)
        if (
          prevRow &&
          prevRow.status === run.status &&
          prevRow.step_count === run.step_count &&
          prevRow.tok_in === run.tok_in &&
          prevRow.tok_out === run.tok_out &&
          prevRow.last_event_at === run.last_active_at &&
          prevRow.title === run.title &&
          (prevRow.model_ref ?? null) === (run.model_ref ?? null) &&
          (prevRow.parent_run_id ?? null) === (run.parent_run_id ?? null) &&
          (prevRow.supersedes_run_id ?? null) === (run.supersedes_run_id ?? null) &&
          (prevRow.worktree_id ?? null) === (run.worktree_id ?? null) &&
          ((prevRow.end_head_sha ?? null) === (run.last_head_sha ?? null) ||
            (prevRow.end_head_sha !== null && run.last_active_at <= prevRow.last_event_at))
        ) {
          if (persistedRunDigestById) {
            setBoundedMapEntry(persistedRunDigestById, run.run_id, fp, MAX_PERSISTED_RUN_DIGESTS)
          }
          continue
        }
      }
      upsertExecutionRun(db, run)
      knownRunIds.add(run.run_id)
      if (persistedRunDigestById) {
        setBoundedMapEntry(persistedRunDigestById, run.run_id, fp, MAX_PERSISTED_RUN_DIGESTS)
      }
      persisted += 1
    }

    if (allLinks.length > 0) {
      const existingLinks = new Map<string, number>(
        (
          db.query("SELECT host_run_id, foreign_run_id, last_verified_at FROM foreign_run_link").all() as Array<{
            host_run_id: string
            foreign_run_id: string
            last_verified_at: number
          }>
        ).map((l) => [`${l.host_run_id}\0${l.foreign_run_id}`, l.last_verified_at]),
      )
      for (const link of allLinks) {
        if (!knownRunIds.has(link.host_run_id) || !knownRunIds.has(link.foreign_run_id)) continue
        const prevVerified = existingLinks.get(`${link.host_run_id}\0${link.foreign_run_id}`)
        if (prevVerified !== undefined && prevVerified >= link.observed_at) continue
        upsertForeignRunLink(db, link)
      }
    }
    if (allEpochs.length > 0) {
      const existingEpochIds = new Set(
        (db.query("SELECT epoch_id FROM compaction_epoch").all() as Array<{ epoch_id: string }>).map(
          (e) => e.epoch_id,
        ),
      )
      for (const ep of allEpochs) {
        if (!knownRunIds.has(ep.run_id) || existingEpochIds.has(ep.epoch_id)) continue
        upsertCompactionEpoch(db, ep)
        existingEpochIds.add(ep.epoch_id)
      }
    }
    if (allEdges.length > 0) {
      const isRegisteredEdgeEndpoint = (id: string): boolean => {
        if (id.startsWith("run_")) return knownRunIds.has(id)
        if (id.startsWith("prj_")) return registeredProjects.has(id)
        return knownRunIds.has(id) || registeredProjects.has(id)
      }
      const existingGraphEdges = new Set(
        (
          db.query("SELECT src_id, dst_id, edge_kind FROM ecosystem_edge WHERE valid_to IS NULL").all() as Array<{
            src_id: string
            dst_id: string
            edge_kind: string
          }>
        ).map((e) => `${e.src_id}\0${e.dst_id}\0${e.edge_kind}`),
      )
      for (const edge of allEdges) {
        if (!isRegisteredEdgeEndpoint(edge.src_id) || !isRegisteredEdgeEndpoint(edge.dst_id)) continue
        const key = `${edge.src_id}\0${edge.dst_id}\0${edge.edge_kind}`
        if (existingGraphEdges.has(key)) continue
        upsertGraphEdge(db, edge)
        existingGraphEdges.add(key)
      }
    }
  })
  return persisted
}
