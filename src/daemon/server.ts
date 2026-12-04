import { randomBytes, timingSafeEqual } from "node:crypto"
import { chmodSync, existsSync, lstatSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import path from "node:path"
import type { Server, ServerWebSocket } from "bun"
import { ValidationError } from "../cli-renderers.ts"
import type { CommitWithOutboxInput } from "../honeycomb/outbox-repo.ts"
import {
  ForbiddenPrivateStoreError,
  OPAQUE_HOOK_METADATA_KEYS,
  dispatchDaemonHandoffRequest,
  findForbiddenPrivateStorePath,
  ingestDaemonAdapterRequest,
  type DaemonAdapterTransports,
} from "./adapters/index.ts"
import {
  createDaemonEffectWorker, type DaemonEffectHandler, type DaemonEffectWorker,
  type DaemonHarnessHookName, type DaemonSequencedEvent, type DaemonWorkerStats,
} from "./effect-worker.ts"
import { createDaemonMcpHandler, type DaemonMcpHandler, type DaemonToolShortName } from "./mcp.ts"
import {
  createDaemonCodeAnalyzer, createDaemonVectorEngine, initDaemonSqlite,
  type DaemonAnalyzerResolution, type DaemonSqliteInitResult, type DaemonVectorEngine,
  type OptionalAstGrepEngine, type OptionalTreeSitterEngine,
} from "./native-engines.ts"

export interface DaemonServerOptions {
  readonly projectRoot: string; readonly sqlitePath?: string; readonly archiveDir?: string; readonly hostDbPath?: string
  readonly host?: string; readonly port?: number; readonly socketPath?: string | null; readonly bearerCredential?: string
  readonly pollIntervalMs?: number; readonly customSqlitePath?: string | null; readonly sqliteVecExtensionPath?: string | null
  readonly ollamaEndpoint?: string; readonly ollamaModel?: string; readonly ollamaTimeoutMs?: number
  readonly fetchImpl?: typeof fetch; readonly preferNativeAnalyzer?: boolean
  readonly loadTreeSitter?: () => Promise<OptionalTreeSitterEngine | null>
  readonly loadAstGrep?: () => Promise<OptionalAstGrepEngine | null>
  readonly customEffectHandlers?: Readonly<Record<string, DaemonEffectHandler>>; readonly holdWriterLock?: boolean
  readonly adapterTransports?: DaemonAdapterTransports
}
export interface DaemonServerStatus {
  readonly ok: true; readonly pid: number; readonly host: string; readonly port: number
  readonly socketPath: string | null; readonly startedAt: string; readonly projectRoot: string
  readonly sqlitePath: string; readonly sqliteInit: DaemonSqliteInitResult
  readonly vectorBackend: "sqlite-vec" | "float32-cosine"
  readonly analyzerTier: DaemonAnalyzerResolution["activeTier"]; readonly loadedEngines: readonly string[]
  readonly degradedCapabilities: readonly string[]; readonly workerStats: DaemonWorkerStats
  readonly latestSequence: number
}
export interface SubstrateDaemonServer {
  readonly host: string; readonly port: number; readonly baseUrl: string; readonly socketPath: string | null
  readonly bearerCredential: string; readonly startedAt: string; readonly sqliteInit: DaemonSqliteInitResult
  readonly vectorEngine: DaemonVectorEngine; readonly analyzerResolution: DaemonAnalyzerResolution
  readonly effectWorker: DaemonEffectWorker; readonly mcpHandler: DaemonMcpHandler
  getStatus(): DaemonServerStatus
  stop(): Promise<void>
}

interface WsClientData { readonly cursor: number; lastSentSeq: number }

const MAX_HTTP_BODY_BYTES = 1024 * 1024
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"])
const VALID_HOOK_HARNESSES = new Set<DaemonHarnessHookName>(["claude", "cursor", "codex"])
const RPC_TOOL_METHODS = new Set<DaemonToolShortName>(["intel", "trace", "recall", "resolve", "valve", "gov"])

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v)
const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } })

function constantTimeMatch(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, "utf8")
  const b = Buffer.from(actual, "utf8")
  return a.length === b.length && timingSafeEqual(a, b)
}

function extractBearerFromRequest(req: Request, url: URL, allowQueryToken: boolean): string | null {
  const authHeader = req.headers.get("authorization")
  if (authHeader) {
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim())
    if (match?.[1]) return match[1].trim()
  }
  if (allowQueryToken) {
    const q = url.searchParams.get("token")
    if (q && q.trim().length > 0) return q.trim()
  }
  return null
}

async function readJsonBody(
  req: Request,
): Promise<{ readonly ok: true; readonly body: unknown } | { readonly ok: false; readonly status: 400 | 413; readonly error: string }> {
  const clHeader = req.headers.get("content-length")
  if (clHeader !== null && /^\d+$/.test(clHeader.trim()) && Number.parseInt(clHeader.trim(), 10) > MAX_HTTP_BODY_BYTES) {
    return { ok: false, status: 413, error: `Request body exceeds ${MAX_HTTP_BODY_BYTES} byte limit` }
  }
  let rawBytes: Uint8Array
  if (!req.body) {
    rawBytes = new Uint8Array(0)
  } else {
    const reader = req.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value) continue
        total += value.byteLength
        if (total > MAX_HTTP_BODY_BYTES) {
          await reader.cancel().catch(() => {})
          return { ok: false, status: 413, error: `Request body exceeds ${MAX_HTTP_BODY_BYTES} byte limit` }
        }
        chunks.push(value)
      }
    } finally {
      reader.releaseLock()
    }
    rawBytes = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) { rawBytes.set(chunk, offset); offset += chunk.byteLength }
  }
  const raw = new TextDecoder().decode(rawBytes)
  if (!raw.trim()) return { ok: true, body: {} }
  try { return { ok: true, body: JSON.parse(raw) } } catch { return { ok: false, status: 400, error: "Request body is not valid JSON" } }
}

function validateHookPayload(
  harness: DaemonHarnessHookName, payload: unknown,
): { readonly ok: true; readonly data: Record<string, unknown> } | { readonly ok: false; readonly error: string; readonly code: string } {
  if (!isRecord(payload)) return { ok: false, code: "invalid_hook_payload", error: "Hook payload must be a JSON object" }
  const forbidden = findForbiddenPrivateStorePath(payload, { opaqueKeys: OPAQUE_HOOK_METADATA_KEYS })
  if (forbidden) return { ok: false, code: "forbidden_private_store", error: forbidden }
  if (harness === "claude" || harness === "cursor") {
    if (typeof payload.hook_event_name !== "string" || payload.hook_event_name.trim().length === 0) {
      return { ok: false, code: "invalid_hook_payload", error: `${harness} hook payload requires non-empty hook_event_name` }
    }
  } else if (typeof payload.method !== "string" || payload.method.trim().length === 0) {
    return { ok: false, code: "invalid_hook_payload", error: "codex hook payload requires non-empty method" }
  }
  return { ok: true, data: payload }
}

function assertSafeSocketPath(socketPath: string): void {
  try {
    const st = lstatSync(socketPath)
    if (!st.isSocket()) {
      throw new ValidationError(`substrate-daemon: refusing to overwrite non-socket file at "${socketPath}"`, { field: "socketPath" })
    }
  } catch (err) {
    if (err instanceof ValidationError) throw err
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err
  }
}

function unlinkSocketOnly(filePath: string | null): void {
  if (!filePath) return
  try {
    if (lstatSync(filePath).isSocket()) unlinkSync(filePath)
  } catch {}
}

function unlinkFileSafe(filePath: string | null): void {
  if (!filePath) return
  try { if (existsSync(filePath)) unlinkSync(filePath) } catch {}
}

export async function startSubstrateDaemonServer(options: DaemonServerOptions): Promise<SubstrateDaemonServer> {
  const host = (options.host ?? "127.0.0.1").trim()
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new ValidationError(`substrate-daemon must bind strictly to loopback (127.0.0.1 | localhost | ::1); refused "${host}"`, { field: "host" })
  }
  const requestedPort = options.port ?? 0
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
    throw new ValidationError(`Invalid daemon port "${String(options.port)}"; expected integer in [0, 65535]`, { field: "port" })
  }

  const projectRoot = path.resolve(options.projectRoot)
  const archiveDir = options.archiveDir ? path.resolve(options.archiveDir) : path.join(projectRoot, ".session-archive")
  const sqlitePath = options.sqlitePath ? path.resolve(options.sqlitePath) : path.join(archiveDir, "index.sqlite")
  const socketPath = options.socketPath ? path.resolve(options.socketPath) : null
  if (socketPath) assertSafeSocketPath(socketPath)

  // CRITICAL: Initialize custom SQLite BEFORE opening any Database handle in the daemon process.
  const sqliteInit = initDaemonSqlite(options.customSqlitePath !== undefined ? { customSqlitePath: options.customSqlitePath } : undefined)
  const analyzerResolution = await createDaemonCodeAnalyzer({
    preferNative: options.preferNativeAnalyzer, loadTreeSitter: options.loadTreeSitter, loadAstGrep: options.loadAstGrep,
  })
  const effectWorker = createDaemonEffectWorker({
    sqlitePath, projectRoot, pollIntervalMs: options.pollIntervalMs ?? 40,
    analyzer: analyzerResolution.analyzer, customHandlers: options.customEffectHandlers, holdWriterLock: options.holdWriterLock,
  })
  const vectorEngine = createDaemonVectorEngine({
    sqliteInit, sqliteVecExtensionPath: options.sqliteVecExtensionPath, db: effectWorker.db,
    ollamaEndpoint: options.ollamaEndpoint, ollamaModel: options.ollamaModel,
    ollamaTimeoutMs: options.ollamaTimeoutMs, fetchImpl: options.fetchImpl,
  })

  const combinedDegraded = (): readonly string[] => [
    ...new Set([...sqliteInit.degradedCapabilities, ...vectorEngine.degradedCapabilities, ...analyzerResolution.degradedCapabilities]),
  ]
  const mcpHandler = createDaemonMcpHandler({
    projectRoot, indexDbPath: sqlitePath, archiveDir, hostDbPath: options.hostDbPath, degradedCapabilities: combinedDegraded,
  })
  const bearerCredential = options.bearerCredential?.trim() || randomBytes(32).toString("hex")
  const startedAt = new Date().toISOString()

  const wsClients = new Set<ServerWebSocket<WsClientData>>()
  const unsubscribeEvents = effectWorker.eventLog.subscribe((event: DaemonSequencedEvent) => {
    const frame = JSON.stringify({ type: "event", event })
    for (const ws of wsClients) {
      if (event.sequence <= ws.data.lastSentSeq) continue
      try { ws.send(frame); ws.data.lastSentSeq = event.sequence } catch { wsClients.delete(ws) }
    }
  })

  effectWorker.start()

  let tcpServer: Server<WsClientData> | null = null
  let unixServer: Server<WsClientData> | null = null
  let stopped = false

  const getStatus = (): DaemonServerStatus => ({
    ok: true, pid: process.pid, host, port: tcpServer?.port ?? requestedPort, socketPath, startedAt,
    projectRoot, sqlitePath, sqliteInit, vectorBackend: vectorEngine.backend, analyzerTier: analyzerResolution.activeTier,
    loadedEngines: analyzerResolution.loadedEngines, degradedCapabilities: combinedDegraded(),
    workerStats: effectWorker.getStats(), latestSequence: effectWorker.eventLog.latestSequence(),
  })

  const handleRpc = async (method: string, req: Request): Promise<Response> => {
    const parsed = await readJsonBody(req)
    if (!parsed.ok) return jsonResponse({ error: parsed.status === 413 ? "payload_too_large" : "invalid_json", message: parsed.error }, parsed.status)
    const params = isRecord(parsed.body) ? parsed.body : {}

    if (method === "status") return jsonResponse(getStatus(), 200)
    if (method === "capabilities") {
      return jsonResponse({
        ok: true, sqliteInit, vectorBackend: vectorEngine.backend, analyzerTier: analyzerResolution.activeTier,
        loadedEngines: analyzerResolution.loadedEngines, degradedCapabilities: combinedDegraded(),
      }, 200)
    }
    if (method === "events.since") {
      const cursor = typeof params.cursor === "number" && Number.isFinite(params.cursor) ? Math.max(0, Math.floor(params.cursor)) : 0
      const limit = typeof params.limit === "number" && Number.isFinite(params.limit) ? Math.max(1, Math.floor(params.limit)) : 500
      return jsonResponse({ ok: true, cursor, latestSequence: effectWorker.eventLog.latestSequence(), events: effectWorker.eventLog.since(cursor, limit) }, 200)
    }
    if (method === "enqueue") {
      const commandKind = typeof params.commandKind === "string" && params.commandKind.trim() ? params.commandKind.trim() : "daemon.rpc_enqueue"
      const input: CommitWithOutboxInput = {
        commandKind,
        idempotencyKey: typeof params.idempotencyKey === "string" ? params.idempotencyKey : null,
        effects: (Array.isArray(params.effects) ? params.effects : []).filter(isRecord).map((e) => ({
          effectType: String(e.effectType ?? ""), dedupKey: String(e.dedupKey ?? ""), payload: e.payload ?? {},
        })),
      }
      try {
        const res = await effectWorker.enqueueCommand(input)
        if (params.drain === true) await effectWorker.drainAll(100)
        return jsonResponse({ ok: true, commandId: res.commandId, deduplicated: res.deduplicated, effectCount: res.effects.length }, 202)
      } catch (err) {
        return jsonResponse({ error: "validation_error", message: err instanceof Error ? err.message : String(err) }, 400)
      }
    }
    if (method === "handoff") {
      try {
        const res = await dispatchDaemonHandoffRequest(params, {
          defaultWorktreeRoot: projectRoot,
          transports: options.adapterTransports,
        })
        const status = res.ok ? 200 : res.mode === "refused_quarantined" ? 403 : res.mode === "refused_invalid_packet" ? 400 : 502
        await effectWorker.runWrite(() =>
          effectWorker.eventLog.append("rpc.executed", { method: "handoff", ok: res.ok, mode: res.mode, harnessId: res.harnessId }),
        ).catch(() => {})
        return jsonResponse(res, status)
      } catch (err) {
        if (err instanceof ForbiddenPrivateStoreError) {
          return jsonResponse({ error: err.code, code: err.code, message: err.message }, 400)
        }
        if (err instanceof ValidationError) {
          return jsonResponse({ error: "validation_error", field: err.field, message: err.message }, 400)
        }
        return jsonResponse({ error: "internal_error", message: err instanceof Error ? err.message : String(err) }, 500)
      }
    }
    if (method === "adapters.ingest") {
      try {
        const res = await effectWorker.runWrite((database) => ingestDaemonAdapterRequest(database, projectRoot, params))
        await effectWorker.runWrite(() =>
          effectWorker.eventLog.append("rpc.executed", {
            method: "adapters.ingest", harness: res.harness,
            sessionsUpserted: res.persisted.sessionsUpserted, itemsUpserted: res.persisted.itemsUpserted,
          }),
        ).catch(() => {})
        return jsonResponse(res, 200)
      } catch (err) {
        if (err instanceof ForbiddenPrivateStoreError) {
          return jsonResponse({ error: err.code, code: err.code, message: err.message }, 400)
        }
        if (err instanceof ValidationError) {
          return jsonResponse({ error: "validation_error", field: err.field, message: err.message }, 400)
        }
        return jsonResponse({ error: "internal_error", message: err instanceof Error ? err.message : String(err) }, 500)
      }
    }
    if (RPC_TOOL_METHODS.has(method as DaemonToolShortName)) {
      try { return jsonResponse(await mcpHandler.dispatchTool(method as DaemonToolShortName, params), 200) }
      catch (err) {
        if (err instanceof ValidationError) return jsonResponse({ error: "validation_error", field: err.field, message: err.message }, 400)
        return jsonResponse({ error: "internal_error", message: err instanceof Error ? err.message : String(err) }, 500)
      }
    }
    return jsonResponse({ error: "unknown_rpc_method", message: `Unknown RPC method "${method}"` }, 404)
  }

  const handleFetch = async (req: Request, srv: Server<WsClientData>): Promise<Response | undefined> => {
    const url = new URL(req.url)
    const { pathname } = url
    if (req.method === "GET" && pathname === "/healthz") return jsonResponse({ ok: true }, 200)

    const isEventsWs = req.method === "GET" && pathname === "/events"
    const supplied = extractBearerFromRequest(req, url, isEventsWs)
    if (!supplied || !constantTimeMatch(bearerCredential, supplied)) return jsonResponse({ error: "unauthorized" }, 401)

    if (isEventsWs) {
      const rawCursor = url.searchParams.get("cursor")
      let cursor = 0
      if (rawCursor !== null && rawCursor.trim().length > 0) {
        if (!/^\d+$/.test(rawCursor.trim())) return jsonResponse({ error: "invalid_cursor", message: "cursor must be a non-negative integer" }, 400)
        cursor = Number.parseInt(rawCursor.trim(), 10)
      }
      return srv.upgrade(req, { data: { cursor, lastSentSeq: cursor } })
        ? undefined
        : jsonResponse({ error: "upgrade_required", message: "WebSocket upgrade required on /events" }, 426)
    }
    if (req.method === "GET" && pathname === "/status") return jsonResponse(getStatus(), 200)
    if (req.method === "POST" && pathname === "/mcp") {
      const parsed = await readJsonBody(req)
      if (!parsed.ok) {
        if (parsed.status === 413) return jsonResponse({ error: "payload_too_large", message: parsed.error }, 413)
        return jsonResponse({ jsonrpc: "2.0", id: null, error: { code: -32700, message: parsed.error } }, 400)
      }
      const resp = await mcpHandler.handleRequest(parsed.body)
      return resp === null ? new Response(null, { status: 202 }) : jsonResponse(resp, 200)
    }
    if (req.method === "POST" && pathname.startsWith("/hooks/")) {
      const harness = pathname.slice("/hooks/".length).trim().toLowerCase() as DaemonHarnessHookName
      if (!VALID_HOOK_HARNESSES.has(harness)) return jsonResponse({ error: "unknown_harness", message: `Unsupported hook harness "${harness}"` }, 404)
      const parsed = await readJsonBody(req)
      if (!parsed.ok) return jsonResponse({ error: parsed.status === 413 ? "payload_too_large" : "invalid_json", message: parsed.error }, parsed.status)
      const checked = validateHookPayload(harness, parsed.body)
      if (!checked.ok) return jsonResponse({ error: checked.code, message: checked.error }, 400)
      const queued = await effectWorker.enqueueHookEvent(harness, checked.data, req.headers.get("x-idempotency-key")?.trim() || undefined)
      return jsonResponse({ ok: true, harness, commandId: queued.commandId, effectId: queued.effectId, sequence: queued.event.sequence }, 202)
    }
    if (req.method === "POST" && pathname.startsWith("/rpc/")) return handleRpc(pathname.slice("/rpc/".length).trim(), req)
    return jsonResponse({ error: "not_found" }, 404)
  }

  const websocketHandlers = {
    open(ws: ServerWebSocket<WsClientData>) {
      wsClients.add(ws)
      const currentLatest = effectWorker.eventLog.latestSequence()
      const cursorReset = ws.data.cursor > currentLatest
      ws.data.lastSentSeq = Math.min(ws.data.cursor, currentLatest)
      for (const ev of effectWorker.eventLog.since(ws.data.cursor, 2000)) {
        if (ev.sequence <= ws.data.lastSentSeq) continue
        ws.send(JSON.stringify({ type: "event", event: ev }))
        ws.data.lastSentSeq = ev.sequence
      }
      ws.send(JSON.stringify({
        type: "replay_complete",
        cursor: ws.data.cursor,
        cursorReset,
        latestSequence: effectWorker.eventLog.latestSequence(),
      }))
    },
    message(ws: ServerWebSocket<WsClientData>, rawMessage: string | Buffer) {
      try {
        const msg = JSON.parse(String(rawMessage)) as { type?: string; cursor?: number }
        if (msg.type === "ping") ws.send(JSON.stringify({ type: "pong", latestSequence: effectWorker.eventLog.latestSequence() }))
        else if (msg.type === "replay" && typeof msg.cursor === "number" && Number.isFinite(msg.cursor)) {
          for (const ev of effectWorker.eventLog.since(Math.max(0, Math.floor(msg.cursor)), 2000)) {
            ws.send(JSON.stringify({ type: "event", event: ev }))
            ws.data.lastSentSeq = Math.max(ws.data.lastSentSeq, ev.sequence)
          }
        }
      } catch {}
    },
    close(ws: ServerWebSocket<WsClientData>) { wsClients.delete(ws) },
  }

  const stop = async (): Promise<void> => {
    if (stopped) return
    stopped = true
    unsubscribeEvents()
    for (const ws of wsClients) { try { ws.close(1001, "daemon shutting down") } catch {} }
    wsClients.clear()
    try { tcpServer?.stop(true) } catch {}
    try { unixServer?.stop(true) } catch {}
    unlinkSocketOnly(socketPath)
    await effectWorker.stop()
  }

  try {
    tcpServer = Bun.serve<WsClientData>({ hostname: host, port: requestedPort, fetch: handleFetch, websocket: websocketHandlers })
    if (socketPath) {
      assertSafeSocketPath(socketPath)
      mkdirSync(path.dirname(socketPath), { recursive: true })
      unlinkSocketOnly(socketPath)
      unixServer = Bun.serve<WsClientData>({ unix: socketPath, fetch: handleFetch, websocket: websocketHandlers })
      chmodSync(socketPath, 0o600)
    }
  } catch (err) {
    await stop()
    throw err
  }

  const boundPort = tcpServer.port ?? requestedPort
  return {
    host, port: boundPort, baseUrl: `http://${host.includes(":") ? `[${host}]` : host}:${boundPort}`, socketPath,
    bearerCredential, startedAt, sqliteInit, vectorEngine, analyzerResolution, effectWorker, mcpHandler, getStatus, stop,
  }
}

if (import.meta.main) {
  const argv = process.argv.slice(2)
  let projectRoot = process.cwd(), stateDir: string | null = null, port = 0, host = "127.0.0.1", socketPath: string | null = null, sqlitePath: string | undefined
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!, next = () => argv[++i] ?? ""
    if (arg === "--project-root") projectRoot = next()
    else if (arg === "--state-dir") stateDir = next()
    else if (arg === "--port") port = Number.parseInt(next(), 10) || 0
    else if (arg === "--host") host = next() || "127.0.0.1"
    else if (arg === "--socket") socketPath = next() || null
    else if (arg === "--db") sqlitePath = next() || undefined
  }
  const daemon = await startSubstrateDaemonServer({ projectRoot, sqlitePath, host, port, socketPath })

  let stateFile: string | null = null
  if (stateDir) {
    mkdirSync(stateDir, { recursive: true })
    const credFile = path.join(stateDir, "daemon.token")
    writeFileSync(credFile, `${daemon.bearerCredential}\n`, { encoding: "utf8", mode: 0o600 })
    try { chmodSync(credFile, 0o600) } catch {}
    stateFile = path.join(stateDir, "daemon.json")
    const tmpPath = `${stateFile}.tmp.${process.pid}`
    writeFileSync(tmpPath, `${JSON.stringify({
      pid: process.pid, host: daemon.host, port: daemon.port, socketPath: daemon.socketPath,
      projectRoot: path.resolve(projectRoot), sqlitePath: daemon.effectWorker.sqlitePath,
      tokenFile: credFile, startedAt: daemon.startedAt, degradedCapabilities: daemon.getStatus().degradedCapabilities,
    }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 })
    renameSync(tmpPath, stateFile)
  }

  const shutdown = async () => { await daemon.stop(); unlinkFileSafe(stateFile); process.exit(0) }
  process.on("SIGTERM", () => void shutdown())
  process.on("SIGINT", () => void shutdown())
}
