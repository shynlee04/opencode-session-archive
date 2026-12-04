import type { RegistryCatalogSnapshot, ResolvedHarnessEntry } from "../../packages/acp-contract/index.ts"
import type { AgentRunSummary, HandoffPacket, HarnessId, HarnessReadiness, RegistryHarnessEntry } from "../rpc.ts"
import type { CockpitSessionClient } from "./action-dispatch.ts"
import { MAX_HANDOFF_TOKEN_BUDGET, normalizeHarnessKey } from "./intent-router.ts"

export const MAX_HANDOFF_PACKET_TOKENS = MAX_HANDOFF_TOKEN_BUDGET

export type HandoffExecutionTier = "tier1_live" | "tier2_staged"

export interface HandoffFocusSpan {
  readonly path: string; readonly startLine: number; readonly endLine: number; readonly symbol?: string
}

export interface HandoffIntentPivotInput {
  readonly seq?: number; readonly kind?: string; readonly summary: string
}

export interface CreateHandoffPacketInput {
  readonly targetHarnessId: HarnessId; readonly targetHarnessLabel?: string; readonly sourceHarnessId?: HarnessId
  readonly goal: string; readonly agents?: readonly AgentRunSummary[]; readonly checksFresh?: boolean
  readonly verifiedFiles?: readonly string[]; readonly unverifiedFiles?: readonly string[]
  readonly blockers?: readonly string[]; readonly intentPivots?: readonly (string | HandoffIntentPivotInput)[]
  readonly focusSpans?: readonly (string | HandoffFocusSpan)[]; readonly stripSessionIds?: readonly string[]
  readonly optedInAcpPeers?: readonly string[]; readonly confirmed?: boolean; readonly maxTokenBudget?: number
}

export interface PortableHandoffPacket extends HandoffPacket {
  readonly sourceHarnessId?: HarnessId
  readonly intentPivotSummary: readonly string[]
  readonly focusSpans: readonly string[]
  readonly executionTier: HandoffExecutionTier
  readonly markdown: string
}

export type HandoffTargetDescriptor =
  | HarnessId
  | Pick<RegistryHarnessEntry, "id" | "name" | "readiness" | "quarantined" | "quarantineReason">
  | Pick<ResolvedHarnessEntry, "id" | "name" | "availability" | "isQuarantined" | "quarantine">

export interface ExecuteCrossHarnessHandoffInput {
  readonly packet: HandoffPacket | PortableHandoffPacket; readonly targetHarness: HandoffTargetDescriptor
  readonly directory?: string; readonly worktreeRoot?: string; readonly client?: CockpitSessionClient
  readonly allowQuarantined?: boolean; readonly optedInAcpPeers?: readonly string[]
  readonly title?: string; readonly resume?: boolean
}

interface HandoffResultBase {
  readonly packet: HandoffPacket | PortableHandoffPacket
  readonly sourceSessionMutated: false; readonly transplantedForeignSessionId: false
  readonly freshNativeTrajectory: true; readonly notice: string
}

export type CrossHarnessHandoffResult =
  | (HandoffResultBase & {
      readonly ok: true; readonly mode: "tier1_live_dispatched"; readonly tier: "tier1_live"
      readonly sessionID: string; readonly messageID: string; readonly clipboardText: string
    })
  | (HandoffResultBase & {
      readonly ok: true; readonly mode: "staged_copyable"; readonly tier: "tier2_staged"
      readonly clipboardText: string; readonly jsonBundle: string
    })
  | (HandoffResultBase & {
      readonly ok: false; readonly mode: "refused_quarantined" | "refused_invalid_packet" | "failed_dispatch"
      readonly tier: HandoffExecutionTier; readonly error: string
    })

export interface EvaluateMidTurnSteerInput {
  readonly protocolLabel: string; readonly protocolVersion?: number | null; readonly supportsInFlightSteer?: boolean
  readonly targetLabel: string; readonly targetHarnessId?: HarnessId
  readonly packet?: HandoffPacket | PortableHandoffPacket | null
}

export type MidTurnSteerCapabilityResult =
  | { readonly supported: true; readonly mode: "in_flight_steer"; readonly targetLabel: string; readonly reason: string }
  | {
      readonly supported: false; readonly mode: "degraded"; readonly fallbackAction: "cancel_and_reprompt"
      readonly offerLabel: "Cancel & reprompt with carried context"; readonly targetLabel: string
      readonly reason: string; readonly carriedPacket: HandoffPacket | PortableHandoffPacket | null
    }

export class HandoffBoundaryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "HandoffBoundaryError"
  }
}

const TIER1_LIVE_HARNESS_IDS = new Set([
  "opencode", "devin", "devin-native",
  "antigravity", "antigravity-acp", "antigravity-native",
  "claude-acp", "codex-acp",
])

const TIER2_STAGED_CLI_IDS = new Set([
  "claude", "claude-code", "codex", "cursor", "cursor-agent", "t3code", "t3",
])

const FOREIGN_SESSION_TOKEN_RE = /\b(?:ses|thread|conv|conversation)_[A-Za-z0-9_-]{3,}\b/g
const FOREIGN_SESSION_TOKEN_TEST_RE = /\b(?:ses|thread|conv|conversation)_[A-Za-z0-9_-]{3,}\b/

const estimateTokensLocal = (text: string): number => (text.length === 0 ? 0 : Math.ceil(text.length / 4))
const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

function errorMessageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === "object" && error !== null && "message" in error) {
    return String((error as { readonly message?: unknown }).message ?? error)
  }
  return String(error)
}

function assertNoForeignSessionTransplantAttempt(rawInput: unknown): void {
  if (!rawInput || typeof rawInput !== "object") return
  const rec = rawInput as Record<string, unknown>
  if (
    rec.transplantedForeignSessionId === true ||
    rec.transplantSessionId === true ||
    (typeof rec.foreignSessionId === "string" && rec.foreignSessionId.trim().length > 0) ||
    (typeof rec.transplantForeignSessionId === "string" && rec.transplantForeignSessionId.trim().length > 0)
  ) {
    throw new HandoffBoundaryError(
      "Cross-harness handoff forbids transplanting a foreign session ID; launch a fresh native trajectory instead.",
    )
  }
  if (rec.freshNativeTrajectory === false) {
    throw new HandoffBoundaryError(
      "Cross-harness handoff requires a fresh native trajectory (freshNativeTrajectory must be true).",
    )
  }
}

function containsForeignSessionToken(
  packet: HandoffPacket | PortableHandoffPacket,
  clipboardText: string,
): boolean {
  const portable = packet as Partial<PortableHandoffPacket>
  const fields = [
    packet.goal,
    packet.targetHarnessLabel,
    ...(Array.isArray(packet.verifiedFiles) ? packet.verifiedFiles : []),
    ...(Array.isArray(packet.unverifiedFiles) ? packet.unverifiedFiles : []),
    ...(Array.isArray(packet.blockers) ? packet.blockers : []),
    ...(Array.isArray(portable.intentPivotSummary) ? portable.intentPivotSummary : []),
    ...(Array.isArray(portable.focusSpans) ? portable.focusSpans : []),
    ...(typeof portable.markdown === "string" ? [portable.markdown] : []),
    clipboardText,
  ]
  return fields.some((value) => typeof value === "string" && FOREIGN_SESSION_TOKEN_TEST_RE.test(value))
}

function sanitizeForeignSessionIds(text: string, explicitIds: readonly string[]): string {
  let cleaned = text.replace(FOREIGN_SESSION_TOKEN_RE, "[fresh-session]")
  for (const id of explicitIds) {
    const trimmed = id.trim()
    if (trimmed.length >= 4) {
      cleaned = cleaned.replace(new RegExp(escapeRegExp(trimmed), "g"), "[fresh-session]")
    }
  }
  return cleaned.replace(/\s+/g, " ").trim()
}

function formatFocusSpan(raw: string | HandoffFocusSpan): string | null {
  if (typeof raw === "string") {
    const trimmed = raw.trim()
    if (!trimmed) return null
    if (trimmed.startsWith("[") && trimmed.includes("]")) return trimmed
    const match = /^(.+?):L?(\d+)-L?(\d+)(?:\s+\((.+)\))?$/.exec(trimmed)
    if (match) return `[${match[1]!.trim()}:L${match[2]!}-L${match[3]!}]${match[4] ? ` (${match[4].trim()})` : ""}`
    return `[${trimmed}]`
  }
  const cleanPath = raw.path.trim()
  if (!cleanPath) return null
  const start = Math.max(1, Math.trunc(raw.startLine))
  const end = Math.max(start, Math.trunc(raw.endLine))
  return `[${cleanPath}:L${start}-L${end}]${raw.symbol?.trim() ? ` (${raw.symbol.trim()})` : ""}`
}

function formatPivotInput(raw: string | HandoffIntentPivotInput, stripIds: readonly string[]): string | null {
  if (typeof raw === "string") {
    const sanitized = sanitizeForeignSessionIds(raw, stripIds)
    return sanitized.length > 0 ? sanitized : null
  }
  const summary = sanitizeForeignSessionIds(raw.summary, stripIds)
  if (!summary) return null
  const prefix = [typeof raw.seq === "number" ? `seq=${raw.seq}` : null, raw.kind?.trim() ? `[${raw.kind.trim()}]` : null]
    .filter(Boolean)
    .join(" ")
  return prefix ? `${prefix} ${summary}` : summary
}

function trimString(text: string, excessChars: number, minLen = 0): string {
  const floor = Math.min(minLen, Math.max(0, text.length - 1))
  const targetLen = Math.max(floor, text.length - Math.max(8, excessChars + 4))
  return targetLen <= 3 ? text.slice(0, targetLen) : `${text.slice(0, targetLen - 3).trimEnd()}...`
}

function extractTargetMeta(target: HandoffTargetDescriptor): {
  readonly id: HarnessId
  readonly label: string
  readonly quarantined: boolean
  readonly quarantineReason: string | null
} {
  if (typeof target === "string") return { id: target, label: target, quarantined: false, quarantineReason: null }
  if ("isQuarantined" in target) {
    return {
      id: target.id,
      label: target.name,
      quarantined: target.isQuarantined || target.availability === "quarantined",
      quarantineReason: target.quarantine?.reason ?? null,
    }
  }
  return {
    id: target.id,
    label: target.name,
    quarantined: target.quarantined || target.readiness === "Quarantined",
    quarantineReason: target.quarantineReason,
  }
}

export function classifyHandoffExecutionTier(
  targetHarness: HandoffTargetDescriptor,
  options?: { readonly optedInAcpPeers?: readonly string[] },
): HandoffExecutionTier {
  const rawId = typeof targetHarness === "string" ? targetHarness : targetHarness.id
  const exactLower = rawId.trim().toLowerCase()
  if (TIER2_STAGED_CLI_IDS.has(exactLower)) return "tier2_staged"
  if (TIER1_LIVE_HARNESS_IDS.has(exactLower)) return "tier1_live"

  const optedIn = new Set((options?.optedInAcpPeers ?? []).map((id) => id.trim().toLowerCase()))
  if (optedIn.has(exactLower)) return "tier1_live"

  const normalized = normalizeHarnessKey(exactLower)
  if (exactLower.endsWith("-acp") && optedIn.has(normalized)) {
    return "tier1_live"
  }
  return "tier2_staged"
}

export function renderPortableHandoffMarkdown(packet: HandoffPacket | PortableHandoffPacket): string {
  const portable = packet as Partial<PortableHandoffPacket>
  const tier = portable.executionTier ?? classifyHandoffExecutionTier(packet.targetHarnessId)
  const pivots = portable.intentPivotSummary ?? []
  const spans = portable.focusSpans ?? []
  const lines: string[] = [
    `# Handoff Packet -> ${packet.targetHarnessLabel} (fresh native trajectory)`,
    `Target: \`${packet.targetHarnessId}\` | Tier: \`${tier}\` | Budget: ${packet.tokenEstimate}/${packet.maxTokenBudget} tok | Foreign session IDs copied: 0`,
    "", "## Goal", packet.goal,
  ]
  if (pivots.length > 0) lines.push("", "## Intent Pivots", ...pivots.map((p) => `- ${p}`))
  if (spans.length > 0) lines.push("", "## Focus Spans", ...spans.map((s) => `- \`${s}\``))

  lines.push(
    "", `## Verified Files (${packet.verifiedFiles.length})`,
    ...(packet.verifiedFiles.length > 0 ? packet.verifiedFiles.map((f) => `- \`${f}\``) : ["- none"]),
    "", `## Unverified Files (${packet.unverifiedFiles.length})`,
    ...(packet.unverifiedFiles.length > 0 ? packet.unverifiedFiles.map((f) => `- \`${f}\``) : ["- none"]),
    "", `## Blockers (${packet.blockers.length})`,
    ...(packet.blockers.length > 0 ? packet.blockers.map((b) => `- ${b}`) : ["- none"]),
  )
  return lines.join("\n")
}

export function createHandoffPacket(input: CreateHandoffPacketInput): PortableHandoffPacket {
  assertNoForeignSessionTransplantAttempt(input)

  const maxTokenBudget = input.maxTokenBudget ?? MAX_HANDOFF_PACKET_TOKENS
  if (!Number.isFinite(maxTokenBudget) || maxTokenBudget < 64 || maxTokenBudget > MAX_HANDOFF_PACKET_TOKENS) {
    throw new HandoffBoundaryError(
      `maxTokenBudget must be between 64 and ${MAX_HANDOFF_PACKET_TOKENS} (received ${String(maxTokenBudget)})`,
    )
  }
  const targetHarnessId = input.targetHarnessId.trim()
  if (!targetHarnessId) throw new HandoffBoundaryError("targetHarnessId is required to build a HandoffPacket.")

  const executionTier = classifyHandoffExecutionTier(targetHarnessId, { optedInAcpPeers: input.optedInAcpPeers })
  const stripIds: string[] = [...(input.stripSessionIds ?? [])]
  for (const agent of input.agents ?? []) if (agent.sessionId) stripIds.push(agent.sessionId)
  let targetHarnessLabel =
    sanitizeForeignSessionIds((input.targetHarnessLabel ?? targetHarnessId).trim(), stripIds) ||
    sanitizeForeignSessionIds(targetHarnessId, stripIds) ||
    targetHarnessId

  const verifiedSet = new Set<string>()
  const unverifiedSet = new Set<string>()
  const blockers: string[] = []
  const checksFresh = input.checksFresh ?? false

  for (const agent of input.agents ?? []) {
    for (const filePath of agent.changedPaths) {
      const clean = filePath.trim()
      if (!clean) continue
      if (agent.verifiedOutcome && checksFresh) verifiedSet.add(clean)
      else unverifiedSet.add(clean)
    }
    if (agent.blocker) blockers.push(sanitizeForeignSessionIds(`${agent.name}: ${agent.blocker}`, stripIds))
    else if (agent.status.startsWith("Claimed done")) {
      blockers.push(sanitizeForeignSessionIds(`${agent.name}: ${agent.latestCheck}`, stripIds))
    }
  }

  for (const f of input.verifiedFiles ?? []) if (f.trim()) verifiedSet.add(f.trim())
  for (const f of input.unverifiedFiles ?? []) if (f.trim()) unverifiedSet.add(f.trim())
  // Never falsely classify an unverified edit as verified when both lists include the same path.
  for (const uf of unverifiedSet) verifiedSet.delete(uf)

  for (const b of input.blockers ?? []) {
    const cleaned = sanitizeForeignSessionIds(b, stripIds)
    if (cleaned && !blockers.includes(cleaned)) blockers.push(cleaned)
  }
  if (blockers.length === 0 && !checksFresh && unverifiedSet.size > 0) {
    blockers.push("Recent workspace edits occurred after the last verified test run.")
  }

  const verifiedFiles = [...verifiedSet]
  const unverifiedFiles = [...unverifiedSet]
  const intentPivotSummary: string[] = []
  for (const pivot of input.intentPivots ?? []) {
    const formatted = formatPivotInput(pivot, stripIds)
    if (formatted && !intentPivotSummary.includes(formatted)) intentPivotSummary.push(formatted)
  }
  const focusSpans: string[] = []
  for (const span of input.focusSpans ?? []) {
    const formatted = formatFocusSpan(span)
    if (formatted) {
      const sanitized = sanitizeForeignSessionIds(formatted, stripIds)
      if (!focusSpans.includes(sanitized)) focusSpans.push(sanitized)
    }
  }

  let goal = sanitizeForeignSessionIds(input.goal, stripIds) || "Continue active work"

  const buildCandidate = (tokenEstimate: number): PortableHandoffPacket => {
    const base: PortableHandoffPacket = {
      targetHarnessId, targetHarnessLabel,
      ...(input.sourceHarnessId ? { sourceHarnessId: input.sourceHarnessId } : {}),
      goal, verifiedFiles, unverifiedFiles, blockers, intentPivotSummary, focusSpans,
      executionTier, tokenEstimate, maxTokenBudget,
      transplantedForeignSessionId: false, freshNativeTrajectory: true, confirmed: input.confirmed ?? false,
      markdown: "",
    }
    return { ...base, markdown: renderPortableHandoffMarkdown(base) }
  }

  const measureJsonTokens = (): number =>
    estimateTokensLocal(
      JSON.stringify({
        targetHarnessId, targetHarnessLabel, goal, verifiedFiles, unverifiedFiles,
        blockers, intentPivotSummary, focusSpans,
      }),
    )

  const measureTokens = (estimateHint = maxTokenBudget - 1): number =>
    Math.max(estimateTokensLocal(buildCandidate(estimateHint).markdown), measureJsonTokens())

  while (measureTokens() >= maxTokenBudget) {
    const excessChars = (measureTokens() - maxTokenBudget + 1) * 4
    if (targetHarnessLabel.length > 64) targetHarnessLabel = trimString(targetHarnessLabel, excessChars, 64)
    else if (intentPivotSummary.length > 2) intentPivotSummary.pop()
    else if (focusSpans.length > 3) focusSpans.pop()
    else if (verifiedFiles.length > 2) verifiedFiles.pop()
    else if (unverifiedFiles.length > 2) unverifiedFiles.pop()
    else if (blockers.length > 2) blockers.pop()
    else if (intentPivotSummary.length > 0) intentPivotSummary.pop()
    else if (focusSpans.length > 0) focusSpans.pop()
    else if (verifiedFiles.length > 1) verifiedFiles.pop()
    else if (unverifiedFiles.length > 1) unverifiedFiles.pop()
    else if (blockers.length > 1) blockers.pop()
    else if (blockers.length === 1 && blockers[0]!.length > 24) blockers[0] = trimString(blockers[0]!, excessChars, 24)
    else if (goal.length > 24) goal = trimString(goal, excessChars, 24)
    else if (blockers.length > 0) blockers.pop()
    else if (unverifiedFiles.length > 0) unverifiedFiles.pop()
    else if (verifiedFiles.length > 0) verifiedFiles.pop()
    else if (goal.length > 8) goal = trimString(goal, excessChars, 8)
    else if (targetHarnessLabel.length > 8) targetHarnessLabel = trimString(targetHarnessLabel, excessChars, 8)
    else break
  }

  let tokenEstimate = measureTokens()
  let finalized = buildCandidate(tokenEstimate)
  const jsonTokens = measureJsonTokens()
  for (let i = 0; i < 3; i += 1) {
    const actual = Math.max(estimateTokensLocal(finalized.markdown), jsonTokens)
    if (actual === tokenEstimate) break
    tokenEstimate = actual
    finalized = buildCandidate(tokenEstimate)
  }
  if (tokenEstimate >= maxTokenBudget) {
    throw new HandoffBoundaryError(
      `Handoff packet minimal required fields (${tokenEstimate} tok) cannot fit under maxTokenBudget (${maxTokenBudget} tok).`,
    )
  }
  return finalized
}

const HANDOFF_INVARIANT_BASE = {
  sourceSessionMutated: false,
  transplantedForeignSessionId: false,
  freshNativeTrajectory: true,
} as const

function buildHandoffFailure(
  mode: "refused_quarantined" | "refused_invalid_packet" | "failed_dispatch",
  tier: HandoffExecutionTier,
  packet: HandoffPacket | PortableHandoffPacket,
  notice: string,
  error: string,
): CrossHarnessHandoffResult {
  return { ok: false, mode, tier, packet, ...HANDOFF_INVARIANT_BASE, notice, error }
}

export async function executeCrossHarnessHandoff(
  input: ExecuteCrossHarnessHandoffInput,
): Promise<CrossHarnessHandoffResult> {
  const meta = extractTargetMeta(input.targetHarness)
  const tier = classifyHandoffExecutionTier(input.targetHarness, { optedInAcpPeers: input.optedInAcpPeers })

  if (meta.quarantined && input.allowQuarantined !== true) {
    const reason = meta.quarantineReason ?? "Listed in registry quarantine.json"
    return buildHandoffFailure(
      "refused_quarantined", tier, input.packet,
      `${meta.label} (${meta.id}) is Quarantined (${reason}) — refusing handoff and preserving packet.`,
      `Quarantined target harness: ${meta.id}`,
    )
  }

  const rawPacket = input.packet as unknown as Record<string, unknown>
  const rawBudget = input.packet.maxTokenBudget
  const effectiveBudget =
    Number.isFinite(rawBudget) && rawBudget >= 64 && rawBudget <= MAX_HANDOFF_PACKET_TOKENS
      ? Math.min(rawBudget, MAX_HANDOFF_PACKET_TOKENS)
      : -1
  const clipboardText = renderPortableHandoffMarkdown(input.packet)
  const measuredTokens = estimateTokensLocal(clipboardText)
  const rawMarkdownTokens =
    typeof rawPacket.markdown === "string" && rawPacket.markdown.length > 0
      ? estimateTokensLocal(rawPacket.markdown)
      : 0

  if (
    rawPacket.transplantedForeignSessionId !== false ||
    rawPacket.freshNativeTrajectory !== true ||
    effectiveBudget < 64 ||
    !Number.isFinite(input.packet.tokenEstimate) ||
    input.packet.tokenEstimate < 0 ||
    input.packet.tokenEstimate >= effectiveBudget ||
    measuredTokens >= effectiveBudget ||
    rawMarkdownTokens >= effectiveBudget
  ) {
    return buildHandoffFailure(
      "refused_invalid_packet", tier, input.packet,
      "Refused handoff packet: violates < 1,200 token budget or fresh native trajectory invariant.",
      "Invalid handoff packet invariants",
    )
  }

  if (containsForeignSessionToken(input.packet, clipboardText)) {
    return buildHandoffFailure(
      "refused_invalid_packet", tier, input.packet,
      "Refused handoff packet: contains a foreign session ID in rendered or prose fields.",
      "Foreign session ID detected in handoff packet",
    )
  }

  if (tier === "tier2_staged") {
    const jsonBundle = JSON.stringify({
      targetHarnessId: input.packet.targetHarnessId,
      targetHarnessLabel: input.packet.targetHarnessLabel,
      tier, goal: input.packet.goal,
      verifiedFiles: input.packet.verifiedFiles,
      unverifiedFiles: input.packet.unverifiedFiles,
      blockers: input.packet.blockers,
      intentPivotSummary: "intentPivotSummary" in input.packet ? input.packet.intentPivotSummary : [],
      focusSpans: "focusSpans" in input.packet ? input.packet.focusSpans : [],
      tokenEstimate: input.packet.tokenEstimate,
      maxTokenBudget: input.packet.maxTokenBudget,
      transplantedForeignSessionId: false,
      freshNativeTrajectory: true,
    }, null, 2)
    return {
      ok: true, mode: "staged_copyable", tier: "tier2_staged", packet: input.packet,
      clipboardText, jsonBundle, ...HANDOFF_INVARIANT_BASE,
      notice: `Staged copyable handoff packet for ${meta.label} (${input.packet.tokenEstimate}/${input.packet.maxTokenBudget} tok; live Tier-2 launch lands in CTL5-03).`,
    }
  }

  if (!input.client) {
    return buildHandoffFailure(
      "failed_dispatch", "tier1_live", input.packet,
      `Live Tier-1 handoff to ${meta.label} requires an active OpenCode host client.`,
      "Host client unavailable for Tier-1 live handoff",
    )
  }

  if (!input.client.session.create) {
    return buildHandoffFailure(
      "failed_dispatch", "tier1_live", input.packet,
      "Host client does not support session.create for live handoff.",
      "session.create unavailable",
    )
  }

  try {
    const worktreeRoot = input.worktreeRoot ?? input.directory ?? process.cwd()
    const created = await input.client.session.create({
      location: { directory: worktreeRoot },
      title: input.title ?? `Handoff: ${input.packet.goal.slice(0, 64)}`,
    })
    const inboxItem = await input.client.session.prompt({
      sessionID: created.id,
      text: clipboardText,
      delivery: "steer",
      ...(input.resume !== undefined ? { resume: input.resume } : {}),
    })
    return {
      ok: true, mode: "tier1_live_dispatched", tier: "tier1_live", packet: input.packet,
      sessionID: created.id, messageID: inboxItem.id, clipboardText, ...HANDOFF_INVARIANT_BASE,
      notice: `Started fresh native handoff session ${created.id} for ${input.packet.targetHarnessLabel}.`,
    }
  } catch (error) {
    const msg = errorMessageOf(error)
    return buildHandoffFailure("failed_dispatch", "tier1_live", input.packet, `Handoff dispatch failed: ${msg}`, msg)
  }
}

export function evaluateMidTurnSteerCapability(input: EvaluateMidTurnSteerInput): MidTurnSteerCapabilityResult {
  if (input.supportsInFlightSteer === true) {
    return {
      supported: true, mode: "in_flight_steer", targetLabel: input.targetLabel,
      reason: `${input.targetLabel} supports native in-flight mid-turn steering.`,
    }
  }
  const proto = input.protocolLabel || (input.protocolVersion ? `v${input.protocolVersion}` : "ACP v1")
  return {
    supported: false, mode: "degraded", fallbackAction: "cancel_and_reprompt",
    offerLabel: "Cancel & reprompt with carried context", targetLabel: input.targetLabel,
    reason: `${input.targetLabel} (${proto}) lacks native in-flight mid-turn steering; cancel the turn and reprompt with carried context.`,
    carriedPacket: input.packet ?? null,
  }
}

function mapAvailabilityToReadiness(resolved: ResolvedHarnessEntry): HarnessReadiness {
  if (resolved.isQuarantined || resolved.availability === "quarantined") return "Quarantined"
  if (resolved.availability === "ready") return "Ready"
  if (resolved.availability === "auth_required") return "Auth required"
  return "Not installed"
}

export function toCockpitHarnessEntry(resolved: ResolvedHarnessEntry): RegistryHarnessEntry {
  return {
    id: resolved.id, name: resolved.name, registryVersion: resolved.registryVersion,
    distributionKind: resolved.channel, installCommand: resolved.installCommand,
    expectedSha256: resolved.expectedSha256, integrityVerdict: resolved.integrityVerdict,
    authModes: resolved.authMethods, protocolVersion: resolved.protocolVersion ?? 1,
    protocolProbeLabel: resolved.protocolProbeLabel === "v1-verified" ? "v1-verified" : "unprobed",
    localCliPath: resolved.localOverride?.executablePath ?? null,
    localCliVersion: resolved.localOverride?.version ?? null,
    hostOverrideNote: resolved.hostOverrideNote, readiness: mapAvailabilityToReadiness(resolved),
    quarantined: resolved.isQuarantined, quarantineReason: resolved.quarantine?.reason ?? null,
  }
}

export function projectRegistryCatalogToCockpitHarnesses(
  entriesOrSnapshot: readonly ResolvedHarnessEntry[] | RegistryCatalogSnapshot,
): readonly RegistryHarnessEntry[] {
  const entries: readonly ResolvedHarnessEntry[] =
    "entries" in entriesOrSnapshot && Array.isArray(entriesOrSnapshot.entries)
      ? entriesOrSnapshot.entries
      : (entriesOrSnapshot as readonly ResolvedHarnessEntry[])
  return entries.map((entry) => toCockpitHarnessEntry(entry))
}
