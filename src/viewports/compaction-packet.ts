import type { Database } from "bun:sqlite"
import { estimateTokens, sha256Hex } from "../archive/primitives.ts"
import {
  applyCompactionYieldGuard,
  type CompactionHookEventLike,
  type SystemEntryLike,
} from "./context-hook.ts"
import {
  ensureContinuitySchema,
  formatProvenanceStatusLabel,
  formatVerificationGateLabel,
  isFreshOrSliceStatus,
  isReadOnlySqliteError,
  isSliceStatus,
  queryCochangeAlerts,
  queryCompactionOverview,
  queryCompactionRow,
  queryDelegationTurns,
  queryExportedTopSymbol,
  queryIntentPivots,
  querySessionDigest,
  querySkillLoadLedger,
  queryTopCodeFiles,
  resolveDefaultSessionId,
  safeReadAll,
  shortBlobRef,
  type CompactionContinuationPacket,
  type CompactionPacketOptions,
  type FileReadLedgerRow,
  type SkillLoadLedgerRow,
  type SubstrateContinuityAction,
  type SubstrateContinuityInput,
  type SubstrateContinuityResult,
  type SubstrateHookContext,
} from "./continuity-queries.ts"
import {
  evaluateProvenanceStaleness,
  isStaleProvenanceStatus,
  queryProvenanceReport,
  reconcileProvenanceStaleness,
  renderProvenanceReport,
} from "./provenance-view.ts"

export interface CompactionBenchmarkEntry {
  readonly sessionId: string
  readonly seq: number
  readonly reason: string
  readonly tokInput: number
  readonly packetChars: number
  readonly packetTokens: number
  readonly within1200Budget: boolean
  readonly buildPacketMedianMs: number
  readonly buildPacketMinMs: number
  readonly buildPacketMaxMs: number
  readonly buildPacketSamplesMs: readonly number[]
  readonly reconcileMedianMs: number
  readonly reconcileMinMs: number
  readonly reconcileMaxMs: number
  readonly reconcileSamplesMs: readonly number[]
}

export interface CompactionBenchmarkReport {
  readonly samples: number
  readonly compactionsEvaluated: number
  readonly entries: readonly CompactionBenchmarkEntry[]
  readonly aggregateBuildPacketMedianMs: number
  readonly aggregateReconcileMedianMs: number
  readonly limiter: string
}

export type CompactionContinuityHookEvent = CompactionHookEventLike & {
  readonly sessionID: string
  readonly seq?: number
  system: Array<{ readonly type: "text"; readonly text: string } | SystemEntryLike>
}

export type GuardedCompactionContinuityResult =
  | { readonly yielded: true; readonly reason: "existing_result" | "steward_owned_provider" }
  | { readonly yielded: false; readonly packet: CompactionContinuationPacket }

const SUPPORTED_CONTINUITY_ACTIONS = new Set<SubstrateContinuityAction>([
  "status",
  "overview",
  "timeline",
  "intents",
  "provenance",
  "latest",
  "session",
])

function selectFilesForPacket(allFiles: readonly FileReadLedgerRow[]): readonly FileReadLedgerRow[] {
  const stale = allFiles.filter((f) => !isFreshOrSliceStatus(f.staleness_status))
  const fresh = allFiles.filter((f) => isFreshOrSliceStatus(f.staleness_status))
  return [...stale, ...fresh.slice(0, Math.max(0, 14 - stale.length))]
}

function selectSkillsForPacket(allSkills: readonly SkillLoadLedgerRow[]): readonly SkillLoadLedgerRow[] {
  return allSkills.slice(0, 12)
}

function createYieldedPacket(
  sessionId: string,
  compactionSeq: number,
  yieldReason: "existing_result" | "steward_owned_provider",
): CompactionContinuationPacket {
  return {
    sessionId,
    sessionID: sessionId,
    compactionSeq,
    compactionReason: "yielded",
    compactionTokensInput: 0,
    headline: "",
    verificationGateStatus: "yielded",
    markdown: "",
    charCount: 0,
    tokenCount: 0,
    tokenEstimate: 0,
    withinBudget: true,
    yielded: true,
    yieldReason,
    sections: {
      headlineAndGate: "",
      intentPivotsCount: 0,
      activeSkillsCount: 0,
      filesReadCount: 0,
      freshFilesCount: 0,
      staleFilesCount: 0,
      delegationTurnsCount: 0,
      flaggedDelegationCount: 0,
      provenanceChainsCount: 0,
      staleProvenanceCount: 0,
      repoMapFilesCount: 0,
      cochangeAlertsCount: 0,
    },
  }
}

/**
 * Synthesizes a deterministic `< 1,200`-token `CompactionContinuationPacket` strictly read-only
 * across all 6 continuity sections without triggering host syncs or mutating `index.sqlite`.
 */
export function buildCompactionContinuationPacket(
  db: Database,
  sessionIdOrOptions?: string | CompactionPacketOptions,
  maybeOptions?: CompactionPacketOptions,
): CompactionContinuationPacket {
  let explicitSessionId: string | undefined
  let options: CompactionPacketOptions = {}

  if (typeof sessionIdOrOptions === "string") {
    explicitSessionId = sessionIdOrOptions
    options = maybeOptions ?? {}
  } else if (sessionIdOrOptions && typeof sessionIdOrOptions === "object") {
    options = sessionIdOrOptions
    explicitSessionId = options.sessionID ?? options.sessionId
  } else if (maybeOptions) {
    options = maybeOptions
    explicitSessionId = options.sessionID ?? options.sessionId
  }

  const resolved = resolveDefaultSessionId(db, {
    sessionID: explicitSessionId,
    hookContext: options.hookContext,
    preserveChildSession: options.preserveChildSession,
  })
  const sessionId = resolved.sessionId
  const maxTokensBudget = options.maxTokens ?? options.maxTokensBudget ?? 1200
  const requestedSeq = options.compactionSeq ?? options.seq
  const canonicalRoot = options.canonicalRoot ?? options.projectRoot ?? options.rootDir

  const evaluated = evaluateProvenanceStaleness(db, {
    sessionID: sessionId,
    canonicalRoot,
    preserveChildSession: options.preserveChildSession,
    currentDiskHashes: options.currentDiskHashes,
  })

  const compactionRow = queryCompactionRow(db, sessionId, requestedSeq)
  const compactionSeq = compactionRow?.seq ?? requestedSeq ?? 0
  const compactionReason = compactionRow?.reason ?? "auto"
  const compactionTokensInput = compactionRow?.tok_input ?? 0

  const digestRow = querySessionDigest(db, sessionId)
  const headline = digestRow?.headline ?? `[Root] Session ${sessionId}`
  const pivots = queryIntentPivots(db, sessionId, 5)
  const packetSkills = selectSkillsForPacket(querySkillLoadLedger(db, sessionId))

  const allFiles = evaluated.fileRows
  const packetFiles = selectFilesForPacket(allFiles)
  const staleFiles = evaluated.staleFiles
  const freshFiles = packetFiles.filter((f) => isFreshOrSliceStatus(f.staleness_status))
  const sliceFiles = freshFiles.filter((f) => isSliceStatus(f.staleness_status))
  const fullFreshFiles = freshFiles.filter((f) => !isSliceStatus(f.staleness_status))

  const delegationTurns = queryDelegationTurns(db, sessionId)
  const flaggedDelegations = delegationTurns
    .filter(
      (d) =>
        d.verified_outcome === "blocked_in_text" ||
        d.verified_outcome === "tool_error_inside" ||
        d.tool_error_count > 0,
    )
    .sort((a, b) => b.tool_error_count - a.tool_error_count)

  const provenanceChains = evaluated.chainRows
  const staleChains = provenanceChains.filter((c) => isStaleProvenanceStatus(c.staleness_status))
  const stalePathsList = [...new Set([...staleChains.map((c) => c.target_path), ...staleFiles.map((f) => f.path)])]

  const verificationGateStatus =
    staleChains.length > 0
      ? "verified_stale_by_later_touch"
      : (evaluated.nextDigestVerificationState ??
        digestRow?.verification_state ??
        (provenanceChains.length > 0 && staleFiles.length === 0 ? "verified_passed" : "in_progress_or_unverified"))
  const formattedGateLabel = formatVerificationGateLabel(verificationGateStatus, stalePathsList)

  const topCodeFiles = queryTopCodeFiles(db, 4)
  const cochangeAlerts = queryCochangeAlerts(db, 3)

  const lines: string[] = []
  const headlineAndGateLine = `**Headline:** ${headline} | **Gate:** \`${formattedGateLabel}\` | **Session:** \`${sessionId}\``
  lines.push(`## Substrate Continuity · Headline & Gate · \`${sessionId}\` (seq=${compactionSeq}, ${compactionReason}, ${compactionTokensInput} tok_in)`)
  lines.push(headlineAndGateLine)

  lines.push("", `### 1. Intent Pivot Timeline (${pivots.length})`)
  if (pivots.length === 0) {
    lines.push(`- \`seq=1\` [initial_goal] ${headline} (\`blob:000000000000\`)`)
  } else {
    for (const p of pivots) {
      const clean = p.prompt_excerpt.replace(/\s+/g, " ").trim().slice(0, 38)
      lines.push(`- \`seq=${p.seq}\` [${p.pivot_kind}] ${clean} (\`${shortBlobRef(p.blob_ref)}\`)`)
    }
  }

  lines.push("", `### 2. Working-Memory Manifest (FRESH=${freshFiles.length}, SLICE=${sliceFiles.length}, STALE=${staleFiles.length}, Skills=${packetSkills.length})`)
  if (packetSkills.length > 0) {
    lines.push(`- **Skills (ACTIVE — DO NOT RE-INVOKE):** ${packetSkills.map((s) => `@${s.skill_name}(${s.blob_sha.slice(0, 6)})`).join(", ")}`)
  }
  for (const sf of staleFiles) {
    lines.push(`- **${sf.staleness_status}:** \`${sf.path}#${sf.line_range}\` (read=\`${shortBlobRef(sf.read_blob_sha)}\` != disk=\`${shortBlobRef(sf.disk_blob_sha)}\`)`)
  }
  for (const sl of sliceFiles) {
    lines.push(`- **${sl.staleness_status}:** \`${sl.path}#${sl.line_range}\` (\`${shortBlobRef(sl.read_blob_sha)}\`)`)
  }
  if (fullFreshFiles.length > 0) {
    lines.push(`- **FRESH — DO NOT REREAD:** ${fullFreshFiles.map((f) => `${f.path}#${f.line_range}(${f.read_blob_sha.slice(0, 6)})`).join(", ")}`)
  }

  lines.push("", `### 3. Delegation Trajectory (${delegationTurns.length} turns, ${flaggedDelegations.length} flagged)`)
  const toolErrorTurn = flaggedDelegations.find((d) => d.verified_outcome === "tool_error_inside")
  const blockedTextTurn = flaggedDelegations.find((d) => d.verified_outcome === "blocked_in_text")
  const prioritizedFlagged = [
    ...(toolErrorTurn ? [toolErrorTurn] : []),
    ...(blockedTextTurn && blockedTextTurn !== toolErrorTurn ? [blockedTextTurn] : []),
    ...flaggedDelegations.filter((d) => d !== toolErrorTurn && d !== blockedTextTurn),
  ]
  const turnsToRender =
    prioritizedFlagged.length > 0
      ? [...prioritizedFlagged.slice(0, 2), ...delegationTurns.filter((d) => !prioritizedFlagged.includes(d)).slice(0, 1)].slice(0, 2)
      : delegationTurns.slice(0, 2)
  for (const d of turnsToRender) {
    const blockerSuffix = d.blocker_summary ? ` — ${d.blocker_summary.replace(/\s+/g, " ").slice(0, 38)}` : ""
    lines.push(`- \`${d.child_session_id}\` (t${d.turn_index} ${d.harness}): reported=\`${d.reported_outcome ?? "unknown"}\` -> verified=\`${d.verified_outcome}\` (err=${d.tool_error_count})${blockerSuffix}`)
  }

  lines.push("", `### 4. Provenance Chain (${provenanceChains.length} chains, ${staleChains.length} stale)`)
  for (const c of provenanceChains) {
    const statusLabel = formatProvenanceStatusLabel(c.staleness_status)
    const expectedSha = c.repair_blob_sha || c.read_or_review_blob_sha || c.disk_blob_sha
    const decSeq = c.decision_pivot_seq ?? c.decision_seq ?? 0
    const exitCode = c.verification_exit_code ?? c.receipt_exit_code ?? "none"
    lines.push(`- \`${c.finding_id}\` (seq=${decSeq}, \`${c.child_session_id ?? "root"}\`) -> \`${c.target_path}\` (\`${shortBlobRef(expectedSha)}\` vs \`${shortBlobRef(c.disk_blob_sha)}\`, exit=${exitCode}) => **${statusLabel}**`)
  }

  lines.push("", "### 5. Tier-1 RepoMap & Co-Change Alerts")
  const repoItems = topCodeFiles.map((cf) => {
    const syms = queryExportedTopSymbol(db, cf.path).map((s) => `${s.name}[L${s.start_line}-L${s.end_line}]`).join(",")
    return `\`${cf.path}\`(PR=${cf.pagerank.toFixed(3)}${syms ? `:${syms}` : ""})`
  })
  lines.push(`- **RepoMap:** ${repoItems.join("; ")}`)

  const cochangeItems = cochangeAlerts.map((cc) => {
    const maxProb = Math.max(cc.prob_a_given_b, cc.prob_b_given_a) * 100
    return `\`${cc.file_a}<->${cc.file_b}\`(${maxProb.toFixed(1)}%,${cc.has_static_edge === 0 ? "HIDDEN" : "static"})`
  })
  lines.push(`- **Co-Change:** ${cochangeItems.join("; ")}`)

  let markdown = lines.join("\n")
  const maxChars = Math.max(200, (maxTokensBudget - 1) * 4)
  if (markdown.length > maxChars) {
    markdown = `${markdown.slice(0, maxChars - 16)}\n...(truncated)`
  }

  const charCount = markdown.length
  const tokenCount = estimateTokens(markdown)

  return {
    sessionId,
    sessionID: sessionId,
    compactionSeq,
    compactionReason,
    compactionTokensInput,
    headline,
    verificationGateStatus,
    markdown,
    charCount,
    tokenCount,
    tokenEstimate: tokenCount,
    withinBudget: tokenCount < maxTokensBudget,
    yielded: false,
    sections: {
      headlineAndGate: headlineAndGateLine,
      intentPivotsCount: pivots.length,
      activeSkillsCount: packetSkills.length,
      filesReadCount: packetFiles.length,
      freshFilesCount: freshFiles.length,
      staleFilesCount: staleFiles.length,
      delegationTurnsCount: delegationTurns.length,
      flaggedDelegationCount: flaggedDelegations.length,
      provenanceChainsCount: provenanceChains.length,
      staleProvenanceCount: staleChains.length,
      repoMapFilesCount: topCodeFiles.length,
      cochangeAlertsCount: cochangeAlerts.length,
    },
  }
}

export function applyGuardedCompactionContinuityHook(
  db: Database,
  compactionEvent: CompactionContinuityHookEvent,
  options: CompactionPacketOptions = {},
): GuardedCompactionContinuityResult {
  const guarded = applyCompactionYieldGuard(compactionEvent, () => {
    const packet = buildCompactionContinuationPacket(db, compactionEvent.sessionID, {
      ...options,
      seq: compactionEvent.seq ?? options.seq,
    })
    compactionEvent.system = [...compactionEvent.system, { type: "text", text: packet.markdown }]
    return packet
  })
  return guarded.yielded ? { yielded: true, reason: guarded.reason } : { yielded: false, packet: guarded.value }
}

export function applyCompactionContinuityHook(
  db: Database,
  compactionEvent: CompactionContinuityHookEvent,
  options: CompactionPacketOptions = {},
): CompactionContinuationPacket {
  const guarded = applyGuardedCompactionContinuityHook(db, compactionEvent, options)
  if (guarded.yielded) {
    return createYieldedPacket(compactionEvent.sessionID, compactionEvent.seq ?? options.seq ?? 0, guarded.reason)
  }
  return guarded.packet
}

export function recordCompactionSummaryHash(
  db: Database,
  sessionId: string,
  summaryText: string,
  compactionSeq?: number,
): string {
  const summaryHash = sha256Hex(summaryText)
  try {
    ensureContinuitySchema(db)
    const nowIso = new Date().toISOString()
    if (compactionSeq !== undefined) {
      db.query("UPDATE compaction_continuation_ledger SET summary_hash = ?, updated_at = ? WHERE session_id = ? AND compaction_seq = ?").run(
        summaryHash, nowIso, sessionId, compactionSeq,
      )
    } else {
      db.query(
        `UPDATE compaction_continuation_ledger SET summary_hash = ?, updated_at = ?
         WHERE session_id = ? AND compaction_seq = (SELECT MAX(compaction_seq) FROM compaction_continuation_ledger WHERE session_id = ?)`,
      ).run(summaryHash, nowIso, sessionId, sessionId)
    }
  } catch (err) {
    if (!isReadOnlySqliteError(err)) throw err
  }
  return summaryHash
}

export function querySubstrateContinuity(
  db: Database,
  input: SubstrateContinuityInput = {},
  hookContext?: SubstrateHookContext,
): SubstrateContinuityResult {
  const action = (input.action ?? "status") as SubstrateContinuityAction
  if (!SUPPORTED_CONTINUITY_ACTIONS.has(action)) {
    throw new Error(`Unsupported continuity action "${String(action)}"; use FTS5 / RRF recall for search.`)
  }

  const resolved = resolveDefaultSessionId(db, {
    sessionID: input.sessionID,
    hookContext,
    preserveChildSession: input.preserveChildSession,
  })
  const sessionId = resolved.sessionId

  if (action === "overview") {
    const rows = queryCompactionOverview(db)
    const lines = [
      `## Compaction Continuity Overview (${rows.length} compactions; default session: \`${sessionId}\`)`,
      ...rows.map((r) => `- \`${r.session_id}\` \`seq=${r.seq}\` (${r.reason}, ${r.tok_input} tok_in) | ${r.headline ?? "session"} | gate=\`${r.verification_state ?? "unknown"}\``),
    ]
    return { ok: true, action, resolvedSessionID: sessionId, resolutionSource: resolved.source, content: lines.join("\n"), data: { compactions: rows, defaultSessionId: sessionId } }
  }

  if (action === "intents" || action === "timeline") {
    const pivots = queryIntentPivots(db, sessionId)
    const digest = querySessionDigest(db, sessionId)
    const lines = [
      `## Intent Pivot Timeline · \`${sessionId}\` (${pivots.length} pivots)`,
      `**Headline:** ${digest?.headline ?? sessionId} | **Gate:** \`${digest?.verification_state ?? "unknown"}\``,
      ...pivots.map((p) => `- \`seq=${p.seq}\` [${p.pivot_kind}] ${p.prompt_excerpt} (\`${shortBlobRef(p.blob_ref)}\`)`),
    ]
    return {
      ok: true,
      action,
      resolvedSessionID: sessionId,
      resolutionSource: resolved.source,
      content: lines.join("\n"),
      data: { sessionId, headline: digest?.headline ?? sessionId, verificationState: digest?.verification_state ?? "unknown", userIntents: pivots },
    }
  }

  if (action === "provenance") {
    const report = queryProvenanceReport(db, sessionId, { preserveChildSession: input.preserveChildSession })
    return {
      ok: true,
      action,
      resolvedSessionID: sessionId,
      resolutionSource: resolved.source,
      content: renderProvenanceReport(db, sessionId, { preserveChildSession: input.preserveChildSession }),
      data: {
        sessionId,
        provenanceChains: report.chains,
        staleFiles: report.staleFiles,
        sliceFiles: report.sliceFiles,
        totalFiles: report.files.length,
      },
    }
  }

  const packet = buildCompactionContinuationPacket(db, sessionId, {
    seq: input.seq,
    preserveChildSession: input.preserveChildSession,
  })
  return {
    ok: true,
    action,
    resolvedSessionID: sessionId,
    resolutionSource: resolved.source,
    content: packet.markdown,
    data: { sessionId: packet.sessionId, compactionSeq: packet.compactionSeq, tokenCount: packet.tokenCount, withinBudget: packet.withinBudget, sections: packet.sections },
  }
}

function computeStats(samples: readonly number[]): { readonly medianMs: number; readonly minMs: number; readonly maxMs: number; readonly samplesMs: readonly number[] } {
  if (samples.length === 0) return { medianMs: 0, minMs: 0, maxMs: 0, samplesMs: [] }
  const sorted = [...samples].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return {
    medianMs: Number(sorted[mid]!.toFixed(4)),
    minMs: Number(sorted[0]!.toFixed(4)),
    maxMs: Number(sorted[sorted.length - 1]!.toFixed(4)),
    samplesMs: sorted.map((n) => Number(n.toFixed(4))),
  }
}

export function runSevenSampleCompactionBenchmark(db: Database, samples = 7): CompactionBenchmarkReport {
  const compactionRows = safeReadAll<{ session_id: string; seq: number; reason: string; tok_input: number }>(
    db,
    "SELECT session_id, seq, COALESCE(reason, 'auto') as reason, COALESCE(tok_input, 0) as tok_input FROM compaction ORDER BY rowid ASC",
  )

  for (const c of compactionRows) {
    reconcileProvenanceStaleness(db, c.session_id)
    buildCompactionContinuationPacket(db, c.session_id, { seq: c.seq })
  }
  try { db.exec("PRAGMA wal_checkpoint(TRUNCATE);") } catch {}

  const buildTimes = new Map<string, number[]>()
  const reconcileTimes = new Map<string, number[]>()
  const latestPackets = new Map<string, CompactionContinuationPacket>()

  for (const c of compactionRows) {
    const key = `${c.session_id}:${c.seq}`
    buildTimes.set(key, [])
    reconcileTimes.set(key, [])
  }

  for (let sampleIdx = 0; sampleIdx < samples; sampleIdx++) {
    const ordered = sampleIdx % 2 === 0 ? compactionRows : [...compactionRows].reverse()
    for (const c of ordered) {
      const key = `${c.session_id}:${c.seq}`
      const tRec0 = performance.now()
      reconcileProvenanceStaleness(db, c.session_id)
      reconcileTimes.get(key)!.push(performance.now() - tRec0)

      const tPkt0 = performance.now()
      const pkt = buildCompactionContinuationPacket(db, c.session_id, { seq: c.seq })
      if (!pkt.withinBudget || pkt.tokenCount >= 1200 || pkt.charCount === 0) {
        throw new Error(`Completed-work or token-budget check failed for buildCompactionContinuationPacket(${key}): ${pkt.tokenCount} tokens`)
      }
      buildTimes.get(key)!.push(performance.now() - tPkt0)
      latestPackets.set(key, pkt)
    }
  }

  const entries: CompactionBenchmarkEntry[] = compactionRows.map((c) => {
    const key = `${c.session_id}:${c.seq}`
    const bStats = computeStats(buildTimes.get(key)!)
    const rStats = computeStats(reconcileTimes.get(key)!)
    const pkt = latestPackets.get(key)!
    return {
      sessionId: c.session_id, seq: c.seq, reason: c.reason, tokInput: c.tok_input,
      packetChars: pkt.charCount, packetTokens: pkt.tokenCount, within1200Budget: pkt.withinBudget,
      buildPacketMedianMs: bStats.medianMs, buildPacketMinMs: bStats.minMs, buildPacketMaxMs: bStats.maxMs, buildPacketSamplesMs: bStats.samplesMs,
      reconcileMedianMs: rStats.medianMs, reconcileMinMs: rStats.minMs, reconcileMaxMs: rStats.maxMs, reconcileSamplesMs: rStats.samplesMs,
    }
  })

  return {
    samples,
    compactionsEvaluated: entries.length,
    entries,
    aggregateBuildPacketMedianMs: computeStats(entries.map((e) => e.buildPacketMedianMs)).medianMs,
    aggregateReconcileMedianMs: computeStats(entries.map((e) => e.reconcileMedianMs)).medianMs,
    limiter:
      "Read-only in-process bun:sqlite B-tree scans across intent_pivot, file_read_ledger, skill_load_ledger, delegation_turn, provenance_chain, code_file, and git_cochange with zero host DB syncs and zero SQLite writes during compaction packet synthesis.",
  }
}
