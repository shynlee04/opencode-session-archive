import { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { ValidationError } from "../../core/index.ts"

export interface ExternalSqliteOpenResult {
  readonly db: Database
  readonly mode: "direct-ro" | "immutable-ro"
  readonly hadShm: boolean
}

function isCantOpenError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const code = (error as Error & { code?: string }).code ?? ""
  const msg = error.message.toLowerCase()
  return code === "SQLITE_CANTOPEN" || msg.includes("unable to open database") || msg.includes("cantopen")
}

function isTransientImmutableError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const code = (error as Error & { code?: string }).code ?? ""
  const msg = error.message.toLowerCase()
  return (
    code === "SQLITE_CORRUPT" ||
    code === "SQLITE_ERROR" ||
    code === "SQLITE_IOERR" ||
    msg.includes("malformed") ||
    msg.includes("corrupt") ||
    msg.includes("no such table")
  )
}

function openImmutableReadOnly(resolvedPath: string): Database {
  const immutableUri = `${pathToFileURL(resolvedPath).href}?mode=ro&immutable=1`
  return new Database(immutableUri, { readonly: true })
}

function openDirectReadOnly(resolvedPath: string): Database {
  const db = new Database(resolvedPath, { readonly: true })
  try {
    db.exec("PRAGMA busy_timeout = 200")
    return db
  } catch (err) {
    db.close(false)
    throw err
  }
}

export function openExternalSqliteReadOnly(dbPath: string): ExternalSqliteOpenResult {
  if (typeof dbPath !== "string" || dbPath.trim().length === 0) {
    throw new ValidationError("dbPath must be a non-empty string", "dbPath")
  }
  const resolvedPath = path.resolve(dbPath.trim())
  const hadShm = existsSync(`${resolvedPath}-shm`)

  if (hadShm) {
    try {
      return { db: openDirectReadOnly(resolvedPath), mode: "direct-ro", hadShm }
    } catch (error) {
      if (isCantOpenError(error)) {
        return { db: openImmutableReadOnly(resolvedPath), mode: "immutable-ro", hadShm }
      }
      throw error
    }
  }

  return { db: openImmutableReadOnly(resolvedPath), mode: "immutable-ro", hadShm }
}

export function closeExternalSqliteReadOnly(db: Database | null | undefined): void {
  if (db) {
    db.close(false)
  }
}

export function queryExternalSqliteReadOnly<T>(
  dbPath: string,
  fn: (db: Database, meta: { readonly mode: "direct-ro" | "immutable-ro"; readonly retried: boolean }) => T,
): T {
  const resolvedPath = path.resolve(dbPath.trim())
  const opened = openExternalSqliteReadOnly(resolvedPath)
  try {
    return fn(opened.db, { mode: opened.mode, retried: false })
  } catch (error) {
    if (opened.mode === "immutable-ro" && isTransientImmutableError(error)) {
      closeExternalSqliteReadOnly(opened.db)
      const retryDb = openDirectReadOnly(resolvedPath)
      try {
        return fn(retryDb, { mode: "direct-ro", retried: true })
      } finally {
        closeExternalSqliteReadOnly(retryDb)
      }
    }
    throw error
  } finally {
    closeExternalSqliteReadOnly(opened.db)
  }
}
