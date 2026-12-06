import type { Database } from "bun:sqlite"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import {
  type CompactionEpochRecord,
  type ExecutionRunRecord,
  type ForeignRunLinkRecord,
  type GraphEdgeRecord,
  type VerificationReceiptRecord,
} from "../../core/index.ts"
import {
  computeCoveredPathsSha256,
  computeDirtyTreeDigest,
  exportPortableLayer,
  runStageADeterministicScan,
  watchGitRepository,
  type GitRepositoryWatcher,
} from "../../git-intel/index.ts"
import {
  observeAntigravitySourcesAsync,
  observeOpenCodeDb,
  observeT3CodeDb,
  safeRealpath,
  type AntigravityCachedEntry,
  type FileStatStamp,
  type ObservedRunBundle,
  type StewardBindingLink,
} from "../../observers/index.ts"
import {
  runImmediate,
  upsertCompactionEpoch,
  upsertExecutionRun,
  upsertForeignRunLink,
  upsertGraphEdge,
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
const MAX_STEWARD_BINDINGS_CACHE = 4_096
const MAX_PERSISTED_RUN_DIGESTS = 8_192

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

      const bundles: ObservedRunBundle[] = []

      try {
        const oc = observeOpenCodeDb(options.opencodeDbPath, {
          projectIdsByRoot,
          headShaByProjectId,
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
          stewardBindings: [...cachedStewardBindingsByKey.values()],
          fileCache: antigravityFileCache,
          yieldEvery: 10,
          ...(options.geminiDirs ? { geminiDirs: options.geminiDirs } : {}),
          ...(options.stewardAccountsDir ? { stewardAccountsDir: options.stewardAccountsDir } : {}),
        })
        if (agy.runs.length > 0 || agy.foreignRunLinks.length > 0 || agy.compactionEpochs.length > 0) {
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

      if (bundles.length === 0 || isClosed()) return { updated: false, runsPersisted: 0 }

      const runsPersisted = await options.runSerialWrite(() => {
        if (isClosed()) return 0
        return persistObservedBundles(options.db, bundles, persistedRunDigestById)
      })
      if (runsPersisted > 0) {
        options.sse.publish("hubUpdated", { kind: "observer_poll", runsPersisted })
      }
      return { updated: runsPersisted > 0, runsPersisted }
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
      for (const watcher of watchers.values()) {
        watcher.close()
      }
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
