import { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { SchemaDriftError, ValidationError } from "../../core/index.ts"

export type ImmutableSqliteErrorKind = "wal_race_corrupt" | "possible_uncheckpointed_schema" | "permanent"

export interface ExternalSqliteOpenResult {
  readonly db: Database
  readonly mode: "direct-ro" | "immutable-ro"
  readonly hadShm: boolean
}

function isCantOpenError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const code = ((error as Error & { code?: string }).code ?? "").toUpperCase()
  const msg = error.message.toLowerCase()
  return code === "SQLITE_CANTOPEN" || msg.includes("unable to open database") || msg.includes("cantopen")
}

export function classifyImmutableSqliteError(error: unknown): ImmutableSqliteErrorKind {
  if (!(error instanceof Error)) return "permanent"
  if (
    error instanceof SchemaDriftError ||
    error.name === "SchemaDriftError" ||
    error.name === "SessionPartSchemaDriftError"
  ) {
    return "permanent"
  }
  const code = ((error as Error & { code?: string }).code ?? "").toUpperCase()
  const msg = error.message.toLowerCase()

  if (
    msg.includes("no such column") ||
    msg.includes("syntax error") ||
    msg.includes("ambiguous column") ||
    msg.includes('near "')
  ) {
    return "permanent"
  }

  if (msg.includes("no such table")) {
    return "possible_uncheckpointed_schema"
  }

  if (
    code === "SQLITE_CORRUPT" ||
    code === "SQLITE_IOERR" ||
    code === "SQLITE_NOTADB" ||
    msg.includes("malformed") ||
    msg.includes("corrupt") ||
    msg.includes("disk i/o error") ||
    msg.includes("not a database")
  ) {
    return "wal_race_corrupt"
  }

  return "permanent"
}

function openImmutableReadOnly(resolvedPath: string): Database {
  const immutableUri = `${pathToFileURL(resolvedPath).href}?mode=ro&immutable=1`
  const db = new Database(immutableUri, { readonly: true })
  try {
    db.exec("PRAGMA cache_size = -2000")
    return db
  } catch (err) {
    db.close(false)
    throw err
  }
}

function openDirectReadOnly(resolvedPath: string): Database {
  const db = new Database(resolvedPath, { readonly: true })
  try {
    db.exec("PRAGMA busy_timeout = 200; PRAGMA cache_size = -2000")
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
  let primaryDb: Database | null = opened.db
  try {
    return fn(primaryDb, { mode: opened.mode, retried: false })
  } catch (error) {
    const kind = classifyImmutableSqliteError(error)
    // Retry via direct-ro ONLY when a live WAL writer already materialized -shm so we never create a sidecar
    if (
      opened.mode === "immutable-ro" &&
      (kind === "wal_race_corrupt" || kind === "possible_uncheckpointed_schema") &&
      existsSync(`${resolvedPath}-shm`)
    ) {
      closeExternalSqliteReadOnly(primaryDb)
      primaryDb = null
      let retryDb: Database
      try {
        retryDb = openDirectReadOnly(resolvedPath)
      } catch (retryError) {
        if (isCantOpenError(retryError)) {
          throw error
        }
        throw retryError
      }
      try {
        return fn(retryDb, { mode: "direct-ro", retried: true })
      } finally {
        closeExternalSqliteReadOnly(retryDb)
      }
    }
    throw error
  } finally {
    closeExternalSqliteReadOnly(primaryDb)
  }
}
