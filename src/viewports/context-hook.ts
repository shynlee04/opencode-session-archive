import { estimateTokens } from "../archive/primitives.ts"
import {
  ACTIVE_SKILL_BREADCRUMB_STATUS,
  BlobStore,
  formatFactBreadcrumb,
  type FactBreadcrumb,
} from "./blob-resolver.ts"

const FIELD_LIMIT = 280
const SKILL_TAG_RE = /<skill_content\b[^>]*>[\s\S]*?<\/skill_content>/g
const SKILL_NAME_RE = /name="([^"]+)"/
const MANIFEST_PREFIX = "## WorkingMemoryManifest"
const SIGNAL_PREFIX = "[substrate]"

export const KEEP_INPUT: ReadonlySet<string> = new Set(["read", "write", "edit"])
export const DEFAULT_KEEP_RECENT_STEPS = 8
export const DEFAULT_AUTO_KEEP_RECENT_STEPS = 12
export const DEFAULT_AUTO_PRUNE_THRESHOLD_RATIO = 0.65
export const DEFAULT_MODEL_CONTEXT_WINDOW_TOKENS = 200_000
export const STEWARD_OWNED_PROVIDERS: ReadonlySet<string> = new Set([
  "devin-native",
  "antigravity-native",
  "devin",
  "antigravity",
  "claude-acp",
  "cursor",
  "github-copilot",
])
export const NATIVE_CONSUMED_KEY = "nd-consumed"
export const SUBSTRATE_ONBOARDING_ENTRY_KEY = "substrate.onboarding"
export const MAX_ONBOARDING_ENTRY_TOKENS = 600
export const MAX_INSTRUCTION_ENTRY_BYTES = 256 * 1024
export const VALID_INSTRUCTION_ENTRY_KEY_RE = /^[a-z0-9][a-z0-9._-]*$/

export type PruningMode = "step-window" | "recent" | "initial" | "all"
export type ValveMode = PruningMode
export type SystemEntryLike = string | { type: "text"; text: string }
export type WatermarkAnchorReason =
  | "step-window"
  | "auto-threshold-step-window"
  | "recent-user-prompt"
  | "recent-step-fallback"
  | "initial-history"
  | "no-op"

export interface AssistantStepWatermark {
  readonly mode: PruningMode
  readonly keepRecentSteps: number
  readonly activeStartIndex: number
  readonly anchorMessageID: string | null
  readonly anchorIndex: number
  readonly anchorReason: WatermarkAnchorReason
  readonly lastUserIndex: number
  readonly lastCompactionIndex: number
  readonly assistantStepsTotal: number
  readonly assistantStepsAfterLastUser: number
  readonly assistantStepsKept: number
  readonly assistantStepsThinned: number
  readonly estimatedInputTokensBefore: number
  readonly totalActiveChars: number
  readonly autoActivated: boolean
}

export interface ComputeStepWatermarkOptions {
  readonly mode?: PruningMode | "auto"
  readonly keepRecentSteps?: number
  readonly modelContextWindowTokens?: number
  readonly autoPruneThresholdRatio?: number
  readonly autoKeepRecentSteps?: number
  readonly autoPruneKeepRecentSteps?: number
}

export interface ProviderScopedEventLike {
  readonly providerID?: string
  readonly model?: { readonly providerID?: string; readonly id?: string }
  readonly options?: Readonly<Record<string, unknown>>
}

export interface ContextHookEventLike extends ProviderScopedEventLike {
  readonly sessionID: string
  readonly options?: Record<string, unknown>
  messages: Array<Record<string, any>>
  system?: Array<SystemEntryLike>
}

export interface ContextHookApplyOptions extends Omit<ComputeStepWatermarkOptions, "mode" | "keepRecentSteps"> {
  readonly tailSignal?: string
  readonly allowAutoArm?: boolean
}

export interface ContextHookApplyResult {
  readonly applied: boolean
  readonly skipped: boolean
  readonly skipReason?: string
  readonly trigger: "explicit-armed" | "auto-watermark-65pct" | "steward-skipped" | "noop"
  readonly thinnedParts: number
  readonly thinnedPartsCount: number
  readonly anchorIndex: number
  readonly watermark: AssistantStepWatermark | null
  readonly pendingBlobsCount: number
  readonly elapsedMs: number
}

export interface ValveContextLedgerLike {
  readonly sessionID: string
  readonly mode: PruningMode
  readonly keepRecentSteps: number
  readonly watermark: AssistantStepWatermark
  readonly breadcrumbsByCallId: ReadonlyMap<string, FactBreadcrumb>
  readonly thinnedInputsByCallId: ReadonlyMap<string, unknown>
  readonly skillBreadcrumbsByName: ReadonlyMap<string, FactBreadcrumb>
  readonly manifest: { readonly renderedMarkdown: string }
}

export interface ValveContextHost {
  readonly blobStore: BlobStore
  getLedger(sessionID: string): ValveContextLedgerLike | null
  getAutoDefaults(): {
    readonly modelContextWindowTokens: number
    readonly autoPruneThresholdRatio: number
    readonly autoKeepRecentSteps: number
  }
  armValveInMemory(params: {
    readonly sessionID: string
    readonly keepRecentSteps: number
    readonly messages: readonly Record<string, any>[]
    readonly modelContextWindowTokens: number
    readonly autoPruneThresholdRatio: number
  }): ValveContextLedgerLike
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

export interface OnboardingEntryPutInput {
  readonly sessionID: string
  readonly key: string
  readonly value: string
}

export type InstructionsEntryPutFn = (input: OnboardingEntryPutInput) => Promise<void>

export interface PublishOnboardingEntryParams {
  readonly sessionID: string
  readonly key?: string
  readonly value: string
  readonly maxTokens?: number
}

export interface PublishOnboardingEntryResult {
  readonly published: boolean
  readonly key: string
  readonly value: string
  readonly tokens: number
  readonly truncated: boolean
  readonly reason?: "unchanged" | "empty"
}

export function thinInputShapePreserving(input: unknown): unknown {
  if (typeof input !== "object" || input === null) {
    return `[context-prune: input thinned (~${JSON.stringify(input)?.length ?? 0} chars)]`
  }
  if (Array.isArray(input)) return `[context-prune: array input thinned (${input.length} items)]`
  return Object.fromEntries(
    Object.entries(input).map(([key, value]) => {
      if (typeof value === "string") {
        const clipped =
          value.length <= FIELD_LIMIT
            ? value
            : `${value.slice(0, FIELD_LIMIT)}…[context-prune: ${value.length - FIELD_LIMIT} more chars]`
        return [key, clipped]
      }
      if (typeof value === "number" || typeof value === "boolean" || value === null || value === undefined) {
        return [key, value]
      }
      return [key, `[context-prune: ~${JSON.stringify(value)?.length ?? 0} chars]`]
    }),
  )
}

export const thinInput = thinInputShapePreserving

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

export function extractEventProviderID(event: { readonly providerID?: string; readonly model?: { readonly providerID?: string } }): string | undefined {
  const modelProvider = event.model?.providerID
  if (typeof modelProvider === "string" && modelProvider.trim().length > 0) return modelProvider
  return typeof event.providerID === "string" && event.providerID.trim().length > 0 ? event.providerID : undefined
}

const isStewardEvent = (event: ProviderScopedEventLike): boolean =>
  isStewardOwnedProvider(event.model?.providerID, event.options) || isStewardOwnedProvider(event.providerID, event.options)

function readSystemEntryText(entry: SystemEntryLike | undefined): string {
  if (typeof entry === "string") return entry
  return entry && typeof entry === "object" && typeof entry.text === "string" ? entry.text : ""
}

/** Appends or replaces a trailing system entry while keeping a host event.system[0] byte-identical for prompt-cache stability. */
export function appendOrReplaceTailSystemEntry(
  event: { system?: Array<SystemEntryLike> },
  markerPrefix: string,
  text: string,
): void {
  if (!Array.isArray(event.system)) {
    event.system = [{ type: "text", text }]
    return
  }
  if (event.system.length === 0) {
    event.system.push({ type: "text", text })
    return
  }
  const first = event.system[0]
  const nextEntry: SystemEntryLike = typeof first === "string" ? text : { type: "text", text }
  const firstText = readSystemEntryText(first)
  if (firstText === text) return
  if (markerPrefix.length > 0 && firstText.startsWith(markerPrefix)) {
    event.system[0] = nextEntry
    return
  }
  for (let i = 1; i < event.system.length; i++) {
    const entryText = readSystemEntryText(event.system[i])
    if (entryText === text || (markerPrefix.length > 0 && entryText.startsWith(markerPrefix))) {
      event.system[i] = nextEntry
      return
    }
  }
  event.system.push(nextEntry)
}

export function appendSubstrateSignalToSystemTail(
  event: ProviderScopedEventLike & { system?: Array<SystemEntryLike> },
  signalText: string,
): boolean {
  if (isStewardEvent(event)) return false
  appendOrReplaceTailSystemEntry(event, SIGNAL_PREFIX, signalText)
  return true
}

export function boundOnboardingValue(
  value: string,
  maxTokens = MAX_ONBOARDING_ENTRY_TOKENS,
): { readonly value: string; readonly tokens: number; readonly truncated: boolean } {
  if (typeof maxTokens !== "number" || !Number.isFinite(maxTokens) || Math.floor(maxTokens) < 1) {
    throw new RangeError(`maxTokens must be a positive finite number (received ${String(maxTokens)})`)
  }
  const budgetChars = Math.floor(maxTokens) * 4
  let bounded = value
  let truncated = false
  if (bounded.length > budgetChars) {
    const suffix = "\n...(truncated)"
    bounded = budgetChars > suffix.length ? `${bounded.slice(0, budgetChars - suffix.length)}${suffix}` : bounded.slice(0, budgetChars)
    truncated = true
  }
  while (Buffer.byteLength(bounded, "utf8") > MAX_INSTRUCTION_ENTRY_BYTES) {
    bounded = bounded.slice(0, Math.floor(bounded.length * 0.9))
    truncated = true
  }
  return { value: bounded, tokens: estimateTokens(bounded), truncated }
}

export async function publishOnboardingEntry(
  putFn: InstructionsEntryPutFn,
  params: PublishOnboardingEntryParams,
  dedupCache?: Map<string, string>,
): Promise<PublishOnboardingEntryResult> {
  const key = params.key ?? SUBSTRATE_ONBOARDING_ENTRY_KEY
  if (!VALID_INSTRUCTION_ENTRY_KEY_RE.test(key)) {
    throw new RangeError(`Invalid instructions.entry key "${key}": must match ${VALID_INSTRUCTION_ENTRY_KEY_RE.source}`)
  }
  const trimmed = params.value.trim()
  if (trimmed.length === 0) return { published: false, key, value: "", tokens: 0, truncated: false, reason: "empty" }
  const bounded = boundOnboardingValue(trimmed, params.maxTokens ?? MAX_ONBOARDING_ENTRY_TOKENS)
  const cacheKey = `${params.sessionID}\0${key}`
  if (dedupCache && dedupCache.get(cacheKey) === bounded.value) {
    return { published: false, key, ...bounded, reason: "unchanged" }
  }
  await putFn({ sessionID: params.sessionID, key, value: bounded.value })
  dedupCache?.set(cacheKey, bounded.value)
  return { published: true, key, ...bounded }
}

export function createOnboardingPublisher(putFn: InstructionsEntryPutFn) {
  const cache = new Map<string, string>()
  return {
    publish: (params: PublishOnboardingEntryParams) => publishOnboardingEntry(putFn, params, cache),
    clearSession: (sessionID: string) => {
      for (const k of cache.keys()) if (k.startsWith(`${sessionID}\0`)) cache.delete(k)
    },
  }
}

export function shouldYieldCompaction(event: CompactionHookEventLike): CompactionYieldDecision {
  if (event.result !== undefined) return { yielded: true, reason: "existing_result" }
  if (isStewardEvent(event)) return { yielded: true, reason: "steward_owned_provider" }
  return { yielded: false }
}

export function applyCompactionYieldGuard<T>(
  event: CompactionHookEventLike,
  populate: () => T,
): { readonly yielded: true; readonly reason: "existing_result" | "steward_owned_provider" } | { readonly yielded: false; readonly value: T } {
  const decision = shouldYieldCompaction(event)
  return decision.yielded ? { yielded: true, reason: decision.reason! } : { yielded: false, value: populate() }
}

export const isUserMessage = (msg: Record<string, any>): boolean => msg.type === "user" || msg.role === "user" || msg.kind === "user"
export const isAssistantMessage = (msg: Record<string, any>): boolean => msg.type === "assistant" || msg.role === "assistant" || msg.kind === "assistant"
export const isCompactionMessage = (msg: Record<string, any>): boolean =>
  msg.type === "compaction" ||
  msg.kind === "compaction" ||
  (Array.isArray(msg.content) && msg.content.some((p: any) => p && typeof p === "object" && p.type === "compaction"))

function measureValueChars(val: unknown): number {
  if (typeof val === "string") return val.length
  if (typeof val === "number" || typeof val === "boolean") return 8
  if (!val || typeof val !== "object") return 0
  let sum = 0
  if (Array.isArray(val)) for (let i = 0; i < val.length; i++) sum += measureValueChars(val[i])
  else for (const [k, v] of Object.entries(val)) sum += k.length + measureValueChars(v)
  return sum
}

function sumTextItems(items: unknown): number {
  if (!Array.isArray(items)) return 0
  let sum = 0
  for (let i = 0; i < items.length; i++) if (items[i] && typeof items[i].text === "string") sum += items[i].text.length
  return sum
}

export function measureMessagesChars(messages: readonly Record<string, any>[], startIndex = 0): number {
  let total = 0
  for (let i = startIndex; i < messages.length; i++) {
    const m = messages[i]
    if (!m || typeof m !== "object") continue
    if (typeof m.text === "string") total += m.text.length
    if (typeof m.content === "string") total += m.content.length
    total += sumTextItems(m.skills)
    const parts = Array.isArray(m.content) ? m.content : Array.isArray(m.parts) ? m.parts : null
    if (!parts) continue
    for (let j = 0; j < parts.length; j++) {
      const p = parts[j]
      if (!p || typeof p !== "object") continue
      if (typeof p.text === "string") total += p.text.length
      if (typeof p.output === "string") total += p.output.length
      if (p.type === "tool" && p.state && typeof p.state === "object") {
        if (p.state.input !== undefined) total += measureValueChars(p.state.input)
        if (typeof p.state.output === "string") total += p.state.output.length
        total += sumTextItems(p.state.content)
      } else if (p.type === "tool-call" && p.input !== undefined) {
        total += measureValueChars(p.input)
      } else if (p.type === "tool-result" && p.result !== undefined) {
        if (typeof p.result === "string") total += p.result.length
        else if (p.result && typeof p.result === "object") {
          if (typeof p.result.value === "string") total += p.result.value.length
          total += sumTextItems(p.result.content)
        }
      }
    }
  }
  return total
}

export function computeStepWatermark(messages: readonly Record<string, any>[], options: ComputeStepWatermarkOptions = {}): AssistantStepWatermark {
  let lastCompactionIndex = -1
  for (let i = 0; i < messages.length; i++) if (isCompactionMessage(messages[i]!)) lastCompactionIndex = i
  const activeStartIndex = lastCompactionIndex >= 0 ? lastCompactionIndex + 1 : 0
  let lastUserIndex = -1
  const assistantIndices: number[] = []
  for (let i = activeStartIndex; i < messages.length; i++) {
    const m = messages[i]!
    if (isUserMessage(m)) lastUserIndex = i
    else if (isAssistantMessage(m)) assistantIndices.push(i)
  }

  const totalActiveChars = measureMessagesChars(messages, activeStartIndex)
  const estimatedInputTokensBefore = Math.ceil(totalActiveChars / 4)
  const assistantStepsTotal = assistantIndices.length
  const assistantStepsAfterLastUser = assistantIndices.filter((idx) => idx > lastUserIndex).length
  const hasAutoParams = options.modelContextWindowTokens !== undefined || options.autoPruneThresholdRatio !== undefined
  const isAutoMode =
    options.mode === "auto" ||
    (options.mode === undefined && hasAutoParams) ||
    (options.mode === "step-window" && options.keepRecentSteps === undefined && hasAutoParams)
  const effectiveMode: PruningMode = options.mode === "auto" || options.mode === undefined ? "step-window" : options.mode
  const defaultK = isAutoMode
    ? (options.autoKeepRecentSteps ?? options.autoPruneKeepRecentSteps ?? DEFAULT_AUTO_KEEP_RECENT_STEPS)
    : DEFAULT_KEEP_RECENT_STEPS
  const keepRecentSteps = Math.max(1, options.keepRecentSteps ?? defaultK)

  let anchorIndex = activeStartIndex
  let anchorReason: WatermarkAnchorReason = "no-op"
  let autoActivated = false
  const stepWindowIndex = () => assistantIndices[assistantStepsTotal - keepRecentSteps]!

  if (isAutoMode) {
    const threshold = Math.floor(
      (options.modelContextWindowTokens ?? DEFAULT_MODEL_CONTEXT_WINDOW_TOKENS) *
        (options.autoPruneThresholdRatio ?? DEFAULT_AUTO_PRUNE_THRESHOLD_RATIO),
    )
    if (estimatedInputTokensBefore > threshold && assistantStepsTotal > keepRecentSteps) {
      anchorIndex = stepWindowIndex()
      anchorReason = "auto-threshold-step-window"
      autoActivated = true
    }
  } else if (effectiveMode === "step-window" && assistantStepsTotal > keepRecentSteps) {
    anchorIndex = stepWindowIndex()
    anchorReason = "step-window"
  } else if (effectiveMode === "recent") {
    if (lastUserIndex <= activeStartIndex && assistantStepsAfterLastUser > keepRecentSteps) {
      anchorIndex = stepWindowIndex()
      anchorReason = "recent-step-fallback"
    } else if (lastUserIndex > activeStartIndex) {
      anchorIndex = lastUserIndex
      anchorReason = "recent-user-prompt"
    }
  } else if (effectiveMode === "initial" || effectiveMode === "all") {
    if (lastUserIndex > activeStartIndex) {
      anchorIndex = lastUserIndex
      anchorReason = "initial-history"
    } else if (assistantStepsTotal > keepRecentSteps) {
      anchorIndex = stepWindowIndex()
      anchorReason = "initial-history"
    }
  }

  const anchorMessageID =
    anchorIndex > activeStartIndex && anchorIndex < messages.length ? ((messages[anchorIndex]?.id as string | undefined) ?? null) : null
  const assistantStepsThinned = assistantIndices.filter((idx) => idx < anchorIndex).length
  return {
    mode: effectiveMode, keepRecentSteps, activeStartIndex, anchorMessageID, anchorIndex, anchorReason,
    lastUserIndex, lastCompactionIndex, assistantStepsTotal, assistantStepsAfterLastUser,
    assistantStepsKept: assistantStepsTotal - assistantStepsThinned, assistantStepsThinned,
    estimatedInputTokensBefore, totalActiveChars, autoActivated,
  }
}

const isValveContextHost = (value: unknown): value is ValveContextHost =>
  value !== null && typeof value === "object" && typeof (value as ValveContextHost).getLedger === "function" && typeof (value as ValveContextHost).armValveInMemory === "function"

export function applyContextHookInMemory(
  event: ContextHookEventLike,
  valveOrLedger?: ValveContextHost | ValveContextLedgerLike | null,
  options?: ContextHookApplyOptions,
): ContextHookApplyResult {
  const t0 = performance.now()
  const host = isValveContextHost(valveOrLedger) ? valveOrLedger : null
  const blobStore = host ? host.blobStore : new BlobStore()
  const finish = (
    trigger: ContextHookApplyResult["trigger"],
    applied: boolean,
    thinnedParts: number,
    anchorIndex: number,
    watermark: AssistantStepWatermark | null,
    skipReason?: string,
  ): ContextHookApplyResult => ({
    applied, skipped: trigger === "steward-skipped", ...(skipReason ? { skipReason } : {}), trigger,
    thinnedParts, thinnedPartsCount: thinnedParts, anchorIndex, watermark,
    pendingBlobsCount: trigger === "steward-skipped" ? 0 : blobStore.getPendingBlobs().length,
    elapsedMs: performance.now() - t0,
  })

  if (isStewardEvent(event)) {
    return finish("steward-skipped", false, 0, 0, null, `steward_owned_provider:${extractEventProviderID(event) ?? "nativeHarnessCustody"}`)
  }

  const defaults = host
    ? host.getAutoDefaults()
    : { modelContextWindowTokens: DEFAULT_MODEL_CONTEXT_WINDOW_TOKENS, autoPruneThresholdRatio: DEFAULT_AUTO_PRUNE_THRESHOLD_RATIO, autoKeepRecentSteps: DEFAULT_AUTO_KEEP_RECENT_STEPS }
  const windowTokens = options?.modelContextWindowTokens ?? defaults.modelContextWindowTokens
  const thresholdRatio = options?.autoPruneThresholdRatio ?? defaults.autoPruneThresholdRatio
  const autoK = options?.autoKeepRecentSteps ?? options?.autoPruneKeepRecentSteps ?? defaults.autoKeepRecentSteps

  const allowAutoArm = options?.allowAutoArm ?? true
  let ledger: ValveContextLedgerLike | null = host ? host.getLedger(event.sessionID) : (valveOrLedger as ValveContextLedgerLike | null) ?? null
  let trigger: "explicit-armed" | "auto-watermark-65pct" | "noop" = ledger ? "explicit-armed" : "noop"
  if (!ledger || (allowAutoArm && host !== null && event.messages.length > ledger.watermark.anchorIndex + ledger.keepRecentSteps + 4)) {
    const candidate = computeStepWatermark(event.messages, {
      mode: "auto", modelContextWindowTokens: windowTokens, autoPruneThresholdRatio: thresholdRatio, autoKeepRecentSteps: autoK,
    })
    if (allowAutoArm && candidate.autoActivated && candidate.anchorIndex > (ledger ? ledger.watermark.anchorIndex : candidate.activeStartIndex) && host) {
      ledger = host.armValveInMemory({ sessionID: event.sessionID, keepRecentSteps: autoK, messages: event.messages, modelContextWindowTokens: windowTokens, autoPruneThresholdRatio: thresholdRatio })
      trigger = "auto-watermark-65pct"
    } else if (!ledger) {
      if (options?.tailSignal) appendSubstrateSignalToSystemTail(event, options.tailSignal)
      return finish("noop", false, 0, 0, candidate)
    }
  }

  const activeLedger = ledger!
  const messages = event.messages
  let boundary = -1
  if (activeLedger.watermark.anchorMessageID !== null) {
    boundary = messages.findIndex((m) => m.id === activeLedger.watermark.anchorMessageID)
  } else if (
    activeLedger.mode === "step-window" ||
    activeLedger.watermark.anchorReason === "recent-step-fallback" ||
    activeLedger.watermark.anchorReason === "auto-threshold-step-window"
  ) {
    boundary = computeStepWatermark(messages, { mode: activeLedger.mode, keepRecentSteps: activeLedger.keepRecentSteps }).anchorIndex
  } else if (activeLedger.mode === "initial" || activeLedger.mode === "all") {
    boundary = messages.findLastIndex((m) => isUserMessage(m))
  }

  if (boundary <= 0) {
    if (options?.tailSignal) appendSubstrateSignalToSystemTail(event, options.tailSignal)
    return finish("noop", false, 0, 0, activeLedger.watermark)
  }

  appendOrReplaceTailSystemEntry(event, MANIFEST_PREFIX, activeLedger.manifest.renderedMarkdown)
  if (options?.tailSignal) appendSubstrateSignalToSystemTail(event, options.tailSignal)

  let thinnedParts = 0
  const startIdx = activeLedger.watermark.activeStartIndex < boundary ? activeLedger.watermark.activeStartIndex : 0
  for (let i = startIdx; i < boundary; i++) {
    const message = messages[i]
    if (!message || !Array.isArray(message.content)) continue
    for (const part of message.content) {
      if (typeof part !== "object" || part === null || part.providerExecuted === true || part.executed === true) continue
      const callId = String(part.id ?? "")
      const name = String(part.name ?? "")
      if (part.type === "tool") {
        const state = part.state
        if (!state || typeof state !== "object") continue
        if (!KEEP_INPUT.has(name) && state.input !== undefined) {
          state.input = activeLedger.thinnedInputsByCallId.get(callId) ?? thinInputShapePreserving(state.input)
        }
        const bc = state.status === "completed" && Array.isArray(state.content) ? activeLedger.breadcrumbsByCallId.get(callId) : undefined
        if (bc) {
          state.content = [{ type: "text", text: bc.rendered }]
          thinnedParts += 1
        }
      } else if (part.type === "tool-call") {
        if (!KEEP_INPUT.has(name)) part.input = activeLedger.thinnedInputsByCallId.get(callId) ?? thinInputShapePreserving(part.input)
      } else if (part.type === "tool-result") {
        const bc = activeLedger.breadcrumbsByCallId.get(callId)
        if (bc) {
          part.result = { type: "text", value: bc.rendered }
          thinnedParts += 1
        }
      } else if (part.type === "text" && typeof part.text === "string" && part.text.includes("<skill_content")) {
        part.text = part.text.replace(SKILL_TAG_RE, (blob: string) => {
          const skillName = SKILL_NAME_RE.exec(blob)?.[1] ?? "unknown"
          const cached = activeLedger.skillBreadcrumbsByName.get(skillName)
          if (cached) return cached.rendered
          const { sha256 } = blobStore.sinkDeferred(blob)
          return formatFactBreadcrumb({
            callId: `inline_skill_${skillName}`, messageId: String(message.id ?? ""), tool: "skill", target: skillName,
            lineRange: null, originalChars: blob.length, blobSha256: sha256,
            summary: "Rules active in WorkingMemoryManifest", status: ACTIVE_SKILL_BREADCRUMB_STATUS,
          }).rendered
        })
      }
    }
  }
  return finish(trigger, true, thinnedParts, boundary, activeLedger.watermark)
}

export function cloneMessagesForHook(messages: readonly Record<string, any>[]): Array<Record<string, any>> {
  return messages.map((m) =>
    !Array.isArray(m.content)
      ? { ...m }
      : {
          ...m,
          content: m.content.map((p: any) =>
            p && typeof p === "object" && p.type === "tool" && p.state
              ? { ...p, state: { ...p.state, content: Array.isArray(p.state.content) ? [...p.state.content] : p.state.content } }
              : p && typeof p === "object" ? { ...p } : p,
          ),
        },
  )
}
