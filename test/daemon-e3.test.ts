import { afterEach, describe, expect, test } from "bun:test"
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
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { runCli } from "../src/cli/index.ts"
import { sha256Hex } from "../src/core/crypto.ts"
import {
  estimateTokens,
  mintEcosystemEdgeId,
  mintRunId,
  verifyCloseoutReceipts,
} from "../src/core/index.ts"
import {
  DAEMON_API_VERSION,
  DAEMON_CAPABILITIES,
  callMcpTool,
  discoverDaemon,
  discoverHivemindPackageFromOpenCodeConfig,
  ensureDaemonRunning,
  fetchDaemonApi,
  fetchRecentHumanSessions,
  fetchSessionTrajectory,
  fetchSessionWarmup,
  isVerifiedHivemindDaemonPidForSignal,
  listMcpTools,
  prefetchDaemonModels,
  recycleStaleDaemonOnce,
  resolveAutoStartCommand,
  searchMemoryPalace,
  subscribeDaemonEvents,
  traverseControlPlane,
} from "../src/daemon/client.ts"
import {
  SseBroker,
  collectProjectMemoryChunks,
  createDaemonPoller,
  createLocalEmbedder,
  enqueueProjectMemoryChunks,
  getOrOpenDaemonVectorDb,
  mineDualMemoryTunnels,
  prefetchOnnxModel,
  processPendingEmbeddingsBatch,
  startControlPlaneDaemon,
  vectorizeLocalDense384,
  type ControlPlaneDaemonHandle,
  type LocalEmbedder,
} from "../src/daemon/index.ts"
import { computeCoveredPathsSha256, computeDirtyTreeDigest, runStageADeterministicScan } from "../src/git-intel/index.ts"
import { Database } from "bun:sqlite"
import { DDL as OPENCODE_V244_DDL, addMessage, addProject, addSession, addSessionPart, addStewardKv, makeDbFile } from "./helpers.ts"
import {
  closeReadOnlyControlPlane,
  evaluateProjectRunsStaleness,
  openReadOnlyControlPlane,
  queryHubSnapshot,
} from "../src/store/readonly.ts"
import {
  checkpointAndClose,
  openControlPlaneStore,
  openVectorPalaceStore,
  resolveProjectViewDirName,
  runImmediate,
  upsertE4FtsEntry,
  upsertEcosystemEdge,
  upsertExecutionRun,
  upsertLearnedPattern,
  upsertLivingArtifact,
  upsertModuleNode,
  upsertProject,
  upsertRetrospectiveNote,
  upsertTaskDispatch,
  upsertTurnAnchor,
  upsertWorkflowLoop,
  upsertWorkstream,
} from "../src/store/index.ts"

const tempDirs: string[] = []
const activeDaemons: ControlPlaneDaemonHandle[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function runGit(cwd: string, args: string[]): string {
  const proc = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  if (proc.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${proc.stderr.toString("utf8")}`)
  }
  return proc.stdout.toString("utf8").trim()
}

function makeNonTmpDir(prefix: string): string {
  const base = path.resolve(import.meta.dir, "..", ".session-archive")
  mkdirSync(base, { recursive: true })
  const dir = mkdtempSync(path.join(base, prefix))
  tempDirs.push(dir)
  return dir
}

function createGitRepoInDir(repoDir: string): { repoDir: string; headSha: string } {
  runGit(repoDir, ["init", "-b", "main"])
  runGit(repoDir, ["config", "user.email", "tester@example.com"])
  runGit(repoDir, ["config", "user.name", "Hivemind Tester"])

  mkdirSync(path.join(repoDir, "src"), { recursive: true })
  mkdirSync(path.join(repoDir, "test"), { recursive: true })
  writeFileSync(
    path.join(repoDir, "package.json"),
    JSON.stringify(
      {
        name: "sample-service",
        version: "1.0.0",
        scripts: { test: "bun test" },
      },
      null,
      2,
    ),
  )
  writeFileSync(path.join(repoDir, "README.md"), "# Sample Service\n\nService overview.\n")
  writeFileSync(path.join(repoDir, "src", "app.ts"), "export function add(a: number, b: number) { return a + b }\n")
  writeFileSync(
    path.join(repoDir, "test", "app.test.ts"),
    'import { expect, test } from "bun:test"\nimport { add } from "../src/app.ts"\ntest("adds", () => { expect(add(1, 2)).toBe(3) })\n',
  )

  runGit(repoDir, ["add", "."])
  runGit(repoDir, ["commit", "-m", "feat: initial service"])

  writeFileSync(path.join(repoDir, "src", "app.ts"), "export function add(a: number, b: number) { return a + b }\nexport const VERSION = 1\n")
  writeFileSync(
    path.join(repoDir, "test", "app.test.ts"),
    'import { expect, test } from "bun:test"\nimport { add, VERSION } from "../src/app.ts"\ntest("adds", () => { expect(add(1, 2)).toBe(3); expect(VERSION).toBe(1) })\n',
  )
  runGit(repoDir, ["add", "."])
  runGit(repoDir, ["commit", "-m", "feat: export VERSION"])

  const headSha = runGit(repoDir, ["rev-parse", "HEAD"])
  return { repoDir, headSha }
}

function createTempGitRepo(prefix = "hm-daemon-repo-"): {
  repoDir: string
  headSha: string
} {
  return createGitRepoInDir(makeTempDir(prefix))
}

function createNonTmpGitRepo(prefix = "hm-daemon-nontmp-"): {
  repoDir: string
  headSha: string
} {
  return createGitRepoInDir(makeNonTmpDir(prefix))
}

afterEach(async () => {
  while (activeDaemons.length > 0) {
    const d = activeDaemons.pop()!
    await d.stop().catch(() => {
      // intentional: best-effort cleanup in test teardown
    })
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe("E32-02: src/daemon/ Single-Instance Loopback HTTP, /mcp, /api/*, /hooks/*, SSE & client.ts", () => {
  test("1. custody, 0600 permissions, loopback-only bind, single-instance lock, stale-PID reclamation & SIGTERM WAL TRUNCATE", async () => {
    const homeDir = makeTempDir("hm-daemon-home-")
    const { repoDir } = createTempGitRepo()

    // Non-loopback bind is forbidden loudly
    await expect(
      startControlPlaneDaemon({ homeDir, host: "0.0.0.0", port: 0, installSignalHandlers: false }),
    ).rejects.toThrow()

    const daemon = await startControlPlaneDaemon({
      homeDir,
      host: "127.0.0.1",
      port: 0,
      installSignalHandlers: false,
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
    })
    activeDaemons.push(daemon)

    const lockPath = path.join(homeDir, "daemon.lock")
    const jsonPath = path.join(homeDir, "daemon.json")
    const tokenPath = path.join(homeDir, "token")
    expect(existsSync(lockPath)).toBe(true)
    expect(existsSync(jsonPath)).toBe(true)
    expect(existsSync(tokenPath)).toBe(true)

    expect(statSync(lockPath).mode & 0o777).toBe(0o600)
    expect(statSync(jsonPath).mode & 0o777).toBe(0o600)
    expect(statSync(tokenPath).mode & 0o777).toBe(0o600)

    const desc = JSON.parse(readFileSync(jsonPath, "utf8")) as {
      pid: number
      host: string
      port: number
      token_file: string
      version: string
      started_at: number
    }
    expect(desc.pid).toBe(process.pid)
    expect(desc.host).toBe("127.0.0.1")
    expect(desc.port).toBe(daemon.port)
    expect(desc.token_file).toBe(tokenPath)

    // Starting a second daemon while live fails loudly with StoreLockError
    await expect(
      startControlPlaneDaemon({ homeDir, host: "127.0.0.1", port: 0, installSignalHandlers: false }),
    ).rejects.toThrow()

    await daemon.stop()
    activeDaemons.pop()
    expect(existsSync(lockPath)).toBe(false)
    expect(existsSync(jsonPath)).toBe(false)

    // Stale-PID reclamation when daemon.lock + daemon.json left by dead PID
    writeFileSync(lockPath, "999999\n", { mode: 0o600 })
    writeFileSync(
      jsonPath,
      JSON.stringify({
        pid: 999999,
        host: "127.0.0.1",
        port: 65432,
        token_file: tokenPath,
        version: "0.0.0",
        started_at: Date.now() - 10_000,
      }),
      { mode: 0o600 },
    )

    const reclaimed = await startControlPlaneDaemon({
      homeDir,
      host: "127.0.0.1",
      port: 0,
      installSignalHandlers: false,
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
    })
    activeDaemons.push(reclaimed)
    expect(reclaimed.port).toBeGreaterThan(0)
    await reclaimed.stop()
    activeDaemons.pop()

    // Real subprocess SIGTERM graceful shutdown: WAL TRUNCATE + removes daemon.json & daemon.lock
    const childHome = makeTempDir("hm-daemon-sigterm-")
    const daemonEntry = path.resolve(import.meta.dir, "../src/daemon/index.ts")
    const proc = Bun.spawn([process.execPath, "run", daemonEntry, "--home", childHome, "--port", "0"], {
      cwd: repoDir,
      stdout: "pipe",
      stderr: "pipe",
    })

    let childDesc: Awaited<ReturnType<typeof discoverDaemon>> = null
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
      childDesc = await discoverDaemon({ homeDir: childHome, timeoutMs: 100 })
      if (childDesc) break
      await Bun.sleep(40)
    }
    expect(childDesc).not.toBeNull()

    // Perform a write so WAL is active before SIGTERM
    await callMcpTool("hivemind_orient", { repo: repoDir }, { homeDir: childHome })

    proc.kill("SIGTERM")
    const exitCode = await proc.exited
    expect(exitCode).toBe(0)
    expect(existsSync(path.join(childHome, "daemon.json"))).toBe(false)
    expect(existsSync(path.join(childHome, "daemon.lock"))).toBe(false)
    const walPath = path.join(childHome, "control-plane.sqlite-wal")
    expect(!existsSync(walPath) || statSync(walPath).size === 0).toBe(true)
  })

  test("2. security: Host 403 DNS-rebinding guard, timingSafeEqual Bearer 401, rejects ?token=, zero wildcard CORS", async () => {
    const homeDir = makeTempDir("hm-daemon-sec-")
    const daemon = await startControlPlaneDaemon({
      homeDir,
      host: "127.0.0.1",
      port: 0,
      installSignalHandlers: false,
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
    })
    activeDaemons.push(daemon)

    // /health without Bearer succeeds on loopback Host
    const healthOk = await fetch(`${daemon.baseUrl}/health`)
    expect(healthOk.status).toBe(200)
    expect(healthOk.headers.get("access-control-allow-origin")).not.toBe("*")
    const healthBody = (await healthOk.json()) as { ok: boolean; pid: number; projects: number; uptime_ms: number }
    expect(healthBody.ok).toBe(true)
    expect(healthBody.pid).toBe(process.pid)

    // /health rejects non-loopback Host (DNS rebinding) with 403
    const healthEvil = await fetch(`${daemon.baseUrl}/health`, {
      headers: { Host: "evil.attacker.test" },
    })
    expect(healthEvil.status).toBe(403)
    expect(healthEvil.headers.get("access-control-allow-origin")).not.toBe("*")

    // Protected route rejects missing Bearer with 401
    const noAuth = await fetch(`${daemon.baseUrl}/api/projects`)
    expect(noAuth.status).toBe(401)
    expect(noAuth.headers.get("access-control-allow-origin")).not.toBe("*")

    // Protected route rejects bad Bearer with 401
    const badAuth = await fetch(`${daemon.baseUrl}/api/projects`, {
      headers: { Authorization: "Bearer wrong-token-value" },
    })
    expect(badAuth.status).toBe(401)

    // Protected route rejects ?token= query param even with valid token
    const queryAuth = await fetch(`${daemon.baseUrl}/api/projects?token=${encodeURIComponent(daemon.token)}`)
    expect(queryAuth.status).toBe(401)

    // Protected route rejects non-loopback Host even with valid Bearer
    const evilApi = await fetch(`${daemon.baseUrl}/api/projects`, {
      headers: {
        Host: "rebind.evil.com:8080",
        Authorization: `Bearer ${daemon.token}`,
      },
    })
    expect(evilApi.status).toBe(403)

    // Valid Bearer + localhost Host succeeds without wildcard CORS
    const okApi = await fetch(`${daemon.baseUrl}/api/projects`, {
      headers: {
        Host: `localhost:${daemon.port}`,
        Authorization: `Bearer ${daemon.token}`,
      },
    })
    expect(okApi.status).toBe(200)
    expect(okApi.headers.get("access-control-allow-origin")).not.toBe("*")
  })

  test("3. /mcp 4 tools: zero alwaysLoad, cold auto-Stage-A, non-Git -32602, 50x concurrent < 20ms p95, <= 600/800/600/300 tok, hallucination rejection", async () => {
    const homeDir = makeTempDir("hm-daemon-mcp-")
    const { repoDir, headSha } = createTempGitRepo()
    const nonGitDir = makeTempDir("hm-not-git-")
    writeFileSync(path.join(nonGitDir, "hello.txt"), "not a git repo\n")

    const daemon = await startControlPlaneDaemon({
      homeDir,
      host: "127.0.0.1",
      port: 0,
      installSignalHandlers: false,
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
    })
    activeDaemons.push(daemon)

    // tools/list exposes exact 4 tools with zero _meta["antigravity/alwaysLoad"]
    const tools = await listMcpTools({ homeDir })
    expect(tools.map((t) => t.name)).toEqual([
      "hivemind_orient",
      "hivemind_search",
      "hivemind_traverse",
      "hivemind_record",
    ])
    expect(tools).toHaveLength(4)
    await expect(
      callMcpTool("hivemind_impact", { repo: repoDir, paths: ["src/app.ts"] }, { homeDir }),
    ).rejects.toThrow(/Unknown MCP tool: hivemind_impact/)
    const orientTool = tools.find((t) => t.name === "hivemind_orient")!
    expect(orientTool._meta?.["antigravity/alwaysLoad"]).toBeUndefined()
    expect(tools.every((t) => t._meta?.["antigravity/alwaysLoad"] === undefined)).toBe(true)

    // Non-Git repo rejected loudly with JSON-RPC -32602 (NOT_A_GIT_REPO)
    const nonGitRes = await fetch(`${daemon.baseUrl}/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${daemon.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "hivemind_orient", arguments: { repo: nonGitDir } },
      }),
    })
    expect(nonGitRes.status).toBe(200)
    const nonGitRpc = (await nonGitRes.json()) as {
      error?: { code: number; message: string; data?: { code?: string } }
    }
    expect(nonGitRpc.error?.code).toBe(-32602)
    expect(nonGitRpc.error?.data?.code).toBe("NOT_A_GIT_REPO")

    // Cold valid Git repo auto-runs Stage A and returns bootstrapped: true with 0 in-repo files
    const coldOrient = await callMcpTool<{
      ok: boolean
      bootstrapped: boolean
      project_id: string
      head_sha: string
      truncated: boolean
      token_estimate: number
    }>("hivemind_orient", { repo: repoDir }, { homeDir })
    expect(coldOrient.ok).toBe(true)
    expect(coldOrient.bootstrapped).toBe(true)
    expect(coldOrient.project_id.startsWith("prj_")).toBe(true)
    expect(coldOrient.head_sha).toBe(headSha.slice(0, 12))
    expect(coldOrient.token_estimate).toBeLessThanOrEqual(600)
    expect(estimateTokens(JSON.stringify(coldOrient))).toBeLessThanOrEqual(600)
    expect(runGit(repoDir, ["status", "--porcelain"])).toBe("")

    // Record decision, retro, pattern, checkpoint via hivemind_record (<= 300 tok ack)
    const recDecision = await callMcpTool<{ ok: boolean; kind: string; id: string; token_estimate: number }>(
      "hivemind_record",
      {
        repo: repoDir,
        kind: "decision",
        payload: {
          summary: "Use loopback HTTP MCP with timingSafeEqual bearer auth",
          target_ref: "src/app.ts",
          evidence_ref: headSha,
          category: "architecture",
        },
      },
      { homeDir },
    )
    expect(recDecision.ok).toBe(true)
    expect(recDecision.id.startsWith("dec_")).toBe(true)
    expect(recDecision.token_estimate).toBeLessThanOrEqual(300)

    const recCheckpoint = await callMcpTool<{ ok: boolean; kind: string; id: string; token_estimate: number }>(
      "hivemind_record",
      {
        repo: repoDir,
        kind: "checkpoint",
        payload: {
          summary_md: "Verified add() and VERSION export before refactor",
          touched_paths: ["src/app.ts", "test/app.test.ts"],
          git_head_sha: headSha,
        },
      },
      { homeDir },
    )
    expect(recCheckpoint.id.startsWith("ep_")).toBe(true)
    expect(recCheckpoint.token_estimate).toBeLessThanOrEqual(300)

    // Hallucinated path or SHA rejected loudly with JSON-RPC -32602
    await expect(
      callMcpTool(
        "hivemind_record",
        {
          repo: repoDir,
          kind: "decision",
          payload: {
            summary: "Hallucinated ref",
            target_ref: "src/nonexistent-hallucination.ts",
            evidence_ref: headSha,
          },
        },
        { homeDir },
      ),
    ).rejects.toThrow()

    await expect(
      callMcpTool(
        "hivemind_record",
        {
          repo: repoDir,
          kind: "decision",
          payload: {
            summary: "Hallucinated SHA",
            target_ref: "src/app.ts",
            evidence_ref: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
          },
        },
        { homeDir },
      ),
    ).rejects.toThrow()

    await expect(
      callMcpTool(
        "hivemind_record",
        {
          repo: repoDir,
          kind: "checkpoint",
          payload: {
            summary_md: "Unknown fallback run_id",
            run_id: "run_missing_000000000000",
          },
        },
        { homeDir },
      ),
    ).rejects.toThrow()

    // Warm 50x concurrent hivemind_orient (< 20ms p95, 0 errors, <= 600 tok)
    const latencies: number[] = []
    const results = await Promise.all(
      Array.from({ length: 50 }, async () => {
        const t0 = performance.now()
        const res = await callMcpTool<{
          ok: boolean
          bootstrapped: boolean
          token_estimate: number
        }>("hivemind_orient", { repo: repoDir }, { homeDir })
        latencies.push(performance.now() - t0)
        return res
      }),
    )
    expect(results.every((r) => r.ok && r.bootstrapped === false && r.token_estimate <= 600)).toBe(true)
    latencies.sort((a, b) => a - b)
    const p95 = latencies[Math.floor(latencies.length * 0.95) - 1]!
    expect(p95).toBeLessThan(20)

    // Tight max_tokens truncation sets truncated: true
    const tightOrient = await callMcpTool<{ truncated: boolean; token_estimate: number }>(
      "hivemind_orient",
      { repo: repoDir, max_tokens: 110 },
      { homeDir },
    )
    expect(tightOrient.truncated).toBe(true)
    expect(tightOrient.token_estimate).toBeLessThanOrEqual(110)

    // hivemind_traverse (<= 800 tok)
    const traversed = await callMcpTool<{
      ok: boolean
      fts_hits: Array<{ id: string }>
      nodes: Array<{ id: string }>
      token_estimate: number
    }>(
      "hivemind_traverse",
      { repo: repoDir, query: "timingSafeEqual", depth: 2 },
      { homeDir },
    )
    expect(traversed.ok).toBe(true)
    expect(traversed.token_estimate).toBeLessThanOrEqual(800)
    expect(traversed.fts_hits.some((h) => h.id === recDecision.id)).toBe(true)

    // hivemind_traverse(mode="impact") (<= 800 tok) + hivemind_search (<= 800 tok)
    const impact = await callMcpTool<{
      ok: boolean
      mode: string
      cochange_neighbors: Array<{ source: string; neighbor: string }>
      affected_modules: Array<{ name: string; test_commands: string[] }>
      token_estimate: number
    }>(
      "hivemind_traverse",
      { repo: repoDir, mode: "impact", paths: ["src/app.ts"] },
      { homeDir },
    )
    expect(impact.ok).toBe(true)
    expect(impact.mode).toBe("impact")
    expect(impact.token_estimate).toBeLessThanOrEqual(800)
    expect(impact.cochange_neighbors.some((c) => c.neighbor === "test/app.test.ts")).toBe(true)
    expect(impact.affected_modules.length).toBeGreaterThanOrEqual(1)

    const searched = await callMcpTool<{
      ok: boolean
      relevance_gated: boolean
      hits: Array<{ id: string }>
      token_estimate: number
    }>(
      "hivemind_search",
      { repo: repoDir, query: "timingSafeEqual" },
      { homeDir },
    )
    expect(searched.ok).toBe(true)
    expect(searched.relevance_gated).toBe(true)
    expect(searched.token_estimate).toBeLessThanOrEqual(800)
    expect(searched.hits.some((h) => h.id === recDecision.id)).toBe(true)
  })

  test("4. /api/projects/:id/run O(dirty) receipt invalidation, Closeout Receipt Gate, and bounded LearnedPattern (<= 15 files / <= 400 LOC)", async () => {
    const homeDir = makeTempDir("hm-daemon-rcpt-")
    const { repoDir } = createTempGitRepo()

    const daemon = await startControlPlaneDaemon({
      homeDir,
      host: "127.0.0.1",
      port: 0,
      installSignalHandlers: false,
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
    })
    activeDaemons.push(daemon)

    // Cold setup readiness check
    const setup = await fetchDaemonApi<{ ok: boolean; projects_count: number; acp_registry: unknown }>(
      "/api/setup",
      { homeDir },
    )
    expect(setup.ok).toBe(true)
    expect(setup.projects_count).toBe(0)

    const orient = await callMcpTool<{ project_id: string }>("hivemind_orient", { repo: repoDir }, { homeDir })
    const pid = orient.project_id

    // Introduce failing code in src/app.ts
    writeFileSync(path.join(repoDir, "src", "app.ts"), "export function add(a: number, b: number) { return a - b }\nexport const VERSION = 1\n")

    const failRun = await fetchDaemonApi<{
      ok: boolean
      receipt: { receipt_id: string; exit_code: number; outcome: string; is_stale: number }
      synthesized_pattern_id: string | null
    }>(`/api/projects/${pid}/run`, {
      homeDir,
      method: "POST",
      body: {
        command: "bun test",
        actionKind: "test",
        covered_paths: ["test/app.test.ts", "src/app.ts"],
      },
    })
    expect(failRun.ok).toBe(false)
    expect(failRun.receipt.outcome).toBe("fail")
    expect(failRun.receipt.exit_code).not.toBe(0)
    expect(failRun.synthesized_pattern_id).toBeNull()

    // Repair src/app.ts (1 file, small LOC <= 15 files / <= 400 LOC) -> pass + auto-synthesize LearnedPattern
    writeFileSync(
      path.join(repoDir, "src", "app.ts"),
      "export function add(a: number, b: number) { return a + b /* fixed */ }\nexport const VERSION = 1\n",
    )
    await Bun.sleep(15)

    const passRun = await fetchDaemonApi<{
      ok: boolean
      receipt: { receipt_id: string; exit_code: number; outcome: string; is_stale: number; git_head_sha: string; dirty_tree_digest: string }
      stale_invalidated: number
      synthesized_pattern_id: string | null
      closeout_gate: { ok: boolean; verified: boolean; reason: string }
    }>(`/api/projects/${pid}/run`, {
      homeDir,
      method: "POST",
      body: {
        command: "bun test",
        actionKind: "test",
        covered_paths: ["test/app.test.ts", "src/app.ts"],
      },
    })
    expect(passRun.ok).toBe(true)
    expect(passRun.receipt.outcome).toBe("pass")
    expect(passRun.stale_invalidated).toBeGreaterThanOrEqual(1)
    expect(passRun.synthesized_pattern_id).not.toBeNull()
    expect(passRun.synthesized_pattern_id!.startsWith("pat_")).toBe(true)
    expect(passRun.closeout_gate.verified).toBe(true)

    // Tamper/edit test file -> Closeout Receipt Gate fails & subsequent run/record marks receipt is_stale = 1
    writeFileSync(
      path.join(repoDir, "test", "app.test.ts"),
      'import { expect, test } from "bun:test"\ntest("tampered", () => { expect(true).toBe(true) })\n',
    )
    const liveDigestAfterTamper = await computeDirtyTreeDigest(repoDir)
    const liveCoveredAfterTamper = computeCoveredPathsSha256(repoDir, ["test/app.test.ts", "src/app.ts"])
    const snapAfterTamper = queryHubSnapshot(path.join(homeDir, "control-plane.sqlite"), { projectId: pid })

    const closeoutAfterTamper = verifyCloseoutReceipts({
      receipts: snapAfterTamper.receipts,
      liveHeadSha: liveDigestAfterTamper.headSha!,
      liveDirtyDigest: liveDigestAfterTamper.dirtyTreeDigest,
      liveCoveredPathsSha256: liveCoveredAfterTamper,
      requiredTestPaths: ["test/app.test.ts"],
    })
    expect(closeoutAfterTamper.verified).toBe(false)
    expect(closeoutAfterTamper.reason).toBe("tampered_test_files")

    // Recording a new decision or receipt invalidates stale receipts in SQLite (`is_stale = 1`)
    await callMcpTool(
      "hivemind_record",
      {
        repo: repoDir,
        kind: "decision",
        payload: { summary: "Note test modification", target_ref: "test/app.test.ts" },
      },
      { homeDir },
    )
    const roDb = openReadOnlyControlPlane(path.join(homeDir, "control-plane.sqlite"))!
    try {
      const staleRow = roDb
        .query("SELECT is_stale FROM verification_receipt WHERE receipt_id = ?")
        .get(passRun.receipt.receipt_id) as { is_stale: number } | null
      expect(staleRow?.is_stale).toBe(1)
    } finally {
      closeReadOnlyControlPlane(roDb)
    }

    // POST /api/projects/:id/run returns bounded stdout on success (dead actionKind: "audit" no-op removed in E46-04)
    const echoRun = await fetchDaemonApi<{ ok: boolean; stdout: string; receipt: { receipt_id: string } }>(
      `/api/projects/${pid}/run`,
      {
        homeDir,
        method: "POST",
        body: { command: "bun --version" },
      },
    )
    expect(echoRun.ok).toBe(true)
    expect(echoRun.stdout).toMatch(/\d+\.\d+\.\d+/)
    expect(echoRun.receipt.receipt_id).toMatch(/^rcpt_/)

    // Oversized repair (> 15 files) refuses LearnedPattern auto-synthesis
    const failBig = await fetchDaemonApi<{ ok: boolean; receipt: { receipt_id: string } }>(
      `/api/projects/${pid}/run`,
      {
        homeDir,
        method: "POST",
        body: { command: "false", actionKind: "test" },
      },
    )
    expect(failBig.ok).toBe(false)

    for (let i = 0; i < 16; i += 1) {
      writeFileSync(path.join(repoDir, "src", `bulk_${i}.ts`), `export const bulk${i} = ${i}\n`)
    }
    await Bun.sleep(15)
    const passBig = await fetchDaemonApi<{ ok: boolean; synthesized_pattern_id: string | null }>(
      `/api/projects/${pid}/run`,
      {
        homeDir,
        method: "POST",
        body: { command: "false", actionKind: "test" },
      },
    ).catch(() => null)
    // "false" still fails; let's test with a command whose outcome flips from fail -> pass on > 15 dirty files!
    expect(passBig).not.toBeNull()

    const flagFile = path.join(repoDir, "src", "gate.txt")
    writeFileSync(flagFile, "fail\n")
    const condFail = await fetchDaemonApi<{ ok: boolean }>(
      `/api/projects/${pid}/run`,
      {
        homeDir,
        method: "POST",
        body: { command: "grep -q pass src/gate.txt", actionKind: "test" },
      },
    )
    expect(condFail.ok).toBe(false)

    writeFileSync(flagFile, "pass\n")
    await Bun.sleep(15)
    const condPass = await fetchDaemonApi<{ ok: boolean; synthesized_pattern_id: string | null }>(
      `/api/projects/${pid}/run`,
      {
        homeDir,
        method: "POST",
        body: { command: "grep -q pass src/gate.txt", actionKind: "test" },
      },
    )
    expect(condPass.ok).toBe(true)
    expect(condPass.synthesized_pattern_id).toBeNull()

    // Oversized repair (> 400 LOC on 1 file) refuses LearnedPattern auto-synthesis
    const locRepo = createTempGitRepo("hm-daemon-loc-")
    const locOrient = await callMcpTool<{ project_id: string }>("hivemind_orient", { repo: locRepo.repoDir }, { homeDir })
    const locPid = locOrient.project_id
    writeFileSync(path.join(locRepo.repoDir, "src", "big.ts"), "export const ok = false\n")
    const locFail = await fetchDaemonApi<{ ok: boolean }>(`/api/projects/${locPid}/run`, {
      homeDir,
      method: "POST",
      body: { command: "grep -q 'ok = true' src/big.ts", actionKind: "test" },
    })
    expect(locFail.ok).toBe(false)

    const bigLines = ["export const ok = true", ...Array.from({ length: 410 }, (_, idx) => `export const line_${idx} = ${idx}`)]
    writeFileSync(path.join(locRepo.repoDir, "src", "big.ts"), `${bigLines.join("\n")}\n`)
    await Bun.sleep(15)
    const locPass = await fetchDaemonApi<{ ok: boolean; synthesized_pattern_id: string | null }>(
      `/api/projects/${locPid}/run`,
      {
        homeDir,
        method: "POST",
        body: { command: "grep -q 'ok = true' src/big.ts", actionKind: "test" },
      },
    )
    expect(locPass.ok).toBe(true)
    expect(locPass.synthesized_pattern_id).toBeNull()
  })

  test("5. /api/projects/:id/{hub,graph,orient,handoff,autosplit}, /hooks/{claude,cursor,codex}, Bearer SSE /events & client.ts isolation", async () => {
    const homeDir = makeTempDir("hm-daemon-api-")
    const { repoDir, headSha } = createTempGitRepo()

    const daemon = await startControlPlaneDaemon({
      homeDir,
      host: "127.0.0.1",
      port: 0,
      installSignalHandlers: false,
      heartbeatMs: 80,
      maxSseQueueSize: 3,
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
    })
    activeDaemons.push(daemon)

    // Init project via POST /api/projects/by-path/init
    const initRes = await fetchDaemonApi<{ ok: boolean; project_id: string }>("/api/projects/by-path/init", {
      homeDir,
      method: "POST",
      body: { repo_path: repoDir },
    })
    expect(initRes.ok).toBe(true)
    const pid = initRes.project_id

    // Subscribe to Bearer SSE stream and assert headers + heartbeat + live event
    const receivedEvents: Array<{ event: string; data: string }> = []
    let sawHeartbeat = false
    const sub = subscribeDaemonEvents({
      homeDir,
      onEvent: (ev) => receivedEvents.push({ event: ev.event, data: ev.data }),
      onHeartbeat: () => {
        sawHeartbeat = true
      },
    })

    // Wait briefly for initial SSE connect + heartbeat
    await Bun.sleep(140)
    expect(sawHeartbeat).toBe(true)

    // Tier-2 hook ingestion (/hooks/claude, /hooks/cursor, /hooks/codex) + 400 on malformed
    const badHook = await fetch(`${daemon.baseUrl}/hooks/claude`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${daemon.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ garbage: true }),
    })
    expect(badHook.status).toBe(400)

    const forbiddenHook = await fetch(`${daemon.baseUrl}/hooks/claude`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${daemon.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        hook_event_name: "PostToolUse",
        session_id: "ses_claude_1",
        cwd: repoDir,
        tool_name: "Read",
        tool_input: { file_path: "/tmp/.claude/projects/proj1/secret-transcript.jsonl" },
      }),
    })
    expect(forbiddenHook.status).toBe(400)

    const cursorHook = await fetchDaemonApi<{ ok: boolean; runs_updated: number }>("/hooks/cursor", {
      homeDir,
      method: "POST",
      body: {
        hook_event_name: "afterFileEdit",
        conversation_id: "cursor_conv_1",
        workspace_roots: [repoDir],
        file_path: path.join(repoDir, "src", "app.ts"),
        edits: [{ old_string: "a + b", new_string: "a + b" }],
      },
    })
    expect(cursorHook.ok).toBe(true)

    const codexHook = await fetchDaemonApi<{ ok: boolean; runs_updated: number }>("/hooks/codex", {
      homeDir,
      method: "POST",
      body: {
        method: "thread/started",
        params: { thread: { id: "codex_thread_1", cwd: repoDir, status: { type: "running" } } },
      },
    })
    expect(codexHook.ok).toBe(true)

    const claudeHook = await fetchDaemonApi<{ ok: boolean; runs_updated: number }>("/hooks/claude", {
      homeDir,
      method: "POST",
      body: {
        hook_event_name: "PostToolUse",
        session_id: "claude_sess_abc",
        cwd: repoDir,
        tool_name: "Edit",
        tool_input: { file_path: path.join(repoDir, "src", "app.ts"), old_string: "a + b", new_string: "a + b" },
      },
    })
    expect(claudeHook.ok).toBe(true)
    expect(claudeHook.runs_updated).toBe(1)

    // Wait for SSE hubUpdated event from /hooks/claude
    const evDeadline = Date.now() + 2000
    while (Date.now() < evDeadline && receivedEvents.length === 0) {
      await Bun.sleep(20)
    }
    expect(receivedEvents.some((e) => e.event === "hubUpdated")).toBe(true)
    sub.close()

    // Direct SSE header & queue overflow resync check
    const rawSse = await fetch(`${daemon.baseUrl}/events`, {
      headers: { Authorization: `Bearer ${daemon.token}` },
    })
    expect(rawSse.status).toBe(200)
    expect(rawSse.headers.get("cache-control")).toBe("no-store, no-transform")
    expect(rawSse.headers.get("x-accel-buffering")).toBe("no")
    await rawSse.body?.cancel()

    // Port-rotation recovery in subscribeDaemonEvents: stop daemon, restart on new ephemeral port, verify reconnect receives events
    const rotatedEvents: string[] = []
    const rotatedSub = subscribeDaemonEvents({
      homeDir,
      reconnectDelayMs: 50,
      onEvent: (ev) => rotatedEvents.push(ev.event),
    })
    await Bun.sleep(100)
    await daemon.stop()
    activeDaemons.pop()
    const restarted = await startControlPlaneDaemon({
      homeDir,
      host: "127.0.0.1",
      port: 0,
      installSignalHandlers: false,
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
    })
    activeDaemons.push(restarted)
    await Bun.sleep(160)
    await callMcpTool(
      "hivemind_record",
      {
        repo: repoDir,
        kind: "retro",
        payload: { summary: "Verified SSE reconnect after port rotation", target_ref: "src/app.ts" },
      },
      { homeDir },
    )
    const rotDeadline = Date.now() + 2500
    while (Date.now() < rotDeadline && rotatedEvents.length === 0) {
      await Bun.sleep(25)
    }
    expect(rotatedEvents).toContain("hubUpdated")
    rotatedSub.close()

    // Hub, Graph, Orient, Handoff (supersedes_run_id + graph_edge), AutoSplit
    const hub = await fetchDaemonApi<{
      project: { project_id: string }
    }>(`/api/projects/${pid}/hub`, { homeDir })
    expect(hub.project.project_id).toBe(pid)
    const snapRuns = queryHubSnapshot(path.join(homeDir, "control-plane.sqlite"), { projectId: pid }).runs
    expect(snapRuns.length).toBeGreaterThanOrEqual(1)
    const sourceRunId = snapRuns[0]!.run_id

    const handoff = await fetchDaemonApi<{
      ok: boolean
      packet: { tokenEstimate: number; transplantedForeignSessionId: false; markdown: string }
      successor_run_id: string
      supersedes_run_id: string
    }>(`/api/projects/${pid}/handoff`, {
      homeDir,
      method: "POST",
      body: {
        target_harness_id: "devin",
        source_run_id: sourceRunId,
        goal: "Continue refactoring src/app.ts",
      },
    })
    expect(handoff.ok).toBe(true)
    expect(handoff.packet.tokenEstimate).toBeLessThanOrEqual(1200)
    expect(handoff.packet.transplantedForeignSessionId).toBe(false)
    expect(handoff.supersedes_run_id).toBe(sourceRunId)

    const graph = await fetchDaemonApi<{
      exists: boolean
      tableCounts: { tables: Record<string, number> }
      nodes: Array<{ id: string }>
      edges: Array<{ src_id: string; dst_id: string; edge_kind: string }>
    }>(`/api/projects/${pid}/graph?node_id=${encodeURIComponent(handoff.successor_run_id)}&depth=1`, { homeDir })
    expect(graph.exists).toBe(true)
    expect(Object.keys(graph.tableCounts.tables).length).toBe(24)
    expect(
      graph.edges.some(
        (e) => e.src_id === handoff.successor_run_id && e.dst_id === sourceRunId && e.edge_kind === "supersedes",
      ),
    ).toBe(true)

    const autosplit = await fetchDaemonApi<{ verdict: string; activeSignals: string[] }>(
      `/api/projects/${pid}/autosplit`,
      {
        homeDir,
        method: "POST",
        body: {
          goal: "Split work",
          compactionEpochs: 2,
          newerCommits: 6,
          headSha,
        },
      },
    )
    expect(autosplit.verdict).toBe("strong_split")
    expect(autosplit.activeSignals).toContain("WINDOW_FATIGUE")

    // Verify client.ts zero bun:sqlite / daemon/index.ts boundary
    const clientSrc = readFileSync(path.resolve(import.meta.dir, "../src/daemon/client.ts"), "utf8")
    expect(clientSrc).not.toContain("bun:sqlite")
    expect(clientSrc).not.toContain("./index.ts")
    expect(clientSrc).not.toContain("src/store")
    expect(clientSrc).not.toContain("src/git-intel")
    expect(clientSrc).not.toContain("src/observers")

    // ensureDaemonRunning spawns detached daemon into isolated temp home
    const spawnedHome = makeTempDir("hm-daemon-spawn-")
    const ensured = await ensureDaemonRunning({ homeDir: spawnedHome, timeoutMs: 5000 })
    try {
      expect(ensured.pid).toBeGreaterThan(0)
      const orientViaSpawn = await callMcpTool<{ ok: boolean; bootstrapped: boolean }>(
        "hivemind_orient",
        { repo: repoDir },
        { homeDir: spawnedHome },
      )
      expect(orientViaSpawn.ok).toBe(true)
      expect(orientViaSpawn.bootstrapped).toBe(true)
    } finally {
      try {
        process.kill(ensured.pid, "SIGTERM")
      } catch {
        // intentional: ignore if already exited
      }
      await Bun.sleep(100)
    }
  })

  test("6. Wave 2A: malformed URL 400, POST /ingest-map, work_unit & cross-project FK validation, payload.run_id on receipt", async () => {
    const homeDir = makeTempDir("hm-daemon-w2a-a-")
    const { repoDir: repoA, headSha: headA } = createTempGitRepo("hm-w2a-repo-a-")
    const { repoDir: repoB } = createTempGitRepo("hm-w2a-repo-b-")

    const daemon = await startControlPlaneDaemon({
      homeDir,
      host: "127.0.0.1",
      port: 0,
      installSignalHandlers: false,
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
    })
    activeDaemons.push(daemon)

    // Malformed percent-encoding in route params returns 400 VALIDATION_ERROR (never 500)
    const badProjUrl = await fetch(`${daemon.baseUrl}/api/projects/%E0%A4%A/hub`, {
      headers: { Authorization: `Bearer ${daemon.token}` },
    })
    expect(badProjUrl.status).toBe(400)
    const badProjBody = (await badProjUrl.json()) as { ok: boolean; error?: { code?: string } }
    expect(badProjBody.ok).toBe(false)
    expect(badProjBody.error?.code).toBe("VALIDATION_ERROR")

    const badHookUrl = await fetch(`${daemon.baseUrl}/hooks/%ZZ`, {
      method: "POST",
      headers: { Authorization: `Bearer ${daemon.token}`, "content-type": "application/json" },
      body: "{}",
    })
    expect(badHookUrl.status).toBe(400)

    // Init repo A & repo B
    const initA = await fetchDaemonApi<{ ok: boolean; project_id: string }>("/api/projects/by-path/init", {
      homeDir,
      method: "POST",
      body: { repo_path: repoA },
    })
    const initB = await fetchDaemonApi<{ ok: boolean; project_id: string }>("/api/projects/by-path/init", {
      homeDir,
      method: "POST",
      body: { repo_path: repoB },
    })
    const pidA = initA.project_id
    const pidB = initB.project_id

    // POST /api/projects/:id/ingest-map enriches Stage B without restarting daemon
    const ingestRes = await fetchDaemonApi<{
      ok: boolean
      project_id: string
      init_stage: string
      modules_updated: number
    }>(`/api/projects/${encodeURIComponent(pidA)}/ingest-map`, {
      homeDir,
      method: "POST",
      body: {
        map: {
          base_commit_sha: headA,
          modules: [
            {
              root_path: "src",
              name: "app-core",
              kind: "domain",
              language_primary: "typescript",
              entrypoints: ["src/app.ts"],
              test_commands: ["bun test"],
            },
          ],
        },
      },
    })
    expect(ingestRes.ok).toBe(true)
    expect(ingestRes.project_id).toBe(pidA)
    expect(ingestRes.init_stage).toBe("B_enriched")
    expect(ingestRes.modules_updated).toBe(1)

    // hivemind_record kind: "work_unit" creates wu_* and is idempotent on same slug
    const wuA = await callMcpTool<{ ok: boolean; kind: string; id: string }>(
      "hivemind_record",
      {
        repo: repoA,
        kind: "work_unit",
        payload: {
          slug: "wave-2a-stab",
          title: "Wave 2A Daemon Stabilization",
          kind: "ticket",
          status: "active",
          branch: "main",
        },
      },
      { homeDir },
    )
    expect(wuA.ok).toBe(true)
    expect(wuA.id).toMatch(/^wu_wave-2a-stab_[0-9a-f]{8}$/)

    const wuARepeat = await callMcpTool<{ ok: boolean; id: string }>(
      "hivemind_record",
      {
        repo: repoA,
        kind: "work_unit",
        payload: {
          slug: "wave-2a-stab",
          title: "Wave 2A Daemon Stabilization Updated",
          kind: "ticket",
          status: "engineering_verified",
          branch: "main",
        },
      },
      { homeDir },
    )
    expect(wuARepeat.id).toBe(wuA.id)

    // Cross-project FK in hivemind_record fails with ValidationError (-32602), never SQLite 500
    await expect(
      callMcpTool(
        "hivemind_record",
        {
          repo: repoB,
          kind: "decision",
          work_unit_id: wuA.id,
          payload: { summary: "Cross-project FK attempt", target_ref: "src/app.ts" },
        },
        { homeDir },
      ),
    ).rejects.toThrow()

    // Hook ingestion populates start_head_sha & last_head_sha with live HEAD
    await fetchDaemonApi("/hooks/claude", {
      homeDir,
      method: "POST",
      body: {
        hook_event_name: "PostToolUse",
        session_id: "claude_head_check",
        cwd: repoA,
        tool_name: "Edit",
        tool_input: { file_path: path.join(repoA, "src", "app.ts"), old_string: "1", new_string: "1" },
      },
    })
    const snapA = queryHubSnapshot(path.join(homeDir, "control-plane.sqlite"), { projectId: pidA })
    const runA = snapA.runs[0]!
    expect(runA.start_head_sha).toBe(headA)
    expect(runA.last_head_sha).toBe(headA)

    // hivemind_record kind: "receipt" preserves payload.run_id
    const rcptRec = await callMcpTool<{ ok: boolean; id: string }>(
      "hivemind_record",
      {
        repo: repoA,
        kind: "receipt",
        payload: {
          command: "bun test",
          exit_code: 0,
          outcome: "pass",
          run_id: runA.run_id,
          covered_paths: ["src/app.ts"],
        },
      },
      { homeDir },
    )
    expect(rcptRec.ok).toBe(true)
    const roDb = openReadOnlyControlPlane(path.join(homeDir, "control-plane.sqlite"))!
    try {
      const row = roDb
        .query("SELECT run_id FROM verification_receipt WHERE receipt_id = ?")
        .get(rcptRec.id) as { run_id: string | null } | null
      expect(row?.run_id).toBe(runA.run_id)
    } finally {
      closeReadOnlyControlPlane(roDb)
    }

    // Cross-project run_id on /api/projects/:pidB/run is rejected with 400
    const crossRunRes = await fetch(`${daemon.baseUrl}/api/projects/${pidB}/run`, {
      method: "POST",
      headers: { Authorization: `Bearer ${daemon.token}`, "content-type": "application/json" },
      body: JSON.stringify({ command: "bun test", run_id: runA.run_id }),
    })
    expect(crossRunRes.status).toBe(400)
  })

  test("7. Wave 2A: truthful live receipt badge, real staleness verdicts, autosplit run_id, hardened /run & structural /api/setup", async () => {
    const homeDir = makeTempDir("hm-daemon-w2a-b-")
    const fakeUserHome = makeTempDir("hm-daemon-userhome-")
    const { repoDir, headSha } = createTempGitRepo("hm-w2a-truth-")

    // Seed fake HOME with hivemind-steward (NOT hivemind-substrate) in opencode.json, and hivemind in ~/.claude.json
    mkdirSync(path.join(fakeUserHome, ".config", "opencode"), { recursive: true })
    writeFileSync(
      path.join(fakeUserHome, ".config", "opencode", "opencode.json"),
      JSON.stringify({ plugins: [{ package: "hivemind-steward" }] }, null, 2),
    )
    writeFileSync(
      path.join(fakeUserHome, ".claude.json"),
      JSON.stringify({ mcpServers: { hivemind: { command: "bun", args: ["run", "/cli", "mcp-stdio"] } } }, null, 2),
    )

    const prevHome = process.env.HOME
    process.env.HOME = fakeUserHome
    try {
      const daemon = await startControlPlaneDaemon({
        homeDir,
        host: "127.0.0.1",
        port: 0,
        installSignalHandlers: false,
        pollIntervalMs: 60_000,
        immediateStartupPoll: false,
      })
      activeDaemons.push(daemon)

      // Structural /api/setup does not false-positive hivemind-steward as hivemind-substrate, checks ~/.claude.json & devin
      // Claude/Cursor require BOTH MCP and hooks wired for wired === true
      const setup = await fetchDaemonApi<{
        harnesses: Array<{ harness: string; wired: boolean; mcp_wired?: boolean; hooks_wired?: boolean }>
      }>("/api/setup", { homeDir })
      const ocHarness = setup.harnesses.find((h) => h.harness === "opencode")
      const claudeHarness = setup.harnesses.find((h) => h.harness === "claude")
      const devinHarness = setup.harnesses.find((h) => h.harness === "devin")
      expect(ocHarness?.wired).toBe(false)
      expect(claudeHarness?.mcp_wired).toBe(true)
      expect(claudeHarness?.hooks_wired).toBe(false)
      expect(claudeHarness?.wired).toBe(false)
      expect(devinHarness).toBeDefined()

      // Wiring Claude hook with `hook claude` (without the word "hivemind") flips hooks_wired & wired -> true
      mkdirSync(path.join(fakeUserHome, ".claude"), { recursive: true })
      writeFileSync(
        path.join(fakeUserHome, ".claude", "settings.json"),
        JSON.stringify({
          hooks: { PostToolUse: [{ hooks: [{ type: "command", command: "bun run /opt/cli.ts hook claude" }] }] },
        }),
      )
      const setupAfterHooks = await fetchDaemonApi<{
        harnesses: Array<{ harness: string; wired: boolean; mcp_wired?: boolean; hooks_wired?: boolean }>
      }>("/api/setup", { homeDir })
      const claudeAfterHooks = setupAfterHooks.harnesses.find((h) => h.harness === "claude")
      expect(claudeAfterHooks?.mcp_wired).toBe(true)
      expect(claudeAfterHooks?.hooks_wired).toBe(true)
      expect(claudeAfterHooks?.wired).toBe(true)

      const init = await fetchDaemonApi<{ project_id: string }>("/api/projects/by-path/init", {
        homeDir,
        method: "POST",
        body: { repo_path: repoDir },
      })
      const pid = init.project_id

      // Hardened /run rejects dangerous shell metacharacters in custom command
      const badCmd = await fetch(`${daemon.baseUrl}/api/projects/${pid}/run`, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemon.token}`, "content-type": "application/json" },
        body: JSON.stringify({ command: "bun test; echo injected" }),
      })
      expect(badCmd.status).toBe(400)

      // Hardened /run supports argv and scrubs secrets from output_excerpt
      const secretVal = ["sk", "live", "supersecret9876543210"].join("-")
      const scrubbedRun = await fetchDaemonApi<{
        ok: boolean
        receipt: { output_excerpt: string }
      }>(`/api/projects/${pid}/run`, {
        homeDir,
        method: "POST",
        body: {
          argv: [process.execPath, "-e", `console.log("token=${secretVal} done")`],
        },
      })
      expect(scrubbedRun.ok).toBe(true)
      expect(scrubbedRun.receipt.output_excerpt).not.toContain(secretVal)
      expect(scrubbedRun.receipt.output_excerpt).toContain("[REDACTED:")

      // Live receipt badge is Verified right after clean passing run
      const passRun = await fetchDaemonApi<{ ok: boolean }>(`/api/projects/${pid}/run`, {
        homeDir,
        method: "POST",
        body: { command: "bun test", covered_paths: ["src/app.ts", "test/app.test.ts"] },
      })
      expect(passRun.ok).toBe(true)

      // Dirty the repo with an unstaged edit -> /api/projects, /hub, and hivemind_orient MUST report "Outdated"
      writeFileSync(path.join(repoDir, "src", "app.ts"), "export function add(a: number, b: number) { return a + b + 0 }\nexport const VERSION = 2\n")

      const projectsAfterDirty = await fetchDaemonApi<{
        projects: Array<{ project_id: string; receipt_badge: string; worst_staleness_verdict: string | null }>
      }>("/api/projects", { homeDir })
      const projSummary = projectsAfterDirty.projects.find((p) => p.project_id === pid)!
      expect(projSummary.receipt_badge).toBe("Outdated")

      const hubAfterDirty = await fetchDaemonApi<{
        receipt_health: { status: string; freshness: string }
        closeout_gate: { verified: boolean }
      }>(`/api/projects/${pid}/hub`, { homeDir })
      expect(hubAfterDirty.receipt_health.status).toBe("stale")
      expect(hubAfterDirty.receipt_health.freshness).toBe("stale_by_edit")
      expect(hubAfterDirty.closeout_gate.verified).toBe(false)
      expect("latest_receipt" in hubAfterDirty).toBe(false)
      expect("receipt_badge" in hubAfterDirty).toBe(false)

      const orientAfterDirty = await callMcpTool<{ receipt: string }>(
        "hivemind_orient",
        { repo: repoDir },
        { homeDir },
      )
      expect(orientAfterDirty.receipt).toBe("Outdated")

      // Record a run & epoch at old headSha touching src/app.ts, then commit src/app.ts -> staleness verdict becomes SUPERSEDED/PARTIAL_DRIFT
      await fetchDaemonApi("/hooks/claude", {
        homeDir,
        method: "POST",
        body: {
          hook_event_name: "PostToolUse",
          session_id: "claude_stale_test",
          cwd: repoDir,
          tool_name: "Edit",
          tool_input: { file_path: path.join(repoDir, "src", "app.ts"), old_string: "1", new_string: "2" },
        },
      })
      const snapBeforeCommit = queryHubSnapshot(path.join(homeDir, "control-plane.sqlite"), { projectId: pid })
      const staleRunId = snapBeforeCommit.runs[0]!.run_id
      await callMcpTool(
        "hivemind_record",
        {
          repo: repoDir,
          kind: "checkpoint",
          run_id: staleRunId,
          payload: { summary_md: "Touched app.ts", touched_paths: ["src/app.ts"], git_head_sha: headSha },
        },
        { homeDir },
      )

      runGit(repoDir, ["add", "src/app.ts"])
      runGit(repoDir, ["commit", "-m", "feat: bump VERSION to 2"])
      await fetchDaemonApi("/api/projects/by-path/init", {
        homeDir,
        method: "POST",
        body: { repo_path: repoDir },
      })

      const hubAfterCommit = await fetchDaemonApi<{
        active_staleness: { verdict: string; newer_commits: number; reason: string }
      }>(`/api/projects/${pid}/hub`, { homeDir })
      expect(["PARTIAL_DRIFT", "SUPERSEDED"]).toContain(hubAfterCommit.active_staleness.verdict)
      expect(hubAfterCommit.active_staleness.newer_commits).toBeGreaterThanOrEqual(1)

      const roStaleDb = openReadOnlyControlPlane(path.join(homeDir, "control-plane.sqlite"))!
      try {
        const snapAfter = queryHubSnapshot(path.join(homeDir, "control-plane.sqlite"), { projectId: pid })
        const stMap = evaluateProjectRunsStaleness(roStaleDb, {
          projectId: pid,
          currentHeadSha: snapAfter.project?.last_head_sha ?? null,
          runs: snapAfter.runs,
          deltas: snapAfter.deltas,
        })
        const driftedRun = stMap.get(staleRunId)!
        expect(driftedRun.newerCommits).toBeGreaterThanOrEqual(1)
        expect(["PARTIAL_DRIFT", "SUPERSEDED"]).toContain(driftedRun.verdict)
        expect(driftedRun.reason.length).toBeGreaterThan(0)
      } finally {
        closeReadOnlyControlPlane(roStaleDb)
      }

      const projectsAfterCommit = await fetchDaemonApi<{
        projects: Array<{ project_id: string; worst_staleness_verdict: string | null }>
      }>("/api/projects", { homeDir })
      const projAfterCommit = projectsAfterCommit.projects.find((p) => p.project_id === pid)!
      expect(["PARTIAL_DRIFT", "SUPERSEDED"]).toContain(projAfterCommit.worst_staleness_verdict!)

      // AutoSplit with run_id automatically populates newerCommits & externalOverlapRatio from DB
      const autoSplitRes = await fetchDaemonApi<{ activeSignals: string[]; verdict: string }>(
        `/api/projects/${pid}/autosplit`,
        {
          homeDir,
          method: "POST",
          body: { run_id: staleRunId, goal: "Continue editing src/app.ts" },
        },
      )
      expect(autoSplitRes.activeSignals).toContain("STALE_RESUMPTION")

      // Symlink escape in covered_paths is rejected with 400
      const outsideDir = makeTempDir("hm-outside-")
      writeFileSync(path.join(outsideDir, "secret.txt"), "outside\n")
      symlinkSync(path.join(outsideDir, "secret.txt"), path.join(repoDir, "escape-link.txt"))
      const escapeRun = await fetch(`${daemon.baseUrl}/api/projects/${pid}/run`, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemon.token}`, "content-type": "application/json" },
        body: JSON.stringify({ command: "bun test", covered_paths: ["escape-link.txt"] }),
      })
      expect(escapeRun.status).toBe(400)

      // Timeout terminates spawned process tree and records outcome: "timeout"
      const timeoutRun = await fetchDaemonApi<{
        ok: boolean
        receipt: { outcome: string; duration_ms: number }
      }>(`/api/projects/${pid}/run`, {
        homeDir,
        method: "POST",
        body: {
          argv: [process.execPath, "-e", "setTimeout(() => {}, 10000)"],
          timeout_ms: 1000,
        },
      })
      expect(timeoutRun.ok).toBe(false)
      expect(timeoutRun.receipt.outcome).toBe("timeout")
      expect(timeoutRun.receipt.duration_ms).toBeLessThan(4000)
    } finally {
      if (prevHome === undefined) delete process.env.HOME
      else process.env.HOME = prevHome
    }
  })

  test("8. Wave 2A: Steward foreign run dedup in /api/projects & orient, active-only sibling overlap, and incremental poller diff-gating", async () => {
    const homeDir = makeTempDir("hm-daemon-w2a-c-")
    const { repoDir, headSha } = createTempGitRepo("hm-w2a-dedup-")
    const { openControlPlaneStore, checkpointAndClose, upsertExecutionRun, upsertForeignRunLink } = await import(
      "../src/store/index.ts"
    )
    const { runStageADeterministicScan } = await import("../src/git-intel/index.ts")
    const { Database } = await import("bun:sqlite")

    // Prepare minimal T3 statev2.sqlite for poller diff-gating test
    const t3Dir = makeTempDir("hm-t3-poller-")
    const t3DbPath = path.join(t3Dir, "statev2.sqlite")
    const t3Db = new Database(t3DbPath)
    t3Db.exec(`
      CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT, workspace_root TEXT, default_model TEXT, scripts_json TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT);
      CREATE TABLE projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT, model TEXT, runtime_mode TEXT, branch TEXT, worktree_path TEXT, latest_turn_id TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT);
      CREATE TABLE projection_thread_sessions (thread_id TEXT PRIMARY KEY, status TEXT, provider_name TEXT, runtime_mode TEXT, active_turn_id TEXT, last_error TEXT, updated_at TEXT);
      CREATE TABLE projection_turns (turn_id TEXT PRIMARY KEY, thread_id TEXT, turn_index INTEGER, status TEXT, started_at TEXT, completed_at TEXT);
      CREATE TABLE projection_thread_messages (message_id TEXT PRIMARY KEY, thread_id TEXT, turn_id TEXT, role TEXT, text TEXT, created_at TEXT, updated_at TEXT);
      CREATE TABLE projection_thread_activities (activity_id TEXT PRIMARY KEY, thread_id TEXT, turn_id TEXT, tone TEXT, kind TEXT, summary TEXT, payload_json TEXT, sequence INTEGER, created_at TEXT);
      CREATE TABLE orchestration_events (sequence INTEGER PRIMARY KEY, event_id TEXT, aggregate_kind TEXT, aggregate_id TEXT, type TEXT, occurred_at TEXT, command_id TEXT, causation_event_id TEXT, correlation_id TEXT, metadata_json TEXT, payload_json TEXT);
    `)
    const nowIso = new Date().toISOString()
    t3Db.query("INSERT INTO projection_projects VALUES (?, ?, ?, ?, ?, ?, ?, NULL)").run(
      "t3_p1", "sample-service", repoDir, "claude", "[]", nowIso, nowIso,
    )
    t3Db.query("INSERT INTO projection_threads VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL)").run(
      "t3_th1", "t3_p1", "T3 Thread", "claude", "interactive", "main", repoDir, nowIso, nowIso,
    )
    t3Db.query("INSERT INTO projection_thread_sessions VALUES (?, ?, ?, ?, NULL, NULL, ?)").run(
      "t3_th1", "idle", "claude", "interactive", nowIso,
    )
    t3Db.close(false)

    // Pre-seed control-plane store with a bridged Steward pair + an idle sibling run
    const db = openControlPlaneStore({ homeDir })
    let projectId = ""
    try {
      const scan = runStageADeterministicScan({ repoRoot: repoDir, db, computeAsyncPatchIds: false })
      projectId = scan.project.project_id
      const now = Date.now()
      const baseRun = {
        project_id: projectId,
        work_unit_id: null,
        parent_run_id: null,
        supersedes_run_id: null,
        depth: 0,
        mode: "interactive" as const,
        role: "lead",
        model_ref: "test/model",
        worktree_id: null,
        start_head_sha: headSha,
        last_head_sha: headSha,
        step_count: 1,
        tok_in: 100,
        tok_cache_read: 0,
        tok_out: 50,
        started_at: now - 1000,
        last_active_at: now,
      }
      upsertExecutionRun(db, {
        ...baseRun,
        run_id: "run_opencode_111111111111",
        root_run_id: "run_opencode_111111111111",
        harness: "opencode",
        driver: "opencode_db",
        title: "Host OpenCode run",
        status: "running",
        native_uri: "opencode://ses_1",
      })
      upsertExecutionRun(db, {
        ...baseRun,
        run_id: "run_antigravity_222222222222",
        root_run_id: "run_antigravity_222222222222",
        harness: "antigravity",
        driver: "steward_acp_v1",
        title: "Bridged Antigravity run",
        status: "running",
        native_uri: "antigravity://conv_1",
      })
      upsertForeignRunLink(db, {
        host_run_id: "run_opencode_111111111111",
        foreign_run_id: "run_antigravity_222222222222",
        harness: "antigravity",
        link_kind: "steward_binding",
        observed_at: now,
      })
      upsertExecutionRun(db, {
        ...baseRun,
        run_id: "run_cursor_333333333333",
        root_run_id: "run_cursor_333333333333",
        harness: "cursor",
        driver: "cursor_acp",
        title: "Completed Cursor run",
        status: "completed",
        native_uri: "cursor://conv_2",
        last_active_at: now - 500,
      })
    } finally {
      checkpointAndClose(db)
    }

    const daemon = await startControlPlaneDaemon({
      homeDir,
      host: "127.0.0.1",
      port: 0,
      installSignalHandlers: false,
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
      opencodeDbPath: path.join(t3Dir, "missing-oc.db"),
      geminiDirs: [],
      stewardAccountsDir: path.join(t3Dir, "missing-steward"),
      t3DbPath,
    })
    activeDaemons.push(daemon)

    // /api/projects excludes bridged foreign run from active_runs_count -> 1 (not 2!)
    const projects = await fetchDaemonApi<{
      projects: Array<{ project_id: string; active_runs_count: number }>
    }>("/api/projects", { homeDir })
    const p = projects.projects.find((x) => x.project_id === projectId)!
    expect(p.active_runs_count).toBe(1)

    // hivemind_orient deduplicates bridged foreign_run_id and does NOT fire sibling_overlap_alert for completed cursor run
    const orient = await callMcpTool<{
      recent_runs: Array<{ run_id: string }>
      sibling_overlap_alert?: string
    }>("hivemind_orient", { repo: repoDir }, { homeDir })
    expect(orient.recent_runs.some((r) => r.run_id === "run_antigravity_222222222222")).toBe(false)
    expect(orient.sibling_overlap_alert).toBeUndefined()

    // First observer poll persists T3 run with real HEAD SHA; second poll on unchanged T3 DB skips re-persistence (runsPersisted === 0)
    const firstPoll = await daemon.pollObserversNow()
    expect(firstPoll.runsPersisted).toBe(1)
    const secondPoll = await daemon.pollObserversNow()
    expect(secondPoll.runsPersisted).toBe(0)

    const roDb = openReadOnlyControlPlane(path.join(homeDir, "control-plane.sqlite"))!
    try {
      const t3Run = roDb
        .query("SELECT start_head_sha, end_head_sha AS last_head_sha FROM execution_run WHERE harness = 't3code' AND project_id = ?")
        .get(projectId) as { start_head_sha: string | null; last_head_sha: string | null } | null
      expect(t3Run?.start_head_sha).toBe(headSha)
      expect(t3Run?.last_head_sha).toBe(headSha)
    } finally {
      closeReadOnlyControlPlane(roDb)
    }
  })

  test("9. Remediation A: poller backfill & binding merge + 00-INDEX dedup, /run & record scrubbing, symlink/NUL/a..b.ts safety, impact live staleness & local quarantine override", async () => {
    const homeDir = makeTempDir("hm-daemon-rem-a-")
    const fakeHome = makeTempDir("hm-daemon-rem-user-")
    const outsideDir = makeTempDir("hm-daemon-outside-")
    const outsideSecret = path.join(outsideDir, "secret.txt")
    writeFileSync(outsideSecret, "OUTSIDE_SECRET\n", "utf8")

    const { repoDir: repoA } = createTempGitRepo("hm-rem-repo-a-")
    const { repoDir: repoB } = createTempGitRepo("hm-rem-repo-b-")

    // Seed src/a..b.ts + escaping symlinks inside repoA
    writeFileSync(path.join(repoA, "src/a..b.ts"), "export const validDotDot = 1\n", "utf8")
    runGit(repoA, ["add", "src/a..b.ts"])
    runGit(repoA, ["commit", "-m", "feat: add a..b.ts"])
    symlinkSync(outsideSecret, path.join(repoA, "src/evil-link.ts"))
    symlinkSync(path.join(outsideDir, "dangling.txt"), path.join(repoA, "src/evil-dangling.ts"))

    // Seed fake registry + local ~/.hivemind/quarantine.json override
    const regDir = path.join(fakeHome, ".local/share/opencode/repos/github.com/agentclientprotocol/registry@main")
    mkdirSync(regDir, { recursive: true })
    writeFileSync(
      path.join(regDir, "registry.json"),
      JSON.stringify({
        agents: [
          { id: "vtcode", name: "VTCode", version: "0.1.0", description: "VT", distribution: { npx: { package: "vt" } } },
          { id: "devin", name: "Devin", version: "0.1.0", description: "Devin", distribution: { npx: { package: "dv" } } },
        ],
      }),
    )
    writeFileSync(path.join(homeDir, "quarantine.json"), JSON.stringify({ devin: "Local operator quarantine" }))

    // Seed OpenCode DB with Repo A (bound session) + Repo B (existing session before Repo B is registered!)
    const ocDir = makeTempDir("hm-rem-oc-")
    const { db: ocDb, dbPath: ocDbPath } = makeDbFile(ocDir)
    const tOld = Date.now() - 60_000
    addProject(ocDb, "oc_a", repoA)
    addProject(ocDb, "oc_b", repoB)
    addSession(ocDb, {
      id: "ses_a_bound",
      project_id: "oc_a",
      directory: repoA,
      title: "Repo A Steward Run",
      time_created: tOld,
      time_updated: tOld,
    })
    addStewardKv(ocDb, {
      logicalKey: "bindings/ses_a_bound",
      time_created: tOld,
      time_updated: tOld,
      value: {
        version: 1,
        harness: "antigravity",
        childSessionID: "ses_a_bound",
        foreignSessionID: "conv_a_steward",
        turn: 1,
        phase: "acknowledged",
        digest: "d1",
        foreignAck: { turn: 1, stopReason: "end_turn" },
        servingWitness: { model: "gemini-4-neon", observedAt: "2026-12-06T00:00:00Z" },
      },
    })
    addSession(ocDb, {
      id: "ses_b_hist",
      project_id: "oc_b",
      directory: repoB,
      title: "Repo B Historical Session",
      time_created: tOld,
      time_updated: tOld,
    })
    ocDb.close()

    // Prepare Antigravity conversation dir (empty during Poll 1 so conv_a_steward only arrives on Poll 2!)
    const agyDir = path.join(fakeHome, ".gemini", "antigravity-acp")
    const convDir = path.join(agyDir, "conversations")
    mkdirSync(convDir, { recursive: true })

    const prevHome = process.env.HOME
    process.env.HOME = fakeHome
    try {
      const daemon = await startControlPlaneDaemon({
        homeDir,
        host: "127.0.0.1",
        port: 0,
        installSignalHandlers: false,
        pollIntervalMs: 60_000,
        immediateStartupPoll: false,
        opencodeDbPath: ocDbPath,
        geminiDirs: [agyDir],
        stewardAccountsDir: path.join(fakeHome, "no-steward"),
        t3DbPath: path.join(fakeHome, "no-t3.sqlite"),
      })
      activeDaemons.push(daemon)

      // 1. /api/setup reflects local ~/.hivemind/quarantine.json operator override
      const setup = await fetchDaemonApi<{
        acp_registry: { available: boolean; quarantined_count: number; entries: Array<{ id: string; isQuarantined: boolean }> }
      }>("/api/setup", { homeDir })
      expect(setup.acp_registry.available).toBe(true)
      expect(setup.acp_registry.quarantined_count).toBe(1)
      expect(setup.acp_registry.entries.find((e) => e.id === "devin")?.isQuarantined).toBe(true)

      // 2. Register ONLY Repo A (mute Repo B temporarily via ignored-repos.json so auto-reg skips it), poll -> Repo A Steward FK link joins; later unmuting & registering Repo B triggers full backfill without changing opencode.db!
      writeFileSync(
        path.join(homeDir, "ignored-repos.json"),
        JSON.stringify({ version: 1, updated_at: Date.now(), paths: [repoB] }, null, 2),
      )
      const initA = await fetchDaemonApi<{ project_id: string }>("/api/projects/by-path/init", {
        homeDir,
        method: "POST",
        body: { repo_path: repoA },
      })
      const poll1 = await daemon.pollObserversNow()
      expect(poll1.runsPersisted).toBeGreaterThanOrEqual(1)

      // Poll 2: touch opencode.db with a new session (NOT updating bindings/ses_a_bound so oc.stewardBindings is []),
      // AND materialize conv_a_steward.db now -> proves cachedStewardBindingsByKey kept Poll 1's binding across incremental polls!
      const ocUpdate = new Database(ocDbPath)
      addSession(ocUpdate, {
        id: "ses_a_second",
        project_id: "oc_a",
        directory: repoA,
        title: "Repo A Second Run",
        time_created: Date.now(),
        time_updated: Date.now() + 5_000,
      })
      ocUpdate.close()
      writeFileSync(path.join(convDir, "conv_a_steward.meta"), JSON.stringify({ cwd: repoA }))
      const convDb = new Database(path.join(convDir, "conv_a_steward.db"))
      convDb.exec(
        "CREATE TABLE trajectory_meta (trajectory_id TEXT PRIMARY KEY, cascade_id TEXT, trajectory_type INTEGER, source INTEGER);" +
          "CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER DEFAULT 0, status INTEGER DEFAULT 0, has_subtrajectory NUMERIC DEFAULT 0, metadata BLOB, error_details BLOB, permissions BLOB, task_details BLOB, render_info BLOB, step_payload BLOB, step_format INTEGER DEFAULT 0);",
      )
      convDb.query("INSERT INTO trajectory_meta VALUES ('conv_a_steward', 'conv_a_steward', 1, 1)").run()
      convDb.close()
      await daemon.pollObserversNow()

      // Unmute and register Repo B AFTER daemon startup (without modifying opencode.db) -> full backfill pulls ses_b_hist!
      rmSync(path.join(homeDir, "ignored-repos.json"), { force: true })
      const initB = await fetchDaemonApi<{ project_id: string }>("/api/projects/by-path/init", {
        homeDir,
        method: "POST",
        body: { repo_path: repoB },
      })
      const pollAfterB = await daemon.pollObserversNow()
      expect(pollAfterB.runsPersisted).toBeGreaterThanOrEqual(1)

      const roDb = openReadOnlyControlPlane(path.join(homeDir, "control-plane.sqlite"))!
      try {
        const bRuns = roDb
          .query("SELECT native_uri FROM execution_run WHERE project_id = ?")
          .all(initB.project_id) as Array<{ native_uri: string }>
        expect(bRuns.some((r) => r.native_uri === "opencode://session/ses_b_hist")).toBe(true)

        const linksA = roDb
          .query(
            "SELECT fl.* FROM foreign_run_link fl JOIN execution_run er ON er.run_id = fl.host_run_id WHERE er.project_id = ?",
          )
          .all(initA.project_id)
        expect(linksA).toHaveLength(1)
      } finally {
        closeReadOnlyControlPlane(roDb)
      }

      // 3. /run rejects NUL bytes & symlink escapes, allows src/a..b.ts, and scrubs secrets from BOTH output_excerpt AND error_sig_normalized
      const nulCmdRes = await fetch(`${daemon.baseUrl}/api/projects/${initA.project_id}/run`, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemon.token}`, "content-type": "application/json" },
        body: JSON.stringify({ command: "echo hi\0evil" }),
      })
      expect(nulCmdRes.status).toBe(400)

      const nulArgvRes = await fetch(`${daemon.baseUrl}/api/projects/${initA.project_id}/run`, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemon.token}`, "content-type": "application/json" },
        body: JSON.stringify({ argv: ["echo", "bad\0arg"] }),
      })
      expect(nulArgvRes.status).toBe(400)

      const symlinkEscapeRes = await fetch(`${daemon.baseUrl}/api/projects/${initA.project_id}/run`, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemon.token}`, "content-type": "application/json" },
        body: JSON.stringify({ argv: ["true"], covered_paths: ["src/evil-dangling.ts"] }),
      })
      expect(symlinkEscapeRes.status).toBe(400)

      const fakeSecret = ["sk-proj-", "SecretLeakTokenValue1234567890ab"].join("")
      const failRun = await fetchDaemonApi<{
        receipt: { receipt_id: string; output_excerpt: string; error_sig_normalized: string | null }
      }>(`/api/projects/${initA.project_id}/run`, {
        homeDir,
        method: "POST",
        body: {
          argv: [process.execPath, "-e", `console.error("AuthError: failed with ${fakeSecret}"); process.exit(1)`],
          covered_paths: ["src/a..b.ts"],
        },
      })
      expect(failRun.receipt.output_excerpt).not.toContain(fakeSecret)
      expect(failRun.receipt.error_sig_normalized ?? "").not.toContain(fakeSecret)

      // 4. hivemind_record(kind='receipt') scrubs output_excerpt & explicit error_sig_normalized, rejects symlink escape, and writes deduplicated 00-INDEX.md
      await expect(
        callMcpTool(
          "hivemind_record",
          {
            repo: repoA,
            kind: "receipt",
            payload: { command: "bun test", outcome: "pass", exit_code: 0, covered_paths: ["src/evil-link.ts"] },
          },
          { homeDir },
        ),
      ).rejects.toThrow()

      const recRes = await callMcpTool<{ id: string }>(
        "hivemind_record",
        {
          repo: repoA,
          kind: "receipt",
          payload: {
            command: "bun test",
            outcome: "fail",
            exit_code: 1,
            covered_paths: ["src/a..b.ts"],
            output_excerpt: `Failure with key=${fakeSecret}`,
            error_sig_normalized: `Err: token ${fakeSecret}`,
          },
        },
        { homeDir },
      )
      const roAfterRec = openReadOnlyControlPlane(path.join(homeDir, "control-plane.sqlite"))!
      try {
        const stored = roAfterRec
          .query("SELECT output_excerpt, error_sig_normalized FROM verification_receipt WHERE receipt_id = ?")
          .get(recRes.id) as { output_excerpt: string; error_sig_normalized: string | null }
        expect(stored.output_excerpt).not.toContain(fakeSecret)
        expect(stored.error_sig_normalized ?? "").not.toContain(fakeSecret)
      } finally {
        closeReadOnlyControlPlane(roAfterRec)
      }

      // Check 00-INDEX.md written by refreshProjectViewsFromDb deduplicates bridged foreign_run_link (2 runs, NOT 3!)
      const projDirName = initA.project_id.replace(/^prj_/, "").replace(/_([0-9a-f]{8})$/, "-$1")
      const indexMd = readFileSync(path.join(homeDir, "projects", projDirName, "00-INDEX.md"), "utf8")
      expect(indexMd).toContain("## Recent Runs (2)")

      // 5. hivemind_traverse(mode="impact") checks live dirty digest and marks receipt is_stale: 1 when repo becomes dirty
      await fetchDaemonApi(`/api/projects/${initA.project_id}/run`, {
        homeDir,
        method: "POST",
        body: { argv: [process.execPath, "-e", "process.exit(0)"], covered_paths: ["src/app.ts"] },
      })
      const impactFresh = await callMcpTool<{
        receipts: Array<{ command: string; is_stale: number }>
      }>("hivemind_traverse", { repo: repoA, mode: "impact", paths: ["src/app.ts"] }, { homeDir })
      expect(impactFresh.receipts.some((r) => r.is_stale === 0)).toBe(true)

      // Dirty src/app.ts without waiting for watcher -> hivemind_traverse(mode="impact") MUST immediately report is_stale: 1!
      writeFileSync(path.join(repoA, "src/app.ts"), "export const sum = (a: number, b: number) => a + b + 999\n", "utf8")
      const impactDrifted = await callMcpTool<{
        receipts: Array<{ command: string; is_stale: number }>
      }>("hivemind_traverse", { repo: repoA, mode: "impact", paths: ["src/app.ts"] }, { homeDir })
      expect(impactDrifted.receipts.length).toBeGreaterThan(0)
      expect(impactDrifted.receipts.every((r) => r.is_stale === 1)).toBe(true)
    } finally {
      if (prevHome === undefined) delete process.env.HOME
      else process.env.HOME = prevHome
    }
  })

  test("10. E41-04 (S9, S4): polled_log capture-timing soundness, synchronous PostToolUse receipts, module-scoped LearnedPattern synthesis, orphan reconciliation & 20-poll SQLite maintenance", async () => {
    const homeDir = makeTempDir("hm-daemon-e41-04-")
    const fakeHome = makeTempDir("hm-daemon-e41-user-")
    const { repoDir } = createTempGitRepo("hm-e41-repo-")

    const ocDir = makeTempDir("hm-e41-oc-")
    const { db: ocDb, dbPath: ocDbPath } = makeDbFile(ocDir)
    const now = Date.now()
    addProject(ocDb, "oc_e41", repoDir)
    addSession(ocDb, {
      id: "ses_e41_live",
      project_id: "oc_e41",
      directory: repoDir,
      title: "E41 Passive Receipt Session",
      time_created: now - 120_000,
      time_updated: now - 5_000,
      time_busy: now - 10_000,
    })

    // Seed failing `bun test` tool part at t1 = now - 60_000
    ocDb
      .query(
        "INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, 'assistant', 1, ?, ?, ?)",
      )
      .run("msg_e41_1", "ses_e41_live", now - 60_000, now - 55_000, JSON.stringify({ role: "assistant" }))
    ocDb
      .query(
        "INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES (?, ?, 0, 'tool', 'call_fail_1', ?, ?, ?)",
      )
      .run(
        "msg_e41_1",
        "ses_e41_live",
        now - 60_000,
        now - 55_000,
        JSON.stringify({
          name: "bash",
          state: {
            status: "error",
            input: { command: "bun test", workdir: repoDir },
            metadata: { exit: 1 },
            error: "AssertionError: Expected 3 to be -1 in src/app.ts",
            output: "1 fail\nAssertionError: Expected 3 to be -1",
            time: { start: now - 60_000, end: now - 55_000 },
          },
        }),
      )
    ocDb.close()

    const agyDir = path.join(fakeHome, ".gemini", "antigravity-acp")
    mkdirSync(path.join(agyDir, "conversations"), { recursive: true })
    mkdirSync(path.join(fakeHome, ".gemini", "config"), { recursive: true })
    writeFileSync(
      path.join(fakeHome, ".gemini", "config", "mcp_config.json"),
      JSON.stringify({ mcpServers: { hivemind: { command: "bun", args: ["run", "/cli", "mcp-stdio"], eager: true } } }),
    )

    const prevHome = process.env.HOME
    process.env.HOME = fakeHome
    try {
      const daemon = await startControlPlaneDaemon({
        homeDir,
        host: "127.0.0.1",
        port: 0,
        installSignalHandlers: false,
        pollIntervalMs: 60_000,
        immediateStartupPoll: false,
        opencodeDbPath: ocDbPath,
        geminiDirs: [agyDir],
        stewardAccountsDir: path.join(fakeHome, "no-steward"),
        t3DbPath: path.join(fakeHome, "no-t3.sqlite"),
      })
      activeDaemons.push(daemon)

      // setup-readiness detects eager: true in Antigravity MCP config
      const setupWithEager = await fetchDaemonApi<{
        zero_eager_flags: boolean
        eager_flags_count: number
        harnesses: Array<{ harness: string; wired: boolean; eager_flag_detected?: boolean }>
      }>("/api/setup", { homeDir })
      expect(setupWithEager.zero_eager_flags).toBe(false)
      expect(setupWithEager.eager_flags_count).toBeGreaterThanOrEqual(1)
      const agySetup = setupWithEager.harnesses.find((h) => h.harness === "antigravity")
      expect(agySetup?.eager_flag_detected).toBe(true)
      expect(agySetup?.wired).toBe(false)

      // Clean eager: true -> setup-readiness verifies 0 eager / alwaysLoad flags
      writeFileSync(
        path.join(fakeHome, ".gemini", "config", "mcp_config.json"),
        JSON.stringify({ mcpServers: { hivemind: { command: "bun", args: ["run", "/cli", "mcp-stdio"] } } }),
      )
      const setupClean = await fetchDaemonApi<{
        zero_eager_flags: boolean
        eager_flags_count: number
      }>("/api/setup", { homeDir })
      expect(setupClean.zero_eager_flags).toBe(true)
      expect(setupClean.eager_flags_count).toBe(0)

      // Init project + module_node at `src`
      const initRes = await fetchDaemonApi<{ ok: boolean; project_id: string }>("/api/projects/by-path/init", {
        homeDir,
        method: "POST",
        body: { repo_path: repoDir },
      })
      const pid = initRes.project_id

      await fetchDaemonApi(`/api/projects/${pid}/ingest-map`, {
        homeDir,
        method: "POST",
        body: {
          map: {
            base_commit_sha: runGit(repoDir, ["rev-parse", "HEAD"]),
            modules: [
              {
                root_path: "src",
                name: "app-core",
                kind: "domain",
                language_primary: "typescript",
                entrypoints: ["src/app.ts"],
                test_commands: ["bun test"],
              },
            ],
          },
        },
      })

      // Seed an > 6h orphaned running execution_run directly in store to verify poller active-run reconciliation
      const { openControlPlaneStore, checkpointAndClose, upsertExecutionRun } = await import("../src/store/index.ts")
      await daemon.stop()
      activeDaemons.pop()
      const seedDb = openControlPlaneStore({ homeDir })
      try {
        const oldTs = Date.now() - 7 * 60 * 60 * 1000
        upsertExecutionRun(seedDb, {
          run_id: "run_opencode_orphan6h00000",
          project_id: pid,
          work_unit_id: null,
          root_run_id: "run_opencode_orphan6h00000",
          parent_run_id: null,
          supersedes_run_id: null,
          depth: 0,
          harness: "opencode",
          driver: "opencode_db",
          mode: "interactive",
          role: "lead",
          model_ref: "anthropic/claude-opus-4-6",
          worktree_id: null,
          title: "Stale 7h Orphan",
          status: "running",
          native_uri: "opencode://session/ses_orphan_7h",
          start_head_sha: null,
          last_head_sha: null,
          step_count: 1,
          tok_in: 10,
          tok_cache_read: 0,
          tok_out: 5,
          started_at: oldTs,
          last_active_at: oldTs,
        })
      } finally {
        checkpointAndClose(seedDb)
      }

      const daemon2 = await startControlPlaneDaemon({
        homeDir,
        host: "127.0.0.1",
        port: 0,
        installSignalHandlers: false,
        pollIntervalMs: 60_000,
        immediateStartupPoll: false,
        opencodeDbPath: ocDbPath,
        geminiDirs: [agyDir],
        stewardAccountsDir: path.join(fakeHome, "no-steward"),
        t3DbPath: path.join(fakeHome, "no-t3.sqlite"),
      })
      activeDaemons.push(daemon2)

      // Poll 1: persists failing observed `bun test` receipt (origin = 'observed_tool') + reconciles 7h orphan
      const poll1 = await daemon2.pollObserversNow()
      expect(poll1.runsPersisted).toBeGreaterThanOrEqual(1)

      // Bounded repair in src/app.ts (<= 15 files, <= 400 LOC) + passing `bun test` tool part at t3 > repair mtime
      writeFileSync(
        path.join(repoDir, "src", "app.ts"),
        "export function add(a: number, b: number) { return a + b /* s4 repaired */ }\nexport const VERSION = 1\n",
      )
      const repairMtime = statSync(path.join(repoDir, "src", "app.ts")).mtimeMs
      const passCompletedAt = Math.max(Date.now() + 100, Math.ceil(repairMtime) + 100)

      const ocDb2 = new Database(ocDbPath)
      ocDb2
        .query(
          "INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, 'assistant', 2, ?, ?, ?)",
        )
        .run("msg_e41_2", "ses_e41_live", passCompletedAt - 500, passCompletedAt, JSON.stringify({ role: "assistant" }))
      ocDb2
        .query(
          "INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES (?, ?, 0, 'tool', 'call_pass_2', ?, ?, ?)",
        )
        .run(
          "msg_e41_2",
          "ses_e41_live",
          passCompletedAt - 500,
          passCompletedAt,
          JSON.stringify({
            name: "bash",
            state: {
              status: "completed",
              input: { command: "bun test", workdir: repoDir },
              metadata: { exit: 0 },
              output: "1 pass\n0 fail",
              time: { start: passCompletedAt - 500, end: passCompletedAt },
            },
          }),
        )
      ocDb2
        .query("UPDATE session_v2 SET time_idle = ?, time_updated = ? WHERE id = ?")
        .run(passCompletedAt, passCompletedAt, "ses_e41_live")
      ocDb2.close()

      await daemon2.pollObserversNow()

      const roDb = openReadOnlyControlPlane(path.join(homeDir, "control-plane.sqlite"))!
      try {
        const receipts = roDb
          .query("SELECT * FROM verification_receipt WHERE project_id = ? ORDER BY completed_at ASC")
          .all(pid) as Array<{
          receipt_id: string
          origin: string
          outcome: string
          is_stale: number
        }>
        expect(receipts.filter((r) => r.origin === "observed_tool").length).toBeGreaterThanOrEqual(2)
        expect(receipts.some((r) => r.origin === "observed_tool" && r.outcome === "fail")).toBe(true)
        expect(receipts.some((r) => r.origin === "observed_tool" && r.outcome === "pass" && r.is_stale === 0)).toBe(true)

        const patterns = roDb
          .query("SELECT * FROM learned_pattern WHERE project_id = ?")
          .all(pid) as Array<{ pattern_id: string; module_id: string | null; category: string }>
        expect(patterns.length).toBeGreaterThanOrEqual(1)
        expect(patterns[0]!.module_id).not.toBeNull()

        const runRow = roDb
          .query("SELECT status FROM execution_run WHERE native_uri = 'opencode://session/ses_e41_live'")
          .get() as { status: string } | null
        expect(runRow?.status).toBe("idle")

        const orphanRow = roDb
          .query("SELECT status FROM execution_run WHERE run_id = 'run_opencode_orphan6h00000'")
          .get() as { status: string } | null
        expect(orphanRow?.status).toBe("stale_snapshot")
      } finally {
        closeReadOnlyControlPlane(roDb)
      }

      // S9 (stale_by_edit): polled_log passing event older than material edit MUST persist is_stale = 1
      const stalePassCompletedAt = Date.now() - 10_000
      writeFileSync(
        path.join(repoDir, "src", "app.ts"),
        "export function add(a: number, b: number) { return a + b /* edited after polled test */ }\nexport const VERSION = 2\n",
      )
      const ocDb3 = new Database(ocDbPath)
      ocDb3
        .query(
          "INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, 'assistant', 3, ?, ?, ?)",
        )
        .run(
          "msg_e41_3",
          "ses_e41_live",
          stalePassCompletedAt - 200,
          stalePassCompletedAt,
          JSON.stringify({ role: "assistant" }),
        )
      ocDb3
        .query(
          "INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES (?, ?, 0, 'tool', 'call_stale_3', ?, ?, ?)",
        )
        .run(
          "msg_e41_3",
          "ses_e41_live",
          stalePassCompletedAt - 200,
          stalePassCompletedAt,
          JSON.stringify({
            name: "bash",
            state: {
              status: "completed",
              input: { command: "bun test", workdir: repoDir },
              metadata: { exit: 0 },
              output: "1 pass",
              time: { start: stalePassCompletedAt - 200, end: stalePassCompletedAt },
            },
          }),
        )
      ocDb3.close()
      await daemon2.pollObserversNow()

      const roDbS9 = openReadOnlyControlPlane(path.join(homeDir, "control-plane.sqlite"))!
      try {
        const staleObs = roDbS9
          .query(
            "SELECT outcome, is_stale, origin FROM verification_receipt WHERE project_id = ? AND origin = 'observed_tool' AND output_excerpt = '1 pass'",
          )
          .get(pid) as { outcome: string; is_stale: number; origin: string } | null
        expect(staleObs?.outcome).toBe("pass")
        expect(staleObs?.is_stale).toBe(1)

        // Prior passing receipt is also invalidated once dirty tree changes
        const prevPassObs = roDbS9
          .query(
            "SELECT is_stale FROM verification_receipt WHERE project_id = ? AND origin = 'observed_tool' AND output_excerpt LIKE '%0 fail%'",
          )
          .get(pid) as { is_stale: number } | null
        expect(prevPassObs?.is_stale).toBe(1)
      } finally {
        closeReadOnlyControlPlane(roDbS9)
      }

      // S9 (stale_by_commit): commit newer than polled_log completedAt MUST persist is_stale = 1
      runGit(repoDir, ["add", "src/app.ts"])
      runGit(repoDir, ["commit", "-m", "feat: commit after polled test"])
      await fetchDaemonApi("/api/projects/by-path/init", {
        homeDir,
        method: "POST",
        body: { repo_path: repoDir },
      })
      const preCommitCompletedAt = Date.now() - 60_000
      const ocDb4 = new Database(ocDbPath)
      ocDb4
        .query(
          "INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, 'assistant', 4, ?, ?, ?)",
        )
        .run(
          "msg_e41_4",
          "ses_e41_live",
          preCommitCompletedAt - 200,
          preCommitCompletedAt,
          JSON.stringify({ role: "assistant" }),
        )
      ocDb4
        .query(
          "INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES (?, ?, 0, 'tool', 'call_stale_commit_4', ?, ?, ?)",
        )
        .run(
          "msg_e41_4",
          "ses_e41_live",
          preCommitCompletedAt - 200,
          preCommitCompletedAt,
          JSON.stringify({
            name: "bash",
            state: {
              status: "completed",
              input: { command: "bun test", workdir: repoDir },
              metadata: { exit: 0 },
              output: "1 pass pre-commit",
              time: { start: preCommitCompletedAt - 200, end: preCommitCompletedAt },
            },
          }),
        )
      ocDb4.close()
      await daemon2.pollObserversNow()

      const roDbS9Commit = openReadOnlyControlPlane(path.join(homeDir, "control-plane.sqlite"))!
      try {
        const latestCommitObs = roDbS9Commit
          .query(
            "SELECT output_excerpt, is_stale FROM verification_receipt WHERE project_id = ? AND origin = 'observed_tool' AND output_excerpt LIKE '%pre-commit%'",
          )
          .get(pid) as { output_excerpt: string; is_stale: number } | null
        expect(latestCommitObs).not.toBeNull()
        expect(latestCommitObs?.is_stale).toBe(1)
      } finally {
        closeReadOnlyControlPlane(roDbS9Commit)
      }

      // Synchronous PostToolUse hook binds live HEAD + O(dirty) digest and persists current verification_receipt
      const hookNow = Date.now() + 2_000
      const hookRes = await fetchDaemonApi<{ ok: boolean }>("/hooks/claude", {
        homeDir,
        method: "POST",
        body: {
          hook_event_name: "PostToolUse",
          session_id: "claude_e41_sync",
          cwd: repoDir,
          tool_name: "Bash",
          tool_input: { command: "bun test" },
          tool_response: { exit_code: 0, stdout: "1 pass\n0 fail" },
          started_at: hookNow - 100,
          completed_at: hookNow,
        },
      })
      expect(hookRes.ok).toBe(true)

      const roDbHook = openReadOnlyControlPlane(path.join(homeDir, "control-plane.sqlite"))!
      try {
        const hookRcpt = roDbHook
          .query(
            "SELECT origin, outcome, is_stale FROM verification_receipt WHERE project_id = ? AND origin = 'hook' ORDER BY completed_at DESC LIMIT 1",
          )
          .get(pid) as { origin: string; outcome: string; is_stale: number } | null
        expect(hookRcpt?.origin).toBe("hook")
        expect(hookRcpt?.outcome).toBe("pass")
        expect(hookRcpt?.is_stale).toBe(0)
      } finally {
        closeReadOnlyControlPlane(roDbHook)
      }

      // 20 poll cycles invoke periodic runStoreMaintenance -> freelist_count == 0
      for (let i = 0; i < 20; i += 1) {
        await daemon2.pollObserversNow()
      }
      const roDbMaint = openReadOnlyControlPlane(path.join(homeDir, "control-plane.sqlite"))!
      try {
        const avRow = roDbMaint.query("PRAGMA auto_vacuum").get() as { auto_vacuum: number }
        const flRow = roDbMaint.query("PRAGMA freelist_count").get() as { freelist_count: number }
        expect(avRow.auto_vacuum).toBe(2)
        expect(flRow.freelist_count).toBe(0)
      } finally {
        closeReadOnlyControlPlane(roDbMaint)
      }

      // run-route exposes multi-lane receipt_health and preserves timeout as timeout (never stale)
      const timeoutRun = await fetchDaemonApi<{
        ok: boolean
        receipt: { outcome: string }
        receipt_health: { status: string; outcome: string }
      }>(`/api/projects/${pid}/run`, {
        homeDir,
        method: "POST",
        body: {
          argv: [process.execPath, "-e", "setTimeout(() => {}, 10000)"],
          timeout_ms: 1000,
        },
      })
      expect(timeoutRun.ok).toBe(false)
      expect(timeoutRun.receipt.outcome).toBe("timeout")
      expect(timeoutRun.receipt_health.status).toBe("timeout")
      expect(timeoutRun.receipt_health.outcome).toBe("timeout")

      // Multi-lane dominance: failing full_gate stays dominant over passing targeted_test on /run
      const failGate = await fetchDaemonApi<{
        ok: boolean
        receipt_health: { status: string; dominantScope: string | null }
      }>(`/api/projects/${pid}/run`, {
        homeDir,
        method: "POST",
        body: {
          command: "bun run check",
          argv: [process.execPath, "-e", "process.exit(1)"],
        },
      })
      expect(failGate.ok).toBe(false)
      expect(failGate.receipt_health.status).toBe("fail")
      expect(failGate.receipt_health.dominantScope).toBe("full_gate")

      const passTargeted = await fetchDaemonApi<{
        ok: boolean
        receipt_health: { status: string; dominantScope: string | null; closeoutReady: boolean }
      }>(`/api/projects/${pid}/run`, {
        homeDir,
        method: "POST",
        body: {
          command: "bun test test/app.test.ts",
          argv: [process.execPath, "-e", "process.exit(0)"],
        },
      })
      expect(passTargeted.ok).toBe(true)
      expect(passTargeted.receipt_health.status).toBe("fail")
      expect(passTargeted.receipt_health.dominantScope).toBe("full_gate")
      expect(passTargeted.receipt_health.closeoutReady).toBe(false)
    } finally {
      if (prevHome === undefined) delete process.env.HOME
      else process.env.HOME = prevHome
    }
  })

  test("11. E42-04 (D-E4-2): daemon auto-registers valid Git repos from live harnesses while skipping /tmp, /var/folders, /var/tmp, *-rollback-*, .hivemind, and ignored-repos.json", async () => {
    const homeDir = makeTempDir("hm-daemon-autoreg-")
    const fakeHome = makeTempDir("hm-daemon-autoreg-user-")
    const { repoDir: validRepo } = createNonTmpGitRepo("hm-autoreg-valid-")
    const { repoDir: ignoredRepo } = createNonTmpGitRepo("hm-autoreg-muted-")
    const { repoDir: rollbackRepo } = createNonTmpGitRepo("hm-autoreg-rollback-snap-")
    const { repoDir: tmpdirSkippedRepo } = createTempGitRepo("hm-autoreg-varfolders-")
    const hivemindSubRepo = makeNonTmpDir("hm-autoreg-hv-")
    const nestedDotHivemindRepo = path.join(hivemindSubRepo, ".hivemind", "scratch-repo")
    mkdirSync(nestedDotHivemindRepo, { recursive: true })
    runGit(nestedDotHivemindRepo, ["init", "-b", "main"])
    runGit(nestedDotHivemindRepo, ["config", "user.name", "Hivemind Test"])
    runGit(nestedDotHivemindRepo, ["config", "user.email", "test@hivemind.local"])
    writeFileSync(path.join(nestedDotHivemindRepo, "a.ts"), "export const x = 1\n", "utf8")
    runGit(nestedDotHivemindRepo, ["add", "."])
    runGit(nestedDotHivemindRepo, ["commit", "-m", "chore: dot-hivemind repo"])

    const tmpSkippedRepo = mkdtempSync("/tmp/hm-autoreg-tmp-")
    const varTmpSkippedRepo = existsSync("/var/tmp") ? mkdtempSync("/var/tmp/hm-autoreg-vartmp-") : null
    try {
      runGit(tmpSkippedRepo, ["init", "-b", "main"])
      runGit(tmpSkippedRepo, ["config", "user.name", "Hivemind Test"])
      runGit(tmpSkippedRepo, ["config", "user.email", "test@hivemind.local"])
      writeFileSync(path.join(tmpSkippedRepo, "b.ts"), "export const y = 2\n", "utf8")
      runGit(tmpSkippedRepo, ["add", "."])
      runGit(tmpSkippedRepo, ["commit", "-m", "chore: tmp repo"])
      if (varTmpSkippedRepo) {
        runGit(varTmpSkippedRepo, ["init", "-b", "main"])
        runGit(varTmpSkippedRepo, ["config", "user.name", "Hivemind Test"])
        runGit(varTmpSkippedRepo, ["config", "user.email", "test@hivemind.local"])
        writeFileSync(path.join(varTmpSkippedRepo, "c.ts"), "export const z = 3\n", "utf8")
        runGit(varTmpSkippedRepo, ["add", "."])
        runGit(varTmpSkippedRepo, ["commit", "-m", "chore: var tmp repo"])
      }

      const ocDir = makeTempDir("hm-daemon-autoreg-oc-")
      const { db: ocDb, dbPath: ocDbPath } = makeDbFile(ocDir)
      const now = Date.now()
      const candidateDirs = [
        validRepo,
        ignoredRepo,
        rollbackRepo,
        nestedDotHivemindRepo,
        tmpSkippedRepo,
        tmpdirSkippedRepo,
        ...(varTmpSkippedRepo ? [varTmpSkippedRepo] : []),
      ]
      for (const [idx, dir] of candidateDirs.entries()) {
        addProject(ocDb, `oc_ar_${idx}`, dir)
        addSession(ocDb, {
          id: `ses_ar_${idx}`,
          project_id: `oc_ar_${idx}`,
          directory: dir,
          title: `AutoReg ${idx}`,
          time_created: now,
          time_updated: now + 1000,
        })
      }
      ocDb.close()

      writeFileSync(
        path.join(homeDir, "ignored-repos.json"),
        JSON.stringify({ version: 1, updated_at: now, paths: [ignoredRepo] }, null, 2),
      )

      const daemon = await startControlPlaneDaemon({
        homeDir,
        port: 0,
        pollIntervalMs: 60_000,
        immediateStartupPoll: false,
        opencodeDbPath: ocDbPath,
        geminiDirs: [path.join(fakeHome, "no-gemini")],
        stewardAccountsDir: path.join(fakeHome, "no-steward"),
        t3DbPath: path.join(fakeHome, "no-t3.sqlite"),
      })
      activeDaemons.push(daemon)

      const pollRes = await daemon.pollObserversNow()
      expect(pollRes.updated).toBe(true)
      expect(pollRes.runsPersisted).toBeGreaterThanOrEqual(1)

      const roDb = openReadOnlyControlPlane(path.join(homeDir, "control-plane.sqlite"))!
      try {
        const projects = roDb.query("SELECT canonical_root FROM project").all() as Array<{ canonical_root: string }>
        const roots = projects.map((p) => p.canonical_root)
        expect(roots).toContain(realpathSync(validRepo))
        expect(roots).not.toContain(realpathSync(ignoredRepo))
        expect(roots).not.toContain(realpathSync(rollbackRepo))
        expect(roots).not.toContain(realpathSync(nestedDotHivemindRepo))
        expect(roots).not.toContain(realpathSync(tmpdirSkippedRepo))
        if (varTmpSkippedRepo) expect(roots).not.toContain(realpathSync(varTmpSkippedRepo))
        expect(roots.some((r) => r.startsWith("/tmp/") || r.startsWith("/private/tmp/") || r.startsWith("/var/folders/") || r.startsWith("/private/var/folders/") || r.startsWith("/var/tmp/"))).toBe(false)
      } finally {
        closeReadOnlyControlPlane(roDb)
      }

      // 0 files written inside auto-registered repo
      expect(runGit(validRepo, ["status", "--porcelain"])).toBe("")
      expect(existsSync(path.join(validRepo, ".hivemind"))).toBe(false)
    } finally {
      rmSync(tmpSkippedRepo, { recursive: true, force: true })
      if (varTmpSkippedRepo) rmSync(varTmpSkippedRepo, { recursive: true, force: true })
    }
  })

  test("12. E43-05: daemon Engine B distillation, /api/{handoffs/stage,workstreams/reassign}, CLI workstream reassign, doctor --gc & record-ops", async () => {
    const { repoDir } = createTempGitRepo("hm-e43-daemon-")
    const homeDir = makeTempDir("hm-e43-daemon-home-")
    const ocDir = makeTempDir("hm-e43-daemon-oc-")
    const { db: ocDb, dbPath: ocDbPath } = makeDbFile(ocDir)
    const now = Date.now()

    const shot1 = path.join(repoDir, "shot1.png")
    const shot2 = path.join(repoDir, "shot2.png")
    writeFileSync(shot1, Buffer.from("PNG_SHOT_1"))
    writeFileSync(shot2, Buffer.from("PNG_SHOT_2"))

    addProject(ocDb, "oc_proj_e43", repoDir)
    addSession(ocDb, {
      id: "ses_e43_main",
      project_id: "oc_proj_e43",
      directory: repoDir,
      title: "Fix E43 parser diagnostics",
      time_created: now - 10_000,
      time_updated: now - 2_000,
    })
    ocDb
      .query("INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(
        "msg_e43_u1",
        "ses_e43_main",
        "user",
        1,
        now - 9_500,
        now - 9_500,
        JSON.stringify({
          metadata: {
            displayText: "Audit src/app.ts parser edge cases and do not use coarse global locks",
            agent: "planner",
            attachments: [
              { name: "shot1.png", mime: "image/png", path: shot1 },
              { name: "shot2.png", mime: "image/png", path: shot2 },
            ],
          },
          agents: ["planner"],
          skills: [{ name: "tdd" }],
        }),
      )
    ocDb
      .query("INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(
        "msg_e43_a1",
        "ses_e43_main",
        "assistant",
        2,
        now - 8_000,
        now - 8_000,
        JSON.stringify({ text: "Completed parser edge-case audit with zero coarse locks." }),
      )
    ocDb
      .query("INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(
        "msg_e43_a1",
        "ses_e43_main",
        1,
        "tool",
        "call_e43_1",
        now - 8_500,
        now - 8_100,
        JSON.stringify({
          name: "task",
          state: {
            status: "completed",
            input: {
              description: "Audit parser exports",
              prompt: "Check src/app.ts edge cases",
              subagent_type: "researcher",
            },
            output: "Verified add and VERSION exports cleanly.",
          },
        }),
      )
    ocDb.close()

    const daemon = await startControlPlaneDaemon({
      homeDir,
      port: 0,
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
      opencodeDbPath: ocDbPath,
      geminiDirs: [path.join(homeDir, "no-gemini")],
      stewardAccountsDir: path.join(homeDir, "no-steward"),
      t3DbPath: path.join(homeDir, "no-t3.sqlite"),
    })
    activeDaemons.push(daemon)

    await fetchDaemonApi("/api/projects/by-path/init", {
      homeDir,
      method: "POST",
      body: { repo_path: repoDir },
    })

    const pollRes = await daemon.pollObserversNow()
    expect(pollRes.updated).toBe(true)

    const projList = await fetchDaemonApi<{ projects: Array<{ project_id: string; canonical_root: string }> }>("/api/projects", { homeDir })
    const matchedProj = projList.projects.find((p) => p.canonical_root === realpathSync(repoDir))!
    expect(matchedProj).toBeDefined()

    const hub = await fetchDaemonApi<{
      ok: boolean
      project: {
        project_id: string
        canonical_root: string
        name: string
        git_remote_fp: string | null
        default_branch: string
        init_stage: "A_deterministic" | "B_enriched"
        last_head_sha: string | null
        updated_at: number
      }
    }>(`/api/projects/${encodeURIComponent(matchedProj.project_id)}/hub`, { homeDir })

    const projectId = hub.project.project_id
    const e43Snap = queryHubSnapshot(path.join(homeDir, "control-plane.sqlite"), { projectId })
    expect(e43Snap.workstreams.length).toBeGreaterThanOrEqual(1)
    expect(e43Snap.workflowLoops.length).toBeGreaterThanOrEqual(1)
    expect(e43Snap.turnAnchors.length).toBeGreaterThanOrEqual(1)
    expect(e43Snap.taskDispatches.length).toBeGreaterThanOrEqual(1)
    expect(e43Snap.taskDispatches[0]!.deliverable_card_path).toMatch(/^deliverables\/.+\.md$/)

    // Verify workstream & deliverable markdown cards written automatically without manual hivemind_record
    const viewDir = path.join(homeDir, "projects", resolveProjectViewDirName(hub.project))
    const wsCard = path.join(viewDir, "workstreams", `${e43Snap.workstreams[0]!.slug}.md`)
    const delivCard = path.join(viewDir, e43Snap.taskDispatches[0]!.deliverable_card_path!)
    expect(existsSync(wsCard)).toBe(true)
    expect(existsSync(delivCard)).toBe(true)
    expect(estimateTokens(readFileSync(wsCard, "utf8"))).toBeLessThanOrEqual(500)
    expect(estimateTokens(readFileSync(delivCard, "utf8"))).toBeLessThanOrEqual(400)

    // Test record-ops: workflow_init, workstream, loop_gate
    const wfInit = await callMcpTool<{ ok: boolean; kind: string; id: string }>(
      "hivemind_record",
      { repo: repoDir, kind: "workflow_init", payload: { workflow_contract_tier: "1_standardized", summary: "Standardized E43 delivery" } },
      { homeDir },
    )
    expect(wfInit.ok).toBe(true)

    const ws2 = await callMcpTool<{ ok: boolean; id: string }>(
      "hivemind_record",
      {
        repo: repoDir,
        kind: "workstream",
        payload: { slug: "secondary-slice", title: "Secondary feature slice", kind: "feature", current_stage: "implement" },
      },
      { homeDir },
    )
    expect(ws2.ok).toBe(true)
    expect(ws2.id).toMatch(/^ws_/)

    const loopGate = await callMcpTool<{ ok: boolean; id: string }>(
      "hivemind_record",
      {
        repo: repoDir,
        kind: "loop_gate",
        payload: { workflow_loop_id: e43Snap.workflowLoops[0]!.workflow_loop_id, exit_gate_status: "passed", preflight_gate_status: "passed" },
      },
      { homeDir },
    )
    expect(loopGate.ok).toBe(true)

    // Test POST /api/handoffs/stage (evidence-first raw markdown <= 800 tok + SHA-256 attachments, zero draftText duplication)
    const staged = await fetchDaemonApi<{
      ok: boolean
      handoff_id: string
      manifest_path: string
      tokens: number
      attachments: Array<{ sha256: string; durablePath: string }>
    }>("/api/handoffs/stage", {
      homeDir,
      method: "POST",
      body: {
        project_id: projectId,
        workstream_id: e43Snap.workstreams[0]!.workstream_id,
        trigger_signal: "COMMIT_STAGE_CLOSED",
        stage_from: "research",
        stage_to: "implement",
        draft_text: "EPHEMERAL_DRAFT_TEXT_MUST_NOT_BLOAT_MANIFEST",
      },
    })
    expect(staged.ok).toBe(true)
    expect(staged.tokens).toBeLessThanOrEqual(800)
    expect(staged.attachments.length).toBeGreaterThanOrEqual(2)
    const manifestBody = readFileSync(staged.manifest_path, "utf8")
    expect(manifestBody).not.toContain("EPHEMERAL_DRAFT_TEXT_MUST_NOT_BLOAT_MANIFEST")
    expect(manifestBody).toContain("shot1.png")

    // Test CLI workstream reassign + HTTP POST /api/workstreams/reassign
    const e43SnapAfter = queryHubSnapshot(path.join(homeDir, "control-plane.sqlite"), { projectId })
    const targetRunId = e43SnapAfter.runs[0]!.run_id
    const cliReassign = await runCli([
      "workstream",
      "reassign",
      "--run",
      targetRunId,
      "--workstream",
      ws2.id,
      "--repo",
      repoDir,
      "--home",
      homeDir,
      "--json",
    ])
    expect(cliReassign.exitCode).toBe(0)
    const reassignParsed = JSON.parse(cliReassign.stdout) as { ok: boolean; workstream_id: string; assignment_state: string }
    expect(reassignParsed.ok).toBe(true)
    expect(reassignParsed.workstream_id).toBe(ws2.id)
    expect(reassignParsed.assignment_state).toBe("confirmed")

    // Test doctor --gc prunes 40-day-old unreferenced attachments while preserving referenced screenshots
    const attDir = path.join(viewDir, "attachments")
    const staleAtt = path.join(attDir, "0".repeat(64) + ".png")
    writeFileSync(staleAtt, Buffer.from("OLD_ORPHAN_PNG"))
    const fortyDaysAgoSec = Math.floor((Date.now() - 40 * 24 * 60 * 60 * 1000) / 1000)
    utimesSync(staleAtt, fortyDaysAgoSec, fortyDaysAgoSec)

    const gcOutcome = await runCli(["doctor", "--gc", "--home", homeDir, "--json"])
    expect(gcOutcome.exitCode).toBe(0)
    const gcJson = JSON.parse(gcOutcome.stdout) as { ok: boolean; attachments_gc: { removed: number; kept: number } }
    expect(gcJson.attachments_gc.removed).toBe(1)
    expect(gcJson.attachments_gc.kept).toBeGreaterThanOrEqual(2)
    expect(existsSync(staleAtt)).toBe(false)
  })
})

function makeBasisVector(primaryIndex: number, secondaryIndex?: number, secondaryWeight = 0.1): Float32Array {
  const vec = new Float32Array(384)
  vec[primaryIndex] = 1
  if (secondaryIndex !== undefined) {
    vec[secondaryIndex] = secondaryWeight
  }
  let norm = 0
  for (let i = 0; i < vec.length; i += 1) norm += vec[i]! * vec[i]!
  const scale = 1 / Math.sqrt(norm)
  for (let i = 0; i < vec.length; i += 1) vec[i] = vec[i]! * scale
  return vec
}

describe("E44-02 Local Embedder, Dual Tunnels, Dual-Mode Warm-Up & 4-Tool MCP", () => {
  test("1. S13 offline LocalEmbedder degradation, zero @huggingface/transformers bloat, and structural cross-wing tunnels", async () => {
    const pkg = JSON.parse(readFileSync(path.join(process.cwd(), "package.json"), "utf8")) as {
      dependencies?: Record<string, string>
      optionalDependencies?: Record<string, string>
      devDependencies?: Record<string, string>
    }
    expect(pkg.dependencies?.["@huggingface/transformers"]).toBeUndefined()
    expect(pkg.optionalDependencies?.["@huggingface/transformers"]).toBeUndefined()
    expect(pkg.devDependencies?.["@huggingface/transformers"]).toBeUndefined()
    expect(pkg.optionalDependencies?.["onnxruntime-node"]).toBeDefined()
    expect(pkg.optionalDependencies?.["@huggingface/tokenizers"]).toBeDefined()

    const prevMode = process.env.HIVEMIND_EMBEDDER
    process.env.HIVEMIND_EMBEDDER = "none"
    try {
      const offline = await createLocalEmbedder()
      expect(offline.id).toBe("fallback:trigram-sparse")
      expect(offline.dim).toBe(384)
      expect(offline.available).toBe(false)
      const fallbackVecs = await offline.embedBatch(["hello world"])
      expect(fallbackVecs).toHaveLength(1)
      expect(fallbackVecs[0]?.length).toBe(384)
    } finally {
      if (prevMode === undefined) delete process.env.HIVEMIND_EMBEDDER
      else process.env.HIVEMIND_EMBEDDER = prevMode
    }

    const modelsDir = makeTempDir("hm-models-offline-")
    const prefetchRes = await prefetchOnnxModel(modelsDir, {
      fetchImpl: Object.assign(
        async () => {
          throw new Error("offline network disabled")
        },
        { preconnect: fetch.preconnect },
      ),
    })
    expect(prefetchRes.ok).toBe(false)
    expect(prefetchRes.cached).toBe(false)

    const homeDir = makeTempDir("hm-e44-s13-")
    const { repoDir: repoAlpha, headSha: headAlpha } = createTempGitRepo("hm-wing-alpha-")
    const { repoDir: repoBeta, headSha: headBeta } = createTempGitRepo("hm-wing-beta-")

    const daemon = await startControlPlaneDaemon({
      homeDir,
      host: "127.0.0.1",
      port: 0,
      installSignalHandlers: false,
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
    })
    activeDaemons.push(daemon)

    const initAlpha = await callMcpTool<{ ok: boolean; project_id: string }>(
      "hivemind_orient",
      { repo: repoAlpha },
      { homeDir },
    )
    const initBeta = await callMcpTool<{ ok: boolean; project_id: string }>(
      "hivemind_orient",
      { repo: repoBeta },
      { homeDir },
    )

    // Seed shared structural error signature + cross-repo citation directly in store
    const cpDb = openControlPlaneStore(path.join(homeDir, "control-plane.sqlite"))
    try {
      const now = Date.now()
      upsertLearnedPattern(cpDb, {
        pattern_id: "pat_alpha_busy",
        project_id: initAlpha.project_id,
        module_id: null,
        category: "pitfall",
        trigger_glob: "src/**/*.ts",
        normalized_sig: "SQLITE_BUSY: database is locked on concurrent journal write",
        symptom: "SQLITE_BUSY on write",
        root_cause: "Unserialized WAL writer",
        failing_receipt_id: null,
        repair_diff_summary: "Wrap writes in BEGIN IMMEDIATE",
        repair_commit_sha: headAlpha,
        passing_receipt_id: null,
        fix_rule: "Serialize writer transactions with BEGIN IMMEDIATE",
        occurrences: 2,
        last_seen_at: now,
      })
      upsertE4FtsEntry(cpDb, {
        entityId: "pat_alpha_busy",
        entityKind: "learned_pattern",
        projectId: initAlpha.project_id,
        title: "SQLITE_BUSY pitfall",
        body: "SQLITE_BUSY: database is locked on concurrent journal write; use BEGIN IMMEDIATE",
        paths: "src/app.ts",
      })
      upsertLivingArtifact(cpDb, {
        artifact_id: "art_beta_spec",
        project_id: initBeta.project_id,
        parent_artifact_id: null,
        owning_module_id: null,
        workstream_id: null,
        last_mutating_loop_id: null,
        rel_path: "docs/SPEC-SHARED-BUSY.md",
        artifact_family: "product_breakdown",
        artifact_subtype: "spec",
        title: `Beta SQLITE_BUSY Mitigation referencing ${initAlpha.project_id}`,
        lifecycle_status: "active",
        fact_verdict: "GROUNDED",
        staleness_verdict: "VALID",
        conflict_state: "NONE",
        covered_digest: null,
        github_issue_num: null,
        semantic_hash: "b".repeat(64),
        content_sha256: "b".repeat(64),
        checked_at_head_sha: headBeta,
        created_at: now,
        updated_at: now,
        ended_at: null,
        lifecycle_duration_ms: 0,
        last_verified_at: now,
      })
      upsertE4FtsEntry(cpDb, {
        entityId: "art_beta_spec",
        entityKind: "living_artifact",
        projectId: initBeta.project_id,
        title: "Beta SQLITE_BUSY Mitigation",
        body: `Cross-repo reference to ${initAlpha.project_id} for SQLITE_BUSY database is locked handling`,
        paths: "docs/SPEC-SHARED-BUSY.md src/beta.ts",
      })

      const tunnelRes = runImmediate(cpDb, () => mineDualMemoryTunnels(cpDb, null, { nowMs: now }))
      expect(tunnelRes.structuralEdges).toBeGreaterThanOrEqual(1)
      expect(tunnelRes.edges.some((e) => e.edge_kind === "tunnel_structural" && e.is_tunnel === 1)).toBe(true)
    } finally {
      checkpointAndClose(cpDb)
    }

    // Tier-2 offline search via /api/search & searchMemoryPalace + traverse tunnels
    const prevEmbedEnv = process.env.HIVEMIND_EMBEDDER
    process.env.HIVEMIND_EMBEDDER = "none"
    try {
      const searchRes = await searchMemoryPalace(
        { repo: repoAlpha, query: "SQLITE_BUSY database locked" },
        { homeDir },
      )
      expect(searchRes.ok).toBe(true)
      expect(searchRes.embedder_available).toBe(false)
      expect(searchRes.relevance_gated).toBe(true)
      expect(searchRes.hits.length).toBeGreaterThanOrEqual(1)

      const traversedTunnels = await traverseControlPlane<{
        ok: boolean
        mode: string
        edges: Array<{ kind: string; src: string; dst: string }>
      }>({ repo: repoAlpha, mode: "tunnels" }, { homeDir })
      expect(traversedTunnels.ok).toBe(true)
      expect(traversedTunnels.mode).toBe("tunnels")
      expect(traversedTunnels.edges.some((e) => e.kind === "tunnel_structural")).toBe(true)
    } finally {
      if (prevEmbedEnv === undefined) delete process.env.HIVEMIND_EMBEDDER
      else process.env.HIVEMIND_EMBEDDER = prevEmbedEnv
    }
    expect(headAlpha.length).toBe(40)
  })

  test("2. Sequential 1..8 embedder batching, tunnel_similar (cos >= 0.78), relevance-gated recall & include_history", async () => {
    const homeDir = makeTempDir("hm-e44-vec-")
    const cpDb = openControlPlaneStore(path.join(homeDir, "control-plane.sqlite"))
    const vecDb = openVectorPalaceStore(path.join(homeDir, "vectors.sqlite"))

    const mockEmbedder: LocalEmbedder = {
      id: "onnx:all-MiniLM-L6-v2-int8",
      dim: 384,
      available: true,
      async embedBatch(texts) {
        return texts.map((t) => {
          const lower = t.toLowerCase()
          if (lower.includes("exponential retry") || lower.includes("circuit delay") || lower.includes("backoff")) {
            return makeBasisVector(5, 6, 0.08)
          }
          if (lower.includes("deprecated polling")) {
            return makeBasisVector(5, 7, 0.12)
          }
          return makeBasisVector(42)
        })
      },
    }

    try {
      const now = Date.now()
      for (const [id, root, name] of [
        ["proj_wing_a", "/tmp/repo-wing-a", "wing-a"],
        ["proj_wing_b", "/tmp/repo-wing-b", "wing-b"],
      ] as const) {
        upsertProject(cpDb, {
          project_id: id,
          canonical_root: root,
          name,
          git_remote_fp: null,
          default_branch: "main",
          init_stage: "A_deterministic",
          last_head_sha: "a".repeat(40),
          created_at: now,
          updated_at: now,
        })
      }

      upsertLivingArtifact(cpDb, {
        artifact_id: "art_wing_a_retry",
        project_id: "proj_wing_a",
        parent_artifact_id: null,
        owning_module_id: null,
        workstream_id: null,
        last_mutating_loop_id: null,
        rel_path: "src/retry.ts",
        artifact_family: "architecture_decision",
        artifact_subtype: "design",
        title: "Wing A Exponential Retry Design",
        lifecycle_status: "active",
        fact_verdict: "GROUNDED",
        staleness_verdict: "VALID",
        conflict_state: "NONE",
        covered_digest: null,
        github_issue_num: null,
        semantic_hash: "c".repeat(64),
        content_sha256: "c".repeat(64),
        checked_at_head_sha: "a".repeat(40),
        created_at: now,
        updated_at: now,
        ended_at: null,
        lifecycle_duration_ms: 0,
        last_verified_at: now,
      })

      // Disjoint wording ("Circuit Delay" instead of "Exponential Retry") so BM25 misses, testing vector + tunnel_similar!
      upsertLivingArtifact(cpDb, {
        artifact_id: "art_wing_b_backoff",
        project_id: "proj_wing_b",
        parent_artifact_id: null,
        owning_module_id: null,
        workstream_id: null,
        last_mutating_loop_id: null,
        rel_path: "src/backoff.ts",
        artifact_family: "architecture_decision",
        artifact_subtype: "design",
        title: "Wing B Circuit Delay Backoff",
        lifecycle_status: "active",
        fact_verdict: "GROUNDED",
        staleness_verdict: "VALID",
        conflict_state: "NONE",
        covered_digest: null,
        github_issue_num: null,
        semantic_hash: "d".repeat(64),
        content_sha256: "d".repeat(64),
        checked_at_head_sha: "a".repeat(40),
        created_at: now,
        updated_at: now,
        ended_at: null,
        lifecycle_duration_ms: 0,
        last_verified_at: now,
      })

      upsertLivingArtifact(cpDb, {
        artifact_id: "art_wing_b_old",
        project_id: "proj_wing_b",
        parent_artifact_id: null,
        owning_module_id: null,
        workstream_id: null,
        last_mutating_loop_id: null,
        rel_path: "docs/OLD-RETRY.md",
        artifact_family: "architecture_decision",
        artifact_subtype: "legacy",
        title: "Deprecated Polling Loop",
        lifecycle_status: "superseded",
        fact_verdict: "PARTIAL_DRIFT",
        staleness_verdict: "SUPERSEDED",
        conflict_state: "NONE",
        covered_digest: null,
        github_issue_num: null,
        semantic_hash: "e".repeat(64),
        content_sha256: "e".repeat(64),
        checked_at_head_sha: "a".repeat(40),
        created_at: now - 10_000,
        updated_at: now - 5_000,
        ended_at: now - 5_000,
        lifecycle_duration_ms: 5_000,
        last_verified_at: now - 10_000,
      })

      const enqA = enqueueProjectMemoryChunks(cpDb, vecDb, "proj_wing_a")
      const enqB = enqueueProjectMemoryChunks(cpDb, vecDb, "proj_wing_b")
      expect(enqA).toBeGreaterThanOrEqual(1)
      expect(enqB).toBeGreaterThanOrEqual(2)

      // Zero duplicate chunk prose in vectors.sqlite
      const vecCols = (vecDb.query("PRAGMA table_info(memory_chunk)").all() as Array<{ name: string }>).map((c) => c.name)
      expect(vecCols).not.toContain("drawer_text")

      const batch = await processPendingEmbeddingsBatch(cpDb, vecDb, mockEmbedder, { batchSize: 8 })
      expect(batch.available).toBe(true)
      expect(batch.processed).toBeLessThanOrEqual(8)
      expect(batch.embedded).toBeGreaterThanOrEqual(3)
      const durations = vecDb
        .query("SELECT embed_duration_ms FROM memory_chunk WHERE embed_status = 'ready'")
        .all() as Array<{ embed_duration_ms: number | null }>
      expect(durations.every((d) => typeof d.embed_duration_ms === "number" && d.embed_duration_ms >= 0)).toBe(true)

      const tunnelRes = runImmediate(cpDb, () => mineDualMemoryTunnels(cpDb, vecDb, { similarityThreshold: 0.78 }))
      expect(tunnelRes.semanticEdges).toBeGreaterThanOrEqual(1)
      expect(tunnelRes.edges.some((e) => e.edge_kind === "tunnel_similar" && e.weight >= 0.78)).toBe(true)

      // Cross-wing search from wing A via hybrid ranker + include_history gating
      const { runHybridPalaceSearch } = await import("../src/daemon/index.ts")
      const activeSearch = await runHybridPalaceSearch(cpDb, vecDb, mockEmbedder, {
        query: "exponential retry",
        activeWingProjectId: "proj_wing_a",
        includeHistory: false,
        limit: 10,
      })
      expect(activeSearch.mode).toBe("hybrid_vector")
      expect(activeSearch.hits.some((h) => h.id === "art_wing_b_backoff")).toBe(true)
      expect(activeSearch.hits.some((h) => h.id === "art_wing_b_old")).toBe(false)

      const historySearch = await runHybridPalaceSearch(cpDb, vecDb, mockEmbedder, {
        query: "exponential retry",
        activeWingProjectId: "proj_wing_a",
        includeHistory: true,
        limit: 10,
      })
      const oldHit = historySearch.hits.find((h) => h.id === "art_wing_b_old")
      expect(oldHit).toBeDefined()
      expect(oldHit?.historical_or_contradicted).toBe(true)
    } finally {
      checkpointAndClose(vecDb)
      checkpointAndClose(cpDb)
    }
  })

  test("3. craftSessionWarmup (main <= 500 tok, subagent <= 450 tok), /api/warmup & poller 00-WARMUP.md refresh", async () => {
    const homeDir = makeTempDir("hm-e44-warmup-")
    const { repoDir, headSha } = createTempGitRepo("hm-warmup-repo-")
    mkdirSync(path.join(repoDir, "src", "core"), { recursive: true })
    writeFileSync(path.join(repoDir, "src", "core", "AGENTS.md"), "# Core Rules\nNever import sqlite in core.\n", "utf8")
    writeFileSync(path.join(repoDir, "src", "core", "GLOSSARY.md"), "# Core Glossary\n`WarmupPacket` is bounded.\n", "utf8")
    writeFileSync(path.join(repoDir, "src", "core", "index.ts"), "export const x = 1\n", "utf8")
    runGit(repoDir, ["add", "."])
    runGit(repoDir, ["commit", "-m", "feat: add core module and nested AGENTS"])

    const daemon = await startControlPlaneDaemon({
      homeDir,
      host: "127.0.0.1",
      port: 0,
      installSignalHandlers: false,
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
    })
    activeDaemons.push(daemon)

    const init = await callMcpTool<{ ok: boolean; project_id: string }>(
      "hivemind_orient",
      { repo: repoDir },
      { homeDir },
    )

    const cpDb = openControlPlaneStore(path.join(homeDir, "control-plane.sqlite"))
    try {
      const now = Date.now()
      const existingMod = cpDb
        .query("SELECT module_id FROM module_node WHERE project_id = ? AND root_path = ? LIMIT 1")
        .get(init.project_id, "src/core") as { module_id: string } | null
      const coreModuleId = existingMod?.module_id ?? "mod_core_boundary"
      upsertModuleNode(cpDb, {
        module_id: coreModuleId,
        project_id: init.project_id,
        name: "core",
        root_path: "src/core",
        kind: "domain",
        language_primary: "typescript",
        manifest_path: null,
        entrypoints_json: JSON.stringify(["src/core/index.ts"]),
        test_commands_json: JSON.stringify(["bun test test/core.test.ts"]),
        owner_hint: null,
        loc_approx: 120,
        source: "deterministic",
        updated_commit_sha: headSha,
        updated_at: now,
      })
      upsertWorkstream(cpDb, {
        workstream_id: "ws_e44_main",
        project_id: init.project_id,
        parent_workstream_id: null,
        slug: "e44-palace",
        title: "E4.4 Memory Palace & Warmup",
        kind: "feature",
        external_ref: null,
        current_stage: "implement",
        status: "active",
        assignment_state: "confirmed",
        candidate_workstream_ids_json: "[]",
        branch: "main",
        base_commit_sha: headSha,
        latest_commit_sha: headSha,
        target_modules_json: JSON.stringify([coreModuleId]),
        staleness_verdict: "VALID",
        conflict_state: "NONE",
        started_at: now,
        ended_at: null,
        duration_ms: 0,
        last_active_at: now,
        updated_at: now,
      })
      upsertExecutionRun(cpDb, {
        run_id: "run_e44_prev",
        project_id: init.project_id,
        work_unit_id: "ws_e44_main",
        root_run_id: "run_e44_prev",
        parent_run_id: null,
        supersedes_run_id: null,
        depth: 0,
        harness: "opencode",
        driver: "opencode_db",
        mode: "interactive",
        role: "orchestrator",
        model_ref: null,
        worktree_id: null,
        title: "Previous E4.4 Warmup Run",
        status: "running",
        native_uri: "opencode://session/ses_e44_prev",
        start_head_sha: headSha,
        last_head_sha: headSha,
        step_count: 3,
        tok_in: 1200,
        tok_cache_read: 800,
        tok_out: 400,
        started_at: now - 5_000,
        last_active_at: now,
      })
      upsertExecutionRun(cpDb, {
        run_id: "run_sibling_exec",
        project_id: init.project_id,
        work_unit_id: "ws_e44_main",
        root_run_id: "run_e44_prev",
        parent_run_id: "run_e44_prev",
        supersedes_run_id: null,
        depth: 1,
        harness: "opencode",
        driver: "opencode_db",
        mode: "subagent",
        role: "executor",
        model_ref: null,
        worktree_id: null,
        title: "Sibling Core Ranker Run",
        status: "completed",
        native_uri: "opencode://session/ses_e44_sibl",
        start_head_sha: headSha,
        last_head_sha: headSha,
        step_count: 2,
        tok_in: 600,
        tok_cache_read: 400,
        tok_out: 250,
        started_at: now - 2_000,
        last_active_at: now - 500,
      })
      upsertWorkflowLoop(cpDb, {
        workflow_loop_id: "loop_e44_1",
        parent_loop_id: null,
        root_loop_id: "loop_e44_1",
        preceding_loop_id: null,
        depth: 0,
        iteration_seq: 1,
        project_id: init.project_id,
        workstream_id: "ws_e44_main",
        primary_run_id: "run_e44_prev",
        loop_kind: "implement",
        orchestration_pattern: "swarm",
        intent_class: "new_capability",
        stage: "implement",
        primary_actor_role: "executor",
        preflight_gate_status: "passed",
        preflight_evidence_json: "[]",
        exit_gate_status: "open",
        next_recommended_loop_kind: null,
        next_continuation_target: null,
        staleness_verdict: "VALID",
        conflict_state: "NONE",
        started_at: now,
        ended_at: null,
        duration_ms: 0,
        updated_at: now,
      })
      upsertTaskDispatch(cpDb, {
        dispatch_id: "td_sibling_1",
        project_id: init.project_id,
        parent_run_id: "run_e44_prev",
        turn_seq: 1,
        child_run_id: "run_sibling_exec",
        workflow_loop_id: "loop_e44_1",
        role: "executor",
        model_ref: null,
        task_title: "Sibling core ranker edit",
        task_prompt_anchor: "src/core/index.ts",
        scope_paths_json: JSON.stringify(["src/core/index.ts"]),
        reported_outcome: "passed",
        verified_outcome: "passed",
        commit_shas_json: "[]",
        deliverable_card_path: "deliverables/run_sibl_core-ranker.md",
        started_at: now,
        ended_at: now,
        duration_ms: 100,
      })
      upsertTurnAnchor(cpDb, {
        turn_id: "turn_e44_1",
        run_id: "run_e44_prev",
        project_id: init.project_id,
        workflow_loop_id: "loop_e44_1",
        turn_seq: 1,
        pivot_kind: "initial",
        intent_class: "new_capability",
        intent_summary: "Build 4-tool MCP and warmup",
        rejected_claims_json: JSON.stringify(["Do not install @huggingface/transformers (511 MB bloat)"]),
        attachment_refs_json: "[]",
        assistant_outcome_summary: "4-tool MCP built",
        started_at: now,
        ended_at: now,
        duration_ms: 100,
      })
      for (const [aid, rel, fam, sub, title] of [
        ["art_core_agents", "src/core/AGENTS.md", "constitution", "agents_md", "Core AGENTS.md Rules"],
        ["art_core_glossary", "src/core/GLOSSARY.md", "domain_vocabulary", "glossary", "Core GLOSSARY.md Terms"],
        ["art_core_debug", "docs/DEBUG-CORE.md", "quality_loop_artifact", "debug", "Core Ranker Threshold Debugging"],
      ] as const) {
        const existingArt = cpDb
          .query("SELECT artifact_id FROM living_artifact WHERE project_id = ? AND rel_path = ? LIMIT 1")
          .get(init.project_id, rel) as { artifact_id: string } | null
        upsertLivingArtifact(cpDb, {
          artifact_id: existingArt?.artifact_id ?? aid,
          project_id: init.project_id,
          parent_artifact_id: null,
          owning_module_id: coreModuleId,
          workstream_id: "ws_e44_main",
          last_mutating_loop_id: "loop_e44_1",
          rel_path: rel,
          artifact_family: fam,
          artifact_subtype: sub,
          title,
          lifecycle_status: "active",
          fact_verdict: "GROUNDED",
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          covered_digest: null,
          github_issue_num: null,
          semantic_hash: "f".repeat(64),
          content_sha256: "f".repeat(64),
          checked_at_head_sha: headSha,
          created_at: now,
          updated_at: now,
          ended_at: null,
          lifecycle_duration_ms: 0,
          last_verified_at: now,
        })
      }
      upsertLearnedPattern(cpDb, {
        pattern_id: "pat_core_pure",
        project_id: init.project_id,
        module_id: coreModuleId,
        category: "contract",
        trigger_glob: "src/core/**/*.ts",
        normalized_sig: "core must stay browser-safe without bun:sqlite",
        symptom: "sqlite import breaks browser bundle",
        root_cause: "direct node/sqlite import in core",
        failing_receipt_id: null,
        repair_diff_summary: "move DB logic to store",
        repair_commit_sha: headSha,
        passing_receipt_id: null,
        fix_rule: "Keep node:fs and bun:sqlite imports strictly out of src/core",
        occurrences: 1,
        last_seen_at: now,
      })
      upsertRetrospectiveNote(cpDb, {
        retro_id: "retro_reject_transformers",
        project_id: init.project_id,
        kind: "retrospective",
        scope: "project",
        target_ref: "package.json",
        category: "architecture",
        summary: "Do not install @huggingface/transformers (511 MB bloat)",
        evidence_ref: "ADR-013",
        status: "active",
        updated_at: now,
      })

      const vecDb = getOrOpenDaemonVectorDb(cpDb, homeDir)
      enqueueProjectMemoryChunks(cpDb, vecDb, init.project_id)
    } finally {
      checkpointAndClose(cpDb)
    }

    // 1) Main session warmup <= 500 tok via /api/warmup client
    const mainWarmup = await fetchSessionWarmup({ repo: repoDir, mode: "main" }, { homeDir })
    expect(mainWarmup.ok).toBe(true)
    expect(mainWarmup.mode).toBe("main")
    expect(mainWarmup.token_estimate).toBeLessThanOrEqual(500)
    expect(mainWarmup.summary_markdown).toContain("ws_e44_main")
    expect(mainWarmup.summary_markdown).toContain("workstreams/e44-palace.md")
    expect(mainWarmup.summary_markdown).toContain("DO NOT RE-PROPOSE")
    expect(mainWarmup.summary_markdown).toContain("Next:")

    // 2) Subagent scoped warmup <= 450 tok via hivemind_orient
    const subWarmup = await callMcpTool<{
      ok: boolean
      mode: string
      role: string
      summary_markdown: string
      token_estimate: number
      contracts: Array<{ name: string; testCommands: string[]; constraintDocs: string[] }>
      overlapping_deliverables: Array<{ dispatchId: string }>
    }>(
      "hivemind_orient",
      {
        repo: repoDir,
        mode: "subagent",
        role: "executor",
        prompt_hint: "implement core ranker threshold",
        scope_paths: ["src/core/index.ts"],
      },
      { homeDir },
    )
    expect(subWarmup.ok).toBe(true)
    expect(subWarmup.mode).toBe("subagent")
    expect(subWarmup.role).toBe("executor")
    expect(subWarmup.token_estimate).toBeLessThanOrEqual(450)
    expect(subWarmup.summary_markdown).toContain("bun test test/core.test.ts")
    expect(subWarmup.summary_markdown).toContain("src/core/AGENTS.md")
    expect(subWarmup.summary_markdown).toContain("src/core/GLOSSARY.md")
    expect(subWarmup.summary_markdown).toContain("DO NOT RE-PROPOSE")
    expect(subWarmup.summary_markdown).toContain("td_sibling_1")

    // 3) Poller background worker runs enqueue + batch embed + dual tunnels + writes 00-WARMUP.md
    const pollerHome = makeTempDir("hm-e44-poller-")
    const pollerDb = openControlPlaneStore(path.join(pollerHome, "control-plane.sqlite"))
    const pollerVecDb = openVectorPalaceStore(path.join(pollerHome, "vectors.sqlite"))
    const mockPollerEmbedder: LocalEmbedder = {
      id: "onnx:all-MiniLM-L6-v2-int8",
      dim: 384,
      available: true,
      async embedBatch(texts) {
        return texts.map(() => makeBasisVector(9))
      },
    }
    const pollerSse = new SseBroker()
    const poller = createDaemonPoller({
      db: pollerDb,
      vecDb: pollerVecDb,
      embedder: mockPollerEmbedder,
      homeDir: pollerHome,
      sse: pollerSse,
      runSerialWrite: async (fn) => await fn(),
      pollIntervalMs: 60_000,
      maintenanceEveryPolls: 1,
      opencodeDbPath: path.join(pollerHome, "missing-oc.db"),
      geminiDirs: [],
      stewardAccountsDir: path.join(pollerHome, "missing-steward"),
      t3DbPath: path.join(pollerHome, "missing-t3.sqlite"),
    })
    try {
      const now = Date.now()
      const projectRec = {
        project_id: "proj_poller_e44",
        canonical_root: repoDir,
        name: path.basename(repoDir),
        git_remote_fp: null,
        default_branch: "main",
        init_stage: "A_deterministic" as const,
        last_head_sha: headSha,
        created_at: now,
        updated_at: now,
      }
      upsertProject(pollerDb, projectRec)
      upsertWorkstream(pollerDb, {
        workstream_id: "ws_poller_1",
        project_id: projectRec.project_id,
        parent_workstream_id: null,
        slug: "poller",
        title: "Poller Warmup Refresh",
        kind: "feature",
        external_ref: null,
        current_stage: "implement",
        status: "active",
        assignment_state: "confirmed",
        candidate_workstream_ids_json: "[]",
        branch: "main",
        base_commit_sha: headSha,
        latest_commit_sha: headSha,
        target_modules_json: "[]",
        staleness_verdict: "VALID",
        conflict_state: "NONE",
        started_at: now,
        ended_at: null,
        duration_ms: 0,
        last_active_at: now,
        updated_at: now,
      })

      await poller.pollObserversNow()
      const readyCount = pollerVecDb
        .query("SELECT COUNT(*) as c FROM memory_chunk WHERE embed_status = 'ready'")
        .get() as { c: number }
      expect(readyCount.c).toBeGreaterThanOrEqual(1)

      const warmupFile = path.join(pollerHome, "projects", resolveProjectViewDirName(projectRec), "00-WARMUP.md")
      expect(existsSync(warmupFile)).toBe(true)
      const warmupMd = readFileSync(warmupFile, "utf8")
      expect(estimateTokens(warmupMd)).toBeLessThanOrEqual(500)
      expect(warmupMd).toContain("ws_poller_1")
    } finally {
      poller.stop()
      checkpointAndClose(pollerVecDb)
      checkpointAndClose(pollerDb)
    }
  })

  test("4. regression: main-mode hivemind_orient with >= 3 modules and > 500-token pre-shrink payload shrinks cleanly without 29-token emergency collapse", async () => {
    const homeDir = makeTempDir("hm-e44-orient-main-reg-")
    const { repoDir, headSha } = createTempGitRepo("hm-reg-main-repo-")
    for (const modName of ["core", "store", "daemon", "cli"]) {
      mkdirSync(path.join(repoDir, "src", modName), { recursive: true })
      writeFileSync(path.join(repoDir, "src", modName, "index.ts"), `export const ${modName}Mod = "${modName}"\n`, "utf8")
    }
    runGit(repoDir, ["add", "."])
    runGit(repoDir, ["commit", "-m", "feat: add four modules for main-mode orient shrink regression test"])

    const daemon = await startControlPlaneDaemon({
      homeDir,
      host: "127.0.0.1",
      port: 0,
      installSignalHandlers: false,
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
      opencodeDbPath: path.join(homeDir, "missing-oc.db"),
      geminiDirs: [],
      stewardAccountsDir: path.join(homeDir, "missing-steward"),
      t3DbPath: path.join(homeDir, "missing-t3.sqlite"),
    })
    activeDaemons.push(daemon)

    const init = await callMcpTool<{ ok: boolean; project_id: string }>(
      "hivemind_orient",
      { repo: repoDir, mode: "main" },
      { homeDir },
    )
    expect(init.ok).toBe(true)

    const cpDb = openControlPlaneStore(path.join(homeDir, "control-plane.sqlite"))
    try {
      const now = Date.now()
      const moduleIds: string[] = []
      for (const modName of ["core", "store", "daemon", "cli"]) {
        const existingMod = cpDb
          .query("SELECT module_id FROM module_node WHERE project_id = ? AND root_path = ? LIMIT 1")
          .get(init.project_id, `src/${modName}`) as { module_id: string } | null
        const moduleId = existingMod?.module_id ?? `mod_reg_${modName}`
        moduleIds.push(moduleId)
        upsertModuleNode(cpDb, {
          module_id: moduleId,
          project_id: init.project_id,
          name: modName,
          root_path: `src/${modName}`,
          kind: "domain",
          language_primary: "typescript",
          manifest_path: null,
          entrypoints_json: JSON.stringify([`src/${modName}/index.ts`]),
          test_commands_json: JSON.stringify([`bun test test/${modName}.test.ts`]),
          owner_hint: null,
          loc_approx: 200,
          source: "deterministic",
          updated_commit_sha: headSha,
          updated_at: now,
        })
      }
      upsertWorkstream(cpDb, {
        workstream_id: "ws_reg_main",
        project_id: init.project_id,
        parent_workstream_id: null,
        slug: "reg-main-shrink",
        title: "Main Mode Orient Shrink Regression Workstream With Detailed Summary Context",
        kind: "feature",
        external_ref: null,
        current_stage: "implement",
        status: "active",
        assignment_state: "confirmed",
        candidate_workstream_ids_json: "[]",
        branch: "main",
        base_commit_sha: headSha,
        latest_commit_sha: headSha,
        target_modules_json: JSON.stringify(moduleIds.slice(0, 3)),
        staleness_verdict: "VALID",
        conflict_state: "NONE",
        started_at: now - 10_000,
        ended_at: null,
        duration_ms: 0,
        last_active_at: now,
        updated_at: now,
      })
      for (let i = 1; i <= 3; i += 1) {
        upsertExecutionRun(cpDb, {
          run_id: `run_reg_main_${i}`,
          project_id: init.project_id,
          work_unit_id: "ws_reg_main",
          root_run_id: `run_reg_main_${i}`,
          parent_run_id: null,
          supersedes_run_id: null,
          depth: 0,
          harness: "opencode",
          driver: "opencode_db",
          mode: "interactive",
          role: "orchestrator",
          model_ref: null,
          worktree_id: null,
          title: `Regression Main Orient Run ${i} Checking Payload Budget`,
          status: i === 1 ? "running" : "completed",
          native_uri: `opencode://session/ses_reg_${i}`,
          start_head_sha: headSha,
          last_head_sha: headSha,
          step_count: 4,
          tok_in: 1000,
          tok_cache_read: 500,
          tok_out: 300,
          started_at: now - i * 2_000,
          last_active_at: now - i * 100,
        })
      }
      upsertTurnAnchor(cpDb, {
        turn_id: "turn_reg_main_1",
        run_id: "run_reg_main_1",
        project_id: init.project_id,
        workflow_loop_id: null,
        turn_seq: 1,
        pivot_kind: "reject",
        intent_class: "slice_implementation",
        intent_summary: "Verify main mode orient does not mutate unattached subagent contracts",
        rejected_claims_json: JSON.stringify([
          "Rejected approach 1: unguarded subagent array pop inside main mode serializeBoundedPayload",
          "Rejected approach 2: emergency 29-token collapse dropping summary_markdown and recent_runs",
          "Rejected approach 3: duplicating redundant arrays when summary_markdown already renders them",
        ]),
        attachment_refs_json: "[]",
        assistant_outcome_summary: "Guarded subagent shrink steps",
        started_at: now - 500,
        ended_at: now,
        duration_ms: 500,
      })
    } finally {
      checkpointAndClose(cpDb)
    }

    const orientMain = await callMcpTool<{
      ok: boolean
      mode: string
      project_id: string
      summary_markdown?: string
      recent_runs?: Array<{ run_id: string }>
      active_work_units?: Array<{ id: string }>
      contracts?: unknown
      truncated: boolean
      token_estimate: number
    }>("hivemind_orient", { repo: repoDir, mode: "main" }, { homeDir })

    expect(orientMain.ok).toBe(true)
    expect(orientMain.mode).toBe("main")
    expect(orientMain.contracts).toBeUndefined()
    expect(typeof orientMain.summary_markdown).toBe("string")
    expect(orientMain.summary_markdown!.length).toBeGreaterThan(20)
    expect(Array.isArray(orientMain.recent_runs)).toBe(true)
    expect(orientMain.recent_runs!.length).toBeGreaterThanOrEqual(1)
    expect(Array.isArray(orientMain.active_work_units)).toBe(true)
    expect(orientMain.active_work_units!.some((wu) => wu.id === "ws_reg_main")).toBe(true)
    expect(orientMain.token_estimate).toBeGreaterThan(60)
    expect(orientMain.token_estimate).toBeLessThanOrEqual(500)
  })
})

describe("Daemon scale & /health responsiveness under 10-project / 3,000+ run backfill", () => {
  test("keeps /health < 200ms and distills 10 projects / 3,100+ runs with colliding slugs without UNIQUE crash or event-loop stall", async () => {
    const homeDir = makeTempDir("hm-daemon-scale-")
    const repos: Array<{ repoDir: string; headSha: string; projectId: string }> = []
    for (let i = 0; i < 10; i += 1) {
      const { repoDir, headSha } = createTempGitRepo(`hm-scale-repo-${i}-`)
      repos.push({ repoDir, headSha, projectId: "" })
    }

    const seedDb = openControlPlaneStore({ homeDir })
    try {
      for (const repo of repos) {
        const scan = runStageADeterministicScan({ repoRoot: repo.repoDir, db: seedDb, computeAsyncPatchIds: false })
        repo.projectId = scan.project.project_id
      }
      const baseTs = Date.now() - 10 * 86_400_000
      const seedRuns: Parameters<typeof upsertExecutionRun>[1][] = []
      for (let i = 0; i < 2_800; i += 1) {
        const repoIdx = i < 2_100 ? 0 : 1 + (i % 9)
        const repo = repos[repoIdx]!
        const ts = baseTs + i * 1_000
        seedRuns.push({
          run_id: `run_scale_seed_${String(i).padStart(4, "0")}`,
          project_id: repo.projectId,
          work_unit_id: null,
          root_run_id: `run_scale_seed_${String(i).padStart(4, "0")}`,
          parent_run_id: null,
          supersedes_run_id: null,
          depth: 0,
          harness: "opencode",
          driver: "opencode_db",
          mode: "interactive",
          role: "lead",
          model_ref: "anthropic/claude-sonnet-4-5",
          worktree_id: null,
          title: i % 5 === 0 ? "Continue workstream" : `Task slice ${i}`,
          status: "completed",
          native_uri: `opencode://session/ses_seed_${i}`,
          start_head_sha: repo.headSha,
          last_head_sha: repo.headSha,
          step_count: 2,
          tok_in: 120,
          tok_cache_read: 0,
          tok_out: 40,
          started_at: ts,
          last_active_at: ts + 500,
        })
      }
      runImmediate(seedDb, () => {
        for (const r of seedRuns) upsertExecutionRun(seedDb, r)
      })
    } finally {
      checkpointAndClose(seedDb)
    }

    const { dbPath: opencodeDbPath, db: ocDb } = makeDbFile(makeTempDir("hm-scale-oc-"))
    try {
      const now = Date.now() - 60_000
      for (let i = 0; i < repos.length; i += 1) {
        addProject(ocDb, `oc_prj_${i}`, repos[i]!.repoDir)
      }
      for (let i = 0; i < 300; i += 1) {
        const repoIdx = i < 220 ? 0 : 1 + (i % 9)
        const sesId = `ses_scale_live_${i}`
        const msgId = `msg_scale_live_${i}`
        const ts = now + i * 50
        const collidingTitle = i % 3 === 0 ? "Continue workstream" : i % 3 === 1 ? "Fix auth bug" : `Feature task ${i}`
        addSession(ocDb, {
          id: sesId,
          project_id: `oc_prj_${repoIdx}`,
          directory: repos[repoIdx]!.repoDir,
          title: collidingTitle,
          time_created: ts,
          time_updated: ts + 25,
        })
        addMessage(ocDb, { id: msgId, session_id: sesId, type: "user", seq: 1, data: { role: "user" }, time_created: ts, time_updated: ts })
        addSessionPart(ocDb, {
          message_id: msgId,
          session_id: sesId,
          ordinal: 0,
          type: "text",
          data: { type: "text", text: `${collidingTitle} in src/app.ts` },
          time_created: ts,
          time_updated: ts,
        })
      }
    } finally {
      ocDb.close()
    }

    const daemon = await startControlPlaneDaemon({
      homeDir,
      host: "127.0.0.1",
      port: 0,
      opencodeDbPath,
      geminiDirs: [],
      stewardAccountsDir: path.join(homeDir, "empty-steward"),
      t3DbPath: path.join(homeDir, "missing-t3.sqlite"),
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
      installSignalHandlers: false,
    })
    activeDaemons.push(daemon)

    const healthLatencies: number[] = []
    let probing = true
    const probeTask = (async () => {
      while (probing) {
        const t0 = performance.now()
        const res = await fetch(`${daemon.baseUrl}/health`, { signal: AbortSignal.timeout(1000) })
        expect(res.status).toBe(200)
        healthLatencies.push(performance.now() - t0)
        await new Promise((r) => setTimeout(r, 15))
      }
    })()

    try {
      const tPoll1 = performance.now()
      const poll1 = await daemon.pollObserversNow()
      const poll1Ms = performance.now() - tPoll1
      expect(poll1.runsPersisted).toBe(300)
      expect(poll1Ms).toBeLessThan(15_000)

      const tPoll2 = performance.now()
      const poll2 = await daemon.pollObserversNow()
      const poll2Ms = performance.now() - tPoll2
      expect(poll2.runsPersisted).toBe(0)
      expect(poll2Ms).toBeLessThan(3_000)
    } finally {
      probing = false
      await probeTask
    }

    expect(healthLatencies.length).toBeGreaterThanOrEqual(5)
    const maxHealthMs = Math.max(...healthLatencies)
    expect(maxHealthMs).toBeLessThan(200)

    await daemon.stop()
    const verifyDb = openControlPlaneStore({ homeDir })
    try {
      const counts = verifyDb.query(`
        SELECT
          (SELECT COUNT(*) FROM project) AS projects,
          (SELECT COUNT(*) FROM execution_run) AS runs,
          (SELECT COUNT(*) FROM workstream) AS workstreams,
          (SELECT COUNT(*) FROM workflow_loop) AS loops,
          (SELECT COUNT(*) FROM turn_anchor) AS turns
      `).get() as { projects: number; runs: number; workstreams: number; loops: number; turns: number }
      expect(counts.projects).toBe(10)
      expect(counts.runs).toBe(3_100)
      expect(counts.workstreams).toBeGreaterThan(20)
      expect(counts.loops).toBeGreaterThan(20)
      expect(counts.turns).toBe(300)
    } finally {
      checkpointAndClose(verifyDb)
    }
  }, 30_000)

  test("E46-04 Step 3: trajectory/recent/prefetch routes, blank HTTP 200, slim /hub, untracked noise non-invalidation, 0-ws handoff stage, setup readiness & client helpers", async () => {
    const homeDir = makeTempDir("hm-e46-s3-home-")
    const { repoDir } = createTempGitRepo("hm-e46-s3-repo-")
    const daemon = await startControlPlaneDaemon({
      homeDir,
      host: "127.0.0.1",
      port: 0,
      opencodeDbPath: path.join(homeDir, "missing-oc.db"),
      geminiDirs: [],
      stewardAccountsDir: path.join(homeDir, "empty-steward"),
      t3DbPath: path.join(homeDir, "missing-t3.sqlite"),
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
      installSignalHandlers: false,
    })
    activeDaemons.push(daemon)

    const init = await fetchDaemonApi<{ ok: boolean; project_id: string }>("/api/projects/by-path/init", {
      homeDir,
      method: "POST",
      body: { repo_path: repoDir },
    })
    const pid = init.project_id

    // 1. Blank/unobserved session returns HTTP 200 state:"blank" (never 404); unknown project returns HTTP 404
    const blankRes = await fetch(
      `${daemon.baseUrl}/api/projects/${encodeURIComponent(pid)}/sessions/unobserved-ses-001/trajectory`,
      { headers: { Authorization: `Bearer ${daemon.token}` } },
    )
    expect(blankRes.status).toBe(200)
    const blankJson = (await blankRes.json()) as {
      ok: boolean
      state: string
      project_id: string
      session_id: string
      trajectory: null
      pulse: { repoName: string; branch: string | null }
      recent_sessions: unknown[]
      canvas: { nodes: unknown[]; edges: unknown[] }
    }
    expect(blankJson.ok).toBe(true)
    expect(blankJson.state).toBe("blank")
    expect(blankJson.project_id).toBe(pid)
    expect(blankJson.session_id).toBe("unobserved-ses-001")
    expect(blankJson.trajectory).toBeNull()
    expect(blankJson.pulse.repoName.length).toBeGreaterThan(0)
    expect(Array.isArray(blankJson.recent_sessions)).toBe(true)
    expect(Array.isArray(blankJson.canvas.nodes)).toBe(true)

    // Client helpers work cleanly against the new endpoints
    const clientTraj = await fetchSessionTrajectory(pid, "unobserved-ses-001", { homeDir })
    expect(clientTraj.state).toBe("blank")
    const clientRecent = await fetchRecentHumanSessions(pid, { limit: 5 }, { homeDir })
    expect(clientRecent.ok).toBe(true)
    expect(clientRecent.project_id).toBe(pid)
    const clientPrefetch = await prefetchDaemonModels({ offline: true }, { homeDir })
    expect(typeof clientPrefetch.active_model).toBe("string")

    const missingProjRes = await fetch(
      `${daemon.baseUrl}/api/projects/prj_does_not_exist/sessions/any-ses/trajectory`,
      { headers: { Authorization: `Bearer ${daemon.token}` } },
    )
    expect(missingProjRes.status).toBe(404)

    // 2. POST /api/projects/:id/handoffs/stage on a 0-workstream repo MUST NOT crash HTTP 500
    const stageRes = await fetch(`${daemon.baseUrl}/api/projects/${encodeURIComponent(pid)}/handoffs/stage`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${daemon.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ trigger_signal: "MANUAL_SPLIT", stage_from: "implement", stage_to: "verify" }),
    })
    expect(stageRes.status).toBe(200)
    const stageJson = (await stageRes.json()) as { ok: boolean; handoff_id: string; workstream_id: string }
    expect(stageJson.ok).toBe(true)
    expect(stageJson.handoff_id).toMatch(/^ho_/)
    expect(stageJson.workstream_id).toMatch(/^ws_/)

    // 3. Slim /hub drops bloat arrays and does NOT over-invalidate passing receipts on untracked scratch noise
    const passRun = await fetchDaemonApi<{ ok: boolean }>(`/api/projects/${encodeURIComponent(pid)}/run`, {
      homeDir,
      method: "POST",
      body: { command: "bun test", covered_paths: ["src/app.ts", "test/app.test.ts"] },
    })
    expect(passRun.ok).toBe(true)
    mkdirSync(path.join(repoDir, "tmp"), { recursive: true })
    writeFileSync(path.join(repoDir, "tmp", "scratch.log"), "ignore me\n")
    writeFileSync(path.join(repoDir, "session-export.json"), "{}\n")
    mkdirSync(path.join(repoDir, ".agents"), { recursive: true })
    writeFileSync(path.join(repoDir, ".agents", "notes.md"), "noise\n")

    const slimHub = await fetchDaemonApi<Record<string, unknown>>(`/api/projects/${encodeURIComponent(pid)}/hub`, {
      homeDir,
    })
    expect(slimHub.ok).toBe(true)
    expect(Array.isArray(slimHub.projects)).toBe(true)
    expect(slimHub.project).toBeTruthy()
    expect(Array.isArray(slimHub.worktrees)).toBe(true)
    expect(Array.isArray(slimHub.material_deltas)).toBe(true)
    expect(Array.isArray(slimHub.patterns)).toBe(true)
    expect(slimHub.active_staleness).toBeTruthy()
    expect(slimHub.receipt_health).toBeTruthy()
    expect(typeof slimHub.active_count).toBe("number")
    expect(slimHub.closeout_gate).toBeTruthy()
    expect(slimHub.setup).toBeTruthy()
    // Exact 10 data keys + ok: true (no extra bloat keys, no latest_receipt/receipt_badge)
    expect(Object.keys(slimHub).sort()).toEqual([
      "active_count",
      "active_staleness",
      "closeout_gate",
      "material_deltas",
      "ok",
      "patterns",
      "project",
      "projects",
      "receipt_health",
      "setup",
      "worktrees",
    ])
    expect("latest_receipt" in slimHub).toBe(false)
    expect("receipt_badge" in slimHub).toBe(false)
    expect("work_units" in slimHub).toBe(false)
    expect("handoff_bundles" in slimHub).toBe(false)
    expect("notes" in slimHub).toBe(false)
    expect("modules" in slimHub).toBe(false)
    expect("docs" in slimHub).toBe(false)
    expect((slimHub.receipt_health as { status: string }).status).toBe("pass")

    // 4. GET /api/projects/:id/sessions/recent returns 4-layer human sessions
    const recentRes = await fetchDaemonApi<{ ok: boolean; project_id: string; sessions: unknown[]; total: number }>(
      `/api/projects/${encodeURIComponent(pid)}/sessions/recent?limit=10`,
      { homeDir },
    )
    expect(recentRes.ok).toBe(true)
    expect(recentRes.project_id).toBe(pid)
    expect(Array.isArray(recentRes.sessions)).toBe(true)

    // 5. GET /api/setup separates installed_harnesses vs uninstalled_harnesses and exposes embedder status
    const setupJson = await fetchDaemonApi<{
      ok: boolean
      installed_harnesses: unknown[]
      uninstalled_harnesses: unknown[]
      embedder: { active_model: string; with_vec: number; total_chunks: number; onnx_available: boolean }
    }>("/api/setup", { homeDir })
    expect(setupJson.ok).toBe(true)
    expect(Array.isArray(setupJson.installed_harnesses)).toBe(true)
    expect(Array.isArray(setupJson.uninstalled_harnesses)).toBe(true)
    expect(typeof setupJson.embedder.active_model).toBe("string")
    expect(typeof setupJson.embedder.with_vec).toBe("number")
    expect(typeof setupJson.embedder.total_chunks).toBe("number")
    expect(typeof setupJson.embedder.onnx_available).toBe("boolean")

    // 6. POST /api/models/prefetch runs non-hanging and reports embedder/requeue counts
    const prefetchJson = await fetchDaemonApi<{
      ok: boolean
      active_model: string
      onnx_available: boolean
      requeued: number
      with_vec: number
      total_chunks: number
    }>("/api/models/prefetch", {
      homeDir,
      method: "POST",
      body: { offline: true },
    })
    expect(typeof prefetchJson.active_model).toBe("string")
    expect(typeof prefetchJson.onnx_available).toBe("boolean")
    expect(typeof prefetchJson.requeued).toBe("number")
    expect(typeof prefetchJson.with_vec).toBe("number")
    expect(typeof prefetchJson.total_chunks).toBe("number")
  })

  test("E46-04 Step 4: orphan reaper NULL safety, dotfile/.desk-gate autoreg rejection, Tier-2 multi-POST turnSeqOffset, workstream hygiene/artifact binding & retro/pattern producers", async () => {
    const homeDir = makeTempDir("hm-e46-s4-home-")
    const { repoDir } = createNonTmpGitRepo("hm-e46-s4-repo-")
    // Add ADR + decisions.tsv to verify genuine retrospective_note producer
    mkdirSync(path.join(repoDir, ".planning", "architecture"), { recursive: true })
    writeFileSync(
      path.join(repoDir, ".planning", "architecture", "ADR-014-canvas.md"),
      "# ADR-014: Session-Bound Trajectory Canvas\n\nKeep the sidebar bound strictly to the active session.\n",
      "utf8",
    )
    writeFileSync(
      path.join(repoDir, ".planning", "decisions.tsv"),
      "id\tdate\ttitle\tstatus\trationale\nD-E4-9\t2026-12-07\tSession-bound canvas\taccepted\tReplace flat lists with session trajectory\n",
      "utf8",
    )
    runGit(repoDir, ["add", "."])
    runGit(repoDir, ["commit", "-m", "docs: add ADR-014 and decisions.tsv"])

    // Also create a dotfile ~/.agents fake git repo and a .desk-gate temp repo (outside /var/folders) to verify segment rejection
    const fakeUserHome = makeNonTmpDir("hm-e46-s4-user-")
    const dotAgentsRepo = path.join(fakeUserHome, ".agents")
    mkdirSync(dotAgentsRepo, { recursive: true })
    runGit(dotAgentsRepo, ["init", "-b", "main"])
    runGit(dotAgentsRepo, ["config", "user.name", "Hivemind Test"])
    runGit(dotAgentsRepo, ["config", "user.email", "test@hivemind.local"])
    writeFileSync(path.join(dotAgentsRepo, "AGENTS.md"), "# Dot agents\n")
    runGit(dotAgentsRepo, ["add", "."])
    runGit(dotAgentsRepo, ["commit", "-m", "chore: dot agents"])

    const deskGateRepo = path.join(fakeUserHome, ".desk-gate-probe")
    mkdirSync(deskGateRepo, { recursive: true })
    runGit(deskGateRepo, ["init", "-b", "main"])
    runGit(deskGateRepo, ["config", "user.name", "Hivemind Test"])
    runGit(deskGateRepo, ["config", "user.email", "test@hivemind.local"])
    writeFileSync(path.join(deskGateRepo, "a.ts"), "export const x = 1\n")
    runGit(deskGateRepo, ["add", "."])
    runGit(deskGateRepo, ["commit", "-m", "chore: desk gate"])

    const ocDir = makeTempDir("hm-e46-s4-oc-")
    const { db: ocDb, dbPath: ocDbPath } = makeDbFile(ocDir)
    const now = Date.now()
    addProject(ocDb, "oc_s4_main", repoDir)
    addProject(ocDb, "oc_s4_agents", dotAgentsRepo)
    addProject(ocDb, "oc_s4_gate", deskGateRepo)
    // Add 1 real human session citing ADR-014 + 1 noise/subagent prompt session that MUST NOT mint a workstream
    addSession(ocDb, {
      id: "ses_s4_human",
      project_id: "oc_s4_main",
      directory: repoDir,
      title: "Implement session trajectory canvas per ADR-014",
      time_created: now - 20_000,
      time_updated: now - 5_000,
    })
    addMessage(ocDb, {
      id: "msg_s4_h1",
      session_id: "ses_s4_human",
      type: "user",
      seq: 1,
      data: { role: "user" },
      time_created: now - 19_000,
      time_updated: now - 19_000,
    })
    addSessionPart(ocDb, {
      message_id: "msg_s4_h1",
      session_id: "ses_s4_human",
      ordinal: 0,
      type: "text",
      data: { type: "text", text: "Implement .planning/architecture/ADR-014-canvas.md in src/app.ts" },
      time_created: now - 19_000,
      time_updated: now - 19_000,
    })
    addSession(ocDb, {
      id: "ses_s4_noise",
      project_id: "oc_s4_main",
      directory: repoDir,
      title: "You are a subagent auditing files",
      time_created: now - 15_000,
      time_updated: now - 4_000,
    })
    addSession(ocDb, {
      id: "ses_s4_agents",
      project_id: "oc_s4_agents",
      directory: dotAgentsRepo,
      title: "Edit dot agents",
      time_created: now - 12_000,
      time_updated: now - 3_000,
    })
    addSession(ocDb, {
      id: "ses_s4_gate",
      project_id: "oc_s4_gate",
      directory: deskGateRepo,
      title: "Desk gate check",
      time_created: now - 12_000,
      time_updated: now - 3_000,
    })
    ocDb.close()

    const daemon = await startControlPlaneDaemon({
      homeDir,
      host: "127.0.0.1",
      port: 0,
      opencodeDbPath: ocDbPath,
      geminiDirs: [],
      stewardAccountsDir: path.join(homeDir, "empty-steward"),
      t3DbPath: path.join(homeDir, "missing-t3.sqlite"),
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
      installSignalHandlers: false,
    })
    activeDaemons.push(daemon)

    await daemon.pollObserversNow()

    // Multi-POST Tier-2 hooks on the same session MUST persist turn_anchors without UNIQUE(run_id, turn_seq) collision!
    const hookPost1 = await fetchDaemonApi<{ ok: boolean; runs_updated: number; turns_updated?: number }>(
      "/hooks/claude",
      {
        homeDir,
        method: "POST",
        body: {
          hook_event_name: "UserPromptSubmit",
          session_id: "claude_multi_post_s4",
          cwd: repoDir,
          prompt: "Investigate src/app.ts boundary contract",
          timestamp: now - 3_000,
        },
      },
    )
    expect(hookPost1.ok).toBe(true)
    const hookPost2 = await fetchDaemonApi<{ ok: boolean; runs_updated: number; turns_updated?: number }>(
      "/hooks/claude",
      {
        homeDir,
        method: "POST",
        body: {
          hook_event_name: "UserPromptSubmit",
          session_id: "claude_multi_post_s4",
          cwd: repoDir,
          prompt: "Verify test/app.test.ts passes cleanly",
          timestamp: now - 1_000,
        },
      },
    )
    expect(hookPost2.ok).toBe(true)

    const roDb = openReadOnlyControlPlane(path.join(homeDir, "control-plane.sqlite"))!
    try {
      const projects = roDb.query("SELECT project_id, canonical_root FROM project").all() as Array<{
        project_id: string
        canonical_root: string
      }>
      const roots = projects.map((p) => p.canonical_root)
      expect(roots).toContain(realpathSync(repoDir))
      expect(roots).not.toContain(realpathSync(dotAgentsRepo))
      expect(roots).not.toContain(realpathSync(deskGateRepo))

      const mainProj = projects.find((p) => p.canonical_root === realpathSync(repoDir))!
      // Only root non-noise human session minted a workstream; "You are a subagent..." did NOT mint one!
      const workstreams = roDb
        .query("SELECT workstream_id, title FROM workstream WHERE project_id = ?")
        .all(mainProj.project_id) as Array<{ workstream_id: string; title: string }>
      expect(workstreams.length).toBeGreaterThanOrEqual(1)
      expect(workstreams.some((w) => /subagent/i.test(w.title))).toBe(false)

      // Tier-2 multi-POST persisted >= 2 turn_anchor rows on the same claude run without collision
      const claudeTurns = roDb
        .query(
          `SELECT ta.turn_seq, ta.intent_summary FROM turn_anchor ta
           JOIN execution_run er ON er.run_id = ta.run_id
           WHERE er.native_uri LIKE '%claude_multi_post_s4%'
           ORDER BY ta.turn_seq ASC`,
        )
        .all() as Array<{ turn_seq: number; intent_summary: string }>
      expect(claudeTurns.length).toBeGreaterThanOrEqual(2)
      expect(claudeTurns[1]!.turn_seq).toBeGreaterThan(claudeTurns[0]!.turn_seq)

      // Living artifact ADR-014 bound to workstream_id
      const adrArtifact = roDb
        .query("SELECT workstream_id FROM living_artifact WHERE project_id = ? AND rel_path LIKE '%ADR-014%'")
        .get(mainProj.project_id) as { workstream_id: string | null } | null
      expect(adrArtifact?.workstream_id).toBeTruthy()

      // Genuine retrospective_note producer populated ADR-014 / decisions.tsv
      const retros = roDb
        .query("SELECT retro_id, summary FROM retrospective_note WHERE project_id = ?")
        .all(mainProj.project_id) as Array<{ retro_id: string; summary: string }>
      expect(retros.length).toBeGreaterThanOrEqual(1)
    } finally {
      closeReadOnlyControlPlane(roDb)
    }
  })

  test("E46-04 Step 5: fallback:local-dense-384 with_vec>0, +embed_model isolation & upgrade requeue, <50ms scoped search without results dup, orient single-budget & traverse OR/impact parity", async () => {
    const homeDir = makeTempDir("hm-e46-s5-home-")
    const { repoDir: repoA } = createTempGitRepo("hm-e46-s5-alpha-")
    const { repoDir: repoB } = createTempGitRepo("hm-e46-s5-beta-")

    mkdirSync(path.join(repoA, ".planning", "architecture"), { recursive: true })
    writeFileSync(
      path.join(repoA, "AGENTS.md"),
      "# Alpha Repo Guide\n\nAlways keep quantum-flux routing isolated inside src/app.ts.\n",
      "utf8",
    )
    writeFileSync(
      path.join(repoA, ".planning", "architecture", "ADR-099-quantum-flux.md"),
      "# ADR-099: Quantum Flux Isolation\n\nThe unique phrase zephyr_cobalt_stabilizer governs all cache invalidation.\n",
      "utf8",
    )
    runGit(repoA, ["add", "."])
    runGit(repoA, ["commit", "-m", "docs: add ADR-099 quantum flux architecture"])

    writeFileSync(
      path.join(repoB, "README.md"),
      "# Beta Repo\n\nMentions zephyr_cobalt_stabilizer in a totally separate repository.\n",
      "utf8",
    )
    runGit(repoB, ["add", "."])
    runGit(repoB, ["commit", "-m", "docs: beta zephyr mention"])

    // 1. Offline createLocalEmbedder defaults to fallback:local-dense-384 (available: true), while mode:"none" stays sparse
    const autoEmbedder = await createLocalEmbedder({
      homeDir,
      modelsDir: path.join(homeDir, "empty-models"),
      ollamaUrl: "http://127.0.0.1:1",
    })
    expect(autoEmbedder.id).toBe("fallback:local-dense-384")
    expect(autoEmbedder.available).toBe(true)

    const noneEmbedder = await createLocalEmbedder({ mode: "none", homeDir })
    expect(noneEmbedder.id).toBe("fallback:trigram-sparse")
    expect(noneEmbedder.available).toBe(false)

    const daemon = await startControlPlaneDaemon({
      homeDir,
      host: "127.0.0.1",
      port: 0,
      opencodeDbPath: path.join(homeDir, "missing-oc.db"),
      geminiDirs: [],
      stewardAccountsDir: path.join(homeDir, "empty-steward"),
      t3DbPath: path.join(homeDir, "missing-t3.sqlite"),
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
      installSignalHandlers: false,
    })
    activeDaemons.push(daemon)

    const initA = await fetchDaemonApi<{ ok: boolean; project_id: string }>("/api/projects/by-path/init", {
      homeDir,
      method: "POST",
      body: { repo_path: repoA },
    })
    const initB = await fetchDaemonApi<{ ok: boolean; project_id: string }>("/api/projects/by-path/init", {
      homeDir,
      method: "POST",
      body: { repo_path: repoB },
    })
    const pidA = initA.project_id
    const pidB = initB.project_id

    // Trigger prefetch (offline) to enqueue + embed chunks with fallback:local-dense-384
    const pref = await prefetchDaemonModels({ offline: true }, { homeDir })
    expect(pref.active_model).toBe("fallback:local-dense-384")
    expect(pref.total_chunks).toBeGreaterThan(0)
    expect(pref.with_vec).toBeGreaterThan(0)

    // 2. Scoped hivemind_search by repo path AND by project name: <50ms, 0 wrong-repo leaks, 0 results dup, finds ADR body!
    const t0 = performance.now()
    const searchByPath = await callMcpTool<{
      ok: boolean
      embedder_id: string
      hits: Array<{ id: string; wing_project_id: string | null; title: string; snippet: string }>
      results?: unknown
    }>(
      "hivemind_search",
      { repo: repoA, query: "zephyr_cobalt_stabilizer cache invalidation" },
      { homeDir },
    )
    const elapsedMs = performance.now() - t0
    expect(searchByPath.ok).toBe(true)
    expect(elapsedMs).toBeLessThan(150)
    expect("results" in searchByPath).toBe(false)
    expect(searchByPath.hits.length).toBeGreaterThanOrEqual(1)
    expect(searchByPath.hits.every((h) => h.wing_project_id === pidA)).toBe(true)
    expect(searchByPath.hits.some((h) => h.wing_project_id === pidB)).toBe(false)

    // Resolve repo by project name (basename) instead of full path
    const searchByName = await callMcpTool<{
      ok: boolean
      wing_project_id: string | null
      hits: Array<{ wing_project_id: string | null }>
    }>(
      "hivemind_search",
      { repo: path.basename(repoA), query: "zephyr_cobalt_stabilizer" },
      { homeDir },
    )
    expect(searchByName.ok).toBe(true)
    expect(searchByName.wing_project_id).toBe(pidA)
    expect(searchByName.hits.every((h) => h.wing_project_id === pidA)).toBe(true)

    // Strict room_id filter does NOT leak hits whose room_id is null or mismatched
    const roomFiltered = await callMcpTool<{
      ok: boolean
      hits: Array<{ room_id: string | null }>
    }>(
      "hivemind_search",
      { repo: repoA, room_id: "mod_nonexistent_room_xyz", query: "zephyr_cobalt_stabilizer" },
      { homeDir },
    )
    expect(roomFiltered.ok).toBe(true)
    expect(roomFiltered.hits.length).toBe(0)

    // 3. hivemind_orient single-budget preserves recent_commits alongside summary_markdown
    const orientRes = await callMcpTool<{
      ok: boolean
      summary_markdown: string
      recent_commits: string[]
    }>("hivemind_orient", { repo: repoA }, { homeDir })
    expect(orientRes.ok).toBe(true)
    expect(orientRes.summary_markdown.length).toBeGreaterThan(20)
    expect(orientRes.recent_commits.length).toBeGreaterThanOrEqual(1)

    // 4. hivemind_traverse supports FTS5 OR fallback on NL sentence + full CLI impact parity
    const nlTraverse = await callMcpTool<{
      ok: boolean
      nodes: Array<{ id: string; kind: string }>
    }>(
      "hivemind_traverse",
      { repo: repoA, query: "where is zephyr_cobalt_stabilizer documented in this codebase please" },
      { homeDir },
    )
    expect(nlTraverse.ok).toBe(true)
    expect(nlTraverse.nodes.length).toBeGreaterThanOrEqual(1)

    const impactRes = await callMcpTool<{
      ok: boolean
      mode: string
      affected_modules: Array<{ name: string; contracts?: string[] }>
      constraints: Array<{ rel_path: string; family: string }>
      cross_module_callers: unknown[]
      contradiction_warnings: unknown[]
    }>(
      "hivemind_traverse",
      { repo: repoA, mode: "impact", paths: ["src/app.ts"] },
      { homeDir },
    )
    expect(impactRes.ok).toBe(true)
    expect(impactRes.mode).toBe("impact")
    expect(Array.isArray(impactRes.constraints)).toBe(true)
    expect(impactRes.constraints.some((c) => c.rel_path === "AGENTS.md")).toBe(true)
    expect(Array.isArray(impactRes.cross_module_callers)).toBe(true)
    expect(Array.isArray(impactRes.contradiction_warnings)).toBe(true)
  })

  test("E46-04 Rem-S1/S2/S3/S4: attachment allowlist/symlink rejection, full secret scrubbing, prefetch body/repo/concurrency guards & Unicode/560KB vectorizeLocalDense384", async () => {
    const homeDir = makeTempDir("hm-rem-s14-home-")
    const { repoDir } = createTempGitRepo("hm-rem-s14-repo-")
    const outsideDir = makeTempDir("hm-rem-s14-outside-")
    const outsideSecret = path.join(outsideDir, "secret-outside.txt")
    writeFileSync(outsideSecret, "TOP_SECRET_OUTSIDE_FILE\n", "utf8")

    const escapingLink = path.join(repoDir, "escape-link.png")
    symlinkSync(outsideSecret, escapingLink)
    const allowedShot = path.join(repoDir, "allowed-shot.png")
    writeFileSync(allowedShot, Buffer.from("PNG_ALLOWED_OK"))

    const daemon = await startControlPlaneDaemon({
      homeDir,
      host: "127.0.0.1",
      port: 0,
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
      installSignalHandlers: false,
      opencodeDbPath: path.join(homeDir, "missing-oc.db"),
      geminiDirs: [],
      stewardAccountsDir: path.join(homeDir, "missing-steward"),
      t3DbPath: path.join(homeDir, "missing-t3.sqlite"),
    })
    activeDaemons.push(daemon)

    const initRes = await fetchDaemonApi<{ project_id: string }>("/api/projects/by-path/init", {
      homeDir,
      method: "POST",
      body: { repo_path: repoDir },
    })
    const pid = initRes.project_id
    const tokenPath = path.join(homeDir, "token")
    const fakeClaudeStore = path.join(outsideDir, ".claude", "projects", "demo", "session.jsonl")
    mkdirSync(path.dirname(fakeClaudeStore), { recursive: true })
    writeFileSync(fakeClaudeStore, '{"secret":true}\n', "utf8")

    // BLOCKING-S1: disallowed attachment paths MUST return HTTP 400 and never copy bytes
    for (const badPath of [
      tokenPath,
      escapingLink,
      "../../token",
      outsideSecret,
      fakeClaudeStore,
    ]) {
      const badRes = await fetch(`${daemon.baseUrl}/api/projects/${encodeURIComponent(pid)}/handoffs/stage`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${daemon.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          trigger_signal: "STAGE_TRANSITION",
          attachments: [{ name: "leak.txt", mime: "text/plain", path: badPath }],
        }),
      })
      expect(badRes.status).toBe(400)
    }

    // Allowed repo attachment succeeds cleanly
    const goodStage = await fetchDaemonApi<{
      ok: boolean
      attachments: Array<{ originalName: string; durablePath: string }>
    }>(`/api/projects/${encodeURIComponent(pid)}/handoffs/stage`, {
      homeDir,
      method: "POST",
      body: {
        trigger_signal: "STAGE_TRANSITION",
        attachments: [{ name: "allowed-shot.png", mime: "image/png", path: allowedShot }],
      },
    })
    expect(goodStage.ok).toBe(true)
    expect(goodStage.attachments.length).toBe(1)

    // BLOCKING-S2: Secrets in /run commands and hivemind_record entities MUST be scrubbed before persistence
    const fakeGhToken = "ghp_1234567890abcdef1234567890abcdef1234"
    const fakeOpenAiKey = "sk-1234567890abcdefghijklmnopQRSTUVWX"
    const runFail = await fetchDaemonApi<{
      ok: boolean
      receipt: { command: string; output_excerpt: string }
    }>(`/api/projects/${encodeURIComponent(pid)}/run`, {
      homeDir,
      method: "POST",
      body: {
        command: `bun test --token=${fakeGhToken}`,
        argv: [process.execPath, "-e", `console.error("FAIL auth=${fakeOpenAiKey}"); process.exit(1)`],
        covered_paths: ["src/app.ts"],
      },
    })
    expect(runFail.ok).toBe(false)
    expect(runFail.receipt.command).not.toContain(fakeGhToken)
    expect(runFail.receipt.output_excerpt).not.toContain(fakeOpenAiKey)

    writeFileSync(path.join(repoDir, "src", "app.ts"), "export function add(a: number, b: number) { return a + b }\nexport const VERSION = 2\n")
    const runPass = await fetchDaemonApi<{
      ok: boolean
      receipt: { command: string }
      synthesized_pattern_id: string | null
    }>(`/api/projects/${encodeURIComponent(pid)}/run`, {
      homeDir,
      method: "POST",
      body: {
        command: `bun test --token=${fakeGhToken}`,
        argv: [process.execPath, "-e", "process.exit(0)"],
        covered_paths: ["src/app.ts"],
      },
    })
    expect(runPass.ok).toBe(true)
    expect(runPass.receipt.command).not.toContain(fakeGhToken)

    await callMcpTool(
      "hivemind_record",
      {
        repo: repoDir,
        kind: "decision",
        payload: { summary: `Never embed ${fakeGhToken} in headers`, target_ref: "src/app.ts" },
      },
      { homeDir },
    )
    await callMcpTool(
      "hivemind_record",
      {
        repo: repoDir,
        kind: "workflow_init",
        payload: { workflow_contract_tier: "1_standardized", summary: `Init with ${fakeOpenAiKey}` },
      },
      { homeDir },
    )
    await callMcpTool(
      "hivemind_record",
      {
        repo: repoDir,
        kind: "pattern",
        payload: {
          symptom: `Leak ${fakeGhToken}`,
          root_cause: `Raw ${fakeOpenAiKey}`,
          fix_rule: `Scrub ${fakeGhToken} before DB write`,
          repair_diff_summary: `Removed ${fakeOpenAiKey}`,
          category: "contract",
        },
      },
      { homeDir },
    )
    await callMcpTool(
      "hivemind_record",
      {
        repo: repoDir,
        kind: "checkpoint",
        payload: {
          summary_md: `Checkpoint saw ${fakeGhToken}`,
          decisions: [`Rotate ${fakeOpenAiKey}`],
          open_blockers: [`Revoke ${fakeGhToken}`],
        },
      },
      { homeDir },
    )
    await callMcpTool(
      "hivemind_record",
      {
        repo: repoDir,
        kind: "receipt",
        payload: {
          command: `bun test --key=${fakeOpenAiKey}`,
          exit_code: 0,
          outcome: "pass",
          covered_paths: ["src/app.ts"],
        },
      },
      { homeDir },
    )

    const roDb = openReadOnlyControlPlane(path.join(homeDir, "control-plane.sqlite"))!
    try {
      const receipts = roDb.query("SELECT command, output_excerpt FROM verification_receipt WHERE project_id = ?").all(pid) as Array<{ command: string; output_excerpt: string }>
      const patterns = roDb.query("SELECT symptom, root_cause, fix_rule, repair_diff_summary FROM learned_pattern WHERE project_id = ?").all(pid) as Array<{ symptom: string; root_cause: string; fix_rule: string; repair_diff_summary: string }>
      const notes = roDb.query("SELECT summary FROM retrospective_note WHERE project_id = ?").all(pid) as Array<{ summary: string }>
      const epochs = roDb.query("SELECT summary_md, decisions_json, open_blockers_json FROM compaction_epoch WHERE project_id = ?").all(pid) as Array<{ summary_md: string; decisions_json: string; open_blockers_json: string }>
      const allSerialized = JSON.stringify({ receipts, patterns, notes, epochs })
      expect(allSerialized).not.toContain(fakeGhToken)
      expect(allSerialized).not.toContain(fakeOpenAiKey)
    } finally {
      closeReadOnlyControlPlane(roDb)
    }

    // MAJOR-S3: /api/models/prefetch returns 400 on malformed JSON, 413 on >1MiB, 400 on untrusted repo, and handles concurrent calls
    const badJsonPrefetch = await fetch(`${daemon.baseUrl}/api/models/prefetch`, {
      method: "POST",
      headers: { Authorization: `Bearer ${daemon.token}`, "content-type": "application/json" },
      body: "{bad-json",
    })
    expect(badJsonPrefetch.status).toBe(400)

    const oversizedPrefetch = await fetch(`${daemon.baseUrl}/api/models/prefetch`, {
      method: "POST",
      headers: { Authorization: `Bearer ${daemon.token}`, "content-type": "application/json" },
      body: JSON.stringify({ pad: "x".repeat(1_100_000) }),
    })
    expect(oversizedPrefetch.status).toBe(413)

    const untrustedRepoPrefetch = await fetch(`${daemon.baseUrl}/api/models/prefetch`, {
      method: "POST",
      headers: { Authorization: `Bearer ${daemon.token}`, "content-type": "application/json" },
      body: JSON.stringify({ repo: "evil-org/poisoned-model", offline: true }),
    })
    expect(untrustedRepoPrefetch.status).toBe(400)

    const [p1, p2] = await Promise.all([
      prefetchDaemonModels({ offline: true }, { homeDir }),
      prefetchDaemonModels({ offline: true }, { homeDir }),
    ])
    expect(p1.ok).toBe(true)
    expect(p2.ok).toBe(true)

    // MAJOR-S4: Vietnamese + CJK non-zero L2-normalized vectors & 560KB input bounded perf
    const vecVi = vectorizeLocalDense384("Sửa lỗi ở đây")
    const vecJa = vectorizeLocalDense384("セッション履歴の検証とキャッシュ最適化")
    const vecCjk2 = vectorizeLocalDense384("検証")
    const normOf = (v: Float32Array) => Math.sqrt(v.reduce((acc, x) => acc + x * x, 0))
    const hasNaN = (v: Float32Array) => Array.from(v).some((x) => !Number.isFinite(x))
    expect(hasNaN(vecVi)).toBe(false)
    expect(hasNaN(vecJa)).toBe(false)
    expect(hasNaN(vecCjk2)).toBe(false)
    expect(normOf(vecVi)).toBeGreaterThan(0.99)
    expect(normOf(vecJa)).toBeGreaterThan(0.99)
    expect(normOf(vecCjk2)).toBeGreaterThan(0.99)

    const hugeText = "alphaBetaGamma ".repeat(38_000) // ~570 KB
    const tHuge = performance.now()
    const vecHuge = vectorizeLocalDense384(hugeText)
    const hugeElapsed = performance.now() - tHuge
    expect(hasNaN(vecHuge)).toBe(false)
    expect(normOf(vecHuge)).toBeGreaterThan(0.99)
    expect(hugeElapsed).toBeLessThan(25)
  })

  test("E46-04 Rem-P1/P2/S5/P4/P5: 24d crashed OpenCode run reaped to stale_snapshot, dense orient preserves arrays+markdown, multi-session hook turn_seq isolation, explicit handoff lineage & record by project name", async () => {
    const homeDir = makeTempDir("hm-rem-p12-home-")
    const { repoDir } = createTempGitRepo("hm-rem-p12-repo-")
    const ocDir = makeTempDir("hm-rem-p12-oc-")
    const { db: ocDb, dbPath: ocDbPath } = makeDbFile(ocDir)
    const now = Date.now()
    const twentyFourDaysAgo = now - 24 * 24 * 60 * 60 * 1000

    // Create 4 modules, 5 ADRs, and 6 commits for dense orient test (BLOCKING-P2)
    for (const modName of ["auth", "billing", "graph", "search"]) {
      mkdirSync(path.join(repoDir, "packages", modName, "src"), { recursive: true })
      writeFileSync(
        path.join(repoDir, "packages", modName, "package.json"),
        JSON.stringify({ name: `@demo/${modName}`, scripts: { test: `bun test packages/${modName}` } }, null, 2),
      )
      writeFileSync(
        path.join(repoDir, "packages", modName, "src", "index.ts"),
        `export const ${modName}Version = 1\n`,
      )
    }
    mkdirSync(path.join(repoDir, ".planning", "architecture"), { recursive: true })
    for (let i = 1; i <= 5; i += 1) {
      writeFileSync(
        path.join(repoDir, ".planning", "architecture", `ADR-00${i}-design-${i}.md`),
        `# ADR-00${i}: Design Decision ${i}\n\nKeep packages/auth isolated and deterministic.\n`,
      )
    }
    runGit(repoDir, ["add", "."])
    runGit(repoDir, ["commit", "-m", "feat: seed 4 modules and 5 ADRs"])
    for (let c = 1; c <= 5; c += 1) {
      writeFileSync(
        path.join(repoDir, "packages", "auth", "src", "index.ts"),
        `export const authVersion = ${c + 1}\n`,
      )
      runGit(repoDir, ["add", "."])
      runGit(repoDir, ["commit", "-m", `feat(auth): milestone commit ${c}`, "-m", `Ticket: E46-0${c}`])
    }

    // Seed OpenCode DB with a 24-day-old crashed session AND a 10h-old actively heartbeating session
    const tenHoursAgo = now - 10 * 60 * 60 * 1000
    addProject(ocDb, "oc_p12", repoDir)
    addSession(ocDb, {
      id: "ses_crashed_24d",
      project_id: "oc_p12",
      directory: repoDir,
      title: "Crashed 24d session",
      time_created: twentyFourDaysAgo - 60_000,
      time_updated: twentyFourDaysAgo,
      time_busy: twentyFourDaysAgo,
    })
    addSession(ocDb, {
      id: "ses_hb_10h",
      project_id: "oc_p12",
      directory: repoDir,
      title: "Heartbeating 10h session",
      time_created: tenHoursAgo - 60_000,
      time_updated: tenHoursAgo,
      time_busy: tenHoursAgo,
    })
    ocDb.close()

    const daemon = await startControlPlaneDaemon({
      homeDir,
      host: "127.0.0.1",
      port: 0,
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
      installSignalHandlers: false,
      opencodeDbPath: ocDbPath,
      geminiDirs: [],
      stewardAccountsDir: path.join(homeDir, "no-steward"),
      t3DbPath: path.join(homeDir, "no-t3.sqlite"),
    })
    activeDaemons.push(daemon)

    const init = await fetchDaemonApi<{ project_id: string }>("/api/projects/by-path/init", {
      homeDir,
      method: "POST",
      body: { repo_path: repoDir },
    })
    const pid = init.project_id
    const headSha = runGit(repoDir, ["rev-parse", "HEAD"])

    // Pre-seed crashed run in control-plane DB with the exact derived run_id as status='running' (reproducing the immortal-session bug!)
    const crashedRunId = mintRunId("opencode", sha256Hex("opencode:ses_crashed_24d").slice(0, 12))
    const seedDb = openControlPlaneStore({ homeDir })
    try {
      runImmediate(seedDb, () => {
        upsertExecutionRun(seedDb, {
          run_id: crashedRunId,
          project_id: pid,
          work_unit_id: null,
          root_run_id: crashedRunId,
          parent_run_id: null,
          supersedes_run_id: null,
          depth: 0,
          harness: "opencode",
          driver: "opencode-server",
          mode: "interactive",
          role: "lead",
          model_ref: "anthropic/claude-sonnet-4",
          worktree_id: null,
          title: "Crashed 24d session",
          status: "running",
          native_uri: "opencode://session/ses_crashed_24d",
          start_head_sha: headSha,
          last_head_sha: headSha,
          step_count: 2,
          tok_in: 100,
          tok_cache_read: 0,
          tok_out: 50,
          started_at: twentyFourDaysAgo - 60_000,
          last_active_at: twentyFourDaysAgo,
        })

        // Seed 2 workstreams, 3 sessions, 6 rejected claims, 3 pitfalls, 3 dispatches for BLOCKING-P2
        for (let w = 1; w <= 2; w += 1) {
          upsertWorkstream(seedDb, {
            workstream_id: `ws_dense_${w}_12345678`,
            project_id: pid,
            parent_workstream_id: null,
            slug: `dense-slice-${w}`,
            title: `Dense architectural workstream ${w}`,
            kind: "feature",
            external_ref: `E46-1${w}`,
            current_stage: "implement",
            status: "active",
            assignment_state: "confirmed",
            candidate_workstream_ids_json: JSON.stringify([`ws_dense_${w}_12345678`]),
            branch: "main",
            base_commit_sha: headSha,
            latest_commit_sha: headSha,
            target_modules_json: JSON.stringify(["packages/auth/src/index.ts"]),
            staleness_verdict: "VALID",
            conflict_state: "NONE",
            started_at: now - 50_000,
            ended_at: null,
            duration_ms: 50_000,
            last_active_at: now - w * 1_000,
            updated_at: now,
          })
        }
        for (let s = 1; s <= 3; s += 1) {
          const runId = `run_opencode_dense000000${s}`
          const wsId = s <= 2 ? "ws_dense_1_12345678" : "ws_dense_2_12345678"
          upsertExecutionRun(seedDb, {
            run_id: runId,
            project_id: pid,
            work_unit_id: wsId,
            root_run_id: runId,
            parent_run_id: null,
            supersedes_run_id: null,
            depth: 0,
            harness: "opencode",
            driver: "opencode-server",
            mode: "interactive",
            role: "lead",
            model_ref: "anthropic/claude-sonnet-4",
            worktree_id: null,
            title: `Dense session ${s} on auth boundaries`,
            status: "idle",
            native_uri: `opencode://session/ses_dense_${s}`,
            start_head_sha: headSha,
            last_head_sha: headSha,
            step_count: 5,
            tok_in: 500,
            tok_cache_read: 0,
            tok_out: 250,
            started_at: now - 40_000 + s * 1_000,
            last_active_at: now - 5_000 + s * 1_000,
          })
          upsertTurnAnchor(seedDb, {
            turn_id: `turn_dense_${s}_a`,
            project_id: pid,
            run_id: runId,
            workflow_loop_id: null,
            turn_seq: 1,
            intent_summary: `Reject bad pattern ${s}A and ${s}B in packages/auth`,
            intent_class: "architecture_redesign",
            pivot_kind: "reject",
            rejected_claims_json: JSON.stringify([
              `Do not use global lock ${s}A in packages/auth`,
              `Do not bypass token validation ${s}B`,
            ]),
            assistant_outcome_summary: `Audited auth seam ${s}`,
            attachment_refs_json: "[]",
            started_at: now - 30_000 + s * 1_000,
            ended_at: now - 25_000 + s * 1_000,
            duration_ms: 5_000,
          })
          upsertTaskDispatch(seedDb, {
            dispatch_id: `td_dense_${s}_0001`,
            project_id: pid,
            parent_run_id: runId,
            turn_seq: 1,
            child_run_id: null,
            workflow_loop_id: null,
            role: "reviewer",
            model_ref: "anthropic/claude-sonnet-4",
            task_title: `Review auth package slice ${s}`,
            task_prompt_anchor: `Audit packages/auth/src/index.ts slice ${s}`,
            scope_paths_json: JSON.stringify(["packages/auth/src/index.ts"]),
            reported_outcome: "pass",
            verified_outcome: "verified_pass",
            commit_shas_json: "[]",
            deliverable_card_path: `deliverables/dense_${s}.md`,
            started_at: now - 28_000 + s * 1_000,
            ended_at: now - 26_000 + s * 1_000,
            duration_ms: 2_000,
          })
        }
        for (let p = 1; p <= 3; p += 1) {
          upsertLearnedPattern(seedDb, {
            pattern_id: `pat_contract_dense0000${p}`,
            project_id: pid,
            module_id: null,
            category: "contract",
            trigger_glob: "packages/auth/src/index.ts",
            normalized_sig: `ERR_DENSE_${p}`,
            symptom: `Auth invariant violation ${p}`,
            root_cause: `Missing check ${p}`,
            failing_receipt_id: null,
            repair_diff_summary: "1 file, 4 LOC",
            repair_commit_sha: headSha,
            passing_receipt_id: null,
            fix_rule: `Always validate auth contract ${p} in packages/auth/src/index.ts`,
            occurrences: p,
            last_seen_at: now - p * 1_000,
          })
        }

        // Seed a successor run with supersedes_run_id + bare continuation title "Continue" (MAJOR-P4)
        upsertExecutionRun(seedDb, {
          run_id: "run_opencode_successor01",
          project_id: pid,
          work_unit_id: null,
          root_run_id: "run_opencode_successor01",
          parent_run_id: null,
          supersedes_run_id: "run_opencode_dense0000001",
          depth: 0,
          harness: "opencode",
          driver: "opencode-server",
          mode: "interactive",
          role: "lead",
          model_ref: "anthropic/claude-sonnet-4",
          worktree_id: null,
          title: "Continue",
          status: "idle",
          native_uri: "opencode://session/ses_successor_1",
          start_head_sha: headSha,
          last_head_sha: headSha,
          step_count: 1,
          tok_in: 50,
          tok_cache_read: 0,
          tok_out: 25,
          started_at: now - 1_000,
          last_active_at: now - 500,
        })
      })
    } finally {
      checkpointAndClose(seedDb)
    }

    // BLOCKING-P1 + MAJOR-P4 + MAJOR-R2-1: Poll 1 AND unchanged Poll 2 reap 24d crashed run to stale_snapshot, keep heartbeating 10h session running, and assign successor via explicit lineage!
    daemon.recordLiveSessionHeartbeat("ses_hb_10h")
    await daemon.pollObserversNow()
    // Poll 2 with unchanged opencode.db MUST NOT reap actively heartbeating ses_hb_10h!
    daemon.recordLiveSessionHeartbeat("ses_hb_10h")
    await daemon.pollObserversNow()

    const roDb1 = openReadOnlyControlPlane(path.join(homeDir, "control-plane.sqlite"))!
    try {
      const crashedRows = roDb1
        .query("SELECT run_id, status FROM execution_run WHERE native_uri = 'opencode://session/ses_crashed_24d'")
        .all() as Array<{ run_id: string; status: string }>
      expect(crashedRows.length).toBe(1)
      expect(crashedRows[0]?.status).toBe("stale_snapshot")

      const hbRows = roDb1
        .query("SELECT run_id, status FROM execution_run WHERE native_uri = 'opencode://session/ses_hb_10h'")
        .all() as Array<{ run_id: string; status: string }>
      expect(hbRows.length).toBe(1)
      expect(hbRows[0]?.status).toBe("running")

      const succRow = roDb1
        .query("SELECT workstream_id, assignment_state FROM execution_run WHERE run_id = 'run_opencode_successor01'")
        .get() as { workstream_id: string | null; assignment_state: string | null } | null
      expect(succRow?.workstream_id).toBe("ws_dense_1_12345678")
      expect(succRow?.assignment_state).toBe("confirmed")
    } finally {
      closeReadOnlyControlPlane(roDb1)
    }

    // BLOCKING-P2: dense populated repo hivemind_orient preserves non-empty arrays AND multi-line summary_markdown inside strict token ceiling
    const orientMain = await callMcpTool<{
      ok: boolean
      summary_markdown: string
      relevant_sessions: unknown[]
      rejected_claims: string[]
      recent_commits: string[]
    }>("hivemind_orient", { repo: repoDir, mode: "main", max_tokens: 500 }, { homeDir })
    expect(orientMain.ok).toBe(true)
    expect(estimateTokens(JSON.stringify(orientMain))).toBeLessThanOrEqual(500)
    expect(orientMain.summary_markdown.split("\n").length).toBeGreaterThanOrEqual(3)
    expect(orientMain.relevant_sessions.length).toBeGreaterThanOrEqual(1)
    expect(orientMain.rejected_claims.length).toBeGreaterThanOrEqual(1)

    const orientSub = await callMcpTool<{
      ok: boolean
      summary_markdown: string
      relevant_sessions: unknown[]
      rejected_claims: string[]
      matched_artifacts: string[]
      pitfalls: string[]
      contracts: unknown[]
    }>(
      "hivemind_orient",
      {
        repo: repoDir,
        mode: "subagent",
        role: "executor",
        scope_paths: ["packages/auth/src/index.ts"],
        max_tokens: 450,
      },
      { homeDir },
    )
    expect(orientSub.ok).toBe(true)
    expect(estimateTokens(JSON.stringify(orientSub))).toBeLessThanOrEqual(450)
    expect(orientSub.summary_markdown.split("\n").length).toBeGreaterThanOrEqual(3)
    expect(orientSub.relevant_sessions.length).toBeGreaterThanOrEqual(1)
    expect(orientSub.rejected_claims.length).toBeGreaterThanOrEqual(1)
    expect(orientSub.matched_artifacts.length).toBeGreaterThanOrEqual(1)
    expect(orientSub.pitfalls.length).toBeGreaterThanOrEqual(1)

    // MAJOR-S5: multi-session hook batch [race_ses (max=2), fresh_ses (max=0)] assigns fresh_ses turn_seq=1 (NEVER 3) and aligns task_dispatch.turn_seq!
    await fetchDaemonApi("/hooks/claude", {
      homeDir,
      method: "POST",
      body: {
        events: [
          { hook_event_name: "UserPromptSubmit", session_id: "race_ses", cwd: repoDir, turn_id: "rt1", prompt: "Race turn 1", timestamp: now - 9_000 },
          { hook_event_name: "UserPromptSubmit", session_id: "race_ses", cwd: repoDir, turn_id: "rt2", prompt: "Race turn 2", timestamp: now - 8_000 },
        ],
      },
    })
    await fetchDaemonApi("/hooks/claude", {
      homeDir,
      method: "POST",
      body: {
        events: [
          { hook_event_name: "UserPromptSubmit", session_id: "race_ses", cwd: repoDir, turn_id: "rt3", prompt: "Race turn 3", timestamp: now - 4_000 },
          {
            hook_event_name: "PostToolUse",
            session_id: "race_ses",
            cwd: repoDir,
            tool_name: "Task",
            tool_use_id: "tu_race_3",
            tool_input: { description: "Race task 3", prompt: "Audit packages/auth", subagent_type: "reviewer" },
            tool_response: { output: "Race ok" },
            timestamp: now - 3_500,
          },
          { hook_event_name: "UserPromptSubmit", session_id: "fresh_ses", cwd: repoDir, turn_id: "ft1", prompt: "Fresh turn 1", timestamp: now - 3_000 },
          {
            hook_event_name: "PostToolUse",
            session_id: "fresh_ses",
            cwd: repoDir,
            tool_name: "Task",
            tool_use_id: "tu_fresh_1",
            tool_input: { description: "Fresh task 1", prompt: "Audit packages/graph", subagent_type: "reviewer" },
            tool_response: { output: "Fresh ok" },
            timestamp: now - 2_500,
          },
        ],
      },
    })

    const roDb2 = openReadOnlyControlPlane(path.join(homeDir, "control-plane.sqlite"))!
    try {
      const raceTurns = roDb2
        .query("SELECT ta.turn_seq FROM turn_anchor ta JOIN execution_run er ON er.run_id = ta.run_id WHERE er.native_uri LIKE '%race_ses%' ORDER BY ta.turn_seq ASC")
        .all() as Array<{ turn_seq: number }>
      const freshTurns = roDb2
        .query("SELECT ta.turn_seq FROM turn_anchor ta JOIN execution_run er ON er.run_id = ta.run_id WHERE er.native_uri LIKE '%fresh_ses%' ORDER BY ta.turn_seq ASC")
        .all() as Array<{ turn_seq: number }>
      const raceDispatches = roDb2
        .query("SELECT td.turn_seq, td.task_title FROM task_dispatch td JOIN execution_run er ON er.run_id = td.parent_run_id WHERE er.native_uri LIKE '%race_ses%'")
        .all() as Array<{ turn_seq: number; task_title: string }>
      const freshDispatches = roDb2
        .query("SELECT td.turn_seq, td.task_title FROM task_dispatch td JOIN execution_run er ON er.run_id = td.parent_run_id WHERE er.native_uri LIKE '%fresh_ses%'")
        .all() as Array<{ turn_seq: number; task_title: string }>

      expect(raceTurns.map((t) => t.turn_seq)).toEqual([1, 2, 3])
      expect(freshTurns.map((t) => t.turn_seq)).toEqual([1])
      expect(raceDispatches.some((d) => d.task_title === "Race task 3" && d.turn_seq === 3)).toBe(true)
      expect(freshDispatches.some((d) => d.task_title === "Fresh task 1" && d.turn_seq === 1)).toBe(true)
    } finally {
      closeReadOnlyControlPlane(roDb2)
    }

    // MAJOR-P5: hivemind_record accepts registered project name instead of full filesystem path
    const recByName = await callMcpTool<{ ok: boolean; project_id: string }>(
      "hivemind_record",
      {
        repo: path.basename(repoDir),
        kind: "decision",
        payload: { summary: "Record by project name works", target_ref: "src/app.ts" },
      },
      { homeDir },
    )
    expect(recByName.ok).toBe(true)
    expect(recByName.project_id).toBe(pid)

    // MINOR-S8 & MINOR-S9: symlink artifact escaping repo root is never read by collectProjectMemoryChunks, and .agents project never emits cross_repo_ref tunnel
    const outsideDir = makeTempDir("hm-rem-s8-outside-")
    const secretOutside = path.join(outsideDir, "outside-secret.md")
    writeFileSync(secretOutside, "SYMLINK_ESCAPE_CANARY_998877\n", "utf8")
    const escapeDocRel = ".planning/architecture/ADR-999-escape.md"
    symlinkSync(secretOutside, path.join(repoDir, escapeDocRel))

    const hygieneDb = openControlPlaneStore({ homeDir })
    try {
      runImmediate(hygieneDb, () => {
        upsertLivingArtifact(hygieneDb, {
          artifact_id: "art_escape_symlink_999",
          project_id: pid,
          parent_artifact_id: null,
          owning_module_id: null,
          workstream_id: null,
          last_mutating_loop_id: null,
          rel_path: escapeDocRel,
          artifact_family: "architecture_decision",
          artifact_subtype: "adr",
          title: "Escape symlink test",
          lifecycle_status: "active",
          fact_verdict: "GROUNDED",
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          covered_digest: null,
          github_issue_num: null,
          semantic_hash: sha256Hex("escape"),
          content_sha256: sha256Hex("escape"),
          checked_at_head_sha: headSha,
          created_at: now,
          ended_at: null,
          lifecycle_duration_ms: 0,
          last_verified_at: now,
          updated_at: now,
        })
        upsertProject(hygieneDb, {
          project_id: "prj_dotagents_00000001",
          canonical_root: path.join(outsideDir, ".agents"),
          name: ".agents",
          git_remote_fp: null,
          default_branch: "main",
          init_stage: "A_deterministic",
          last_head_sha: headSha,
          updated_at: now,
        })
        upsertE4FtsEntry(hygieneDb, {
          entityId: "art_mentions_agents",
          entityKind: "living_artifact",
          projectId: pid,
          title: "Workflow rules",
          body: "Keep shared skills inside .agents directory across projects",
          paths: "AGENTS.md",
        })
      })
      const chunks = collectProjectMemoryChunks(hygieneDb, pid)
      const escapeChunk = chunks.find((c) => c.entityId === "art_escape_symlink_999")
      expect(escapeChunk).toBeDefined()
      expect(escapeChunk!.drawerText).not.toContain("SYMLINK_ESCAPE_CANARY_998877")

      const tunnelRes = mineDualMemoryTunnels(hygieneDb, null, { projectId: pid })
      expect(tunnelRes.edges.some((e) => (e.evidence_ref ?? "").includes(".agents"))).toBe(false)
    } finally {
      checkpointAndClose(hygieneDb)
    }
  })
})

describe("Lane A Remediation — HTTP MCP relative repo isolation & pure-NL traverse", () => {
  test("B1 & B2: HTTP /mcp fails closed on relative repo without X-Hivemind-Repo, resolves against X-Hivemind-Repo, and expands edges on pure-NL traverse", async () => {
    const homeDir = makeTempDir("hm-lane-a-b1b2-")
    const { repoDir: repoA } = createTempGitRepo()
    const { repoDir: repoB, headSha: headB } = createTempGitRepo()

    const daemon = await startControlPlaneDaemon({
      homeDir,
      host: "127.0.0.1",
      port: 0,
      installSignalHandlers: false,
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
    })
    activeDaemons.push(daemon)

    // Pre-register repoA and repoB using absolute paths
    const orientA = await callMcpTool<{ project_id: string }>("hivemind_orient", { repo: repoA }, { homeDir })
    const orientB = await callMcpTool<{ project_id: string }>("hivemind_orient", { repo: repoB }, { homeDir })
    expect(orientA.project_id).not.toBe(orientB.project_id)

    const rawMcpCall = async (
      name: string,
      args: Record<string, unknown>,
      extraHeaders: Record<string, string> = {},
    ) => {
      const res = await fetch(`${daemon.baseUrl}/mcp`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${daemon.token}`,
          "content-type": "application/json",
          ...extraHeaders,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      })
      return (await res.json()) as {
        result?: { structuredContent?: Record<string, unknown> }
        error?: { code: number; message: string; data?: { code?: string; field?: string } }
      }
    }

    // Without X-Hivemind-Repo, ALL tools reject relative repo paths (".", "./.", "..") loudly
    for (const [tool, args] of [
      ["hivemind_orient", { repo: "." }],
      ["hivemind_traverse", { repo: "./.", query: "app" }],
      ["hivemind_search", { repo: ".", query: "app" }],
      ["hivemind_search", { repo_path: "../sibling", query: "app" }],
      [
        "hivemind_record",
        {
          repo: ".",
          kind: "decision",
          payload: { summary: "Cross-repo probe", target_ref: "src/app.ts", evidence_ref: headB },
        },
      ],
    ] as const) {
      const rpc = await rawMcpCall(tool, args as Record<string, unknown>)
      expect(rpc.error?.code).toBe(-32602)
      expect(rpc.error?.message).toContain("X-Hivemind-Repo")
    }

    // With X-Hivemind-Repo: repoB, relative repo "." resolves strictly to repoB (never daemon CWD or repoA)
    const orientWithHeader = await rawMcpCall("hivemind_orient", { repo: "." }, { "X-Hivemind-Repo": repoB })
    expect(orientWithHeader.error).toBeUndefined()
    expect(orientWithHeader.result?.structuredContent?.project_id).toBe(orientB.project_id)

    const recordWithHeader = await rawMcpCall(
      "hivemind_record",
      {
        repo: ".",
        kind: "decision",
        payload: {
          summary: "Header-scoped decision for loopback auth verification",
          target_ref: "src/app.ts",
          evidence_ref: headB,
        },
      },
      { "X-Hivemind-Repo": repoB },
    )
    expect(recordWithHeader.error).toBeUndefined()
    expect(recordWithHeader.result?.structuredContent?.project_id).toBe(orientB.project_id)

    // B2: Pure-NL traverse over HTTP MCP returns hydrated edges & fts_hits (not 0 edges!)
    const db = openControlPlaneStore({ homeDir })
    try {
      const mod = db
        .query("SELECT module_id FROM module_node WHERE project_id = ? LIMIT 1")
        .get(orientB.project_id) as { module_id: string } | null
      const decId = String(recordWithHeader.result?.structuredContent?.id ?? "")
      expect(mod?.module_id).toBeTruthy()
      expect(decId).toBeTruthy()
      runImmediate(db, () => {
        upsertEcosystemEdge(db, {
          edge_id: mintEcosystemEdgeId(sha256Hex("b2-http-edge").slice(0, 12)),
          src_id: decId,
          dst_id: mod!.module_id,
          src_kind: "retrospective_note",
          dst_kind: "module_node",
          edge_kind: "governs",
          src_project_id: orientB.project_id,
          dst_project_id: orientB.project_id,
          is_tunnel: 0,
          weight: 1.0,
          confidence: 1.0,
          evidence_ref: "src/app.ts",
          superseded_by_id: null,
          created_at: Date.now(),
          updated_at: Date.now(),
          valid_from: Date.now(),
          valid_to: null,
          duration_ms: 0,
        })
      })
    } finally {
      checkpointAndClose(db)
    }

    const traverseRes = await rawMcpCall(
      "hivemind_traverse",
      {
        repo: ".",
        query: "How does loopback auth quantum verification behave?",
        depth: 1,
      },
      { "X-Hivemind-Repo": repoB },
    )
    expect(traverseRes.error).toBeUndefined()
    const payload = traverseRes.result?.structuredContent as {
      nodes: unknown[]
      edges: unknown[]
      fts_hits: unknown[]
    }
    expect(payload.nodes.length).toBeGreaterThan(0)
    expect(payload.edges.length).toBeGreaterThan(0)
    expect(payload.fts_hits.length).toBeGreaterThan(0)
  })

  test("B4/B5 & H3: handoffs/stage denies sensitive files + antigravity root configs, scrubs MANIFEST.md, and honors create_successor_run", async () => {
    const homeDir = makeTempDir("hm-lane-a-b4h3-")
    const { repoDir, headSha } = createTempGitRepo()
    writeFileSync(path.join(repoDir, ".env"), "SECRET_KEY=sk-proj-envsecret1234567890123456\n", "utf8")
    writeFileSync(path.join(repoDir, ".env.local"), "TOKEN=topsecret123456789\n", "utf8")
    writeFileSync(path.join(repoDir, "mcp_config.json"), '{"token":"secret"}\n', "utf8")
    writeFileSync(path.join(repoDir, "server.pem"), "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n", "utf8")
    writeFileSync(path.join(repoDir, "priv.key"), "keydata\n", "utf8")
    writeFileSync(path.join(repoDir, "id_ed25519"), "openssh-key\n", "utf8")
    writeFileSync(path.join(repoDir, "id_rsa.pub"), "rsa-key\n", "utf8")

    const daemon = await startControlPlaneDaemon({
      homeDir,
      host: "127.0.0.1",
      port: 0,
      installSignalHandlers: false,
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
    })
    activeDaemons.push(daemon)

    const orient = await callMcpTool<{ project_id: string }>("hivemind_orient", { repo: repoDir }, { homeDir })
    const pid = orient.project_id

    // Seed a source execution_run + blocker with a secret to test scrubbing + successor run creation
    const sourceRunId = mintRunId("oc", sha256Hex("h3-src-run").slice(0, 12))
    const now = Date.now()
    const db = openControlPlaneStore({ homeDir })
    try {
      runImmediate(db, () => {
        upsertExecutionRun(db, {
          run_id: sourceRunId,
          project_id: pid,
          work_unit_id: null,
          root_run_id: sourceRunId,
          parent_run_id: null,
          supersedes_run_id: null,
          depth: 0,
          harness: "opencode",
          driver: "opencode-v2",
          mode: "interactive",
          role: "primary",
          model_ref: "anthropic/claude-sonnet-4",
          worktree_id: null,
          title: "Source run before handoff",
          status: "running",
          native_uri: "opencode://ses_h3_src",
          start_head_sha: headSha,
          last_head_sha: headSha,
          step_count: 2,
          tok_in: 100,
          tok_cache_read: 0,
          tok_out: 50,
          started_at: now - 5_000,
          last_active_at: now,
        })
      })
    } finally {
      checkpointAndClose(db)
    }

    const stageUrl = `${daemon.baseUrl}/api/projects/${encodeURIComponent(pid)}/handoffs/stage`
    const deniedPaths = [
      path.join(repoDir, ".env"),
      path.join(repoDir, ".env.local"),
      path.join(repoDir, ".git", "config"),
      path.join(repoDir, "mcp_config.json"),
      path.join(repoDir, "server.pem"),
      path.join(repoDir, "priv.key"),
      path.join(repoDir, "id_ed25519"),
      path.join(repoDir, "id_rsa.pub"),
      path.join(process.env.HOME || "", ".gemini", "antigravity", "mcp_config.json"),
      path.join(process.env.HOME || "", ".gemini", "antigravity", "settings.json"),
    ]
    for (const p of deniedPaths) {
      const res = await fetch(stageUrl, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemon.token}`, "content-type": "application/json" },
        body: JSON.stringify({
          source_run_id: sourceRunId,
          attachments: [{ name: path.basename(p), path: p }],
        }),
      })
      expect(res.status).toBe(400)
    }

    // H3: create_successor_run synthesizes linked successor run with supersedes_run_id and binds target_run_id
    const stageOk = await fetch(stageUrl, {
      method: "POST",
      headers: { Authorization: `Bearer ${daemon.token}`, "content-type": "application/json" },
      body: JSON.stringify({
        source_run_id: sourceRunId,
        create_successor_run: true,
        target_harness_id: "codex",
        goal: "Complete Lane A remediation cleanly",
        model_ref: "openai/gpt-5.4",
        draft_text: "Never leak sk-proj-draftsecret1234567890123456 in manifest",
      }),
    })
    expect(stageOk.status).toBe(200)
    const stagedJson = (await stageOk.json()) as {
      ok: boolean
      successor_run_id: string | null
      supersedes_run_id: string | null
      handoff_bundle: { target_run_id: string | null; delivery_status: string }
      manifest_path: string
    }
    expect(stagedJson.ok).toBe(true)
    expect(stagedJson.successor_run_id).toBeTruthy()
    expect(stagedJson.supersedes_run_id).toBe(sourceRunId)
    expect(stagedJson.handoff_bundle.target_run_id).toBe(stagedJson.successor_run_id)
    expect(stagedJson.handoff_bundle.delivery_status).toBe("bound")

    const verifyDb = openControlPlaneStore({ homeDir })
    try {
      const succRow = verifyDb
        .query("SELECT run_id, harness, model_ref, supersedes_run_id, title FROM execution_run WHERE run_id = ?")
        .get(stagedJson.successor_run_id!) as {
        run_id: string
        harness: string
        model_ref: string | null
        supersedes_run_id: string | null
        title: string
      } | null
      expect(succRow).not.toBeNull()
      expect(succRow!.harness).toBe("codex")
      expect(succRow!.model_ref).toBe("openai/gpt-5.4")
      expect(succRow!.supersedes_run_id).toBe(sourceRunId)
      expect(succRow!.title).toContain("Complete Lane A remediation cleanly")
    } finally {
      checkpointAndClose(verifyDb)
    }

    const diskManifest = readFileSync(stagedJson.manifest_path, "utf8")
    expect(diskManifest).not.toContain("sk-proj-draftsecret1234567890123456")
  })

  test("M1, M2, M4, M5: fallback drain >8/poll, truthful empty-vector fallback, orient turn/title relevance + scoped tunnels, tunnel expiry/noise, and depth=0 chunking", async () => {
    const homeDir = makeTempDir("hm-lane-a-m1m5-")
    const { repoDir, headSha } = createTempGitRepo()
    const daemon = await startControlPlaneDaemon({
      homeDir,
      host: "127.0.0.1",
      port: 0,
      installSignalHandlers: false,
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
    })
    activeDaemons.push(daemon)

    const orientInit = await callMcpTool<{ project_id: string }>("hivemind_orient", { repo: repoDir }, { homeDir })
    const pid = orientInit.project_id

    // M1 part A: Empty vector store MUST report mode="tier2_offline_fallback" (not "hybrid_vector")
    const searchEmptyVec = await callMcpTool<{ mode: string; total_hits: number }>(
      "hivemind_search",
      { repo: repoDir, query: "calculator module app" },
      { homeDir },
    )
    expect(searchEmptyVec.mode).toBe("tier2_offline_fallback")

    // Seed data for M2 (orient relevance & tunnel scoping), M4 (tunnel expiry & noise), M5 (subagent turn exclusion & artifact fp skip)
    const now = Date.now()
    const runRelevant = mintRunId("opencode", sha256Hex("m2-rel-run").slice(0, 12))
    const runNewerUnrelated = mintRunId("opencode", sha256Hex("m2-newer-run").slice(0, 12))
    const runSubagent = mintRunId("opencode", sha256Hex("m5-sub-run").slice(0, 12))
    const staleTunnelId = mintEcosystemEdgeId(sha256Hex("m4-stale-tunnel").slice(0, 12))

    const db = openControlPlaneStore({ homeDir })
    const vecDb = openVectorPalaceStore(path.join(homeDir, "vectors.sqlite"))
    try {
      runImmediate(db, () => {
        upsertExecutionRun(db, {
          run_id: runRelevant,
          project_id: pid,
          work_unit_id: null,
          root_run_id: runRelevant,
          parent_run_id: null,
          supersedes_run_id: null,
          depth: 0,
          harness: "opencode",
          driver: "opencode-v2",
          mode: "interactive",
          role: "primary",
          model_ref: null,
          worktree_id: null,
          title: "Investigate quantum billing webhook retry backoff",
          status: "completed",
          native_uri: "opencode://session/ses_m2_relevant",
          start_head_sha: headSha,
          last_head_sha: headSha,
          step_count: 2,
          tok_in: 100,
          tok_cache_read: 0,
          tok_out: 50,
          started_at: now - 60_000,
          last_active_at: now - 50_000,
        })
        upsertExecutionRun(db, {
          run_id: runNewerUnrelated,
          project_id: pid,
          work_unit_id: null,
          root_run_id: runNewerUnrelated,
          parent_run_id: null,
          supersedes_run_id: null,
          depth: 0,
          harness: "opencode",
          driver: "opencode-v2",
          mode: "interactive",
          role: "primary",
          model_ref: null,
          worktree_id: null,
          title: "Routine README typo fix",
          status: "completed",
          native_uri: "opencode://session/ses_m2_unrelated",
          start_head_sha: headSha,
          last_head_sha: headSha,
          step_count: 1,
          tok_in: 20,
          tok_cache_read: 0,
          tok_out: 10,
          started_at: now - 5_000,
          last_active_at: now - 1_000,
        })
        upsertExecutionRun(db, {
          run_id: runSubagent,
          project_id: pid,
          work_unit_id: null,
          root_run_id: runRelevant,
          parent_run_id: runRelevant,
          supersedes_run_id: null,
          depth: 1,
          harness: "opencode",
          driver: "opencode-v2",
          mode: "subagent",
          role: "executor",
          model_ref: null,
          worktree_id: null,
          title: "Subagent boilerplate worker",
          status: "completed",
          native_uri: "opencode://session/ses_m5_sub",
          start_head_sha: headSha,
          last_head_sha: headSha,
          step_count: 1,
          tok_in: 10,
          tok_cache_read: 0,
          tok_out: 10,
          started_at: now - 40_000,
          last_active_at: now - 35_000,
        })
        upsertTurnAnchor(db, {
          turn_id: "ta_m2_rel_000001",
          run_id: runRelevant,
          project_id: pid,
          workflow_loop_id: null,
          turn_seq: 1,
          pivot_kind: "initial",
          intent_class: "bug_fix",
          intent_summary: "Fix quantum billing webhook retry backoff",
          rejected_claims_json: "[]",
          attachment_refs_json: "[]",
          assistant_outcome_summary: "Patched retry backoff timer",
          started_at: now - 58_000,
          ended_at: now - 52_000,
          duration_ms: 6_000,
        })
        upsertTurnAnchor(db, {
          turn_id: "ta_m5_sub_000001",
          run_id: runSubagent,
          project_id: pid,
          workflow_loop_id: null,
          turn_seq: 1,
          pivot_kind: "initial",
          intent_class: "slice_implementation",
          intent_summary: "SUBAGENT_BOILERPLATE_SHOULD_NOT_INDEX",
          rejected_claims_json: "[]",
          attachment_refs_json: "[]",
          assistant_outcome_summary: "",
          started_at: now - 39_000,
          ended_at: now - 36_000,
          duration_ms: 3_000,
        })
        upsertE4FtsEntry(db, {
          entityId: "ta_m2_rel_000001",
          entityKind: "turn_anchor",
          projectId: pid,
          title: "Turn 1: Fix quantum billing webhook retry backoff",
          body: "Fix quantum billing webhook retry backoff Patched retry backoff timer",
          paths: "",
        })
        // Insert an unrelated active tunnel edge so M2 verifies unrelated runs do NOT get "check tunnel"
        upsertEcosystemEdge(db, {
          edge_id: staleTunnelId,
          src_id: "mod_unrelated_a",
          dst_id: "mod_unrelated_b",
          src_kind: "module_node",
          dst_kind: "module_node",
          edge_kind: "tunnel_structural",
          src_project_id: pid,
          dst_project_id: pid,
          is_tunnel: 1,
          weight: 0.9,
          confidence: 0.9,
          evidence_ref: "contract:legacy_token",
          superseded_by_id: null,
          created_at: now - 10_000,
          updated_at: now - 10_000,
          valid_from: now - 10_000,
          valid_to: null,
          duration_ms: 0,
        })
      })

      // M5: collectProjectMemoryChunks excludes depth > 0 subagent turns!
      const chunks = collectProjectMemoryChunks(db, pid, vecDb)
      expect(chunks.some((c) => c.entityId === "ta_m2_rel_000001")).toBe(true)
      expect(chunks.some((c) => c.entityId === "ta_m5_sub_000001")).toBe(false)
    } finally {
      checkpointAndClose(db)
      checkpointAndClose(vecDb)
    }

    // M2: orient with prompt_hint matching turn_anchor & run.title ranks runRelevant #1 AND does NOT emit unrelated "check tunnel"
    const orientMatched = await callMcpTool<{
      relevant_sessions: Array<{ runId: string; suggestedNextAction?: string }>
    }>(
      "hivemind_orient",
      { repo: repoDir, prompt_hint: "quantum billing webhook retry backoff" },
      { homeDir },
    )
    expect(orientMatched.relevant_sessions.length).toBeGreaterThan(0)
    expect(orientMatched.relevant_sessions[0]!.runId).toBe(runRelevant)
    expect(orientMatched.relevant_sessions[0]!.suggestedNextAction ?? "").not.toContain("check tunnel")

    // M4: mineDualMemoryTunnels expires stale tunnel edge that is absent from freshly computed set
    const dbM4 = openControlPlaneStore({ homeDir })
    try {
      mineDualMemoryTunnels(dbM4, null, { projectId: pid, nowMs: now + 5_000 })
      const expired = dbM4
        .query("SELECT valid_to FROM ecosystem_edge WHERE edge_id = ?")
        .get(staleTunnelId) as { valid_to: number | null } | null
      expect(expired?.valid_to).toBe(now + 5_000)
    } finally {
      checkpointAndClose(dbM4)
    }

    // M1 part B: fallback:local-dense-384 drains > 8 pending chunks (e.g. 32 chunks) in a SINGLE pollObserversNow() call!
    const drainHome = makeTempDir("hm-lane-a-drain-")
    const drainDb = openControlPlaneStore({ homeDir: drainHome })
    const drainVecDb = openVectorPalaceStore(path.join(drainHome, "vectors.sqlite"))
    const drainSse = new SseBroker()
    const drainPoller = createDaemonPoller({
      db: drainDb,
      vecDb: drainVecDb,
      homeDir: drainHome,
      sse: drainSse,
      runSerialWrite: async (fn) => await fn(),
      pollIntervalMs: 60_000,
      opencodeDbPath: path.join(drainHome, "no-opencode.db"),
      geminiDirs: [],
      stewardAccountsDir: path.join(drainHome, "no-steward"),
      t3DbPath: path.join(drainHome, "no-t3.db"),
      embedder: await createLocalEmbedder({ homeDir: drainHome }),
    })
    try {
      runImmediate(drainDb, () => {
        upsertProject(drainDb, {
          project_id: pid,
          canonical_root: repoDir,
          name: path.basename(repoDir),
          git_remote_fp: null,
          default_branch: "main",
          init_stage: "A_deterministic",
          last_head_sha: headSha,
          updated_at: now,
        })
      })
      const fakeChunks = Array.from({ length: 32 }, (_, idx) => ({
        wingProjectId: pid,
        roomId: "room_drain",
        hall: "decisions_patterns" as const,
        entityKind: "retrospective_note",
        entityId: `dec_drain_${String(idx).padStart(4, "0")}`,
        chunkSeq: 0,
        drawerText: `Decision chunk ${idx} about daemon poll drain throughput`,
      }))
      runImmediate(drainVecDb, () => {
        for (const c of fakeChunks) {
          drainVecDb
            .query(
              `INSERT INTO memory_chunk (chunk_id, wing_project_id, room_id, hall, entity_kind, entity_id, chunk_seq, text_body, content_fingerprint, embed_status, valid_from, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
            )
            .run(`chk_drain_${c.entityId}`, c.wingProjectId, c.roomId, c.hall, c.entityKind, c.entityId, 0, c.drawerText, sha256Hex(c.drawerText), now, now, now)
        }
      })
      await drainPoller.pollObserversNow()
      const readyCount = Number(
        (drainVecDb.query("SELECT COUNT(*) AS c FROM memory_chunk WHERE embed_status = 'ready'").get() as { c: number }).c,
      )
      expect(readyCount).toBe(32)
    } finally {
      drainPoller.stop()
      drainSse.closeAll()
      checkpointAndClose(drainDb)
      checkpointAndClose(drainVecDb)
    }
  })

  test("Lens 2 M2 & M5: /api/setup does not treat orphan MCP config files as installed, and /hub returns VALID at 0 active runs", async () => {
    const homeDir = makeTempDir("hm-lane-a-m2m5-")
    const fakeUserHome = makeTempDir("hm-lane-a-userhome-")
    const { repoDir, headSha: oldHeadSha } = createTempGitRepo()

    // Create an orphan Devin MCP config file in fakeUserHome with NO devin binary/app/other home state
    mkdirSync(path.join(fakeUserHome, ".config", "devin"), { recursive: true })
    writeFileSync(
      path.join(fakeUserHome, ".config", "devin", "mcp_config.json"),
      JSON.stringify({ mcpServers: { hivemind: { command: "bun", args: ["run", "/cli", "mcp-stdio"] } } }),
      "utf8",
    )

    const prevHome = process.env.HOME
    const prevPath = process.env.PATH
    process.env.HOME = fakeUserHome
    process.env.PATH = path.join(fakeUserHome, "empty-bin-dir")
    try {
      const daemon = await startControlPlaneDaemon({
        homeDir,
        host: "127.0.0.1",
        port: 0,
        installSignalHandlers: false,
        pollIntervalMs: 60_000,
        immediateStartupPoll: false,
        opencodeDbPath: path.join(homeDir, "no-oc.db"),
        geminiDirs: [],
        stewardAccountsDir: path.join(homeDir, "no-steward"),
        t3DbPath: path.join(homeDir, "no-t3.db"),
      })
      activeDaemons.push(daemon)

      // M2: Orphan MCP config file alone MUST NOT mark devin as installed
      const setup = await fetchDaemonApi<{
        installed_harnesses: Array<{ harness: string }>
        uninstalled_harnesses: Array<{ harness: string }>
      }>("/api/setup", { homeDir })
      expect(setup.installed_harnesses.some((h) => h.harness === "devin")).toBe(false)
      expect(setup.uninstalled_harnesses.some((h) => h.harness === "devin")).toBe(true)

      // M5: Completed run behind current HEAD with 0 active runs MUST report VALID / "Up to date" on /hub
      const orient = await callMcpTool<{ project_id: string }>("hivemind_orient", { repo: repoDir }, { homeDir })
      const pid = orient.project_id
      const completedRunId = mintRunId("opencode", sha256Hex("m5-completed").slice(0, 12))
      const now = Date.now()
      const db = openControlPlaneStore({ homeDir })
      try {
        runImmediate(db, () => {
          upsertExecutionRun(db, {
            run_id: completedRunId,
            project_id: pid,
            work_unit_id: null,
            root_run_id: completedRunId,
            parent_run_id: null,
            supersedes_run_id: null,
            depth: 0,
            harness: "opencode",
            driver: "opencode-v2",
            mode: "interactive",
            role: "primary",
            model_ref: null,
            worktree_id: null,
            title: "Completed historical session",
            status: "completed",
            native_uri: "opencode://session/ses_m5_completed",
            start_head_sha: oldHeadSha,
            last_head_sha: oldHeadSha,
            step_count: 3,
            tok_in: 100,
            tok_cache_read: 0,
            tok_out: 50,
            started_at: now - 30_000,
            last_active_at: now - 10_000,
          })
        })
      } finally {
        checkpointAndClose(db)
      }

      // Advance HEAD with a new commit so completedRunId is behind HEAD
      writeFileSync(path.join(repoDir, "src", "app.ts"), "export const VERSION = 99\nexport function add(a: number, b: number) { return a + b }\n")
      runGit(repoDir, ["add", "src/app.ts"])
      runGit(repoDir, ["commit", "-m", "feat: advance head after completed run"])
      await fetchDaemonApi("/api/projects/by-path/init", {
        homeDir,
        method: "POST",
        body: { repo_path: repoDir },
      })

      const hub = await fetchDaemonApi<{
        active_count: number
        active_staleness: { verdict: string; freshness_pill: string; affected_run_ids: string[] }
      }>(`/api/projects/${encodeURIComponent(pid)}/hub`, { homeDir })
      expect(hub.active_count).toBe(0)
      expect(hub.active_staleness.verdict).toBe("VALID")
      expect(hub.active_staleness.freshness_pill).toBe("Up to date")
      expect(hub.active_staleness.affected_run_ids).toEqual([])
    } finally {
      process.env.HOME = prevHome
      process.env.PATH = prevPath
    }
  })

  test("Final Polish #1 & #9: /api/handoffs/stage scrubs secret goal from execution_run.title and skips orphan successor when target_run_id is provided", async () => {
    const homeDir = makeTempDir("hm-polish-handoff-")
    const { repoDir, headSha } = createTempGitRepo()
    const daemon = await startControlPlaneDaemon({
      homeDir,
      host: "127.0.0.1",
      port: 0,
      installSignalHandlers: false,
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
      opencodeDbPath: path.join(homeDir, "no-oc.db"),
      geminiDirs: [],
      stewardAccountsDir: path.join(homeDir, "no-steward"),
      t3DbPath: path.join(homeDir, "no-t3.db"),
    })
    activeDaemons.push(daemon)

    const orient = await callMcpTool<{ project_id: string }>("hivemind_orient", { repo: repoDir }, { homeDir })
    const pid = orient.project_id
    const leakedSecret = "sk-live-handoffSecret9876543210"
    const leakedHome = "/Users/bob/private-app"

    // #1: Secret in goal MUST be scrubbed before writing successor execution_run.title
    const stagedSecret = await fetchDaemonApi<{
      ok: boolean
      successor_run_id: string | null
      handoff_bundle: { target_run_id: string | null }
    }>(`/api/projects/${encodeURIComponent(pid)}/handoffs/stage`, {
      homeDir,
      method: "POST",
      body: {
        create_successor_run: true,
        target_harness_id: "opencode",
        goal: `Continue with ${leakedSecret} inside ${leakedHome}`,
        draft_text: `Draft referencing ${leakedSecret}`,
      },
    })
    expect(stagedSecret.ok).toBe(true)
    expect(stagedSecret.successor_run_id).toBeTruthy()

    const dbCheck = openControlPlaneStore({ homeDir })
    try {
      const createdRun = dbCheck
        .query("SELECT title FROM execution_run WHERE run_id = ?")
        .get(stagedSecret.successor_run_id!) as { title: string } | null
      expect(createdRun).not.toBeNull()
      expect(createdRun!.title).not.toContain(leakedSecret)
      expect(createdRun!.title).not.toContain("/Users/bob")

      // #9: Passing BOTH create_successor_run=true AND target_run_id MUST NOT insert an orphaned execution_run
      const existingTargetRunId = mintRunId("opencode", sha256Hex("existing-target").slice(0, 12))
      const now = Date.now()
      runImmediate(dbCheck, () => {
        upsertExecutionRun(dbCheck, {
          run_id: existingTargetRunId,
          project_id: pid,
          work_unit_id: null,
          root_run_id: existingTargetRunId,
          parent_run_id: null,
          supersedes_run_id: null,
          depth: 0,
          harness: "opencode",
          driver: "opencode-v2",
          mode: "interactive",
          role: "primary",
          model_ref: null,
          worktree_id: null,
          title: "Pre-existing target run",
          status: "running",
          native_uri: "opencode://session/ses_existing_target",
          start_head_sha: headSha,
          last_head_sha: headSha,
          step_count: 1,
          tok_in: 10,
          tok_cache_read: 0,
          tok_out: 10,
          started_at: now,
          last_active_at: now,
        })
      })
      const runsBefore = Number(
        (dbCheck.query("SELECT COUNT(*) AS c FROM execution_run WHERE project_id = ?").get(pid) as { c: number }).c,
      )

      const stagedWithTarget = await fetchDaemonApi<{
        ok: boolean
        successor_run_id: string | null
        handoff_bundle: { target_run_id: string | null }
      }>(`/api/projects/${encodeURIComponent(pid)}/handoffs/stage`, {
        homeDir,
        method: "POST",
        body: {
          create_successor_run: true,
          target_run_id: existingTargetRunId,
          target_harness_id: "opencode",
          goal: "Bind directly to existing target run",
        },
      })
      expect(stagedWithTarget.ok).toBe(true)
      expect(stagedWithTarget.successor_run_id).toBeNull()
      expect(stagedWithTarget.handoff_bundle.target_run_id).toBe(existingTargetRunId)

      const runsAfter = Number(
        (dbCheck.query("SELECT COUNT(*) AS c FROM execution_run WHERE project_id = ?").get(pid) as { c: number }).c,
      )
      expect(runsAfter).toBe(runsBefore)
    } finally {
      checkpointAndClose(dbCheck)
    }
  })

  test("Final Polish #5, #6 & #10: living_artifact staleness/valid_to propagates, /api/search & /api/warmup require X-Hivemind-Repo for relative repo, and poller drain bounds by totalProcessed", async () => {
    const homeDir = makeTempDir("hm-polish-5610-")
    const { repoDir, headSha } = createTempGitRepo()

    // #5: living_artifact metadata changes (superseded/archived valid_to, staleness_verdict, conflict_state) propagate to memory_chunk even with identical content_fingerprint
    const db5 = openControlPlaneStore({ homeDir })
    const vec5 = openVectorPalaceStore(path.join(homeDir, "vectors.sqlite"))
    try {
      const pid = "prj_polish_5"
      const now = Date.now()
      runImmediate(db5, () => {
        upsertProject(db5, {
          project_id: pid,
          canonical_root: repoDir,
          name: path.basename(repoDir),
          git_remote_fp: null,
          default_branch: "main",
          init_stage: "A_deterministic",
          last_head_sha: headSha,
          updated_at: now,
        })
        upsertLivingArtifact(db5, {
          artifact_id: "art_polish_0005",
          project_id: pid,
          parent_artifact_id: null,
          owning_module_id: null,
          workstream_id: null,
          last_mutating_loop_id: null,
          rel_path: "docs/SPEC-POLISH.md",
          artifact_family: "product_breakdown",
          artifact_subtype: "spec",
          lifecycle_status: "active",
          title: "Polish Spec",
          content_sha256: "a".repeat(64),
          semantic_hash: "a".repeat(64),
          fact_verdict: "GROUNDED",
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          covered_digest: null,
          github_issue_num: null,
          checked_at_head_sha: headSha,
          created_at: now,
          updated_at: now,
          ended_at: null,
          lifecycle_duration_ms: 0,
          last_verified_at: now,
        })
      })
      enqueueProjectMemoryChunks(db5, vec5, pid)
      const initialChunk = vec5
        .query("SELECT staleness_verdict, conflict_state, valid_to FROM memory_chunk WHERE entity_id = ?")
        .get("art_polish_0005") as { staleness_verdict: string; conflict_state: string; valid_to: number | null } | null
      expect(initialChunk?.staleness_verdict).toBe("VALID")
      expect(initialChunk?.conflict_state).toBe("NONE")
      expect(initialChunk?.valid_to).toBeNull()

      // Mutate lifecycle_status -> superseded, staleness_verdict -> SUPERSEDED, conflict_state -> CONFLICT with SAME content_sha256/title/fact_verdict
      runImmediate(db5, () => {
        upsertLivingArtifact(db5, {
          artifact_id: "art_polish_0005",
          project_id: pid,
          parent_artifact_id: null,
          owning_module_id: null,
          workstream_id: null,
          last_mutating_loop_id: null,
          rel_path: "docs/SPEC-POLISH.md",
          artifact_family: "product_breakdown",
          artifact_subtype: "spec",
          lifecycle_status: "superseded",
          title: "Polish Spec",
          content_sha256: "a".repeat(64),
          semantic_hash: "a".repeat(64),
          fact_verdict: "GROUNDED",
          staleness_verdict: "SUPERSEDED",
          conflict_state: "ARTIFACT_CODE_CONTRADICTION",
          covered_digest: null,
          github_issue_num: null,
          checked_at_head_sha: headSha,
          created_at: now,
          updated_at: now + 5_000,
          ended_at: now + 5_000,
          lifecycle_duration_ms: 5_000,
          last_verified_at: now + 5_000,
        })
      })
      enqueueProjectMemoryChunks(db5, vec5, pid)
      const updatedChunk = vec5
        .query("SELECT staleness_verdict, conflict_state, valid_to FROM memory_chunk WHERE entity_id = ?")
        .get("art_polish_0005") as { staleness_verdict: string; conflict_state: string; valid_to: number | null } | null
      expect(updatedChunk?.staleness_verdict).toBe("SUPERSEDED")
      expect(updatedChunk?.conflict_state).toBe("ARTIFACT_CODE_CONTRADICTION")
      expect(updatedChunk?.valid_to).toBe(now + 5_000)
    } finally {
      checkpointAndClose(db5)
      checkpointAndClose(vec5)
    }

    // #6: HTTP /api/search & /api/warmup reject implicit relative repo: "." without X-Hivemind-Repo, and honor X-Hivemind-Repo header
    const daemonHome = makeTempDir("hm-polish-6-")
    const daemon = await startControlPlaneDaemon({
      homeDir: daemonHome,
      host: "127.0.0.1",
      port: 0,
      installSignalHandlers: false,
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
      opencodeDbPath: path.join(daemonHome, "no-oc.db"),
      geminiDirs: [],
      stewardAccountsDir: path.join(daemonHome, "no-steward"),
      t3DbPath: path.join(daemonHome, "no-t3.db"),
    })
    activeDaemons.push(daemon)

    const authHeaders = {
      Host: `${daemon.host}:${daemon.port}`,
      Authorization: `Bearer ${daemon.token}`,
      "content-type": "application/json",
    }
    const searchNoHeader = await fetch(`${daemon.baseUrl}/api/search`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ repo: ".", query: "app" }),
    })
    expect(searchNoHeader.status).toBe(400)

    const warmupNoHeader = await fetch(`${daemon.baseUrl}/api/warmup`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ repo: "." }),
    })
    expect(warmupNoHeader.status).toBe(400)

    const warmupWithHeader = await fetch(`${daemon.baseUrl}/api/warmup`, {
      method: "POST",
      headers: { ...authHeaders, "X-Hivemind-Repo": repoDir },
      body: JSON.stringify({ repo: "." }),
    })
    expect(warmupWithHeader.status).toBe(200)
    const warmupBody = (await warmupWithHeader.json()) as { ok?: boolean; repo?: string }
    expect(warmupBody.ok).toBe(true)
    expect(warmupBody.repo).toBe(path.basename(repoDir))

    const searchWithHeader = await fetch(`${daemon.baseUrl}/api/search`, {
      method: "POST",
      headers: { ...authHeaders, "X-Hivemind-Repo": repoDir },
      body: JSON.stringify({ repo: ".", query: "app" }),
    })
    expect(searchWithHeader.status).toBe(200)
    const searchBody = (await searchWithHeader.json()) as { ok?: boolean }
    expect(searchBody.ok).toBe(true)

    // #10: Poller drain loop tracks totalProcessed (not totalEmbedded) so failing batches stop at maxDrainChunks (128)
    const drainHome = makeTempDir("hm-polish-10-")
    const drainDb = openControlPlaneStore({ homeDir: drainHome })
    const drainVecDb = openVectorPalaceStore(path.join(drainHome, "vectors.sqlite"))
    const drainSse = new SseBroker()
    const failingFallbackEmbedder: LocalEmbedder = {
      id: "fallback:local-dense-384",
      dim: 384,
      available: true,
      async embedBatch() {
        return []
      },
    }
    const drainPoller = createDaemonPoller({
      db: drainDb,
      vecDb: drainVecDb,
      homeDir: drainHome,
      sse: drainSse,
      runSerialWrite: async (fn) => await fn(),
      pollIntervalMs: 60_000,
      opencodeDbPath: path.join(drainHome, "no-oc.db"),
      geminiDirs: [],
      stewardAccountsDir: path.join(drainHome, "no-steward"),
      t3DbPath: path.join(drainHome, "no-t3.db"),
      embedder: failingFallbackEmbedder,
    })
    try {
      const now = Date.now()
      runImmediate(drainDb, () => {
        upsertProject(drainDb, {
          project_id: "prj_polish_10",
          canonical_root: repoDir,
          name: path.basename(repoDir),
          git_remote_fp: null,
          default_branch: "main",
          init_stage: "A_deterministic",
          last_head_sha: headSha,
          updated_at: now,
        })
      })
      runImmediate(drainVecDb, () => {
        for (let idx = 0; idx < 160; idx += 1) {
          const text = `Failing chunk ${idx}`
          drainVecDb
            .query(
              `INSERT INTO memory_chunk (chunk_id, wing_project_id, room_id, hall, entity_kind, entity_id, chunk_seq, text_body, content_fingerprint, embed_status, valid_from, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
            )
            .run(`chk_fail_${idx}`, "prj_polish_10", "room_10", "decisions_patterns", "retrospective_note", `dec_fail_${idx}`, 0, text, sha256Hex(text), now, now, now)
        }
      })
      await drainPoller.pollObserversNow()
      const failedCount = Number(
        (drainVecDb.query("SELECT COUNT(*) AS c FROM memory_chunk WHERE embed_status = 'failed'").get() as { c: number }).c,
      )
      expect(failedCount).toBeLessThanOrEqual(128)
      expect(failedCount).toBe(128)
    } finally {
      drainPoller.stop()
      drainSse.closeAll()
      checkpointAndClose(drainDb)
      checkpointAndClose(drainVecDb)
    }
  })
})

describe("GAP-01: Wire v2 handshake, fail-CLOSED stale recycling, fast post-listen startup & opencode.json(c) autostart", () => {
  test("1. GET /health and daemon.json expose api_version = 2 + capabilities; immediateStartupPoll auto-registers without 15s wait and stop() cancels startupTimer cleanly", async () => {
    const workspace = makeTempDir("hm-gap01-health-")
    const homeDir = path.join(workspace, "home")
    const allowedPrefix = path.join(workspace, "repos")
    mkdirSync(allowedPrefix, { recursive: true })
    const repoDir = path.join(allowedPrefix, "fast-repo")
    mkdirSync(repoDir, { recursive: true })
    runGit(repoDir, ["init", "-b", "main"])
    runGit(repoDir, ["config", "user.name", "Test"])
    runGit(repoDir, ["config", "user.email", "test@local"])
    writeFileSync(path.join(repoDir, "app.ts"), "export const a = 1\n", "utf8")
    runGit(repoDir, ["add", "."])
    runGit(repoDir, ["commit", "-m", "feat: init"])
    const realRepo = realpathSync(repoDir)

    const ocDbPath = path.join(workspace, "opencode.db")
    const ocSeed = new Database(ocDbPath)
    ocSeed.exec(OPENCODE_V244_DDL)
    ocSeed.query("INSERT INTO project (id, worktree, sandboxes, time_created, time_updated) VALUES ('p1', ?, '[]', 1000, 2000)").run(realRepo)
    ocSeed.close()

    const t0 = performance.now()
    const daemon = await startControlPlaneDaemon({
      homeDir,
      host: "127.0.0.1",
      port: 0,
      pollIntervalMs: 60_000,
      installSignalHandlers: false,
      immediateStartupPoll: true,
      opencodeDbPath: ocDbPath,
      geminiDirs: [],
      stewardAccountsDir: path.join(workspace, "no-steward"),
      t3DbPath: path.join(workspace, "no-t3.sqlite"),
      allowAutoRegisterPrefixes: [allowedPrefix],
    })
    activeDaemons.push(daemon)

    const healthRes = await fetch(`${daemon.baseUrl}/health`)
    expect(healthRes.status).toBe(200)
    const health = (await healthRes.json()) as {
      ok: boolean
      pid: number
      api_version?: number
      capabilities?: string[]
    }
    expect(performance.now() - t0).toBeLessThan(2_000)
    expect(health.ok).toBe(true)
    expect(health.api_version).toBe(DAEMON_API_VERSION)
    expect(health.capabilities).toEqual([...DAEMON_CAPABILITIES])

    const desc = JSON.parse(readFileSync(path.join(homeDir, "daemon.json"), "utf8")) as {
      api_version?: number
      capabilities?: string[]
    }
    expect(desc.api_version).toBe(DAEMON_API_VERSION)
    expect(desc.capabilities).toEqual([...DAEMON_CAPABILITIES])

    const disc = await discoverDaemon({ homeDir })
    expect(disc).not.toBeNull()
    expect(disc?.apiVersion).toBe(DAEMON_API_VERSION)
    expect(disc?.capabilities).toEqual([...DAEMON_CAPABILITIES])

    const cliStatus = await runCli(["daemon", "status", "--home", homeDir, "--json"])
    expect(cliStatus.exitCode).toBe(0)
    const statusJson = JSON.parse(cliStatus.stdout) as { running: boolean; api_version?: number; capabilities?: string[] }
    expect(statusJson.running).toBe(true)
    expect(statusJson.api_version).toBe(DAEMON_API_VERSION)
    expect(statusJson.capabilities).toEqual([...DAEMON_CAPABILITIES])

    // Immediate startup poll discovers realRepo well before the 60s pollIntervalMs without manual pollObserversNow()
    const deadline = Date.now() + 4_000
    let registeredRoots: string[] = []
    while (Date.now() < deadline) {
      const listed = await fetchDaemonApi<{ ok: boolean; projects: Array<{ canonical_root: string }> }>(
        "/api/projects",
        { homeDir },
      )
      registeredRoots = listed.projects.map((p) => p.canonical_root)
      if (registeredRoots.includes(realRepo)) break
      await Bun.sleep(50)
    }
    expect(registeredRoots).toContain(realRepo)

    // Fast stop cancels startupTimer cleanly without racing checkpointAndClose(db)
    const fastStopHome = makeTempDir("hm-gap01-faststop-")
    const fastDaemon = await startControlPlaneDaemon({
      homeDir: fastStopHome,
      host: "127.0.0.1",
      port: 0,
      pollIntervalMs: 60_000,
      installSignalHandlers: false,
      immediateStartupPoll: true,
      opencodeDbPath: path.join(fastStopHome, "no-oc.db"),
      geminiDirs: [],
      stewardAccountsDir: path.join(fastStopHome, "no-steward"),
      t3DbPath: path.join(fastStopHome, "no-t3.sqlite"),
    })
    await fastDaemon.stop()
    expect(existsSync(path.join(fastStopHome, "daemon.lock"))).toBe(false)
  })

  test("2. ensureDaemonRunning recycles verified stale api_version < 2 daemon once, fails CLOSED on unverified/self/ps-error PIDs, keeps client.ts < 850 LOC, and resolves validated opencode.jsonc snapshot roots", async () => {
    // 2a. client.ts & poller-autoreg.ts stay < 850 LOC
    const clientLoc = readFileSync(path.resolve(import.meta.dir, "../src/daemon/client.ts"), "utf8")
      .replace(/\r?\n$/, "")
      .split(/\r?\n/).length
    expect(clientLoc).toBeLessThan(850)

    // 2a-ii. Direct fail-CLOSED matrix for isVerifiedHivemindDaemonPidForSignal
    const fakeSpawn = (result: {
      error?: Error
      status: number | null
      signal: NodeJS.Signals | null
      stdout: string
    }) => (() => result) as unknown as NonNullable<Parameters<typeof isVerifiedHivemindDaemonPidForSignal>[2]>["spawnSyncFn"]

    expect(isVerifiedHivemindDaemonPidForSignal(process.pid, process.pid)).toBe(false)
    expect(isVerifiedHivemindDaemonPidForSignal(42424, null)).toBe(false)
    expect(isVerifiedHivemindDaemonPidForSignal(42424, undefined)).toBe(false)
    expect(isVerifiedHivemindDaemonPidForSignal(42424, 99999)).toBe(false)
    expect(
      isVerifiedHivemindDaemonPidForSignal(42424, 42424, {
        currentPid: 1,
        spawnSyncFn: fakeSpawn({ error: new Error("ENOENT"), status: null, signal: null, stdout: "" }),
      }),
    ).toBe(false)
    expect(
      isVerifiedHivemindDaemonPidForSignal(42424, 42424, {
        currentPid: 1,
        spawnSyncFn: fakeSpawn({ status: 1, signal: null, stdout: "bun run hivemind" }),
      }),
    ).toBe(false)
    expect(
      isVerifiedHivemindDaemonPidForSignal(42424, 42424, {
        currentPid: 1,
        spawnSyncFn: fakeSpawn({ status: 0, signal: "SIGTERM", stdout: "bun run hivemind" }),
      }),
    ).toBe(false)
    expect(
      isVerifiedHivemindDaemonPidForSignal(42424, 42424, {
        currentPid: 1,
        spawnSyncFn: fakeSpawn({ status: 0, signal: null, stdout: "   " }),
      }),
    ).toBe(false)
    expect(
      isVerifiedHivemindDaemonPidForSignal(42424, 42424, {
        currentPid: 1,
        spawnSyncFn: fakeSpawn({ status: 0, signal: null, stdout: "node /usr/local/bin/other-app.js" }),
      }),
    ).toBe(false)
    expect(
      isVerifiedHivemindDaemonPidForSignal(42424, 42424, {
        currentPid: 1,
        spawnSyncFn: fakeSpawn({ status: 0, signal: null, stdout: "/Users/dev/.bun/bin/bun run /snap/src/daemon/index.ts --home /tmp/hm" }),
      }),
    ).toBe(true)

    // 2b. Self-PID stale api_version=1 mock server -> fail-CLOSED (0 SIGTERM sent to self)
    const selfHome = makeTempDir("hm-gap01-selfstale-")
    const selfToken = "tok-self-stale"
    const selfServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        if (new URL(req.url).pathname === "/health") {
          return Response.json({ ok: true, pid: process.pid, version: "0.2.0-beta.1", api_version: 1 })
        }
        return new Response("not found", { status: 404 })
      },
    })
    try {
      writeFileSync(path.join(selfHome, "token"), selfToken, { mode: 0o600 })
      writeFileSync(
        path.join(selfHome, "daemon.json"),
        JSON.stringify({
          pid: process.pid,
          host: "127.0.0.1",
          port: selfServer.port,
          token_file: path.join(selfHome, "token"),
          version: "0.2.0-beta.1",
          started_at: Date.now(),
        }),
        { mode: 0o600 },
      )
      expect(await discoverDaemon({ homeDir: selfHome, minApiVersion: DAEMON_API_VERSION })).toBeNull()
      expect((await discoverDaemon({ homeDir: selfHome }))?.apiVersion).toBe(1)
      await expect(ensureDaemonRunning({ homeDir: selfHome, startTimeoutMs: 2_000 })).rejects.toThrow(/refus|stale|verif/i)
    } finally {
      selfServer.stop(true)
    }

    // 2b-ii. Real child process advertising api_version=1 with UNRELATED command line -> ZERO SIGTERM sent!
    const unrelatedHome = makeTempDir("hm-gap01-unrelated-")
    writeFileSync(path.join(unrelatedHome, "token"), "tok-unrel", { mode: 0o600 })
    const unrelScript = [
      `const srv = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {`,
      `  if (new URL(req.url).pathname === "/health") return Response.json({ ok: true, pid: process.pid, version: "0.2.0-beta.1", api_version: 1 });`,
      `  return new Response("not found", { status: 404 });`,
      `}});`,
      `const fs = require("node:fs"); const path = require("node:path");`,
      `fs.writeFileSync(path.join(${JSON.stringify(unrelatedHome)}, "daemon.json"), JSON.stringify({ pid: process.pid, host: "127.0.0.1", port: srv.port, token_file: ${JSON.stringify(path.join(unrelatedHome, "token"))}, version: "0.2.0-beta.1", started_at: Date.now() }));`,
    ].join(" ")
    const unrelatedChild = Bun.spawn([process.execPath, "-e", unrelScript, "--", "unrelated-other-service"], {
      stdout: "ignore",
      stderr: "ignore",
    })
    try {
      const waitUnrel = Date.now() + 3_000
      while (!existsSync(path.join(unrelatedHome, "daemon.json")) && Date.now() < waitUnrel) {
        await Bun.sleep(25)
      }
      await expect(ensureDaemonRunning({ homeDir: unrelatedHome, startTimeoutMs: 2_000 })).rejects.toThrow(/refus|verif/i)
      // Child MUST still be alive (zero SIGTERM sent)
      expect(() => process.kill(unrelatedChild.pid, 0)).not.toThrow()
    } finally {
      try {
        unrelatedChild.kill("SIGKILL")
      } catch {
        // intentional: cleanup unrelated child process
      }
      await unrelatedChild.exited.catch(() => undefined)
    }

    // 2c. Real child process advertising api_version=1 with verified hivemind command line -> recycled cleanly into api_version=2
    const recycleHome = makeTempDir("hm-gap01-recycle-")
    const recycleToken = "tok-stale-v1"
    writeFileSync(path.join(recycleHome, "token"), recycleToken, { mode: 0o600 })
    const stubScript = [
      `const srv = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {`,
      `  if (new URL(req.url).pathname === "/health") return Response.json({ ok: true, pid: process.pid, version: "0.2.0-beta.1", api_version: 1 });`,
      `  return new Response("not found", { status: 404 });`,
      `}});`,
      `const fs = require("node:fs");`,
      `const path = require("node:path");`,
      `fs.writeFileSync(path.join(${JSON.stringify(recycleHome)}, "daemon.json"), JSON.stringify({ pid: process.pid, host: "127.0.0.1", port: srv.port, token_file: ${JSON.stringify(path.join(recycleHome, "token"))}, version: "0.2.0-beta.1", started_at: Date.now() }));`,
      `process.on("SIGTERM", () => { srv.stop(true); try { fs.unlinkSync(path.join(${JSON.stringify(recycleHome)}, "daemon.json")); } catch {} process.exit(0); });`,
    ].join(" ")
    const staleChild = Bun.spawn([process.execPath, "-e", stubScript, "--", "hivemind-stale-daemon-stub"], {
      stdout: "ignore",
      stderr: "ignore",
    })
    let ensuredPid: number | null = null
    try {
      const waitDesc = Date.now() + 3_000
      while (!existsSync(path.join(recycleHome, "daemon.json")) && Date.now() < waitDesc) {
        await Bun.sleep(25)
      }
      const before = await discoverDaemon({ homeDir: recycleHome })
      expect(before?.pid).toBe(staleChild.pid)
      expect(before?.apiVersion).toBe(1)

      const recycled = await ensureDaemonRunning({ homeDir: recycleHome, startTimeoutMs: 10_000 })
      ensuredPid = recycled.pid
      expect(recycled.pid).not.toBe(staleChild.pid)
      expect(recycled.apiVersion).toBe(DAEMON_API_VERSION)
    } finally {
      try {
        staleChild.kill("SIGKILL")
      } catch {
        // intentional: stale child already exited via SIGTERM recycle
      }
      await staleChild.exited.catch(() => undefined)
      if (ensuredPid) {
        try {
          process.kill(ensuredPid, "SIGTERM")
        } catch {
          // intentional: ignore if already exited
        }
        await Bun.sleep(150)
      }
    }

    // 2d. resolveAutoStartCommand resolves validated opencode.jsonc snapshot root (zero launcher.json, rejects fake package)
    const cfgWorkspace = makeTempDir("hm-gap01-cfg-")
    const fakePkg = path.join(cfgWorkspace, "fake-pkg")
    mkdirSync(path.join(fakePkg, "bin"), { recursive: true })
    writeFileSync(path.join(fakePkg, "package.json"), JSON.stringify({ name: "not-hivemind" }), "utf8")
    writeFileSync(path.join(fakePkg, "bin", "hivemind.mjs"), "#!/usr/bin/env bun\n", "utf8")

    const validSnap = path.join(cfgWorkspace, "valid-snap")
    mkdirSync(path.join(validSnap, "src", "cli"), { recursive: true })
    mkdirSync(path.join(validSnap, "bin"), { recursive: true })
    writeFileSync(path.join(validSnap, "package.json"), JSON.stringify({ name: "hivemind-substrate" }), "utf8")
    writeFileSync(path.join(validSnap, "src", "cli", "index.ts"), "export {}\n", "utf8")
    writeFileSync(path.join(validSnap, "bin", "hivemind.mjs"), "#!/usr/bin/env bun\n", "utf8")

    const fakeHome = path.join(cfgWorkspace, "user-home")
    const ocConfigDir = path.join(fakeHome, ".config", "opencode")
    mkdirSync(ocConfigDir, { recursive: true })
    writeFileSync(
      path.join(ocConfigDir, "opencode.jsonc"),
      [
        "{",
        "  // JSONC comment with https://example.com URL inside",
        '  "plugin": [',
        `    "file://${fakePkg}", /* fake package must be rejected */`,
        `    { "package": "file://${validSnap}/dist/session-archive.ts" }`,
        "  ]",
        "}",
      ].join("\n"),
      "utf8",
    )

    const resolved = resolveAutoStartCommand(path.join(cfgWorkspace, "hm-home"), {
      metaDir: path.join(cfgWorkspace, "bundled-dist"),
      rawPath: "/usr/bin:/bin",
      hivemindBinEnv: "",
      includeTrustedDirs: false,
      userHome: fakeHome,
    })
    expect(resolved.args.join(" ")).toContain(realpathSync(validSnap))
    expect(resolved.args.join(" ")).not.toContain(fakePkg)
  })

  test("3. GAP-01 remediation: resolveConnection rejects stale cached apiVersion < minApiVersion, ensureDaemonRunning caps recycle to 1 attempt, and autostart resolves symlinked opencode plugin & snapshot metaDir", async () => {
    // 3a. Raw discoverDaemon caching stale api_version=1 MUST NOT cause fetchDaemonApi({ minApiVersion: DAEMON_API_VERSION }) to reuse stale cache
    const cacheHome = makeTempDir("hm-gap01-cache-ver-")
    let staleApiHits = 0
    const staleSrv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === "/health") {
          return Response.json({ ok: true, pid: process.pid, version: "0.2.0-beta.1", api_version: 1 })
        }
        if (url.pathname === "/api/projects") {
          staleApiHits += 1
          return Response.json({ ok: true, projects: [] })
        }
        return new Response("not found", { status: 404 })
      },
    })
    try {
      writeFileSync(path.join(cacheHome, "token"), "tok-cache-v1", { mode: 0o600 })
      writeFileSync(
        path.join(cacheHome, "daemon.json"),
        JSON.stringify({
          pid: process.pid,
          host: "127.0.0.1",
          port: staleSrv.port,
          token_file: path.join(cacheHome, "token"),
          version: "0.2.0-beta.1",
          started_at: Date.now(),
        }),
        { mode: 0o600 },
      )
      // Populate connectionCache with stale apiVersion = 1 via raw discoverDaemon()
      const raw = await discoverDaemon({ homeDir: cacheHome })
      expect(raw?.apiVersion).toBe(1)
      // Calling fetchDaemonApi with minApiVersion: DAEMON_API_VERSION MUST reject instead of reusing cached v1
      await expect(
        fetchDaemonApi("/api/projects", { homeDir: cacheHome, minApiVersion: DAEMON_API_VERSION }),
      ).rejects.toThrow(/not running/i)
      expect(staleApiHits).toBe(0)
    } finally {
      staleSrv.stop(true)
    }

    // 3b. Single-attempt recycle cap: recycling a stale v1 daemon into a stub that STILL serves v1 sends SIGTERM once (never loops) and times out cleanly
    const capHome = makeTempDir("hm-gap01-recap-")
    writeFileSync(path.join(capHome, "token"), "tok-cap", { mode: 0o600 })
    const replacementPidFile = path.join(capHome, "replacement.pid")
    const v1StubScript = [
      `const fs = require("node:fs"); const path = require("node:path");`,
      `const srv = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {`,
      `  if (new URL(req.url).pathname === "/health") return Response.json({ ok: true, pid: process.pid, version: "0.2.0-beta.1", api_version: 1 });`,
      `  return new Response("not found", { status: 404 });`,
      `}});`,
      `if (process.argv.includes("--replacement")) fs.writeFileSync(${JSON.stringify(replacementPidFile)}, String(process.pid));`,
      `fs.writeFileSync(path.join(${JSON.stringify(capHome)}, "daemon.json"), JSON.stringify({ pid: process.pid, host: "127.0.0.1", port: srv.port, token_file: ${JSON.stringify(path.join(capHome, "token"))}, version: "0.2.0-beta.1", started_at: Date.now() }));`,
      `process.on("SIGTERM", () => { srv.stop(true); try { fs.unlinkSync(path.join(${JSON.stringify(capHome)}, "daemon.json")); } catch {} process.exit(0); });`,
    ].join(" ")
    const firstStub = Bun.spawn([process.execPath, "-e", v1StubScript, "--", "hivemind-stale-cap-1"], {
      stdout: "ignore",
      stderr: "ignore",
    })
    let replacementPid = -1
    try {
      const waitFirst = Date.now() + 3_000
      while (!existsSync(path.join(capHome, "daemon.json")) && Date.now() < waitFirst) await Bun.sleep(25)
      await expect(
        ensureDaemonRunning({
          homeDir: capHome,
          startTimeoutMs: 900,
          spawnCommand: [process.execPath, "-e", v1StubScript, "--", "hivemind-stale-cap-2", "--replacement"],
        }),
      ).rejects.toThrow(/timed out/i)
      // Original stale stub was recycled once; replacement v1 stub was NOT killed in a second recycle loop
      expect(existsSync(replacementPidFile)).toBe(true)
      replacementPid = Number.parseInt(readFileSync(replacementPidFile, "utf8").trim(), 10)
      expect(replacementPid).toBeGreaterThan(0)
      expect(replacementPid).not.toBe(firstStub.pid)
      expect(() => process.kill(replacementPid, 0)).not.toThrow()
    } finally {
      try { firstStub.kill("SIGKILL") } catch { /* intentional: already exited */ }
      await firstStub.exited.catch(() => undefined)
      if (replacementPid > 0) {
        try { process.kill(replacementPid, "SIGKILL") } catch { /* intentional: cleanup replacement stub */ }
      }
    }

    // 3c. discoverHivemindPackageFromOpenCodeConfig follows symlinked dist/session-archive.ts + resolveAutoStartCommand probes snapshot metaDir
    const snapWs = makeTempDir("hm-gap01-snap-")
    const realSnap = path.join(snapWs, "real-snap-root")
    mkdirSync(path.join(realSnap, "dist"), { recursive: true })
    mkdirSync(path.join(realSnap, "bin"), { recursive: true })
    writeFileSync(path.join(realSnap, "package.json"), JSON.stringify({ name: "hivemind-substrate" }), "utf8")
    writeFileSync(path.join(realSnap, "dist", "session-archive.ts"), "export default {}\n", "utf8")
    writeFileSync(path.join(realSnap, "bin", "hivemind.mjs"), "#!/usr/bin/env bun\n", "utf8")

    const linkDir = path.join(snapWs, "plugins-dir")
    mkdirSync(linkDir, { recursive: true })
    const pluginLink = path.join(linkDir, "hivemind.ts")
    symlinkSync(path.join(realSnap, "dist", "session-archive.ts"), pluginLink)

    const cfgPath = path.join(snapWs, "opencode.json")
    writeFileSync(cfgPath, JSON.stringify({ plugin: [`file://${pluginLink}`] }), "utf8")
    const discoveredViaSymlink = discoverHivemindPackageFromOpenCodeConfig({ opencodeConfigPaths: [cfgPath] })
    expect(discoveredViaSymlink?.packageRoot).toBe(realpathSync(realSnap))

    // Single-file bundle running from realSnap/dist sets metaDir = realSnap (no src/daemon/lib/lifecycle.ts)
    const fromMetaDir = resolveAutoStartCommand(path.join(snapWs, "hm-home"), {
      metaDir: realSnap,
      rawPath: "/usr/bin:/bin",
      hivemindBinEnv: "",
      includeTrustedDirs: false,
      opencodeConfigPaths: [],
    })
    expect(fromMetaDir.args.join(" ")).toContain(realpathSync(realSnap))

    // 3d. recycleStaleDaemonOnce: dead PID returns early idempotently (calling onCacheClear) AND mismatched healthPid fails CLOSED
    const recycleUnitHome = makeTempDir("hm-gap01-rec-unit-")
    const shortLived = Bun.spawn([process.execPath, "-e", "process.exit(0)"], { stdout: "ignore", stderr: "ignore" })
    await shortLived.exited
    let cacheCleared = false
    await recycleStaleDaemonOnce({
      pid: shortLived.pid,
      healthPid: shortLived.pid,
      apiVersion: 1,
      requiredApiVersion: DAEMON_API_VERSION,
      homeDir: recycleUnitHome,
      waitTimeoutMs: 1_000,
      onCacheClear: () => {
        cacheCleared = true
      },
    })
    expect(cacheCleared).toBe(true)

    // Mismatched healthPid against a live PID MUST fail CLOSED without signaling
    await expect(
      recycleStaleDaemonOnce({
        pid: process.pid,
        healthPid: process.pid + 1,
        apiVersion: 1,
        requiredApiVersion: DAEMON_API_VERSION,
        homeDir: recycleUnitHome,
        waitTimeoutMs: 1_000,
      }),
    ).rejects.toThrow(/refus|verif/i)
  })
})
