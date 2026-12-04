/** @jsxImportSource @opentui/solid */
import type { Plugin } from "@opencode/plugin/tui"
import type { BoxRenderable } from "@opentui/core"
import { useKeyboard, useRenderer } from "@opentui/solid"
import { type JSX, Show, createEffect, createMemo, onCleanup } from "solid-js"
import type { CockpitControllerState } from "../control/cockpit-state.ts"
import type { CockpitSnapshot } from "../rpc.ts"
import { ActionsTab } from "./actions-tab.tsx"
import { AgentInspectOverlay, AgentsTab } from "./agents-tab.tsx"
import {
  HandoffPreviewOverlay,
  handleCockpitKeyboardEvent,
  handleCockpitPromptKeyboardEvent,
} from "./cockpit-view.tsx"
import {
  type CockpitActionHandlers,
  buildCockpitKeymapHandlers,
  createCockpitKeymapLayer,
} from "./commands.tsx"
import { HarnessesTab } from "./harnesses-tab.tsx"
import {
  CockpitTabStrip,
  SPLIT_BORDER_CHARS,
  isInsideRoot,
  isPanelHostFocus,
  resolveClarifyHint,
  resolveSubstrateColors,
  sanitizeHumanText,
  selectRowIndex,
} from "./status.tsx"
import { TimelineTab } from "./timeline-tab.tsx"

export interface SubstratePanelProps extends CockpitActionHandlers {
  readonly context?: Pick<Plugin.Context, "theme" | "keymap">
  readonly focused?: boolean | (() => boolean)
  readonly sessionID?: () => string | undefined
  readonly onSessionID?: (sessionID: string | undefined) => void
  readonly state: () => CockpitControllerState
  readonly snapshot: () => CockpitSnapshot | null
  readonly loading?: () => boolean
  readonly error?: () => string | null
  readonly runningCheck?: () => boolean
  readonly runningCheckCommand?: () => string | null
  readonly onOpenFullScreen?: () => void
}

export function SubstratePanel(props: SubstratePanelProps) {
  const colors = createMemo(() => resolveSubstrateColors(props.context))
  const renderer = useRenderer()
  let panelBox: BoxRenderable | undefined

  const isFocused = (): boolean => {
    const raw = typeof props.focused === "function" ? props.focused() : props.focused
    return raw !== false
  }

  createEffect(() => {
    props.onSessionID?.(props.sessionID?.())
  })
  onCleanup(() => {
    props.onSessionID?.(undefined)
  })

  const hasHostKeymap = typeof props.context?.keymap?.layer === "function"
  const keymapHandlers = buildCockpitKeymapHandlers(() => props.state(), props)

  if (hasHostKeymap) {
    props.context!.keymap.layer(() =>
      createCockpitKeymapLayer({
        enabled: isFocused,
        promptActive: () => props.state().promptMode,
        overlayOpen: () => Boolean(props.state().handoffDraft || props.state().inspectingAgentId),
        handoffOpen: () => Boolean(props.state().handoffDraft),
        handlers: keymapHandlers,
      }),
    )
  }

  useKeyboard((evt) => {
    if (!isFocused()) return
    const focused = renderer.currentFocusedRenderable
    if (focused && !isInsideRoot(focused, panelBox) && !isPanelHostFocus(focused, panelBox)) return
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
        panelBox = el
      }}
      focusable={true}
      flexDirection="column"
      border={["left"]}
      customBorderChars={SPLIT_BORDER_CHARS}
      borderColor={isFocused() ? colors().primary : colors().border}
      backgroundColor={colors().raisedBg}
      paddingLeft={1}
      paddingRight={1}
    >
      <box flexDirection="row" justifyContent="space-between" gap={2} minWidth={0}>
        <text fg={colors().primary} wrapMode="none" flexShrink={0}>
          <b>Hivemind Coordination Panel</b>
        </text>
        <text fg={colors().textMuted} wrapMode="none" flexShrink={0}>
          [1-4] Tabs · [a/A/d] Allow · [y] Tests · [p] Ask
        </text>
      </box>

      <CockpitTabStrip
        colors={colors}
        activeTab={() => props.state().activeTab}
        openActionsCount={openActionsCount}
        harnessCount={() => props.state().harnesses.length}
        onSelectTab={(tab) => props.onDispatch({ type: "select_tab", tab })}
        compact={true}
      />

      <Show when={props.error?.()}>
        {(err) => (
          <text fg={colors().error} wrapMode="none">
            {`Error: ${sanitizeHumanText(err())}`}
          </text>
        )}
      </Show>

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
              compact={true}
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
              compact={true}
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
              compact={true}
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
              compact={true}
            />
          </Show>
        </Show>
      </Show>

      <Show
        when={props.state().promptMode}
        fallback={
          <text fg={colors().textMuted} wrapMode="none">
            {`[/] ${sanitizeHumanText(props.state().lastNotice)}`}
          </text>
        }
      >
        <text fg={colors().primary} wrapMode="none">
          <b>{`Prompt> ${props.state().promptBuffer}_`}</b>
        </text>
      </Show>

      <Show when={!props.state().promptMode && clarifyHint()}>
        {(hint) => (
          <text fg={colors().warning} wrapMode="none">
            {hint()}
          </text>
        )}
      </Show>
    </box>
  )
}

export function renderSubstrateSlotHarness(slots: {
  readonly statusRender: () => JSX.Element
  readonly sidebarRender: () => JSX.Element
  readonly panelRender: () => JSX.Element
}): JSX.Element {
  return (
    <box flexDirection="column">
      {slots.statusRender()}
      {slots.sidebarRender()}
      {slots.panelRender()}
    </box>
  )
}
