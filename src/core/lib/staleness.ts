import { normalizeRepoPath } from "./errors.ts"
import type { StalenessVerdict } from "./types.ts"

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

function normalizeUniquePaths(paths: readonly string[] | undefined): string[] {
  if (!paths || paths.length === 0) return []
  const seen = new Set<string>()
  for (const raw of paths) {
    const norm = normalizeRepoPath(raw)
    if (norm) seen.add(norm)
  }
  return [...seen].sort()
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
