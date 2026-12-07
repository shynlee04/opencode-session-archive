import { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import {
  CANONICAL_E4_VECTOR_OBJECTS,
  SchemaDriftError,
  StoreLockError,
  inspectQueryPlanText,
  mintMemoryChunkId,
  scrubPortableText,
  type CanonicalE4VectorObject,
  type ConflictVerdict,
  type DocFactVerdict,
  type MultiFactorStalenessVerdict,
  type PalaceHall,
  type QueryPlanCheckResult,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import { lookupFtsDrawersByEntity, truncateUtf8ToBytes, type FtsDrawerRow } from "./fts.ts"
import { readSafeContainedTextFile } from "./safe-read.ts"
import { ensurePrivateParentDir, isSqliteLockError, resolveHivemindHome, runImmediate } from "./wal.ts"

export const CANONICAL_VECTOR_OBJECTS = CANONICAL_E4_VECTOR_OBJECTS

export const PALACE_HALLS: readonly PalaceHall[] = [
  "code_contracts",
  "living_artifacts",
  "glossary_terms",
  "loops_gates",
  "turns_intents",
  "deliverables",
  "commits_trailers",
  "decisions_patterns",
]

const PALACE_HALL_SET: ReadonlySet<string> = new Set(PALACE_HALLS)

export const EXPECTED_VECTOR_COLUMNS: Readonly<Record<CanonicalE4VectorObject, readonly string[]>> = {
  memory_chunk: [
    "chunk_id", "parent_chunk_id", "wing_project_id", "room_id", "hall",
    "entity_kind", "entity_id", "chunk_seq", "text_body", "vec", "scale",
    "embed_model", "embed_status", "content_fingerprint", "staleness_verdict",
    "conflict_state", "created_at", "updated_at", "embedded_at",
    "embed_duration_ms", "valid_from", "valid_to",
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
  ON memory_chunk(embed_status, updated_at) WHERE embed_status = 'pending';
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

export interface MemoryChunkEnqueueInput {
  readonly chunkId?: string
  readonly parentChunkId?: string | null
  readonly wingProjectId: string
  readonly roomId: string
  readonly hall: PalaceHall
  readonly entityKind: string
  readonly entityId: string
  readonly chunkSeq?: number
  readonly drawerText?: string
  readonly contentFingerprint?: string
  readonly stalenessVerdict?: MultiFactorStalenessVerdict
  readonly conflictState?: ConflictVerdict
  readonly validFrom?: number
  readonly validTo?: number | null
  readonly nowMs?: number
}

export interface EnqueueMemoryChunksResult {
  readonly enqueued: number
  readonly updatedMetadata: number
  readonly skipped: number
  readonly total: number
}

export interface FetchPendingChunksOptions {
  readonly cpDb?: Database | null
  readonly wingProjectId?: string
  readonly limit?: number
}

export interface PendingMemoryChunk {
  readonly chunkId: string
  readonly wingProjectId: string
  readonly roomId: string
  readonly hall: PalaceHall
  readonly entityKind: string
  readonly entityId: string
  readonly chunkSeq: number
  readonly contentFingerprint: string
  readonly drawerText: string
  readonly updatedAt: number
}

export interface MarkMemoryChunkEmbeddedInput {
  readonly chunkId: string
  readonly contentFingerprint?: string
  readonly vec?: Uint8Array | null
  readonly scale?: number
  readonly embedModel?: string | null
  readonly embedStatus: "ready" | "failed"
  readonly embeddedAt?: number | null
  readonly embedDurationMs?: number
}

export interface MarkMemoryChunksEmbeddedResult {
  readonly updated: number
  readonly skippedStale: number
}

export interface RequeueMismatchedEmbedModelResult {
  readonly requeued: number
  readonly targetModel: string
}

export interface VectorSearchScope {
  readonly wingProjectId?: string
  readonly roomId?: string
  readonly hall?: PalaceHall
  readonly embedModel?: string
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
  readonly embedModel?: string | null
  readonly stalenessVerdict: MultiFactorStalenessVerdict
  readonly conflictState: ConflictVerdict
  readonly validTo: number | null
}

export interface HydratedVectorHit extends VectorScoreHit {
  readonly title: string
  readonly body: string
  readonly paths: string
  readonly factVerdict: DocFactVerdict | null
}

export function resolveVectorDbPath(dbPathOrHome?: string): string {
  const trimmed = dbPathOrHome?.trim()
  if (!trimmed) return path.join(resolveHivemindHome(), "vectors.sqlite")
  if (trimmed === ":memory:" || trimmed.startsWith("file:")) return trimmed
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
    const existingTables = db
      .query("SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .get() as { cnt?: number } | null
    if ((existingTables?.cnt ?? 0) === 0) {
      db.exec("PRAGMA page_size = 8192")
    }
    db.exec("PRAGMA auto_vacuum = INCREMENTAL")
    const av = db.query("PRAGMA auto_vacuum").get() as { auto_vacuum?: number } | null
    if (av?.auto_vacuum !== 2) db.exec("VACUUM")
    db.exec("PRAGMA journal_mode = WAL")
    db.exec("PRAGMA synchronous = NORMAL")
    db.exec("PRAGMA foreign_keys = ON")
    db.exec("PRAGMA cache_size = -16384")
    db.exec("PRAGMA mmap_size = 67108864")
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
  const db = existsSync(`${resolved}-shm`)
    ? new Database(resolved, { readonly: true })
    : new Database(`${pathToFileURL(resolved).href}?mode=ro&immutable=1`, { readonly: true })
  db.exec("PRAGMA busy_timeout = 5000")
  db.exec("PRAGMA cache_size = -16384")
  db.exec("PRAGMA mmap_size = 67108864")
  return db
}

export function quantizeNormalizedVectorInt8(vec: Float32Array): { readonly bytes: Uint8Array; readonly scale: number } {
  let maxAbs = 0
  for (let i = 0; i < vec.length; i += 1) {
    const val = vec[i]!
    const abs = Number.isFinite(val) ? Math.abs(val) : 0
    if (abs > maxAbs) maxAbs = abs
  }
  const scale = maxAbs > 0 ? maxAbs / 127 : 1
  const out = new Int8Array(vec.length)
  if (maxAbs > 0) {
    const inv = 127 / maxAbs
    for (let i = 0; i < vec.length; i += 1) {
      const val = vec[i]!
      const finite = Number.isFinite(val) ? val : 0
      out[i] = Math.max(-127, Math.min(127, Math.round(finite * inv)))
    }
  }
  return { bytes: new Uint8Array(out.buffer, out.byteOffset, out.byteLength), scale }
}

export function dequantizeInt8Vector(bytes: Uint8Array, scale: number): Float32Array {
  const i8 = new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const out = new Float32Array(i8.length)
  for (let i = 0; i < i8.length; i += 1) out[i] = i8[i]! * scale
  return out
}

export function upsertMemoryChunk(db: Database, chunk: MemoryChunkRecord): boolean {
  let changed = false
  runImmediate(db, () => {
    const existing = db
      .query("SELECT content_fingerprint, valid_to, staleness_verdict, conflict_state, embed_status FROM memory_chunk WHERE chunk_id = ?")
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
        chunk_id, parent_chunk_id, wing_project_id, room_id, hall, entity_kind, entity_id, chunk_seq,
        text_body, vec, scale, embed_model, embed_status, content_fingerprint, staleness_verdict,
        conflict_state, created_at, updated_at, embedded_at, embed_duration_ms, valid_from, valid_to
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(chunk_id) DO UPDATE SET
        parent_chunk_id = excluded.parent_chunk_id, wing_project_id = excluded.wing_project_id,
        room_id = excluded.room_id, hall = excluded.hall, entity_kind = excluded.entity_kind,
        entity_id = excluded.entity_id, chunk_seq = excluded.chunk_seq, text_body = excluded.text_body,
        vec = COALESCE(excluded.vec, memory_chunk.vec),
        scale = CASE WHEN excluded.vec IS NOT NULL THEN excluded.scale ELSE memory_chunk.scale END,
        embed_model = COALESCE(excluded.embed_model, memory_chunk.embed_model),
        embed_status = excluded.embed_status, content_fingerprint = excluded.content_fingerprint,
        staleness_verdict = excluded.staleness_verdict, conflict_state = excluded.conflict_state,
        updated_at = excluded.updated_at, embedded_at = COALESCE(excluded.embedded_at, memory_chunk.embedded_at),
        embed_duration_ms = excluded.embed_duration_ms, valid_from = excluded.valid_from, valid_to = excluded.valid_to`,
    ).run(
      chunk.chunk_id, chunk.parent_chunk_id, chunk.wing_project_id, chunk.room_id, chunk.hall,
      chunk.entity_kind, chunk.entity_id, chunk.chunk_seq, chunk.text_body, chunk.vec, chunk.scale,
      chunk.embed_model, chunk.embed_status, chunk.content_fingerprint, chunk.staleness_verdict,
      chunk.conflict_state, chunk.created_at, chunk.updated_at, chunk.embedded_at,
      chunk.embed_duration_ms, chunk.valid_from, chunk.valid_to,
    )
    changed = true
  })
  return changed
}

export function enqueueMemoryChunks(
  vecDb: Database,
  chunks: readonly MemoryChunkEnqueueInput[],
): EnqueueMemoryChunksResult {
  if (chunks.length === 0) return { enqueued: 0, updatedMetadata: 0, skipped: 0, total: 0 }
  let enqueued = 0
  let updatedMetadata = 0
  let skipped = 0

  runImmediate(vecDb, () => {
    const selectStmt = vecDb.prepare(
      `SELECT chunk_id, parent_chunk_id, wing_project_id, room_id, hall,
              content_fingerprint, staleness_verdict, conflict_state, valid_to
       FROM memory_chunk WHERE entity_kind = ? AND entity_id = ? AND chunk_seq = ?`,
    )
    const upsertPendingStmt = vecDb.prepare(
      `INSERT INTO memory_chunk (
        chunk_id, parent_chunk_id, wing_project_id, room_id, hall, entity_kind, entity_id, chunk_seq,
        text_body, vec, scale, embed_model, embed_status, content_fingerprint, staleness_verdict,
        conflict_state, created_at, updated_at, embedded_at, embed_duration_ms, valid_from, valid_to
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', NULL, 1.0, NULL, 'pending', ?, ?, ?, ?, ?, NULL, 0, ?, ?)
      ON CONFLICT(entity_kind, entity_id, chunk_seq) DO UPDATE SET
        parent_chunk_id = excluded.parent_chunk_id, wing_project_id = excluded.wing_project_id,
        room_id = excluded.room_id, hall = excluded.hall, text_body = '', vec = NULL, scale = 1.0,
        embed_model = NULL, embed_status = 'pending', content_fingerprint = excluded.content_fingerprint,
        staleness_verdict = excluded.staleness_verdict, conflict_state = excluded.conflict_state,
        updated_at = excluded.updated_at, embedded_at = NULL, embed_duration_ms = 0,
        valid_from = excluded.valid_from, valid_to = excluded.valid_to`,
    )
    const updateMetaStmt = vecDb.prepare(
      `UPDATE memory_chunk SET parent_chunk_id = ?, wing_project_id = ?, room_id = ?, hall = ?,
         staleness_verdict = ?, conflict_state = ?, updated_at = ?, valid_to = ? WHERE chunk_id = ?`,
    )
    try {
      for (const item of chunks) {
        if (!PALACE_HALL_SET.has(item.hall)) continue
        const chunkSeq = Math.max(0, Math.trunc(item.chunkSeq ?? 0))
        const nowMs = item.nowMs ?? Date.now()
        const staleness = item.stalenessVerdict ?? "VALID"
        const conflict = item.conflictState ?? "NONE"
        const validFrom = item.validFrom ?? nowMs
        const validTo = item.validTo ?? null
        const parentChunkId = item.parentChunkId ?? null
        const fingerprint =
          item.contentFingerprint?.trim() ||
          sha256Hex(item.drawerText ?? `${item.wingProjectId}\0${item.roomId}\0${item.hall}\0${item.entityKind}\0${item.entityId}\0${chunkSeq}`)

        const existing = selectStmt.get(item.entityKind, item.entityId, chunkSeq) as {
          chunk_id: string; parent_chunk_id: string | null; wing_project_id: string; room_id: string
          hall: PalaceHall; content_fingerprint: string; staleness_verdict: string; conflict_state: string; valid_to: number | null
        } | null

        if (existing && existing.content_fingerprint === fingerprint) {
          const metaSame =
            existing.parent_chunk_id === parentChunkId && existing.wing_project_id === item.wingProjectId &&
            existing.room_id === item.roomId && existing.hall === item.hall &&
            existing.staleness_verdict === staleness && existing.conflict_state === conflict && existing.valid_to === validTo
          if (metaSame) {
            skipped += 1
          } else {
            updateMetaStmt.run(parentChunkId, item.wingProjectId, item.roomId, item.hall, staleness, conflict, nowMs, validTo, existing.chunk_id)
            updatedMetadata += 1
          }
          continue
        }

        const chunkId = item.chunkId?.trim() || mintMemoryChunkId(sha256Hex(`${item.entityKind}\0${item.entityId}\0${chunkSeq}`).slice(0, 12))
        upsertPendingStmt.run(
          chunkId, parentChunkId, item.wingProjectId, item.roomId, item.hall, item.entityKind, item.entityId,
          chunkSeq, fingerprint, staleness, conflict, nowMs, nowMs, validFrom, validTo,
        )
        enqueued += 1
      }
    } finally {
      selectStmt.finalize()
      upsertPendingStmt.finalize()
      updateMetaStmt.finalize()
    }
  })

  return { enqueued, updatedMetadata, skipped, total: chunks.length }
}

const FALLBACK_DRAWER_QUERIES: Readonly<Record<string, {
  readonly sql: string
  readonly map: (r: Record<string, unknown>, kind: string, id: string) => FtsDrawerRow
}>> = {
  living_artifact: {
    sql: "SELECT project_id, title, artifact_family || ' ' || artifact_subtype || ' ' || fact_verdict AS body, rel_path AS paths FROM living_artifact WHERE artifact_id = ?",
    map: (r, entityKind, entityId) => ({ entityId, entityKind, projectId: String(r.project_id ?? ""), title: String(r.title ?? entityId), body: String(r.body ?? ""), paths: String(r.paths ?? "") }),
  },
  module_node: {
    sql: "SELECT project_id, name || ' (' || kind || '/' || language_primary || ')' AS title, entrypoints_json AS body, root_path AS paths FROM module_node WHERE module_id = ?",
    map: (r, entityKind, entityId) => ({ entityId, entityKind, projectId: String(r.project_id ?? ""), title: String(r.title ?? entityId), body: String(r.body ?? ""), paths: String(r.paths ?? "") }),
  },
  workstream: {
    sql: "SELECT project_id, title, kind || ' ' || current_stage || ' ' || status AS body, target_modules_json AS paths FROM workstream WHERE workstream_id = ?",
    map: (r, entityKind, entityId) => ({ entityId, entityKind, projectId: String(r.project_id ?? ""), title: String(r.title ?? entityId), body: String(r.body ?? ""), paths: String(r.paths ?? "") }),
  },
  workflow_loop: {
    sql: "SELECT project_id, loop_kind || ' (' || orchestration_pattern || ')' AS title, intent_class || ' ' || stage || ' ' || exit_gate_status AS body, '' AS paths FROM workflow_loop WHERE workflow_loop_id = ?",
    map: (r, entityKind, entityId) => ({ entityId, entityKind, projectId: String(r.project_id ?? ""), title: String(r.title ?? entityId), body: String(r.body ?? ""), paths: "" }),
  },
  turn_anchor: {
    sql: "SELECT project_id, 'Turn ' || turn_seq || ' (' || pivot_kind || ')' AS title, intent_class || ' ' || intent_summary || ' ' || rejected_claims_json || ' ' || assistant_outcome_summary AS body, attachment_refs_json AS paths FROM turn_anchor WHERE turn_id = ?",
    map: (r, entityKind, entityId) => ({ entityId, entityKind, projectId: String(r.project_id ?? ""), title: String(r.title ?? entityId), body: String(r.body ?? "").trim(), paths: String(r.paths ?? "") }),
  },
  task_dispatch: {
    sql: "SELECT project_id, role || ': ' || task_title AS title, task_prompt_anchor AS body, scope_paths_json AS paths FROM task_dispatch WHERE dispatch_id = ?",
    map: (r, entityKind, entityId) => ({ entityId, entityKind, projectId: String(r.project_id ?? ""), title: String(r.title ?? entityId), body: String(r.body ?? ""), paths: String(r.paths ?? "") }),
  },
  commit_batch: {
    sql: "SELECT project_id, substr(commit_sha, 1, 12) || ' ' || summary AS title, summary || ' ' || trailers_json AS body, paths_json AS paths FROM commit_batch WHERE batch_id = ?",
    map: (r, entityKind, entityId) => ({ entityId, entityKind, projectId: String(r.project_id ?? ""), title: String(r.title ?? entityId), body: String(r.body ?? "").trim(), paths: String(r.paths ?? "") }),
  },
  learned_pattern: {
    sql: "SELECT project_id, category || ': ' || symptom AS title, root_cause || ' ' || fix_rule AS body, trigger_glob AS paths FROM learned_pattern WHERE pattern_id = ?",
    map: (r, entityKind, entityId) => ({ entityId, entityKind, projectId: String(r.project_id ?? ""), title: String(r.title ?? entityId), body: String(r.body ?? "").trim(), paths: String(r.paths ?? "") }),
  },
  retrospective_note: {
    sql: "SELECT project_id, kind || ' (' || category || '): ' || target_ref AS title, summary || ' ' || evidence_ref AS body, target_ref AS paths FROM retrospective_note WHERE retro_id = ?",
    map: (r, entityKind, entityId) => ({ entityId, entityKind, projectId: String(r.project_id ?? ""), title: String(r.title ?? entityId), body: String(r.body ?? "").trim(), paths: String(r.paths ?? "") }),
  },
}

function resolveDrawerFallback(cpDb: Database, entityKind: string, entityId: string): FtsDrawerRow | null {
  const normalizedKind =
    entityKind === "repo_doc" ? "living_artifact" : entityKind === "work_unit" ? "workstream" : entityKind === "decision" ? "retrospective_note" : entityKind
  const spec = Object.hasOwn(FALLBACK_DRAWER_QUERIES, normalizedKind) ? FALLBACK_DRAWER_QUERIES[normalizedKind] : undefined
  if (!spec) return null
  const row = cpDb.query(spec.sql).get(entityId) as Record<string, unknown> | null
  return row ? spec.map(row, entityKind, entityId) : null
}

const MAX_ARTIFACT_EXCERPT_READ_BYTES = 4096
const MAX_ARTIFACT_EXCERPT_BYTES = 2048

function readSafeLivingArtifactExcerpt(canonicalRoot: string, relPath: string): string {
  const cleanRoot = canonicalRoot.trim()
  if (!cleanRoot) return ""
  const rootAbs = path.resolve(cleanRoot)
  const targetAbs = path.resolve(rootAbs, relPath)
  const raw = readSafeContainedTextFile([targetAbs], [rootAbs], MAX_ARTIFACT_EXCERPT_READ_BYTES)
  if (!raw) return ""
  const scrubbed = scrubPortableText(raw, { allowSecretOnly: true })
  const text = scrubbed.replace(/\s+/g, " ").trim()
  if (!text) return ""
  return truncateUtf8ToBytes(text, MAX_ARTIFACT_EXCERPT_BYTES)
}

export function fetchPendingMemoryChunks(
  vecDb: Database,
  options: FetchPendingChunksOptions = {},
): PendingMemoryChunk[] {
  const limit = Math.max(1, Math.min(500, Math.trunc(options.limit ?? 32)))
  const rawLimit = options.wingProjectId ? Math.min(2000, limit * 8) : limit
  const rows = vecDb
    .query(
      `SELECT chunk_id, wing_project_id, room_id, hall, entity_kind, entity_id,
              chunk_seq, text_body, content_fingerprint, updated_at
       FROM memory_chunk WHERE embed_status = 'pending' ORDER BY updated_at DESC LIMIT ?`,
    )
    .all(rawLimit) as Array<{
    chunk_id: string; wing_project_id: string; room_id: string; hall: PalaceHall
    entity_kind: string; entity_id: string; chunk_seq: number; text_body: string
    content_fingerprint: string; updated_at: number
  }>

  const filtered = options.wingProjectId
    ? rows.filter((r) => r.wing_project_id === options.wingProjectId).slice(0, limit)
    : rows.slice(0, limit)
  const ftsMap = options.cpDb
    ? lookupFtsDrawersByEntity(options.cpDb, filtered.map((r) => ({ entityKind: r.entity_kind, entityId: r.entity_id })))
    : null
  const projectRootCache = new Map<string, string | null>()
  const getProjectRoot = (projectId: string): string | null => {
    if (!options.cpDb) return null
    if (projectRootCache.has(projectId)) return projectRootCache.get(projectId)!
    const row = options.cpDb
      .query("SELECT canonical_root FROM project WHERE project_id = ?")
      .get(projectId) as { canonical_root?: string } | null
    const root = row?.canonical_root?.trim() || null
    projectRootCache.set(projectId, root)
    return root
  }

  return filtered.map((row) => {
    let drawerText = row.text_body
    if (!drawerText && options.cpDb) {
      const fts = ftsMap?.get(`${row.entity_kind}\0${row.entity_id}`) ?? resolveDrawerFallback(options.cpDb, row.entity_kind, row.entity_id)
      let bodyText = fts?.body ?? ""
      if (
        (row.entity_kind === "living_artifact" || row.entity_kind === "repo_doc") &&
        !bodyText.includes("\n") &&
        bodyText.length < 200
      ) {
        const relPath = fts?.paths?.trim() || ""
        const root = relPath ? getProjectRoot(fts?.projectId || row.wing_project_id) : null
        if (root && relPath) {
          const excerpt = readSafeLivingArtifactExcerpt(root, relPath)
          if (excerpt) bodyText = bodyText ? `${bodyText}\n${excerpt}` : excerpt
        }
      }
      if (fts) drawerText = [fts.title, bodyText, fts.paths].filter(Boolean).join("\n")
    }
    return {
      chunkId: row.chunk_id, wingProjectId: row.wing_project_id, roomId: row.room_id, hall: row.hall,
      entityKind: row.entity_kind, entityId: row.entity_id, chunkSeq: row.chunk_seq,
      contentFingerprint: row.content_fingerprint, drawerText, updatedAt: row.updated_at,
    }
  })
}

export function requeueMismatchedEmbedModel(
  vecDb: Database,
  activeEmbedModel: string,
  nowMs = Date.now(),
): RequeueMismatchedEmbedModelResult {
  const targetModel = activeEmbedModel.trim()
  if (!targetModel) return { requeued: 0, targetModel: "" }
  let requeued = 0
  runImmediate(vecDb, () => {
    const res = vecDb
      .query(
        `UPDATE memory_chunk
         SET embed_status = 'pending', updated_at = ?
         WHERE embed_status != 'pending' AND (embed_model IS NULL OR embed_model != ?)`,
      )
      .run(nowMs, targetModel)
    requeued = Number(res.changes ?? 0)
  })
  return { requeued, targetModel }
}

export function markMemoryChunksEmbedded(
  vecDb: Database,
  updates: readonly MarkMemoryChunkEmbeddedInput[],
): MarkMemoryChunksEmbeddedResult {
  if (updates.length === 0) return { updated: 0, skippedStale: 0 }
  let updated = 0
  let skippedStale = 0

  runImmediate(vecDb, () => {
    const updateAnyStmt = vecDb.prepare(
      `UPDATE memory_chunk SET vec = ?, scale = ?, embed_model = ?, embed_status = ?,
         embedded_at = ?, embed_duration_ms = ?, updated_at = ? WHERE chunk_id = ?`,
    )
    const updateGuardedStmt = vecDb.prepare(
      `UPDATE memory_chunk SET vec = ?, scale = ?, embed_model = ?, embed_status = ?,
         embedded_at = ?, embed_duration_ms = ?, updated_at = ? WHERE chunk_id = ? AND content_fingerprint = ?`,
    )
    try {
      for (const item of updates) {
        const nowMs = item.embeddedAt ?? Date.now()
        const scale = item.scale ?? 1.0
        const duration = Math.max(0, Math.trunc(item.embedDurationMs ?? 0))
        const vec = item.embedStatus === "ready" ? (item.vec ?? null) : null
        const embeddedAt = item.embedStatus === "ready" ? nowMs : null
        const res = item.contentFingerprint
          ? updateGuardedStmt.run(vec, scale, item.embedModel ?? null, item.embedStatus, embeddedAt, duration, nowMs, item.chunkId, item.contentFingerprint)
          : updateAnyStmt.run(vec, scale, item.embedModel ?? null, item.embedStatus, embeddedAt, duration, nowMs, item.chunkId)
        if (res.changes > 0) updated += 1
        else skippedStale += 1
      }
    } finally {
      updateAnyStmt.finalize()
      updateGuardedStmt.finalize()
    }
  })

  return { updated, skippedStale }
}

function buildPalaceVectorWhereClause(scope: VectorSearchScope): {
  readonly whereSql: string
  readonly params: Array<string | number>
} {
  const where: string[] = ["+embed_status = 'ready'", "+vec IS NOT NULL", "+scale > 0"]
  const params: Array<string | number> = []
  if (scope.embedModel !== undefined) {
    where.push("+embed_model = ?")
    params.push(scope.embedModel)
  }
  if (scope.wingProjectId) {
    where.push("wing_project_id = ?")
    params.push(scope.wingProjectId)
  }
  if (!scope.includeHistory) where.push("valid_to IS NULL")
  if (scope.roomId && scope.wingProjectId) {
    where.push("room_id = ?")
    params.push(scope.roomId)
  }
  if (scope.hall) {
    where.push("hall = ?")
    params.push(scope.hall)
  }
  return { whereSql: where.join(" AND "), params }
}

const INT8_F64_LUT = new Float64Array(256)
for (let i = 0; i < 256; i += 1) {
  INT8_F64_LUT[i] = (i << 24) >> 24
}

export function searchVectorPalaceExact(
  vecDb: Database,
  queryVec: Float32Array,
  scope: VectorSearchScope,
): readonly VectorScoreHit[] {
  const limit = Math.max(1, Math.min(200, Math.trunc(scope.limit || 20)))
  const qLen = queryVec.length
  const q64 = new Float64Array(qLen)
  let qNormSq = 0
  for (let i = 0; i < qLen; i += 1) {
    const q = queryVec[i]!
    q64[i] = q
    qNormSq += q * q
  }
  const qNorm = Math.sqrt(qNormSq)
  if (!(qNorm > 0)) return []

  const { whereSql, params } = buildPalaceVectorWhereClause(scope)
  const scanStmt = vecDb.query(`SELECT rowid, vec FROM memory_chunk WHERE ${whereSql}`)
  let rows: Array<[number, Uint8Array]>
  try {
    rows = scanStmt.values(...params) as Array<[number, Uint8Array]>
  } finally {
    scanStmt.finalize()
  }

  const topRowIds = new Float64Array(limit)
  const topScores = new Float64Array(limit).fill(-Infinity)
  let filled = 0
  let minScore = -Infinity
  let minIdx = 0
  const unrolledEnd = qLen - (qLen % 8)
  const lut = INT8_F64_LUT

  for (let r = 0, n = rows.length; r < n; r += 1) {
    const row = rows[r]!
    const bytes = row[1]
    if (!bytes || bytes.byteLength !== qLen) continue
    let dot = 0
    let vSq = 0
    let i = 0
    for (; i < unrolledEnd; i += 8) {
      const a0 = lut[bytes[i]!]!
      const a1 = lut[bytes[i + 1]!]!
      const a2 = lut[bytes[i + 2]!]!
      const a3 = lut[bytes[i + 3]!]!
      const a4 = lut[bytes[i + 4]!]!
      const a5 = lut[bytes[i + 5]!]!
      const a6 = lut[bytes[i + 6]!]!
      const a7 = lut[bytes[i + 7]!]!
      dot +=
        q64[i]! * a0 +
        q64[i + 1]! * a1 +
        q64[i + 2]! * a2 +
        q64[i + 3]! * a3 +
        q64[i + 4]! * a4 +
        q64[i + 5]! * a5 +
        q64[i + 6]! * a6 +
        q64[i + 7]! * a7
      vSq += a0 * a0 + a1 * a1 + a2 * a2 + a3 * a3 + a4 * a4 + a5 * a5 + a6 * a6 + a7 * a7
    }
    for (; i < qLen; i += 1) {
      const a = lut[bytes[i]!]!
      dot += q64[i]! * a
      vSq += a * a
    }
    const denom = qNorm * Math.sqrt(vSq)
    const cosine = denom > 0 ? dot / denom : 0

    if (filled < limit) {
      topRowIds[filled] = row[0]
      topScores[filled] = cosine
      filled += 1
      if (filled === limit) {
        minScore = topScores[0]!
        minIdx = 0
        for (let k = 1; k < limit; k += 1) {
          if (topScores[k]! < minScore) {
            minScore = topScores[k]!
            minIdx = k
          }
        }
      }
    } else if (cosine > minScore) {
      topRowIds[minIdx] = row[0]
      topScores[minIdx] = cosine
      minScore = topScores[0]!
      minIdx = 0
      for (let k = 1; k < limit; k += 1) {
        if (topScores[k]! < minScore) {
          minScore = topScores[k]!
          minIdx = k
        }
      }
    }
  }

  if (filled === 0) return []
  const scoreByRowId = new Map<number, number>()
  const winnerRowIds: number[] = []
  for (let k = 0; k < filled; k += 1) {
    const rid = topRowIds[k]!
    winnerRowIds.push(rid)
    scoreByRowId.set(rid, topScores[k]!)
  }

  const placeholders = winnerRowIds.map(() => "?").join(", ")
  const metaRows = vecDb
    .query(
      `SELECT rowid, chunk_id, wing_project_id, room_id, hall, entity_kind, entity_id, chunk_seq, embed_model, staleness_verdict, conflict_state, valid_to
       FROM memory_chunk WHERE rowid IN (${placeholders})`,
    )
    .all(...winnerRowIds) as Array<{
    rowid: number; chunk_id: string; wing_project_id: string; room_id: string; hall: PalaceHall
    entity_kind: string; entity_id: string; chunk_seq: number; embed_model: string | null
    staleness_verdict: MultiFactorStalenessVerdict; conflict_state: ConflictVerdict; valid_to: number | null
  }>

  const hits: VectorScoreHit[] = metaRows.map((row) => ({
    chunkId: row.chunk_id, wingProjectId: row.wing_project_id, roomId: row.room_id, hall: row.hall,
    entityKind: row.entity_kind, entityId: row.entity_id, chunkSeq: row.chunk_seq,
    score: scoreByRowId.get(row.rowid) ?? 0, embedModel: row.embed_model, stalenessVerdict: row.staleness_verdict,
    conflictState: row.conflict_state, validTo: row.valid_to,
  }))

  hits.sort((a, b) => b.score - a.score)
  return hits
}

export function joinVectorHitsWithControlPlane(
  cpDb: Database | null,
  hits: readonly VectorScoreHit[],
): HydratedVectorHit[] {
  if (hits.length === 0) return []
  if (!cpDb) return hits.map((h) => ({ ...h, title: h.entityId, body: "", paths: "", factVerdict: null }))

  const ftsMap = lookupFtsDrawersByEntity(cpDb, hits.map((h) => ({ entityKind: h.entityKind, entityId: h.entityId })))
  const artVerdictStmt = cpDb.prepare("SELECT fact_verdict FROM living_artifact WHERE artifact_id = ?")
  try {
    return hits.map((hit) => {
      const drawer = ftsMap.get(`${hit.entityKind}\0${hit.entityId}`) ?? resolveDrawerFallback(cpDb, hit.entityKind, hit.entityId)
      let factVerdict: DocFactVerdict | null = null
      if (hit.entityKind === "living_artifact" || hit.entityKind === "repo_doc") {
        const artRow = artVerdictStmt.get(hit.entityId) as { fact_verdict?: DocFactVerdict } | null
        factVerdict = artRow?.fact_verdict ?? null
      }
      return {
        ...hit,
        title: drawer?.title ?? hit.entityId,
        body: drawer?.body ?? "",
        paths: drawer?.paths ?? "",
        factVerdict,
      }
    })
  } finally {
    artVerdictStmt.finalize()
  }
}

export function searchVectorPalaceWithDrawers(
  vecDb: Database,
  cpDb: Database | null,
  queryVec: Float32Array,
  scope: VectorSearchScope,
): HydratedVectorHit[] {
  return joinVectorHitsWithControlPlane(cpDb, searchVectorPalaceExact(vecDb, queryVec, scope))
}

export function explainVectorPalaceQueries(vecDb: Database): readonly QueryPlanCheckResult[] {
  const checks: Array<{ readonly name: string; readonly scope: VectorSearchScope }> = [
    { name: "palace_room_active", scope: { wingProjectId: "prj_demo_00000001", roomId: "room_1", hall: "code_contracts", embedModel: "onnx:all-MiniLM-L6-v2-int8", limit: 20 } },
    { name: "palace_wing_active", scope: { wingProjectId: "prj_demo_00000001", embedModel: "onnx:all-MiniLM-L6-v2-int8", limit: 20 } },
    { name: "palace_wing_hall_active", scope: { wingProjectId: "prj_demo_00000001", hall: "decisions_patterns", embedModel: "onnx:all-MiniLM-L6-v2-int8", limit: 20 } },
    { name: "palace_cross_wing_hall_active", scope: { hall: "living_artifacts", embedModel: "onnx:all-MiniLM-L6-v2-int8", limit: 20 } },
    { name: "palace_cross_wing_all_active", scope: { embedModel: "onnx:all-MiniLM-L6-v2-int8", limit: 20 } },
  ]
  const results: QueryPlanCheckResult[] = []
  for (const check of checks) {
    const { whereSql, params } = buildPalaceVectorWhereClause(check.scope)
    const stmt = vecDb.prepare(`EXPLAIN QUERY PLAN SELECT chunk_id FROM memory_chunk WHERE ${whereSql}`)
    try {
      const rows = stmt.all(...params) as Array<{ detail?: string }>
      results.push(inspectQueryPlanText(check.name, rows.map((r) => r.detail ?? "")))
    } finally {
      stmt.finalize()
    }
  }
  const embedStmt = vecDb.prepare(
    "EXPLAIN QUERY PLAN SELECT chunk_id FROM memory_chunk WHERE embed_status = 'pending' ORDER BY updated_at ASC LIMIT 32",
  )
  try {
    const embedRows = embedStmt.all() as Array<{ detail?: string }>
    results.push(inspectQueryPlanText("palace_pending_queue", embedRows.map((r) => r.detail ?? "")))
  } finally {
    embedStmt.finalize()
  }
  return results
}
