import type { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { mintTurnAnchorId, type TurnAnchorRecord } from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import {
  defaultOpenCodeDbPath,
  mintDeterministicDispatchId,
  observeOpenCodeDb,
  observeT3CodeDb,
  toTaskDispatchRecord,
  toTurnAnchorRecord,
  type DistilledTurnAnchor,
  type FileStatStamp,
  type ObservedTaskDispatch,
  type ObserveOpenCodeDbOptions,
  type OpenCodeObservationResult,
  type T3CodeObservationResult,
} from "../../observers/index.ts"
import type { StageAScanResult } from "../../git-intel/index.ts"
import { runImmediate, upsertTaskDispatchesBatch, upsertTurnAnchorsBatch } from "../../store/index.ts"
import type { IndexedCommitBatchLite, OffThreadCommitIndexOptions } from "./poller-loops.ts"

export class PollerWorkerUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "PollerWorkerUnavailableError"
  }
}

export interface PollerWorkerManager {
  readonly canUseWorker: boolean
  observeOpenCodeDbOffThread(dbPath: string | undefined, observeOpts: ObserveOpenCodeDbOptions): Promise<OpenCodeObservationResult>
  indexCommitsOffThread(opts: OffThreadCommitIndexOptions): Promise<{ readonly batches: readonly IndexedCommitBatchLite[] }>
  stageAScanOffThread(canonicalRoot: string): Promise<StageAScanResult>
  refreshViewsOffThread(
    homeDir: string,
    projectId: string,
    canonicalRoot: string,
    explicitPortable: boolean,
  ): Promise<void>
  markClosing(): void
  waitForIdle(): Promise<void>
  terminate(): void
}

export function createPollerWorkerManager(dbFilePath: string): PollerWorkerManager {
  let openCodeWorker: Worker | null = null
  let openCodeWorkerUrl: string | null = null
  let nextWorkerReqId = 1
  let closing = false
  const pendingWorkerReqs = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (err: Error) => void; usesControlPlaneDb: boolean }
  >()
  const activeDbTaskPromises = new Set<Promise<unknown>>()
  const canUseWorker = Boolean(dbFilePath && dbFilePath !== ":memory:" && typeof Worker !== "undefined")

  const disposeWorkerHandle = (): void => {
    if (openCodeWorker) {
      try {
        openCodeWorker.terminate()
      } catch {
        // intentional: best-effort worker termination during shutdown or crash reset
      }
      openCodeWorker = null
    }
    if (openCodeWorkerUrl) {
      try {
        URL.revokeObjectURL(openCodeWorkerUrl)
      } catch {
        // intentional: best-effort Blob URL cleanup
      }
      openCodeWorkerUrl = null
    }
  }

  const failAllPendingAndReset = (failure: Error): void => {
    for (const p of pendingWorkerReqs.values()) p.reject(failure)
    pendingWorkerReqs.clear()
    disposeWorkerHandle()
  }

  const markClosing = (): void => {
    closing = true
    // Pure read-only non-DB tasks (stageAScan, observeOpenCode) hold zero control-plane.sqlite handles:
    // reject them immediately so daemon.stop() does not stall 3s behind an unrelated cold-start repo scan,
    // while DB-holding worker tasks (indexCommits, refreshViews) finish and close wdb cleanly before checkpointAndClose.
    const stopErr = new Error("Hivemind daemon poller stopped")
    for (const [id, pending] of pendingWorkerReqs) {
      if (!pending.usesControlPlaneDb) {
        pendingWorkerReqs.delete(id)
        pending.reject(stopErr)
      }
    }
  }

  const waitForIdle = async (): Promise<void> => {
    while (activeDbTaskPromises.size > 0) {
      await Promise.allSettled([...activeDbTaskPromises])
    }
  }

  const terminate = (): void => {
    closing = true
    failAllPendingAndReset(new Error("Hivemind daemon poller stopped"))
  }

  const getPollerWorker = (): Worker | null => {
    if (closing || typeof Worker === "undefined") return null
    if (openCodeWorker) return openCodeWorker
    const observersPath = path.resolve(import.meta.dir, "../../observers/index.ts")
    const gitIntelPath = path.resolve(import.meta.dir, "../../git-intel/index.ts")
    const loopsPath = path.resolve(import.meta.dir, "./poller-loops.ts")
    if (!existsSync(observersPath) || !existsSync(gitIntelPath) || !existsSync(loopsPath)) {
      return null
    }
    const observersHref = pathToFileURL(observersPath).href
    const gitIntelHref = pathToFileURL(gitIntelPath).href
    const loopsHref = pathToFileURL(loopsPath).href
    const workerCode = [
      `import { Database } from "bun:sqlite";`,
      `import { observeOpenCodeDb } from ${JSON.stringify(observersHref)};`,
      `import { indexCommitHistory, runStageADeterministicScan } from ${JSON.stringify(gitIntelHref)};`,
      `import { refreshEngineBProjectViews } from ${JSON.stringify(loopsHref)};`,
      `self.onmessage = (ev) => {`,
      `  const id = ev.data.id;`,
      `  try {`,
      `    if (ev.data.op === "stageAScan") {`,
      `      const scan = runStageADeterministicScan({ repoRoot: ev.data.canonicalRoot, computeAsyncPatchIds: false });`,
      `      self.postMessage({ id, ok: true, res: { ...scan, pendingPatchIdPromise: null } });`,
      `      return;`,
      `    }`,
      `    if (ev.data.op === "indexCommits") {`,
      `      const wdb = new Database(ev.data.dbPath);`,
      `      try {`,
      `        wdb.exec("PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;");`,
      `        const r = indexCommitHistory({ ...ev.data.opts, computeAsyncPatchIds: false, db: wdb, workstreamSlugToId: new Map(ev.data.opts.workstreamSlugToIdEntries) });`,
      `        self.postMessage({ id, ok: true, res: { batches: r.batches } });`,
      `      } finally { try { wdb.close(); } catch { /* intentional: close worker db handle */ } }`,
      `      return;`,
      `    }`,
      `    if (ev.data.op === "refreshViews") {`,
      `      const wdb = new Database(ev.data.dbPath, { readonly: true });`,
      `      try {`,
      `        wdb.exec("PRAGMA busy_timeout = 5000;");`,
      `        const r = refreshEngineBProjectViews(wdb, ev.data.homeDir, ev.data.projectId, ev.data.canonicalRoot, ev.data.explicitPortable);`,
      `        self.postMessage({ id, ok: true, res: r });`,
      `      } finally { try { wdb.close(); } catch { /* intentional: close worker db handle */ } }`,
      `      return;`,
      `    }`,
      `    const obsOpts = ev.data.observeOpts ?? {};`,
      `    const liveSessionIds = Array.isArray(obsOpts.liveSessionIdsArray) ? new Set(obsOpts.liveSessionIdsArray) : obsOpts.liveSessionIds;`,
      `    self.postMessage({ id, ok: true, res: observeOpenCodeDb(ev.data.dbPath, { ...obsOpts, ...(liveSessionIds ? { liveSessionIds } : {}) }) });`,
      `  } catch (err) {`,
      `    self.postMessage({ id, ok: false, message: err instanceof Error ? err.message : String(err), name: err instanceof Error ? err.name : "Error" });`,
      `  }`,
      `};`,
    ].join("\n")
    try {
      openCodeWorkerUrl = URL.createObjectURL(new Blob([workerCode], { type: "application/typescript" }))
      openCodeWorker = new Worker(openCodeWorkerUrl)
      ;(openCodeWorker as Worker & { unref?: () => void }).unref?.()
    } catch {
      // intentional: worker spawn failure degrades to unavailable error
      disposeWorkerHandle()
      return null
    }
    openCodeWorker.onmessage = (
      ev: MessageEvent<{ id: number; ok: boolean; res?: unknown; message?: string; name?: string }>,
    ) => {
      const pending = pendingWorkerReqs.get(ev.data?.id)
      if (!pending) return
      pendingWorkerReqs.delete(ev.data.id)
      if (ev.data.ok && ev.data.res !== undefined) pending.resolve(ev.data.res)
      else {
        const err = new Error(ev.data?.message ?? "Poller worker failed")
        if (ev.data?.name) err.name = ev.data.name
        pending.reject(err)
      }
    }
    openCodeWorker.onmessageerror = () => {
      failAllPendingAndReset(new PollerWorkerUnavailableError("Poller worker message deserialization error"))
    }
    openCodeWorker.onerror = (ev) => {
      const msg = ev.message || "Poller worker error"
      failAllPendingAndReset(new PollerWorkerUnavailableError(msg))
    }
    return openCodeWorker
  }

  const runWorkerTask = async <T>(
    payload: Record<string, unknown>,
    usesControlPlaneDb = false,
  ): Promise<T> => {
    if (closing) throw new Error("Hivemind daemon poller stopped")
    const worker = getPollerWorker()
    if (!worker) throw new PollerWorkerUnavailableError("Poller worker unavailable")
    const id = nextWorkerReqId++
    const taskPromise = new Promise<T>((resolve, reject) => {
      pendingWorkerReqs.set(id, { resolve: resolve as (v: unknown) => void, reject, usesControlPlaneDb })
      try {
        worker.postMessage({ ...payload, id })
      } catch (err) {
        pendingWorkerReqs.delete(id)
        reject(new PollerWorkerUnavailableError(err instanceof Error ? err.message : String(err)))
      }
    })
    if (usesControlPlaneDb) activeDbTaskPromises.add(taskPromise)
    try {
      return await taskPromise
    } finally {
      if (usesControlPlaneDb) activeDbTaskPromises.delete(taskPromise)
    }
  }

  return {
    canUseWorker,
    async observeOpenCodeDbOffThread(dbPath, observeOpts) {
      const targetPath = dbPath ?? defaultOpenCodeDbPath()
      if (!existsSync(targetPath)) return observeOpenCodeDb(dbPath, observeOpts)
      try {
        const wireOpts = observeOpts.liveSessionIds
          ? { ...observeOpts, liveSessionIds: undefined, liveSessionIdsArray: [...observeOpts.liveSessionIds] }
          : observeOpts
        return await runWorkerTask<OpenCodeObservationResult>({
          op: "observeOpenCode",
          dbPath,
          observeOpts: wireOpts,
        })
      } catch (err) {
        if (!closing && err instanceof PollerWorkerUnavailableError) {
          disposeWorkerHandle()
          return observeOpenCodeDb(dbPath, observeOpts)
        }
        throw err
      }
    },
    async indexCommitsOffThread(opts) {
      return await runWorkerTask<{ batches: readonly IndexedCommitBatchLite[] }>(
        {
          op: "indexCommits",
          dbPath: dbFilePath,
          opts,
        },
        true,
      )
    },
    async stageAScanOffThread(canonicalRoot) {
      return await runWorkerTask<StageAScanResult>({
        op: "stageAScan",
        canonicalRoot,
      })
    },
    async refreshViewsOffThread(homeDir, projectId, canonicalRoot, explicitPortable) {
      await runWorkerTask(
        {
          op: "refreshViews",
          dbPath: dbFilePath,
          homeDir,
          projectId,
          canonicalRoot,
          explicitPortable,
        },
        true,
      )
    },
    markClosing,
    waitForIdle,
    terminate,
  }
}

export function pollT3CodeObserver(
  t3DbPath: string | undefined,
  options: {
    readonly projectIdsByRoot: ReadonlyMap<string, string>
    readonly headShaByProjectId: ReadonlyMap<string, string | null>
    readonly previousStat?: FileStatStamp
  },
): T3CodeObservationResult {
  return observeT3CodeDb(t3DbPath, {
    projectIdsByRoot: options.projectIdsByRoot,
    headShaByProjectId: options.headShaByProjectId,
    includeBatch: true,
    previousStat: options.previousStat,
  })
}

export function persistTier2TurnAnchorsAndDispatchesInTx(
  db: Database,
  projectId: string,
  turnAnchors: readonly DistilledTurnAnchor[],
  taskDispatches: readonly ObservedTaskDispatch[],
): { readonly turnsPersisted: number; readonly dispatchesPersisted: number } {
  if (turnAnchors.length === 0 && taskDispatches.length === 0) {
    return { turnsPersisted: 0, dispatchesPersisted: 0 }
  }
  let turnsPersisted = 0
  let dispatchesPersisted = 0

  runImmediate(db, () => {
    const knownRuns = new Set(
      (
        db.query("SELECT run_id FROM execution_run WHERE project_id = ?").all(projectId) as Array<{
          run_id: string
        }>
      ).map((r) => r.run_id),
    )
    if (knownRuns.size === 0) return

    const maxSeqStmt = db.query(
      "SELECT COALESCE(MAX(turn_seq), 0) AS max_seq FROM turn_anchor WHERE run_id = ?",
    )
    const existingTurnIdStmt = db.query(
      "SELECT turn_seq, intent_summary, started_at FROM turn_anchor WHERE turn_id = ?",
    )
    const nextSeqByRun = new Map<string, number>()
    const seqShiftByRun = new Map<string, Map<number, number>>()
    const seenBatchTurns = new Map<string, { readonly turnId: string; readonly turnSeq: number }>()
    const turnRecordsById = new Map<string, TurnAnchorRecord>()

    for (const anchor of turnAnchors) {
      if (!knownRuns.has(anchor.runId)) continue
      const batchPrev = seenBatchTurns.get(anchor.turnId)
      let assignedSeq: number
      let effectiveTurnId = anchor.turnId
      if (batchPrev) {
        assignedSeq = batchPrev.turnSeq
        effectiveTurnId = batchPrev.turnId
      } else {
        const existing = existingTurnIdStmt.get(anchor.turnId) as {
          turn_seq: number
          intent_summary: string
          started_at: number
        } | null
        const isSyntheticDefaultTurn = anchor.messageId.endsWith(":default")
        const isSameExistingTurn =
          existing !== null &&
          (!isSyntheticDefaultTurn ||
            (existing.intent_summary === anchor.intentSummary && existing.started_at === anchor.startedAt))
        if (isSameExistingTurn && existing) {
          assignedSeq = existing.turn_seq
        } else {
          let baseMax = nextSeqByRun.get(anchor.runId)
          if (baseMax === undefined) {
            baseMax = Number((maxSeqStmt.get(anchor.runId) as { max_seq?: number } | null)?.max_seq ?? 0)
          }
          assignedSeq = baseMax + 1
          nextSeqByRun.set(anchor.runId, assignedSeq)
          if (assignedSeq !== anchor.turnSeq || existing !== null) {
            effectiveTurnId = mintTurnAnchorId(
              sha256Hex(`${anchor.runId}|${assignedSeq}|${anchor.messageId}`).slice(0, 12),
            )
          }
        }
        seenBatchTurns.set(anchor.turnId, { turnId: effectiveTurnId, turnSeq: assignedSeq })
      }

      let runShift = seqShiftByRun.get(anchor.runId)
      if (!runShift) {
        runShift = new Map<number, number>()
        seqShiftByRun.set(anchor.runId, runShift)
      }
      runShift.set(anchor.turnSeq, assignedSeq)

      turnRecordsById.set(
        effectiveTurnId,
        toTurnAnchorRecord(
          {
            ...anchor,
            turnId: effectiveTurnId,
            projectId,
            turnSeq: assignedSeq,
          },
          projectId,
        ),
      )
    }

    const turnRecords = [...turnRecordsById.values()]
    if (turnRecords.length > 0) {
      upsertTurnAnchorsBatch(db, turnRecords)
      turnsPersisted = turnRecords.length
    }

    const dispatchRecords = []
    for (const dispatch of taskDispatches) {
      if (!knownRuns.has(dispatch.parentRunId)) continue
      const childRunId = dispatch.childRunId && knownRuns.has(dispatch.childRunId) ? dispatch.childRunId : null
      const runShift = seqShiftByRun.get(dispatch.parentRunId)
      let remappedTurnSeq = dispatch.turnSeq
      if (runShift?.has(dispatch.turnSeq)) {
        remappedTurnSeq = runShift.get(dispatch.turnSeq)!
      } else if (runShift && runShift.size > 0) {
        remappedTurnSeq = nextSeqByRun.get(dispatch.parentRunId) ?? dispatch.turnSeq
      } else {
        const currentMax =
          nextSeqByRun.get(dispatch.parentRunId) ??
          Number((maxSeqStmt.get(dispatch.parentRunId) as { max_seq?: number } | null)?.max_seq ?? 0)
        if (currentMax > 0 && dispatch.turnSeq <= 1) {
          remappedTurnSeq = currentMax
        }
      }
      const effectiveDispatchId =
        remappedTurnSeq !== dispatch.turnSeq
          ? mintDeterministicDispatchId(dispatch.parentRunId, remappedTurnSeq, dispatch.dispatchId)
          : dispatch.dispatchId
      dispatchRecords.push(
        toTaskDispatchRecord(
          {
            ...dispatch,
            dispatchId: effectiveDispatchId,
            projectId,
            turnSeq: remappedTurnSeq,
            childRunId,
          },
          projectId,
        ),
      )
    }

    if (dispatchRecords.length > 0) {
      upsertTaskDispatchesBatch(db, dispatchRecords)
      dispatchesPersisted = dispatchRecords.length
    }
  })

  return { turnsPersisted, dispatchesPersisted }
}
