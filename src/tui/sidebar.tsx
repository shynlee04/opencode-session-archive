/** @jsxImportSource @opentui/solid */
import type { Plugin } from "@opencode/plugin/tui"
import { Show, createMemo, createSignal } from "solid-js"
import type { AgentRunSummary, CockpitSnapshot } from "../rpc.ts"
import { resolveSubstrateColors, sanitizeHumanText } from "./status.tsx"

export interface CockpitSidebarSummary {
  readonly leadAndHarnesses: string
  readonly currentGoal: string
  readonly attentionNeeded: string
  readonly latestOutcome: string
  readonly attentionSeverity: "ok" | "warning" | "error"
  readonly outcomeSeverity: "ok" | "warning" | "error"
}

function shortAgentTag(agent: AgentRunSummary): string {
  switch (agent.status) {
    case "Working":
      return "working"
    case "Waiting for you":
      return "waiting"
    case "Verified pass":
      return "verified"
    case "Paused":
      return "paused"
    case "Blocked":
      return "blocked"
    default:
      return "check failed"
  }
}

function shortAgentName(name: string): string {
  const clean = sanitizeHumanText(name, "Agent")
  if (clean === "Claude Code") return "Claude"
  if (clean === "Antigravity") return "Agy"
  return clean
}

export function buildSidebarSummary(snapshot: CockpitSnapshot): CockpitSidebarSummary {
  const lead = sanitizeHumanText(snapshot.leadHarness, "OpenCode")
  const delegates = snapshot.agents
    .filter((a) => a.role.toLowerCase() !== "coordinator" && a.role.toLowerCase() !== "lead")
    .slice(0, 3)
    .map((a) => `${shortAgentName(a.name)} (${shortAgentTag(a)})`)
  const leadAndHarnesses =
    delegates.length > 0 ? `Lead: ${lead} · ${delegates.join(", ")}` : `Lead: ${lead}`

  const currentGoal = sanitizeHumanText(
    snapshot.currentGoal,
    "Coordinate active agents and verify changes",
  )

  const openPermissions = snapshot.actions.filter((a) => a.kind === "permission" && !a.resolved).length
  const openNudges = snapshot.actions.filter((a) => a.kind === "nudge" && !a.resolved).length
  const attentionParts: string[] = []
  if (openPermissions > 0) {
    attentionParts.push(`${openPermissions} approval${openPermissions === 1 ? "" : "s"} waiting`)
  }
  if (openNudges > 0) {
    attentionParts.push(`${openNudges} workflow nudge${openNudges === 1 ? "" : "s"}`)
  }
  const attentionNeeded = attentionParts.length > 0 ? attentionParts.join(" · ") : "All clear"
  const attentionSeverity =
    openPermissions > 0 ? "warning" : openNudges > 0 ? "warning" : "ok"

  const latestOutcome = sanitizeHumanText(
    snapshot.latestOutcomeSummary,
    "No verified checks recorded yet",
  )
  const outcomeSeverity =
    latestOutcome.includes("Check failed") ||
    latestOutcome.includes("check failed") ||
    latestOutcome.includes("Blocked")
      ? "error"
      : latestOutcome.includes("Verified pass")
        ? "ok"
        : "warning"

  return {
    leadAndHarnesses,
    currentGoal,
    attentionNeeded,
    latestOutcome,
    attentionSeverity,
    outcomeSeverity,
  }
}

export interface CockpitSidebarRowsProps {
  readonly context?: Pick<Plugin.Context, "theme">
  readonly snapshot: () => CockpitSnapshot | null
  readonly error?: () => string | null
  readonly compact?: boolean
}

export function CockpitSidebarRows(props: CockpitSidebarRowsProps) {
  const colors = createMemo(() => resolveSubstrateColors(props.context))
  const summary = createMemo(() => {
    const snap = props.snapshot()
    return snap ? buildSidebarSummary(snap) : null
  })

  const colorFor = (severity: "ok" | "warning" | "error") => {
    const c = colors()
    if (severity === "error") return c.error
    if (severity === "warning") return c.warning
    return c.success
  }

  return (
    <Show
      when={summary()}
      fallback={
        <text fg={colors().textMuted} wrapMode="none">
          {props.error?.()
            ? `Error: ${sanitizeHumanText(props.error?.(), "Unable to load coordination status")}`
            : "Loading coordination status..."}
        </text>
      }
    >
      {(row) => (
        <box flexDirection="column" flexShrink={0}>
          <box flexDirection="row" gap={1} minWidth={0}>
            <text fg={colors().primary} flexShrink={0} wrapMode="none">
              <b>Lead &amp; Harnesses:</b>
            </text>
            <text fg={colors().textBase} wrapMode="none" flexGrow={1} flexShrink={1} minWidth={0}>
              {row().leadAndHarnesses}
            </text>
          </box>

          <box flexDirection="row" gap={1} minWidth={0}>
            <text fg={colors().primary} flexShrink={0} wrapMode="none">
              <b>Current Goal:</b>
            </text>
            <text fg={colors().textBase} wrapMode="none" flexGrow={1} flexShrink={1} minWidth={0}>
              {row().currentGoal}
            </text>
          </box>

          <box flexDirection="row" gap={1} minWidth={0}>
            <text fg={colors().primary} flexShrink={0} wrapMode="none">
              <b>Attention Needed:</b>
            </text>
            <text
              fg={colorFor(row().attentionSeverity)}
              wrapMode="none"
              flexGrow={1}
              flexShrink={1}
              minWidth={0}
            >
              {row().attentionNeeded}
            </text>
          </box>

          <box flexDirection="row" gap={1} minWidth={0}>
            <text fg={colors().primary} flexShrink={0} wrapMode="none">
              <b>Latest Outcome:</b>
            </text>
            <text
              fg={colorFor(row().outcomeSeverity)}
              wrapMode="none"
              flexGrow={1}
              flexShrink={1}
              minWidth={0}
            >
              {row().latestOutcome}
            </text>
          </box>
        </box>
      )}
    </Show>
  )
}

export interface SubstrateSidebarProps {
  readonly context?: Pick<Plugin.Context, "theme">
  readonly sessionID?: string
  readonly snapshot: () => CockpitSnapshot | null
  readonly error?: () => string | null
}

export function SubstrateSidebarSection(props: SubstrateSidebarProps) {
  const colors = createMemo(() => resolveSubstrateColors(props.context))
  const [open, setOpen] = createSignal(true)

  const collapsedBadge = createMemo(() => {
    const snap = props.snapshot()
    if (!snap) return ""
    const active = snap.agents.filter((a) => a.status === "Working").length
    return snap.attentionCount > 0
      ? ` (${active} active · ${snap.attentionCount} waiting)`
      : ` (${active} active)`
  })

  return (
    <box flexDirection="column">
      <box flexDirection="row" gap={1} onMouseDown={() => setOpen((prev) => !prev)}>
        <text fg={colors().textBase} wrapMode="none">
          {open() ? "▼" : "▶"}
        </text>
        <text fg={colors().textBase} wrapMode="none">
          <b>Hivemind</b>
          <Show when={!open() && collapsedBadge()}>
            <span style={{ fg: colors().textMuted }}>{collapsedBadge()}</span>
          </Show>
        </text>
      </box>

      <Show when={open()}>
        <box paddingLeft={2} flexDirection="column">
          <CockpitSidebarRows
            context={props.context}
            snapshot={props.snapshot}
            error={props.error}
          />
        </box>
      </Show>
    </box>
  )
}

export const SubstrateSidebar = SubstrateSidebarSection
