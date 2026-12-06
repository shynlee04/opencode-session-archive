// hivemind-substrate — Thin, KV-prefix-cache-safe OpenCode V2 server plugin.
// Imports ONLY src/core/index.ts, src/daemon/client.ts, and statement-level `import type` from `@opencode/*`.

import type { Plugin } from "@opencode/plugin"
import { MCP_TOOL_DEFINITIONS, ValidationError, estimateTokens } from "../core/index.ts"
import { callMcpTool } from "../daemon/client.ts"
import {
  STEWARD_OWNED_PROVIDERS,
  applyCompactionYieldGuard,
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
  MAX_HOP0_TOKENS,
  MAX_INSTRUCTION_ENTRY_BYTES,
  SUBSTRATE_ONBOARDING_ENTRY_KEY,
  VALID_INSTRUCTION_ENTRY_KEY_RE,
  boundOnboardingValue,
  buildHop0OrientationMarkdown,
  createOnboardingPublisher,
  extractPromptTaskHints,
  fetchDaemonOrientSafe,
  publishOnboardingEntry,
  type DaemonOrientSummary,
  type InstructionsEntryPutFn,
  type OnboardingEntryPutInput,
  type PromptTaskHints,
  type PublishOnboardingEntryParams,
  type PublishOnboardingEntryResult,
} from "./lib/opencode/orientation.ts"

export {
  MAX_HOP0_TOKENS,
  MAX_INSTRUCTION_ENTRY_BYTES,
  STEWARD_OWNED_PROVIDERS,
  SUBSTRATE_ONBOARDING_ENTRY_KEY,
  VALID_INSTRUCTION_ENTRY_KEY_RE,
  ValidationError,
  applyCompactionYieldGuard,
  boundOnboardingValue,
  buildHop0OrientationMarkdown,
  createOnboardingPublisher,
  estimateTokens,
  extractEventProviderID,
  extractPromptTaskHints,
  fetchDaemonOrientSafe,
  isStewardOwnedProvider,
  publishOnboardingEntry,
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
  PublishOnboardingEntryParams,
  PublishOnboardingEntryResult,
  SystemEntryLike,
}

function resolveProjectRootFromContext(ctx: Plugin.Context): string {
  const loc = (ctx.location ?? {}) as unknown as {
    project?: { canonical?: string }
    worktree?: string
    directory?: string
  }
  return loc.worktree || loc.directory || loc.project?.canonical || process.cwd()
}

function cloneSchemaWithOptionalRepo(schema: Record<string, unknown>): Record<string, unknown> {
  const cloned: Record<string, unknown> = { ...schema }
  if (Array.isArray(schema.required)) {
    const remaining = schema.required.filter((field): field is string => typeof field === "string" && field !== "repo")
    if (remaining.length > 0) {
      cloned.required = remaining
    } else {
      delete cloned.required
    }
  }
  return cloned
}

export function createPlugin(): Plugin.Plugin {
  return {
    id: "hivemind-substrate",
    async setup(ctx: Plugin.Context) {
      const projectRoot = resolveProjectRootFromContext(ctx)
      const homeDir =
        typeof (ctx.options as Record<string, unknown> | undefined)?.hivemindHome === "string"
          ? ((ctx.options as Record<string, unknown>).hivemindHome as string)
          : undefined

      const stopLifecycle = await registerOpenCodeLifecycleHooks(ctx, {
        projectRoot,
        homeDir,
      })

      let toolRegistration: { readonly dispose: () => Promise<void> } | undefined
      if (typeof ctx.tool?.transform === "function") {
        toolRegistration = await ctx.tool.transform((editor) => {
          for (const def of MCP_TOOL_DEFINITIONS) {
            editor.add({
              name: def.name,
              description: def.description,
              input: cloneSchemaWithOptionalRepo(def.inputSchema) as Parameters<typeof editor.add>[0]["input"],
              options: { codemode: false },
              execute: async (input, toolCtx) => {
                const rawArgs =
                  input && typeof input === "object" && !Array.isArray(input)
                    ? { ...(input as Record<string, unknown>) }
                    : {}
                if (typeof rawArgs.repo !== "string" || rawArgs.repo.trim().length === 0) {
                  rawArgs.repo = projectRoot
                }
                const result = await callMcpTool<Record<string, unknown>>(def.name, rawArgs, {
                  homeDir,
                  autoStart: true,
                  signal: toolCtx?.signal,
                })
                return {
                  content: JSON.stringify(result),
                  metadata: { tool: def.name, repo: String(rawArgs.repo) },
                }
              },
            })
          }
        })
      }

      return async () => {
        stopLifecycle()
        await toolRegistration?.dispose()
      }
    },
  }
}

export default createPlugin()
