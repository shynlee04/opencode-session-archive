// PROTOTYPE: evidential spike — not production code

export type CockpitTab = 1 | 2 | 3 | 4

export type AgentStatus =
  | "Working"
  | "Waiting for you"
  | "Verified pass"
  | "Claimed done — check failed (exit 1)"
  | "Blocked"
  | "Paused"

export type KnownHarnessId =
  | "opencode"
  | "devin"
  | "antigravity"
  | "claude-acp"
  | "codex-acp"
  | "cursor"

export type HarnessId = KnownHarnessId | (string & {})

export interface AgentRun {
  id: string
  name: string
  harness: HarnessId
  harnessLabel: string
  role: string
  status: AgentStatus
  currentTask: string
  changedFilesSummary: string
  changedPaths: string[]
  latestCheck: string
  verifiedOutcome: boolean
  lastUpdated: string
  blocker?: string
}

export type AgentRunSummary = AgentRun

export interface TimelineEntry {
  id: string
  time: string
  kind: "goal" | "delegation" | "verified" | "warning" | "handoff" | "user"
  actor: string
  summary: string
  detail?: string
}

export type ActionKind = "permission" | "nudge"

export interface ActionItem {
  id: string
  kind: ActionKind
  title: string
  detail: string
  agentId?: string
  harness?: HarnessId
  resolved: boolean
  resolution?: string
  primaryKey: "a" | "y" | "p"
  hint: string
}

export type ConnectionReadiness =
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

export interface RegistryHarnessEntry {
  id: string
  name: string
  registryVersion: string
  distributionKind: "binary" | "npx" | "uvx"
  installCommand: string
  expectedSha256: string | null
  integrityPolicy: ArtifactIntegrityVerdict
  authModes: string[]
  protocolVersion: number
  protocolProbeLabel: ProtocolProbeLabel
  localCliPath: string | null
  localCliVersion: string | null
  hostOverrideNote: string | null
  readiness: ConnectionReadiness
  quarantined: boolean
  quarantineReason: string | null
}

export interface RegistryCatalogResult {
  source: "registry_dir" | "registry_json" | "synthetic_fallback"
  registryPath: string
  generatedAt: string
  entries: RegistryHarnessEntry[]
  error?: string
}

export interface VerificationReceipt {
  id: string
  command: string
  exitCode: number
  gitHeadSha: string
  worktreeTreeSha: string
  testFilesSha256: string
  passedCount: number
  createdAt: string
}

export interface HandoffPacket {
  targetHarnessId: HarnessId
  targetHarnessLabel: string
  goal: string
  verifiedFiles: string[]
  unverifiedFiles: string[]
  blockers: string[]
  tokenEstimate: number
  maxTokenBudget: number
  transplantedForeignSessionId: false
  freshNativeTrajectory: true
  confirmed: boolean
}

export type ClarifyReason =
  | "ambiguous"
  | "not_installed"
  | "auth_required"
  | "quarantined"
  | "not_running"

export interface ResolvedIntentTarget {
  id: string
  name: string
  harness: HarnessId
  readiness: ConnectionReadiness
  quarantined: boolean
  quarantineReason: string | null
  installCommand?: string
  integrityPolicy?: ArtifactIntegrityVerdict
}

export type IntentRouteResult =
  | {
      kind: "steer"
      targetAgentId: string
      targetHarness: HarnessId
      instruction: string
      attachments: string[]
      summary: string
    }
  | {
      kind: "handoff"
      packet: HandoffPacket
      summary: string
    }
  | {
      kind: "cancel_and_summarize"
      targetAgentId: string
      targetHarness: HarnessId
      blockerSummary: string
      summary: string
    }
  | {
      kind: "clarify"
      input: string
      message: string
      suggestions: string[]
      reason?: ClarifyReason
      resolvedTarget?: ResolvedIntentTarget
    }

export interface ViewportSize {
  width: number
  height: number
}

export interface CockpitState {
  goal: string
  leadHarness: string
  activeTab: CockpitTab
  selectedIndices: Record<CockpitTab, number>
  inspectingAgentId: string | null
  handoffDraft: HandoffPacket | null
  promptMode: boolean
  promptBuffer: string
  checksFresh: boolean
  lastReceipt: VerificationReceipt | null
  lastNotice: string
  lastRoute: IntentRouteResult | null
  agents: AgentRun[]
  timeline: TimelineEntry[]
  actions: ActionItem[]
  catalog: RegistryCatalogResult
}
