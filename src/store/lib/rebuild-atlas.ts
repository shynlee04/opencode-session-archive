import type { Database } from "bun:sqlite"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import {
  ValidationError,
  mintArtifactId,
  mintDecisionId,
  mintEcosystemEdgeId,
  mintPatternId,
  type ClassificationTagRecord,
  type CoChangeEdgeRecord,
  type CommitBatchRecord,
  type GitFileEventRecord,
  type GraphEdgeRecord,
  type LearnedPatternCategory,
  type LearnedPatternRecord,
  type LivingArtifactFamily,
  type LivingArtifactRecord,
  type ModuleNodeRecord,
  type ProjectRecord,
  type RepoDocRecord,
  type RetrospectiveNoteRecord,
  type RetrospectiveNoteScope,
  type RetrospectiveNoteStatus,
  type WorkingTreeDeltaRecord,
  type WorktreeRecord,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import { EXPECTED_TABLE_COLUMNS, type CanonicalSchemaObject } from "./ddl.ts"
import { upsertFtsEntriesBatch, upsertFtsEntry, type FtsEntityKind, type FtsIndexEntry } from "./fts.ts"
import type { BlobParseCacheRecord, ModuleNodeE4Record, WorktreeFileEntryRecord } from "./queries-atlas.ts"
import type { EcosystemEdgeRecord } from "./queries-artifacts.ts"
import { runImmediate } from "./wal.ts"

const upsertSqlCache = new Map<string, string>()

export function getUpsertSqlForTable(table: CanonicalSchemaObject, conflictCols: readonly string[]): string {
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

export type E4FtsEntityKind =
  | FtsEntityKind
  | "living_artifact"
  | "workstream"
  | "workflow_loop"
  | "turn_anchor"
  | "task_dispatch"
  | "handoff_bundle"
  | "module_node"

export function upsertE4FtsEntry(
  db: Database,
  entry: Omit<FtsIndexEntry, "entityKind"> & { readonly entityKind: E4FtsEntityKind },
): boolean {
  return upsertFtsEntry(db, entry as FtsIndexEntry)
}

export function upsertE4FtsEntriesBatch(
  db: Database,
  entries: ReadonlyArray<Omit<FtsIndexEntry, "entityKind"> & { readonly entityKind: E4FtsEntityKind }>,
): { readonly written: number; readonly skipped: number } {
  return upsertFtsEntriesBatch(db, entries as readonly FtsIndexEntry[])
}

export function joinJsonArrayText(rawJson: string): string {
  try {
    const parsed = JSON.parse(rawJson)
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string").join(" ") : ""
  } catch {
    // intentional: malformed JSON array falls back to empty FTS text
    return ""
  }
}

export type ProjectE4Input = ProjectRecord & {
  readonly workflow_contract_tier?: "0_default" | "1_standardized"
  readonly created_at?: number
  readonly last_indexed_at?: number
  readonly last_index_duration_ms?: number
  readonly last_active_at?: number
}

export type WorktreeE4Input = WorktreeRecord & {
  readonly is_primary?: 0 | 1
  readonly created_at?: number
  readonly removed_at?: number | null
  readonly valid_to?: number | null
  readonly duration_ms?: number
  readonly last_sync_duration_ms?: number
}

export type CommitBatchE4Input = CommitBatchRecord & {
  readonly workstream_id?: string | null
  readonly workflow_loop_id?: string | null
  readonly primary_module_id?: string | null
  readonly attribution_method?: string
  readonly authored_at?: number
  readonly indexed_at?: number
  readonly cycle_duration_ms?: number
}

export type GitFileEventE4Input = GitFileEventRecord & {
  readonly indexed_at?: number
  readonly churn_interval_ms?: number
}

export type WorkingTreeDeltaE4Input = WorkingTreeDeltaRecord & {
  readonly workstream_id?: string | null
  readonly workflow_loop_id?: string | null
  readonly first_dirty_at?: number
  readonly cleared_at?: number | null
  readonly dirty_duration_ms?: number
}

export type CoChangeEdgeE4Input = CoChangeEdgeRecord & {
  readonly first_cochanged_at?: number
  readonly last_cochanged_at?: number
  readonly span_duration_ms?: number
}

const UPSERT_PROJECT_SQL = `
INSERT INTO project (
  project_id, canonical_root, name, git_remote_fp, default_branch, init_stage,
  workflow_contract_tier, last_head_sha, created_at, last_indexed_at,
  last_index_duration_ms, last_active_at, updated_at
)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(project_id) DO UPDATE SET
  canonical_root = excluded.canonical_root,
  name = excluded.name,
  git_remote_fp = excluded.git_remote_fp,
  default_branch = excluded.default_branch,
  init_stage = CASE
    WHEN project.init_stage = 'B_enriched' AND excluded.init_stage = 'A_deterministic' THEN 'B_enriched'
    ELSE excluded.init_stage
  END,
  workflow_contract_tier = CASE
    WHEN project.workflow_contract_tier = '1_standardized' AND excluded.workflow_contract_tier = '0_default' THEN '1_standardized'
    ELSE excluded.workflow_contract_tier
  END,
  last_head_sha = excluded.last_head_sha,
  last_indexed_at = MAX(project.last_indexed_at, excluded.last_indexed_at),
  last_index_duration_ms = excluded.last_index_duration_ms,
  last_active_at = MAX(project.last_active_at, excluded.last_active_at),
  updated_at = excluded.updated_at
`

const UPSERT_MODULE_NODE_SQL = `
INSERT INTO module_node (
  module_id, project_id, parent_module_id, root_path, name, kind, language_primary,
  manifest_path, entrypoints_json, test_commands_json, owner_hint, loc_approx, source,
  contract_fingerprint, updated_commit_sha, valid_from, valid_to, duration_ms,
  last_scan_duration_ms, updated_at
)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(module_id) DO UPDATE SET
  project_id = excluded.project_id,
  parent_module_id = COALESCE(excluded.parent_module_id, module_node.parent_module_id),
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
  contract_fingerprint = COALESCE(excluded.contract_fingerprint, module_node.contract_fingerprint),
  updated_commit_sha = excluded.updated_commit_sha,
  valid_to = excluded.valid_to,
  duration_ms = excluded.duration_ms,
  last_scan_duration_ms = excluded.last_scan_duration_ms,
  updated_at = excluded.updated_at
`

export function upsertProject(db: Database, r: ProjectE4Input): void {
  runImmediate(db, () => {
    db.query(UPSERT_PROJECT_SQL).run(
      r.project_id, r.canonical_root, r.name, r.git_remote_fp, r.default_branch, r.init_stage,
      r.workflow_contract_tier ?? "0_default", r.last_head_sha, r.created_at ?? r.updated_at,
      r.last_indexed_at ?? r.updated_at, r.last_index_duration_ms ?? 0,
      r.last_active_at ?? r.updated_at, r.updated_at,
    )
  })
}

export function upsertWorktree(db: Database, r: WorktreeE4Input): void {
  runImmediate(db, () => {
    db.query(getUpsertSqlForTable("worktree", ["worktree_id"])).run(
      r.worktree_id, r.project_id, r.path, r.branch, r.head_sha, r.upstream_ref,
      r.ahead_count, r.behind_count, r.material_dirty_count, r.noise_dirty_count, r.tree_digest,
      r.is_primary ?? 0, r.created_at ?? r.updated_at, r.removed_at ?? null, r.valid_to ?? null,
      r.duration_ms ?? 0, r.last_sync_duration_ms ?? 0, r.updated_at,
    )
  })
}

export function upsertModuleNode(db: Database, r: ModuleNodeE4Record): void {
  const now = r.updated_at ?? Date.now()
  runImmediate(db, () => {
    db.query(UPSERT_MODULE_NODE_SQL).run(
      r.module_id, r.project_id, r.parent_module_id ?? null, r.root_path, r.name, r.kind,
      r.language_primary, r.manifest_path, r.entrypoints_json, r.test_commands_json, r.owner_hint,
      r.loc_approx, r.source, r.contract_fingerprint ?? null, r.updated_commit_sha,
      r.valid_from ?? now, r.valid_to ?? null, r.duration_ms ?? 0, r.last_scan_duration_ms ?? 0, now,
    )
  })
}

export function upsertBlobParseCache(db: Database, r: BlobParseCacheRecord): void {
  runImmediate(db, () => {
    db.query(getUpsertSqlForTable("blob_parse_cache", ["blob_sha", "extractor_version"])).run(
      r.blob_sha, r.extractor_version, r.language, r.exports_json, r.imports_json,
      r.contract_tokens_json, r.test_targets_json, r.loc_approx, r.indexed_at, r.parse_duration_ms,
    )
  })
}

export function upsertBlobParseCacheBatch(db: Database, records: readonly BlobParseCacheRecord[]): void {
  if (records.length === 0) return
  runImmediate(db, () => {
    const stmt = db.prepare(getUpsertSqlForTable("blob_parse_cache", ["blob_sha", "extractor_version"]))
    try {
      for (const r of records) {
        stmt.run(
          r.blob_sha, r.extractor_version, r.language, r.exports_json, r.imports_json,
          r.contract_tokens_json, r.test_targets_json, r.loc_approx, r.indexed_at, r.parse_duration_ms,
        )
      }
    } finally {
      stmt.finalize()
    }
  })
}

export function upsertWorktreeFileEntry(db: Database, r: WorktreeFileEntryRecord): void {
  runImmediate(db, () => {
    db.query(getUpsertSqlForTable("worktree_file_entry", ["worktree_id", "rel_path"])).run(
      r.worktree_id, r.rel_path, r.project_id, r.blob_sha, r.extractor_version, r.module_id,
      r.sector, r.is_dirty, r.first_observed_at, r.observed_at, r.valid_to, r.duration_ms,
    )
  })
}

export function upsertWorktreeFileEntriesBatch(db: Database, records: readonly WorktreeFileEntryRecord[]): void {
  if (records.length === 0) return
  runImmediate(db, () => {
    const stmt = db.prepare(getUpsertSqlForTable("worktree_file_entry", ["worktree_id", "rel_path"]))
    try {
      for (const r of records) {
        stmt.run(
          r.worktree_id, r.rel_path, r.project_id, r.blob_sha, r.extractor_version, r.module_id,
          r.sector, r.is_dirty, r.first_observed_at, r.observed_at, r.valid_to, r.duration_ms,
        )
      }
    } finally {
      stmt.finalize()
    }
  })
}

export function upsertCommitBatch(db: Database, r: CommitBatchE4Input): void {
  upsertCommitBatchesBatch(db, [r])
}

export function upsertCommitBatchesBatch(db: Database, records: readonly CommitBatchE4Input[]): void {
  if (records.length === 0) return
  runImmediate(db, () => {
    const stmt = db.prepare(getUpsertSqlForTable("commit_batch", ["batch_id"]))
    const ftsEntries: FtsIndexEntry[] = []
    try {
      for (const r of records) {
        const workstreamId = r.workstream_id !== undefined ? r.workstream_id : r.work_unit_id
        const primaryModuleId = r.primary_module_id !== undefined ? r.primary_module_id : r.module_id
        stmt.run(
          r.batch_id, r.project_id, workstreamId, r.workflow_loop_id ?? null, r.commit_sha,
          r.parent_shas_json, r.tree_sha, r.patch_id, r.seq_order, r.sector, primaryModuleId,
          r.author_name, r.author_email, r.pr_number, r.trailers_json,
          r.attribution_method ?? (r.attributed_harness === "external_git" ? "external_git" : "trailer_or_hook"),
          r.attributed_harness, r.attributed_run_id, r.file_count, r.additions, r.deletions,
          r.paths_json, r.summary, r.is_reachable, r.superseded_by_sha,
          r.authored_at ?? r.committed_at, r.committed_at, r.indexed_at ?? r.committed_at,
          r.cycle_duration_ms ?? 0,
        )
        ftsEntries.push({
          entityId: r.batch_id,
          entityKind: "commit_batch",
          projectId: r.project_id,
          title: `${r.commit_sha.slice(0, 12)} ${r.summary}`.trim(),
          body: [r.sector, r.attributed_harness, r.author_name, r.summary, r.trailers_json].join(" "),
          paths: joinJsonArrayText(r.paths_json),
        })
      }
    } finally {
      stmt.finalize()
    }
    upsertFtsEntriesBatch(db, ftsEntries)
  })
}

export function upsertGitFileEvent(db: Database, r: GitFileEventE4Input): void {
  upsertGitFileEventsBatch(db, [r])
}

export function upsertGitFileEventsBatch(db: Database, records: readonly GitFileEventE4Input[]): void {
  if (records.length === 0) return
  runImmediate(db, () => {
    const stmt = db.prepare(getUpsertSqlForTable("git_file_event", ["project_id", "rel_path", "commit_sha"]))
    try {
      for (const r of records) {
        stmt.run(
          r.project_id, r.rel_path, r.commit_sha, r.op, r.old_path, r.sector,
          r.module_id, r.additions, r.deletions, r.committed_at, r.indexed_at ?? r.committed_at,
          r.churn_interval_ms ?? 0,
        )
      }
    } finally {
      stmt.finalize()
    }
  })
}

export function upsertWorkingTreeDelta(db: Database, r: WorkingTreeDeltaE4Input): void {
  runImmediate(db, () => {
    const firstDirtyAt = r.first_dirty_at ?? r.updated_at
    db.query(getUpsertSqlForTable("working_tree_delta", ["worktree_id", "rel_path"])).run(
      r.worktree_id, r.rel_path, r.base_head_sha, r.op, r.sector, r.module_id,
      r.workstream_id ?? null, r.workflow_loop_id ?? null, r.materiality,
      r.attribution_kind, r.attributing_run_id, r.content_sha256,
      firstDirtyAt, r.cleared_at ?? null, r.dirty_duration_ms ?? Math.max(0, r.updated_at - firstDirtyAt),
      r.updated_at,
    )
  })
}

export function replaceWorkingTreeDeltas(
  db: Database,
  worktreeId: string,
  deltas: readonly WorkingTreeDeltaE4Input[],
): void {
  runImmediate(db, () => {
    db.query("DELETE FROM working_tree_delta WHERE worktree_id = ?").run(worktreeId)
    for (const delta of deltas) upsertWorkingTreeDelta(db, delta)
  })
}

export function upsertCoChangeEdge(db: Database, r: CoChangeEdgeE4Input): void {
  upsertCoChangeEdgesBatch(db, [r])
}

export function upsertCoChangeEdgesBatch(db: Database, records: readonly CoChangeEdgeE4Input[]): void {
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
    const stmt = db.prepare(getUpsertSqlForTable("cochange_edge", ["project_id", "path_a", "path_b"]))
    try {
      for (const r of records) {
        const firstAt = r.first_cochanged_at ?? r.updated_at
        const lastAt = r.last_cochanged_at ?? r.updated_at
        stmt.run(
          r.project_id, r.path_a, r.path_b, r.co_commits, r.prob_a_given_b, r.prob_b_given_a,
          firstAt, lastAt, r.span_duration_ms ?? Math.max(0, lastAt - firstAt), r.updated_at,
        )
      }
    } finally {
      stmt.finalize()
    }
  })
}

function assertValidLivingArtifact(r: LivingArtifactRecord): void {
  if ((r.fact_verdict as string) === "NOISE" || (r.artifact_family as string) === "NOISE") {
    throw new ValidationError(`NOISE candidates must not be admitted to living_artifact ("${r.rel_path}")`, "artifact_family")
  }
}

export function upsertLivingArtifact(db: Database, r: LivingArtifactRecord): void {
  assertValidLivingArtifact(r)
  upsertLivingArtifactsBatch(db, [r])
}

export function upsertLivingArtifactsBatch(db: Database, records: readonly LivingArtifactRecord[]): void {
  if (records.length === 0) return
  for (const r of records) assertValidLivingArtifact(r)
  runImmediate(db, () => {
    const stmt = db.prepare(getUpsertSqlForTable("living_artifact", ["artifact_id"]))
    const ftsEntries: Array<Omit<FtsIndexEntry, "entityKind"> & { readonly entityKind: E4FtsEntityKind }> = []
    try {
      for (const r of records) {
        stmt.run(
          r.artifact_id, r.project_id, r.parent_artifact_id, r.owning_module_id, r.workstream_id,
          r.last_mutating_loop_id, r.rel_path, r.artifact_family, r.artifact_subtype, r.title,
          r.lifecycle_status, r.fact_verdict, r.staleness_verdict, r.conflict_state,
          r.covered_digest, r.github_issue_num, r.semantic_hash, r.content_sha256,
          r.checked_at_head_sha, r.created_at, r.updated_at, r.ended_at,
          r.lifecycle_duration_ms, r.last_verified_at,
        )
        ftsEntries.push({
          entityId: r.artifact_id,
          entityKind: "living_artifact",
          projectId: r.project_id,
          title: r.title,
          body: [r.artifact_family, r.artifact_subtype, r.lifecycle_status, r.fact_verdict, r.staleness_verdict].join(" "),
          paths: r.rel_path,
        })
      }
    } finally {
      stmt.finalize()
    }
    upsertE4FtsEntriesBatch(db, ftsEntries)
  })
}

function mapRepoDocKindToFamily(kind: RepoDocRecord["inferred_kind"]): LivingArtifactFamily {
  switch (kind) {
    case "constitution": return "constitution"
    case "architecture":
    case "adr": return "architecture_decision"
    case "spec": return "product_breakdown"
    case "plan": return "execution_plan"
    case "ticket": return "ticket"
    default: return "discovery_research"
  }
}

function mapFreshnessToFactVerdict(f: RepoDocRecord["freshness_state"]): LivingArtifactRecord["fact_verdict"] {
  if (f === "stale") return "CONTRADICTS_CODE"
  if (f === "code_drifted") return "PARTIAL_DRIFT"
  return "GROUNDED"
}

export function upsertRepoDoc(db: Database, r: RepoDocRecord): void {
  upsertRepoDocsBatch(db, [r])
}

export function upsertRepoDocsBatch(db: Database, records: readonly RepoDocRecord[]): void {
  if (records.length === 0) return
  runImmediate(db, () => {
    const stmt = db.prepare(getUpsertSqlForTable("living_artifact", ["artifact_id"]))
    const ftsEntries: FtsIndexEntry[] = []
    try {
      for (const r of records) {
        const artifactId = r.doc_id.startsWith("doc_") || r.doc_id.startsWith("art_")
          ? r.doc_id
          : mintArtifactId(sha256Hex(`${r.project_id}:${r.rel_path}`).slice(0, 12))
        stmt.run(
          artifactId, r.project_id, null, null, null, null, r.rel_path,
          mapRepoDocKindToFamily(r.inferred_kind), r.inferred_kind, r.title, "active",
          mapFreshnessToFactVerdict(r.freshness_state),
          r.freshness_state === "stale" ? "PARTIAL_DRIFT" : "VALID",
          r.freshness_state === "stale" ? "ARTIFACT_CODE_CONTRADICTION" : "NONE",
          null, null, r.content_sha256, r.content_sha256, r.last_commit_sha,
          r.updated_at, r.updated_at, null, 0, r.updated_at,
        )
        ftsEntries.push({
          entityId: artifactId,
          entityKind: "repo_doc",
          projectId: r.project_id,
          title: r.title,
          body: [r.inferred_kind, r.freshness_state, r.summary_1line, joinJsonArrayText(r.headings_json)].join(" "),
          paths: [r.rel_path, joinJsonArrayText(r.linked_modules_json)].filter(Boolean).join(" "),
        })
      }
    } finally {
      stmt.finalize()
    }
    upsertFtsEntriesBatch(db, ftsEntries)
  })
}

export function upsertClassificationTag(db: Database, r: ClassificationTagRecord): void {
  upsertClassificationTagsBatch(db, [r])
}

export function upsertClassificationTagsBatch(db: Database, records: readonly ClassificationTagRecord[]): void {
  if (records.length === 0) return
  runImmediate(db, () => {
    const stmt = db.prepare(
      getUpsertSqlForTable("classification_tag", [
        "entity_kind", "entity_id", "tag_namespace", "tag_value", "applied_at",
      ]),
    )
    try {
      for (const r of records) {
        stmt.run(
          r.project_id, r.entity_kind, r.entity_id, r.tag_namespace,
          r.tag_value, r.source, r.applied_at, r.valid_to, r.duration_ms,
        )
      }
    } finally {
      stmt.finalize()
    }
  })
}

export function upsertEcosystemEdge(
  db: Database,
  r: Omit<EcosystemEdgeRecord, "edge_id"> & { readonly edge_id?: string },
): void {
  upsertEcosystemEdgesBatch(db, [r])
}

export function upsertEcosystemEdgesBatch(
  db: Database,
  records: ReadonlyArray<Omit<EcosystemEdgeRecord, "edge_id"> & { readonly edge_id?: string }>,
): void {
  if (records.length === 0) return
  runImmediate(db, () => {
    const stmt = db.prepare(
      getUpsertSqlForTable("ecosystem_edge", ["src_id", "dst_id", "edge_kind", "valid_from"]),
    )
    try {
      for (const r of records) {
        const edgeId =
          r.edge_id ??
          mintEcosystemEdgeId(sha256Hex(`${r.src_id}\0${r.dst_id}\0${r.edge_kind}\0${r.valid_from}`).slice(0, 12))
        stmt.run(
          edgeId, r.src_id, r.dst_id, r.src_kind, r.dst_kind, r.edge_kind,
          r.src_project_id, r.dst_project_id, r.is_tunnel, r.weight, r.confidence,
          r.evidence_ref, r.superseded_by_id, r.created_at, r.updated_at,
          r.valid_from, r.valid_to, r.duration_ms,
        )
      }
    } finally {
      stmt.finalize()
    }
  })
}

export function upsertGraphEdge(db: Database, r: GraphEdgeRecord): void {
  upsertEcosystemEdge(db, {
    src_id: r.src_id,
    dst_id: r.dst_id,
    src_kind: "unknown",
    dst_kind: "unknown",
    edge_kind: r.edge_kind,
    src_project_id: null,
    dst_project_id: null,
    is_tunnel: 0,
    weight: r.weight,
    confidence: r.confidence,
    evidence_ref: r.evidence_ref,
    superseded_by_id: null,
    created_at: r.updated_at,
    updated_at: r.updated_at,
    valid_from: r.updated_at,
    valid_to: null,
    duration_ms: 0,
  })
}

const VALID_SCOPES = new Set<RetrospectiveNoteScope>(["project", "module", "harness"])
const VALID_STATUSES = new Set<RetrospectiveNoteStatus>(["active", "promoted", "superseded", "obsolete"])
const VALID_CATEGORIES = new Set<LearnedPatternCategory>(["pitfall", "build", "test", "contract", "tool_quirk"])

export function readPortableDecisions(portableDir: string, project: ProjectRecord): RetrospectiveNoteRecord[] {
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

export function readPortablePatterns(portableDir: string, project: ProjectRecord): LearnedPatternRecord[] {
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
