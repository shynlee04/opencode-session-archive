import { spawn } from "node:child_process"
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import {
  NotAGitRepoError,
  ValidationError,
  type BlankSessionPulse,
  type BlankSessionTrajectoryState,
  type PalaceHall,
  type RecentHumanSessionSummary,
  type SessionTrajectory,
  type TrajectoryCanvasGraph,
} from "../core/index.ts"

export interface DaemonConnectionInfo {
  readonly pid: number
  readonly host: string
  readonly port: number
  readonly tokenFile: string
  readonly token: string
  readonly baseUrl: string
  readonly version: string
  readonly startedAt: number
}

export interface DaemonDiscoveryOptions {
  readonly homeDir?: string
  readonly timeoutMs?: number
}

export interface EnsureDaemonOptions extends DaemonDiscoveryOptions {
  readonly spawnCommand?: readonly string[]
  readonly startTimeoutMs?: number
}

export interface DaemonCallOptions extends DaemonDiscoveryOptions {
  readonly autoStart?: boolean
  readonly signal?: AbortSignal
}

export interface DaemonFetchOptions extends DaemonCallOptions {
  readonly method?: "GET" | "POST" | "PUT" | "DELETE"
  readonly body?: unknown
  readonly headers?: Record<string, string>
}

export interface McpToolDescriptor {
  readonly name: string
  readonly description?: string
  readonly inputSchema?: Record<string, unknown>
  readonly _meta?: Record<string, unknown>
}

export interface DaemonSseEvent {
  readonly id?: string
  readonly event: string
  readonly data: string
}

export interface SubscribeDaemonEventsOptions {
  readonly homeDir?: string
  readonly onEvent?: (event: DaemonSseEvent) => void
  readonly onHeartbeat?: () => void
  readonly onResync?: (reason: string) => void
  readonly onError?: (error: Error) => void
  readonly onStatusChange?: (status: "connected" | "reconnecting" | "closed") => void
  readonly reconnectDelayMs?: number
}

export interface DaemonEventSubscription {
  close(): void
  isClosed(): boolean
}

export function resolveDaemonHomeDir(homeDirOverride?: string): string {
  const raw = homeDirOverride?.trim() || process.env.HIVEMIND_HOME?.trim()
  if (raw) return path.resolve(raw)
  return path.join(homedir(), ".hivemind")
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM"
  }
}

export async function discoverDaemon(
  options: DaemonDiscoveryOptions = {},
): Promise<DaemonConnectionInfo | null> {
  const homeDir = resolveDaemonHomeDir(options.homeDir)
  connectionCache.delete(homeDir)
  const descPath = path.join(homeDir, "daemon.json")
  if (!existsSync(descPath)) return null

  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(readFileSync(descPath, "utf8")) as Record<string, unknown>
  } catch {
    // intentional: unreadable or corrupted daemon.json treated as stopped daemon
    return null
  }

  const pid = typeof parsed.pid === "number" ? parsed.pid : -1
  const host = typeof parsed.host === "string" ? parsed.host : ""
  const port = typeof parsed.port === "number" ? parsed.port : -1
  const tokenFile = typeof parsed.token_file === "string" ? parsed.token_file : path.join(homeDir, "token")
  if (host !== "127.0.0.1" || !Number.isInteger(port) || port <= 0 || !isPidAlive(pid)) {
    return null
  }
  if (!existsSync(tokenFile)) return null
  let token = ""
  try {
    token = readFileSync(tokenFile, "utf8").trim()
  } catch {
    // intentional: unreadable token file treated as unavailable daemon
    return null
  }
  if (!token) return null

  const baseUrl = `http://${host}:${port}`
  try {
    const res = await fetch(`${baseUrl}/health`, {
      method: "GET",
      headers: { Host: `${host}:${port}` },
      signal: AbortSignal.timeout(Math.max(20, options.timeoutMs ?? DEFAULT_DISCOVER_TIMEOUT_MS)),
    })
    if (!res.ok) return null
    const health = (await res.json()) as { ok?: boolean; pid?: number }
    if (health?.ok !== true || health.pid !== pid) return null
  } catch {
    // intentional: failed /health probe means daemon is stale or unreachable
    return null
  }

  const info: DaemonConnectionInfo = {
    pid,
    host,
    port,
    tokenFile,
    token,
    baseUrl,
    version: typeof parsed.version === "string" ? parsed.version : "0.0.0",
    startedAt: typeof parsed.started_at === "number" ? parsed.started_at : 0,
  }
  connectionCache.set(homeDir, { info, cachedAt: Date.now() })
  return info
}

const connectionCache = new Map<string, { info: DaemonConnectionInfo; cachedAt: number }>()
const CONNECTION_CACHE_TTL_MS = 2_000
const DEFAULT_DISCOVER_TIMEOUT_MS = 1_000
const DEFAULT_RPC_TIMEOUT_MS = 30_000
const DEFAULT_FETCH_TIMEOUT_MS = 60_000

function trustedBinaryDirs(): string[] {
  const home = process.env.HOME?.trim() || homedir()
  return [
    path.join(home, ".bun", "bin"),
    path.join(home, ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    path.join(home, ".volta", "bin"),
    path.join(home, ".npm-global", "bin"),
  ]
}

const BUN_BINARY_NAME_RE = /^bun(?:\.exe)?$/i

function isRegularFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile()
  } catch {
    // intentional: missing or inaccessible candidate is not a runnable file
    return false
  }
}

export function isBunBinaryPath(execPath: string): boolean {
  if (!execPath || !isRegularFile(execPath)) return false
  if (!BUN_BINARY_NAME_RE.test(path.basename(execPath))) return false
  try {
    return BUN_BINARY_NAME_RE.test(path.basename(realpathSync(execPath)))
  } catch {
    // intentional: unresolvable realpath fails closed so compiled host binaries are never treated as bun
    return false
  }
}

function buildLaunchdSafePath(existingPath: string | undefined): string {
  const seen = new Set<string>()
  const dirs: string[] = []
  const addDir = (dir: string): void => {
    const trimmed = dir.trim()
    if (!trimmed || !path.isAbsolute(trimmed) || seen.has(trimmed)) return
    seen.add(trimmed)
    dirs.push(trimmed)
  }
  for (const part of (existingPath ?? "").split(path.delimiter)) addDir(part)
  for (const dir of trustedBinaryDirs()) addDir(dir)
  addDir("/usr/bin")
  addDir("/bin")
  return dirs.join(path.delimiter)
}

function findExecutableInDirs(
  binName: string,
  extraPath: string | undefined,
  includeTrustedDirs = true,
): string | null {
  const searchDirs = includeTrustedDirs ? [...trustedBinaryDirs()] : []
  for (const part of (extraPath ?? "").split(path.delimiter)) {
    const trimmed = part.trim()
    if (!trimmed || !path.isAbsolute(trimmed)) continue
    if (!searchDirs.includes(trimmed)) searchDirs.push(trimmed)
  }
  for (const dir of searchDirs) {
    const candidate = path.join(dir, binName)
    if (isRegularFile(candidate)) return candidate
  }
  return null
}

function isOwnSourceDaemonDir(dir: string): boolean {
  if (typeof process.versions.bun !== "string") return false
  if (path.basename(dir) !== "daemon") return false
  if (path.basename(path.dirname(dir)) !== "src") return false
  if (!isRegularFile(path.resolve(dir, "lib", "lifecycle.ts"))) return false
  const pkgPath = path.resolve(dir, "..", "..", "package.json")
  if (!isRegularFile(pkgPath)) return false
  try {
    const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as { name?: unknown }
    return parsed.name === "hivemind-substrate"
  } catch {
    // intentional: unreadable package.json means caller is not the source daemon directory
    return false
  }
}

export function resolveAutoStartCommand(
  homeDir: string,
  overrides: {
    readonly execPath?: string
    readonly rawPath?: string
    readonly metaDir?: string
    readonly hivemindBinEnv?: string
    readonly includeTrustedDirs?: boolean
  } = {},
): { readonly cmd: string; readonly args: string[]; readonly envPath: string } {
  const rawPath = overrides.rawPath !== undefined ? overrides.rawPath : process.env.PATH
  const execPath = overrides.execPath ?? process.execPath
  const includeTrustedDirs = overrides.includeTrustedDirs !== false
  const envPath = buildLaunchdSafePath(rawPath)
  const bunBin =
    (typeof process.versions.bun === "string" && isBunBinaryPath(execPath) ? execPath : null) ??
    findExecutableInDirs("bun", rawPath, includeTrustedDirs)

  const metaDir = overrides.metaDir !== undefined ? overrides.metaDir : (typeof import.meta.dir === "string" ? import.meta.dir : "")
  if (metaDir && isOwnSourceDaemonDir(metaDir) && bunBin) {
    const daemonEntry = path.resolve(metaDir, "index" + ".ts")
    if (isRegularFile(daemonEntry)) {
      return { cmd: bunBin, args: ["run", daemonEntry, "--home", homeDir], envPath }
    }
  }

  const envBin = (overrides.hivemindBinEnv !== undefined ? overrides.hivemindBinEnv : process.env.HIVEMIND_BIN)?.trim()
  const hivemindBin =
    (envBin && path.isAbsolute(envBin) && isRegularFile(envBin) ? envBin : null) ??
    findExecutableInDirs("hivemind", rawPath, includeTrustedDirs)

  if (hivemindBin) {
    let realBin = hivemindBin
    try {
      realBin = realpathSync(hivemindBin)
    } catch {
      // intentional: unresolvable symlink falls back to logical path
    }
    if (bunBin && /\.(?:[cm]?[jt]s)$/i.test(realBin)) {
      return { cmd: bunBin, args: ["run", realBin, "daemon", "start", "--home", homeDir], envPath }
    }
    return { cmd: realBin, args: ["daemon", "start", "--home", homeDir], envPath }
  }

  return { cmd: "hivemind", args: ["daemon", "start", "--home", homeDir], envPath }
}

function buildRequestSignal(options: DaemonCallOptions, defaultTimeoutMs: number): AbortSignal {
  const effectiveTimeoutMs = Math.max(
    20,
    Math.trunc(
      options.timeoutMs !== undefined && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
        ? options.timeoutMs
        : defaultTimeoutMs,
    ),
  )
  const timeoutSignal = AbortSignal.timeout(effectiveTimeoutMs)
  if (!options.signal) return timeoutSignal
  return AbortSignal.any([options.signal, timeoutSignal])
}

function isAbortOrTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  return err.name === "AbortError" || err.name === "TimeoutError"
}

export async function ensureDaemonRunning(
  options: EnsureDaemonOptions = {},
): Promise<DaemonConnectionInfo> {
  const existing = await discoverDaemon(options)
  if (existing) return existing

  const homeDir = resolveDaemonHomeDir(options.homeDir)
  let cmd: string
  let args: string[]
  let envPath = buildLaunchdSafePath(process.env.PATH)

  if (options.spawnCommand && options.spawnCommand.length > 0) {
    cmd = options.spawnCommand[0]!
    args = [...options.spawnCommand.slice(1)]
  } else {
    const resolved = resolveAutoStartCommand(homeDir)
    cmd = resolved.cmd
    args = resolved.args
    envPath = resolved.envPath
  }

  const child = spawn(cmd, args, {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, PATH: envPath, HIVEMIND_HOME: homeDir },
  })
  let spawnFailure: Error | null = null
  child.on("error", (err) => {
    spawnFailure = err instanceof Error ? err : new Error(String(err))
  })
  child.on("exit", (code, signal) => {
    if (code !== 0) {
      spawnFailure = new Error(
        `Hivemind daemon failed to start (exit=${code ?? "null"}, signal=${signal ?? "null"}, cmd=${cmd})`,
      )
    }
  })
  child.unref()

  const deadline = Date.now() + Math.max(500, options.startTimeoutMs ?? 5000)
  while (Date.now() < deadline) {
    const info = await discoverDaemon({ homeDir, timeoutMs: options.timeoutMs ?? DEFAULT_DISCOVER_TIMEOUT_MS })
    if (info) return info
    if (spawnFailure) {
      throw spawnFailure
    }
    await new Promise((resolve) => setTimeout(resolve, 40))
  }

  if (spawnFailure) throw spawnFailure
  throw new Error(`Timed out waiting for Hivemind daemon in ${homeDir}`)
}

async function resolveConnection(options: DaemonCallOptions): Promise<DaemonConnectionInfo> {
  const homeDir = resolveDaemonHomeDir(options.homeDir)
  const cached = connectionCache.get(homeDir)
  if (cached && Date.now() - cached.cachedAt < CONNECTION_CACHE_TTL_MS) {
    return cached.info
  }
  if (options.autoStart) {
    return await ensureDaemonRunning(options)
  }
  const info = await discoverDaemon(options)
  if (!info) {
    connectionCache.delete(homeDir)
    throw new Error(`Hivemind daemon is not running in ${homeDir}`)
  }
  return info
}

function invalidateConnectionCache(homeDirOverride?: string): void {
  connectionCache.delete(resolveDaemonHomeDir(homeDirOverride))
}

function mapRpcError(error: { code: number; message: string; data?: { code?: string; field?: string } }): Error {
  if (error.data?.code === "NOT_A_GIT_REPO") {
    return new NotAGitRepoError("", error.message)
  }
  if (error.data?.code === "VALIDATION_ERROR" || error.code === -32602) {
    return new ValidationError(error.message, error.data?.field)
  }
  return new Error(`MCP error [${error.code}]: ${error.message}`)
}

async function postMcpRpc(
  conn: DaemonConnectionInfo,
  method: string,
  params?: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Response> {
  return await fetch(`${conn.baseUrl}/mcp`, {
    method: "POST",
    headers: {
      Host: `${conn.host}:${conn.port}`,
      Authorization: `Bearer ${conn.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      method,
      ...(params ? { params } : {}),
    }),
    signal,
  })
}

export async function listMcpTools(options: DaemonCallOptions = {}): Promise<McpToolDescriptor[]> {
  if (options.signal?.aborted) {
    throw options.signal.reason ?? new DOMException("The operation was aborted.", "AbortError")
  }
  let conn = await resolveConnection(options)
  let res: Response
  try {
    res = await postMcpRpc(conn, "tools/list", undefined, buildRequestSignal(options, DEFAULT_RPC_TIMEOUT_MS))
  } catch (err) {
    if (options.signal?.aborted || isAbortOrTimeoutError(err)) throw err
    invalidateConnectionCache(options.homeDir)
    const refreshed = await discoverDaemon(options)
    if (!refreshed) throw err
    conn = refreshed
    res = await postMcpRpc(conn, "tools/list", undefined, buildRequestSignal(options, DEFAULT_RPC_TIMEOUT_MS))
  }
  if (res.status === 401 && !options.signal?.aborted) {
    invalidateConnectionCache(options.homeDir)
    const refreshed = await discoverDaemon(options)
    if (refreshed) {
      conn = refreshed
      res = await postMcpRpc(conn, "tools/list", undefined, buildRequestSignal(options, DEFAULT_RPC_TIMEOUT_MS))
    }
  }
  if (!res.ok) {
    throw new Error(`MCP tools/list failed with HTTP ${res.status}`)
  }
  const rpc = (await res.json()) as {
    result?: { tools?: McpToolDescriptor[] }
    error?: { code: number; message: string; data?: { code?: string; field?: string } }
  }
  if (rpc.error) throw mapRpcError(rpc.error)
  return rpc.result?.tools ?? []
}

export async function callMcpTool<T = Record<string, unknown>>(
  toolName: string,
  args: Record<string, unknown>,
  options: DaemonCallOptions = {},
): Promise<T> {
  if (options.signal?.aborted) {
    throw options.signal.reason ?? new DOMException("The operation was aborted.", "AbortError")
  }
  let conn = await resolveConnection(options)
  let res: Response
  try {
    res = await postMcpRpc(
      conn,
      "tools/call",
      { name: toolName, arguments: args },
      buildRequestSignal(options, DEFAULT_RPC_TIMEOUT_MS),
    )
  } catch (err) {
    if (options.signal?.aborted || isAbortOrTimeoutError(err)) throw err
    invalidateConnectionCache(options.homeDir)
    const refreshed = await discoverDaemon(options)
    if (!refreshed) throw err
    conn = refreshed
    res = await postMcpRpc(
      conn,
      "tools/call",
      { name: toolName, arguments: args },
      buildRequestSignal(options, DEFAULT_RPC_TIMEOUT_MS),
    )
  }
  if (res.status === 401 && !options.signal?.aborted) {
    invalidateConnectionCache(options.homeDir)
    const refreshed = await discoverDaemon(options)
    if (refreshed) {
      conn = refreshed
      res = await postMcpRpc(
        conn,
        "tools/call",
        { name: toolName, arguments: args },
        buildRequestSignal(options, DEFAULT_RPC_TIMEOUT_MS),
      )
    }
  }
  if (!res.ok) {
    throw new Error(`MCP tools/call(${toolName}) failed with HTTP ${res.status}`)
  }
  const rpc = (await res.json()) as {
    result?: {
      structuredContent?: T
      content?: Array<{ type: string; text?: string }>
    }
    error?: { code: number; message: string; data?: { code?: string; field?: string } }
  }
  if (rpc.error) throw mapRpcError(rpc.error)
  if (rpc.result?.structuredContent !== undefined) {
    return rpc.result.structuredContent
  }
  const text = rpc.result?.content?.[0]?.text ?? "{}"
  return JSON.parse(text) as T
}

export async function fetchDaemonApi<T = unknown>(
  pathname: string,
  options: DaemonFetchOptions = {},
): Promise<T> {
  if (options.signal?.aborted) {
    throw options.signal.reason ?? new DOMException("The operation was aborted.", "AbortError")
  }
  const cleanPath = pathname.startsWith("/") ? pathname : `/${pathname}`
  const method = options.method ?? "GET"
  const send = async (conn: DaemonConnectionInfo): Promise<Response> => {
    const hasBody = options.body !== undefined && method !== "GET"
    return await fetch(`${conn.baseUrl}${cleanPath}`, {
      method,
      headers: {
        Host: `${conn.host}:${conn.port}`,
        Authorization: `Bearer ${conn.token}`,
        ...(hasBody ? { "content-type": "application/json" } : {}),
        ...(options.headers ?? {}),
      },
      ...(hasBody ? { body: typeof options.body === "string" ? options.body : JSON.stringify(options.body) } : {}),
      signal: buildRequestSignal(options, DEFAULT_FETCH_TIMEOUT_MS),
    })
  }

  let conn = await resolveConnection(options)
  let res: Response
  try {
    res = await send(conn)
  } catch (err) {
    if (options.signal?.aborted || isAbortOrTimeoutError(err)) throw err
    invalidateConnectionCache(options.homeDir)
    const refreshed = await discoverDaemon(options)
    if (!refreshed) throw err
    conn = refreshed
    res = await send(conn)
  }

  if (res.status === 401 && !options.signal?.aborted) {
    invalidateConnectionCache(options.homeDir)
    const refreshed = await discoverDaemon(options)
    if (refreshed) {
      conn = refreshed
      res = await send(conn)
    }
  }

  const text = await res.text()
  let parsed: unknown = null
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    // intentional: non-JSON error responses fall back to raw status text below
  }

  if (!res.ok) {
    const errObj = parsed && typeof parsed === "object" ? (parsed as { error?: { message?: string } }).error : undefined
    throw new Error(errObj?.message || `Daemon API ${method} ${cleanPath} failed (${res.status})`)
  }
  return parsed as T
}

export function subscribeDaemonEvents(
  options: SubscribeDaemonEventsOptions = {},
): DaemonEventSubscription {
  let closed = false
  let activeAbort: AbortController | null = null
  let sleepTimer: ReturnType<typeof setTimeout> | null = null
  let sleepResolve: (() => void) | null = null
  const baseDelay = Math.max(50, Math.trunc(options.reconnectDelayMs ?? 250))

  const cancelSleep = (): void => {
    if (sleepTimer !== null) {
      clearTimeout(sleepTimer)
      sleepTimer = null
    }
    if (sleepResolve) {
      const resolve = sleepResolve
      sleepResolve = null
      resolve()
    }
  }

  const sleepInterruptible = (ms: number): Promise<void> => {
    if (closed) return Promise.resolve()
    return new Promise((resolve) => {
      sleepResolve = resolve
      sleepTimer = setTimeout(() => {
        sleepTimer = null
        sleepResolve = null
        resolve()
      }, ms)
      sleepTimer.unref?.()
    })
  }

  const parseAndDispatch = (block: string): void => {
    const lines = block.split(/\r?\n/)
    let eventName = "message"
    let eventId: string | undefined
    const dataLines: string[] = []
    let sawCommentOnly = true

    for (const line of lines) {
      if (line.startsWith(":")) {
        options.onHeartbeat?.()
        continue
      }
      sawCommentOnly = false
      if (line.startsWith("event:")) {
        eventName = line.slice("event:".length).trim() || "message"
      } else if (line.startsWith("id:")) {
        eventId = line.slice("id:".length).trim()
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice("data:".length).trimStart())
      }
    }
    if (sawCommentOnly || dataLines.length === 0) return

    const data = dataLines.join("\n")
    if (eventName === "resync") {
      options.onResync?.(data)
    }
    options.onEvent?.({ id: eventId, event: eventName, data })
  }

  const runLoop = async (): Promise<void> => {
    let attempt = 0
    while (!closed) {
      const conn = await discoverDaemon({ homeDir: options.homeDir, timeoutMs: DEFAULT_DISCOVER_TIMEOUT_MS })
      if (closed) break
      if (!conn) {
        options.onStatusChange?.("reconnecting")
        await sleepInterruptible(Math.min(5000, baseDelay * Math.pow(2, Math.min(attempt, 4))))
        attempt += 1
        continue
      }

      const abort = new AbortController()
      activeAbort = abort
      try {
        const res = await fetch(`${conn.baseUrl}/events`, {
          method: "GET",
          headers: {
            Host: `${conn.host}:${conn.port}`,
            Authorization: `Bearer ${conn.token}`,
            Accept: "text/event-stream",
          },
          signal: abort.signal,
        })
        if (closed) break
        if (res.status === 401 || !res.ok || !res.body) {
          attempt += 1
          options.onStatusChange?.("reconnecting")
          await sleepInterruptible(Math.min(2000, baseDelay * attempt))
          continue
        }

        attempt = 0
        options.onStatusChange?.("connected")
        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ""

        while (!closed) {
          const { done, value } = await reader.read()
          if (done) break
          if (!value) continue
          buffer += decoder.decode(value, { stream: true })
          let sepIdx = buffer.indexOf("\n\n")
          while (sepIdx !== -1) {
            const block = buffer.slice(0, sepIdx)
            buffer = buffer.slice(sepIdx + 2)
            if (block.trim().length > 0) {
              parseAndDispatch(block)
            }
            sepIdx = buffer.indexOf("\n\n")
          }
        }
      } catch (err) {
        if (!closed) {
          options.onError?.(err instanceof Error ? err : new Error(String(err)))
        }
      } finally {
        activeAbort = null
      }

      if (!closed) {
        options.onStatusChange?.("reconnecting")
        attempt += 1
        await sleepInterruptible(Math.min(5000, baseDelay * Math.pow(2, Math.min(attempt, 4))))
      }
    }
    options.onStatusChange?.("closed")
  }

  void runLoop()

  return {
    close(): void {
      if (closed) return
      closed = true
      cancelSleep()
      activeAbort?.abort()
    },
    isClosed(): boolean {
      return closed
    },
  }
}

export interface PalaceSearchParams {
  readonly query: string
  readonly repo?: string
  readonly wing_project_id?: string
  readonly room_id?: string
  readonly hall?: PalaceHall
  readonly include_history?: boolean
  readonly limit?: number
  readonly max_tokens?: number
}

export interface PalaceSearchHitResponse {
  readonly id: string
  readonly kind: string
  readonly wing_project_id: string | null
  readonly room_id: string | null
  readonly hall: PalaceHall | null
  readonly title: string
  readonly snippet: string
  readonly score: number
  readonly relevance_source: "vector" | "bm25" | "trigram"
  readonly badges: readonly string[]
  readonly historical_or_contradicted?: boolean
}

export interface PalaceSearchResponse {
  readonly ok: boolean
  readonly query: string
  readonly mode: "hybrid_vector" | "tier2_offline_fallback"
  readonly embedder_id: string
  readonly embedder_available: boolean
  readonly relevance_gated: boolean
  readonly active_wing_project_id: string | null
  readonly wing_project_id: string | null
  readonly include_history: boolean
  readonly total_hits: number
  readonly hits: readonly PalaceSearchHitResponse[]
  readonly truncated: boolean
  readonly token_estimate: number
}

export interface SessionWarmupParams {
  readonly repo: string
  readonly mode?: "main" | "subagent"
  readonly role?: string
  readonly prompt_hint?: string
  readonly scope_paths?: readonly string[]
  readonly run_id?: string
  readonly max_tokens?: number
}

export interface SessionWarmupResponse {
  readonly ok: boolean
  readonly bootstrapped: boolean
  readonly mode: "main" | "subagent"
  readonly role?: string
  readonly project_id: string
  readonly repo: string
  readonly branch: string
  readonly head_sha: string | null
  readonly receipt: string
  readonly summary_markdown: string
  readonly token_estimate: number
  readonly [key: string]: unknown
}

export interface TraverseControlPlaneParams {
  readonly repo?: string
  readonly mode?: "impact" | "lineage" | "artifacts" | "loops" | "tunnels"
  readonly paths?: readonly string[]
  readonly entity_id?: string
  readonly wing_project_id?: string
  readonly artifact_type?: string
  readonly depth?: number
  readonly limit?: number
  readonly max_tokens?: number
}

export async function searchMemoryPalace(
  params: PalaceSearchParams,
  options: DaemonCallOptions = {},
): Promise<PalaceSearchResponse> {
  return await fetchDaemonApi<PalaceSearchResponse>("/api/search", {
    ...options,
    method: "POST",
    body: params,
  })
}

export async function fetchSessionWarmup(
  params: SessionWarmupParams,
  options: DaemonCallOptions = {},
): Promise<SessionWarmupResponse> {
  return await fetchDaemonApi<SessionWarmupResponse>("/api/warmup", {
    ...options,
    method: "POST",
    body: params,
  })
}

export async function traverseControlPlane<T = Record<string, unknown>>(
  params: TraverseControlPlaneParams,
  options: DaemonCallOptions = {},
): Promise<T> {
  return await callMcpTool<T>("hivemind_traverse", params as unknown as Record<string, unknown>, options)
}

export type SessionTrajectoryApiResponse =
  | ({
      readonly ok: true
      readonly state: "active"
      readonly project_id: string
      readonly session_id: string
      readonly trajectory: SessionTrajectory
      readonly pulse: BlankSessionPulse
      readonly recent_sessions: readonly RecentHumanSessionSummary[]
      readonly canvas: TrajectoryCanvasGraph
    })
  | ({
      readonly ok: true
    } & BlankSessionTrajectoryState)

export interface RecentHumanSessionsFilterParams {
  readonly q?: string
  readonly branch?: string
  readonly module?: string
  readonly stage?: string
  readonly status?: string
  readonly harness?: string
  readonly limit?: number
}

export interface RecentHumanSessionsApiResponse {
  readonly ok: true
  readonly project_id: string
  readonly sessions: readonly RecentHumanSessionSummary[]
  readonly total: number
}

export interface PrefetchModelsParams {
  readonly repo?: string
  readonly offline?: boolean
}

export interface PrefetchModelsResponse {
  readonly ok: boolean
  readonly prefetch_ok: boolean
  readonly cached: boolean
  readonly active_model: string
  readonly onnx_available: boolean
  readonly requeued: number
  readonly embedded: number
  readonly with_vec: number
  readonly total_chunks: number
  readonly error?: string
}

export async function fetchSessionTrajectory(
  projectId: string,
  sessionId: string,
  options: DaemonCallOptions = {},
): Promise<SessionTrajectoryApiResponse> {
  const safeSession = sessionId.trim() || "blank"
  return await fetchDaemonApi<SessionTrajectoryApiResponse>(
    `/api/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(safeSession)}/trajectory`,
    options,
  )
}

export async function fetchRecentHumanSessions(
  projectId: string,
  filters: RecentHumanSessionsFilterParams = {},
  options: DaemonCallOptions = {},
): Promise<RecentHumanSessionsApiResponse> {
  const params = new URLSearchParams()
  if (filters.q) params.set("q", filters.q)
  if (filters.branch) params.set("branch", filters.branch)
  if (filters.module) params.set("module", filters.module)
  if (filters.stage) params.set("stage", filters.stage)
  if (filters.status) params.set("status", filters.status)
  if (filters.harness) params.set("harness", filters.harness)
  if (filters.limit !== undefined) params.set("limit", String(filters.limit))
  const qs = params.toString()
  return await fetchDaemonApi<RecentHumanSessionsApiResponse>(
    `/api/projects/${encodeURIComponent(projectId)}/sessions/recent${qs ? `?${qs}` : ""}`,
    options,
  )
}

export async function prefetchDaemonModels(
  params: PrefetchModelsParams = {},
  options: DaemonCallOptions = {},
): Promise<PrefetchModelsResponse> {
  return await fetchDaemonApi<PrefetchModelsResponse>("/api/models/prefetch", {
    ...options,
    method: "POST",
    body: params,
  })
}
