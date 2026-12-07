/** @jsxImportSource solid-js */
import { createKeyed, createLatest, type Context, type IpcClient, type PanelProps } from "@opencode/plugin/gui"
import { Show, batch, createMemo, createSignal } from "solid-js"
import { sanitizeHumanText } from "../../../core/index.ts"
import { CanvasTab } from "./canvas-tab.tsx"
import type { DaemonBridgeState, DaemonIpc, HubResponse, SessionTrajectoryResponse } from "./ipc-contract.ts"
import { sanitizeScrubbedError } from "./response-mappers.ts"
import { SetupTab } from "./setup-tab.tsx"
import { findProjectIdForDirectory, normalizeDirPath } from "./trajectory-mappers.ts"
import { TrajectoryTab, type RecentSessionFilterQuery } from "./trajectory-tab.tsx"

export type ControlCenterTab = "trajectory" | "map" | "setup"

const TAB_ITEMS: ReadonlyArray<readonly [ControlCenterTab, string, string]> = [
  ["trajectory", "1:Trajectory", "tab-btn-trajectory"],
  ["map", "2:Map", "tab-btn-map"],
  ["setup", "3:Setup", "tab-btn-setup"],
]

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)
const readStr = (obj: Record<string, unknown>, key: string): string => (typeof obj[key] === "string" ? obj[key] : "")

export interface ControlCenterPanelBodyProps {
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
}

export function ControlCenterPanelBody(props: ControlCenterPanelBodyProps) {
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
    if (normalizeDirPath(props.panelProps.session.directory)) return null
    if (hub.project && isRecord(hub.project)) {
      const id = readStr(hub.project, "project_id")
      if (id) return id
    }
    const first = hub.projects[0]
    return first ? readStr(first, "project_id") || null : null
  })

  const matchedHubProject = createMemo<Record<string, unknown> | null>(() => {
    const hub = props.sharedHub()
    if (!hub) return null
    const pid = activeProjectId()
    if (!pid) return null
    if (hub.project && isRecord(hub.project) && readStr(hub.project, "project_id") === pid) {
      return hub.project
    }
    return hub.projects.find((p) => readStr(p, "project_id") === pid) ?? null
  })

  const setupState = createLatest(
    () =>
      props.desktopAvailable && props.ipc && activeTab() === "setup"
        ? `${activeProjectId() ?? ""}\u0000${normalizeDirPath(props.panelProps.session.directory)}\u0000${props.refreshTick()}`
        : undefined,
    async (_key, signal) => {
      if (!props.ipc) throw new Error("Desktop IPC unavailable")
      return await props.ipc.getSetupReadiness(
        { projectId: activeProjectId(), directory: props.panelProps.session.directory },
        { signal },
      )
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
    const proj = matchedHubProject()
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
            ctx={props.ctx} setup={setupState.latest} project={matchedHubProject()}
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
