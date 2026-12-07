import type { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import path from "node:path"
import {
  type ExecutionRunRecord,
  type ProjectRecord,
} from "../../core/index.ts"
import {
  computeDirtyTreeDigest,
  runStageADeterministicScan,
  watchGitRepository,
  type GitRepositoryWatcher,
} from "../../git-intel/index.ts"
import {
  ORPHAN_RUNNING_CEILING_MS,
  observeAntigravitySourcesAsync,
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
  writeWarmupView,
} from "../../store/index.ts"
import {
  closeDaemonVectorDb,
  createLocalEmbedder,
  enqueueProjectMemoryChunks,
  getOrOpenDaemonVectorDb,
  processPendingEmbeddingsBatch,
  registerEmbedderCacheReset,
  type LocalEmbedder,
} from "./embedder.ts"
import { mineDualMemoryTunnels } from "./tunnels.ts"
import { craftSessionWarmup } from "./warmup.ts"
import {
  autoRegisterObservedReposAsync,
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
  persistObservedCommandEventsInTx,
  prepareLiveProjectGitSnapshots,
  reassignWorkstreamInTx,
  reconcileOrphanRunningRunsInTx,
  stageHandoffBundleInTx,
  syncRetrospectiveNotesFromRepoInTx,
  type LiveProjectGitSnapshot,
  type ReassignWorkstreamResult,
} from "./poller-hygiene.ts"
import {
  distillEngineBInTx,
  distillEngineBProjectAsync,
  refreshEngineBProjectViews,
} from "./poller-loops.ts"
import { createPollerWorkerManager, pollT3CodeObserver } from "./poller-tier2.ts"
import type { SseBroker } from "./sse.ts"

export {
  invalidateStaleReceiptsInTx,
  isPortableEnabledForRepo,
  persistObservedBundles,
  persistObservedCommandEventsInTx,
  prepareLiveProjectGitSnapshots,
  readFileHeadShaFast,
  reassignWorkstreamInTx,
  reconcileOrphanRunningRunsInTx,
  refreshEngineBProjectViews,
  refreshProjectViewsFromDb,
  stageHandoffBundleInTx,
  type LiveProjectGitSnapshot,
  type ReassignWorkstreamResult,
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
  readonly deferStart?: boolean
  readonly immediateStartupPoll?: boolean
  readonly allowAutoRegisterPrefixes?: readonly string[]
  readonly opencodeDbPath?: string
  readonly geminiDirs?: readonly string[]
  readonly stewardAccountsDir?: string
  readonly t3DbPath?: string
  readonly vecDb?: Database | null
  readonly embedder?: LocalEmbedder
}

export interface DaemonPoller {
  start(): void
  ensureWatched(canonicalRoot: string): void
  syncWatchedProjects(): void
  recordLiveSessionHeartbeat?(sessionId: string): void
  pollObserversNow(): Promise<{ readonly updated: boolean; readonly runsPersisted: number }>
  beginStop?(): void
  waitForWorkers?(): Promise<void>
  stop(): void
}

const DEFAULT_POLL_INTERVAL_MS = 15_000
const STARTUP_POLL_DELAY_MS = 0
const DEFAULT_MAINTENANCE_EVERY_POLLS = 5
const MAX_STEWARD_BINDINGS_CACHE = 4_096
const LIVE_SESSION_HEARTBEAT_TTL_MS = 15 * 60 * 1000
const MAX_LIVE_SESSION_HEARTBEATS = 512
const yieldEventLoop = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

export function createDaemonPoller(options: DaemonPollerOptions): DaemonPoller {
  const watchers = new Map<string, GitRepositoryWatcher>()
  let started = false
  let stopped = false
  let startupTimer: ReturnType<typeof setTimeout> | null = null
  let observerTimer: ReturnType<typeof setInterval> | null = null
  let inFlightPollPromise: Promise<{ readonly updated: boolean; readonly runsPersisted: number }> | null = null

  let openCodeStat: FileStatStamp | undefined
  let openCodeSinceMs: number | undefined
  let lastRegisteredProjectsKey = ""
  const cachedStewardBindingsByKey = new Map<string, StewardBindingLink>()
  let t3Stat: FileStatStamp | undefined
  const antigravityFileCache = new Map<string, AntigravityCachedEntry>()
  const persistedRunDigestById = new Map<string, string>()
  const attemptedFailedRoots = new Set<string>()
  const liveSessionHeartbeats = new Map<string, number>()
  const recordLiveSessionHeartbeat = (sessionId: string): void => {
    const clean = sessionId.trim()
    if (!clean) return
    setBoundedMapEntry(liveSessionHeartbeats, clean, Date.now(), MAX_LIVE_SESSION_HEARTBEATS)
  }
  let pollCount = 0
  let embedderRequeueCheckedForModel: string | null = null
  let hadEmbeddingBacklog = false
  const maintenanceEveryPolls = Math.max(1, Math.trunc(options.maintenanceEveryPolls ?? DEFAULT_MAINTENANCE_EVERY_POLLS))
  let cachedEmbedderPromise: Promise<LocalEmbedder> | null = options.embedder ? Promise.resolve(options.embedder) : null
  const unregisterEmbedderReset = registerEmbedderCacheReset(() => {
    embedderRequeueCheckedForModel = null
    if (!options.embedder) cachedEmbedderPromise = null
  })

  const workerManager = createPollerWorkerManager(options.db.filename)
  const indexCommitsOffThread = workerManager.canUseWorker
    ? workerManager.indexCommitsOffThread
    : undefined
  const stageAScanOffThread = workerManager.canUseWorker
    ? (canonicalRoot: string) => workerManager.stageAScanOffThread(canonicalRoot)
    : undefined
  const refreshViewsAsync = async (projectId: string, canonicalRoot: string): Promise<void> => {
    if (workerManager.canUseWorker) {
      try {
        await workerManager.refreshViewsOffThread(options.homeDir, projectId, canonicalRoot, false)
        return
      } catch {
        // intentional: fall back to direct view refresh if Worker fails
      }
    }
    await options.runSerialWrite(() => {
      if (!isClosed()) refreshEngineBProjectViews(options.db, options.homeDir, projectId, canonicalRoot, false)
    })
  }

  const isClosed = (): boolean => stopped || options.isStopping?.() === true
  const resolveVecDb = (): Database | null =>
    options.vecDb !== undefined ? options.vecDb : getOrOpenDaemonVectorDb(options.db, options.homeDir)
  const getEmbedder = async (): Promise<LocalEmbedder> => {
    if (!cachedEmbedderPromise) {
      cachedEmbedderPromise = createLocalEmbedder({ homeDir: options.homeDir })
    }
    const resolved = await cachedEmbedderPromise
    if (!resolved.available && !options.embedder) {
      cachedEmbedderPromise = null
    }
    return resolved
  }

  const refreshPalaceProjectAsync = async (projectId: string, runTunnels: boolean): Promise<void> => {
    if (isClosed()) return
    const vecDb = await options.runSerialWrite(() => {
      if (isClosed()) return null
      const vdb = resolveVecDb()
      if (vdb) enqueueProjectMemoryChunks(options.db, vdb, projectId)
      return vdb
    })
    await yieldEventLoop()
    if (isClosed()) return
    await options.runSerialWrite(() => {
      if (isClosed()) return
      if (runTunnels) mineDualMemoryTunnels(options.db, vecDb, { projectId })
      const project = options.db.query("SELECT * FROM project WHERE project_id = ? LIMIT 1").get(projectId) as ProjectRecord | null
      if (!project) return
      const warmup = craftSessionWarmup(options.db, vecDb, { repoPath: project.canonical_root, projectId: project.project_id, mode: "main" })
      writeWarmupView(options.homeDir, project, { mode: "main", summaryMarkdown: warmup.summaryMarkdown })
    })
  }

  const handleGitChange = async (canonicalRoot: string): Promise<void> => {
    if (isClosed() || !existsSync(canonicalRoot)) return
    if (isIgnoredRepoPath(canonicalRoot, loadIgnoredRepos(options.homeDir))) return
    try {
      const digest = await computeDirtyTreeDigest(canonicalRoot)
      if (isClosed()) return
      const result = await options.runSerialWrite(() => {
        if (isClosed()) return null
        const scan = runStageADeterministicScan({
          repoRoot: canonicalRoot,
          db: options.db,
          computeAsyncPatchIds: true,
          scheduleAsyncWrite: (fn) => options.runSerialWrite(() => { if (!isClosed()) fn() }),
        })
        if (scan.pendingPatchIdPromise) options.trackBackgroundTask?.(scan.pendingPatchIdPromise)
        const liveHead = digest.headSha ?? scan.project.last_head_sha ?? "0".repeat(40)
        runImmediate(options.db, () => {
          invalidateStaleReceiptsInTx(options.db, canonicalRoot, scan.project.project_id, liveHead, digest.dirtyTreeDigest)
        })
        distillEngineBInTx(options.db, options.homeDir, {
          turnAnchors: [],
          taskDispatches: [],
          commandEvents: [],
          projectId: scan.project.project_id,
          forceCommitCheck: true,
        })
        refreshEngineBProjectViews(options.db, options.homeDir, scan.project.project_id, canonicalRoot, false)
        return { projectId: scan.project.project_id, liveHead }
      })
      if (!result || isClosed()) return
      await yieldEventLoop()
      await refreshPalaceProjectAsync(result.projectId, true)
      if (!isClosed()) options.sse.publish("hubUpdated", { projectId: result.projectId, kind: "git_watch", headSha: result.liveHead })
    } catch (err) {
      console.warn(`[hivemind-daemon] git watch refresh skipped for ${canonicalRoot}: ${err instanceof Error ? err.message : String(err)}`)
    }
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

  const syncWatchedProjectsAsync = async (): Promise<void> => {
    if (isClosed()) return
    const ignoredPaths = loadIgnoredRepos(options.homeDir)
    const rows = options.db.query("SELECT canonical_root FROM project").all() as Array<{ canonical_root: string }>
    for (const row of rows) {
      if (isClosed()) return
      if (isIgnoredRepoPath(row.canonical_root, ignoredPaths)) continue
      ensureWatched(row.canonical_root)
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 15)
        t.unref?.()
      })
    }
  }

  const runPollCycle = async (): Promise<{ readonly updated: boolean; readonly runsPersisted: number }> => {
    if (isClosed()) return { updated: false, runsPersisted: 0 }
    const autoRegistered = await autoRegisterObservedReposAsync(
        {
          db: options.db, homeDir: options.homeDir, opencodeDbPath: options.opencodeDbPath,
          geminiDirs: options.geminiDirs, stewardAccountsDir: options.stewardAccountsDir, t3DbPath: options.t3DbPath,
          allowAutoRegisterPrefixes: options.allowAutoRegisterPrefixes,
          attemptedFailedRoots, ensureWatched, trackBackgroundTask: options.trackBackgroundTask,
          scheduleAsyncWrite: (fn) => options.runSerialWrite(() => { if (!isClosed()) fn() }),
        },
        { runSerialWrite: options.runSerialWrite, yieldEventLoop, isClosed, stageAScanOffThread },
      )
      if (autoRegistered.length > 0) {
        options.sse.publish("hubUpdated", { kind: "auto_register", projects: autoRegistered.map((r) => r.projectId) })
      }

      await yieldEventLoop()
      if (isClosed()) return { updated: false, runsPersisted: 0 }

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
      const liveHeadByProjectId = new Map<string, string>()
      const liveHeadChangedProjectIds = new Set<string>()
      for (const p of projects) {
        projectIdsByRoot.set(p.canonical_root, p.project_id)
        const real = safeRealpath(p.canonical_root)
        if (real && real !== p.canonical_root) projectIdsByRoot.set(real, p.project_id)
        const gitDir = path.join(p.canonical_root, ".git")
        const liveHead = readFileHeadShaFast(gitDir, gitDir)?.headSha ?? null
        if (liveHead) {
          liveHeadByProjectId.set(p.project_id, liveHead)
          if (liveHead !== p.last_head_sha) liveHeadChangedProjectIds.add(p.project_id)
        }
        headShaByProjectId.set(p.project_id, liveHead ?? p.last_head_sha ?? null)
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

      if (openCodeSinceMs === undefined) {
        const row = options.db.query(
          `SELECT MAX(last_event_at) AS maxTs FROM execution_run WHERE harness = 'opencode'
           AND EXISTS (SELECT 1 FROM workflow_loop LIMIT 1) AND EXISTS (SELECT 1 FROM turn_anchor LIMIT 1)
           AND NOT EXISTS (SELECT 1 FROM execution_run WHERE harness = 'opencode' AND workflow_loop_id IS NULL LIMIT 1)`,
        ).get() as { maxTs: number | null } | null
        if (typeof row?.maxTs === "number" && row.maxTs > 60_000) openCodeSinceMs = row.maxTs - 60_000
      }

      const nowMs = Date.now()
      const liveHeartbeatIds = new Set<string>()
      for (const [sid, ts] of liveSessionHeartbeats) {
        if (nowMs - ts <= LIVE_SESSION_HEARTBEAT_TTL_MS) liveHeartbeatIds.add(sid)
        else liveSessionHeartbeats.delete(sid)
      }

      const prevStewardCount = cachedStewardBindingsByKey.size
      const ocPromise = workerManager.observeOpenCodeDbOffThread(options.opencodeDbPath, {
        projectIdsByRoot, headShaByProjectId, activeSessionIds: activeOpenCodeSessionIds,
        liveSessionIds: liveHeartbeatIds,
        existingRunsByUri, includeRawKv: false, previousStat: openCodeStat,
        sinceMs: openCodeSinceMs !== undefined ? Math.max(0, openCodeSinceMs - 2000) : undefined,
      })
      const agyOpts = (extraGeminiDirs?: readonly string[]) => ({
        projectIdsByRoot, headShaByProjectId, existingRunsByUri,
        stewardBindings: [...cachedStewardBindingsByKey.values()],
        fileCache: antigravityFileCache, yieldEvery: 10,
        ...(extraGeminiDirs !== undefined ? { geminiDirs: extraGeminiDirs } : options.geminiDirs ? { geminiDirs: options.geminiDirs } : {}),
        ...(options.stewardAccountsDir ? { stewardAccountsDir: options.stewardAccountsDir } : {}),
      })
      const agyPromise = observeAntigravitySourcesAsync(agyOpts())
      const t3Promise = (async () => {
        await yieldEventLoop()
        return pollT3CodeObserver(options.t3DbPath, { projectIdsByRoot, headShaByProjectId, previousStat: t3Stat })
      })()
      const eagerSnapsPromise =
        openCodeStat === undefined && openCodeSinceMs === undefined
          ? prepareLiveProjectGitSnapshots(options.db, projects.map((p) => p.project_id))
          : null

      const [ocResult, agyInitialResult, t3Result] = await Promise.allSettled([ocPromise, agyPromise, t3Promise])
      if (isClosed()) return { updated: false, runsPersisted: 0 }

      if (ocResult.status === "fulfilled") {
        const oc = ocResult.value
        if (oc.fileStat) openCodeStat = oc.fileStat
        if (oc.exists && !oc.skippedUnchanged) {
          openCodeSinceMs = Date.now()
          for (const binding of oc.stewardBindings) {
            setBoundedMapEntry(cachedStewardBindingsByKey, `${binding.hostRunId}\0${binding.foreignSessionId}`, binding, MAX_STEWARD_BINDINGS_CACHE)
          }
          bundles.push(oc)
          if (oc.turnAnchors.length > 0) observedTurnAnchors.push(...oc.turnAnchors)
          if (oc.taskDispatches.length > 0) observedTaskDispatches.push(...oc.taskDispatches)
        }
      } else {
        console.warn(`[hivemind-daemon] OpenCode observer warning: ${ocResult.reason instanceof Error ? ocResult.reason.message : String(ocResult.reason)}`)
      }

      const consumeAgy = (res: PromiseSettledResult<Awaited<ReturnType<typeof observeAntigravitySourcesAsync>>>): void => {
        if (res.status !== "fulfilled") {
          console.warn(`[hivemind-daemon] Antigravity observer warning: ${res.reason instanceof Error ? res.reason.message : String(res.reason)}`)
          return
        }
        const agy = res.value
        if (agy.runs.length > 0 || agy.foreignRunLinks.length > 0 || agy.compactionEpochs.length > 0 || agy.turnAnchors.length > 0 || agy.taskDispatches.length > 0 || (agy.commandEvents?.length ?? 0) > 0) {
          bundles.push(agy)
        }
        if (agy.turnAnchors.length > 0) observedTurnAnchors.push(...agy.turnAnchors)
        if (agy.taskDispatches.length > 0) observedTaskDispatches.push(...agy.taskDispatches)
        for (const [convId, paths] of agy.userUploadsByConversationId) {
          if (paths.length === 0) continue
          const refs: ObservedAttachmentRef[] = paths.map((p) => ({ name: path.basename(p), mime: null, path: p }))
          userUploadsBySessionId.set(convId, refs)
          const mappedRunId = agy.conversationRunIds.get(convId)
          if (mappedRunId) userUploadsBySessionId.set(mappedRunId, refs)
        }
      }
      consumeAgy(agyInitialResult)
      if (cachedStewardBindingsByKey.size > prevStewardCount) {
        await yieldEventLoop()
        if (isClosed()) return { updated: false, runsPersisted: 0 }
        try {
          consumeAgy({ status: "fulfilled", value: await observeAntigravitySourcesAsync(agyOpts([])) })
        } catch (err) {
          consumeAgy({ status: "rejected", reason: err })
        }
      }

      if (t3Result.status === "fulfilled") {
        const t3 = t3Result.value
        if (t3.fileStat) t3Stat = t3.fileStat
        if (t3.exists && !t3.skippedUnchanged) {
          if (t3.runs.length > 0) bundles.push(t3)
          if (t3.turnAnchors.length > 0) observedTurnAnchors.push(...t3.turnAnchors)
          if (t3.taskDispatches.length > 0) observedTaskDispatches.push(...t3.taskDispatches)
        }
      } else {
        console.warn(`[hivemind-daemon] T3 observer warning: ${t3Result.reason instanceof Error ? t3Result.reason.message : String(t3Result.reason)}`)
      }

      if (isClosed()) return { updated: false, runsPersisted: 0 }

      pollCount += 1
      const shouldRunMaintenance = pollCount % maintenanceEveryPolls === 0
      const observedCommandEvents: ObservedCommandEvent[] = []
      const refreshedActiveRunIds = new Set<string>()
      const refreshNowMs = Date.now()
      for (const b of bundles) {
        for (const r of b.runs) {
          if (r.status === "running" || r.status === "compacting") {
            const ocSid = r.native_uri.startsWith("opencode://session/") ? r.native_uri.slice("opencode://session/".length) : null
            const lastTs = r.last_active_at || r.started_at || 0
            if (refreshNowMs - lastTs <= ORPHAN_RUNNING_CEILING_MS || (ocSid !== null && liveHeartbeatIds.has(ocSid))) {
              refreshedActiveRunIds.add(r.run_id)
            }
          }
        }
        if (b.commandEvents?.length) {
          observedCommandEvents.push(...b.commandEvents)
        }
      }
      // Also protect actively heartbeating OpenCode runs when opencode.db was skippedUnchanged
      if (liveHeartbeatIds.size > 0) {
        for (const r of openRuns) {
          if ((r.status === "running" || r.status === "compacting") && r.native_uri.startsWith("opencode://session/")) {
            if (liveHeartbeatIds.has(r.native_uri.slice("opencode://session/".length))) {
              refreshedActiveRunIds.add(r.run_id)
            }
          }
        }
      }

      const snapshotsByProjectId =
        observedCommandEvents.length > 0
          ? eagerSnapsPromise
            ? await eagerSnapsPromise
            : await prepareLiveProjectGitSnapshots(options.db, projects.map((p) => p.project_id))
          : new Map<string, LiveProjectGitSnapshot>()

      if (isClosed()) return { updated: false, runsPersisted: 0 }

      let runsPersisted = 0
      for (const bundle of bundles) {
        if (bundle.runs.length > 250) {
          for (let i = 0; i < bundle.runs.length; i += 250) {
            if (isClosed()) return { updated: false, runsPersisted: 0 }
            const isLast = i + 250 >= bundle.runs.length
            const sliceBundle: ObservedRunBundle = {
              ...bundle,
              runs: bundle.runs.slice(i, i + 250),
              foreignRunLinks: isLast ? bundle.foreignRunLinks : [],
              compactionEpochs: isLast ? bundle.compactionEpochs : [],
              graphEdges: isLast ? bundle.graphEdges : [],
            }
            runsPersisted += await options.runSerialWrite(() => (isClosed() ? 0 : persistObservedBundles(options.db, [sliceBundle], persistedRunDigestById)))
            await yieldEventLoop()
          }
        } else {
          if (isClosed()) return { updated: false, runsPersisted: 0 }
          runsPersisted += await options.runSerialWrite(() => (isClosed() ? 0 : persistObservedBundles(options.db, [bundle], persistedRunDigestById)))
          await yieldEventLoop()
        }
      }
      const { receiptsPersisted, orphansReconciled } =
        await options.runSerialWrite(() => {
          if (isClosed()) return { receiptsPersisted: 0, orphansReconciled: 0 }
          const orphans = reconcileOrphanRunningRunsInTx(options.db, Date.now(), refreshedActiveRunIds)
          const rcptRes = observedCommandEvents.length > 0
            ? persistObservedCommandEventsInTx(options.db, observedCommandEvents, snapshotsByProjectId)
            : { receiptsPersisted: 0, patternsSynthesized: 0 }
          return { receiptsPersisted: rcptRes.receiptsPersisted, orphansReconciled: orphans }
        })
      await yieldEventLoop()
      if (isClosed()) return { updated: false, runsPersisted: 0 }

      let distilledCount = 0
      let handoffsStaged = 0
      const affectedProjectIds: string[] = []
      const autoRegProjectIds = new Set(autoRegistered.map((r) => r.projectId))

      for (const proj of projects) {
        if (isClosed()) return { updated: false, runsPersisted: 0 }
        const headChanged = liveHeadChangedProjectIds.has(proj.project_id)
        const distilled = await distillEngineBProjectAsync(
          options.db, options.homeDir, proj.project_id,
          { turnAnchors: observedTurnAnchors, taskDispatches: observedTaskDispatches, commandEvents: observedCommandEvents, userUploadsBySessionId, snapshotsByProjectId, projectId: proj.project_id, forceCommitCheck: headChanged, indexCommitsOffThread },
          options.runSerialWrite, yieldEventLoop, isClosed,
        )
        if (headChanged && !isClosed()) {
          const nextHead = liveHeadByProjectId.get(proj.project_id)
          if (nextHead) {
            await options.runSerialWrite(() => {
              if (!isClosed()) options.db.query("UPDATE project SET last_head_sha = ?, updated_at = ? WHERE project_id = ?").run(nextHead, Date.now(), proj.project_id)
            })
          }
        }
        distilledCount += distilled.distilledCount
        handoffsStaged += distilled.handoffsStaged
        const wasAffected = distilled.affectedProjectIds.includes(proj.project_id) || headChanged
        if (wasAffected) affectedProjectIds.push(proj.project_id)
        await yieldEventLoop()
        if (isClosed()) return { updated: false, runsPersisted: 0 }
        if (wasAffected) {
          await refreshViewsAsync(proj.project_id, proj.canonical_root)
          await yieldEventLoop()
          if (isClosed()) return { updated: false, runsPersisted: 0 }
        }
        if (wasAffected || autoRegProjectIds.has(proj.project_id) || shouldRunMaintenance) {
          await options.runSerialWrite(() => {
            if (!isClosed()) syncRetrospectiveNotesFromRepoInTx(options.db, proj.project_id, proj.canonical_root)
          })
          await refreshPalaceProjectAsync(proj.project_id, false)
          await yieldEventLoop()
          if (isClosed()) return { updated: false, runsPersisted: 0 }
        }
      }
      if ((affectedProjectIds.length > 0 || autoRegistered.length > 0 || shouldRunMaintenance) && !isClosed()) {
        await options.runSerialWrite(() => { if (!isClosed()) mineDualMemoryTunnels(options.db, resolveVecDb()) })
        await yieldEventLoop()
      }
      if (shouldRunMaintenance && !isClosed()) {
        await options.runSerialWrite(() => { if (!isClosed()) runStoreMaintenance(options.db) })
        await yieldEventLoop()
      }
      const updated = autoRegistered.length > 0 || runsPersisted > 0 || receiptsPersisted > 0 || orphansReconciled > 0 || distilledCount > 0 || handoffsStaged > 0
      if (updated) options.sse.publish("hubUpdated", { kind: "observer_poll", runsPersisted, receiptsPersisted, orphansReconciled, distilledCount, handoffsStaged, affectedProjectIds })
      const vecDb = resolveVecDb()
      if (vecDb && !isClosed()) {
        const embedder = await getEmbedder()
        const isFallbackFast = embedder.id === "fallback:local-dense-384"
        const maxDrainChunks = isFallbackFast ? 128 : 8
        const timeBudgetMs = 150
        const drainStart = performance.now()
        let totalEmbedded = 0
        let totalProcessed = 0
        let drainedToZero = false
        while (!isClosed() && totalProcessed < maxDrainChunks) {
          const skipRequeue = embedderRequeueCheckedForModel === embedder.id
          const sliceSize = Math.min(16, maxDrainChunks - totalProcessed)
          const embedRes = await processPendingEmbeddingsBatch(options.db, vecDb, embedder, {
            batchSize: sliceSize,
            skipRequeue,
            runSerialWrite: options.runSerialWrite,
          })
          embedderRequeueCheckedForModel = embedder.id
          totalEmbedded += embedRes.embedded
          totalProcessed += embedRes.processed
          if (embedRes.processed > 0) hadEmbeddingBacklog = true
          if (embedRes.processed === 0 || embedRes.processed < sliceSize) {
            drainedToZero = true
            break
          }
          if (!isFallbackFast || performance.now() - drainStart >= timeBudgetMs) break
          await yieldEventLoop()
        }
        if (!isClosed() && ((hadEmbeddingBacklog && drainedToZero) || (shouldRunMaintenance && totalEmbedded > 0))) {
          hadEmbeddingBacklog = false
          await options.runSerialWrite(() => {
            if (!isClosed()) mineDualMemoryTunnels(options.db, vecDb)
          })
        }
      }
      return { updated, runsPersisted }
  }

  const runManagedPoll = (): Promise<{ readonly updated: boolean; readonly runsPersisted: number }> => {
    const p = runPollCycle().finally(() => {
      if (inFlightPollPromise === p) inFlightPollPromise = null
    })
    inFlightPollPromise = p
    return p
  }

  const pollObserversNow = async (): Promise<{ readonly updated: boolean; readonly runsPersisted: number }> => {
    if (isClosed()) return { updated: false, runsPersisted: 0 }
    while (inFlightPollPromise) {
      await inFlightPollPromise.catch(() => undefined)
      if (isClosed()) return { updated: false, runsPersisted: 0 }
    }
    return await runManagedPoll()
  }

  const scheduleTrackedPoll = (): void => {
    if (isClosed() || inFlightPollPromise) return
    const p = runManagedPoll()
    options.trackBackgroundTask?.(p)
  }

  const start = (): void => {
    if (started || stopped) return
    started = true
    const intervalMs = Math.max(250, Math.trunc(options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS))
    observerTimer = setInterval(scheduleTrackedPoll, intervalMs)
    observerTimer.unref?.()
    if (options.deferStart) {
      startupTimer = setTimeout(() => {
        startupTimer = null
        if (isClosed()) return
        const p = (async () => {
          await syncWatchedProjectsAsync()
          if (options.immediateStartupPoll !== false && !isClosed() && !inFlightPollPromise) {
            await runManagedPoll()
          }
        })()
        options.trackBackgroundTask?.(p)
      }, STARTUP_POLL_DELAY_MS)
      startupTimer.unref?.()
    } else {
      syncWatchedProjects()
      if (options.immediateStartupPoll === true) {
        startupTimer = setTimeout(() => {
          startupTimer = null
          scheduleTrackedPoll()
        }, STARTUP_POLL_DELAY_MS)
        startupTimer.unref?.()
      }
    }
  }

  if (!options.deferStart) {
    start()
  }

  let stopFinalized = false
  const beginStop = (): void => {
    if (stopped) return
    stopped = true
    if (startupTimer) { clearTimeout(startupTimer); startupTimer = null }
    if (observerTimer) { clearInterval(observerTimer); observerTimer = null }
    for (const watcher of watchers.values()) watcher.close()
    watchers.clear()
    unregisterEmbedderReset()
    workerManager.markClosing()
  }

  return {
    start, ensureWatched, syncWatchedProjects, recordLiveSessionHeartbeat, pollObserversNow,
    beginStop,
    waitForWorkers: () => workerManager.waitForIdle(),
    stop(): void {
      beginStop()
      if (stopFinalized) return
      stopFinalized = true
      workerManager.terminate()
      if (options.vecDb === undefined) closeDaemonVectorDb(options.db)
    },
  }
}
