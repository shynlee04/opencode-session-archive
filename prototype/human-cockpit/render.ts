// PROTOTYPE: evidential spike — not production code

import {
  fitLine,
  padRight,
  renderHandoffOverlay,
  renderHarnessesTab,
  renderInspectOverlay,
} from "./render-views.ts"
import type { AgentRun, CockpitState, ViewportSize } from "./types.ts"

const DEFAULT_VIEWPORT: ViewportSize = { width: 120, height: 36 }

export function formatFooterPill(state: CockpitState): string {
  const active = state.agents.filter((a) => a.status === "Working")
  const waitingCount = state.actions.filter(
    (a) => a.kind === "permission" && !a.resolved,
  ).length
  const checkStr = state.checksFresh ? "Checks passing" : "Checks stale"

  const shortName = (a: AgentRun): string => {
    if (a.name === "Claude Code") return "Claude"
    if (a.name === "Antigravity") return "Agy"
    return a.name
  }

  const parts = ["● Hivemind"]
  if (active.length > 0) {
    const names = active.slice(0, 2).map(shortName).join(", ")
    const extra = active.length > 2 ? `+${active.length - 2}` : ""
    parts.push(`${active.length} active (${names}${extra})`)
  } else {
    parts.push("0 active")
  }
  if (waitingCount > 0) {
    parts.push(`${waitingCount} waiting`)
  }
  parts.push(checkStr)

  const pill = parts.join(" · ")
  if (pill.length <= 65) return pill

  const compact = [
    "● Hivemind",
    `${active.length} active`,
    ...(waitingCount > 0 ? [`${waitingCount} waiting`] : []),
    checkStr,
  ].join(" · ")
  return compact.slice(0, 65)
}

function renderSidebar(state: CockpitState, width: number): string[] {
  const lead = state.leadHarness
  const delegated = state.agents
    .filter((a) => a.id !== "opencode")
    .slice(0, 3)
    .map((a) => {
      const tag =
        a.status === "Working"
          ? "working"
          : a.status === "Waiting for you"
            ? "waiting"
            : a.status === "Verified pass"
              ? "passed"
              : a.status === "Paused"
                ? "paused"
                : "needs check"
      const short =
        a.name === "Claude Code"
          ? "Claude"
          : a.name === "Antigravity"
            ? "Agy"
            : a.name
      return `${short} (${tag})`
    })
    .join(", ")

  const pendingPerms = state.actions.filter(
    (a) => a.kind === "permission" && !a.resolved,
  ).length
  const openNudges = state.actions.filter(
    (a) => a.kind === "nudge" && !a.resolved,
  ).length
  const attentionParts: string[] = []
  if (pendingPerms > 0) {
    attentionParts.push(
      `${pendingPerms} approval${pendingPerms > 1 ? "s" : ""} waiting`,
    )
  }
  if (openNudges > 0) {
    attentionParts.push(
      `${openNudges} workflow nudge${openNudges > 1 ? "s" : ""}`,
    )
  }
  const attentionText =
    attentionParts.length > 0 ? attentionParts.join(" · ") : "All clear"

  const outcomeText =
    state.checksFresh && state.lastReceipt
      ? `auth/session.ts (+2 files) · ${state.lastReceipt.passedCount}/${state.lastReceipt.passedCount} impacted tests passed (exit 0)`
      : "auth/session.ts (+2 files) · checks not run after latest edit"

  const labelW = 19
  const valW = Math.max(20, width - labelW)

  return [
    fitLine(
      `${"Lead & Harnesses:".padEnd(labelW)}${`Lead: ${lead} · ${delegated}`.slice(0, valW)}`,
      width,
    ),
    fitLine(`${"Current Goal:".padEnd(labelW)}${fitLine(state.goal, valW)}`, width),
    fitLine(
      `${"Attention Needed:".padEnd(labelW)}${fitLine(attentionText, valW)}`,
      width,
    ),
    fitLine(
      `${"Latest Outcome:".padEnd(labelW)}${fitLine(outcomeText, valW)}`,
      width,
    ),
  ]
}

function renderTabs(state: CockpitState, width: number): string {
  const openActions = state.actions.filter((a) => !a.resolved).length
  const harnessesCount = state.catalog.entries.length

  const tabs: Array<{ id: 1 | 2 | 3 | 4; label: string }> = [
    { id: 1, label: "1:Agents" },
    { id: 2, label: "2:Timeline" },
    { id: 3, label: openActions > 0 ? `3:Actions (${openActions})` : "3:Actions" },
    { id: 4, label: `4:Harnesses (${harnessesCount})` },
  ]

  const rendered = tabs
    .map((t) => (state.activeTab === t.id ? `[${t.label}]` : ` ${t.label} `))
    .join("  ")
  return fitLine(rendered, width)
}

function renderAgentsTab(
  state: CockpitState,
  width: number,
  bodyHeight: number,
): string[] {
  const lines: string[] = []
  const selectedIdx = state.selectedIndices[1] ?? 0
  const nameW = 11
  const harnessW = 14
  const statusW = 36
  const filesW = Math.max(
    16,
    width - (2 + nameW + 1 + harnessW + 1 + statusW + 1),
  )

  const header =
    "  " +
    padRight("Agent", nameW) +
    " " +
    padRight("Harness", harnessW) +
    " " +
    padRight("Status", statusW) +
    " " +
    padRight("Changed Files", filesW)
  lines.push(fitLine(header, width))

  for (let i = 0; i < state.agents.length; i++) {
    const a = state.agents[i]!
    const cursor = i === selectedIdx ? ">" : " "
    const row =
      `${cursor} ` +
      padRight(a.name, nameW) +
      " " +
      padRight(a.harnessLabel, harnessW) +
      " " +
      padRight(a.status, statusW) +
      " " +
      padRight(a.changedFilesSummary, filesW)
    lines.push(fitLine(row, width))
  }

  const selected = state.agents[selectedIdx]
  if (selected && lines.length + 5 <= bodyHeight) {
    lines.push("─".repeat(width))
    lines.push(
      fitLine(
        `Selected: ${selected.name} (${selected.role} · ${selected.harnessLabel}) — updated ${selected.lastUpdated}`,
        width,
      ),
    )
    lines.push(fitLine(`Task:     ${selected.currentTask}`, width))
    lines.push(
      fitLine(
        `Outcome:  ${selected.latestCheck}${selected.blocker ? ` — ${selected.blocker}` : ""}`,
        width,
      ),
    )
    lines.push(
      fitLine(
        "Actions:  [Enter] inspect  [p] steer  [h] handoff  [x] stop",
        width,
      ),
    )
  }

  return lines.slice(0, bodyHeight)
}

function renderTimelineTab(
  state: CockpitState,
  width: number,
  bodyHeight: number,
): string[] {
  const lines: string[] = []
  const selectedIdx = state.selectedIndices[2] ?? 0
  const maxRows = Math.max(4, bodyHeight - 4)
  const start = Math.max(
    0,
    Math.min(
      selectedIdx - Math.floor(maxRows / 2),
      Math.max(0, state.timeline.length - maxRows),
    ),
  )
  const visible = state.timeline.slice(start, start + maxRows)

  lines.push(
    fitLine(
      `Chronological Trajectory (${state.timeline.length} events · newest at bottom)`,
      width,
    ),
  )

  for (let i = 0; i < visible.length; i++) {
    const item = visible[i]!
    const absIdx = start + i
    const cursor = absIdx === selectedIdx ? ">" : " "
    const badge =
      item.kind === "verified"
        ? "[PASS]"
        : item.kind === "warning"
          ? "[WARN]"
          : item.kind === "handoff"
            ? "[HANDOFF]"
            : item.kind === "goal"
              ? "[GOAL]"
              : item.kind === "user"
                ? "[YOU]"
                : "[WORK]"
    const row = `${cursor} ${item.time} ${badge.padEnd(9)} ${item.actor.padEnd(11)} ${item.summary}`
    lines.push(fitLine(row, width))
  }

  const selected = state.timeline[selectedIdx]
  if (selected && lines.length + 2 <= bodyHeight) {
    lines.push("─".repeat(width))
    const detail = selected.detail
      ? `${selected.actor}: ${selected.summary} (${selected.detail})`
      : `${selected.actor}: ${selected.summary}`
    lines.push(fitLine(detail, width))
  }

  return lines.slice(0, bodyHeight)
}

function renderActionsTab(
  state: CockpitState,
  width: number,
  bodyHeight: number,
): string[] {
  const lines: string[] = []
  const open = state.actions.filter((a) => !a.resolved)
  const resolved = state.actions.filter((a) => a.resolved)
  const selectedIdx = state.selectedIndices[3] ?? 0

  lines.push(
    fitLine(
      `Action Inbox (${open.length} open · ${resolved.length} resolved)`,
      width,
    ),
  )

  if (open.length === 0) {
    lines.push("  All pending approvals and workflow nudges are resolved.")
  } else {
    for (let i = 0; i < open.length; i++) {
      const item = open[i]!
      const cursor = i === selectedIdx ? ">" : " "
      const tag = item.kind === "permission" ? "[APPROVAL]" : "[NUDGE]   "
      lines.push(fitLine(`${cursor} ${tag} ${item.title}`, width))
      lines.push(fitLine(`             ${item.detail}`, width))
      lines.push(fitLine(`             ${item.hint}`, width))
    }
  }

  if (resolved.length > 0 && lines.length + 2 <= bodyHeight) {
    lines.push("─".repeat(width))
    lines.push(fitLine("Recently Completed:", width))
    for (const item of resolved.slice(-3)) {
      if (lines.length >= bodyHeight) break
      lines.push(
        fitLine(`  ✓ ${item.title} -> ${item.resolution ?? "Done"}`, width),
      )
    }
  }

  return lines.slice(0, bodyHeight)
}

export function renderCockpitScreen(
  state: CockpitState,
  viewport: ViewportSize = DEFAULT_VIEWPORT,
): string {
  const width = Math.max(80, viewport.width)
  const height = Math.max(24, viewport.height)

  const headerTitle = "HIVEMIND COORDINATION COCKPIT"
  const dimsLabel = `${width}x${height}`
  const headerGap = Math.max(1, width - headerTitle.length - dimsLabel.length)
  const headerLine = fitLine(
    `${headerTitle}${" ".repeat(headerGap)}${dimsLabel}`,
    width,
  )

  const sidebarLines = renderSidebar(state, width)
  const tabLine = renderTabs(state, width)
  const bodyHeight = Math.max(6, height - 14)

  let bodyLines: string[]
  if (state.handoffDraft) {
    bodyLines = renderHandoffOverlay(state, width, bodyHeight)
  } else if (state.inspectingAgentId) {
    bodyLines = renderInspectOverlay(state, width, bodyHeight)
  } else if (state.activeTab === 1) {
    bodyLines = renderAgentsTab(state, width, bodyHeight)
  } else if (state.activeTab === 2) {
    bodyLines = renderTimelineTab(state, width, bodyHeight)
  } else if (state.activeTab === 3) {
    bodyLines = renderActionsTab(state, width, bodyHeight)
  } else {
    bodyLines = renderHarnessesTab(state, width, bodyHeight)
  }

  while (bodyLines.length < bodyHeight) {
    bodyLines.push("")
  }

  const promptLine = state.promptMode
    ? fitLine(`Prompt> ${state.promptBuffer}_`, width)
    : fitLine(`[/] ${state.lastNotice}`, width)

  const keysLine = fitLine(
    "1-4 view  j/k nav  Enter inspect  a/A/d allow  y run tests  h handoff  p,/ ask  x stop  q quit",
    width,
  )
  const footerLine = fitLine(formatFooterPill(state), width)

  const allLines = [
    headerLine,
    "─".repeat(width),
    ...sidebarLines,
    "─".repeat(width),
    tabLine,
    "─".repeat(width),
    ...bodyLines.slice(0, bodyHeight),
    "─".repeat(width),
    promptLine,
    keysLine,
    "─".repeat(width),
    footerLine,
  ]

  return allLines.slice(0, height).map((line) => fitLine(line, width)).join("\n")
}
