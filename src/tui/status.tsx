/** @jsxImportSource @opentui/solid */
import type { Plugin } from "@opencode/plugin/tui"
import type { Renderable } from "@opentui/core"
import { For, Show, batch, createMemo } from "solid-js"
import {
  MAX_FOOTER_PILL_CHARS,
  formatCockpitFooterPill,
  type CockpitControllerState,
  type CockpitStateEvent,
} from "../control/cockpit-state.ts"
import type {
  AgentRunSummary,
  CockpitActionItem,
  CockpitSnapshot,
  CockpitTabId,
  PlainTimelineEntry,
  SubstrateSnapshotOutput,
} from "../rpc.ts"

export interface SubstrateThemeColors {
  readonly textBase: string
  readonly textMuted: string
  readonly primary: string
  readonly warning: string
  readonly success: string
  readonly error: string
  readonly border: string
  readonly raisedBg: string
  readonly raisedHighBg: string
  readonly focusBg: string
}

export const EMPTY_BORDER_CHARS = {
  topLeft: "",
  bottomLeft: "",
  vertical: "",
  topRight: "",
  bottomRight: "",
  horizontal: " ",
  bottomT: "",
  topT: "",
  cross: "",
  leftT: "",
  rightT: "",
}

export const SPLIT_BORDER_CHARS = {
  ...EMPTY_BORDER_CHARS,
  vertical: "┃",
}

interface StructuralThemeLike {
  readonly text?: {
    readonly base?: string
    readonly muted?: string
    readonly action?: { readonly primary?: { readonly base?: string } }
    readonly feedback?: {
      readonly warning?: { readonly base?: string }
      readonly success?: { readonly base?: string }
      readonly error?: { readonly base?: string }
    }
  }
  readonly border?: { readonly base?: string }
  readonly background?: {
    readonly raised?: { readonly base?: string; readonly high?: string }
    readonly action?: { readonly primary?: { readonly focused?: string } }
  }
}

export function resolveSubstrateColors(context?: Pick<Plugin.Context, "theme">): SubstrateThemeColors {
  const t = context?.theme as StructuralThemeLike | undefined
  return {
    textBase: t?.text?.base ?? "#e2e8f0",
    textMuted: t?.text?.muted ?? "#94a3b8",
    primary: t?.text?.action?.primary?.base ?? "#38bdf8",
    warning: t?.text?.feedback?.warning?.base ?? "#f59e0b",
    success: t?.text?.feedback?.success?.base ?? "#22c55e",
    error: t?.text?.feedback?.error?.base ?? "#ef4444",
    border: t?.border?.base ?? "#475569",
    raisedBg: t?.background?.raised?.base ?? "#111827",
    raisedHighBg: t?.background?.raised?.high ?? "#1e293b",
    focusBg: t?.background?.action?.primary?.focused ?? "#1e3a5f",
  }
}

export function fitLine(text: string, width: number): string {
  if (width <= 0) return ""
  if (text.length <= width) return text
  if (width === 1) return text.slice(0, 1)
  return `${text.slice(0, width - 1)}…`
}

export function padRight(text: string, width: number): string {
  const fitted = fitLine(text, width)
  return fitted.length < width ? fitted + " ".repeat(width - fitted.length) : fitted
}

const SANITIZE_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/hm:\/\/verification-receipt\/ses_[A-Za-z0-9_-]+\/([A-Za-z0-9_-]+)/g, "receipt $1"],
  [/\s*\(ses_[A-Za-z0-9_-]+\)/g, ""],
  [/ses_[A-Za-z0-9_-]+/g, "active session"],
  [/\b(?:pagerank|mudball)\b/gi, "coordination"],
  [/\bgod\s+(?:file|symbol)s?\b/gi, "large module"],
  [/\bhidden\s+coupling\b/gi, "linked file"],
  [/\bast\s+est(?:imate|\.)?/gi, "summary"],
  [/(?<![A-Z])(?:VERIFIED_)?FRESH(?![A-Z])/g, "verified"],
  [/(?<![A-Z])(?:VERIFIED_)?SLICE(?![A-Z])/g, "partial"],
  [/(?<![A-Z])(?:VERIFIED_)?STALE(?![A-Z])/g, "outdated"],
  [/\binterface\s+(?=[A-Za-z_])/g, "type "],
]

/** Strips opaque session IDs and mechanical code-graph telemetry from human-facing copy. */
export function sanitizeHumanText(raw: string | null | undefined, fallback = ""): string {
  if (!raw) return fallback
  let cleaned = raw.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim()
  if (!cleaned) return fallback
  for (const [pattern, replacement] of SANITIZE_PATTERNS) {
    cleaned = cleaned.replace(pattern, replacement)
  }
  cleaned = cleaned.replace(/\s{2,}/g, " ").trim()
  return cleaned || fallback
}

export function resolveSafePillText(snapshot: CockpitSnapshot): string {
  const computed =
    snapshot.footerPillText && snapshot.footerPillText.trim().length > 0
      ? snapshot.footerPillText
      : formatCockpitFooterPill({
          agents: snapshot.agents,
          actions: snapshot.actions,
          checksFresh: snapshot.checksFresh,
          lastReceipt: snapshot.lastReceipt,
        })
  const sanitized = sanitizeHumanText(computed, "● Hivemind · 0 active · Checks pending")
  return sanitized.length <= MAX_FOOTER_PILL_CHARS
    ? sanitized
    : sanitized.slice(0, MAX_FOOTER_PILL_CHARS)
}

export interface SubstrateStatusProps {
  readonly context?: Pick<Plugin.Context, "theme">
  readonly snapshot: () => CockpitSnapshot | null
  readonly loading?: () => boolean
  readonly error?: () => string | null
  readonly runningCheck?: () => boolean
}

export function SubstrateStatusPill(props: SubstrateStatusProps) {
  const colors = createMemo(() => resolveSubstrateColors(props.context))

  const pillText = createMemo(() => {
    const snap = props.snapshot()
    if (!snap) {
      if (props.error?.()) return "● Hivemind · Offline"
      return props.loading?.() ? "● Hivemind · Syncing..." : "● Hivemind · 0 active · Checks pending"
    }
    const base = resolveSafePillText(snap)
    if (props.runningCheck?.()) {
      const running = base.replace(/Checks (?:passing|failed|pending)/, "Running checks...")
      return running.length <= MAX_FOOTER_PILL_CHARS ? running : running.slice(0, MAX_FOOTER_PILL_CHARS)
    }
    return base
  })

  const statusColor = createMemo(() => {
    const c = colors()
    if (props.error?.()) return c.error
    const snap = props.snapshot()
    if (!snap) return c.textMuted
    if (props.runningCheck?.()) return c.primary
    if (snap.lastReceipt && snap.lastReceipt.outcome !== "pass") return c.error
    if (snap.attentionCount > 0 || !snap.checksFresh) return c.warning
    return c.success
  })

  const pillBody = createMemo(() => pillText().replace(/^●\s*/, ""))

  return (
    <box flexDirection="row" gap={1} flexShrink={1} minWidth={0}>
      <text fg={statusColor()} flexShrink={0} wrapMode="none">
        ●
      </text>
      <Show
        when={pillBody().length > 0}
        fallback={
          <text fg={colors().textMuted} wrapMode="none">
            Hivemind
          </text>
        }
      >
        <text fg={colors().textBase} wrapMode="none" flexShrink={1} minWidth={0}>
          {pillBody()}
        </text>
      </Show>
    </box>
  )
}

interface LivePermissionRecord {
  readonly id?: unknown
  readonly sessionID?: unknown
  readonly action?: unknown
  readonly message?: unknown
  readonly resources?: unknown
}

interface PermissionContextLike {
  readonly data?: {
    readonly session?: {
      readonly permission?: {
        readonly list?: (id: string) => readonly LivePermissionRecord[] | undefined
      }
    }
  }
}

export function readLivePermissions(context: Plugin.Context, sessionID?: string): CockpitActionItem[] {
  const permApi = (context as unknown as PermissionContextLike).data?.session?.permission
  if (!sessionID || typeof permApi?.list !== "function") return []
  return (permApi.list(sessionID) ?? []).map((req) => {
    const actionLabel = typeof req.action === "string" && req.action.length > 0 ? req.action : "action"
    const resources = Array.isArray(req.resources) ? req.resources.map(String).join(", ") : ""
    const rawMessage = typeof req.message === "string" ? req.message : undefined
    const title = sanitizeHumanText(rawMessage, `Approve ${actionLabel} request`)
    const detail = sanitizeHumanText(
      resources ? `${actionLabel}: ${resources}` : actionLabel === "action" ? "workspace action" : actionLabel,
    )
    return {
      id: `perm:${String(req.id)}`,
      kind: "permission" as const,
      title,
      detail,
      sessionId: typeof req.sessionID === "string" ? req.sessionID : sessionID,
      requestId: String(req.id),
      resolved: false,
      primaryKey: "a" as const,
      hint: "[a] Approve once  [A] Always  [d] Deny",
    }
  })
}

/** Projects legacy server snapshots into plain-English Cockpit state with zero mechanical telemetry. */
export function projectLegacySnapshotToCockpit(
  legacy: SubstrateSnapshotOutput,
  sessionID?: string,
): Partial<CockpitControllerState> {
  const goal = sanitizeHumanText(legacy.sessionTitle, "Coordinate active agents and verify changes")
  const hasStale = legacy.counts.staleFiles > 0 || legacy.counts.staleChains > 0
  const checksPassed = (legacy.gateLabel ?? "").startsWith("PASS") && !hasStale

  const leadAgent: AgentRunSummary = {
    id: "lead-opencode",
    sessionId: sessionID ?? legacy.resolvedSessionID,
    name: "Lead",
    harness: "opencode",
    harnessLabel: "OpenCode",
    role: "Coordinator",
    status: checksPassed ? "Verified pass" : "Working",
    currentTask: goal,
    changedFilesSummary: `${legacy.counts.staleFiles + legacy.counts.freshFiles + legacy.counts.sliceFiles} tracked files`,
    changedPaths: [],
    latestCheck: checksPassed ? "Verified pass on latest workspace checks" : "Checks pending for current edits",
    verifiedOutcome: checksPassed,
    claimedDone: checksPassed,
    lastUpdated: "just now",
  }

  const timeline: PlainTimelineEntry[] = legacy.recentPivots.slice(-8).map((pivot, idx) => ({
    id: `tl-pivot-${pivot.seq}-${idx}`,
    time: `${String(idx + 1).padStart(2, "0")}:00`,
    kind: pivot.pivotKind.includes("goal") ? "goal" : pivot.pivotKind.includes("verif") ? "verified" : "user",
    actor: "You",
    summary: sanitizeHumanText(pivot.excerpt, "Updated task direction"),
  }))

  const actions: CockpitActionItem[] = hasStale
    ? [
        {
          id: "nudge:reverify",
          kind: "nudge",
          title: "Workspace files changed after the last check — run impacted tests?",
          detail: `${legacy.counts.staleFiles + legacy.counts.staleChains} item(s) need re-verification`,
          sessionId: sessionID ?? legacy.resolvedSessionID,
          agentId: "lead-opencode",
          harness: "opencode",
          command: "bun test",
          worktreeRoot: legacy.projectRoot,
          resolved: false,
          primaryKey: "y",
          hint: "[y] Run impacted tests  [x] Cancel",
        },
      ]
    : []

  return {
    leadHarness: "OpenCode",
    currentGoal: goal,
    checksFresh: checksPassed,
    agents: [leadAgent],
    timeline,
    actions,
    updatedAt: legacy.updatedAt,
  }
}

export function mergeActionsWithPermissions(
  existing: readonly CockpitActionItem[],
  livePermissions: readonly CockpitActionItem[],
  resolvedIds: ReadonlySet<string>,
): readonly CockpitActionItem[] {
  const byId = new Map<string, CockpitActionItem>()
  for (const perm of livePermissions) {
    if (!resolvedIds.has(perm.id)) byId.set(perm.id, perm)
  }
  for (const item of existing) {
    if (!byId.has(item.id)) byId.set(item.id, item)
  }
  return [...byId.values()]
}

export interface VisibleWindowSlice<T> {
  readonly start: number
  readonly selected: number
  readonly items: readonly T[]
  readonly selectedItem: T | null
}

export function sliceVisibleWindow<T>(
  list: readonly T[],
  selectedIndex: number,
  limit: number,
): VisibleWindowSlice<T> {
  const safeLimit = Math.max(1, limit)
  const selected = list.length <= 0 ? 0 : Math.max(0, Math.min(selectedIndex, list.length - 1))
  const start = Math.max(0, Math.min(selected - Math.floor(safeLimit / 2), Math.max(0, list.length - safeLimit)))
  return {
    start,
    selected,
    items: list.slice(start, start + safeLimit),
    selectedItem: list[selected] ?? null,
  }
}

export function isInsideRoot(
  node: Renderable | null | undefined,
  root: Renderable | null | undefined,
): boolean {
  if (!node || !root) return false
  let cur: { readonly parent?: unknown } | null | undefined = node
  let depth = 0
  while (cur && depth < 128) {
    if (cur === root) return true
    cur = cur.parent as { readonly parent?: unknown } | null | undefined
    depth += 1
  }
  return false
}

export function isPanelHostFocus(
  focused: Renderable | null | undefined,
  panelBox: Renderable | null | undefined,
): boolean {
  if (!focused || !panelBox) return false
  return focused.id === "session-panel" && isInsideRoot(panelBox, focused)
}

export function selectRowIndex(
  currentIndex: number,
  targetIndex: number,
  onDispatch: (event: CockpitStateEvent) => void,
): void {
  const delta = targetIndex - currentIndex
  if (delta === 0) return
  const step: 1 | -1 = delta > 0 ? 1 : -1
  const steps = Math.abs(delta)
  batch(() => {
    for (let i = 0; i < steps; i += 1) {
      onDispatch({ type: "move_cursor", delta: step })
    }
  })
}

export function resolveClarifyHint(state: CockpitControllerState): string | null {
  const route = state.lastRoute
  if (!route || route.kind !== "clarify") return null
  const suggestion = route.suggestions[0]
  return suggestion ? `Try: ${sanitizeHumanText(suggestion)}` : null
}

export interface CockpitTabStripProps {
  readonly colors: () => SubstrateThemeColors
  readonly activeTab: () => CockpitTabId
  readonly openActionsCount: () => number
  readonly harnessCount: () => number
  readonly onSelectTab: (tab: CockpitTabId) => void
  readonly compact?: boolean
}

export function CockpitTabStrip(props: CockpitTabStripProps) {
  const tabs = createMemo<readonly { readonly id: CockpitTabId; readonly label: string }[]>(() => {
    const openCount = props.openActionsCount()
    const harnesses = props.harnessCount()
    return [
      { id: "agents", label: "1:Agents" },
      { id: "timeline", label: "2:Timeline" },
      { id: "actions", label: openCount > 0 ? `3:Actions (${openCount})` : "3:Actions" },
      { id: "harnesses", label: harnesses > 0 ? `4:Harnesses (${harnesses})` : "4:Harnesses" },
    ]
  })

  return (
    <box flexDirection="row" gap={1} flexShrink={0}>
      <For each={tabs()}>
        {(tab) => {
          const isActive = () => props.activeTab() === tab.id
          return (
            <box
              flexShrink={0}
              paddingLeft={1}
              paddingRight={1}
              backgroundColor={isActive() ? props.colors().focusBg : props.compact ? undefined : props.colors().raisedBg}
              onMouseUp={() => props.onSelectTab(tab.id)}
            >
              <text fg={isActive() ? props.colors().textBase : props.colors().textMuted} wrapMode="none" flexShrink={0}>
                <Show when={isActive()} fallback={tab.label}>
                  <b>{`[${tab.label}]`}</b>
                </Show>
              </text>
            </box>
          )
        }}
      </For>
    </box>
  )
}

export const SubstrateFooterStatus = SubstrateStatusPill
