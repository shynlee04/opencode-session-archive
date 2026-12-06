import type { Cleanup, IpcProvider, MainContext } from "@opencode/plugin/gui/main"
import { evaluateAutoSplit, type AutoSplitInput } from "../../../core/index.ts"
import {
  DaemonIpc,
  type DaemonBridgeState,
  type DaemonStatus,
  type EvaluateAutoSplitInput,
  type EvaluateAutoSplitResponse,
  type GetOrientChipInput,
  type GetOrientChipResponse,
  type HubResponse,
  type ProjectRefInput,
  type QueryGraphInput,
  type QueryGraphResponse,
  type RunImpactedTestsInput,
  type RunImpactedTestsResponse,
  type RunStageAInitInput,
  type RunStageAInitResponse,
  type SetupReadinessResponse,
  type StageHandoffPacketInput,
  type StageHandoffPacketResponse,
  type StartDaemonResponse,
} from "./ipc-contract.ts"

export interface FsLike {
  existsSync(targetPath: string): boolean
  readFileSync(targetPath: string, encoding: "utf8"): string
}

export interface OsLike {
  homedir(): string
}

export interface PathLike {
  join(...parts: string[]): string
  resolve(...parts: string[]): string
}

export interface SpawnedProcessLike {
  unref(): void
  on?(event: "error", listener: (error: Error) => void): void
}

export interface ChildProcessLike {
  spawn(
    command: string,
    args: readonly string[],
    options: { detached?: boolean; stdio?: "ignore"; env?: Record<string, string | undefined> },
  ): SpawnedProcessLike
}

export interface DaemonMainBridgeDeps {
  readonly fs?: FsLike
  readonly os?: OsLike
  readonly path?: PathLike
  readonly childProcess?: ChildProcessLike
  readonly fetch?: typeof globalThis.fetch
  readonly isPidAlive?: (pid: number) => boolean
  readonly now?: () => number
  readonly versions?: Readonly<Record<string, string | undefined>>
  readonly execPath?: string
  readonly cwd?: string
}

export interface DaemonMainBridgeOptions {
  readonly homeDir?: string
  readonly healthTimeoutMs?: number
  readonly startTimeoutMs?: number
  readonly reconnectDelayMs?: number
  readonly maxReconnectDelayMs?: number
  readonly spawnCommand?: readonly string[]
  readonly deps?: DaemonMainBridgeDeps
}

export interface DaemonMainBridgeHandle {
  readonly provider: IpcProvider<typeof DaemonIpc.spec>
  getState(): DaemonBridgeState
  dispose(): void
}

interface DaemonConnection {
  readonly pid: number
  readonly host: string
  readonly port: number
  readonly token: string
  readonly baseUrl: string
  readonly homeDir: string
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)
const str = (o: Record<string, unknown>, k: string): string | undefined =>
  typeof o[k] === "string" ? o[k] : undefined
const nstr = (o: Record<string, unknown>, k: string): string | null =>
  typeof o[k] === "string" ? o[k] : null
const num = (o: Record<string, unknown>, k: string): number | undefined =>
  typeof o[k] === "number" && Number.isFinite(o[k]) ? o[k] : undefined
const bool = (o: Record<string, unknown>, k: string): boolean | undefined =>
  typeof o[k] === "boolean" ? o[k] : undefined
const recs = (o: Record<string, unknown>, k: string): Record<string, unknown>[] =>
  Array.isArray(o[k]) ? o[k].filter(isRecord) : []
const strs = (o: Record<string, unknown>, k: string): string[] =>
  Array.isArray(o[k]) ? o[k].filter((x): x is string => typeof x === "string") : []

function extractProjectId(input: ProjectRefInput): string | undefined {
  if (typeof input === "string") return input.trim() || undefined
  if (isRecord(input) && typeof input.projectId === "string") return input.projectId.trim() || undefined
  return undefined
}

function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return isRecord(err) && err.code === "EPERM"
  }
}

function makeEmptyHub(daemonStatus: DaemonStatus, error: string | null): HubResponse {
  return {
    ok: false,
    daemonStatus,
    ...(error !== null ? { error } : {}),
    projects: [],
    project: null,
    worktrees: [],
    work_units: [],
    runs: [],
    foreign_run_links: [],
    commit_batches: [],
    deltas: [],
    material_deltas: [],
    noise_deltas: [],
    receipts: [],
    latest_receipt: null,
    receipt_badge: "No receipt",
    closeout_gate: null,
    patterns: [],
    notes: [],
    modules: [],
    docs: [],
    setup: null,
  }
}

function makeOfflineSetup(daemonStatus: DaemonStatus, error: string): SetupReadinessResponse {
  return {
    ok: false,
    daemonStatus,
    error,
    daemon: null,
    projects_count: 0,
    project: null,
    harnesses: [],
    acp_registry: { available: false, entry_count: 0, quarantined_count: 0, v1_verified_count: 0, entries: [] },
  }
}

function toAutoSplitInput(input: EvaluateAutoSplitInput): AutoSplitInput {
  const { projectId: _omit, ...rest } = input
  return rest
}

function mapAutoSplitResponse(
  raw: Record<string, unknown>,
  fallbackInput: EvaluateAutoSplitInput,
): EvaluateAutoSplitResponse {
  const fb = evaluateAutoSplit(toAutoSplitInput(fallbackInput))
  const vRaw = str(raw, "verdict")
  const verdict = vRaw === "stay" || vRaw === "suggest_split" || vRaw === "strong_split" ? vRaw : fb.verdict
  const activeSignals = strs(raw, "activeSignals").filter(
    (s): s is EvaluateAutoSplitResponse["activeSignals"][number] =>
      s === "STALE_RESUMPTION" || s === "WINDOW_FATIGUE" || s === "TOPIC_SWITCH" || s === "MULTI_SLICE_SPLIT",
  )
  const signals = recs(raw, "signals")
    .map((sig): EvaluateAutoSplitResponse["signals"][number] | null => {
      const kind = str(sig, "kind")
      const sev = str(sig, "severity")
      const active = bool(sig, "active")
      const reason = str(sig, "reason")
      if (
        (kind === "STALE_RESUMPTION" ||
          kind === "WINDOW_FATIGUE" ||
          kind === "TOPIC_SWITCH" ||
          kind === "MULTI_SLICE_SPLIT") &&
        (sev === "none" || sev === "moderate" || sev === "hard") &&
        active !== undefined &&
        reason !== undefined
      ) {
        return { kind, active, severity: sev, reason }
      }
      return null
    })
    .filter((s): s is EvaluateAutoSplitResponse["signals"][number] => s !== null)

  const tokenRatio = raw.tokenRatio === null ? null : (num(raw, "tokenRatio") ?? fb.tokenRatio)
  const gitContinuityPacket = isRecord(raw.gitContinuityPacket) ? raw.gitContinuityPacket : { ...fb.gitContinuityPacket }
  const afkPacket = isRecord(raw.afkPacket) ? raw.afkPacket : { ...fb.afkPacket }
  return {
    ok: true,
    verdict,
    activeSignals: signals.length > 0 ? activeSignals : [...fb.activeSignals],
    signals: signals.length > 0 ? signals : [...fb.signals],
    tokenRatio,
    reasons: signals.length > 0 ? strs(raw, "reasons") : [...fb.reasons],
    gitContinuityPacket,
    afkPacket,
    packet: isRecord(raw.packet) ? raw.packet : gitContinuityPacket,
  }
}

function mergeProjectSummaries(
  summaryProjects: readonly Record<string, unknown>[],
  rawProjects: readonly Record<string, unknown>[],
): Record<string, unknown>[] {
  const rawById = new Map<string, Record<string, unknown>>()
  for (const raw of rawProjects) {
    const id = str(raw, "project_id")
    if (id) rawById.set(id, raw)
  }
  const seen = new Set<string>()
  const merged: Record<string, unknown>[] = []
  for (const sp of summaryProjects) {
    const id = str(sp, "project_id")
    const raw = id ? rawById.get(id) : undefined
    if (id) seen.add(id)
    merged.push(raw ? { ...raw, ...sp } : sp)
  }
  for (const raw of rawProjects) {
    const id = str(raw, "project_id")
    if (!id || !seen.has(id)) {
      merged.push(raw)
    }
  }
  return merged
}

function formatOrientMarkdown(payload: Record<string, unknown>): string {
  const repo = str(payload, "repo") ?? "repository"
  const branch = str(payload, "branch") ?? "HEAD"
  const head = str(payload, "head_sha") ?? "unborn"
  const receipt = str(payload, "receipt") ?? "No receipt"
  const lines = [`Orient: ${repo} (${branch} @ ${head}) | ${receipt}`]
  const alert = str(payload, "sibling_overlap_alert")
  if (alert) lines.push(`Alert: ${alert}`)
  const workUnits = recs(payload, "active_work_units")
  if (workUnits.length > 0) {
    lines.push(`WorkUnits: ${workUnits.slice(0, 3).map((w) => str(w, "title") ?? str(w, "id") ?? "unit").join(", ")}`)
  }
  const patterns = recs(payload, "active_patterns")
  if (patterns.length > 0) {
    lines.push(`Patterns: ${patterns.slice(0, 2).map((p) => str(p, "fix_rule") ?? "").filter(Boolean).join("; ")}`)
  }
  return lines.join("\n")
}

export function createDaemonMainBridge(
  ctx: MainContext,
  options: DaemonMainBridgeOptions = {},
): DaemonMainBridgeHandle {
  const fsMod: FsLike = options.deps?.fs ?? require("node:fs")
  const osMod: OsLike = options.deps?.os ?? require("node:os")
  const pathMod: PathLike = options.deps?.path ?? require("node:path")
  const childProcMod: ChildProcessLike = options.deps?.childProcess ?? require("node:child_process")
  const fetchFn = options.deps?.fetch ?? globalThis.fetch
  const isPidAliveFn = options.deps?.isPidAlive ?? defaultIsPidAlive
  const nowFn = options.deps?.now ?? Date.now
  const versionsObj: unknown = options.deps?.versions ?? process.versions
  const execPathStr = options.deps?.execPath ?? process.execPath
  const cwdStr = options.deps?.cwd ?? process.cwd()

  const healthTimeoutMs = Math.max(40, Math.trunc(options.healthTimeoutMs ?? 250))
  const startTimeoutMs = Math.max(250, Math.trunc(options.startTimeoutMs ?? 5000))
  const baseDelayMs = Math.max(20, Math.trunc(options.reconnectDelayMs ?? 200))
  const maxDelayMs = Math.max(baseDelayMs, Math.trunc(options.maxReconnectDelayMs ?? 3000))

  let disposed = false
  let activeAbort: AbortController | null = null
  let waitTimer: ReturnType<typeof setTimeout> | null = null
  let waitResolver: (() => void) | null = null
  let lastConnection: DaemonConnection | null = null

  let currentState: DaemonBridgeState = {
    status: "stopped",
    repoCount: 0,
    runningCount: 0,
    attentionCount: 0,
    daemonPort: null,
    lastError: null,
    updatedAt: nowFn(),
  }

  const resolveHomeDir = (): string => {
    const raw = options.homeDir?.trim() || process.env.HIVEMIND_HOME?.trim()
    return raw ? pathMod.resolve(raw) : pathMod.join(osMod.homedir(), ".hivemind")
  }

  const readDaemonConnection = (): DaemonConnection | null => {
    const homeDir = resolveHomeDir()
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
    return { pid, host, port, token, baseUrl: `http://${host}:${port}`, homeDir }
  }

  const probeDaemon = async (): Promise<DaemonConnection | null> => {
    const conn = readDaemonConnection()
    if (!conn) return null
    try {
      const res = await fetchFn(`${conn.baseUrl}/health`, {
        method: "GET",
        headers: { Host: `${conn.host}:${conn.port}` },
        signal: AbortSignal.timeout(healthTimeoutMs),
      })
      if (!res.ok) return null
      const body: unknown = await res.json()
      if (!isRecord(body) || body.ok !== true) return null
      const remotePid = num(body, "pid")
      if (remotePid !== undefined && remotePid !== conn.pid) return null
      lastConnection = conn
      return conn
    } catch {
      // intentional: unreachable /health endpoint indicates daemon is stopped or rotating
      return null
    }
  }

  const updateState = (patch: Partial<DaemonBridgeState>, notify = true): void => {
    const next: DaemonBridgeState = {
      status: patch.status ?? currentState.status,
      repoCount: patch.repoCount ?? currentState.repoCount,
      runningCount: patch.runningCount ?? currentState.runningCount,
      attentionCount: patch.attentionCount ?? currentState.attentionCount,
      daemonPort: patch.daemonPort !== undefined ? patch.daemonPort : currentState.daemonPort,
      lastError: patch.lastError !== undefined ? patch.lastError : currentState.lastError,
      updatedAt: nowFn(),
    }
    const changed =
      next.status !== currentState.status ||
      next.repoCount !== currentState.repoCount ||
      next.runningCount !== currentState.runningCount ||
      next.attentionCount !== currentState.attentionCount ||
      next.daemonPort !== currentState.daemonPort ||
      next.lastError !== currentState.lastError
    currentState = next
    if (changed && notify && !disposed) provider.changed()
  }

  const wakeSleep = (): void => {
    if (waitTimer !== null) {
      clearTimeout(waitTimer)
      waitTimer = null
    }
    if (waitResolver !== null) {
      const resolve = waitResolver
      waitResolver = null
      resolve()
    }
  }

  const sleepInterruptible = (ms: number): Promise<void> => {
    if (disposed) return Promise.resolve()
    return new Promise((resolve) => {
      waitResolver = resolve
      waitTimer = setTimeout(() => {
        waitTimer = null
        waitResolver = null
        resolve()
      }, ms)
    })
  }

  const requestDaemonJson = async (
    pathname: string,
    opts: { readonly method?: "GET" | "POST"; readonly body?: unknown; readonly signal?: AbortSignal } = {},
  ): Promise<{
    readonly ok: boolean
    readonly status: number
    readonly data: Record<string, unknown> | null
    readonly error: string | null
    readonly daemonStatus: DaemonStatus
  }> => {
    const method = opts.method ?? "GET"
    const send = async (conn: DaemonConnection): Promise<Response> => {
      const hasBody = opts.body !== undefined && method !== "GET"
      return await fetchFn(`${conn.baseUrl}${pathname}`, {
        method,
        headers: {
          Host: `${conn.host}:${conn.port}`,
          Authorization: `Bearer ${conn.token}`,
          ...(hasBody ? { "content-type": "application/json" } : {}),
        },
        ...(hasBody ? { body: JSON.stringify(opts.body) } : {}),
        signal: opts.signal,
      })
    }

    let conn = lastConnection ?? (await probeDaemon())
    if (!conn) {
      updateState({ status: "stopped", daemonPort: null })
      return { ok: false, status: 0, data: null, error: "Hivemind daemon is not running", daemonStatus: "stopped" }
    }

    let res: Response
    try {
      res = await send(conn)
    } catch (err) {
      if (opts.signal?.aborted) throw err
      lastConnection = null
      const refreshed = await probeDaemon()
      if (!refreshed) {
        const message = err instanceof Error ? err.message : String(err)
        updateState({ status: "stopped", daemonPort: null, lastError: message })
        return { ok: false, status: 0, data: null, error: message, daemonStatus: "stopped" }
      }
      conn = refreshed
      res = await send(conn)
    }

    if (res.status === 401) {
      lastConnection = null
      const refreshed = await probeDaemon()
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
      const message =
        (errObj ? str(errObj, "message") : undefined) ?? `Daemon ${method} ${pathname} failed (HTTP ${res.status})`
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

  const refreshCounts = async (): Promise<void> => {
    if (disposed) return
    const res = await requestDaemonJson("/api/projects")
    if (!res.ok || !res.data) return
    const projects = recs(res.data, "projects")
    let runningCount = 0
    let attentionCount = 0
    for (const proj of projects) {
      runningCount += num(proj, "active_runs_count") ?? 0
      const dirty = num(proj, "material_dirty_count") ?? 0
      const stage = str(proj, "init_stage")
      const badge = str(proj, "receipt_badge")
      if (dirty > 0 || stage !== "B_enriched" || badge === "Outdated" || badge === "No receipt") {
        attentionCount += 1
      }
    }
    updateState({ status: "running", repoCount: projects.length, runningCount, attentionCount, lastError: null })
  }

  const resolveProjectIdOrFirst = async (
    explicitId: string | undefined,
    signal?: AbortSignal,
  ): Promise<{
    readonly projectId: string | null
    readonly projects: Record<string, unknown>[]
    readonly error: string | null
    readonly daemonStatus: DaemonStatus
  }> => {
    const listRes = await requestDaemonJson("/api/projects", { signal })
    if (!listRes.ok || !listRes.data) {
      return { projectId: explicitId ?? null, projects: [], error: listRes.error, daemonStatus: listRes.daemonStatus }
    }
    const projects = recs(listRes.data, "projects")
    if (explicitId) return { projectId: explicitId, projects, error: null, daemonStatus: "running" }
    const firstId = projects[0] ? (str(projects[0], "project_id") ?? null) : null
    return { projectId: firstId, projects, error: null, daemonStatus: "running" }
  }

  const parseSseBlock = (block: string): void => {
    let eventName = "message"
    const dataLines: string[] = []
    let sawCommentOnly = true
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith(":")) continue
      sawCommentOnly = false
      if (line.startsWith("event:")) eventName = line.slice("event:".length).trim() || "message"
      else if (line.startsWith("data:")) dataLines.push(line.slice("data:".length).trimStart())
    }
    if (sawCommentOnly || dataLines.length === 0 || disposed) return

    let projectId: string | null = null
    let kind = eventName
    try {
      const parsed: unknown = JSON.parse(dataLines.join("\n"))
      if (isRecord(parsed)) {
        projectId = nstr(parsed, "projectId")
        kind = str(parsed, "kind") ?? kind
      }
    } catch {
      // intentional: non-JSON SSE payload still triggers hubUpdated notification
    }
    provider.emit("hubUpdated", { ...(projectId !== null ? { projectId } : {}), kind, ts: nowFn() })
    void refreshCounts()
  }

  const runSseLoop = async (): Promise<void> => {
    let attempt = 0
    while (!disposed) {
      const conn = await probeDaemon()
      if (!conn) {
        lastConnection = null
        updateState({ status: "stopped", daemonPort: null })
        attempt += 1
        await sleepInterruptible(Math.min(maxDelayMs, baseDelayMs * Math.pow(2, Math.min(attempt - 1, 4))))
        continue
      }

      const abort = new AbortController()
      activeAbort = abort
      try {
        const res = await fetchFn(`${conn.baseUrl}/events`, {
          method: "GET",
          headers: { Host: `${conn.host}:${conn.port}`, Authorization: `Bearer ${conn.token}`, Accept: "text/event-stream" },
          signal: abort.signal,
        })

        if (res.status === 401 || !res.ok || !res.body) {
          lastConnection = null
          attempt += 1
          const msg = res.status === 401 ? "Daemon rejected token (401); refreshing credentials" : `SSE HTTP ${res.status}`
          updateState({ status: "reconnecting", daemonPort: conn.port, lastError: msg })
          const delay = res.status === 401 ? baseDelayMs : Math.min(maxDelayMs, baseDelayMs * Math.pow(2, Math.min(attempt - 1, 4)))
          await sleepInterruptible(delay)
          continue
        }

        attempt = 0
        updateState({ status: "running", daemonPort: conn.port, lastError: null })
        void refreshCounts()

        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ""
        while (!disposed) {
          const { done, value } = await reader.read()
          if (done) break
          if (!value) continue
          buffer += decoder.decode(value, { stream: true })
          let sep = /\r?\n\r?\n/.exec(buffer)
          while (sep !== null) {
            const block = buffer.slice(0, sep.index)
            buffer = buffer.slice(sep.index + sep[0].length)
            if (block.trim().length > 0) parseSseBlock(block)
            sep = /\r?\n\r?\n/.exec(buffer)
          }
        }
      } catch (err) {
        if (!disposed && !abort.signal.aborted) {
          updateState({ status: "reconnecting", lastError: err instanceof Error ? err.message : String(err) })
        }
      } finally {
        if (activeAbort === abort) activeAbort = null
      }

      if (!disposed) {
        lastConnection = null
        attempt += 1
        updateState({ status: "reconnecting" })
        await sleepInterruptible(Math.min(maxDelayMs, baseDelayMs * Math.pow(2, Math.min(attempt - 1, 4))))
      }
    }
  }

  const provider = ctx.provide(DaemonIpc, {
    state: () => currentState,

    async getHub(input, caller): Promise<HubResponse> {
      const resolved = await resolveProjectIdOrFirst(extractProjectId(input), caller.signal)
      if (resolved.error) return makeEmptyHub(resolved.daemonStatus, resolved.error)
      if (!resolved.projectId) {
        const setupRes = await requestDaemonJson("/api/setup", { signal: caller.signal })
        return { ...makeEmptyHub("running", null), ok: true, projects: resolved.projects, setup: setupRes.ok ? setupRes.data : null }
      }
      const hubRes = await requestDaemonJson(`/api/projects/${encodeURIComponent(resolved.projectId)}/hub`, { signal: caller.signal })
      if (!hubRes.ok || !hubRes.data) return makeEmptyHub(hubRes.daemonStatus, hubRes.error)
      const d = hubRes.data
      return {
        ok: true,
        daemonStatus: "running",
        projects: mergeProjectSummaries(resolved.projects, recs(d, "projects")),
        project: isRecord(d.project) ? d.project : null,
        worktrees: recs(d, "worktrees"),
        work_units: recs(d, "work_units"),
        runs: recs(d, "runs"),
        foreign_run_links: recs(d, "foreign_run_links"),
        commit_batches: recs(d, "commit_batches"),
        deltas: recs(d, "deltas"),
        material_deltas: recs(d, "material_deltas"),
        noise_deltas: recs(d, "noise_deltas"),
        receipts: recs(d, "receipts"),
        latest_receipt: isRecord(d.latest_receipt) ? d.latest_receipt : null,
        receipt_badge: str(d, "receipt_badge") ?? "No receipt",
        closeout_gate: isRecord(d.closeout_gate) ? d.closeout_gate : null,
        patterns: recs(d, "patterns"),
        notes: recs(d, "notes"),
        modules: recs(d, "modules"),
        docs: recs(d, "docs"),
        setup: isRecord(d.setup) ? d.setup : null,
      }
    },

    async queryGraph(input: QueryGraphInput, caller): Promise<QueryGraphResponse> {
      const resolved = await resolveProjectIdOrFirst(input.projectId ?? undefined, caller.signal)
      const emptyTables = { exists: false, totalRows: 0, tables: {} }
      if (resolved.error || !resolved.projectId) {
        return { ok: false, exists: false, error: resolved.error ?? "No registered project available", nodes: [], edges: [], ftsHits: [], tableCounts: emptyTables }
      }
      const params = new URLSearchParams()
      if (input.query) params.set("q", input.query)
      if (input.nodeId) params.set("node_id", input.nodeId)
      if (input.depth) params.set("depth", String(input.depth))
      if (input.kinds && input.kinds.length > 0) params.set("kinds", input.kinds.join(","))
      if (input.limit) params.set("limit", String(input.limit))
      const qs = params.toString()
      const res = await requestDaemonJson(`/api/projects/${encodeURIComponent(resolved.projectId)}/graph${qs ? `?${qs}` : ""}`, { signal: caller.signal })
      if (!res.ok || !res.data) {
        return { ok: false, exists: false, error: res.error ?? "Graph query failed", nodes: [], edges: [], ftsHits: [], tableCounts: emptyTables }
      }
      const d = res.data
      const tcRaw = isRecord(d.tableCounts) ? d.tableCounts : {}
      const tablesRaw = isRecord(tcRaw.tables) ? tcRaw.tables : {}
      const tables: Record<string, number> = {}
      for (const [k, v] of Object.entries(tablesRaw)) {
        if (typeof v === "number" && Number.isFinite(v)) tables[k] = v
      }
      return {
        ok: true,
        exists: bool(d, "exists") ?? true,
        nodes: recs(d, "nodes").map((n) => ({
          id: str(n, "id") ?? "",
          kind: str(n, "kind") ?? "unknown",
          projectId: nstr(n, "projectId"),
          title: str(n, "title") ?? "",
          summary: str(n, "summary") ?? "",
          paths: strs(n, "paths"),
          ...(str(n, "status") !== undefined ? { status: str(n, "status") } : {}),
        })),
        edges: recs(d, "edges").map((e) => {
          const edgeSource: "fk" | "graph_edge" = str(e, "source") === "fk" ? "fk" : "graph_edge"
          return {
            src_id: str(e, "src_id") ?? "",
            dst_id: str(e, "dst_id") ?? "",
            edge_kind: str(e, "edge_kind") ?? "",
            source: edgeSource,
            weight: num(e, "weight") ?? 1,
            confidence: num(e, "confidence") ?? 1,
            evidence_ref: nstr(e, "evidence_ref"),
          }
        }),
        ftsHits: recs(d, "ftsHits").map((h) => ({
          entityId: str(h, "entityId") ?? "",
          entityKind: str(h, "entityKind") ?? "",
          projectId: nstr(h, "projectId"),
          title: str(h, "title") ?? "",
          body: str(h, "body") ?? "",
          paths: str(h, "paths") ?? "",
          rank: num(h, "rank") ?? 0,
        })),
        tableCounts: { exists: bool(tcRaw, "exists") ?? true, totalRows: num(tcRaw, "totalRows") ?? 0, tables },
      }
    },

    async runStageAInit(input: RunStageAInitInput, caller): Promise<RunStageAInitResponse> {
      const targetId = input.projectId?.trim() || "bootstrap"
      const res = await requestDaemonJson(`/api/projects/${encodeURIComponent(targetId)}/init`, {
        method: "POST",
        body: { repo_path: input.repoPath, portable: input.portable === true },
        signal: caller.signal,
      })
      if (!res.ok || !res.data) return { ok: false, error: res.error ?? "Stage A deterministic init failed" }
      const d = res.data
      void refreshCounts()
      return {
        ok: true,
        ...(str(d, "project_id") !== undefined ? { project_id: str(d, "project_id") } : {}),
        ...(str(d, "canonical_root") !== undefined ? { canonical_root: str(d, "canonical_root") } : {}),
        ...(str(d, "name") !== undefined ? { name: str(d, "name") } : {}),
        head_sha: nstr(d, "head_sha"),
        ...(str(d, "init_stage") !== undefined ? { init_stage: str(d, "init_stage") } : {}),
        ...(num(d, "worktrees") !== undefined ? { worktrees: num(d, "worktrees") } : {}),
        ...(num(d, "commits_indexed") !== undefined ? { commits_indexed: num(d, "commits_indexed") } : {}),
        ...(num(d, "modules") !== undefined ? { modules: num(d, "modules") } : {}),
        ...(num(d, "cochange_edges") !== undefined ? { cochange_edges: num(d, "cochange_edges") } : {}),
        ...(num(d, "repo_docs") !== undefined ? { repo_docs: num(d, "repo_docs") } : {}),
        ...(num(d, "deltas") !== undefined ? { deltas: num(d, "deltas") } : {}),
      }
    },

    async evaluateAutoSplit(input: EvaluateAutoSplitInput, caller): Promise<EvaluateAutoSplitResponse> {
      const projectId = input.projectId?.trim()
      if (projectId) {
        const res = await requestDaemonJson(`/api/projects/${encodeURIComponent(projectId)}/autosplit`, {
          method: "POST",
          body: toAutoSplitInput(input),
          signal: caller.signal,
        })
        if (res.ok && res.data) return mapAutoSplitResponse(res.data, input)
      }
      const local = evaluateAutoSplit(toAutoSplitInput(input))
      return {
        ok: true,
        verdict: local.verdict,
        activeSignals: [...local.activeSignals],
        signals: [...local.signals],
        tokenRatio: local.tokenRatio,
        reasons: [...local.reasons],
        gitContinuityPacket: { ...local.gitContinuityPacket },
        afkPacket: { ...local.afkPacket },
        packet: { ...local.packet },
      }
    },

    async startDaemon(_input, caller): Promise<StartDaemonResponse> {
      const existing = await probeDaemon()
      if (existing) {
        updateState({ status: "running", daemonPort: existing.port, lastError: null })
        wakeSleep()
        return { ok: true, status: "running", port: existing.port, pid: existing.pid }
      }
      const homeDir = resolveHomeDir()
      const devCli = pathMod.resolve(cwdStr, "src", "cli", "index.ts")
      const hasCustomSpawn = Boolean(options.spawnCommand && options.spawnCommand.length > 0)
      const userHome = osMod.homedir()
      const bunFallback = pathMod.join(userHome, ".bun", "bin", "bun")
      const hivemindFallback = pathMod.join(userHome, ".bun", "bin", "hivemind")
      const isBunRuntime = isRecord(versionsObj) && typeof versionsObj.bun === "string"
      const bunCmd = isBunRuntime ? execPathStr : fsMod.existsSync(bunFallback) ? bunFallback : "bun"
      const hivemindCmd = fsMod.existsSync(hivemindFallback) ? hivemindFallback : "hivemind"
      const hasDevCli = !hasCustomSpawn && fsMod.existsSync(devCli)

      const cmd = hasCustomSpawn
        ? options.spawnCommand![0]!
        : hasDevCli
          ? bunCmd
          : hivemindCmd
      const args = hasCustomSpawn
        ? [...options.spawnCommand!.slice(1)]
        : hasDevCli
          ? ["run", devCli, "daemon", "start", "--home", homeDir]
          : ["daemon", "start", "--home", homeDir]

      let spawnError: string | null = null
      try {
        const child = childProcMod.spawn(cmd, args, {
          detached: true,
          stdio: "ignore",
          env: { ...process.env, HIVEMIND_HOME: homeDir },
        })
        child.on?.("error", (err) => {
          spawnError = err.message
        })
        child.unref()
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        updateState({ status: "error", lastError: message })
        return { ok: false, status: "error", port: null, pid: null, error: message }
      }

      const deadline = nowFn() + startTimeoutMs
      while (!disposed && !caller.signal.aborted && nowFn() < deadline) {
        if (spawnError) {
          updateState({ status: "error", lastError: spawnError })
          return { ok: false, status: "error", port: null, pid: null, error: spawnError }
        }
        const live = await probeDaemon()
        if (live) {
          updateState({ status: "running", daemonPort: live.port, lastError: null })
          wakeSleep()
          void refreshCounts()
          return { ok: true, status: "running", port: live.port, pid: live.pid }
        }
        await new Promise((resolve) => setTimeout(resolve, 40))
      }

      const timeoutMsg = spawnError ?? `Timed out waiting for Hivemind daemon in ${homeDir}`
      updateState({ status: "stopped", daemonPort: null, lastError: timeoutMsg })
      return { ok: false, status: "stopped", port: null, pid: null, error: timeoutMsg }
    },

    async getSetupReadiness(input, caller): Promise<SetupReadinessResponse> {
      const requestedId = extractProjectId(input)
      const setupRes = await requestDaemonJson("/api/setup", { signal: caller.signal })
      if (!setupRes.ok || !setupRes.data) {
        return makeOfflineSetup(setupRes.daemonStatus, setupRes.error ?? "Daemon is not running")
      }
      const d = setupRes.data
      let selectedProject: Record<string, unknown> | null = null
      if (requestedId) {
        const projRes = await requestDaemonJson("/api/projects", { signal: caller.signal })
        if (projRes.ok && projRes.data) {
          selectedProject = recs(projRes.data, "projects").find((p) => str(p, "project_id") === requestedId) ?? null
        }
      }
      const acpRaw = isRecord(d.acp_registry) ? d.acp_registry : {}
      return {
        ok: true,
        daemonStatus: "running",
        daemon: isRecord(d.daemon) ? d.daemon : null,
        projects_count: num(d, "projects_count") ?? 0,
        project: selectedProject,
        harnesses: recs(d, "harnesses").map((h) => ({
          harness: str(h, "harness") ?? "",
          config_path: str(h, "config_path") ?? "",
          exists: bool(h, "exists") ?? false,
          wired: bool(h, "wired") ?? false,
        })),
        acp_registry: {
          available: bool(acpRaw, "available") ?? false,
          entry_count: num(acpRaw, "entry_count") ?? 0,
          quarantined_count: num(acpRaw, "quarantined_count") ?? 0,
          v1_verified_count: num(acpRaw, "v1_verified_count") ?? 0,
          entries: recs(acpRaw, "entries"),
        },
      }
    },

    async runImpactedTests(input: RunImpactedTestsInput, caller): Promise<RunImpactedTestsResponse> {
      const res = await requestDaemonJson(`/api/projects/${encodeURIComponent(input.projectId)}/run`, {
        method: "POST",
        body: {
          actionKind: "test",
          ...(input.command ? { command: input.command } : {}),
          ...(input.paths ? { covered_paths: input.paths } : {}),
          ...(input.workUnitId ? { work_unit_id: input.workUnitId } : {}),
          ...(input.runId ? { run_id: input.runId } : {}),
        },
        signal: caller.signal,
      })
      if (!res.data && !res.ok) {
        return { ok: false, actionKind: "test", error: res.error ?? "Impacted test run failed", receipt: null }
      }
      const d = res.data ?? {}
      return {
        ok: bool(d, "ok") ?? res.ok,
        actionKind: "test",
        ...(res.error ? { error: res.error } : {}),
        receipt: isRecord(d.receipt) ? d.receipt : null,
        ...(num(d, "stale_invalidated") !== undefined ? { stale_invalidated: num(d, "stale_invalidated") } : {}),
        ...(d.synthesized_pattern_id !== undefined ? { synthesized_pattern_id: nstr(d, "synthesized_pattern_id") } : {}),
        ...(isRecord(d.closeout_gate) ? { closeout_gate: d.closeout_gate } : {}),
      }
    },

    async stageHandoffPacket(input: StageHandoffPacketInput, caller): Promise<StageHandoffPacketResponse> {
      const res = await requestDaemonJson(`/api/projects/${encodeURIComponent(input.projectId)}/handoff`, {
        method: "POST",
        body: {
          ...(input.workUnitId ? { work_unit_id: input.workUnitId } : {}),
          ...(input.targetHarness ? { target_harness_id: input.targetHarness } : {}),
          ...(input.createSuccessorRun !== undefined ? { create_successor_run: input.createSuccessorRun } : {}),
          ...(input.sourceRunId ? { source_run_id: input.sourceRunId } : {}),
          ...(input.goal ? { goal: input.goal } : {}),
          ...(input.modelRef ? { model_ref: input.modelRef } : {}),
        },
        signal: caller.signal,
      })
      if (!res.ok || !res.data) {
        return { ok: false, error: res.error ?? "Handoff packet staging failed", packet: null }
      }
      const d = res.data
      return {
        ok: true,
        ...(str(d, "project_id") !== undefined ? { project_id: str(d, "project_id") } : {}),
        packet: isRecord(d.packet) ? d.packet : null,
        successor_run_id: nstr(d, "successor_run_id"),
        supersedes_run_id: nstr(d, "supersedes_run_id"),
      }
    },

    async getOrientChip(input: GetOrientChipInput, caller): Promise<GetOrientChipResponse> {
      const params = new URLSearchParams()
      if (input.runId) params.set("run_id", input.runId)
      if (input.paths && input.paths.length > 0) params.set("paths", input.paths.join(","))
      if (input.maxTokens !== undefined) params.set("max_tokens", String(input.maxTokens))
      const qs = params.toString()
      const res = await requestDaemonJson(`/api/projects/${encodeURIComponent(input.projectId)}/orient${qs ? `?${qs}` : ""}`, {
        signal: caller.signal,
      })
      if (!res.ok || !res.data) {
        return { ok: false, error: res.error ?? "Failed to fetch orient chip", payload: null }
      }
      const d = res.data
      return {
        ok: true,
        ...(str(d, "project_id") !== undefined ? { project_id: str(d, "project_id") } : {}),
        ...(str(d, "repo") !== undefined ? { repo: str(d, "repo") } : {}),
        branch: nstr(d, "branch"),
        head_sha: nstr(d, "head_sha"),
        ...(str(d, "receipt") !== undefined ? { receipt: str(d, "receipt") } : {}),
        markdown: formatOrientMarkdown(d),
        payload: d,
      }
    },
  })

  const dispose: Cleanup = () => {
    if (disposed) return
    disposed = true
    wakeSleep()
    if (activeAbort !== null) {
      activeAbort.abort()
      activeAbort = null
    }
    provider.dispose()
  }

  ctx.onCleanup(dispose)
  void runSseLoop()

  return { provider, getState: () => currentState, dispose }
}
