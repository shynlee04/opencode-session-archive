import type { Database } from "bun:sqlite"
import { SchemaDriftError } from "../../core/index.ts"

export const CANONICAL_RELATIONAL_TABLES = [
  "project",
  "worktree",
  "module_node",
  "work_unit",
  "execution_run",
  "foreign_run_link",
  "commit_batch",
  "git_file_event",
  "working_tree_delta",
  "repo_doc",
  "cochange_edge",
  "compaction_epoch",
  "graph_edge",
  "verification_receipt",
  "learned_pattern",
  "retrospective_note",
] as const

export const CANONICAL_SCHEMA_OBJECTS = [
  "cochange_edge",
  "commit_batch",
  "compaction_epoch",
  "execution_run",
  "foreign_run_link",
  "git_file_event",
  "graph_edge",
  "hivemind_fts",
  "learned_pattern",
  "module_node",
  "project",
  "repo_doc",
  "retrospective_note",
  "verification_receipt",
  "work_unit",
  "working_tree_delta",
  "worktree",
] as const

export type CanonicalSchemaObject = (typeof CANONICAL_SCHEMA_OBJECTS)[number]

export const EXPECTED_TABLE_COLUMNS: Readonly<Record<CanonicalSchemaObject, readonly string[]>> = {
  project: [
    "project_id",
    "canonical_root",
    "name",
    "git_remote_fp",
    "default_branch",
    "init_stage",
    "last_head_sha",
    "updated_at",
  ],
  worktree: [
    "worktree_id",
    "project_id",
    "path",
    "branch",
    "head_sha",
    "upstream_ref",
    "ahead_count",
    "behind_count",
    "material_dirty_count",
    "noise_dirty_count",
    "tree_digest",
    "updated_at",
  ],
  module_node: [
    "module_id",
    "project_id",
    "root_path",
    "name",
    "kind",
    "language_primary",
    "manifest_path",
    "entrypoints_json",
    "test_commands_json",
    "owner_hint",
    "loc_approx",
    "source",
    "updated_commit_sha",
  ],
  work_unit: [
    "work_unit_id",
    "project_id",
    "slug",
    "title",
    "kind",
    "external_ref",
    "status",
    "branch",
    "base_commit_sha",
    "latest_commit_sha",
    "target_modules_json",
    "updated_at",
  ],
  execution_run: [
    "run_id",
    "project_id",
    "work_unit_id",
    "root_run_id",
    "parent_run_id",
    "supersedes_run_id",
    "depth",
    "harness",
    "driver",
    "mode",
    "role",
    "model_ref",
    "worktree_id",
    "title",
    "status",
    "native_uri",
    "start_head_sha",
    "last_head_sha",
    "step_count",
    "tok_in",
    "tok_cache_read",
    "tok_out",
    "started_at",
    "last_active_at",
  ],
  foreign_run_link: ["host_run_id", "foreign_run_id", "harness", "link_kind", "observed_at"],
  commit_batch: [
    "batch_id",
    "project_id",
    "work_unit_id",
    "commit_sha",
    "parent_shas_json",
    "tree_sha",
    "patch_id",
    "seq_order",
    "sector",
    "module_id",
    "author_name",
    "author_email",
    "pr_number",
    "trailers_json",
    "attributed_harness",
    "attributed_run_id",
    "file_count",
    "additions",
    "deletions",
    "paths_json",
    "summary",
    "is_reachable",
    "superseded_by_sha",
    "committed_at",
  ],
  git_file_event: [
    "project_id",
    "rel_path",
    "commit_sha",
    "op",
    "old_path",
    "sector",
    "module_id",
    "additions",
    "deletions",
    "committed_at",
  ],
  working_tree_delta: [
    "worktree_id",
    "rel_path",
    "base_head_sha",
    "op",
    "sector",
    "module_id",
    "materiality",
    "attribution_kind",
    "attributing_run_id",
    "content_sha256",
    "updated_at",
  ],
  repo_doc: [
    "doc_id",
    "project_id",
    "rel_path",
    "inferred_kind",
    "title",
    "headings_json",
    "summary_1line",
    "content_sha256",
    "last_commit_sha",
    "linked_modules_json",
    "freshness_state",
    "updated_at",
  ],
  cochange_edge: [
    "project_id",
    "path_a",
    "path_b",
    "co_commits",
    "prob_a_given_b",
    "prob_b_given_a",
    "updated_at",
  ],
  compaction_epoch: [
    "epoch_id",
    "run_id",
    "project_id",
    "seq",
    "kind",
    "git_head_sha",
    "worktree_tree_sha",
    "summary_md",
    "touched_paths_json",
    "decisions_json",
    "open_blockers_json",
    "raw_source_ref",
    "created_at",
  ],
  graph_edge: ["src_id", "dst_id", "edge_kind", "weight", "confidence", "evidence_ref", "updated_at"],
  verification_receipt: [
    "receipt_id",
    "project_id",
    "work_unit_id",
    "run_id",
    "module_id",
    "command",
    "exit_code",
    "outcome",
    "git_head_sha",
    "dirty_tree_digest",
    "covered_paths_sha256_json",
    "duration_ms",
    "error_sig_normalized",
    "output_excerpt",
    "origin",
    "executed_at",
    "is_stale",
  ],
  learned_pattern: [
    "pattern_id",
    "project_id",
    "module_id",
    "category",
    "trigger_glob",
    "normalized_sig",
    "symptom",
    "root_cause",
    "failing_receipt_id",
    "repair_diff_summary",
    "repair_commit_sha",
    "passing_receipt_id",
    "fix_rule",
    "occurrences",
    "last_seen_at",
  ],
  retrospective_note: [
    "retro_id",
    "project_id",
    "kind",
    "scope",
    "target_ref",
    "category",
    "summary",
    "evidence_ref",
    "status",
    "updated_at",
  ],
  hivemind_fts: ["entity_id", "entity_kind", "project_id", "title", "body", "paths"],
}

export const CONTROL_PLANE_DDL_SQL = `
CREATE TABLE IF NOT EXISTS project (
  project_id TEXT PRIMARY KEY,
  canonical_root TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  git_remote_fp TEXT,
  default_branch TEXT NOT NULL DEFAULT 'main',
  init_stage TEXT NOT NULL DEFAULT 'A_deterministic'
    CHECK (init_stage IN ('A_deterministic', 'B_enriched')),
  last_head_sha TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS worktree (
  worktree_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  path TEXT NOT NULL UNIQUE,
  branch TEXT,
  head_sha TEXT,
  upstream_ref TEXT,
  ahead_count INTEGER NOT NULL DEFAULT 0,
  behind_count INTEGER NOT NULL DEFAULT 0,
  material_dirty_count INTEGER NOT NULL DEFAULT 0,
  noise_dirty_count INTEGER NOT NULL DEFAULT 0,
  tree_digest TEXT,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_worktree_project
  ON worktree(project_id);

CREATE TABLE IF NOT EXISTS module_node (
  module_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  root_path TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL
    CHECK (kind IN ('workspace', 'app', 'service', 'package', 'domain', 'shared', 'infra')),
  language_primary TEXT NOT NULL DEFAULT 'unknown',
  manifest_path TEXT,
  entrypoints_json TEXT NOT NULL DEFAULT '[]',
  test_commands_json TEXT NOT NULL DEFAULT '[]',
  owner_hint TEXT,
  loc_approx INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'deterministic'
    CHECK (source IN ('deterministic', 'agent_enriched')),
  updated_commit_sha TEXT,
  UNIQUE (project_id, root_path)
);
CREATE INDEX IF NOT EXISTS idx_module_node_project
  ON module_node(project_id);

CREATE TABLE IF NOT EXISTS work_unit (
  work_unit_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL
    CHECK (kind IN ('epic', 'milestone', 'pr', 'ticket', 'branch_goal', 'adhoc')),
  external_ref TEXT,
  status TEXT NOT NULL DEFAULT 'discovered'
    CHECK (status IN ('discovered', 'active', 'blocked', 'engineering_verified', 'uat_pending', 'done', 'superseded')),
  branch TEXT,
  base_commit_sha TEXT,
  latest_commit_sha TEXT,
  target_modules_json TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL,
  UNIQUE (project_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_work_unit_project_status
  ON work_unit(project_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS execution_run (
  run_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  work_unit_id TEXT REFERENCES work_unit(work_unit_id) ON DELETE SET NULL,
  root_run_id TEXT NOT NULL,
  parent_run_id TEXT REFERENCES execution_run(run_id) ON DELETE SET NULL,
  supersedes_run_id TEXT REFERENCES execution_run(run_id) ON DELETE SET NULL,
  depth INTEGER NOT NULL DEFAULT 0,
  harness TEXT NOT NULL,
  driver TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'interactive'
    CHECK (mode IN ('interactive', 'teamwork', 'boost', 'swarm', 'subagent', 'headless')),
  role TEXT NOT NULL DEFAULT 'lead',
  model_ref TEXT,
  worktree_id TEXT REFERENCES worktree(worktree_id) ON DELETE SET NULL,
  title TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL
    CHECK (status IN ('running', 'waiting_human', 'compacting', 'idle', 'completed', 'failed', 'cancelled', 'stale_snapshot')),
  native_uri TEXT NOT NULL,
  start_head_sha TEXT,
  last_head_sha TEXT,
  step_count INTEGER NOT NULL DEFAULT 0,
  tok_in INTEGER NOT NULL DEFAULT 0,
  tok_cache_read INTEGER NOT NULL DEFAULT 0,
  tok_out INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER NOT NULL,
  last_active_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_execution_run_project_active
  ON execution_run(project_id, last_active_at DESC);
CREATE INDEX IF NOT EXISTS idx_execution_run_root
  ON execution_run(root_run_id, depth);
CREATE INDEX IF NOT EXISTS idx_execution_run_native
  ON execution_run(harness, native_uri);
CREATE INDEX IF NOT EXISTS idx_execution_run_supersedes
  ON execution_run(supersedes_run_id) WHERE supersedes_run_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS foreign_run_link (
  host_run_id TEXT NOT NULL REFERENCES execution_run(run_id) ON DELETE CASCADE,
  foreign_run_id TEXT NOT NULL REFERENCES execution_run(run_id) ON DELETE CASCADE,
  harness TEXT NOT NULL,
  link_kind TEXT NOT NULL DEFAULT 'steward_binding',
  observed_at INTEGER NOT NULL,
  PRIMARY KEY (host_run_id, foreign_run_id)
);
CREATE INDEX IF NOT EXISTS idx_foreign_run_link_foreign
  ON foreign_run_link(foreign_run_id);

CREATE TABLE IF NOT EXISTS commit_batch (
  batch_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  work_unit_id TEXT REFERENCES work_unit(work_unit_id) ON DELETE SET NULL,
  commit_sha TEXT NOT NULL,
  parent_shas_json TEXT NOT NULL DEFAULT '[]',
  tree_sha TEXT NOT NULL,
  patch_id TEXT,
  seq_order INTEGER NOT NULL,
  sector TEXT NOT NULL
    CHECK (sector IN ('code', 'test', 'docs', 'config', 'infra', 'generated')),
  module_id TEXT REFERENCES module_node(module_id) ON DELETE SET NULL,
  author_name TEXT NOT NULL DEFAULT '',
  author_email TEXT NOT NULL DEFAULT '',
  pr_number INTEGER,
  trailers_json TEXT NOT NULL DEFAULT '{}',
  attributed_harness TEXT NOT NULL DEFAULT 'external_git',
  attributed_run_id TEXT REFERENCES execution_run(run_id) ON DELETE SET NULL,
  file_count INTEGER NOT NULL DEFAULT 0,
  additions INTEGER NOT NULL DEFAULT 0,
  deletions INTEGER NOT NULL DEFAULT 0,
  paths_json TEXT NOT NULL DEFAULT '[]',
  summary TEXT NOT NULL DEFAULT '',
  is_reachable INTEGER NOT NULL DEFAULT 1 CHECK (is_reachable IN (0, 1)),
  superseded_by_sha TEXT,
  committed_at INTEGER NOT NULL,
  UNIQUE (project_id, commit_sha)
);
CREATE INDEX IF NOT EXISTS idx_commit_batch_project_order
  ON commit_batch(project_id, seq_order DESC);
CREATE INDEX IF NOT EXISTS idx_commit_batch_patch_id
  ON commit_batch(project_id, patch_id) WHERE patch_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_commit_batch_work_unit
  ON commit_batch(work_unit_id) WHERE work_unit_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS git_file_event (
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  rel_path TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  op TEXT NOT NULL CHECK (op IN ('A', 'M', 'D', 'R')),
  old_path TEXT,
  sector TEXT NOT NULL
    CHECK (sector IN ('code', 'test', 'docs', 'config', 'infra', 'generated')),
  module_id TEXT REFERENCES module_node(module_id) ON DELETE SET NULL,
  additions INTEGER NOT NULL DEFAULT 0,
  deletions INTEGER NOT NULL DEFAULT 0,
  committed_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, rel_path, commit_sha)
);
CREATE INDEX IF NOT EXISTS idx_git_file_event_path_time
  ON git_file_event(project_id, rel_path, committed_at DESC);
CREATE INDEX IF NOT EXISTS idx_git_file_event_commit
  ON git_file_event(project_id, commit_sha);

CREATE TABLE IF NOT EXISTS working_tree_delta (
  worktree_id TEXT NOT NULL REFERENCES worktree(worktree_id) ON DELETE CASCADE,
  rel_path TEXT NOT NULL,
  base_head_sha TEXT,
  op TEXT NOT NULL,
  sector TEXT NOT NULL
    CHECK (sector IN ('code', 'test', 'docs', 'config', 'infra', 'generated')),
  module_id TEXT REFERENCES module_node(module_id) ON DELETE SET NULL,
  materiality TEXT NOT NULL
    CHECK (materiality IN ('material', 'context', 'noise', 'blocked')),
  attribution_kind TEXT NOT NULL DEFAULT 'unknown',
  attributing_run_id TEXT REFERENCES execution_run(run_id) ON DELETE SET NULL,
  content_sha256 TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (worktree_id, rel_path)
);
CREATE INDEX IF NOT EXISTS idx_working_tree_delta_materiality
  ON working_tree_delta(worktree_id, materiality);

CREATE TABLE IF NOT EXISTS repo_doc (
  doc_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  rel_path TEXT NOT NULL,
  inferred_kind TEXT NOT NULL
    CHECK (inferred_kind IN ('constitution', 'architecture', 'adr', 'spec', 'plan', 'ticket', 'runbook', 'ci', 'readme', 'notes', 'unknown')),
  title TEXT NOT NULL,
  headings_json TEXT NOT NULL DEFAULT '[]',
  summary_1line TEXT NOT NULL DEFAULT '',
  content_sha256 TEXT NOT NULL,
  last_commit_sha TEXT,
  linked_modules_json TEXT NOT NULL DEFAULT '[]',
  freshness_state TEXT NOT NULL DEFAULT 'current'
    CHECK (freshness_state IN ('current', 'code_drifted', 'stale')),
  updated_at INTEGER NOT NULL,
  UNIQUE (project_id, rel_path)
);
CREATE INDEX IF NOT EXISTS idx_repo_doc_project_freshness
  ON repo_doc(project_id, freshness_state);

CREATE TABLE IF NOT EXISTS cochange_edge (
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  path_a TEXT NOT NULL,
  path_b TEXT NOT NULL,
  co_commits INTEGER NOT NULL,
  prob_a_given_b REAL NOT NULL,
  prob_b_given_a REAL NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, path_a, path_b),
  CHECK (path_a < path_b)
);
CREATE INDEX IF NOT EXISTS idx_cochange_edge_a
  ON cochange_edge(project_id, path_a, prob_b_given_a DESC);
CREATE INDEX IF NOT EXISTS idx_cochange_edge_b
  ON cochange_edge(project_id, path_b, prob_a_given_b DESC);

CREATE TABLE IF NOT EXISTS compaction_epoch (
  epoch_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES execution_run(run_id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('auto', 'manual', 'checkpoint', 'handoff')),
  git_head_sha TEXT NOT NULL,
  worktree_tree_sha TEXT NOT NULL,
  summary_md TEXT NOT NULL,
  touched_paths_json TEXT NOT NULL DEFAULT '[]',
  decisions_json TEXT NOT NULL DEFAULT '[]',
  open_blockers_json TEXT NOT NULL DEFAULT '[]',
  raw_source_ref TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (run_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_compaction_epoch_project
  ON compaction_epoch(project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS graph_edge (
  src_id TEXT NOT NULL,
  dst_id TEXT NOT NULL,
  edge_kind TEXT NOT NULL,
  weight REAL NOT NULL DEFAULT 1.0,
  confidence REAL NOT NULL DEFAULT 1.0,
  evidence_ref TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (src_id, dst_id, edge_kind)
);
CREATE INDEX IF NOT EXISTS idx_graph_edge_dst
  ON graph_edge(dst_id, edge_kind);

CREATE TABLE IF NOT EXISTS verification_receipt (
  receipt_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  work_unit_id TEXT REFERENCES work_unit(work_unit_id) ON DELETE SET NULL,
  run_id TEXT REFERENCES execution_run(run_id) ON DELETE SET NULL,
  module_id TEXT REFERENCES module_node(module_id) ON DELETE SET NULL,
  command TEXT NOT NULL,
  exit_code INTEGER NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('pass', 'fail', 'timeout', 'cancelled')),
  git_head_sha TEXT NOT NULL,
  dirty_tree_digest TEXT NOT NULL,
  covered_paths_sha256_json TEXT NOT NULL DEFAULT '{}',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  error_sig_normalized TEXT,
  output_excerpt TEXT NOT NULL DEFAULT '',
  origin TEXT NOT NULL DEFAULT 'cli' CHECK (origin IN ('observed_tool', 'cli', 'hook', 'ci')),
  executed_at INTEGER NOT NULL,
  is_stale INTEGER NOT NULL DEFAULT 0 CHECK (is_stale IN (0, 1))
);
CREATE INDEX IF NOT EXISTS idx_verification_receipt_project_time
  ON verification_receipt(project_id, executed_at DESC);
CREATE INDEX IF NOT EXISTS idx_verification_receipt_cmd
  ON verification_receipt(project_id, command, is_stale, executed_at DESC);

CREATE TABLE IF NOT EXISTS learned_pattern (
  pattern_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  module_id TEXT REFERENCES module_node(module_id) ON DELETE SET NULL,
  category TEXT NOT NULL
    CHECK (category IN ('pitfall', 'build', 'test', 'contract', 'tool_quirk')),
  trigger_glob TEXT NOT NULL DEFAULT '**/*',
  normalized_sig TEXT NOT NULL,
  symptom TEXT NOT NULL,
  root_cause TEXT NOT NULL,
  failing_receipt_id TEXT REFERENCES verification_receipt(receipt_id) ON DELETE SET NULL,
  repair_diff_summary TEXT NOT NULL DEFAULT '',
  repair_commit_sha TEXT,
  passing_receipt_id TEXT REFERENCES verification_receipt(receipt_id) ON DELETE SET NULL,
  fix_rule TEXT NOT NULL,
  occurrences INTEGER NOT NULL DEFAULT 1,
  last_seen_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_learned_pattern_project_sig
  ON learned_pattern(project_id, normalized_sig);

CREATE TABLE IF NOT EXISTS retrospective_note (
  retro_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'retrospective'
    CHECK (kind IN ('decision', 'retrospective')),
  scope TEXT NOT NULL CHECK (scope IN ('project', 'module', 'harness')),
  target_ref TEXT NOT NULL,
  category TEXT NOT NULL,
  summary TEXT NOT NULL,
  evidence_ref TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'promoted', 'superseded', 'obsolete')),
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_retrospective_note_project_kind
  ON retrospective_note(project_id, kind, status, updated_at DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS hivemind_fts USING fts5(
  entity_id UNINDEXED,
  entity_kind UNINDEXED,
  project_id UNINDEXED,
  title,
  body,
  paths,
  tokenize = 'unicode61 tokenchars ''._/-:'''
);
`

export function initializeControlPlaneSchema(db: Database): void {
  db.exec(CONTROL_PLANE_DDL_SQL)
}

export function verifyControlPlaneSchema(db: Database): void {
  const tableRows = db
    .query(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'hivemind_fts_%' ORDER BY name",
    )
    .all() as Array<{ name: string }>

  const actualObjects = tableRows.map((r) => r.name)
  const expectedObjects = [...CANONICAL_SCHEMA_OBJECTS]

  const missing = expectedObjects.filter((name) => !actualObjects.includes(name))
  if (missing.length > 0) {
    throw new SchemaDriftError(
      `Control-plane SQLite missing canonical schema object(s): ${missing.join(", ")}`,
      missing[0],
    )
  }

  const unexpected = actualObjects.filter((name) => !expectedObjects.includes(name as CanonicalSchemaObject))
  if (unexpected.length > 0) {
    throw new SchemaDriftError(
      `Control-plane SQLite contains unexpected schema object(s): ${unexpected.join(", ")}`,
      unexpected[0],
    )
  }

  for (const tableName of expectedObjects) {
    const infoRows = db.query(`PRAGMA table_info("${tableName}")`).all() as Array<{ name: string }>
    const actualCols = infoRows.map((c) => c.name)
    const expectedCols = EXPECTED_TABLE_COLUMNS[tableName]
    if (
      actualCols.length !== expectedCols.length ||
      expectedCols.some((col, idx) => actualCols[idx] !== col)
    ) {
      throw new SchemaDriftError(
        `Column drift detected on table "${tableName}": expected [${expectedCols.join(", ")}], got [${actualCols.join(", ")}]`,
        tableName,
      )
    }
  }
}
