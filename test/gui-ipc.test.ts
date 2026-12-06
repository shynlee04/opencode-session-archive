import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import type { Cleanup, IpcProvider, IpcSpec, MainContext } from "@opencode/plugin/gui/main"
import { Schema } from "effect"
import ts from "typescript"
import {
  formatActiveProjectStalenessHuman,
  formatConflictVerdictHuman,
  formatFreshnessPillHuman,
  formatReceiptBadgeHuman,
  formatReceiptHealthBadgeHuman,
} from "../src/core/index.ts"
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
    workstreams: Array<Record<string, unknown>>
    workflow_loops: Array<Record<string, unknown>>
    living_artifacts: Array<Record<string, unknown>>
    turn_anchors: Array<Record<string, unknown>>
    task_dispatches: Array<Record<string, unknown>>
    handoff_bundles: Array<Record<string, unknown>>
    receipt_badge: string
    receipt_health: Record<string, unknown> | null
    active_staleness: string
    active_count: number
    active_only: boolean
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
  getSetupReadiness(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<{
    ok: boolean
    daemonStatus: string
    projects_count: number
    project?: { project_id?: string } | null
    harnesses: Array<{ wired: boolean }>
    skills: { scope: string; installed: boolean; up_to_date: boolean; skills_count: number; skills: Array<{ name: string; installed: boolean }> } | null
    diagnostics?: Record<string, unknown> | null
  }>
  runImpactedTests(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<{ ok: boolean; actionKind: string; receipt?: { receipt_id?: string } | null }>
  stageHandoffPacket(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<{
    ok: boolean
    error?: string | null
    handoff_id?: string | null
    manifest_markdown: string | null
    bundle_path: string | null
    attachments: Array<{ sha256: string; fileUri: string; filename: string; mime: string; exists: boolean; supported: boolean }>
    successor_run_id?: string | null
  }>
  getOrientChip(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<{ ok: boolean; markdown?: string }>
  reassignWorkstream(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<{
    ok: boolean
    error?: string | null
    run_id?: string
    workstream_id?: string
    assignment_state?: string
    updated_loops?: number
  }>
  installSkills(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<{
    ok: boolean
    error?: string | null
    scope: string
    installed_count: number
    skills: Array<Record<string, unknown>>
  }>
  wireHarnesses(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<{
    ok: boolean
    error?: string | null
    updated_count: number
    targets: Array<Record<string, unknown>>
  }>
  getEcosystemDiagnostics(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<{
    ok: boolean
    error?: string | null
    healthy: boolean
    total_objects: number
    checks: Array<Record<string, unknown>>
    summary: string
    report: Record<string, unknown> | null
  }>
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
  test("DaemonIpc defines hivemind-substrate.daemon with all 13 methods using host-shared { Schema } from effect", () => {
    expect(DaemonIpc.kind).toBe("ipc")
    expect(DaemonIpc.id).toBe("hivemind-substrate.daemon")

    const methodNames = Object.keys(DaemonIpc.spec.methods).sort()
    expect(methodNames).toEqual([
      "evaluateAutoSplit",
      "getEcosystemDiagnostics",
      "getHub",
      "getOrientChip",
      "getSetupReadiness",
      "installSkills",
      "queryGraph",
      "reassignWorkstream",
      "runImpactedTests",
      "runStageAInit",
      "stageHandoffPacket",
      "startDaemon",
      "wireHarnesses",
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

  test("E45-01 sanitize.ts multi-lane ReceiptHealth and MultiFactorStaleness formatters map every outcome truthfully", () => {
    expect(formatReceiptHealthBadgeHuman({ status: "fail", outcome: "fail", dominantScope: "full_gate" })).toBe(
      "Failed (full_gate)",
    )
    expect(formatReceiptHealthBadgeHuman("FAIL")).toBe("Failed")
    expect(formatReceiptHealthBadgeHuman({ status: "timeout", outcome: "timeout", is_stale: 1 })).toBe("Timed out")
    expect(formatReceiptHealthBadgeHuman("TIMEOUT")).toBe("Timed out")
    expect(formatReceiptHealthBadgeHuman("TIMEOUT")).not.toBe("Outdated")
    expect(formatReceiptHealthBadgeHuman({ status: "cancelled", outcome: "cancelled" })).toBe("Cancelled")
    expect(
      formatReceiptHealthBadgeHuman({ status: "partial_pass", outcome: "pass", dominantScope: "targeted_test" }),
    ).toBe("Partial pass (targeted)")
    expect(formatReceiptHealthBadgeHuman("PARTIAL_TARGETED")).toBe("Partial pass (targeted)")
    expect(
      formatReceiptHealthBadgeHuman({ status: "stale", outcome: "pass", freshness: "stale_by_edit" }),
    ).toBe("Stale (new edits/commits)")
    expect(
      formatReceiptHealthBadgeHuman({ status: "stale", outcome: "pass", freshness: "stale_by_commit" }),
    ).toBe("Stale (new edits/commits)")
    expect(
      formatReceiptHealthBadgeHuman({ status: "pass", outcome: "pass", freshness: "current", gitHeadSha: "abcdef123456" }),
    ).toBe("Verified @ abcdef1")
    expect(formatReceiptHealthBadgeHuman(null)).toBe("No receipt")

    // Backward-compatible formatReceiptBadgeHuman never mislabels timeout as "Outdated"
    expect(formatReceiptBadgeHuman("STALE", "abcdef1")).toBe("Outdated")
    expect(formatReceiptBadgeHuman({ exit_code: 1, outcome: "timeout", is_stale: 0, git_head_sha: "abcdef1" })).toBe(
      "Timed out",
    )
    expect(formatReceiptBadgeHuman({ exit_code: 1, outcome: "cancelled", is_stale: 0, git_head_sha: "abcdef1" })).toBe(
      "Cancelled",
    )

    expect(formatFreshnessPillHuman("PRECEDENT_INVALIDATED")).toBe("Precedent invalidated")
    expect(formatConflictVerdictHuman("ARTIFACT_CODE_CONTRADICTION")).toBe(
      "Conflict: specification contradicts code",
    )
    expect(
      formatActiveProjectStalenessHuman({ verdict: "VALID", conflict: "NONE", activeEntityCount: 0 }),
    ).toBe("Up to date")
    expect(
      formatActiveProjectStalenessHuman({
        verdict: "PRECEDENT_INVALIDATED",
        conflict: "GATE_REGRESSION",
        activeEntityCount: 1,
      }),
    ).toBe("Precedent invalidated · Conflict: verification gate regression")
  })

  test("E45-01 active-only project staleness ignores finished behind runs and surfaces multi-lane receipt_health", async () => {
    const homeDir = makeTempHome()
    const projectId = "prj_active_only_1234"
    let includeActiveDriftRun = false

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === "/health") {
          return Response.json({ ok: true, pid: process.pid, version: "test", projects: 1, uptime_ms: 10 })
        }
        if (url.pathname === "/events") {
          return new Response(": connected\n\n", { status: 200, headers: { "content-type": "text/event-stream" } })
        }
        if (url.pathname === "/api/projects") {
          return Response.json({
            ok: true,
            projects: [
              {
                project_id: projectId,
                name: "active-only",
                canonical_root: "/tmp/active-only",
                default_branch: "main",
                head_sha: "1111111222222",
                active_runs_count: includeActiveDriftRun ? 1 : 0,
                material_dirty_count: 0,
                receipt_badge: "Timed out",
              },
            ],
          })
        }
        if (url.pathname === `/api/projects/${projectId}/hub`) {
          const runs = [
            {
              run_id: "run_finished_behind",
              status: "completed",
              staleness_verdict: "BEHIND_CLEAN",
              staleness: { verdict: "BEHIND_CLEAN", newerCommits: 8 },
            },
            ...(includeActiveDriftRun
              ? [
                  {
                    run_id: "run_active_invalidated",
                    status: "running",
                    staleness_verdict: "PRECEDENT_INVALIDATED",
                    staleness: { verdict: "PRECEDENT_INVALIDATED", newerCommits: 2 },
                  },
                ]
              : []),
          ]
          return Response.json({
            ok: true,
            project: { project_id: projectId, name: "active-only", default_branch: "main", last_head_sha: "1111111222222" },
            projects: [{ project_id: projectId, name: "active-only", canonical_root: "/tmp/active-only", default_branch: "main" }],
            worktrees: [],
            workstreams: [
              { workstream_id: "ws_done", status: "done", staleness_verdict: "BEHIND_CLEAN", conflict_state: "NONE" },
            ],
            work_units: [],
            workflow_loops: [{ workflow_loop_id: "loop_1", loop_kind: "tdd", exit_gate_status: "passed" }],
            living_artifacts: [
              {
                artifact_id: "art_old",
                lifecycle_status: "archived",
                staleness_verdict: "SUPERSEDED",
                conflict_state: "ARTIFACT_CODE_CONTRADICTION",
              },
            ],
            turn_anchors: [],
            task_dispatches: [],
            handoff_bundles: [],
            runs,
            foreign_run_links: [],
            commit_batches: [],
            deltas: [],
            material_deltas: [],
            noise_deltas: [],
            receipts: [
              {
                receipt_id: "rcpt_timeout_1234",
                project_id: projectId,
                command: "bun run prepublishOnly",
                exit_code: 124,
                outcome: "timeout",
                receipt_scope: "full_gate",
                git_head_sha: "1111111222222",
                dirty_tree_digest: "clean",
                covered_paths_sha256_json: "{}",
                duration_ms: 60000,
                output_excerpt: "Timed out",
                executed_at: 1700000000000,
                completed_at: 1700000000000,
                is_stale: 0,
              },
            ],
            latest_receipt: { receipt_id: "rcpt_timeout_1234", outcome: "timeout", exit_code: 124, is_stale: 0 },
            receipt_badge: "Outdated",
            closeout_gate: null,
            patterns: [],
            notes: [],
            modules: [],
            docs: [],
            setup: null,
          })
        }
        return new Response("Not found", { status: 404 })
      },
    })
    activeServers.push(server)
    writeDaemonFiles(homeDir, server.port!, "active-token")

    const fake = createFakeMainContext()
    const bridge = createDaemonMainBridge(fake.ctx, { homeDir, reconnectDelayMs: 30, maxReconnectDelayMs: 60 })
    const caller = { window: 1, signal: new AbortController().signal }
    try {
      await waitFor(() => bridge.getState().repoCount === 1)
      expect(bridge.getState().attentionCount).toBe(1)

      const cleanHub = await fake.getImpl().getHub({ projectId }, caller)
      expect(cleanHub.ok).toBe(true)
      expect(cleanHub.active_only).toBe(true)
      expect(cleanHub.active_count).toBe(0)
      expect(cleanHub.active_staleness).toBe("Up to date")
      expect(cleanHub.receipt_badge).toBe("Timed out")
      expect(cleanHub.receipt_health?.status).toBe("timeout")
      expect(cleanHub.workflow_loops.length).toBe(1)
      expect(cleanHub.living_artifacts.length).toBe(1)

      includeActiveDriftRun = true
      const activeHub = await fake.getImpl().getHub({ projectId }, caller)
      expect(activeHub.active_count).toBe(1)
      expect(activeHub.active_staleness).toBe("Precedent invalidated")
    } finally {
      bridge.dispose()
    }
  })

  test("E45-01 stageHandoffPacket preserves raw-Markdown MANIFEST.md and filters missing/unsupported attachments while keeping valid file:// URIs", async () => {
    const homeDir = makeTempHome()
    const projectId = "prj_handoff_1234"
    const attDir = path.join(homeDir, "attachments")
    mkdirSync(attDir, { recursive: true })

    const pngPath = path.join(attDir, "my screen shot.png")
    const pdfPath = path.join(attDir, "spec.pdf")
    const txtPath = path.join(attDir, "notes.txt")
    const zipPath = path.join(attDir, "bundle.zip")
    const missingPath = path.join(attDir, "gc-deleted.png")
    writeFileSync(pngPath, "PNGDATA", "utf8")
    writeFileSync(pdfPath, "%PDF-1.4", "utf8")
    writeFileSync(txtPath, "plain notes", "utf8")
    writeFileSync(zipPath, "PKZIP", "utf8")

    const rawManifest = [
      "# Handoff Manifest (demo @ main)",
      "Contains raw tokens: PageRank, [GOD FILE], AST estimate, FRESH, SLICE, STALE, ses_raw123",
      `- my screen shot.png (image/png) -> \`${pngPath}\``,
      `- spec.pdf (application/pdf) -> \`${pdfPath}\``,
      `- notes.txt (text/plain) -> \`${txtPath}\``,
      `- bundle.zip (application/zip) -> \`${zipPath}\``,
      `- gc-deleted.png (image/png) -> \`${missingPath}\``,
    ].join("\n")
    const manifestPath = path.join(homeDir, "MANIFEST.md")
    writeFileSync(manifestPath, rawManifest, "utf8")

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === "/health") {
          return Response.json({ ok: true, pid: process.pid, version: "test", projects: 1, uptime_ms: 10 })
        }
        if (url.pathname === "/events") {
          return new Response(": connected\n\n", { status: 200, headers: { "content-type": "text/event-stream" } })
        }
        if (url.pathname === "/api/projects") {
          return Response.json({ ok: true, projects: [{ project_id: projectId }] })
        }
        if (url.pathname === `/api/projects/${projectId}/handoffs/stage`) {
          return Response.json({
            ok: true,
            project_id: projectId,
            handoff_id: "hb_123456789012",
            handoff_bundle: { handoff_id: "hb_123456789012", manifest_path: manifestPath },
            manifest_path: manifestPath,
            attachments: [
              { sha256: "aaa111", originalName: "my screen shot.png", durablePath: pngPath, mimeType: "image/png" },
              { sha256: "bbb222", originalName: "spec.pdf", durablePath: pdfPath, mimeType: "application/pdf" },
              { sha256: "ccc333", originalName: "notes.txt", durablePath: txtPath, mimeType: "text/plain" },
              { sha256: "ddd444", originalName: "bundle.zip", durablePath: zipPath, mimeType: "application/zip" },
              { sha256: "eee555", originalName: "gc-deleted.png", durablePath: missingPath, mimeType: "image/png" },
            ],
          })
        }
        return new Response("Not found", { status: 404 })
      },
    })
    activeServers.push(server)
    writeDaemonFiles(homeDir, server.port!, "handoff-token")

    const fake = createFakeMainContext()
    const bridge = createDaemonMainBridge(fake.ctx, { homeDir, reconnectDelayMs: 30, maxReconnectDelayMs: 60 })
    const caller = { window: 1, signal: new AbortController().signal }
    try {
      const res = await fake.getImpl().stageHandoffPacket(
        {
          projectId,
          workstreamId: "ws_1",
          stageFrom: "implement",
          stageTo: "verify",
          triggerSignal: "STAGE_TRANSITION",
          draftText: "Verify attachment filter",
        },
        caller,
      )
      expect(res.ok).toBe(true)
      expect(res.handoff_id).toBe("hb_123456789012")
      expect(res.bundle_path).toBe(manifestPath)
      // Raw Markdown MUST be preserved verbatim without sanitizeHumanText() stripping
      expect(res.manifest_markdown).toBe(rawManifest)
      expect(res.manifest_markdown).toContain("PageRank")
      expect(res.manifest_markdown).toContain("[GOD FILE]")
      expect(res.manifest_markdown).toContain("ses_raw123")
      expect(res.manifest_markdown).toContain(missingPath)
      expect(res.manifest_markdown).toContain(zipPath)

      expect(res.attachments.length).toBe(5)
      const byName = new Map(res.attachments.map((a) => [a.filename, a]))
      expect(byName.get("my screen shot.png")?.exists).toBe(true)
      expect(byName.get("my screen shot.png")?.supported).toBe(true)
      expect(byName.get("my screen shot.png")?.fileUri).toContain("file://")
      expect(byName.get("my screen shot.png")?.fileUri).toContain("my%20screen%20shot.png")
      expect(byName.get("spec.pdf")?.exists).toBe(true)
      expect(byName.get("spec.pdf")?.supported).toBe(true)
      expect(byName.get("notes.txt")?.exists).toBe(true)
      expect(byName.get("notes.txt")?.supported).toBe(true)
      expect(byName.get("bundle.zip")?.exists).toBe(true)
      expect(byName.get("bundle.zip")?.supported).toBe(false)
      expect(byName.get("gc-deleted.png")?.exists).toBe(false)
      expect(byName.get("gc-deleted.png")?.supported).toBe(true)

      const attachable = res.attachments.filter((a) => a.exists && a.supported)
      expect(attachable.map((a) => a.filename)).toEqual(["my screen shot.png", "spec.pdf", "notes.txt"])
    } finally {
      bridge.dispose()
    }
  })

  test("E45-01 executes reassignWorkstream, installSkills, wireHarnesses, getEcosystemDiagnostics, and setup skills readiness", async () => {
    const homeDir = makeTempHome()
    const fakeUserHome = makeTempHome()
    const projectRoot = path.join(homeDir, "repo-project")
    const projectId = "prj_ops_12345678"

    for (const skill of [
      "hivemind-workflow-init",
      "hivemind-project-init",
      "hivemind-breakdown-and-spec",
      "hivemind-loop-and-memory",
    ]) {
      const skillDir = path.join(projectRoot, ".agents", "skills", skill)
      mkdirSync(skillDir, { recursive: true })
      writeFileSync(path.join(skillDir, "SKILL.md"), `# ${skill}\n`, "utf8")
    }

    const cliInvocations: Array<{ cmd: string; args: readonly string[] }> = []
    const reassignBodies: Array<Record<string, unknown>> = []
    let opsPort = 0

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req): Promise<Response> {
        const url = new URL(req.url)
        if (url.pathname === "/health") {
          return Response.json({ ok: true, pid: process.pid, version: "test", projects: 1, uptime_ms: 10 })
        }
        if (url.pathname === "/events") {
          return new Response(": connected\n\n", { status: 200, headers: { "content-type": "text/event-stream" } })
        }
        if (url.pathname === "/api/setup") {
          return Response.json({
            ok: true,
            daemon: { ok: true, pid: process.pid, host: "127.0.0.1", port: opsPort },
            projects_count: 1,
            harnesses: [{ harness: "opencode", config_path: "/tmp/opencode.json", exists: true, wired: true }],
            acp_registry: { available: true, entry_count: 1, quarantined_count: 0, v1_verified_count: 1, entries: [] },
          })
        }
        if (url.pathname === "/api/projects") {
          return Response.json({
            ok: true,
            projects: [{ project_id: projectId, name: "repo-project", canonical_root: projectRoot }],
          })
        }
        if (url.pathname === `/api/projects/${projectId}/workstreams/reassign`) {
          const body = (await req.json()) as Record<string, unknown>
          reassignBodies.push(body)
          return Response.json({
            ok: true,
            project_id: projectId,
            run_id: body.run_id,
            workstream_id: body.workstream_id,
            canonical_namespace: "repo-project/ws-target/implement#01",
            assignment_state: "confirmed",
            updated_loops: 2,
            updated_commits: 1,
            updated_receipts: 1,
          })
        }
        return new Response("Not found", { status: 404 })
      },
    })
    activeServers.push(server)
    opsPort = server.port!
    writeDaemonFiles(homeDir, opsPort, "ops-token")

    const fake = createFakeMainContext()
    const bridge = createDaemonMainBridge(fake.ctx, {
      homeDir,
      reconnectDelayMs: 30,
      maxReconnectDelayMs: 60,
      deps: {
        os: { homedir: () => fakeUserHome },
        env: { HIVEMIND_BIN: "/opt/bin/hivemind", PATH: "/usr/bin:/bin" },
        fs: {
          existsSync: (p) => (p === "/opt/bin/hivemind" ? true : existsSync(p)),
          readFileSync: (p, enc) => readFileSync(p, enc),
          statSync: (p) => (p === "/opt/bin/hivemind" ? { isFile: () => true } : { isFile: () => existsSync(p) }),
        },
        childProcess: {
          spawn: () => ({ unref() {} }),
          execFile(cmd: string, args: readonly string[], _opts: unknown, cb: (err: Error | null, stdout: string, stderr: string) => void) {
            cliInvocations.push({ cmd, args })
            if (args[0] === "setup-skills") {
              cb(
                null,
                JSON.stringify({
                  ok: true,
                  scope: args.includes("--project") ? "project" : "global",
                  skills: [
                    { name: "hivemind-workflow-init", action: "installed", installed: true, up_to_date: true },
                    { name: "hivemind-project-init", action: "installed", installed: true, up_to_date: true },
                    { name: "hivemind-breakdown-and-spec", action: "installed", installed: true, up_to_date: true },
                    { name: "hivemind-loop-and-memory", action: "installed", installed: true, up_to_date: true },
                  ],
                }),
                "",
              )
              return
            }
            if (args[0] === "setup") {
              cb(
                null,
                JSON.stringify({
                  ok: true,
                  targets: [
                    { harness: "gemini", kind: "mcp", action: "updated", exists: true, up_to_date: true },
                    { harness: "cursor", kind: "hooks", action: "unchanged", exists: true, up_to_date: true },
                  ],
                }),
                "",
              )
              return
            }
            if (args[0] === "doctor") {
              // Simulate non-zero strict exit code with valid JSON diagnostics payload
              cb(
                new Error("Command failed with exit code 1"),
                JSON.stringify({
                  ok: false,
                  checked_objects: 25,
                  registry_violations: [],
                  runtime_violations: [{ law: "EQL-2", severity: "error", code: "EMPTY_TUNNEL", message: "No tunnels yet" }],
                  warnings: [],
                  summary: "25 objects checked; 1 runtime violation",
                }),
                "",
              )
              return
            }
            cb(new Error(`Unexpected command ${args.join(" ")}`), "", "")
          },
        } as DaemonMainBridgeDeps["childProcess"],
      },
    })
    const caller = { window: 1, signal: new AbortController().signal }
    try {
      const setup = await fake.getImpl().getSetupReadiness({ projectId }, caller)
      expect(setup.ok).toBe(true)
      expect(setup.skills?.scope).toBe("project")
      expect(setup.skills?.installed).toBe(true)
      expect(setup.skills?.skills_count).toBe(4)

      const reassign = await fake.getImpl().reassignWorkstream(
        { projectId, runId: "run_ambig_1", targetWorkstreamId: "ws_target_1" },
        caller,
      )
      expect(reassign.ok).toBe(true)
      expect(reassign.workstream_id).toBe("ws_target_1")
      expect(reassign.assignment_state).toBe("confirmed")
      expect(reassign.updated_loops).toBe(2)
      expect(reassignBodies[0]).toEqual({ run_id: "run_ambig_1", workstream_id: "ws_target_1" })

      const skillsRes = await fake.getImpl().installSkills({ scope: "project", projectId }, caller)
      expect(skillsRes.ok).toBe(true)
      expect(skillsRes.scope).toBe("project")
      expect(skillsRes.installed_count).toBe(4)

      const wireRes = await fake.getImpl().wireHarnesses({ scope: "global" }, caller)
      expect(wireRes.ok).toBe(true)
      expect(wireRes.updated_count).toBe(1)
      expect(wireRes.targets.length).toBe(2)

      const diagRes = await fake.getImpl().getEcosystemDiagnostics({ projectId, strict: true }, caller)
      expect(diagRes.ok).toBe(true)
      expect(diagRes.healthy).toBe(false)
      expect(diagRes.total_objects).toBe(25)
      expect(diagRes.checks.length).toBe(1)
      expect(diagRes.summary).toBe("25 objects checked; 1 runtime violation")

      expect(cliInvocations.map((c) => c.args[0])).toEqual(["setup-skills", "setup", "doctor"])
      expect(cliInvocations[0]!.args).toContain(projectRoot)
    } finally {
      bridge.dispose()
    }
  })
})
