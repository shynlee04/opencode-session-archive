import { Database } from "bun:sqlite"
import { chmodSync, existsSync, mkdirSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { SchemaDriftError, StoreLockError, ValidationError } from "../../core/index.ts"
import { initializeControlPlaneSchema, verifyControlPlaneSchema } from "./ddl.ts"

export interface OpenControlPlaneStoreOptions {
  readonly dbPath?: string
  readonly homeDir?: string
  readonly busyTimeoutMs?: number
}

export interface WalCheckpointResult {
  readonly busy: number
  readonly log: number
  readonly checkpointed: number
}

const activeTransactionDepth = new WeakMap<Database, number>()
let savepointCounter = 0

export function resolveHivemindHome(homeDirOverride?: string): string {
  const raw = homeDirOverride?.trim() || process.env.HIVEMIND_HOME?.trim()
  if (raw) {
    return path.resolve(raw)
  }
  return path.join(os.homedir(), ".hivemind")
}

export function resolveControlPlaneDbPath(dbPathOrHome?: string): string {
  const trimmed = dbPathOrHome?.trim()
  if (!trimmed) {
    return path.join(resolveHivemindHome(), "control-plane.sqlite")
  }
  if (trimmed === ":memory:" || trimmed.startsWith("file:")) {
    return trimmed
  }
  return path.resolve(trimmed)
}

export function ensurePrivateParentDir(dbPath: string): void {
  if (dbPath === ":memory:" || dbPath.startsWith("file:")) return
  const parentDir = path.dirname(dbPath)
  const existed = existsSync(parentDir)
  if (!existed) {
    mkdirSync(parentDir, { recursive: true, mode: 0o700 })
  }
  const resolvedHome = resolveHivemindHome()
  if (!existed || parentDir === resolvedHome || path.basename(parentDir) === ".hivemind") {
    chmodSync(parentDir, 0o700)
  }
}

export function isSqliteLockError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const anyErr = error as Error & { code?: string }
  const code = typeof anyErr.code === "string" ? anyErr.code : ""
  const msg = error.message.toLowerCase()
  return (
    code === "SQLITE_BUSY" ||
    code === "SQLITE_LOCKED" ||
    msg.includes("sqlite_busy") ||
    msg.includes("sqlite_locked") ||
    msg.includes("database is locked") ||
    msg.includes("database table is locked")
  )
}

function configureWriterPragmas(db: Database, busyTimeoutMs: number, dbPath: string): void {
  try {
    db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.trunc(busyTimeoutMs))}`)
    // auto_vacuum must be set before page 1 is initialized (before WAL / tables on fresh DBs),
    // and existing auto_vacuum != 2 DBs require VACUUM outside a transaction to convert.
    db.exec("PRAGMA auto_vacuum = INCREMENTAL")
    const initialAv = db.query("PRAGMA auto_vacuum").get() as { auto_vacuum?: number } | null
    if (initialAv?.auto_vacuum !== 2) {
      db.exec("VACUUM")
    }
    db.exec("PRAGMA journal_mode = WAL")
    db.exec("PRAGMA synchronous = NORMAL")
    db.exec("PRAGMA foreign_keys = ON")
  } catch (error) {
    if (isSqliteLockError(error)) {
      throw new StoreLockError(`Failed to acquire SQLite WAL lock on ${dbPath}: ${(error as Error).message}`, dbPath)
    }
    throw error
  }

  const avRow = db.query("PRAGMA auto_vacuum").get() as { auto_vacuum?: number } | null
  const journalRow = db.query("PRAGMA journal_mode").get() as { journal_mode?: string } | null
  const fkRow = db.query("PRAGMA foreign_keys").get() as { foreign_keys?: number } | null
  if (avRow?.auto_vacuum !== 2) {
    throw new SchemaDriftError(
      `Expected auto_vacuum = INCREMENTAL (2) for ${dbPath}, got ${String(avRow?.auto_vacuum)}`,
    )
  }
  if (dbPath !== ":memory:" && journalRow?.journal_mode?.toLowerCase() !== "wal") {
    throw new SchemaDriftError(
      `Expected WAL journal_mode for ${dbPath}, got "${String(journalRow?.journal_mode)}"`,
    )
  }
  if (fkRow?.foreign_keys !== 1) {
    throw new SchemaDriftError(`Expected foreign_keys = ON (1), got ${String(fkRow?.foreign_keys)}`)
  }
}

export function runImmediate<T>(db: Database, fn: (conn: Database) => T): T {
  const depth = activeTransactionDepth.get(db) ?? 0
  const isOuter = depth === 0
  const savepointName = isOuter ? "" : `hivemind_sp_${++savepointCounter}`

  try {
    if (isOuter) {
      db.exec("BEGIN IMMEDIATE")
    } else {
      db.exec(`SAVEPOINT ${savepointName}`)
    }
  } catch (error) {
    if (isSqliteLockError(error)) {
      throw new StoreLockError(
        `SQLite lock contention during ${isOuter ? "BEGIN IMMEDIATE" : savepointName}: ${(error as Error).message}`,
        db.filename || undefined,
      )
    }
    throw error
  }

  activeTransactionDepth.set(db, depth + 1)
  try {
    const result = fn(db)
    if (
      result !== null &&
      typeof result === "object" &&
      "then" in result &&
      typeof (result as { then?: unknown }).then === "function"
    ) {
      throw new ValidationError("runImmediate callback must be synchronous", "fn")
    }
    if (isOuter) {
      db.exec("COMMIT")
    } else {
      db.exec(`RELEASE SAVEPOINT ${savepointName}`)
    }
    return result
  } catch (error) {
    try {
      if (isOuter) {
        db.exec("ROLLBACK")
      } else {
        db.exec(`ROLLBACK TO SAVEPOINT ${savepointName}`)
        db.exec(`RELEASE SAVEPOINT ${savepointName}`)
      }
    } catch {
      // intentional: preserve original failure when SQLite already rolled back the aborted transaction
    }
    if (isSqliteLockError(error)) {
      throw new StoreLockError(
        `SQLite lock contention inside transaction: ${(error as Error).message}`,
        db.filename || undefined,
      )
    }
    throw error
  } finally {
    if (depth === 0) {
      activeTransactionDepth.delete(db)
    } else {
      activeTransactionDepth.set(db, depth)
    }
  }
}

export function openControlPlaneStore(
  dbPathOrOpts?: string | OpenControlPlaneStoreOptions,
): Database {
  const opts: OpenControlPlaneStoreOptions =
    typeof dbPathOrOpts === "string" || dbPathOrOpts === undefined
      ? { dbPath: dbPathOrOpts }
      : dbPathOrOpts

  const resolvedPath = opts.dbPath
    ? resolveControlPlaneDbPath(opts.dbPath)
    : path.join(resolveHivemindHome(opts.homeDir), "control-plane.sqlite")
  const busyTimeoutMs = opts.busyTimeoutMs ?? 5000

  ensurePrivateParentDir(resolvedPath)

  const db = new Database(resolvedPath, { create: true, readwrite: true })
  try {
    configureWriterPragmas(db, busyTimeoutMs, resolvedPath)
    runImmediate(db, () => {
      initializeControlPlaneSchema(db)
      verifyControlPlaneSchema(db)
    })
    return db
  } catch (error) {
    try {
      db.close(false)
    } catch {
      // intentional: close partially initialized handle before surfacing initialization failure
    }
    throw error
  }
}

export function checkpointAndClose(db: Database): WalCheckpointResult {
  let checkpoint: WalCheckpointResult = { busy: 0, log: 0, checkpointed: 0 }
  try {
    const stmt = db.query("PRAGMA wal_checkpoint(TRUNCATE)")
    try {
      const row = stmt.get() as {
        busy?: number
        log?: number
        checkpointed?: number
      } | null
      if (row) {
        checkpoint = {
          busy: Number(row.busy ?? 0),
          log: Number(row.log ?? 0),
          checkpointed: Number(row.checkpointed ?? 0),
        }
      }
    } finally {
      stmt.finalize()
    }
  } finally {
    db.close(false)
  }
  return checkpoint
}
