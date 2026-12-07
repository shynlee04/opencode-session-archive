// Audited Drive A (`--drive a-dist`) runner for `.agents/skills/verify-hivemind-substrate`:
//   - driveA.gui_zero_executable_leaks
//   - driveA.gui_3arg_window_sandbox
//   - driveA.gui_3arg_main_effect_schema
//   - driveA.stripped_path_snapshot_launch
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { startControlPlaneDaemon, type ControlPlaneDaemonHandle } from "../../../../src/daemon/index.ts"
import {
  assertCheck,
  collectDaemonTokenSecret,
  collectRevision,
  createTempGitRepo,
  redactReport,
  runAsync,
  waitForCondition,
  type CheckResult,
  type EvidenceReport,
} from "./verify-fixtures.ts"
import {
  buildGuiSdkCjs,
  createSchemaValidatingMainContext,
  evaluateGuiBundleIn3ArgSandbox,
  EXPECTED_DAEMON_IPC_ID,
  EXPECTED_DAEMON_IPC_METHODS,
  readDaemonPidsSafe,
  readProcessArgs,
  restoreEnvMap,
  stopOwnedPidIfAlive,
} from "./verify-sandbox.ts"

const STRIPPED_GUI_PATH = "/usr/bin:/bin:/usr/sbin:/sbin"

function buildStrippedPathNodeProbeScript(): string {
  return [
    'import { readFileSync } from "node:fs";',
    'import { createRequire } from "node:module";',
    'import path from "node:path";',
    'import { pathToFileURL } from "node:url";',
    "",
    "const [repoRoot, snapPath, sdkPath] = process.argv.slice(2);",
    "const distPath = path.join(snapPath, 'dist/gui-experimental.cjs');",
    "const distCode = readFileSync(distPath, 'utf8');",
    "const guiModules = await import(pathToFileURL(path.join(repoRoot, 'node_modules/@opencode/plugin/dist/gui/modules.js')).href);",
    "const allowed = new Set([...guiModules.pluginSharedModules, ...guiModules.pluginWindowModules]);",
    "const loadCjs = (filePath, reqFn) => { const m = { exports: {} }; new Function('require', 'module', 'exports', readFileSync(filePath, 'utf8'))(reqFn, m, m.exports); return m.exports; };",
    "const solid = loadCjs(path.join(repoRoot, 'node_modules/solid-js/dist/solid.cjs'), () => ({}));",
    "const solidStore = loadCjs(path.join(repoRoot, 'node_modules/solid-js/store/dist/store.cjs'), (id) => { if (id === 'solid-js') return solid; throw new Error(`unexpected require(${id})`); });",
    "const solidWeb = loadCjs(path.join(repoRoot, 'node_modules/solid-js/web/dist/web.cjs'), (id) => { if (id === 'solid-js') return solid; throw new Error(`unexpected require(${id})`); });",
    "const effectMod = await import(pathToFileURL(path.join(repoRoot, 'node_modules/effect/dist/index.js')).href);",
    "const sdkMod = loadCjs(sdkPath, (id) => { if (id === 'solid-js') return solid; if (id === 'solid-js/store') return solidStore; if (id === 'effect') return effectMod; throw new Error(`unexpected sdk require(${id})`); });",
    "const hostModules = { effect: effectMod, 'solid-js': solid, 'solid-js/web': solidWeb, 'solid-js/store': solidStore, '@opencode/plugin/gui': sdkMod, '@opencode/plugin/gui/main': sdkMod };",
    "const nodeReq = createRequire(import.meta.url);",
    "let inMain = false;",
    "const sandboxRequire = (id) => { if (id in hostModules) return hostModules[id]; if (allowed.has(id)) return {}; if (inMain && id.startsWith('node:')) return nodeReq(id); throw new Error(`forbidden require(${id})`); };",
    "const evalMod = { exports: {} };",
    "const minDoc = { addEventListener() {}, removeEventListener() {} };",
    "globalThis.document = minDoc; globalThis.window = { document: minDoc };",
    "new Function('require', 'module', 'exports', distCode)(sandboxRequire, evalMod, evalMod.exports);",
    "delete globalThis.window; delete globalThis.document;",
    "const cleanups = [];",
    "let capturedToken = null; let capturedImpl = null;",
    "inMain = true;",
    "evalMod.exports.default.main({",
    "  id: 'hivemind-substrate',",
    "  onCleanup(fn) { cleanups.push(fn); },",
    "  provide(token, impl) { capturedToken = token; capturedImpl = impl; return { changed() {}, emit() {}, dispose() {} }; },",
    "});",
    "const rawStart = await capturedImpl.startDaemon(undefined, { window: 1, signal: AbortSignal.timeout(12000) });",
    "const startSchema = capturedToken.spec.methods.startDaemon.output;",
    "const startRes = effectMod.Schema.decodeUnknownSync(startSchema)(effectMod.Schema.encodeUnknownSync(startSchema)(rawStart));",
    "let health = null;",
    "if (startRes.ok && startRes.port) {",
    "  const r = await fetch(`http://127.0.0.1:${startRes.port}/health`);",
    "  health = { status: r.status, body: await r.json() };",
    "}",
    "while (cleanups.length > 0) { const fn = cleanups.pop(); await fn(); }",
    "process.stdout.write(JSON.stringify({ noResolve: !('resolve' in sandboxRequire), nodeRuntime: typeof process.versions.bun === 'undefined', ipcId: capturedToken?.id ?? null, startRes, health }) + '\\n');",
  ].join("\n")
}

async function runDriveASchemaCheck(
  repoRoot: string,
  sandbox: Awaited<ReturnType<typeof evaluateGuiBundleIn3ArgSandbox>>,
  secretsToRedact: string[],
): Promise<{ readonly check: CheckResult; readonly schemaTmpRemoved: boolean }> {
  const t0 = performance.now()
  const tmpDir = realpathSync(mkdtempSync(path.join(tmpdir(), "hm-verify-a-schema-")))
  const schemaHome = path.join(tmpDir, "schema-home")
  const stoppedHmHome = path.join(tmpDir, "stopped-hm-home")
  const liveHmHome = path.join(tmpDir, "live-hm-home")
  const sampleRepo = path.join(tmpDir, "sample-repo")
  const savedEnv: Record<string, string | undefined> = {
    HOME: process.env.HOME,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    XDG_DATA_HOME: process.env.XDG_DATA_HOME,
    XDG_CACHE_HOME: process.env.XDG_CACHE_HOME,
    HIVEMIND_HOME: process.env.HIVEMIND_HOME,
    HIVEMIND_NO_AUTOSTART: process.env.HIVEMIND_NO_AUTOSTART,
    HIVEMIND_OFFLINE: process.env.HIVEMIND_OFFLINE,
    HIVEMIND_BIN: process.env.HIVEMIND_BIN,
  }
  let liveDaemon: ControlPlaneDaemonHandle | null = null
  const stoppedCtx = createSchemaValidatingMainContext(sandbox.effectMod)
  const liveCtx = createSchemaValidatingMainContext(sandbox.effectMod)

  let check: CheckResult
  try {
    mkdirSync(path.join(schemaHome, ".config", "opencode"), { recursive: true })
    mkdirSync(path.join(schemaHome, ".bun", "bin"), { recursive: true })
    mkdirSync(stoppedHmHome, { recursive: true })
    mkdirSync(liveHmHome, { recursive: true })
    symlinkSync(realpathSync(process.execPath), path.join(schemaHome, ".bun", "bin", "bun"))
    writeFileSync(
      path.join(schemaHome, ".config", "opencode", "opencode.jsonc"),
      `// Isolated Drive A schema test config\n{\n  "plugins": [${JSON.stringify(repoRoot)}],\n}\n`,
      "utf8",
    )
    createTempGitRepo(
      repoRoot,
      sampleRepo,
      {
        "package.json": JSON.stringify({ name: "drive-a-schema-sample", version: "1.0.0" }, null, 2) + "\n",
        "src/index.ts": "export const driveA = true\n",
      },
      "feat: seed drive-a schema sample repo",
    )

    process.env.HOME = schemaHome
    process.env.XDG_CONFIG_HOME = path.join(schemaHome, ".config")
    process.env.XDG_DATA_HOME = path.join(schemaHome, ".local", "share")
    process.env.XDG_CACHE_HOME = path.join(schemaHome, ".cache")
    process.env.HIVEMIND_NO_AUTOSTART = "1"
    process.env.HIVEMIND_OFFLINE = "1"
    delete process.env.HIVEMIND_BIN
    sandbox.setInMain(true)

    // 1. Stopped isolated $TMP_HOME/.hivemind
    process.env.HIVEMIND_HOME = stoppedHmHome
    sandbox.exports.default!.main!(stoppedCtx.ctx)
    const stoppedToken = stoppedCtx.getToken()
    const methodNames = Object.keys(stoppedToken?.spec.methods ?? {}).sort()
    const idOk = stoppedToken?.id === EXPECTED_DAEMON_IPC_ID
    const methodsOk = JSON.stringify(methodNames) === JSON.stringify([...EXPECTED_DAEMON_IPC_METHODS])

    const stoppedState = stoppedCtx.readState(1) as { status: string }
    const stoppedHub = await stoppedCtx.invoke<{ ok: boolean; daemonStatus: string; projects: unknown[] }>("getHub", {
      directory: sampleRepo,
      openDirectories: [sampleRepo],
    })
    const stoppedTraj = await stoppedCtx.invoke<{ ok: boolean; daemonStatus: string; state: string }>(
      "getSessionTrajectory",
      { sessionId: "unobserved-blank", directory: sampleRepo },
    )
    const stoppedRecent = await stoppedCtx.invoke<{ daemonStatus: string; sessions: unknown[] }>(
      "getRecentHumanSessions",
      { limit: 5 },
    )
    const stoppedSetup = await stoppedCtx.invoke<{ daemonStatus: string; installed_harnesses: unknown[] }>(
      "getSetupReadiness",
      { directory: sampleRepo },
    )
    const stoppedDiag = await stoppedCtx.invoke<{ ok: boolean; total_objects: number }>("getEcosystemDiagnostics", {})
    await stoppedCtx.disposeAll()

    const stoppedOk =
      stoppedState.status === "stopped" &&
      stoppedHub.ok === false &&
      stoppedHub.daemonStatus === "stopped" &&
      stoppedTraj.daemonStatus === "stopped" &&
      stoppedRecent.daemonStatus === "stopped" &&
      stoppedSetup.daemonStatus === "stopped" &&
      stoppedDiag.ok === true &&
      stoppedDiag.total_objects === 25

    // 2. Live isolated $TMP_HOME/.hivemind daemon
    liveDaemon = await startControlPlaneDaemon({
      homeDir: liveHmHome,
      host: "127.0.0.1",
      port: 0,
      opencodeDbPath: path.join(tmpDir, "missing-opencode.db"),
      geminiDirs: [],
      stewardAccountsDir: path.join(tmpDir, "empty-steward"),
      t3DbPath: path.join(tmpDir, "missing-t3.sqlite"),
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
      installSignalHandlers: false,
    })
    secretsToRedact.push(liveDaemon.token)

    process.env.HIVEMIND_HOME = liveHmHome
    sandbox.exports.default!.main!(liveCtx.ctx)
    const readyWait = await waitForCondition(
      () => (liveCtx.readState(1) as { status?: string }).status === "running",
      3_000,
    )
    const initRes = await fetch(`${liveDaemon.baseUrl}/api/projects/bootstrap/init`, {
      method: "POST",
      headers: { Authorization: `Bearer ${liveDaemon.token}`, "content-type": "application/json" },
      body: JSON.stringify({ repo_path: sampleRepo }),
    })
    const initJson = (await initRes.json()) as { ok?: boolean; project_id?: string }
    const projectId = String(initJson.project_id ?? "")
    const eventWait = await waitForCondition(() => liveCtx.hubUpdatedEvents.length >= 1, 3_000)

    const liveState = liveCtx.readState(1) as { status: string; daemonPort: number | null }
    const liveStart = await liveCtx.invoke<{
      ok: boolean
      status: string
      port: number | null
      pid: number | null
    }>("startDaemon", undefined)
    const liveHub = await liveCtx.invoke<{ ok: boolean; daemonStatus: string; projects: unknown[] }>("getHub", {
      projectId,
      directory: sampleRepo,
    })
    const liveTraj = await liveCtx.invoke<{ ok: boolean; daemonStatus: string; state: string }>(
      "getSessionTrajectory",
      { projectId, sessionId: "unobserved-blank", directory: sampleRepo },
    )
    const liveRecent = await liveCtx.invoke<{ ok: boolean; daemonStatus: string; sessions: unknown[] }>(
      "getRecentHumanSessions",
      { limit: 5 },
    )
    const liveSetup = await liveCtx.invoke<{ ok: boolean; daemonStatus: string }>("getSetupReadiness", {
      projectId,
      directory: sampleRepo,
    })
    const liveDiag = await liveCtx.invoke<{ ok: boolean; total_objects: number }>("getEcosystemDiagnostics", {
      projectId,
    })
    await liveCtx.disposeAll()

    const liveOk =
      readyWait.matched &&
      initRes.status === 200 &&
      projectId.startsWith("prj_") &&
      eventWait.matched &&
      liveState.status === "running" &&
      liveState.daemonPort === liveDaemon.port &&
      liveStart.ok === true &&
      liveStart.status === "running" &&
      liveStart.port === liveDaemon.port &&
      liveStart.pid === liveDaemon.pid &&
      liveHub.ok === true &&
      liveHub.daemonStatus === "running" &&
      liveHub.projects.length >= 1 &&
      liveTraj.ok === true &&
      liveTraj.state === "blank" &&
      liveRecent.ok === true &&
      liveRecent.daemonStatus === "running" &&
      liveSetup.ok === true &&
      liveSetup.daemonStatus === "running" &&
      liveDiag.ok === true &&
      liveDiag.total_objects === 25

    const totalRoundTrips = stoppedCtx.getSchemaRoundTrips() + liveCtx.getSchemaRoundTrips()
    const passed = sandbox.noResolveOnRequire && idOk && methodsOk && stoppedOk && liveOk
    check = {
      proves: "driveA.gui_3arg_main_effect_schema",
      status: passed ? "pass" : "fail",
      expected:
        '3-arg sandbox (no require.resolve) + HIVEMIND_NO_AUTOSTART=1 provides "hivemind-substrate.daemon.v2" (13 methods) passing Effect 4 Schema encode/decode across stopped & live daemons (incl. startDaemon & 25-object diagnostics) + hubUpdated SSE',
      actual: `noResolve=${sandbox.noResolveOnRequire}, id=${stoppedToken?.id}, methods=${methodNames.length}, stoppedOk=${stoppedOk}, liveOk=${liveOk}, hubUpdatedEvents=${liveCtx.hubUpdatedEvents.length}, roundTrips=${totalRoundTrips}`,
      elapsed_ms: Math.round((performance.now() - t0) * 100) / 100,
      details: {
        ipc_id: stoppedToken?.id ?? null,
        method_count: methodNames.length,
        hub_updated_events: liveCtx.hubUpdatedEvents.length,
        schema_round_trips: totalRoundTrips,
      },
    }
  } catch (err) {
    check = {
      proves: "driveA.gui_3arg_main_effect_schema",
      status: "fail",
      expected: "3-arg sandbox main(ctx) Effect 4 Schema validation passes on stopped and live isolated daemons",
      actual: `error: ${err instanceof Error ? err.message : String(err)}`,
      elapsed_ms: Math.round((performance.now() - t0) * 100) / 100,
    }
  } finally {
    try {
      sandbox.setInMain(false)
    } catch {
      // intentional: isolate teardown step
    }
    try {
      await stoppedCtx.disposeAll()
    } catch {
      // intentional: isolate teardown step
    }
    try {
      await liveCtx.disposeAll()
    } catch {
      // intentional: isolate teardown step
    }
    try {
      collectDaemonTokenSecret(stoppedHmHome, secretsToRedact)
      collectDaemonTokenSecret(liveHmHome, secretsToRedact)
    } catch {
      // intentional: best-effort token harvest before teardown
    }
    try {
      if (liveDaemon) await liveDaemon.stop()
    } catch {
      // intentional: isolate daemon stop error so env restore and rmSync always execute
    }
    const lingeringPids = new Set<number>()
    try {
      for (const pid of readDaemonPidsSafe(stoppedHmHome)) lingeringPids.add(pid)
      for (const pid of readDaemonPidsSafe(liveHmHome)) lingeringPids.add(pid)
    } catch {
      // intentional: best-effort PID check
    }
    for (const pid of lingeringPids) {
      try {
        await stopOwnedPidIfAlive(pid, tmpDir)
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
      rmSync(tmpDir, { recursive: true, force: true })
    } catch {
      // intentional: temp removal check reported below
    }
  }
  return { check, schemaTmpRemoved: !existsSync(tmpDir) }
}

async function runDriveAStrippedPathLaunch(
  repoRoot: string,
  secretsToRedact: string[],
): Promise<{
  readonly check: CheckResult
  readonly tmpRemoved: boolean
}> {
  const t0 = performance.now()
  const tmpRoot = realpathSync(mkdtempSync(path.join(tmpdir(), "hm-verify-a-launch-")))
  const buildsRoot = path.join(tmpRoot, "builds")
  const cleanHome = path.join(tmpRoot, "clean-home")
  const cleanHmHome = path.join(cleanHome, ".hivemind")
  const cleanBunDir = path.join(cleanHome, ".bun", "bin")
  const cleanBunShim = path.join(cleanBunDir, "bun")
  const shimMarker = path.join(tmpRoot, "bun-shim-invoked.txt")
  const ocConfigDir = path.join(cleanHome, ".config", "opencode")
  const ocConfigPath = path.join(ocConfigDir, "opencode.jsonc")
  const ownedPids = new Set<number>()
  let snapPath = ""

  const strippedEnv: Record<string, string | undefined> = {
    HOME: cleanHome,
    XDG_CONFIG_HOME: path.join(cleanHome, ".config"),
    XDG_DATA_HOME: path.join(cleanHome, ".local", "share"),
    XDG_CACHE_HOME: path.join(cleanHome, ".cache"),
    HIVEMIND_HOME: cleanHmHome,
    HIVEMIND_OFFLINE: "1",
    PATH: STRIPPED_GUI_PATH,
  }

  let check: CheckResult
  try {
    mkdirSync(buildsRoot, { recursive: true })
    mkdirSync(cleanBunDir, { recursive: true })
    mkdirSync(ocConfigDir, { recursive: true })

    const buildRes = await runAsync(
      ["node", path.join(repoRoot, "scripts/local-build.mjs"), "build", "--checkout", repoRoot, "--root", buildsRoot],
      { repoRoot },
    )
    if (buildRes.exitCode !== 0) {
      throw new Error(`local-build.mjs build failed (exit=${buildRes.exitCode}): ${buildRes.stderr.trim()}`)
    }
    const buildJson = JSON.parse(buildRes.stdout) as { path?: string; digest?: string }
    snapPath = String(buildJson.path ?? "")
    if (!snapPath || !existsSync(path.join(snapPath, "dist/gui-experimental.cjs"))) {
      throw new Error(`staged snapshot missing dist/gui-experimental.cjs at ${snapPath}`)
    }

    writeFileSync(
      ocConfigPath,
      `// Drive A stripped-PATH isolated snapshot config\n{\n  "plugins": [${JSON.stringify(snapPath)}],\n}\n`,
      "utf8",
    )
    const realBun = realpathSync(process.execPath)
    writeFileSync(
      cleanBunShim,
      `#!/bin/sh\nprintf 'hit\\n' >> ${JSON.stringify(shimMarker)}\nexec ${JSON.stringify(realBun)} "$@"\n`,
      "utf8",
    )
    chmodSync(cleanBunShim, 0o755)

    const sdkPath = path.join(tmpRoot, "gui-sdk.cjs")
    writeFileSync(sdkPath, await buildGuiSdkCjs(repoRoot), "utf8")
    const probeScriptPath = path.join(tmpRoot, "launch-probe.mjs")
    writeFileSync(probeScriptPath, buildStrippedPathNodeProbeScript(), "utf8")

    for (const pid of readDaemonPidsSafe(cleanHmHome)) ownedPids.add(pid)
    const nodeBin = Bun.which("node") ?? "node"
    const probeRes = await runAsync([nodeBin, probeScriptPath, repoRoot, snapPath, sdkPath], {
      cwd: tmpRoot,
      env: strippedEnv,
      repoRoot,
    })
    for (const pid of readDaemonPidsSafe(cleanHmHome)) ownedPids.add(pid)
    collectDaemonTokenSecret(cleanHmHome, secretsToRedact)
    if (probeRes.exitCode !== 0) {
      throw new Error(`stripped-PATH node probe failed (exit=${probeRes.exitCode}): ${probeRes.stderr.trim()}`)
    }
    const probeOut = JSON.parse(probeRes.stdout.trim()) as {
      noResolve?: boolean
      nodeRuntime?: boolean
      ipcId?: string | null
      startRes?: { ok?: boolean; status?: string; pid?: number | null; port?: number | null; error?: string | null }
      health?: { status?: number; body?: { ok?: boolean; pid?: number; api_version?: number; capabilities?: string[] } } | null
    }
    const startedPid = Number(probeOut.startRes?.pid ?? 0)
    if (startedPid > 0) ownedPids.add(startedPid)
    for (const pid of readDaemonPidsSafe(cleanHmHome)) ownedPids.add(pid)

    const psRes = startedPid > 0 ? readProcessArgs(startedPid) : { ok: false, args: "" }
    const psArgs = psRes.ok ? psRes.args : ""
    const snapReal = realpathSync(snapPath)
    const ranFromSnapshot = psArgs.includes(snapPath) || psArgs.includes(snapReal)
    const shimInvoked = existsSync(shimMarker)

    const statusRes = await runAsync(
      [cleanBunShim, "run", path.join(snapPath, "bin/hivemind.mjs"), "daemon", "status", "--home", cleanHmHome, "--json"],
      { cwd: tmpRoot, env: strippedEnv, repoRoot },
    )
    let statusJson: { ok?: boolean; running?: boolean; pid?: number; api_version?: number } = {}
    try {
      statusJson = JSON.parse(statusRes.stdout) as typeof statusJson
    } catch {
      // handled in assertion below
    }

    const healthBody = probeOut.health?.body
    const passed =
      probeOut.noResolve === true &&
      probeOut.nodeRuntime === true &&
      probeOut.ipcId === EXPECTED_DAEMON_IPC_ID &&
      probeOut.startRes?.ok === true &&
      probeOut.startRes?.status === "running" &&
      startedPid > 0 &&
      probeOut.health?.status === 200 &&
      healthBody?.ok === true &&
      healthBody?.api_version === 2 &&
      Array.isArray(healthBody?.capabilities) &&
      healthBody.capabilities.length > 0 &&
      shimInvoked &&
      ranFromSnapshot &&
      statusRes.exitCode === 0 &&
      statusJson.ok === true &&
      statusJson.running === true &&
      statusJson.pid === startedPid

    check = {
      proves: "driveA.stripped_path_snapshot_launch",
      status: passed ? "pass" : "fail",
      expected:
        "3-arg sandboxed def.main(ctx) under stripped PATH launches isolated snapshot api_version=2 daemon via trusted ~/.bun/bin/bun shim and snapshot CLI daemon status succeeds",
      actual: `nodeRuntime=${probeOut.nodeRuntime}, ipcId=${probeOut.ipcId}, startOk=${probeOut.startRes?.ok}(pid=${startedPid}), healthApi=${healthBody?.api_version}(caps=${healthBody?.capabilities?.length ?? 0}), shimHit=${shimInvoked}, fromSnap=${ranFromSnapshot}, cliStatus=${statusRes.exitCode}(running=${statusJson.running})`,
      elapsed_ms: Math.round((performance.now() - t0) * 100) / 100,
      details: {
        snapshot_digest: buildJson.digest ?? null,
        shim_invoked: shimInvoked,
        ran_from_snapshot: ranFromSnapshot,
        api_version: healthBody?.api_version ?? null,
      },
    }
  } catch (err) {
    check = {
      proves: "driveA.stripped_path_snapshot_launch",
      status: "fail",
      expected: "Isolated snapshot launch succeeds under stripped macOS GUI PATH",
      actual: `error: ${err instanceof Error ? err.message : String(err)}`,
      elapsed_ms: Math.round((performance.now() - t0) * 100) / 100,
    }
  } finally {
    try {
      collectDaemonTokenSecret(cleanHmHome, secretsToRedact)
    } catch {
      // intentional: best-effort token harvest before teardown
    }
    try {
      for (const pid of readDaemonPidsSafe(cleanHmHome)) ownedPids.add(pid)
    } catch {
      // intentional: best-effort PID discovery before stop
    }
    if (snapPath && existsSync(cleanBunShim) && existsSync(path.join(snapPath, "bin/hivemind.mjs"))) {
      try {
        await runAsync(
          [cleanBunShim, "run", path.join(snapPath, "bin/hivemind.mjs"), "daemon", "stop", "--home", cleanHmHome, "--json"],
          { cwd: tmpRoot, env: strippedEnv, repoRoot },
        )
      } catch {
        // intentional: fallback PID termination follows immediately
      }
    }
    for (const pid of ownedPids) {
      try {
        await stopOwnedPidIfAlive(pid, tmpRoot)
      } catch {
        // intentional: isolate per-PID cleanup error
      }
    }
    try {
      rmSync(tmpRoot, { recursive: true, force: true })
    } catch {
      // intentional: temp removal check reported below
    }
  }

  return { check, tmpRemoved: !existsSync(tmpRoot) }
}

export async function runDriveADist(repoRoot: string): Promise<{ report: EvidenceReport; exitCode: number }> {
  const checks: CheckResult[] = []
  const secretsToRedact: string[] = []
  const distPath = path.join(repoRoot, "dist/gui-experimental.cjs")
  let schemaTmpRemoved = true
  let strippedTmpRemoved = true

  const t0 = performance.now()
  if (!existsSync(distPath)) {
    assertCheck(
      checks,
      "driveA.gui_zero_executable_leaks",
      "dist/gui-experimental.cjs exists with 0 leaks",
      "dist/gui-experimental.cjs missing",
      false,
      performance.now() - t0,
    )
    for (const key of [
      "driveA.gui_3arg_window_sandbox",
      "driveA.gui_3arg_main_effect_schema",
      "driveA.stripped_path_snapshot_launch",
    ]) {
      checks.push({
        proves: key,
        status: "blocked",
        expected: "dist/gui-experimental.cjs built before Drive A verification",
        actual: "BLOCKED: dist/gui-experimental.cjs missing",
        elapsed_ms: 0,
      })
    }
  } else {
    const distCode = readFileSync(distPath, "utf8")
    const executableCode = distCode
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("//"))
      .join("\n")
    const hasVarDirname = distCode.includes("var __dirname =")
    const hasExecDirname = executableCode.includes("__dirname")
    const hasLauncherJson = distCode.includes("launcher.json")
    const hasRepoRootLeak = distCode.includes(repoRoot)
    const hasUsersPathLeak = /\/Users\/[^\s"'`)]+/.test(distCode)
    const hasHomePathLeak = /\/home\/[^\s"'`)]+/.test(distCode)
    assertCheck(
      checks,
      "driveA.gui_zero_executable_leaks",
      "0 var __dirname =, 0 executable __dirname, 0 launcher.json, 0 REPO_ROOT or /Users/... or /home/... path leaks anywhere in dist/gui-experimental.cjs",
      `varDirname=${hasVarDirname}, execDirname=${hasExecDirname}, launcherJson=${hasLauncherJson}, repoRootLeak=${hasRepoRootLeak}, usersPath=${hasUsersPathLeak}, homePath=${hasHomePathLeak}`,
      !hasVarDirname && !hasExecDirname && !hasLauncherJson && !hasRepoRootLeak && !hasUsersPathLeak && !hasHomePathLeak,
      performance.now() - t0,
      { bundle_bytes: Buffer.byteLength(distCode, "utf8") },
    )

    const t1 = performance.now()
    const sandbox = await evaluateGuiBundleIn3ArgSandbox(repoRoot, distPath)
    const topLevelClean = sandbox.topLevelRequires.every((id) => !id.startsWith("node:") && id !== "electron")
    const exportsOk =
      sandbox.ok &&
      sandbox.noResolveOnRequire &&
      topLevelClean &&
      typeof sandbox.exports.default?.setup === "function" &&
      typeof sandbox.exports.default?.main === "function"
    assertCheck(
      checks,
      "driveA.gui_3arg_window_sandbox",
      "3-arg new Function (plain arrow require, no .resolve) loads with host-allowed GUI modules only and exposes default.setup & default.main",
      sandbox.error ??
        `noResolve=${sandbox.noResolveOnRequire}, topLevelClean=${topLevelClean}, setup=${typeof sandbox.exports.default?.setup}, main=${typeof sandbox.exports.default?.main}`,
      exportsOk,
      performance.now() - t1,
    )

    if (exportsOk) {
      const schemaOutcome = await runDriveASchemaCheck(repoRoot, sandbox, secretsToRedact)
      schemaTmpRemoved = schemaOutcome.schemaTmpRemoved
      checks.push(schemaOutcome.check)
    } else {
      checks.push({
        proves: "driveA.gui_3arg_main_effect_schema",
        status: "blocked",
        expected: "3-arg sandbox main(ctx) Effect 4 Schema check",
        actual: "BLOCKED: prerequisite driveA.gui_3arg_window_sandbox failed",
        elapsed_ms: 0,
      })
    }

    const strippedOutcome = await runDriveAStrippedPathLaunch(repoRoot, secretsToRedact)
    strippedTmpRemoved = strippedOutcome.tmpRemoved
    checks.push(strippedOutcome.check)
  }

  const allPass = checks.every((c) => c.status === "pass")
  const rawReport: EvidenceReport = {
    drive: "a-dist",
    ok: allPass,
    status: allPass ? "pass" : "fail",
    timestamp_utc: new Date().toISOString(),
    revision: collectRevision(repoRoot),
    test_doubles: [
      "Minimal window/document stub for 3-arg CJS top-level sandbox evaluation",
      "Isolated /tmp/hm-verify-a-* snapshot, opencode.jsonc, and ~/.bun/bin/bun shim for stripped-PATH Electron-equivalent Node launch",
    ],
    limitations: [
      "Proves bundle hygiene, 3-arg Electron main(ctx) Effect 4 Schema round-trip, and stripped-PATH snapshot launch; does not replace live Electron OpenCode Desktop visual rendering (J5 UAT).",
    ],
    checks,
    cleanup: { tmp_roots_removed: schemaTmpRemoved && strippedTmpRemoved },
  }
  return { report: redactReport(rawReport, secretsToRedact) as EvidenceReport, exitCode: allPass ? 0 : 1 }
}
