// hivemind-substrate — Thin, KV-prefix-cache-safe OpenCode V2 server plugin.
// Imports ONLY src/core/index.ts, src/daemon/client.ts, and statement-level `import type` from `@opencode/*`.

import type { Plugin } from "@opencode/plugin"
import { ValidationError, estimateTokens } from "../core/index.ts"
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

      return () => {
        stopLifecycle()
      }
    },
  }
}

export default createPlugin()
