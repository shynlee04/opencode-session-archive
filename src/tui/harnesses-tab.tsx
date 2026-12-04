/** @jsxImportSource @opentui/solid */
import { For, Show, createMemo } from "solid-js"
import type { RegistryHarnessEntry } from "../rpc.ts"
import { type SubstrateThemeColors, fitLine, padRight, sanitizeHumanText, sliceVisibleWindow } from "./status.tsx"

const MAX_DETAIL_ROW_CHARS = 78

export interface HarnessesTabProps {
  readonly colors: () => SubstrateThemeColors
  readonly harnesses: () => readonly RegistryHarnessEntry[]
  readonly selectedIndex: () => number
  readonly onSelectIndex?: (index: number) => void
  readonly compact?: boolean
}

function readinessColorFor(entry: RegistryHarnessEntry, colors: SubstrateThemeColors): string {
  if (entry.quarantined || entry.readiness === "Quarantined") return colors.error
  if (entry.readiness === "Ready") return colors.success
  if (entry.readiness === "Auth required") return colors.warning
  return colors.textMuted
}

function integrityColorFor(entry: RegistryHarnessEntry, colors: SubstrateThemeColors): string {
  if (entry.integrityVerdict === "sha256-verified") return colors.success
  if (entry.integrityVerdict === "local-override") return colors.primary
  return colors.warning
}

function formatProtocolIntegrityRow(entry: RegistryHarnessEntry): string {
  const probe = entry.protocolProbeLabel === "v1-verified" ? "v1-verified; v1 probe only" : "unprobed"
  return fitLine(`Protocol: ACP v${entry.protocolVersion} (${probe}) · Integrity: ${entry.integrityVerdict}`, MAX_DETAIL_ROW_CHARS)
}

function formatAuthHandoffRow(entry: RegistryHarnessEntry): string {
  const isQuarantined = entry.quarantined || entry.readiness === "Quarantined"
  const handoffHint = isQuarantined ? "[h] Handoff refused (Quarantined)" : "[h] Handoff"
  const prefix = "Auth: "
  const separator = " · "
  const maxAuthWidth = Math.max(4, MAX_DETAIL_ROW_CHARS - prefix.length - separator.length - handoffHint.length)
  const authText = fitLine(sanitizeHumanText(entry.authModes.join(", "), "none"), maxAuthWidth)
  return `${prefix}${authText}${separator}${handoffHint}`
}

export function HarnessesTab(props: HarnessesTabProps) {
  const maxVisibleRows = () => (props.compact ? 4 : 7)

  const windowSlice = createMemo(() => sliceVisibleWindow(props.harnesses(), props.selectedIndex(), maxVisibleRows()))
  const catalogCounts = createMemo(() => {
    const list = props.harnesses()
    const ready = list.filter((e) => !e.quarantined && e.readiness === "Ready").length
    const v1Verified = list.filter((e) => e.protocolProbeLabel === "v1-verified").length
    const quarantined = list.filter((e) => e.quarantined || e.readiness === "Quarantined").length
    return { total: list.length, ready, v1Verified, quarantined }
  })

  return (
    <box flexDirection="column" flexGrow={1} minHeight={0}>
      <text fg={props.colors().textMuted} wrapMode="none">
        {`ACP Harness Catalog (${catalogCounts().total} harnesses · ${catalogCounts().ready} ready · ${catalogCounts().v1Verified} v1-verified · ${catalogCounts().quarantined} quarantined)`}
      </text>

      <Show
        when={props.harnesses().length > 0}
        fallback={
          <text fg={props.colors().textMuted} wrapMode="none">
            No ACP harnesses registered yet.
          </text>
        }
      >
        <box flexDirection="row" gap={1} minWidth={0}>
          <text fg={props.colors().textMuted} wrapMode="none" flexShrink={0}>
            {`  ${padRight("Harness", 14)} ${padRight("Ver", 8)} ${padRight("Proto", 11)} ${padRight("Integrity", 17)} ${padRight("Status", 15)}`}
          </text>
          <text fg={props.colors().textMuted} wrapMode="none" flexGrow={1} flexShrink={1} minWidth={0}>
            Local CLI
          </text>
        </box>

        <For each={windowSlice().items}>
          {(entry, offset) => {
            const absIdx = () => windowSlice().start + offset()
            const isSelected = () => absIdx() === windowSlice().selected
            const localCli = () =>
              entry.localCliPath
                ? `local (${sanitizeHumanText(entry.localCliVersion, "ok")})`
                : "not on PATH"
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
                  {`${padRight(sanitizeHumanText(entry.name), 14)} ${padRight(sanitizeHumanText(entry.registryVersion), 8)}`}
                </text>
                <text fg={props.colors().primary} wrapMode="none" flexShrink={0}>
                  {padRight(entry.protocolProbeLabel, 11)}
                </text>
                <text fg={integrityColorFor(entry, props.colors())} wrapMode="none" flexShrink={0}>
                  {padRight(entry.integrityVerdict, 17)}
                </text>
                <text fg={readinessColorFor(entry, props.colors())} wrapMode="none" flexShrink={0}>
                  {padRight(entry.readiness, 15)}
                </text>
                <text
                  fg={props.colors().textMuted}
                  wrapMode="none"
                  flexGrow={1}
                  flexShrink={1}
                  minWidth={0}
                >
                  {localCli()}
                </text>
              </box>
            )
          }}
        </For>

        <Show when={windowSlice().selectedItem}>
          {(sel) => (
            <box flexDirection="column" paddingTop={1} flexShrink={0}>
              <text fg={props.colors().textBase} wrapMode="none">
                {`Install: ${sel().distributionKind} -> ${sanitizeHumanText(sel().installCommand)}${sel().quarantined ? " [Quarantined]" : ""}`}
              </text>
              <text fg={props.colors().primary} wrapMode="none">
                {`Policy:  ${sanitizeHumanText(sel().hostOverrideNote, "Standard ACP Registry launch & dialect baseline")}`}
              </text>
              <Show when={sel().quarantined && Boolean(sel().quarantineReason)}>
                <text fg={props.colors().error} wrapMode="none">
                  {`Quarantine: ${sanitizeHumanText(sel().quarantineReason)}`}
                </text>
              </Show>
              <Show when={!props.compact}>
                <text fg={props.colors().textMuted} wrapMode="none">
                  {formatProtocolIntegrityRow(sel())}
                </text>
                <text fg={props.colors().textMuted} wrapMode="none">
                  {formatAuthHandoffRow(sel())}
                </text>
              </Show>
            </box>
          )}
        </Show>
      </Show>
    </box>
  )
}
