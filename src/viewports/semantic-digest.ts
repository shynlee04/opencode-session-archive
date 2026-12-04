// Thin compatibility barrel (< 150 LOC) over split CTL5-02 deep modules:
// - ./digest-vibe.ts (intent pivot classification, timeline rendering & legacy vibe navigation)
// - ./digest-incremental.ts (incremental FTS5 indexing across L1-L4 & delegation_turn.response_blob)
// - ./rrf-recall.ts (strictly read-only 3-way RRF recall with 2-way offline degradation)

export {
  INTENT_PIVOT_KINDS,
  classifyIntentPivot,
  classifyPivotKind,
  cleanExcerpt,
  estimateTokens,
  expandCompoundBoundaryTokens,
  expandCompoundTokens,
  expandCompoundTokensForFts,
  extractFtsTokens,
  invalidateVibeNavCache,
  isHumanPromptText,
  queryVibeNavigation,
  renderIntentTimeline,
  resolvePromptBlob,
  runSevenSampleBenchmark,
  tokenizeVibeQuery,
  type BenchmarkSummary,
  type ClassifyIntentPivotContext,
  type CompactIntentPivot,
  type IntentPivotKind,
  type IntentPivotRow,
  type PivotKind,
  type SessionSemanticDigestRow,
  type VerificationState,
  type VibeNavigationCandidate,
  type VibeNavigationDigest,
  type VibeNavigationMatchedSession,
  type VibeNavigationOptions,
  type VibeNavigationResult,
} from "./digest-vibe.ts"

export {
  RECALL_ENTITY_KINDS,
  SEMANTIC_DIGEST_DDL,
  buildSemanticDigestIndex,
  ensureSemanticDigestSchema,
  materializeSemanticDigests,
  syncIncrementalFtsIndex,
  type BuildIndexOptions,
  type IncrementalFtsSyncOptions,
  type IncrementalFtsSyncReport,
  type MaterializeSemanticDigestsOptions,
  type MaterializeSemanticDigestsReport,
  type RecallEntityKind,
} from "./digest-incremental.ts"

export {
  DEGRADED_EMBEDDINGS_OFFLINE_2WAY,
  RRF_K,
  queryRrfRecall,
  type QueryEmbedder,
  type RecallScope,
  type RrfLane,
  type RrfRecallHit,
  type RrfRecallMode,
  type RrfRecallOptions,
  type RrfRecallResult,
} from "./rrf-recall.ts"
