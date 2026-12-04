import { existsSync, lstatSync, mkdirSync, readFileSync, unlinkSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { ValidationError } from "../cli-renderers.ts"

export type DaemonActionVerb = "start" | "stop" | "status"

export interface DaemonStateRecord {
  readonly pid: number
  readonly host: string
  readonly port: number
  readonly socketPath: string | null
  readonly projectRoot?: string
  readonly sqlitePath?: string
  readonly tokenFile: string
  readonly startedAt?: string
  readonly degradedCapabilities?: readonly string[]
}

export interface DaemonCtlOptions {
  readonly stateDir?: string
  readonly timeoutMs?: number
}

export interface StartDaemonOptions extends DaemonCtlOptions {
  readonly projectRoot?: string
  readonly sqlitePath?: string
  readonly host?: string
  readonly port?: number
  readonly socketPath?: string | null
  readonly bunExecutable?: string
  readonly serverEntrypoint?: string
}

export interface DaemonStatusResult {
  readonly running: boolean
  readonly healthy: boolean
  readonly staleCleaned: boolean
  readonly stateDir: string
  readonly pid?: number
  readonly host?: string
  readonly port?: number
  readonly socketPath?: string | null
  readonly projectRoot?: string
  readonly startedAt?: string
  readonly customSqliteLoaded?: boolean
  readonly vectorBackend?: string
  readonly analyzerTier?: string
  readonly degradedCapabilities?: readonly string[]
  readonly workerStats?: Readonly<Record<string, unknown>>
}

export interface DaemonStartResult {
  readonly started: boolean
  readonly alreadyRunning: boolean
  readonly stateDir: string
  readonly pid: number
  readonly host: string
  readonly port: number
  readonly socketPath: string | null
  readonly startedAt?: string
  readonly customSqliteLoaded?: boolean
  readonly degradedCapabilities: readonly string[]
}

export interface DaemonStopResult {
  readonly stopped: boolean
  readonly wasRunning: boolean
  readonly staleCleaned: boolean
  readonly stateDir: string
  readonly pid?: number
}

export interface DaemonCliActionOptions {
  readonly projectRoot?: string
  readonly sqlitePath?: string
  readonly stateDir?: string
  readonly port?: number
  readonly socketPath?: string | null
  readonly jsonOutput?: boolean
}

export function resolveDaemonStateDir(override?: string): string {
  const raw = override?.trim() || process.env.HIVEMIND_DAEMON_DIR?.trim()
  if (raw) return path.resolve(raw)
  return path.join(os.homedir(), ".hivemind")
}

function daemonStatePath(stateDir: string): string {
  return path.join(stateDir, "daemon.json")
}

function defaultServerEntrypoint(): string {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), "server.ts")
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "EPERM"
  }
}

function unlinkStateFileSafe(filePath: string | null | undefined): void {
  if (!filePath) return
  try {
    if (existsSync(filePath)) unlinkSync(filePath)
  } catch {}
}

function unlinkSocketOnly(filePath: string | null | undefined): void {
  if (!filePath) return
  try {
    if (lstatSync(filePath).isSocket()) unlinkSync(filePath)
  } catch {}
}

function readDaemonState(stateDir: string): DaemonStateRecord | null {
  const file = daemonStatePath(stateDir)
  if (!existsSync(file)) return null
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<DaemonStateRecord>
    if (typeof raw.pid !== "number" || typeof raw.port !== "number" || typeof raw.host !== "string") {
      return null
    }
    return {
      pid: raw.pid,
      host: raw.host,
      port: raw.port,
      socketPath: typeof raw.socketPath === "string" ? raw.socketPath : null,
      projectRoot: typeof raw.projectRoot === "string" ? raw.projectRoot : undefined,
      sqlitePath: typeof raw.sqlitePath === "string" ? raw.sqlitePath : undefined,
      tokenFile: typeof raw.tokenFile === "string" ? raw.tokenFile : path.join(stateDir, "daemon.token"),
      startedAt: typeof raw.startedAt === "string" ? raw.startedAt : undefined,
      degradedCapabilities: Array.isArray(raw.degradedCapabilities) ? raw.degradedCapabilities.map(String) : undefined,
    }
  } catch {
    return null
  }
}

function readLocalCredential(tokenFile: string): string | null {
  if (!existsSync(tokenFile)) return null
  try {
    const text = readFileSync(tokenFile, "utf8").trim()
    return text.length > 0 ? text : null
  } catch {
    return null
  }
}

async function probeDaemonHttpStatus(
  state: DaemonStateRecord,
  timeoutMs = 750,
): Promise<{
  readonly healthy: boolean
  readonly pidVerified: boolean
  readonly customSqliteLoaded?: boolean
  readonly vectorBackend?: string
  readonly analyzerTier?: string
  readonly degradedCapabilities?: readonly string[]
  readonly workerStats?: Readonly<Record<string, unknown>>
}> {
  const baseHost = state.host.includes(":") ? `[${state.host}]` : state.host
  const baseUrl = `http://${baseHost}:${state.port}`
  const cred = readLocalCredential(state.tokenFile)
  if (!cred) return { healthy: false, pidVerified: false }
  try {
    const resp = await fetch(`${baseUrl}/status`, {
      headers: { authorization: `Bearer ${cred}` },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!resp.ok) return { healthy: false, pidVerified: false }
    const body = (await resp.json()) as {
      pid?: unknown
      sqliteInit?: { customSqliteLoaded?: boolean }
      vectorBackend?: string
      analyzerTier?: string
      degradedCapabilities?: string[]
      workerStats?: Record<string, unknown>
    }
    if (body.pid !== state.pid) return { healthy: false, pidVerified: false }
    return {
      healthy: true,
      pidVerified: true,
      customSqliteLoaded: body.sqliteInit?.customSqliteLoaded,
      vectorBackend: body.vectorBackend,
      analyzerTier: body.analyzerTier,
      degradedCapabilities: body.degradedCapabilities,
      workerStats: body.workerStats,
    }
  } catch {
    return { healthy: false, pidVerified: false }
  }
}

function isProcessCommandOwnedByDaemon(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false
  try {
    const proc = Bun.spawnSync(["ps", "-p", String(pid), "-o", "command="], { stdout: "pipe", stderr: "pipe" })
    if (proc.exitCode !== 0) return false
    const cmd = new TextDecoder().decode(proc.stdout).trim()
    return /(?:^|[\s/\\])daemon[\\/]server\.ts(?:\s|$)/.test(cmd) || /\bsubstrate-daemon\b/.test(cmd)
  } catch {
    return false
  }
}

async function verifyDaemonOwnership(state: DaemonStateRecord, timeoutMs = 500): Promise<boolean> {
  const probe = await probeDaemonHttpStatus(state, timeoutMs)
  if (probe.pidVerified) return true
  return isProcessCommandOwnedByDaemon(state.pid)
}

export async function getDaemonStatus(options: DaemonCtlOptions = {}): Promise<DaemonStatusResult> {
  const stateDir = resolveDaemonStateDir(options.stateDir)
  const state = readDaemonState(stateDir)
  if (!state) {
    return { running: false, healthy: false, staleCleaned: false, stateDir }
  }

  if (!isPidAlive(state.pid)) {
    unlinkStateFileSafe(daemonStatePath(stateDir))
    unlinkSocketOnly(state.socketPath)
    return { running: false, healthy: false, staleCleaned: true, stateDir }
  }

  const probe = await probeDaemonHttpStatus(state, options.timeoutMs ?? 750)
  return {
    running: true,
    healthy: probe.healthy,
    staleCleaned: false,
    stateDir,
    pid: state.pid,
    host: state.host,
    port: state.port,
    socketPath: state.socketPath,
    projectRoot: state.projectRoot,
    startedAt: state.startedAt,
    customSqliteLoaded: probe.customSqliteLoaded,
    vectorBackend: probe.vectorBackend,
    analyzerTier: probe.analyzerTier,
    degradedCapabilities: probe.degradedCapabilities ?? state.degradedCapabilities ?? [],
    workerStats: probe.workerStats,
  }
}

export async function startDaemon(options: StartDaemonOptions = {}): Promise<DaemonStartResult> {
  const stateDir = resolveDaemonStateDir(options.stateDir)
  mkdirSync(stateDir, { recursive: true })

  const existing = await getDaemonStatus({ stateDir, timeoutMs: 500 })
  if (existing.running && existing.healthy && existing.pid && existing.port && existing.host) {
    return {
      started: true,
      alreadyRunning: true,
      stateDir,
      pid: existing.pid,
      host: existing.host,
      port: existing.port,
      socketPath: existing.socketPath ?? null,
      startedAt: existing.startedAt,
      customSqliteLoaded: existing.customSqliteLoaded,
      degradedCapabilities: existing.degradedCapabilities ?? [],
    }
  }

  const projectRoot = path.resolve(options.projectRoot ?? process.cwd())
  const host = options.host ?? "127.0.0.1"
  const port = options.port ?? 0
  const socketPath = options.socketPath === undefined ? path.join(stateDir, "substrate.sock") : options.socketPath
  const bunExec = options.bunExecutable ?? process.execPath
  const entry = options.serverEntrypoint ?? defaultServerEntrypoint()
  const logFile = path.join(stateDir, "daemon.log")

  const args = [bunExec, entry, "--project-root", projectRoot, "--state-dir", stateDir, "--host", host, "--port", String(port)]
  if (socketPath) args.push("--socket", path.resolve(socketPath))
  if (options.sqlitePath) args.push("--db", path.resolve(options.sqlitePath))

  const proc = Bun.spawn(args, {
    stdin: "ignore",
    stdout: Bun.file(logFile),
    stderr: Bun.file(logFile),
  })
  proc.unref()

  const deadline = Date.now() + Math.max(500, options.timeoutMs ?? 6000)
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      const logTail = existsSync(logFile) ? readFileSync(logFile, "utf8").trim().slice(-500) : ""
      throw new Error(`substrate-daemon exited early with code ${proc.exitCode}${logTail ? `: ${logTail}` : ""}`)
    }
    const state = readDaemonState(stateDir)
    if (state && state.pid === proc.pid) {
      const probe = await probeDaemonHttpStatus(state, 500)
      if (probe.healthy) {
        return {
          started: true,
          alreadyRunning: false,
          stateDir,
          pid: state.pid,
          host: state.host,
          port: state.port,
          socketPath: state.socketPath,
          startedAt: state.startedAt,
          customSqliteLoaded: probe.customSqliteLoaded,
          degradedCapabilities: probe.degradedCapabilities ?? state.degradedCapabilities ?? [],
        }
      }
    }
    await Bun.sleep(25)
  }

  try {
    process.kill(proc.pid, "SIGTERM")
  } catch {}
  throw new Error(`substrate-daemon timed out waiting for ready state in ${stateDir}`)
}

export async function stopDaemon(options: DaemonCtlOptions = {}): Promise<DaemonStopResult> {
  const stateDir = resolveDaemonStateDir(options.stateDir)
  const state = readDaemonState(stateDir)
  if (!state) {
    return { stopped: false, wasRunning: false, staleCleaned: false, stateDir }
  }

  if (state.pid <= 1 || state.pid === process.pid || !isPidAlive(state.pid)) {
    unlinkStateFileSafe(daemonStatePath(stateDir))
    unlinkSocketOnly(state.socketPath)
    return { stopped: true, wasRunning: false, staleCleaned: true, stateDir, pid: state.pid }
  }

  const owned = await verifyDaemonOwnership(state, Math.min(750, options.timeoutMs ?? 750))
  if (!owned) {
    unlinkStateFileSafe(daemonStatePath(stateDir))
    unlinkSocketOnly(state.socketPath)
    return { stopped: true, wasRunning: false, staleCleaned: true, stateDir, pid: state.pid }
  }

  try {
    process.kill(state.pid, "SIGTERM")
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ESRCH") throw err
  }

  const deadline = Date.now() + Math.max(200, options.timeoutMs ?? 5000)
  while (Date.now() < deadline && isPidAlive(state.pid)) {
    await Bun.sleep(25)
  }
  if (isPidAlive(state.pid)) {
    try {
      process.kill(state.pid, "SIGKILL")
    } catch {}
    await Bun.sleep(25)
  }

  unlinkStateFileSafe(daemonStatePath(stateDir))
  unlinkSocketOnly(state.socketPath)
  return { stopped: true, wasRunning: true, staleCleaned: false, stateDir, pid: state.pid }
}

export async function runDaemonCliAction(
  rawAction: string | undefined,
  options: DaemonCliActionOptions = {},
): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string; readonly data: Record<string, unknown> }> {
  const action = (rawAction ?? "status").trim().toLowerCase() as DaemonActionVerb
  if (action !== "start" && action !== "stop" && action !== "status") {
    throw new ValidationError(`Unknown daemon action "${String(rawAction)}"; expected start | stop | status`, {
      field: "action",
    })
  }

  if (action === "start") {
    const res = await startDaemon({
      projectRoot: options.projectRoot,
      sqlitePath: options.sqlitePath,
      stateDir: options.stateDir,
      port: options.port,
      socketPath: options.socketPath,
    })
    const markdown = [
      `## Substrate Daemon · \`${res.alreadyRunning ? "ALREADY RUNNING" : "STARTED"}\``,
      `- **PID:** ${res.pid}`,
      `- **Endpoint:** http://${res.host}:${res.port}`,
      ...(res.socketPath ? [`- **Socket:** \`${res.socketPath}\``] : []),
      `- **State Dir:** \`${res.stateDir}\``,
      `- **Degraded:** ${res.degradedCapabilities.join(", ") || "none"}`,
    ].join("\n")
    return {
      exitCode: 0,
      stdout: options.jsonOutput ? JSON.stringify(res, null, 2) : markdown,
      stderr: "",
      data: res as unknown as Record<string, unknown>,
    }
  }

  if (action === "stop") {
    const res = await stopDaemon({ stateDir: options.stateDir })
    const markdown = res.wasRunning
      ? `## Substrate Daemon · \`STOPPED\` (pid=${res.pid})`
      : `## Substrate Daemon · \`NOT RUNNING\`${res.staleCleaned ? " (stale state cleaned)" : ""}`
    return {
      exitCode: 0,
      stdout: options.jsonOutput ? JSON.stringify(res, null, 2) : markdown,
      stderr: "",
      data: res as unknown as Record<string, unknown>,
    }
  }

  const res = await getDaemonStatus({ stateDir: options.stateDir })
  const markdown = res.running
    ? [
        `## Substrate Daemon · \`${res.healthy ? "RUNNING" : "UNHEALTHY"}\``,
        `- **PID:** ${res.pid}`,
        `- **Endpoint:** http://${res.host}:${res.port}`,
        ...(res.socketPath ? [`- **Socket:** \`${res.socketPath}\``] : []),
        `- **Degraded:** ${(res.degradedCapabilities ?? []).join(", ") || "none"}`,
      ].join("\n")
    : `## Substrate Daemon · \`STOPPED\`${res.staleCleaned ? " (stale PID cleaned)" : ""}`
  return {
    exitCode: 0,
    stdout: options.jsonOutput ? JSON.stringify(res, null, 2) : markdown,
    stderr: "",
    data: res as unknown as Record<string, unknown>,
  }
}
