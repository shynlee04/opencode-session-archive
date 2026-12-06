import { afterEach, describe, expect, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import {
  estimateTokens,
  verifyCloseoutReceipts,
} from "../src/core/index.ts"
import {
  callMcpTool,
  discoverDaemon,
  ensureDaemonRunning,
  fetchDaemonApi,
  listMcpTools,
  subscribeDaemonEvents,
} from "../src/daemon/client.ts"
import { startControlPlaneDaemon, type ControlPlaneDaemonHandle } from "../src/daemon/index.ts"
import { computeCoveredPathsSha256, computeDirtyTreeDigest } from "../src/git-intel/index.ts"
import { openReadOnlyControlPlane, closeReadOnlyControlPlane } from "../src/store/readonly.ts"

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

function createTempGitRepo(prefix = "hm-daemon-repo-"): {
  repoDir: string
  headSha: string
} {
  const repoDir = makeTempDir(prefix)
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

  test("3. /mcp 4 tools: alwaysLoad, cold auto-Stage-A, non-Git -32602, 50x concurrent < 20ms p95, <= 600/800/600/300 tok, hallucination rejection", async () => {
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
    })
    activeDaemons.push(daemon)

    // tools/list exposes exact 4 tools with _meta["antigravity/alwaysLoad"] on hivemind_orient
    const tools = await listMcpTools({ homeDir })
    expect(tools.map((t) => t.name)).toEqual([
      "hivemind_orient",
      "hivemind_traverse",
      "hivemind_impact",
      "hivemind_record",
    ])
    const orientTool = tools.find((t) => t.name === "hivemind_orient")!
    expect(orientTool._meta?.["antigravity/alwaysLoad"]).toBe(true)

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

    // hivemind_impact (<= 600 tok)
    const impact = await callMcpTool<{
      ok: boolean
      cochange_neighbors: Array<{ source: string; neighbor: string }>
      affected_modules: Array<{ name: string; test_commands: string[] }>
      token_estimate: number
    }>(
      "hivemind_impact",
      { repo: repoDir, paths: ["src/app.ts"] },
      { homeDir },
    )
    expect(impact.ok).toBe(true)
    expect(impact.token_estimate).toBeLessThanOrEqual(600)
    expect(impact.cochange_neighbors.some((c) => c.neighbor === "test/app.test.ts")).toBe(true)
    expect(impact.affected_modules.length).toBeGreaterThanOrEqual(1)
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
    const hubAfterTamper = await fetchDaemonApi<{
      receipts: Array<{
        receipt_id: string
        project_id: string
        work_unit_id: string | null
        run_id: string | null
        module_id: string | null
        command: string
        exit_code: number
        outcome: "pass" | "fail" | "timeout" | "cancelled"
        git_head_sha: string
        dirty_tree_digest: string
        covered_paths_sha256_json: string
        duration_ms: number
        error_sig_normalized: string | null
        output_excerpt: string
        origin: "cli" | "hook" | "ci"
        executed_at: number
        is_stale: 0 | 1
      }>
    }>(`/api/projects/${pid}/hub`, { homeDir })

    const closeoutAfterTamper = verifyCloseoutReceipts({
      receipts: hubAfterTamper.receipts,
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

    // actionKind: "audit" MUST NOT mint a VerificationReceipt
    const beforeAuditCount = hubAfterTamper.receipts.length
    const auditRes = await fetchDaemonApi<{ ok: boolean; actionKind: string; receipt: null }>(
      `/api/projects/${pid}/run`,
      {
        homeDir,
        method: "POST",
        body: { command: "bun test", actionKind: "audit" },
      },
    )
    expect(auditRes.ok).toBe(true)
    expect(auditRes.receipt).toBeNull()
    const hubAfterAudit = await fetchDaemonApi<{ receipts: unknown[] }>(`/api/projects/${pid}/hub`, { homeDir })
    expect(hubAfterAudit.receipts.length).toBe(beforeAuditCount)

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
      runs: Array<{ run_id: string; freshness_pill: string; staleness: { verdict: string } }>
    }>(`/api/projects/${pid}/hub`, { homeDir })
    expect(hub.project.project_id).toBe(pid)
    expect(hub.runs.length).toBeGreaterThanOrEqual(1)
    const sourceRunId = hub.runs[0]!.run_id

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
    expect(Object.keys(graph.tableCounts.tables).length).toBe(17)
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
})
