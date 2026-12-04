/** @jsxImportSource @opentui/solid */
import { For, Show, createMemo } from "solid-js"
import type { AgentRunSummary } from "../rpc.ts"
import { type SubstrateThemeColors, padRight, sanitizeHumanText, sliceVisibleWindow } from "./status.tsx"

export interface AgentsTabProps {
  readonly colors: () => SubstrateThemeColors
  readonly agents: () => readonly AgentRunSummary[]
  readonly selectedIndex: () => number
  readonly onSelectIndex?: (index: number) => void
  readonly compact?: boolean
}

function statusColorFor(agent: AgentRunSummary, colors: SubstrateThemeColors): string {
  if (agent.status === "Verified pass") return colors.success
  if (agent.status.startsWith("Claimed done") || agent.status === "Blocked") return colors.error
  if (agent.status === "Waiting for you") return colors.warning
  if (agent.status === "Working") return colors.primary
  return colors.textMuted
}

export function AgentsTab(props: AgentsTabProps) {
  const maxVisibleRows = () => (props.compact ? 4 : 7)

  const windowSlice = createMemo(() => sliceVisibleWindow(props.agents(), props.selectedIndex(), maxVisibleRows()))

  return (
    <box flexDirection="column" flexGrow={1} minHeight={0}>
      <Show
        when={props.agents().length > 0}
        fallback={
          <text fg={props.colors().textMuted} wrapMode="none">
            No active agents in this workspace yet. Press [p] or [/] to start steering.
          </text>
        }
      >
        <box flexDirection="row" gap={1} minWidth={0}>
          <text fg={props.colors().textMuted} wrapMode="none" flexShrink={0}>
            {`  ${padRight("Agent", 12)} ${padRight("Harness", 14)} ${padRight("Status", 37)}`}
          </text>
          <text fg={props.colors().textMuted} wrapMode="none" flexGrow={1} flexShrink={1} minWidth={0}>
            Changed Files
          </text>
        </box>

        <For each={windowSlice().items}>
          {(agent, offset) => {
            const absIdx = () => windowSlice().start + offset()
            const isSelected = () => absIdx() === windowSlice().selected
            const name = () => sanitizeHumanText(agent.name, "Agent")
            const harness = () => sanitizeHumanText(agent.harnessLabel, "Harness")
            const status = () => sanitizeHumanText(agent.status, "Working")
            const files = () => sanitizeHumanText(agent.changedFilesSummary, "0 files changed")
            return (
              <box
                flexDirection="row"
                gap={1}
                minWidth={0}
                backgroundColor={isSelected() ? props.colors().focusBg : undefined}
                onMouseUp={() => props.onSelectIndex?.(absIdx())}
              >
                <text
                  fg={isSelected() ? props.colors().primary : props.colors().textMuted}
                  wrapMode="none"
                  flexShrink={0}
                >
                  {isSelected() ? ">" : " "}
                </text>
                <text
                  fg={isSelected() ? props.colors().textBase : props.colors().textMuted}
                  wrapMode="none"
                  flexShrink={0}
                >
                  {`${padRight(name(), 12)} ${padRight(harness(), 14)}`}
                </text>
                <text
                  fg={statusColorFor(agent, props.colors())}
                  wrapMode="none"
                  flexShrink={0}
                >
                  {padRight(status(), 37)}
                </text>
                <text
                  fg={isSelected() ? props.colors().textBase : props.colors().textMuted}
                  wrapMode="none"
                  flexGrow={1}
                  flexShrink={1}
                  minWidth={0}
                >
                  {files()}
                </text>
              </box>
            )
          }}
        </For>

        <Show when={windowSlice().selectedItem}>
          {(sel) => (
            <box flexDirection="column" paddingTop={1} flexShrink={0}>
              <box flexDirection="row" gap={1} minWidth={0}>
                <text fg={props.colors().primary} wrapMode="none" flexShrink={0}>
                  <b>Selected:</b>
                </text>
                <text fg={props.colors().textBase} wrapMode="none" flexGrow={1} flexShrink={1} minWidth={0}>
                  {`${sanitizeHumanText(sel().name)} (${sanitizeHumanText(sel().role)} · ${sanitizeHumanText(sel().harnessLabel)}) — ${sanitizeHumanText(sel().lastUpdated, "just now")}`}
                </text>
              </box>
              <box flexDirection="row" gap={1} minWidth={0}>
                <text fg={props.colors().textMuted} wrapMode="none" flexShrink={0}>
                  Task:
                </text>
                <text fg={props.colors().textBase} wrapMode="none" flexGrow={1} flexShrink={1} minWidth={0}>
                  {sanitizeHumanText(sel().currentTask, "Standing by")}
                </text>
              </box>
              <box flexDirection="row" gap={1} minWidth={0}>
                <text fg={props.colors().textMuted} wrapMode="none" flexShrink={0}>
                  Outcome:
                </text>
                <text
                  fg={statusColorFor(sel(), props.colors())}
                  wrapMode="none"
                  flexGrow={1}
                  flexShrink={1}
                  minWidth={0}
                >
                  {sanitizeHumanText(
                    sel().blocker ? `${sel().latestCheck} — ${sel().blocker}` : sel().latestCheck,
                    "No check recorded yet",
                  )}
                </text>
              </box>
              <Show when={!props.compact}>
                <text fg={props.colors().textMuted} wrapMode="none">
                  Actions: [Enter] inspect · [p] steer · [h] handoff · [x] pause
                </text>
              </Show>
            </box>
          )}
        </Show>
      </Show>
    </box>
  )
}

export interface AgentInspectOverlayProps {
  readonly colors: () => SubstrateThemeColors
  readonly agent: () => AgentRunSummary | null
}

export function AgentInspectOverlay(props: AgentInspectOverlayProps) {
  return (
    <Show when={props.agent()}>
      {(sel) => (
        <box flexDirection="column" flexGrow={1} minHeight={0}>
          <text fg={props.colors().primary} wrapMode="none">
            <b>{`Inspect Agent: ${sanitizeHumanText(sel().name)} (${sanitizeHumanText(sel().harnessLabel)})`}</b>
          </text>
          <text fg={props.colors().textBase} wrapMode="none">
            {`Role:          ${sanitizeHumanText(sel().role)}`}
          </text>
          <text fg={statusColorFor(sel(), props.colors())} wrapMode="none">
            {`Status:        ${sanitizeHumanText(sel().status)}`}
          </text>
          <text fg={props.colors().textBase} wrapMode="none">
            {`Current Task:  ${sanitizeHumanText(sel().currentTask)}`}
          </text>
          <text fg={props.colors().textBase} wrapMode="none">
            {`Latest Check:  ${sanitizeHumanText(sel().latestCheck)}`}
          </text>
          <text fg={props.colors().textBase} wrapMode="none">
            {`Changed Files: ${
              sel().changedPaths.length > 0
                ? sel().changedPaths.map((p) => sanitizeHumanText(p)).join(", ")
                : sanitizeHumanText(sel().changedFilesSummary, "None")
            }`}
          </text>
          <Show when={Boolean(sel().blocker)}>
            <text fg={props.colors().error} wrapMode="none">
              {`Blocker:       ${sanitizeHumanText(sel().blocker)}`}
            </text>
          </Show>
          <box paddingTop={1}>
            <text fg={props.colors().textMuted} wrapMode="none">
              [h] Stage handoff · [x] Pause agent · [Enter/Esc] Close inspect
            </text>
          </box>
        </box>
      )}
    </Show>
  )
}
