import { spawn } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import { NotAGitRepoError, ValidationError } from "../core/index.ts"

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
}

export interface DaemonFetchOptions extends DaemonCallOptions {
  readonly method?: "GET" | "POST" | "PUT" | "DELETE"
  readonly body?: unknown
  readonly headers?: Record<string, string>
  readonly signal?: AbortSignal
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
      signal: AbortSignal.timeout(Math.max(20, options.timeoutMs ?? 100)),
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

export async function ensureDaemonRunning(
  options: EnsureDaemonOptions = {},
): Promise<DaemonConnectionInfo> {
  const existing = await discoverDaemon(options)
  if (existing) return existing

  const homeDir = resolveDaemonHomeDir(options.homeDir)
  let cmd: string
  let args: string[]

  if (options.spawnCommand && options.spawnCommand.length > 0) {
    cmd = options.spawnCommand[0]!
    args = [...options.spawnCommand.slice(1)]
  } else {
    const daemonEntry = path.resolve(import.meta.dir, "index" + ".ts")
    if (existsSync(daemonEntry)) {
      cmd = process.execPath
      args = ["run", daemonEntry, "--home", homeDir]
    } else {
      cmd = "hivemind"
      args = ["daemon", "start", "--home", homeDir]
    }
  }

  const child = spawn(cmd, args, {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, HIVEMIND_HOME: homeDir },
  })
  child.unref()

  const deadline = Date.now() + Math.max(500, options.startTimeoutMs ?? 5000)
  while (Date.now() < deadline) {
    const info = await discoverDaemon({ homeDir, timeoutMs: options.timeoutMs ?? 100 })
    if (info) return info
    await new Promise((resolve) => setTimeout(resolve, 40))
  }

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
  })
}

export async function listMcpTools(options: DaemonCallOptions = {}): Promise<McpToolDescriptor[]> {
  let conn = await resolveConnection(options)
  let res: Response
  try {
    res = await postMcpRpc(conn, "tools/list")
  } catch (err) {
    invalidateConnectionCache(options.homeDir)
    const refreshed = await discoverDaemon(options)
    if (!refreshed) throw err
    conn = refreshed
    res = await postMcpRpc(conn, "tools/list")
  }
  if (res.status === 401) {
    invalidateConnectionCache(options.homeDir)
    const refreshed = await discoverDaemon(options)
    if (refreshed) {
      conn = refreshed
      res = await postMcpRpc(conn, "tools/list")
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
  let conn = await resolveConnection(options)
  let res: Response
  try {
    res = await postMcpRpc(conn, "tools/call", { name: toolName, arguments: args })
  } catch (err) {
    invalidateConnectionCache(options.homeDir)
    const refreshed = await discoverDaemon(options)
    if (!refreshed) throw err
    conn = refreshed
    res = await postMcpRpc(conn, "tools/call", { name: toolName, arguments: args })
  }
  if (res.status === 401) {
    invalidateConnectionCache(options.homeDir)
    const refreshed = await discoverDaemon(options)
    if (refreshed) {
      conn = refreshed
      res = await postMcpRpc(conn, "tools/call", { name: toolName, arguments: args })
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
      signal: options.signal,
    })
  }

  let conn = await resolveConnection(options)
  let res: Response
  try {
    res = await send(conn)
  } catch (err) {
    invalidateConnectionCache(options.homeDir)
    const refreshed = await discoverDaemon(options)
    if (!refreshed) throw err
    conn = refreshed
    res = await send(conn)
  }

  if (res.status === 401) {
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
  const baseDelay = Math.max(50, Math.trunc(options.reconnectDelayMs ?? 250))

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
      const conn = await discoverDaemon({ homeDir: options.homeDir, timeoutMs: 150 })
      if (!conn) {
        options.onStatusChange?.("reconnecting")
        await new Promise((r) => setTimeout(r, Math.min(5000, baseDelay * Math.pow(2, Math.min(attempt, 4)))))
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
        if (res.status === 401 || !res.ok || !res.body) {
          attempt += 1
          options.onStatusChange?.("reconnecting")
          await new Promise((r) => setTimeout(r, Math.min(2000, baseDelay * attempt)))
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
        await new Promise((r) => setTimeout(r, Math.min(5000, baseDelay * Math.pow(2, Math.min(attempt, 4)))))
      }
    }
    options.onStatusChange?.("closed")
  }

  void runLoop()

  return {
    close(): void {
      if (closed) return
      closed = true
      activeAbort?.abort()
    },
    isClosed(): boolean {
      return closed
    },
  }
}
