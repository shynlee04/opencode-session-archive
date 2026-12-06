import type { Database } from "bun:sqlite"
import type {
  ChangeSector,
  CoChangeEdgeRecord,
  CommitBatchRecord,
  CompactionEpochRecord,
  ExecutionRunRecord,
  ForeignRunLinkRecord,
  GitFileEventRecord,
  LivingArtifactFamily,
  LivingArtifactRecord,
  ModuleNodeRecord,
  RepoDocFreshness,
  RepoDocKind,
  RepoDocRecord,
  VerificationReceiptRecord,
  WorkUnitKind,
  WorkUnitRecord,
  WorkUnitStatus,
} from "../../core/index.ts"

export interface BlobParseCacheRecord {
  readonly blob_sha: string
  readonly extractor_version: string
  readonly language: string
  readonly exports_json: string
  readonly imports_json: string
  readonly contract_tokens_json: string
  readonly test_targets_json: string
  readonly loc_approx: number
  readonly indexed_at: number
  readonly parse_duration_ms: number
}

export interface WorktreeFileEntryRecord {
  readonly worktree_id: string
  readonly rel_path: string
  readonly project_id: string
  readonly blob_sha: string
  readonly extractor_version: string
  readonly module_id: string | null
  readonly sector: ChangeSector
  readonly is_dirty: 0 | 1
  readonly first_observed_at: number
  readonly observed_at: number
  readonly valid_to: number | null
  readonly duration_ms: number
}

export type ModuleNodeE4Record = ModuleNodeRecord & {
  readonly parent_module_id?: string | null
  readonly contract_fingerprint?: string | null
  readonly valid_from?: number
  readonly valid_to?: number | null
  readonly duration_ms?: number
  readonly last_scan_duration_ms?: number
  readonly updated_at?: number
}

const E3_WU_KINDS = new Set<WorkUnitKind>(["epic", "milestone", "pr", "ticket", "branch_goal", "adhoc"])

export function toCompatWorkUnit(ws: {
  readonly workstream_id: string
  readonly project_id: string
  readonly slug: string
  readonly title: string
  readonly kind: string
  readonly external_ref: string | null
  readonly status: WorkUnitStatus
  readonly branch: string | null
  readonly base_commit_sha: string | null
  readonly latest_commit_sha: string | null
  readonly target_modules_json: string
  readonly updated_at: number
}): WorkUnitRecord {
  return {
    work_unit_id: ws.workstream_id,
    project_id: ws.project_id,
    slug: ws.slug,
    title: ws.title,
    kind: E3_WU_KINDS.has(ws.kind as WorkUnitKind) ? (ws.kind as WorkUnitKind) : "adhoc",
    external_ref: ws.external_ref,
    status: ws.status,
    branch: ws.branch,
    base_commit_sha: ws.base_commit_sha,
    latest_commit_sha: ws.latest_commit_sha,
    target_modules_json: ws.target_modules_json,
    updated_at: ws.updated_at,
  }
}

function mapFamilyToRepoDocKind(family: LivingArtifactFamily, subtype: string): RepoDocKind {
  switch (family) {
    case "constitution":
      return "constitution"
    case "architecture_decision":
      return subtype === "adr" ? "adr" : "architecture"
    case "product_breakdown":
      return "spec"
    case "execution_plan":
      return "plan"
    case "ticket":
      return "ticket"
    case "skeleton":
    case "domain_vocabulary":
    case "discovery_research":
    case "quality_loop_artifact":
      return "notes"
  }
}

function mapFactVerdictToFreshness(verdict: LivingArtifactRecord["fact_verdict"]): RepoDocFreshness {
  if (verdict === "CONTRADICTS_CODE") return "stale"
  if (verdict === "PARTIAL_DRIFT") return "code_drifted"
  return "current"
}

export function toCompatRepoDoc(art: LivingArtifactRecord): RepoDocRecord {
  return {
    doc_id: art.artifact_id,
    project_id: art.project_id,
    rel_path: art.rel_path,
    inferred_kind: mapFamilyToRepoDocKind(art.artifact_family, art.artifact_subtype),
    title: art.title,
    headings_json: "[]",
    summary_1line: art.artifact_subtype || art.title,
    content_sha256: art.content_sha256,
    last_commit_sha: art.checked_at_head_sha,
    linked_modules_json: art.owning_module_id ? JSON.stringify([art.owning_module_id]) : "[]",
    freshness_state: mapFactVerdictToFreshness(art.fact_verdict),
    updated_at: art.updated_at,
  }
}

export function hydrateRunCompat(row: Record<string, unknown>): ExecutionRunRecord {
  const workstreamId = (row.workstream_id as string | null) ?? null
  const createdAt = Number(row.created_at ?? 0)
  const activeStartedAt = Number(row.active_started_at ?? createdAt)
  const lastEventAt = Number(row.last_event_at ?? activeStartedAt)
  const endHeadSha = (row.end_head_sha as string | null) ?? null
  return {
    ...(row as unknown as ExecutionRunRecord),
    work_unit_id: workstreamId,
    last_head_sha: endHeadSha,
    started_at: activeStartedAt || createdAt,
    last_active_at: lastEventAt,
  }
}

export function hydrateForeignLinkCompat(row: Record<string, unknown>): ForeignRunLinkRecord {
  return {
    host_run_id: String(row.host_run_id),
    foreign_run_id: String(row.foreign_run_id),
    harness: String(row.foreign_harness ?? ""),
    link_kind: String(row.bridge_kind ?? "steward_binding"),
    observed_at: Number(row.last_verified_at ?? row.linked_at ?? 0),
  }
}

export function hydrateCommitBatchCompat(row: Record<string, unknown>): CommitBatchRecord {
  return {
    ...(row as unknown as CommitBatchRecord),
    work_unit_id: (row.workstream_id as string | null) ?? null,
    module_id: (row.primary_module_id as string | null) ?? null,
  }
}

export function hydrateEpochCompat(row: Record<string, unknown>): CompactionEpochRecord {
  const endedAt = Number(row.ended_at ?? 0)
  const startedAt = Number(row.started_at ?? 0)
  return {
    ...(row as unknown as CompactionEpochRecord),
    created_at: endedAt || startedAt,
  }
}

export function hydrateReceiptCompat(row: Record<string, unknown>): VerificationReceiptRecord {
  const completedAt = Number(row.completed_at ?? 0)
  return {
    ...(row as unknown as VerificationReceiptRecord),
    work_unit_id: (row.workstream_id as string | null) ?? null,
    executed_at: completedAt,
  }
}

export function queryBlobParseCacheBatch(
  db: Database,
  keys: ReadonlyArray<{ readonly blob_sha: string; readonly extractor_version: string }>,
): Map<string, BlobParseCacheRecord> {
  const out = new Map<string, BlobParseCacheRecord>()
  if (keys.length === 0) return out
  const stmt = db.prepare(
    "SELECT * FROM blob_parse_cache WHERE blob_sha = ? AND extractor_version = ?",
  )
  try {
    for (const k of keys) {
      const row = stmt.get(k.blob_sha, k.extractor_version) as BlobParseCacheRecord | null
      if (row) {
        out.set(`${row.blob_sha}:${row.extractor_version}`, row)
      }
    }
  } finally {
    stmt.finalize()
  }
  return out
}

export function queryWorktreeFileEntries(
  db: Database,
  options: {
    readonly projectId: string
    readonly worktreeId?: string
    readonly moduleId?: string
    readonly activeOnly?: boolean
    readonly limit?: number
  },
): WorktreeFileEntryRecord[] {
  const limit = Math.max(1, Math.min(5000, Math.trunc(options.limit ?? 1000)))
  if (options.worktreeId) {
    if (options.activeOnly !== false) {
      return db
        .query(
          "SELECT * FROM worktree_file_entry WHERE worktree_id = ? AND valid_to IS NULL ORDER BY rel_path ASC LIMIT ?",
        )
        .all(options.worktreeId, limit) as WorktreeFileEntryRecord[]
    }
    return db
      .query("SELECT * FROM worktree_file_entry WHERE worktree_id = ? ORDER BY rel_path ASC LIMIT ?")
      .all(options.worktreeId, limit) as WorktreeFileEntryRecord[]
  }
  if (options.moduleId) {
    return db
      .query(
        "SELECT * FROM worktree_file_entry WHERE project_id = ? AND module_id = ? AND valid_to IS NULL LIMIT ?",
      )
      .all(options.projectId, options.moduleId, limit) as WorktreeFileEntryRecord[]
  }
  return db
    .query(
      "SELECT * FROM worktree_file_entry WHERE project_id = ? AND valid_to IS NULL LIMIT ?",
    )
    .all(options.projectId, limit) as WorktreeFileEntryRecord[]
}

export function queryModuleHierarchy(
  db: Database,
  projectId: string,
  activeOnly = true,
): ModuleNodeE4Record[] {
  if (activeOnly) {
    return db
      .query("SELECT * FROM module_node WHERE project_id = ? AND valid_to IS NULL ORDER BY root_path ASC")
      .all(projectId) as ModuleNodeE4Record[]
  }
  return db
    .query("SELECT * FROM module_node WHERE project_id = ? ORDER BY root_path ASC")
    .all(projectId) as ModuleNodeE4Record[]
}

export function queryCochangeNeighborsForPaths(
  db: Database,
  projectId: string,
  targetPaths: readonly string[],
): CoChangeEdgeRecord[] {
  if (targetPaths.length === 0) return []
  const seen = new Set<string>()
  const out: CoChangeEdgeRecord[] = []
  const stmtA = db.prepare(
    "SELECT * FROM cochange_edge WHERE project_id = ? AND path_a = ? ORDER BY prob_b_given_a DESC",
  )
  const stmtB = db.prepare(
    "SELECT * FROM cochange_edge WHERE project_id = ? AND path_b = ? ORDER BY prob_a_given_b DESC",
  )
  try {
    for (const p of targetPaths) {
      for (const row of stmtA.all(projectId, p) as CoChangeEdgeRecord[]) {
        const key = `${row.path_a}\0${row.path_b}`
        if (!seen.has(key)) {
          seen.add(key)
          out.push(row)
        }
      }
      for (const row of stmtB.all(projectId, p) as CoChangeEdgeRecord[]) {
        const key = `${row.path_a}\0${row.path_b}`
        if (!seen.has(key)) {
          seen.add(key)
          out.push(row)
        }
      }
    }
  } finally {
    stmtA.finalize()
    stmtB.finalize()
  }
  return out
}

export function queryPathCommitHistory(
  db: Database,
  projectId: string,
  relPath: string,
  limit = 20,
): GitFileEventRecord[] {
  const safeLimit = Math.max(1, Math.min(200, Math.trunc(limit)))
  return db
    .query(
      "SELECT * FROM git_file_event WHERE project_id = ? AND rel_path = ? ORDER BY committed_at DESC LIMIT ?",
    )
    .all(projectId, relPath, safeLimit) as GitFileEventRecord[]
}
