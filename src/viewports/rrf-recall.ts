import type { Database } from "bun:sqlite"
import { estimateTokens } from "../archive/primitives.ts"
import { cleanExcerpt, tokenizeVibeQuery } from "./digest-vibe.ts"
import { RECALL_ENTITY_KINDS, type RecallEntityKind } from "./digest-incremental.ts"

export const RRF_K = 60 as const
export const DEGRADED_EMBEDDINGS_OFFLINE_2WAY = "embeddings_offline_2way_rrf" as const

export type RrfRecallMode = "3way_rrf" | "2way_degraded"
export type RrfLane = "fts5" | "vector" | "graph"
export type RecallScope = "session" | "project" | "all-projects"
export type QueryEmbedder = (query: string) => Float32Array | readonly number[] | null | undefined

export interface RrfRecallOptions {
  readonly query: string; readonly sessionId?: string; readonly sessionID?: string
  readonly activeSessionId?: string; readonly scope?: RecallScope
  readonly entityKinds?: readonly RecallEntityKind[]; readonly limit?: number; readonly maxTokens?: number
  readonly queryVector?: Float32Array | readonly number[] | null; readonly embedder?: QueryEmbedder
  readonly embeddingModelId?: string; readonly offline?: boolean; readonly nowMs?: number
}

export interface RrfRecallHit {
  readonly entityKind: RecallEntityKind; readonly entityId: string; readonly uri: string
  readonly sessionId: string | null; readonly parentSessionId: string | null
  readonly title: string; readonly snippet: string; readonly symbolOrPath: string; readonly blobRef: string | null
  readonly rrfScore: number; readonly lanes: readonly RrfLane[]
  readonly laneRanks: Readonly<Partial<Record<RrfLane, number>>>
  readonly bm25Score?: number; readonly cosineScore?: number; readonly graphHops?: number; readonly updatedAt?: number
}

export interface RrfRecallResult {
  readonly query: string; readonly mode: RrfRecallMode; readonly degradedCapabilities: readonly string[]
  readonly scope: RecallScope; readonly targetSessionId: string | null; readonly indexed: boolean
  readonly hits: readonly RrfRecallHit[]; readonly matchedCount: number; readonly markdown: string
  readonly tokens: number; readonly maxTokens: number; readonly truncated: boolean; readonly latencyMs: number
}

const VALID_ENTITY_KIND_SET = new Set<string>(RECALL_ENTITY_KINDS)
const BLOB_REF_RE = /\bblob:[0-9a-f]{8,64}\b/i

interface CandidateRecord {
  entityKind: RecallEntityKind; entityId: string; uri: string; sessionId: string | null
  parentSessionId: string | null; title: string; snippet: string; symbolOrPath: string
  blobRef: string | null; updatedAt: number; rrfScore: number; lanes: Set<RrfLane>
  laneRanks: Partial<Record<RrfLane, number>>; bm25Score?: number; cosineScore?: number; graphHops?: number
}

interface EntryMetaRow {
  readonly entity_kind: string; readonly entity_id: string; readonly uri: string; readonly session_id: string
  readonly parent_session_id: string | null; readonly symbol_or_path: string; readonly blob_ref: string | null
  readonly title: string; readonly snippet: string; readonly updated_at: number
}

const normalizeEntityKind = (raw: string): RecallEntityKind =>
  raw === "headline" ? "session_digest" : VALID_ENTITY_KIND_SET.has(raw) ? (raw as RecallEntityKind) : "session_digest"

function safeAll<T>(db: Database, sql: string, ...params: (string | number | null)[]): T[] {
  try { return db.query(sql).all(...params) as T[] } catch { return [] }
}

function toFloat32Vector(raw: Float32Array | readonly number[] | null | undefined): Float32Array | null {
  if (!raw || raw.length === 0) return null
  const vec = raw instanceof Float32Array ? raw : Float32Array.from(raw)
  for (let i = 0; i < vec.length; i += 1) if (!Number.isFinite(vec[i]!)) return null
  return vec
}

function decodeVectorBlob(blob: unknown, expectedDims?: number): Float32Array | null {
  if (!(blob instanceof Uint8Array) || blob.byteLength === 0) return null
  let out: Float32Array
  if (typeof expectedDims === "number" && Number.isFinite(expectedDims) && expectedDims > 0) {
    const dims = Math.floor(expectedDims)
    if (blob.byteLength === dims) {
      out = new Float32Array(dims)
      const view = new DataView(blob.buffer, blob.byteOffset, dims)
      for (let i = 0; i < dims; i += 1) out[i] = view.getInt8(i) / 127
    } else if (blob.byteLength === dims * 4) {
      out = new Float32Array(dims)
      const view = new DataView(blob.buffer, blob.byteOffset, dims * 4)
      for (let i = 0; i < dims; i += 1) out[i] = view.getFloat32(i * 4, true)
    } else {
      return null
    }
  } else {
    if (blob.byteLength % 4 !== 0) return null
    const dims = blob.byteLength / 4
    out = new Float32Array(dims)
    const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength)
    for (let i = 0; i < dims; i += 1) out[i] = view.getFloat32(i * 4, true)
  }
  for (let i = 0; i < out.length; i += 1) if (!Number.isFinite(out[i]!)) return null
  return out
}

function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length === 0 || a.length !== b.length) return 0
  let dot = 0; let normA = 0; let normB = 0
  for (let i = 0; i < a.length; i += 1) {
    const va = a[i]!; const vb = b[i]!
    if (!Number.isFinite(va) || !Number.isFinite(vb)) return 0
    dot += va * vb; normA += va * va; normB += vb * vb
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB)
  if (!(denom > 0) || !Number.isFinite(denom)) return 0
  const sim = dot / denom
  return Number.isFinite(sim) ? sim : 0
}

function extractMatchSnippet(body: string, tokens: readonly string[], maxChars = 180): string {
  const flat = body.replace(/\s+/g, " ").trim()
  if (flat.length <= maxChars) return flat
  const lower = flat.toLowerCase()
  let bestIdx = -1
  for (const tok of tokens) {
    const idx = lower.indexOf(tok)
    if (idx >= 0 && (bestIdx < 0 || idx < bestIdx)) bestIdx = idx
  }
  if (bestIdx <= 32) return cleanExcerpt(flat, maxChars)
  const start = Math.max(0, bestIdx - 48)
  const slice = flat.slice(start, start + maxChars - 2).trim()
  return `${start > 0 ? "…" : ""}${slice}${start + maxChars - 2 < flat.length ? "…" : ""}`
}

const recencyFactor = (updatedAt: number, nowMs: number): number =>
  updatedAt > 0 && nowMs > 0 ? 1 + 0.15 / (1 + Math.max(0, (nowMs - updatedAt) / 86_400_000) / 14) : 1.0

function boundLinesToTokens(lines: readonly string[], maxTokens: number, extraOmitted: boolean) {
  const maxChars = Math.max(1, Math.floor(maxTokens) * 4)
  const kept: string[] = []
  let used = 0; let truncated = extraOmitted
  for (const line of lines) {
    const sep = kept.length === 0 ? 0 : 1
    if (used + sep + line.length <= maxChars) { kept.push(line); used += sep + line.length; continue }
    truncated = true
    const rem = maxChars - used - sep
    if (kept.length === 0) kept.push(maxChars <= 1 ? line.slice(0, maxChars) : `${line.slice(0, maxChars - 1)}…`)
    else if (rem >= 16) kept.push(`${line.slice(0, rem - 1)}…`)
    break
  }
  const markdown = kept.join("\n")
  return { markdown, tokens: estimateTokens(markdown), truncated }
}

function hydrateUrisReadOnly(db: Database, uris: readonly string[], tables: ReadonlySet<string>): Map<string, EntryMetaRow> {
  const result = new Map<string, EntryMetaRow>()
  const unique = [...new Set(uris.filter(Boolean))]
  if (unique.length === 0) return result

  if (tables.has("substrate_fts_entry")) {
    const ph = unique.map(() => "?").join(",")
    for (const r of safeAll<EntryMetaRow>(
      db,
      `SELECT entity_kind, entity_id, uri, session_id, parent_session_id, symbol_or_path, blob_ref, title, snippet, updated_at FROM substrate_fts_entry WHERE uri IN (${ph})`,
      ...unique,
    )) if (!result.has(r.uri)) result.set(r.uri, r)
  }

  const missing = unique.filter((u) => !result.has(u))
  if (missing.length === 0) return result

  if (tables.has("governance_doc")) {
    const ph = missing.map(() => "?").join(",")
    for (const g of safeAll<{ uri: string; id: string; kind: string; rel_path: string; title: string; status: string; updated_at: string }>(
      db, `SELECT uri, id, kind, rel_path, title, status, updated_at FROM governance_doc WHERE uri IN (${ph})`, ...missing,
    )) {
      const ts = Date.parse(g.updated_at)
      result.set(g.uri, {
        entity_kind: "governance_doc", entity_id: g.uri, uri: g.uri, session_id: "", parent_session_id: null,
        symbol_or_path: `${g.id}|${g.rel_path}`, blob_ref: null, title: `${g.id}: ${g.title}`,
        snippet: `[${g.kind}/${g.status}] ${g.title} (${g.rel_path})`, updated_at: Number.isFinite(ts) ? ts : 0,
      })
    }
  }

  const still = missing.filter((u) => !result.has(u))
  if (still.length > 0 && tables.has("trajectory_item")) {
    const ph = still.map(() => "?").join(",")
    for (const t of safeAll<{ item_uri: string; session_id: string; item_kind: string; target_path: string | null; tool_name: string | null; summary: string; payload_blob_sha: string | null; created_at: number }>(
      db, `SELECT item_uri, session_id, item_kind, target_path, tool_name, summary, payload_blob_sha, created_at FROM trajectory_item WHERE item_uri IN (${ph})`, ...still,
    )) {
      result.set(t.item_uri, {
        entity_kind: "trajectory_item", entity_id: t.item_uri, uri: t.item_uri, session_id: t.session_id, parent_session_id: null,
        symbol_or_path: t.target_path || t.tool_name || t.item_kind,
        blob_ref: t.payload_blob_sha ? (t.payload_blob_sha.startsWith("blob:") ? t.payload_blob_sha : `blob:${t.payload_blob_sha}`) : null,
        title: `[${t.item_kind}] ${cleanExcerpt(t.summary, 96)}`, snippet: cleanExcerpt(t.summary, 180), updated_at: t.created_at ?? 0,
      })
    }
  }

  if (tables.has("code_symbol")) {
    for (const u of missing.filter((x) => !result.has(x) && x.startsWith("hm://symbol/"))) {
      const rest = u.slice("hm://symbol/".length); const idx = rest.lastIndexOf("#")
      if (idx <= 0) continue
      const row = safeAll<{ path: string; name: string; qualified_name: string; kind: string; start_line: number; end_line: number; signature: string; blob_sha: string }>(
        db, "SELECT path, name, qualified_name, kind, start_line, end_line, signature, blob_sha FROM code_symbol WHERE path = ? AND (qualified_name = ? OR name = ?) LIMIT 1",
        rest.slice(0, idx), rest.slice(idx + 1), rest.slice(idx + 1),
      )[0]
      if (row) {
        const qn = row.qualified_name || row.name; const anchor = `${row.path}:L${row.start_line}-L${row.end_line}`
        result.set(u, {
          entity_kind: "code_symbol", entity_id: `${row.path}#${qn}@${row.start_line}`, uri: u, session_id: "", parent_session_id: null,
          symbol_or_path: `${anchor} ${qn}`, blob_ref: row.blob_sha ? `blob:${row.blob_sha.replace(/^blob:/, "")}` : null,
          title: `${qn} [${anchor}]`, snippet: cleanExcerpt(`${row.kind} ${row.signature || qn}`, 160), updated_at: 0,
        })
      }
    }
  }
  return result
}

function expandGraphOneHop(db: Database, frontierUris: readonly string[], tables: ReadonlySet<string>) {
  const neighbors = new Map<string, { weight: number; touchedSeeds: Set<string> }>()
  if (frontierUris.length === 0) return neighbors

  const seedSet = new Set(frontierUris)
  const addEdge = (seed: string, neighbor: string, weight: number) => {
    if (!neighbor || neighbor === seed) return
    const cur = neighbors.get(neighbor) ?? { weight: 0, touchedSeeds: new Set<string>() }
    cur.weight += weight; cur.touchedSeeds.add(seed); neighbors.set(neighbor, cur)
  }

  const ph = frontierUris.map(() => "?").join(",")
  for (const edgeTable of ["governance_edge", "provenance_edge"] as const) {
    if (!tables.has(edgeTable)) continue
    for (const r of safeAll<{ src_uri: string; dst_uri: string }>(
      db, `SELECT src_uri, dst_uri FROM ${edgeTable} WHERE src_uri IN (${ph}) OR dst_uri IN (${ph}) LIMIT 48`, ...frontierUris, ...frontierUris,
    )) {
      if (seedSet.has(r.src_uri)) addEdge(r.src_uri, r.dst_uri, 1.0)
      if (seedSet.has(r.dst_uri)) addEdge(r.dst_uri, r.src_uri, 1.0)
    }
  }

  if (tables.has("code_call_edge")) {
    const symByPath = new Map<string, Set<string>>()
    for (const u of frontierUris) {
      if (!u.startsWith("hm://symbol/")) continue
      const rest = u.slice("hm://symbol/".length); const idx = rest.lastIndexOf("#")
      if (idx <= 0) continue
      const p = rest.slice(0, idx); const s = symByPath.get(p) ?? new Set<string>(); s.add(rest.slice(idx + 1)); symByPath.set(p, s)
    }
    if (symByPath.size > 0) {
      const paths = [...symByPath.keys()]; const pPh = paths.map(() => "?").join(",")
      for (const r of safeAll<{ from_path: string; from_symbol: string; to_path: string; to_symbol: string }>(
        db, `SELECT from_path, from_symbol, to_path, to_symbol FROM code_call_edge WHERE from_path IN (${pPh}) OR to_path IN (${pPh}) LIMIT 48`, ...paths, ...paths,
      )) {
        const fromUri = `hm://symbol/${r.from_path}#${r.from_symbol}`; const toUri = `hm://symbol/${r.to_path}#${r.to_symbol}`
        if (symByPath.get(r.from_path)?.has(r.from_symbol)) addEdge(fromUri, toUri, 0.9)
        if (symByPath.get(r.to_path)?.has(r.to_symbol)) addEdge(toUri, fromUri, 0.9)
      }
    }
  }

  const cochangeTable = tables.has("git_cochange") ? "git_cochange" : tables.has("file_cochange") ? "file_cochange" : null
  if (cochangeTable) {
    const pathSeeds = new Map<string, string>()
    for (const u of frontierUris) {
      if (u.startsWith("hm://file/")) pathSeeds.set(u.slice("hm://file/".length), u)
      else if (u.startsWith("hm://symbol/")) { const rest = u.slice("hm://symbol/".length); const idx = rest.lastIndexOf("#"); if (idx > 0) pathSeeds.set(rest.slice(0, idx), u) }
    }
    if (pathSeeds.size > 0) {
      const pList = [...pathSeeds.keys()]; const pPh = pList.map(() => "?").join(",")
      for (const r of safeAll<{ file_a: string; file_b: string; prob_a_given_b: number; prob_b_given_a: number }>(
        db, `SELECT file_a, file_b, prob_a_given_b, prob_b_given_a FROM ${cochangeTable} WHERE file_a IN (${pPh}) OR file_b IN (${pPh}) ORDER BY co_commits DESC LIMIT 32`, ...pList, ...pList,
      )) {
        if (pathSeeds.has(r.file_a)) addEdge(pathSeeds.get(r.file_a)!, `hm://file/${r.file_b}`, Math.max(0.3, r.prob_b_given_a || 0.5))
        if (pathSeeds.has(r.file_b)) addEdge(pathSeeds.get(r.file_b)!, `hm://file/${r.file_a}`, Math.max(0.3, r.prob_a_given_b || 0.5))
      }
    }
  }
  return neighbors
}

export function queryRrfRecall(db: Database | null, options: RrfRecallOptions): RrfRecallResult {
  const t0Ns = Bun.nanoseconds()
  const query = (options.query ?? "").trim()
  const maxTokens = Math.max(1, Math.floor(options.maxTokens ?? 600))
  const limit = Math.max(1, Math.floor(options.limit ?? 8))
  const nowMs = options.nowMs ?? Date.now()
  const explicitSession = (options.sessionId ?? options.sessionID)?.trim() || undefined
  const scope: RecallScope = options.scope ?? (explicitSession ? "session" : "project")
  // Child-targeted recall NEVER collapses to parent/root: scope strictly to the requested sessionId.
  const targetSessionId: string | null = scope === "session" ? (explicitSession ?? options.activeSessionId?.trim() ?? null) : null
  const kindAllowSet = options.entityKinds && options.entityKinds.length > 0 ? new Set<RecallEntityKind>(options.entityKinds) : null

  const emptyResult = (indexed: boolean): RrfRecallResult => {
    const latencyMs = Number(((Bun.nanoseconds() - t0Ns) / 1_000_000).toFixed(3))
    const body = indexed
      ? targetSessionId ? `No matches in session \`${targetSessionId}\` for "${query}".` : `No matches found for "${query}".`
      : `No indexed memory available for "${query}" (cold workspace; run \`substrate sync\`).`
    const bounded = boundLinesToTokens([`## Recall Results · \`0\` hits (2way_degraded, ${latencyMs.toFixed(1)} ms)`, body], maxTokens, false)
    return {
      query, mode: "2way_degraded", degradedCapabilities: [DEGRADED_EMBEDDINGS_OFFLINE_2WAY], scope, targetSessionId,
      indexed, hits: [], matchedCount: 0, markdown: bounded.markdown, tokens: bounded.tokens, maxTokens, truncated: bounded.truncated, latencyMs,
    }
  }

  if (!db) return emptyResult(false)
  const tables = new Set(safeAll<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type IN ('table','view')").map((r) => r.name))
  const hasFts = tables.has("substrate_fts")
  const hasEntryMeta = tables.has("substrate_fts_entry")
  const hasEmbeddings = tables.has("embedding_vector")
  if (!hasFts && !hasEmbeddings) return emptyResult(false)
  // Fail closed when session scope is requested without any non-empty session identifier.
  if (scope === "session" && targetSessionId === null) return emptyResult(true)

  const tokens = tokenizeVibeQuery(query).slice(0, 32)
  const candidates = new Map<string, CandidateRecord>()
  const ensureCandidate = (meta: Omit<CandidateRecord, "rrfScore" | "lanes" | "laneRanks" | "bm25Score" | "cosineScore" | "graphHops">): CandidateRecord => {
    const key = meta.uri || `${meta.entityKind}:${meta.entityId}`
    let rec = candidates.get(key)
    if (!rec) { rec = { ...meta, rrfScore: 0, lanes: new Set<RrfLane>(), laneRanks: {} }; candidates.set(key, rec) }
    else {
      if (!rec.blobRef && meta.blobRef) rec.blobRef = meta.blobRef
      if (!rec.parentSessionId && meta.parentSessionId) rec.parentSessionId = meta.parentSessionId
      if (rec.updatedAt === 0 && meta.updatedAt > 0) rec.updatedAt = meta.updatedAt
    }
    return rec
  }
  const matchesFilters = (sessionId: string | null, entityKind: RecallEntityKind): boolean =>
    (targetSessionId === null || sessionId === targetSessionId) && (kindAllowSet === null || kindAllowSet.has(entityKind))

  const addLaneRank = (rec: CandidateRecord, lane: RrfLane, rankOneBased: number): void => {
    const prev = rec.laneRanks[lane]
    if (prev !== undefined && prev <= rankOneBased) return
    if (prev !== undefined) rec.rrfScore -= 1 / (RRF_K + prev)
    rec.laneRanks[lane] = rankOneBased; rec.lanes.add(lane); rec.rrfScore += 1 / (RRF_K + rankOneBased)
  }

  // Lane 1: Sparse FTS5 BM25
  const ftsQuery = tokens.map((t) => `"${t}"*`).join(" OR ")
  const ftsRankedKeys: string[] = []
  if (hasFts && ftsQuery.length > 0) {
    const ftsConds: string[] = ["substrate_fts MATCH ?"]
    const ftsParams: (string | number | null)[] = [ftsQuery]
    if (targetSessionId !== null) { ftsConds.push("f.session_id = ?"); ftsParams.push(targetSessionId) }
    if (kindAllowSet !== null) {
      const sqlKinds = [...kindAllowSet, ...(kindAllowSet.has("session_digest") ? ["headline"] : [])]
      ftsConds.push(`f.kind IN (${sqlKinds.map(() => "?").join(",")})`)
      ftsParams.push(...sqlKinds)
    }
    const whereClause = ftsConds.join(" AND ")
    const sql = hasEntryMeta
      ? `SELECT f.rowid AS fts_rowid, f.session_id, f.kind, f.symbol_or_path, f.body, bm25(substrate_fts) AS rank,
                e.entity_kind, e.entity_id, e.uri, e.parent_session_id, e.symbol_or_path AS meta_sym, e.blob_ref, e.title, e.snippet, e.updated_at
         FROM substrate_fts f LEFT JOIN substrate_fts_entry e ON e.fts_rowid = f.rowid
         WHERE ${whereClause} ORDER BY rank ASC LIMIT 64`
      : `SELECT f.rowid AS fts_rowid, f.session_id, f.kind, f.symbol_or_path, f.body, bm25(substrate_fts) AS rank
         FROM substrate_fts f WHERE ${whereClause} ORDER BY rank ASC LIMIT 64`
    const rows = safeAll<{
      fts_rowid: number; session_id: string; kind: string; symbol_or_path: string; body: string; rank: number
      entity_kind?: string | null; entity_id?: string | null; uri?: string | null; parent_session_id?: string | null
      meta_sym?: string | null; blob_ref?: string | null; title?: string | null; snippet?: string | null; updated_at?: number | null
    }>(db, sql, ...ftsParams)

    const scoredFts = rows
      .map((r) => {
        const entityKind = normalizeEntityKind(r.entity_kind || r.kind)
        const sessionId = r.session_id?.trim() ? r.session_id.trim() : null
        if (!matchesFilters(sessionId, entityKind)) return null
        const hay = `${r.symbol_or_path} ${r.body}`.toLowerCase()
        let matchedToks = 0
        for (const tok of tokens) {
          const stem = tok.length >= 5 ? tok.slice(0, tok.length - 2) : tok
          if (hay.includes(tok) || (stem.length >= 3 && hay.includes(stem))) matchedToks += 1
        }
        const entityId = r.entity_id || `${r.kind}:${r.fts_rowid}`
        return {
          entityKind, entityId, uri: r.uri || (sessionId ? `hm://${entityKind}/${sessionId}/${entityId}` : `hm://${entityKind}/${entityId}`),
          sessionId, parentSessionId: r.parent_session_id ?? null, symbolOrPath: r.meta_sym || r.symbol_or_path.slice(0, 120),
          blobRef: r.blob_ref ?? BLOB_REF_RE.exec(r.symbol_or_path)?.[0] ?? null,
          title: r.title || cleanExcerpt(r.body || r.symbol_or_path || entityId, 96),
          snippet: extractMatchSnippet(r.body || r.snippet || "", tokens, 180), updatedAt: r.updated_at ?? 0, matchedToks, bm25: r.rank,
        }
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => b.matchedToks - a.matchedToks || a.bm25 - b.bm25)

    let ftsRank = 0
    const seenFts = new Set<string>()
    for (const item of scoredFts) {
      if (seenFts.has(item.uri)) continue
      seenFts.add(item.uri)
      const rec = ensureCandidate(item)
      rec.bm25Score = Number(Math.abs(item.bm25).toFixed(4))
      addLaneRank(rec, "fts5", ++ftsRank)
      ftsRankedKeys.push(rec.uri)
    }
  }

  // Lane 2: Dense Vector Cosine (offline degrades cleanly to 2-way RRF)
  let vectorActive = false
  let queryVec: Float32Array | null = null
  if (!options.offline) {
    if (options.queryVector !== undefined) queryVec = toFloat32Vector(options.queryVector)
    else if (options.embedder) try { queryVec = toFloat32Vector(options.embedder(query)) } catch { queryVec = null }
  }
  const vectorSeedUris: string[] = []
  if (queryVec && hasEmbeddings) {
    const vecRows = options.embeddingModelId
      ? safeAll<{ uri: string; dims: number; vec_blob: unknown; updated_at: number }>(db, "SELECT uri, dims, vec_blob, updated_at FROM embedding_vector WHERE model_id = ?", options.embeddingModelId)
      : safeAll<{ uri: string; dims: number; vec_blob: unknown; updated_at: number }>(db, "SELECT uri, dims, vec_blob, updated_at FROM embedding_vector")

    let compatible = 0
    const scoredVec: Array<{ uri: string; cos: number; updatedAt: number }> = []
    for (const row of vecRows) {
      const dec = decodeVectorBlob(row.vec_blob, row.dims)
      if (!dec || dec.length !== queryVec.length) continue
      compatible += 1
      const cos = cosineSimilarity(queryVec, dec)
      if (cos > 0.05) scoredVec.push({ uri: row.uri, cos, updatedAt: row.updated_at ?? 0 })
    }
    if (compatible > 0) {
      vectorActive = true
      scoredVec.sort((a, b) => b.cos - a.cos || a.uri.localeCompare(b.uri))
      const want = Math.max(24, limit * 4)
      const needsFilter = targetSessionId !== null || kindAllowSet !== null
      const batchSize = needsFilter ? 48 : want
      let vecRank = 0
      for (let offset = 0; offset < scoredVec.length && vecRank < want; offset += batchSize) {
        const batch = scoredVec.slice(offset, offset + batchSize)
        const hydrated = hydrateUrisReadOnly(db, batch.map((v) => v.uri), tables)
        for (const v of batch) {
          if (vecRank >= want) break
          const meta = hydrated.get(v.uri)
          const entityKind = normalizeEntityKind(meta?.entity_kind ?? (v.uri.startsWith("hm://symbol/") ? "code_symbol" : v.uri.startsWith("hm://kb/") ? "kb_error_pattern" : "governance_doc"))
          const sessionId = meta?.session_id?.trim() ? meta.session_id.trim() : null
          if (!matchesFilters(sessionId, entityKind)) continue
          const rec = ensureCandidate({
            entityKind, entityId: meta?.entity_id ?? v.uri, uri: v.uri, sessionId, parentSessionId: meta?.parent_session_id ?? null,
            title: meta?.title ?? v.uri, snippet: meta?.snippet ?? v.uri, symbolOrPath: meta?.symbol_or_path ?? v.uri,
            blobRef: meta?.blob_ref ?? null, updatedAt: meta?.updated_at ?? v.updatedAt,
          })
          rec.cosineScore = Number(v.cos.toFixed(6))
          addLaneRank(rec, "vector", ++vecRank)
          vectorSeedUris.push(rec.uri)
        }
        if (!needsFilter) break
      }
    }
  }

  // Lane 3: 1-2 Hop Graph Expansion & Recency Prior
  const seedUris = [...new Set([...ftsRankedKeys.slice(0, 8), ...vectorSeedUris.slice(0, 6)])]
  if (seedUris.length > 0) {
    const hop1 = expandGraphOneHop(db, seedUris, tables)
    const hop1Uris = [...hop1.keys()].filter((u) => !seedUris.includes(u)).slice(0, 24)
    const hop2 = hop1Uris.length > 0 ? expandGraphOneHop(db, hop1Uris, tables) : new Map<string, { weight: number; touchedSeeds: Set<string> }>()

    const graphScore = new Map<string, { score: number; hops: number }>()
    const seedDeg = new Map<string, number>()
    for (const edge of hop1.values()) for (const s of edge.touchedSeeds) seedDeg.set(s, (seedDeg.get(s) ?? 0) + 1)
    for (const [sUri, deg] of seedDeg.entries()) graphScore.set(sUri, { score: 0.9 * deg, hops: 1 })
    for (const [u, info] of hop1.entries()) graphScore.set(u, { score: (graphScore.get(u)?.score ?? 0) + info.weight, hops: 1 })
    for (const [u, info] of hop2.entries()) if (!graphScore.has(u)) graphScore.set(u, { score: info.weight * 0.5, hops: 2 })

    const graphUris = [...graphScore.keys()]
    const hydratedGraph = hydrateUrisReadOnly(db, graphUris, tables)
    const rankedGraph = graphUris
      .map((u) => {
        const g = graphScore.get(u)!; const existing = candidates.get(u); const meta = hydratedGraph.get(u)
        return { uri: u, meta, existing, hops: g.hops, score: g.score * recencyFactor(existing?.updatedAt ?? meta?.updated_at ?? 0, nowMs) }
      })
      .sort((a, b) => b.score - a.score || a.hops - b.hops || a.uri.localeCompare(b.uri))

    let gRank = 0
    for (const item of rankedGraph) {
      if (!item.meta && !item.existing) continue
      const entityKind = item.existing?.entityKind ?? normalizeEntityKind(item.meta!.entity_kind)
      const sessionId = item.existing ? item.existing.sessionId : (item.meta!.session_id?.trim() ? item.meta!.session_id.trim() : null)
      if (!matchesFilters(sessionId, entityKind)) continue
      const rec = item.existing ?? ensureCandidate({
        entityKind, entityId: item.meta!.entity_id, uri: item.uri, sessionId, parentSessionId: item.meta!.parent_session_id,
        title: item.meta!.title, snippet: item.meta!.snippet, symbolOrPath: item.meta!.symbol_or_path, blobRef: item.meta!.blob_ref, updatedAt: item.meta!.updated_at,
      })
      if (rec.graphHops === undefined || item.hops < rec.graphHops) rec.graphHops = item.hops
      addLaneRank(rec, "graph", ++gRank)
    }
  }

  const mode: RrfRecallMode = vectorActive ? "3way_rrf" : "2way_degraded"
  const degradedCapabilities: readonly string[] = vectorActive ? [] : [DEGRADED_EMBEDDINGS_OFFLINE_2WAY]
  const activeSession = options.activeSessionId?.trim() || null
  const ordered = [...candidates.values()].sort((a, b) => {
    if (b.rrfScore !== a.rrfScore) return b.rrfScore - a.rrfScore
    if (b.lanes.size !== a.lanes.size) return b.lanes.size - a.lanes.size
    if (activeSession) {
      const diff = (b.sessionId === activeSession ? 1 : 0) - (a.sessionId === activeSession ? 1 : 0)
      if (diff !== 0) return diff
    }
    return b.updatedAt !== a.updatedAt ? b.updatedAt - a.updatedAt : a.uri.localeCompare(b.uri)
  })

  const topHits: RrfRecallHit[] = ordered.slice(0, limit).map((c) => ({
    entityKind: c.entityKind, entityId: c.entityId, uri: c.uri, sessionId: c.sessionId, parentSessionId: c.parentSessionId,
    title: c.title, snippet: c.snippet, symbolOrPath: c.symbolOrPath, blobRef: c.blobRef, rrfScore: Number(c.rrfScore.toFixed(6)),
    lanes: (["fts5", "vector", "graph"] as const).filter((l) => c.lanes.has(l)), laneRanks: { ...c.laneRanks },
    ...(c.bm25Score !== undefined ? { bm25Score: c.bm25Score } : {}),
    ...(c.cosineScore !== undefined ? { cosineScore: c.cosineScore } : {}),
    ...(c.graphHops !== undefined ? { graphHops: c.graphHops } : {}),
    ...(c.updatedAt > 0 ? { updatedAt: c.updatedAt } : {}),
  }))

  const latencyMs = Number(((Bun.nanoseconds() - t0Ns) / 1_000_000).toFixed(3))
  const scopeTag = targetSessionId ? ` · session \`${targetSessionId}\`` : ""
  const degTag = degradedCapabilities.length > 0 ? ` · degraded=\`${degradedCapabilities.join(",")}\`` : ""
  const mdLines = [
    `## Recall Results · \`${topHits.length}\` hits (${mode}, ${latencyMs.toFixed(1)} ms${scopeTag}${degTag})`,
    ...(topHits.length > 0
      ? topHits.map((h) => `- **[${h.entityKind}]** ${cleanExcerpt(h.title, 72)} (rrf=${h.rrfScore.toFixed(4)} lanes=[${h.lanes.join("+")}]${h.sessionId ? ` session=\`${h.sessionId}\`` : ""}${h.blobRef ? ` blob=\`${h.blobRef.slice(0, 17)}\`` : ""}) — ${cleanExcerpt(h.snippet, 120)}`)
      : [targetSessionId ? `No matches in session \`${targetSessionId}\` for "${query}".` : `No matches found for "${query}".`]),
  ]
  const bounded = boundLinesToTokens(mdLines, maxTokens, ordered.length > topHits.length)
  return {
    query, mode, degradedCapabilities, scope, targetSessionId, indexed: true,
    hits: topHits, matchedCount: topHits.length, markdown: bounded.markdown,
    tokens: bounded.tokens, maxTokens, truncated: bounded.truncated, latencyMs,
  }
}
