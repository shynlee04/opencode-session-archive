export {
  enumerateWorktrees,
  inspectRepositoryGitIdentity,
  watchGitRepository,
  type EnumerateWorktreesOptions,
  type GitRepositoryWatcher,
  type GitWatchEvent,
  type GitWatchOptions,
  type RepositoryGitIdentity,
  type WorktreeDeltaCounts,
} from "./lib/git-watch.ts"

export {
  classifyChangeSector,
  computeBatchPatchIds,
  computeBatchPatchIdsAsync,
  indexCommitHistory,
  parseGitTrailers,
  type IndexCommitHistoryOptions,
  type IndexCommitHistoryResult,
  type ParsedGitTrailers,
  type SupersededCommitInfo,
} from "./lib/commit-batch.ts"

export {
  applyPatchBlock,
  attributeDelta,
  classifyDeltaMateriality,
  parsePatchBlocks,
  scanWorkingTreeDeltas,
  type DeltaAttributionInput,
  type DeltaAttributionKind,
  type DeltaAttributionResult,
  type DeltaLedgerEntry,
  type DeltaMaterialityClassification,
  type DeltaShellWrite,
  type ParsedPatchBlock,
  type ScanWorkingTreeOptions,
  type ScanWorkingTreeResult,
} from "./lib/delta-attr.ts"

export {
  computePolyglotCoChange,
  queryCoChangeNeighborsFromDb,
  type CoChangeCommitInput,
  type CoChangeNeighbor,
  type ComputeCoChangeOptions,
  type ComputeCoChangeResult,
} from "./lib/cochange.ts"

export {
  inferRepoDocKind,
  runStageADeterministicScan,
  scanModuleNodes,
  scanRepoDocs,
  validateAndIngestStageBMap,
  type ScanModulesOptions,
  type ScanRepoDocsOptions,
  type StageAScanOptions,
  type StageAScanResult,
  type StageBIngestOptions,
  type StageBIngestResult,
} from "./lib/project-scan.ts"

export { assertPathContainedInRepo } from "./lib/path-safety.ts"

export {
  computeCoveredPathsSha256,
  computeDirtyTreeDigest,
  parsePorcelainZStatus,
  type DirtyFileDigestEntry,
  type DirtyTreeDigestOptions,
  type DirtyTreeDigestResult,
} from "./lib/receipt-digest.ts"

export {
  ensurePortableGitattributes,
  exportPortableLayer,
  formatGitTrailers,
  importPortableLayer,
  type ExportPortableLayerOptions,
  type ExportPortableLayerResult,
  type FormatGitTrailersInput,
  type ImportPortableLayerResult,
} from "./lib/portable.ts"
