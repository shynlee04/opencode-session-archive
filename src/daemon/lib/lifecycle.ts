import { readFileSync } from "node:fs"
import path from "node:path"
import { checkpointAndClose, openControlPlaneStore } from "../../store/index.ts"
import { assertLoopbackHostBind, ensureDaemonToken } from "./auth.ts"
import { routeDaemonHttpRequest } from "./http-router.ts"
import {
  DAEMON_API_VERSION,
  DAEMON_CAPABILITIES,
  acquireDaemonLock,
  writeDaemonDescriptorAtomic,
} from "./lock.ts"
import { createDaemonPoller } from "./poller.ts"
import { SseBroker } from "./sse.ts"

export interface StartControlPlaneDaemonOptions {
  readonly homeDir?: string
  readonly dbPath?: string
  readonly host?: string
  readonly port?: number
  readonly version?: string
  readonly heartbeatMs?: number
  readonly maxSseQueueSize?: number
  readonly debounceMs?: number
  readonly pollIntervalMs?: number
  readonly immediateStartupPoll?: boolean
  readonly allowAutoRegisterPrefixes?: readonly string[]
  readonly opencodeDbPath?: string
  readonly geminiDirs?: readonly string[]
  readonly stewardAccountsDir?: string
  readonly t3DbPath?: string
  readonly installSignalHandlers?: boolean
}

export interface ControlPlaneDaemonHandle {
  readonly pid: number
  readonly host: string
  readonly port: number
  readonly baseUrl: string
  readonly homeDir: string
  readonly token: string
  readonly tokenFile: string
  readonly version: string
  readonly startedAt: number
  stop(): Promise<void>
  pollObserversNow(): Promise<{ readonly updated: boolean; readonly runsPersisted: number }>
  recordLiveSessionHeartbeat(sessionId: string): void
}

function readPackageVersion(): string {
  try {
    const pkgPath = path.resolve(import.meta.dir, "../../../package.json")
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: string }
    return pkg.version ?? "0.0.0"
  } catch {
    // intentional: fallback version when package.json cannot be read
    return "0.0.0"
  }
}

export async function startControlPlaneDaemon(
  options: StartControlPlaneDaemonOptions = {},
): Promise<ControlPlaneDaemonHandle> {
  const host = assertLoopbackHostBind(options.host ?? "127.0.0.1")
  const requestedPort = options.port ?? 0
  const version = options.version ?? readPackageVersion()
  const startedAt = Date.now()

  const lock = await acquireDaemonLock(options.homeDir)
  const homeDir = lock.homeDir
  let tokenInfo: ReturnType<typeof ensureDaemonToken>
  let db: ReturnType<typeof openControlPlaneStore>

  try {
    tokenInfo = ensureDaemonToken(homeDir)
    db = openControlPlaneStore({ homeDir, dbPath: options.dbPath })
  } catch (err) {
    lock.release()
    throw err
  }

  // Serial async write queue guarantees single-writer WAL ordering without blocking reads
  let stopping = false
  let writeChain: Promise<void> = Promise.resolve()
  const runSerialWrite = <T>(fn: () => T | Promise<T>): Promise<T> => {
    if (stopping) {
      return Promise.reject(new Error("Hivemind daemon is shutting down"))
    }
    const next = writeChain.then(() => {
      if (stopping) {
        throw new Error("Hivemind daemon is shutting down")
      }
      return fn()
    })
    writeChain = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  const pendingBackgroundTasks = new Set<Promise<unknown>>()
  const trackBackgroundTask = (promise: Promise<unknown>): void => {
    const tracked = promise.catch((err) => {
      console.warn(
        `[hivemind-daemon] background task warning: ${err instanceof Error ? err.message : String(err)}`,
      )
    })
    pendingBackgroundTasks.add(tracked)
    void tracked.finally(() => {
      pendingBackgroundTasks.delete(tracked)
    })
  }

  const sse = new SseBroker({
    heartbeatMs: options.heartbeatMs,
    maxQueueSize: options.maxSseQueueSize,
  })
  const poller = createDaemonPoller({
    db,
    homeDir,
    sse,
    runSerialWrite,
    trackBackgroundTask,
    isStopping: () => stopping,
    debounceMs: options.debounceMs,
    pollIntervalMs: options.pollIntervalMs,
    deferStart: true,
    immediateStartupPoll: options.immediateStartupPoll ?? true,
    allowAutoRegisterPrefixes: options.allowAutoRegisterPrefixes,
    opencodeDbPath: options.opencodeDbPath,
    geminiDirs: options.geminiDirs,
    stewardAccountsDir: options.stewardAccountsDir,
    t3DbPath: options.t3DbPath,
  })

  let server: ReturnType<typeof Bun.serve>
  try {
    server = Bun.serve({
      hostname: host,
      port: requestedPort,
      idleTimeout: 30,
      fetch: (req, srv) =>
        routeDaemonHttpRequest(req, {
          db,
          homeDir,
          version,
          token: tokenInfo.token,
          startedAt,
          sse,
          poller,
          runSerialWrite,
          trackBackgroundTask,
          isStopping: () => stopping,
          getPort: () => srv.port ?? requestedPort,
          setRequestTimeout: (r, sec) => srv.timeout(r, sec),
          recordLiveSessionHeartbeat: (sessionId) => poller.recordLiveSessionHeartbeat?.(sessionId),
        }),
    })
  } catch (err) {
    poller.stop()
    sse.closeAll()
    try {
      checkpointAndClose(db)
    } catch {
      // intentional: close SQLite after server bind failure
    }
    lock.release()
    throw err
  }

  const boundPort = server.port ?? requestedPort
  try {
    writeDaemonDescriptorAtomic(homeDir, {
      pid: process.pid,
      host,
      port: boundPort,
      token_file: tokenInfo.tokenFile,
      version,
      api_version: DAEMON_API_VERSION,
      capabilities: [...DAEMON_CAPABILITIES],
      started_at: startedAt,
    })
  } catch (err) {
    poller.stop()
    sse.closeAll()
    server.stop(true)
    try {
      checkpointAndClose(db)
    } catch {
      // intentional: close SQLite after descriptor write failure
    }
    lock.release()
    throw err
  }

  // Defer synchronous multi-repo Git watcher warm-up + initial observer poll until AFTER Bun.serve + daemon.json
  poller.start()

  let stopPromise: Promise<void> | null = null
  const onSigTerm = () => {
    void stop().finally(() => process.exit(0))
  }
  const onSigInt = () => {
    void stop().finally(() => process.exit(0))
  }

  if (options.installSignalHandlers !== false) {
    process.on("SIGTERM", onSigTerm)
    process.on("SIGINT", onSigInt)
  }

  const stop = async (): Promise<void> => {
    if (stopPromise) return stopPromise
    stopPromise = (async () => {
      if (options.installSignalHandlers !== false) {
        process.off("SIGTERM", onSigTerm)
        process.off("SIGINT", onSigInt)
      }
      stopping = true
      poller.beginStop?.()
      sse.closeAll()
      server.stop(true)
      // Drain pending async tasks, active off-thread workers, and serial WAL writes with a bounded 3s timeout before closing SQLite
      const drainAll = (async () => {
        while (pendingBackgroundTasks.size > 0) {
          await Promise.allSettled([...pendingBackgroundTasks])
        }
        let lastChain: Promise<void> | null = null
        while (writeChain !== lastChain) {
          lastChain = writeChain
          await lastChain.catch(() => {
            // intentional: drain write queue even if a prior write threw
          })
        }
        await poller.waitForWorkers?.()
      })()
      let drainTimer: ReturnType<typeof setTimeout> | null = null
      try {
        await Promise.race([
          drainAll,
          new Promise<void>((resolve) => {
            // Keep drainTimer ref'd during active shutdown so Bun never exits before checkpointAndClose(db) & lock.release()
            drainTimer = setTimeout(resolve, 3_000)
          }),
        ])
      } finally {
        if (drainTimer !== null) {
          clearTimeout(drainTimer)
          drainTimer = null
        }
      }
      poller.stop()
      try {
        checkpointAndClose(db)
      } finally {
        lock.release()
      }
    })()
    return stopPromise
  }

  return {
    pid: process.pid,
    host,
    port: boundPort,
    baseUrl: `http://${host}:${boundPort}`,
    homeDir,
    token: tokenInfo.token,
    tokenFile: tokenInfo.tokenFile,
    version,
    startedAt,
    stop,
    pollObserversNow: () => poller.pollObserversNow(),
    recordLiveSessionHeartbeat: (sessionId: string) => poller.recordLiveSessionHeartbeat?.(sessionId),
  }
}
