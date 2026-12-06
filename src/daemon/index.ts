import { startControlPlaneDaemon } from "./lib/lifecycle.ts"

export {
  startControlPlaneDaemon,
  type ControlPlaneDaemonHandle,
  type StartControlPlaneDaemonOptions,
} from "./lib/lifecycle.ts"
export {
  acquireDaemonLock,
  ensureDaemonHomeDir,
  isHivemindDaemonProcess,
  isPidAlive,
  probeDaemonHealth,
  readDaemonDescriptor,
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
export { MCP_TOOL_DEFINITIONS, type McpToolContext, type McpToolDefinition } from "./lib/mcp-server.ts"
export {
  createDaemonPoller,
  invalidateStaleReceiptsInTx,
  type DaemonPoller,
  type DaemonPollerOptions,
} from "./lib/poller.ts"
export {
  assertGitCommitValid,
  assertRepoPathValid,
  listTrackedSet,
  synthesizePatternFromChainInTx,
} from "./lib/record-ops.ts"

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
