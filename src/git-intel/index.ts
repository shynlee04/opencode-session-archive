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
  DEFAULT_BLOB_EXTRACTOR_VERSION,
  createLexicalBlobExtractor,
  detectBlobLanguage,
  type BlobExtractionOutput,
  type BlobExtractor,
} from "./lib/blob-extractors.ts"

export {
  scanCodeAtlas,
  type EcosystemEdgeInput,
  type ScanCodeAtlasOptions,
  type ScanCodeAtlasResult,
} from "./lib/blob-atlas.ts"

export {
  scanLivingArtifacts,
  type ScanLivingArtifactsOptions,
  type ScanLivingArtifactsResult,
} from "./lib/living-artifacts.ts"

export {
  resolveOwningModule,
  type ScannedModuleNode,
} from "./lib/module-scan.ts"

export {
  runDeterministicInit,
  runStageADeterministicScan,
  scanModuleNodes,
  validateAndIngestStageBMap,
  type ScanModulesOptions,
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
