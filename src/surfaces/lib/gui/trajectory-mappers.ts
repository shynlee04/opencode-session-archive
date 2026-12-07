import {
  classifyHumanStatusTone,
  computeTrajectoryCanvasLayout,
  formatTrajectoryEdgeLabel,
  type ChangeSector,
  type DevelopmentStage,
  type IntentClass,
  type OrchestrationPattern,
  type PivotKind,
  type RecentHumanSessionSummary,
  type RelatedCrossHarnessRun,
  type SessionTrajectory,
  type TrajectoryCommitNode,
  type TrajectoryEdgeKind,
  type TrajectoryLoopNode,
  type TrajectoryMentionNodeKind,
  type TrajectoryStatusTone,
  type TrajectoryTurnNode,
  type WorkflowLoopExitStatus,
  type WorkflowLoopKind,
} from "../../../core/index.ts"
import type { IpcClient } from "@opencode/plugin/gui"
import type {
  BlankSessionPulseDto,
  DaemonIpc,
  DaemonStatus,
  GetRecentHumanSessionsInput,
  HubResponse,
  RecentHumanSessionDto,
  RecentHumanSessionsResponse,
  RelatedCrossHarnessRunDto,
  SessionTrajectoryDto,
  SessionTrajectoryResponse,
  TrajectoryCanvasGraphDto,
  TrajectoryCommitDto,
  TrajectoryLoopDto,
  TrajectorySubagentDto,
  TrajectoryTurnDto,
} from "./ipc-contract.ts"
import type { PathLike } from "./launcher.ts"
import { bool, isRecord, makeEmptyHub, nnum, nstr, num, recs, str, strs } from "./response-mappers.ts"

const TONE_MAP: Readonly<Record<string, TrajectoryStatusTone>> = {
  ok: "ok",
  warn: "warn",
  error: "error",
  neutral: "neutral",
}

const EDGE_KIND_MAP: Readonly<Record<string, TrajectoryEdgeKind>> = {
  edited_same_files: "edited_same_files",
  foreign_bridge: "foreign_bridge",
  shared_artifact: "shared_artifact",
  same_branch: "same_branch",
}

const CANVAS_EDGE_KIND_MAP: Readonly<Record<string, "hierarchy" | TrajectoryEdgeKind>> = {
  hierarchy: "hierarchy",
  edited_same_files: "edited_same_files",
  foreign_bridge: "foreign_bridge",
  shared_artifact: "shared_artifact",
  same_branch: "same_branch",
}

const MENTION_KIND_MAP: Readonly<Record<string, TrajectoryMentionNodeKind>> = {
  session: "session",
  turn: "turn",
  loop: "loop",
  subagent: "subagent",
  related_run: "related_run",
}

const CANVAS_NODE_KIND_MAP: Readonly<Record<string, "repo_root" | "session" | "turn" | "subagent" | "related_run">> = {
  repo_root: "repo_root",
  session: "session",
  turn: "turn",
  subagent: "subagent",
  related_run: "related_run",
}

const SECTOR_MAP: Readonly<Record<string, ChangeSector>> = {
  code: "code",
  test: "test",
  docs: "docs",
  config: "config",
  infra: "infra",
  generated: "generated",
}

const STAGE_MAP: Readonly<Record<string, DevelopmentStage>> = {
  intake: "intake",
  research: "research",
  design: "design",
  spec: "spec",
  implement: "implement",
  review: "review",
  remediate: "remediate",
  verify: "verify",
  commit: "commit",
  uat: "uat",
  closed: "closed",
}

const LOOP_KIND_MAP: Readonly<Record<string, WorkflowLoopKind>> = {
  delivery: "delivery",
  discovery: "discovery",
  research: "research",
  design: "design",
  breakdown: "breakdown",
  spec: "spec",
  ticket_sync: "ticket_sync",
  implement: "implement",
  tdd: "tdd",
  review_remediate: "review_remediate",
  debug: "debug",
  verify: "verify",
  commit: "commit",
  uat: "uat",
  triage: "triage",
  handoff: "handoff",
}

const ORCH_PATTERN_MAP: Readonly<Record<string, OrchestrationPattern>> = {
  interactive: "interactive",
  teamwork: "teamwork",
  boost: "boost",
  swarm: "swarm",
  workflow: "workflow",
  subagent: "subagent",
  headless: "headless",
}

const LOOP_EXIT_MAP: Readonly<Record<string, WorkflowLoopExitStatus>> = {
  open: "open",
  passed: "passed",
  failed: "failed",
  blocked: "blocked",
  changes_requested: "changes_requested",
  uat_pending: "uat_pending",
  closed: "closed",
}

const PIVOT_KIND_MAP: Readonly<Record<string, PivotKind>> = {
  initial: "initial",
  refine: "refine",
  pivot: "pivot",
  reject: "reject",
  approve: "approve",
  steer: "steer",
}

const INTENT_CLASS_MAP: Readonly<Record<string, IntentClass>> = {
  new_capability: "new_capability",
  architecture_redesign: "architecture_redesign",
  bug_fix: "bug_fix",
  bug_triage: "bug_triage",
  deep_debug: "deep_debug",
  spec_slicing: "spec_slicing",
  slice_implementation: "slice_implementation",
  audit_review: "audit_review",
  refactor: "refactor",
  verification_gate: "verification_gate",
  atomic_commit_closure: "atomic_commit_closure",
  uat_acceptance: "uat_acceptance",
  doc_alignment: "doc_alignment",
  onboarding: "onboarding",
  continuation: "continuation",
}

export function normalizeDirPath(raw: string | null | undefined): string {
  return (raw ?? "").trim().replace(/[\\/]+$/, "")
}

export function matchProjectByDirectory(projects: readonly Record<string, unknown>[], directory: string): string | null {
  const normDir = normalizeDirPath(directory)
  if (!normDir) return null
  let bestId: string | null = null
  let bestLen = -1
  for (const p of projects) {
    const root = normalizeDirPath(str(p, "canonical_root"))
    if (root && (normDir === root || normDir.startsWith(`${root}/`)) && root.length > bestLen) {
      const id = str(p, "project_id")
      if (id) {
        bestId = id
        bestLen = root.length
      }
    }
  }
  return bestId
}

export function repoNameFromDir(directory: string, pathMod: PathLike): string {
  const clean = normalizeDirPath(directory)
  if (!clean) return "Repository"
  if (typeof pathMod.basename === "function") return pathMod.basename(clean) || "Repository"
  const idx = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"))
  return idx === -1 ? clean : clean.slice(idx + 1) || "Repository"
}

export function buildRecentSessionsQueryString(input: GetRecentHumanSessionsInput): string {
  const params = new URLSearchParams()
  if (input.query?.trim()) params.set("q", input.query.trim())
  if (input.branch?.trim()) params.set("branch", input.branch.trim())
  if (input.moduleId?.trim()) params.set("module", input.moduleId.trim())
  if (input.stage?.trim()) params.set("stage", input.stage.trim())
  if (input.status?.trim()) params.set("status", input.status.trim())
  if (input.harness?.trim()) params.set("harness", input.harness.trim())
  if (typeof input.limit === "number" && Number.isFinite(input.limit) && input.limit > 0) {
    params.set("limit", String(Math.trunc(input.limit)))
  }
  return params.toString()
}

export function makeOfflineTrajectory(
  daemonStatus: DaemonStatus,
  sessionId: string,
  error: string | null,
): SessionTrajectoryResponse {
  return {
    ok: false,
    daemonStatus,
    state: daemonStatus === "stopped" ? "offline" : "error",
    ...(error !== null ? { error } : {}),
    project_id: "",
    session_id: sessionId,
    trajectory: null,
    pulse: null,
    recent_sessions: [],
    canvas: null,
  }
}

export function makeBlankFallbackTrajectory(
  sessionId: string,
  directory: string,
  pathMod: PathLike,
): SessionTrajectoryResponse {
  const name = repoNameFromDir(directory, pathMod)
  return {
    ok: true,
    daemonStatus: "running",
    state: "blank",
    project_id: "",
    session_id: sessionId,
    trajectory: null,
    pulse: {
      repoName: name,
      branch: null,
      headSha: null,
      shortSha: null,
      verificationLabel: "No receipt",
      verificationTone: "neutral",
      materialDirtyCount: 0,
      activeRunCount: 0,
    },
    recent_sessions: [],
    canvas: computeTrajectoryCanvasLayout(null, undefined, [], name),
  }
}

function mapTone(raw: unknown, fallbackLabel: string): TrajectoryStatusTone {
  if (typeof raw === "string" && raw in TONE_MAP) return TONE_MAP[raw]!
  return classifyHumanStatusTone(fallbackLabel)
}

function mapLoopDto(raw: Record<string, unknown>): TrajectoryLoopDto {
  return {
    workflowLoopId: str(raw, "workflowLoopId") ?? "",
    parentLoopId: nstr(raw, "parentLoopId"),
    loopKind: str(raw, "loopKind") ?? "implement",
    orchestrationPattern: str(raw, "orchestrationPattern") ?? "interactive",
    stage: str(raw, "stage") ?? "implement",
    exitGateStatus: str(raw, "exitGateStatus") ?? "open",
    startedAt: num(raw, "startedAt") ?? 0,
    endedAt: nnum(raw, "endedAt"),
    durationMs: num(raw, "durationMs") ?? 0,
  }
}

function mapSubagentDto(raw: Record<string, unknown>): TrajectorySubagentDto {
  return {
    dispatchId: str(raw, "dispatchId") ?? "",
    childRunId: nstr(raw, "childRunId"),
    parentRunId: str(raw, "parentRunId") ?? "",
    turnSeq: num(raw, "turnSeq") ?? 1,
    role: str(raw, "role") ?? "subagent",
    harness: str(raw, "harness") ?? "opencode",
    modelRef: nstr(raw, "modelRef"),
    title: str(raw, "title") ?? "Subagent",
    status: str(raw, "status") ?? "completed",
    inputPrompt: str(raw, "inputPrompt") ?? "",
    outputSummary: str(raw, "outputSummary") ?? "",
    touchedFiles: strs(raw, "touchedFiles"),
    commitShas: strs(raw, "commitShas"),
    deliverableCardPath: nstr(raw, "deliverableCardPath"),
    startedAt: num(raw, "startedAt") ?? 0,
    endedAt: nnum(raw, "endedAt"),
    durationMs: num(raw, "durationMs") ?? 0,
  }
}

function mapCommitDto(raw: Record<string, unknown>): TrajectoryCommitDto {
  const sha = str(raw, "commitSha") ?? ""
  return {
    commitSha: sha,
    shortSha: str(raw, "shortSha") ?? sha.slice(0, 7),
    summary: str(raw, "summary") ?? "",
    sector: str(raw, "sector") ?? "code",
    committedAt: num(raw, "committedAt") ?? 0,
    fileCount: num(raw, "fileCount") ?? 0,
    paths: strs(raw, "paths"),
  }
}

function mapTurnDto(raw: Record<string, unknown>): TrajectoryTurnDto {
  const countsRec = isRecord(raw.counts) ? raw.counts : {}
  const commits = recs(raw, "commits").map(mapCommitDto)
  const subagents = recs(raw, "subagents").map(mapSubagentDto)
  const touchedFiles = strs(raw, "touchedFiles")
  return {
    turnId: str(raw, "turnId") ?? "",
    runId: str(raw, "runId") ?? "",
    turnSeq: num(raw, "turnSeq") ?? 1,
    startedAt: num(raw, "startedAt") ?? 0,
    endedAt: nnum(raw, "endedAt"),
    durationMs: num(raw, "durationMs") ?? 0,
    pivotKind: str(raw, "pivotKind") ?? "initial",
    intentClass: str(raw, "intentClass") ?? "continuation",
    promptHeadline: str(raw, "promptHeadline") ?? "",
    inputPrompt: str(raw, "inputPrompt") ?? "",
    assistantOutcomeSummary: str(raw, "assistantOutcomeSummary") ?? "",
    agentLabel: str(raw, "agentLabel") ?? "lead",
    harness: str(raw, "harness") ?? "opencode",
    loopKind: nstr(raw, "loopKind"),
    loopStatus: nstr(raw, "loopStatus"),
    loops: recs(raw, "loops").map(mapLoopDto),
    subagents,
    commits,
    touchedFiles,
    counts: {
      commits: num(countsRec, "commits") ?? commits.length,
      files: num(countsRec, "files") ?? touchedFiles.length,
      subagents: num(countsRec, "subagents") ?? subagents.length,
    },
  }
}

function mapRelatedRunDto(raw: Record<string, unknown>): RelatedCrossHarnessRunDto {
  const edgeKind = EDGE_KIND_MAP[str(raw, "edgeKind") ?? ""] ?? "same_branch"
  return {
    runId: str(raw, "runId") ?? "",
    opencodeSessionId: nstr(raw, "opencodeSessionId"),
    title: str(raw, "title") ?? "Related run",
    harness: str(raw, "harness") ?? "opencode",
    modelRef: nstr(raw, "modelRef"),
    branch: nstr(raw, "branch"),
    headSha: nstr(raw, "headSha"),
    status: str(raw, "status") ?? "completed",
    edgeKind,
    edgeLabel: str(raw, "edgeLabel") ?? formatTrajectoryEdgeLabel(edgeKind),
    sharedTargets: strs(raw, "sharedTargets"),
    startedAt: num(raw, "startedAt") ?? 0,
    endedAt: nnum(raw, "endedAt"),
    durationMs: num(raw, "durationMs") ?? 0,
    summary: str(raw, "summary") ?? "",
  }
}

function mapPulseDto(raw: unknown): BlankSessionPulseDto | null {
  if (!isRecord(raw)) return null
  const label = str(raw, "verificationLabel") ?? "No receipt"
  return {
    repoName: str(raw, "repoName") ?? "Repository",
    branch: nstr(raw, "branch"),
    headSha: nstr(raw, "headSha"),
    shortSha: nstr(raw, "shortSha"),
    verificationLabel: label,
    verificationTone: mapTone(raw.verificationTone, label),
    materialDirtyCount: num(raw, "materialDirtyCount") ?? 0,
    activeRunCount: num(raw, "activeRunCount") ?? 0,
  }
}

export function mapRecentSessionDto(raw: Record<string, unknown>): RecentHumanSessionDto {
  const verStatus = str(raw, "verificationStatus") ?? "No receipt"
  return {
    runId: str(raw, "runId") ?? "",
    sessionId: str(raw, "sessionId") ?? str(raw, "runId") ?? "",
    opencodeSessionId: nstr(raw, "opencodeSessionId"),
    title: str(raw, "title") ?? "Session",
    harness: str(raw, "harness") ?? "opencode",
    modelRef: nstr(raw, "modelRef"),
    branch: nstr(raw, "branch"),
    headSha: nstr(raw, "headSha"),
    moduleScope: nstr(raw, "moduleScope"),
    stage: str(raw, "stage") ?? "implement",
    workstreamId: nstr(raw, "workstreamId"),
    workstreamTitle: nstr(raw, "workstreamTitle"),
    tickets: strs(raw, "tickets"),
    verificationStatus: verStatus,
    verificationTone: mapTone(raw.verificationTone, verStatus),
    status: str(raw, "status") ?? "completed",
    startedAt: num(raw, "startedAt") ?? 0,
    endedAt: nnum(raw, "endedAt"),
    durationMs: num(raw, "durationMs") ?? 0,
    turnCount: num(raw, "turnCount") ?? 0,
    subagentCount: num(raw, "subagentCount") ?? 0,
    commitCount: num(raw, "commitCount") ?? 0,
    summary: str(raw, "summary") ?? "",
    touchedFiles: strs(raw, "touchedFiles"),
  }
}

function mapCanvasDto(raw: unknown): TrajectoryCanvasGraphDto | null {
  if (!isRecord(raw)) return null
  return {
    anchorId: str(raw, "anchorId") ?? "",
    width: num(raw, "width") ?? 480,
    height: num(raw, "height") ?? 240,
    nodes: recs(raw, "nodes").map((n) => {
      const mRec = isRecord(n.mentionNode) ? n.mentionNode : {}
      const edgeKind = EDGE_KIND_MAP[str(mRec, "edgeKind") ?? ""]
      const st = str(n, "status") ?? "idle"
      return {
        id: str(n, "id") ?? "",
        kind: CANVAS_NODE_KIND_MAP[str(n, "kind") ?? ""] ?? "session",
        parentId: nstr(n, "parentId"),
        label: str(n, "label") ?? "",
        subtitle: str(n, "subtitle") ?? "",
        harness: nstr(n, "harness"),
        modelRef: nstr(n, "modelRef"),
        status: st,
        statusTone: mapTone(n.statusTone, st),
        x: num(n, "x") ?? 0,
        y: num(n, "y") ?? 0,
        width: num(n, "width") ?? 224,
        height: num(n, "height") ?? 76,
        depth: num(n, "depth") ?? 0,
        collapsed: bool(n, "collapsed") ?? false,
        hiddenChildCount: num(n, "hiddenChildCount") ?? 0,
        expandable: bool(n, "expandable") ?? false,
        opencodeSessionId: nstr(n, "opencodeSessionId"),
        startedAt: nnum(n, "startedAt"),
        endedAt: nnum(n, "endedAt"),
        durationMs: num(n, "durationMs") ?? 0,
        inputText: str(n, "inputText") ?? "",
        outputText: str(n, "outputText") ?? "",
        files: strs(n, "files"),
        commitShas: strs(n, "commitShas"),
        mentionNode: {
          kind: MENTION_KIND_MAP[str(mRec, "kind") ?? ""] ?? "session",
          id: str(mRec, "id") ?? str(n, "id") ?? "",
          title: str(mRec, "title") ?? str(n, "label") ?? "",
          ...(mRec.sessionId !== undefined ? { sessionId: nstr(mRec, "sessionId") } : {}),
          ...(mRec.runId !== undefined ? { runId: nstr(mRec, "runId") } : {}),
          ...(mRec.turnSeq !== undefined ? { turnSeq: nnum(mRec, "turnSeq") } : {}),
          ...(mRec.role !== undefined ? { role: nstr(mRec, "role") } : {}),
          ...(mRec.harness !== undefined ? { harness: nstr(mRec, "harness") } : {}),
          ...(mRec.modelRef !== undefined ? { modelRef: nstr(mRec, "modelRef") } : {}),
          ...(mRec.branch !== undefined ? { branch: nstr(mRec, "branch") } : {}),
          ...(mRec.headSha !== undefined ? { headSha: nstr(mRec, "headSha") } : {}),
          ...(mRec.loopKind !== undefined ? { loopKind: nstr(mRec, "loopKind") } : {}),
          ...(mRec.status !== undefined ? { status: nstr(mRec, "status") } : {}),
          ...(edgeKind ? { edgeKind } : {}),
          ...(Array.isArray(mRec.files) ? { files: strs(mRec, "files") } : {}),
          ...(Array.isArray(mRec.commitShas) ? { commitShas: strs(mRec, "commitShas") } : {}),
          ...(mRec.summary !== undefined ? { summary: nstr(mRec, "summary") } : {}),
          ...(mRec.inputPrompt !== undefined ? { inputPrompt: nstr(mRec, "inputPrompt") } : {}),
          ...(mRec.outputSummary !== undefined ? { outputSummary: nstr(mRec, "outputSummary") } : {}),
        },
      }
    }),
    edges: recs(raw, "edges").map((e) => ({
      id: str(e, "id") ?? "",
      fromId: str(e, "fromId") ?? "",
      toId: str(e, "toId") ?? "",
      kind: CANVAS_EDGE_KIND_MAP[str(e, "kind") ?? ""] ?? "hierarchy",
      label: str(e, "label") ?? "",
    })),
  }
}

function mapTrajectoryDto(raw: unknown): SessionTrajectoryDto | null {
  if (!isRecord(raw)) return null
  const statusLabel = str(raw, "statusLabel") ?? str(raw, "status") ?? "Idle"
  const bridge = isRecord(raw.foreignBridge)
    ? {
        hostRunId: str(raw.foreignBridge, "hostRunId") ?? "",
        foreignRunId: str(raw.foreignBridge, "foreignRunId") ?? "",
        foreignHarness: str(raw.foreignBridge, "foreignHarness") ?? "",
        bridgeKind: str(raw.foreignBridge, "bridgeKind") ?? "steward_binding",
      }
    : null
  const assignmentState: "confirmed" | "ambiguous" = str(raw, "assignmentState") === "ambiguous" ? "ambiguous" : "confirmed"
  return {
    projectId: str(raw, "projectId") ?? "",
    sessionId: str(raw, "sessionId") ?? "",
    runId: str(raw, "runId") ?? "",
    opencodeSessionId: nstr(raw, "opencodeSessionId"),
    workstreamId: nstr(raw, "workstreamId"),
    workstreamTitle: nstr(raw, "workstreamTitle"),
    assignmentState,
    candidateWorkstreamIds: strs(raw, "candidateWorkstreamIds"),
    title: str(raw, "title") ?? "Active Session",
    harness: str(raw, "harness") ?? "opencode",
    modelRef: nstr(raw, "modelRef"),
    branch: nstr(raw, "branch"),
    headSha: nstr(raw, "headSha"),
    shortSha: nstr(raw, "shortSha"),
    status: str(raw, "status") ?? "idle",
    statusLabel,
    statusTone: mapTone(raw.statusTone, statusLabel),
    startedAt: num(raw, "startedAt") ?? 0,
    endedAt: nnum(raw, "endedAt"),
    durationMs: num(raw, "durationMs") ?? 0,
    turns: recs(raw, "turns").map(mapTurnDto),
    relatedRuns: recs(raw, "relatedRuns").map(mapRelatedRunDto),
    touchedFiles: strs(raw, "touchedFiles"),
    commits: recs(raw, "commits").map(mapCommitDto),
    totalSubagents: num(raw, "totalSubagents") ?? 0,
    foreignBridge: bridge,
  }
}

export function mapSessionTrajectoryResponse(
  d: Record<string, unknown>,
  fallbackProjectId: string,
  fallbackSessionId: string,
): SessionTrajectoryResponse {
  const trajectory = mapTrajectoryDto(d.trajectory)
  const rawState = str(d, "state")
  const state: "active" | "blank" = rawState === "active" && trajectory !== null ? "active" : "blank"
  return {
    ok: true,
    daemonStatus: "running",
    state,
    project_id: str(d, "project_id") ?? fallbackProjectId,
    session_id: str(d, "session_id") ?? fallbackSessionId,
    trajectory,
    pulse: mapPulseDto(d.pulse),
    recent_sessions: recs(d, "recent_sessions").map(mapRecentSessionDto),
    canvas: mapCanvasDto(d.canvas),
  }
}

export function mapRecentHumanSessionsResponse(
  d: Record<string, unknown>,
  fallbackProjectId: string,
): RecentHumanSessionsResponse {
  const sessions = recs(d, "sessions").map(mapRecentSessionDto)
  return {
    ok: true,
    daemonStatus: "running",
    project_id: str(d, "project_id") ?? fallbackProjectId,
    sessions,
    total: num(d, "total") ?? sessions.length,
  }
}

export function toCoreSessionTrajectory(dto: SessionTrajectoryDto): SessionTrajectory {
  const toCommit = (c: TrajectoryCommitDto): TrajectoryCommitNode => ({
    ...c,
    sector: SECTOR_MAP[c.sector] ?? "code",
  })
  const toLoop = (l: TrajectoryLoopDto): TrajectoryLoopNode => ({
    ...l,
    loopKind: LOOP_KIND_MAP[l.loopKind] ?? "implement",
    orchestrationPattern: ORCH_PATTERN_MAP[l.orchestrationPattern] ?? "interactive",
    stage: STAGE_MAP[l.stage] ?? "implement",
    exitGateStatus: LOOP_EXIT_MAP[l.exitGateStatus] ?? "open",
  })
  const toTurn = (t: TrajectoryTurnDto): TrajectoryTurnNode => ({
    ...t,
    pivotKind: PIVOT_KIND_MAP[t.pivotKind] ?? "initial",
    intentClass: INTENT_CLASS_MAP[t.intentClass] ?? "continuation",
    loopKind: t.loopKind ? (LOOP_KIND_MAP[t.loopKind] ?? null) : null,
    loopStatus: t.loopStatus ? (LOOP_EXIT_MAP[t.loopStatus] ?? null) : null,
    loops: t.loops.map(toLoop),
    commits: t.commits.map(toCommit),
  })
  const toRelated = (r: RelatedCrossHarnessRunDto): RelatedCrossHarnessRun => ({
    ...r,
    edgeKind: EDGE_KIND_MAP[r.edgeKind] ?? "same_branch",
  })
  return {
    ...dto,
    turns: dto.turns.map(toTurn),
    relatedRuns: dto.relatedRuns.map(toRelated),
    commits: dto.commits.map(toCommit),
    foreignBridge: dto.foreignBridge ?? null,
  }
}

export function toCoreRecentSessions(dtos: readonly RecentHumanSessionDto[]): RecentHumanSessionSummary[] {
  return dtos.map((s) => ({
    ...s,
    stage: STAGE_MAP[s.stage] ?? "implement",
  }))
}

export function findProjectIdForDirectory(hub: HubResponse, directory: string): string | null {
  const normDir = normalizeDirPath(directory)
  if (!normDir) return null
  let bestId: string | null = null
  let bestLen = -1
  const consider = (rawRoot: string | undefined, rawId: string | undefined): void => {
    const root = normalizeDirPath(rawRoot)
    const id = rawId?.trim() ?? ""
    if (root && id && (normDir === root || normDir.startsWith(`${root}/`)) && root.length > bestLen) {
      bestId = id
      bestLen = root.length
    }
  }
  for (const p of hub.projects) {
    consider(str(p, "canonical_root"), str(p, "project_id"))
  }
  if (hub.project && isRecord(hub.project)) {
    consider(str(hub.project, "canonical_root"), str(hub.project, "project_id"))
    consider(str(hub.project, "resolved_directory"), str(hub.project, "project_id"))
  }
  for (const w of hub.worktrees) {
    consider(str(w, "path"), str(w, "project_id"))
  }
  return bestId
}

export function cacheProjectDirectories(hub: HubResponse, cache: Map<string, string>): void {
  for (const p of hub.projects) {
    const id = str(p, "project_id")
    const root = normalizeDirPath(str(p, "canonical_root"))
    if (id && root) cache.set(root, id)
  }
  for (const w of hub.worktrees) {
    const id = str(w, "project_id")
    const wtPath = normalizeDirPath(str(w, "path"))
    if (id && wtPath) cache.set(wtPath, id)
  }
}

export function lookupCachedProjectId(cache: ReadonlyMap<string, string>, directory: string): string | null {
  const normDir = normalizeDirPath(directory)
  if (!normDir) return null
  const exact = cache.get(normDir)
  if (exact) return exact
  let bestId: string | null = null
  let bestLen = -1
  for (const [root, id] of cache.entries()) {
    if (root && normDir.startsWith(`${root}/`) && root.length > bestLen) {
      bestId = id
      bestLen = root.length
    }
  }
  return bestId
}

export async function fetchHubDeduplicated(
  ipc: IpcClient<typeof DaemonIpc.spec>,
  explicitId: string | null,
  directory: string,
  dirCache: Map<string, string>,
  signal: AbortSignal,
  openDirectories?: readonly string[],
): Promise<HubResponse> {
  const effectiveId = explicitId ?? lookupCachedProjectId(dirCache, directory)
  const openDirs = openDirectories && openDirectories.length > 0 ? [...openDirectories] : undefined
  const refInput = effectiveId
    ? { projectId: effectiveId, ...(openDirs ? { openDirectories: openDirs } : {}) }
    : directory || openDirs
      ? { ...(directory ? { directory } : {}), ...(openDirs ? { openDirectories: openDirs } : {}) }
      : undefined
  const res = await ipc.getHub(refInput, { signal })
  if (signal.aborted || !res.ok) return res
  cacheProjectDirectories(res, dirCache)
  if (effectiveId) return res
  const matchedId = findProjectIdForDirectory(res, directory)
  const currentId = res.project && isRecord(res.project) ? str(res.project, "project_id") ?? "" : ""
  if (matchedId) {
    const normDir = normalizeDirPath(directory)
    if (normDir) dirCache.set(normDir, matchedId)
    if (matchedId !== currentId) {
      const nextRes = await ipc.getHub({ projectId: matchedId }, { signal })
      if (!signal.aborted && nextRes.ok) cacheProjectDirectories(nextRes, dirCache)
      return nextRes
    }
    return res
  }
  if (normalizeDirPath(directory)) {
    return {
      ...makeEmptyHub(res.daemonStatus, null),
      ok: res.ok,
      projects: res.projects,
      setup: res.setup,
    }
  }
  return res
}
