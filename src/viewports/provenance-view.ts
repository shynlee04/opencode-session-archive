import { existsSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import type { Database } from "bun:sqlite"
import {
  computeDiskSliceSha,
  formatStalenessStatus,
  normalizeRepoPath,
  resolveDiskPath,
  sha256Hex,
} from "../archive/primitives.ts"
import {
  ensureContinuitySchema,
  formatProvenanceStatusLabel,
  formatVerificationGateLabel,
  hasContinuityTable,
  hashesMatch,
  isFreshOrSliceStatus,
  isLikelySessionId,
  isReadOnlySqliteError,
  isSliceStatus,
  queryFileReadLedger,
  queryRawProvenanceChains,
  querySessionDigest,
  resolveDefaultSessionId,
  sanitizeLineRange,
  shortBlobRef,
  stripBlobPrefix,
  toHashMap,
  type FileReadLedgerRow,
  type FileStalenessStatus,
  type ProvenanceChainRow,
  type ProvenanceStalenessStatus,
  type StalenessReconciliationResult,
  type SubstrateHookContext,
} from "./continuity-queries.ts"

export interface ProvenanceReconcileOptions {
  readonly canonicalRoot?: string
  readonly projectRoot?: string
  readonly rootDir?: string
  readonly sessionId?: string
  readonly sessionID?: string
  readonly hookContext?: SubstrateHookContext
  readonly preserveChildSession?: boolean
  readonly currentDiskHashes?: ReadonlyMap<string, string> | Record<string, string>
}

export interface ProvenanceQueryOptions {
  readonly canonicalRoot?: string
  readonly hookContext?: SubstrateHookContext
  readonly preserveChildSession?: boolean
  readonly currentDiskHashes?: ReadonlyMap<string, string> | Record<string, string>
}

export interface ProvenanceReportData {
  readonly sessionId: string
  readonly rootSessionId: string
  readonly resolvedChildSessionID: string | null
  readonly gateState: string
  readonly gateLabel: string
  readonly chains: readonly ProvenanceChainRow[]
  readonly files: readonly FileReadLedgerRow[]
  readonly freshFiles: readonly FileReadLedgerRow[]
  readonly sliceFiles: readonly FileReadLedgerRow[]
  readonly fullFreshFiles: readonly FileReadLedgerRow[]
  readonly staleFiles: readonly FileReadLedgerRow[]
  readonly stalePaths: readonly string[]
}

export interface EvaluatedProvenanceStaleness extends StalenessReconciliationResult {
  readonly rootSessionId: string
  readonly resolvedChildSessionID: string | null
  readonly hasStaleChain: boolean
  readonly hasStaleFile: boolean
  readonly allChainsFresh: boolean
  readonly nextDigestVerificationState: string | null
}

const PSEUDO_TARGETS = new Set(["", "session", "(unknown)"])

export function isStaleProvenanceStatus(status: string): boolean {
  return (
    status === "verified_stale_by_later_touch" ||
    status === "STALE_BY_LATER_TOUCH" ||
    status.startsWith("STALE")
  )
}

export function isFreshProvenanceStatus(status: string): boolean {
  return (
    status === "VERIFIED_FRESH" ||
    status === "verified_fresh" ||
    status === "SLICE_FRESH" ||
    status === "FRESH — DO NOT REREAD"
  )
}

function classifyProvenanceStaleness(params: {
  readonly expectedBlobSha: string
  readonly diskBlobSha: string
  readonly verificationExitCode: number | null
  readonly preferLowercaseFresh: boolean
}): ProvenanceStalenessStatus {
  const matches = hashesMatch(params.expectedBlobSha, params.diskBlobSha)
  const verifiedPass = params.verificationExitCode === 0 || params.verificationExitCode === null
  if (matches) {
    if (verifiedPass) return params.preferLowercaseFresh ? "verified_fresh" : "VERIFIED_FRESH"
    return "FRESH — DO NOT REREAD"
  }
  return verifiedPass
    ? "verified_stale_by_later_touch"
    : "STALE (modified since read/review — re-verify slice)"
}

export function filterAndDeduplicateChains(rows: readonly ProvenanceChainRow[]): readonly ProvenanceChainRow[] {
  const bestByTarget = new Map<string, ProvenanceChainRow>()
  for (const row of rows) {
    const trimmedTarget = (row.target_path ?? "").trim()
    if (PSEUDO_TARGETS.has(trimmedTarget)) continue
    const existing = bestByTarget.get(trimmedTarget)
    if (!existing) {
      bestByTarget.set(trimmedTarget, row)
      continue
    }
    const curSeq = row.finding_seq ?? 0
    const prevSeq = existing.finding_seq ?? 0
    const curUpdated = row.updated_at ?? ""
    const prevUpdated = existing.updated_at ?? ""
    const curRowId = row.rowid ?? 0
    const prevRowId = existing.rowid ?? 0
    const isNewer =
      curSeq > prevSeq ||
      (curSeq === prevSeq && curUpdated > prevUpdated) ||
      (curSeq === prevSeq && curUpdated === prevUpdated && curRowId > prevRowId)
    if (isNewer) bestByTarget.set(trimmedTarget, row)
  }
  return [...bestByTarget.values()].sort((a, b) => a.chain_id.localeCompare(b.chain_id))
}

function computeFullDiskShaForPath(
  canonicalRoot: string | undefined,
  rawPath: string,
  normPath: string,
  memo: Map<string, string | null>,
): string | null {
  if (!canonicalRoot && !path.isAbsolute(rawPath)) return null
  const cacheKey = `${canonicalRoot ?? ""}::${normPath}::${rawPath}`
  if (memo.has(cacheKey)) return memo.get(cacheKey)!

  const absResolved = resolveDiskPath(rawPath, canonicalRoot)
  const candidates = path.isAbsolute(rawPath)
    ? [rawPath, ...(canonicalRoot ? [path.join(canonicalRoot, normPath)] : [])]
    : [absResolved, ...(canonicalRoot ? [path.join(canonicalRoot, normPath), path.join(canonicalRoot, rawPath)] : [])]

  for (const absPath of candidates) {
    if (absPath && existsSync(absPath)) {
      try {
        if (statSync(absPath).isFile()) {
          const sha = sha256Hex(readFileSync(absPath))
          memo.set(cacheKey, sha)
          return sha
        }
      } catch {
        // Ignore transient disk read errors on read-only checks.
      }
    }
  }

  memo.set(cacheKey, null)
  return null
}

function extractCaptureBounds(row: FileReadLedgerRow): {
  readonly startLine: number
  readonly endLine: number
  readonly totalLines: number | null
  readonly isTruncated: boolean
  readonly explicitPartialSlice: boolean
} {
  const lineRange = row.line_range ?? ""
  const rangeMatch = /L(\d+)-L(\d+)(?:\s+of\s+(\d+))?/.exec(lineRange)
  const parsedStart = rangeMatch ? Number.parseInt(rangeMatch[1]!, 10) : null
  const parsedEnd = rangeMatch ? Number.parseInt(rangeMatch[2]!, 10) : null
  const parsedTotal = rangeMatch?.[3] ? Number.parseInt(rangeMatch[3]!, 10) : null

  const startLine = typeof row.start_line === "number" && row.start_line > 0 ? row.start_line : (parsedStart ?? 1)
  const totalLines = typeof row.total_lines === "number" && row.total_lines > 0 ? row.total_lines : parsedTotal
  const isTruncated =
    Boolean(row.is_truncated) ||
    lineRange.startsWith("SLICE ") ||
    lineRange.includes("truncated") ||
    isSliceStatus(row.staleness_status ?? "")
  const endLine =
    typeof row.end_line === "number" && row.end_line >= startLine
      ? row.end_line
      : parsedEnd && parsedEnd >= startLine
        ? parsedEnd
        : (totalLines ?? 1_000_000)

  return {
    startLine,
    endLine,
    totalLines,
    isTruncated,
    explicitPartialSlice: isTruncated || startLine > 1 || (totalLines !== null && endLine < totalLines),
  }
}

function parseReconcileArgs(
  db: Database,
  secondArg?: string | ProvenanceReconcileOptions,
  thirdArg?: string | ReadonlyMap<string, string> | Record<string, string> | ProvenanceReconcileOptions,
): {
  readonly canonicalRoot?: string
  readonly explicitSessionId?: string
  readonly hookContext?: SubstrateHookContext
  readonly preserveChildSession?: boolean
  readonly currentDiskHashes?: ReadonlyMap<string, string> | Record<string, string>
  readonly calledWithCanonicalRoot: boolean
} {
  let canonicalRoot: string | undefined
  let explicitSessionId: string | undefined
  let hookContext: SubstrateHookContext | undefined
  let preserveChildSession: boolean | undefined
  let currentDiskHashes: ReadonlyMap<string, string> | Record<string, string> | undefined
  let calledWithCanonicalRoot = false

  if (typeof secondArg === "string") {
    if (typeof thirdArg === "string") {
      canonicalRoot = secondArg
      explicitSessionId = thirdArg
      calledWithCanonicalRoot = true
    } else if (isLikelySessionId(db, secondArg)) {
      explicitSessionId = secondArg
      if (thirdArg instanceof Map) {
        currentDiskHashes = thirdArg
      } else if (thirdArg && typeof thirdArg === "object") {
        const opts = thirdArg as Record<string, unknown>
        if (
          "canonicalRoot" in opts ||
          "projectRoot" in opts ||
          "rootDir" in opts ||
          "currentDiskHashes" in opts ||
          "hookContext" in opts ||
          "preserveChildSession" in opts
        ) {
          canonicalRoot = (opts.canonicalRoot ?? opts.projectRoot ?? opts.rootDir) as string | undefined
          currentDiskHashes = opts.currentDiskHashes as ReadonlyMap<string, string> | Record<string, string> | undefined
          hookContext = opts.hookContext as SubstrateHookContext | undefined
          preserveChildSession = typeof opts.preserveChildSession === "boolean" ? opts.preserveChildSession : undefined
          if (canonicalRoot) calledWithCanonicalRoot = true
        } else {
          currentDiskHashes = thirdArg as Record<string, string>
        }
      }
    } else {
      canonicalRoot = secondArg
      calledWithCanonicalRoot = true
      if (thirdArg && typeof thirdArg === "object" && !(thirdArg instanceof Map)) {
        const opts = thirdArg as Record<string, unknown>
        explicitSessionId = (opts.sessionID ?? opts.sessionId) as string | undefined
        currentDiskHashes = opts.currentDiskHashes as ReadonlyMap<string, string> | Record<string, string> | undefined
        hookContext = opts.hookContext as SubstrateHookContext | undefined
        preserveChildSession = typeof opts.preserveChildSession === "boolean" ? opts.preserveChildSession : undefined
      }
    }
  } else if (secondArg && typeof secondArg === "object") {
    canonicalRoot = secondArg.canonicalRoot ?? secondArg.projectRoot ?? secondArg.rootDir
    explicitSessionId = secondArg.sessionID ?? secondArg.sessionId
    hookContext = secondArg.hookContext
    preserveChildSession = secondArg.preserveChildSession
    currentDiskHashes = secondArg.currentDiskHashes
    if (canonicalRoot) calledWithCanonicalRoot = true
  }

  return { canonicalRoot, explicitSessionId, hookContext, preserveChildSession, currentDiskHashes, calledWithCanonicalRoot }
}

/** Pure read-only staleness evaluation safe on `{ readonly: true }` SQLite connections. */
export function evaluateProvenanceStaleness(
  db: Database,
  secondArg?: string | ProvenanceReconcileOptions,
  thirdArg?: string | ReadonlyMap<string, string> | Record<string, string> | ProvenanceReconcileOptions,
): EvaluatedProvenanceStaleness {
  const t0 = performance.now()
  const parsed = parseReconcileArgs(db, secondArg, thirdArg)
  const resolved = resolveDefaultSessionId(db, {
    sessionID: parsed.explicitSessionId,
    hookContext: parsed.hookContext,
    preserveChildSession: parsed.preserveChildSession,
  })
  const sessionId = resolved.sessionId
  const hashMap = toHashMap(parsed.currentDiskHashes)
  const diskMemo = new Map<string, string | null>()
  const nowIso = new Date().toISOString()

  const fileRowsBefore = queryFileReadLedger(db, sessionId)
  const chainRowsBefore = filterAndDeduplicateChains(queryRawProvenanceChains(db, sessionId))

  const transitionedFilePaths: string[] = []
  const transitionedChainIds: string[] = []
  const updatedFiles: FileReadLedgerRow[] = []
  const updatedChains: ProvenanceChainRow[] = []

  for (const row of fileRowsBefore) {
    const norm = normalizeRepoPath(row.path, parsed.canonicalRoot)
    const recordedSha = stripBlobPrefix(row.read_blob_sha || row.blob_sha256 || row.blob_sha)
    const rawBlobSha = stripBlobPrefix(row.blob_sha256 || row.blob_sha || row.read_blob_sha)
    const bounds = extractCaptureBounds(row)
    const overrideHash = hashMap.get(row.path) ?? hashMap.get(norm)

    let nextDiskSha = row.disk_blob_sha || recordedSha
    let nextStatus: FileStalenessStatus = row.staleness_status
    let nextLineRange = sanitizeLineRange(row.line_range, bounds.totalLines, bounds.endLine)

    if (overrideHash !== undefined) {
      nextDiskSha = stripBlobPrefix(overrideHash)
      nextStatus = hashesMatch(recordedSha, nextDiskSha)
        ? bounds.explicitPartialSlice
          ? formatStalenessStatus("SLICE", bounds.startLine, bounds.endLine, bounds.totalLines)
          : "FRESH — DO NOT REREAD"
        : "STALE (modified since read/review — re-verify slice)"
    } else {
      const absPath = parsed.canonicalRoot || path.isAbsolute(row.path) ? resolveDiskPath(row.path, parsed.canonicalRoot) : ""
      if (parsed.canonicalRoot || (absPath && existsSync(absPath))) {
        const reconciled = computeDiskSliceSha(absPath, {
          startLine: bounds.startLine, endLine: bounds.endLine, totalLines: bounds.totalLines,
          isTruncated: bounds.isTruncated, sliceSha: recordedSha, rawBlobSha,
        })
        nextStatus = reconciled.stalenessStatus
        if (reconciled.state === "FRESH") {
          nextDiskSha = reconciled.diskFullSha ?? recordedSha
          nextLineRange = sanitizeLineRange(row.line_range, reconciled.currentTotalLines ?? bounds.totalLines, bounds.endLine)
        } else if (reconciled.state === "SLICE") {
          nextDiskSha = reconciled.diskSliceSha ?? recordedSha
          nextLineRange = sanitizeLineRange(reconciled.lineRange, reconciled.currentTotalLines ?? bounds.totalLines, bounds.endLine)
        } else {
          nextDiskSha = reconciled.diskSliceSha ?? reconciled.diskFullSha ?? "missing"
          nextLineRange = sanitizeLineRange(row.line_range, reconciled.currentTotalLines ?? bounds.totalLines, bounds.endLine)
        }
      } else {
        nextStatus = hashesMatch(recordedSha, nextDiskSha)
          ? bounds.explicitPartialSlice
            ? formatStalenessStatus("SLICE", bounds.startLine, bounds.endLine, bounds.totalLines)
            : "FRESH — DO NOT REREAD"
          : "STALE (modified since read/review — re-verify slice)"
      }
    }

    if (nextDiskSha !== row.disk_blob_sha || nextStatus !== row.staleness_status || nextLineRange !== row.line_range) {
      transitionedFilePaths.push(row.path)
    }
    updatedFiles.push({ ...row, line_range: nextLineRange, disk_blob_sha: nextDiskSha, staleness_status: nextStatus })
  }

  for (const chain of chainRowsBefore) {
    const norm = normalizeRepoPath(chain.target_path, parsed.canonicalRoot)
    const expectedSha = chain.repair_blob_sha || chain.read_or_review_blob_sha || chain.receipt_blob_sha || chain.disk_blob_sha
    const overrideHash = hashMap.get(chain.target_path) ?? hashMap.get(norm)
    const exitCode = chain.verification_exit_code ?? chain.receipt_exit_code ?? 0
    const preferLowercaseFresh = parsed.calledWithCanonicalRoot || chain.staleness_status === "verified_fresh"
    const matchingFile = updatedFiles.find((f) => f.path === chain.target_path || normalizeRepoPath(f.path, parsed.canonicalRoot) === norm)

    let nextDiskSha: string
    let nextStatus: ProvenanceStalenessStatus

    if (overrideHash === undefined && matchingFile) {
      if (isSliceStatus(matchingFile.staleness_status) && (hashesMatch(expectedSha, matchingFile.read_blob_sha) || hashesMatch(expectedSha, matchingFile.disk_blob_sha))) {
        nextDiskSha = matchingFile.disk_blob_sha || expectedSha
        nextStatus = "SLICE_FRESH"
      } else if (matchingFile.staleness_status === "FRESH — DO NOT REREAD" && (hashesMatch(expectedSha, matchingFile.disk_blob_sha) || hashesMatch(expectedSha, matchingFile.read_blob_sha))) {
        nextDiskSha = matchingFile.disk_blob_sha || expectedSha
        nextStatus = preferLowercaseFresh ? "verified_fresh" : "VERIFIED_FRESH"
      } else if (!isFreshOrSliceStatus(matchingFile.staleness_status)) {
        nextDiskSha = matchingFile.disk_blob_sha || "missing"
        nextStatus = exitCode === 0 || exitCode === null ? "verified_stale_by_later_touch" : "STALE (modified since read/review — re-verify slice)"
      } else {
        const liveDiskSha = computeFullDiskShaForPath(parsed.canonicalRoot, chain.target_path, norm, diskMemo)
        nextDiskSha = liveDiskSha ?? (parsed.canonicalRoot ? "missing" : chain.disk_blob_sha || expectedSha)
        nextStatus = classifyProvenanceStaleness({ expectedBlobSha: expectedSha, diskBlobSha: nextDiskSha, verificationExitCode: exitCode, preferLowercaseFresh })
      }
    } else {
      const liveDiskSha =
        overrideHash !== undefined
          ? stripBlobPrefix(overrideHash)
          : computeFullDiskShaForPath(parsed.canonicalRoot, chain.target_path, norm, diskMemo)
      nextDiskSha = liveDiskSha ?? (parsed.canonicalRoot ? "missing" : chain.disk_blob_sha || expectedSha)
      nextStatus = classifyProvenanceStaleness({ expectedBlobSha: expectedSha, diskBlobSha: nextDiskSha, verificationExitCode: exitCode, preferLowercaseFresh })
    }

    if (nextDiskSha !== chain.disk_blob_sha || nextStatus !== chain.staleness_status) {
      transitionedChainIds.push(chain.chain_id)
    }
    updatedChains.push({ ...chain, disk_blob_sha: nextDiskSha, staleness_status: nextStatus, updated_at: nowIso })
  }

  const freshFiles = updatedFiles.filter((f) => isFreshOrSliceStatus(f.staleness_status))
  const sliceFiles = updatedFiles.filter((f) => isSliceStatus(f.staleness_status))
  const staleFiles = updatedFiles.filter((f) => !isFreshOrSliceStatus(f.staleness_status))
  const hasStaleChain = updatedChains.some((c) => isStaleProvenanceStatus(c.staleness_status))
  const hasStaleFile = staleFiles.length > 0
  const allChainsFresh = updatedChains.length > 0 && updatedChains.every((c) => isFreshProvenanceStatus(c.staleness_status))
  const nextDigestVerificationState =
    hasStaleChain || (hasStaleFile && (updatedChains.length > 0 || transitionedFilePaths.length > 0))
      ? "verified_stale_by_later_touch"
      : allChainsFresh && !hasStaleFile
        ? "verified_passed"
        : null
  const verifiedFreshChainsCount = updatedChains.filter((c) => isFreshProvenanceStatus(c.staleness_status)).length

  return {
    sessionId,
    sessionID: sessionId,
    rootSessionId: resolved.rootSessionId,
    resolvedChildSessionID: resolved.resolvedChildSessionID,
    totalFilesChecked: updatedFiles.length,
    freshFilesCount: freshFiles.length,
    sliceFilesCount: sliceFiles.length,
    staleFilesCount: staleFiles.length,
    freshFiles,
    sliceFiles,
    staleFiles,
    totalChainsChecked: updatedChains.length,
    verifiedFreshChainsCount,
    staleChainsCount: updatedChains.length - verifiedFreshChainsCount,
    transitionedFilePaths,
    transitionedChainIds,
    fileRows: updatedFiles,
    chainRows: updatedChains,
    hasStaleChain,
    hasStaleFile,
    allChainsFresh,
    nextDigestVerificationState,
    elapsedMs: performance.now() - t0,
  }
}

export function reconcileProvenanceStaleness(
  db: Database,
  secondArg?: string | ProvenanceReconcileOptions,
  thirdArg?: string | ReadonlyMap<string, string> | Record<string, string> | ProvenanceReconcileOptions,
): StalenessReconciliationResult {
  const t0 = performance.now()
  try {
    if (!hasContinuityTable(db, "provenance_chain") || !hasContinuityTable(db, "file_read_ledger")) {
      ensureContinuitySchema(db)
    }
  } catch (err) {
    if (!isReadOnlySqliteError(err)) throw err
  }

  const evaluated = evaluateProvenanceStaleness(db, secondArg, thirdArg)

  try {
    const tx = db.transaction(() => {
      if (hasContinuityTable(db, "provenance_chain")) {
        db.query(
          "DELETE FROM provenance_chain WHERE (root_session_id = ? OR session_id = ?) AND TRIM(COALESCE(target_path, '')) IN ('session', '(unknown)', '')",
        ).run(evaluated.sessionId, evaluated.sessionId)
        db.query(
          `DELETE FROM provenance_chain
           WHERE (root_session_id = ? OR session_id = ?)
             AND rowid NOT IN (
               SELECT rowid FROM (
                 SELECT rowid, ROW_NUMBER() OVER (PARTITION BY target_path ORDER BY COALESCE(finding_seq, 0) DESC, updated_at DESC, rowid DESC) AS rn
                 FROM provenance_chain WHERE root_session_id = ? OR session_id = ?
               ) WHERE rn = 1
             )`,
        ).run(evaluated.sessionId, evaluated.sessionId, evaluated.sessionId, evaluated.sessionId)
      }

      if (evaluated.transitionedFilePaths.length > 0 && hasContinuityTable(db, "file_read_ledger")) {
        const updateFile = db.prepare(
          "UPDATE file_read_ledger SET line_range = ?, disk_blob_sha = ?, staleness_status = ? WHERE session_id = ? AND path = ?",
        )
        const changed = new Set(evaluated.transitionedFilePaths)
        for (const f of evaluated.fileRows) {
          if (changed.has(f.path)) updateFile.run(f.line_range, f.disk_blob_sha, f.staleness_status, f.session_id, f.path)
        }
      }

      if (evaluated.transitionedChainIds.length > 0 && hasContinuityTable(db, "provenance_chain")) {
        const updateChain = db.prepare("UPDATE provenance_chain SET disk_blob_sha = ?, staleness_status = ?, updated_at = ? WHERE chain_id = ?")
        const changed = new Set(evaluated.transitionedChainIds)
        for (const c of evaluated.chainRows) {
          if (changed.has(c.chain_id)) updateChain.run(c.disk_blob_sha, c.staleness_status, c.updated_at, c.chain_id)
        }
      }

      if (evaluated.nextDigestVerificationState && hasContinuityTable(db, "session_semantic_digest")) {
        db.prepare("UPDATE session_semantic_digest SET verification_state = ? WHERE session_id = ? OR root_id = ?").run(
          evaluated.nextDigestVerificationState,
          evaluated.sessionId,
          evaluated.sessionId,
        )
      }
    })
    tx.immediate()
  } catch (err) {
    if (!isReadOnlySqliteError(err)) throw err
  }

  return { ...evaluated, elapsedMs: performance.now() - t0 }
}

export function renderVerificationGateLine(verificationState: string | null | undefined, stalePaths?: readonly string[]): string {
  return `**Gate:** \`${formatVerificationGateLabel(verificationState, stalePaths)}\``
}

/** Read-only provenance query safe on `{ readonly: true }` index.sqlite handles. */
export function queryProvenanceReport(
  db: Database,
  sessionId?: string,
  optionsOrCanonicalRoot?: string | ProvenanceQueryOptions,
): ProvenanceReportData {
  const options = typeof optionsOrCanonicalRoot === "string" ? { canonicalRoot: optionsOrCanonicalRoot } : optionsOrCanonicalRoot
  const evaluated = evaluateProvenanceStaleness(db, {
    sessionID: sessionId,
    canonicalRoot: options?.canonicalRoot,
    hookContext: options?.hookContext,
    preserveChildSession: options?.preserveChildSession,
    currentDiskHashes: options?.currentDiskHashes,
  })
  const digestRow = querySessionDigest(db, evaluated.sessionId)
  const staleChainPaths = evaluated.chainRows.filter((c) => isStaleProvenanceStatus(c.staleness_status)).map((c) => c.target_path)
  const stalePaths = [...new Set([...staleChainPaths, ...evaluated.staleFiles.map((f) => f.path)])]
  const gateState =
    staleChainPaths.length > 0
      ? "verified_stale_by_later_touch"
      : (evaluated.nextDigestVerificationState ??
        digestRow?.verification_state ??
        (evaluated.chainRows.length > 0 && evaluated.staleFiles.length === 0 ? "verified_passed" : "unverified"))

  return {
    sessionId: evaluated.sessionId,
    rootSessionId: evaluated.rootSessionId,
    resolvedChildSessionID: evaluated.resolvedChildSessionID,
    gateState,
    gateLabel: formatVerificationGateLabel(gateState, stalePaths),
    chains: evaluated.chainRows,
    files: evaluated.fileRows,
    freshFiles: evaluated.freshFiles,
    sliceFiles: evaluated.sliceFiles,
    fullFreshFiles: evaluated.freshFiles.filter((f) => !isSliceStatus(f.staleness_status)),
    staleFiles: evaluated.staleFiles,
    stalePaths,
  }
}

export function renderProvenanceReport(
  db: Database,
  sessionId?: string,
  optionsOrCanonicalRoot?: string | ProvenanceQueryOptions,
): string {
  const report = queryProvenanceReport(db, sessionId, optionsOrCanonicalRoot)
  const lines = [
    `## Provenance & Staleness Ledger · \`${report.sessionId}\``,
    renderVerificationGateLine(report.gateState, report.stalePaths),
    ...report.chains.map((c) => {
      const expectedSha = c.repair_blob_sha || c.read_or_review_blob_sha || c.disk_blob_sha
      return `- \`${c.chain_id}\` (\`${c.finding_id}\`) -> \`${c.target_path}\` (\`${shortBlobRef(expectedSha)}\` vs \`${shortBlobRef(c.disk_blob_sha)}\`) | **${formatProvenanceStatusLabel(c.staleness_status)}** [${c.staleness_status}]`
    }),
    `- Files tracked: ${report.files.length} (${report.freshFiles.length} FRESH [${report.sliceFiles.length} SLICE], ${report.staleFiles.length} STALE)`,
    ...(report.fullFreshFiles.length > 0
      ? [
          `  - **FRESH — DO NOT REREAD:** ${report.fullFreshFiles
            .slice(0, 14)
            .map((f) => `\`${f.path}#${f.line_range}\`(${f.read_blob_sha.slice(0, 6)})`)
            .join(", ")}`,
        ]
      : []),
    ...report.sliceFiles.map(
      (sl) => `  - **${sl.staleness_status}:** \`${sl.path}#${sl.line_range}\` (slice=\`${shortBlobRef(sl.read_blob_sha)}\`, disk=\`${shortBlobRef(sl.disk_blob_sha)}\`)`,
    ),
    ...report.staleFiles.map(
      (sf) => `  - **${sf.staleness_status}:** \`${sf.path}#${sf.line_range}\` (read=\`${shortBlobRef(sf.read_blob_sha)}\` != disk=\`${shortBlobRef(sf.disk_blob_sha)}\`)`,
    ),
  ]
  return lines.join("\n")
}

export const renderProvenanceViewport = renderProvenanceReport
