import { existsSync, readFileSync, unlinkSync } from "node:fs"
import path from "node:path"
import { StoreLockError, ValidationError } from "../../core/index.ts"
import {
  DAEMON_API_VERSION,
  DEFAULT_DAEMON_START_TIMEOUT_MS,
  discoverDaemon,
  ensureDaemonRunning,
  type DaemonConnectionInfo,
} from "../../daemon/client.ts"
import {
  isHivemindDaemonProcess,
  isPidAlive,
  probeDaemonHealth,
  readDaemonDescriptor,
  startControlPlaneDaemon,
} from "../../daemon/index.ts"
import { resolveHivemindHome } from "../../store/index.ts"
import type { ParsedCliArgs } from "./parse.ts"
import type { CliCommandOutcome } from "./render.ts"

export interface QuiesceDaemonResult {
  readonly wasRunning: boolean
  readonly stoppedPid?: number
  readonly port?: number
}

function readLockPid(lockPath: string): number | null {
  if (!existsSync(lockPath)) return null
  try {
    const raw = readFileSync(lockPath, "utf8").trim()
    const parsed = Number.parseInt(raw.split(/\s+/)[0] ?? "", 10)
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null
  } catch {
    // intentional: unreadable daemon.lock treated as absent PID
    return null
  }
}

function unlinkSafe(filePath: string): void {
  try {
    unlinkSync(filePath)
  } catch {
    // intentional: best-effort cleanup of stale lock or descriptor file
  }
}

function unlinkStaleDaemonFilesIfOwned(homeDir: string, expectedPid: number): void {
  const lockPath = path.join(homeDir, "daemon.lock")
  const descPath = path.join(homeDir, "daemon.json")

  const currentLockPid = readLockPid(lockPath)
  const currentDesc = readDaemonDescriptor(homeDir)

  // Never unlink daemon.lock or daemon.json if another starter freshly claimed them with a different PID.
  if (currentLockPid !== null && currentLockPid !== expectedPid) {
    return
  }
  if (currentDesc && currentDesc.pid !== expectedPid) {
    return
  }

  if (currentDesc && currentDesc.pid === expectedPid) {
    unlinkSafe(descPath)
  }
  if (currentLockPid === expectedPid) {
    unlinkSafe(lockPath)
  }
}

export async function quiesceLiveDaemon(
  homeDirInput?: string,
  timeoutMs = 5000,
): Promise<QuiesceDaemonResult> {
  const homeDir = resolveHivemindHome(homeDirInput)
  const lockPath = path.join(homeDir, "daemon.lock")
  const descPath = path.join(homeDir, "daemon.json")

  const live = await discoverDaemon({ homeDir, timeoutMs: 1000 })
  const descriptor = readDaemonDescriptor(homeDir)
  const lockPid = readLockPid(lockPath)
  const pid = live?.pid ?? descriptor?.pid ?? lockPid

  if (!pid) {
    return { wasRunning: false }
  }

  if (!isPidAlive(pid)) {
    unlinkStaleDaemonFilesIfOwned(homeDir, pid)
    return { wasRunning: false }
  }

  if (pid === process.pid) {
    throw new StoreLockError("Cannot quiesce daemon running in current process", lockPath)
  }

  // Never signal an unverified / OS-recycled PID when /health probe failed
  if (!live && !isHivemindDaemonProcess(pid)) {
    unlinkStaleDaemonFilesIfOwned(homeDir, pid)
    return { wasRunning: false }
  }

  try {
    process.kill(pid, "SIGTERM")
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ESRCH") {
      unlinkStaleDaemonFilesIfOwned(homeDir, pid)
      return { wasRunning: false }
    }
    throw err
  }

  const deadline = Date.now() + Math.max(500, timeoutMs)
  while (Date.now() < deadline) {
    const alive = isPidAlive(pid)
    if (!alive && !existsSync(lockPath) && !existsSync(descPath)) {
      return {
        wasRunning: true,
        stoppedPid: pid,
        port: live?.port ?? descriptor?.port,
      }
    }
    if (!alive) {
      unlinkStaleDaemonFilesIfOwned(homeDir, pid)
      return {
        wasRunning: true,
        stoppedPid: pid,
        port: live?.port ?? descriptor?.port,
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }

  throw new StoreLockError(`Timed out waiting for live Hivemind daemon (pid=${pid}) to stop`, lockPath)
}

export async function startDaemonDetached(
  homeDirInput?: string,
  options: { readonly port?: number; readonly host?: string; readonly timeoutMs?: number } = {},
): Promise<{ readonly action: "already_running" | "started"; readonly info: DaemonConnectionInfo }> {
  const homeDir = resolveHivemindHome(homeDirInput)
  const existing = await discoverDaemon({ homeDir, timeoutMs: 1000 })
  if (existing && existing.apiVersion >= DAEMON_API_VERSION) {
    return { action: "already_running", info: existing }
  }

  const daemonEntry = path.resolve(import.meta.dir, "../../daemon/index.ts")
  const cliEntry = path.resolve(import.meta.dir, "../index.ts")
  const spawnCommand = existsSync(daemonEntry)
    ? [
        process.execPath,
        "run",
        daemonEntry,
        "--home",
        homeDir,
        ...(options.port !== undefined ? ["--port", String(options.port)] : []),
      ]
    : [
        process.execPath,
        "run",
        cliEntry,
        "daemon",
        "start",
        "--foreground",
        "--home",
        homeDir,
        ...(options.port !== undefined ? ["--port", String(options.port)] : []),
      ]

  const info = await ensureDaemonRunning({
    homeDir,
    spawnCommand,
    startTimeoutMs: options.timeoutMs ?? DEFAULT_DAEMON_START_TIMEOUT_MS,
    minApiVersion: DAEMON_API_VERSION,
  })
  return { action: "started", info }
}

export async function runDaemonCommand(
  args: ParsedCliArgs,
  homeDirInput?: string,
): Promise<CliCommandOutcome> {
  const action = args.positionals[0]?.trim().toLowerCase()
  if (action !== "start" && action !== "stop" && action !== "status") {
    throw new ValidationError(
      `daemon requires subcommand <start|stop|status> (got "${action ?? ""}")`,
      "daemon",
    )
  }

  const homeDir = resolveHivemindHome(args.hivemindHome ?? homeDirInput)

  if (action === "status") {
    const descriptor = readDaemonDescriptor(homeDir)
    const health = descriptor && isPidAlive(descriptor.pid) ? await probeDaemonHealth(descriptor, 1000) : null
    const running = Boolean(health && descriptor)
    const out = {
      ok: true,
      running,
      home_dir: homeDir,
      ...(running && descriptor && health
        ? {
            pid: descriptor.pid,
            host: descriptor.host,
            port: descriptor.port,
            base_url: `http://${descriptor.host}:${descriptor.port}`,
            version: health.version,
            api_version: health.api_version,
            capabilities: health.capabilities,
            projects: health.projects,
            uptime_ms: health.uptime_ms,
          }
        : {}),
    }
    if (args.json) {
      return { exitCode: 0, stdout: `${JSON.stringify(out)}\n`, stderr: "" }
    }
    const text = running
      ? `Hivemind daemon running (pid=${out.pid}, url=${out.base_url}, projects=${out.projects})\n`
      : `Hivemind daemon is stopped (home=${homeDir})\n`
    return { exitCode: 0, stdout: text, stderr: "" }
  }

  if (action === "start") {
    if (args.foreground) {
      const handle = await startControlPlaneDaemon({
        homeDir,
        host: args.host,
        port: args.port,
        installSignalHandlers: false,
      })
      if (args.json) {
        process.stdout.write(
          `${JSON.stringify({ ok: true, action: "started", pid: handle.pid, host: handle.host, port: handle.port, base_url: handle.baseUrl, home_dir: handle.homeDir })}\n`,
        )
      }
      await new Promise<void>((resolve) => {
        const done = () => {
          process.off("SIGTERM", done)
          process.off("SIGINT", done)
          resolve()
        }
        process.once("SIGTERM", done)
        process.once("SIGINT", done)
      })
      await handle.stop()
      return { exitCode: 0, stdout: "", stderr: "" }
    }

    const res = await startDaemonDetached(homeDir, { port: args.port, host: args.host })
    const out = {
      ok: true,
      action: res.action,
      pid: res.info.pid,
      host: res.info.host,
      port: res.info.port,
      base_url: res.info.baseUrl,
      version: res.info.version,
      home_dir: homeDir,
    }
    if (args.json) {
      return { exitCode: 0, stdout: `${JSON.stringify(out)}\n`, stderr: "" }
    }
    return {
      exitCode: 0,
      stdout: `Hivemind daemon ${res.action} (pid=${out.pid}, url=${out.base_url})\n`,
      stderr: "",
    }
  }

  const quiesced = await quiesceLiveDaemon(homeDir)
  const out = {
    ok: true,
    action: quiesced.stoppedPid ? "stopped" : "already_stopped",
    stopped: Boolean(quiesced.stoppedPid),
    ...(quiesced.stoppedPid ? { pid: quiesced.stoppedPid } : {}),
    home_dir: homeDir,
  }
  if (args.json) {
    return { exitCode: 0, stdout: `${JSON.stringify(out)}\n`, stderr: "" }
  }
  return {
    exitCode: 0,
    stdout: quiesced.stoppedPid
      ? `Stopped Hivemind daemon (pid=${quiesced.stoppedPid})\n`
      : `Hivemind daemon was not running (home=${homeDir})\n`,
    stderr: "",
  }
}
