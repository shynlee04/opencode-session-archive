import type { Database } from "bun:sqlite"
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync, type Stats } from "node:fs"
import path from "node:path"
import type { ExecutionRunMode, ReceiptOutcome } from "../../core/index.ts"
import {
  assertExternalPathAllowed,
  asNonEmptyString,
  excerptText,
  isPlainRecord,
  parseTimestampMs,
  readSqliteFileStatStamp,
  sanitizeModelRef,
  type FileStatStamp,
} from "./adapter-shared.ts"
import { decodeCheckpointStepPayload } from "./antigravity-checkpoint.ts"
import { parseAnnotationPbtxt } from "./antigravity-protobuf.ts"
import {
  isRecognizedVerificationCommand,
  resolveCommandOutcome,
  type ParsedTranscriptCommandEntry,
} from "./passive-receipts.ts"
import { queryExternalSqliteReadOnly } from "./readonly-sqlite.ts"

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
  readonly modelRef: string | null
  readonly role: string | null
  readonly parentId: string | null
  readonly tokIn: number
  readonly tokOut: number
  readonly tokCacheRead: number
}

export interface ParsedSubagentJson {
  readonly conversationId: string
  readonly parentConversationId: string
  readonly typeName: string | null
  readonly role: string | null
  readonly killed: boolean
  readonly completed: boolean
  readonly workspacePath: string | null
  readonly updatedAt: number
}

export interface ScannedBrainAndAnnotations {
  readonly subagents: readonly ParsedSubagentJson[]
  readonly userUploadsByCid: ReadonlyMap<string, readonly string[]>
  readonly annotationsByCid: ReadonlyMap<string, { readonly lastUserViewTimeMs: number | null; readonly title: string | null }>
}

const FILE_CACHE_MAX_ENTRIES = 8_192
const TRANSCRIPT_TAIL_MAX_BYTES = 1_048_576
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
): {
  readonly entries: readonly ParsedTranscriptEntry[]
  readonly commandEntries: readonly ParsedTranscriptCommandEntry[]
  readonly mtimeMs: number
} {
  const transcriptPath = path.join(rootDir, "transcript.jsonl")
  const st = statSafe(transcriptPath)
  if (!st || !st.isFile()) return { entries: [], commandEntries: [], mtimeMs: 0 }
  assertExternalPathAllowed(transcriptPath, "antigravityTranscript")

  const fallbackMtimeMs = Math.floor(st.mtimeMs)
  if (fileCache) {
    const cached = fileCache.get(transcriptPath)
    if (cacheMatchesFile(cached, st)) {
      const parsed = cached!.parsed as {
        entries: readonly ParsedTranscriptEntry[]
        commandEntries: readonly ParsedTranscriptCommandEntry[]
      }
      return { entries: parsed.entries, commandEntries: parsed.commandEntries, mtimeMs: fallbackMtimeMs }
    }
  }

  const startOffset = Math.max(0, st.size - TRANSCRIPT_TAIL_MAX_BYTES)
  const readBytes = Math.min(st.size, TRANSCRIPT_TAIL_MAX_BYTES)
  if (readBytes <= 0) return { entries: [], commandEntries: [], mtimeMs: fallbackMtimeMs }

  const rawText = readBoundedSlice(transcriptPath, startOffset, readBytes)
  const lines = rawText.split(/\r?\n/)
  const startIdx = startOffset > 0 ? 1 : 0
  const byId = new Map<string, ParsedTranscriptEntry>()
  const commandEntries: ParsedTranscriptCommandEntry[] = []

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
    const rawTs = parsed.completed_at ?? parsed.updated_at ?? parsed.timestamp ?? parsed.created_at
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

    const rawModel =
      asNonEmptyString(parsed.model_ref) ??
      asNonEmptyString(parsed.modelRef) ??
      asNonEmptyString(parsed.model) ??
      asNonEmptyString(parsed.modelId)
    const modelRef = sanitizeModelRef(rawModel)
    const role = asNonEmptyString(parsed.role)
    const parentId = asNonEmptyString(parsed.parent_id) ?? asNonEmptyString(parsed.parentId)

    const usage = isPlainRecord(parsed.usage) ? parsed.usage : null
    const tokIn = Number(parsed.input_tokens ?? parsed.tok_in ?? usage?.input_tokens ?? usage?.inputTokens ?? 0) || 0
    const tokOut = Number(parsed.output_tokens ?? parsed.tok_out ?? usage?.output_tokens ?? usage?.outputTokens ?? 0) || 0
    const tokCacheRead =
      Number(parsed.cached_read_tokens ?? parsed.tok_cache_read ?? usage?.cached_read_tokens ?? usage?.cachedReadTokens ?? 0) || 0

    const prev = byId.get(cid)
    byId.set(cid, {
      conversationId: cid,
      title: title ?? prev?.title ?? null,
      workspacePath: workspacePath ?? prev?.workspacePath ?? null,
      updatedAt: updatedAt !== null ? Math.max(prev?.updatedAt ?? 0, updatedAt) : (prev?.updatedAt ?? null),
      mode: mode ?? prev?.mode ?? null,
      modelRef: modelRef ?? prev?.modelRef ?? null,
      role: role ?? prev?.role ?? null,
      parentId: parentId ?? prev?.parentId ?? null,
      tokIn: Math.max(prev?.tokIn ?? 0, tokIn),
      tokOut: Math.max(prev?.tokOut ?? 0, tokOut),
      tokCacheRead: Math.max(prev?.tokCacheRead ?? 0, tokCacheRead),
    })

    // Detect command executions in transcript.jsonl
    const rawCmd =
      asNonEmptyString(parsed.command) ??
      (isPlainRecord(parsed.input) ? asNonEmptyString(parsed.input.command) : null)
    const rawStatus = asNonEmptyString(parsed.status)
    if (
      rawCmd &&
      rawStatus !== "running" &&
      rawStatus !== "in_progress" &&
      rawStatus !== "pending" &&
      isRecognizedVerificationCommand(rawCmd)
    ) {
      const exitRaw =
        typeof parsed.exit_code === "number"
          ? parsed.exit_code
          : typeof parsed.exitCode === "number"
            ? parsed.exitCode
            : null
      const errorText = asNonEmptyString(parsed.error) ?? asNonEmptyString(parsed.stderr)
      const outputText = asNonEmptyString(parsed.output) ?? asNonEmptyString(parsed.stdout) ?? ""
      const resolved = resolveCommandOutcome({
        exitCode: exitRaw,
        status: rawStatus,
        outputText,
        errorText,
        timedOut: parsed.timed_out === true || parsed.timedOut === true,
        cancelled: parsed.cancelled === true || parsed.canceled === true,
      })
      const startedAt = parseTimestampMs(parsed.started_at ?? parsed.startedAt ?? parsed.timestamp, updatedAt ?? fallbackMtimeMs)
      const completedAt = parseTimestampMs(parsed.completed_at ?? parsed.completedAt ?? parsed.updated_at, Math.max(startedAt, updatedAt ?? fallbackMtimeMs))
      commandEntries.push({
        conversationId: cid,
        command: rawCmd,
        exitCode: resolved.exitCode,
        outcome: resolved.outcome as ReceiptOutcome,
        outputExcerpt: [errorText, outputText].filter(Boolean).join("\n"),
        startedAt,
        completedAt,
        worktreePath: workspacePath,
        rawSourceRef: `${transcriptPath}#line=${i + 1}`,
      })
    }
  }

  const entries = [...byId.values()]
  putFileCache(fileCache, transcriptPath, { mtimeMs: st.mtimeMs, size: st.size, parsed: { entries, commandEntries } })
  return { entries, commandEntries, mtimeMs: fallbackMtimeMs }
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

export function scanAntigravityBrainAndAnnotations(
  rootDir: string,
  filterSet: ReadonlySet<string> | null,
  fileCache?: Map<string, AntigravityCachedEntry>,
): ScannedBrainAndAnnotations {
  const subagents: ParsedSubagentJson[] = []
  const userUploadsByCid = new Map<string, string[]>()
  const annotationsByCid = new Map<string, { readonly lastUserViewTimeMs: number | null; readonly title: string | null }>()

  const brainDir = path.join(rootDir, "brain")
  if (existsSync(brainDir)) {
    assertExternalPathAllowed(brainDir, "antigravityBrainDir")
    for (const entry of readdirSync(brainDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const parentCid = entry.name

      const subDir = path.join(brainDir, parentCid, ".system_generated", "subagents")
      if (existsSync(subDir)) {
        for (const subFile of readdirSync(subDir, { withFileTypes: true })) {
          if (!subFile.isFile() || !subFile.name.endsWith(".json")) continue
          const filePath = path.join(subDir, subFile.name)
          const st = statSafe(filePath)
          if (!st) continue

          let parsedObj: Record<string, unknown> | null = null
          if (fileCache) {
            const cached = fileCache.get(filePath)
            if (cacheMatchesFile(cached, st)) {
              parsedObj = cached!.parsed as Record<string, unknown> | null
            }
          }
          if (parsedObj === null) {
            try {
              const raw = JSON.parse(readFileSync(filePath, "utf8"))
              parsedObj = isPlainRecord(raw) ? raw : null
            } catch {
              // intentional: malformed subagent json degrades cleanly
              parsedObj = null
            }
            putFileCache(fileCache, filePath, { mtimeMs: st.mtimeMs, size: st.size, parsed: parsedObj })
          }
          if (!parsedObj) continue

          const childCid = asNonEmptyString(parsedObj.conversationId) ?? subFile.name.slice(0, -5)
          if (filterSet && !filterSet.has(childCid)) continue
          const desc = isPlainRecord(parsedObj.subagentDescriptor) ? parsedObj.subagentDescriptor : null
          const stateStr = (asNonEmptyString(parsedObj.state) ?? "").toUpperCase()
          const wsArr = Array.isArray(parsedObj.workspaceUris) ? parsedObj.workspaceUris : []
          const firstWs = typeof wsArr[0] === "string" ? parseWorkspaceUri(wsArr[0]) : null
          subagents.push({
            conversationId: childCid,
            parentConversationId: parentCid,
            typeName: asNonEmptyString(desc?.typeName),
            role: asNonEmptyString(desc?.role),
            killed: stateStr.includes("KILLED"),
            completed: stateStr.includes("COMPLETE") || stateStr.includes("DONE") || stateStr.includes("IDLE"),
            workspacePath: firstWs,
            updatedAt: Math.floor(st.mtimeMs),
          })
        }
      }

      if (!filterSet || filterSet.has(parentCid)) {
        const uploadDir = path.join(brainDir, parentCid, ".user_uploaded")
        if (existsSync(uploadDir)) {
          const uploadedFiles: string[] = []
          for (const up of readdirSync(uploadDir, { withFileTypes: true })) {
            if (up.isFile()) uploadedFiles.push(path.join(uploadDir, up.name))
          }
          if (uploadedFiles.length > 0) userUploadsByCid.set(parentCid, uploadedFiles)
        }
      }
    }
  }

  const annDir = path.join(rootDir, "annotations")
  if (existsSync(annDir)) {
    assertExternalPathAllowed(annDir, "antigravityAnnotationsDir")
    for (const annFile of readdirSync(annDir, { withFileTypes: true })) {
      if (!annFile.isFile() || !annFile.name.endsWith(".pbtxt")) continue
      const cid = annFile.name.slice(0, -6)
      if (filterSet && !filterSet.has(cid)) continue
      const filePath = path.join(annDir, annFile.name)
      const st = statSafe(filePath)
      if (!st) continue

      let parsedAnn: { readonly lastUserViewTimeMs: number | null; readonly title: string | null } | undefined
      if (fileCache) {
        const cached = fileCache.get(filePath)
        if (cacheMatchesFile(cached, st)) {
          parsedAnn = cached!.parsed as { readonly lastUserViewTimeMs: number | null; readonly title: string | null }
        }
      }
      if (!parsedAnn) {
        try {
          parsedAnn = parseAnnotationPbtxt(readBoundedSlice(filePath, 0, Math.min(st.size, 8_192)))
        } catch {
          // intentional: unreadable pbtxt degrades cleanly
          parsedAnn = { lastUserViewTimeMs: null, title: null }
        }
        putFileCache(fileCache, filePath, { mtimeMs: st.mtimeMs, size: st.size, parsed: parsedAnn })
      }
      annotationsByCid.set(cid, parsedAnn)
    }
  }

  return { subagents, userUploadsByCid, annotationsByCid }
}

export interface RawSummaryRow {
  readonly conversation_id: string
  readonly title: string
  readonly step_count: number
  readonly last_modified_time: string
  readonly workspace_uris: string
  readonly status: string
  readonly agent_name: string
  readonly resolved_parent_id: string | null
  readonly nesting_depth: number
  readonly last_user_input_time: string
  readonly killed: number | null
  readonly raw_summary: Uint8Array | Buffer | null
}

export interface RawConversationMetaFile {
  readonly cwd?: string
  readonly mode_id?: string
}

export interface ParsedConversationCheckpoint {
  readonly idx: number
  readonly summaryMd: string
  readonly touchedPaths: readonly string[]
  readonly decisions: readonly string[]
  readonly openBlockers: readonly string[]
}

export interface ParsedConversationDbData {
  readonly trajectoryId: string | null
  readonly cascadeId: string | null
  readonly stepCount: number
  readonly checkpoints: readonly ParsedConversationCheckpoint[]
}

export interface CandidateConvFile {
  readonly cid: string
  readonly dbPath: string
  readonly metaPath: string
  readonly dbStat: Stats | null
  readonly metaStat: Stats | null
  readonly sortMtimeMs: number
}

export function readSummariesDb(
  sumDbPath: string,
  limit: number,
  warnings: string[],
  fileCache?: Map<string, AntigravityCachedEntry>,
): {
  readonly rows: RawSummaryRow[]
  readonly parentMap: Map<string, string>
  readonly fallbackMtimeMs: number
  readonly openedDb: boolean
} {
  assertExternalPathAllowed(sumDbPath, "antigravitySummariesDb")
  const stamp = readSqliteFileStatStamp(sumDbPath)
  const fallbackMtimeMs = stamp ? Math.floor(stamp.mtimeMs) : 0
  const cacheKey = `${sumDbPath}#limit=${limit}`
  if (stamp && fileCache) {
    const cached = fileCache.get(cacheKey)
    if (cacheMatchesSqlite(cached, stamp)) {
      const parsed = cached!.parsed as { rows: RawSummaryRow[]; parentEntries: Array<[string, string]> }
      return {
        rows: parsed.rows,
        parentMap: new Map(parsed.parentEntries),
        fallbackMtimeMs,
        openedDb: false,
      }
    }
  }

  const parentMap = new Map<string, string>()
  try {
    const rows = queryExternalSqliteReadOnly(sumDbPath, (db: Database) => {
      const tableRows = db
        .query("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as Array<{ name: string }>
      const tables = new Set(tableRows.map((t) => t.name))
      if (!tables.has("conversation_summaries")) return [] as RawSummaryRow[]

      const hasParentsTable = tables.has("conversation_parents")
      if (hasParentsTable) {
        const pRows = db
          .query("SELECT conversation_id, parent_id FROM conversation_parents")
          .all() as Array<{ conversation_id: string; parent_id: string }>
        for (const p of pRows) {
          if (p.conversation_id && p.parent_id) parentMap.set(p.conversation_id, p.parent_id)
        }
      }

      const summaryCols = new Set(
        (db.query("PRAGMA table_info(conversation_summaries)").all() as Array<{ name: string }>).map((c) => c.name),
      )
      const killedSelect = summaryCols.has("killed") ? "cs.killed" : "0 AS killed"
      const rawSummarySelect = summaryCols.has("raw_summary") ? "cs.raw_summary" : "NULL AS raw_summary"
      const parentSelect = hasParentsTable
        ? "COALESCE(NULLIF(cs.parent_conversation_id, ''), cp.parent_id) AS resolved_parent_id"
        : "NULLIF(cs.parent_conversation_id, '') AS resolved_parent_id"
      const joinSql = hasParentsTable ? "LEFT JOIN conversation_parents cp ON cp.conversation_id = cs.conversation_id" : ""

      const sql = `SELECT
             cs.conversation_id,
             cs.title,
             cs.step_count,
             cs.last_modified_time,
             cs.workspace_uris,
             cs.status,
             cs.agent_name,
             ${parentSelect},
             cs.nesting_depth,
             cs.last_user_input_time,
             ${killedSelect},
             ${rawSummarySelect}
           FROM conversation_summaries cs
           ${joinSql}
           ORDER BY cs.last_modified_time DESC
           LIMIT ?`

      return db.query(sql).all(limit) as RawSummaryRow[]
    })
    if (stamp) {
      putFileCache(fileCache, cacheKey, {
        mtimeMs: stamp.mtimeMs,
        size: stamp.size,
        walMtimeMs: stamp.walMtimeMs,
        walSize: stamp.walSize,
        parsed: { rows, parentEntries: [...parentMap.entries()] },
      })
    }
    return { rows, parentMap, fallbackMtimeMs, openedDb: true }
  } catch (error) {
    warnings.push(`antigravity summaries read warning (${sumDbPath}): ${error instanceof Error ? error.message : String(error)}`)
    return { rows: [], parentMap, fallbackMtimeMs, openedDb: true }
  }
}

export function readConversationMeta(
  metaPath: string,
  metaStat: Stats | null,
  fileCache?: Map<string, AntigravityCachedEntry>,
): RawConversationMetaFile | null {
  assertExternalPathAllowed(metaPath, "antigravityMetaPath")
  if (!metaStat) return null
  if (fileCache) {
    const cached = fileCache.get(metaPath)
    if (cacheMatchesFile(cached, metaStat)) {
      return cached!.parsed as RawConversationMetaFile | null
    }
  }
  try {
    const parsed = JSON.parse(readFileSync(metaPath, "utf8"))
    const result = isPlainRecord(parsed) ? (parsed as RawConversationMetaFile) : null
    putFileCache(fileCache, metaPath, { mtimeMs: metaStat.mtimeMs, size: metaStat.size, parsed: result })
    return result
  } catch {
    // intentional: malformed .meta JSON degrades cleanly to null
    return null
  }
}

export function readConversationDb(
  convDbPath: string,
  warnings: string[],
  fileCache?: Map<string, AntigravityCachedEntry>,
): { readonly data: ParsedConversationDbData; readonly openedDb: boolean } {
  assertExternalPathAllowed(convDbPath, "antigravityConvDbPath")
  const stamp = readSqliteFileStatStamp(convDbPath)
  if (stamp && fileCache) {
    const cached = fileCache.get(convDbPath)
    if (cacheMatchesSqlite(cached, stamp)) {
      return { data: cached!.parsed as ParsedConversationDbData, openedDb: false }
    }
  }

  try {
    const data = queryExternalSqliteReadOnly(convDbPath, (db: Database) => {
      const tableRows = db
        .query("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as Array<{ name: string }>
      const tables = new Set(tableRows.map((t) => t.name))

      let trajectoryId: string | null = null
      let cascadeId: string | null = null
      if (tables.has("trajectory_meta")) {
        const metaRow = db
          .query("SELECT trajectory_id, cascade_id FROM trajectory_meta LIMIT 1")
          .get() as { readonly trajectory_id: string; readonly cascade_id: string | null } | null
        trajectoryId = metaRow?.trajectory_id ?? null
        cascadeId = metaRow?.cascade_id ?? null
      }

      let stepCount = 0
      const checkpoints: ParsedConversationCheckpoint[] = []

      if (tables.has("steps")) {
        const cntRow = db.query("SELECT COUNT(*) AS cnt FROM steps").get() as { cnt: number } | null
        stepCount = Number(cntRow?.cnt ?? 0)
        const cpRows = db
          .query("SELECT idx, step_type, step_payload, metadata FROM steps WHERE step_type = 23 ORDER BY idx ASC")
          .all() as Array<{
            readonly idx: number
            readonly step_type: number
            readonly step_payload: Uint8Array | null
            readonly metadata: Uint8Array | null
          }>

        for (const cp of cpRows) {
          const decoded = decodeCheckpointStepPayload(cp.step_payload, cp.metadata)
          if (decoded.summaryMd.length > 0 || decoded.decodeMode !== "empty_fallback") {
            checkpoints.push({
              idx: cp.idx,
              summaryMd: decoded.summaryMd || `Antigravity checkpoint step ${cp.idx}`,
              touchedPaths: decoded.touchedPaths,
              decisions: decoded.decisions,
              openBlockers: decoded.openBlockers,
            })
          }
        }
      }

      return { trajectoryId, cascadeId, stepCount, checkpoints }
    })
    if (stamp) {
      putFileCache(fileCache, convDbPath, {
        mtimeMs: stamp.mtimeMs,
        size: stamp.size,
        walMtimeMs: stamp.walMtimeMs,
        walSize: stamp.walSize,
        parsed: data,
      })
    }
    return { data, openedDb: true }
  } catch (error) {
    warnings.push(`antigravity conversation read warning (${convDbPath}): ${error instanceof Error ? error.message : String(error)}`)
    return { data: { trajectoryId: null, cascadeId: null, stepCount: 0, checkpoints: [] }, openedDb: true }
  }
}

export function listSortedConversationCandidates(
  convDir: string,
  filterSet: ReadonlySet<string> | null,
  limit: number,
): CandidateConvFile[] {
  const entries = readdirSync(convDir, { withFileTypes: true })
  const idsInDir = new Set<string>()
  for (const entry of entries) {
    if (!entry.isFile()) continue
    if (entry.name.endsWith(".db")) idsInDir.add(entry.name.slice(0, -3))
    else if (entry.name.endsWith(".meta")) idsInDir.add(entry.name.slice(0, -5))
  }

  const candidates: CandidateConvFile[] = []
  for (const cid of idsInDir) {
    if (filterSet && !filterSet.has(cid)) continue
    const dbPath = path.join(convDir, `${cid}.db`)
    const metaPath = path.join(convDir, `${cid}.meta`)
    const dbStat = statSafe(dbPath)
    const metaStat = statSafe(metaPath)
    const sortMtimeMs = Math.max(dbStat?.mtimeMs ?? 0, metaStat?.mtimeMs ?? 0)
    candidates.push({ cid, dbPath, metaPath, dbStat, metaStat, sortMtimeMs })
  }

  // Sort newest mtimeMs descending before applying limit so active conversations are never dropped
  candidates.sort((a, b) => (b.sortMtimeMs !== a.sortMtimeMs ? b.sortMtimeMs - a.sortMtimeMs : a.cid.localeCompare(b.cid)))
  return candidates.slice(0, limit)
}
