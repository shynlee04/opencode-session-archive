import type {
  AgentRunStatus,
  AgentRunSummary,
  CockpitActionItem,
  CockpitPermissionDecision,
  CockpitSnapshot,
  CockpitTabId,
  HandoffPacket,
  HarnessId,
  IntentRouteResult,
  PlainTimelineEntry,
  RegistryHarnessEntry,
  VerificationReceiptRecord,
} from "../rpc.ts"
import { buildHandoffPacket, normalizeHarnessKey, routeNaturalLanguageIntent } from "./intent-router.ts"

export const COCKPIT_TABS: readonly CockpitTabId[] = [
  "agents",
  "timeline",
  "actions",
  "harnesses",
] as const

export const MAX_FOOTER_PILL_CHARS = 65

export interface CockpitControllerState {
  readonly leadHarness: string
  readonly currentGoal: string
  readonly activeTab: CockpitTabId
  readonly selectedIndices: Readonly<Record<CockpitTabId, number>>
  readonly inspectingAgentId: string | null
  readonly handoffDraft: HandoffPacket | null
  readonly promptMode: boolean
  readonly promptBuffer: string
  readonly checksFresh: boolean
  readonly lastReceipt: VerificationReceiptRecord | null
  readonly lastNotice: string
  readonly lastRoute: IntentRouteResult | null
  readonly agents: readonly AgentRunSummary[]
  readonly timeline: readonly PlainTimelineEntry[]
  readonly actions: readonly CockpitActionItem[]
  readonly harnesses: readonly RegistryHarnessEntry[]
  readonly updatedAt: string
}

export interface CreateCockpitStateInput {
  readonly leadHarness?: string
  readonly currentGoal?: string
  readonly activeTab?: CockpitTabId
  readonly checksFresh?: boolean
  readonly lastReceipt?: VerificationReceiptRecord | null
  readonly lastNotice?: string
  readonly agents?: readonly AgentRunSummary[]
  readonly timeline?: readonly PlainTimelineEntry[]
  readonly actions?: readonly CockpitActionItem[]
  readonly harnesses?: readonly RegistryHarnessEntry[]
  readonly updatedAt?: string
}

export type CockpitStateEvent =
  | { readonly type: "select_tab"; readonly tab: CockpitTabId }
  | { readonly type: "move_cursor"; readonly delta: 1 | -1 }
  | { readonly type: "open_inspect"; readonly agentId?: string }
  | { readonly type: "close_inspect" }
  | { readonly type: "open_prompt" }
  | { readonly type: "set_prompt_buffer"; readonly text: string }
  | { readonly type: "append_prompt_char"; readonly char: string }
  | { readonly type: "backspace_prompt" }
  | { readonly type: "cancel_prompt" }
  | { readonly type: "submit_prompt"; readonly input?: string }
  | { readonly type: "open_handoff"; readonly targetHarnessId?: HarnessId }
  | { readonly type: "confirm_handoff" }
  | { readonly type: "cancel_handoff" }
  | { readonly type: "resolve_permission"; readonly actionId?: string; readonly decision: CockpitPermissionDecision; readonly resolutionNote?: string }
  | { readonly type: "record_test_receipt"; readonly receipt: VerificationReceiptRecord; readonly actionId?: string; readonly affectedAgentIds?: readonly string[] }
  | { readonly type: "pause_agent"; readonly agentId?: string; readonly reason?: string }
  | {
      readonly type: "sync_external"
      readonly leadHarness?: string
      readonly currentGoal?: string
      readonly agents?: readonly AgentRunSummary[]
      readonly timeline?: readonly PlainTimelineEntry[]
      readonly actions?: readonly CockpitActionItem[]
      readonly harnesses?: readonly RegistryHarnessEntry[]
      readonly updatedAt?: string
    }
  | { readonly type: "key"; readonly key: string }

const nowIso = (): string => new Date().toISOString()

function nowTimeLabel(): string {
  const d = new Date()
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
}

const clampIndex = (index: number, len: number): number => (len <= 0 ? 0 : ((index % len) + len) % len)

function listLengthForTab(state: CockpitControllerState, tab: CockpitTabId): number {
  if (tab === "agents") return state.agents.length
  if (tab === "timeline") return state.timeline.length
  if (tab === "harnesses") return state.harnesses.length
  const openCount = state.actions.filter((item) => !item.resolved).length
  return openCount > 0 ? openCount : state.actions.length
}

function appendTimeline(
  timeline: readonly PlainTimelineEntry[],
  entry: Omit<PlainTimelineEntry, "id" | "time">,
): readonly PlainTimelineEntry[] {
  return [...timeline, { id: `tl-${timeline.length + 1}`, time: nowTimeLabel(), ...entry }]
}

export function createCockpitState(input: CreateCockpitStateInput = {}): CockpitControllerState {
  return {
    leadHarness: input.leadHarness ?? "OpenCode",
    currentGoal: input.currentGoal ?? "Coordinate active agents and verify changes",
    activeTab: input.activeTab ?? "agents",
    selectedIndices: { agents: 0, timeline: 0, actions: 0, harnesses: 0 },
    inspectingAgentId: null,
    handoffDraft: null,
    promptMode: false,
    promptBuffer: "",
    checksFresh: input.checksFresh ?? false,
    lastReceipt: input.lastReceipt ?? null,
    lastNotice:
      input.lastNotice ??
      "Ready — [1-4] tabs, [j/k] select, [a/A/d] permissions, [y] tests, [h] handoff, [p] ask.",
    lastRoute: null,
    agents: input.agents ?? [],
    timeline: input.timeline ?? [],
    actions: input.actions ?? [],
    harnesses: input.harnesses ?? [],
    updatedAt: input.updatedAt ?? nowIso(),
  }
}

export function isAgentBlocked(agent: Pick<AgentRunSummary, "status" | "blocker">): boolean {
  return agent.status === "Blocked" || (typeof agent.blocker === "string" && agent.blocker.trim().length > 0)
}

function hasFreshPassingReceipt(
  checksFresh: boolean,
  lastReceipt: VerificationReceiptRecord | null,
): boolean {
  return (
    checksFresh &&
    lastReceipt !== null &&
    lastReceipt.outcome === "pass" &&
    lastReceipt.exitCode === 0 &&
    lastReceipt.checksFresh
  )
}

function findRegistryHarness(
  harnesses: readonly RegistryHarnessEntry[],
  harnessId: HarnessId,
): RegistryHarnessEntry | undefined {
  const exact = harnesses.find((h) => h.id === harnessId)
  if (exact) return exact
  const key = normalizeHarnessKey(harnessId)
  return harnesses.find((h) => normalizeHarnessKey(h.id) === key)
}

export function deriveHonestAgentStatus(
  agent: AgentRunSummary,
  context: { readonly checksFresh: boolean; readonly lastReceipt: VerificationReceiptRecord | null },
): AgentRunStatus {
  if (agent.status === "Paused" || agent.status === "Waiting for you") return agent.status
  if (isAgentBlocked(agent)) return "Blocked"

  const receiptPassed = hasFreshPassingReceipt(context.checksFresh, context.lastReceipt)

  const agentClaimsDone =
    agent.claimedDone === true ||
    agent.status === "Verified pass" ||
    agent.status.startsWith("Claimed done")

  if (!agentClaimsDone) return agent.status

  const failedExit =
    agent.lastCheckExitCode !== undefined && agent.lastCheckExitCode !== null && agent.lastCheckExitCode !== 0
      ? agent.lastCheckExitCode
      : context.lastReceipt && context.lastReceipt.outcome === "fail" && context.lastReceipt.exitCode
        ? context.lastReceipt.exitCode
        : null

  if (failedExit !== null) return `Claimed done — check failed (exit ${failedExit})`
  if (agent.verifiedOutcome && receiptPassed) return "Verified pass"
  return "Claimed done — check failed"
}

export function formatCockpitFooterPill(
  state: Pick<CockpitControllerState, "agents" | "actions" | "checksFresh" | "lastReceipt">,
): string {
  const active = state.agents.filter((a) => a.status === "Working")
  const waitingCount = state.actions.filter((a) => a.kind === "permission" && !a.resolved).length
  const checkLabel = hasFreshPassingReceipt(state.checksFresh, state.lastReceipt)
    ? "Checks passing"
    : state.lastReceipt && state.lastReceipt.outcome !== "pass"
      ? "Checks failed"
      : "Checks pending"

  const firstWord = (name: string): string => name.trim().split(/\s+/)[0] || name.trim()

  const activePart =
    active.length > 0
      ? `${active.length} active (${active.slice(0, 2).map((a) => firstWord(a.name)).join(", ")}${active.length > 2 ? `+${active.length - 2}` : ""})`
      : "0 active"

  const fullPill = [
    "● Hivemind",
    activePart,
    ...(waitingCount > 0 ? [`${waitingCount} waiting`] : []),
    checkLabel,
  ].join(" · ")
  if (fullPill.length <= MAX_FOOTER_PILL_CHARS) return fullPill

  const compactPill = [
    "● Hivemind",
    `${active.length} active`,
    ...(waitingCount > 0 ? [`${waitingCount} waiting`] : []),
    checkLabel,
  ].join(" · ")
  return compactPill.slice(0, MAX_FOOTER_PILL_CHARS)
}

function summarizeLatestOutcome(
  agents: readonly AgentRunSummary[],
  checksFresh: boolean,
  lastReceipt: VerificationReceiptRecord | null,
): string {
  if (lastReceipt) {
    if (hasFreshPassingReceipt(checksFresh, lastReceipt)) {
      return `Verified pass: ${lastReceipt.command} (exit 0)`
    }
    if (lastReceipt.outcome === "fail") return `Check failed (exit ${lastReceipt.exitCode ?? 1}): ${lastReceipt.command}`
    if (lastReceipt.outcome === "cancelled") return `Check cancelled: ${lastReceipt.command}`
    if (lastReceipt.outcome === "timeout") return `Check timed out: ${lastReceipt.command}`
  }
  const failed = agents.find((a) => a.status.startsWith("Claimed done"))
  if (failed) return `${failed.name}: ${failed.status}`
  const blocked = agents.find((a) => a.status === "Blocked")
  if (blocked) return `${blocked.name}: Blocked${blocked.blocker ? ` (${blocked.blocker})` : ""}`
  const verified = agents.find((a) => a.status === "Verified pass")
  return verified ? `${verified.name}: Verified pass` : "No verified checks recorded yet"
}

function applyRouteTransition(
  state: CockpitControllerState,
  route: IntentRouteResult,
): CockpitControllerState {
  if (route.kind === "clarify") {
    return { ...state, promptMode: false, promptBuffer: "", lastRoute: route, lastNotice: route.message, updatedAt: nowIso() }
  }
  if (route.kind === "steer") {
    const agents = state.agents.map((a) =>
      a.id === route.targetAgentId
        ? { ...a, status: "Working" as const, currentTask: route.instruction, lastUpdated: "just now" }
        : a,
    )
    const timeline = appendTimeline(state.timeline, {
      kind: "user",
      actor: "You",
      summary: `Directed ${route.targetLabel}: "${route.instruction}"`,
      detail: `Attached ${route.attachments.join(" + ")}`,
    })
    return { ...state, agents, timeline, promptMode: false, promptBuffer: "", lastRoute: route, lastNotice: route.summary, updatedAt: nowIso() }
  }
  if (route.kind === "handoff") {
    const timeline = appendTimeline(state.timeline, {
      kind: "handoff",
      actor: "Handoff",
      summary: `Prepared handoff to ${route.packet.targetHarnessLabel} (${route.packet.tokenEstimate} tok, fresh trajectory)`,
      detail: `Verified: ${route.packet.verifiedFiles.length} · Unverified: ${route.packet.unverifiedFiles.length} · Blockers: ${route.packet.blockers.length}`,
    })
    return { ...state, handoffDraft: route.packet, timeline, promptMode: false, promptBuffer: "", lastRoute: route, lastNotice: route.summary, updatedAt: nowIso() }
  }
  const agents = state.agents.map((a) =>
    a.id === route.targetAgentId
      ? { ...a, status: "Paused" as const, latestCheck: "Paused by operator", lastUpdated: "just now" }
      : a,
  )
  const timeline = appendTimeline(state.timeline, {
    kind: "warning",
    actor: "Summary",
    summary: `Paused ${route.targetLabel} — remaining issues: ${route.blockerSummary}`,
  })
  return { ...state, agents, timeline, promptMode: false, promptBuffer: "", lastRoute: route, lastNotice: route.summary, updatedAt: nowIso() }
}

function resolveHandoffTarget(
  state: CockpitControllerState,
  explicitHarnessId?: HarnessId,
): { readonly harnessId: HarnessId; readonly label: string } | null {
  if (explicitHarnessId) {
    const reg = findRegistryHarness(state.harnesses, explicitHarnessId)
    if (reg) return { harnessId: reg.id, label: reg.name }
    const key = normalizeHarnessKey(explicitHarnessId)
    const agent = state.agents.find(
      (a) => a.harness === explicitHarnessId || a.id === explicitHarnessId || normalizeHarnessKey(a.harness) === key,
    )
    return agent ? { harnessId: agent.harness, label: agent.name } : { harnessId: explicitHarnessId, label: explicitHarnessId }
  }
  if (state.activeTab === "harnesses") {
    const entry = state.harnesses[state.selectedIndices.harnesses]
    if (entry) return { harnessId: entry.id, label: entry.name }
  }
  const selectedAgent = state.agents[state.selectedIndices.agents]
  if (selectedAgent) return { harnessId: selectedAgent.harness, label: selectedAgent.name }
  const ready = state.harnesses.find((h) => !h.quarantined && h.readiness === "Ready")
  return ready ? { harnessId: ready.id, label: ready.name } : null
}

function reduceKeyEvent(state: CockpitControllerState, key: string): CockpitControllerState {
  if (state.promptMode) {
    if (key === "Escape" || key === "\u001b") return reduceCockpitState(state, { type: "cancel_prompt" })
    if (key === "Enter" || key === "\r" || key === "\n") return reduceCockpitState(state, { type: "submit_prompt" })
    if (key === "Backspace" || key === "\u007f") return reduceCockpitState(state, { type: "backspace_prompt" })
    if (key.length === 1 && key >= " ") return reduceCockpitState(state, { type: "append_prompt_char", char: key })
    return state
  }
  if (state.handoffDraft) {
    if (key === "Enter" || key === "\r" || key === "\n" || key === "y") return reduceCockpitState(state, { type: "confirm_handoff" })
    if (key === "Escape" || key === "\u001b" || key === "q" || key === "n") return reduceCockpitState(state, { type: "cancel_handoff" })
    return state
  }
  if (state.inspectingAgentId) {
    if (key === "Escape" || key === "\u001b" || key === "Enter" || key === "\r" || key === "q") {
      return reduceCockpitState(state, { type: "close_inspect" })
    }
    if (key === "h") return reduceCockpitState(reduceCockpitState(state, { type: "close_inspect" }), { type: "open_handoff" })
    if (key === "x") return reduceCockpitState(reduceCockpitState(state, { type: "close_inspect" }), { type: "pause_agent" })
    return state
  }

  const tabByKey: Record<string, CockpitTabId> = { "1": "agents", "2": "timeline", "3": "actions", "4": "harnesses" }
  if (tabByKey[key]) return reduceCockpitState(state, { type: "select_tab", tab: tabByKey[key] })
  if (key === "j" || key === "ArrowDown" || key === "\u001b[B") return reduceCockpitState(state, { type: "move_cursor", delta: 1 })
  if (key === "k" || key === "ArrowUp" || key === "\u001b[A") return reduceCockpitState(state, { type: "move_cursor", delta: -1 })
  if (key === "p" || key === "/") return reduceCockpitState(state, { type: "open_prompt" })
  if (key === "h") return reduceCockpitState(state, { type: "open_handoff" })
  if (key === "a") return reduceCockpitState(state, { type: "resolve_permission", decision: "allow_once" })
  if (key === "A") return reduceCockpitState(state, { type: "resolve_permission", decision: "allow_always" })
  if (key === "d") return reduceCockpitState(state, { type: "resolve_permission", decision: "deny" })
  if (key === "x") return reduceCockpitState(state, { type: "pause_agent" })

  if (key === "Enter" || key === "\r" || key === "\n") {
    if (state.activeTab === "agents") return reduceCockpitState(state, { type: "open_inspect" })
    if (state.activeTab === "actions") {
      const selected = state.actions.filter((a) => !a.resolved)[state.selectedIndices.actions]
      if (selected?.primaryKey === "a") {
        return reduceCockpitState(state, { type: "resolve_permission", actionId: selected.id, decision: "allow_once" })
      }
      if (selected?.primaryKey === "p") return reduceCockpitState(state, { type: "open_prompt" })
    }
  }
  return state
}

export function reduceCockpitState(
  state: CockpitControllerState,
  event: CockpitStateEvent,
): CockpitControllerState {
  switch (event.type) {
    case "key":
      return reduceKeyEvent(state, event.key)
    case "select_tab":
      return { ...state, activeTab: event.tab }
    case "move_cursor": {
      const len = listLengthForTab(state, state.activeTab)
      return {
        ...state,
        selectedIndices: { ...state.selectedIndices, [state.activeTab]: clampIndex(state.selectedIndices[state.activeTab] + event.delta, len) },
      }
    }
    case "open_inspect": {
      const agent = event.agentId ? state.agents.find((a) => a.id === event.agentId) : state.agents[state.selectedIndices.agents]
      return agent ? { ...state, inspectingAgentId: agent.id, lastNotice: `Inspecting ${agent.name} (${agent.harnessLabel}).` } : state
    }
    case "close_inspect":
      return { ...state, inspectingAgentId: null, lastNotice: "Closed inspect panel." }
    case "open_prompt":
      return { ...state, promptMode: true, promptBuffer: "", lastNotice: "Steer or hand off in plain English, then press [Enter] ([Esc] cancel)." }
    case "set_prompt_buffer":
      return { ...state, promptBuffer: event.text }
    case "append_prompt_char":
      return { ...state, promptBuffer: state.promptBuffer + event.char }
    case "backspace_prompt":
      return { ...state, promptBuffer: state.promptBuffer.slice(0, -1) }
    case "cancel_prompt":
      return { ...state, promptMode: false, promptBuffer: "", lastNotice: "Prompt cancelled." }
    case "submit_prompt": {
      const route = routeNaturalLanguageIntent(event.input ?? state.promptBuffer, {
        agents: state.agents,
        harnesses: state.harnesses,
        goal: state.currentGoal,
        checksFresh: state.checksFresh,
      })
      return applyRouteTransition(state, route)
    }
    case "open_handoff": {
      const target = resolveHandoffTarget(state, event.targetHarnessId)
      if (!target) return { ...state, lastNotice: "No target harness available for handoff." }
      const reg = findRegistryHarness(state.harnesses, target.harnessId)
      if (reg?.quarantined || reg?.readiness === "Quarantined") {
        return {
          ...state,
          handoffDraft: null,
          lastNotice: `${reg.name} is Quarantined (${reg.quarantineReason ?? "blocked in registry"}) — refusing handoff.`,
        }
      }
      const packet = buildHandoffPacket({
        targetHarnessId: target.harnessId,
        targetHarnessLabel: target.label,
        goal: state.currentGoal,
        agents: state.agents,
        checksFresh: state.checksFresh,
        confirmed: false,
      })
      return { ...state, handoffDraft: packet, lastNotice: `Handoff preview ready for ${target.label} — [Enter] confirm or [Esc] cancel.` }
    }
    case "confirm_handoff": {
      if (!state.handoffDraft) return state
      const draft = state.handoffDraft
      const timeline = appendTimeline(state.timeline, {
        kind: "handoff",
        actor: "Handoff",
        summary: `Handed off to ${draft.targetHarnessLabel} (${draft.tokenEstimate} tok, fresh trajectory, 0 foreign IDs copied)`,
      })
      return { ...state, handoffDraft: null, timeline, lastNotice: `Handoff confirmed to ${draft.targetHarnessLabel} (fresh native trajectory).`, updatedAt: nowIso() }
    }
    case "cancel_handoff":
      return { ...state, handoffDraft: null, lastNotice: "Handoff cancelled." }
    case "resolve_permission": {
      const open = state.actions.filter((a) => !a.resolved)
      const target = event.actionId
        ? state.actions.find((a) => a.id === event.actionId)
        : state.activeTab === "actions" && open[state.selectedIndices.actions]?.kind === "permission"
          ? open[state.selectedIndices.actions]
          : open.find((a) => a.kind === "permission")
      if (!target || target.kind !== "permission" || target.resolved) {
        return {
          ...state,
          lastNotice:
            event.resolutionNote ??
            (target && target.kind !== "permission"
              ? "Selected action is not a permission request"
              : "Permission request already resolved"),
        }
      }

      const label = event.decision === "allow_once" ? "Approved once" : event.decision === "allow_always" ? "Approved always" : "Denied"
      const actions = state.actions.map((item) =>
        item.id === target.id ? { ...item, resolved: true, resolution: event.resolutionNote ?? label } : item,
      )
      const agents = state.agents.map((a) =>
        a.id !== target.agentId
          ? a
          : event.decision === "deny"
            ? { ...a, status: "Paused" as const, latestCheck: "Permission denied by operator", lastUpdated: "just now" }
            : { ...a, status: "Working" as const, latestCheck: `${label} — resuming`, blocker: undefined, lastUpdated: "just now" },
      )
      const timeline = appendTimeline(state.timeline, {
        kind: event.decision === "deny" ? "warning" : "delegation",
        actor: "You",
        summary: `${label}: ${target.title}`,
      })
      return { ...state, actions, agents, timeline, selectedIndices: { ...state.selectedIndices, actions: 0 }, lastNotice: event.resolutionNote ?? `${label}: ${target.title}`, updatedAt: nowIso() }
    }
    case "record_test_receipt": {
      const passed = event.receipt.outcome === "pass" && event.receipt.exitCode === 0 && event.receipt.checksFresh
      const affected = new Set(event.affectedAgentIds ?? [])
      const statusText = passed
        ? `Exit 0 · Verified pass (${event.receipt.durationMs}ms)`
        : event.receipt.outcome === "cancelled"
          ? "Check cancelled by operator"
          : event.receipt.outcome === "timeout"
            ? `Check timed out after ${event.receipt.durationMs}ms`
            : `Check failed (exit ${event.receipt.exitCode ?? 1})`

      const actions = state.actions.map((item) =>
        (event.actionId ? item.id !== event.actionId : item.kind !== "nudge" || item.primaryKey !== "y")
          ? item
          : { ...item, resolved: passed, resolution: statusText },
      )
      const agents = state.agents.map((a) => {
        const shouldUpdate = affected.size > 0
          ? affected.has(a.id)
          : a.claimedDone === true || a.status.startsWith("Claimed done") || a.status === "Verified pass"
        if (!shouldUpdate) return a
        if (isAgentBlocked(a)) {
          return { ...a, status: "Blocked" as const, latestCheck: statusText, verifiedOutcome: false, lastCheckExitCode: event.receipt.exitCode, lastUpdated: "just now" }
        }
        if (passed) {
          return { ...a, status: "Verified pass" as const, latestCheck: statusText, verifiedOutcome: true, lastCheckExitCode: 0, lastUpdated: "just now" }
        }
        const nextStatus: AgentRunStatus =
          event.receipt.exitCode !== null && event.receipt.exitCode !== 0
            ? `Claimed done — check failed (exit ${event.receipt.exitCode})`
            : "Claimed done — check failed"
        return { ...a, status: nextStatus, latestCheck: statusText, verifiedOutcome: false, lastCheckExitCode: event.receipt.exitCode, lastUpdated: "just now" }
      })
      const timeline = appendTimeline(state.timeline, {
        kind: passed ? "verified" : "warning",
        actor: "Checks",
        summary: passed ? `Verified pass: ${event.receipt.command} (exit 0)` : `${statusText}: ${event.receipt.command}`,
        detail: `Receipt ${event.receipt.receiptUri}`,
      })
      return { ...state, actions, agents, timeline, checksFresh: passed, lastReceipt: event.receipt, selectedIndices: { ...state.selectedIndices, actions: 0 }, lastNotice: statusText, updatedAt: nowIso() }
    }
    case "pause_agent": {
      const target = event.agentId
        ? state.agents.find((a) => a.id === event.agentId)
        : state.agents[state.selectedIndices.agents] ?? state.agents.find((a) => a.status === "Working")
      if (!target) return state
      const agents = state.agents.map((a) =>
        a.id === target.id ? { ...a, status: "Paused" as const, latestCheck: event.reason ?? "Paused by operator", lastUpdated: "just now" } : a,
      )
      const timeline = appendTimeline(state.timeline, { kind: "warning", actor: "You", summary: `Paused ${target.name} (${target.harnessLabel})` })
      return { ...state, agents, timeline, lastNotice: `Paused ${target.name}.`, updatedAt: nowIso() }
    }
    case "sync_external":
      return {
        ...state,
        leadHarness: event.leadHarness ?? state.leadHarness,
        currentGoal: event.currentGoal ?? state.currentGoal,
        agents: event.agents ?? state.agents,
        timeline: event.timeline ?? state.timeline,
        actions: event.actions ?? state.actions,
        harnesses: event.harnesses ?? state.harnesses,
        updatedAt: event.updatedAt ?? nowIso(),
      }
  }
}

export function buildCockpitSnapshot(state: CockpitControllerState): CockpitSnapshot {
  const ctx = { checksFresh: state.checksFresh, lastReceipt: state.lastReceipt }
  const normalizedAgents = state.agents.map((agent) => {
    const status = deriveHonestAgentStatus(agent, ctx)
    return { ...agent, status, verifiedOutcome: status === "Verified pass" }
  })
  return {
    leadHarness: state.leadHarness,
    currentGoal: state.currentGoal,
    attentionCount: state.actions.filter((a) => !a.resolved).length,
    latestOutcomeSummary: summarizeLatestOutcome(normalizedAgents, state.checksFresh, state.lastReceipt),
    footerPillText: formatCockpitFooterPill({
      agents: normalizedAgents,
      actions: state.actions,
      checksFresh: state.checksFresh,
      lastReceipt: state.lastReceipt,
    }),
    activeTab: state.activeTab,
    checksFresh: state.checksFresh,
    agents: normalizedAgents,
    timeline: state.timeline,
    actions: state.actions,
    harnesses: state.harnesses,
    lastReceipt: state.lastReceipt,
    lastNotice: state.lastNotice,
    updatedAt: state.updatedAt,
  }
}
