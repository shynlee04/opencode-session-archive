/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui"
import type { Route } from "@opencode/plugin/tui/context"
import { Show, createEffect, createMemo, createRoot, createSignal, on } from "solid-js"
import {
  dispatchPauseAgent,
  dispatchPermissionReply,
  dispatchSteerPrompt,
  runImpactedTestsAsync,
  toPermissionDecision,
  type CockpitDispatchClient,
} from "./src/control/action-dispatch.ts"
import {
  buildCockpitSnapshot,
  createCockpitState,
  reduceCockpitState,
  type CockpitControllerState,
  type CockpitStateEvent,
} from "./src/control/cockpit-state.ts"
import { createHandoffPacket, executeCrossHarnessHandoff } from "./src/control/handoff.ts"
import { normalizeHarnessKey } from "./src/control/intent-router.ts"
import {
  SUBSTRATE_RPC_ID,
  type CockpitPermissionDecision,
  type CockpitSnapshot,
  type CockpitTabId,
} from "./src/rpc.ts"
import { CockpitView, type CockpitActionHandlers } from "./src/tui/cockpit-view.tsx"
import {
  SubstrateCommands,
  buildSubstrateCommands,
  createCockpitKeymapLayer,
  isCockpitRouteActive,
  registerSubstrateCommands,
} from "./src/tui/commands.tsx"
import {
  SUBSTRATE_INSPECTOR_PANEL_ID,
  SUBSTRATE_PANEL_SLOT_ID,
  SUBSTRATE_ROUTE_NAME,
  SUBSTRATE_SIDEBAR_SLOT_ID,
  SUBSTRATE_STATUS_SLOT_ID,
  connectCockpitRpc,
  isCockpitSnapshot,
  isSubstratePanelName,
  readActivePanelState,
  readLocationDirectory,
  readPermissionDataControl,
} from "./src/tui/host-bridge.tsx"
import { SubstratePanel, renderSubstrateSlotHarness } from "./src/tui/panel.tsx"
import { SubstrateSidebar, SubstrateSidebarSection } from "./src/tui/sidebar.tsx"
import {
  SubstrateFooterStatus,
  SubstrateStatusPill,
  mergeActionsWithPermissions,
  projectLegacySnapshotToCockpit,
  readLivePermissions,
} from "./src/tui/status.tsx"
import { SubstrateView } from "./src/tui/view.tsx"

export {
  SUBSTRATE_INSPECTOR_PANEL_ID,
  SUBSTRATE_PANEL_SLOT_ID,
  SUBSTRATE_ROUTE_NAME,
  SUBSTRATE_SIDEBAR_SLOT_ID,
  SUBSTRATE_STATUS_SLOT_ID,
}

export async function setup(context: Plugin.Context): Promise<() => void> {
  const cleanups: Array<() => void> = []
  let activeTestAbort: AbortController | null = null

  const { refreshSnapshot } = createRoot((dispose) => {
    cleanups.push(dispose)
    const [state, setState] = createSignal<CockpitControllerState>(createCockpitState())
    const [loading, setLoading] = createSignal<boolean>(false)
    const [error, setError] = createSignal<string | null>(null)
    const [runningCheck, setRunningCheck] = createSignal<boolean>(false)
    const [runningCheckCommand, setRunningCheckCommand] = createSignal<string | null>(null)
    const [panelSessionID, setPanelSessionID] = createSignal<string | undefined>(undefined)
    const snapshot = createMemo<CockpitSnapshot>(() => buildCockpitSnapshot(state()))

    const resolvedPermissionIds = new Set<string>()
    let previousRoute: Route | null = null
    let snapshotRequest = 0

    const rpc = connectCockpitRpc(context)
    const router = context.ui?.router
    const dispatchClient = (context as unknown as { readonly client?: CockpitDispatchClient }).client

    const viewedSessionID = (): string | undefined => {
      const route = router?.current()
      if (route?.type === "session") return route.sessionID
      if (route?.type === "plugin" && route.name === SUBSTRATE_ROUTE_NAME && route.id === SUBSTRATE_RPC_ID) {
        return typeof route.data?.sessionID === "string" ? route.data.sessionID : undefined
      }
      return undefined
    }

    const activeSessionID = createMemo(
      () => viewedSessionID() ?? panelSessionID() ?? readActivePanelState(context)?.sessionID,
    )

    const refreshSnapshot = async (sessionID = viewedSessionID()) => {
      const livePerms = readLivePermissions(context, sessionID ?? panelSessionID())
      if (!rpc) {
        if (livePerms.length > 0) {
          setState((prev) =>
            reduceCockpitState(prev, {
              type: "sync_external",
              actions: mergeActionsWithPermissions(prev.actions, livePerms, resolvedPermissionIds),
            }),
          )
        }
        setError("Substrate RPC is unavailable")
        return
      }
      const request = ++snapshotRequest
      setLoading(true)
      try {
        const raw = await rpc.snapshot(sessionID)
        if (request !== snapshotRequest || (router && sessionID !== viewedSessionID())) return
        if (isCockpitSnapshot(raw)) {
          const mergedActions = mergeActionsWithPermissions(raw.actions, livePerms, resolvedPermissionIds)
          setState((prev) => ({
            ...reduceCockpitState(prev, {
              type: "sync_external",
              leadHarness: raw.leadHarness,
              currentGoal: raw.currentGoal,
              agents: raw.agents,
              timeline: raw.timeline,
              actions: mergedActions,
              harnesses: raw.harnesses,
              updatedAt: raw.updatedAt,
            }),
            checksFresh: raw.checksFresh,
            lastReceipt: raw.lastReceipt,
          }))
        } else {
          const projected = projectLegacySnapshotToCockpit(raw, sessionID)
          const mergedActions = mergeActionsWithPermissions(projected.actions ?? [], livePerms, resolvedPermissionIds)
          setState((prev) => ({
            ...reduceCockpitState(prev, {
              type: "sync_external",
              leadHarness: projected.leadHarness,
              currentGoal: projected.currentGoal,
              agents: projected.agents,
              timeline: projected.timeline,
              actions: mergedActions,
              updatedAt: projected.updatedAt,
            }),
            checksFresh: projected.checksFresh ?? prev.checksFresh,
          }))
        }
        setError(null)
      } catch (err) {
        if (request === snapshotRequest) setError(err instanceof Error ? err.message : String(err))
      } finally {
        if (request === snapshotRequest) setLoading(false)
      }
    }

    const dispatchEvent = (evt: CockpitStateEvent) => {
      setState((prev) => reduceCockpitState(prev, evt))
    }

    const handlePermissionDecision = async (decision: CockpitPermissionDecision) => {
      const current = state()
      const open = current.actions.filter((a) => !a.resolved)
      const target =
        current.activeTab === "actions" && open[current.selectedIndices.actions]?.kind === "permission"
          ? open[current.selectedIndices.actions]
          : open.find((a) => a.kind === "permission")
      if (!target || target.kind !== "permission") {
        dispatchEvent({ type: "resolve_permission", decision })
        return
      }
      let resolutionNote: string | undefined
      if (target.sessionId && target.requestId && typeof dispatchClient?.permission?.reply === "function") {
        const result = await dispatchPermissionReply(dispatchClient, {
          sessionID: target.sessionId,
          requestID: target.requestId,
          decision: toPermissionDecision(decision),
        })
        resolutionNote = result.notice
        if (result.status === "already_resolved") {
          context.ui?.toast?.show({ title: "Substrate", message: result.notice, variant: "info" })
          const permData = readPermissionDataControl(context)
          permData?.invalidate?.(target.sessionId)
          void permData?.sync?.(target.sessionId)
        } else if (!result.ok) {
          context.ui?.toast?.show({ title: "Substrate", message: result.notice, variant: "error" })
          setState((prev) => ({ ...prev, lastNotice: result.notice }))
          return
        }
      }
      resolvedPermissionIds.add(target.id)
      dispatchEvent({ type: "resolve_permission", actionId: target.id, decision, resolutionNote })
    }

    const handleRunTests = async () => {
      if (runningCheck()) return
      const current = state()
      const openActions = current.actions.filter((a) => !a.resolved)
      const selectedAction = current.activeTab === "actions" ? openActions[current.selectedIndices.actions] : undefined
      const openNudge =
        selectedAction && selectedAction.kind === "nudge" && selectedAction.primaryKey === "y"
          ? selectedAction
          : openActions.find((a) => a.kind === "nudge" && a.primaryKey === "y")
      const command = openNudge?.command ?? "bun test"
      const worktreeRoot = openNudge?.worktreeRoot ?? readLocationDirectory(context) ?? process.cwd()
      const controller = new AbortController()
      activeTestAbort = controller
      setRunningCheck(true)
      setRunningCheckCommand(command)
      setState((prev) => ({ ...prev, lastNotice: `Running checks: ${command} ([x] cancel)` }))

      try {
        const receipt = await runImpactedTestsAsync({
          command,
          worktreeRoot,
          sessionId: activeSessionID() ?? openNudge?.sessionId ?? "local",
          signal: controller.signal,
        })
        dispatchEvent({ type: "record_test_receipt", receipt, actionId: openNudge?.id })
      } finally {
        if (activeTestAbort === controller) activeTestAbort = null
        setRunningCheck(false)
        setRunningCheckCommand(null)
      }
    }

    const handlePauseOrCancel = async () => {
      if (activeTestAbort) {
        activeTestAbort.abort()
        setState((prev) => ({ ...prev, lastNotice: "Cancelling running check..." }))
        return
      }
      const current = state()
      const target =
        current.agents[current.selectedIndices.agents] ?? current.agents.find((a) => a.status === "Working")
      if (target?.sessionId && typeof dispatchClient?.session?.interrupt === "function") {
        const res = await dispatchPauseAgent(dispatchClient, { sessionID: target.sessionId })
        if (!res.ok) {
          context.ui?.toast?.show({ title: "Substrate", message: res.notice, variant: "error" })
          setState((prev) => ({ ...prev, lastNotice: res.notice }))
          return
        }
      }
      dispatchEvent({ type: "pause_agent", agentId: target?.id })
    }

    const handleSubmitPrompt = async (input?: string) => {
      const current = state()
      const promptText = input ?? current.promptBuffer
      const preview = reduceCockpitState(current, { type: "submit_prompt", input: promptText })
      const route = preview.lastRoute
      if (!route) {
        setState(preview)
        return
      }
      if (route.kind === "steer" && route.targetSessionId && typeof dispatchClient?.session?.prompt === "function") {
        setState((prev) => ({
          ...prev,
          promptMode: false,
          promptBuffer: "",
          lastNotice: `Sending directive to ${route.targetLabel}...`,
        }))
        const res = await dispatchSteerPrompt(dispatchClient, {
          sessionID: route.targetSessionId,
          text: route.instruction,
        })
        if (!res.ok) {
          context.ui?.toast?.show({ title: "Substrate", message: res.notice, variant: "error" })
          setState((prev) => ({ ...prev, lastNotice: res.notice }))
          return
        }
        setState((prev) => reduceCockpitState(prev, { type: "submit_prompt", input: promptText }))
        return
      }
      if (
        route.kind === "cancel_and_summarize" &&
        route.targetSessionId &&
        typeof dispatchClient?.session?.interrupt === "function"
      ) {
        setState((prev) => ({
          ...prev,
          promptMode: false,
          promptBuffer: "",
          lastNotice: `Pausing ${route.targetLabel}...`,
        }))
        const res = await dispatchPauseAgent(dispatchClient, { sessionID: route.targetSessionId })
        if (!res.ok) {
          context.ui?.toast?.show({ title: "Substrate", message: res.notice, variant: "error" })
          setState((prev) => ({ ...prev, lastNotice: res.notice }))
          return
        }
        setState((prev) => reduceCockpitState(prev, { type: "submit_prompt", input: promptText }))
        return
      }
      setState(preview)
    }

    const handleConfirmHandoff = async () => {
      const current = state()
      const draft = current.handoffDraft
      if (!draft) return
      const targetKey = normalizeHarnessKey(draft.targetHarnessId)
      const targetHarness =
        current.harnesses.find((h) => h.id === draft.targetHarnessId || normalizeHarnessKey(h.id) === targetKey) ??
        draft.targetHarnessId
      const focusPaths = [...new Set([...draft.verifiedFiles, ...draft.unverifiedFiles])].slice(0, 6)
      const packet = createHandoffPacket({
        targetHarnessId: draft.targetHarnessId,
        targetHarnessLabel: draft.targetHarnessLabel,
        goal: draft.goal,
        agents: current.agents,
        checksFresh: current.checksFresh,
        verifiedFiles: draft.verifiedFiles,
        unverifiedFiles: draft.unverifiedFiles,
        blockers: draft.blockers,
        intentPivots: current.timeline.slice(-5).map((entry) => ({ kind: entry.kind, summary: entry.summary })),
        focusSpans: focusPaths.map((filePath) => ({ path: filePath, startLine: 1, endLine: 1 })),
        confirmed: true,
        maxTokenBudget: draft.maxTokenBudget,
      })
      const worktreeRoot = readLocationDirectory(context) ?? process.cwd()
      const res = await executeCrossHarnessHandoff({
        packet,
        targetHarness,
        worktreeRoot,
        client: dispatchClient,
      })
      if (!res.ok) {
        context.ui?.toast?.show({ title: "Substrate", message: res.notice, variant: "error" })
        setState((prev) => ({ ...prev, lastNotice: res.notice }))
        return
      }
      if (res.mode === "staged_copyable") {
        context.ui?.toast?.show({ title: "Substrate", message: res.notice, variant: "info" })
      }
      dispatchEvent({ type: "confirm_handoff" })
      setState((prev) => ({ ...prev, lastNotice: res.notice }))
    }

    const openFullScreen = (initialTab?: CockpitTabId, openPrompt?: boolean, sessionID = viewedSessionID()) => {
      if (initialTab) dispatchEvent({ type: "select_tab", tab: initialTab })
      if (openPrompt) dispatchEvent({ type: "open_prompt" })
      if (!router) return
      const current = router.current()
      if (!isCockpitRouteActive(current, SUBSTRATE_RPC_ID)) {
        previousRoute = current.type === "plugin" ? { ...current, data: { ...current.data } } : { ...current }
      }
      context.ui?.dialog?.clear?.()
      router.navigate({
        type: "plugin",
        name: SUBSTRATE_ROUTE_NAME,
        data: sessionID ? { sessionID } : {},
      })
    }

    const closeFullScreen = () => {
      router?.navigate(previousRoute ?? { type: "home" })
    }

    const openPanel = () => {
      if (context.ui?.panel?.open?.(SUBSTRATE_INSPECTOR_PANEL_ID) === false) {
        context.ui?.toast?.show({ message: "Open a session before opening the Substrate panel", variant: "info" })
      }
    }

    const togglePanel = () => {
      const current = readActivePanelState(context)
      if (current && isSubstratePanelName(current.name)) context.ui?.panel?.close?.()
      else openPanel()
    }

    const cockpitHandlers: CockpitActionHandlers = {
      onDispatch: dispatchEvent,
      onPermissionDecision: handlePermissionDecision,
      onRunTests: handleRunTests,
      onConfirmHandoff: handleConfirmHandoff,
      onSubmitPrompt: handleSubmitPrompt,
      onPauseOrCancel: handlePauseOrCancel,
      onClose: closeFullScreen,
    }

    if (rpc) {
      cleanups.push(rpc.onUpdated(() => void refreshSnapshot()))
    }
    if (typeof context.data?.on === "function") {
      for (const evtType of ["session.status", "session.idle", "permission.asked", "permission.replied"] as const) {
        cleanups.push(context.data.on(evtType, () => void refreshSnapshot()))
      }
    }

    const commandCallbacks = {
      onOpenFullScreen: (tab?: CockpitTabId, openPrompt?: boolean) => openFullScreen(tab, openPrompt),
      onOpenPanel: () => openPanel(),
      onTogglePanel: () => togglePanel(),
      onRefresh: () => refreshSnapshot(),
    }

    if (typeof router?.register === "function") {
      const unregisterRoute = router.register({
        name: SUBSTRATE_ROUTE_NAME,
        render: () => (
          <CockpitView
            context={context}
            state={state}
            snapshot={snapshot}
            loading={loading}
            error={error}
            runningCheck={runningCheck}
            runningCheckCommand={runningCheckCommand}
            {...cockpitHandlers}
          />
        ),
      })
      if (typeof unregisterRoute === "function") cleanups.push(unregisterRoute)
    } else if (typeof context.keymap?.layer === "function") {
      registerSubstrateCommands(context, { ...commandCallbacks, legacyMinimal: true })
    }

    if (typeof context.ui?.slot === "function") {
      if (typeof router?.register === "function") {
        cleanups.push(
          context.ui.slot({
            append: "app",
            render: () => <SubstrateCommands context={context} callbacks={commandCallbacks} />,
          }),
        )
      }

      cleanups.push(
        context.ui.slot({
          append: "session.panel",
          render: (input) => (
            <Show when={input.name === undefined || isSubstratePanelName(input.name)}>
              <SubstratePanel
                context={context}
                focused={() => input.focused}
                sessionID={() => input.sessionID}
                onSessionID={setPanelSessionID}
                state={state}
                snapshot={snapshot}
                loading={loading}
                error={error}
                runningCheck={runningCheck}
                runningCheckCommand={runningCheckCommand}
                onOpenFullScreen={() => openFullScreen(undefined, false, input.sessionID)}
                {...cockpitHandlers}
                onClose={() => {
                  if (typeof input.close === "function") input.close()
                  else context.ui?.panel?.close?.()
                }}
              />
            </Show>
          ),
        }),
      )

      cleanups.push(
        context.ui.slot({
          append: "sidebar.content",
          render: (input) => (
            <SubstrateSidebarSection
              context={context}
              sessionID={input.sessionID}
              snapshot={snapshot}
              error={error}
            />
          ),
        }),
      )

      cleanups.push(
        context.ui.slot({
          append: "prompt.footer.status",
          render: () => (
            <SubstrateStatusPill
              context={context}
              snapshot={snapshot}
              loading={loading}
              error={error}
              runningCheck={runningCheck}
            />
          ),
        }),
      )
    }

    createEffect(
      on(
        viewedSessionID,
        () => {
          void refreshSnapshot()
        },
        { defer: true },
      ),
    )

    createEffect(() => {
      const sid = activeSessionID()
      if (!sid) return
      const livePerms = readLivePermissions(context, sid)
      if (livePerms.length === 0) return
      setState((prev) => {
        const merged = mergeActionsWithPermissions(prev.actions, livePerms, resolvedPermissionIds)
        if (
          merged.length === prev.actions.length &&
          merged.every((item, idx) => item.id === prev.actions[idx]?.id && item.resolved === prev.actions[idx]?.resolved)
        ) {
          return prev
        }
        return reduceCockpitState(prev, { type: "sync_external", actions: merged })
      })
    })

    return { refreshSnapshot }
  })

  await refreshSnapshot()

  return () => {
    activeTestAbort?.abort()
    for (const stop of cleanups) {
      try {
        stop()
      } catch {
        // Ignore cleanup errors on teardown.
      }
    }
  }
}

export default Plugin.define({
  id: SUBSTRATE_RPC_ID,
  setup,
})

export {
  CockpitView,
  SubstrateCommands,
  SubstrateFooterStatus,
  SubstratePanel,
  SubstrateSidebar,
  SubstrateSidebarSection,
  SubstrateStatusPill,
  SubstrateView,
  buildSubstrateCommands,
  createCockpitKeymapLayer,
  isCockpitRouteActive,
  registerSubstrateCommands,
  renderSubstrateSlotHarness,
}
