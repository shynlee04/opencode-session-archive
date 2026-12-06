import { budgetPromptSection, estimateTokens, normalizeRepoPath } from "./errors.ts"
import { classifyHumanStatusTone } from "./sanitize.ts"
import { scrubPortableText } from "./scrubber.ts"
import type {
  AssignmentState,
  ChangeSector,
  DevelopmentStage,
  ExecutionRunStatus,
  IntentClass,
  OrchestrationPattern,
  PivotKind,
  WorkflowLoopExitStatus,
  WorkflowLoopKind,
} from "./types.ts"

export type TrajectoryEdgeKind =
  | "edited_same_files"
  | "foreign_bridge"
  | "shared_artifact"
  | "same_branch"

export type TrajectoryStatusTone = "ok" | "warn" | "error" | "neutral"
export type TrajectoryMentionIcon = "sessions-stack" | "branch" | "task" | "link"
export type TrajectoryMentionNodeKind = "session" | "turn" | "loop" | "subagent" | "related_run"
export type TrajectoryCanvasNodeKind = "repo_root" | "session" | "turn" | "subagent" | "related_run"

export interface TrajectoryLoopNode {
  readonly workflowLoopId: string
  readonly parentLoopId: string | null
  readonly loopKind: WorkflowLoopKind
  readonly orchestrationPattern: OrchestrationPattern
  readonly stage: DevelopmentStage
  readonly exitGateStatus: WorkflowLoopExitStatus
  readonly startedAt: number
  readonly endedAt: number | null
  readonly durationMs: number
}

export interface TrajectorySubagentNode {
  readonly dispatchId: string
  readonly childRunId: string | null
  readonly parentRunId: string
  readonly turnSeq: number
  readonly role: string
  readonly harness: string
  readonly modelRef: string | null
  readonly title: string
  readonly status: ExecutionRunStatus | string
  readonly inputPrompt: string
  readonly outputSummary: string
  readonly touchedFiles: readonly string[]
  readonly commitShas: readonly string[]
  readonly deliverableCardPath: string | null
  readonly startedAt: number
  readonly endedAt: number | null
  readonly durationMs: number
}

export interface TrajectoryCommitNode {
  readonly commitSha: string
  readonly shortSha: string
  readonly summary: string
  readonly sector: ChangeSector
  readonly committedAt: number
  readonly fileCount: number
  readonly paths: readonly string[]
}

export interface TrajectoryTurnNode {
  readonly turnId: string
  readonly runId: string
  readonly turnSeq: number
  readonly startedAt: number
  readonly endedAt: number | null
  readonly durationMs: number
  readonly pivotKind: PivotKind
  readonly intentClass: IntentClass
  readonly promptHeadline: string
  readonly inputPrompt: string
  readonly assistantOutcomeSummary: string
  readonly agentLabel: string
  readonly harness: string
  readonly loopKind: WorkflowLoopKind | null
  readonly loopStatus: WorkflowLoopExitStatus | null
  readonly loops: readonly TrajectoryLoopNode[]
  readonly subagents: readonly TrajectorySubagentNode[]
  readonly commits: readonly TrajectoryCommitNode[]
  readonly touchedFiles: readonly string[]
  readonly counts: {
    readonly commits: number
    readonly files: number
    readonly subagents: number
  }
}

export interface RelatedCrossHarnessRun {
  readonly runId: string
  readonly opencodeSessionId: string | null
  readonly title: string
  readonly harness: string
  readonly modelRef: string | null
  readonly branch: string | null
  readonly headSha: string | null
  readonly status: ExecutionRunStatus | string
  readonly edgeKind: TrajectoryEdgeKind
  readonly edgeLabel: string
  readonly sharedTargets: readonly string[]
  readonly startedAt: number
  readonly endedAt: number | null
  readonly durationMs: number
  readonly summary: string
}

export interface SessionTrajectory {
  readonly projectId: string
  readonly sessionId: string
  readonly runId: string
  readonly opencodeSessionId: string | null
  readonly workstreamId: string | null
  readonly workstreamTitle: string | null
  readonly assignmentState: AssignmentState
  readonly candidateWorkstreamIds: readonly string[]
  readonly title: string
  readonly harness: string
  readonly modelRef: string | null
  readonly branch: string | null
  readonly headSha: string | null
  readonly shortSha: string | null
  readonly status: ExecutionRunStatus | string
  readonly statusLabel: string
  readonly statusTone: TrajectoryStatusTone
  readonly startedAt: number
  readonly endedAt: number | null
  readonly durationMs: number
  readonly turns: readonly TrajectoryTurnNode[]
  readonly relatedRuns: readonly RelatedCrossHarnessRun[]
  readonly touchedFiles: readonly string[]
  readonly commits: readonly TrajectoryCommitNode[]
  readonly totalSubagents: number
  readonly foreignBridge?: {
    readonly hostRunId: string
    readonly foreignRunId: string
    readonly foreignHarness: string
    readonly bridgeKind: string
  } | null
}

export interface RecentHumanSessionSummary {
  readonly runId: string
  readonly sessionId: string
  readonly opencodeSessionId: string | null
  readonly title: string
  readonly harness: string
  readonly modelRef: string | null
  readonly branch: string | null
  readonly headSha: string | null
  readonly moduleScope: string | null
  readonly stage: DevelopmentStage
  readonly workstreamId: string | null
  readonly workstreamTitle: string | null
  readonly tickets: readonly string[]
  readonly verificationStatus: string
  readonly verificationTone: TrajectoryStatusTone
  readonly status: ExecutionRunStatus | string
  readonly startedAt: number
  readonly endedAt: number | null
  readonly durationMs: number
  readonly turnCount: number
  readonly subagentCount: number
  readonly commitCount: number
  readonly summary: string
  readonly touchedFiles: readonly string[]
}

export interface TrajectoryMentionNode {
  readonly kind: TrajectoryMentionNodeKind
  readonly id: string
  readonly title: string
  readonly sessionId?: string | null
  readonly runId?: string | null
  readonly turnSeq?: number | null
  readonly role?: string | null
  readonly harness?: string | null
  readonly modelRef?: string | null
  readonly branch?: string | null
  readonly headSha?: string | null
  readonly loopKind?: string | null
  readonly status?: string | null
  readonly edgeKind?: TrajectoryEdgeKind | null
  readonly files?: readonly string[]
  readonly commitShas?: readonly string[]
  readonly summary?: string | null
  readonly inputPrompt?: string | null
  readonly outputSummary?: string | null
}

export interface TrajectoryMentionPayload {
  readonly type: "note"
  readonly origin: string
  readonly commentID: string
  readonly label: string
  readonly title: string
  readonly subtitle: string
  readonly icon: TrajectoryMentionIcon
  readonly subject: string
  readonly comment: ""
}

export interface TrajectoryCanvasNode {
  readonly id: string
  readonly kind: TrajectoryCanvasNodeKind
  readonly parentId: string | null
  readonly label: string
  readonly subtitle: string
  readonly harness: string | null
  readonly modelRef: string | null
  readonly status: string
  readonly statusTone: TrajectoryStatusTone
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly depth: number
  readonly collapsed: boolean
  readonly hiddenChildCount: number
  readonly expandable: boolean
  readonly opencodeSessionId: string | null
  readonly startedAt: number | null
  readonly endedAt: number | null
  readonly durationMs: number
  readonly inputText: string
  readonly outputText: string
  readonly files: readonly string[]
  readonly commitShas: readonly string[]
  readonly mentionNode: TrajectoryMentionNode
}

export interface TrajectoryCanvasEdge {
  readonly id: string
  readonly fromId: string
  readonly toId: string
  readonly kind: "hierarchy" | TrajectoryEdgeKind
  readonly label: string
}

export interface TrajectoryCanvasGraph {
  readonly anchorId: string
  readonly width: number
  readonly height: number
  readonly nodes: readonly TrajectoryCanvasNode[]
  readonly edges: readonly TrajectoryCanvasEdge[]
}

export interface BlankSessionPulse {
  readonly repoName: string
  readonly branch: string | null
  readonly headSha: string | null
  readonly shortSha: string | null
  readonly verificationLabel: string
  readonly verificationTone: TrajectoryStatusTone
  readonly materialDirtyCount: number
  readonly activeRunCount: number
}

export interface BlankSessionTrajectoryState {
  readonly ok: true
  readonly state: "blank"
  readonly project_id: string
  readonly session_id: string
  readonly trajectory: null
  readonly pulse: BlankSessionPulse
  readonly recent_sessions: readonly RecentHumanSessionSummary[]
  readonly canvas: TrajectoryCanvasGraph
}

export interface HumanSessionFilterInput {
  readonly depth?: number | null
  readonly parent_run_id?: string | null
  readonly parentRunId?: string | null
  readonly title?: string | null
  readonly promptText?: string | null
  readonly role?: string | null
  readonly harness?: string | null
}

export const MAX_TRAJECTORY_MENTION_TOKENS = 250

const EDGE_LABELS: Readonly<Record<TrajectoryEdgeKind, string>> = {
  edited_same_files: "edited same files",
  foreign_bridge: "foreign bridge",
  shared_artifact: "shared artifact",
  same_branch: "same branch",
}

const BARE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const INTERNAL_ID_TITLE_RE = /^(?:ses_[A-Za-z0-9_-]+|run_[a-z0-9-]+_[0-9a-f]{8,}|conv_[A-Za-z0-9_-]+)$/i
export const SUBAGENT_PROMPT_PREFIX_RE =
  /^(?:you are (?:a |an |the )?(?:subagent|delegated|autonomous|tdd|code-review|research|planner|executor|reviewer)\b|you are running as a subagent\b|\[subagent\b|<subagent\b|role:\s*(?:executor|researcher|reviewer|planner|judge|verifier)\b)/i
export const BARE_CONTINUATION_RE =
  /^(?:please\s+)?(?:continue|resume|proceed|keep\s+going|go\s+on|next(?:\s+step)?|carry\s+on)(?:\s+with(?:\s+this|\s+that|\s+it)?)?[.!?]*$/i
const NOISE_SESSION_TITLE_RE =
  /^(?:what(?:'s| is)?\s+next\??|ok|okay|yes|no|hi|hello|ping|test|status|thanks?)[.!?]*$/i
const CONTROL_CHARS_RE = /[\r\n\t\x00-\x1f\x7f]+/g

export function formatTrajectoryEdgeLabel(kind: TrajectoryEdgeKind): string {
  return EDGE_LABELS[kind]
}

export function isHumanTopLevelSession(run: HumanSessionFilterInput): boolean {
  if (typeof run.depth === "number" && Number.isFinite(run.depth) && run.depth > 0) {
    return false
  }
  const parentId = (run.parent_run_id ?? run.parentRunId ?? "").trim()
  if (parentId.length > 0) {
    return false
  }
  if ((run.role ?? "").trim().toLowerCase() === "subagent") {
    return false
  }
  const title = (run.title ?? "").replace(/\s+/g, " ").trim()
  const prompt = (run.promptText ?? "").replace(/\s+/g, " ").trim()
  const primary = title || prompt
  if (!primary) return false
  if (BARE_UUID_RE.test(primary) || INTERNAL_ID_TITLE_RE.test(primary)) return false
  if (SUBAGENT_PROMPT_PREFIX_RE.test(primary)) return false
  if (prompt && SUBAGENT_PROMPT_PREFIX_RE.test(prompt)) return false
  if (NOISE_SESSION_TITLE_RE.test(primary) || BARE_CONTINUATION_RE.test(primary)) return false
  return true
}

function cleanSingleLineMeta(raw: string | null | undefined): string {
  if (!raw) return ""
  return raw.replace(CONTROL_CHARS_RE, " ").replace(/\s{2,}/g, " ").trim()
}

function compactSingleLine(raw: string | null | undefined, maxChars = 96): string {
  const clean = cleanSingleLineMeta(raw)
  if (!clean) return ""
  return clean.length <= maxChars ? clean : `${clean.slice(0, maxChars - 1).trimEnd()}…`
}

function scrubMentionText(raw: string | null | undefined): string {
  if (!raw) return ""
  return scrubPortableText(raw, { allowSecretOnly: true })
}

function safeNonNegativeInt(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0
}

function formatHarnessDisplay(harness: string | null | undefined): string {
  const clean = (harness ?? "").trim().toLowerCase()
  if (!clean) return "Session"
  if (clean === "opencode") return "OpenCode"
  if (clean === "antigravity") return "Antigravity"
  if (clean === "claude-code" || clean === "claude") return "Claude"
  if (clean === "devin") return "Devin"
  if (clean === "codex") return "Codex"
  if (clean === "cursor") return "Cursor"
  if (clean === "t3code" || clean === "t3") return "T3"
  return clean.charAt(0).toUpperCase() + clean.slice(1)
}

function iconForMentionKind(kind: TrajectoryMentionNodeKind): TrajectoryMentionIcon {
  switch (kind) {
    case "session":
      return "sessions-stack"
    case "turn":
    case "loop":
      return "branch"
    case "subagent":
      return "task"
    case "related_run":
      return "link"
  }
}

function normalizeMultiLineText(raw: string | null | undefined): string {
  if (!raw) return ""
  return raw
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

export function buildTrajectoryMentionNote(origin: string, node: TrajectoryMentionNode): TrajectoryMentionPayload {
  const cleanOrigin = cleanSingleLineMeta(origin) || "hivemind-substrate"
  const cleanId = cleanSingleLineMeta(node.id) || "unknown"
  const cleanSessionId = cleanSingleLineMeta(node.sessionId)
  const cleanRunId = cleanSingleLineMeta(node.runId)
  const cleanHarness = cleanSingleLineMeta(node.harness)
  const cleanRole = cleanSingleLineMeta(node.role)
  const cleanModelRef = cleanSingleLineMeta(node.modelRef)
  const cleanBranch = cleanSingleLineMeta(node.branch)
  const cleanHeadSha = cleanSingleLineMeta(node.headSha)
  const cleanLoopKind = cleanSingleLineMeta(node.loopKind)
  const title =
    compactSingleLine(scrubMentionText(node.title), 96) || `${formatHarnessDisplay(cleanHarness)} ${node.kind}`
  const harnessLabel = formatHarnessDisplay(cleanHarness)
  const shortSha = cleanHeadSha ? cleanHeadSha.slice(0, 7) : ""
  const branchRef = cleanBranch ? (shortSha ? `${cleanBranch}@${shortSha}` : cleanBranch) : shortSha
  const files = [...new Set((node.files ?? []).map((f) => normalizeRepoPath(cleanSingleLineMeta(f))).filter(Boolean))]
  const commits = [...new Set((node.commitShas ?? []).map((c) => cleanSingleLineMeta(c).slice(0, 7)).filter(Boolean))]
  const validTurnSeq =
    typeof node.turnSeq === "number" && Number.isFinite(node.turnSeq) && node.turnSeq > 0
      ? Math.trunc(node.turnSeq)
      : null
  const turnSuffix = validTurnSeq !== null ? ` (T${validTurnSeq})` : ""

  const labelTitle = compactSingleLine(title, 36)
  const label = `@${harnessLabel} · ${labelTitle}${turnSuffix}`

  const subtitleParts: string[] = []
  if (branchRef) subtitleParts.push(branchRef)
  if (cleanHarness) subtitleParts.push(cleanHarness.toLowerCase())
  if (cleanRole) subtitleParts.push(cleanRole)
  if (node.kind === "loop" && cleanLoopKind) subtitleParts.push(cleanLoopKind)
  if (node.edgeKind) subtitleParts.push(formatTrajectoryEdgeLabel(node.edgeKind))
  if (files.length > 0) subtitleParts.push(`${files.length} ${files.length === 1 ? "file" : "files"}`)
  const subtitle = subtitleParts.join(" · ") || node.kind

  const headerLines: string[] = []
  headerLines.push(`# Hivemind Trajectory Anchor (${node.kind})`)
  headerLines.push(`Title: ${title}`)
  if (cleanSessionId) headerLines.push(`Session: ${cleanSessionId}`)
  let idLabel: string
  switch (node.kind) {
    case "subagent":
      idLabel = `Subagent: ${cleanId}${cleanRunId ? ` (run ${cleanRunId})` : ""}`
      break
    case "turn":
      idLabel = `Turn: ${cleanId}${validTurnSeq !== null ? ` #${validTurnSeq}` : ""}${cleanRunId ? ` (run ${cleanRunId})` : ""}`
      break
    case "loop":
      idLabel = `Loop: ${cleanId}${cleanLoopKind ? ` (${cleanLoopKind})` : ""}${cleanRunId ? ` (run ${cleanRunId})` : ""}`
      break
    case "session":
    case "related_run":
      idLabel = `Run: ${cleanRunId || cleanId}`
      break
  }
  headerLines.push(idLabel)
  if (cleanHarness || cleanModelRef || cleanRole) {
    const actorParts = [
      cleanHarness ? `harness=${cleanHarness}` : "",
      cleanRole ? `role=${cleanRole}` : "",
      cleanModelRef ? `model=${cleanModelRef}` : "",
    ].filter(Boolean)
    headerLines.push(`Actor: ${actorParts.join(" · ")}`)
  }
  if (branchRef) headerLines.push(`Branch: ${branchRef}`)
  if (node.edgeKind) headerLines.push(`Relation: ${formatTrajectoryEdgeLabel(node.edgeKind)}`)
  if (commits.length > 0) headerLines.push(`Commits: ${commits.slice(0, 6).join(", ")}`)
  if (files.length > 0) headerLines.push(`Files: ${files.slice(0, 8).join(", ")}`)

  const detailText =
    normalizeMultiLineText(scrubMentionText(node.summary)) ||
    normalizeMultiLineText(scrubMentionText(node.outputSummary)) ||
    normalizeMultiLineText(scrubMentionText(node.inputPrompt))

  const headerBlock = headerLines.join("\n")
  let subject = headerBlock
  if (detailText) {
    const headerTokens = estimateTokens(headerBlock)
    const remainingBudget = MAX_TRAJECTORY_MENTION_TOKENS - headerTokens - 6
    if (remainingBudget > 12) {
      const budgetedDetail = budgetPromptSection(detailText, remainingBudget).text
      subject = `${headerBlock}\n\nSummary:\n${budgetedDetail}`
    }
  }
  if (estimateTokens(subject) > MAX_TRAJECTORY_MENTION_TOKENS) {
    subject = budgetPromptSection(subject, MAX_TRAJECTORY_MENTION_TOKENS).text
  }

  return {
    type: "note",
    origin: cleanOrigin,
    commentID: `hm-mention-${node.kind}-${cleanId}`,
    label,
    title,
    subtitle,
    icon: iconForMentionKind(node.kind),
    subject,
    comment: "",
  }
}

const NODE_WIDTH = 224
const NODE_HEIGHT = 76
const COL_GAP = 72
const ROW_GAP = 24
const PADDING_X = 32
const PADDING_Y = 32
const MAX_VISIBLE_TURNS = 24
const MAX_VISIBLE_SUBAGENTS_PER_TURN = 16
const MAX_VISIBLE_RELATED = 12

export function computeTrajectoryCanvasLayout(
  trajectory: SessionTrajectory | null,
  expandedNodeIds?: ReadonlySet<string> | readonly string[],
  recentSessions: readonly RecentHumanSessionSummary[] = [],
  repoName = "Repository",
): TrajectoryCanvasGraph {
  const expanded =
    expandedNodeIds instanceof Set ? expandedNodeIds : new Set(expandedNodeIds ?? [])
  const nodes: TrajectoryCanvasNode[] = []
  const edges: TrajectoryCanvasEdge[] = []

  if (!trajectory) {
    const rootId = "repo:root"
    const seenRecent = new Set<string>()
    const uniqueRecent: RecentHumanSessionSummary[] = []
    for (const sess of recentSessions) {
      if (seenRecent.has(sess.runId)) continue
      seenRecent.add(sess.runId)
      uniqueRecent.push(sess)
    }
    const visibleRecent = uniqueRecent.slice(0, 12)
    const rootY = PADDING_Y + Math.max(0, Math.floor(((Math.max(1, visibleRecent.length) - 1) * (NODE_HEIGHT + ROW_GAP)) / 2))
    nodes.push({
      id: rootId,
      kind: "repo_root",
      parentId: null,
      label: compactSingleLine(repoName, 40) || "Repository",
      subtitle: `${uniqueRecent.length} recent human ${uniqueRecent.length === 1 ? "session" : "sessions"}`,
      harness: null,
      modelRef: null,
      status: "idle",
      statusTone: "neutral",
      x: PADDING_X,
      y: rootY,
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      depth: 0,
      collapsed: false,
      hiddenChildCount: Math.max(0, uniqueRecent.length - visibleRecent.length),
      expandable: false,
      opencodeSessionId: null,
      startedAt: null,
      endedAt: null,
      durationMs: 0,
      inputText: "",
      outputText: "",
      files: [],
      commitShas: [],
      mentionNode: {
        kind: "session",
        id: rootId,
        title: repoName,
        summary: `${uniqueRecent.length} recent human sessions`,
      },
    })

    const colX = PADDING_X + NODE_WIDTH + COL_GAP
    visibleRecent.forEach((sess, idx) => {
      const nodeId = `session:${sess.runId}`
      const y = PADDING_Y + idx * (NODE_HEIGHT + ROW_GAP)
      const hiddenChildren = safeNonNegativeInt(sess.turnCount) + safeNonNegativeInt(sess.subagentCount)
      nodes.push({
        id: nodeId,
        kind: "session",
        parentId: rootId,
        label: compactSingleLine(sess.title, 44),
        subtitle: [sess.harness, sess.branch ?? "", sess.verificationStatus].filter(Boolean).join(" · "),
        harness: sess.harness,
        modelRef: sess.modelRef,
        status: sess.status,
        statusTone: sess.verificationTone,
        x: colX,
        y,
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
        depth: 1,
        collapsed: true,
        hiddenChildCount: hiddenChildren,
        expandable: false,
        opencodeSessionId: sess.opencodeSessionId,
        startedAt: sess.startedAt,
        endedAt: sess.endedAt,
        durationMs: sess.durationMs,
        inputText: sess.title,
        outputText: sess.summary,
        files: sess.touchedFiles,
        commitShas: [],
        mentionNode: {
          kind: "session",
          id: sess.runId,
          sessionId: sess.sessionId,
          runId: sess.runId,
          title: sess.title,
          harness: sess.harness,
          modelRef: sess.modelRef,
          branch: sess.branch,
          headSha: sess.headSha,
          files: sess.touchedFiles,
          summary: sess.summary,
        },
      })
      edges.push({
        id: `edge:${rootId}->${nodeId}`,
        fromId: rootId,
        toId: nodeId,
        kind: "hierarchy",
        label: sess.stage,
      })
    })

    const maxX = nodes.reduce((acc, n) => Math.max(acc, n.x + n.width), PADDING_X + NODE_WIDTH)
    const maxY = nodes.reduce((acc, n) => Math.max(acc, n.y + n.height), PADDING_Y + NODE_HEIGHT)
    return {
      anchorId: rootId,
      width: maxX + PADDING_X,
      height: maxY + PADDING_Y,
      nodes,
      edges,
    }
  }

  const rootId = `session:${trajectory.runId}`
  const seenTurnIds = new Set<string>()
  const uniqueTurns: TrajectoryTurnNode[] = []
  for (const turn of trajectory.turns) {
    if (seenTurnIds.has(turn.turnId)) continue
    seenTurnIds.add(turn.turnId)
    uniqueTurns.push(turn)
  }
  const visibleTurns = uniqueTurns.slice(0, MAX_VISIBLE_TURNS)

  const col0X = PADDING_X
  const col1X = col0X + NODE_WIDTH + COL_GAP
  const col2X = col1X + NODE_WIDTH + COL_GAP

  let cursorY = PADDING_Y
  const turnNodes: TrajectoryCanvasNode[] = []
  const subagentNodes: TrajectoryCanvasNode[] = []
  const turnYs: number[] = []

  for (const turn of visibleTurns) {
    const turnId = `turn:${turn.turnId}`
    const isExpanded = expanded.has(turnId)
    const seenSubIds = new Set<string>()
    const uniqueSubagents: TrajectorySubagentNode[] = []
    for (const sub of turn.subagents) {
      if (seenSubIds.has(sub.dispatchId)) continue
      seenSubIds.add(sub.dispatchId)
      uniqueSubagents.push(sub)
    }
    const visibleSubs = isExpanded ? uniqueSubagents.slice(0, MAX_VISIBLE_SUBAGENTS_PER_TURN) : []
    const hiddenSubCount = isExpanded
      ? Math.max(0, uniqueSubagents.length - visibleSubs.length)
      : uniqueSubagents.length
    const bandRows = Math.max(1, visibleSubs.length)
    const bandHeight = bandRows * NODE_HEIGHT + (bandRows - 1) * ROW_GAP
    const turnY = cursorY + Math.floor((bandHeight - NODE_HEIGHT) / 2)
    turnYs.push(turnY)

    const turnSeqSafe = safeNonNegativeInt(turn.turnSeq)
    const subCountSafe = safeNonNegativeInt(turn.counts?.subagents)
    const turnCommitShas = turn.commits.map((c) => c.commitSha)
    turnNodes.push({
      id: turnId,
      kind: "turn",
      parentId: rootId,
      label: `T${turnSeqSafe} · ${compactSingleLine(turn.promptHeadline || turn.inputPrompt, 34)}`,
      subtitle: [
        turn.harness,
        turn.loopKind ?? turn.pivotKind,
        subCountSafe > 0 ? `${subCountSafe} sub` : "",
      ]
        .filter(Boolean)
        .join(" · "),
      harness: turn.harness,
      modelRef: trajectory.modelRef,
      status: turn.loopStatus ?? trajectory.status,
      statusTone: classifyHumanStatusTone(turn.loopStatus ?? trajectory.status),
      x: col1X,
      y: turnY,
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      depth: 1,
      collapsed: !isExpanded,
      hiddenChildCount: hiddenSubCount,
      expandable: uniqueSubagents.length > 0,
      opencodeSessionId: trajectory.opencodeSessionId,
      startedAt: turn.startedAt,
      endedAt: turn.endedAt,
      durationMs: turn.durationMs,
      inputText: turn.inputPrompt,
      outputText: turn.assistantOutcomeSummary,
      files: turn.touchedFiles,
      commitShas: turnCommitShas,
      mentionNode: {
        kind: "turn",
        id: turn.turnId,
        sessionId: trajectory.sessionId,
        runId: trajectory.runId,
        turnSeq: turnSeqSafe,
        title: turn.promptHeadline || turn.inputPrompt,
        harness: turn.harness,
        modelRef: trajectory.modelRef,
        branch: trajectory.branch,
        headSha: trajectory.headSha,
        loopKind: turn.loopKind,
        files: turn.touchedFiles,
        commitShas: turnCommitShas,
        summary: turn.assistantOutcomeSummary || turn.inputPrompt,
        inputPrompt: turn.inputPrompt,
        outputSummary: turn.assistantOutcomeSummary,
      },
    })
    edges.push({
      id: `edge:${rootId}->${turnId}`,
      fromId: rootId,
      toId: turnId,
      kind: "hierarchy",
      label: `T${turnSeqSafe}`,
    })

    visibleSubs.forEach((sub, subIdx) => {
      const subId = `subagent:${sub.dispatchId}`
      const subY = cursorY + subIdx * (NODE_HEIGHT + ROW_GAP)
      subagentNodes.push({
        id: subId,
        kind: "subagent",
        parentId: turnId,
        label: `${sub.role} · ${compactSingleLine(sub.title, 30)}`,
        subtitle: [sub.harness, sub.modelRef ?? "", sub.status].filter(Boolean).join(" · "),
        harness: sub.harness,
        modelRef: sub.modelRef,
        status: sub.status,
        statusTone: classifyHumanStatusTone(sub.status),
        x: col2X,
        y: subY,
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
        depth: 2,
        collapsed: false,
        hiddenChildCount: 0,
        expandable: false,
        opencodeSessionId: null,
        startedAt: sub.startedAt,
        endedAt: sub.endedAt,
        durationMs: sub.durationMs,
        inputText: sub.inputPrompt,
        outputText: sub.outputSummary,
        files: sub.touchedFiles,
        commitShas: sub.commitShas,
        mentionNode: {
          kind: "subagent",
          id: sub.dispatchId,
          sessionId: trajectory.sessionId,
          runId: sub.childRunId ?? sub.parentRunId,
          turnSeq: safeNonNegativeInt(sub.turnSeq),
          role: sub.role,
          title: sub.title,
          harness: sub.harness,
          modelRef: sub.modelRef,
          branch: trajectory.branch,
          headSha: trajectory.headSha,
          status: sub.status,
          files: sub.touchedFiles,
          commitShas: sub.commitShas,
          summary: sub.outputSummary || sub.inputPrompt,
          inputPrompt: sub.inputPrompt,
          outputSummary: sub.outputSummary,
        },
      })
      edges.push({
        id: `edge:${turnId}->${subId}`,
        fromId: turnId,
        toId: subId,
        kind: "hierarchy",
        label: sub.role,
      })
    })

    cursorY += bandHeight + ROW_GAP
  }

  const relatedNodes: TrajectoryCanvasNode[] = []
  if (trajectory.relatedRuns.length > 0) {
    const relatedByRunId = new Map<string, { nodeIndex: number; edgeKeys: Set<string>; mergedFiles: Set<string> }>()
    let startedRelatedSection = false
    for (const rel of trajectory.relatedRuns) {
      const relId = `related:${rel.runId}`
      const edgeLabel = rel.edgeLabel || formatTrajectoryEdgeLabel(rel.edgeKind)
      const edgeId = `edge:${rootId}->${relId}:${rel.edgeKind}`
      const existing = relatedByRunId.get(rel.runId)
      if (existing) {
        if (!existing.edgeKeys.has(edgeId)) {
          existing.edgeKeys.add(edgeId)
          edges.push({
            id: edgeId,
            fromId: rootId,
            toId: relId,
            kind: rel.edgeKind,
            label: edgeLabel,
          })
        }
        let filesChanged = false
        for (const target of rel.sharedTargets) {
          if (!existing.mergedFiles.has(target)) {
            existing.mergedFiles.add(target)
            filesChanged = true
          }
        }
        if (filesChanged) {
          const prevNode = relatedNodes[existing.nodeIndex]!
          const merged = [...existing.mergedFiles]
          relatedNodes[existing.nodeIndex] = {
            ...prevNode,
            files: merged,
            mentionNode: { ...prevNode.mentionNode, files: merged },
          }
        }
        continue
      }
      if (relatedByRunId.size >= MAX_VISIBLE_RELATED) continue
      if (!startedRelatedSection) {
        if (turnNodes.length > 0) cursorY += Math.floor(ROW_GAP / 2)
        startedRelatedSection = true
      }
      const mergedFiles = new Set(rel.sharedTargets)
      const filesArr = [...mergedFiles]
      const nodeIndex = relatedNodes.length
      relatedByRunId.set(rel.runId, { nodeIndex, edgeKeys: new Set([edgeId]), mergedFiles })
      relatedNodes.push({
        id: relId,
        kind: "related_run",
        parentId: rootId,
        label: compactSingleLine(rel.title, 44),
        subtitle: [rel.harness, edgeLabel, rel.branch ?? ""].filter(Boolean).join(" · "),
        harness: rel.harness,
        modelRef: rel.modelRef,
        status: rel.status,
        statusTone: classifyHumanStatusTone(rel.status),
        x: col1X,
        y: cursorY,
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
        depth: 1,
        collapsed: true,
        hiddenChildCount: 0,
        expandable: false,
        opencodeSessionId: rel.opencodeSessionId,
        startedAt: rel.startedAt,
        endedAt: rel.endedAt,
        durationMs: rel.durationMs,
        inputText: rel.title,
        outputText: rel.summary,
        files: filesArr,
        commitShas: [],
        mentionNode: {
          kind: "related_run",
          id: rel.runId,
          sessionId: rel.opencodeSessionId ?? rel.runId,
          runId: rel.runId,
          title: rel.title,
          harness: rel.harness,
          modelRef: rel.modelRef,
          branch: rel.branch,
          headSha: rel.headSha,
          edgeKind: rel.edgeKind,
          files: filesArr,
          summary: rel.summary,
        },
      })
      edges.push({
        id: edgeId,
        fromId: rootId,
        toId: relId,
        kind: rel.edgeKind,
        label: edgeLabel,
      })
      cursorY += NODE_HEIGHT + ROW_GAP
    }
  }

  const rootY =
    turnYs.length > 0
      ? Math.floor((turnYs[0]! + turnYs[turnYs.length - 1]!) / 2)
      : PADDING_Y

  const rootCommitShas = trajectory.commits.map((c) => c.commitSha)
  const totalSubagentsSafe = safeNonNegativeInt(trajectory.totalSubagents)
  const rootNode: TrajectoryCanvasNode = {
    id: rootId,
    kind: "session",
    parentId: null,
    label: compactSingleLine(trajectory.title, 44),
    subtitle: [
      trajectory.branch ? `${trajectory.branch}${trajectory.shortSha ? `@${trajectory.shortSha}` : ""}` : "",
      trajectory.harness,
      trajectory.statusLabel,
    ]
      .filter(Boolean)
      .join(" · "),
    harness: trajectory.harness,
    modelRef: trajectory.modelRef,
    status: trajectory.status,
    statusTone: trajectory.statusTone,
    x: col0X,
    y: rootY,
    width: NODE_WIDTH,
    height: NODE_HEIGHT,
    depth: 0,
    collapsed: false,
    hiddenChildCount: Math.max(0, uniqueTurns.length - visibleTurns.length),
    expandable: false,
    opencodeSessionId: trajectory.opencodeSessionId,
    startedAt: trajectory.startedAt,
    endedAt: trajectory.endedAt,
    durationMs: trajectory.durationMs,
    inputText: uniqueTurns[0]?.inputPrompt ?? trajectory.title,
    outputText: uniqueTurns[uniqueTurns.length - 1]?.assistantOutcomeSummary ?? trajectory.statusLabel,
    files: trajectory.touchedFiles,
    commitShas: rootCommitShas,
    mentionNode: {
      kind: "session",
      id: trajectory.runId,
      sessionId: trajectory.sessionId,
      runId: trajectory.runId,
      title: trajectory.title,
      harness: trajectory.harness,
      modelRef: trajectory.modelRef,
      branch: trajectory.branch,
      headSha: trajectory.headSha,
      status: trajectory.statusLabel,
      files: trajectory.touchedFiles,
      commitShas: rootCommitShas,
      summary: `${uniqueTurns.length} turns · ${totalSubagentsSafe} subagents · ${trajectory.statusLabel}`,
    },
  }

  nodes.push(rootNode, ...turnNodes, ...subagentNodes, ...relatedNodes)
  const maxX = nodes.reduce((acc, n) => Math.max(acc, n.x + n.width), PADDING_X + NODE_WIDTH)
  const maxY = nodes.reduce((acc, n) => Math.max(acc, n.y + n.height), PADDING_Y + NODE_HEIGHT)
  return {
    anchorId: rootId,
    width: maxX + PADDING_X,
    height: maxY + PADDING_Y,
    nodes,
    edges,
  }
}
