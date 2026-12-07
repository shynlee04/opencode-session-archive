// Audited 3-arg Electron sandbox, Effect 4 Schema validator, and owned-PID cleanup helpers
// shared by Drive A (`--drive a-dist`), Drive B (`--drive b`), and Drive D (`--drive d`).
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { pathToFileURL } from "node:url"
import type { MainContext } from "@opencode/plugin/gui/main"
import * as effectMod from "effect"
import { createDaemonMainBridge } from "../../../../src/surfaces/gui-bridge.ts"
import {
  collectDaemonTokenSecret,
  createTempGitRepo,
  runAsync,
  type CheckResult,
} from "./verify-fixtures.ts"

export const EXPECTED_DAEMON_IPC_ID = "hivemind-substrate.daemon.v2"
export const HIVEMIND_DAEMON_PS_RE = /hivemind|src\/daemon\/index\.ts|src\/cli\/index\.ts/i

export const EXPECTED_DAEMON_IPC_METHODS = [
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
] as const

export interface SandboxIpcToken {
  readonly id: string
  readonly spec: {
    readonly state?: unknown
    readonly methods: Readonly<Record<string, { readonly input?: unknown; readonly output?: unknown }>>
    readonly events?: Readonly<Record<string, unknown>>
  }
}

export interface SandboxBridgeImpl {
  state(window: number): unknown
  readonly [method: string]: unknown
}

export interface GuiBundleExports {
  readonly default?: {
    readonly setup?: (ctx: unknown) => unknown
    readonly main?: (ctx: unknown) => unknown
  }
}

export interface SandboxEvaluationResult {
  readonly ok: boolean
  readonly error: string | null
  readonly noResolveOnRequire: boolean
  readonly topLevelRequires: readonly string[]
  readonly lazyNodeRequires: readonly string[]
  readonly exports: GuiBundleExports
  readonly effectMod: typeof import("effect")
  readonly setInMain: (value: boolean) => void
}

export interface SchemaValidatedMainContext {
  readonly ctx: {
    readonly id: string
    onCleanup(fn: () => unknown): void
    provide(token: SandboxIpcToken, impl: SandboxBridgeImpl): {
      changed(): void
      emit(name: string, data: unknown): void
      dispose(): void
    }
  }
  readonly cleanups: Array<() => unknown>
  readonly stateChanges: unknown[]
  readonly hubUpdatedEvents: unknown[]
  readonly getSchemaRoundTrips: () => number
  readonly getToken: () => SandboxIpcToken | null
  readonly getImpl: () => SandboxBridgeImpl | null
  readonly readState: (window?: number) => unknown
  readonly invoke: <T>(methodName: string, rawInput: unknown, signal?: AbortSignal) => Promise<T>
  readonly disposeAll: () => Promise<void>
}

let cachedGuiSdkCode: string | null = null

export async function buildGuiSdkCjs(repoRoot: string): Promise<string> {
  if (cachedGuiSdkCode !== null) return cachedGuiSdkCode
  const sdkBuild = await Bun.build({
    entrypoints: [path.join(repoRoot, "node_modules/@opencode/plugin/dist/gui/index.js")],
    target: "browser",
    format: "cjs",
    external: ["effect", "solid-js", "solid-js/store"],
  })
  if (!sdkBuild.success || !sdkBuild.outputs[0]) {
    throw new Error("Failed to bundle @opencode/plugin/dist/gui/index.js for 3-arg sandbox evaluation")
  }
  cachedGuiSdkCode = await sdkBuild.outputs[0].text()
  return cachedGuiSdkCode
}

export function roundTripEffectSchema<T>(
  effectMod: typeof import("effect"),
  schema: unknown,
  value: unknown,
): T {
  const enc = schema as Parameters<typeof effectMod.Schema.encodeUnknownSync>[0]
  const dec = schema as Parameters<typeof effectMod.Schema.decodeUnknownSync>[0]
  const encoded = effectMod.Schema.encodeUnknownSync(enc)(value)
  return effectMod.Schema.decodeUnknownSync(dec)(encoded) as T
}

function loadCjsFile(filePath: string, reqFn: (id: string) => unknown): Record<string, unknown> {
  const m = { exports: {} as Record<string, unknown> }
  new Function("require", "module", "exports", readFileSync(filePath, "utf8"))(reqFn, m, m.exports)
  return m.exports
}

export async function evaluateGuiBundleIn3ArgSandbox(
  repoRoot: string,
  distPath: string,
): Promise<SandboxEvaluationResult> {
  const distCode = readFileSync(distPath, "utf8")
  const guiModulesUrl = pathToFileURL(path.join(repoRoot, "node_modules/@opencode/plugin/dist/gui/modules.js")).href
  const guiModuleLists = (await import(guiModulesUrl)) as {
    readonly pluginSharedModules: readonly string[]
    readonly pluginWindowModules: readonly string[]
  }
  const allowed = new Set<string>([...guiModuleLists.pluginSharedModules, ...guiModuleLists.pluginWindowModules])

  const solidCjs = loadCjsFile(path.join(repoRoot, "node_modules/solid-js/dist/solid.cjs"), () => ({}))
  const solidStoreCjs = loadCjsFile(path.join(repoRoot, "node_modules/solid-js/store/dist/store.cjs"), (id) => {
    if (id === "solid-js") return solidCjs
    throw new Error(`unexpected solid-js/store require(${id})`)
  })
  const solidWebCjs = loadCjsFile(path.join(repoRoot, "node_modules/solid-js/web/dist/web.cjs"), (id) => {
    if (id === "solid-js") return solidCjs
    throw new Error(`unexpected solid-js/web require(${id})`)
  })
  const effectMod = await import("effect")
  const sdkCode = await buildGuiSdkCjs(repoRoot)
  const sdkMod = { exports: {} as Record<string, unknown> }
  new Function("require", "module", "exports", sdkCode)(
    (id: string) => {
      if (id === "solid-js") return solidCjs
      if (id === "solid-js/store") return solidStoreCjs
      if (id === "effect") return effectMod
      throw new Error(`unexpected @opencode/plugin/gui require(${id})`)
    },
    sdkMod,
    sdkMod.exports,
  )

  const sandboxModules: Record<string, unknown> = {
    effect: effectMod,
    "solid-js": solidCjs,
    "solid-js/web": solidWebCjs,
    "solid-js/store": solidStoreCjs,
    "@opencode/plugin/gui": sdkMod.exports,
    "@opencode/plugin/gui/main": sdkMod.exports,
  }

  const nodeRequire = createRequire(import.meta.url)
  let inMain = false
  const topLevelRequires: string[] = []
  const lazyNodeRequires: string[] = []

  // Plain arrow function: NO .resolve, NO __dirname (mirrors OpenCode v2.4.5 Electron sandbox)
  const sandboxRequire = (id: string): unknown => {
    if (!inMain) topLevelRequires.push(id)
    if (id in sandboxModules) return sandboxModules[id]
    if (allowed.has(id)) return {}
    if (inMain && id.startsWith("node:")) {
      lazyNodeRequires.push(id)
      return nodeRequire(id)
    }
    throw new Error(`forbidden require("${id}") in 3-arg sandbox (inMain=${inMain})`)
  }
  const noResolveOnRequire = !("resolve" in sandboxRequire)

  const evalMod = { exports: {} as GuiBundleExports }
  const prevWindow = Object.getOwnPropertyDescriptor(globalThis, "window")
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, "document")
  const minimalDoc = { addEventListener() {}, removeEventListener() {} }
  Object.defineProperty(globalThis, "document", { value: minimalDoc, configurable: true, writable: true })
  Object.defineProperty(globalThis, "window", { value: { document: minimalDoc }, configurable: true, writable: true })

  let sandboxError: string | null = null
  try {
    new Function("require", "module", "exports", distCode)(sandboxRequire, evalMod, evalMod.exports)
  } catch (err) {
    sandboxError = err instanceof Error ? err.message : String(err)
  } finally {
    if (prevWindow) Object.defineProperty(globalThis, "window", prevWindow)
    else Reflect.deleteProperty(globalThis, "window")
    if (prevDoc) Object.defineProperty(globalThis, "document", prevDoc)
    else Reflect.deleteProperty(globalThis, "document")
  }

  return {
    ok: sandboxError === null,
    error: sandboxError,
    noResolveOnRequire,
    topLevelRequires,
    lazyNodeRequires,
    exports: evalMod.exports,
    effectMod,
    setInMain: (value: boolean) => {
      inMain = value
    },
  }
}

export function createSchemaValidatingMainContext(
  effectMod: typeof import("effect"),
): SchemaValidatedMainContext {
  const cleanups: Array<() => unknown> = []
  const stateChanges: unknown[] = []
  const hubUpdatedEvents: unknown[] = []
  let capturedToken: SandboxIpcToken | null = null
  let capturedImpl: SandboxBridgeImpl | null = null
  let schemaRoundTrips = 0
  let disposed = false

  const readState = (window = 1): unknown => {
    if (!capturedToken || !capturedImpl) {
      throw new Error("MainContext.provide() was not called")
    }
    if (!capturedToken.spec.state) {
      throw new Error(`IPC token "${capturedToken.id}" is missing spec.state Effect Schema`)
    }
    const raw = capturedImpl.state(window)
    const validated = roundTripEffectSchema(effectMod, capturedToken.spec.state, raw)
    schemaRoundTrips += 1
    return validated
  }

  const invoke = async <T>(methodName: string, rawInput: unknown, signal?: AbortSignal): Promise<T> => {
    if (!capturedToken || !capturedImpl) {
      throw new Error("MainContext.provide() was not called")
    }
    const methodSpec = capturedToken.spec.methods[methodName]
    if (!methodSpec) throw new Error(`Unknown IPC method "${methodName}"`)
    if (!methodSpec.output) {
      throw new Error(`IPC method "${methodName}" is missing spec.output Effect Schema`)
    }
    const fn = capturedImpl[methodName]
    if (typeof fn !== "function") throw new Error(`Missing IPC method handler "${methodName}"`)
    const validIn = methodSpec.input ? roundTripEffectSchema(effectMod, methodSpec.input, rawInput) : undefined
    if (methodSpec.input) schemaRoundTrips += 1
    const rawOut = await (fn as (input: unknown, caller: { window: number; signal: AbortSignal }) => Promise<unknown>)(
      validIn,
      { window: 1, signal: signal ?? new AbortController().signal },
    )
    const validOut = roundTripEffectSchema(effectMod, methodSpec.output, rawOut)
    schemaRoundTrips += 1
    return validOut as T
  }

  const ctx = {
    id: "hivemind-substrate",
    onCleanup(fn: () => unknown) {
      cleanups.push(fn)
    },
    provide(token: SandboxIpcToken, impl: SandboxBridgeImpl) {
      capturedToken = token
      capturedImpl = impl
      return {
        changed() {
          if (!disposed) {
            stateChanges.push(readState(1))
          }
        },
        emit(name: string, data: unknown) {
          if (!disposed) {
            const evSchema = token.spec.events?.[name]
            if (!evSchema) {
              throw new Error(`IPC event "${name}" is missing spec.events Effect Schema`)
            }
            const validated = roundTripEffectSchema(effectMod, evSchema, data)
            schemaRoundTrips += 1
            if (name === "hubUpdated") hubUpdatedEvents.push(validated)
          }
        },
        dispose() {
          disposed = true
        },
      }
    },
  }

  return {
    ctx,
    cleanups,
    stateChanges,
    hubUpdatedEvents,
    getSchemaRoundTrips: () => schemaRoundTrips,
    getToken: () => capturedToken,
    getImpl: () => capturedImpl,
    readState,
    invoke,
    disposeAll: async () => {
      disposed = true
      while (cleanups.length > 0) {
        const fn = cleanups.pop()
        if (!fn) continue
        try {
          await fn()
        } catch {
          // intentional: isolate individual cleanup errors so all remaining cleanups run
        }
      }
    },
  }
}

export function readProcessArgs(pid: number): { readonly ok: boolean; readonly args: string } {
  if (!Number.isInteger(pid) || pid <= 0) return { ok: false, args: "" }
  const psBin = existsSync("/bin/ps") ? "/bin/ps" : existsSync("/usr/bin/ps") ? "/usr/bin/ps" : null
  if (!psBin) return { ok: false, args: "" }
  try {
    const proc = Bun.spawnSync([psBin, "-ww", "-p", String(pid), "-o", "args="], {
      stdout: "pipe",
      stderr: "pipe",
    })
    if (proc.exitCode !== 0) return { ok: false, args: "" }
    const args = proc.stdout.toString("utf8").trim()
    return { ok: args.length > 0, args }
  } catch {
    return { ok: false, args: "" }
  }
}

export function readDaemonPidsSafe(hmHome: string): number[] {
  const pids = new Set<number>()
  const descPath = path.join(hmHome, "daemon.json")
  if (existsSync(descPath)) {
    try {
      const parsed = JSON.parse(readFileSync(descPath, "utf8")) as { pid?: unknown }
      if (typeof parsed.pid === "number" && Number.isInteger(parsed.pid) && parsed.pid > 0) {
        pids.add(parsed.pid)
      }
    } catch {
      // intentional: unreadable or half-written descriptor ignored while still reading daemon.lock
    }
  }
  const lockPath = path.join(hmHome, "daemon.lock")
  if (existsSync(lockPath)) {
    try {
      const firstTok = readFileSync(lockPath, "utf8").trim().split(/\s+/)[0] ?? ""
      const lockPid = Number.parseInt(firstTok, 10)
      if (Number.isInteger(lockPid) && lockPid > 0) {
        pids.add(lockPid)
      }
    } catch {
      // intentional: unreadable or half-written lock file ignored
    }
  }
  return [...pids]
}

function isPidAliveCheck(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "EPERM"
  }
}

function matchesIsolatedHivemindProcess(pid: number, expectedIsolatedRoot: string): boolean {
  const expectedTrimmed = expectedIsolatedRoot.trim()
  if (!expectedTrimmed) return false
  let expectedReal = expectedTrimmed
  try {
    expectedReal = realpathSync(expectedTrimmed)
  } catch {
    // intentional: isolated root may already be removed; keep logical path fallback
  }
  const ps = readProcessArgs(pid)
  if (!ps.ok || !HIVEMIND_DAEMON_PS_RE.test(ps.args)) return false
  return ps.args.includes(expectedTrimmed) || ps.args.includes(expectedReal)
}

export async function stopOwnedPidIfAlive(
  pid: number,
  expectedIsolatedRoot: string,
  timeoutMs = 3_000,
): Promise<boolean> {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return true
  if (!isPidAliveCheck(pid)) return true
  // Fail CLOSED: never signal a PID unless ps proves it is a Hivemind process scoped to expectedIsolatedRoot
  if (!matchesIsolatedHivemindProcess(pid, expectedIsolatedRoot)) return false
  try {
    process.kill(pid, "SIGTERM")
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "ESRCH"
  }
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!isPidAliveCheck(pid)) return true
    await Bun.sleep(40)
  }
  if (!matchesIsolatedHivemindProcess(pid, expectedIsolatedRoot)) {
    return !isPidAliveCheck(pid)
  }
  try {
    process.kill(pid, "SIGKILL")
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "ESRCH"
  }
  const killDeadline = Date.now() + 500
  while (Date.now() < killDeadline) {
    if (!isPidAliveCheck(pid)) return true
    await Bun.sleep(25)
  }
  return !isPidAliveCheck(pid)
}

export function restoreEnvMap(saved: Readonly<Record<string, string | undefined>>): void {
  for (const [key, val] of Object.entries(saved)) {
    if (val === undefined) delete process.env[key]
    else process.env[key] = val
  }
}

export async function runStoppedStageAInitRecoveryCheck(
  repoRoot: string,
  cliBin: string,
  tmpRoot: string,
  activeOwnedPids: Set<number>,
  checkedOwnedPids: Set<number>,
  secretsToRedact: string[],
): Promise<CheckResult> {
  const t0 = performance.now()
  const recoveryUserHome = path.join(tmpRoot, "recovery-user-home")
  const recoveryHmHome = path.join(tmpRoot, "recovery-hm-home")
  const repoRecovery = path.join(tmpRoot, "repo-recovery")
  const nonGitDir = path.join(tmpRoot, "plain-non-git")
  mkdirSync(path.join(recoveryUserHome, ".config", "opencode"), { recursive: true })
  mkdirSync(path.join(recoveryUserHome, ".bun", "bin"), { recursive: true })
  mkdirSync(recoveryHmHome, { recursive: true })
  mkdirSync(nonGitDir, { recursive: true })
  symlinkSync(realpathSync(process.execPath), path.join(recoveryUserHome, ".bun", "bin", "bun"))
  writeFileSync(
    path.join(recoveryUserHome, ".config", "opencode", "opencode.jsonc"),
    `// Drive B stopped-daemon runStageAInit recovery config\n{\n  "plugins": [${JSON.stringify(repoRoot)}],\n}\n`,
    "utf8",
  )
  createTempGitRepo(
    repoRoot,
    repoRecovery,
    {
      "package.json": JSON.stringify({ name: "verify-recovery", version: "1.0.0" }, null, 2) + "\n",
      "src/recovery.ts": "export const recovered = true\n",
    },
    "feat: seed isolated recovery repo",
  )
  const recoveryEnv: Record<string, string | undefined> = {
    HOME: recoveryUserHome,
    XDG_CONFIG_HOME: path.join(recoveryUserHome, ".config"),
    XDG_DATA_HOME: path.join(recoveryUserHome, ".local", "share"),
    XDG_CACHE_HOME: path.join(recoveryUserHome, ".cache"),
    HIVEMIND_HOME: recoveryHmHome,
    HIVEMIND_OFFLINE: "1",
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
  }

  const schemaCtx = createSchemaValidatingMainContext(effectMod)
  const localOwnedPids = new Set<number>()
  const trackPids = (pids: readonly number[]): void => {
    for (const pid of pids) {
      if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
        localOwnedPids.add(pid)
        activeOwnedPids.add(pid)
        checkedOwnedPids.add(pid)
      }
    }
  }
  let bridge: ReturnType<typeof createDaemonMainBridge> | null = null
  let recoveryPid: number | null = null
  try {
    trackPids(readDaemonPidsSafe(recoveryHmHome))
    bridge = createDaemonMainBridge(schemaCtx.ctx as unknown as MainContext, {
      homeDir: recoveryHmHome,
      autoStartOnBoot: false,
      startTimeoutMs: 10_000,
      allowAutoRegisterPrefixes: [tmpRoot],
      deps: { moduleDir: undefined, env: recoveryEnv },
    })
    const initialStopped =
      bridge.getState().status === "stopped" && !existsSync(path.join(recoveryHmHome, "daemon.json"))
    const ipcIdOk = schemaCtx.getToken()?.id === EXPECTED_DAEMON_IPC_ID

    const gitInitRes = await schemaCtx.invoke<{
      ok: boolean
      project_id?: string
      canonical_root?: string
      error?: string | null
    }>("runStageAInit", { repoPath: repoRecovery }, AbortSignal.timeout(12_000))
    const pidsAfterInit = readDaemonPidsSafe(recoveryHmHome)
    trackPids(pidsAfterInit)
    recoveryPid = pidsAfterInit[0] ?? null
    collectDaemonTokenSecret(recoveryHmHome, secretsToRedact)

    const nonGitRes = await schemaCtx.invoke<{ ok: boolean; error?: string | null }>(
      "runStageAInit",
      { repoPath: nonGitDir },
      AbortSignal.timeout(5_000),
    )
    const nonGitErrorOk = nonGitRes.ok === false && /not a git repositor/i.test(String(nonGitRes.error ?? ""))

    const docRes = await runAsync(
      [process.execPath, cliBin, "doctor", "--home", recoveryHmHome, "--strict", "--stage", "schema_only", "--json"],
      { cwd: repoRecovery, env: recoveryEnv, repoRoot },
    )
    const docJson = JSON.parse(docRes.stdout) as {
      ok?: boolean
      checked_objects?: number
      registry_objects?: number
      runtime_violations?: unknown[]
    }
    const sqliteHealthy =
      docRes.exitCode === 0 &&
      docJson.ok === true &&
      docJson.checked_objects === docJson.registry_objects &&
      (docJson.runtime_violations?.length ?? 1) === 0

    const passed =
      initialStopped &&
      ipcIdOk &&
      gitInitRes.ok === true &&
      typeof gitInitRes.project_id === "string" &&
      gitInitRes.project_id.startsWith("prj_") &&
      gitInitRes.canonical_root === realpathSync(repoRecovery) &&
      recoveryPid !== null &&
      recoveryPid > 0 &&
      nonGitErrorOk &&
      sqliteHealthy

    return {
      proves: "driveB.stopped_run_stage_a_init_recovery",
      status: passed ? "pass" : "fail",
      expected:
        "runStageAInit from stopped HIVEMIND_HOME auto-starts daemon, initializes Git repo, rejects non-Git dir with actionable error without corrupting SQLite",
      actual: `initialStopped=${initialStopped}, ipcIdOk=${ipcIdOk}, gitOk=${gitInitRes.ok}(${gitInitRes.project_id ?? "none"},pid=${recoveryPid ?? 0}), nonGitErrOk=${nonGitErrorOk}, sqliteHealthy=${sqliteHealthy}`,
      elapsed_ms: Math.round((performance.now() - t0) * 100) / 100,
      details: { recovery_pid: recoveryPid, non_git_error: nonGitRes.error ?? null },
    }
  } catch (err) {
    return {
      proves: "driveB.stopped_run_stage_a_init_recovery",
      status: "fail",
      expected: "runStageAInit auto-starts stopped daemon cleanly and handles non-Git error safely",
      actual: `error: ${err instanceof Error ? err.message : String(err)}`,
      elapsed_ms: Math.round((performance.now() - t0) * 100) / 100,
    }
  } finally {
    try {
      collectDaemonTokenSecret(recoveryHmHome, secretsToRedact)
    } catch {
      // intentional: best-effort token harvest before teardown
    }
    try {
      if (bridge) bridge.dispose()
    } catch {
      // intentional: isolate bridge dispose error so remaining cleanup runs
    }
    try {
      await schemaCtx.disposeAll()
    } catch {
      // intentional: isolate context dispose error so daemon teardown runs
    }
    try {
      trackPids(readDaemonPidsSafe(recoveryHmHome))
    } catch {
      // intentional: best-effort PID discovery before stop
    }
    try {
      await runAsync([process.execPath, cliBin, "daemon", "stop", "--home", recoveryHmHome, "--json"], {
        cwd: tmpRoot,
        env: recoveryEnv,
        repoRoot,
      })
    } catch {
      // intentional: fallback owned PID termination below
    }
    for (const pid of localOwnedPids) {
      try {
        const stopped = await stopOwnedPidIfAlive(pid, tmpRoot)
        if (stopped) activeOwnedPids.delete(pid)
      } catch {
        // intentional: isolate per-PID teardown error
      }
    }
  }
}
