import type { Database } from "bun:sqlite"
import {
  clampLifecycleSpan,
  normalizeRepoPath,
  type ConflictVerdict,
  type MultiFactorStalenessVerdict,
  type WorkUnitRecord,
} from "../../core/index.ts"
import { deleteFtsEntry, truncateUtf8ToBytes, upsertFtsEntry, type FtsEntityKind } from "./fts.ts"
import type {
  HandoffBundleRecord,
  TaskDispatchRecord,
  TurnAnchorRecord,
  WorkflowLoopRecord,
  WorkstreamRecord,
} from "./queries-artifacts.ts"
import {
  getUpsertSqlForTable,
  joinJsonArrayText,
  upsertE4FtsEntriesBatch,
  type E4FtsEntityKind,
} from "./rebuild-atlas.ts"
import { runImmediate } from "./wal.ts"

const MAX_DRAWER_BODY_BYTES = 2048

function buildWorkstreamFtsEntry(r: WorkstreamRecord) {
  return {
    entityId: r.workstream_id,
    entityKind: "workstream" as E4FtsEntityKind,
    projectId: r.project_id,
    title: r.title,
    body: truncateUtf8ToBytes(
      [
        r.kind,
        r.current_stage,
        r.status,
        r.slug,
        r.external_ref ?? "",
        r.branch ?? "",
        r.staleness_verdict,
        r.conflict_state,
      ]
        .filter(Boolean)
        .join(" "),
      MAX_DRAWER_BODY_BYTES,
    ),
    paths: joinJsonArrayText(r.target_modules_json),
  }
}

function buildWorkflowLoopFtsEntry(r: WorkflowLoopRecord) {
  return {
    entityId: r.workflow_loop_id,
    entityKind: "workflow_loop" as E4FtsEntityKind,
    projectId: r.project_id,
    title: `${r.loop_kind} (${r.orchestration_pattern}) #${r.iteration_seq}`,
    body: truncateUtf8ToBytes(
      [
        r.intent_class,
        r.stage,
        r.primary_actor_role,
        r.preflight_gate_status,
        r.exit_gate_status,
        r.staleness_verdict,
        r.conflict_state,
        r.next_continuation_target ?? "",
      ]
        .filter(Boolean)
        .join(" "),
      MAX_DRAWER_BODY_BYTES,
    ),
    paths: "",
  }
}

function buildTurnAnchorFtsEntry(r: TurnAnchorRecord) {
  return {
    entityId: r.turn_id,
    entityKind: "turn_anchor" as E4FtsEntityKind,
    projectId: r.project_id,
    title: `Turn ${r.turn_seq} (${r.pivot_kind}): ${r.intent_summary.slice(0, 80)}`,
    body: truncateUtf8ToBytes(
      [
        r.intent_class,
        r.intent_summary,
        joinJsonArrayText(r.rejected_claims_json),
        r.assistant_outcome_summary,
      ]
        .filter(Boolean)
        .join(" "),
      MAX_DRAWER_BODY_BYTES,
    ),
    paths: joinJsonArrayText(r.attachment_refs_json),
  }
}

function buildTaskDispatchFtsEntry(r: TaskDispatchRecord) {
  return {
    entityId: r.dispatch_id,
    entityKind: "task_dispatch" as E4FtsEntityKind,
    projectId: r.project_id,
    title: `${r.role}: ${r.task_title}`,
    body: truncateUtf8ToBytes(
      [
        r.task_prompt_anchor,
        r.reported_outcome,
        r.verified_outcome,
        r.model_ref ?? "",
        joinJsonArrayText(r.commit_shas_json),
      ]
        .filter(Boolean)
        .join(" "),
      MAX_DRAWER_BODY_BYTES,
    ),
    paths: [joinJsonArrayText(r.scope_paths_json), r.deliverable_card_path ?? ""].filter(Boolean).join(" "),
  }
}

function buildHandoffBundleFtsEntry(r: HandoffBundleRecord) {
  return {
    entityId: r.handoff_id,
    entityKind: "handoff_bundle" as E4FtsEntityKind,
    projectId: r.project_id,
    title: `Handoff ${r.stage_from} -> ${r.stage_to} (${r.trigger_signal})`,
    body: truncateUtf8ToBytes(
      [r.delivery_status, r.trigger_signal, r.manifest_path, r.git_head_sha].filter(Boolean).join(" "),
      MAX_DRAWER_BODY_BYTES,
    ),
    paths: r.manifest_path,
  }
}

export function upsertWorkstream(db: Database, r: WorkstreamRecord): void {
  upsertWorkstreamsBatch(db, [r])
}

export function upsertWorkstreamsBatch(db: Database, records: readonly WorkstreamRecord[]): void {
  if (records.length === 0) return
  const ordered = orderWorkstreamsTopologically(records)
  runImmediate(db, () => {
    const stmt = db.prepare(getUpsertSqlForTable("workstream", ["workstream_id"]))
    const ftsEntries: ReturnType<typeof buildWorkstreamFtsEntry>[] = []
    try {
      for (const r of ordered) {
        stmt.run(
          r.workstream_id, r.project_id, r.parent_workstream_id, r.slug, r.title, r.kind,
          r.external_ref, r.current_stage, r.status, r.assignment_state,
          r.candidate_workstream_ids_json, r.branch, r.base_commit_sha, r.latest_commit_sha,
          r.target_modules_json, r.staleness_verdict, r.conflict_state,
          r.started_at, r.ended_at, r.duration_ms, r.last_active_at, r.updated_at,
        )
        ftsEntries.push(buildWorkstreamFtsEntry(r))
      }
    } finally {
      stmt.finalize()
    }
    upsertE4FtsEntriesBatch(db, ftsEntries)
  })
}

export function upsertWorkUnit(db: Database, r: WorkUnitRecord): void {
  runImmediate(db, () => {
    db.query(getUpsertSqlForTable("workstream", ["workstream_id"])).run(
      r.work_unit_id, r.project_id, null, r.slug, r.title, r.kind, r.external_ref,
      "intake", r.status, "confirmed", "[]", r.branch, r.base_commit_sha, r.latest_commit_sha,
      r.target_modules_json, "VALID", "NONE", r.updated_at, null, 0, r.updated_at, r.updated_at,
    )
    upsertFtsEntry(db, {
      entityId: r.work_unit_id,
      entityKind: "work_unit",
      projectId: r.project_id,
      title: r.title,
      body: [r.kind, r.status, r.slug, r.external_ref ?? "", r.branch ?? ""].join(" "),
      paths: joinJsonArrayText(r.target_modules_json),
    })
  })
}

export function upsertWorkflowLoop(db: Database, r: WorkflowLoopRecord): void {
  upsertWorkflowLoopsBatch(db, [r])
}

export function upsertWorkflowLoopsBatch(db: Database, records: readonly WorkflowLoopRecord[]): void {
  if (records.length === 0) return
  const ordered = orderWorkflowLoopsTopologically(records)
  runImmediate(db, () => {
    const stmt = db.prepare(getUpsertSqlForTable("workflow_loop", ["workflow_loop_id"]))
    const ftsEntries: ReturnType<typeof buildWorkflowLoopFtsEntry>[] = []
    try {
      for (const r of ordered) {
        stmt.run(
          r.workflow_loop_id, r.parent_loop_id, r.root_loop_id, r.preceding_loop_id, r.depth,
          r.iteration_seq, r.project_id, r.workstream_id, r.primary_run_id, r.loop_kind,
          r.orchestration_pattern, r.intent_class, r.stage, r.primary_actor_role,
          r.preflight_gate_status, r.preflight_evidence_json, r.exit_gate_status,
          r.next_recommended_loop_kind, r.next_continuation_target, r.staleness_verdict,
          r.conflict_state, r.started_at, r.ended_at, r.duration_ms, r.updated_at,
        )
        ftsEntries.push(buildWorkflowLoopFtsEntry(r))
      }
    } finally {
      stmt.finalize()
    }
    upsertE4FtsEntriesBatch(db, ftsEntries)
  })
}

export function upsertTurnAnchor(db: Database, r: TurnAnchorRecord): void {
  upsertTurnAnchorsBatch(db, [r])
}

export function upsertTurnAnchorsBatch(db: Database, records: readonly TurnAnchorRecord[]): void {
  if (records.length === 0) return
  runImmediate(db, () => {
    const stmt = db.prepare(getUpsertSqlForTable("turn_anchor", ["turn_id"]))
    const ftsEntries: ReturnType<typeof buildTurnAnchorFtsEntry>[] = []
    try {
      for (const r of records) {
        stmt.run(
          r.turn_id, r.run_id, r.project_id, r.workflow_loop_id, r.turn_seq, r.pivot_kind,
          r.intent_class, r.intent_summary, r.rejected_claims_json, r.attachment_refs_json,
          r.assistant_outcome_summary, r.started_at, r.ended_at, r.duration_ms,
        )
        ftsEntries.push(buildTurnAnchorFtsEntry(r))
      }
    } finally {
      stmt.finalize()
    }
    upsertE4FtsEntriesBatch(db, ftsEntries)
  })
}

export function upsertTaskDispatch(db: Database, r: TaskDispatchRecord): void {
  upsertTaskDispatchesBatch(db, [r])
}

export function upsertTaskDispatchesBatch(db: Database, records: readonly TaskDispatchRecord[]): void {
  if (records.length === 0) return
  runImmediate(db, () => {
    const stmt = db.prepare(getUpsertSqlForTable("task_dispatch", ["dispatch_id"]))
    const ftsEntries: ReturnType<typeof buildTaskDispatchFtsEntry>[] = []
    try {
      for (const r of records) {
        stmt.run(
          r.dispatch_id, r.project_id, r.parent_run_id, r.turn_seq, r.child_run_id,
          r.workflow_loop_id, r.role, r.model_ref, r.task_title, r.task_prompt_anchor,
          r.scope_paths_json, r.reported_outcome, r.verified_outcome, r.commit_shas_json,
          r.deliverable_card_path, r.started_at, r.ended_at, r.duration_ms,
        )
        ftsEntries.push(buildTaskDispatchFtsEntry(r))
      }
    } finally {
      stmt.finalize()
    }
    upsertE4FtsEntriesBatch(db, ftsEntries)
  })
}

export function upsertHandoffBundle(db: Database, r: HandoffBundleRecord): void {
  upsertHandoffBundlesBatch(db, [r])
}

export function upsertHandoffBundlesBatch(db: Database, records: readonly HandoffBundleRecord[]): void {
  if (records.length === 0) return
  runImmediate(db, () => {
    const stmt = db.prepare(getUpsertSqlForTable("handoff_bundle", ["handoff_id"]))
    const ftsEntries: ReturnType<typeof buildHandoffBundleFtsEntry>[] = []
    try {
      for (const r of records) {
        stmt.run(
          r.handoff_id, r.project_id, r.workstream_id, r.source_run_id, r.target_run_id,
          r.source_loop_id, r.target_loop_id, r.trigger_signal, r.stage_from, r.stage_to,
          r.delivery_status, r.manifest_path, r.attachments_json, r.git_head_sha,
          r.dirty_tree_digest, r.created_at, r.bound_at, r.duration_ms,
        )
        ftsEntries.push(buildHandoffBundleFtsEntry(r))
      }
    } finally {
      stmt.finalize()
    }
    upsertE4FtsEntriesBatch(db, ftsEntries)
  })
}

export function updateWorkstreamStaleness(
  db: Database,
  workstreamId: string,
  stalenessVerdict: MultiFactorStalenessVerdict,
  conflictState: ConflictVerdict,
  updatedAt = Date.now(),
): void {
  runImmediate(db, () => {
    db.query(
      "UPDATE workstream SET staleness_verdict = ?, conflict_state = ?, updated_at = ? WHERE workstream_id = ?",
    ).run(stalenessVerdict, conflictState, updatedAt, workstreamId)
  })
}

export function updateWorkflowLoopStaleness(
  db: Database,
  workflowLoopId: string,
  stalenessVerdict: MultiFactorStalenessVerdict,
  conflictState: ConflictVerdict,
  updatedAt = Date.now(),
): void {
  runImmediate(db, () => {
    db.query(
      "UPDATE workflow_loop SET staleness_verdict = ?, conflict_state = ?, updated_at = ? WHERE workflow_loop_id = ?",
    ).run(stalenessVerdict, conflictState, updatedAt, workflowLoopId)
  })
}

export function updateLivingArtifactStaleness(
  db: Database,
  artifactId: string,
  stalenessVerdict: MultiFactorStalenessVerdict,
  conflictState: ConflictVerdict,
  updatedAt = Date.now(),
): void {
  runImmediate(db, () => {
    db.query(
      "UPDATE living_artifact SET staleness_verdict = ?, conflict_state = ?, updated_at = ? WHERE artifact_id = ?",
    ).run(stalenessVerdict, conflictState, updatedAt, artifactId)
  })
}

export function updateHandoffBundleDelivery(
  db: Database,
  handoffId: string,
  patch: {
    readonly delivery_status: HandoffBundleRecord["delivery_status"]
    readonly target_run_id?: string | null
    readonly target_loop_id?: string | null
    readonly bound_at?: number | null
    readonly duration_ms?: number
  },
): void {
  runImmediate(db, () => {
    db.query(
      `UPDATE handoff_bundle SET
         delivery_status = ?,
         target_run_id = COALESCE(?, target_run_id),
         target_loop_id = COALESCE(?, target_loop_id),
         bound_at = COALESCE(?, bound_at),
         duration_ms = COALESCE(?, duration_ms)
       WHERE handoff_id = ?`,
    ).run(
      patch.delivery_status,
      patch.target_run_id ?? null,
      patch.target_loop_id ?? null,
      patch.bound_at ?? null,
      patch.duration_ms ?? null,
      handoffId,
    )
    const row = db
      .query("SELECT * FROM handoff_bundle WHERE handoff_id = ?")
      .get(handoffId) as HandoffBundleRecord | null
    if (row) {
      upsertE4FtsEntriesBatch(db, [buildHandoffBundleFtsEntry(row)])
    }
  })
}

export interface LivingArtifactWorkstreamBinding {
  readonly artifactId?: string
  readonly relPath?: string
  readonly workstreamId: string
  readonly lastMutatingLoopId?: string | null
}

export interface AutoCloseInactiveWorkstreamsOptions {
  readonly projectId?: string
  readonly inactivityMs?: number
  readonly nowMs?: number
  readonly targetStatus?: "done" | "superseded"
}

export interface AutoCloseInactiveWorkstreamsResult {
  readonly closedCount: number
  readonly closedWorkstreamIds: readonly string[]
}

const DEFAULT_WORKSTREAM_INACTIVITY_MS = 7 * 24 * 60 * 60 * 1000

export function updateLivingArtifactWorkstreamBindings(
  db: Database,
  projectId: string,
  bindings: readonly LivingArtifactWorkstreamBinding[],
  nowMs = Date.now(),
): number {
  if (bindings.length === 0) return 0
  let updated = 0
  runImmediate(db, () => {
    const validWs = new Set(
      (db.query("SELECT workstream_id FROM workstream WHERE project_id = ?").all(projectId) as Array<{ workstream_id: string }>).map(
        (r) => r.workstream_id,
      ),
    )
    const validLoops = new Set(
      (db.query("SELECT workflow_loop_id FROM workflow_loop WHERE project_id = ?").all(projectId) as Array<{ workflow_loop_id: string }>).map(
        (r) => r.workflow_loop_id,
      ),
    )
    const byIdStmt = db.prepare(
      `UPDATE living_artifact
       SET workstream_id = ?,
           last_mutating_loop_id = COALESCE(?, last_mutating_loop_id),
           updated_at = ?
       WHERE project_id = ? AND artifact_id = ?
         AND (workstream_id IS NOT ? OR (? IS NOT NULL AND last_mutating_loop_id IS NOT ?))`,
    )
    const byPathStmt = db.prepare(
      `UPDATE living_artifact
       SET workstream_id = ?,
           last_mutating_loop_id = COALESCE(?, last_mutating_loop_id),
           updated_at = ?
       WHERE project_id = ? AND rel_path = ?
         AND (workstream_id IS NOT ? OR (? IS NOT NULL AND last_mutating_loop_id IS NOT ?))`,
    )
    try {
      for (const b of bindings) {
        if (!validWs.has(b.workstreamId)) continue
        const loopId = b.lastMutatingLoopId && validLoops.has(b.lastMutatingLoopId) ? b.lastMutatingLoopId : null
        if (b.artifactId?.trim()) {
          const res = byIdStmt.run(b.workstreamId, loopId, nowMs, projectId, b.artifactId.trim(), b.workstreamId, loopId, loopId)
          updated += Number(res.changes ?? 0)
        } else if (b.relPath?.trim()) {
          const normPath = normalizeRepoPath(b.relPath)
          if (!normPath) continue
          const res = byPathStmt.run(b.workstreamId, loopId, nowMs, projectId, normPath, b.workstreamId, loopId, loopId)
          updated += Number(res.changes ?? 0)
        }
      }
    } finally {
      byIdStmt.finalize()
      byPathStmt.finalize()
    }
  })
  return updated
}

export function autoCloseInactiveWorkstreams(
  db: Database,
  options: AutoCloseInactiveWorkstreamsOptions = {},
): AutoCloseInactiveWorkstreamsResult {
  const nowMs = options.nowMs ?? Date.now()
  const inactivityMs = Math.max(0, Math.trunc(options.inactivityMs ?? DEFAULT_WORKSTREAM_INACTIVITY_MS))
  const cutoffMs = nowMs - inactivityMs
  const targetStatus = options.targetStatus === "superseded" ? "superseded" : "done"
  const closedWorkstreamIds: string[] = []

  runImmediate(db, () => {
    const projectFilter = options.projectId?.trim() ? "AND ws.project_id = ?" : ""
    const params: Array<string | number> = [cutoffMs]
    if (options.projectId?.trim()) params.push(options.projectId.trim())
    const staleRows = db
      .query(
        `SELECT ws.* FROM workstream ws
         WHERE ws.status IN ('discovered', 'active')
           AND ws.last_active_at <= ?
           ${projectFilter}
           AND NOT EXISTS (
             SELECT 1 FROM execution_run er
             WHERE er.workstream_id = ws.workstream_id
               AND er.status IN ('running', 'waiting_human', 'compacting')
           )`,
      )
      .all(...params) as WorkstreamRecord[]

    if (staleRows.length === 0) return
    const updStmt = db.prepare(
      `UPDATE workstream
       SET status = ?,
           current_stage = 'closed',
           started_at = ?,
           ended_at = ?,
           duration_ms = ?,
           updated_at = ?
       WHERE workstream_id = ?`,
    )
    const ftsEntries: ReturnType<typeof buildWorkstreamFtsEntry>[] = []
    try {
      for (const ws of staleRows) {
        const fallbackMs = ws.last_active_at > 0 ? ws.last_active_at : nowMs
        const span = clampLifecycleSpan({
          startedAt: ws.started_at,
          endedAt: ws.ended_at ?? fallbackMs,
          fallbackMs,
          nowMs,
        })
        const closedEndedAt = span.endedAt ?? fallbackMs
        updStmt.run(targetStatus, span.startedAt, closedEndedAt, span.durationMs, nowMs, ws.workstream_id)
        closedWorkstreamIds.push(ws.workstream_id)
        ftsEntries.push(
          buildWorkstreamFtsEntry({
            ...ws,
            status: targetStatus,
            current_stage: "closed",
            started_at: span.startedAt,
            ended_at: closedEndedAt,
            duration_ms: span.durationMs,
            updated_at: nowMs,
          }),
        )
      }
    } finally {
      updStmt.finalize()
    }
    upsertE4FtsEntriesBatch(db, ftsEntries)
  })

  return { closedCount: closedWorkstreamIds.length, closedWorkstreamIds }
}

export function deleteWorkstream(db: Database, workstreamId: string): void {
  runImmediate(db, () => {
    db.query("DELETE FROM workstream WHERE workstream_id = ?").run(workstreamId)
    deleteFtsEntry(db, workstreamId, "workstream" as FtsEntityKind)
    deleteFtsEntry(db, workstreamId, "work_unit")
  })
}

export function deleteWorkflowLoop(db: Database, workflowLoopId: string): void {
  runImmediate(db, () => {
    db.query("DELETE FROM workflow_loop WHERE workflow_loop_id = ?").run(workflowLoopId)
    deleteFtsEntry(db, workflowLoopId, "workflow_loop" as FtsEntityKind)
  })
}

export function orderWorkstreamsTopologically(workstreams: readonly WorkstreamRecord[]): WorkstreamRecord[] {
  const byId = new Map(workstreams.map((w) => [w.workstream_id, w]))
  const visited = new Set<string>()
  const visiting = new Set<string>()
  const ordered: WorkstreamRecord[] = []
  const visit = (ws: WorkstreamRecord) => {
    if (visited.has(ws.workstream_id) || visiting.has(ws.workstream_id)) return
    visiting.add(ws.workstream_id)
    if (ws.parent_workstream_id && byId.has(ws.parent_workstream_id)) {
      visit(byId.get(ws.parent_workstream_id)!)
    }
    visiting.delete(ws.workstream_id)
    visited.add(ws.workstream_id)
    ordered.push(ws)
  }
  for (const ws of workstreams) visit(ws)
  return ordered
}

export function orderWorkflowLoopsTopologically(loops: readonly WorkflowLoopRecord[]): WorkflowLoopRecord[] {
  const byId = new Map(loops.map((l) => [l.workflow_loop_id, l]))
  const visited = new Set<string>()
  const visiting = new Set<string>()
  const ordered: WorkflowLoopRecord[] = []
  const visit = (loop: WorkflowLoopRecord) => {
    if (visited.has(loop.workflow_loop_id) || visiting.has(loop.workflow_loop_id)) return
    visiting.add(loop.workflow_loop_id)
    if (loop.parent_loop_id && byId.has(loop.parent_loop_id)) {
      visit(byId.get(loop.parent_loop_id)!)
    }
    if (loop.preceding_loop_id && byId.has(loop.preceding_loop_id)) {
      visit(byId.get(loop.preceding_loop_id)!)
    }
    visiting.delete(loop.workflow_loop_id)
    visited.add(loop.workflow_loop_id)
    ordered.push(loop)
  }
  for (const loop of loops) visit(loop)
  return ordered
}

export function sanitizeAndInsertWorkstreamsForRebuild(
  db: Database,
  workstreams: readonly WorkstreamRecord[],
  knownProjects: ReadonlySet<string>,
  knownWorkstreams: Set<string>,
): void {
  const validRows: WorkstreamRecord[] = []
  for (const raw of orderWorkstreamsTopologically(workstreams)) {
    if (!knownProjects.has(raw.project_id)) continue
    const parentId =
      raw.parent_workstream_id &&
      raw.parent_workstream_id !== raw.workstream_id &&
      knownWorkstreams.has(raw.parent_workstream_id)
        ? raw.parent_workstream_id
        : null
    validRows.push({ ...raw, parent_workstream_id: parentId })
    knownWorkstreams.add(raw.workstream_id)
  }
  upsertWorkstreamsBatch(db, validRows)
}

export function sanitizeAndInsertWorkflowLoopsForRebuild(
  db: Database,
  loops: readonly WorkflowLoopRecord[],
  knownProjects: ReadonlySet<string>,
  knownWorkstreams: ReadonlySet<string>,
  knownLoops: Set<string>,
): void {
  const validRows: WorkflowLoopRecord[] = []
  for (const raw of orderWorkflowLoopsTopologically(loops)) {
    if (!knownProjects.has(raw.project_id)) continue
    const parentId =
      raw.parent_loop_id && raw.parent_loop_id !== raw.workflow_loop_id && knownLoops.has(raw.parent_loop_id)
        ? raw.parent_loop_id
        : null
    const precedingId =
      raw.preceding_loop_id &&
      raw.preceding_loop_id !== raw.workflow_loop_id &&
      knownLoops.has(raw.preceding_loop_id)
        ? raw.preceding_loop_id
        : null
    const rootLoopId = parentId
      ? (validRows.find((r) => r.workflow_loop_id === parentId)?.root_loop_id ?? parentId)
      : raw.workflow_loop_id
    validRows.push({
      ...raw,
      parent_loop_id: parentId,
      root_loop_id: rootLoopId,
      preceding_loop_id: precedingId,
      workstream_id: raw.workstream_id && knownWorkstreams.has(raw.workstream_id) ? raw.workstream_id : null,
      primary_run_id: null,
    })
    knownLoops.add(raw.workflow_loop_id)
  }
  upsertWorkflowLoopsBatch(db, validRows)
}

export function bindLoopPrimaryRunsAfterRebuild(
  db: Database,
  loops: readonly WorkflowLoopRecord[],
  knownLoops: ReadonlySet<string>,
  knownRuns: ReadonlySet<string>,
): void {
  const stmt = db.prepare("UPDATE workflow_loop SET primary_run_id = ? WHERE workflow_loop_id = ?")
  try {
    for (const loop of loops) {
      if (
        loop.primary_run_id &&
        knownLoops.has(loop.workflow_loop_id) &&
        knownRuns.has(loop.primary_run_id)
      ) {
        stmt.run(loop.primary_run_id, loop.workflow_loop_id)
      }
    }
  } finally {
    stmt.finalize()
  }
}

export function rebuildTurnDispatchHandoffs(
  db: Database,
  entry: {
    readonly turnAnchors?: readonly TurnAnchorRecord[]
    readonly taskDispatches?: readonly TaskDispatchRecord[]
    readonly handoffBundles?: readonly HandoffBundleRecord[]
  },
  knownProjects: ReadonlySet<string>,
  knownWorkstreams: ReadonlySet<string>,
  knownLoops: ReadonlySet<string>,
  knownRuns: ReadonlySet<string>,
): void {
  if (entry.turnAnchors?.length) {
    const validTurns = entry.turnAnchors
      .filter((ta) => knownProjects.has(ta.project_id) && knownRuns.has(ta.run_id))
      .map((ta) => ({
        ...ta,
        workflow_loop_id:
          ta.workflow_loop_id && knownLoops.has(ta.workflow_loop_id) ? ta.workflow_loop_id : null,
      }))
    upsertTurnAnchorsBatch(db, validTurns)
  }
  if (entry.taskDispatches?.length) {
    const validDispatches = entry.taskDispatches
      .filter((td) => knownProjects.has(td.project_id) && knownRuns.has(td.parent_run_id))
      .map((td) => ({
        ...td,
        child_run_id: td.child_run_id && knownRuns.has(td.child_run_id) ? td.child_run_id : null,
        workflow_loop_id:
          td.workflow_loop_id && knownLoops.has(td.workflow_loop_id) ? td.workflow_loop_id : null,
      }))
    upsertTaskDispatchesBatch(db, validDispatches)
  }
  if (entry.handoffBundles?.length) {
    const validHandoffs = entry.handoffBundles
      .filter((hb) => knownProjects.has(hb.project_id) && knownWorkstreams.has(hb.workstream_id))
      .map((hb) => ({
        ...hb,
        source_run_id: hb.source_run_id && knownRuns.has(hb.source_run_id) ? hb.source_run_id : null,
        target_run_id: hb.target_run_id && knownRuns.has(hb.target_run_id) ? hb.target_run_id : null,
        source_loop_id: hb.source_loop_id && knownLoops.has(hb.source_loop_id) ? hb.source_loop_id : null,
        target_loop_id: hb.target_loop_id && knownLoops.has(hb.target_loop_id) ? hb.target_loop_id : null,
      }))
    upsertHandoffBundlesBatch(db, validHandoffs)
  }
}
