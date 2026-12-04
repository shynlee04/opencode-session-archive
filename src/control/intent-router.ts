import { basename } from "node:path"
import type {
  AgentRunSummary,
  HandoffPacket,
  HarnessId,
  HarnessReadiness,
  IntentRouteResult,
  RegistryHarnessEntry,
  ResolvedIntentTarget,
} from "../rpc.ts"

export const MAX_HANDOFF_TOKEN_BUDGET = 1200

export interface IntentRoutingContext {
  readonly agents: readonly AgentRunSummary[]
  readonly harnesses: readonly RegistryHarnessEntry[]
  readonly goal?: string
  readonly checksFresh?: boolean
}

export interface BuildHandoffPacketInput {
  readonly targetHarnessId: HarnessId
  readonly targetHarnessLabel: string
  readonly goal: string
  readonly agents: readonly AgentRunSummary[]
  readonly checksFresh: boolean
  readonly confirmed?: boolean
  readonly maxTokenBudget?: number
}

const GENERIC_TOKENS = new Set([
  "acp", "cli", "agent", "agents", "runner", "worker", "code", "build", "fast",
  "local", "the", "app", "ai", "dev", "run", "test", "tests", "review", "diff",
  "diffs", "auth", "check", "checks", "hand", "off", "handoff", "switch",
  "transfer", "move", "pause", "stop", "cancel", "halt", "interrupt", "abort",
  "ask", "tell", "steer", "have", "get", "fix", "focus", "inspect", "verify",
  "audit", "debug", "this", "that", "with", "from", "into", "what", "still",
  "broken", "thing", "current", "context", "impacted", "summarize", "work", "now",
])

const HANDOFF_VERB_RE =
  /\b(hand(?:\s+\w+){0,2}\s*off|handoff|switch(?:\s+to)?|transfer(?:\s+\w+){0,2}\s+to|transfer|move(?:\s+\w+){0,2}\s+to)\b/i
const CANCEL_VERB_RE = /\b(pause|stop|cancel|halt|interrupt|abort)\b/i
const STEER_VERB_RE =
  /\b(ask|tell|steer|have|get|review|run|check|fix|focus|inspect|verify|test|audit|debug|implement|update|refactor|summarize|explain)\b/i

interface CandidateAlias {
  readonly phrase: string
  readonly tier: 3 | 2
}

interface ResolvedCandidate {
  readonly agentId: string
  readonly sessionId?: string
  readonly harness: HarnessId
  readonly label: string
  readonly agent?: AgentRunSummary
  readonly registryEntry?: RegistryHarnessEntry
  readonly aliases: readonly CandidateAlias[]
}

type DynamicResolution =
  | { readonly kind: "matched"; readonly candidate: ResolvedCandidate }
  | { readonly kind: "ambiguous"; readonly candidates: readonly ResolvedCandidate[] }
  | null

const estimateCharTokens = (text: string): number => (text.length === 0 ? 0 : Math.ceil(text.length / 4))
export const normalizeHarnessKey = (raw: string): string => raw.trim().toLowerCase().replace(/-acp$/i, "")
const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

function addAlias(map: Map<string, 3 | 2>, rawPhrase: string | null | undefined, tier: 3 | 2): void {
  if (!rawPhrase) return
  const normalized = rawPhrase.trim().toLowerCase().replace(/\s+/g, " ")
  if (normalized.length < 2) return
  if (!normalized.includes(" ") && !normalized.includes("-") && GENERIC_TOKENS.has(normalized)) return
  const prev = map.get(normalized)
  if (!prev || tier > prev) map.set(normalized, tier)
}

function addDerivedWordAliases(map: Map<string, 3 | 2>, source: string | null | undefined): void {
  if (!source) return
  const lower = source.trim().toLowerCase()
  const strippedAcp = lower.replace(/-acp$/i, "")
  if (strippedAcp !== lower && strippedAcp.length >= 3) addAlias(map, strippedAcp, 2)

  const words = lower.split(/[\s/]+/).filter(Boolean)
  if (words.length >= 2) {
    const nonGeneric = words.filter((word) => word.length >= 3 && !GENERIC_TOKENS.has(word))
    if (nonGeneric.length === 1) addAlias(map, nonGeneric[0], 2)
  }
}

function populateAgentAliases(map: Map<string, 3 | 2>, agent: AgentRunSummary): void {
  for (const [value, tier] of [
    [agent.id, 3],
    [agent.harness, 3],
    [agent.name, 3],
    [agent.harnessLabel, 2],
  ] as const) {
    addAlias(map, value, tier)
    addDerivedWordAliases(map, value)
  }
}

function populateRegistryAliases(map: Map<string, 3 | 2>, entry: RegistryHarnessEntry): void {
  addAlias(map, entry.id, 3)
  addAlias(map, entry.name, 3)
  addDerivedWordAliases(map, entry.id)
  addDerivedWordAliases(map, entry.name)
  if (entry.localCliPath) {
    const cliBase = basename(entry.localCliPath).replace(/\.exe$/i, "")
    if (cliBase.length >= 3) addAlias(map, cliBase, 2)
  }
}

function buildDynamicCandidates(
  agents: readonly AgentRunSummary[],
  harnesses: readonly RegistryHarnessEntry[],
): readonly ResolvedCandidate[] {
  const registryByKey = new Map<string, RegistryHarnessEntry>()
  for (const entry of harnesses) registryByKey.set(normalizeHarnessKey(entry.id), entry)

  const matchedKeys = new Set<string>()
  const candidates: ResolvedCandidate[] = []

  for (const agent of agents) {
    const harnessKey = normalizeHarnessKey(agent.harness || agent.id)
    const registryEntry = registryByKey.get(harnessKey)
    if (registryEntry) matchedKeys.add(harnessKey)

    const aliases = new Map<string, 3 | 2>()
    populateAgentAliases(aliases, agent)
    if (registryEntry) populateRegistryAliases(aliases, registryEntry)

    candidates.push({
      agentId: agent.id,
      sessionId: agent.sessionId,
      harness: agent.harness || registryEntry?.id || agent.id,
      label: agent.name || registryEntry?.name || agent.id,
      agent,
      registryEntry,
      aliases: Array.from(aliases.entries(), ([phrase, tier]) => ({ phrase, tier })),
    })
  }

  for (const entry of harnesses) {
    if (matchedKeys.has(normalizeHarnessKey(entry.id))) continue
    const aliases = new Map<string, 3 | 2>()
    populateRegistryAliases(aliases, entry)
    candidates.push({
      agentId: entry.id,
      harness: entry.id,
      label: entry.name,
      registryEntry: entry,
      aliases: Array.from(aliases.entries(), ([phrase, tier]) => ({ phrase, tier })),
    })
  }

  return candidates
}

function matchBoundary(inputLower: string, phrase: string): boolean {
  const escaped = escapeRegExp(phrase).replace(/ /g, "\\s+")
  return new RegExp(`(?<![a-z0-9-])${escaped}(?![a-z0-9-])`, "i").test(inputLower)
}

function scoreCandidate(
  inputLower: string,
  inputTokens: readonly string[],
  candidate: ResolvedCandidate,
): { readonly tier: number; readonly length: number } | null {
  let best: { tier: number; length: number } | null = null
  for (const alias of candidate.aliases) {
    if (matchBoundary(inputLower, alias.phrase)) {
      if (!best || alias.tier > best.tier || (alias.tier === best.tier && alias.phrase.length > best.length)) {
        best = { tier: alias.tier, length: alias.phrase.length }
      }
    }
  }
  if (best) return best

  for (const token of inputTokens) {
    if (token.length < 4 || GENERIC_TOKENS.has(token)) continue
    for (const alias of candidate.aliases) {
      if (alias.phrase.startsWith(`${token}-`) || alias.phrase.startsWith(`${token} `)) {
        if (!best || token.length > best.length) best = { tier: 1, length: token.length }
      }
    }
  }
  return best
}

export function resolveDynamicTarget(
  input: string,
  agents: readonly AgentRunSummary[],
  harnesses: readonly RegistryHarnessEntry[],
): DynamicResolution {
  const inputLower = input.trim().toLowerCase()
  if (!inputLower) return null

  const inputTokens = inputLower.split(/[^a-z0-9-]+/).map((t) => t.trim()).filter(Boolean)
  const scored: Array<{ candidate: ResolvedCandidate; tier: number; length: number; isActive: number }> = []

  for (const candidate of buildDynamicCandidates(agents, harnesses)) {
    const score = scoreCandidate(inputLower, inputTokens, candidate)
    if (score) {
      scored.push({ candidate, tier: score.tier, length: score.length, isActive: candidate.agent ? 1 : 0 })
    }
  }
  if (scored.length === 0) return null

  scored.sort((a, b) => b.tier - a.tier || b.length - a.length || b.isActive - a.isActive)
  const top = scored[0]!
  const tied = scored.filter((s) => s.tier === top.tier && s.length === top.length && s.isActive === top.isActive)
  if (tied.length > 1) return { kind: "ambiguous", candidates: tied.map((s) => s.candidate) }
  return { kind: "matched", candidate: top.candidate }
}

function toResolvedTarget(candidate: ResolvedCandidate, readiness: HarnessReadiness): ResolvedIntentTarget {
  return {
    id: candidate.registryEntry?.id ?? candidate.agentId,
    name: candidate.label,
    harness: candidate.harness,
    readiness,
    quarantined: candidate.registryEntry?.quarantined ?? false,
    quarantineReason: candidate.registryEntry?.quarantineReason ?? null,
    installCommand: candidate.registryEntry?.installCommand,
    integrityVerdict: candidate.registryEntry?.integrityVerdict,
    authModes: candidate.registryEntry?.authModes,
  }
}

function buildDynamicSuggestions(context: IntentRoutingContext): readonly string[] {
  const active = context.agents.filter((a) => a.status !== "Blocked")
  const nonLead = active.filter((a) => a.role.toLowerCase() !== "lead")
  const primary = nonLead[0] ?? active[0]
  const secondary = nonLead[1] ?? active.find((a) => a.id !== primary?.id)
  const readyHarness = context.harnesses.find(
    (entry) => !entry.quarantined && entry.readiness === "Ready" && entry.name !== primary?.name,
  )

  const suggestions: string[] = []
  if (primary) suggestions.push(`Ask ${primary.name} to review recent changes and run impacted tests`)
  if (readyHarness) suggestions.push(`Hand this off to ${readyHarness.name} with current context`)
  else if (secondary) suggestions.push(`Hand this off to ${secondary.name} with current context`)
  if (secondary) suggestions.push(`Pause ${secondary.name} and summarize what's still broken`)

  return suggestions.length > 0
    ? suggestions
    : ["Name an active agent from 1:Agents or a ready harness from 4:Harnesses"]
}

function checkTargetAvailability(
  candidate: ResolvedCandidate,
  input: string,
  actionVerb: "hand off" | "route tasks" | "pause",
  context: IntentRoutingContext,
): IntentRouteResult | null {
  const entry = candidate.registryEntry
  const agent = candidate.agent
  const suggestions = buildDynamicSuggestions(context)
  const agentBlocked =
    agent !== undefined &&
    (agent.status === "Blocked" || (typeof agent.blocker === "string" && agent.blocker.trim().length > 0))

  if (actionVerb === "pause" && agent) return null

  if (entry?.quarantined || entry?.readiness === "Quarantined") {
    const reasonText = entry?.quarantineReason ?? "listed in registry quarantine.json"
    return {
      kind: "clarify",
      input,
      reason: "quarantined",
      statusLabel: "Quarantined",
      resolvedTarget: toResolvedTarget(candidate, "Quarantined"),
      message: `${candidate.label} (${entry?.id ?? candidate.agentId}) is Quarantined (${reasonText}) — refusing to ${actionVerb}.`,
      guidance: "Select a non-quarantined harness from 4:Harnesses.",
      suggestions,
    }
  }

  if (agent && !agentBlocked) return null

  if (entry) {
    if (entry.readiness === "Not installed" || entry.readiness === "Install via npx/binary") {
      return {
        kind: "clarify",
        input,
        reason: "not_installed",
        statusLabel: "Not installed",
        resolvedTarget: toResolvedTarget(candidate, "Not installed"),
        message: `${entry.name} (${entry.id}) is Not installed — install via "${entry.installCommand}" before trying to ${actionVerb}.`,
        guidance: `Install ${entry.name} via "${entry.installCommand}" and retry.`,
        suggestions: [`Install ${entry.name}: ${entry.installCommand}`, ...suggestions.slice(0, 2)],
      }
    }
    if (entry.readiness === "Auth required") {
      const authSummary = entry.authModes.length > 0 ? entry.authModes.join("/") : "credentials"
      return {
        kind: "clarify",
        input,
        reason: "auth_required",
        statusLabel: "Auth required",
        resolvedTarget: toResolvedTarget(candidate, "Auth required"),
        message: `${entry.name} (${entry.id}) is Auth required (${authSummary}) — authenticate before trying to ${actionVerb}.`,
        guidance: `Authenticate ${entry.name} (${authSummary}) and retry.`,
        suggestions: [`Sign in to ${entry.name} (${authSummary})`, ...suggestions.slice(0, 2)],
      }
    }
  }

  if (agentBlocked && agent) {
    const detail = agent.blocker?.trim() || agent.latestCheck || "agent is blocked"
    const isAuthBlocker = /\b(auth|oauth|token|login|sign[- ]?in|credential|api[_ ]?key)\b/i.test(detail)
    return {
      kind: "clarify",
      input,
      reason: isAuthBlocker ? "auth_required" : "blocked",
      statusLabel: isAuthBlocker ? "Auth required" : "Blocked",
      resolvedTarget: toResolvedTarget(candidate, isAuthBlocker ? "Auth required" : (entry?.readiness ?? "Auth required")),
      message: isAuthBlocker
        ? `${agent.name} is Auth required (${detail}) — resolve sign-in before trying to ${actionVerb}.`
        : `${agent.name} is Blocked (${detail}) — resolve blocker before trying to ${actionVerb}.`,
      guidance: `Resolve blocker on ${agent.name}: ${detail}`,
      suggestions,
    }
  }

  return null
}

function collectAttachments(input: string): readonly string[] {
  const handles: string[] = []
  if (/\b(diffs?|changes?|files?|review|patch|branch)\b/i.test(input)) handles.push("src/changes/")
  if (/\b(tests?|impact(?:ed)?|checks?|verif(?:y|ied)|suite|spec)\b/i.test(input)) handles.push("intel.impact")
  return handles.length > 0 ? handles : ["src/changes/"]
}

function summarizeBrokenState(agent: AgentRunSummary | undefined, context: IntentRoutingContext): string {
  const parts: string[] = []
  if (agent?.blocker) parts.push(agent.blocker)
  else if (agent && agent.status.startsWith("Claimed done")) {
    parts.push(`${agent.name} reported done but ${agent.latestCheck}`)
  }
  for (const other of context.agents) {
    if (other.id === agent?.id) continue
    if (other.blocker) parts.push(`${other.name}: ${other.blocker}`)
    else if (other.status.startsWith("Claimed done")) parts.push(`${other.name}: ${other.latestCheck}`)
  }
  if (context.checksFresh === false) parts.push("Impacted tests need a fresh passing run after recent edits.")
  return parts.length > 0 ? parts.join(" | ") : "No unresolved blockers recorded; ready for next instruction."
}

function trimTextForBudget(text: string, excessChars: number, minLen = 0): string {
  const floor = Math.min(minLen, Math.max(0, text.length - 1))
  const targetLen = Math.max(floor, text.length - Math.max(8, excessChars + 4))
  if (targetLen <= 3) return text.slice(0, targetLen)
  return `${text.slice(0, targetLen - 3).trimEnd()}...`
}

export function buildHandoffPacket(input: BuildHandoffPacketInput): HandoffPacket {
  const maxTokenBudget = input.maxTokenBudget ?? MAX_HANDOFF_TOKEN_BUDGET
  const verifiedFiles: string[] = []
  const unverifiedFiles: string[] = []
  const blockers: string[] = []

  for (const agent of input.agents) {
    for (const filePath of agent.changedPaths) {
      if (agent.verifiedOutcome && input.checksFresh) {
        if (!verifiedFiles.includes(filePath)) verifiedFiles.push(filePath)
      } else if (!unverifiedFiles.includes(filePath)) {
        unverifiedFiles.push(filePath)
      }
    }
    if (agent.blocker) blockers.push(`${agent.name}: ${agent.blocker}`)
    else if (agent.status.startsWith("Claimed done")) blockers.push(`${agent.name}: ${agent.latestCheck}`)
  }

  if (blockers.length === 0 && !input.checksFresh && unverifiedFiles.length > 0) {
    blockers.push("Recent workspace edits occurred after the last verified test run.")
  }

  let goal = input.goal
  const measurePacket = () =>
    estimateCharTokens(
      JSON.stringify({
        target: input.targetHarnessId,
        goal,
        verifiedFiles,
        unverifiedFiles,
        blockers,
      }),
    )

  while (measurePacket() >= maxTokenBudget) {
    const excessChars = (measurePacket() - maxTokenBudget + 1) * 4
    if (unverifiedFiles.length > 1) unverifiedFiles.pop()
    else if (verifiedFiles.length > 1) verifiedFiles.pop()
    else if (blockers.length > 1) blockers.pop()
    else if (blockers.length === 1 && blockers[0]!.length > 24) blockers[0] = trimTextForBudget(blockers[0]!, excessChars, 24)
    else if (unverifiedFiles.length === 1 && unverifiedFiles[0]!.length > 24) unverifiedFiles[0] = trimTextForBudget(unverifiedFiles[0]!, excessChars, 24)
    else if (verifiedFiles.length === 1 && verifiedFiles[0]!.length > 24) verifiedFiles[0] = trimTextForBudget(verifiedFiles[0]!, excessChars, 24)
    else if (goal.length > 16) goal = trimTextForBudget(goal, excessChars, 16)
    else if (blockers.length > 0) blockers.pop()
    else if (unverifiedFiles.length > 0) unverifiedFiles.pop()
    else if (verifiedFiles.length > 0) verifiedFiles.pop()
    else if (goal.length > 0) goal = trimTextForBudget(goal, excessChars, 0)
    else break
  }

  return {
    targetHarnessId: input.targetHarnessId,
    targetHarnessLabel: input.targetHarnessLabel,
    goal,
    verifiedFiles,
    unverifiedFiles,
    blockers,
    tokenEstimate: measurePacket(),
    maxTokenBudget,
    transplantedForeignSessionId: false,
    freshNativeTrajectory: true,
    confirmed: input.confirmed ?? false,
  }
}

export function routeNaturalLanguageIntent(
  rawInput: string,
  context: IntentRoutingContext,
): IntentRouteResult {
  const input = rawInput.trim()
  const suggestions = buildDynamicSuggestions(context)

  if (!input) {
    return {
      kind: "clarify",
      input,
      reason: "empty",
      message: "Enter a plain-English request naming an agent or action.",
      suggestions,
    }
  }

  const resolution = resolveDynamicTarget(input, context.agents, context.harnesses)
  if (resolution?.kind === "ambiguous") {
    const names = resolution.candidates.map((c) => c.label).join(", ")
    return {
      kind: "clarify",
      input,
      reason: "ambiguous",
      message: `Multiple targets matched "${input}" (${names}) — specify which agent or harness you mean.`,
      suggestions,
      matchedTargets: resolution.candidates.map((c) =>
        toResolvedTarget(c, c.registryEntry?.readiness ?? "Ready"),
      ),
    }
  }

  const target = resolution?.kind === "matched" ? resolution.candidate : null

  if (HANDOFF_VERB_RE.test(input)) {
    if (!target) {
      return {
        kind: "clarify",
        input,
        reason: "missing_target",
        message: "Which harness should receive the handoff? Name an active agent or an installed harness from 4:Harnesses.",
        suggestions,
      }
    }
    const unavailable = checkTargetAvailability(target, input, "hand off", context)
    if (unavailable) return unavailable
    const packet = buildHandoffPacket({
      targetHarnessId: target.harness,
      targetHarnessLabel: target.label,
      goal: context.goal ?? "Continue active work",
      agents: context.agents,
      checksFresh: context.checksFresh ?? false,
      confirmed: false,
    })
    return {
      kind: "handoff",
      packet,
      summary: `Staged handoff to ${target.label} (${packet.tokenEstimate}/${packet.maxTokenBudget} tok, fresh trajectory, 0 foreign IDs copied).`,
    }
  }

  if (CANCEL_VERB_RE.test(input)) {
    if (!target) {
      return {
        kind: "clarify",
        input,
        reason: "missing_target",
        message: "Which active agent should be paused? Name one of the running agents from 1:Agents.",
        suggestions,
      }
    }
    const unavailable = checkTargetAvailability(target, input, "pause", context)
    if (unavailable) return unavailable
    if (!target.agent) {
      return {
        kind: "clarify",
        input,
        reason: "not_running",
        statusLabel: "Not running",
        resolvedTarget: toResolvedTarget(target, target.registryEntry?.readiness ?? "Ready"),
        message: `${target.label} is Not running in this session.`,
        guidance: "Choose an active agent from 1:Agents to pause.",
        suggestions,
      }
    }
    return {
      kind: "cancel_and_summarize",
      targetAgentId: target.agent.id,
      targetSessionId: target.agent.sessionId,
      targetHarness: target.harness,
      targetLabel: target.label,
      blockerSummary: summarizeBrokenState(target.agent, context),
      summary: `Paused ${target.label} and logged remaining blockers to Timeline.`,
    }
  }

  if (target && (STEER_VERB_RE.test(input) || input.split(/\s+/).length >= 4)) {
    const unavailable = checkTargetAvailability(target, input, "route tasks", context)
    if (unavailable) return unavailable
    const attachments = collectAttachments(input)
    return {
      kind: "steer",
      targetAgentId: target.agentId,
      targetSessionId: target.sessionId,
      targetHarness: target.harness,
      targetLabel: target.label,
      instruction: input,
      attachments,
      summary: `Routed to ${target.label} with ${attachments.join(" + ")} attached.`,
    }
  }

  return {
    kind: "clarify",
    input,
    reason: "ambiguous",
    message: `Need a clearer target or action for "${input}" — specify an active agent or ready harness.`,
    suggestions,
  }
}
