import { ValidationError } from "./errors.ts"
import type {
  CompactionEpochKind,
  DevelopmentStage,
  LearnedPatternCategory,
  ReceiptOutcome,
  RetrospectiveNoteScope,
  VerificationScope,
  WorkflowContractTier,
  WorkflowLoopExitStatus,
  WorkflowLoopPreflightStatus,
  WorkstreamKind,
  WorkUnitStatus,
} from "./types.ts"

export type RecordKind =
  | "checkpoint"
  | "decision"
  | "pattern"
  | "receipt"
  | "retro"
  | "work_unit"
  | "workstream"
  | "loop_gate"
  | "workstream_reassign"
  | "workflow_init"

export type NormalizedLoopExitGateStatus = WorkflowLoopExitStatus

export type NormalizedLoopPreflightGateStatus = WorkflowLoopPreflightStatus

export interface RawRecordRequestInput {
  readonly repo?: unknown
  readonly kind?: unknown
  readonly payload?: unknown
  readonly workstream?: unknown
  readonly workstream_id?: unknown
  readonly work_unit_id?: unknown
  readonly run_id?: unknown
  readonly portable?: unknown
  readonly cliOverrides?: {
    readonly summary?: string
    readonly target?: string
    readonly evidence?: string
    readonly scope?: string
    readonly category?: string
    readonly command?: string
    readonly exitCode?: number
    readonly outcome?: string
    readonly outputText?: string
    readonly coveredPaths?: readonly string[]
  }
}

export interface NormalizedRecordBase {
  readonly repo: string
  readonly kind: RecordKind
  readonly workstreamId?: string
  readonly runId?: string
  readonly portable: boolean
}

export interface NormalizedDecisionOrRetroRecord extends NormalizedRecordBase {
  readonly kind: "decision" | "retro"
  readonly summary: string
  readonly targetRef: string
  readonly evidenceRef: string
  readonly scope: RetrospectiveNoteScope
  readonly category: string
}

export interface NormalizedCheckpointRecord extends NormalizedRecordBase {
  readonly kind: "checkpoint"
  readonly summaryMd: string
  readonly touchedPaths: readonly string[]
  readonly epochKind: CompactionEpochKind
  readonly gitHeadSha?: string
  readonly worktreeTreeSha?: string
  readonly decisions: readonly string[]
  readonly openBlockers: readonly string[]
  readonly rawSourceRef: string | null
}

export interface NormalizedPatternRecord extends NormalizedRecordBase {
  readonly kind: "pattern"
  readonly category: LearnedPatternCategory
  readonly symptom: string
  readonly rootCause: string
  readonly fixRule: string
  readonly triggerGlob: string
  readonly normalizedSig?: string
  readonly moduleId?: string
  readonly failingReceiptId?: string
  readonly passingReceiptId?: string
  readonly repairDiffSummary: string
  readonly repairCommitSha?: string
  readonly occurrences: number
}

export interface NormalizedReceiptRecord extends NormalizedRecordBase {
  readonly kind: "receipt"
  readonly command: string
  readonly exitCode: number
  readonly outcome: ReceiptOutcome
  readonly gitHeadSha?: string
  readonly dirtyTreeDigest?: string
  readonly coveredPaths: readonly string[]
  readonly durationMs: number
  readonly errorSigNormalized: string | null
  readonly outputExcerpt: string
  readonly origin: "cli" | "hook" | "ci"
  readonly receiptScope?: VerificationScope
  readonly moduleId?: string
}

export interface NormalizedWorkstreamRecord extends NormalizedRecordBase {
  readonly kind: "workstream" | "work_unit"
  readonly title: string
  readonly slug: string
  readonly itemKind: WorkstreamKind
  readonly status: WorkUnitStatus
  readonly currentStage: DevelopmentStage
  readonly externalRef: string | null
  readonly branch?: string
  readonly baseCommitSha?: string
  readonly latestCommitSha?: string
  readonly targetModules: readonly string[]
  readonly requestedId?: string
  readonly parentWorkstreamId: string | null
  readonly assignmentState: "confirmed" | "ambiguous"
}

export interface NormalizedLoopGateRecord extends NormalizedRecordBase {
  readonly kind: "loop_gate"
  readonly workflowLoopId?: string
  readonly gateStatus?: NormalizedLoopExitGateStatus
  readonly preflightGateStatus?: NormalizedLoopPreflightGateStatus
  readonly evidenceRef: string | null
  readonly nextRecommendedLoopKind?: string | null
  readonly nextContinuationTarget?: string | null
}

export interface NormalizedWorkstreamReassignRecord extends NormalizedRecordBase {
  readonly kind: "workstream_reassign"
  readonly runId: string
  readonly toWorkstreamId: string
  readonly fromWorkstreamId: string | null
}

export interface NormalizedWorkflowInitRecord extends NormalizedRecordBase {
  readonly kind: "workflow_init"
  readonly workflowContractTier: WorkflowContractTier
  readonly targetModules: readonly string[]
  readonly summary: string | null
}

export type NormalizedRecordRequest =
  | NormalizedDecisionOrRetroRecord
  | NormalizedCheckpointRecord
  | NormalizedPatternRecord
  | NormalizedReceiptRecord
  | NormalizedWorkstreamRecord
  | NormalizedLoopGateRecord
  | NormalizedWorkstreamReassignRecord
  | NormalizedWorkflowInitRecord

export const CANONICAL_RECORD_KINDS: readonly RecordKind[] = [
  "checkpoint",
  "decision",
  "pattern",
  "receipt",
  "retro",
  "work_unit",
  "workstream",
  "loop_gate",
  "workstream_reassign",
  "workflow_init",
]

export const VALID_RETRO_SCOPES: readonly RetrospectiveNoteScope[] = ["project", "module", "harness", "loop"]

const RECORD_KIND_SET = new Set<string>(CANONICAL_RECORD_KINDS)
const RETRO_SCOPE_SET = new Set<string>(VALID_RETRO_SCOPES)
const EPOCH_KIND_SET = new Set<string>(["auto", "manual", "checkpoint", "handoff"])
const PATTERN_CAT_SET = new Set<string>(["pitfall", "build", "test", "contract", "tool_quirk"])
const OUTCOME_SET = new Set<string>(["pass", "fail", "timeout", "cancelled"])
const WU_KIND_SET = new Set<string>(["epic", "milestone", "pr", "ticket", "branch_goal", "adhoc"])
const WS_KIND_SET = new Set<string>([
  "epic",
  "milestone",
  "pr",
  "ticket",
  "branch_goal",
  "adhoc",
  "investigation",
  "feature",
  "bug",
  "refactor",
])
const WU_STATUS_SET = new Set<string>([
  "discovered",
  "active",
  "blocked",
  "engineering_verified",
  "uat_pending",
  "done",
  "superseded",
])
const STAGE_SET = new Set<string>([
  "intake",
  "research",
  "design",
  "spec",
  "implement",
  "review",
  "remediate",
  "verify",
  "commit",
  "uat",
  "closed",
])
const LOOP_EXIT_GATE_VALUES: readonly WorkflowLoopExitStatus[] = [
  "open",
  "passed",
  "failed",
  "blocked",
  "changes_requested",
  "uat_pending",
  "closed",
]
const LOOP_PREFLIGHT_GATE_VALUES: readonly WorkflowLoopPreflightStatus[] = [
  "none",
  "pending",
  "passed",
  "failed",
  "waived",
]
const RECEIPT_SCOPE_VALUES: readonly VerificationScope[] = [
  "full_gate",
  "suite_test",
  "targeted_test",
  "typecheck",
  "lint",
  "build",
]
const LOOP_EXIT_GATE_SET = new Set<string>(LOOP_EXIT_GATE_VALUES)
const LOOP_PREFLIGHT_GATE_SET = new Set<string>(LOOP_PREFLIGHT_GATE_VALUES)
const RECEIPT_SCOPE_SET = new Set<string>(RECEIPT_SCOPE_VALUES)
const ORIGIN_SET = new Set<string>(["cli", "hook", "ci"])

function readNonEmptyString(val: unknown): string | undefined {
  if (typeof val !== "string") return undefined
  const trimmed = val.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function readOptionalEnumString(val: unknown, field: string): string | undefined {
  if (val === undefined) return undefined
  if (typeof val !== "string") {
    throw new ValidationError(`Invalid ${field}: expected string`, field)
  }
  const trimmed = val.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function cleanStringList(val: unknown): string[] {
  if (!Array.isArray(val)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of val) {
    if (typeof item !== "string") continue
    const clean = item.trim()
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    out.push(clean)
  }
  return out
}

function slugifyWorkstream(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "")
}

export function normalizeRecordRequest(input: RawRecordRequestInput): NormalizedRecordRequest {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ValidationError("hivemind_record input must be an object", "input")
  }

  const repo = readNonEmptyString(input.repo)
  if (!repo) throw new ValidationError("hivemind_record requires non-empty repo path", "repo")

  const kindRaw = readOptionalEnumString(input.kind, "kind") ?? ""
  if (!RECORD_KIND_SET.has(kindRaw)) {
    throw new ValidationError(`Invalid record kind "${kindRaw}"`, "kind")
  }
  const kind = kindRaw as RecordKind

  const rawPayload = input.payload
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
    throw new ValidationError("hivemind_record payload must be an object", "payload")
  }
  const payload = rawPayload as Record<string, unknown>
  const ov = input.cliOverrides

  const workstreamId =
    readNonEmptyString(input.workstream_id) ??
    readNonEmptyString(input.workstream) ??
    readNonEmptyString(input.work_unit_id)
  const runId = readNonEmptyString(input.run_id) ?? readNonEmptyString(payload.run_id)
  const portable = input.portable === true

  const base: NormalizedRecordBase = {
    repo,
    kind,
    ...(workstreamId ? { workstreamId } : {}),
    ...(runId ? { runId } : {}),
    portable,
  }

  if (kind === "decision" || kind === "retro") {
    const summary = readNonEmptyString(payload.summary) ?? readNonEmptyString(ov?.summary) ?? ""
    if (!summary) throw new ValidationError(`${kind} record requires non-empty summary`, "summary")
    const targetRef = readNonEmptyString(payload.target_ref) ?? readNonEmptyString(ov?.target) ?? "."
    const evidenceRef = readNonEmptyString(payload.evidence_ref) ?? readNonEmptyString(ov?.evidence) ?? ""
    const scopeRaw =
      readOptionalEnumString(payload.scope, "scope") ??
      readOptionalEnumString(ov?.scope, "scope") ??
      "project"
    if (!RETRO_SCOPE_SET.has(scopeRaw)) {
      throw new ValidationError(`Invalid scope "${scopeRaw}" (expected project|module|harness|loop)`, "scope")
    }
    const category =
      readNonEmptyString(payload.category) ??
      readNonEmptyString(ov?.category) ??
      (kind === "decision" ? "architecture" : "learning")
    return {
      ...base,
      kind,
      summary,
      targetRef,
      evidenceRef,
      scope: scopeRaw as RetrospectiveNoteScope,
      category,
    }
  }

  if (kind === "checkpoint") {
    const summaryMd =
      readNonEmptyString(payload.summary_md) ??
      readNonEmptyString(payload.summary) ??
      readNonEmptyString(ov?.summary) ??
      ""
    if (!summaryMd) throw new ValidationError("checkpoint record requires summary_md or summary", "summary_md")
    const epochKindRaw = readOptionalEnumString(payload.kind, "kind") ?? "checkpoint"
    if (!EPOCH_KIND_SET.has(epochKindRaw)) {
      throw new ValidationError(`Invalid checkpoint kind "${epochKindRaw}"`, "kind")
    }
    const gitHeadSha = readNonEmptyString(payload.git_head_sha)
    const worktreeTreeSha = readNonEmptyString(payload.worktree_tree_sha)
    return {
      ...base,
      kind,
      summaryMd,
      touchedPaths: cleanStringList(payload.touched_paths),
      epochKind: epochKindRaw as CompactionEpochKind,
      ...(gitHeadSha ? { gitHeadSha } : {}),
      ...(worktreeTreeSha ? { worktreeTreeSha } : {}),
      decisions: cleanStringList(payload.decisions),
      openBlockers: cleanStringList(payload.open_blockers),
      rawSourceRef: readNonEmptyString(payload.raw_source_ref) ?? null,
    }
  }

  if (kind === "pattern") {
    const catRaw =
      readOptionalEnumString(payload.category, "category") ??
      readOptionalEnumString(ov?.category, "category") ??
      "pitfall"
    if (!PATTERN_CAT_SET.has(catRaw)) {
      throw new ValidationError(`Invalid pattern category "${catRaw}"`, "category")
    }
    const symptom = readNonEmptyString(payload.symptom) ?? readNonEmptyString(ov?.summary) ?? ""
    const rootCause = readNonEmptyString(payload.root_cause) ?? ""
    const fixRule = readNonEmptyString(payload.fix_rule) ?? ""
    if (!symptom || !rootCause || !fixRule) {
      throw new ValidationError("pattern record requires symptom, root_cause, and fix_rule", "payload")
    }
    const normalizedSig = readNonEmptyString(payload.normalized_sig)
    const moduleId = readNonEmptyString(payload.module_id)
    const failingReceiptId = readNonEmptyString(payload.failing_receipt_id)
    const passingReceiptId = readNonEmptyString(payload.passing_receipt_id)
    const repairCommitSha = readNonEmptyString(payload.repair_commit_sha)
    return {
      ...base,
      kind,
      category: catRaw as LearnedPatternCategory,
      symptom,
      rootCause,
      fixRule,
      triggerGlob: readNonEmptyString(payload.trigger_glob) ?? "**/*",
      ...(normalizedSig ? { normalizedSig } : {}),
      ...(moduleId ? { moduleId } : {}),
      ...(failingReceiptId ? { failingReceiptId } : {}),
      ...(passingReceiptId ? { passingReceiptId } : {}),
      repairDiffSummary: readNonEmptyString(payload.repair_diff_summary) ?? "",
      ...(repairCommitSha ? { repairCommitSha } : {}),
      occurrences:
        typeof payload.occurrences === "number" && Number.isFinite(payload.occurrences)
          ? Math.max(1, Math.trunc(payload.occurrences))
          : 1,
    }
  }

  if (kind === "receipt") {
    const command = readNonEmptyString(payload.command) ?? readNonEmptyString(ov?.command) ?? ""
    if (!command) throw new ValidationError("receipt record requires command", "command")
    let exitCodeRaw = 0
    if (payload.exit_code !== undefined) {
      if (typeof payload.exit_code !== "number" || !Number.isFinite(payload.exit_code)) {
        throw new ValidationError("receipt exit_code must be a finite number", "exit_code")
      }
      exitCodeRaw = payload.exit_code
    } else if (ov?.exitCode !== undefined) {
      if (typeof ov.exitCode !== "number" || !Number.isFinite(ov.exitCode)) {
        throw new ValidationError("receipt exit_code must be a finite number", "exit_code")
      }
      exitCodeRaw = ov.exitCode
    }
    const exitCode = Math.trunc(exitCodeRaw)
    const outcomeRaw =
      readOptionalEnumString(payload.outcome, "outcome") ??
      readOptionalEnumString(ov?.outcome, "outcome") ??
      (exitCode === 0 ? "pass" : "fail")
    if (!OUTCOME_SET.has(outcomeRaw)) {
      throw new ValidationError(`Invalid receipt outcome "${outcomeRaw}"`, "outcome")
    }
    const receiptScopeRaw = readOptionalEnumString(payload.receipt_scope, "receipt_scope")
    if (receiptScopeRaw && !RECEIPT_SCOPE_SET.has(receiptScopeRaw)) {
      throw new ValidationError(`Invalid receipt_scope "${receiptScopeRaw}"`, "receipt_scope")
    }
    const originRaw = readOptionalEnumString(payload.origin, "origin") ?? "cli"
    if (!ORIGIN_SET.has(originRaw)) {
      throw new ValidationError(`Invalid receipt origin "${originRaw}"`, "origin")
    }
    const gitHeadSha = readNonEmptyString(payload.git_head_sha)
    const dirtyTreeDigest = readNonEmptyString(payload.dirty_tree_digest)
    const moduleId = readNonEmptyString(payload.module_id)
    const coveredPaths =
      Array.isArray(payload.covered_paths)
        ? cleanStringList(payload.covered_paths)
        : cleanStringList(ov?.coveredPaths)
    const outputExcerpt =
      typeof payload.output_excerpt === "string"
        ? payload.output_excerpt
        : typeof ov?.outputText === "string"
          ? ov.outputText
          : ""
    return {
      ...base,
      kind,
      command,
      exitCode,
      outcome: outcomeRaw as ReceiptOutcome,
      ...(gitHeadSha ? { gitHeadSha } : {}),
      ...(dirtyTreeDigest ? { dirtyTreeDigest } : {}),
      coveredPaths,
      durationMs:
        typeof payload.duration_ms === "number" && Number.isFinite(payload.duration_ms)
          ? Math.max(0, Math.trunc(payload.duration_ms))
          : 0,
      errorSigNormalized: readNonEmptyString(payload.error_sig_normalized) ?? null,
      outputExcerpt,
      origin: originRaw as "cli" | "hook" | "ci",
      ...(receiptScopeRaw ? { receiptScope: receiptScopeRaw as VerificationScope } : {}),
      ...(moduleId ? { moduleId } : {}),
    }
  }

  if (kind === "workstream" || kind === "work_unit") {
    const title = readNonEmptyString(payload.title) ?? readNonEmptyString(payload.goal_summary) ?? ""
    if (!title) throw new ValidationError(`${kind} record requires non-empty title or goal_summary`, "title")
    const slug = slugifyWorkstream(readNonEmptyString(payload.slug) ?? title)
    if (!slug) throw new ValidationError(`${kind} slug must contain alphanumeric characters`, "slug")
    const requestedId =
      workstreamId ?? readNonEmptyString(payload.workstream_id) ?? readNonEmptyString(payload.work_unit_id)
    const itemKindRaw = readOptionalEnumString(payload.kind, "kind") ?? "ticket"
    const isWs = kind === "workstream" || Boolean(requestedId?.startsWith("ws_"))
    if (isWs ? !WS_KIND_SET.has(itemKindRaw) : !WU_KIND_SET.has(itemKindRaw)) {
      throw new ValidationError(`Invalid ${kind} kind "${itemKindRaw}"`, "kind")
    }
    const statusRaw = readOptionalEnumString(payload.status, "status") ?? "active"
    if (!WU_STATUS_SET.has(statusRaw)) {
      throw new ValidationError(`Invalid ${kind} status "${statusRaw}"`, "status")
    }
    const stageRaw = readOptionalEnumString(payload.current_stage, "current_stage") ?? "implement"
    if (!STAGE_SET.has(stageRaw)) {
      throw new ValidationError(`Invalid workstream current_stage "${stageRaw}"`, "current_stage")
    }
    const assignmentRaw = readOptionalEnumString(payload.assignment_state, "assignment_state") ?? "confirmed"
    if (assignmentRaw !== "confirmed" && assignmentRaw !== "ambiguous") {
      throw new ValidationError(`Invalid workstream assignment_state "${assignmentRaw}"`, "assignment_state")
    }
    const branch = readNonEmptyString(payload.branch) ?? readNonEmptyString(payload.branch_name)
    const baseCommitSha = readNonEmptyString(payload.base_commit_sha)
    const latestCommitSha = readNonEmptyString(payload.latest_commit_sha)
    return {
      ...base,
      kind,
      title,
      slug,
      itemKind: itemKindRaw as WorkstreamKind,
      status: statusRaw as WorkUnitStatus,
      currentStage: stageRaw as DevelopmentStage,
      externalRef: readNonEmptyString(payload.external_ref) ?? null,
      ...(branch ? { branch } : {}),
      ...(baseCommitSha ? { baseCommitSha } : {}),
      ...(latestCommitSha ? { latestCommitSha } : {}),
      targetModules: cleanStringList(payload.target_modules),
      ...(requestedId ? { requestedId } : {}),
      parentWorkstreamId: readNonEmptyString(payload.parent_workstream_id) ?? null,
      assignmentState: assignmentRaw,
    }
  }

  if (kind === "loop_gate") {
    const workflowLoopId = readNonEmptyString(payload.workflow_loop_id)
    const effectiveWorkstreamId =
      workstreamId ?? readNonEmptyString(payload.workstream_id) ?? readNonEmptyString(payload.work_unit_id)
    if (!workflowLoopId && !runId && !effectiveWorkstreamId) {
      throw new ValidationError(
        "loop_gate requires at least one target: workflow_loop_id, run_id, or workstream_id",
        "workflow_loop_id",
      )
    }
    const gateStatusRaw = readOptionalEnumString(payload.gate_status, "gate_status")
    const exitGateStatusRaw = readOptionalEnumString(payload.exit_gate_status, "exit_gate_status")
    const gateRaw = gateStatusRaw ?? exitGateStatusRaw
    if (gateRaw && !LOOP_EXIT_GATE_SET.has(gateRaw)) {
      throw new ValidationError(`Invalid gate_status "${gateRaw}"`, "gate_status")
    }
    const preRaw = readOptionalEnumString(payload.preflight_gate_status, "preflight_gate_status")
    if (preRaw && !LOOP_PREFLIGHT_GATE_SET.has(preRaw)) {
      throw new ValidationError(`Invalid preflight_gate_status "${preRaw}"`, "preflight_gate_status")
    }
    const evidenceRef = readNonEmptyString(payload.evidence_ref) ?? readNonEmptyString(ov?.evidence) ?? null
    const nextRecommendedLoopKind =
      typeof payload.next_recommended_loop_kind === "string"
        ? payload.next_recommended_loop_kind.trim() || null
        : undefined
    const nextContinuationTarget =
      typeof payload.next_continuation_target === "string"
        ? payload.next_continuation_target.trim() || null
        : undefined
    return {
      ...base,
      ...(effectiveWorkstreamId ? { workstreamId: effectiveWorkstreamId } : {}),
      kind,
      ...(workflowLoopId ? { workflowLoopId } : {}),
      ...(gateRaw ? { gateStatus: gateRaw as WorkflowLoopExitStatus } : {}),
      ...(preRaw ? { preflightGateStatus: preRaw as WorkflowLoopPreflightStatus } : {}),
      evidenceRef,
      ...(nextRecommendedLoopKind !== undefined ? { nextRecommendedLoopKind } : {}),
      ...(nextContinuationTarget !== undefined ? { nextContinuationTarget } : {}),
    }
  }

  if (kind === "workstream_reassign") {
    const targetRunId = runId
    const toWorkstreamId =
      readNonEmptyString(payload.to_workstream_id) ??
      readNonEmptyString(payload.workstream_id) ??
      readNonEmptyString(payload.work_unit_id) ??
      workstreamId
    if (!targetRunId) {
      throw new ValidationError("workstream_reassign requires run_id", "run_id")
    }
    if (!toWorkstreamId) {
      throw new ValidationError("workstream_reassign requires to_workstream_id", "to_workstream_id")
    }
    return {
      ...base,
      kind,
      runId: targetRunId,
      toWorkstreamId,
      fromWorkstreamId: readNonEmptyString(payload.from_workstream_id) ?? null,
    }
  }

  // workflow_init
  const tierPrimary = readOptionalEnumString(payload.workflow_contract_tier, "workflow_contract_tier")
  const tierAlias = readOptionalEnumString(payload.tier, "tier")
  const rawTier = tierPrimary ?? tierAlias ?? "1_standardized"
  if (rawTier !== "0_default" && rawTier !== "1_standardized") {
    throw new ValidationError(`Invalid workflow_contract_tier "${rawTier}"`, "workflow_contract_tier")
  }
  return {
    ...base,
    kind: "workflow_init",
    workflowContractTier: rawTier,
    targetModules: cleanStringList(payload.target_modules),
    summary: readNonEmptyString(payload.summary) ?? readNonEmptyString(ov?.summary) ?? null,
  }
}
