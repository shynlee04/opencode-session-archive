import type {
  ConflictVerdict,
  MultiFactorStalenessVerdict,
  ReceiptBadgeStatus,
  ReceiptFreshness,
  ReceiptHealthOutcome,
  ReceiptHealthStatus,
  StalenessVerdict,
  VerificationReceiptRecord,
  VerificationScope,
} from "./types.ts"

const SANITIZE_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/hm:\/\/verification-receipt\/ses_[A-Za-z0-9_-]*\/([A-Za-z0-9_-]+)/g, "receipt $1"],
  [/\s*\((?<![A-Za-z0-9])ses_[A-Za-z0-9_-]*\)/g, ""],
  [/(?<![A-Za-z0-9])ses_[A-Za-z0-9_-]*/g, "active session"],
  [/(?<![A-Za-z0-9])(?:pagerank|mudball)(?![A-Za-z0-9])/gi, "coordination"],
  [/\[?\s*(?<![A-Za-z0-9])god[\s_]+(?:file|symbol)s?(?![A-Za-z0-9])\s*\]?/gi, "large module"],
  [/(?<![A-Za-z0-9])hidden[\s_]+coupling(?![A-Za-z0-9])/gi, "linked file"],
  [/(?<![A-Za-z0-9])ast[\s_]+est(?:imate|\.)?(?![A-Za-z0-9])/gi, "summary"],
  [/(?<![A-Z])(?:VERIFIED_)?FRESH(?![A-Z])/g, "verified"],
  [/(?<![A-Z])(?:VERIFIED_)?SLICE(?![A-Z])/g, "partial"],
  [/(?<![A-Z])(?:VERIFIED_)?STALE(?![A-Z])/g, "outdated"],
]

export type HumanStatusTone = "ok" | "warn" | "error" | "neutral"

function applySanitizePatterns(text: string): string {
  let cleaned = text
  for (const [pattern, replacement] of SANITIZE_PATTERNS) {
    cleaned = cleaned.replace(pattern, replacement)
  }
  return cleaned
}

const STACK_FRAME_LOC_HINT = "(?::\\d+|\\/|\\\\|<anonymous>|native|node:|file:\\/\\/)"
const STACK_FRAME_INLINE_RE = new RegExp(
  `\\bat\\s+(?:(?:async|new)\\s+)?[^\\s(]+\\s+\\([^)\\r\\n]*${STACK_FRAME_LOC_HINT}[^)\\r\\n]*\\)`,
  "g",
)
const STACK_FRAME_LINE_RE = new RegExp(
  `^\\s*at\\s+(?:(?:async|new)\\s+)?[^\\s(]+\\s+\\([^)\\r\\n]*${STACK_FRAME_LOC_HINT}[^)\\r\\n]*\\)\\s*$`,
)
const STACK_FRAME_BARE_INLINE_RE = /\bat\s+[^\s]+:\d+:\d+\b/g
const STACK_FRAME_BARE_LINE_RE = /^\s*at\s+[^\s]+:\d+:\d+\s*$/

function stripStackFrames(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => !STACK_FRAME_LINE_RE.test(line) && !STACK_FRAME_BARE_LINE_RE.test(line))
    .join(" ")
    .replace(STACK_FRAME_INLINE_RE, "")
    .replace(STACK_FRAME_BARE_INLINE_RE, "")
}

export function sanitizeHumanText(raw: string | null | undefined, fallback = ""): string {
  if (!raw) return fallback
  let cleaned = stripStackFrames(raw)
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim()
  if (!cleaned) return fallback
  cleaned = applySanitizePatterns(cleaned)
  cleaned = cleaned.replace(/\s{2,}/g, " ").trim()
  return cleaned || fallback
}

export function sanitizeHumanMarkdown(raw: string | null | undefined, fallback = ""): string {
  if (!raw) return fallback
  const lines = raw.replace(/\r\n/g, "\n").split("\n")
  const out: string[] = []
  let inFence = false

  for (const rawLine of lines) {
    const trimmedStart = rawLine.trimStart()
    if (trimmedStart.startsWith("```") || trimmedStart.startsWith("~~~")) {
      inFence = !inFence
      out.push(rawLine.replace(/[ \t]+$/g, ""))
      continue
    }
    if (inFence) {
      out.push(applySanitizePatterns(rawLine).replace(/[ \t]+$/g, ""))
      continue
    }
    if (STACK_FRAME_LINE_RE.test(rawLine) || STACK_FRAME_BARE_LINE_RE.test(rawLine)) {
      continue
    }
    const lineNoInlineFrames = rawLine
      .replace(STACK_FRAME_INLINE_RE, "")
      .replace(STACK_FRAME_BARE_INLINE_RE, "")
    const sanitized = applySanitizePatterns(lineNoInlineFrames).replace(/[ \t]+$/g, "")
    out.push(sanitized)
  }

  const joined = out.join("\n").replace(/\n{3,}/g, "\n\n").trim()
  return joined || fallback
}

export function classifyHumanStatusTone(labelOrVerdict: string | null | undefined): HumanStatusTone {
  const raw = (labelOrVerdict ?? "").trim()
  if (!raw) return "neutral"
  const lower = raw.toLowerCase()
  if (
    lower.includes("precedent invalidated") ||
    lower.includes("precedent_invalidated") ||
    lower.includes("conflict:") ||
    lower.includes("contradicts code") ||
    lower.includes("contradicts_code") ||
    lower.includes("gate_regression") ||
    lower.includes("artifact_code_contradiction") ||
    lower.includes("decision_contradiction") ||
    lower.includes("timed out") ||
    lower.includes("timeout") ||
    lower.includes("cancelled") ||
    lower.includes("canceled") ||
    /\bfail(?:ed|ure)?\b/.test(lower) ||
    /\berror\b/.test(lower)
  ) {
    return "error"
  }
  if (
    lower.includes("drifted") ||
    lower.includes("partial_drift") ||
    lower.includes("behind") ||
    lower.includes("stale") ||
    lower.includes("outdated") ||
    lower.includes("partial pass") ||
    lower.includes("partial_pass") ||
    lower.includes("superseded") ||
    lower.includes("concurrent_writer_overlap") ||
    lower.includes("ambiguous") ||
    lower.includes("waiting_human") ||
    lower.includes("compacting") ||
    lower.includes("changes_requested") ||
    lower.includes("reconnecting") ||
    lower.includes("blocked") ||
    /\bwarn(?:ing)?\b/.test(lower)
  ) {
    return "warn"
  }
  if (
    (lower.includes("up to date") && !lower.includes("not up to date")) ||
    (/\bverified\b/.test(lower) && !/\b(?:un|not\s+)verified\b/.test(lower)) ||
    (/\bgrounded\b/.test(lower) && !/\b(?:un|not\s+)grounded\b/.test(lower)) ||
    lower === "valid" ||
    lower === "pass" ||
    lower === "passed" ||
    lower === "ok" ||
    lower === "running" ||
    lower === "completed" ||
    lower === "idle"
  ) {
    return "ok"
  }
  return "neutral"
}

export function sanitizeActionCopy(raw: string | null | undefined, fallback = ""): string {
  if (!raw) return fallback
  const stripped = stripStackFrames(raw)
    .replace(/(?:^|\s)[A-Za-z0-9_./-]+\(\d+,\d+\):\s*/g, " ")
    .replace(/\berror\s+TS\d{3,5}:\s*/gi, "")
    .replace(/:\d+:\d+\b/g, "")
  return sanitizeHumanText(stripped, fallback)
}

export function formatReceiptBadgeHuman(
  statusOrReceipt:
    | ReceiptBadgeStatus
    | (Pick<VerificationReceiptRecord, "exit_code" | "outcome" | "is_stale" | "git_head_sha"> & {
        readonly receipt_scope?: VerificationScope
      })
    | null,
  gitHeadSha?: string | null,
): string {
  if (statusOrReceipt === null || statusOrReceipt === "NO_RECEIPT") {
    return "No receipt"
  }
  if (statusOrReceipt === "STALE") {
    return "Outdated"
  }
  if (statusOrReceipt === "PASS") {
    const cleanSha = (gitHeadSha ?? "").trim()
    return cleanSha ? `Verified @ ${cleanSha.slice(0, 7)}` : "Verified @ HEAD"
  }
  if (statusOrReceipt.outcome === "timeout") {
    return "Timed out"
  }
  if (statusOrReceipt.outcome === "cancelled") {
    return "Cancelled"
  }
  if (statusOrReceipt.outcome === "fail" || (statusOrReceipt.outcome !== "pass" && statusOrReceipt.exit_code !== 0)) {
    const scope = statusOrReceipt.receipt_scope?.trim()
    return scope ? `Failed (${scope})` : "Failed"
  }
  if (statusOrReceipt.is_stale !== 0 || statusOrReceipt.exit_code !== 0) {
    return statusOrReceipt.exit_code !== 0 ? "Failed" : "Outdated"
  }
  const sha = statusOrReceipt.git_head_sha.trim()
  return sha ? `Verified @ ${sha.slice(0, 7)}` : "Verified @ HEAD"
}

export type ReceiptHealthBadgeStatusInput =
  | ReceiptBadgeStatus
  | ReceiptHealthStatus
  | "FAIL"
  | "TIMEOUT"
  | "CANCELLED"
  | "PARTIAL_TARGETED"
  | "MISSING"

export interface ReceiptHealthBadgeInput {
  readonly status?: ReceiptHealthBadgeStatusInput | string | null
  readonly outcome?: ReceiptHealthOutcome | "FAIL" | "TIMEOUT" | "CANCELLED" | "PASS" | "MISSING" | string | null
  readonly freshness?: ReceiptFreshness | string | null
  readonly dominantScope?: VerificationScope | string | null
  readonly scope?: VerificationScope | string | null
  readonly receipt_scope?: VerificationScope | string | null
  readonly gitHeadSha?: string | null
  readonly git_head_sha?: string | null
  readonly exit_code?: number
  readonly is_stale?: 0 | 1 | number
}

function formatVerifiedAtSha(shaRaw: string | null | undefined): string {
  const cleanSha = (shaRaw ?? "").trim()
  return cleanSha ? `Verified @ ${cleanSha.slice(0, 7)}` : "Verified @ HEAD"
}

export function formatReceiptHealthBadgeHuman(
  input: ReceiptHealthBadgeInput | ReceiptHealthBadgeStatusInput | null | undefined,
  gitHeadSha?: string | null,
  scopeHint?: string | null,
): string {
  if (input === null || input === undefined) {
    return "No receipt"
  }
  if (typeof input === "string") {
    const norm = input.trim().toUpperCase()
    if (!norm || norm === "NO_RECEIPT" || norm === "MISSING") return "No receipt"
    if (norm === "TIMEOUT") return "Timed out"
    if (norm === "CANCELLED") return "Cancelled"
    if (norm === "FAIL") {
      const cleanScope = scopeHint?.trim()
      return cleanScope ? `Failed (${cleanScope})` : "Failed"
    }
    if (norm === "PARTIAL_TARGETED" || norm === "PARTIAL_PASS") return "Partial pass (targeted)"
    if (norm === "STALE") return "Stale (new edits/commits)"
    if (norm === "PASS") return formatVerifiedAtSha(gitHeadSha)
    return sanitizeHumanText(input, "No receipt")
  }

  const rawStatus = (input.status ?? "").toString().trim().toUpperCase()
  const rawOutcome = (input.outcome ?? "").toString().trim().toLowerCase()
  const rawFreshness = (input.freshness ?? "").toString().trim().toLowerCase()
  const scope = (input.dominantScope ?? input.scope ?? input.receipt_scope ?? scopeHint ?? "").toString().trim()
  const sha = input.gitHeadSha ?? input.git_head_sha ?? gitHeadSha

  if (rawStatus === "FAIL" || rawOutcome === "fail") {
    return scope ? `Failed (${scope})` : "Failed"
  }
  if (rawStatus === "TIMEOUT" || rawOutcome === "timeout") {
    return "Timed out"
  }
  if (rawStatus === "CANCELLED" || rawOutcome === "cancelled") {
    return "Cancelled"
  }
  if (rawStatus === "PARTIAL_TARGETED" || rawStatus === "PARTIAL_PASS") {
    return "Partial pass (targeted)"
  }
  if (rawStatus === "NO_RECEIPT" || rawStatus === "MISSING" || rawOutcome === "missing") {
    return "No receipt"
  }
  if (
    rawStatus === "STALE" ||
    rawFreshness === "stale_by_edit" ||
    rawFreshness === "stale_by_commit" ||
    input.is_stale === 1
  ) {
    return "Stale (new edits/commits)"
  }
  if (typeof input.exit_code === "number" && input.exit_code !== 0) {
    return scope ? `Failed (${scope})` : "Failed"
  }
  if (scope === "targeted_test" && (rawStatus === "PASS" || rawOutcome === "pass")) {
    return "Partial pass (targeted)"
  }
  if (rawStatus === "PASS" || rawOutcome === "pass") {
    return formatVerifiedAtSha(sha)
  }
  return "No receipt"
}

export function formatFreshnessPillHuman(verdict: StalenessVerdict | MultiFactorStalenessVerdict): string {
  switch (verdict) {
    case "VALID":
      return "Up to date"
    case "BEHIND_CLEAN":
      return "Behind (clean)"
    case "PARTIAL_DRIFT":
      return "Drifted"
    case "PRECEDENT_INVALIDATED":
      return "Precedent invalidated"
    case "SUPERSEDED":
      return "Superseded"
  }
}

export function formatConflictVerdictHuman(conflict: ConflictVerdict, detail?: string | null): string {
  const custom = detail ? sanitizeHumanText(detail) : ""
  switch (conflict) {
    case "NONE":
      return custom || "No conflicts"
    case "CONCURRENT_WRITER_OVERLAP":
      return `Conflict: ${custom || "concurrent edits in overlapping files"}`
    case "ARTIFACT_CODE_CONTRADICTION":
      return `Conflict: ${custom || "specification contradicts code"}`
    case "DECISION_CONTRADICTION":
      return `Conflict: ${custom || "decision contradiction"}`
    case "GATE_REGRESSION":
      return `Conflict: ${custom || "verification gate regression"}`
  }
}

export function formatActiveProjectStalenessHuman(input: {
  readonly verdict: MultiFactorStalenessVerdict
  readonly conflict?: ConflictVerdict | null
  readonly activeEntityCount?: number
}): string {
  if (input.conflict && input.conflict !== "NONE") {
    const conflictText = formatConflictVerdictHuman(input.conflict)
    if (input.verdict === "VALID") return conflictText
    return `${formatFreshnessPillHuman(input.verdict)} · ${conflictText}`
  }
  if (input.activeEntityCount === 0) {
    return "Up to date"
  }
  return formatFreshnessPillHuman(input.verdict)
}
