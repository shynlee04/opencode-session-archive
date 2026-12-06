import { Database } from "bun:sqlite"
import { existsSync, renameSync, rmSync } from "node:fs"
import path from "node:path"
import {
  StoreLockError,
  type LearnedPatternCategory,
  type RetrospectiveNoteKind,
  type RetrospectiveNoteScope,
  type RetrospectiveNoteStatus,
} from "../core/index.ts"
import {
  openVectorPalaceStore,
  resolveVectorDbPath,
} from "./lib/vectors.ts"
import {
  upsertProject,
  type ProjectE4Input,
} from "./lib/rebuild-atlas.ts"
import {
  upsertLearnedPattern,
  upsertRetrospectiveNote,
} from "./lib/rebuild.ts"
import {
  checkpointAndClose,
  isSqliteLockError,
  openControlPlaneStore as openWalControlPlaneStore,
  resolveControlPlaneDbPath,
  resolveHivemindHome,
  runImmediate,
  type OpenControlPlaneStoreOptions,
} from "./lib/wal.ts"

export {
  CANONICAL_RELATIONAL_TABLES,
  CANONICAL_SCHEMA_OBJECTS,
  CONTROL_PLANE_DDL_SQL,
  EXPECTED_TABLE_COLUMNS,
  initializeControlPlaneSchema,
  verifyControlPlaneSchema,
  type CanonicalSchemaObject,
} from "./lib/ddl.ts"

export {
  CANONICAL_VECTOR_OBJECTS,
  EXPECTED_VECTOR_COLUMNS,
  PALACE_HALLS,
  VECTOR_PALACE_DDL_SQL,
  dequantizeInt8Vector,
  enqueueMemoryChunks,
  explainVectorPalaceQueries,
  fetchPendingMemoryChunks,
  initializeVectorPalaceSchema,
  joinVectorHitsWithControlPlane,
  markMemoryChunksEmbedded,
  openReadOnlyVectorPalace,
  openVectorPalaceStore,
  quantizeNormalizedVectorInt8,
  requeueMismatchedEmbedModel,
  resolveVectorDbPath,
  searchVectorPalaceExact,
  searchVectorPalaceWithDrawers,
  upsertMemoryChunk,
  verifyVectorPalaceSchema,
  type EnqueueMemoryChunksResult,
  type FetchPendingChunksOptions,
  type HydratedVectorHit,
  type MarkMemoryChunkEmbeddedInput,
  type MarkMemoryChunksEmbeddedResult,
  type MemoryChunkEnqueueInput,
  type MemoryChunkRecord,
  type OpenVectorStoreOptions,
  type PendingMemoryChunk,
  type RequeueMismatchedEmbedModelResult,
  type VectorScoreHit,
  type VectorSearchScope,
} from "./lib/vectors.ts"

export {
  checkpointAndClose,
  ensurePrivateParentDir,
  isSqliteLockError,
  resolveControlPlaneDbPath,
  resolveHivemindHome,
  runImmediate,
  type OpenControlPlaneStoreOptions,
  type WalCheckpointResult,
} from "./lib/wal.ts"

export {
  runStoreMaintenance,
  type StoreCheckpointMode,
  type StoreMaintenanceOptions,
  type StoreMaintenanceResult,
} from "./lib/wal-maintenance.ts"

export {
  buildSafeFts5MatchQuery,
  deleteFtsEntry,
  lookupFtsDrawersByEntity,
  queryFts5,
  upsertFtsEntriesBatch,
  upsertFtsEntry,
  type FtsDrawerRow,
  type FtsEntityKind,
  type FtsKindFilter,
  type FtsSearchHit,
  type SearchFts5Options,
} from "./lib/fts.ts"

export {
  DEFAULT_ATTACHMENT_MAX_AGE_MS,
  MAX_ATTACHMENT_BYTES,
  pruneStaleAttachments,
  resolveProjectAttachmentsDir,
  resolveProjectViewDirName,
  storeContentAddressedAttachment,
  writeHandoffManifestView,
  writeMarkdownViews,
  writeWarmupView,
  type MarkdownViewsSnapshot,
  type PruneAttachmentsOptions,
  type PruneAttachmentsResult,
  type StoreAttachmentInput,
  type StoredAttachmentResult,
  type WarmupViewInput,
  type WriteHandoffManifestResult,
  type WriteMarkdownViewsOptions,
  type WriteMarkdownViewsResult,
  type WriteWarmupViewResult,
} from "./lib/views.ts"

export {
  evaluateEcosystemStaleness,
  evaluateProjectRunsStaleness,
  propagateEcosystemStaleness,
  type EcosystemStalenessResult,
  type EvaluateEcosystemStalenessInput,
  type EvaluateProjectRunsStalenessInput,
  type ProjectRunStaleness,
  type PropagateEcosystemStalenessInput,
  type PropagateEcosystemStalenessResult,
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
  runEcosystemConnectivityCheck,
} from "./lib/ecosystem-audit.ts"

export {
  queryBlobParseCacheBatch,
  queryCochangeNeighborsForPaths,
  queryModuleHierarchy,
  queryWorktreeFileEntries,
  type BlobParseCacheRecord,
  type ModuleNodeE4Record,
  type WorktreeFileEntryRecord,
} from "./lib/queries-atlas.ts"

export {
  queryRecentHumanSessionsFromDb,
  querySessionTrajectoryFromDb,
  type ActiveSessionTrajectoryState,
  type MissingProjectTrajectoryState,
  type RecentHumanSessionsQueryOptions,
  type SessionTrajectoryQueryOptions,
  type SessionTrajectoryQueryResult,
} from "./lib/queries-trajectory.ts"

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
  lookupGraphNodesLite,
  queryRecentHumanSessions,
  querySessionTrajectory,
} from "./readonly.ts"

export {
  upsertBlobParseCacheBatch,
  upsertCoChangeEdge,
  upsertCoChangeEdgesBatch,
  upsertCommitBatch,
  upsertCommitBatchesBatch,
  upsertE4FtsEntriesBatch,
  upsertE4FtsEntry,
  upsertGitFileEvent,
  upsertGitFileEventsBatch,
  upsertLivingArtifact,
  upsertLivingArtifactsBatch,
  upsertModuleNode,
  upsertProject,
  upsertRepoDoc,
  upsertRepoDocsBatch,
  upsertWorkingTreeDelta,
  upsertWorktree,
  upsertWorktreeFileEntriesBatch,
  type CoChangeEdgeE4Input,
  type CommitBatchE4Input,
  type E4FtsEntityKind,
  type GitFileEventE4Input,
  type LivingArtifactUpsertInput,
  type ProjectE4Input,
  type WorkingTreeDeltaE4Input,
  type WorktreeE4Input,
} from "./lib/rebuild-atlas.ts"

export {
  autoCloseInactiveWorkstreams,
  deleteWorkflowLoop,
  deleteWorkstream,
  rebuildControlPlane,
  updateHandoffBundleDelivery,
  updateLivingArtifactStaleness,
  updateLivingArtifactWorkstreamBindings,
  updateWorkflowLoopStaleness,
  updateWorkstreamStaleness,
  upsertClassificationTag,
  upsertClassificationTagsBatch,
  upsertCompactionEpoch,
  upsertEcosystemEdge,
  upsertEcosystemEdgesBatch,
  upsertExecutionRun,
  upsertForeignRunLink,
  upsertGraphEdge,
  upsertHandoffBundle,
  upsertHandoffBundlesBatch,
  upsertLearnedPattern,
  upsertRetrospectiveNote,
  upsertTaskDispatch,
  upsertTaskDispatchesBatch,
  upsertTurnAnchor,
  upsertTurnAnchorsBatch,
  upsertVerificationReceipt,
  upsertWorkUnit,
  upsertWorkflowLoop,
  upsertWorkflowLoopsBatch,
  upsertWorkstream,
  upsertWorkstreamsBatch,
  type AutoCloseInactiveWorkstreamsOptions,
  type AutoCloseInactiveWorkstreamsResult,
  type CompactionEpochE4Input,
  type ExecutionRunE4Input,
  type ForeignRunLinkE4Input,
  type LearnedPatternE4Input,
  type LivingArtifactWorkstreamBinding,
  type RebuildControlPlaneOptions,
  type RebuildControlPlaneResult,
  type RebuildObserverData,
  type RebuildProjectInput,
  type RetrospectiveNoteE4Input,
} from "./lib/rebuild.ts"

interface LegacyPreservedSnapshot {
  readonly projects: ProjectE4Input[]
  readonly notes: Array<Record<string, unknown>>
  readonly patterns: Array<Record<string, unknown>>
}

const RECOGNIZED_LEGACY_TABLES = new Set([
  "project",
  "work_unit",
  "repo_doc",
  "graph_edge",
  "retrospective_note",
  "learned_pattern",
  "workstream",
  "living_artifact",
  "ecosystem_edge",
])

function readLegacySnapshotIfUpgradeNeeded(
  dbPath: string,
  busyTimeoutMs: number,
): LegacyPreservedSnapshot | null {
  let existing: Database
  try {
    existing = new Database(dbPath, { create: false, readwrite: true })
  } catch (error) {
    if (isSqliteLockError(error)) {
      throw new StoreLockError(`Failed to acquire SQLite lock on ${dbPath}: ${(error as Error).message}`, dbPath)
    }
    throw error
  }

  try {
    existing.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.trunc(busyTimeoutMs))}`)
    const uvRow = existing.query("PRAGMA user_version").get() as { user_version?: number } | null
    const userVersion = Number(uvRow?.user_version ?? 0)
    if (userVersion >= 4) {
      return null
    }

    const tableRows = existing
      .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>
    const tables = new Set(tableRows.map((r) => r.name))
    const hasKnownTable = [...tables].some((t) => RECOGNIZED_LEGACY_TABLES.has(t))
    if (!hasKnownTable) {
      return null
    }

    const projects = tables.has("project")
      ? (existing.query("SELECT * FROM project").all() as ProjectE4Input[])
      : []
    const notes = tables.has("retrospective_note")
      ? (existing.query("SELECT * FROM retrospective_note").all() as Array<Record<string, unknown>>)
      : []
    const patterns = tables.has("learned_pattern")
      ? (existing.query("SELECT * FROM learned_pattern").all() as Array<Record<string, unknown>>)
      : []
    return { projects, notes, patterns }
  } catch (error) {
    if (isSqliteLockError(error)) {
      throw new StoreLockError(`SQLite lock contention during user_version < 4 check on ${dbPath}`, dbPath)
    }
    throw error
  } finally {
    try {
      checkpointAndClose(existing)
    } catch {
      // intentional: ensure legacy DB handle closes cleanly even if WAL checkpoint fails
      try {
        existing.close(false)
      } catch {
        // intentional: handle may already be closed
      }
    }
  }
}

function recreateUpgradedControlPlaneDb(
  resolvedPath: string,
  busyTimeoutMs: number,
  snapshot: LegacyPreservedSnapshot,
): void {
  const tmpPath = `${resolvedPath}.migrate-${process.pid}-${Date.now()}`
  const cleanupTmp = () => {
    rmSync(tmpPath, { force: true })
    rmSync(`${tmpPath}-wal`, { force: true })
    rmSync(`${tmpPath}-shm`, { force: true })
  }

  const migrated = openWalControlPlaneStore({ dbPath: tmpPath, busyTimeoutMs })
  let closed = false
  try {
    runImmediate(migrated, () => {
      const knownProjects = new Set<string>()
      for (const proj of snapshot.projects) {
        upsertProject(migrated, proj)
        knownProjects.add(proj.project_id)
      }

      const knownNoteIds = new Set(
        snapshot.notes
          .map((n) => (typeof n.retro_id === "string" ? n.retro_id : ""))
          .filter(Boolean),
      )

      for (const rawNote of snapshot.notes) {
        const projectId = String(rawNote.project_id ?? "")
        if (!knownProjects.has(projectId)) continue
        const retroId = String(rawNote.retro_id ?? "")
        if (!retroId) continue
        const kind = (rawNote.kind === "decision" ? "decision" : "retrospective") as RetrospectiveNoteKind
        const scopeRaw = String(rawNote.scope ?? "project")
        const scope = (
          scopeRaw === "module" || scopeRaw === "harness" || scopeRaw === "loop" ? scopeRaw : "project"
        ) as RetrospectiveNoteScope | "loop"
        const statusRaw = String(rawNote.status ?? "active")
        const status = (
          statusRaw === "promoted" || statusRaw === "superseded" || statusRaw === "obsolete"
            ? statusRaw
            : "active"
        ) as RetrospectiveNoteStatus
        const updatedAt = Number(rawNote.updated_at ?? Date.now())
        const supBy =
          typeof rawNote.superseded_by_id === "string" && knownNoteIds.has(rawNote.superseded_by_id)
            ? rawNote.superseded_by_id
            : null

        upsertRetrospectiveNote(migrated, {
          retro_id: retroId,
          project_id: projectId,
          workflow_loop_id: null,
          superseded_by_id: supBy,
          kind,
          scope,
          target_ref: String(rawNote.target_ref ?? ""),
          category: String(rawNote.category ?? "general"),
          summary: String(rawNote.summary ?? ""),
          evidence_ref: String(rawNote.evidence_ref ?? ""),
          status,
          created_at: Number(rawNote.created_at ?? updatedAt),
          updated_at: updatedAt,
          valid_from: Number(rawNote.valid_from ?? updatedAt),
          valid_to: rawNote.valid_to === null || rawNote.valid_to === undefined ? undefined : Number(rawNote.valid_to),
          duration_ms: Number(rawNote.duration_ms ?? 0),
        })
      }

      for (const rawPat of snapshot.patterns) {
        const projectId = String(rawPat.project_id ?? "")
        if (!knownProjects.has(projectId)) continue
        const patternId = String(rawPat.pattern_id ?? "")
        if (!patternId) continue
        const catRaw = String(rawPat.category ?? "pitfall")
        const category = (
          catRaw === "build" || catRaw === "test" || catRaw === "contract" || catRaw === "tool_quirk"
            ? catRaw
            : "pitfall"
        ) as LearnedPatternCategory
        const lastSeen = Number(rawPat.last_seen_at ?? Date.now())

        upsertLearnedPattern(migrated, {
          pattern_id: patternId,
          project_id: projectId,
          module_id: null,
          category,
          trigger_glob: String(rawPat.trigger_glob ?? "**/*"),
          normalized_sig: String(rawPat.normalized_sig ?? ""),
          symptom: String(rawPat.symptom ?? ""),
          root_cause: String(rawPat.root_cause ?? ""),
          failing_receipt_id: null,
          repair_diff_summary: String(rawPat.repair_diff_summary ?? ""),
          repair_commit_sha: typeof rawPat.repair_commit_sha === "string" ? rawPat.repair_commit_sha : null,
          passing_receipt_id: null,
          fix_rule: String(rawPat.fix_rule ?? ""),
          occurrences: Number(rawPat.occurrences ?? 1),
          first_seen_at: Number(rawPat.first_seen_at ?? lastSeen),
          last_seen_at: lastSeen,
          valid_from: Number(rawPat.valid_from ?? lastSeen),
          valid_to: rawPat.valid_to === null || rawPat.valid_to === undefined ? null : Number(rawPat.valid_to),
          duration_ms: Number(rawPat.duration_ms ?? 0),
        })
      }
    })

    migrated.exec("PRAGMA wal_checkpoint(TRUNCATE)")
    migrated.exec("PRAGMA journal_mode = DELETE")
    migrated.close(false)
    closed = true

    renameSync(tmpPath, resolvedPath)
    rmSync(`${resolvedPath}-wal`, { force: true })
    rmSync(`${resolvedPath}-shm`, { force: true })
    rmSync(`${tmpPath}-wal`, { force: true })
    rmSync(`${tmpPath}-shm`, { force: true })
  } catch (error) {
    if (!closed) {
      try {
        migrated.close(false)
      } catch {
        // intentional: close temp migration handle before cleanup
      }
    }
    cleanupTmp()
    throw error
  }

  if (path.basename(resolvedPath) === "control-plane.sqlite") {
    const vecDb = openVectorPalaceStore({
      dbPath: resolveVectorDbPath(resolvedPath),
      busyTimeoutMs,
    })
    checkpointAndClose(vecDb)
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

  if (resolvedPath !== ":memory:" && !resolvedPath.startsWith("file:") && existsSync(resolvedPath)) {
    const snapshot = readLegacySnapshotIfUpgradeNeeded(resolvedPath, busyTimeoutMs)
    if (snapshot !== null) {
      recreateUpgradedControlPlaneDb(resolvedPath, busyTimeoutMs, snapshot)
    }
  }

  return openWalControlPlaneStore(dbPathOrOpts)
}
