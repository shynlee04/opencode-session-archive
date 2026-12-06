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
  checkpointAndClose,
  ensurePrivateParentDir,
  isSqliteLockError,
  openControlPlaneStore,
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
  queryFts5,
  upsertFtsEntriesBatch,
  upsertFtsEntry,
  type FtsEntityKind,
  type FtsIndexEntry,
  type FtsKindFilter,
  type FtsSearchHit,
  type SearchFts5Options,
} from "./lib/fts.ts"

export {
  resolveProjectViewDirName,
  writeMarkdownViews,
  type MarkdownViewsSnapshot,
  type WriteMarkdownViewsOptions,
  type WriteMarkdownViewsResult,
} from "./lib/views.ts"

export {
  evaluateProjectRunsStaleness,
  type EvaluateProjectRunsStalenessInput,
  type ProjectRunStaleness,
} from "./lib/staleness.ts"

export {
  rebuildControlPlane,
  replaceWorkingTreeDeltas,
  upsertCoChangeEdge,
  upsertCoChangeEdgesBatch,
  upsertCommitBatch,
  upsertCommitBatchesBatch,
  upsertCompactionEpoch,
  upsertExecutionRun,
  upsertForeignRunLink,
  upsertGitFileEvent,
  upsertGitFileEventsBatch,
  upsertGraphEdge,
  upsertLearnedPattern,
  upsertModuleNode,
  upsertProject,
  upsertRepoDoc,
  upsertRepoDocsBatch,
  upsertRetrospectiveNote,
  upsertVerificationReceipt,
  upsertWorkUnit,
  upsertWorkingTreeDelta,
  upsertWorktree,
  type RebuildControlPlaneOptions,
  type RebuildControlPlaneResult,
  type RebuildObserverData,
  type RebuildProjectInput,
} from "./lib/rebuild.ts"
