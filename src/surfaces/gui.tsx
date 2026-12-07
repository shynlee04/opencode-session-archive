/** @jsxImportSource solid-js */
import {
  Command, ComposerPill, MenuItem, Panel, Plugin, Slot, Style, TitlebarItem, createKeyed, createLatest,
  type MenuItem as MenuItemDef, type PanelProps, type PanelTab, type TitlebarItem as TitlebarItemDef,
} from "@opencode/plugin/gui"
import { Show, batch, createMemo, createSignal, onCleanup } from "solid-js"
import { sanitizeHumanText } from "../core/index.ts"
import { createHivemindComposerPill } from "./lib/gui/composer-pill.tsx"
import { MultiProjectHubDialog, collectOpenDesktopDirectories } from "./lib/gui/dialog.tsx"
import { DaemonIpc, type HubResponse, type SessionTrajectoryResponse } from "./lib/gui/ipc-contract.ts"
import { createDaemonMainBridge } from "./lib/gui/main-bridge.ts"
import { ControlCenterPanelBody } from "./lib/gui/panel-body.tsx"
import { sanitizeScrubbedError } from "./lib/gui/response-mappers.ts"
import stylesCss from "./lib/gui/styles.css"
import { fetchHubDeduplicated, lookupCachedProjectId, normalizeDirPath } from "./lib/gui/trajectory-mappers.ts"

const CONTROL_PANEL_ID = "control-center"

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

    const openDesktopDirectories = createMemo(
      () => collectOpenDesktopDirectories(ctx),
      undefined,
      { equals: (a, b) => a.length === b.length && a.every((v, i) => v === b[i]) },
    )

    const sharedHubState = createLatest(
      () => {
        if (!desktopAvailable || !ipc) return undefined
        const target = activeSessionTarget()
        if (!target) return undefined
        return `${selectedProjectId() ?? ""}\u0000${target.directory}\u0000${openDesktopDirectories().join("\u0001")}\u0000${refreshTick()}`
      },
      async (_key, signal) => {
        const target = activeSessionTarget()
        const explicitId = selectedProjectId()
        if (!ipc || !target) return undefined
        const scopeKey = hubScopeKey(target.directory, explicitId)
        const normDir = normalizeDirPath(target.directory)
        const res = await fetchHubDeduplicated(
          ipc,
          explicitId,
          target.directory,
          projectDirCache,
          signal,
          openDesktopDirectories(),
        )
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
