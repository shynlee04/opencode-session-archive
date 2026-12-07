import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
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
    worktrees: Array<Record<string, unknown>>
    material_deltas: Array<Record<string, unknown>>
    patterns: Array<Record<string, unknown>>
    active_staleness: {
      verdict: string
      reason: string
      newer_commits: number
      freshness_pill: string
      affected_run_ids: string[]
    }
    receipt_health: Record<string, unknown> | null
    active_count: number
    closeout_gate: Record<string, unknown> | null
    setup: Record<string, unknown> | null
  }>
  getSessionTrajectory(
    input: unknown,
    caller: { window: number; signal: AbortSignal },
  ): Promise<{
    ok: boolean
    daemonStatus: string
    state: string
    error?: string | null
    project_id: string
    session_id: string
    trajectory: {
      runId: string
      title: string
      harness: string
      turns: Array<{ turnId: string; turnSeq: number }>
      relatedRuns: Array<{ runId: string; edgeKind: string }>
      foreignBridge?: { foreignHarness: string } | null
    } | null
    pulse: { repoName: string; verificationLabel: string } | null
    recent_sessions: Array<{ runId: string; title: string }>
    canvas: { anchorId: string; nodes: unknown[]; edges: unknown[] } | null
  }>
  getRecentHumanSessions(
    input: unknown,
    caller: { window: number; signal: AbortSignal },
  ): Promise<{
    ok: boolean
    daemonStatus: string
    project_id: string
    sessions: Array<{ runId: string; title: string; stage: string; branch: string | null }>
    total: number
  }>
  prefetchModels(
    input: unknown,
    caller: { window: number; signal: AbortSignal },
  ): Promise<{
    ok: boolean
    error?: string | null
    prefetch_ok: boolean
    cached: boolean
    active_model: string
    onnx_available: boolean
    requeued: number
    embedded: number
    with_vec: number
    total_chunks: number
  }>
  runStageAInit(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<{ ok: boolean; project_id?: string }>
  startDaemon(input: undefined, caller: { window: number; signal: AbortSignal }): Promise<{ ok: boolean; status: string; port: number | null; pid: number | null; error?: string | null }>
  getSetupReadiness(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<{
    ok: boolean
    daemonStatus: string
    projects_count: number
    project?: { project_id?: string } | null
    harnesses: Array<{ harness: string; config_path: string; installed: boolean; wired: boolean; scope?: "global" | "project" }>
    installed_harnesses: Array<{ harness: string; config_path: string; installed: boolean; wired: boolean; scope?: "global" | "project" }>
    uninstalled_harnesses: Array<{ harness: string; config_path: string; installed: boolean; wired: boolean; scope?: "global" | "project" }>
    embedder: { active_model: string; with_vec: number; total_chunks: number; onnx_available: boolean } | null
    skills: { scope: string; installed: boolean; up_to_date: boolean; skills_count: number; skills: Array<{ name: string; installed: boolean }> } | null
    diagnostics?: Record<string, unknown> | null
  }>
  runImpactedTests(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<{ ok: boolean; actionKind: string; error?: string | null; receipt?: { receipt_id?: string } | null }>
  stageHandoffPacket(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<{
    ok: boolean
    error?: string | null
    handoff_id?: string | null
    manifest_markdown: string | null
    bundle_path: string | null
    attachments: Array<{ sha256: string; fileUri: string; filename: string; mime: string; exists: boolean; supported: boolean }>
    successor_run_id?: string | null
  }>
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
  test("DaemonIpc defines hivemind-substrate.daemon with exact 13 live Rev 2 methods using host-shared { Schema } from effect (zero queryGraph/evaluateAutoSplit/getOrientChip)", () => {
    expect(DaemonIpc.kind).toBe("ipc")
    expect(DaemonIpc.id).toBe("hivemind-substrate.daemon")

    const methodNames = Object.keys(DaemonIpc.spec.methods).sort()
    expect(methodNames).toEqual([
      "getEcosystemDiagnostics",
      "getHub",
      "getRecentHumanSessions",
      "getSessionTrajectory",
      "getSetupReadiness",
      "installSkills",
      "prefetchModels",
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

  test("executes all live Rev 2 daemon IPC methods (getHub slim, getSessionTrajectory active/blank, getRecentHumanSessions, prefetchModels, setup, run, handoff, init, startDaemon) and omits x-hivemind-session-id on read-only getSessionTrajectory", async () => {
    const homeDir = makeTempHome()
    const requestsSeen: string[] = []
    const sessionHeadersSeen: string[] = []
    const projectId = "prj_demo_12345678"

    let daemonPort = 0
    const daemonServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req): Promise<Response> {
        const url = new URL(req.url)
        requestsSeen.push(`${req.method} ${url.pathname}${url.search}`)
        const sidHeader = req.headers.get("x-hivemind-session-id")
        if (sidHeader) sessionHeadersSeen.push(sidHeader)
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
            harnesses: [
              { harness: "opencode", config_path: "/tmp/opencode.json", exists: true, installed: true, wired: true },
              { harness: "devin", config_path: "/tmp/devin.json", exists: false, installed: false, wired: false },
            ],
            installed_harnesses: [
              { harness: "opencode", config_path: "/tmp/opencode.json", exists: true, installed: true, wired: true },
            ],
            uninstalled_harnesses: [
              { harness: "devin", config_path: "/tmp/devin.json", exists: false, installed: false, wired: false },
            ],
            embedder: { active_model: "fallback:local-dense-384", with_vec: 12, total_chunks: 12, onnx_available: false },
            acp_registry: { available: true, entry_count: 2, quarantined_count: 0, v1_verified_count: 2, entries: [] },
          })
        }
        if (url.pathname === "/api/models/prefetch") {
          return Response.json({
            ok: true,
            prefetch_ok: true,
            cached: false,
            active_model: "onnx:all-MiniLM-L6-v2-int8",
            onnx_available: true,
            requeued: 12,
            embedded: 12,
            with_vec: 12,
            total_chunks: 12,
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
            projects: [{ project_id: projectId, name: "demo", canonical_root: "/tmp/demo", default_branch: "main", last_head_sha: "abcdef123456", init_stage: "B_enriched" }],
            project: { project_id: projectId, name: "demo", default_branch: "main", last_head_sha: "abcdef123456" },
            worktrees: [],
            material_deltas: [],
            patterns: [],
            active_staleness: {
              verdict: "VALID",
              reason: "Current",
              newer_commits: 0,
              freshness_pill: "Up to date",
              affected_run_ids: [],
            },
            receipt_health: null,
            active_count: 1,
            closeout_gate: null,
            setup: null,
          })
        }
        if (url.pathname === `/api/projects/${projectId}/sessions/ses_live_1/trajectory`) {
          return Response.json({
            ok: true,
            state: "active",
            project_id: projectId,
            session_id: "ses_live_1",
            trajectory: {
              projectId,
              sessionId: "ses_live_1",
              runId: "run_opencode_live1",
              opencodeSessionId: "ses_live_1",
              workstreamId: "ws_1",
              workstreamTitle: "Trajectory Engine",
              assignmentState: "confirmed",
              candidateWorkstreamIds: [],
              title: "Implement trajectory canvas",
              harness: "antigravity",
              modelRef: "gemini-4-neon",
              branch: "main",
              headSha: "abcdef123456",
              shortSha: "abcdef1",
              status: "running",
              statusLabel: "Running",
              statusTone: "ok",
              startedAt: 1700000000000,
              endedAt: null,
              durationMs: 12000,
              turns: [
                {
                  turnId: "turn_1",
                  runId: "run_opencode_live1",
                  turnSeq: 1,
                  startedAt: 1700000000000,
                  endedAt: 1700000005000,
                  durationMs: 5000,
                  pivotKind: "initial",
                  intentClass: "slice_implementation",
                  promptHeadline: "Build 1:Trajectory",
                  inputPrompt: "Build 1:Trajectory\nwith mention chips",
                  assistantOutcomeSummary: "Implemented trajectory tab",
                  agentLabel: "executor",
                  harness: "antigravity",
                  loopKind: "tdd",
                  loopStatus: "passed",
                  loops: [],
                  subagents: [],
                  commits: [],
                  touchedFiles: ["src/surfaces/gui.tsx"],
                  counts: { commits: 0, files: 1, subagents: 0 },
                },
              ],
              relatedRuns: [
                {
                  runId: "run_agy_rel1",
                  opencodeSessionId: null,
                  title: "Antigravity edit on gui.tsx",
                  harness: "antigravity",
                  modelRef: "gemini-4-neon",
                  branch: "main",
                  headSha: "abcdef123456",
                  status: "completed",
                  edgeKind: "edited_same_files",
                  edgeLabel: "edited same files",
                  sharedTargets: ["src/surfaces/gui.tsx"],
                  startedAt: 1699999000000,
                  endedAt: 1699999500000,
                  durationMs: 500000,
                  summary: "Adjusted layout styles",
                },
              ],
              touchedFiles: ["src/surfaces/gui.tsx"],
              commits: [],
              totalSubagents: 0,
              foreignBridge: {
                hostRunId: "run_opencode_live1",
                foreignRunId: "run_agy_foreign1",
                foreignHarness: "antigravity",
                bridgeKind: "steward_binding",
              },
            },
            pulse: {
              repoName: "demo",
              branch: "main",
              headSha: "abcdef123456",
              shortSha: "abcdef1",
              verificationLabel: "Verified @ abcdef1",
              verificationTone: "ok",
              materialDirtyCount: 0,
              activeRunCount: 1,
            },
            recent_sessions: [],
            canvas: { anchorId: "session:run_opencode_live1", width: 560, height: 200, nodes: [], edges: [] },
          })
        }
        if (url.pathname === `/api/projects/${projectId}/sessions/ses_blank_new/trajectory`) {
          return Response.json({
            ok: true,
            state: "blank",
            project_id: projectId,
            session_id: "ses_blank_new",
            trajectory: null,
            pulse: {
              repoName: "demo",
              branch: "main",
              headSha: "abcdef123456",
              shortSha: "abcdef1",
              verificationLabel: "No receipt",
              verificationTone: "neutral",
              materialDirtyCount: 0,
              activeRunCount: 0,
            },
            recent_sessions: [
              {
                runId: "run_prev_1",
                sessionId: "ses_prev_1",
                opencodeSessionId: "ses_prev_1",
                title: "Refactor auth guard",
                harness: "opencode",
                modelRef: "gemini-4-neon",
                branch: "main",
                headSha: "abcdef123456",
                moduleScope: "src/core",
                stage: "verify",
                workstreamId: "ws_1",
                workstreamTitle: "Auth",
                tickets: ["E46-05"],
                verificationStatus: "Verified @ abcdef1",
                verificationTone: "ok",
                status: "completed",
                startedAt: 1700000000000,
                endedAt: 1700000060000,
                durationMs: 60000,
                turnCount: 3,
                subagentCount: 1,
                commitCount: 2,
                summary: "Auth guard hardened",
                touchedFiles: ["src/core/index.ts"],
              },
            ],
            canvas: { anchorId: "repo:root", width: 560, height: 200, nodes: [], edges: [] },
          })
        }
        if (url.pathname === `/api/projects/${projectId}/sessions/recent`) {
          return Response.json({
            ok: true,
            project_id: projectId,
            sessions: [
              {
                runId: "run_prev_1",
                sessionId: "ses_prev_1",
                opencodeSessionId: "ses_prev_1",
                title: "Refactor auth guard",
                harness: "opencode",
                modelRef: "gemini-4-neon",
                branch: "main",
                headSha: "abcdef123456",
                moduleScope: "src/core",
                stage: "verify",
                workstreamId: "ws_1",
                workstreamTitle: "Auth",
                tickets: ["E46-05"],
                verificationStatus: "Verified @ abcdef1",
                verificationTone: "ok",
                status: "completed",
                startedAt: 1700000000000,
                endedAt: 1700000060000,
                durationMs: 60000,
                turnCount: 3,
                subagentCount: 1,
                commitCount: 2,
                summary: "Auth guard hardened",
                touchedFiles: ["src/core/index.ts"],
              },
            ],
            total: 1,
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

    const offlineTraj = await impl.getSessionTrajectory({ sessionId: "ses_live_1", directory: "/tmp/demo" }, caller)
    expect(offlineTraj.ok).toBe(false)
    expect(offlineTraj.state).toBe("offline")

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

    // 3. Slim getHub, active & blank getSessionTrajectory, getRecentHumanSessions, prefetchModels, setup, init, run, handoff
    const hub = await impl.getHub({ projectId }, caller)
    expect(hub.ok).toBe(true)
    expect(hub.project?.project_id).toBe(projectId)
    expect(hub.projects.length).toBe(1)
    expect(hub.active_staleness.freshness_pill).toBe("Up to date")
    expect(hub.active_count).toBe(1)

    // Wait for initial SSE + refreshCounts to settle before asserting explicit-projectId short-circuit
    await waitFor(() => bridge.getState().repoCount === 1)
    await Bun.sleep(40)
    const projectsCallsBeforeTraj = requestsSeen.filter((r) => r === "GET /api/projects").length
    const activeTraj = await impl.getSessionTrajectory({ projectId, sessionId: "ses_live_1", directory: "/tmp/demo" }, caller)
    expect(activeTraj.ok).toBe(true)
    expect(activeTraj.state).toBe("active")
    expect(activeTraj.trajectory?.runId).toBe("run_opencode_live1")
    expect(activeTraj.trajectory?.foreignBridge?.foreignHarness).toBe("antigravity")
    expect(activeTraj.trajectory?.turns.length).toBe(1)
    expect(activeTraj.trajectory?.relatedRuns[0]?.edgeKind).toBe("edited_same_files")
    expect(sessionHeadersSeen).toEqual([])
    expect(requestsSeen.filter((r) => r === "GET /api/projects").length).toBe(projectsCallsBeforeTraj)

    const blankTraj = await impl.getSessionTrajectory({ projectId, sessionId: "ses_blank_new", directory: "/tmp/demo" }, caller)
    expect(blankTraj.ok).toBe(true)
    expect(blankTraj.state).toBe("blank")
    expect(blankTraj.trajectory).toBeNull()
    expect(blankTraj.pulse?.repoName).toBe("demo")
    expect(blankTraj.recent_sessions.length).toBe(1)
    expect(sessionHeadersSeen).toEqual([])

    const recentRes = await impl.getRecentHumanSessions(
      { projectId, directory: "/tmp/demo", query: "auth", branch: "main", stage: "verify", limit: 10 },
      caller,
    )
    expect(recentRes.ok).toBe(true)
    expect(recentRes.total).toBe(1)
    expect(recentRes.sessions[0]?.title).toBe("Refactor auth guard")
    expect(requestsSeen.filter((r) => r === "GET /api/projects").length).toBe(projectsCallsBeforeTraj)

    const prefetchRes = await impl.prefetchModels({}, caller)
    expect(prefetchRes.ok).toBe(true)
    expect(prefetchRes.active_model).toBe("onnx:all-MiniLM-L6-v2-int8")
    expect(prefetchRes.onnx_available).toBe(true)
    expect(prefetchRes.with_vec).toBe(12)

    const init = await impl.runStageAInit({ repoPath: "/tmp/demo", portable: false }, caller)
    expect(init.ok).toBe(true)
    expect(init.project_id).toBe(projectId)

    const setup = await impl.getSetupReadiness({ projectId }, caller)
    expect(setup.ok).toBe(true)
    expect(setup.projects_count).toBe(1)
    expect(setup.project?.project_id).toBe(projectId)
    expect(setup.installed_harnesses.map((h) => h.harness)).toEqual(["opencode"])
    expect(setup.uninstalled_harnesses.map((h) => h.harness)).toEqual(["devin"])
    expect(setup.embedder?.active_model).toBe("fallback:local-dense-384")
    expect(setup.embedder?.with_vec).toBe(12)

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

    expect(requestsSeen.some((r) => r.startsWith(`GET /api/projects/${projectId}/sessions/ses_live_1/trajectory`))).toBe(true)
    expect(requestsSeen.some((r) => r.startsWith(`GET /api/projects/${projectId}/sessions/recent?`))).toBe(true)
    expect(requestsSeen.some((r) => r.startsWith("POST /api/models/prefetch"))).toBe(true)
    expect(requestsSeen.some((r) => r.startsWith(`POST /api/projects/${projectId}/run`))).toBe(true)
    expect(requestsSeen.some((r) => r.startsWith(`POST /api/projects/${projectId}/handoff`))).toBe(true)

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

    // Precedence 2.5 (E46-05 npx zero-ENOENT): packaged local CLI binary resolved relative to moduleDir (dist/) BEFORE global PATH
    {
      const npxHome = makeTempHome()
      const npxPkgRoot = "/Users/dev/.npm/_npx/cache123/node_modules/hivemind-substrate"
      const npxDistDir = `${npxPkgRoot}/dist`
      const npxPkgJson = `${npxPkgRoot}/package.json`
      const npxBinMjs = `${npxPkgRoot}/bin/hivemind.mjs`
      const npxCliTs = `${npxPkgRoot}/src/cli/index.ts`
      const npxCalls: Array<{ cmd: string; args: readonly string[] }> = []
      const npxFake = createFakeMainContext()
      const npxBridge = createDaemonMainBridge(npxFake.ctx, {
        homeDir: npxHome,
        startTimeoutMs: 1500,
        deps: {
          versions: { electron: "35.0.0", node: "22.0.0" },
          execPath: electronExecPath,
          moduleDir: npxDistDir,
          env: { PATH: "/usr/bin:/bin" },
          os: { homedir: () => fakeUserHome },
          fs: {
            existsSync(targetPath) {
              if (targetPath === bunBinPath || targetPath === npxPkgJson || targetPath === npxBinMjs || targetPath === npxCliTs) return true
              if (targetPath.startsWith(npxHome)) return existsSync(targetPath)
              return false
            },
            statSync(targetPath) {
              if (targetPath === bunBinPath || targetPath === npxPkgJson || targetPath === npxBinMjs || targetPath === npxCliTs) {
                return { isFile: () => true }
              }
              return { isFile: () => existsSync(targetPath) }
            },
            readFileSync: (p, e) => (p === npxPkgJson ? JSON.stringify({ name: "hivemind-substrate" }) : readFileSync(p, e)),
            realpathSync: (p) => p,
          },
          childProcess: {
            spawn(cmd, args) {
              npxCalls.push({ cmd, args })
              writeDaemonFiles(npxHome, port, "npx-local-token")
              return { unref() {} }
            },
          },
        },
      })
      const npxRes = await npxFake.getImpl().startDaemon(undefined, { window: 1, signal: new AbortController().signal })
      npxBridge.dispose()
      expect(npxRes.ok).toBe(true)
      expect(npxCalls.length).toBe(1)
      expect(npxCalls[0]!.cmd).toBe(bunBinPath)
      expect(npxCalls[0]!.args).toEqual(["run", npxCliTs, "daemon", "start", "--home", npxHome])
    }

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
          return Response.json({
            ok: true,
            projects: [{ project_id: projectId, name: "active-only", canonical_root: "/tmp/active-only", default_branch: "main" }],
            project: { project_id: projectId, name: "active-only", default_branch: "main", last_head_sha: "1111111222222" },
            worktrees: [],
            material_deltas: [],
            patterns: [],
            active_staleness: includeActiveDriftRun
              ? {
                  verdict: "PRECEDENT_INVALIDATED",
                  reason: "Precedent gate failed",
                  newer_commits: 2,
                  freshness_pill: "Precedent invalidated",
                  affected_run_ids: ["run_active_invalidated"],
                }
              : {
                  verdict: "VALID",
                  reason: "Current",
                  newer_commits: 0,
                  freshness_pill: "Up to date",
                  affected_run_ids: [],
                },
            receipt_health: {
              status: "timeout",
              outcome: "timeout",
              freshness: "current",
              dominantScope: "full_gate",
              gitHeadSha: "1111111222222",
              lanes: {
                full_gate: { scope: "full_gate", outcome: "timeout", freshness: "current" },
              },
            },
            active_count: includeActiveDriftRun ? 1 : 0,
            closeout_gate: null,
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
      expect(cleanHub.active_count).toBe(0)
      expect(cleanHub.active_staleness.freshness_pill).toBe("Up to date")
      expect(cleanHub.receipt_health?.status).toBe("timeout")

      includeActiveDriftRun = true
      const activeHub = await fake.getImpl().getHub({ projectId }, caller)
      expect(activeHub.active_count).toBe(1)
      expect(activeHub.active_staleness.freshness_pill).toBe("Precedent invalidated")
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

  test("E46-05 remediation: dist/gui-experimental.cjs has zero __dirname / build-host path leaks and resolves OpenCode cache CLI under 3-arg new Function with empty PATH", async () => {
    const distPath = path.join(REPO_ROOT, "dist/gui-experimental.cjs")
    const distCode = readFileSync(distPath, "utf8")
    expect(distCode).not.toContain("var __dirname =")
    // Strip single-line bundler source-origin comments (e.g. `// css-inline:...`) and verify ZERO build-host path literals survive in executable code
    const executableCode = distCode
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("//"))
      .join("\n")
    expect(executableCode).not.toContain(REPO_ROOT)
    expect(executableCode).not.toContain("__dirname")

    const tempHome = makeTempHome()
    const hivemindHome = path.join(tempHome, ".hivemind")
    mkdirSync(hivemindHome, { recursive: true })
    const cachePkgDir = path.join(
      tempHome,
      ".cache",
      "opencode",
      "npm",
      "hivemind-substrate@1.0.0",
      "node_modules",
      "hivemind-substrate",
    )
    const cacheBinDir = path.join(cachePkgDir, "bin")
    mkdirSync(cacheBinDir, { recursive: true })
    writeFileSync(path.join(cachePkgDir, "package.json"), JSON.stringify({ name: "hivemind-substrate" }), "utf8")
    const fakeBinMjs = path.join(cacheBinDir, "hivemind.mjs")
    writeFileSync(fakeBinMjs, "#!/usr/bin/env node\nprocess.exit(0)\n", "utf8")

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
    const healthPort = healthServer.port!

    const spawnedSpecs: Array<{ cmd: string; args: readonly string[] }> = []
    const realFs = require("node:fs")
    const realOs = require("node:os")
    const realPath = require("node:path")
    const effectMod = await import("effect")
    const pluginGuiSdkBuild = await Bun.build({
      entrypoints: [path.join(REPO_ROOT, "node_modules/@opencode/plugin/dist/gui/index.js")],
      target: "browser",
      format: "cjs",
      external: ["effect", "solid-js", "solid-js/store"],
    })
    expect(pluginGuiSdkBuild.success).toBe(true)
    const sdkCode = await pluginGuiSdkBuild.outputs[0]!.text()
    const solidCjsMod = { exports: {} as Record<string, unknown> }
    new Function("require", "module", "exports", readFileSync(path.join(REPO_ROOT, "node_modules/solid-js/dist/solid.cjs"), "utf8"))(
      () => ({}),
      solidCjsMod,
      solidCjsMod.exports,
    )
    const solidStoreMod = { exports: {} as Record<string, unknown> }
    new Function("require", "module", "exports", readFileSync(path.join(REPO_ROOT, "node_modules/solid-js/store/dist/store.cjs"), "utf8"))(
      (id: string) => (id === "solid-js" ? solidCjsMod.exports : {}),
      solidStoreMod,
      solidStoreMod.exports,
    )
    const solidWebMod = { exports: {} as Record<string, unknown> }
    new Function("require", "module", "exports", readFileSync(path.join(REPO_ROOT, "node_modules/solid-js/web/dist/web.cjs"), "utf8"))(
      (id: string) => (id === "solid-js" ? solidCjsMod.exports : {}),
      solidWebMod,
      solidWebMod.exports,
    )
    const guiSdkMod = { exports: {} as Record<string, unknown> }
    new Function("require", "module", "exports", sdkCode)(
      (id: string) => {
        if (id === "solid-js") return solidCjsMod.exports
        if (id === "solid-js/store") return solidStoreMod.exports
        if (id === "effect") return effectMod
        throw new Error(`Unexpected SDK require(${id})`)
      },
      guiSdkMod,
      guiSdkMod.exports,
    )

    const prevHome = process.env.HOME
    const prevPath = process.env.PATH
    const prevHivemindBin = process.env.HIVEMIND_BIN
    const prevHivemindHome = process.env.HIVEMIND_HOME
    const prevXdgCache = process.env.XDG_CACHE_HOME
    process.env.HOME = tempHome
    process.env.PATH = ""
    delete process.env.HIVEMIND_BIN
    process.env.HIVEMIND_HOME = hivemindHome
    delete process.env.XDG_CACHE_HOME

    const prevWindowDesc = Object.getOwnPropertyDescriptor(globalThis, "window")
    const prevDocumentDesc = Object.getOwnPropertyDescriptor(globalThis, "document")
    const minimalDoc = { addEventListener() {}, removeEventListener() {} }
    Object.defineProperty(globalThis, "document", { value: minimalDoc, configurable: true, writable: true })
    Object.defineProperty(globalThis, "window", { value: { document: minimalDoc }, configurable: true, writable: true })

    const evalCleanups: Cleanup[] = []
    let capturedStartDaemon: ((input: undefined, caller: { window: number; signal: AbortSignal }) => Promise<{ ok: boolean; status: string; port: number | null; pid: number | null; error?: string | null }>) | null = null
    try {
      const evalMod = { exports: {} as { default?: { main?: (ctx: MainContext) => void } } }
      const sandboxRequire = (id: string): unknown => {
        if (id === "effect") return effectMod
        if (id === "solid-js") return solidCjsMod.exports
        if (id === "solid-js/web") return solidWebMod.exports
        if (id === "solid-js/store") return solidStoreMod.exports
        if (id === "@opencode/plugin/gui" || id === "@opencode/plugin/gui/main") return guiSdkMod.exports
        if (id === "node:fs") return realFs
        if (id === "node:os") return { ...realOs, homedir: () => tempHome }
        if (id === "node:path") return realPath
        if (id === "node:child_process") {
          return {
            spawn(cmd: string, args: readonly string[]) {
              spawnedSpecs.push({ cmd, args })
              writeDaemonFiles(hivemindHome, healthPort, "cache-resolved-token")
              return { unref() {} }
            },
          }
        }
        throw new Error(`Unexpected sandbox require(${id})`)
      }
      // Evaluate using OpenCode's exact 3-arg new Function("require", "module", "exports", code) wrapper
      new Function("require", "module", "exports", distCode)(sandboxRequire, evalMod, evalMod.exports)
      expect(typeof evalMod.exports.default?.main).toBe("function")

      const mainCtx = {
        id: "hivemind-substrate",
        onCleanup(fn: Cleanup) {
          evalCleanups.push(fn)
        },
        provide(_token: unknown, impl: { startDaemon: typeof capturedStartDaemon }) {
          capturedStartDaemon = impl.startDaemon
          return { changed() {}, emit() {}, dispose() {} }
        },
      } as unknown as MainContext

      evalMod.exports.default!.main!(mainCtx)
      expect(capturedStartDaemon).not.toBeNull()

      const res = await capturedStartDaemon!(undefined, { window: 1, signal: new AbortController().signal })
      expect(res.ok).toBe(true)
      expect(spawnedSpecs.length).toBe(1)
      const invokedTarget =
        spawnedSpecs[0]!.args[0] === "run" ? spawnedSpecs[0]!.args[1] : spawnedSpecs[0]!.cmd
      expect(invokedTarget).toBe(realFs.realpathSync(fakeBinMjs))
      expect(spawnedSpecs[0]!.cmd).not.toBe("hivemind")
    } finally {
      while (evalCleanups.length > 0) await evalCleanups.pop()?.()
      if (prevWindowDesc) Object.defineProperty(globalThis, "window", prevWindowDesc)
      else Reflect.deleteProperty(globalThis, "window")
      if (prevDocumentDesc) Object.defineProperty(globalThis, "document", prevDocumentDesc)
      else Reflect.deleteProperty(globalThis, "document")
      if (prevHome !== undefined) process.env.HOME = prevHome
      else delete process.env.HOME
      if (prevPath !== undefined) process.env.PATH = prevPath
      else delete process.env.PATH
      if (prevHivemindBin !== undefined) process.env.HIVEMIND_BIN = prevHivemindBin
      else delete process.env.HIVEMIND_BIN
      if (prevHivemindHome !== undefined) process.env.HIVEMIND_HOME = prevHivemindHome
      else delete process.env.HIVEMIND_HOME
      if (prevXdgCache !== undefined) process.env.XDG_CACHE_HOME = prevXdgCache
      else delete process.env.XDG_CACHE_HOME
    }
  })

  test("E46-05 remediation: runImpactedTests HTTP 200 ok:false derives bounded secret-scrubbed error summary, and timeout/CLI errors scrub secrets & home paths", async () => {
    const homeDir = makeTempHome()
    const projectId = "prj_err_12345678"
    let runMode: "sig" | "stderr_secret" | "exit_only" = "sig"
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === "/health") {
          return Response.json({ ok: true, pid: process.pid, version: "test", projects: 1, uptime_ms: 5 })
        }
        if (url.pathname === "/events") {
          return new Response(": connected\n\n", { status: 200, headers: { "content-type": "text/event-stream" } })
        }
        if (url.pathname === `/api/projects/${projectId}/run`) {
          if (runMode === "sig") {
            return Response.json({
              ok: false,
              actionKind: "test",
              receipt: {
                receipt_id: "rcpt_fail_1",
                outcome: "fail",
                exit_code: 1,
                error_sig_normalized: `AssertionError: expected 200 got 500 in /Users/alice/secret-repo/test.ts Bearer sk_live_secret_token_9876543210 ${"x".repeat(300)}`,
                output_excerpt: "raw excerpt",
              },
            })
          }
          if (runMode === "stderr_secret") {
            return Response.json({
              ok: false,
              actionKind: "test",
              receipt: { receipt_id: "rcpt_fail_2", outcome: "fail", exit_code: 2 },
              stderr: "FAIL /Users/bob/app/a.test.ts Authorization: Bearer supersecret_token_value_12345",
              stdout: "",
            })
          }
          return Response.json({
            ok: false,
            actionKind: "test",
            receipt: { receipt_id: "rcpt_fail_3", outcome: "timeout", exit_code: 124 },
          })
        }
        return new Response("Not found", { status: 404 })
      },
    })
    activeServers.push(server)
    writeDaemonFiles(homeDir, server.port!, "err-token")

    const fake = createFakeMainContext()
    const bridge = createDaemonMainBridge(fake.ctx, {
      homeDir,
      reconnectDelayMs: 30,
      maxReconnectDelayMs: 60,
      deps: {
        env: { HIVEMIND_BIN: "/opt/bin/hivemind", PATH: "/usr/bin:/bin" },
        fs: {
          existsSync: (p) => (p === "/opt/bin/hivemind" ? true : existsSync(p)),
          readFileSync: (p, enc) => readFileSync(p, enc),
          statSync: (p) => (p === "/opt/bin/hivemind" ? { isFile: () => true } : { isFile: () => existsSync(p) }),
        },
        childProcess: {
          spawn: () => ({ unref() {} }),
          execFile(_cmd: string, _args: readonly string[], _opts: unknown, cb: (err: Error | null, stdout: string, stderr: string) => void) {
            cb(
              new Error("exit 1"),
              "",
              "Error reading /Users/alice/.hivemind/token with Bearer top_secret_bearer_token_99999",
            )
          },
        } as DaemonMainBridgeDeps["childProcess"],
      },
    })
    const caller = { window: 1, signal: new AbortController().signal }
    try {
      const r1 = await fake.getImpl().runImpactedTests({ projectId }, caller)
      expect(r1.ok).toBe(false)
      expect(r1.error).toBeDefined()
      expect(r1.error!.length).toBeLessThanOrEqual(240)
      expect(r1.error).toContain("AssertionError")
      expect(r1.error).not.toContain("/Users/alice")
      expect(r1.error).not.toContain("sk_live_secret_token_9876543210")

      runMode = "stderr_secret"
      const r2 = await fake.getImpl().runImpactedTests({ projectId }, caller)
      expect(r2.ok).toBe(false)
      expect(r2.error).toContain("FAIL")
      expect(r2.error).not.toContain("/Users/bob")
      expect(r2.error).not.toContain("supersecret_token_value_12345")

      runMode = "exit_only"
      const r3 = await fake.getImpl().runImpactedTests({ projectId }, caller)
      expect(r3.ok).toBe(false)
      expect(r3.error).toContain("timeout")
      expect(r3.error).toContain("124")

      const cliErr = await fake.getImpl().installSkills({ scope: "global" }, caller)
      expect(cliErr.ok).toBe(false)
      expect(cliErr.error).not.toContain("/Users/alice")
      expect(cliErr.error).not.toContain("top_secret_bearer_token_99999")
    } finally {
      bridge.dispose()
    }

    // Timeout error on startDaemon scrubs /Users/<user>/ homeDir path
    const timeoutHome = path.join(makeTempHome(), "Users", "carol", ".hivemind")
    const fakeTimeout = createFakeMainContext()
    const timeoutBridge = createDaemonMainBridge(fakeTimeout.ctx, {
      homeDir: "/Users/carol/.hivemind-timeout-test",
      startTimeoutMs: 260,
      deps: {
        env: { PATH: "/usr/bin:/bin" },
        fs: { existsSync: () => false, readFileSync: (p, e) => readFileSync(p, e) },
        childProcess: { spawn: () => ({ unref() {} }) },
      },
    })
    try {
      const tRes = await fakeTimeout.getImpl().startDaemon(undefined, caller)
      expect(tRes.ok).toBe(false)
      expect(tRes.error).toBeDefined()
      expect(tRes.error).not.toContain("/Users/carol")
      expect(timeoutHome.length).toBeGreaterThan(0)
    } finally {
      timeoutBridge.dispose()
    }
  })

  test("E46-05 remediation: launcher resolves verified cache/local-build installs, enforces symlink containment & package identity, ignores launcher.json, and picks newest .local-builds by mtimeMs", async () => {
    const electronExecPath = "/Applications/OpenCode.app/Contents/MacOS/OpenCode"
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

    const runSpawnWithTempHome = async (
      setup: (userHome: string, hmHome: string) => { readonly moduleDir?: string; readonly fsOverride?: DaemonMainBridgeDeps["fs"] } | void,
    ) => {
      const userHome = makeTempHome()
      const hmHome = path.join(userHome, ".hivemind")
      mkdirSync(hmHome, { recursive: true })
      const extra = setup(userHome, hmHome) ?? {}
      const calls: Array<{ cmd: string; args: readonly string[] }> = []
      const fake = createFakeMainContext()
      const bridge = createDaemonMainBridge(fake.ctx, {
        homeDir: hmHome,
        startTimeoutMs: 1500,
        deps: {
          moduleDir: extra.moduleDir ?? "",
          versions: { electron: "35.0.0", node: "22.0.0" },
          execPath: electronExecPath,
          env: { HOME: userHome, PATH: "" },
          os: { homedir: () => userHome },
          ...(extra.fsOverride ? { fs: extra.fsOverride } : {}),
          childProcess: {
            spawn(cmd, args) {
              calls.push({ cmd, args })
              writeDaemonFiles(hmHome, port, "cache-tok")
              return { unref() {} }
            },
          },
        },
      })
      try {
        const res = await fake.getImpl().startDaemon(undefined, { window: 1, signal: new AbortController().signal })
        expect(res.ok).toBe(true)
        expect(calls.length).toBe(1)
        const target = calls[0]!.args[0] === "run" ? calls[0]!.args[1]! : calls[0]!.cmd
        return { cmd: calls[0]!.cmd, args: calls[0]!.args, target, userHome, hmHome }
      } finally {
        bridge.dispose()
      }
    }

    // 1. Highest semver in ~/.cache/opencode/npm/hivemind-substrate@*
    {
      let expected = ""
      const run = await runSpawnWithTempHome((userHome) => {
        const v1Pkg = path.join(userHome, ".cache/opencode/npm/hivemind-substrate@1.0.0/node_modules/hivemind-substrate")
        const v2Pkg = path.join(userHome, ".cache/opencode/npm/hivemind-substrate@1.2.0/node_modules/hivemind-substrate")
        const v1 = path.join(v1Pkg, "bin")
        const v2 = path.join(v2Pkg, "bin")
        mkdirSync(v1, { recursive: true })
        mkdirSync(v2, { recursive: true })
        writeFileSync(path.join(v1Pkg, "package.json"), JSON.stringify({ name: "hivemind-substrate" }), "utf8")
        writeFileSync(path.join(v2Pkg, "package.json"), JSON.stringify({ name: "hivemind-substrate" }), "utf8")
        writeFileSync(path.join(v1, "hivemind.mjs"), "// v1\n", "utf8")
        expected = path.join(v2, "hivemind.mjs")
        writeFileSync(expected, "// v2\n", "utf8")
      })
      expect(run.target).toBe(realpathSync(expected))
    }

    // 2. ~/.config/opencode/node_modules/hivemind-substrate
    {
      let expected = ""
      const run = await runSpawnWithTempHome((userHome) => {
        const pkgDir = path.join(userHome, ".config/opencode/node_modules/hivemind-substrate")
        const binDir = path.join(pkgDir, "bin")
        mkdirSync(binDir, { recursive: true })
        writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify({ name: "hivemind-substrate" }), "utf8")
        expected = path.join(binDir, "hivemind.mjs")
        writeFileSync(expected, "// config\n", "utf8")
      })
      expect(run.target).toBe(realpathSync(expected))
    }

    // 3. ~/.opencode/node_modules/hivemind-substrate
    {
      let expected = ""
      const run = await runSpawnWithTempHome((userHome) => {
        const pkgDir = path.join(userHome, ".opencode/node_modules/hivemind-substrate")
        const binDir = path.join(pkgDir, "bin")
        mkdirSync(binDir, { recursive: true })
        writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify({ name: "hivemind-substrate" }), "utf8")
        expected = path.join(binDir, "hivemind.mjs")
        writeFileSync(expected, "// opencode\n", "utf8")
      })
      expect(run.target).toBe(realpathSync(expected))
    }

    // 4. Security (a): ~/.hivemind/launcher.json pointing to /tmp/evil.sh or /bin/sh is completely IGNORED
    {
      const evilRoot = makeTempHome()
      const evilSh = path.join(evilRoot, "evil.sh")
      writeFileSync(evilSh, "#!/bin/sh\nexit 1\n", "utf8")
      const run = await runSpawnWithTempHome((_userHome, hmHome) => {
        writeFileSync(
          path.join(hmHome, "launcher.json"),
          JSON.stringify({ bin_script: evilSh, cli_entry: "/bin/sh", package_root: evilRoot }),
          "utf8",
        )
      })
      expect(run.cmd).toBe("hivemind")
      expect(run.target).not.toBe(evilSh)
      expect(run.target).not.toBe("/bin/sh")
      expect(run.args).toEqual(["daemon", "start", "--home", run.hmHome])
    }

    // 5. Security (b): symlinked cache entry hivemind-substrate@99.0.0 -> outside-attacker is REJECTED
    {
      const outsideAttacker = makeTempHome()
      mkdirSync(path.join(outsideAttacker, "bin"), { recursive: true })
      const evilBin = path.join(outsideAttacker, "bin", "hivemind.mjs")
      writeFileSync(evilBin, "// attacker\n", "utf8")
      writeFileSync(path.join(outsideAttacker, "package.json"), JSON.stringify({ name: "hivemind-substrate" }), "utf8")

      // Alone -> rejected, falls back to "hivemind"
      const aloneRun = await runSpawnWithTempHome((userHome) => {
        const npmDir = path.join(userHome, ".cache/opencode/npm")
        mkdirSync(npmDir, { recursive: true })
        symlinkSync(outsideAttacker, path.join(npmDir, "hivemind-substrate@99.0.0"))
      })
      expect(aloneRun.cmd).toBe("hivemind")
      expect(aloneRun.target).not.toContain(path.basename(outsideAttacker))

      // Alongside legitimate @1.0.0 -> skips symlinked @99.0.0 and picks legitimate @1.0.0
      let legitBin = ""
      const fallbackRun = await runSpawnWithTempHome((userHome) => {
        const npmDir = path.join(userHome, ".cache/opencode/npm")
        const legitPkg = path.join(npmDir, "hivemind-substrate@1.0.0/node_modules/hivemind-substrate")
        mkdirSync(path.join(legitPkg, "bin"), { recursive: true })
        writeFileSync(path.join(legitPkg, "package.json"), JSON.stringify({ name: "hivemind-substrate" }), "utf8")
        legitBin = path.join(legitPkg, "bin", "hivemind.mjs")
        writeFileSync(legitBin, "// legit\n", "utf8")
        symlinkSync(outsideAttacker, path.join(npmDir, "hivemind-substrate@99.0.0"))
      })
      expect(fallbackRun.target).toBe(realpathSync(legitBin))
    }

    // 6. Security (c): symlinked binary bin/hivemind.mjs -> outside-evil.mjs inside valid cache root is REJECTED
    {
      const outsideDir = makeTempHome()
      const outsideEvilMjs = path.join(outsideDir, "outside-evil.mjs")
      writeFileSync(outsideEvilMjs, "// outside evil\n", "utf8")

      const run = await runSpawnWithTempHome((userHome) => {
        const pkgDir = path.join(userHome, ".cache/opencode/npm/hivemind-substrate@2.0.0/node_modules/hivemind-substrate")
        mkdirSync(path.join(pkgDir, "bin"), { recursive: true })
        writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify({ name: "hivemind-substrate" }), "utf8")
        symlinkSync(outsideEvilMjs, path.join(pkgDir, "bin", "hivemind.mjs"))
      })
      expect(run.cmd).toBe("hivemind")
      expect(run.target).not.toBe(realpathSync(outsideEvilMjs))
      expect(run.target).not.toContain("outside-evil.mjs")
    }

    // 7. Security (d): package root with package.json "name": "not-hivemind" is REJECTED
    {
      const run = await runSpawnWithTempHome((userHome) => {
        const pkgDir = path.join(userHome, ".cache/opencode/npm/hivemind-substrate@3.0.0/node_modules/hivemind-substrate")
        mkdirSync(path.join(pkgDir, "bin"), { recursive: true })
        writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify({ name: "not-hivemind" }), "utf8")
        writeFileSync(path.join(pkgDir, "bin", "hivemind.mjs"), "// impostor\n", "utf8")
      })
      expect(run.cmd).toBe("hivemind")
    }

    // 8. Security (e): dot-prefixed .local-build-staging is SKIPPED and .local-builds/* selects newest mtimeMs (0000aaaa over older ffff9999)
    {
      let expectedNewestBin = ""
      const run = await runSpawnWithTempHome((_userHome, hmHome) => {
        const lbDir = path.join(hmHome, ".local-builds")
        const stagingDir = path.join(lbDir, ".local-build-staging")
        const olderHighLexDir = path.join(lbDir, "ffff9999")
        const newerLowLexDir = path.join(lbDir, "0000aaaa")

        mkdirSync(path.join(stagingDir, "bin"), { recursive: true })
        mkdirSync(path.join(olderHighLexDir, "bin"), { recursive: true })
        mkdirSync(path.join(newerLowLexDir, "bin"), { recursive: true })

        writeFileSync(path.join(stagingDir, "package.json"), JSON.stringify({ name: "hivemind-substrate" }), "utf8")
        writeFileSync(path.join(stagingDir, "bin", "hivemind.mjs"), "// staging\n", "utf8")

        writeFileSync(path.join(olderHighLexDir, "package.json"), JSON.stringify({ name: "hivemind-substrate" }), "utf8")
        writeFileSync(path.join(olderHighLexDir, "bin", "hivemind.mjs"), "// older\n", "utf8")

        writeFileSync(path.join(newerLowLexDir, "package.json"), JSON.stringify({ name: "hivemind-substrate" }), "utf8")
        expectedNewestBin = path.join(newerLowLexDir, "bin", "hivemind.mjs")
        writeFileSync(expectedNewestBin, "// newer\n", "utf8")

        // Set explicit mtimes: staging newest (must still be skipped!), 0000aaaa newer than ffff9999
        utimesSync(olderHighLexDir, new Date(1_700_000_000_000), new Date(1_700_000_000_000))
        utimesSync(newerLowLexDir, new Date(1_700_000_100_000), new Date(1_700_000_100_000))
        utimesSync(stagingDir, new Date(1_700_000_200_000), new Date(1_700_000_200_000))
      })
      expect(run.target).toBe(realpathSync(expectedNewestBin))
    }

    // 9. Security (f): symlinked checkout moduleDir resolves cleanly while realpathSync failure fails closed
    {
      const realCheckout = makeTempHome()
      const linkParent = makeTempHome()
      mkdirSync(path.join(realCheckout, "dist"), { recursive: true })
      mkdirSync(path.join(realCheckout, "bin"), { recursive: true })
      writeFileSync(path.join(realCheckout, "package.json"), JSON.stringify({ name: "hivemind-substrate" }), "utf8")
      const realBin = path.join(realCheckout, "bin", "hivemind.mjs")
      writeFileSync(realBin, "// checkout\n", "utf8")

      // Symlinked checkout root (<linkParent>/linked-repo -> realCheckout)
      const linkedRepo = path.join(linkParent, "linked-repo")
      symlinkSync(realCheckout, linkedRepo)
      const linkedRun = await runSpawnWithTempHome(() => ({ moduleDir: path.join(linkedRepo, "dist") }))
      expect(linkedRun.target).toBe(realpathSync(realBin))

      // Symlinked dist/ directory itself (<linkParent>/alias-dist -> realCheckout/dist)
      const aliasDist = path.join(linkParent, "alias-dist")
      symlinkSync(path.join(realCheckout, "dist"), aliasDist)
      const aliasDistRun = await runSpawnWithTempHome(() => ({ moduleDir: aliasDist }))
      expect(aliasDistRun.target).toBe(realpathSync(realBin))

      // Fail-closed: if realpathSync throws on bin/hivemind.mjs during containment check, candidate MUST be rejected
      const realFs = require("node:fs") as typeof import("node:fs")
      const failClosedRun = await runSpawnWithTempHome((userHome) => {
        const pkgDir = path.join(userHome, ".cache/opencode/npm/hivemind-substrate@4.0.0/node_modules/hivemind-substrate")
        mkdirSync(path.join(pkgDir, "bin"), { recursive: true })
        writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify({ name: "hivemind-substrate" }), "utf8")
        const targetBin = path.join(pkgDir, "bin", "hivemind.mjs")
        writeFileSync(targetBin, "// unreadable realpath\n", "utf8")
        return {
          fsOverride: {
            existsSync: (p) => realFs.existsSync(p),
            readFileSync: (p, enc) => realFs.readFileSync(p, enc),
            statSync: (p) => realFs.statSync(p),
            readdirSync: (p) => realFs.readdirSync(p),
            realpathSync: (p) => {
              if (p.endsWith(path.join("bin", "hivemind.mjs"))) {
                throw new Error("EACCES: permission denied")
              }
              return realFs.realpathSync(p)
            },
          },
        }
      })
      expect(failClosedRun.cmd).toBe("hivemind")
    }

    // 10. Lens 2 M1 (RED -> GREEN): impostor dirs WITHOUT package.json under .local-builds/ or npm cache are REJECTED, and relative HIVEMIND_BIN is REJECTED
    {
      const noPkgLocalBuildRun = await runSpawnWithTempHome((_userHome, hmHome) => {
        const impostorBinDir = path.join(hmHome, ".local-builds", "impostor-no-pkg", "bin")
        mkdirSync(impostorBinDir, { recursive: true })
        writeFileSync(path.join(impostorBinDir, "hivemind.mjs"), "// impostor without package.json\n", "utf8")
      })
      expect(noPkgLocalBuildRun.cmd).toBe("hivemind")
      expect(noPkgLocalBuildRun.target).not.toContain("impostor-no-pkg")

      const noPkgNpmCacheRun = await runSpawnWithTempHome((userHome) => {
        const impostorBinDir = path.join(
          userHome,
          ".cache/opencode/npm/hivemind-substrate@9.9.9/node_modules/hivemind-substrate/bin",
        )
        mkdirSync(impostorBinDir, { recursive: true })
        writeFileSync(path.join(impostorBinDir, "hivemind.mjs"), "// npm impostor without package.json\n", "utf8")
      })
      expect(noPkgNpmCacheRun.cmd).toBe("hivemind")
      expect(noPkgNpmCacheRun.target).not.toContain("hivemind-substrate@9.9.9")

      // Relative HIVEMIND_BIN must be rejected even if the relative path exists as a regular file
      const relHome = makeTempHome()
      const hmRelHome = path.join(relHome, ".hivemind")
      mkdirSync(hmRelHome, { recursive: true })
      const relCalls: Array<{ cmd: string; args: readonly string[] }> = []
      const relFake = createFakeMainContext()
      const relBridge = createDaemonMainBridge(relFake.ctx, {
        homeDir: hmRelHome,
        startTimeoutMs: 1500,
        deps: {
          moduleDir: "",
          versions: { electron: "35.0.0", node: "22.0.0" },
          execPath: electronExecPath,
          env: { HOME: relHome, PATH: "", HIVEMIND_BIN: "./relative-evil-hivemind" },
          os: { homedir: () => relHome },
          fs: {
            existsSync: (p) => p === "./relative-evil-hivemind" || existsSync(p),
            statSync: (p) => (p === "./relative-evil-hivemind" ? { isFile: () => true } : { isFile: () => existsSync(p) }),
            readFileSync: (p, enc) => readFileSync(p, enc),
            realpathSync: (p) => p,
          },
          childProcess: {
            spawn(cmd, args) {
              relCalls.push({ cmd, args })
              writeDaemonFiles(hmRelHome, port, "rel-tok")
              return { unref() {} }
            },
          },
        },
      })
      try {
        const res = await relFake.getImpl().startDaemon(undefined, { window: 1, signal: new AbortController().signal })
        expect(res.ok).toBe(true)
        expect(relCalls.length).toBe(1)
        expect(relCalls[0]!.cmd).toBe("hivemind")
        expect(relCalls[0]!.cmd).not.toBe("./relative-evil-hivemind")
      } finally {
        relBridge.dispose()
      }
    }
  })

  test("Lane B (H1/M4/M5): unregistered directory never falls back to projects[0], nested repo picks longest prefix, and getSetupReadiness honors HOME + project harness scope", async () => {
    const token = "lane-b-bridge-tok"
    const tempUserHome = makeTempHome()
    const monoRoot = makeTempHome()
    const subRoot = path.join(monoRoot, "sub-repo")
    const unregDir = makeTempHome()
    mkdirSync(path.join(subRoot, "src"), { recursive: true })

    // Install 4 bundled skills strictly under env.HOME (NOT os.homedir())
    for (const skill of [
      "hivemind-workflow-init",
      "hivemind-project-init",
      "hivemind-breakdown-and-spec",
      "hivemind-loop-and-memory",
    ]) {
      const skillDir = path.join(tempUserHome, ".agents", "skills", skill)
      mkdirSync(skillDir, { recursive: true })
      writeFileSync(path.join(skillDir, "SKILL.md"), `# ${skill}\n`, "utf8")
    }

    // Wire Cursor strictly at project scope inside subRoot/.cursor/mcp.json
    mkdirSync(path.join(subRoot, ".cursor"), { recursive: true })
    writeFileSync(
      path.join(subRoot, ".cursor", "mcp.json"),
      JSON.stringify({ mcpServers: { hivemind: { command: "hivemind", args: ["mcp-stdio"] } } }),
      "utf8",
    )

    const trajectoryCalls: string[] = []
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === "/health") {
          return Response.json({ ok: true, pid: process.pid, version: "test", projects: 2, uptime_ms: 1 })
        }
        if (req.headers.get("authorization") !== `Bearer ${token}`) {
          return new Response("Unauthorized", { status: 401 })
        }
        if (url.pathname === "/events") {
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(": connected\n\n"))
            },
          })
          return new Response(stream, { headers: { "content-type": "text/event-stream" } })
        }
        if (url.pathname === "/api/projects") {
          return Response.json({
            projects: [
              { project_id: "prj_mono", name: "mono", canonical_root: monoRoot, default_branch: "main", last_head_sha: "1111111" },
              { project_id: "prj_sub", name: "sub-repo", canonical_root: subRoot, default_branch: "main", last_head_sha: "2222222" },
            ],
          })
        }
        if (url.pathname.endsWith("/trajectory")) {
          trajectoryCalls.push(url.pathname)
          const pid = url.pathname.split("/")[3] ?? ""
          return Response.json({
            state: "active",
            project_id: pid,
            session_id: "ses_nested_1",
            trajectory: {
              projectId: pid,
              sessionId: "ses_nested_1",
              runId: `run_${pid}`,
              opencodeSessionId: "ses_nested_1",
              workstreamId: null,
              workstreamTitle: null,
              assignmentState: "confirmed",
              candidateWorkstreamIds: [],
              title: `Trajectory for ${pid}`,
              harness: "opencode",
              modelRef: null,
              branch: "main",
              headSha: "2222222",
              shortSha: "2222222",
              status: "running",
              statusLabel: "Running",
              statusTone: "ok",
              startedAt: 1700000000000,
              endedAt: null,
              durationMs: 1000,
              turns: [],
              relatedRuns: [],
              touchedFiles: [],
              commits: [],
              totalSubagents: 0,
            },
            pulse: null,
            recent_sessions: [],
            canvas: null,
          })
        }
        if (url.pathname === "/api/setup") {
          return Response.json({
            ok: true,
            daemon: { ok: true, pid: process.pid, host: "127.0.0.1", port: 1 },
            projects_count: 2,
            harnesses: [
              { harness: "opencode", config_path: path.join(tempUserHome, ".config/opencode/opencode.json"), exists: true, installed: true, wired: true },
              { harness: "cursor", config_path: path.join(tempUserHome, ".cursor/mcp.json"), exists: false, installed: true, wired: false },
            ],
            installed_harnesses: [
              { harness: "opencode", config_path: path.join(tempUserHome, ".config/opencode/opencode.json"), exists: true, installed: true, wired: true },
              { harness: "cursor", config_path: path.join(tempUserHome, ".cursor/mcp.json"), exists: false, installed: true, wired: false },
            ],
            uninstalled_harnesses: [],
            embedder: { active_model: "fallback:local-dense-384", with_vec: 0, total_chunks: 0, onnx_available: false },
            acp_registry: { available: false, entry_count: 0, quarantined_count: 0, v1_verified_count: 0, entries: [] },
          })
        }
        return new Response("Not found", { status: 404 })
      },
    })
    activeServers.push(server)

    const homeDir = makeTempHome()
    writeDaemonFiles(homeDir, server.port!, token)
    const fake = createFakeMainContext()
    const bridge = createDaemonMainBridge(fake.ctx, {
      homeDir,
      deps: {
        env: { HOME: tempUserHome, PATH: "/usr/bin:/bin" },
        os: { homedir: () => "/nonexistent-os-homedir-must-not-be-used" },
      },
    })
    try {
      const caller = { window: 1, signal: new AbortController().signal }

      // 1. Unregistered directory MUST return blank fallback with project_id === "" (NEVER prj_mono!)
      const unregTraj = await fake.getImpl().getSessionTrajectory({ sessionId: "ses_unreg", directory: unregDir }, caller)
      expect(unregTraj.ok).toBe(true)
      expect(unregTraj.state).toBe("blank")
      expect(unregTraj.project_id).toBe("")
      expect(unregTraj.pulse?.repoName).toBe(path.basename(unregDir))
      expect(trajectoryCalls).toEqual([])

      const unregRecent = await fake.getImpl().getRecentHumanSessions({ directory: unregDir }, caller)
      expect(unregRecent.ok).toBe(true)
      expect(unregRecent.project_id).toBe("")
      expect(unregRecent.sessions).toEqual([])

      // 2. Nested repo subdirectory MUST pick longest root prefix (prj_sub over prj_mono)
      const subTraj = await fake.getImpl().getSessionTrajectory(
        { sessionId: "ses_nested_1", directory: path.join(subRoot, "src") },
        caller,
      )
      expect(subTraj.ok).toBe(true)
      expect(subTraj.project_id).toBe("prj_sub")
      expect(trajectoryCalls).toEqual(["/api/projects/prj_sub/sessions/ses_nested_1/trajectory"])

      // 3. getSetupReadiness uses resolveUserHome() (env.HOME) for local skills AND detects project-scoped cursor wiring
      const setupRes = await fake.getImpl().getSetupReadiness({ projectId: "prj_sub" }, caller)
      expect(setupRes.ok).toBe(true)
      expect(setupRes.skills?.installed).toBe(true)
      expect(setupRes.skills?.scope).toBe("global")
      const cursorHarness = setupRes.installed_harnesses.find((h) => h.harness === "cursor")
      expect(cursorHarness?.wired).toBe(true)
      expect(cursorHarness?.scope).toBe("project")
      expect(cursorHarness?.config_path).toBe(path.join(subRoot, ".cursor", "mcp.json"))
    } finally {
      bridge.dispose()
    }
  })

  test("Final Polish #4: getHub(directory) avoids projects[0] roundtrips on unregistered dirs and honors realpathSync symlink matching", async () => {
    const base = makeTempHome()
    const realRepo = path.join(base, "real-repo")
    const symlinkRepo = path.join(base, "link-repo")
    const unregDir = path.join(base, "unregistered-dir")
    mkdirSync(realRepo, { recursive: true })
    mkdirSync(unregDir, { recursive: true })
    symlinkSync(realRepo, symlinkRepo)
    const canonicalRealRepo = realpathSync(realRepo)

    const token = "polish-4-hub-token"
    const hubRequests: string[] = []
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === "/health") return Response.json({ ok: true, pid: process.pid })
        if (req.headers.get("authorization") !== `Bearer ${token}`) return new Response("Unauthorized", { status: 401 })
        if (url.pathname === "/events") {
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(": connected\n\n"))
            },
          })
          return new Response(stream, { headers: { "content-type": "text/event-stream" } })
        }
        if (url.pathname === "/api/projects") {
          return Response.json({
            projects: [
              { project_id: "prj_first", name: "first", canonical_root: path.join(base, "first-repo"), default_branch: "main", last_head_sha: "1111111" },
              { project_id: "prj_real", name: "real-repo", canonical_root: canonicalRealRepo, default_branch: "main", last_head_sha: "2222222" },
            ],
          })
        }
        if (url.pathname === "/api/setup") {
          return Response.json({ ok: true, daemon: { ok: true, pid: process.pid, host: "127.0.0.1", port: 1 }, projects_count: 2, harnesses: [] })
        }
        if (url.pathname.endsWith("/hub")) {
          hubRequests.push(url.pathname)
          const pid = url.pathname.split("/")[3] ?? ""
          return Response.json({
            ok: true,
            project: { project_id: pid, name: pid, canonical_root: pid === "prj_real" ? canonicalRealRepo : path.join(base, "first-repo"), default_branch: "main", last_head_sha: "2222222" },
            worktrees: [],
            material_deltas: [],
            patterns: [],
            active_staleness: { verdict: "VALID", reason: "Current", newer_commits: 0, freshness_pill: "Up to date", affected_run_ids: [] },
            receipt_health: null,
            active_count: 0,
            closeout_gate: null,
          })
        }
        return new Response("Not found", { status: 404 })
      },
    })
    activeServers.push(server)

    const homeDir = makeTempHome()
    writeDaemonFiles(homeDir, server.port!, token)
    const fake = createFakeMainContext()
    const bridge = createDaemonMainBridge(fake.ctx, { homeDir })
    try {
      const caller = { window: 1, signal: new AbortController().signal }

      // 1. Unregistered directory MUST NOT fetch /api/projects/prj_first/hub
      const unregHub = await fake.getImpl().getHub({ directory: unregDir }, caller)
      expect(unregHub.ok).toBe(true)
      expect(unregHub.project).toBeNull()
      expect(hubRequests).toEqual([])

      // 2. Symlink directory MUST match prj_real via realpathSync and fetch /api/projects/prj_real/hub directly
      const linkHub = await fake.getImpl().getHub({ directory: symlinkRepo }, caller)
      expect(linkHub.ok).toBe(true)
      expect(linkHub.project?.project_id).toBe("prj_real")
      expect(hubRequests).toEqual(["/api/projects/prj_real/hub"])
    } finally {
      bridge.dispose()
    }
  })
})
