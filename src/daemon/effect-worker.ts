import { randomUUID } from "node:crypto"
import { renameSync, unlinkSync, writeFileSync } from "node:fs"
import type { Database } from "bun:sqlite"
import { sha256Hex } from "../archive/primitives.ts"
import { L2_DRIFT_AUDIT_EFFECT_TYPE, processL2DriftOutboxEffect } from "../governance/frontmatter-graph.ts"
import type { CodeLanguageAnalyzer } from "../honeycomb/analyzer-contract.ts"
import {
  DEFAULT_OUTBOX_LEASE_MS, DEFAULT_OUTBOX_MAX_ATTEMPTS, DEFAULT_WRITER_LOCK_TTL_MS,
  acquireWriterLock, commitWithOutbox, completeEffect, failEffect, leaseNextEffect, readWriterLock, writerLockPathForDb,
  type CommitWithOutboxInput, type CommitWithOutboxResult, type EffectOutboxRow,
  type WriterLockHandle, type WriterLockOptions,
} from "../honeycomb/outbox-repo.ts"
import { initSyncDatabase, runImmediateTransaction } from "../honeycomb/schema-ddl.ts"
import { processL1OutboxEffect } from "../honeycomb/skeleton-renderer.ts"
import { defaultCodeLanguageAnalyzer } from "../honeycomb/ts-bun-analyzer.ts"
import { L3_REF_CHECK_EFFECT_TYPE, processL3RefCheckOutboxEffect } from "../kb/reference-pins.ts"

export const DAEMON_INGEST_HOOK_EFFECT_TYPE = "daemon.ingest_hook" as const

export type DaemonHarnessHookName = "claude" | "cursor" | "codex"
export type DaemonEventKind =
  | "daemon.started" | "daemon.stopping" | "effect.enqueued" | "effect.completed"
  | "effect.retried" | "effect.dead_letter" | "hook.ingested" | "rpc.executed" | (string & {})

export interface DaemonSequencedEvent {
  readonly sequence: number; readonly timestamp: number; readonly kind: DaemonEventKind
  readonly harness?: string; readonly payload: Readonly<Record<string, unknown>>
}
export interface DaemonEventReplayLog {
  append(kind: DaemonEventKind, payload: Record<string, unknown>, harness?: string): DaemonSequencedEvent
  since(cursor: number, limit?: number): readonly DaemonSequencedEvent[]
  latestSequence(): number
  subscribe(listener: (event: DaemonSequencedEvent) => void): () => void
}
export interface DaemonEffectContext {
  readonly db: Database; readonly projectRoot: string; readonly effect: EffectOutboxRow
  readonly analyzer: CodeLanguageAnalyzer; readonly runWrite: <T>(fn: (db: Database) => T) => Promise<T>
}
export type DaemonEffectHandler = (
  ctx: DaemonEffectContext,
) => Promise<Record<string, unknown> | void> | Record<string, unknown> | void

export interface DaemonEffectWorkerOptions {
  readonly sqlitePath: string; readonly projectRoot: string; readonly leaseOwner?: string
  readonly leaseDurationMs?: number; readonly maxAttempts?: number; readonly pollIntervalMs?: number
  readonly maxReplayEvents?: number; readonly analyzer?: CodeLanguageAnalyzer
  readonly customHandlers?: Readonly<Record<string, DaemonEffectHandler>>
  readonly lockOptions?: WriterLockOptions; readonly holdWriterLock?: boolean
}
export interface DaemonDrainStepResult {
  readonly processed: boolean; readonly effectId?: string; readonly effectType?: string
  readonly outcome?: "completed" | "retried" | "dead_letter" | "lease_lost"; readonly error?: string
}
export interface DaemonWorkerStats {
  readonly pending: number; readonly leased: number; readonly completed: number; readonly deadLetter: number
  readonly processedTotal: number; readonly latestSequence: number
  readonly sqliteBusyErrors: number; readonly running: boolean
}
export interface DaemonEffectWorker {
  readonly db: Database; readonly sqlitePath: string; readonly projectRoot: string
  readonly eventLog: DaemonEventReplayLog
  start(): void
  stop(): Promise<void>
  enqueueCommand<T = void>(input: CommitWithOutboxInput<T>): Promise<CommitWithOutboxResult<T>>
  enqueueHookEvent(
    harness: DaemonHarnessHookName, payload: Record<string, unknown>, idempotencyKey?: string,
  ): Promise<{ readonly commandId: string; readonly effectId: string; readonly event: DaemonSequencedEvent }>
  drainOnce(): Promise<DaemonDrainStepResult>
  drainAll(maxItems?: number): Promise<number>
  getStats(): DaemonWorkerStats
}

interface RawEventRow {
  readonly sequence: number; readonly timestamp: number; readonly kind: DaemonEventKind
  readonly harness: string | null; readonly payload_json: string
}

const DAEMON_EVENT_LOG_DDL = `
CREATE TABLE IF NOT EXISTS daemon_event_log (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp INTEGER NOT NULL,
  kind TEXT NOT NULL,
  harness TEXT,
  payload_json TEXT NOT NULL
);`

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v)
const nonEmpty = (v: unknown): string | null => (typeof v === "string" && v.trim().length > 0 ? v.trim() : null)

function rowToEvent(r: RawEventRow): DaemonSequencedEvent {
  let payload: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(r.payload_json)
    if (isRecord(parsed)) payload = parsed
  } catch {}
  return { sequence: r.sequence, timestamp: r.timestamp, kind: r.kind, ...(r.harness ? { harness: r.harness } : {}), payload }
}

function extractHookProjection(harness: DaemonHarnessHookName, raw: Record<string, unknown>, projectRoot: string) {
  const params = isRecord(raw.params) ? raw.params : {}
  const codexThread = isRecord(params.thread) ? params.thread : {}
  const codexItem = isRecord(params.item) ? params.item : {}
  const toolInput = isRecord(raw.tool_input) ? raw.tool_input : {}

  if (harness === "claude") {
    const eventName = nonEmpty(raw.hook_event_name) ?? "PostToolUse"
    const sessionId = nonEmpty(raw.session_id) ?? "claude_default"
    const toolName = nonEmpty(raw.tool_name) ?? (eventName === "FileChanged" ? "file_changed" : eventName)
    const callId = nonEmpty(raw.tool_use_id) ?? nonEmpty(raw.turn_id)
    const targetPath = nonEmpty(raw.file_path) ?? nonEmpty(toolInput.file_path)
    const worktreeRoot = nonEmpty(raw.cwd) ?? projectRoot
    const batchLen = Array.isArray(raw.batch) ? raw.batch.length : 0
    return {
      canonicalHarness: "claude_code", driver: "claude_hooks", sessionId, eventName, worktreeRoot,
      itemKind: eventName === "FileChanged" ? "diff" : "tool_call", callId, toolName, status: "completed", targetPath,
      summary: batchLen > 0 ? `${eventName} (${batchLen} tool items)` : `${eventName}: ${toolName}${targetPath ? ` (${targetPath})` : ""}`,
    }
  }
  if (harness === "cursor") {
    const eventName = nonEmpty(raw.hook_event_name) ?? "afterFileEdit"
    const sessionId = nonEmpty(raw.conversation_id) ?? "cursor_default"
    const targetPath = nonEmpty(raw.file_path)
    const cmd = nonEmpty(raw.command)
    const roots = Array.isArray(raw.workspace_roots) ? raw.workspace_roots : []
    const worktreeRoot = nonEmpty(roots[0]) ?? projectRoot
    return {
      canonicalHarness: "cursor", driver: "cursor_acp", sessionId, eventName, worktreeRoot,
      itemKind: eventName === "afterFileEdit" ? "diff" : "tool_call",
      callId: nonEmpty(raw.generation_id), toolName: cmd ? "shell" : eventName,
      status: nonEmpty(raw.status) ?? "completed", targetPath,
      summary: cmd ? `${eventName}: ${cmd}` : `${eventName}${targetPath ? ` (${targetPath})` : ""}`,
    }
  }
  const eventName = nonEmpty(raw.method) ?? "item/completed"
  const sessionId = nonEmpty(codexThread.id) ?? nonEmpty(params.threadId) ?? nonEmpty(raw.threadId) ?? "codex_default"
  const itemType = nonEmpty(codexItem.type) ?? eventName
  const cmd = nonEmpty(codexItem.command)
  const worktreeRoot = nonEmpty(codexThread.cwd) ?? nonEmpty(params.cwd) ?? projectRoot
  const threadStatus = isRecord(codexThread.status) ? nonEmpty(codexThread.status.type) : null
  return {
    canonicalHarness: "codex", driver: "codex_app_server", sessionId, eventName, worktreeRoot,
    itemKind: itemType === "agentMessage" ? "assistant" : "tool_call",
    callId: nonEmpty(codexItem.id) ?? nonEmpty(params.turnId), toolName: itemType,
    status: nonEmpty(codexItem.status) ?? threadStatus ?? (eventName === "item/started" ? "inProgress" : "completed"),
    targetPath: nonEmpty(codexItem.cwd) ?? worktreeRoot,
    summary: cmd ? `${eventName}: ${cmd}` : `${eventName} (${itemType})`,
  }
}

function projectHookIntoTrajectory(
  db: Database, projectRoot: string, effectId: string, harness: DaemonHarnessHookName, rawPayload: Record<string, unknown>,
): Record<string, unknown> {
  const proj = extractHookProjection(harness, rawPayload, projectRoot)
  const now = Date.now()
  const sessionUri = `hm://trajectory/${proj.canonicalHarness}/${proj.sessionId}`
  const itemUri = `hm://trajectory/${proj.canonicalHarness}/${proj.sessionId}/item/${effectId}`
  const payloadSha = sha256Hex(JSON.stringify(rawPayload))

  runImmediateTransaction(db, () => {
    db.query(
      `INSERT INTO trajectory_session (
         session_uri, session_id, root_session_id, parent_session_id, depth, harness, driver,
         native_session_ref, native_parent_ref, project_root, worktree_root, status, created_at, updated_at
       ) VALUES (?, ?, ?, NULL, 0, ?, ?, ?, NULL, ?, ?, ?, ?, ?)
       ON CONFLICT(session_id) DO UPDATE SET status = excluded.status, worktree_root = excluded.worktree_root, updated_at = excluded.updated_at`,
    ).run(
      sessionUri, proj.sessionId, proj.sessionId, proj.canonicalHarness, proj.driver,
      proj.sessionId, projectRoot, proj.worktreeRoot, proj.status === "inProgress" ? "running" : "idle", now, now,
    )
    const maxRow = db
      .query("SELECT COALESCE(MAX(ordinal), 0) AS max_ord FROM trajectory_item WHERE session_id = ? AND turn_index = 0")
      .get(proj.sessionId) as { max_ord?: number } | null
    db.query(
      `INSERT OR REPLACE INTO trajectory_item (
         item_uri, session_id, turn_index, ordinal, item_kind, call_id, tool_name,
         status, target_path, summary, payload_blob_sha, raw_source_ref, created_at
       ) VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      itemUri, proj.sessionId, (maxRow?.max_ord ?? 0) + 1, proj.itemKind, proj.callId, proj.toolName,
      proj.status, proj.targetPath, proj.summary, payloadSha, `hook:${harness}:${proj.eventName}`, now,
    )
  })
  return { harness: proj.canonicalHarness, sessionId: proj.sessionId, eventName: proj.eventName, itemUri }
}

export function createDaemonEffectWorker(options: DaemonEffectWorkerOptions): DaemonEffectWorker {
  const leaseOwner = options.leaseOwner ?? `daemon:${process.pid}:${randomUUID().slice(0, 8)}`
  const leaseDurationMs = Math.max(100, options.leaseDurationMs ?? DEFAULT_OUTBOX_LEASE_MS)
  const maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_OUTBOX_MAX_ATTEMPTS)
  const pollIntervalMs = Math.max(5, options.pollIntervalMs ?? 50)
  const maxReplayEvents = Math.max(32, options.maxReplayEvents ?? 2000)
  const analyzer = options.analyzer ?? defaultCodeLanguageAnalyzer

  const writerLock: WriterLockHandle | null =
    options.holdWriterLock === false ? null : acquireWriterLock(writerLockPathForDb(options.sqlitePath), options.lockOptions)

  let db: Database
  try {
    db = initSyncDatabase(options.sqlitePath, { busyTimeoutMs: 5000 })
    runImmediateTransaction(db, () => db.exec(DAEMON_EVENT_LOG_DDL))
  } catch (err) {
    writerLock?.release()
    throw err
  }

  let closed = false, stopping = false, running = false, processedTotal = 0, sqliteBusyErrors = 0
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null
  let stopPromise: Promise<void> | null = null
  let writeChain: Promise<unknown> = Promise.resolve()
  let drainChain: Promise<unknown> = Promise.resolve()

  const refreshWriterLockHeartbeat = (): void => {
    if (closed || stopping || !writerLock || writerLock.released) return
    const current = readWriterLock(writerLock.lockPath)
    if (!current || current.token !== writerLock.payload.token) return
    const tmpPath = `${writerLock.lockPath}.hb.${process.pid}.${randomUUID().slice(0, 8)}`
    try {
      const refreshed = { ...writerLock.payload, acquiredAt: options.lockOptions?.now?.() ?? Date.now() }
      writeFileSync(tmpPath, `${JSON.stringify(refreshed)}\n`, { encoding: "utf8", mode: 0o600 })
      renameSync(tmpPath, writerLock.lockPath)
    } catch {
      try { unlinkSync(tmpPath) } catch {}
    }
  }

  if (writerLock) {
    const staleMs = options.lockOptions?.staleMs ?? DEFAULT_WRITER_LOCK_TTL_MS
    const heartbeatMs = Math.max(20, Math.floor(staleMs / 3))
    heartbeatTimer = setInterval(refreshWriterLockHeartbeat, heartbeatMs)
    if (typeof heartbeatTimer.unref === "function") heartbeatTimer.unref()
  }

  const ringBuffer: DaemonSequencedEvent[] = []
  const listeners = new Set<(event: DaemonSequencedEvent) => void>()

  const initialRows = db
    .query("SELECT sequence, timestamp, kind, harness, payload_json FROM daemon_event_log ORDER BY sequence DESC LIMIT ?")
    .all(maxReplayEvents) as RawEventRow[]
  for (let i = initialRows.length - 1; i >= 0; i -= 1) ringBuffer.push(rowToEvent(initialRows[i]!))
  let latestSeq = ringBuffer.length > 0 ? ringBuffer[ringBuffer.length - 1]!.sequence : 0

  const trackBusy = (err: unknown): void => {
    if (String(err).includes("SQLITE_BUSY")) sqliteBusyErrors += 1
  }

  const runSerializedWrite = <T>(fn: (database: Database) => T): Promise<T> => {
    if (closed || stopping) return Promise.reject(new Error("daemon-effect-worker: worker is stopped"))
    const task = writeChain.then(() => {
      if (closed || stopping) throw new Error("daemon-effect-worker: worker is stopped")
      try { return fn(db) } catch (err) { trackBusy(err); throw err }
    })
    writeChain = task.catch(() => {})
    return task
  }

  const appendEventSync = (kind: DaemonEventKind, payload: Record<string, unknown>, harness?: string): DaemonSequencedEvent => {
    if (closed) throw new Error("daemon-effect-worker: cannot append event while stopped")
    const timestamp = Date.now()
    let seq = 0
    try {
      runImmediateTransaction(db, () => {
        const row = db
          .query("INSERT INTO daemon_event_log (timestamp, kind, harness, payload_json) VALUES (?, ?, ?, ?) RETURNING sequence")
          .get(timestamp, kind, harness ?? null, JSON.stringify(payload ?? {})) as { sequence: number }
        seq = row.sequence
      })
    } catch (err) {
      trackBusy(err)
      throw err
    }
    latestSeq = Math.max(latestSeq, seq)
    const event: DaemonSequencedEvent = { sequence: seq, timestamp, kind, ...(harness ? { harness } : {}), payload }
    ringBuffer.push(event)
    if (ringBuffer.length > maxReplayEvents) ringBuffer.splice(0, ringBuffer.length - maxReplayEvents)
    for (const listener of listeners) {
      try { listener(event) } catch { /* isolate subscriber failure */ }
    }
    return event
  }

  const eventLog: DaemonEventReplayLog = {
    append: appendEventSync,
    since(cursor: number, limit = 500): readonly DaemonSequencedEvent[] {
      const safeCursor = Number.isFinite(cursor) && cursor > 0 ? Math.floor(cursor) : 0
      const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(2000, Math.floor(limit))) : 500
      if (closed || (ringBuffer.length > 0 && safeCursor >= ringBuffer[0]!.sequence - 1)) {
        return ringBuffer.filter((ev) => ev.sequence > safeCursor).slice(0, safeLimit)
      }
      const rows = db
        .query("SELECT sequence, timestamp, kind, harness, payload_json FROM daemon_event_log WHERE sequence > ? ORDER BY sequence ASC LIMIT ?")
        .all(safeCursor, safeLimit) as RawEventRow[]
      return rows.map(rowToEvent)
    },
    latestSequence: () => latestSeq,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }

  const dispatchEffect = async (effect: EffectOutboxRow): Promise<Record<string, unknown>> => {
    const custom = options.customHandlers?.[effect.effect_type]
    if (custom) {
      return (await custom({ db, projectRoot: options.projectRoot, effect, analyzer, runWrite: runSerializedWrite })) ?? {}
    }
    if (
      effect.effect_type === "l1.reindex_files" ||
      effect.effect_type === "l1.git_cochange" ||
      effect.effect_type === "l1.record_test_impact"
    ) {
      return runSerializedWrite((database) => {
        const res = processL1OutboxEffect(database, options.projectRoot, effect, { analyzer })
        return {
          indexedCount: res.indexedPaths.length, skippedCount: res.skippedPaths.length,
          cochangePairsUpdated: res.cochangePairsUpdated, testImpactRecorded: res.testImpactRecorded,
        }
      })
    }
    if (effect.effect_type === L2_DRIFT_AUDIT_EFFECT_TYPE) {
      return runSerializedWrite((database) => {
        const res = processL2DriftOutboxEffect(database, effect, options.projectRoot)
        return { driftOk: res.audit.ok, totalDriftCount: res.audit.totalDriftCount }
      })
    }
    if (effect.effect_type === L3_REF_CHECK_EFFECT_TYPE) {
      const res = processL3RefCheckOutboxEffect(effect, options.projectRoot)
      return { aligned: res.report.ok, alertCount: res.report.alerts.length }
    }
    if (effect.effect_type === DAEMON_INGEST_HOOK_EFFECT_TYPE) {
      const envelope = JSON.parse(effect.payload_json || "{}") as { harness?: DaemonHarnessHookName; payload?: Record<string, unknown> }
      return runSerializedWrite((database) =>
        projectHookIntoTrajectory(database, options.projectRoot, effect.effect_id, envelope.harness ?? "claude", isRecord(envelope.payload) ? envelope.payload : {}),
      )
    }
    return { ignored: true, effectType: effect.effect_type }
  }

  const drainOnceInternal = async (): Promise<DaemonDrainStepResult> => {
    if (closed) return { processed: false }
    const leased = await runSerializedWrite((database) =>
      leaseNextEffect(database, { leaseOwner, leaseDurationMs, maxAttempts, nowMs: Date.now() }),
    )
    if (!leased) return { processed: false }

    try {
      const detail = await dispatchEffect(leased)
      const completed = await runSerializedWrite((database) =>
        completeEffect(database, leased.effect_id, { leaseOwner, nowMs: Date.now() }),
      )
      processedTotal += 1
      if (!completed) return { processed: true, effectId: leased.effect_id, effectType: leased.effect_type, outcome: "lease_lost" }
      await runSerializedWrite(() =>
        appendEventSync("effect.completed", { effectId: leased.effect_id, effectType: leased.effect_type, detail }),
      )
      return { processed: true, effectId: leased.effect_id, effectType: leased.effect_type, outcome: "completed" }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const failed = await runSerializedWrite((database) =>
        failEffect(database, leased.effect_id, { leaseOwner, maxAttempts, nowMs: Date.now(), error: message }),
      )
      processedTotal += 1
      if (!failed.row) return { processed: true, effectId: leased.effect_id, effectType: leased.effect_type, outcome: "lease_lost", error: message }
      const outcome = failed.deadLettered ? "dead_letter" : "retried"
      await runSerializedWrite(() =>
        appendEventSync(failed.deadLettered ? "effect.dead_letter" : "effect.retried", {
          effectId: leased.effect_id, effectType: leased.effect_type, attemptCount: failed.attemptCount, error: message,
        }),
      )
      return { processed: true, effectId: leased.effect_id, effectType: leased.effect_type, outcome, error: message }
    }
  }

  const drainOnce = (): Promise<DaemonDrainStepResult> => {
    const task = drainChain.then(() => drainOnceInternal())
    drainChain = task.catch(() => {})
    return task
  }

  const drainAll = async (maxItems = 500): Promise<number> => {
    const cap = Math.max(1, Math.floor(maxItems))
    let count = 0
    while (count < cap && !closed) {
      if (!(await drainOnce()).processed) break
      count += 1
    }
    return count
  }

  const enqueueCommand = async <T = void>(input: CommitWithOutboxInput<T>): Promise<CommitWithOutboxResult<T>> => {
    const result = await runSerializedWrite((database) => commitWithOutbox(database, input))
    if (!result.deduplicated && result.effects.length > 0) {
      await runSerializedWrite(() =>
        appendEventSync("effect.enqueued", {
          commandId: result.commandId, commandKind: input.commandKind,
          effectIds: result.effects.map((e) => e.effectId), effectTypes: result.effects.map((e) => e.row.effect_type),
        }),
      )
    }
    return result
  }

  const enqueueHookEvent: DaemonEffectWorker["enqueueHookEvent"] = async (harness, payload, idempotencyKey) => {
    const committed = await runSerializedWrite((database) =>
      commitWithOutbox(database, {
        commandKind: `daemon.hook.${harness}`,
        idempotencyKey: idempotencyKey ?? null,
        effects: [{ effectType: DAEMON_INGEST_HOOK_EFFECT_TYPE, dedupKey: idempotencyKey ?? `${harness}:${randomUUID()}`, payload: { harness, payload } }],
      }),
    )
    const effectId = committed.effects[0]?.effectId ?? `dedup:${committed.commandId}`
    const event = await runSerializedWrite(() =>
      appendEventSync("hook.ingested", {
        harness, commandId: committed.commandId, effectId, deduplicated: committed.deduplicated,
        eventName: nonEmpty(payload.hook_event_name) ?? nonEmpty(payload.method) ?? "hook",
      }, harness),
    )
    return { commandId: committed.commandId, effectId, event }
  }

  const start = (): void => {
    if (running || closed || stopping) return
    running = true
    pollTimer = setInterval(() => { if (!closed && !stopping) void drainOnce().catch(() => {}) }, pollIntervalMs)
    if (typeof pollTimer.unref === "function") pollTimer.unref()
  }

  const stop = (): Promise<void> => {
    if (stopPromise) return stopPromise
    stopping = true
    running = false
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null }
    if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null }
    stopPromise = (async () => {
      await drainChain.catch(() => {})
      await writeChain.catch(() => {})
      closed = true
      listeners.clear()
      try { db.close() } finally { writerLock?.release() }
    })()
    return stopPromise
  }

  const getStats = (): DaemonWorkerStats => {
    const counts = { pending: 0, leased: 0, completed: 0, dead_letter: 0 }
    if (!closed) {
      const rows = db.query("SELECT status, COUNT(*) AS cnt FROM effect_outbox GROUP BY status").all() as Array<{ status: keyof typeof counts; cnt: number }>
      for (const r of rows) if (r.status in counts) counts[r.status] = r.cnt
    }
    return {
      pending: counts.pending, leased: counts.leased, completed: counts.completed, deadLetter: counts.dead_letter,
      processedTotal, latestSequence: latestSeq, sqliteBusyErrors, running,
    }
  }

  return {
    db, sqlitePath: options.sqlitePath, projectRoot: options.projectRoot, eventLog,
    start, stop, enqueueCommand, enqueueHookEvent, drainOnce, drainAll, getStats,
  }
}
