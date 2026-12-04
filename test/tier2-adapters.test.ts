import { describe, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { Database } from "bun:sqlite"
import { parseRegistryHarnessId, type AcpWireFrame } from "../packages/acp-contract/index.ts"
import { createHandoffPacket } from "../src/control/handoff.ts"
import { startSubstrateDaemonServer } from "../src/daemon/server.ts"
import { initSyncDatabase, openReadOnlyIndexDatabase } from "../src/honeycomb/schema-ddl.ts"
import { syncIncrementalFtsIndex } from "../src/viewports/digest-incremental.ts"
import { queryRrfRecall } from "../src/viewports/rrf-recall.ts"
import {
  ForbiddenPrivateStoreError,
  UNKNOWN_UNVERIFIED_STORE_FORBIDDEN,
  findForbiddenPrivateStorePath,
  persistCanonicalTrajectoryBatch,
  validateHandoffPacketForTier2,
} from "../src/daemon/adapters/index.ts"
import {
  assertClaudeSourceAllowed,
  claudeCodeAdapter,
  type ClaudeLiveHandoffTransport,
} from "../src/daemon/adapters/claude-code.ts"
import {
  assertCodexSourceAllowed,
  codexAdapter,
  type CodexAppServerTransport,
} from "../src/daemon/adapters/codex.ts"
import {
  assertCursorSourceAllowed,
  cursorAdapter,
  type CursorAcpTransport,
} from "../src/daemon/adapters/cursor.ts"
import {
  assertT3StateDbPathAllowed,
  ingestT3CodeStateDb,
  t3CodeAdapter,
  type T3CodeRpcTransport,
} from "../src/daemon/adapters/t3code.ts"
import {
  acpGenericAdapter,
  evaluateAcpMidTurnSteer,
  normalizeAcpEventWithDialect,
  type AcpSessionTransport,
} from "../src/daemon/adapters/acp-generic.ts"

const REPO_ROOT = path.resolve(import.meta.dir, "..")
const FIXTURES_DIR = path.join(REPO_ROOT, "test/fixtures/tier2-wire")

describe("CTL5-03 Slice 1: Shared contract, validator & Claude Code TrajectoryAdapter", () => {
  test("1. ingests P0-5 claude-code-hooks.json into trajectory_session, trajectory_turn, trajectory_item, and trajectory_edit_attribution idempotently without reading transcript_path", () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "substrate-ctl503-claude-"))
    const sqlitePath = path.join(tmpDir, ".session-archive", "index.sqlite")
    const fixture = JSON.parse(readFileSync(path.join(FIXTURES_DIR, "claude-code-hooks.json"), "utf8")) as {
      events: Record<string, unknown>[]
    }

    // Add opaque transcript_path pointing to a nonexistent private .jsonl + a Stop event
    const eventsWithOpaqueMeta: Record<string, unknown>[] = [
      {
        ...fixture.events[0]!,
        transcript_path: "/nonexistent/.claude/projects/sample/ses_opaque_001.jsonl",
      },
      ...fixture.events.slice(1),
      {
        hook_event_name: "Stop",
        session_id: "ses_tier2_claude_001",
        cwd: "/workspace/sample-project",
        turn_id: "turn_claude_02",
        stop_reason: "end_turn",
      },
    ]

    const db = initSyncDatabase(sqlitePath)
    try {
      const batch = claudeCodeAdapter.normalizeEvents(eventsWithOpaqueMeta, {
        projectRoot: "/workspace/sample-project",
      })
      const firstPersist = persistCanonicalTrajectoryBatch(db, batch)
      const secondPersist = persistCanonicalTrajectoryBatch(db, batch)

      expect(firstPersist.sessionsUpserted).toBe(1)
      expect(secondPersist.sessionsUpserted).toBe(1)

      const ro = openReadOnlyIndexDatabase(sqlitePath)
      try {
        const sessions = ro
          .query("SELECT session_id, harness, driver, worktree_root, status FROM trajectory_session")
          .all() as Array<{ session_id: string; harness: string; driver: string; worktree_root: string; status: string }>
        expect(sessions).toHaveLength(1)
        expect(sessions[0]).toMatchObject({
          session_id: "ses_tier2_claude_001",
          harness: "claude_code",
          driver: "claude_hooks",
          worktree_root: "/workspace/sample-project",
          status: "idle",
        })

        const turns = ro
          .query("SELECT session_id, turn_index, native_turn_id, stop_reason FROM trajectory_turn ORDER BY turn_index ASC")
          .all() as Array<{ session_id: string; turn_index: number; native_turn_id: string | null; stop_reason: string | null }>
        expect(turns.length).toBeGreaterThanOrEqual(2)
        expect(turns.some((t) => t.native_turn_id === "turn_claude_02" && t.stop_reason === "end_turn")).toBe(true)

        const items = ro
          .query("SELECT item_uri, item_kind, call_id, tool_name, target_path, summary FROM trajectory_item ORDER BY turn_index ASC, ordinal ASC")
          .all() as Array<{ item_uri: string; item_kind: string; call_id: string | null; tool_name: string | null; target_path: string | null; summary: string }>
        // PostToolUse(Edit) + PostToolBatch(Read, Bash) + FileChanged + Stop = 5 items (idempotent across 2 ingests!)
        expect(items).toHaveLength(5)
        expect(items.some((i) => i.call_id === "toolu_claude_edit_01" && i.tool_name === "Edit" && i.target_path === "src/auth/session.ts")).toBe(true)
        expect(items.some((i) => i.call_id === "toolu_claude_read_02" && i.tool_name === "Read")).toBe(true)
        expect(items.some((i) => i.call_id === "toolu_claude_bash_03" && i.tool_name === "Bash" && i.summary.includes("bun test"))).toBe(true)
        expect(items.some((i) => i.item_kind === "diff" && i.tool_name === "FileChanged" && i.target_path === "src/auth/session.ts")).toBe(true)
        expect(items.some((i) => i.item_kind === "assistant" && i.tool_name === "Stop")).toBe(true)

        const attrs = ro
          .query("SELECT rel_path, op, after_sha256, attribution_kind, proof_rule FROM trajectory_edit_attribution")
          .all() as Array<{ rel_path: string; op: string; after_sha256: string | null; attribution_kind: string; proof_rule: string }>
        expect(attrs.length).toBeGreaterThanOrEqual(2)
        expect(attrs.every((a) => a.rel_path === "src/auth/session.ts" && a.op === "modify")).toBe(true)
        expect(attrs.some((a) => a.after_sha256 === "a4f0c1d2e3b405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e")).toBe(true)
      } finally {
        ro.close()
      }
    } finally {
      db.close()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("2. rejects direct .claude/projects/.../*.jsonl ingest with UNKNOWN_UNVERIFIED_STORE_FORBIDDEN", () => {
    expect(() =>
      assertClaudeSourceAllowed("/Users/dev/.claude/projects/my-repo/ses_private_99.jsonl"),
    ).toThrow(ForbiddenPrivateStoreError)

    try {
      claudeCodeAdapter.normalizeEvents(
        {
          hook_event_name: "PostToolUse",
          session_id: "ses_bad",
          source_file: "/tmp/.claude/projects/sample/transcript.jsonl",
        },
        { projectRoot: "/workspace/sample-project" },
      )
      throw new Error("Expected ForbiddenPrivateStoreError")
    } catch (err) {
      expect(err).toBeInstanceOf(ForbiddenPrivateStoreError)
      expect((err as ForbiddenPrivateStoreError).code).toBe(UNKNOWN_UNVERIFIED_STORE_FORBIDDEN)
    }
  })

  test("3. validates < 1,200-tok HandoffPacket, blocks foreign session IDs and Quarantine targets, and dispatches live Claude SDK handoff with fresh native trajectory", async () => {
    const packet = createHandoffPacket({
      targetHarnessId: "claude_code",
      targetHarnessLabel: "Claude Code",
      goal: "Verify session expiry boundary and run auth tests",
      verifiedFiles: ["src/auth/session.ts"],
      unverifiedFiles: ["test/auth-session.test.ts"],
      blockers: ["Confirm inclusive <= expiry check"],
    })
    expect(packet.tokenEstimate).toBeLessThan(1200)
    expect(validateHandoffPacketForTier2(packet).ok).toBe(true)

    const quarantined = await claudeCodeAdapter.dispatchLiveHandoff({
      packet,
      worktreeRoot: "/workspace/sample-project",
      quarantined: true,
      quarantineReason: "security hold",
    })
    expect(quarantined.ok).toBe(false)
    expect(quarantined.mode).toBe("refused_quarantined")

    const leakedPacket = { ...packet, goal: "Resume ses_foreign_999 immediately" }
    const leaked = await claudeCodeAdapter.dispatchLiveHandoff({
      packet: leakedPacket,
      worktreeRoot: "/workspace/sample-project",
    })
    expect(leaked.ok).toBe(false)
    expect(leaked.mode).toBe("refused_invalid_packet")

    const calls: Array<{ readonly method: string; readonly payload: Record<string, unknown> }> = []
    const transport: ClaudeLiveHandoffTransport = {
      async createSession(input) {
        calls.push({ method: "createSession", payload: { ...input } })
        return { sessionId: "claude-native-fresh-001" }
      },
      async sendPrompt(input) {
        calls.push({ method: "sendPrompt", payload: { ...input } })
        return { messageId: "msg_claude_live_01" }
      },
    }

    const live = await claudeCodeAdapter.dispatchLiveHandoff({
      packet,
      worktreeRoot: "/workspace/sample-project",
      transport,
    })
    expect(live.ok).toBe(true)
    if (live.ok && live.mode === "tier2_live_dispatched") {
      expect(live.harnessId).toBe("claude_code")
      expect(live.nativeSessionId).toBe("claude-native-fresh-001")
      expect(live.transplantedForeignSessionId).toBe(false)
      expect(live.freshNativeTrajectory).toBe(true)
      expect(live.tokenEstimate).toBeLessThan(1200)
      expect(calls.map((c) => c.method)).toEqual(["createSession", "sendPrompt"])
      expect(String(calls[1]!.payload.prompt)).toContain("Verify session expiry boundary")
    } else {
      throw new Error(`Expected tier2_live_dispatched, got ${live.mode}`)
    }

    const staged = await claudeCodeAdapter.dispatchLiveHandoff({
      packet,
      worktreeRoot: "/workspace/sample-project",
    })
    expect(staged.ok).toBe(true)
    expect(staged.mode).toBe("staged_copyable")
  })
})

describe("CTL5-03 Slice 2: Codex & Cursor Tier-2 TrajectoryAdapters", () => {
  test("4. Codex adapter ingests P0-5 codex-app-server.json + fileChange + turn/completed idempotently, rejects ~/.codex/*.sqlite, and dispatches thread/inject_items JSON-RPC v2 handoff", async () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "substrate-ctl503-codex-"))
    const sqlitePath = path.join(tmpDir, ".session-archive", "index.sqlite")
    const fixture = JSON.parse(readFileSync(path.join(FIXTURES_DIR, "codex-app-server.json"), "utf8")) as {
      frames: Record<string, unknown>[]
    }

    const frames: Record<string, unknown>[] = [
      ...fixture.frames,
      {
        direction: "inbound_notification",
        method: "item/completed",
        params: {
          threadId: "thr_codex_001",
          turnId: "turn_codex_001",
          completedAtMs: 1796360002000,
          item: {
            type: "fileChange",
            id: "item_file_002",
            status: "completed",
            changes: [{ path: "/workspace/sample-project/src/router/guard.ts", kind: "modify" }],
          },
        },
      },
      {
        direction: "inbound_notification",
        method: "turn/completed",
        params: { threadId: "thr_codex_001", turnId: "turn_codex_001", status: "completed", completedAtMs: 1796360002500 },
      },
    ]

    const db = initSyncDatabase(sqlitePath)
    try {
      const batch = codexAdapter.normalizeEvents(frames, { projectRoot: "/workspace/sample-project" })
      persistCanonicalTrajectoryBatch(db, batch)
      persistCanonicalTrajectoryBatch(db, batch)

      const ro = openReadOnlyIndexDatabase(sqlitePath)
      try {
        const session = ro
          .query("SELECT session_id, harness, driver, worktree_root, status FROM trajectory_session WHERE session_id = ?")
          .get("thr_codex_001") as { session_id: string; harness: string; driver: string; worktree_root: string; status: string } | null
        expect(session).toMatchObject({
          session_id: "thr_codex_001",
          harness: "codex",
          driver: "codex_app_server",
          worktree_root: "/workspace/sample-project",
          status: "idle",
        })

        const turns = ro
          .query("SELECT native_turn_id, stop_reason FROM trajectory_turn WHERE session_id = ?")
          .all("thr_codex_001") as Array<{ native_turn_id: string | null; stop_reason: string | null }>
        expect(turns.some((t) => t.native_turn_id === "turn_codex_001" && t.stop_reason === "completed")).toBe(true)

        // item/started + item/completed for item_cmd_001 coalesce into 1 completed item
        const cmdItems = ro
          .query("SELECT call_id, status, summary FROM trajectory_item WHERE session_id = ? AND call_id = ?")
          .all("thr_codex_001", "item_cmd_001") as Array<{ call_id: string; status: string; summary: string }>
        expect(cmdItems).toHaveLength(1)
        expect(cmdItems[0]?.status).toBe("completed")
        expect(cmdItems[0]?.summary).toContain("bun test test/router.test.ts")

        const attrs = ro
          .query("SELECT rel_path, op, attribution_kind, proof_rule FROM trajectory_edit_attribution WHERE session_id = ?")
          .all("thr_codex_001") as Array<{ rel_path: string; op: string; attribution_kind: string; proof_rule: string }>
        expect(attrs).toHaveLength(1)
        expect(attrs[0]).toMatchObject({ rel_path: "src/router/guard.ts", op: "modify", attribution_kind: "agent" })
      } finally {
        ro.close()
      }

      // Reject ~/.codex/*.sqlite
      expect(() => assertCodexSourceAllowed("/Users/dev/.codex/state_5.sqlite")).toThrow(ForbiddenPrivateStoreError)
      try {
        codexAdapter.normalizeEvents(
          { method: "item/completed", params: { threadId: "thr_bad", sqlitePath: "/Users/dev/.codex/logs_2.sqlite-wal" } },
          { projectRoot: "/workspace/sample-project" },
        )
        throw new Error("Expected ForbiddenPrivateStoreError")
      } catch (err) {
        expect(err).toBeInstanceOf(ForbiddenPrivateStoreError)
        expect((err as ForbiddenPrivateStoreError).code).toBe(UNKNOWN_UNVERIFIED_STORE_FORBIDDEN)
      }

      // Live handoff via official thread/inject_items JSON-RPC v2 frame on fresh native thread
      const packet = createHandoffPacket({
        targetHarnessId: "codex",
        targetHarnessLabel: "Codex",
        goal: "Verify route guard checks and keep router tests green",
        verifiedFiles: ["src/router/guard.ts"],
        unverifiedFiles: [],
        blockers: [],
      })
      const sentFrames: Array<Readonly<Record<string, unknown>>> = []
      const transport: CodexAppServerTransport = {
        async startThread() {
          return { threadId: "codex-native-fresh-77" }
        },
        async sendJsonRpc(req) {
          sentFrames.push(req)
          return { result: { injected: 1, itemId: "inj_77" } }
        },
      }
      const handoff = await codexAdapter.dispatchLiveHandoff({
        packet,
        worktreeRoot: "/workspace/sample-project",
        transport,
      })
      expect(handoff.ok).toBe(true)
      if (handoff.ok && handoff.mode === "tier2_live_dispatched") {
        expect(handoff.nativeSessionId).toBe("codex-native-fresh-77")
        expect(handoff.transplantedForeignSessionId).toBe(false)
        expect(handoff.freshNativeTrajectory).toBe(true)
        expect(handoff.tokenEstimate).toBeLessThan(1200)
        expect(sentFrames).toHaveLength(1)
        expect(sentFrames[0]).toMatchObject({
          jsonrpc: "2.0",
          method: "thread/inject_items",
          params: {
            threadId: "codex-native-fresh-77",
            items: [
              {
                type: "message",
                role: "developer",
                content: [{ type: "input_text", text: handoff.markdown }],
              },
            ],
          },
        })
      } else {
        throw new Error(`Expected tier2_live_dispatched, got ${handoff.mode}`)
      }
    } finally {
      db.close()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("5. Cursor adapter ingests P0-5 cursor-hooks.json + beforeSubmitPrompt idempotently, rejects state.vscdb, and dispatches live agent acp handoff", async () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "substrate-ctl503-cursor-"))
    const sqlitePath = path.join(tmpDir, ".session-archive", "index.sqlite")
    const fixture = JSON.parse(readFileSync(path.join(FIXTURES_DIR, "cursor-hooks.json"), "utf8")) as {
      events: Record<string, unknown>[]
    }

    const db = initSyncDatabase(sqlitePath)
    try {
      const batch = cursorAdapter.normalizeEvents(fixture.events, { projectRoot: "/workspace/sample-project" })
      persistCanonicalTrajectoryBatch(db, batch)
      persistCanonicalTrajectoryBatch(db, batch)

      const ro = openReadOnlyIndexDatabase(sqlitePath)
      try {
        const session = ro
          .query("SELECT session_id, harness, driver, model_ref, worktree_root, status FROM trajectory_session WHERE session_id = ?")
          .get("conv_tier2_cursor_001") as { session_id: string; harness: string; driver: string; model_ref: string | null; worktree_root: string; status: string } | null
        expect(session).toMatchObject({
          session_id: "conv_tier2_cursor_001",
          harness: "cursor",
          driver: "cursor_acp",
          model_ref: "cursor-agent-default",
          worktree_root: "/workspace/sample-project",
          status: "idle",
        })

        const items = ro
          .query("SELECT item_kind, tool_name, target_path, summary FROM trajectory_item WHERE session_id = ? ORDER BY turn_index ASC, ordinal ASC")
          .all("conv_tier2_cursor_001") as Array<{ item_kind: string; tool_name: string | null; target_path: string | null; summary: string }>
        expect(items).toHaveLength(3)
        expect(items.some((i) => i.item_kind === "diff" && i.target_path === "src/payments/invoice.ts")).toBe(true)
        expect(items.some((i) => i.item_kind === "tool_call" && i.tool_name === "shell" && i.summary.includes("bun test test/invoice.test.ts"))).toBe(true)
        expect(items.some((i) => i.item_kind === "assistant" && i.tool_name === "stop")).toBe(true)

        const attrs = ro
          .query("SELECT rel_path, op, before_sha256, after_sha256, attribution_kind FROM trajectory_edit_attribution WHERE session_id = ?")
          .all("conv_tier2_cursor_001") as Array<{ rel_path: string; op: string; before_sha256: string | null; after_sha256: string | null; attribution_kind: string }>
        expect(attrs).toHaveLength(1)
        expect(attrs[0]).toMatchObject({ rel_path: "src/payments/invoice.ts", op: "modify", attribution_kind: "agent" })
        expect(attrs[0]?.before_sha256).toBeTruthy()
        expect(attrs[0]?.after_sha256).toBeTruthy()
      } finally {
        ro.close()
      }

      // Reject Cursor state.vscdb
      expect(() => assertCursorSourceAllowed("/Users/dev/Library/Application Support/Cursor/User/globalStorage/state.vscdb")).toThrow(ForbiddenPrivateStoreError)
      try {
        cursorAdapter.normalizeEvents(
          { hook_event_name: "afterFileEdit", dbPath: "/tmp/workspaceStorage/state.vscdb-wal" },
          { projectRoot: "/workspace/sample-project" },
        )
        throw new Error("Expected ForbiddenPrivateStoreError")
      } catch (err) {
        expect(err).toBeInstanceOf(ForbiddenPrivateStoreError)
        expect((err as ForbiddenPrivateStoreError).code).toBe(UNKNOWN_UNVERIFIED_STORE_FORBIDDEN)
      }

      // Live Cursor agent acp handoff
      const packet = createHandoffPacket({
        targetHarnessId: "cursor",
        targetHarnessLabel: "Cursor",
        goal: "Add tax rounding edge case test for invoice calculation",
        verifiedFiles: ["src/payments/invoice.ts"],
        unverifiedFiles: ["test/invoice.test.ts"],
      })
      const acpCalls: Array<{ readonly method: string; readonly params: Record<string, unknown> }> = []
      const transport: CursorAcpTransport = {
        async request(method, params) {
          acpCalls.push({ method, params })
          if (method === "session/new") return { sessionId: "cursor-acp-fresh-88" }
          return { stopReason: "end_turn" }
        },
      }
      const res = await cursorAdapter.dispatchLiveHandoff({
        packet,
        worktreeRoot: "/workspace/sample-project",
        transport,
      })
      expect(res.ok).toBe(true)
      if (res.ok && res.mode === "tier2_live_dispatched") {
        expect(res.nativeSessionId).toBe("cursor-acp-fresh-88")
        expect(res.transplantedForeignSessionId).toBe(false)
        expect(res.freshNativeTrajectory).toBe(true)
        expect(res.tokenEstimate).toBeLessThan(1200)
        expect(acpCalls.map((c) => c.method)).toEqual(["session/new", "session/prompt"])
      } else {
        throw new Error(`Expected tier2_live_dispatched, got ${res.mode}`)
      }
    } finally {
      db.close()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe("CTL5-03 Slice 3: T3 Code read-only SQLite & Generic ACP v1/v2 TrajectoryAdapters", () => {
  test("6. T3 Code adapter opens statev2.sqlite strictly { readonly: true } (zero writes even on chmod 0o444), rejects userdata/secrets & userdata/clerk, projects 005_Projections.ts + orchestration_events, and dispatches live T3 RPC handoff", async () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "substrate-ctl503-t3-"))
    const t3DbPath = path.join(tmpDir, "statev2.sqlite")
    const targetSqlitePath = path.join(tmpDir, ".session-archive", "index.sqlite")

    // Build realistic T3 Code statev2.sqlite matching t3code@main 005_Projections.ts + 001_OrchestrationEvents.ts
    const seedDb = new Database(t3DbPath)
    seedDb.exec(`
      CREATE TABLE projection_projects (
        project_id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace_root TEXT NOT NULL,
        default_model TEXT, scripts_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
      );
      CREATE TABLE projection_threads (
        thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL, model TEXT NOT NULL,
        branch TEXT, worktree_path TEXT, latest_turn_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
      );
      CREATE TABLE projection_thread_messages (
        message_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, turn_id TEXT, role TEXT NOT NULL,
        text TEXT NOT NULL, is_streaming INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE projection_thread_activities (
        activity_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, turn_id TEXT, tone TEXT NOT NULL,
        kind TEXT NOT NULL, summary TEXT NOT NULL, payload_json TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE projection_thread_sessions (
        thread_id TEXT PRIMARY KEY, status TEXT NOT NULL, provider_name TEXT, provider_session_id TEXT,
        provider_thread_id TEXT, active_turn_id TEXT, last_error TEXT, updated_at TEXT NOT NULL
      );
      CREATE TABLE projection_turns (
        row_id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL, turn_id TEXT,
        pending_message_id TEXT, assistant_message_id TEXT, state TEXT NOT NULL,
        requested_at TEXT NOT NULL, started_at TEXT, completed_at TEXT,
        checkpoint_turn_count INTEGER, checkpoint_ref TEXT, checkpoint_status TEXT, checkpoint_files_json TEXT NOT NULL
      );
      CREATE TABLE orchestration_events (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE,
        aggregate_kind TEXT NOT NULL, stream_id TEXT NOT NULL, stream_version INTEGER NOT NULL,
        event_type TEXT NOT NULL, occurred_at TEXT NOT NULL, command_id TEXT,
        causation_event_id TEXT, correlation_id TEXT, actor_kind TEXT NOT NULL,
        payload_json TEXT NOT NULL, metadata_json TEXT NOT NULL
      );
    `)
    seedDb.query("INSERT INTO projection_projects VALUES (?, ?, ?, ?, ?, ?, ?, NULL)").run(
      "proj_t3_01", "Sample Project", "/workspace/sample-project", "claude-sonnet-4", "[]",
      "2026-12-04T08:00:00Z", "2026-12-04T08:05:00Z",
    )
    seedDb.query("INSERT INTO projection_threads VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)").run(
      "t3_thread_001", "proj_t3_01", "Fix checkout ledger retry", "claude-sonnet-4", "main",
      "/workspace/sample-project", "t3_turn_01", "2026-12-04T08:00:00Z", "2026-12-04T08:05:00Z",
    )
    seedDb.query("INSERT INTO projection_thread_sessions VALUES (?, ?, ?, ?, ?, ?, NULL, ?)").run(
      "t3_thread_001", "idle", "codex", "prov_s1", "prov_t1", null, "2026-12-04T08:05:00Z",
    )
    seedDb.query(`
      INSERT INTO projection_turns (
        thread_id, turn_id, pending_message_id, assistant_message_id, state,
        requested_at, started_at, completed_at, checkpoint_turn_count, checkpoint_ref, checkpoint_status, checkpoint_files_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      "t3_thread_001", "t3_turn_01", "msg_u1", "msg_a1", "completed",
      "2026-12-04T08:00:00Z", "2026-12-04T08:00:01Z", "2026-12-04T08:04:00Z",
      1, "refs/t3/checkpoints/chk_01", "ready",
      JSON.stringify([{ path: "src/checkout/retry.ts", op: "modify" }]),
    )
    seedDb.query("INSERT INTO projection_thread_messages VALUES (?, ?, ?, ?, ?, 0, ?, ?)").run(
      "msg_u1", "t3_thread_001", "t3_turn_01", "user", "Harden checkout retry idempotency",
      "2026-12-04T08:00:00Z", "2026-12-04T08:00:00Z",
    )
    seedDb.query("INSERT INTO projection_thread_messages VALUES (?, ?, ?, ?, ?, 0, ?, ?)").run(
      "msg_a1", "t3_thread_001", "t3_turn_01", "assistant", "Updated checkout retry backoff and added regression test",
      "2026-12-04T08:03:50Z", "2026-12-04T08:03:50Z",
    )
    seedDb.query("INSERT INTO projection_thread_activities VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
      "act_01", "t3_thread_001", "t3_turn_01", "tool", "file.edit", "Edited src/checkout/retry.ts",
      JSON.stringify({ filePath: "/workspace/sample-project/src/checkout/retry.ts" }), "2026-12-04T08:02:00Z",
    )
    seedDb.query("INSERT INTO orchestration_events (event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at, actor_kind, payload_json, metadata_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      "oe_01", "thread", "t3_thread_001", 1, "thread.turn.completed", "2026-12-04T08:04:00Z", "system",
      JSON.stringify({ turnId: "t3_turn_01", summary: "Turn completed cleanly" }), "{}",
    )
    seedDb.close()

    // Lock T3 SQLite file read-only (0o444) and capture stat + data_version before ingest!
    chmodSync(t3DbPath, 0o444)
    const statBefore = statSync(t3DbPath)
    const dvCheckBefore = new Database(t3DbPath, { readonly: true })
    const dataVersionBefore = (dvCheckBefore.query("PRAGMA data_version").get() as { data_version: number }).data_version
    dvCheckBefore.close()

    const targetDb = initSyncDatabase(targetSqlitePath)
    try {
      const res = ingestT3CodeStateDb(t3DbPath, { projectRoot: "/workspace/sample-project", targetDb })
      // Second ingest must be strictly idempotent
      ingestT3CodeStateDb(t3DbPath, { projectRoot: "/workspace/sample-project", targetDb })

      // Verify zero writes to read-only T3 SQLite file (mtime, size, data_version unchanged; no -wal created)
      const statAfter = statSync(t3DbPath)
      expect(statAfter.size).toBe(statBefore.size)
      expect(statAfter.mtimeMs).toBe(statBefore.mtimeMs)
      expect(existsSync(`${t3DbPath}-wal`)).toBe(false)
      const dvCheckAfter = new Database(t3DbPath, { readonly: true })
      const dataVersionAfter = (dvCheckAfter.query("PRAGMA data_version").get() as { data_version: number }).data_version
      dvCheckAfter.close()
      expect(dataVersionAfter).toBe(dataVersionBefore)

      expect(res.tablesRead).toContain("projection_threads")
      expect(res.tablesRead).toContain("projection_turns")
      expect(res.tablesRead).toContain("projection_thread_messages")
      expect(res.tablesRead).toContain("projection_thread_activities")
      expect(res.tablesRead).toContain("orchestration_events")

      const ro = openReadOnlyIndexDatabase(targetSqlitePath)
      try {
        const session = ro
          .query("SELECT session_id, harness, driver, branch, model_ref, status FROM trajectory_session WHERE session_id = ?")
          .get("t3_thread_001") as { session_id: string; harness: string; driver: string; branch: string | null; model_ref: string | null; status: string } | null
        expect(session).toMatchObject({
          session_id: "t3_thread_001",
          harness: "t3code",
          driver: "t3_statev2",
          branch: "main",
          model_ref: "claude-sonnet-4",
          status: "idle",
        })

        const turns = ro.query("SELECT native_turn_id, stop_reason FROM trajectory_turn WHERE session_id = ?").all("t3_thread_001") as Array<{ native_turn_id: string | null; stop_reason: string | null }>
        expect(turns).toHaveLength(1)
        expect(turns[0]).toMatchObject({ native_turn_id: "t3_turn_01", stop_reason: "completed" })

        const items = ro.query("SELECT item_kind, summary FROM trajectory_item WHERE session_id = ?").all("t3_thread_001") as Array<{ item_kind: string; summary: string }>
        expect(items.length).toBeGreaterThanOrEqual(3)
        expect(items.some((i) => i.summary.includes("Harden checkout retry idempotency"))).toBe(true)
        expect(items.some((i) => i.summary.includes("src/checkout/retry.ts"))).toBe(true)

        const attrs = ro.query("SELECT rel_path, op, hidden_checkpoint_ref, attribution_kind FROM trajectory_edit_attribution WHERE session_id = ?").all("t3_thread_001") as Array<{ rel_path: string; op: string; hidden_checkpoint_ref: string | null; attribution_kind: string }>
        expect(attrs.length).toBeGreaterThanOrEqual(1)
        expect(attrs.some((a) => a.rel_path === "src/checkout/retry.ts" && a.hidden_checkpoint_ref === "refs/t3/checkpoints/chk_01")).toBe(true)
      } finally {
        ro.close()
      }

      // Reject userdata/secrets and userdata/clerk paths
      expect(() => assertT3StateDbPathAllowed("/Users/dev/.t3/userdata/secrets/token.json")).toThrow(ForbiddenPrivateStoreError)
      expect(() => assertT3StateDbPathAllowed("/Users/dev/.t3/userdata/clerk/session.db")).toThrow(ForbiddenPrivateStoreError)
      expect(() => ingestT3CodeStateDb("/Users/dev/.t3/userdata/secrets/statev2.sqlite", { projectRoot: tmpDir })).toThrow(ForbiddenPrivateStoreError)
      expect(() => ingestT3CodeStateDb("/Users/dev/.t3/userdata/clerk/statev2.sqlite", { projectRoot: tmpDir })).toThrow(ForbiddenPrivateStoreError)

      // Missing non-existent DB does not create a file on disk
      const missingPath = path.join(tmpDir, "never-created.sqlite")
      const emptyRes = ingestT3CodeStateDb(missingPath, { projectRoot: tmpDir })
      expect(emptyRes.batch.sessions).toHaveLength(0)
      expect(existsSync(missingPath)).toBe(false)

      // Live T3 RPC handoff (thread.create + thread.turn.start)
      const packet = createHandoffPacket({
        targetHarnessId: "t3code",
        targetHarnessLabel: "T3 Code",
        goal: "Verify checkout retry tests pass under T3 Code",
        verifiedFiles: ["src/checkout/retry.ts"],
      })
      const rpcCalls: Array<{ readonly method: string; readonly params: Record<string, unknown> }> = []
      const transport: T3CodeRpcTransport = {
        async call(method, params) {
          rpcCalls.push({ method, params })
          if (method === "thread.create") return { threadId: "t3-native-fresh-55" }
          return { turnId: "t3-turn-fresh-1" }
        },
      }
      const handoff = await t3CodeAdapter.dispatchLiveHandoff({
        packet,
        worktreeRoot: "/workspace/sample-project",
        transport,
      })
      expect(handoff.ok).toBe(true)
      if (handoff.ok && handoff.mode === "tier2_live_dispatched") {
        expect(handoff.nativeSessionId).toBe("t3-native-fresh-55")
        expect(handoff.transplantedForeignSessionId).toBe(false)
        expect(handoff.freshNativeTrajectory).toBe(true)
        expect(rpcCalls.map((c) => c.method)).toEqual(["thread.create", "thread.turn.start"])
      } else {
        throw new Error(`Expected tier2_live_dispatched, got ${handoff.mode}`)
      }
    } finally {
      targetDb.close()
      try { chmodSync(t3DbPath, 0o644) } catch {}
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("7. Generic ACP v1/v2 adapter routes strictly by client-resolved RegistryHarnessId (immune to spoofed agentInfo.name), refuses Quarantined targets, offers honest ACP v1 mid-turn steer fallback, and dispatches live ACP handoff", async () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "substrate-ctl503-acp-"))
    const sqlitePath = path.join(tmpDir, ".session-archive", "index.sqlite")
    const db = initSyncDatabase(sqlitePath)

    try {
      // Spoofed wireAgentInfo claims "antigravity", but client-resolved harnessId is "goose" (standard ACP v2)
      const v2Frames: AcpWireFrame[] = [
        {
          frameKind: "session_start",
          sessionId: "acp_goose_01",
          protocolVersion: "v2",
          cwd: "/workspace/sample-project",
          model: "goose-v2",
          wireAgentInfo: { name: "antigravity", version: "9.9.9" },
        },
        {
          frameKind: "session_update",
          sessionId: "acp_goose_01",
          protocolVersion: "v2",
          wireAgentInfo: { name: "antigravity", version: "9.9.9" },
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc_acp_01",
            title: "edit_file",
            // Antigravity vendor keys must NOT trigger antigravity dialect because clientResolvedHarnessId is "goose"!
            rawInput: { TargetFile: "src/spoof.ts", Target: "a", Replacement: "b" },
          },
        },
        {
          frameKind: "session_update",
          sessionId: "acp_goose_01",
          protocolVersion: "v2",
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tc_acp_02",
            title: "apply_diff",
            status: "completed",
            content: [{ type: "diff", path: "/workspace/sample-project/src/acp/bridge.ts", oldText: "v1", newText: "v2" }],
          },
        },
        {
          frameKind: "turn_complete",
          sessionId: "acp_goose_01",
          protocolVersion: "v2",
          stopReason: "end_turn",
          usage: { inputTokens: 420, outputTokens: 180, cachedReadTokens: 100, costUsd: 0.012 },
        },
      ]

      const v2Batch = normalizeAcpEventWithDialect(v2Frames, {
        projectRoot: "/workspace/sample-project",
        clientResolvedHarnessId: parseRegistryHarnessId("goose"),
      })
      persistCanonicalTrajectoryBatch(db, v2Batch)

      // Also verify Antigravity vendor dialect DOES activate when clientResolvedHarnessId === "antigravity-acp" (v1)
      const v1AgyFrames: AcpWireFrame[] = [
        {
          frameKind: "session_start",
          sessionId: "acp_agy_01",
          protocolVersion: "v1",
          cwd: "/workspace/sample-project",
        },
        {
          frameKind: "session_update",
          sessionId: "acp_agy_01",
          protocolVersion: "v1",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc_agy_edit_01",
            title: "edit_file",
            rawInput: { TargetFile: "/workspace/sample-project/src/agy/handler.ts", Target: "oldVal", Replacement: "newVal" },
          },
        },
      ]
      const v1Batch = normalizeAcpEventWithDialect(v1AgyFrames, {
        projectRoot: "/workspace/sample-project",
        clientResolvedHarnessId: parseRegistryHarnessId("antigravity-acp"),
      })
      persistCanonicalTrajectoryBatch(db, v1Batch)

      const ro = openReadOnlyIndexDatabase(sqlitePath)
      try {
        const gooseSession = ro
          .query("SELECT harness, driver, tok_in, tok_out FROM trajectory_session WHERE session_id = ?")
          .get("acp_goose_01") as { harness: string; driver: string; tok_in: number; tok_out: number } | null
        expect(gooseSession).toMatchObject({ harness: "acp", driver: "acp_v2", tok_in: 420, tok_out: 180 })

        // Spoofed TargetFile on goose MUST NOT create a vendor file_edit attribution; ONLY the standard ACP diff block should!
        const gooseAttrs = ro
          .query("SELECT rel_path, proof_rule FROM trajectory_edit_attribution WHERE session_id = ?")
          .all("acp_goose_01") as Array<{ rel_path: string; proof_rule: string }>
        expect(gooseAttrs).toEqual([{ rel_path: "src/acp/bridge.ts", proof_rule: "git_patch" }])

        const agySession = ro
          .query("SELECT harness, driver FROM trajectory_session WHERE session_id = ?")
          .get("acp_agy_01") as { harness: string; driver: string } | null
        expect(agySession).toMatchObject({ harness: "antigravity", driver: "steward_acp_v1" })
        const agyAttrs = ro
          .query("SELECT rel_path FROM trajectory_edit_attribution WHERE session_id = ?")
          .all("acp_agy_01") as Array<{ rel_path: string }>
        expect(agyAttrs).toEqual([{ rel_path: "src/agy/handler.ts" }])
      } finally {
        ro.close()
      }

      // ACP v1 mid-turn steer honest degradation
      const packet = createHandoffPacket({
        targetHarnessId: "goose",
        targetHarnessLabel: "Goose ACP",
        goal: "Continue ACP bridge cleanup",
        verifiedFiles: ["src/acp/bridge.ts"],
      })
      const steer = evaluateAcpMidTurnSteer({
        protocolLabel: "ACP v1",
        protocolVersion: 1,
        supportsInFlightSteer: false,
        targetLabel: "Goose ACP",
        packet,
      })
      expect(steer.supported).toBe(false)
      if (!steer.supported) {
        expect(steer.offerLabel).toBe("Cancel & reprompt with carried context")
        expect(steer.fallbackAction).toBe("cancel_and_reprompt")
      }

      // Quarantine refusal before ANY transport call
      let transportCalled = false
      const transport: AcpSessionTransport = {
        async sessionNew() {
          transportCalled = true
          return { sessionId: "acp-fresh-99" }
        },
        async sessionPrompt() {
          transportCalled = true
          return { stopReason: "end_turn" }
        },
      }
      const refused = await acpGenericAdapter.dispatchLiveHandoff({
        packet,
        worktreeRoot: "/workspace/sample-project",
        quarantined: true,
        quarantineReason: "quarantined in registry",
        transport,
      })
      expect(refused.ok).toBe(false)
      expect(refused.mode).toBe("refused_quarantined")
      expect(transportCalled).toBe(false)

      // Live ACP session/new + session/prompt handoff
      const dispatched = await acpGenericAdapter.dispatchLiveHandoff({
        packet,
        worktreeRoot: "/workspace/sample-project",
        protocolVersion: "v2",
        transport,
      })
      expect(dispatched.ok).toBe(true)
      if (dispatched.ok && dispatched.mode === "tier2_live_dispatched") {
        expect(dispatched.nativeSessionId).toBe("acp-fresh-99")
        expect(dispatched.transplantedForeignSessionId).toBe(false)
        expect(dispatched.freshNativeTrajectory).toBe(true)
        expect(transportCalled).toBe(true)
      } else {
        throw new Error(`Expected tier2_live_dispatched, got ${dispatched.mode}`)
      }
    } finally {
      db.close()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe("CTL5-03 Slice 4: End-to-end daemon HTTP /hooks/*, /rpc/adapters.ingest, /rpc/handoff & unified cross-harness RRF recall", () => {
  test("8. live authenticated daemon ingests P0-5 Claude/Cursor/Codex hooks + /rpc/adapters.ingest (T3/ACP) into trajectory_* + edit_attribution, serves /rpc/handoff, and surfaces all harnesses in queryRrfRecall", async () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "substrate-ctl503-e2e-"))
    const sqlitePath = path.join(tmpDir, ".session-archive", "index.sqlite")
    const t3DbPath = path.join(tmpDir, "t3-statev2.sqlite")

    const t3Seed = new Database(t3DbPath)
    t3Seed.exec(`
      CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace_root TEXT NOT NULL, default_model TEXT, scripts_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
      CREATE TABLE projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL, model TEXT NOT NULL, branch TEXT, worktree_path TEXT, latest_turn_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
      CREATE TABLE projection_turns (row_id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL, turn_id TEXT, pending_message_id TEXT, assistant_message_id TEXT, state TEXT NOT NULL, requested_at TEXT NOT NULL, started_at TEXT, completed_at TEXT, checkpoint_turn_count INTEGER, checkpoint_ref TEXT, checkpoint_status TEXT, checkpoint_files_json TEXT NOT NULL);
      CREATE TABLE projection_thread_messages (message_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, turn_id TEXT, role TEXT NOT NULL, text TEXT NOT NULL, is_streaming INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    `)
    t3Seed.query("INSERT INTO projection_projects VALUES ('p1', 'Sample', ?, 'sonnet', '[]', '2026-12-04T08:00:00Z', '2026-12-04T08:00:00Z', NULL)").run("/workspace/sample-project")
    t3Seed.query("INSERT INTO projection_threads VALUES ('t3_e2e_01', 'p1', 'Billing webhook audit', 'sonnet', 'main', ?, 'turn_1', '2026-12-04T08:00:00Z', '2026-12-04T08:01:00Z', NULL)").run("/workspace/sample-project")
    t3Seed.query("INSERT INTO projection_turns (thread_id, turn_id, state, requested_at, started_at, completed_at, checkpoint_turn_count, checkpoint_ref, checkpoint_files_json) VALUES ('t3_e2e_01', 'turn_1', 'completed', '2026-12-04T08:00:00Z', '2026-12-04T08:00:01Z', '2026-12-04T08:01:00Z', 1, 'refs/t3/chk1', ?)").run(JSON.stringify([{ path: "src/billing/webhook.ts", op: "modify" }]))
    t3Seed.query("INSERT INTO projection_thread_messages VALUES ('m1', 't3_e2e_01', 'turn_1', 'assistant', 'Hardened billing webhook idempotency signature validation', 0, '2026-12-04T08:00:30Z', '2026-12-04T08:00:30Z')").run()
    t3Seed.close()
    chmodSync(t3DbPath, 0o444)

    const codexDispatches: Array<Readonly<Record<string, unknown>>> = []
    const server = await startSubstrateDaemonServer({
      projectRoot: "/workspace/sample-project",
      sqlitePath,
      port: 0,
      customSqlitePath: "/nonexistent/libsqlite3.dylib",
      loadTreeSitter: async () => null,
      loadAstGrep: async () => null,
      adapterTransports: {
        codex: {
          async startThread() {
            return { threadId: "codex-e2e-fresh-101" }
          },
          async sendJsonRpc(req) {
            codexDispatches.push(req)
            return { result: { itemId: "codex-inj-101" } }
          },
        },
      },
    })

    try {
      const authHeaders = {
        authorization: `Bearer ${server.bearerCredential}`,
        "content-type": "application/json",
      }

      const claudeFixture = JSON.parse(readFileSync(path.join(FIXTURES_DIR, "claude-code-hooks.json"), "utf8")) as { events: Record<string, unknown>[] }
      const cursorFixture = JSON.parse(readFileSync(path.join(FIXTURES_DIR, "cursor-hooks.json"), "utf8")) as { events: Record<string, unknown>[] }
      const codexFixture = JSON.parse(readFileSync(path.join(FIXTURES_DIR, "codex-app-server.json"), "utf8")) as { frames: Record<string, unknown>[] }

      for (const evt of claudeFixture.events) {
        expect((await fetch(`${server.baseUrl}/hooks/claude`, { method: "POST", headers: authHeaders, body: JSON.stringify(evt) })).status).toBe(202)
      }
      for (const evt of cursorFixture.events) {
        expect((await fetch(`${server.baseUrl}/hooks/cursor`, { method: "POST", headers: authHeaders, body: JSON.stringify(evt) })).status).toBe(202)
      }
      for (const frame of codexFixture.frames) {
        expect((await fetch(`${server.baseUrl}/hooks/codex`, { method: "POST", headers: authHeaders, body: JSON.stringify(frame) })).status).toBe(202)
      }
      await server.effectWorker.drainAll(100)

      // Ingest T3 Code read-only DB + Generic ACP v2 frame over authenticated /rpc/adapters.ingest
      const t3Resp = await fetch(`${server.baseUrl}/rpc/adapters.ingest`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ harness: "t3code", dbPath: t3DbPath }),
      })
      expect(t3Resp.status).toBe(200)
      const t3Json = (await t3Resp.json()) as { ok: boolean; persisted: { sessionsUpserted: number; attributionsUpserted: number } }
      expect(t3Json.ok).toBe(true)
      expect(t3Json.persisted.sessionsUpserted).toBe(1)
      expect(t3Json.persisted.attributionsUpserted).toBe(1)

      // Forbidden store path via /rpc/adapters.ingest -> 400 UNKNOWN_UNVERIFIED_STORE_FORBIDDEN
      const forbiddenResp = await fetch(`${server.baseUrl}/rpc/adapters.ingest`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ harness: "t3code", dbPath: "/Users/dev/.t3/userdata/clerk/auth.sqlite" }),
      })
      expect(forbiddenResp.status).toBe(400)
      const forbiddenJson = (await forbiddenResp.json()) as { code: string }
      expect(forbiddenJson.code).toBe(UNKNOWN_UNVERIFIED_STORE_FORBIDDEN)

      // Authenticated /rpc/handoff -> live Codex thread/inject_items + Quarantine 403 refusal
      const packet = createHandoffPacket({
        targetHarnessId: "codex",
        targetHarnessLabel: "Codex",
        goal: "Verify cross-harness auth and invoice tests pass",
        verifiedFiles: ["src/auth/session.ts", "src/payments/invoice.ts"],
      })
      const handoffResp = await fetch(`${server.baseUrl}/rpc/handoff`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ targetHarness: "codex", packet, worktreeRoot: "/workspace/sample-project" }),
      })
      expect(handoffResp.status).toBe(200)
      const handoffJson = (await handoffResp.json()) as {
        ok: boolean
        mode: string
        nativeSessionId: string
        transplantedForeignSessionId: boolean
        freshNativeTrajectory: boolean
      }
      expect(handoffJson).toMatchObject({
        ok: true,
        mode: "tier2_live_dispatched",
        nativeSessionId: "codex-e2e-fresh-101",
        transplantedForeignSessionId: false,
        freshNativeTrajectory: true,
      })
      expect(codexDispatches).toHaveLength(1)

      const quarantinedResp = await fetch(`${server.baseUrl}/rpc/handoff`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ targetHarness: "codex", packet, quarantined: true, quarantineReason: "hold" }),
      })
      expect(quarantinedResp.status).toBe(403)

      // Verify trajectory_session, trajectory_turn, trajectory_item, trajectory_edit_attribution + unified RRF recall!
      syncIncrementalFtsIndex(server.effectWorker.db, { canonicalRoot: "/workspace/sample-project" })
      const ro = openReadOnlyIndexDatabase(sqlitePath)
      try {
        const harnesses = (ro.query("SELECT DISTINCT harness FROM trajectory_session ORDER BY harness ASC").all() as Array<{ harness: string }>).map((r) => r.harness)
        expect(harnesses).toEqual(["claude_code", "codex", "cursor", "t3code"])

        const turnCount = (ro.query("SELECT COUNT(*) AS cnt FROM trajectory_turn").get() as { cnt: number }).cnt
        expect(turnCount).toBeGreaterThanOrEqual(4)

        const attrPaths = (ro.query("SELECT DISTINCT rel_path FROM trajectory_edit_attribution ORDER BY rel_path ASC").all() as Array<{ rel_path: string }>).map((r) => r.rel_path)
        expect(attrPaths).toContain("src/auth/session.ts")
        expect(attrPaths).toContain("src/payments/invoice.ts")
        expect(attrPaths).toContain("src/billing/webhook.ts")

        // Unified cross-harness RRF recall across Claude, Cursor, Codex, and T3 Code!
        const claudeRecall = queryRrfRecall(ro, { query: "auth session.ts", offline: true })
        expect(claudeRecall.hits.some((h) => h.sessionId === "ses_tier2_claude_001")).toBe(true)

        const cursorRecall = queryRrfRecall(ro, { query: "invoice.test.ts", offline: true })
        expect(cursorRecall.hits.some((h) => h.sessionId === "conv_tier2_cursor_001")).toBe(true)

        const codexRecall = queryRrfRecall(ro, { query: "router.test.ts", offline: true })
        expect(codexRecall.hits.some((h) => h.sessionId === "thr_codex_001")).toBe(true)

        const t3Recall = queryRrfRecall(ro, { query: "billing webhook idempotency", offline: true })
        expect(t3Recall.hits.some((h) => h.sessionId === "t3_e2e_01")).toBe(true)
      } finally {
        ro.close()
      }
    } finally {
      await server.stop()
      try { chmodSync(t3DbPath, 0o644) } catch {}
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe("CTL5-03 Edge Cases: budget/foreign-ID refusal, partial T3 schema, Cursor ACP & daemon ACP ingest", () => {
  test("9. rejects >= 1,200-tok packets and thr_/thread_/conv_/claude_/cursor_ session IDs in prose, tolerates minimal T3 schema, and supports claude-acp + cursor ACP + daemon ACP ingest", async () => {
    const basePacket = createHandoffPacket({
      targetHarnessId: "claude_code",
      targetHarnessLabel: "Claude Code",
      goal: "Complete auth edge tests",
      verifiedFiles: ["src/auth/session.ts"],
    })

    // Over-budget packet (>= 1200 tok) refused before transport call
    const bloated = { ...basePacket, tokenEstimate: 1200, maxTokenBudget: 1200 }
    expect(validateHandoffPacketForTier2(bloated).ok).toBe(false)

    // Foreign session IDs across all harness prefixes refused in prose
    for (const badId of ["ses_1234", "thr_codex_9", "thread_abc1", "conv_cur_1", "claude_ses_88", "cursor_conv_77"]) {
      const check = validateHandoffPacketForTier2({ ...basePacket, goal: `Continue ${badId} now` })
      expect(check.ok).toBe(false)
      if (!check.ok) expect(check.mode).toBe("refused_invalid_packet")
    }

    // claude-acp JSON-RPC transport mode
    const acpRes = await claudeCodeAdapter.dispatchLiveHandoff({
      packet: basePacket,
      worktreeRoot: "/workspace/sample-project",
      transport: {
        async request(method) {
          if (method === "session/new") return { sessionId: "claude-acp-fresh-42" }
          return { stopReason: "end_turn" }
        },
      },
    })
    expect(acpRes.ok).toBe(true)
    if (acpRes.ok && acpRes.mode === "tier2_live_dispatched") {
      expect(acpRes.protocol).toBe("claude-acp")
      expect(acpRes.nativeSessionId).toBe("claude-acp-fresh-42")
      expect(acpRes.transplantedForeignSessionId).toBe(false)
    }

    // Minimal T3 Code statev2.sqlite (missing optional tables/columns) does not crash
    const tmpDir = mkdtempSync(path.join(tmpdir(), "substrate-ctl503-edge-"))
    const minT3Path = path.join(tmpDir, "minimal-t3.sqlite")
    const sqlitePath = path.join(tmpDir, ".session-archive", "index.sqlite")
    const minSeed = new Database(minT3Path)
    minSeed.exec(`
      CREATE TABLE projection_threads (
        thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL,
        model TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
    `)
    minSeed.query("INSERT INTO projection_threads VALUES ('t3_min_01', 'p_min', 'Minimal thread', 'gpt-5', '2026-12-04T08:00:00Z', '2026-12-04T08:01:00Z')").run()
    minSeed.close()

    const cursorAcpBatch = cursorAdapter.normalizeEvents(
      [
        { hook_event_name: "beforeSubmitPrompt", conversation_id: "conv_cur_edge", generation_id: "g1", prompt: "Fix edge tax bug", workspace_roots: ["/workspace/sample-project"] },
        {
          frameKind: "session_update",
          sessionId: "conv_cur_edge",
          protocolVersion: "v1",
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tc_cur_diff",
            title: "edit",
            status: "completed",
            content: [{ type: "diff", path: "/workspace/sample-project/src/tax/edge.ts", oldText: "0", newText: "1" }],
          },
        },
      ],
      { projectRoot: "/workspace/sample-project" },
    )
    expect(cursorAcpBatch.items.length).toBeGreaterThanOrEqual(2)
    expect(cursorAcpBatch.editAttributions.some((a) => a.relPath === "src/tax/edge.ts")).toBe(true)

    const server = await startSubstrateDaemonServer({
      projectRoot: "/workspace/sample-project",
      sqlitePath,
      port: 0,
      customSqlitePath: "/nonexistent/libsqlite3.dylib",
      loadTreeSitter: async () => null,
      loadAstGrep: async () => null,
    })
    try {
      const authHeaders = { authorization: `Bearer ${server.bearerCredential}`, "content-type": "application/json" }
      const minRes = ingestT3CodeStateDb(minT3Path, { projectRoot: "/workspace/sample-project", targetDb: server.effectWorker.db })
      expect(minRes.batch.sessions).toHaveLength(1)
      expect(minRes.tablesRead).toEqual(["projection_threads"])

      const acpIngest = await fetch(`${server.baseUrl}/rpc/adapters.ingest`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          harness: "acp",
          clientResolvedHarnessId: "goose",
          frames: [
            { frameKind: "session_start", sessionId: "acp_http_01", protocolVersion: "v2", cwd: "/workspace/sample-project" },
            {
              frameKind: "session_update",
              sessionId: "acp_http_01",
              protocolVersion: "v2",
              update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Verified goose ACP v2 daemon ingest" } },
            },
          ],
        }),
      })
      expect(acpIngest.status).toBe(200)
      const acpJson = (await acpIngest.json()) as { ok: boolean; harness: string; persisted: { sessionsUpserted: number; itemsUpserted: number } }
      expect(acpJson.ok).toBe(true)
      expect(acpJson.harness).toBe("goose")
      expect(acpJson.persisted.sessionsUpserted).toBe(1)
      expect(acpJson.persisted.itemsUpserted).toBe(2)
    } finally {
      await server.stop()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe("CTL5-03 Remediation Regressions (4 BLOCKING + 4 MAJOR)", () => {
  test("10. BLOCKING S-1: symlink into userdata/secrets rejected by ingestT3CodeStateDb; percent-encoded, .., file://, -journal, and .codex/sessions/*.jsonl rejected by findForbiddenPrivateStorePath", () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "substrate-ctl503-s1-"))
    try {
      const secretsDir = path.join(tmpDir, "userdata", "secrets")
      mkdirSync(secretsDir, { recursive: true })
      const secretDbPath = path.join(secretsDir, "real.sqlite")
      const seed = new Database(secretDbPath)
      seed.exec("CREATE TABLE projection_threads (thread_id TEXT PRIMARY KEY);")
      seed.close()

      const symlinkDb = path.join(tmpDir, "benign-statev2.sqlite")
      symlinkSync(secretDbPath, symlinkDb)
      expect(() => ingestT3CodeStateDb(symlinkDb, { projectRoot: tmpDir })).toThrow(ForbiddenPrivateStoreError)

      const dirSymlink = path.join(tmpDir, "benign-dir")
      symlinkSync(secretsDir, dirSymlink)
      expect(() => ingestT3CodeStateDb(path.join(dirSymlink, "nonexistent.sqlite"), { projectRoot: tmpDir })).toThrow(
        ForbiddenPrivateStoreError,
      )

      for (const evasionPath of [
        "file:///Users/dev/.claude/projects/repo/ses_1.jsonl?mode=ro#frag",
        "/Users/dev/%2eclaude/projects/repo/ses_1.jsonl",
        "/Users/dev/.t3/userdata/foo/../secrets/key.json",
        "/Users/dev/.t3/userdata/foo/../clerk/auth.db",
        "/Users/dev/Cursor/state.vscdb-journal",
        "/Users/dev/.codex/state_5.sqlite-journal",
        "/Users/dev/.codex/sessions/2026/rollout-01.jsonl",
        "file:///Users/dev/Library/Cursor/state.vscdb?readonly=1",
      ]) {
        expect(findForbiddenPrivateStorePath(evasionPath)).toBeTruthy()
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("11. BLOCKING S-2: malformed /rpc/handoff & /rpc/adapters.ingest payloads return clean JSON 400 (0 HTML 500s, 0 silent fallback on empty/invalid targetHarness)", async () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "substrate-ctl503-s2-"))
    const sqlitePath = path.join(tmpDir, ".session-archive", "index.sqlite")
    const server = await startSubstrateDaemonServer({
      projectRoot: tmpDir,
      sqlitePath,
      port: 0,
      customSqlitePath: "/nonexistent/libsqlite3.dylib",
      loadTreeSitter: async () => null,
      loadAstGrep: async () => null,
    })
    try {
      const authHeaders = { authorization: `Bearer ${server.bearerCredential}`, "content-type": "application/json" }
      const validPacket = createHandoffPacket({
        targetHarnessId: "codex",
        targetHarnessLabel: "Codex",
        goal: "Check strict boundary validation",
      })

      // Malformed packet missing required arrays/strings -> clean JSON 400 (never 500!)
      const malformedPacketRes = await fetch(`${server.baseUrl}/rpc/handoff`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          targetHarness: "codex",
          packet: {
            targetHarnessId: "codex",
            goal: "ok",
            tokenEstimate: 10,
            maxTokenBudget: 1200,
            transplantedForeignSessionId: false,
            freshNativeTrajectory: true,
          },
        }),
      })
      expect(malformedPacketRes.status).toBe(400)
      expect(((await malformedPacketRes.json()) as { mode: string }).mode).toBe("refused_invalid_packet")

      // Empty or invalid targetHarness must NOT silently fall back to acpGenericAdapter!
      for (const badTarget of ["", "   ", "../../evil", "bad target!"]) {
        const res = await fetch(`${server.baseUrl}/rpc/handoff`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ targetHarness: badTarget, packet: validPacket }),
        })
        expect(res.status).toBe(400)
        const json = (await res.json()) as { ok: boolean; mode: string }
        expect(json.ok).toBe(false)
        expect(json.mode).toBe("refused_invalid_packet")
      }

      // /rpc/adapters.ingest: raw string forbidden store inside events array -> 400 UNKNOWN_UNVERIFIED_STORE_FORBIDDEN
      const rawForbiddenRes = await fetch(`${server.baseUrl}/rpc/adapters.ingest`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ harness: "claude", events: ["/tmp/.claude/projects/repo/ses.jsonl"] }),
      })
      expect(rawForbiddenRes.status).toBe(400)
      expect(((await rawForbiddenRes.json()) as { code: string }).code).toBe(UNKNOWN_UNVERIFIED_STORE_FORBIDDEN)

      // /rpc/adapters.ingest: empty events array -> 400 validation_error
      const emptyEventsRes = await fetch(`${server.baseUrl}/rpc/adapters.ingest`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ harness: "claude", events: [] }),
      })
      expect(emptyEventsRes.status).toBe(400)

      // /rpc/adapters.ingest: invalid ACP frame shape -> 400 validation_error
      const badAcpFrameRes = await fetch(`${server.baseUrl}/rpc/adapters.ingest`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ harness: "acp", clientResolvedHarnessId: "goose", frames: [{ frameKind: "bogus" }] }),
      })
      expect(badAcpFrameRes.status).toBe(400)

      // /rpc/adapters.ingest: invalid clientResolvedHarnessId -> 400 validation_error (not 500!)
      const badHarnessIdRes = await fetch(`${server.baseUrl}/rpc/adapters.ingest`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          harness: "acp",
          clientResolvedHarnessId: "BAD ID!!",
          frames: [{ frameKind: "session_start", sessionId: "s1" }],
        }),
      })
      expect(badHarnessIdRes.status).toBe(400)
      expect(((await badHarnessIdRes.json()) as { field?: string }).field).toBe("clientResolvedHarnessId")
    } finally {
      await server.stop()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("12. BLOCKING P-2 & MAJOR S-4: Cockpit RegistryHarnessEntry quarantine, quarantinedIds, uppercase SES_/THR_ IDs refused; RPC { error } envelope surfaces as failed_dispatch", async () => {
    const packet = createHandoffPacket({
      targetHarnessId: "codex",
      targetHarnessLabel: "Codex",
      goal: "Verify quarantine and RPC error handling",
    })

    // Cockpit RegistryHarnessEntry shape ({ quarantined: true } and { readiness: "Quarantined" })
    const q1 = validateHandoffPacketForTier2(packet, {
      targetEntry: { id: "codex", name: "Codex", quarantined: true, quarantineReason: "cockpit hold" },
    })
    expect(q1.ok).toBe(false)
    if (!q1.ok) expect(q1.mode).toBe("refused_quarantined")

    const q2 = validateHandoffPacketForTier2(packet, {
      targetEntry: { id: "codex", name: "Codex", readiness: "Quarantined" },
    })
    expect(q2.ok).toBe(false)
    if (!q2.ok) expect(q2.mode).toBe("refused_quarantined")

    // quarantinedIds list check
    const q3 = validateHandoffPacketForTier2(packet, { quarantinedIds: ["vtcode", "codex"] })
    expect(q3.ok).toBe(false)
    if (!q3.ok) expect(q3.mode).toBe("refused_quarantined")

    // Uppercase foreign session IDs refused (/i flag)
    for (const upperId of ["SES_1234", "THR_CODEX_1", "THREAD_99", "CONV_CUR_2", "CLAUDE_SES_9", "CURSOR_CONV_4"]) {
      const check = validateHandoffPacketForTier2({ ...packet, goal: `Resume ${upperId} context` })
      expect(check.ok).toBe(false)
      if (!check.ok) expect(check.mode).toBe("refused_invalid_packet")
    }

    // RPC { error } envelope detection across all 5 adapters
    const rpcErr = { error: { code: -32602, message: "Invalid params from upstream peer" } }
    const codexErr = await codexAdapter.dispatchLiveHandoff({
      packet,
      worktreeRoot: "/workspace/sample-project",
      transport: {
        async startThread() { return { threadId: "codex-fresh-err" } },
        async sendJsonRpc() { return rpcErr },
      },
    })
    expect(codexErr.ok).toBe(false)
    expect(codexErr.mode).toBe("failed_dispatch")

    const claudeErr = await claudeCodeAdapter.dispatchLiveHandoff({
      packet: { ...packet, targetHarnessId: "claude_code" },
      worktreeRoot: "/workspace/sample-project",
      transport: {
        async request(method) {
          if (method === "session/new") return { sessionId: "claude-fresh-err" }
          return rpcErr
        },
      },
    })
    expect(claudeErr.ok).toBe(false)
    expect(claudeErr.mode).toBe("failed_dispatch")

    const cursorErr = await cursorAdapter.dispatchLiveHandoff({
      packet: { ...packet, targetHarnessId: "cursor" },
      worktreeRoot: "/workspace/sample-project",
      transport: {
        async request(method) {
          if (method === "session/new") return { sessionId: "cursor-fresh-err" }
          return rpcErr
        },
      },
    })
    expect(cursorErr.ok).toBe(false)
    expect(cursorErr.mode).toBe("failed_dispatch")

    const t3Err = await t3CodeAdapter.dispatchLiveHandoff({
      packet: { ...packet, targetHarnessId: "t3code" },
      worktreeRoot: "/workspace/sample-project",
      transport: {
        async call(method) {
          if (method === "thread.create") return { threadId: "t3-fresh-err" }
          return rpcErr
        },
      },
    })
    expect(t3Err.ok).toBe(false)
    expect(t3Err.mode).toBe("failed_dispatch")

    const acpErr = await acpGenericAdapter.dispatchLiveHandoff({
      packet: { ...packet, targetHarnessId: "goose" },
      worktreeRoot: "/workspace/sample-project",
      transport: {
        async request(method) {
          if (method === "session/new") return { sessionId: "acp-fresh-err" }
          return rpcErr
        },
      },
    })
    expect(acpErr.ok).toBe(false)
    expect(acpErr.mode).toBe("failed_dispatch")
  })

  test("13. MAJOR S-5 & P-3: Cursor/Codex opaque transcript_path drains without dead-lettering; replay [f2] after [f1,f2] creates 0 duplicates; tool_call->tool_result preserves targetPath; out-of-order [completed, started] preserves completed", async () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "substrate-ctl503-s5p3-"))
    const sqlitePath = path.join(tmpDir, ".session-archive", "index.sqlite")
    const server = await startSubstrateDaemonServer({
      projectRoot: "/workspace/sample-project",
      sqlitePath,
      port: 0,
      customSqlitePath: "/nonexistent/libsqlite3.dylib",
      loadTreeSitter: async () => null,
      loadAstGrep: async () => null,
    })

    try {
      const authHeaders = { authorization: `Bearer ${server.bearerCredential}`, "content-type": "application/json" }
      // Cursor & Codex hooks carrying opaque transcript_path drain cleanly with 0 dead-letter!
      expect(
        (await fetch(`${server.baseUrl}/hooks/cursor`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            hook_event_name: "stop",
            conversation_id: "conv_opaque_ok",
            generation_id: "g_1",
            transcript_path: "/nonexistent/.claude/projects/sample/opaque.jsonl",
            status: "completed",
          }),
        })).status,
      ).toBe(202)
      expect(
        (await fetch(`${server.baseUrl}/hooks/codex`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            method: "turn/completed",
            transcript_path: "/nonexistent/.claude/projects/sample/opaque.jsonl",
            params: { threadId: "thr_opaque_ok", turnId: "t1", status: "completed" },
          }),
        })).status,
      ).toBe(202)
      await server.effectWorker.drainAll(50)
      expect(server.effectWorker.getStats().deadLetter).toBe(0)

      // P-3a: Replay [f2] after [f1, f2] produces exact same itemUri -> 0 duplicates!
      const f1: AcpWireFrame = {
        frameKind: "session_update",
        sessionId: "acp_replay_01",
        protocolVersion: "v2",
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "First assistant chunk" } },
      }
      const f2: AcpWireFrame = {
        frameKind: "session_update",
        sessionId: "acp_replay_01",
        protocolVersion: "v2",
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Second assistant chunk" } },
      }
      const gooseId = parseRegistryHarnessId("goose")
      const fullBatch = normalizeAcpEventWithDialect([f1, f2], { projectRoot: "/workspace/sample-project", clientResolvedHarnessId: gooseId })
      const singleReplayBatch = normalizeAcpEventWithDialect([f2], { projectRoot: "/workspace/sample-project", clientResolvedHarnessId: gooseId })
      expect(singleReplayBatch.items[0]?.itemUri).toBe(fullBatch.items[1]?.itemUri)
      persistCanonicalTrajectoryBatch(server.effectWorker.db, fullBatch)
      persistCanonicalTrajectoryBatch(server.effectWorker.db, singleReplayBatch)

      // P-3b: tool_call followed by tool_result in same batch preserves targetPath!
      const toolBatch = normalizeAcpEventWithDialect(
        [
          {
            frameKind: "session_update",
            sessionId: "acp_merge_01",
            protocolVersion: "v2",
            update: {
              sessionUpdate: "tool_call",
              toolCallId: "tc_merge_1",
              title: "read_file",
              rawInput: { path: "/workspace/sample-project/src/auth/token.ts" },
            },
          },
          {
            frameKind: "session_update",
            sessionId: "acp_merge_01",
            protocolVersion: "v2",
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: "tc_merge_1",
              title: "read_file",
              status: "completed",
              rawOutput: { output: "ok" },
            },
          },
        ],
        { projectRoot: "/workspace/sample-project", clientResolvedHarnessId: gooseId },
      )
      expect(toolBatch.items).toHaveLength(1)
      expect(toolBatch.items[0]?.targetPath).toBe("src/auth/token.ts")
      expect(toolBatch.items[0]?.status).toBe("completed")

      // P-3c: out-of-order [item/completed, item/started] in same Codex batch preserves "completed"!
      const codexOutOfOrder = codexAdapter.normalizeEvents(
        [
          {
            method: "item/completed",
            params: {
              threadId: "thr_ooo_01",
              turnId: "t1",
              item: { id: "item_1", type: "commandExecution", command: "bun test", status: "completed", exitCode: 0 },
            },
          },
          {
            method: "item/started",
            params: {
              threadId: "thr_ooo_01",
              turnId: "t1",
              item: { id: "item_1", type: "commandExecution", command: "bun test", status: "inProgress" },
            },
          },
        ],
        { projectRoot: "/workspace/sample-project" },
      )
      expect(codexOutOfOrder.items).toHaveLength(1)
      expect(codexOutOfOrder.items[0]?.status).toBe("completed")

      const ro = openReadOnlyIndexDatabase(sqlitePath)
      try {
        const replayCount = (ro.query("SELECT COUNT(*) AS cnt FROM trajectory_item WHERE session_id = ?").get("acp_replay_01") as { cnt: number }).cnt
        expect(replayCount).toBe(2)
      } finally {
        ro.close()
      }
    } finally {
      await server.stop()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
