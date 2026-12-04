/** @jsxImportSource @opentui/solid */
import { For, Show, createMemo } from "solid-js"
import type { RegistryHarnessEntry } from "../rpc.ts"
import { type SubstrateThemeColors, padRight, sanitizeHumanText, sliceVisibleWindow } from "./status.tsx"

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

export function HarnessesTab(props: HarnessesTabProps) {
  const maxVisibleRows = () => (props.compact ? 4 : 7)

  const windowSlice = createMemo(() => sliceVisibleWindow(props.harnesses(), props.selectedIndex(), maxVisibleRows()))

  return (
    <box flexDirection="column" flexGrow={1} minHeight={0}>
      <text fg={props.colors().textMuted} wrapMode="none">
        {`ACP Harness Catalog (${props.harnesses().length} harnesses · protocol matrix probe & integrity verdicts)`}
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
                  {`Protocol: ACP v${sel().protocolVersion} (${sel().protocolProbeLabel}) · Integrity: ${sel().integrityVerdict} · Auth: ${sel().authModes.join(", ") || "none"} · [h] stage handoff`}
                </text>
              </Show>
            </box>
          )}
        </Show>
      </Show>
    </box>
  )
}
