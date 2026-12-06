import type { Database } from "bun:sqlite"
import { sha256Hex } from "../../core/crypto.ts"

export const MAX_COMPACTION_EPOCH_FTS_BODY_BYTES = 4096

export type FtsEntityKind =
  | "work_unit"
  | "workstream"
  | "workflow_loop"
  | "living_artifact"
  | "module_node"
  | "turn_anchor"
  | "task_dispatch"
  | "handoff_bundle"
  | "commit_batch"
  | "execution_run"
  | "compaction_epoch"
  | "verification_receipt"
  | "learned_pattern"
  | "retrospective_note"
  | "repo_doc"

export type FtsKindFilter = FtsEntityKind | "decision" | "retrospective"

export interface FtsIndexEntry {
  readonly entityId: string
  readonly entityKind: FtsEntityKind
  readonly projectId: string
  readonly title: string
  readonly body: string
  readonly paths: string
}

export interface SearchFts5Options {
  readonly query: string
  readonly projectId?: string
  readonly kinds?: readonly FtsKindFilter[]
  readonly matchMode?: "and" | "or"
  readonly limit?: number
}

export interface FtsSearchHit {
  readonly entityId: string
  readonly entityKind: FtsEntityKind
  readonly projectId: string
  readonly title: string
  readonly body: string
  readonly paths: string
  readonly score: number
  readonly snippet: string
}

export interface FtsDrawerRow {
  readonly entityId: string
  readonly entityKind: string
  readonly projectId: string
  readonly title: string
  readonly body: string
  readonly paths: string
}

const NL_OR_STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "but", "by", "did", "do", "does",
  "for", "from", "had", "has", "have", "how", "i", "in", "into", "is", "it",
  "its", "of", "on", "or", "our", "so", "that", "the", "their", "them", "then",
  "there", "these", "they", "this", "to", "was", "we", "were", "what", "when",
  "where", "which", "who", "why", "will", "with", "would", "you", "your",
])

export function buildSafeFts5MatchQuery(
  rawQuery: string,
  matchMode: "and" | "or" = "and",
): string | null {
  const cleaned = rawQuery.trim()
  if (!cleaned) return null

  const rawTokens = cleaned.split(/\s+/).filter(Boolean)
  const extracted: Array<{ readonly stripped: string; readonly isPrefix: boolean }> = []

  for (const token of rawTokens) {
    const upper = token.toUpperCase()
    if (upper === "AND" || upper === "OR" || upper === "NOT" || upper === "NEAR") {
      continue
    }
    const isPrefix = token.endsWith("*") && token.length > 1
    const stripped = token
      .replace(/\*+$/, "")
      .replace(/^["'`()?!.,;]+|["'`()?!.,;]+$/g, "")
      .replace(/[^\p{L}\p{N}_./:-]/gu, "")
    if (!stripped) continue
    extracted.push({ stripped, isPrefix })
  }

  if (extracted.length === 0) return null

  if (matchMode === "or") {
    const nonStop = extracted.filter((t) => !NL_OR_STOPWORDS.has(t.stripped.toLowerCase()))
    const chosen = nonStop.length > 0 ? nonStop : extracted
    return chosen
      .map((t) => {
        const escaped = t.stripped.replace(/"/g, '""')
        return t.isPrefix ? `"${escaped}"*` : `"${escaped}"`
      })
      .join(" OR ")
  }

  return extracted
    .map((t) => {
      const escaped = t.stripped.replace(/"/g, '""')
      return t.isPrefix ? `"${escaped}"*` : `"${escaped}"`
    })
    .join(" ")
}

export function truncateUtf8ToBytes(raw: string, maxBytes: number): string {
  if (maxBytes <= 0 || raw.length === 0) return ""
  if (Buffer.byteLength(raw, "utf8") <= maxBytes) return raw

  const buf = Buffer.from(raw, "utf8")
  let end = Math.min(buf.length, maxBytes)
  while (end > 0 && (buf[end]! & 0b1100_0000) === 0b1000_0000) {
    end -= 1
  }
  return buf.subarray(0, end).toString("utf8")
}

function normalizeFtsEntry(entry: FtsIndexEntry): FtsIndexEntry {
  if (entry.entityKind !== "compaction_epoch") {
    return entry
  }
  const cappedBody = truncateUtf8ToBytes(entry.body, MAX_COMPACTION_EPOCH_FTS_BODY_BYTES)
  if (cappedBody === entry.body) {
    return entry
  }
  return {
    ...entry,
    body: cappedBody,
  }
}

function rawFtsFingerprint(
  entityId: string,
  entityKind: FtsEntityKind,
  projectId: string,
  title: string,
  body: string,
  paths: string,
): string {
  return sha256Hex(JSON.stringify([entityId, entityKind, projectId, title, body, paths]))
}

export function computeFtsEntryFingerprint(entry: FtsIndexEntry): string {
  const norm = normalizeFtsEntry(entry)
  return rawFtsFingerprint(
    norm.entityId,
    norm.entityKind,
    norm.projectId,
    norm.title,
    norm.body,
    norm.paths,
  )
}

interface FtsCacheEntry {
  readonly rowid: number
  readonly fingerprint: string
}

interface DbFtsCache {
  dataVersion: number
  rowCount: number
  byKind: Map<string, Map<string, FtsCacheEntry[]>>
}

const ftsCacheByDb = new WeakMap<Database, DbFtsCache>()

function readDbFtsStamp(db: Database): { readonly dataVersion: number; readonly rowCount: number } {
  const dv = Number((db.query("PRAGMA data_version").get() as { data_version?: number } | null)?.data_version ?? 0)
  const rc = Number((db.query("SELECT COUNT(*) AS c FROM hivemind_fts").get() as { c?: number } | null)?.c ?? 0)
  return { dataVersion: dv, rowCount: rc }
}

function getSyncedFtsCache(db: Database): DbFtsCache {
  const stamp = readDbFtsStamp(db)
  let cache = ftsCacheByDb.get(db)
  if (!cache) {
    cache = { dataVersion: stamp.dataVersion, rowCount: stamp.rowCount, byKind: new Map() }
    ftsCacheByDb.set(db, cache)
    return cache
  }
  if (cache.dataVersion !== stamp.dataVersion || cache.rowCount !== stamp.rowCount) {
    cache.byKind.clear()
    cache.dataVersion = stamp.dataVersion
    cache.rowCount = stamp.rowCount
  }
  return cache
}

function loadKindsIntoCache(db: Database, cache: DbFtsCache, kinds: readonly FtsEntityKind[]): void {
  const missingKinds = kinds.filter((k) => !cache.byKind.has(k))
  if (missingKinds.length === 0) return
  for (const k of missingKinds) cache.byKind.set(k, new Map())
  const placeholders = missingKinds.map(() => "?").join(", ")
  const rows = db
    .query(`SELECT rowid, entity_id, entity_kind, project_id, title, body, paths FROM hivemind_fts WHERE entity_kind IN (${placeholders})`)
    .all(...missingKinds) as Array<{
    rowid: number
    entity_id: string
    entity_kind: FtsEntityKind
    project_id: string
    title: string
    body: string
    paths: string
  }>
  for (const row of rows) {
    const kindMap = cache.byKind.get(row.entity_kind)
    if (!kindMap) continue
    const fp = rawFtsFingerprint(row.entity_id, row.entity_kind, row.project_id, row.title, row.body, row.paths)
    const arr = kindMap.get(row.entity_id)
    if (arr) arr.push({ rowid: Number(row.rowid), fingerprint: fp })
    else kindMap.set(row.entity_id, [{ rowid: Number(row.rowid), fingerprint: fp }])
  }
}

export function upsertFtsEntry(db: Database, entry: FtsIndexEntry): boolean {
  const norm = normalizeFtsEntry(entry)
  const nextFingerprint = rawFtsFingerprint(norm.entityId, norm.entityKind, norm.projectId, norm.title, norm.body, norm.paths)
  const cache = getSyncedFtsCache(db)
  const cachedKind = cache.byKind.get(norm.entityKind)
  if (cachedKind) {
    const existing = cachedKind.get(norm.entityId)
    if (existing && existing.length === 1 && existing[0]!.fingerprint === nextFingerprint) return false
    try {
      if (existing && existing.length > 0) {
        const delByRowid = db.prepare("DELETE FROM hivemind_fts WHERE rowid = ?")
        try {
          for (const row of existing) {
            delByRowid.run(row.rowid)
            cache.rowCount -= 1
          }
        } finally {
          delByRowid.finalize()
        }
      }
      const ins = db
        .query("INSERT INTO hivemind_fts (entity_id, entity_kind, project_id, title, body, paths) VALUES (?, ?, ?, ?, ?, ?)")
        .run(norm.entityId, norm.entityKind, norm.projectId, norm.title, norm.body, norm.paths)
      cache.rowCount += 1
      cachedKind.set(norm.entityId, [{ rowid: Number(ins.lastInsertRowid), fingerprint: nextFingerprint }])
      return true
    } catch (err) {
      cache.byKind.clear()
      throw err
    }
  }

  const existing = db
    .query("SELECT rowid, project_id, title, body, paths FROM hivemind_fts WHERE entity_id = ? AND entity_kind = ?")
    .all(norm.entityId, norm.entityKind) as Array<{
    rowid: number
    project_id: string
    title: string
    body: string
    paths: string
  }>
  if (existing.length === 1) {
    const row = existing[0]!
    if (rawFtsFingerprint(norm.entityId, norm.entityKind, row.project_id, row.title, row.body, row.paths) === nextFingerprint) {
      return false
    }
  }
  try {
    if (existing.length > 0) {
      const delByRowid = db.prepare("DELETE FROM hivemind_fts WHERE rowid = ?")
      try {
        for (const row of existing) {
          delByRowid.run(row.rowid)
          cache.rowCount -= 1
        }
      } finally {
        delByRowid.finalize()
      }
    }
    db.query("INSERT INTO hivemind_fts (entity_id, entity_kind, project_id, title, body, paths) VALUES (?, ?, ?, ?, ?, ?)").run(
      norm.entityId,
      norm.entityKind,
      norm.projectId,
      norm.title,
      norm.body,
      norm.paths,
    )
    cache.rowCount += 1
  } catch (err) {
    cache.byKind.clear()
    throw err
  }
  return true
}

export function upsertFtsEntriesBatch(
  db: Database,
  entries: readonly FtsIndexEntry[],
): { readonly written: number; readonly skipped: number } {
  if (entries.length === 0) return { written: 0, skipped: 0 }
  const prepared = entries.map((rawEntry) => {
    const norm = normalizeFtsEntry(rawEntry)
    const nextFingerprint = rawFtsFingerprint(norm.entityId, norm.entityKind, norm.projectId, norm.title, norm.body, norm.paths)
    return { norm, nextFingerprint }
  })

  if (prepared.length < 3) {
    let written = 0
    let skipped = 0
    for (const item of prepared) {
      if (upsertFtsEntry(db, item.norm)) written += 1
      else skipped += 1
    }
    return { written, skipped }
  }

  const cache = getSyncedFtsCache(db)
  const kinds = [...new Set(prepared.map((p) => p.norm.entityKind))]
  loadKindsIntoCache(db, cache, kinds)

  const delByRowidStmt = db.prepare("DELETE FROM hivemind_fts WHERE rowid = ?")
  const insStmt = db.prepare("INSERT INTO hivemind_fts (entity_id, entity_kind, project_id, title, body, paths) VALUES (?, ?, ?, ?, ?, ?)")
  let written = 0
  let skipped = 0
  try {
    for (const { norm, nextFingerprint } of prepared) {
      const kindMap = cache.byKind.get(norm.entityKind)!
      const existing = kindMap.get(norm.entityId)
      if (existing && existing.length === 1 && existing[0]!.fingerprint === nextFingerprint) {
        skipped += 1
        continue
      }
      if (existing && existing.length > 0) {
        for (const row of existing) {
          delByRowidStmt.run(row.rowid)
          cache.rowCount -= 1
        }
      }
      const insRes = insStmt.run(norm.entityId, norm.entityKind, norm.projectId, norm.title, norm.body, norm.paths)
      cache.rowCount += 1
      kindMap.set(norm.entityId, [{ rowid: Number(insRes.lastInsertRowid), fingerprint: nextFingerprint }])
      written += 1
    }
  } catch (err) {
    cache.byKind.clear()
    throw err
  } finally {
    delByRowidStmt.finalize()
    insStmt.finalize()
  }
  return { written, skipped }
}

export function deleteFtsEntry(db: Database, entityId: string, entityKind?: FtsEntityKind): void {
  const cache = ftsCacheByDb.get(db)
  if (cache) cache.byKind.clear()
  if (entityKind) {
    db.query("DELETE FROM hivemind_fts WHERE entity_id = ? AND entity_kind = ?").run(entityId, entityKind)
  } else {
    db.query("DELETE FROM hivemind_fts WHERE entity_id = ?").run(entityId)
  }
  if (cache) {
    const stamp = readDbFtsStamp(db)
    cache.dataVersion = stamp.dataVersion
    cache.rowCount = stamp.rowCount
  }
}

export function lookupFtsDrawersByEntity(
  db: Database,
  keys: ReadonlyArray<{ readonly entityKind: string; readonly entityId: string }>,
): Map<string, FtsDrawerRow> {
  const out = new Map<string, FtsDrawerRow>()
  if (keys.length === 0) return out
  const uniqueIds = [...new Set(keys.map((k) => k.entityId).filter((id) => id.length > 0))]
  if (uniqueIds.length === 0) return out

  const exactByKey = new Map<string, FtsDrawerRow>()
  const fallbackById = new Map<string, FtsDrawerRow>()
  const CHUNK_SIZE = 200
  for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
    const chunk = uniqueIds.slice(i, i + CHUNK_SIZE)
    const placeholders = chunk.map(() => "?").join(", ")
    const stmt = db.prepare(
      `SELECT entity_id, entity_kind, project_id, title, body, paths FROM hivemind_fts WHERE entity_id IN (${placeholders})`,
    )
    try {
      const rows = stmt.all(...chunk) as Array<{
        entity_id: string
        entity_kind: string
        project_id: string
        title: string
        body: string
        paths: string
      }>
      for (const row of rows) {
        const mapped: FtsDrawerRow = {
          entityId: row.entity_id,
          entityKind: row.entity_kind,
          projectId: row.project_id,
          title: row.title,
          body: row.body,
          paths: row.paths,
        }
        const exactKey = `${row.entity_kind}\0${row.entity_id}`
        if (!exactByKey.has(exactKey)) exactByKey.set(exactKey, mapped)
        if (!fallbackById.has(row.entity_id)) fallbackById.set(row.entity_id, mapped)
      }
    } finally {
      stmt.finalize()
    }
  }

  for (const { entityKind, entityId } of keys) {
    const key = `${entityKind}\0${entityId}`
    if (out.has(key)) continue
    const row = exactByKey.get(key) ?? fallbackById.get(entityId)
    if (row) out.set(key, row)
  }
  return out
}

export function queryFts5(db: Database, options: SearchFts5Options): FtsSearchHit[] {
  const matchExpr = buildSafeFts5MatchQuery(options.query, options.matchMode ?? "and")
  if (!matchExpr) return []

  const limit = Math.max(1, Math.min(200, Math.trunc(options.limit ?? 25)))
  const whereClauses: string[] = ["hivemind_fts MATCH ?"]
  const params: Array<string | number> = [matchExpr]

  if (options.projectId) {
    whereClauses.push("project_id = ?")
    params.push(options.projectId)
  }

  if (options.kinds && options.kinds.length > 0) {
    const kindClauses: string[] = []
    for (const kind of options.kinds) {
      if (kind === "decision") {
        kindClauses.push("(entity_kind = 'retrospective_note' AND entity_id LIKE 'dec_%')")
      } else if (kind === "retrospective") {
        kindClauses.push("(entity_kind = 'retrospective_note' AND entity_id LIKE 'retro_%')")
      } else {
        kindClauses.push("entity_kind = ?")
        params.push(kind)
      }
    }
    if (kindClauses.length > 0) {
      whereClauses.push(`(${kindClauses.join(" OR ")})`)
    }
  }

  params.push(limit)
  const sql = `
    SELECT
      entity_id,
      entity_kind,
      project_id,
      title,
      body,
      paths,
      bm25(hivemind_fts) AS rank_score,
      snippet(hivemind_fts, 4, '[', ']', '...', 18) AS snippet_text
    FROM hivemind_fts
    WHERE ${whereClauses.join(" AND ")}
    ORDER BY rank_score ASC
    LIMIT ?
  `
  const rows = db.query(sql).all(...params) as Array<{
    entity_id: string
    entity_kind: FtsEntityKind
    project_id: string
    title: string
    body: string
    paths: string
    rank_score: number
    snippet_text: string
  }>

  return rows.map((row) => ({
    entityId: row.entity_id,
    entityKind: row.entity_kind,
    projectId: row.project_id,
    title: row.title,
    body: row.body,
    paths: row.paths,
    score: Number.isFinite(row.rank_score) ? -row.rank_score : 0,
    snippet: row.snippet_text || row.body.slice(0, 160),
  }))
}
