import { evaluateAutoSplit, type AutoSplitInput } from "../../../core/index.ts"
import type {
  DaemonStatus,
  EvaluateAutoSplitInput,
  EvaluateAutoSplitResponse,
  GetOrientChipResponse,
  HubResponse,
  ProjectRefInput,
  QueryGraphResponse,
  RunImpactedTestsResponse,
  RunStageAInitResponse,
  SetupReadinessResponse,
  StageHandoffPacketResponse,
} from "./ipc-contract.ts"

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

export function makeEmptyHub(daemonStatus: DaemonStatus, error: string | null): HubResponse {
  return {
    ok: false,
    daemonStatus,
    ...(error !== null ? { error } : {}),
    projects: [],
    project: null,
    worktrees: [],
    work_units: [],
    runs: [],
    foreign_run_links: [],
    commit_batches: [],
    deltas: [],
    material_deltas: [],
    noise_deltas: [],
    receipts: [],
    latest_receipt: null,
    receipt_badge: "No receipt",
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
        (kind === "STALE_RESUMPTION" ||
          kind === "WINDOW_FATIGUE" ||
          kind === "TOPIC_SWITCH" ||
          kind === "MULTI_SLICE_SPLIT") &&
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
    if (!id || !seen.has(id)) {
      merged.push(raw)
    }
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
  return {
    ok: true,
    daemonStatus: "running",
    projects: mergeProjectSummaries(summaryProjects, recs(d, "projects")),
    project: isRecord(d.project) ? d.project : null,
    worktrees: recs(d, "worktrees"),
    work_units: recs(d, "work_units"),
    runs: recs(d, "runs"),
    foreign_run_links: recs(d, "foreign_run_links"),
    commit_batches: recs(d, "commit_batches"),
    deltas: recs(d, "deltas"),
    material_deltas: recs(d, "material_deltas"),
    noise_deltas: recs(d, "noise_deltas"),
    receipts: recs(d, "receipts"),
    latest_receipt: isRecord(d.latest_receipt) ? d.latest_receipt : null,
    receipt_badge: str(d, "receipt_badge") ?? "No receipt",
    closeout_gate: isRecord(d.closeout_gate) ? d.closeout_gate : null,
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

export function mapSetupReadinessResponse(
  d: Record<string, unknown>,
  selectedProject: Record<string, unknown> | null,
): SetupReadinessResponse {
  const acpRaw = isRecord(d.acp_registry) ? d.acp_registry : {}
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

export function mapHandoffResponse(d: Record<string, unknown>): StageHandoffPacketResponse {
  return {
    ok: true,
    ...(str(d, "project_id") !== undefined ? { project_id: str(d, "project_id") } : {}),
    packet: isRecord(d.packet) ? d.packet : null,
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
