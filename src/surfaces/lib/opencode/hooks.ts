import type { Plugin } from "@opencode/plugin"
import {
  buildHandoffPacket,
  sanitizeHumanText,
} from "../../../core/index.ts"
import {
  MAX_HOP0_TOKENS,
  SUBSTRATE_ONBOARDING_ENTRY_KEY,
  buildHop0OrientationMarkdown,
  createOnboardingPublisher,
  extractPromptTaskHints,
  fetchDaemonOrientSafe,
  type InstructionsEntryPutFn,
  type PromptTaskHints,
} from "./orientation.ts"

export const STEWARD_OWNED_PROVIDERS: ReadonlySet<string> = new Set([
  "devin-native",
  "antigravity-native",
  "devin",
  "antigravity",
  "claude-acp",
  "cursor",
  "github-copilot",
])

export type SystemEntryLike = string | { type: "text"; text: string }

export interface ProviderScopedEventLike {
  readonly providerID?: string
  readonly model?: { readonly providerID?: string; readonly id?: string }
  readonly options?: Readonly<Record<string, unknown>>
  readonly metadata?: Readonly<Record<string, unknown>>
}

export interface CompactionHookEventLike extends ProviderScopedEventLike {
  readonly sessionID?: string
  system?: Array<SystemEntryLike>
  prompt?: string
  context?: string[]
  result?: unknown
}

export interface CompactionYieldDecision {
  readonly yielded: boolean
  readonly reason?: "existing_result" | "steward_owned_provider"
}

export interface OpenCodeHooksOptions {
  readonly projectRoot: string
  readonly homeDir?: string
}

const MAX_TRACKED_SESSIONS = 500

export function isStewardOwnedProvider(
  providerID: string | undefined | null,
  options?: Readonly<Record<string, unknown>> | null,
): boolean {
  if (typeof providerID === "string") {
    const normalized = providerID.trim().toLowerCase()
    if (normalized.length > 0 && STEWARD_OWNED_PROVIDERS.has(normalized)) return true
  }
  const custody = options?.nativeHarnessCustody
  return custody === true || (typeof custody === "string" && custody.trim().length > 0)
}

export function extractEventProviderID(event: ProviderScopedEventLike): string | undefined {
  const modelProvider = event.model?.providerID
  if (typeof modelProvider === "string" && modelProvider.trim().length > 0) return modelProvider
  if (typeof event.providerID === "string" && event.providerID.trim().length > 0) return event.providerID
  const metaModel = event.metadata?.model
  if (metaModel && typeof metaModel === "object" && typeof (metaModel as { providerID?: unknown }).providerID === "string") {
    return (metaModel as { providerID: string }).providerID
  }
  if (typeof event.metadata?.providerID === "string" && event.metadata.providerID.trim().length > 0) {
    return event.metadata.providerID
  }
  return undefined
}

const isStewardEvent = (event: ProviderScopedEventLike): boolean =>
  isStewardOwnedProvider(event.model?.providerID, event.options) ||
  isStewardOwnedProvider(event.providerID, event.options) ||
  isStewardOwnedProvider(extractEventProviderID(event), event.options)

export function shouldYieldCompaction(event: CompactionHookEventLike): CompactionYieldDecision {
  if (event.result !== undefined) return { yielded: true, reason: "existing_result" }
  if (isStewardEvent(event)) return { yielded: true, reason: "steward_owned_provider" }
  return { yielded: false }
}

export function applyCompactionYieldGuard<T>(
  event: CompactionHookEventLike,
  populate: () => T,
):
  | { readonly yielded: true; readonly reason: "existing_result" | "steward_owned_provider" }
  | { readonly yielded: false; readonly value: T } {
  const decision = shouldYieldCompaction(event)
  return decision.yielded ? { yielded: true, reason: decision.reason! } : { yielded: false, value: populate() }
}

function setBoundedMap<K, V>(map: Map<K, V>, key: K, value: V): void {
  if (!map.has(key) && map.size >= MAX_TRACKED_SESSIONS) {
    const oldest = map.keys().next()
    if (!oldest.done) map.delete(oldest.value)
  }
  map.set(key, value)
}

function resolveHostEntryPut(ctx: Plugin.Context): InstructionsEntryPutFn | undefined {
  const entryPut = (
    ctx.session as unknown as {
      instructions?: { entry?: { put?: InstructionsEntryPutFn } }
    }
  )?.instructions?.entry?.put
  return typeof entryPut === "function" ? (input) => entryPut(input) : undefined
}

async function resolveSessionProviderId(
  ctx: Plugin.Context,
  sessionID: string,
  cache: ReadonlyMap<string, string>,
  event?: ProviderScopedEventLike,
): Promise<string | undefined> {
  const fromEvent = event ? extractEventProviderID(event) : undefined
  if (fromEvent) return fromEvent
  const cached = cache.get(sessionID)
  if (cached) return cached
  if (typeof ctx.session?.get === "function") {
    try {
      const info = (await ctx.session.get(sessionID as unknown as Parameters<Plugin.Context["session"]["get"]>[0])) as
        | { model?: { providerID?: string }; providerID?: string }
        | null
        | undefined
      const pid = info?.model?.providerID ?? info?.providerID
      if (typeof pid === "string" && pid.trim().length > 0) return pid
    } catch {
      // intentional: missing or unsupported session.get degrades to non-Steward default
    }
  }
  return undefined
}

export async function registerOpenCodeLifecycleHooks(
  ctx: Plugin.Context,
  options: OpenCodeHooksOptions,
): Promise<() => void> {
  const entryPut = resolveHostEntryPut(ctx)
  const publisher = entryPut ? createOnboardingPublisher(entryPut) : null
  const sessionProviders = new Map<string, string>()
  const sessionHints = new Map<string, PromptTaskHints>()

  const publishHop0ForSession = async (
    sessionID: string,
    event?: ProviderScopedEventLike,
    hintsOverride?: PromptTaskHints,
  ): Promise<void> => {
    if (!publisher || !sessionID) return
    const providerID = await resolveSessionProviderId(ctx, sessionID, sessionProviders, event)
    if (providerID) setBoundedMap(sessionProviders, sessionID, providerID)
    if (isStewardOwnedProvider(providerID, event?.options) || (event && isStewardEvent(event))) {
      return
    }

    const hints = hintsOverride ?? sessionHints.get(sessionID)
    const orient = await fetchDaemonOrientSafe({
      projectRoot: options.projectRoot,
      homeDir: options.homeDir,
      paths: hints?.focusPaths,
      maxTokens: MAX_HOP0_TOKENS,
    })
    const hop0 = buildHop0OrientationMarkdown({
      projectRoot: options.projectRoot,
      orient,
      hints,
      maxTokens: MAX_HOP0_TOKENS,
    })
    await publisher.publish({
      sessionID,
      key: SUBSTRATE_ONBOARDING_ENTRY_KEY,
      value: hop0.markdown,
      maxTokens: MAX_HOP0_TOKENS,
    })
  }

  if (typeof ctx.session?.hook === "function") {
    // 1. Read-only provider observer (ZERO event.messages / event.system[0] mutations; preserves KV prefix cache)
    await ctx.session.hook("context", (event) => {
      const hookEvent = event as unknown as ProviderScopedEventLike & { readonly sessionID?: string }
      const sessionID = typeof hookEvent.sessionID === "string" ? hookEvent.sessionID : ""
      const pid = extractEventProviderID(hookEvent)
      if (sessionID && pid) setBoundedMap(sessionProviders, sessionID, pid)
    })

    // 2. Async Hop-0 onboarding on prompt/task transitions via instructions.entry.put
    await ctx.session.hook("prompt", async (event) => {
      const promptEvt = event as unknown as ProviderScopedEventLike & {
        readonly sessionID?: string
        readonly prompt?: unknown
      }
      const sessionID = typeof promptEvt.sessionID === "string" ? promptEvt.sessionID : ""
      if (!sessionID) return
      try {
        const pid = extractEventProviderID(promptEvt)
        if (pid) setBoundedMap(sessionProviders, sessionID, pid)
        const extracted = extractPromptTaskHints(promptEvt.prompt)
        let activeHints = sessionHints.get(sessionID)
        if (extracted.activeTicketId || extracted.activeSlice || extracted.focusPaths.length > 0) {
          activeHints = extracted
          setBoundedMap(sessionHints, sessionID, extracted)
        }
        await publishHop0ForSession(sessionID, promptEvt, activeHints)
      } catch {
        // intentional: async prompt orientation refresh must never block prompt delivery
      }
    })

    // 3. Compaction continuity hook yielding on event.result or Steward-owned providers
    await ctx.session.hook("compaction", async (event) => {
      const compEvent = event as unknown as CompactionHookEventLike
      const decision = shouldYieldCompaction(compEvent)
      if (decision.yielded) return

      const sessionID = typeof compEvent.sessionID === "string" ? compEvent.sessionID : ""
      if (sessionID) {
        const providerID = await resolveSessionProviderId(ctx, sessionID, sessionProviders, compEvent)
        if (providerID) setBoundedMap(sessionProviders, sessionID, providerID)
        if (isStewardOwnedProvider(providerID, compEvent.options)) return
      }

      const orient = await fetchDaemonOrientSafe({
        projectRoot: options.projectRoot,
        homeDir: options.homeDir,
        maxTokens: 600,
      })
      const packet = buildHandoffPacket({
        targetHarnessId: "opencode",
        targetHarnessLabel: "OpenCode Compaction Continuity",
        repoName: orient?.repo ?? options.projectRoot.split(/[\\/]/).filter(Boolean).pop() ?? "repository",
        branch: orient?.branch ?? null,
        headSha: orient?.head_sha ?? null,
        goal: sanitizeHumanText(
          orient?.active_work_units?.[0]?.title ?? "Continue active repository task",
        ),
        recentCommits: (orient?.recent_commits ?? []).map((c) => `${c.sha} ${c.summary}`),
        pitfalls: (orient?.active_patterns ?? []).map((p) => p.fix_rule),
        maxTokenBudget: 1200,
      })

      if (Array.isArray(compEvent.context)) {
        compEvent.context.push(packet.markdown)
      }
      if (Array.isArray(compEvent.system)) {
        // Preserve event.system[0] byte-identical when already populated
        compEvent.system.push({ type: "text", text: packet.markdown })
      }
    })
  }

  // 4. Async Hop-0 refresh on session.idle / session.status(idle)
  const controller = new AbortController()
  let iterator: AsyncIterator<unknown> | null = null
  if (typeof ctx.event?.subscribe === "function") {
    try {
      const subResult = await ctx.event.subscribe({
        types: ["session.status", "session.idle"],
        signal: controller.signal,
      })
      if (subResult && typeof (subResult as AsyncIterable<unknown>)[Symbol.asyncIterator] === "function") {
        iterator = (subResult as AsyncIterable<unknown>)[Symbol.asyncIterator]()
        void (async () => {
          try {
            while (!controller.signal.aborted) {
              const step = await iterator!.next()
              if (step.done || controller.signal.aborted) break
              const evtAny = step.value as {
                type?: string
                sessionID?: string
                status?: { type?: string }
                properties?: { sessionID?: string; status?: { type?: string }; providerID?: string }
                data?: { sessionID?: string; status?: { type?: string }; providerID?: string }
              }
              const eventType = String(evtAny?.type ?? "")
              const statusType = evtAny?.properties?.status?.type ?? evtAny?.data?.status?.type ?? evtAny?.status?.type
              const isIdle = eventType === "session.idle" || (eventType === "session.status" && statusType === "idle")
              if (!isIdle) continue
              const sid = evtAny?.properties?.sessionID ?? evtAny?.data?.sessionID ?? evtAny?.sessionID
              const pid = evtAny?.properties?.providerID ?? evtAny?.data?.providerID
              if (sid) {
                await publishHop0ForSession(sid, pid ? { providerID: pid } : undefined)
              }
            }
          } catch {
            // intentional: event stream closed or aborted on plugin teardown
          }
        })()
      }
    } catch {
      // intentional: hosts without event.subscribe still support prompt/compaction hooks
    }
  }

  return () => {
    controller.abort()
    void iterator?.return?.()
  }
}
