import { normalizeRepoPath } from "./errors.ts"
import {
  buildEvidenceFirstHandoffManifest,
  buildGitContinuityPacket,
  buildHandoffPacket,
  type GitContinuityPacket,
  type HandoffAttachmentRef,
  type HandoffDeliverableItem,
  type HandoffManifestResult,
  type HandoffPacket,
} from "./handoff.ts"
import { sanitizeHumanText } from "./sanitize.ts"
import type { AutoSplitSignalKind, AutoSplitVerdict, DevelopmentStage, E4AutoSplitSignalKind, PivotKind } from "./types.ts"

export interface AutoSplitInput {
  readonly repoName?: string
  readonly branch?: string | null
  readonly headSha?: string | null
  readonly targetHarnessId?: string
  readonly goal: string
  readonly newerCommits?: number
  readonly externalOverlapRatio?: number
  readonly compactionEpochs?: number
  readonly liveTokens?: number
  readonly activeModelContextLimit?: number
  readonly consecutiveFailingToolLoops?: number
  readonly draftText?: string
  readonly draftTargets?: readonly string[]
  readonly draftHasExplicitTargets?: boolean
  readonly sessionAndCochangePaths?: readonly string[]
  readonly draftTargetOverlapWithSessionAndCochange?: number
  readonly draftDistinctTargetModules?: number
  readonly draftTargetModules?: readonly string[]
  readonly verifiedFiles?: readonly string[]
  readonly unverifiedFiles?: readonly string[]
  readonly blockers?: readonly string[]
  readonly pitfalls?: readonly string[]
  readonly recentCommits?: readonly string[]
}

export interface AutoSplitSignalDetail {
  readonly kind: AutoSplitSignalKind
  readonly active: boolean
  readonly severity: "none" | "moderate" | "hard"
  readonly reason: string
}

export interface AutoSplitEvaluation {
  readonly verdict: AutoSplitVerdict
  readonly activeSignals: readonly AutoSplitSignalKind[]
  readonly signals: readonly AutoSplitSignalDetail[]
  readonly tokenRatio: number | null
  readonly reasons: readonly string[]
  readonly gitContinuityPacket: GitContinuityPacket
  readonly afkPacket: HandoffPacket
  readonly packet: GitContinuityPacket
}

const EXPLICIT_PATH_TOKEN_RE =
  /(?:[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+|[A-Za-z0-9_.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|sql|json|md|toml|yaml|yml)|\b(?:Dockerfile|Makefile)\b)/g
const URL_RE = /\bhttps?:\/\/\S+/gi
const HAS_FILE_EXT_RE = /\.[A-Za-z][A-Za-z0-9]{0,7}$/
const KNOWN_ROOT_EXTENSIONLESS_FILES = new Set(["dockerfile", "makefile"])

const ENGLISH_SLASH_PAIRS = new Set([
  "ci/cd",
  "read/write",
  "r/w",
  "input/output",
  "i/o",
  "pass/fail",
  "and/or",
  "yes/no",
  "true/false",
  "on/off",
  "up/down",
  "in/out",
  "left/right",
  "start/end",
  "min/max",
  "get/set",
  "push/pull",
  "add/remove",
  "create/update",
  "encode/decode",
  "open/close",
  "sync/async",
  "http/https",
  "tcp/udp",
  "ui/ux",
  "ux/ui",
  "fe/be",
  "os/arch",
  "amd64/arm64",
  "linux/macos",
  "red/green",
  "hot/cold",
  "main/subagent",
  "human/agent",
  "parent/child",
  "before/after",
  "old/new",
  "good/bad",
  "pro/con",
  "pros/cons",
  "either/or",
  "if/else",
  "try/catch",
  "key/value",
  "name/value",
  "client/server",
  "request/response",
  "req/res",
  "pub/sub",
  "producer/consumer",
  "provider/consumer",
  "owner/maintainer",
  "native/steward",
  "local/remote",
  "global/project",
  "online/offline",
  "stdout/stderr",
  "file/line",
  "files/commits",
  "commits/files",
  "turns/loops",
  "expand/collapse",
  "show/hide",
  "pan/zoom",
  "allow/deny",
  "block/allow",
  "n/a",
  "w/o",
  "a/b",
  "l0/l1",
  "l1/l2",
  "l2/l3",
  "e3/e4",
  "v1/v2",
])

const KNOWN_REPO_ROOT_SEGMENTS = new Set([
  "src",
  "packages",
  "package",
  "test",
  "tests",
  "__tests__",
  "scripts",
  "bin",
  "skills",
  "docs",
  "doc",
  "prototype",
  "apps",
  "app",
  "services",
  "service",
  "libs",
  "lib",
  "pkg",
  "cmd",
  "internal",
  "config",
  "infra",
  "deploy",
  "docker",
  "db",
  "migrations",
  "fixtures",
  "e2e",
  "core",
  "store",
  "daemon",
  "cli",
  "surfaces",
  "observers",
  "git-intel",
  ".planning",
  ".github",
])

function isLikelyRepoPathTarget(norm: string): boolean {
  if (!norm) return false
  const lower = norm.toLowerCase()
  if (ENGLISH_SLASH_PAIRS.has(lower)) return false
  // Pure numeric ratios such as 1/1, 24/7, 3/5
  if (/^\d+(?:\/\d+)+$/.test(lower)) return false
  if (!norm.includes("/")) {
    return HAS_FILE_EXT_RE.test(norm) || KNOWN_ROOT_EXTENSIONLESS_FILES.has(lower)
  }
  const parts = norm.split("/").filter(Boolean)
  if (parts.length < 2) return false
  const last = parts[parts.length - 1]!
  if (HAS_FILE_EXT_RE.test(last)) return true
  // Extensionless multi-segment tokens (2+ segments) require a dot-dir or known repo root segment
  const firstLower = parts[0]!.toLowerCase()
  return firstLower.startsWith(".") || KNOWN_REPO_ROOT_SEGMENTS.has(firstLower)
}

function extractDraftTargets(draftText: string | undefined): string[] {
  if (!draftText) return []
  const scrubbedUrls = draftText.replace(URL_RE, " ")
  const matches = scrubbedUrls.match(EXPLICIT_PATH_TOKEN_RE) ?? []
  const unique = new Set<string>()
  for (const m of matches) {
    const norm = normalizeRepoPath(m).replace(/[/.]+$/, "")
    if (norm && isLikelyRepoPathTarget(norm)) unique.add(norm)
  }
  return [...unique]
}

function computeTargetOverlap(
  draftTargets: readonly string[],
  sessionPaths: readonly string[],
): number {
  if (draftTargets.length === 0) return 1
  const sessionSet = new Set(sessionPaths.map((p) => normalizeRepoPath(p)).filter(Boolean))
  if (sessionSet.size === 0) return 0
  let hits = 0
  for (const target of draftTargets) {
    const norm = normalizeRepoPath(target)
    if (!norm) continue
    if (sessionSet.has(norm)) {
      hits += 1
      continue
    }
    const prefix = norm.split("/").slice(0, 2).join("/")
    for (const s of sessionSet) {
      if (s === prefix || s.startsWith(`${prefix}/`) || norm.startsWith(`${s}/`)) {
        hits += 1
        break
      }
    }
  }
  return hits / draftTargets.length
}

export function evaluateAutoSplit(input: AutoSplitInput): AutoSplitEvaluation {
  const newerCommits =
    typeof input.newerCommits === "number" && Number.isFinite(input.newerCommits)
      ? Math.max(0, Math.trunc(input.newerCommits))
      : 0
  const externalOverlapRatio =
    typeof input.externalOverlapRatio === "number" && Number.isFinite(input.externalOverlapRatio)
      ? Math.max(0, Math.min(1, input.externalOverlapRatio))
      : 0
  const compactionEpochs =
    typeof input.compactionEpochs === "number" && Number.isFinite(input.compactionEpochs)
      ? Math.max(0, Math.trunc(input.compactionEpochs))
      : 0
  const liveTokens =
    typeof input.liveTokens === "number" && Number.isFinite(input.liveTokens)
      ? Math.max(0, input.liveTokens)
      : 0
  const failingLoops =
    typeof input.consecutiveFailingToolLoops === "number" && Number.isFinite(input.consecutiveFailingToolLoops)
      ? Math.max(0, Math.trunc(input.consecutiveFailingToolLoops))
      : 0

  const hasValidLimit =
    typeof input.activeModelContextLimit === "number" &&
    Number.isFinite(input.activeModelContextLimit) &&
    input.activeModelContextLimit > 0

  const tokenRatio = hasValidLimit ? liveTokens / input.activeModelContextLimit! : null

  // 1. STALE_RESUMPTION
  const staleHard = externalOverlapRatio >= 0.5
  const staleActive = newerCommits >= 5 || externalOverlapRatio >= 0.3
  const staleSignal: AutoSplitSignalDetail = {
    kind: "STALE_RESUMPTION",
    active: staleActive,
    severity: staleHard ? "hard" : staleActive ? "moderate" : "none",
    reason: staleActive
      ? `${newerCommits} newer commit${newerCommits === 1 ? "" : "s"} and ${Math.round(externalOverlapRatio * 100)}% touched-file overlap.`
      : "Branch and touched files are within resumption bounds.",
  }

  // 2. WINDOW_FATIGUE
  const tokenFatigue = tokenRatio !== null && tokenRatio >= 0.75
  const fatigueActive = compactionEpochs >= 2 || tokenFatigue || failingLoops >= 4
  const fatigueReasons: string[] = []
  if (compactionEpochs >= 2) fatigueReasons.push(`${compactionEpochs} compaction checkpoints`)
  if (tokenFatigue && tokenRatio !== null) {
    fatigueReasons.push(`${Math.round(tokenRatio * 100)}% of active model context limit`)
  }
  if (failingLoops >= 4) fatigueReasons.push(`${failingLoops} consecutive failing tool loops`)
  const fatigueSignal: AutoSplitSignalDetail = {
    kind: "WINDOW_FATIGUE",
    active: fatigueActive,
    severity: fatigueActive ? "hard" : "none",
    reason: fatigueActive
      ? `Context fatigue detected (${fatigueReasons.join(", ")}).`
      : "Context window and tool loop health are nominal.",
  }

  // 3. TOPIC_SWITCH
  const explicitTargets =
    input.draftTargets !== undefined
      ? input.draftTargets.map((t) => normalizeRepoPath(t)).filter(Boolean)
      : extractDraftTargets(input.draftText)
  const shouldEvaluateTopic =
    input.draftHasExplicitTargets === false
      ? false
      : explicitTargets.length > 0 ||
        (input.draftTargets === undefined &&
          typeof input.draftTargetOverlapWithSessionAndCochange === "number" &&
          Number.isFinite(input.draftTargetOverlapWithSessionAndCochange))

  const topicOverlap =
    typeof input.draftTargetOverlapWithSessionAndCochange === "number" &&
    Number.isFinite(input.draftTargetOverlapWithSessionAndCochange)
      ? Math.max(0, Math.min(1, input.draftTargetOverlapWithSessionAndCochange))
      : computeTargetOverlap(explicitTargets, input.sessionAndCochangePaths ?? [])

  const topicActive = shouldEvaluateTopic && topicOverlap < 0.15
  const topicSignal: AutoSplitSignalDetail = {
    kind: "TOPIC_SWITCH",
    active: topicActive,
    severity: topicActive ? "moderate" : "none",
    reason: topicActive
      ? `Draft targets (${explicitTargets.slice(0, 3).join(", ") || "new scope"}) have ${Math.round(topicOverlap * 100)}% overlap with active work.`
      : "Draft stays aligned with active session scope.",
  }

  // 4. MULTI_SLICE_SPLIT
  const inferredModulesFromTargets =
    explicitTargets.length > 0
      ? new Set(
          explicitTargets.map((p) => {
            const parts = p.split("/").filter(Boolean)
            if (parts.length >= 2 && (parts[0] === "src" || parts[0] === "packages")) {
              return `${parts[0]}/${parts[1]}`
            }
            return parts[0] ?? p
          }),
        ).size
      : 0

  const moduleCount =
    typeof input.draftDistinctTargetModules === "number" && Number.isFinite(input.draftDistinctTargetModules)
      ? Math.max(0, Math.trunc(input.draftDistinctTargetModules))
      : input.draftTargetModules
        ? new Set(input.draftTargetModules.map((m) => m.trim()).filter(Boolean)).size
        : inferredModulesFromTargets
  const multiSliceActive = moduleCount >= 3
  const multiSliceSignal: AutoSplitSignalDetail = {
    kind: "MULTI_SLICE_SPLIT",
    active: multiSliceActive,
    severity: multiSliceActive ? "moderate" : "none",
    reason: multiSliceActive
      ? `Draft spans ${moduleCount} distinct modules; consider splitting into focused runs.`
      : "Draft targets a focused module slice.",
  }

  const signals = [staleSignal, fatigueSignal, topicSignal, multiSliceSignal] as const
  const activeSignals = signals.filter((s) => s.active).map((s) => s.kind)

  let verdict: AutoSplitVerdict = "stay"
  if (activeSignals.length >= 2 || fatigueActive || staleHard) {
    verdict = "strong_split"
  } else if (activeSignals.length === 1) {
    verdict = "suggest_split"
  }

  const reasons = signals
    .filter((s) => s.active)
    .map((s) => sanitizeHumanText(s.reason))
    .filter(Boolean)

  const gitContinuityPacket = buildGitContinuityPacket({
    repoName: input.repoName,
    branch: input.branch,
    headSha: input.headSha,
    goal: input.goal,
    verifiedFiles: input.verifiedFiles,
    unverifiedFiles: input.unverifiedFiles,
    blockers: input.blockers,
    pitfalls: input.pitfalls,
    recentCommits: input.recentCommits,
    maxTokenBudget: 599,
  })

  const afkPacket = buildHandoffPacket({
    targetHarnessId: input.targetHarnessId ?? "opencode",
    repoName: input.repoName,
    branch: input.branch,
    headSha: input.headSha,
    goal: input.goal,
    verifiedFiles: input.verifiedFiles,
    unverifiedFiles: input.unverifiedFiles,
    blockers: input.blockers,
    pitfalls: input.pitfalls,
    recentCommits: input.recentCommits,
    maxTokenBudget: 1199,
  })

  return {
    verdict,
    activeSignals,
    signals,
    tokenRatio,
    reasons,
    gitContinuityPacket,
    afkPacket,
    packet: gitContinuityPacket,
  }
}

// --- E4 6-Signal Stage-Boundary & Drift Auto-Split Engine ---

export interface E4AutoSplitInput {
  readonly repoName?: string
  readonly branch?: string | null
  readonly headSha?: string | null
  readonly workstreamNamespace?: string | null
  readonly stageFrom?: DevelopmentStage | string
  readonly stageTo?: DevelopmentStage | string
  readonly goal: string
  readonly mode?: "interactive" | "afk"
  // Signal 1: COMMIT_STAGE_CLOSED
  readonly turnIdle?: boolean
  readonly atomicCommitCount?: number
  readonly materialDirtyCount?: number
  readonly hasPassingGateReceipt?: boolean
  readonly hasClosureSignal?: boolean
  readonly draftTargetsNewSlice?: boolean
  readonly hasMidBurstTddRed?: boolean
  // Signal 2: STAGE_TRANSITION
  readonly majorLoopExitPassed?: boolean
  readonly completedDeliverableCount?: number
  readonly stepCount?: number
  readonly strongStageTransition?: boolean
  // Signal 3: INTENT_PIVOT
  readonly pivotKind?: PivotKind
  readonly conflictingStageSkill?: boolean
  readonly draftText?: string
  readonly draftTargets?: readonly string[]
  readonly draftHasExplicitTargets?: boolean
  readonly sessionAndCochangePaths?: readonly string[]
  readonly draftTargetOverlapWithSessionAndCochange?: number
  // Signal 4: STALE_RESUMPTION
  readonly newerCommits?: number
  readonly externalOverlapRatio?: number
  readonly precedentInvalidated?: boolean
  // Signal 5: WINDOW_FATIGUE
  readonly compactionEpochs?: number
  readonly liveTokens?: number
  readonly activeModelContextLimit?: number
  readonly consecutiveFailingToolLoops?: number
  // Signal 6: MULTI_SLICE_SPLIT
  readonly draftDistinctTargetModules?: number
  readonly draftTargetModules?: readonly string[]
  // Evidence fields for HandoffBundle
  readonly intentPivots?: readonly string[]
  readonly rejectedClaims?: readonly string[]
  readonly deliverables?: readonly HandoffDeliverableItem[]
  readonly recentCommits?: readonly string[]
  readonly verifiedFiles?: readonly string[]
  readonly unverifiedFiles?: readonly string[]
  readonly blockers?: readonly string[]
  readonly pitfalls?: readonly string[]
  readonly attachments?: readonly HandoffAttachmentRef[]
}

export interface E4AutoSplitSignalDetail {
  readonly kind: E4AutoSplitSignalKind
  readonly active: boolean
  readonly severity: "none" | "moderate" | "hard"
  readonly reason: string
}

export interface E4AutoSplitEvaluation {
  readonly verdict: AutoSplitVerdict
  readonly activeSignals: readonly E4AutoSplitSignalKind[]
  readonly signals: readonly E4AutoSplitSignalDetail[]
  readonly tokenRatio: number | null
  readonly reasons: readonly string[]
  readonly mode: "interactive" | "afk"
  readonly autoFork: boolean
  readonly recommendedAction: "none" | "suggest_pill" | "auto_fork"
  readonly handoffManifest: HandoffManifestResult
}

export function evaluateStageBoundaryAutoSplit(input: E4AutoSplitInput): E4AutoSplitEvaluation {
  const mode: "interactive" | "afk" = input.mode === "afk" ? "afk" : "interactive"
  const atomicCommitCount = Math.max(0, Math.trunc(input.atomicCommitCount ?? 0))
  const materialDirtyCount = Math.max(0, Math.trunc(input.materialDirtyCount ?? 0))
  const completedDeliverableCount = Math.max(0, Math.trunc(input.completedDeliverableCount ?? 0))
  const stepCount = Math.max(0, Math.trunc(input.stepCount ?? 0))

  const newerCommits =
    typeof input.newerCommits === "number" && Number.isFinite(input.newerCommits)
      ? Math.max(0, Math.trunc(input.newerCommits))
      : 0
  const externalOverlapRatio =
    typeof input.externalOverlapRatio === "number" && Number.isFinite(input.externalOverlapRatio)
      ? Math.max(0, Math.min(1, input.externalOverlapRatio))
      : 0
  const compactionEpochs =
    typeof input.compactionEpochs === "number" && Number.isFinite(input.compactionEpochs)
      ? Math.max(0, Math.trunc(input.compactionEpochs))
      : 0
  const liveTokens =
    typeof input.liveTokens === "number" && Number.isFinite(input.liveTokens)
      ? Math.max(0, input.liveTokens)
      : 0
  const failingLoops =
    typeof input.consecutiveFailingToolLoops === "number" && Number.isFinite(input.consecutiveFailingToolLoops)
      ? Math.max(0, Math.trunc(input.consecutiveFailingToolLoops))
      : 0

  const hasValidLimit =
    typeof input.activeModelContextLimit === "number" &&
    Number.isFinite(input.activeModelContextLimit) &&
    input.activeModelContextLimit > 0
  const tokenRatio = hasValidLimit ? liveTokens / input.activeModelContextLimit! : null

  // 1. COMMIT_STAGE_CLOSED (guarded against mid-burst TDD: red / dirty tree / active turn)
  const commitClosedActive =
    input.turnIdle === true &&
    atomicCommitCount >= 1 &&
    materialDirtyCount === 0 &&
    input.hasPassingGateReceipt === true &&
    (input.hasClosureSignal === true || input.draftTargetsNewSlice === true) &&
    input.hasMidBurstTddRed !== true
  const commitClosedSignal: E4AutoSplitSignalDetail = {
    kind: "COMMIT_STAGE_CLOSED",
    active: commitClosedActive,
    severity: commitClosedActive ? "hard" : "none",
    reason: commitClosedActive
      ? `Turn idle after ${atomicCommitCount} atomic commit(s) on clean tree with passing verification gate.`
      : input.hasMidBurstTddRed
        ? "Mid-burst TDD: red commit active; deferring split until closure."
        : "Commit stage closure criteria not met.",
  }

  // 2. STAGE_TRANSITION
  const stageTransitionActive =
    input.majorLoopExitPassed === true && (completedDeliverableCount >= 2 || stepCount >= 10)
  const stageTransitionHard = stageTransitionActive && input.strongStageTransition === true
  const stageTransitionSignal: E4AutoSplitSignalDetail = {
    kind: "STAGE_TRANSITION",
    active: stageTransitionActive,
    severity: stageTransitionHard ? "hard" : stageTransitionActive ? "moderate" : "none",
    reason: stageTransitionActive
      ? `Major WorkflowLoop exit gate passed (${completedDeliverableCount} deliverable(s), ${stepCount} steps).`
      : "No major stage transition boundary reached.",
  }

  // 3. INTENT_PIVOT
  const explicitTargets =
    input.draftTargets !== undefined
      ? input.draftTargets.map((t) => normalizeRepoPath(t)).filter(Boolean)
      : extractDraftTargets(input.draftText)
  const shouldEvaluateTopic =
    input.draftHasExplicitTargets === false
      ? false
      : explicitTargets.length > 0 ||
        (input.draftTargets === undefined &&
          typeof input.draftTargetOverlapWithSessionAndCochange === "number" &&
          Number.isFinite(input.draftTargetOverlapWithSessionAndCochange))
  const topicOverlap =
    typeof input.draftTargetOverlapWithSessionAndCochange === "number" &&
    Number.isFinite(input.draftTargetOverlapWithSessionAndCochange)
      ? Math.max(0, Math.min(1, input.draftTargetOverlapWithSessionAndCochange))
      : computeTargetOverlap(explicitTargets, input.sessionAndCochangePaths ?? [])

  const isRejectPivot = input.pivotKind === "reject"
  const lowPathOverlapPivot = shouldEvaluateTopic && topicOverlap < 0.15
  const intentPivotActive = isRejectPivot || input.conflictingStageSkill === true || lowPathOverlapPivot
  const intentPivotHard = isRejectPivot
  const intentPivotSignal: E4AutoSplitSignalDetail = {
    kind: "INTENT_PIVOT",
    active: intentPivotActive,
    severity: intentPivotHard ? "hard" : intentPivotActive ? "moderate" : "none",
    reason: isRejectPivot
      ? "Human turn rejected prior premise/approach."
      : input.conflictingStageSkill
        ? "Conflicting stage skill invoked relative to current loop."
        : lowPathOverlapPivot
          ? `Draft targets have ${Math.round(topicOverlap * 100)}% overlap with active workstream paths.`
          : "Turn intent remains aligned with active workstream.",
  }

  // 4. STALE_RESUMPTION
  const staleHard = externalOverlapRatio >= 0.5 || input.precedentInvalidated === true
  const staleActive = newerCommits >= 5 || externalOverlapRatio >= 0.3 || input.precedentInvalidated === true
  const staleSignal: E4AutoSplitSignalDetail = {
    kind: "STALE_RESUMPTION",
    active: staleActive,
    severity: staleHard ? "hard" : staleActive ? "moderate" : "none",
    reason: input.precedentInvalidated
      ? "Precedent WorkflowLoop gate failed or invalidated downstream artifacts."
      : staleActive
        ? `${newerCommits} external commit(s) and ${Math.round(externalOverlapRatio * 100)}% touched-path drift.`
        : "Active workstream and precedent gates remain valid.",
  }

  // 5. WINDOW_FATIGUE
  const tokenFatigue = tokenRatio !== null && tokenRatio >= 0.75
  const fatigueActive = compactionEpochs >= 2 || tokenFatigue || failingLoops >= 4
  const fatigueReasons: string[] = []
  if (compactionEpochs >= 2) fatigueReasons.push(`${compactionEpochs} compaction checkpoints`)
  if (tokenFatigue && tokenRatio !== null) fatigueReasons.push(`${Math.round(tokenRatio * 100)}% context usage`)
  if (failingLoops >= 4) fatigueReasons.push(`${failingLoops} failing tool loops`)
  const fatigueSignal: E4AutoSplitSignalDetail = {
    kind: "WINDOW_FATIGUE",
    active: fatigueActive,
    severity: fatigueActive ? "hard" : "none",
    reason: fatigueActive
      ? `Context fatigue detected (${fatigueReasons.join(", ")}).`
      : "Context window and tool loop health are nominal.",
  }

  // 6. MULTI_SLICE_SPLIT
  const inferredModules =
    explicitTargets.length > 0
      ? new Set(
          explicitTargets.map((p) => {
            const parts = p.split("/").filter(Boolean)
            if (parts.length >= 2 && (parts[0] === "src" || parts[0] === "packages")) {
              return `${parts[0]}/${parts[1]}`
            }
            return parts[0] ?? p
          }),
        ).size
      : 0
  const moduleCount =
    typeof input.draftDistinctTargetModules === "number" && Number.isFinite(input.draftDistinctTargetModules)
      ? Math.max(0, Math.trunc(input.draftDistinctTargetModules))
      : input.draftTargetModules
        ? new Set(input.draftTargetModules.map((m) => m.trim()).filter(Boolean)).size
        : inferredModules
  const multiSliceActive = moduleCount >= 3
  const multiSliceSignal: E4AutoSplitSignalDetail = {
    kind: "MULTI_SLICE_SPLIT",
    active: multiSliceActive,
    severity: multiSliceActive ? "moderate" : "none",
    reason: multiSliceActive
      ? `Draft targets ${moduleCount} distinct modules simultaneously.`
      : "Draft targets a focused module slice.",
  }

  const signals = [
    commitClosedSignal,
    stageTransitionSignal,
    intentPivotSignal,
    staleSignal,
    fatigueSignal,
    multiSliceSignal,
  ] as const
  const activeSignals = signals.filter((s) => s.active).map((s) => s.kind)
  const hasHardSignal = signals.some((s) => s.severity === "hard")

  let verdict: AutoSplitVerdict = "stay"
  if (activeSignals.length >= 2 || hasHardSignal) {
    verdict = "strong_split"
  } else if (activeSignals.length === 1) {
    verdict = "suggest_split"
  }

  const autoFork = mode === "afk" && verdict === "strong_split" && input.hasMidBurstTddRed !== true
  const recommendedAction: E4AutoSplitEvaluation["recommendedAction"] =
    verdict === "stay" ? "none" : autoFork ? "auto_fork" : "suggest_pill"

  const reasons = signals
    .filter((s) => s.active)
    .map((s) => s.reason)
    .filter(Boolean)

  const handoffManifest = buildEvidenceFirstHandoffManifest({
    repoName: input.repoName,
    branch: input.branch,
    headSha: input.headSha,
    workstreamNamespace: input.workstreamNamespace,
    stageFrom: input.stageFrom,
    stageTo: input.stageTo,
    triggerSignal: activeSignals[0] ?? "STAGE_TRANSITION",
    intentPivots: input.intentPivots,
    rejectedClaims: input.rejectedClaims,
    deliverables: input.deliverables,
    recentCommits: input.recentCommits,
    verifiedFiles: input.verifiedFiles,
    unverifiedFiles: input.unverifiedFiles,
    blockers: input.blockers,
    pitfalls: input.pitfalls,
    attachments: input.attachments,
    draftText: input.draftText ?? input.goal,
  })

  return {
    verdict,
    activeSignals,
    signals,
    tokenRatio,
    reasons,
    mode,
    autoFork,
    recommendedAction,
    handoffManifest,
  }
}
