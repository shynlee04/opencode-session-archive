import { normalizeRepoPath } from "./errors.ts"
import type { VerificationReceiptRecord } from "./types.ts"

export const MAX_LEARNED_PATTERN_FILES = 15
export const MAX_LEARNED_PATTERN_LOC = 400

export interface NormalizedErrorSignature {
  readonly errorClass: string
  readonly normalizedSignature: string
  readonly errorSignatureHash: string
  readonly symptomSummary: string
}

export type LearnedPatternRefusalReason =
  | "missing_error_symptom"
  | "missing_repair_diff"
  | "diff_exceeds_file_limit"
  | "diff_exceeds_loc_limit"
  | "mismatched_project"
  | "mismatched_branch_or_work_unit"
  | "mismatched_command"
  | "failing_receipt_did_not_fail"
  | "passing_receipt_did_not_pass"
  | "inverted_receipt_order"
  | "missing_tree_digest"
  | "unchanged_tree_digest"

export interface ValidateLearnedPatternChainInput {
  readonly failingReceipt: VerificationReceiptRecord
  readonly passingReceipt: VerificationReceiptRecord
  readonly rawErrorOutput: string
  readonly changedFiles: readonly string[]
  readonly changedLoc?: number
  readonly repairDiffSummary: string
  readonly failingBranch?: string | null
  readonly passingBranch?: string | null
}

export type LearnedPatternChainValidationResult =
  | {
      readonly valid: true
      readonly signature: NormalizedErrorSignature
      readonly changedFiles: readonly string[]
      readonly changedLoc: number
      readonly repairDiffSummary: string
    }
  | {
      readonly valid: false
      readonly reason: LearnedPatternRefusalReason
      readonly detail: string
    }

const ANSI_ESCAPE_RE = /\u001B\[[0-9;?]*[ -/]*[@-~]/g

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

function pureSha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input)
  const bitLen = bytes.length * 8
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64
  const padded = new Uint8Array(paddedLen)
  padded.set(bytes)
  padded[bytes.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false)
  view.setUint32(paddedLen - 4, bitLen >>> 0, false)

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ])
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
    let [a, b, c, d, e, f, g, hh] = h
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e!, 6) ^ rotr(e!, 11) ^ rotr(e!, 25)
      const ch = (e! & f!) ^ (~e! & g!)
      const temp1 = (hh! + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0
      const S0 = rotr(a!, 2) ^ rotr(a!, 13) ^ rotr(a!, 22)
      const maj = (a! & b!) ^ (a! & c!) ^ (b! & c!)
      const temp2 = (S0 + maj) >>> 0
      hh = g
      g = f
      f = e
      e = (d! + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }
    h[0] = (h[0]! + a!) >>> 0
    h[1] = (h[1]! + b!) >>> 0
    h[2] = (h[2]! + c!) >>> 0
    h[3] = (h[3]! + d!) >>> 0
    h[4] = (h[4]! + e!) >>> 0
    h[5] = (h[5]! + f!) >>> 0
    h[6] = (h[6]! + g!) >>> 0
    h[7] = (h[7]! + hh!) >>> 0
  }

  return Array.from(h, (word) => word.toString(16).padStart(8, "0")).join("")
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
  return (
    cleanLines.find((line) => /(?:Error|Exception|TS\d{4,5}|SQLITE_|FAIL|Assertion|Expected)/i.test(line)) ??
    cleanLines[0] ??
    ""
  )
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

export function normalizeErrorSignature(rawOutput: string): NormalizedErrorSignature {
  const primaryLine = extractPrimaryErrorLine(rawOutput)
  const stripped = stripVolatileTokens(primaryLine || rawOutput)
  const errorClass = detectErrorClass(primaryLine || rawOutput)
  const normalizedSignature = stripped.toLowerCase().slice(0, 240)
  const errorSignatureHash = pureSha256Hex(`${errorClass}\0${normalizedSignature}`)
  const symptomSummary = compactSummary(primaryLine || stripped || errorClass)
  return {
    errorClass,
    normalizedSignature,
    errorSignatureHash,
    symptomSummary,
  }
}

export function validateLearnedPatternChain(
  input: ValidateLearnedPatternChainInput,
): LearnedPatternChainValidationResult {
  const rawError = input.rawErrorOutput.trim()
  if (!rawError) {
    return {
      valid: false,
      reason: "missing_error_symptom",
      detail: "Cannot synthesize LearnedPattern without failure output.",
    }
  }

  const changedFiles = [...new Set(input.changedFiles.map((f) => normalizeRepoPath(f)).filter(Boolean))].sort()
  const repairDiffSummary = compactSummary(input.repairDiffSummary, 160)
  if (changedFiles.length === 0 || !repairDiffSummary) {
    return {
      valid: false,
      reason: "missing_repair_diff",
      detail: "Cannot synthesize LearnedPattern without non-empty changedFiles and repairDiffSummary.",
    }
  }

  if (changedFiles.length > MAX_LEARNED_PATTERN_FILES) {
    return {
      valid: false,
      reason: "diff_exceeds_file_limit",
      detail: `Repair diff touches ${changedFiles.length} files (max ${MAX_LEARNED_PATTERN_FILES}).`,
    }
  }

  const changedLoc =
    typeof input.changedLoc === "number" && Number.isFinite(input.changedLoc)
      ? Math.max(0, Math.trunc(input.changedLoc))
      : 0
  if (changedLoc > MAX_LEARNED_PATTERN_LOC) {
    return {
      valid: false,
      reason: "diff_exceeds_loc_limit",
      detail: `Repair diff modifies ${changedLoc} LOC (max ${MAX_LEARNED_PATTERN_LOC}).`,
    }
  }

  const { failingReceipt: failing, passingReceipt: passing } = input

  if (failing.project_id !== passing.project_id) {
    return {
      valid: false,
      reason: "mismatched_project",
      detail: "Failing and passing receipts belong to different projects.",
    }
  }

  const bothHaveWu = failing.work_unit_id !== null && passing.work_unit_id !== null
  if (bothHaveWu && failing.work_unit_id !== passing.work_unit_id) {
    return {
      valid: false,
      reason: "mismatched_branch_or_work_unit",
      detail: "Failing and passing receipts belong to different WorkUnits.",
    }
  }

  const bothHaveWs =
    typeof failing.workstream_id === "string" &&
    failing.workstream_id.length > 0 &&
    typeof passing.workstream_id === "string" &&
    passing.workstream_id.length > 0
  if (bothHaveWs && failing.workstream_id !== passing.workstream_id) {
    return {
      valid: false,
      reason: "mismatched_branch_or_work_unit",
      detail: "Failing and passing receipts belong to different Workstreams.",
    }
  }

  if (
    input.failingBranch &&
    input.passingBranch &&
    input.failingBranch.trim() !== input.passingBranch.trim()
  ) {
    return {
      valid: false,
      reason: "mismatched_branch_or_work_unit",
      detail: "Failing and passing receipts ran on different branches.",
    }
  }

  if (failing.command.trim() !== passing.command.trim()) {
    return {
      valid: false,
      reason: "mismatched_command",
      detail: "Failing and passing receipts executed different commands.",
    }
  }

  const failingIsFailure = failing.exit_code !== 0 || failing.outcome === "fail"
  if (!failingIsFailure) {
    return {
      valid: false,
      reason: "failing_receipt_did_not_fail",
      detail: `Receipt ${failing.receipt_id} did not fail.`,
    }
  }

  if (passing.exit_code !== 0 || passing.outcome !== "pass") {
    return {
      valid: false,
      reason: "passing_receipt_did_not_pass",
      detail: `Receipt ${passing.receipt_id} did not pass.`,
    }
  }

  const failingCompletedAt = failing.completed_at ?? failing.executed_at
  const passingCompletedAt = passing.completed_at ?? passing.executed_at
  if (passing.receipt_id === failing.receipt_id || passingCompletedAt <= failingCompletedAt) {
    return {
      valid: false,
      reason: "inverted_receipt_order",
      detail: "Passing receipt must execute strictly after failing receipt.",
    }
  }

  if (!failing.dirty_tree_digest.trim() || !passing.dirty_tree_digest.trim()) {
    return {
      valid: false,
      reason: "missing_tree_digest",
      detail: "Both receipts must record a non-empty dirty_tree_digest.",
    }
  }

  if (failing.dirty_tree_digest === passing.dirty_tree_digest) {
    return {
      valid: false,
      reason: "unchanged_tree_digest",
      detail: "Tree digest did not change between failing and passing receipts.",
    }
  }

  return {
    valid: true,
    signature: normalizeErrorSignature(rawError),
    changedFiles,
    changedLoc,
    repairDiffSummary,
  }
}
