import { normalizeRepoPath } from "../../core/index.ts"

export interface ParsedConventionalHeader {
  readonly type: string; readonly scope: string | null; readonly breaking: boolean; readonly outcome: string; readonly raw: string
}

export interface ParsedGitTrailers {
  readonly trailers: Record<string, string>; readonly workUnitRef: string | null
  readonly harness: string | null; readonly verifiedBy: string | null; readonly prNumber: number | null
}

export type TddPhase = "red" | "green" | "refactor"

export interface ParsedCommitTrailers extends ParsedGitTrailers {
  readonly entries: ReadonlyArray<{ readonly key: string; readonly value: string }>
  readonly header: ParsedConventionalHeader | null
  readonly tickets: readonly string[]; readonly issues: readonly string[]; readonly adrs: readonly string[]
  readonly specs: readonly string[]; readonly findings: readonly string[]
  readonly tddRaw: string | null; readonly tddPhase: TddPhase | null; readonly uatStatus: string | null
  readonly workstreamRef: string | null; readonly workflowLoopRef: string | null
}

export type CommitClosureSignalKind = "docs_state" | "verified_by" | "uat_trailer"

export interface CommitClosureClassification {
  readonly isClosure: boolean; readonly isMidBurstTddRed: boolean
  readonly signals: readonly CommitClosureSignalKind[]; readonly reason: string
}

export type CommitAttributionMethod = "trailer" | "hook" | "window_overlap" | "single_writer" | "external_git"

export interface CommitHookMatch {
  readonly commitSha?: string | null; readonly runId?: string | null; readonly workstreamId?: string | null
  readonly workflowLoopId?: string | null; readonly harness?: string | null; readonly worktreeId?: string | null
  readonly matchedAt?: number; readonly paths?: readonly string[]
}

export interface CommitAttributionWorkstreamCandidate {
  readonly workstreamId: string; readonly slug: string; readonly externalRef?: string | null; readonly branch?: string | null
}

export interface CommitAttributionLoopCandidate {
  readonly workflowLoopId: string; readonly workstreamId: string | null; readonly primaryRunId: string | null
  readonly startedAt: number; readonly endedAt: number | null
}

export interface CommitAttributionRunCandidate {
  readonly runId: string; readonly rootRunId?: string | null; readonly harness: string
  readonly workstreamId: string | null; readonly workflowLoopId: string | null; readonly worktreeId: string | null
  readonly status?: string; readonly createdAt: number; readonly completedAt: number | null
  readonly touchedPaths?: readonly string[]; readonly deltaHashes?: ReadonlyMap<string, string | null>
}

export interface CommitAttributionDeltaCandidate {
  readonly worktreeId: string; readonly relPath: string; readonly attributingRunId: string | null
  readonly workstreamId?: string | null; readonly workflowLoopId?: string | null
  readonly contentSha256: string | null; readonly firstDirtyAt?: number; readonly updatedAt: number
}

export interface TicketArtifactMatch {
  readonly workstreamId: string | null; readonly workflowLoopId?: string | null; readonly artifactId?: string | null
}

export interface AttributeCommitBatchInput {
  readonly commitSha: string; readonly committedAt: number; readonly authoredAt?: number; readonly worktreeId?: string | null
  readonly paths: readonly string[]; readonly parsedTrailers: ParsedCommitTrailers
  readonly fileBlobSha256s?: ReadonlyMap<string, string | null>; readonly hookMatches?: readonly CommitHookMatch[]
  readonly workstreams?: readonly CommitAttributionWorkstreamCandidate[]
  readonly workflowLoops?: readonly CommitAttributionLoopCandidate[]; readonly runs?: readonly CommitAttributionRunCandidate[]
  readonly workingTreeDeltas?: readonly CommitAttributionDeltaCandidate[]
  readonly ticketWorkstreamMap?: ReadonlyMap<string, TicketArtifactMatch>
  readonly validWorkstreamIds?: ReadonlySet<string>; readonly validWorkflowLoopIds?: ReadonlySet<string>
  readonly validRunIds?: ReadonlySet<string>; readonly nowMs?: number
}

export interface CommitAttributionResult {
  readonly attributionMethod: CommitAttributionMethod; readonly confidence: number
  readonly workstreamId: string | null; readonly workflowLoopId: string | null; readonly attributedRunId: string | null
  readonly attributedHarness: string; readonly linkedArtifactIds: readonly string[]
  readonly matchedPaths: readonly string[]; readonly shaMatchedPaths: readonly string[]
  readonly overlapRatio: number; readonly matchedFirstDirtyAt: number | null
}

const CONVENTIONAL_HEADER_RE = /^([a-z][a-z0-9_-]*)(?:\(([^)]+)\))?(!)?:\s+(.+?)\s*$/i
const TRAILER_LINE_RE = /^([A-Za-z][A-Za-z0-9-]{1,40}):\s+(.+?)\s*$/
const CHERRY_PICK_LINE_RE = /^\(cherry picked from commit [0-9a-f]{7,40}\)$/i
const TRAILER_CONTINUATION_RE = /^[ \t]+(\S.*)$/
const RUN_WINDOW_PRE_MS = 5_000
const RUN_WINDOW_POST_MS = 120_000
const HOOK_WINDOW_MS = 10_000

export function parseConventionalHeader(subject: string): ParsedConventionalHeader | null {
  const firstLine = subject.split(/\r?\n/, 1)[0]?.trim() ?? ""
  const m = firstLine ? CONVENTIONAL_HEADER_RE.exec(firstLine) : null
  if (!m) return null
  return { type: m[1]!.toLowerCase(), scope: m[2]?.trim() || null, breaking: Boolean(m[3]), outcome: m[4]!.trim(), raw: firstLine }
}

function collectMultiTrailerValues(
  entries: ReadonlyArray<{ readonly key: string; readonly value: string }>,
  ...keys: readonly string[]
): string[] {
  const keySet = new Set(keys.map((k) => k.toLowerCase()))
  const seen = new Set<string>()
  const out: string[] = []
  for (const entry of entries) {
    if (!keySet.has(entry.key.toLowerCase())) continue
    for (const part of entry.value.split(",")) {
      const clean = part.trim()
      if (clean && !seen.has(clean)) { seen.add(clean); out.push(clean) }
    }
  }
  return out
}

function parseTddPhase(raw: string | null): TddPhase | null {
  if (!raw) return null
  if (/\brefactor\b/i.test(raw)) return "refactor"
  if (/^\s*green\b|->\s*green\b/i.test(raw)) return "green"
  if (/^\s*red\b/i.test(raw)) return "red"
  return null
}

export function parseCommitTrailers(commitBody: string, subject = ""): ParsedCommitTrailers {
  const trailers: Record<string, string> = {}
  const entries: Array<{ key: string; value: string }> = []
  const trimmedEnd = commitBody.trimEnd()
  if (trimmedEnd.trim().length > 0) {
    const paragraphs = trimmedEnd.split(/\r?\n[ \t]*\r?\n/)
    const rawLines = (paragraphs[paragraphs.length - 1] ?? "").split(/\r?\n/).filter((l) => l.trim().length > 0)
    const parsedEntries: Array<{ key: string; value: string }> = []
    let validBlock = rawLines.length > 0
    let lastWasTrailer = false
    for (const rawLine of rawLines) {
      if (TRAILER_CONTINUATION_RE.test(rawLine)) {
        if (!lastWasTrailer || parsedEntries.length === 0) { validBlock = false; break }
        parsedEntries[parsedEntries.length - 1]!.value = `${parsedEntries[parsedEntries.length - 1]!.value} ${rawLine.trim()}`
        continue
      }
      const trimmedLine = rawLine.trim()
      if (CHERRY_PICK_LINE_RE.test(trimmedLine)) { lastWasTrailer = false; continue }
      const m = TRAILER_LINE_RE.exec(trimmedLine)
      if (!m) { validBlock = false; break }
      parsedEntries.push({ key: m[1]!, value: m[2]! })
      lastWasTrailer = true
    }
    if (validBlock && parsedEntries.length > 0) {
      for (const entry of parsedEntries) {
        entries.push(entry)
        trailers[entry.key] = trailers[entry.key] ? `${trailers[entry.key]}, ${entry.value}` : entry.value
      }
    }
  }
  const getCi = (key: string): string | null => entries.find((e) => e.key.toLowerCase() === key.toLowerCase())?.value ?? null
  const prMatch = /\(#(\d+)\)|Merge pull request #(\d+)/i.exec(`${subject}\n${commitBody}`)
  const prNumber = prMatch ? Number.parseInt(prMatch[1] ?? prMatch[2] ?? "", 10) : null
  const tddRaw = getCi("TDD")
  return {
    trailers, entries, header: parseConventionalHeader(subject),
    tickets: collectMultiTrailerValues(entries, "Ticket", "Tickets"),
    issues: collectMultiTrailerValues(entries, "Issue", "Issues"),
    adrs: collectMultiTrailerValues(entries, "ADR", "ADRs"),
    specs: collectMultiTrailerValues(entries, "Spec", "Specs"),
    findings: collectMultiTrailerValues(entries, "Finding", "Findings"),
    tddRaw, tddPhase: parseTddPhase(tddRaw), uatStatus: getCi("UAT"),
    workUnitRef: getCi("Work-Unit"), workstreamRef: getCi("Workstream"),
    workflowLoopRef: getCi("Workflow-Loop") ?? getCi("Loop"),
    harness: getCi("Harness"), verifiedBy: getCi("Verified-By"),
    prNumber: Number.isFinite(prNumber) ? prNumber : null,
  }
}

export function parseGitTrailers(commitBody: string, subject = ""): ParsedGitTrailers {
  const f = parseCommitTrailers(commitBody, subject)
  return { trailers: f.trailers, workUnitRef: f.workUnitRef, harness: f.harness, verifiedBy: f.verifiedBy, prNumber: f.prNumber }
}

export function classifyCommitClosure(input: {
  readonly summary: string; readonly body?: string; readonly parsed?: ParsedCommitTrailers
}): CommitClosureClassification {
  const parsed = input.parsed ?? parseCommitTrailers(input.body ?? "", input.summary)
  if (parsed.tddPhase === "red") {
    return { isClosure: false, isMidBurstTddRed: true, signals: [], reason: "Mid-burst TDD: red commit is not a stage closure." }
  }
  const signals: CommitClosureSignalKind[] = []
  if (parsed.header?.type === "docs" && parsed.header.scope?.toLowerCase() === "state") signals.push("docs_state")
  if (parsed.verifiedBy) signals.push("verified_by")
  if (parsed.uatStatus) signals.push("uat_trailer")
  if (signals.length > 0) {
    return { isClosure: true, isMidBurstTddRed: false, signals, reason: `Stage closure detected via ${signals.join(", ")}.` }
  }
  return { isClosure: false, isMidBurstTddRed: false, signals: [], reason: "No stage closure signal present." }
}

export const isClosureCommit = (input: { readonly summary: string; readonly body?: string; readonly parsed?: ParsedCommitTrailers }): boolean =>
  classifyCommitClosure(input).isClosure

const validateFkId = (id: string | null | undefined, validSet?: ReadonlySet<string>): string | null =>
  !id || (validSet && !validSet.has(id)) ? null : id

function resolveWorkstreamRef(
  ref: string | null | undefined,
  workstreams: readonly CommitAttributionWorkstreamCandidate[],
  validWs?: ReadonlySet<string>,
): string | null {
  const clean = ref?.trim()
  if (!clean) return null
  const lower = clean.toLowerCase()
  const matched = workstreams.find((w) => w.workstreamId === clean || w.slug.toLowerCase() === lower || w.externalRef?.toLowerCase() === lower)
  if (matched) return validateFkId(matched.workstreamId, validWs)
  return clean.startsWith("ws_") || clean.startsWith("wu_") ? validateFkId(clean, validWs) : null
}

function matchHookForCommit(
  hooks: readonly CommitHookMatch[],
  commitSha: string,
  committedAt: number,
  worktreeId: string | null | undefined,
  commitPaths: readonly string[],
): CommitHookMatch | null {
  const shaLower = commitSha.toLowerCase()
  const exact = hooks.find((h) => h.commitSha?.toLowerCase() === shaLower)
  if (exact) return exact
  const pathSet = new Set(commitPaths)
  for (const h of hooks) {
    if (h.matchedAt === undefined || Math.abs(h.matchedAt - committedAt) > HOOK_WINDOW_MS) continue
    if (worktreeId && h.worktreeId && worktreeId !== h.worktreeId) continue
    if (!h.paths || h.paths.length === 0) return h
    const overlap = pathSet.size > 0
      ? h.paths.map((p) => normalizeRepoPath(p)).filter((p) => p && pathSet.has(p)).length / pathSet.size
      : 0
    if (overlap >= 0.5) return h
  }
  return null
}

export function computeCommitCycleDurationMs(input: {
  readonly authoredAt: number; readonly committedAt: number
  readonly runCreatedAt?: number | null; readonly prevRunCommitAt?: number | null; readonly firstDirtyAt?: number | null
}): number {
  for (const anchor of [input.prevRunCommitAt, input.runCreatedAt, input.firstDirtyAt, input.authoredAt]) {
    if (anchor != null && anchor > 0 && anchor <= input.committedAt) return Math.max(0, Math.trunc(input.committedAt - anchor))
  }
  return 0
}

export function attributeCommitBatch(input: AttributeCommitBatchInput): CommitAttributionResult {
  const nowMs = input.nowMs ?? Date.now()
  const parsed = input.parsedTrailers
  const workstreams = input.workstreams ?? []
  const workflowLoops = input.workflowLoops ?? []
  const runs = input.runs ?? []
  const deltas = input.workingTreeDeltas ?? []
  const commitPaths = [...new Set(input.paths.map((p) => normalizeRepoPath(p)).filter(Boolean))]
  const hookMatch = matchHookForCommit(input.hookMatches ?? [], input.commitSha, input.committedAt, input.worktreeId, commitPaths)

  const inWindow = (r: CommitAttributionRunCandidate): boolean =>
    input.committedAt >= r.createdAt - RUN_WINDOW_PRE_MS && input.committedAt <= (r.completedAt ?? nowMs) + RUN_WINDOW_POST_MS
  const sameWt = (r: CommitAttributionRunCandidate): boolean => !input.worktreeId || !r.worktreeId || input.worktreeId === r.worktreeId

  const findLoop = (wsId: string | null, runId: string | null): string | null => {
    const byRun = runId ? workflowLoops.find((l) => l.primaryRunId === runId) : undefined
    if (byRun) return validateFkId(byRun.workflowLoopId, input.validWorkflowLoopIds)
    if (!wsId) return null
    const best = workflowLoops
      .filter((l) => l.workstreamId === wsId && input.committedAt >= l.startedAt - RUN_WINDOW_PRE_MS && input.committedAt <= (l.endedAt ?? nowMs) + RUN_WINDOW_POST_MS)
      .sort((a, b) => b.startedAt - a.startedAt)[0]
    return validateFkId(best?.workflowLoopId, input.validWorkflowLoopIds)
  }

  const findFirstDirtyAt = (runId: string | null, wsId: string | null): number | null => {
    const pathSet = new Set(commitPaths)
    let minDirty: number | null = null
    for (const d of deltas) {
      if (!pathSet.has(normalizeRepoPath(d.relPath))) continue
      if (runId && d.attributingRunId && d.attributingRunId !== runId) continue
      if (!runId && wsId && d.workstreamId && d.workstreamId !== wsId) continue
      const ts = d.firstDirtyAt && d.firstDirtyAt > 0 ? d.firstDirtyAt : d.updatedAt
      if (ts > 0 && (minDirty === null || ts < minDirty)) minDirty = ts
    }
    return minDirty
  }

  // Tier 1: Explicit trailer or PostToolUse hook (1.0)
  const hasTrailer = Boolean(parsed.workstreamRef || parsed.workUnitRef || parsed.tickets.length > 0 || parsed.workflowLoopRef)
  if (hasTrailer || hookMatch) {
    let wsId =
      resolveWorkstreamRef(parsed.workstreamRef, workstreams, input.validWorkstreamIds) ??
      resolveWorkstreamRef(parsed.workUnitRef, workstreams, input.validWorkstreamIds)
    let loopId = validateFkId(parsed.workflowLoopRef, input.validWorkflowLoopIds)
    const linkedArtifactIds: string[] = []
    for (const tRef of parsed.tickets) {
      const tm = input.ticketWorkstreamMap?.get(tRef) ?? input.ticketWorkstreamMap?.get(tRef.toUpperCase())
      if (tm) {
        if (!wsId && tm.workstreamId) wsId = validateFkId(tm.workstreamId, input.validWorkstreamIds)
        if (!loopId && tm.workflowLoopId) loopId = validateFkId(tm.workflowLoopId, input.validWorkflowLoopIds)
        if (tm.artifactId) linkedArtifactIds.push(tm.artifactId)
      }
      if (!wsId) wsId = resolveWorkstreamRef(tRef, workstreams, input.validWorkstreamIds)
    }
    if (loopId && !wsId) wsId = validateFkId(workflowLoops.find((l) => l.workflowLoopId === loopId)?.workstreamId, input.validWorkstreamIds)
    if (!wsId && hookMatch?.workstreamId) wsId = validateFkId(hookMatch.workstreamId, input.validWorkstreamIds)
    if (!loopId && hookMatch?.workflowLoopId) loopId = validateFkId(hookMatch.workflowLoopId, input.validWorkflowLoopIds)
    const matchedRun =
      (hookMatch?.runId ? runs.find((r) => r.runId === hookMatch.runId) : undefined) ??
      runs.find((r) => inWindow(r) && sameWt(r) && ((wsId && r.workstreamId === wsId) || (loopId && r.workflowLoopId === loopId)))
    const attributedRunId = validateFkId(hookMatch?.runId ?? matchedRun?.runId, input.validRunIds)
    if (!wsId && matchedRun?.workstreamId) wsId = validateFkId(matchedRun.workstreamId, input.validWorkstreamIds)
    if (!loopId) loopId = validateFkId(matchedRun?.workflowLoopId, input.validWorkflowLoopIds) ?? findLoop(wsId, attributedRunId)
    return {
      attributionMethod: hasTrailer ? "trailer" : "hook", confidence: 1.0, workstreamId: wsId, workflowLoopId: loopId,
      attributedRunId, attributedHarness: parsed.harness ?? hookMatch?.harness ?? matchedRun?.harness ?? "external_git",
      linkedArtifactIds: [...new Set(linkedArtifactIds)], matchedPaths: commitPaths, shaMatchedPaths: [],
      overlapRatio: commitPaths.length > 0 ? 1 : 0, matchedFirstDirtyAt: findFirstDirtyAt(attributedRunId, wsId),
    }
  }

  // Tier 2: Window [created_at - 5s, completed_at + 120s] + >= 50% path / WorkingTreeDelta SHA-256 overlap (0.90)
  const windowRuns = runs.filter((r) => inWindow(r) && sameWt(r))
  if (commitPaths.length > 0 && windowRuns.length > 0) {
    const scored: Array<{ run: CommitAttributionRunCandidate; matched: string[]; shaMatched: string[]; ratio: number }> = []
    for (const r of windowRuns) {
      const pathSet = new Set((r.touchedPaths ?? []).map((p) => normalizeRepoPath(p)).filter(Boolean))
      const shaMap = new Map<string, string>()
      for (const [rawP, sha] of r.deltaHashes ?? []) {
        const np = normalizeRepoPath(rawP); if (np) { pathSet.add(np); if (sha) shaMap.set(np, sha) }
      }
      for (const d of deltas) {
        if (input.worktreeId && d.worktreeId && input.worktreeId !== d.worktreeId) continue
        if (d.attributingRunId !== r.runId && !(!d.attributingRunId && r.workstreamId && d.workstreamId === r.workstreamId)) continue
        const np = normalizeRepoPath(d.relPath); if (np) { pathSet.add(np); if (d.contentSha256 && !shaMap.has(np)) shaMap.set(np, d.contentSha256) }
      }
      const matched: string[] = [], shaMatched: string[] = []
      for (const p of commitPaths) {
        const cSha = input.fileBlobSha256s?.get(p) ?? null, rSha = shaMap.get(p) ?? null
        if (cSha && rSha && cSha === rSha) { shaMatched.push(p); matched.push(p) }
        else if (pathSet.has(p)) matched.push(p)
      }
      const ratio = matched.length / commitPaths.length
      if (ratio >= 0.5) scored.push({ run: r, matched, shaMatched, ratio })
    }
    if (scored.length > 0) {
      scored.sort((a, b) =>
        b.shaMatched.length - a.shaMatched.length || b.ratio - a.ratio ||
        Math.abs(input.committedAt - (a.run.completedAt ?? a.run.createdAt)) -
          Math.abs(input.committedAt - (b.run.completedAt ?? b.run.createdAt)) || a.run.runId.localeCompare(b.run.runId),
      )
      const best = scored[0]!
      const wsId = validateFkId(best.run.workstreamId, input.validWorkstreamIds)
      const runId = validateFkId(best.run.runId, input.validRunIds)
      return {
        attributionMethod: "window_overlap", confidence: 0.9, workstreamId: wsId,
        workflowLoopId: validateFkId(best.run.workflowLoopId, input.validWorkflowLoopIds) ?? findLoop(wsId, runId),
        attributedRunId: runId, attributedHarness: parsed.harness ?? best.run.harness, linkedArtifactIds: [],
        matchedPaths: best.matched, shaMatchedPaths: best.shaMatched, overlapRatio: best.ratio,
        matchedFirstDirtyAt: findFirstDirtyAt(runId, wsId),
      }
    }
  }

  // Tier 3: Single active writer in worktree within window (0.75)
  const writerKeys = new Set(windowRuns.map((r) => r.rootRunId ?? r.runId))
  const worktreeKeys = new Set(windowRuns.map((r) => r.worktreeId).filter(Boolean))
  if (writerKeys.size === 1 && (input.worktreeId || worktreeKeys.size <= 1)) {
    const winner = windowRuns.find((r) => r.workflowLoopId) ?? windowRuns[0]!
    const wsId = validateFkId(winner.workstreamId, input.validWorkstreamIds)
    const runId = validateFkId(winner.runId, input.validRunIds)
    return {
      attributionMethod: "single_writer", confidence: 0.75, workstreamId: wsId,
      workflowLoopId: validateFkId(winner.workflowLoopId, input.validWorkflowLoopIds) ?? findLoop(wsId, runId),
      attributedRunId: runId, attributedHarness: parsed.harness ?? winner.harness, linkedArtifactIds: [],
      matchedPaths: [], shaMatchedPaths: [], overlapRatio: 0, matchedFirstDirtyAt: findFirstDirtyAt(runId, wsId),
    }
  }

  // Tier 4: external_git (still indexed!)
  return {
    attributionMethod: "external_git", confidence: 0, workstreamId: null, workflowLoopId: null, attributedRunId: null,
    attributedHarness: parsed.harness ?? "external_git", linkedArtifactIds: [], matchedPaths: [], shaMatchedPaths: [],
    overlapRatio: 0, matchedFirstDirtyAt: null,
  }
}
