/** @jsxImportSource solid-js */
import {
  Command, ComposerPill, MenuItem, Panel, Plugin, Slot, Style, TitlebarItem, createKeyed, createLatest,
  type Context, type IpcClient, type MenuItem as MenuItemDef, type PanelProps, type PanelTab, type TitlebarItem as TitlebarItemDef,
} from "@opencode/plugin/gui"
import { Show, batch, createMemo, createSignal, onCleanup } from "solid-js"
import { sanitizeHumanText } from "../core/index.ts"
import { CanvasTab } from "./lib/gui/canvas-tab.tsx"
import { createHivemindComposerPill } from "./lib/gui/composer-pill.tsx"
import { MultiProjectHubDialog } from "./lib/gui/dialog.tsx"
import { DaemonIpc, type DaemonBridgeState, type HubResponse, type SessionTrajectoryResponse } from "./lib/gui/ipc-contract.ts"
import { createDaemonMainBridge } from "./lib/gui/main-bridge.ts"
import { sanitizeScrubbedError } from "./lib/gui/response-mappers.ts"
import { SetupTab } from "./lib/gui/setup-tab.tsx"
import stylesCss from "./lib/gui/styles.css"
import { fetchHubDeduplicated, findProjectIdForDirectory, lookupCachedProjectId, normalizeDirPath } from "./lib/gui/trajectory-mappers.ts"
import { TrajectoryTab, type RecentSessionFilterQuery } from "./lib/gui/trajectory-tab.tsx"

type ControlCenterTab = "trajectory" | "map" | "setup"

const CONTROL_PANEL_ID = "control-center"
const TAB_ITEMS: ReadonlyArray<readonly [ControlCenterTab, string, string]> = [
  ["trajectory", "1:Trajectory", "tab-btn-trajectory"],
  ["map", "2:Map", "tab-btn-map"],
  ["setup", "3:Setup", "tab-btn-setup"],
]

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)
const readStr = (obj: Record<string, unknown>, key: string): string => (typeof obj[key] === "string" ? obj[key] : "")

function ControlCenterPanelBody(props: {
  readonly ctx: Context
  readonly panelProps: PanelProps
  readonly desktopAvailable: boolean
  readonly ipc: IpcClient<typeof DaemonIpc.spec> | undefined
  readonly selectedProjectId: () => string | null
  readonly setSelectedProjectId: (id: string | null) => void
  readonly refreshTick: () => number
  readonly bumpRefresh: () => void
  readonly onFocusPanel: (session: PanelProps["session"]) => void
  readonly onPanelSessionChange: (session: { readonly id: string; readonly directory: string }) => void
  readonly sharedHub: () => HubResponse | undefined
  readonly sharedHubLoading: () => boolean
  readonly sharedTrajectory: () => SessionTrajectoryResponse | undefined
  readonly sharedTrajectoryLoading: () => boolean
  readonly sharedTrajectoryError: () => unknown
}) {
  const [activeTab, setActiveTab] = createSignal<ControlCenterTab>("trajectory")
  const [userSelectedTab, setUserSelectedTab] = createSignal(false)
  const [busyAction, setBusyAction] = createSignal<string | null>(null)
  const [actionMessage, setActionMessage] = createSignal<string | null>(null)
  const [actionError, setActionError] = createSignal<string | null>(null)

  const tabBySession = new Map<string, ControlCenterTab>()
  const userLatchBySession = new Map<string, boolean>()

  const sessionScopeKey = () => `${props.panelProps.session.key}\u0000${normalizeDirPath(props.panelProps.session.directory)}`

  createKeyed(
    sessionScopeKey,
    (sessionKey) => {
      props.onPanelSessionChange({
        id: props.panelProps.session.id,
        directory: props.panelProps.session.directory,
      })
      const savedTab = tabBySession.get(sessionKey) ?? "trajectory"
      const savedLatch = userLatchBySession.get(sessionKey) ?? false
      setActiveTab(savedTab)
      setUserSelectedTab(savedLatch)
      setActionMessage(null)
      setActionError(null)
    },
  )

  const selectTab = (tab: ControlCenterTab) => {
    const key = sessionScopeKey()
    userLatchBySession.set(key, true)
    tabBySession.set(key, tab)
    setUserSelectedTab(true)
    setActiveTab(tab)
  }

  const bridgeState = createMemo<DaemonBridgeState | undefined>(() => props.ipc?.state())

  const activeProjectId = createMemo(() => {
    const explicit = props.selectedProjectId()
    if (explicit) return explicit
    const trajPid = props.sharedTrajectory()?.project_id?.trim()
    if (trajPid) return trajPid
    const hub = props.sharedHub()
    if (!hub) return null
    const matched = findProjectIdForDirectory(hub, props.panelProps.session.directory)
    if (matched) return matched
    if (hub.project && isRecord(hub.project)) {
      const id = readStr(hub.project, "project_id")
      if (id) return id
    }
    const first = hub.projects[0]
    return first ? readStr(first, "project_id") || null : null
  })

  const setupState = createLatest(
    () => (props.desktopAvailable && props.ipc && activeTab() === "setup" ? `${activeProjectId() ?? ""}\u0000${props.refreshTick()}` : undefined),
    async (_key, signal) => {
      if (!props.ipc) throw new Error("Desktop IPC unavailable")
      return await props.ipc.getSetupReadiness({ projectId: activeProjectId() }, { signal })
    },
  )

  const projectOptions = createMemo(() =>
    (props.sharedHub()?.projects ?? [])
      .map((p) => ({
        value: readStr(p, "project_id"),
        label: sanitizeHumanText(readStr(p, "name"), readStr(p, "project_id") || "repository"),
      }))
      .filter((o) => Boolean(o.value)),
  )

  const branchHeadLabel = createMemo(() => {
    const traj = props.sharedTrajectory()?.trajectory
    if (traj?.branch) {
      return traj.shortSha ? `${sanitizeHumanText(traj.branch)}@${traj.shortSha}` : sanitizeHumanText(traj.branch)
    }
    const proj = props.sharedHub()?.project
    if (!proj || !isRecord(proj)) return sanitizeHumanText(props.panelProps.session.directory, "repository")
    const branch = readStr(proj, "default_branch") || "HEAD"
    const sha = readStr(proj, "last_head_sha").slice(0, 7)
    return sha ? `${sanitizeHumanText(branch)}@${sha}` : sanitizeHumanText(branch)
  })

  const daemonTone = createMemo<"ok" | "warn" | "error">(() => {
    const st = bridgeState()?.status
    if (st === "running") return "ok"
    if (st === "reconnecting") return "warn"
    return "error"
  })

  const daemonLabel = createMemo(() => {
    if (!props.desktopAvailable) return "Web Mode"
    const st = bridgeState()?.status
    if (st === "running") return "Daemon Running"
    if (st === "reconnecting") return "Reconnecting"
    if (st === "error") return "Daemon Error"
    return "Daemon Off"
  })

  const runPanelAction = async (
    kind: string,
    toastTitle: string,
    fn: () => Promise<string | null>,
    fallbackErr: string,
  ): Promise<void> => {
    const originKey = sessionScopeKey()
    setBusyAction(kind)
    setActionError(null)
    setActionMessage(null)
    try {
      const okMsg = await fn()
      if (okMsg) {
        const cleanOk = sanitizeHumanText(okMsg)
        if (sessionScopeKey() === originKey) setActionMessage(cleanOk)
        props.ctx.toast.show({ title: toastTitle, description: cleanOk, variant: "success" })
      }
    } catch (err) {
      const clean = sanitizeScrubbedError(err instanceof Error ? err.message : String(err), fallbackErr)
      if (sessionScopeKey() === originKey) setActionError(clean)
      props.ctx.toast.show({ title: `${toastTitle} failed`, description: clean, variant: "error" })
    } finally {
      setBusyAction(null)
    }
  }

  const handleStartDaemon = () =>
    runPanelAction(
      "daemon",
      "Start Daemon",
      async () => {
        if (!props.ipc) return null
        const res = await props.ipc.startDaemon()
        if (!res.ok) throw new Error(res.error ?? "Failed to start daemon.")
        props.bumpRefresh()
        return `Daemon running on port ${res.port ?? "local"}.`
      },
      "Failed to start daemon.",
    )

  const handleRunChecks = () =>
    runPanelAction(
      "checks",
      "Run Checks",
      async () => {
        const pid = activeProjectId()
        if (!props.ipc || !pid) throw new Error("Initialize or select a repository before running checks.")
        const traj = props.sharedTrajectory()?.trajectory
        const paths = traj?.touchedFiles && traj.touchedFiles.length > 0 ? [...traj.touchedFiles] : undefined
        const res = await props.ipc.runImpactedTests({
          projectId: pid,
          ...(paths ? { paths } : {}),
          ...(traj?.runId ? { runId: traj.runId } : {}),
          ...(traj?.workstreamId ? { workUnitId: traj.workstreamId } : {}),
        })
        props.bumpRefresh()
        if (!res.ok) throw new Error(res.error ?? "Verification check failed.")
        return "Verification checks passed and receipt recorded."
      },
      "Verification check failed.",
    )

  const handleReassignWorkstream = (runId: string, targetWorkstreamId: string) =>
    runPanelAction(
      "reassign",
      "Confirm Workstream",
      async () => {
        const pid = activeProjectId()
        if (!props.ipc || !pid) throw new Error("No repository selected for workstream confirmation.")
        const res = await props.ipc.reassignWorkstream({ projectId: pid, runId, targetWorkstreamId })
        if (!res.ok) throw new Error(res.error ?? "Failed to confirm workstream.")
        props.bumpRefresh()
        return `Confirmed workstream: ${res.canonical_namespace ?? targetWorkstreamId}.`
      },
      "Failed to confirm workstream.",
    )

  const handleSearchRecentSessions = async (filters: RecentSessionFilterQuery) => {
    if (!props.ipc) return null
    return await props.ipc.getRecentHumanSessions({
      ...(activeProjectId() ? { projectId: activeProjectId()! } : {}),
      directory: props.panelProps.session.directory,
      ...filters,
    })
  }

  const handleOpenSession = (opencodeSessionId: string) => {
    const cleanId = opencodeSessionId.trim()
    if (!cleanId) return
    props.ctx.tabs.open({ server: props.panelProps.session.server.id, id: cleanId }, { focus: true })
  }

  return (
    <div data-component="hivemind-control-center" data-user-selected-tab={userSelectedTab() ? "true" : "false"}>
      <div class="hm-header">
        <div class="hm-header-row">
          <Show when={projectOptions().length > 0} fallback={<span class="hm-title">Hivemind Control Center</span>}>
            <props.ctx.ui.Select
              label="Project switcher"
              options={projectOptions()}
              value={activeProjectId() ?? undefined}
              onChange={(val) => {
                batch(() => {
                  props.setSelectedProjectId(val)
                  props.bumpRefresh()
                })
              }}
            />
          </Show>
          <div class="hm-badges">
            <span class="hm-badge hm-mono">{branchHeadLabel()}</span>
            <span class="hm-badge" data-tone={daemonTone()}>
              {daemonLabel()}
            </span>
            <props.ctx.ui.IconButton
              icon="refresh"
              label="Refresh control center"
              onClick={() => props.bumpRefresh()}
            />
          </div>
        </div>
      </div>

      <Show
        when={props.desktopAvailable}
        fallback={
          <div class="hm-body" data-testid="panel-web-fallback">
            <div class="hm-card">
              <div class="hm-card-title">Web Mode</div>
              <div class="hm-muted">
                Desktop daemon bridge unavailable in Web mode — run hivemind CLI or open OpenCode Desktop.
              </div>
            </div>
          </div>
        }
      >
        <div class="hm-tabs" role="tablist">
          {TAB_ITEMS.map(([tabId, label, testId]) => (
            <button
              type="button"
              class="hm-tab-btn"
              data-testid={testId}
              data-active={activeTab() === tabId ? "true" : "false"}
              onClick={() => selectTab(tabId)}
            >
              {label}
            </button>
          ))}
        </div>

        <Show when={activeTab() === "trajectory"}>
          <TrajectoryTab
            ctx={props.ctx} session={props.panelProps.session} screen={props.panelProps.screen}
            trajectoryRes={props.sharedTrajectory()} hub={props.sharedHub()} bridgeState={bridgeState()}
            loading={props.sharedTrajectoryLoading() || props.sharedHubLoading()} error={props.sharedTrajectoryError()}
            busyAction={busyAction()} actionMessage={actionMessage()} actionError={actionError()}
            onRetry={() => props.bumpRefresh()} onStartDaemon={handleStartDaemon} onRunChecks={handleRunChecks}
            onReassignWorkstream={handleReassignWorkstream} onSearchRecentSessions={handleSearchRecentSessions}
            onOpenSession={handleOpenSession}
          />
        </Show>

        <Show when={activeTab() === "map"}>
          <CanvasTab
            ctx={props.ctx} session={props.panelProps.session} screen={props.panelProps.screen}
            trajectoryRes={props.sharedTrajectory()} bridgeState={bridgeState()}
            loading={props.sharedTrajectoryLoading()} error={props.sharedTrajectoryError()} busyAction={busyAction()}
            onRetry={() => props.bumpRefresh()} onStartDaemon={handleStartDaemon}
            onSearchRecentSessions={handleSearchRecentSessions} onOpenSession={handleOpenSession}
          />
        </Show>

        <Show when={activeTab() === "setup"}>
          <SetupTab
            ctx={props.ctx} setup={setupState.latest} project={props.sharedHub()?.project ?? null}
            sessionDirectory={props.panelProps.session.directory} server={props.panelProps.session.server}
            bridgeState={bridgeState()} loading={setupState.loading} error={setupState.error}
            onRetry={() => props.bumpRefresh()} onStartDaemon={handleStartDaemon}
            onFocusPanel={() => props.onFocusPanel(props.panelProps.session)} onSetupMutated={() => props.bumpRefresh()}
            runStageAInit={async (repoPath, projectId) =>
              props.ipc ? await props.ipc.runStageAInit({ repoPath, ...(projectId ? { projectId } : {}) }) : { ok: false, error: "Desktop IPC unavailable" }}
            runInstallSkills={async (scope, projectDir, projectId) =>
              props.ipc ? await props.ipc.installSkills({ scope, projectDir, ...(projectId ? { projectId } : {}) }) : { ok: false, error: "Desktop IPC unavailable", scope, installed_count: 0, skills: [] }}
            runWireHarnesses={async (scope, projectDir, projectId) =>
              props.ipc ? await props.ipc.wireHarnesses({ scope, projectDir, ...(projectId ? { projectId } : {}) }) : { ok: false, error: "Desktop IPC unavailable", updated_count: 0, targets: [] }}
            runPrefetchModels={async () =>
              props.ipc
                ? await props.ipc.prefetchModels({})
                : { ok: false, error: "Desktop IPC unavailable", prefetch_ok: false, cached: false, active_model: "fallback:local-dense-384", onnx_available: false, requeued: 0, embedded: 0, with_vec: 0, total_chunks: 0 }}
            runEcosystemDiagnostics={async (projectId) =>
              props.ipc ? await props.ipc.getEcosystemDiagnostics({ ...(projectId ? { projectId } : {}), strict: true }) : { ok: false, error: "Desktop IPC unavailable", healthy: false, total_objects: 0, checks: [], summary: "Unavailable", report: null }}
          />
        </Show>
      </Show>
    </div>
  )
}

export default Plugin.define({
  main(ctx) {
    createDaemonMainBridge(ctx)
  },

  setup(ctx) {
    if (Style !== undefined) {
      ctx.add(Style, stylesCss)
    }

    const desktopAvailable = ctx.desktop !== undefined
    const ipc = desktopAvailable ? ctx.main(DaemonIpc) : undefined

    const [refreshTick, setRefreshTick] = createSignal(0)
    const [selectedProjectId, setSelectedProjectId] = createSignal<string | null>(null)
    const [bottomCollapsed, setBottomCollapsed] = createSignal(false)
    const [bottomStartBusy, setBottomStartBusy] = createSignal(false)
    const [panelSessionHint, setPanelSessionHint] = createSignal<{ readonly id: string; readonly directory: string } | null>(null)
    const [hubByDirectory, setHubByDirectory] = createSignal<Readonly<Record<string, HubResponse>>>({})
    const [latestHubKey, setLatestHubKey] = createSignal<string | null>(null)
    const [latestTrajectoryKey, setLatestTrajectoryKey] = createSignal<string | null>(null)
    const [trajectoryBySession, setTrajectoryBySession] = createSignal<Readonly<Record<string, SessionTrajectoryResponse>>>({})

    const projectDirCache = new Map<string, string>()
    const bumpRefresh = () => setRefreshTick((n) => n + 1)
    const hubScopeKey = (directory: string, explicitId: string | null) => `${explicitId ?? ""}\u0000${normalizeDirPath(directory)}`
    const trajScopeKey = (sid: string, directory: string, explicitId: string | null) =>
      `${sid}\u0000${explicitId ?? ""}\u0000${normalizeDirPath(directory)}`

    const activeSessionTarget = createMemo(() => {
      const current = ctx.sessions.current()
      if (current) return { id: current.id, directory: current.directory }
      return panelSessionHint()
    })

    let lastObservedDir: string | undefined = undefined
    createKeyed(
      () => activeSessionTarget()?.directory ?? "",
      (dir) => {
        if (lastObservedDir !== undefined && dir !== lastObservedDir) {
          setSelectedProjectId(null)
        }
        lastObservedDir = dir
      },
    )

    if (ipc) {
      const stopSse = ipc.on("hubUpdated", () => {
        bumpRefresh()
      })
      onCleanup(stopSse)
    }

    const sharedHubState = createLatest(
      () => {
        if (!desktopAvailable || !ipc) return undefined
        const target = activeSessionTarget()
        if (!target) return undefined
        return `${selectedProjectId() ?? ""}\u0000${target.directory}\u0000${refreshTick()}`
      },
      async (_key, signal) => {
        const target = activeSessionTarget()
        const explicitId = selectedProjectId()
        if (!ipc || !target) return undefined
        const scopeKey = hubScopeKey(target.directory, explicitId)
        const normDir = normalizeDirPath(target.directory)
        const res = await fetchHubDeduplicated(ipc, explicitId, target.directory, projectDirCache, signal)
        if (signal.aborted) return res
        setLatestHubKey(scopeKey)
        if (res.ok) {
          setHubByDirectory((prev) => ({
            ...prev,
            [scopeKey]: res,
            ...(explicitId === null && normDir ? { [normDir]: res } : {}),
          }))
        }
        return res
      },
    )

    const sharedTrajectoryState = createLatest(
      () => {
        if (!desktopAvailable || !ipc) return undefined
        const target = activeSessionTarget()
        if (!target) return undefined
        return `${target.id}\u0000${selectedProjectId() ?? ""}\u0000${target.directory}\u0000${refreshTick()}`
      },
      async (_key, signal) => {
        const target = activeSessionTarget()
        const explicitId = selectedProjectId()
        if (!ipc || !target) return undefined
        const effectiveProjectId = explicitId ?? lookupCachedProjectId(projectDirCache, target.directory)
        const res = await ipc.getSessionTrajectory(
          {
            sessionId: target.id,
            directory: target.directory,
            ...(effectiveProjectId ? { projectId: effectiveProjectId } : {}),
          },
          { signal },
        )
        if (signal.aborted) return res
        if (!explicitId && res.ok && res.project_id) {
          const normDir = normalizeDirPath(target.directory)
          if (normDir) projectDirCache.set(normDir, res.project_id)
        }
        const scopeKey = trajScopeKey(target.id, target.directory, explicitId)
        setLatestTrajectoryKey(scopeKey)
        setTrajectoryBySession((prev) => ({ ...prev, [scopeKey]: res }))
        return res
      },
    )

    const resolveScopedHub = (directory: string): HubResponse | undefined => {
      const explicit = selectedProjectId()
      const scopeKey = hubScopeKey(directory, explicit)
      const latest = sharedHubState.latest
      if (latest && latestHubKey() === scopeKey) return latest
      const byScope = hubByDirectory()[scopeKey]
      if (byScope) return byScope
      return explicit ? undefined : hubByDirectory()[normalizeDirPath(directory)]
    }

    const resolveScopedTrajectory = (sid: string, directory: string): SessionTrajectoryResponse | undefined => {
      const scopeKey = trajScopeKey(sid, directory, selectedProjectId())
      const latest = sharedTrajectoryState.latest
      if (latest && latestTrajectoryKey() === scopeKey) return latest
      return trajectoryBySession()[scopeKey]
    }

    const panelKey = () => `${ctx.id}:${CONTROL_PANEL_ID}`

    const openHubDialog = () => {
      ctx.dialogs.open((dialog) => (
        <MultiProjectHubDialog
          ctx={ctx}
          dialog={dialog}
          desktopAvailable={desktopAvailable}
          ipc={ipc}
          selectedProjectId={selectedProjectId}
          refreshTick={refreshTick}
          onSelectProject={(id) => {
            batch(() => {
              setSelectedProjectId(id)
              bumpRefresh()
            })
          }}
          onTriggerRefresh={bumpRefresh}
        />
      ))
    }

    const toggleOrOpenCenter = () => {
      const session = ctx.sessions.current()
      if (session) {
        ctx.layout.toggle(panelKey(), session)
        return
      }
      openHubDialog()
    }

    const focusPanel = (session: PanelProps["session"]) => {
      ctx.layout.open(panelKey(), session)
      ctx.toast.show({
        title: "Focused Hivemind Control Center",
        description: sanitizeHumanText(session.directory),
        variant: "success",
      })
    }

    ctx.add(TitlebarItem, (): TitlebarItemDef | undefined => {
      if (!desktopAvailable) return { id: "hivemind-pulse", label: "Hivemind · Web Mode", icon: "status", run: openHubDialog }
      const st = ipc?.state()
      if (!st || st.status === "stopped") return { id: "hivemind-pulse", label: "Hivemind · Daemon Off", icon: "status", run: openHubDialog }
      if (st.status === "reconnecting") return { id: "hivemind-pulse", label: "Hivemind · Reconnecting", icon: "status", busy: true, run: openHubDialog }
      if (st.status === "error") return { id: "hivemind-pulse", label: "Hivemind · Daemon Error", icon: "warning", run: openHubDialog }
      const repoNoun = st.repoCount === 1 ? "repo" : "repos"
      return { id: "hivemind-pulse", label: `Hivemind · ${st.repoCount} ${repoNoun} · ${st.runningCount} active`, icon: "status", run: openHubDialog }
    })

    const handleBottomStartDaemon = async () => {
      if (!ipc) return
      setBottomStartBusy(true)
      try {
        const res = await ipc.startDaemon()
        if (res.ok) ctx.toast.show({ title: "Hivemind daemon started", variant: "success" })
        else ctx.toast.show({ title: "Daemon start failed", description: sanitizeScrubbedError(res.error ?? "Failed to start daemon.", "Failed to start daemon."), variant: "error" })
      } catch (err) {
        ctx.toast.show({ title: "Daemon start failed", description: sanitizeScrubbedError(err instanceof Error ? err.message : String(err), "Failed to start daemon."), variant: "error" })
      } finally {
        setBottomStartBusy(false)
        bumpRefresh()
      }
    }

    ctx.add(Slot, {
      at: "window.bottom",
      order: 20,
      render: () => {
        const st = () => ipc?.state()
        return (
          <div class="hm-pulse-bar" data-testid="window-bottom-strip" data-collapsed={bottomCollapsed() ? "true" : "false"}>
            <Show
              when={!bottomCollapsed()}
              fallback={
                <span data-testid="window-bottom-toggle-collapse">
                  <ctx.ui.Button variant="ghost-muted" size="small" onClick={() => setBottomCollapsed(false)}>
                    Expand Hivemind
                  </ctx.ui.Button>
                </span>
              }
            >
              <Show
                when={desktopAvailable}
                fallback={<span>Desktop daemon bridge unavailable in Web mode — run hivemind CLI or open OpenCode Desktop.</span>}
              >
                <span>
                  <Show when={st()?.status === "running"} fallback={st()?.status === "reconnecting" ? "Hivemind · Reconnecting" : "Hivemind · Daemon Off"}>
                    {`Hivemind · ${st()?.repoCount ?? 0} repos · ${st()?.runningCount ?? 0} active · ${st()?.attentionCount ?? 0} attention`}
                  </Show>
                </span>
              </Show>
              <div class="hm-quick-actions">
                <Show when={desktopAvailable && (!st() || st()?.status === "stopped" || st()?.status === "error")}>
                  <span data-testid="window-bottom-start-daemon">
                    <ctx.ui.Button
                      variant="contrast"
                      size="small"
                      busy={bottomStartBusy()}
                      disabled={bottomStartBusy()}
                      onClick={() => void handleBottomStartDaemon()}
                    >
                      Start Daemon
                    </ctx.ui.Button>
                  </span>
                </Show>
                <span data-testid="window-bottom-open-hub">
                  <ctx.ui.Button variant="neutral" size="small" onClick={() => openHubDialog()}>Open Hub</ctx.ui.Button>
                </span>
                <span data-testid="window-bottom-toggle-collapse">
                  <ctx.ui.Button variant="ghost-muted" size="small" onClick={() => setBottomCollapsed(true)}>
                    Collapse
                  </ctx.ui.Button>
                </span>
              </div>
            </Show>
          </div>
        )
      },
    })

    ctx.add(Slot, {
      at: "session.header",
      order: 20,
      render: (input) => {
        const st = () => ipc?.state()
        const label = () => {
          if (!desktopAvailable) return "Hivemind"
          const s = st()
          if (!s || s.status !== "running") return "Hivemind Off"
          return input.compact ? `${s.runningCount}` : `${s.runningCount} active · ${s.attentionCount} attention`
        }
        return (
          <ctx.ui.Button variant="ghost-muted" size="small" icon="status" onClick={() => ctx.layout.toggle(panelKey(), input.session)}>
            {label()}
          </ctx.ui.Button>
        )
      },
    })

    ctx.add(Command, {
      id: "hivemind-control-center",
      title: "Hivemind Control Center",
      description: "Open Multi-Project Hub or toggle Hivemind Control Center panel",
      bind: "mod+shift+h",
      suggested: true,
      slash: { name: "hivemind" },
      run: () => toggleOrOpenCenter(),
    })

    ctx.add(MenuItem, (): MenuItemDef | undefined => {
      const current = ctx.sessions.current()
      const opened = current ? ctx.layout.state(panelKey(), current) !== "closed" : false
      return {
        menu: "session.panel",
        id: "open-control-center",
        title: "Hivemind Control Center",
        icon: "status",
        keybind: `${ctx.id}.hivemind-control-center`,
        opened,
        run: () => toggleOrOpenCenter(),
      }
    })

    const panelTabs = new Map<string, PanelTab>()
    createKeyed(
      () => [...ctx.sessions.list().map((s) => s.key), ctx.sessions.current()?.key].join("\u0000"),
      () => {
        const keep = new Set([...ctx.sessions.list().map((s) => s.key), ctx.sessions.current()?.key])
        for (const key of panelTabs.keys()) {
          if (key && !keep.has(key)) panelTabs.delete(key)
        }
      },
    )

    ctx.add(Panel, {
      id: CONTROL_PANEL_ID,
      region: "side",
      width: 480,
      mobile: { title: "Hivemind", order: 50, kind: "tab", icon: "status" },
      list(input) {
        if (!input.open.includes(CONTROL_PANEL_ID)) return []
        const key = input.session.key || "default"
        let tab = panelTabs.get(key)
        if (!tab) {
          tab = { id: CONTROL_PANEL_ID, title: "Hivemind", closable: "hover", fallback: true }
          panelTabs.set(key, tab)
        }
        return [tab]
      },
      render(props) {
        return (
          <ControlCenterPanelBody
            ctx={ctx}
            panelProps={props}
            desktopAvailable={desktopAvailable}
            ipc={ipc}
            selectedProjectId={selectedProjectId}
            setSelectedProjectId={setSelectedProjectId}
            refreshTick={refreshTick}
            bumpRefresh={bumpRefresh}
            onFocusPanel={focusPanel}
            onPanelSessionChange={(sess) => setPanelSessionHint(sess)}
            sharedHub={() => resolveScopedHub(props.session.directory)}
            sharedHubLoading={() => sharedHubState.loading}
            sharedTrajectory={() => resolveScopedTrajectory(props.session.id, props.session.directory)}
            sharedTrajectoryLoading={() => sharedTrajectoryState.loading}
            sharedTrajectoryError={() => sharedTrajectoryState.error}
          />
        )
      },
    })

    ctx.add(
      ComposerPill,
      createHivemindComposerPill({
        ctx,
        ipc,
        getHubSnapshot: (directory) => resolveScopedHub(directory),
        getTrajectorySnapshot: (sessionId, directory) => resolveScopedTrajectory(sessionId, directory),
        onRefresh: bumpRefresh,
      }),
    )
  },
})
