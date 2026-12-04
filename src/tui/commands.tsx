/** @jsxImportSource @opentui/solid */
import type { Plugin } from "@opencode/plugin/tui"
import type { KeymapCommand, KeymapLayer, Route } from "@opencode/plugin/tui/context"
import type { Renderable } from "@opentui/core"
import type { CockpitControllerState, CockpitStateEvent } from "../control/cockpit-state.ts"
import type { CockpitPermissionDecision, CockpitTabId } from "../rpc.ts"

export const COCKPIT_ROUTE_NAME = "substrate" as const

export interface CockpitActionHandlers {
  readonly onDispatch: (event: CockpitStateEvent) => void
  readonly onPermissionDecision?: (decision: CockpitPermissionDecision) => void | Promise<void>
  readonly onRunTests?: () => void | Promise<void>
  readonly onConfirmHandoff?: () => void | Promise<void>
  readonly onSubmitPrompt?: (input?: string) => void | Promise<void>
  readonly onPauseOrCancel?: () => void | Promise<void>
  readonly onClose?: () => void
}

export interface CockpitKeymapHandlers {
  readonly onSelectTab: (tab: CockpitTabId) => void
  readonly onMoveCursor: (delta: 1 | -1) => void
  readonly onConfirmOrInspect: () => void
  readonly onPermissionDecision: (decision: CockpitPermissionDecision) => void
  readonly onRunTests: () => void
  readonly onHandoff: () => void
  readonly onConfirmHandoff?: () => void
  readonly onCancelHandoff?: () => void
  readonly onOpenPrompt: () => void
  readonly onPauseOrCancel: () => void
  readonly onClose?: () => void
}

export interface CreateCockpitKeymapLayerOptions {
  readonly enabled: boolean | (() => boolean)
  readonly target?: () => Renderable | null | undefined
  readonly promptActive?: () => boolean
  readonly overlayOpen?: () => boolean
  readonly handoffOpen?: () => boolean
  readonly priority?: number
  readonly handlers: CockpitKeymapHandlers
}

export function buildCockpitKeymapHandlers(
  getState: () => CockpitControllerState,
  actions: CockpitActionHandlers,
): CockpitKeymapHandlers {
  return {
    onSelectTab: (tab) => actions.onDispatch({ type: "select_tab", tab }),
    onMoveCursor: (delta) => actions.onDispatch({ type: "move_cursor", delta }),
    onConfirmOrInspect: () => {
      const st = getState()
      if (st.handoffDraft) {
        if (actions.onConfirmHandoff) void actions.onConfirmHandoff()
        else actions.onDispatch({ type: "confirm_handoff" })
        return
      }
      if (st.inspectingAgentId) {
        actions.onDispatch({ type: "close_inspect" })
        return
      }
      if (st.activeTab === "agents") {
        actions.onDispatch({ type: "open_inspect" })
      } else if (st.activeTab === "actions") {
        const selected = st.actions.filter((item) => !item.resolved)[st.selectedIndices.actions]
        if (selected?.primaryKey === "a") {
          if (actions.onPermissionDecision) void actions.onPermissionDecision("allow_once")
          else actions.onDispatch({ type: "resolve_permission", actionId: selected.id, decision: "allow_once" })
        } else if (selected?.primaryKey === "y") {
          void actions.onRunTests?.()
        } else if (selected?.primaryKey === "p") {
          actions.onDispatch({ type: "open_prompt" })
        }
      }
    },
    onPermissionDecision: (decision) => {
      if (actions.onPermissionDecision) void actions.onPermissionDecision(decision)
      else actions.onDispatch({ type: "resolve_permission", decision })
    },
    onRunTests: () => void actions.onRunTests?.(),
    onHandoff: () => {
      if (getState().inspectingAgentId) actions.onDispatch({ type: "close_inspect" })
      actions.onDispatch({ type: "open_handoff" })
    },
    onConfirmHandoff: () => {
      if (actions.onConfirmHandoff) void actions.onConfirmHandoff()
      else actions.onDispatch({ type: "confirm_handoff" })
    },
    onCancelHandoff: () => actions.onDispatch({ type: "cancel_handoff" }),
    onOpenPrompt: () => actions.onDispatch({ type: "open_prompt" }),
    onPauseOrCancel: () => {
      if (getState().inspectingAgentId) actions.onDispatch({ type: "close_inspect" })
      if (actions.onPauseOrCancel) void actions.onPauseOrCancel()
      else actions.onDispatch({ type: "pause_agent" })
    },
    onClose: () => {
      const st = getState()
      if (st.promptMode) {
        actions.onDispatch({ type: "cancel_prompt" })
      } else if (st.handoffDraft) {
        actions.onDispatch({ type: "cancel_handoff" })
      } else if (st.inspectingAgentId) {
        actions.onDispatch({ type: "close_inspect" })
      } else {
        actions.onClose?.()
      }
    },
  }
}

export const COCKPIT_KEYMAP_BINDINGS: ReadonlyArray<readonly [string, string, string]> = [
  ["substrate.cockpit.tab.agents", "1", "Switch to 1:Agents"],
  ["substrate.cockpit.tab.timeline", "2", "Switch to 2:Timeline"],
  ["substrate.cockpit.tab.actions", "3", "Switch to 3:Actions"],
  ["substrate.cockpit.tab.harnesses", "4", "Switch to 4:Harnesses"],
  ["substrate.cockpit.nav.down", "j", "Select next item"],
  ["substrate.cockpit.nav.up", "k", "Select previous item"],
  ["substrate.cockpit.confirm", "return", "Inspect or confirm selection"],
  ["substrate.cockpit.action.allowOnce", "a", "Approve permission once"],
  ["substrate.cockpit.action.allowAlways", "shift+a", "Approve permission always"],
  ["substrate.cockpit.action.deny", "d", "Deny permission request"],
  ["substrate.cockpit.action.runTests", "y", "Run impacted tests"],
  ["substrate.cockpit.action.handoff", "h", "Stage cross-harness handoff"],
  ["substrate.cockpit.prompt.open", "p", "Open plain-English steering bar"],
  ["substrate.cockpit.prompt.slash", "/", "Steer agents in plain English"],
  ["substrate.cockpit.agent.pause", "x", "Pause selected agent or cancel running check"],
]

export function isCockpitRouteActive(
  route: Route | undefined,
  pluginId?: string,
): boolean {
  if (!route || route.type !== "plugin" || route.name !== COCKPIT_ROUTE_NAME) return false
  return pluginId ? route.id === pluginId : true
}

/**
 * Builds a focus-scoped OpenCode v2.4.4 `mode: "base"` KeymapLayer so Cockpit
 * single-key shortcuts never shadow OpenCode's composer when unfocused or while typing.
 */
export function createCockpitKeymapLayer(
  options: CreateCockpitKeymapLayerOptions,
): KeymapLayer {
  const isEnabled = (): boolean => {
    const active = typeof options.enabled === "function" ? options.enabled() : options.enabled
    if (!active) return false
    return !(options.promptActive?.() ?? false)
  }
  const isHandoffOpen = (): boolean => options.handoffOpen?.() ?? false
  const isOverlayOpen = (): boolean => (options.overlayOpen?.() ?? false) || isHandoffOpen()
  const backgroundEnabled = (): boolean => !isOverlayOpen()

  const h = options.handlers
  const commands: KeymapCommand[] = [
    { id: "substrate.cockpit.tab.agents", title: "Switch to 1:Agents", group: "Substrate Cockpit", bind: "1", enabled: backgroundEnabled, run: () => h.onSelectTab("agents") },
    { id: "substrate.cockpit.tab.timeline", title: "Switch to 2:Timeline", group: "Substrate Cockpit", bind: "2", enabled: backgroundEnabled, run: () => h.onSelectTab("timeline") },
    { id: "substrate.cockpit.tab.actions", title: "Switch to 3:Actions", group: "Substrate Cockpit", bind: "3", enabled: backgroundEnabled, run: () => h.onSelectTab("actions") },
    { id: "substrate.cockpit.tab.harnesses", title: "Switch to 4:Harnesses", group: "Substrate Cockpit", bind: "4", enabled: backgroundEnabled, run: () => h.onSelectTab("harnesses") },
    { id: "substrate.cockpit.nav.down", title: "Select next item", group: "Substrate Cockpit", bind: "j", enabled: backgroundEnabled, run: () => h.onMoveCursor(1) },
    { id: "substrate.cockpit.nav.up", title: "Select previous item", group: "Substrate Cockpit", bind: "k", enabled: backgroundEnabled, run: () => h.onMoveCursor(-1) },
    { id: "substrate.cockpit.confirm", title: "Inspect or confirm", group: "Substrate Cockpit", bind: "return", run: () => h.onConfirmOrInspect() },
    { id: "substrate.cockpit.action.allowOnce", title: "Approve permission once", group: "Substrate Cockpit", bind: "a", enabled: backgroundEnabled, run: () => h.onPermissionDecision("allow_once") },
    { id: "substrate.cockpit.action.allowAlways", title: "Approve permission always", group: "Substrate Cockpit", bind: "shift+a", enabled: backgroundEnabled, run: () => h.onPermissionDecision("allow_always") },
    { id: "substrate.cockpit.action.deny", title: "Deny permission", group: "Substrate Cockpit", bind: "d", enabled: backgroundEnabled, run: () => h.onPermissionDecision("deny") },
    {
      id: "substrate.cockpit.action.runTests",
      title: "Run impacted tests or confirm handoff",
      group: "Substrate Cockpit",
      bind: "y",
      enabled: () => isHandoffOpen() || !isOverlayOpen(),
      run: () => {
        if (isHandoffOpen()) {
          if (h.onConfirmHandoff) h.onConfirmHandoff()
          else h.onConfirmOrInspect()
          return
        }
        h.onRunTests()
      },
    },
    {
      id: "substrate.cockpit.handoff.cancel",
      title: "Cancel handoff preview",
      group: "Substrate Cockpit",
      bind: "n",
      enabled: isHandoffOpen,
      run: () => {
        if (h.onCancelHandoff) h.onCancelHandoff()
        else h.onClose?.()
      },
    },
    { id: "substrate.cockpit.action.handoff", title: "Stage handoff", group: "Substrate Cockpit", bind: "h", enabled: () => !isHandoffOpen(), run: () => h.onHandoff() },
    { id: "substrate.cockpit.prompt.open", title: "Open steering prompt", group: "Substrate Cockpit", bind: "p", enabled: backgroundEnabled, run: () => h.onOpenPrompt() },
    { id: "substrate.cockpit.prompt.slash", title: "Steer in plain English", group: "Substrate Cockpit", bind: "/", enabled: backgroundEnabled, run: () => h.onOpenPrompt() },
    { id: "substrate.cockpit.agent.pause", title: "Pause agent or cancel check", group: "Substrate Cockpit", bind: "x", enabled: () => !isHandoffOpen(), run: () => h.onPauseOrCancel() },
  ]

  if (h.onClose) {
    commands.push({
      id: "substrate.cockpit.close",
      title: "Close Cockpit view or overlay",
      group: "Substrate Cockpit",
      bind: "escape",
      run: () => h.onClose?.(),
    })
  }

  return {
    mode: "base",
    enabled: isEnabled,
    ...(options.target ? { target: options.target } : {}),
    ...(options.priority !== undefined ? { priority: options.priority } : {}),
    commands,
  }
}

export interface SubstrateCommandCallbacks {
  readonly onOpenFullScreen?: (initialTab?: CockpitTabId, openPrompt?: boolean) => void
  readonly onOpenPanel?: () => void
  readonly onTogglePanel?: () => void
  readonly onRefresh: () => void | Promise<void>
  readonly legacyMinimal?: boolean
}

export function buildSubstrateCommands(callbacks: SubstrateCommandCallbacks): KeymapCommand[] {
  const openCmd: KeymapCommand = {
    id: "substrate.open",
    title: "Substrate: Open Human Coordination Cockpit",
    description: "Open the full-screen 4-tab Human Coordination Cockpit",
    group: "Substrate",
    bind: "ctrl+shift+s",
    palette: true,
    suggested: true,
    slash: { name: "substrate" },
    run() {
      callbacks.onOpenFullScreen?.()
      void callbacks.onRefresh()
    },
  }

  const steerCmd: KeymapCommand = {
    id: "substrate.steer",
    title: "Substrate: Steer Active Agents",
    description: "Open the Human Coordination Cockpit with plain-English steering active",
    group: "Substrate",
    palette: true,
    slash: { name: "substrate-steer" },
    run() {
      callbacks.onOpenFullScreen?.("agents", true)
      void callbacks.onRefresh()
    },
  }

  const actionsCmd: KeymapCommand = {
    id: "substrate.actions",
    title: "Substrate: Approvals & Checks Inbox",
    description: "Open pending permissions and automated test nudges in 3:Actions",
    group: "Substrate",
    palette: true,
    slash: { name: "substrate-actions" },
    run() {
      callbacks.onOpenFullScreen?.("actions")
      void callbacks.onRefresh()
    },
  }

  const harnessesCmd: KeymapCommand = {
    id: "substrate.harnesses",
    title: "Substrate: ACP Harness Catalog",
    description: "Browse installed and registry ACP harnesses in 4:Harnesses",
    group: "Substrate",
    palette: true,
    slash: { name: "substrate-harnesses" },
    run() {
      callbacks.onOpenFullScreen?.("harnesses")
      void callbacks.onRefresh()
    },
  }

  if (callbacks.legacyMinimal) {
    return [openCmd, steerCmd, actionsCmd, harnessesCmd]
  }

  const panelCmd: KeymapCommand = {
    id: "substrate.panel",
    title: "Substrate: Toggle Coordination Panel",
    description: "Toggle the compact right-hand Hivemind Coordination Panel",
    group: "Substrate",
    bind: "ctrl+alt+s",
    palette: true,
    slash: { name: "substrate-panel" },
    run() {
      if (callbacks.onTogglePanel) {
        callbacks.onTogglePanel()
      } else {
        callbacks.onOpenPanel?.()
      }
      void callbacks.onRefresh()
    },
  }

  return [openCmd, panelCmd, steerCmd, actionsCmd, harnessesCmd]
}

export function SubstrateCommands(props: {
  readonly context: Pick<Plugin.Context, "keymap">
  readonly callbacks: SubstrateCommandCallbacks
}) {
  props.context.keymap.layer(() => ({
    mode: "global",
    commands: buildSubstrateCommands(props.callbacks),
  }))
  return null
}

export function registerSubstrateCommands(
  context: Pick<Plugin.Context, "keymap">,
  callbacks: SubstrateCommandCallbacks,
): void {
  context.keymap.layer(() => ({
    mode: "global",
    commands: buildSubstrateCommands(callbacks),
  }))
}
