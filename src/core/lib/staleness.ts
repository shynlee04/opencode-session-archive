import { normalizeRepoPath } from "./errors.ts"
import type {
  ConflictVerdict,
  DocFactVerdict,
  ExecutionRunStatus,
  MultiFactorStalenessVerdict,
  ReceiptFreshness,
  StalenessFactorName,
  StalenessFactorReason,
  StalenessVerdict,
  WorkflowLoopExitStatus,
  WorkstreamStatus,
} from "./types.ts"

export interface StalenessVerdictInput {
  readonly anchorHeadSha?: string | null
  readonly currentHeadSha?: string | null
  readonly newerCommits?: number
  readonly touchedPaths?: readonly string[]
  readonly externallyChangedPaths?: readonly string[]
  readonly superseded?: boolean
}

export interface StalenessEvaluation {
  readonly verdict: StalenessVerdict
  readonly newerCommits: number
  readonly touchedOverlapCount: number
  readonly externalOverlapRatio: number
  readonly touchedFilesChanged: readonly string[]
  readonly superseded: boolean
  readonly reason: string
}

export interface UpstreamArtifactDriftInput {
  readonly artifactId: string
  readonly relPath: string
  readonly recordedSemanticHash: string
  readonly liveSemanticHash: string
  readonly factVerdict?: DocFactVerdict
  readonly stalenessVerdict?: MultiFactorStalenessVerdict
}

export interface UpstreamModuleDriftInput {
  readonly moduleId: string
  readonly recordedContractFingerprint: string | null
  readonly liveContractFingerprint: string | null
  readonly validTo?: number | null
}

export interface ConcurrentWriterScope {
  readonly runId: string
  readonly worktreeId?: string | null
  readonly scopePaths?: readonly string[]
  readonly moduleIds?: readonly string[]
}

export interface MultiFactorStalenessInput extends StalenessVerdictInput {
  readonly validTo?: number | null
  readonly patchIdSuperseded?: boolean
  readonly orphanTimedOut?: boolean
  readonly dirtyPaths?: readonly string[]
  readonly receiptFreshness?: ReceiptFreshness
  readonly upstreamArtifacts?: readonly UpstreamArtifactDriftInput[]
  readonly upstreamModules?: readonly UpstreamModuleDriftInput[]
  readonly precedingLoopGateStatus?: WorkflowLoopExitStatus | null
  readonly enclosingLoopGateStatus?: WorkflowLoopExitStatus | null
  readonly precedingLoopInvalidated?: boolean
  readonly hasRejectPivot?: boolean
  readonly parentWorkstreamVerdict?: MultiFactorStalenessVerdict | null
  readonly parentEpicSuperseded?: boolean
  readonly parentRunCancelled?: boolean
  readonly docFactVerdict?: DocFactVerdict
  readonly decisionContradicted?: boolean
  readonly fullGateFailed?: boolean
  readonly claimsVerified?: boolean
  readonly concurrentWriters?: readonly ConcurrentWriterScope[]
}

export interface MultiFactorStalenessEvaluation {
  readonly verdict: MultiFactorStalenessVerdict
  readonly conflict: ConflictVerdict
  readonly factors: readonly StalenessFactorReason[]
  readonly newerCommits: number
  readonly touchedFilesChanged: readonly string[]
  readonly externalOverlapRatio: number
  readonly overlappingWriterRunIds: readonly string[]
  readonly reason: string
}

export interface ActiveProjectStalenessInput {
  readonly runs?: readonly {
    readonly status: ExecutionRunStatus
    readonly verdict: MultiFactorStalenessVerdict
    readonly conflict?: ConflictVerdict
  }[]
  readonly workstreams?: readonly {
    readonly status: WorkstreamStatus
    readonly verdict: MultiFactorStalenessVerdict
    readonly conflict?: ConflictVerdict
  }[]
  readonly artifactConflicts?: readonly {
    readonly active?: boolean
    readonly verdict?: MultiFactorStalenessVerdict
    readonly conflict: ConflictVerdict
  }[]
}

export interface ActiveProjectStalenessResult {
  readonly verdict: MultiFactorStalenessVerdict
  readonly conflict: ConflictVerdict
  readonly activeEntityCount: number
}

const VERDICT_RANK: Readonly<Record<MultiFactorStalenessVerdict, number>> = {
  VALID: 0,
  BEHIND_CLEAN: 1,
  PARTIAL_DRIFT: 2,
  PRECEDENT_INVALIDATED: 3,
  SUPERSEDED: 4,
}

const CONFLICT_RANK: Readonly<Record<ConflictVerdict, number>> = {
  NONE: 0,
  CONCURRENT_WRITER_OVERLAP: 1,
  ARTIFACT_CODE_CONTRADICTION: 2,
  DECISION_CONTRADICTION: 3,
  GATE_REGRESSION: 4,
}

const ACTIVE_RUN_STATUSES: ReadonlySet<ExecutionRunStatus> = new Set([
  "running",
  "waiting_human",
  "compacting",
])

const ACTIVE_WORKSTREAM_STATUSES: ReadonlySet<WorkstreamStatus> = new Set([
  "discovered",
  "active",
  "blocked",
  "uat_pending",
])

const FAILED_GATE_STATUSES: ReadonlySet<WorkflowLoopExitStatus> = new Set([
  "failed",
  "blocked",
  "changes_requested",
])

// Pure browser-safe SHA-256 (FIPS 180-4) for semantic-anchor hashing without node:crypto
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

function sha256HexBrowserSafe(text: string): string {
  const bytes = new TextEncoder().encode(text)
  const bitLen = bytes.length * 8
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64
  const buf = new Uint8Array(paddedLen)
  buf.set(bytes)
  buf[bytes.length] = 0x80
  const view = new DataView(buf.buffer)
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false)
  view.setUint32(paddedLen - 4, bitLen >>> 0, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19
  const w = new Uint32Array(64)

  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n))

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false)
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3)
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }
    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) >>> 0
      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }
    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map((n) => n.toString(16).padStart(8, "0")).join("")
}

/**
 * Hashes semantic content (frontmatter keys, headings, REQ-/ADR- tokens, contracts, and text)
 * while ignoring cosmetic whitespace edits (CRLF vs LF, blank lines, indentation/spacing runs).
 */
export function computeSemanticAnchorHash(content: string): string {
  const normalizedLines = content
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter((line) => line.length > 0)
  return sha256HexBrowserSafe(normalizedLines.join("\n"))
}

function normalizeUniquePaths(paths: readonly string[] | undefined): string[] {
  if (!paths || paths.length === 0) return []
  const seen = new Set<string>()
  for (const raw of paths) {
    const norm = normalizeRepoPath(raw)
    if (norm) seen.add(norm)
  }
  return [...seen].sort()
}

function maxVerdict(
  a: MultiFactorStalenessVerdict,
  b: MultiFactorStalenessVerdict,
): MultiFactorStalenessVerdict {
  return VERDICT_RANK[b] > VERDICT_RANK[a] ? b : a
}

function maxConflict(a: ConflictVerdict, b: ConflictVerdict): ConflictVerdict {
  return CONFLICT_RANK[b] > CONFLICT_RANK[a] ? b : a
}

export function evaluateStalenessVerdict(input: StalenessVerdictInput): StalenessEvaluation {
  const superseded = input.superseded === true
  const rawNewer = input.newerCommits
  const newerCommits =
    typeof rawNewer === "number" && Number.isFinite(rawNewer)
      ? Math.max(0, Math.trunc(rawNewer))
      : input.anchorHeadSha && input.currentHeadSha && input.anchorHeadSha !== input.currentHeadSha
        ? 1
        : 0

  const touched = normalizeUniquePaths(input.touchedPaths)
  const externalSet = new Set(normalizeUniquePaths(input.externallyChangedPaths))
  const touchedFilesChanged = touched.filter((p) => externalSet.has(p))
  const touchedOverlapCount = touchedFilesChanged.length
  const externalOverlapRatio = touched.length === 0 ? 0 : touchedOverlapCount / touched.length

  if (superseded || externalOverlapRatio >= 0.8) {
    const reason = superseded
      ? "Superseded by a newer linked run or rewritten commit history."
      : `Superseded: ${touchedOverlapCount}/${touched.length} (${Math.round(externalOverlapRatio * 100)}%) touched files changed externally.`
    return {
      verdict: "SUPERSEDED",
      newerCommits,
      touchedOverlapCount,
      externalOverlapRatio,
      touchedFilesChanged,
      superseded,
      reason,
    }
  }

  if (touchedFilesChanged.length > 0) {
    return {
      verdict: "PARTIAL_DRIFT",
      newerCommits,
      touchedOverlapCount,
      externalOverlapRatio,
      touchedFilesChanged,
      superseded: false,
      reason: `${touchedOverlapCount} of ${touched.length} touched files (${Math.round(externalOverlapRatio * 100)}%) changed externally.`,
    }
  }

  if (newerCommits > 0) {
    return {
      verdict: "BEHIND_CLEAN",
      newerCommits,
      touchedOverlapCount: 0,
      externalOverlapRatio: 0,
      touchedFilesChanged: [],
      superseded: false,
      reason: `${newerCommits} newer commit${newerCommits === 1 ? "" : "s"} landed with zero overlap on touched files.`,
    }
  }

  return {
    verdict: "VALID",
    newerCommits: 0,
    touchedOverlapCount: 0,
    externalOverlapRatio: 0,
    touchedFilesChanged: [],
    superseded: false,
    reason: "Up to date with repository head and untouched externally.",
  }
}

export function evaluateMultiFactorStaleness(
  input: MultiFactorStalenessInput,
): MultiFactorStalenessEvaluation {
  const factors: StalenessFactorReason[] = []

  // Factor 1: Temporal Window & Validity
  const isTemporallySuperseded =
    input.superseded === true ||
    input.patchIdSuperseded === true ||
    (input.validTo !== undefined && input.validTo !== null)
  const temporalVerdict: MultiFactorStalenessVerdict = isTemporallySuperseded
    ? "SUPERSEDED"
    : input.orphanTimedOut
      ? "PARTIAL_DRIFT"
      : "VALID"
  factors.push({
    factor: "temporal_validity",
    triggered: temporalVerdict !== "VALID",
    verdictContribution: temporalVerdict,
    conflictContribution: "NONE",
    reason: isTemporallySuperseded
      ? "Entity temporal validity closed (valid_to set or superseded)."
      : input.orphanTimedOut
        ? "Run exceeded 6h orphan liveness ceiling without completion."
        : "Temporal validity window is open.",
  })

  // Factor 2: Git Ancestry & Dirty Delta
  const combinedChanged = [
    ...(input.externallyChangedPaths ?? []),
    ...(input.dirtyPaths ?? []),
  ]
  const gitBase = evaluateStalenessVerdict({
    anchorHeadSha: input.anchorHeadSha,
    currentHeadSha: input.currentHeadSha,
    newerCommits: input.newerCommits,
    touchedPaths: input.touchedPaths,
    externallyChangedPaths: combinedChanged,
    superseded: false,
  })
  const staleReceipt =
    input.receiptFreshness === "stale_by_edit" || input.receiptFreshness === "stale_by_commit"
  const gitVerdict: MultiFactorStalenessVerdict =
    gitBase.verdict === "SUPERSEDED"
      ? "SUPERSEDED"
      : gitBase.verdict === "PARTIAL_DRIFT" || staleReceipt
        ? "PARTIAL_DRIFT"
        : gitBase.verdict
  factors.push({
    factor: "git_ancestry_delta",
    triggered: gitVerdict !== "VALID",
    verdictContribution: gitVerdict,
    conflictContribution: "NONE",
    reason: staleReceipt
      ? `Receipt marked ${input.receiptFreshness}; ${gitBase.reason}`
      : gitBase.reason,
  })

  // Factor 3: Structural Relationship Drift (Semantic-anchor hash & Module contracts)
  const driftedArtifacts = (input.upstreamArtifacts ?? []).filter(
    (art) =>
      (art.recordedSemanticHash &&
        art.liveSemanticHash &&
        art.recordedSemanticHash !== art.liveSemanticHash) ||
      art.stalenessVerdict === "PARTIAL_DRIFT" ||
      art.stalenessVerdict === "PRECEDENT_INVALIDATED" ||
      art.stalenessVerdict === "SUPERSEDED",
  )
  const driftedModules = (input.upstreamModules ?? []).filter(
    (mod) =>
      mod.validTo != null ||
      (mod.recordedContractFingerprint &&
        mod.liveContractFingerprint &&
        mod.recordedContractFingerprint !== mod.liveContractFingerprint),
  )
  const structuralTriggered = driftedArtifacts.length > 0 || driftedModules.length > 0
  factors.push({
    factor: "structural_drift",
    triggered: structuralTriggered,
    verdictContribution: structuralTriggered ? "PARTIAL_DRIFT" : "VALID",
    conflictContribution: "NONE",
    reason: structuralTriggered
      ? `Upstream semantic drift on ${driftedArtifacts.length} artifact(s) and ${driftedModules.length} module contract(s).`
      : "Upstream living artifact semantic anchors and module contracts match.",
  })

  // Factor 4: Precedent Loop & Gate Causality
  const precedentGateFailed =
    (input.precedingLoopGateStatus != null && FAILED_GATE_STATUSES.has(input.precedingLoopGateStatus)) ||
    (input.enclosingLoopGateStatus != null && FAILED_GATE_STATUSES.has(input.enclosingLoopGateStatus))
  const precedentTriggered =
    precedentGateFailed || input.precedingLoopInvalidated === true || input.hasRejectPivot === true
  factors.push({
    factor: "precedent_causality",
    triggered: precedentTriggered,
    verdictContribution: precedentTriggered ? "PRECEDENT_INVALIDATED" : "VALID",
    conflictContribution: "NONE",
    reason: precedentTriggered
      ? "Preceding or enclosing WorkflowLoop gate failed/rejected after downstream work was drafted."
      : "Precedent loop gates and turn anchors remain intact.",
  })

  // Factor 5: Hierarchy Propagation
  let hierarchyVerdict: MultiFactorStalenessVerdict = "VALID"
  if (input.parentEpicSuperseded || input.parentWorkstreamVerdict === "SUPERSEDED") {
    hierarchyVerdict = "SUPERSEDED"
  } else if (input.parentRunCancelled || input.parentWorkstreamVerdict === "PRECEDENT_INVALIDATED") {
    hierarchyVerdict = "PRECEDENT_INVALIDATED"
  } else if (input.parentWorkstreamVerdict === "PARTIAL_DRIFT") {
    hierarchyVerdict = "PARTIAL_DRIFT"
  }
  factors.push({
    factor: "hierarchy_propagation",
    triggered: hierarchyVerdict !== "VALID",
    verdictContribution: hierarchyVerdict,
    conflictContribution: "NONE",
    reason:
      hierarchyVerdict !== "VALID"
        ? `Inherited ${hierarchyVerdict} from parent hierarchy.`
        : "Parent workstream, epic, and root run are clean.",
  })

  // Factor 6: Concurrent-Writer & Contradiction Detection
  const overlappingRunIds = new Set<string>()
  const writers = input.concurrentWriters ?? []
  if (writers.length >= 2) {
    for (let i = 0; i < writers.length; i += 1) {
      const a = writers[i]!
      const aPaths = new Set(normalizeUniquePaths(a.scopePaths))
      const aMods = new Set((a.moduleIds ?? []).filter(Boolean))
      for (let j = i + 1; j < writers.length; j += 1) {
        const b = writers[j]!
        if (a.runId === b.runId) continue
        const bPaths = normalizeUniquePaths(b.scopePaths)
        const bMods = (b.moduleIds ?? []).filter(Boolean)
        const pathOverlap = bPaths.some((p) => aPaths.has(p))
        const modOverlap = bMods.some((m) => aMods.has(m))
        if (pathOverlap || modOverlap) {
          overlappingRunIds.add(a.runId)
          overlappingRunIds.add(b.runId)
        }
      }
    }
  }

  const hasArtifactCodeContradiction =
    input.docFactVerdict === "CONTRADICTS_CODE" ||
    (input.upstreamArtifacts ?? []).some((art) => art.factVerdict === "CONTRADICTS_CODE")
  const hasGateRegression = Boolean(input.fullGateFailed && input.claimsVerified)
  const hasDecisionContradiction = input.decisionContradicted === true
  const hasWriterOverlap = overlappingRunIds.size >= 2

  let conflict: ConflictVerdict = "NONE"
  if (hasGateRegression) conflict = maxConflict(conflict, "GATE_REGRESSION")
  if (hasDecisionContradiction) conflict = maxConflict(conflict, "DECISION_CONTRADICTION")
  if (hasArtifactCodeContradiction) conflict = maxConflict(conflict, "ARTIFACT_CODE_CONTRADICTION")
  if (hasWriterOverlap) conflict = maxConflict(conflict, "CONCURRENT_WRITER_OVERLAP")

  const conflictVerdictContribution: MultiFactorStalenessVerdict =
    hasArtifactCodeContradiction || hasGateRegression ? "PARTIAL_DRIFT" : "VALID"

  factors.push({
    factor: "concurrent_conflict",
    triggered: conflict !== "NONE",
    verdictContribution: conflictVerdictContribution,
    conflictContribution: conflict,
    reason:
      conflict !== "NONE"
        ? `Detected conflict ${conflict}.`
        : "Zero concurrent-writer overlaps or code/decision contradictions.",
  })

  let finalVerdict: MultiFactorStalenessVerdict = "VALID"
  for (const f of factors) {
    finalVerdict = maxVerdict(finalVerdict, f.verdictContribution)
  }

  const triggeredReasons = factors.filter((f) => f.triggered).map((f) => f.reason)
  return {
    verdict: finalVerdict,
    conflict,
    factors,
    newerCommits: gitBase.newerCommits,
    touchedFilesChanged: gitBase.touchedFilesChanged,
    externalOverlapRatio: gitBase.externalOverlapRatio,
    overlappingWriterRunIds: [...overlappingRunIds].sort(),
    reason:
      triggeredReasons.length > 0
        ? triggeredReasons.join(" ")
        : "Valid across all 6 staleness and conflict factors.",
  }
}

export function aggregateActiveProjectStaleness(
  input: ActiveProjectStalenessInput,
): ActiveProjectStalenessResult {
  let verdict: MultiFactorStalenessVerdict = "VALID"
  let conflict: ConflictVerdict = "NONE"
  let activeEntityCount = 0

  for (const run of input.runs ?? []) {
    if (!ACTIVE_RUN_STATUSES.has(run.status)) continue
    activeEntityCount += 1
    verdict = maxVerdict(verdict, run.verdict)
    if (run.conflict) conflict = maxConflict(conflict, run.conflict)
  }

  for (const ws of input.workstreams ?? []) {
    if (!ACTIVE_WORKSTREAM_STATUSES.has(ws.status)) continue
    activeEntityCount += 1
    verdict = maxVerdict(verdict, ws.verdict)
    if (ws.conflict) conflict = maxConflict(conflict, ws.conflict)
  }

  for (const art of input.artifactConflicts ?? []) {
    if (art.active === false) continue
    if (art.conflict === "NONE") continue
    activeEntityCount += 1
    conflict = maxConflict(conflict, art.conflict)
    if (art.verdict) verdict = maxVerdict(verdict, art.verdict)
  }

  return {
    verdict,
    conflict,
    activeEntityCount,
  }
}

export function isStalenessFactorName(value: string): value is StalenessFactorName {
  return (
    value === "temporal_validity" ||
    value === "git_ancestry_delta" ||
    value === "structural_drift" ||
    value === "precedent_causality" ||
    value === "hierarchy_propagation" ||
    value === "concurrent_conflict"
  )
}
