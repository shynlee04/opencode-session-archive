import type { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import path from "node:path"
import {
  ValidationError,
  assignWorkstreamNamespace,
  evaluateStageBoundaryAutoSplit,
  mintEcosystemEdgeId,
  mintHandoffBundleId,
  mintWorkstreamId,
  normalizeRepoPath,
  scrubPortableText,
  type ClassificationTagRecord,
  type CoChangeEdgeRecord,
  type CompactionEpochRecord,
  type DevelopmentStage,
  type ExecutionRunRecord,
  type HandoffAttachmentRef,
  type HandoffBundleInput,
  type HandoffDeliverableItem,
  type ProjectRecord,
  type TaskDispatchRecord,
  type TurnAnchorRecord,
  type WorkUnitKind,
  type WorkUnitStatus,
  type WorkstreamCandidate,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import { classifyCommitClosure, exportPortableLayer, indexCommitHistory } from "../../git-intel/index.ts"
import {
  synthesizeWorkflowLoops,
  toTaskDispatchRecord,
  toTurnAnchorRecord,
  type DistilledTurnAnchor,
  type ObservedAttachmentRef,
  type ObservedCommandEvent,
  type ObservedTaskDispatch,
  type SynthesizedEcosystemEdge,
} from "../../observers/index.ts"
import {
  propagateEcosystemStaleness,
  resolveProjectViewDirName,
  runImmediate,
  storeContentAddressedAttachment,
  updateHandoffBundleDelivery,
  upsertClassificationTagsBatch,
  upsertEcosystemEdgesBatch,
  upsertHandoffBundle,
  upsertTaskDispatchesBatch,
  upsertTurnAnchorsBatch,
  upsertWorkflowLoopsBatch,
  upsertWorkstream,
  writeHandoffManifestView,
  writeMarkdownViews,
  type EcosystemEdgeRecord,
  type HandoffBundleRecord,
  type WorkflowLoopRecord,
  type WorkstreamRecord,
} from "../../store/index.ts"
import { queryHubSnapshot } from "../../store/readonly.ts"

const EXPLICIT_PATH_RE =
  /(?:[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+|[A-Za-z0-9_.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|sql|json|md|toml|yaml|yml))/g
const TICKET_REF_RE = /\b(?:[A-Z]{2,10}-\d+|#\d+|REQ-[A-Z0-9-]+|E\d+-\d+)\b/g

interface HydratedEngineBRun extends ExecutionRunRecord {
  readonly workstream_id: string | null
  readonly workflow_loop_id: string | null
  readonly assignment_state: string | null
  readonly created_at: number
  readonly completed_at: number | null
  readonly duration_ms: number
  readonly last_event_at: number
  readonly end_head_sha: string | null
}

interface RawCommitBatchRow {
  readonly commit_sha: string
  readonly workstream_id: string | null
  readonly workflow_loop_id: string | null
  readonly summary: string
  readonly paths_json: string
  readonly trailers_json: string
  readonly committed_at: number
}

export interface ObservedEngineBInputs {
  readonly turnAnchors: readonly DistilledTurnAnchor[]
  readonly taskDispatches: readonly ObservedTaskDispatch[]
  readonly commandEvents: readonly ObservedCommandEvent[]
  readonly userUploadsBySessionId?: ReadonlyMap<string, readonly ObservedAttachmentRef[]>
  readonly snapshotsByProjectId?: ReadonlyMap<string, { readonly projectId: string; readonly canonicalRoot: string }>
}

export interface DistillEngineBResult {
  readonly distilledCount: number
  readonly handoffsStaged: number
  readonly affectedProjectIds: readonly string[]
}

export interface ReassignWorkstreamResult {
  readonly ok: true
  readonly project_id: string
  readonly run_id: string
  readonly workstream_id: string
  readonly canonical_namespace: string
  readonly assignment_state: "confirmed"
  readonly updated_loops: number
  readonly updated_commits: number
  readonly updated_receipts: number
}

export interface StageHandoffParams {
  readonly projectId: string
  readonly workstreamId?: string | null
  readonly sourceRunId?: string | null
  readonly targetRunId?: string | null
  readonly sourceLoopId?: string | null
  readonly triggerSignal?: string | null
  readonly stageFrom?: string | null
  readonly stageTo?: string | null
  readonly gitHeadSha?: string | null
  readonly dirtyTreeDigest?: string | null
  readonly attachments?: readonly ObservedAttachmentRef[]
  readonly draftText?: string | null
}

export interface StageHandoffResult {
  readonly handoffBundle: HandoffBundleRecord
  readonly manifestPath: string
  readonly relPath: string
  readonly tokens: number
  readonly attachments: readonly HandoffAttachmentRef[]
}

const VALID_STAGES = new Set<DevelopmentStage>([
  "intake", "research", "design", "spec", "implement", "review", "remediate", "verify", "commit", "uat", "closed",
])

function slugifySegment(raw: string, fallback: string): string {
  const cleaned = raw
    .trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/-{2,}/g, "-").replace(/^-+|-+$/g, "")
    .slice(0, 40).replace(/-+$/g, "")
  return cleaned || fallback
}

function extractRun8(runId: string | null | undefined): string {
  const clean = (runId ?? "run").trim().toLowerCase()
  const match = /^run_[a-z0-9-]+_([0-9a-f]{8,})$/.exec(clean)
  return match ? match[1]!.slice(0, 8) : sha256Hex(runId ?? "run").slice(0, 8)
}

function deliverableCardRelPath(
  td: Pick<TaskDispatchRecord, "dispatch_id" | "parent_run_id" | "child_run_id" | "task_title" | "role">,
): string {
  const stem = `${extractRun8(td.child_run_id ?? td.parent_run_id)}_${slugifySegment(td.task_title || td.role, slugifySegment(td.dispatch_id, "task"))}`
  return path.join("deliverables", `${stem}.md`)
}

function safeParseJsonArray<T>(raw: string | null | undefined): T[] {
  if (!raw) return []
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
  if (stage === "research" || stage === "intake") return "branch_goal"
  return "milestone"
}

function toValidStage(stage: string | null | undefined): DevelopmentStage {
  const clean = stage?.trim().toLowerCase() as DevelopmentStage
  return VALID_STAGES.has(clean) ? clean : "implement"
}

function hydrateRunsForProject(db: Database, projectId: string): HydratedEngineBRun[] {
  const rows = db
    .query("SELECT * FROM execution_run WHERE project_id = ? ORDER BY created_at ASC, run_id ASC")
    .all(projectId) as Array<Record<string, unknown>>
  return rows.map((row) => ({
    ...(row as unknown as ExecutionRunRecord),
    work_unit_id: (row.workstream_id as string | null | undefined) ?? null,
    workstream_id: (row.workstream_id as string | null | undefined) ?? null,
    workflow_loop_id: (row.workflow_loop_id as string | null | undefined) ?? null,
    assignment_state: (row.assignment_state as string | null | undefined) ?? null,
    last_head_sha: (row.end_head_sha as string | null | undefined) ?? null,
    end_head_sha: (row.end_head_sha as string | null | undefined) ?? null,
    start_head_sha: (row.start_head_sha as string | null | undefined) ?? null,
    started_at: Number(row.active_started_at ?? row.created_at ?? 0),
    created_at: Number(row.created_at ?? row.active_started_at ?? 0),
    completed_at: typeof row.completed_at === "number" ? row.completed_at : null,
    duration_ms: Number(row.duration_ms ?? 0),
    last_event_at: Number(row.last_event_at ?? row.created_at ?? 0),
    last_active_at: Number(row.last_event_at ?? row.created_at ?? 0),
  }))
}

function buildWorkstreamCandidates(
  db: Database,
  projectId: string,
  workstreams: readonly WorkstreamRecord[],
): WorkstreamCandidate[] {
  const turnRows = db
    .query("SELECT turn_id, run_id, intent_summary FROM turn_anchor WHERE project_id = ?")
    .all(projectId) as Array<{ turn_id: string; run_id: string; intent_summary: string }>
  const runRows = db
    .query("SELECT run_id, workstream_id, title FROM execution_run WHERE project_id = ? AND workstream_id IS NOT NULL")
    .all(projectId) as Array<{ run_id: string; workstream_id: string; title: string }>
  const dispatchRows = db
    .query("SELECT parent_run_id, task_title, scope_paths_json FROM task_dispatch WHERE project_id = ?")
    .all(projectId) as Array<{ parent_run_id: string; task_title: string; scope_paths_json: string }>

  const runWsMap = new Map(runRows.map((r) => [r.run_id, r.workstream_id]))
  const keywordsByWs = new Map<string, Set<string>>()
  const pathsByWs = new Map<string, Set<string>>()
  const addKeywords = (wsId: string, text: string) => {
    let set = keywordsByWs.get(wsId)
    if (!set) { set = new Set<string>(); keywordsByWs.set(wsId, set) }
    for (const tok of text.toLowerCase().split(/[^a-z0-9_.-]+/)) {
      if (tok.length >= 2) set.add(tok)
    }
  }
  const addPath = (wsId: string, p: string) => {
    const norm = normalizeRepoPath(p)
    if (!norm) return
    let set = pathsByWs.get(wsId)
    if (!set) { set = new Set<string>(); pathsByWs.set(wsId, set) }
    set.add(norm)
  }

  for (const r of runRows) addKeywords(r.workstream_id, r.title)
  for (const t of turnRows) {
    const wsId = runWsMap.get(t.run_id)
    if (!wsId) continue
    addKeywords(wsId, t.intent_summary)
    for (const p of extractCitedPaths(t.intent_summary)) addPath(wsId, p)
  }
  for (const d of dispatchRows) {
    const wsId = runWsMap.get(d.parent_run_id)
    if (!wsId) continue
    addKeywords(wsId, d.task_title)
    for (const p of safeParseJsonArray<string>(d.scope_paths_json)) addPath(wsId, p)
  }

  return workstreams
    .filter((ws) => ws.status !== "superseded" && ws.status !== "done")
    .map((ws) => ({
      workstreamId: ws.workstream_id,
      slug: ws.slug,
      title: ws.title,
      stage: toValidStage(ws.current_stage),
      lastActiveAt: ws.last_active_at,
      branch: ws.branch,
      ticketRefs: ws.external_ref ? [ws.external_ref] : [],
      keywords: [...(keywordsByWs.get(ws.workstream_id) ?? [])],
      citedPaths: [...safeParseJsonArray<string>(ws.target_modules_json), ...(pathsByWs.get(ws.workstream_id) ?? [])],
    }))
}

function rescueAttachments(
  homeDir: string,
  project: ProjectRecord,
  refs: readonly ObservedAttachmentRef[],
): { rescued: HandoffAttachmentRef[]; mergedRefs: ObservedAttachmentRef[] } {
  const seenKey = new Set<string>()
  const mergedRefs: ObservedAttachmentRef[] = []
  const rescued: HandoffAttachmentRef[] = []
  const seenSha = new Set<string>()

  for (const att of refs) {
    const dedup = `${att.name}|${att.path ?? ""}`
    if (seenKey.has(dedup)) continue
    seenKey.add(dedup)
    if (att.path && existsSync(att.path)) {
      try {
        const stored = storeContentAddressedAttachment(homeDir, project, {
          originalName: att.name,
          mimeType: att.mime ?? undefined,
          sourcePath: att.path,
        })
        if (!seenSha.has(stored.sha256)) {
          seenSha.add(stored.sha256)
          rescued.push({
            sha256: stored.sha256,
            originalName: stored.originalName,
            durablePath: stored.durablePath,
            mimeType: stored.mimeType,
            bytes: stored.bytes,
          })
        }
        mergedRefs.push({ name: att.name, mime: att.mime ?? stored.mimeType ?? null, path: stored.durablePath })
        continue
      } catch {
        // intentional: skip oversized or unreadable attachment paths while preserving original ref
      }
    }
    mergedRefs.push(att)
  }
  return { rescued, mergedRefs }
}

function hydrateStoredTurnsAsDistilled(db: Database, projectId: string): DistilledTurnAnchor[] {
  const rows = db.query("SELECT * FROM turn_anchor WHERE project_id = ? ORDER BY started_at ASC, turn_seq ASC").all(projectId) as TurnAnchorRecord[]
  return rows.map((r) => ({
    turnId: r.turn_id, projectId: r.project_id, sessionId: r.run_id, runId: r.run_id, messageId: r.turn_id,
    turnSeq: r.turn_seq, displayText: r.intent_summary, attachments: safeParseJsonArray<ObservedAttachmentRef>(r.attachment_refs_json),
    comments: [], agentNames: [], skillNames: [], assistantOutcomeSummary: r.assistant_outcome_summary,
    startedAt: r.started_at, endedAt: r.ended_at, durationMs: r.duration_ms, intentSummary: r.intent_summary,
    intentClass: r.intent_class, pivotKind: r.pivot_kind, rejectedClaims: safeParseJsonArray<string>(r.rejected_claims_json), classificationTags: [],
  }))
}

function hydrateStoredDispatchesAsObserved(db: Database, projectId: string): ObservedTaskDispatch[] {
  const rows = db.query("SELECT * FROM task_dispatch WHERE project_id = ? ORDER BY started_at ASC, turn_seq ASC").all(projectId) as TaskDispatchRecord[]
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

function buildHandoffManifestInput(opts: {
  readonly homeDir: string
  readonly project: ProjectRecord
  readonly workstream: WorkstreamRecord | null
  readonly turns: readonly TurnAnchorRecord[]
  readonly dispatches: readonly TaskDispatchRecord[]
  readonly commits: readonly RawCommitBatchRow[]
  readonly receipts: readonly { readonly outcome: string; readonly is_stale: number; readonly covered_paths_sha256_json: string }[]
  readonly patterns: readonly { readonly fix_rule: string }[]
  readonly blockers: readonly string[]
  readonly attachments: readonly HandoffAttachmentRef[]
  readonly headSha: string | null
  readonly stageFrom: string
  readonly stageTo: string
  readonly triggerSignal: string
  readonly draftText?: string | null
}): HandoffBundleInput {
  const verifiedFiles = new Set<string>()
  for (const r of opts.receipts) {
    if (r.outcome === "pass" && r.is_stale === 0) {
      try {
        const map = JSON.parse(r.covered_paths_sha256_json) as Record<string, string>
        for (const rel of Object.keys(map)) verifiedFiles.add(rel)
      } catch {
        // intentional: skip malformed covered map JSON
      }
    }
  }
  const unverifiedFiles = new Set<string>()
  for (const c of opts.commits) {
    for (const p of safeParseJsonArray<string>(c.paths_json)) {
      if (!verifiedFiles.has(p)) unverifiedFiles.add(p)
    }
  }
  const ws = opts.workstream
  return {
    repoName: opts.project.name,
    branch: ws?.branch ?? opts.project.default_branch,
    headSha: opts.headSha,
    workstreamNamespace: ws ? `${slugifySegment(opts.project.name, "project")}/${slugifySegment(ws.slug, "ws")}/${opts.stageTo}#01` : null,
    stageFrom: opts.stageFrom,
    stageTo: opts.stageTo,
    triggerSignal: opts.triggerSignal,
    intentPivots: opts.turns
      .filter((t) => t.pivot_kind === "pivot" || t.pivot_kind === "reject" || t.pivot_kind === "steer")
      .slice(-4)
      .map((t) => `[${t.pivot_kind}] ${t.intent_summary}`),
    rejectedClaims: opts.turns.flatMap((t) => safeParseJsonArray<string>(t.rejected_claims_json)).slice(0, 6),
    deliverables: opts.dispatches.slice(-8).map((d): HandoffDeliverableItem => ({
      dispatchId: d.dispatch_id,
      role: d.role,
      modelRef: d.model_ref,
      taskTitle: d.task_title,
      promptAnchor: d.task_prompt_anchor,
      cardPath: d.deliverable_card_path ?? deliverableCardRelPath(d),
      verdict: d.verified_outcome,
    })),
    recentCommits: opts.commits.slice(0, 5).map((c) => `${c.commit_sha.slice(0, 8)} ${c.summary}`),
    verifiedFiles: [...verifiedFiles].slice(0, 10),
    unverifiedFiles: [...unverifiedFiles].slice(0, 10),
    blockers: [...opts.blockers],
    pitfalls: opts.patterns.slice(0, 5).map((p) => p.fix_rule),
    attachments: opts.attachments,
    ...(opts.draftText ? { draftText: opts.draftText } : {}),
    maxEvidenceTokenBudget: 800,
    transplantedForeignSessionId: false,
    freshNativeTrajectory: true,
  }
}

export function stageHandoffBundleInTx(db: Database, homeDir: string, params: StageHandoffParams): StageHandoffResult {
  const project = db.query("SELECT * FROM project WHERE project_id = ?").get(params.projectId) as ProjectRecord | null
  if (!project) throw new ValidationError(`Unknown project_id "${params.projectId}"`, "project_id")

  const now = Date.now()
  const runs = hydrateRunsForProject(db, project.project_id)
  const workstreams = db.query("SELECT * FROM workstream WHERE project_id = ? ORDER BY last_active_at DESC").all(project.project_id) as WorkstreamRecord[]
  const loops = db.query("SELECT * FROM workflow_loop WHERE project_id = ? ORDER BY started_at DESC").all(project.project_id) as WorkflowLoopRecord[]
  const turns = db.query("SELECT * FROM turn_anchor WHERE project_id = ? ORDER BY started_at ASC, turn_seq ASC").all(project.project_id) as TurnAnchorRecord[]
  const dispatches = db.query("SELECT * FROM task_dispatch WHERE project_id = ? ORDER BY started_at ASC, turn_seq ASC").all(project.project_id) as TaskDispatchRecord[]
  const commits = db.query("SELECT commit_sha, workstream_id, workflow_loop_id, summary, paths_json, trailers_json, committed_at FROM commit_batch WHERE project_id = ? ORDER BY committed_at DESC LIMIT 20").all(project.project_id) as RawCommitBatchRow[]
  const patterns = db.query("SELECT fix_rule FROM learned_pattern WHERE project_id = ? ORDER BY last_seen_at DESC LIMIT 5").all(project.project_id) as Array<{ fix_rule: string }>
  const blockers = (db.query("SELECT summary FROM retrospective_note WHERE project_id = ? AND status = 'active' AND category = 'blocker' ORDER BY updated_at DESC LIMIT 5").all(project.project_id) as Array<{ summary: string }>).map((b) => b.summary)
  const receipts = db.query("SELECT outcome, is_stale, covered_paths_sha256_json FROM verification_receipt WHERE project_id = ? ORDER BY completed_at DESC LIMIT 10").all(project.project_id) as Array<{ outcome: string; is_stale: number; covered_paths_sha256_json: string }>

  const ws = (params.workstreamId ? workstreams.find((w) => w.workstream_id === params.workstreamId) : null) ?? workstreams[0] ?? null
  const wsRunIds = new Set(runs.filter((r) => (ws ? r.workstream_id === ws.workstream_id : true)).map((r) => r.run_id))
  const sourceRun = (params.sourceRunId ? runs.find((r) => r.run_id === params.sourceRunId) : null) ?? runs.filter((r) => wsRunIds.has(r.run_id)).at(-1) ?? null
  const sourceLoop = (params.sourceLoopId ? loops.find((l) => l.workflow_loop_id === params.sourceLoopId) : null) ?? loops.find((l) => (ws ? l.workstream_id === ws.workstream_id : true)) ?? null

  const wsTurns = turns.filter((t) => wsRunIds.size === 0 || wsRunIds.has(t.run_id))
  const wsDispatches = dispatches.filter((d) => wsRunIds.size === 0 || wsRunIds.has(d.parent_run_id))
  const wsCommits = commits.filter((c) => !ws || c.workstream_id === ws.workstream_id || (sourceLoop && c.workflow_loop_id === sourceLoop.workflow_loop_id))

  const rawAttRefs: ObservedAttachmentRef[] = [...(params.attachments ?? [])]
  for (const t of wsTurns) rawAttRefs.push(...safeParseJsonArray<ObservedAttachmentRef>(t.attachment_refs_json))
  const projectDir = path.join(homeDir, "projects", resolveProjectViewDirName(project))
  const resolvedAtts = rawAttRefs.map((att) => {
    if (!att.path || path.isAbsolute(att.path)) return att
    const abs = path.resolve(projectDir, att.path)
    return existsSync(abs) ? { ...att, path: abs } : att
  })
  const { rescued: attachments } = rescueAttachments(homeDir, project, resolvedAtts)

  const headSha = params.gitHeadSha ?? wsCommits[0]?.commit_sha ?? project.last_head_sha ?? null
  const stageFrom = (params.stageFrom ?? sourceLoop?.stage ?? ws?.current_stage ?? "implement").trim()
  const stageTo = (params.stageTo ?? (stageFrom === "research" ? "implement" : stageFrom === "implement" ? "verify" : "commit")).trim()
  const triggerSignal = params.triggerSignal?.trim() || "COMMIT_STAGE_CLOSED"
  const handoffId = mintHandoffBundleId(sha256Hex(`${project.project_id}:${ws?.workstream_id ?? "none"}:${headSha ?? "unborn"}:${triggerSignal}:${stageTo}`).slice(0, 12))
  const relPath = path.join("handoffs", handoffId, "MANIFEST.md")

  const manifestInput = buildHandoffManifestInput({
    homeDir, project, workstream: ws, turns: wsTurns, dispatches: wsDispatches, commits: wsCommits, receipts, patterns, blockers, attachments, headSha, stageFrom, stageTo, triggerSignal, draftText: params.draftText,
  })
  const bundleRecord: HandoffBundleRecord = {
    handoff_id: handoffId, project_id: project.project_id, workstream_id: ws?.workstream_id ?? null,
    source_run_id: sourceRun?.run_id ?? null, target_run_id: params.targetRunId ?? null,
    source_loop_id: sourceLoop?.workflow_loop_id ?? null, target_loop_id: null,
    trigger_signal: triggerSignal, stage_from: stageFrom, stage_to: stageTo,
    delivery_status: params.targetRunId ? "bound" : "prepared", manifest_path: relPath,
    attachments_json: JSON.stringify(attachments), git_head_sha: headSha,
    dirty_tree_digest: params.dirtyTreeDigest ?? "", created_at: now,
    bound_at: params.targetRunId ? now : null, duration_ms: 0,
  }

  let written = { manifestPath: "", relPath, tokens: 0 }
  runImmediate(db, () => {
    upsertHandoffBundle(db, bundleRecord)
    if (sourceLoop) {
      upsertEcosystemEdgesBatch(db, [{
        edge_id: mintEcosystemEdgeId(sha256Hex(`${sourceLoop.workflow_loop_id}:${handoffId}:continues_from`).slice(0, 12)),
        src_id: handoffId, dst_id: sourceLoop.workflow_loop_id, src_kind: "handoff_bundle", dst_kind: "workflow_loop",
        edge_kind: "continues_from", src_project_id: project.project_id, dst_project_id: project.project_id,
        is_tunnel: 0, weight: 1, confidence: 1, evidence_ref: relPath, superseded_by_id: null,
        created_at: now, updated_at: now, valid_from: now, valid_to: null, duration_ms: 0,
      }])
    }
    const res = writeHandoffManifestView(homeDir, project, handoffId, manifestInput, { maxTokensPerView: 800 })
    written = { manifestPath: res.manifestPath, relPath: res.relPath, tokens: res.tokens }
  })

  return { handoffBundle: bundleRecord, manifestPath: written.manifestPath, relPath: written.relPath, tokens: written.tokens, attachments }
}

export function reassignWorkstreamInTx(
  db: Database,
  _homeDir: string,
  input: { readonly projectId: string; readonly runId: string; readonly workstreamId: string },
): ReassignWorkstreamResult {
  const project = db.query("SELECT * FROM project WHERE project_id = ?").get(input.projectId) as ProjectRecord | null
  if (!project) throw new ValidationError(`Unknown project_id "${input.projectId}"`, "project_id")
  const run = db.query("SELECT * FROM execution_run WHERE run_id = ? AND project_id = ?").get(input.runId, input.projectId) as HydratedEngineBRun | null
  if (!run) throw new ValidationError(`Unknown run_id "${input.runId}" for project ${input.projectId}`, "run_id")
  const ws = db.query("SELECT * FROM workstream WHERE workstream_id = ? AND project_id = ?").get(input.workstreamId, input.projectId) as WorkstreamRecord | null
  if (!ws) throw new ValidationError(`Unknown workstream_id "${input.workstreamId}" for project ${input.projectId}`, "workstream_id")

  const now = Date.now()
  const canonicalNs = `${slugifySegment(project.name, "project")}/${slugifySegment(ws.slug, "workstream")}/${ws.current_stage}#01`
  let updatedLoops = 0
  let updatedCommits = 0
  let updatedReceipts = 0

  runImmediate(db, () => {
    db.query("UPDATE execution_run SET workstream_id = ?, assignment_state = 'confirmed', candidate_workstream_ids_json = ?, canonical_namespace = ? WHERE run_id = ?")
      .run(ws.workstream_id, JSON.stringify([ws.workstream_id]), canonicalNs, run.run_id)
    db.query("UPDATE execution_run SET workstream_id = ?, assignment_state = 'confirmed', candidate_workstream_ids_json = ? WHERE root_run_id = ? AND project_id = ?")
      .run(ws.workstream_id, JSON.stringify([ws.workstream_id]), run.root_run_id || run.run_id, input.projectId)
    updatedLoops = Number(db.query("UPDATE workflow_loop SET workstream_id = ?, updated_at = ? WHERE primary_run_id = ? AND project_id = ?").run(ws.workstream_id, now, run.run_id, input.projectId).changes ?? 0)
    updatedCommits = Number(db.query("UPDATE commit_batch SET workstream_id = ? WHERE attributed_run_id = ? AND project_id = ?").run(ws.workstream_id, run.run_id, input.projectId).changes ?? 0)
    updatedReceipts = Number(db.query("UPDATE verification_receipt SET workstream_id = ? WHERE run_id = ? AND project_id = ?").run(ws.workstream_id, run.run_id, input.projectId).changes ?? 0)
    db.query("UPDATE workstream SET last_active_at = ?, updated_at = ? WHERE workstream_id = ?").run(now, now, ws.workstream_id)
    propagateEcosystemStaleness(db, { projectId: input.projectId, currentHeadSha: project.last_head_sha, respectRejectPivots: true, persist: true })
  })

  return { ok: true, project_id: input.projectId, run_id: run.run_id, workstream_id: ws.workstream_id, canonical_namespace: canonicalNs, assignment_state: "confirmed", updated_loops: updatedLoops, updated_commits: updatedCommits, updated_receipts: updatedReceipts }
}

export function distillEngineBInTx(db: Database, homeDir: string, inputs: ObservedEngineBInputs): DistillEngineBResult {
  const projects = db.query("SELECT * FROM project").all() as ProjectRecord[]
  if (projects.length === 0) return { distilledCount: 0, handoffsStaged: 0, affectedProjectIds: [] }

  let distilledCount = 0
  let handoffsStaged = 0
  const affectedProjectIds: string[] = []

  runImmediate(db, () => {
    for (const project of projects) {
      const runs = hydrateRunsForProject(db, project.project_id)
      const runById = new Map(runs.map((r) => [r.run_id, r]))
      if (runs.length === 0) continue

      const existingWorkstreams = db.query("SELECT * FROM workstream WHERE project_id = ? ORDER BY last_active_at DESC").all(project.project_id) as WorkstreamRecord[]
      const existingLoops = db.query("SELECT * FROM workflow_loop WHERE project_id = ?").all(project.project_id) as WorkflowLoopRecord[]
      const existingLoopById = new Map(existingLoops.map((l) => [l.workflow_loop_id, l]))

      const incomingTurns = inputs.turnAnchors.filter((t) => t.projectId === project.project_id || runById.has(t.runId))
      const incomingDispatches = inputs.taskDispatches.filter((d) => d.projectId === project.project_id || runById.has(d.parentRunId))
      const incomingCommands = inputs.commandEvents.filter((c) => (c.runId && runById.has(c.runId)) || c.worktreePath?.startsWith(project.canonical_root))

      const mergedTurnsById = new Map(hydrateStoredTurnsAsDistilled(db, project.project_id).map((t) => [t.turnId, t]))
      for (const t of incomingTurns) {
        const extraUploads = inputs.userUploadsBySessionId?.get(t.sessionId) ?? inputs.userUploadsBySessionId?.get(t.runId) ?? []
        const rescued = rescueAttachments(homeDir, project, [...t.attachments, ...extraUploads])
        mergedTurnsById.set(t.turnId, { ...t, projectId: project.project_id, attachments: rescued.mergedRefs })
      }
      const mergedDispatchesById = new Map(hydrateStoredDispatchesAsObserved(db, project.project_id).map((d) => [d.dispatchId, d]))
      for (const d of incomingDispatches) mergedDispatchesById.set(d.dispatchId, { ...d, projectId: project.project_id })

      const allTurns = [...mergedTurnsById.values()].sort((a, b) => a.startedAt - b.startedAt || a.turnSeq - b.turnSeq)
      const allDispatches = [...mergedDispatchesById.values()].sort((a, b) => a.startedAt - b.startedAt || a.turnSeq - b.turnSeq)
      const commitRows = db.query("SELECT commit_sha, workstream_id, workflow_loop_id, summary, paths_json, trailers_json, committed_at FROM commit_batch WHERE project_id = ? ORDER BY committed_at DESC, seq_order DESC LIMIT 100").all(project.project_id) as RawCommitBatchRow[]

      const workstreamMap = new Map(existingWorkstreams.map((w) => [w.workstream_id, w]))
      const candidates = buildWorkstreamCandidates(db, project.project_id, existingWorkstreams)
      const runWsMap = new Map<string, string>()
      for (const r of runs) {
        if (r.workstream_id && workstreamMap.has(r.workstream_id)) runWsMap.set(r.run_id, r.workstream_id)
      }

      let projectChanged = false
      const updRunAssign = db.prepare("UPDATE execution_run SET workstream_id = ?, assignment_state = ?, candidate_workstream_ids_json = ?, canonical_namespace = ? WHERE run_id = ?")
      try {
        for (const run of runs) {
          if (run.workstream_id && workstreamMap.has(run.workstream_id)) { runWsMap.set(run.run_id, run.workstream_id); continue }
          if (run.parent_run_id && runWsMap.has(run.parent_run_id)) {
            const pWsId = runWsMap.get(run.parent_run_id)!
            const ws = workstreamMap.get(pWsId)!
            updRunAssign.run(pWsId, "confirmed", JSON.stringify([pWsId]), `${slugifySegment(project.name, "project")}/${slugifySegment(ws.slug, "ws")}/${ws.current_stage}#01`, run.run_id)
            runWsMap.set(run.run_id, pWsId)
            projectChanged = true
            continue
          }

          const runTurns = allTurns.filter((t) => t.runId === run.run_id)
          const runDispatches = allDispatches.filter((d) => d.parentRunId === run.run_id)
          const promptText = runTurns[0]?.displayText || runTurns[0]?.intentSummary || run.title || "Continue workstream"
          const combinedText = [promptText, ...runTurns.map((t) => t.intentSummary), ...runDispatches.map((d) => d.taskTitle)].join("\n")
          const stage = inferStageFromText(combinedText, commitRows.length > 0)
          const assignment = assignWorkstreamNamespace({
            projectSlug: project.name,
            promptText,
            stage,
            nowMs: run.last_event_at || Date.now(),
            activeWorkstreams: candidates,
            branch: null,
            defaultBranch: project.default_branch,
            ticketRefs: extractTicketRefs(combinedText),
            citedPaths: [...extractCitedPaths(combinedText), ...runDispatches.flatMap((d) => d.scopePaths)],
          })

          let targetWsId = assignment.workstreamId
          if (assignment.isNewWorkstream || !targetWsId || !workstreamMap.has(targetWsId)) {
            if (assignment.assignmentState === "ambiguous" && assignment.candidateWorkstreamIds.length >= 2) {
              updRunAssign.run(null, "ambiguous", JSON.stringify(assignment.candidateWorkstreamIds), assignment.canonicalNamespace, run.run_id)
              projectChanged = true
              continue
            }
            const mintedId = mintWorkstreamId(assignment.workstreamSlug, sha256Hex(`${project.project_id}:${assignment.workstreamSlug}:${run.run_id}`).slice(0, 8))
            const now = run.last_event_at || Date.now()
            const targetModules = [...new Set([...extractCitedPaths(combinedText), ...runDispatches.flatMap((d) => d.scopePaths)])].slice(0, 8)
            const wsRec: WorkstreamRecord = {
              workstream_id: mintedId, project_id: project.project_id, parent_workstream_id: null,
              slug: assignment.workstreamSlug, kind: inferWorkstreamKind(combinedText, stage),
              title: scrubPortableText(promptText.slice(0, 120), { allowSecretOnly: true }) || assignment.workstreamSlug,
              external_ref: extractTicketRefs(combinedText)[0] ?? null, current_stage: assignment.stage,
              status: "active" as WorkUnitStatus, assignment_state: "confirmed", branch: project.default_branch,
              candidate_workstream_ids_json: JSON.stringify([mintedId]), staleness_verdict: "VALID", conflict_state: "NONE",
              base_commit_sha: run.start_head_sha ?? project.last_head_sha,
              latest_commit_sha: run.end_head_sha ?? project.last_head_sha,
              target_modules_json: JSON.stringify(targetModules),
              started_at: run.created_at || now, ended_at: null, duration_ms: run.duration_ms, last_active_at: now, updated_at: now,
            }
            upsertWorkstream(db, wsRec)
            workstreamMap.set(mintedId, wsRec)
            candidates.push({
              workstreamId: mintedId, slug: wsRec.slug, title: wsRec.title, stage: wsRec.current_stage,
              lastActiveAt: wsRec.last_active_at, branch: wsRec.branch, ticketRefs: wsRec.external_ref ? [wsRec.external_ref] : [],
              keywords: [...new Set(combinedText.toLowerCase().split(/[^a-z0-9_.-]+/).filter((t) => t.length >= 2))],
              citedPaths: targetModules,
            })
            targetWsId = mintedId
          } else {
            const ws = workstreamMap.get(targetWsId)!
            const updatedWs: WorkstreamRecord = { ...ws, last_active_at: Math.max(ws.last_active_at, run.last_event_at || Date.now()), updated_at: Date.now(), latest_commit_sha: run.end_head_sha ?? ws.latest_commit_sha }
            upsertWorkstream(db, updatedWs)
            workstreamMap.set(targetWsId, updatedWs)
          }
          updRunAssign.run(targetWsId, "confirmed", JSON.stringify([targetWsId]), assignment.canonicalNamespace, run.run_id)
          runWsMap.set(run.run_id, targetWsId)
          projectChanged = true
        }
      } finally {
        updRunAssign.finalize()
      }

      const runsByGroup = new Map<string, HydratedEngineBRun[]>()
      for (const r of runs) {
        const key = runWsMap.get(r.run_id) ?? "__unassigned__"
        const arr = runsByGroup.get(key) ?? []
        arr.push(r)
        runsByGroup.set(key, arr)
      }

      const persistedLoops: WorkflowLoopRecord[] = []
      const turnRecords: TurnAnchorRecord[] = []
      const dispatchRecords: TaskDispatchRecord[] = []
      const allTags: ClassificationTagRecord[] = []
      const allEdges: SynthesizedEcosystemEdge[] = []
      const loopByRunId = new Map<string, string>()

      for (const [groupKey, groupRuns] of runsByGroup) {
        const groupWsId = groupKey === "__unassigned__" ? null : groupKey
        const groupRunIds = new Set(groupRuns.map((r) => r.run_id))
        const groupTurns = allTurns.filter((t) => groupRunIds.has(t.runId))
        const groupDispatches = allDispatches.filter((d) => groupRunIds.has(d.parentRunId))
        const synth = synthesizeWorkflowLoops({
          projectId: project.project_id,
          workstreamId: groupWsId,
          rootRunId: groupRuns[0]?.root_run_id ?? groupRuns[0]?.run_id ?? null,
          runs: groupRuns,
          turnAnchors: groupTurns,
          taskDispatches: groupDispatches,
          commandEvents: incomingCommands.filter((c) => c.runId && groupRunIds.has(c.runId)),
          commitShas: commitRows.filter((c) => !groupWsId || c.workstream_id === groupWsId).map((c) => c.commit_sha),
        })
        for (const loop of synth.loops) {
          const prev = existingLoopById.get(loop.workflow_loop_id)
          persistedLoops.push(
            prev && (prev.exit_gate_status === "passed" || prev.exit_gate_status === "failed" || prev.exit_gate_status === "blocked")
              ? { ...loop, exit_gate_status: prev.exit_gate_status, preflight_gate_status: prev.preflight_gate_status, next_recommended_loop_kind: prev.next_recommended_loop_kind ?? loop.next_recommended_loop_kind, next_continuation_target: prev.next_continuation_target ?? loop.next_continuation_target, ended_at: prev.ended_at ?? loop.ended_at }
              : loop,
          )
        }
        for (const [rId, lId] of synth.runToLoopId) loopByRunId.set(rId, lId)
        for (const turn of groupTurns) turnRecords.push(toTurnAnchorRecord(turn, project.project_id, synth.turnToLoopId.get(turn.turnId) ?? synth.runToLoopId.get(turn.runId) ?? null))
        for (const disp of groupDispatches) {
          const rec = toTaskDispatchRecord(disp, project.project_id, synth.dispatchToLoopId.get(disp.dispatchId) ?? synth.runToLoopId.get(disp.parentRunId) ?? null)
          dispatchRecords.push({ ...rec, deliverable_card_path: rec.deliverable_card_path ?? deliverableCardRelPath(rec) })
        }
        allTags.push(...synth.classificationTags)
        allEdges.push(...synth.ecosystemEdges)
      }

      if (persistedLoops.length > 0) {
        upsertWorkflowLoopsBatch(db, persistedLoops)
        const updRunLoop = db.prepare("UPDATE execution_run SET workflow_loop_id = ? WHERE run_id = ?")
        try { for (const [rId, lId] of loopByRunId) updRunLoop.run(lId, rId) } finally { updRunLoop.finalize() }
      }
      if (turnRecords.length > 0) upsertTurnAnchorsBatch(db, turnRecords)
      if (dispatchRecords.length > 0) upsertTaskDispatchesBatch(db, dispatchRecords)
      if (allTags.length > 0) upsertClassificationTagsBatch(db, allTags)
      if (allEdges.length > 0) upsertEcosystemEdgesBatch(db, allEdges as EcosystemEdgeRecord[])

      if ((persistedLoops.length > 0 || workstreamMap.size > 0) && existsSync(project.canonical_root)) {
        const refreshedRuns = hydrateRunsForProject(db, project.project_id)
        const wsSlugMap = new Map([...workstreamMap.values()].map((ws) => [ws.slug, ws.workstream_id]))
        try {
          const indexed = indexCommitHistory({
            repoRoot: project.canonical_root,
            projectId: project.project_id,
            db,
            workstreamSlugToId: wsSlugMap,
            workflowLoops: persistedLoops.map((l) => ({ workflowLoopId: l.workflow_loop_id, workstreamId: l.workstream_id, primaryRunId: l.primary_run_id, startedAt: l.started_at, endedAt: l.ended_at })),
            runs: refreshedRuns.map((r) => ({ runId: r.run_id, harness: r.harness, workstreamId: r.workstream_id, workflowLoopId: loopByRunId.get(r.run_id) ?? r.workflow_loop_id, worktreeId: r.worktree_id, createdAt: r.created_at, completedAt: r.completed_at })),
            maxCommits: 100,
            syncPatchIdLimit: 25,
          })
          const now = Date.now()
          const commitEdges: EcosystemEdgeRecord[] = indexed.batches
            .filter((b) => Boolean(b.workflow_loop_id))
            .map((b) => ({
              edge_id: mintEcosystemEdgeId(sha256Hex(`${b.workflow_loop_id}:${b.commit_sha}:produces_commit`).slice(0, 12)),
              src_id: b.workflow_loop_id!, dst_id: b.commit_sha, src_kind: "workflow_loop", dst_kind: "commit_batch",
              edge_kind: "produces_commit", src_project_id: project.project_id, dst_project_id: project.project_id,
              is_tunnel: 0, weight: 1, confidence: 1, evidence_ref: b.summary, superseded_by_id: null,
              created_at: b.committed_at, updated_at: now, valid_from: b.committed_at, valid_to: null, duration_ms: 0,
            }))
          if (commitEdges.length > 0) upsertEcosystemEdgesBatch(db, commitEdges)
          if (dispatchRecords.length > 0 && indexed.batches.length > 0) {
            upsertTaskDispatchesBatch(db, dispatchRecords.map((d) => {
              if (safeParseJsonArray<string>(d.commit_shas_json).length > 0) return d
              const matched = indexed.batches
                .filter((b) => (d.workflow_loop_id && b.workflow_loop_id === d.workflow_loop_id) || b.attributed_run_id === d.parent_run_id || (d.child_run_id && b.attributed_run_id === d.child_run_id))
                .map((b) => b.commit_sha)
              return matched.length > 0 ? { ...d, commit_shas_json: JSON.stringify([...new Set(matched)]) } : d
            }))
          }
        } catch {
          // intentional: skip commit re-attribution if repo checkout temporarily unavailable
        }
      }

      const updReceipt = db.prepare("UPDATE verification_receipt SET workstream_id = COALESCE(workstream_id, ?), workflow_loop_id = COALESCE(workflow_loop_id, ?) WHERE run_id = ? AND project_id = ?")
      try { for (const [rId, wsId] of runWsMap) updReceipt.run(wsId, loopByRunId.get(rId) ?? null, rId, project.project_id) } finally { updReceipt.finalize() }

      propagateEcosystemStaleness(db, { projectId: project.project_id, currentHeadSha: project.last_head_sha, respectRejectPivots: true, persist: true })

      const latestCommits = db.query("SELECT commit_sha, workstream_id, workflow_loop_id, summary, paths_json, trailers_json, committed_at FROM commit_batch WHERE project_id = ? ORDER BY committed_at DESC, seq_order DESC LIMIT 25").all(project.project_id) as RawCommitBatchRow[]
      const existingBundles = db.query("SELECT * FROM handoff_bundle WHERE project_id = ?").all(project.project_id) as HandoffBundleRecord[]
      const activePassReceipts = db.query("SELECT receipt_id, workstream_id FROM verification_receipt WHERE project_id = ? AND outcome = 'pass' AND is_stale = 0").all(project.project_id) as Array<{ receipt_id: string; workstream_id: string | null }>
      const dirtyRow = db.query("SELECT COALESCE(SUM(material_dirty_count), 0) AS dirty FROM worktree WHERE project_id = ? AND valid_to IS NULL").get(project.project_id) as { dirty: number } | null
      let materialDirtyCount = Number(dirtyRow?.dirty ?? 0)
      if (materialDirtyCount > 0 && existsSync(project.canonical_root)) {
        const stProc = Bun.spawnSync(["git", "status", "--porcelain"], {
          cwd: project.canonical_root,
          stdout: "pipe",
          stderr: "pipe",
        })
        if (stProc.exitCode === 0 && stProc.stdout.toString("utf8").trim() === "") {
          materialDirtyCount = 0
          db.query("UPDATE worktree SET material_dirty_count = 0, updated_at = ? WHERE project_id = ? AND valid_to IS NULL").run(
            Date.now(),
            project.project_id,
          )
        }
      }

      for (const ws of workstreamMap.values()) {
        const wsCommits = latestCommits.filter((c) => c.workstream_id === ws.workstream_id)
        if (wsCommits.length === 0) continue
        const headCommit = wsCommits[0]!
        if (existingBundles.some((b) => b.workstream_id === ws.workstream_id && b.git_head_sha === headCommit.commit_sha)) continue

        let trailers: Record<string, string | string[]> = {}
        try {
          trailers = JSON.parse(headCommit.trailers_json) as Record<string, string | string[]>
        } catch {
          // intentional: ignore invalid trailer JSON on commit batch row
        }
        const trailerBody = Object.entries(trailers).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : String(v)}`).join("\n")
        const closure = classifyCommitClosure({ summary: headCommit.summary, body: trailerBody })
        if (closure.isMidBurstTddRed || !closure.isClosure) continue

        const wsRuns = runs.filter((r) => runWsMap.get(r.run_id) === ws.workstream_id)
        const hasPassingGateReceipt =
          activePassReceipts.some((r) => !r.workstream_id || r.workstream_id === ws.workstream_id) ||
          closure.signals.includes("verified_by")
        const autoEval = evaluateStageBoundaryAutoSplit({
          repoName: project.name, branch: ws.branch ?? project.default_branch, headSha: headCommit.commit_sha,
          workstreamNamespace: `${slugifySegment(project.name, "project")}/${slugifySegment(ws.slug, "ws")}/verify#01`,
          stageFrom: ws.current_stage, stageTo: "commit", goal: ws.title, mode: "afk",
          turnIdle: wsRuns.length === 0 || wsRuns.every((r) => r.status !== "running"),
          atomicCommitCount: wsCommits.length, materialDirtyCount, hasPassingGateReceipt,
          hasClosureSignal: true, hasMidBurstTddRed: false,
          recentCommits: wsCommits.slice(0, 5).map((c) => `${c.commit_sha.slice(0, 8)} ${c.summary}`),
        })
        if (autoEval.activeSignals.includes("COMMIT_STAGE_CLOSED") || autoEval.autoFork) {
          stageHandoffBundleInTx(db, homeDir, {
            projectId: project.project_id, workstreamId: ws.workstream_id,
            sourceRunId: wsRuns.at(-1)?.run_id ?? null, sourceLoopId: headCommit.workflow_loop_id,
            triggerSignal: "COMMIT_STAGE_CLOSED", stageFrom: ws.current_stage, stageTo: "commit", gitHeadSha: headCommit.commit_sha,
          })
          handoffsStaged += 1
        }
      }

      for (const hb of existingBundles) {
        if ((hb.delivery_status !== "prepared" && hb.delivery_status !== "dispatched") || !hb.workstream_id) continue
        const newerRun = runs.find((r) => runWsMap.get(r.run_id) === hb.workstream_id && r.run_id !== hb.source_run_id && r.created_at >= hb.created_at)
        if (newerRun) {
          updateHandoffBundleDelivery(db, hb.handoff_id, {
            delivery_status: "bound",
            target_run_id: newerRun.run_id,
            target_loop_id: loopByRunId.get(newerRun.run_id) ?? null,
            bound_at: Date.now(),
          })
        }
      }

      if (projectChanged || persistedLoops.length > 0 || turnRecords.length > 0 || dispatchRecords.length > 0 || handoffsStaged > 0) {
        distilledCount += persistedLoops.length + turnRecords.length + dispatchRecords.length + (projectChanged ? 1 : 0)
        affectedProjectIds.push(project.project_id)
      }
    }
  })

  return { distilledCount, handoffsStaged, affectedProjectIds }
}

export function refreshEngineBProjectViews(
  db: Database,
  homeDir: string,
  projectId: string,
  canonicalRoot: string,
  explicitPortable = false,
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
      receipts: receiptsRaw, patterns: hub.patterns, blockers,
      attachments: safeParseJsonArray<HandoffAttachmentRef>(hb.attachments_json),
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

  const portableMarker = path.join(canonicalRoot, ".hivemind", "portable.enabled")
  let portableExported = false
  if (explicitPortable || existsSync(portableMarker)) {
    exportPortableLayer({ repoRoot: canonicalRoot, project: hub.project, modules: hub.modules, decisions, patterns: hub.patterns, ensureGitattributes: true })
    portableExported = true
  }
  return { viewsWritten: views.filesWritten, portableExported }
}
