// PROTOTYPE: evidential spike — not production code

import { createHash } from "node:crypto"

export const STEWARD_OWNED_PROVIDERS = new Set([
  "devin-native",
  "antigravity-native",
  "devin",
  "antigravity",
])

export const NATIVE_CONSUMED_KEY = "nd-consumed"
export const SUBSTRATE_ONBOARDING_ENTRY_KEY = "substrate.onboarding"
export const MAX_ONBOARDING_ENTRY_TOKENS = 600

export interface HookSystemPart {
  readonly text: string
}

export interface HookMessage {
  readonly id: string
  readonly role: "system" | "user" | "assistant"
  readonly content: string
}

export interface ContextHookEvent {
  readonly sessionID: string
  readonly agent: string
  readonly providerID: string
  readonly model: { readonly id: string; readonly providerID: string }
  readonly system: HookSystemPart[]
  readonly messages: HookMessage[]
  readonly options: Record<string, unknown>
}

export interface CompactionHookEvent {
  readonly sessionID: string
  readonly providerID: string
  readonly messages: readonly HookMessage[]
  result?: {
    readonly summary: string
    readonly metadata?: Record<string, unknown>
  }
}

export interface InstructionsEntryStore {
  readonly entries: Map<string, string>
  put(key: string, value: string): void
  get(key: string): string | undefined
  remove(key: string): void
}

export interface OnboardingCard {
  readonly specRef: string
  readonly reqIds: readonly string[]
  readonly adrIds: readonly string[]
  readonly writeLease: readonly string[]
  readonly kbPatternHint?: string
  readonly pinDriftWarning?: string
}

export interface HookRuntimeState {
  readonly instructions: InstructionsEntryStore
  readonly activeTaskBySession: Map<string, OnboardingCard>
  readonly preSyncedCompactionBySession: Map<string, string>
}

export interface HookCoexistenceReport {
  readonly totalTurns: number
  readonly p95ContextMs: number
  readonly maxContextMs: number
  readonly systemPrefixByteIdenticalAllTurns: boolean
  readonly nativeConsumedHashPreserved: boolean
  readonly stewardSkippedZeroMutations: boolean
  readonly onboardingEntryTokens: number
  readonly onboardingEntryWithinCap: boolean
  readonly compactionYieldedWhenResultPresent: boolean
  readonly compactionPopulatedWhenResultAbsent: boolean
}

export function createInstructionsEntryStore(): InstructionsEntryStore {
  const entries = new Map<string, string>()
  return {
    entries,
    put(key: string, value: string) {
      entries.set(key, value)
    },
    get(key: string) {
      return entries.get(key)
    },
    remove(key: string) {
      entries.delete(key)
    },
  }
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex")
}

export function estimateTokens(text: string): number {
  return text ? Math.ceil(text.length / 4) : 0
}

export function formatBoundedOnboardingEntry(card: OnboardingCard, maxTokens = MAX_ONBOARDING_ENTRY_TOKENS): string {
  const lines = [
    `[substrate.l2] spec=${card.specRef} req=${card.reqIds.join(",")} adr=${card.adrIds.join(",")}`,
    `write_lease=[${card.writeLease.join(", ")}]`,
  ]
  if (card.kbPatternHint) {
    lines.push(`kb_error_pattern: ${card.kbPatternHint}`)
  }
  if (card.pinDriftWarning) {
    lines.push(`pin_drift: ${card.pinDriftWarning}`)
  }
  let text = lines.join("\n")
  const maxChars = maxTokens * 4
  if (text.length > maxChars) {
    text = `${text.slice(0, Math.max(0, maxChars - 16))}\n...(truncated)`
  }
  return text
}

/**
 * Cache-safe, provider-scoped context hook:
 * - Never mutates `event.system[0]` or `event.messages`.
 * - Skips Steward-owned providers completely (`devin-native`, `antigravity-native`, `devin`, `antigravity`).
 * - Writes L2/L3 task-intent pointers strictly via `instructions.entry.put("substrate.onboarding", ...)`.
 */
export function runContextHook(event: ContextHookEvent, state: HookRuntimeState): { skipped: boolean; reason?: string } {
  const provider = event.model?.providerID ?? event.providerID
  if (STEWARD_OWNED_PROVIDERS.has(provider)) {
    return { skipped: true, reason: `steward_owned_provider:${provider}` }
  }
  const card = state.activeTaskBySession.get(event.sessionID)
  if (!card) {
    return { skipped: true, reason: "no_active_task_card" }
  }
  const rendered = formatBoundedOnboardingEntry(card, MAX_ONBOARDING_ENTRY_TOKENS)
  if (state.instructions.get(SUBSTRATE_ONBOARDING_ENTRY_KEY) !== rendered) {
    state.instructions.put(SUBSTRATE_ONBOARDING_ENTRY_KEY, rendered)
  }
  return { skipped: false }
}

/**
 * Compaction hook that yields whenever an upstream/Steward plugin already populated `event.result`,
 * and otherwise supplies deterministic pre-synced continuity without writing to disk.
 */
export function runCompactionHook(event: CompactionHookEvent, state: HookRuntimeState): { yielded: boolean } {
  if (event.result !== undefined) {
    return { yielded: true }
  }
  const cachedSummary = state.preSyncedCompactionBySession.get(event.sessionID)
  if (!cachedSummary) {
    return { yielded: false }
  }
  event.result = {
    summary: cachedSummary,
    metadata: { source: "hivemind-substrate", mode: "pre-synced-readonly" },
  }
  return { yielded: false }
}

export function runHookCoexistenceBenchmark(): HookCoexistenceReport {
  const instructions = createInstructionsEntryStore()
  const state: HookRuntimeState = {
    instructions,
    activeTaskBySession: new Map([
      [
        "ses_primary_1",
        {
          specRef: ".planning/SPEC.md#VS-3",
          reqIds: ["REQ-INTEL-01", "REQ-HOOK-02"],
          adrIds: ["ADR-005", "ADR-006"],
          writeLease: ["src/intel/*.ts", "test/intel.test.ts"],
          kbPatternHint: "Check worktree_tree_sha before marking closeout receipt passed.",
          pinDriftWarning: "opencode-v2 ref moved from 2.0.32 -> 2.4.4",
        },
      ],
    ]),
    preSyncedCompactionBySession: new Map([
      ["ses_primary_1", "## Substrate Continuity\nActive goal: VS-3 intel.* verification."],
    ]),
  }

  const immutableSystemPrefix = "You are OpenCode Orchestrator. Follow AGENTS.md invariants."
  const systemHashes: string[] = []
  const contextDurationsMs: number[] = []

  // 5 simulated primary OpenCode turns
  for (let turn = 1; turn <= 5; turn++) {
    if (turn === 3) {
      state.activeTaskBySession.set("ses_primary_1", {
        specRef: ".planning/SPEC.md#VS-4",
        reqIds: ["REQ-GOV-01", "REQ-CLOSEOUT-02"],
        adrIds: ["ADR-005"],
        writeLease: ["src/gov/*.ts"],
        kbPatternHint: "Avoid event.system[0] unshift to preserve Anthropic/OpenAI prefix cache.",
      })
    }
    const event: ContextHookEvent = {
      sessionID: "ses_primary_1",
      agent: "orchestrator",
      providerID: "openai",
      model: { id: "gpt-6.2-sol", providerID: "openai" },
      system: [{ text: immutableSystemPrefix }],
      messages: [{ id: `msg_${turn}`, role: "user", content: `Turn ${turn} request` }],
      options: {},
    }
    const t0 = performance.now()
    runContextHook(event, state)
    contextDurationsMs.push(performance.now() - t0)
    systemHashes.push(sha256(event.system[0].text))
  }

  // Steward-owned provider turns (devin-native, antigravity-native, devin, antigravity)
  let stewardSkippedZeroMutations = true
  let nativeConsumedHashPreserved = true
  for (const provider of ["devin-native", "antigravity-native", "devin", "antigravity"]) {
    const initialStamp = JSON.stringify({ v: 1, provider, rows: [{ id: "msg_1", kind: "user", text: "go" }] })
    const initialStampHash = sha256(initialStamp)
    const initialSystemText = "Steward canonical wire prompt"
    const stewardEvent: ContextHookEvent = {
      sessionID: `ses_${provider}`,
      agent: "build",
      providerID: provider,
      model: { id: "swe-2-high", providerID: provider },
      system: [{ text: initialSystemText }],
      messages: [{ id: "msg_1", role: "user", content: "go" }],
      options: { [NATIVE_CONSUMED_KEY]: initialStamp },
    }
    const t0 = performance.now()
    const res = runContextHook(stewardEvent, state)
    contextDurationsMs.push(performance.now() - t0)
    const afterHash = sha256(String(stewardEvent.options[NATIVE_CONSUMED_KEY]))
    if (afterHash !== initialStampHash) nativeConsumedHashPreserved = false
    if (!res.skipped || stewardEvent.system[0].text !== initialSystemText || stewardEvent.messages.length !== 1) {
      stewardSkippedZeroMutations = false
    }
  }

  const onboardingText = state.instructions.get(SUBSTRATE_ONBOARDING_ENTRY_KEY) ?? ""
  const onboardingEntryTokens = estimateTokens(onboardingText)

  // Compaction coexistence checks
  const stewardCompactionEvent: CompactionHookEvent = {
    sessionID: "ses_devin_1",
    providerID: "devin-native",
    messages: [],
    result: { summary: "Steward bound checkpoint", metadata: { source: "native-delegation" } },
  }
  const yieldCheck = runCompactionHook(stewardCompactionEvent, state)
  const compactionYieldedWhenResultPresent =
    yieldCheck.yielded && stewardCompactionEvent.result?.summary === "Steward bound checkpoint"

  const primaryCompactionEvent: CompactionHookEvent = {
    sessionID: "ses_primary_1",
    providerID: "openai",
    messages: [],
  }
  const primaryCheck = runCompactionHook(primaryCompactionEvent, state)
  const compactionPopulatedWhenResultAbsent =
    !primaryCheck.yielded &&
    typeof primaryCompactionEvent.result?.summary === "string" &&
    primaryCompactionEvent.result.summary.includes("Substrate Continuity")

  const sorted = [...contextDurationsMs].sort((a, b) => a - b)
  const p95Idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)
  const baselineHash = sha256(immutableSystemPrefix)

  return {
    totalTurns: contextDurationsMs.length,
    p95ContextMs: Number(sorted[p95Idx].toFixed(4)),
    maxContextMs: Number(sorted[sorted.length - 1].toFixed(4)),
    systemPrefixByteIdenticalAllTurns: systemHashes.every((h) => h === baselineHash),
    nativeConsumedHashPreserved,
    stewardSkippedZeroMutations,
    onboardingEntryTokens,
    onboardingEntryWithinCap: onboardingEntryTokens > 0 && onboardingEntryTokens <= MAX_ONBOARDING_ENTRY_TOKENS,
    compactionYieldedWhenResultPresent,
    compactionPopulatedWhenResultAbsent,
  }
}
