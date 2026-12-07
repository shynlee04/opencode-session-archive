// hivemind-substrate — Thin, KV-prefix-cache-safe OpenCode V2 server plugin.
// Imports ONLY src/core/index.ts, src/daemon/client.ts, and statement-level `import type` from `@opencode/*`.

import type { Plugin } from "@opencode/plugin"
import type { Mcp } from "@opencode/schema/mcp"
import { ValidationError, estimateTokens } from "../core/index.ts"
import {
  discoverDaemon,
  ensureDaemonRunning,
  type DaemonConnectionInfo,
  type DaemonDiscoveryOptions,
  type EnsureDaemonOptions,
} from "../daemon/client.ts"
import {
  STEWARD_OWNED_PROVIDERS,
  extractEventProviderID,
  isStewardOwnedProvider,
  registerOpenCodeLifecycleHooks,
  shouldYieldCompaction,
  type CompactionHookEventLike,
  type CompactionYieldDecision,
  type OpenCodeHooksOptions,
  type ProviderScopedEventLike,
  type SystemEntryLike,
} from "./lib/opencode/hooks.ts"
import {
  HIVEMIND_WARMUP_SYNTHETIC_SOURCE,
  MAX_HOP0_TOKENS,
  MAX_INSTRUCTION_ENTRY_BYTES,
  MAX_MAIN_WARMUP_TOKENS,
  MAX_SUBAGENT_WARMUP_TOKENS,
  SUBSTRATE_ONBOARDING_ENTRY_KEY,
  VALID_INSTRUCTION_ENTRY_KEY_RE,
  boundOnboardingValue,
  buildHop0OrientationMarkdown,
  createWarmupPublisher,
  extractPromptHintText,
  extractPromptTaskHints,
  fetchDaemonOrientSafe,
  fingerprintWarmupText,
  type DaemonOrientSummary,
  type InstructionsEntryPutFn,
  type OnboardingEntryPutInput,
  type PromptTaskHints,
  type PublishWarmupParams,
  type PublishWarmupResult,
  type SessionSyntheticFn,
  type SessionSyntheticInputLike,
  type WarmupPublisherTargets,
} from "./lib/opencode/orientation.ts"

export {
  HIVEMIND_WARMUP_SYNTHETIC_SOURCE,
  MAX_HOP0_TOKENS,
  MAX_INSTRUCTION_ENTRY_BYTES,
  MAX_MAIN_WARMUP_TOKENS,
  MAX_SUBAGENT_WARMUP_TOKENS,
  STEWARD_OWNED_PROVIDERS,
  SUBSTRATE_ONBOARDING_ENTRY_KEY,
  VALID_INSTRUCTION_ENTRY_KEY_RE,
  ValidationError,
  boundOnboardingValue,
  buildHop0OrientationMarkdown,
  createWarmupPublisher,
  estimateTokens,
  extractEventProviderID,
  extractPromptHintText,
  extractPromptTaskHints,
  fetchDaemonOrientSafe,
  fingerprintWarmupText,
  isStewardOwnedProvider,
  registerOpenCodeLifecycleHooks,
  shouldYieldCompaction,
}

export type {
  CompactionHookEventLike,
  CompactionYieldDecision,
  DaemonOrientSummary,
  InstructionsEntryPutFn,
  OnboardingEntryPutInput,
  OpenCodeHooksOptions,
  PromptTaskHints,
  ProviderScopedEventLike,
  PublishWarmupParams,
  PublishWarmupResult,
  SessionSyntheticFn,
  SessionSyntheticInputLike,
  SystemEntryLike,
  WarmupPublisherTargets,
}

export interface HivemindMcpRemoteConfig {
  readonly type: "remote"
  readonly url: string
  readonly headers: Record<string, string>
  readonly oauth: false
  readonly codemode: false
}

export interface OpenCodePluginDeps {
  readonly autoStart?: boolean
  readonly discoverDaemon?: (options?: DaemonDiscoveryOptions) => Promise<DaemonConnectionInfo | null>
  readonly ensureDaemonRunning?: (options?: EnsureDaemonOptions) => Promise<DaemonConnectionInfo>
}

function resolveProjectRootFromContext(ctx: Plugin.Context): string {
  const loc = (ctx.location ?? {}) as unknown as {
    project?: { canonical?: string }
    worktree?: string
    directory?: string
  }
  return loc.worktree || loc.directory || loc.project?.canonical || process.cwd()
}

function connectionKey(conn: DaemonConnectionInfo | null): string | null {
  return conn ? `${conn.baseUrl}\0${conn.token}` : null
}

function toMcpRemoteConfig(conn: DaemonConnectionInfo, projectRoot: string): Mcp.ServerConfig {
  const config: HivemindMcpRemoteConfig = {
    type: "remote",
    url: `${conn.baseUrl}/mcp`,
    headers: {
      Authorization: `Bearer ${conn.token}`,
      "X-Hivemind-Repo": projectRoot,
    },
    oauth: false,
    codemode: false,
  }
  return config as unknown as Mcp.ServerConfig
}

export function createPlugin(deps: OpenCodePluginDeps = {}): Plugin.Plugin {
  return {
    id: "hivemind-substrate",
    async setup(ctx: Plugin.Context) {
      const projectRoot = resolveProjectRootFromContext(ctx)
      const ctxOptions = ctx.options as Record<string, unknown> | undefined
      const homeDir = typeof ctxOptions?.hivemindHome === "string" ? ctxOptions.hivemindHome : undefined
      const shouldAutoStart = ctxOptions?.autoStart !== false && deps.autoStart !== false
      const discoverFn = deps.discoverDaemon ?? discoverDaemon
      const ensureFn = deps.ensureDaemonRunning ?? ensureDaemonRunning

      let disposed = false
      let activeConnection: DaemonConnectionInfo | null = null
      let inFlightStart: Promise<DaemonConnectionInfo | null> | null = null

      const syncMcpConnection = async (nextConn: DaemonConnectionInfo | null): Promise<void> => {
        if (disposed) return
        if (connectionKey(activeConnection) === connectionKey(nextConn)) return
        activeConnection = nextConn
        if (typeof ctx.mcp?.reload === "function") {
          try {
            await ctx.mcp.reload()
          } catch {
            // intentional: MCP reload failure degrades cleanly when host is offline or tearing down
          }
        }
      }

      const startDaemonInBackground = (): Promise<DaemonConnectionInfo | null> | null => {
        if (disposed || !shouldAutoStart) return null
        if (inFlightStart) return inFlightStart
        inFlightStart = (async () => {
          try {
            const started = await ensureFn({ homeDir, startTimeoutMs: 5000 })
            if (!disposed) {
              await syncMcpConnection(started)
              return started
            }
            return null
          } catch {
            // intentional: offline or unstartable daemon fails soft cleanly
            return null
          } finally {
            inFlightStart = null
          }
        })()
        return inFlightStart
      }

      try {
        activeConnection = await discoverFn({ homeDir, timeoutMs: 250 })
      } catch {
        // intentional: stopped or unreachable daemon fails soft during initial plugin setup
        activeConnection = null
      }

      let mcpRegistration: { readonly dispose: () => Promise<void> } | undefined
      if (typeof ctx.mcp?.transform === "function") {
        mcpRegistration = await ctx.mcp.transform((editor) => {
          if (editor.get("hivemind")) return
          if (!activeConnection) return
          editor.set("hivemind", toMcpRemoteConfig(activeConnection, projectRoot))
        })
      }

      if (!activeConnection && shouldAutoStart) {
        void startDaemonInBackground()
      }

      const stopLifecycle = await registerOpenCodeLifecycleHooks(ctx, {
        projectRoot,
        homeDir,
        discoverDaemon: discoverFn,
        waitForDaemonStart: async () => {
          if (activeConnection) return activeConnection
          if (inFlightStart) return await inFlightStart
          return null
        },
        onDaemonConnection: async (conn) => {
          await syncMcpConnection(conn)
          if (!conn && shouldAutoStart) {
            void startDaemonInBackground()
          }
        },
      })

      return async () => {
        disposed = true
        stopLifecycle()
        await mcpRegistration?.dispose()
      }
    },
  }
}

export default createPlugin()
