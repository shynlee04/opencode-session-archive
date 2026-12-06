import { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import {
  CANONICAL_E4_VECTOR_OBJECTS,
  SchemaDriftError,
  StoreLockError,
  type CanonicalE4VectorObject,
  type ConflictVerdict,
  type MultiFactorStalenessVerdict,
  type PalaceHall,
} from "../../core/index.ts"
import { ensurePrivateParentDir, isSqliteLockError, resolveHivemindHome, runImmediate } from "./wal.ts"

export const CANONICAL_VECTOR_OBJECTS = CANONICAL_E4_VECTOR_OBJECTS

export const EXPECTED_VECTOR_COLUMNS: Readonly<Record<CanonicalE4VectorObject, readonly string[]>> = {
  memory_chunk: [
    "chunk_id",
    "parent_chunk_id",
    "wing_project_id",
    "room_id",
    "hall",
    "entity_kind",
    "entity_id",
    "chunk_seq",
    "text_body",
    "vec",
    "scale",
    "embed_model",
    "embed_status",
    "content_fingerprint",
    "staleness_verdict",
    "conflict_state",
    "created_at",
    "updated_at",
    "embedded_at",
    "embed_duration_ms",
    "valid_from",
    "valid_to",
  ],
}

export const VECTOR_PALACE_DDL_SQL = `
CREATE TABLE IF NOT EXISTS memory_chunk (
  chunk_id TEXT PRIMARY KEY,
  parent_chunk_id TEXT REFERENCES memory_chunk(chunk_id) ON DELETE SET NULL,
  wing_project_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  hall TEXT NOT NULL
    CHECK (hall IN ('code_contracts', 'living_artifacts', 'glossary_terms', 'loops_gates', 'turns_intents', 'deliverables', 'commits_trailers', 'decisions_patterns')),
  entity_kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  chunk_seq INTEGER NOT NULL DEFAULT 0,
  text_body TEXT NOT NULL DEFAULT '',
  vec BLOB,
  scale REAL NOT NULL DEFAULT 1.0,
  embed_model TEXT,
  embed_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (embed_status IN ('pending', 'ready', 'failed')),
  content_fingerprint TEXT NOT NULL,
  staleness_verdict TEXT NOT NULL DEFAULT 'VALID'
    CHECK (staleness_verdict IN ('VALID', 'BEHIND_CLEAN', 'PARTIAL_DRIFT', 'PRECEDENT_INVALIDATED', 'SUPERSEDED')),
  conflict_state TEXT NOT NULL DEFAULT 'NONE'
    CHECK (conflict_state IN ('NONE', 'CONCURRENT_WRITER_OVERLAP', 'ARTIFACT_CODE_CONTRADICTION', 'DECISION_CONTRADICTION', 'GATE_REGRESSION')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  embedded_at INTEGER,
  embed_duration_ms INTEGER NOT NULL DEFAULT 0,
  valid_from INTEGER NOT NULL,
  valid_to INTEGER,
  UNIQUE (entity_kind, entity_id, chunk_seq)
);
CREATE INDEX IF NOT EXISTS idx_memory_chunk_room
  ON memory_chunk(wing_project_id, valid_to, room_id, hall);
CREATE INDEX IF NOT EXISTS idx_memory_chunk_wing
  ON memory_chunk(wing_project_id, valid_to, hall);
CREATE INDEX IF NOT EXISTS idx_memory_chunk_hall
  ON memory_chunk(valid_to, hall, wing_project_id);
CREATE INDEX IF NOT EXISTS idx_memory_chunk_embed
  ON memory_chunk(embed_status, updated_at);
CREATE INDEX IF NOT EXISTS idx_memory_chunk_entity
  ON memory_chunk(entity_kind, entity_id, chunk_seq);
`

export interface OpenVectorStoreOptions {
  readonly dbPath?: string
  readonly homeDir?: string
  readonly busyTimeoutMs?: number
}

export interface MemoryChunkRecord {
  readonly chunk_id: string
  readonly parent_chunk_id: string | null
  readonly wing_project_id: string
  readonly room_id: string
  readonly hall: PalaceHall
  readonly entity_kind: string
  readonly entity_id: string
  readonly chunk_seq: number
  readonly text_body: string
  readonly vec: Uint8Array | null
  readonly scale: number
  readonly embed_model: string | null
  readonly embed_status: "pending" | "ready" | "failed"
  readonly content_fingerprint: string
  readonly staleness_verdict: MultiFactorStalenessVerdict
  readonly conflict_state: ConflictVerdict
  readonly created_at: number
  readonly updated_at: number
  readonly embedded_at: number | null
  readonly embed_duration_ms: number
  readonly valid_from: number
  readonly valid_to: number | null
}

export interface VectorSearchScope {
  readonly wingProjectId?: string
  readonly roomId?: string
  readonly hall?: PalaceHall
  readonly includeHistory?: boolean
  readonly limit: number
}

export interface VectorScoreHit {
  readonly chunkId: string
  readonly wingProjectId: string
  readonly roomId: string
  readonly hall: PalaceHall
  readonly entityKind: string
  readonly entityId: string
  readonly chunkSeq: number
  readonly score: number
  readonly stalenessVerdict: MultiFactorStalenessVerdict
  readonly conflictState: ConflictVerdict
  readonly validTo: number | null
}

export function resolveVectorDbPath(dbPathOrHome?: string): string {
  const trimmed = dbPathOrHome?.trim()
  if (!trimmed) {
    return path.join(resolveHivemindHome(), "vectors.sqlite")
  }
  if (trimmed === ":memory:" || trimmed.startsWith("file:")) {
    return trimmed
  }
  const resolved = path.resolve(trimmed)
  if (resolved.endsWith(".sqlite") || resolved.endsWith(".db")) {
    return path.basename(resolved) === "vectors.sqlite"
      ? resolved
      : path.join(path.dirname(resolved), "vectors.sqlite")
  }
  return path.join(resolved, "vectors.sqlite")
}

export function initializeVectorPalaceSchema(db: Database): void {
  db.exec(VECTOR_PALACE_DDL_SQL)
}

export function verifyVectorPalaceSchema(db: Database): void {
  const tableRows = db
    .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as Array<{ name: string }>
  const actual = tableRows.map((r) => r.name)
  const expected = [...CANONICAL_VECTOR_OBJECTS]
  const missing = expected.filter((name) => !actual.includes(name))
  if (missing.length > 0) {
    throw new SchemaDriftError(`vectors.sqlite missing canonical object(s): ${missing.join(", ")}`, missing[0])
  }
  const unexpected = actual.filter((name) => !expected.includes(name as CanonicalE4VectorObject))
  if (unexpected.length > 0) {
    throw new SchemaDriftError(`vectors.sqlite contains unexpected object(s): ${unexpected.join(", ")}`, unexpected[0])
  }
  for (const tableName of expected) {
    const cols = (db.query(`PRAGMA table_info("${tableName}")`).all() as Array<{ name: string }>).map((c) => c.name)
    const expCols = EXPECTED_VECTOR_COLUMNS[tableName]
    if (cols.length !== expCols.length || expCols.some((c, i) => cols[i] !== c)) {
      throw new SchemaDriftError(
        `Column drift on vectors.sqlite "${tableName}": expected [${expCols.join(", ")}], got [${cols.join(", ")}]`,
        tableName,
      )
    }
  }
}

function configureVectorPragmas(db: Database, busyTimeoutMs: number, dbPath: string): void {
  try {
    db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.trunc(busyTimeoutMs))}`)
    db.exec("PRAGMA auto_vacuum = INCREMENTAL")
    const av = db.query("PRAGMA auto_vacuum").get() as { auto_vacuum?: number } | null
    if (av?.auto_vacuum !== 2) {
      db.exec("VACUUM")
    }
    db.exec("PRAGMA journal_mode = WAL")
    db.exec("PRAGMA synchronous = NORMAL")
    db.exec("PRAGMA foreign_keys = ON")
  } catch (error) {
    if (isSqliteLockError(error)) {
      throw new StoreLockError(`Failed to acquire vectors.sqlite lock on ${dbPath}: ${(error as Error).message}`, dbPath)
    }
    throw error
  }
}

export function openVectorPalaceStore(dbPathOrOpts?: string | OpenVectorStoreOptions): Database {
  const opts: OpenVectorStoreOptions =
    typeof dbPathOrOpts === "string" || dbPathOrOpts === undefined ? { dbPath: dbPathOrOpts } : dbPathOrOpts
  const resolvedPath = opts.dbPath
    ? resolveVectorDbPath(opts.dbPath)
    : path.join(resolveHivemindHome(opts.homeDir), "vectors.sqlite")
  const busyTimeoutMs = opts.busyTimeoutMs ?? 5000

  ensurePrivateParentDir(resolvedPath)
  const db = new Database(resolvedPath, { create: true, readwrite: true })
  try {
    configureVectorPragmas(db, busyTimeoutMs, resolvedPath)
    runImmediate(db, () => {
      initializeVectorPalaceSchema(db)
      verifyVectorPalaceSchema(db)
    })
    return db
  } catch (error) {
    try {
      db.close(false)
    } catch {
      // intentional: close partially initialized vector DB handle before surfacing error
    }
    throw error
  }
}

export function openReadOnlyVectorPalace(dbPath?: string): Database | null {
  const resolved = resolveVectorDbPath(dbPath)
  if (!existsSync(resolved)) return null
  if (existsSync(`${resolved}-shm`)) {
    const db = new Database(resolved, { readonly: true })
    db.exec("PRAGMA busy_timeout = 5000")
    return db
  }
  return new Database(`${pathToFileURL(resolved).href}?mode=ro&immutable=1`, { readonly: true })
}

export function quantizeNormalizedVectorInt8(vec: Float32Array): { readonly bytes: Uint8Array; readonly scale: number } {
  let maxAbs = 0
  for (let i = 0; i < vec.length; i += 1) {
    const abs = Math.abs(vec[i]!)
    if (abs > maxAbs) maxAbs = abs
  }
  const scale = maxAbs > 0 ? maxAbs / 127 : 1
  const out = new Int8Array(vec.length)
  if (maxAbs > 0) {
    const inv = 127 / maxAbs
    for (let i = 0; i < vec.length; i += 1) {
      out[i] = Math.max(-127, Math.min(127, Math.round(vec[i]! * inv)))
    }
  }
  return {
    bytes: new Uint8Array(out.buffer, out.byteOffset, out.byteLength),
    scale,
  }
}

export function dequantizeInt8Vector(bytes: Uint8Array, scale: number): Float32Array {
  const i8 = new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const out = new Float32Array(i8.length)
  for (let i = 0; i < i8.length; i += 1) {
    out[i] = i8[i]! * scale
  }
  return out
}

export function upsertMemoryChunk(db: Database, chunk: MemoryChunkRecord): boolean {
  let changed = false
  runImmediate(db, () => {
    const existing = db
      .query(
        "SELECT content_fingerprint, valid_to, staleness_verdict, conflict_state, embed_status FROM memory_chunk WHERE chunk_id = ?",
      )
      .get(chunk.chunk_id) as {
      content_fingerprint: string
      valid_to: number | null
      staleness_verdict: string
      conflict_state: string
      embed_status: string
    } | null
    if (
      existing &&
      existing.content_fingerprint === chunk.content_fingerprint &&
      existing.valid_to === chunk.valid_to &&
      existing.staleness_verdict === chunk.staleness_verdict &&
      existing.conflict_state === chunk.conflict_state &&
      (chunk.embed_status !== "ready" || existing.embed_status === "ready")
    ) {
      return
    }
    db.query(
      `INSERT INTO memory_chunk (
        chunk_id, parent_chunk_id, wing_project_id, room_id, hall,
        entity_kind, entity_id, chunk_seq, text_body, vec, scale,
        embed_model, embed_status, content_fingerprint, staleness_verdict,
        conflict_state, created_at, updated_at, embedded_at, embed_duration_ms,
        valid_from, valid_to
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(chunk_id) DO UPDATE SET
        parent_chunk_id = excluded.parent_chunk_id,
        wing_project_id = excluded.wing_project_id,
        room_id = excluded.room_id,
        hall = excluded.hall,
        entity_kind = excluded.entity_kind,
        entity_id = excluded.entity_id,
        chunk_seq = excluded.chunk_seq,
        text_body = excluded.text_body,
        vec = COALESCE(excluded.vec, memory_chunk.vec),
        scale = CASE WHEN excluded.vec IS NOT NULL THEN excluded.scale ELSE memory_chunk.scale END,
        embed_model = COALESCE(excluded.embed_model, memory_chunk.embed_model),
        embed_status = excluded.embed_status,
        content_fingerprint = excluded.content_fingerprint,
        staleness_verdict = excluded.staleness_verdict,
        conflict_state = excluded.conflict_state,
        updated_at = excluded.updated_at,
        embedded_at = COALESCE(excluded.embedded_at, memory_chunk.embedded_at),
        embed_duration_ms = excluded.embed_duration_ms,
        valid_from = excluded.valid_from,
        valid_to = excluded.valid_to`,
    ).run(
      chunk.chunk_id,
      chunk.parent_chunk_id,
      chunk.wing_project_id,
      chunk.room_id,
      chunk.hall,
      chunk.entity_kind,
      chunk.entity_id,
      chunk.chunk_seq,
      chunk.text_body,
      chunk.vec,
      chunk.scale,
      chunk.embed_model,
      chunk.embed_status,
      chunk.content_fingerprint,
      chunk.staleness_verdict,
      chunk.conflict_state,
      chunk.created_at,
      chunk.updated_at,
      chunk.embedded_at,
      chunk.embed_duration_ms,
      chunk.valid_from,
      chunk.valid_to,
    )
    changed = true
  })
  return changed
}

export function searchVectorPalaceExact(
  vecDb: Database,
  queryVec: Float32Array,
  scope: VectorSearchScope,
): readonly VectorScoreHit[] {
  const limit = Math.max(1, Math.min(200, Math.trunc(scope.limit || 20)))
  const where: string[] = ["vec IS NOT NULL", "embed_status = 'ready'"]
  const params: Array<string | number> = []

  if (scope.wingProjectId) {
    where.push("wing_project_id = ?")
    params.push(scope.wingProjectId)
  }
  if (!scope.includeHistory) {
    where.push("valid_to IS NULL")
  }
  if (scope.roomId && scope.wingProjectId) {
    where.push("room_id = ?")
    params.push(scope.roomId)
  }
  if (scope.hall) {
    where.push("hall = ?")
    params.push(scope.hall)
  }

  let qNorm = 0
  for (let i = 0; i < queryVec.length; i += 1) {
    qNorm += queryVec[i]! * queryVec[i]!
  }
  qNorm = Math.sqrt(qNorm)
  if (qNorm <= 0) return []

  const rows = vecDb
    .query(
      `SELECT chunk_id, wing_project_id, room_id, hall, entity_kind, entity_id, chunk_seq, vec, scale, staleness_verdict, conflict_state, valid_to
       FROM memory_chunk
       WHERE ${where.join(" AND ")}`,
    )
    .all(...params) as Array<{
    chunk_id: string
    wing_project_id: string
    room_id: string
    hall: PalaceHall
    entity_kind: string
    entity_id: string
    chunk_seq: number
    vec: Uint8Array
    scale: number
    staleness_verdict: MultiFactorStalenessVerdict
    conflict_state: ConflictVerdict
    valid_to: number | null
  }>

  const hits: VectorScoreHit[] = []
  for (const row of rows) {
    const bytes = row.vec
    if (!bytes || bytes.byteLength !== queryVec.length) continue
    const i8 = new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    let dot = 0
    let vSq = 0
    for (let i = 0; i < i8.length; i += 1) {
      const vi = i8[i]! * row.scale
      dot += queryVec[i]! * vi
      vSq += vi * vi
    }
    const denom = qNorm * Math.sqrt(vSq)
    const cosine = denom > 0 ? dot / denom : 0
    hits.push({
      chunkId: row.chunk_id,
      wingProjectId: row.wing_project_id,
      roomId: row.room_id,
      hall: row.hall,
      entityKind: row.entity_kind,
      entityId: row.entity_id,
      chunkSeq: row.chunk_seq,
      score: cosine,
      stalenessVerdict: row.staleness_verdict,
      conflictState: row.conflict_state,
      validTo: row.valid_to,
    })
  }

  hits.sort((a, b) => b.score - a.score)
  return hits.slice(0, limit)
}
