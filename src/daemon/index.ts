import { startControlPlaneDaemon } from "./lib/lifecycle.ts"

export {
  startControlPlaneDaemon,
  type ControlPlaneDaemonHandle,
  type StartControlPlaneDaemonOptions,
} from "./lib/lifecycle.ts"
export {
  DAEMON_API_VERSION,
  DAEMON_CAPABILITIES,
  acquireDaemonLock,
  ensureDaemonHomeDir,
  isHivemindDaemonProcess,
  isPidAlive,
  probeDaemonHealth,
  readDaemonDescriptor,
  type DaemonCapability,
  type DaemonDescriptor,
  type DaemonHealthPayload,
  type DaemonLockHandle,
} from "./lib/lock.ts"
export {
  assertLoopbackHostBind,
  authorizeDaemonRequest,
  ensureDaemonToken,
  isAllowedLoopbackHostHeader,
  type DaemonTokenPair,
  type RequestAuthOutcome,
} from "./lib/auth.ts"
export { SseBroker, type SseBrokerOptions } from "./lib/sse.ts"
export {
  MCP_TOOL_DEFINITIONS,
  executeOrientTool,
  executeSearchTool,
  executeTraverseTool,
  type McpToolContext,
  type McpToolDefinition,
} from "./lib/mcp-server.ts"
export {
  createDaemonPoller,
  invalidateStaleReceiptsInTx,
  reassignWorkstreamInTx,
  type DaemonPoller,
  type DaemonPollerOptions,
  type ReassignWorkstreamResult,
} from "./lib/poller.ts"
export {
  addIgnoredRepo,
  autoRegisterObservedRepos,
  autoRegisterObservedReposAsync,
  discoverCandidateRepoRootsFromHarnesses,
  findEnclosingGitRoot,
  isAutoRegisterExcludedPath,
  loadIgnoredRepos,
  removeIgnoredRepo,
  type AutoRegisterObservedReposOptions,
  type AutoRegisteredRepoEntry,
} from "./lib/poller-autoreg.ts"
export {
  assertGitCommitValid,
  assertRepoPathValid,
  executeRecordOperation,
  executeRecordTool,
  listTrackedSet,
  synthesizePatternFromChainInTx,
  type ExecuteRecordOperationDeps,
  type ExecuteRecordOperationResult,
} from "./lib/record-ops.ts"
export {
  collectEngineAImpactDetails,
  collectEngineAImpactDetailsFromDb,
  type EngineAConstraintDetail,
  type EngineAContradictionWarning,
  type EngineACrossModuleCallerDetail,
  type EngineAImpactDetails,
  type EngineAModuleContractDetail,
} from "./lib/impact-helper.ts"
export {
  closeDaemonVectorDb,
  collectProjectMemoryChunks,
  createLocalDenseFallbackEmbedder,
  createLocalEmbedder,
  createOfflineFallbackEmbedder,
  enqueueProjectMemoryChunks,
  getOrOpenDaemonVectorDb,
  normalizeL2Vector,
  prefetchOnnxModel,
  processPendingEmbeddingsBatch,
  resolveModelsCacheDir,
  vectorizeLocalDense384,
  type CreateLocalEmbedderOptions,
  type EmbedderPreference,
  type LocalEmbedder,
  type PrefetchOnnxModelOptions,
  type PrefetchOnnxModelResult,
  type ProcessPendingEmbeddingsOptions,
  type ProcessPendingEmbeddingsResult,
} from "./lib/embedder.ts"
export {
  DEFAULT_TUNNEL_COSINE_THRESHOLD,
  mineDualMemoryTunnels,
  runHybridPalaceSearch,
  type HybridPalaceSearchInput,
  type HybridPalaceSearchResult,
  type MineTunnelsOptions,
  type MineTunnelsResult,
} from "./lib/tunnels.ts"
export {
  MAIN_WARMUP_MAX_TOKENS,
  SUBAGENT_WARMUP_MAX_TOKENS,
  craftSessionWarmup,
  craftSessionWarmupAsync,
  type CraftWarmupOptions,
  type SessionWarmupPacket,
  type WarmupDeliverableOverlap,
  type WarmupRelevantSession,
  type WarmupRequest,
  type WarmupSubagentContract,
} from "./lib/warmup.ts"

function parseDaemonCliFlags(argv: readonly string[]): { homeDir?: string; port?: number } {
  let homeDir: string | undefined
  let port: number | undefined
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === "--home" && argv[i + 1]) {
      homeDir = argv[++i]
    } else if (arg === "--port" && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i]!, 10)
      if (Number.isFinite(parsed) && parsed >= 0) port = parsed
    }
  }
  return { homeDir, port }
}

if (import.meta.main) {
  const { homeDir, port } = parseDaemonCliFlags(process.argv.slice(2))
  const handle = await startControlPlaneDaemon({
    homeDir,
    port,
    installSignalHandlers: true,
  })
  if (process.env.HIVEMIND_DAEMON_PRINT_READY === "1") {
    process.stdout.write(`${JSON.stringify({ ok: true, pid: handle.pid, port: handle.port })}\n`)
  }
}
