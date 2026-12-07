import { ValidationError, budgetPromptSection, estimateTokens, normalizeRepoPath } from "./errors.ts"
import { sanitizeHumanText } from "./sanitize.ts"
import { scrubPortableText } from "./scrubber.ts"
import type { DevelopmentStage, E4AutoSplitSignalKind } from "./types.ts"

export const MAX_CONTINUITY_PACKET_TOKENS = 600
export const MAX_HANDOFF_PACKET_TOKENS = 1200
export const MAX_HANDOFF_MANIFEST_TOKENS = 800

const FOREIGN_SESSION_RE = /\b(?:thr|thread|conv|conversation|claude|cursor|ses)_[A-Za-z0-9_-]{3,}\b/g
const FOREIGN_SESSION_TEST_RE = /\b(?:thr|thread|conv|conversation|claude|cursor|ses)_[A-Za-z0-9_-]{3,}\b/

export interface PacketFocusSpan {
  readonly path: string
  readonly startLine: number
  readonly endLine: number
  readonly symbol?: string
}

export interface GitContinuityPacketInput {
  readonly repoName?: string
  readonly branch?: string | null
  readonly headSha?: string | null
  readonly goal: string
  readonly verifiedFiles?: readonly string[]
  readonly unverifiedFiles?: readonly string[]
  readonly blockers?: readonly string[]
  readonly pitfalls?: readonly string[]
  readonly recentCommits?: readonly string[]
  readonly focusSpans?: readonly (string | PacketFocusSpan)[]
  readonly stripSessionIds?: readonly string[]
  readonly maxTokenBudget?: number
}

export interface GitContinuityPacket {
  readonly repoName: string
  readonly branch: string | null
  readonly headSha: string | null
  readonly goal: string
  readonly verifiedFiles: readonly string[]
  readonly unverifiedFiles: readonly string[]
  readonly blockers: readonly string[]
  readonly pitfalls: readonly string[]
  readonly recentCommits: readonly string[]
  readonly focusSpans: readonly string[]
  readonly tokenEstimate: number
  readonly maxTokenBudget: number
  readonly transplantedForeignSessionId: false
  readonly freshNativeTrajectory: true
  readonly markdown: string
}

export interface HandoffPacketInput extends GitContinuityPacketInput {
  readonly targetHarnessId: string
  readonly targetHarnessLabel?: string
  readonly sourceHarnessId?: string
  readonly intentPivots?: readonly string[]
  readonly rejectForeignSessionIdsInProse?: boolean
  readonly transplantedForeignSessionId?: boolean
  readonly foreignSessionId?: string
  readonly freshNativeTrajectory?: boolean
}

export interface HandoffPacket extends GitContinuityPacket {
  readonly targetHarnessId: string
  readonly targetHarnessLabel: string
  readonly sourceHarnessId?: string
  readonly intentPivotSummary: readonly string[]
}

export interface HandoffValidationResult {
  readonly ok: boolean
  readonly errors: readonly string[]
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

export function containsForeignSessionId(text: string): boolean {
  return FOREIGN_SESSION_TEST_RE.test(text)
}

function stripForeignSessionIds(text: string, explicitIds: readonly string[]): string {
  let cleaned = text.replace(FOREIGN_SESSION_RE, "[fresh-session]")
  for (const id of explicitIds) {
    const trimmed = id.trim()
    if (trimmed.length >= 4) {
      cleaned = cleaned.replace(new RegExp(escapeRegExp(trimmed), "g"), "[fresh-session]")
    }
  }
  return sanitizeHumanText(cleaned)
}

function formatFocusSpan(raw: string | PacketFocusSpan): string | null {
  if (typeof raw === "string") {
    const trimmed = raw.trim()
    if (!trimmed) return null
    if (trimmed.startsWith("[") && trimmed.includes("]")) return trimmed
    const match = /^(.+?):L?(\d+)-L?(\d+)(?:\s+\((.+)\))?$/.exec(trimmed)
    if (match) {
      return `[${normalizeRepoPath(match[1]!)}:L${match[2]!}-L${match[3]!}]${match[4] ? ` (${match[4].trim()})` : ""}`
    }
    return `[${normalizeRepoPath(trimmed)}]`
  }
  const cleanPath = normalizeRepoPath(raw.path)
  if (!cleanPath) return null
  const start = Math.max(1, Math.trunc(raw.startLine))
  const end = Math.max(start, Math.trunc(raw.endLine))
  return `[${cleanPath}:L${start}-L${end}]${raw.symbol?.trim() ? ` (${raw.symbol.trim()})` : ""}`
}

function trimWithEllipsis(text: string, maxChars: number): string {
  if (maxChars <= 4) return text.slice(0, Math.max(1, maxChars))
  if (text.length <= maxChars) return text
  return `${text.slice(0, maxChars - 3).trimEnd()}...`
}

function partitionVerifiedAndUnverified(
  verifiedRaw: readonly string[] | undefined,
  unverifiedRaw: readonly string[] | undefined,
): { readonly verified: string[]; readonly unverified: string[] } {
  const unverifiedSet = new Set<string>()
  const verifiedSet = new Set<string>()
  for (const f of unverifiedRaw ?? []) {
    const norm = normalizeRepoPath(f)
    if (norm) unverifiedSet.add(norm)
  }
  for (const f of verifiedRaw ?? []) {
    const norm = normalizeRepoPath(f)
    if (norm && !unverifiedSet.has(norm)) verifiedSet.add(norm)
  }
  return { verified: [...verifiedSet], unverified: [...unverifiedSet] }
}

function renderContinuityMarkdown(packet: Omit<GitContinuityPacket, "markdown">): string {
  const lines = [
    `# Git Continuity (${packet.repoName}${packet.branch ? ` @ ${packet.branch}` : ""})`,
    `HEAD: \`${packet.headSha ? packet.headSha.slice(0, 12) : "unborn"}\` | Budget: ${packet.tokenEstimate}/${packet.maxTokenBudget} tok`,
    "",
    "## Goal",
    packet.goal,
  ]
  if (packet.recentCommits.length > 0) {
    lines.push("", "## Recent Commits", ...packet.recentCommits.map((c) => `- ${c}`))
  }
  if (packet.focusSpans.length > 0) {
    lines.push("", "## Focus", ...packet.focusSpans.map((s) => `- \`${s}\``))
  }
  if (packet.verifiedFiles.length > 0) {
    lines.push("", `## Verified (${packet.verifiedFiles.length})`, ...packet.verifiedFiles.map((f) => `- \`${f}\``))
  }
  if (packet.unverifiedFiles.length > 0) {
    lines.push("", `## Unverified (${packet.unverifiedFiles.length})`, ...packet.unverifiedFiles.map((f) => `- \`${f}\``))
  }
  if (packet.blockers.length > 0) {
    lines.push("", "## Blockers", ...packet.blockers.map((b) => `- ${b}`))
  }
  if (packet.pitfalls.length > 0) {
    lines.push("", "## Pitfalls", ...packet.pitfalls.map((p) => `- ${p}`))
  }
  return lines.join("\n")
}

function renderHandoffMarkdown(packet: Omit<HandoffPacket, "markdown">): string {
  const lines = [
    `# Handoff Packet -> ${packet.targetHarnessLabel} (fresh native trajectory)`,
    `Target: \`${packet.targetHarnessId}\` | Repo: \`${packet.repoName}\` | HEAD: \`${packet.headSha ? packet.headSha.slice(0, 12) : "unborn"}\` | Budget: ${packet.tokenEstimate}/${packet.maxTokenBudget} tok | Foreign session IDs copied: 0`,
    "",
    "## Goal",
    packet.goal,
  ]
  if (packet.intentPivotSummary.length > 0) {
    lines.push("", "## Intent Pivots", ...packet.intentPivotSummary.map((p) => `- ${p}`))
  }
  if (packet.focusSpans.length > 0) {
    lines.push("", "## Focus Spans", ...packet.focusSpans.map((s) => `- \`${s}\``))
  }
  lines.push(
    "",
    `## Verified Files (${packet.verifiedFiles.length})`,
    ...(packet.verifiedFiles.length > 0 ? packet.verifiedFiles.map((f) => `- \`${f}\``) : ["- none"]),
    "",
    `## Unverified Files (${packet.unverifiedFiles.length})`,
    ...(packet.unverifiedFiles.length > 0 ? packet.unverifiedFiles.map((f) => `- \`${f}\``) : ["- none"]),
    "",
    `## Blockers (${packet.blockers.length})`,
    ...(packet.blockers.length > 0 ? packet.blockers.map((b) => `- ${b}`) : ["- none"]),
  )
  if (packet.pitfalls.length > 0) {
    lines.push("", "## Pitfalls", ...packet.pitfalls.map((p) => `- ${p}`))
  }
  return lines.join("\n")
}

function shrinkArraysAndGoal(state: {
  goal: string
  verifiedFiles: string[]
  unverifiedFiles: string[]
  blockers: string[]
  pitfalls: string[]
  recentCommits: string[]
  focusSpans: string[]
  intentPivotSummary?: string[]
}): boolean {
  if (state.intentPivotSummary && state.intentPivotSummary.length > 2) {
    state.intentPivotSummary.pop()
    return true
  }
  if (state.pitfalls.length > 1) {
    state.pitfalls.pop()
    return true
  }
  if (state.recentCommits.length > 1) {
    state.recentCommits.pop()
    return true
  }
  if (state.focusSpans.length > 2) {
    state.focusSpans.pop()
    return true
  }
  if (state.verifiedFiles.length > 2) {
    state.verifiedFiles.pop()
    return true
  }
  if (state.unverifiedFiles.length > 2) {
    state.unverifiedFiles.pop()
    return true
  }
  if (state.blockers.length > 2) {
    state.blockers.pop()
    return true
  }
  if (state.intentPivotSummary && state.intentPivotSummary.length > 0) {
    state.intentPivotSummary.pop()
    return true
  }
  if (state.pitfalls.length > 0) {
    state.pitfalls.pop()
    return true
  }
  if (state.recentCommits.length > 0) {
    state.recentCommits.pop()
    return true
  }
  if (state.focusSpans.length > 0) {
    state.focusSpans.pop()
    return true
  }
  if (state.verifiedFiles.length > 0) {
    state.verifiedFiles.pop()
    return true
  }
  if (state.unverifiedFiles.length > 0) {
    state.unverifiedFiles.pop()
    return true
  }
  if (state.blockers.length > 1) {
    state.blockers.pop()
    return true
  }
  if (state.blockers.length === 1 && state.blockers[0]!.length > 24) {
    state.blockers[0] = trimWithEllipsis(state.blockers[0]!, Math.floor(state.blockers[0]!.length / 2))
    return true
  }
  if (state.blockers.length > 0) {
    state.blockers.pop()
    return true
  }
  if (state.goal.length > 24) {
    state.goal = trimWithEllipsis(state.goal, Math.floor(state.goal.length / 2))
    return true
  }
  return false
}

export function buildGitContinuityPacket(input: GitContinuityPacketInput): GitContinuityPacket {
  const maxTokenBudget = input.maxTokenBudget ?? MAX_CONTINUITY_PACKET_TOKENS
  if (!Number.isFinite(maxTokenBudget) || maxTokenBudget < 40 || maxTokenBudget > MAX_CONTINUITY_PACKET_TOKENS) {
    throw new ValidationError(
      `maxTokenBudget must be between 40 and ${MAX_CONTINUITY_PACKET_TOKENS}`,
      "maxTokenBudget",
    )
  }

  const stripIds = input.stripSessionIds ?? []
  const { verified, unverified } = partitionVerifiedAndUnverified(input.verifiedFiles, input.unverifiedFiles)
  const scrubField = (raw: string): string => scrubPortableText(raw, { allowSecretOnly: true })
  const state = {
    repoName: sanitizeHumanText(input.repoName ?? "repository", "repository"),
    branch: input.branch ? sanitizeHumanText(input.branch) : null,
    headSha: input.headSha?.trim() || null,
    goal: scrubField(stripForeignSessionIds(input.goal, stripIds)) || "Continue active work",
    verifiedFiles: verified,
    unverifiedFiles: unverified,
    blockers: (input.blockers ?? []).map((b) => scrubField(stripForeignSessionIds(b, stripIds))).filter(Boolean),
    pitfalls: (input.pitfalls ?? []).map((p) => scrubField(stripForeignSessionIds(p, stripIds))).filter(Boolean),
    recentCommits: (input.recentCommits ?? []).map((c) => scrubField(stripForeignSessionIds(c, stripIds))).filter(Boolean),
    focusSpans: (input.focusSpans ?? [])
      .map((s) => formatFocusSpan(s))
      .filter((s): s is string => Boolean(s))
      .map((s) => scrubField(stripForeignSessionIds(s, stripIds))),
  }

  const build = (est: number): GitContinuityPacket => {
    const base: Omit<GitContinuityPacket, "markdown"> = {
      ...state,
      tokenEstimate: est,
      maxTokenBudget,
      transplantedForeignSessionId: false,
      freshNativeTrajectory: true,
    }
    return { ...base, markdown: scrubPortableText(renderContinuityMarkdown(base), { allowSecretOnly: true }) }
  }

  let candidate = build(maxTokenBudget)
  while (estimateTokens(candidate.markdown) > maxTokenBudget) {
    if (!shrinkArraysAndGoal(state)) break
    candidate = build(estimateTokens(candidate.markdown))
  }

  let tokenEstimate = estimateTokens(candidate.markdown)
  let finalized = build(tokenEstimate)
  for (let i = 0; i < 3; i += 1) {
    const actual = estimateTokens(finalized.markdown)
    if (actual === tokenEstimate) break
    tokenEstimate = actual
    finalized = build(tokenEstimate)
  }

  if (finalized.tokenEstimate > maxTokenBudget) {
    const budgeted = budgetPromptSection(finalized.markdown, maxTokenBudget)
    finalized = { ...finalized, tokenEstimate: budgeted.tokens, markdown: budgeted.text }
  }

  return finalized
}

export function buildHandoffPacket(input: HandoffPacketInput): HandoffPacket {
  if (
    input.transplantedForeignSessionId === true ||
    (typeof input.foreignSessionId === "string" && input.foreignSessionId.trim().length > 0)
  ) {
    throw new ValidationError(
      "Cross-harness handoff forbids transplanting a foreign session ID",
      "transplantedForeignSessionId",
    )
  }
  if (input.freshNativeTrajectory === false) {
    throw new ValidationError(
      "Cross-harness handoff requires a fresh native trajectory",
      "freshNativeTrajectory",
    )
  }

  const targetHarnessId = input.targetHarnessId.trim()
  if (!targetHarnessId) {
    throw new ValidationError("targetHarnessId is required", "targetHarnessId")
  }

  if (input.rejectForeignSessionIdsInProse) {
    const rawStrings = [
      input.goal,
      input.targetHarnessLabel ?? "",
      ...(input.blockers ?? []),
      ...(input.pitfalls ?? []),
      ...(input.recentCommits ?? []),
      ...(input.intentPivots ?? []),
    ]
    for (const text of rawStrings) {
      if (containsForeignSessionId(text)) {
        throw new ValidationError(
          "Foreign session IDs (thr_/thread_/conv_/claude_/cursor_/ses_) are forbidden in handoff prose",
          "goal",
        )
      }
    }
  }

  const maxTokenBudget = input.maxTokenBudget ?? MAX_HANDOFF_PACKET_TOKENS
  if (!Number.isFinite(maxTokenBudget) || maxTokenBudget < 64 || maxTokenBudget > MAX_HANDOFF_PACKET_TOKENS) {
    throw new ValidationError(
      `maxTokenBudget must be between 64 and ${MAX_HANDOFF_PACKET_TOKENS}`,
      "maxTokenBudget",
    )
  }

  const stripIds = input.stripSessionIds ?? []
  const { verified, unverified } = partitionVerifiedAndUnverified(input.verifiedFiles, input.unverifiedFiles)
  const scrubField = (raw: string): string => scrubPortableText(raw, { allowSecretOnly: true })
  const state = {
    targetHarnessId,
    targetHarnessLabel:
      scrubField(stripForeignSessionIds(input.targetHarnessLabel ?? targetHarnessId, stripIds)) || targetHarnessId,
    ...(input.sourceHarnessId ? { sourceHarnessId: input.sourceHarnessId.trim() } : {}),
    repoName: sanitizeHumanText(input.repoName ?? "repository", "repository"),
    branch: input.branch ? sanitizeHumanText(input.branch) : null,
    headSha: input.headSha?.trim() || null,
    goal: scrubField(stripForeignSessionIds(input.goal, stripIds)) || "Continue active work",
    verifiedFiles: verified,
    unverifiedFiles: unverified,
    blockers: (input.blockers ?? []).map((b) => scrubField(stripForeignSessionIds(b, stripIds))).filter(Boolean),
    pitfalls: (input.pitfalls ?? []).map((p) => scrubField(stripForeignSessionIds(p, stripIds))).filter(Boolean),
    recentCommits: (input.recentCommits ?? []).map((c) => scrubField(stripForeignSessionIds(c, stripIds))).filter(Boolean),
    focusSpans: (input.focusSpans ?? [])
      .map((s) => formatFocusSpan(s))
      .filter((s): s is string => Boolean(s))
      .map((s) => scrubField(stripForeignSessionIds(s, stripIds))),
    intentPivotSummary: (input.intentPivots ?? [])
      .map((p) => scrubField(stripForeignSessionIds(p, stripIds)))
      .filter(Boolean),
  }

  const build = (est: number): HandoffPacket => {
    const base: Omit<HandoffPacket, "markdown"> = {
      ...state,
      tokenEstimate: est,
      maxTokenBudget,
      transplantedForeignSessionId: false,
      freshNativeTrajectory: true,
    }
    return { ...base, markdown: scrubPortableText(renderHandoffMarkdown(base), { allowSecretOnly: true }) }
  }

  let candidate = build(maxTokenBudget)
  while (estimateTokens(candidate.markdown) > maxTokenBudget) {
    if (!shrinkArraysAndGoal(state)) break
    candidate = build(estimateTokens(candidate.markdown))
  }

  let tokenEstimate = estimateTokens(candidate.markdown)
  let finalized = build(tokenEstimate)
  for (let i = 0; i < 3; i += 1) {
    const actual = estimateTokens(finalized.markdown)
    if (actual === tokenEstimate) break
    tokenEstimate = actual
    finalized = build(tokenEstimate)
  }

  if (finalized.tokenEstimate > maxTokenBudget) {
    const budgeted = budgetPromptSection(finalized.markdown, maxTokenBudget)
    finalized = { ...finalized, tokenEstimate: budgeted.tokens, markdown: budgeted.text }
  }

  return finalized
}

export function validateHandoffPacket(packet: HandoffPacket): HandoffValidationResult {
  const errors: string[] = []
  if (packet.transplantedForeignSessionId !== false) {
    errors.push("transplantedForeignSessionId must be false")
  }
  if (packet.freshNativeTrajectory !== true) {
    errors.push("freshNativeTrajectory must be true")
  }
  if (packet.tokenEstimate > MAX_HANDOFF_PACKET_TOKENS || estimateTokens(packet.markdown) > MAX_HANDOFF_PACKET_TOKENS) {
    errors.push(`Packet exceeds ${MAX_HANDOFF_PACKET_TOKENS} token ceiling`)
  }
  const fields = [
    packet.targetHarnessLabel,
    packet.goal,
    ...packet.verifiedFiles,
    ...packet.unverifiedFiles,
    ...packet.blockers,
    ...packet.pitfalls,
    ...packet.recentCommits,
    ...packet.focusSpans,
    ...packet.intentPivotSummary,
    packet.markdown,
  ]
  if (fields.some((value) => containsForeignSessionId(value))) {
    errors.push("Packet prose or fields contain a foreign session identifier")
  }
  return { ok: errors.length === 0, errors }
}

// --- E4 Evidence-First Raw-Markdown HandoffBundle ---

export interface HandoffDeliverableItem {
  readonly dispatchId: string
  readonly role: string
  readonly modelRef?: string | null
  readonly taskTitle: string
  readonly promptAnchor: string
  readonly cardPath: string
  readonly verdict?: string
}

export interface HandoffAttachmentRef {
  readonly sha256: string
  readonly originalName: string
  readonly durablePath: string
  readonly mimeType?: string
  readonly bytes?: number
}

export interface HandoffBundleInput {
  readonly repoName?: string
  readonly branch?: string | null
  readonly headSha?: string | null
  readonly workstreamNamespace?: string | null
  readonly stageFrom?: DevelopmentStage | string
  readonly stageTo?: DevelopmentStage | string
  readonly triggerSignal?: E4AutoSplitSignalKind | string
  readonly intentPivots?: readonly string[]
  readonly rejectedClaims?: readonly string[]
  readonly deliverables?: readonly HandoffDeliverableItem[]
  readonly recentCommits?: readonly string[]
  readonly verifiedFiles?: readonly string[]
  readonly unverifiedFiles?: readonly string[]
  readonly blockers?: readonly string[]
  readonly pitfalls?: readonly string[]
  readonly attachments?: readonly HandoffAttachmentRef[]
  readonly draftText?: string
  readonly maxEvidenceTokenBudget?: number
  readonly transplantedForeignSessionId?: boolean
  readonly foreignSessionId?: string
  readonly freshNativeTrajectory?: boolean
}

export interface HandoffManifestResult {
  readonly repoName: string
  readonly branch: string | null
  readonly headSha: string | null
  readonly workstreamNamespace: string | null
  readonly stageFrom: string
  readonly stageTo: string
  readonly triggerSignal: string
  readonly intentPivots: readonly string[]
  readonly rejectedClaims: readonly string[]
  readonly deliverables: readonly HandoffDeliverableItem[]
  readonly recentCommits: readonly string[]
  readonly verifiedFiles: readonly string[]
  readonly unverifiedFiles: readonly string[]
  readonly blockers: readonly string[]
  readonly pitfalls: readonly string[]
  readonly attachments: readonly HandoffAttachmentRef[]
  readonly draftText: string
  readonly evidenceTokenEstimate: number
  readonly maxEvidenceTokenBudget: number
  readonly transplantedForeignSessionId: false
  readonly freshNativeTrajectory: true
  readonly manifestMarkdown: string
  readonly fullPromptMarkdown: string
}

function renderEvidenceManifestMarkdown(state: {
  readonly repoName: string
  readonly branch: string | null
  readonly headSha: string | null
  readonly workstreamNamespace: string | null
  readonly stageFrom: string
  readonly stageTo: string
  readonly triggerSignal: string
  readonly intentPivots: readonly string[]
  readonly rejectedClaims: readonly string[]
  readonly deliverables: readonly HandoffDeliverableItem[]
  readonly recentCommits: readonly string[]
  readonly verifiedFiles: readonly string[]
  readonly unverifiedFiles: readonly string[]
  readonly blockers: readonly string[]
  readonly pitfalls: readonly string[]
  readonly attachments: readonly HandoffAttachmentRef[]
  readonly evidenceTokenEstimate: number
  readonly maxEvidenceTokenBudget: number
}): string {
  const headLabel = state.headSha ? state.headSha.slice(0, 12) : "unborn"
  const lines = [
    `# Handoff Manifest (${state.repoName}${state.branch ? ` @ ${state.branch}` : ""})`,
    `HEAD: \`${headLabel}\` | Stage: \`${state.stageFrom} -> ${state.stageTo}\` | Signal: \`${state.triggerSignal}\` | Evidence: ${state.evidenceTokenEstimate}/${state.maxEvidenceTokenBudget} tok | transplantedForeignSessionId: false`,
  ]
  if (state.workstreamNamespace) {
    lines.push(`Workstream: \`${state.workstreamNamespace}\``)
  }

  lines.push("", "## Intent Pivot & Rejected-Ideas Spine")
  if (state.intentPivots.length === 0 && state.rejectedClaims.length === 0) {
    lines.push("- none")
  } else {
    for (const pivot of state.intentPivots) lines.push(`- Pivot: ${pivot}`)
    for (const rejected of state.rejectedClaims) lines.push(`- DO NOT RE-PROPOSE: ${rejected}`)
  }

  lines.push("", `## Completed Subagent Prompt-to-Deliverable Index (${state.deliverables.length})`)
  if (state.deliverables.length === 0) {
    lines.push("- none")
  } else {
    for (const d of state.deliverables) {
      const modelNote = d.modelRef ? ` (${d.modelRef})` : ""
      const verdictNote = d.verdict ? ` [${d.verdict}]` : ""
      lines.push(
        `- \`${d.dispatchId}\` ${d.role}${modelNote}${verdictNote}: ${d.taskTitle} — prompt: "${d.promptAnchor}" -> \`${d.cardPath}\``,
      )
    }
  }

  lines.push("", "## Landed /atomic-git-commit Batches & Verified/Unverified Paths")
  for (const commit of state.recentCommits) {
    lines.push(`- Commit: ${commit}`)
  }
  lines.push(`- Verified (${state.verifiedFiles.length}): ${state.verifiedFiles.length > 0 ? state.verifiedFiles.map((f) => `\`${f}\``).join(", ") : "none"}`)
  lines.push(`- Unverified (${state.unverifiedFiles.length}): ${state.unverifiedFiles.length > 0 ? state.unverifiedFiles.map((f) => `\`${f}\``).join(", ") : "none"}`)
  for (const b of state.blockers) lines.push(`- Blocker: ${b}`)
  for (const p of state.pitfalls) lines.push(`- Pitfall: ${p}`)

  lines.push("", `## Auto-Included Attachments (${state.attachments.length})`)
  if (state.attachments.length === 0) {
    lines.push("- none")
  } else {
    for (const att of state.attachments) {
      const mimeNote = att.mimeType ? ` (${att.mimeType})` : ""
      lines.push(`- ${att.originalName}${mimeNote} -> \`${att.durablePath}\` (sha256: \`${att.sha256.slice(0, 12)}\`)`)
    }
  }

  return lines.join("\n")
}

function shrinkEvidenceState(state: {
  intentPivots: string[]
  rejectedClaims: string[]
  deliverables: HandoffDeliverableItem[]
  recentCommits: string[]
  verifiedFiles: string[]
  unverifiedFiles: string[]
  blockers: string[]
  pitfalls: string[]
  attachments: HandoffAttachmentRef[]
}): boolean {
  // First compact long deliverable prompt anchors instead of popping deliverables
  for (let i = 0; i < state.deliverables.length; i += 1) {
    const d = state.deliverables[i]!
    if (d.promptAnchor.length > 72) {
      state.deliverables[i] = { ...d, promptAnchor: trimWithEllipsis(d.promptAnchor, 64) }
      return true
    }
  }
  if (state.pitfalls.length > 1) {
    state.pitfalls.pop()
    return true
  }
  if (state.recentCommits.length > 2) {
    state.recentCommits.pop()
    return true
  }
  if (state.blockers.length > 2) {
    state.blockers.pop()
    return true
  }
  if (state.intentPivots.length > 2) {
    state.intentPivots.pop()
    return true
  }
  if (state.verifiedFiles.length > 3) {
    state.verifiedFiles.pop()
    return true
  }
  if (state.unverifiedFiles.length > 3) {
    state.unverifiedFiles.pop()
    return true
  }
  if (state.pitfalls.length > 0) {
    state.pitfalls.pop()
    return true
  }
  if (state.recentCommits.length > 1) {
    state.recentCommits.pop()
    return true
  }
  if (state.blockers.length > 0) {
    state.blockers.pop()
    return true
  }
  if (state.intentPivots.length > 1) {
    state.intentPivots.pop()
    return true
  }
  if (state.verifiedFiles.length > 1) {
    state.verifiedFiles.pop()
    return true
  }
  if (state.unverifiedFiles.length > 1) {
    state.unverifiedFiles.pop()
    return true
  }
  if (state.deliverables.length > 1) {
    state.deliverables.pop()
    return true
  }
  if (state.rejectedClaims.length > 1) {
    state.rejectedClaims.pop()
    return true
  }
  if (state.attachments.length > 1) {
    state.attachments.pop()
    return true
  }
  if (state.recentCommits.length > 0) {
    state.recentCommits.pop()
    return true
  }
  if (state.intentPivots.length > 0) {
    state.intentPivots.pop()
    return true
  }
  if (state.verifiedFiles.length > 0) {
    state.verifiedFiles.pop()
    return true
  }
  if (state.unverifiedFiles.length > 0) {
    state.unverifiedFiles.pop()
    return true
  }
  if (state.deliverables.length > 0) {
    state.deliverables.pop()
    return true
  }
  if (state.rejectedClaims.length > 0) {
    state.rejectedClaims.pop()
    return true
  }
  if (state.attachments.length > 0) {
    state.attachments.pop()
    return true
  }
  return false
}

/**
 * Builds an evidence-first raw-Markdown HandoffBundle MANIFEST.md (<= 800 tok).
 * Budgets historical evidence exclusively BEFORE appending draftText once below the manifest fence.
 * NEVER calls sanitizeHumanText() on agent-bound MANIFEST.md or draftText.
 */
export function buildEvidenceFirstHandoffManifest(input: HandoffBundleInput): HandoffManifestResult {
  if (
    input.transplantedForeignSessionId === true ||
    (typeof input.foreignSessionId === "string" && input.foreignSessionId.trim().length > 0)
  ) {
    throw new ValidationError(
      "Cross-harness handoff forbids transplanting a foreign session ID",
      "transplantedForeignSessionId",
    )
  }
  if (input.freshNativeTrajectory === false) {
    throw new ValidationError(
      "Cross-harness handoff requires a fresh native trajectory",
      "freshNativeTrajectory",
    )
  }

  const maxEvidenceTokenBudget = input.maxEvidenceTokenBudget ?? MAX_HANDOFF_MANIFEST_TOKENS
  if (
    !Number.isFinite(maxEvidenceTokenBudget) ||
    maxEvidenceTokenBudget < 64 ||
    maxEvidenceTokenBudget > MAX_HANDOFF_MANIFEST_TOKENS
  ) {
    throw new ValidationError(
      `maxEvidenceTokenBudget must be between 64 and ${MAX_HANDOFF_MANIFEST_TOKENS}`,
      "maxEvidenceTokenBudget",
    )
  }

  const { verified, unverified } = partitionVerifiedAndUnverified(input.verifiedFiles, input.unverifiedFiles)
  const scrubLine = (raw: string): string => scrubPortableText(raw.trim(), { allowSecretOnly: true })
  const state = {
    repoName: (input.repoName ?? "repository").trim() || "repository",
    branch: input.branch?.trim() || null,
    headSha: input.headSha?.trim() || null,
    workstreamNamespace: input.workstreamNamespace?.trim() || null,
    stageFrom: String(input.stageFrom ?? "implement").trim() || "implement",
    stageTo: String(input.stageTo ?? "implement").trim() || "implement",
    triggerSignal: String(input.triggerSignal ?? "STAGE_TRANSITION").trim() || "STAGE_TRANSITION",
    intentPivots: (input.intentPivots ?? []).map(scrubLine).filter(Boolean),
    rejectedClaims: (input.rejectedClaims ?? []).map(scrubLine).filter(Boolean),
    deliverables: (input.deliverables ?? []).map((d) => ({
      ...d,
      cardPath: normalizeRepoPath(d.cardPath) || d.cardPath.trim(),
      taskTitle: scrubLine(d.taskTitle),
      promptAnchor: scrubLine(d.promptAnchor),
    })),
    recentCommits: (input.recentCommits ?? []).map(scrubLine).filter(Boolean),
    verifiedFiles: verified,
    unverifiedFiles: unverified,
    blockers: (input.blockers ?? []).map(scrubLine).filter(Boolean),
    pitfalls: (input.pitfalls ?? []).map(scrubLine).filter(Boolean),
    attachments: (input.attachments ?? []).map((a) => ({
      ...a,
      durablePath: a.durablePath.trim(),
      originalName: a.originalName.trim(),
    })),
  }

  const render = (est: number): string =>
    scrubPortableText(
      renderEvidenceManifestMarkdown({
        ...state,
        evidenceTokenEstimate: est,
        maxEvidenceTokenBudget,
      }),
      { allowSecretOnly: true },
    )

  let manifestMarkdown = render(maxEvidenceTokenBudget)
  while (estimateTokens(manifestMarkdown) > maxEvidenceTokenBudget) {
    if (!shrinkEvidenceState(state)) break
    manifestMarkdown = render(estimateTokens(manifestMarkdown))
  }

  let evidenceTokenEstimate = estimateTokens(manifestMarkdown)
  manifestMarkdown = render(evidenceTokenEstimate)
  for (let i = 0; i < 3; i += 1) {
    const actual = estimateTokens(manifestMarkdown)
    if (actual === evidenceTokenEstimate) break
    evidenceTokenEstimate = actual
    manifestMarkdown = render(evidenceTokenEstimate)
  }

  if (evidenceTokenEstimate > maxEvidenceTokenBudget) {
    const budgeted = budgetPromptSection(manifestMarkdown, maxEvidenceTokenBudget)
    manifestMarkdown = scrubPortableText(budgeted.text, { allowSecretOnly: true })
    evidenceTokenEstimate = estimateTokens(manifestMarkdown)
  }

  const draftText = scrubPortableText(input.draftText ?? "", { allowSecretOnly: true })
  const fullPromptMarkdown =
    draftText.trim().length > 0
      ? `${manifestMarkdown}\n\n---\n\n## Next Turn Draft\n\n${draftText}`
      : manifestMarkdown

  return {
    ...state,
    draftText,
    evidenceTokenEstimate,
    maxEvidenceTokenBudget,
    transplantedForeignSessionId: false,
    freshNativeTrajectory: true,
    manifestMarkdown,
    fullPromptMarkdown,
  }
}
