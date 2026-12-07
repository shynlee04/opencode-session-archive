/** @jsxImportSource solid-js */
import { createKeyed, type Context, type MountedSession, type SessionScreen } from "@opencode/plugin/gui"
import { For, Show, createMemo, createSignal } from "solid-js"
import {
  buildTrajectoryMentionNote,
  classifyHumanStatusTone,
  formatReceiptHealthBadgeHuman,
  sanitizeHumanMarkdown,
  sanitizeHumanText,
  type TrajectoryMentionNode,
  type TrajectoryStatusTone,
} from "../../../core/index.ts"
import { BlankSessionView, type RecentSessionFilterQuery } from "./blank-session-view.tsx"
import type {
  DaemonBridgeState,
  HubResponse,
  RecentHumanSessionDto,
  RecentHumanSessionsResponse,
  RelatedCrossHarnessRunDto,
  SessionTrajectoryDto,
  SessionTrajectoryResponse,
  TrajectoryLoopDto,
  TrajectorySubagentDto,
  TrajectoryTurnDto,
} from "./ipc-contract.ts"
import { sanitizeScrubbedError } from "./response-mappers.ts"

export type { RecentSessionFilterQuery }

export interface TrajectoryTabProps {
  readonly ctx: Context
  readonly session: MountedSession
  readonly screen: SessionScreen
  readonly trajectoryRes: SessionTrajectoryResponse | undefined
  readonly hub: HubResponse | undefined
  readonly bridgeState: DaemonBridgeState | undefined
  readonly loading: boolean
  readonly error: unknown
  readonly busyAction: string | null
  readonly actionMessage: string | null
  readonly actionError: string | null
  readonly onRetry: () => void
  readonly onStartDaemon: () => Promise<void>
  readonly onRunChecks: () => Promise<void>
  readonly onReassignWorkstream: (runId: string, targetWorkstreamId: string) => Promise<void>
  readonly onSearchRecentSessions: (filters: RecentSessionFilterQuery) => Promise<RecentHumanSessionsResponse | null>
  readonly onOpenSession: (opencodeSessionId: string) => void
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)
const readStr = (obj: Record<string, unknown>, key: string): string => (typeof obj[key] === "string" ? obj[key] : "")

function formatDurationCompact(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "<1s"
  const sec = Math.round(ms / 1000)
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  if (min < 60) return rem > 0 ? `${min}m ${rem}s` : `${min}m`
  return `${Math.floor(min / 60)}h ${min % 60}m`
}

function formatTimeShort(ts: number | null | undefined): string {
  if (typeof ts !== "number" || !Number.isFinite(ts) || ts < 1_000_000_000_000) return ""
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
}

function toggleInSet(prev: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(prev)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  return next
}

function resolveVerificationBadge(hub: HubResponse | undefined): {
  readonly label: string
  readonly tone: TrajectoryStatusTone
  readonly needsCheck: boolean
} {
  const health = hub?.receipt_health
  if (health && isRecord(health)) {
    const status = readStr(health, "status")
    const label = formatReceiptHealthBadgeHuman({
      status,
      outcome: readStr(health, "outcome"),
      freshness: readStr(health, "freshness"),
      dominantScope: readStr(health, "dominantScope"),
      gitHeadSha: readStr(health, "gitHeadSha") || null,
    })
    const gateFailed = hub?.closeout_gate && isRecord(hub.closeout_gate) && hub.closeout_gate.verified === false
    return { label, tone: classifyHumanStatusTone(label), needsCheck: status !== "pass" || Boolean(gateFailed) }
  }
  return { label: "No receipt", tone: "neutral", needsCheck: true }
}

function resolveCombinedHeaderStatus(
  traj: SessionTrajectoryDto,
  hub: HubResponse | undefined,
): { readonly label: string; readonly tone: TrajectoryStatusTone } {
  const activeStaleness = hub?.active_staleness
  const rawBase = sanitizeHumanText(traj.statusLabel || traj.status, "Active")
  const affectedIds = activeStaleness?.affected_run_ids
  const affectsSession =
    !affectedIds ||
    affectedIds.length === 0 ||
    affectedIds.includes(traj.runId) ||
    (traj.foreignBridge?.foreignRunId !== undefined && affectedIds.includes(traj.foreignBridge.foreignRunId))
  if (activeStaleness && activeStaleness.verdict && activeStaleness.verdict !== "VALID" && affectsSession) {
    const pill = sanitizeHumanText(activeStaleness.freshness_pill || activeStaleness.reason)
    if (pill && !rawBase.toLowerCase().includes(pill.toLowerCase())) {
      const combined = `${pill} · ${rawBase}`
      return { label: combined, tone: classifyHumanStatusTone(combined) }
    }
    if (pill) return { label: pill, tone: classifyHumanStatusTone(pill) }
  }
  return { label: rawBase, tone: classifyHumanStatusTone(rawBase) }
}

export function TrajectoryTab(props: TrajectoryTabProps) {
  const [expandedTurns, setExpandedTurns] = createSignal<ReadonlySet<string>>(new Set())
  const [expandedSubagents, setExpandedSubagents] = createSignal<ReadonlySet<string>>(new Set())
  const [expandedRelated, setExpandedRelated] = createSignal(false)
  const [reassignTarget, setReassignTarget] = createSignal("")

  createKeyed(
    () => props.session.key,
    () => {
      setExpandedTurns(new Set<string>())
      setExpandedSubagents(new Set<string>())
      setExpandedRelated(false)
      setReassignTarget("")
    },
  )

  const daemonStopped = createMemo(() =>
    props.bridgeState?.status === "stopped" ||
    props.trajectoryRes?.daemonStatus === "stopped" ||
    props.trajectoryRes?.state === "offline",
  )

  const errorText = createMemo(() => {
    if (props.error) {
      const msg = props.error instanceof Error ? props.error.message : String(props.error)
      return sanitizeScrubbedError(msg, "Failed to load session trajectory.")
    }
    const res = props.trajectoryRes
    if (res && !res.ok && res.state !== "offline" && res.daemonStatus !== "stopped" && res.error) {
      return sanitizeScrubbedError(res.error, "Failed to load session trajectory.")
    }
    return null
  })

  const activeTrajectory = createMemo(() =>
    props.trajectoryRes?.state === "active" && props.trajectoryRes.trajectory ? props.trajectoryRes.trajectory : null,
  )

  const verification = createMemo(() => resolveVerificationBadge(props.hub))

  const attachMention = (node: TrajectoryMentionNode) => {
    const note = buildTrajectoryMentionNote(props.ctx.id, node)
    props.screen.composer.attach(note)
    props.screen.composer.focus()
    props.ctx.toast.show({ title: "Mention attached", description: `Added ${note.label} to chat composer.`, variant: "success" })
  }

  const mentionSession = (t: SessionTrajectoryDto) =>
    attachMention({
      kind: "session", id: t.runId || t.sessionId, sessionId: t.sessionId, runId: t.runId,
      title: t.title, harness: t.harness, modelRef: t.modelRef, branch: t.branch, headSha: t.headSha,
      status: t.statusLabel, files: t.touchedFiles, commitShas: t.commits.map((c) => c.shortSha),
      summary: `${t.turns.length} turn(s), ${t.commits.length} commit(s), ${t.totalSubagents} subagent(s)`,
    })

  const mentionTurn = (t: SessionTrajectoryDto, turn: TrajectoryTurnDto) =>
    attachMention({
      kind: "turn", id: turn.turnId, sessionId: t.sessionId, runId: t.runId, turnSeq: turn.turnSeq,
      title: turn.promptHeadline || `Turn ${turn.turnSeq}`, harness: turn.harness, modelRef: t.modelRef,
      branch: t.branch, headSha: t.headSha, loopKind: turn.loopKind, status: turn.loopStatus ?? t.status,
      files: turn.touchedFiles, commitShas: turn.commits.map((c) => c.shortSha),
      inputPrompt: turn.inputPrompt, outputSummary: turn.assistantOutcomeSummary,
    })

  const mentionLoop = (t: SessionTrajectoryDto, turn: TrajectoryTurnDto, loop: TrajectoryLoopDto) =>
    attachMention({
      kind: "loop", id: loop.workflowLoopId, sessionId: t.sessionId, runId: t.runId, turnSeq: turn.turnSeq,
      title: `${loop.loopKind} (${loop.stage})`, harness: turn.harness, loopKind: loop.loopKind,
      status: loop.exitGateStatus, files: turn.touchedFiles, commitShas: turn.commits.map((c) => c.shortSha),
      summary: `${loop.orchestrationPattern} loop · ${loop.exitGateStatus}`,
    })

  const mentionSubagent = (t: SessionTrajectoryDto, sub: TrajectorySubagentDto) =>
    attachMention({
      kind: "subagent", id: sub.dispatchId, sessionId: t.sessionId, runId: sub.childRunId ?? sub.parentRunId,
      turnSeq: sub.turnSeq, role: sub.role, title: sub.title, harness: sub.harness, modelRef: sub.modelRef,
      status: sub.status, files: sub.touchedFiles, commitShas: sub.commitShas,
      inputPrompt: sub.inputPrompt, outputSummary: sub.outputSummary,
    })

  const mentionRelated = (rel: RelatedCrossHarnessRunDto) =>
    attachMention({
      kind: "related_run", id: rel.runId, runId: rel.runId, sessionId: rel.opencodeSessionId, title: rel.title,
      harness: rel.harness, modelRef: rel.modelRef, branch: rel.branch, headSha: rel.headSha,
      status: rel.status, edgeKind: rel.edgeKind, files: rel.sharedTargets, summary: rel.summary,
    })

  const mentionRecent = (item: RecentHumanSessionDto) =>
    attachMention({
      kind: "session", id: item.runId, sessionId: item.sessionId, runId: item.runId, title: item.title,
      harness: item.harness, modelRef: item.modelRef, branch: item.branch, headSha: item.headSha,
      status: item.verificationStatus, files: item.touchedFiles, summary: item.summary,
    })

  return (
    <div class="hm-body" data-testid="trajectory-tab-body">
      <Show when={errorText()}>
        {(msg) => (
          <div class="hm-error-banner" data-testid="trajectory-error-banner">
            <div>{msg()}</div>
            <div class="hm-quick-actions">
              <span data-testid="trajectory-retry-btn">
                <props.ctx.ui.Button variant="contrast" size="small" icon="refresh" onClick={() => props.onRetry()}>Retry</props.ctx.ui.Button>
              </span>
            </div>
          </div>
        )}
      </Show>

      <Show when={daemonStopped()}>
        <div class="hm-card" data-testid="trajectory-daemon-off">
          <div class="hm-card-head">
            <span class="hm-card-title">Hivemind Daemon Offline</span>
            <span class="hm-badge" data-tone="error">Stopped</span>
          </div>
          <div class="hm-muted">Start the local daemon to view live session trajectories and cross-harness activity.</div>
          <div class="hm-quick-actions">
            <span data-testid="trajectory-start-daemon-btn">
              <props.ctx.ui.Button
                variant="contrast"
                size="small"
                busy={props.busyAction === "daemon"}
                disabled={props.busyAction !== null}
                onClick={() => void props.onStartDaemon()}
              >
                Start Daemon
              </props.ctx.ui.Button>
            </span>
          </div>
        </div>
      </Show>

      <Show when={props.loading && !props.trajectoryRes && !daemonStopped()}>
        <div class="hm-card" data-testid="trajectory-loading">
          <props.ctx.ui.Loader size="small" />
          <span class="hm-muted">Loading session trajectory...</span>
        </div>
      </Show>

      <Show when={props.actionMessage}>
        {(msg) => <div class="hm-notice-banner" data-testid="trajectory-action-status">{sanitizeHumanText(msg())}</div>}
      </Show>
      <Show when={props.actionError}>
        {(msg) => <div class="hm-error-banner" data-testid="trajectory-action-error">{msg()}</div>}
      </Show>

      <Show when={!daemonStopped() && activeTrajectory()}>
        {(traj) => {
          const headerStatus = createMemo(() => resolveCombinedHeaderStatus(traj(), props.hub))
          const refLabel = createMemo(() => {
            const b = sanitizeHumanText(traj().branch ?? "", "HEAD")
            return traj().shortSha ? `${b}@${traj().shortSha}` : b
          })
          const candidates = createMemo(() => traj().candidateWorkstreamIds.slice(0, 2))
          const effectiveReassignTarget = createMemo(() => {
            const cur = reassignTarget()
            const list = candidates()
            return cur && list.includes(cur) ? cur : (list[0] ?? "")
          })
          return (
            <>
              <div class="hm-card hm-traj-header" data-testid="trajectory-header">
                <div class="hm-card-head">
                  <span class="hm-card-title" data-testid="trajectory-title">
                    {sanitizeHumanText(traj().title, "Active Session")}
                  </span>
                  <span class="hm-badge" data-testid="trajectory-status-badge" data-tone={headerStatus().tone}>
                    {headerStatus().label}
                  </span>
                </div>

                <div class="hm-chip-row hm-traj-meta">
                  <span class="hm-chip" data-testid="trajectory-branch-ref">{refLabel()}</span>
                  <span class="hm-chip" data-testid="trajectory-harness-chip">
                    {sanitizeHumanText(traj().harness, "opencode")}
                    <Show when={traj().modelRef}>{(m) => <> · {sanitizeHumanText(m())}</>}</Show>
                  </span>
                  <Show when={traj().foreignBridge}>
                    {(bridge) => (
                      <span class="hm-chip" data-testid="trajectory-bridge-chip" data-tone="ok">
                        Steward bridge · {sanitizeHumanText(bridge().foreignHarness, "external")}
                      </span>
                    )}
                  </Show>
                  <Show when={formatTimeShort(traj().startedAt)}>
                    {(tStart) => <span class="hm-muted">{tStart()} · {formatDurationCompact(traj().durationMs)}</span>}
                  </Show>
                </div>

                <div class="hm-quick-actions">
                  <span class="hm-badge" data-testid="trajectory-receipt-badge" data-tone={verification().tone}>
                    {verification().label}
                  </span>
                  <span data-testid="mention-session-btn">
                    <props.ctx.ui.Button variant="neutral" size="small" onClick={() => mentionSession(traj())}>@ Mention</props.ctx.ui.Button>
                  </span>
                  <Show when={verification().needsCheck}>
                    <span data-testid="btn-run-checks">
                      <props.ctx.ui.Button
                        variant="contrast"
                        size="small"
                        busy={props.busyAction === "checks"}
                        disabled={props.busyAction !== null}
                        onClick={() => void props.onRunChecks()}
                      >
                        Run Checks
                      </props.ctx.ui.Button>
                    </span>
                  </Show>
                </div>

                <Show when={traj().assignmentState === "ambiguous" && candidates().length > 0}>
                  <div class="hm-traj-reassign" data-testid="trajectory-reassign-bar">
                    <span class="hm-muted">Workstream needs confirmation:</span>
                    <select
                      class="hm-select"
                      data-testid="trajectory-reassign-select"
                      value={effectiveReassignTarget()}
                      onChange={(e) => setReassignTarget(e.currentTarget.value)}
                    >
                      <For each={candidates()}>
                        {(wsId) => (
                          <option value={wsId} selected={effectiveReassignTarget() === wsId}>
                            {sanitizeHumanText(wsId)}
                          </option>
                        )}
                      </For>
                    </select>
                    <span data-testid="btn-reassign-workstream">
                      <props.ctx.ui.Button
                        variant="contrast"
                        size="small"
                        busy={props.busyAction === "reassign"}
                        disabled={props.busyAction !== null || !effectiveReassignTarget()}
                        onClick={() => {
                          const target = effectiveReassignTarget()
                          if (target) void props.onReassignWorkstream(traj().runId, target)
                        }}
                      >
                        Confirm
                      </props.ctx.ui.Button>
                    </span>
                  </div>
                </Show>
              </div>

              <div class="hm-section" data-testid="trajectory-turns-list">
                <div class="hm-section-head">
                  <span class="hm-section-title">Session Timeline ({traj().turns.length})</span>
                  <span class="hm-muted">
                    {traj().commits.length} commits · {traj().touchedFiles.length} files · {traj().totalSubagents} subagents
                  </span>
                </div>
                <Show
                  when={traj().turns.length > 0}
                  fallback={<div class="hm-muted">Waiting for the first completed prompt turn in this session.</div>}
                >
                  <For each={traj().turns}>
                    {(turn) => {
                      const isTurnOpen = () => expandedTurns().has(turn.turnId)
                      return (
                        <div class="hm-card hm-turn-card" data-testid={`trajectory-turn-${turn.turnSeq}`}>
                          <div class="hm-turn-row">
                            <button
                              type="button"
                              class="hm-disclosure-btn"
                              data-testid={`turn-toggle-${turn.turnSeq}`}
                              aria-expanded={isTurnOpen()}
                              onClick={() => setExpandedTurns((prev) => toggleInSet(prev, turn.turnId))}
                            >
                              <span class="hm-caret">{isTurnOpen() ? "▾" : "▸"}</span>
                              <span class="hm-turn-seq">T{turn.turnSeq}</span>
                              <span class="hm-turn-headline">{sanitizeHumanText(turn.promptHeadline, `Turn ${turn.turnSeq}`)}</span>
                            </button>
                            <span data-testid={`mention-turn-${turn.turnSeq}`}>
                              <props.ctx.ui.Button variant="ghost-muted" size="small" onClick={() => mentionTurn(traj(), turn)}>@ Mention</props.ctx.ui.Button>
                            </span>
                          </div>

                          <div class="hm-turn-summary-line">
                            <Show when={formatTimeShort(turn.startedAt)}>{(ts) => <span>{ts()}</span>}</Show>
                            <span>{formatDurationCompact(turn.durationMs)}</span>
                            <span>{sanitizeHumanText(turn.agentLabel)} · {sanitizeHumanText(turn.harness)}</span>
                            <Show when={turn.loopKind}>
                              {(lk) => (
                                <span class="hm-chip" data-tone={classifyHumanStatusTone(turn.loopStatus ?? "open")}>
                                  {sanitizeHumanText(lk())}
                                  <Show when={turn.loopStatus}>{(ls) => <> · {sanitizeHumanText(ls())}</>}</Show>
                                </span>
                              )}
                            </Show>
                            <span class="hm-muted">{turn.counts.commits}c · {turn.counts.files}f · {turn.counts.subagents} sub</span>
                          </div>

                          <Show when={isTurnOpen()}>
                            <div class="hm-turn-detail" data-testid={`turn-detail-${turn.turnSeq}`}>
                              <div class="hm-detail-block">
                                <div class="hm-detail-label">Input Prompt</div>
                                <pre class="hm-detail-pre" data-testid={`turn-input-${turn.turnSeq}`}>
                                  {sanitizeHumanMarkdown(turn.inputPrompt, turn.promptHeadline || "No prompt recorded.")}
                                </pre>
                              </div>

                              <Show when={turn.loops.length > 0}>
                                <div class="hm-detail-block">
                                  <div class="hm-detail-label">Tasks & Loops ({turn.loops.length})</div>
                                  <For each={turn.loops}>
                                    {(loop) => (
                                      <div class="hm-sub-row">
                                        <span class="hm-chip" data-tone={classifyHumanStatusTone(loop.exitGateStatus)}>
                                          {sanitizeHumanText(loop.loopKind)} · {sanitizeHumanText(loop.orchestrationPattern)} · {sanitizeHumanText(loop.stage)} · {sanitizeHumanText(loop.exitGateStatus)}
                                        </span>
                                        <span data-testid={`mention-loop-${loop.workflowLoopId}`}>
                                          <props.ctx.ui.Button variant="ghost-muted" size="small" onClick={() => mentionLoop(traj(), turn, loop)}>@ Mention</props.ctx.ui.Button>
                                        </span>
                                      </div>
                                    )}
                                  </For>
                                </div>
                              </Show>

                              <div class="hm-detail-block">
                                <div class="hm-detail-label">Assistant Output Summary</div>
                                <pre class="hm-detail-pre" data-testid={`turn-output-${turn.turnSeq}`}>
                                  {sanitizeHumanMarkdown(turn.assistantOutcomeSummary, "In progress.")}
                                </pre>
                              </div>

                              <Show when={turn.subagents.length > 0}>
                                <div class="hm-detail-block">
                                  <div class="hm-detail-label">Subagent Runs ({turn.subagents.length})</div>
                                  <For each={turn.subagents}>
                                    {(sub) => {
                                      const isSubOpen = () => expandedSubagents().has(sub.dispatchId)
                                      return (
                                        <div class="hm-subagent-card" data-testid={`subagent-row-${sub.dispatchId}`}>
                                          <div class="hm-turn-row">
                                            <button
                                              type="button"
                                              class="hm-disclosure-btn"
                                              data-testid={`subagent-toggle-${sub.dispatchId}`}
                                              aria-expanded={isSubOpen()}
                                              onClick={() => setExpandedSubagents((prev) => toggleInSet(prev, sub.dispatchId))}
                                            >
                                              <span class="hm-caret">{isSubOpen() ? "▾" : "▸"}</span>
                                              <span>{sanitizeHumanText(sub.role)} · {sanitizeHumanText(sub.title)}</span>
                                            </button>
                                            <span class="hm-badge" data-tone={classifyHumanStatusTone(sub.status)}>{sanitizeHumanText(sub.status)}</span>
                                            <span data-testid={`mention-subagent-${sub.dispatchId}`}>
                                              <props.ctx.ui.Button variant="ghost-muted" size="small" onClick={() => mentionSubagent(traj(), sub)}>@ Mention</props.ctx.ui.Button>
                                            </span>
                                          </div>
                                          <div class="hm-muted">
                                            {sanitizeHumanText(sub.harness)}
                                            <Show when={sub.modelRef}>{(m) => <> · {sanitizeHumanText(m())}</>}</Show>
                                            {" · "}
                                            {formatDurationCompact(sub.durationMs)}
                                          </div>
                                          <Show when={isSubOpen()}>
                                            <div class="hm-subagent-detail" data-testid={`subagent-detail-${sub.dispatchId}`}>
                                              <div class="hm-detail-label">Subagent Input</div>
                                              <pre class="hm-detail-pre">{sanitizeHumanMarkdown(sub.inputPrompt, "No prompt captured.")}</pre>
                                              <div class="hm-detail-label">Subagent Output</div>
                                              <pre class="hm-detail-pre">{sanitizeHumanMarkdown(sub.outputSummary, "No summary captured.")}</pre>
                                              <Show when={sub.touchedFiles.length > 0 || sub.commitShas.length > 0}>
                                                <div class="hm-chip-row">
                                                  <For each={sub.commitShas.slice(0, 6)}>{(sha) => <span class="hm-chip">{sha.slice(0, 7)}</span>}</For>
                                                  <For each={sub.touchedFiles.slice(0, 6)}>{(file) => <span class="hm-chip">{sanitizeHumanText(file)}</span>}</For>
                                                </div>
                                              </Show>
                                            </div>
                                          </Show>
                                        </div>
                                      )
                                    }}
                                  </For>
                                </div>
                              </Show>

                              <Show when={turn.commits.length > 0 || turn.touchedFiles.length > 0}>
                                <div class="hm-detail-block">
                                  <div class="hm-detail-label">Linked Commits & Files</div>
                                  <div class="hm-chip-row">
                                    <For each={turn.commits.slice(0, 6)}>{(c) => <span class="hm-chip">{c.shortSha} · {sanitizeHumanText(c.summary)}</span>}</For>
                                    <For each={turn.touchedFiles.slice(0, 8)}>{(f) => <span class="hm-chip">{sanitizeHumanText(f)}</span>}</For>
                                  </div>
                                </div>
                              </Show>
                            </div>
                          </Show>
                        </div>
                      )
                    }}
                  </For>
                </Show>
              </div>

              <div class="hm-card" data-testid="trajectory-related-section">
                <button
                  type="button"
                  class="hm-disclosure-btn hm-drawer-head"
                  data-testid="trajectory-related-toggle"
                  aria-expanded={expandedRelated()}
                  onClick={() => setExpandedRelated((open) => !open)}
                >
                  <span class="hm-caret">{expandedRelated() ? "▾" : "▸"}</span>
                  <span class="hm-card-title">Related Cross-Harness Activity ({traj().relatedRuns.length})</span>
                </button>
                <Show when={expandedRelated()}>
                  <div class="hm-drawer-body" data-testid="trajectory-related-list">
                    <Show
                      when={traj().relatedRuns.length > 0}
                      fallback={<div class="hm-muted">No related runs detected across other harnesses yet.</div>}
                    >
                      <For each={traj().relatedRuns}>
                        {(rel) => (
                          <div class="hm-subagent-card" data-testid={`related-run-${rel.runId}`}>
                            <div class="hm-card-head">
                              <span class="hm-card-title">{sanitizeHumanText(rel.title)}</span>
                              <span class="hm-chip">{sanitizeHumanText(rel.edgeLabel)}</span>
                            </div>
                            <div class="hm-muted">
                              {sanitizeHumanText(rel.harness)}
                              <Show when={rel.modelRef}>{(m) => <> · {sanitizeHumanText(m())}</>}</Show>
                              {" · "}
                              {formatDurationCompact(rel.durationMs)}
                            </div>
                            <div class="hm-quick-actions">
                              <span data-testid={`mention-related-${rel.runId}`}>
                                <props.ctx.ui.Button variant="neutral" size="small" onClick={() => mentionRelated(rel)}>@ Mention</props.ctx.ui.Button>
                              </span>
                              <Show when={rel.opencodeSessionId}>
                                {(ocId) => (
                                  <span data-testid={`open-related-${rel.runId}`}>
                                    <props.ctx.ui.Button variant="ghost-muted" size="small" onClick={() => props.onOpenSession(ocId())}>
                                      Open Session
                                    </props.ctx.ui.Button>
                                  </span>
                                )}
                              </Show>
                            </div>
                          </div>
                        )}
                      </For>
                    </Show>
                  </div>
                </Show>
              </div>
            </>
          )
        }}
      </Show>

      <Show when={!daemonStopped() && !activeTrajectory() && props.trajectoryRes}>
        {(res) => (
          <BlankSessionView
            ctx={props.ctx}
            session={props.session}
            res={res()}
            verification={verification()}
            busyAction={props.busyAction}
            onRunChecks={props.onRunChecks}
            onSearchRecentSessions={props.onSearchRecentSessions}
            onMentionRecent={mentionRecent}
            onOpenSession={props.onOpenSession}
          />
        )}
      </Show>
    </div>
  )
}
