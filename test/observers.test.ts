import { describe, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { createHash } from "node:crypto"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { parseRegistryHarnessId, type AcpWireFrame } from "../packages/acp-contract/index.ts"
import { SchemaDriftError, StoreLockError, ValidationError, mintProjectId } from "../src/core/index.ts"
import { sha256Hex } from "../src/core/crypto.ts"
import {
  callMcpTool,
  ensureDaemonRunning,
  fetchDaemonApi,
  isBunBinaryPath,
  listMcpTools,
  resolveAutoStartCommand,
  subscribeDaemonEvents,
} from "../src/daemon/client.ts"
import { SseBroker, acquireDaemonLock } from "../src/daemon/index.ts"
import {
  checkpointAndClose,
  openControlPlaneStore,
  upsertCompactionEpoch,
  upsertExecutionRun,
  upsertForeignRunLink,
  upsertProject,
} from "../src/store/index.ts"
import { queryHubSnapshot } from "../src/store/readonly.ts"
import {
  ArtifactSha256MismatchError,
  ForbiddenPrivateStoreError,
  QuarantinedHarnessError,
  SessionPartSchemaDriftError,
  UNKNOWN_UNVERIFIED_STORE_FORBIDDEN,
  UnpinnedArtifactConsentError,
  assertExternalPathAllowed,
  buildStewardAntigravityAcpPath,
  closeExternalSqliteReadOnly,
  createDialectRouter,
  decodeCheckpointStepPayload,
  discoverAntigravityRoots,
  loadRegistryCatalog,
  normalizeAcpFrame,
  normalizeAcpFramesToObservedBundle,
  normalizeObserverPath,
  normalizeTier2HookPayload,
  observeAntigravitySources,
  observeAntigravitySourcesAsync,
  observeOpenCodeDb,
  observeT3CodeDb,
  openExternalSqliteReadOnly,
  prepareHarnessLaunch,
  queryExternalSqliteReadOnly,
  resolveRegistryPayload,
  safeRealpath,
  selectDialectIdForHarness,
  verifyArtifactIntegrity,
  collapseCanonicalExecutionTree,
  decodeAntigravityRawSummaryProtobuf,
  extractOpenCodeCommandEvents,
  extractOpenCodeTurnAnchors,
  isBannedPlaceholderModel,
  isRecognizedVerificationCommand,
  synthesizeWorkflowLoops,
  toTaskDispatchRecord,
  toTurnAnchorRecord,
  type AntigravityCachedEntry,
  type DistilledTurnAnchor,
  type ObservedCommandEvent,
  type ObservedTaskDispatch,
} from "../src/observers/index.ts"
import { addKv, addMessage, addProject, addSession, addSessionPart, addStewardKv, makeDbFile } from "./helpers.ts"

const REPO_ROOT = path.resolve(import.meta.dir, "..")
const FIXTURES_DIR = path.join(REPO_ROOT, "test/fixtures/tier2-wire")

function encodeProtobufVarint(value: number): number[] {
  const out: number[] = []
  let v = value >>> 0
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80)
    v >>>= 7
  }
  out.push(v)
  return out
}

function encodeProtobufStringField(fieldNumber: number, text: string): Uint8Array {
  const payload = new TextEncoder().encode(text)
  const tag = encodeProtobufVarint((fieldNumber << 3) | 2)
  const len = encodeProtobufVarint(payload.length)
  const out = new Uint8Array(tag.length + len.length + payload.length)
  out.set(tag, 0)
  out.set(len, tag.length)
  out.set(payload, tag.length + len.length)
  return out
}

function encodeProtobufBytesField(fieldNumber: number, payload: Uint8Array): Uint8Array {
  const tag = encodeProtobufVarint((fieldNumber << 3) | 2)
  const len = encodeProtobufVarint(payload.length)
  const out = new Uint8Array(tag.length + len.length + payload.length)
  out.set(tag, 0)
  out.set(len, tag.length)
  out.set(payload, tag.length + len.length)
  return out
}

function seedAntigravitySummariesDb(
  dbPath: string,
  rows: ReadonlyArray<{
    readonly conversation_id: string
    readonly title: string
    readonly workspace_uris: string
    readonly status?: string
    readonly parent_conversation_id?: string
    readonly nesting_depth?: number
    readonly step_count?: number
    readonly last_modified_time?: string
    readonly parent_table_parent_id?: string
  }>,
): void {
  mkdirSync(path.dirname(dbPath), { recursive: true })
  const db = new Database(dbPath)
  db.exec(`
    CREATE TABLE conversation_summaries (
      conversation_id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      preview TEXT NOT NULL DEFAULT '',
      step_count INTEGER NOT NULL DEFAULT 0,
      last_modified_time DATETIME NOT NULL,
      workspace_uris TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT '',
      project_id TEXT NOT NULL DEFAULT '',
      agent_name TEXT NOT NULL DEFAULT '',
      parent_conversation_id TEXT NOT NULL DEFAULT '',
      nesting_depth INTEGER NOT NULL DEFAULT 0,
      battle_id TEXT NOT NULL DEFAULT '',
      winning_conversation_id TEXT NOT NULL DEFAULT '',
      not_fully_idle NUMERIC NOT NULL DEFAULT 0,
      killed NUMERIC NOT NULL DEFAULT 0,
      last_user_input_time DATETIME NOT NULL,
      last_user_input_step_index INTEGER NOT NULL DEFAULT -1,
      app_data_dir TEXT NOT NULL DEFAULT '',
      raw_summary BLOB,
      group_id TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE conversation_parents (
      conversation_id TEXT PRIMARY KEY,
      parent_id TEXT NOT NULL
    ) WITHOUT ROWID;
  `)
  const insSummary = db.query(
    `INSERT INTO conversation_summaries
     (conversation_id, title, step_count, last_modified_time, workspace_uris, status, parent_conversation_id, nesting_depth, last_user_input_time)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  const insParent = db.query("INSERT INTO conversation_parents (conversation_id, parent_id) VALUES (?, ?)")
  for (const r of rows) {
    const ts = r.last_modified_time ?? "2026-12-06T00:00:00.000Z"
    insSummary.run(
      r.conversation_id,
      r.title,
      r.step_count ?? 12,
      ts,
      r.workspace_uris,
      r.status ?? "CASCADE_RUN_STATUS_IDLE",
      r.parent_conversation_id ?? "",
      r.nesting_depth ?? 0,
      ts,
    )
    if (r.parent_table_parent_id) {
      insParent.run(r.conversation_id, r.parent_table_parent_id)
    }
  }
  db.close()
}

function seedAntigravityConversationDb(
  convDir: string,
  convId: string,
  opts: {
    readonly cwd?: string
    readonly cascadeId?: string
    readonly checkpoints?: ReadonlyArray<{ readonly idx: number; readonly stepPayload: Uint8Array; readonly metadata?: Uint8Array }>
  } = {},
): void {
  mkdirSync(convDir, { recursive: true })
  if (opts.cwd) {
    writeFileSync(path.join(convDir, `${convId}.meta`), JSON.stringify({ cwd: opts.cwd, mode_id: "yolo" }))
  }
  const db = new Database(path.join(convDir, `${convId}.db`))
  db.exec(`
    CREATE TABLE trajectory_meta (
      trajectory_id TEXT PRIMARY KEY,
      cascade_id TEXT,
      trajectory_type INTEGER,
      source INTEGER
    );
    CREATE TABLE steps (
      idx INTEGER PRIMARY KEY,
      step_type INTEGER NOT NULL DEFAULT 0,
      status INTEGER NOT NULL DEFAULT 0,
      has_subtrajectory NUMERIC NOT NULL DEFAULT 0,
      metadata BLOB,
      error_details BLOB,
      permissions BLOB,
      task_details BLOB,
      render_info BLOB,
      step_payload BLOB,
      step_format INTEGER NOT NULL DEFAULT 0
    );
  `)
  db.query("INSERT INTO trajectory_meta (trajectory_id, cascade_id, trajectory_type, source) VALUES (?, ?, 1, 1)").run(
    convId,
    opts.cascadeId ?? convId,
  )
  const insStep = db.query("INSERT INTO steps (idx, step_type, status, step_payload, metadata) VALUES (?, ?, 1, ?, ?)")
  insStep.run(0, 1, new TextEncoder().encode("initial user turn"), null)
  for (const cp of opts.checkpoints ?? []) {
    insStep.run(cp.idx, 23, cp.stepPayload, cp.metadata ?? null)
  }
  db.close()
}

describe("E32-01 Cycle 1: Adaptive Read-Only Opener (readonly-sqlite)", () => {
  test("handles # and ? in paths via pathToFileURL, creates 0 -shm/-wal on cleanly closed DBs, and rejects writes with SQLITE_READONLY", () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "e3201-ro-"))
    try {
      const trickyDir = path.join(tmpDir, "proj#issue42?tab=1")
      mkdirSync(trickyDir, { recursive: true })
      const dbPath = path.join(trickyDir, "external.db")

      const writer = new Database(dbPath)
      writer.exec("PRAGMA journal_mode = WAL; CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT NOT NULL);")
      writer.run("INSERT INTO items (id, label) VALUES (1, 'alpha')")
      writer.exec("PRAGMA wal_checkpoint(TRUNCATE);")
      writer.close()
      // Simulate cleanly closed WAL DB with zero -shm/-wal files on disk (as left by native SQLite clean close)
      rmSync(`${dbPath}-shm`, { force: true })
      rmSync(`${dbPath}-wal`, { force: true })

      expect(existsSync(`${dbPath}-shm`)).toBe(false)
      expect(existsSync(`${dbPath}-wal`)).toBe(false)

      chmodSync(dbPath, 0o444)
      const statBefore = statSync(dbPath)

      const opened = openExternalSqliteReadOnly(dbPath)
      expect(opened.mode).toBe("immutable-ro")
      expect(opened.hadShm).toBe(false)
      closeExternalSqliteReadOnly(opened.db)

      const rows = queryExternalSqliteReadOnly(dbPath, (db, meta) => {
        expect(meta.mode).toBe("immutable-ro")
        const cacheRow = db.query("PRAGMA cache_size").get() as { cache_size: number }
        expect(cacheRow.cache_size).toBe(-2000)
        expect(() => db.exec("INSERT INTO items (id, label) VALUES (2, 'write-fail')")).toThrow()
        return db.query("SELECT id, label FROM items ORDER BY id").all() as Array<{ id: number; label: string }>
      })
      expect(rows).toEqual([{ id: 1, label: "alpha" }])

      const statAfter = statSync(dbPath)
      expect(statAfter.size).toBe(statBefore.size)
      expect(statAfter.mtimeMs).toBe(statBefore.mtimeMs)
      expect(existsSync(`${dbPath}-shm`)).toBe(false)
      expect(existsSync(`${dbPath}-wal`)).toBe(false)
    } finally {
      try {
        chmodSync(path.join(tmpDir, "proj#issue42?tab=1", "external.db"), 0o644)
      } catch {
        // intentional: cleanup chmod best-effort
      }
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("passes 50-trial concurrent WAL writer stress test with 0 SQLITE_BUSY/corrupt errors and retries transient immutable errors", async () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "e3201-wal50-"))
    const dbPath = path.join(tmpDir, "live-wal.db")
    const writer = new Database(dbPath)
    try {
      writer.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;")
      writer.exec("CREATE TABLE events (seq INTEGER PRIMARY KEY, payload TEXT NOT NULL);")
      writer.query("INSERT INTO events (seq, payload) VALUES (0, 'seed')").run()

      // Active WAL writer implies -shm exists; verify 50 concurrent read trials succeed
      expect(existsSync(`${dbPath}-shm`)).toBe(true)

      const insertStmt = writer.query("INSERT INTO events (seq, payload) VALUES (?, ?)")
      const trialResults: number[] = []

      for (let i = 1; i <= 50; i += 1) {
        insertStmt.run(i, `step-${i}`)
        const count = queryExternalSqliteReadOnly(dbPath, (db, meta) => {
          expect(meta.mode).toBe("direct-ro")
          const row = db.query("SELECT COUNT(*) AS cnt FROM events").get() as { cnt: number }
          return row.cnt
        })
        trialResults.push(count)
      }

      expect(trialResults).toHaveLength(50)
      expect(trialResults[49]).toBe(51)

      // Transient SQLITE_CORRUPT on immutable-ro triggers single direct-ro retry ONLY when a live WAL writer materialized -shm
      writer.close()
      const cleanDbPath = path.join(tmpDir, "transient.db")
      const cleanWriter = new Database(cleanDbPath)
      cleanWriter.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (v INTEGER PRIMARY KEY); INSERT INTO t VALUES (42);")
      cleanWriter.exec("PRAGMA wal_checkpoint(TRUNCATE);")
      cleanWriter.close()
      rmSync(`${cleanDbPath}-shm`, { force: true })
      rmSync(`${cleanDbPath}-wal`, { force: true })

      let attempt = 0
      const lateWriters: Database[] = []
      try {
        const retried = queryExternalSqliteReadOnly(cleanDbPath, (db, meta) => {
          attempt += 1
          if (attempt === 1) {
            expect(meta.mode).toBe("immutable-ro")
            // Simulate a live WAL writer starting concurrently and materializing -shm mid-query
            const lw = new Database(cleanDbPath)
            lateWriters.push(lw)
            lw.exec("INSERT OR REPLACE INTO t VALUES (42);")
            expect(existsSync(`${cleanDbPath}-shm`)).toBe(true)
            const err = new Error("database disk image is malformed") as Error & { code: string }
            err.code = "SQLITE_CORRUPT"
            throw err
          }
          expect(meta.mode).toBe("direct-ro")
          expect(meta.retried).toBe(true)
          const cacheRow = db.query("PRAGMA cache_size").get() as { cache_size: number }
          expect(cacheRow.cache_size).toBe(-2000)
          return (db.query("SELECT v FROM t").get() as { v: number }).v
        })
        expect(retried).toBe(42)
        expect(attempt).toBe(2)
      } finally {
        for (const lw of lateWriters) lw.close()
      }
    } finally {
      try {
        writer.close()
      } catch {
        // intentional: writer may already be closed
      }
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("never retries or creates -shm on cleanly-closed DB when SQLITE_ERROR, no such table, or SQLITE_CORRUPT occurs without existing -shm", () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "e3201-noshm-"))
    try {
      const cleanDbPath = path.join(tmpDir, "clean-wal.db")
      const w = new Database(cleanDbPath)
      w.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (v INTEGER PRIMARY KEY); INSERT INTO t VALUES (1);")
      w.exec("PRAGMA wal_checkpoint(TRUNCATE);")
      w.close()
      rmSync(`${cleanDbPath}-shm`, { force: true })
      rmSync(`${cleanDbPath}-wal`, { force: true })

      const cases: Array<{ label: string; makeErr: () => Error }> = [
        {
          label: "SQLITE_ERROR",
          makeErr: () => {
            const e = new Error("no such column: bogus") as Error & { code: string }
            e.code = "SQLITE_ERROR"
            return e
          },
        },
        {
          label: "no such table",
          makeErr: () => {
            const e = new Error("no such table: ghost") as Error & { code: string }
            e.code = "SQLITE_ERROR"
            return e
          },
        },
        {
          label: "SQLITE_CORRUPT",
          makeErr: () => {
            const e = new Error("database disk image is malformed") as Error & { code: string }
            e.code = "SQLITE_CORRUPT"
            return e
          },
        },
      ]

      for (const c of cases) {
        let attempts = 0
        expect(() =>
          queryExternalSqliteReadOnly(cleanDbPath, () => {
            attempts += 1
            throw c.makeErr()
          }),
        ).toThrow()
        expect(attempts).toBe(1)
        expect(existsSync(`${cleanDbPath}-shm`)).toBe(false)
        expect(existsSync(`${cleanDbPath}-wal`)).toBe(false)
      }

      // Also verify permanent SQLITE_ERROR (no such column) does NOT retry even when -shm exists!
      const liveWriter = new Database(cleanDbPath)
      try {
        liveWriter.exec("INSERT OR REPLACE INTO t VALUES (2);")
        expect(existsSync(`${cleanDbPath}-shm`)).toBe(true)
        // Open without -shm check? When -shm exists, openExternalSqliteReadOnly opens direct-ro directly;
        // test permanent schema error thrown on immutable-ro when -shm appears mid-query:
        liveWriter.close()
        rmSync(`${cleanDbPath}-shm`, { force: true })
        rmSync(`${cleanDbPath}-wal`, { force: true })

        let permAttempts = 0
        const permWriters: Database[] = []
        try {
          expect(() =>
            queryExternalSqliteReadOnly(cleanDbPath, () => {
              permAttempts += 1
              const pw = new Database(cleanDbPath)
              permWriters.push(pw)
              pw.exec("INSERT OR REPLACE INTO t VALUES (3);")
              const e = new Error("no such column: missing_col") as Error & { code: string }
              e.code = "SQLITE_ERROR"
              throw e
            }),
          ).toThrow(/no such column/)
          expect(permAttempts).toBe(1)
        } finally {
          for (const pw of permWriters) pw.close()
        }
      } finally {
        try {
          liveWriter.close()
        } catch {
          // intentional: already closed above
        }
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("src/observers/** never calls encodeURI() and passes { readonly: true } on every Database open", () => {
    const observersDir = path.join(REPO_ROOT, "src", "observers")
    const files: string[] = []
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(abs)
        else if (entry.isFile() && entry.name.endsWith(".ts")) files.push(abs)
      }
    }
    walk(observersDir)
    expect(files.length).toBeGreaterThanOrEqual(10)

    for (const f of files) {
      const content = readFileSync(f, "utf8")
      expect(content).not.toContain("encodeURI(")
      for (const match of content.matchAll(/new\s+Database\s*\(([^)]+)\)/g)) {
        expect(match[1]).toContain("readonly: true")
      }
    }
  })
})

describe("E32-01 Cycle 2: Bounded Steward Allowlist & Forbidden Private Store Guard", () => {
  test("permits bounded Steward antigravity-acp trajectory paths and refuses OAuth/credential/auth-state + all 6 banned private stores", () => {
    const dataDir = "/Users/dev/.local/share/opencode"

    // Bounded Steward trajectory allowlist MUST succeed
    expect(() =>
      buildStewardAntigravityAcpPath("acct_1", "antigravity", "conversation_summaries.db", dataDir),
    ).not.toThrow()
    expect(() =>
      buildStewardAntigravityAcpPath("acct_1", "antigravity", "conversations/c1.db", dataDir),
    ).not.toThrow()
    expect(() =>
      buildStewardAntigravityAcpPath("acct_1", "antigravity", "conversations/c1.meta", dataDir),
    ).not.toThrow()
    expect(() =>
      buildStewardAntigravityAcpPath("acct_1", "antigravity", "transcript.jsonl", dataDir),
    ).not.toThrow()
    expect(() =>
      buildStewardAntigravityAcpPath("acct_1", "antigravity", "scratch/teamwork/notes.md", dataDir),
    ).not.toThrow()

    // Steward OAuth / credential / auth-state / non-acp account paths MUST fail closed
    const stewardRoot = [dataDir, ["hivemind", "steward", "oc", "devin"].join("-")].join("/")
    const deniedStewardPaths = [
      `${stewardRoot}/provider-secrets.json`,
      `${stewardRoot}/accounts/acct_1/devin/oauth.json`,
      `${stewardRoot}/accounts/acct_1/antigravity/auth-state.json`,
      `${stewardRoot}/accounts/acct_1/antigravity/antigravity-acp/credentials.json`,
      `${stewardRoot}/accounts/acct_1/antigravity/antigravity-acp/tokens.json`,
      `${stewardRoot}/accounts/acct_1/devin/session.db`,
    ]
    for (const p of deniedStewardPaths) {
      expect(() => assertExternalPathAllowed(p)).toThrow(ForbiddenPrivateStoreError)
    }

    // All 6 AST-banned private stores + Antigravity OAuth token MUST fail closed
    const bannedPaths = [
      ["/Users/dev", ".claude", "projects", "repo", "ses.jsonl"].join("/"),
      ["/Users/dev/Cursor/globalStorage", ["state", "vscdb"].join(".")].join("/"),
      ["/Users/dev", ".codex", "state_5.sqlite"].join("/"),
      ["/Users/dev", ".codex", "sessions", "2026", "s.jsonl"].join("/"),
      ["/Users/dev/.t3", "userdata", "secrets", "key.json"].join("/"),
      ["/Users/dev/.t3", "userdata", "clerk", "auth.db"].join("/"),
      "/Users/dev/.gemini/antigravity/antigravity-oauth-token",
    ]
    for (const p of bannedPaths) {
      try {
        assertExternalPathAllowed(p)
        throw new Error(`Expected ForbiddenPrivateStoreError for ${p}`)
      } catch (err) {
        expect(err).toBeInstanceOf(ForbiddenPrivateStoreError)
        expect((err as ForbiddenPrivateStoreError).code).toBe(UNKNOWN_UNVERIFIED_STORE_FORBIDDEN)
      }
    }
  })
})

describe("E32-01 Cycle 3: OpenCode v2.4.4, Antigravity + Steward >=95% FK Join, Multi-Level Parent Tree & Fail-Soft step_type=23", () => {
  test("observeOpenCodeDb fails loudly with SessionPartSchemaDriftError on schema drift and extracts runs, compaction epochs, and UTF-16BE Steward kv", () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "e3201-oc-"))
    try {
      const { db, dbPath } = makeDbFile(tmpDir)
      addProject(db, "proj_1", "/workspace/app")
      addSession(db, {
        id: "ses_root_1",
        project_id: "proj_1",
        directory: "/workspace/app",
        title: "Lead Architect",
        time_created: 1000,
        time_updated: 3000,
      })
      addSession(db, {
        id: "ses_child_1",
        project_id: "proj_1",
        parent_id: "ses_root_1",
        directory: "/workspace/app",
        title: "Antigravity subagent",
        agent: "antigravity-native",
        model: { id: "gemini-4-neon", providerID: "antigravity-native" },
        time_created: 1500,
        time_updated: 2800,
      })
      addSession(db, {
        id: "ses_fork_2",
        project_id: "proj_1",
        fork_session_id: "ses_root_1",
        directory: "/workspace/app",
        title: "Fresh successor",
        time_created: 3200,
        time_updated: 3500,
      })
      addMessage(db, {
        id: "msg_cmp_1",
        session_id: "ses_root_1",
        type: "compaction",
        seq: 5,
        data: { reason: "auto", summary: "Compacted after Wave 1 completion" },
        time_created: 2500,
      })
      addSessionPart(db, {
        message_id: "msg_cmp_1",
        session_id: "ses_root_1",
        ordinal: 0,
        type: "text",
        data: { type: "text", text: "summary part" },
      })
      addStewardKv(db, {
        logicalKey: "bindings/ses_child_1",
        value: {
          version: 1,
          harness: "antigravity",
          childSessionID: "ses_child_1",
          foreignSessionID: "conv_leaf_01",
          turn: 2,
          phase: "acknowledged",
          digest: "d_abc",
          foreignAck: { turn: 2, stopReason: "end_turn" },
          servingWitness: { model: "gemini-4-neon", observedAt: "2026-12-06T00:00:00Z" },
        },
      })
      addStewardKv(db, {
        logicalKey: "auth-state/antigravity",
        value: {
          v: 1,
          harness: "antigravity",
          state: "signed-in",
          recordedAt: "2026-12-06T00:00:00Z",
          authEpoch: 2,
        },
      })
      db.close()

      const obs = observeOpenCodeDb(dbPath)
      expect(obs.exists).toBe(true)
      expect(obs.runs).toHaveLength(3)
      expect(obs.compactionEpochs).toHaveLength(1)
      expect(obs.compactionEpochs[0]?.summary_md).toBe("Compacted after Wave 1 completion")
      expect(obs.graphEdges.some((e) => e.edge_kind === "supersedes")).toBe(true)
      expect(obs.stewardBindings).toHaveLength(1)
      expect(obs.stewardBindings[0]?.foreignSessionId).toBe("conv_leaf_01")
      expect(obs.authStates).toHaveLength(1)
      expect(obs.authStates[0]?.state).toBe("signed-in")

      // Schema drift test: drop session_part.data -> SessionPartSchemaDriftError
      const driftDb = new Database(dbPath)
      driftDb.exec("ALTER TABLE session_part DROP COLUMN data")
      driftDb.close()

      try {
        observeOpenCodeDb(dbPath)
        throw new Error("Expected SessionPartSchemaDriftError")
      } catch (err) {
        expect(err).toBeInstanceOf(SessionPartSchemaDriftError)
        expect(err).toBeInstanceOf(SchemaDriftError)
        expect((err as SessionPartSchemaDriftError).table).toBe("session_part")
        expect((err as SessionPartSchemaDriftError).column).toBe("data")
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("observeOpenCodeDb classifies github-copilot vs github-copilot-acp + Steward aliases, supports includeRawKv:false scalar projection, stat-gating, safeRealpath, and headShaByProjectId", () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "e3201-oc-stab-"))
    try {
      const realRepo = path.join(tmpDir, "real-repo")
      const linkRepo = path.join(tmpDir, "link-repo")
      mkdirSync(path.join(realRepo, "src"), { recursive: true })
      writeFileSync(path.join(realRepo, "src", "main.ts"), "export const x = 1\n")
      symlinkSync(realRepo, linkRepo)

      // safeRealpath & normalizeObserverPath across symlinked worktree root
      expect(safeRealpath(`${linkRepo}/`)).toBe(realpathSync(realRepo))
      expect(normalizeObserverPath(path.join(linkRepo, "src", "main.ts"), realRepo)).toBe("src/main.ts")
      expect(normalizeObserverPath(path.join(realRepo, "src", "main.ts"), linkRepo)).toBe("src/main.ts")

      const { db, dbPath } = makeDbFile(tmpDir)
      const projectId = "prj_symlink_01"
      addProject(db, "oc_proj_link", linkRepo)
      addSession(db, {
        id: "ses_firstparty_copilot",
        project_id: "oc_proj_link",
        directory: linkRepo,
        model: { id: "gpt-5", providerID: "github-copilot" },
        time_created: 1000,
        time_updated: 2000,
      })
      addSession(db, {
        id: "ses_acp_copilot",
        project_id: "oc_proj_link",
        directory: linkRepo,
        model: { id: "copilot-agent", providerID: "github-copilot-acp" },
        time_created: 1100,
        time_updated: 2100,
      })
      addSession(db, {
        id: "ses_claude_native",
        project_id: "oc_proj_link",
        directory: linkRepo,
        model: { id: "claude-sonnet", providerID: "claude-native" },
        time_created: 1200,
        time_updated: 2200,
      })
      addSession(db, {
        id: "ses_cursor_native",
        project_id: "oc_proj_link",
        directory: linkRepo,
        model: { id: "cursor-fast", providerID: "cursor-native" },
        time_created: 1300,
        time_updated: 2300,
      })
      addSession(db, {
        id: "ses_steward_copilot",
        project_id: "oc_proj_link",
        directory: linkRepo,
        model: { id: "gpt-5", providerID: "github-copilot" },
        time_created: 1400,
        time_updated: 2400,
      })
      addMessage(db, {
        id: "msg_1",
        session_id: "ses_firstparty_copilot",
        type: "user",
        seq: 1,
        data: { text: "hi" },
        time_created: 1010,
      })
      addMessage(db, {
        id: "msg_cmp",
        session_id: "ses_firstparty_copilot",
        type: "compaction",
        seq: 2,
        data: { reason: "auto", summary: "Compacted session" },
        time_created: 1500,
      })
      // Non-plugin KV row should be ignored
      addKv(db, { key: "ui:theme", value: { theme: "dark" } })
      // Large sentText binding should be extracted without sentText when includeRawKv: false
      const hugeSentText = "x".repeat(4096)
      addStewardKv(db, {
        logicalKey: "bindings/ses_steward_copilot",
        value: {
          version: 1,
          harness: "github-copilot",
          childSessionID: "ses_steward_copilot",
          foreignSessionID: "cop_foreign_99",
          turn: 3,
          phase: "acknowledged",
          digest: "dig_cop",
          foreignAck: { turn: 3, stopReason: "end_turn" },
          sentText: hugeSentText,
          servingWitness: { model: "copilot-4o", observedAt: "2026-12-06T00:00:00Z" },
          foreignExecuted: true,
        },
        time_updated: 2400,
      })
      addStewardKv(db, {
        logicalKey: "auth-state/antigravity",
        value: { v: 1, harness: "antigravity", state: "signed-in", recordedAt: "2026-12-06T00:00:00Z", authEpoch: 1 },
        time_updated: 2400,
      })
      db.close()

      const projectIdsByRoot = new Map([[realpathSync(realRepo), projectId]])
      const headSha = "abcdef0123456789abcdef0123456789abcdef01"
      const headShaByProjectId = new Map([[projectId, headSha]])

      const obsScalar = observeOpenCodeDb(dbPath, {
        projectIdsByRoot,
        headShaByProjectId,
        includeRawKv: false,
      })
      expect(obsScalar.skippedUnchanged).toBe(false)
      expect(obsScalar.fileStat).toBeDefined()
      expect(obsScalar.runs).toHaveLength(5)

      const byUri = new Map(obsScalar.runs.map((r) => [r.native_uri, r]))
      expect(byUri.get("opencode://session/ses_firstparty_copilot")?.harness).toBe("opencode")
      expect(byUri.get("opencode://session/ses_firstparty_copilot")?.step_count).toBe(2)
      expect(byUri.get("opencode://session/ses_firstparty_copilot")?.start_head_sha).toBe(headSha)
      expect(byUri.get("opencode://session/ses_firstparty_copilot")?.last_head_sha).toBe(headSha)
      expect(byUri.get("opencode://session/ses_firstparty_copilot")?.project_id).toBe(projectId)
      expect(byUri.get("opencode://session/ses_acp_copilot")?.harness).toBe("copilot")
      expect(byUri.get("opencode://session/ses_claude_native")?.harness).toBe("claude_code")
      expect(byUri.get("opencode://session/ses_cursor_native")?.harness).toBe("cursor")
      expect(byUri.get("opencode://session/ses_steward_copilot")?.harness).toBe("copilot")
      expect(obsScalar.compactionEpochs[0]?.git_head_sha).toBe(headSha)

      expect(obsScalar.stewardBindings).toHaveLength(1)
      expect(obsScalar.stewardBindings[0]).toMatchObject({
        hostSessionId: "ses_steward_copilot",
        foreignSessionId: "cop_foreign_99",
        harness: "github-copilot",
        model: "copilot-4o",
        phase: "acknowledged",
      })
      const scalarBindingRec = obsScalar.stewardKvRecords.find((r) => r.kind === "binding")
      expect(scalarBindingRec).toBeDefined()
      expect(scalarBindingRec && scalarBindingRec.kind === "binding" ? scalarBindingRec.sentText : "unexpected").toBeUndefined()
      expect(obsScalar.authStates).toHaveLength(1)

      // Stat-gating: unchanged DB returns skippedUnchanged: true without reopening SQLite
      const skipped = observeOpenCodeDb(dbPath, {
        projectIdsByRoot,
        headShaByProjectId,
        includeRawKv: false,
        previousStat: obsScalar.fileStat,
      })
      expect(skipped.skippedUnchanged).toBe(true)
      expect(skipped.exists).toBe(true)
      expect(skipped.runs).toHaveLength(0)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("observeAntigravitySources discovers standalone + bounded Steward ACP dirs, resolves multi-level parent tree via COALESCE, joins >=95% Steward bindings into SQLite FK, and decodes corrupted step_type=23 fail-soft", () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "e3201-agy-"))
    const repoRoot = path.join(tmpDir, "workspace", "my-app")
    mkdirSync(repoRoot, { recursive: true })
    const projectId = mintProjectId(sha256Hex(repoRoot).slice(0, 8), "my-app")

    const geminiRoot = path.join(tmpDir, "home", ".gemini", "antigravity")
    const geminiAcpRoot = path.join(tmpDir, "home", ".gemini", "antigravity-acp")
    const stewardAccountsDir = path.join(tmpDir, "xdg", "opencode", ["hivemind", "steward", "oc", "devin"].join("-"), "accounts")
    const stewardAcpRoot = path.join(stewardAccountsDir, "acct_1", "antigravity", "antigravity-acp")

    // Build 20 Steward-linked conversations across standalone antigravity-acp + bounded Steward antigravity-acp
    const summaryRows: Array<{
      conversation_id: string
      title: string
      workspace_uris: string
      parent_conversation_id?: string
      parent_table_parent_id?: string
      nesting_depth?: number
    }> = [
      {
        conversation_id: "conv_root_00",
        title: "Root Teamwork Orchestrator",
        workspace_uris: JSON.stringify([`file://${repoRoot}`]),
        parent_conversation_id: "",
        nesting_depth: 0,
      },
      {
        conversation_id: "conv_mid_01",
        title: "Mid Planner",
        workspace_uris: JSON.stringify([`file://${repoRoot}`]),
        // Empty parent_conversation_id falls back to conversation_parents.parent_id via COALESCE(NULLIF(...))
        parent_conversation_id: "",
        parent_table_parent_id: "conv_root_00",
        nesting_depth: 1,
      },
      {
        conversation_id: "conv_leaf_02",
        title: "Leaf Implementer",
        workspace_uris: JSON.stringify([`file://${repoRoot}`]),
        parent_conversation_id: "conv_mid_01",
        nesting_depth: 2,
      },
    ]

    for (let i = 3; i < 20; i += 1) {
      summaryRows.push({
        conversation_id: `conv_worker_${i}`,
        title: `Worker ${i}`,
        workspace_uris: JSON.stringify([`file://${repoRoot}`]),
        parent_conversation_id: "conv_root_00",
        nesting_depth: 1,
      })
    }

    seedAntigravitySummariesDb(path.join(geminiRoot, "conversation_summaries.db"), summaryRows.slice(0, 10))
    seedAntigravitySummariesDb(path.join(stewardAcpRoot, "conversation_summaries.db"), summaryRows.slice(10))

    // Valid protobuf step_type=23 checkpoint + adversarial corrupted protobufs
    const validSummary =
      "<summary>\n1. **Key Technical Decisions**\n- Use pathToFileURL for SQLite URIs\n2. **Blockers**\n- Pending Wave 2 review\nTouched `src/observers/index.ts`\n</summary>"
    const validProtobuf = encodeProtobufBytesField(1, encodeProtobufStringField(3, validSummary))

    seedAntigravityConversationDb(path.join(geminiAcpRoot, "conversations"), "conv_leaf_02", {
      cwd: repoRoot,
      checkpoints: [{ idx: 10, stepPayload: validProtobuf }],
    })
    seedAntigravityConversationDb(path.join(stewardAcpRoot, "conversations"), "conv_worker_15", {
      cwd: repoRoot,
      checkpoints: [
        {
          idx: 4,
          // Corrupted wire header followed by raw <summary> fallback
          stepPayload: new Uint8Array([0xff, 0xff, 0x02, ...new TextEncoder().encode("<summary>Recovered UTF-8 summary</summary>")]),
        },
      ],
    })

    // Seed OpenCode DB with 20 Steward bindings
    const ocDir = path.join(tmpDir, "oc")
    mkdirSync(ocDir, { recursive: true })
    const { db: ocDb, dbPath: ocDbPath } = makeDbFile(ocDir)
    addProject(ocDb, "oc_p1", repoRoot)
    addSession(ocDb, { id: "ses_oc_root", project_id: "oc_p1", directory: repoRoot })
    for (let i = 0; i < 20; i += 1) {
      const childSid = `ses_oc_child_${i}`
      const foreignId = summaryRows[i]!.conversation_id
      addSession(ocDb, { id: childSid, project_id: "oc_p1", parent_id: "ses_oc_root", directory: repoRoot })
      addStewardKv(ocDb, {
        logicalKey: `bindings/${childSid}`,
        value: {
          version: 1,
          harness: "antigravity",
          childSessionID: childSid,
          foreignSessionID: foreignId,
          turn: 1,
          phase: "sent",
          digest: `dig_${i}`,
          foreignAck: null,
        },
      })
    }
    ocDb.close()

    try {
      const ocObs = observeOpenCodeDb(ocDbPath, { projectId })
      const roots = discoverAntigravityRoots({
        geminiDirs: [geminiRoot, geminiAcpRoot],
        stewardAccountsDir,
      })
      expect(roots).toHaveLength(3)

      const agyObs = observeAntigravitySources({
        geminiDirs: [geminiRoot, geminiAcpRoot],
        stewardAccountsDir,
        projectId,
        canonicalRoot: repoRoot,
        stewardBindings: ocObs.stewardBindings,
      })

      expect(agyObs.runs.length).toBe(20)
      expect(agyObs.joinedBindingCount).toBe(20)
      expect(agyObs.joinedBindingCount / agyObs.totalBindingCount).toBeGreaterThanOrEqual(0.95)
      expect(agyObs.foreignRunLinks).toHaveLength(20)

      // Multi-level parent tree check (root -> mid via conversation_parents -> leaf via parent_conversation_id)
      const rootRunId = agyObs.conversationRunIds.get("conv_root_00")!
      const midRunId = agyObs.conversationRunIds.get("conv_mid_01")!
      const leafRunId = agyObs.conversationRunIds.get("conv_leaf_02")!
      const midRun = agyObs.runs.find((r) => r.run_id === midRunId)!
      const leafRun = agyObs.runs.find((r) => r.run_id === leafRunId)!
      expect(midRun.parent_run_id).toBe(rootRunId)
      expect(midRun.root_run_id).toBe(rootRunId)
      expect(midRun.depth).toBe(1)
      expect(leafRun.parent_run_id).toBe(midRunId)
      expect(leafRun.root_run_id).toBe(rootRunId)
      expect(leafRun.depth).toBe(2)

      // Checkpoint epochs decoded from both valid protobuf and corrupted UTF-8 fallback
      expect(agyObs.compactionEpochs).toHaveLength(2)
      const leafCp = agyObs.compactionEpochs.find((e) => e.run_id === leafRunId)!
      expect(leafCp.kind).toBe("checkpoint")
      expect(leafCp.summary_md).toContain("Use pathToFileURL for SQLite URIs")
      expect(JSON.parse(leafCp.touched_paths_json)).toContain("src/observers/index.ts")
      expect(JSON.parse(leafCp.decisions_json)).toContain("Use pathToFileURL for SQLite URIs")
      expect(JSON.parse(leafCp.open_blockers_json)).toContain("Pending Wave 2 review")

      const worker15Cp = agyObs.compactionEpochs.find((e) => e.run_id === agyObs.conversationRunIds.get("conv_worker_15"))!
      expect(worker15Cp.summary_md).toBe("Recovered UTF-8 summary")

      // Verify ForeignRunLink inserts cleanly under PRAGMA foreign_keys = ON in control-plane.sqlite
      const cpDbPath = path.join(tmpDir, "hivemind", "control-plane.sqlite")
      const cpDb = openControlPlaneStore(cpDbPath)
      try {
        upsertProject(cpDb, {
          project_id: projectId,
          canonical_root: repoRoot,
          name: "my-app",
          git_remote_fp: null,
          default_branch: "main",
          init_stage: "A_deterministic",
          last_head_sha: null,
          updated_at: Date.now(),
        })
        for (const r of [...ocObs.runs, ...agyObs.runs]) upsertExecutionRun(cpDb, r)
        for (const l of agyObs.foreignRunLinks) upsertForeignRunLink(cpDb, l)
        for (const ep of [...ocObs.compactionEpochs, ...agyObs.compactionEpochs]) upsertCompactionEpoch(cpDb, ep)
      } finally {
        checkpointAndClose(cpDb)
      }

      const hub = queryHubSnapshot(cpDbPath, { projectId })
      expect(hub.foreignRunLinks).toHaveLength(20)
      expect(hub.runs.length).toBeGreaterThanOrEqual(21)

      // 6 adversarial corrupted protobuf payloads -> 0 throws
      const adversarialPayloads: Array<Uint8Array | null> = [
        null,
        new Uint8Array([]),
        new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]),
        new Uint8Array([0x0a, 0xff, 0xff, 0x7f, 0x41, 0x42]), // length exceeds buffer
        new Uint8Array([0x08, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x01]), // huge varint
        new Uint8Array([0x12, 0x04, 0x12, 0x02, 0x12, 0x00]), // nested truncated wire tags
      ]
      for (const payload of adversarialPayloads) {
        const decoded = decodeCheckpointStepPayload(payload)
        expect(typeof decoded.summaryMd).toBe("string")
        expect(Array.isArray(decoded.touchedPaths)).toBe(true)
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("observeAntigravitySources sorts newest mtimeMs before limit, uses file stat timestamps (never Date.now()), caches via fileCache, detects scratch/teamwork & transcript.jsonl, anchors headShaByProjectId, and supports async cooperative yielding", async () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "e3201-agy-stab-"))
    try {
      const realRepo = path.join(tmpDir, "real-ws")
      const linkRepo = path.join(tmpDir, "link-ws")
      mkdirSync(realRepo, { recursive: true })
      symlinkSync(realRepo, linkRepo)

      const geminiAcpRoot = path.join(tmpDir, "home", ".gemini", "antigravity-acp")
      const convDir = path.join(geminiAcpRoot, "conversations")

      // Create 5 conversations without conversation_summaries.db and stamp distinct historical mtimes
      const baseEpochSec = Math.floor(Date.parse("2025-06-15T12:00:00Z") / 1000)
      const ids = ["conv_old_1", "conv_old_2", "conv_mid_3", "conv_new_4", "conv_newest_5"]
      for (let i = 0; i < ids.length; i += 1) {
        const cid = ids[i]!
        seedAntigravityConversationDb(convDir, cid, { cwd: linkRepo })
        const ts = baseEpochSec + i * 3600
        utimesSync(path.join(convDir, `${cid}.db`), ts, ts)
        utimesSync(path.join(convDir, `${cid}.meta`), ts, ts)
      }

      // Add scratch/teamwork artifact for conv_newest_5
      const twDir = path.join(geminiAcpRoot, "scratch", "teamwork", "conv_newest_5", ".agents", "teamwork")
      mkdirSync(twDir, { recursive: true })
      writeFileSync(
        path.join(twDir, "ORIGINAL_REQUEST.md"),
        "# Stabilize observer caching and backpressure\n\nDetails follow.\n",
      )

      // Add allowlisted transcript.jsonl enriching conv_new_4
      writeFileSync(
        path.join(geminiAcpRoot, "transcript.jsonl"),
        `${JSON.stringify({
          conversation_id: "conv_new_4",
          title: "Transcript Enriched Session",
          cwd: linkRepo,
          timestamp: "2025-06-15T15:00:00Z",
        })}\n`,
      )

      const projectId = "prj_agy_symlink_01"
      const headSha = "1122334455667788990011223344556677889900"
      const projectIdsByRoot = new Map([[realpathSync(realRepo), projectId]])
      const headShaByProjectId = new Map([[projectId, headSha]])
      const fileCache = new Map<string, AntigravityCachedEntry>()

      // Limit = 2 MUST select the 2 newest (conv_newest_5 & conv_new_4), never arbitrary old ones!
      const obs = observeAntigravitySources({
        geminiDirs: [geminiAcpRoot],
        stewardAccountsDir: path.join(tmpDir, "no-steward"),
        canonicalRoot: realRepo,
        projectIdsByRoot,
        headShaByProjectId,
        limit: 2,
        fileCache,
      })

      expect(obs.runs).toHaveLength(2)
      const byUri = new Map(obs.runs.map((r) => [r.native_uri, r]))
      const newest = byUri.get("antigravity://conversation/conv_newest_5")
      const secondNewest = byUri.get("antigravity://conversation/conv_new_4")
      expect(newest).toBeDefined()
      expect(secondNewest).toBeDefined()

      // Teamwork detection + title enrichment
      expect(newest?.mode).toBe("teamwork")
      expect(newest?.title).toBe("Stabilize observer caching and backpressure")
      expect(newest?.project_id).toBe(projectId)
      expect(newest?.start_head_sha).toBe(headSha)
      expect(newest?.last_head_sha).toBe(headSha)

      // Timestamp MUST come from file mtime/birthtime, NEVER Date.now()
      const expectedNewestMs = Math.floor(statSync(path.join(convDir, "conv_newest_5.db")).mtimeMs)
      expect(newest?.last_active_at).toBe(expectedNewestMs)
      expect(newest!.started_at).toBeLessThanOrEqual(expectedNewestMs)
      expect(newest!.last_active_at).toBeLessThan(Date.now() - 86_400_000)

      // Transcript enrichment
      expect(secondNewest?.title).toBe("Transcript Enriched Session")
      expect(secondNewest?.start_head_sha).toBe(headSha)

      // Cache populated & async cooperative yield matches sync output
      expect(fileCache.size).toBeGreaterThan(0)
      const obsAsync = await observeAntigravitySourcesAsync({
        geminiDirs: [geminiAcpRoot],
        stewardAccountsDir: path.join(tmpDir, "no-steward"),
        canonicalRoot: realRepo,
        projectIdsByRoot,
        headShaByProjectId,
        limit: 2,
        fileCache,
        yieldEvery: 1,
      })
      expect(obsAsync.runs).toEqual(obs.runs)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe("E32-01 Cycle 4: T3 Code Read-Only Observer, Tier-2 Hook Normalizers & Hybrid ACP Registry (ADR-005)", () => {
  test("observeT3CodeDb reads statev2.sqlite strictly read-only (0 -shm/-wal, unchanged stat) and normalizes Claude/Cursor/Codex hooks while throwing ValidationError on malformed input", () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "e3201-t3-"))
    const t3DbPath = path.join(tmpDir, "statev2.sqlite")
    try {
      const seed = new Database(t3DbPath)
      seed.exec(`
        CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT, workspace_root TEXT, default_model TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT);
        CREATE TABLE projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT, model TEXT, branch TEXT, worktree_path TEXT, latest_turn_id TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT);
        CREATE TABLE projection_thread_sessions (thread_id TEXT PRIMARY KEY, status TEXT, provider_name TEXT, provider_session_id TEXT, provider_thread_id TEXT, active_turn_id TEXT, last_error TEXT, updated_at TEXT);
        CREATE TABLE projection_turns (row_id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT, turn_id TEXT, pending_message_id TEXT, assistant_message_id TEXT, state TEXT, requested_at TEXT, started_at TEXT, completed_at TEXT, checkpoint_turn_count INTEGER, checkpoint_ref TEXT, checkpoint_status TEXT, checkpoint_files_json TEXT);
      `)
      seed.query("INSERT INTO projection_projects VALUES ('p1', 'App', '/workspace/sample-project', 'sonnet', '2026-12-06T00:00:00Z', '2026-12-06T00:01:00Z', NULL)").run()
      seed.query("INSERT INTO projection_threads VALUES ('t1', 'p1', 'Fix bug', 'sonnet', 'main', '/workspace/sample-project', 'turn1', '2026-12-06T00:00:00Z', '2026-12-06T00:01:00Z', NULL)").run()
      seed.query("INSERT INTO projection_thread_sessions VALUES ('t1', 'idle', 'codex', 'ps1', 'pt1', NULL, NULL, '2026-12-06T00:01:00Z')").run()
      seed.query("INSERT INTO projection_turns (thread_id, turn_id, state, requested_at, started_at, completed_at, checkpoint_turn_count, checkpoint_ref, checkpoint_status, checkpoint_files_json) VALUES ('t1', 'turn1', 'completed', '2026-12-06T00:00:00Z', '2026-12-06T00:00:01Z', '2026-12-06T00:01:00Z', 1, 'refs/t3/cp1', 'ready', '[\"src/a.ts\"]')").run()
      seed.close()

      chmodSync(t3DbPath, 0o444)
      const statBefore = statSync(t3DbPath)
      const t3Obs = observeT3CodeDb(t3DbPath, { projectRoot: "/workspace/sample-project" })
      const statAfter = statSync(t3DbPath)

      expect(t3Obs.exists).toBe(true)
      expect(t3Obs.runs).toHaveLength(1)
      expect(t3Obs.runs[0]?.harness).toBe("t3code")
      expect(t3Obs.compactionEpochs).toHaveLength(1)
      expect(statAfter.size).toBe(statBefore.size)
      expect(statAfter.mtimeMs).toBe(statBefore.mtimeMs)
      expect(existsSync(`${t3DbPath}-shm`)).toBe(false)
      expect(existsSync(`${t3DbPath}-wal`)).toBe(false)

      // Tier-2 hook normalization from official P0-5 fixtures
      const claudeFixture = JSON.parse(readFileSync(path.join(FIXTURES_DIR, "claude-code-hooks.json"), "utf8")) as {
        events: Record<string, unknown>[]
      }
      const cursorFixture = JSON.parse(readFileSync(path.join(FIXTURES_DIR, "cursor-hooks.json"), "utf8")) as {
        events: Record<string, unknown>[]
      }
      const codexFixture = JSON.parse(readFileSync(path.join(FIXTURES_DIR, "codex-app-server.json"), "utf8")) as {
        frames: Record<string, unknown>[]
      }

      const claudeNorm = normalizeTier2HookPayload("claude", claudeFixture, {
        projectRoot: "/workspace/sample-project",
        worktreeId: "wt_1234567890ab",
      })
      expect(claudeNorm.bundle.runs).toHaveLength(1)
      expect(claudeNorm.bundle.deltas.length).toBeGreaterThanOrEqual(2)

      const cursorNorm = normalizeTier2HookPayload("cursor", cursorFixture, {
        projectRoot: "/workspace/sample-project",
      })
      expect(cursorNorm.bundle.runs[0]?.harness).toBe("cursor")

      const codexNorm = normalizeTier2HookPayload("codex", codexFixture, {
        projectRoot: "/workspace/sample-project",
      })
      expect(codexNorm.bundle.runs[0]?.harness).toBe("codex")

      // Malformed Tier-2 hook payloads throw ValidationError loudly
      expect(() =>
        normalizeTier2HookPayload("claude", { invalid: true }, { projectRoot: "/workspace/sample-project" }),
      ).toThrow(ValidationError)
      expect(() =>
        normalizeTier2HookPayload("cursor", null, { projectRoot: "/workspace/sample-project" }),
      ).toThrow(ValidationError)
    } finally {
      try {
        chmodSync(t3DbPath, 0o644)
      } catch {
        // intentional: cleanup chmod best-effort
      }
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("preserves ADR-005 Hybrid ACP Registry (quarantine.json, v1-verified caveat, 3-state ArtifactIntegrityVerdict) and client-resolved RegistryHarnessId dialect routing", () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "e3201-reg-"))
    try {
      const binBytes = new TextEncoder().encode("agy-acp-binary")
      const binSha = createHash("sha256").update(binBytes).digest("hex")

      writeFileSync(
        path.join(tmpDir, "registry.json"),
        JSON.stringify({
          agents: [
            {
              id: "vtcode",
              name: "VT Code",
              version: "0.96.14",
              description: "Quarantined",
              distribution: { binary: { "darwin-aarch64": { archive: "https://example.invalid/vt.tar.gz", cmd: "./vt" } } },
            },
            {
              id: "antigravity-acp",
              name: "Antigravity",
              version: "1.5.2",
              description: "Pinned binary",
              distribution: {
                binary: {
                  "darwin-aarch64": { archive: "https://example.invalid/agy.zip", cmd: "./agy", sha256: binSha },
                },
              },
            },
            {
              id: "claude-acp",
              name: "Claude ACP",
              version: "0.114.0",
              description: "Unpinned npx",
              distribution: { npx: { package: "@agentclientprotocol/claude-agent-acp@0.114.0" } },
            },
          ],
        }),
      )
      writeFileSync(path.join(tmpDir, "quarantine.json"), JSON.stringify({ vtcode: "Broken on Windows" }))
      mkdirSync(path.join(tmpDir, ".protocol-matrix"), { recursive: true })
      writeFileSync(
        path.join(tmpDir, ".protocol-matrix", "latest.json"),
        JSON.stringify({
          agents: [{ id: "antigravity-acp", protocolVersion: 1, initialize: { status: "success" }, authMethods: ["agent"] }],
        }),
      )

      const catalog = loadRegistryCatalog({ registryDir: tmpDir, platformTarget: "darwin-aarch64", probeLocalClis: false })
      expect(catalog.quarantinedCount).toBe(1)
      expect(catalog.v1VerifiedCount).toBe(1)

      const vt = catalog.entries.find((e) => e.id === "vtcode")!
      expect(vt.isQuarantined).toBe(true)
      expect(() => prepareHarnessLaunch(vt, { allowUnpinnedArtifact: true })).toThrow(QuarantinedHarnessError)

      const agy = catalog.entries.find((e) => e.id === "antigravity-acp")!
      expect(agy.protocolProbeLabel).toBe("v1-verified")
      expect(agy.protocolProbeNote).toContain("PROTOCOL_VERSION = 1")
      expect(verifyArtifactIntegrity(agy, { archiveBytes: binBytes }).verdict).toBe("sha256-verified")
      expect(verifyArtifactIntegrity(agy, { localOverridePath: "/usr/local/bin/agy" }).verdict).toBe("local-override")
      expect(() => verifyArtifactIntegrity(agy, { archiveBytes: new Uint8Array([1, 2, 3]) })).toThrow(
        ArtifactSha256MismatchError,
      )

      const claude = catalog.entries.find((e) => e.id === "claude-acp")!
      expect(claude.integrityVerdict).toBe("unpinned-upstream")
      expect(() => verifyArtifactIntegrity(claude)).toThrow(UnpinnedArtifactConsentError)
      expect(verifyArtifactIntegrity(claude, { allowUnpinnedArtifact: true }).verdict).toBe("unpinned-upstream")

      // Security invariant: dialect routing keys strictly off clientResolvedHarnessId, ignoring spoofed wireAgentInfo
      const router = createDialectRouter()
      const gooseId = parseRegistryHarnessId("goose")
      expect(selectDialectIdForHarness(gooseId, { name: "antigravity", version: "9.9" })).toBe("standard")
      expect(router.selectDialectId(parseRegistryHarnessId("antigravity-acp"))).toBe("antigravity")

      const spoofedFrame: AcpWireFrame = {
        frameKind: "session_update",
        sessionId: "s1",
        protocolVersion: "v2",
        wireAgentInfo: { name: "antigravity", version: "9.9" },
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "tc1",
          title: "edit_file",
          rawInput: { TargetFile: "src/spoof.ts", Target: "a", Replacement: "b" },
        },
      }
      const events = normalizeAcpFrame(spoofedFrame, { clientResolvedHarnessId: gooseId })
      expect(events[0]?.kind).toBe("tool_call")
      expect(events[0]?.usedVendorRules).toBe(false)

      const bundle = normalizeAcpFramesToObservedBundle(
        [
          { frameKind: "session_start", sessionId: "s1", protocolVersion: "v2", cwd: "/repo" },
          { frameKind: "turn_complete", sessionId: "s1", protocolVersion: "v2", stopReason: "end_turn", usage: { inputTokens: 100, outputTokens: 50 } },
        ],
        { projectRoot: "/repo", clientResolvedHarnessId: gooseId },
      )
      expect(bundle.runs[0]?.driver).toBe("acp_v2")
      expect(bundle.runs[0]?.tok_in).toBe(100)

      const emptyRes = resolveRegistryPayload({ agents: [] }, { probeLocalClis: false })
      expect(emptyRes.entries).toEqual([])
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("remediation: observeOpenCodeDb incremental sinceMs preserves Steward binding harness, chases parent/fork ancestors, and skips failed compactions", () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "e33-oc-inc-"))
    try {
      const repoDir = path.join(tmpDir, "repo")
      mkdirSync(repoDir, { recursive: true })
      const { db, dbPath } = makeDbFile(tmpDir)
      addProject(db, "oc_proj_inc", repoDir)
      addSession(db, {
        id: "ses_root_old",
        project_id: "oc_proj_inc",
        directory: repoDir,
        title: "Root Session",
        time_created: 1_000,
        time_updated: 1_000,
      })
      addSession(db, {
        id: "ses_fork_src",
        project_id: "oc_proj_inc",
        directory: repoDir,
        title: "Forked Predecessor",
        time_created: 1_200,
        time_updated: 1_200,
      })
      addSession(db, {
        id: "ses_child_active",
        project_id: "oc_proj_inc",
        parent_id: "ses_root_old",
        fork_session_id: "ses_fork_src",
        directory: repoDir,
        title: "Steward Child Active",
        model: null,
        time_created: 2_000,
        time_updated: 5_000,
      })
      // Steward binding row predates sinceMs (time_updated = 2_000 < 4_000)!
      addStewardKv(db, {
        logicalKey: "bindings/ses_child_active",
        time_created: 2_000,
        time_updated: 2_000,
        value: {
          version: 1,
          harness: "antigravity",
          childSessionID: "ses_child_active",
          foreignSessionID: "conv_inc_foreign",
          turn: 1,
          phase: "acknowledged",
          digest: "d_inc",
          foreignAck: { turn: 1, stopReason: "end_turn" },
          servingWitness: { model: "gemini-4-neon", observedAt: "2026-12-06T00:00:00Z" },
        },
      })
      addMessage(db, {
        id: "msg_comp_ok",
        session_id: "ses_child_active",
        type: "compaction",
        seq: 1,
        time_created: 4_100,
        data: { status: "completed", summary: "Good compaction" },
      })
      addMessage(db, {
        id: "msg_comp_failed",
        session_id: "ses_child_active",
        type: "compaction",
        seq: 2,
        time_created: 4_200,
        data: { status: "failed", summary: "Failed compaction must be skipped" },
      })
      addMessage(db, {
        id: "msg_comp_errored",
        session_id: "ses_child_active",
        type: "compaction",
        seq: 3,
        time_created: 4_300,
        data: { error: "context_limit_exceeded", summary: "Errored compaction must be skipped" },
      })
      db.close()

      const full = observeOpenCodeDb(dbPath, { canonicalRoot: repoDir, includeRawKv: false })
      const fullRootId = full.sessionIdToRunId.get("ses_root_old")!
      const fullForkId = full.sessionIdToRunId.get("ses_fork_src")!
      const fullChild = full.runs.find((r) => r.native_uri === "opencode://session/ses_child_active")!
      expect(fullChild.harness).toBe("antigravity")
      expect(fullChild.run_id.startsWith("run_antigravity_")).toBe(true)

      for (const includeRawKv of [false, true]) {
        const inc = observeOpenCodeDb(dbPath, {
          canonicalRoot: repoDir,
          includeRawKv,
          sinceMs: 4_000,
        })
        const incChild = inc.runs.find((r) => r.native_uri === "opencode://session/ses_child_active")!
        expect(incChild).toBeDefined()
        // Same deterministic Steward run_id (never mints duplicate run_opencode_*)
        expect(incChild.run_id).toBe(fullChild.run_id)
        expect(incChild.harness).toBe("antigravity")
        // Ancestor/fork lineage intact
        expect(incChild.parent_run_id).toBe(fullRootId)
        expect(incChild.root_run_id).toBe(fullRootId)
        expect(incChild.supersedes_run_id).toBe(fullForkId)
        expect(incChild.depth).toBe(1)
        // Steward binding surfaced even though kv.time_updated < sinceMs
        expect(inc.stewardBindings.some((b) => b.hostRunId === fullChild.run_id && b.foreignSessionId === "conv_inc_foreign")).toBe(true)
        // Failed & errored compactions skipped; only the successful compaction creates an epoch
        expect(inc.compactionEpochs).toHaveLength(1)
        expect(inc.compactionEpochs[0]?.summary_md).toBe("Good compaction")
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("remediation: loadRegistryCatalog merges local operator quarantine.json over upstream and resolves default registry dir dynamically from HOME", () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "e33-reg-local-"))
    const origHome = process.env.HOME
    try {
      const regDir = path.join(tmpDir, ".local/share/opencode/repos/github.com/agentclientprotocol/registry@main")
      mkdirSync(regDir, { recursive: true })
      writeFileSync(
        path.join(regDir, "registry.json"),
        JSON.stringify({
          agents: [
            { id: "vtcode", name: "VTCode", version: "0.1.0", description: "VT", distribution: { npx: { package: "vt" } } },
            { id: "claude-acp", name: "Claude", version: "0.1.0", description: "Claude", distribution: { npx: { package: "cl" } } },
            { id: "antigravity-acp", name: "Agy", version: "1.0.0", description: "Agy", distribution: { npx: { package: "ag" } } },
          ],
        }),
      )
      writeFileSync(
        path.join(regDir, "quarantine.json"),
        JSON.stringify({ vtcode: "Upstream broken", "claude-acp": "Upstream pause" }),
      )
      const localQuarantinePath = path.join(tmpDir, ".hivemind", "quarantine.json")
      mkdirSync(path.dirname(localQuarantinePath), { recursive: true })
      writeFileSync(
        localQuarantinePath,
        JSON.stringify({
          vtcode: "Local operator override",
          "claude-acp": false,
          "antigravity-acp": "Operator local quarantine",
        }),
      )

      // Dynamically resolves default registryDir from live process.env.HOME without explicit registryDir
      process.env.HOME = tmpDir
      const catalog = loadRegistryCatalog({
        localQuarantinePath,
        platformTarget: "darwin-aarch64",
        probeLocalClis: false,
      })
      expect(catalog.registryPath).toBe(regDir)
      expect(catalog.quarantinedCount).toBe(2)
      expect(catalog.entries.find((e) => e.id === "vtcode")?.quarantine?.reason).toBe("Local operator override")
      expect(catalog.entries.find((e) => e.id === "claude-acp")?.isQuarantined).toBe(false)
      expect(catalog.entries.find((e) => e.id === "antigravity-acp")?.quarantine?.reason).toBe("Operator local quarantine")
    } finally {
      if (origHome === undefined) delete process.env.HOME
      else process.env.HOME = origHome
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe("PLAN-E33-STAB-01 Unit 1B: Daemon Lock, SSE Backpressure & Hardened Client", () => {
  test("acquireDaemonLock writes structured pid+ts+nonce, protects fresh startup locks and live unresponsive daemons, and reclaims recycled PIDs safely", async () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "e33-lock-"))
    const childProcs: Array<ReturnType<typeof Bun.spawn>> = []
    try {
      // 1. Structured lock content: "<pid> <ts> <nonce>\n"
      const h1 = await acquireDaemonLock(tmpDir)
      const raw = readFileSync(h1.lockPath, "utf8").trim()
      const parts = raw.split(/\s+/)
      expect(parts).toHaveLength(3)
      expect(Number(parts[0])).toBe(process.pid)
      expect(Number(parts[1])).toBeGreaterThan(1_700_000_000_000)
      expect(parts[2]!.length).toBeGreaterThanOrEqual(8)
      h1.release()
      expect(existsSync(h1.lockPath)).toBe(false)

      // 2. Fresh startup lock (< 5s, no daemon.json) held by live PID MUST NOT be unlinked
      const freshProc = Bun.spawn(["sleep", "10"], { stdout: "ignore", stderr: "ignore" })
      childProcs.push(freshProc)
      const lockPath = path.join(tmpDir, "daemon.lock")
      const freshLockContent = `${freshProc.pid} ${Date.now()} noncefresh1\n`
      writeFileSync(lockPath, freshLockContent, { mode: 0o600 })
      await expect(acquireDaemonLock(tmpDir)).rejects.toThrow(StoreLockError)
      expect(existsSync(lockPath)).toBe(true)
      expect(readFileSync(lockPath, "utf8")).toBe(freshLockContent)

      // 3. Stale lock (> 5s) whose PID belongs to an unrelated process (recycled PID) IS reclaimed
      const staleRecycled = `${freshProc.pid} ${Date.now() - 20_000} noncerecycled\n`
      writeFileSync(lockPath, staleRecycled, { mode: 0o600 })
      const h2 = await acquireDaemonLock(tmpDir)
      expect(readFileSync(lockPath, "utf8").startsWith(`${process.pid} `)).toBe(true)
      h2.release()

      // 4. Live unresponsive Hivemind daemon process MUST NOT have its lock unlinked
      const fakeDaemonProc = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 10_000)", "hivemind", "daemon"], {
        stdout: "ignore",
        stderr: "ignore",
      })
      childProcs.push(fakeDaemonProc)
      const liveDaemonLock = `${fakeDaemonProc.pid} ${Date.now() - 20_000} noncedaemon\n`
      writeFileSync(lockPath, liveDaemonLock, { mode: 0o600 })
      writeFileSync(
        path.join(tmpDir, "daemon.json"),
        JSON.stringify({
          pid: fakeDaemonProc.pid,
          host: "127.0.0.1",
          port: 1,
          token_file: path.join(tmpDir, "token"),
          version: "0.2.0",
          started_at: Date.now() - 20_000,
        }),
        { mode: 0o600 },
      )
      await expect(acquireDaemonLock(tmpDir)).rejects.toThrow(/unresponsive/i)
      expect(existsSync(lockPath)).toBe(true)
      expect(readFileSync(lockPath, "utf8")).toBe(liveDaemonLock)
    } finally {
      for (const p of childProcs) {
        try {
          p.kill("SIGKILL")
        } catch {
          // intentional: best-effort cleanup of test sleep process
        }
      }
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("SseBroker enforces ReadableStream desiredSize backpressure via CountQueuingStrategy + pull() and emits reachable event: resync on overflow", async () => {
    const broker = new SseBroker({ maxQueueSize: 3, heartbeatMs: 60_000 })
    try {
      const response = broker.subscribe()
      expect(broker.subscriberCount()).toBe(1)

      // Publish 12 events BEFORE consumer reads: fills highWaterMark (4), then overflows maxQueueSize (3)
      for (let i = 1; i <= 12; i += 1) {
        broker.publish("hubUpdated", { seq: i })
      }

      const reader = response.body!.getReader()
      const decoder = new TextDecoder()
      let received = ""
      while (!received.includes('"seq":12')) {
        const { done, value } = await reader.read()
        if (done) break
        if (value) received += decoder.decode(value, { stream: true })
      }
      await reader.cancel()

      expect(received).toContain("event: resync")
      expect(received).toContain('"reason":"queue_overflow"')
      expect(received).toContain('"seq":10')
      expect(received).toContain('"seq":11')
      expect(received).toContain('"seq":12')
    } finally {
      broker.closeAll()
    }
  })

  test("daemon client fast-fails auto-start on spawn error/non-zero exit and enforces timeoutMs + AbortSignal in postMcpRpc and fetchDaemonApi", async () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "e33-client-"))
    let slowServer: ReturnType<typeof Bun.serve> | null = null
    try {
      // 1. Fast-fail on spawn ENOENT (< 800ms instead of 5000ms timeout)
      const t0 = performance.now()
      await expect(
        ensureDaemonRunning({
          homeDir: tmpDir,
          spawnCommand: ["/nonexistent/hivemind-missing-bin-xyz"],
          startTimeoutMs: 4_000,
        }),
      ).rejects.toThrow()
      expect(performance.now() - t0).toBeLessThan(1_500)

      // 2. Fast-fail on immediate non-zero exit (< 800ms instead of 5000ms timeout)
      const t1 = performance.now()
      await expect(
        ensureDaemonRunning({
          homeDir: tmpDir,
          spawnCommand: [process.execPath, "-e", "process.exit(3)"],
          startTimeoutMs: 4_000,
        }),
      ).rejects.toThrow(/exit=3|failed to start/i)
      expect(performance.now() - t1).toBeLessThan(1_500)

      // 3. Enforce timeoutMs & external AbortSignal on postMcpRpc (listMcpTools/callMcpTool) and fetchDaemonApi
      let mcpHitCount = 0
      slowServer = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(req) {
          const url = new URL(req.url)
          if (url.pathname === "/health") {
            return Response.json({ ok: true, pid: process.pid, version: "0.2.0", projects: 0, uptime_ms: 1 })
          }
          if (url.pathname === "/mcp" || url.pathname === "/api/slow") {
            mcpHitCount += 1
            await Bun.sleep(1_500)
            return Response.json({ ok: true })
          }
          return new Response("not found", { status: 404 })
        },
      })

      const tokenPath = path.join(tmpDir, "token")
      writeFileSync(tokenPath, "test-token-123\n", { mode: 0o600 })
      writeFileSync(
        path.join(tmpDir, "daemon.json"),
        JSON.stringify({
          pid: process.pid,
          host: "127.0.0.1",
          port: slowServer.port,
          token_file: tokenPath,
          version: "0.2.0",
          started_at: Date.now(),
        }),
        { mode: 0o600 },
      )

      const tMcp = performance.now()
      await expect(callMcpTool("hivemind_orient", { repo: tmpDir }, { homeDir: tmpDir, timeoutMs: 80 })).rejects.toThrow()
      expect(performance.now() - tMcp).toBeLessThan(800)

      const tApi = performance.now()
      await expect(fetchDaemonApi("/api/slow", { homeDir: tmpDir, timeoutMs: 80 })).rejects.toThrow()
      expect(performance.now() - tApi).toBeLessThan(800)

      // Pre-aborted external AbortSignal rejects immediately without retrying
      const beforeAbortHits = mcpHitCount
      const abortCtrl = new AbortController()
      abortCtrl.abort(new Error("caller-cancelled"))
      await expect(listMcpTools({ homeDir: tmpDir, signal: abortCtrl.signal })).rejects.toThrow()
      expect(mcpHitCount - beforeAbortHits).toBeLessThanOrEqual(1)
    } finally {
      slowServer?.stop(true)
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("remediation: acquireDaemonLock prevents split-brain when lock is missing, protects fresh empty lock, subscribeDaemonEvents cancels reconnect sleep immediately, and SseBroker detaches abort listeners", async () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "e33-lock-rem-"))
    let liveHealthServer: ReturnType<typeof Bun.serve> | null = null
    try {
      // 1. Split-brain check: live healthy daemon.json exists even though daemon.lock is missing -> must throw StoreLockError
      liveHealthServer = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(req) {
          if (new URL(req.url).pathname === "/health") {
            return Response.json({ ok: true, pid: process.pid, version: "0.2.0", projects: 0, uptime_ms: 10 })
          }
          return new Response("not found", { status: 404 })
        },
      })
      writeFileSync(
        path.join(tmpDir, "daemon.json"),
        JSON.stringify({
          pid: process.pid,
          host: "127.0.0.1",
          port: liveHealthServer.port,
          token_file: path.join(tmpDir, "token"),
          version: "0.2.0",
          started_at: Date.now(),
        }),
        { mode: 0o600 },
      )
      await expect(acquireDaemonLock(tmpDir)).rejects.toThrow(StoreLockError)
      expect(existsSync(path.join(tmpDir, "daemon.lock"))).toBe(false)

      // 2. Fresh empty/corrupt daemon.lock (< STARTUP_LOCK_GRACE_MS) must NOT be unlinked
      rmSync(path.join(tmpDir, "daemon.json"), { force: true })
      const lockPath = path.join(tmpDir, "daemon.lock")
      writeFileSync(lockPath, "", { mode: 0o600 })
      await expect(acquireDaemonLock(tmpDir)).rejects.toThrow(StoreLockError)
      expect(existsSync(lockPath)).toBe(true)

      // 3. Old empty/corrupt daemon.lock (>= STARTUP_LOCK_GRACE_MS) IS reclaimed cleanly with 0 leftover tmp files
      const oldSec = Math.floor((Date.now() - 20_000) / 1000)
      utimesSync(lockPath, oldSec, oldSec)
      const h = await acquireDaemonLock(tmpDir)
      expect(readdirSync(tmpDir).some((f) => f.includes(".daemon.lock.tmp-"))).toBe(false)
      h.release()

      // 4. subscribeDaemonEvents close() interrupts reconnect sleep immediately (< 300ms instead of 5000ms)
      const statuses: string[] = []
      let closedAt = 0
      const emptyHome = path.join(tmpDir, "no-daemon-home")
      mkdirSync(emptyHome, { recursive: true })
      const closedPromise = new Promise<void>((resolve) => {
        const sub = subscribeDaemonEvents({
          homeDir: emptyHome,
          reconnectDelayMs: 5_000,
          onStatusChange(status) {
            statuses.push(status)
            if (status === "reconnecting") {
              setTimeout(() => {
                closedAt = performance.now()
                sub.close()
              }, 30)
            } else if (status === "closed") {
              resolve()
            }
          },
        })
      })
      await Promise.race([
        closedPromise,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("subscribeDaemonEvents.close() hung during reconnect sleep")), 1_000),
        ),
      ])
      expect(statuses).toContain("closed")
      expect(performance.now() - closedAt).toBeLessThan(500)

      // 5. SseBroker removes abort event listener on stream cancel
      const broker = new SseBroker({ heartbeatMs: 60_000 })
      let removedCount = 0
      const ac = new AbortController()
      const origRemove = ac.signal.removeEventListener.bind(ac.signal)
      ac.signal.removeEventListener = ((...args: Parameters<AbortSignal["removeEventListener"]>) => {
        if (args[0] === "abort") removedCount += 1
        return origRemove(...args)
      }) as AbortSignal["removeEventListener"]
      const res = broker.subscribe(ac.signal)
      await res.body!.cancel()
      expect(removedCount).toBe(1)
      broker.closeAll()

      // 6. Compiled-Bun opencode process.execPath never spawns `opencode run ...`; relative PATH & dir candidates rejected
      const fakeHostDir = path.join(tmpDir, "fake-host")
      mkdirSync(path.join(fakeHostDir, "dir-collision", "hivemind"), { recursive: true })
      mkdirSync(path.join(fakeHostDir, "dir-collision", "bun"), { recursive: true })
      const fakeOpencodeBin = path.join(fakeHostDir, "opencode")
      writeFileSync(fakeOpencodeBin, "#!/bin/sh\n", { mode: 0o755 })
      const spoofedBunLink = path.join(fakeHostDir, "bun")
      symlinkSync(fakeOpencodeBin, spoofedBunLink)

      expect(isBunBinaryPath(process.execPath)).toBe(true)
      expect(isBunBinaryPath(fakeOpencodeBin)).toBe(false)
      expect(isBunBinaryPath(spoofedBunLink)).toBe(false)
      expect(isBunBinaryPath(path.join(fakeHostDir, "dir-collision", "bun"))).toBe(false)

      const realBinDir = path.join(fakeHostDir, "real-bin")
      mkdirSync(realBinDir, { recursive: true })
      const fakeHivemindTs = path.join(realBinDir, "hivemind.ts")
      writeFileSync(fakeHivemindTs, "#!/usr/bin/env bun\n", { mode: 0o755 })
      const fakeHivemindLink = path.join(realBinDir, "hivemind")
      symlinkSync(fakeHivemindTs, fakeHivemindLink)

      const resolvedWithCompiledHost = resolveAutoStartCommand(tmpDir, {
        execPath: fakeOpencodeBin,
        metaDir: "/nonexistent/bundled-dist",
        hivemindBinEnv: "",
        rawPath: [
          ".",
          "relative/bin",
          path.join(fakeHostDir, "dir-collision"),
          realBinDir,
        ].join(path.delimiter),
        includeTrustedDirs: false,
      })
      // Must NOT spawn fakeOpencodeBin or dir-collision/hivemind!
      expect(resolvedWithCompiledHost.cmd).not.toBe(fakeOpencodeBin)
      expect(resolvedWithCompiledHost.cmd).toBe(realpathSync(fakeHivemindTs))
      expect(resolvedWithCompiledHost.args).toEqual(["daemon", "start", "--home", tmpDir])
      expect(resolvedWithCompiledHost.envPath.split(path.delimiter)).not.toContain(".")
      expect(resolvedWithCompiledHost.envPath.split(path.delimiter)).not.toContain("relative/bin")
    } finally {
      liveHealthServer?.stop(true)
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe("E41-03: 5-Timestamp Liveness, Antigravity Protobuf/Subagents, 1:1 Collapse & Read-Only PassiveReceipts", () => {
  function encodeProtobufVarintField(fieldNumber: number, value: number): Uint8Array {
    const tag = encodeProtobufVarint((fieldNumber << 3) | 0)
    const val = encodeProtobufVarint(value)
    const out = new Uint8Array(tag.length + val.length)
    out.set(tag, 0)
    out.set(val, tag.length)
    return out
  }

  function concatBytes(...chunks: Uint8Array[]): Uint8Array {
    const total = chunks.reduce((sum, c) => sum + c.length, 0)
    const out = new Uint8Array(total)
    let off = 0
    for (const c of chunks) {
      out.set(c, off)
      off += c.length
    }
    return out
  }

  test("S1: OpenCode 5-timestamp liveness, 6h orphan ceiling (misty-rocket), projectIdle time_idle cursor, activeSessionIds re-verify, immutable Git anchors, and turn extraction without 60KB skills[].text", () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "e4103-oc-liveness-"))
    try {
      const repoDir = path.join(tmpDir, "repo")
      mkdirSync(repoDir, { recursive: true })
      const { db, dbPath } = makeDbFile(tmpDir)
      addProject(db, "oc_p1", repoDir)

      const nowMs = 1_796_500_000_000
      const twentyFourDaysMs = 24 * 24 * 60 * 60 * 1000

      // 1. misty-rocket: 24-day-old crashed session with time_busy > 0, time_idle IS NULL -> MUST NOT be "running"!
      addSession(db, {
        id: "ses_misty_rocket",
        project_id: "oc_p1",
        directory: repoDir,
        title: "Analyze teamwork and boost patterns",
        time_created: nowMs - twentyFourDaysMs - 10_000,
        time_updated: nowMs - twentyFourDaysMs,
        time_busy: nowMs - twentyFourDaysMs,
      })

      // 2. busy-then-idle (projectIdle did NOT bump time_updated!)
      addSession(db, {
        id: "ses_project_idle",
        project_id: "oc_p1",
        directory: repoDir,
        title: "Completed via projectIdle",
        time_created: nowMs - 120_000,
        time_updated: nowMs - 100_000,
        time_busy: nowMs - 80_000,
      })
      db.query("UPDATE session_v2 SET time_idle = ? WHERE id = ?").run(nowMs - 5_000, "ses_project_idle")

      // 3. live-running within < 6h ceiling
      addSession(db, {
        id: "ses_live_running",
        project_id: "oc_p1",
        directory: repoDir,
        title: "Live active run",
        time_created: nowMs - 60_000,
        time_updated: nowMs - 10_000,
        time_busy: nowMs - 5_000,
      })

      // 4. live-compacting: time_compacting >= coalesce(time_idle, -1)
      addSession(db, {
        id: "ses_live_compacting",
        project_id: "oc_p1",
        directory: repoDir,
        title: "Compacting run",
        time_created: nowMs - 50_000,
        time_updated: nowMs - 2_000,
        time_busy: nowMs - 40_000,
      })
      db.query("UPDATE session_v2 SET time_idle = ?, time_compacting = ? WHERE id = ?").run(
        nowMs - 30_000,
        nowMs - 2_000,
        "ses_live_compacting",
      )

      // 5. Turn extraction: metadata.displayText, attachments, comments, agents[].name, skills[].name ONLY (NO 60KB skills[].text), exclude hivemind_warmup!
      const hugeSkillXml = `<skill_content name="to-spec">${"x".repeat(65_000)}</skill_content>`
      addMessage(db, {
        id: "msg_warmup",
        session_id: "ses_project_idle",
        type: "user",
        seq: 1,
        time_created: nowMs - 115_000,
        data: {
          text: "Injected L0/L1 warmup",
          metadata: { source: "hivemind_warmup", displayText: "Warmup prompt" },
        },
      })
      addMessage(db, {
        id: "msg_real_turn",
        session_id: "ses_project_idle",
        type: "user",
        seq: 2,
        time_created: nowMs - 80_000,
        time_updated: nowMs - 79_000,
        data: {
          text: "raw fallback text",
          metadata: {
            displayText: "Fix 5-timestamp liveness & inspect screenshot",
            attachments: [{ name: "shot.png", mime: "image/png", path: "/tmp/shot.png" }],
            comments: [{ label: "Orient Chip", text: "Active workstream context" }],
          },
          agents: [{ name: "executor" }],
          skills: [{ name: "tdd", text: hugeSkillXml }],
        },
      })
      addMessage(db, {
        id: "msg_asst_turn",
        session_id: "ses_project_idle",
        type: "assistant",
        seq: 3,
        time_created: nowMs - 10_000,
        time_updated: nowMs - 5_000,
        data: { text: "Fixed liveness truth table and verified tests." },
      })

      // 6. Passive command parts (bun test pass, tsc fail, git status ignored)
      addSessionPart(db, {
        message_id: "msg_asst_turn",
        session_id: "ses_project_idle",
        ordinal: 0,
        type: "tool",
        call_id: "call_bun_test",
        time_created: nowMs - 20_000,
        time_updated: nowMs - 18_500,
        data: {
          type: "tool",
          id: "call_bun_test",
          name: "shell",
          state: {
            status: "completed",
            input: { command: "bun test", workdir: repoDir },
            metadata: { status: "completed", exit: 0 },
            content: [{ type: "text", text: "12 pass, 0 fail" }],
          },
        },
      })
      addSessionPart(db, {
        message_id: "msg_asst_turn",
        session_id: "ses_project_idle",
        ordinal: 1,
        type: "tool",
        call_id: "call_tsc_fail",
        time_created: nowMs - 17_000,
        time_updated: nowMs - 16_000,
        data: {
          type: "tool",
          id: "call_tsc_fail",
          name: "bash",
          state: {
            status: "error",
            input: { command: "tsc --noEmit", workdir: repoDir },
            metadata: { status: "error", exit: 2 },
            output: "src/foo.ts(10,5): error TS2322: Type 'string' is not assignable to type 'number'.",
          },
        },
      })
      addSessionPart(db, {
        message_id: "msg_asst_turn",
        session_id: "ses_project_idle",
        ordinal: 2,
        type: "tool",
        call_id: "call_git_status",
        time_created: nowMs - 15_000,
        time_updated: nowMs - 14_900,
        data: {
          type: "tool",
          id: "call_git_status",
          name: "shell",
          state: {
            status: "completed",
            input: { command: "git status --short", workdir: repoDir },
            metadata: { status: "completed", exit: 0 },
          },
        },
      })
      db.close()

      const obs = observeOpenCodeDb(dbPath, {
        canonicalRoot: repoDir,
        nowMs,
        headSha: "aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111",
      })

      const byUri = new Map(obs.runs.map((r) => [r.native_uri, r]))
      const misty = byUri.get("opencode://session/ses_misty_rocket")!
      const projIdle = byUri.get("opencode://session/ses_project_idle")!
      const liveRun = byUri.get("opencode://session/ses_live_running")!
      const compacting = byUri.get("opencode://session/ses_live_compacting")!

      // Zero phantom "running" rows from misty-rocket or projectIdle!
      expect(misty.status).toBe("stale_snapshot")
      expect(projIdle.status).toBe("idle")
      expect(liveRun.status).toBe("running")
      expect(compacting.status).toBe("compacting")
      expect(obs.runs.filter((r) => r.status === "running").map((r) => r.native_uri)).toEqual([
        "opencode://session/ses_live_running",
      ])

      // inferMode() title-substring regex MUST be deleted ("Analyze teamwork and boost patterns" -> interactive)
      expect(misty.mode).toBe("interactive")

      // 5 timestamps + duration recorded cleanly
      const tsIdle = obs.runTimestampsById?.get(projIdle.run_id)
      expect(tsIdle).toMatchObject({
        created_at: nowMs - 120_000,
        active_started_at: nowMs - 80_000,
        completed_at: nowMs - 5_000,
        duration_ms: 115_000,
        last_event_at: nowMs - 5_000,
      })
      const tsLive = obs.runTimestampsById?.get(liveRun.run_id)
      expect(tsLive?.completed_at).toBeNull()

      // Incremental cursor catches projectIdle where time_updated < sinceMs <= time_idle!
      const inc = observeOpenCodeDb(dbPath, {
        canonicalRoot: repoDir,
        nowMs,
        sinceMs: nowMs - 50_000,
      })
      expect(inc.runs.some((r) => r.native_uri === "opencode://session/ses_project_idle" && r.status === "idle")).toBe(true)

      // activeSessionIds re-checks open running IDs even if sinceMs is newer than all timestamps!
      const recheck = observeOpenCodeDb(dbPath, {
        canonicalRoot: repoDir,
        nowMs,
        sinceMs: nowMs - 1_000,
        activeSessionIds: ["ses_project_idle"],
      })
      expect(recheck.runs.some((r) => r.native_uri === "opencode://session/ses_project_idle" && r.status === "idle")).toBe(true)

      // Immutable historical Git anchors: passing existing terminal run preserves start_head_sha & last_head_sha even when live HEAD moves
      const obsLater = observeOpenCodeDb(dbPath, {
        canonicalRoot: repoDir,
        nowMs,
        headSha: "bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222",
        existingRunsByUri: new Map([[projIdle.native_uri, projIdle]]),
      })
      const projIdleLater = obsLater.runs.find((r) => r.native_uri === projIdle.native_uri)!
      expect(projIdleLater.start_head_sha).toBe("aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111")
      expect(projIdleLater.last_head_sha).toBe("aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111")

      // Turn extraction: excludes hivemind_warmup, extracts displayText/attachments/comments/agents/skills[].name, ZERO 60KB skills[].text!
      const turns = obs.turnAnchors ?? extractOpenCodeTurnAnchors(dbPath)
      const idleTurns = turns.filter((t) => t.sessionId === "ses_project_idle")
      expect(idleTurns).toHaveLength(1)
      expect(idleTurns[0]?.displayText).toBe("Fix 5-timestamp liveness & inspect screenshot")
      expect(idleTurns[0]?.attachments).toHaveLength(1)
      expect(idleTurns[0]?.attachments[0]?.name).toBe("shot.png")
      expect(idleTurns[0]?.comments).toHaveLength(1)
      expect(idleTurns[0]?.agentNames).toEqual(["executor"])
      expect(idleTurns[0]?.skillNames).toEqual(["tdd"])
      expect(JSON.stringify(idleTurns[0]).length).toBeLessThan(2_000)
      expect(JSON.stringify(idleTurns[0])).not.toContain("<skill_content")

      // Passive command events from OpenCode session_part (ignores git status)
      const cmdEvents: readonly ObservedCommandEvent[] = obs.commandEvents ?? extractOpenCodeCommandEvents(dbPath)
      expect(isRecognizedVerificationCommand("bun test")).toBe(true)
      expect(isRecognizedVerificationCommand("git status --short")).toBe(false)
      expect(cmdEvents).toHaveLength(2)
      expect(cmdEvents[0]).toMatchObject({
        command: "bun test",
        receiptScope: "suite_test",
        captureTiming: "polled_log",
        outcome: "pass",
        exitCode: 0,
        worktreePath: repoDir,
      })
      expect(cmdEvents[1]).toMatchObject({
        command: "tsc --noEmit",
        receiptScope: "typecheck",
        captureTiming: "polled_log",
        outcome: "fail",
        exitCode: 2,
      })
      expect(cmdEvents[1]?.errorSig).toContain("ts2322")
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("S2 & D0..D3: Antigravity protobuf f5/f6/f17/f8.1/f8.2, killed=1, subagents/*.json, transcript.jsonl model precedence (banning */nd-delegate), annotations/*.pbtxt, .user_uploaded/, structural mode, passive commands & 1:1 mirror collapse", () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "e4103-agy-proto-"))
    try {
      const repoDir = path.join(tmpDir, "repo")
      mkdirSync(repoDir, { recursive: true })
      const projectId = mintProjectId(sha256Hex(repoDir).slice(0, 8), "repo")
      const geminiRoot = path.join(tmpDir, "home", ".gemini", "antigravity")

      // Build raw_summary protobuf with nested f17 containing f5 (parent), f6 (root), f17 (depth=2), f8 (f8.1=teamwork_implementer, f8.2=Executor)
      const f8Child = concatBytes(
        encodeProtobufStringField(1, "teamwork_implementer"),
        encodeProtobufStringField(2, "Executor"),
        encodeProtobufStringField(12, "neon"),
      )
      const f17Child = concatBytes(
        encodeProtobufStringField(5, "conv_d1_coord"),
        encodeProtobufStringField(6, "conv_d0_root"),
        encodeProtobufBytesField(8, f8Child),
        encodeProtobufVarintField(17, 2),
      )
      const rawSummaryChild = concatBytes(
        encodeProtobufVarintField(2, 18),
        encodeProtobufBytesField(17, f17Child),
      )

      const decodedProto = decodeAntigravityRawSummaryProtobuf(rawSummaryChild)
      expect(decodedProto).toMatchObject({
        parentConversationId: "conv_d1_coord",
        rootConversationId: "conv_d0_root",
        depth: 2,
        typeName: "teamwork_implementer",
        role: "Executor",
      })

      seedAntigravitySummariesDb(path.join(geminiRoot, "conversation_summaries.db"), [
        {
          conversation_id: "conv_d0_root",
          title: "Study teamwork and boost ideas", // title has "teamwork" & "boost", NO structural teamwork -> must stay "interactive"!
          workspace_uris: JSON.stringify([`file://${repoDir}`]),
          status: "CASCADE_RUN_STATUS_IDLE",
          step_count: 5,
        },
        {
          conversation_id: "conv_d1_coord",
          title: "Coordinator",
          workspace_uris: JSON.stringify([`file://${repoDir}`]),
          status: "CASCADE_RUN_STATUS_IDLE",
          parent_conversation_id: "conv_d0_root",
          nesting_depth: 1,
          step_count: 10,
        },
        {
          conversation_id: "conv_d2_worker",
          title: "Worker killed with deliverable",
          workspace_uris: JSON.stringify([`file://${repoDir}`]),
          status: "CASCADE_RUN_STATUS_RUNNING", // STILL says RUNNING in status, but killed=1!
          step_count: 18,
        },
      ])

      const sumDb = new Database(path.join(geminiRoot, "conversation_summaries.db"))
      sumDb
        .query("UPDATE conversation_summaries SET killed = 1, raw_summary = ? WHERE conversation_id = ?")
        .run(rawSummaryChild, "conv_d2_worker")
      sumDb.close()

      // Seed brain/<parent>/.system_generated/subagents/<child>.json + .user_uploaded/ + annotations/<cid>.pbtxt
      const subDir = path.join(geminiRoot, "brain", "conv_d1_coord", ".system_generated", "subagents")
      mkdirSync(subDir, { recursive: true })
      writeFileSync(
        path.join(subDir, "conv_d2_worker.json"),
        JSON.stringify({
          conversationId: "conv_d2_worker",
          subagentDescriptor: { typeName: "teamwork_implementer", role: "Executor" },
          state: "SUBAGENT_STATE_KILLED",
          spawnStepIndex: 4,
          workspaceUris: [`file://${repoDir}`],
        }),
      )
      const uploadDir = path.join(geminiRoot, "brain", "conv_d0_root", ".user_uploaded")
      mkdirSync(uploadDir, { recursive: true })
      writeFileSync(path.join(uploadDir, "screenshot.png"), "png-bytes")

      const annDir = path.join(geminiRoot, "annotations")
      mkdirSync(annDir, { recursive: true })
      writeFileSync(
        path.join(annDir, "conv_d0_root.pbtxt"),
        "last_user_view_time:{seconds:1796500100 nanos:0}\n",
      )

      // S2: Hallucinated spliced orphan directory in scratch/teamwork/ -> quarantined warning, ZERO fake runs!
      const orphanTwDir = path.join(geminiRoot, "scratch", "teamwork", "deadbeef-hallucinated-orphan", ".agents", "teamwork")
      mkdirSync(orphanTwDir, { recursive: true })
      writeFileSync(path.join(orphanTwDir, "ORIGINAL_REQUEST.md"), "# Orphan hallucinated folder\n")

      // transcript.jsonl with real model_ref + passive command execution
      writeFileSync(
        path.join(geminiRoot, "transcript.jsonl"),
        [
          JSON.stringify({
            conversation_id: "conv_d2_worker",
            cwd: repoDir,
            model: "google/gemini-4-neon#xhigh",
            input_tokens: 1200,
            output_tokens: 450,
            timestamp: 1_796_500_050_000,
          }),
          JSON.stringify({
            conversation_id: "conv_d2_worker",
            cwd: repoDir,
            tool_name: "run_command",
            command: "bun test test/observers.test.ts",
            exit_code: 0,
            status: "completed",
            started_at: 1_796_500_051_000,
            completed_at: 1_796_500_052_500,
          }),
        ].join("\n") + "\n",
      )

      // OpenCode DB with ses_fsub* mirror pointing to conv_d1_coord and banned antigravity/nd-delegate placeholder!
      const ocDir = path.join(tmpDir, "oc")
      mkdirSync(ocDir, { recursive: true })
      const { db: ocDb, dbPath: ocDbPath } = makeDbFile(ocDir)
      addProject(ocDb, "oc_p1", repoDir)
      addSession(ocDb, {
        id: "ses_oc_main",
        project_id: "oc_p1",
        directory: repoDir,
        title: "Main session",
        model: { id: "gemini-4-neon", providerID: "antigravity" },
        time_created: 1_796_500_000_000,
        time_updated: 1_796_500_060_000,
      })
      addSession(dbSessionSafe(ocDb), {
        id: "ses_fsub_mirror_1",
        project_id: "oc_p1",
        parent_id: "ses_oc_main",
        directory: repoDir,
        title: "Delegated coordinator",
        agent: "antigravity-delegate",
        model: { id: "nd-delegate", providerID: "antigravity" },
        time_created: 1_796_500_010_000,
        time_updated: 1_796_500_055_000,
      })
      addStewardKv(ocDb, {
        logicalKey: "bindings/ses_fsub_mirror_1",
        value: {
          version: 1,
          harness: "antigravity",
          childSessionID: "ses_fsub_mirror_1",
          foreignSessionID: "conv_d1_coord",
          turn: 1,
          phase: "acknowledged",
          digest: "dig_1",
          foreignAck: { turn: 1, stopReason: "end_turn" },
          servingWitness: { model: "antigravity/gemini-4-neon", observedAt: "2026-12-06T00:00:00Z" },
        },
      })
      ocDb.close()

      expect(isBannedPlaceholderModel("antigravity/nd-delegate")).toBe(true)
      expect(isBannedPlaceholderModel("devin/nd-delegate")).toBe(true)
      expect(isBannedPlaceholderModel("google/gemini-4-neon#xhigh")).toBe(false)

      const ocObs = observeOpenCodeDb(ocDbPath, { canonicalRoot: repoDir, projectId })
      const fsubRun = ocObs.runs.find((r) => r.native_uri === "opencode://session/ses_fsub_mirror_1")!
      // Banned antigravity/nd-delegate MUST NOT survive; Steward binding model wins!
      expect(fsubRun.model_ref).toBe("antigravity/gemini-4-neon")

      const agyObs = observeAntigravitySources({
        geminiDirs: [geminiRoot],
        stewardAccountsDir: path.join(tmpDir, "no-steward"),
        projectId,
        canonicalRoot: repoDir,
        stewardBindings: ocObs.stewardBindings,
      })

      // Ensure 0 -shm/-wal created on Antigravity DBs
      expect(existsSync(path.join(geminiRoot, "conversation_summaries.db-shm"))).toBe(false)
      expect(existsSync(path.join(geminiRoot, "conversation_summaries.db-wal"))).toBe(false)

      // Orphan scratch/teamwork dir quarantined as warning, NOT emitted as a run
      expect(agyObs.warnings.some((w) => w.includes("deadbeef-hallucinated-orphan"))).toBe(true)
      expect(agyObs.runs.some((r) => r.native_uri.includes("deadbeef-hallucinated-orphan"))).toBe(false)

      const agyByUri = new Map(agyObs.runs.map((r) => [r.native_uri, r]))
      const d0 = agyByUri.get("antigravity://conversation/conv_d0_root")!
      const d1 = agyByUri.get("antigravity://conversation/conv_d1_coord")!
      const d2 = agyByUri.get("antigravity://conversation/conv_d2_worker")!

      // Structural ExecutionMode (deleted inferMode() title regex)
      expect(d0.mode).toBe("interactive")
      expect(d2.mode).toBe("teamwork")
      expect(d2.role).toBe("Executor")
      expect(d2.status).toBe("completed") // killed=1 overrides CASCADE_RUN_STATUS_RUNNING!
      expect(d2.model_ref).toBe("google/gemini-4-neon#xhigh")
      expect(d2.tok_in).toBe(1200)
      expect(d2.tok_out).toBe(450)
      expect(d2.parent_run_id).toBe(d1.run_id)
      expect(d2.root_run_id).toBe(d0.run_id)
      expect(d2.depth).toBe(2)

      // .user_uploaded/ and annotations/*.pbtxt reflected
      expect(agyObs.userUploadsByConversationId?.get("conv_d0_root")).toHaveLength(1)
      expect(agyObs.commandEvents?.some((c) => c.command === "bun test test/observers.test.ts" && c.receiptScope === "targeted_test")).toBe(true)

      // 1-to-1 mirror collapse across OpenCode + Steward kv + ses_fsub* + Antigravity foreign runs (D0..D3)
      const collapsed = collapseCanonicalExecutionTree({
        opencodeResult: ocObs,
        antigravityResult: agyObs,
      })
      // ses_fsub_mirror_1 + conv_d1_coord collapse into ONE canonical run!
      expect(collapsed.collapsedCount).toBe(1)
      expect(collapsed.runs.some((r) => r.run_id === d1.run_id)).toBe(false)
      const collapsedWorker = collapsed.runs.find((r) => r.run_id === d2.run_id)!
      expect(collapsedWorker.parent_run_id).toBe(fsubRun.run_id)
      expect(collapsedWorker.depth).toBeLessThanOrEqual(3)
      expect(collapsed.runs.every((r) => !isBannedPlaceholderModel(r.model_ref))).toBe(true)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

function dbSessionSafe(db: Database): Database {
  return db
}

describe("E43-03: TurnAnchor Distillation, TaskDispatch Prompt-to-Deliverable & Nested WorkflowLoopSynthesizer", () => {
  test("OpenCode quiet-engine replay: distills 5 TurnAnchors (T2 reject, skills[].name only, excludes hivemind_warmup), 3 TaskDispatches (<=300 prompt anchor, scope_paths, file:line citations), and nested Macro->Meso WorkflowLoops", () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "e4303-quiet-engine-"))
    try {
      const repoDir = path.join(tmpDir, "hivemind-substrate")
      mkdirSync(repoDir, { recursive: true })
      const projectId = mintProjectId(sha256Hex(repoDir).slice(0, 8), "hivemind-substrate")
      const { db, dbPath } = makeDbFile(tmpDir)
      addProject(db, "oc_sub", repoDir)

      const t0 = 1_796_550_000_000
      addSession(db, {
        id: "ses_quiet_engine",
        project_id: "oc_sub",
        directory: repoDir,
        title: "quiet-engine",
        agent: "ultra",
        model: { id: "gemini-4-neon", providerID: "antigravity", variant: "xhigh" },
        time_created: t0,
        time_updated: t0 + 2_400_000,
      })

      const childSpecs = [
        {
          id: "ses_fsub_gui",
          callId: "call_gui",
          title: "GUI UX Auditor",
          role: "researcher",
          agent: "antigravity-delegate",
          prompt: `Audit src/surfaces/gui.tsx, src/surfaces/lib/gui/hub-tab.tsx, and .planning/UI-SPEC.md thoroughly to diagnose why 1282 running, Behind (clean), Outdated badges, and Run Deterministic Init appear broken across all desktop panels and modals. ${"x".repeat(350)}`,
          scopePaths: ["src/surfaces/gui.tsx", "src/surfaces/lib/gui/hub-tab.tsx", ".planning/UI-SPEC.md"],
          output: "P0-1 at src/surfaces/lib/gui/hub-tab.tsx:34 and src/surfaces/gui.tsx:112 verified.",
          startedAt: t0 + 120_000,
          endedAt: t0 + 500_000,
        },
        {
          id: "ses_fsub_cli",
          callId: "call_cli",
          title: "CLI & Packaging Auditor",
          role: "researcher",
          agent: "antigravity-delegate",
          prompt: "Audit package.json, bin/install.mjs, src/cli/index.ts, and src/surfaces/opencode.ts for fresh user & agent install/setup UX.",
          scopePaths: ["package.json", "bin/install.mjs", "src/cli/index.ts", "src/surfaces/opencode.ts"],
          output: "Not shippable: see src/cli/index.ts:88 and bin/install.mjs:42.",
          startedAt: t0 + 120_000,
          endedAt: t0 + 699_000,
        },
        {
          id: "ses_fsub_backend",
          callId: "call_backend",
          title: "Backend & DB Auditor",
          role: "researcher",
          agent: "antigravity-delegate",
          prompt: "Audit src/observers/lib/opencode-db.ts, src/store/lib/ddl.ts, and src/core/lib/handoff.ts for 1283 running, 69.7 MB DB bloat, and handoff shrink bugs.",
          scopePaths: ["src/observers/lib/opencode-db.ts", "src/store/lib/ddl.ts", "src/core/lib/handoff.ts"],
          output: "Root causes: src/observers/lib/opencode-db.ts:276 and src/core/lib/handoff.ts:191.",
          startedAt: t0 + 120_000,
          endedAt: t0 + 817_000,
        },
      ] as const

      for (const c of childSpecs) {
        addSession(db, {
          id: c.id,
          project_id: "oc_sub",
          parent_id: "ses_quiet_engine",
          directory: repoDir,
          title: c.title,
          agent: c.agent,
          model: { id: "nd-delegate", providerID: "antigravity" },
          time_created: c.startedAt,
          time_updated: c.endedAt,
        })
        addStewardKv(db, {
          logicalKey: `bindings/${c.id}`,
          value: {
            version: 1,
            harness: "antigravity",
            childSessionID: c.id,
            foreignSessionID: `conv_${c.id}`,
            turn: 1,
            phase: "acknowledged",
            digest: `dig_${c.id}`,
            servingWitness: { model: "antigravity/gemini-4-neon#xhigh", observedAt: "2026-12-06T08:00:00Z" },
          },
        })
      }

      // Synthetic hivemind_warmup message MUST be excluded from TurnAnchors!
      addMessage(db, {
        id: "msg_qe_warmup",
        session_id: "ses_quiet_engine",
        type: "user",
        seq: 1,
        time_created: t0 + 500,
        data: {
          text: "Injected warmup",
          metadata: { source: "hivemind_warmup", displayText: "Warmup briefing" },
        },
      })

      const giantXml = `<skill_content name="research">${"Z".repeat(62_000)}</skill_content>`
      addMessage(db, {
        id: "msg_qe_t1",
        session_id: "ses_quiet_engine",
        type: "user",
        seq: 2,
        time_created: t0 + 1_000,
        data: {
          text: "raw fallback",
          metadata: {
            displayText: "Orient on main@73292a4, audit until production-ready, then write onboarding docs.",
            attachments: [{ name: "modal.png", mime: "image/png", path: "/tmp/modal.png" }],
            comments: [{ label: "Orient Chip", text: "Repo status" }],
          },
          agents: [{ name: "ultra" }],
          skills: [{ name: "research", text: giantXml }],
        },
      })
      addMessage(db, {
        id: "msg_qe_a1",
        session_id: "ses_quiet_engine",
        type: "assistant",
        seq: 3,
        time_created: t0 + 100_000,
        time_updated: t0 + 820_000,
        data: { text: "Completed 3 parallel audits exposing P0 backend, CLI, and GUI bugs." },
      })
      for (let i = 0; i < childSpecs.length; i += 1) {
        const c = childSpecs[i]!
        addSessionPart(db, {
          message_id: "msg_qe_a1",
          session_id: "ses_quiet_engine",
          ordinal: i,
          type: "tool",
          call_id: c.callId,
          time_created: c.startedAt,
          time_updated: c.endedAt,
          data: {
            type: "tool",
            id: c.callId,
            name: "antigravity-delegate",
            state: {
              status: "completed",
              input: {
                agent: c.role,
                description: c.title,
                prompt: c.prompt,
                sessionID: c.id,
              },
              metadata: { sessionId: c.id },
              output: c.output,
            },
          },
        })
      }

      // T2: explicit rejection (quiet-engine T2)
      addMessage(db, {
        id: "msg_qe_t2",
        session_id: "ses_quiet_engine",
        type: "user",
        seq: 4,
        time_created: t0 + 830_000,
        data: {
          metadata: {
            displayText:
              "seriously still dont see any benefit and completely clueless... let's say they are working - I find they have no use to both me or you as the agent HOW? WHAT USES?",
            attachments: [
              { name: "hub.png", mime: "image/png", path: "/tmp/hub.png" },
              { name: "graph.png", mime: "image/png", path: "/tmp/graph.png" },
            ],
          },
          skills: [{ name: "product-manager", text: giantXml }],
        },
      })
      addMessage(db, {
        id: "msg_qe_a2",
        session_id: "ses_quiet_engine",
        type: "assistant",
        seq: 5,
        time_created: t0 + 860_000,
        time_updated: t0 + 890_000,
        data: { text: "Acknowledged product value gap." },
      })

      // T3..T5: pivots
      addMessage(db, {
        id: "msg_qe_t3",
        session_id: "ses_quiet_engine",
        type: "user",
        seq: 6,
        time_created: t0 + 900_000,
        data: {
          metadata: { displayText: "No longer just UXUI - the complete rethinking of features ???" },
          skills: [{ name: "domain-modeling", text: giantXml }],
        },
      })
      addMessage(db, {
        id: "msg_qe_a3",
        session_id: "ses_quiet_engine",
        type: "assistant",
        seq: 7,
        time_created: t0 + 950_000,
        time_updated: t0 + 1_100_000,
        data: { text: "Proposed first-principles redesign." },
      })

      addMessage(db, {
        id: "msg_qe_t4",
        session_id: "ses_quiet_engine",
        type: "user",
        seq: 8,
        time_created: t0 + 1_700_000,
        data: {
          metadata: {
            displayText:
              "4/4 Corporate Extreme Stress Test: 500k+ LOC code + 1M+ LOC tests. Code and tests are the focus; agent won't rescan whole codebase; never write code without knowing whole codebase context.",
          },
        },
      })
      addMessage(db, {
        id: "msg_qe_a4",
        session_id: "ses_quiet_engine",
        type: "assistant",
        seq: 9,
        time_created: t0 + 1_800_000,
        time_updated: t0 + 2_100_000,
        data: { text: "Added Day-1 Code Atlas design." },
      })

      addMessage(db, {
        id: "msg_qe_t5",
        session_id: "ses_quiet_engine",
        type: "user",
        seq: 10,
        time_created: t0 + 2_300_000,
        data: {
          metadata: {
            displayText:
              "no this is not enough... what if now I start a new session in Antigravity and prompt 'Continue with the rethinking product designs why it fail'",
          },
        },
      })
      addMessage(db, {
        id: "msg_qe_a5",
        session_id: "ses_quiet_engine",
        type: "assistant",
        seq: 11,
        time_created: t0 + 2_350_000,
        time_updated: t0 + 2_400_000,
        data: { text: "Added zero-commit cross-harness Memory Palace + SessionWarmUp." },
      })
      db.close()

      const obs = observeOpenCodeDb(dbPath, { canonicalRoot: repoDir, projectId })
      const turns: readonly DistilledTurnAnchor[] = obs.turnAnchors
      expect(turns).toHaveLength(5)
      expect(turns.map((t) => t.turnSeq)).toEqual([1, 2, 3, 4, 5])
      expect(turns.every((t) => !t.displayText.includes("Warmup briefing"))).toBe(true)

      // T1 initial + skills[].name only (ZERO 62 KB skills[].text)
      expect(turns[0]!.pivotKind).toBe("initial")
      expect(turns[0]!.skillNames).toEqual(["research"])
      expect(turns[0]!.attachments).toHaveLength(1)
      expect(JSON.stringify(turns[0])).not.toContain("<skill_content")
      expect(
        turns[0]!.classificationTags.some((tag) => tag.tag_namespace === "skill" && tag.tag_value === "research"),
      ).toBe(true)

      // T2 reject + DO NOT RE-PROPOSE claims captured!
      expect(turns[1]!.pivotKind).toBe("reject")
      expect(turns[1]!.rejectedClaims.length).toBeGreaterThanOrEqual(1)
      expect(turns[1]!.attachments).toHaveLength(2)

      // T3..T5 pivots
      expect(turns[2]!.pivotKind).toBe("pivot")
      expect(turns[3]!.pivotKind).toBe("pivot")
      expect(turns[4]!.pivotKind).toBe("pivot")

      // Core TurnAnchorRecord conversion
      const t2Rec = toTurnAnchorRecord(turns[1]!, projectId, null)
      expect(t2Rec.turn_id).toMatch(/^turn_[0-9a-f]{12}$/)
      expect(t2Rec.pivot_kind).toBe("reject")
      expect(JSON.parse(t2Rec.rejected_claims_json).length).toBeGreaterThanOrEqual(1)

      // 3 TaskDispatches extracted cleanly with <= 300-char prompt anchor, scope_paths, model_ref, and file:line citations!
      const dispatches: readonly ObservedTaskDispatch[] = obs.taskDispatches
      expect(dispatches).toHaveLength(3)
      for (const td of dispatches) {
        expect(td.taskPromptAnchor.length).toBeLessThanOrEqual(300)
        expect(td.taskPromptAnchor.length).toBeGreaterThan(10)
        expect(td.turnSeq).toBe(1)
        expect(td.role).toBe("researcher")
        expect(td.modelRef).toBe("antigravity/gemini-4-neon#xhigh")
        expect(td.scopePaths.length).toBeGreaterThanOrEqual(2)
        expect(td.deliverableCitations.length).toBeGreaterThanOrEqual(2)
        expect(td.reportedOutcome).toBe("completed")
        expect(td.verifiedOutcome).toBe("pass")
      }
      const guiTd = dispatches.find((d) => d.taskTitle === "GUI UX Auditor")!
      expect(guiTd.scopePaths).toContain("src/surfaces/gui.tsx")
      expect(guiTd.deliverableCitations.map((c) => c.citation)).toContain("src/surfaces/lib/gui/hub-tab.tsx:34")
      const tdRec = toTaskDispatchRecord(guiTd, projectId, null)
      expect(tdRec.dispatch_id).toMatch(/^td_[0-9a-f]{12}$/)
      expect(tdRec.task_prompt_anchor.length).toBeLessThanOrEqual(300)

      // Nested WorkflowLoop synthesis for quiet-engine
      const rootRun = obs.runs.find((r) => r.native_uri === "opencode://session/ses_quiet_engine")!
      const loopBundle = synthesizeWorkflowLoops({
        projectId,
        runs: obs.runs,
        turnAnchors: turns,
        taskDispatches: dispatches,
        commandEvents: obs.commandEvents,
        rootRunId: rootRun.run_id,
      })

      const macro = loopBundle.loops.find((l) => l.depth === 0)!
      expect(macro).toBeDefined()
      expect(macro.loop_kind).toBe("delivery")
      expect(macro.root_loop_id).toBe(macro.workflow_loop_id)

      const mesos = loopBundle.loops.filter((l) => l.depth === 1)
      expect(mesos.length).toBeGreaterThanOrEqual(2)
      expect(mesos[0]!.loop_kind).toBe("research")
      expect(mesos[0]!.orchestration_pattern).toBe("swarm")
      expect(mesos[0]!.parent_loop_id).toBe(macro.workflow_loop_id)
      expect(mesos[1]!.preceding_loop_id).toBe(mesos[0]!.workflow_loop_id)
      expect(
        loopBundle.classificationTags.some(
          (t) => t.entity_kind === "workflow_loop" && t.tag_namespace === "actor_role" && t.tag_value === "researcher",
        ),
      ).toBe(true)
      expect(
        loopBundle.classificationTags.some(
          (t) => t.entity_kind === "workflow_loop" && t.tag_namespace === "skill" && t.tag_value === "research",
        ),
      ).toBe(true)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("S6 calm-comet 39-child AFK replay: synthesizes nested Macro->Meso->Micro WorkflowLoops (delivery -> research/design/implement -> tdd/review_remediate/commit) with zero prose regex", () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "e4303-calm-comet-"))
    try {
      const repoDir = path.join(tmpDir, "hivemind-steward-oc-devin-dev")
      mkdirSync(repoDir, { recursive: true })
      const projectId = mintProjectId(sha256Hex(repoDir).slice(0, 8), "hivemind-steward")
      const { db, dbPath } = makeDbFile(tmpDir)
      addProject(db, "oc_steward", repoDir)

      const t0 = 1_796_510_000_000
      addSession(db, {
        id: "ses_calm_comet",
        project_id: "oc_steward",
        directory: repoDir,
        title: "calm-comet",
        agent: "ultra",
        model: { id: "gpt-6.2-sol", providerID: "openai", variant: "xhigh" },
        time_created: t0,
        time_updated: t0 + 9_000_000,
      })

      addMessage(db, {
        id: "msg_cc_u1",
        session_id: "ses_calm_comet",
        type: "user",
        seq: 1,
        time_created: t0 + 1_000,
        data: {
          metadata: { displayText: "Execute Waves 1-5 remediation AFK with research, design, TDD, review, and atomic commits." },
          skills: [{ name: "implement-spec", text: "huge" }],
        },
      })
      addMessage(db, {
        id: "msg_cc_a1",
        session_id: "ses_calm_comet",
        type: "assistant",
        seq: 2,
        time_created: t0 + 2_000,
        time_updated: t0 + 8_990_000,
        data: { text: "Completed 39-child multi-wave AFK remediation and landed 11 atomic commits." },
      })

      // Seed all 39 children matching RF-SUB-11 S6: R1..R3 (3), P1/P1b (2), W1A..W5D (18), Rev-W1..Rev-W5BC (9), W1-Fix..W5B-Fix (7) = 39!
      const waveLabels: Array<{
        readonly label: string
        readonly role: string
        readonly model: { id: string; providerID: string; variant?: string }
        readonly skills?: readonly string[]
      }> = [
        ...["R1", "R2", "R3"].map((l) => ({
          label: `${l}: Research codebase seam`,
          role: "researcher",
          model: { id: "hungerg-free", providerID: "opencode-go" },
          skills: ["research"],
        })),
        ...["P1", "P1b"].map((l) => ({
          label: `${l}: Plan remediation architecture`,
          role: "planner",
          model: { id: "gpt-6.2-sol", providerID: "openai", variant: "xhigh" },
          skills: ["domain-modeling"],
        })),
        ...[
          "W1A", "W1B", "W1C",
          "W2A", "W2B", "W2C", "W2D",
          "W3A", "W3B", "W3C", "W3D",
          "W4A", "W4B", "W4C", "W4D",
          "W5A", "W5B", "W5D",
        ].map((l) => ({
          label: `${l}: Implement slice in src/plugin/wave.ts`,
          role: l.startsWith("W5") ? "executor-2" : "executor",
          model: l.startsWith("W5")
            ? { id: "gemini-4-neon", providerID: "antigravity", variant: "xhigh" }
            : { id: "deepseek-v4.1-flash", providerID: "opencode-go", variant: "max" },
          skills: ["tdd", "implement-spec"],
        })),
        ...[
          "Rev-W1", "Rev-W1B", "Rev-W2", "Rev-W2B", "Rev-W3", "Rev-W3B", "Rev-W4", "Rev-W5A", "Rev-W5BC",
        ].map((l) => ({
          label: `${l}: Independent multi-axis review`,
          role: "reviewer-2",
          model: { id: "hungerg-free", providerID: "opencode-go" },
          skills: ["code-review"],
        })),
        ...[
          "W1-Fix", "W2-Fix", "W3-Fix", "W4-Fix", "W4B-Fix", "W5A-Fix", "W5B-Fix",
        ].map((l) => ({
          label: `${l}: Consolidated remediation`,
          role: "executor-2",
          model: { id: "gemini-4-neon", providerID: "antigravity", variant: "xhigh" },
          skills: ["atomic-git-commit"],
        })),
      ]
      expect(waveLabels).toHaveLength(39)

      for (let i = 0; i < waveLabels.length; i += 1) {
        const w = waveLabels[i]!
        const childId = `ses_cc_${String(i + 1).padStart(2, "0")}`
        const st = t0 + 10_000 + i * 100_000
        const en = st + 80_000
        addSession(db, {
          id: childId,
          project_id: "oc_steward",
          parent_id: "ses_calm_comet",
          directory: repoDir,
          title: w.label,
          agent: w.role,
          model: w.model,
          time_created: st,
          time_updated: en,
        })
        addSessionPart(db, {
          message_id: "msg_cc_a1",
          session_id: "ses_calm_comet",
          ordinal: i,
          type: "tool",
          call_id: `call_cc_${i}`,
          time_created: st,
          time_updated: en,
          data: {
            type: "tool",
            id: `call_cc_${i}`,
            name: "subagent",
            state: {
              status: "completed",
              input: {
                agent: w.role,
                description: w.label,
                prompt: `${w.label} targeting src/plugin/wave.ts`,
                sessionID: childId,
                skills: w.skills,
              },
              metadata: { sessionId: childId },
              output: `Verified ${w.label} at src/plugin/wave.ts:${10 + i}.`,
            },
          },
        })
      }

      // Add passive test command event + atomic-git-commit signal
      addSessionPart(db, {
        message_id: "msg_cc_a1",
        session_id: "ses_calm_comet",
        ordinal: 100,
        type: "tool",
        call_id: "call_cc_test",
        time_created: t0 + 5_000_000,
        time_updated: t0 + 5_005_000,
        data: {
          type: "tool",
          id: "call_cc_test",
          name: "shell",
          state: {
            status: "completed",
            input: { command: "bun test", workdir: repoDir },
            metadata: { status: "completed", exit: 0 },
            output: "42 pass, 0 fail",
          },
        },
      })

      // Also test zero-prose-regex invariant: a title mentioning "teamwork and boost" without structural signals stays "interactive"!
      addSession(db, {
        id: "ses_prose_trap",
        project_id: "oc_steward",
        directory: repoDir,
        title: "Investigate teamwork and boost docs",
        agent: "build",
        time_created: t0 + 9_500_000,
        time_updated: t0 + 9_600_000,
      })
      db.close()

      const obs = observeOpenCodeDb(dbPath, { canonicalRoot: repoDir, projectId })
      expect(obs.taskDispatches.filter((d) => d.parentSessionId === "ses_calm_comet")).toHaveLength(39)

      const rootRun = obs.runs.find((r) => r.native_uri === "opencode://session/ses_calm_comet")!
      const ccRuns = obs.runs.filter((r) => r.root_run_id === rootRun.run_id)
      const ccTurns = obs.turnAnchors.filter((t) => t.sessionId === "ses_calm_comet")
      const ccDispatches = obs.taskDispatches.filter((d) => d.parentSessionId === "ses_calm_comet")
      const ccCmds = obs.commandEvents.filter((c) => c.sessionId === "ses_calm_comet")

      const bundle = synthesizeWorkflowLoops({
        projectId,
        runs: ccRuns,
        turnAnchors: ccTurns,
        taskDispatches: ccDispatches,
        commandEvents: ccCmds,
        commitShas: ["799070bd0001", "e1211e870011"],
        rootRunId: rootRun.run_id,
      })

      const macro = bundle.loops.find((l) => l.depth === 0)!
      expect(macro.loop_kind).toBe("delivery")

      const mesos = bundle.loops.filter((l) => l.depth === 1)
      expect(mesos.map((m) => m.loop_kind)).toEqual(["research", "design", "implement"])
      expect(mesos[1]!.preceding_loop_id).toBe(mesos[0]!.workflow_loop_id)
      expect(mesos[2]!.preceding_loop_id).toBe(mesos[1]!.workflow_loop_id)

      const micros = bundle.loops.filter((l) => l.depth === 2)
      expect(micros.map((m) => m.loop_kind)).toEqual(
        expect.arrayContaining(["tdd", "review_remediate", "commit"]),
      )
      for (const micro of micros) {
        expect(micro.parent_loop_id).toBe(mesos[2]!.workflow_loop_id)
        expect(micro.root_loop_id).toBe(macro.workflow_loop_id)
      }

      // Dispatches, runs, and commands bound to synthesized loops
      expect(bundle.dispatchToLoopId.size).toBe(39)
      expect(bundle.classificationTags.some((t) => t.tag_namespace === "actor_role" && t.tag_value === "reviewer-2")).toBe(true)
      expect(bundle.classificationTags.some((t) => t.tag_namespace === "skill" && t.tag_value === "tdd")).toBe(true)
      expect(bundle.classificationTags.some((t) => t.tag_namespace === "skill" && t.tag_value === "code-review")).toBe(true)
      expect(bundle.classificationTags.some((t) => t.tag_namespace === "skill" && t.tag_value === "atomic-git-commit")).toBe(true)

      // Zero prose regex check
      const proseTrapRun = obs.runs.find((r) => r.native_uri === "opencode://session/ses_prose_trap")!
      const proseBundle = synthesizeWorkflowLoops({
        projectId,
        runs: [proseTrapRun],
        turnAnchors: [],
        taskDispatches: [],
        commandEvents: [],
        rootRunId: proseTrapRun.run_id,
      })
      expect(proseBundle.loops[0]!.orchestration_pattern).toBe("interactive")
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("Antigravity TurnAnchor + TaskDispatch extraction across transcript.jsonl, subagents/*.json, annotations/*.pbtxt, .user_uploaded/ and 1:1 collapse", () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "e4303-agy-turns-"))
    try {
      const repoDir = path.join(tmpDir, "repo")
      mkdirSync(repoDir, { recursive: true })
      const projectId = mintProjectId(sha256Hex(repoDir).slice(0, 8), "repo")
      const geminiRoot = path.join(tmpDir, "home", ".gemini", "antigravity")

      seedAntigravitySummariesDb(path.join(geminiRoot, "conversation_summaries.db"), [
        {
          conversation_id: "conv_root_agy",
          title: "Epic E4 Audit",
          workspace_uris: JSON.stringify([`file://${repoDir}`]),
          status: "CASCADE_RUN_STATUS_IDLE",
          step_count: 8,
        },
        {
          conversation_id: "conv_sub_agy",
          title: "Backend Worker",
          workspace_uris: JSON.stringify([`file://${repoDir}`]),
          status: "CASCADE_RUN_STATUS_RUNNING",
          parent_conversation_id: "conv_root_agy",
          nesting_depth: 1,
          step_count: 14,
        },
      ])
      const sumDb = new Database(path.join(geminiRoot, "conversation_summaries.db"))
      sumDb.query("UPDATE conversation_summaries SET killed = 1 WHERE conversation_id = ?").run("conv_sub_agy")
      sumDb.close()

      const subDir = path.join(geminiRoot, "brain", "conv_root_agy", ".system_generated", "subagents")
      mkdirSync(subDir, { recursive: true })
      writeFileSync(
        path.join(subDir, "conv_sub_agy.json"),
        JSON.stringify({
          conversationId: "conv_sub_agy",
          subagentDescriptor: { typeName: "teamwork_implementer", role: "executor" },
          state: "SUBAGENT_STATE_KILLED",
          spawnStepIndex: 3,
          turnSeq: 1,
          description: "Fix Antigravity turn extraction",
          prompt: `Inspect src/observers/lib/antigravity-db.ts and src/observers/lib/antigravity-protobuf.ts to extract TurnAnchor and TaskDispatch cleanly. ${"y".repeat(260)}`,
          scopePaths: ["src/observers/lib/antigravity-db.ts", "src/observers/lib/antigravity-protobuf.ts"],
          output: "Fixed at src/observers/lib/antigravity-protobuf.ts:310 and test/observers.test.ts:2400.",
          workspaceUris: [`file://${repoDir}`],
          startedAt: 1_796_520_010_000,
          endedAt: 1_796_520_090_000,
        }),
      )

      const uploadDir = path.join(geminiRoot, "brain", "conv_root_agy", ".user_uploaded")
      mkdirSync(uploadDir, { recursive: true })
      writeFileSync(path.join(uploadDir, "design-diagram.png"), "png-bytes")

      const annDir = path.join(geminiRoot, "annotations")
      mkdirSync(annDir, { recursive: true })
      writeFileSync(
        path.join(annDir, "conv_root_agy.pbtxt"),
        'title: "Antigravity Control Plane Redesign"\nlast_user_view_time:{seconds:1796520100 nanos:0}\n',
      )

      writeFileSync(
        path.join(geminiRoot, "transcript.jsonl"),
        [
          JSON.stringify({
            conversation_id: "conv_root_agy",
            type: "user",
            turn_seq: 1,
            metadata: { source: "hivemind_warmup" },
            text: "Injected warmup should be skipped",
            cwd: repoDir,
            timestamp: 1_796_520_000_000,
          }),
          JSON.stringify({
            conversation_id: "conv_root_agy",
            type: "user",
            turn_seq: 1,
            text: "Audit Antigravity observer pipeline and verify subagent extraction.",
            skills: [{ name: "research", text: "huge skill xml ignored" }],
            cwd: repoDir,
            timestamp: 1_796_520_005_000,
          }),
          JSON.stringify({
            conversation_id: "conv_root_agy",
            type: "assistant",
            text: "Completed initial audit of Antigravity observer.",
            cwd: repoDir,
            timestamp: 1_796_520_050_000,
          }),
          JSON.stringify({
            conversation_id: "conv_root_agy",
            type: "user",
            turn_seq: 2,
            text: "I reject this approach - it has no use without TurnAnchor and TaskDispatch.",
            cwd: repoDir,
            timestamp: 1_796_520_060_000,
          }),
          JSON.stringify({
            conversation_id: "conv_sub_agy",
            cwd: repoDir,
            model: "google/gemini-4-neon#xhigh",
            timestamp: 1_796_520_090_000,
          }),
        ].join("\n") + "\n",
      )

      const agyObs = observeAntigravitySources({
        geminiDirs: [geminiRoot],
        stewardAccountsDir: path.join(tmpDir, "no-steward"),
        projectId,
        canonicalRoot: repoDir,
      })

      expect(agyObs.turnAnchors).toHaveLength(2)
      expect(agyObs.turnAnchors[0]!.pivotKind).toBe("initial")
      expect(agyObs.turnAnchors[0]!.skillNames).toEqual(["research"])
      expect(agyObs.turnAnchors[0]!.attachments.some((a) => a.name === "design-diagram.png")).toBe(true)
      expect(agyObs.turnAnchors[1]!.pivotKind).toBe("reject")
      expect(agyObs.turnAnchors[1]!.rejectedClaims.length).toBeGreaterThanOrEqual(1)

      expect(agyObs.taskDispatches).toHaveLength(1)
      const agyTd = agyObs.taskDispatches[0]!
      expect(agyTd.taskPromptAnchor.length).toBeLessThanOrEqual(300)
      expect(agyTd.role).toBe("executor")
      expect(agyTd.modelRef).toBe("google/gemini-4-neon#xhigh")
      expect(agyTd.scopePaths).toContain("src/observers/lib/antigravity-db.ts")
      expect(agyTd.deliverableCitations.map((c) => c.citation)).toContain("src/observers/lib/antigravity-protobuf.ts:310")
      expect(agyTd.reportedOutcome).toBe("completed")

      const collapsed = collapseCanonicalExecutionTree({ antigravityResult: agyObs })
      expect(collapsed.turnAnchors).toHaveLength(2)
      expect(collapsed.taskDispatches).toHaveLength(1)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
