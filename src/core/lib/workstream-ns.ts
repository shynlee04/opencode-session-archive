import { normalizeRepoPath } from "./errors.ts"
import { mintWorkstreamId } from "./ids.ts"
import type { AssignmentState, DevelopmentStage } from "./types.ts"

export const DEFAULT_THETA_JOIN = 0.3
export const DEFAULT_DELTA_MARGIN = 0.15
const CONTINUATION_24H_MS = 24 * 60 * 60 * 1000
const HANDOFF_72H_MS = 72 * 60 * 60 * 1000

export const DEFAULT_REPO_STOPWORDS: ReadonlySet<string> = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "branch",
  "bug",
  "build",
  "by",
  "check",
  "code",
  "commit",
  "continue",
  "debug",
  "do",
  "docs",
  "error",
  "fail",
  "failed",
  "file",
  "files",
  "fix",
  "for",
  "from",
  "go",
  "help",
  "how",
  "in",
  "into",
  "is",
  "issue",
  "it",
  "keep",
  "lint",
  "main",
  "make",
  "next",
  "of",
  "on",
  "opencode",
  "or",
  "please",
  "proceed",
  "repo",
  "resume",
  "run",
  "session",
  "sqlite",
  "step",
  "test",
  "tests",
  "that",
  "the",
  "this",
  "to",
  "typecheck",
  "update",
  "why",
  "with",
  "work",
])

const BARE_CONTINUATION_RE =
  /^(?:please\s+)?(?:continue|resume|proceed|keep\s+going|go\s+on|next(?:\s+step)?|carry\s+on)(?:\s+with(?:\s+this|\s+that|\s+it)?)?[.!?]*$/i

export interface WorkstreamCandidate {
  readonly workstreamId: string
  readonly slug: string
  readonly title: string
  readonly stage: DevelopmentStage
  readonly lastActiveAt: number
  readonly branch?: string | null
  readonly ticketRefs?: readonly string[]
  readonly artifactRefs?: readonly string[]
  readonly keywords?: readonly string[]
  readonly citedPaths?: readonly string[]
}

export interface WorkstreamAssignInput {
  readonly projectSlug: string
  readonly promptText: string
  readonly stage: DevelopmentStage
  readonly nowMs?: number
  readonly activeWorkstreams?: readonly WorkstreamCandidate[]
  readonly explicitWorkstreamId?: string | null
  readonly explicitWorkstreamSlug?: string | null
  readonly branch?: string | null
  readonly defaultBranch?: string | null
  readonly ticketRefs?: readonly string[]
  readonly citedArtifactPaths?: readonly string[]
  readonly citedPaths?: readonly string[]
  readonly repoStopwords?: readonly string[]
  readonly vectorScores?: Readonly<Record<string, number>>
  readonly existingStageSequence?: number
  readonly thetaJoin?: number
  readonly deltaMargin?: number
}

export type WorkstreamMatchMethod =
  | "explicit_split"
  | "branch_or_ticket"
  | "artifact_handoff"
  | "single_active_continue"
  | "hybrid_disambiguated"
  | "ambiguous_tie"
  | "new_workstream"

export interface NamespaceAssignment {
  readonly canonicalNamespace: string
  readonly projectSlug: string
  readonly workstreamSlug: string
  readonly stage: DevelopmentStage
  readonly sequence: number
  readonly workstreamId: string | null
  readonly assignmentState: AssignmentState
  readonly candidateWorkstreamIds: readonly string[]
  readonly confidence: number
  readonly matchMethod: WorkstreamMatchMethod
  readonly isNewWorkstream: boolean
  readonly filteredQueryTokens: readonly string[]
}

function slugify(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "")
  return cleaned || fallback
}

function deterministicHex8(seed: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, "0")
}

function tokenizeFiltered(text: string, stopwords: ReadonlySet<string>): string[] {
  const rawTokens = text
    .toLowerCase()
    .split(/[^a-z0-9_.-]+/)
    .map((t) => t.replace(/^[._-]+|[._-]+$/g, ""))
    .filter((t) => t.length >= 2)
  const unique = new Set<string>()
  for (const tok of rawTokens) {
    if (!stopwords.has(tok)) {
      unique.add(tok)
    }
  }
  return [...unique]
}

function formatNamespace(
  projectSlug: string,
  workstreamSlug: string,
  stage: DevelopmentStage,
  sequence: number,
): string {
  const seqStr = String(Math.max(1, Math.trunc(sequence))).padStart(2, "0")
  return `${projectSlug}/${workstreamSlug}/${stage}#${seqStr}`
}

function isNonDefaultBranch(branch: string | null | undefined, defaultBranch: string | null | undefined): string | null {
  const trimmed = (branch ?? "").trim()
  if (!trimmed) return null
  const def = (defaultBranch ?? "main").trim()
  if (trimmed === def || trimmed === "main" || trimmed === "master" || trimmed === "develop") {
    return null
  }
  return trimmed
}

function deriveNewWorkstreamSlug(
  promptTokens: readonly string[],
  featureBranch: string | null,
  stage: DevelopmentStage,
): string {
  if (featureBranch) {
    return slugify(featureBranch.replace(/^(?:feat|fix|chore|docs|refactor|epic)\//i, ""), "workstream")
  }
  if (promptTokens.length > 0) {
    return slugify(promptTokens.slice(0, 5).join("-"), `work-${stage}`)
  }
  return slugify(`work-${stage}`, "workstream")
}

export function assignWorkstreamNamespace(input: WorkstreamAssignInput): NamespaceAssignment {
  const projectSlug = slugify(input.projectSlug, "project")
  const stage = input.stage
  const nextSeq = Math.max(1, Math.trunc(input.existingStageSequence ?? 0) + 1)
  const nowMs = typeof input.nowMs === "number" && Number.isFinite(input.nowMs) ? input.nowMs : Date.now()
  const activeWorkstreams = input.activeWorkstreams ?? []
  const thetaJoin = input.thetaJoin ?? DEFAULT_THETA_JOIN
  const deltaMargin = input.deltaMargin ?? DEFAULT_DELTA_MARGIN

  const stopwords = new Set(DEFAULT_REPO_STOPWORDS)
  for (const extra of input.repoStopwords ?? []) {
    const clean = extra.trim().toLowerCase()
    if (clean) stopwords.add(clean)
  }

  const filteredQueryTokens = tokenizeFiltered(input.promptText, stopwords)

  // Precedence 1: Explicit split / lineage metadata (confidence = 1.0)
  if (input.explicitWorkstreamId && input.explicitWorkstreamId.trim()) {
    const matched = activeWorkstreams.find((w) => w.workstreamId === input.explicitWorkstreamId)
    const wsSlug = slugify(input.explicitWorkstreamSlug ?? matched?.slug ?? "workstream", "workstream")
    return {
      canonicalNamespace: formatNamespace(projectSlug, wsSlug, stage, nextSeq),
      projectSlug,
      workstreamSlug: wsSlug,
      stage,
      sequence: nextSeq,
      workstreamId: input.explicitWorkstreamId.trim(),
      assignmentState: "confirmed",
      candidateWorkstreamIds: [input.explicitWorkstreamId.trim()],
      confidence: 1.0,
      matchMethod: "explicit_split",
      isNewWorkstream: false,
      filteredQueryTokens,
    }
  }

  // Precedence 2: Non-default branch / ticket / trailer match (0.95)
  const featureBranch = isNonDefaultBranch(input.branch, input.defaultBranch)
  const ticketSet = new Set((input.ticketRefs ?? []).map((t) => t.trim().toUpperCase()).filter(Boolean))
  const branchTicketMatches = activeWorkstreams.filter((ws) => {
    if (featureBranch && ws.branch && ws.branch.trim() === featureBranch) {
      return true
    }
    if (ticketSet.size > 0 && ws.ticketRefs) {
      return ws.ticketRefs.some((t) => ticketSet.has(t.trim().toUpperCase()))
    }
    return false
  })
  if (branchTicketMatches.length === 1) {
    const winner = branchTicketMatches[0]!
    const wsSlug = slugify(winner.slug, "workstream")
    return {
      canonicalNamespace: formatNamespace(projectSlug, wsSlug, stage, nextSeq),
      projectSlug,
      workstreamSlug: wsSlug,
      stage,
      sequence: nextSeq,
      workstreamId: winner.workstreamId,
      assignmentState: "confirmed",
      candidateWorkstreamIds: [winner.workstreamId],
      confidence: 0.95,
      matchMethod: "branch_or_ticket",
      isNewWorkstream: false,
      filteredQueryTokens,
    }
  }

  // Precedence 3: Artifact / handoff reference within 72h (0.90)
  const citedArtifactSet = new Set(
    (input.citedArtifactPaths ?? []).map((p) => normalizeRepoPath(p)).filter(Boolean),
  )
  if (citedArtifactSet.size > 0) {
    const artifactMatches = activeWorkstreams.filter((ws) => {
      if (nowMs - ws.lastActiveAt > HANDOFF_72H_MS) return false
      return (ws.artifactRefs ?? []).some((ref) => citedArtifactSet.has(normalizeRepoPath(ref)))
    })
    if (artifactMatches.length === 1) {
      const winner = artifactMatches[0]!
      const wsSlug = slugify(winner.slug, "workstream")
      return {
        canonicalNamespace: formatNamespace(projectSlug, wsSlug, stage, nextSeq),
        projectSlug,
        workstreamSlug: wsSlug,
        stage,
        sequence: nextSeq,
        workstreamId: winner.workstreamId,
        assignmentState: "confirmed",
        candidateWorkstreamIds: [winner.workstreamId],
        confidence: 0.9,
        matchMethod: "artifact_handoff",
        isNewWorkstream: false,
        filteredQueryTokens,
      }
    }
  }

  // Precedence 4: Disambiguated zero-commit continuation
  const recent24h = [...activeWorkstreams]
    .filter((ws) => nowMs - ws.lastActiveAt <= CONTINUATION_24H_MS)
    .sort((a, b) => b.lastActiveAt - a.lastActiveAt || a.workstreamId.localeCompare(b.workstreamId))

  const isBareContinue = BARE_CONTINUATION_RE.test(input.promptText.trim())
  const hasVectorScores =
    input.vectorScores !== undefined && Object.keys(input.vectorScores).length > 0
  const citedPathSet = new Set((input.citedPaths ?? []).map((p) => normalizeRepoPath(p)).filter(Boolean))

  if (isBareContinue || (filteredQueryTokens.length === 0 && !hasVectorScores && citedPathSet.size === 0)) {
    if (recent24h.length === 1) {
      const only = recent24h[0]!
      const wsSlug = slugify(only.slug, "workstream")
      return {
        canonicalNamespace: formatNamespace(projectSlug, wsSlug, stage, nextSeq),
        projectSlug,
        workstreamSlug: wsSlug,
        stage,
        sequence: nextSeq,
        workstreamId: only.workstreamId,
        assignmentState: "confirmed",
        candidateWorkstreamIds: [only.workstreamId],
        confidence: 0.85,
        matchMethod: "single_active_continue",
        isNewWorkstream: false,
        filteredQueryTokens,
      }
    }
    if (recent24h.length >= 2) {
      const topTwoIds = recent24h.slice(0, 2).map((ws) => ws.workstreamId)
      return {
        canonicalNamespace: formatNamespace(projectSlug, "ambiguous", stage, nextSeq),
        projectSlug,
        workstreamSlug: "ambiguous",
        stage,
        sequence: nextSeq,
        workstreamId: null,
        assignmentState: "ambiguous",
        candidateWorkstreamIds: topTwoIds,
        confidence: 0.5,
        matchMethod: "ambiguous_tie",
        isNewWorkstream: false,
        filteredQueryTokens,
      }
    }
  }

  if (activeWorkstreams.length > 0 && (filteredQueryTokens.length > 0 || hasVectorScores || citedPathSet.size > 0)) {
    const queryTokenSet = new Set(filteredQueryTokens)
    const scored = activeWorkstreams
      .map((ws) => {
        const wsTokens = new Set([
          ...tokenizeFiltered(ws.title, stopwords),
          ...tokenizeFiltered(ws.slug.replace(/-/g, " "), stopwords),
          ...(ws.keywords ?? []).map((k) => k.trim().toLowerCase()).filter((k) => k.length >= 2 && !stopwords.has(k)),
        ])
        let lexicalHits = 0
        for (const tok of queryTokenSet) {
          if (wsTokens.has(tok)) lexicalHits += 1
        }
        const lexicalScore = queryTokenSet.size > 0 ? lexicalHits / queryTokenSet.size : 0

        let pathHits = 0
        const wsPaths = new Set((ws.citedPaths ?? []).map((p) => normalizeRepoPath(p)).filter(Boolean))
        for (const p of citedPathSet) {
          if (wsPaths.has(p)) pathHits += 1
        }
        const pathScore = citedPathSet.size > 0 ? pathHits / citedPathSet.size : 0

        const rawVec = input.vectorScores?.[ws.workstreamId]
        const vecScore = typeof rawVec === "number" && Number.isFinite(rawVec)
          ? Math.max(0, Math.min(1, rawVec))
          : null

        const combined = vecScore !== null
          ? lexicalScore * 0.45 + vecScore * 0.45 + pathScore * 0.1
          : citedPathSet.size > 0
            ? lexicalScore * 0.75 + pathScore * 0.25
            : lexicalScore

        return { ws, score: combined }
      })
      .sort(
        (a, b) =>
          b.score - a.score ||
          b.ws.lastActiveAt - a.ws.lastActiveAt ||
          a.ws.workstreamId.localeCompare(b.ws.workstreamId),
      )

    const top = scored[0]
    const second = scored[1]
    if (top && top.score >= thetaJoin) {
      const margin = second ? top.score - second.score : top.score
      if (second && margin < deltaMargin) {
        return {
          canonicalNamespace: formatNamespace(projectSlug, "ambiguous", stage, nextSeq),
          projectSlug,
          workstreamSlug: "ambiguous",
          stage,
          sequence: nextSeq,
          workstreamId: null,
          assignmentState: "ambiguous",
          candidateWorkstreamIds: [top.ws.workstreamId, second.ws.workstreamId],
          confidence: Number(top.score.toFixed(3)),
          matchMethod: "ambiguous_tie",
          isNewWorkstream: false,
          filteredQueryTokens,
        }
      }
      const wsSlug = slugify(top.ws.slug, "workstream")
      return {
        canonicalNamespace: formatNamespace(projectSlug, wsSlug, stage, nextSeq),
        projectSlug,
        workstreamSlug: wsSlug,
        stage,
        sequence: nextSeq,
        workstreamId: top.ws.workstreamId,
        assignmentState: "confirmed",
        candidateWorkstreamIds: [top.ws.workstreamId],
        confidence: Number(Math.min(0.95, top.score).toFixed(3)),
        matchMethod: "hybrid_disambiguated",
        isNewWorkstream: false,
        filteredQueryTokens,
      }
    }
  }

  // Precedence 5: Mint new Workstream
  const newSlug = deriveNewWorkstreamSlug(filteredQueryTokens, featureBranch, stage)
  const newId = mintWorkstreamId(newSlug, deterministicHex8(`${projectSlug}|${newSlug}|${nowMs}`))
  return {
    canonicalNamespace: formatNamespace(projectSlug, newSlug, stage, nextSeq),
    projectSlug,
    workstreamSlug: newSlug,
    stage,
    sequence: nextSeq,
    workstreamId: newId,
    assignmentState: "confirmed",
    candidateWorkstreamIds: [newId],
    confidence: 0.8,
    matchMethod: "new_workstream",
    isNewWorkstream: true,
    filteredQueryTokens,
  }
}
