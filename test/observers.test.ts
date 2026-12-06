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
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { parseRegistryHarnessId, type AcpWireFrame } from "../packages/acp-contract/index.ts"
import { SchemaDriftError, ValidationError, mintProjectId } from "../src/core/index.ts"
import { sha256Hex } from "../src/core/crypto.ts"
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
  normalizeTier2HookPayload,
  observeAntigravitySources,
  observeOpenCodeDb,
  observeT3CodeDb,
  openExternalSqliteReadOnly,
  prepareHarnessLaunch,
  queryExternalSqliteReadOnly,
  resolveRegistryPayload,
  selectDialectIdForHarness,
  verifyArtifactIntegrity,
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

      // Transient SQLITE_CORRUPT/SQLITE_ERROR on immutable-ro triggers single direct-ro retry
      writer.close()
      const cleanDbPath = path.join(tmpDir, "transient.db")
      const cleanWriter = new Database(cleanDbPath)
      cleanWriter.exec("CREATE TABLE t (v INTEGER PRIMARY KEY); INSERT INTO t VALUES (42);")
      cleanWriter.close()

      let attempt = 0
      const retried = queryExternalSqliteReadOnly(cleanDbPath, (db, meta) => {
        attempt += 1
        if (attempt === 1) {
          const err = new Error("database disk image is malformed") as Error & { code: string }
          err.code = "SQLITE_CORRUPT"
          throw err
        }
        expect(meta.mode).toBe("direct-ro")
        expect(meta.retried).toBe(true)
        return (db.query("SELECT v FROM t").get() as { v: number }).v
      })
      expect(retried).toBe(42)
      expect(attempt).toBe(2)
    } finally {
      try {
        writer.close()
      } catch {
        // intentional: writer may already be closed
      }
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
})
