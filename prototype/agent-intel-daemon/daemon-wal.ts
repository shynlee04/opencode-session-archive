// PROTOTYPE: evidential spike — not production code

import { Database } from "bun:sqlite"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

export const HOMEBREW_SQLITE_DYLIB = "/opt/homebrew/opt/sqlite/lib/libsqlite3.dylib"
export const RRF_K = 60

export interface CustomSqliteProbeResult {
  readonly dylibExists: boolean
  readonly customProbeSucceeded: boolean
  readonly customSqliteVersion: string | null
  readonly fallbackSqliteVersion: string
  readonly error?: string
}

export interface RrfHit {
  readonly id: string
  readonly title: string
  readonly score: number
  readonly channels: readonly ("fts5" | "vector" | "graph")[]
}

export interface RrfQueryResult {
  readonly mode: "3-way-rrf" | "2-way-offline-degraded"
  readonly degradedCapabilities: readonly string[]
  readonly hits: readonly RrfHit[]
  readonly durationMs: number
}

export interface DaemonWalStressReport {
  readonly customSqliteProbe: CustomSqliteProbeResult
  readonly writerBatchesCommitted: number
  readonly concurrentReadsExecuted: number
  readonly sqliteBusyErrors: number
  readonly p95ReadLatencyMs: number
  readonly maxReadLatencyMs: number
  readonly threeWayTopHitId: string | null
  readonly twoWayOfflineTopHitId: string | null
  readonly offlineDegradedFlag: boolean
}

export function probeCustomSqliteInChildProcess(dylibPath = HOMEBREW_SQLITE_DYLIB): CustomSqliteProbeResult {
  const builtinDb = new Database(":memory:")
  const fallbackSqliteVersion = (builtinDb.query("SELECT sqlite_version() AS v").get() as { v: string }).v
  builtinDb.close()

  const dylibExists = existsSync(dylibPath)
  if (!dylibExists) {
    return {
      dylibExists: false,
      customProbeSucceeded: false,
      customSqliteVersion: null,
      fallbackSqliteVersion,
      error: `dylib not found at ${dylibPath}`,
    }
  }

  const script = `
    import { Database } from "bun:sqlite";
    Database.setCustomSQLite(${JSON.stringify(dylibPath)});
    const db = new Database(":memory:");
    const row = db.query("SELECT sqlite_version() AS v").get();
    db.close();
    console.log(JSON.stringify({ ok: true, version: row.v }));
  `
  const proc = Bun.spawnSync(["bun", "-e", script], { stdout: "pipe", stderr: "pipe" })
  if (proc.exitCode !== 0) {
    return {
      dylibExists: true,
      customProbeSucceeded: false,
      customSqliteVersion: null,
      fallbackSqliteVersion,
      error: new TextDecoder().decode(proc.stderr).trim() || `exit ${proc.exitCode}`,
    }
  }
  try {
    const out = JSON.parse(new TextDecoder().decode(proc.stdout).trim()) as { ok: boolean; version: string }
    return {
      dylibExists: true,
      customProbeSucceeded: Boolean(out.ok),
      customSqliteVersion: out.version,
      fallbackSqliteVersion,
    }
  } catch (err) {
    return {
      dylibExists: true,
      customProbeSucceeded: false,
      customSqliteVersion: null,
      fallbackSqliteVersion,
      error: String(err),
    }
  }
}

export function deterministicEmbedding(text: string, dims = 32): Float32Array {
  const vec = new Float32Array(dims)
  const tokens = text.toLowerCase().match(/[a-z0-9_]+/g) ?? []
  for (const tok of tokens) {
    let h = 2166136261
    for (let i = 0; i < tok.length; i++) {
      h ^= tok.charCodeAt(i)
      h = Math.imul(h, 16777619)
    }
    const idx = Math.abs(h) % dims
    vec[idx] += 1
  }
  let norm = 0
  for (let i = 0; i < dims; i++) norm += vec[i] * vec[i]
  norm = Math.sqrt(norm)
  if (norm > 0) {
    for (let i = 0; i < dims; i++) vec[i] /= norm
  }
  return vec
}

function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length)
  let dot = 0
  for (let i = 0; i < len; i++) dot += a[i] * b[i]
  return dot
}

function toBlob(vec: Float32Array): Uint8Array {
  return new Uint8Array(vec.buffer, vec.byteOffset, vec.byteLength)
}

function fromBlob(bytes: Uint8Array): Float32Array {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return new Float32Array(copy.buffer)
}

function initWalDaemonDb(dbPath: string): Database {
  const db = new Database(dbPath)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE memory_item (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      embedding BLOB NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE VIRTUAL TABLE memory_fts USING fts5(id UNINDEXED, title, body);
    CREATE TABLE memory_edge (
      src_id TEXT NOT NULL,
      dst_id TEXT NOT NULL,
      weight REAL NOT NULL,
      PRIMARY KEY (src_id, dst_id)
    );
  `)
  return db
}

function seedDaemonItems(db: Database): void {
  const items = [
    { id: "doc_steward_hook", title: "Steward hook collision fix", body: "Scope context hook away from devin-native and antigravity-native to preserve NATIVE_CONSUMED_KEY." },
    { id: "doc_session_part", title: "OpenCode v2.4 session_part ingestion", body: "Join session_part ordered by ordinal when session_message content array is empty." },
    { id: "doc_cache_prefix", title: "Prompt cache prefix preservation", body: "Never unshift event.system[0]; push dynamic L2 onboarding via instructions.entry.put." },
    { id: "doc_closeout_gate", title: "DEC-05 closeout receipt verification", body: "Reject closeout if worktree_tree_sha differs from live tree or test hashes tampered." },
    { id: "doc_acp_registry", title: "ACP Registry vs Steward dialect boundary", body: "Use agentclientprotocol/registry for discovery and sha256; keep WireDialect for vendor operands." },
  ]
  const insItem = db.query("INSERT INTO memory_item VALUES (?, ?, ?, ?, ?)")
  const insFts = db.query("INSERT INTO memory_fts VALUES (?, ?, ?)")
  const insEdge = db.query("INSERT INTO memory_edge VALUES (?, ?, ?)")
  const now = Date.now()
  const tx = db.transaction(() => {
    for (const it of items) {
      const vec = deterministicEmbedding(`${it.title} ${it.body}`)
      insItem.run(it.id, it.title, it.body, toBlob(vec), now)
      insFts.run(it.id, it.title, it.body)
    }
    insEdge.run("doc_steward_hook", "doc_cache_prefix", 0.9)
    insEdge.run("doc_cache_prefix", "doc_steward_hook", 0.9)
    insEdge.run("doc_session_part", "doc_acp_registry", 0.8)
  })
  tx()
}

export function queryRrfReadOnly(
  dbPath: string,
  queryText: string,
  options?: { readonly offline?: boolean; readonly limit?: number },
): RrfQueryResult {
  const t0 = performance.now()
  const offline = Boolean(options?.offline)
  const limit = options?.limit ?? 5
  const ro = new Database(dbPath, { readonly: true })
  try {
    ro.exec("PRAGMA busy_timeout = 5000;")
    const ftsQuery = queryText
      .toLowerCase()
      .match(/[a-z0-9_]+/g)
      ?.slice(0, 6)
      .join(" OR ") ?? ""
    const ftsRows = ftsQuery
      ? (ro
          .query("SELECT id, title FROM memory_fts WHERE memory_fts MATCH ? ORDER BY bm25(memory_fts) LIMIT 12")
          .all(ftsQuery) as Array<{ id: string; title: string }>)
      : []

    const scores = new Map<string, { title: string; score: number; channels: Set<"fts5" | "vector" | "graph"> }>()
    const addRank = (id: string, title: string, rankZeroBased: number, channel: "fts5" | "vector" | "graph") => {
      let cur = scores.get(id)
      if (!cur) {
        cur = { title, score: 0, channels: new Set() }
        scores.set(id, cur)
      }
      cur.score += 1 / (RRF_K + rankZeroBased + 1)
      cur.channels.add(channel)
    }

    ftsRows.forEach((r, idx) => addRank(r.id, r.title, idx, "fts5"))

    if (!offline) {
      const qVec = deterministicEmbedding(queryText)
      const allVecRows = ro.query("SELECT id, title, embedding FROM memory_item").all() as Array<{
        id: string
        title: string
        embedding: Uint8Array
      }>
      const vecRanked = allVecRows
        .map((r) => ({ id: r.id, title: r.title, sim: cosineSimilarity(qVec, fromBlob(r.embedding)) }))
        .sort((a, b) => b.sim - a.sim)
        .slice(0, 12)
      vecRanked.forEach((r, idx) => addRank(r.id, r.title, idx, "vector"))
    }

    // 1-hop graph expansion from top FTS seeds
    const seedIds = ftsRows.slice(0, 3).map((r) => r.id)
    if (seedIds.length > 0) {
      const placeholders = seedIds.map(() => "?").join(",")
      const neighbors = ro
        .query(
          `SELECT e.dst_id AS id, m.title AS title, MAX(e.weight) AS w
           FROM memory_edge e
           JOIN memory_item m ON m.id = e.dst_id
           WHERE e.src_id IN (${placeholders})
           GROUP BY e.dst_id
           ORDER BY w DESC
           LIMIT 8`,
        )
        .all(...seedIds) as Array<{ id: string; title: string; w: number }>
      neighbors.forEach((n, idx) => addRank(n.id, n.title, idx, "graph"))
    }

    const hits: RrfHit[] = [...scores.entries()]
      .map(([id, v]) => ({ id, title: v.title, score: Number(v.score.toFixed(6)), channels: [...v.channels] }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)

    return {
      mode: offline ? "2-way-offline-degraded" : "3-way-rrf",
      degradedCapabilities: offline ? ["vector_embedder_offline"] : [],
      hits,
      durationMs: Number((performance.now() - t0).toFixed(3)),
    }
  } finally {
    ro.close()
  }
}

export async function runDaemonWalStress(): Promise<DaemonWalStressReport> {
  const customSqliteProbe = probeCustomSqliteInChildProcess()
  const tempDir = mkdtempSync(path.join(tmpdir(), "substrate-proto-wal-"))
  const dbPath = path.join(tempDir, "daemon-wal.sqlite")

  try {
    const writerDb = initWalDaemonDb(dbPath)
    seedDaemonItems(writerDb)

    let sqliteBusyErrors = 0
    let writerBatchesCommitted = 0
    let stopWriter = false

    // Single-writer EffectWorker outbox loop
    const insItem = writerDb.query("INSERT OR REPLACE INTO memory_item VALUES (?, ?, ?, ?, ?)")
    const insFts = writerDb.query("INSERT OR REPLACE INTO memory_fts VALUES (?, ?, ?)")
    const writerLoop = (async () => {
      let batch = 0
      while (!stopWriter && batch < 20) {
        batch++
        const tx = writerDb.transaction(() => {
          for (let j = 0; j < 3; j++) {
            const id = `outbox_${batch}_${j}`
            const title = `Outbox update ${batch}-${j}`
            const body = `Incremental WAL ingestion turn ${batch} steward hook cache`
            insItem.run(id, title, body, toBlob(deterministicEmbedding(`${title} ${body}`)), Date.now())
            insFts.run(id, title, body)
          }
        })
        try {
          tx()
          writerBatchesCommitted++
        } catch (err: unknown) {
          if (String(err).includes("SQLITE_BUSY")) sqliteBusyErrors++
          else throw err
        }
        await Bun.sleep(1)
      }
    })()

    const latencies: number[] = []
    let threeWayTopHitId: string | null = null
    let twoWayOfflineTopHitId: string | null = null
    let offlineDegradedFlag = false

    // 50 concurrent { readonly: true } RRF queries alongside active single-writer WAL loop
    const readTasks = Array.from({ length: 50 }, (_, idx) =>
      Promise.resolve().then(async () => {
        if (idx % 5 === 0) await Bun.sleep(0)
        const offline = idx % 10 === 9
        try {
          const res = queryRrfReadOnly(dbPath, "Steward hook collision NATIVE_CONSUMED_KEY cache", { offline })
          latencies.push(res.durationMs)
          if (!offline && threeWayTopHitId === null) threeWayTopHitId = res.hits[0]?.id ?? null
          if (offline && twoWayOfflineTopHitId === null) {
            twoWayOfflineTopHitId = res.hits[0]?.id ?? null
            offlineDegradedFlag = res.degradedCapabilities.includes("vector_embedder_offline")
          }
        } catch (err: unknown) {
          if (String(err).includes("SQLITE_BUSY")) sqliteBusyErrors++
          else throw err
        }
      }),
    )

    await Promise.all(readTasks)
    stopWriter = true
    await writerLoop
    writerDb.close()

    const sorted = [...latencies].sort((a, b) => a - b)
    const p95Idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)
    return {
      customSqliteProbe,
      writerBatchesCommitted,
      concurrentReadsExecuted: latencies.length,
      sqliteBusyErrors,
      p95ReadLatencyMs: sorted[p95Idx] ?? 0,
      maxReadLatencyMs: sorted[sorted.length - 1] ?? 0,
      threeWayTopHitId,
      twoWayOfflineTopHitId,
      offlineDegradedFlag,
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
}
