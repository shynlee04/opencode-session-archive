import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"
import { Database } from "bun:sqlite"
import { createDaemonMcpHandler } from "../src/daemon/mcp.ts"
import { encodeFloat32Vector } from "../src/daemon/native-engines.ts"
import { initSyncDatabase, openReadOnlyIndexDatabase } from "../src/honeycomb/schema-ddl.ts"
import { estimateTokens, sha256Hex } from "../src/archive/primitives.ts"
import { createBackgroundWorker } from "../src/opencode/background-worker.ts"
import { registerSubstrateTools, ValidationError } from "../src/opencode/tool-router.ts"
import { BlobStore, WorkingSetValve, resolveBlob } from "../src/viewports/index.ts"
import type { Plugin } from "@opencode/plugin"
import {
  ensureSemanticDigestSchema,
  materializeSemanticDigests,
  syncIncrementalFtsIndex,
} from "../src/viewports/digest-incremental.ts"
import { resolvePromptBlob } from "../src/viewports/digest-vibe.ts"
import {
  DEGRADED_EMBEDDINGS_OFFLINE_2WAY,
  RRF_K,
  queryRrfRecall,
} from "../src/viewports/rrf-recall.ts"
import { makeTmpDir } from "./helpers.ts"

const REPO_ROOT = path.resolve(import.meta.dir, "..")

function unitVec(values: readonly number[]): Float32Array {
  const arr = Float32Array.from(values)
  let sumSq = 0
  for (let i = 0; i < arr.length; i += 1) sumSq += arr[i]! * arr[i]!
  const norm = Math.sqrt(sumSq)
  if (norm > 0) {
    for (let i = 0; i < arr.length; i += 1) arr[i] = arr[i]! / norm
  }
  return arr
}

function seedBaseSessions(db: Database, archiveDir: string): void {
  const insertSession = db.query(`
    INSERT INTO session (
      id, root_id, project_id, parent_id, depth, lane_kind, lane_path,
      title, agent, harness, outcome, message_count, transcript_path, t_created, t_updated
    ) VALUES (?, ?, 'proj_ctl5', ?, ?, ?, '', ?, ?, ?, 'succeeded', 6, ?, ?, ?)
  `)

  insertSession.run(
    "ses_root_main",
    "ses_root_main",
    null,
    0,
    "root",
    "Control Plane Auth Coordination",
    "orchestrator",
    "opencode",
    "sessions/ses_root_main/ses_root_main.jsonl",
    1_700_000_000_000,
    1_700_000_050_000,
  )
  insertSession.run(
    "ses_child_audit",
    "ses_root_main",
    "ses_root_main",
    1,
    "subagent",
    "Child Lock Contention Audit",
    "reviewer",
    "devin",
    "sessions/ses_root_main/subagents/ses_child_audit/ses_child_audit.jsonl",
    1_700_000_010_000,
    1_700_000_060_000,
  )
  insertSession.run(
    "ses_root_other",
    "ses_root_other",
    null,
    0,
    "root",
    "Billing Invoice Pipeline",
    "executor",
    "opencode",
    "sessions/ses_root_other/ses_root_other.jsonl",
    1_700_000_005_000,
    1_700_000_020_000,
  )

  const rootDir = path.join(archiveDir, "sessions", "ses_root_main")
  mkdirSync(rootDir, { recursive: true })
  writeFileSync(
    path.join(rootDir, "ses_root_main.jsonl"),
    [
      JSON.stringify({ kind: "session", id: "ses_root_main" }),
      JSON.stringify({
        id: "m_root_1",
        kind: "user",
        t: 1_700_000_001_000,
        raw_ref: { session_id: "ses_root_main", message_id: "m_root_1", seq: 1 },
        text: "Coordinate control plane release checklist and dispatch worker audit",
      }),
    ].join("\n"),
    "utf8",
  )

  const childDir = path.join(archiveDir, "sessions", "ses_root_main", "subagents", "ses_child_audit")
  mkdirSync(childDir, { recursive: true })
  writeFileSync(
    path.join(childDir, "ses_child_audit.jsonl"),
    [
      JSON.stringify({ kind: "session", id: "ses_child_audit" }),
      JSON.stringify({
        id: "m_child_1",
        kind: "user",
        t: 1_700_000_011_000,
        raw_ref: { session_id: "ses_child_audit", message_id: "m_child_1", seq: 1 },
        text: "Inspect child branch WAL contention and outbox lease recovery",
      }),
    ].join("\n"),
    "utf8",
  )

  const otherDir = path.join(archiveDir, "sessions", "ses_root_other")
  mkdirSync(otherDir, { recursive: true })
  writeFileSync(
    path.join(otherDir, "ses_root_other.jsonl"),
    [
      JSON.stringify({ kind: "session", id: "ses_root_other" }),
      JSON.stringify({
        id: "m_other_1",
        kind: "user",
        t: 1_700_000_006_000,
        raw_ref: { session_id: "ses_root_other", message_id: "m_other_1", seq: 1 },
        text: "Reconcile quarterly billing invoice totals and tax ledger",
      }),
    ].join("\n"),
    "utf8",
  )
}

describe("CTL5-02: Incremental FTS5 indexing (zero DELETE rebuilds, zero legacy bug regexes)", () => {
  test("1. zero unscoped DELETE rebuilds and zero legacy hardcoded bug-string regexes in digest-incremental.ts; incremental re-index preserves unchanged FTS rowids", () => {
    const src = readFileSync(path.join(REPO_ROOT, "src/viewports/digest-incremental.ts"), "utf8")
    // No unscoped DELETE FROM FTS or digest/pivot tables
    expect(src).not.toMatch(/DELETE\s+FROM\s+substrate_fts\s*(?:["'`;]|$)/i)
    expect(src).not.toMatch(/DELETE\s+FROM\s+session_semantic_digest\s*(?:["'`;]|$)/i)
    expect(src).not.toMatch(/DELETE\s+FROM\s+intent_pivot\s*(?:["'`;]|$)/i)
    expect(src).not.toMatch(/DELETE\s+FROM\s+session_digest_fts\s*(?:["'`;]|$)/i)
    expect(src).not.toMatch(/DELETE\s+FROM\s+intent_pivot_fts\s*(?:["'`;]|$)/i)
    // Legacy hardcoded bug-string extractors retired
    expect(src).not.toContain("0 tool parts in range")
    expect(src).not.toContain("53 tool parts in range")
    expect(src).not.toContain("311570")
    expect(src).not.toContain("44-step")
    expect(src).not.toContain("Specify action and sessionID")
    expect(src).not.toContain("15-skill")

    const tmpDir = makeTmpDir()
    const archiveDir = path.join(tmpDir, ".session-archive")
    const sqlitePath = path.join(archiveDir, "index.sqlite")
    const db = initSyncDatabase(sqlitePath)
    try {
      ensureSemanticDigestSchema(db)
      seedBaseSessions(db, archiveDir)

      const first = syncIncrementalFtsIndex(db, { archiveDir, canonicalRoot: tmpDir })
      expect(first.ftsInserted).toBeGreaterThan(0)
      expect(first.ftsDeleted).toBe(0)

      const rowidsAfterFirst = db
        .query("SELECT rowid, session_id, kind FROM substrate_fts ORDER BY rowid ASC")
        .all() as Array<{ rowid: number; session_id: string; kind: string }>
      expect(rowidsAfterFirst.length).toBeGreaterThan(0)

      // Second run with zero mutations: 0 deletes, 0 inserts, 0 updates, identical rowids!
      const second = syncIncrementalFtsIndex(db, { archiveDir, canonicalRoot: tmpDir })
      expect(second.ftsInserted).toBe(0)
      expect(second.ftsUpdated).toBe(0)
      expect(second.ftsDeleted).toBe(0)
      expect(second.skippedUnchanged).toBeGreaterThan(0)

      const rowidsAfterSecond = db
        .query("SELECT rowid, session_id, kind FROM substrate_fts ORDER BY rowid ASC")
        .all() as Array<{ rowid: number; session_id: string; kind: string }>
      expect(rowidsAfterSecond).toEqual(rowidsAfterFirst)

      // Modify ONLY ses_root_other -> ses_root_main and ses_child_audit rowids MUST stay untouched!
      const mainRowidsBefore = rowidsAfterSecond.filter((r) => r.session_id === "ses_root_main").map((r) => r.rowid)
      const childRowidsBefore = rowidsAfterSecond.filter((r) => r.session_id === "ses_child_audit").map((r) => r.rowid)

      db.query("UPDATE session SET title = ?, t_updated = ? WHERE id = ?").run(
        "Billing Invoice Pipeline v2 Updated",
        1_700_000_099_000,
        "ses_root_other",
      )
      const third = syncIncrementalFtsIndex(db, { archiveDir, canonicalRoot: tmpDir })
      expect(third.ftsUpdated + third.ftsInserted).toBeGreaterThan(0)
      expect(third.skippedUnchanged).toBeGreaterThan(0)

      const rowidsAfterThird = db
        .query("SELECT rowid, session_id, kind FROM substrate_fts ORDER BY rowid ASC")
        .all() as Array<{ rowid: number; session_id: string; kind: string }>
      expect(rowidsAfterThird.filter((r) => r.session_id === "ses_root_main").map((r) => r.rowid)).toEqual(mainRowidsBefore)
      expect(rowidsAfterThird.filter((r) => r.session_id === "ses_child_audit").map((r) => r.rowid)).toEqual(childRowidsBefore)
    } finally {
      db.close()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("2. query matching ONLY a buried delegation_turn.response_blob succeeds in 1 recall call + 1 hard-capped resolve call (WF-SUB-10 2-call invariant)", () => {
    const tmpDir = makeTmpDir()
    const archiveDir = path.join(tmpDir, ".session-archive")
    const sqlitePath = path.join(archiveDir, "index.sqlite")
    const db = initSyncDatabase(sqlitePath)
    try {
      ensureSemanticDigestSchema(db)
      seedBaseSessions(db, archiveDir)

      const reportLines = Array.from({ length: 80 }, (_, idx) =>
        idx === 52
          ? "FINDING-52: ZephyrQuorumLock experienced starvation inside drainOutboxLoop during reconnect burst."
          : `Line ${idx + 1}: routine verification note for worker step ${idx + 1} with baseline telemetry.`,
      )
      const fullDelegateReport = reportLines.join("\n")
      const blobSha = sha256Hex(fullDelegateReport)
      const blobDir = path.join(archiveDir, "blobs")
      mkdirSync(blobDir, { recursive: true })
      writeFileSync(path.join(blobDir, `${blobSha}.txt`), fullDelegateReport, "utf8")

      db.query(`
        INSERT INTO delegation_turn (
          parent_session_id, call_id, turn_index, child_session_id, mode, harness,
          agent, model, foreign_session_id, start_seq, end_seq, start_message_id, end_message_id,
          reported_outcome, verified_outcome, blocker_summary, tool_error_count, tool_completed_count,
          text_char_count, prompt_blob, response_blob, source_origin
        ) VALUES (
          'ses_root_main', 'call_del_52', 0, 'ses_child_audit', 'spawn', 'devin',
          'reviewer', 'sonnet', 'for_del_52', 1, 5, 'mc1', 'mc5',
          'succeeded', 'clean', null, 0, 4, ?, null, ?, 'host_db'
        )
      `).run(fullDelegateReport.length, `blob:${blobSha}`)

      syncIncrementalFtsIndex(db, { archiveDir, canonicalRoot: tmpDir })

      // Call 1: 1 recall call locates the buried response_blob body
      const roDb = openReadOnlyIndexDatabase(sqlitePath)
      try {
        const recallRes = queryRrfRecall(roDb, {
          query: "ZephyrQuorumLock drainOutboxLoop starvation",
          limit: 5,
          maxTokens: 600,
        })
        expect(recallRes.hits.length).toBeGreaterThanOrEqual(1)
        const top = recallRes.hits[0]!
        expect(top.entityKind).toBe("delegation_turn")
        expect(top.sessionId).toBe("ses_child_audit")
        expect(top.parentSessionId).toBe("ses_root_main")
        expect(top.blobRef).toBe(`blob:${blobSha}`)
        expect(top.snippet).toContain("ZephyrQuorumLock")

        // Call 2: single hard-capped resolve call returns exact slice <= maxTokens + continuationHandle
        const store = new BlobStore({ readOnlyArchiveDir: archiveDir })
        const resolved = resolveBlob(store, top.blobRef!, { query: "ZephyrQuorumLock", maxTokens: 40 })
        expect(resolved).not.toBeNull()
        expect(resolved!.tokens).toBeLessThanOrEqual(40)
        expect(resolved!.slice).toContain("ZephyrQuorumLock")

        // Also prove full-blob tight cap triggers truncated + continuationHandle (@L<n>[:C<offset>])
        const tightResolved = resolveBlob(store, top.blobRef!, { maxTokens: 35 })
        expect(tightResolved).not.toBeNull()
        expect(tightResolved!.tokens).toBeLessThanOrEqual(35)
        expect(tightResolved!.truncated).toBe(true)
        expect(tightResolved!.continuationHandle).toMatch(/^blob:[0-9a-f]{12}@L\d+/)
      } finally {
        roDb.close()
      }
    } finally {
      db.close()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("3. cross-layer indexing recalls trajectory_item.summary, L1 code_symbol, L2 governance_doc, and L3 kb_error_pattern", () => {
    const tmpDir = makeTmpDir()
    const archiveDir = path.join(tmpDir, ".session-archive")
    const sqlitePath = path.join(archiveDir, "index.sqlite")
    const db = initSyncDatabase(sqlitePath)
    try {
      ensureSemanticDigestSchema(db)
      seedBaseSessions(db, archiveDir)

      db.query(`
        INSERT INTO trajectory_item (
          item_uri, session_id, turn_index, ordinal, item_kind, call_id, tool_name,
          status, target_path, summary, payload_blob_sha, raw_source_ref, created_at
        ) VALUES (
          'hm://traj/ses_child_audit/1/0', 'ses_child_audit', 1, 0, 'tool_call', 'tc_traj_1', 'edit',
          'completed', 'src/worker/lease.ts', 'Patched CobaltLeaseExpiry stale lock sweep for daemon restart', null, 'test', 1700000070000
        )
      `).run()

      db.query(`
        INSERT INTO code_symbol (
          path, name, qualified_name, kind, depth, parent_symbol, exported, start_line, end_line, signature, blob_sha
        ) VALUES (
          'src/worker/lease.ts', 'reconcileHeliosWatermark', 'reconcileHeliosWatermark', 'function', 1, null, 1, 14, 48,
          'export function reconcileHeliosWatermark(db: Database): number', 'aabbccddeeff0011'
        )
      `).run()

      db.query(`
        INSERT INTO governance_doc (
          uri, id, kind, rel_path, title, status, phase, github_issue, content_sha256, frontmatter_json, updated_at
        ) VALUES (
          'hm://coding-projects/hivemind-substrate/adr/ADR-099', 'ADR-099', 'adr',
          '.planning/architecture/ADR-099-obsidian-isolation.md',
          'Obsidian Read-Only Isolation Boundary', 'accepted', 'hybrid-daemon', null,
          'sha_adr_099', '{"requirements":["REQ-CTL-10"],"codeAnchors":["src/viewports/rrf-recall.ts"]}',
          '2026-12-04T00:00:00Z'
        )
      `).run()

      db.query(`
        INSERT INTO kb_error_pattern (
          pattern_id, error_class, tool_or_command, code_anchor, root_cause_summary,
          failing_receipt_uri, repair_commit_or_blob_uri, passing_receipt_uri, recurrence_count, promoted_check_uri, updated_at
        ) VALUES (
          'err_quartz_busy', 'SQLITE_BUSY', 'bun test', 'src/honeycomb/outbox-repo.ts',
          'QuartzDeferredLock contention on deferred BEGIN | Fix: switched write transaction to BEGIN IMMEDIATE with busy_timeout',
          'hm://receipt/fail_1', 'blob:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
          'hm://receipt/pass_1', 3, null, 1700000080000
        )
      `).run()

      const idxReport = syncIncrementalFtsIndex(db, { archiveDir, canonicalRoot: tmpDir })
      expect(idxReport.byKind.trajectory_item).toBeGreaterThanOrEqual(1)
      expect(idxReport.byKind.code_symbol).toBeGreaterThanOrEqual(1)
      expect(idxReport.byKind.governance_doc).toBeGreaterThanOrEqual(1)
      expect(idxReport.byKind.kb_error_pattern).toBeGreaterThanOrEqual(1)

      const roDb = openReadOnlyIndexDatabase(sqlitePath)
      try {
        const trajHit = queryRrfRecall(roDb, { query: "CobaltLeaseExpiry stale lock" }).hits[0]
        expect(trajHit?.entityKind).toBe("trajectory_item")
        expect(trajHit?.sessionId).toBe("ses_child_audit")

        const symHit = queryRrfRecall(roDb, { query: "reconcileHeliosWatermark" }).hits[0]
        expect(symHit?.entityKind).toBe("code_symbol")
        expect(symHit?.symbolOrPath).toContain("src/worker/lease.ts")

        const govHit = queryRrfRecall(roDb, { query: "Obsidian Isolation ADR-099" }).hits[0]
        expect(govHit?.entityKind).toBe("governance_doc")
        expect(govHit?.uri).toBe("hm://coding-projects/hivemind-substrate/adr/ADR-099")

        const kbHit = queryRrfRecall(roDb, { query: "QuartzDeferredLock BEGIN IMMEDIATE" }).hits[0]
        expect(kbHit?.entityKind).toBe("kb_error_pattern")
        expect(kbHit?.uri).toBe("hm://kb/err_quartz_busy")
        expect(kbHit?.blobRef).toBe("blob:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")

        // Filter by entityKinds works cleanly
        const onlyGov = queryRrfRecall(roDb, {
          query: "Obsidian Isolation",
          entityKinds: ["governance_doc"],
        })
        expect(onlyGov.hits.length).toBeGreaterThanOrEqual(1)
        expect(onlyGov.hits.every((h) => h.entityKind === "governance_doc")).toBe(true)
      } finally {
        roDb.close()
      }
    } finally {
      db.close()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("4. child-targeted queryRrfRecall returns child hits directly with zero collapse to parent/root", () => {
    const tmpDir = makeTmpDir()
    const archiveDir = path.join(tmpDir, ".session-archive")
    const sqlitePath = path.join(archiveDir, "index.sqlite")
    const db = initSyncDatabase(sqlitePath)
    try {
      ensureSemanticDigestSchema(db)
      seedBaseSessions(db, archiveDir)

      db.query(`
        INSERT INTO delegation_turn (
          parent_session_id, call_id, turn_index, child_session_id, mode, harness,
          agent, model, foreign_session_id, start_seq, end_seq, start_message_id, end_message_id,
          reported_outcome, verified_outcome, blocker_summary, tool_error_count, tool_completed_count,
          text_char_count, prompt_blob, response_blob, source_origin
        ) VALUES (
          'ses_root_main', 'call_child_only', 0, 'ses_child_audit', 'spawn', 'devin',
          'reviewer', 'sonnet', 'for_child_1', 1, 2, 'mc1', 'mc2',
          'succeeded', 'clean', null, 0, 2, 120, null,
          'Child-specific WAL contention report for outbox lease recovery.', 'host_db'
        )
      `).run()

      materializeSemanticDigests(db, { archiveDir, canonicalRoot: tmpDir })

      const roDb = openReadOnlyIndexDatabase(sqlitePath)
      try {
        const childRes = queryRrfRecall(roDb, {
          query: "WAL contention outbox lease recovery",
          sessionId: "ses_child_audit",
        })
        expect(childRes.targetSessionId).toBe("ses_child_audit")
        expect(childRes.hits.length).toBeGreaterThanOrEqual(1)
        expect(childRes.hits.every((h) => h.sessionId === "ses_child_audit")).toBe(true)
        expect(childRes.hits.some((h) => h.sessionId === "ses_root_main")).toBe(false)

        // Query that matches ONLY root MUST return 0 hits when scoped to child (never collapse child -> root)
        const rootOnlyInChild = queryRrfRecall(roDb, {
          query: "release checklist dispatch worker",
          sessionId: "ses_child_audit",
        })
        expect(rootOnlyInChild.targetSessionId).toBe("ses_child_audit")
        expect(rootOnlyInChild.hits).toEqual([])
      } finally {
        roDb.close()
      }
    } finally {
      db.close()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("5. 3-way RRF (k=60: FTS5 + dense cosine + 1-2 hop graph) boosts multi-lane hits and degrades cleanly offline to 2-way (FTS5 + Graph)", () => {
    const tmpDir = makeTmpDir()
    const archiveDir = path.join(tmpDir, ".session-archive")
    const sqlitePath = path.join(archiveDir, "index.sqlite")
    const db = initSyncDatabase(sqlitePath)
    try {
      ensureSemanticDigestSchema(db)
      seedBaseSessions(db, archiveDir)

      const now = 1_700_000_100_000
      const insGov = db.query(`
        INSERT INTO governance_doc (
          uri, id, kind, rel_path, title, status, phase, github_issue, content_sha256, frontmatter_json, updated_at
        ) VALUES (?, ?, 'adr', ?, ?, 'accepted', 'hybrid-daemon', null, ?, '{}', '2026-12-04T00:00:00Z')
      `)
      // Doc A: mentions "phoenix" once, has high dense cosine AND graph edge from Doc Seed
      insGov.run("hm://doc/phoenix-multi", "ADR-101", "docs/phoenix-multi.md", "Phoenix cache hygiene architecture", "sha_a")
      // Doc B: repeats "phoenix" aggressively so BM25 alone might rank it #1, but has orthogonal vector and 0 graph links
      insGov.run("hm://doc/phoenix-fts-only", "ADR-102", "docs/phoenix-fts-only.md", "Phoenix phoenix phoenix unrelated stub", "sha_b")
      // Doc C: 1-hop neighbor of Doc A (no "phoenix" keyword, no vector -> discovered strictly via hop 1!)
      insGov.run("hm://doc/hop1-neighbor", "ADR-103", "docs/hop1-neighbor.md", "Prompt prefix immutability contract", "sha_c")
      // Doc D: 2-hop neighbor of Doc A via Doc C (no "phoenix" keyword, no vector -> discovered strictly via hop 2!)
      insGov.run("hm://doc/hop2-neighbor", "ADR-104", "docs/hop2-neighbor.md", "Async instruction entry persistence", "sha_d")
      // Doc E: Vector-only semantic match (no "phoenix" keyword, no graph edges -> discovered strictly via vector lane!)
      insGov.run("hm://doc/vector-semantic", "ADR-105", "docs/vector-semantic.md", "Zero-copy prefix cache boundary", "sha_e")

      // Graph edges: phoenix-multi <-> hop1-neighbor -> hop2-neighbor
      const insEdge = db.query("INSERT INTO governance_edge (src_uri, dst_uri, relation, metadata_json) VALUES (?, ?, ?, '{}')")
      insEdge.run("hm://doc/phoenix-multi", "hm://doc/hop1-neighbor", "governed_by_adr")
      insEdge.run("hm://doc/hop1-neighbor", "hm://doc/phoenix-multi", "depends_on")
      insEdge.run("hm://doc/hop1-neighbor", "hm://doc/hop2-neighbor", "requires")

      // Dense vectors (4-dim Float32)
      const qVec = unitVec([1, 0, 0, 0])
      const insVec = db.query("INSERT INTO embedding_vector (uri, model_id, dims, vec_blob, updated_at) VALUES (?, ?, ?, ?, ?)")
      insVec.run("hm://doc/phoenix-multi", "local-f32", 4, encodeFloat32Vector(unitVec([0.99, 0.1, 0, 0])), now)
      insVec.run("hm://doc/phoenix-fts-only", "local-f32", 4, encodeFloat32Vector(unitVec([0, 0, 0, 1])), now)
      insVec.run("hm://doc/vector-semantic", "local-f32", 4, encodeFloat32Vector(unitVec([0.9, 0.2, 0, 0])), now)

      syncIncrementalFtsIndex(db, { archiveDir, canonicalRoot: tmpDir })

      const roDb = openReadOnlyIndexDatabase(sqlitePath)
      try {
        expect(RRF_K).toBe(60)
        // Online 3-way RRF
        const online = queryRrfRecall(roDb, {
          query: "phoenix",
          queryVector: qVec,
          embeddingModelId: "local-f32",
          limit: 6,
          nowMs: now,
        })
        expect(online.mode).toBe("3way_rrf")
        expect(online.degradedCapabilities).toEqual([])
        expect(online.hits[0]?.uri).toBe("hm://doc/phoenix-multi")
        expect(online.hits[0]!.lanes).toContain("fts5")
        expect(online.hits[0]!.lanes).toContain("vector")
        expect(online.hits[0]!.lanes).toContain("graph")

        const multiScore = online.hits.find((h) => h.uri === "hm://doc/phoenix-multi")!.rrfScore
        const ftsOnlyScore = online.hits.find((h) => h.uri === "hm://doc/phoenix-fts-only")!.rrfScore
        expect(multiScore).toBeGreaterThan(ftsOnlyScore)

        // Vector-only hit, 1-hop graph neighbor, and 2-hop graph neighbor all surfaced!
        const vecOnly = online.hits.find((h) => h.uri === "hm://doc/vector-semantic")
        const hop1 = online.hits.find((h) => h.uri === "hm://doc/hop1-neighbor")
        const hop2 = online.hits.find((h) => h.uri === "hm://doc/hop2-neighbor")
        expect(vecOnly).toBeDefined()
        expect(vecOnly!.lanes).toEqual(["vector"])
        expect(hop1).toBeDefined()
        expect(hop1!.lanes).toEqual(["graph"])
        expect(hop1!.graphHops).toBe(1)
        expect(hop2).toBeDefined()
        expect(hop2!.lanes).toEqual(["graph"])
        expect(hop2!.graphHops).toBe(2)

        // Offline / no-embedding mode degrades cleanly to 2-way (FTS5 + Graph) with zero throw
        const offline = queryRrfRecall(roDb, {
          query: "phoenix",
          offline: true,
          limit: 6,
          nowMs: now,
        })
        expect(offline.mode).toBe("2way_degraded")
        expect(offline.degradedCapabilities).toContain(DEGRADED_EMBEDDINGS_OFFLINE_2WAY)
        expect(offline.hits.length).toBeGreaterThanOrEqual(2)
        expect(offline.hits.every((h) => !h.lanes.includes("vector"))).toBe(true)
        expect(offline.hits.some((h) => h.uri === "hm://doc/hop1-neighbor" && h.lanes.includes("graph"))).toBe(true)

        // Throwing embedder also degrades cleanly without throwing!
        const throwingEmbedder = queryRrfRecall(roDb, {
          query: "phoenix",
          embedder: () => {
            throw new Error("ECONNREFUSED local embedder")
          },
          limit: 4,
        })
        expect(throwingEmbedder.mode).toBe("2way_degraded")
        expect(throwingEmbedder.degradedCapabilities).toContain(DEGRADED_EMBEDDINGS_OFFLINE_2WAY)
        expect(throwingEmbedder.hits.length).toBeGreaterThanOrEqual(1)

        // Punctuation / FTS5 operators in query never crash
        const tricky = queryRrfRecall(roDb, {
          query: `foo:bar "unclosed (paren) NOT OR AND ^ * [a-z] phoenix`,
          offline: true,
        })
        expect(tricky.hits.length).toBeGreaterThanOrEqual(1)
      } finally {
        roDb.close()
      }
    } finally {
      db.close()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("6. p95 latency across 25 queries stays strictly < 25 ms, and cold/read-only execution creates 0 files and performs 0 writes", () => {
    // Cold workspace check (null DB)
    const coldRes = queryRrfRecall(null, { query: "anything at all" })
    expect(coldRes.indexed).toBe(false)
    expect(coldRes.hits).toEqual([])
    expect(coldRes.mode).toBe("2way_degraded")
    expect(coldRes.degradedCapabilities).toContain(DEGRADED_EMBEDDINGS_OFFLINE_2WAY)

    const tmpDir = makeTmpDir()
    const archiveDir = path.join(tmpDir, ".session-archive")
    const sqlitePath = path.join(archiveDir, "index.sqlite")
    const db = initSyncDatabase(sqlitePath)
    try {
      ensureSemanticDigestSchema(db)
      seedBaseSessions(db, archiveDir)

      const insSym = db.query(`
        INSERT INTO code_symbol (path, name, qualified_name, kind, depth, parent_symbol, exported, start_line, end_line, signature, blob_sha)
        VALUES (?, ?, ?, 'function', 1, null, 1, 1, 25, ?, 'sha_sym')
      `)
      const insCall = db.query(`
        INSERT INTO code_call_edge (from_path, from_symbol, to_path, to_symbol, resolution, call_line)
        VALUES (?, ?, ?, ?, 'cst_heuristic', 10)
      `)
      const insVec = db.query("INSERT INTO embedding_vector (uri, model_id, dims, vec_blob, updated_at) VALUES (?, 'local-f32', 16, ?, ?)")
      const now = Date.now()
      for (let i = 0; i < 80; i += 1) {
        const p = `src/mod_${i}.ts`
        const fn = `handleTelemetryEvent_${i}`
        insSym.run(p, fn, fn, `export function ${fn}(idx: number): void`)
        if (i > 0) {
          insCall.run(`src/mod_${i - 1}.ts`, `handleTelemetryEvent_${i - 1}`, p, fn)
        }
        const vec = new Float32Array(16)
        vec[i % 16] = 1
        vec[(i + 3) % 16] = 0.5
        insVec.run(`hm://symbol/${p}#${fn}`, encodeFloat32Vector(vec), now - i * 1000)
      }

      syncIncrementalFtsIndex(db, { archiveDir, canonicalRoot: tmpDir })
      db.exec("PRAGMA wal_checkpoint(TRUNCATE);")
      db.close()

      const mtimeBefore = statSync(sqlitePath).mtimeMs
      const roDb = openReadOnlyIndexDatabase(sqlitePath)
      try {
        const qVec = new Float32Array(16)
        qVec[4] = 1
        qVec[7] = 0.5

        // Warmup 2 queries
        queryRrfRecall(roDb, { query: "handleTelemetryEvent_4", queryVector: qVec, limit: 8 })
        queryRrfRecall(roDb, { query: "WAL contention", offline: true, limit: 8 })

        const latencies: number[] = []
        for (let i = 0; i < 25; i += 1) {
          const res = queryRrfRecall(roDb, {
            query: i % 2 === 0 ? `handleTelemetryEvent_${(i * 3) % 80} telemetry` : "Control Plane Auth Coordination",
            queryVector: i % 3 === 0 ? qVec : undefined,
            offline: i % 3 !== 0,
            limit: 8,
            maxTokens: 600,
          })
          expect(res.hits.length).toBeGreaterThan(0)
          expect(res.tokens).toBeLessThanOrEqual(600)
          latencies.push(res.latencyMs)
        }

        const sorted = [...latencies].sort((a, b) => a - b)
        const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]!
        expect(p95).toBeLessThan(25)
      } finally {
        roDb.close()
      }

      // Read-only queries performed 0 writes
      expect(statSync(sqlitePath).mtimeMs).toBe(mtimeBefore)
    } finally {
      try {
        db.close()
      } catch {}
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("7. substrate.recall (tool-router.ts) and substrate_recall (mcp.ts) dispatch via queryRrfRecall with loud ValidationError on invalid params", async () => {
    const tmpDir = makeTmpDir()
    const archiveDir = path.join(tmpDir, ".session-archive")
    const sqlitePath = path.join(archiveDir, "index.sqlite")
    const db = initSyncDatabase(sqlitePath)
    try {
      ensureSemanticDigestSchema(db)
      seedBaseSessions(db, archiveDir)

      const reportBody = "DELEGATE_BODY_SIGMA_42: discovered retry loop amplification in queue worker."
      const sha = sha256Hex(reportBody)
      mkdirSync(path.join(archiveDir, "blobs"), { recursive: true })
      writeFileSync(path.join(archiveDir, "blobs", `${sha}.txt`), reportBody, "utf8")
      db.query(`
        INSERT INTO delegation_turn (
          parent_session_id, call_id, turn_index, child_session_id, mode, harness,
          agent, model, foreign_session_id, start_seq, end_seq, start_message_id, end_message_id,
          reported_outcome, verified_outcome, blocker_summary, tool_error_count, tool_completed_count,
          text_char_count, prompt_blob, response_blob, source_origin
        ) VALUES (
          'ses_root_main', 'call_sigma', 0, 'ses_child_audit', 'spawn', 'devin',
          'reviewer', 'sonnet', 'for_sigma', 1, 2, 'm1', 'm2',
          'succeeded', 'clean', null, 0, 1, ?, null, ?, 'host_db'
        )
      `).run(reportBody.length, `blob:${sha}`)
      syncIncrementalFtsIndex(db, { archiveDir, canonicalRoot: tmpDir })
      db.close()

      // A. tool-router.ts substrate.recall
      type RegisteredToolExec = (input: Record<string, unknown>, ctx?: { sessionID?: string }) => Promise<{ content: string; metadata: Record<string, unknown> }>
      const registeredTools = new Map<string, { execute: RegisteredToolExec }>()
      const fakeCtx = {
        tool: {
          transform: async (cb: (editor: { namespace: () => void; add: (def: { name: string; execute: RegisteredToolExec }) => void }) => void) => {
            cb({
              namespace: () => {},
              add: (def) => registeredTools.set(def.name, { execute: def.execute }),
            })
          },
        },
      } as unknown as Plugin.Context
      const valve = new WorkingSetValve({ readOnlyArchiveDir: archiveDir, canonicalRoot: tmpDir })
      const bg = createBackgroundWorker({
        canonicalRoot: tmpDir,
        activeWorktreeRoot: tmpDir,
        projectID: "proj_ctl5",
        archiveDir,
        dbPath: path.join(tmpDir, "missing-host.db"),
        indexDbPath: sqlitePath,
        valve,
        pendingSignals: new Map(),
        getRpcHandle: () => null,
      })
      await registerSubstrateTools(fakeCtx, {
        activeWorktreeRoot: tmpDir,
        dbPath: path.join(tmpDir, "missing-host.db"),
        indexDbPath: sqlitePath,
        codemode: true,
        valve,
        backgroundWorker: bg,
      })

      const recallTool = registeredTools.get("recall")!
      expect(recallTool).toBeDefined()

      const trRes = await recallTool.execute(
        {
          action: "query",
          query: "DELEGATE_BODY_SIGMA_42 amplification",
          sessionId: "ses_child_audit",
          entityKinds: ["delegation_turn"],
          limit: 5,
          maxTokens: 500,
        },
        { sessionID: "ses_root_main" },
      )
      expect(trRes.metadata.ok).toBe(true)
      expect(trRes.metadata.mode).toBe("2way_degraded")
      expect(trRes.metadata.degradedCapabilities).toContain(DEGRADED_EMBEDDINGS_OFFLINE_2WAY)
      expect(typeof trRes.metadata.latencyMs).toBe("number")
      const trHits = trRes.metadata.hits as Array<{ entityKind: string; sessionId: string; blobRef: string }>
      expect(trHits.length).toBeGreaterThanOrEqual(1)
      expect(trHits[0]!.entityKind).toBe("delegation_turn")
      expect(trHits[0]!.sessionId).toBe("ses_child_audit")
      expect(trHits[0]!.blobRef).toBe(`blob:${sha}`)
      expect(estimateTokens(trRes.content)).toBeLessThanOrEqual(500)

      // Loud ValidationError on invalid params in tool-router.ts
      await expect(
        recallTool.execute({ action: "query", query: "sigma", entityKinds: ["invalid_kind"] }, {}),
      ).rejects.toBeInstanceOf(ValidationError)
      await expect(
        recallTool.execute({ action: "query", query: "   " }, {}),
      ).rejects.toBeInstanceOf(ValidationError)

      // B. daemon/mcp.ts substrate_recall
      const mcp = createDaemonMcpHandler({
        projectRoot: tmpDir,
        indexDbPath: sqlitePath,
        archiveDir,
      })
      const mcpRes = await mcp.dispatchTool("substrate_recall", {
        action: "query",
        query: "DELEGATE_BODY_SIGMA_42 amplification",
        sessionId: "ses_child_audit",
        entityKinds: ["delegation_turn"],
        limit: 5,
        maxTokens: 500,
      })
      expect(mcpRes.ok).toBe(true)
      expect(mcpRes.metadata.mode).toBe("2way_degraded")
      expect(mcpRes.metadata.degradedCapabilities).toContain(DEGRADED_EMBEDDINGS_OFFLINE_2WAY)
      expect(typeof mcpRes.metadata.latencyMs).toBe("number")
      const mcpHits = mcpRes.metadata.hits as Array<{ entityKind: string; sessionId: string; blobRef: string }>
      expect(mcpHits[0]!.entityKind).toBe("delegation_turn")
      expect(mcpHits[0]!.sessionId).toBe("ses_child_audit")
      expect(mcpRes.tokens).toBeLessThanOrEqual(500)

      // Loud JSON-RPC -32602 ValidationError on invalid entityKinds via MCP
      const badMcp = await mcp.handleRequest({
        jsonrpc: "2.0",
        id: 99,
        method: "tools/call",
        params: {
          name: "substrate_recall",
          arguments: { action: "query", query: "sigma", entityKinds: ["not_a_kind"] },
        },
      })
      expect(badMcp?.error?.code).toBe(-32602)

      // Cold workspace MCP recall creates 0 files
      const coldDir = makeTmpDir()
      const coldDbPath = path.join(coldDir, ".session-archive", "index.sqlite")
      try {
        const coldMcp = createDaemonMcpHandler({ projectRoot: coldDir, indexDbPath: coldDbPath })
        const coldOut = await coldMcp.dispatchTool("substrate_recall", { action: "query", query: "cold test" })
        expect(coldOut.ok).toBe(true)
        expect(coldOut.metadata.indexed).toBe(false)
        expect(existsSync(coldDbPath)).toBe(false)
      } finally {
        rmSync(coldDir, { recursive: true, force: true })
      }
    } finally {
      try {
        db.close()
      } catch {}
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe("CTL5-02 Remediation Regressions (BLOCKING #1 + MAJOR #2..#6 + MINOR #7)", () => {
  test("8. BLOCKING #1: path containment blocks blob:../../ escape on text_ref, patchText, response_blob, transcript_path, and resolvePromptBlob", () => {
    const tmpDir = makeTmpDir()
    const archiveDir = path.join(tmpDir, ".session-archive")
    const sqlitePath = path.join(archiveDir, "index.sqlite")
    const outsideSentinel = "TOP_SECRET_OUTSIDE_ARCHIVE_CANARY_9911"
    writeFileSync(path.join(tmpDir, "outside.txt"), outsideSentinel, "utf8")
    writeFileSync(path.join(tmpDir, "outside-patch.txt"), `*** Update File: src/leaked-path.ts\n${outsideSentinel}\n`, "utf8")
    writeFileSync(
      path.join(tmpDir, "outside-transcript.jsonl"),
      JSON.stringify({ id: "m_leak", kind: "user", t: 100, raw_ref: { seq: 1 }, text: outsideSentinel }) + "\n",
      "utf8",
    )

    const db = initSyncDatabase(sqlitePath)
    try {
      ensureSemanticDigestSchema(db)
      mkdirSync(path.join(archiveDir, "blobs"), { recursive: true })
      mkdirSync(path.join(archiveDir, "sessions", "ses_trav"), { recursive: true })

      // Valid session whose transcript contains traversal text_ref, traversal patchText, and a truncated JSONL line (MINOR #7)
      writeFileSync(
        path.join(archiveDir, "sessions", "ses_trav", "ses_trav.jsonl"),
        [
          JSON.stringify({ kind: "session", id: "ses_trav" }),
          "{truncated-corrupt-jsonl-line",
          JSON.stringify({ id: "m_t1", kind: "user", t: 101, raw_ref: { seq: 1 }, text_ref: "blob:../../outside" }),
          JSON.stringify({
            id: "m_t2",
            kind: "assistant",
            t: 102,
            raw_ref: { seq: 2 },
            parts: [{ type: "tool", name: "patch", input: { patchText: "blob:../../outside-patch" }, output: "" }],
          }),
          JSON.stringify({ id: "m_t3", kind: "user", t: 103, raw_ref: { seq: 3 }, text: "Safe normal prompt after corrupt line" }),
        ].join("\n"),
        "utf8",
      )

      const insSess = db.query(`
        INSERT INTO session (
          id, root_id, project_id, parent_id, depth, lane_kind, lane_path,
          title, agent, harness, outcome, message_count, transcript_path, t_created, t_updated
        ) VALUES (?, ?, 'proj_sec', null, 0, 'root', '', ?, 'ultra', 'opencode', 'succeeded', 2, ?, 1000, 2000)
      `)
      insSess.run("ses_trav", "ses_trav", "Traversal test", "sessions/ses_trav/ses_trav.jsonl")
      insSess.run("ses_escape_tr", "ses_escape_tr", "Escaped transcript", "../outside-transcript.jsonl")

      db.query(`
        INSERT INTO delegation_turn (
          parent_session_id, call_id, turn_index, child_session_id, mode, harness,
          agent, model, foreign_session_id, start_seq, end_seq, start_message_id, end_message_id,
          reported_outcome, verified_outcome, blocker_summary, tool_error_count, tool_completed_count,
          text_char_count, prompt_blob, response_blob, source_origin
        ) VALUES (
          'ses_trav', 'call_trav', 0, 'ses_trav', 'spawn', 'opencode',
          'reviewer', 'sonnet', null, 1, 2, 'm1', 'm2',
          'succeeded', 'clean', null, 0, 1, 20, null, 'blob:../../outside', 'host_db'
        )
      `).run()

      // Must NOT crash on truncated JSONL line and must NOT index outsideSentinel or leaked patch file!
      syncIncrementalFtsIndex(db, { archiveDir, canonicalRoot: tmpDir })

      const leaked = queryRrfRecall(db, { query: outsideSentinel })
      expect(leaked.hits).toEqual([])
      const leakedPatch = queryRrfRecall(db, { query: "leaked-path" })
      expect(leakedPatch.hits).toEqual([])
      const safePrompt = queryRrfRecall(db, { query: "Safe normal prompt" })
      expect(safePrompt.hits.length).toBeGreaterThanOrEqual(1)

      // resolvePromptBlob also rejects traversal refs strictly
      expect(resolvePromptBlob(db, "blob:../../outside", archiveDir)).toBeNull()
      expect(resolvePromptBlob(db, "../../outside", archiveDir)).toBeNull()
    } finally {
      db.close()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("9. MAJOR #2: corrupt TEXT vec_blob, 17-byte BLOB, and NaN-only vectors never throw and cleanly degrade to 2way_degraded", () => {
    const tmpDir = makeTmpDir()
    const archiveDir = path.join(tmpDir, ".session-archive")
    const sqlitePath = path.join(archiveDir, "index.sqlite")
    const db = initSyncDatabase(sqlitePath)
    try {
      ensureSemanticDigestSchema(db)
      seedBaseSessions(db, archiveDir)
      syncIncrementalFtsIndex(db, { archiveDir, canonicalRoot: tmpDir })

      const nanVec = new Float32Array([Number.NaN, 1, 0, 0])
      const badLen = new Uint8Array(17)
      badLen.fill(7)
      const ins = db.query("INSERT INTO embedding_vector (uri, model_id, dims, vec_blob, updated_at) VALUES (?, 'corrupt-m', ?, ?, ?)")
      ins.run("hm://session/ses_root_main", 4, "not-a-uint8array-text-blob", Date.now())
      ins.run("hm://doc/bad17", 4, badLen, Date.now())
      ins.run("hm://doc/nanvec", 4, encodeFloat32Vector(nanVec), Date.now())

      const roDb = openReadOnlyIndexDatabase(sqlitePath)
      try {
        const res = queryRrfRecall(roDb, {
          query: "Control Plane Auth Coordination",
          queryVector: unitVec([1, 0, 0, 0]),
          embeddingModelId: "corrupt-m",
        })
        expect(res.mode).toBe("2way_degraded")
        expect(res.degradedCapabilities).toContain(DEGRADED_EMBEDDINGS_OFFLINE_2WAY)
        expect(res.hits.length).toBeGreaterThanOrEqual(1)
        expect(res.hits.every((h) => Number.isFinite(h.rrfScore))).toBe(true)
      } finally {
        roDb.close()
      }
    } finally {
      db.close()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("10. MAJOR #3 & #4: pre-upgrade orphan substrate_fts rows reconcile cleanly, and deleting ALL delegation_turn/session rows prunes all zombie FTS hits", () => {
    const tmpDir = makeTmpDir()
    const archiveDir = path.join(tmpDir, ".session-archive")
    const sqlitePath = path.join(archiveDir, "index.sqlite")
    const db = initSyncDatabase(sqlitePath)
    try {
      ensureSemanticDigestSchema(db)
      seedBaseSessions(db, archiveDir)

      // Simulate pre-CTL5-02 legacy DB that has untracked orphan rows in substrate_fts while substrate_fts_entry is empty
      db.query("INSERT INTO substrate_fts (session_id, kind, symbol_or_path, body) VALUES (?, 'headline', ?, ?)").run(
        "ses_legacy_orphan",
        "ses_legacy_orphan",
        "LegacyOrphanPhantasmToken should be reconciled on upgrade",
      )

      db.query(`
        INSERT INTO delegation_turn (
          parent_session_id, call_id, turn_index, child_session_id, mode, harness,
          agent, model, foreign_session_id, start_seq, end_seq, start_message_id, end_message_id,
          reported_outcome, verified_outcome, blocker_summary, tool_error_count, tool_completed_count,
          text_char_count, prompt_blob, response_blob, source_origin
        ) VALUES (
          'ses_root_main', 'call_del_prune', 0, 'ses_child_audit', 'spawn', 'devin',
          'reviewer', 'sonnet', null, 1, 2, 'm1', 'm2',
          'succeeded', 'clean', null, 0, 1, 50, null, 'ZombieDelegatePhraseAlpha unique text', 'host_db'
        )
      `).run()

      syncIncrementalFtsIndex(db, { archiveDir, canonicalRoot: tmpDir })

      // Legacy orphan was reconciled cleanly
      expect(queryRrfRecall(db, { query: "LegacyOrphanPhantasmToken" }).hits).toEqual([])
      // Active delegation turn is searchable
      expect(queryRrfRecall(db, { query: "ZombieDelegatePhraseAlpha" }).hits.length).toBeGreaterThanOrEqual(1)

      // Delete ALL delegation_turn rows and sync scoped by parent session -> child-indexed delegation_turn MUST prune!
      db.query("DELETE FROM delegation_turn").run()
      const delTurnReport = syncIncrementalFtsIndex(db, { archiveDir, canonicalRoot: tmpDir, sessionIds: ["ses_root_main"] })
      expect(delTurnReport.ftsDeleted).toBeGreaterThanOrEqual(1)
      expect(queryRrfRecall(db, { query: "ZombieDelegatePhraseAlpha" }).hits).toEqual([])

      // Delete ALL session rows and re-sync -> ZERO zombie session FTS hits remain!
      db.query("DELETE FROM session").run()
      const delSessReport = syncIncrementalFtsIndex(db, { archiveDir, canonicalRoot: tmpDir })
      expect(delSessReport.ftsDeleted).toBeGreaterThanOrEqual(1)
      expect(queryRrfRecall(db, { query: "Control Plane Auth Coordination" }).hits).toEqual([])
      expect(queryRrfRecall(db, { query: "Billing Invoice Pipeline" }).hits).toEqual([])
    } finally {
      db.close()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("11. MAJOR #5: entityKinds SQL pushdown prevents FTS LIMIT starvation, and session-scoped vector filtering prevents top-K starvation", () => {
    const tmpDir = makeTmpDir()
    const archiveDir = path.join(tmpDir, ".session-archive")
    const sqlitePath = path.join(archiveDir, "index.sqlite")
    const db = initSyncDatabase(sqlitePath)
    try {
      ensureSemanticDigestSchema(db)
      seedBaseSessions(db, archiveDir)

      // Seed 80 code_symbol rows containing "quasar" so unfiltered LIMIT 64 would crowd out kb_error_pattern
      const insSym = db.query(`
        INSERT INTO code_symbol (path, name, qualified_name, kind, depth, parent_symbol, exported, start_line, end_line, signature, blob_sha)
        VALUES (?, ?, ?, 'function', 1, null, 1, 1, 10, ?, 'sha_q')
      `)
      for (let i = 0; i < 80; i += 1) {
        const fn = `quasarSymbol${i}`
        insSym.run(`src/q_${i}.ts`, fn, fn, `export function ${fn}(quasarArg: string): void`)
      }
      db.query(`
        INSERT INTO kb_error_pattern (
          pattern_id, error_class, tool_or_command, code_anchor, root_cause_summary,
          failing_receipt_uri, repair_commit_or_blob_uri, passing_receipt_uri, recurrence_count, promoted_check_uri, updated_at
        ) VALUES (
          'err_quasar_kb', 'QuasarError', 'bun test', 'src/quasar.ts',
          'quasar retry fault | Fix: bounded backoff', 'hm://r/1', 'commit:abc', 'hm://r/2', 2, null, 1700000090000
        )
      `).run()

      // Seed 40 higher-scoring vectors belonging to ses_root_other + 1 lower-scoring vector belonging to ses_child_audit
      const insTraj = db.query(`
        INSERT INTO trajectory_item (
          item_uri, session_id, turn_index, ordinal, item_kind, call_id, tool_name,
          status, target_path, summary, payload_blob_sha, raw_source_ref, created_at
        ) VALUES (?, ?, 1, ?, 'tool_call', null, 'edit', 'completed', 'src/a.ts', ?, null, 'test', ?)
      `)
      const insVec = db.query("INSERT INTO embedding_vector (uri, model_id, dims, vec_blob, updated_at) VALUES (?, 'vec-starve', 4, ?, ?)")
      const now = 1_700_000_200_000
      for (let i = 0; i < 40; i += 1) {
        const uri = `hm://traj/ses_root_other/1/${i}`
        insTraj.run(uri, "ses_root_other", i, `Other session unrelated noise item ${i}`, now + i)
        insVec.run(uri, encodeFloat32Vector(unitVec([0.99, 0.05 + i * 0.001, 0, 0])), now + i)
      }
      const targetUri = "hm://traj/ses_child_audit/1/99"
      insTraj.run(targetUri, "ses_child_audit", 99, "Child target vector match without keyword overlap", now + 100)
      insVec.run(targetUri, encodeFloat32Vector(unitVec([0.6, 0.8, 0, 0])), now + 100)

      syncIncrementalFtsIndex(db, { archiveDir, canonicalRoot: tmpDir })

      const roDb = openReadOnlyIndexDatabase(sqlitePath)
      try {
        // 1. entityKinds pushdown finds kb_error_pattern despite 80 matching code_symbols
        const kbOnly = queryRrfRecall(roDb, {
          query: "quasar",
          entityKinds: ["kb_error_pattern"],
          offline: true,
        })
        expect(kbOnly.hits.length).toBe(1)
        expect(kbOnly.hits[0]!.entityKind).toBe("kb_error_pattern")
        expect(kbOnly.hits[0]!.uri).toBe("hm://kb/err_quasar_kb")

        // 2. Session-scoped vector recall finds ses_child_audit despite 40 higher-scoring ses_root_other vectors
        const childVec = queryRrfRecall(roDb, {
          query: "nonmatchingkeywordxyz",
          sessionId: "ses_child_audit",
          queryVector: unitVec([1, 0, 0, 0]),
          embeddingModelId: "vec-starve",
          limit: 5,
        })
        expect(childVec.mode).toBe("3way_rrf")
        expect(childVec.hits.length).toBe(1)
        expect(childVec.hits[0]!.uri).toBe(targetUri)
        expect(childVec.hits[0]!.sessionId).toBe("ses_child_audit")
        expect(childVec.hits[0]!.lanes).toContain("vector")
      } finally {
        roDb.close()
      }
    } finally {
      db.close()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("12. MAJOR #6: scope='session' without sessionId fails closed in queryRrfRecall and throws ValidationError in tool-router & MCP; whitespace-only sessionId rejected", async () => {
    const tmpDir = makeTmpDir()
    const archiveDir = path.join(tmpDir, ".session-archive")
    const sqlitePath = path.join(archiveDir, "index.sqlite")
    const db = initSyncDatabase(sqlitePath)
    try {
      ensureSemanticDigestSchema(db)
      seedBaseSessions(db, archiveDir)
      syncIncrementalFtsIndex(db, { archiveDir, canonicalRoot: tmpDir })
      db.close()

      const roDb = openReadOnlyIndexDatabase(sqlitePath)
      try {
        const failClosed = queryRrfRecall(roDb, {
          query: "Control Plane Auth Coordination",
          scope: "session",
        })
        expect(failClosed.hits).toEqual([])
        expect(failClosed.matchedCount).toBe(0)
        expect(failClosed.targetSessionId).toBeNull()

        const whitespaceClosed = queryRrfRecall(roDb, {
          query: "Control Plane Auth Coordination",
          scope: "session",
          sessionId: "   ",
        })
        expect(whitespaceClosed.hits).toEqual([])
      } finally {
        roDb.close()
      }

      // tool-router.ts ValidationError on scope="session" without sessionId and on whitespace-only sessionId
      type RegisteredToolExec = (input: Record<string, unknown>, ctx?: { sessionID?: string }) => Promise<{ content: string; metadata: Record<string, unknown> }>
      const registeredTools = new Map<string, { execute: RegisteredToolExec }>()
      const fakeCtx = {
        tool: {
          transform: async (cb: (editor: { namespace: () => void; add: (def: { name: string; execute: RegisteredToolExec }) => void }) => void) => {
            cb({ namespace: () => {}, add: (def) => registeredTools.set(def.name, { execute: def.execute }) })
          },
        },
      } as unknown as Plugin.Context
      const valve = new WorkingSetValve({ readOnlyArchiveDir: archiveDir, canonicalRoot: tmpDir })
      const bg = createBackgroundWorker({
        canonicalRoot: tmpDir, activeWorktreeRoot: tmpDir, projectID: "proj_ctl5", archiveDir,
        dbPath: path.join(tmpDir, "missing-host.db"), indexDbPath: sqlitePath, valve,
        pendingSignals: new Map(), getRpcHandle: () => null,
      })
      await registerSubstrateTools(fakeCtx, {
        activeWorktreeRoot: tmpDir, dbPath: path.join(tmpDir, "missing-host.db"), indexDbPath: sqlitePath,
        codemode: true, valve, backgroundWorker: bg,
      })
      const recallTool = registeredTools.get("recall")!
      await expect(
        recallTool.execute({ action: "query", query: "Control Plane", scope: "session" }, {}),
      ).rejects.toBeInstanceOf(ValidationError)
      await expect(
        recallTool.execute({ action: "query", query: "Control Plane", sessionId: "   " }, {}),
      ).rejects.toBeInstanceOf(ValidationError)

      // daemon/mcp.ts JSON-RPC -32602 ValidationError
      const mcp = createDaemonMcpHandler({ projectRoot: tmpDir, indexDbPath: sqlitePath, archiveDir })
      const noSessMcp = await mcp.handleRequest({
        jsonrpc: "2.0",
        id: 201,
        method: "tools/call",
        params: { name: "substrate_recall", arguments: { action: "query", query: "Control Plane", scope: "session" } },
      })
      expect(noSessMcp?.error?.code).toBe(-32602)

      const wsSessMcp = await mcp.handleRequest({
        jsonrpc: "2.0",
        id: 202,
        method: "tools/call",
        params: { name: "substrate_recall", arguments: { action: "query", query: "Control Plane", sessionId: "   " } },
      })
      expect(wsSessMcp?.error?.code).toBe(-32602)
    } finally {
      try { db.close() } catch {}
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
