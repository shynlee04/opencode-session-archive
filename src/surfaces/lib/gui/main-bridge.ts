import type { Cleanup, IpcProvider, MainContext } from "@opencode/plugin/gui/main"
import { evaluateAutoSplit } from "../../../core/index.ts"
import {
  DaemonIpc,
  type DaemonBridgeState,
  type DaemonStatus,
  type EvaluateAutoSplitInput,
  type EvaluateAutoSplitResponse,
  type GetEcosystemDiagnosticsInput,
  type GetEcosystemDiagnosticsResponse,
  type GetOrientChipInput,
  type GetOrientChipResponse,
  type HubResponse,
  type InstallSkillsInput,
  type InstallSkillsResponse,
  type QueryGraphInput,
  type QueryGraphResponse,
  type ReassignWorkstreamInput,
  type ReassignWorkstreamResponse,
  type RunImpactedTestsInput,
  type RunImpactedTestsResponse,
  type RunStageAInitInput,
  type RunStageAInitResponse,
  type SetupReadinessResponse,
  type StageHandoffPacketInput,
  type StageHandoffPacketResponse,
  type StartDaemonResponse,
  type WireHarnessesInput,
  type WireHarnessesResponse,
} from "./ipc-contract.ts"
import {
  resolveDaemonSpawnSpec,
  spawnDaemonDetached,
  type ChildProcessLike,
  type DaemonMainBridgeDeps,
  type DaemonMainBridgeOptions,
  type FsLike,
  type OsLike,
  type PathLike,
  type SpawnedProcessLike,
} from "./launcher.ts"
import {
  buildStageHandoffBody,
  execCliSubprocessJson,
  extractProjectId,
  inspectLocalSkillsReadiness,
  isAttentionReceiptBadge,
  isRecord,
  makeEmptyHub,
  makeOfflineSetup,
  mapAutoSplitResponse,
  mapEcosystemDiagnosticsResponse,
  mapGraphResponse,
  mapHandoffFromDaemon,
  mapHubResponse,
  mapInstallSkillsResponse,
  mapOrientChipResponse,
  mapReassignWorkstreamResponse,
  mapRunTestsResponse,
  mapSetupReadinessResponse,
  mapStageAResponse,
  mapWireHarnessesResponse,
  nstr,
  num,
  recs,
  str,
  toAutoSplitInput,
  type ExecFileChildProcessLike,
} from "./response-mappers.ts"

export type {
  ChildProcessLike,
  DaemonMainBridgeDeps,
  DaemonMainBridgeOptions,
  FsLike,
  OsLike,
  PathLike,
  SpawnedProcessLike,
}

// Narrow module-scoped Electron Main globals so tsconfig.gui.json keeps `"types": []`
// and browser renderer files never gain access to Node/Bun globals.
interface MainProcessLike {
  readonly env: Readonly<Record<string, string | undefined>>
  readonly versions: Readonly<Record<string, string | undefined>>
  readonly execPath: string
  kill(pid: number, signal?: number): boolean
}

declare const process: MainProcessLike
declare function require(id: "node:fs"): FsLike
declare function require(id: "node:os"): OsLike
declare function require(id: "node:path"): PathLike
declare function require(id: "node:child_process"): ExecFileChildProcessLike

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

function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return isRecord(err) && err.code === "EPERM"
  }
}

export function createDaemonMainBridge(
  ctx: MainContext,
  options: DaemonMainBridgeOptions = {},
): DaemonMainBridgeHandle {
  const fsMod: FsLike = options.deps?.fs ?? require("node:fs")
  const osMod: OsLike = options.deps?.os ?? require("node:os")
  const pathMod: PathLike = options.deps?.path ?? require("node:path")
  const childProcMod: ExecFileChildProcessLike = options.deps?.childProcess ?? require("node:child_process")
  const fetchFn = options.deps?.fetch ?? globalThis.fetch
  const isPidAliveFn = options.deps?.isPidAlive ?? defaultIsPidAlive
  const nowFn = options.deps?.now ?? Date.now
  const versionsObj: unknown = options.deps?.versions ?? process.versions
  const execPathStr = options.deps?.execPath ?? process.execPath
  const envObj = options.deps?.env ?? process.env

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
    const raw = options.homeDir?.trim() || envObj.HIVEMIND_HOME?.trim()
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
      const badge = str(proj, "receipt_badge")
      if (dirty > 0 || isAttentionReceiptBadge(badge)) {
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

  const runCliJson = async (
    cliArgs: readonly string[],
    opts: { readonly signal?: AbortSignal; readonly allowNonZeroJson?: boolean } = {},
  ) => {
    const homeDir = resolveHomeDir()
    const spec = resolveDaemonSpawnSpec({
      homeDir,
      userHome: osMod.homedir(),
      env: envObj,
      versions: versionsObj,
      execPath: execPathStr,
      fsMod,
      pathMod,
      spawnCommand: options.spawnCommand,
    })
    const daemonIdx = spec.args.indexOf("daemon")
    const prefixArgs = daemonIdx >= 0 ? spec.args.slice(0, daemonIdx) : []
    return await execCliSubprocessJson({
      childProcMod,
      cmd: spec.cmd,
      args: [...prefixArgs, ...cliArgs],
      env: spec.env,
      signal: opts.signal,
      allowNonZeroJson: opts.allowNonZeroJson,
    })
  }

  const resolveProjectRootForAction = async (
    explicitDir: string | null | undefined,
    projectId: string | null | undefined,
    signal?: AbortSignal,
  ): Promise<string | null> => {
    if (explicitDir && explicitDir.trim()) return explicitDir.trim()
    if (!projectId || !projectId.trim()) return null
    const projRes = await requestDaemonJson("/api/projects", { signal })
    if (!projRes.ok || !projRes.data) return null
    const match = recs(projRes.data, "projects").find((p) => str(p, "project_id") === projectId.trim())
    return match ? (str(match, "canonical_root") ?? null) : null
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
      return mapHubResponse(hubRes.data, resolved.projects)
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
      return mapGraphResponse(res.data)
    },

    async runStageAInit(input: RunStageAInitInput, caller): Promise<RunStageAInitResponse> {
      const targetId = input.projectId?.trim() || "bootstrap"
      const res = await requestDaemonJson(`/api/projects/${encodeURIComponent(targetId)}/init`, {
        method: "POST",
        body: { repo_path: input.repoPath, portable: input.portable === true },
        signal: caller.signal,
      })
      if (!res.ok || !res.data) return { ok: false, error: res.error ?? "Stage A deterministic init failed" }
      void refreshCounts()
      return mapStageAResponse(res.data)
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
      const spec = resolveDaemonSpawnSpec({
        homeDir,
        userHome: osMod.homedir(),
        env: envObj,
        versions: versionsObj,
        execPath: execPathStr,
        fsMod,
        pathMod,
        spawnCommand: options.spawnCommand,
      })

      let spawned: { readonly getFailure: () => string | null }
      try {
        spawned = spawnDaemonDetached(childProcMod, spec)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        updateState({ status: "error", lastError: message })
        return { ok: false, status: "error", port: null, pid: null, error: message }
      }

      const deadline = nowFn() + startTimeoutMs
      while (!disposed && !caller.signal.aborted && nowFn() < deadline) {
        const live = await probeDaemon()
        if (live) {
          updateState({ status: "running", daemonPort: live.port, lastError: null })
          wakeSleep()
          void refreshCounts()
          return { ok: true, status: "running", port: live.port, pid: live.pid }
        }
        const failure = spawned.getFailure()
        if (failure) {
          updateState({ status: "error", lastError: failure })
          return { ok: false, status: "error", port: null, pid: null, error: failure }
        }
        await new Promise((resolve) => setTimeout(resolve, 40))
      }

      const timeoutMsg = spawned.getFailure() ?? `Timed out waiting for Hivemind daemon in ${homeDir}`
      updateState({ status: "stopped", daemonPort: null, lastError: timeoutMsg })
      return { ok: false, status: "stopped", port: null, pid: null, error: timeoutMsg }
    },

    async getSetupReadiness(input, caller): Promise<SetupReadinessResponse> {
      const requestedId = extractProjectId(input)
      const setupRes = await requestDaemonJson("/api/setup", { signal: caller.signal })
      if (!setupRes.ok || !setupRes.data) {
        return makeOfflineSetup(setupRes.daemonStatus, setupRes.error ?? "Daemon is not running")
      }
      let selectedProject: Record<string, unknown> | null = null
      if (requestedId) {
        const projRes = await requestDaemonJson("/api/projects", { signal: caller.signal })
        if (projRes.ok && projRes.data) {
          selectedProject = recs(projRes.data, "projects").find((p) => str(p, "project_id") === requestedId) ?? null
        }
      }
      const projectRoot = selectedProject ? (str(selectedProject, "canonical_root") ?? null) : null
      const localSkills = inspectLocalSkillsReadiness({
        userHome: osMod.homedir(),
        projectRoot,
        fsMod,
        pathMod,
      })
      return mapSetupReadinessResponse(setupRes.data, selectedProject, localSkills)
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
      return mapRunTestsResponse(res.data ?? {}, res.ok, res.error)
    },

    async stageHandoffPacket(input: StageHandoffPacketInput, caller): Promise<StageHandoffPacketResponse> {
      const stageBody = buildStageHandoffBody(input)
      let res = await requestDaemonJson(`/api/projects/${encodeURIComponent(input.projectId)}/handoffs/stage`, {
        method: "POST",
        body: stageBody,
        signal: caller.signal,
      })
      if (!res.ok && res.status === 404) {
        res = await requestDaemonJson(`/api/projects/${encodeURIComponent(input.projectId)}/handoff`, {
          method: "POST",
          body: stageBody,
          signal: caller.signal,
        })
      }
      if (!res.ok || !res.data) {
        return { ok: false, error: res.error ?? "Handoff packet staging failed", packet: null, manifest_markdown: null, bundle_path: null, attachments: [] }
      }
      return mapHandoffFromDaemon(res.data, input, fsMod, pathMod)
    },

    async getOrientChip(input: GetOrientChipInput, caller): Promise<GetOrientChipResponse> {
      const params = new URLSearchParams()
      if (input.runId) params.set("run_id", input.runId)
      if (input.paths && input.paths.length > 0) params.set("paths", input.paths.join(","))
      if (input.maxTokens !== undefined) params.set("max_tokens", String(input.maxTokens))
      const qs = params.toString()
      const res = await requestDaemonJson(`/api/projects/${encodeURIComponent(input.projectId)}/orient${qs ? `?${qs}` : ""}`, { signal: caller.signal })
      if (!res.ok || !res.data) return { ok: false, error: res.error ?? "Failed to fetch orient chip", payload: null }
      return mapOrientChipResponse(res.data)
    },

    async reassignWorkstream(input: ReassignWorkstreamInput, caller): Promise<ReassignWorkstreamResponse> {
      const res = await requestDaemonJson(`/api/projects/${encodeURIComponent(input.projectId)}/workstreams/reassign`, {
        method: "POST",
        body: { run_id: input.runId, workstream_id: input.targetWorkstreamId },
        signal: caller.signal,
      })
      if (!res.ok || !res.data) return { ok: false, error: res.error ?? "Failed to reassign workstream" }
      void refreshCounts()
      return mapReassignWorkstreamResponse(res.data)
    },

    async installSkills(input: InstallSkillsInput, caller): Promise<InstallSkillsResponse> {
      const targetDir = input.scope === "project" ? await resolveProjectRootForAction(input.projectDir, input.projectId, caller.signal) : null
      if (input.scope === "project" && !targetDir) {
        return { ok: false, error: "Project directory is required for project-scoped skill installation", scope: input.scope, installed_count: 0, skills: [] }
      }
      const cliArgs = input.scope === "global" ? ["setup-skills", "--global", "--json"] : ["setup-skills", "--project", targetDir!, "--json"]
      const cliRes = await runCliJson(cliArgs, { signal: caller.signal })
      if (!cliRes.ok || !cliRes.data) {
        return { ok: false, error: cliRes.error ?? "Skill installation failed", scope: input.scope, installed_count: 0, skills: [] }
      }
      return mapInstallSkillsResponse(cliRes.data, input.scope)
    },

    async wireHarnesses(input: WireHarnessesInput, caller): Promise<WireHarnessesResponse> {
      const scope = input.scope ?? "global"
      const targetDir = scope === "project" ? await resolveProjectRootForAction(input.projectDir, input.projectId, caller.signal) : null
      if (scope === "project" && !targetDir) {
        return { ok: false, error: "Project directory is required for project-scoped harness wiring", updated_count: 0, targets: [] }
      }
      const cliArgs = ["setup", ...(scope === "global" ? ["--global"] : ["--project", targetDir!]), ...(input.includeOpencode ? ["--include-opencode"] : []), "--json"]
      const cliRes = await runCliJson(cliArgs, { signal: caller.signal })
      if (!cliRes.ok || !cliRes.data) {
        return { ok: false, error: cliRes.error ?? "Harness wiring failed", updated_count: 0, targets: [] }
      }
      void refreshCounts()
      return mapWireHarnessesResponse(cliRes.data)
    },

    async getEcosystemDiagnostics(input: GetEcosystemDiagnosticsInput, caller): Promise<GetEcosystemDiagnosticsResponse> {
      const cliArgs = ["doctor", "--ecosystem", ...(input.strict ? ["--strict"] : []), "--home", resolveHomeDir(), "--json"]
      const cliRes = await runCliJson(cliArgs, { signal: caller.signal, allowNonZeroJson: true })
      if (!cliRes.ok || !cliRes.data) {
        const msg = cliRes.error ?? "Ecosystem diagnostics failed"
        return { ok: false, error: msg, healthy: false, total_objects: 0, checks: [], summary: msg, report: null }
      }
      return mapEcosystemDiagnosticsResponse(cliRes.data)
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
