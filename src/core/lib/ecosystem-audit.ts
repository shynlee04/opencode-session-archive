import type { PalaceHall } from "./types.ts"

export const CANONICAL_E4_CONTROL_PLANE_OBJECTS = [
  "blob_parse_cache",
  "classification_tag",
  "cochange_edge",
  "commit_batch",
  "compaction_epoch",
  "ecosystem_edge",
  "execution_run",
  "foreign_run_link",
  "git_file_event",
  "handoff_bundle",
  "hivemind_fts",
  "learned_pattern",
  "living_artifact",
  "module_node",
  "project",
  "retrospective_note",
  "task_dispatch",
  "turn_anchor",
  "verification_receipt",
  "workflow_loop",
  "working_tree_delta",
  "workstream",
  "worktree",
  "worktree_file_entry",
] as const

export const CANONICAL_E4_VECTOR_OBJECTS = ["memory_chunk"] as const

export const CANONICAL_E4_SCHEMA_OBJECTS = [
  "blob_parse_cache",
  "classification_tag",
  "cochange_edge",
  "commit_batch",
  "compaction_epoch",
  "ecosystem_edge",
  "execution_run",
  "foreign_run_link",
  "git_file_event",
  "handoff_bundle",
  "hivemind_fts",
  "learned_pattern",
  "living_artifact",
  "memory_chunk",
  "module_node",
  "project",
  "retrospective_note",
  "task_dispatch",
  "turn_anchor",
  "verification_receipt",
  "workflow_loop",
  "working_tree_delta",
  "workstream",
  "worktree",
  "worktree_file_entry",
] as const

export type CanonicalE4ControlPlaneObject = (typeof CANONICAL_E4_CONTROL_PLANE_OBJECTS)[number]
export type CanonicalE4VectorObject = (typeof CANONICAL_E4_VECTOR_OBJECTS)[number]
export type CanonicalE4SchemaObject = (typeof CANONICAL_E4_SCHEMA_OBJECTS)[number]

export type EcosystemLayer = "layer0" | "layer1" | "layer2" | "layer3" | "cross" | "memory"
export type EcosystemStoreKind = "control-plane.sqlite" | "vectors.sqlite"
export type EcosystemAuditStage = "layer1" | "layer2" | "full"
export type DisclosureTier = "L0" | "L1" | "L2" | "L3"
export type PipelineRole = "actor" | "consumer" | "gate_enforcer" | "trigger_source"
export type ActivationTrigger = "hook" | "event_driven" | "routined_cron" | "deterministic_enforced_tool"

export interface EcosystemObjectSpec {
  readonly name: CanonicalE4SchemaObject
  readonly layer: EcosystemLayer
  readonly store: EcosystemStoreKind
  readonly objectKind: "table" | "fts5"
  readonly auditStage: EcosystemAuditStage
  readonly hierarchyKey: string
  readonly crossLayerLinks: readonly string[]
  readonly disclosureTiers: readonly DisclosureTier[]
  readonly pipelineRole: readonly PipelineRole[]
  readonly activationTrigger: readonly ActivationTrigger[]
  readonly producers: readonly string[]
  readonly consumers: readonly string[]
  readonly temporalColumns: readonly string[]
  readonly classificationIndexes: readonly string[]
  readonly palaceHall: PalaceHall | null
}

export const ECOSYSTEM_QUALIFICATION_REGISTRY: Readonly<Record<CanonicalE4SchemaObject, EcosystemObjectSpec>> = {
  project: {
    name: "project",
    layer: "layer0",
    store: "control-plane.sqlite",
    objectKind: "table",
    auditStage: "layer1",
    hierarchyKey: "project_id",
    crossLayerLinks: ["worktree", "module_node", "living_artifact", "workstream", "workflow_loop", "execution_run", "commit_batch"],
    disclosureTiers: ["L0"],
    pipelineRole: ["trigger_source", "consumer"],
    activationTrigger: ["event_driven", "deterministic_enforced_tool"],
    producers: ["git-intel:project-scan", "daemon:poller:auto-reg", "cli:init"],
    consumers: ["store:views", "daemon:warmup", "cli:orient", "surfaces:gui"],
    temporalColumns: ["created_at", "last_indexed_at", "last_index_duration_ms", "last_active_at", "updated_at"],
    classificationIndexes: ["idx_project_tier_active(workflow_contract_tier, last_active_at DESC)"],
    palaceHall: null,
  },
  worktree: {
    name: "worktree",
    layer: "layer0",
    store: "control-plane.sqlite",
    objectKind: "table",
    auditStage: "layer1",
    hierarchyKey: "worktree_id (project_id, is_primary)",
    crossLayerLinks: ["project", "working_tree_delta", "worktree_file_entry", "execution_run"],
    disclosureTiers: ["L0", "L1"],
    pipelineRole: ["trigger_source"],
    activationTrigger: ["event_driven"],
    producers: ["git-intel:project-scan", "git-intel:git-watch"],
    consumers: ["store:views", "daemon:warmup", "core:staleness"],
    temporalColumns: ["created_at", "removed_at", "duration_ms", "last_sync_duration_ms", "updated_at"],
    classificationIndexes: ["idx_worktree_project_branch(project_id, branch)", "idx_worktree_active_dirty(project_id, valid_to, material_dirty_count DESC)"],
    palaceHall: null,
  },
  commit_batch: {
    name: "commit_batch",
    layer: "layer0",
    store: "control-plane.sqlite",
    objectKind: "table",
    auditStage: "layer1",
    hierarchyKey: "(project_id, committed_at DESC)",
    crossLayerLinks: ["project", "workstream", "workflow_loop", "execution_run", "module_node", "ecosystem_edge"],
    disclosureTiers: ["L1", "L2", "L3"],
    pipelineRole: ["trigger_source", "consumer"],
    activationTrigger: ["event_driven", "hook", "deterministic_enforced_tool"],
    producers: ["git-intel:commit-batch", "daemon:poller"],
    consumers: ["daemon:warmup", "core:autosplit", "store:views", "store:vectors"],
    temporalColumns: ["authored_at", "committed_at", "indexed_at", "cycle_duration_ms"],
    classificationIndexes: [
      "idx_commit_batch_project_time(project_id, committed_at DESC)",
      "idx_commit_batch_project_order(project_id, seq_order DESC)",
      "idx_commit_batch_workstream(workstream_id, committed_at DESC)",
      "idx_commit_batch_patch_id(project_id, patch_id)",
    ],
    palaceHall: "commits_trailers",
  },
  git_file_event: {
    name: "git_file_event",
    layer: "layer0",
    store: "control-plane.sqlite",
    objectKind: "table",
    auditStage: "layer1",
    hierarchyKey: "(project_id, rel_path, committed_at DESC)",
    crossLayerLinks: ["project", "commit_batch", "module_node", "cochange_edge", "living_artifact"],
    disclosureTiers: ["L2"],
    pipelineRole: ["consumer"],
    activationTrigger: ["event_driven"],
    producers: ["git-intel:commit-batch"],
    consumers: ["git-intel:cochange", "cli:impact", "store:queries-atlas"],
    temporalColumns: ["committed_at", "indexed_at", "churn_interval_ms"],
    classificationIndexes: ["idx_git_file_event_path_time(project_id, rel_path, committed_at DESC)", "idx_git_file_event_commit(project_id, commit_sha)"],
    palaceHall: null,
  },
  working_tree_delta: {
    name: "working_tree_delta",
    layer: "layer0",
    store: "control-plane.sqlite",
    objectKind: "table",
    auditStage: "layer1",
    hierarchyKey: "(worktree_id, rel_path)",
    crossLayerLinks: ["worktree", "module_node", "execution_run", "workflow_loop", "verification_receipt"],
    disclosureTiers: ["L0", "L1", "L2"],
    pipelineRole: ["trigger_source"],
    activationTrigger: ["event_driven", "hook"],
    producers: ["git-intel:delta-attr", "daemon:poller"],
    consumers: ["daemon:poller:passive-receipts", "core:staleness", "daemon:warmup"],
    temporalColumns: ["first_dirty_at", "cleared_at", "dirty_duration_ms", "updated_at"],
    classificationIndexes: ["idx_working_tree_delta_materiality(worktree_id, materiality, updated_at DESC)"],
    palaceHall: null,
  },
  module_node: {
    name: "module_node",
    layer: "layer1",
    store: "control-plane.sqlite",
    objectKind: "table",
    auditStage: "layer1",
    hierarchyKey: "parent_module_id",
    crossLayerLinks: ["project", "worktree_file_entry", "living_artifact", "verification_receipt", "learned_pattern", "ecosystem_edge"],
    disclosureTiers: ["L1", "L2"],
    pipelineRole: ["consumer", "gate_enforcer"],
    activationTrigger: ["event_driven", "deterministic_enforced_tool", "routined_cron"],
    producers: ["git-intel:module-scan", "cli:ingest-map"],
    consumers: ["store:views", "daemon:warmup", "cli:impact", "store:vectors"],
    temporalColumns: ["valid_from", "valid_to", "duration_ms", "last_scan_duration_ms", "updated_at"],
    classificationIndexes: ["idx_module_node_parent(project_id, parent_module_id)", "idx_module_node_active_kind(project_id, valid_to, kind, language_primary)"],
    palaceHall: "code_contracts",
  },
  blob_parse_cache: {
    name: "blob_parse_cache",
    layer: "layer1",
    store: "control-plane.sqlite",
    objectKind: "table",
    auditStage: "layer1",
    hierarchyKey: "(blob_sha, extractor_version)",
    crossLayerLinks: ["worktree_file_entry"],
    disclosureTiers: ["L2"],
    pipelineRole: ["consumer"],
    activationTrigger: ["event_driven", "routined_cron"],
    producers: ["git-intel:blob-atlas"],
    consumers: ["store:queries-atlas", "store:views", "git-intel:module-scan"],
    temporalColumns: ["indexed_at", "parse_duration_ms"],
    classificationIndexes: ["PRIMARY KEY(blob_sha, extractor_version)", "idx_blob_parse_cache_lang(language, indexed_at DESC)"],
    palaceHall: null,
  },
  worktree_file_entry: {
    name: "worktree_file_entry",
    layer: "layer1",
    store: "control-plane.sqlite",
    objectKind: "table",
    auditStage: "layer1",
    hierarchyKey: "(worktree_id, rel_path)",
    crossLayerLinks: ["project", "worktree", "blob_parse_cache", "module_node"],
    disclosureTiers: ["L2"],
    pipelineRole: ["consumer"],
    activationTrigger: ["event_driven"],
    producers: ["git-intel:blob-atlas"],
    consumers: ["store:queries-atlas", "cli:impact", "store:views"],
    temporalColumns: ["first_observed_at", "observed_at", "valid_to", "duration_ms"],
    classificationIndexes: ["idx_worktree_file_entry_mod(project_id, module_id, valid_to)", "idx_worktree_file_entry_blob(blob_sha, extractor_version)"],
    palaceHall: null,
  },
  cochange_edge: {
    name: "cochange_edge",
    layer: "layer1",
    store: "control-plane.sqlite",
    objectKind: "table",
    auditStage: "layer1",
    hierarchyKey: "(project_id, path_a, path_b)",
    crossLayerLinks: ["project", "git_file_event"],
    disclosureTiers: ["L2"],
    pipelineRole: ["consumer"],
    activationTrigger: ["event_driven", "routined_cron"],
    producers: ["git-intel:cochange"],
    consumers: ["cli:impact", "daemon:warmup", "store:queries-atlas"],
    temporalColumns: ["first_cochanged_at", "last_cochanged_at", "span_duration_ms", "updated_at"],
    classificationIndexes: ["idx_cochange_edge_a(project_id, path_a, prob_b_given_a DESC)", "idx_cochange_edge_b(project_id, path_b, prob_a_given_b DESC)"],
    palaceHall: null,
  },
  living_artifact: {
    name: "living_artifact",
    layer: "layer1",
    store: "control-plane.sqlite",
    objectKind: "table",
    auditStage: "layer1",
    hierarchyKey: "parent_artifact_id",
    crossLayerLinks: ["project", "module_node", "workstream", "workflow_loop", "classification_tag", "ecosystem_edge"],
    disclosureTiers: ["L0", "L1", "L2", "L3"],
    pipelineRole: ["actor", "consumer", "gate_enforcer"],
    activationTrigger: ["event_driven", "routined_cron", "deterministic_enforced_tool"],
    producers: ["git-intel:living-artifacts"],
    consumers: ["store:views", "daemon:warmup", "core:staleness", "store:vectors", "cli:impact"],
    temporalColumns: ["created_at", "updated_at", "ended_at", "lifecycle_duration_ms", "last_verified_at"],
    classificationIndexes: [
      "idx_living_artifact_parent(parent_artifact_id)",
      "idx_living_artifact_family(project_id, artifact_family, lifecycle_status)",
      "idx_living_artifact_module(owning_module_id)",
      "idx_living_artifact_issue(project_id, github_issue_num)",
    ],
    palaceHall: "living_artifacts",
  },
  workstream: {
    name: "workstream",
    layer: "layer2",
    store: "control-plane.sqlite",
    objectKind: "table",
    auditStage: "layer2",
    hierarchyKey: "parent_workstream_id",
    crossLayerLinks: ["project", "workflow_loop", "execution_run", "handoff_bundle", "living_artifact", "commit_batch", "verification_receipt"],
    disclosureTiers: ["L0", "L1", "L2"],
    pipelineRole: ["actor", "consumer"],
    activationTrigger: ["event_driven", "deterministic_enforced_tool"],
    producers: ["daemon:poller", "core:workstream-ns"],
    consumers: ["store:views", "daemon:warmup", "surfaces:gui", "store:vectors"],
    temporalColumns: ["started_at", "ended_at", "duration_ms", "last_active_at", "updated_at"],
    classificationIndexes: ["idx_workstream_status(project_id, status, last_active_at DESC)", "idx_workstream_parent(parent_workstream_id, last_active_at DESC)"],
    palaceHall: "loops_gates",
  },
  workflow_loop: {
    name: "workflow_loop",
    layer: "layer2",
    store: "control-plane.sqlite",
    objectKind: "table",
    auditStage: "layer2",
    hierarchyKey: "(parent_loop_id, root_loop_id, depth, iteration_seq)",
    crossLayerLinks: ["project", "workstream", "execution_run", "ecosystem_edge", "classification_tag"],
    disclosureTiers: ["L0", "L1", "L2", "L3"],
    pipelineRole: ["actor", "gate_enforcer", "trigger_source"],
    activationTrigger: ["event_driven", "hook", "deterministic_enforced_tool"],
    producers: ["observers:loop-synthesizer", "daemon:poller"],
    consumers: ["core:staleness", "core:autosplit", "store:views", "daemon:warmup", "store:vectors"],
    temporalColumns: ["started_at", "ended_at", "duration_ms", "updated_at"],
    classificationIndexes: [
      "idx_workflow_loop_tree(workstream_id, parent_loop_id, iteration_seq)",
      "idx_workflow_loop_preceding(preceding_loop_id)",
      "idx_workflow_loop_gate(project_id, exit_gate_status, started_at DESC)",
      "idx_workflow_loop_pattern(project_id, orchestration_pattern, loop_kind)",
    ],
    palaceHall: "loops_gates",
  },
  execution_run: {
    name: "execution_run",
    layer: "layer2",
    store: "control-plane.sqlite",
    objectKind: "table",
    auditStage: "layer2",
    hierarchyKey: "(root_run_id, parent_run_id, depth)",
    crossLayerLinks: ["project", "workstream", "workflow_loop", "worktree", "foreign_run_link", "commit_batch", "verification_receipt"],
    disclosureTiers: ["L0", "L1", "L2"],
    pipelineRole: ["actor", "trigger_source"],
    activationTrigger: ["event_driven", "hook"],
    producers: ["observers:opencode-db", "observers:antigravity-db", "observers:t3code-db", "observers:tier2-hooks"],
    consumers: ["daemon:poller", "daemon:warmup", "surfaces:gui", "core:staleness"],
    temporalColumns: ["created_at", "active_started_at", "completed_at", "duration_ms", "last_event_at"],
    classificationIndexes: [
      "idx_execution_run_status(project_id, status, last_event_at DESC)",
      "idx_execution_run_root(root_run_id, depth)",
      "idx_execution_run_workstream(workstream_id, created_at DESC)",
    ],
    palaceHall: null,
  },
  foreign_run_link: {
    name: "foreign_run_link",
    layer: "layer2",
    store: "control-plane.sqlite",
    objectKind: "table",
    auditStage: "layer2",
    hierarchyKey: "(host_run_id, foreign_run_id)",
    crossLayerLinks: ["project", "execution_run"],
    disclosureTiers: ["L2"],
    pipelineRole: ["consumer"],
    activationTrigger: ["event_driven"],
    producers: ["observers:antigravity-db", "observers:opencode-db"],
    consumers: ["store:queries", "surfaces:gui"],
    temporalColumns: ["linked_at", "last_verified_at", "valid_to", "duration_ms"],
    classificationIndexes: ["idx_foreign_run_link_foreign(foreign_run_id)", "idx_foreign_run_link_bridge(project_id, bridge_kind, valid_to)"],
    palaceHall: null,
  },
  turn_anchor: {
    name: "turn_anchor",
    layer: "layer2",
    store: "control-plane.sqlite",
    objectKind: "table",
    auditStage: "layer2",
    hierarchyKey: "(run_id, turn_seq)",
    crossLayerLinks: ["project", "execution_run", "workflow_loop", "classification_tag"],
    disclosureTiers: ["L1", "L2", "L3"],
    pipelineRole: ["trigger_source"],
    activationTrigger: ["event_driven", "hook"],
    producers: ["observers:opencode-turns", "observers:antigravity-db"],
    consumers: ["daemon:warmup", "core:autosplit", "core:handoff", "store:vectors"],
    temporalColumns: ["started_at", "ended_at", "duration_ms"],
    classificationIndexes: ["idx_turn_anchor_run_seq(run_id, turn_seq)", "idx_turn_anchor_pivot(project_id, pivot_kind, started_at DESC)"],
    palaceHall: "turns_intents",
  },
  task_dispatch: {
    name: "task_dispatch",
    layer: "layer2",
    store: "control-plane.sqlite",
    objectKind: "table",
    auditStage: "layer2",
    hierarchyKey: "(parent_run_id, turn_seq)",
    crossLayerLinks: ["project", "execution_run", "workflow_loop", "ecosystem_edge"],
    disclosureTiers: ["L1", "L2", "L3"],
    pipelineRole: ["actor", "consumer"],
    activationTrigger: ["event_driven", "hook"],
    producers: ["observers:opencode-turns", "observers:antigravity-db"],
    consumers: ["store:views", "daemon:warmup", "core:handoff", "store:vectors"],
    temporalColumns: ["started_at", "ended_at", "duration_ms"],
    classificationIndexes: ["idx_task_dispatch_parent(parent_run_id, turn_seq)", "idx_task_dispatch_loop(workflow_loop_id, started_at)"],
    palaceHall: "deliverables",
  },
  compaction_epoch: {
    name: "compaction_epoch",
    layer: "layer2",
    store: "control-plane.sqlite",
    objectKind: "table",
    auditStage: "layer2",
    hierarchyKey: "(run_id, seq)",
    crossLayerLinks: ["project", "execution_run"],
    disclosureTiers: ["L2"],
    pipelineRole: ["trigger_source"],
    activationTrigger: ["hook", "event_driven"],
    producers: ["observers:antigravity-checkpoint", "daemon:record-ops"],
    consumers: ["core:autosplit", "store:views", "store:fts"],
    temporalColumns: ["started_at", "ended_at", "duration_ms"],
    classificationIndexes: ["idx_compaction_epoch_project(project_id, ended_at DESC)"],
    palaceHall: null,
  },
  handoff_bundle: {
    name: "handoff_bundle",
    layer: "layer2",
    store: "control-plane.sqlite",
    objectKind: "table",
    auditStage: "layer2",
    hierarchyKey: "(workstream_id, created_at DESC)",
    crossLayerLinks: ["project", "workstream", "execution_run", "workflow_loop"],
    disclosureTiers: ["L1", "L2"],
    pipelineRole: ["consumer", "trigger_source"],
    activationTrigger: ["event_driven", "deterministic_enforced_tool"],
    producers: ["core:handoff", "daemon:project-routes"],
    consumers: ["surfaces:gui:composer-pill", "daemon:warmup", "store:vectors"],
    temporalColumns: ["created_at", "bound_at", "duration_ms"],
    classificationIndexes: ["idx_handoff_bundle_workstream(workstream_id, created_at DESC)"],
    palaceHall: "deliverables",
  },
  verification_receipt: {
    name: "verification_receipt",
    layer: "layer3",
    store: "control-plane.sqlite",
    objectKind: "table",
    auditStage: "layer2",
    hierarchyKey: "(project_id, receipt_scope, completed_at DESC)",
    crossLayerLinks: ["project", "workstream", "workflow_loop", "execution_run", "module_node", "living_artifact"],
    disclosureTiers: ["L0", "L1", "L2"],
    pipelineRole: ["gate_enforcer", "trigger_source"],
    activationTrigger: ["hook", "event_driven", "deterministic_enforced_tool"],
    producers: ["daemon:poller:passive-receipts", "cli:run", "daemon:record-ops"],
    consumers: ["core:closeout", "core:patterns", "surfaces:gui", "daemon:warmup"],
    temporalColumns: ["started_at", "completed_at", "duration_ms"],
    classificationIndexes: ["idx_verification_receipt_lanes(project_id, receipt_scope, freshness_state, completed_at DESC)"],
    palaceHall: null,
  },
  learned_pattern: {
    name: "learned_pattern",
    layer: "layer3",
    store: "control-plane.sqlite",
    objectKind: "table",
    auditStage: "layer2",
    hierarchyKey: "(project_id, module_id, occurrences DESC, last_seen_at DESC)",
    crossLayerLinks: ["project", "module_node", "verification_receipt", "commit_batch"],
    disclosureTiers: ["L1", "L2", "L3"],
    pipelineRole: ["consumer", "gate_enforcer"],
    activationTrigger: ["event_driven", "routined_cron"],
    producers: ["daemon:poller:pattern-synth", "daemon:record-ops"],
    consumers: ["daemon:warmup", "cli:impact", "store:views", "store:vectors"],
    temporalColumns: ["first_seen_at", "last_seen_at", "valid_from", "valid_to", "duration_ms"],
    classificationIndexes: ["idx_learned_pattern_module_active(project_id, module_id, valid_to, occurrences DESC)"],
    palaceHall: "decisions_patterns",
  },
  retrospective_note: {
    name: "retrospective_note",
    layer: "layer3",
    store: "control-plane.sqlite",
    objectKind: "table",
    auditStage: "layer2",
    hierarchyKey: "(project_id, kind, status, superseded_by_id)",
    crossLayerLinks: ["project", "living_artifact", "workflow_loop"],
    disclosureTiers: ["L1", "L2", "L3"],
    pipelineRole: ["consumer", "gate_enforcer"],
    activationTrigger: ["event_driven", "deterministic_enforced_tool"],
    producers: ["daemon:record-ops", "git-intel:stage-b-ingest", "git-intel:project-scan"],
    consumers: ["daemon:warmup", "daemon:search", "store:views", "core:staleness", "store:vectors"],
    temporalColumns: ["created_at", "updated_at", "valid_from", "valid_to", "duration_ms"],
    classificationIndexes: ["idx_retrospective_note_active(project_id, kind, status, valid_to)"],
    palaceHall: "decisions_patterns",
  },
  ecosystem_edge: {
    name: "ecosystem_edge",
    layer: "cross",
    store: "control-plane.sqlite",
    objectKind: "table",
    auditStage: "layer1",
    hierarchyKey: "edge_id (superseded_by_id)",
    crossLayerLinks: ["project", "module_node", "living_artifact", "workflow_loop", "workstream", "commit_batch", "verification_receipt"],
    disclosureTiers: ["L1", "L2", "L3"],
    pipelineRole: ["trigger_source", "consumer"],
    activationTrigger: ["event_driven", "routined_cron"],
    producers: ["git-intel:blob-atlas", "git-intel:living-artifacts", "observers:loop-synthesizer", "daemon:tunnels"],
    consumers: ["core:staleness", "core:palace-ranker", "cli:traverse", "daemon:warmup"],
    temporalColumns: ["created_at", "updated_at", "valid_from", "valid_to", "duration_ms"],
    classificationIndexes: [
      "idx_ecosystem_edge_dst(dst_id, valid_to, edge_kind)",
      "idx_ecosystem_edge_src(src_id, valid_to, edge_kind)",
      "idx_ecosystem_edge_tunnel_src(is_tunnel, src_project_id, valid_to, weight DESC)",
      "idx_ecosystem_edge_tunnel_dst(is_tunnel, dst_project_id, valid_to, weight DESC)",
      "idx_ecosystem_edge_tunnel_pair(is_tunnel, src_project_id, dst_project_id, valid_to, weight DESC)",
    ],
    palaceHall: null,
  },
  classification_tag: {
    name: "classification_tag",
    layer: "cross",
    store: "control-plane.sqlite",
    objectKind: "table",
    auditStage: "layer1",
    hierarchyKey: "(entity_kind, entity_id, tag_namespace, tag_value, applied_at)",
    crossLayerLinks: ["project", "living_artifact", "workflow_loop", "workstream", "turn_anchor", "retrospective_note"],
    disclosureTiers: ["L0", "L1", "L2", "L3"],
    pipelineRole: ["consumer", "gate_enforcer"],
    activationTrigger: ["event_driven", "deterministic_enforced_tool"],
    producers: ["git-intel:living-artifacts", "observers:opencode-turns", "observers:loop-synthesizer"],
    consumers: ["store:queries-artifacts", "daemon:warmup", "cli:doctor"],
    temporalColumns: ["applied_at", "valid_to", "duration_ms"],
    classificationIndexes: [
      "idx_classification_tag_facet(project_id, tag_namespace, tag_value, valid_to, applied_at DESC)",
      "idx_classification_tag_entity(entity_kind, entity_id, valid_to)",
    ],
    palaceHall: null,
  },
  hivemind_fts: {
    name: "hivemind_fts",
    layer: "memory",
    store: "control-plane.sqlite",
    objectKind: "fts5",
    auditStage: "layer1",
    hierarchyKey: "(entity_kind, entity_id)",
    crossLayerLinks: ["project", "module_node", "living_artifact", "workstream", "workflow_loop", "turn_anchor", "task_dispatch", "commit_batch", "learned_pattern", "retrospective_note"],
    disclosureTiers: ["L1", "L3"],
    pipelineRole: ["consumer"],
    activationTrigger: ["event_driven", "routined_cron"],
    producers: ["store:fts"],
    consumers: ["store:readonly", "daemon:search", "daemon:warmup"],
    temporalColumns: ["content_fingerprint", "updated_at"],
    classificationIndexes: ["fts5(unicode61 tokenchars '._/-:')"],
    palaceHall: null,
  },
  memory_chunk: {
    name: "memory_chunk",
    layer: "memory",
    store: "vectors.sqlite",
    objectKind: "table",
    auditStage: "full",
    hierarchyKey: "(wing_project_id, room_id, hall, parent_chunk_id)",
    crossLayerLinks: ["project", "module_node", "living_artifact", "workstream", "workflow_loop", "turn_anchor", "task_dispatch", "commit_batch", "learned_pattern", "retrospective_note"],
    disclosureTiers: ["L1", "L2", "L3"],
    pipelineRole: ["consumer", "trigger_source"],
    activationTrigger: ["event_driven", "routined_cron"],
    producers: ["store:vectors", "daemon:embedder"],
    consumers: ["daemon:search", "daemon:tunnels", "daemon:warmup"],
    temporalColumns: ["created_at", "updated_at", "embedded_at", "embed_duration_ms", "valid_from", "valid_to"],
    classificationIndexes: [
      "idx_memory_chunk_room(wing_project_id, valid_to, room_id, hall)",
      "idx_memory_chunk_wing(wing_project_id, valid_to, hall)",
      "idx_memory_chunk_hall(valid_to, hall, wing_project_id)",
      "idx_memory_chunk_embed(embed_status, updated_at)",
      "idx_memory_chunk_entity(entity_kind, entity_id, chunk_seq)",
    ],
    palaceHall: null,
  },
}

export interface QueryPlanCheckResult {
  readonly queryName: string
  readonly planDetails: readonly string[]
  readonly hasUnindexedScan: boolean
  readonly hasTempBTreeSort: boolean
}

export interface EcosystemObjectRuntimeStats {
  readonly rowCount: number
  readonly producerObserved?: boolean
  readonly consumerObserved?: boolean
}

export interface EcosystemAuditSnapshot {
  readonly controlPlaneObjects: readonly string[]
  readonly vectorObjects: readonly string[]
  readonly foreignKeyViolations?: readonly string[]
  readonly queryPlans?: readonly QueryPlanCheckResult[]
  readonly objectStats?: Readonly<Record<string, EcosystemObjectRuntimeStats>>
  readonly tunnelCount?: number
  readonly userVersion?: number
  readonly autoVacuumMode?: number
}

export interface EcosystemAuditFinding {
  readonly law: "EQL-1" | "EQL-2" | "EQL-3" | "EQL-4" | "EQL-5"
  readonly severity: "error" | "warning"
  readonly objectName: string | null
  readonly code: string
  readonly message: string
}

export interface EcosystemAuditReport {
  readonly ok: boolean
  readonly stage: EcosystemAuditStage
  readonly checkedObjects: number
  readonly activeStageObjects: readonly CanonicalE4SchemaObject[]
  readonly missingObjects: readonly string[]
  readonly unexpectedObjects: readonly string[]
  readonly registryViolations: readonly EcosystemAuditFinding[]
  readonly runtimeViolations: readonly EcosystemAuditFinding[]
  readonly warnings: readonly EcosystemAuditFinding[]
  readonly summary: string
}

export function hasUnindexedTableScan(planDetails: readonly string[]): boolean {
  for (const line of planDetails) {
    if (/\bSCAN\b/i.test(line) && !/\bUSING\s+(?:COVERING\s+)?INDEX\b/i.test(line) && !/\bVIRTUAL TABLE\b/i.test(line)) {
      return true
    }
  }
  return false
}

export function inspectQueryPlanText(
  queryName: string,
  detailLines: readonly string[],
): QueryPlanCheckResult {
  const planDetails = detailLines.map((l) => l.trim()).filter(Boolean)
  const hasUnindexedScan = hasUnindexedTableScan(planDetails)
  const hasTempBTreeSort = planDetails.some((l) => /\bUSE TEMP B-TREE\b/i.test(l))
  return {
    queryName,
    planDetails,
    hasUnindexedScan,
    hasTempBTreeSort,
  }
}

function isStageActiveForObject(spec: EcosystemObjectSpec, stage: EcosystemAuditStage): boolean {
  if (stage === "full") return true
  if (stage === "layer2") return spec.auditStage === "layer1" || spec.auditStage === "layer2"
  return spec.auditStage === "layer1"
}

export function validateEcosystemRegistry(): readonly EcosystemAuditFinding[] {
  const findings: EcosystemAuditFinding[] = []
  for (const name of CANONICAL_E4_SCHEMA_OBJECTS) {
    const spec = ECOSYSTEM_QUALIFICATION_REGISTRY[name]
    if (!spec) {
      findings.push({
        law: "EQL-1",
        severity: "error",
        objectName: name,
        code: "MISSING_REGISTRY_ENTRY",
        message: `Missing ECOSYSTEM_QUALIFICATION_REGISTRY metadata for ${name}`,
      })
      continue
    }
    if (!spec.hierarchyKey.trim() || spec.crossLayerLinks.length === 0) {
      findings.push({
        law: "EQL-1",
        severity: "error",
        objectName: name,
        code: "MISSING_HIERARCHY_OR_LINKS",
        message: `${name} must declare hierarchyKey and crossLayerLinks`,
      })
    }
    if (spec.producers.length === 0 || spec.consumers.length === 0) {
      findings.push({
        law: "EQL-1",
        severity: "error",
        objectName: name,
        code: "MISSING_PRODUCER_OR_CONSUMER",
        message: `${name} must declare at least one producer and one consumer`,
      })
    }
    if (spec.disclosureTiers.length === 0) {
      findings.push({
        law: "EQL-2",
        severity: "error",
        objectName: name,
        code: "MISSING_DISCLOSURE_TIER",
        message: `${name} must declare L0..L3 disclosureTiers`,
      })
    }
    if (spec.pipelineRole.length === 0 || spec.activationTrigger.length === 0) {
      findings.push({
        law: "EQL-3",
        severity: "error",
        objectName: name,
        code: "MISSING_PIPELINE_ROLE_OR_TRIGGER",
        message: `${name} must declare pipelineRole and activationTrigger`,
      })
    }
    if (spec.temporalColumns.length === 0) {
      findings.push({
        law: "EQL-4",
        severity: "error",
        objectName: name,
        code: "MISSING_TEMPORAL_COLUMNS",
        message: `${name} must declare temporalColumns`,
      })
    }
    if (spec.classificationIndexes.length === 0) {
      findings.push({
        law: "EQL-5",
        severity: "error",
        objectName: name,
        code: "MISSING_CLASSIFICATION_INDEXES",
        message: `${name} must declare classificationIndexes`,
      })
    }
  }
  return findings
}

export function evaluateEcosystemAuditReport(
  snapshot: EcosystemAuditSnapshot,
  stage: EcosystemAuditStage = "layer1",
): EcosystemAuditReport {
  const registryViolations = [...validateEcosystemRegistry()]
  const runtimeViolations: EcosystemAuditFinding[] = []
  const warnings: EcosystemAuditFinding[] = []

  const cpSet = new Set(snapshot.controlPlaneObjects.map((n) => n.toLowerCase()))
  const vecSet = new Set(snapshot.vectorObjects.map((n) => n.toLowerCase()))

  const missingObjects: string[] = []
  const unexpectedObjects: string[] = []

  for (const expected of CANONICAL_E4_CONTROL_PLANE_OBJECTS) {
    if (!cpSet.has(expected)) {
      missingObjects.push(expected)
      runtimeViolations.push({
        law: "EQL-1",
        severity: "error",
        objectName: expected,
        code: "MISSING_DDL_OBJECT",
        message: `control-plane.sqlite missing canonical object "${expected}"`,
      })
    }
  }
  for (const actual of cpSet) {
    if (!CANONICAL_E4_CONTROL_PLANE_OBJECTS.includes(actual as CanonicalE4ControlPlaneObject)) {
      unexpectedObjects.push(actual)
      runtimeViolations.push({
        law: "EQL-1",
        severity: "error",
        objectName: actual,
        code: "UNEXPECTED_DDL_OBJECT",
        message: `control-plane.sqlite contains unexpected object "${actual}"`,
      })
    }
  }

  for (const expected of CANONICAL_E4_VECTOR_OBJECTS) {
    if (!vecSet.has(expected)) {
      missingObjects.push(expected)
      runtimeViolations.push({
        law: "EQL-5",
        severity: "error",
        objectName: expected,
        code: "MISSING_VECTOR_OBJECT",
        message: `vectors.sqlite missing canonical object "${expected}"`,
      })
    }
  }
  for (const actual of vecSet) {
    if (!CANONICAL_E4_VECTOR_OBJECTS.includes(actual as CanonicalE4VectorObject)) {
      unexpectedObjects.push(actual)
      runtimeViolations.push({
        law: "EQL-5",
        severity: "error",
        objectName: actual,
        code: "UNEXPECTED_VECTOR_OBJECT",
        message: `vectors.sqlite contains unexpected object "${actual}"`,
      })
    }
  }

  if (snapshot.userVersion !== undefined && snapshot.userVersion < 4) {
    runtimeViolations.push({
      law: "EQL-3",
      severity: "error",
      objectName: null,
      code: "STALE_USER_VERSION",
      message: `control-plane.sqlite PRAGMA user_version=${snapshot.userVersion} (expected >= 4)`,
    })
  }

  if (snapshot.autoVacuumMode !== undefined && snapshot.autoVacuumMode !== 2) {
    runtimeViolations.push({
      law: "EQL-3",
      severity: "error",
      objectName: null,
      code: "AUTO_VACUUM_NOT_INCREMENTAL",
      message: `control-plane.sqlite PRAGMA auto_vacuum=${snapshot.autoVacuumMode} (expected 2 / INCREMENTAL)`,
    })
  }

  for (const fkViolation of snapshot.foreignKeyViolations ?? []) {
    runtimeViolations.push({
      law: "EQL-1",
      severity: "error",
      objectName: null,
      code: "FOREIGN_KEY_VIOLATION",
      message: fkViolation,
    })
  }

  for (const qp of snapshot.queryPlans ?? []) {
    const unindexed = qp.hasUnindexedScan || hasUnindexedTableScan(qp.planDetails)
    if (unindexed) {
      runtimeViolations.push({
        law: "EQL-5",
        severity: "error",
        objectName: null,
        code: "UNINDEXED_SCAN",
        message: `Query "${qp.queryName}" triggered unindexed SCAN: ${qp.planDetails.join(" | ")}`,
      })
    }
    if (qp.hasTempBTreeSort) {
      runtimeViolations.push({
        law: "EQL-5",
        severity: "error",
        objectName: null,
        code: "TEMP_BTREE_SORT",
        message: `Query "${qp.queryName}" uses TEMP B-TREE sort: ${qp.planDetails.join(" | ")}`,
      })
    }
  }

  const activeStageObjects = CANONICAL_E4_SCHEMA_OBJECTS.filter((name) =>
    isStageActiveForObject(ECOSYSTEM_QUALIFICATION_REGISTRY[name], stage),
  )

  if (snapshot.objectStats) {
    for (const name of activeStageObjects) {
      const stats = snapshot.objectStats[name]
      if (!stats) {
        runtimeViolations.push({
          law: "EQL-1",
          severity: "error",
          objectName: name,
          code: "MISSING_OBJECT_STATS",
          message: `Active ${stage}-stage object "${name}" missing runtime stats`,
        })
        continue
      }
      const hasProducer = stats.producerObserved ?? stats.rowCount > 0
      const hasConsumer = stats.consumerObserved ?? stats.rowCount > 0
      const isCleanEmptyLearnedPattern = name === "learned_pattern" && stats.rowCount === 0
      if (!hasProducer) {
        const finding: EcosystemAuditFinding = {
          law: "EQL-1",
          severity: isCleanEmptyLearnedPattern ? "warning" : "error",
          objectName: name,
          code: "INACTIVE_PRODUCER",
          message: `Active ${stage}-stage object "${name}" has no observed producer or rows`,
        }
        if (isCleanEmptyLearnedPattern) warnings.push(finding)
        else runtimeViolations.push(finding)
      }
      if (!hasConsumer) {
        const finding: EcosystemAuditFinding = {
          law: "EQL-1",
          severity: isCleanEmptyLearnedPattern ? "warning" : "error",
          objectName: name,
          code: "INACTIVE_CONSUMER",
          message: `Active ${stage}-stage object "${name}" has no observed consumer or rows`,
        }
        if (isCleanEmptyLearnedPattern) warnings.push(finding)
        else runtimeViolations.push(finding)
      }
    }
  }

  if (stage === "full" && snapshot.tunnelCount === 0) {
    warnings.push({
      law: "EQL-1",
      severity: "warning",
      objectName: "ecosystem_edge",
      code: "NO_TUNNELS_OBSERVED",
      message: "No cross-room or cross-wing MemoryTunnel edges observed at full stage",
    })
  }

  missingObjects.sort()
  unexpectedObjects.sort()

  const ok = registryViolations.length === 0 && runtimeViolations.length === 0
  const summary = ok
    ? `Ecosystem EQL-1..5 audit (${stage}) passed across ${CANONICAL_E4_SCHEMA_OBJECTS.length} objects (${activeStageObjects.length} active-stage verified).`
    : `Ecosystem EQL-1..5 audit (${stage}) failed: ${registryViolations.length} registry, ${runtimeViolations.length} runtime violation(s).`

  return {
    ok,
    stage,
    checkedObjects: CANONICAL_E4_SCHEMA_OBJECTS.length,
    activeStageObjects,
    missingObjects,
    unexpectedObjects,
    registryViolations,
    runtimeViolations,
    warnings,
    summary,
  }
}
