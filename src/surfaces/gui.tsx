/** @jsxImportSource solid-js */
import {
  Command, ComposerPill, MenuItem, Panel, Plugin, Slot, Style, TitlebarItem, createKeyed, createLatest,
  type Context, type IpcClient, type MenuItem as MenuItemDef, type PanelProps, type PanelTab, type TitlebarItem as TitlebarItemDef,
} from "@opencode/plugin/gui"
import { Show, createMemo, createSignal, onCleanup } from "solid-js"
import { sanitizeActionCopy, sanitizeHumanText } from "../core/index.ts"
import { createHivemindComposerPill } from "./lib/gui/composer-pill.tsx"
import { MultiProjectHubDialog } from "./lib/gui/dialog.tsx"
import { HubTab, type HubBusyAction } from "./lib/gui/hub-tab.tsx"
import { DaemonIpc, type DaemonBridgeState, type HubResponse } from "./lib/gui/ipc-contract.ts"
import { createDaemonMainBridge } from "./lib/gui/main-bridge.ts"
import { SetupTab } from "./lib/gui/setup-tab.tsx"
import stylesCss from "./lib/gui/styles.css"

type ControlCenterTab = "workstreams" | "setup"

const CONTROL_PANEL_ID = "control-center"
const TAB_ITEMS: ReadonlyArray<readonly [ControlCenterTab, string, string]> = [
  ["workstreams", "1:Workstreams", "tab-btn-workstreams"],
  ["setup", "2:Setup & Harnesses", "tab-btn-setup"],
]

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)
const readStr = (obj: Record<string, unknown>, key: string): string => (typeof obj[key] === "string" ? obj[key] : "")
const normalizeDir = (raw: string): string => raw.trim().replace(/\/+$/, "")

function findProjectIdForDirectory(hub: HubResponse, directory: string): string | null {
  const normDir = normalizeDir(directory)
  if (!normDir) return null
  const byProject = hub.projects.find((p) => {
    const root = normalizeDir(readStr(p, "canonical_root"))
    return root !== "" && (normDir === root || normDir.startsWith(`${root}/`))
  })
  if (byProject) {
    const id = readStr(byProject, "project_id")
    if (id) return id
  }
  const byWorktree = hub.worktrees.find((w) => {
    const wtPath = normalizeDir(readStr(w, "path"))
    return wtPath !== "" && (normDir === wtPath || normDir.startsWith(`${wtPath}/`))
  })
  return byWorktree ? readStr(byWorktree, "project_id") || null : null
}

async function fetchHubForSessionDirectory(
  ipc: IpcClient<typeof DaemonIpc.spec>,
  explicitId: string | null,
  directory: string,
  signal: AbortSignal,
): Promise<HubResponse> {
  const res = await ipc.getHub(explicitId ? { projectId: explicitId } : undefined, { signal })
  if (!res.ok || explicitId) return res
  const matchedId = findProjectIdForDirectory(res, directory)
  const currentId = res.project && isRecord(res.project) ? readStr(res.project, "project_id") : ""
  if (matchedId && matchedId !== currentId) {
    return await ipc.getHub({ projectId: matchedId }, { signal })
  }
  return res
}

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
  readonly onHubLoaded: (directory: string, hub: HubResponse) => void
}) {
  const [activeTab, setActiveTab] = createSignal<ControlCenterTab>("workstreams")
  const [userSelectedTab, setUserSelectedTab] = createSignal(false)
  const [stagedHandoffMarkdown, setStagedHandoffMarkdown] = createSignal<string | null>(null)
  const [stagedBundlePath, setStagedBundlePath] = createSignal<string | null>(null)
  const [busyAction, setBusyAction] = createSignal<HubBusyAction>(null)
  const [actionMessage, setActionMessage] = createSignal<string | null>(null)
  const [actionError, setActionError] = createSignal<string | null>(null)

  const tabBySession = new Map<string, ControlCenterTab>()
  const userLatchBySession = new Map<string, boolean>()

  createKeyed(
    () => props.panelProps.session.key,
    (sessionKey) => {
      const savedTab = tabBySession.get(sessionKey) ?? "workstreams"
      const savedLatch = userLatchBySession.get(sessionKey) ?? false
      setActiveTab(savedTab)
      setUserSelectedTab(savedLatch)
      setStagedHandoffMarkdown(null)
      setStagedBundlePath(null)
      setActionMessage(null)
      setActionError(null)
    },
  )

  const selectTab = (tab: ControlCenterTab) => {
    const key = props.panelProps.session.key
    userLatchBySession.set(key, true)
    tabBySession.set(key, tab)
    setUserSelectedTab(true)
    setActiveTab(tab)
  }

  const bridgeState = createMemo<DaemonBridgeState | undefined>(() => props.ipc?.state())

  const hubState = createLatest(
    () => (props.desktopAvailable && props.ipc ? `${props.selectedProjectId() ?? ""}\u0000${props.panelProps.session.directory}\u0000${props.refreshTick()}` : undefined),
    async (_key, signal) => {
      if (!props.ipc) throw new Error("Desktop IPC unavailable")
      const res = await fetchHubForSessionDirectory(props.ipc, props.selectedProjectId(), props.panelProps.session.directory, signal)
      if (res.ok) props.onHubLoaded(props.panelProps.session.directory, res)
      return res
    },
  )

  const activeProjectId = createMemo(() => {
    const explicit = props.selectedProjectId()
    if (explicit) return explicit
    const hub = hubState.latest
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
    (hubState.latest?.projects ?? [])
      .map((p) => ({ value: readStr(p, "project_id"), label: sanitizeHumanText(readStr(p, "name"), readStr(p, "project_id") || "repository") }))
      .filter((o) => Boolean(o.value)),
  )

  const branchHeadLabel = createMemo(() => {
    const proj = hubState.latest?.project
    if (!proj || !isRecord(proj)) return sanitizeHumanText(props.panelProps.session.directory, "repository")
    const branch = readStr(proj, "default_branch") || "HEAD"
    const sha = readStr(proj, "last_head_sha").slice(0, 7)
    return sha ? `${sanitizeHumanText(branch)}@${sha}` : sanitizeHumanText(branch)
  })

  const daemonTone = createMemo<"success" | "warning" | "error">(() => {
    const st = bridgeState()?.status
    if (st === "running") return "success"
    if (st === "reconnecting") return "warning"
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

  const errMessage = (err: unknown, fallback: string): string =>
    sanitizeActionCopy(err instanceof Error ? err.message : String(err), fallback)

  const runPanelAction = async (kind: Exclude<HubBusyAction, null>, toastTitle: string, fn: () => Promise<string | null>, fallbackErr: string): Promise<void> => {
    setBusyAction(kind)
    setActionError(null)
    setActionMessage(null)
    try {
      const okMsg = await fn()
      if (okMsg) {
        setActionMessage(okMsg)
        props.ctx.toast.show({ title: toastTitle, description: sanitizeHumanText(okMsg), variant: "success" })
      }
    } catch (err) {
      const clean = errMessage(err, fallbackErr)
      setActionError(clean)
      props.ctx.toast.show({ title: `${toastTitle} failed`, description: clean, variant: "error" })
    } finally {
      setBusyAction(null)
    }
  }

  const resolvedProjectDir = (): string => {
    const proj = hubState.latest?.project
    return (proj && isRecord(proj) ? readStr(proj, "canonical_root").trim() : "") || props.panelProps.session.directory
  }

  const handleStartDaemon = () =>
    runPanelAction("daemon", "Start Daemon", async () => {
      if (!props.ipc) return null
      const res = await props.ipc.startDaemon()
      if (!res.ok) throw new Error(res.error ?? "Failed to start daemon.")
      props.bumpRefresh()
      return `Daemon running on port ${res.port ?? "local"}.`
    }, "Failed to start daemon.")

  const handleInitAtlas = () =>
    runPanelAction("init", "Atlas refresh", async () => {
      if (!props.ipc) return null
      const res = await props.ipc.runStageAInit({ repoPath: resolvedProjectDir(), ...(activeProjectId() ? { projectId: activeProjectId()! } : {}) })
      if (!res.ok) throw new Error(res.error ?? "Atlas refresh failed.")
      props.bumpRefresh()
      return `Atlas ready: ${res.modules ?? 0} modules, ${res.commits_indexed ?? 0} commits.`
    }, "Atlas refresh failed.")

  const handleFreshSession = () =>
    runPanelAction("fresh_session", "Fresh Session", async () => {
      const session = props.panelProps.session
      const created = await session.server.client.session.create({ location: { directory: resolvedProjectDir() } })
      props.ctx.tabs.open({ server: session.server.id, id: created.id }, { focus: true })
      return "Opened fresh linked session."
    }, "Failed to open fresh session.")

  const handleAttachWarmup = () =>
    runPanelAction("warmup", "Attach Warm-Up", async () => {
      const pid = activeProjectId()
      if (!props.ipc || !pid) throw new Error("Initialize or select a repository before attaching warm-up.")
      const chip = await props.ipc.getOrientChip({ projectId: pid })
      if (!chip.ok || !chip.markdown) throw new Error(chip.error ?? "Failed to generate warm-up summary.")
      props.panelProps.screen.composer.attach({
        type: "note", origin: props.ctx.id, commentID: `hm-warmup-${Date.now()}`, label: "Warm-Up",
        title: "Repository warm-up", subtitle: sanitizeHumanText(chip.repo ?? "repository"),
        icon: "status", subject: sanitizeHumanText(chip.markdown), comment: "",
      })
      return "Attached repository warm-up to composer."
    }, "Failed to attach warm-up.")

  const handleRunImpactedTests = (paths: readonly string[]) =>
    runPanelAction("tests", "Impacted Tests", async () => {
      const pid = activeProjectId()
      if (!props.ipc || !pid) throw new Error("Initialize or select a repository before running tests.")
      const res = await props.ipc.runImpactedTests({ projectId: pid, paths: [...paths] })
      props.bumpRefresh()
      if (!res.ok) throw new Error(res.error ?? "Impacted test run failed.")
      return "Impacted tests passed and verification receipt recorded."
    }, "Impacted test run failed.")

  const handleStageHandoff = (sourceRunId: string | null, workstreamId: string | null) =>
    runPanelAction("handoff", "Stage Handoff Bundle", async () => {
      const pid = activeProjectId()
      if (!props.ipc || !pid) throw new Error("Initialize or select a repository before staging a handoff bundle.")
      const res = await props.ipc.stageHandoffPacket({
        projectId: pid, createSuccessorRun: false,
        ...(workstreamId ? { workstreamId } : {}),
        ...(sourceRunId ? { sourceRunId } : {}),
      })
      const rawManifest = typeof res.manifest_markdown === "string" && res.manifest_markdown.trim().length > 0
        ? res.manifest_markdown
        : res.packet && typeof res.packet.markdown === "string" ? res.packet.markdown : null
      if (!res.ok || !rawManifest) throw new Error(res.error ?? "Failed to stage handoff bundle.")
      setStagedHandoffMarkdown(rawManifest)
      setStagedBundlePath(res.bundle_path ?? null)
      return "Staged raw-Markdown handoff bundle."
    }, "Failed to stage handoff bundle.")

  const handleReassignWorkstream = (runId: string, targetWorkstreamId: string) =>
    runPanelAction("reassign", "Reassign Workstream", async () => {
      const pid = activeProjectId()
      if (!props.ipc || !pid) throw new Error("No repository selected for workstream reassignment.")
      const res = await props.ipc.reassignWorkstream({ projectId: pid, runId, targetWorkstreamId })
      if (!res.ok) throw new Error(res.error ?? "Failed to reassign workstream.")
      props.bumpRefresh()
      return `Assigned run to ${res.canonical_namespace ?? targetWorkstreamId}.`
    }, "Failed to reassign workstream.")

  const handleOpenDraftWithText = (text: string) => {
    props.ctx.layout.draft({ server: props.panelProps.session.server.id, directory: resolvedProjectDir(), prompt: text })
    props.ctx.toast.show({ title: "Opened fresh draft", description: "Staged handoff manifest in draft composer.", variant: "success" })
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
                props.setSelectedProjectId(val)
                props.bumpRefresh()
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
            <button type="button" class="hm-tab-btn" data-testid={testId} data-active={activeTab() === tabId ? "true" : "false"} onClick={() => selectTab(tabId)}>
              {label}
            </button>
          ))}
        </div>

        <Show when={activeTab() === "workstreams"}>
          <HubTab
            ctx={props.ctx} hub={hubState.latest} loading={hubState.loading} error={hubState.error}
            bridgeState={bridgeState()} stagedHandoffMarkdown={stagedHandoffMarkdown()} stagedBundlePath={stagedBundlePath()}
            busyAction={busyAction()} actionMessage={actionMessage()} actionError={actionError()}
            onRetry={() => props.bumpRefresh()} onStartDaemon={() => void handleStartDaemon()} onOpenSetup={() => selectTab("setup")}
            onInitAtlas={() => void handleInitAtlas()} onFreshSession={() => void handleFreshSession()}
            onAttachWarmup={() => void handleAttachWarmup()} onRunImpactedTests={(paths) => void handleRunImpactedTests(paths)}
            onStageHandoff={(runId, wsId) => void handleStageHandoff(runId, wsId)}
            onReassignWorkstream={(runId, wsId) => void handleReassignWorkstream(runId, wsId)}
            onOpenDraftWithText={(txt) => handleOpenDraftWithText(txt)}
            onCopyText={(txt) => {
              void props.ctx.system.copy(txt)
              props.ctx.toast.show({ title: "Copied handoff manifest", variant: "success" })
            }}
          />
        </Show>

        <Show when={activeTab() === "setup"}>
          <SetupTab
            ctx={props.ctx} setup={setupState.latest} project={hubState.latest?.project ?? null}
            sessionDirectory={props.panelProps.session.directory} server={props.panelProps.session.server}
            bridgeState={bridgeState()} loading={setupState.loading} error={setupState.error}
            onRetry={() => props.bumpRefresh()} onStartDaemon={() => handleStartDaemon()}
            onFocusPanel={() => props.onFocusPanel(props.panelProps.session)} onSetupMutated={() => props.bumpRefresh()}
            runStageAInit={async (repoPath, projectId) =>
              props.ipc ? await props.ipc.runStageAInit({ repoPath, ...(projectId ? { projectId } : {}) }) : { ok: false, error: "Desktop IPC unavailable" }}
            runInstallSkills={async (scope, projectDir, projectId) =>
              props.ipc ? await props.ipc.installSkills({ scope, projectDir, ...(projectId ? { projectId } : {}) }) : { ok: false, error: "Desktop IPC unavailable", scope, installed_count: 0, skills: [] }}
            runWireHarnesses={async (scope, projectDir, projectId) =>
              props.ipc ? await props.ipc.wireHarnesses({ scope, projectDir, ...(projectId ? { projectId } : {}) }) : { ok: false, error: "Desktop IPC unavailable", updated_count: 0, targets: [] }}
            runEcosystemDiagnostics={async (projectId) =>
              props.ipc
                ? await props.ipc.getEcosystemDiagnostics({ ...(projectId ? { projectId } : {}), strict: true })
                : { ok: false, error: "Desktop IPC unavailable", healthy: false, total_objects: 0, checks: [], summary: "Unavailable", report: null }}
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
    const [hubByDirectory, setHubByDirectory] = createSignal<Readonly<Record<string, HubResponse>>>({})

    const bumpRefresh = () => setRefreshTick((n) => n + 1)

    // Active directory switch overrides any prior explicit [Focus] selection
    let lastObservedDir: string | undefined = undefined
    createKeyed(
      () => ctx.sessions.current()?.directory ?? "",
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

      createLatest(
        () => {
          const cur = ctx.sessions.current()
          return cur ? `${selectedProjectId() ?? ""}\u0000${cur.directory}\u0000${refreshTick()}` : undefined
        },
        async (_key, signal) => {
          const cur = ctx.sessions.current()
          if (!cur) return undefined
          const res = await fetchHubForSessionDirectory(ipc, selectedProjectId(), cur.directory, signal)
          if (res.ok) {
            setHubByDirectory((prev) => ({ ...prev, [cur.directory]: res }))
          }
          return res
        },
      )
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
            setSelectedProjectId(id)
            bumpRefresh()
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

    ctx.add(Slot, {
      at: "window.bottom",
      order: 20,
      render: () => {
        const st = () => ipc?.state()
        return (
          <div class="hm-pulse-bar" data-testid="window-bottom-strip">
            <Show when={desktopAvailable} fallback={<span>Desktop daemon bridge unavailable in Web mode — run hivemind CLI or open OpenCode Desktop.</span>}>
              <Show when={!bottomCollapsed()} fallback={<span class="hm-muted">Hivemind pulse collapsed</span>}>
                <span>
                  <Show when={st()?.status === "running"} fallback={st()?.status === "reconnecting" ? "Hivemind · Reconnecting" : "Hivemind · Daemon Off"}>
                    {`Hivemind · ${st()?.repoCount ?? 0} repos · ${st()?.runningCount ?? 0} active · ${st()?.attentionCount ?? 0} attention`}
                  </Show>
                </span>
              </Show>
            </Show>
            <div class="hm-quick-actions">
              <Show when={desktopAvailable && (!st() || st()?.status === "stopped" || st()?.status === "error")}>
                <span data-testid="window-bottom-start-daemon">
                  <ctx.ui.Button
                    variant="contrast"
                    size="small"
                    busy={bottomStartBusy()}
                    disabled={bottomStartBusy()}
                    onClick={() => {
                      if (!ipc) return
                      setBottomStartBusy(true)
                      void ipc.startDaemon().then(
                        (res) => {
                          setBottomStartBusy(false)
                          if (res.ok) {
                            ctx.toast.show({ title: "Hivemind daemon started", variant: "success" })
                          } else {
                            ctx.toast.show({
                              title: "Daemon start failed",
                              description: sanitizeActionCopy(res.error ?? "Failed to start daemon.", "Failed to start daemon."),
                              variant: "error",
                            })
                          }
                          bumpRefresh()
                        },
                        (err) => {
                          setBottomStartBusy(false)
                          ctx.toast.show({
                            title: "Daemon start failed",
                            description: sanitizeActionCopy(err instanceof Error ? err.message : String(err), "Failed to start daemon."),
                            variant: "error",
                          })
                          bumpRefresh()
                        },
                      )
                    }}
                  >
                    Start Daemon
                  </ctx.ui.Button>
                </span>
              </Show>
              <span data-testid="window-bottom-open-hub">
                <ctx.ui.Button variant="neutral" size="small" onClick={() => openHubDialog()}>Open Hub</ctx.ui.Button>
              </span>
              <span data-testid="window-bottom-toggle-collapse">
                <ctx.ui.Button variant="ghost-muted" size="small" onClick={() => setBottomCollapsed((c) => !c)}>
                  {bottomCollapsed() ? "Expand" : "Collapse"}
                </ctx.ui.Button>
              </span>
            </div>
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
            onHubLoaded={(directory, hub) => {
              setHubByDirectory((prev) => ({ ...prev, [directory]: hub }))
            }}
          />
        )
      },
    })

    ctx.add(
      ComposerPill,
      createHivemindComposerPill({
        ctx,
        ipc,
        getHubSnapshot: (directory) => hubByDirectory()[directory],
        onRefresh: bumpRefresh,
      }),
    )
  },
})
