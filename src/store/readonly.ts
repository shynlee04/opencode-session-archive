import { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import { pathToFileURL } from "node:url"
import type { RecentHumanSessionSummary } from "../core/index.ts"
import { queryFts5, lookupFtsDrawersByEntity, type FtsDrawerRow, type FtsSearchHit, type SearchFts5Options } from "./lib/fts.ts"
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
import {
  PALACE_HALLS,
  explainVectorPalaceQueries,
  fetchPendingMemoryChunks,
  joinVectorHitsWithControlPlane,
  openReadOnlyVectorPalace,
  resolveVectorDbPath,
  searchVectorPalaceExact,
  searchVectorPalaceWithDrawers,
  type FetchPendingChunksOptions,
  type HydratedVectorHit,
  type PendingMemoryChunk,
  type VectorScoreHit,
  type VectorSearchScope,
} from "./lib/vectors.ts"
import { resolveControlPlaneDbPath } from "./lib/wal.ts"

export {
  evaluateEcosystemStaleness,
  evaluateProjectRunsStaleness,
  type EcosystemStalenessResult,
  type EvaluateEcosystemStalenessInput,
  type EvaluateProjectRunsStalenessInput,
  type ProjectRunStaleness,
} from "./lib/staleness.ts"

export {
  explainHotLoopQueries,
  getHandoffBundleById,
  getTaskDispatchById,
  getTurnAnchorById,
  getWorkflowLoopById,
  getWorkstreamById,
  getWorkstreamBySlug,
  queryEcosystemEdgesByDirection,
  queryHandoffBundlesIndexed,
  queryTaskDispatchesIndexed,
  queryTurnAnchorsIndexed,
  queryWorkflowLoopSuccessors,
  queryWorkflowLoopTree,
  queryWorkstreamsByProject,
} from "./lib/queries-loops.ts"

export {
  queryBlobParseCacheBatch,
  queryCochangeNeighborsForPaths,
  queryModuleHierarchy,
  queryWorktreeFileEntries,
  type BlobParseCacheRecord,
  type ModuleNodeE4Record,
  type WorktreeFileEntryRecord,
} from "./lib/queries-atlas.ts"

import {
  queryRecentHumanSessionsFromDb,
  querySessionTrajectoryFromDb,
  type ActiveSessionTrajectoryState,
  type MissingProjectTrajectoryState,
  type RecentHumanSessionsQueryOptions,
  type SessionTrajectoryQueryOptions,
  type SessionTrajectoryQueryResult,
} from "./lib/queries-trajectory.ts"
export {
  queryRecentHumanSessionsFromDb,
  querySessionTrajectoryFromDb,
  type ActiveSessionTrajectoryState,
  type MissingProjectTrajectoryState,
  type RecentHumanSessionsQueryOptions,
  type SessionTrajectoryQueryOptions,
  type SessionTrajectoryQueryResult,
} from "./lib/queries-trajectory.ts"

import {
  lookupGraphNodesLiteFromDb,
  type GraphNodeLookupTarget,
  type HydratedGraphNode,
} from "./lib/queries-artifacts.ts"
export {
  lookupGraphNodesLiteFromDb,
  queryClassificationTags,
  queryEcosystemEdges,
  queryHandoffBundles,
  queryLivingArtifacts,
  queryTaskDispatches,
  queryTurnAnchors,
  queryWorkflowLoops,
  queryWorkstreams,
  type EcosystemEdgeRecord,
  type GraphNodeLookupTarget,
  type HandoffBundleRecord,
  type HydratedGraphNode,
  type TaskDispatchRecord,
  type TurnAnchorRecord,
  type WorkflowLoopRecord,
  type WorkstreamRecord,
} from "./lib/queries-artifacts.ts"

export {
  PALACE_HALLS,
  explainVectorPalaceQueries,
  fetchPendingMemoryChunks,
  joinVectorHitsWithControlPlane,
  lookupFtsDrawersByEntity,
  openReadOnlyVectorPalace,
  resolveVectorDbPath,
  searchVectorPalaceExact,
  searchVectorPalaceWithDrawers,
  type FetchPendingChunksOptions,
  type FtsDrawerRow,
  type HydratedVectorHit,
  type PendingMemoryChunk,
  type VectorScoreHit,
  type VectorSearchScope,
}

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
    let db: Database | null = null
    try {
      db = new Database(resolved, { readonly: true })
      db.exec("PRAGMA busy_timeout = 5000")
      return db
    } catch (error) {
      closeReadOnlyControlPlane(db)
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
    let db = openReadOnlyControlPlane(resolved)
    try {
      return fn(db)
    } catch (error) {
      if (db && isTransientImmutableError(error) && existsSync(`${resolved}-shm`)) {
        closeReadOnlyControlPlane(db)
        db = null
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

export function listTableRowCounts(source?: ReadOnlyControlPlaneSource, projectId?: string): TableRowCountsResult {
  return withReadOnlyDb(source, (db) => listTableRowCountsFromDb(db, projectId))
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

export function lookupGraphNodesLite(
  source: ReadOnlyControlPlaneSource,
  targets: ReadonlyArray<string | GraphNodeLookupTarget>,
): Map<string, HydratedGraphNode> {
  return withReadOnlyDb(source, (db) => lookupGraphNodesLiteFromDb(db, targets))
}

export function querySessionTrajectory(
  source: ReadOnlyControlPlaneSource,
  options: SessionTrajectoryQueryOptions = {},
): SessionTrajectoryQueryResult {
  return withReadOnlyDb(source, (db) => querySessionTrajectoryFromDb(db, options))
}

export function queryRecentHumanSessions(
  source: ReadOnlyControlPlaneSource,
  options: RecentHumanSessionsQueryOptions = {},
): RecentHumanSessionSummary[] {
  return withReadOnlyDb(source, (db) => queryRecentHumanSessionsFromDb(db, options))
}
