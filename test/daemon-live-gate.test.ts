import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { Database } from "bun:sqlite"
import { runSubstrateCli } from "../src/cli.ts"
import { ValidationError } from "../src/cli-renderers.ts"
import { getDaemonStatus, stopDaemon } from "../src/daemon/daemon-ctl.ts"
import {
  createDaemonEffectWorker,
} from "../src/daemon/effect-worker.ts"
import {
  acquireWriterLock,
  WriterLockBusyError,
  writerLockPathForDb,
} from "../src/honeycomb/outbox-repo.ts"
import {
  MCP_TOOL_NAMES,
  createDaemonMcpHandler,
  createStdioMcpHandler,
} from "../src/daemon/mcp.ts"
import {
  startSubstrateDaemonServer,
} from "../src/daemon/server.ts"
import {
  HOMEBREW_SQLITE_DYLIB,
  cosineSimilarityFloat32,
  createDaemonCodeAnalyzer,
  createDaemonVectorEngine,
  decodeFloat32Vector,
  deterministicLocalEmbedding,
  encodeFloat32Vector,
  initDaemonSqlite,
} from "../src/daemon/native-engines.ts"
import { ensureHoneycombSchema, openReadOnlyIndexDatabase } from "../src/honeycomb/schema-ddl.ts"

const REPO_ROOT = path.resolve(import.meta.dir, "..")
const NATIVE_ENGINES_PATH = path.join(REPO_ROOT, "src/daemon/native-engines.ts")

describe("CTL5-01 Live Gate: substrate-daemon native engines & offline fallback", () => {
  test("1. fresh process runs Database.setCustomSQLite before opening SQLite and degrades cleanly when dylib is absent", async () => {
    const script = `
      import { Database } from "bun:sqlite";
      import { initDaemonSqlite } from ${JSON.stringify(NATIVE_ENGINES_PATH)};
      const res = initDaemonSqlite();
      const db = new Database(":memory:");
      const row = db.query("SELECT sqlite_version() AS v").get();
      db.close();
      console.log(JSON.stringify({ res, liveVersion: row?.v ?? null }));
    `
    const proc = Bun.spawn(["bun", "-e", script], { stdout: "pipe", stderr: "pipe" })
    const [stdoutText, stderrText, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    expect(exitCode).toBe(0)
    expect(stderrText.trim()).toBe("")
    const parsed = JSON.parse(stdoutText.trim()) as {
      res: ReturnType<typeof initDaemonSqlite>
      liveVersion: string | null
    }
    expect(parsed.liveVersion).toBeTruthy()
    if (process.platform === "darwin" && existsSync(HOMEBREW_SQLITE_DYLIB)) {
      expect(parsed.res.customSqliteLoaded).toBe(true)
      expect(parsed.res.customSqlitePath).toBe(HOMEBREW_SQLITE_DYLIB)
    }

    const absent = initDaemonSqlite({
      platform: "darwin",
      customSqlitePath: "/nonexistent/path/libsqlite3.dylib",
    })
    expect(absent.customSqliteLoaded).toBe(false)
    expect(absent.degradedCapabilities).toContain("sqlite_vec_unavailable_using_float32_cosine")

    const alreadyInit = initDaemonSqlite({
      platform: "darwin",
      customSqlitePath: HOMEBREW_SQLITE_DYLIB,
      existsCheck: () => true,
      setCustomSqlite: () => {
        throw new Error("SQLite already initialized")
      },
    })
    expect(alreadyInit.customSqliteLoaded).toBe(false)
    expect(alreadyInit.degradedCapabilities).toContain("sqlite_vec_unavailable_using_float32_cosine")
    expect(alreadyInit.reason).toContain("SQLite already initialized")
  })

  test("2. vector engine degrades to Float32Array cosine scoring and offline Ollama returns degradedCapabilities without throwing", async () => {
    const sqliteInit = initDaemonSqlite({
      platform: "darwin",
      customSqlitePath: "/nonexistent/libsqlite3.dylib",
    })
    const engine = createDaemonVectorEngine({
      sqliteInit,
      ollamaEndpoint: "http://127.0.0.1:1/api/embeddings",
      ollamaTimeoutMs: 120,
      fetchImpl: (async () => {
        throw new Error("ECONNREFUSED")
      }) as unknown as typeof fetch,
    })

    expect(engine.backend).toBe("float32-cosine")
    expect(engine.sqliteVecLoaded).toBe(false)
    expect(engine.degradedCapabilities).toContain("sqlite_vec_unavailable_using_float32_cosine")

    const vecA = deterministicLocalEmbedding("steward hook preservation cache prefix", 16)
    const vecB = deterministicLocalEmbedding("steward hook cache prefix", 16)
    const vecC = deterministicLocalEmbedding("unrelated billing tax invoice", 16)
    const encodedA = encodeFloat32Vector(vecA)
    const decodedA = decodeFloat32Vector(encodedA)
    expect(cosineSimilarityFloat32(vecA, decodedA)).toBeCloseTo(1, 5)
    expect(cosineSimilarityFloat32(vecA, vecB)).toBeGreaterThan(cosineSimilarityFloat32(vecA, vecC))

    const db = new Database(":memory:")
    try {
      ensureHoneycombSchema(db)
      const ins = db.query("INSERT INTO embedding_vector (uri, model_id, dims, vec_blob, updated_at) VALUES (?, ?, ?, ?, ?)")
      ins.run("hm://doc/steward", "local-f32", 16, encodeFloat32Vector(vecB), Date.now())
      ins.run("hm://doc/billing", "local-f32", 16, encodeFloat32Vector(vecC), Date.now())
      const matches = engine.scoreEmbeddingTable(db, vecA, { modelId: "local-f32", limit: 2 })
      expect(matches.length).toBe(2)
      expect(matches[0]?.uri).toBe("hm://doc/steward")
      expect(matches[0]!.score).toBeGreaterThan(matches[1]!.score)
    } finally {
      db.close()
    }

    const offlineEmbed = await engine.embedText("test offline embedding")
    expect(offlineEmbed.ok).toBe(false)
    expect(offlineEmbed.vector).toBeNull()
    expect(offlineEmbed.degradedCapabilities).toContain("embeddings_offline_2way_rrf")

    const onlineEngine = createDaemonVectorEngine({
      sqliteInit,
      fetchImpl: (async () =>
        new Response(JSON.stringify({ embedding: [0.6, 0.8, 0, 0] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch,
    })
    const onlineEmbed = await onlineEngine.embedText("test online embedding")
    expect(onlineEmbed.ok).toBe(true)
    expect(onlineEmbed.vector?.length).toBe(4)
    expect(onlineEmbed.degradedCapabilities).toEqual([])
  })

  test("3. code analyzer uses injected Tier-1/2 engine when present and degrades seamlessly to Tier-0 TsBunCodeLanguageAnalyzer offline", async () => {
    const fallbackRes = await createDaemonCodeAnalyzer({
      loadTreeSitter: async () => null,
      loadAstGrep: async () => null,
    })
    expect(fallbackRes.activeTier).toBe("tier0_bun")
    expect(fallbackRes.degradedCapabilities).toContain("tier1_tree_sitter_unavailable")
    expect(fallbackRes.degradedCapabilities).toContain("tier2_ast_grep_unavailable")
    const analyzedFallback = fallbackRes.analyzer.analyze(
      "src/sample.ts",
      "export function computeTotal(a: number, b: number): number {\n  return a + b\n}\n",
    )
    expect(analyzedFallback.tier).toBe("tier0_bun")
    expect(analyzedFallback.symbols.some((s) => s.name === "computeTotal")).toBe(true)

    const tier2Res = await createDaemonCodeAnalyzer({
      loadTreeSitter: async () => null,
      loadAstGrep: async () => ({
        name: "@ast-grep/napi",
        parse: (_lang: string, _source: string) => ({ rootNode: { kind: "program" } }),
      }),
    })
    expect(tier2Res.activeTier).toBe("tier2_semantic")
    expect(tier2Res.loadedEngines).toContain("@ast-grep/napi")
    expect(tier2Res.degradedCapabilities).toContain("tier1_tree_sitter_unavailable")
    expect(tier2Res.degradedCapabilities).not.toContain("tier2_ast_grep_unavailable")
    const analyzedTier2 = tier2Res.analyzer.analyze(
      "src/sample.ts",
      "export function computeTotal(a: number, b: number): number {\n  return a + b\n}\n",
    )
    expect(analyzedTier2.tier).toBe("tier2_semantic")
    expect(analyzedTier2.symbols.some((s) => s.name === "computeTotal")).toBe(true)

    const defaultRes = await createDaemonCodeAnalyzer()
    expect(["tier0_bun", "tier1_cst", "tier2_semantic"]).toContain(defaultRes.activeTier)
    if (!defaultRes.loadedEngines.includes("@ast-grep/napi")) {
      expect(defaultRes.degradedCapabilities).toContain("tier2_ast_grep_unavailable")
    }
  })
})

describe("CTL5-01 Live Gate: single-writer WAL effect worker & 50 concurrent readonly readers", () => {
  test("4. 50 concurrent readonly readers hit 0 SQLITE_BUSY under active daemon WAL writer + dead-letter & monotonic replay", async () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "substrate-daemon-wal-"))
    const sqlitePath = path.join(tmpDir, ".session-archive", "index.sqlite")
    mkdirSync(path.join(tmpDir, "src"), { recursive: true })
    writeFileSync(
      path.join(tmpDir, "src/alpha.ts"),
      "export function greetAlpha(name: string): string { return `hi ${name}` }\n",
    )

    let poisonAttempts = 0
    const worker = createDaemonEffectWorker({
      sqlitePath,
      projectRoot: tmpDir,
      pollIntervalMs: 10,
      maxAttempts: 3,
      customHandlers: {
        "test.poison": () => {
          poisonAttempts += 1
          throw new Error("synthetic poison failure")
        },
      },
    })

    try {
      worker.start()

      const writerLoop = (async () => {
        for (let i = 0; i < 12; i += 1) {
          await worker.enqueueCommand({
            commandKind: "daemon.batch_write",
            idempotencyKey: `batch_${i}`,
            effects: [
              {
                effectType: "l1.reindex_files",
                dedupKey: `src/alpha.ts#${i}`,
                payload: { path: "src/alpha.ts", force: i === 0 },
              },
            ],
          })
          await worker.enqueueHookEvent("claude", {
            hook_event_name: "PostToolUse",
            session_id: "ses_wal_stress",
            cwd: tmpDir,
            tool_name: "Edit",
            tool_use_id: `tc_wal_${i}`,
          })
          await Bun.sleep(1)
        }
      })()

      let busyErrors = 0
      const readTasks = Array.from({ length: 50 }, (_, idx) =>
        Promise.resolve().then(async () => {
          if (idx % 5 === 0) await Bun.sleep(1)
          const ro = openReadOnlyIndexDatabase(sqlitePath)
          try {
            const countRow = ro.query("SELECT COUNT(*) AS cnt FROM effect_outbox").get() as { cnt: number }
            const trajRow = ro.query("SELECT COUNT(*) AS cnt FROM trajectory_item").get() as { cnt: number }
            const codeRow = ro.query("SELECT COUNT(*) AS cnt FROM code_file").get() as { cnt: number }
            expect(countRow.cnt).toBeGreaterThanOrEqual(0)
            expect(trajRow.cnt).toBeGreaterThanOrEqual(0)
            expect(codeRow.cnt).toBeGreaterThanOrEqual(0)
          } catch (err) {
            if (String(err).includes("SQLITE_BUSY")) busyErrors += 1
            else throw err
          } finally {
            ro.close()
          }
        }),
      )

      await Promise.all([writerLoop, ...readTasks])

      await worker.enqueueCommand({
        commandKind: "daemon.poison_test",
        effects: [{ effectType: "test.poison", dedupKey: "poison-1", payload: {} }],
      })

      await worker.drainAll(200)

      expect(busyErrors).toBe(0)
      expect(poisonAttempts).toBe(3)
      const stats = worker.getStats()
      expect(stats.sqliteBusyErrors).toBe(0)
      expect(stats.pending).toBe(0)
      expect(stats.deadLetter).toBe(1)
      expect(stats.completed).toBeGreaterThanOrEqual(24)

      const allEvents = worker.eventLog.since(0, 500)
      expect(allEvents.length).toBeGreaterThan(10)
      for (let i = 1; i < allEvents.length; i += 1) {
        expect(allEvents[i]!.sequence).toBeGreaterThan(allEvents[i - 1]!.sequence)
      }
      const midSeq = allEvents[Math.floor(allEvents.length / 2)]!.sequence
      const tailEvents = worker.eventLog.since(midSeq, 500)
      expect(tailEvents.every((e) => e.sequence > midSeq)).toBe(true)
      expect(tailEvents.length).toBe(allEvents.filter((e) => e.sequence > midSeq).length)

      const roVerify = openReadOnlyIndexDatabase(sqlitePath)
      try {
        const codeFile = roVerify.query("SELECT path FROM code_file WHERE path = ?").get("src/alpha.ts") as { path: string } | null
        expect(codeFile?.path).toBe("src/alpha.ts")
        const trajItems = roVerify.query("SELECT COUNT(*) AS cnt FROM trajectory_item WHERE session_id = ?").get("ses_wal_stress") as { cnt: number }
        expect(trajItems.cnt).toBe(12)
      } finally {
        roVerify.close()
      }
    } finally {
      await worker.stop()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe("CTL5-01 Live Gate: MCP JSON-RPC 2.0 6-tool parity & stdio framing", () => {
  test("5. MCP handler serves initialize, tools/list (6 substrate_* tools), tools/call, -32602 validation errors, and stdio line framing", async () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "substrate-daemon-mcp-"))
    const archiveDir = path.join(tmpDir, ".session-archive")
    const indexDbPath = path.join(archiveDir, "index.sqlite")
    mkdirSync(path.join(tmpDir, "src"), { recursive: true })
    writeFileSync(path.join(tmpDir, "AGENTS.md"), "# Agents\n")
    writeFileSync(path.join(tmpDir, "src/math.ts"), "export function addNumbers(a: number, b: number): number { return a + b }\n")

    try {
      const mcp = createDaemonMcpHandler({
        projectRoot: tmpDir,
        indexDbPath,
        archiveDir,
      })

      const initRes = await mcp.handleRequest({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })
      expect(initRes?.error).toBeUndefined()
      expect((initRes?.result as { serverInfo?: { name?: string } })?.serverInfo?.name).toBe("hivemind-substrate")

      const notifRes = await mcp.handleRequest({ jsonrpc: "2.0", method: "notifications/initialized" })
      expect(notifRes).toBeNull()

      const listRes = await mcp.handleRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" })
      const tools = (listRes?.result as { tools: Array<{ name: string }> }).tools
      expect(tools.map((t) => t.name)).toEqual([...MCP_TOOL_NAMES])
      expect(tools.map((t) => t.name)).toEqual([
        "substrate_intel",
        "substrate_trace",
        "substrate_recall",
        "substrate_resolve",
        "substrate_valve",
        "substrate_gov",
      ])

      const govRes = await mcp.handleRequest({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "substrate_gov", arguments: { action: "readiness" } },
      })
      expect(govRes?.error).toBeUndefined()
      const govPayload = govRes?.result as { isError?: boolean; content: Array<{ text: string }> }
      expect(govPayload.isError).toBe(false)
      expect(govPayload.content[0]?.text).toContain("Governance Readiness")

      const intelRes = await mcp.handleRequest({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "substrate_intel", arguments: { action: "overview", maxTokens: 600 } },
      })
      expect(intelRes?.error).toBeUndefined()
      expect((intelRes?.result as { isError?: boolean }).isError).toBe(false)

      const invalidRes = await mcp.handleRequest({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "substrate_intel", arguments: { action: "bogus" } },
      })
      expect(invalidRes?.error?.code).toBe(-32602)
      expect((invalidRes?.error?.data as { isError?: boolean })?.isError).toBe(true)

      const stdio = createStdioMcpHandler(mcp)
      const stdioLine = await stdio.handleLine(JSON.stringify({ jsonrpc: "2.0", id: "s1", method: "tools/list" }))
      expect(stdioLine).toBeTruthy()
      const stdioParsed = JSON.parse(stdioLine!) as { id: string; result: { tools: unknown[] } }
      expect(stdioParsed.id).toBe("s1")
      expect(stdioParsed.result.tools.length).toBe(6)

      const parseErrLine = await stdio.handleLine("{not-json")
      expect(JSON.parse(parseErrLine!).error.code).toBe(-32700)
      expect(await stdio.handleLine(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }))).toBeNull()
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe("CTL5-01 Live Gate: bearer-authenticated HTTP/WS server, Tier-2 P0-5 fixtures & cursor replay", () => {
  test("6. enforces loopback + bearer auth, serves /rpc/*, /mcp, /hooks/{claude,cursor,codex} fixtures, and rejects forbidden private stores", async () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "substrate-daemon-srv-"))
    const sqlitePath = path.join(tmpDir, ".session-archive", "index.sqlite")
    const socketPath = path.join(tmpDir, "substrate.sock")
    mkdirSync(path.join(tmpDir, "src"), { recursive: true })
    writeFileSync(path.join(tmpDir, "AGENTS.md"), "# Agents\n")
    writeFileSync(path.join(tmpDir, "src/util.ts"), "export function square(n: number): number { return n * n }\n")

    await expect(
      startSubstrateDaemonServer({
        projectRoot: tmpDir,
        sqlitePath,
        host: "0.0.0.0",
        port: 0,
      }),
    ).rejects.toThrow(ValidationError)

    const server = await startSubstrateDaemonServer({
      projectRoot: tmpDir,
      sqlitePath,
      port: 0,
      socketPath,
      customSqlitePath: "/nonexistent/libsqlite3.dylib",
      ollamaTimeoutMs: 60,
      fetchImpl: (async () => {
        throw new Error("offline")
      }) as unknown as typeof fetch,
      loadTreeSitter: async () => null,
      loadAstGrep: async () => null,
    })

    try {
      const base = server.baseUrl
      const authHeaders = {
        authorization: `Bearer ${server.bearerCredential}`,
        "content-type": "application/json",
      }
      const wrongHeaders = {
        authorization: "Bearer bad-1",
        "content-type": "application/json",
      }

      const healthz = await fetch(`${base}/healthz`)
      expect(healthz.status).toBe(200)
      expect(await healthz.json()).toEqual({ ok: true })

      expect((await fetch(`${base}/status`)).status).toBe(401)
      expect((await fetch(`${base}/status`, { headers: wrongHeaders })).status).toBe(401)
      expect((await fetch(`${base}/rpc/status`, { method: "POST", body: "{}" })).status).toBe(401)
      expect((await fetch(`${base}/mcp`, { method: "POST", body: "{}" })).status).toBe(401)
      expect((await fetch(`${base}/hooks/claude`, { method: "POST", body: "{}" })).status).toBe(401)
      expect((await fetch(`${base}/events`)).status).toBe(401)

      const statusRes = await fetch(`${base}/status`, { headers: authHeaders })
      expect(statusRes.status).toBe(200)
      const statusBody = (await statusRes.json()) as {
        ok: boolean
        port: number
        socketPath: string | null
        degradedCapabilities: string[]
      }
      expect(statusBody.ok).toBe(true)
      expect(statusBody.port).toBe(server.port)
      expect(statusBody.socketPath).toBe(socketPath)
      expect(existsSync(socketPath)).toBe(true)
      expect(statSync(socketPath).mode & 0o777).toBe(0o600)
      expect(statusBody.degradedCapabilities).toContain("sqlite_vec_unavailable_using_float32_cosine")

      const unixRes = await fetch("http://localhost/status", {
        unix: socketPath,
        headers: authHeaders,
      } as RequestInit)
      expect(unixRes.status).toBe(200)
      const unixBody = (await unixRes.json()) as { ok: boolean; port: number }
      expect(unixBody.ok).toBe(true)
      expect(unixBody.port).toBe(server.port)

      const rpcGov = await fetch(`${base}/rpc/gov`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ action: "readiness" }),
      })
      expect(rpcGov.status).toBe(200)
      const rpcGovJson = (await rpcGov.json()) as { ok: boolean; markdown: string }
      expect(rpcGovJson.ok).toBe(true)
      expect(rpcGovJson.markdown).toContain("Governance Readiness")

      const mcpList = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ jsonrpc: "2.0", id: 10, method: "tools/list" }),
      })
      expect(mcpList.status).toBe(200)
      const mcpListJson = (await mcpList.json()) as { result: { tools: Array<{ name: string }> } }
      expect(mcpListJson.result.tools.map((t) => t.name)).toEqual([...MCP_TOOL_NAMES])

      const mcpBad = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 11,
          method: "tools/call",
          params: { name: "substrate_intel", arguments: { action: "bogus" } },
        }),
      })
      expect(mcpBad.status).toBe(200)
      const mcpBadJson = (await mcpBad.json()) as { error: { code: number } }
      expect(mcpBadJson.error.code).toBe(-32602)

      // Ingest all captured P0-5 Tier-2 wire fixtures (Claude, Cursor, Codex)
      const fixturesDir = path.join(REPO_ROOT, "test/fixtures/tier2-wire")
      const claudeFixture = JSON.parse(readFileSync(path.join(fixturesDir, "claude-code-hooks.json"), "utf8")) as {
        events: Record<string, unknown>[]
      }
      const cursorFixture = JSON.parse(readFileSync(path.join(fixturesDir, "cursor-hooks.json"), "utf8")) as {
        events: Record<string, unknown>[]
      }
      const codexFixture = JSON.parse(readFileSync(path.join(fixturesDir, "codex-app-server.json"), "utf8")) as {
        frames: Record<string, unknown>[]
      }

      for (const evt of claudeFixture.events) {
        const resp = await fetch(`${base}/hooks/claude`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify(evt),
        })
        expect(resp.status).toBe(202)
      }
      for (const evt of cursorFixture.events) {
        const resp = await fetch(`${base}/hooks/cursor`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify(evt),
        })
        expect(resp.status).toBe(202)
      }
      for (const frame of codexFixture.frames) {
        const resp = await fetch(`${base}/hooks/codex`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify(frame),
        })
        expect(resp.status).toBe(202)
      }

      // Reject explicit private-store coupling payloads
      const badClaudeStore = await fetch(`${base}/hooks/claude`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          hook_event_name: "PostToolUse",
          privateStorePath: "/tmp/.claude/projects/sample/ses.jsonl",
        }),
      })
      expect(badClaudeStore.status).toBe(400)

      const badCursorStore = await fetch(`${base}/hooks/cursor`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          hook_event_name: "afterFileEdit",
          sourceStore: "/tmp/User/workspaceStorage/state.vscdb",
        }),
      })
      expect(badCursorStore.status).toBe(400)

      await server.effectWorker.drainAll(100)

      const ro = openReadOnlyIndexDatabase(sqlitePath)
      try {
        const sessions = ro
          .query("SELECT harness, session_id FROM trajectory_session ORDER BY harness ASC")
          .all() as Array<{ harness: string; session_id: string }>
        expect(sessions.map((s) => s.harness)).toEqual(["claude_code", "codex", "cursor"])
        const totalItems = ro.query("SELECT COUNT(*) AS cnt FROM trajectory_item").get() as { cnt: number }
        expect(totalItems.cnt).toBe(
          claudeFixture.events.length + cursorFixture.events.length + codexFixture.frames.length,
        )
      } finally {
        ro.close()
      }
    } finally {
      await server.stop()
      expect(existsSync(socketPath)).toBe(false)
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("7. WebSocket /events?cursor=<seq> replays all missed events strictly in order across disconnect/reconnect with 0 drops or duplicates", async () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "substrate-daemon-ws-"))
    const sqlitePath = path.join(tmpDir, ".session-archive", "index.sqlite")
    const server = await startSubstrateDaemonServer({
      projectRoot: tmpDir,
      sqlitePath,
      port: 0,
      pollIntervalMs: 500,
      customSqlitePath: "/nonexistent/libsqlite3.dylib",
      loadTreeSitter: async () => null,
      loadAstGrep: async () => null,
    })

    const waitForMessages = (ws: WebSocket, expectedCount: number, timeoutMs = 2000): Promise<Array<{ sequence: number; kind: string }>> =>
      new Promise((resolve, reject) => {
        const received: Array<{ sequence: number; kind: string }> = []
        const timer = setTimeout(() => reject(new Error(`WS timed out waiting for ${expectedCount} msgs (got ${received.length})`)), timeoutMs)
        ws.addEventListener("message", (evt) => {
          const parsed = JSON.parse(String(evt.data)) as { type?: string; event?: { sequence: number; kind: string } }
          if (parsed.type === "event" && parsed.event) {
            received.push(parsed.event)
            if (received.length >= expectedCount) {
              clearTimeout(timer)
              resolve(received)
            }
          }
        })
        ws.addEventListener("error", (err) => {
          clearTimeout(timer)
          reject(err)
        })
      })

    try {
      const authHeaders = {
        authorization: `Bearer ${server.bearerCredential}`,
        "content-type": "application/json",
      }
      const wsBase = `ws://127.0.0.1:${server.port}/events`
      const credParam = encodeURIComponent(server.bearerCredential)

      // Client 1 receives initial event and records cursor
      const ws1 = new WebSocket(`${wsBase}?token=${credParam}&cursor=0`)
      await new Promise<void>((resolve, reject) => {
        ws1.addEventListener("open", () => resolve())
        ws1.addEventListener("error", (e) => reject(e))
      })
      const firstBatchPromise = waitForMessages(ws1, 1)
      await fetch(`${server.baseUrl}/hooks/claude`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ hook_event_name: "PostToolUse", session_id: "ses_ws_1", tool_name: "Read" }),
      })
      const firstBatch = await firstBatchPromise
      const disconnectCursor = firstBatch[firstBatch.length - 1]!.sequence
      ws1.close()
      await Bun.sleep(20)

      // Emit 3 events while client is disconnected
      const missedSeqs: number[] = []
      for (const [harness, body] of [
        ["claude", { hook_event_name: "FileChanged", session_id: "ses_ws_1", file_path: "src/a.ts" }],
        ["cursor", { hook_event_name: "afterFileEdit", conversation_id: "conv_ws_1", file_path: "src/b.ts" }],
        ["codex", { method: "item/completed", params: { threadId: "thr_ws_1", item: { id: "i1", type: "commandExecution" } } }],
      ] as const) {
        const resp = await fetch(`${server.baseUrl}/hooks/${harness}`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify(body),
        })
        expect(resp.status).toBe(202)
        const json = (await resp.json()) as { sequence: number }
        missedSeqs.push(json.sequence)
      }

      // Client 2 reconnects with cursor=disconnectCursor -> must receive all 3 missed + 1 new live event
      const ws2 = new WebSocket(`${wsBase}?token=${credParam}&cursor=${disconnectCursor}`)
      const replayAndLivePromise = waitForMessages(ws2, 4)
      await new Promise<void>((resolve, reject) => {
        ws2.addEventListener("open", () => resolve())
        ws2.addEventListener("error", (e) => reject(e))
      })

      const liveResp = await fetch(`${server.baseUrl}/hooks/claude`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ hook_event_name: "PostToolBatch", session_id: "ses_ws_1", batch: [] }),
      })
      const liveSeq = ((await liveResp.json()) as { sequence: number }).sequence
      const received = await replayAndLivePromise
      ws2.close()

      const seqs = received.map((e) => e.sequence)
      expect(seqs.every((s) => s > disconnectCursor)).toBe(true)
      expect(new Set(seqs).size).toBe(seqs.length)
      for (let i = 1; i < seqs.length; i += 1) {
        expect(seqs[i]!).toBeGreaterThan(seqs[i - 1]!)
      }
      for (const missed of missedSeqs) {
        expect(seqs).toContain(missed)
      }
      expect(seqs).toContain(liveSeq)
    } finally {
      await server.stop()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe("CTL5-01 Live Gate: CLI daemon {start,stop,status} lifecycle in isolated --state-dir", () => {
  test("8. substrate daemon start/status/stop spawns real daemon, protects token file 0o600, cleans stale PIDs, and rejects invalid actions", async () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "substrate-daemon-cli-"))
    const stateDir = path.join(tmpDir, "daemon-state")
    const socketPath = path.join(stateDir, "substrate.sock")
    mkdirSync(path.join(tmpDir, "src"), { recursive: true })
    writeFileSync(path.join(tmpDir, "src/app.ts"), "export const ready = true\n")

    try {
      await expect(
        runSubstrateCli(["daemon", "bogus", "--state-dir", stateDir], { projectRoot: tmpDir }),
      ).rejects.toThrow(ValidationError)

      // Stale PID cleanup check
      mkdirSync(stateDir, { recursive: true })
      writeFileSync(
        path.join(stateDir, "daemon.json"),
        JSON.stringify({ pid: 999999, host: "127.0.0.1", port: 1, socketPath, tokenFile: path.join(stateDir, "daemon.token") }),
      )
      const staleStatus = await runSubstrateCli(["daemon", "status", "--state-dir", stateDir, "--json"], { projectRoot: tmpDir })
      expect(staleStatus.exitCode).toBe(0)
      const staleJson = JSON.parse(staleStatus.stdout) as { running: boolean; staleCleaned: boolean }
      expect(staleJson.running).toBe(false)
      expect(staleJson.staleCleaned).toBe(true)
      expect(existsSync(path.join(stateDir, "daemon.json"))).toBe(false)

      // Real detached daemon start
      const startRes = await runSubstrateCli(
        ["daemon", "start", "--project-root", tmpDir, "--state-dir", stateDir, "--port", "0", "--socket", socketPath, "--json"],
        { projectRoot: tmpDir },
      )
      expect(startRes.exitCode).toBe(0)
      const started = JSON.parse(startRes.stdout) as {
        started: boolean
        alreadyRunning: boolean
        pid: number
        port: number
        socketPath: string | null
      }
      expect(started.started).toBe(true)
      expect(started.alreadyRunning).toBe(false)
      expect(started.pid).toBeGreaterThan(0)
      expect(started.port).toBeGreaterThan(0)
      expect(started.socketPath).toBe(socketPath)

      const credFilePath = path.join(stateDir, "daemon.token")
      expect(existsSync(credFilePath)).toBe(true)
      const rawCred = readFileSync(credFilePath, "utf8").trim()
      expect(rawCred.length).toBeGreaterThanOrEqual(32)
      expect(statSync(credFilePath).mode & 0o777).toBe(0o600)
      // Must never leak bearer credential in CLI stdout JSON
      expect(startRes.stdout).not.toContain(rawCred)

      // Idempotent second start
      const startAgain = await runSubstrateCli(
        ["daemon", "start", "--project-root", tmpDir, "--state-dir", stateDir, "--json"],
        { projectRoot: tmpDir },
      )
      expect(startAgain.exitCode).toBe(0)
      const againJson = JSON.parse(startAgain.stdout) as { alreadyRunning: boolean; pid: number }
      expect(againJson.alreadyRunning).toBe(true)
      expect(againJson.pid).toBe(started.pid)

      // Live status check
      const liveStatus = await runSubstrateCli(["daemon", "status", "--state-dir", stateDir, "--json"], { projectRoot: tmpDir })
      expect(liveStatus.exitCode).toBe(0)
      expect(liveStatus.stdout).not.toContain(rawCred)
      const liveJson = JSON.parse(liveStatus.stdout) as {
        running: boolean
        healthy: boolean
        pid: number
        port: number
        customSqliteLoaded?: boolean
      }
      expect(liveJson.running).toBe(true)
      expect(liveJson.healthy).toBe(true)
      expect(liveJson.pid).toBe(started.pid)
      expect(liveJson.port).toBe(started.port)
      if (process.platform === "darwin" && existsSync(HOMEBREW_SQLITE_DYLIB)) {
        expect(liveJson.customSqliteLoaded).toBe(true)
      }

      // Clean stop
      const stopRes = await runSubstrateCli(["daemon", "stop", "--state-dir", stateDir, "--json"], { projectRoot: tmpDir })
      expect(stopRes.exitCode).toBe(0)
      const stopJson = JSON.parse(stopRes.stdout) as { stopped: boolean; wasRunning: boolean; pid: number }
      expect(stopJson.stopped).toBe(true)
      expect(stopJson.wasRunning).toBe(true)
      expect(stopJson.pid).toBe(started.pid)
      expect(existsSync(path.join(stateDir, "daemon.json"))).toBe(false)
      expect(existsSync(socketPath)).toBe(false)
    } finally {
      // Defensive cleanup in case an assertion failed while daemon was running
      try {
        await runSubstrateCli(["daemon", "stop", "--state-dir", stateDir, "--json"], { projectRoot: tmpDir })
      } catch {}
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe("CTL5-01 Remediation: security, socket safety, heartbeat, MCP errors, WS cursor clamp & Codex v2", () => {
  test("9. refuses non-socket file at socketPath, enforces 1 MiB body cap (413), blocks nested private stores, and clamps future WS cursor", async () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "substrate-daemon-sec-"))
    const sqlitePath = path.join(tmpDir, ".session-archive", "index.sqlite")
    const regularFile = path.join(tmpDir, "do-not-delete.txt")
    writeFileSync(regularFile, "precious-user-data\n")

    await expect(
      startSubstrateDaemonServer({
        projectRoot: tmpDir,
        sqlitePath,
        port: 0,
        socketPath: regularFile,
        customSqlitePath: "/nonexistent/libsqlite3.dylib",
        loadTreeSitter: async () => null,
        loadAstGrep: async () => null,
      }),
    ).rejects.toThrow(ValidationError)
    expect(existsSync(regularFile)).toBe(true)
    expect(readFileSync(regularFile, "utf8")).toBe("precious-user-data\n")

    const server = await startSubstrateDaemonServer({
      projectRoot: tmpDir,
      sqlitePath,
      port: 0,
      pollIntervalMs: 500,
      customSqlitePath: "/nonexistent/libsqlite3.dylib",
      loadTreeSitter: async () => null,
      loadAstGrep: async () => null,
    })

    try {
      const authHeaders = {
        authorization: `Bearer ${server.bearerCredential}`,
        "content-type": "application/json",
      }

      // > 1 MiB request body -> 413 Payload Too Large
      const hugePayload = JSON.stringify({ hook_event_name: "PostToolUse", pad: "x".repeat(1_100_000) })
      const tooLarge = await fetch(`${server.baseUrl}/hooks/claude`, {
        method: "POST",
        headers: authHeaders,
        body: hugePayload,
      })
      expect(tooLarge.status).toBe(413)

      // Nested forbidden private-store paths -> 400
      const nestedWal = await fetch(`${server.baseUrl}/hooks/codex`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          method: "item/completed",
          params: { threadId: "thr_bad", privateStorePath: "/tmp/.codex/state_5.sqlite-wal" },
        }),
      })
      expect(nestedWal.status).toBe(400)

      const nestedSecrets = await fetch(`${server.baseUrl}/hooks/cursor`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          hook_event_name: "afterFileEdit",
          meta: [{ path: "/tmp/app/userdata/secrets" }],
        }),
      })
      expect(nestedSecrets.status).toBe(400)

      // Documented opaque transcript_path metadata is allowed (never read from disk)
      const okWithTranscript = await fetch(`${server.baseUrl}/hooks/claude`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          hook_event_name: "PostToolUse",
          session_id: "ses_opaque_meta",
          transcript_path: "/tmp/.claude/projects/sample/opaque.jsonl",
          tool_name: "Read",
        }),
      })
      expect(okWithTranscript.status).toBe(202)

      // WS future cursor (?cursor=9999) clamps lastSentSeq, reports real latestSequence, and delivers next live event
      const credParam = encodeURIComponent(server.bearerCredential)
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/events?token=${credParam}&cursor=9999`)
      const replayCompletePromise = new Promise<{ latestSequence: number; cursorReset?: boolean }>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("WS replay_complete timeout")), 2000)
        ws.addEventListener("message", (evt) => {
          const parsed = JSON.parse(String(evt.data)) as { type?: string; latestSequence?: number; cursorReset?: boolean }
          if (parsed.type === "replay_complete") {
            clearTimeout(timer)
            resolve({ latestSequence: parsed.latestSequence ?? -1, cursorReset: parsed.cursorReset })
          }
        })
      })
      const liveEventPromise = new Promise<{ sequence: number }>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("WS live event after future cursor timeout")), 2000)
        ws.addEventListener("message", (evt) => {
          const parsed = JSON.parse(String(evt.data)) as { type?: string; event?: { sequence: number } }
          if (parsed.type === "event" && parsed.event) {
            clearTimeout(timer)
            resolve(parsed.event)
          }
        })
      })

      const replayMeta = await replayCompletePromise
      expect(replayMeta.cursorReset).toBe(true)
      expect(replayMeta.latestSequence).toBeLessThan(9999)

      const livePost = await fetch(`${server.baseUrl}/hooks/claude`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ hook_event_name: "FileChanged", session_id: "ses_ws_clamp", file_path: "src/x.ts" }),
      })
      const liveSeq = ((await livePost.json()) as { sequence: number }).sequence
      const liveEvt = await liveEventPromise
      expect(liveEvt.sequence).toBe(liveSeq)
      expect(liveEvt.sequence).toBeLessThan(9999)
      ws.close()
    } finally {
      await server.stop()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("10. daemon-ctl refuses unsafe PIDs & unrelated recycled PIDs without signaling, never unlinks regular files, and rejects unauthenticated health spoofing", async () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "substrate-daemon-pid-"))
    const stateDir = path.join(tmpDir, "state")
    mkdirSync(stateDir, { recursive: true })
    const regularSocketStandin = path.join(tmpDir, "keep-me.txt")
    writeFileSync(regularSocketStandin, "keep-intact\n")

    // Spawn an unrelated live child process to simulate PID recycling
    const decoyProc = Bun.spawn(["sleep", "30"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" })
    const liveServer = await startSubstrateDaemonServer({
      projectRoot: tmpDir,
      sqlitePath: path.join(tmpDir, ".session-archive", "index.sqlite"),
      port: 0,
      customSqlitePath: "/nonexistent/libsqlite3.dylib",
      loadTreeSitter: async () => null,
      loadAstGrep: async () => null,
    })

    try {
      // 1) pid <= 1 refused without signaling, regular file at socketPath untouched
      for (const badPid of [1, 0, -5, process.pid]) {
        writeFileSync(
          path.join(stateDir, "daemon.json"),
          JSON.stringify({ pid: badPid, host: "127.0.0.1", port: 1, socketPath: regularSocketStandin, tokenFile: path.join(stateDir, "missing.tok") }),
        )
        const res = await stopDaemon({ stateDir })
        expect(res.wasRunning).toBe(false)
        expect(existsSync(regularSocketStandin)).toBe(true)
        expect(readFileSync(regularSocketStandin, "utf8")).toBe("keep-intact\n")
      }

      // 2) Unrelated live PID (recycled) -> cleaned as stale WITHOUT killing decoyProc
      writeFileSync(
        path.join(stateDir, "daemon.json"),
        JSON.stringify({
          pid: decoyProc.pid,
          host: "127.0.0.1",
          port: liveServer.port,
          socketPath: regularSocketStandin,
          tokenFile: path.join(stateDir, "wrong.tok"),
        }),
      )
      writeFileSync(path.join(stateDir, "wrong.tok"), "bad-1\n")

      // Status probe must NOT report healthy: true via unauthenticated /healthz when auth fails or pid mismatches
      const spoofedStatus = await getDaemonStatus({ stateDir })
      expect(spoofedStatus.healthy).toBe(false)

      const stopUnrelated = await stopDaemon({ stateDir })
      expect(stopUnrelated.wasRunning).toBe(false)
      expect(stopUnrelated.staleCleaned).toBe(true)
      expect(existsSync(path.join(stateDir, "daemon.json"))).toBe(false)
      expect(existsSync(regularSocketStandin)).toBe(true)
      // Verify decoyProc is still alive!
      expect(decoyProc.exitCode).toBeNull()
      expect(() => process.kill(decoyProc.pid, 0)).not.toThrow()
    } finally {
      try { decoyProc.kill("SIGKILL") } catch {}
      await liveServer.stop()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("11. writer lock heartbeat keeps live daemon lock fresh past staleMs, Codex v2 params.thread.id projects cleanly, and stop() is idempotent", async () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "substrate-daemon-hb-"))
    const sqlitePath = path.join(tmpDir, ".session-archive", "index.sqlite")
    const lockPath = writerLockPathForDb(sqlitePath)

    const worker = createDaemonEffectWorker({
      sqlitePath,
      projectRoot: tmpDir,
      pollIntervalMs: 15,
      lockOptions: { staleMs: 90 },
    })

    try {
      worker.start()
      await Bun.sleep(160)
      // Because heartbeat refreshed acquiredAt, a competing writer must STILL fail with WriterLockBusyError!
      expect(() => acquireWriterLock(lockPath, { staleMs: 90, timeoutMs: 35 })).toThrow(WriterLockBusyError)

      await worker.enqueueHookEvent("codex", {
        method: "thread/started",
        params: {
          thread: {
            id: "thr_codex_v2_99",
            cwd: tmpDir,
            createdAt: 1796360000,
            status: { type: "idle" },
          },
        },
      })
      await worker.drainAll(50)

      const ro = openReadOnlyIndexDatabase(sqlitePath)
      try {
        const row = ro
          .query("SELECT session_id, worktree_root FROM trajectory_session WHERE session_id = ?")
          .get("thr_codex_v2_99") as { session_id: string; worktree_root: string } | null
        expect(row?.session_id).toBe("thr_codex_v2_99")
        expect(row?.worktree_root).toBe(tmpDir)
      } finally {
        ro.close()
      }

      // NaN limit in since() safely defaults instead of returning 0
      expect(worker.eventLog.since(0, Number.NaN).length).toBeGreaterThan(0)

      // Concurrent stop() calls share cached stopPromise cleanly and reject subsequent writes
      await Promise.all([worker.stop(), worker.stop()])
      await expect(
        worker.enqueueCommand({ commandKind: "after.stop", effects: [] }),
      ).rejects.toThrow()
    } finally {
      await worker.stop()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("12. MCP propagates ValidationError field on trace/resolve, cosine guards dim mismatch & Infinity, and failing native analyzer preserves tier0_bun", async () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), "substrate-daemon-mcp-val-"))
    const indexDbPath = path.join(tmpDir, ".session-archive", "index.sqlite")
    try {
      const mcp = createDaemonMcpHandler({ projectRoot: tmpDir, indexDbPath })

      const badTrace = await mcp.handleRequest({
        jsonrpc: "2.0",
        id: 21,
        method: "tools/call",
        params: { name: "substrate_trace", arguments: { action: "package", sessionID: 12345 } },
      })
      expect(badTrace?.error?.code).toBe(-32602)
      expect((badTrace?.error?.data as { field?: string })?.field).toBe("sessionID")

      const badResolveBlob = await mcp.handleRequest({
        jsonrpc: "2.0",
        id: 22,
        method: "tools/call",
        params: { name: "substrate_resolve", arguments: { action: "blob", blob: 42 } },
      })
      expect(badResolveBlob?.error?.code).toBe(-32602)
      expect((badResolveBlob?.error?.data as { field?: string })?.field).toBe("blob")

      const badResolveStart = await mcp.handleRequest({
        jsonrpc: "2.0",
        id: 23,
        method: "tools/call",
        params: { name: "substrate_resolve", arguments: { action: "blob", blob: "blob:abc123", startLine: 0 } },
      })
      expect(badResolveStart?.error?.code).toBe(-32602)
      expect((badResolveStart?.error?.data as { field?: string })?.field).toBe("startLine")

      // Cosine similarity guards: mismatched lengths & non-finite values -> 0
      expect(cosineSimilarityFloat32(new Float32Array([1, 0]), new Float32Array([1, 0, 0]))).toBe(0)
      expect(cosineSimilarityFloat32(new Float32Array([Number.POSITIVE_INFINITY, 1]), new Float32Array([1, 1]))).toBe(0)
      expect(cosineSimilarityFloat32(new Float32Array([Number.NaN, 1]), new Float32Array([1, 1]))).toBe(0)

      // Failing native parse preserves tier0_bun metadata
      const failingNative = await createDaemonCodeAnalyzer({
        loadTreeSitter: async () => null,
        loadAstGrep: async () => ({
          name: "@ast-grep/napi",
          parse: () => {
            throw new Error("grammar failure")
          },
        }),
      })
      const analyzed = failingNative.analyzer.analyze("src/a.ts", "export const x = 1\n")
      expect(analyzed.tier).toBe("tier0_bun")
      expect(analyzed.analyzerId).toBe("tier0-bun-transpiler")
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
