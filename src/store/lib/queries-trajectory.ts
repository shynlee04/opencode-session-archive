import type { Database } from "bun:sqlite"
import path from "node:path"
import {
  clampLifecycleSpan,
  classifyHumanStatusTone,
  computeTrajectoryCanvasLayout,
  normalizeRepoPath,
  sanitizeHumanText,
  type BlankSessionPulse,
  type BlankSessionTrajectoryState,
  type ChangeSector,
  type CommitBatchRecord,
  type RecentHumanSessionSummary,
  type SessionTrajectory,
  type TrajectoryCanvasGraph,
  type TrajectoryCommitNode,
  type TrajectoryLoopNode,
  type TrajectorySubagentNode,
  type TrajectoryTurnNode,
} from "../../core/index.ts"
import { lookupFtsDrawersByEntity, type FtsDrawerRow } from "./fts.ts"
import { hydrateRunCompat } from "./queries-atlas.ts"
import type { TaskDispatchRecord, TurnAnchorRecord, WorkflowLoopRecord, WorkstreamRecord } from "./queries-artifacts.ts"
import {
  MAX_TEXT_PREVIEW_CHARS,
  buildBlankPulse,
  collectRunFileMap,
  extractOpenCodeSessionId,
  extractSessionIdFromUri,
  hasObservedSessionActivity,
  mineRelatedCrossHarnessRuns,
  parseJsonStringArray,
  queryInBatches,
  queryRecentHumanSessionsFromDb,
  resolveProjectForTrajectory,
  safeReadDeliverableCardSummary,
  trimPreview,
  type RawForeignLinkRow,
  type RawRunRow,
  type RecentHumanSessionsQueryOptions,
  type WorktreeRow,
} from "./queries-trajectory-helpers.ts"

export { queryRecentHumanSessionsFromDb, type RecentHumanSessionsQueryOptions }

const MAX_TRAJECTORY_PAYLOAD_BYTES = 48 * 1024
const MAX_VISIBLE_SUBAGENTS_PER_TURN = 16
const MAX_VISIBLE_LOOPS_PER_TURN = 8
const MAX_COMMIT_PATHS = 12

export interface SessionTrajectoryQueryOptions {
  readonly projectId?: string
  readonly canonicalRoot?: string
  readonly sessionId?: string | null
  readonly runId?: string | null
  readonly homeDir?: string
  readonly recentLimit?: number
  readonly maxTurns?: number
  readonly maxRelated?: number
  readonly nowMs?: number
}

export interface ActiveSessionTrajectoryState {
  readonly ok: true
  readonly state: "active"
  readonly project_id: string
  readonly session_id: string
  readonly trajectory: SessionTrajectory
  readonly pulse: BlankSessionPulse
  readonly recent_sessions: readonly RecentHumanSessionSummary[]
  readonly canvas: TrajectoryCanvasGraph
}

export interface MissingProjectTrajectoryState {
  readonly ok: false
  readonly state: "project_not_found"
  readonly project_id: string
  readonly session_id: string
  readonly trajectory: null
  readonly pulse: null
  readonly recent_sessions: readonly []
  readonly canvas: null
}

export type SessionTrajectoryQueryResult =
  | ActiveSessionTrajectoryState
  | BlankSessionTrajectoryState
  | MissingProjectTrajectoryState

function formatRunStatusHuman(status: string): string {
  switch (status) {
    case "running": return "Running"
    case "waiting_human": return "Waiting for input"
    case "compacting": return "Compacting"
    case "completed": return "Completed"
    case "idle": return "Idle"
    case "failed": return "Failed"
    case "cancelled": return "Cancelled"
    case "stale_snapshot": return "Stale snapshot"
    default: return sanitizeHumanText(status, "Idle")
  }
}

function buildNativeUriProbes(sessionId: string): ReadonlyArray<readonly [string, string]> {
  if (sessionId.includes("://")) {
    if (sessionId.startsWith("opencode://")) return [["opencode", sessionId]]
    if (sessionId.startsWith("agy://") || sessionId.startsWith("antigravity://")) return [["antigravity", sessionId]]
    if (sessionId.startsWith("t3code://")) return [["t3code", sessionId]]
    if (sessionId.startsWith("acp://")) {
      const harness = sessionId.slice("acp://".length).split("/")[0]?.trim()
      if (harness) return [[harness, sessionId]]
    }
    if (sessionId.startsWith("hm://trajectory/")) {
      const harness = sessionId.slice("hm://trajectory/".length).split("/")[0]?.trim()
      if (harness) return [[harness, sessionId]]
    }
    const scheme = sessionId.split("://")[0]?.trim()
    return scheme ? [[scheme, sessionId]] : []
  }
  return [
    ["opencode", `opencode://session/${sessionId}`],
    ["antigravity", `agy://conv/${sessionId}`],
    ["antigravity", `antigravity://trajectory/${sessionId}`],
    ["antigravity", `antigravity://conversation/${sessionId}`],
    ["t3code", `t3code://thread/${sessionId}`],
    ["claude_code", `hm://trajectory/claude_code/${sessionId}`],
    ["codex", `hm://trajectory/codex/${sessionId}`],
    ["cursor", `hm://trajectory/cursor/${sessionId}`],
    ["devin", `acp://devin/${sessionId}`],
    ["claude-code", `acp://claude-code/${sessionId}`],
    ["codex", `acp://codex/${sessionId}`],
    ["cursor", `acp://cursor/${sessionId}`],
  ]
}

function resolveTargetRun(db: Database, projectId: string, sessionId: string, runId: string): RawRunRow | null {
  if (runId) {
    return (db.query("SELECT * FROM execution_run WHERE project_id = ? AND run_id = ? LIMIT 1").get(projectId, runId) as RawRunRow | null) ?? null
  }
  if (!sessionId) return null

  const byRunId = db.query("SELECT * FROM execution_run WHERE project_id = ? AND run_id = ? LIMIT 1").get(projectId, sessionId) as RawRunRow | null
  if (byRunId) return byRunId

  const probes = buildNativeUriProbes(sessionId)
  if (probes.length > 0) {
    const stmt = db.prepare("SELECT * FROM execution_run WHERE harness = ? AND native_uri = ? AND +project_id = ?")
    try {
      for (const [harness, uri] of probes) {
        const rows = stmt.all(harness, uri, projectId) as RawRunRow[]
        if (rows.length > 0) {
          rows.sort((a, b) => Number(b.last_event_at ?? 0) - Number(a.last_event_at ?? 0))
          return rows[0]!
        }
      }
    } finally {
      stmt.finalize()
    }
  }

  const ocUri = `opencode://session/${sessionId}`
  const recentRuns = db
    .query("SELECT * FROM execution_run WHERE project_id = ? ORDER BY last_event_at DESC LIMIT 250")
    .all(projectId) as RawRunRow[]
  const suffix = `/${sessionId}`
  return (
    recentRuns.find((r) => {
      const uri = String(r.native_uri ?? "")
      return uri === sessionId || uri === ocUri || uri.endsWith(suffix)
    }) ?? null
  )
}

function clipText(raw: string, maxChars: number): string {
  if (raw.length <= maxChars) return raw
  return maxChars <= 1 ? raw.slice(0, maxChars) : `${raw.slice(0, maxChars - 1).trimEnd()}…`
}

function jsonByteLength(payload: unknown): number {
  return Buffer.byteLength(JSON.stringify(payload), "utf8")
}

interface ShrinkPass {
  readonly turnChars: number
  readonly subChars: number
  readonly maxSubs: number
  readonly maxLoops: number
  readonly maxTurnCommits: number
  readonly maxTurnFiles: number
  readonly maxCommits: number
  readonly maxCommitPaths: number
  readonly maxSessionFiles: number
  readonly maxRelated: number
}

const ACTIVE_SHRINK_PASSES: readonly ShrinkPass[] = [
  { turnChars: 240, subChars: 160, maxSubs: 6, maxLoops: 4, maxTurnCommits: 6, maxTurnFiles: 10, maxCommits: 20, maxCommitPaths: 6, maxSessionFiles: 20, maxRelated: 8 },
  { turnChars: 120, subChars: 80, maxSubs: 3, maxLoops: 2, maxTurnCommits: 3, maxTurnFiles: 5, maxCommits: 10, maxCommitPaths: 4, maxSessionFiles: 12, maxRelated: 6 },
  { turnChars: 80, subChars: 48, maxSubs: 2, maxLoops: 1, maxTurnCommits: 2, maxTurnFiles: 3, maxCommits: 6, maxCommitPaths: 2, maxSessionFiles: 8, maxRelated: 4 },
]

function applyShrinkPass(traj: SessionTrajectory, p: ShrinkPass): SessionTrajectory {
  return {
    ...traj,
    title: clipText(traj.title, 120),
    touchedFiles: traj.touchedFiles.slice(0, p.maxSessionFiles),
    commits: traj.commits.slice(0, p.maxCommits).map((c) => ({
      ...c,
      summary: clipText(c.summary, 96),
      paths: c.paths.slice(0, p.maxCommitPaths),
    })),
    relatedRuns: traj.relatedRuns.slice(0, p.maxRelated).map((r) => ({
      ...r,
      title: clipText(r.title, 96),
      summary: clipText(r.summary, 120),
      sharedTargets: r.sharedTargets.slice(0, 4),
    })),
    turns: traj.turns.map((t) => ({
      ...t,
      promptHeadline: clipText(t.promptHeadline, 80),
      inputPrompt: clipText(t.inputPrompt, p.turnChars),
      assistantOutcomeSummary: clipText(t.assistantOutcomeSummary, p.turnChars),
      loops: t.loops.slice(0, p.maxLoops),
      commits: t.commits.slice(0, p.maxTurnCommits).map((c) => ({
        ...c,
        summary: clipText(c.summary, 80),
        paths: c.paths.slice(0, p.maxCommitPaths),
      })),
      touchedFiles: t.touchedFiles.slice(0, p.maxTurnFiles),
      subagents: t.subagents.slice(0, p.maxSubs).map((s) => ({
        ...s,
        title: clipText(s.title, 80),
        inputPrompt: clipText(s.inputPrompt, p.subChars),
        outputSummary: clipText(s.outputSummary, p.subChars),
        touchedFiles: s.touchedFiles.slice(0, p.maxTurnFiles),
        commitShas: s.commitShas.slice(0, 4),
      })),
    })),
  }
}

function budgetActiveTrajectoryResult(
  initial: ActiveSessionTrajectoryState,
  repoName: string,
): ActiveSessionTrajectoryState {
  let curBytes = jsonByteLength(initial)
  if (curBytes <= MAX_TRAJECTORY_PAYLOAD_BYTES) return initial

  let traj = initial.trajectory
  let current: ActiveSessionTrajectoryState = initial
  const rebuild = (nextTraj: SessionTrajectory): ActiveSessionTrajectoryState => ({
    ...current,
    trajectory: nextTraj,
    canvas: computeTrajectoryCanvasLayout(nextTraj, undefined, [], repoName),
  })

  for (const pass of ACTIVE_SHRINK_PASSES) {
    traj = applyShrinkPass(traj, pass)
    current = rebuild(traj)
    curBytes = jsonByteLength(current)
    if (curBytes <= MAX_TRAJECTORY_PAYLOAD_BYTES) return current
  }

  for (let iter = 0; iter < 16 && curBytes > MAX_TRAJECTORY_PAYLOAD_BYTES; iter += 1) {
    if (traj.turns.length > 1) {
      const ratio = Math.max(0.25, Math.min(0.85, (MAX_TRAJECTORY_PAYLOAD_BYTES * 0.9) / curBytes))
      const keep = Math.max(1, Math.min(traj.turns.length - 1, Math.floor(traj.turns.length * ratio)))
      traj = {
        ...traj,
        turns: traj.turns.slice(traj.turns.length - keep),
        commits: traj.commits.slice(0, Math.max(0, Math.floor(traj.commits.length * ratio))),
        relatedRuns: traj.relatedRuns.slice(0, Math.max(0, Math.floor(traj.relatedRuns.length * ratio))),
      }
    } else if (traj.relatedRuns.length > 0 || traj.commits.length > 0 || traj.touchedFiles.length > 0) {
      traj = { ...traj, relatedRuns: [], commits: [], touchedFiles: [] }
    } else {
      traj = {
        ...traj,
        turns: traj.turns.map((t) => ({
          ...t,
          inputPrompt: clipText(t.inputPrompt, 48),
          assistantOutcomeSummary: clipText(t.assistantOutcomeSummary, 48),
          subagents: [],
          commits: [],
          loops: [],
          touchedFiles: [],
        })),
      }
      current = rebuild(traj)
      break
    }
    current = rebuild(traj)
    curBytes = jsonByteLength(current)
  }

  return current
}

function budgetBlankTrajectoryResult(
  initial: BlankSessionTrajectoryState,
  repoName: string,
): BlankSessionTrajectoryState {
  let curBytes = jsonByteLength(initial)
  if (curBytes <= MAX_TRAJECTORY_PAYLOAD_BYTES) return initial

  let sessions = initial.recent_sessions.map((s) => ({
    ...s,
    title: clipText(s.title, 80),
    summary: clipText(s.summary, 120),
    touchedFiles: s.touchedFiles.slice(0, 6),
    tickets: s.tickets.slice(0, 4),
  }))
  const rebuild = (nextSessions: readonly RecentHumanSessionSummary[]): BlankSessionTrajectoryState => ({
    ...initial,
    recent_sessions: nextSessions,
    canvas: computeTrajectoryCanvasLayout(null, undefined, nextSessions, repoName),
  })

  let current = rebuild(sessions)
  curBytes = jsonByteLength(current)
  while (sessions.length > 0 && curBytes > MAX_TRAJECTORY_PAYLOAD_BYTES) {
    const ratio = Math.max(0.25, Math.min(0.85, (MAX_TRAJECTORY_PAYLOAD_BYTES * 0.9) / curBytes))
    const nextLen = Math.max(0, Math.min(sessions.length - 1, Math.floor(sessions.length * ratio)))
    sessions = sessions.slice(0, nextLen)
    current = rebuild(sessions)
    curBytes = jsonByteLength(current)
  }
  return current
}

function filterDescendantChildren(
  fetched: readonly RawRunRow[],
  anchorRunIds: readonly string[],
  needsDescendantFilter: boolean,
): RawRunRow[] {
  const anchorSet = new Set(anchorRunIds)
  const nonAnchor = fetched.filter((r) => !anchorSet.has(r.run_id))
  if (!needsDescendantFilter) return nonAnchor

  const byId = new Map(nonAnchor.map((r) => [r.run_id, r]))
  const isDescendant = (row: RawRunRow): boolean => {
    const visited = new Set<string>([row.run_id])
    let cur = row.parent_run_id as string | null | undefined
    while (cur) {
      if (anchorSet.has(cur)) return true
      if (visited.has(cur)) return false
      visited.add(cur)
      cur = byId.get(cur)?.parent_run_id as string | null | undefined
    }
    return false
  }
  return nonAnchor.filter(isDescendant)
}

export function querySessionTrajectoryFromDb(
  db: Database | null,
  options: SessionTrajectoryQueryOptions = {},
): SessionTrajectoryQueryResult {
  const reqSessionId = (options.sessionId ?? "").trim()
  const reqRunId = (options.runId ?? "").trim()
  const nowMs = options.nowMs ?? Date.now()
  if (!db) {
    return {
      ok: false, state: "project_not_found", project_id: options.projectId ?? "", session_id: reqSessionId || reqRunId,
      trajectory: null, pulse: null, recent_sessions: [], canvas: null,
    }
  }

  const project = resolveProjectForTrajectory(db, options.projectId, options.canonicalRoot)
  if (!project) {
    return {
      ok: false, state: "project_not_found", project_id: options.projectId ?? "", session_id: reqSessionId || reqRunId,
      trajectory: null, pulse: null, recent_sessions: [], canvas: null,
    }
  }

  const pid = project.project_id
  const worktrees = db.query("SELECT * FROM worktree WHERE project_id = ? ORDER BY updated_at DESC").all(pid) as WorktreeRow[]
  const pulse = buildBlankPulse(db, project, worktrees, nowMs)
  const makeBlank = (): BlankSessionTrajectoryState => {
    const recentSessions = queryRecentHumanSessionsFromDb(db, {
      projectId: pid,
      limit: options.recentLimit ?? 20,
      nowMs,
    })
    return budgetBlankTrajectoryResult(
      {
        ok: true,
        state: "blank",
        project_id: pid,
        session_id: reqSessionId || reqRunId,
        trajectory: null,
        pulse,
        recent_sessions: recentSessions,
        canvas: computeTrajectoryCanvasLayout(null, undefined, recentSessions, project.name),
      },
      project.name,
    )
  }

  const matchedRaw = resolveTargetRun(db, pid, reqSessionId, reqRunId)
  if (!matchedRaw) return makeBlank()

  const hostLinks = db
    .query(
      `SELECT host_run_id, foreign_run_id, foreign_harness, bridge_kind, last_verified_at
       FROM foreign_run_link WHERE host_run_id = ? AND +project_id = ? AND valid_to IS NULL`,
    )
    .all(matchedRaw.run_id, pid) as RawForeignLinkRow[]
  const foreignLinks = db
    .query(
      `SELECT host_run_id, foreign_run_id, foreign_harness, bridge_kind, last_verified_at
       FROM foreign_run_link WHERE foreign_run_id = ? AND +project_id = ? AND valid_to IS NULL`,
    )
    .all(matchedRaw.run_id, pid) as RawForeignLinkRow[]
  const bridgeRow = [...hostLinks, ...foreignLinks].sort((a, b) => b.last_verified_at - a.last_verified_at)[0] ?? null

  let primaryRaw = matchedRaw
  let partnerRaw: RawRunRow | null = null
  if (bridgeRow) {
    const otherId = bridgeRow.host_run_id === matchedRaw.run_id ? bridgeRow.foreign_run_id : bridgeRow.host_run_id
    partnerRaw = (db.query("SELECT * FROM execution_run WHERE run_id = ? LIMIT 1").get(otherId) as RawRunRow | null) ?? null
    if (bridgeRow.foreign_run_id === matchedRaw.run_id && partnerRaw) {
      primaryRaw = partnerRaw
      partnerRaw = matchedRaw
    }
  }

  const anchorRunIds = partnerRaw ? [primaryRaw.run_id, partnerRaw.run_id] : [primaryRaw.run_id]
  const maxTurns = Math.max(1, Math.min(60, Math.trunc(options.maxTurns ?? 40)))

  const primaryTurnsDesc = db
    .query("SELECT * FROM turn_anchor WHERE run_id = ? ORDER BY turn_seq DESC LIMIT ?")
    .all(primaryRaw.run_id, maxTurns) as TurnAnchorRecord[]
  const partnerTurnsDesc = partnerRaw
    ? (db.query("SELECT * FROM turn_anchor WHERE run_id = ? ORDER BY turn_seq DESC LIMIT ?").all(partnerRaw.run_id, maxTurns) as TurnAnchorRecord[])
    : []

  const primaryBySeq = new Map(primaryTurnsDesc.map((t) => [t.turn_seq, t]))
  const partnerBySeq = new Map(partnerTurnsDesc.map((t) => [t.turn_seq, t]))
  const unionSeqs = [...new Set([...primaryBySeq.keys(), ...partnerBySeq.keys()])].sort((a, b) => a - b)
  const visibleSeqs = unionSeqs.length > maxTurns ? unionSeqs.slice(unionSeqs.length - maxTurns) : unionSeqs
  const mergedTurns: TurnAnchorRecord[] = visibleSeqs.map((seq) => {
    const primary = primaryBySeq.get(seq)
    const partner = partnerBySeq.get(seq)
    if (primary && partner) {
      return {
        ...primary,
        intent_summary: primary.intent_summary || partner.intent_summary,
        assistant_outcome_summary: primary.assistant_outcome_summary || partner.assistant_outcome_summary,
        workflow_loop_id: primary.workflow_loop_id ?? partner.workflow_loop_id,
        ended_at: primary.ended_at ?? partner.ended_at,
        duration_ms: primary.duration_ms || partner.duration_ms,
      }
    }
    return (primary ?? partner)!
  })

  const dispatches = queryInBatches<TaskDispatchRecord>(
    db,
    anchorRunIds,
    (ph) => `SELECT * FROM task_dispatch WHERE parent_run_id IN (${ph})`,
  ).sort((a, b) => a.turn_seq - b.turn_seq || a.started_at - b.started_at)

  const rootIds = [
    ...new Set([
      ...anchorRunIds,
      String(primaryRaw.root_run_id || primaryRaw.run_id),
      ...(partnerRaw ? [String(partnerRaw.root_run_id || partnerRaw.run_id)] : []),
    ]),
  ]
  const fetchedChildren = queryInBatches<RawRunRow>(
    db,
    rootIds,
    (ph) => `SELECT * FROM execution_run WHERE root_run_id IN (${ph}) AND depth > 0 AND +project_id = ?`,
    [],
    [pid],
  )
  const needsDescendantFilter =
    Number(primaryRaw.depth ?? 0) > 0 || (partnerRaw !== null && Number(partnerRaw.depth ?? 0) > 0)
  const childRunsRaw = filterDescendantChildren(fetchedChildren, anchorRunIds, needsDescendantFilter)
  const childRunById = new Map(childRunsRaw.map((r) => [r.run_id, r]))
  const allChildRunIds = [
    ...new Set([
      ...childRunsRaw.map((r) => r.run_id),
      ...dispatches.map((d) => d.child_run_id).filter((id): id is string => Boolean(id)),
    ]),
  ]

  const dispatchedChildIds = new Set<string>()
  for (const td of dispatches) {
    if (td.child_run_id) dispatchedChildIds.add(td.child_run_id)
  }

  const allSessionRunIds = new Set<string>([...anchorRunIds, ...allChildRunIds])
  const { filesByRun, commitsByRun } = collectRunFileMap(db, pid, project.canonical_root, [...allSessionRunIds])

  let observedFileCount = 0
  for (const set of filesByRun.values()) observedFileCount += set.size
  let observedCommitCount = 0
  for (const list of commitsByRun.values()) observedCommitCount += list.length
  const observedSubagentCount =
    dispatches.length + childRunsRaw.filter((r) => !dispatchedChildIds.has(r.run_id)).length
  let hasRunReceipt = false
  if (
    mergedTurns.length === 0 &&
    observedCommitCount === 0 &&
    observedSubagentCount === 0 &&
    observedFileCount === 0
  ) {
    hasRunReceipt =
      queryInBatches<{ ok: number }>(
        db,
        [...allSessionRunIds],
        (ph) => `SELECT 1 AS ok FROM verification_receipt WHERE project_id = ? AND run_id IN (${ph}) LIMIT 1`,
        [pid],
      ).length > 0
  }
  if (
    !hasObservedSessionActivity({
      turnCount: mergedTurns.length,
      commitCount: observedCommitCount,
      subagentCount: observedSubagentCount,
      touchedFileCount: observedFileCount,
      hasRunReceipt,
    })
  ) {
    return makeBlank()
  }

  const loopIdsFromTurns = mergedTurns.map((t) => t.workflow_loop_id).filter((id): id is string => Boolean(id))
  const wsIdsForLoops = [...new Set([primaryRaw.workstream_id, partnerRaw?.workstream_id].filter((id): id is string => Boolean(id)))]
  const loopsByWs = queryInBatches<WorkflowLoopRecord>(
    db,
    wsIdsForLoops,
    (ph) => `SELECT * FROM workflow_loop WHERE workstream_id IN (${ph})`,
  ).filter((l) => l.primary_run_id !== null && anchorRunIds.includes(l.primary_run_id))
  const directLoopIds = [
    ...new Set([
      ...loopIdsFromTurns,
      ...(primaryRaw.workflow_loop_id ? [primaryRaw.workflow_loop_id] : []),
      ...(partnerRaw?.workflow_loop_id ? [partnerRaw.workflow_loop_id] : []),
    ]),
  ]
  const loopsByIds = queryInBatches<WorkflowLoopRecord>(
    db,
    directLoopIds,
    (ph) => `SELECT * FROM workflow_loop WHERE workflow_loop_id IN (${ph})`,
  )
  const loopById = new Map<string, WorkflowLoopRecord>()
  for (const l of [...loopsByWs, ...loopsByIds]) loopById.set(l.workflow_loop_id, l)
  const allLoops = [...loopById.values()].sort((a, b) => a.depth - b.depth || a.iteration_seq - b.iteration_seq)

  const firstVisibleTurn = mergedTurns[0] ?? null
  const lastVisibleTurn = mergedTurns[mergedTurns.length - 1] ?? null
  const childTurn1ByRun =
    firstVisibleTurn && allChildRunIds.length > 0
      ? new Map(
          queryInBatches<TurnAnchorRecord>(
            db,
            allChildRunIds,
            (ph) => `SELECT * FROM turn_anchor WHERE run_id IN (${ph}) AND turn_seq = 1`,
          ).map((t) => [t.run_id, t]),
        )
      : new Map<string, TurnAnchorRecord>()

  const visibleTurnSeqSet = new Set(mergedTurns.map((t) => t.turn_seq))
  const resolveVisibleTurnSeq = (desiredSeq: number, startedAt: number): number | null => {
    if (!firstVisibleTurn || !lastVisibleTurn) return null
    if (desiredSeq > 0) {
      if (visibleTurnSeqSet.has(desiredSeq)) return desiredSeq
      if (desiredSeq < firstVisibleTurn.turn_seq || desiredSeq > lastVisibleTurn.turn_seq) return null
      let best = firstVisibleTurn.turn_seq
      for (const t of mergedTurns) if (t.started_at <= startedAt) best = t.turn_seq
      return best
    }
    if (firstVisibleTurn.turn_seq > 1 && startedAt < firstVisibleTurn.started_at) return null
    let best = firstVisibleTurn.turn_seq
    for (const t of mergedTurns) if (t.started_at <= startedAt) best = t.turn_seq
    return best
  }

  const visibleDispatches: Array<{
    readonly td: TaskDispatchRecord
    readonly childRaw: RawRunRow | undefined
    readonly childTurn1: TurnAnchorRecord | undefined
    readonly span: { readonly startedAt: number; readonly endedAt: number | null; readonly durationMs: number }
    readonly bucketSeq: number
  }> = []
  if (firstVisibleTurn) {
    for (const td of dispatches) {
      const childRaw = td.child_run_id ? childRunById.get(td.child_run_id) : undefined
      const span = clampLifecycleSpan({
        startedAt: td.started_at || (childRaw?.active_started_at ?? childRaw?.created_at),
        endedAt: td.ended_at ?? childRaw?.completed_at ?? null,
        fallbackMs: primaryRaw.last_event_at || nowMs,
        nowMs,
      })
      const bucketSeq = resolveVisibleTurnSeq(td.turn_seq, span.startedAt)
      if (bucketSeq === null) continue
      visibleDispatches.push({
        td,
        childRaw,
        childTurn1: td.child_run_id ? childTurn1ByRun.get(td.child_run_id) : undefined,
        span,
        bucketSeq,
      })
    }
  }

  const visibleExtraChildren: Array<{
    readonly childRaw: RawRunRow
    readonly childTurn1: TurnAnchorRecord | undefined
    readonly span: { readonly startedAt: number; readonly endedAt: number | null; readonly durationMs: number }
    readonly bucketSeq: number
  }> = []
  if (firstVisibleTurn) {
    for (const childRaw of childRunsRaw) {
      if (dispatchedChildIds.has(childRaw.run_id)) continue
      const span = clampLifecycleSpan({
        startedAt: childRaw.active_started_at || childRaw.created_at,
        endedAt: childRaw.completed_at,
        fallbackMs: childRaw.last_event_at || nowMs,
        nowMs,
      })
      const bucketSeq = resolveVisibleTurnSeq(-1, span.startedAt)
      if (bucketSeq === null) continue
      visibleExtraChildren.push({
        childRaw,
        childTurn1: childTurn1ByRun.get(childRaw.run_id),
        span,
        bucketSeq,
      })
    }
  }

  const dbFilePath = typeof db.filename === "string" && db.filename && db.filename !== ":memory:" ? db.filename : null
  const effectiveHomeDir = options.homeDir ?? (dbFilePath ? path.dirname(path.resolve(dbFilePath)) : undefined)
  const deliverableSummaryByDispatch = new Map<string, string>()
  const ftsKeys: Array<{ readonly entityKind: string; readonly entityId: string }> = []
  for (const entry of visibleDispatches) {
    if (entry.childTurn1?.assistant_outcome_summary?.trim()) continue
    const cardSummary = safeReadDeliverableCardSummary(entry.td.deliverable_card_path, project, effectiveHomeDir)
    if (cardSummary) {
      deliverableSummaryByDispatch.set(entry.td.dispatch_id, cardSummary)
      continue
    }
    ftsKeys.push({ entityKind: "task_dispatch", entityId: entry.td.dispatch_id })
    if (entry.td.child_run_id) ftsKeys.push({ entityKind: "execution_run", entityId: entry.td.child_run_id })
  }
  for (const entry of visibleExtraChildren) {
    if (entry.childTurn1?.assistant_outcome_summary?.trim()) continue
    ftsKeys.push({ entityKind: "execution_run", entityId: entry.childRaw.run_id })
  }
  const ftsMap: Map<string, FtsDrawerRow> = ftsKeys.length > 0 ? lookupFtsDrawersByEntity(db, ftsKeys) : new Map()

  const allCommitsMap = new Map<string, CommitBatchRecord>()
  for (const list of commitsByRun.values()) for (const cb of list) allCommitsMap.set(cb.commit_sha, cb)
  const allCommits = [...allCommitsMap.values()].sort((a, b) => b.committed_at - a.committed_at).slice(0, 50)
  const toCommitNode = (cb: CommitBatchRecord): TrajectoryCommitNode => ({
    commitSha: cb.commit_sha,
    shortSha: cb.commit_sha.slice(0, 7),
    summary: sanitizeHumanText(cb.summary, cb.commit_sha.slice(0, 7)),
    sector: cb.sector as ChangeSector,
    committedAt: cb.committed_at,
    fileCount: cb.file_count,
    paths: parseJsonStringArray(cb.paths_json)
      .map((p) => normalizeRepoPath(p, project.canonical_root))
      .filter(Boolean)
      .slice(0, MAX_COMMIT_PATHS),
  })

  const subagentsByTurnSeq = new Map<number, TrajectorySubagentNode[]>()
  const primaryRun = hydrateRunCompat(primaryRaw)
  const partnerRun = partnerRaw ? hydrateRunCompat(partnerRaw) : null

  for (const { td, childRaw, childTurn1, span, bucketSeq } of visibleDispatches) {
    const childFts =
      ftsMap.get(`task_dispatch\0${td.dispatch_id}`) ??
      (td.child_run_id ? ftsMap.get(`execution_run\0${td.child_run_id}`) : undefined)
    const inputPrompt = trimPreview(childTurn1?.intent_summary || td.task_prompt_anchor || String(childRaw?.title ?? "") || td.task_title, 600)
    const outputSummary =
      trimPreview(childTurn1?.assistant_outcome_summary, 600) ||
      deliverableSummaryByDispatch.get(td.dispatch_id) ||
      (childFts?.body && childFts.body !== td.task_prompt_anchor ? trimPreview(childFts.body, 400) : "")
    const subFiles = new Set<string>(parseJsonStringArray(td.scope_paths_json).map((p) => normalizeRepoPath(p, project.canonical_root)).filter(Boolean))
    if (td.child_run_id) for (const f of filesByRun.get(td.child_run_id) ?? []) subFiles.add(f)
    const subCommitShas = new Set<string>(parseJsonStringArray(td.commit_shas_json))
    if (td.child_run_id) for (const cb of commitsByRun.get(td.child_run_id) ?? []) subCommitShas.add(cb.commit_sha)
    const list = subagentsByTurnSeq.get(bucketSeq) ?? []
    list.push({
      dispatchId: td.dispatch_id, childRunId: td.child_run_id, parentRunId: td.parent_run_id, turnSeq: bucketSeq,
      role: td.role, harness: String(childRaw?.harness ?? partnerRun?.harness ?? primaryRun.harness),
      modelRef: (childRaw?.model_ref as string | null | undefined) ?? td.model_ref,
      title: sanitizeHumanText(td.task_title || String(childRaw?.title ?? ""), td.role),
      status: String(childRaw?.status ?? td.reported_outcome), inputPrompt, outputSummary,
      touchedFiles: [...subFiles].slice(0, 20), commitShas: [...subCommitShas].slice(0, 10),
      deliverableCardPath: td.deliverable_card_path, startedAt: span.startedAt, endedAt: span.endedAt, durationMs: span.durationMs,
    })
    subagentsByTurnSeq.set(bucketSeq, list)
  }

  for (const { childRaw, childTurn1, span, bucketSeq } of visibleExtraChildren) {
    const childFts = ftsMap.get(`execution_run\0${childRaw.run_id}`)
    const list = subagentsByTurnSeq.get(bucketSeq) ?? []
    list.push({
      dispatchId: `child:${childRaw.run_id}`, childRunId: childRaw.run_id, parentRunId: String(childRaw.parent_run_id ?? primaryRun.run_id),
      turnSeq: bucketSeq, role: String(childRaw.role ?? "subagent"), harness: String(childRaw.harness ?? primaryRun.harness),
      modelRef: (childRaw.model_ref as string | null) ?? null, title: sanitizeHumanText(String(childRaw.title ?? ""), "Subagent"),
      status: String(childRaw.status ?? "completed"), inputPrompt: trimPreview(childTurn1?.intent_summary || String(childRaw.title ?? ""), 600),
      outputSummary: trimPreview(childTurn1?.assistant_outcome_summary, 600) || (childFts?.body ? trimPreview(childFts.body, 400) : ""),
      touchedFiles: [...(filesByRun.get(childRaw.run_id) ?? [])].slice(0, 20),
      commitShas: (commitsByRun.get(childRaw.run_id) ?? []).map((c) => c.commit_sha).slice(0, 10),
      deliverableCardPath: null, startedAt: span.startedAt, endedAt: span.endedAt, durationMs: span.durationMs,
    })
    subagentsByTurnSeq.set(bucketSeq, list)
  }

  const commitsByTurnSeq = new Map<number, TrajectoryCommitNode[]>()
  if (firstVisibleTurn && lastVisibleTurn) {
    for (const cb of allCommits) {
      let targetSeq: number
      if (cb.committed_at < firstVisibleTurn.started_at) {
        targetSeq = firstVisibleTurn.turn_seq
      } else {
        targetSeq = lastVisibleTurn.turn_seq
        for (let i = 0; i < mergedTurns.length; i += 1) {
          const t = mergedTurns[i]!
          const nextStart = mergedTurns[i + 1]?.started_at ?? Number.POSITIVE_INFINITY
          if (cb.committed_at >= t.started_at && cb.committed_at < nextStart) {
            targetSeq = t.turn_seq
            break
          }
        }
      }
      const list = commitsByTurnSeq.get(targetSeq) ?? []
      list.push(toCommitNode(cb))
      commitsByTurnSeq.set(targetSeq, list)
    }
  }

  let totalSubagents = mergedTurns.length === 0 ? observedSubagentCount : 0
  const effectiveHarness = bridgeRow && primaryRun.harness === "opencode" ? bridgeRow.foreign_harness : primaryRun.harness
  const turnNodes: TrajectoryTurnNode[] = mergedTurns.map((t, idx) => {
    const nextStart = mergedTurns[idx + 1]?.started_at ?? Number.POSITIVE_INFINITY
    const matchedLoops: TrajectoryLoopNode[] = allLoops
      .filter((l) => l.workflow_loop_id === t.workflow_loop_id || (l.started_at >= t.started_at && l.started_at < nextStart))
      .slice(0, MAX_VISIBLE_LOOPS_PER_TURN)
      .map((l) => {
        const lSpan = clampLifecycleSpan({ startedAt: l.started_at, endedAt: l.ended_at, fallbackMs: t.started_at, nowMs })
        return {
          workflowLoopId: l.workflow_loop_id, parentLoopId: l.parent_loop_id, loopKind: l.loop_kind,
          orchestrationPattern: l.orchestration_pattern, stage: l.stage, exitGateStatus: l.exit_gate_status,
          startedAt: lSpan.startedAt, endedAt: lSpan.endedAt, durationMs: lSpan.durationMs,
        }
      })
    const subs = subagentsByTurnSeq.get(t.turn_seq) ?? []
    totalSubagents += subs.length
    const turnCommits = commitsByTurnSeq.get(t.turn_seq) ?? []
    const turnFiles = new Set<string>()
    for (const s of subs) for (const f of s.touchedFiles) turnFiles.add(f)
    for (const c of turnCommits) for (const f of c.paths) turnFiles.add(f)
    const span = clampLifecycleSpan({ startedAt: t.started_at, endedAt: t.ended_at, fallbackMs: primaryRaw.last_event_at || nowMs, nowMs })
    const inputPrompt = trimPreview(t.intent_summary, MAX_TEXT_PREVIEW_CHARS)
    const primaryLoop = matchedLoops[0] ?? null
    return {
      turnId: t.turn_id, runId: t.run_id, turnSeq: t.turn_seq,
      startedAt: span.startedAt, endedAt: span.endedAt, durationMs: span.durationMs,
      pivotKind: t.pivot_kind, intentClass: t.intent_class,
      promptHeadline: sanitizeHumanText(inputPrompt.split("\n")[0] ?? "", `Turn ${t.turn_seq}`),
      inputPrompt, assistantOutcomeSummary: trimPreview(t.assistant_outcome_summary, MAX_TEXT_PREVIEW_CHARS),
      agentLabel: primaryRun.role || "lead", harness: effectiveHarness,
      loopKind: primaryLoop?.loopKind ?? null, loopStatus: primaryLoop?.exitGateStatus ?? null,
      loops: matchedLoops, subagents: subs.slice(0, MAX_VISIBLE_SUBAGENTS_PER_TURN), commits: turnCommits,
      touchedFiles: [...turnFiles].slice(0, 24),
      counts: { commits: turnCommits.length, files: turnFiles.size, subagents: subs.length },
    }
  })

  const sessionFileSet = new Set<string>()
  for (const set of filesByRun.values()) for (const f of set) sessionFileSet.add(f)
  for (const tn of turnNodes) for (const f of tn.touchedFiles) sessionFileSet.add(f)

  const effectiveWorkstreamId = primaryRaw.workstream_id ?? partnerRaw?.workstream_id ?? null
  const ws = effectiveWorkstreamId
    ? ((db.query("SELECT * FROM workstream WHERE workstream_id = ?").get(effectiveWorkstreamId) as WorkstreamRecord | null) ?? null)
    : null
  const effectiveWorktreeId = primaryRun.worktree_id ?? partnerRun?.worktree_id ?? null
  const wt = effectiveWorktreeId ? worktrees.find((w) => w.worktree_id === effectiveWorktreeId) ?? null : null
  const primaryWt = worktrees.find((w) => w.is_primary === 1) ?? worktrees[0] ?? null
  const branch = wt?.branch ?? ws?.branch ?? primaryWt?.branch ?? project.default_branch ?? null
  const headSha =
    primaryRaw.end_head_sha ??
    partnerRaw?.end_head_sha ??
    primaryRun.start_head_sha ??
    partnerRun?.start_head_sha ??
    project.last_head_sha ??
    null
  const relatedRuns = mineRelatedCrossHarnessRuns(db, {
    project, anchorRunIds, allSessionRunIds, loopIds: allLoops.map((l) => l.workflow_loop_id),
    workstreamId: ws?.workstream_id ?? null, branch,
    sessionFiles: sessionFileSet, maxRelated: Math.max(1, Math.min(24, Math.trunc(options.maxRelated ?? 12))),
    nowMs,
  })
  const runSpan = clampLifecycleSpan({
    startedAt: primaryRaw.active_started_at || primaryRaw.created_at,
    endedAt: primaryRaw.completed_at,
    fallbackMs: primaryRaw.last_event_at || nowMs,
    nowMs,
  })
  const statusLabel = formatRunStatusHuman(primaryRun.status)

  const trajectory: SessionTrajectory = {
    projectId: pid,
    sessionId: reqSessionId || extractSessionIdFromUri(primaryRun.native_uri, primaryRun.run_id),
    runId: primaryRun.run_id,
    opencodeSessionId: extractOpenCodeSessionId(primaryRun.native_uri),
    workstreamId: ws?.workstream_id ?? null,
    workstreamTitle: ws ? sanitizeHumanText(ws.title, ws.slug) : null,
    assignmentState: primaryRaw.assignment_state === "ambiguous" ? "ambiguous" : "confirmed",
    candidateWorkstreamIds: parseJsonStringArray(primaryRaw.candidate_workstream_ids_json),
    title: sanitizeHumanText(primaryRun.title, primaryRun.run_id),
    harness: effectiveHarness,
    modelRef: primaryRun.model_ref ?? partnerRun?.model_ref ?? null,
    branch, headSha, shortSha: headSha ? headSha.slice(0, 7) : null,
    status: primaryRun.status, statusLabel, statusTone: classifyHumanStatusTone(statusLabel),
    startedAt: runSpan.startedAt, endedAt: runSpan.endedAt, durationMs: runSpan.durationMs,
    turns: turnNodes, relatedRuns, touchedFiles: [...sessionFileSet].slice(0, 40),
    commits: allCommits.map(toCommitNode), totalSubagents,
    foreignBridge: bridgeRow
      ? { hostRunId: bridgeRow.host_run_id, foreignRunId: bridgeRow.foreign_run_id, foreignHarness: bridgeRow.foreign_harness, bridgeKind: bridgeRow.bridge_kind }
      : null,
  }

  return budgetActiveTrajectoryResult(
    {
      ok: true,
      state: "active",
      project_id: pid,
      session_id: trajectory.sessionId,
      trajectory,
      pulse,
      recent_sessions: [],
      canvas: computeTrajectoryCanvasLayout(trajectory, undefined, [], project.name),
    },
    project.name,
  )
}
