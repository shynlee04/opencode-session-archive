import type { Database } from "bun:sqlite"
import {
  CANONICAL_E4_CONTROL_PLANE_OBJECTS,
  CANONICAL_E4_VECTOR_OBJECTS,
  evaluateEcosystemAuditReport,
  inspectQueryPlanText,
  type EcosystemAuditReport,
  type EcosystemAuditStage,
  type EcosystemObjectRuntimeStats,
  type QueryPlanCheckResult,
} from "../../core/index.ts"

const CONTROL_PLANE_HOT_QUERIES: ReadonlyArray<{ readonly name: string; readonly sql: string }> = [
  {
    name: "project_tier_active",
    sql: "SELECT * FROM project WHERE workflow_contract_tier = '0_default' ORDER BY last_active_at DESC LIMIT 20",
  },
  {
    name: "worktree_active_dirty",
    sql: "SELECT * FROM worktree WHERE project_id = 'p' AND valid_to IS NULL ORDER BY material_dirty_count DESC",
  },
  {
    name: "commit_batch_time",
    sql: "SELECT * FROM commit_batch WHERE project_id = 'p' ORDER BY committed_at DESC LIMIT 20",
  },
  {
    name: "commit_batch_order",
    sql: "SELECT * FROM commit_batch WHERE project_id = 'p' ORDER BY seq_order DESC LIMIT 20",
  },
  {
    name: "git_file_event_path",
    sql: "SELECT * FROM git_file_event WHERE project_id = 'p' AND rel_path = 'a' ORDER BY committed_at DESC LIMIT 20",
  },
  {
    name: "working_tree_delta_mat",
    sql: "SELECT * FROM working_tree_delta WHERE worktree_id = 'w' AND materiality = 'material' ORDER BY updated_at DESC",
  },
  {
    name: "module_node_parent",
    sql: "SELECT * FROM module_node WHERE project_id = 'p' AND parent_module_id = 'm'",
  },
  {
    name: "blob_parse_cache_pk",
    sql: "SELECT * FROM blob_parse_cache WHERE blob_sha = 'b' AND extractor_version = 'v1'",
  },
  {
    name: "worktree_file_entry_mod",
    sql: "SELECT * FROM worktree_file_entry WHERE project_id = 'p' AND module_id = 'm' AND valid_to IS NULL",
  },
  {
    name: "cochange_edge_a",
    sql: "SELECT * FROM cochange_edge WHERE project_id = 'p' AND path_a = 'a' ORDER BY prob_b_given_a DESC",
  },
  {
    name: "living_artifact_family",
    sql: "SELECT * FROM living_artifact WHERE project_id = 'p' AND artifact_family = 'ticket' AND lifecycle_status = 'active'",
  },
  {
    name: "living_artifact_parent",
    sql: "SELECT * FROM living_artifact WHERE parent_artifact_id = 'a'",
  },
  {
    name: "workstream_status",
    sql: "SELECT * FROM workstream WHERE project_id = 'p' AND status = 'active' ORDER BY last_active_at DESC",
  },
  {
    name: "workflow_loop_tree",
    sql: "SELECT * FROM workflow_loop WHERE workstream_id = 'w' AND parent_loop_id = 'l' ORDER BY iteration_seq",
  },
  {
    name: "workflow_loop_preceding",
    sql: "SELECT * FROM workflow_loop WHERE preceding_loop_id = 'l'",
  },
  {
    name: "execution_run_status",
    sql: "SELECT * FROM execution_run WHERE project_id = 'p' AND status = 'running' ORDER BY last_event_at DESC",
  },
  {
    name: "foreign_run_link_foreign",
    sql: "SELECT * FROM foreign_run_link WHERE foreign_run_id = 'r'",
  },
  {
    name: "turn_anchor_run_seq",
    sql: "SELECT * FROM turn_anchor WHERE run_id = 'r' ORDER BY turn_seq",
  },
  {
    name: "task_dispatch_parent",
    sql: "SELECT * FROM task_dispatch WHERE parent_run_id = 'r' ORDER BY turn_seq",
  },
  {
    name: "compaction_epoch_project",
    sql: "SELECT * FROM compaction_epoch WHERE project_id = 'p' ORDER BY ended_at DESC LIMIT 20",
  },
  {
    name: "handoff_bundle_ws",
    sql: "SELECT * FROM handoff_bundle WHERE workstream_id = 'w' ORDER BY created_at DESC",
  },
  {
    name: "verification_receipt_lanes",
    sql: "SELECT * FROM verification_receipt WHERE project_id = 'p' AND receipt_scope = 'full_gate' AND freshness_state = 'current' ORDER BY completed_at DESC",
  },
  {
    name: "learned_pattern_module",
    sql: "SELECT * FROM learned_pattern WHERE project_id = 'p' AND module_id = 'm' AND valid_to IS NULL ORDER BY occurrences DESC",
  },
  {
    name: "retrospective_note_active",
    sql: "SELECT * FROM retrospective_note WHERE project_id = 'p' AND kind = 'decision' AND status = 'active' AND valid_to IS NULL",
  },
  {
    name: "ecosystem_edge_src",
    sql: "SELECT * FROM ecosystem_edge WHERE src_id = 's' AND valid_to IS NULL AND edge_kind = 'imports'",
  },
  {
    name: "ecosystem_edge_dst",
    sql: "SELECT * FROM ecosystem_edge WHERE dst_id = 'd' AND valid_to IS NULL AND edge_kind = 'imports'",
  },
  {
    name: "ecosystem_edge_tunnel_src",
    sql: "SELECT * FROM ecosystem_edge WHERE is_tunnel = 1 AND src_project_id = 'p' AND valid_to IS NULL ORDER BY weight DESC",
  },
  {
    name: "ecosystem_edge_tunnel_dst",
    sql: "SELECT * FROM ecosystem_edge WHERE is_tunnel = 1 AND dst_project_id = 'p' AND valid_to IS NULL ORDER BY weight DESC",
  },
  {
    name: "classification_tag_facet",
    sql: "SELECT * FROM classification_tag WHERE project_id = 'p' AND tag_namespace = 'triage_role' AND tag_value = 'ready-for-agent' AND valid_to IS NULL ORDER BY applied_at DESC",
  },
  {
    name: "classification_tag_entity",
    sql: "SELECT * FROM classification_tag WHERE entity_kind = 'living_artifact' AND entity_id = 'a' AND valid_to IS NULL",
  },
]

const VECTOR_HOT_QUERIES: ReadonlyArray<{ readonly name: string; readonly sql: string }> = [
  {
    name: "memory_chunk_room",
    sql: "SELECT chunk_id, vec, scale FROM memory_chunk WHERE wing_project_id = 'p' AND valid_to IS NULL AND room_id = 'r' AND hall = 'code_contracts' AND +embed_model = 'onnx:all-MiniLM-L6-v2-int8'",
  },
  {
    name: "memory_chunk_wing",
    sql: "SELECT chunk_id, vec, scale FROM memory_chunk WHERE wing_project_id = 'p' AND valid_to IS NULL AND hall = 'living_artifacts' AND +embed_model = 'onnx:all-MiniLM-L6-v2-int8'",
  },
  {
    name: "memory_chunk_hall",
    sql: "SELECT chunk_id, vec, scale FROM memory_chunk WHERE valid_to IS NULL AND hall = 'decisions_patterns' AND wing_project_id = 'p' AND +embed_model = 'onnx:all-MiniLM-L6-v2-int8'",
  },
  {
    name: "memory_chunk_embed",
    sql: "SELECT chunk_id FROM memory_chunk WHERE embed_status = 'pending' ORDER BY updated_at",
  },
  {
    name: "memory_chunk_entity",
    sql: "SELECT chunk_id FROM memory_chunk WHERE entity_kind = 'living_artifact' AND entity_id = 'a' ORDER BY chunk_seq",
  },
]

function queryAll<T>(db: Database, sql: string): T[] {
  const stmt = db.prepare(sql)
  try {
    return stmt.all() as T[]
  } finally {
    stmt.finalize()
  }
}

function queryGet<T>(db: Database, sql: string): T | null {
  const stmt = db.prepare(sql)
  try {
    return (stmt.get() as T | null) ?? null
  } finally {
    stmt.finalize()
  }
}

function explainQueries(
  db: Database,
  queries: ReadonlyArray<{ readonly name: string; readonly sql: string }>,
): QueryPlanCheckResult[] {
  const results: QueryPlanCheckResult[] = []
  for (const q of queries) {
    try {
      const rows = queryAll<{ detail?: string }>(db, `EXPLAIN QUERY PLAN ${q.sql}`)
      results.push(
        inspectQueryPlanText(
          q.name,
          rows.map((r) => String(r.detail ?? "")),
        ),
      )
    } catch (error) {
      results.push(
        inspectQueryPlanText(q.name, [`SCAN error: ${(error as Error).message}`]),
      )
    }
  }
  return results
}

function collectForeignKeyViolations(db: Database, label: string): string[] {
  const rows = queryAll<{
    table: string
    rowid: number
    parent: string
    fkid: number
  }>(db, "PRAGMA foreign_key_check")
  return rows.map(
    (r) => `${label}: FK violation in ${r.table} rowid=${r.rowid} -> ${r.parent} (fkid=${r.fkid})`,
  )
}

export function runEcosystemConnectivityCheck(
  db: Database,
  vecDb: Database | null,
  stage: EcosystemAuditStage | "schema_only" = "layer1",
): EcosystemAuditReport {
  const cpObjects = queryAll<{ name: string }>(
    db,
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'hivemind_fts_%' ORDER BY name",
  ).map((r) => r.name)

  const vecObjects = vecDb
    ? queryAll<{ name: string }>(
        vecDb,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      ).map((r) => r.name)
    : []

  const userVersion = Number(
    queryGet<{ user_version?: number }>(db, "PRAGMA user_version")?.user_version ?? 0,
  )
  const autoVacuumMode = Number(
    queryGet<{ auto_vacuum?: number }>(db, "PRAGMA auto_vacuum")?.auto_vacuum ?? 0,
  )

  const foreignKeyViolations = [
    ...collectForeignKeyViolations(db, "control-plane.sqlite"),
    ...(vecDb ? collectForeignKeyViolations(vecDb, "vectors.sqlite") : []),
  ]

  const cpSet = new Set(cpObjects)
  const vecSet = new Set(vecObjects)
  const queryPlans: QueryPlanCheckResult[] = []

  if (CANONICAL_E4_CONTROL_PLANE_OBJECTS.every((name) => cpSet.has(name))) {
    queryPlans.push(...explainQueries(db, CONTROL_PLANE_HOT_QUERIES))
  }
  if (vecDb && CANONICAL_E4_VECTOR_OBJECTS.every((name) => vecSet.has(name))) {
    queryPlans.push(...explainQueries(vecDb, VECTOR_HOT_QUERIES))
  }

  const objectStats: Record<string, EcosystemObjectRuntimeStats> = {}
  for (const name of CANONICAL_E4_CONTROL_PLANE_OBJECTS) {
    if (!cpSet.has(name)) {
      objectStats[name] = { rowCount: 0 }
      continue
    }
    const row = queryGet<{ cnt?: number }>(db, `SELECT COUNT(*) AS cnt FROM "${name}"`)
    objectStats[name] = { rowCount: Number(row?.cnt ?? 0) }
  }
  for (const name of CANONICAL_E4_VECTOR_OBJECTS) {
    if (!vecDb || !vecSet.has(name)) {
      objectStats[name] = { rowCount: 0 }
      continue
    }
    const row = queryGet<{ cnt?: number }>(vecDb, `SELECT COUNT(*) AS cnt FROM "${name}"`)
    objectStats[name] = { rowCount: Number(row?.cnt ?? 0) }
  }

  const tunnelCount = cpSet.has("ecosystem_edge")
    ? Number(
        queryGet<{ cnt?: number }>(
          db,
          "SELECT COUNT(*) AS cnt FROM ecosystem_edge WHERE is_tunnel = 1 AND valid_to IS NULL",
        )?.cnt ?? 0,
      )
    : 0

  return evaluateEcosystemAuditReport(
    {
      controlPlaneObjects: cpObjects,
      vectorObjects: vecObjects,
      foreignKeyViolations,
      queryPlans,
      ...(stage === "schema_only" ? {} : { objectStats }),
      tunnelCount,
      userVersion,
      autoVacuumMode,
    },
    stage === "schema_only" ? "layer1" : stage,
  )
}
