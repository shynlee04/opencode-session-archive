import { realpathSync } from "node:fs"
import path from "node:path"
import type { Database } from "bun:sqlite"
import { normalizeRepoPath, sha256Hex } from "../archive/primitives.ts"
import { hasTable } from "../governance/frontmatter-graph.ts"
import { runImmediateTransaction } from "../honeycomb/schema-ddl.ts"

export interface NormalizedErrorSignature {
  readonly errorClass: string
  readonly normalizedSignature: string
  readonly errorSignatureHash: string
  readonly patternId: string
  readonly symptomSummary: string
}

export type ErrorPatternRefusalReason =
  | "missing_failing_receipt"
  | "failing_receipt_did_not_fail"
  | "missing_passing_receipt"
  | "passing_receipt_did_not_pass"
  | "missing_repair_diff"
  | "missing_error_symptom"
  | "inverted_receipt_order"
  | "mismatched_workspace_cwd"
  | "missing_worktree_tree_sha"
  | "unchanged_worktree_between_receipts"

export interface SynthesizeErrorPatternInput {
  readonly failingReceiptId: string
  readonly passingReceiptId: string
  readonly rawErrorOutput: string
  readonly changedFiles: readonly string[]
  readonly repairDiffSummary: string
  readonly repairDiffContent?: string
  readonly repairCommitSha?: string
  readonly codeAnchor?: string
  readonly promotedCheckUri?: string | null
  readonly nowMs?: number
}

export interface KbErrorPatternRecord {
  readonly patternId: string
  readonly errorClass: string
  readonly errorSignatureHash: string
  readonly toolOrCommand: string
  readonly codeAnchor: string
  readonly symptomSummary: string
  readonly repairDiffSummary: string
  readonly rootCauseSummary: string
  readonly failingReceiptUri: string
  readonly repairCommitOrBlobUri: string
  readonly passingReceiptUri: string
  readonly verifiedByReceiptId: string
  readonly occurrences: number
  readonly promotedCheckUri: string | null
  readonly lastSeenAt: number
}

export type SynthesizeErrorPatternResult =
  | { readonly recorded: true; readonly created: boolean; readonly pattern: KbErrorPatternRecord }
  | { readonly recorded: false; readonly reason: ErrorPatternRefusalReason; readonly detail: string; readonly pattern: null }

export interface QueryErrorPatternsOptions {
  readonly minOccurrences?: number
  readonly codeAnchor?: string
  readonly errorClass?: string
  readonly query?: string
  readonly limit?: number
}

interface ReceiptLookupRow {
  readonly rowid: number
  readonly receipt_uri: string
  readonly session_id: string
  readonly command: string
  readonly cwd: string
  readonly exit_code: number
  readonly outcome: string
  readonly worktree_tree_sha: string
  readonly executed_at: number
}

interface StoredErrorPatternRow {
  readonly pattern_id: string
  readonly error_class: string
  readonly tool_or_command: string
  readonly code_anchor: string
  readonly root_cause_summary: string
  readonly failing_receipt_uri: string
  readonly repair_commit_or_blob_uri: string
  readonly passing_receipt_uri: string
  readonly recurrence_count: number
  readonly promoted_check_uri: string | null
  readonly updated_at: number
}

const ANSI_ESCAPE_RE = /\u001B\[[0-9;?]*[ -/]*[@-~]/g
const REPAIR_SEPARATOR = " | Fix: "

function normalizeReceiptLookupUri(rawId: string): string {
  const trimmed = rawId.trim()
  return trimmed.startsWith("hm://") ? trimmed : `hm://receipt/${trimmed}`
}

function stripVolatileTokens(text: string): string {
  return text
    .replace(ANSI_ESCAPE_RE, "")
    .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/g, "<ts>")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<uuid>")
    .replace(/\b0x[0-9a-f]{4,}\b/gi, "<hex>")
    .replace(/(?:\/(?:tmp|private|var|Users|home)\/[^\s:)\]]+)/g, "<path>")
    .replace(/[A-Za-z]:\\[^\s:)\]]+/g, "<path>")
    .replace(/:\d+(?::\d+)?\b/g, ":<line>")
    .replace(/\bL\d+(?:-L?\d+)?\b/g, "L<line>")
    .replace(/\bline\s+\d+\b/gi, "line <line>")
    .replace(/\(?\b\d+(?:\.\d+)?\s*(?:ms|s)\b\)?/gi, "<dur>")
    .replace(/\b1[6789]\d{11}\b/g, "<epoch>")
    .replace(/\s+/g, " ")
    .trim()
}

function detectErrorClass(cleanText: string): string {
  const tsCode = /\berror\s+(TS\d{4,5})\b/i.exec(cleanText)
  if (tsCode) return tsCode[1]!.toUpperCase()
  const sqliteErr = /\b(SQLITE_[A-Z_]+)\b/.exec(cleanText)
  if (sqliteErr) return sqliteErr[1]!
  const jsErr = /\b([A-Z][A-Za-z0-9]*(?:Error|Exception))\b/.exec(cleanText)
  if (jsErr) return jsErr[1]!
  const errno = /\b(ENOENT|EACCES|EPERM|EEXIST|EISDIR|ENOTDIR|ECONNREFUSED|ETIMEDOUT)\b/.exec(cleanText)
  if (errno) return errno[1]!
  return "CommandFailure"
}

function extractPrimaryErrorLine(rawError: string): string {
  const cleanLines = rawError
    .replace(ANSI_ESCAPE_RE, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^\s*at\s+/.test(line) && !/^[-^~|]+$/.test(line))
  const errorLine =
    cleanLines.find((line) => /(?:Error|Exception|TS\d{4,5}|SQLITE_|FAIL|Assertion|Expected)/i.test(line)) ??
    cleanLines[0] ??
    ""
  return errorLine
}

function compactSummary(text: string, maxLen = 180): string {
  const single = text
    .replace(ANSI_ESCAPE_RE, "")
    .replace(/\bat\s+[^\s(]+\s+\([^)]+\)/g, "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim()
  return single.length <= maxLen ? single : `${single.slice(0, maxLen - 1)}…`
}

/** Normalizes raw failure output by stripping volatile lines, temp paths, and timestamps into a stable signature. */
export function normalizeErrorSignature(rawError: string): NormalizedErrorSignature {
  const primaryLine = extractPrimaryErrorLine(rawError)
  const stripped = stripVolatileTokens(primaryLine || rawError)
  const errorClass = detectErrorClass(primaryLine || rawError)
  const normalizedSignature = stripped.toLowerCase().slice(0, 240)
  const errorSignatureHash = sha256Hex(`${errorClass}\0${normalizedSignature}`)
  const patternId = `kb_err_${errorSignatureHash.slice(0, 16)}`
  const symptomSummary = compactSummary(primaryLine || stripped || errorClass)
  return {
    errorClass,
    normalizedSignature,
    errorSignatureHash,
    patternId,
    symptomSummary,
  }
}

function realpathSafe(targetPath: string): string {
  const resolved = path.resolve(targetPath)
  try { return realpathSync(resolved) } catch { return resolved }
}

function lookupReceipt(db: Database, rawId: string): ReceiptLookupRow | null {
  const trimmed = rawId.trim()
  if (!trimmed || !hasTable(db, "verification_receipt")) return null
  const uri = normalizeReceiptLookupUri(trimmed)
  return db
    .query(
      `SELECT rowid, receipt_uri, session_id, command, cwd, exit_code, outcome, worktree_tree_sha, executed_at
       FROM verification_receipt WHERE receipt_uri = ? OR receipt_uri = ? LIMIT 1`,
    )
    .get(trimmed, uri) as ReceiptLookupRow | null
}

function splitRootCause(rootCauseSummary: string): { readonly symptomSummary: string; readonly repairDiffSummary: string } {
  const idx = rootCauseSummary.indexOf(REPAIR_SEPARATOR)
  if (idx < 0) return { symptomSummary: rootCauseSummary, repairDiffSummary: "" }
  return {
    symptomSummary: rootCauseSummary.slice(0, idx).trim(),
    repairDiffSummary: rootCauseSummary.slice(idx + REPAIR_SEPARATOR.length).trim(),
  }
}

function mapStoredRow(row: StoredErrorPatternRow, explicitHash?: string): KbErrorPatternRecord {
  const { symptomSummary, repairDiffSummary } = splitRootCause(row.root_cause_summary)
  const hashFromId = row.pattern_id.startsWith("kb_err_") ? row.pattern_id.slice("kb_err_".length) : row.pattern_id
  return {
    patternId: row.pattern_id,
    errorClass: row.error_class,
    errorSignatureHash: explicitHash ?? hashFromId,
    toolOrCommand: row.tool_or_command,
    codeAnchor: row.code_anchor,
    symptomSummary,
    repairDiffSummary,
    rootCauseSummary: row.root_cause_summary,
    failingReceiptUri: row.failing_receipt_uri,
    repairCommitOrBlobUri: row.repair_commit_or_blob_uri,
    passingReceiptUri: row.passing_receipt_uri,
    verifiedByReceiptId: row.passing_receipt_uri,
    occurrences: row.recurrence_count,
    promotedCheckUri: row.promoted_check_uri,
    lastSeenAt: row.updated_at,
  }
}

function refuse(reason: ErrorPatternRefusalReason, detail: string): SynthesizeErrorPatternResult {
  return { recorded: false, reason, detail, pattern: null }
}

/**
 * Synthesizes and persists a grounded L3 `kb_error_pattern` strictly from a verified
 * `(failing receipt -> repairing diff -> passing receipt)` chain inside `BEGIN IMMEDIATE`.
 */
export function synthesizeErrorPattern(
  db: Database,
  input: SynthesizeErrorPatternInput,
): SynthesizeErrorPatternResult {
  const rawError = input.rawErrorOutput.trim()
  if (!rawError) {
    return refuse("missing_error_symptom", "Cannot synthesize kb_error_pattern without observed failure output.")
  }

  const changedFiles = [...new Set(input.changedFiles.map((p) => normalizeRepoPath(p)).filter(Boolean))].sort()
  const repairSummary = compactSummary(input.repairDiffSummary, 160)
  if (changedFiles.length === 0 || !repairSummary) {
    return refuse(
      "missing_repair_diff",
      "Cannot synthesize kb_error_pattern without non-empty changedFiles and repairDiffSummary.",
    )
  }

  const failing = lookupReceipt(db, input.failingReceiptId)
  if (!failing) {
    return refuse("missing_failing_receipt", `Failing receipt not found: ${input.failingReceiptId}`)
  }
  const failingIsFailure = failing.exit_code !== 0 || failing.outcome.trim().toLowerCase() === "fail"
  if (!failingIsFailure) {
    return refuse(
      "failing_receipt_did_not_fail",
      `Receipt ${failing.receipt_uri} did not fail (exit=${failing.exit_code}, outcome=${failing.outcome}).`,
    )
  }

  const passing = lookupReceipt(db, input.passingReceiptId)
  if (!passing) {
    return refuse("missing_passing_receipt", `Passing receipt not found: ${input.passingReceiptId}`)
  }
  if (passing.exit_code !== 0 || passing.outcome.trim().toLowerCase() !== "pass") {
    return refuse(
      "passing_receipt_did_not_pass",
      `Receipt ${passing.receipt_uri} did not pass (exit=${passing.exit_code}, outcome=${passing.outcome}).`,
    )
  }

  if (realpathSafe(failing.cwd) !== realpathSafe(passing.cwd)) {
    return refuse(
      "mismatched_workspace_cwd",
      `Failing receipt cwd (${failing.cwd}) does not match passing receipt cwd (${passing.cwd}).`,
    )
  }

  if (!failing.worktree_tree_sha.trim() || !passing.worktree_tree_sha.trim()) {
    return refuse(
      "missing_worktree_tree_sha",
      `Both failing and passing receipts must record a non-empty worktree_tree_sha.`,
    )
  }

  if (
    passing.receipt_uri === failing.receipt_uri ||
    passing.executed_at < failing.executed_at ||
    (passing.executed_at === failing.executed_at && passing.rowid <= failing.rowid)
  ) {
    return refuse(
      "inverted_receipt_order",
      `Passing receipt ${passing.receipt_uri} must occur strictly after failing receipt ${failing.receipt_uri}.`,
    )
  }

  if (failing.worktree_tree_sha === passing.worktree_tree_sha) {
    return refuse(
      "unchanged_worktree_between_receipts",
      `Worktree tree SHA did not change between ${failing.receipt_uri} and ${passing.receipt_uri}; refusing flaky retry.`,
    )
  }

  const sig = normalizeErrorSignature(rawError)
  const codeAnchor = input.codeAnchor?.trim() ? normalizeRepoPath(input.codeAnchor) : changedFiles[0]!
  const repairUri = input.repairCommitSha?.trim()
    ? `git://commit/${input.repairCommitSha.trim()}`
    : `diff:${sha256Hex(`${changedFiles.join(",")}\0${input.repairDiffContent ?? repairSummary}`).slice(0, 16)}`
  const rootCauseSummary = `${sig.symptomSummary}${REPAIR_SEPARATOR}${repairSummary}`
  const updatedAt = input.nowMs ?? passing.executed_at ?? Date.now()
  const promotedCheckUri = input.promotedCheckUri?.trim() || null

  const persisted = runImmediateTransaction(db, () => {
    const existingRow = db
      .query("SELECT * FROM kb_error_pattern WHERE pattern_id = ? LIMIT 1")
      .get(sig.patternId) as StoredErrorPatternRow | null

    const alreadyLinked = hasTable(db, "provenance_edge")
      ? Boolean(
          db
            .query("SELECT 1 FROM provenance_edge WHERE src_uri = ? AND dst_uri = ? AND relation = 'repairs' LIMIT 1")
            .get(passing.receipt_uri, failing.receipt_uri),
        )
      : false

    if (
      existingRow &&
      (alreadyLinked ||
        (existingRow.failing_receipt_uri === failing.receipt_uri &&
          existingRow.passing_receipt_uri === passing.receipt_uri))
    ) {
      return { created: false, row: existingRow }
    }

    const row = db
      .query(
        `INSERT INTO kb_error_pattern (
           pattern_id, error_class, tool_or_command, code_anchor, root_cause_summary,
           failing_receipt_uri, repair_commit_or_blob_uri, passing_receipt_uri,
           recurrence_count, promoted_check_uri, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT(pattern_id) DO UPDATE SET
           tool_or_command = excluded.tool_or_command,
           code_anchor = excluded.code_anchor,
           root_cause_summary = excluded.root_cause_summary,
           failing_receipt_uri = excluded.failing_receipt_uri,
           repair_commit_or_blob_uri = excluded.repair_commit_or_blob_uri,
           passing_receipt_uri = excluded.passing_receipt_uri,
           recurrence_count = kb_error_pattern.recurrence_count + 1,
           promoted_check_uri = COALESCE(excluded.promoted_check_uri, kb_error_pattern.promoted_check_uri),
           updated_at = excluded.updated_at
         RETURNING *`,
      )
      .get(
        sig.patternId,
        sig.errorClass,
        failing.command,
        codeAnchor,
        rootCauseSummary,
        failing.receipt_uri,
        repairUri,
        passing.receipt_uri,
        promotedCheckUri,
        updatedAt,
      ) as StoredErrorPatternRow

    if (hasTable(db, "provenance_edge")) {
      const insertEdge = db.query(
        "INSERT OR REPLACE INTO provenance_edge (src_uri, dst_uri, relation, session_id, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      insertEdge.run(passing.receipt_uri, failing.receipt_uri, "repairs", passing.session_id, updatedAt)
      insertEdge.run(passing.receipt_uri, `hm://kb/error-pattern/${sig.patternId}`, "cites_kb", passing.session_id, updatedAt)
    }

    return { created: existingRow === null, row }
  })

  return {
    recorded: true,
    created: persisted.created,
    pattern: mapStoredRow(persisted.row, sig.errorSignatureHash),
  }
}

/** Strictly read-only query for grounded L3 `kb_error_pattern` rows (`{ readonly: true }` safe). */
export function queryRecurringErrorPatterns(
  db: Database | null,
  options?: QueryErrorPatternsOptions,
): readonly KbErrorPatternRecord[] {
  if (!db || !hasTable(db, "kb_error_pattern")) return []
  const rawMin = options?.minOccurrences
  const minOccurrences = typeof rawMin === "number" && Number.isFinite(rawMin) ? Math.max(1, Math.floor(rawMin)) : 1
  const rawLimit = options?.limit
  const limit = typeof rawLimit === "number" && Number.isFinite(rawLimit) ? Math.max(1, Math.floor(rawLimit)) : 20
  const rows = db
    .query(
      `SELECT pattern_id, error_class, tool_or_command, code_anchor, root_cause_summary,
              failing_receipt_uri, repair_commit_or_blob_uri, passing_receipt_uri,
              recurrence_count, promoted_check_uri, updated_at
       FROM kb_error_pattern
       WHERE recurrence_count >= ?
       ORDER BY recurrence_count DESC, updated_at DESC, pattern_id ASC`,
    )
    .all(minOccurrences) as StoredErrorPatternRow[]

  const codeFilter = options?.codeAnchor?.trim() ? normalizeRepoPath(options.codeAnchor).toLowerCase() : null
  const classFilter = options?.errorClass?.trim().toLowerCase() ?? null
  const queryFilter = options?.query?.trim().toLowerCase() ?? null

  const filtered = rows.filter((row) => {
    if (codeFilter && !row.code_anchor.toLowerCase().includes(codeFilter)) return false
    if (classFilter && row.error_class.toLowerCase() !== classFilter) return false
    if (queryFilter) {
      const haystack = `${row.error_class} ${row.code_anchor} ${row.tool_or_command} ${row.root_cause_summary}`.toLowerCase()
      if (!haystack.includes(queryFilter)) return false
    }
    return true
  })

  return filtered.slice(0, limit).map((row) => mapStoredRow(row))
}
