import { closeSync, existsSync, openSync, readdirSync, readSync, statSync, type Stats } from "node:fs"
import path from "node:path"
import type { ExecutionRunMode } from "../../core/index.ts"
import {
  assertExternalPathAllowed,
  asNonEmptyString,
  excerptText,
  isPlainRecord,
  parseTimestampMs,
  type FileStatStamp,
} from "./adapter-shared.ts"

export interface AntigravityCachedEntry {
  readonly mtimeMs: number
  readonly size: number
  readonly walMtimeMs?: number | null
  readonly walSize?: number | null
  readonly parsed: unknown
}

export interface ParsedTranscriptEntry {
  readonly conversationId: string
  readonly title: string | null
  readonly workspacePath: string | null
  readonly updatedAt: number | null
  readonly mode: ExecutionRunMode | null
}

const FILE_CACHE_MAX_ENTRIES = 8_192
const TRANSCRIPT_TAIL_MAX_BYTES = 262_144
const TEAMWORK_DOC_HEAD_BYTES = 2_048

export function cacheMatchesFile(
  entry: AntigravityCachedEntry | undefined,
  st: { readonly mtimeMs: number; readonly size: number },
): boolean {
  return Boolean(entry && entry.mtimeMs === st.mtimeMs && entry.size === st.size)
}

export function cacheMatchesSqlite(entry: AntigravityCachedEntry | undefined, stamp: FileStatStamp): boolean {
  return Boolean(
    entry &&
      entry.mtimeMs === stamp.mtimeMs &&
      entry.size === stamp.size &&
      (entry.walMtimeMs ?? null) === stamp.walMtimeMs &&
      (entry.walSize ?? null) === stamp.walSize,
  )
}

export function putFileCache(
  fileCache: Map<string, AntigravityCachedEntry> | undefined,
  key: string,
  entry: AntigravityCachedEntry,
): void {
  if (!fileCache) return
  if (fileCache.size >= FILE_CACHE_MAX_ENTRIES && !fileCache.has(key)) {
    const oldest = fileCache.keys().next().value
    if (oldest !== undefined) fileCache.delete(oldest)
  }
  fileCache.set(key, entry)
}

export function statSafe(targetPath: string): Stats | null {
  try {
    return statSync(targetPath)
  } catch {
    // intentional: missing or transient file returns null stat
    return null
  }
}

export function parseWorkspaceUri(rawUriOrJson: string | null | undefined): string | null {
  if (!rawUriOrJson) return null
  const trimmed = rawUriOrJson.trim()
  if (!trimmed) return null
  let firstUri = trimmed
  if (trimmed.startsWith("[")) {
    try {
      const arr = JSON.parse(trimmed)
      if (Array.isArray(arr) && typeof arr[0] === "string") {
        firstUri = arr[0]
      }
    } catch {
      // intentional: malformed workspace_uris JSON falls back to raw string
    }
  }
  if (firstUri.startsWith("file://")) {
    try {
      return decodeURIComponent(new URL(firstUri).pathname)
    } catch {
      // intentional: malformed file:// URI falls back to slice
      return firstUri.slice("file://".length)
    }
  }
  return firstUri
}

function readBoundedSlice(filePath: string, offset: number, maxBytes: number): string {
  const fd = openSync(filePath, "r")
  try {
    const buf = Buffer.allocUnsafe(maxBytes)
    const bytesRead = readSync(fd, buf, 0, maxBytes, offset)
    return buf.subarray(0, bytesRead).toString("utf8")
  } finally {
    closeSync(fd)
  }
}

export function readTranscriptJsonl(
  rootDir: string,
  fileCache?: Map<string, AntigravityCachedEntry>,
): { readonly entries: readonly ParsedTranscriptEntry[]; readonly mtimeMs: number } {
  const transcriptPath = path.join(rootDir, "transcript.jsonl")
  const st = statSafe(transcriptPath)
  if (!st || !st.isFile()) return { entries: [], mtimeMs: 0 }
  assertExternalPathAllowed(transcriptPath, "antigravityTranscript")

  const fallbackMtimeMs = Math.floor(st.mtimeMs)
  if (fileCache) {
    const cached = fileCache.get(transcriptPath)
    if (cacheMatchesFile(cached, st)) {
      return { entries: cached!.parsed as readonly ParsedTranscriptEntry[], mtimeMs: fallbackMtimeMs }
    }
  }

  const startOffset = Math.max(0, st.size - TRANSCRIPT_TAIL_MAX_BYTES)
  const readBytes = Math.min(st.size, TRANSCRIPT_TAIL_MAX_BYTES)
  if (readBytes <= 0) return { entries: [], mtimeMs: fallbackMtimeMs }

  const rawText = readBoundedSlice(transcriptPath, startOffset, readBytes)
  const lines = rawText.split(/\r?\n/)
  const startIdx = startOffset > 0 ? 1 : 0
  const byId = new Map<string, ParsedTranscriptEntry>()

  for (let i = startIdx; i < lines.length; i += 1) {
    const line = lines[i]?.trim()
    if (!line || !line.startsWith("{")) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      // intentional: partial or malformed JSONL line degrades cleanly
      continue
    }
    if (!isPlainRecord(parsed)) continue
    const cid =
      asNonEmptyString(parsed.conversation_id) ??
      asNonEmptyString(parsed.conversationId) ??
      asNonEmptyString(parsed.session_id) ??
      asNonEmptyString(parsed.sessionId)
    if (!cid) continue

    const title = asNonEmptyString(parsed.title) ?? asNonEmptyString(parsed.summary)
    const wsRaw =
      asNonEmptyString(parsed.cwd) ??
      asNonEmptyString(parsed.workspace) ??
      asNonEmptyString(parsed.workspace_root) ??
      asNonEmptyString(parsed.workspaceUri)
    const workspacePath = wsRaw ? parseWorkspaceUri(wsRaw) : null
    const rawTs = parsed.updated_at ?? parsed.timestamp ?? parsed.created_at
    const updatedAt = rawTs !== undefined && rawTs !== null ? parseTimestampMs(rawTs, fallbackMtimeMs) : null
    const rawMode = asNonEmptyString(parsed.mode)?.toLowerCase()
    const mode: ExecutionRunMode | null =
      rawMode === "teamwork" ||
      rawMode === "boost" ||
      rawMode === "swarm" ||
      rawMode === "subagent" ||
      rawMode === "interactive"
        ? rawMode
        : null

    const prev = byId.get(cid)
    byId.set(cid, {
      conversationId: cid,
      title: title ?? prev?.title ?? null,
      workspacePath: workspacePath ?? prev?.workspacePath ?? null,
      updatedAt: updatedAt !== null ? Math.max(prev?.updatedAt ?? 0, updatedAt) : (prev?.updatedAt ?? null),
      mode: mode ?? prev?.mode ?? null,
    })
  }

  const entries = [...byId.values()]
  putFileCache(fileCache, transcriptPath, { mtimeMs: st.mtimeMs, size: st.size, parsed: entries })
  return { entries, mtimeMs: fallbackMtimeMs }
}

function extractFirstHeadingLine(
  docPath: string,
  st: Stats,
  fileCache?: Map<string, AntigravityCachedEntry>,
): string | null {
  if (fileCache) {
    const cached = fileCache.get(docPath)
    if (cacheMatchesFile(cached, st)) {
      return cached!.parsed as string | null
    }
  }
  try {
    const readLen = Math.min(st.size, TEAMWORK_DOC_HEAD_BYTES)
    const text = readLen > 0 ? readBoundedSlice(docPath, 0, readLen) : ""
    let title: string | null = null
    for (const rawLine of text.split(/\r?\n/)) {
      const cleaned = rawLine.replace(/^#+\s*/, "").trim()
      if (cleaned.length > 0) {
        title = excerptText(cleaned, 140)
        break
      }
    }
    putFileCache(fileCache, docPath, { mtimeMs: st.mtimeMs, size: st.size, parsed: title })
    return title
  } catch {
    // intentional: unreadable teamwork doc degrades to null title
    return null
  }
}

export function scanTeamworkArtifacts(
  rootDir: string,
  filterSet: ReadonlySet<string> | null,
  fileCache?: Map<string, AntigravityCachedEntry>,
): Map<string, { readonly title: string | null }> {
  const result = new Map<string, { readonly title: string | null }>()
  const teamworkRoot = path.join(rootDir, "scratch", "teamwork")
  if (!existsSync(teamworkRoot)) return result
  assertExternalPathAllowed(teamworkRoot, "antigravityTeamworkDir")

  for (const entry of readdirSync(teamworkRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const cid = entry.name
    if (filterSet && !filterSet.has(cid)) continue
    const twDir = path.join(teamworkRoot, cid, ".agents", "teamwork")
    if (!existsSync(twDir)) continue
    assertExternalPathAllowed(twDir, "antigravityTeamworkConvDir")

    let title: string | null = null
    for (const docName of ["ORIGINAL_REQUEST.md", "BRIEFING.md", "handoff.md"]) {
      const docPath = path.join(twDir, docName)
      const st = statSafe(docPath)
      if (!st || !st.isFile()) continue
      assertExternalPathAllowed(docPath, "antigravityTeamworkDoc")
      title = extractFirstHeadingLine(docPath, st, fileCache)
      if (title) break
    }
    result.set(cid, { title })
  }

  return result
}
