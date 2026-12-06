/** @jsxImportSource solid-js */
import type { Context } from "@opencode/plugin/gui"
import { For, Show, createMemo } from "solid-js"
import {
  formatConflictVerdictHuman,
  formatFreshnessPillHuman,
  formatReceiptHealthBadgeHuman,
  sanitizeActionCopy,
  sanitizeHumanText,
  type ConflictVerdict,
  type MultiFactorStalenessVerdict,
} from "../../../core/index.ts"
import type { DaemonBridgeState, HubResponse } from "./ipc-contract.ts"

export type HubBusyAction = "daemon" | "init" | "tests" | "fresh_session" | "warmup" | "handoff" | "reassign" | null

export interface HubTabProps {
  readonly ctx: Context
  readonly hub: HubResponse | undefined
  readonly loading: boolean
  readonly error: unknown
  readonly bridgeState: DaemonBridgeState | undefined
  readonly stagedHandoffMarkdown: string | null
  readonly stagedBundlePath: string | null
  readonly busyAction: HubBusyAction
  readonly actionMessage: string | null
  readonly actionError: string | null
  readonly onRetry: () => void
  readonly onStartDaemon: () => void
  readonly onOpenSetup: () => void
  readonly onInitAtlas: () => void
  readonly onFreshSession: () => void
  readonly onAttachWarmup: () => void
  readonly onRunImpactedTests: (paths: readonly string[]) => void
  readonly onStageHandoff: (sourceRunId: string | null, workstreamId: string | null) => void
  readonly onReassignWorkstream: (runId: string, targetWorkstreamId: string) => void
  readonly onOpenDraftWithText: (text: string) => void
  readonly onCopyText: (text: string) => void
}

interface NormalizedRunNode {
  readonly runId: string
  readonly workstreamId: string
  readonly parentRunId: string
  readonly depth: number
  readonly title: string
  readonly harness: string
  readonly role: string
  readonly modelRef: string
  readonly status: string
  readonly durationLabel: string
  readonly lastActiveAt: number
  readonly freshnessPill: string
  readonly freshnessTone: "success" | "warning" | "error" | "primary"
  readonly linkedCount: number
  readonly ambiguous: boolean
  readonly candidateIds: readonly string[]
  readonly children: NormalizedRunNode[]
}

interface NormalizedWorkstreamView {
  readonly workstreamId: string
  readonly slug: string
  readonly title: string
  readonly stageLabel: string
  readonly statusLabel: string
  readonly stalenessLabel: string
  readonly stalenessTone: "success" | "warning" | "error" | "primary"
  readonly activeCount: number
  readonly loops: readonly Record<string, unknown>[]
  readonly artifacts: readonly Record<string, unknown>[]
  readonly turns: readonly Record<string, unknown>[]
  readonly dispatches: readonly Record<string, unknown>[]
  readonly runTrees: readonly NormalizedRunNode[]
  readonly commits: readonly Record<string, unknown>[]
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)
const readStr = (obj: Record<string, unknown>, key: string): string => (typeof obj[key] === "string" ? obj[key] : "")
const readNum = (obj: Record<string, unknown>, key: string): number =>
  typeof obj[key] === "number" && Number.isFinite(obj[key]) ? obj[key] : 0
const readRecArray = (obj: Record<string, unknown>, key: string): Record<string, unknown>[] =>
  Array.isArray(obj[key]) ? obj[key].filter(isRecord) : []

function parseJsonValue(raw: unknown): unknown {
  if (typeof raw !== "string" || !raw.trim()) return raw
  try {
    return JSON.parse(raw)
  } catch {
    // intentional: malformed JSON falls back to null
    return null
  }
}

function readJsonStrings(obj: Record<string, unknown>, key: string): string[] {
  const parsed = parseJsonValue(obj[key])
  return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string" && v.trim().length > 0) : []
}

function readJsonRecord(obj: Record<string, unknown>, key: string): Record<string, unknown> {
  const parsed = parseJsonValue(obj[key])
  return isRecord(parsed) ? parsed : {}
}

function parseVerdict(raw: string): MultiFactorStalenessVerdict | null {
  return raw === "VALID" || raw === "BEHIND_CLEAN" || raw === "PARTIAL_DRIFT" || raw === "PRECEDENT_INVALIDATED" || raw === "SUPERSEDED" ? raw : null
}

function parseConflict(raw: string): ConflictVerdict {
  return raw === "CONCURRENT_WRITER_OVERLAP" || raw === "ARTIFACT_CODE_CONTRADICTION" || raw === "DECISION_CONTRADICTION" || raw === "GATE_REGRESSION" ? raw : "NONE"
}

function toneForVerdict(verdict: MultiFactorStalenessVerdict, conflict: ConflictVerdict = "NONE"): "success" | "warning" | "error" | "primary" {
  if (conflict !== "NONE" || verdict === "PRECEDENT_INVALIDATED" || verdict === "SUPERSEDED") return "error"
  if (verdict === "PARTIAL_DRIFT") return "warning"
  return verdict === "BEHIND_CLEAN" ? "primary" : "success"
}

function toneForText(label: string): "success" | "warning" | "error" | "neutral" {
  if (label.startsWith("Verified @") || label === "Up to date") return "success"
  if (label.startsWith("Failed") || label === "Timed out" || label.startsWith("Conflict:") || label === "Precedent invalidated") return "error"
  if (label.startsWith("Partial pass") || label.startsWith("Stale") || label === "Drifted" || label === "Cancelled") return "warning"
  return "neutral"
}

const RUN_STATUS_LABELS: Readonly<Record<string, string>> = {
  running: "Running", waiting_human: "Needs approval", compacting: "Compacting", idle: "Idle",
  completed: "Completed", failed: "Failed", aborted: "Stopped", cancelled: "Cancelled", stale_snapshot: "Outdated snapshot",
}

const CLOSEOUT_REASON_LABELS: Readonly<Record<string, string>> = {
  verified: "Verification receipt matches the current repository state.",
  no_receipt: "No verification receipt recorded yet.",
  stale_receipt: "Latest verification receipt is outdated.",
  nonzero_exit: "Latest verification command exited with an error.",
  non_pass_outcome: "Latest verification run did not pass.",
  stale_head_sha: "New commits landed after the latest verification run.",
  stale_dirty_tree_digest: "Working tree changed after the latest verification run.",
  tampered_test_files: "Covered test files changed after the latest verification run.",
  targeted_only_receipt: "Only targeted tests ran; run the full test suite to complete verification.",
  failing_gate_lane: "One or more verification lanes failed.",
}

const LANE_LABELS: ReadonlyArray<readonly [string, string]> = [
  ["full_gate", "Full gate"], ["suite_test", "Test suite"], ["typecheck", "Typecheck"],
  ["lint", "Lint"], ["build", "Build"], ["targeted_test", "Targeted"],
]

const ARTIFACT_FAMILY_ORDER: Readonly<Record<string, number>> = {
  product_breakdown: 1, architecture_decision: 2, execution_plan: 3, ticket: 4,
  discovery_research: 5, quality_loop_artifact: 6, skeleton: 7, constitution: 8, domain_vocabulary: 9,
}

function humanizeToken(raw: string, fallback = "Unknown"): string {
  const trimmed = raw.trim()
  if (!trimmed) return fallback
  const mapped = RUN_STATUS_LABELS[trimmed.toLowerCase()]
  if (mapped) return mapped
  if (/^[a-z0-9]+(?:_[a-z0-9]+)+$/i.test(trimmed)) {
    return trimmed.toLowerCase().split("_").map((p, i) => (i === 0 ? `${p.slice(0, 1).toUpperCase()}${p.slice(1)}` : p)).join(" ")
  }
  return sanitizeHumanText(trimmed, fallback)
}

function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return ""
  const sec = Math.round(ms / 1000)
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  return rem > 0 ? `${min}m ${rem}s` : `${min}m`
}

function formatCloseoutGateHuman(gate: Record<string, unknown> | null | undefined): string {
  if (!gate || !isRecord(gate)) return ""
  const rawDetails = readStr(gate, "details").trim()
  if (rawDetails && !/\bis_stale=/.test(rawDetails) && !/\b[a-z]+(?:_[a-z]+)+\b/.test(rawDetails)) {
    return sanitizeHumanText(rawDetails)
  }
  const rawReason = readStr(gate, "reason").trim()
  if (!rawReason) return rawDetails ? sanitizeHumanText(rawDetails) : ""
  return CLOSEOUT_REASON_LABELS[rawReason] ?? "Verification status requires a fresh run."
}

function computeReceiptBadge(hub: HubResponse): string {
  const health = hub.receipt_health
  if (health && isRecord(health)) {
    return formatReceiptHealthBadgeHuman({
      status: readStr(health, "status"),
      outcome: readStr(health, "outcome"),
      freshness: readStr(health, "freshness"),
      dominantScope: readStr(health, "dominantScope"),
      gitHeadSha: readStr(health, "gitHeadSha") || null,
    })
  }
  const latest = hub.latest_receipt
  if (latest && isRecord(latest)) {
    const rawOutcome = readStr(latest, "outcome").toLowerCase()
    const isStale = readNum(latest, "is_stale") !== 0 || (hub.closeout_gate && isRecord(hub.closeout_gate) && hub.closeout_gate.verified === false)
    return formatReceiptHealthBadgeHuman({
      outcome: rawOutcome || undefined,
      freshness: readStr(latest, "freshness_state").toLowerCase() || undefined,
      dominantScope: readStr(latest, "receipt_scope") || undefined,
      gitHeadSha: readStr(latest, "git_head_sha") || null,
      exit_code: readNum(latest, "exit_code"),
      is_stale: isStale && rawOutcome === "pass" ? 1 : 0,
    })
  }
  const rawBadge = hub.receipt_badge.trim()
  if (!rawBadge || rawBadge === "NO_RECEIPT") return "No receipt"
  if (rawBadge === "STALE" || rawBadge === "Outdated") return "Stale (new edits/commits)"
  return rawBadge === "PASS" ? formatReceiptHealthBadgeHuman("PASS") : sanitizeHumanText(rawBadge, "No receipt")
}

function formatCommitTrailers(cb: Record<string, unknown>): string {
  const raw = readJsonRecord(cb, "trailers_json")
  const parts: string[] = []
  for (const key of ["Ticket", "Issue", "ADR", "Spec", "TDD", "Finding", "Verified-by"]) {
    const val = raw[key] ?? raw[key.toLowerCase()]
    if (typeof val === "string" && val.trim()) parts.push(`${key}: ${sanitizeHumanText(val)}`)
    else if (Array.isArray(val) && val.length > 0) parts.push(`${key}: ${val.map((v) => sanitizeHumanText(String(v))).join(", ")}`)
  }
  return parts.join(" · ")
}

function formatFactVerdictLabel(raw: string): { readonly label: string; readonly tone: "success" | "warning" | "error" } | null {
  if (raw === "CONTRADICTS_CODE") return { label: "Contradicts code", tone: "error" }
  if (raw === "PARTIAL_DRIFT") return { label: "Drifted", tone: "warning" }
  return raw === "GROUNDED" ? { label: "Grounded", tone: "success" } : null
}

function buildRunTrees(runs: readonly Record<string, unknown>[], foreignIds: ReadonlySet<string>): readonly NormalizedRunNode[] {
  const nodeMap = new Map<string, NormalizedRunNode>()
  for (const r of runs) {
    const runId = readStr(r, "run_id")
    if (!runId || foreignIds.has(runId)) continue
    const staleness = isRecord(r.staleness) ? r.staleness : null
    const verdict = parseVerdict((staleness ? readStr(staleness, "verdict") : "") || readStr(r, "staleness_verdict")) ?? "VALID"
    const conflict = parseConflict((staleness ? readStr(staleness, "conflict") : "") || readStr(r, "conflict_state"))
    const rawPill = readStr(r, "freshness_pill")
    const freshnessPill = conflict !== "NONE" ? formatConflictVerdictHuman(conflict) : rawPill ? sanitizeHumanText(rawPill) : formatFreshnessPillHuman(verdict)
    const durationMs = readNum(r, "duration_ms") || Math.max(0, (readNum(r, "completed_at") || readNum(r, "last_active_at")) - (readNum(r, "active_started_at") || readNum(r, "started_at")))
    nodeMap.set(runId, {
      runId,
      workstreamId: readStr(r, "workstream_id") || readStr(r, "work_unit_id"),
      parentRunId: readStr(r, "parent_run_id"),
      depth: Math.min(3, Math.max(0, Math.trunc(readNum(r, "depth")))),
      title: sanitizeHumanText(readStr(r, "title"), sanitizeHumanText(readStr(r, "harness"), "Session run")),
      harness: sanitizeHumanText(readStr(r, "harness"), "Unknown harness"),
      role: readStr(r, "role") ? humanizeToken(readStr(r, "role")) : "",
      modelRef: readStr(r, "model_ref") ? sanitizeHumanText(readStr(r, "model_ref")) : "Model unset",
      status: humanizeToken(readStr(r, "status")),
      durationLabel: formatDurationMs(durationMs),
      lastActiveAt: readNum(r, "last_active_at") || readNum(r, "last_event_at"),
      freshnessPill,
      freshnessTone: toneForVerdict(verdict, conflict),
      linkedCount: readRecArray(r, "foreign_links").length,
      ambiguous: readStr(r, "assignment_state") === "ambiguous",
      candidateIds: readJsonStrings(r, "candidate_workstream_ids_json"),
      children: [],
    })
  }
  const roots: NormalizedRunNode[] = []
  for (const node of nodeMap.values()) {
    const parent = node.parentRunId ? nodeMap.get(node.parentRunId) : undefined
    if (parent && parent !== node) parent.children.push(node)
    else roots.push(node)
  }
  const sortTree = (list: NormalizedRunNode[]): NormalizedRunNode[] => {
    list.sort((a, b) => b.lastActiveAt - a.lastActiveAt)
    for (const item of list) sortTree(item.children)
    return list
  }
  return sortTree(roots)
}

function RunTreeBranch(props: {
  readonly node: NormalizedRunNode
  readonly dispatchesByRun: ReadonlyMap<string, readonly Record<string, unknown>[]>
  readonly workstreams: readonly Record<string, unknown>[]
  readonly busy: boolean
  readonly onReassign: (runId: string, targetWorkstreamId: string) => void
}) {
  const dispatches = () => props.dispatchesByRun.get(props.node.runId) ?? []
  const reassignOptions = () => {
    const allowed = new Set(props.node.candidateIds)
    const filtered = allowed.size > 0 ? props.workstreams.filter((w) => allowed.has(readStr(w, "workstream_id"))) : props.workstreams
    return (filtered.length > 0 ? filtered : props.workstreams).map((w) => ({
      id: readStr(w, "workstream_id"),
      label: sanitizeHumanText(readStr(w, "slug") || readStr(w, "title"), readStr(w, "workstream_id")),
    }))
  }
  return (
    <div class="hm-card" data-testid={`hub-run-card-${props.node.runId}`}>
      <div class="hm-card-head">
        <span class="hm-card-title">
          <span class="hm-badge" data-tone="primary">D{props.node.depth}</span> {props.node.title}
        </span>
        <span class="hm-badge" data-tone={props.node.freshnessTone}>{props.node.freshnessPill}</span>
      </div>
      <div class="hm-muted">
        {props.node.harness}
        <Show when={props.node.role}> · {props.node.role}</Show> · Model: {props.node.modelRef} · Status: {props.node.status}
        <Show when={props.node.durationLabel}> · {props.node.durationLabel}</Show>
        <Show when={props.node.linkedCount > 0}> · Unified ({props.node.linkedCount} linked)</Show>
      </div>
      <Show when={props.node.ambiguous && reassignOptions().length > 0}>
        <div class="hm-alert-strip" data-testid={`reassign-box-${props.node.runId}`}>
          <span>Workstream ambiguous — reassign run:</span>
          <select
            aria-label={`Reassign workstream for ${props.node.title}`}
            data-testid={`reassign-select-${props.node.runId}`}
            disabled={props.busy}
            value=""
            onChange={(ev) => {
              const target = ev.currentTarget.value
              if (target) props.onReassign(props.node.runId, target)
            }}
          >
            <option value="">[Reassign Workstream]</option>
            <For each={reassignOptions()}>{(opt) => <option value={opt.id}>{opt.label}</option>}</For>
          </select>
        </div>
      </Show>
      <Show when={dispatches().length > 0}>
        <div class="hm-tree-branch">
          <For each={dispatches()}>
            {(disp) => (
              <div class="hm-muted" data-testid={`dispatch-${readStr(disp, "dispatch_id")}`}>
                <strong>{humanizeToken(readStr(disp, "role"), "Subagent")}</strong>: {sanitizeHumanText(readStr(disp, "task_title"))} —{" "}
                <em>{sanitizeHumanText(readStr(disp, "task_prompt_anchor"))}</em>
                <Show when={readStr(disp, "deliverable_card_path")}>
                  {" -> "}<span class="hm-mono">{sanitizeHumanText(readStr(disp, "deliverable_card_path"))}</span>
                </Show>
              </div>
            )}
          </For>
        </div>
      </Show>
      <Show when={props.node.children.length > 0}>
        <details class="hm-tree-branch" open={props.node.depth < 1}>
          <summary class="hm-muted">Nested child runs ({props.node.children.length})</summary>
          <For each={props.node.children}>
            {(child) => <RunTreeBranch node={child} dispatchesByRun={props.dispatchesByRun} workstreams={props.workstreams} busy={props.busy} onReassign={props.onReassign} />}
          </For>
        </details>
      </Show>
    </div>
  )
}

export function HubTab(props: HubTabProps) {
  const errorText = createMemo(() => {
    if (props.error) {
      const msg = props.error instanceof Error ? props.error.message : String(props.error)
      return sanitizeActionCopy(msg, "Unable to reach Hivemind daemon.")
    }
    const hub = props.hub
    if (hub && !hub.ok && hub.daemonStatus !== "stopped" && hub.error) {
      return sanitizeActionCopy(hub.error, "Unable to load workstreams.")
    }
    return null
  })

  const daemonStopped = createMemo(() => {
    return props.bridgeState?.status === "stopped" || props.hub?.daemonStatus === "stopped"
  })

  const needsSetupAlert = createMemo(() => {
    if (daemonStopped()) return true
    const hub = props.hub
    if (!hub || !hub.ok) return false
    if (!hub.project) return true
    if (hub.setup && isRecord(hub.setup)) {
      const harnesses = readRecArray(hub.setup, "harnesses")
      if (harnesses.some((h) => h.wired !== true)) return true
    }
    return false
  })

  const receiptBadge = createMemo(() => (props.hub ? computeReceiptBadge(props.hub) : "No receipt"))
  const activeStaleness = createMemo(() => sanitizeHumanText(props.hub?.active_staleness, "Up to date"))
  const activeCount = createMemo(() => props.hub?.active_count ?? 0)

  const receiptLanes = createMemo(() => {
    const health = props.hub?.receipt_health
    const lanes = health && isRecord(health) && isRecord(health.lanes) ? health.lanes : null
    if (!lanes) return []
    return LANE_LABELS.flatMap(([key, label]) => {
      const lane = lanes[key]
      if (!isRecord(lane)) return []
      const outcome = readStr(lane, "outcome") || "missing"
      if (outcome === "missing") return []
      const freshness = readStr(lane, "freshness")
      const badge = formatReceiptHealthBadgeHuman({ status: outcome === "pass" && (freshness === "stale_by_edit" || freshness === "stale_by_commit") ? "stale" : outcome.toUpperCase(), outcome, freshness, dominantScope: key })
      return [{ key, label, badge, tone: toneForText(badge) }]
    })
  })

  const latestReceiptCommand = createMemo(() => {
    const latest = props.hub?.latest_receipt
    return latest && isRecord(latest) ? sanitizeHumanText(readStr(latest, "command")) : ""
  })

  const closeoutReason = createMemo(() => formatCloseoutGateHuman(props.hub?.closeout_gate))
  const materialDeltas = createMemo(() => props.hub?.material_deltas ?? [])
  const noiseDeltas = createMemo(() => props.hub?.noise_deltas ?? [])
  const materialPaths = createMemo(() => materialDeltas().map((d) => readStr(d, "rel_path")).filter(Boolean))

  const foreignIds = createMemo(() => {
    const ids = new Set<string>()
    for (const link of props.hub?.foreign_run_links ?? []) {
      const fid = readStr(link, "foreign_run_id")
      if (fid) ids.add(fid)
    }
    return ids
  })

  const dispatchesByRun = createMemo(() => {
    const map = new Map<string, Record<string, unknown>[]>()
    for (const disp of props.hub?.task_dispatches ?? []) {
      const pid = readStr(disp, "parent_run_id")
      if (!pid) continue
      const arr = map.get(pid) ?? []
      arr.push(disp)
      map.set(pid, arr)
    }
    return map
  })

  const runTrees = createMemo(() => buildRunTrees(props.hub?.runs ?? [], foreignIds()))

  const workstreamViews = createMemo<readonly NormalizedWorkstreamView[]>(() => {
    const hub = props.hub
    if (!hub) return []
    const wsList = hub.workstreams
    const allTrees = runTrees()
    const views: NormalizedWorkstreamView[] = []

    const flattenTrees = (nodes: readonly NormalizedRunNode[]): NormalizedRunNode[] =>
      nodes.flatMap((n) => [n, ...flattenTrees(n.children)])

    for (const ws of wsList) {
      const wsId = readStr(ws, "workstream_id")
      const slug = sanitizeHumanText(readStr(ws, "slug"), wsId)
      const title = sanitizeHumanText(readStr(ws, "title"), slug)
      const verdict = parseVerdict(readStr(ws, "staleness_verdict")) ?? "VALID"
      const conflict = parseConflict(readStr(ws, "conflict_state"))
      const wsTrees = allTrees.filter((r) => r.workstreamId === wsId)
      const flatRuns = flattenTrees(wsTrees)
      const runIdSet = new Set(flatRuns.map((r) => r.runId))
      const loops = hub.workflow_loops.filter((l) => readStr(l, "workstream_id") === wsId)
      const loopIdSet = new Set(loops.map((l) => readStr(l, "workflow_loop_id")))
      views.push({
        workstreamId: wsId,
        slug,
        title,
        stageLabel: humanizeToken(readStr(ws, "current_stage"), "Active"),
        statusLabel: humanizeToken(readStr(ws, "status"), "Active"),
        stalenessLabel: conflict !== "NONE" ? formatConflictVerdictHuman(conflict) : formatFreshnessPillHuman(verdict),
        stalenessTone: toneForVerdict(verdict, conflict),
        activeCount: flatRuns.filter((r) => r.status === "Running" || r.status === "Needs approval" || r.status === "Compacting").length,
        loops,
        artifacts: hub.living_artifacts
          .filter((a) => !readStr(a, "workstream_id") || readStr(a, "workstream_id") === wsId)
          .slice()
          .sort((a, b) => (ARTIFACT_FAMILY_ORDER[readStr(a, "artifact_family")] ?? 99) - (ARTIFACT_FAMILY_ORDER[readStr(b, "artifact_family")] ?? 99)),
        turns: hub.turn_anchors.filter((t) => runIdSet.has(readStr(t, "run_id")) || loopIdSet.has(readStr(t, "workflow_loop_id"))),
        dispatches: hub.task_dispatches.filter((d) => runIdSet.has(readStr(d, "parent_run_id")) || loopIdSet.has(readStr(d, "workflow_loop_id"))),
        runTrees: wsTrees,
        commits: hub.commit_batches.filter((c) => readStr(c, "workstream_id") === wsId || runIdSet.has(readStr(c, "attributed_run_id"))),
      })
    }
    const assignedWsIds = new Set(wsList.map((w) => readStr(w, "workstream_id")))
    const unassignedTrees = allTrees.filter((r) => !r.workstreamId || !assignedWsIds.has(r.workstreamId))
    if (unassignedTrees.length > 0 || (wsList.length === 0 && (hub.living_artifacts.length > 0 || hub.commit_batches.length > 0))) {
      const flat = flattenTrees(unassignedTrees)
      views.push({
        workstreamId: "_unassigned",
        slug: "active-trajectory",
        title: wsList.length === 0 ? "Active Trajectory" : "Unassigned Runs",
        stageLabel: "Active",
        statusLabel: "Active",
        stalenessLabel: activeStaleness(),
        stalenessTone: "primary",
        activeCount: flat.filter((r) => r.status === "Running" || r.status === "Needs approval" || r.status === "Compacting").length,
        loops: hub.workflow_loops.filter((l) => !assignedWsIds.has(readStr(l, "workstream_id"))),
        artifacts: hub.living_artifacts.slice(0, 8),
        turns: hub.turn_anchors.slice(0, 6),
        dispatches: hub.task_dispatches.slice(0, 6),
        runTrees: unassignedTrees,
        commits: hub.commit_batches.slice(0, 6),
      })
    }
    return views
  })

  const primaryRunId = createMemo(() => runTrees()[0]?.runId ?? null)
  const primaryWorkstreamId = createMemo(() => (props.hub?.workstreams[0] ? readStr(props.hub.workstreams[0], "workstream_id") || null : null))
  const recentCommits = createMemo(() => (props.hub?.commit_batches ?? []).slice(0, 6))
  const anyBusy = createMemo(() => props.busyAction !== null)

  return (
    <div class="hm-body" data-testid="hub-tab-body">
      <Show when={errorText()}>
        {(msg) => (
          <div class="hm-error-banner" data-testid="hub-error-banner">
            <div>{msg()}</div>
            <div class="hm-quick-actions">
              <span data-testid="hub-retry-btn"><props.ctx.ui.Button variant="contrast" size="small" icon="refresh" onClick={() => props.onRetry()}>Retry</props.ctx.ui.Button></span>
            </div>
          </div>
        )}
      </Show>
      <Show when={needsSetupAlert()}>
        <div class="hm-alert-strip" data-testid="hub-prereq-alert">
          <span>
            {daemonStopped()
              ? "Daemon Off — start the Hivemind background daemon to track workstreams."
              : !props.hub?.project
                ? "Repository not initialized yet — initialize Code Atlas in Setup & Harnesses."
                : "One or more harness MCP configs are not wired yet."}
          </span>
          <div class="hm-quick-actions">
            <Show when={daemonStopped()}>
              <span data-testid="hub-start-daemon-btn"><props.ctx.ui.Button variant="contrast" size="small" busy={props.busyAction === "daemon"} disabled={anyBusy()} onClick={() => props.onStartDaemon()}>Start Daemon</props.ctx.ui.Button></span>
            </Show>
            <span data-testid="hub-goto-setup-btn"><props.ctx.ui.Button variant="neutral" size="small" onClick={() => props.onOpenSetup()}>Open Setup</props.ctx.ui.Button></span>
          </div>
        </div>
      </Show>
      <Show when={props.loading && !props.hub}>
        <div class="hm-card" data-testid="hub-loading"><props.ctx.ui.Loader size="small" /><span class="hm-muted">Loading workstreams...</span></div>
      </Show>
      <div class="hm-card" data-testid="hub-receipt-strip">
        <div class="hm-card-head">
          <span class="hm-card-title">Workstream & Receipt Truth</span>
          <div class="hm-badges">
            <span class="hm-badge" data-tone={toneForText(activeStaleness())} data-testid="hub-active-staleness">{activeStaleness()}</span>
            <span class="hm-badge" data-tone={toneForText(receiptBadge())} data-testid="hub-receipt-badge">{receiptBadge()}</span>
            <span class="hm-badge" data-testid="hub-active-count">{activeCount()} active</span>
          </div>
        </div>
        <Show when={receiptLanes().length > 0}>
          <div class="hm-lane-grid" data-testid="hub-receipt-lanes">
            <For each={receiptLanes()}>{(lane) => <span class="hm-badge" data-tone={lane.tone}>{lane.label}: {lane.badge}</span>}</For>
          </div>
        </Show>
        <Show when={latestReceiptCommand()}><div class="hm-muted hm-mono">Command: {latestReceiptCommand()}</div></Show>
        <Show when={closeoutReason()}><div class="hm-muted">{closeoutReason()}</div></Show>
        <div class="hm-quick-actions" data-testid="hub-quick-actions">
          <span data-testid="btn-init-atlas" data-action-kind="audit"><props.ctx.ui.Button variant="neutral" size="small" busy={props.busyAction === "init"} disabled={anyBusy() || daemonStopped()} onClick={() => props.onInitAtlas()}>Init / Refresh Atlas</props.ctx.ui.Button></span>
          <span data-testid="btn-run-tests" data-action-kind="test"><props.ctx.ui.Button variant="contrast" size="small" busy={props.busyAction === "tests"} disabled={anyBusy() || daemonStopped()} onClick={() => props.onRunImpactedTests(materialPaths())}>Run Impacted Tests</props.ctx.ui.Button></span>
          <span data-testid="btn-fresh-session"><props.ctx.ui.Button variant="neutral" size="small" busy={props.busyAction === "fresh_session"} disabled={anyBusy()} onClick={() => props.onFreshSession()}>+ Fresh Session</props.ctx.ui.Button></span>
          <span data-testid="btn-attach-orient"><props.ctx.ui.Button variant="neutral" size="small" busy={props.busyAction === "warmup"} disabled={anyBusy() || daemonStopped()} onClick={() => props.onAttachWarmup()}>Attach Warm-Up</props.ctx.ui.Button></span>
          <span data-testid="btn-stage-handoff"><props.ctx.ui.Button variant="neutral" size="small" busy={props.busyAction === "handoff"} disabled={anyBusy() || daemonStopped()} onClick={() => props.onStageHandoff(primaryRunId(), primaryWorkstreamId())}>Stage Handoff Bundle</props.ctx.ui.Button></span>
        </div>
        <Show when={props.actionMessage}><div class="hm-muted" data-testid="hub-action-message">{sanitizeHumanText(props.actionMessage)}</div></Show>
        <Show when={props.actionError}><div class="hm-error-banner" data-testid="hub-action-error">{sanitizeActionCopy(props.actionError, "Action failed.")}</div></Show>
      </div>
      <Show when={props.stagedHandoffMarkdown}>
        {(markdown) => (
          <div class="hm-card" data-testid="hub-staged-handoff-card">
            <div class="hm-card-head">
              <span class="hm-card-title">Staged Handoff Bundle</span>
              <div class="hm-quick-actions">
                <span data-testid="btn-handoff-draft"><props.ctx.ui.Button variant="contrast" size="small" onClick={() => props.onOpenDraftWithText(markdown())}>Open Fresh Draft</props.ctx.ui.Button></span>
                <span data-testid="btn-handoff-copy"><props.ctx.ui.Button variant="neutral" size="small" onClick={() => props.onCopyText(markdown())}>Copy</props.ctx.ui.Button></span>
              </div>
            </div>
            <Show when={props.stagedBundlePath}><div class="hm-muted hm-mono">{sanitizeHumanText(props.stagedBundlePath)}</div></Show>
            <pre class="hm-mono">{sanitizeHumanText(markdown())}</pre>
          </div>
        )}
      </Show>
      <div class="hm-section-title">Workstreams ({workstreamViews().length})</div>
      <div class="hm-workstream-tree" data-testid="hub-workstreams-list">
        <Show when={workstreamViews().length > 0} fallback={<div class="hm-muted">No workstreams or active runs recorded for this repository yet.</div>}>
          <For each={workstreamViews()}>
            {(ws, idx) => (
              <details class="hm-card" open={idx() === 0 || ws.activeCount > 0} data-testid={`workstream-card-${ws.workstreamId}`}>
                <summary class="hm-tree-summary">
                  <span class="hm-card-title">{ws.slug} · {ws.title}</span>
                  <div class="hm-badges">
                    <span class="hm-badge" data-tone="primary">{ws.stageLabel}</span>
                    <span class="hm-badge" data-tone={ws.stalenessTone}>{ws.stalenessLabel}</span>
                    <span class="hm-badge">{ws.activeCount} active</span>
                  </div>
                </summary>
                <Show when={ws.loops.length > 0}>
                  <div class="hm-tree-branch" data-testid={`ws-loops-${ws.workstreamId}`}>
                    <div class="hm-section-title">Nested Workflow Loops ({ws.loops.length})</div>
                    <For each={ws.loops}>
                      {(loop) => (
                        <div class="hm-muted">
                          <span class="hm-badge" data-tone="primary">{sanitizeHumanText(readStr(loop, "orchestration_pattern") || "interactive")}</span>{" "}
                          <strong>{humanizeToken(readStr(loop, "loop_kind"), "loop")}</strong> ({humanizeToken(readStr(loop, "stage"), "active")}) · Preflight: {humanizeToken(readStr(loop, "preflight_gate_status"), "none")} · Exit: {humanizeToken(readStr(loop, "exit_gate_status"), "open")}
                        </div>
                      )}
                    </For>
                  </div>
                </Show>
                <Show when={ws.artifacts.length > 0}>
                  <div class="hm-tree-branch" data-testid={`ws-artifacts-${ws.workstreamId}`}>
                    <div class="hm-section-title">Living Artifact Chain ({ws.artifacts.length})</div>
                    <For each={ws.artifacts}>
                      {(art) => {
                        const factBadge = formatFactVerdictLabel(readStr(art, "fact_verdict"))
                        const issueNum = readNum(art, "github_issue_num")
                        return (
                          <div class="hm-muted">
                            <span class="hm-badge">{humanizeToken(readStr(art, "artifact_family"), "artifact")}</span>{" "}
                            <span class="hm-mono">{sanitizeHumanText(readStr(art, "rel_path"))}</span>
                            <Show when={issueNum > 0}>{" "}<span class="hm-badge">GitHub #{issueNum}</span></Show>
                            <Show when={factBadge}>{(fb) => <>{" "}<span class="hm-badge" data-tone={fb().tone}>{fb().label}</span></>}</Show>
                          </div>
                        )
                      }}
                    </For>
                  </div>
                </Show>
                <Show when={ws.turns.length > 0}>
                  <div class="hm-tree-branch" data-testid={`ws-turns-${ws.workstreamId}`}>
                    <div class="hm-section-title">Turn Intent Pivots ({ws.turns.length})</div>
                    <For each={ws.turns.slice(-5)}>
                      {(turn) => (
                        <div class="hm-muted">
                          <strong>{humanizeToken(readStr(turn, "pivot_kind"), "Turn")}</strong>: {sanitizeHumanText(readStr(turn, "intent_summary"))}
                          <For each={readJsonStrings(turn, "rejected_claims_json")}>
                            {(rej) => <div class="hm-badge" data-tone="warning">DO NOT RE-PROPOSE: {sanitizeHumanText(rej)}</div>}
                          </For>
                        </div>
                      )}
                    </For>
                  </div>
                </Show>
                <Show when={ws.runTrees.length > 0}>
                  <div class="hm-tree-branch" data-testid={`ws-runs-${ws.workstreamId}`}>
                    <div class="hm-section-title">Execution Tree ({ws.runTrees.length})</div>
                    <For each={ws.runTrees}>
                      {(node) => <RunTreeBranch node={node} dispatchesByRun={dispatchesByRun()} workstreams={props.hub?.workstreams ?? []} busy={anyBusy()} onReassign={props.onReassignWorkstream} />}
                    </For>
                  </div>
                </Show>
                <Show when={ws.commits.length > 0}>
                  <div class="hm-tree-branch" data-testid={`ws-commits-${ws.workstreamId}`}>
                    <div class="hm-section-title">Attributed Commits ({ws.commits.length})</div>
                    <For each={ws.commits.slice(0, 6)}>
                      {(cb) => {
                        const trailers = formatCommitTrailers(cb)
                        return (
                          <div class="hm-muted">
                            <span class="hm-mono">{readStr(cb, "commit_sha").slice(0, 7)}</span> {sanitizeHumanText(readStr(cb, "summary"), "Commit")}
                            <Show when={trailers}><div class="hm-mono">{trailers}</div></Show>
                          </div>
                        )
                      }}
                    </For>
                  </div>
                </Show>
              </details>
            )}
          </For>
        </Show>
      </div>
      <div class="hm-card" data-testid="hub-changes-card">
        <div class="hm-card-head">
          <span class="hm-card-title">Material edits ({materialDeltas().length})</span>
          <span class="hm-muted">{recentCommits().length} recent commits</span>
        </div>
        <Show when={materialDeltas().length > 0} fallback={<div class="hm-muted">Working tree has no material tracked edits.</div>}>
          <For each={materialDeltas().slice(0, 10)}>
            {(delta) => <div class="hm-mono">[{sanitizeHumanText(readStr(delta, "op"), "M")}] {sanitizeHumanText(readStr(delta, "rel_path"))}</div>}
          </For>
        </Show>
        <Show when={recentCommits().length > 0}>
          <div class="hm-section-title">Commits That Tell</div>
          <For each={recentCommits()}>
            {(cb) => {
              const trailers = formatCommitTrailers(cb)
              return (
                <div class="hm-muted">
                  <span class="hm-mono">{readStr(cb, "commit_sha").slice(0, 7)}</span> [{sanitizeHumanText(readStr(cb, "sector"), "code")}] {sanitizeHumanText(readStr(cb, "summary"), "Commit")}
                  <Show when={trailers}>{" · "}<span class="hm-mono">{trailers}</span></Show>
                </div>
              )
            }}
          </For>
        </Show>
        <Show when={noiseDeltas().length > 0}>
          <details class="hm-noise-disclosure" data-testid="hub-noise-disclosure">
            <summary>Untracked noise ({noiseDeltas().length}) — excluded from material changes</summary>
            <For each={noiseDeltas().slice(0, 15)}>{(noise) => <div class="hm-mono">{sanitizeHumanText(readStr(noise, "rel_path"))}</div>}</For>
          </details>
        </Show>
      </div>
    </div>
  )
}
