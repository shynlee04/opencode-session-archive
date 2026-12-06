import type { Database } from "bun:sqlite"
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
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
  runStageADeterministicScan,
} from "../../git-intel/index.ts"
import {
  assertExternalPathAllowed,
  defaultOpenCodeDbPath,
  defaultT3StateDbPath,
  discoverAntigravityRoots,
  queryExternalSqliteReadOnly,
  safeRealpath,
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

export const IGNORED_REPOS_FILENAME = "ignored-repos.json"
const MAX_CANDIDATE_ROOTS_PER_POLL = 64
const MAX_PERSISTED_RUN_DIGESTS = 8_192

export function setBoundedMapEntry<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (map.has(key)) map.delete(key)
  map.set(key, value)
  while (map.size > maxSize) {
    const oldestKey = map.keys().next().value
    if (oldestKey === undefined) break
    map.delete(oldestKey)
  }
}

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
  const homeDir = resolveHivemindHome(homeDirInput)
  return path.join(homeDir, IGNORED_REPOS_FILENAME)
}

export function normalizeRepoFilterPath(rawPath: string): string {
  const trimmed = rawPath.trim()
  if (!trimmed) return ""
  const resolved = path.resolve(trimmed)
  try {
    return safeRealpath(resolved)
  } catch {
    // intentional: fall back to path.resolve when target path no longer exists on disk
    return resolved
  }
}

export function loadIgnoredRepos(homeDirInput?: string): string[] {
  const filePath = resolveIgnoredReposPath(homeDirInput)
  if (!existsSync(filePath)) return []
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as unknown
    const list = Array.isArray(raw)
      ? raw
      : raw && typeof raw === "object" && Array.isArray((raw as { paths?: unknown }).paths)
        ? (raw as { paths: unknown[] }).paths
        : []
    const deduped = new Set<string>()
    for (const item of list) {
      if (typeof item !== "string") continue
      const normalized = normalizeRepoFilterPath(item)
      if (normalized) deduped.add(normalized)
    }
    return [...deduped].sort()
  } catch {
    // intentional: corrupt ignored-repos.json degrades safely to empty ignore set
    return []
  }
}

function writeIgnoredReposList(filePath: string, pathsList: readonly string[]): string[] {
  const dir = path.dirname(filePath)
  mkdirSync(dir, { recursive: true })
  const normalized = [...new Set(pathsList.map(normalizeRepoFilterPath).filter(Boolean))].sort()
  const payload: IgnoredReposManifest = {
    version: 1,
    updated_at: Date.now(),
    paths: normalized,
  }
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
  if (!canonicalPath) {
    throw new Error("Repo path must not be empty")
  }
  const filePath = resolveIgnoredReposPath(homeDirInput)
  const existing = loadIgnoredRepos(homeDirInput)
  const alreadyPresent = existing.includes(canonicalPath)
  const updated = alreadyPresent ? existing : writeIgnoredReposList(filePath, [...existing, canonicalPath])
  return { added: !alreadyPresent, canonicalPath, paths: updated }
}

export function removeIgnoredRepo(
  repoPath: string,
  homeDirInput?: string,
): { readonly removed: boolean; readonly canonicalPath: string; readonly paths: readonly string[] } {
  const canonicalPath = normalizeRepoFilterPath(repoPath)
  const rawResolved = path.resolve(repoPath.trim() || ".")
  const filePath = resolveIgnoredReposPath(homeDirInput)
  const existing = loadIgnoredRepos(homeDirInput)
  const next = existing.filter((p) => p !== canonicalPath && p !== rawResolved)
  const removed = next.length !== existing.length
  const updated = removed ? writeIgnoredReposList(filePath, next) : existing
  return { removed, canonicalPath, paths: updated }
}

export function isIgnoredRepoPath(candidatePath: string, ignoredPaths: readonly string[]): boolean {
  if (ignoredPaths.length === 0) return false
  const normalized = normalizeRepoFilterPath(candidatePath)
  const resolved = path.resolve(candidatePath.trim() || ".")
  for (const ignored of ignoredPaths) {
    if (!ignored) continue
    if (
      normalized === ignored ||
      normalized.startsWith(`${ignored}/`) ||
      resolved === ignored ||
      resolved.startsWith(`${ignored}/`)
    ) {
      return true
    }
  }
  return false
}

const AUTOREG_EXCLUDED_SEGMENTS = new Set([
  ".hivemind",
  ".git",
  "node_modules",
  ".agents",
  ".claude",
  ".codex",
  ".cursor",
  ".gemini",
  ".opencode",
  ".config",
  ".local",
  ".audit",
  ".obsidian",
  ".local-builds",
  "dist",
  "build",
])

export function isAutoRegisterExcludedPath(candidatePath: string): boolean {
  const trimmed = candidatePath.trim()
  if (!trimmed || trimmed === "/") return true
  const rawSlashed = trimmed.replaceAll("\\", "/")
  const normalized = normalizeRepoFilterPath(rawSlashed).replaceAll("\\", "/")
  const checks = [rawSlashed, path.resolve(rawSlashed).replaceAll("\\", "/"), normalized]

  for (const p of checks) {
    if (!p || p === "/") return true
    if (
      p === "/tmp" ||
      p.startsWith("/tmp/") ||
      p === "/private/tmp" ||
      p.startsWith("/private/tmp/") ||
      p === "/var/folders" ||
      p.startsWith("/var/folders/") ||
      p === "/private/var/folders" ||
      p.startsWith("/private/var/folders/") ||
      p === "/var/tmp" ||
      p.startsWith("/var/tmp/") ||
      p === "/private/var/tmp" ||
      p.startsWith("/private/var/tmp/")
    ) {
      return true
    }
    const segments = p.split("/").filter(Boolean)
    if (
      segments.some(
        (seg) =>
          AUTOREG_EXCLUDED_SEGMENTS.has(seg) ||
          seg.includes("-rollback-") ||
          seg.startsWith(".desk-gate"),
      )
    ) {
      return true
    }
  }
  return false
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
  const decisions = hub.notes.filter((n: { kind: string }) => n.kind === "decision")
  const views = writeMarkdownViews(homeDir, {
    project: hub.project,
    worktrees: hub.worktrees,
    workUnits: hub.workUnits,
    workstreams: hub.workstreams,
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

function collectOpenCodeCandidateRoots(opencodeDbPath: string, out: Set<string>): void {
  if (!existsSync(opencodeDbPath)) return
  assertExternalPathAllowed(opencodeDbPath, "openCodeDbPath")
  queryExternalSqliteReadOnly(opencodeDbPath, (db) => {
    const tableRows = db
      .query("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>
    const tables = new Set(tableRows.map((r) => r.name))
    if (tables.has("project")) {
      const rows = db
        .query("SELECT DISTINCT worktree FROM project WHERE worktree IS NOT NULL AND worktree != '' AND worktree != '/'")
        .all() as Array<{ worktree: string }>
      for (const r of rows) out.add(r.worktree)
    }
    const sessionTable = tables.has("session_v2") ? "session_v2" : tables.has("session") ? "session" : null
    if (sessionTable) {
      const rows = db
        .query(`SELECT DISTINCT directory FROM ${sessionTable} WHERE directory IS NOT NULL AND directory != '' AND directory != '/'`)
        .all() as Array<{ directory: string }>
      for (const r of rows) out.add(r.directory)
    }
  })
}

function collectT3CandidateRoots(t3DbPath: string, out: Set<string>): void {
  if (!existsSync(t3DbPath)) return
  assertExternalPathAllowed(t3DbPath, "t3StateDbPath")
  queryExternalSqliteReadOnly(t3DbPath, (db) => {
    const tableRows = db
      .query("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>
    const tables = new Set(tableRows.map((r) => r.name))
    if (tables.has("projection_projects")) {
      const rows = db
        .query("SELECT DISTINCT workspace_root FROM projection_projects WHERE deleted_at IS NULL AND workspace_root IS NOT NULL AND workspace_root != ''")
        .all() as Array<{ workspace_root: string }>
      for (const r of rows) out.add(r.workspace_root)
    }
    if (tables.has("projection_threads")) {
      const rows = db
        .query("SELECT DISTINCT worktree_path FROM projection_threads WHERE deleted_at IS NULL AND worktree_path IS NOT NULL AND worktree_path != ''")
        .all() as Array<{ worktree_path: string }>
      for (const r of rows) out.add(r.worktree_path)
    }
  })
}

function collectAntigravityCandidateRoots(
  geminiDirs: readonly string[] | undefined,
  stewardAccountsDir: string | undefined,
  out: Set<string>,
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
            if (typeof parsed.cwd === "string" && parsed.cwd.trim()) out.add(parsed.cwd.trim())
            if (typeof parsed.workspace === "string" && parsed.workspace.trim()) out.add(parsed.workspace.trim())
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
}): string[] {
  const candidates = new Set<string>()
  try {
    collectOpenCodeCandidateRoots(options.opencodeDbPath ?? defaultOpenCodeDbPath(), candidates)
  } catch {
    // intentional: unreadable or absent OpenCode DB must not block auto-registration
  }
  try {
    collectT3CandidateRoots(options.t3DbPath ?? defaultT3StateDbPath(), candidates)
  } catch {
    // intentional: unreadable or absent T3 DB must not block auto-registration
  }
  try {
    collectAntigravityCandidateRoots(options.geminiDirs, options.stewardAccountsDir, candidates)
  } catch {
    // intentional: unreadable or absent Antigravity roots must not block auto-registration
  }
  return [...candidates].slice(0, MAX_CANDIDATE_ROOTS_PER_POLL)
}

export function autoRegisterObservedRepos(
  options: AutoRegisterObservedReposOptions,
): AutoRegisteredRepoEntry[] {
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
  })

  const registered: AutoRegisteredRepoEntry[] = []
  for (const candidate of candidates) {
    if (isAutoRegisterExcludedPath(candidate) || isIgnoredRepoPath(candidate, ignoredPaths)) {
      continue
    }
    const normalizedCandidate = normalizeRepoFilterPath(candidate)
    if (!normalizedCandidate || knownRoots.has(normalizedCandidate)) continue
    if (options.attemptedFailedRoots?.has(normalizedCandidate)) continue
    if (!existsSync(normalizedCandidate) || !existsSync(path.join(normalizedCandidate, ".git"))) {
      options.attemptedFailedRoots?.add(normalizedCandidate)
      continue
    }

    let identity: ReturnType<typeof inspectRepositoryGitIdentity>
    try {
      identity = inspectRepositoryGitIdentity(normalizedCandidate)
    } catch {
      // intentional: non-git or inaccessible directory is cached and skipped on future ticks
      options.attemptedFailedRoots?.add(normalizedCandidate)
      continue
    }

    if (
      isAutoRegisterExcludedPath(identity.canonicalRoot) ||
      isIgnoredRepoPath(identity.canonicalRoot, ignoredPaths) ||
      knownRoots.has(identity.canonicalRoot) ||
      knownIds.has(identity.projectId)
    ) {
      knownRoots.add(identity.canonicalRoot)
      continue
    }

    const scan = runStageADeterministicScan({
      repoRoot: identity.canonicalRoot,
      db: options.db,
      computeAsyncPatchIds: true,
      scheduleAsyncWrite: options.scheduleAsyncWrite,
    })
    if (scan.pendingPatchIdPromise) {
      options.trackBackgroundTask?.(scan.pendingPatchIdPromise)
    }
    refreshProjectViewsFromDb(
      options.db,
      options.homeDir,
      scan.project.project_id,
      identity.canonicalRoot,
      false,
    )
    options.ensureWatched?.(identity.canonicalRoot)

    knownRoots.add(scan.project.canonical_root)
    knownIds.add(scan.project.project_id)
    registered.push({
      projectId: scan.project.project_id,
      canonicalRoot: scan.project.canonical_root,
      name: scan.project.name,
      modulesCount: scan.modules.length,
    })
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
