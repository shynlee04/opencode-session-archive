// PROTOTYPE: evidential spike — not production code

import { buildHandoffPacket } from "./intent.ts"
import type {
  CockpitState,
  HandoffPacket,
  HarnessId,
  IntentRouteResult,
  TimelineEntry,
  VerificationReceipt,
} from "./types.ts"

export function nowTimeLabel(): string {
  const d = new Date()
  const hh = String(d.getHours()).padStart(2, "0")
  const mm = String(d.getMinutes()).padStart(2, "0")
  return `${hh}:${mm}`
}

export function applyIntentResult(
  state: CockpitState,
  route: IntentRouteResult,
): CockpitState {
  const time = nowTimeLabel()

  if (route.kind === "clarify") {
    return {
      ...state,
      promptMode: false,
      promptBuffer: "",
      lastRoute: route,
      lastNotice: route.message,
    }
  }

  if (route.kind === "steer") {
    const agents = state.agents.map((agent) =>
      agent.id === route.targetAgentId
        ? {
            ...agent,
            status: "Working" as const,
            currentTask: route.instruction,
            lastUpdated: "just now",
          }
        : agent,
    )
    const entry: TimelineEntry = {
      id: `tl-${state.timeline.length + 1}`,
      time,
      kind: "user",
      actor: "You",
      summary: `Directed ${route.targetAgentId}: "${route.instruction}"`,
      detail: `Attached ${route.attachments.join(" + ")}`,
    }
    return {
      ...state,
      agents,
      timeline: [...state.timeline, entry],
      promptMode: false,
      promptBuffer: "",
      lastRoute: route,
      lastNotice: route.summary,
    }
  }

  if (route.kind === "handoff") {
    const entry: TimelineEntry = {
      id: `tl-${state.timeline.length + 1}`,
      time,
      kind: "handoff",
      actor: "Handoff",
      summary: `Prepared handoff to ${route.packet.targetHarnessLabel} (${route.packet.tokenEstimate} tok, fresh trajectory)`,
      detail: `Verified: ${route.packet.verifiedFiles.length} · Unverified: ${route.packet.unverifiedFiles.length} · Blockers: ${route.packet.blockers.length}`,
    }
    return {
      ...state,
      handoffDraft: route.packet,
      timeline: [...state.timeline, entry],
      promptMode: false,
      promptBuffer: "",
      lastRoute: route,
      lastNotice: route.summary,
    }
  }

  const agents = state.agents.map((agent) =>
    agent.id === route.targetAgentId
      ? {
          ...agent,
          status: "Paused" as const,
          latestCheck: "Paused by operator",
          lastUpdated: "just now",
        }
      : agent,
  )
  const entry: TimelineEntry = {
    id: `tl-${state.timeline.length + 1}`,
    time,
    kind: "warning",
    actor: "Summary",
    summary: `Paused ${route.targetAgentId} — remaining issues: ${route.blockerSummary}`,
  }
  return {
    ...state,
    agents,
    timeline: [...state.timeline, entry],
    promptMode: false,
    promptBuffer: "",
    lastRoute: route,
    lastNotice: route.summary,
  }
}

export function resolvePermission(
  state: CockpitState,
  decision: "once" | "always" | "deny",
): CockpitState {
  const openActions = state.actions.filter((a) => !a.resolved)
  const selected =
    state.activeTab === 3
      ? openActions[state.selectedIndices[3]]
      : undefined
  const target =
    selected?.kind === "permission"
      ? selected
      : openActions.find((a) => a.kind === "permission")

  if (!target) {
    return {
      ...state,
      lastNotice: "No pending permission requests.",
    }
  }

  const label =
    decision === "once"
      ? "Approved once"
      : decision === "always"
        ? "Approved always"
        : "Denied"

  const actions = state.actions.map((item) =>
    item.id === target.id
      ? { ...item, resolved: true, resolution: label }
      : item,
  )

  const agents = state.agents.map((agent) => {
    if (agent.id !== target.agentId) return agent
    if (decision === "deny") {
      return {
        ...agent,
        status: "Paused" as const,
        latestCheck: "Command denied by operator",
        lastUpdated: "just now",
      }
    }
    return {
      ...agent,
      status: "Working" as const,
      currentTask: "Running auth integration tests",
      latestCheck: `${label} — running now`,
      blocker: undefined,
      lastUpdated: "just now",
    }
  })

  const entry: TimelineEntry = {
    id: `tl-${state.timeline.length + 1}`,
    time: nowTimeLabel(),
    kind: decision === "deny" ? "warning" : "delegation",
    actor: "You",
    summary: `${label}: ${target.title}`,
  }

  return {
    ...state,
    actions,
    agents,
    timeline: [...state.timeline, entry],
    selectedIndices: { ...state.selectedIndices, 3: 0 },
    lastNotice: `${label} (${target.agentId ?? "agent"}).`,
  }
}

export function runImpactedTests(state: CockpitState): CockpitState {
  const receipt: VerificationReceipt = {
    id: `rcpt-${Date.now().toString(36)}`,
    command: "bun test test/auth-redirect.test.ts test/auth-pkce.test.ts",
    exitCode: 0,
    gitHeadSha: "a94f21c",
    worktreeTreeSha: "7d31e8b",
    testFilesSha256: "e3b0c44298fc1c14",
    passedCount: 3,
    createdAt: new Date().toISOString(),
  }

  const actions = state.actions.map((item) =>
    item.id === "act-nudge-tests"
      ? { ...item, resolved: true, resolution: "3/3 impacted tests passed" }
      : item,
  )

  const agents = state.agents.map((agent) =>
    agent.id === "opencode" || agent.id === "devin"
      ? {
          ...agent,
          latestCheck: "Exit 0 · 3/3 impacted tests passed",
          verifiedOutcome: true,
          lastUpdated: "just now",
        }
      : agent,
  )

  const entry: TimelineEntry = {
    id: `tl-${state.timeline.length + 1}`,
    time: nowTimeLabel(),
    kind: "verified",
    actor: "Checks",
    summary: `Verified pass: 3 impacted tests passed (exit 0 · receipt ${receipt.id})`,
    detail: `Worktree ${receipt.worktreeTreeSha}`,
  }

  return {
    ...state,
    actions,
    agents,
    timeline: [...state.timeline, entry],
    checksFresh: true,
    lastReceipt: receipt,
    selectedIndices: { ...state.selectedIndices, 3: 0 },
    lastNotice: `Verified 3 impacted tests (exit 0) — stale-test nudge cleared.`,
  }
}

export function openHandoffDraft(state: CockpitState): CockpitState {
  const selectedAgent =
    state.activeTab === 1
      ? state.agents[state.selectedIndices[1]]
      : undefined
  const selectedHarnessEntry =
    state.activeTab === 4
      ? state.catalog.entries[state.selectedIndices[4]]
      : undefined

  let targetId: HarnessId = "claude-acp"
  let targetLabel = "Claude Code"

  if (selectedHarnessEntry) {
    const id = selectedHarnessEntry.id
    if (
      id === "opencode" ||
      id === "devin" ||
      id === "claude-acp" ||
      id === "codex-acp" ||
      id === "cursor"
    ) {
      targetId = id
      targetLabel = selectedHarnessEntry.name
    } else if (id === "antigravity-acp") {
      targetId = "antigravity"
      targetLabel = "Antigravity"
    }
  } else if (selectedAgent && selectedAgent.harness !== "opencode") {
    targetId = selectedAgent.harness
    targetLabel = selectedAgent.name
  }

  const packet = buildHandoffPacket(state, targetId, targetLabel, false)
  return {
    ...state,
    handoffDraft: packet,
    lastNotice: `Handoff summary ready for ${targetLabel} — [Enter] confirm or [Esc] cancel.`,
  }
}

export function confirmHandoff(state: CockpitState): CockpitState {
  if (!state.handoffDraft) return state
  const confirmed: HandoffPacket = {
    ...state.handoffDraft,
    confirmed: true,
  }
  const entry: TimelineEntry = {
    id: `tl-${state.timeline.length + 1}`,
    time: nowTimeLabel(),
    kind: "handoff",
    actor: "Handoff",
    summary: `Handed off to ${confirmed.targetHarnessLabel} (${confirmed.tokenEstimate} tok, fresh trajectory, 0 foreign IDs copied)`,
  }
  return {
    ...state,
    handoffDraft: null,
    timeline: [...state.timeline, entry],
    lastNotice: `Handoff confirmed to ${confirmed.targetHarnessLabel} (fresh native trajectory).`,
  }
}

export function pauseSelectedAgent(state: CockpitState): CockpitState {
  const target =
    state.agents[state.selectedIndices[1]] ??
    state.agents.find((a) => a.status === "Working")
  if (!target) return state

  const agents = state.agents.map((a) =>
    a.id === target.id
      ? {
          ...a,
          status: "Paused" as const,
          latestCheck: "Paused by operator",
          lastUpdated: "just now",
        }
      : a,
  )
  const entry: TimelineEntry = {
    id: `tl-${state.timeline.length + 1}`,
    time: nowTimeLabel(),
    kind: "warning",
    actor: "You",
    summary: `Paused ${target.name} (${target.harnessLabel})`,
  }
  return {
    ...state,
    agents,
    timeline: [...state.timeline, entry],
    lastNotice: `Paused ${target.name}.`,
  }
}
