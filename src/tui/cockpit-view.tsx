/** @jsxImportSource @opentui/solid */
import type { Plugin } from "@opencode/plugin/tui"
import type { BoxRenderable, KeyEvent } from "@opentui/core"
import { useKeyboard, useRenderer } from "@opentui/solid"
import { For, Show, createMemo, onMount } from "solid-js"
import type { CockpitControllerState } from "../control/cockpit-state.ts"
import type { CockpitSnapshot, HandoffPacket } from "../rpc.ts"
import { ActionsTab } from "./actions-tab.tsx"
import { AgentInspectOverlay, AgentsTab } from "./agents-tab.tsx"
import {
  type CockpitActionHandlers,
  buildCockpitKeymapHandlers,
  createCockpitKeymapLayer,
  isCockpitRouteActive,
} from "./commands.tsx"
import { HarnessesTab } from "./harnesses-tab.tsx"
import { CockpitSidebarRows } from "./sidebar.tsx"
import {
  CockpitTabStrip,
  SPLIT_BORDER_CHARS,
  SubstrateStatusPill,
  type SubstrateThemeColors,
  isInsideRoot,
  resolveClarifyHint,
  resolveSubstrateColors,
  sanitizeHumanText,
  selectRowIndex,
} from "./status.tsx"
import { TimelineTab } from "./timeline-tab.tsx"

export type { CockpitActionHandlers } from "./commands.tsx"

export interface HandoffPreviewOverlayProps {
  readonly colors: () => SubstrateThemeColors
  readonly packet: () => HandoffPacket | null
}

export function HandoffPreviewOverlay(props: HandoffPreviewOverlayProps) {
  return (
    <Show when={props.packet()}>
      {(draft) => (
        <box flexDirection="column" flexGrow={1} minHeight={0}>
          <text fg={props.colors().primary} wrapMode="none">
            <b>{`Confirm Handoff -> ${sanitizeHumanText(draft().targetHarnessLabel)} (fresh native trajectory)`}</b>
          </text>
          <text fg={props.colors().textBase} wrapMode="none">
            {`Goal:             ${sanitizeHumanText(draft().goal)}`}
          </text>
          <text fg={props.colors().textMuted} wrapMode="none">
            {`Context Budget:   ${draft().tokenEstimate}/${draft().maxTokenBudget} tokens · Foreign session IDs copied: 0`}
          </text>
          <text fg={props.colors().success} wrapMode="none">
            {`Verified Files:   ${
              draft().verifiedFiles.length > 0
                ? draft().verifiedFiles.map((f) => sanitizeHumanText(f)).join(", ")
                : "None verified yet"
            }`}
          </text>
          <text fg={props.colors().warning} wrapMode="none">
            {`Unverified Files: ${
              draft().unverifiedFiles.length > 0
                ? draft().unverifiedFiles.map((f) => sanitizeHumanText(f)).join(", ")
                : "None"
            }`}
          </text>
          <Show when={draft().blockers.length > 0}>
            <box flexDirection="column">
              <text fg={props.colors().error} wrapMode="none">
                Active Blockers:
              </text>
              <For each={draft().blockers.slice(0, 3)}>
                {(blocker) => (
                  <text fg={props.colors().error} wrapMode="none">
                    {`  • ${sanitizeHumanText(blocker)}`}
                  </text>
                )}
              </For>
            </box>
          </Show>
          <box paddingTop={1}>
            <text fg={props.colors().primary} wrapMode="none">
              [Enter/y] Confirm handoff to fresh trajectory   [Esc/n] Cancel
            </text>
          </box>
        </box>
      )}
    </Show>
  )
}

export interface CockpitViewProps extends CockpitActionHandlers {
  readonly context?: Pick<Plugin.Context, "theme" | "keymap" | "ui">
  readonly state: () => CockpitControllerState
  readonly snapshot: () => CockpitSnapshot | null
  readonly loading?: () => boolean
  readonly error?: () => string | null
  readonly runningCheck?: () => boolean
  readonly runningCheckCommand?: () => string | null
  readonly isActive?: () => boolean
}

export function handleCockpitPromptKeyboardEvent(
  evt: KeyEvent,
  state: CockpitControllerState,
  handlers: CockpitActionHandlers,
): boolean {
  if (!state.promptMode || evt.defaultPrevented || evt.ctrl || evt.meta) return false
  const name = evt.name ?? ""
  const seq = evt.sequence ?? ""
  const isEnter = name === "return" || name === "enter" || seq === "\r" || seq === "\n"
  const isEscape = name === "escape" || seq === "\u001b"

  evt.preventDefault()
  if (isEscape) {
    handlers.onDispatch({ type: "cancel_prompt" })
    return true
  }
  if (isEnter) {
    if (handlers.onSubmitPrompt) void handlers.onSubmitPrompt(state.promptBuffer)
    else handlers.onDispatch({ type: "submit_prompt" })
    return true
  }
  if (name === "backspace" || seq === "\u007f" || seq === "\b") {
    handlers.onDispatch({ type: "backspace_prompt" })
    return true
  }
  if (seq.length === 1 && seq >= " ") {
    handlers.onDispatch({ type: "append_prompt_char", char: seq })
    return true
  }
  return true
}

export function handleCockpitKeyboardEvent(
  evt: KeyEvent,
  state: CockpitControllerState,
  handlers: CockpitActionHandlers,
): boolean {
  if (evt.defaultPrevented || evt.ctrl || evt.meta) return false

  if (state.promptMode) {
    return handleCockpitPromptKeyboardEvent(evt, state, handlers)
  }

  const name = evt.name ?? ""
  const seq = evt.sequence ?? ""
  const isEnter = name === "return" || name === "enter" || seq === "\r" || seq === "\n"
  const isEscape = name === "escape" || seq === "\u001b"

  if (state.handoffDraft) {
    if (isEnter || name === "y" || seq === "y") {
      evt.preventDefault()
      if (handlers.onConfirmHandoff) void handlers.onConfirmHandoff()
      else handlers.onDispatch({ type: "confirm_handoff" })
      return true
    }
    if (isEscape || name === "n" || name === "q") {
      evt.preventDefault()
      handlers.onDispatch({ type: "cancel_handoff" })
      return true
    }
    return false
  }

  if (state.inspectingAgentId) {
    if (isEscape || isEnter || name === "q") {
      evt.preventDefault()
      handlers.onDispatch({ type: "close_inspect" })
      return true
    }
    if (name === "h") {
      evt.preventDefault()
      handlers.onDispatch({ type: "close_inspect" })
      handlers.onDispatch({ type: "open_handoff" })
      return true
    }
    if (name === "x") {
      evt.preventDefault()
      handlers.onDispatch({ type: "close_inspect" })
      if (handlers.onPauseOrCancel) void handlers.onPauseOrCancel()
      else handlers.onDispatch({ type: "pause_agent" })
      return true
    }
    return false
  }

  if (isEscape || name === "q") {
    evt.preventDefault()
    handlers.onClose?.()
    return true
  }
  if (name === "1" || seq === "1") {
    evt.preventDefault()
    handlers.onDispatch({ type: "select_tab", tab: "agents" })
    return true
  }
  if (name === "2" || seq === "2") {
    evt.preventDefault()
    handlers.onDispatch({ type: "select_tab", tab: "timeline" })
    return true
  }
  if (name === "3" || seq === "3") {
    evt.preventDefault()
    handlers.onDispatch({ type: "select_tab", tab: "actions" })
    return true
  }
  if (name === "4" || seq === "4") {
    evt.preventDefault()
    handlers.onDispatch({ type: "select_tab", tab: "harnesses" })
    return true
  }
  if (name === "j" || name === "down") {
    evt.preventDefault()
    handlers.onDispatch({ type: "move_cursor", delta: 1 })
    return true
  }
  if (name === "k" || name === "up") {
    evt.preventDefault()
    handlers.onDispatch({ type: "move_cursor", delta: -1 })
    return true
  }
  if ((name === "a" && evt.shift) || seq === "A" || name === "A") {
    evt.preventDefault()
    if (handlers.onPermissionDecision) void handlers.onPermissionDecision("allow_always")
    else handlers.onDispatch({ type: "resolve_permission", decision: "allow_always" })
    return true
  }
  if (name === "a" || seq === "a") {
    evt.preventDefault()
    if (handlers.onPermissionDecision) void handlers.onPermissionDecision("allow_once")
    else handlers.onDispatch({ type: "resolve_permission", decision: "allow_once" })
    return true
  }
  if (name === "d" || seq === "d") {
    evt.preventDefault()
    if (handlers.onPermissionDecision) void handlers.onPermissionDecision("deny")
    else handlers.onDispatch({ type: "resolve_permission", decision: "deny" })
    return true
  }
  if (name === "y" || seq === "y") {
    evt.preventDefault()
    void handlers.onRunTests?.()
    return true
  }
  if (name === "h" || seq === "h") {
    evt.preventDefault()
    handlers.onDispatch({ type: "open_handoff" })
    return true
  }
  if (name === "p" || seq === "p" || name === "/" || seq === "/") {
    evt.preventDefault()
    handlers.onDispatch({ type: "open_prompt" })
    return true
  }
  if (name === "x" || seq === "x") {
    evt.preventDefault()
    if (handlers.onPauseOrCancel) void handlers.onPauseOrCancel()
    else handlers.onDispatch({ type: "pause_agent" })
    return true
  }
  if (isEnter) {
    evt.preventDefault()
    if (state.activeTab === "agents") {
      handlers.onDispatch({ type: "open_inspect" })
    } else if (state.activeTab === "actions") {
      const open = state.actions.filter((item) => !item.resolved)
      const selected = open[state.selectedIndices.actions]
      if (selected?.primaryKey === "a") {
        if (handlers.onPermissionDecision) void handlers.onPermissionDecision("allow_once")
        else handlers.onDispatch({ type: "resolve_permission", actionId: selected.id, decision: "allow_once" })
      } else if (selected?.primaryKey === "y") {
        void handlers.onRunTests?.()
      } else if (selected?.primaryKey === "p") {
        handlers.onDispatch({ type: "open_prompt" })
      }
    }
    return true
  }
  return false
}

export function CockpitView(props: CockpitViewProps) {
  const colors = createMemo(() => resolveSubstrateColors(props.context))
  const renderer = useRenderer()
  let rootBox: BoxRenderable | undefined

  const isRouteActive = (): boolean => {
    if (props.isActive) return props.isActive()
    const current = props.context?.ui?.router?.current?.()
    return current ? isCockpitRouteActive(current) : true
  }

  onMount(() => {
    if (isRouteActive()) rootBox?.focus()
  })

  const hasHostKeymap = typeof props.context?.keymap?.layer === "function"
  const keymapHandlers = buildCockpitKeymapHandlers(() => props.state(), props)

  if (hasHostKeymap) {
    props.context!.keymap.layer(() =>
      createCockpitKeymapLayer({
        enabled: isRouteActive,
        target: () => rootBox,
        promptActive: () => props.state().promptMode,
        overlayOpen: () => Boolean(props.state().handoffDraft || props.state().inspectingAgentId),
        handoffOpen: () => Boolean(props.state().handoffDraft),
        handlers: keymapHandlers,
      }),
    )
  }

  useKeyboard((evt) => {
    if (!isRouteActive()) return
    const focused = renderer.currentFocusedRenderable
    if (focused && !isInsideRoot(focused, rootBox)) return
    const st = props.state()
    if (hasHostKeymap) {
      if (!st.promptMode) return
      handleCockpitPromptKeyboardEvent(evt, st, props)
      return
    }
    handleCockpitKeyboardEvent(evt, st, props)
  })

  const openActionsCount = createMemo(
    () => props.state().actions.filter((item) => !item.resolved).length,
  )

  const agentsList = createMemo(() => props.snapshot()?.agents ?? props.state().agents)
  const inspectedAgent = createMemo(() => {
    const id = props.state().inspectingAgentId
    return id ? agentsList().find((a) => a.id === id) ?? null : null
  })
  const clarifyHint = createMemo(() => resolveClarifyHint(props.state()))

  return (
    <box
      ref={(el: BoxRenderable) => {
        rootBox = el
      }}
      focusable={true}
      width="100%"
      height="100%"
      flexDirection="column"
      paddingLeft={1}
      paddingRight={1}
    >
      <box
        flexShrink={0}
        flexDirection="column"
        border={["left"]}
        customBorderChars={SPLIT_BORDER_CHARS}
        borderColor={colors().primary}
        backgroundColor={colors().raisedBg}
        paddingLeft={1}
        paddingRight={1}
      >
        <box flexDirection="row" justifyContent="space-between" gap={2} minWidth={0}>
          <text fg={colors().primary} wrapMode="none" flexShrink={0}>
            <b>HIVEMIND COORDINATION COCKPIT</b>
          </text>
          <text
            fg={props.state().checksFresh ? colors().success : colors().warning}
            wrapMode="none"
            flexShrink={0}
          >
            {props.runningCheck?.()
              ? "● Running checks..."
              : props.state().checksFresh
                ? "● Checks passing"
                : "● Checks pending"}
          </text>
        </box>

        <CockpitSidebarRows
          context={props.context}
          snapshot={props.snapshot}
          error={props.error}
        />
      </box>

      <CockpitTabStrip
        colors={colors}
        activeTab={() => props.state().activeTab}
        openActionsCount={openActionsCount}
        harnessCount={() => props.state().harnesses.length}
        onSelectTab={(tab) => props.onDispatch({ type: "select_tab", tab })}
      />

      <Show when={props.error?.()}>
        {(err) => (
          <text fg={colors().error} wrapMode="none" flexShrink={0}>
            {`Error: ${sanitizeHumanText(err())}`}
          </text>
        )}
      </Show>

      <box
        flexGrow={1}
        flexDirection="column"
        minHeight={0}
        border={["left"]}
        customBorderChars={SPLIT_BORDER_CHARS}
        borderColor={colors().border}
        backgroundColor={colors().raisedBg}
        paddingLeft={1}
        paddingRight={1}
      >
        <Show
          when={!props.state().handoffDraft}
          fallback={<HandoffPreviewOverlay colors={colors} packet={() => props.state().handoffDraft} />}
        >
          <Show
            when={!props.state().inspectingAgentId}
            fallback={<AgentInspectOverlay colors={colors} agent={inspectedAgent} />}
          >
            <Show when={props.state().activeTab === "agents"}>
              <AgentsTab
                colors={colors}
                agents={agentsList}
                selectedIndex={() => props.state().selectedIndices.agents}
                onSelectIndex={(idx) =>
                  selectRowIndex(props.state().selectedIndices.agents, idx, props.onDispatch)
                }
              />
            </Show>

            <Show when={props.state().activeTab === "timeline"}>
              <TimelineTab
                colors={colors}
                entries={() => props.state().timeline}
                selectedIndex={() => props.state().selectedIndices.timeline}
                onSelectIndex={(idx) =>
                  selectRowIndex(props.state().selectedIndices.timeline, idx, props.onDispatch)
                }
              />
            </Show>

            <Show when={props.state().activeTab === "actions"}>
              <ActionsTab
                colors={colors}
                actions={() => props.state().actions}
                selectedIndex={() => props.state().selectedIndices.actions}
                runningCheck={() => Boolean(props.runningCheck?.())}
                runningCheckCommand={props.runningCheckCommand}
                lastReceipt={() => props.state().lastReceipt}
                onSelectIndex={(idx) =>
                  selectRowIndex(props.state().selectedIndices.actions, idx, props.onDispatch)
                }
              />
            </Show>

            <Show when={props.state().activeTab === "harnesses"}>
              <HarnessesTab
                colors={colors}
                harnesses={() => props.state().harnesses}
                selectedIndex={() => props.state().selectedIndices.harnesses}
                onSelectIndex={(idx) =>
                  selectRowIndex(props.state().selectedIndices.harnesses, idx, props.onDispatch)
                }
              />
            </Show>
          </Show>
        </Show>
      </box>

      <box flexDirection="column" flexShrink={0}>
        <Show
          when={props.state().promptMode}
          fallback={
            <text fg={colors().textBase} wrapMode="none">
              {`[/] ${sanitizeHumanText(props.state().lastNotice)}`}
            </text>
          }
        >
          <text fg={colors().primary} wrapMode="none">
            <b>{`Prompt> ${props.state().promptBuffer}_`}</b>
            <span style={{ fg: colors().textMuted }}>{"  ([Enter] send · [Esc] cancel)"}</span>
          </text>
        </Show>

        <Show when={!props.state().promptMode && clarifyHint()}>
          {(hint) => (
            <text fg={colors().warning} wrapMode="none">
              {hint()}
            </text>
          )}
        </Show>

        <text fg={colors().textMuted} wrapMode="none">
          1-4 tabs · j/k move · Enter inspect · a/A/d allow · y tests · h handoff · p,/ ask · x stop · Esc
        </text>

        <SubstrateStatusPill
          context={props.context}
          snapshot={props.snapshot}
          loading={props.loading}
          error={props.error}
          runningCheck={props.runningCheck}
        />
      </box>
    </box>
  )
}
