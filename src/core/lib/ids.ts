import { ValidationError } from "./errors.ts"
import type { LearnedPatternCategory } from "./types.ts"

export const CANONICAL_ID_PREFIXES = [
  "prj_",
  "wu_",
  "run_",
  "ep_",
  "rcpt_",
  "pat_",
  "dec_",
  "retro_",
] as const

export const INTERNAL_KEY_PREFIXES = ["wt_", "cb_", "mod_", "doc_"] as const

export const E4_ID_PREFIXES = ["art_", "ws_", "loop_", "turn_", "td_", "ho_", "tag_", "chunk_"] as const

const LEARNED_PATTERN_CATEGORIES: ReadonlySet<string> = new Set<LearnedPatternCategory>([
  "pitfall",
  "build",
  "test",
  "contract",
  "tool_quirk",
])

const CANONICAL_ID_PATTERN =
  /^(?:prj_[a-z0-9-]+_[0-9a-f]{8}|wu_[a-z0-9-]+_[0-9a-f]{8}|run_[a-z0-9-]+_[0-9a-f]{12}|ep_[0-9a-f]{8}_[0-9]{3,}|rcpt_[0-9a-f]{12}|pat_(?:pitfall|build|test|contract|tool_quirk)_[0-9a-f]{10}|dec_[0-9a-f]{12}|retro_[0-9a-f]{12})$/

const INTERNAL_KEY_PATTERN = /^(?:wt|cb|mod|doc)_[0-9a-f]{12}$/

const E4_ID_PATTERN =
  /^(?:ws_[a-z0-9-]+_[0-9a-f]{8}|(?:art|loop|turn|td|ho|tag|chunk|edge)_[0-9a-f]{12})$/

function slugifySegment(raw: string, fieldName: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "")
  if (!cleaned) {
    throw new ValidationError(`${fieldName} must contain at least one alphanumeric character`, fieldName)
  }
  return cleaned
}

function extractHexPrefix(rawHex: string, length: number, fieldName: string): string {
  const normalized = rawHex.trim().toLowerCase()
  if (normalized.length < length || !/^[0-9a-f]+$/.test(normalized)) {
    throw new ValidationError(
      `${fieldName} must be a lowercase/uppercase hex string of at least ${length} chars`,
      fieldName,
    )
  }
  return normalized.slice(0, length)
}

function extractRunHash8(runOrHash: string): string {
  const trimmed = runOrHash.trim().toLowerCase()
  const runMatch = /^run_[a-z0-9-]+_([0-9a-f]{8,})$/.exec(trimmed)
  if (runMatch) {
    return runMatch[1]!.slice(0, 8)
  }
  return extractHexPrefix(trimmed, 8, "run8")
}

export function mintProjectId(canonicalRootHash8: string, slug: string): string {
  const sha8 = extractHexPrefix(canonicalRootHash8, 8, "canonicalRootHash8")
  const cleanSlug = slugifySegment(slug, "slug")
  return `prj_${cleanSlug}_${sha8}`
}

export function mintWorkUnitId(slug: string, hash8: string): string {
  const cleanSlug = slugifySegment(slug, "slug")
  const sha8 = extractHexPrefix(hash8, 8, "hash8")
  return `wu_${cleanSlug}_${sha8}`
}

export function mintRunId(harness: string, hash12: string): string {
  const cleanHarness = slugifySegment(harness, "harness")
  const sha12 = extractHexPrefix(hash12, 12, "hash12")
  return `run_${cleanHarness}_${sha12}`
}

export function mintEpochId(run8: string, seq3: number | string): string {
  const cleanRun8 = extractRunHash8(run8)
  let seqNum: number
  if (typeof seq3 === "number") {
    if (!Number.isFinite(seq3) || seq3 < 0 || !Number.isInteger(seq3)) {
      throw new ValidationError(`seq3 must be a non-negative integer (received ${String(seq3)})`, "seq3")
    }
    seqNum = seq3
  } else {
    const trimmed = seq3.trim()
    if (!/^\d+$/.test(trimmed)) {
      throw new ValidationError(`seq3 must be a non-negative integer string (received "${seq3}")`, "seq3")
    }
    seqNum = Number.parseInt(trimmed, 10)
  }
  const paddedSeq = String(seqNum).padStart(3, "0")
  return `ep_${cleanRun8}_${paddedSeq}`
}

export function mintReceiptId(hash12: string): string {
  return `rcpt_${extractHexPrefix(hash12, 12, "hash12")}`
}

export function mintPatternId(category: LearnedPatternCategory, hash10: string): string {
  if (!LEARNED_PATTERN_CATEGORIES.has(category)) {
    throw new ValidationError(`Invalid learned pattern category: ${String(category)}`, "category")
  }
  return `pat_${category}_${extractHexPrefix(hash10, 10, "hash10")}`
}

export function mintDecisionId(hash12: string): string {
  return `dec_${extractHexPrefix(hash12, 12, "hash12")}`
}

export function mintRetroId(hash12: string): string {
  return `retro_${extractHexPrefix(hash12, 12, "hash12")}`
}

export function mintWorktreeId(hash12: string): string {
  return `wt_${extractHexPrefix(hash12, 12, "hash12")}`
}

export function mintCommitBatchId(hash12: string): string {
  return `cb_${extractHexPrefix(hash12, 12, "hash12")}`
}

export function mintModuleId(hash12: string): string {
  return `mod_${extractHexPrefix(hash12, 12, "hash12")}`
}

export function mintDocId(hash12: string): string {
  return `doc_${extractHexPrefix(hash12, 12, "hash12")}`
}

export function mintArtifactId(hash12: string): string {
  return `art_${extractHexPrefix(hash12, 12, "hash12")}`
}

export function mintWorkstreamId(slug: string, hash8: string): string {
  const cleanSlug = slugifySegment(slug, "slug")
  const sha8 = extractHexPrefix(hash8, 8, "hash8")
  return `ws_${cleanSlug}_${sha8}`
}

export function mintWorkflowLoopId(hash12: string): string {
  return `loop_${extractHexPrefix(hash12, 12, "hash12")}`
}

export function mintTurnAnchorId(hash12: string): string {
  return `turn_${extractHexPrefix(hash12, 12, "hash12")}`
}

export function mintTaskDispatchId(hash12: string): string {
  return `td_${extractHexPrefix(hash12, 12, "hash12")}`
}

export function mintHandoffBundleId(hash12: string): string {
  return `ho_${extractHexPrefix(hash12, 12, "hash12")}`
}

export function mintClassificationTagId(hash12: string): string {
  return `tag_${extractHexPrefix(hash12, 12, "hash12")}`
}

export function mintMemoryChunkId(hash12: string): string {
  return `chunk_${extractHexPrefix(hash12, 12, "hash12")}`
}

export function mintEcosystemEdgeId(hash12: string): string {
  return `edge_${extractHexPrefix(hash12, 12, "hash12")}`
}

export function isCanonicalId(value: string): boolean {
  return CANONICAL_ID_PATTERN.test(value.trim())
}

export function isE4ProgrammaticId(value: string): boolean {
  return E4_ID_PATTERN.test(value.trim())
}

export function isProgrammaticId(value: string): boolean {
  const trimmed = value.trim()
  return CANONICAL_ID_PATTERN.test(trimmed) || INTERNAL_KEY_PATTERN.test(trimmed) || E4_ID_PATTERN.test(trimmed)
}
