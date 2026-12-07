import type { DaemonBridgeState, DaemonStatus, StartDaemonResponse } from "./ipc-contract.ts"
import {
  buildAugmentedPath,
  dirNameOf,
  isExactSystemTempRoot,
  spawnDaemonDetached,
  type ChildProcessLike,
  type DaemonSpawnSpec,
  type FsLike,
  type PathLike,
} from "./launcher.ts"
import { isAttentionReceiptBadge, isRecord, num, sanitizeScrubbedError, str } from "./response-mappers.ts"
import { matchProjectByDirectory } from "./trajectory-mappers.ts"

export const REQUIRED_DAEMON_API_VERSION = 2
export const DEFAULT_START_TIMEOUT_MS = 10_000
export const RECYCLE_STOP_WAIT_MS = 5_000
export const MAX_OPEN_DIRECTORIES = 16
export const MAX_ATTEMPTED_AUTO_INIT_DIRS = 256
export const HIVEMIND_DAEMON_CMD_RE = /hivemind|src[\\/]daemon[\\/]index\.ts/i

const OPENCODE_WORKTREE_RE = /\/\.local\/share\/opencode\/worktree(?:\/|$)/
const MAX_GIT_ROOT_WALK_DEPTH = 32
const IGNORED_REPOS_FILENAME = "ignored-repos.json"

const AUTOREG_EXCLUDED_SEGMENTS = new Set([
  ".hivemind",
  ".hivemind-extracted",
  ".git",
  "node_modules",
  ".agents",
  ".claude",
  ".codex",
  ".cursor",
  ".gemini",
  ".opencode",
  ".config",
  ".local",
  ".audit",
  ".obsidian",
  ".local-builds",
  "dist",
  "build",
])

export interface DaemonConnection {
  readonly pid: number
  readonly host: string
  readonly port: number
  readonly token: string
  readonly baseUrl: string
  readonly homeDir: string
  readonly apiVersion: number
}

export type DaemonProbeResult =
  | { readonly kind: "ready"; readonly connection: DaemonConnection }
  | {
      readonly kind: "stale"
      readonly connection: DaemonConnection
      readonly healthPid: number | null
      readonly apiVersion: number
    }
  | { readonly kind: "stopped" }

export interface ProbeDaemonParams {
  readonly homeDir: string
  readonly healthTimeoutMs: number
  readonly fsMod: FsLike
  readonly pathMod: PathLike
  readonly fetchFn: typeof globalThis.fetch
  readonly isPidAliveFn: (pid: number) => boolean
}

export interface VerifyPidParams {
  readonly pid: number
  readonly healthPid: number | null | undefined
  readonly currentPid: number
  readonly userHome: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly fsMod: FsLike
  readonly pathMod: PathLike
  readonly childProcMod: ChildProcessLike
}

export interface RecycleStaleDaemonParams extends VerifyPidParams {
  readonly apiVersion: number
  readonly homeDir: string
  readonly waitTimeoutMs: number
  readonly isPidAliveFn: (pid: number) => boolean
  readonly killPidFn: (pid: number, signal?: number | string) => void
  readonly nowFn: () => number
  readonly isDisposed: () => boolean
  readonly signal?: AbortSignal
}

export interface EnsureDaemonStartedParams {
  readonly homeDir: string
  readonly userHome: string
  readonly currentPid: number
  readonly healthTimeoutMs: number
  readonly startTimeoutMs: number
  readonly env: Readonly<Record<string, string | undefined>>
  readonly fsMod: FsLike
  readonly pathMod: PathLike
  readonly childProcMod: ChildProcessLike
  readonly fetchFn: typeof globalThis.fetch
  readonly isPidAliveFn: (pid: number) => boolean
  readonly killPidFn: (pid: number, signal?: number | string) => void
  readonly nowFn: () => number
  readonly isDisposed: () => boolean
  readonly buildSpawnSpec: () => DaemonSpawnSpec
  readonly onConnectionReady: (conn: DaemonConnection) => void
  readonly onConnectionCleared: () => void
  readonly onStatePatch: (patch: Partial<DaemonBridgeState>) => void
  readonly onWakeAndRefresh: () => void
}

function isRegularFileDi(targetPath: string, fsMod: FsLike): boolean {
  if (!targetPath) return false
  if (typeof fsMod.statSync === "function") {
    try {
      return fsMod.statSync(targetPath).isFile()
    } catch {
      // intentional: missing or unreadable candidate is not a regular file
      return false
    }
  }
  return fsMod.existsSync(targetPath)
}

function resolveRealPathStrictDi(targetPath: string, fsMod: FsLike): string | null {
  if (typeof fsMod.realpathSync !== "function") return targetPath
  try {
    return fsMod.realpathSync(targetPath)
  } catch {
    // intentional: unresolvable symlink fails closed for path checks
    return null
  }
}

function normalizePosixSlashed(raw: string): string {
  const unified = raw.replace(/\\/g, "/")
  return unified.length > 1 ? unified.replace(/\/+$/, "") : unified
}

function isSystemTempPath(slashedPath: string): boolean {
  return (
    isExactSystemTempRoot(slashedPath) ||
    slashedPath.startsWith("/tmp/") ||
    slashedPath.startsWith("/private/tmp/") ||
    slashedPath.startsWith("/var/folders/") ||
    slashedPath.startsWith("/private/var/folders/") ||
    slashedPath.startsWith("/var/tmp/") ||
    slashedPath.startsWith("/private/var/tmp/")
  )
}

function matchesAnyPrefix(normPath: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => normPath === prefix || normPath.startsWith(`${prefix}/`))
}

function expandAllowedPrefixFormsDi(
  prefixes: readonly string[] | undefined,
  fsMod: FsLike,
  pathMod: PathLike,
): string[] {
  if (!prefixes || prefixes.length === 0) return []
  const forms = new Set<string>()
  for (const raw of prefixes) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    const resolved = pathMod.resolve(trimmed)
    const resolvedNorm = normalizePosixSlashed(resolved)
    if (resolvedNorm && resolvedNorm !== "/" && !isExactSystemTempRoot(resolvedNorm)) {
      forms.add(resolvedNorm)
    }
    const real = resolveRealPathStrictDi(resolved, fsMod)
    if (real) {
      const realNorm = normalizePosixSlashed(real)
      if (realNorm && realNorm !== "/" && !isExactSystemTempRoot(realNorm)) {
        forms.add(realNorm)
      }
    }
  }
  return [...forms]
}

export function normalizeRepoFilterPathDi(rawPath: string, fsMod: FsLike, pathMod: PathLike): string {
  const trimmed = rawPath.trim()
  if (!trimmed) return ""
  const resolved = pathMod.resolve(trimmed)
  return normalizePosixSlashed(resolveRealPathStrictDi(resolved, fsMod) ?? resolved)
}

export function isAutoRegisterExcludedPathDi(
  candidatePath: string,
  allowAutoRegisterPrefixes: readonly string[] | undefined,
  fsMod: FsLike,
  pathMod: PathLike,
): boolean {
  const trimmed = candidatePath.trim()
  if (!trimmed || trimmed === "/") return true
  const rawSlashed = normalizePosixSlashed(trimmed)
  const resolved = pathMod.resolve(trimmed)
  const resolvedSlashed = normalizePosixSlashed(resolved)
  const real = resolveRealPathStrictDi(resolved, fsMod)
  const realSlashed = real ? normalizePosixSlashed(real) : resolvedSlashed

  const allowForms = expandAllowedPrefixFormsDi(allowAutoRegisterPrefixes, fsMod, pathMod)
  const exemptFromSystemTemp =
    allowForms.length > 0 &&
    matchesAnyPrefix(resolvedSlashed, allowForms) &&
    matchesAnyPrefix(realSlashed, allowForms)

  const checks = new Set([rawSlashed, resolvedSlashed, realSlashed])
  for (const p of checks) {
    if (!p || p === "/") return true
    if (!exemptFromSystemTemp && isSystemTempPath(p)) return true
    if (OPENCODE_WORKTREE_RE.test(p)) return true
    const segments = p.split("/").filter(Boolean)
    if (
      segments.some(
        (seg) =>
          AUTOREG_EXCLUDED_SEGMENTS.has(seg) ||
          seg.includes("-rollback-") ||
          seg.startsWith(".desk-gate"),
      )
    ) {
      return true
    }
  }
  return false
}

export function readIgnoredReposSyncDi(homeDir: string, fsMod: FsLike, pathMod: PathLike): string[] {
  const filePath = pathMod.join(homeDir, IGNORED_REPOS_FILENAME)
  if (!fsMod.existsSync(filePath)) return []
  try {
    const raw: unknown = JSON.parse(fsMod.readFileSync(filePath, "utf8"))
    const list: readonly unknown[] = Array.isArray(raw)
      ? raw
      : isRecord(raw) && Array.isArray(raw.paths)
        ? raw.paths
        : []
    const deduped = new Set<string>()
    for (const item of list) {
      if (typeof item !== "string") continue
      const normalized = normalizeRepoFilterPathDi(item, fsMod, pathMod)
      if (normalized) deduped.add(normalized)
    }
    return [...deduped].sort()
  } catch {
    // intentional: malformed ignored-repos.json degrades safely to empty ignore set
    return []
  }
}

export function isIgnoredRepoPathDi(
  candidatePath: string,
  ignoredPaths: readonly string[],
  fsMod: FsLike,
  pathMod: PathLike,
): boolean {
  if (ignoredPaths.length === 0) return false
  const normalized = normalizeRepoFilterPathDi(candidatePath, fsMod, pathMod)
  const resolved = normalizePosixSlashed(pathMod.resolve(candidatePath.trim() || "."))
  for (const ignored of ignoredPaths) {
    if (!ignored) continue
    if (
      normalized === ignored ||
      normalized.startsWith(`${ignored}/`) ||
      resolved === ignored ||
      resolved.startsWith(`${ignored}/`)
    ) {
      return true
    }
  }
  return false
}

export function findEnclosingGitRootDi(
  candidatePath: string,
  userHome: string,
  allowAutoRegisterPrefixes: readonly string[] | undefined,
  fsMod: FsLike,
  pathMod: PathLike,
): string | null {
  const trimmed = candidatePath.trim()
  if (!trimmed) return null
  if (isAutoRegisterExcludedPathDi(trimmed, allowAutoRegisterPrefixes, fsMod, pathMod)) return null
  let cur = normalizeRepoFilterPathDi(trimmed, fsMod, pathMod)
  if (!cur || !fsMod.existsSync(cur)) return null
  if (typeof fsMod.statSync === "function") {
    try {
      if (fsMod.statSync(cur).isFile()) {
        const parent = dirNameOf(cur, pathMod)
        if (!parent) return null
        cur = parent
      }
    } catch {
      // intentional: inaccessible candidate cannot resolve enclosing git root
      return null
    }
  }
  const normHome = normalizeRepoFilterPathDi(userHome, fsMod, pathMod)
  for (let depth = 0; depth < MAX_GIT_ROOT_WALK_DEPTH; depth += 1) {
    if (!cur || cur === "/" || cur === normHome) return null
    if (isAutoRegisterExcludedPathDi(cur, allowAutoRegisterPrefixes, fsMod, pathMod)) return null
    if (fsMod.existsSync(pathMod.join(cur, ".git"))) {
      return cur
    }
    const parent = dirNameOf(cur, pathMod)
    if (!parent || parent === cur) return null
    cur = parent
  }
  return null
}

export function addBoundedSetEntry(set: Set<string>, key: string, maxSize = MAX_ATTEMPTED_AUTO_INIT_DIRS): void {
  if (set.has(key)) set.delete(key)
  set.add(key)
  while (set.size > maxSize) {
    const oldest = set.keys().next().value
    if (oldest === undefined) break
    set.delete(oldest)
  }
}

export function readDaemonConnectionDi(params: {
  readonly homeDir: string
  readonly fsMod: FsLike
  readonly pathMod: PathLike
  readonly isPidAliveFn: (pid: number) => boolean
}): DaemonConnection | null {
  const { homeDir, fsMod, pathMod, isPidAliveFn } = params
  const descPath = pathMod.join(homeDir, "daemon.json")
  if (!fsMod.existsSync(descPath)) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(fsMod.readFileSync(descPath, "utf8"))
  } catch {
    // intentional: corrupted or partially-written daemon.json treated as unavailable
    return null
  }
  if (!isRecord(parsed)) return null

  const pid = num(parsed, "pid") ?? -1
  const host = str(parsed, "host") ?? ""
  const port = num(parsed, "port") ?? -1
  const tokenFile = str(parsed, "token_file") ?? pathMod.join(homeDir, "token")
  if (host !== "127.0.0.1" || !Number.isInteger(port) || port <= 0 || !isPidAliveFn(pid)) return null
  if (!fsMod.existsSync(tokenFile)) return null

  let token = ""
  try {
    token = fsMod.readFileSync(tokenFile, "utf8").trim()
  } catch {
    // intentional: unreadable token file treated as unavailable daemon
    return null
  }
  if (!token) return null
  const apiVersion = num(parsed, "api_version") ?? 0
  return { pid, host, port, token, baseUrl: `http://${host}:${port}`, homeDir, apiVersion }
}

export async function probeDaemonStatus(params: ProbeDaemonParams): Promise<DaemonProbeResult> {
  const conn = readDaemonConnectionDi(params)
  if (!conn) return { kind: "stopped" }
  try {
    const res = await params.fetchFn(`${conn.baseUrl}/health`, {
      method: "GET",
      headers: { Host: `${conn.host}:${conn.port}` },
      signal: AbortSignal.timeout(params.healthTimeoutMs),
    })
    if (!res.ok) return { kind: "stopped" }
    const body: unknown = await res.json()
    if (!isRecord(body) || body.ok !== true) return { kind: "stopped" }
    const remotePid = num(body, "pid")
    if (remotePid !== undefined && remotePid !== conn.pid) return { kind: "stopped" }
    const apiVersion = num(body, "api_version") ?? 0
    const nextConn: DaemonConnection = { ...conn, apiVersion }
    if (apiVersion < REQUIRED_DAEMON_API_VERSION) {
      return { kind: "stale", connection: nextConn, healthPid: remotePid ?? null, apiVersion }
    }
    return { kind: "ready", connection: nextConn }
  } catch {
    // intentional: unreachable /health endpoint indicates daemon is stopped or rotating
    return { kind: "stopped" }
  }
}

// Fail-CLOSED PID verifier strictly for destructive signal (SIGTERM) authorization.
export function isVerifiedHivemindDaemonPidForSignal(params: VerifyPidParams): boolean {
  const { pid, healthPid, currentPid, userHome, env, fsMod, pathMod, childProcMod } = params
  if (!Number.isInteger(pid) || pid <= 0) return false
  if (healthPid === null || healthPid === undefined || !Number.isInteger(healthPid) || healthPid !== pid) {
    return false
  }
  if (pid === currentPid) return false
  if (typeof childProcMod.spawnSync !== "function") return false

  const psBin = isRegularFileDi("/bin/ps", fsMod)
    ? "/bin/ps"
    : isRegularFileDi("/usr/bin/ps", fsMod)
      ? "/usr/bin/ps"
      : "ps"
  const envPath = buildAugmentedPath(env.PATH, userHome, pathMod, fsMod, env)
  try {
    const proc = childProcMod.spawnSync(psBin, ["-p", String(pid), "-o", "command="], {
      encoding: "utf8",
      timeout: 1_000,
      env: { ...env, PATH: envPath },
    })
    if (proc.error || proc.status !== 0 || proc.signal !== null) return false
    const cmd = typeof proc.stdout === "string" ? proc.stdout.trim() : ""
    if (cmd.length === 0) return false
    return HIVEMIND_DAEMON_CMD_RE.test(cmd)
  } catch {
    // intentional: fail-closed on any ps invocation error before sending SIGTERM
    return false
  }
}

export async function recycleStaleDaemonOnce(
  params: RecycleStaleDaemonParams,
): Promise<{ readonly ok: boolean; readonly recycled: boolean; readonly error?: string }> {
  const { pid, apiVersion, homeDir, waitTimeoutMs, fsMod, pathMod, isPidAliveFn, killPidFn, nowFn, isDisposed, signal } =
    params
  if (!isPidAliveFn(pid)) {
    return { ok: true, recycled: false }
  }
  if (!isVerifiedHivemindDaemonPidForSignal(params)) {
    if (!isPidAliveFn(pid)) return { ok: true, recycled: false }
    return {
      ok: false,
      recycled: false,
      error: `Refusing to recycle stale Hivemind daemon (pid=${pid}, api_version=${apiVersion} < ${REQUIRED_DAEMON_API_VERSION}): fail-closed process verification failed`,
    }
  }
  try {
    killPidFn(pid, "SIGTERM")
  } catch (err) {
    const isGone = isRecord(err) && err.code === "ESRCH"
    if (!isGone) {
      return {
        ok: false,
        recycled: false,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  const lockPath = pathMod.join(homeDir, "daemon.lock")
  const descPath = pathMod.join(homeDir, "daemon.json")
  const boundedWait = Math.max(500, Math.min(RECYCLE_STOP_WAIT_MS, waitTimeoutMs))
  const stopDeadline = nowFn() + boundedWait
  while (!isDisposed() && !signal?.aborted && nowFn() < stopDeadline) {
    if (!isPidAliveFn(pid)) {
      if (!fsMod.existsSync(lockPath) && !fsMod.existsSync(descPath)) break
      await new Promise((resolve) => setTimeout(resolve, 40))
      break
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  if (isPidAliveFn(pid)) {
    return {
      ok: false,
      recycled: false,
      error: `Timed out waiting for stale Hivemind daemon (pid=${pid}, api_version=${apiVersion}) to stop before recycle`,
    }
  }
  return { ok: true, recycled: true }
}

export async function startOrRecycleDaemonOnce(
  params: EnsureDaemonStartedParams,
  signal?: AbortSignal,
): Promise<StartDaemonResponse> {
  if (params.isDisposed() || signal?.aborted) {
    return { ok: false, status: "stopped", port: null, pid: null, error: "Operation aborted" }
  }
  const initialProbe = await probeDaemonStatus({
    homeDir: params.homeDir,
    healthTimeoutMs: params.healthTimeoutMs,
    fsMod: params.fsMod,
    pathMod: params.pathMod,
    fetchFn: params.fetchFn,
    isPidAliveFn: params.isPidAliveFn,
  })
  if (initialProbe.kind === "ready") {
    params.onConnectionReady(initialProbe.connection)
    params.onStatePatch({ status: "running", daemonPort: initialProbe.connection.port, lastError: null })
    params.onWakeAndRefresh()
    return { ok: true, status: "running", port: initialProbe.connection.port, pid: initialProbe.connection.pid }
  }

  if (initialProbe.kind === "stale") {
    params.onConnectionCleared()
    const recycled = await recycleStaleDaemonOnce({
      pid: initialProbe.connection.pid,
      healthPid: initialProbe.healthPid,
      apiVersion: initialProbe.apiVersion,
      currentPid: params.currentPid,
      userHome: params.userHome,
      homeDir: params.homeDir,
      waitTimeoutMs: params.startTimeoutMs,
      env: params.env,
      fsMod: params.fsMod,
      pathMod: params.pathMod,
      childProcMod: params.childProcMod,
      isPidAliveFn: params.isPidAliveFn,
      killPidFn: params.killPidFn,
      nowFn: params.nowFn,
      isDisposed: params.isDisposed,
      signal,
    })
    if (!recycled.ok) {
      const cleanErr = sanitizeScrubbedError(recycled.error, "Failed to recycle stale Hivemind daemon.", 4096)
      params.onStatePatch({ status: "error", daemonPort: null, lastError: cleanErr })
      return { ok: false, status: "error", port: null, pid: null, error: cleanErr }
    }
  }

  if (params.isDisposed() || signal?.aborted) {
    return { ok: false, status: "stopped", port: null, pid: null, error: "Operation aborted" }
  }

  const spec = params.buildSpawnSpec()
  let spawned: ReturnType<typeof spawnDaemonDetached>
  try {
    spawned = spawnDaemonDetached(params.childProcMod, spec)
  } catch (err) {
    const cleanErr = sanitizeScrubbedError(err instanceof Error ? err.message : String(err), "Hivemind daemon failed to start.", 4096)
    params.onStatePatch({ status: "error", lastError: cleanErr })
    return { ok: false, status: "error", port: null, pid: null, error: cleanErr }
  }

  const deadline = params.nowFn() + params.startTimeoutMs
  while (!params.isDisposed() && !signal?.aborted && params.nowFn() < deadline) {
    const liveProbe = await probeDaemonStatus({
      homeDir: params.homeDir,
      healthTimeoutMs: params.healthTimeoutMs,
      fsMod: params.fsMod,
      pathMod: params.pathMod,
      fetchFn: params.fetchFn,
      isPidAliveFn: params.isPidAliveFn,
    })
    if (liveProbe.kind === "ready") {
      params.onConnectionReady(liveProbe.connection)
      params.onStatePatch({ status: "running", daemonPort: liveProbe.connection.port, lastError: null })
      params.onWakeAndRefresh()
      return { ok: true, status: "running", port: liveProbe.connection.port, pid: liveProbe.connection.pid }
    }
    const failure = spawned.getFailure()
    if (failure) {
      const cleanFail = sanitizeScrubbedError(failure, "Hivemind daemon failed to start.", 4096)
      params.onStatePatch({ status: "error", lastError: cleanFail })
      return { ok: false, status: "error", port: null, pid: null, error: cleanFail }
    }
    await new Promise((resolve) => setTimeout(resolve, 40))
  }

  spawned.closeStderr()
  if (params.isDisposed() || signal?.aborted) {
    return { ok: false, status: "stopped", port: null, pid: null, error: "Operation aborted" }
  }

  const stderrTail = spawned.getStderrExcerpt()
  const rawTimeout =
    spawned.getFailure() ??
    (stderrTail
      ? `Timed out waiting for Hivemind daemon in ${params.homeDir}: ${stderrTail}`
      : `Timed out waiting for Hivemind daemon in ${params.homeDir}`)
  const timeoutMsg = sanitizeScrubbedError(rawTimeout, "Timed out waiting for Hivemind daemon.", 4096)
  params.onStatePatch({ status: "stopped", daemonPort: null, lastError: timeoutMsg })
  return { ok: false, status: "stopped", port: null, pid: null, error: timeoutMsg }
}

export function raceWithAbortSignal<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
  onAbortValue: T,
): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.resolve(onAbortValue)
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      resolve(onAbortValue)
    }
    signal.addEventListener("abort", onAbort, { once: true })
    promise.then(
      (val) => {
        signal.removeEventListener("abort", onAbort)
        resolve(val)
      },
      (err) => {
        signal.removeEventListener("abort", onAbort)
        reject(err)
      },
    )
  })
}

export function matchProjectWithRealpathDi(
  projects: readonly Record<string, unknown>[],
  cleanDir: string,
  fsMod: FsLike,
): string | null {
  let byDir = matchProjectByDirectory(projects, cleanDir)
  if (!byDir && typeof fsMod.realpathSync === "function") {
    try {
      const realDir = fsMod.realpathSync(cleanDir)
      if (realDir && realDir !== cleanDir) byDir = matchProjectByDirectory(projects, realDir)
    } catch {
      // intentional: non-existent or unreadable directory stays unmatched
    }
  }
  return byDir
}

export function computeDaemonProjectCounts(projects: readonly Record<string, unknown>[]): {
  readonly repoCount: number
  readonly runningCount: number
  readonly attentionCount: number
} {
  let runningCount = 0
  let attentionCount = 0
  for (const proj of projects) {
    runningCount += num(proj, "active_runs_count") ?? 0
    const dirty = num(proj, "material_dirty_count") ?? 0
    const badge = str(proj, "receipt_badge")
    if (dirty > 0 || isAttentionReceiptBadge(badge)) {
      attentionCount += 1
    }
  }
  return { repoCount: projects.length, runningCount, attentionCount }
}

export interface DaemonJsonResult {
  readonly ok: boolean
  readonly status: number
  readonly data: Record<string, unknown> | null
  readonly error: string | null
  readonly daemonStatus: DaemonStatus
}

export async function requestDaemonJsonWithRetry(params: {
  readonly pathname: string
  readonly method?: "GET" | "POST"
  readonly body?: unknown
  readonly signal?: AbortSignal
  readonly fetchFn: typeof globalThis.fetch
  readonly getCachedConnection: () => DaemonConnection | null
  readonly clearCachedConnection: () => void
  readonly probeReadyConnection: () => Promise<DaemonConnection | null>
  readonly onStatePatch: (patch: Partial<DaemonBridgeState>) => void
}): Promise<DaemonJsonResult> {
  const method = params.method ?? "GET"
  const send = async (conn: DaemonConnection): Promise<Response> => {
    const hasBody = params.body !== undefined && method !== "GET"
    return await params.fetchFn(`${conn.baseUrl}${params.pathname}`, {
      method,
      headers: {
        Host: `${conn.host}:${conn.port}`,
        Authorization: `Bearer ${conn.token}`,
        ...(hasBody ? { "content-type": "application/json" } : {}),
      },
      ...(hasBody ? { body: JSON.stringify(params.body) } : {}),
      signal: params.signal,
    })
  }

  let conn = params.getCachedConnection() ?? (await params.probeReadyConnection())
  if (!conn) {
    params.onStatePatch({ status: "stopped", daemonPort: null })
    return { ok: false, status: 0, data: null, error: "Hivemind daemon is not running", daemonStatus: "stopped" }
  }

  let res: Response
  try {
    res = await send(conn)
  } catch (err) {
    if (params.signal?.aborted) throw err
    params.clearCachedConnection()
    const refreshed = await params.probeReadyConnection()
    if (!refreshed) {
      const message = sanitizeScrubbedError(
        err instanceof Error ? err.message : String(err),
        "Hivemind daemon connection failed",
        400,
      )
      params.onStatePatch({ status: "stopped", daemonPort: null, lastError: message })
      return { ok: false, status: 0, data: null, error: message, daemonStatus: "stopped" }
    }
    conn = refreshed
    res = await send(conn)
  }

  if (res.status === 401) {
    params.clearCachedConnection()
    const refreshed = await params.probeReadyConnection()
    if (refreshed) {
      conn = refreshed
      res = await send(conn)
    }
  }

  const text = await res.text()
  let parsed: Record<string, unknown> | null = null
  if (text.trim().length > 0) {
    try {
      const raw: unknown = JSON.parse(text)
      if (isRecord(raw)) parsed = raw
    } catch {
      // intentional: non-JSON HTTP reply falls back to HTTP status message
    }
  }

  if (!res.ok) {
    const errObj = parsed && isRecord(parsed.error) ? parsed.error : null
    const fallback = `Daemon ${method} ${params.pathname} failed (HTTP ${res.status})`
    const rawMessage = (errObj ? str(errObj, "message") : undefined) ?? fallback
    const message = sanitizeScrubbedError(rawMessage, fallback, 400)
    return {
      ok: false,
      status: res.status,
      data: parsed,
      error: message,
      daemonStatus: res.status === 401 ? "reconnecting" : "running",
    }
  }

  return { ok: true, status: res.status, data: parsed ?? {}, error: null, daemonStatus: "running" }
}

export type PassiveAutoInitOutcome = "registered" | "terminal_fail" | "retryable"

export function classifyPassiveAutoInitOutcome(res: DaemonJsonResult): PassiveAutoInitOutcome {
  if (res.ok) return "registered"
  if (res.daemonStatus !== "running") return "retryable"
  if (res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 408 && res.status !== 429) {
    return "terminal_fail"
  }
  return "retryable"
}

export async function passiveAutoRegisterDirectories(params: {
  readonly rawCandidates: readonly string[]
  readonly projects: readonly Record<string, unknown>[]
  readonly homeDir: string
  readonly userHome: string
  readonly allowAutoRegisterPrefixes?: readonly string[]
  readonly attemptedAutoInitDirs: Set<string>
  readonly inFlightAutoInit: Map<string, Promise<PassiveAutoInitOutcome>>
  readonly fsMod: FsLike
  readonly pathMod: PathLike
  readonly isDisposed: () => boolean
  readonly signal?: AbortSignal
  readonly initRepo: (gitRoot: string) => Promise<PassiveAutoInitOutcome>
}): Promise<boolean> {
  const {
    rawCandidates,
    projects,
    homeDir,
    userHome,
    allowAutoRegisterPrefixes,
    attemptedAutoInitDirs,
    inFlightAutoInit,
    fsMod,
    pathMod,
    isDisposed,
    signal,
    initRepo,
  } = params
  if (isDisposed() || signal?.aborted || rawCandidates.length === 0) return false
  const ignoredPaths = readIgnoredReposSyncDi(homeDir, fsMod, pathMod)
  const seenRoots = new Set<string>()
  let didRegister = false
  let processed = 0

  for (const rawDir of rawCandidates) {
    if (isDisposed() || signal?.aborted || processed >= MAX_OPEN_DIRECTORIES) break
    const cleanDir = rawDir.trim()
    if (!cleanDir || cleanDir === "/") continue
    processed += 1
    if (matchProjectWithRealpathDi(projects, cleanDir, fsMod)) continue
    const normCandidate = normalizeRepoFilterPathDi(cleanDir, fsMod, pathMod)
    if (!normCandidate || attemptedAutoInitDirs.has(normCandidate)) continue
    if (isAutoRegisterExcludedPathDi(cleanDir, allowAutoRegisterPrefixes, fsMod, pathMod)) continue
    if (isIgnoredRepoPathDi(cleanDir, ignoredPaths, fsMod, pathMod)) continue
    const gitRoot = findEnclosingGitRootDi(cleanDir, userHome, allowAutoRegisterPrefixes, fsMod, pathMod)
    if (!gitRoot) {
      addBoundedSetEntry(attemptedAutoInitDirs, normCandidate)
      continue
    }
    if (seenRoots.has(gitRoot) || attemptedAutoInitDirs.has(gitRoot)) continue
    if (isIgnoredRepoPathDi(gitRoot, ignoredPaths, fsMod, pathMod)) continue
    if (matchProjectWithRealpathDi(projects, gitRoot, fsMod)) continue
    seenRoots.add(gitRoot)
    let sharedPromise = inFlightAutoInit.get(gitRoot)
    if (!sharedPromise) {
      const created = Promise.resolve()
        .then(() => initRepo(gitRoot))
        .catch((): PassiveAutoInitOutcome => "retryable")
        .then((resOutcome): PassiveAutoInitOutcome => {
          if (resOutcome === "registered" || resOutcome === "terminal_fail") {
            addBoundedSetEntry(attemptedAutoInitDirs, gitRoot)
          }
          return resOutcome
        })
        .finally(() => {
          if (inFlightAutoInit.get(gitRoot) === created) {
            inFlightAutoInit.delete(gitRoot)
          }
        })
      inFlightAutoInit.set(gitRoot, created)
      sharedPromise = created
    }
    const outcome = await raceWithAbortSignal(sharedPromise, signal, "retryable")
    if (outcome === "registered" || outcome === "terminal_fail") {
      addBoundedSetEntry(attemptedAutoInitDirs, normCandidate)
      addBoundedSetEntry(attemptedAutoInitDirs, gitRoot)
    }
    if (outcome === "registered") didRegister = true
  }
  return didRegister
}
