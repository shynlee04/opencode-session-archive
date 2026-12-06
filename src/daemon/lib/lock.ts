import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs"
import path from "node:path"
import { StoreLockError, ValidationError } from "../../core/index.ts"
import { resolveHivemindHome } from "../../store/index.ts"

export interface DaemonDescriptor {
  readonly pid: number
  readonly host: string
  readonly port: number
  readonly token_file: string
  readonly version: string
  readonly started_at: number
}

export interface DaemonHealthPayload {
  readonly ok: boolean
  readonly pid: number
  readonly version: string
  readonly projects: number
  readonly uptime_ms: number
}

export interface DaemonLockHandle {
  readonly homeDir: string
  readonly lockPath: string
  readonly descriptorPath: string
  release(): void
}

export function ensureDaemonHomeDir(homeDirInput?: string): string {
  const homeDir = resolveHivemindHome(homeDirInput)
  if (!existsSync(homeDir)) {
    mkdirSync(homeDir, { recursive: true, mode: 0o700 })
  }
  chmodSync(homeDir, 0o700)
  return homeDir
}

export function daemonLockPath(homeDir: string): string {
  return path.join(homeDir, "daemon.lock")
}

export function daemonDescriptorPath(homeDir: string): string {
  return path.join(homeDir, "daemon.json")
}

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === "EPERM") return true
    return false
  }
}

export function readDaemonDescriptor(homeDirInput?: string): DaemonDescriptor | null {
  const homeDir = resolveHivemindHome(homeDirInput)
  const filePath = daemonDescriptorPath(homeDir)
  if (!existsSync(filePath)) return null
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>
    if (
      typeof parsed.pid === "number" &&
      Number.isInteger(parsed.pid) &&
      parsed.pid > 0 &&
      typeof parsed.host === "string" &&
      typeof parsed.port === "number" &&
      Number.isInteger(parsed.port) &&
      parsed.port > 0 &&
      typeof parsed.token_file === "string"
    ) {
      return {
        pid: parsed.pid,
        host: parsed.host,
        port: parsed.port,
        token_file: parsed.token_file,
        version: typeof parsed.version === "string" ? parsed.version : "0.0.0",
        started_at: typeof parsed.started_at === "number" ? parsed.started_at : 0,
      }
    }
    return null
  } catch {
    // intentional: unreadable or corrupted daemon.json treated as absent/stale
    return null
  }
}

export function writeDaemonDescriptorAtomic(homeDir: string, descriptor: DaemonDescriptor): string {
  ensureDaemonHomeDir(homeDir)
  if (descriptor.host !== "127.0.0.1") {
    throw new ValidationError(`Daemon host must be 127.0.0.1 (got "${descriptor.host}")`, "host")
  }
  const dstPath = daemonDescriptorPath(homeDir)
  const tmpPath = path.join(homeDir, `.daemon.json.tmp-${process.pid}-${Date.now()}`)
  try {
    writeFileSync(tmpPath, `${JSON.stringify(descriptor, null, 2)}\n`, { encoding: "utf8", mode: 0o600 })
    chmodSync(tmpPath, 0o600)
    renameSync(tmpPath, dstPath)
    chmodSync(dstPath, 0o600)
    return dstPath
  } catch (err) {
    try {
      unlinkSync(tmpPath)
    } catch {
      // intentional: best-effort cleanup of temp descriptor file
    }
    throw err
  }
}

export async function probeDaemonHealth(
  descriptor: Pick<DaemonDescriptor, "host" | "port" | "pid">,
  timeoutMs = 100,
): Promise<DaemonHealthPayload | null> {
  if (descriptor.host !== "127.0.0.1") return null
  try {
    const res = await fetch(`http://${descriptor.host}:${descriptor.port}/health`, {
      method: "GET",
      headers: { Host: `${descriptor.host}:${descriptor.port}` },
      signal: AbortSignal.timeout(Math.max(20, timeoutMs)),
    })
    if (!res.ok) return null
    const body = (await res.json()) as Partial<DaemonHealthPayload>
    if (body?.ok !== true || typeof body.pid !== "number") return null
    if (descriptor.pid > 0 && body.pid !== descriptor.pid) return null
    return {
      ok: true,
      pid: body.pid,
      version: typeof body.version === "string" ? body.version : "0.0.0",
      projects: typeof body.projects === "number" ? body.projects : 0,
      uptime_ms: typeof body.uptime_ms === "number" ? body.uptime_ms : 0,
    }
  } catch {
    // intentional: connection failure or < 100ms timeout indicates dead or unresponsive daemon
    return null
  }
}

function readLockPid(lockPath: string): number | null {
  try {
    const raw = readFileSync(lockPath, "utf8").trim()
    if (!raw) return null
    const parsed = Number.parseInt(raw.split(/\s+/)[0] ?? "", 10)
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null
  } catch {
    // intentional: missing or unreadable lock file treated as absent
    return null
  }
}

function unlinkIfExists(targetPath: string): void {
  try {
    unlinkSync(targetPath)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code !== "ENOENT") {
      throw err
    }
  }
}

export async function acquireDaemonLock(homeDirInput?: string): Promise<DaemonLockHandle> {
  const homeDir = ensureDaemonHomeDir(homeDirInput)
  const lockPath = daemonLockPath(homeDir)
  const descriptorPath = daemonDescriptorPath(homeDir)

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const fd = openSync(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600)
      try {
        writeSync(fd, `${process.pid}\n`)
      } finally {
        closeSync(fd)
      }
      chmodSync(lockPath, 0o600)

      let released = false
      return {
        homeDir,
        lockPath,
        descriptorPath,
        release(): void {
          if (released) return
          released = true
          const ownerDesc = readDaemonDescriptor(homeDir)
          if (!ownerDesc || ownerDesc.pid === process.pid) {
            try {
              unlinkIfExists(descriptorPath)
            } catch {
              // intentional: best-effort removal on daemon teardown
            }
          }
          const lockPid = readLockPid(lockPath)
          if (lockPid === null || lockPid === process.pid) {
            try {
              unlinkIfExists(lockPath)
            } catch {
              // intentional: best-effort lock release on daemon teardown
            }
          }
        },
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== "EEXIST") throw err

      const lockPid = readLockPid(lockPath)
      const descriptor = readDaemonDescriptor(homeDir)
      const candidatePid = descriptor?.pid ?? lockPid

      if (candidatePid !== null && isPidAlive(candidatePid)) {
        if (descriptor) {
          const health = await probeDaemonHealth(descriptor, 100)
          if (health) {
            throw new StoreLockError(
              `Live Hivemind daemon already running (pid=${descriptor.pid}, port=${descriptor.port})`,
              lockPath,
            )
          }
        } else if (lockPid === process.pid) {
          throw new StoreLockError(`Daemon lock already held by current process (${process.pid})`, lockPath)
        }
      }

      // Stale PID (ESRCH) or unresponsive /health (< 100 ms) -> reclaim atomically
      unlinkIfExists(descriptorPath)
      unlinkIfExists(lockPath)
    }
  }

  throw new StoreLockError(`Failed to acquire daemon lock after stale reclamation retries`, lockPath)
}
