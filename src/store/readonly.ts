import { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import { pathToFileURL } from "node:url"
import { queryFts5, type FtsSearchHit, type SearchFts5Options } from "./lib/fts.ts"
import {
  listTableRowCountsFromDb,
  queryGraphInspectFromDb,
  queryHubSnapshotFromDb,
  queryImpactDataFromDb,
  queryOrientDataFromDb,
  type GraphInspectOptions,
  type GraphInspectResult,
  type HubQueryOptions,
  type HubSnapshot,
  type ImpactDataResult,
  type ImpactQueryOptions,
  type OrientDataResult,
  type OrientQueryOptions,
  type TableRowCountsResult,
} from "./lib/queries.ts"
import { resolveControlPlaneDbPath } from "./lib/wal.ts"

export type ReadOnlyControlPlaneSource = Database | string | null | undefined

export type {
  FtsEntityKind,
  FtsKindFilter,
  FtsSearchHit,
  SearchFts5Options,
} from "./lib/fts.ts"

export type {
  GraphInspectEdge,
  GraphInspectNode,
  GraphInspectOptions,
  GraphInspectResult,
  HubQueryOptions,
  HubSnapshot,
  ImpactCoChangeNeighbor,
  ImpactDataResult,
  ImpactQueryOptions,
  OrientDataResult,
  OrientQueryOptions,
  TableRowCountsResult,
} from "./lib/queries.ts"

function openImmutableReadOnly(resolvedPath: string): Database {
  const immutableUri = `${pathToFileURL(resolvedPath).href}?mode=ro&immutable=1`
  return new Database(immutableUri, { readonly: true })
}

function isCantOpenError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const code = (error as Error & { code?: string }).code ?? ""
  return code === "SQLITE_CANTOPEN" || error.message.toLowerCase().includes("unable to open database")
}

function isTransientImmutableError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const code = (error as Error & { code?: string }).code ?? ""
  return (
    code === "SQLITE_CORRUPT" ||
    code === "SQLITE_ERROR" ||
    error.message.toLowerCase().includes("malformed")
  )
}

export function openReadOnlyControlPlane(dbPath?: string): Database | null {
  const resolved = resolveControlPlaneDbPath(dbPath)
  if (!existsSync(resolved)) {
    return null
  }
  if (existsSync(`${resolved}-shm`)) {
    try {
      const db = new Database(resolved, { readonly: true })
      db.exec("PRAGMA busy_timeout = 5000")
      return db
    } catch (error) {
      if (isCantOpenError(error)) {
        return openImmutableReadOnly(resolved)
      }
      throw error
    }
  }
  return openImmutableReadOnly(resolved)
}

export function closeReadOnlyControlPlane(db: Database | null | undefined): void {
  if (db) {
    db.close(false)
  }
}

function withReadOnlyDb<T>(source: ReadOnlyControlPlaneSource, fn: (db: Database | null) => T): T {
  if (source === null) {
    return fn(null)
  }
  if (source === undefined || typeof source === "string") {
    const resolved = resolveControlPlaneDbPath(source)
    const db = openReadOnlyControlPlane(resolved)
    try {
      return fn(db)
    } catch (error) {
      if (db && isTransientImmutableError(error) && existsSync(`${resolved}-shm`)) {
        closeReadOnlyControlPlane(db)
        const retryDb = new Database(resolved, { readonly: true })
        try {
          retryDb.exec("PRAGMA busy_timeout = 5000")
          return fn(retryDb)
        } finally {
          closeReadOnlyControlPlane(retryDb)
        }
      }
      throw error
    } finally {
      closeReadOnlyControlPlane(db)
    }
  }
  return fn(source)
}

export function listTableRowCounts(source?: ReadOnlyControlPlaneSource): TableRowCountsResult {
  return withReadOnlyDb(source, (db) => listTableRowCountsFromDb(db))
}

export function searchFts5(
  source: ReadOnlyControlPlaneSource,
  options: SearchFts5Options,
): FtsSearchHit[] {
  return withReadOnlyDb(source, (db) => (db ? queryFts5(db, options) : []))
}

export function queryHubSnapshot(
  source: ReadOnlyControlPlaneSource,
  options: HubQueryOptions = {},
): HubSnapshot {
  return withReadOnlyDb(source, (db) => queryHubSnapshotFromDb(db, options))
}

export function queryGraphInspect(
  source: ReadOnlyControlPlaneSource,
  options: GraphInspectOptions = {},
): GraphInspectResult {
  return withReadOnlyDb(source, (db) => queryGraphInspectFromDb(db, options))
}

export function queryOrientData(
  source: ReadOnlyControlPlaneSource,
  options: OrientQueryOptions = {},
): OrientDataResult {
  return withReadOnlyDb(source, (db) => queryOrientDataFromDb(db, options))
}

export function queryImpactData(
  source: ReadOnlyControlPlaneSource,
  options: ImpactQueryOptions,
): ImpactDataResult {
  return withReadOnlyDb(source, (db) => queryImpactDataFromDb(db, options))
}
