import { normalizeRepoPath } from "./errors.ts"
import { buildGitContinuityPacket, buildHandoffPacket, type GitContinuityPacket, type HandoffPacket } from "./handoff.ts"
import { sanitizeHumanText } from "./sanitize.ts"
import type { AutoSplitSignalKind, AutoSplitVerdict } from "./types.ts"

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

const EXPLICIT_PATH_TOKEN_RE = /(?:[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+|[A-Za-z0-9_.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|sql|json|md|toml|yaml|yml))/g

function extractDraftTargets(draftText: string | undefined): string[] {
  if (!draftText) return []
  const matches = draftText.match(EXPLICIT_PATH_TOKEN_RE) ?? []
  const unique = new Set<string>()
  for (const m of matches) {
    const norm = normalizeRepoPath(m)
    if (norm) unique.add(norm)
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
