// PROTOTYPE: evidential spike — not production code

import {
  createInitialActions,
  createInitialAgents,
  createInitialTimeline,
} from "./fixtures.ts"
import { routeNaturalLanguageIntent } from "./intent.ts"
import { loadRegistryCatalog, type LoadRegistryOptions } from "./registry.ts"
import {
  applyIntentResult,
  confirmHandoff,
  openHandoffDraft,
  pauseSelectedAgent,
  resolvePermission,
  runImpactedTests,
} from "./transitions.ts"
import type { CockpitState, CockpitTab } from "./types.ts"

export { applyIntentResult }

export interface CreateCockpitOptions extends LoadRegistryOptions {
  goal?: string
}

export function createCockpitState(
  options: CreateCockpitOptions = {},
): CockpitState {
  const catalog = loadRegistryCatalog(options)
  return {
    goal:
      options.goal ??
      "Fix session auth redirect loop and verify impacted tests",
    leadHarness: "OpenCode",
    activeTab: 1,
    selectedIndices: { 1: 0, 2: 0, 3: 0, 4: 0 },
    inspectingAgentId: null,
    handoffDraft: null,
    promptMode: false,
    promptBuffer: "",
    checksFresh: false,
    lastReceipt: null,
    lastNotice:
      "Ready — press [1-4] switch views, [a] approve, [y] run tests, [p] prompt.",
    lastRoute: null,
    agents: createInitialAgents(),
    timeline: createInitialTimeline(),
    actions: createInitialActions(),
    catalog,
  }
}

function listLengthForTab(state: CockpitState, tab: CockpitTab): number {
  if (tab === 1) return state.agents.length
  if (tab === 2) return state.timeline.length
  if (tab === 3) {
    const open = state.actions.filter((a) => !a.resolved).length
    return open > 0 ? open : state.actions.length
  }
  return state.catalog.entries.length
}

function clampIndex(index: number, len: number): number {
  if (len <= 0) return 0
  return ((index % len) + len) % len
}

export function handleKeyInput(
  state: CockpitState,
  key: string,
): CockpitState {
  if (state.promptMode) {
    if (key === "Escape" || key === "\u001b") {
      return {
        ...state,
        promptMode: false,
        promptBuffer: "",
        lastNotice: "Prompt cancelled.",
      }
    }
    if (key === "Enter" || key === "\r" || key === "\n") {
      const route = routeNaturalLanguageIntent(state.promptBuffer, state)
      return applyIntentResult(state, route)
    }
    if (key === "Backspace" || key === "\u007f") {
      return {
        ...state,
        promptBuffer: state.promptBuffer.slice(0, -1),
      }
    }
    if (key.length === 1 && key >= " ") {
      return {
        ...state,
        promptBuffer: state.promptBuffer + key,
      }
    }
    return state
  }

  if (state.handoffDraft) {
    if (key === "Enter" || key === "\r" || key === "\n" || key === "y") {
      return confirmHandoff(state)
    }
    if (key === "Escape" || key === "\u001b" || key === "q" || key === "n") {
      return {
        ...state,
        handoffDraft: null,
        lastNotice: "Handoff cancelled.",
      }
    }
    return state
  }

  if (state.inspectingAgentId) {
    if (
      key === "Escape" ||
      key === "\u001b" ||
      key === "Enter" ||
      key === "\r" ||
      key === "q"
    ) {
      return {
        ...state,
        inspectingAgentId: null,
        lastNotice: "Closed inspect panel.",
      }
    }
    if (key === "h") {
      return openHandoffDraft({ ...state, inspectingAgentId: null })
    }
    if (key === "x") {
      return pauseSelectedAgent({ ...state, inspectingAgentId: null })
    }
  }

  if (key === "1" || key === "2" || key === "3" || key === "4") {
    return { ...state, activeTab: Number(key) as CockpitTab }
  }

  if (key === "j" || key === "ArrowDown" || key === "\u001b[B") {
    const len = listLengthForTab(state, state.activeTab)
    return {
      ...state,
      selectedIndices: {
        ...state.selectedIndices,
        [state.activeTab]: clampIndex(
          state.selectedIndices[state.activeTab] + 1,
          len,
        ),
      },
    }
  }

  if (key === "k" || key === "ArrowUp" || key === "\u001b[A") {
    const len = listLengthForTab(state, state.activeTab)
    return {
      ...state,
      selectedIndices: {
        ...state.selectedIndices,
        [state.activeTab]: clampIndex(
          state.selectedIndices[state.activeTab] - 1,
          len,
        ),
      },
    }
  }

  if (key === "Enter" || key === "\r" || key === "\n") {
    if (state.activeTab === 1) {
      const agent = state.agents[state.selectedIndices[1]]
      if (agent) {
        return {
          ...state,
          inspectingAgentId: agent.id,
          lastNotice: `Inspecting ${agent.name} (${agent.harnessLabel}).`,
        }
      }
    }
    if (state.activeTab === 3) {
      const open = state.actions.filter((a) => !a.resolved)
      const item = open[state.selectedIndices[3]]
      if (item?.primaryKey === "a") return resolvePermission(state, "once")
      if (item?.primaryKey === "y") return runImpactedTests(state)
      if (item?.primaryKey === "p") {
        return {
          ...state,
          promptMode: true,
          promptBuffer: "",
          lastNotice:
            "Type a plain-English request (e.g. Ask Devin to fix SQLite import).",
        }
      }
    }
    return state
  }

  if (key === "a") return resolvePermission(state, "once")
  if (key === "A") return resolvePermission(state, "always")
  if (key === "d") return resolvePermission(state, "deny")
  if (key === "y") return runImpactedTests(state)
  if (key === "h") return openHandoffDraft(state)
  if (key === "x") return pauseSelectedAgent(state)

  if (key === "p" || key === "/") {
    return {
      ...state,
      promptMode: true,
      promptBuffer: "",
      lastNotice:
        "Steer or hand off in plain English, then press [Enter] ([Esc] cancel).",
    }
  }

  return state
}
