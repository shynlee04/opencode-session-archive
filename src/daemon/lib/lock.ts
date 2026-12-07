import { spawnSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import path from "node:path"
import { StoreLockError, ValidationError } from "../../core/index.ts"
import { resolveHivemindHome } from "../../store/index.ts"
import {
  DAEMON_API_VERSION,
  DAEMON_CAPABILITIES,
  HIVEMIND_DAEMON_CMD_RE,
  type DaemonCapability,
} from "./client-autostart.ts"

export { DAEMON_API_VERSION, DAEMON_CAPABILITIES, type DaemonCapability }

export interface DaemonDescriptor {
  readonly pid: number
  readonly host: string
  readonly port: number
  readonly token_file: string
  readonly version: string
  readonly api_version?: number
  readonly capabilities?: readonly string[]
  readonly started_at: number
}

export interface DaemonHealthPayload {
  readonly ok: boolean
  readonly pid: number
  readonly version: string
  readonly api_version: number
  readonly capabilities: readonly string[]
  readonly projects: number
  readonly uptime_ms: number
}

export interface DaemonLockHandle {
  readonly homeDir: string
  readonly lockPath: string
  readonly descriptorPath: string
  release(): void
}

const DEFAULT_HEALTH_PROBE_TIMEOUT_MS = 1_000
const STARTUP_LOCK_GRACE_MS = 5_000
const STARTUP_CONTENTION_WAIT_MS = 400
const STARTUP_CONTENTION_STEP_MS = 100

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

export function isHivemindDaemonProcess(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    const proc = spawnSync("ps", ["-p", String(pid), "-o", "command="], {
      encoding: "utf8",
      timeout: 1_000,
    })
    if (proc.error || proc.status !== 0) {
      // Fail-safe true when ps fails while PID is still alive so we never steal a live daemon lock
      return isPidAlive(pid)
    }
    const cmd = (proc.stdout ?? "").trim()
    if (cmd.length === 0) {
      return isPidAlive(pid)
    }
    return HIVEMIND_DAEMON_CMD_RE.test(cmd)
  } catch {
    // intentional: fail-safe to isPidAlive if ps invocation throws
    return isPidAlive(pid)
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
      const parsedCapabilities = Array.isArray(parsed.capabilities)
        ? parsed.capabilities.filter((item): item is string => typeof item === "string")
        : []
      const parsedApiVersion =
        typeof parsed.api_version === "number" && Number.isFinite(parsed.api_version) && parsed.api_version >= 0
          ? Math.trunc(parsed.api_version)
          : 0
      return {
        pid: parsed.pid,
        host: parsed.host,
        port: parsed.port,
        token_file: parsed.token_file,
        version: typeof parsed.version === "string" ? parsed.version : "0.0.0",
        api_version: parsedApiVersion,
        capabilities: parsedCapabilities,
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

function isTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  return err.name === "TimeoutError" || err.name === "AbortError"
}

export async function probeDaemonHealth(
  descriptor: Pick<DaemonDescriptor, "host" | "port" | "pid">,
  timeoutMs = DEFAULT_HEALTH_PROBE_TIMEOUT_MS,
): Promise<DaemonHealthPayload | null> {
  if (descriptor.host !== "127.0.0.1") return null
  const clampedTimeout = Math.max(20, Math.trunc(timeoutMs))

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await fetch(`http://${descriptor.host}:${descriptor.port}/health`, {
        method: "GET",
        headers: { Host: `${descriptor.host}:${descriptor.port}` },
        signal: AbortSignal.timeout(clampedTimeout),
      })
      if (!res.ok) return null
      const body = (await res.json()) as Partial<DaemonHealthPayload>
      if (body?.ok !== true || typeof body.pid !== "number") return null
      if (descriptor.pid > 0 && body.pid !== descriptor.pid) return null
      const apiVersion =
        typeof body.api_version === "number" && Number.isFinite(body.api_version) && body.api_version >= 0
          ? Math.trunc(body.api_version)
          : 0
      const capabilities = Array.isArray(body.capabilities)
        ? body.capabilities.filter((item): item is string => typeof item === "string")
        : []
      return {
        ok: true,
        pid: body.pid,
        version: typeof body.version === "string" ? body.version : "0.0.0",
        api_version: apiVersion,
        capabilities,
        projects: typeof body.projects === "number" ? body.projects : 0,
        uptime_ms: typeof body.uptime_ms === "number" ? body.uptime_ms : 0,
      }
    } catch (err) {
      if (attempt === 0 && isTimeoutError(err)) {
        continue
      }
      return null
    }
  }
  return null
}

interface ParsedLockFile {
  readonly raw: string
  readonly pid: number | null
  readonly timestampMs: number | null
  readonly nonce: string | null
}

function readRawLockFile(lockPath: string): string | null {
  try {
    return readFileSync(lockPath, "utf8")
  } catch {
    // intentional: missing or unreadable lock file treated as absent
    return null
  }
}

function parseLockFile(raw: string | null): ParsedLockFile {
  if (raw === null) return { raw: "", pid: null, timestampMs: null, nonce: null }
  const parts = raw.trim().split(/\s+/).filter(Boolean)
  const pidNum = parts[0] ? Number.parseInt(parts[0], 10) : Number.NaN
  const tsNum = parts[1] ? Number.parseInt(parts[1], 10) : Number.NaN
  return {
    raw,
    pid: Number.isInteger(pidNum) && pidNum > 0 ? pidNum : null,
    timestampMs: Number.isFinite(tsNum) && tsNum > 0 ? tsNum : null,
    nonce: parts[2] ?? null,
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

async function sleepMs(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

export async function acquireDaemonLock(homeDirInput?: string): Promise<DaemonLockHandle> {
  const homeDir = ensureDaemonHomeDir(homeDirInput)
  const lockPath = daemonLockPath(homeDir)
  const descriptorPath = daemonDescriptorPath(homeDir)

  // Split-brain guard: if a live daemon is already serving per daemon.json even without daemon.lock, fail closed
  const preExistingDesc = readDaemonDescriptor(homeDir)
  if (preExistingDesc && isPidAlive(preExistingDesc.pid)) {
    const health = await probeDaemonHealth(preExistingDesc, DEFAULT_HEALTH_PROBE_TIMEOUT_MS)
    if (health) {
      throw new StoreLockError(
        `Live Hivemind daemon already running (pid=${preExistingDesc.pid}, port=${preExistingDesc.port})`,
        lockPath,
      )
    }
    if (
      isPidAlive(preExistingDesc.pid) &&
      (preExistingDesc.pid === process.pid || isHivemindDaemonProcess(preExistingDesc.pid))
    ) {
      throw new StoreLockError(
        `Hivemind daemon is running but unresponsive (pid=${preExistingDesc.pid}, port=${preExistingDesc.port})`,
        lockPath,
      )
    }
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const nonce = randomBytes(8).toString("hex")
      const lockContent = `${process.pid} ${Date.now()} ${nonce}\n`
      const tmpLockPath = path.join(homeDir, `.daemon.lock.tmp-${process.pid}-${nonce}`)
      try {
        writeFileSync(tmpLockPath, lockContent, { encoding: "utf8", mode: 0o600 })
        chmodSync(tmpLockPath, 0o600)
        // Atomic POSIX hard-link publish: never exposes a 0-byte lock file and fails with EEXIST on contention
        linkSync(tmpLockPath, lockPath)
      } finally {
        try {
          unlinkIfExists(tmpLockPath)
        } catch {
          // intentional: best-effort cleanup of temp lock staging file
        }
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
          const currentRaw = readRawLockFile(lockPath)
          const parsedCurrent = parseLockFile(currentRaw)
          if (currentRaw === null || currentRaw === lockContent || parsedCurrent.pid === process.pid) {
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

      const initialRaw = readRawLockFile(lockPath)
      if (initialRaw === null) {
        // Lock disappeared concurrently -> retry linkSync immediately
        continue
      }
      const parsedLock = parseLockFile(initialRaw)
      const lockPid = parsedLock.pid
      const lockAgeMs = parsedLock.timestampMs !== null ? Math.max(0, Date.now() - parsedLock.timestampMs) : null
      const descriptor = readDaemonDescriptor(homeDir)

      if (descriptor && isPidAlive(descriptor.pid)) {
        const health = await probeDaemonHealth(descriptor, DEFAULT_HEALTH_PROBE_TIMEOUT_MS)
        if (health) {
          throw new StoreLockError(
            `Live Hivemind daemon already running (pid=${descriptor.pid}, port=${descriptor.port})`,
            lockPath,
          )
        }
        if (isPidAlive(descriptor.pid) && (descriptor.pid === process.pid || isHivemindDaemonProcess(descriptor.pid))) {
          throw new StoreLockError(
            `Hivemind daemon is running but unresponsive (pid=${descriptor.pid}, port=${descriptor.port})`,
            lockPath,
          )
        }
      }

      if (lockPid === null) {
        let mtimeAgeMs: number
        try {
          mtimeAgeMs = Math.max(0, Date.now() - statSync(lockPath).mtimeMs)
        } catch {
          // intentional: lock disappeared before stat -> retry immediately
          continue
        }
        if (mtimeAgeMs < STARTUP_LOCK_GRACE_MS) {
          const waitDeadline = Date.now() + STARTUP_CONTENTION_WAIT_MS
          while (Date.now() < waitDeadline) {
            await sleepMs(STARTUP_CONTENTION_STEP_MS)
            const nextDesc = readDaemonDescriptor(homeDir)
            if (nextDesc && isPidAlive(nextDesc.pid)) {
              const nextHealth = await probeDaemonHealth(nextDesc, DEFAULT_HEALTH_PROBE_TIMEOUT_MS)
              if (nextHealth) {
                throw new StoreLockError(
                  `Live Hivemind daemon already running (pid=${nextDesc.pid}, port=${nextDesc.port})`,
                  lockPath,
                )
              }
            }
            const curRaw = readRawLockFile(lockPath)
            if (curRaw === null || parseLockFile(curRaw).pid !== null) break
          }
          const afterRaw = readRawLockFile(lockPath)
          if (afterRaw === null) continue
          if (parseLockFile(afterRaw).pid === null) {
            throw new StoreLockError(
              `Fresh empty or unparsed daemon.lock (age=${mtimeAgeMs}ms); refusing to unlink within startup grace`,
              lockPath,
            )
          }
          continue
        }
      }

      if (lockPid !== null && isPidAlive(lockPid)) {
        if (lockPid === process.pid) {
          throw new StoreLockError(`Daemon lock already held by current process (${process.pid})`, lockPath)
        }
        const withinStartupGrace = lockAgeMs !== null && lockAgeMs < STARTUP_LOCK_GRACE_MS
        if (withinStartupGrace || isHivemindDaemonProcess(lockPid)) {
          // Wait briefly for a freshly-starting daemon to finish writing daemon.json before failing closed
          const waitDeadline = Date.now() + STARTUP_CONTENTION_WAIT_MS
          while (Date.now() < waitDeadline) {
            await sleepMs(STARTUP_CONTENTION_STEP_MS)
            const nextDesc = readDaemonDescriptor(homeDir)
            if (nextDesc && isPidAlive(nextDesc.pid)) {
              const nextHealth = await probeDaemonHealth(nextDesc, DEFAULT_HEALTH_PROBE_TIMEOUT_MS)
              if (nextHealth) {
                throw new StoreLockError(
                  `Live Hivemind daemon already running (pid=${nextDesc.pid}, port=${nextDesc.port})`,
                  lockPath,
                )
              }
            }
            if (!isPidAlive(lockPid)) break
          }
          if (isPidAlive(lockPid)) {
            throw new StoreLockError(
              `Hivemind daemon is running or starting (pid=${lockPid}); refusing to steal live lock`,
              lockPath,
            )
          }
        }
      }

      // Re-check raw lock content right before unlinking so a third contender's fresh lock is never deleted
      if (readRawLockFile(lockPath) !== initialRaw) {
        continue
      }
      const currentDesc = readDaemonDescriptor(homeDir)
      if (!currentDesc || currentDesc.pid === descriptor?.pid) {
        unlinkIfExists(descriptorPath)
      }
      unlinkIfExists(lockPath)
    }
  }

  throw new StoreLockError(`Failed to acquire daemon lock after stale reclamation retries`, lockPath)
}
