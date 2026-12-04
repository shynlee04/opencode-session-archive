import { randomUUID } from "node:crypto"
import { existsSync, linkSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { hostname } from "node:os"
import path from "node:path"
import type { Database } from "bun:sqlite"
import { initSyncDatabase, openReadOnlyIndexDatabase, runImmediateTransaction } from "./schema-ddl.ts"

export const WRITER_LOCK_FILENAME = ".writer.lock"
export const DEFAULT_WRITER_LOCK_TTL_MS = 30_000
export const DEFAULT_WRITER_LOCK_TIMEOUT_MS = 5_000
export const DEFAULT_WRITER_LOCK_RETRY_MS = 15
export const DEFAULT_OUTBOX_LEASE_MS = 30_000
export const DEFAULT_OUTBOX_MAX_ATTEMPTS = 3

const SYNC_SLEEP_VIEW = new Int32Array(new SharedArrayBuffer(4))

export type CommandReceiptStatus = "accepted" | "applied" | "rejected"
export type EffectOutboxStatus = "pending" | "leased" | "completed" | "dead_letter"
export type KnownEffectType =
  | "l1.reindex_files" | "l1.git_cochange" | "l1.record_test_impact"
  | "l2.drift_audit" | "l3.ref_check" | "l4.embed_items" | (string & {})

export interface WriterLockPayload { readonly pid: number; readonly acquiredAt: number; readonly host: string; readonly token: string }
export interface WriterLockHandle { readonly lockPath: string; readonly payload: WriterLockPayload; readonly released: boolean; release(): void }
export interface WriterLockOptions {
  readonly staleMs?: number; readonly timeoutMs?: number; readonly retryDelayMs?: number
  readonly now?: () => number; readonly isPidAlive?: (pid: number) => boolean
  readonly pid?: number; readonly host?: string
}

export class WriterLockBusyError extends Error {
  readonly lockPath: string
  readonly holder: WriterLockPayload | null
  readonly timeoutMs: number

  constructor(lockPath: string, holder: WriterLockPayload | null, timeoutMs: number) {
    const info = holder ? ` (pid=${holder.pid}, host=${holder.host})` : ""
    super(`substrate: writer lock busy at ${lockPath}${info} after ${timeoutMs}ms`)
    this.name = "WriterLockBusyError"
    this.lockPath = lockPath
    this.holder = holder
    this.timeoutMs = timeoutMs
  }
}

export class OutboxValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "OutboxValidationError"
  }
}

export interface CommandReceiptRow {
  readonly command_id: string; readonly command_kind: string; readonly idempotency_key: string | null
  readonly status: CommandReceiptStatus; readonly applied_at: number
}

export interface EffectOutboxRow {
  readonly effect_id: string; readonly effect_type: string; readonly dedup_key: string; readonly payload_json: string
  readonly status: EffectOutboxStatus; readonly attempt_count: number
  readonly lease_owner: string | null; readonly lease_expires_at: number | null
  readonly created_at: number; readonly updated_at: number
}

export interface EnqueueEffectInput {
  readonly effectId?: string; readonly effectType: KnownEffectType; readonly dedupKey: string
  readonly payload: unknown; readonly nowMs?: number
}
export interface EnqueueEffectResult { readonly effectId: string; readonly coalesced: boolean; readonly row: EffectOutboxRow }

export interface CommitWithOutboxInput<T = void> {
  readonly commandId?: string; readonly commandKind: string; readonly idempotencyKey?: string | null
  readonly nowMs?: number; readonly effects?: readonly EnqueueEffectInput[]; readonly project?: (db: Database) => T
}
export interface CommitWithOutboxResult<T = void> {
  readonly commandId: string; readonly deduplicated: boolean; readonly receipt: CommandReceiptRow
  readonly projection: T | undefined; readonly effects: readonly EnqueueEffectResult[]
}

export interface LeaseNextEffectOptions {
  readonly leaseOwner: string; readonly leaseDurationMs?: number; readonly maxAttempts?: number
  readonly nowMs?: number; readonly effectTypes?: readonly string[]
}
export interface CompleteEffectOptions { readonly leaseOwner?: string; readonly nowMs?: number }
export interface FailEffectOptions { readonly leaseOwner?: string; readonly maxAttempts?: number; readonly nowMs?: number; readonly error?: string }
export interface FailEffectResult { readonly row: EffectOutboxRow | null; readonly deadLettered: boolean; readonly attemptCount: number; readonly error?: string }
export interface ListDeadLetterOptions { readonly limit?: number; readonly effectType?: string }
export interface RunEffectWorkerOptions {
  readonly leaseOwner: string; readonly leaseDurationMs?: number; readonly maxAttempts?: number
  readonly nowMs?: () => number; readonly effectTypes?: readonly string[]; readonly lockOptions?: WriterLockOptions
}
export interface RunEffectWorkerResult {
  readonly processed: boolean; readonly effectId?: string
  readonly outcome?: "completed" | "retried" | "dead_letter" | "lease_lost"; readonly error?: string
}

export const writerLockPathForCanonicalRoot = (canonicalRoot: string): string =>
  path.join(path.resolve(canonicalRoot), ".session-archive", WRITER_LOCK_FILENAME)

export const writerLockPathForArchiveDir = (archiveDir: string): string =>
  path.join(path.resolve(archiveDir), WRITER_LOCK_FILENAME)

export const writerLockPathForDb = (sqlitePath: string): string =>
  path.join(path.dirname(path.resolve(sqlitePath)), WRITER_LOCK_FILENAME)

function resolveLockPath(target: string): string {
  const resolved = path.resolve(target)
  if (path.basename(resolved) === WRITER_LOCK_FILENAME) return resolved
  if (/\.(?:sqlite3?|db)$/i.test(resolved)) return path.join(path.dirname(resolved), WRITER_LOCK_FILENAME)
  return path.join(resolved, WRITER_LOCK_FILENAME)
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "EPERM"
  }
}

export function readWriterLock(lockPath: string): WriterLockPayload | null {
  try {
    const raw = readFileSync(lockPath, "utf8").trim()
    if (!raw) return null
    const p = JSON.parse(raw) as Partial<WriterLockPayload>
    if (
      typeof p.pid !== "number" || typeof p.acquiredAt !== "number" ||
      typeof p.host !== "string" || typeof p.token !== "string"
    ) return null
    return { pid: p.pid, acquiredAt: p.acquiredAt, host: p.host, token: p.token }
  } catch {
    return null
  }
}

function unlinkIfExists(filePath: string): void {
  try {
    unlinkSync(filePath)
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err
  }
}

function makeHandle(lockPath: string, payload: WriterLockPayload): WriterLockHandle {
  let released = false
  return {
    lockPath,
    payload,
    get released() { return released },
    release() {
      if (released) return
      released = true
      const current = readWriterLock(lockPath)
      if (!current || current.token !== payload.token) return
      unlinkIfExists(lockPath)
    },
  }
}

function tryCreateLockFile(lockPath: string, payload: WriterLockPayload): WriterLockHandle | null {
  const tmpPath = `${lockPath}.tmp.${payload.pid}.${payload.token}`
  let tmpCreated = false
  try {
    writeFileSync(tmpPath, `${JSON.stringify(payload)}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 })
    tmpCreated = true
    linkSync(tmpPath, lockPath)
    return makeHandle(lockPath, payload)
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "EEXIST") return null
    throw err
  } finally {
    if (tmpCreated) unlinkIfExists(tmpPath)
  }
}

function inspectLockStaleness(
  lockPath: string, nowMs: number, staleMs: number, localHost: string, pidAliveCheck: (pid: number) => boolean,
): { readonly stale: boolean; readonly missing: boolean; readonly holder: WriterLockPayload | null } {
  const holder = readWriterLock(lockPath)
  if (holder) {
    const expired = nowMs - holder.acquiredAt >= staleMs
    const deadLocalPid = holder.host === localHost && !pidAliveCheck(holder.pid)
    return { stale: expired || deadLocalPid, missing: false, holder }
  }
  try {
    const stat = statSync(lockPath)
    return { stale: nowMs - stat.mtimeMs >= Math.min(staleMs, 500), missing: false, holder: null }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return { stale: false, missing: true, holder: null }
    return { stale: false, missing: false, holder: null }
  }
}

function tryReclaimStaleLock(
  lockPath: string, nowMs: number, staleMs: number, localHost: string, pidAliveCheck: (pid: number) => boolean,
): { readonly reclaimed: boolean; readonly holder: WriterLockPayload | null } {
  const initial = inspectLockStaleness(lockPath, nowMs, staleMs, localHost, pidAliveCheck)
  if (initial.missing) return { reclaimed: true, holder: null }
  if (!initial.stale) return { reclaimed: false, holder: initial.holder }

  const reclaimPath = `${lockPath}.reclaim`
  try {
    writeFileSync(reclaimPath, `${process.pid}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 })
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "EEXIST") {
      try {
        if (Date.now() - statSync(reclaimPath).mtimeMs >= Math.max(500, Math.min(staleMs, 5_000))) {
          unlinkIfExists(reclaimPath)
        }
      } catch { /* ignore if reclaim guard already removed */ }
      return { reclaimed: false, holder: initial.holder }
    }
    throw err
  }
  try {
    // Re-verify staleness under exclusive .reclaim guard so concurrent writers cannot unlink a newly acquired lock.
    const verified = inspectLockStaleness(lockPath, nowMs, staleMs, localHost, pidAliveCheck)
    if (verified.missing) return { reclaimed: true, holder: null }
    if (!verified.stale) return { reclaimed: false, holder: verified.holder }
    unlinkIfExists(lockPath)
    return { reclaimed: true, holder: verified.holder }
  } finally {
    unlinkIfExists(reclaimPath)
  }
}

function normalizedLockConfig(options?: WriterLockOptions) {
  return {
    staleMs: options?.staleMs ?? DEFAULT_WRITER_LOCK_TTL_MS,
    timeoutMs: options?.timeoutMs ?? DEFAULT_WRITER_LOCK_TIMEOUT_MS,
    retryDelayMs: Math.max(1, options?.retryDelayMs ?? DEFAULT_WRITER_LOCK_RETRY_MS),
    now: options?.now ?? Date.now,
    isPidAlive: options?.isPidAlive ?? isProcessAlive,
    pid: options?.pid ?? process.pid,
    host: options?.host ?? hostname(),
  }
}

type LockConfig = ReturnType<typeof normalizedLockConfig>
type LockAttemptOutcome =
  | { readonly kind: "acquired"; readonly handle: WriterLockHandle }
  | { readonly kind: "retry-now"; readonly consumedGrace: boolean }
  | { readonly kind: "sleep"; readonly delayMs: number }

function stepLockAcquisition(
  lockPath: string, cfg: LockConfig, wallDeadline: number, attempt: number, reclaimGraceAvailable: boolean,
): LockAttemptOutcome {
  const payload: WriterLockPayload = { pid: cfg.pid, acquiredAt: cfg.now(), host: cfg.host, token: randomUUID() }
  const handle = tryCreateLockFile(lockPath, payload)
  if (handle) return { kind: "acquired", handle }
  const probe = tryReclaimStaleLock(lockPath, cfg.now(), cfg.staleMs, cfg.host, cfg.isPidAlive)
  const remaining = wallDeadline - Date.now()
  if (probe.reclaimed && (remaining > 0 || reclaimGraceAvailable)) {
    return { kind: "retry-now", consumedGrace: remaining <= 0 }
  }
  if (remaining <= 0) throw new WriterLockBusyError(lockPath, probe.holder, cfg.timeoutMs)
  return { kind: "sleep", delayMs: Math.min(remaining, cfg.retryDelayMs * Math.min(8, 1 + Math.floor(attempt / 4))) }
}

export function acquireWriterLock(target: string, options?: WriterLockOptions): WriterLockHandle {
  const lockPath = resolveLockPath(target)
  const cfg = normalizedLockConfig(options)
  mkdirSync(path.dirname(lockPath), { recursive: true })
  const wallDeadline = Date.now() + cfg.timeoutMs
  for (let attempt = 0, grace = true; ; ) {
    const step = stepLockAcquisition(lockPath, cfg, wallDeadline, attempt, grace)
    if (step.kind === "acquired") return step.handle
    if (step.kind === "retry-now") {
      if (step.consumedGrace) grace = false
      continue
    }
    attempt += 1
    Atomics.wait(SYNC_SLEEP_VIEW, 0, 0, step.delayMs)
  }
}

export async function acquireWriterLockAsync(target: string, options?: WriterLockOptions): Promise<WriterLockHandle> {
  const lockPath = resolveLockPath(target)
  const cfg = normalizedLockConfig(options)
  mkdirSync(path.dirname(lockPath), { recursive: true })
  const wallDeadline = Date.now() + cfg.timeoutMs
  for (let attempt = 0, grace = true; ; ) {
    const step = stepLockAcquisition(lockPath, cfg, wallDeadline, attempt, grace)
    if (step.kind === "acquired") return step.handle
    if (step.kind === "retry-now") {
      if (step.consumedGrace) grace = false
      continue
    }
    attempt += 1
    await Bun.sleep(step.delayMs)
  }
}

export function releaseWriterLock(handle: WriterLockHandle): void {
  handle.release()
}

export function withWriterLock<T>(target: string, fn: () => T, options?: WriterLockOptions): T {
  const handle = acquireWriterLock(target, options)
  try { return fn() } finally { handle.release() }
}

export async function withWriterLockAsync<T>(
  target: string, fn: () => Promise<T> | T, options?: WriterLockOptions,
): Promise<T> {
  const handle = await acquireWriterLockAsync(target, options)
  try { return await fn() } finally { handle.release() }
}

function withLockedDb<T>(sqlitePath: string, fn: (db: Database) => T, lockOptions?: WriterLockOptions): T {
  return withWriterLock(writerLockPathForDb(sqlitePath), () => {
    const db = initSyncDatabase(sqlitePath)
    try { return fn(db) } finally { db.close() }
  }, lockOptions)
}

function withLockedDbAsync<T>(sqlitePath: string, fn: (db: Database) => T, lockOptions?: WriterLockOptions): Promise<T> {
  return withWriterLockAsync(writerLockPathForDb(sqlitePath), () => {
    const db = initSyncDatabase(sqlitePath)
    try { return fn(db) } finally { db.close() }
  }, lockOptions)
}

function requireNonEmpty(value: string, fieldName: string): string {
  const trimmed = value.trim()
  if (trimmed.length === 0) throw new OutboxValidationError(`outbox-repo: ${fieldName} must be a non-empty string`)
  return trimmed
}

export function enqueueEffect(db: Database, input: EnqueueEffectInput): EnqueueEffectResult {
  const effectType = requireNonEmpty(input.effectType, "effectType")
  const dedupKey = requireNonEmpty(input.dedupKey, "dedupKey")
  const candidateId = input.effectId ? requireNonEmpty(input.effectId, "effectId") : `eff_${randomUUID()}`
  const nowMs = input.nowMs ?? Date.now()
  const payloadJson = typeof input.payload === "string" ? input.payload : JSON.stringify(input.payload ?? {})

  return runImmediateTransaction(db, () => {
    const row = db
      .query(
        `INSERT INTO effect_outbox (
           effect_id, effect_type, dedup_key, payload_json, status,
           attempt_count, lease_owner, lease_expires_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, 'pending', 0, NULL, NULL, ?, ?)
         ON CONFLICT(effect_type, dedup_key) WHERE status = 'pending'
         DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at
         RETURNING *`,
      )
      .get(candidateId, effectType, dedupKey, payloadJson, nowMs, nowMs) as EffectOutboxRow
    return { effectId: row.effect_id, coalesced: row.effect_id !== candidateId, row }
  })
}

export function commitWithOutbox<T = void>(db: Database, input: CommitWithOutboxInput<T>): CommitWithOutboxResult<T> {
  const commandKind = requireNonEmpty(input.commandKind, "commandKind")
  const commandId = input.commandId ? requireNonEmpty(input.commandId, "commandId") : `cmd_${randomUUID()}`
  const idempotencyKey =
    input.idempotencyKey === undefined || input.idempotencyKey === null
      ? null
      : requireNonEmpty(input.idempotencyKey, "idempotencyKey")
  const nowMs = input.nowMs ?? Date.now()

  return runImmediateTransaction(db, () => {
    if (idempotencyKey !== null) {
      const existing = db
        .query("SELECT * FROM command_receipt WHERE idempotency_key = ?")
        .get(idempotencyKey) as CommandReceiptRow | null
      if (existing) {
        return { commandId: existing.command_id, deduplicated: true, receipt: existing, projection: undefined, effects: [] }
      }
    }
    const projection = input.project ? input.project(db) : undefined
    const receipt = db
      .query(
        `INSERT INTO command_receipt (command_id, command_kind, idempotency_key, status, applied_at)
         VALUES (?, ?, ?, 'applied', ?) RETURNING *`,
      )
      .get(commandId, commandKind, idempotencyKey, nowMs) as CommandReceiptRow
    const effects = (input.effects ?? []).map((eff) => enqueueEffect(db, { ...eff, nowMs: eff.nowMs ?? nowMs }))
    return { commandId: receipt.command_id, deduplicated: false, receipt, projection, effects }
  })
}

export function commitWithOutboxLocked<T = void>(
  sqlitePath: string, input: CommitWithOutboxInput<T>, lockOptions?: WriterLockOptions,
): CommitWithOutboxResult<T> {
  return withLockedDb(sqlitePath, (db) => commitWithOutbox(db, input), lockOptions)
}

function returnLeasedRowToPending(
  db: Database, row: EffectOutboxRow, nextAttemptCount: number, nowMs: number,
): EffectOutboxRow {
  const existingPending = db
    .query("SELECT * FROM effect_outbox WHERE effect_type = ? AND dedup_key = ? AND status = 'pending' LIMIT 1")
    .get(row.effect_type, row.dedup_key) as EffectOutboxRow | null
  if (existingPending) {
    // Newer pending work arrived mid-lease; preserve retry budget without colliding on idx_outbox_pending_dedup.
    const carried = Math.max(existingPending.attempt_count, nextAttemptCount)
    db.query("DELETE FROM effect_outbox WHERE effect_id = ?").run(row.effect_id)
    return db
      .query("UPDATE effect_outbox SET attempt_count = ?, updated_at = ? WHERE effect_id = ? RETURNING *")
      .get(carried, nowMs, existingPending.effect_id) as EffectOutboxRow
  }
  return db
    .query(
      `UPDATE effect_outbox
       SET status = 'pending', attempt_count = ?, lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
       WHERE effect_id = ? RETURNING *`,
    )
    .get(nextAttemptCount, nowMs, row.effect_id) as EffectOutboxRow
}

function markRowDeadLetter(db: Database, effectId: string, attemptCount: number, nowMs: number): EffectOutboxRow {
  return db
    .query(
      `UPDATE effect_outbox
       SET status = 'dead_letter', attempt_count = ?, lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
       WHERE effect_id = ? RETURNING *`,
    )
    .get(attemptCount, nowMs, effectId) as EffectOutboxRow
}

export function reclaimExpiredLeases(
  db: Database,
  options?: { readonly nowMs?: number; readonly maxAttempts?: number },
): number {
  const nowMs = options?.nowMs ?? Date.now()
  const maxAttempts = Math.max(1, options?.maxAttempts ?? DEFAULT_OUTBOX_MAX_ATTEMPTS)
  return runImmediateTransaction(db, () => {
    const expired = db
      .query(
        `SELECT * FROM effect_outbox
         WHERE status = 'leased' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?
         ORDER BY created_at ASC, effect_id ASC`,
      )
      .all(nowMs) as EffectOutboxRow[]
    for (const row of expired) {
      const nextAttempts = row.attempt_count + 1
      if (nextAttempts >= maxAttempts) {
        markRowDeadLetter(db, row.effect_id, nextAttempts, nowMs)
      } else {
        returnLeasedRowToPending(db, row, nextAttempts, nowMs)
      }
    }
    return expired.length
  })
}

export function leaseNextEffect(db: Database, options: LeaseNextEffectOptions): EffectOutboxRow | null {
  const leaseOwner = requireNonEmpty(options.leaseOwner, "leaseOwner")
  const leaseDurationMs = Math.max(1, options.leaseDurationMs ?? DEFAULT_OUTBOX_LEASE_MS)
  const nowMs = options.nowMs ?? Date.now()

  return runImmediateTransaction(db, () => {
    reclaimExpiredLeases(db, { nowMs, maxAttempts: options.maxAttempts })
    const types = options.effectTypes ?? []
    const filterSql = types.length > 0 ? `AND effect_type IN (${types.map(() => "?").join(", ")})` : ""
    const candidate = db
      .query(
        `SELECT * FROM effect_outbox WHERE status = 'pending' ${filterSql} ORDER BY created_at ASC, effect_id ASC LIMIT 1`,
      )
      .get(...types) as EffectOutboxRow | null
    if (!candidate) return null
    return db
      .query(
        `UPDATE effect_outbox
         SET status = 'leased', lease_owner = ?, lease_expires_at = ?, updated_at = ?
         WHERE effect_id = ? AND status = 'pending' RETURNING *`,
      )
      .get(leaseOwner, nowMs + leaseDurationMs, nowMs, candidate.effect_id) as EffectOutboxRow | null
  })
}

export function completeEffect(
  db: Database, effectId: string, options?: CompleteEffectOptions,
): EffectOutboxRow | null {
  const id = requireNonEmpty(effectId, "effectId")
  const nowMs = options?.nowMs ?? Date.now()
  const owner = options?.leaseOwner ?? null
  return runImmediateTransaction(db, () =>
    db
      .query(
        `UPDATE effect_outbox
         SET status = 'completed', lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
         WHERE effect_id = ? AND status = 'leased' AND (? IS NULL OR lease_owner = ?) RETURNING *`,
      )
      .get(nowMs, id, owner, owner) as EffectOutboxRow | null,
  )
}

export function failEffect(db: Database, effectId: string, options?: FailEffectOptions): FailEffectResult {
  const id = requireNonEmpty(effectId, "effectId")
  const maxAttempts = Math.max(1, options?.maxAttempts ?? DEFAULT_OUTBOX_MAX_ATTEMPTS)
  const nowMs = options?.nowMs ?? Date.now()
  const owner = options?.leaseOwner ?? null

  return runImmediateTransaction(db, () => {
    const existing = db
      .query("SELECT * FROM effect_outbox WHERE effect_id = ? AND status = 'leased' AND (? IS NULL OR lease_owner = ?)")
      .get(id, owner, owner) as EffectOutboxRow | null
    if (!existing) return { row: null, deadLettered: false, attemptCount: 0, error: options?.error }

    const nextAttempts = existing.attempt_count + 1
    if (nextAttempts >= maxAttempts) {
      const deadRow = markRowDeadLetter(db, existing.effect_id, nextAttempts, nowMs)
      return { row: deadRow, deadLettered: true, attemptCount: nextAttempts, error: options?.error }
    }
    const pendingRow = returnLeasedRowToPending(db, existing, nextAttempts, nowMs)
    return { row: pendingRow, deadLettered: false, attemptCount: nextAttempts, error: options?.error }
  })
}

export function listDeadLetterEffects(
  dbOrPath: Database | string, options?: ListDeadLetterOptions,
): readonly EffectOutboxRow[] {
  const limit = Math.max(1, options?.limit ?? 100)
  const effectType = options?.effectType ?? null
  const queryRows = (db: Database): readonly EffectOutboxRow[] => {
    const hasTable = db
      .query("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'effect_outbox'")
      .get()
    if (!hasTable) return []
    return db
      .query(
        `SELECT * FROM effect_outbox
         WHERE status = 'dead_letter' AND (? IS NULL OR effect_type = ?)
         ORDER BY updated_at DESC, created_at DESC LIMIT ?`,
      )
      .all(effectType, effectType, limit) as EffectOutboxRow[]
  }
  if (typeof dbOrPath !== "string") return queryRows(dbOrPath)
  if (!existsSync(dbOrPath)) return []
  const ro = openReadOnlyIndexDatabase(dbOrPath)
  try { return queryRows(ro) } finally { ro.close() }
}

export async function runEffectWorkerOnce(
  sqlitePath: string,
  handler: (effect: EffectOutboxRow) => Promise<void> | void,
  options: RunEffectWorkerOptions,
): Promise<RunEffectWorkerResult> {
  const nowFn = options.nowMs ?? Date.now
  const leased = await withLockedDbAsync(
    sqlitePath,
    (db) =>
      leaseNextEffect(db, {
        leaseOwner: options.leaseOwner,
        leaseDurationMs: options.leaseDurationMs,
        maxAttempts: options.maxAttempts,
        nowMs: nowFn(),
        effectTypes: options.effectTypes,
      }),
    options.lockOptions,
  )
  if (!leased) return { processed: false }

  try {
    await handler(leased)
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err)
    const failed = await withLockedDbAsync(
      sqlitePath,
      (db) =>
        failEffect(db, leased.effect_id, {
          leaseOwner: options.leaseOwner,
          maxAttempts: options.maxAttempts,
          nowMs: nowFn(),
          error: errorMessage,
        }),
      options.lockOptions,
    )
    if (!failed.row) {
      return { processed: true, effectId: leased.effect_id, outcome: "lease_lost", error: errorMessage }
    }
    return {
      processed: true,
      effectId: leased.effect_id,
      outcome: failed.deadLettered ? "dead_letter" : "retried",
      error: errorMessage,
    }
  }

  const completed = await withLockedDbAsync(
    sqlitePath,
    (db) => completeEffect(db, leased.effect_id, { leaseOwner: options.leaseOwner, nowMs: nowFn() }),
    options.lockOptions,
  )
  if (!completed) {
    return { processed: true, effectId: leased.effect_id, outcome: "lease_lost" }
  }
  return { processed: true, effectId: leased.effect_id, outcome: "completed" }
}
