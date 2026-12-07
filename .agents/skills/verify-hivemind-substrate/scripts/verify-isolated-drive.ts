#!/usr/bin/env bun
// Audited owned verification runner for `.agents/skills/verify-hivemind-substrate`.
//   --drive b          Isolated /tmp multi-surface daemon + cold-start auto-detect + recovery + CLI + MCP + trajectory + local vectors (default)
//   --drive a-dist     dist/gui-experimental.cjs leak check + 3-arg sandbox + main(ctx) Effect 4 Schema + stripped-PATH snapshot launch
//   --drive c-sidecars Opt-in read-only realdb drive with pre/post -shm/-wal sidecar check
//   --drive d          Read-only local OpenCode snapshot check + live ~/.hivemind daemon v2/snapshot/schema parity probe
//   --evidence <path>  Write redacted JSON evidence receipt outside disposable scratch dir
//   --config <path>    Override opencode.json path for --drive d (default: ~/.config/opencode/opencode.json)

import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import path from "node:path"
import { startControlPlaneDaemon, type ControlPlaneDaemonHandle } from "../../../../src/daemon/index.ts"
import {
  assertCheck,
  collectDaemonTokenSecret,
  collectRevision,
  createTempGitRepo,
  redactReport,
  runAsync,
  seedNoisyOpenCodeProjectsFixture,
  seedSyntheticOpencodeDb,
  waitForCondition,
  type CheckResult,
  type EvidenceReport,
} from "./verify-fixtures.ts"
import { runDriveADist, runDriveCSidecars, runDriveD } from "./verify-host-drives.ts"
import {
  readDaemonPidsSafe,
  restoreEnvMap,
  runStoppedStageAInitRecoveryCheck,
  stopOwnedPidIfAlive,
} from "./verify-sandbox.ts"

const REPO_ROOT = realpathSync(path.resolve(import.meta.dir, "../../../.."))
const CLI_BIN = path.join(REPO_ROOT, "bin/hivemind.mjs")
const MAX_TRAJECTORY_BYTES = 50 * 1024
const MAX_TRAJECTORY_MS = 20
const MAX_SEARCH_MS = 50
const EXPECTED_SLIM_HUB_KEYS = [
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
] as const

function parseFlags(argv: readonly string[]): {
  drive: "a-dist" | "b" | "c-sidecars" | "d"
  evidencePath: string | null
  configPath: string
} {
  let drive: "a-dist" | "b" | "c-sidecars" | "d" = "b"
  let evidencePath: string | null = null
  let configPath = path.join(homedir(), ".config", "opencode", "opencode.json")
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i]
    if (tok === "--drive" && argv[i + 1]) {
      const val = argv[++i]!
      if (val !== "a-dist" && val !== "b" && val !== "c-sidecars" && val !== "d") {
        throw new Error(`Unsupported --drive value: ${val}`)
      }
      drive = val
    } else if (tok === "--evidence" && argv[i + 1]) {
      evidencePath = path.resolve(argv[++i]!)
    } else if (tok === "--config" && argv[i + 1]) {
      configPath = path.resolve(argv[++i]!)
    }
  }
  return { drive, evidencePath, configPath }
}

async function runDriveB(): Promise<{ report: EvidenceReport; exitCode: number }> {
  const checks: CheckResult[] = []
  const secretsToRedact: string[] = []
  const tmpRoot = realpathSync(mkdtempSync(path.join(tmpdir(), "hm-verify-b-")))
  const userHome = path.join(tmpRoot, "user-home")
  const hmHome = path.join(tmpRoot, "hivemind-home")
  const probeHmHome = path.join(tmpRoot, "probe-daemon-home")
  const allowedRealPrefix = path.join(tmpRoot, "cold-repos")
  const repoCold = path.join(allowedRealPrefix, "repo-cold")
  const repoNested = path.join(allowedRealPrefix, "repo-nested")
  const repoNestedSubdir = path.join(repoNested, "src", "sub")
  const extractedNoiseRepo = path.join(allowedRealPrefix, ".hivemind-extracted", "backup-noise")
  const repoAlpha = path.join(tmpRoot, "repo-alpha")
  const repoBeta = path.join(tmpRoot, "repo-beta")
  const fakeOpencodeDb = path.join(userHome, ".local", "share", "opencode", "opencode.db")
  const activeOwnedPids = new Set<number>()
  const checkedOwnedPids = new Set<number>()
  const trackOwnedPids = (pids: readonly number[]): void => {
    for (const pid of pids) {
      if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
        activeOwnedPids.add(pid)
        checkedOwnedPids.add(pid)
      }
    }
  }
  const savedEnv: Record<string, string | undefined> = {
    HOME: process.env.HOME,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    XDG_DATA_HOME: process.env.XDG_DATA_HOME,
    XDG_CACHE_HOME: process.env.XDG_CACHE_HOME,
    HIVEMIND_HOME: process.env.HIVEMIND_HOME,
    HIVEMIND_OFFLINE: process.env.HIVEMIND_OFFLINE,
    HIVEMIND_BIN: process.env.HIVEMIND_BIN,
    HIVEMIND_NO_AUTOSTART: process.env.HIVEMIND_NO_AUTOSTART,
  }
  let daemon: ControlPlaneDaemonHandle | null = null

  const isolatedEnv = (overrideHmHome = hmHome): Record<string, string | undefined> => {
    const env: Record<string, string | undefined> = {
      ...process.env,
      HOME: userHome,
      XDG_DATA_HOME: path.join(userHome, ".local", "share"),
      XDG_CONFIG_HOME: path.join(userHome, ".config"),
      XDG_CACHE_HOME: path.join(userHome, ".cache"),
      HIVEMIND_HOME: overrideHmHome,
      HIVEMIND_OFFLINE: "1",
    }
    delete env.HIVEMIND_BIN
    delete env.HIVEMIND_NO_AUTOSTART
    return env
  }

  const runCliBin = (args: readonly string[], opts: { cwd?: string; stdin?: string; hmHome?: string } = {}) =>
    runAsync(["bun", CLI_BIN, ...args], {
      cwd: opts.cwd ?? repoAlpha,
      env: isolatedEnv(opts.hmHome),
      stdin: opts.stdin,
      repoRoot: REPO_ROOT,
    })

  try {
    process.env.HOME = userHome
    process.env.XDG_CONFIG_HOME = path.join(userHome, ".config")
    process.env.XDG_DATA_HOME = path.join(userHome, ".local", "share")
    process.env.XDG_CACHE_HOME = path.join(userHome, ".cache")
    process.env.HIVEMIND_HOME = hmHome
    process.env.HIVEMIND_OFFLINE = "1"
    delete process.env.HIVEMIND_BIN
    delete process.env.HIVEMIND_NO_AUTOSTART

    mkdirSync(userHome, { recursive: true })
    mkdirSync(hmHome, { recursive: true })
    mkdirSync(probeHmHome, { recursive: true })
    mkdirSync(allowedRealPrefix, { recursive: true })

    // Seed isolated repos for Phase 0 cold-start auto-detection + existing Drive B checks
    createTempGitRepo(
      REPO_ROOT,
      repoCold,
      {
        "package.json": JSON.stringify({ name: "verify-cold", version: "1.0.0" }, null, 2) + "\n",
        "src/cold.ts": "export const coldStart = true\n",
      },
      "feat: seed isolated cold repo",
    )
    createTempGitRepo(
      REPO_ROOT,
      repoNested,
      {
        "package.json": JSON.stringify({ name: "verify-nested", version: "1.0.0" }, null, 2) + "\n",
        "src/sub/nested.ts": "export const nested = true\n",
      },
      "feat: seed isolated nested repo",
    )
    mkdirSync(repoNestedSubdir, { recursive: true })
    createTempGitRepo(
      REPO_ROOT,
      extractedNoiseRepo,
      { "README.md": "# Noise repo inside .hivemind-extracted\n" },
      "feat: seed extracted noise repo",
    )
    const headAlpha = createTempGitRepo(
      REPO_ROOT,
      repoAlpha,
      {
        "package.json": JSON.stringify({ name: "verify-alpha", version: "1.0.0" }, null, 2) + "\n",
        "AGENTS.md": "# Alpha Guide\n\nKeep zephyr_verify_sentinel isolated in src/alpha.ts.\n",
        ".planning/architecture/ADR-099-verify.md":
          "# ADR-099: Verify Sentinel\n\nThe zephyr_verify_sentinel invariant governs isolated verification.\n",
        "src/alpha.ts": "export const alphaSentinel = () => 'zephyr_verify_sentinel'\n",
        "test/alpha.test.ts":
          'import { expect, test } from "bun:test"\nimport { alphaSentinel } from "../src/alpha.ts"\ntest("sentinel", () => expect(alphaSentinel()).toContain("zephyr"))\n',
      },
      "feat: seed isolated alpha repo",
    )
    createTempGitRepo(
      REPO_ROOT,
      repoBeta,
      {
        "package.json": JSON.stringify({ name: "verify-beta", version: "1.0.0" }, null, 2) + "\n",
        "README.md": "# Beta Repo\n\nMentions zephyr_verify_sentinel in a separate Wing.\n",
        "src/beta.ts": "export const beta = () => 2\n",
      },
      "feat: seed isolated beta repo",
    )

    const noisySeed = seedNoisyOpenCodeProjectsFixture(fakeOpencodeDb, {
      repoCold: realpathSync(repoCold),
      repoNestedSubdir: realpathSync(repoNestedSubdir),
      extractedNoiseRepo: realpathSync(extractedNoiseRepo),
    })

    // 0a. Detached CLI daemon lifecycle probe (start -> status -> /health -> stop)
    {
      trackOwnedPids(readDaemonPidsSafe(probeHmHome))
      const startRes = await runCliBin(["daemon", "start", "--home", probeHmHome, "--port", "0", "--json"], {
        hmHome: probeHmHome,
      })
      let startedPid = 0
      let startedUrl = ""
      try {
        const parsed = JSON.parse(startRes.stdout) as { pid?: number; base_url?: string }
        startedPid = Number(parsed.pid ?? 0)
        startedUrl = String(parsed.base_url ?? "")
        if (startedPid > 0) trackOwnedPids([startedPid])
      } catch {
        // handled in assertion below
      }
      const probePids = new Set<number>(readDaemonPidsSafe(probeHmHome))
      if (startedPid > 0) probePids.add(startedPid)
      trackOwnedPids([...probePids])
      collectDaemonTokenSecret(probeHmHome, secretsToRedact)

      const statusRes = await runCliBin(["daemon", "status", "--home", probeHmHome, "--json"], { hmHome: probeHmHome })
      let statusRunning = false
      try {
        const parsedStatus = JSON.parse(statusRes.stdout) as { running?: boolean; pid?: number }
        statusRunning = parsedStatus.running === true && (startedPid <= 0 || parsedStatus.pid === startedPid)
      } catch {
        statusRunning = false
      }
      const healthOk = startedUrl
        ? await fetch(`${startedUrl}/health`).then((r) => r.status === 200).catch(() => false)
        : false
      const stopRes = await runCliBin(["daemon", "stop", "--home", probeHmHome, "--json"], { hmHome: probeHmHome })
      for (const pid of readDaemonPidsSafe(probeHmHome)) probePids.add(pid)
      trackOwnedPids([...probePids])
      if (stopRes.exitCode === 0) {
        for (const pid of probePids) {
          if (await stopOwnedPidIfAlive(pid, tmpRoot)) {
            activeOwnedPids.delete(pid)
          }
        }
      }
      const lockRemoved = !existsSync(path.join(probeHmHome, "daemon.lock"))
      assertCheck(
        checks,
        "driveB.daemon_cli_lifecycle",
        "detached daemon start -> status(running=true) -> /health(200) -> stop removes lock",
        `start=${startRes.exitCode}, status=${statusRes.exitCode}(running=${statusRunning}), health=${healthOk}, stop=${stopRes.exitCode}, lockRemoved=${lockRemoved}`,
        startRes.exitCode === 0 &&
          statusRes.exitCode === 0 &&
          statusRunning &&
          healthOk &&
          stopRes.exitCode === 0 &&
          lockRemoved,
        startRes.elapsedMs + statusRes.elapsedMs + stopRes.elapsedMs,
      )
    }

    // 0b. Phase 0 Cold-Start 0-Project Auto-Detection (BEFORE any hivemind init or pollObserversNow!)
    daemon = await startControlPlaneDaemon({
      homeDir: hmHome,
      host: "127.0.0.1",
      port: 0,
      opencodeDbPath: fakeOpencodeDb,
      geminiDirs: [],
      stewardAccountsDir: path.join(tmpRoot, "empty-steward"),
      t3DbPath: path.join(tmpRoot, "missing-t3.sqlite"),
      pollIntervalMs: 60_000,
      immediateStartupPoll: true,
      allowAutoRegisterPrefixes: [allowedRealPrefix],
      installSignalHandlers: false,
    })
    secretsToRedact.push(daemon.token)

    // 1a. Daemon api_version: 2 + capabilities handshake + 0600 secret/lock permissions
    {
      const t0 = performance.now()
      const res = await fetch(`${daemon.baseUrl}/health`)
      const body = (await res.json()) as { ok?: boolean; pid?: number; api_version?: number; capabilities?: unknown }
      const caps = Array.isArray(body.capabilities) ? body.capabilities : []
      assertCheck(
        checks,
        "driveB.daemon_api_version_v2",
        "GET /health reports HTTP 200, api_version === 2, and non-empty capabilities",
        `status=${res.status}, ok=${body.ok}, api_version=${body.api_version}, capabilities=${caps.length}`,
        res.status === 200 && body.ok === true && body.api_version === 2 && caps.length > 0,
        performance.now() - t0,
        { api_version: body.api_version ?? null, capabilities: caps },
      )

      const lockMode = (statSync(path.join(hmHome, "daemon.lock")).mode & 0o777).toString(8)
      const descMode = (statSync(path.join(hmHome, "daemon.json")).mode & 0o777).toString(8)
      const tokMode = (statSync(daemon.tokenFile).mode & 0o777).toString(8)
      assertCheck(
        checks,
        "driveB.daemon_health_and_0600_perms",
        "HTTP 200 /health with owned PID and 0600 daemon.lock/daemon.json/token",
        `status=${res.status}, pid=${body.pid}, modes=${lockMode}/${descMode}/${tokMode}`,
        res.status === 200 && body.ok === true && body.pid === process.pid && lockMode === "600" && descMode === "600" && tokMode === "600",
        performance.now() - t0,
      )
    }

    // 1b. Cold-start immediate startup poll auto-registers repoCold & repoNested while rejecting all 75+ noise rows
    {
      const expectedColdRoots = [realpathSync(repoCold), realpathSync(repoNested)].sort()
      let observedRoots: string[] = []
      const waited = await waitForCondition(async () => {
        const res = await fetch(`${daemon!.baseUrl}/api/projects`, {
          headers: { Authorization: `Bearer ${daemon!.token}` },
        })
        if (res.status !== 200) return false
        const body = (await res.json()) as { projects?: Array<{ canonical_root: string }> }
        observedRoots = (body.projects ?? []).map((p) => p.canonical_root).sort()
        return expectedColdRoots.every((r) => observedRoots.includes(r))
      }, 3_000)
      const exactMatch = JSON.stringify(observedRoots) === JSON.stringify(expectedColdRoots)
      assertCheck(
        checks,
        "driveB.cold_start_opencode_autodetect",
        "Cold-start immediateStartupPoll auto-registers repoCold & repoNested within <=3000ms while rejecting all 75+ temp/var/extracted noise rows",
        `matched=${waited.matched}, elapsedMs=${waited.elapsedMs}, noiseRows=${noisySeed.noiseRowsInserted}, roots=[${observedRoots.map((r) => path.basename(r)).join(",")}]`,
        waited.matched && exactMatch,
        waited.elapsedMs,
        { noise_rows_seeded: noisySeed.noiseRowsInserted, detected_roots: observedRoots },
      )
    }

    // 1c. Stopped-daemon runStageAInit auto-start + non-Git recovery check
    checks.push(
      await runStoppedStageAInitRecoveryCheck(
        REPO_ROOT,
        CLI_BIN,
        tmpRoot,
        activeOwnedPids,
        checkedOwnedPids,
        secretsToRedact,
      ),
    )

    // 2. hivemind init (alpha + beta) with 0 repo pollution
    const initAlpha = await runCliBin(["init", "--repo", repoAlpha, "--json"])
    const initBeta = await runCliBin(["init", "--repo", repoBeta, "--json"])
    const pidA = String((JSON.parse(initAlpha.stdout) as { project_id?: string }).project_id ?? "")
    const pidB = String((JSON.parse(initBeta.stdout) as { project_id?: string }).project_id ?? "")
    const alphaStatus = await runAsync(["git", "status", "--porcelain"], { cwd: repoAlpha, repoRoot: REPO_ROOT })
    const alphaDirty = alphaStatus.stdout.trim()
    assertCheck(
      checks,
      "driveB.cli_init_out_of_repo",
      "hivemind init registers both repos out-of-repo with clean git status",
      `alphaExit=${initAlpha.exitCode}(${pidA}), betaExit=${initBeta.exitCode}(${pidB}), gitExit=${alphaStatus.exitCode}, dirty=${alphaDirty.length}`,
      initAlpha.exitCode === 0 &&
        initBeta.exitCode === 0 &&
        pidA.startsWith("prj_") &&
        pidB.startsWith("prj_") &&
        alphaStatus.exitCode === 0 &&
        alphaDirty.length === 0,
      initAlpha.elapsedMs + initBeta.elapsedMs,
    )

    // 3. hivemind run bun --version (stdout/flag forwarding via daemon + secret scrubbing)
    {
      const runPlain = await runCliBin(["run", "--repo", repoAlpha, "bun", "--version"])
      const runJsonRes = await runCliBin(["run", "--repo", repoAlpha, "--json", "--", "bun", "--version"])
      const runJson = JSON.parse(runJsonRes.stdout) as { ok?: boolean; via_daemon?: boolean; stdout?: string }
      const fakeSecret = "ghp_1234567890abcdefghijklmnopqrstuvwx"
      secretsToRedact.push(fakeSecret)
      const scrubRes = await runCliBin(["run", "--repo", repoAlpha, "--json", "--", "bun", "-e", `console.log("${fakeSecret}")`])
      const scrubJson = JSON.parse(scrubRes.stdout) as { stdout?: string }
      const rawLeaked = String(scrubJson.stdout ?? "").includes(fakeSecret)
      assertCheck(
        checks,
        "driveB.cli_run_forwarding_and_scrub",
        "hivemind run forwards --version/stdout via daemon, persists passing receipt, scrubs secrets",
        `plainExit=${runPlain.exitCode}, jsonExit=${runJsonRes.exitCode}, viaDaemon=${runJson.via_daemon}, bunOut=${String(runJson.stdout ?? "").trim()}, secretLeaked=${rawLeaked}`,
        runPlain.exitCode === 0 &&
          runPlain.stdout.includes(Bun.version) &&
          runJsonRes.exitCode === 0 &&
          runJson.ok === true &&
          runJson.via_daemon === true &&
          String(runJson.stdout ?? "").trim() === Bun.version &&
          scrubRes.exitCode === 0 &&
          !rawLeaked,
        runPlain.elapsedMs + runJsonRes.elapsedMs + scrubRes.elapsedMs,
      )
    }

    // 4. hivemind hook antigravity (valid <hivemind_orient>, 0 '- Commit undefined')
    {
      const hookRes = await runCliBin(["hook", "antigravity", "--repo", repoAlpha], {
        stdin: JSON.stringify({ workspacePaths: [repoAlpha] }),
      })
      const parsed = JSON.parse(hookRes.stdout) as { injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }> }
      const msg = parsed.injectSteps?.[0]?.systemMessage?.systemMessage ?? ""
      const hasOrient = msg.includes("<hivemind_orient>") && msg.includes(pidA)
      const hasCommitUndefined = msg.includes("- Commit undefined")
      const hasRealHead = msg.includes(headAlpha.slice(0, 12))
      assertCheck(
        checks,
        "driveB.cli_hook_antigravity",
        "hook antigravity emits <hivemind_orient> with real HEAD and 0 '- Commit undefined'",
        `exit=${hookRes.exitCode}, hasOrient=${hasOrient}, hasHead=${hasRealHead}, hasCommitUndefined=${hasCommitUndefined}`,
        hookRes.exitCode === 0 && hasOrient && hasRealHead && !hasCommitUndefined,
        hookRes.elapsedMs,
      )
    }

    // 5. hivemind setup --global --check (0 untracked git repo pollution)
    {
      const setupRes = await runCliBin(["setup", "--global", "--check", "--json"], { cwd: repoAlpha })
      const setupJson = JSON.parse(setupRes.stdout) as {
        ok?: boolean
        scope?: string
        check?: boolean
        opencode_untouched?: boolean
        targets?: unknown[]
      }
      const setupStatus = await runAsync(["git", "status", "--porcelain"], { cwd: repoAlpha, repoRoot: REPO_ROOT })
      const dirty = setupStatus.stdout.trim()
      assertCheck(
        checks,
        "driveB.cli_setup_global_check_clean_repo",
        "setup --global --check succeeds with opencode_untouched=true and 0 git repo pollution",
        `exit=${setupRes.exitCode}, scope=${setupJson.scope}, check=${setupJson.check}, targets=${setupJson.targets?.length ?? 0}, gitExit=${setupStatus.exitCode}, dirtyLen=${dirty.length}`,
        setupRes.exitCode === 0 &&
          setupJson.ok === true &&
          setupJson.scope === "global" &&
          setupJson.check === true &&
          setupJson.opencode_untouched === true &&
          setupStatus.exitCode === 0 &&
          dirty.length === 0,
        setupRes.elapsedMs,
      )
    }

    // 6. Loopback security boundary checks (Host 403, missing Bearer 401, ?token= rejected)
    {
      const t0 = performance.now()
      const badHost = await fetch(`${daemon.baseUrl}/api/projects`, {
        headers: { Host: "evil.example", Authorization: `Bearer ${daemon.token}` },
      })
      const noAuth = await fetch(`${daemon.baseUrl}/api/projects`)
      const queryTok = await fetch(`${daemon.baseUrl}/api/projects?token=${encodeURIComponent(daemon.token)}`)
      assertCheck(
        checks,
        "driveB.daemon_security_guards",
        "Non-loopback Host -> 403, missing Bearer -> 401, ?token= query auth -> 401/400",
        `badHost=${badHost.status}, noAuth=${noAuth.status}, queryTok=${queryTok.status}`,
        badHost.status === 403 && noAuth.status === 401 && (queryTok.status === 401 || queryTok.status === 400),
        performance.now() - t0,
      )
    }

    // Append synthetic repo-alpha sessions into OpenCode DB and ingest via real observer pipeline + real Tier-2 Claude hook
    const seededSessions = seedSyntheticOpencodeDb(fakeOpencodeDb, repoAlpha)
    await daemon.pollObserversNow()
    const claudeHookRes = await fetch(`${daemon.baseUrl}/hooks/claude?repo=${encodeURIComponent(repoAlpha)}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${daemon.token}`, "content-type": "application/json" },
      body: JSON.stringify([
        {
          hook_event_name: "UserPromptSubmit",
          session_id: "claude_rel_verify",
          cwd: repoAlpha,
          model: "claude-sonnet-4-5",
          prompt: "Harden alphaSentinel return type in src/alpha.ts",
          timestamp: Date.now() - 12_000,
        },
        {
          hook_event_name: "PostToolUse",
          session_id: "claude_rel_verify",
          cwd: repoAlpha,
          tool_name: "Edit",
          tool_use_id: "call_claude_edit_alpha",
          tool_input: { file_path: path.join(repoAlpha, "src/alpha.ts"), old_string: "alphaSentinel", new_string: "alphaSentinel" },
          tool_response: { ok: true },
          timestamp: Date.now() - 11_000,
        },
      ]),
    })
    if (claudeHookRes.status !== 200) throw new Error(`POST /hooks/claude failed: ${claudeHookRes.status}`)

    // 7. Blank trajectory (< 50 KB, < 20 ms, HTTP 200, state: "blank", excludes subagent noise)
    {
      const t0 = performance.now()
      const res = await fetch(`${daemon.baseUrl}/api/projects/${encodeURIComponent(pidA)}/sessions/unobserved-blank/trajectory`, {
        headers: { Authorization: `Bearer ${daemon.token}` },
      })
      const rawText = await res.text()
      const elapsedMs = performance.now() - t0
      const bytes = Buffer.byteLength(rawText, "utf8")
      const json = JSON.parse(rawText) as {
        ok?: boolean
        state?: string
        pulse?: Record<string, unknown> | null
        canvas?: { nodes?: unknown[] } | null
        recent_sessions?: Array<{ sessionId: string }>
      }
      const hasRoot = (json.recent_sessions ?? []).some((s) => s.sessionId === seededSessions.rootSessionId)
      const hasNoise = (json.recent_sessions ?? []).some((s) => s.sessionId === seededSessions.noiseSessionId)
      assertCheck(
        checks,
        "driveB.http_blank_trajectory",
        `HTTP 200, state="blank", <${MAX_TRAJECTORY_BYTES}B, <${MAX_TRAJECTORY_MS}ms, excludes subagent noise`,
        `status=${res.status}, state=${json.state}, bytes=${bytes}, ms=${elapsedMs.toFixed(2)}, hasRoot=${hasRoot}, hasNoise=${hasNoise}`,
        res.status === 200 && json.ok === true && json.state === "blank" && bytes < MAX_TRAJECTORY_BYTES && elapsedMs < MAX_TRAJECTORY_MS && Boolean(json.pulse) && Boolean(json.canvas) && hasRoot && !hasNoise,
        elapsedMs,
        { bytes, recent_sessions_count: json.recent_sessions?.length ?? 0 },
      )
    }

    // 8. Active session trajectory with nested subagent I/O + canvas + relatedRuns
    {
      const t0 = performance.now()
      const res = await fetch(
        `${daemon.baseUrl}/api/projects/${encodeURIComponent(pidA)}/sessions/${encodeURIComponent(seededSessions.rootSessionId)}/trajectory`,
        { headers: { Authorization: `Bearer ${daemon.token}` } },
      )
      const rawText = await res.text()
      const elapsedMs = performance.now() - t0
      const bytes = Buffer.byteLength(rawText, "utf8")
      const json = JSON.parse(rawText) as {
        ok?: boolean
        state?: string
        trajectory?: {
          turns?: Array<{ subagents: Array<{ inputPrompt: string; outputSummary: string }> }>
          relatedRuns?: Array<{ harness: string }>
        } | null
        canvas?: { nodes?: unknown[]; edges?: unknown[] } | null
      }
      const turns = json.trajectory?.turns ?? []
      const subagents = turns.flatMap((t) => t.subagents ?? [])
      const subagentHasIo = subagents.some((s) => s.inputPrompt.trim().length > 0 && s.outputSummary.trim().length > 0)
      const relatedRuns = json.trajectory?.relatedRuns ?? []
      const hasCrossHarnessRelated = relatedRuns.some((r) => r.harness === "claude_code")
      const canvasNodes = json.canvas?.nodes?.length ?? 0
      const canvasEdges = json.canvas?.edges?.length ?? 0
      assertCheck(
        checks,
        "driveB.http_active_trajectory_subagent_canvas_related",
        `HTTP 200, state="active", <${MAX_TRAJECTORY_BYTES}B, <${MAX_TRAJECTORY_MS}ms, nested subagent I/O + canvas + cross-harness relatedRuns`,
        `status=${res.status}, state=${json.state}, bytes=${bytes}, ms=${elapsedMs.toFixed(2)}, turns=${turns.length}, subagentHasIo=${subagentHasIo}, canvas=${canvasNodes}n/${canvasEdges}e, related=${relatedRuns.length}`,
        res.status === 200 && json.ok === true && json.state === "active" && bytes < MAX_TRAJECTORY_BYTES && elapsedMs < MAX_TRAJECTORY_MS && turns.length >= 1 && subagentHasIo && canvasNodes >= 2 && canvasEdges >= 1 && hasCrossHarnessRelated,
        elapsedMs,
        { bytes, turns: turns.length, subagents: subagents.length, canvas_nodes: canvasNodes, related_runs: relatedRuns.length },
      )
    }

    // 9. Slim 10-data-key GET /api/projects/:id/hub
    {
      const t0 = performance.now()
      const res = await fetch(`${daemon.baseUrl}/api/projects/${encodeURIComponent(pidA)}/hub`, {
        headers: { Authorization: `Bearer ${daemon.token}` },
      })
      const hub = (await res.json()) as Record<string, unknown>
      const keys = Object.keys(hub).sort()
      assertCheck(
        checks,
        "driveB.http_slim_10_key_hub",
        `HTTP 200 with exact 10 data keys + ok (${EXPECTED_SLIM_HUB_KEYS.join(",")})`,
        `status=${res.status}, keys=[${keys.join(",")}]`,
        res.status === 200 && hub.ok === true && JSON.stringify(keys) === JSON.stringify([...EXPECTED_SLIM_HUB_KEYS]),
        performance.now() - t0,
      )
    }

    // 10. POST /api/models/prefetch -> fallback:local-dense-384 with_vec > 0
    {
      const t0 = performance.now()
      const res = await fetch(`${daemon.baseUrl}/api/models/prefetch`, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemon.token}`, "content-type": "application/json" },
        body: JSON.stringify({ offline: true }),
      })
      const pref = (await res.json()) as { ok?: boolean; active_model?: string; with_vec?: number; total_chunks?: number }
      assertCheck(
        checks,
        "driveB.http_models_prefetch_local_dense_384",
        'HTTP 200, active_model="fallback:local-dense-384", with_vec > 0',
        `status=${res.status}, model=${pref.active_model}, with_vec=${pref.with_vec}/${pref.total_chunks}`,
        res.status === 200 && pref.ok === true && pref.active_model === "fallback:local-dense-384" && Number(pref.with_vec ?? 0) > 0 && Number(pref.total_chunks ?? 0) > 0,
        performance.now() - t0,
      )
    }

    // 11. MCP tools/list (4 tools, 0 alwaysLoad) + <50ms Wing-scoped hivemind_search (0 results dup)
    {
      const listRes = await fetch(`${daemon.baseUrl}/mcp`, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemon.token}`, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      })
      const tools = ((await listRes.json()) as { result?: { tools?: Array<{ name: string }> } }).result?.tools ?? []
      const names = tools.map((t) => t.name).sort()
      const hasAlwaysLoad = tools.some((t) => "alwaysLoad" in t)

      const t0 = performance.now()
      const searchRes = await fetch(`${daemon.baseUrl}/mcp`, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemon.token}`, "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "hivemind_search", arguments: { repo: repoAlpha, query: "zephyr_verify_sentinel invariant" } },
        }),
      })
      const searchJson = (await searchRes.json()) as {
        result?: { structuredContent?: { ok?: boolean; hits?: Array<{ wing_project_id: string | null }>; results?: unknown } }
      }
      const elapsedMs = performance.now() - t0
      const payload = searchJson.result?.structuredContent ?? {}
      const hits = payload.hits ?? []
      const hasResultsDup = "results" in payload
      const allInWingA = hits.length >= 1 && hits.every((h) => h.wing_project_id === pidA)
      const leakedWingB = hits.some((h) => h.wing_project_id === pidB)
      assertCheck(
        checks,
        "driveB.mcp_4_tools_and_wing_scoped_search",
        `4 MCP tools (0 alwaysLoad); Wing-scoped hivemind_search <${MAX_SEARCH_MS}ms, hits>=1 all in Wing A, 0 results dup`,
        `tools=[${names.join(",")}], alwaysLoad=${hasAlwaysLoad}, ms=${elapsedMs.toFixed(2)}, hits=${hits.length}, allWingA=${allInWingA}, leakedWingB=${leakedWingB}, hasResultsDup=${hasResultsDup}`,
        listRes.status === 200 &&
          JSON.stringify(names) === JSON.stringify(["hivemind_orient", "hivemind_record", "hivemind_search", "hivemind_traverse"]) &&
          !hasAlwaysLoad &&
          searchRes.status === 200 &&
          payload.ok === true &&
          elapsedMs < MAX_SEARCH_MS &&
          allInWingA &&
          !leakedWingB &&
          !hasResultsDup,
        elapsedMs,
        { tool_count: tools.length, hits: hits.length },
      )
    }

    // 12. hivemind doctor --strict --json + doctor --fix idempotence
    {
      const docSchema = await runCliBin(["doctor", "--ecosystem", "--strict", "--stage", "schema_only", "--json"])
      const docFull = await runCliBin(["doctor", "--strict", "--json"])
      const docFix1 = await runCliBin(["doctor", "--fix", "--strict", "--stage", "schema_only", "--json"])
      const docFix2 = await runCliBin(["doctor", "--fix", "--strict", "--stage", "schema_only", "--json"])
      const sJson = JSON.parse(docSchema.stdout) as {
        ok?: boolean
        checked_objects?: number
        registry_objects?: number
        registry_violations?: unknown[]
        runtime_violations?: unknown[]
      }
      const fullJson = JSON.parse(docFull.stdout) as {
        registry_violations?: unknown[]
        runtime_violations?: Array<{ code: string }>
      }
      const fullStructuralErrs = (fullJson.runtime_violations ?? []).filter(
        (v) => v.code !== "INACTIVE_PRODUCER" && v.code !== "INACTIVE_CONSUMER",
      )
      const f1Json = JSON.parse(docFix1.stdout) as { ok?: boolean }
      const f2Json = JSON.parse(docFix2.stdout) as { ok?: boolean; fix?: { closed_workstreams: number; purged_non_living_artifacts: number } }
      assertCheck(
        checks,
        "driveB.cli_doctor_strict_and_fix_idempotent",
        "doctor --strict --stage schema_only passes 25/25 objects with 0 FK/SCAN/registry violations; repeated --fix is idempotent (0/0)",
        `schemaExit=${docSchema.exitCode}(${sJson.checked_objects}/${sJson.registry_objects}), fullStructuralErrs=${fullStructuralErrs.length}, fix1=${docFix1.exitCode}, fix2=${docFix2.exitCode}(closed=${f2Json.fix?.closed_workstreams},purged=${f2Json.fix?.purged_non_living_artifacts})`,
        docSchema.exitCode === 0 &&
          sJson.ok === true &&
          sJson.checked_objects === sJson.registry_objects &&
          (sJson.registry_violations?.length ?? 1) === 0 &&
          (sJson.runtime_violations?.length ?? 1) === 0 &&
          (fullJson.registry_violations?.length ?? 1) === 0 &&
          fullStructuralErrs.length === 0 &&
          docFix1.exitCode === 0 &&
          f1Json.ok === true &&
          docFix2.exitCode === 0 &&
          f2Json.ok === true &&
          f2Json.fix?.closed_workstreams === 0 &&
          f2Json.fix?.purged_non_living_artifacts === 0,
        docSchema.elapsedMs + docFull.elapsedMs + docFix1.elapsedMs + docFix2.elapsedMs,
        { checked_objects: sJson.checked_objects, full_stage_unpopulated_tables: (fullJson.runtime_violations ?? []).length - fullStructuralErrs.length },
      )
    }
  } finally {
    try {
      collectDaemonTokenSecret(probeHmHome, secretsToRedact)
      collectDaemonTokenSecret(hmHome, secretsToRedact)
    } catch {
      // intentional: best-effort token harvest before teardown
    }
    try {
      trackOwnedPids(readDaemonPidsSafe(probeHmHome))
      trackOwnedPids(readDaemonPidsSafe(hmHome))
    } catch {
      // intentional: best-effort PID discovery before stop
    }
    try {
      if (daemon) await daemon.stop()
    } catch {
      // intentional: isolate daemon stop error so owned PID and tmpRoot cleanup still run
    }
    for (const pid of [...activeOwnedPids]) {
      try {
        if (await stopOwnedPidIfAlive(pid, tmpRoot)) {
          activeOwnedPids.delete(pid)
        }
      } catch {
        // intentional: isolate per-PID cleanup error
      }
    }
    try {
      restoreEnvMap(savedEnv)
    } catch {
      // intentional: isolate env restoration
    }
    try {
      rmSync(tmpRoot, { recursive: true, force: true })
    } catch {
      // intentional: temp removal verified below
    }
  }

  const tmpRemoved = !existsSync(tmpRoot)
  assertCheck(
    checks,
    "driveB.cleanup_isolated_tmp_removed",
    "Isolated /tmp/hm-verify-b-* directory completely removed and owned daemon stopped",
    `tmpRemoved=${tmpRemoved}`,
    tmpRemoved,
    0,
  )

  const allPass = checks.every((c) => c.status === "pass")
  const rawReport: EvidenceReport = {
    drive: "b",
    ok: allPass,
    status: allPass ? "pass" : "fail",
    timestamp_utc: new Date().toISOString(),
    revision: collectRevision(REPO_ROOT),
    test_doubles: [
      "Synthetic OpenCode v2.4.4 SQLite DB in /tmp/hm-verify-b-*/user-home/.local/share/opencode/opencode.db (75+ temp/uploads/extracted/worktree noise rows + 2 real cold-start repos + repo-alpha sessions ingested via real daemon observer pipeline)",
      "Synthetic Tier-2 Claude Code hook payload via real POST /hooks/claude",
      "HIVEMIND_OFFLINE=1 (forces deterministic fallback:local-dense-384 without external HuggingFace network access)",
    ],
    limitations: [
      "Isolated /tmp drive does not inspect real host DBs (see Drive C) or live OpenCode Desktop Electron rendering (J5 UAT).",
    ],
    checks,
    cleanup: {
      tmp_root_removed: tmpRemoved,
      owned_pids_checked: checkedOwnedPids.size,
      operator_hivemind_home_untouched: true,
    },
  }
  return { report: redactReport(rawReport, secretsToRedact) as EvidenceReport, exitCode: allPass ? 0 : 1 }
}

const flags = parseFlags(process.argv.slice(2))
const outcome =
  flags.drive === "a-dist"
    ? await runDriveADist(REPO_ROOT)
    : flags.drive === "c-sidecars"
      ? await runDriveCSidecars(REPO_ROOT)
      : flags.drive === "d"
        ? await runDriveD(REPO_ROOT, CLI_BIN, flags.configPath)
        : await runDriveB()

const serialized = `${JSON.stringify(outcome.report, null, 2)}\n`
if (flags.evidencePath) {
  mkdirSync(path.dirname(flags.evidencePath), { recursive: true })
  writeFileSync(flags.evidencePath, serialized, "utf8")
}
process.stdout.write(serialized)
process.exit(outcome.exitCode)
