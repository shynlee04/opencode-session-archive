import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import type { Cleanup, IpcProvider, IpcSpec, MainContext } from "@opencode/plugin/gui/main"
import { Schema } from "effect"
import ts from "typescript"
import {
  DaemonIpc,
  createDaemonMainBridge,
  type DaemonBridgeState,
  type DaemonMainBridgeDeps,
  type HubUpdatedEvent,
} from "../src/surfaces/gui-bridge.ts"
import { checkBoundaries, countLoc, extractModuleReferences } from "./boundaries.test.ts"

interface TestBridgeImpl {
  state(window: number): DaemonBridgeState
  getHub(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<{
    ok: boolean
    daemonStatus: string
    projects: Array<Record<string, unknown>>
    project?: { project_id?: string } | null
  }>
  queryGraph(
    input: unknown,
    caller: { window: number; signal: AbortSignal },
  ): Promise<{
    ok: boolean
    nodes: unknown[]
    ftsHits: Array<{ entityId: string; rank: number }>
    tableCounts: { totalRows: number }
  }>
  runStageAInit(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<{ ok: boolean; project_id?: string }>
  evaluateAutoSplit(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<{ ok: boolean; verdict: string; activeSignals: string[] }>
  startDaemon(input: undefined, caller: { window: number; signal: AbortSignal }): Promise<{ ok: boolean; status: string; port: number | null; pid: number | null; error?: string | null }>
  getSetupReadiness(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<{ ok: boolean; daemonStatus: string; projects_count: number; project?: { project_id?: string } | null; harnesses: Array<{ wired: boolean }> }>
  runImpactedTests(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<{ ok: boolean; actionKind: string; receipt?: { receipt_id?: string } | null }>
  stageHandoffPacket(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<{ ok: boolean; successor_run_id?: string | null }>
  getOrientChip(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<{ ok: boolean; markdown?: string }>
}

const REPO_ROOT = path.resolve(import.meta.dir, "..")
const tempHomes: string[] = []
const activeServers: Array<{ stop(closeActiveConnections?: boolean): void }> = []

function makeTempHome(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "hm-gui-ipc-"))
  mkdirSync(dir, { recursive: true })
  tempHomes.push(dir)
  return dir
}

function writeDaemonFiles(homeDir: string, port: number, token: string, pid = process.pid): void {
  const tokenPath = path.join(homeDir, "token")
  writeFileSync(tokenPath, `${token}\n`, "utf8")
  writeFileSync(
    path.join(homeDir, "daemon.json"),
    JSON.stringify({
      pid,
      host: "127.0.0.1",
      port,
      token_file: tokenPath,
      version: "0.2.0-test",
      started_at: Date.now(),
    }),
    "utf8",
  )
}

interface FakeMainHarness {
  readonly ctx: MainContext
  readonly cleanups: Array<Cleanup>
  readonly events: HubUpdatedEvent[]
  readonly stateChanges: DaemonBridgeState[]
  getImpl(): TestBridgeImpl
  isDisposed(): boolean
}

function createFakeMainContext(): FakeMainHarness {
  const cleanups: Array<Cleanup> = []
  const events: HubUpdatedEvent[] = []
  const stateChanges: DaemonBridgeState[] = []
  let capturedImpl: TestBridgeImpl | null = null
  let disposed = false

  const ctx = {
    id: "hivemind-substrate",
    onCleanup(fn: Cleanup) {
      cleanups.push(fn)
    },
    provide(token: unknown, impl: TestBridgeImpl): IpcProvider<IpcSpec> {
      expect(token).toBe(DaemonIpc)
      capturedImpl = impl
      return {
        changed() {
          if (!disposed) {
            stateChanges.push(impl.state(1))
          }
        },
        emit(name: string, data: unknown) {
          if (!disposed && name === "hubUpdated") {
            events.push(data as HubUpdatedEvent)
          }
        },
        dispose() {
          disposed = true
        },
      }
    },
  } as unknown as MainContext

  return {
    ctx,
    cleanups,
    events,
    stateChanges,
    getImpl() {
      if (!capturedImpl) throw new Error("DaemonIpc was not provided")
      return capturedImpl
    },
    isDisposed() {
      return disposed
    },
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await Bun.sleep(15)
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`)
}

afterEach(() => {
  while (activeServers.length > 0) {
    activeServers.pop()?.stop(true)
  }
  while (tempHomes.length > 0) {
    const dir = tempHomes.pop()!
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true })
  }
})

describe("E33-01: GUI IPC Contract, Build Isolation & Electron main(ctx) Bridge", () => {
  test("DaemonIpc defines hivemind-substrate.daemon with all 9 methods using host-shared { Schema } from effect", () => {
    expect(DaemonIpc.kind).toBe("ipc")
    expect(DaemonIpc.id).toBe("hivemind-substrate.daemon")

    const methodNames = Object.keys(DaemonIpc.spec.methods).sort()
    expect(methodNames).toEqual([
      "evaluateAutoSplit",
      "getHub",
      "getOrientChip",
      "getSetupReadiness",
      "queryGraph",
      "runImpactedTests",
      "runStageAInit",
      "stageHandoffPacket",
      "startDaemon",
    ])

    const stateCodec = DaemonIpc.spec.state
    const decodedState = Schema.decodeUnknownSync(stateCodec)({
      status: "running",
      repoCount: 2,
      runningCount: 1,
      attentionCount: 0,
      daemonPort: 41234,
      lastError: null,
      updatedAt: 1700000000000,
    }) as DaemonBridgeState
    expect(decodedState.status).toBe("running")
    expect(decodedState.daemonPort).toBe(41234)
    expect(() =>
      Schema.decodeUnknownSync(stateCodec)({
        status: "bogus",
        repoCount: 0,
        runningCount: 0,
        attentionCount: 0,
        daemonPort: null,
        lastError: null,
        updatedAt: 0,
      }),
    ).toThrow()

    const eventCodec = DaemonIpc.spec.events.hubUpdated
    const decodedEvent = Schema.decodeUnknownSync(eventCodec)({
      projectId: "prj_demo_12345678",
      kind: "receipt",
      ts: 1700000000001,
    }) as HubUpdatedEvent
    expect(decodedEvent.kind).toBe("receipt")

    // Verify getHub and getSetupReadiness accept optional/string/object/undefined inputs
    const refCodec = DaemonIpc.spec.methods.getSetupReadiness.input
    expect(Schema.decodeUnknownSync(refCodec)(undefined)).toBeUndefined()
    expect(Schema.decodeUnknownSync(refCodec)(null)).toBeNull()
    expect(Schema.decodeUnknownSync(refCodec)("prj_abc")).toBe("prj_abc")
    expect(Schema.decodeUnknownSync(refCodec)({ projectId: "prj_abc" })).toEqual({ projectId: "prj_abc" })
    expect(Schema.decodeUnknownSync(refCodec)({})).toEqual({})
  })

  test("ipc-contract.ts, launcher.ts, main-bridge.ts, and gui-bridge.ts enforce zero effect/* subpaths, zero top-level node:*, zero dynamic import(), zero any/casts", () => {
    const contractRel = "src/surfaces/lib/gui/ipc-contract.ts"
    const launcherRel = "src/surfaces/lib/gui/launcher.ts"
    const mappersRel = "src/surfaces/lib/gui/response-mappers.ts"
    const bridgeRel = "src/surfaces/lib/gui/main-bridge.ts"
    const entryRel = "src/surfaces/gui-bridge.ts"
    const filesToCheck = [contractRel, launcherRel, mappersRel, bridgeRel, entryRel].map((relPath) => ({
      relPath,
      content: readFileSync(path.join(REPO_ROOT, relPath), "utf8"),
    }))

    expect(countLoc(filesToCheck.find((f) => f.relPath === bridgeRel)!.content)).toBeLessThan(800)

    for (const { relPath, content } of filesToCheck) {
      expect(countLoc(content)).toBeLessThan(1000)
      const refs = extractModuleReferences(relPath, content)
      expect(refs.some((r) => r.specifier.startsWith("effect/"))).toBe(false)
      expect(refs.some((r) => r.kind === "dynamic-import")).toBe(false)
      expect(refs.some((r) => r.kind === "import" && r.specifier.startsWith("node:"))).toBe(false)
      expect(refs.some((r) => r.specifier === "bun:sqlite" || r.specifier.startsWith("@opentui/"))).toBe(false)

      // Zero TypeScript `any` keywords or `as` type assertions
      const sf = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
      let hasAny = false
      let hasAsCast = false
      const visit = (node: ts.Node) => {
        if (node.kind === ts.SyntaxKind.AnyKeyword) hasAny = true
        if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) hasAsCast = true
        ts.forEachChild(node, visit)
      }
      visit(sf)
      expect(hasAny).toBe(false)
      expect(hasAsCast).toBe(false)
    }

    // Verify all require("node:*") calls in main-bridge.ts occur strictly inside function bodies (never top-level)
    const bridgeSrc = filesToCheck.find((f) => f.relPath === bridgeRel)!.content
    const bridgeSf = ts.createSourceFile(bridgeRel, bridgeSrc, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    const lazyNodeSpecs: string[] = []
    const walkRequires = (node: ts.Node, inFn: boolean) => {
      const nextInFn = inFn || ts.isFunctionLike(node)
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "require" &&
        node.arguments[0] &&
        ts.isStringLiteralLike(node.arguments[0]) &&
        node.arguments[0].text.startsWith("node:")
      ) {
        expect(inFn).toBe(true)
        lazyNodeSpecs.push(node.arguments[0].text)
      }
      ts.forEachChild(node, (child) => walkRequires(child, nextInFn))
    }
    walkRequires(bridgeSf, false)
    expect(lazyNodeSpecs.sort()).toEqual(["node:child_process", "node:fs", "node:os", "node:path"])

    expect(checkBoundaries(filesToCheck)).toEqual([])
  })

  test("SSE stream connects with Bearer auth, fans out hubUpdated events, and recovers from 401 + port rotation", async () => {
    const homeDir = makeTempHome()
    let sseMode: "live" | "401" = "live"
    let server1SseController: ReadableStreamDefaultController<Uint8Array> | null = null
    const encoder = new TextEncoder()

    const server1 = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === "/health") {
          return Response.json({ ok: true, pid: process.pid, version: "test", projects: 1, uptime_ms: 10 })
        }
        if (req.headers.get("authorization") !== "Bearer token-one") {
          return Response.json({ ok: false, error: { code: "UNAUTHORIZED" } }, { status: 401 })
        }
        if (url.pathname === "/api/projects") {
          return Response.json({
            ok: true,
            projects: [{ project_id: "prj_alpha_12345678", active_runs_count: 2, material_dirty_count: 1, init_stage: "B_enriched", receipt_badge: "Verified @ abc1234" }],
          })
        }
        if (url.pathname === "/events") {
          if (sseMode === "401") {
            return Response.json({ ok: false, error: { code: "UNAUTHORIZED" } }, { status: 401 })
          }
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              server1SseController = controller
              controller.enqueue(encoder.encode(": connected\n\n"))
            },
          })
          return new Response(stream, {
            status: 200,
            headers: { "content-type": "text/event-stream; charset=utf-8" },
          })
        }
        return new Response("Not found", { status: 404 })
      },
    })
    activeServers.push(server1)

    let server2AuthSeen = ""
    let server2SseController: ReadableStreamDefaultController<Uint8Array> | null = null
    const server2 = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === "/health") {
          return Response.json({ ok: true, pid: process.pid, version: "test", projects: 1, uptime_ms: 5 })
        }
        server2AuthSeen = req.headers.get("authorization") ?? ""
        if (server2AuthSeen !== "Bearer token-two") {
          return Response.json({ ok: false }, { status: 401 })
        }
        if (url.pathname === "/api/projects") {
          return Response.json({
            ok: true,
            projects: [{ project_id: "prj_alpha_12345678", active_runs_count: 3, material_dirty_count: 0, init_stage: "B_enriched", receipt_badge: "Verified @ def5678" }],
          })
        }
        if (url.pathname === "/events") {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              server2SseController = controller
              controller.enqueue(encoder.encode(": connected\n\n"))
            },
          })
          return new Response(stream, {
            status: 200,
            headers: { "content-type": "text/event-stream; charset=utf-8" },
          })
        }
        return new Response("Not found", { status: 404 })
      },
    })
    activeServers.push(server2)

    const port1 = server1.port!
    const port2 = server2.port!
    writeDaemonFiles(homeDir, port1, "token-one")
    const fake = createFakeMainContext()
    const bridge = createDaemonMainBridge(fake.ctx, {
      homeDir,
      reconnectDelayMs: 30,
      maxReconnectDelayMs: 80,
    })

    await waitFor(() => bridge.getState().status === "running" && server1SseController !== null)
    expect(bridge.getState().daemonPort).toBe(port1)
    await waitFor(() => bridge.getState().repoCount === 1 && bridge.getState().runningCount === 2)

    server1SseController!.enqueue(
      encoder.encode('id: 1\nevent: hubUpdated\ndata: {"projectId":"prj_alpha_12345678","kind":"receipt"}\n\n'),
    )
    await waitFor(() => fake.events.length >= 1)
    expect(fake.events[0]?.projectId).toBe("prj_alpha_12345678")
    expect(fake.events[0]?.kind).toBe("receipt")

    // Simulate daemon restart with 401 + ephemeral port rotation + rotated token
    sseMode = "401"
    writeDaemonFiles(homeDir, port2, "token-two")
    server1SseController!.close()

    await waitFor(() => bridge.getState().daemonPort === port2 && server2SseController !== null)
    expect(server2AuthSeen).toBe("Bearer token-two")

    server2SseController!.enqueue(
      encoder.encode('id: 2\nevent: hubUpdated\ndata: {"projectId":"prj_alpha_12345678","kind":"handoff"}\n\n'),
    )
    await waitFor(() => fake.events.some((ev) => ev.kind === "handoff"))

    // Cleanup completes synchronously / well within <= 3 s and does NOT kill the daemon
    const t0 = performance.now()
    for (const fn of [...fake.cleanups].reverse()) {
      await fn()
    }
    const elapsedMs = performance.now() - t0
    expect(elapsedMs).toBeLessThan(3000)
    expect(fake.isDisposed()).toBe(true)

    // Verify server2 (standing in for background daemon) is still alive after cleanup
    const stillAlive = await fetch(`http://127.0.0.1:${port2}/health`)
    expect(stillAlive.status).toBe(200)
  })

  test("executes all 9 IPC methods against loopback daemon API and handles offline + startDaemon recovery", async () => {
    const homeDir = makeTempHome()
    const requestsSeen: string[] = []
    const projectId = "prj_demo_12345678"

    let daemonPort = 0
    const daemonServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req): Promise<Response> {
        const url = new URL(req.url)
        requestsSeen.push(`${req.method} ${url.pathname}${url.search}`)
        if (url.pathname === "/health") {
          return Response.json({ ok: true, pid: process.pid, version: "test", projects: 1, uptime_ms: 42 })
        }
        if (req.headers.get("authorization") !== "Bearer demo-token") {
          return Response.json({ ok: false }, { status: 401 })
        }
        if (url.pathname === "/events") {
          return new Response(": connected\n\n", {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          })
        }
        if (url.pathname === "/api/setup") {
          return Response.json({
            ok: true,
            daemon: { ok: true, pid: process.pid, host: "127.0.0.1", port: daemonPort },
            projects_count: 1,
            harnesses: [{ harness: "opencode", config_path: "/tmp/opencode.json", exists: true, wired: true }],
            acp_registry: { available: true, entry_count: 2, quarantined_count: 0, v1_verified_count: 2, entries: [] },
          })
        }
        if (url.pathname === "/api/projects") {
          return Response.json({
            ok: true,
            projects: [
              {
                project_id: projectId,
                name: "demo",
                canonical_root: "/tmp/demo",
                default_branch: "main",
                head_sha: "abcdef123456",
                active_runs_count: 1,
                material_dirty_count: 2,
                noise_dirty_count: 1,
                init_stage: "B_enriched",
                latest_receipt: { receipt_id: "rcpt_123456789012", outcome: "pass" },
                receipt_badge: "Verified @ abcdef12",
              },
            ],
          })
        }
        if (url.pathname === `/api/projects/${projectId}/hub`) {
          return Response.json({
            ok: true,
            project: { project_id: projectId, name: "demo", default_branch: "main", last_head_sha: "abcdef123456" },
            projects: [{ project_id: projectId, name: "demo", canonical_root: "/tmp/demo", default_branch: "main", last_head_sha: "abcdef123456", init_stage: "B_enriched" }],
            worktrees: [],
            work_units: [],
            runs: [],
            foreign_run_links: [],
            commit_batches: [],
            deltas: [],
            material_deltas: [],
            noise_deltas: [],
            receipts: [],
            latest_receipt: null,
            receipt_badge: "No receipt",
            closeout_gate: null,
            patterns: [],
            notes: [],
            modules: [],
            docs: [],
            setup: null,
          })
        }
        if (url.pathname === `/api/projects/${projectId}/graph`) {
          return Response.json({
            exists: true,
            nodes: [{ id: "wu_1", kind: "work_unit", projectId, title: "Demo", summary: "active", paths: ["src/a.ts"] }],
            edges: [],
            ftsHits: [
              {
                entityId: "wu_1",
                entityKind: "work_unit",
                projectId,
                title: "Demo",
                body: "active work unit",
                paths: "src/a.ts",
                score: -2.75,
              },
            ],
            tableCounts: { exists: true, totalRows: 1, tables: { work_unit: 1 } },
          })
        }
        if (url.pathname === "/api/projects/bootstrap/init") {
          const body = (await req.json()) as { repo_path?: string }
          return Response.json({
            ok: true,
            project_id: projectId,
            canonical_root: body.repo_path,
            name: "demo",
            head_sha: "abcdef123456",
            init_stage: "A_deterministic",
            worktrees: 1,
            commits_indexed: 5,
            modules: 2,
            cochange_edges: 3,
            repo_docs: 1,
            deltas: 0,
          })
        }
        if (url.pathname === `/api/projects/${projectId}/autosplit`) {
          return Response.json({
            verdict: "strong_split",
            activeSignals: ["WINDOW_FATIGUE"],
            signals: [
              { kind: "STALE_RESUMPTION", active: false, severity: "none", reason: "ok" },
              { kind: "WINDOW_FATIGUE", active: true, severity: "hard", reason: "80% of active model context limit" },
              { kind: "TOPIC_SWITCH", active: false, severity: "none", reason: "ok" },
              { kind: "MULTI_SLICE_SPLIT", active: false, severity: "none", reason: "ok" },
            ],
            tokenRatio: 0.8,
            reasons: ["80% of active model context limit"],
            gitContinuityPacket: { markdown: "# Continuity" },
            afkPacket: { markdown: "# Handoff" },
            packet: { markdown: "# Continuity" },
          })
        }
        if (url.pathname === `/api/projects/${projectId}/run`) {
          return Response.json({
            ok: true,
            actionKind: "test",
            receipt: { receipt_id: "rcpt_123456789012", outcome: "pass" },
            stale_invalidated: 0,
            synthesized_pattern_id: null,
            closeout_gate: { passed: true },
          })
        }
        if (url.pathname === `/api/projects/${projectId}/handoff`) {
          return Response.json({
            ok: true,
            project_id: projectId,
            packet: { markdown: "# Handoff Packet", targetHarnessId: "devin" },
            successor_run_id: "run_devin_123456789012",
            supersedes_run_id: "run_opencode_123456789012",
          })
        }
        if (url.pathname === `/api/projects/${projectId}/orient`) {
          return Response.json({
            ok: true,
            project_id: projectId,
            repo: "demo",
            branch: "main",
            head_sha: "abcdef123456",
            receipt: "Verified @ abcdef12",
            active_work_units: [{ id: "wu_1", title: "Build bridge" }],
            active_patterns: [],
          })
        }
        return new Response("Not found", { status: 404 })
      },
    })
    activeServers.push(daemonServer)
    daemonPort = daemonServer.port!

    const spawnCalls: Array<{ cmd: string; args: readonly string[]; detached?: boolean; homeEnv?: string; pathEnv?: string; unrefCalled: boolean }> = []
    const customBin = path.join(homeDir, "bin", "hivemind")
    const deps: DaemonMainBridgeDeps = {
      env: { HIVEMIND_BIN: customBin, PATH: "/usr/bin:/bin" },
      fs: {
        existsSync(targetPath) {
          if (targetPath === customBin) return true
          return existsSync(targetPath)
        },
        readFileSync(targetPath, enc) {
          return readFileSync(targetPath, enc)
        },
      },
      childProcess: {
        spawn(cmd, args, opts) {
          const rec = {
            cmd,
            args,
            detached: opts.detached,
            homeEnv: opts.env?.HIVEMIND_HOME,
            pathEnv: opts.env?.PATH,
            unrefCalled: false,
          }
          spawnCalls.push(rec)
          writeDaemonFiles(homeDir, daemonPort, "demo-token")
          return {
            unref() {
              rec.unrefCalled = true
            },
          }
        },
      },
    }

    const fake = createFakeMainContext()
    const bridge = createDaemonMainBridge(fake.ctx, {
      homeDir,
      reconnectDelayMs: 50,
      startTimeoutMs: 2000,
      deps,
    })
    const impl = fake.getImpl()
    const caller = { window: 1, signal: new AbortController().signal }

    // 1. Offline checks before daemon.json exists
    const offlineHub = await impl.getHub(undefined, caller)
    expect(offlineHub.ok).toBe(false)
    expect(offlineHub.daemonStatus).toBe("stopped")

    const offlineSetup = await impl.getSetupReadiness(undefined, caller)
    expect(offlineSetup.ok).toBe(false)
    expect(offlineSetup.daemonStatus).toBe("stopped")

    // Pure fallback works even when daemon is offline
    const offlineSplit = await impl.evaluateAutoSplit({ goal: "Check split", newerCommits: 6 }, caller)
    expect(offlineSplit.ok).toBe(true)
    expect(offlineSplit.verdict).toBe("suggest_split")
    expect(offlineSplit.activeSignals).toEqual(["STALE_RESUMPTION"])

    // 2. startDaemon spawns detached CLI and waits for /health
    const started = await impl.startDaemon(undefined, caller)
    expect(started).toEqual({
      ok: true,
      status: "running",
      port: daemonPort,
      pid: process.pid,
    })
    expect(spawnCalls.length).toBe(1)
    expect(spawnCalls[0]!.cmd).toBe(customBin)
    expect(spawnCalls[0]!.args).toEqual(["daemon", "start", "--home", homeDir])
    expect(spawnCalls[0]!.detached).toBe(true)
    expect(spawnCalls[0]!.unrefCalled).toBe(true)
    expect(spawnCalls[0]!.homeEnv).toBe(homeDir)
    expect(spawnCalls[0]!.pathEnv).toContain("/opt/homebrew/bin")

    // 3. Remaining 8 methods online
    const hub = await impl.getHub({ projectId }, caller)
    expect(hub.ok).toBe(true)
    expect(hub.project?.project_id).toBe(projectId)
    expect(hub.projects.length).toBe(1)
    expect(hub.projects[0]?.active_runs_count).toBe(1)
    expect(hub.projects[0]?.receipt_badge).toBe("Verified @ abcdef12")
    expect(hub.projects[0]?.latest_receipt).toEqual({ receipt_id: "rcpt_123456789012", outcome: "pass" })
    expect(hub.projects[0]?.head_sha).toBe("abcdef123456")
    expect(hub.projects[0]?.last_head_sha).toBe("abcdef123456")

    const graph = await impl.queryGraph({ projectId, query: "Demo", depth: 2 }, caller)
    expect(graph.ok).toBe(true)
    expect(graph.nodes.length).toBe(1)
    expect(graph.ftsHits.length).toBe(1)
    expect(graph.ftsHits[0]?.rank).toBe(-2.75)
    expect(graph.tableCounts.totalRows).toBe(1)

    const init = await impl.runStageAInit({ repoPath: "/tmp/demo", portable: false }, caller)
    expect(init.ok).toBe(true)
    expect(init.project_id).toBe(projectId)

    const split = await impl.evaluateAutoSplit(
      { projectId, goal: "Continue", liveTokens: 160000, activeModelContextLimit: 200000 },
      caller,
    )
    expect(split.ok).toBe(true)
    expect(split.verdict).toBe("strong_split")

    const setup = await impl.getSetupReadiness({ projectId }, caller)
    expect(setup.ok).toBe(true)
    expect(setup.projects_count).toBe(1)
    expect(setup.project?.project_id).toBe(projectId)
    expect(setup.harnesses[0]?.wired).toBe(true)

    const testsRes = await impl.runImpactedTests({ projectId, command: "bun test", paths: ["src/core/index.ts"] }, caller)
    expect(testsRes.ok).toBe(true)
    expect(testsRes.actionKind).toBe("test")
    expect(testsRes.receipt?.receipt_id).toBe("rcpt_123456789012")

    const handoff = await impl.stageHandoffPacket(
      { projectId, workUnitId: "wu_1", targetHarness: "devin", createSuccessorRun: true },
      caller,
    )
    expect(handoff.ok).toBe(true)
    expect(handoff.successor_run_id).toBe("run_devin_123456789012")

    const orient = await impl.getOrientChip({ projectId, paths: ["src/core/index.ts"] }, caller)
    expect(orient.ok).toBe(true)
    expect(orient.markdown).toContain("Orient: demo (main @ abcdef123456)")
    expect(orient.markdown).toContain("Build bridge")

    expect(requestsSeen.some((r) => r.startsWith(`POST /api/projects/${projectId}/run`))).toBe(true)
    expect(requestsSeen.some((r) => r.startsWith(`POST /api/projects/${projectId}/handoff`))).toBe(true)
    expect(requestsSeen.some((r) => r.startsWith(`GET /api/projects/${projectId}/orient`))).toBe(true)

    bridge.dispose()
  })

  test("startDaemon eliminates CWD hijack, honors HIVEMIND_BIN & launchd minimal PATH with bun+realpath script execution, and fast-fails on exit 127", async () => {
    const electronExecPath = "/Applications/OpenCode.app/Contents/MacOS/OpenCode"
    const fakeUserHome = makeTempHome()
    const bunBinPath = path.join(fakeUserHome, ".bun", "bin", "bun")
    const hivemindBinPath = path.join(fakeUserHome, ".bun", "bin", "hivemind")
    const realCliScript = "/opt/hivemind/src/cli/index.ts"
    const envBinPath = "/custom/opt/hivemind-cli"

    const healthServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        if (new URL(req.url).pathname === "/health") {
          return Response.json({ ok: true, pid: process.pid, version: "test", projects: 0, uptime_ms: 1 })
        }
        return new Response("Not found", { status: 404 })
      },
    })
    activeServers.push(healthServer)
    const port = healthServer.port!

    const runScenario = async (opts: {
      readonly envBin?: string
      readonly hasBunBin: boolean
      readonly hasHivemindBin: boolean
      readonly hivemindRealPath?: string
      readonly spawnCommand?: readonly string[]
    }) => {
      const homeDir = makeTempHome()
      const calls: Array<{ cmd: string; args: readonly string[]; pathEnv: string | undefined }> = []
      const fake = createFakeMainContext()
      const bridge = createDaemonMainBridge(fake.ctx, {
        homeDir,
        startTimeoutMs: 1500,
        ...(opts.spawnCommand ? { spawnCommand: opts.spawnCommand } : {}),
        deps: {
          versions: { electron: "35.0.0", node: "22.0.0" },
          execPath: electronExecPath,
          env: {
            PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
            ...(opts.envBin ? { HIVEMIND_BIN: opts.envBin } : {}),
          },
          os: { homedir: () => fakeUserHome },
          fs: {
            existsSync(targetPath) {
              if (opts.envBin && targetPath === opts.envBin) return true
              if (targetPath === bunBinPath) return opts.hasBunBin
              if (targetPath === hivemindBinPath) return opts.hasHivemindBin
              if (targetPath.startsWith(homeDir)) return existsSync(targetPath)
              return false
            },
            readFileSync(targetPath, enc) {
              return readFileSync(targetPath, enc)
            },
            realpathSync(targetPath) {
              if (opts.hivemindRealPath && (targetPath === hivemindBinPath || targetPath === opts.envBin)) {
                return opts.hivemindRealPath
              }
              return targetPath
            },
          },
          childProcess: {
            spawn(cmd, args, spawnOpts) {
              calls.push({ cmd, args, pathEnv: spawnOpts.env?.PATH })
              writeDaemonFiles(homeDir, port, "electron-launchd-token")
              return { unref() {} }
            },
          },
        },
      })
      const caller = { window: 1, signal: new AbortController().signal }
      const res = await fake.getImpl().startDaemon(undefined, caller)
      bridge.dispose()
      expect(res.ok).toBe(true)
      expect(calls.length).toBe(1)
      expect(calls[0]!.cmd).not.toBe(electronExecPath)
      // NEVER hijacks <cwd>/src/cli/index.ts
      expect(calls[0]!.args).not.toContain(path.resolve(REPO_ROOT, "src", "cli", "index.ts"))
      // Always merges augmented launchd-safe PATH
      expect(calls[0]!.pathEnv).toContain(path.join(fakeUserHome, ".bun", "bin"))
      expect(calls[0]!.pathEnv).toContain("/opt/homebrew/bin")
      expect(calls[0]!.pathEnv).toContain("/usr/bin")
      return { homeDir, call: calls[0]! }
    }

    // Precedence 1: Explicit options.spawnCommand overrides HIVEMIND_BIN and system bins
    const c0 = await runScenario({
      spawnCommand: ["/usr/local/bin/custom-runner", "start-now"],
      envBin: envBinPath,
      hasBunBin: true,
      hasHivemindBin: true,
    })
    expect(c0.call.cmd).toBe("/usr/local/bin/custom-runner")
    expect(c0.call.args).toEqual(["start-now"])

    // Precedence 2: HIVEMIND_BIN pointing to native binary
    const c1 = await runScenario({
      envBin: envBinPath,
      hasBunBin: true,
      hasHivemindBin: true,
    })
    expect(c1.call.cmd).toBe(envBinPath)
    expect(c1.call.args).toEqual(["daemon", "start", "--home", c1.homeDir])

    // Precedence 3 (launchd minimal PATH): ~/.bun/bin/hivemind symlink -> .ts script + ~/.bun/bin/bun present -> spawns bun directly!
    const c2 = await runScenario({
      hasBunBin: true,
      hasHivemindBin: true,
      hivemindRealPath: realCliScript,
    })
    expect(c2.call.cmd).toBe(bunBinPath)
    expect(c2.call.args).toEqual(["run", realCliScript, "daemon", "start", "--home", c2.homeDir])

    // Precedence 3b: ~/.bun/bin/hivemind present, no bun binary -> invokes hivemind directly with augmented PATH
    const c3 = await runScenario({
      hasBunBin: false,
      hasHivemindBin: true,
    })
    expect(c3.call.cmd).toBe(hivemindBinPath)
    expect(c3.call.args).toEqual(["daemon", "start", "--home", c3.homeDir])

    // Precedence 4: fallback to "hivemind" (never CWD!)
    const c4 = await runScenario({
      hasBunBin: false,
      hasHivemindBin: false,
    })
    expect(c4.call.cmd).toBe("hivemind")
    expect(c4.call.args).toEqual(["daemon", "start", "--home", c4.homeDir])

    // Regression B1: compiled-Bun binary (/Users/MAC/.opencode/bin/opencode) sets process.versions.bun
    // and MUST NEVER be mistaken for `bun`; symlink `bun -> opencode` is also rejected; directories named
    // `hivemind` or `bun` MUST NOT match when statSync().isFile() is false!
    const compiledOpencodePath = "/Users/MAC/.opencode/bin/opencode"
    const dirShadowHivemind = "/opt/shadow-dir/hivemind"
    const dirShadowBun = "/opt/shadow-dir/bun"
    const runBunCheck = async (opts: {
      readonly execPath: string
      readonly execRealPath?: string
      readonly extraPathPrefix?: string
      readonly envBin?: string
    }) => {
      const homeDir = makeTempHome()
      const calls: Array<{ cmd: string; args: readonly string[] }> = []
      const fake = createFakeMainContext()
      const bridge = createDaemonMainBridge(fake.ctx, {
        homeDir,
        startTimeoutMs: 1500,
        deps: {
          versions: { bun: "1.3.11", node: "22.0.0" },
          execPath: opts.execPath,
          env: {
            PATH: opts.extraPathPrefix ? `${opts.extraPathPrefix}:/usr/bin:/bin` : "/usr/bin:/bin",
            ...(opts.envBin ? { HIVEMIND_BIN: opts.envBin } : {}),
          },
          os: { homedir: () => fakeUserHome },
          fs: {
            existsSync(targetPath) {
              if (targetPath === opts.execPath) return true
              if (targetPath === dirShadowHivemind || targetPath === dirShadowBun) return true
              if (targetPath === bunBinPath || targetPath === hivemindBinPath) return true
              if (targetPath.startsWith(homeDir)) return existsSync(targetPath)
              return false
            },
            statSync(targetPath) {
              if (targetPath === dirShadowHivemind || targetPath === dirShadowBun) {
                return { isFile: () => false }
              }
              if (targetPath === opts.execPath || targetPath === bunBinPath || targetPath === hivemindBinPath) {
                return { isFile: () => true }
              }
              throw new Error(`ENOENT: ${targetPath}`)
            },
            readFileSync(targetPath, enc) {
              return readFileSync(targetPath, enc)
            },
            realpathSync(targetPath) {
              if (targetPath === hivemindBinPath) return realCliScript
              if (opts.execRealPath && targetPath === opts.execPath) return opts.execRealPath
              return targetPath
            },
          },
          childProcess: {
            spawn(cmd, args) {
              calls.push({ cmd, args })
              writeDaemonFiles(homeDir, port, "compiled-bun-token")
              return { unref() {} }
            },
          },
        },
      })
      const res = await fake.getImpl().startDaemon(undefined, { window: 1, signal: new AbortController().signal })
      bridge.dispose()
      expect(res.ok).toBe(true)
      expect(calls.length).toBe(1)
      return { homeDir, call: calls[0]! }
    }

    const compiledCase = await runBunCheck({ execPath: compiledOpencodePath })
    expect(compiledCase.call.cmd).toBe(bunBinPath)
    expect(compiledCase.call.cmd).not.toBe(compiledOpencodePath)
    expect(compiledCase.call.args).toEqual(["run", realCliScript, "daemon", "start", "--home", compiledCase.homeDir])

    const symlinkToOpencodeCase = await runBunCheck({
      execPath: "/tmp/misleading/bun",
      execRealPath: compiledOpencodePath,
    })
    expect(symlinkToOpencodeCase.call.cmd).toBe(bunBinPath)

    const dirEnvBinCase = await runBunCheck({
      execPath: compiledOpencodePath,
      envBin: dirShadowHivemind,
      extraPathPrefix: "/opt/shadow-dir",
    })
    expect(dirEnvBinCase.call.cmd).toBe(bunBinPath)
    expect(dirEnvBinCase.call.cmd).not.toBe(dirShadowHivemind)
    expect(dirEnvBinCase.call.cmd).not.toBe(dirShadowBun)
    expect(dirEnvBinCase.call.args).toEqual(["run", realCliScript, "daemon", "start", "--home", dirEnvBinCase.homeDir])

    // Fast-fail on child exit 127 (must not hang for 5,000 ms)
    const crashHome = makeTempHome()
    const fakeCrash = createFakeMainContext()
    const crashBridge = createDaemonMainBridge(fakeCrash.ctx, {
      homeDir: crashHome,
      startTimeoutMs: 5000,
      deps: {
        env: { PATH: "/usr/bin:/bin" },
        os: { homedir: () => fakeUserHome },
        fs: {
          existsSync: () => false,
          readFileSync: (p, e) => readFileSync(p, e),
        },
        childProcess: {
          spawn() {
            let exitHandler: ((code: number | null, signal: string | null) => void) | undefined
            setTimeout(() => exitHandler?.(127, null), 10)
            return {
              unref() {},
              on(ev: string, listener: (...args: any[]) => void) {
                if (ev === "exit") exitHandler = listener
              },
            }
          },
        },
      },
    })
    const tStart = performance.now()
    const crashRes = await fakeCrash.getImpl().startDaemon(undefined, { window: 1, signal: new AbortController().signal })
    const elapsedCrashMs = performance.now() - tStart
    crashBridge.dispose()
    expect(crashRes.ok).toBe(false)
    expect(crashRes.status).toBe("error")
    expect(crashRes.error).toContain("127")
    expect(elapsedCrashMs).toBeLessThan(1000)
  })

  test("refreshCounts treats optional Stage B (A_deterministic) as clean attentionCount=0 and flags dirty, Outdated, or Failed", async () => {
    const homeDir = makeTempHome()
    let mode: "clean_stage_a" | "mixed" = "clean_stage_a"
    const stageServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === "/health") {
          return Response.json({ ok: true, pid: process.pid, version: "test", projects: 4, uptime_ms: 10 })
        }
        if (url.pathname === "/api/projects") {
          if (mode === "clean_stage_a") {
            return Response.json({
              ok: true,
              projects: [
                { project_id: "prj_clean_stage_a", active_runs_count: 1, material_dirty_count: 0, init_stage: "A_deterministic", receipt_badge: "No receipt" },
              ],
            })
          }
          return Response.json({
            ok: true,
            projects: [
              { project_id: "prj_clean_stage_a", active_runs_count: 1, material_dirty_count: 0, init_stage: "A_deterministic", receipt_badge: "No receipt" },
              { project_id: "prj_dirty", active_runs_count: 0, material_dirty_count: 2, init_stage: "B_enriched", receipt_badge: "Verified @ abc1234" },
              { project_id: "prj_outdated", active_runs_count: 0, material_dirty_count: 0, init_stage: "A_deterministic", receipt_badge: "Outdated" },
              { project_id: "prj_failed", active_runs_count: 0, material_dirty_count: 0, init_stage: "B_enriched", receipt_badge: "Failed" },
            ],
          })
        }
        if (url.pathname === "/events") {
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(new TextEncoder().encode(": connected\n\n"))
              },
            }),
            { status: 200, headers: { "content-type": "text/event-stream" } },
          )
        }
        return new Response("Not found", { status: 404 })
      },
    })
    activeServers.push(stageServer)
    writeDaemonFiles(homeDir, stageServer.port!, "stage-token")

    const fake1 = createFakeMainContext()
    const bridge1 = createDaemonMainBridge(fake1.ctx, { homeDir, reconnectDelayMs: 30, maxReconnectDelayMs: 60 })
    try {
      await waitFor(() => bridge1.getState().repoCount === 1)
      expect(bridge1.getState().attentionCount).toBe(0)
    } finally {
      bridge1.dispose()
    }

    mode = "mixed"
    const fake2 = createFakeMainContext()
    const bridge2 = createDaemonMainBridge(fake2.ctx, { homeDir, reconnectDelayMs: 30, maxReconnectDelayMs: 60 })
    try {
      await waitFor(() => bridge2.getState().repoCount === 4)
      expect(bridge2.getState().runningCount).toBe(1)
      // Only prj_dirty, prj_outdated, prj_failed count toward attention (NOT prj_clean_stage_a!)
      expect(bridge2.getState().attentionCount).toBe(3)
    } finally {
      bridge2.dispose()
    }
  })
})
