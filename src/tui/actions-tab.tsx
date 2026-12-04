/** @jsxImportSource @opentui/solid */
import { For, Show, createMemo } from "solid-js"
import type { CockpitActionItem, VerificationReceiptRecord } from "../rpc.ts"
import { type SubstrateThemeColors, padRight, sanitizeHumanText, sliceVisibleWindow } from "./status.tsx"

export interface ActionsTabProps {
  readonly colors: () => SubstrateThemeColors
  readonly actions: () => readonly CockpitActionItem[]
  readonly selectedIndex: () => number
  readonly runningCheck: () => boolean
  readonly runningCheckCommand?: () => string | null
  readonly lastReceipt: () => VerificationReceiptRecord | null
  readonly onSelectIndex?: (index: number) => void
  readonly compact?: boolean
}

export function ActionsTab(props: ActionsTabProps) {
  const openItems = createMemo(() => props.actions().filter((item) => !item.resolved))
  const resolvedItems = createMemo(() => props.actions().filter((item) => item.resolved))

  const maxOpenVisible = () => (props.compact ? 2 : 4)
  const windowSlice = createMemo(() => sliceVisibleWindow(openItems(), props.selectedIndex(), maxOpenVisible()))

  const failureExcerpt = createMemo(() => {
    const receipt = props.lastReceipt()
    if (!receipt || receipt.outcome === "pass") return null
    const rawExcerpt = receipt.stderrExcerpt || receipt.stdoutExcerpt
    const detail = sanitizeHumanText(rawExcerpt, "")
    const label =
      receipt.outcome === "cancelled"
        ? "Check cancelled by operator"
        : receipt.outcome === "timeout"
          ? `Check timed out after ${receipt.durationMs}ms`
          : `Check failed (exit ${receipt.exitCode ?? 1})`
    return {
      label,
      command: sanitizeHumanText(receipt.command),
      detail,
    }
  })

  return (
    <box flexDirection="column" flexGrow={1} minHeight={0}>
      <box flexDirection="row" justifyContent="space-between" gap={2} minWidth={0}>
        <text fg={props.colors().textMuted} wrapMode="none" flexShrink={0}>
          {`Action Inbox (${openItems().length} open · ${resolvedItems().length} completed)`}
        </text>
        <Show when={props.runningCheck()}>
          <text fg={props.colors().primary} wrapMode="none" flexShrink={0}>
            {`Running checks${props.runningCheckCommand?.() ? `: ${sanitizeHumanText(props.runningCheckCommand?.())}` : "..."} · [x] Cancel`}
          </text>
        </Show>
      </box>

      <Show
        when={openItems().length > 0}
        fallback={
          <text fg={props.colors().success} wrapMode="none">
            All pending approvals and workflow nudges are resolved.
          </text>
        }
      >
        <For each={windowSlice().items}>
          {(item, offset) => {
            const absIdx = () => windowSlice().start + offset()
            const isSelected = () => absIdx() === windowSlice().selected
            const tag = () => (item.kind === "permission" ? "[APPROVAL]" : padRight("[NUDGE]", 10))
            const tagColor = () => (item.kind === "permission" ? props.colors().warning : props.colors().primary)
            const hint = () =>
              item.kind === "permission"
                ? "[a] Approve once  [A] Always  [d] Deny"
                : sanitizeHumanText(item.hint, "[y] Run impacted tests  [x] Cancel")
            return (
              <box
                flexDirection="column"
                backgroundColor={isSelected() ? props.colors().focusBg : undefined}
                onMouseUp={() => props.onSelectIndex?.(absIdx())}
              >
                <box flexDirection="row" gap={1} minWidth={0}>
                  <text
                    fg={isSelected() ? props.colors().primary : props.colors().textMuted}
                    wrapMode="none"
                    flexShrink={0}
                  >
                    {isSelected() ? ">" : " "}
                  </text>
                  <text fg={tagColor()} wrapMode="none" flexShrink={0}>
                    <b>{tag()}</b>
                  </text>
                  <text
                    fg={props.colors().textBase}
                    wrapMode="none"
                    flexGrow={1}
                    flexShrink={1}
                    minWidth={0}
                  >
                    {sanitizeHumanText(item.title)}
                  </text>
                </box>
                <box flexDirection="row" gap={2} paddingLeft={3} minWidth={0}>
                  <text fg={props.colors().textMuted} wrapMode="none" flexGrow={1} flexShrink={1} minWidth={0}>
                    {sanitizeHumanText(item.detail)}
                  </text>
                  <text fg={props.colors().primary} wrapMode="none" flexShrink={0}>
                    {hint()}
                  </text>
                </box>
              </box>
            )
          }}
        </For>
      </Show>

      <Show when={failureExcerpt()}>
        {(failure) => (
          <box flexDirection="column" paddingTop={1} flexShrink={0}>
            <text fg={props.colors().error} wrapMode="none">
              <b>{`${failure().label}: ${failure().command}`}</b>
            </text>
            <Show when={failure().detail.length > 0}>
              <text fg={props.colors().textMuted} wrapMode="none">
                {`Output: ${failure().detail}`}
              </text>
            </Show>
          </box>
        )}
      </Show>

      <Show when={resolvedItems().length > 0 && !props.compact}>
        <box flexDirection="column" paddingTop={1} flexShrink={0}>
          <text fg={props.colors().textMuted} wrapMode="none">
            Recently Completed:
          </text>
          <For each={resolvedItems().slice(-2)}>
            {(item) => (
              <text fg={props.colors().success} wrapMode="none">
                {`  ✓ ${sanitizeHumanText(item.title)} -> ${sanitizeHumanText(item.resolution, "Done")}`}
              </text>
            )}
          </For>
        </box>
      </Show>
    </box>
  )
}
