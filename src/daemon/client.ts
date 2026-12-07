import { spawn } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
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
import {
  DAEMON_API_VERSION,
  DEFAULT_DAEMON_START_TIMEOUT_MS,
  buildLaunchdSafePath,
  buildRequestSignal,
  isAbortOrTimeoutError,
  isPidAlive,
  recycleStaleDaemonOnce,
  resolveAutoStartCommand,
  resolveDaemonHomeDir,
} from "./lib/client-autostart.ts"

export {
  DAEMON_API_VERSION,
  DAEMON_CAPABILITIES,
  DEFAULT_DAEMON_START_TIMEOUT_MS,
  HIVEMIND_DAEMON_CMD_RE,
  discoverHivemindPackageFromOpenCodeConfig,
  isAutoRegisterExcludedPath,
  isBunBinaryPath,
  isIgnoredRepoPath,
  isVerifiedHivemindDaemonPidForSignal,
  normalizeRepoFilterPath,
  readIgnoredReposSync,
  recycleStaleDaemonOnce,
  resolveAutoStartCommand,
  resolveDaemonHomeDir,
  stripJsoncComments,
  type DaemonCapability,
  type DiscoveredOpenCodePackage,
  type ResolveAutoStartOverrides,
  type VerifyDaemonPidForSignalOptions,
} from "./lib/client-autostart.ts"

export interface DaemonConnectionInfo {
  readonly pid: number
  readonly healthPid?: number
  readonly host: string
  readonly port: number
  readonly tokenFile: string
  readonly token: string
  readonly baseUrl: string
  readonly version: string
  readonly apiVersion: number
  readonly capabilities: readonly string[]
  readonly startedAt: number
}

export interface DaemonDiscoveryOptions {
  readonly homeDir?: string
  readonly timeoutMs?: number
  readonly minApiVersion?: number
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
  let verifiedHealthPid = -1
  let apiVersion = 0
  let capabilities: readonly string[] = []
  try {
    const res = await fetch(`${baseUrl}/health`, {
      method: "GET",
      headers: { Host: `${host}:${port}` },
      signal: AbortSignal.timeout(Math.max(20, options.timeoutMs ?? DEFAULT_DISCOVER_TIMEOUT_MS)),
    })
    if (!res.ok) return null
    const health = (await res.json()) as {
      ok?: boolean
      pid?: number
      api_version?: unknown
      capabilities?: unknown
    }
    if (health?.ok !== true || typeof health.pid !== "number" || health.pid !== pid) return null
    verifiedHealthPid = health.pid
    apiVersion =
      typeof health.api_version === "number" && Number.isFinite(health.api_version) && health.api_version >= 0
        ? Math.trunc(health.api_version)
        : 0
    capabilities = Array.isArray(health.capabilities)
      ? health.capabilities.filter((item): item is string => typeof item === "string")
      : []
  } catch {
    // intentional: failed /health probe means daemon is stale or unreachable
    return null
  }

  if (options.minApiVersion !== undefined && apiVersion < options.minApiVersion) {
    return null
  }

  const info: DaemonConnectionInfo = {
    pid,
    healthPid: verifiedHealthPid,
    host,
    port,
    tokenFile,
    token,
    baseUrl,
    version: typeof parsed.version === "string" ? parsed.version : "0.0.0",
    apiVersion,
    capabilities,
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

export async function ensureDaemonRunning(
  options: EnsureDaemonOptions = {},
): Promise<DaemonConnectionInfo> {
  const requiredApiVersion = options.minApiVersion ?? DAEMON_API_VERSION
  const startTimeoutMs = Math.max(500, options.startTimeoutMs ?? DEFAULT_DAEMON_START_TIMEOUT_MS)
  const existing = await discoverDaemon({
    homeDir: options.homeDir,
    timeoutMs: options.timeoutMs,
  })
  if (existing && existing.apiVersion >= requiredApiVersion) {
    return existing
  }

  const homeDir = resolveDaemonHomeDir(options.homeDir)
  if (existing && existing.apiVersion < requiredApiVersion) {
    await recycleStaleDaemonOnce({
      pid: existing.pid,
      healthPid: existing.healthPid ?? -1,
      apiVersion: existing.apiVersion,
      requiredApiVersion,
      homeDir,
      waitTimeoutMs: startTimeoutMs,
      onCacheClear: () => connectionCache.delete(homeDir),
    })
  }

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

  const deadline = Date.now() + startTimeoutMs
  while (Date.now() < deadline) {
    const info = await discoverDaemon({
      homeDir,
      timeoutMs: options.timeoutMs ?? DEFAULT_DISCOVER_TIMEOUT_MS,
      minApiVersion: requiredApiVersion,
    })
    if (info) return info
    if (spawnFailure) {
      throw spawnFailure
    }
    await new Promise((resolve) => setTimeout(resolve, 40))
  }

  if (spawnFailure) throw spawnFailure
  throw new Error(`Timed out waiting for Hivemind daemon in ${homeDir}`)
}

function requiredApiVersionForCall(options: DaemonCallOptions): number | undefined {
  return options.minApiVersion ?? (options.autoStart ? DAEMON_API_VERSION : undefined)
}

async function resolveConnection(options: DaemonCallOptions): Promise<DaemonConnectionInfo> {
  const homeDir = resolveDaemonHomeDir(options.homeDir)
  const requiredApiVersion = requiredApiVersionForCall(options)
  const cached = connectionCache.get(homeDir)
  if (
    cached &&
    Date.now() - cached.cachedAt < CONNECTION_CACHE_TTL_MS &&
    (requiredApiVersion === undefined || cached.info.apiVersion >= requiredApiVersion)
  ) {
    return cached.info
  }
  if (options.autoStart) {
    return await ensureDaemonRunning({ ...options, minApiVersion: requiredApiVersion })
  }
  const info = await discoverDaemon({ ...options, minApiVersion: requiredApiVersion })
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

async function sendWithAuthRetry(
  options: DaemonCallOptions,
  send: (conn: DaemonConnectionInfo) => Promise<Response>,
): Promise<Response> {
  if (options.signal?.aborted) {
    throw options.signal.reason ?? new DOMException("The operation was aborted.", "AbortError")
  }
  const refreshOpts = { ...options, minApiVersion: requiredApiVersionForCall(options) }
  let conn = await resolveConnection(options)
  let res: Response
  try {
    res = await send(conn)
  } catch (err) {
    if (options.signal?.aborted || isAbortOrTimeoutError(err)) throw err
    invalidateConnectionCache(options.homeDir)
    const refreshed = await discoverDaemon(refreshOpts)
    if (!refreshed) throw err
    conn = refreshed
    res = await send(conn)
  }
  if (res.status === 401 && !options.signal?.aborted) {
    invalidateConnectionCache(options.homeDir)
    const refreshed = await discoverDaemon(refreshOpts)
    if (refreshed) {
      conn = refreshed
      res = await send(conn)
    }
  }
  return res
}

export async function listMcpTools(options: DaemonCallOptions = {}): Promise<McpToolDescriptor[]> {
  const res = await sendWithAuthRetry(options, (conn) =>
    postMcpRpc(conn, "tools/list", undefined, buildRequestSignal(options, DEFAULT_RPC_TIMEOUT_MS)),
  )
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
  const res = await sendWithAuthRetry(options, (conn) =>
    postMcpRpc(
      conn,
      "tools/call",
      { name: toolName, arguments: args },
      buildRequestSignal(options, DEFAULT_RPC_TIMEOUT_MS),
    ),
  )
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
  const cleanPath = pathname.startsWith("/") ? pathname : `/${pathname}`
  const method = options.method ?? "GET"
  const res = await sendWithAuthRetry(options, async (conn) => {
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
  })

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
