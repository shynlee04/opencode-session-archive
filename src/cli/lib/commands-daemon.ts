import { existsSync, readFileSync, unlinkSync } from "node:fs"
import path from "node:path"
import { StoreLockError, ValidationError } from "../../core/index.ts"
import {
  discoverDaemon,
  ensureDaemonRunning,
  fetchDaemonApi,
  type DaemonConnectionInfo,
} from "../../daemon/client.ts"
import {
  isPidAlive,
  probeDaemonHealth,
  readDaemonDescriptor,
  startControlPlaneDaemon,
} from "../../daemon/index.ts"
import { resolveHivemindHome } from "../../store/index.ts"
import type { ParsedCliArgs } from "./parse.ts"
import type { CliCommandOutcome } from "./render.ts"

const VALID_HOOK_HARNESSES = new Set(["claude", "cursor", "codex"])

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

export async function quiesceLiveDaemon(
  homeDirInput?: string,
  timeoutMs = 5000,
): Promise<QuiesceDaemonResult> {
  const homeDir = resolveHivemindHome(homeDirInput)
  const lockPath = path.join(homeDir, "daemon.lock")
  const descPath = path.join(homeDir, "daemon.json")

  const live = await discoverDaemon({ homeDir, timeoutMs: 120 })
  const descriptor = readDaemonDescriptor(homeDir)
  const lockPid = readLockPid(lockPath)
  const pid = live?.pid ?? descriptor?.pid ?? lockPid

  if (!pid) {
    return { wasRunning: false }
  }

  if (!isPidAlive(pid)) {
    unlinkSafe(descPath)
    unlinkSafe(lockPath)
    return { wasRunning: false }
  }

  if (pid === process.pid) {
    throw new StoreLockError("Cannot quiesce daemon running in current process", lockPath)
  }

  try {
    process.kill(pid, "SIGTERM")
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ESRCH") {
      unlinkSafe(descPath)
      unlinkSafe(lockPath)
      return { wasRunning: false }
    }
    throw err
  }

  const deadline = Date.now() + Math.max(500, timeoutMs)
  while (Date.now() < deadline) {
    const alive = isPidAlive(pid)
    if (!alive && !existsSync(lockPath) && !existsSync(descPath)) {
      return {
        wasRunning: Boolean(live),
        stoppedPid: pid,
        port: live?.port ?? descriptor?.port,
      }
    }
    if (!alive) {
      // Child exited; clean up any leftover lock/descriptor if needed
      unlinkSafe(descPath)
      unlinkSafe(lockPath)
      return {
        wasRunning: Boolean(live),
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
  const existing = await discoverDaemon({ homeDir, timeoutMs: 120 })
  if (existing) {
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
    startTimeoutMs: options.timeoutMs ?? 6000,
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
    const health = descriptor && isPidAlive(descriptor.pid) ? await probeDaemonHealth(descriptor, 120) : null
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
        installSignalHandlers: true,
      })
      if (args.json) {
        process.stdout.write(
          `${JSON.stringify({ ok: true, action: "started", pid: handle.pid, host: handle.host, port: handle.port, base_url: handle.baseUrl, home_dir: handle.homeDir })}\n`,
        )
      }
      await new Promise<void>((resolve) => {
        const done = () => resolve()
        process.once("SIGTERM", done)
        process.once("SIGINT", done)
      })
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

  // action === "stop"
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

export async function runHookCommand(
  args: ParsedCliArgs,
  stdinText: string | undefined,
  homeDirInput?: string,
): Promise<CliCommandOutcome> {
  const harness = args.positionals[0]?.trim().toLowerCase() ?? ""
  if (!VALID_HOOK_HARNESSES.has(harness)) {
    throw new ValidationError(
      `hook requires harness <claude|cursor|codex> (got "${harness}")`,
      "harness",
    )
  }

  const rawText = stdinText !== undefined ? stdinText : await new Response(Bun.stdin.stream()).text()
  if (!rawText.trim()) {
    throw new ValidationError(`hook ${harness} requires JSON payload on stdin`, "stdin")
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (err) {
    throw new ValidationError(
      `Invalid ${harness} hook JSON: ${err instanceof Error ? err.message : String(err)}`,
      "stdin",
    )
  }
  if (!parsed || typeof parsed !== "object") {
    throw new ValidationError(`hook ${harness} payload must be a JSON object or event array`, "stdin")
  }

  const homeDir = resolveHivemindHome(args.hivemindHome ?? homeDirInput)
  await startDaemonDetached(homeDir)
  const repoParam = args.repo && args.repo !== "." ? `?repo=${encodeURIComponent(path.resolve(args.repo))}` : ""
  const res = await fetchDaemonApi<{
    ok: boolean
    harness: string
    project_id: string | null
    runs_updated: number
    deltas_updated: number
  }>(`/hooks/${harness}${repoParam}`, {
    homeDir,
    method: "POST",
    body: parsed,
  })

  if (args.json) {
    return { exitCode: 0, stdout: `${JSON.stringify(res)}\n`, stderr: "" }
  }
  return {
    exitCode: 0,
    stdout: `Hook ${harness}: project=${res.project_id ?? "unmatched"}, runs_updated=${res.runs_updated}, deltas_updated=${res.deltas_updated}\n`,
    stderr: "",
  }
}
