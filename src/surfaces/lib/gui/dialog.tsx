/** @jsxImportSource solid-js */
import { createLatest, type Context, type DialogHandle, type IpcClient } from "@opencode/plugin/gui"
import { For, Show, createMemo, createSignal } from "solid-js"
import {
  formatFreshnessPillHuman,
  formatReceiptHealthBadgeHuman,
  sanitizeActionCopy,
  sanitizeHumanText,
  type MultiFactorStalenessVerdict,
} from "../../../core/index.ts"
import type { DaemonIpc, HubResponse } from "./ipc-contract.ts"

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
  readonly activeCount: number
  readonly activeWorkstreamsCount: number
  readonly receiptBadge: string
  readonly activeStaleness: string
  readonly initStage: string
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)
const readStr = (obj: Record<string, unknown>, key: string): string => (typeof obj[key] === "string" ? obj[key] : "")
const readNum = (obj: Record<string, unknown>, key: string): number =>
  typeof obj[key] === "number" && Number.isFinite(obj[key]) ? obj[key] : 0

function parseVerdict(raw: string): MultiFactorStalenessVerdict | null {
  if (
    raw === "VALID" ||
    raw === "BEHIND_CLEAN" ||
    raw === "PARTIAL_DRIFT" ||
    raw === "PRECEDENT_INVALIDATED" ||
    raw === "SUPERSEDED"
  ) {
    return raw
  }
  return null
}

function isActiveRunStatus(status: string): boolean {
  return status === "running" || status === "waiting_human" || status === "compacting"
}

function resolveProjectReceiptBadge(
  proj: Record<string, unknown>,
  hubFallbackReceipt?: Record<string, unknown> | null,
  hubFallbackBadge?: string,
  hubCloseoutGate?: Record<string, unknown> | null,
  hubReceiptHealth?: Record<string, unknown> | null,
): string {
  if (hubReceiptHealth && isRecord(hubReceiptHealth)) {
    return formatReceiptHealthBadgeHuman({
      status: readStr(hubReceiptHealth, "status"),
      outcome: readStr(hubReceiptHealth, "outcome"),
      freshness: readStr(hubReceiptHealth, "freshness"),
      dominantScope: readStr(hubReceiptHealth, "dominantScope"),
      gitHeadSha: readStr(hubReceiptHealth, "gitHeadSha") || null,
    })
  }
  const latest = isRecord(proj.latest_receipt) ? proj.latest_receipt : hubFallbackReceipt
  if (latest && isRecord(latest)) {
    const rawOutcome = readStr(latest, "outcome").toLowerCase()
    const rawFreshness = readStr(latest, "freshness_state").toLowerCase()
    const scope = readStr(latest, "receipt_scope")
    const gateFailed = hubCloseoutGate && isRecord(hubCloseoutGate) && hubCloseoutGate.verified === false
    const isStale = readNum(latest, "is_stale") !== 0 || gateFailed
    return formatReceiptHealthBadgeHuman({
      outcome: rawOutcome || undefined,
      freshness: rawFreshness || undefined,
      dominantScope: scope || undefined,
      gitHeadSha: readStr(latest, "git_head_sha") || readStr(proj, "head_sha") || readStr(proj, "last_head_sha") || null,
      exit_code: readNum(latest, "exit_code"),
      is_stale: isStale && rawOutcome === "pass" ? 1 : 0,
    })
  }
  const raw = (readStr(proj, "receipt_badge") || hubFallbackBadge || "").trim()
  if (!raw || raw === "NO_RECEIPT") return "No receipt"
  if (raw === "STALE" || raw === "Outdated") return "Stale (new edits/commits)"
  if (raw === "PASS") {
    return formatReceiptHealthBadgeHuman("PASS", readStr(proj, "head_sha") || readStr(proj, "last_head_sha"))
  }
  return sanitizeHumanText(raw, "No receipt")
}

function resolveActiveProjectStaleness(
  proj: Record<string, unknown>,
  activeRuns: readonly Record<string, unknown>[],
  activeCount: number,
  hubActiveStaleness?: string,
): string {
  const explicit = readStr(proj, "active_staleness").trim()
  if (explicit) return sanitizeHumanText(explicit)
  if (hubActiveStaleness && hubActiveStaleness.trim()) return sanitizeHumanText(hubActiveStaleness.trim())
  if (activeCount <= 0) {
    return "Up to date"
  }
  const rawVerdict =
    parseVerdict(readStr(proj, "worst_staleness_verdict")) ??
    parseVerdict(readStr(proj, "staleness_verdict"))
  if (rawVerdict) return formatFreshnessPillHuman(rawVerdict)
  for (const r of activeRuns) {
    const staleness = isRecord(r.staleness) ? r.staleness : null
    const runVerdict = parseVerdict((staleness ? readStr(staleness, "verdict") : "") || readStr(r, "staleness_verdict"))
    if (runVerdict && runVerdict !== "VALID") return formatFreshnessPillHuman(runVerdict)
  }
  return "Up to date"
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
  const [busyKey, setBusyKey] = createSignal<string | null>(null)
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
    const activeWorkstreamsCount = (latest?.workstreams ?? []).filter((w) => {
      const st = readStr(w, "status")
      return st !== "done" && st !== "superseded"
    }).length

    return projects.map((p): DialogProjectRow => {
      const projectId = readStr(p, "project_id")
      const rawCanonicalRoot = readStr(p, "canonical_root")
      const branch = readStr(p, "default_branch") || "HEAD"
      const sha = (readStr(p, "head_sha") || readStr(p, "last_head_sha")).slice(0, 7)
      const branchHead = sha ? `${sanitizeHumanText(branch)}@${sha}` : sanitizeHumanText(branch)
      const matchingRuns = dedupedRuns.filter((r) => readStr(r, "project_id") === projectId)
      const activeRuns = matchingRuns.filter((r) => isActiveRunStatus(readStr(r, "status")))
      const hasExplicitRunsCount = typeof p.active_runs_count === "number" && Number.isFinite(p.active_runs_count)
      const activeCount = hasExplicitRunsCount ? readNum(p, "active_runs_count") : activeRuns.length
      const isActiveHubProj = Boolean(projectId) && projectId === activeProjId

      return {
        projectId,
        name: sanitizeHumanText(readStr(p, "name"), projectId || "repository"),
        rawCanonicalRoot,
        canonicalRoot: sanitizeHumanText(rawCanonicalRoot),
        branchHead,
        activeCount: isActiveHubProj && typeof latest?.active_count === "number" ? latest.active_count : activeCount,
        activeWorkstreamsCount: isActiveHubProj ? activeWorkstreamsCount : readNum(p, "active_workstreams_count"),
        receiptBadge: resolveProjectReceiptBadge(
          p,
          isActiveHubProj ? latest?.latest_receipt : undefined,
          isActiveHubProj ? latest?.receipt_badge : undefined,
          isActiveHubProj ? latest?.closeout_gate : undefined,
          isActiveHubProj ? latest?.receipt_health : undefined,
        ),
        activeStaleness: resolveActiveProjectStaleness(
          p,
          activeRuns,
          activeCount,
          isActiveHubProj ? latest?.active_staleness : undefined,
        ),
        initStage: readStr(p, "init_stage") === "B_enriched" ? "Stage B enriched" : "Stage A deterministic",
      }
    })
  })

  const worktrees = createMemo(() => hubState.latest?.worktrees ?? [])
  const anyBusy = createMemo(() => busyKey() !== null)

  const runStartDaemon = async () => {
    if (!props.ipc) return
    setBusyKey("daemon")
    setActionError(null)
    try {
      const res = await props.ipc.startDaemon()
      if (!res.ok) {
        const msg = sanitizeActionCopy(res.error ?? "Failed to start daemon.", "Failed to start daemon.")
        setActionError(msg)
        props.ctx.toast.show({ title: "Daemon start failed", description: msg, variant: "error" })
        return
      }
      props.ctx.toast.show({ title: "Hivemind daemon started", description: `Listening on port ${res.port ?? "local"}.`, variant: "success" })
      setLocalRefresh((n) => n + 1)
      props.onTriggerRefresh()
    } catch (err) {
      const msg = sanitizeActionCopy(err instanceof Error ? err.message : String(err), "Failed to start daemon.")
      setActionError(msg)
      props.ctx.toast.show({ title: "Daemon start failed", description: msg, variant: "error" })
    } finally {
      setBusyKey(null)
    }
  }

  const runInitForRepo = async (repoPath: string, projectId?: string) => {
    if (!props.ipc) return
    const key = `init:${projectId ?? repoPath}`
    setBusyKey(key)
    setActionError(null)
    setNotice(null)
    try {
      const res = await props.ipc.runStageAInit({ repoPath, ...(projectId ? { projectId } : {}) })
      if (!res.ok) {
        const msg = sanitizeActionCopy(res.error ?? "Atlas init failed.", "Atlas init failed.")
        setActionError(msg)
        props.ctx.toast.show({ title: "Atlas refresh failed", description: msg, variant: "error" })
        return
      }
      const desc = `Indexed ${res.modules ?? 0} modules, ${res.commits_indexed ?? 0} commits.`
      setNotice(`Initialized ${sanitizeHumanText(res.name ?? repoPath)}. ${desc}`)
      props.ctx.toast.show({ title: `Atlas ready: ${sanitizeHumanText(res.name ?? repoPath)}`, description: desc, variant: "success" })
      setLocalRefresh((n) => n + 1)
      props.onTriggerRefresh()
    } catch (err) {
      const msg = sanitizeActionCopy(err instanceof Error ? err.message : String(err), "Atlas init failed.")
      setActionError(msg)
      props.ctx.toast.show({ title: "Atlas refresh failed", description: msg, variant: "error" })
    } finally {
      setBusyKey(null)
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
      const msg = "No OpenCode server available to open draft."
      setActionError(msg)
      props.ctx.toast.show({ title: "Draft unavailable", description: msg, variant: "error" })
      return
    }
    props.ctx.layout.draft({
      server: serverId,
      directory: row.rawCanonicalRoot,
      prompt: `Orient on ${row.name} (${row.branchHead}) — ${row.receiptBadge}.`,
    })
    props.ctx.toast.show({ title: "Opened draft session", description: row.name, variant: "success" })
    props.dialog.close()
  }

  return (
    <props.ctx.ui.Dialog
      title="Hivemind Multi-Project Control Center"
      description="Cross-repository workstreams, verification receipts, and worktree handoffs."
      size="x-large"
      footer={
        <div class="hm-quick-actions">
          <Show when={props.desktopAvailable && !daemonStopped()}>
            <span data-testid="dialog-pick-folder">
              <props.ctx.ui.Button
                variant="neutral"
                size="small"
                disabled={anyBusy()}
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
                  busy={busyKey() === "daemon"}
                  disabled={anyBusy()}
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
                      <span class="hm-badge">{row.activeStaleness}</span>
                      <span class="hm-badge">{row.receiptBadge}</span>
                      <span class="hm-badge">{row.activeCount} active</span>
                      <Show when={row.activeWorkstreamsCount > 0}>
                        <span class="hm-badge">{row.activeWorkstreamsCount} workstreams</span>
                      </Show>
                      <span class="hm-badge">{row.initStage}</span>
                    </div>
                  </div>
                  <div class="hm-quick-actions">
                    <span data-testid={`dialog-open-draft-${row.projectId}`}>
                      <props.ctx.ui.Button
                        variant="contrast"
                        size="small"
                        disabled={anyBusy()}
                        onClick={() => openDraftForRepo(row)}
                      >
                        Open Draft
                      </props.ctx.ui.Button>
                    </span>
                    <span data-testid={`dialog-init-${row.projectId}`} data-action-kind="audit">
                      <props.ctx.ui.Button
                        variant="neutral"
                        size="small"
                        busy={busyKey() === `init:${row.projectId}`}
                        disabled={anyBusy() || daemonStopped()}
                        onClick={() => void runInitForRepo(row.rawCanonicalRoot, row.projectId)}
                      >
                        Init / Refresh Atlas
                      </props.ctx.ui.Button>
                    </span>
                    <span data-testid={`dialog-select-${row.projectId}`}>
                      <props.ctx.ui.Button
                        variant="neutral"
                        size="small"
                        onClick={() => {
                          props.onSelectProject(row.projectId)
                          props.ctx.toast.show({ title: "Focused repository", description: row.name, variant: "success" })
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
