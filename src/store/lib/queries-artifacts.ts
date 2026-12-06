import type { Database } from "bun:sqlite"
import type {
  ArtifactLifecycleStatus,
  ClassificationTagNamespace,
  ClassificationTagRecord,
  ConflictVerdict,
  DevelopmentStage,
  IntentClass,
  LearnedPatternRecord,
  LivingArtifactFamily,
  LivingArtifactRecord,
  ModuleNodeRecord,
  MultiFactorStalenessVerdict,
  OrchestrationPattern,
  ProjectRecord,
  RetrospectiveNoteRecord,
  WorkUnitKind,
  WorkUnitStatus,
  WorkflowLoopKind,
  WorktreeRecord,
} from "../../core/index.ts"
import {
  hydrateCommitBatchCompat,
  hydrateEpochCompat,
  hydrateReceiptCompat,
  hydrateRunCompat,
} from "./queries-atlas.ts"

export interface WorkstreamRecord {
  readonly workstream_id: string
  readonly project_id: string
  readonly parent_workstream_id: string | null
  readonly slug: string
  readonly title: string
  readonly kind: WorkUnitKind | "investigation" | "feature" | "bug" | "refactor"
  readonly external_ref: string | null
  readonly current_stage: DevelopmentStage
  readonly status: WorkUnitStatus
  readonly assignment_state: "confirmed" | "ambiguous"
  readonly candidate_workstream_ids_json: string
  readonly branch: string | null
  readonly base_commit_sha: string | null
  readonly latest_commit_sha: string | null
  readonly target_modules_json: string
  readonly staleness_verdict: MultiFactorStalenessVerdict
  readonly conflict_state: ConflictVerdict
  readonly started_at: number
  readonly ended_at: number | null
  readonly duration_ms: number
  readonly last_active_at: number
  readonly updated_at: number
}

export interface WorkflowLoopRecord {
  readonly workflow_loop_id: string
  readonly parent_loop_id: string | null
  readonly root_loop_id: string
  readonly preceding_loop_id: string | null
  readonly depth: 0 | 1 | 2
  readonly iteration_seq: number
  readonly project_id: string
  readonly workstream_id: string | null
  readonly primary_run_id: string | null
  readonly loop_kind: WorkflowLoopKind
  readonly orchestration_pattern: OrchestrationPattern
  readonly intent_class: IntentClass
  readonly stage: DevelopmentStage
  readonly primary_actor_role: string
  readonly preflight_gate_status: "none" | "pending" | "passed" | "failed" | "waived"
  readonly preflight_evidence_json: string
  readonly exit_gate_status: "open" | "passed" | "failed" | "blocked" | "changes_requested" | "uat_pending" | "closed"
  readonly next_recommended_loop_kind: string | null
  readonly next_continuation_target: string | null
  readonly staleness_verdict: MultiFactorStalenessVerdict
  readonly conflict_state: ConflictVerdict
  readonly started_at: number
  readonly ended_at: number | null
  readonly duration_ms: number
  readonly updated_at: number
}

export interface TurnAnchorRecord {
  readonly turn_id: string
  readonly run_id: string
  readonly project_id: string
  readonly workflow_loop_id: string | null
  readonly turn_seq: number
  readonly pivot_kind: "initial" | "refine" | "pivot" | "reject" | "approve" | "steer"
  readonly intent_class: IntentClass
  readonly intent_summary: string
  readonly rejected_claims_json: string
  readonly attachment_refs_json: string
  readonly assistant_outcome_summary: string
  readonly started_at: number
  readonly ended_at: number | null
  readonly duration_ms: number
}

export interface TaskDispatchRecord {
  readonly dispatch_id: string
  readonly project_id: string
  readonly parent_run_id: string
  readonly turn_seq: number
  readonly child_run_id: string | null
  readonly workflow_loop_id: string | null
  readonly role: string
  readonly model_ref: string | null
  readonly task_title: string
  readonly task_prompt_anchor: string
  readonly scope_paths_json: string
  readonly reported_outcome: string
  readonly verified_outcome: string
  readonly commit_shas_json: string
  readonly deliverable_card_path: string | null
  readonly started_at: number
  readonly ended_at: number | null
  readonly duration_ms: number
}

export interface HandoffBundleRecord {
  readonly handoff_id: string
  readonly project_id: string
  readonly workstream_id: string
  readonly source_run_id: string | null
  readonly target_run_id: string | null
  readonly source_loop_id: string | null
  readonly target_loop_id: string | null
  readonly trigger_signal: string
  readonly stage_from: string
  readonly stage_to: string
  readonly delivery_status: "prepared" | "dispatched" | "bound" | "expired" | "cancelled"
  readonly manifest_path: string
  readonly attachments_json: string
  readonly git_head_sha: string
  readonly dirty_tree_digest: string
  readonly created_at: number
  readonly bound_at: number | null
  readonly duration_ms: number
}

export interface EcosystemEdgeRecord {
  readonly edge_id: string
  readonly src_id: string
  readonly dst_id: string
  readonly src_kind: string
  readonly dst_kind: string
  readonly edge_kind: string
  readonly src_project_id: string | null
  readonly dst_project_id: string | null
  readonly is_tunnel: 0 | 1
  readonly weight: number
  readonly confidence: number
  readonly evidence_ref: string | null
  readonly superseded_by_id: string | null
  readonly created_at: number
  readonly updated_at: number
  readonly valid_from: number
  readonly valid_to: number | null
  readonly duration_ms: number
}

export interface HydratedGraphNode {
  readonly id: string
  readonly kind: string
  readonly projectId: string | null
  readonly title: string
  readonly summary: string
  readonly paths: readonly string[]
  readonly status?: string
}

export interface HydratedGraphEdge {
  readonly src_id: string
  readonly dst_id: string
  readonly edge_kind: string
  readonly source: "graph_edge" | "fk"
  readonly weight: number
  readonly confidence: number
  readonly evidence_ref: string | null
}

export interface GraphNodeLookupTarget {
  readonly entityId: string
  readonly entityKind?: string | null
}

type GraphNodeTableKey =
  | "workstream"
  | "workflow_loop"
  | "living_artifact"
  | "execution_run"
  | "turn_anchor"
  | "task_dispatch"
  | "handoff_bundle"
  | "compaction_epoch"
  | "commit_batch"
  | "verification_receipt"
  | "learned_pattern"
  | "retrospective_note"
  | "module_node"
  | "worktree"
  | "project"

interface GraphNodeTableSpec {
  readonly table: GraphNodeTableKey
  readonly pkCol: string
  readonly mapRow: (row: Record<string, unknown>) => HydratedGraphNode
}

const GRAPH_NODE_TABLE_SPECS: readonly GraphNodeTableSpec[] = [
  {
    table: "workstream", pkCol: "workstream_id",
    mapRow: (raw) => {
      const ws = raw as unknown as WorkstreamRecord
      return { id: ws.workstream_id, kind: "workstream", projectId: ws.project_id, title: ws.title, summary: `${ws.kind} (${ws.status}, ${ws.current_stage})${ws.external_ref ? ` [${ws.external_ref}]` : ""}`, paths: parseArray(ws.target_modules_json), status: ws.status }
    },
  },
  {
    table: "workflow_loop", pkCol: "workflow_loop_id",
    mapRow: (raw) => {
      const l = raw as unknown as WorkflowLoopRecord
      return { id: l.workflow_loop_id, kind: "workflow_loop", projectId: l.project_id, title: `${l.loop_kind} (${l.orchestration_pattern})`, summary: `${l.stage} exit=${l.exit_gate_status}`, paths: [], status: l.exit_gate_status }
    },
  },
  {
    table: "living_artifact", pkCol: "artifact_id",
    mapRow: (raw) => {
      const a = raw as unknown as LivingArtifactRecord
      return { id: a.artifact_id, kind: "living_artifact", projectId: a.project_id, title: a.title, summary: `${a.artifact_family}/${a.artifact_subtype || "doc"} (${a.fact_verdict})`, paths: [a.rel_path], status: a.fact_verdict }
    },
  },
  {
    table: "execution_run", pkCol: "run_id",
    mapRow: (raw) => {
      const r = hydrateRunCompat(raw)
      return { id: r.run_id, kind: "execution_run", projectId: r.project_id, title: r.title || `${r.harness} ${r.mode}`, summary: `${r.harness} (${r.status}) steps=${r.step_count}`, paths: [], status: r.status }
    },
  },
  {
    table: "turn_anchor", pkCol: "turn_id",
    mapRow: (raw) => {
      const t = raw as unknown as TurnAnchorRecord
      return { id: t.turn_id, kind: "turn_anchor", projectId: t.project_id, title: `Turn #${t.turn_seq} (${t.pivot_kind})`, summary: t.intent_summary, paths: [] }
    },
  },
  {
    table: "task_dispatch", pkCol: "dispatch_id",
    mapRow: (raw) => {
      const td = raw as unknown as TaskDispatchRecord
      return { id: td.dispatch_id, kind: "task_dispatch", projectId: td.project_id, title: td.task_title || `${td.role} dispatch`, summary: td.task_prompt_anchor, paths: parseArray(td.scope_paths_json), status: td.verified_outcome }
    },
  },
  {
    table: "handoff_bundle", pkCol: "handoff_id",
    mapRow: (raw) => {
      const hb = raw as unknown as HandoffBundleRecord
      return { id: hb.handoff_id, kind: "handoff_bundle", projectId: hb.project_id, title: `Handoff ${hb.stage_from} -> ${hb.stage_to}`, summary: hb.trigger_signal, paths: [hb.manifest_path], status: hb.delivery_status }
    },
  },
  {
    table: "compaction_epoch", pkCol: "epoch_id",
    mapRow: (raw) => {
      const ep = hydrateEpochCompat(raw)
      return { id: ep.epoch_id, kind: "compaction_epoch", projectId: ep.project_id, title: `Epoch #${ep.seq} (${ep.kind})`, summary: ep.summary_md, paths: parseArray(ep.touched_paths_json) }
    },
  },
  {
    table: "commit_batch", pkCol: "batch_id",
    mapRow: (raw) => {
      const cb = hydrateCommitBatchCompat(raw)
      return { id: cb.batch_id, kind: "commit_batch", projectId: cb.project_id, title: `${cb.commit_sha.slice(0, 8)} ${cb.summary}`, summary: `${cb.sector} (${cb.file_count} files)`, paths: parseArray(cb.paths_json) }
    },
  },
  {
    table: "verification_receipt", pkCol: "receipt_id",
    mapRow: (raw) => {
      const rcpt = hydrateReceiptCompat(raw)
      return { id: rcpt.receipt_id, kind: "verification_receipt", projectId: rcpt.project_id, title: `${rcpt.command} (${rcpt.outcome})`, summary: rcpt.output_excerpt || `exit=${rcpt.exit_code}`, paths: parseKeys(rcpt.covered_paths_sha256_json), status: rcpt.is_stale === 1 ? "stale" : rcpt.outcome }
    },
  },
  {
    table: "learned_pattern", pkCol: "pattern_id",
    mapRow: (raw) => {
      const p = raw as unknown as LearnedPatternRecord
      return { id: p.pattern_id, kind: "learned_pattern", projectId: p.project_id, title: `${p.category}: ${p.symptom}`, summary: p.fix_rule, paths: [p.trigger_glob] }
    },
  },
  {
    table: "retrospective_note", pkCol: "retro_id",
    mapRow: (raw) => {
      const n = raw as unknown as RetrospectiveNoteRecord
      return { id: n.retro_id, kind: n.kind === "decision" ? "decision" : "retrospective_note", projectId: n.project_id, title: `${n.kind} (${n.category})`, summary: n.summary, paths: [n.target_ref], status: n.status }
    },
  },
  {
    table: "module_node", pkCol: "module_id",
    mapRow: (raw) => {
      const m = raw as unknown as ModuleNodeRecord
      return { id: m.module_id, kind: "module_node", projectId: m.project_id, title: m.name, summary: `${m.kind} (${m.language_primary})`, paths: [m.root_path] }
    },
  },
  {
    table: "worktree", pkCol: "worktree_id",
    mapRow: (raw) => {
      const wt = raw as unknown as WorktreeRecord
      return { id: wt.worktree_id, kind: "worktree", projectId: wt.project_id, title: wt.branch ?? wt.path, summary: `ahead=${wt.ahead_count} behind=${wt.behind_count}`, paths: [wt.path] }
    },
  },
  {
    table: "project", pkCol: "project_id",
    mapRow: (raw) => {
      const prj = raw as unknown as ProjectRecord
      return { id: prj.project_id, kind: "project", projectId: prj.project_id, title: prj.name, summary: prj.canonical_root, paths: [prj.canonical_root] }
    },
  },
]

const TABLE_SPEC_BY_KEY = new Map<GraphNodeTableKey, GraphNodeTableSpec>(
  GRAPH_NODE_TABLE_SPECS.map((s) => [s.table, s]),
)

const KIND_TO_TABLE = new Map<string, GraphNodeTableKey>([
  ["workstream", "workstream"],
  ["work_unit", "workstream"],
  ["workflow_loop", "workflow_loop"],
  ["living_artifact", "living_artifact"],
  ["repo_doc", "living_artifact"],
  ["execution_run", "execution_run"],
  ["turn_anchor", "turn_anchor"],
  ["task_dispatch", "task_dispatch"],
  ["handoff_bundle", "handoff_bundle"],
  ["compaction_epoch", "compaction_epoch"],
  ["commit_batch", "commit_batch"],
  ["verification_receipt", "verification_receipt"],
  ["learned_pattern", "learned_pattern"],
  ["retrospective_note", "retrospective_note"],
  ["decision", "retrospective_note"],
  ["retrospective", "retrospective_note"],
  ["module_node", "module_node"],
  ["worktree", "worktree"],
  ["project", "project"],
])

function inferGraphNodeTable(entityId: string, entityKind?: string | null): GraphNodeTableKey | null {
  if (entityKind) {
    const mapped = KIND_TO_TABLE.get(entityKind.trim().toLowerCase())
    if (mapped) return mapped
  }
  const lower = entityId.trim().toLowerCase()
  if (lower.startsWith("ws_") || lower.startsWith("wu_")) return "workstream"
  if (lower.startsWith("loop_")) return "workflow_loop"
  if (lower.startsWith("art_") || lower.startsWith("doc_")) return "living_artifact"
  if (lower.startsWith("run_")) return "execution_run"
  if (lower.startsWith("turn_")) return "turn_anchor"
  if (lower.startsWith("td_") || lower.startsWith("disp_")) return "task_dispatch"
  if (lower.startsWith("ho_") || lower.startsWith("hnd_")) return "handoff_bundle"
  if (lower.startsWith("ep_")) return "compaction_epoch"
  if (lower.startsWith("cb_")) return "commit_batch"
  if (lower.startsWith("rcpt_")) return "verification_receipt"
  if (lower.startsWith("pat_")) return "learned_pattern"
  if (lower.startsWith("dec_") || lower.startsWith("retro_")) return "retrospective_note"
  if (lower.startsWith("mod_")) return "module_node"
  if (lower.startsWith("wt_")) return "worktree"
  if (lower.startsWith("prj_")) return "project"
  return null
}

function fetchGraphNodesForTable(
  db: Database,
  spec: GraphNodeTableSpec,
  ids: readonly string[],
  out: Map<string, HydratedGraphNode>,
): void {
  const BATCH_SIZE = 200
  for (let i = 0; i < ids.length; i += BATCH_SIZE) {
    const chunk = ids.slice(i, i + BATCH_SIZE)
    const placeholders = chunk.map(() => "?").join(", ")
    const stmt = db.prepare(`SELECT * FROM ${spec.table} WHERE ${spec.pkCol} IN (${placeholders})`)
    try {
      const rows = stmt.all(...chunk) as Record<string, unknown>[]
      for (const row of rows) {
        const node = spec.mapRow(row)
        out.set(node.id, node)
      }
    } finally {
      stmt.finalize()
    }
  }
}

export function lookupGraphNodesLiteFromDb(
  db: Database | null,
  targets: ReadonlyArray<string | GraphNodeLookupTarget>,
): Map<string, HydratedGraphNode> {
  const out = new Map<string, HydratedGraphNode>()
  if (!db || targets.length === 0) return out

  const normalized = new Map<string, GraphNodeTableKey | null>()
  for (const raw of targets) {
    const id = typeof raw === "string" ? raw.trim() : raw.entityId.trim()
    if (!id) continue
    const kind = typeof raw === "string" ? null : raw.entityKind
    const inferred = inferGraphNodeTable(id, kind)
    if (!normalized.has(id) || (normalized.get(id) === null && inferred !== null)) {
      normalized.set(id, inferred)
    }
  }
  if (normalized.size === 0) return out

  const buckets = new Map<GraphNodeTableKey, string[]>()
  const triedById = new Map<string, Set<GraphNodeTableKey>>()
  const unresolved = new Set<string>(normalized.keys())

  for (const [id, table] of normalized) {
    if (!table) continue
    const arr = buckets.get(table) ?? []
    arr.push(id)
    buckets.set(table, arr)
    triedById.set(id, new Set([table]))
  }

  for (const [table, ids] of buckets) {
    const spec = TABLE_SPEC_BY_KEY.get(table)
    if (!spec || ids.length === 0) continue
    fetchGraphNodesForTable(db, spec, ids, out)
    for (const id of ids) {
      if (out.has(id)) unresolved.delete(id)
    }
  }

  if (unresolved.size > 0) {
    for (const spec of GRAPH_NODE_TABLE_SPECS) {
      if (unresolved.size === 0) break
      const toTry: string[] = []
      for (const id of unresolved) {
        const tried = triedById.get(id)
        if (!tried || !tried.has(spec.table)) toTry.push(id)
      }
      if (toTry.length === 0) continue
      fetchGraphNodesForTable(db, spec, toTry, out)
      for (const id of toTry) {
        if (out.has(id)) unresolved.delete(id)
      }
    }
  }

  return out
}

function parseArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : []
  } catch {
    // intentional: malformed JSON metadata falls back to empty array
    return []
  }
}

function parseKeys(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? Object.keys(parsed) : []
  } catch {
    // intentional: malformed JSON map falls back to empty keys array
    return []
  }
}

export function queryLivingArtifacts(
  db: Database,
  options: {
    readonly projectId: string
    readonly family?: LivingArtifactFamily
    readonly lifecycleStatus?: ArtifactLifecycleStatus
    readonly moduleId?: string
    readonly workstreamId?: string
    readonly githubIssueNum?: number
    readonly limit?: number
  },
): LivingArtifactRecord[] {
  const limit = Math.max(1, Math.min(500, Math.trunc(options.limit ?? 200)))
  if (options.family && options.lifecycleStatus) {
    return db
      .query(
        "SELECT * FROM living_artifact WHERE project_id = ? AND artifact_family = ? AND lifecycle_status = ? LIMIT ?",
      )
      .all(options.projectId, options.family, options.lifecycleStatus, limit) as LivingArtifactRecord[]
  }
  if (options.family) {
    return db
      .query("SELECT * FROM living_artifact WHERE project_id = ? AND artifact_family = ? LIMIT ?")
      .all(options.projectId, options.family, limit) as LivingArtifactRecord[]
  }
  if (options.moduleId) {
    return db
      .query("SELECT * FROM living_artifact WHERE owning_module_id = ? LIMIT ?")
      .all(options.moduleId, limit) as LivingArtifactRecord[]
  }
  if (options.workstreamId) {
    return db
      .query("SELECT * FROM living_artifact WHERE workstream_id = ? LIMIT ?")
      .all(options.workstreamId, limit) as LivingArtifactRecord[]
  }
  if (options.githubIssueNum !== undefined) {
    return db
      .query("SELECT * FROM living_artifact WHERE project_id = ? AND github_issue_num = ? LIMIT ?")
      .all(options.projectId, options.githubIssueNum, limit) as LivingArtifactRecord[]
  }
  return db
    .query("SELECT * FROM living_artifact WHERE project_id = ? ORDER BY rel_path ASC LIMIT ?")
    .all(options.projectId, limit) as LivingArtifactRecord[]
}

export function queryClassificationTags(
  db: Database,
  options: {
    readonly projectId?: string
    readonly namespace?: ClassificationTagNamespace
    readonly value?: string
    readonly entityKind?: string
    readonly entityId?: string
    readonly activeOnly?: boolean
  },
): ClassificationTagRecord[] {
  const activeClause = options.activeOnly !== false ? " AND valid_to IS NULL" : ""
  if (options.entityKind && options.entityId) {
    return db
      .query(`SELECT * FROM classification_tag WHERE entity_kind = ? AND entity_id = ?${activeClause}`)
      .all(options.entityKind, options.entityId) as ClassificationTagRecord[]
  }
  if (options.projectId && options.namespace && options.value) {
    return db
      .query(
        `SELECT * FROM classification_tag
         WHERE project_id = ? AND tag_namespace = ? AND tag_value = ?${activeClause}
         ORDER BY applied_at DESC`,
      )
      .all(options.projectId, options.namespace, options.value) as ClassificationTagRecord[]
  }
  if (options.projectId && options.namespace) {
    return db
      .query(
        `SELECT * FROM classification_tag
         WHERE project_id = ? AND tag_namespace = ?${activeClause}`,
      )
      .all(options.projectId, options.namespace) as ClassificationTagRecord[]
  }
  if (options.projectId) {
    return db
      .query(`SELECT * FROM classification_tag WHERE project_id = ?${activeClause}`)
      .all(options.projectId) as ClassificationTagRecord[]
  }
  return []
}

export function queryWorkstreams(
  db: Database,
  options: {
    readonly projectId: string
    readonly status?: WorkUnitStatus
    readonly parentWorkstreamId?: string
    readonly limit?: number
  },
): WorkstreamRecord[] {
  const limit = Math.max(1, Math.min(200, Math.trunc(options.limit ?? 50)))
  if (options.parentWorkstreamId) {
    return db
      .query(
        "SELECT * FROM workstream WHERE parent_workstream_id = ? ORDER BY last_active_at DESC LIMIT ?",
      )
      .all(options.parentWorkstreamId, limit) as WorkstreamRecord[]
  }
  if (options.status) {
    return db
      .query(
        "SELECT * FROM workstream WHERE project_id = ? AND status = ? ORDER BY last_active_at DESC LIMIT ?",
      )
      .all(options.projectId, options.status, limit) as WorkstreamRecord[]
  }
  return db
    .query("SELECT * FROM workstream WHERE project_id = ? ORDER BY updated_at DESC LIMIT ?")
    .all(options.projectId, limit) as WorkstreamRecord[]
}

export function queryWorkflowLoops(
  db: Database,
  options: {
    readonly projectId: string
    readonly workstreamId?: string
    readonly parentLoopId?: string
    readonly exitGateStatus?: WorkflowLoopRecord["exit_gate_status"]
    readonly limit?: number
  },
): WorkflowLoopRecord[] {
  const limit = Math.max(1, Math.min(200, Math.trunc(options.limit ?? 50)))
  if (options.workstreamId && options.parentLoopId !== undefined) {
    return db
      .query(
        "SELECT * FROM workflow_loop WHERE workstream_id = ? AND parent_loop_id IS ? ORDER BY iteration_seq ASC LIMIT ?",
      )
      .all(options.workstreamId, options.parentLoopId, limit) as WorkflowLoopRecord[]
  }
  if (options.workstreamId) {
    return db
      .query("SELECT * FROM workflow_loop WHERE workstream_id = ? ORDER BY iteration_seq ASC LIMIT ?")
      .all(options.workstreamId, limit) as WorkflowLoopRecord[]
  }
  if (options.exitGateStatus) {
    return db
      .query(
        "SELECT * FROM workflow_loop WHERE project_id = ? AND exit_gate_status = ? ORDER BY started_at DESC LIMIT ?",
      )
      .all(options.projectId, options.exitGateStatus, limit) as WorkflowLoopRecord[]
  }
  return db
    .query("SELECT * FROM workflow_loop WHERE project_id = ? ORDER BY started_at DESC LIMIT ?")
    .all(options.projectId, limit) as WorkflowLoopRecord[]
}

export function queryRecentRootTurnAnchors(
  db: Database,
  projectId: string,
  limit: number,
): TurnAnchorRecord[] {
  const runLimit = Math.min(200, Math.max(limit, 32))
  const recentRuns = db
    .query("SELECT run_id, last_event_at FROM execution_run WHERE project_id = ? AND depth = 0 ORDER BY last_event_at DESC LIMIT ?")
    .all(projectId, runLimit) as Array<{ run_id: string; last_event_at: number }>
  if (recentRuns.length === 0) return []
  const stmt = db.prepare("SELECT * FROM turn_anchor WHERE run_id = ? ORDER BY turn_seq DESC LIMIT ?")
  let rows: TurnAnchorRecord[] = []
  let minTopStartedAt = -1
  try {
    for (const run of recentRuns) {
      if (minTopStartedAt >= 0 && run.last_event_at > 0 && run.last_event_at < minTopStartedAt) {
        break
      }
      const batch = stmt.all(run.run_id, limit) as TurnAnchorRecord[]
      if (batch.length === 0) continue
      rows.push(...batch)
      if (rows.length >= limit * 2) {
        rows.sort((a, b) => b.started_at - a.started_at || b.turn_seq - a.turn_seq)
        rows = rows.slice(0, limit)
        minTopStartedAt = rows[limit - 1]!.started_at
      }
    }
  } finally {
    stmt.finalize()
  }
  rows.sort((a, b) => b.started_at - a.started_at || b.turn_seq - a.turn_seq)
  return rows.slice(0, limit)
}

export function queryTurnAnchors(
  db: Database,
  options: {
    readonly projectId?: string
    readonly runId?: string
    readonly includeChildRuns?: boolean
    readonly limit?: number
  },
): TurnAnchorRecord[] {
  const limit = Math.max(1, Math.min(200, Math.trunc(options.limit ?? 50)))
  if (options.runId) {
    return db
      .query("SELECT * FROM turn_anchor WHERE run_id = ? ORDER BY turn_seq ASC LIMIT ?")
      .all(options.runId, limit) as TurnAnchorRecord[]
  }
  if (options.projectId) {
    if (options.includeChildRuns === true) {
      return db
        .query("SELECT * FROM turn_anchor WHERE project_id = ? ORDER BY started_at DESC LIMIT ?")
        .all(options.projectId, limit) as TurnAnchorRecord[]
    }
    return queryRecentRootTurnAnchors(db, options.projectId, limit)
  }
  return []
}

export function queryTaskDispatches(
  db: Database,
  options: { readonly parentRunId?: string; readonly workflowLoopId?: string; readonly limit?: number },
): TaskDispatchRecord[] {
  const limit = Math.max(1, Math.min(200, Math.trunc(options.limit ?? 50)))
  if (options.parentRunId) {
    return db
      .query("SELECT * FROM task_dispatch WHERE parent_run_id = ? ORDER BY turn_seq ASC LIMIT ?")
      .all(options.parentRunId, limit) as TaskDispatchRecord[]
  }
  if (options.workflowLoopId) {
    return db
      .query("SELECT * FROM task_dispatch WHERE workflow_loop_id = ? ORDER BY started_at ASC LIMIT ?")
      .all(options.workflowLoopId, limit) as TaskDispatchRecord[]
  }
  return []
}

export function queryHandoffBundles(
  db: Database,
  options: { readonly workstreamId?: string; readonly projectId?: string; readonly limit?: number },
): HandoffBundleRecord[] {
  const limit = Math.max(1, Math.min(200, Math.trunc(options.limit ?? 50)))
  if (options.workstreamId) {
    return db
      .query("SELECT * FROM handoff_bundle WHERE workstream_id = ? ORDER BY created_at DESC LIMIT ?")
      .all(options.workstreamId, limit) as HandoffBundleRecord[]
  }
  if (options.projectId) {
    return db
      .query("SELECT * FROM handoff_bundle WHERE project_id = ? ORDER BY created_at DESC LIMIT ?")
      .all(options.projectId, limit) as HandoffBundleRecord[]
  }
  return []
}

export function queryEcosystemEdges(
  db: Database,
  options: {
    readonly nodeId?: string
    readonly projectId?: string
    readonly edgeKind?: string
    readonly isTunnel?: boolean
    readonly activeOnly?: boolean
    readonly limit?: number
  },
): EcosystemEdgeRecord[] {
  const limit = Math.max(1, Math.min(500, Math.trunc(options.limit ?? 100)))
  const activeClause = options.activeOnly !== false ? " AND valid_to IS NULL" : ""
  if (options.nodeId) {
    const out = db
      .query(
        `SELECT * FROM ecosystem_edge WHERE src_id = ?${activeClause}${options.edgeKind ? " AND edge_kind = ?" : ""} LIMIT ?`,
      )
      .all(...(options.edgeKind ? [options.nodeId, options.edgeKind, limit] : [options.nodeId, limit])) as EcosystemEdgeRecord[]
    const inc = db
      .query(
        `SELECT * FROM ecosystem_edge WHERE dst_id = ?${activeClause}${options.edgeKind ? " AND edge_kind = ?" : ""} LIMIT ?`,
      )
      .all(...(options.edgeKind ? [options.nodeId, options.edgeKind, limit] : [options.nodeId, limit])) as EcosystemEdgeRecord[]
    const seen = new Set<string>()
    const merged: EcosystemEdgeRecord[] = []
    for (const e of [...out, ...inc]) {
      if (!seen.has(e.edge_id)) {
        seen.add(e.edge_id)
        merged.push(e)
      }
    }
    return merged.slice(0, limit)
  }
  if (options.isTunnel && options.projectId) {
    const srcTunnels = db
      .query(
        `SELECT * FROM ecosystem_edge WHERE is_tunnel = 1 AND src_project_id = ?${activeClause} ORDER BY weight DESC LIMIT ?`,
      )
      .all(options.projectId, limit) as EcosystemEdgeRecord[]
    const dstTunnels = db
      .query(
        `SELECT * FROM ecosystem_edge WHERE is_tunnel = 1 AND dst_project_id = ?${activeClause} ORDER BY weight DESC LIMIT ?`,
      )
      .all(options.projectId, limit) as EcosystemEdgeRecord[]
    const seen = new Set<string>()
    const merged: EcosystemEdgeRecord[] = []
    for (const e of [...srcTunnels, ...dstTunnels]) {
      if (!seen.has(e.edge_id)) {
        seen.add(e.edge_id)
        merged.push(e)
      }
    }
    merged.sort((a, b) => b.weight - a.weight)
    return merged.slice(0, limit)
  }
  if (options.projectId) {
    return db
      .query(
        `SELECT * FROM ecosystem_edge WHERE src_project_id = ? AND dst_project_id = ?${activeClause} LIMIT ?`,
      )
      .all(options.projectId, options.projectId, limit) as EcosystemEdgeRecord[]
  }
  return []
}

export function hydrateEcosystemGraphNode(db: Database, id: string): HydratedGraphNode | null {
  return lookupGraphNodesLiteFromDb(db, [id]).get(id.trim()) ?? null
}

export function collectEcosystemFkNeighbors(
  db: Database,
  nodeId: string,
): Array<{ neighborId: string; edge: HydratedGraphEdge }> {
  const out: Array<{ neighborId: string; edge: HydratedGraphEdge }> = []
  const add = (src: string, dst: string, kind: string) => {
    const neighborId = src === nodeId ? dst : src
    if (!neighborId || neighborId === nodeId) return
    out.push({
      neighborId,
      edge: { src_id: src, dst_id: dst, edge_kind: kind, source: "fk", weight: 1, confidence: 1, evidence_ref: null },
    })
  }
  const qIds = (sql: string) => db.query(sql).all(nodeId) as Array<{ id: string }>

  const run = db
    .query("SELECT workstream_id, workflow_loop_id, parent_run_id, supersedes_run_id, worktree_id FROM execution_run WHERE run_id = ?")
    .get(nodeId) as {
    workstream_id: string | null
    workflow_loop_id: string | null
    parent_run_id: string | null
    supersedes_run_id: string | null
    worktree_id: string | null
  } | null
  if (run) {
    if (run.workstream_id) add(nodeId, run.workstream_id, "belongs_to_workstream")
    if (run.workflow_loop_id) add(nodeId, run.workflow_loop_id, "belongs_to_loop")
    if (run.parent_run_id) add(nodeId, run.parent_run_id, "child_of_run")
    if (run.supersedes_run_id) add(nodeId, run.supersedes_run_id, "supersedes")
    if (run.worktree_id) add(nodeId, run.worktree_id, "runs_in_worktree")
  }
  for (const r of qIds("SELECT run_id AS id FROM execution_run WHERE parent_run_id = ?")) add(r.id, nodeId, "child_of_run")
  for (const r of qIds("SELECT run_id AS id FROM execution_run WHERE supersedes_run_id = ?")) add(r.id, nodeId, "supersedes")
  for (const l of db
    .query("SELECT * FROM foreign_run_link WHERE host_run_id = ? OR foreign_run_id = ?")
    .all(nodeId, nodeId) as Array<{ host_run_id: string; foreign_run_id: string; bridge_kind: string }>) {
    add(l.host_run_id, l.foreign_run_id, l.bridge_kind)
  }
  for (const r of qIds("SELECT epoch_id AS id FROM compaction_epoch WHERE run_id = ?")) add(r.id, nodeId, "epoch_of_run")
  for (const r of qIds("SELECT receipt_id AS id FROM verification_receipt WHERE run_id = ?")) add(r.id, nodeId, "verified_in_run")
  for (const r of qIds("SELECT batch_id AS id FROM commit_batch WHERE attributed_run_id = ?")) add(r.id, nodeId, "attributed_to_run")
  for (const r of qIds("SELECT turn_id AS id FROM turn_anchor WHERE run_id = ?")) add(r.id, nodeId, "turn_of_run")
  for (const r of qIds("SELECT dispatch_id AS id FROM task_dispatch WHERE parent_run_id = ?")) add(r.id, nodeId, "dispatched_by_run")

  for (const r of qIds("SELECT run_id AS id FROM execution_run WHERE workstream_id = ?")) add(r.id, nodeId, "belongs_to_workstream")
  for (const r of qIds("SELECT batch_id AS id FROM commit_batch WHERE workstream_id = ?")) add(r.id, nodeId, "commit_for_workstream")
  for (const r of qIds("SELECT receipt_id AS id FROM verification_receipt WHERE workstream_id = ?")) add(r.id, nodeId, "receipt_for_workstream")
  for (const r of qIds("SELECT workflow_loop_id AS id FROM workflow_loop WHERE workstream_id = ?")) add(r.id, nodeId, "loop_for_workstream")
  for (const r of qIds("SELECT artifact_id AS id FROM living_artifact WHERE workstream_id = ?")) add(r.id, nodeId, "artifact_for_workstream")
  for (const r of qIds("SELECT handoff_id AS id FROM handoff_bundle WHERE workstream_id = ?")) add(r.id, nodeId, "handoff_for_workstream")

  const ep = db.query("SELECT run_id FROM compaction_epoch WHERE epoch_id = ?").get(nodeId) as { run_id: string } | null
  if (ep) add(nodeId, ep.run_id, "epoch_of_run")

  const rcpt = db
    .query("SELECT workstream_id, workflow_loop_id, run_id, module_id FROM verification_receipt WHERE receipt_id = ?")
    .get(nodeId) as {
    workstream_id: string | null
    workflow_loop_id: string | null
    run_id: string | null
    module_id: string | null
  } | null
  if (rcpt) {
    if (rcpt.workstream_id) add(nodeId, rcpt.workstream_id, "receipt_for_workstream")
    if (rcpt.workflow_loop_id) add(nodeId, rcpt.workflow_loop_id, "receipt_for_loop")
    if (rcpt.run_id) add(nodeId, rcpt.run_id, "verified_in_run")
    if (rcpt.module_id) add(nodeId, rcpt.module_id, "covers_module")
  }
  for (const p of db
    .query(
      "SELECT pattern_id, failing_receipt_id, passing_receipt_id FROM learned_pattern WHERE failing_receipt_id = ? OR passing_receipt_id = ?",
    )
    .all(nodeId, nodeId) as Array<{
    pattern_id: string
    failing_receipt_id: string | null
    passing_receipt_id: string | null
  }>) {
    if (p.failing_receipt_id) add(p.pattern_id, p.failing_receipt_id, "learned_from_failure")
    if (p.passing_receipt_id) add(p.pattern_id, p.passing_receipt_id, "verified_by_pass")
  }
  const pat = db
    .query("SELECT failing_receipt_id, passing_receipt_id, module_id FROM learned_pattern WHERE pattern_id = ?")
    .get(nodeId) as {
    failing_receipt_id: string | null
    passing_receipt_id: string | null
    module_id: string | null
  } | null
  if (pat) {
    if (pat.failing_receipt_id) add(nodeId, pat.failing_receipt_id, "learned_from_failure")
    if (pat.passing_receipt_id) add(nodeId, pat.passing_receipt_id, "verified_by_pass")
    if (pat.module_id) add(nodeId, pat.module_id, "applies_to_module")
  }
  return out
}
