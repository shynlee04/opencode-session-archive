// PROTOTYPE: evidential spike — not production code

import type { CockpitState, RegistryHarnessEntry } from "./types.ts"

export function fitLine(text: string, width: number): string {
  if (text.length <= width) return text
  if (width <= 1) return text.slice(0, width)
  return `${text.slice(0, width - 1)}…`
}

export function padRight(text: string, width: number): string {
  const fitted = fitLine(text, width)
  return fitted.length < width
    ? fitted + " ".repeat(width - fitted.length)
    : fitted
}

export function wrapText(
  text: string,
  width: number,
  maxLines: number,
): string[] {
  const clean = text.replace(/\s+/g, " ").trim()
  if (!clean || maxLines <= 0 || width <= 0) return []
  const words = clean.split(" ")
  const lines: string[] = []
  let current = ""

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word
    if (candidate.length <= width) {
      current = candidate
    } else {
      if (current) {
        lines.push(current)
        if (lines.length >= maxLines) break
      }
      current = word.length > width ? fitLine(word, width) : word
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current)
  }
  if (
    lines.length === maxLines &&
    words.join(" ").length > lines.join(" ").length
  ) {
    lines[maxLines - 1] = fitLine(lines[maxLines - 1]!, width)
  }
  return lines
}

export function renderHarnessesTab(
  state: CockpitState,
  width: number,
  bodyHeight: number,
): string[] {
  const lines: string[] = []
  const entries = state.catalog.entries
  const selectedIdx = state.selectedIndices[4] ?? 0
  const sourceLabel =
    state.catalog.source === "synthetic_fallback"
      ? "Fallback catalog (registry path unavailable)"
      : `ACP Registry (${entries.length} agents · ${state.catalog.source})`
  lines.push(fitLine(sourceLabel, width))
  if (state.catalog.error) {
    lines.push(fitLine(`Note: ${state.catalog.error}`, width))
  }

  const listBudget = Math.max(4, bodyHeight - (lines.length + 6))
  const start = Math.max(
    0,
    Math.min(
      selectedIdx - Math.floor(listBudget / 2),
      Math.max(0, entries.length - listBudget),
    ),
  )
  const visible = entries.slice(start, start + listBudget)

  const nameW = 19
  const verW = 10
  const protoW = 7
  const authW = 15
  const readyW = 22
  const cliW = Math.max(
    12,
    width - (2 + nameW + verW + protoW + authW + readyW + 5),
  )

  lines.push(
    fitLine(
      `  ${padRight("Harness", nameW)} ${padRight("RegVer", verW)} ${padRight("Proto", protoW)} ${padRight("Auth", authW)} ${padRight("Status", readyW)} ${padRight("Local CLI", cliW)}`,
      width,
    ),
  )

  for (let i = 0; i < visible.length; i++) {
    const entry = visible[i]!
    const absIdx = start + i
    const cursor = absIdx === selectedIdx ? ">" : " "
    const localLabel = entry.localCliPath
      ? `found (${entry.localCliVersion ?? "ok"})`
      : "not on PATH"
    const row = `${cursor} ${padRight(entry.name, nameW)} ${padRight(entry.registryVersion, verW)} ${padRight(`ACP v${entry.protocolVersion}`, protoW)} ${padRight(entry.authModes.join("/"), authW)} ${padRight(entry.readiness, readyW)} ${padRight(localLabel, cliW)}`
    lines.push(fitLine(row, width))
  }

  const selected: RegistryHarnessEntry | undefined = entries[selectedIdx]
  if (selected && lines.length + 4 <= bodyHeight) {
    lines.push("─".repeat(width))
    lines.push(
      fitLine(
        `Package: ${selected.distributionKind} -> ${selected.installCommand}${selected.quarantined ? " [quarantined]" : ""}`,
        width,
      ),
    )
    lines.push(
      fitLine(
        `Policy:  ${selected.hostOverrideNote ?? "Uses standard ACP Registry launch & dialect baseline"}`,
        width,
      ),
    )
    lines.push(
      fitLine(
        `Showing ${start + 1}-${start + visible.length} of ${entries.length} · [j/k] browse · [h] stage handoff`,
        width,
      ),
    )
  }

  return lines.slice(0, bodyHeight)
}

export function renderInspectOverlay(
  state: CockpitState,
  width: number,
  bodyHeight: number,
): string[] {
  const agent = state.agents.find((a) => a.id === state.inspectingAgentId)
  if (!agent) return []
  const lines = [
    fitLine(`Inspect Agent: ${agent.name} (${agent.harnessLabel})`, width),
    "─".repeat(width),
    fitLine(`Role:          ${agent.role}`, width),
    fitLine(`Status:        ${agent.status}`, width),
    fitLine(`Current Task:  ${agent.currentTask}`, width),
    fitLine(`Latest Check:  ${agent.latestCheck}`, width),
    fitLine(
      `Changed Files: ${agent.changedPaths.length > 0 ? agent.changedPaths.join(", ") : "None"}`,
      width,
    ),
  ]
  if (agent.blocker) {
    for (const row of wrapText(`Blocker:       ${agent.blocker}`, width, 3)) {
      lines.push(row)
    }
  }
  lines.push("─".repeat(width))
  lines.push(
    fitLine(
      "[h] Stage handoff from here   [x] Pause agent   [Enter/Esc] Close inspect",
      width,
    ),
  )
  return lines.slice(0, bodyHeight)
}

export function renderHandoffOverlay(
  state: CockpitState,
  width: number,
  bodyHeight: number,
): string[] {
  const draft = state.handoffDraft
  if (!draft) return []
  const lines = [
    fitLine(
      `Confirm Handoff -> ${draft.targetHarnessLabel} (fresh native trajectory)`,
      width,
    ),
    "─".repeat(width),
    fitLine(`Goal:             ${draft.goal}`, width),
    fitLine(
      `Context Budget:   ${draft.tokenEstimate}/${draft.maxTokenBudget} tokens · Foreign session IDs copied: 0`,
      width,
    ),
    fitLine(
      `Verified Files:   ${draft.verifiedFiles.length > 0 ? draft.verifiedFiles.join(", ") : "None verified yet"}`,
      width,
    ),
    fitLine(
      `Unverified Files: ${draft.unverifiedFiles.length > 0 ? draft.unverifiedFiles.join(", ") : "None"}`,
      width,
    ),
    fitLine("Active Blockers:", width),
  ]
  for (const b of draft.blockers.slice(0, 4)) {
    lines.push(fitLine(`  • ${b}`, width))
  }
  lines.push("─".repeat(width))
  lines.push(
    fitLine(
      "[Enter/y] Confirm handoff to fresh trajectory   [Esc/n] Cancel",
      width,
    ),
  )
  return lines.slice(0, bodyHeight)
}
