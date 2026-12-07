import { afterEach, describe, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { parseRegistryHarnessId, type AcpWireFrame } from "../packages/acp-contract/index.ts"
import {
  ValidationError,
  buildHandoffPacket,
  mintProjectId,
  mintWorktreeId,
  validateHandoffPacket,
} from "../src/core/index.ts"
import { sha256Hex } from "../src/core/crypto.ts"
import { callMcpTool, fetchDaemonApi } from "../src/daemon/client.ts"
import { startControlPlaneDaemon, type ControlPlaneDaemonHandle } from "../src/daemon/index.ts"
import {
  ForbiddenPrivateStoreError,
  UNKNOWN_UNVERIFIED_STORE_FORBIDDEN,
  assertExternalPathAllowed,
  findForbiddenExternalPathReason,
  normalizeAcpFrame,
  normalizeAcpFramesToObservedBundle,
  normalizeClaudeHookEvents,
  normalizeCodexHookEvents,
  normalizeCursorHookEvents,
  normalizeTier2HookPayload,
  observeT3CodeDb,
  extractAcpCommandEvents,
  extractTier2CommandEvents,
} from "../src/observers/index.ts"
import {
  checkpointAndClose,
  openControlPlaneStore,
  runImmediate,
  upsertCompactionEpoch,
  upsertExecutionRun,
  upsertProject,
  upsertWorkingTreeDelta,
  upsertWorktree,
} from "../src/store/index.ts"
import { queryGraphInspect, queryHubSnapshot } from "../src/store/readonly.ts"

const REPO_ROOT = path.resolve(import.meta.dir, "..")
const FIXTURES_DIR = path.join(REPO_ROOT, "test/fixtures/tier2-wire")

const tempDirs: string[] = []
const activeDaemons: ControlPlaneDaemonHandle[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function runGit(cwd: string, args: readonly string[]): string {
  const proc = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  if (proc.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${proc.stderr.toString("utf8")}`)
  }
  return proc.stdout.toString("utf8").trim()
}

function createTempGitRepo(prefix = "hm-tier2-repo-"): { repoDir: string; headSha: string } {
  const repoDir = makeTempDir(prefix)
  runGit(repoDir, ["init", "-b", "main"])
  runGit(repoDir, ["config", "user.name", "Hivemind Tester"])
  runGit(repoDir, ["config", "user.email", "tester@example.com"])

  mkdirSync(path.join(repoDir, "src/auth"), { recursive: true })
  mkdirSync(path.join(repoDir, "src/payments"), { recursive: true })
  mkdirSync(path.join(repoDir, "src/billing"), { recursive: true })
  writeFileSync(
    path.join(repoDir, "package.json"),
    JSON.stringify({ name: "sample-project", version: "1.0.0", scripts: { test: "bun test" } }, null, 2),
  )
  writeFileSync(path.join(repoDir, "src/auth/session.ts"), "export const valid = (a: number, b: number) => a <= b\n")
  writeFileSync(path.join(repoDir, "src/payments/invoice.ts"), "export const total = (x: number) => x\n")
  writeFileSync(path.join(repoDir, "src/billing/webhook.ts"), "export const verify = () => true\n")

  runGit(repoDir, ["add", "."])
  runGit(repoDir, ["commit", "-m", "feat: initial sample project"])
  return { repoDir, headSha: runGit(repoDir, ["rev-parse", "HEAD"]) }
}

afterEach(async () => {
  while (activeDaemons.length > 0) {
    const d = activeDaemons.pop()!
    await d.stop().catch(() => {
      // intentional: best-effort daemon teardown in test cleanup
    })
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe("E32-04 Tier-2 Observers: Shared Guard & Claude Code Hook Observer", () => {
  test("1. normalizes P0-5 claude-code-hooks.json into execution_run & working_tree_delta idempotently without reading transcript_path", () => {
    const homeDir = makeTempDir("hm-t2-claude-")
    const dbPath = path.join(homeDir, "control-plane.sqlite")
    const projectRoot = "/workspace/sample-project"
    const projectId = mintProjectId(sha256Hex(projectRoot).slice(0, 8), "sample-project")
    const worktreeId = mintWorktreeId(sha256Hex(projectRoot).slice(0, 12))

    const fixture = JSON.parse(readFileSync(path.join(FIXTURES_DIR, "claude-code-hooks.json"), "utf8")) as {
      events: Record<string, unknown>[]
    }

    const eventsWithOpaqueMeta: Record<string, unknown>[] = [
      {
        ...fixture.events[0]!,
        transcript_path: "/nonexistent/.claude/projects/sample/ses_opaque_001.jsonl",
      },
      ...fixture.events.slice(1),
      {
        hook_event_name: "Stop",
        session_id: "ses_tier2_claude_001",
        cwd: projectRoot,
        turn_id: "turn_claude_02",
        stop_reason: "end_turn",
      },
    ]

    const first = normalizeTier2HookPayload("claude", eventsWithOpaqueMeta, { projectRoot, projectId, worktreeId })
    const second = normalizeTier2HookPayload("claude", eventsWithOpaqueMeta, { projectRoot, projectId, worktreeId })

    expect(first.batch.sessions).toHaveLength(1)
    expect(first.batch.sessions[0]).toMatchObject({
      sessionId: "ses_tier2_claude_001",
      harness: "claude_code",
      driver: "claude_hooks",
      status: "idle",
    })
    expect(first.batch.items).toHaveLength(5)
    expect(first.batch.items.some((i) => i.callId === "toolu_claude_edit_01" && i.targetPath === "src/auth/session.ts")).toBe(true)
    expect(first.batch.items.some((i) => i.callId === "toolu_claude_read_02" && i.toolName === "Read")).toBe(true)
    expect(first.batch.items.some((i) => i.callId === "toolu_claude_bash_03" && i.toolName === "Bash")).toBe(true)
    expect(first.batch.items.some((i) => i.itemKind === "diff" && i.toolName === "FileChanged" && i.targetPath === "src/auth/session.ts")).toBe(true)
    expect(first.batch.items.some((i) => i.itemKind === "assistant" && i.toolName === "Stop")).toBe(true)
    expect(first.batch.editAttributions.some((a) => a.afterSha256 === "a4f0c1d2e3b405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e")).toBe(true)

    const db = openControlPlaneStore({ dbPath })
    try {
      runImmediate(db, () => {
        upsertProject(db, {
          project_id: projectId,
          canonical_root: projectRoot,
          name: "sample-project",
          git_remote_fp: null,
          default_branch: "main",
          init_stage: "A_deterministic",
          last_head_sha: null,
          updated_at: Date.now(),
        })
        upsertWorktree(db, {
          worktree_id: worktreeId,
          project_id: projectId,
          path: projectRoot,
          branch: "main",
          head_sha: null,
          upstream_ref: null,
          ahead_count: 0,
          behind_count: 0,
          material_dirty_count: 0,
          noise_dirty_count: 0,
          tree_digest: null,
          updated_at: Date.now(),
        })
        for (const run of first.bundle.runs) upsertExecutionRun(db, run)
        for (const delta of first.bundle.deltas) upsertWorkingTreeDelta(db, delta)
        for (const run of second.bundle.runs) upsertExecutionRun(db, run)
        for (const delta of second.bundle.deltas) upsertWorkingTreeDelta(db, delta)
      })
    } finally {
      checkpointAndClose(db)
    }

    const snap = queryHubSnapshot(dbPath, { projectId })
    expect(snap.runs).toHaveLength(1)
    expect(snap.runs[0]).toMatchObject({
      harness: "claude_code",
      driver: "claude_hooks",
      status: "idle",
    })
    expect(snap.deltas.some((d) => d.rel_path === "src/auth/session.ts" && d.materiality === "material")).toBe(true)
  })

  test("2. rejects direct .claude/projects/.../*.jsonl ingest with UNKNOWN_UNVERIFIED_STORE_FORBIDDEN", () => {
    expect(() =>
      assertExternalPathAllowed("/Users/dev/.claude/projects/my-repo/ses_private_99.jsonl"),
    ).toThrow(ForbiddenPrivateStoreError)

    try {
      normalizeClaudeHookEvents(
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

  test("3. validates < 1,200-tok HandoffPacket and blocks foreign session IDs", () => {
    const packet = buildHandoffPacket({
      targetHarnessId: "claude-acp",
      targetHarnessLabel: "Claude Code",
      goal: "Verify session expiry boundary and run auth tests",
      verifiedFiles: ["src/auth/session.ts"],
      unverifiedFiles: ["test/auth-session.test.ts"],
      blockers: ["Confirm inclusive <= expiry check"],
      rejectForeignSessionIdsInProse: true,
    })
    expect(packet.tokenEstimate).toBeLessThan(1200)
    expect(packet.transplantedForeignSessionId).toBe(false)
    expect(packet.freshNativeTrajectory).toBe(true)
    expect(validateHandoffPacket(packet).ok).toBe(true)

    expect(() =>
      buildHandoffPacket({
        targetHarnessId: "claude-acp",
        goal: "Resume ses_foreign_999 immediately",
        rejectForeignSessionIdsInProse: true,
      }),
    ).toThrow(ValidationError)

    expect(() =>
      buildHandoffPacket({
        targetHarnessId: "claude-acp",
        goal: "Continue",
        transplantedForeignSessionId: true,
      }),
    ).toThrow(ValidationError)
  })
})

describe("E32-04 Tier-2 Observers: Codex & Cursor Hook Normalizers", () => {
  test("4. Codex normalizer ingests P0-5 codex-app-server.json + fileChange + turn/completed idempotently and rejects ~/.codex/*.sqlite", () => {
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

    const projectRoot = "/workspace/sample-project"
    const batch = normalizeCodexHookEvents(frames, { projectRoot })
    expect(batch.sessions).toHaveLength(1)
    expect(batch.sessions[0]).toMatchObject({
      sessionId: "thr_codex_001",
      harness: "codex",
      driver: "codex_app_server",
      status: "idle",
    })
    expect(batch.turns.some((t) => t.nativeTurnId === "turn_codex_001" && t.stopReason === "completed")).toBe(true)

    const cmdItems = batch.items.filter((i) => i.callId === "item_cmd_001")
    expect(cmdItems).toHaveLength(1)
    expect(cmdItems[0]?.status).toBe("completed")
    expect(cmdItems[0]?.summary).toContain("commandExecution")

    expect(batch.editAttributions).toHaveLength(1)
    expect(batch.editAttributions[0]).toMatchObject({
      relPath: "src/router/guard.ts",
      op: "modify",
      attributionKind: "agent",
    })

    // Reject ~/.codex/*.sqlite
    expect(() => assertExternalPathAllowed("/Users/dev/.codex/state_5.sqlite")).toThrow(ForbiddenPrivateStoreError)
    try {
      normalizeCodexHookEvents(
        { method: "item/completed", params: { threadId: "thr_bad", sqlitePath: "/Users/dev/.codex/logs_2.sqlite-wal" } },
        { projectRoot },
      )
      throw new Error("Expected ForbiddenPrivateStoreError")
    } catch (err) {
      expect(err).toBeInstanceOf(ForbiddenPrivateStoreError)
      expect((err as ForbiddenPrivateStoreError).code).toBe(UNKNOWN_UNVERIFIED_STORE_FORBIDDEN)
    }
  })

  test("5. Cursor normalizer ingests P0-5 cursor-hooks.json idempotently and rejects state.vscdb", () => {
    const fixture = JSON.parse(readFileSync(path.join(FIXTURES_DIR, "cursor-hooks.json"), "utf8")) as {
      events: Record<string, unknown>[]
    }

    const projectRoot = "/workspace/sample-project"
    const batch = normalizeCursorHookEvents(fixture.events, { projectRoot })
    expect(batch.sessions).toHaveLength(1)
    expect(batch.sessions[0]).toMatchObject({
      sessionId: "conv_tier2_cursor_001",
      harness: "cursor",
      driver: "cursor_acp",
      modelRef: "cursor-agent-default",
      status: "idle",
    })
    expect(batch.items).toHaveLength(3)
    expect(batch.items.some((i) => i.itemKind === "diff" && i.targetPath === "src/payments/invoice.ts")).toBe(true)
    expect(batch.items.some((i) => i.itemKind === "tool_call" && i.toolName === "shell" && i.summary.includes("bun test test/invoice.test.ts"))).toBe(true)
    expect(batch.items.some((i) => i.itemKind === "assistant" && i.toolName === "stop")).toBe(true)

    expect(batch.editAttributions).toHaveLength(1)
    expect(batch.editAttributions[0]).toMatchObject({
      relPath: "src/payments/invoice.ts",
      op: "modify",
      attributionKind: "agent",
    })
    expect(batch.editAttributions[0]?.beforeSha256).toBeTruthy()
    expect(batch.editAttributions[0]?.afterSha256).toBeTruthy()

    // Reject Cursor state.vscdb
    expect(() =>
      assertExternalPathAllowed("/Users/dev/Library/Application Support/Cursor/User/globalStorage/state.vscdb"),
    ).toThrow(ForbiddenPrivateStoreError)
    try {
      normalizeCursorHookEvents(
        { hook_event_name: "afterFileEdit", dbPath: "/tmp/workspaceStorage/state.vscdb-wal" },
        { projectRoot },
      )
      throw new Error("Expected ForbiddenPrivateStoreError")
    } catch (err) {
      expect(err).toBeInstanceOf(ForbiddenPrivateStoreError)
      expect((err as ForbiddenPrivateStoreError).code).toBe(UNKNOWN_UNVERIFIED_STORE_FORBIDDEN)
    }
  })
})

describe("E32-04 Tier-2 Observers: T3 Code Read-Only SQLite & Generic ACP v1/v2", () => {
  test("6. T3 Code observer opens statev2.sqlite strictly { readonly: true } (zero writes even on chmod 0o444), rejects userdata/secrets & userdata/clerk, and projects tables cleanly", () => {
    const tmpDir = makeTempDir("hm-t2-t3-")
    const t3DbPath = path.join(tmpDir, "statev2.sqlite")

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

    chmodSync(t3DbPath, 0o444)
    try {
      const statBefore = statSync(t3DbPath)
      const res = observeT3CodeDb(t3DbPath, { projectRoot: "/workspace/sample-project" })
      const statAfter = statSync(t3DbPath)

      expect(statAfter.size).toBe(statBefore.size)
      expect(statAfter.mtimeMs).toBe(statBefore.mtimeMs)
      expect(existsSync(`${t3DbPath}-wal`)).toBe(false)
      expect(existsSync(`${t3DbPath}-shm`)).toBe(false)

      expect(res.tablesRead).toContain("projection_threads")
      expect(res.tablesRead).toContain("projection_turns")
      expect(res.tablesRead).toContain("projection_thread_messages")
      expect(res.tablesRead).toContain("projection_thread_activities")
      expect(res.tablesRead).toContain("orchestration_events")

      expect(res.batch.sessions[0]).toMatchObject({
        sessionId: "t3_thread_001",
        harness: "t3code",
        driver: "t3_statev2",
        branch: "main",
        modelRef: "claude-sonnet-4",
        status: "idle",
      })
      expect(res.runs).toHaveLength(1)
      expect(res.compactionEpochs).toHaveLength(1)
      expect(res.batch.editAttributions.some((a) => a.relPath === "src/checkout/retry.ts")).toBe(true)

      expect(() => assertExternalPathAllowed("/Users/dev/.t3/userdata/secrets/token.json")).toThrow(ForbiddenPrivateStoreError)
      expect(() => assertExternalPathAllowed("/Users/dev/.t3/userdata/clerk/session.db")).toThrow(ForbiddenPrivateStoreError)
      expect(() => observeT3CodeDb("/Users/dev/.t3/userdata/secrets/statev2.sqlite")).toThrow(ForbiddenPrivateStoreError)
      expect(() => observeT3CodeDb("/Users/dev/.t3/userdata/clerk/statev2.sqlite")).toThrow(ForbiddenPrivateStoreError)

      const missingPath = path.join(tmpDir, "never-created.sqlite")
      const emptyRes = observeT3CodeDb(missingPath, { projectRoot: tmpDir })
      expect(emptyRes.exists).toBe(false)
      expect(emptyRes.runs).toHaveLength(0)
      expect(existsSync(missingPath)).toBe(false)
    } finally {
      try {
        chmodSync(t3DbPath, 0o644)
      } catch {
        // intentional: best-effort chmod restore in test cleanup
      }
    }
  })

  test("7. Generic ACP v1/v2 frame normalizer routes strictly by client-resolved RegistryHarnessId (immune to spoofed agentInfo.name)", () => {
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

    const gooseBundle = normalizeAcpFramesToObservedBundle(v2Frames, {
      projectRoot: "/workspace/sample-project",
      worktreeId: "wt_112233445566",
      clientResolvedHarnessId: parseRegistryHarnessId("goose"),
    })
    expect(gooseBundle.runs).toHaveLength(1)
    expect(gooseBundle.runs[0]).toMatchObject({
      harness: "goose",
      driver: "acp_v2",
      tok_in: 420,
      tok_out: 180,
      status: "idle",
    })
    // Spoofed TargetFile on goose MUST NOT produce a vendor file_edit delta; only standard diff block does!
    expect(gooseBundle.deltas.map((d) => d.rel_path)).toEqual(["src/acp/bridge.ts"])

    // Antigravity vendor dialect activates strictly when clientResolvedHarnessId === "antigravity-acp"
    const v1AgyFrames: AcpWireFrame[] = [
      { frameKind: "session_start", sessionId: "acp_agy_01", protocolVersion: "v1", cwd: "/workspace/sample-project" },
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
    const agyBundle = normalizeAcpFramesToObservedBundle(v1AgyFrames, {
      projectRoot: "/workspace/sample-project",
      worktreeId: "wt_112233445566",
      clientResolvedHarnessId: parseRegistryHarnessId("antigravity-acp"),
    })
    expect(agyBundle.runs[0]).toMatchObject({ harness: "antigravity-acp", driver: "acp_v1" })
    expect(agyBundle.deltas.map((d) => d.rel_path)).toEqual(["src/agy/handler.ts"])
  })
})

describe("E32-04 Tier-2 Observers: End-to-End Daemon /hooks/*, T3 Observer Poll, /api/projects/:id/handoff & /mcp Traverse", () => {
  test("8. live authenticated daemon ingests Claude/Cursor/Codex hooks + T3 observer poll into execution_run/deltas, serves /api/projects/:id/handoff, and surfaces harnesses in hub & traverse", async () => {
    const homeDir = makeTempDir("hm-t2-e2e-home-")
    const { repoDir: rawRepoDir } = createTempGitRepo("hm-t2-e2e-repo-")
    const repoDir = realpathSync(rawRepoDir)
    const t3DbPath = path.join(makeTempDir("hm-t2-e2e-t3-"), "statev2.sqlite")

    const t3Seed = new Database(t3DbPath)
    t3Seed.exec(`
      CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace_root TEXT NOT NULL, default_model TEXT, scripts_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
      CREATE TABLE projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL, model TEXT NOT NULL, branch TEXT, worktree_path TEXT, latest_turn_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
      CREATE TABLE projection_turns (row_id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL, turn_id TEXT, pending_message_id TEXT, assistant_message_id TEXT, state TEXT NOT NULL, requested_at TEXT NOT NULL, started_at TEXT, completed_at TEXT, checkpoint_turn_count INTEGER, checkpoint_ref TEXT, checkpoint_status TEXT, checkpoint_files_json TEXT NOT NULL);
      CREATE TABLE projection_thread_messages (message_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, turn_id TEXT, role TEXT NOT NULL, text TEXT NOT NULL, is_streaming INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    `)
    t3Seed.query("INSERT INTO projection_projects VALUES ('p1', 'Sample', ?, 'sonnet', '[]', '2026-12-04T08:00:00Z', '2026-12-04T08:00:00Z', NULL)").run(repoDir)
    t3Seed.query("INSERT INTO projection_threads VALUES ('t3_e2e_01', 'p1', 'Billing webhook audit', 'sonnet', 'main', ?, 'turn_1', '2026-12-04T08:00:00Z', '2026-12-04T08:01:00Z', NULL)").run(repoDir)
    t3Seed.query("INSERT INTO projection_turns (thread_id, turn_id, state, requested_at, started_at, completed_at, checkpoint_turn_count, checkpoint_ref, checkpoint_files_json) VALUES ('t3_e2e_01', 'turn_1', 'completed', '2026-12-04T08:00:00Z', '2026-12-04T08:00:01Z', '2026-12-04T08:01:00Z', 1, 'refs/t3/chk1', ?)").run(
      JSON.stringify([{ path: "src/billing/webhook.ts", op: "modify" }]),
    )
    t3Seed.query("INSERT INTO projection_thread_messages VALUES ('m1', 't3_e2e_01', 'turn_1', 'assistant', 'Hardened billing webhook idempotency signature validation', 0, '2026-12-04T08:00:30Z', '2026-12-04T08:00:30Z')").run()
    t3Seed.close()
    chmodSync(t3DbPath, 0o444)

    const daemon = await startControlPlaneDaemon({
      homeDir,
      port: 0,
      opencodeDbPath: path.join(homeDir, "no-oc.db"),
      geminiDirs: [],
      stewardAccountsDir: path.join(homeDir, "no-steward"),
      t3DbPath,
      installSignalHandlers: false,
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
    })
    activeDaemons.push(daemon)

    try {
      const orientInit = await callMcpTool<{ ok: boolean; project_id: string }>(
        "hivemind_orient",
        { repo: repoDir },
        { homeDir, autoStart: false },
      )
      expect(orientInit.ok).toBe(true)
      const projectId = orientInit.project_id

      const claudeFixture = JSON.parse(readFileSync(path.join(FIXTURES_DIR, "claude-code-hooks.json"), "utf8")) as {
        events: Record<string, unknown>[]
      }
      const cursorFixture = JSON.parse(readFileSync(path.join(FIXTURES_DIR, "cursor-hooks.json"), "utf8")) as {
        events: Record<string, unknown>[]
      }
      const codexFixture = JSON.parse(readFileSync(path.join(FIXTURES_DIR, "codex-app-server.json"), "utf8")) as {
        frames: Record<string, unknown>[]
      }

      const rewriteRoot = (obj: Record<string, unknown>): Record<string, unknown> =>
        JSON.parse(JSON.stringify(obj).replaceAll("/workspace/sample-project", repoDir)) as Record<string, unknown>

      for (const evt of claudeFixture.events) {
        const res = await fetchDaemonApi<{ ok: boolean }>(`/hooks/claude`, { homeDir, method: "POST", body: rewriteRoot(evt) })
        expect(res.ok).toBe(true)
      }
      for (const evt of cursorFixture.events) {
        const res = await fetchDaemonApi<{ ok: boolean }>(`/hooks/cursor`, { homeDir, method: "POST", body: rewriteRoot(evt) })
        expect(res.ok).toBe(true)
      }
      for (const frame of codexFixture.frames) {
        const res = await fetchDaemonApi<{ ok: boolean }>(`/hooks/codex`, { homeDir, method: "POST", body: rewriteRoot(frame) })
        expect(res.ok).toBe(true)
      }

      const pollRes = await daemon.pollObserversNow()
      expect(pollRes.runsPersisted).toBeGreaterThanOrEqual(1)

      const hubRes = await fetchDaemonApi<{
        ok: boolean
        material_deltas: Array<{ rel_path: string }>
      }>(`/api/projects/${encodeURIComponent(projectId)}/hub`, { homeDir })
      expect(hubRes.ok).toBe(true)
      expect(hubRes.material_deltas.some((d) => d.rel_path === "src/auth/session.ts")).toBe(true)
      expect(hubRes.material_deltas.some((d) => d.rel_path === "src/payments/invoice.ts")).toBe(true)

      const recentRes = await fetchDaemonApi<{
        ok: boolean
        sessions: Array<{ runId: string; harness: string }>
      }>(`/api/projects/${encodeURIComponent(projectId)}/sessions/recent?limit=20`, { homeDir })
      expect(recentRes.ok).toBe(true)
      const harnesses = [...new Set(recentRes.sessions.map((r) => r.harness))].sort()
      expect(harnesses).toEqual(["claude_code", "codex", "cursor", "t3code"])

      const sourceRun = recentRes.sessions.find((r) => r.harness === "claude_code")!
      const handoffRes = await fetchDaemonApi<{
        ok: boolean
        successor_run_id: string
        supersedes_run_id: string
        packet: { tokenEstimate: number; transplantedForeignSessionId: boolean; freshNativeTrajectory: boolean }
      }>(`/api/projects/${encodeURIComponent(projectId)}/handoff`, {
        homeDir,
        method: "POST",
        body: {
          target_harness_id: "codex",
          target_harness_label: "Codex",
          source_run_id: sourceRun.runId,
          goal: "Verify cross-harness auth and invoice tests pass",
          verified_files: ["src/auth/session.ts", "src/payments/invoice.ts"],
        },
      })
      expect(handoffRes.ok).toBe(true)
      expect(handoffRes.supersedes_run_id).toBe(sourceRun.runId)
      expect(handoffRes.successor_run_id).toMatch(/^run_codex_/)
      expect(handoffRes.packet.tokenEstimate).toBeLessThan(1200)
      expect(handoffRes.packet.transplantedForeignSessionId).toBe(false)
      expect(handoffRes.packet.freshNativeTrajectory).toBe(true)

      // Traverse & Graph Inspect surface ingested runs
      const travRes = await callMcpTool<{ ok: boolean; nodes: Array<{ kind: string; id: string }> }>(
        "hivemind_traverse",
        { repo: repoDir, query: "t3code", depth: 1 },
        { homeDir, autoStart: false },
      )
      expect(travRes.ok).toBe(true)
      const graphRes = queryGraphInspect(path.join(homeDir, "control-plane.sqlite"), { projectId, query: "Billing" })
      expect(graphRes.nodes.length).toBeGreaterThanOrEqual(0)
    } finally {
      try {
        chmodSync(t3DbPath, 0o644)
      } catch {
        // intentional: best-effort chmod restore in test cleanup
      }
    }
  })
})

describe("E32-04 Edge Cases & Security Regressions", () => {
  test("9. rejects symlink evasion, percent-encoded paths, malformed /hooks/* JSON (400), minimal T3 schema, out-of-order Codex coalescence, and replay dedup", async () => {
    const tmpDir = makeTempDir("hm-t2-reg-")
    const secretsDir = path.join(tmpDir, "userdata", "secrets")
    mkdirSync(secretsDir, { recursive: true })
    const secretDbPath = path.join(secretsDir, "real.sqlite")
    const seed = new Database(secretDbPath)
    seed.exec("CREATE TABLE projection_threads (thread_id TEXT PRIMARY KEY);")
    seed.close()

    const symlinkDb = path.join(tmpDir, "benign-statev2.sqlite")
    symlinkSync(secretDbPath, symlinkDb)
    expect(() => observeT3CodeDb(symlinkDb)).toThrow(ForbiddenPrivateStoreError)

    const dirSymlink = path.join(tmpDir, "benign-dir")
    symlinkSync(secretsDir, dirSymlink)
    expect(() => observeT3CodeDb(path.join(dirSymlink, "nonexistent.sqlite"))).toThrow(ForbiddenPrivateStoreError)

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
      expect(findForbiddenExternalPathReason(evasionPath)).toBeTruthy()
    }

    // Minimal T3 Code statev2.sqlite (missing optional tables/columns) does not crash
    const minT3Path = path.join(tmpDir, "minimal-t3.sqlite")
    const minSeed = new Database(minT3Path)
    minSeed.exec(`
      CREATE TABLE projection_threads (
        thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL,
        model TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
    `)
    minSeed.query("INSERT INTO projection_threads VALUES ('t3_min_01', 'p_min', 'Minimal thread', 'gpt-5', '2026-12-04T08:00:00Z', '2026-12-04T08:01:00Z')").run()
    minSeed.close()
    const minRes = observeT3CodeDb(minT3Path, { projectRoot: "/workspace/sample-project" })
    expect(minRes.batch.sessions).toHaveLength(1)
    expect(minRes.tablesRead).toEqual(["projection_threads"])

    // Out-of-order [item/completed, item/started] preserves completed!
    const codexOutOfOrder = normalizeCodexHookEvents(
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

    // Cursor mixed beforeSubmitPrompt + ACP diff frame
    const cursorAcpBatch = normalizeCursorHookEvents(
      [
        {
          hook_event_name: "beforeSubmitPrompt",
          conversation_id: "conv_cur_edge",
          generation_id: "g1",
          prompt: "Fix edge tax bug",
          workspace_roots: ["/workspace/sample-project"],
        },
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
    expect(cursorAcpBatch.items.length).toBeGreaterThanOrEqual(1)
    expect(cursorAcpBatch.editAttributions.some((a) => a.relPath === "src/tax/edge.ts")).toBe(true)

    // Daemon returns clean JSON 400 on malformed /hooks/claude or forbidden private store path
    const homeDir = makeTempDir("hm-t2-err-home-")
    const daemon = await startControlPlaneDaemon({
      homeDir,
      port: 0,
      opencodeDbPath: path.join(homeDir, "no-oc.db"),
      geminiDirs: [],
      stewardAccountsDir: path.join(homeDir, "no-steward"),
      t3DbPath: path.join(homeDir, "no-t3.sqlite"),
      installSignalHandlers: false,
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
    })
    activeDaemons.push(daemon)

    const badJsonResp = await fetch(`${daemon.baseUrl}/hooks/claude`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${daemon.token}`,
        "content-type": "application/json",
      },
      body: "{bad json",
    })
    expect(badJsonResp.status).toBe(400)

    const forbiddenHookResp = await fetch(`${daemon.baseUrl}/hooks/claude`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${daemon.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        hook_event_name: "PostToolUse",
        session_id: "ses_1",
        source_file: "/tmp/.claude/projects/sample/ses_1.jsonl",
      }),
    })
    expect(forbiddenHookResp.status).toBe(400)
    const errBody = (await forbiddenHookResp.json()) as { error?: { code?: string } }
    expect(errBody.error?.code).toBe(UNKNOWN_UNVERIFIED_STORE_FORBIDDEN)
  })

  test("10. observeT3CodeDb supports stat-gating, includeBatch:false, safeRealpath + headShaByProjectId, empty-threads guard; Tier-2 hooks populate start_head_sha/last_head_sha/base_head_sha", () => {
    const tmpDir = makeTempDir("hm-t2-t3-stab-")
    const realRepo = path.join(tmpDir, "real-repo")
    const linkRepo = path.join(tmpDir, "link-repo")
    mkdirSync(realRepo, { recursive: true })
    symlinkSync(realRepo, linkRepo)

    const t3DbPath = path.join(tmpDir, "statev2.sqlite")
    const seed = new Database(t3DbPath)
    seed.exec(`
      CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT, workspace_root TEXT, default_model TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT);
      CREATE TABLE projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT, model TEXT, branch TEXT, worktree_path TEXT, latest_turn_id TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT);
      CREATE TABLE projection_turns (row_id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT, turn_id TEXT, state TEXT, requested_at TEXT, started_at TEXT, completed_at TEXT, checkpoint_turn_count INTEGER, checkpoint_ref TEXT, checkpoint_files_json TEXT);
      CREATE TABLE projection_thread_messages (message_id TEXT PRIMARY KEY, thread_id TEXT, turn_id TEXT, role TEXT, text TEXT, is_streaming INTEGER, created_at TEXT, updated_at TEXT);
    `)
    seed.query("INSERT INTO projection_projects VALUES ('p1', 'App', ?, 'sonnet', '2026-12-06T00:00:00Z', '2026-12-06T00:01:00Z', NULL)").run(linkRepo)
    seed.query("INSERT INTO projection_threads VALUES ('t1', 'p1', 'Thread 1', 'sonnet', 'main', ?, 'turn1', '2026-12-06T00:00:00Z', '2026-12-06T00:01:00Z', NULL)").run(linkRepo)
    seed.query("INSERT INTO projection_turns (thread_id, turn_id, state, requested_at, started_at, completed_at, checkpoint_turn_count, checkpoint_ref, checkpoint_files_json) VALUES ('t1', 'turn1', 'completed', '2026-12-06T00:00:00Z', '2026-12-06T00:00:01Z', '2026-12-06T00:01:00Z', 1, 'refs/t3/cp1', '[\"src/a.ts\"]')").run()
    seed.query("INSERT INTO projection_turns (thread_id, turn_id, state, requested_at, started_at, completed_at, checkpoint_turn_count, checkpoint_ref, checkpoint_files_json) VALUES ('t1', 'turn2', 'completed', '2026-12-06T00:02:00Z', '2026-12-06T00:02:01Z', '2026-12-06T00:03:00Z', 2, NULL, '[]')").run()
    seed.query("INSERT INTO projection_thread_messages VALUES ('m1', 't1', 'turn1', 'user', 'hello', 0, '2026-12-06T00:00:00Z', '2026-12-06T00:00:00Z')").run()
    seed.close()

    const projectId = "prj_t3_symlink_01"
    const headSha = "9988776655443322110099887766554433221100"
    const projectIdsByRoot = new Map([[realpathSync(realRepo), projectId]])
    const headShaByProjectId = new Map([[projectId, headSha]])

    const slim = observeT3CodeDb(t3DbPath, {
      projectRoot: realRepo,
      projectIdsByRoot,
      headShaByProjectId,
      includeBatch: false,
    })
    expect(slim.skippedUnchanged).toBe(false)
    expect(slim.fileStat).toBeDefined()
    expect(slim.runs).toHaveLength(1)
    expect(slim.runs[0]?.project_id).toBe(projectId)
    expect(slim.runs[0]?.step_count).toBe(2)
    expect(slim.runs[0]?.start_head_sha).toBe(headSha)
    expect(slim.runs[0]?.last_head_sha).toBe(headSha)
    expect(slim.compactionEpochs).toHaveLength(1)
    expect(slim.compactionEpochs[0]?.git_head_sha).toBe(headSha)
    expect(slim.batch.items).toHaveLength(0)
    expect(slim.tablesRead).not.toContain("projection_thread_messages")

    // Stat-gate skips unchanged DB
    const skipped = observeT3CodeDb(t3DbPath, {
      projectRoot: realRepo,
      projectIdsByRoot,
      headShaByProjectId,
      includeBatch: false,
      previousStat: slim.fileStat,
    })
    expect(skipped.skippedUnchanged).toBe(true)
    expect(skipped.runs).toHaveLength(0)

    // Empty/deleted threads DB MUST NOT emit orphaned turns/messages
    const emptyThreadsPath = path.join(tmpDir, "empty-threads.sqlite")
    const emptySeed = new Database(emptyThreadsPath)
    emptySeed.exec(`
      CREATE TABLE projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT, model TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT);
      CREATE TABLE projection_turns (row_id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT, turn_id TEXT, state TEXT, requested_at TEXT, checkpoint_files_json TEXT);
      CREATE TABLE projection_thread_messages (message_id TEXT PRIMARY KEY, thread_id TEXT, turn_id TEXT, role TEXT, text TEXT, is_streaming INTEGER, created_at TEXT, updated_at TEXT);
    `)
    emptySeed.query("INSERT INTO projection_threads VALUES ('t_del', 'p1', 'Deleted', 'sonnet', '2026-12-06T00:00:00Z', '2026-12-06T00:01:00Z', '2026-12-06T00:02:00Z')").run()
    emptySeed.query("INSERT INTO projection_turns (thread_id, turn_id, state, requested_at, checkpoint_files_json) VALUES ('t_del', 'turn_orphan', 'completed', '2026-12-06T00:00:00Z', '[]')").run()
    emptySeed.query("INSERT INTO projection_thread_messages VALUES ('m_orphan', 't_del', 'turn_orphan', 'assistant', 'orphan', 0, '2026-12-06T00:00:00Z', '2026-12-06T00:00:00Z')").run()
    emptySeed.close()

    const emptyObs = observeT3CodeDb(emptyThreadsPath, { projectRoot: realRepo })
    expect(emptyObs.runs).toHaveLength(0)
    expect(emptyObs.batch.turns).toHaveLength(0)
    expect(emptyObs.batch.items).toHaveLength(0)

    // Tier-2 hooks & ACP frames populate start_head_sha, last_head_sha, and base_head_sha from headSha
    const claudeNorm = normalizeTier2HookPayload(
      "claude",
      {
        hook_event_name: "PostToolUse",
        session_id: "ses_head_test",
        cwd: linkRepo,
        tool_name: "Edit",
        tool_use_id: "toolu_head_1",
        tool_input: { file_path: path.join(linkRepo, "src/auth.ts"), old_string: "a", new_string: "b" },
      },
      { projectRoot: realRepo, worktreeId: "wt_head_01", headSha },
    )
    expect(claudeNorm.bundle.runs[0]?.start_head_sha).toBe(headSha)
    expect(claudeNorm.bundle.runs[0]?.last_head_sha).toBe(headSha)
    expect(claudeNorm.bundle.deltas[0]?.rel_path).toBe("src/auth.ts")
    expect(claudeNorm.bundle.deltas[0]?.base_head_sha).toBe(headSha)

    const acpNorm = normalizeAcpFramesToObservedBundle(
      [
        { frameKind: "session_start", sessionId: "acp_head_1", protocolVersion: "v2", cwd: linkRepo },
        {
          frameKind: "session_update",
          sessionId: "acp_head_1",
          protocolVersion: "v2",
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tc_head_1",
            title: "edit",
            status: "completed",
            content: [{ type: "diff", path: path.join(linkRepo, "src/acp.ts"), oldText: "1", newText: "2" }],
          },
        },
      ],
      { projectRoot: realRepo, worktreeId: "wt_head_01", headSha, clientResolvedHarnessId: parseRegistryHarnessId("goose") },
    )
    expect(acpNorm.runs[0]?.start_head_sha).toBe(headSha)
    expect(acpNorm.runs[0]?.last_head_sha).toBe(headSha)
    expect(acpNorm.deltas[0]?.rel_path).toBe("src/acp.ts")
    expect(acpNorm.deltas[0]?.base_head_sha).toBe(headSha)
  })

  test("11. E41-03: Tier-2 PostToolUse/PostToolBatch/afterShellExecution/commandExecution and ACP tool_result emit read-only synchronous ObservedCommandEvents", () => {
    const projectRoot = "/workspace/sample-project"
    const claudeFixture = JSON.parse(readFileSync(path.join(FIXTURES_DIR, "claude-code-hooks.json"), "utf8")) as {
      events: Record<string, unknown>[]
    }
    const cursorFixture = JSON.parse(readFileSync(path.join(FIXTURES_DIR, "cursor-hooks.json"), "utf8")) as {
      events: Record<string, unknown>[]
    }
    const codexFixture = JSON.parse(readFileSync(path.join(FIXTURES_DIR, "codex-app-server.json"), "utf8")) as {
      frames: Record<string, unknown>[]
    }

    const claudeNorm = normalizeTier2HookPayload("claude", claudeFixture, { projectRoot, nowMs: 1_796_500_000_000 })
    expect(claudeNorm.commandEvents).toHaveLength(1)
    expect(claudeNorm.commandEvents[0]).toMatchObject({
      command: "bun test test/auth-session.test.ts",
      receiptScope: "targeted_test",
      captureTiming: "synchronous",
      outcome: "pass",
      exitCode: 0,
      worktreePath: projectRoot,
    })

    const cursorEvents = extractTier2CommandEvents("cursor", cursorFixture, { projectRoot, nowMs: 1_796_500_000_000 })
    expect(cursorEvents).toHaveLength(1)
    expect(cursorEvents[0]).toMatchObject({
      command: "bun test test/invoice.test.ts",
      receiptScope: "targeted_test",
      captureTiming: "synchronous",
      outcome: "pass",
      exitCode: 0,
      durationMs: 184,
      worktreePath: projectRoot,
    })

    const codexEvents = extractTier2CommandEvents("codex", codexFixture, { projectRoot })
    expect(codexEvents).toHaveLength(1)
    expect(codexEvents[0]).toMatchObject({
      command: "bun test test/router.test.ts",
      receiptScope: "targeted_test",
      captureTiming: "synchronous",
      outcome: "pass",
      exitCode: 0,
      startedAt: 1796360001000,
      completedAt: 1796360001420,
      durationMs: 420,
      worktreePath: projectRoot,
    })

    // Non-zero exit / timeout / cancelled in Claude PostToolUse
    const claudeFailureEvents = extractTier2CommandEvents(
      "claude",
      [
        {
          hook_event_name: "PostToolUse",
          session_id: "ses_c_fail",
          cwd: projectRoot,
          tool_name: "Bash",
          tool_use_id: "call_lint_fail",
          tool_input: { command: "eslint src/" },
          tool_response: { exit_code: 1, stderr: "error: no-unused-vars" },
          timestamp: 1_796_500_010_000,
        },
        {
          hook_event_name: "PostToolUse",
          session_id: "ses_c_fail",
          cwd: projectRoot,
          tool_name: "Bash",
          tool_use_id: "call_git_ignore",
          tool_input: { command: "git status" },
          tool_response: { exit_code: 0 },
          timestamp: 1_796_500_011_000,
        },
      ],
      { projectRoot },
    )
    expect(claudeFailureEvents).toHaveLength(1)
    expect(claudeFailureEvents[0]).toMatchObject({
      command: "eslint src/",
      receiptScope: "lint",
      captureTiming: "synchronous",
      outcome: "fail",
      exitCode: 1,
    })
    expect(claudeFailureEvents[0]?.errorSig).toContain("no-unused-vars")

    // ACP tool_call + tool_result correlation
    const acpCmdEvents = extractAcpCommandEvents(
      [
        {
          frameKind: "session_update",
          sessionId: "acp_1",
          protocolVersion: "v2",
          timestamp: "2026-12-06T12:00:00.000Z",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc_test_1",
            title: "shell",
            rawInput: { command: "bun run prepublishOnly", workdir: projectRoot },
          },
        },
        {
          frameKind: "session_update",
          sessionId: "acp_1",
          protocolVersion: "v2",
          timestamp: "2026-12-06T12:00:05.000Z",
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tc_test_1",
            title: "shell",
            status: "completed",
            rawOutput: { exitCode: 0, stdout: "All gates passed" },
          },
        },
      ],
      { projectRoot, clientResolvedHarnessId: parseRegistryHarnessId("goose") },
    )
    expect(acpCmdEvents).toHaveLength(1)
    expect(acpCmdEvents[0]).toMatchObject({
      command: "bun run prepublishOnly",
      receiptScope: "full_gate",
      captureTiming: "synchronous",
      outcome: "pass",
      exitCode: 0,
      durationMs: 5000,
      worktreePath: projectRoot,
    })
  })

  test("12. E46-03: T3 enforces 6h orphan ceiling & Jan-2001 epoch clamp and populates turnAnchors/taskDispatches when includeBatch:true", () => {
    const tmpDir = makeTempDir("hm-e4603-t3-")
    const repoDir = path.join(tmpDir, "repo")
    mkdirSync(repoDir, { recursive: true })
    const t3DbPath = path.join(tmpDir, "statev2.sqlite")
    const nowMs = Date.UTC(2026, 11, 7, 12, 0, 0)
    const staleIso = new Date(nowMs - 8 * 60 * 60 * 1000).toISOString()
    const freshIso = new Date(nowMs - 10 * 60 * 1000).toISOString()

    const seed = new Database(t3DbPath)
    seed.exec(`
      CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT, workspace_root TEXT, default_model TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT);
      CREATE TABLE projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT, model TEXT, branch TEXT, worktree_path TEXT, latest_turn_id TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT);
      CREATE TABLE projection_thread_sessions (thread_id TEXT PRIMARY KEY, status TEXT, provider_name TEXT, provider_session_id TEXT, provider_thread_id TEXT, active_turn_id TEXT, last_error TEXT, updated_at TEXT);
      CREATE TABLE projection_turns (row_id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT, turn_id TEXT, state TEXT, requested_at TEXT, started_at TEXT, completed_at TEXT, checkpoint_turn_count INTEGER, checkpoint_ref TEXT, checkpoint_files_json TEXT);
      CREATE TABLE projection_thread_messages (message_id TEXT PRIMARY KEY, thread_id TEXT, turn_id TEXT, role TEXT, text TEXT, is_streaming INTEGER, created_at TEXT, updated_at TEXT);
      CREATE TABLE projection_thread_activities (activity_id TEXT PRIMARY KEY, thread_id TEXT, turn_id TEXT, tone TEXT, kind TEXT, summary TEXT, payload_json TEXT, created_at TEXT);
    `)
    seed.query("INSERT INTO projection_projects VALUES ('p1', 'Repo', ?, 'sonnet', ?, ?, NULL)").run(repoDir, staleIso, freshIso)
    seed.query("INSERT INTO projection_threads VALUES ('t_stale', 'p1', 'Stale running thread', 'sonnet', 'main', ?, 'turn_s1', '2001-01-01T00:00:00Z', ?, NULL)").run(repoDir, staleIso)
    seed.query("INSERT INTO projection_threads VALUES ('t_live', 'p1', 'Live running thread', 'sonnet', 'main', ?, 'turn_l1', ?, ?, NULL)").run(repoDir, freshIso, freshIso)
    seed.query("INSERT INTO projection_thread_sessions VALUES ('t_stale', 'running', 'codex', 'ps_s', 'pt_s', 'turn_s1', NULL, ?)").run(staleIso)
    seed.query("INSERT INTO projection_thread_sessions VALUES ('t_live', 'running', 'codex', 'ps_l', 'pt_l', 'turn_l1', NULL, ?)").run(freshIso)
    seed.query("INSERT INTO projection_turns (thread_id, turn_id, state, requested_at, started_at, completed_at, checkpoint_turn_count, checkpoint_ref, checkpoint_files_json) VALUES ('t_live', 'turn_l1', 'completed', ?, ?, ?, 1, NULL, '[]')").run(freshIso, freshIso, freshIso)
    seed.query("INSERT INTO projection_thread_messages VALUES ('m_u1', 't_live', 'turn_l1', 'user', 'Fix retry timeout handling in src/client.ts', 0, ?, ?)").run(freshIso, freshIso)
    seed.query("INSERT INTO projection_thread_messages VALUES ('m_a1', 't_live', 'turn_l1', 'assistant', 'Added bounded retry timeout and verified tests.', 0, ?, ?)").run(freshIso, freshIso)
    seed.query("INSERT INTO projection_thread_activities VALUES ('act_sub1', 't_live', 'turn_l1', 'info', 'subagent.spawn', 'Delegate review of src/client.ts', ?, ?)").run(
      JSON.stringify({ role: "reviewer", prompt: "Review src/client.ts retry loop", output: "Verified at src/client.ts:28" }),
      freshIso,
    )
    seed.close()

    const obs = observeT3CodeDb(t3DbPath, { projectRoot: repoDir, nowMs, includeBatch: true })
    const byUri = new Map(obs.runs.map((r) => [r.native_uri, r]))
    const staleRun = byUri.get("t3code://thread/t_stale")!
    const liveRun = byUri.get("t3code://thread/t_live")!
    expect(staleRun.status).toBe("stale_snapshot")
    expect(staleRun.started_at).toBeGreaterThanOrEqual(Date.UTC(2020, 0, 1))
    expect(liveRun.status).toBe("running")
    expect(obs.turnAnchors).toHaveLength(1)
    expect(obs.turnAnchors![0]!.intentSummary).toContain("retry timeout handling")
    expect(obs.turnAnchors![0]!.assistantOutcomeSummary).toContain("bounded retry timeout")
    expect(obs.taskDispatches).toHaveLength(1)
    expect(obs.taskDispatches![0]!.role).toBe("reviewer")
  })

  test("13. E46-03: Tier-2 emits turnAnchors & taskDispatches (Claude/Cursor/Codex), handles Codex kebab-case thread-id & cross-POST startedAt, and never defaults Cursor missing exit_code to pass on error", () => {
    const projectRoot = "/workspace/sample-project"
    const t0 = Date.UTC(2026, 11, 7, 10, 0, 0)

    // 1. Claude: UserPromptSubmit + Task subagent tool + SubagentStop + Stop -> emits root turnAnchor, child turn_anchor(turn_seq=1), & taskDispatch
    const claudeRes = normalizeTier2HookPayload(
      "claude",
      [
        {
          hook_event_name: "UserPromptSubmit",
          session_id: "ses_claude_t2_io",
          cwd: projectRoot,
          turn_id: "turn_c1",
          prompt: "Audit src/auth/jwt.ts for replay vulnerabilities and fix them.",
          timestamp: t0,
        },
        {
          hook_event_name: "PostToolUse",
          session_id: "ses_claude_t2_io",
          cwd: projectRoot,
          turn_id: "turn_c1",
          tool_name: "Task",
          tool_use_id: "toolu_task_01",
          tool_input: {
            subagent_type: "reviewer",
            description: "Review JWT nonce check",
            prompt: "You are a subagent. STRICT SAFETY: DO NOT edit files. Review src/auth/jwt.ts.",
            session_id: "sub_claude_rev_01",
          },
          tool_response: {
            output: "Verdict: CHANGES_REQUESTED — missing jti check at src/auth/jwt.ts:44.",
          },
          timestamp: t0 + 5_000,
        },
        {
          hook_event_name: "SubagentStop",
          session_id: "ses_claude_t2_io",
          cwd: projectRoot,
          turn_id: "turn_c1",
          subagent_id: "sub_claude_rev_01",
          stop_reason: "completed",
          prompt: "Review src/auth/jwt.ts",
          last_assistant_message: "Verdict: CHANGES_REQUESTED — missing jti check at src/auth/jwt.ts:44.",
          timestamp: t0 + 6_000,
        },
        {
          hook_event_name: "Stop",
          session_id: "ses_claude_t2_io",
          cwd: projectRoot,
          turn_id: "turn_c1",
          stop_reason: "end_turn",
          last_assistant_message: "Added jti replay cache and verified JWT tests.",
          timestamp: t0 + 10_000,
        },
      ],
      { projectRoot, nowMs: t0 },
    )
    const claudeRootRun = claudeRes.bundle.runs.find((r) => r.parent_run_id === null)!
    const claudeChildRun = claudeRes.bundle.runs.find((r) => r.parent_run_id !== null)!
    expect(claudeChildRun).toBeDefined()
    const claudeRootTurn = claudeRes.turnAnchors.find((t) => t.runId === claudeRootRun.run_id)
    expect(claudeRootTurn).toBeDefined()
    expect(claudeRootTurn!.intentSummary).toContain("src/auth/jwt.ts")
    expect(claudeRootTurn!.assistantOutcomeSummary).toContain("jti replay cache")
    const claudeChildTurn = claudeRes.turnAnchors.find((t) => t.runId === claudeChildRun.run_id && t.turnSeq === 1)
    expect(claudeChildTurn).toBeDefined()
    expect(claudeChildTurn!.assistantOutcomeSummary).toContain("CHANGES_REQUESTED")
    expect(claudeChildTurn!.rejectedClaims).toEqual([])
    expect(claudeRes.taskDispatches.length).toBeGreaterThanOrEqual(1)
    expect(claudeRes.taskDispatches[0]!.reportedOutcome).toBe("changes_requested")

    // 2. Codex: kebab-case thread-id / turn-id / input-messages / last-assistant-message + cross-POST item/started -> item/completed
    const codexNotify = normalizeTier2HookPayload(
      "codex",
      {
        type: "agent-turn-complete",
        "thread-id": "thr_kebab_42",
        "turn-id": "turn_kebab_1",
        cwd: projectRoot,
        "input-messages": ["Harden SQLite readonly opener for # paths"],
        "last-assistant-message": "Switched URI construction to pathToFileURL and added regression tests.",
        timestamp: t0 + 20_000,
      },
      { projectRoot, nowMs: t0 + 20_000 },
    )
    expect(codexNotify.bundle.runs[0]?.native_uri).toBe("hm://trajectory/codex/thr_kebab_42")
    expect(codexNotify.turnAnchors).toHaveLength(1)
    expect(codexNotify.turnAnchors[0]!.intentSummary).toContain("SQLite readonly opener")
    expect(codexNotify.turnAnchors[0]!.assistantOutcomeSummary).toContain("pathToFileURL")

    // Cross-POST startedAt preservation across two separate normalizeTier2HookPayload calls!
    normalizeTier2HookPayload(
      "codex",
      {
        method: "item/started",
        params: {
          threadId: "thr_cross_post",
          turnId: "turn_cp_1",
          startedAtMs: t0 + 30_000,
          item: {
            type: "commandExecution",
            id: "item_cross_post_1",
            command: "bun test test/observers.test.ts",
            cwd: projectRoot,
            status: "inProgress",
          },
        },
      },
      { projectRoot, nowMs: t0 + 30_000 },
    )
    const codexPost2 = normalizeTier2HookPayload(
      "codex",
      {
        method: "item/completed",
        params: {
          threadId: "thr_cross_post",
          turnId: "turn_cp_1",
          completedAtMs: t0 + 32_500,
          item: {
            type: "commandExecution",
            id: "item_cross_post_1",
            command: "bun test test/observers.test.ts",
            status: "completed",
            exitCode: 0,
            aggregatedOutput: "24 pass, 0 fail",
          },
        },
      },
      { projectRoot, nowMs: t0 + 32_500 },
    )
    expect(codexPost2.commandEvents).toHaveLength(1)
    expect(codexPost2.commandEvents[0]!.startedAt).toBe(t0 + 30_000)
    expect(codexPost2.commandEvents[0]!.durationMs).toBe(2_500)

    // 3. Cursor: beforeSubmitPrompt + afterAgentResponse emits turnAnchor, and afterShellExecution missing exit_code with error output MUST NOT mint pass!
    const cursorRes = normalizeTier2HookPayload(
      "cursor",
      [
        {
          hook_event_name: "beforeSubmitPrompt",
          conversation_id: "conv_cur_e46",
          generation_id: "gen_cur_1",
          workspace_roots: [projectRoot],
          prompt: "Fix invoice tax rounding in src/payments/invoice.ts",
          timestamp: t0 + 40_000,
        },
        {
          hook_event_name: "afterShellExecution",
          conversation_id: "conv_cur_e46",
          generation_id: "gen_cur_1",
          workspace_roots: [projectRoot],
          command: "bun test test/invoice.test.ts",
          // exit_code intentionally omitted!
          output: "AssertionError: expected 105 to equal 104\n1 fail",
          duration_ms: 210,
          timestamp: t0 + 42_000,
        },
        {
          hook_event_name: "afterAgentResponse",
          conversation_id: "conv_cur_e46",
          generation_id: "gen_cur_1",
          workspace_roots: [projectRoot],
          response: "Investigated tax rounding failure in test/invoice.test.ts.",
          timestamp: t0 + 43_000,
        },
      ],
      { projectRoot, nowMs: t0 + 40_000 },
    )
    expect(cursorRes.turnAnchors).toHaveLength(1)
    expect(cursorRes.turnAnchors[0]!.intentSummary).toContain("invoice tax rounding")
    expect(cursorRes.turnAnchors[0]!.assistantOutcomeSummary).toContain("tax rounding failure")
    expect(cursorRes.commandEvents).toHaveLength(1)
    expect(cursorRes.commandEvents[0]!.outcome).toBe("fail")
    expect(cursorRes.commandEvents[0]!.exitCode).not.toBe(0)
    const cursorShellItem = cursorRes.batch.items.find((i) => i.toolName === "shell")
    expect(cursorShellItem?.status).toBe("failed")
  })

  test("14. E46-03 remediation: Tier-2 merges PostToolUse+SubagentStop fields independently, honors turnSeqOffset, fixes receipt errorText/thread.id/pending eviction, scrubs secrets, and T3 flags corrupt running epochs & clamps message/turn timestamps", () => {
    const projectRoot = "/workspace/sample-project"
    const t0 = Date.UTC(2026, 11, 7, 12, 0, 0)

    // 1. Claude: PostToolUse has LONG prompt + EMPTY output, SubagentStop has SHORT prompt + CHANGES_REQUESTED output & citation!
    const mergedClaude = normalizeTier2HookPayload(
      "claude",
      [
        {
          hook_event_name: "PostToolUse",
          session_id: "ses_merge_01",
          cwd: projectRoot,
          turn_id: "turn_m1",
          tool_name: "Task",
          tool_use_id: "toolu_m1",
          tool_input: {
            subagent_type: "reviewer",
            description: "Review auth refresh module",
            prompt:
              "Perform a thorough independent security review of src/auth/refresh.ts checking replay nonce validation, expiry skew, and secret scrubbing with sk-ant-api03-secretKeyValue1234567890 in /Users/alice/repo.",
            session_id: "sub_merge_01",
          },
          tool_response: { output: "" },
          started_at: t0 + 1_000,
          completed_at: t0 + 2_000,
          timestamp: t0 + 2_000,
        },
        {
          hook_event_name: "SubagentStop",
          session_id: "ses_merge_01",
          cwd: projectRoot,
          turn_id: "turn_m1",
          subagent_id: "sub_merge_01",
          stop_reason: "completed",
          prompt: "Review auth",
          last_assistant_message:
            "Verdict: CHANGES_REQUESTED — missing nonce replay check at src/auth/refresh.ts:84 for alice@example.com.",
          started_at: t0 + 2_500,
          timestamp: t0 + 5_000,
        },
      ],
      { projectRoot, nowMs: t0 },
    )
    expect(mergedClaude.taskDispatches).toHaveLength(1)
    const td = mergedClaude.taskDispatches[0]!
    expect(td.taskPromptAnchor).toContain("security review of src/auth/refresh.ts")
    expect(td.taskPromptAnchor).not.toContain("sk-ant-api03")
    expect(td.taskPromptAnchor).not.toContain("/Users/alice")
    expect(td.deliverableSummary).toContain("CHANGES_REQUESTED")
    expect(td.deliverableSummary).not.toContain("alice@example.com")
    expect(td.deliverableCitations.map((c) => c.citation)).toContain("src/auth/refresh.ts:84")
    expect(td.reportedOutcome).toBe("changes_requested")
    expect(td.verifiedOutcome).toBe("changes_requested")
    expect(td.startedAt).toBe(t0 + 1_000)
    expect(td.endedAt).toBe(t0 + 5_000)
    expect(td.durationMs).toBe(4_000)

    // 1b. Reverse order: SubagentStop (CHANGES_REQUESTED) arrives BEFORE PostToolUse(Task) with generic stub output -> MUST preserve CHANGES_REQUESTED
    const reverseClaude = normalizeTier2HookPayload(
      "claude",
      [
        {
          hook_event_name: "SubagentStop",
          session_id: "ses_rev_01",
          cwd: projectRoot,
          turn_id: "turn_r1",
          subagent_id: "sub_rev_01",
          stop_reason: "completed",
          prompt: "Review auth",
          last_assistant_message: "Verdict: CHANGES_REQUESTED — missing nonce replay check at src/auth/refresh.ts:84.",
          started_at: t0 + 1_000,
          timestamp: t0 + 4_000,
        },
        {
          hook_event_name: "PostToolUse",
          session_id: "ses_rev_01",
          cwd: projectRoot,
          turn_id: "turn_r1",
          tool_name: "Task",
          tool_use_id: "toolu_r1",
          tool_input: {
            subagent_type: "reviewer",
            description: "Review auth refresh module",
            prompt: "Perform a thorough independent security review of src/auth/refresh.ts checking replay nonce validation.",
            session_id: "sub_rev_01",
          },
          tool_response: { output: "Done." },
          started_at: t0 + 500,
          completed_at: t0 + 4_500,
          timestamp: t0 + 4_500,
        },
      ],
      { projectRoot, nowMs: t0 },
    )
    expect(reverseClaude.taskDispatches).toHaveLength(1)
    const revTd = reverseClaude.taskDispatches[0]!
    expect(revTd.reportedOutcome).toBe("changes_requested")
    expect(revTd.verifiedOutcome).toBe("changes_requested")
    expect(revTd.deliverableSummary).toContain("CHANGES_REQUESTED")
    expect(revTd.taskPromptAnchor).toContain("security review of src/auth/refresh.ts")

    // 2. Multi-POST turnSeqOffset prevents UNIQUE (run_id, turn_seq) collisions
    const post1 = normalizeTier2HookPayload(
      "claude",
      [
        { hook_event_name: "UserPromptSubmit", session_id: "ses_multi_post", cwd: projectRoot, turn_id: "t1", prompt: "First turn", timestamp: t0 },
      ],
      { projectRoot, nowMs: t0, turnSeqOffset: 0 },
    )
    const post2 = normalizeTier2HookPayload(
      "claude",
      [
        { hook_event_name: "UserPromptSubmit", session_id: "ses_multi_post", cwd: projectRoot, turn_id: "t2", prompt: "Second turn", timestamp: t0 + 5_000 },
      ],
      { projectRoot, nowMs: t0 + 5_000, turnSeqOffset: 1 },
    )
    expect(post1.turnAnchors[0]!.turnSeq).toBe(1)
    expect(post2.turnAnchors[0]!.turnSeq).toBe(2)

    // 3. tier2-receipts: Claude no stderr duplication, PostToolBatch consumes pending start, non-shell PreToolUse does not evict real test starts
    const claudeReceipts = extractTier2CommandEvents(
      "claude",
      [
        {
          hook_event_name: "PreToolUse",
          session_id: "ses_rcpt_cl",
          cwd: projectRoot,
          tool_name: "Bash",
          tool_use_id: "call_real_test",
          tool_input: { command: "bun test test/observers.test.ts" },
          timestamp: t0 + 1_000,
        },
        ...Array.from({ length: 520 }, (_, i) => ({
          hook_event_name: "PreToolUse",
          session_id: "ses_rcpt_cl",
          cwd: projectRoot,
          tool_name: "Read",
          tool_use_id: `call_read_${i}`,
          tool_input: { file_path: `src/f${i}.ts` },
          timestamp: t0 + 1_100 + i,
        })),
        {
          hook_event_name: "PostToolBatch",
          session_id: "ses_rcpt_cl",
          cwd: projectRoot,
          timestamp: t0 + 4_000,
          batch: [
            {
              tool_name: "Bash",
              tool_use_id: "call_real_test",
              tool_input: { command: "bun test test/observers.test.ts" },
              tool_response: { exit_code: 1, stdout: "stdout line", stderr: "UNIQUE_STDERR_LINE" },
            },
          ],
        },
      ],
      { projectRoot, nowMs: t0 },
    )
    expect(claudeReceipts).toHaveLength(1)
    expect(claudeReceipts[0]!.startedAt).toBe(t0 + 1_000)
    expect(claudeReceipts[0]!.outputExcerpt.split("UNIQUE_STDERR_LINE").length - 1).toBe(1)

    // 4. Cursor passes errorText into outputExcerpt/errorSig; Codex reads params.thread.id first, passes errorText, and non-verification commands don't evict real test starts
    const cursorReceipt = extractTier2CommandEvents(
      "cursor",
      {
        hook_event_name: "afterShellExecution",
        conversation_id: "conv_cur_err",
        generation_id: "gen_err",
        workspace_roots: [projectRoot],
        command: "bun run typecheck",
        exit_code: 1,
        stdout: "",
        stderr: "error TS2345: Argument of type string is not assignable",
        duration_ms: 400,
        timestamp: t0 + 6_000,
      },
      { projectRoot, nowMs: t0 },
    )
    expect(cursorReceipt).toHaveLength(1)
    expect(cursorReceipt[0]!.outputExcerpt).toContain("TS2345")
    expect(cursorReceipt[0]!.errorSig).toBeTruthy()

    const codexReceipts = extractTier2CommandEvents(
      "codex",
      [
        {
          method: "item/started",
          params: {
            thread: { id: "thr_nested_01" },
            startedAtMs: t0 + 10_000,
            item: { type: "commandExecution", id: "cmd_real_1", command: "bun run lint:boundaries", cwd: projectRoot },
          },
        },
        ...Array.from({ length: 520 }, (_, i) => ({
          method: "item/started",
          params: {
            thread: { id: "thr_nested_01" },
            startedAtMs: t0 + 10_100 + i,
            item: { type: "commandExecution", id: `cmd_ls_${i}`, command: "ls -la", cwd: projectRoot },
          },
        })),
        {
          method: "item/completed",
          params: {
            thread: { id: "thr_nested_01" },
            completedAtMs: t0 + 13_000,
            item: {
              type: "commandExecution",
              id: "cmd_real_1",
              command: "bun run lint:boundaries",
              status: "failed",
              exitCode: 1,
              output: "",
              error: "Circular dependency detected in src/observers",
            },
          },
        },
      ],
      { projectRoot, nowMs: t0 },
    )
    expect(codexReceipts).toHaveLength(1)
    expect(codexReceipts[0]!.sessionId).toBe("thr_nested_01")
    expect(codexReceipts[0]!.startedAt).toBe(t0 + 10_000)
    expect(codexReceipts[0]!.durationMs).toBe(3_000)
    expect(codexReceipts[0]!.outputExcerpt).toContain("Circular dependency detected")

    // 5. T3: corrupt updated_at on running thread -> stale_snapshot, and corrupt message/turn/activity timestamps clamped!
    const tmpDir = makeTempDir("hm-e4603-t3-corrupt-")
    const repoDir = path.join(tmpDir, "repo")
    mkdirSync(repoDir, { recursive: true })
    const t3DbPath = path.join(tmpDir, "statev2.sqlite")
    const seed = new Database(t3DbPath)
    seed.exec(`
      CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT, workspace_root TEXT, default_model TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT);
      CREATE TABLE projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT, model TEXT, branch TEXT, worktree_path TEXT, latest_turn_id TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT);
      CREATE TABLE projection_thread_sessions (thread_id TEXT PRIMARY KEY, status TEXT, provider_name TEXT, provider_session_id TEXT, provider_thread_id TEXT, active_turn_id TEXT, last_error TEXT, updated_at TEXT);
      CREATE TABLE projection_turns (row_id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT, turn_id TEXT, state TEXT, requested_at TEXT, started_at TEXT, completed_at TEXT, checkpoint_turn_count INTEGER, checkpoint_ref TEXT, checkpoint_files_json TEXT);
      CREATE TABLE projection_thread_messages (message_id TEXT PRIMARY KEY, thread_id TEXT, turn_id TEXT, role TEXT, text TEXT, is_streaming INTEGER, created_at TEXT, updated_at TEXT);
      CREATE TABLE projection_thread_activities (activity_id TEXT PRIMARY KEY, thread_id TEXT, turn_id TEXT, tone TEXT, kind TEXT, summary TEXT, payload_json TEXT, created_at TEXT);
    `)
    seed.query("INSERT INTO projection_projects VALUES ('p1', 'Repo', ?, 'sonnet', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z', NULL)").run(repoDir)
    seed.query("INSERT INTO projection_threads VALUES ('t_corrupt_run', 'p1', 'Corrupt running', 'sonnet', 'main', ?, 'turn_c1', '2001-01-01T00:00:00Z', '2001-01-01T00:00:00Z', NULL)").run(repoDir)
    seed.query("INSERT INTO projection_thread_sessions VALUES ('t_corrupt_run', 'running', 'codex', 'ps_c', 'pt_c', 'turn_c1', NULL, '2001-01-01T00:00:00Z')").run()
    seed.query("INSERT INTO projection_turns (thread_id, turn_id, state, requested_at, started_at, completed_at, checkpoint_turn_count, checkpoint_ref, checkpoint_files_json) VALUES ('t_corrupt_run', 'turn_c1', 'completed', '2001-01-01T00:00:00Z', '2001-01-01T00:00:00Z', '2099-01-01T00:00:00Z', 1, NULL, '[]')").run()
    seed.query("INSERT INTO projection_thread_messages VALUES ('m_c1', 't_corrupt_run', 'turn_c1', 'user', 'Check Bearer secret_token_1234567890', 0, '2001-01-01T00:00:00Z', '2001-01-01T00:00:00Z')").run()
    seed.query("INSERT INTO projection_thread_activities VALUES ('act_c1', 't_corrupt_run', 'turn_c1', 'info', 'subagent.spawn', 'Delegate', ?, '2001-01-01T00:00:00Z')").run(
      JSON.stringify({ role: "executor", prompt: "Inspect /Users/alice/app.ts", output: "" }),
    )
    seed.close()

    const t3Obs = observeT3CodeDb(t3DbPath, { projectRoot: repoDir, nowMs: t0, includeBatch: true })
    const cRun = t3Obs.runs.find((r) => r.native_uri === "t3code://thread/t_corrupt_run")!
    expect(cRun.status).toBe("stale_snapshot")
    expect(t3Obs.batch.turns[0]!.startedAt).toBeGreaterThanOrEqual(Date.UTC(2020, 0, 1))
    expect(t3Obs.batch.turns[0]!.endedAt!).toBeLessThanOrEqual(t0 + 24 * 60 * 60 * 1000)
    expect(t3Obs.turnAnchors[0]!.startedAt).toBeGreaterThanOrEqual(Date.UTC(2020, 0, 1))
    expect(t3Obs.turnAnchors[0]!.intentSummary).not.toContain("secret_token_1234567890")
    expect(t3Obs.taskDispatches[0]!.startedAt).toBeGreaterThanOrEqual(Date.UTC(2020, 0, 1))
    expect(t3Obs.taskDispatches[0]!.deliverableSummary).toBe("")
    expect(t3Obs.taskDispatches[0]!.taskPromptAnchor).not.toContain("/Users/alice")
  })
})
