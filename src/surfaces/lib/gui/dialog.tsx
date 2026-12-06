/** @jsxImportSource solid-js */
import { createLatest, type Context, type DialogHandle, type IpcClient } from "@opencode/plugin/gui"
import { For, Show, createMemo, createSignal } from "solid-js"
import {
  formatFreshnessPillHuman,
  formatReceiptBadgeHuman,
  sanitizeActionCopy,
  sanitizeHumanText,
  type StalenessVerdict,
} from "../../../core/index.ts"
import type { DaemonIpc } from "./ipc-contract.ts"

export interface HubDialogProps {
  readonly ctx: Context
  readonly dialog: DialogHandle
  readonly desktopAvailable: boolean
  readonly ipc: IpcClient<typeof DaemonIpc.spec> | undefined
  readonly selectedProjectId: () => string | null
  readonly refreshTick: () => number
  readonly onSelectProject: (projectId: string) => void
  readonly onTriggerRefresh: () => void
}

interface DialogProjectRow {
  readonly projectId: string
  readonly name: string
  readonly rawCanonicalRoot: string
  readonly canonicalRoot: string
  readonly branchHead: string
  readonly activeRunsCount: number
  readonly receiptBadge: string
  readonly freshnessPill: string
  readonly initStage: string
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

function parseStalenessVerdict(raw: string): StalenessVerdict | null {
  if (raw === "VALID" || raw === "BEHIND_CLEAN" || raw === "PARTIAL_DRIFT" || raw === "SUPERSEDED") {
    return raw
  }
  return null
}

function resolveProjectReceiptBadge(
  proj: Record<string, unknown>,
  hubFallbackReceipt?: Record<string, unknown> | null,
  hubFallbackBadge?: string,
  hubCloseoutGate?: Record<string, unknown> | null,
): string {
  const latest = isRecord(proj.latest_receipt) ? proj.latest_receipt : hubFallbackReceipt
  if (hubCloseoutGate && isRecord(hubCloseoutGate) && hubCloseoutGate.verified === false && latest) {
    return "Outdated"
  }
  const raw = (readStr(proj, "receipt_badge") || hubFallbackBadge || "").trim()
  if (raw === "Outdated" || raw === "STALE") return formatReceiptBadgeHuman("STALE")
  if (latest && isRecord(latest)) {
    const rawOutcome = readStr(latest, "outcome")
    const outcome =
      rawOutcome === "pass" || rawOutcome === "fail" || rawOutcome === "timeout" || rawOutcome === "cancelled"
        ? rawOutcome
        : "fail"
    return formatReceiptBadgeHuman({
      exit_code: readNum(latest, "exit_code"),
      is_stale: readNum(latest, "is_stale") === 0 ? 0 : 1,
      outcome,
      git_head_sha: readStr(latest, "git_head_sha"),
    })
  }
  if (raw === "PASS") return formatReceiptBadgeHuman("PASS", readStr(proj, "head_sha") || readStr(proj, "last_head_sha"))
  if (raw === "NO_RECEIPT" || !raw) return formatReceiptBadgeHuman("NO_RECEIPT")
  return sanitizeHumanText(raw, "No receipt")
}

function resolveProjectFreshness(
  proj: Record<string, unknown>,
  projectRuns: readonly Record<string, unknown>[],
  activeRunsCount: number,
): string {
  const rawVerdict =
    parseStalenessVerdict(readStr(proj, "worst_staleness_verdict")) ??
    parseStalenessVerdict(readStr(proj, "staleness_verdict"))
  if (rawVerdict) return formatFreshnessPillHuman(rawVerdict)
  const rawPill = readStr(proj, "freshness_pill").trim()
  if (rawPill) return sanitizeHumanText(rawPill)
  const topRun = projectRuns[0]
  if (topRun) {
    const staleness = isRecord(topRun.staleness) ? topRun.staleness : null
    const runVerdict = staleness ? parseStalenessVerdict(readStr(staleness, "verdict")) : null
    if (runVerdict) return formatFreshnessPillHuman(runVerdict)
    const runPill = readStr(topRun, "freshness_pill").trim()
    if (runPill) return sanitizeHumanText(runPill)
  }
  if (projectRuns.length === 0 && activeRunsCount === 0) {
    return "No runs"
  }
  if (activeRunsCount > 0) {
    return "Active"
  }
  return "Idle"
}

function pickDefaultServerId(ctx: Context): string | null {
  const ids = ctx.servers.list()
  for (const id of ids) {
    const ref = ctx.servers.get(id)
    if (ref?.builtin) return ref.id
  }
  return ids[0] ?? null
}

export function MultiProjectHubDialog(props: HubDialogProps) {
  const [localRefresh, setLocalRefresh] = createSignal(0)
  const [busyAction, setBusyAction] = createSignal(false)
  const [notice, setNotice] = createSignal<string | null>(null)
  const [actionError, setActionError] = createSignal<string | null>(null)

  const hubState = createLatest(
    () =>
      props.desktopAvailable && props.ipc
        ? `${props.selectedProjectId() ?? ""}\u0000${props.refreshTick()}\u0000${localRefresh()}`
        : undefined,
    async (_key, signal) => {
      if (!props.ipc) throw new Error("Desktop IPC unavailable")
      return await props.ipc.getHub({ projectId: props.selectedProjectId() }, { signal })
    },
  )

  const bridgeState = createMemo(() => props.ipc?.state())
  const daemonStopped = createMemo(() => bridgeState()?.status === "stopped" || hubState.latest?.daemonStatus === "stopped")

  const errorText = createMemo(() => {
    if (hubState.error) {
      const msg = hubState.error instanceof Error ? hubState.error.message : String(hubState.error)
      return sanitizeActionCopy(msg, "Failed to load multi-project hub.")
    }
    const latest = hubState.latest
    if (latest && !latest.ok && latest.daemonStatus !== "stopped" && latest.error) {
      return sanitizeActionCopy(latest.error, "Failed to load multi-project hub.")
    }
    return null
  })

  const projectRows = createMemo<readonly DialogProjectRow[]>(() => {
    const latest = hubState.latest
    const projects = latest?.projects ?? []
    const activeProjId = latest?.project && isRecord(latest.project) ? readStr(latest.project, "project_id") : ""
    const foreignIds = new Set<string>()
    for (const link of latest?.foreign_run_links ?? []) {
      const fid = readStr(link, "foreign_run_id")
      if (fid) foreignIds.add(fid)
    }
    const dedupedRuns = (latest?.runs ?? []).filter((r) => {
      const rid = readStr(r, "run_id")
      return Boolean(rid) && !foreignIds.has(rid)
    })

    return projects.map((p): DialogProjectRow => {
      const projectId = readStr(p, "project_id")
      const rawCanonicalRoot = readStr(p, "canonical_root")
      const branch = readStr(p, "default_branch") || "HEAD"
      const sha = (readStr(p, "head_sha") || readStr(p, "last_head_sha")).slice(0, 7)
      const branchHead = sha ? `${sanitizeHumanText(branch)}@${sha}` : sanitizeHumanText(branch)
      const matchingRuns = dedupedRuns.filter((r) => readStr(r, "project_id") === projectId)
      const hasExplicitRunsCount = typeof p.active_runs_count === "number" && Number.isFinite(p.active_runs_count)
      const activeRunsCount = hasExplicitRunsCount
        ? readNum(p, "active_runs_count")
        : matchingRuns.filter((r) => {
            const st = readStr(r, "status")
            return st === "running" || st === "waiting_human" || st === "compacting"
          }).length
      const isActiveHubProj = Boolean(projectId) && projectId === activeProjId

      return {
        projectId,
        name: sanitizeHumanText(readStr(p, "name"), projectId || "repository"),
        rawCanonicalRoot,
        canonicalRoot: sanitizeHumanText(rawCanonicalRoot),
        branchHead,
        activeRunsCount,
        receiptBadge: resolveProjectReceiptBadge(
          p,
          isActiveHubProj ? latest?.latest_receipt : undefined,
          isActiveHubProj ? latest?.receipt_badge : undefined,
          isActiveHubProj ? latest?.closeout_gate : undefined,
        ),
        freshnessPill: resolveProjectFreshness(p, matchingRuns, activeRunsCount),
        initStage: readStr(p, "init_stage") === "B_enriched" ? "Stage B enriched" : "Stage A deterministic",
      }
    })
  })

  const worktrees = createMemo(() => hubState.latest?.worktrees ?? [])

  const runStartDaemon = async () => {
    if (!props.ipc) return
    setBusyAction(true)
    setActionError(null)
    try {
      const res = await props.ipc.startDaemon()
      if (!res.ok) {
        setActionError(sanitizeActionCopy(res.error ?? "Failed to start daemon.", "Failed to start daemon."))
        return
      }
      setLocalRefresh((n) => n + 1)
      props.onTriggerRefresh()
    } catch (err) {
      setActionError(sanitizeActionCopy(err instanceof Error ? err.message : String(err), "Failed to start daemon."))
    } finally {
      setBusyAction(false)
    }
  }

  const runInitForRepo = async (repoPath: string, projectId?: string) => {
    if (!props.ipc) return
    setBusyAction(true)
    setActionError(null)
    setNotice(null)
    try {
      const res = await props.ipc.runStageAInit({ repoPath, ...(projectId ? { projectId } : {}) })
      if (!res.ok) {
        setActionError(sanitizeActionCopy(res.error ?? "Deterministic init failed.", "Deterministic init failed."))
        return
      }
      setNotice(`Initialized ${sanitizeHumanText(res.name ?? repoPath)}.`)
      setLocalRefresh((n) => n + 1)
      props.onTriggerRefresh()
    } catch (err) {
      setActionError(sanitizeActionCopy(err instanceof Error ? err.message : String(err), "Deterministic init failed."))
    } finally {
      setBusyAction(false)
    }
  }

  const pickAndInitFolder = async () => {
    if (!props.ctx.desktop) return
    const [picked] = await props.ctx.desktop.pick({ directory: true, title: "Select Git Repository" })
    if (picked) {
      await runInitForRepo(picked)
    }
  }

  const openDraftForRepo = (row: DialogProjectRow) => {
    const serverId = pickDefaultServerId(props.ctx)
    if (!serverId) {
      setActionError("No OpenCode server available to open draft.")
      return
    }
    props.ctx.layout.draft({
      server: serverId,
      directory: row.rawCanonicalRoot,
      prompt: `Orient on ${row.name} (${row.branchHead}) — ${row.receiptBadge}.`,
    })
    props.dialog.close()
  }

  return (
    <props.ctx.ui.Dialog
      title="Hivemind Multi-Project Control Center"
      description="Cross-repository trajectories, verification receipts, and worktree handoffs."
      size="x-large"
      footer={
        <div class="hm-quick-actions">
          <Show when={props.desktopAvailable && !daemonStopped()}>
            <span data-testid="dialog-pick-folder">
              <props.ctx.ui.Button
                variant="neutral"
                size="small"
                disabled={busyAction()}
                onClick={() => void pickAndInitFolder()}
              >
                Add Repository Folder
              </props.ctx.ui.Button>
            </span>
          </Show>
          <span data-testid="dialog-close-btn">
            <props.ctx.ui.Button variant="contrast" size="small" onClick={() => props.dialog.close()}>
              Close
            </props.ctx.ui.Button>
          </span>
        </div>
      }
    >
      <div class="hm-hub-dialog" data-testid="hub-dialog-body">
        <Show
          when={props.desktopAvailable}
          fallback={
            <div class="hm-card" data-testid="dialog-web-fallback">
              <div class="hm-card-title">Web Mode Fallback</div>
              <div class="hm-muted">
                Desktop daemon bridge unavailable in Web mode — run hivemind CLI or open OpenCode Desktop.
              </div>
            </div>
          }
        >
          <Show when={errorText()}>
            {(msg) => (
              <div class="hm-error-banner" data-testid="dialog-error-banner">
                <div>{msg()}</div>
                <span data-testid="dialog-retry-btn">
                  <props.ctx.ui.Button
                    variant="contrast"
                    size="small"
                    icon="refresh"
                    onClick={() => setLocalRefresh((n) => n + 1)}
                  >
                    Retry
                  </props.ctx.ui.Button>
                </span>
              </div>
            )}
          </Show>

          <Show when={daemonStopped()}>
            <div class="hm-alert-strip" data-testid="dialog-daemon-off">
              <span>Hivemind daemon is currently stopped.</span>
              <span data-testid="dialog-start-daemon-btn">
                <props.ctx.ui.Button
                  variant="contrast"
                  size="small"
                  busy={busyAction()}
                  onClick={() => void runStartDaemon()}
                >
                  Start Daemon
                </props.ctx.ui.Button>
              </span>
            </div>
          </Show>

          <Show when={notice()}>
            {(msg) => <div class="hm-muted">{sanitizeHumanText(msg())}</div>}
          </Show>
          <Show when={actionError()}>
            {(msg) => <div class="hm-error-banner">{msg()}</div>}
          </Show>

          <Show when={hubState.loading && !hubState.latest}>
            <div class="hm-card">
              <props.ctx.ui.Loader size="small" />
              <span class="hm-muted">Loading registered repositories...</span>
            </div>
          </Show>

          <div class="hm-section-title">Registered Repositories ({projectRows().length})</div>
          <Show
            when={projectRows().length > 0}
            fallback={
              <div class="hm-card">
                <div class="hm-muted">
                  No repositories registered yet. Use Add Repository Folder or run `hivemind init`.
                </div>
              </div>
            }
          >
            <For each={projectRows()}>
              {(row) => (
                <div
                  class="hm-project-row"
                  data-selected={props.selectedProjectId() === row.projectId ? "true" : "false"}
                  data-testid={`dialog-project-${row.projectId}`}
                >
                  <div>
                    <div class="hm-card-title">
                      {row.name} · <span class="hm-mono">{row.branchHead}</span>
                    </div>
                    <div class="hm-muted hm-mono">{row.canonicalRoot}</div>
                    <div class="hm-badges">
                      <span class="hm-badge">{row.freshnessPill}</span>
                      <span class="hm-badge">{row.receiptBadge}</span>
                      <span class="hm-badge">{row.activeRunsCount} running</span>
                      <span class="hm-badge">{row.initStage}</span>
                    </div>
                  </div>
                  <div class="hm-quick-actions">
                    <span data-testid={`dialog-open-draft-${row.projectId}`}>
                      <props.ctx.ui.Button
                        variant="contrast"
                        size="small"
                        onClick={() => openDraftForRepo(row)}
                      >
                        Open Draft
                      </props.ctx.ui.Button>
                    </span>
                    <span data-testid={`dialog-init-${row.projectId}`} data-action-kind="audit">
                      <props.ctx.ui.Button
                        variant="neutral"
                        size="small"
                        disabled={busyAction() || daemonStopped()}
                        onClick={() => void runInitForRepo(row.rawCanonicalRoot, row.projectId)}
                      >
                        Run Deterministic Init
                      </props.ctx.ui.Button>
                    </span>
                    <span data-testid={`dialog-select-${row.projectId}`}>
                      <props.ctx.ui.Button
                        variant="neutral"
                        size="small"
                        onClick={() => {
                          props.onSelectProject(row.projectId)
                          props.dialog.close()
                        }}
                      >
                        Focus
                      </props.ctx.ui.Button>
                    </span>
                  </div>
                </div>
              )}
            </For>
          </Show>

          <Show when={worktrees().length > 0}>
            <div class="hm-section-title">Linked Worktrees ({worktrees().length})</div>
            <For each={worktrees()}>
              {(wt) => (
                <div class="hm-card">
                  <div class="hm-card-head">
                    <span class="hm-mono">
                      {sanitizeHumanText(readStr(wt, "branch"), "HEAD")}@{readStr(wt, "head_sha").slice(0, 7)}
                    </span>
                    <span class="hm-muted">
                      {readNum(wt, "material_dirty_count")} material edits
                    </span>
                  </div>
                  <div class="hm-muted hm-mono">{sanitizeHumanText(readStr(wt, "path"))}</div>
                </div>
              )}
            </For>
          </Show>
        </Show>
      </div>
    </props.ctx.ui.Dialog>
  )
}
