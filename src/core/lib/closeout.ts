import { normalizeRepoPath } from "./errors.ts"
import type { VerificationReceiptRecord } from "./types.ts"

export type CloseoutGateFailureReason =
  | "no_receipt"
  | "stale_receipt"
  | "nonzero_exit"
  | "non_pass_outcome"
  | "stale_head_sha"
  | "stale_dirty_tree_digest"
  | "tampered_test_files"

export interface VerifyCloseoutReceiptsInput {
  readonly receipts: readonly VerificationReceiptRecord[]
  readonly liveHeadSha: string
  readonly liveDirtyDigest: string
  readonly liveCoveredPathsSha256?: Readonly<Record<string, string>>
  readonly requiredTestPaths?: readonly string[]
}

export interface VerifyCloseoutReceiptsResult {
  readonly ok: boolean
  readonly verified: boolean
  readonly reason: "verified" | CloseoutGateFailureReason
  readonly details: string
  readonly receiptId: string | null
  readonly tamperedTestFiles: readonly string[]
  readonly missingTestFiles: readonly string[]
}

const VALID_SHA256_RE = /^[0-9a-f]{64}$/i

function checkCoveredPaths(
  coveredJson: string,
  liveMap: Readonly<Record<string, string>> | undefined,
  requiredPaths: readonly string[] | undefined,
): { readonly ok: boolean; readonly tampered: string[]; readonly missing: string[]; readonly detail?: string } {
  if (typeof coveredJson !== "string" || coveredJson.trim().length === 0) {
    return { ok: false, tampered: ["<empty covered_paths_sha256_json>"], missing: [], detail: "Receipt covered_paths_sha256_json is empty." }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(coveredJson)
  } catch {
    // intentional: malformed JSON in receipt fails closeout loudly as tampered_test_files
    return { ok: false, tampered: ["<malformed covered_paths_sha256_json>"], missing: [], detail: "Receipt covered_paths_sha256_json is malformed." }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, tampered: ["<invalid covered_paths_sha256_json>"], missing: [], detail: "Receipt covered_paths_sha256_json must be a JSON object." }
  }

  const expectedByPath = new Map<string, string>()
  const tampered = new Set<string>()
  const missing = new Set<string>()

  for (const [rawPath, expectedHash] of Object.entries(parsed as Record<string, unknown>)) {
    const rel = normalizeRepoPath(rawPath)
    if (!rel || typeof expectedHash !== "string" || !VALID_SHA256_RE.test(expectedHash.trim())) {
      tampered.add(rel || rawPath)
      continue
    }
    expectedByPath.set(rel, expectedHash.trim().toLowerCase())
  }

  for (const reqRaw of requiredPaths ?? []) {
    const reqPath = normalizeRepoPath(reqRaw)
    if (reqPath && !expectedByPath.has(reqPath)) {
      missing.add(reqPath)
      tampered.add(reqPath)
    }
  }

  if (liveMap !== undefined) {
    const normalizedLive = new Map<string, string>()
    for (const [rawPath, hash] of Object.entries(liveMap)) {
      const rel = normalizeRepoPath(rawPath)
      if (rel) normalizedLive.set(rel, hash.trim().toLowerCase())
    }
    for (const [relPath, expectedHash] of expectedByPath) {
      const liveHash = normalizedLive.get(relPath)
      if (!liveHash) {
        missing.add(relPath)
        tampered.add(relPath)
      } else if (liveHash !== expectedHash) {
        tampered.add(relPath)
      }
    }
  }

  const sortedTampered = [...tampered].sort()
  const sortedMissing = [...missing].sort()
  if (sortedTampered.length > 0) {
    return {
      ok: false,
      tampered: sortedTampered,
      missing: sortedMissing,
      detail: `Covered test file(s) missing or modified since receipt: ${sortedTampered.join(", ")}`,
    }
  }
  return { ok: true, tampered: [], missing: [] }
}

function evaluateSingleReceipt(
  receipt: VerificationReceiptRecord,
  input: VerifyCloseoutReceiptsInput,
): VerifyCloseoutReceiptsResult {
  if (receipt.is_stale !== 0) {
    return {
      ok: false,
      verified: false,
      reason: "stale_receipt",
      details: `Receipt ${receipt.receipt_id} is marked stale (is_stale=${receipt.is_stale}).`,
      receiptId: receipt.receipt_id,
      tamperedTestFiles: [],
      missingTestFiles: [],
    }
  }
  if (receipt.exit_code !== 0) {
    return {
      ok: false,
      verified: false,
      reason: "nonzero_exit",
      details: `Receipt ${receipt.receipt_id} exited with code ${receipt.exit_code}.`,
      receiptId: receipt.receipt_id,
      tamperedTestFiles: [],
      missingTestFiles: [],
    }
  }
  if (receipt.outcome !== "pass") {
    return {
      ok: false,
      verified: false,
      reason: "non_pass_outcome",
      details: `Receipt ${receipt.receipt_id} outcome is "${receipt.outcome}" (expected "pass").`,
      receiptId: receipt.receipt_id,
      tamperedTestFiles: [],
      missingTestFiles: [],
    }
  }

  const coveredCheck = checkCoveredPaths(
    receipt.covered_paths_sha256_json,
    input.liveCoveredPathsSha256,
    input.requiredTestPaths,
  )
  if (!coveredCheck.ok) {
    return {
      ok: false,
      verified: false,
      reason: "tampered_test_files",
      details: coveredCheck.detail ?? "Covered test files changed or missing.",
      receiptId: receipt.receipt_id,
      tamperedTestFiles: coveredCheck.tampered,
      missingTestFiles: coveredCheck.missing,
    }
  }

  if (receipt.git_head_sha !== input.liveHeadSha) {
    return {
      ok: false,
      verified: false,
      reason: "stale_head_sha",
      details: `Receipt ${receipt.receipt_id} anchored at ${receipt.git_head_sha.slice(0, 12)} != live HEAD ${input.liveHeadSha.slice(0, 12)}.`,
      receiptId: receipt.receipt_id,
      tamperedTestFiles: [],
      missingTestFiles: [],
    }
  }

  if (receipt.dirty_tree_digest !== input.liveDirtyDigest) {
    return {
      ok: false,
      verified: false,
      reason: "stale_dirty_tree_digest",
      details: `Receipt ${receipt.receipt_id} dirty tree digest changed since execution.`,
      receiptId: receipt.receipt_id,
      tamperedTestFiles: [],
      missingTestFiles: [],
    }
  }

  return {
    ok: true,
    verified: true,
    reason: "verified",
    details: `Verified closeout receipt ${receipt.receipt_id} at ${input.liveHeadSha.slice(0, 12)}.`,
    receiptId: receipt.receipt_id,
    tamperedTestFiles: [],
    missingTestFiles: [],
  }
}

export function verifyCloseoutReceipts(
  input: VerifyCloseoutReceiptsInput,
): VerifyCloseoutReceiptsResult {
  if (input.receipts.length === 0) {
    return {
      ok: false,
      verified: false,
      reason: "no_receipt",
      details: "No verification receipt found for closeout.",
      receiptId: null,
      tamperedTestFiles: [],
      missingTestFiles: [],
    }
  }

  const ordered = [...input.receipts].sort((a, b) => b.executed_at - a.executed_at)
  let latestFailure: VerifyCloseoutReceiptsResult | null = null
  for (const receipt of ordered) {
    const res = evaluateSingleReceipt(receipt, input)
    if (res.ok) return res
    if (latestFailure === null) latestFailure = res
  }

  return latestFailure!
}
