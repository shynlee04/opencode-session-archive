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
  isPlainRecord,
  mapEditOp,
  normalizeObserverPath,
  orderExecutionRunsTopologically,
  parseTimestampMs,
  resolveOsDataDir,
  safeRealpath,
  shouldPreserveTerminalStatus,
  stableShortHash,
  type AdapterNormalizeOptions,
  type FileStatStamp,
  type CanonicalDriverId,
  type CanonicalEditAttribution,
  type CanonicalHarnessId,
  type CanonicalTrajectoryBatch,
  type CanonicalTrajectoryItem,
  type CanonicalTrajectorySession,
  type CanonicalTrajectoryTurn,
  type ObservedRunBundle,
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
