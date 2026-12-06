/** @jsxImportSource solid-js */
import type { Context } from "@opencode/plugin/gui"
import { For, Show, createMemo } from "solid-js"
import {
  formatFreshnessPillHuman,
  formatReceiptBadgeHuman,
  sanitizeActionCopy,
  sanitizeHumanText,
  type StalenessVerdict,
} from "../../../core/index.ts"
import type { DaemonBridgeState, HubResponse } from "./ipc-contract.ts"

export interface HubTabProps {
  readonly ctx: Context
  readonly hub: HubResponse | undefined
  readonly loading: boolean
  readonly error: unknown
  readonly bridgeState: DaemonBridgeState | undefined
  readonly stagedHandoffMarkdown: string | null
  readonly actionBusy: boolean
  readonly actionMessage: string | null
  readonly actionError: string | null
  readonly onRetry: () => void
  readonly onStartDaemon: () => void
  readonly onOpenSetup: () => void
  readonly onFreshSession: () => void
  readonly onAttachOrientChip: () => void
  readonly onRunImpactedTests: (paths: readonly string[]) => void
  readonly onStageHandoff: (sourceRunId: string | null) => void
  readonly onOpenDraftWithText: (text: string) => void
  readonly onCopyText: (text: string) => void
}

interface NormalizedRunRow {
  readonly runId: string
  readonly harness: string
  readonly role: string
  readonly mode: string
  readonly modelRef: string
  readonly status: string
  readonly lastActiveAt: number
  readonly freshnessPill: string
  readonly freshnessTone: "success" | "warning" | "error" | "primary"
  readonly linkedCount: number
  readonly reason: string
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

function readStr(obj: Record<string, unknown>, key: string): string {
  const v = obj[key]
  return typeof v === "string" ? v : ""
}

function readNum(obj: Record<string, unknown>, key: string): number {
  const v = obj[key]
  return typeof v === "number" && Number.isFinite(v) ? v : 0
}

function readRecArray(obj: Record<string, unknown>, key: string): Record<string, unknown>[] {
  const v = obj[key]
  return Array.isArray(v) ? v.filter(isRecord) : []
}

function parseStalenessVerdict(raw: string): StalenessVerdict | null {
  if (raw === "VALID" || raw === "BEHIND_CLEAN" || raw === "PARTIAL_DRIFT" || raw === "SUPERSEDED") {
    return raw
  }
  return null
}

function pillToneForVerdict(verdict: StalenessVerdict): "success" | "warning" | "error" | "primary" {
  switch (verdict) {
    case "VALID":
      return "success"
    case "BEHIND_CLEAN":
      return "primary"
    case "PARTIAL_DRIFT":
      return "warning"
    case "SUPERSEDED":
      return "error"
  }
}

const RUN_STATUS_LABELS: Readonly<Record<string, string>> = {
  running: "Running",
  waiting_human: "Needs approval",
  compacting: "Compacting",
  idle: "Idle",
  completed: "Completed",
  failed: "Failed",
  aborted: "Stopped",
  cancelled: "Stopped",
  stale_snapshot: "Outdated snapshot",
}

function formatRunStatusHuman(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return "Unknown"
  const normalized = trimmed.toLowerCase()
  const mapped = RUN_STATUS_LABELS[normalized]
  if (mapped) return mapped
  if (/^[a-z0-9]+(?:_[a-z0-9]+)+$/.test(normalized)) {
    return normalized
      .split("_")
      .map((part, idx) => (idx === 0 ? `${part.slice(0, 1).toUpperCase()}${part.slice(1)}` : part))
      .join(" ")
  }
  return sanitizeHumanText(trimmed, "Unknown")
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
}

function formatCloseoutGateHuman(gate: Record<string, unknown> | null | undefined): string {
  if (!gate || !isRecord(gate)) return ""
  const rawDetails = readStr(gate, "details").trim()
  if (rawDetails && !/\bis_stale=/.test(rawDetails) && !/\b[a-z]+(?:_[a-z]+)+\b/.test(rawDetails)) {
    return sanitizeHumanText(rawDetails)
  }
  const rawReason = readStr(gate, "reason").trim()
  if (!rawReason) return rawDetails ? sanitizeHumanText(rawDetails) : ""
  const mapped = CLOSEOUT_REASON_LABELS[rawReason]
  if (mapped) return mapped
  if (/^[a-z0-9]+(?:_[a-z0-9]+)+$/.test(rawReason)) {
    return "Verification status requires a fresh run."
  }
  return sanitizeHumanText(rawReason)
}

function computePlainReceiptBadge(hub: HubResponse): string {
  const gate = hub.closeout_gate
  if (gate && isRecord(gate) && gate.verified === false && hub.latest_receipt) {
    return "Outdated"
  }
  const rawBadge = hub.receipt_badge.trim()
  if (rawBadge === "Outdated" || rawBadge === "STALE") {
    return formatReceiptBadgeHuman("STALE")
  }
  const latest = hub.latest_receipt
  if (latest && isRecord(latest)) {
    const exitCode = readNum(latest, "exit_code")
    const isStale = readNum(latest, "is_stale")
    const rawOutcome = readStr(latest, "outcome")
    const gitHeadSha = readStr(latest, "git_head_sha")
    const outcome =
      rawOutcome === "pass" || rawOutcome === "fail" || rawOutcome === "timeout" || rawOutcome === "cancelled"
        ? rawOutcome
        : "fail"
    return formatReceiptBadgeHuman({
      exit_code: exitCode,
      is_stale: isStale === 0 ? 0 : 1,
      outcome,
      git_head_sha: gitHeadSha,
    })
  }
  if (rawBadge === "PASS") return formatReceiptBadgeHuman("PASS")
  if (rawBadge === "NO_RECEIPT" || !rawBadge) return formatReceiptBadgeHuman("NO_RECEIPT")
  return sanitizeHumanText(rawBadge, "No receipt")
}

export function HubTab(props: HubTabProps) {
  const errorText = createMemo(() => {
    if (props.error) {
      const msg = props.error instanceof Error ? props.error.message : String(props.error)
      return sanitizeActionCopy(msg, "Unable to reach Hivemind daemon.")
    }
    const hub = props.hub
    if (hub && !hub.ok && hub.daemonStatus !== "stopped" && hub.error) {
      return sanitizeActionCopy(hub.error, "Unable to load repository hub.")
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

  const receiptBadge = createMemo(() => {
    const hub = props.hub
    if (!hub) return "No receipt"
    return computePlainReceiptBadge(hub)
  })

  const receiptTone = createMemo<"success" | "warning" | "error">(() => {
    const b = receiptBadge()
    if (b.startsWith("Verified @")) return "success"
    if (b === "Outdated") return "warning"
    return "error"
  })

  const latestReceiptCommand = createMemo(() => {
    const latest = props.hub?.latest_receipt
    if (!latest || !isRecord(latest)) return ""
    return sanitizeHumanText(readStr(latest, "command"))
  })

  const closeoutReason = createMemo(() => {
    return formatCloseoutGateHuman(props.hub?.closeout_gate)
  })

  const deduplicatedRuns = createMemo<readonly NormalizedRunRow[]>(() => {
    const hub = props.hub
    if (!hub) return []
    const foreignIds = new Set<string>()
    for (const link of hub.foreign_run_links) {
      const fid = readStr(link, "foreign_run_id")
      if (fid) foreignIds.add(fid)
    }
    return hub.runs
      .filter((r) => {
        const id = readStr(r, "run_id")
        return Boolean(id) && !foreignIds.has(id)
      })
      .slice()
      .sort((a, b) => readNum(b, "last_active_at") - readNum(a, "last_active_at"))
      .map((r): NormalizedRunRow => {
        const staleness = isRecord(r.staleness) ? r.staleness : null
        const verdict = (staleness ? parseStalenessVerdict(readStr(staleness, "verdict")) : null) ?? "VALID"
        const rawPill = readStr(r, "freshness_pill")
        const freshnessPill = rawPill ? sanitizeHumanText(rawPill) : formatFreshnessPillHuman(verdict)
        const harnessRaw = readStr(r, "harness").trim()
        const roleRaw = readStr(r, "role").trim()
        const modeRaw = readStr(r, "mode").trim()
        const modelRaw = readStr(r, "model_ref").trim()
        const statusRaw = readStr(r, "status").trim()
        const linked = readRecArray(r, "foreign_links")
        return {
          runId: readStr(r, "run_id"),
          harness: sanitizeHumanText(harnessRaw, "Unknown harness"),
          role: roleRaw ? sanitizeHumanText(roleRaw) : "",
          mode: modeRaw ? sanitizeHumanText(modeRaw) : "",
          modelRef: modelRaw ? sanitizeHumanText(modelRaw) : "Model unset",
          status: formatRunStatusHuman(statusRaw),
          lastActiveAt: readNum(r, "last_active_at"),
          freshnessPill,
          freshnessTone: pillToneForVerdict(verdict),
          linkedCount: linked.length,
          reason: staleness ? sanitizeHumanText(readStr(staleness, "reason")) : "",
        }
      })
  })

  const materialDeltas = createMemo(() => props.hub?.material_deltas ?? [])
  const noiseDeltas = createMemo(() => props.hub?.noise_deltas ?? [])
  const materialPaths = createMemo(() =>
    materialDeltas()
      .map((d) => readStr(d, "rel_path"))
      .filter(Boolean),
  )

  const recentCommits = createMemo(() => (props.hub?.commit_batches ?? []).slice(0, 6))
  const primaryRunId = createMemo(() => deduplicatedRuns()[0]?.runId ?? null)

  return (
    <div class="hm-body" data-testid="hub-tab-body">
      <Show when={errorText()}>
        {(msg) => (
          <div class="hm-error-banner" data-testid="hub-error-banner">
            <div>{msg()}</div>
            <div class="hm-quick-actions">
              <span data-testid="hub-retry-btn">
                <props.ctx.ui.Button variant="contrast" size="small" icon="refresh" onClick={() => props.onRetry()}>
                  Retry
                </props.ctx.ui.Button>
              </span>
            </div>
          </div>
        )}
      </Show>

      <Show when={needsSetupAlert()}>
        <div class="hm-alert-strip" data-testid="hub-prereq-alert">
          <span>
            {daemonStopped()
              ? "Daemon Off — start the Hivemind background daemon to track trajectories."
              : !props.hub?.project
                ? "Repository not initialized yet — run deterministic setup in Setup & Harnesses."
                : "One or more harness MCP configs are not wired yet."}
          </span>
          <div class="hm-quick-actions">
            <Show when={daemonStopped()}>
              <span data-testid="hub-start-daemon-btn">
                <props.ctx.ui.Button variant="contrast" size="small" onClick={() => props.onStartDaemon()}>
                  Start Daemon
                </props.ctx.ui.Button>
              </span>
            </Show>
            <span data-testid="hub-goto-setup-btn">
              <props.ctx.ui.Button variant="neutral" size="small" onClick={() => props.onOpenSetup()}>
                Open Setup
              </props.ctx.ui.Button>
            </span>
          </div>
        </div>
      </Show>

      <Show when={props.loading && !props.hub}>
        <div class="hm-card" data-testid="hub-loading">
          <props.ctx.ui.Loader size="small" />
          <span class="hm-muted">Loading repository status...</span>
        </div>
      </Show>

      <div class="hm-card" data-testid="hub-receipt-strip">
        <div class="hm-card-head">
          <span class="hm-card-title">Verification Receipt</span>
          <span class="hm-badge" data-tone={receiptTone()} data-testid="hub-receipt-badge">
            {receiptBadge()}
          </span>
        </div>
        <Show when={latestReceiptCommand()}>
          <div class="hm-muted hm-mono">Command: {latestReceiptCommand()}</div>
        </Show>
        <Show when={closeoutReason()}>
          <div class="hm-muted">{closeoutReason()}</div>
        </Show>
        <div class="hm-quick-actions" data-testid="hub-quick-actions">
          <span data-testid="btn-fresh-session">
            <props.ctx.ui.Button
              variant="neutral"
              size="small"
              disabled={props.actionBusy}
              onClick={() => props.onFreshSession()}
            >
              + Fresh Session
            </props.ctx.ui.Button>
          </span>
          <span data-testid="btn-attach-orient">
            <props.ctx.ui.Button
              variant="neutral"
              size="small"
              disabled={props.actionBusy}
              onClick={() => props.onAttachOrientChip()}
            >
              Attach Orient Chip
            </props.ctx.ui.Button>
          </span>
          <span data-testid="btn-run-tests" data-action-kind="test">
            <props.ctx.ui.Button
              variant="contrast"
              size="small"
              disabled={props.actionBusy}
              onClick={() => props.onRunImpactedTests(materialPaths())}
            >
              Run Impacted Tests
            </props.ctx.ui.Button>
          </span>
          <span data-testid="btn-stage-handoff">
            <props.ctx.ui.Button
              variant="neutral"
              size="small"
              disabled={props.actionBusy}
              onClick={() => props.onStageHandoff(primaryRunId())}
            >
              Stage Handoff Packet
            </props.ctx.ui.Button>
          </span>
        </div>
        <Show when={props.actionMessage}>
          <div class="hm-muted" data-testid="hub-action-message">
            {sanitizeHumanText(props.actionMessage)}
          </div>
        </Show>
        <Show when={props.actionError}>
          <div class="hm-error-banner" data-testid="hub-action-error">
            {sanitizeActionCopy(props.actionError, "Action failed.")}
          </div>
        </Show>
      </div>

      <Show when={props.stagedHandoffMarkdown}>
        {(markdown) => (
          <div class="hm-card" data-testid="hub-staged-handoff-card">
            <div class="hm-card-head">
              <span class="hm-card-title">Staged Handoff Packet</span>
              <div class="hm-quick-actions">
                <span data-testid="btn-handoff-draft">
                  <props.ctx.ui.Button
                    variant="contrast"
                    size="small"
                    onClick={() => props.onOpenDraftWithText(sanitizeHumanText(markdown()))}
                  >
                    Open Fresh Draft
                  </props.ctx.ui.Button>
                </span>
                <span data-testid="btn-handoff-copy">
                  <props.ctx.ui.Button
                    variant="neutral"
                    size="small"
                    onClick={() => props.onCopyText(sanitizeHumanText(markdown()))}
                  >
                    Copy
                  </props.ctx.ui.Button>
                </span>
              </div>
            </div>
            <pre class="hm-mono">{sanitizeHumanText(markdown())}</pre>
          </div>
        )}
      </Show>

      <div class="hm-section-title">Active Harness Runs ({deduplicatedRuns().length})</div>
      <div class="hm-graph-grid" data-testid="hub-runs-list">
        <Show
          when={deduplicatedRuns().length > 0}
          fallback={<div class="hm-muted">No recorded runs for this project yet.</div>}
        >
          <For each={deduplicatedRuns()}>
            {(run) => (
              <div class="hm-card" data-testid={`hub-run-card-${run.runId}`}>
                <div class="hm-card-head">
                  <span class="hm-card-title">
                    {run.harness}
                    <Show when={run.role || run.mode}>
                      {" · "}
                      {[run.role, run.mode].filter(Boolean).join(" · ")}
                    </Show>
                  </span>
                  <span class="hm-badge" data-tone={run.freshnessTone}>
                    {run.freshnessPill}
                  </span>
                </div>
                <div class="hm-muted">
                  Model: {run.modelRef} · Status: {run.status}
                  <Show when={run.linkedCount > 0}>
                    {" · "}
                    Unified ({run.linkedCount} linked)
                  </Show>
                </div>
                <Show when={run.reason}>
                  <div class="hm-muted">{run.reason}</div>
                </Show>
              </div>
            )}
          </For>
        </Show>
      </div>

      <div class="hm-card" data-testid="hub-changes-card">
        <div class="hm-card-head">
          <span class="hm-card-title">Material edits ({materialDeltas().length})</span>
          <span class="hm-muted">{recentCommits().length} recent commits</span>
        </div>
        <Show
          when={materialDeltas().length > 0}
          fallback={<div class="hm-muted">Working tree has no material tracked edits.</div>}
        >
          <For each={materialDeltas().slice(0, 10)}>
            {(delta) => (
              <div class="hm-mono">
                [{sanitizeHumanText(readStr(delta, "op"), "M")}] {sanitizeHumanText(readStr(delta, "rel_path"))}
              </div>
            )}
          </For>
        </Show>
        <Show when={recentCommits().length > 0}>
          <div class="hm-section-title">Recent Commits</div>
          <For each={recentCommits()}>
            {(cb) => (
              <div class="hm-muted">
                <span class="hm-mono">{readStr(cb, "commit_sha").slice(0, 7)}</span>{" "}
                [{sanitizeHumanText(readStr(cb, "sector"), "code")}]{" "}
                {sanitizeHumanText(readStr(cb, "summary"), "Commit")}
              </div>
            )}
          </For>
        </Show>
        <Show when={noiseDeltas().length > 0}>
          <details class="hm-noise-disclosure" data-testid="hub-noise-disclosure">
            <summary>Untracked noise ({noiseDeltas().length}) — excluded from material changes</summary>
            <For each={noiseDeltas().slice(0, 15)}>
              {(noise) => <div class="hm-mono">{sanitizeHumanText(readStr(noise, "rel_path"))}</div>}
            </For>
          </details>
        </Show>
      </div>
    </div>
  )
}
