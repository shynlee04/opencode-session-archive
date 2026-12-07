import type { Plugin } from "@opencode/plugin"
import {
  buildHandoffPacket,
  sanitizeHumanText,
} from "../../../core/index.ts"
import type { DaemonConnectionInfo } from "../../../daemon/client.ts"
import {
  MAX_MAIN_WARMUP_TOKENS,
  MAX_SUBAGENT_WARMUP_TOKENS,
  SUBSTRATE_ONBOARDING_ENTRY_KEY,
  buildHop0OrientationMarkdown,
  createWarmupPublisher,
  extractPromptHintText,
  extractPromptTaskHints,
  fetchDaemonOrientSafe,
  type InstructionsEntryPutFn,
  type PromptTaskHints,
  type SessionSyntheticFn,
} from "./orientation.ts"

export const STEWARD_OWNED_PROVIDERS: ReadonlySet<string> = new Set([
  "devin",
  "devin-native",
  "antigravity",
  "antigravity-native",
  "claude-acp",
  "claude-native",
  "claude",
  "cursor",
  "cursor-native",
  "github-copilot-acp",
])

export type SystemEntryLike = string | { type: "text"; text: string }

export interface ProviderScopedEventLike {
  readonly providerID?: string
  readonly parentID?: string
  readonly agent?: string
  readonly model?: { readonly providerID?: string; readonly id?: string }
  readonly options?: Readonly<Record<string, unknown>>
  readonly metadata?: Readonly<Record<string, unknown>>
}

export interface CompactionHookEventLike extends ProviderScopedEventLike {
  readonly sessionID?: string
  system?: Array<SystemEntryLike>
  prompt?: string
  result?: unknown
}

export interface CompactionYieldDecision {
  readonly yielded: boolean
  readonly reason?: "existing_result" | "steward_owned_provider"
}

export interface OpenCodeHooksOptions {
  readonly projectRoot: string
  readonly homeDir?: string
  readonly discoverDaemon?: (opts?: { readonly homeDir?: string; readonly timeoutMs?: number }) => Promise<DaemonConnectionInfo | null>
  readonly waitForDaemonStart?: () => Promise<DaemonConnectionInfo | null>
  readonly onDaemonConnection?: (conn: DaemonConnectionInfo | null) => Promise<void> | void
}

interface SessionMetaEntry {
  readonly providerID?: string
  readonly parentID?: string
  readonly agent?: string
  readonly sessionLookedUp: boolean
}

interface SessionHintsEntry {
  readonly focusPaths: readonly string[]
  readonly promptHint?: string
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

type InstructionsEntryRemoveFn = (input: { readonly sessionID: string; readonly key: string }) => Promise<void>

function resolveHostEntryRemove(ctx: Plugin.Context): InstructionsEntryRemoveFn | undefined {
  const entryRemove = (
    ctx.session as unknown as {
      instructions?: { entry?: { remove?: InstructionsEntryRemoveFn } }
    }
  )?.instructions?.entry?.remove
  return typeof entryRemove === "function" ? (input) => entryRemove(input) : undefined
}

function resolveHostSynthetic(ctx: Plugin.Context): SessionSyntheticFn | undefined {
  const synthetic = (
    ctx.session as unknown as {
      synthetic?: SessionSyntheticFn
    }
  )?.synthetic
  return typeof synthetic === "function" ? (input) => synthetic(input) : undefined
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined
}

async function resolveSessionContext(
  ctx: Plugin.Context,
  sessionID: string,
  cache: Map<string, SessionMetaEntry>,
  event?: ProviderScopedEventLike,
): Promise<{
  readonly providerID?: string
  readonly parentID?: string
  readonly agent?: string
  readonly mode: "main" | "subagent"
  readonly stewardOwned: boolean
}> {
  const cached = cache.get(sessionID)
  const eventProviderID = event ? extractEventProviderID(event) : undefined
  let providerID = eventProviderID ?? cached?.providerID
  let parentID = nonEmptyString(event?.parentID) ?? cached?.parentID
  let agent = nonEmptyString(event?.agent) ?? cached?.agent
  let sessionLookedUp = cached?.sessionLookedUp ?? false

  if (isStewardOwnedProvider(eventProviderID, event?.options) || (event && isStewardEvent(event))) {
    const resolvedPid = eventProviderID ?? providerID
    setBoundedMap(cache, sessionID, { providerID: resolvedPid, parentID, agent, sessionLookedUp: Boolean(resolvedPid) })
    return {
      providerID: resolvedPid,
      parentID,
      agent,
      mode: parentID ? "subagent" : "main",
      stewardOwned: true,
    }
  }

  // Always re-check ctx.session.get whenever the event payload lacks providerID (e.g., prompt/idle)
  // so mid-session switches to Steward-owned providers are detected immediately instead of frozen.
  if ((!eventProviderID || !sessionLookedUp) && typeof ctx.session?.get === "function") {
    try {
      const info = (await ctx.session.get({
        sessionID: sessionID as Parameters<Plugin.Context["session"]["get"]>[0]["sessionID"],
      })) as
        | {
            model?: { providerID?: string }
            providerID?: string
            parentID?: string
            agent?: string
          }
        | null
        | undefined
      const liveProviderID = nonEmptyString(info?.model?.providerID) ?? nonEmptyString(info?.providerID)
      if (liveProviderID) {
        providerID = liveProviderID
        sessionLookedUp = true
      }
      parentID = nonEmptyString(info?.parentID) ?? parentID
      agent = nonEmptyString(info?.agent) ?? agent
    } catch {
      // intentional: missing or unsupported session.get degrades to last-known session metadata
    }
  }

  setBoundedMap(cache, sessionID, { providerID, parentID, agent, sessionLookedUp: Boolean(providerID) && sessionLookedUp })
  return {
    providerID,
    parentID,
    agent,
    mode: parentID ? "subagent" : "main",
    stewardOwned: isStewardOwnedProvider(providerID, event?.options),
  }
}

function resolveStageFromOrient(
  orient: Awaited<ReturnType<typeof fetchDaemonOrientSafe>>,
  stageOverride?: string,
): string {
  if (stageOverride && stageOverride.trim().length > 0) return stageOverride.trim()
  const sessionStage = orient?.relevant_sessions?.[0]?.stage
  if (typeof sessionStage === "string" && sessionStage.trim().length > 0) return sessionStage.trim()
  if (typeof orient?.active_loop === "string" && orient.active_loop.trim().length > 0) {
    return orient.active_loop.trim()
  }
  return "default"
}

export async function registerOpenCodeLifecycleHooks(
  ctx: Plugin.Context,
  options: OpenCodeHooksOptions,
): Promise<() => void> {
  const entryPut = resolveHostEntryPut(ctx)
  const entryRemove = resolveHostEntryRemove(ctx)
  const syntheticFn = resolveHostSynthetic(ctx)
  const publisher = entryPut || syntheticFn ? createWarmupPublisher({ entryPut, synthetic: syntheticFn }) : null
  const sessionMeta = new Map<string, SessionMetaEntry>()
  const sessionHints = new Map<string, SessionHintsEntry>()
  const sessionWarmupGen = new Map<string, number>()

  const removeOnboardingEntry = async (sessionID: string): Promise<void> => {
    if (!sessionID) return
    setBoundedMap(sessionWarmupGen, sessionID, (sessionWarmupGen.get(sessionID) ?? 0) + 1)
    publisher?.clearSession(sessionID)
    if (!entryRemove) return
    try {
      await entryRemove({ sessionID, key: SUBSTRATE_ONBOARDING_ENTRY_KEY })
    } catch {
      // intentional: best-effort onboarding removal when session enters Steward ownership
    }
  }

  const publishWarmupForSession = async (
    sessionID: string,
    event?: ProviderScopedEventLike,
    hintsOverride?: SessionHintsEntry,
    stageOverride?: string,
    publishOpts?: { readonly requireResolvedProvider?: boolean },
  ): Promise<void> => {
    if (!publisher || !sessionID) return
    const gen = (sessionWarmupGen.get(sessionID) ?? 0) + 1
    setBoundedMap(sessionWarmupGen, sessionID, gen)

    const meta = await resolveSessionContext(ctx, sessionID, sessionMeta, event)
    if (meta.stewardOwned) {
      await removeOnboardingEntry(sessionID)
      return
    }
    if (publishOpts?.requireResolvedProvider && !meta.providerID) return
    if (sessionWarmupGen.get(sessionID) !== gen) return
    if (isStewardOwnedProvider(sessionMeta.get(sessionID)?.providerID)) return

    const hints = hintsOverride ?? sessionHints.get(sessionID)
    const promptTaskHints: PromptTaskHints | undefined = hints ? { focusPaths: hints.focusPaths } : undefined
    const maxTokens = meta.mode === "subagent" ? MAX_SUBAGENT_WARMUP_TOKENS : MAX_MAIN_WARMUP_TOKENS
    const orient = await fetchDaemonOrientSafe({
      projectRoot: options.projectRoot,
      homeDir: options.homeDir,
      mode: meta.mode,
      role: meta.agent,
      promptHint: hints?.promptHint,
      paths: hints?.focusPaths,
      maxTokens,
      discoverDaemon: options.discoverDaemon,
      waitForDaemonStart: options.waitForDaemonStart,
      onConnection: options.onDaemonConnection,
    })
    if (sessionWarmupGen.get(sessionID) !== gen) return
    if (isStewardOwnedProvider(sessionMeta.get(sessionID)?.providerID)) return

    const hop0 = buildHop0OrientationMarkdown({
      projectRoot: options.projectRoot,
      orient,
      mode: meta.mode,
      role: meta.agent,
      hints: promptTaskHints,
      maxTokens,
    })
    const stage = resolveStageFromOrient(orient, stageOverride)
    await publisher.publish({
      sessionID,
      stage,
      mode: meta.mode,
      role: meta.agent,
      key: SUBSTRATE_ONBOARDING_ENTRY_KEY,
      value: hop0.markdown,
      maxTokens,
      generation: gen,
    })
  }

  if (typeof ctx.session?.hook === "function") {
    // 1. Read-only provider & agent observer (ZERO event.messages / event.system[0] mutations; preserves KV prefix cache)
    await ctx.session.hook("context", (event) => {
      const hookEvent = event as unknown as ProviderScopedEventLike & { readonly sessionID?: string }
      const sessionID = typeof hookEvent.sessionID === "string" ? hookEvent.sessionID : ""
      if (!sessionID) return
      const prev = sessionMeta.get(sessionID)
      const pid = extractEventProviderID(hookEvent) ?? prev?.providerID
      const agent = nonEmptyString(hookEvent.agent) ?? prev?.agent
      const parentID = nonEmptyString(hookEvent.parentID) ?? prev?.parentID
      if (pid || agent || parentID) {
        setBoundedMap(sessionMeta, sessionID, {
          providerID: pid,
          parentID,
          agent,
          sessionLookedUp: prev?.sessionLookedUp ?? false,
        })
      }
      if (isStewardOwnedProvider(pid, hookEvent.options) || isStewardEvent(hookEvent)) {
        void removeOnboardingEntry(sessionID)
      }
    })

    // 2. Async L0/L1 warm-up on session start/stage/hint changes via instructions.entry.put or synthetic fallback
    await ctx.session.hook("prompt", async (event) => {
      const promptEvt = event as unknown as ProviderScopedEventLike & {
        readonly sessionID?: string
        readonly prompt?: unknown
      }
      const sessionID = typeof promptEvt.sessionID === "string" ? promptEvt.sessionID : ""
      if (!sessionID) return
      try {
        const prevHints = sessionHints.get(sessionID)
        const extracted = extractPromptTaskHints(promptEvt.prompt, options.projectRoot)
        const promptHint = extractPromptHintText(promptEvt.prompt) ?? prevHints?.promptHint
        const focusPaths = extracted.focusPaths.length > 0 ? extracted.focusPaths : (prevHints?.focusPaths ?? [])
        const activeHints: SessionHintsEntry = { focusPaths, promptHint }
        setBoundedMap(sessionHints, sessionID, activeHints)
        await publishWarmupForSession(sessionID, promptEvt, activeHints)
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
        const meta = await resolveSessionContext(ctx, sessionID, sessionMeta, compEvent)
        if (meta.stewardOwned) {
          await removeOnboardingEntry(sessionID)
          return
        }
      }

      const orient = await fetchDaemonOrientSafe({
        projectRoot: options.projectRoot,
        homeDir: options.homeDir,
        maxTokens: 500,
        discoverDaemon: options.discoverDaemon,
        waitForDaemonStart: options.waitForDaemonStart,
        onConnection: options.onDaemonConnection,
      })
      const compactionPitfalls =
        orient?.active_patterns && orient.active_patterns.length > 0
          ? orient.active_patterns.map((p) => p.fix_rule)
          : (orient?.pitfalls ?? [])
      const packet = buildHandoffPacket({
        targetHarnessId: "opencode",
        targetHarnessLabel: "OpenCode Compaction Continuity",
        repoName: orient?.repo ?? options.projectRoot.split(/[\\/]/).filter(Boolean).pop() ?? "repository",
        branch: orient?.branch ?? null,
        headSha: orient?.head_sha ?? null,
        goal: sanitizeHumanText(
          orient?.active_work_units?.[0]?.title ?? "Continue active repository task",
        ),
        recentCommits: (orient?.recent_commits ?? []).map((c) =>
          typeof c === "string" ? c : `${c.sha} ${c.summary}`,
        ),
        pitfalls: compactionPitfalls,
        maxTokenBudget: 1200,
      })

      if (Array.isArray(compEvent.system)) {
        // Preserve event.system[0] byte-identical when already populated
        compEvent.system.push({ type: "text", text: packet.markdown })
      }

      if (sessionID) {
        try {
          await publishWarmupForSession(sessionID, compEvent, undefined, "compaction")
        } catch {
          // intentional: async compaction orientation refresh must never block compaction completion
        }
      }
    })
  }

  // 4. Async warm-up on session.created (session start) and session.idle / session.status(idle)
  const controller = new AbortController()
  let iterator: AsyncIterator<unknown> | null = null
  if (typeof ctx.event?.subscribe === "function") {
    try {
      const subResult = await Promise.resolve(
        ctx.event.subscribe({
          types: ["session.created", "session.status", "session.idle"],
          signal: controller.signal,
        }),
      )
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
                parentID?: string
                agent?: string
                providerID?: string
                model?: { providerID?: string }
                status?: { type?: string }
                properties?: {
                  sessionID?: string
                  parentID?: string
                  agent?: string
                  status?: { type?: string }
                  providerID?: string
                  model?: { providerID?: string }
                }
                data?: {
                  sessionID?: string
                  parentID?: string
                  agent?: string
                  status?: { type?: string }
                  providerID?: string
                  model?: { providerID?: string }
                }
              }
              const eventType = String(evtAny?.type ?? "")
              if (eventType === "session.created") {
                const payload = evtAny?.data ?? evtAny?.properties ?? evtAny
                const sid = nonEmptyString(payload?.sessionID) ?? nonEmptyString(evtAny?.sessionID)
                if (!sid) continue
                const pid = nonEmptyString(payload?.model?.providerID) ?? nonEmptyString(payload?.providerID)
                const parentID = nonEmptyString(payload?.parentID) ?? nonEmptyString(evtAny?.parentID)
                const agent = nonEmptyString(payload?.agent) ?? nonEmptyString(evtAny?.agent)
                const prev = sessionMeta.get(sid)
                setBoundedMap(sessionMeta, sid, {
                  providerID: pid ?? prev?.providerID,
                  parentID: parentID ?? prev?.parentID,
                  agent: agent ?? prev?.agent,
                  sessionLookedUp: prev?.sessionLookedUp ?? false,
                })
                await publishWarmupForSession(
                  sid,
                  pid || parentID || agent ? { providerID: pid, parentID, agent } : undefined,
                  undefined,
                  undefined,
                  { requireResolvedProvider: true },
                )
                continue
              }

              const statusType = evtAny?.properties?.status?.type ?? evtAny?.data?.status?.type ?? evtAny?.status?.type
              const isIdle = eventType === "session.idle" || (eventType === "session.status" && statusType === "idle")
              if (!isIdle) continue
              const sid = evtAny?.properties?.sessionID ?? evtAny?.data?.sessionID ?? evtAny?.sessionID
              const pid = evtAny?.properties?.providerID ?? evtAny?.data?.providerID
              if (sid) {
                await publishWarmupForSession(sid, pid ? { providerID: pid } : undefined)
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
    void Promise.resolve(iterator?.return?.()).catch(() => {
      // intentional: suppress teardown rejection when host event iterator aborts during close
    })
  }
}
