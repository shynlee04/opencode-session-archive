export type ChangeSector = "code" | "test" | "docs" | "config" | "infra" | "generated"
export type DeltaMateriality = "material" | "context" | "noise" | "blocked"
export type ProjectInitStage = "A_deterministic" | "B_enriched"
export type ModuleKind = "workspace" | "app" | "service" | "package" | "domain" | "shared" | "infra"
export type ModuleSource = "deterministic" | "agent_enriched"
export type RepoDocKind =
  | "constitution"
  | "architecture"
  | "adr"
  | "spec"
  | "plan"
  | "ticket"
  | "runbook"
  | "ci"
  | "readme"
  | "notes"
  | "unknown"
export type RepoDocFreshness = "current" | "code_drifted" | "stale"
export type WorkUnitKind = "epic" | "milestone" | "pr" | "ticket" | "branch_goal" | "adhoc"
export type WorkUnitStatus =
  | "discovered"
  | "active"
  | "blocked"
  | "engineering_verified"
  | "uat_pending"
  | "done"
  | "superseded"
export type ExecutionRunMode = "interactive" | "teamwork" | "boost" | "swarm" | "subagent" | "headless"
export type ExecutionRunStatus =
  | "running"
  | "waiting_human"
  | "compacting"
  | "idle"
  | "completed"
  | "failed"
  | "cancelled"
  | "stale_snapshot"
export type GitFileOp = "A" | "M" | "D" | "R"
export type CompactionEpochKind = "auto" | "manual" | "checkpoint" | "handoff"
export type StalenessVerdict = "VALID" | "BEHIND_CLEAN" | "PARTIAL_DRIFT" | "SUPERSEDED"
export type ReceiptOutcome = "pass" | "fail" | "timeout" | "cancelled"
export type ReceiptOrigin = "observed_tool" | "cli" | "hook" | "ci"
export type VerificationScope = "full_gate" | "suite_test" | "targeted_test" | "typecheck" | "lint" | "build"
export type CaptureTiming = "synchronous" | "polled_log"
export type ReceiptFreshness = "current" | "stale_by_commit" | "stale_by_edit" | "missing"
export type ReceiptHealthOutcome = ReceiptOutcome | "missing"
export type ReceiptHealthStatus =
  | "pass"
  | "partial_pass"
  | "fail"
  | "timeout"
  | "cancelled"
  | "stale"
  | "missing"
export type ReceiptBadgeStatus = "PASS" | "STALE" | "NO_RECEIPT"

export interface ReceiptLaneSummary {
  readonly scope: VerificationScope
  readonly outcome: ReceiptHealthOutcome
  readonly freshness: ReceiptFreshness
  readonly receiptId: string | null
  readonly command: string | null
  readonly executedAt: number | null
  readonly completedAt: number | null
  readonly gitHeadSha: string | null
}

export interface ReceiptHealth {
  readonly status: ReceiptHealthStatus
  readonly outcome: ReceiptHealthOutcome
  readonly freshness: ReceiptFreshness
  readonly dominantScope: VerificationScope | null
  readonly dominantReceiptId: string | null
  readonly gitHeadSha: string | null
  readonly closeoutReady: boolean
  readonly lanes: Readonly<Record<VerificationScope, ReceiptLaneSummary>>
  readonly failingScopes: readonly VerificationScope[]
  readonly timedOutScopes: readonly VerificationScope[]
  readonly staleScopes: readonly VerificationScope[]
  readonly summary: string
}
export type LearnedPatternCategory = "pitfall" | "build" | "test" | "contract" | "tool_quirk"
export type RetrospectiveNoteKind = "decision" | "retrospective"
export type RetrospectiveNoteScope = "project" | "module" | "harness" | "loop"
export type RetrospectiveNoteStatus = "active" | "promoted" | "superseded" | "obsolete"
export type AutoSplitVerdict = "stay" | "suggest_split" | "strong_split"
export type AutoSplitSignalKind =
  | "STALE_RESUMPTION"
  | "WINDOW_FATIGUE"
  | "TOPIC_SWITCH"
  | "MULTI_SLICE_SPLIT"

// --- E4 Canonical Domain Types ---

export type DevelopmentStage =
  | "intake"
  | "research"
  | "design"
  | "spec"
  | "implement"
  | "review"
  | "remediate"
  | "verify"
  | "commit"
  | "uat"
  | "closed"

export type LivingArtifactFamily =
  | "constitution"
  | "skeleton"
  | "domain_vocabulary"
  | "architecture_decision"
  | "product_breakdown"
  | "execution_plan"
  | "ticket"
  | "discovery_research"
  | "quality_loop_artifact"

export type DocFactVerdict = "GROUNDED" | "PARTIAL_DRIFT" | "CONTRADICTS_CODE" | "NOISE"
export type AdmittedDocFactVerdict = Exclude<DocFactVerdict, "NOISE">

export type WorkflowContractTier = "0_default" | "1_standardized"

export type ArtifactLifecycleStatus = "draft" | "active" | "verified" | "superseded" | "archived"

export type IntentClass =
  | "new_capability"
  | "architecture_redesign"
  | "bug_fix"
  | "bug_triage"
  | "deep_debug"
  | "spec_slicing"
  | "slice_implementation"
  | "audit_review"
  | "refactor"
  | "verification_gate"
  | "atomic_commit_closure"
  | "uat_acceptance"
  | "doc_alignment"
  | "onboarding"
  | "continuation"

export type WorkflowLoopKind =
  | "delivery"
  | "discovery"
  | "research"
  | "design"
  | "breakdown"
  | "spec"
  | "ticket_sync"
  | "implement"
  | "tdd"
  | "review_remediate"
  | "debug"
  | "verify"
  | "commit"
  | "uat"
  | "triage"
  | "handoff"

export type OrchestrationPattern =
  | "interactive"
  | "teamwork"
  | "boost"
  | "swarm"
  | "workflow"
  | "subagent"
  | "headless"

export type EcosystemEdgeKind =
  | "imports"
  | "contract_ref"
  | "test_covers"
  | "specifies"
  | "breaks_down_to"
  | "implements"
  | "blocks"
  | "verifies"
  | "reads_artifact"
  | "mutates_artifact"
  | "touches_module"
  | "produces_commit"
  | "gated_by_receipt"
  | "impacts_downstream"
  | "precedes_loop"
  | "splits_from"
  | "continues"
  | "supersedes"
  | "conflicts_with"
  | "tunnel_structural"
  | "tunnel_similar"

export type ClassificationTagNamespace =
  | "github_label"
  | "triage_role"
  | "actor_role"
  | "skill"
  | "loop_tag"
  | "domain_facet"

export type TriageRole =
  | "needs-triage"
  | "needs-info"
  | "ready-for-agent"
  | "ready-for-human"
  | "wontfix"

export type MultiFactorStalenessVerdict =
  | "VALID"
  | "BEHIND_CLEAN"
  | "PARTIAL_DRIFT"
  | "PRECEDENT_INVALIDATED"
  | "SUPERSEDED"

export type ConflictVerdict =
  | "NONE"
  | "CONCURRENT_WRITER_OVERLAP"
  | "ARTIFACT_CODE_CONTRADICTION"
  | "DECISION_CONTRADICTION"
  | "GATE_REGRESSION"

export type PalaceHall =
  | "code_contracts"
  | "living_artifacts"
  | "glossary_terms"
  | "loops_gates"
  | "turns_intents"
  | "deliverables"
  | "commits_trailers"
  | "decisions_patterns"

export interface LivingArtifactRecord {
  readonly artifact_id: string
  readonly project_id: string
  readonly parent_artifact_id: string | null
  readonly owning_module_id: string | null
  readonly workstream_id: string | null
  readonly last_mutating_loop_id: string | null
  readonly rel_path: string
  readonly artifact_family: LivingArtifactFamily
  readonly artifact_subtype: string
  readonly title: string
  readonly lifecycle_status: ArtifactLifecycleStatus
  readonly fact_verdict: AdmittedDocFactVerdict
  readonly staleness_verdict: MultiFactorStalenessVerdict
  readonly conflict_state: ConflictVerdict
  readonly covered_digest: string | null
  readonly github_issue_num: number | null
  readonly semantic_hash: string
  readonly content_sha256: string
  readonly checked_at_head_sha: string | null
  readonly created_at: number
  readonly updated_at: number
  readonly ended_at: number | null
  readonly lifecycle_duration_ms: number
  readonly last_verified_at: number
}

export interface ClassificationTagRecord {
  readonly tag_id?: string
  readonly project_id: string
  readonly entity_kind: string
  readonly entity_id: string
  readonly tag_namespace: ClassificationTagNamespace
  readonly tag_value: string
  readonly source: string
  readonly applied_at: number
  readonly valid_to: number | null
  readonly duration_ms: number
}

export interface ProjectRecord {
  readonly project_id: string
  readonly canonical_root: string
  readonly name: string
  readonly git_remote_fp: string | null
  readonly default_branch: string
  readonly init_stage: ProjectInitStage
  readonly last_head_sha: string | null
  readonly updated_at: number
}

export interface WorktreeRecord {
  readonly worktree_id: string
  readonly project_id: string
  readonly path: string
  readonly branch: string | null
  readonly head_sha: string | null
  readonly upstream_ref: string | null
  readonly ahead_count: number
  readonly behind_count: number
  readonly material_dirty_count: number
  readonly noise_dirty_count: number
  readonly tree_digest: string | null
  readonly updated_at: number
}

export interface CommitBatchRecord {
  readonly batch_id: string
  readonly project_id: string
  readonly work_unit_id: string | null
  readonly commit_sha: string
  readonly parent_shas_json: string
  readonly tree_sha: string
  readonly patch_id: string | null
  readonly seq_order: number
  readonly sector: ChangeSector
  readonly module_id: string | null
  readonly author_name: string
  readonly author_email: string
  readonly pr_number: number | null
  readonly trailers_json: string
  readonly attributed_harness: string
  readonly attributed_run_id: string | null
  readonly file_count: number
  readonly additions: number
  readonly deletions: number
  readonly paths_json: string
  readonly summary: string
  readonly is_reachable: 0 | 1
  readonly superseded_by_sha: string | null
  readonly committed_at: number
}

export interface GitFileEventRecord {
  readonly project_id: string
  readonly rel_path: string
  readonly commit_sha: string
  readonly op: GitFileOp
  readonly old_path: string | null
  readonly sector: ChangeSector
  readonly module_id: string | null
  readonly additions: number
  readonly deletions: number
  readonly committed_at: number
}

export interface WorkingTreeDeltaRecord {
  readonly worktree_id: string
  readonly rel_path: string
  readonly base_head_sha: string | null
  readonly op: string
  readonly sector: ChangeSector
  readonly module_id: string | null
  readonly materiality: DeltaMateriality
  readonly attribution_kind: string
  readonly attributing_run_id: string | null
  readonly content_sha256: string | null
  readonly updated_at: number
}

export interface ModuleNodeRecord {
  readonly module_id: string
  readonly project_id: string
  readonly root_path: string
  readonly name: string
  readonly kind: ModuleKind
  readonly language_primary: string
  readonly manifest_path: string | null
  readonly entrypoints_json: string
  readonly test_commands_json: string
  readonly owner_hint: string | null
  readonly loc_approx: number
  readonly source: ModuleSource
  readonly updated_commit_sha: string | null
}

export interface RepoDocRecord {
  readonly doc_id: string
  readonly project_id: string
  readonly rel_path: string
  readonly inferred_kind: RepoDocKind
  readonly title: string
  readonly headings_json: string
  readonly summary_1line: string
  readonly content_sha256: string
  readonly last_commit_sha: string | null
  readonly linked_modules_json: string
  readonly freshness_state: RepoDocFreshness
  readonly updated_at: number
}

export interface CoChangeEdgeRecord {
  readonly project_id: string
  readonly path_a: string
  readonly path_b: string
  readonly co_commits: number
  readonly prob_a_given_b: number
  readonly prob_b_given_a: number
  readonly updated_at: number
}

export interface WorkUnitRecord {
  readonly work_unit_id: string
  readonly project_id: string
  readonly slug: string
  readonly title: string
  readonly kind: WorkUnitKind
  readonly external_ref: string | null
  readonly status: WorkUnitStatus
  readonly branch: string | null
  readonly base_commit_sha: string | null
  readonly latest_commit_sha: string | null
  readonly target_modules_json: string
  readonly updated_at: number
}

export interface ExecutionRunRecord {
  readonly run_id: string
  readonly project_id: string
  readonly work_unit_id: string | null
  readonly root_run_id: string
  readonly parent_run_id: string | null
  readonly supersedes_run_id: string | null
  readonly depth: number
  readonly harness: string
  readonly driver: string
  readonly mode: ExecutionRunMode
  readonly role: string
  readonly model_ref: string | null
  readonly worktree_id: string | null
  readonly title: string
  readonly status: ExecutionRunStatus
  readonly native_uri: string
  readonly start_head_sha: string | null
  readonly last_head_sha: string | null
  readonly step_count: number
  readonly tok_in: number
  readonly tok_cache_read: number
  readonly tok_out: number
  readonly started_at: number
  readonly last_active_at: number
}

export interface ForeignRunLinkRecord {
  readonly host_run_id: string
  readonly foreign_run_id: string
  readonly harness: string
  readonly link_kind: string
  readonly observed_at: number
}

export interface CompactionEpochRecord {
  readonly epoch_id: string
  readonly run_id: string
  readonly project_id: string
  readonly seq: number
  readonly kind: CompactionEpochKind
  readonly git_head_sha: string
  readonly worktree_tree_sha: string
  readonly summary_md: string
  readonly touched_paths_json: string
  readonly decisions_json: string
  readonly open_blockers_json: string
  readonly raw_source_ref: string | null
  readonly created_at: number
}

export interface GraphEdgeRecord {
  readonly src_id: string
  readonly dst_id: string
  readonly edge_kind: string
  readonly weight: number
  readonly confidence: number
  readonly evidence_ref: string | null
  readonly updated_at: number
}

export interface VerificationReceiptRecord {
  readonly receipt_id: string
  readonly project_id: string
  readonly work_unit_id: string | null
  readonly workstream_id?: string | null
  readonly workflow_loop_id?: string | null
  readonly run_id: string | null
  readonly module_id: string | null
  readonly command: string
  readonly exit_code: number
  readonly outcome: ReceiptOutcome
  readonly git_head_sha: string
  readonly dirty_tree_digest: string
  readonly covered_paths_sha256_json: string
  readonly duration_ms: number
  readonly error_sig_normalized: string | null
  readonly output_excerpt: string
  readonly origin: ReceiptOrigin
  readonly receipt_scope?: VerificationScope
  readonly capture_timing?: CaptureTiming
  readonly freshness_state?: ReceiptFreshness
  readonly started_at?: number
  readonly completed_at?: number
  readonly executed_at: number
  readonly is_stale: 0 | 1
}

export interface LearnedPatternRecord {
  readonly pattern_id: string
  readonly project_id: string
  readonly module_id: string | null
  readonly category: LearnedPatternCategory
  readonly trigger_glob: string
  readonly normalized_sig: string
  readonly symptom: string
  readonly root_cause: string
  readonly failing_receipt_id: string | null
  readonly repair_diff_summary: string
  readonly repair_commit_sha: string | null
  readonly passing_receipt_id: string | null
  readonly fix_rule: string
  readonly occurrences: number
  readonly last_seen_at: number
}

export interface RetrospectiveNoteRecord {
  readonly retro_id: string
  readonly project_id: string
  readonly kind: RetrospectiveNoteKind
  readonly scope: RetrospectiveNoteScope
  readonly target_ref: string
  readonly category: string
  readonly summary: string
  readonly evidence_ref: string
  readonly status: RetrospectiveNoteStatus
  readonly updated_at: number
}

// --- E4 Engine B Domain Records (Workstream, WorkflowLoop, TurnAnchor, TaskDispatch, HandoffBundle) ---

export type WorkstreamKind = WorkUnitKind | "investigation" | "feature" | "bug" | "refactor"
export type WorkstreamStatus = WorkUnitStatus
export type AssignmentState = "confirmed" | "ambiguous"
export type PivotKind = "initial" | "refine" | "pivot" | "reject" | "approve" | "steer"
export type WorkflowLoopPreflightStatus = "none" | "pending" | "passed" | "failed" | "waived"
export type WorkflowLoopExitStatus =
  | "open"
  | "passed"
  | "failed"
  | "blocked"
  | "changes_requested"
  | "uat_pending"
  | "closed"

export type E4AutoSplitSignalKind =
  | "COMMIT_STAGE_CLOSED"
  | "STAGE_TRANSITION"
  | "INTENT_PIVOT"
  | "STALE_RESUMPTION"
  | "WINDOW_FATIGUE"
  | "MULTI_SLICE_SPLIT"

export type StalenessFactorName =
  | "temporal_validity"
  | "git_ancestry_delta"
  | "structural_drift"
  | "precedent_causality"
  | "hierarchy_propagation"
  | "concurrent_conflict"

export interface StalenessFactorReason {
  readonly factor: StalenessFactorName
  readonly triggered: boolean
  readonly verdictContribution: MultiFactorStalenessVerdict
  readonly conflictContribution: ConflictVerdict
  readonly reason: string
}

export interface WorkstreamRecord {
  readonly workstream_id: string
  readonly project_id: string
  readonly parent_workstream_id: string | null
  readonly slug: string
  readonly title: string
  readonly kind: WorkstreamKind
  readonly external_ref: string | null
  readonly current_stage: DevelopmentStage
  readonly status: WorkstreamStatus
  readonly assignment_state: AssignmentState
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
  readonly preflight_gate_status: WorkflowLoopPreflightStatus
  readonly preflight_evidence_json: string
  readonly exit_gate_status: WorkflowLoopExitStatus
  readonly next_recommended_loop_kind: WorkflowLoopKind | null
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
  readonly pivot_kind: PivotKind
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
  readonly trigger_signal: E4AutoSplitSignalKind | string
  readonly stage_from: DevelopmentStage
  readonly stage_to: DevelopmentStage
  readonly delivery_status: "prepared" | "dispatched" | "bound" | "expired" | "cancelled"
  readonly manifest_path: string
  readonly attachments_json: string
  readonly git_head_sha: string
  readonly dirty_tree_digest: string
  readonly created_at: number
  readonly bound_at: number | null
  readonly duration_ms: number
}
