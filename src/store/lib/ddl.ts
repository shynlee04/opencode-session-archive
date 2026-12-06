import type { Database } from "bun:sqlite"
import {
  CANONICAL_E4_CONTROL_PLANE_OBJECTS,
  SchemaDriftError,
  type CanonicalE4ControlPlaneObject,
} from "../../core/index.ts"

export const CANONICAL_RELATIONAL_TABLES = [
  "project",
  "worktree",
  "module_node",
  "blob_parse_cache",
  "worktree_file_entry",
  "cochange_edge",
  "workstream",
  "workflow_loop",
  "living_artifact",
  "execution_run",
  "foreign_run_link",
  "commit_batch",
  "git_file_event",
  "working_tree_delta",
  "turn_anchor",
  "task_dispatch",
  "compaction_epoch",
  "handoff_bundle",
  "verification_receipt",
  "learned_pattern",
  "retrospective_note",
  "ecosystem_edge",
  "classification_tag",
] as const

export const CANONICAL_SCHEMA_OBJECTS = CANONICAL_E4_CONTROL_PLANE_OBJECTS
export type CanonicalSchemaObject = CanonicalE4ControlPlaneObject

export const EXPECTED_TABLE_COLUMNS: Readonly<Record<CanonicalSchemaObject, readonly string[]>> = {
  project: [
    "project_id", "canonical_root", "name", "git_remote_fp", "default_branch", "init_stage",
    "workflow_contract_tier", "last_head_sha", "created_at", "last_indexed_at",
    "last_index_duration_ms", "last_active_at", "updated_at",
  ],
  worktree: [
    "worktree_id", "project_id", "path", "branch", "head_sha", "upstream_ref", "ahead_count",
    "behind_count", "material_dirty_count", "noise_dirty_count", "tree_digest", "is_primary",
    "created_at", "removed_at", "valid_to", "duration_ms", "last_sync_duration_ms", "updated_at",
  ],
  module_node: [
    "module_id", "project_id", "parent_module_id", "root_path", "name", "kind", "language_primary",
    "manifest_path", "entrypoints_json", "test_commands_json", "owner_hint", "loc_approx", "source",
    "contract_fingerprint", "updated_commit_sha", "valid_from", "valid_to", "duration_ms",
    "last_scan_duration_ms", "updated_at",
  ],
  blob_parse_cache: [
    "blob_sha", "extractor_version", "language", "exports_json", "imports_json",
    "contract_tokens_json", "test_targets_json", "loc_approx", "indexed_at", "parse_duration_ms",
  ],
  worktree_file_entry: [
    "worktree_id", "rel_path", "project_id", "blob_sha", "extractor_version", "module_id",
    "sector", "is_dirty", "first_observed_at", "observed_at", "valid_to", "duration_ms",
  ],
  cochange_edge: [
    "project_id", "path_a", "path_b", "co_commits", "prob_a_given_b", "prob_b_given_a",
    "first_cochanged_at", "last_cochanged_at", "span_duration_ms", "updated_at",
  ],
  workstream: [
    "workstream_id", "project_id", "parent_workstream_id", "slug", "title", "kind", "external_ref",
    "current_stage", "status", "assignment_state", "candidate_workstream_ids_json", "branch",
    "base_commit_sha", "latest_commit_sha", "target_modules_json", "staleness_verdict",
    "conflict_state", "started_at", "ended_at", "duration_ms", "last_active_at", "updated_at",
  ],
  workflow_loop: [
    "workflow_loop_id", "parent_loop_id", "root_loop_id", "preceding_loop_id", "depth",
    "iteration_seq", "project_id", "workstream_id", "primary_run_id", "loop_kind",
    "orchestration_pattern", "intent_class", "stage", "primary_actor_role",
    "preflight_gate_status", "preflight_evidence_json", "exit_gate_status",
    "next_recommended_loop_kind", "next_continuation_target", "staleness_verdict",
    "conflict_state", "started_at", "ended_at", "duration_ms", "updated_at",
  ],
  living_artifact: [
    "artifact_id", "project_id", "parent_artifact_id", "owning_module_id", "workstream_id",
    "last_mutating_loop_id", "rel_path", "artifact_family", "artifact_subtype", "title",
    "lifecycle_status", "fact_verdict", "staleness_verdict", "conflict_state", "covered_digest",
    "github_issue_num", "semantic_hash", "content_sha256", "checked_at_head_sha", "created_at",
    "updated_at", "ended_at", "lifecycle_duration_ms", "last_verified_at",
  ],
  execution_run: [
    "run_id", "project_id", "workstream_id", "workflow_loop_id", "root_run_id", "parent_run_id",
    "supersedes_run_id", "depth", "harness", "driver", "mode", "role", "model_ref", "worktree_id",
    "canonical_namespace", "assignment_state", "candidate_workstream_ids_json", "title", "status",
    "native_uri", "start_head_sha", "end_head_sha", "step_count", "tok_in", "tok_cache_read",
    "tok_out", "created_at", "active_started_at", "completed_at", "duration_ms", "last_event_at",
  ],
  foreign_run_link: [
    "host_run_id", "foreign_run_id", "project_id", "foreign_harness", "bridge_kind",
    "linked_at", "last_verified_at", "valid_to", "duration_ms",
  ],
  commit_batch: [
    "batch_id", "project_id", "workstream_id", "workflow_loop_id", "commit_sha", "parent_shas_json",
    "tree_sha", "patch_id", "seq_order", "sector", "primary_module_id", "author_name",
    "author_email", "pr_number", "trailers_json", "attribution_method", "attributed_harness",
    "attributed_run_id", "file_count", "additions", "deletions", "paths_json", "summary",
    "is_reachable", "superseded_by_sha", "authored_at", "committed_at", "indexed_at",
    "cycle_duration_ms",
  ],
  git_file_event: [
    "project_id", "rel_path", "commit_sha", "op", "old_path", "sector", "module_id",
    "additions", "deletions", "committed_at", "indexed_at", "churn_interval_ms",
  ],
  working_tree_delta: [
    "worktree_id", "rel_path", "base_head_sha", "op", "sector", "module_id", "workstream_id",
    "workflow_loop_id", "materiality", "attribution_kind", "attributing_run_id", "content_sha256",
    "first_dirty_at", "cleared_at", "dirty_duration_ms", "updated_at",
  ],
  turn_anchor: [
    "turn_id", "run_id", "project_id", "workflow_loop_id", "turn_seq", "pivot_kind", "intent_class",
    "intent_summary", "rejected_claims_json", "attachment_refs_json", "assistant_outcome_summary",
    "started_at", "ended_at", "duration_ms",
  ],
  task_dispatch: [
    "dispatch_id", "project_id", "parent_run_id", "turn_seq", "child_run_id", "workflow_loop_id",
    "role", "model_ref", "task_title", "task_prompt_anchor", "scope_paths_json",
    "reported_outcome", "verified_outcome", "commit_shas_json", "deliverable_card_path",
    "started_at", "ended_at", "duration_ms",
  ],
  compaction_epoch: [
    "epoch_id", "run_id", "project_id", "seq", "kind", "git_head_sha", "worktree_tree_sha",
    "summary_md", "touched_paths_json", "decisions_json", "open_blockers_json", "raw_source_ref",
    "content_fingerprint", "started_at", "ended_at", "duration_ms",
  ],
  handoff_bundle: [
    "handoff_id", "project_id", "workstream_id", "source_run_id", "target_run_id",
    "source_loop_id", "target_loop_id", "trigger_signal", "stage_from", "stage_to",
    "delivery_status", "manifest_path", "attachments_json", "git_head_sha", "dirty_tree_digest",
    "created_at", "bound_at", "duration_ms",
  ],
  verification_receipt: [
    "receipt_id", "project_id", "workstream_id", "workflow_loop_id", "run_id", "module_id",
    "command", "exit_code", "outcome", "origin", "receipt_scope", "capture_timing",
    "freshness_state", "git_head_sha", "dirty_tree_digest", "covered_paths_sha256_json",
    "error_sig_normalized", "output_excerpt", "started_at", "completed_at", "duration_ms", "is_stale",
  ],
  learned_pattern: [
    "pattern_id", "project_id", "module_id", "category", "trigger_glob", "normalized_sig",
    "symptom", "root_cause", "failing_receipt_id", "repair_diff_summary", "repair_commit_sha",
    "passing_receipt_id", "fix_rule", "occurrences", "first_seen_at", "last_seen_at",
    "valid_from", "valid_to", "duration_ms",
  ],
  retrospective_note: [
    "retro_id", "project_id", "workflow_loop_id", "superseded_by_id", "kind", "scope",
    "target_ref", "category", "summary", "evidence_ref", "status", "created_at", "updated_at",
    "valid_from", "valid_to", "duration_ms",
  ],
  ecosystem_edge: [
    "edge_id", "src_id", "dst_id", "src_kind", "dst_kind", "edge_kind", "src_project_id",
    "dst_project_id", "is_tunnel", "weight", "confidence", "evidence_ref", "superseded_by_id",
    "created_at", "updated_at", "valid_from", "valid_to", "duration_ms",
  ],
  classification_tag: [
    "project_id", "entity_kind", "entity_id", "tag_namespace", "tag_value", "source",
    "applied_at", "valid_to", "duration_ms",
  ],
  hivemind_fts: ["entity_id", "entity_kind", "project_id", "title", "body", "paths"],
}

export const CONTROL_PLANE_DDL_SQL = `
-- 1. project (Layer 0)
CREATE TABLE IF NOT EXISTS project (
  project_id TEXT PRIMARY KEY,
  canonical_root TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  git_remote_fp TEXT,
  default_branch TEXT NOT NULL DEFAULT 'main',
  init_stage TEXT NOT NULL DEFAULT 'A_deterministic'
    CHECK (init_stage IN ('A_deterministic', 'B_enriched')),
  workflow_contract_tier TEXT NOT NULL DEFAULT '0_default'
    CHECK (workflow_contract_tier IN ('0_default', '1_standardized')),
  last_head_sha TEXT,
  created_at INTEGER NOT NULL DEFAULT 0,
  last_indexed_at INTEGER NOT NULL DEFAULT 0,
  last_index_duration_ms INTEGER NOT NULL DEFAULT 0,
  last_active_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_project_tier_active
  ON project(workflow_contract_tier, last_active_at DESC);
CREATE INDEX IF NOT EXISTS idx_project_updated
  ON project(updated_at DESC);

-- 2. worktree (Layer 0)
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
  is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
  created_at INTEGER NOT NULL DEFAULT 0,
  removed_at INTEGER,
  valid_to INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  last_sync_duration_ms INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_worktree_project_branch
  ON worktree(project_id, branch);
CREATE INDEX IF NOT EXISTS idx_worktree_active_dirty
  ON worktree(project_id, valid_to, material_dirty_count DESC);
CREATE INDEX IF NOT EXISTS idx_worktree_project_updated
  ON worktree(project_id, updated_at DESC);

-- 3. module_node (Layer 1)
CREATE TABLE IF NOT EXISTS module_node (
  module_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  parent_module_id TEXT REFERENCES module_node(module_id) ON DELETE SET NULL,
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
  contract_fingerprint TEXT,
  updated_commit_sha TEXT,
  valid_from INTEGER NOT NULL DEFAULT 0,
  valid_to INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  last_scan_duration_ms INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0,
  UNIQUE (project_id, root_path)
);
CREATE INDEX IF NOT EXISTS idx_module_node_parent
  ON module_node(project_id, parent_module_id);
CREATE INDEX IF NOT EXISTS idx_module_node_active_kind
  ON module_node(project_id, valid_to, kind, language_primary);

-- 4. blob_parse_cache (Layer 1)
CREATE TABLE IF NOT EXISTS blob_parse_cache (
  blob_sha TEXT NOT NULL,
  extractor_version TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'unknown',
  exports_json TEXT NOT NULL DEFAULT '[]',
  imports_json TEXT NOT NULL DEFAULT '[]',
  contract_tokens_json TEXT NOT NULL DEFAULT '[]',
  test_targets_json TEXT NOT NULL DEFAULT '[]',
  loc_approx INTEGER NOT NULL DEFAULT 0,
  indexed_at INTEGER NOT NULL,
  parse_duration_ms INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (blob_sha, extractor_version)
);
CREATE INDEX IF NOT EXISTS idx_blob_parse_cache_lang
  ON blob_parse_cache(language, indexed_at DESC);

-- 5. worktree_file_entry (Layer 1)
CREATE TABLE IF NOT EXISTS worktree_file_entry (
  worktree_id TEXT NOT NULL REFERENCES worktree(worktree_id) ON DELETE CASCADE,
  rel_path TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  blob_sha TEXT NOT NULL,
  extractor_version TEXT NOT NULL,
  module_id TEXT REFERENCES module_node(module_id) ON DELETE SET NULL,
  sector TEXT NOT NULL
    CHECK (sector IN ('code', 'test', 'docs', 'config', 'infra', 'generated')),
  is_dirty INTEGER NOT NULL DEFAULT 0 CHECK (is_dirty IN (0, 1)),
  first_observed_at INTEGER NOT NULL,
  observed_at INTEGER NOT NULL,
  valid_to INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (worktree_id, rel_path),
  FOREIGN KEY (blob_sha, extractor_version) REFERENCES blob_parse_cache(blob_sha, extractor_version) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_worktree_file_entry_mod
  ON worktree_file_entry(project_id, module_id, valid_to);
CREATE INDEX IF NOT EXISTS idx_worktree_file_entry_blob
  ON worktree_file_entry(blob_sha, extractor_version);

-- 6. cochange_edge (Layer 1)
CREATE TABLE IF NOT EXISTS cochange_edge (
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  path_a TEXT NOT NULL,
  path_b TEXT NOT NULL,
  co_commits INTEGER NOT NULL,
  prob_a_given_b REAL NOT NULL,
  prob_b_given_a REAL NOT NULL,
  first_cochanged_at INTEGER NOT NULL DEFAULT 0,
  last_cochanged_at INTEGER NOT NULL DEFAULT 0,
  span_duration_ms INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, path_a, path_b),
  CHECK (path_a < path_b)
);
CREATE INDEX IF NOT EXISTS idx_cochange_edge_a
  ON cochange_edge(project_id, path_a, prob_b_given_a DESC);
CREATE INDEX IF NOT EXISTS idx_cochange_edge_b
  ON cochange_edge(project_id, path_b, prob_a_given_b DESC);

-- 7. workstream (Layer 2)
CREATE TABLE IF NOT EXISTS workstream (
  workstream_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  parent_workstream_id TEXT REFERENCES workstream(workstream_id) ON DELETE SET NULL,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL
    CHECK (kind IN ('epic', 'milestone', 'pr', 'ticket', 'branch_goal', 'adhoc', 'investigation', 'feature', 'bug', 'refactor')),
  external_ref TEXT,
  current_stage TEXT NOT NULL DEFAULT 'intake'
    CHECK (current_stage IN ('intake', 'research', 'design', 'spec', 'implement', 'review', 'remediate', 'verify', 'commit', 'uat', 'closed')),
  status TEXT NOT NULL DEFAULT 'discovered'
    CHECK (status IN ('discovered', 'active', 'blocked', 'engineering_verified', 'uat_pending', 'done', 'superseded')),
  assignment_state TEXT NOT NULL DEFAULT 'confirmed'
    CHECK (assignment_state IN ('confirmed', 'ambiguous')),
  candidate_workstream_ids_json TEXT NOT NULL DEFAULT '[]',
  branch TEXT,
  base_commit_sha TEXT,
  latest_commit_sha TEXT,
  target_modules_json TEXT NOT NULL DEFAULT '[]',
  staleness_verdict TEXT NOT NULL DEFAULT 'VALID'
    CHECK (staleness_verdict IN ('VALID', 'BEHIND_CLEAN', 'PARTIAL_DRIFT', 'PRECEDENT_INVALIDATED', 'SUPERSEDED')),
  conflict_state TEXT NOT NULL DEFAULT 'NONE'
    CHECK (conflict_state IN ('NONE', 'CONCURRENT_WRITER_OVERLAP', 'ARTIFACT_CODE_CONTRADICTION', 'DECISION_CONTRADICTION', 'GATE_REGRESSION')),
  started_at INTEGER NOT NULL DEFAULT 0,
  ended_at INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  last_active_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  UNIQUE (project_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_workstream_status
  ON workstream(project_id, status, last_active_at DESC);
CREATE INDEX IF NOT EXISTS idx_workstream_parent
  ON workstream(parent_workstream_id, last_active_at DESC);
CREATE INDEX IF NOT EXISTS idx_workstream_updated
  ON workstream(project_id, updated_at DESC);

-- 8. workflow_loop (Layer 2)
CREATE TABLE IF NOT EXISTS workflow_loop (
  workflow_loop_id TEXT PRIMARY KEY,
  parent_loop_id TEXT REFERENCES workflow_loop(workflow_loop_id) ON DELETE SET NULL,
  root_loop_id TEXT NOT NULL,
  preceding_loop_id TEXT REFERENCES workflow_loop(workflow_loop_id) ON DELETE SET NULL,
  depth INTEGER NOT NULL DEFAULT 0 CHECK (depth IN (0, 1, 2)),
  iteration_seq INTEGER NOT NULL DEFAULT 1,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  workstream_id TEXT REFERENCES workstream(workstream_id) ON DELETE SET NULL,
  primary_run_id TEXT REFERENCES execution_run(run_id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED,
  loop_kind TEXT NOT NULL
    CHECK (loop_kind IN ('delivery', 'discovery', 'research', 'design', 'breakdown', 'spec', 'ticket_sync', 'implement', 'tdd', 'review_remediate', 'debug', 'verify', 'commit', 'uat', 'triage', 'handoff')),
  orchestration_pattern TEXT NOT NULL DEFAULT 'interactive'
    CHECK (orchestration_pattern IN ('interactive', 'teamwork', 'boost', 'swarm', 'workflow', 'subagent', 'headless')),
  intent_class TEXT NOT NULL DEFAULT 'continuation'
    CHECK (intent_class IN ('new_capability', 'architecture_redesign', 'bug_fix', 'bug_triage', 'deep_debug', 'spec_slicing', 'slice_implementation', 'audit_review', 'refactor', 'verification_gate', 'atomic_commit_closure', 'uat_acceptance', 'doc_alignment', 'onboarding', 'continuation')),
  stage TEXT NOT NULL DEFAULT 'intake'
    CHECK (stage IN ('intake', 'research', 'design', 'spec', 'implement', 'review', 'remediate', 'verify', 'commit', 'uat', 'closed')),
  primary_actor_role TEXT NOT NULL DEFAULT 'orchestrator',
  preflight_gate_status TEXT NOT NULL DEFAULT 'none'
    CHECK (preflight_gate_status IN ('none', 'pending', 'passed', 'failed', 'waived')),
  preflight_evidence_json TEXT NOT NULL DEFAULT '{}',
  exit_gate_status TEXT NOT NULL DEFAULT 'open'
    CHECK (exit_gate_status IN ('open', 'passed', 'failed', 'blocked', 'changes_requested', 'uat_pending', 'closed')),
  next_recommended_loop_kind TEXT,
  next_continuation_target TEXT,
  staleness_verdict TEXT NOT NULL DEFAULT 'VALID'
    CHECK (staleness_verdict IN ('VALID', 'BEHIND_CLEAN', 'PARTIAL_DRIFT', 'PRECEDENT_INVALIDATED', 'SUPERSEDED')),
  conflict_state TEXT NOT NULL DEFAULT 'NONE'
    CHECK (conflict_state IN ('NONE', 'CONCURRENT_WRITER_OVERLAP', 'ARTIFACT_CODE_CONTRADICTION', 'DECISION_CONTRADICTION', 'GATE_REGRESSION')),
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_workflow_loop_tree
  ON workflow_loop(workstream_id, parent_loop_id, iteration_seq);
CREATE INDEX IF NOT EXISTS idx_workflow_loop_preceding
  ON workflow_loop(preceding_loop_id);
CREATE INDEX IF NOT EXISTS idx_workflow_loop_gate
  ON workflow_loop(project_id, exit_gate_status, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_workflow_loop_pattern
  ON workflow_loop(project_id, orchestration_pattern, loop_kind);

-- 9. living_artifact (Layer 1)
CREATE TABLE IF NOT EXISTS living_artifact (
  artifact_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  parent_artifact_id TEXT REFERENCES living_artifact(artifact_id) ON DELETE SET NULL,
  owning_module_id TEXT REFERENCES module_node(module_id) ON DELETE SET NULL,
  workstream_id TEXT REFERENCES workstream(workstream_id) ON DELETE SET NULL,
  last_mutating_loop_id TEXT REFERENCES workflow_loop(workflow_loop_id) ON DELETE SET NULL,
  rel_path TEXT NOT NULL,
  artifact_family TEXT NOT NULL
    CHECK (artifact_family IN ('constitution', 'skeleton', 'domain_vocabulary', 'architecture_decision', 'product_breakdown', 'execution_plan', 'ticket', 'discovery_research', 'quality_loop_artifact')),
  artifact_subtype TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  lifecycle_status TEXT NOT NULL DEFAULT 'active'
    CHECK (lifecycle_status IN ('draft', 'active', 'verified', 'superseded', 'archived')),
  fact_verdict TEXT NOT NULL DEFAULT 'GROUNDED'
    CHECK (fact_verdict IN ('GROUNDED', 'PARTIAL_DRIFT', 'CONTRADICTS_CODE')),
  staleness_verdict TEXT NOT NULL DEFAULT 'VALID'
    CHECK (staleness_verdict IN ('VALID', 'BEHIND_CLEAN', 'PARTIAL_DRIFT', 'PRECEDENT_INVALIDATED', 'SUPERSEDED')),
  conflict_state TEXT NOT NULL DEFAULT 'NONE'
    CHECK (conflict_state IN ('NONE', 'CONCURRENT_WRITER_OVERLAP', 'ARTIFACT_CODE_CONTRADICTION', 'DECISION_CONTRADICTION', 'GATE_REGRESSION')),
  covered_digest TEXT,
  github_issue_num INTEGER,
  semantic_hash TEXT NOT NULL DEFAULT '',
  content_sha256 TEXT NOT NULL,
  checked_at_head_sha TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  ended_at INTEGER,
  lifecycle_duration_ms INTEGER NOT NULL DEFAULT 0,
  last_verified_at INTEGER NOT NULL DEFAULT 0,
  UNIQUE (project_id, rel_path)
);
CREATE INDEX IF NOT EXISTS idx_living_artifact_parent
  ON living_artifact(parent_artifact_id);
CREATE INDEX IF NOT EXISTS idx_living_artifact_family
  ON living_artifact(project_id, artifact_family, lifecycle_status);
CREATE INDEX IF NOT EXISTS idx_living_artifact_module
  ON living_artifact(owning_module_id);
CREATE INDEX IF NOT EXISTS idx_living_artifact_issue
  ON living_artifact(project_id, github_issue_num);
CREATE INDEX IF NOT EXISTS idx_living_artifact_workstream
  ON living_artifact(workstream_id);

-- 10. execution_run (Layer 2)
CREATE TABLE IF NOT EXISTS execution_run (
  run_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  workstream_id TEXT REFERENCES workstream(workstream_id) ON DELETE SET NULL,
  workflow_loop_id TEXT REFERENCES workflow_loop(workflow_loop_id) ON DELETE SET NULL,
  root_run_id TEXT NOT NULL,
  parent_run_id TEXT REFERENCES execution_run(run_id) ON DELETE SET NULL,
  supersedes_run_id TEXT REFERENCES execution_run(run_id) ON DELETE SET NULL,
  depth INTEGER NOT NULL DEFAULT 0,
  harness TEXT NOT NULL,
  driver TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'interactive'
    CHECK (mode IN ('interactive', 'teamwork', 'boost', 'swarm', 'workflow', 'subagent', 'headless')),
  role TEXT NOT NULL DEFAULT 'lead',
  model_ref TEXT,
  worktree_id TEXT REFERENCES worktree(worktree_id) ON DELETE SET NULL,
  canonical_namespace TEXT,
  assignment_state TEXT NOT NULL DEFAULT 'confirmed'
    CHECK (assignment_state IN ('confirmed', 'ambiguous')),
  candidate_workstream_ids_json TEXT NOT NULL DEFAULT '[]',
  title TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL
    CHECK (status IN ('running', 'waiting_human', 'compacting', 'idle', 'completed', 'failed', 'cancelled', 'stale_snapshot')),
  native_uri TEXT NOT NULL,
  start_head_sha TEXT,
  end_head_sha TEXT,
  step_count INTEGER NOT NULL DEFAULT 0,
  tok_in INTEGER NOT NULL DEFAULT 0,
  tok_cache_read INTEGER NOT NULL DEFAULT 0,
  tok_out INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT 0,
  active_started_at INTEGER NOT NULL DEFAULT 0,
  completed_at INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  last_event_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_execution_run_status
  ON execution_run(project_id, status, last_event_at DESC);
CREATE INDEX IF NOT EXISTS idx_execution_run_project_active
  ON execution_run(project_id, last_event_at DESC);
CREATE INDEX IF NOT EXISTS idx_execution_run_root
  ON execution_run(root_run_id, depth);
CREATE INDEX IF NOT EXISTS idx_execution_run_workstream
  ON execution_run(workstream_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_execution_run_native
  ON execution_run(harness, native_uri);
CREATE INDEX IF NOT EXISTS idx_execution_run_supersedes
  ON execution_run(supersedes_run_id) WHERE supersedes_run_id IS NOT NULL;

-- 11. foreign_run_link (Layer 2)
CREATE TABLE IF NOT EXISTS foreign_run_link (
  host_run_id TEXT NOT NULL REFERENCES execution_run(run_id) ON DELETE CASCADE,
  foreign_run_id TEXT NOT NULL REFERENCES execution_run(run_id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  foreign_harness TEXT NOT NULL,
  bridge_kind TEXT NOT NULL DEFAULT 'steward_binding',
  linked_at INTEGER NOT NULL,
  last_verified_at INTEGER NOT NULL,
  valid_to INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (host_run_id, foreign_run_id)
);
CREATE INDEX IF NOT EXISTS idx_foreign_run_link_foreign
  ON foreign_run_link(foreign_run_id);
CREATE INDEX IF NOT EXISTS idx_foreign_run_link_bridge
  ON foreign_run_link(project_id, bridge_kind, valid_to);
CREATE INDEX IF NOT EXISTS idx_foreign_run_link_project_time
  ON foreign_run_link(project_id, last_verified_at DESC);

-- 12. commit_batch (Layer 0)
CREATE TABLE IF NOT EXISTS commit_batch (
  batch_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  workstream_id TEXT REFERENCES workstream(workstream_id) ON DELETE SET NULL,
  workflow_loop_id TEXT REFERENCES workflow_loop(workflow_loop_id) ON DELETE SET NULL,
  commit_sha TEXT NOT NULL,
  parent_shas_json TEXT NOT NULL DEFAULT '[]',
  tree_sha TEXT NOT NULL,
  patch_id TEXT,
  seq_order INTEGER NOT NULL,
  sector TEXT NOT NULL
    CHECK (sector IN ('code', 'test', 'docs', 'config', 'infra', 'generated')),
  primary_module_id TEXT REFERENCES module_node(module_id) ON DELETE SET NULL,
  author_name TEXT NOT NULL DEFAULT '',
  author_email TEXT NOT NULL DEFAULT '',
  pr_number INTEGER,
  trailers_json TEXT NOT NULL DEFAULT '{}',
  attribution_method TEXT NOT NULL DEFAULT 'external_git',
  attributed_harness TEXT NOT NULL DEFAULT 'external_git',
  attributed_run_id TEXT REFERENCES execution_run(run_id) ON DELETE SET NULL,
  file_count INTEGER NOT NULL DEFAULT 0,
  additions INTEGER NOT NULL DEFAULT 0,
  deletions INTEGER NOT NULL DEFAULT 0,
  paths_json TEXT NOT NULL DEFAULT '[]',
  summary TEXT NOT NULL DEFAULT '',
  is_reachable INTEGER NOT NULL DEFAULT 1 CHECK (is_reachable IN (0, 1)),
  superseded_by_sha TEXT,
  authored_at INTEGER NOT NULL DEFAULT 0,
  committed_at INTEGER NOT NULL,
  indexed_at INTEGER NOT NULL DEFAULT 0,
  cycle_duration_ms INTEGER NOT NULL DEFAULT 0,
  UNIQUE (project_id, commit_sha)
);
CREATE INDEX IF NOT EXISTS idx_commit_batch_project_order
  ON commit_batch(project_id, seq_order DESC);
CREATE INDEX IF NOT EXISTS idx_commit_batch_project_time
  ON commit_batch(project_id, committed_at DESC);
CREATE INDEX IF NOT EXISTS idx_commit_batch_workstream
  ON commit_batch(workstream_id, committed_at DESC);
CREATE INDEX IF NOT EXISTS idx_commit_batch_patch_id
  ON commit_batch(project_id, patch_id) WHERE patch_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_commit_batch_run
  ON commit_batch(attributed_run_id) WHERE attributed_run_id IS NOT NULL;

-- 13. git_file_event (Layer 0)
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
  indexed_at INTEGER NOT NULL DEFAULT 0,
  churn_interval_ms INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, rel_path, commit_sha)
);
CREATE INDEX IF NOT EXISTS idx_git_file_event_path_time
  ON git_file_event(project_id, rel_path, committed_at DESC);
CREATE INDEX IF NOT EXISTS idx_git_file_event_commit
  ON git_file_event(project_id, commit_sha);

-- 14. working_tree_delta (Layer 0)
CREATE TABLE IF NOT EXISTS working_tree_delta (
  worktree_id TEXT NOT NULL REFERENCES worktree(worktree_id) ON DELETE CASCADE,
  rel_path TEXT NOT NULL,
  base_head_sha TEXT,
  op TEXT NOT NULL,
  sector TEXT NOT NULL
    CHECK (sector IN ('code', 'test', 'docs', 'config', 'infra', 'generated')),
  module_id TEXT REFERENCES module_node(module_id) ON DELETE SET NULL,
  workstream_id TEXT REFERENCES workstream(workstream_id) ON DELETE SET NULL,
  workflow_loop_id TEXT REFERENCES workflow_loop(workflow_loop_id) ON DELETE SET NULL,
  materiality TEXT NOT NULL
    CHECK (materiality IN ('material', 'context', 'noise', 'blocked')),
  attribution_kind TEXT NOT NULL DEFAULT 'unknown',
  attributing_run_id TEXT REFERENCES execution_run(run_id) ON DELETE SET NULL,
  content_sha256 TEXT,
  first_dirty_at INTEGER NOT NULL DEFAULT 0,
  cleared_at INTEGER,
  dirty_duration_ms INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (worktree_id, rel_path)
);
CREATE INDEX IF NOT EXISTS idx_working_tree_delta_materiality
  ON working_tree_delta(worktree_id, materiality, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_working_tree_delta_updated
  ON working_tree_delta(worktree_id, updated_at DESC);

-- 15. turn_anchor (Layer 2)
CREATE TABLE IF NOT EXISTS turn_anchor (
  turn_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES execution_run(run_id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  workflow_loop_id TEXT REFERENCES workflow_loop(workflow_loop_id) ON DELETE SET NULL,
  turn_seq INTEGER NOT NULL,
  pivot_kind TEXT NOT NULL DEFAULT 'initial'
    CHECK (pivot_kind IN ('initial', 'refine', 'pivot', 'reject', 'approve', 'steer')),
  intent_class TEXT NOT NULL DEFAULT 'continuation'
    CHECK (intent_class IN ('new_capability', 'architecture_redesign', 'bug_fix', 'bug_triage', 'deep_debug', 'spec_slicing', 'slice_implementation', 'audit_review', 'refactor', 'verification_gate', 'atomic_commit_closure', 'uat_acceptance', 'doc_alignment', 'onboarding', 'continuation')),
  intent_summary TEXT NOT NULL DEFAULT '',
  rejected_claims_json TEXT NOT NULL DEFAULT '[]',
  attachment_refs_json TEXT NOT NULL DEFAULT '[]',
  assistant_outcome_summary TEXT NOT NULL DEFAULT '',
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  UNIQUE (run_id, turn_seq)
);
CREATE INDEX IF NOT EXISTS idx_turn_anchor_run_seq
  ON turn_anchor(run_id, turn_seq);
CREATE INDEX IF NOT EXISTS idx_turn_anchor_pivot
  ON turn_anchor(project_id, pivot_kind, started_at DESC);

-- 16. task_dispatch (Layer 2)
CREATE TABLE IF NOT EXISTS task_dispatch (
  dispatch_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  parent_run_id TEXT NOT NULL REFERENCES execution_run(run_id) ON DELETE CASCADE,
  turn_seq INTEGER NOT NULL,
  child_run_id TEXT REFERENCES execution_run(run_id) ON DELETE SET NULL,
  workflow_loop_id TEXT REFERENCES workflow_loop(workflow_loop_id) ON DELETE SET NULL,
  role TEXT NOT NULL DEFAULT 'executor',
  model_ref TEXT,
  task_title TEXT NOT NULL DEFAULT '',
  task_prompt_anchor TEXT NOT NULL DEFAULT '',
  scope_paths_json TEXT NOT NULL DEFAULT '[]',
  reported_outcome TEXT NOT NULL DEFAULT 'pending',
  verified_outcome TEXT NOT NULL DEFAULT 'unverified',
  commit_shas_json TEXT NOT NULL DEFAULT '[]',
  deliverable_card_path TEXT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_task_dispatch_parent
  ON task_dispatch(parent_run_id, turn_seq);
CREATE INDEX IF NOT EXISTS idx_task_dispatch_loop
  ON task_dispatch(workflow_loop_id, started_at);
CREATE INDEX IF NOT EXISTS idx_task_dispatch_child
  ON task_dispatch(child_run_id) WHERE child_run_id IS NOT NULL;

-- 17. compaction_epoch (Layer 2)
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
  content_fingerprint TEXT NOT NULL DEFAULT '',
  started_at INTEGER NOT NULL DEFAULT 0,
  ended_at INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  UNIQUE (run_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_compaction_epoch_project
  ON compaction_epoch(project_id, ended_at DESC);

-- 18. handoff_bundle (Layer 2)
CREATE TABLE IF NOT EXISTS handoff_bundle (
  handoff_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  workstream_id TEXT NOT NULL REFERENCES workstream(workstream_id) ON DELETE CASCADE,
  source_run_id TEXT REFERENCES execution_run(run_id) ON DELETE SET NULL,
  target_run_id TEXT REFERENCES execution_run(run_id) ON DELETE SET NULL,
  source_loop_id TEXT REFERENCES workflow_loop(workflow_loop_id) ON DELETE SET NULL,
  target_loop_id TEXT REFERENCES workflow_loop(workflow_loop_id) ON DELETE SET NULL,
  trigger_signal TEXT NOT NULL,
  stage_from TEXT NOT NULL,
  stage_to TEXT NOT NULL,
  delivery_status TEXT NOT NULL DEFAULT 'prepared'
    CHECK (delivery_status IN ('prepared', 'dispatched', 'bound', 'expired', 'cancelled')),
  manifest_path TEXT NOT NULL,
  attachments_json TEXT NOT NULL DEFAULT '[]',
  git_head_sha TEXT NOT NULL,
  dirty_tree_digest TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  bound_at INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_handoff_bundle_workstream
  ON handoff_bundle(workstream_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_handoff_bundle_project
  ON handoff_bundle(project_id, created_at DESC);

-- 19. verification_receipt (Layer 3)
CREATE TABLE IF NOT EXISTS verification_receipt (
  receipt_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  workstream_id TEXT REFERENCES workstream(workstream_id) ON DELETE SET NULL,
  workflow_loop_id TEXT REFERENCES workflow_loop(workflow_loop_id) ON DELETE SET NULL,
  run_id TEXT REFERENCES execution_run(run_id) ON DELETE SET NULL,
  module_id TEXT REFERENCES module_node(module_id) ON DELETE SET NULL,
  command TEXT NOT NULL,
  exit_code INTEGER NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('pass', 'fail', 'timeout', 'cancelled')),
  origin TEXT NOT NULL DEFAULT 'cli' CHECK (origin IN ('observed_tool', 'cli', 'hook', 'ci')),
  receipt_scope TEXT NOT NULL DEFAULT 'targeted_test'
    CHECK (receipt_scope IN ('full_gate', 'suite_test', 'targeted_test', 'typecheck', 'lint', 'build')),
  capture_timing TEXT NOT NULL DEFAULT 'synchronous'
    CHECK (capture_timing IN ('synchronous', 'polled_log')),
  freshness_state TEXT NOT NULL DEFAULT 'current'
    CHECK (freshness_state IN ('current', 'stale_by_commit', 'stale_by_edit', 'missing')),
  git_head_sha TEXT NOT NULL,
  dirty_tree_digest TEXT NOT NULL,
  covered_paths_sha256_json TEXT NOT NULL DEFAULT '{}',
  error_sig_normalized TEXT,
  output_excerpt TEXT NOT NULL DEFAULT '',
  started_at INTEGER NOT NULL DEFAULT 0,
  completed_at INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  is_stale INTEGER NOT NULL DEFAULT 0 CHECK (is_stale IN (0, 1))
);
CREATE INDEX IF NOT EXISTS idx_verification_receipt_lanes
  ON verification_receipt(project_id, receipt_scope, freshness_state, completed_at DESC);
CREATE INDEX IF NOT EXISTS idx_verification_receipt_project_time
  ON verification_receipt(project_id, completed_at DESC);
CREATE INDEX IF NOT EXISTS idx_verification_receipt_cmd
  ON verification_receipt(project_id, command, is_stale, completed_at DESC);

-- 20. learned_pattern (Layer 3)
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
  first_seen_at INTEGER NOT NULL DEFAULT 0,
  last_seen_at INTEGER NOT NULL,
  valid_from INTEGER NOT NULL DEFAULT 0,
  valid_to INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_learned_pattern_module_active
  ON learned_pattern(project_id, module_id, valid_to, occurrences DESC);
CREATE INDEX IF NOT EXISTS idx_learned_pattern_project_sig
  ON learned_pattern(project_id, normalized_sig);
CREATE INDEX IF NOT EXISTS idx_learned_pattern_project_seen
  ON learned_pattern(project_id, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_learned_pattern_occ
  ON learned_pattern(project_id, occurrences DESC, last_seen_at DESC);

-- 21. retrospective_note (Layer 3)
CREATE TABLE IF NOT EXISTS retrospective_note (
  retro_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  workflow_loop_id TEXT REFERENCES workflow_loop(workflow_loop_id) ON DELETE SET NULL,
  superseded_by_id TEXT REFERENCES retrospective_note(retro_id) ON DELETE SET NULL,
  kind TEXT NOT NULL DEFAULT 'retrospective'
    CHECK (kind IN ('decision', 'retrospective')),
  scope TEXT NOT NULL CHECK (scope IN ('project', 'module', 'harness', 'loop')),
  target_ref TEXT NOT NULL,
  category TEXT NOT NULL,
  summary TEXT NOT NULL,
  evidence_ref TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'promoted', 'superseded', 'obsolete')),
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  valid_from INTEGER NOT NULL DEFAULT 0,
  valid_to INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_retrospective_note_active
  ON retrospective_note(project_id, kind, status, valid_to);
CREATE INDEX IF NOT EXISTS idx_retrospective_note_project_kind
  ON retrospective_note(project_id, kind, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_retrospective_note_updated
  ON retrospective_note(project_id, updated_at DESC);

-- 22. ecosystem_edge (Cross-Layer Temporal KG & Dual Tunnels)
CREATE TABLE IF NOT EXISTS ecosystem_edge (
  edge_id TEXT PRIMARY KEY,
  src_id TEXT NOT NULL,
  dst_id TEXT NOT NULL,
  src_kind TEXT NOT NULL DEFAULT 'unknown',
  dst_kind TEXT NOT NULL DEFAULT 'unknown',
  edge_kind TEXT NOT NULL,
  src_project_id TEXT REFERENCES project(project_id) ON DELETE CASCADE,
  dst_project_id TEXT REFERENCES project(project_id) ON DELETE CASCADE,
  is_tunnel INTEGER NOT NULL DEFAULT 0 CHECK (is_tunnel IN (0, 1)),
  weight REAL NOT NULL DEFAULT 1.0,
  confidence REAL NOT NULL DEFAULT 1.0,
  evidence_ref TEXT,
  superseded_by_id TEXT REFERENCES ecosystem_edge(edge_id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  valid_from INTEGER NOT NULL DEFAULT 0,
  valid_to INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  UNIQUE (src_id, dst_id, edge_kind, valid_from)
);
CREATE INDEX IF NOT EXISTS idx_ecosystem_edge_dst
  ON ecosystem_edge(dst_id, valid_to, edge_kind);
CREATE INDEX IF NOT EXISTS idx_ecosystem_edge_src
  ON ecosystem_edge(src_id, valid_to, edge_kind);
CREATE INDEX IF NOT EXISTS idx_ecosystem_edge_tunnel_src
  ON ecosystem_edge(is_tunnel, src_project_id, valid_to, weight DESC);
CREATE INDEX IF NOT EXISTS idx_ecosystem_edge_tunnel_dst
  ON ecosystem_edge(is_tunnel, dst_project_id, valid_to, weight DESC);
CREATE INDEX IF NOT EXISTS idx_ecosystem_edge_tunnel_pair
  ON ecosystem_edge(is_tunnel, src_project_id, dst_project_id, valid_to, weight DESC);
CREATE INDEX IF NOT EXISTS idx_ecosystem_edge_proj
  ON ecosystem_edge(src_project_id, dst_project_id, valid_to);

-- 23. classification_tag (Cross-Layer Normalized Multi-Valued Facet Index)
CREATE TABLE IF NOT EXISTS classification_tag (
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  entity_kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  tag_namespace TEXT NOT NULL
    CHECK (tag_namespace IN ('github_label', 'triage_role', 'actor_role', 'skill', 'loop_tag', 'domain_facet')),
  tag_value TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'frontmatter',
  applied_at INTEGER NOT NULL,
  valid_to INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (entity_kind, entity_id, tag_namespace, tag_value, applied_at)
);
CREATE INDEX IF NOT EXISTS idx_classification_tag_facet
  ON classification_tag(project_id, tag_namespace, tag_value, valid_to, applied_at DESC);
CREATE INDEX IF NOT EXISTS idx_classification_tag_entity
  ON classification_tag(entity_kind, entity_id, valid_to);

-- 24. hivemind_fts (Memory — FTS5 Virtual Table)
CREATE VIRTUAL TABLE IF NOT EXISTS hivemind_fts USING fts5(
  entity_id UNINDEXED,
  entity_kind UNINDEXED,
  project_id UNINDEXED,
  title,
  body,
  paths,
  tokenize = 'unicode61 tokenchars ''._/-:'''
);

PRAGMA user_version = 4;
`

export function initializeControlPlaneSchema(db: Database): void {
  db.exec(CONTROL_PLANE_DDL_SQL)
  db.exec("PRAGMA user_version = 4")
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

  const userVersionRow = db.query("PRAGMA user_version").get() as { user_version?: number } | null
  if ((userVersionRow?.user_version ?? 0) < 4) {
    throw new SchemaDriftError(
      `Control-plane SQLite PRAGMA user_version=${String(userVersionRow?.user_version ?? 0)} (expected >= 4)`,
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
