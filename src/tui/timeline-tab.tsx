/** @jsxImportSource @opentui/solid */
import { For, Show, createMemo } from "solid-js"
import type { PlainTimelineEntry, PlainTimelineEntryKind } from "../rpc.ts"
import { type SubstrateThemeColors, padRight, sanitizeHumanText, sliceVisibleWindow } from "./status.tsx"

export interface TimelineTabProps {
  readonly colors: () => SubstrateThemeColors
  readonly entries: () => readonly PlainTimelineEntry[]
  readonly selectedIndex: () => number
  readonly onSelectIndex?: (index: number) => void
  readonly compact?: boolean
}

function badgeForKind(kind: PlainTimelineEntryKind): string {
  switch (kind) {
    case "goal":
      return "[GOAL]"
    case "delegation":
      return "[WORK]"
    case "verified":
      return "[PASS]"
    case "warning":
      return "[WARN]"
    case "handoff":
      return "[HANDOFF]"
    case "user":
      return "[YOU]"
  }
}

function colorForKind(kind: PlainTimelineEntryKind, colors: SubstrateThemeColors): string {
  switch (kind) {
    case "verified":
    case "user":
      return colors.success
    case "warning":
      return colors.warning
    case "goal":
    case "handoff":
      return colors.primary
    case "delegation":
      return colors.textBase
  }
}

export function TimelineTab(props: TimelineTabProps) {
  const maxVisibleRows = () => (props.compact ? 6 : 10)

  const windowSlice = createMemo(() => sliceVisibleWindow(props.entries(), props.selectedIndex(), maxVisibleRows()))

  return (
    <box flexDirection="column" flexGrow={1} minHeight={0}>
      <text fg={props.colors().textMuted} wrapMode="none">
        {`Trajectory Milestones (${props.entries().length} events · newest at bottom)`}
      </text>

      <Show
        when={props.entries().length > 0}
        fallback={
          <text fg={props.colors().textMuted} wrapMode="none">
            No timeline milestones recorded yet.
          </text>
        }
      >
        <For each={windowSlice().items}>
          {(entry, offset) => {
            const absIdx = () => windowSlice().start + offset()
            const isSelected = () => absIdx() === windowSlice().selected
            const badge = () => padRight(badgeForKind(entry.kind), 9)
            const actor = () => padRight(sanitizeHumanText(entry.actor, "Agent"), 12)
            const time = () => padRight(sanitizeHumanText(entry.time, "--:--"), 5)
            const summary = () => sanitizeHumanText(entry.summary)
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
                <text fg={props.colors().textMuted} wrapMode="none" flexShrink={0}>
                  {time()}
                </text>
                <text fg={colorForKind(entry.kind, props.colors())} wrapMode="none" flexShrink={0}>
                  {badge()}
                </text>
                <text
                  fg={isSelected() ? props.colors().textBase : props.colors().textMuted}
                  wrapMode="none"
                  flexShrink={0}
                >
                  {actor()}
                </text>
                <text
                  fg={isSelected() ? props.colors().textBase : props.colors().textMuted}
                  wrapMode="none"
                  flexGrow={1}
                  flexShrink={1}
                  minWidth={0}
                >
                  {summary()}
                </text>
              </box>
            )
          }}
        </For>

        <Show when={windowSlice().selectedItem}>
          {(sel) => (
            <box flexDirection="column" paddingTop={1} flexShrink={0}>
              <text fg={props.colors().textBase} wrapMode="none">
                {`${sanitizeHumanText(sel().actor)}: ${sanitizeHumanText(sel().summary)}`}
              </text>
              <Show when={Boolean(sel().detail)}>
                <text fg={props.colors().textMuted} wrapMode="none">
                  {`Detail: ${sanitizeHumanText(sel().detail)}`}
                </text>
              </Show>
            </box>
          )}
        </Show>
      </Show>
    </box>
  )
}
