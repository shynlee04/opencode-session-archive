import type { Rpc } from "@opencode/plugin/rpc"
import type { StandardSchemaV1 } from "@standard-schema/spec"

function schema<T>(): StandardSchemaV1<unknown, T> {
  return {
    "~standard": {
      version: 1,
      vendor: "hivemind-substrate",
      validate(value: unknown) {
        return { value: value as T }
      },
    },
  }
}

type ValidationIssue = StandardSchemaV1.Issue
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)
const isNonEmptyStr = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0

function validatedSchema<T>(
  check: (value: Record<string, unknown>, issues: ValidationIssue[]) => void,
): StandardSchemaV1<unknown, T> {
  return {
    "~standard": {
      version: 1,
      vendor: "hivemind-substrate",
      validate(value: unknown) {
        if (!isRecord(value)) return { issues: [{ message: "Expected object payload" }] }
        const issues: ValidationIssue[] = []
        check(value, issues)
        return issues.length > 0 ? { issues } : { value: value as T }
      },
    },
  }
}

export const SUBSTRATE_RPC_ID = "hivemind-substrate" as const
export const COCKPIT_RPC_ID = "hivemind-substrate-cockpit" as const
export const SUBSTRATE_UPDATED_EVENT = "substrate:updated" as const

export type SubstrateActionKind =
  | "status"
  | "repomap"
  | "skeleton"
  | "slice"
  | "coupled"
  | "provenance"
  | "timeline"
  | "search"
  | "brief"
  | "compaction"
  | "prune"
  | "sync"
  | "trace"

export type SubstrateSnapshotInput = {
  readonly sessionID?: string
}

export type SubstrateSnapshotCounts = {
  readonly sessions: number
  readonly rootSessions: number
  readonly delegations: number
  readonly flaggedDelegations: number
  readonly codeFiles: number
  readonly codeSymbols: number
  readonly cochangePairs: number
  readonly hiddenCochangePairs: number
  readonly freshFiles: number
  readonly sliceFiles: number
  readonly staleFiles: number
  readonly activeSkills: number
  readonly provenanceChains: number
  readonly staleChains: number
  readonly compactions: number
}

export type SubstrateValuationSummary = {
  readonly mode: string
  readonly stepCount: number
  readonly watermarkStepIndex: number
  readonly savedChars: number
  readonly savedTokens: number
}

export type SubstratePivotSummary = {
  readonly seq: number
  readonly pivotKind: string
  readonly excerpt: string
  readonly blobRef: string
}

export type SubstrateStaleAlertSummary = {
  readonly path: string
  readonly lineRange: string
  readonly status: string
}

export type SubstrateSymbolOutlineItem = {
  readonly name: string
  readonly kind: string
  readonly startLine: number
  readonly endLine: number
  readonly lineSpan: number
  readonly signature: string
}

export type SubstrateCentralFileSummary = {
  readonly path: string
  readonly pagerank: number
  readonly loc: number
  readonly inDegree?: number
  readonly outDegree?: number
  readonly rawTokens?: number
  readonly skeletonTokens?: number
  readonly symbolsCount?: number
  readonly exportedSymbols?: readonly SubstrateSymbolOutlineItem[]
}

export type SubstrateMudballHotspotSummary = {
  readonly kind: "god_file" | "god_symbol" | "high_coupling_hub" | "hidden_coupling"
  readonly severity: "warn" | "high"
  readonly target: string
  readonly detail: string
  readonly metric: string
}

export type SubstrateTokenEconomicsSummary = {
  readonly rawTokensTotal: number
  readonly skeletonTokensTotal: number
  readonly skeletonTokensSaved: number
  readonly compressionPct: number
  readonly valveSavedTokens: number
}

export type SubstrateSnapshotOutput = {
  readonly projectRoot: string
  readonly archiveDir: string
  readonly indexDbPath: string
  readonly resolvedSessionID: string
  readonly sessionTitle: string
  readonly verificationState: string
  readonly gateLabel?: string
  readonly counts: SubstrateSnapshotCounts
  readonly latestValuation: SubstrateValuationSummary | null
  readonly recentPivots: readonly SubstratePivotSummary[]
  readonly staleAlerts: readonly SubstrateStaleAlertSummary[]
  readonly topCentralFiles: readonly SubstrateCentralFileSummary[]
  readonly mudballHotspots?: readonly SubstrateMudballHotspotSummary[]
  readonly tokenEconomics?: SubstrateTokenEconomicsSummary
  readonly compactionPreview?: string
  readonly updatedAt: string
}

export type SubstrateActionInput = {
  readonly action: SubstrateActionKind
  readonly sessionID?: string
  readonly path?: string
  readonly targetPaths?: readonly string[]
  readonly symbol?: string
  readonly symbolNames?: readonly string[]
  readonly query?: string
  readonly maxTokens?: number
  readonly mode?: "manual" | "auto" | "off"
  readonly keepRecentSteps?: number
  readonly scope?: "session" | "project" | "all-projects"
  readonly full?: boolean
  readonly includePrivate?: boolean
  readonly change?: string
  readonly handle?: string
  readonly branch?: string
  readonly commit?: string
  readonly detail?: "package" | "leaf"
}

export type SubstrateActionOutput = {
  readonly ok: boolean
  readonly action: SubstrateActionKind
  readonly resolvedSessionID: string
  readonly markdown: string
  readonly tokenEstimate: number
  readonly snapshot?: SubstrateSnapshotOutput
}

export type SubstrateUpdatedEvent = {
  readonly sessionID?: string
  readonly action: string
  readonly updatedAt: string
}

const rpcMethods = {
  snapshot: {
    input: schema<SubstrateSnapshotInput>(),
    output: schema<SubstrateSnapshotOutput>(),
  },
  action: {
    input: schema<SubstrateActionInput>(),
    output: schema<SubstrateActionOutput>(),
  },
} as const

export const substrateRpcContract = {
  id: SUBSTRATE_RPC_ID,
  methods: rpcMethods,
  method: rpcMethods,
  events: {
    [SUBSTRATE_UPDATED_EVENT]: {
      schema: schema<SubstrateUpdatedEvent>(),
    },
  },
  event: {
    [SUBSTRATE_UPDATED_EVENT]: schema<SubstrateUpdatedEvent>(),
  },
} as const satisfies Rpc.PortableDefinition & {
  readonly method: typeof rpcMethods
  readonly event: { readonly [SUBSTRATE_UPDATED_EVENT]: StandardSchemaV1<unknown, SubstrateUpdatedEvent> }
}

// ---------------------------------------------------------------------------
// E2 Human Coordination Cockpit RPC Contract (Zero Mechanical Telemetry)
// ---------------------------------------------------------------------------

export const COCKPIT_RPC = {
  snapshot: "cockpit:snapshot",
  steer: "cockpit:steer",
  handoff: "cockpit:handoff",
  resolveAction: "cockpit:resolveAction",
  pauseAgent: "cockpit:pauseAgent",
} as const

export type CockpitRpcMethodName = (typeof COCKPIT_RPC)[keyof typeof COCKPIT_RPC]
export const COCKPIT_UPDATED_EVENT = "cockpit:updated" as const

export type CockpitTabId = "agents" | "timeline" | "actions" | "harnesses"

export type HarnessId = string

export type AgentRunStatus =
  | "Working"
  | "Waiting for you"
  | "Verified pass"
  | "Claimed done — check failed"
  | `Claimed done — check failed (exit ${number})`
  | "Blocked"
  | "Paused"

export type HarnessReadiness =
  | "Ready"
  | "Auth required"
  | "Not installed"
  | "Install via npx/binary"
  | "Quarantined"

export type ArtifactIntegrityVerdict =
  | "sha256-verified"
  | "local-override"
  | "unpinned-upstream"

export type ProtocolProbeLabel = "v1-verified" | "unprobed"

export type VerificationReceiptOutcome = "pass" | "fail" | "cancelled" | "timeout"

export interface VerificationReceiptRecord {
  readonly receiptUri: string
  readonly sessionId: string
  readonly command: string
  readonly cwd: string
  readonly exitCode: number | null
  readonly outcome: VerificationReceiptOutcome
  readonly checksFresh: boolean
  readonly gitHeadSha: string
  readonly worktreeTreeSha: string
  readonly testFilesSha256: Readonly<Record<string, string>>
  readonly stdoutExcerpt: string
  readonly stderrExcerpt: string
  readonly durationMs: number
  readonly executedAt: string
}

export interface AgentRunSummary {
  readonly id: string
  readonly sessionId?: string
  readonly name: string
  readonly harness: HarnessId
  readonly harnessLabel: string
  readonly role: string
  readonly status: AgentRunStatus
  readonly currentTask: string
  readonly changedFilesSummary: string
  readonly changedPaths: readonly string[]
  readonly latestCheck: string
  readonly verifiedOutcome: boolean
  readonly claimedDone?: boolean
  readonly lastCheckExitCode?: number | null
  readonly lastUpdated: string
  readonly blocker?: string
}

export type PlainTimelineEntryKind =
  | "goal"
  | "delegation"
  | "verified"
  | "warning"
  | "handoff"
  | "user"

export interface PlainTimelineEntry {
  readonly id: string
  readonly time: string
  readonly kind: PlainTimelineEntryKind
  readonly actor: string
  readonly summary: string
  readonly detail?: string
}

export type CockpitActionItemKind = "permission" | "nudge"

export interface CockpitActionItem {
  readonly id: string
  readonly kind: CockpitActionItemKind
  readonly title: string
  readonly detail: string
  readonly sessionId?: string
  readonly requestId?: string
  readonly agentId?: string
  readonly harness?: HarnessId
  readonly command?: string
  readonly worktreeRoot?: string
  readonly resolved: boolean
  readonly resolution?: string
  readonly primaryKey: "a" | "y" | "p"
  readonly hint: string
}

export interface RegistryHarnessEntry {
  readonly id: HarnessId
  readonly name: string
  readonly registryVersion: string
  readonly distributionKind: "binary" | "npx" | "uvx"
  readonly installCommand: string
  readonly expectedSha256: string | null
  readonly integrityVerdict: ArtifactIntegrityVerdict
  readonly authModes: readonly string[]
  readonly protocolVersion: number
  readonly protocolProbeLabel: ProtocolProbeLabel
  readonly localCliPath: string | null
  readonly localCliVersion: string | null
  readonly hostOverrideNote: string | null
  readonly readiness: HarnessReadiness
  readonly quarantined: boolean
  readonly quarantineReason: string | null
}

export interface HandoffPacket {
  readonly targetHarnessId: HarnessId
  readonly targetHarnessLabel: string
  readonly goal: string
  readonly verifiedFiles: readonly string[]
  readonly unverifiedFiles: readonly string[]
  readonly blockers: readonly string[]
  readonly tokenEstimate: number
  readonly maxTokenBudget: number
  readonly transplantedForeignSessionId: false
  readonly freshNativeTrajectory: true
  readonly confirmed: boolean
}

export type UnavailableTargetReason =
  | "not_installed"
  | "auth_required"
  | "quarantined"
  | "not_running"
  | "blocked"

export type UnavailableStatusLabel =
  | "Not installed"
  | "Auth required"
  | "Quarantined"
  | "Not running"
  | "Blocked"

export type ClarifyReason = "empty" | "ambiguous" | "missing_target" | UnavailableTargetReason

export interface ResolvedIntentTarget {
  readonly id: string
  readonly name: string
  readonly harness: HarnessId
  readonly readiness: HarnessReadiness
  readonly quarantined: boolean
  readonly quarantineReason: string | null
  readonly installCommand?: string
  readonly integrityVerdict?: ArtifactIntegrityVerdict
  readonly authModes?: readonly string[]
}

export type IntentRouteResult =
  | {
      readonly kind: "steer"
      readonly targetAgentId: string
      readonly targetSessionId?: string
      readonly targetHarness: HarnessId
      readonly targetLabel: string
      readonly instruction: string
      readonly attachments: readonly string[]
      readonly summary: string
    }
  | {
      readonly kind: "handoff"
      readonly packet: HandoffPacket
      readonly summary: string
    }
  | {
      readonly kind: "cancel_and_summarize"
      readonly targetAgentId: string
      readonly targetSessionId?: string
      readonly targetHarness: HarnessId
      readonly targetLabel: string
      readonly blockerSummary: string
      readonly summary: string
    }
  | {
      readonly kind: "clarify"
      readonly input: string
      readonly reason: ClarifyReason
      readonly message: string
      readonly suggestions: readonly string[]
      readonly statusLabel?: UnavailableStatusLabel
      readonly resolvedTarget?: ResolvedIntentTarget
      readonly guidance?: string
      readonly matchedTargets?: readonly ResolvedIntentTarget[]
    }

export interface CockpitSnapshot {
  readonly leadHarness: string
  readonly currentGoal: string
  readonly attentionCount: number
  readonly latestOutcomeSummary: string
  readonly footerPillText: string
  readonly activeTab: CockpitTabId
  readonly checksFresh: boolean
  readonly agents: readonly AgentRunSummary[]
  readonly timeline: readonly PlainTimelineEntry[]
  readonly actions: readonly CockpitActionItem[]
  readonly harnesses: readonly RegistryHarnessEntry[]
  readonly lastReceipt: VerificationReceiptRecord | null
  readonly lastNotice: string
  readonly updatedAt: string
}

export type CockpitPermissionDecision = "allow_once" | "allow_always" | "deny"
export type CockpitActionDecision = CockpitPermissionDecision | "run_tests"

export type CockpitAction =
  | { readonly kind: "snapshot"; readonly sessionID?: string }
  | { readonly kind: "steer"; readonly sessionID?: string; readonly naturalLanguageInput: string }
  | { readonly kind: "handoff"; readonly targetHarnessId: HarnessId; readonly confirm: boolean }
  | {
      readonly kind: "resolveAction"
      readonly actionId: string
      readonly decision: CockpitActionDecision
      readonly message?: string
    }
  | { readonly kind: "pauseAgent"; readonly agentId: string; readonly sessionID?: string }

export interface CockpitSnapshotInput {
  readonly sessionID?: string
}

export interface CockpitSteerInput {
  readonly sessionID?: string
  readonly naturalLanguageInput: string
}

export interface CockpitSteerOutput {
  readonly ok: boolean
  readonly route: IntentRouteResult
  readonly dispatched: boolean
  readonly notice: string
  readonly snapshot?: CockpitSnapshot
}

export interface CockpitHandoffInput {
  readonly targetHarnessId: HarnessId
  readonly confirm: boolean
}

export interface CockpitHandoffOutput {
  readonly ok: boolean
  readonly packet: HandoffPacket | null
  readonly notice: string
  readonly snapshot?: CockpitSnapshot
}

export interface CockpitResolveActionInput {
  readonly actionId: string
  readonly decision: CockpitActionDecision
  readonly message?: string
}

export interface CockpitResolveActionOutput {
  readonly ok: boolean
  readonly actionId: string
  readonly decision: CockpitActionDecision
  readonly status: "resolved" | "already_resolved" | "failed" | "cancelled" | "timeout"
  readonly notice: string
  readonly receipt?: VerificationReceiptRecord
  readonly snapshot?: CockpitSnapshot
}

export interface CockpitPauseAgentInput {
  readonly agentId: string
  readonly sessionID?: string
}

export interface CockpitPauseAgentOutput {
  readonly ok: boolean
  readonly agentId: string
  readonly interrupted: boolean
  readonly notice: string
  readonly snapshot?: CockpitSnapshot
}

export type CockpitUpdatedEvent = {
  readonly sessionID?: string
  readonly reason: string
  readonly updatedAt: string
}

const COCKPIT_ACTION_DECISIONS = new Set<string>(["allow_once", "allow_always", "deny", "run_tests"])

const cockpitSnapshotInputSchema = validatedSchema<CockpitSnapshotInput>((v, issues) => {
  if (v.sessionID !== undefined && typeof v.sessionID !== "string") {
    issues.push({ message: "sessionID must be a string", path: ["sessionID"] })
  }
})
const cockpitSteerInputSchema = validatedSchema<CockpitSteerInput>((v, issues) => {
  if (!isNonEmptyStr(v.naturalLanguageInput)) issues.push({ message: "naturalLanguageInput required", path: ["naturalLanguageInput"] })
  if (v.sessionID !== undefined && typeof v.sessionID !== "string") issues.push({ message: "sessionID must be a string", path: ["sessionID"] })
})
const cockpitHandoffInputSchema = validatedSchema<CockpitHandoffInput>((v, issues) => {
  if (!isNonEmptyStr(v.targetHarnessId)) issues.push({ message: "targetHarnessId required", path: ["targetHarnessId"] })
  if (typeof v.confirm !== "boolean") issues.push({ message: "confirm must be a boolean", path: ["confirm"] })
})
const cockpitResolveActionInputSchema = validatedSchema<CockpitResolveActionInput>((v, issues) => {
  if (!isNonEmptyStr(v.actionId)) issues.push({ message: "actionId required", path: ["actionId"] })
  if (typeof v.decision !== "string" || !COCKPIT_ACTION_DECISIONS.has(v.decision)) issues.push({ message: "invalid decision", path: ["decision"] })
  if (v.message !== undefined && typeof v.message !== "string") issues.push({ message: "message must be a string", path: ["message"] })
})
const cockpitPauseAgentInputSchema = validatedSchema<CockpitPauseAgentInput>((v, issues) => {
  if (!isNonEmptyStr(v.agentId)) issues.push({ message: "agentId required", path: ["agentId"] })
  if (v.sessionID !== undefined && typeof v.sessionID !== "string") issues.push({ message: "sessionID must be a string", path: ["sessionID"] })
})
const cockpitUpdatedEventSchema = validatedSchema<CockpitUpdatedEvent>((v, issues) => {
  if (!isNonEmptyStr(v.reason)) issues.push({ message: "reason required", path: ["reason"] })
  if (!isNonEmptyStr(v.updatedAt)) issues.push({ message: "updatedAt required", path: ["updatedAt"] })
  if (v.sessionID !== undefined && typeof v.sessionID !== "string") issues.push({ message: "sessionID must be a string", path: ["sessionID"] })
})

const cockpitRpcMethods = {
  [COCKPIT_RPC.snapshot]: { input: cockpitSnapshotInputSchema, output: schema<CockpitSnapshot>() },
  [COCKPIT_RPC.steer]: { input: cockpitSteerInputSchema, output: schema<CockpitSteerOutput>() },
  [COCKPIT_RPC.handoff]: { input: cockpitHandoffInputSchema, output: schema<CockpitHandoffOutput>() },
  [COCKPIT_RPC.resolveAction]: { input: cockpitResolveActionInputSchema, output: schema<CockpitResolveActionOutput>() },
  [COCKPIT_RPC.pauseAgent]: { input: cockpitPauseAgentInputSchema, output: schema<CockpitPauseAgentOutput>() },
} as const

export const cockpitRpcContract = {
  id: COCKPIT_RPC_ID,
  methods: cockpitRpcMethods,
  method: cockpitRpcMethods,
  events: { [COCKPIT_UPDATED_EVENT]: { schema: cockpitUpdatedEventSchema } },
  event: { [COCKPIT_UPDATED_EVENT]: cockpitUpdatedEventSchema },
} as const satisfies Rpc.PortableDefinition & {
  readonly method: typeof cockpitRpcMethods
  readonly event: { readonly [COCKPIT_UPDATED_EVENT]: StandardSchemaV1<unknown, CockpitUpdatedEvent> }
}
