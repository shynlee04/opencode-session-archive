// PROTOTYPE: evidential spike — not production code

import { basename } from "node:path"
import type {
  AgentRun,
  AgentRunSummary,
  CockpitState,
  ConnectionReadiness,
  HandoffPacket,
  HarnessId,
  IntentRouteResult,
  RegistryHarnessEntry,
  ResolvedIntentTarget,
} from "./types.ts"

const GENERIC_TOKENS = new Set([
  "acp",
  "cli",
  "agent",
  "agents",
  "code",
  "build",
  "steward",
  "fast",
  "google",
  "github",
  "local",
  "the",
  "app",
  "ai",
  "dev",
  "run",
  "test",
  "tests",
  "review",
  "diff",
  "diffs",
  "auth",
  "check",
  "checks",
  "hand",
  "off",
  "handoff",
  "switch",
  "transfer",
  "move",
  "pause",
  "stop",
  "cancel",
  "halt",
  "ask",
  "tell",
  "steer",
  "have",
  "get",
  "fix",
  "focus",
  "inspect",
  "this",
  "that",
  "with",
  "from",
  "into",
  "what",
  "still",
  "broken",
  "thing",
  "current",
  "context",
  "impacted",
  "summarize",
])

interface CandidateAlias {
  phrase: string
  tier: 3 | 2
}

interface ResolvedCandidate {
  key: string
  agentId: string
  harness: HarnessId
  label: string
  agent?: AgentRun
  registryEntry?: RegistryHarnessEntry
  aliases: CandidateAlias[]
}

interface DynamicTargetMatch {
  kind: "matched"
  candidate: ResolvedCandidate
}

interface DynamicTargetAmbiguous {
  kind: "ambiguous"
  candidates: ResolvedCandidate[]
}

type DynamicResolution = DynamicTargetMatch | DynamicTargetAmbiguous | null

function normalizeHarnessKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/-acp$/i, "")
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function addAlias(
  map: Map<string, 3 | 2>,
  rawPhrase: string | null | undefined,
  tier: 3 | 2,
): void {
  if (!rawPhrase) return
  const normalized = rawPhrase.trim().toLowerCase().replace(/\s+/g, " ")
  if (normalized.length < 2) return
  if (!normalized.includes(" ") && !normalized.includes("-") && GENERIC_TOKENS.has(normalized)) {
    return
  }
  const prev = map.get(normalized)
  if (!prev || tier > prev) {
    map.set(normalized, tier)
  }
}

function addDerivedWordAliases(
  map: Map<string, 3 | 2>,
  source: string | null | undefined,
): void {
  if (!source) return
  const lower = source.trim().toLowerCase()
  const strippedAcp = lower.replace(/-acp$/i, "")
  if (strippedAcp !== lower && strippedAcp.length >= 3) {
    addAlias(map, strippedAcp, 2)
  }

  const words = lower.split(/[\s/]+/).filter(Boolean)
  if (words.length >= 2) {
    const nonGeneric = words.filter(
      (w) => w.length >= 3 && !GENERIC_TOKENS.has(w),
    )
    if (nonGeneric.length === 1) {
      addAlias(map, nonGeneric[0], 2)
    }
  }
}

function buildDynamicCandidates(
  agents: readonly AgentRunSummary[],
  catalogEntries: readonly RegistryHarnessEntry[],
): ResolvedCandidate[] {
  const byKey = new Map<
    string,
    {
      agent?: AgentRun
      registryEntry?: RegistryHarnessEntry
      aliases: Map<string, 3 | 2>
    }
  >()

  const getBucket = (key: string) => {
    let bucket = byKey.get(key)
    if (!bucket) {
      bucket = { aliases: new Map<string, 3 | 2>() }
      byKey.set(key, bucket)
    }
    return bucket
  }

  for (const agent of agents) {
    const key = normalizeHarnessKey(agent.harness || agent.id)
    const bucket = getBucket(key)
    bucket.agent = agent
    addAlias(bucket.aliases, agent.id, 3)
    addAlias(bucket.aliases, agent.harness, 3)
    addAlias(bucket.aliases, agent.name, 3)
    addAlias(bucket.aliases, agent.harnessLabel, 2)
    addDerivedWordAliases(bucket.aliases, agent.id)
    addDerivedWordAliases(bucket.aliases, agent.harness)
    addDerivedWordAliases(bucket.aliases, agent.name)
    addDerivedWordAliases(bucket.aliases, agent.harnessLabel)
  }

  for (const entry of catalogEntries) {
    const key = normalizeHarnessKey(entry.id)
    const bucket = getBucket(key)
    bucket.registryEntry = entry
    addAlias(bucket.aliases, entry.id, 3)
    addAlias(bucket.aliases, entry.name, 3)
    addDerivedWordAliases(bucket.aliases, entry.id)
    addDerivedWordAliases(bucket.aliases, entry.name)
    if (entry.localCliPath) {
      const cliBase = basename(entry.localCliPath).replace(/\.exe$/i, "")
      if (cliBase.length >= 3) {
        addAlias(bucket.aliases, cliBase, 2)
      }
    }
  }

  const candidates: ResolvedCandidate[] = []
  for (const [key, bucket] of byKey.entries()) {
    const agent = bucket.agent
    const registryEntry = bucket.registryEntry
    const agentId = agent?.id ?? registryEntry?.id ?? key
    const harness: HarnessId = agent?.harness ?? registryEntry?.id ?? key
    const label = agent?.name ?? registryEntry?.name ?? agentId
    const aliases: CandidateAlias[] = Array.from(bucket.aliases.entries()).map(
      ([phrase, tier]) => ({ phrase, tier }),
    )
    candidates.push({
      key,
      agentId,
      harness,
      label,
      agent,
      registryEntry,
      aliases,
    })
  }
  return candidates
}

function matchBoundary(inputLower: string, phrase: string): boolean {
  const escaped = escapeRegExp(phrase).replace(/\\ /g, "\\s+")
  const pattern = new RegExp(`(?<![a-z0-9-])${escaped}(?![a-z0-9-])`, "i")
  return pattern.test(inputLower)
}

function scoreCandidate(
  inputLower: string,
  inputTokens: readonly string[],
  candidate: ResolvedCandidate,
): { tier: number; length: number } | null {
  let best: { tier: number; length: number } | null = null

  for (const alias of candidate.aliases) {
    if (matchBoundary(inputLower, alias.phrase)) {
      if (
        !best ||
        alias.tier > best.tier ||
        (alias.tier === best.tier && alias.phrase.length > best.length)
      ) {
        best = { tier: alias.tier, length: alias.phrase.length }
      }
    }
  }

  if (best) return best

  // Normalized token prefix match (e.g. "grok" -> "grok-build", "kiro" -> "kiro cli")
  for (const token of inputTokens) {
    if (token.length < 4 || GENERIC_TOKENS.has(token)) continue
    for (const alias of candidate.aliases) {
      if (
        alias.phrase.startsWith(`${token}-`) ||
        alias.phrase.startsWith(`${token} `)
      ) {
        if (!best || token.length > best.length) {
          best = { tier: 1, length: token.length }
        }
      }
    }
  }

  return best
}

export function resolveDynamicTarget(
  input: string,
  agents: readonly AgentRunSummary[],
  catalogEntries: readonly RegistryHarnessEntry[],
): DynamicResolution {
  const inputLower = input.trim().toLowerCase()
  if (!inputLower) return null

  const inputTokens = inputLower
    .split(/[^a-z0-9-]+/)
    .map((t) => t.trim())
    .filter(Boolean)

  const candidates = buildDynamicCandidates(agents, catalogEntries)
  const scored: Array<{
    candidate: ResolvedCandidate
    tier: number
    length: number
    isActive: number
  }> = []

  for (const candidate of candidates) {
    const score = scoreCandidate(inputLower, inputTokens, candidate)
    if (!score) continue
    scored.push({
      candidate,
      tier: score.tier,
      length: score.length,
      isActive: candidate.agent ? 1 : 0,
    })
  }

  if (scored.length === 0) return null

  scored.sort((a, b) => {
    if (b.tier !== a.tier) return b.tier - a.tier
    if (b.length !== a.length) return b.length - a.length
    return b.isActive - a.isActive
  })

  const top = scored[0]!
  const tied = scored.filter(
    (item) =>
      item.tier === top.tier &&
      item.length === top.length &&
      item.isActive === top.isActive,
  )
  if (tied.length > 1) {
    return {
      kind: "ambiguous",
      candidates: tied.map((item) => item.candidate),
    }
  }

  return { kind: "matched", candidate: top.candidate }
}

function buildDynamicSuggestions(state: CockpitState): string[] {
  const active = state.agents.filter((a) => a.status !== "Blocked")
  const first = active.find((a) => a.id !== "opencode") ?? active[0]
  const second = active.find((a) => a.id !== first?.id && a.id !== "opencode")
  const third = active.find(
    (a) => a.id !== first?.id && a.id !== second?.id && a.id !== "opencode",
  )

  const suggestions: string[] = []
  if (first) {
    suggestions.push(
      `Ask ${first.name} to review the auth diff and run impacted tests`,
    )
  }
  if (second) {
    suggestions.push(`Hand this off to ${second.name} with current auth context`)
  }
  if (third) {
    suggestions.push(`Pause ${third.name} and summarize what's still broken`)
  }
  return suggestions.length > 0
    ? suggestions
    : ["Name an active agent or ready harness from 4:Harnesses"]
}

function toResolvedTargetInfo(
  candidate: ResolvedCandidate,
  readiness: ConnectionReadiness,
): ResolvedIntentTarget {
  return {
    id: candidate.registryEntry?.id ?? candidate.agentId,
    name: candidate.label,
    harness: candidate.harness,
    readiness,
    quarantined: candidate.registryEntry?.quarantined ?? false,
    quarantineReason: candidate.registryEntry?.quarantineReason ?? null,
    installCommand: candidate.registryEntry?.installCommand,
    integrityPolicy: candidate.registryEntry?.integrityPolicy,
  }
}

function checkTargetAvailability(
  candidate: ResolvedCandidate,
  input: string,
  actionVerb: "hand off" | "route tasks" | "pause",
  state: CockpitState,
): IntentRouteResult | null {
  const entry = candidate.registryEntry
  const agent = candidate.agent

  if (entry?.quarantined || entry?.readiness === "Quarantined") {
    const reasonText =
      entry?.quarantineReason ?? "listed in registry quarantine.json"
    return {
      kind: "clarify",
      input,
      reason: "quarantined",
      resolvedTarget: toResolvedTargetInfo(candidate, "Quarantined"),
      message: `${candidate.label} (${entry?.id ?? candidate.agentId}) is Quarantined (${reasonText}) — refusing to ${actionVerb}.`,
      suggestions: buildDynamicSuggestions(state),
    }
  }

  // Active non-blocked agents in the current cockpit session can be steered/handed off/paused directly.
  if (agent && agent.status !== "Blocked") {
    return null
  }

  if (entry) {
    if (
      entry.readiness === "Not installed" ||
      entry.readiness === "Install via npx/binary"
    ) {
      return {
        kind: "clarify",
        input,
        reason: "not_installed",
        resolvedTarget: toResolvedTargetInfo(candidate, "Not installed"),
        message: `${entry.name} (${entry.id}) is Not installed — install via "${entry.installCommand}" before trying to ${actionVerb}.`,
        suggestions: [
          `Install ${entry.name}: ${entry.installCommand}`,
          ...buildDynamicSuggestions(state).slice(0, 2),
        ],
      }
    }

    if (entry.readiness === "Auth required") {
      return {
        kind: "clarify",
        input,
        reason: "auth_required",
        resolvedTarget: toResolvedTargetInfo(candidate, "Auth required"),
        message: `${entry.name} (${entry.id}) is Auth required (${entry.authModes.join("/")}) — authenticate before trying to ${actionVerb}.`,
        suggestions: [
          `Sign in to ${entry.name} (${entry.authModes.join("/")})`,
          ...buildDynamicSuggestions(state).slice(0, 2),
        ],
      }
    }
  } else if (agent?.status === "Blocked") {
    return {
      kind: "clarify",
      input,
      reason: "auth_required",
      resolvedTarget: toResolvedTargetInfo(candidate, "Auth required"),
      message: `${agent.name} is Auth required (${agent.blocker ?? agent.latestCheck}) — resolve sign-in before trying to ${actionVerb}.`,
      suggestions: buildDynamicSuggestions(state),
    }
  }

  return null
}

function collectAttachments(input: string): string[] {
  const handles: string[] = []
  if (/\b(diffs?|changes?|auth|files?|review)\b/i.test(input)) {
    handles.push("src/changes/")
  }
  if (/\b(tests?|impact(?:ed)?|checks?|verif(?:y|ied)|suite)\b/i.test(input)) {
    handles.push("intel.impact")
  }
  if (handles.length === 0) {
    handles.push("src/changes/")
  }
  return handles
}

export function buildHandoffPacket(
  state: CockpitState,
  targetHarnessId: HarnessId,
  targetHarnessLabel: string,
  confirmed = false,
): HandoffPacket {
  const verifiedFiles: string[] = []
  const unverifiedFiles: string[] = []
  const blockers: string[] = []

  for (const agent of state.agents) {
    for (const path of agent.changedPaths) {
      if (agent.verifiedOutcome && state.checksFresh) {
        if (!verifiedFiles.includes(path)) verifiedFiles.push(path)
      } else if (!unverifiedFiles.includes(path)) {
        unverifiedFiles.push(path)
      }
    }
    if (agent.blocker) {
      blockers.push(`${agent.name}: ${agent.blocker}`)
    } else if (agent.status.startsWith("Claimed done")) {
      blockers.push(`${agent.name}: ${agent.latestCheck}`)
    }
  }

  if (blockers.length === 0 && !state.checksFresh) {
    blockers.push("Auth edits occurred after the last passing test run.")
  }

  const estimated =
    260 +
    verifiedFiles.length * 45 +
    unverifiedFiles.length * 55 +
    blockers.length * 60
  const tokenEstimate = Math.min(1150, estimated)

  return {
    targetHarnessId,
    targetHarnessLabel,
    goal: state.goal,
    verifiedFiles,
    unverifiedFiles,
    blockers,
    tokenEstimate,
    maxTokenBudget: 1200,
    transplantedForeignSessionId: false,
    freshNativeTrajectory: true,
    confirmed,
  }
}

function summarizeBrokenState(
  agent: AgentRun | undefined,
  state: CockpitState,
): string {
  const parts: string[] = []
  if (agent?.blocker) {
    parts.push(agent.blocker)
  } else if (agent && agent.status.startsWith("Claimed done")) {
    parts.push(`${agent.name} reported done but ${agent.latestCheck}`)
  }
  for (const other of state.agents) {
    if (other.id === agent?.id) continue
    if (other.blocker) parts.push(`${other.name}: ${other.blocker}`)
    else if (other.status.startsWith("Claimed done")) {
      parts.push(`${other.name}: ${other.latestCheck}`)
    }
  }
  if (!state.checksFresh) {
    parts.push("Auth session tests need a fresh run after recent edits.")
  }
  return parts.length > 0
    ? parts.join(" | ")
    : "No unresolved blockers recorded; ready for next instruction."
}

export function routeNaturalLanguageIntent(
  rawInput: string,
  state: CockpitState,
): IntentRouteResult {
  const input = rawInput.trim()
  const suggestions = buildDynamicSuggestions(state)

  if (!input) {
    return {
      kind: "clarify",
      input,
      reason: "ambiguous",
      message: "Enter a plain-English request naming an agent or action.",
      suggestions,
    }
  }

  const resolution = resolveDynamicTarget(
    input,
    state.agents,
    state.catalog.entries,
  )

  if (resolution?.kind === "ambiguous") {
    const names = resolution.candidates.map((c) => c.label).join(", ")
    return {
      kind: "clarify",
      input,
      reason: "ambiguous",
      message: `Multiple targets matched "${input}" (${names}) — specify which harness you mean.`,
      suggestions,
    }
  }

  const target = resolution?.kind === "matched" ? resolution.candidate : null

  if (/\b(hand(?:\s+\w+)?\s*off|handoff|switch|transfer|move)\b/i.test(input)) {
    if (!target) {
      return {
        kind: "clarify",
        input,
        reason: "ambiguous",
        message:
          "Which harness should receive the handoff? Name an active agent or an installed harness from 4:Harnesses.",
        suggestions,
      }
    }

    const blocked = checkTargetAvailability(target, input, "hand off", state)
    if (blocked) return blocked

    const packet = buildHandoffPacket(state, target.harness, target.label, false)
    return {
      kind: "handoff",
      packet,
      summary: `Staged handoff to ${target.label} (${packet.tokenEstimate}/${packet.maxTokenBudget} tok, fresh trajectory, 0 foreign IDs copied).`,
    }
  }

  if (/\b(pause|stop|cancel|halt)\b/i.test(input)) {
    if (!target) {
      return {
        kind: "clarify",
        input,
        reason: "ambiguous",
        message:
          "Which active agent should be paused? Name one of the running agents from 1:Agents.",
        suggestions,
      }
    }

    const blocked = checkTargetAvailability(target, input, "pause", state)
    if (blocked) return blocked

    if (!target.agent) {
      return {
        kind: "clarify",
        input,
        reason: "not_running",
        resolvedTarget: toResolvedTargetInfo(
          target,
          target.registryEntry?.readiness ?? "Ready",
        ),
        message: `${target.label} is not currently running in this session.`,
        suggestions,
      }
    }

    const blockerSummary = summarizeBrokenState(target.agent, state)
    return {
      kind: "cancel_and_summarize",
      targetAgentId: target.agent.id,
      targetHarness: target.harness,
      blockerSummary,
      summary: `Paused ${target.label} and logged remaining blockers to Timeline.`,
    }
  }

  if (
    target &&
    (/\b(ask|tell|steer|have|get|review|run|check|fix|focus|inspect)\b/i.test(
      input,
    ) ||
      input.split(/\s+/).length >= 4)
  ) {
    const blocked = checkTargetAvailability(target, input, "route tasks", state)
    if (blocked) return blocked

    const attachments = collectAttachments(input)
    return {
      kind: "steer",
      targetAgentId: target.agent?.id ?? target.agentId,
      targetHarness: target.harness,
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
