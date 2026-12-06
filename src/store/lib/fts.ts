import type { Database } from "bun:sqlite"

export type FtsEntityKind =
  | "work_unit"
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

export function buildSafeFts5MatchQuery(rawQuery: string): string | null {
  const cleaned = rawQuery.trim()
  if (!cleaned) return null

  const rawTokens = cleaned.split(/\s+/).filter(Boolean)
  const ftsTerms: string[] = []

  for (const token of rawTokens) {
    const upper = token.toUpperCase()
    if (upper === "AND" || upper === "OR" || upper === "NOT" || upper === "NEAR") {
      continue
    }
    const isPrefix = token.endsWith("*") && token.length > 1
    const stripped = token
      .replace(/\*+$/, "")
      .replace(/^["'`()]+|["'`()]+$/g, "")
      .replace(/[^\p{L}\p{N}_./:-]/gu, "")
    if (!stripped) continue
    const escaped = stripped.replace(/"/g, '""')
    ftsTerms.push(isPrefix ? `"${escaped}"*` : `"${escaped}"`)
  }

  if (ftsTerms.length === 0) return null
  return ftsTerms.join(" ")
}

export function upsertFtsEntry(db: Database, entry: FtsIndexEntry): void {
  db.query("DELETE FROM hivemind_fts WHERE entity_id = ? AND entity_kind = ?").run(
    entry.entityId,
    entry.entityKind,
  )
  db.query(
    "INSERT INTO hivemind_fts (entity_id, entity_kind, project_id, title, body, paths) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(entry.entityId, entry.entityKind, entry.projectId, entry.title, entry.body, entry.paths)
}

export function upsertFtsEntriesBatch(db: Database, entries: readonly FtsIndexEntry[]): void {
  if (entries.length === 0) return
  const delStmt = db.prepare("DELETE FROM hivemind_fts WHERE entity_id = ? AND entity_kind = ?")
  const insStmt = db.prepare(
    "INSERT INTO hivemind_fts (entity_id, entity_kind, project_id, title, body, paths) VALUES (?, ?, ?, ?, ?, ?)",
  )
  try {
    for (const entry of entries) {
      delStmt.run(entry.entityId, entry.entityKind)
      insStmt.run(entry.entityId, entry.entityKind, entry.projectId, entry.title, entry.body, entry.paths)
    }
  } finally {
    delStmt.finalize()
    insStmt.finalize()
  }
}

export function deleteFtsEntry(db: Database, entityId: string, entityKind?: FtsEntityKind): void {
  if (entityKind) {
    db.query("DELETE FROM hivemind_fts WHERE entity_id = ? AND entity_kind = ?").run(entityId, entityKind)
  } else {
    db.query("DELETE FROM hivemind_fts WHERE entity_id = ?").run(entityId)
  }
}

export function queryFts5(db: Database, options: SearchFts5Options): FtsSearchHit[] {
  const matchExpr = buildSafeFts5MatchQuery(options.query)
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
