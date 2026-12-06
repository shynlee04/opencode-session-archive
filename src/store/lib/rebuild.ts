import type { Database } from "bun:sqlite"
import { existsSync, readFileSync, renameSync, rmSync } from "node:fs"
import path from "node:path"
import {
  ValidationError,
  mintDecisionId,
  mintPatternId,
  type CoChangeEdgeRecord,
  type CommitBatchRecord,
  type CompactionEpochRecord,
  type ExecutionRunRecord,
  type ForeignRunLinkRecord,
  type GitFileEventRecord,
  type GraphEdgeRecord,
  type LearnedPatternCategory,
  type LearnedPatternRecord,
  type ModuleNodeRecord,
  type ProjectRecord,
  type RepoDocRecord,
  type RetrospectiveNoteRecord,
  type RetrospectiveNoteScope,
  type RetrospectiveNoteStatus,
  type VerificationReceiptRecord,
  type WorkUnitRecord,
  type WorkingTreeDeltaRecord,
  type WorktreeRecord,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import { EXPECTED_TABLE_COLUMNS, type CanonicalSchemaObject } from "./ddl.ts"
import { upsertFtsEntriesBatch, upsertFtsEntry, type FtsIndexEntry } from "./fts.ts"
import { listTableRowCountsFromDb, type TableRowCountsResult } from "./queries.ts"
import { writeMarkdownViews } from "./views.ts"
import {
  checkpointAndClose,
  ensurePrivateParentDir,
  openControlPlaneStore,
  resolveControlPlaneDbPath,
  resolveHivemindHome,
  runImmediate,
} from "./wal.ts"

const upsertSqlCache = new Map<string, string>()

function getUpsertSql(table: CanonicalSchemaObject, conflictCols: readonly string[]): string {
  const key = `${table}:${conflictCols.join(",")}`
  const cached = upsertSqlCache.get(key)
  if (cached) return cached
  const cols = EXPECTED_TABLE_COLUMNS[table]
  const conflictSet = new Set(conflictCols)
  const placeholders = cols.map(() => "?").join(", ")
  const updates = cols
    .filter((c) => !conflictSet.has(c))
    .map((c) => `${c} = excluded.${c}`)
    .join(", ")
  const sql = `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${placeholders}) ON CONFLICT(${conflictCols.join(", ")}) DO UPDATE SET ${updates}`
  upsertSqlCache.set(key, sql)
  return sql
}

function joinJsonArray(rawJson: string): string {
  try {
    const parsed = JSON.parse(rawJson)
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string").join(" ") : ""
  } catch {
    // intentional: malformed JSON array falls back to empty FTS text
    return ""
  }
}

function joinJsonKeys(rawJson: string): string {
  try {
    const parsed = JSON.parse(rawJson)
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? Object.keys(parsed as Record<string, unknown>).join(" ")
      : ""
  } catch {
    // intentional: malformed JSON object falls back to empty FTS paths
    return ""
  }
}

const UPSERT_PROJECT_SQL = `
INSERT INTO project (project_id, canonical_root, name, git_remote_fp, default_branch, init_stage, last_head_sha, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(project_id) DO UPDATE SET
  canonical_root = excluded.canonical_root,
  name = excluded.name,
  git_remote_fp = excluded.git_remote_fp,
  default_branch = excluded.default_branch,
  init_stage = CASE
    WHEN project.init_stage = 'B_enriched' AND excluded.init_stage = 'A_deterministic' THEN 'B_enriched'
    ELSE excluded.init_stage
  END,
  last_head_sha = excluded.last_head_sha,
  updated_at = excluded.updated_at
`

const UPSERT_MODULE_NODE_SQL = `
INSERT INTO module_node (module_id, project_id, root_path, name, kind, language_primary, manifest_path, entrypoints_json, test_commands_json, owner_hint, loc_approx, source, updated_commit_sha)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(module_id) DO UPDATE SET
  project_id = excluded.project_id,
  root_path = excluded.root_path,
  name = CASE WHEN module_node.source = 'agent_enriched' AND excluded.source = 'deterministic' THEN module_node.name ELSE excluded.name END,
  kind = CASE WHEN module_node.source = 'agent_enriched' AND excluded.source = 'deterministic' THEN module_node.kind ELSE excluded.kind END,
  language_primary = CASE WHEN module_node.source = 'agent_enriched' AND excluded.source = 'deterministic' AND module_node.language_primary != 'unknown' THEN module_node.language_primary ELSE excluded.language_primary END,
  manifest_path = COALESCE(excluded.manifest_path, module_node.manifest_path),
  entrypoints_json = CASE WHEN module_node.source = 'agent_enriched' AND excluded.source = 'deterministic' THEN module_node.entrypoints_json ELSE excluded.entrypoints_json END,
  test_commands_json = CASE WHEN module_node.source = 'agent_enriched' AND excluded.source = 'deterministic' THEN module_node.test_commands_json ELSE excluded.test_commands_json END,
  owner_hint = CASE WHEN module_node.source = 'agent_enriched' AND excluded.source = 'deterministic' THEN module_node.owner_hint ELSE excluded.owner_hint END,
  loc_approx = excluded.loc_approx,
  source = CASE WHEN module_node.source = 'agent_enriched' AND excluded.source = 'deterministic' THEN module_node.source ELSE excluded.source END,
  updated_commit_sha = excluded.updated_commit_sha
`

const UPSERT_EXECUTION_RUN_SQL = `
INSERT INTO execution_run (run_id, project_id, work_unit_id, root_run_id, parent_run_id, supersedes_run_id, depth, harness, driver, mode, role, model_ref, worktree_id, title, status, native_uri, start_head_sha, last_head_sha, step_count, tok_in, tok_cache_read, tok_out, started_at, last_active_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(run_id) DO UPDATE SET
  project_id = excluded.project_id,
  work_unit_id = excluded.work_unit_id,
  root_run_id = CASE
    WHEN excluded.parent_run_id IS NULL AND execution_run.parent_run_id IS NOT NULL THEN execution_run.root_run_id
    ELSE excluded.root_run_id
  END,
  parent_run_id = COALESCE(excluded.parent_run_id, execution_run.parent_run_id),
  supersedes_run_id = COALESCE(excluded.supersedes_run_id, execution_run.supersedes_run_id),
  depth = MAX(execution_run.depth, excluded.depth),
  harness = excluded.harness,
  driver = excluded.driver,
  mode = excluded.mode,
  role = excluded.role,
  model_ref = excluded.model_ref,
  worktree_id = excluded.worktree_id,
  title = excluded.title,
  status = excluded.status,
  native_uri = excluded.native_uri,
  start_head_sha = COALESCE(execution_run.start_head_sha, excluded.start_head_sha),
  last_head_sha = CASE
    WHEN excluded.last_active_at > execution_run.last_active_at AND excluded.last_head_sha IS NOT NULL THEN excluded.last_head_sha
    ELSE COALESCE(execution_run.last_head_sha, excluded.last_head_sha)
  END,
  step_count = excluded.step_count,
  tok_in = excluded.tok_in,
  tok_cache_read = excluded.tok_cache_read,
  tok_out = excluded.tok_out,
  started_at = excluded.started_at,
  last_active_at = excluded.last_active_at
`

export function upsertProject(db: Database, r: ProjectRecord): void {
  runImmediate(db, () => {
    db.query(UPSERT_PROJECT_SQL).run(
      r.project_id, r.canonical_root, r.name, r.git_remote_fp,
      r.default_branch, r.init_stage, r.last_head_sha, r.updated_at,
    )
  })
}

export function upsertWorktree(db: Database, r: WorktreeRecord): void {
  runImmediate(db, () => {
    db.query(getUpsertSql("worktree", ["worktree_id"])).run(
      r.worktree_id, r.project_id, r.path, r.branch, r.head_sha, r.upstream_ref,
      r.ahead_count, r.behind_count, r.material_dirty_count, r.noise_dirty_count, r.tree_digest, r.updated_at,
    )
  })
}

export function upsertModuleNode(db: Database, r: ModuleNodeRecord): void {
  runImmediate(db, () => {
    db.query(UPSERT_MODULE_NODE_SQL).run(
      r.module_id, r.project_id, r.root_path, r.name, r.kind, r.language_primary, r.manifest_path,
      r.entrypoints_json, r.test_commands_json, r.owner_hint, r.loc_approx, r.source, r.updated_commit_sha,
    )
  })
}

export function upsertWorkUnit(db: Database, r: WorkUnitRecord): void {
  runImmediate(db, () => {
    db.query(getUpsertSql("work_unit", ["work_unit_id"])).run(
      r.work_unit_id, r.project_id, r.slug, r.title, r.kind, r.external_ref,
      r.status, r.branch, r.base_commit_sha, r.latest_commit_sha, r.target_modules_json, r.updated_at,
    )
    upsertFtsEntry(db, {
      entityId: r.work_unit_id,
      entityKind: "work_unit",
      projectId: r.project_id,
      title: r.title,
      body: [r.kind, r.status, r.slug, r.external_ref ?? "", r.branch ?? ""].join(" "),
      paths: joinJsonArray(r.target_modules_json),
    })
  })
}

export function upsertGraphEdge(db: Database, r: GraphEdgeRecord): void {
  runImmediate(db, () => {
    db.query(getUpsertSql("graph_edge", ["src_id", "dst_id", "edge_kind"])).run(
      r.src_id, r.dst_id, r.edge_kind, r.weight, r.confidence, r.evidence_ref, r.updated_at,
    )
  })
}

export function upsertExecutionRun(db: Database, r: ExecutionRunRecord): void {
  runImmediate(db, () => {
    db.query(UPSERT_EXECUTION_RUN_SQL).run(
      r.run_id, r.project_id, r.work_unit_id, r.root_run_id, r.parent_run_id, r.supersedes_run_id,
      r.depth, r.harness, r.driver, r.mode, r.role, r.model_ref, r.worktree_id, r.title, r.status, r.native_uri,
      r.start_head_sha, r.last_head_sha, r.step_count, r.tok_in, r.tok_cache_read, r.tok_out,
      r.started_at, r.last_active_at,
    )
    if (r.supersedes_run_id) {
      upsertGraphEdge(db, {
        src_id: r.run_id,
        dst_id: r.supersedes_run_id,
        edge_kind: "supersedes",
        weight: 1.0,
        confidence: 1.0,
        evidence_ref: null,
        updated_at: r.last_active_at,
      })
    }
    upsertFtsEntry(db, {
      entityId: r.run_id,
      entityKind: "execution_run",
      projectId: r.project_id,
      title: r.title || `${r.harness} ${r.mode}`,
      body: [r.harness, r.driver, r.role, r.status, r.model_ref ?? "", r.native_uri].join(" "),
      paths: r.native_uri,
    })
  })
}

export function upsertForeignRunLink(db: Database, r: ForeignRunLinkRecord): void {
  runImmediate(db, () => {
    db.query(getUpsertSql("foreign_run_link", ["host_run_id", "foreign_run_id"])).run(
      r.host_run_id, r.foreign_run_id, r.harness, r.link_kind, r.observed_at,
    )
  })
}

export function upsertCommitBatch(db: Database, r: CommitBatchRecord): void {
  runImmediate(db, () => {
    db.query(getUpsertSql("commit_batch", ["batch_id"])).run(
      r.batch_id, r.project_id, r.work_unit_id, r.commit_sha, r.parent_shas_json, r.tree_sha, r.patch_id,
      r.seq_order, r.sector, r.module_id, r.author_name, r.author_email, r.pr_number, r.trailers_json,
      r.attributed_harness, r.attributed_run_id, r.file_count, r.additions, r.deletions, r.paths_json,
      r.summary, r.is_reachable, r.superseded_by_sha, r.committed_at,
    )
    upsertFtsEntry(db, {
      entityId: r.batch_id,
      entityKind: "commit_batch",
      projectId: r.project_id,
      title: `${r.commit_sha.slice(0, 12)} ${r.summary}`.trim(),
      body: [r.sector, r.attributed_harness, r.author_name, r.summary, r.trailers_json].join(" "),
      paths: joinJsonArray(r.paths_json),
    })
  })
}

export function upsertCommitBatchesBatch(db: Database, records: readonly CommitBatchRecord[]): void {
  if (records.length === 0) return
  runImmediate(db, () => {
    const stmt = db.prepare(getUpsertSql("commit_batch", ["batch_id"]))
    const ftsEntries: FtsIndexEntry[] = []
    try {
      for (const r of records) {
        stmt.run(
          r.batch_id, r.project_id, r.work_unit_id, r.commit_sha, r.parent_shas_json, r.tree_sha, r.patch_id,
          r.seq_order, r.sector, r.module_id, r.author_name, r.author_email, r.pr_number, r.trailers_json,
          r.attributed_harness, r.attributed_run_id, r.file_count, r.additions, r.deletions, r.paths_json,
          r.summary, r.is_reachable, r.superseded_by_sha, r.committed_at,
        )
        ftsEntries.push({
          entityId: r.batch_id,
          entityKind: "commit_batch",
          projectId: r.project_id,
          title: `${r.commit_sha.slice(0, 12)} ${r.summary}`.trim(),
          body: [r.sector, r.attributed_harness, r.author_name, r.summary, r.trailers_json].join(" "),
          paths: joinJsonArray(r.paths_json),
        })
      }
    } finally {
      stmt.finalize()
    }
    upsertFtsEntriesBatch(db, ftsEntries)
  })
}

export function upsertGitFileEvent(db: Database, r: GitFileEventRecord): void {
  runImmediate(db, () => {
    db.query(getUpsertSql("git_file_event", ["project_id", "rel_path", "commit_sha"])).run(
      r.project_id, r.rel_path, r.commit_sha, r.op, r.old_path, r.sector,
      r.module_id, r.additions, r.deletions, r.committed_at,
    )
  })
}

export function upsertGitFileEventsBatch(db: Database, records: readonly GitFileEventRecord[]): void {
  if (records.length === 0) return
  runImmediate(db, () => {
    const stmt = db.prepare(getUpsertSql("git_file_event", ["project_id", "rel_path", "commit_sha"]))
    try {
      for (const r of records) {
        stmt.run(
          r.project_id, r.rel_path, r.commit_sha, r.op, r.old_path, r.sector,
          r.module_id, r.additions, r.deletions, r.committed_at,
        )
      }
    } finally {
      stmt.finalize()
    }
  })
}

export function upsertWorkingTreeDelta(db: Database, r: WorkingTreeDeltaRecord): void {
  runImmediate(db, () => {
    db.query(getUpsertSql("working_tree_delta", ["worktree_id", "rel_path"])).run(
      r.worktree_id, r.rel_path, r.base_head_sha, r.op, r.sector, r.module_id,
      r.materiality, r.attribution_kind, r.attributing_run_id, r.content_sha256, r.updated_at,
    )
  })
}

export function replaceWorkingTreeDeltas(
  db: Database,
  worktreeId: string,
  deltas: readonly WorkingTreeDeltaRecord[],
): void {
  runImmediate(db, () => {
    db.query("DELETE FROM working_tree_delta WHERE worktree_id = ?").run(worktreeId)
    for (const delta of deltas) upsertWorkingTreeDelta(db, delta)
  })
}

export function upsertRepoDoc(db: Database, r: RepoDocRecord): void {
  runImmediate(db, () => {
    db.query(getUpsertSql("repo_doc", ["doc_id"])).run(
      r.doc_id, r.project_id, r.rel_path, r.inferred_kind, r.title, r.headings_json, r.summary_1line,
      r.content_sha256, r.last_commit_sha, r.linked_modules_json, r.freshness_state, r.updated_at,
    )
    upsertFtsEntry(db, {
      entityId: r.doc_id,
      entityKind: "repo_doc",
      projectId: r.project_id,
      title: r.title,
      body: [r.inferred_kind, r.freshness_state, r.summary_1line, joinJsonArray(r.headings_json)].join(" "),
      paths: [r.rel_path, joinJsonArray(r.linked_modules_json)].filter(Boolean).join(" "),
    })
  })
}

export function upsertRepoDocsBatch(db: Database, records: readonly RepoDocRecord[]): void {
  if (records.length === 0) return
  runImmediate(db, () => {
    const stmt = db.prepare(getUpsertSql("repo_doc", ["doc_id"]))
    const ftsEntries: FtsIndexEntry[] = []
    try {
      for (const r of records) {
        stmt.run(
          r.doc_id, r.project_id, r.rel_path, r.inferred_kind, r.title, r.headings_json, r.summary_1line,
          r.content_sha256, r.last_commit_sha, r.linked_modules_json, r.freshness_state, r.updated_at,
        )
        ftsEntries.push({
          entityId: r.doc_id,
          entityKind: "repo_doc",
          projectId: r.project_id,
          title: r.title,
          body: [r.inferred_kind, r.freshness_state, r.summary_1line, joinJsonArray(r.headings_json)].join(" "),
          paths: [r.rel_path, joinJsonArray(r.linked_modules_json)].filter(Boolean).join(" "),
        })
      }
    } finally {
      stmt.finalize()
    }
    upsertFtsEntriesBatch(db, ftsEntries)
  })
}

export function upsertCoChangeEdge(db: Database, r: CoChangeEdgeRecord): void {
  if (!(r.path_a < r.path_b)) {
    throw new ValidationError(
      `cochange_edge requires canonical ordering path_a < path_b (got "${r.path_a}" vs "${r.path_b}")`,
      "path_a",
    )
  }
  runImmediate(db, () => {
    db.query(getUpsertSql("cochange_edge", ["project_id", "path_a", "path_b"])).run(
      r.project_id, r.path_a, r.path_b, r.co_commits, r.prob_a_given_b, r.prob_b_given_a, r.updated_at,
    )
  })
}

export function upsertCoChangeEdgesBatch(db: Database, records: readonly CoChangeEdgeRecord[]): void {
  if (records.length === 0) return
  for (const r of records) {
    if (!(r.path_a < r.path_b)) {
      throw new ValidationError(
        `cochange_edge requires canonical ordering path_a < path_b (got "${r.path_a}" vs "${r.path_b}")`,
        "path_a",
      )
    }
  }
  runImmediate(db, () => {
    const stmt = db.prepare(getUpsertSql("cochange_edge", ["project_id", "path_a", "path_b"]))
    try {
      for (const r of records) {
        stmt.run(
          r.project_id, r.path_a, r.path_b, r.co_commits, r.prob_a_given_b, r.prob_b_given_a, r.updated_at,
        )
      }
    } finally {
      stmt.finalize()
    }
  })
}

export function upsertCompactionEpoch(db: Database, r: CompactionEpochRecord): void {
  runImmediate(db, () => {
    db.query(getUpsertSql("compaction_epoch", ["epoch_id"])).run(
      r.epoch_id, r.run_id, r.project_id, r.seq, r.kind, r.git_head_sha, r.worktree_tree_sha,
      r.summary_md, r.touched_paths_json, r.decisions_json, r.open_blockers_json, r.raw_source_ref, r.created_at,
    )
    upsertFtsEntry(db, {
      entityId: r.epoch_id,
      entityKind: "compaction_epoch",
      projectId: r.project_id,
      title: `Epoch ${r.seq} (${r.kind})`,
      body: [r.summary_md, joinJsonArray(r.decisions_json), joinJsonArray(r.open_blockers_json)].join(" "),
      paths: joinJsonArray(r.touched_paths_json),
    })
  })
}

export function upsertVerificationReceipt(db: Database, r: VerificationReceiptRecord): void {
  runImmediate(db, () => {
    db.query(getUpsertSql("verification_receipt", ["receipt_id"])).run(
      r.receipt_id, r.project_id, r.work_unit_id, r.run_id, r.module_id, r.command, r.exit_code, r.outcome,
      r.git_head_sha, r.dirty_tree_digest, r.covered_paths_sha256_json, r.duration_ms,
      r.error_sig_normalized, r.output_excerpt, r.origin, r.executed_at, r.is_stale,
    )
    upsertFtsEntry(db, {
      entityId: r.receipt_id,
      entityKind: "verification_receipt",
      projectId: r.project_id,
      title: `${r.command} (${r.outcome})`,
      body: [r.outcome, `exit=${r.exit_code}`, r.error_sig_normalized ?? "", r.output_excerpt].join(" "),
      paths: joinJsonKeys(r.covered_paths_sha256_json),
    })
  })
}

export function upsertLearnedPattern(db: Database, r: LearnedPatternRecord): void {
  runImmediate(db, () => {
    db.query(getUpsertSql("learned_pattern", ["pattern_id"])).run(
      r.pattern_id, r.project_id, r.module_id, r.category, r.trigger_glob, r.normalized_sig, r.symptom,
      r.root_cause, r.failing_receipt_id, r.repair_diff_summary, r.repair_commit_sha, r.passing_receipt_id,
      r.fix_rule, r.occurrences, r.last_seen_at,
    )
    upsertFtsEntry(db, {
      entityId: r.pattern_id,
      entityKind: "learned_pattern",
      projectId: r.project_id,
      title: `${r.category}: ${r.symptom}`,
      body: [r.normalized_sig, r.root_cause, r.fix_rule, r.repair_diff_summary].join(" "),
      paths: r.trigger_glob,
    })
  })
}

export function upsertRetrospectiveNote(db: Database, r: RetrospectiveNoteRecord): void {
  if (r.kind === "decision" && !r.retro_id.startsWith("dec_")) {
    throw new ValidationError(`Decision note must use dec_* ID (got "${r.retro_id}")`, "retro_id")
  }
  if (r.kind === "retrospective" && !r.retro_id.startsWith("retro_")) {
    throw new ValidationError(`Retrospective note must use retro_* ID (got "${r.retro_id}")`, "retro_id")
  }
  runImmediate(db, () => {
    db.query(getUpsertSql("retrospective_note", ["retro_id"])).run(
      r.retro_id, r.project_id, r.kind, r.scope, r.target_ref, r.category,
      r.summary, r.evidence_ref, r.status, r.updated_at,
    )
    upsertFtsEntry(db, {
      entityId: r.retro_id,
      entityKind: "retrospective_note",
      projectId: r.project_id,
      title: `${r.kind} (${r.category}): ${r.target_ref}`,
      body: [r.scope, r.status, r.summary, r.evidence_ref].join(" "),
      paths: r.target_ref,
    })
  })
}

export interface RebuildProjectInput {
  readonly project: ProjectRecord
  readonly worktrees?: readonly WorktreeRecord[]
  readonly modules?: readonly ModuleNodeRecord[]
  readonly docs?: readonly RepoDocRecord[]
  readonly workUnits?: readonly WorkUnitRecord[]
  readonly runs?: readonly ExecutionRunRecord[]
  readonly foreignRunLinks?: readonly ForeignRunLinkRecord[]
  readonly commitBatches?: readonly CommitBatchRecord[]
  readonly gitFileEvents?: readonly GitFileEventRecord[]
  readonly workingTreeDeltas?: readonly WorkingTreeDeltaRecord[]
  readonly cochangeEdges?: readonly CoChangeEdgeRecord[]
  readonly compactionEpochs?: readonly CompactionEpochRecord[]
  readonly graphEdges?: readonly GraphEdgeRecord[]
  readonly verificationReceipts?: readonly VerificationReceiptRecord[]
  readonly learnedPatterns?: readonly LearnedPatternRecord[]
  readonly retrospectiveNotes?: readonly RetrospectiveNoteRecord[]
  readonly portableDir?: string
}

export interface RebuildObserverData {
  readonly runs?: readonly ExecutionRunRecord[]
  readonly foreignRunLinks?: readonly ForeignRunLinkRecord[]
  readonly compactionEpochs?: readonly CompactionEpochRecord[]
  readonly graphEdges?: readonly GraphEdgeRecord[]
}

export interface RebuildControlPlaneOptions {
  readonly homeDir?: string
  readonly dbPath?: string
  readonly projects?: readonly RebuildProjectInput[]
  readonly discoverProjects?: () => readonly RebuildProjectInput[]
  readonly observerRows?: RebuildObserverData | (() => RebuildObserverData)
  readonly loadPortable?: boolean
  readonly writeViews?: boolean
  readonly replaceExisting?: boolean
}

export interface RebuildControlPlaneResult {
  readonly dbPath: string
  readonly projectsRebuilt: number
  readonly decisionsRestored: number
  readonly patternsRestored: number
  readonly ftsIndexed: number
  readonly rowCounts: TableRowCountsResult
  readonly viewsWritten: readonly string[]
}

const VALID_SCOPES = new Set<RetrospectiveNoteScope>(["project", "module", "harness"])
const VALID_STATUSES = new Set<RetrospectiveNoteStatus>(["active", "promoted", "superseded", "obsolete"])
const VALID_CATEGORIES = new Set<LearnedPatternCategory>(["pitfall", "build", "test", "contract", "tool_quirk"])

function readPortableDecisions(portableDir: string, project: ProjectRecord): RetrospectiveNoteRecord[] {
  const filePath = path.join(portableDir, "decisions.jsonl")
  if (!existsSync(filePath)) return []
  const out: RetrospectiveNoteRecord[] = []
  for (const line of readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let rawParsed: unknown
    try {
      rawParsed = JSON.parse(trimmed)
    } catch {
      throw new ValidationError(`Invalid JSON line in ${filePath}`, "decisions.jsonl")
    }
    if (!rawParsed || typeof rawParsed !== "object" || Array.isArray(rawParsed)) {
      throw new ValidationError(`Expected JSON object line in ${filePath}`, "decisions.jsonl")
    }
    const parsed = rawParsed as Record<string, unknown>
    const rawId = typeof parsed.retro_id === "string" ? parsed.retro_id : typeof parsed.id === "string" ? parsed.id : ""
    const retroId = rawId.startsWith("dec_") ? rawId : mintDecisionId(sha256Hex(trimmed).slice(0, 12))
    const scope = VALID_SCOPES.has(parsed.scope as RetrospectiveNoteScope)
      ? (parsed.scope as RetrospectiveNoteScope)
      : "project"
    const status = VALID_STATUSES.has(parsed.status as RetrospectiveNoteStatus)
      ? (parsed.status as RetrospectiveNoteStatus)
      : "active"
    out.push({
      retro_id: retroId,
      project_id: project.project_id,
      kind: "decision",
      scope,
      target_ref: typeof parsed.target_ref === "string" ? parsed.target_ref : project.canonical_root,
      category: typeof parsed.category === "string" && parsed.category ? parsed.category : "architecture",
      summary: typeof parsed.summary === "string" ? parsed.summary : String(parsed.title ?? ""),
      evidence_ref: typeof parsed.evidence_ref === "string" ? parsed.evidence_ref : "",
      status,
      updated_at: typeof parsed.updated_at === "number" ? parsed.updated_at : Date.now(),
    })
  }
  return out
}

function readPortablePatterns(portableDir: string, project: ProjectRecord): LearnedPatternRecord[] {
  const filePath = path.join(portableDir, "patterns.jsonl")
  if (!existsSync(filePath)) return []
  const out: LearnedPatternRecord[] = []
  for (const line of readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let rawParsed: unknown
    try {
      rawParsed = JSON.parse(trimmed)
    } catch {
      throw new ValidationError(`Invalid JSON line in ${filePath}`, "patterns.jsonl")
    }
    if (!rawParsed || typeof rawParsed !== "object" || Array.isArray(rawParsed)) {
      throw new ValidationError(`Expected JSON object line in ${filePath}`, "patterns.jsonl")
    }
    const parsed = rawParsed as Record<string, unknown>
    const category = VALID_CATEGORIES.has(parsed.category as LearnedPatternCategory)
      ? (parsed.category as LearnedPatternCategory)
      : "pitfall"
    const rawId =
      typeof parsed.pattern_id === "string" ? parsed.pattern_id : typeof parsed.id === "string" ? parsed.id : ""
    const patternId = rawId.startsWith("pat_") ? rawId : mintPatternId(category, sha256Hex(trimmed).slice(0, 10))
    out.push({
      pattern_id: patternId,
      project_id: project.project_id,
      module_id: typeof parsed.module_id === "string" ? parsed.module_id : null,
      category,
      trigger_glob: typeof parsed.trigger_glob === "string" && parsed.trigger_glob ? parsed.trigger_glob : "**/*",
      normalized_sig: typeof parsed.normalized_sig === "string" ? parsed.normalized_sig : "",
      symptom: typeof parsed.symptom === "string" ? parsed.symptom : "",
      root_cause: typeof parsed.root_cause === "string" ? parsed.root_cause : "",
      failing_receipt_id: typeof parsed.failing_receipt_id === "string" ? parsed.failing_receipt_id : null,
      repair_diff_summary: typeof parsed.repair_diff_summary === "string" ? parsed.repair_diff_summary : "",
      repair_commit_sha: typeof parsed.repair_commit_sha === "string" ? parsed.repair_commit_sha : null,
      passing_receipt_id: typeof parsed.passing_receipt_id === "string" ? parsed.passing_receipt_id : null,
      fix_rule: typeof parsed.fix_rule === "string" ? parsed.fix_rule : "",
      occurrences: typeof parsed.occurrences === "number" ? parsed.occurrences : 1,
      last_seen_at: typeof parsed.last_seen_at === "number" ? parsed.last_seen_at : Date.now(),
    })
  }
  return out
}

function orderRunsTopologically(runs: readonly ExecutionRunRecord[]): ExecutionRunRecord[] {
  const byId = new Map(runs.map((r) => [r.run_id, r]))
  const visited = new Set<string>()
  const visiting = new Set<string>()
  const ordered: ExecutionRunRecord[] = []
  const visit = (run: ExecutionRunRecord) => {
    if (visited.has(run.run_id) || visiting.has(run.run_id)) return
    visiting.add(run.run_id)
    if (run.root_run_id && byId.has(run.root_run_id)) visit(byId.get(run.root_run_id)!)
    if (run.parent_run_id && byId.has(run.parent_run_id)) visit(byId.get(run.parent_run_id)!)
    if (run.supersedes_run_id && byId.has(run.supersedes_run_id)) visit(byId.get(run.supersedes_run_id)!)
    visiting.delete(run.run_id)
    visited.add(run.run_id)
    ordered.push(run)
  }
  for (const run of runs) visit(run)
  return ordered
}

export function rebuildControlPlane(options: RebuildControlPlaneOptions = {}): RebuildControlPlaneResult {
  const homeDir = resolveHivemindHome(options.homeDir)
  const dbPath = options.dbPath
    ? resolveControlPlaneDbPath(options.dbPath)
    : path.join(homeDir, "control-plane.sqlite")
  ensurePrivateParentDir(dbPath)

  if (options.replaceExisting === false && existsSync(dbPath)) {
    throw new ValidationError(`Control-plane database already exists at ${dbPath}`, "dbPath")
  }

  const projectInputs = [
    ...(options.projects ?? []),
    ...(options.discoverProjects ? options.discoverProjects() : []),
  ]
  const observerData =
    typeof options.observerRows === "function" ? options.observerRows() : (options.observerRows ?? {})
  const loadPortable = options.loadPortable !== false
  const tmpDbPath = `${dbPath}.rebuild-${process.pid}-${Date.now()}`

  let decisionsRestored = 0
  let patternsRestored = 0
  const viewsWritten: string[] = []
  let rowCounts: TableRowCountsResult

  const cleanupTmpFiles = () => {
    rmSync(tmpDbPath, { force: true })
    rmSync(`${tmpDbPath}-wal`, { force: true })
    rmSync(`${tmpDbPath}-shm`, { force: true })
  }

  const db = openControlPlaneStore(tmpDbPath)
  let closed = false
  try {
    runImmediate(db, () => {
      const knownProjects = new Set<string>()
      const knownWorktrees = new Set<string>()
      const knownModules = new Set<string>()
      const knownWorkUnits = new Set<string>()
      const knownRuns = new Set<string>()
      const knownReceipts = new Set<string>()

      const allRuns: ExecutionRunRecord[] = [...(observerData.runs ?? [])]
      const allForeignLinks: ForeignRunLinkRecord[] = [...(observerData.foreignRunLinks ?? [])]
      const allEpochs: CompactionEpochRecord[] = [...(observerData.compactionEpochs ?? [])]
      const allGraphEdges: GraphEdgeRecord[] = [...(observerData.graphEdges ?? [])]
      const allReceipts: VerificationReceiptRecord[] = []
      const allPatterns: LearnedPatternRecord[] = []
      const allNotes: RetrospectiveNoteRecord[] = []

      for (const entry of projectInputs) {
        upsertProject(db, entry.project)
        knownProjects.add(entry.project.project_id)
        for (const wt of entry.worktrees ?? []) {
          if (!knownProjects.has(wt.project_id)) continue
          upsertWorktree(db, wt)
          knownWorktrees.add(wt.worktree_id)
        }
        for (const mod of entry.modules ?? []) {
          if (!knownProjects.has(mod.project_id)) continue
          upsertModuleNode(db, mod)
          knownModules.add(mod.module_id)
        }
        for (const wu of entry.workUnits ?? []) {
          if (!knownProjects.has(wu.project_id)) continue
          upsertWorkUnit(db, wu)
          knownWorkUnits.add(wu.work_unit_id)
        }
        if (entry.docs?.length) {
          upsertRepoDocsBatch(
            db,
            entry.docs.filter((d) => knownProjects.has(d.project_id)),
          )
        }
        if (entry.cochangeEdges?.length) {
          upsertCoChangeEdgesBatch(
            db,
            entry.cochangeEdges.filter((e) => knownProjects.has(e.project_id)),
          )
        }

        allRuns.push(...(entry.runs ?? []))
        allForeignLinks.push(...(entry.foreignRunLinks ?? []))
        allEpochs.push(...(entry.compactionEpochs ?? []))
        allGraphEdges.push(...(entry.graphEdges ?? []))
        allReceipts.push(...(entry.verificationReceipts ?? []))

        const portableDir = entry.portableDir ?? path.join(entry.project.canonical_root, ".hivemind")
        const portableDecisions = loadPortable ? readPortableDecisions(portableDir, entry.project) : []
        const portablePatterns = loadPortable ? readPortablePatterns(portableDir, entry.project) : []
        decisionsRestored += portableDecisions.length
        patternsRestored += portablePatterns.length

        allNotes.push(...(entry.retrospectiveNotes ?? []), ...portableDecisions)
        allPatterns.push(...(entry.learnedPatterns ?? []), ...portablePatterns)
      }

      const resolvedRootByRunId = new Map<string, string>()
      for (const rawRun of orderRunsTopologically(allRuns)) {
        if (!knownProjects.has(rawRun.project_id)) continue
        const parentRunId =
          rawRun.parent_run_id && rawRun.parent_run_id !== rawRun.run_id && knownRuns.has(rawRun.parent_run_id)
            ? rawRun.parent_run_id
            : null
        const supersedesRunId =
          rawRun.supersedes_run_id &&
          rawRun.supersedes_run_id !== rawRun.run_id &&
          knownRuns.has(rawRun.supersedes_run_id)
            ? rawRun.supersedes_run_id
            : null
        const resolvedRootRunId =
          rawRun.root_run_id && (rawRun.root_run_id === rawRun.run_id || knownRuns.has(rawRun.root_run_id))
            ? rawRun.root_run_id
            : parentRunId
              ? (resolvedRootByRunId.get(parentRunId) ?? parentRunId)
              : rawRun.run_id
        const sanitizedRun: ExecutionRunRecord = {
          ...rawRun,
          work_unit_id: rawRun.work_unit_id && knownWorkUnits.has(rawRun.work_unit_id) ? rawRun.work_unit_id : null,
          worktree_id: rawRun.worktree_id && knownWorktrees.has(rawRun.worktree_id) ? rawRun.worktree_id : null,
          root_run_id: resolvedRootRunId,
          parent_run_id: parentRunId,
          supersedes_run_id: supersedesRunId,
        }
        upsertExecutionRun(db, sanitizedRun)
        knownRuns.add(sanitizedRun.run_id)
        resolvedRootByRunId.set(sanitizedRun.run_id, resolvedRootRunId)
      }

      for (const link of allForeignLinks) {
        if (!knownRuns.has(link.host_run_id) || !knownRuns.has(link.foreign_run_id)) continue
        upsertForeignRunLink(db, link)
      }

      for (const entry of projectInputs) {
        if (entry.commitBatches?.length) {
          upsertCommitBatchesBatch(
            db,
            entry.commitBatches
              .filter((b) => knownProjects.has(b.project_id))
              .map((b) => ({
                ...b,
                work_unit_id: b.work_unit_id && knownWorkUnits.has(b.work_unit_id) ? b.work_unit_id : null,
                module_id: b.module_id && knownModules.has(b.module_id) ? b.module_id : null,
                attributed_run_id:
                  b.attributed_run_id && knownRuns.has(b.attributed_run_id) ? b.attributed_run_id : null,
              })),
          )
        }
        if (entry.gitFileEvents?.length) {
          upsertGitFileEventsBatch(
            db,
            entry.gitFileEvents
              .filter((ev) => knownProjects.has(ev.project_id))
              .map((ev) => ({
                ...ev,
                module_id: ev.module_id && knownModules.has(ev.module_id) ? ev.module_id : null,
              })),
          )
        }
        for (const delta of entry.workingTreeDeltas ?? []) {
          if (!knownWorktrees.has(delta.worktree_id)) continue
          upsertWorkingTreeDelta(db, {
            ...delta,
            module_id: delta.module_id && knownModules.has(delta.module_id) ? delta.module_id : null,
            attributing_run_id:
              delta.attributing_run_id && knownRuns.has(delta.attributing_run_id) ? delta.attributing_run_id : null,
          })
        }
      }

      for (const ep of allEpochs) {
        if (!knownProjects.has(ep.project_id) || !knownRuns.has(ep.run_id)) continue
        upsertCompactionEpoch(db, ep)
      }
      for (const rcpt of allReceipts) {
        if (!knownProjects.has(rcpt.project_id)) continue
        upsertVerificationReceipt(db, {
          ...rcpt,
          work_unit_id: rcpt.work_unit_id && knownWorkUnits.has(rcpt.work_unit_id) ? rcpt.work_unit_id : null,
          run_id: rcpt.run_id && knownRuns.has(rcpt.run_id) ? rcpt.run_id : null,
          module_id: rcpt.module_id && knownModules.has(rcpt.module_id) ? rcpt.module_id : null,
        })
        knownReceipts.add(rcpt.receipt_id)
      }
      for (const pat of allPatterns) {
        if (!knownProjects.has(pat.project_id)) continue
        upsertLearnedPattern(db, {
          ...pat,
          module_id: pat.module_id && knownModules.has(pat.module_id) ? pat.module_id : null,
          failing_receipt_id:
            pat.failing_receipt_id && knownReceipts.has(pat.failing_receipt_id) ? pat.failing_receipt_id : null,
          passing_receipt_id:
            pat.passing_receipt_id && knownReceipts.has(pat.passing_receipt_id) ? pat.passing_receipt_id : null,
        })
      }
      for (const note of allNotes) {
        if (!knownProjects.has(note.project_id)) continue
        upsertRetrospectiveNote(db, note)
      }
      for (const edge of allGraphEdges) upsertGraphEdge(db, edge)
    })

    rowCounts = listTableRowCountsFromDb(db)
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)")
    db.exec("PRAGMA journal_mode = DELETE")
    db.close(false)
    closed = true
    renameSync(tmpDbPath, dbPath)
    rmSync(`${dbPath}-wal`, { force: true })
    rmSync(`${dbPath}-shm`, { force: true })
    rmSync(`${tmpDbPath}-wal`, { force: true })
    rmSync(`${tmpDbPath}-shm`, { force: true })
  } catch (error) {
    if (!closed) {
      try {
        checkpointAndClose(db)
      } catch {
        // intentional: close temp DB handle before unlinking partial rebuild artifacts
        try {
          db.close(false)
        } catch {
          // intentional: handle may already be closed
        }
      }
    }
    cleanupTmpFiles()
    throw error
  }

  if (options.writeViews !== false) {
    const observerRuns = observerData.runs ?? []
    const observerEpochs = observerData.compactionEpochs ?? []
    const observerLinks = observerData.foreignRunLinks ?? []
    for (const entry of projectInputs) {
      const pid = entry.project.project_id
      const portableDir = entry.portableDir ?? path.join(entry.project.canonical_root, ".hivemind")
      const portableDecisions = loadPortable ? readPortableDecisions(portableDir, entry.project) : []
      const portablePatterns = loadPortable ? readPortablePatterns(portableDir, entry.project) : []
      const allDecisions = [...(entry.retrospectiveNotes ?? []), ...portableDecisions].filter(
        (n) => n.kind === "decision",
      )
      const viewResult = writeMarkdownViews(homeDir, {
        project: entry.project,
        worktrees: entry.worktrees,
        workUnits: entry.workUnits,
        runs: [...(entry.runs ?? []), ...observerRuns.filter((r) => r.project_id === pid)],
        foreignRunLinks: [...(entry.foreignRunLinks ?? []), ...observerLinks],
        epochs: [...(entry.compactionEpochs ?? []), ...observerEpochs.filter((e) => e.project_id === pid)],
        patterns: [...(entry.learnedPatterns ?? []), ...portablePatterns],
        decisions: allDecisions,
        receipts: entry.verificationReceipts,
      })
      viewsWritten.push(...viewResult.filesWritten)
    }
  }

  return {
    dbPath,
    projectsRebuilt: projectInputs.length,
    decisionsRestored,
    patternsRestored,
    ftsIndexed: rowCounts.tables.hivemind_fts,
    rowCounts,
    viewsWritten,
  }
}
