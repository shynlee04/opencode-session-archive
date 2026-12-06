import type {
  ConflictVerdict,
  DocFactVerdict,
  MultiFactorStalenessVerdict,
  PalaceHall,
} from "./types.ts"

export const DEFAULT_VECTOR_RELEVANCE_FLOOR = 0.25
export const DEFAULT_FALLBACK_VECTOR_RELEVANCE_FLOOR = 0.20
export const theta_vec_fallback = DEFAULT_FALLBACK_VECTOR_RELEVANCE_FLOOR
export const FALLBACK_DENSE_EMBED_MODEL = "fallback:local-dense-384"
export const DEFAULT_TRIGRAM_RELEVANCE_FLOOR = 0.15
export const DEFAULT_RRF_K = 60

export function resolveVectorRelevanceFloor(embedModel?: string | null): number {
  const clean = (embedModel ?? "").trim().toLowerCase()
  if (clean === FALLBACK_DENSE_EMBED_MODEL || clean.startsWith("fallback:")) {
    return theta_vec_fallback
  }
  return DEFAULT_VECTOR_RELEVANCE_FLOOR
}

export const PALACE_WEIGHT_VECTOR = 1.0
export const PALACE_WEIGHT_BM25 = 1.0
export const PALACE_WEIGHT_GRAPH_TUNNEL = 0.35
export const ACTIVE_WING_TIE_BREAK_WEIGHT = 1.05

export type PalaceBadge =
  | "ACTIVE_WING"
  | "CROSS_WING_TUNNEL"
  | "TUNNEL_STRUCTURAL"
  | "TUNNEL_SIMILAR"
  | "GROUNDED"
  | "PARTIAL_DRIFT"
  | "BEHIND_CLEAN"
  | "CONTRADICTS_CODE"
  | "SUPERSEDED"
  | "PRECEDENT_INVALIDATED"
  | "HISTORICAL"
  | "CONFLICT"

export interface PalaceRankCandidate {
  readonly id: string
  readonly entityKind?: string
  readonly entityId?: string
  readonly wingProjectId?: string
  readonly roomId?: string
  readonly hall?: PalaceHall
  readonly title?: string
  readonly snippet?: string
  readonly text?: string
  readonly vectorCosine?: number | null
  readonly bm25Score?: number | null
  readonly trigramSimilarity?: number | null
  readonly graphHop?: number | null
  readonly graphEdgeWeight?: number | null
  readonly isTunnel?: boolean
  readonly tunnelKind?: "tunnel_structural" | "tunnel_similar" | null
  readonly tunnelScore?: number | null
  readonly validTo?: number | null
  readonly factVerdict?: DocFactVerdict | null
  readonly stalenessVerdict?: MultiFactorStalenessVerdict | null
  readonly conflictState?: ConflictVerdict | null
  readonly updatedAt?: number | null
}

export interface FourSignalRrfInput {
  readonly candidates: readonly PalaceRankCandidate[]
  readonly queryText?: string
  readonly activeWingProjectId?: string
  readonly embedModel?: string | null
  readonly thetaVec?: number
  readonly thetaVecFallback?: number
  readonly thetaTri?: number
  readonly rrfK?: number
  readonly includeHistory?: boolean
  readonly limit?: number
}

export interface RankedPalaceHit {
  readonly id: string
  readonly entityKind?: string
  readonly entityId?: string
  readonly wingProjectId?: string
  readonly roomId?: string
  readonly hall?: PalaceHall
  readonly title?: string
  readonly snippet?: string
  readonly score: number
  readonly rrfBaseScore: number
  readonly validityGroundingWeight: number
  readonly vectorRank: number | null
  readonly bm25Rank: number | null
  readonly graphTunnelRank: number | null
  readonly vectorCosine: number | null
  readonly bm25Score: number | null
  readonly trigramSimilarity: number
  readonly passedRelevanceGate: boolean
  readonly relevanceSource: "vector" | "bm25" | "trigram"
  readonly badges: readonly PalaceBadge[]
  readonly isHistoricalOrContradicted: boolean
}

function extractCharTrigrams(raw: string): Set<string> {
  const normalized = raw
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
  if (!normalized) return new Set()
  const padded = normalized.length < 3 ? ` ${normalized} ` : normalized
  const grams = new Set<string>()
  if (padded.length < 3) {
    grams.add(padded)
    return grams
  }
  for (let i = 0; i <= padded.length - 3; i += 1) {
    grams.add(padded.slice(i, i + 3))
  }
  return grams
}

export function charTrigramSimilarity(a: string, b: string): number {
  const gramsA = extractCharTrigrams(a)
  const gramsB = extractCharTrigrams(b)
  if (gramsA.size === 0 || gramsB.size === 0) return 0
  let intersection = 0
  const [smaller, larger] = gramsA.size <= gramsB.size ? [gramsA, gramsB] : [gramsB, gramsA]
  for (const gram of smaller) {
    if (larger.has(gram)) intersection += 1
  }
  const union = gramsA.size + gramsB.size - intersection
  return union > 0 ? intersection / union : 0
}

function isCandidateExcludedByDefaultHistory(c: PalaceRankCandidate): boolean {
  return (
    c.validTo != null ||
    c.stalenessVerdict === "SUPERSEDED" ||
    c.stalenessVerdict === "PRECEDENT_INVALIDATED"
  )
}

function isCandidateHistoricalOrContradicted(c: PalaceRankCandidate): boolean {
  return isCandidateExcludedByDefaultHistory(c) || c.factVerdict === "CONTRADICTS_CODE"
}

function computeValidityGroundingWeight(
  c: PalaceRankCandidate,
  activeWingProjectId: string | undefined,
): { readonly weight: number; readonly badges: PalaceBadge[] } {
  const badges: PalaceBadge[] = []
  const inActiveWing = Boolean(activeWingProjectId && c.wingProjectId === activeWingProjectId)
  if (inActiveWing) badges.push("ACTIVE_WING")
  if (c.isTunnel || c.tunnelKind) {
    badges.push("CROSS_WING_TUNNEL")
    if (c.tunnelKind === "tunnel_structural") badges.push("TUNNEL_STRUCTURAL")
    else if (c.tunnelKind === "tunnel_similar") badges.push("TUNNEL_SIMILAR")
  }

  let baseWeight = 1.0

  if (c.factVerdict === "CONTRADICTS_CODE") {
    badges.push("CONTRADICTS_CODE")
    baseWeight = Math.min(baseWeight, 0.3)
  } else if (c.factVerdict === "PARTIAL_DRIFT") {
    badges.push("PARTIAL_DRIFT")
    baseWeight = Math.min(baseWeight, 0.75)
  } else if (c.factVerdict === "GROUNDED") {
    badges.push("GROUNDED")
  }

  if (c.stalenessVerdict === "SUPERSEDED") {
    badges.push("SUPERSEDED")
    baseWeight = Math.min(baseWeight, 0.25)
  } else if (c.stalenessVerdict === "PRECEDENT_INVALIDATED") {
    badges.push("PRECEDENT_INVALIDATED")
    baseWeight = Math.min(baseWeight, 0.35)
  } else if (c.stalenessVerdict === "PARTIAL_DRIFT") {
    if (!badges.includes("PARTIAL_DRIFT")) badges.push("PARTIAL_DRIFT")
    baseWeight = Math.min(baseWeight, 0.75)
  } else if (c.stalenessVerdict === "BEHIND_CLEAN") {
    badges.push("BEHIND_CLEAN")
    baseWeight = Math.min(baseWeight, 0.95)
  }

  if (c.validTo != null) {
    badges.push("HISTORICAL")
    baseWeight = Math.min(baseWeight, 0.25)
  }

  if (c.conflictState && c.conflictState !== "NONE") {
    badges.push("CONFLICT")
    if (c.conflictState === "DECISION_CONTRADICTION" || c.conflictState === "GATE_REGRESSION") {
      baseWeight = Math.min(baseWeight, 0.4)
    } else if (c.conflictState === "ARTIFACT_CODE_CONTRADICTION") {
      baseWeight = Math.min(baseWeight, 0.3)
    } else {
      baseWeight = Math.min(baseWeight, 0.8)
    }
  }

  const finalWeight = inActiveWing ? baseWeight * ACTIVE_WING_TIE_BREAK_WEIGHT : baseWeight
  return { weight: finalWeight, badges }
}

interface GatedCandidate {
  readonly candidate: PalaceRankCandidate
  readonly vectorCosine: number | null
  readonly bm25Score: number | null
  readonly trigramSimilarity: number
  readonly vecPass: boolean
  readonly bm25Pass: boolean
  readonly triPass: boolean
  readonly relevanceSource: "vector" | "bm25" | "trigram"
  readonly graphProximityStrength: number | null
  readonly historicalOrContradicted: boolean
}

export function fusePalaceHybridScores(input: FourSignalRrfInput): readonly RankedPalaceHit[] {
  const defaultFloor =
    input.embedModel && input.embedModel.trim().toLowerCase().startsWith("fallback:")
      ? (input.thetaVecFallback ?? theta_vec_fallback)
      : resolveVectorRelevanceFloor(input.embedModel)
  const thetaVec = input.thetaVec ?? defaultFloor
  const thetaTri = input.thetaTri ?? DEFAULT_TRIGRAM_RELEVANCE_FLOOR
  const rrfK = Math.max(1, Math.trunc(input.rrfK ?? DEFAULT_RRF_K))
  const includeHistory = input.includeHistory === true
  const queryText = input.queryText?.trim() ?? ""
  const limit =
    input.limit !== undefined ? Math.max(1, Math.trunc(input.limit)) : input.candidates.length

  const gated: GatedCandidate[] = []

  for (const candidate of input.candidates) {
    const historicalOrContradicted = isCandidateHistoricalOrContradicted(candidate)
    if (!includeHistory && isCandidateExcludedByDefaultHistory(candidate)) {
      continue
    }

    const vectorCosine =
      typeof candidate.vectorCosine === "number" && Number.isFinite(candidate.vectorCosine)
        ? candidate.vectorCosine
        : null
    const bm25Score =
      typeof candidate.bm25Score === "number" && Number.isFinite(candidate.bm25Score)
        ? candidate.bm25Score
        : null

    let trigramSim = 0
    if (typeof candidate.trigramSimilarity === "number" && Number.isFinite(candidate.trigramSimilarity)) {
      trigramSim = Math.max(0, Math.min(1, candidate.trigramSimilarity))
    } else if (queryText) {
      const candidateText = [candidate.title, candidate.snippet, candidate.text]
        .filter((s): s is string => typeof s === "string" && s.length > 0)
        .join(" ")
      if (candidateText) {
        trigramSim = charTrigramSimilarity(queryText, candidateText)
      }
    }

    const vecPass = vectorCosine !== null && vectorCosine >= thetaVec
    const bm25Pass = bm25Score !== null && bm25Score > 0
    const triPass = trigramSim >= thetaTri

    // Mandatory Relevance Gate: zero-relevance graphHop=1 neighbors NEVER enter RRF
    if (!vecPass && !bm25Pass && !triPass) {
      continue
    }

    const relevanceSource: "vector" | "bm25" | "trigram" = vecPass
      ? "vector"
      : bm25Pass
        ? "bm25"
        : "trigram"

    let graphProximityStrength: number | null = null
    if (candidate.isTunnel || candidate.tunnelKind) {
      const weight =
        typeof candidate.tunnelScore === "number" && Number.isFinite(candidate.tunnelScore)
          ? candidate.tunnelScore
          : typeof candidate.graphEdgeWeight === "number" && Number.isFinite(candidate.graphEdgeWeight)
            ? candidate.graphEdgeWeight
            : 0.9
      graphProximityStrength = Math.max(0.01, weight)
    } else if (
      typeof candidate.graphHop === "number" &&
      Number.isFinite(candidate.graphHop) &&
      candidate.graphHop > 0
    ) {
      const hopWeight =
        typeof candidate.graphEdgeWeight === "number" && Number.isFinite(candidate.graphEdgeWeight)
          ? candidate.graphEdgeWeight
          : 1.0
      graphProximityStrength = Math.max(0.01, hopWeight / candidate.graphHop)
    }

    gated.push({
      candidate,
      vectorCosine,
      bm25Score,
      trigramSimilarity: trigramSim,
      vecPass,
      bm25Pass,
      triPass,
      relevanceSource,
      graphProximityStrength,
      historicalOrContradicted,
    })
  }

  if (gated.length === 0) return []

  const vecRanked = gated
    .filter((g) => g.vecPass || (g.vectorCosine === null && g.triPass))
    .sort((a, b) => {
      const scoreA = a.vecPass ? a.vectorCosine! : a.trigramSimilarity
      const scoreB = b.vecPass ? b.vectorCosine! : b.trigramSimilarity
      return scoreB - scoreA || a.candidate.id.localeCompare(b.candidate.id)
    })
  const vecRankMap = new Map<string, number>()
  vecRanked.forEach((g, idx) => vecRankMap.set(g.candidate.id, idx + 1))

  const bm25Ranked = gated
    .filter((g) => g.bm25Pass)
    .sort((a, b) => b.bm25Score! - a.bm25Score! || a.candidate.id.localeCompare(b.candidate.id))
  const bm25RankMap = new Map<string, number>()
  bm25Ranked.forEach((g, idx) => bm25RankMap.set(g.candidate.id, idx + 1))

  const graphRanked = gated
    .filter((g) => g.graphProximityStrength !== null)
    .sort(
      (a, b) =>
        b.graphProximityStrength! - a.graphProximityStrength! ||
        a.candidate.id.localeCompare(b.candidate.id),
    )
  const graphRankMap = new Map<string, number>()
  graphRanked.forEach((g, idx) => graphRankMap.set(g.candidate.id, idx + 1))

  const rankedHits: RankedPalaceHit[] = gated.map((g) => {
    const id = g.candidate.id
    const vectorRank = vecRankMap.get(id) ?? null
    const bm25Rank = bm25RankMap.get(id) ?? null
    const graphTunnelRank = graphRankMap.get(id) ?? null

    const vecPart = vectorRank !== null ? PALACE_WEIGHT_VECTOR / (rrfK + vectorRank) : 0
    const bm25Part = bm25Rank !== null ? PALACE_WEIGHT_BM25 / (rrfK + bm25Rank) : 0
    const graphPart =
      graphTunnelRank !== null ? PALACE_WEIGHT_GRAPH_TUNNEL / (rrfK + graphTunnelRank) : 0
    const rrfBaseScore = vecPart + bm25Part + graphPart

    const { weight: validityGroundingWeight, badges } = computeValidityGroundingWeight(
      g.candidate,
      input.activeWingProjectId,
    )
    const score = rrfBaseScore * validityGroundingWeight

    return {
      id,
      ...(g.candidate.entityKind !== undefined ? { entityKind: g.candidate.entityKind } : {}),
      ...(g.candidate.entityId !== undefined ? { entityId: g.candidate.entityId } : {}),
      ...(g.candidate.wingProjectId !== undefined
        ? { wingProjectId: g.candidate.wingProjectId }
        : {}),
      ...(g.candidate.roomId !== undefined ? { roomId: g.candidate.roomId } : {}),
      ...(g.candidate.hall !== undefined ? { hall: g.candidate.hall } : {}),
      ...(g.candidate.title !== undefined ? { title: g.candidate.title } : {}),
      ...(g.candidate.snippet !== undefined ? { snippet: g.candidate.snippet } : {}),
      score,
      rrfBaseScore,
      validityGroundingWeight,
      vectorRank,
      bm25Rank,
      graphTunnelRank,
      vectorCosine: g.vectorCosine,
      bm25Score: g.bm25Score,
      trigramSimilarity: g.trigramSimilarity,
      passedRelevanceGate: true,
      relevanceSource: g.relevanceSource,
      badges,
      isHistoricalOrContradicted: g.historicalOrContradicted,
    }
  })

  rankedHits.sort(
    (a, b) => b.score - a.score || b.rrfBaseScore - a.rrfBaseScore || a.id.localeCompare(b.id),
  )

  return rankedHits.slice(0, limit)
}
