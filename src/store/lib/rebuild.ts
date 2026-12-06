import type { Database } from "bun:sqlite"
import { existsSync, renameSync, rmSync } from "node:fs"
import path from "node:path"
import {
  ValidationError,
  classifyTestCommandScope,
  type ClassificationTagRecord,
  type CommitBatchRecord,
  type CompactionEpochRecord,
  type ExecutionRunRecord,
  type ForeignRunLinkRecord,
  type GraphEdgeRecord,
  type LearnedPatternRecord,
  type LivingArtifactRecord,
  type RepoDocRecord,
  type RetrospectiveNoteRecord,
  type RetrospectiveNoteScope,
  type VerificationReceiptRecord,
  type WorkUnitRecord,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import { upsertFtsEntry } from "./fts.ts"
import { listTableRowCountsFromDb, type TableRowCountsResult } from "./queries.ts"
import type { BlobParseCacheRecord, ModuleNodeE4Record, WorktreeFileEntryRecord } from "./queries-atlas.ts"
import type {
  EcosystemEdgeRecord,
  HandoffBundleRecord,
  TaskDispatchRecord,
  TurnAnchorRecord,
  WorkflowLoopRecord,
  WorkstreamRecord,
} from "./queries-artifacts.ts"
import {
  getUpsertSqlForTable,
  joinJsonArrayText,
  readPortableDecisions,
  readPortablePatterns,
  upsertBlobParseCacheBatch,
  upsertClassificationTag,
  upsertClassificationTagsBatch,
  upsertCoChangeEdgesBatch,
  upsertCommitBatchesBatch,
  upsertE4FtsEntry,
  upsertEcosystemEdge,
  upsertEcosystemEdgesBatch,
  upsertGitFileEventsBatch,
  upsertGraphEdge,
  upsertLivingArtifactsBatch,
  upsertModuleNode,
  upsertProject,
  upsertRepoDocsBatch,
  upsertWorkingTreeDelta,
  upsertWorktree,
  upsertWorktreeFileEntriesBatch,
  type CoChangeEdgeE4Input,
  type CommitBatchE4Input,
  type GitFileEventE4Input,
  type ProjectE4Input,
  type WorkingTreeDeltaE4Input,
  type WorktreeE4Input,
} from "./rebuild-atlas.ts"
export {
  upsertClassificationTag,
  upsertClassificationTagsBatch,
  upsertEcosystemEdge,
  upsertEcosystemEdgesBatch,
  upsertGraphEdge,
} from "./rebuild-atlas.ts"
import { writeMarkdownViews } from "./views.ts"
import {
  checkpointAndClose,
  ensurePrivateParentDir,
  openControlPlaneStore,
  resolveControlPlaneDbPath,
  resolveHivemindHome,
  runImmediate,
} from "./wal.ts"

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

const UPSERT_EXECUTION_RUN_SQL = `
INSERT INTO execution_run (
  run_id, project_id, workstream_id, workflow_loop_id, root_run_id, parent_run_id,
  supersedes_run_id, depth, harness, driver, mode, role, model_ref, worktree_id,
  canonical_namespace, assignment_state, candidate_workstream_ids_json, title, status,
  native_uri, start_head_sha, end_head_sha, step_count, tok_in, tok_cache_read, tok_out,
  created_at, active_started_at, completed_at, duration_ms, last_event_at
)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(run_id) DO UPDATE SET
  project_id = excluded.project_id,
  workstream_id = excluded.workstream_id,
  workflow_loop_id = COALESCE(excluded.workflow_loop_id, execution_run.workflow_loop_id),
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
  canonical_namespace = COALESCE(excluded.canonical_namespace, execution_run.canonical_namespace),
  assignment_state = excluded.assignment_state,
  candidate_workstream_ids_json = excluded.candidate_workstream_ids_json,
  title = excluded.title,
  status = excluded.status,
  native_uri = excluded.native_uri,
  start_head_sha = COALESCE(execution_run.start_head_sha, excluded.start_head_sha),
  end_head_sha = CASE
    WHEN excluded.last_event_at > execution_run.last_event_at AND excluded.end_head_sha IS NOT NULL THEN excluded.end_head_sha
    ELSE COALESCE(execution_run.end_head_sha, excluded.end_head_sha)
  END,
  step_count = excluded.step_count,
  tok_in = excluded.tok_in,
  tok_cache_read = excluded.tok_cache_read,
  tok_out = excluded.tok_out,
  active_started_at = CASE
    WHEN execution_run.active_started_at > 0 THEN execution_run.active_started_at
    ELSE excluded.active_started_at
  END,
  completed_at = COALESCE(excluded.completed_at, execution_run.completed_at),
  duration_ms = excluded.duration_ms,
  last_event_at = excluded.last_event_at
`

export type ExecutionRunE4Input = ExecutionRunRecord & {
  readonly workstream_id?: string | null
  readonly workflow_loop_id?: string | null
  readonly canonical_namespace?: string | null
  readonly assignment_state?: "confirmed" | "ambiguous"
  readonly candidate_workstream_ids_json?: string
  readonly end_head_sha?: string | null
  readonly created_at?: number
  readonly active_started_at?: number
  readonly completed_at?: number | null
  readonly duration_ms?: number
  readonly last_event_at?: number
}

export type ForeignRunLinkE4Input = ForeignRunLinkRecord & {
  readonly project_id?: string
  readonly foreign_harness?: string
  readonly bridge_kind?: string
  readonly linked_at?: number
  readonly last_verified_at?: number
  readonly valid_to?: number | null
  readonly duration_ms?: number
}

export type CompactionEpochE4Input = CompactionEpochRecord & {
  readonly content_fingerprint?: string
  readonly started_at?: number
  readonly ended_at?: number
  readonly duration_ms?: number
}

export type LearnedPatternE4Input = LearnedPatternRecord & {
  readonly first_seen_at?: number
  readonly valid_from?: number
  readonly valid_to?: number | null
  readonly duration_ms?: number
}

export type RetrospectiveNoteE4Input = Omit<RetrospectiveNoteRecord, "scope"> & {
  readonly scope: RetrospectiveNoteScope | "loop"
  readonly workflow_loop_id?: string | null
  readonly superseded_by_id?: string | null
  readonly created_at?: number
  readonly valid_from?: number
  readonly valid_to?: number | null
  readonly duration_ms?: number
}

export function upsertWorkstream(db: Database, r: WorkstreamRecord): void {
  runImmediate(db, () => {
    db.query(getUpsertSqlForTable("workstream", ["workstream_id"])).run(
      r.workstream_id, r.project_id, r.parent_workstream_id, r.slug, r.title, r.kind,
      r.external_ref, r.current_stage, r.status, r.assignment_state,
      r.candidate_workstream_ids_json, r.branch, r.base_commit_sha, r.latest_commit_sha,
      r.target_modules_json, r.staleness_verdict, r.conflict_state,
      r.started_at, r.ended_at, r.duration_ms, r.last_active_at, r.updated_at,
    )
    upsertE4FtsEntry(db, {
      entityId: r.workstream_id,
      entityKind: "workstream",
      projectId: r.project_id,
      title: r.title,
      body: [r.kind, r.current_stage, r.status, r.slug, r.external_ref ?? "", r.branch ?? ""].join(" "),
      paths: joinJsonArrayText(r.target_modules_json),
    })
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
  runImmediate(db, () => {
    db.query(getUpsertSqlForTable("workflow_loop", ["workflow_loop_id"])).run(
      r.workflow_loop_id, r.parent_loop_id, r.root_loop_id, r.preceding_loop_id, r.depth,
      r.iteration_seq, r.project_id, r.workstream_id, r.primary_run_id, r.loop_kind,
      r.orchestration_pattern, r.intent_class, r.stage, r.primary_actor_role,
      r.preflight_gate_status, r.preflight_evidence_json, r.exit_gate_status,
      r.next_recommended_loop_kind, r.next_continuation_target, r.staleness_verdict,
      r.conflict_state, r.started_at, r.ended_at, r.duration_ms, r.updated_at,
    )
    upsertE4FtsEntry(db, {
      entityId: r.workflow_loop_id,
      entityKind: "workflow_loop",
      projectId: r.project_id,
      title: `${r.loop_kind} (${r.orchestration_pattern}) #${r.iteration_seq}`,
      body: [r.intent_class, r.stage, r.primary_actor_role, r.exit_gate_status, r.next_continuation_target ?? ""].join(" "),
      paths: "",
    })
  })
}

export function upsertExecutionRun(db: Database, r: ExecutionRunE4Input): void {
  const createdAt = r.created_at ?? r.started_at
  const activeStartedAt = r.active_started_at ?? r.started_at
  const lastEventAt = r.last_event_at ?? r.last_active_at
  const completedAt =
    r.completed_at !== undefined
      ? r.completed_at
      : r.status === "completed" || r.status === "failed" || r.status === "cancelled"
        ? lastEventAt
        : null
  const durationMs =
    r.duration_ms ?? (completedAt !== null ? Math.max(0, completedAt - createdAt) : Math.max(0, lastEventAt - createdAt))
  const workstreamId = r.workstream_id !== undefined ? r.workstream_id : r.work_unit_id

  runImmediate(db, () => {
    db.query(UPSERT_EXECUTION_RUN_SQL).run(
      r.run_id, r.project_id, workstreamId, r.workflow_loop_id ?? null, r.root_run_id,
      r.parent_run_id, r.supersedes_run_id, r.depth, r.harness, r.driver, r.mode, r.role,
      r.model_ref, r.worktree_id, r.canonical_namespace ?? null, r.assignment_state ?? "confirmed",
      r.candidate_workstream_ids_json ?? "[]", r.title, r.status, r.native_uri, r.start_head_sha,
      r.end_head_sha !== undefined ? r.end_head_sha : r.last_head_sha, r.step_count, r.tok_in,
      r.tok_cache_read, r.tok_out, createdAt, activeStartedAt, completedAt, durationMs, lastEventAt,
    )
    if (r.supersedes_run_id) {
      upsertEcosystemEdge(db, {
        src_id: r.run_id, dst_id: r.supersedes_run_id, src_kind: "execution_run",
        dst_kind: "execution_run", edge_kind: "supersedes", src_project_id: r.project_id,
        dst_project_id: r.project_id, is_tunnel: 0, weight: 1.0, confidence: 1.0,
        evidence_ref: null, superseded_by_id: null, created_at: lastEventAt,
        updated_at: lastEventAt, valid_from: lastEventAt, valid_to: null, duration_ms: 0,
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

export function upsertForeignRunLink(db: Database, r: ForeignRunLinkE4Input): void {
  runImmediate(db, () => {
    let projectId = r.project_id
    if (!projectId) {
      const host = db.query("SELECT project_id FROM execution_run WHERE run_id = ?").get(r.host_run_id) as {
        project_id: string
      } | null
      projectId = host?.project_id ?? ""
    }
    const linkedAt = r.linked_at ?? r.observed_at
    const lastVerifiedAt = r.last_verified_at ?? r.observed_at
    db.query(getUpsertSqlForTable("foreign_run_link", ["host_run_id", "foreign_run_id"])).run(
      r.host_run_id, r.foreign_run_id, projectId, r.foreign_harness ?? r.harness,
      r.bridge_kind ?? r.link_kind, linkedAt, lastVerifiedAt, r.valid_to ?? null,
      r.duration_ms ?? Math.max(0, lastVerifiedAt - linkedAt),
    )
  })
}

export function upsertTurnAnchor(db: Database, r: TurnAnchorRecord): void {
  runImmediate(db, () => {
    db.query(getUpsertSqlForTable("turn_anchor", ["turn_id"])).run(
      r.turn_id, r.run_id, r.project_id, r.workflow_loop_id, r.turn_seq, r.pivot_kind,
      r.intent_class, r.intent_summary, r.rejected_claims_json, r.attachment_refs_json,
      r.assistant_outcome_summary, r.started_at, r.ended_at, r.duration_ms,
    )
    upsertE4FtsEntry(db, {
      entityId: r.turn_id,
      entityKind: "turn_anchor",
      projectId: r.project_id,
      title: `Turn ${r.turn_seq} (${r.pivot_kind}): ${r.intent_summary.slice(0, 80)}`,
      body: [r.intent_class, r.intent_summary, joinJsonArrayText(r.rejected_claims_json), r.assistant_outcome_summary].join(" "),
      paths: "",
    })
  })
}

export function upsertTaskDispatch(db: Database, r: TaskDispatchRecord): void {
  runImmediate(db, () => {
    db.query(getUpsertSqlForTable("task_dispatch", ["dispatch_id"])).run(
      r.dispatch_id, r.project_id, r.parent_run_id, r.turn_seq, r.child_run_id,
      r.workflow_loop_id, r.role, r.model_ref, r.task_title, r.task_prompt_anchor,
      r.scope_paths_json, r.reported_outcome, r.verified_outcome, r.commit_shas_json,
      r.deliverable_card_path, r.started_at, r.ended_at, r.duration_ms,
    )
    upsertE4FtsEntry(db, {
      entityId: r.dispatch_id,
      entityKind: "task_dispatch",
      projectId: r.project_id,
      title: `${r.role}: ${r.task_title}`,
      body: [r.task_prompt_anchor, r.reported_outcome, r.verified_outcome, r.model_ref ?? ""].join(" "),
      paths: joinJsonArrayText(r.scope_paths_json),
    })
  })
}

export function upsertCompactionEpoch(db: Database, r: CompactionEpochE4Input): void {
  const startedAt = r.started_at ?? r.created_at
  const endedAt = r.ended_at ?? r.created_at
  const fingerprint =
    r.content_fingerprint ?? sha256Hex(`${r.epoch_id}\0${r.summary_md}\0${r.touched_paths_json}`)
  runImmediate(db, () => {
    db.query(getUpsertSqlForTable("compaction_epoch", ["epoch_id"])).run(
      r.epoch_id, r.run_id, r.project_id, r.seq, r.kind, r.git_head_sha, r.worktree_tree_sha,
      r.summary_md, r.touched_paths_json, r.decisions_json, r.open_blockers_json,
      r.raw_source_ref, fingerprint, startedAt, endedAt,
      r.duration_ms ?? Math.max(0, endedAt - startedAt),
    )
    upsertFtsEntry(db, {
      entityId: r.epoch_id,
      entityKind: "compaction_epoch",
      projectId: r.project_id,
      title: `Epoch ${r.seq} (${r.kind})`,
      body: [r.summary_md, joinJsonArrayText(r.decisions_json), joinJsonArrayText(r.open_blockers_json)].join(" "),
      paths: joinJsonArrayText(r.touched_paths_json),
    })
  })
}

export function upsertHandoffBundle(db: Database, r: HandoffBundleRecord): void {
  runImmediate(db, () => {
    db.query(getUpsertSqlForTable("handoff_bundle", ["handoff_id"])).run(
      r.handoff_id, r.project_id, r.workstream_id, r.source_run_id, r.target_run_id,
      r.source_loop_id, r.target_loop_id, r.trigger_signal, r.stage_from, r.stage_to,
      r.delivery_status, r.manifest_path, r.attachments_json, r.git_head_sha,
      r.dirty_tree_digest, r.created_at, r.bound_at, r.duration_ms,
    )
    upsertE4FtsEntry(db, {
      entityId: r.handoff_id,
      entityKind: "handoff_bundle",
      projectId: r.project_id,
      title: `Handoff ${r.stage_from} -> ${r.stage_to} (${r.trigger_signal})`,
      body: [r.delivery_status, r.trigger_signal, r.manifest_path].join(" "),
      paths: r.manifest_path,
    })
  })
}

export function upsertVerificationReceipt(db: Database, r: VerificationReceiptRecord): void {
  const workstreamId = r.workstream_id !== undefined ? r.workstream_id : r.work_unit_id
  const completedAt = r.completed_at ?? r.executed_at
  const startedAt = r.started_at ?? Math.max(0, completedAt - r.duration_ms)
  const scope = r.receipt_scope ?? classifyTestCommandScope(r.command)
  const captureTiming = r.capture_timing ?? "synchronous"
  const freshnessState = r.freshness_state ?? (r.is_stale === 1 ? "stale_by_edit" : "current")

  runImmediate(db, () => {
    db.query(getUpsertSqlForTable("verification_receipt", ["receipt_id"])).run(
      r.receipt_id, r.project_id, workstreamId, r.workflow_loop_id ?? null, r.run_id,
      r.module_id, r.command, r.exit_code, r.outcome, r.origin, scope, captureTiming,
      freshnessState, r.git_head_sha, r.dirty_tree_digest, r.covered_paths_sha256_json,
      r.error_sig_normalized, r.output_excerpt, startedAt, completedAt, r.duration_ms, r.is_stale,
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

export function upsertLearnedPattern(db: Database, r: LearnedPatternE4Input): void {
  const firstSeen = r.first_seen_at ?? r.last_seen_at
  const validFrom = r.valid_from ?? firstSeen
  runImmediate(db, () => {
    db.query(getUpsertSqlForTable("learned_pattern", ["pattern_id"])).run(
      r.pattern_id, r.project_id, r.module_id, r.category, r.trigger_glob, r.normalized_sig,
      r.symptom, r.root_cause, r.failing_receipt_id, r.repair_diff_summary, r.repair_commit_sha,
      r.passing_receipt_id, r.fix_rule, r.occurrences, firstSeen, r.last_seen_at,
      validFrom, r.valid_to ?? null, r.duration_ms ?? Math.max(0, r.last_seen_at - firstSeen),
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

export function upsertRetrospectiveNote(db: Database, r: RetrospectiveNoteE4Input): void {
  if (r.kind === "decision" && !r.retro_id.startsWith("dec_")) {
    throw new ValidationError(`Decision note must use dec_* ID (got "${r.retro_id}")`, "retro_id")
  }
  if (r.kind === "retrospective" && !r.retro_id.startsWith("retro_")) {
    throw new ValidationError(`Retrospective note must use retro_* ID (got "${r.retro_id}")`, "retro_id")
  }
  const createdAt = r.created_at ?? r.updated_at
  const validFrom = r.valid_from ?? createdAt
  const validTo =
    r.valid_to !== undefined
      ? r.valid_to
      : r.status === "superseded" || r.status === "obsolete"
        ? r.updated_at
        : null

  runImmediate(db, () => {
    db.query(getUpsertSqlForTable("retrospective_note", ["retro_id"])).run(
      r.retro_id, r.project_id, r.workflow_loop_id ?? null, r.superseded_by_id ?? null,
      r.kind, r.scope, r.target_ref, r.category, r.summary, r.evidence_ref, r.status,
      createdAt, r.updated_at, validFrom, validTo,
      r.duration_ms ?? Math.max(0, r.updated_at - createdAt),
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
  readonly project: ProjectE4Input
  readonly worktrees?: readonly WorktreeE4Input[]
  readonly modules?: readonly ModuleNodeE4Record[]
  readonly blobParseCaches?: readonly BlobParseCacheRecord[]
  readonly worktreeFileEntries?: readonly WorktreeFileEntryRecord[]
  readonly livingArtifacts?: readonly LivingArtifactRecord[]
  readonly docs?: readonly RepoDocRecord[]
  readonly workstreams?: readonly WorkstreamRecord[]
  readonly workUnits?: readonly WorkUnitRecord[]
  readonly workflowLoops?: readonly WorkflowLoopRecord[]
  readonly runs?: readonly ExecutionRunE4Input[]
  readonly foreignRunLinks?: readonly ForeignRunLinkE4Input[]
  readonly turnAnchors?: readonly TurnAnchorRecord[]
  readonly taskDispatches?: readonly TaskDispatchRecord[]
  readonly handoffBundles?: readonly HandoffBundleRecord[]
  readonly commitBatches?: readonly CommitBatchE4Input[]
  readonly gitFileEvents?: readonly GitFileEventE4Input[]
  readonly workingTreeDeltas?: readonly WorkingTreeDeltaE4Input[]
  readonly cochangeEdges?: readonly CoChangeEdgeE4Input[]
  readonly compactionEpochs?: readonly CompactionEpochE4Input[]
  readonly ecosystemEdges?: readonly EcosystemEdgeRecord[]
  readonly graphEdges?: readonly GraphEdgeRecord[]
  readonly classificationTags?: readonly ClassificationTagRecord[]
  readonly verificationReceipts?: readonly VerificationReceiptRecord[]
  readonly learnedPatterns?: readonly LearnedPatternE4Input[]
  readonly retrospectiveNotes?: readonly RetrospectiveNoteE4Input[]
  readonly portableDir?: string
}

export interface RebuildObserverData {
  readonly runs?: readonly ExecutionRunE4Input[]
  readonly foreignRunLinks?: readonly ForeignRunLinkE4Input[]
  readonly compactionEpochs?: readonly CompactionEpochE4Input[]
  readonly ecosystemEdges?: readonly EcosystemEdgeRecord[]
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

function orderRunsTopologically(runs: readonly ExecutionRunE4Input[]): ExecutionRunE4Input[] {
  const byId = new Map(runs.map((r) => [r.run_id, r]))
  const visited = new Set<string>()
  const visiting = new Set<string>()
  const ordered: ExecutionRunE4Input[] = []
  const visit = (run: ExecutionRunE4Input) => {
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
      const knownWorkstreams = new Set<string>()
      const knownLoops = new Set<string>()
      const knownRuns = new Set<string>()
      const knownReceipts = new Set<string>()

      const allRuns: ExecutionRunE4Input[] = [...(observerData.runs ?? [])]
      const allForeignLinks: ForeignRunLinkE4Input[] = [...(observerData.foreignRunLinks ?? [])]
      const allEpochs: CompactionEpochE4Input[] = [...(observerData.compactionEpochs ?? [])]
      const allEcoEdges: EcosystemEdgeRecord[] = [...(observerData.ecosystemEdges ?? [])]
      const allGraphEdges: GraphEdgeRecord[] = [...(observerData.graphEdges ?? [])]
      const allReceipts: VerificationReceiptRecord[] = []
      const allPatterns: LearnedPatternE4Input[] = []
      const allNotes: RetrospectiveNoteE4Input[] = []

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
        if (entry.blobParseCaches?.length) upsertBlobParseCacheBatch(db, entry.blobParseCaches)
        if (entry.worktreeFileEntries?.length) {
          upsertWorktreeFileEntriesBatch(
            db,
            entry.worktreeFileEntries.filter(
              (wfe) => knownProjects.has(wfe.project_id) && knownWorktrees.has(wfe.worktree_id),
            ),
          )
        }
        for (const ws of entry.workstreams ?? []) {
          if (!knownProjects.has(ws.project_id)) continue
          upsertWorkstream(db, ws)
          knownWorkstreams.add(ws.workstream_id)
        }
        for (const wu of entry.workUnits ?? []) {
          if (!knownProjects.has(wu.project_id)) continue
          upsertWorkUnit(db, wu)
          knownWorkstreams.add(wu.work_unit_id)
        }
        for (const loop of entry.workflowLoops ?? []) {
          if (!knownProjects.has(loop.project_id)) continue
          upsertWorkflowLoop(db, {
            ...loop,
            workstream_id: loop.workstream_id && knownWorkstreams.has(loop.workstream_id) ? loop.workstream_id : null,
            primary_run_id: null,
          })
          knownLoops.add(loop.workflow_loop_id)
        }
        if (entry.livingArtifacts?.length) {
          upsertLivingArtifactsBatch(
            db,
            entry.livingArtifacts
              .filter((a) => knownProjects.has(a.project_id))
              .map((a) => ({
                ...a,
                owning_module_id: a.owning_module_id && knownModules.has(a.owning_module_id) ? a.owning_module_id : null,
                workstream_id: a.workstream_id && knownWorkstreams.has(a.workstream_id) ? a.workstream_id : null,
                last_mutating_loop_id:
                  a.last_mutating_loop_id && knownLoops.has(a.last_mutating_loop_id) ? a.last_mutating_loop_id : null,
              })),
          )
        }
        if (entry.docs?.length) {
          upsertRepoDocsBatch(db, entry.docs.filter((d) => knownProjects.has(d.project_id)))
        }
        if (entry.cochangeEdges?.length) {
          upsertCoChangeEdgesBatch(db, entry.cochangeEdges.filter((e) => knownProjects.has(e.project_id)))
        }
        if (entry.classificationTags?.length) {
          upsertClassificationTagsBatch(db, entry.classificationTags.filter((t) => knownProjects.has(t.project_id)))
        }

        allRuns.push(...(entry.runs ?? []))
        allForeignLinks.push(...(entry.foreignRunLinks ?? []))
        allEpochs.push(...(entry.compactionEpochs ?? []))
        allEcoEdges.push(...(entry.ecosystemEdges ?? []))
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
        const rawWsId = rawRun.workstream_id !== undefined ? rawRun.workstream_id : rawRun.work_unit_id
        const wsId = rawWsId && knownWorkstreams.has(rawWsId) ? rawWsId : null
        const sanitizedRun: ExecutionRunE4Input = {
          ...rawRun,
          work_unit_id: wsId,
          workstream_id: wsId,
          workflow_loop_id:
            rawRun.workflow_loop_id && knownLoops.has(rawRun.workflow_loop_id) ? rawRun.workflow_loop_id : null,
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
        for (const ta of entry.turnAnchors ?? []) {
          if (!knownProjects.has(ta.project_id) || !knownRuns.has(ta.run_id)) continue
          upsertTurnAnchor(db, {
            ...ta,
            workflow_loop_id: ta.workflow_loop_id && knownLoops.has(ta.workflow_loop_id) ? ta.workflow_loop_id : null,
          })
        }
        for (const td of entry.taskDispatches ?? []) {
          if (!knownProjects.has(td.project_id) || !knownRuns.has(td.parent_run_id)) continue
          upsertTaskDispatch(db, {
            ...td,
            child_run_id: td.child_run_id && knownRuns.has(td.child_run_id) ? td.child_run_id : null,
            workflow_loop_id: td.workflow_loop_id && knownLoops.has(td.workflow_loop_id) ? td.workflow_loop_id : null,
          })
        }
        for (const hb of entry.handoffBundles ?? []) {
          if (!knownProjects.has(hb.project_id) || !knownWorkstreams.has(hb.workstream_id)) continue
          upsertHandoffBundle(db, {
            ...hb,
            source_run_id: hb.source_run_id && knownRuns.has(hb.source_run_id) ? hb.source_run_id : null,
            target_run_id: hb.target_run_id && knownRuns.has(hb.target_run_id) ? hb.target_run_id : null,
            source_loop_id: hb.source_loop_id && knownLoops.has(hb.source_loop_id) ? hb.source_loop_id : null,
            target_loop_id: hb.target_loop_id && knownLoops.has(hb.target_loop_id) ? hb.target_loop_id : null,
          })
        }
        if (entry.commitBatches?.length) {
          upsertCommitBatchesBatch(
            db,
            entry.commitBatches
              .filter((b) => knownProjects.has(b.project_id))
              .map((b) => {
                const rawWs = b.workstream_id !== undefined ? b.workstream_id : b.work_unit_id
                const wsId = rawWs && knownWorkstreams.has(rawWs) ? rawWs : null
                const rawMod = b.primary_module_id !== undefined ? b.primary_module_id : b.module_id
                const modId = rawMod && knownModules.has(rawMod) ? rawMod : null
                return {
                  ...b,
                  work_unit_id: wsId,
                  workstream_id: wsId,
                  workflow_loop_id:
                    b.workflow_loop_id && knownLoops.has(b.workflow_loop_id) ? b.workflow_loop_id : null,
                  module_id: modId,
                  primary_module_id: modId,
                  attributed_run_id:
                    b.attributed_run_id && knownRuns.has(b.attributed_run_id) ? b.attributed_run_id : null,
                }
              }),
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
            workstream_id:
              delta.workstream_id && knownWorkstreams.has(delta.workstream_id) ? delta.workstream_id : null,
            workflow_loop_id:
              delta.workflow_loop_id && knownLoops.has(delta.workflow_loop_id) ? delta.workflow_loop_id : null,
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
        const rawWs = rcpt.workstream_id !== undefined ? rcpt.workstream_id : rcpt.work_unit_id
        const wsId = rawWs && knownWorkstreams.has(rawWs) ? rawWs : null
        upsertVerificationReceipt(db, {
          ...rcpt,
          work_unit_id: wsId,
          workstream_id: wsId,
          workflow_loop_id:
            rcpt.workflow_loop_id && knownLoops.has(rcpt.workflow_loop_id) ? rcpt.workflow_loop_id : null,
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
        upsertRetrospectiveNote(db, {
          ...note,
          workflow_loop_id:
            note.workflow_loop_id && knownLoops.has(note.workflow_loop_id) ? note.workflow_loop_id : null,
        })
      }
      for (const edge of allEcoEdges) upsertEcosystemEdge(db, edge)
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
        modules: entry.modules,
        livingArtifacts: entry.livingArtifacts,
        workstreams: entry.workstreams,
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
