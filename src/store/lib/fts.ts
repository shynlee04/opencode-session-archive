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

export function upsertFtsEntry(db: Database, entry: FtsIndexEntry): boolean {
  const norm = normalizeFtsEntry(entry)
  const nextFingerprint = rawFtsFingerprint(
    norm.entityId,
    norm.entityKind,
    norm.projectId,
    norm.title,
    norm.body,
    norm.paths,
  )
  const existing = db
    .query("SELECT project_id, title, body, paths FROM hivemind_fts WHERE entity_id = ? AND entity_kind = ?")
    .all(norm.entityId, norm.entityKind) as Array<{
    project_id: string
    title: string
    body: string
    paths: string
  }>
  if (existing.length === 1) {
    const row = existing[0]!
    const currentFingerprint = rawFtsFingerprint(
      norm.entityId,
      norm.entityKind,
      row.project_id,
      row.title,
      row.body,
      row.paths,
    )
    if (currentFingerprint === nextFingerprint) {
      return false
    }
  }

  db.query("DELETE FROM hivemind_fts WHERE entity_id = ? AND entity_kind = ?").run(
    norm.entityId,
    norm.entityKind,
  )
  db.query(
    "INSERT INTO hivemind_fts (entity_id, entity_kind, project_id, title, body, paths) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(norm.entityId, norm.entityKind, norm.projectId, norm.title, norm.body, norm.paths)
  return true
}

export function upsertFtsEntriesBatch(
  db: Database,
  entries: readonly FtsIndexEntry[],
): { readonly written: number; readonly skipped: number } {
  if (entries.length === 0) return { written: 0, skipped: 0 }
  const selectStmt = db.prepare(
    "SELECT project_id, title, body, paths FROM hivemind_fts WHERE entity_id = ? AND entity_kind = ?",
  )
  const delStmt = db.prepare("DELETE FROM hivemind_fts WHERE entity_id = ? AND entity_kind = ?")
  const insStmt = db.prepare(
    "INSERT INTO hivemind_fts (entity_id, entity_kind, project_id, title, body, paths) VALUES (?, ?, ?, ?, ?, ?)",
  )
  let written = 0
  let skipped = 0
  try {
    for (const rawEntry of entries) {
      const norm = normalizeFtsEntry(rawEntry)
      const nextFingerprint = rawFtsFingerprint(
        norm.entityId,
        norm.entityKind,
        norm.projectId,
        norm.title,
        norm.body,
        norm.paths,
      )
      const existing = selectStmt.all(norm.entityId, norm.entityKind) as Array<{
        project_id: string
        title: string
        body: string
        paths: string
      }>
      if (existing.length === 1) {
        const row = existing[0]!
        const currentFingerprint = rawFtsFingerprint(
          norm.entityId,
          norm.entityKind,
          row.project_id,
          row.title,
          row.body,
          row.paths,
        )
        if (currentFingerprint === nextFingerprint) {
          skipped += 1
          continue
        }
      }
      delStmt.run(norm.entityId, norm.entityKind)
      insStmt.run(norm.entityId, norm.entityKind, norm.projectId, norm.title, norm.body, norm.paths)
      written += 1
    }
  } finally {
    selectStmt.finalize()
    delStmt.finalize()
    insStmt.finalize()
  }
  return { written, skipped }
}

export function deleteFtsEntry(db: Database, entityId: string, entityKind?: FtsEntityKind): void {
  if (entityKind) {
    db.query("DELETE FROM hivemind_fts WHERE entity_id = ? AND entity_kind = ?").run(entityId, entityKind)
  } else {
    db.query("DELETE FROM hivemind_fts WHERE entity_id = ?").run(entityId)
  }
}

export function lookupFtsDrawersByEntity(
  db: Database,
  keys: ReadonlyArray<{ readonly entityKind: string; readonly entityId: string }>,
): Map<string, FtsDrawerRow> {
  const out = new Map<string, FtsDrawerRow>()
  if (keys.length === 0) return out
  const byKindAndId = db.prepare(
    "SELECT entity_id, entity_kind, project_id, title, body, paths FROM hivemind_fts WHERE entity_id = ? AND entity_kind = ? LIMIT 1",
  )
  const byIdOnly = db.prepare(
    "SELECT entity_id, entity_kind, project_id, title, body, paths FROM hivemind_fts WHERE entity_id = ? LIMIT 1",
  )
  try {
    for (const { entityKind, entityId } of keys) {
      const key = `${entityKind}\0${entityId}`
      if (out.has(key)) continue
      const exact = byKindAndId.get(entityId, entityKind) as {
        entity_id: string
        entity_kind: string
        project_id: string
        title: string
        body: string
        paths: string
      } | null
      const row = exact ?? (byIdOnly.get(entityId) as typeof exact)
      if (row) {
        out.set(key, {
          entityId: row.entity_id,
          entityKind: row.entity_kind,
          projectId: row.project_id,
          title: row.title,
          body: row.body,
          paths: row.paths,
        })
      }
    }
  } finally {
    byKindAndId.finalize()
    byIdOnly.finalize()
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
