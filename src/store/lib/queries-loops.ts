import type { Database } from "bun:sqlite"
import {
  inspectQueryPlanText,
  type ClassificationTagNamespace,
  type ClassificationTagRecord,
  type OrchestrationPattern,
  type QueryPlanCheckResult,
  type WorkUnitStatus,
  type WorkflowLoopKind,
} from "../../core/index.ts"
import {
  queryClassificationTags,
  type EcosystemEdgeRecord,
  type HandoffBundleRecord,
  type TaskDispatchRecord,
  type TurnAnchorRecord,
  type WorkflowLoopRecord,
  type WorkstreamRecord,
} from "./queries-artifacts.ts"

const ACTIVE_WORKSTREAM_STATUSES = [
  "discovered",
  "active",
  "blocked",
  "engineering_verified",
  "uat_pending",
] as const

export function getWorkstreamById(db: Database, workstreamId: string): WorkstreamRecord | null {
  return (
    (db
      .query("SELECT * FROM workstream WHERE workstream_id = ?")
      .get(workstreamId) as WorkstreamRecord | null) ?? null
  )
}

export function getWorkstreamBySlug(
  db: Database,
  projectId: string,
  slug: string,
): WorkstreamRecord | null {
  return (
    (db
      .query("SELECT * FROM workstream WHERE project_id = ? AND slug = ?")
      .get(projectId, slug) as WorkstreamRecord | null) ?? null
  )
}

export function queryWorkstreamsByProject(
  db: Database,
  options: {
    readonly projectId: string
    readonly status?: WorkUnitStatus
    readonly parentWorkstreamId?: string
    readonly activeOnly?: boolean
    readonly limit?: number
  },
): WorkstreamRecord[] {
  const limit = Math.max(1, Math.min(500, Math.trunc(options.limit ?? 100)))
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
  if (options.activeOnly) {
    const out: WorkstreamRecord[] = []
    const stmt = db.prepare(
      "SELECT * FROM workstream WHERE project_id = ? AND status = ? ORDER BY last_active_at DESC LIMIT ?",
    )
    try {
      for (const st of ACTIVE_WORKSTREAM_STATUSES) {
        const rows = stmt.all(options.projectId, st, limit) as WorkstreamRecord[]
        out.push(...rows)
      }
    } finally {
      stmt.finalize()
    }
    out.sort((a, b) => b.last_active_at - a.last_active_at || a.workstream_id.localeCompare(b.workstream_id))
    return out.slice(0, limit)
  }
  return db
    .query("SELECT * FROM workstream WHERE project_id = ? ORDER BY updated_at DESC LIMIT ?")
    .all(options.projectId, limit) as WorkstreamRecord[]
}

export function getWorkflowLoopById(db: Database, workflowLoopId: string): WorkflowLoopRecord | null {
  return (
    (db
      .query("SELECT * FROM workflow_loop WHERE workflow_loop_id = ?")
      .get(workflowLoopId) as WorkflowLoopRecord | null) ?? null
  )
}

export function queryWorkflowLoopTree(
  db: Database,
  options: {
    readonly projectId: string
    readonly workstreamId?: string
    readonly rootLoopId?: string
    readonly parentLoopId?: string | null
    readonly exitGateStatus?: WorkflowLoopRecord["exit_gate_status"]
    readonly orchestrationPattern?: OrchestrationPattern
    readonly loopKind?: WorkflowLoopKind
    readonly limit?: number
  },
): WorkflowLoopRecord[] {
  const limit = Math.max(1, Math.min(500, Math.trunc(options.limit ?? 200)))
  if (options.workstreamId && options.parentLoopId !== undefined) {
    return db
      .query(
        "SELECT * FROM workflow_loop WHERE workstream_id = ? AND parent_loop_id IS ? ORDER BY iteration_seq ASC LIMIT ?",
      )
      .all(options.workstreamId, options.parentLoopId, limit) as WorkflowLoopRecord[]
  }
  if (options.workstreamId) {
    const rows = db
      .query("SELECT * FROM workflow_loop WHERE workstream_id = ? LIMIT ?")
      .all(options.workstreamId, limit) as WorkflowLoopRecord[]
    rows.sort((a, b) => a.depth - b.depth || a.iteration_seq - b.iteration_seq || a.started_at - b.started_at)
    return options.rootLoopId ? rows.filter((r) => r.root_loop_id === options.rootLoopId) : rows
  }
  if (options.exitGateStatus) {
    return db
      .query(
        "SELECT * FROM workflow_loop WHERE project_id = ? AND exit_gate_status = ? ORDER BY started_at DESC LIMIT ?",
      )
      .all(options.projectId, options.exitGateStatus, limit) as WorkflowLoopRecord[]
  }
  if (options.orchestrationPattern && options.loopKind) {
    const rows = db
      .query(
        "SELECT * FROM workflow_loop WHERE project_id = ? AND orchestration_pattern = ? AND loop_kind = ? LIMIT ?",
      )
      .all(options.projectId, options.orchestrationPattern, options.loopKind, limit) as WorkflowLoopRecord[]
    rows.sort((a, b) => b.started_at - a.started_at)
    return rows
  }
  if (options.orchestrationPattern) {
    const rows = db
      .query("SELECT * FROM workflow_loop WHERE project_id = ? AND orchestration_pattern = ? LIMIT ?")
      .all(options.projectId, options.orchestrationPattern, limit) as WorkflowLoopRecord[]
    rows.sort((a, b) => b.started_at - a.started_at)
    return rows
  }
  const rows = db
    .query("SELECT * FROM workflow_loop WHERE project_id = ? LIMIT ?")
    .all(options.projectId, limit) as WorkflowLoopRecord[]
  rows.sort((a, b) => b.started_at - a.started_at || a.iteration_seq - b.iteration_seq)
  return options.rootLoopId ? rows.filter((r) => r.root_loop_id === options.rootLoopId) : rows
}

export function queryWorkflowLoopSuccessors(db: Database, precedingLoopId: string): WorkflowLoopRecord[] {
  return db
    .query("SELECT * FROM workflow_loop WHERE preceding_loop_id = ?")
    .all(precedingLoopId) as WorkflowLoopRecord[]
}

export function getTurnAnchorById(db: Database, turnId: string): TurnAnchorRecord | null {
  return (
    (db.query("SELECT * FROM turn_anchor WHERE turn_id = ?").get(turnId) as TurnAnchorRecord | null) ?? null
  )
}

export function queryTurnAnchorsIndexed(
  db: Database,
  options: {
    readonly projectId?: string
    readonly runId?: string
    readonly pivotKind?: TurnAnchorRecord["pivot_kind"]
    readonly limit?: number
  },
): TurnAnchorRecord[] {
  const limit = Math.max(1, Math.min(500, Math.trunc(options.limit ?? 100)))
  if (options.runId) {
    return db
      .query("SELECT * FROM turn_anchor WHERE run_id = ? ORDER BY turn_seq ASC LIMIT ?")
      .all(options.runId, limit) as TurnAnchorRecord[]
  }
  if (options.projectId && options.pivotKind) {
    return db
      .query(
        "SELECT * FROM turn_anchor WHERE project_id = ? AND pivot_kind = ? ORDER BY started_at DESC LIMIT ?",
      )
      .all(options.projectId, options.pivotKind, limit) as TurnAnchorRecord[]
  }
  if (options.projectId) {
    const rows = db
      .query("SELECT * FROM turn_anchor WHERE project_id = ? LIMIT ?")
      .all(options.projectId, limit) as TurnAnchorRecord[]
    rows.sort((a, b) => b.started_at - a.started_at || a.turn_seq - b.turn_seq)
    return rows
  }
  return []
}

export function getTaskDispatchById(db: Database, dispatchId: string): TaskDispatchRecord | null {
  return (
    (db
      .query("SELECT * FROM task_dispatch WHERE dispatch_id = ?")
      .get(dispatchId) as TaskDispatchRecord | null) ?? null
  )
}

export function queryTaskDispatchesIndexed(
  db: Database,
  options: {
    readonly projectId?: string
    readonly parentRunId?: string
    readonly childRunId?: string
    readonly workflowLoopId?: string
    readonly limit?: number
  },
): TaskDispatchRecord[] {
  const limit = Math.max(1, Math.min(500, Math.trunc(options.limit ?? 100)))
  if (options.parentRunId) {
    return db
      .query("SELECT * FROM task_dispatch WHERE parent_run_id = ? ORDER BY turn_seq ASC LIMIT ?")
      .all(options.parentRunId, limit) as TaskDispatchRecord[]
  }
  if (options.childRunId) {
    return db
      .query("SELECT * FROM task_dispatch WHERE child_run_id = ? LIMIT ?")
      .all(options.childRunId, limit) as TaskDispatchRecord[]
  }
  if (options.workflowLoopId) {
    return db
      .query("SELECT * FROM task_dispatch WHERE workflow_loop_id = ? ORDER BY started_at ASC LIMIT ?")
      .all(options.workflowLoopId, limit) as TaskDispatchRecord[]
  }
  if (options.projectId) {
    const rows = db
      .query(
        `SELECT td.* FROM execution_run er
         JOIN task_dispatch td ON td.parent_run_id = er.run_id
         WHERE er.project_id = ?
         ORDER BY er.last_event_at DESC
         LIMIT ?`,
      )
      .all(options.projectId, limit) as TaskDispatchRecord[]
    rows.sort((a, b) => b.started_at - a.started_at || a.turn_seq - b.turn_seq)
    return rows
  }
  return []
}

export function getHandoffBundleById(db: Database, handoffId: string): HandoffBundleRecord | null {
  return (
    (db
      .query("SELECT * FROM handoff_bundle WHERE handoff_id = ?")
      .get(handoffId) as HandoffBundleRecord | null) ?? null
  )
}

export function queryHandoffBundlesIndexed(
  db: Database,
  options: {
    readonly projectId?: string
    readonly workstreamId?: string
    readonly deliveryStatus?: HandoffBundleRecord["delivery_status"]
    readonly limit?: number
  },
): HandoffBundleRecord[] {
  const limit = Math.max(1, Math.min(500, Math.trunc(options.limit ?? 100)))
  const rows = options.workstreamId
    ? (db
        .query("SELECT * FROM handoff_bundle WHERE workstream_id = ? ORDER BY created_at DESC LIMIT ?")
        .all(options.workstreamId, limit) as HandoffBundleRecord[])
    : options.projectId
      ? (db
          .query("SELECT * FROM handoff_bundle WHERE project_id = ? ORDER BY created_at DESC LIMIT ?")
          .all(options.projectId, limit) as HandoffBundleRecord[])
      : []
  return options.deliveryStatus
    ? rows.filter((r) => r.delivery_status === options.deliveryStatus)
    : rows
}

export function queryEcosystemEdgesByDirection(
  db: Database,
  options: {
    readonly srcId?: string
    readonly dstId?: string
    readonly edgeKind?: string
    readonly edgeKinds?: readonly string[]
    readonly activeOnly?: boolean
    readonly limit?: number
  },
): EcosystemEdgeRecord[] {
  const limit = Math.max(1, Math.min(1000, Math.trunc(options.limit ?? 200)))
  const activeClause = options.activeOnly !== false ? " AND valid_to IS NULL" : ""
  const kindFilter = options.edgeKinds && options.edgeKinds.length > 0 ? new Set(options.edgeKinds) : null

  if (options.srcId) {
    const sql = options.edgeKind
      ? `SELECT * FROM ecosystem_edge WHERE src_id = ?${activeClause} AND edge_kind = ? LIMIT ?`
      : `SELECT * FROM ecosystem_edge WHERE src_id = ?${activeClause} LIMIT ?`
    const rows = (
      options.edgeKind
        ? db.query(sql).all(options.srcId, options.edgeKind, limit)
        : db.query(sql).all(options.srcId, limit)
    ) as EcosystemEdgeRecord[]
    return kindFilter ? rows.filter((r) => kindFilter.has(r.edge_kind)) : rows
  }
  if (options.dstId) {
    const sql = options.edgeKind
      ? `SELECT * FROM ecosystem_edge WHERE dst_id = ?${activeClause} AND edge_kind = ? LIMIT ?`
      : `SELECT * FROM ecosystem_edge WHERE dst_id = ?${activeClause} LIMIT ?`
    const rows = (
      options.edgeKind
        ? db.query(sql).all(options.dstId, options.edgeKind, limit)
        : db.query(sql).all(options.dstId, limit)
    ) as EcosystemEdgeRecord[]
    return kindFilter ? rows.filter((r) => kindFilter.has(r.edge_kind)) : rows
  }
  return []
}

export function queryClassificationTagsByEntity(
  db: Database,
  entityKind: string,
  entityId: string,
  activeOnly = true,
): ClassificationTagRecord[] {
  return queryClassificationTags(db, { entityKind, entityId, activeOnly })
}

export function queryClassificationTagsByFacet(
  db: Database,
  projectId: string,
  namespace: ClassificationTagNamespace,
  value?: string,
  activeOnly = true,
): ClassificationTagRecord[] {
  return queryClassificationTags(db, { projectId, namespace, value, activeOnly })
}

const LAYER2_HOT_QUERIES: ReadonlyArray<{ readonly name: string; readonly sql: string }> = [
  { name: "workstream_by_id", sql: "SELECT * FROM workstream WHERE workstream_id = 'ws_1'" },
  { name: "workstream_by_slug", sql: "SELECT * FROM workstream WHERE project_id = 'p' AND slug = 's'" },
  {
    name: "workstream_by_status",
    sql: "SELECT * FROM workstream WHERE project_id = 'p' AND status = 'active' ORDER BY last_active_at DESC LIMIT 20",
  },
  {
    name: "workstream_by_parent",
    sql: "SELECT * FROM workstream WHERE parent_workstream_id = 'ws_0' ORDER BY last_active_at DESC LIMIT 20",
  },
  {
    name: "workstream_by_updated",
    sql: "SELECT * FROM workstream WHERE project_id = 'p' ORDER BY updated_at DESC LIMIT 20",
  },
  { name: "workflow_loop_by_id", sql: "SELECT * FROM workflow_loop WHERE workflow_loop_id = 'loop_1'" },
  {
    name: "workflow_loop_tree",
    sql: "SELECT * FROM workflow_loop WHERE workstream_id = 'ws_1' AND parent_loop_id IS NULL ORDER BY iteration_seq ASC LIMIT 20",
  },
  {
    name: "workflow_loop_preceding",
    sql: "SELECT * FROM workflow_loop WHERE preceding_loop_id = 'loop_0'",
  },
  {
    name: "workflow_loop_gate",
    sql: "SELECT * FROM workflow_loop WHERE project_id = 'p' AND exit_gate_status = 'open' ORDER BY started_at DESC LIMIT 20",
  },
  {
    name: "workflow_loop_pattern",
    sql: "SELECT * FROM workflow_loop WHERE project_id = 'p' AND orchestration_pattern = 'swarm' AND loop_kind = 'tdd' LIMIT 20",
  },
  { name: "turn_anchor_by_id", sql: "SELECT * FROM turn_anchor WHERE turn_id = 'turn_1'" },
  {
    name: "turn_anchor_run_seq",
    sql: "SELECT * FROM turn_anchor WHERE run_id = 'r_1' ORDER BY turn_seq ASC LIMIT 20",
  },
  {
    name: "turn_anchor_pivot",
    sql: "SELECT * FROM turn_anchor WHERE project_id = 'p' AND pivot_kind = 'reject' ORDER BY started_at DESC LIMIT 20",
  },
  { name: "task_dispatch_by_id", sql: "SELECT * FROM task_dispatch WHERE dispatch_id = 'td_1'" },
  {
    name: "task_dispatch_parent",
    sql: "SELECT * FROM task_dispatch WHERE parent_run_id = 'r_1' ORDER BY turn_seq ASC LIMIT 20",
  },
  {
    name: "task_dispatch_loop",
    sql: "SELECT * FROM task_dispatch WHERE workflow_loop_id = 'loop_1' ORDER BY started_at ASC LIMIT 20",
  },
  {
    name: "task_dispatch_child",
    sql: "SELECT * FROM task_dispatch WHERE child_run_id = 'r_2' LIMIT 20",
  },
  {
    name: "task_dispatch_project_join",
    sql: "SELECT td.* FROM execution_run er JOIN task_dispatch td ON td.parent_run_id = er.run_id WHERE er.project_id = 'p' ORDER BY er.last_event_at DESC LIMIT 20",
  },
  { name: "handoff_bundle_by_id", sql: "SELECT * FROM handoff_bundle WHERE handoff_id = 'ho_1'" },
  {
    name: "handoff_bundle_workstream",
    sql: "SELECT * FROM handoff_bundle WHERE workstream_id = 'ws_1' ORDER BY created_at DESC LIMIT 20",
  },
  {
    name: "handoff_bundle_project",
    sql: "SELECT * FROM handoff_bundle WHERE project_id = 'p' ORDER BY created_at DESC LIMIT 20",
  },
  {
    name: "ecosystem_edge_src",
    sql: "SELECT * FROM ecosystem_edge WHERE src_id = 's' AND valid_to IS NULL AND edge_kind = 'specifies' LIMIT 20",
  },
  {
    name: "ecosystem_edge_dst",
    sql: "SELECT * FROM ecosystem_edge WHERE dst_id = 'd' AND valid_to IS NULL AND edge_kind = 'precedes_loop' LIMIT 20",
  },
  {
    name: "classification_tag_facet",
    sql: "SELECT * FROM classification_tag WHERE project_id = 'p' AND tag_namespace = 'skill' AND tag_value = 'tdd' AND valid_to IS NULL ORDER BY applied_at DESC",
  },
]

export function explainHotLoopQueries(db: Database): QueryPlanCheckResult[] {
  const results: QueryPlanCheckResult[] = []
  for (const q of LAYER2_HOT_QUERIES) {
    const stmt = db.prepare(`EXPLAIN QUERY PLAN ${q.sql}`)
    try {
      const rows = stmt.all() as Array<{ detail?: string }>
      results.push(
        inspectQueryPlanText(
          q.name,
          rows.map((r) => String(r.detail ?? "")),
        ),
      )
    } finally {
      stmt.finalize()
    }
  }
  return results
}
