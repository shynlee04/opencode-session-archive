import {
  aggregateActiveProjectStaleness,
  evaluateAutoSplit,
  evaluateReceiptHealth,
  formatActiveProjectStalenessHuman,
  formatReceiptHealthBadgeHuman,
  type AutoSplitInput,
  type ConflictVerdict,
  type ExecutionRunStatus,
  type MultiFactorStalenessVerdict,
  type ReceiptFreshness,
  type ReceiptHealth,
  type ReceiptOutcome,
  type VerificationReceiptRecord,
  type VerificationScope,
  type WorkstreamStatus,
} from "../../../core/index.ts"
import type {
  DaemonStatus,
  EvaluateAutoSplitInput,
  EvaluateAutoSplitResponse,
  GetEcosystemDiagnosticsResponse,
  GetOrientChipResponse,
  HubResponse,
  InstallSkillsResponse,
  ProjectRefInput,
  QueryGraphResponse,
  ReassignWorkstreamResponse,
  RunImpactedTestsResponse,
  RunStageAInitResponse,
  SetupReadinessResponse,
  SkillPackItem,
  SkillsReadiness,
  StageHandoffAttachment,
  StageHandoffPacketInput,
  StageHandoffPacketResponse,
  WireHarnessesResponse,
} from "./ipc-contract.ts"
import type { ChildProcessLike, FsLike, PathLike } from "./launcher.ts"

export interface ExecFileChildHandle {
  kill?(signal?: string): boolean
}

export interface ExecFileChildProcessLike extends ChildProcessLike {
  execFile?(
    file: string,
    args: readonly string[],
    options: { readonly env?: Readonly<Record<string, string | undefined>>; readonly timeout?: number; readonly maxBuffer?: number },
    callback: (error: Error | null, stdout: string, stderr: string) => void,
  ): ExecFileChildHandle | void
}

export const BUNDLED_SKILL_NAMES: readonly string[] = [
  "hivemind-workflow-init",
  "hivemind-project-init",
  "hivemind-breakdown-and-spec",
  "hivemind-loop-and-memory",
]

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)
export const str = (o: Record<string, unknown>, k: string): string | undefined =>
  typeof o[k] === "string" ? o[k] : undefined
export const nstr = (o: Record<string, unknown>, k: string): string | null =>
  typeof o[k] === "string" ? o[k] : null
export const num = (o: Record<string, unknown>, k: string): number | undefined =>
  typeof o[k] === "number" && Number.isFinite(o[k]) ? o[k] : undefined
export const bool = (o: Record<string, unknown>, k: string): boolean | undefined =>
  typeof o[k] === "boolean" ? o[k] : undefined
export const recs = (o: Record<string, unknown>, k: string): Record<string, unknown>[] =>
  Array.isArray(o[k]) ? o[k].filter(isRecord) : []
export const strs = (o: Record<string, unknown>, k: string): string[] =>
  Array.isArray(o[k]) ? o[k].filter((x): x is string => typeof x === "string") : []

export function extractProjectId(input: ProjectRefInput): string | undefined {
  if (typeof input === "string") return input.trim() || undefined
  if (isRecord(input) && typeof input.projectId === "string") return input.projectId.trim() || undefined
  return undefined
}

const RUN_STATUS_MAP: Readonly<Record<string, ExecutionRunStatus>> = {
  running: "running",
  waiting_human: "waiting_human",
  compacting: "compacting",
  idle: "idle",
  completed: "completed",
  failed: "failed",
  cancelled: "cancelled",
  stale_snapshot: "stale_snapshot",
}
const WS_STATUS_MAP: Readonly<Record<string, WorkstreamStatus>> = {
  discovered: "discovered",
  active: "active",
  blocked: "blocked",
  engineering_verified: "engineering_verified",
  uat_pending: "uat_pending",
  done: "done",
  superseded: "superseded",
}
const VERDICT_MAP: Readonly<Record<string, MultiFactorStalenessVerdict>> = {
  VALID: "VALID",
  BEHIND_CLEAN: "BEHIND_CLEAN",
  PARTIAL_DRIFT: "PARTIAL_DRIFT",
  PRECEDENT_INVALIDATED: "PRECEDENT_INVALIDATED",
  SUPERSEDED: "SUPERSEDED",
}
const CONFLICT_MAP: Readonly<Record<string, ConflictVerdict>> = {
  NONE: "NONE",
  CONCURRENT_WRITER_OVERLAP: "CONCURRENT_WRITER_OVERLAP",
  ARTIFACT_CODE_CONTRADICTION: "ARTIFACT_CODE_CONTRADICTION",
  DECISION_CONTRADICTION: "DECISION_CONTRADICTION",
  GATE_REGRESSION: "GATE_REGRESSION",
}
const OUTCOME_MAP: Readonly<Record<string, ReceiptOutcome>> = {
  pass: "pass",
  fail: "fail",
  timeout: "timeout",
  cancelled: "cancelled",
}
const SCOPE_MAP: Readonly<Record<string, VerificationScope>> = {
  full_gate: "full_gate",
  suite_test: "suite_test",
  targeted_test: "targeted_test",
  typecheck: "typecheck",
  lint: "lint",
  build: "build",
}
const FRESHNESS_MAP: Readonly<Record<string, ReceiptFreshness>> = {
  current: "current",
  stale_by_commit: "stale_by_commit",
  stale_by_edit: "stale_by_edit",
  missing: "missing",
}

function toReceiptRecord(raw: Record<string, unknown>): VerificationReceiptRecord | null {
  const receiptId = str(raw, "receipt_id")
  const command = str(raw, "command")
  if (!receiptId || !command) return null
  const scope = SCOPE_MAP[str(raw, "receipt_scope") ?? ""]
  const freshness = FRESHNESS_MAP[str(raw, "freshness_state") ?? ""]
  const completedAt = num(raw, "completed_at")
  const startedAt = num(raw, "started_at")
  return {
    receipt_id: receiptId,
    project_id: str(raw, "project_id") ?? "",
    work_unit_id: nstr(raw, "work_unit_id"),
    workstream_id: nstr(raw, "workstream_id"),
    workflow_loop_id: nstr(raw, "workflow_loop_id"),
    run_id: nstr(raw, "run_id"),
    module_id: nstr(raw, "module_id"),
    command,
    exit_code: num(raw, "exit_code") ?? 1,
    outcome: OUTCOME_MAP[str(raw, "outcome") ?? ""] ?? "fail",
    git_head_sha: str(raw, "git_head_sha") ?? "",
    dirty_tree_digest: str(raw, "dirty_tree_digest") ?? "",
    covered_paths_sha256_json: str(raw, "covered_paths_sha256_json") ?? "{}",
    duration_ms: num(raw, "duration_ms") ?? 0,
    error_sig_normalized: nstr(raw, "error_sig_normalized"),
    output_excerpt: str(raw, "output_excerpt") ?? "",
    origin: "observed_tool",
    ...(scope ? { receipt_scope: scope } : {}),
    ...(freshness ? { freshness_state: freshness } : {}),
    ...(startedAt !== undefined ? { started_at: startedAt } : {}),
    ...(completedAt !== undefined ? { completed_at: completedAt } : {}),
    executed_at: num(raw, "executed_at") ?? completedAt ?? 0,
    is_stale: num(raw, "is_stale") === 0 ? 0 : 1,
  }
}

function receiptHealthToPlainRecord(h: ReceiptHealth): Record<string, unknown> {
  return {
    status: h.status,
    outcome: h.outcome,
    freshness: h.freshness,
    dominantScope: h.dominantScope,
    dominantReceiptId: h.dominantReceiptId,
    gitHeadSha: h.gitHeadSha,
    closeoutReady: h.closeoutReady,
    lanes: { ...h.lanes },
    failingScopes: [...h.failingScopes],
    timedOutScopes: [...h.timedOutScopes],
    staleScopes: [...h.staleScopes],
    summary: h.summary,
  }
}

export function isAttentionReceiptBadge(badge: string | undefined): boolean {
  if (!badge) return false
  return (
    badge === "Outdated" ||
    badge === "Failed" ||
    badge.startsWith("Failed (") ||
    badge === "Timed out" ||
    badge.startsWith("Stale") ||
    badge.startsWith("Partial pass")
  )
}

export function makeEmptyHub(daemonStatus: DaemonStatus, error: string | null): HubResponse {
  return {
    ok: false,
    daemonStatus,
    ...(error !== null ? { error } : {}),
    projects: [],
    project: null,
    worktrees: [],
    workstreams: [],
    work_units: [],
    workflow_loops: [],
    living_artifacts: [],
    turn_anchors: [],
    task_dispatches: [],
    handoff_bundles: [],
    runs: [],
    foreign_run_links: [],
    commit_batches: [],
    deltas: [],
    material_deltas: [],
    noise_deltas: [],
    receipts: [],
    latest_receipt: null,
    receipt_badge: "No receipt",
    receipt_health: null,
    active_staleness: "Up to date",
    active_count: 0,
    active_only: true,
    closeout_gate: null,
    patterns: [],
    notes: [],
    modules: [],
    docs: [],
    setup: null,
  }
}

export function makeOfflineSetup(daemonStatus: DaemonStatus, error: string): SetupReadinessResponse {
  return {
    ok: false,
    daemonStatus,
    error,
    daemon: null,
    projects_count: 0,
    project: null,
    harnesses: [],
    acp_registry: { available: false, entry_count: 0, quarantined_count: 0, v1_verified_count: 0, entries: [] },
    skills: null,
    diagnostics: null,
  }
}

export function toAutoSplitInput(input: EvaluateAutoSplitInput): AutoSplitInput {
  const { projectId: _omit, ...rest } = input
  return rest
}

export function mapAutoSplitResponse(
  raw: Record<string, unknown>,
  fallbackInput: EvaluateAutoSplitInput,
): EvaluateAutoSplitResponse {
  const fb = evaluateAutoSplit(toAutoSplitInput(fallbackInput))
  const vRaw = str(raw, "verdict")
  const verdict = vRaw === "stay" || vRaw === "suggest_split" || vRaw === "strong_split" ? vRaw : fb.verdict
  const activeSignals = strs(raw, "activeSignals").filter(
    (s): s is EvaluateAutoSplitResponse["activeSignals"][number] =>
      s === "STALE_RESUMPTION" || s === "WINDOW_FATIGUE" || s === "TOPIC_SWITCH" || s === "MULTI_SLICE_SPLIT",
  )
  const signals = recs(raw, "signals")
    .map((sig): EvaluateAutoSplitResponse["signals"][number] | null => {
      const kind = str(sig, "kind")
      const sev = str(sig, "severity")
      const active = bool(sig, "active")
      const reason = str(sig, "reason")
      if (
        (kind === "STALE_RESUMPTION" || kind === "WINDOW_FATIGUE" || kind === "TOPIC_SWITCH" || kind === "MULTI_SLICE_SPLIT") &&
        (sev === "none" || sev === "moderate" || sev === "hard") &&
        active !== undefined &&
        reason !== undefined
      ) {
        return { kind, active, severity: sev, reason }
      }
      return null
    })
    .filter((s): s is EvaluateAutoSplitResponse["signals"][number] => s !== null)

  const tokenRatio = raw.tokenRatio === null ? null : (num(raw, "tokenRatio") ?? fb.tokenRatio)
  const gitContinuityPacket = isRecord(raw.gitContinuityPacket) ? raw.gitContinuityPacket : { ...fb.gitContinuityPacket }
  const afkPacket = isRecord(raw.afkPacket) ? raw.afkPacket : { ...fb.afkPacket }
  return {
    ok: true,
    verdict,
    activeSignals: signals.length > 0 ? activeSignals : [...fb.activeSignals],
    signals: signals.length > 0 ? signals : [...fb.signals],
    tokenRatio,
    reasons: signals.length > 0 ? strs(raw, "reasons") : [...fb.reasons],
    gitContinuityPacket,
    afkPacket,
    packet: isRecord(raw.packet) ? raw.packet : gitContinuityPacket,
  }
}

export function mergeProjectSummaries(
  summaryProjects: readonly Record<string, unknown>[],
  rawProjects: readonly Record<string, unknown>[],
): Record<string, unknown>[] {
  const rawById = new Map<string, Record<string, unknown>>()
  for (const raw of rawProjects) {
    const id = str(raw, "project_id")
    if (id) rawById.set(id, raw)
  }
  const seen = new Set<string>()
  const merged: Record<string, unknown>[] = []
  for (const sp of summaryProjects) {
    const id = str(sp, "project_id")
    const raw = id ? rawById.get(id) : undefined
    if (id) seen.add(id)
    merged.push(raw ? { ...raw, ...sp } : sp)
  }
  for (const raw of rawProjects) {
    const id = str(raw, "project_id")
    if (!id || !seen.has(id)) merged.push(raw)
  }
  return merged
}

export function formatOrientMarkdown(payload: Record<string, unknown>): string {
  const repo = str(payload, "repo") ?? "repository"
  const branch = str(payload, "branch") ?? "HEAD"
  const head = str(payload, "head_sha") ?? "unborn"
  const receipt = str(payload, "receipt") ?? "No receipt"
  const lines = [`Orient: ${repo} (${branch} @ ${head}) | ${receipt}`]
  const alert = str(payload, "sibling_overlap_alert")
  if (alert) lines.push(`Alert: ${alert}`)
  const workUnits = recs(payload, "active_work_units")
  if (workUnits.length > 0) {
    lines.push(`WorkUnits: ${workUnits.slice(0, 3).map((w) => str(w, "title") ?? str(w, "id") ?? "unit").join(", ")}`)
  }
  const patterns = recs(payload, "active_patterns")
  if (patterns.length > 0) {
    lines.push(`Patterns: ${patterns.slice(0, 2).map((p) => str(p, "fix_rule") ?? "").filter(Boolean).join("; ")}`)
  }
  return lines.join("\n")
}

export function mapHubResponse(
  d: Record<string, unknown>,
  summaryProjects: readonly Record<string, unknown>[],
): HubResponse {
  const workstreams = recs(d, "workstreams")
  const livingArtifacts = recs(d, "living_artifacts")
  const rawRuns = recs(d, "runs")
  const foreignRunLinks = recs(d, "foreign_run_links")
  const linkedForeignIds = new Set(foreignRunLinks.map((fl) => str(fl, "foreign_run_id") ?? "").filter(Boolean))
  const visibleRuns = rawRuns.filter((r) => {
    const id = str(r, "run_id")
    return !id || !linkedForeignIds.has(id)
  })
  const activeCount = visibleRuns.filter((r) => {
    const st = RUN_STATUS_MAP[str(r, "status") ?? ""] ?? "completed"
    return st === "running" || st === "waiting_human" || st === "compacting"
  }).length

  const stalenessAgg = aggregateActiveProjectStaleness({
    runs: visibleRuns.map((r) => {
      const nested = isRecord(r.staleness) ? r.staleness : null
      return {
        status: RUN_STATUS_MAP[str(r, "status") ?? ""] ?? "completed",
        verdict: VERDICT_MAP[((nested ? str(nested, "verdict") : undefined) ?? str(r, "staleness_verdict")) ?? ""] ?? "VALID",
        conflict: CONFLICT_MAP[((nested ? str(nested, "conflict") : undefined) ?? str(r, "conflict_state")) ?? ""] ?? "NONE",
      }
    }),
    workstreams: workstreams.map((ws) => ({
      status: WS_STATUS_MAP[str(ws, "status") ?? ""] ?? "done",
      verdict: VERDICT_MAP[str(ws, "staleness_verdict") ?? ""] ?? "VALID",
      conflict: CONFLICT_MAP[str(ws, "conflict_state") ?? ""] ?? "NONE",
    })),
    artifactConflicts: livingArtifacts.map((art) => {
      const lifecycle = str(art, "lifecycle_status")
      return {
        active: lifecycle !== "superseded" && lifecycle !== "archived",
        verdict: VERDICT_MAP[str(art, "staleness_verdict") ?? ""] ?? "VALID",
        conflict: CONFLICT_MAP[str(art, "conflict_state") ?? ""] ?? "NONE",
      }
    }),
  })
  const activeStaleness = str(d, "active_staleness")?.trim() || formatActiveProjectStalenessHuman(stalenessAgg)

  const projectObj = isRecord(d.project) ? d.project : null
  const closeoutGate = isRecord(d.closeout_gate) ? d.closeout_gate : null
  const rawReceipts = recs(d, "receipts")
  const latestReceipt = isRecord(d.latest_receipt) ? d.latest_receipt : null

  let receiptHealth: Record<string, unknown> | null = null
  if (isRecord(d.receipt_health)) {
    receiptHealth = d.receipt_health
  } else if (closeoutGate && isRecord(closeoutGate.receiptHealth)) {
    receiptHealth = closeoutGate.receiptHealth
  } else {
    const parsedReceipts = rawReceipts.map(toReceiptRecord).filter((r): r is VerificationReceiptRecord => r !== null)
    const latestParsed = parsedReceipts.length === 0 && latestReceipt ? toReceiptRecord(latestReceipt) : null
    const allReceipts = latestParsed ? [latestParsed] : parsedReceipts
    if (allReceipts.length > 0) {
      const liveHead = (projectObj ? str(projectObj, "last_head_sha") : undefined) ?? ""
      receiptHealth = receiptHealthToPlainRecord(evaluateReceiptHealth(allReceipts, liveHead, ""))
    }
  }

  const rawBadge = str(d, "receipt_badge")
  const healthBadge = receiptHealth
    ? formatReceiptHealthBadgeHuman({
        status: str(receiptHealth, "status"),
        outcome: str(receiptHealth, "outcome"),
        freshness: str(receiptHealth, "freshness"),
        dominantScope: str(receiptHealth, "dominantScope"),
        gitHeadSha: nstr(receiptHealth, "gitHeadSha"),
      })
    : null
  const healthStatus = receiptHealth ? str(receiptHealth, "status") : undefined
  const overrideOutdated =
    rawBadge === "Outdated" &&
    (healthStatus === "timeout" || healthStatus === "fail" || healthStatus === "cancelled" || healthStatus === "partial_pass")
  const receiptBadge = rawBadge && !overrideOutdated ? rawBadge : (healthBadge ?? "No receipt")

  return {
    ok: true,
    daemonStatus: "running",
    projects: mergeProjectSummaries(summaryProjects, recs(d, "projects")),
    project: projectObj,
    worktrees: recs(d, "worktrees"),
    workstreams,
    work_units: recs(d, "work_units"),
    workflow_loops: recs(d, "workflow_loops"),
    living_artifacts: livingArtifacts,
    turn_anchors: recs(d, "turn_anchors"),
    task_dispatches: recs(d, "task_dispatches"),
    handoff_bundles: recs(d, "handoff_bundles"),
    runs: rawRuns,
    foreign_run_links: foreignRunLinks,
    commit_batches: recs(d, "commit_batches"),
    deltas: recs(d, "deltas"),
    material_deltas: recs(d, "material_deltas"),
    noise_deltas: recs(d, "noise_deltas"),
    receipts: rawReceipts,
    latest_receipt: latestReceipt,
    receipt_badge: receiptBadge,
    receipt_health: receiptHealth,
    active_staleness: activeStaleness,
    active_count: activeCount,
    active_only: bool(d, "active_only") ?? true,
    closeout_gate: closeoutGate,
    patterns: recs(d, "patterns"),
    notes: recs(d, "notes"),
    modules: recs(d, "modules"),
    docs: recs(d, "docs"),
    setup: isRecord(d.setup) ? d.setup : null,
  }
}

export function mapGraphResponse(d: Record<string, unknown>): QueryGraphResponse {
  const tcRaw = isRecord(d.tableCounts) ? d.tableCounts : {}
  const tablesRaw = isRecord(tcRaw.tables) ? tcRaw.tables : {}
  const tables: Record<string, number> = {}
  for (const [k, v] of Object.entries(tablesRaw)) {
    if (typeof v === "number" && Number.isFinite(v)) tables[k] = v
  }
  return {
    ok: true,
    exists: bool(d, "exists") ?? true,
    nodes: recs(d, "nodes").map((n) => ({
      id: str(n, "id") ?? "",
      kind: str(n, "kind") ?? "unknown",
      projectId: nstr(n, "projectId"),
      title: str(n, "title") ?? "",
      summary: str(n, "summary") ?? "",
      paths: strs(n, "paths"),
      ...(str(n, "status") !== undefined ? { status: str(n, "status") } : {}),
    })),
    edges: recs(d, "edges").map((e) => {
      const edgeSource: "fk" | "graph_edge" = str(e, "source") === "fk" ? "fk" : "graph_edge"
      return {
        src_id: str(e, "src_id") ?? "",
        dst_id: str(e, "dst_id") ?? "",
        edge_kind: str(e, "edge_kind") ?? "",
        source: edgeSource,
        weight: num(e, "weight") ?? 1,
        confidence: num(e, "confidence") ?? 1,
        evidence_ref: nstr(e, "evidence_ref"),
      }
    }),
    ftsHits: recs(d, "ftsHits").map((h) => ({
      entityId: str(h, "entityId") ?? "",
      entityKind: str(h, "entityKind") ?? "",
      projectId: nstr(h, "projectId"),
      title: str(h, "title") ?? "",
      body: str(h, "body") ?? "",
      paths: str(h, "paths") ?? "",
      rank: num(h, "score") ?? num(h, "rank") ?? 0,
    })),
    tableCounts: { exists: bool(tcRaw, "exists") ?? true, totalRows: num(tcRaw, "totalRows") ?? 0, tables },
  }
}

export function mapStageAResponse(d: Record<string, unknown>): RunStageAInitResponse {
  return {
    ok: true,
    ...(str(d, "project_id") !== undefined ? { project_id: str(d, "project_id") } : {}),
    ...(str(d, "canonical_root") !== undefined ? { canonical_root: str(d, "canonical_root") } : {}),
    ...(str(d, "name") !== undefined ? { name: str(d, "name") } : {}),
    head_sha: nstr(d, "head_sha"),
    ...(str(d, "init_stage") !== undefined ? { init_stage: str(d, "init_stage") } : {}),
    ...(num(d, "worktrees") !== undefined ? { worktrees: num(d, "worktrees") } : {}),
    ...(num(d, "commits_indexed") !== undefined ? { commits_indexed: num(d, "commits_indexed") } : {}),
    ...(num(d, "modules") !== undefined ? { modules: num(d, "modules") } : {}),
    ...(num(d, "cochange_edges") !== undefined ? { cochange_edges: num(d, "cochange_edges") } : {}),
    ...(num(d, "repo_docs") !== undefined ? { repo_docs: num(d, "repo_docs") } : {}),
    ...(num(d, "deltas") !== undefined ? { deltas: num(d, "deltas") } : {}),
  }
}

export function inspectLocalSkillsReadiness(opts: {
  readonly userHome: string
  readonly projectRoot: string | null
  readonly fsMod: FsLike
  readonly pathMod: PathLike
}): SkillsReadiness {
  const checkRoot = (scope: "global" | "project", baseDir: string): SkillsReadiness => {
    const items: SkillPackItem[] = BUNDLED_SKILL_NAMES.map((name) => {
      const targetPath = opts.pathMod.join(baseDir, ".agents", "skills", name, "SKILL.md")
      let installed = false
      if (opts.fsMod.existsSync(targetPath)) {
        if (typeof opts.fsMod.statSync === "function") {
          try {
            installed = opts.fsMod.statSync(targetPath).isFile()
          } catch {
            // intentional: inaccessible or missing skill file counts as not installed
            installed = false
          }
        } else {
          installed = true
        }
      }
      return { name, installed, up_to_date: installed, target_path: targetPath }
    })
    const allInstalled = items.every((item) => item.installed)
    return { scope, installed: allInstalled, up_to_date: allInstalled, skills_count: items.length, skills: items }
  }
  if (opts.projectRoot) {
    const projectPack = checkRoot("project", opts.projectRoot)
    if (projectPack.installed) return projectPack
  }
  return checkRoot("global", opts.userHome)
}

function mapSkillsReadinessRecord(raw: unknown): SkillsReadiness | null {
  if (!isRecord(raw)) return null
  const scope: "global" | "project" = str(raw, "scope") === "project" ? "project" : "global"
  const skills = recs(raw, "skills").map((s): SkillPackItem => ({
    name: str(s, "name") ?? "",
    installed: bool(s, "installed") ?? false,
    up_to_date: bool(s, "up_to_date") ?? bool(s, "installed") ?? false,
    target_path: str(s, "target_path") ?? "",
  }))
  return {
    scope,
    installed: bool(raw, "installed") ?? (skills.length > 0 && skills.every((s) => s.installed)),
    up_to_date: bool(raw, "up_to_date") ?? (skills.length > 0 && skills.every((s) => s.up_to_date)),
    skills_count: num(raw, "skills_count") ?? skills.length,
    skills,
  }
}

export function mapSetupReadinessResponse(
  d: Record<string, unknown>,
  selectedProject: Record<string, unknown> | null,
  localSkills: SkillsReadiness | null = null,
): SetupReadinessResponse {
  const acpRaw = isRecord(d.acp_registry) ? d.acp_registry : {}
  const skills = mapSkillsReadinessRecord(d.skills) ?? localSkills
  const diagnostics = isRecord(d.diagnostics) ? d.diagnostics : null
  return {
    ok: true,
    daemonStatus: "running",
    daemon: isRecord(d.daemon) ? d.daemon : null,
    projects_count: num(d, "projects_count") ?? 0,
    project: selectedProject,
    harnesses: recs(d, "harnesses").map((h) => ({
      harness: str(h, "harness") ?? "",
      config_path: str(h, "config_path") ?? "",
      exists: bool(h, "exists") ?? false,
      wired: bool(h, "wired") ?? false,
    })),
    acp_registry: {
      available: bool(acpRaw, "available") ?? false,
      entry_count: num(acpRaw, "entry_count") ?? 0,
      quarantined_count: num(acpRaw, "quarantined_count") ?? 0,
      v1_verified_count: num(acpRaw, "v1_verified_count") ?? 0,
      entries: recs(acpRaw, "entries"),
    },
    skills,
    ...(diagnostics !== null ? { diagnostics } : {}),
  }
}

export function mapRunTestsResponse(
  d: Record<string, unknown>,
  resOk: boolean,
  resError: string | null,
): RunImpactedTestsResponse {
  return {
    ok: bool(d, "ok") ?? resOk,
    actionKind: "test",
    ...(resError ? { error: resError } : {}),
    receipt: isRecord(d.receipt) ? d.receipt : null,
    ...(num(d, "stale_invalidated") !== undefined ? { stale_invalidated: num(d, "stale_invalidated") } : {}),
    ...(d.synthesized_pattern_id !== undefined ? { synthesized_pattern_id: nstr(d, "synthesized_pattern_id") } : {}),
    ...(isRecord(d.closeout_gate) ? { closeout_gate: d.closeout_gate } : {}),
  }
}

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".log": "text/plain",
  ".zip": "application/zip",
  ".tar": "application/x-tar",
  ".gz": "application/gzip",
}

export function inferMimeFromFilename(filenameOrPath: string): string {
  const lower = filenameOrPath.trim().toLowerCase()
  const dot = lower.lastIndexOf(".")
  return dot >= 0 ? (MIME_BY_EXT[lower.slice(dot)] ?? "application/octet-stream") : "application/octet-stream"
}

export function isSupportedAttachmentMime(rawMime: string): boolean {
  const base = rawMime.split(";")[0]?.trim().toLowerCase() ?? ""
  if (!base) return false
  if (base.startsWith("image/") && base.length > "image/".length) return true
  return base === "application/pdf" || base === "text/plain"
}

export function pathToFileUri(absPath: string): string {
  const posix = absPath.replace(/\\/g, "/")
  const withSlash = posix.startsWith("/") ? posix : `/${posix}`
  return `file://${withSlash
    .split("/")
    .map((seg, idx) => (idx === 1 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg)))
    .join("/")}`
}

function baseNameOfPath(targetPath: string, pathMod?: PathLike): string {
  if (typeof pathMod?.basename === "function") return pathMod.basename(targetPath)
  const trimmed = targetPath.replace(/[\\/]+$/, "")
  const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"))
  return idx === -1 ? trimmed : trimmed.slice(idx + 1)
}

export function mapHandoffAttachments(
  rawList: readonly Record<string, unknown>[],
  fsMod: FsLike,
  pathMod: PathLike,
): StageHandoffAttachment[] {
  return rawList.map((att) => {
    const rawPath = (str(att, "durablePath") || str(att, "path") || str(att, "sourcePath") || "").trim()
    const absPath = rawPath ? pathMod.resolve(rawPath) : ""
    const filename =
      (str(att, "filename") || str(att, "originalName") || str(att, "name") || (absPath ? baseNameOfPath(absPath, pathMod) : "attachment")).trim() ||
      "attachment"
    const mime =
      (str(att, "mime") || str(att, "mimeType") || inferMimeFromFilename(filename || absPath)).trim().toLowerCase() ||
      "application/octet-stream"
    let exists = false
    if (absPath && fsMod.existsSync(absPath)) {
      if (typeof fsMod.statSync === "function") {
        try {
          exists = fsMod.statSync(absPath).isFile()
        } catch {
          // intentional: unreadable or removed attachment file is excluded from FileAttachment[]
          exists = false
        }
      } else {
        exists = true
      }
    }
    return {
      sha256: str(att, "sha256") ?? "",
      fileUri: str(att, "fileUri") || (absPath ? pathToFileUri(absPath) : ""),
      filename,
      mime,
      exists,
      supported: isSupportedAttachmentMime(mime),
    }
  })
}

export function buildStageHandoffBody(input: StageHandoffPacketInput): Record<string, unknown> {
  const wsId = input.workstreamId ?? input.workUnitId
  return {
    ...(wsId ? { workstream_id: wsId, work_unit_id: wsId } : {}),
    ...(input.targetHarness ? { target_harness_id: input.targetHarness } : {}),
    ...(input.createSuccessorRun !== undefined ? { create_successor_run: input.createSuccessorRun } : {}),
    ...(input.sourceRunId ? { source_run_id: input.sourceRunId } : {}),
    ...(input.goal ? { goal: input.goal } : {}),
    ...(input.modelRef ? { model_ref: input.modelRef } : {}),
    ...(input.attachments ? { attachments: input.attachments } : {}),
    ...(input.draftText ? { draft_text: input.draftText } : {}),
    ...(input.stageFrom ? { stage_from: input.stageFrom } : {}),
    ...(input.stageTo ? { stage_to: input.stageTo } : {}),
    ...(input.triggerSignal ? { trigger_signal: input.triggerSignal } : {}),
  }
}

export function mapHandoffFromDaemon(
  d: Record<string, unknown>,
  input: StageHandoffPacketInput,
  fsMod: FsLike,
  pathMod: PathLike,
): StageHandoffPacketResponse {
  const bundleObj = isRecord(d.handoff_bundle) ? d.handoff_bundle : null
  const manifestPath = str(d, "manifest_path") ?? (bundleObj ? str(bundleObj, "manifest_path") : undefined)
  let rawManifestMarkdown: string | null = null
  if (manifestPath && fsMod.existsSync(manifestPath)) {
    try {
      rawManifestMarkdown = fsMod.readFileSync(manifestPath, "utf8")
    } catch {
      // intentional: unreadable MANIFEST.md falls back to inline response markdown
    }
  }
  const fallbackAtts: Record<string, unknown>[] = (input.attachments ?? []).map((a) => ({
    ...(a.name !== undefined ? { name: a.name } : {}),
    ...(a.mime !== undefined ? { mime: a.mime } : {}),
    path: a.path,
  }))
  return mapHandoffResponse(d, rawManifestMarkdown, fsMod, pathMod, fallbackAtts)
}

export function mapHandoffResponse(
  d: Record<string, unknown>,
  rawManifestMarkdown: string | null,
  fsMod: FsLike,
  pathMod: PathLike,
  fallbackAttachments: readonly Record<string, unknown>[] = [],
): StageHandoffPacketResponse {
  const packet = isRecord(d.packet) ? d.packet : null
  const bundleObj = isRecord(d.handoff_bundle) ? d.handoff_bundle : null
  const bundlePath =
    nstr(d, "manifest_path") ?? (bundleObj ? nstr(bundleObj, "manifest_path") : null) ?? nstr(d, "bundle_path")
  const manifestMarkdown =
    rawManifestMarkdown !== null
      ? rawManifestMarkdown
      : typeof d.manifest_markdown === "string"
        ? d.manifest_markdown
        : packet && typeof packet.markdown === "string"
          ? packet.markdown
          : null
  const rawAtts = Array.isArray(d.attachments) ? recs(d, "attachments") : [...fallbackAttachments]
  return {
    ok: true,
    ...(str(d, "project_id") !== undefined ? { project_id: str(d, "project_id") } : {}),
    handoff_id: nstr(d, "handoff_id") ?? (bundleObj ? nstr(bundleObj, "handoff_id") : null),
    packet,
    manifest_markdown: manifestMarkdown,
    bundle_path: bundlePath,
    attachments: mapHandoffAttachments(rawAtts, fsMod, pathMod),
    successor_run_id: nstr(d, "successor_run_id"),
    supersedes_run_id: nstr(d, "supersedes_run_id"),
  }
}

export function mapOrientChipResponse(d: Record<string, unknown>): GetOrientChipResponse {
  return {
    ok: true,
    ...(str(d, "project_id") !== undefined ? { project_id: str(d, "project_id") } : {}),
    ...(str(d, "repo") !== undefined ? { repo: str(d, "repo") } : {}),
    branch: nstr(d, "branch"),
    head_sha: nstr(d, "head_sha"),
    ...(str(d, "receipt") !== undefined ? { receipt: str(d, "receipt") } : {}),
    markdown: formatOrientMarkdown(d),
    payload: d,
  }
}

export function mapReassignWorkstreamResponse(d: Record<string, unknown>): ReassignWorkstreamResponse {
  return {
    ok: bool(d, "ok") ?? true,
    ...(str(d, "project_id") !== undefined ? { project_id: str(d, "project_id") } : {}),
    ...(str(d, "run_id") !== undefined ? { run_id: str(d, "run_id") } : {}),
    ...(str(d, "workstream_id") !== undefined ? { workstream_id: str(d, "workstream_id") } : {}),
    ...(str(d, "canonical_namespace") !== undefined ? { canonical_namespace: str(d, "canonical_namespace") } : {}),
    ...(str(d, "assignment_state") !== undefined ? { assignment_state: str(d, "assignment_state") } : {}),
    ...(num(d, "updated_loops") !== undefined ? { updated_loops: num(d, "updated_loops") } : {}),
    ...(num(d, "updated_commits") !== undefined ? { updated_commits: num(d, "updated_commits") } : {}),
    ...(num(d, "updated_receipts") !== undefined ? { updated_receipts: num(d, "updated_receipts") } : {}),
  }
}

export function mapInstallSkillsResponse(
  d: Record<string, unknown>,
  fallbackScope: "global" | "project",
): InstallSkillsResponse {
  const scopeRaw = str(d, "scope")
  const scope: "global" | "project" = scopeRaw === "project" ? "project" : scopeRaw === "global" ? "global" : fallbackScope
  const skills = recs(d, "skills")
  const installedCount = num(d, "installed_count") ?? skills.filter((s) => bool(s, "installed") === true).length
  return { ok: bool(d, "ok") ?? true, scope, installed_count: installedCount, skills }
}

export function mapWireHarnessesResponse(d: Record<string, unknown>): WireHarnessesResponse {
  const targets = recs(d, "targets")
  const updatedCount =
    num(d, "updated_count") ??
    targets.filter((t) => {
      const action = str(t, "action")
      return action === "installed" || action === "updated"
    }).length
  return { ok: bool(d, "ok") ?? true, updated_count: updatedCount, targets }
}

export function mapEcosystemDiagnosticsResponse(d: Record<string, unknown>): GetEcosystemDiagnosticsResponse {
  const healthy = bool(d, "ok") ?? bool(d, "healthy") ?? false
  const totalObjects = num(d, "checked_objects") ?? num(d, "registry_objects") ?? num(d, "total_objects") ?? 0
  const checks = Array.isArray(d.checks)
    ? recs(d, "checks")
    : [...recs(d, "registry_violations"), ...recs(d, "runtime_violations"), ...recs(d, "warnings")]
  const summary = str(d, "summary") ?? (healthy ? "Ecosystem healthy" : "Ecosystem diagnostics reported issues")
  return { ok: true, healthy, total_objects: totalObjects, checks, summary, report: d }
}

export async function execCliSubprocessJson(params: {
  readonly childProcMod: ExecFileChildProcessLike
  readonly cmd: string
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string | undefined>>
  readonly signal?: AbortSignal
  readonly allowNonZeroJson?: boolean
}): Promise<{ readonly ok: boolean; readonly data: Record<string, unknown> | null; readonly error: string | null }> {
  if (params.signal?.aborted) return { ok: false, data: null, error: "Operation aborted" }
  if (typeof params.childProcMod.execFile !== "function") {
    return { ok: false, data: null, error: "CLI runner execFile is unavailable" }
  }
  return await new Promise((resolve) => {
    let settled = false
    let childHandle: ExecFileChildHandle | void = undefined
    const finish = (res: { readonly ok: boolean; readonly data: Record<string, unknown> | null; readonly error: string | null }) => {
      if (settled) return
      settled = true
      params.signal?.removeEventListener("abort", onAbort)
      resolve(res)
    }
    const onAbort = () => {
      try {
        childHandle?.kill?.("SIGTERM")
      } catch {
        // intentional: best-effort child process termination on IPC abort
      }
      finish({ ok: false, data: null, error: "Operation aborted" })
    }
    params.signal?.addEventListener("abort", onAbort, { once: true })

    childHandle = params.childProcMod.execFile!(
      params.cmd,
      params.args,
      { env: params.env, timeout: 15_000, maxBuffer: 2 * 1024 * 1024 },
      (error, stdout, stderr) => {
        let parsed: Record<string, unknown> | null = null
        if (stdout.trim().length > 0) {
          try {
            const raw: unknown = JSON.parse(stdout)
            if (isRecord(raw)) parsed = raw
          } catch {
            // intentional: non-JSON CLI stdout falls back to error message
          }
        }
        if (parsed && (!error || params.allowNonZeroJson)) {
          finish({ ok: true, data: parsed, error: null })
          return
        }
        const errMsg =
          (parsed && isRecord(parsed.error) ? str(parsed.error, "message") : undefined) ??
          (parsed ? str(parsed, "error") : undefined) ??
          (stderr.trim() || error?.message || "CLI command failed")
        finish({ ok: false, data: parsed, error: errMsg })
      },
    )
  })
}
