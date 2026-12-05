import type { ReceiptBadgeStatus, StalenessVerdict, VerificationReceiptRecord } from "./types.ts"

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
  [/(?<![A-Za-z0-9])interface\s+(?=[A-Za-z_{])/g, "type "],
]

export function fitLine(text: string, width: number): string {
  if (width <= 0) return ""
  if (text.length <= width) return text
  if (width === 1) return text.slice(0, 1)
  return `${text.slice(0, width - 1)}…`
}

export function padRight(text: string, width: number): string {
  const fitted = fitLine(text, width)
  return fitted.length < width ? fitted + " ".repeat(width - fitted.length) : fitted
}

function stripStackFrames(text: string): string {
  return text
    .replace(/\r?\n\s*at\s+[^\r\n]+/g, " ")
    .replace(/\bat\s+[^\s(]+\s+\([^)]*\)?/g, "")
    .replace(/\bat\s+[^\s]+:\d+:\d+\b/g, "")
}

export function sanitizeHumanText(raw: string | null | undefined, fallback = ""): string {
  if (!raw) return fallback
  let cleaned = stripStackFrames(raw)
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim()
  if (!cleaned) return fallback
  for (const [pattern, replacement] of SANITIZE_PATTERNS) {
    cleaned = cleaned.replace(pattern, replacement)
  }
  cleaned = cleaned.replace(/\s{2,}/g, " ").trim()
  return cleaned || fallback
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
  statusOrReceipt: ReceiptBadgeStatus | Pick<VerificationReceiptRecord, "exit_code" | "outcome" | "is_stale" | "git_head_sha"> | null,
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
  if (
    statusOrReceipt.is_stale !== 0 ||
    statusOrReceipt.exit_code !== 0 ||
    statusOrReceipt.outcome !== "pass"
  ) {
    return "Outdated"
  }
  const sha = statusOrReceipt.git_head_sha.trim()
  return sha ? `Verified @ ${sha.slice(0, 7)}` : "Verified @ HEAD"
}

export function formatFreshnessPillHuman(verdict: StalenessVerdict): string {
  switch (verdict) {
    case "VALID":
      return "Up to date"
    case "BEHIND_CLEAN":
      return "Behind (clean)"
    case "PARTIAL_DRIFT":
      return "Drifted"
    case "SUPERSEDED":
      return "Superseded"
  }
}
