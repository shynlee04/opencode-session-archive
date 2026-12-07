/** @jsxImportSource solid-js */
import { createLatest, type Context, type DialogHandle, type IpcClient } from "@opencode/plugin/gui"
import { For, Show, batch, createMemo, createSignal, onCleanup } from "solid-js"
import {
  classifyHumanStatusTone,
  formatFreshnessPillHuman,
  formatReceiptHealthBadgeHuman,
  sanitizeHumanText,
  type MultiFactorStalenessVerdict,
} from "../../../core/index.ts"
import type { ActiveStaleness, DaemonIpc } from "./ipc-contract.ts"
import { sanitizeScrubbedError } from "./response-mappers.ts"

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
  readonly receiptBadge: string
  readonly activeStaleness: string
  readonly initStage: string
}

const MAX_OPEN_DESKTOP_DIRS = 16

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)
const readStr = (obj: Record<string, unknown>, key: string): string => (typeof obj[key] === "string" ? obj[key] : "")
const readNum = (obj: Record<string, unknown>, key: string): number =>
  typeof obj[key] === "number" && Number.isFinite(obj[key]) ? obj[key] : 0

export function collectOpenDesktopDirectories(ctx: Context, maxDirs = MAX_OPEN_DESKTOP_DIRS): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const addDir = (raw: unknown): void => {
    if (out.length >= maxDirs || typeof raw !== "string") return
    const trimmed = raw.trim().replace(/[\\/]+$/, "")
    if (!trimmed || trimmed === "/" || seen.has(trimmed)) return
    seen.add(trimmed)
    out.push(trimmed)
  }

  const current = ctx.sessions?.current?.()
  if (current) {
    addDir(current.directory)
    addDir(current.location?.directory)
    addDir(current.project?.worktree)
    if (Array.isArray(current.project?.sandboxes)) {
      for (const sb of current.project.sandboxes) addDir(sb)
    }
    addDir(current.listedProject?.worktree)
  }

  for (const serverId of ctx.servers?.list?.() ?? []) {
    if (out.length >= maxDirs) break
    const server = ctx.servers.get(serverId)
    const projectApi = server?.data?.project
    if (!projectApi || typeof projectApi.list !== "function") continue
    let listed: unknown
    try {
      listed = projectApi.list()
    } catch {
      // intentional: server project store may be unavailable during early startup
      continue
    }
    if (!Array.isArray(listed)) continue
    for (const entry of listed) {
      if (out.length >= maxDirs) break
      if (!isRecord(entry)) continue
      if ("canonical" in entry && typeof entry.canonical === "string") addDir(entry.canonical)
      if ("worktree" in entry && typeof entry.worktree === "string") addDir(entry.worktree)
      if ("sandboxes" in entry && Array.isArray(entry.sandboxes)) {
        for (const sb of entry.sandboxes) addDir(sb)
      }
    }
  }

  for (const sess of ctx.sessions?.list?.() ?? []) {
    if (out.length >= maxDirs) break
    addDir(sess.location?.directory)
    if (isRecord(sess) && "directory" in sess && typeof sess.directory === "string") addDir(sess.directory)
  }

  return out
}

function formatInitActionError(raw: string | null | undefined): string {
  const text = raw?.trim() ?? ""
  if (/not_a_git_repo|not a git repositor|not inside a git repositor|NotAGitRepoError/i.test(text)) {
    return "Selected folder is not inside a Git repository. Choose a Git repository folder or subfolder."
  }
  return sanitizeScrubbedError(text || "Atlas init failed.", "Atlas init failed.")
}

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

function resolveProjectReceiptBadge(
  proj: Record<string, unknown>,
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
  const raw = readStr(proj, "receipt_badge").trim()
  if (!raw || raw === "NO_RECEIPT") return "No receipt"
  if (raw === "STALE" || raw === "Outdated") return "Stale (new edits/commits)"
  if (raw === "PASS") {
    return formatReceiptHealthBadgeHuman("PASS", readStr(proj, "head_sha") || readStr(proj, "last_head_sha"))
  }
  return sanitizeHumanText(raw, "No receipt")
}

function resolveActiveProjectStaleness(
  proj: Record<string, unknown>,
  activeCount: number,
  hubActiveStaleness?: ActiveStaleness,
): string {
  if (activeCount <= 0) return "Up to date"
  if (hubActiveStaleness && hubActiveStaleness.freshness_pill.trim()) {
    return sanitizeHumanText(hubActiveStaleness.freshness_pill)
  }
  const explicit = readStr(proj, "active_staleness").trim()
  if (explicit) return sanitizeHumanText(explicit)
  const rawVerdict =
    parseVerdict(readStr(proj, "worst_staleness_verdict")) ??
    parseVerdict(readStr(proj, "staleness_verdict"))
  if (rawVerdict) return formatFreshnessPillHuman(rawVerdict)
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
  let disposed = false
  onCleanup(() => {
    disposed = true
  })

  const [localRefresh, setLocalRefresh] = createSignal(0)
  const [busyKey, setBusyKey] = createSignal<string | null>(null)
  const [notice, setNotice] = createSignal<string | null>(null)
  const [actionError, setActionError] = createSignal<string | null>(null)

  const openDirectories = createMemo(
    () => collectOpenDesktopDirectories(props.ctx),
    undefined,
    { equals: (a, b) => a.length === b.length && a.every((v, i) => v === b[i]) },
  )

  const hubState = createLatest(
    () =>
      props.desktopAvailable && props.ipc
        ? `${props.selectedProjectId() ?? ""}\u0000${props.ctx.sessions?.current?.()?.directory ?? ""}\u0000${openDirectories().join("\u0001")}\u0000${props.refreshTick()}\u0000${localRefresh()}`
        : undefined,
    async (_key, signal) => {
      if (!props.ipc) throw new Error("Desktop IPC unavailable")
      const selectedId = props.selectedProjectId()
      const currentDir = props.ctx.sessions?.current?.()?.directory?.trim() || undefined
      const openDirs = openDirectories()
      return await props.ipc.getHub(
        {
          ...(selectedId ? { projectId: selectedId } : {}),
          ...(currentDir ? { directory: currentDir } : {}),
          ...(openDirs.length > 0 ? { openDirectories: openDirs } : {}),
        },
        { signal },
      )
    },
  )

  const bridgeState = createMemo(() => props.ipc?.state())
  const daemonStopped = createMemo(() => {
    const bStatus = bridgeState()?.status
    if (bStatus === "stopped") return true
    if (bStatus === "running" && hubState.loading) return false
    return hubState.latest?.daemonStatus === "stopped"
  })
  const daemonErrored = createMemo(() => bridgeState()?.status === "error" || hubState.latest?.daemonStatus === "error")

  const errorText = createMemo(() => {
    if (hubState.error) {
      const msg = hubState.error instanceof Error ? hubState.error.message : String(hubState.error)
      return sanitizeScrubbedError(msg, "Failed to load multi-project hub.")
    }
    const latest = hubState.latest
    if (latest && !latest.ok && latest.daemonStatus !== "stopped") {
      return sanitizeScrubbedError(latest.error ?? "Failed to load multi-project hub.", "Failed to load multi-project hub.")
    }
    if (bridgeState()?.status === "error" && (!latest || !latest.ok)) {
      return sanitizeScrubbedError(bridgeState()?.lastError ?? "Hivemind daemon reported an error.", "Hivemind daemon reported an error.")
    }
    return null
  })

  const canShowRepositories = createMemo(() => {
    if (daemonStopped() || errorText()) return false
    const latest = hubState.latest
    if (!latest || !latest.ok || latest.daemonStatus !== "running") return false
    const bStatus = bridgeState()?.status
    if (bStatus && bStatus !== "running") return false
    return true
  })

  const projectRows = createMemo<readonly DialogProjectRow[]>(() => {
    const latest = hubState.latest
    const projects = latest?.projects ?? []
    const activeProjId = latest?.project && isRecord(latest.project) ? readStr(latest.project, "project_id") : ""

    return projects.map((p): DialogProjectRow => {
      const projectId = readStr(p, "project_id")
      const rawCanonicalRoot = readStr(p, "canonical_root")
      const branch = readStr(p, "default_branch") || "HEAD"
      const sha = (readStr(p, "head_sha") || readStr(p, "last_head_sha")).slice(0, 7)
      const branchHead = sha ? `${sanitizeHumanText(branch)}@${sha}` : sanitizeHumanText(branch)
      const isActiveHubProj = Boolean(projectId) && projectId === activeProjId
      const activeCount = isActiveHubProj && typeof latest?.active_count === "number"
        ? latest.active_count
        : readNum(p, "active_runs_count")

      return {
        projectId,
        name: sanitizeHumanText(readStr(p, "name"), projectId || "repository"),
        rawCanonicalRoot,
        canonicalRoot: sanitizeHumanText(rawCanonicalRoot),
        branchHead,
        activeCount,
        receiptBadge: resolveProjectReceiptBadge(p, isActiveHubProj ? latest?.receipt_health : undefined),
        activeStaleness: resolveActiveProjectStaleness(p, activeCount, isActiveHubProj ? latest?.active_staleness : undefined),
        initStage: readStr(p, "init_stage") === "B_enriched" ? "Stage B enriched" : "Stage A deterministic",
      }
    })
  })

  const worktrees = createMemo(() => hubState.latest?.worktrees ?? [])
  const anyBusy = createMemo(() => busyKey() !== null)

  const triggerDialogRefresh = () => {
    batch(() => {
      setLocalRefresh((n) => n + 1)
      props.onTriggerRefresh()
    })
  }

  const runStartDaemon = async () => {
    if (!props.ipc || anyBusy()) return
    setBusyKey("daemon")
    setActionError(null)
    try {
      const res = await props.ipc.startDaemon()
      if (disposed) return
      if (!res.ok) {
        const msg = sanitizeScrubbedError(res.error ?? "Failed to start daemon.", "Failed to start daemon.")
        setActionError(msg)
        props.ctx.toast.show({ title: "Daemon start failed", description: msg, variant: "error" })
        return
      }
      props.ctx.toast.show({ title: "Hivemind daemon started", description: `Listening on port ${res.port ?? "local"}.`, variant: "success" })
      triggerDialogRefresh()
    } catch (err) {
      if (disposed) return
      const msg = sanitizeScrubbedError(err instanceof Error ? err.message : String(err), "Failed to start daemon.")
      setActionError(msg)
      props.ctx.toast.show({ title: "Daemon start failed", description: msg, variant: "error" })
    } finally {
      if (!disposed) setBusyKey(null)
    }
  }

  const runInitForRepo = async (repoPath: string, projectId?: string) => {
    if (!props.ipc || anyBusy()) return
    const key = `init:${projectId ?? repoPath}`
    setBusyKey(key)
    setActionError(null)
    setNotice(null)
    try {
      const res = await props.ipc.runStageAInit({ repoPath, ...(projectId ? { projectId } : {}) })
      if (disposed) return
      if (!res.ok) {
        const msg = formatInitActionError(res.error)
        setActionError(msg)
        props.ctx.toast.show({ title: "Atlas refresh failed", description: msg, variant: "error" })
        return
      }
      const desc = `Indexed ${res.modules ?? 0} modules, ${res.commits_indexed ?? 0} commits.`
      setNotice(`Initialized ${sanitizeHumanText(res.name ?? repoPath)}. ${desc}`)
      props.ctx.toast.show({ title: `Atlas ready: ${sanitizeHumanText(res.name ?? repoPath)}`, description: desc, variant: "success" })
      triggerDialogRefresh()
    } catch (err) {
      if (disposed) return
      const msg = formatInitActionError(err instanceof Error ? err.message : String(err))
      setActionError(msg)
      props.ctx.toast.show({ title: "Atlas refresh failed", description: msg, variant: "error" })
    } finally {
      if (!disposed) setBusyKey(null)
    }
  }

  const pickAndInitFolder = async () => {
    if (!props.ctx.desktop || anyBusy()) return
    setBusyKey("pick")
    setActionError(null)
    let picked = ""
    try {
      const pickedList = await props.ctx.desktop.pick({ directory: true, title: "Select Git Repository" })
      const first = Array.isArray(pickedList) ? pickedList[0] : undefined
      picked = typeof first === "string" ? first.trim() : ""
    } catch (err) {
      if (!disposed) {
        const msg = sanitizeScrubbedError(err instanceof Error ? err.message : String(err), "Failed to open folder picker.")
        setActionError(msg)
        props.ctx.toast.show({ title: "Folder picker failed", description: msg, variant: "error" })
      }
      return
    } finally {
      if (!disposed) setBusyKey(null)
    }
    if (disposed || !picked) return
    await runInitForRepo(picked)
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
      description="Cross-repository trajectory status, verification receipts, and worktrees."
      size="x-large"
      footer={
        <div class="hm-quick-actions">
          <Show when={props.desktopAvailable}>
            <span data-testid="dialog-pick-folder">
              <props.ctx.ui.Button variant="neutral" size="small" disabled={anyBusy()} onClick={() => void pickAndInitFolder()}>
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
                <div class="hm-quick-actions">
                  <span data-testid="dialog-retry-btn">
                    <props.ctx.ui.Button variant="contrast" size="small" icon="refresh" onClick={() => setLocalRefresh((n) => n + 1)}>
                      Retry
                    </props.ctx.ui.Button>
                  </span>
                  <Show when={daemonStopped() || daemonErrored() || /daemon|connect|stopped|stale|unavailable/i.test(msg())}>
                    <span data-testid="dialog-start-daemon-btn">
                      <props.ctx.ui.Button variant="neutral" size="small" busy={busyKey() === "daemon"} disabled={anyBusy()} onClick={() => void runStartDaemon()}>
                        Start Daemon
                      </props.ctx.ui.Button>
                    </span>
                  </Show>
                </div>
              </div>
            )}
          </Show>

          <Show when={!errorText() && daemonStopped()}>
            <div class="hm-card" data-testid="dialog-daemon-off">
              <div class="hm-card-title">Hivemind daemon is currently stopped</div>
              <div class="hm-muted">
                Registered repositories are unavailable while the daemon is stopped. Start the daemon or click Add Repository Folder to launch and index automatically.
              </div>
              <div class="hm-quick-actions">
                <span data-testid="dialog-start-daemon-btn">
                  <props.ctx.ui.Button variant="contrast" size="small" busy={busyKey() === "daemon"} disabled={anyBusy()} onClick={() => void runStartDaemon()}>
                    Start Daemon
                  </props.ctx.ui.Button>
                </span>
                <span data-testid="dialog-stopped-pick-folder">
                  <props.ctx.ui.Button variant="neutral" size="small" disabled={anyBusy()} onClick={() => void pickAndInitFolder()}>
                    Add Repository Folder
                  </props.ctx.ui.Button>
                </span>
              </div>
            </div>
          </Show>

          <Show when={notice()}>{(msg) => <div class="hm-muted" data-testid="dialog-notice">{sanitizeHumanText(msg())}</div>}</Show>
          <Show when={actionError() && actionError() !== errorText() ? actionError() : null}>
            {(msg) => <div class="hm-error-banner" data-testid="dialog-action-error">{msg()}</div>}
          </Show>

          <Show when={!daemonStopped() && !errorText() && hubState.loading && !canShowRepositories()}>
            <div class="hm-card">
              <props.ctx.ui.Loader size="small" />
              <span class="hm-muted">Loading registered repositories...</span>
            </div>
          </Show>

          <Show when={canShowRepositories()}>
            <div class="hm-section-title">Registered Repositories ({projectRows().length})</div>
            <Show
              when={projectRows().length > 0}
              fallback={
                <div class="hm-card">
                  <div class="hm-muted">No repositories registered yet. Use Add Repository Folder or run `hivemind init`.</div>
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
                        <span class="hm-badge" data-tone={classifyHumanStatusTone(row.activeStaleness)}>{row.activeStaleness}</span>
                        <span class="hm-badge" data-tone={classifyHumanStatusTone(row.receiptBadge)}>{row.receiptBadge}</span>
                        <span class="hm-badge">{row.activeCount} active</span>
                        <span class="hm-badge">{row.initStage}</span>
                      </div>
                    </div>
                    <div class="hm-quick-actions">
                      <span data-testid={`dialog-open-draft-${row.projectId}`}>
                        <props.ctx.ui.Button variant="contrast" size="small" disabled={anyBusy()} onClick={() => openDraftForRepo(row)}>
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
                          Refresh Atlas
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
                      <span class="hm-muted">{readNum(wt, "material_dirty_count")} material edits</span>
                    </div>
                    <div class="hm-muted hm-mono">{sanitizeHumanText(readStr(wt, "path"))}</div>
                  </div>
                )}
              </For>
            </Show>
          </Show>
        </Show>
      </div>
    </props.ctx.ui.Dialog>
  )
}
