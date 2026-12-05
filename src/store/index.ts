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
  buildSafeFts5MatchQuery,
  deleteFtsEntry,
  queryFts5,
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
  rebuildControlPlane,
  replaceWorkingTreeDeltas,
  upsertCoChangeEdge,
  upsertCommitBatch,
  upsertCompactionEpoch,
  upsertExecutionRun,
  upsertForeignRunLink,
  upsertGitFileEvent,
  upsertGraphEdge,
  upsertLearnedPattern,
  upsertModuleNode,
  upsertProject,
  upsertRepoDoc,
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
