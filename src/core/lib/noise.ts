import { normalizeRepoPath } from "./errors.ts"

export const EXCLUDED_NOISE_DIRS = [
  ".git/",
  "node_modules/",
  ".hivemind/",
  ".audit/",
  ".planning/archive/",
  ".planning/screenshots/",
  ".planning/human-used-prompting/",
  ".obsidian/",
  "dist/",
  "build/",
  ".next/",
  "target/",
  "vendor/",
  ".local-builds/",
] as const

export const EXCLUDED_NOISE_FILENAMES = [
  "package-lock.json",
  "bun.lock",
  "pnpm-lock.yaml",
  "yarn.lock",
  ".DS_Store",
] as const

export const COCHANGE_EXCLUDED_FILENAMES = [
  "STATE.md",
  "STRUCTURE.md",
  "UAT.md",
] as const

const BANNED_SINGLE_DIR_SEGMENTS = new Set([
  ".git",
  "node_modules",
  ".hivemind",
  ".audit",
  ".obsidian",
  "dist",
  "build",
  ".next",
  "target",
  "vendor",
  ".local-builds",
])

const BANNED_PLANNING_SUBDIR_RE = /(?:^|\/)\.planning\/(?:archive|screenshots|human-used-prompting)(?:\/|$)/i
const SESSION_EXPORT_BASENAME_RE = /^session-[^/]*\.(?:md|json)$/i
const LOCK_EXT_RE = /\.lock$/i
const BANNED_EXACT_BASENAMES = new Set(EXCLUDED_NOISE_FILENAMES.map((name) => name.toLowerCase()))
const COCHANGE_EXCLUDED_BASENAMES = new Set(COCHANGE_EXCLUDED_FILENAMES.map((name) => name.toLowerCase()))

function cleanNormalizedPath(filePath: string, canonicalRoot?: string): string {
  const norm = normalizeRepoPath(filePath, canonicalRoot).replace(/\/+$/, "")
  return norm === "." ? "" : norm
}

export function isExcludedNoisePath(filePath: string, canonicalRoot?: string): boolean {
  const norm = cleanNormalizedPath(filePath, canonicalRoot)
  if (!norm) return true

  if (BANNED_PLANNING_SUBDIR_RE.test(norm)) {
    return true
  }

  const segments = norm.split("/").filter(Boolean)
  for (const seg of segments) {
    if (BANNED_SINGLE_DIR_SEGMENTS.has(seg)) {
      return true
    }
  }

  const basename = segments[segments.length - 1] ?? ""
  const lowerBase = basename.toLowerCase()
  if (BANNED_EXACT_BASENAMES.has(lowerBase)) return true
  if (LOCK_EXT_RE.test(lowerBase)) return true
  if (SESSION_EXPORT_BASENAME_RE.test(basename)) return true

  return false
}

export function isCochangeExcludedPath(filePath: string, canonicalRoot?: string): boolean {
  if (isExcludedNoisePath(filePath, canonicalRoot)) {
    return true
  }
  const norm = cleanNormalizedPath(filePath, canonicalRoot)
  const segments = norm.split("/").filter(Boolean)
  const basename = (segments[segments.length - 1] ?? "").toLowerCase()
  return COCHANGE_EXCLUDED_BASENAMES.has(basename)
}
