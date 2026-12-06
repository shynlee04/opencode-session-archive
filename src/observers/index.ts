export {
  classifyImmutableSqliteError,
  closeExternalSqliteReadOnly,
  openExternalSqliteReadOnly,
  queryExternalSqliteReadOnly,
  type ExternalSqliteOpenResult,
  type ImmutableSqliteErrorKind,
} from "./lib/readonly-sqlite.ts"

export {
  ForbiddenPrivateStoreError,
  OPAQUE_HOOK_METADATA_KEYS,
  ORPHAN_RUNNING_CEILING_MS,
  UNKNOWN_UNVERIFIED_STORE_FORBIDDEN,
  assertExternalPathAllowed,
  assertExternalPayloadAllowed,
  asNonEmptyString,
  buildStewardAntigravityAcpPath,
  deriveEpochId,
  deriveProjectIdForRoot,
  deriveRunId,
  excerptText,
  findForbiddenExternalPathReason,
  isBannedPlaceholderModel,
  isPlainRecord,
  mapEditOp,
  normalizeObserverPath,
  orderExecutionRunsTopologically,
  parseTimestampMs,
  resolveOsDataDir,
  safeRealpath,
  sanitizeModelRef,
  shouldPreserveTerminalStatus,
  stableShortHash,
  type AdapterNormalizeOptions,
  type ExecutionRunTimestamps,
  type FileStatStamp,
  type CanonicalDriverId,
  type CanonicalEditAttribution,
  type CanonicalHarnessId,
  type CanonicalTrajectoryBatch,
  type CanonicalTrajectoryItem,
  type CanonicalTrajectorySession,
  type CanonicalTrajectoryTurn,
  type ObservedAttachmentRef,
  type ObservedCommandEvent,
  type ObservedRunBundle,
  type ObservedTurnAnchor,
  type ObservedTurnComment,
  type ObserverDriverId,
  type ObserverHarnessId,
  type TrajectoryAttributionKind,
  type TrajectoryEditOp,
  type TrajectoryItemKind,
  type TrajectoryProofRule,
  type TrajectorySessionStatus,
} from "./lib/adapter-shared.ts"

export {
  decodeCheckpointStepPayload,
  type DecodedCheckpointPayload,
} from "./lib/antigravity-checkpoint.ts"

export {
  collapseCanonicalExecutionTree,
  decodeAntigravityRawSummaryProtobuf,
  extractAntigravityTurnsAndDispatches,
  parseAnnotationPbtxt,
  resolveAntigravityRole,
  resolveStructuralAntigravityMode,
  type CollapseCanonicalExecutionTreeInput,
  type CollapseCanonicalExecutionTreeResult,
  type DecodedAntigravitySummaryProtobuf,
  type ParsedPbtxtAnnotation,
} from "./lib/antigravity-protobuf.ts"

export {
  MAX_TASK_PROMPT_ANCHOR_CHARS,
  classifyTurnIntentClass,
  classifyTurnPivotKind,
  distillPromptAnchor,
  distillTurnAnchor,
  extractDeliverableCitations,
  extractRejectedClaims,
  extractScopePaths,
  mintDeterministicDispatchId,
  stripSkillContentXml,
  synthesizeWorkflowLoops,
  toTaskDispatchRecord,
  toTurnAnchorRecord,
  type DeliverableCitation,
  type DistillTurnAnchorInput,
  type DistilledTurnAnchor,
  type ObservedTaskDispatch,
  type SynthesizedEcosystemEdge,
  type SynthesizedWorkflowLoopBundle,
  type WorkflowLoopSynthesisInput,
} from "./lib/loop-synthesizer.ts"

export {
  REQUIRED_OPENCODE_V244_SCHEMA,
  SessionPartSchemaDriftError,
  defaultOpenCodeDbPath,
  observeOpenCodeDb,
  validateOpenCodeHostSchema,
  type ObserveOpenCodeDbOptions,
  type OpenCodeObservationResult,
  type StewardBindingLink,
} from "./lib/opencode-db.ts"

export {
  extractOpenCodeTaskDispatchesFromDb,
  extractOpenCodeTurnAnchors,
  extractOpenCodeTurnAnchorsFromDb,
} from "./lib/opencode-turns.ts"

export {
  extractAntigravityCommandEventsFromTranscript,
  extractOpenCodeCommandEvents,
  isRecognizedVerificationCommand,
} from "./lib/passive-receipts.ts"

export {
  extractAcpCommandEvents,
  extractTier2CommandEvents,
} from "./lib/tier2-receipts.ts"

export {
  discoverAntigravityRoots,
  observeAntigravitySources,
  observeAntigravitySourcesAsync,
  type AntigravityCachedEntry,
  type AntigravityObservationResult,
  type AntigravityRootSpec,
  type ObserveAntigravityOptions,
} from "./lib/antigravity-db.ts"

export {
  defaultT3StateDbPath,
  normalizeT3CodeEvents,
  observeT3CodeDb,
  type ObserveT3CodeDbOptions,
  type T3CodeObservationResult,
} from "./lib/t3code-db.ts"

export {
  normalizeAcpFramesToObservedBundle,
  normalizeClaudeHookEvents,
  normalizeCodexHookEvents,
  normalizeCursorHookEvents,
  normalizeTier2HookPayload,
  type Tier2HookHarness,
} from "./lib/tier2-hooks.ts"

export {
  ArtifactSha256MismatchError,
  DEFAULT_ACP_REGISTRY_DIR,
  QuarantinedHarnessError,
  UnpinnedArtifactConsentError,
  clearCliProbeCache,
  detectCurrentPlatformTarget,
  loadRegistryCatalog,
  prepareHarnessLaunch,
  probeLocalCliOverride,
  resolveRegistryPayload,
  verifyArchiveSha256FailClosed,
  verifyArtifactIntegrity,
  type LoadRegistryCatalogOptions,
  type PrepareHarnessLaunchOptions,
  type PreparedHarnessLaunch,
  type RawRegistryPayload,
  type ResolveRegistryOptions,
  type VerifyArtifactIntegrityOptions,
} from "./lib/acp-registry.ts"

export {
  antigravityDialect,
  createDialectRouter,
  devinDialect,
  normalizeAcpFrame,
  resolveWireDialect,
  selectDialectIdForHarness,
  standardDialect,
  type AcpDialectRouter,
  type NormalizeAcpFrameOptions,
} from "./lib/dialect-router.ts"
