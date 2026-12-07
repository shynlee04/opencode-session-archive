import type { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import path from "node:path"
import {
  assignWorkstreamNamespace, evaluateStageBoundaryAutoSplit, mintEcosystemEdgeId,
  mintWorkstreamId, normalizeRepoPath, scrubPortableText, shouldMintWorkstreamForRun,
  type ClassificationTagRecord, type CoChangeEdgeRecord, type CompactionEpochRecord, type DevelopmentStage,
  type HandoffAttachmentRef, type HandoffBundleInput,
  type ProjectRecord, type TaskDispatchRecord, type TurnAnchorRecord, type WorkUnitKind, type WorkUnitStatus,
  type WorkstreamCandidate,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import { classifyCommitClosure, exportPortableLayer, indexCommitHistory } from "../../git-intel/index.ts"
import {
  synthesizeWorkflowLoops, toTaskDispatchRecord, toTurnAnchorRecord, type DistilledTurnAnchor,
  type ObservedAttachmentRef, type ObservedCommandEvent, type ObservedTaskDispatch, type SynthesizedEcosystemEdge,
} from "../../observers/index.ts"
import {
  propagateEcosystemStaleness, runImmediate,
  updateHandoffBundleDelivery,
  upsertClassificationTagsBatch, upsertEcosystemEdgesBatch,
  upsertTaskDispatchesBatch, upsertTurnAnchorsBatch, upsertWorkflowLoopsBatch, upsertWorkstreamsBatch,
  writeMarkdownViews, type EcosystemEdgeRecord, type HandoffBundleRecord, type LivingArtifactWorkstreamBinding,
  type WorkflowLoopRecord, type WorkstreamRecord,
} from "../../store/index.ts"
import { queryHubSnapshot } from "../../store/readonly.ts"
import { vectorizeLocalDense384 } from "./local-dense-embedder.ts"
import { isPortableEnabledForRepo } from "./poller-autoreg.ts"
import {
  bindLivingArtifactsAndAutoClose,
  buildHandoffManifestInput,
  deliverableCardRelPath,
  hydrateRunsForProject,
  reassignWorkstreamInTx,
  rescueAttachments,
  slugifyHygieneSegment,
  stageHandoffBundleInTx,
  type HydratedEngineBRun,
  type RawCommitBatchRow,
  type ReassignWorkstreamResult,
  type StageHandoffParams,
  type StageHandoffResult,
} from "./poller-hygiene.ts"

export {
  reassignWorkstreamInTx,
  stageHandoffBundleInTx,
  type ReassignWorkstreamResult,
  type StageHandoffParams,
  type StageHandoffResult,
}

const EXPLICIT_PATH_RE = /(?:[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+|[A-Za-z0-9_.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|sql|json|md|toml|yaml|yml))/g
const TICKET_REF_RE = /\b(?:[A-Z]{2,10}-\d+|#\d+|REQ-[A-Z0-9-]+|E\d+-\d+)\b/g

export interface IndexedCommitBatchLite {
  readonly commit_sha: string; readonly workflow_loop_id?: string | null
  readonly attributed_run_id: string | null; readonly summary: string; readonly committed_at: number
}

export interface OffThreadCommitIndexOptions {
  readonly repoRoot: string; readonly projectId: string
  readonly workstreamSlugToIdEntries: ReadonlyArray<readonly [string, string]>
  readonly workflowLoops: ReadonlyArray<{ readonly workflowLoopId: string; readonly workstreamId: string | null; readonly primaryRunId: string | null; readonly startedAt: number; readonly endedAt: number | null }>
  readonly runs: ReadonlyArray<{ readonly runId: string; readonly harness: string; readonly workstreamId: string | null; readonly workflowLoopId: string | null; readonly worktreeId: string | null; readonly createdAt: number; readonly completedAt: number | null }>
  readonly maxCommits: number; readonly syncPatchIdLimit: number
}

export interface ObservedEngineBInputs {
  readonly turnAnchors: readonly DistilledTurnAnchor[]; readonly taskDispatches: readonly ObservedTaskDispatch[]
  readonly commandEvents: readonly ObservedCommandEvent[]
  readonly userUploadsBySessionId?: ReadonlyMap<string, readonly ObservedAttachmentRef[]>
  readonly snapshotsByProjectId?: ReadonlyMap<string, { readonly projectId: string; readonly canonicalRoot: string }>
  readonly projectId?: string; readonly forceCommitCheck?: boolean
  readonly indexCommitsOffThread?: (opts: OffThreadCommitIndexOptions) => Promise<{ readonly batches: readonly IndexedCommitBatchLite[] }>
}

export interface DistillEngineBResult {
  readonly distilledCount: number; readonly handoffsStaged: number; readonly affectedProjectIds: readonly string[]
}
const VALID_STAGES = new Set<DevelopmentStage>(["intake", "research", "design", "spec", "implement", "review", "remediate", "verify", "commit", "uat", "closed"])
const slugifySegment = slugifyHygieneSegment

function safeParseJsonArray<T>(raw: string | null | undefined): T[] {
  if (!raw || raw === "[]") return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as T[]) : []
  } catch {
    // intentional: malformed JSON array defaults cleanly to empty list
    return []
  }
}

function extractCitedPaths(text: string): string[] {
  const out = new Set<string>()
  for (const m of text.match(EXPLICIT_PATH_RE) ?? []) {
    const norm = normalizeRepoPath(m)
    if (norm && !norm.includes("..")) out.add(norm)
  }
  return [...out]
}

function extractTicketRefs(text: string): string[] {
  return [...new Set(text.match(TICKET_REF_RE) ?? [])]
}

function inferStageFromText(text: string, hasCommits: boolean): DevelopmentStage {
  const lower = text.toLowerCase()
  if (/\b(?:verify|typecheck|gate|doctor|prepublish|uat|test\s+suite|acceptance)\b/.test(lower)) return "verify"
  if (/\b(?:spec|plan|blueprint|architect|adr|ticket|design)\b/.test(lower)) return "spec"
  if (/\b(?:handoff|commit|release|closeout|atomic)\b/.test(lower) && hasCommits) return "commit"
  if (!hasCommits && /\b(?:debate|audit|investigat|explore|diagnos|compare|screenshot|proposal)\b/.test(lower)) {
    return "research"
  }
  return hasCommits ? "implement" : "research"
}

function inferWorkstreamKind(text: string, stage: DevelopmentStage): WorkUnitKind {
  const lower = text.toLowerCase()
  if (/\bepic\b/.test(lower)) return "epic"
  if (/\bmilestone\b/.test(lower)) return "milestone"
  if (/\bticket\b|\b[a-z]+-\d+\b/i.test(lower)) return "ticket"
  return stage === "research" || stage === "intake" ? "branch_goal" : "milestone"
}
function toValidStage(stage: string | null | undefined): DevelopmentStage {
  const clean = stage?.trim().toLowerCase() as DevelopmentStage
  return VALID_STAGES.has(clean) ? clean : "implement"
}
function pushGroupItem<K, V>(map: Map<K, V[]>, key: K, item: V): void {
  const arr = map.get(key)
  if (arr) arr.push(item)
  else map.set(key, [item])
}

function buildWorkstreamCandidates(db: Database, projectId: string, workstreams: readonly WorkstreamRecord[], runs: readonly HydratedEngineBRun[]): WorkstreamCandidate[] {
  const runWsMap = new Map<string, string>(), keywordsByWs = new Map<string, Set<string>>(), pathsByWs = new Map<string, Set<string>>()
  const addKw = (wsId: string, text: string) => {
    let set = keywordsByWs.get(wsId); if (!set) { set = new Set<string>(); keywordsByWs.set(wsId, set) }
    for (const tok of text.toLowerCase().split(/[^a-z0-9_.-]+/)) if (tok.length >= 2) set.add(tok)
  }
  const addPath = (wsId: string, p: string) => {
    const norm = normalizeRepoPath(p); if (!norm) return
    let set = pathsByWs.get(wsId); if (!set) { set = new Set<string>(); pathsByWs.set(wsId, set) }
    set.add(norm)
  }
  for (const r of runs) if (r.workstream_id) { runWsMap.set(r.run_id, r.workstream_id); addKw(r.workstream_id, r.title) }
  if (runWsMap.size > 0) {
    for (const t of db.query("SELECT run_id, intent_summary FROM turn_anchor WHERE project_id = ?").all(projectId) as Array<{ run_id: string; intent_summary: string }>) {
      const wsId = runWsMap.get(t.run_id); if (!wsId) continue
      addKw(wsId, t.intent_summary); for (const p of extractCitedPaths(t.intent_summary)) addPath(wsId, p)
    }
    for (const d of db.query("SELECT parent_run_id, task_title, scope_paths_json FROM task_dispatch WHERE project_id = ?").all(projectId) as Array<{ parent_run_id: string; task_title: string; scope_paths_json: string }>) {
      const wsId = runWsMap.get(d.parent_run_id); if (!wsId) continue
      addKw(wsId, d.task_title); for (const p of safeParseJsonArray<string>(d.scope_paths_json)) addPath(wsId, p)
    }
  }
  return workstreams.filter((ws) => ws.status !== "superseded" && ws.status !== "done").map((ws) => ({
    workstreamId: ws.workstream_id, slug: ws.slug, title: ws.title, stage: toValidStage(ws.current_stage),
    lastActiveAt: ws.last_active_at, branch: ws.branch, ticketRefs: ws.external_ref ? [ws.external_ref] : [],
    keywords: [...(keywordsByWs.get(ws.workstream_id) ?? [])],
    citedPaths: [...safeParseJsonArray<string>(ws.target_modules_json), ...(pathsByWs.get(ws.workstream_id) ?? [])],
  }))
}

function hydrateStoredTurnsAsDistilled(db: Database, projectId: string, scopedRunIds?: readonly string[]): DistilledTurnAnchor[] {
  const rows: TurnAnchorRecord[] = []
  if (scopedRunIds !== undefined) {
    if (scopedRunIds.length === 0) return []
    for (let i = 0; i < scopedRunIds.length; i += 200) {
      const slice = scopedRunIds.slice(i, i + 200)
      const ph = slice.map(() => "?").join(", ")
      rows.push(
        ...(db
          .query(`SELECT * FROM turn_anchor WHERE project_id = ? AND run_id IN (${ph}) ORDER BY started_at ASC, turn_seq ASC`)
          .all(projectId, ...slice) as TurnAnchorRecord[]),
      )
    }
    rows.sort((a, b) => a.started_at - b.started_at || a.turn_seq - b.turn_seq)
  } else {
    rows.push(
      ...(db.query("SELECT * FROM turn_anchor WHERE project_id = ? ORDER BY started_at ASC, turn_seq ASC").all(projectId) as TurnAnchorRecord[]),
    )
  }
  return rows.map((r) => ({
    turnId: r.turn_id, projectId: r.project_id, sessionId: r.run_id, runId: r.run_id, messageId: r.turn_id,
    turnSeq: r.turn_seq, displayText: r.intent_summary, attachments: safeParseJsonArray<ObservedAttachmentRef>(r.attachment_refs_json),
    comments: [], agentNames: [], skillNames: [], assistantOutcomeSummary: r.assistant_outcome_summary,
    startedAt: r.started_at, endedAt: r.ended_at, durationMs: r.duration_ms, intentSummary: r.intent_summary,
    intentClass: r.intent_class, pivotKind: r.pivot_kind, rejectedClaims: safeParseJsonArray<string>(r.rejected_claims_json), classificationTags: [],
  }))
}

function hydrateStoredDispatchesAsObserved(db: Database, projectId: string, scopedRunIds?: readonly string[]): ObservedTaskDispatch[] {
  const rows: TaskDispatchRecord[] = []
  if (scopedRunIds !== undefined) {
    if (scopedRunIds.length === 0) return []
    for (let i = 0; i < scopedRunIds.length; i += 200) {
      const slice = scopedRunIds.slice(i, i + 200)
      const ph = slice.map(() => "?").join(", ")
      rows.push(
        ...(db
          .query(`SELECT * FROM task_dispatch WHERE project_id = ? AND parent_run_id IN (${ph}) ORDER BY started_at ASC, turn_seq ASC`)
          .all(projectId, ...slice) as TaskDispatchRecord[]),
      )
    }
    rows.sort((a, b) => a.started_at - b.started_at || a.turn_seq - b.turn_seq)
  } else {
    rows.push(
      ...(db.query("SELECT * FROM task_dispatch WHERE project_id = ? ORDER BY started_at ASC, turn_seq ASC").all(projectId) as TaskDispatchRecord[]),
    )
  }
  return rows.map((d) => ({
    dispatchId: d.dispatch_id, projectId: d.project_id, parentRunId: d.parent_run_id, parentSessionId: d.parent_run_id,
    turnSeq: d.turn_seq, childRunId: d.child_run_id, childSessionId: null, workflowLoopId: d.workflow_loop_id,
    role: d.role, modelRef: d.model_ref, taskTitle: d.task_title, taskPromptAnchor: d.task_prompt_anchor,
    scopePaths: safeParseJsonArray<string>(d.scope_paths_json), reportedOutcome: d.reported_outcome,
    verifiedOutcome: d.verified_outcome, commitShas: safeParseJsonArray<string>(d.commit_shas_json),
    deliverableCardPath: d.deliverable_card_path, deliverableSummary: d.task_title, deliverableCitations: [],
    invokedSkills: [], startedAt: d.started_at, endedAt: d.ended_at, durationMs: d.duration_ms,
  }))
}

function dotFloat32(a: Float32Array, b: Float32Array): number {
  let sum = 0
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i += 1) sum += a[i]! * b[i]!
  return sum
}

function selectBoundedCandidates(
  candidates: readonly WorkstreamCandidate[], byTicket: ReadonlyMap<string, WorkstreamCandidate[]>, byPath: ReadonlyMap<string, WorkstreamCandidate[]>,
  ticketRefs: readonly string[], citedPaths: readonly string[], _nowMs: number,
): readonly WorkstreamCandidate[] {
  if (candidates.length <= 128) return candidates
  const selected = new Set<WorkstreamCandidate>()
  for (const t of ticketRefs) for (const c of byTicket.get(t.trim().toUpperCase()) ?? []) selected.add(c)
  for (const p of citedPaths) for (const c of byPath.get(p) ?? []) selected.add(c)
  for (let i = candidates.length - 1; i >= 0 && selected.size < 128; i -= 1) {
    selected.add(candidates[i]!)
  }
  return [...selected]
}

function indexCandidateRef(byTicket: Map<string, WorkstreamCandidate[]>, byPath: Map<string, WorkstreamCandidate[]>, cand: WorkstreamCandidate): void {
  for (const t of cand.ticketRefs ?? []) pushGroupItem(byTicket, t.trim().toUpperCase(), cand)
  for (const p of cand.citedPaths ?? []) pushGroupItem(byPath, p, cand)
}

interface PreparedProjectEngineB {
  readonly project: ProjectRecord; readonly runs: HydratedEngineBRun[]; readonly runById: Map<string, HydratedEngineBRun>
  readonly turnsByRunId: Map<string, DistilledTurnAnchor[]>; readonly dispatchesByParentRunId: Map<string, ObservedTaskDispatch[]>
  readonly commandsByRunId: Map<string, ObservedCommandEvent[]>; readonly incomingTurnIds: Set<string>; readonly storedTurnIds: Set<string>
  readonly incomingDispatchIds: Set<string>; readonly storedDispatchIds: Set<string>; readonly commitRows: RawCommitBatchRow[]
  readonly existingBundles: HandoffBundleRecord[]; readonly existingLoopById: Map<string, WorkflowLoopRecord>
  readonly workstreamMap: Map<string, WorkstreamRecord>; readonly usedSlugs: Set<string>; readonly candidates: WorkstreamCandidate[]
  readonly candidateByWsId: Map<string, WorkstreamCandidate>; readonly candidatesByTicket: Map<string, WorkstreamCandidate[]>
  readonly candidatesByPath: Map<string, WorkstreamCandidate[]>; readonly candidateVecByWsId: Map<string, Float32Array>
  readonly worktreeBranchById: Map<string, string>; readonly livingArtifactPaths: Set<string>
  readonly artifactBindings: Map<string, LivingArtifactWorkstreamBinding>
  readonly dirtyWorkstreams: Map<string, WorkstreamRecord>
  readonly runWsMap: Map<string, string>; readonly pendingRunAssignments: Array<[string | null, string, string, string, string]>
  readonly headMissingFromCommits: boolean; projectChanged: boolean
}

function prepareProjectEngineB(
  db: Database, homeDir: string, project: ProjectRecord, inputs: ObservedEngineBInputs,
): PreparedProjectEngineB | null {
  const allRuns = hydrateRunsForProject(db, project.project_id)
  if (allRuns.length === 0) return null
  const allRunById = new Map(allRuns.map((r) => [r.run_id, r]))
  const incomingTurns = inputs.turnAnchors.filter((t) => t.projectId === project.project_id || allRunById.has(t.runId))
  const incomingDispatches = inputs.taskDispatches.filter((d) => d.projectId === project.project_id || allRunById.has(d.parentRunId))
  const incomingCommands = inputs.commandEvents.filter(
    (c) => (c.runId && allRunById.has(c.runId)) || c.worktreePath === project.canonical_root || c.worktreePath?.startsWith(`${project.canonical_root}/`),
  )

  const existingWorkstreams = db.query("SELECT * FROM workstream WHERE project_id = ? ORDER BY last_active_at ASC").all(project.project_id) as WorkstreamRecord[]
  const existingLoops = db.query("SELECT * FROM workflow_loop WHERE project_id = ?").all(project.project_id) as WorkflowLoopRecord[]
  const commitRows = db.query("SELECT commit_sha, workstream_id, workflow_loop_id, summary, paths_json, trailers_json, committed_at FROM commit_batch WHERE project_id = ? ORDER BY committed_at DESC, seq_order DESC LIMIT 100").all(project.project_id) as RawCommitBatchRow[]
  const existingBundles = db.query("SELECT * FROM handoff_bundle WHERE project_id = ?").all(project.project_id) as HandoffBundleRecord[]

  const bundleTargetRunIds = new Set(
    existingBundles.map((b) => b.target_run_id).filter((id): id is string => Boolean(id)),
  )
  const allRunsHandled = allRuns.every((r) => {
    if (r.workflow_loop_id === null && r.workstream_id === null && (r.supersedes_run_id || bundleTargetRunIds.has(r.run_id))) {
      return false
    }
    if (r.workflow_loop_id !== null) {
      return true
    }
    return !shouldMintWorkstreamForRun({ depth: r.depth, parentRunId: r.parent_run_id, title: r.title }) && r.workstream_id === null
  })
  const headMissingFromCommits = Boolean(project.last_head_sha) && !commitRows.some((c) => c.commit_sha === project.last_head_sha)
  const hasPendingHandoffs = existingBundles.some((b) => b.delivery_status === "prepared" || b.delivery_status === "dispatched")
  if (!inputs.forceCommitCheck && incomingTurns.length === 0 && incomingDispatches.length === 0 && incomingCommands.length === 0 && allRunsHandled && existingLoops.length > 0 && !headMissingFromCommits && !hasPendingHandoffs) {
    return null
  }

  let runs = allRuns
  let runById = allRunById
  let incrementalHandledOnly = false
  if (!inputs.forceCommitCheck && allRunsHandled && existingLoops.length > 0 && !headMissingFromCommits && !hasPendingHandoffs) {
    const touchedRunIds = new Set<string>()
    for (const t of incomingTurns) touchedRunIds.add(t.runId)
    for (const d of incomingDispatches) touchedRunIds.add(d.parentRunId)
    for (const c of incomingCommands) if (c.runId) touchedRunIds.add(c.runId)
    const touchedWsIds = new Set<string>()
    let hasUnassigned = false
    for (const rid of touchedRunIds) {
      const wsId = allRunById.get(rid)?.workstream_id
      if (wsId) touchedWsIds.add(wsId)
      else hasUnassigned = true
    }
    if (!hasUnassigned && touchedWsIds.size > 0 && touchedWsIds.size <= 12) {
      runs = allRuns.filter((r) => r.workstream_id && touchedWsIds.has(r.workstream_id))
      runById = new Map(runs.map((r) => [r.run_id, r]))
      incrementalHandledOnly = true
    }
  }

  const scopedRunIds = incrementalHandledOnly ? [...runById.keys()] : undefined
  const storedTurns = hydrateStoredTurnsAsDistilled(db, project.project_id, scopedRunIds)
  const storedTurnIds = new Set(storedTurns.map((t) => t.turnId))
  const mergedTurnsById = new Map(storedTurns.map((t) => [t.turnId, t]))
  const incomingTurnIds = new Set<string>()
  for (const t of incomingTurns) {
    const extraUploads = inputs.userUploadsBySessionId?.get(t.sessionId) ?? inputs.userUploadsBySessionId?.get(t.runId) ?? []
    if (t.attachments.length === 0 && extraUploads.length === 0) {
      mergedTurnsById.set(t.turnId, t.projectId === project.project_id ? t : { ...t, projectId: project.project_id })
    } else {
      const rescued = rescueAttachments(homeDir, project, [...t.attachments, ...extraUploads])
      mergedTurnsById.set(t.turnId, { ...t, projectId: project.project_id, attachments: rescued.mergedRefs })
    }
    incomingTurnIds.add(t.turnId)
  }
  const storedDispatches = hydrateStoredDispatchesAsObserved(db, project.project_id, scopedRunIds)
  const storedDispatchIds = new Set(storedDispatches.map((d) => d.dispatchId))
  const mergedDispatchesById = new Map(storedDispatches.map((d) => [d.dispatchId, d]))
  const incomingDispatchIds = new Set<string>()
  for (const d of incomingDispatches) {
    mergedDispatchesById.set(d.dispatchId, { ...d, projectId: project.project_id })
    incomingDispatchIds.add(d.dispatchId)
  }

  const turnsByRunId = new Map<string, DistilledTurnAnchor[]>()
  for (const t of [...mergedTurnsById.values()].sort((a, b) => a.startedAt - b.startedAt || a.turnSeq - b.turnSeq)) pushGroupItem(turnsByRunId, t.runId, t)
  const dispatchesByParentRunId = new Map<string, ObservedTaskDispatch[]>()
  for (const d of [...mergedDispatchesById.values()].sort((a, b) => a.startedAt - b.startedAt || a.turnSeq - b.turnSeq)) pushGroupItem(dispatchesByParentRunId, d.parentRunId, d)
  const commandsByRunId = new Map<string, ObservedCommandEvent[]>()
  for (const c of incomingCommands) if (c.runId) pushGroupItem(commandsByRunId, c.runId, c)

  const workstreamMap = new Map(existingWorkstreams.map((w) => [w.workstream_id, w]))
  const usedSlugs = new Set(existingWorkstreams.map((w) => w.slug))
  const candidates = incrementalHandledOnly ? [] : buildWorkstreamCandidates(db, project.project_id, existingWorkstreams, runs)
  const candidateByWsId = new Map(candidates.map((c) => [c.workstreamId, c]))
  const candidatesByTicket = new Map<string, WorkstreamCandidate[]>()
  const candidatesByPath = new Map<string, WorkstreamCandidate[]>()
  const candidateVecByWsId = new Map<string, Float32Array>()
  for (const c of candidates) {
    indexCandidateRef(candidatesByTicket, candidatesByPath, c)
    candidateVecByWsId.set(c.workstreamId, vectorizeLocalDense384(`${c.title} ${c.slug} ${(c.keywords ?? []).slice(0, 24).join(" ")}`))
  }
  const worktreeBranchById = new Map<string, string>(
    (
      db.query("SELECT worktree_id, branch FROM worktree WHERE project_id = ?").all(project.project_id) as Array<{
        worktree_id: string
        branch: string | null
      }>
    )
      .filter((w): w is { worktree_id: string; branch: string } => typeof w.branch === "string" && w.branch.trim().length > 0)
      .map((w) => [w.worktree_id, w.branch]),
  )
  const livingArtifactPaths = new Set<string>(
    (
      db
        .query("SELECT rel_path FROM living_artifact WHERE project_id = ? AND lifecycle_status != 'archived'")
        .all(project.project_id) as Array<{ rel_path: string }>
    ).map((r) => normalizeRepoPath(r.rel_path)),
  )
  const runWsMap = new Map<string, string>()
  for (const r of runs) if (r.workstream_id && workstreamMap.has(r.workstream_id)) runWsMap.set(r.run_id, r.workstream_id)

  return {
    project, runs, runById, turnsByRunId, dispatchesByParentRunId, commandsByRunId,
    incomingTurnIds, storedTurnIds, incomingDispatchIds, storedDispatchIds,
    commitRows, existingBundles, existingLoopById: new Map(existingLoops.map((l) => [l.workflow_loop_id, l])),
    workstreamMap, usedSlugs, candidates, candidateByWsId, candidatesByTicket, candidatesByPath, candidateVecByWsId,
    worktreeBranchById, livingArtifactPaths, artifactBindings: new Map(),
    dirtyWorkstreams: new Map(), runWsMap, pendingRunAssignments: [], headMissingFromCommits, projectChanged: false,
  }
}

function stepAssignWorkstreamsSlice(ctx: PreparedProjectEngineB, startIdx: number, count: number): number {
  const { project, runs, turnsByRunId, dispatchesByParentRunId, workstreamMap, usedSlugs, candidates, candidateByWsId, candidatesByTicket, candidatesByPath, candidateVecByWsId, worktreeBranchById, livingArtifactPaths, artifactBindings, dirtyWorkstreams, runWsMap, pendingRunAssignments, commitRows } = ctx
  const endIdx = Math.min(runs.length, startIdx + count)
  for (let idx = startIdx; idx < endIdx; idx += 1) {
    const run = runs[idx]!
    const runTurns = turnsByRunId.get(run.run_id) ?? []
    const runDispatches = dispatchesByParentRunId.get(run.run_id) ?? []
    const promptText = runTurns[0]?.displayText || runTurns[0]?.intentSummary || run.title || ""
    const combinedText = [promptText, ...runTurns.map((t) => t.intentSummary), ...runDispatches.map((d) => d.taskTitle)].join("\n")
    const citedPaths = [...extractCitedPaths(combinedText), ...runDispatches.flatMap((d) => d.scopePaths)]
    const citedArtifactPaths = citedPaths.filter((p) => livingArtifactPaths.has(normalizeRepoPath(p)))

    if (run.workstream_id && workstreamMap.has(run.workstream_id)) {
      runWsMap.set(run.run_id, run.workstream_id)
      for (const artPath of citedArtifactPaths) {
        artifactBindings.set(normalizeRepoPath(artPath), { relPath: normalizeRepoPath(artPath), workstreamId: run.workstream_id })
      }
      continue
    }
    const hasNewActivity = runTurns.some((t) => ctx.incomingTurnIds.has(t.turnId)) || runDispatches.some((d) => ctx.incomingDispatchIds.has(d.dispatchId))
    if (run.assignment_state === "ambiguous" && !hasNewActivity) continue
    if (run.parent_run_id && runWsMap.has(run.parent_run_id)) {
      const pWsId = runWsMap.get(run.parent_run_id)!
      const ws = workstreamMap.get(pWsId)!
      pendingRunAssignments.push([pWsId, "confirmed", JSON.stringify([pWsId]), `${slugifySegment(project.name, "project")}/${slugifySegment(ws.slug, "ws")}/${ws.current_stage}#01`, run.run_id])
      runWsMap.set(run.run_id, pWsId); ctx.projectChanged = true
      continue
    }
    const explicitWsId =
      (run.supersedes_run_id
        ? (runWsMap.get(run.supersedes_run_id) ?? ctx.runById.get(run.supersedes_run_id)?.workstream_id ?? undefined)
        : undefined) ??
      ctx.existingBundles.find((b) => b.target_run_id === run.run_id)?.workstream_id ??
      undefined
    const explicitWs = explicitWsId ? workstreamMap.get(explicitWsId) : undefined
    const isSubagentChild = (typeof run.depth === "number" && run.depth > 0) || Boolean(run.parent_run_id)
    if (isSubagentChild || (!explicitWs && !shouldMintWorkstreamForRun({ depth: run.depth, parentRunId: run.parent_run_id, promptText, title: run.title }))) {
      continue
    }

    const stage = inferStageFromText(combinedText, commitRows.length > 0)
    const ticketRefs = extractTicketRefs(combinedText)
    const runNowMs = run.last_event_at || Date.now()
    const runBranch = (run.worktree_id ? worktreeBranchById.get(run.worktree_id) : null) ?? project.default_branch
    const activeCandidates = selectBoundedCandidates(candidates, candidatesByTicket, candidatesByPath, ticketRefs, citedPaths, runNowMs)
    const vectorScores: Record<string, number> = {}
    if (activeCandidates.length > 0 && combinedText.trim().length > 0) {
      const queryVec = vectorizeLocalDense384(combinedText.slice(0, 600))
      for (const cand of activeCandidates) {
        const candVec = candidateVecByWsId.get(cand.workstreamId)
        if (!candVec) continue
        const sim = dotFloat32(queryVec, candVec)
        if (sim > 0.1) vectorScores[cand.workstreamId] = Number(sim.toFixed(4))
      }
    }
    const assignment = assignWorkstreamNamespace({
      projectSlug: project.name,
      promptText: promptText || run.title || "Continue workstream",
      stage,
      nowMs: runNowMs,
      startedAt: run.created_at,
      depth: run.depth,
      parentRunId: run.parent_run_id,
      runTitle: run.title,
      activeWorkstreams: activeCandidates,
      ...(explicitWs ? { explicitWorkstreamId: explicitWs.workstream_id, explicitWorkstreamSlug: explicitWs.slug } : {}),
      branch: runBranch,
      defaultBranch: project.default_branch,
      ticketRefs,
      citedArtifactPaths,
      citedPaths,
      vectorScores,
    })

    if (assignment.matchMethod === "suppressed_noise") {
      continue
    }

    let targetWsId = assignment.workstreamId
    if (assignment.isNewWorkstream || !targetWsId || !workstreamMap.has(targetWsId)) {
      if (assignment.assignmentState === "ambiguous" && assignment.candidateWorkstreamIds.length >= 2) {
        pendingRunAssignments.push([null, "ambiguous", JSON.stringify(assignment.candidateWorkstreamIds), assignment.canonicalNamespace, run.run_id])
        ctx.projectChanged = true
        continue
      }
      const baseSlug = assignment.workstreamSlug || "workstream"
      const runHash = sha256Hex(`${project.project_id}:${baseSlug}:${run.run_id}`).slice(0, 8)
      let uniqueSlug = baseSlug
      if (usedSlugs.has(uniqueSlug)) {
        uniqueSlug = `${baseSlug.slice(0, 55)}-${runHash.slice(0, 6)}`
        for (let n = 1; usedSlugs.has(uniqueSlug); n += 1) uniqueSlug = `${baseSlug.slice(0, 50)}-${runHash.slice(0, 6)}-${n}`
      }
      usedSlugs.add(uniqueSlug)
      const mintedId = mintWorkstreamId(uniqueSlug, runHash)
      const now = run.last_event_at || Date.now()
      const targetModules = [...new Set(citedPaths)].slice(0, 8)
      const wsRec: WorkstreamRecord = {
        workstream_id: mintedId, project_id: project.project_id, parent_workstream_id: null,
        slug: uniqueSlug, kind: inferWorkstreamKind(combinedText, stage),
        title: scrubPortableText((promptText || run.title || uniqueSlug).slice(0, 120), { allowSecretOnly: true }) || uniqueSlug,
        external_ref: ticketRefs[0] ?? null, current_stage: assignment.stage,
        status: "active" as WorkUnitStatus, assignment_state: "confirmed", branch: runBranch,
        candidate_workstream_ids_json: JSON.stringify([mintedId]), staleness_verdict: "VALID", conflict_state: "NONE",
        base_commit_sha: run.start_head_sha ?? project.last_head_sha, latest_commit_sha: run.end_head_sha ?? project.last_head_sha,
        target_modules_json: JSON.stringify(targetModules),
        started_at: run.created_at || now, ended_at: null, duration_ms: run.duration_ms, last_active_at: now, updated_at: now,
      }
      dirtyWorkstreams.set(mintedId, wsRec); workstreamMap.set(mintedId, wsRec)
      const cand: WorkstreamCandidate = {
        workstreamId: mintedId, slug: wsRec.slug, title: wsRec.title, stage: wsRec.current_stage,
        lastActiveAt: wsRec.last_active_at, branch: wsRec.branch, ticketRefs: wsRec.external_ref ? [wsRec.external_ref] : [],
        keywords: [...new Set(combinedText.toLowerCase().split(/[^a-z0-9_.-]+/).filter((t) => t.length >= 2))], citedPaths: targetModules,
      }
      candidates.push(cand); candidateByWsId.set(mintedId, cand); indexCandidateRef(candidatesByTicket, candidatesByPath, cand)
      candidateVecByWsId.set(mintedId, vectorizeLocalDense384(`${cand.title} ${cand.slug} ${(cand.keywords ?? []).slice(0, 24).join(" ")}`))
      targetWsId = mintedId
    } else {
      const ws = workstreamMap.get(targetWsId)!
      const nextLastActive = Math.max(ws.last_active_at, run.last_event_at || Date.now())
      const nextCommit = run.end_head_sha ?? ws.latest_commit_sha
      if (nextLastActive !== ws.last_active_at || nextCommit !== ws.latest_commit_sha) {
        const updatedWs: WorkstreamRecord = { ...ws, last_active_at: nextLastActive, updated_at: Date.now(), latest_commit_sha: nextCommit }
        dirtyWorkstreams.set(targetWsId, updatedWs); workstreamMap.set(targetWsId, updatedWs)
        const cand = candidateByWsId.get(targetWsId)
        if (cand) {
          const nextCand: WorkstreamCandidate = { ...cand, lastActiveAt: updatedWs.last_active_at }
          candidateByWsId.set(targetWsId, nextCand)
          const idx = candidates.indexOf(cand)
          if (idx >= 0) candidates[idx] = nextCand
        }
      }
    }
    for (const artPath of citedArtifactPaths) {
      artifactBindings.set(normalizeRepoPath(artPath), { relPath: normalizeRepoPath(artPath), workstreamId: targetWsId })
    }
    pendingRunAssignments.push([targetWsId, "confirmed", JSON.stringify([targetWsId]), assignment.canonicalNamespace, run.run_id])
    runWsMap.set(run.run_id, targetWsId); ctx.projectChanged = true
  }
  return endIdx
}

interface SynthesizedProjectEngineB {
  readonly persistedLoops: WorkflowLoopRecord[]; readonly dirtyLoops: WorkflowLoopRecord[]; readonly runsNeedingLoopUpdate: Array<[string, string]>
  readonly turnRecords: TurnAnchorRecord[]; readonly dispatchRecords: TaskDispatchRecord[]; readonly allTags: ClassificationTagRecord[]
  readonly allEdges: SynthesizedEcosystemEdge[]; readonly loopByRunId: Map<string, string>; readonly runsByGroup: Map<string, HydratedEngineBRun[]>
}

interface SynthesisAccumulator extends SynthesizedProjectEngineB {
  readonly commitsByWs: Map<string, string[]>; readonly allCommitShas: string[]; readonly dirtyLoopIds: Set<string>
}

function initSynthesisAccumulator(ctx: PreparedProjectEngineB): SynthesisAccumulator {
  const runsByGroup = new Map<string, HydratedEngineBRun[]>()
  for (const r of ctx.runs) pushGroupItem(runsByGroup, ctx.runWsMap.get(r.run_id) ?? `__unassigned__:${r.root_run_id || r.run_id}`, r)
  const commitsByWs = new Map<string, string[]>()
  const allCommitShas: string[] = []
  for (const c of ctx.commitRows) {
    allCommitShas.push(c.commit_sha)
    if (c.workstream_id) pushGroupItem(commitsByWs, c.workstream_id, c.commit_sha)
  }
  return {
    runsByGroup, commitsByWs, allCommitShas, persistedLoops: [], dirtyLoops: [], dirtyLoopIds: new Set(),
    runsNeedingLoopUpdate: [], turnRecords: [], dispatchRecords: [], allTags: [], allEdges: [], loopByRunId: new Map(),
  }
}

function stepSynthesizeGroups(ctx: PreparedProjectEngineB, acc: SynthesisAccumulator, entries: ReadonlyArray<readonly [string, HydratedEngineBRun[]]>): void {
  const { project, runById, turnsByRunId, dispatchesByParentRunId, commandsByRunId, incomingTurnIds, storedTurnIds, incomingDispatchIds, storedDispatchIds, existingLoopById } = ctx
  for (const [groupKey, groupRuns] of entries) {
    const groupWsId = groupKey.startsWith("__unassigned__:") ? null : groupKey
    const groupTurns: DistilledTurnAnchor[] = []
    const groupDispatches: ObservedTaskDispatch[] = []
    const groupCommands: ObservedCommandEvent[] = []
    for (const gr of groupRuns) {
      const gt = turnsByRunId.get(gr.run_id); if (gt) groupTurns.push(...gt)
      const gd = dispatchesByParentRunId.get(gr.run_id); if (gd) groupDispatches.push(...gd)
      const gc = commandsByRunId.get(gr.run_id); if (gc) groupCommands.push(...gc)
    }
    const synth = synthesizeWorkflowLoops({
      projectId: project.project_id, workstreamId: groupWsId, rootRunId: groupRuns[0]?.root_run_id ?? groupRuns[0]?.run_id ?? null,
      runs: groupRuns, turnAnchors: groupTurns, taskDispatches: groupDispatches, commandEvents: groupCommands,
      commitShas: groupWsId ? (acc.commitsByWs.get(groupWsId) ?? []) : acc.allCommitShas,
    })
    for (const loop of synth.loops) {
      const prev = existingLoopById.get(loop.workflow_loop_id)
      const finalLoop = prev && (prev.exit_gate_status === "passed" || prev.exit_gate_status === "failed" || prev.exit_gate_status === "blocked")
        ? { ...loop, exit_gate_status: prev.exit_gate_status, preflight_gate_status: prev.preflight_gate_status, next_recommended_loop_kind: prev.next_recommended_loop_kind ?? loop.next_recommended_loop_kind, next_continuation_target: prev.next_continuation_target ?? loop.next_continuation_target, ended_at: prev.ended_at ?? loop.ended_at }
        : loop
      acc.persistedLoops.push(finalLoop)
      if (!prev || prev.workstream_id !== finalLoop.workstream_id || prev.primary_run_id !== finalLoop.primary_run_id || prev.stage !== finalLoop.stage || prev.exit_gate_status !== finalLoop.exit_gate_status || prev.preflight_gate_status !== finalLoop.preflight_gate_status || prev.ended_at !== finalLoop.ended_at) {
        acc.dirtyLoops.push(finalLoop); acc.dirtyLoopIds.add(finalLoop.workflow_loop_id)
      }
    }
    for (const [rId, lId] of synth.runToLoopId) acc.loopByRunId.set(rId, lId)
    for (const turn of groupTurns) if (incomingTurnIds.has(turn.turnId) || !storedTurnIds.has(turn.turnId)) {
      acc.turnRecords.push(toTurnAnchorRecord(turn, project.project_id, synth.turnToLoopId.get(turn.turnId) ?? synth.runToLoopId.get(turn.runId) ?? null))
    }
    for (const disp of groupDispatches) if (incomingDispatchIds.has(disp.dispatchId) || !storedDispatchIds.has(disp.dispatchId)) {
      const rec = toTaskDispatchRecord(disp, project.project_id, synth.dispatchToLoopId.get(disp.dispatchId) ?? synth.runToLoopId.get(disp.parentRunId) ?? null)
      acc.dispatchRecords.push({
        ...rec,
        child_run_id: rec.child_run_id && runById.has(rec.child_run_id) ? rec.child_run_id : null,
        deliverable_card_path: rec.deliverable_card_path ?? deliverableCardRelPath(rec),
      })
    }
    if (synth.loops.some((l) => acc.dirtyLoopIds.has(l.workflow_loop_id))) {
      acc.allTags.push(...synth.classificationTags); acc.allEdges.push(...synth.ecosystemEdges)
    }
  }
}

function finalizeSynthesis(ctx: PreparedProjectEngineB, acc: SynthesisAccumulator): SynthesizedProjectEngineB {
  for (const [rId, lId] of acc.loopByRunId) if (ctx.runById.get(rId)?.workflow_loop_id !== lId) acc.runsNeedingLoopUpdate.push([lId, rId])
  return acc
}

function synthesizeProjectEngineB(ctx: PreparedProjectEngineB): SynthesizedProjectEngineB {
  const acc = initSynthesisAccumulator(ctx)
  stepSynthesizeGroups(ctx, acc, [...acc.runsByGroup.entries()])
  return finalizeSynthesis(ctx, acc)
}

function shouldIndexProjectCommits(ctx: PreparedProjectEngineB, syn: SynthesizedProjectEngineB, inputs: ObservedEngineBInputs): boolean {
  const needsGitFetch = Boolean(inputs.forceCommitCheck) || ctx.commitRows.length === 0 || ctx.headMissingFromCommits
  return needsGitFetch && (ctx.projectChanged || syn.dirtyLoops.length > 0 || ctx.headMissingFromCommits || Boolean(inputs.forceCommitCheck)) &&
    (syn.persistedLoops.length > 0 || ctx.workstreamMap.size > 0) && existsSync(ctx.project.canonical_root)
}

function applyIndexedCommitBatchesInTx(db: Database, projectId: string, syn: SynthesizedProjectEngineB, batches: readonly IndexedCommitBatchLite[]): void {
  const now = Date.now()
  const commitEdges: EcosystemEdgeRecord[] = batches.filter((b) => Boolean(b.workflow_loop_id)).map((b) => ({
    edge_id: mintEcosystemEdgeId(sha256Hex(`${b.workflow_loop_id}:${b.commit_sha}:produces_commit`).slice(0, 12)),
    src_id: b.workflow_loop_id!, dst_id: b.commit_sha, src_kind: "workflow_loop", dst_kind: "commit_batch",
    edge_kind: "produces_commit", src_project_id: projectId, dst_project_id: projectId,
    is_tunnel: 0, weight: 1, confidence: 1, evidence_ref: b.summary, superseded_by_id: null,
    created_at: b.committed_at, updated_at: now, valid_from: b.committed_at, valid_to: null, duration_ms: 0,
  }))
  if (commitEdges.length > 0) upsertEcosystemEdgesBatch(db, commitEdges)
  if (syn.dispatchRecords.length > 0 && batches.length > 0) {
    const updatedDispatches = syn.dispatchRecords.map((d) => {
      if (safeParseJsonArray<string>(d.commit_shas_json).length > 0) return null
      const matched = batches
        .filter((b) => (d.workflow_loop_id && b.workflow_loop_id === d.workflow_loop_id) || b.attributed_run_id === d.parent_run_id || (d.child_run_id && b.attributed_run_id === d.child_run_id))
        .map((b) => b.commit_sha)
      return matched.length > 0 ? { ...d, commit_shas_json: JSON.stringify([...new Set(matched)]) } : null
    }).filter((d): d is TaskDispatchRecord => d !== null)
    if (updatedDispatches.length > 0) upsertTaskDispatchesBatch(db, updatedDispatches)
  }
}

function linkUnlinkedReceiptRunsInTx(db: Database, projectId: string, runWsMap: ReadonlyMap<string, string>, loopByRunId: ReadonlyMap<string, string>): void {
  const unlinked = db.query("SELECT DISTINCT run_id FROM verification_receipt WHERE project_id = ? AND run_id IS NOT NULL AND (workstream_id IS NULL OR workflow_loop_id IS NULL)").all(projectId) as Array<{ run_id: string }>
  if (unlinked.length === 0) return
  const upd = db.prepare("UPDATE verification_receipt SET workstream_id = COALESCE(workstream_id, ?), workflow_loop_id = COALESCE(workflow_loop_id, ?) WHERE run_id = ? AND project_id = ?")
  try {
    for (const row of unlinked) {
      const wsId = runWsMap.get(row.run_id) ?? null; const loopId = loopByRunId.get(row.run_id) ?? null
      if (wsId || loopId) upd.run(wsId, loopId, row.run_id, projectId)
    }
  } finally { upd.finalize() }
}

function postSynthesizeCommitAndHandoffInTx(
  db: Database, homeDir: string, ctx: PreparedProjectEngineB, syn: SynthesizedProjectEngineB,
  inputs: ObservedEngineBInputs, phase: "commits" | "staleness" | "handoffs" | "all", precomputedCleanTree?: boolean,
): number {
  const { project, workstreamMap, commitRows, existingBundles, runWsMap } = ctx
  const shouldIndexCommits = shouldIndexProjectCommits(ctx, syn, inputs)
  if (phase === "commits" || phase === "all") {
    if (shouldIndexCommits) {
      const refreshedRuns = hydrateRunsForProject(db, project.project_id)
      const wsSlugMap = new Map([...workstreamMap.values()].map((ws) => [ws.slug, ws.workstream_id]))
      try {
        const indexed = indexCommitHistory({
          repoRoot: project.canonical_root, projectId: project.project_id, db, workstreamSlugToId: wsSlugMap,
          workflowLoops: syn.persistedLoops.map((l) => ({ workflowLoopId: l.workflow_loop_id, workstreamId: l.workstream_id, primaryRunId: l.primary_run_id, startedAt: l.started_at, endedAt: l.ended_at })),
          runs: refreshedRuns.map((r) => ({ runId: r.run_id, harness: r.harness, workstreamId: r.workstream_id, workflowLoopId: syn.loopByRunId.get(r.run_id) ?? r.workflow_loop_id, worktreeId: r.worktree_id, createdAt: r.created_at, completedAt: r.completed_at })),
          maxCommits: 40, syncPatchIdLimit: 0,
        })
        applyIndexedCommitBatchesInTx(db, project.project_id, syn, indexed.batches)
      } catch {
        // intentional: skip commit re-attribution if repo checkout temporarily unavailable
      }
    }
    linkUnlinkedReceiptRunsInTx(db, project.project_id, runWsMap, syn.loopByRunId)
  }
  if (phase === "staleness" || phase === "all") {
    propagateEcosystemStaleness(db, { projectId: project.project_id, currentHeadSha: project.last_head_sha, respectRejectPivots: true, persist: true })
  }
  if (phase !== "handoffs" && phase !== "all") return 0

  let handoffsStaged = 0
  const latestCommits = shouldIndexCommits
    ? (db.query("SELECT commit_sha, workstream_id, workflow_loop_id, summary, paths_json, trailers_json, committed_at FROM commit_batch WHERE project_id = ? ORDER BY committed_at DESC, seq_order DESC LIMIT 25").all(project.project_id) as RawCommitBatchRow[])
    : commitRows.slice(0, 25)
  const latestCommitsByWs = new Map<string, RawCommitBatchRow[]>()
  for (const c of latestCommits) if (c.workstream_id) pushGroupItem(latestCommitsByWs, c.workstream_id, c)
  if (latestCommitsByWs.size > 0) {
    const activePassReceipts = db.query("SELECT receipt_id, workstream_id FROM verification_receipt WHERE project_id = ? AND outcome = 'pass' AND is_stale = 0").all(project.project_id) as Array<{ receipt_id: string; workstream_id: string | null }>
    const hasGlobalPass = activePassReceipts.some((r) => !r.workstream_id)
    const passingWsIds = new Set(activePassReceipts.map((r) => r.workstream_id).filter((id): id is string => Boolean(id)))
    const dirtyRow = db.query("SELECT COALESCE(SUM(material_dirty_count), 0) AS dirty FROM worktree WHERE project_id = ? AND valid_to IS NULL").get(project.project_id) as { dirty: number } | null
    let materialDirtyCount = Number(dirtyRow?.dirty ?? 0)
    if (materialDirtyCount > 0 && !inputs.snapshotsByProjectId?.has(project.project_id) && existsSync(project.canonical_root)) {
      const isClean = precomputedCleanTree !== undefined
        ? precomputedCleanTree
        : (() => {
            const stProc = Bun.spawnSync(["git", "status", "--porcelain"], { cwd: project.canonical_root, stdout: "pipe", stderr: "pipe" })
            return stProc.exitCode === 0 && stProc.stdout.toString("utf8").trim() === ""
          })()
      if (isClean) {
        materialDirtyCount = 0
        db.query("UPDATE worktree SET material_dirty_count = 0, updated_at = ? WHERE project_id = ? AND valid_to IS NULL").run(Date.now(), project.project_id)
      }
    }
    const bundledWsHeads = new Set(existingBundles.map((b) => `${b.workstream_id ?? ""}\0${b.git_head_sha ?? ""}`))
    for (const [wsId, wsCommits] of latestCommitsByWs) {
      const ws = workstreamMap.get(wsId); const headCommit = wsCommits[0]
      if (!ws || !headCommit || bundledWsHeads.has(`${wsId}\0${headCommit.commit_sha}`)) continue
      let trailers: Record<string, string | string[]> = {}
      try { trailers = JSON.parse(headCommit.trailers_json) as Record<string, string | string[]> } catch {
        // intentional: ignore invalid trailer JSON on commit batch row
      }
      const closure = classifyCommitClosure({ summary: headCommit.summary, body: Object.entries(trailers).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : String(v)}`).join("\n") })
      if (closure.isMidBurstTddRed || !closure.isClosure) continue
      const wsRuns = syn.runsByGroup.get(wsId) ?? []
      const autoEval = evaluateStageBoundaryAutoSplit({
        repoName: project.name, branch: ws.branch ?? project.default_branch, headSha: headCommit.commit_sha,
        workstreamNamespace: `${slugifySegment(project.name, "project")}/${slugifySegment(ws.slug, "ws")}/verify#01`,
        stageFrom: ws.current_stage, stageTo: "commit", goal: ws.title, mode: "afk",
        turnIdle: wsRuns.length === 0 || wsRuns.every((r) => r.status !== "running"),
        atomicCommitCount: wsCommits.length, materialDirtyCount,
        hasPassingGateReceipt: hasGlobalPass || passingWsIds.has(wsId) || closure.signals.includes("verified_by"),
        hasClosureSignal: true, hasMidBurstTddRed: false,
        recentCommits: wsCommits.slice(0, 5).map((c) => `${c.commit_sha.slice(0, 8)} ${c.summary}`),
      })
      if (autoEval.activeSignals.includes("COMMIT_STAGE_CLOSED") || autoEval.autoFork) {
        stageHandoffBundleInTx(db, homeDir, {
          projectId: project.project_id, workstreamId: wsId, sourceRunId: wsRuns.at(-1)?.run_id ?? null,
          sourceLoopId: headCommit.workflow_loop_id, triggerSignal: "COMMIT_STAGE_CLOSED", stageFrom: ws.current_stage, stageTo: "commit", gitHeadSha: headCommit.commit_sha,
        })
        handoffsStaged += 1
      }
    }
  }
  for (const hb of existingBundles) {
    if ((hb.delivery_status !== "prepared" && hb.delivery_status !== "dispatched") || !hb.workstream_id) continue
    const newerRun = (syn.runsByGroup.get(hb.workstream_id) ?? []).find((r) => r.run_id !== hb.source_run_id && r.created_at >= hb.created_at)
    if (newerRun) updateHandoffBundleDelivery(db, hb.handoff_id, { delivery_status: "bound", target_run_id: newerRun.run_id, target_loop_id: syn.loopByRunId.get(newerRun.run_id) ?? null, bound_at: Date.now() })
  }
  return handoffsStaged
}

export function distillEngineBInTx(db: Database, homeDir: string, inputs: ObservedEngineBInputs): DistillEngineBResult {
  const projects = (inputs.projectId ? db.query("SELECT * FROM project WHERE project_id = ?").all(inputs.projectId) : db.query("SELECT * FROM project").all()) as ProjectRecord[]
  if (projects.length === 0) return { distilledCount: 0, handoffsStaged: 0, affectedProjectIds: [] }
  let distilledCount = 0, handoffsStaged = 0
  const affectedProjectIds: string[] = []
  const postHygieneTargets: Array<{ projectId: string; bindings: LivingArtifactWorkstreamBinding[] }> = []
  runImmediate(db, () => {
    for (const project of projects) {
      const ctx = prepareProjectEngineB(db, homeDir, project, inputs)
      if (!ctx) continue
      stepAssignWorkstreamsSlice(ctx, 0, ctx.runs.length)
      if (ctx.dirtyWorkstreams.size > 0) upsertWorkstreamsBatch(db, [...ctx.dirtyWorkstreams.values()])
      if (ctx.pendingRunAssignments.length > 0) {
        const upd = db.prepare("UPDATE execution_run SET workstream_id = ?, assignment_state = ?, candidate_workstream_ids_json = ?, canonical_namespace = ? WHERE run_id = ?")
        try { for (const args of ctx.pendingRunAssignments) upd.run(...args) } finally { upd.finalize() }
      }
      const syn = synthesizeProjectEngineB(ctx)
      if (syn.dirtyLoops.length > 0) upsertWorkflowLoopsBatch(db, syn.dirtyLoops)
      if (syn.runsNeedingLoopUpdate.length > 0) {
        const upd = db.prepare("UPDATE execution_run SET workflow_loop_id = ? WHERE run_id = ?")
        try { for (const [lId, rId] of syn.runsNeedingLoopUpdate) upd.run(lId, rId) } finally { upd.finalize() }
      }
      if (syn.turnRecords.length > 0) upsertTurnAnchorsBatch(db, syn.turnRecords)
      if (syn.dispatchRecords.length > 0) upsertTaskDispatchesBatch(db, syn.dispatchRecords)
      if (syn.allTags.length > 0) upsertClassificationTagsBatch(db, syn.allTags)
      if (syn.allEdges.length > 0) upsertEcosystemEdgesBatch(db, syn.allEdges as EcosystemEdgeRecord[])
      const hs = postSynthesizeCommitAndHandoffInTx(db, homeDir, ctx, syn, inputs, "all")
      handoffsStaged += hs
      postHygieneTargets.push({ projectId: project.project_id, bindings: [...ctx.artifactBindings.values()] })
      if (ctx.projectChanged || syn.dirtyLoops.length > 0 || syn.turnRecords.length > 0 || syn.dispatchRecords.length > 0 || hs > 0) {
        distilledCount += syn.dirtyLoops.length + syn.turnRecords.length + syn.dispatchRecords.length + (ctx.projectChanged ? 1 : 0)
        affectedProjectIds.push(project.project_id)
      }
    }
  })
  for (const target of postHygieneTargets) {
    bindLivingArtifactsAndAutoClose(db, target.projectId, target.bindings)
  }
  return { distilledCount, handoffsStaged, affectedProjectIds }
}

async function runChunkedWrites<T>(
  items: readonly T[], chunkSize: number, writeFn: (chunk: readonly T[]) => void,
  runSerialWrite: <R>(fn: () => R | Promise<R>) => Promise<R>, yieldFn: () => Promise<void>, isClosed: () => boolean,
): Promise<void> {
  for (let i = 0; i < items.length; i += chunkSize) {
    if (isClosed()) return
    await runSerialWrite(() => { if (!isClosed()) writeFn(items.slice(i, i + chunkSize)) })
    await yieldFn()
  }
}

export async function distillEngineBProjectAsync(
  db: Database, homeDir: string, projectId: string, inputs: ObservedEngineBInputs,
  runSerialWrite: <T>(fn: () => T | Promise<T>) => Promise<T>, yieldFn: () => Promise<void>, isClosed: () => boolean,
): Promise<DistillEngineBResult> {
  if (isClosed()) return { distilledCount: 0, handoffsStaged: 0, affectedProjectIds: [] }
  const project = db.query("SELECT * FROM project WHERE project_id = ?").get(projectId) as ProjectRecord | null
  if (!project) return { distilledCount: 0, handoffsStaged: 0, affectedProjectIds: [] }
  const ctx = prepareProjectEngineB(db, homeDir, project, inputs)
  if (!ctx) return { distilledCount: 0, handoffsStaged: 0, affectedProjectIds: [] }
  let lastYieldAt = performance.now()
  const maybeYield = async (): Promise<void> => {
    if (performance.now() - lastYieldAt >= 10) {
      await yieldFn()
      lastYieldAt = performance.now()
    }
  }
  for (let idx = 0; idx < ctx.runs.length; ) {
    if (isClosed()) return { distilledCount: 0, handoffsStaged: 0, affectedProjectIds: [] }
    idx = stepAssignWorkstreamsSlice(ctx, idx, 25)
    await maybeYield()
  }
  await runChunkedWrites([...ctx.dirtyWorkstreams.values()], 300, (c) => upsertWorkstreamsBatch(db, c), runSerialWrite, maybeYield, isClosed)
  await runChunkedWrites(ctx.pendingRunAssignments, 1500, (c) => runImmediate(db, () => {
    const upd = db.prepare("UPDATE execution_run SET workstream_id = ?, assignment_state = ?, candidate_workstream_ids_json = ?, canonical_namespace = ? WHERE run_id = ?")
    try { for (const args of c) upd.run(...args) } finally { upd.finalize() }
  }), runSerialWrite, maybeYield, isClosed)
  if (isClosed()) return { distilledCount: 0, handoffsStaged: 0, affectedProjectIds: [] }

  const acc = initSynthesisAccumulator(ctx)
  const groupEntries = [...acc.runsByGroup.entries()]
  for (let i = 0; i < groupEntries.length; i += 150) {
    if (isClosed()) return { distilledCount: 0, handoffsStaged: 0, affectedProjectIds: [] }
    stepSynthesizeGroups(ctx, acc, groupEntries.slice(i, i + 150))
    await maybeYield()
  }
  const syn = finalizeSynthesis(ctx, acc)
  await runChunkedWrites(syn.dirtyLoops, 350, (c) => upsertWorkflowLoopsBatch(db, c), runSerialWrite, maybeYield, isClosed)
  await runChunkedWrites(syn.runsNeedingLoopUpdate, 1500, (c) => runImmediate(db, () => {
    const upd = db.prepare("UPDATE execution_run SET workflow_loop_id = ? WHERE run_id = ?")
    try { for (const [lId, rId] of c) upd.run(lId, rId) } finally { upd.finalize() }
  }), runSerialWrite, maybeYield, isClosed)
  await runChunkedWrites(syn.turnRecords, 500, (c) => upsertTurnAnchorsBatch(db, c), runSerialWrite, maybeYield, isClosed)
  await runChunkedWrites(syn.dispatchRecords, 500, (c) => upsertTaskDispatchesBatch(db, c), runSerialWrite, maybeYield, isClosed)
  await runChunkedWrites(syn.allTags, 2500, (c) => upsertClassificationTagsBatch(db, c), runSerialWrite, maybeYield, isClosed)
  await runChunkedWrites(syn.allEdges as EcosystemEdgeRecord[], 1000, (c) => upsertEcosystemEdgesBatch(db, c), runSerialWrite, maybeYield, isClosed)
  if (isClosed()) return { distilledCount: 0, handoffsStaged: 0, affectedProjectIds: [] }

  if (shouldIndexProjectCommits(ctx, syn, inputs) && inputs.indexCommitsOffThread) {
    const refreshedRuns = hydrateRunsForProject(db, project.project_id)
    const wsSlugToIdEntries = [...ctx.workstreamMap.values()].map((ws) => [ws.slug, ws.workstream_id] as const)
    const workflowLoops = syn.persistedLoops.map((l) => ({ workflowLoopId: l.workflow_loop_id, workstreamId: l.workstream_id, primaryRunId: l.primary_run_id, startedAt: l.started_at, endedAt: l.ended_at }))
    const runs = refreshedRuns.map((r) => ({ runId: r.run_id, harness: r.harness, workstreamId: r.workstream_id, workflowLoopId: syn.loopByRunId.get(r.run_id) ?? r.workflow_loop_id, worktreeId: r.worktree_id, createdAt: r.created_at, completedAt: r.completed_at }))
    try {
      const indexed = await runSerialWrite(() => inputs.indexCommitsOffThread!({ repoRoot: project.canonical_root, projectId: project.project_id, workstreamSlugToIdEntries: wsSlugToIdEntries, workflowLoops, runs, maxCommits: inputs.forceCommitCheck ? 40 : 20, syncPatchIdLimit: 0 }))
      if (!isClosed()) {
        await runSerialWrite(() => { if (!isClosed()) runImmediate(db, () => { applyIndexedCommitBatchesInTx(db, project.project_id, syn, indexed.batches); linkUnlinkedReceiptRunsInTx(db, project.project_id, ctx.runWsMap, syn.loopByRunId) }) })
      }
    } catch {
      // intentional: skip commit re-attribution if repo checkout temporarily unavailable
    }
  } else {
    await runSerialWrite(() => { if (!isClosed()) runImmediate(db, () => postSynthesizeCommitAndHandoffInTx(db, homeDir, ctx, syn, inputs, "commits")) })
  }
  await yieldFn()
  await runSerialWrite(() => { if (!isClosed()) runImmediate(db, () => postSynthesizeCommitAndHandoffInTx(db, homeDir, ctx, syn, inputs, "staleness")) })
  await yieldFn()
  let precomputedCleanTree: boolean | undefined
  const dirtyRow = db.query("SELECT COALESCE(SUM(material_dirty_count), 0) AS dirty FROM worktree WHERE project_id = ? AND valid_to IS NULL").get(project.project_id) as { dirty: number } | null
  if (Number(dirtyRow?.dirty ?? 0) > 0 && !inputs.snapshotsByProjectId?.has(project.project_id) && existsSync(project.canonical_root)) {
    try {
      const stProc = Bun.spawn(["git", "status", "--porcelain"], { cwd: project.canonical_root, stdout: "pipe", stderr: "pipe" })
      const [exitCode, stdout] = await Promise.all([stProc.exited, new Response(stProc.stdout).text()])
      precomputedCleanTree = exitCode === 0 && stdout.trim() === ""
    } catch {
      // intentional: leave precomputedCleanTree undefined on git spawn error
    }
  }
  const handoffsStaged = isClosed() ? 0 : await runSerialWrite(() => {
    if (isClosed()) return 0
    let hs = 0
    runImmediate(db, () => { hs = postSynthesizeCommitAndHandoffInTx(db, homeDir, ctx, syn, inputs, "handoffs", precomputedCleanTree) })
    return hs
  })
  if (!isClosed()) {
    const bindings = [...ctx.artifactBindings.values()]
    await runSerialWrite(() => {
      if (!isClosed()) bindLivingArtifactsAndAutoClose(db, project.project_id, bindings)
    })
  }

  const affected = ctx.projectChanged || syn.dirtyLoops.length > 0 || syn.turnRecords.length > 0 || syn.dispatchRecords.length > 0 || handoffsStaged > 0
  return {
    distilledCount: affected ? syn.dirtyLoops.length + syn.turnRecords.length + syn.dispatchRecords.length + (ctx.projectChanged ? 1 : 0) : 0,
    handoffsStaged, affectedProjectIds: affected ? [project.project_id] : [],
  }
}

export function refreshEngineBProjectViews(
  db: Database, homeDir: string, projectId: string, canonicalRoot: string, explicitPortable = false,
): { readonly viewsWritten: readonly string[]; readonly portableExported: boolean } {
  const hub = queryHubSnapshot(db, { projectId })
  if (!hub.project) return { viewsWritten: [], portableExported: false }
  const epochRows = db.query("SELECT * FROM compaction_epoch WHERE project_id = ? ORDER BY ended_at DESC LIMIT 20").all(projectId) as Array<Record<string, unknown>>
  const epochs: CompactionEpochRecord[] = epochRows.map((row) => ({ ...(row as unknown as CompactionEpochRecord), created_at: Number(row.ended_at ?? row.started_at ?? 0) }))
  const cochangeEdges = db.query("SELECT * FROM cochange_edge WHERE project_id = ? ORDER BY co_commits DESC LIMIT 200").all(projectId) as CoChangeEdgeRecord[]
  const commitsRaw = db.query("SELECT commit_sha, workstream_id, workflow_loop_id, summary, paths_json, trailers_json, committed_at FROM commit_batch WHERE project_id = ? ORDER BY committed_at DESC, seq_order DESC LIMIT 40").all(projectId) as RawCommitBatchRow[]
  const receiptsRaw = db.query("SELECT outcome, is_stale, covered_paths_sha256_json FROM verification_receipt WHERE project_id = ? ORDER BY completed_at DESC LIMIT 10").all(projectId) as Array<{ outcome: string; is_stale: number; covered_paths_sha256_json: string }>
  const decisions = hub.notes.filter((n) => n.kind === "decision")
  const blockers = hub.notes.filter((n) => n.kind === "retrospective" && n.category === "blocker" && n.status === "active").map((n) => n.summary)
  const handoffManifestInputs: Record<string, HandoffBundleInput> = {}
  for (const hb of hub.handoffBundles) {
    const ws = hub.workstreams.find((w) => w.workstream_id === hb.workstream_id) ?? null
    handoffManifestInputs[hb.handoff_id] = buildHandoffManifestInput({
      homeDir, project: hub.project, workstream: ws,
      turns: hub.turnAnchors.filter((t) => t.run_id === hb.source_run_id || (hb.source_loop_id && t.workflow_loop_id === hb.source_loop_id)),
      dispatches: hub.taskDispatches.filter((d) => d.parent_run_id === hb.source_run_id || (hb.source_loop_id && d.workflow_loop_id === hb.source_loop_id)),
      commits: commitsRaw.filter((c) => !ws || c.workstream_id === ws.workstream_id || (hb.source_loop_id && c.workflow_loop_id === hb.source_loop_id)),
      receipts: receiptsRaw, patterns: hub.patterns, blockers, attachments: safeParseJsonArray<HandoffAttachmentRef>(hb.attachments_json),
      headSha: hb.git_head_sha, stageFrom: hb.stage_from, stageTo: hb.stage_to, triggerSignal: hb.trigger_signal,
    })
  }
  const views = writeMarkdownViews(homeDir, {
    project: hub.project, worktrees: hub.worktrees, workstreams: hub.workstreams, workUnits: hub.workUnits,
    workflowLoops: hub.workflowLoops, turnAnchors: hub.turnAnchors, taskDispatches: hub.taskDispatches,
    handoffBundles: hub.handoffBundles, handoffManifestInputs, runs: hub.runs, foreignRunLinks: hub.foreignRunLinks,
    epochs, patterns: hub.patterns, decisions, receipts: hub.receipts, modules: hub.modules,
    livingArtifacts: hub.livingArtifacts, cochangeEdges, deltas: hub.deltas,
  })
  let portableExported = false
  if (isPortableEnabledForRepo(canonicalRoot, explicitPortable)) {
    exportPortableLayer({ repoRoot: canonicalRoot, project: hub.project, modules: hub.modules, decisions, patterns: hub.patterns, ensureGitattributes: true })
    portableExported = true
  }
  return { viewsWritten: views.filesWritten, portableExported }
}
