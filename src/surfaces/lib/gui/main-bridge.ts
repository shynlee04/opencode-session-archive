import type { Cleanup, IpcProvider, MainContext } from "@opencode/plugin/gui/main"
import {
  classifyPassiveAutoInitOutcome,
  computeDaemonProjectCounts,
  DEFAULT_START_TIMEOUT_MS,
  matchProjectWithRealpathDi,
  MAX_OPEN_DIRECTORIES,
  passiveAutoRegisterDirectories,
  probeDaemonStatus,
  raceWithAbortSignal,
  requestDaemonJsonWithRetry,
  startOrRecycleDaemonOnce,
  type DaemonConnection,
  type DaemonJsonResult,
  type DaemonProbeResult,
  type PassiveAutoInitOutcome,
} from "./daemon-lifecycle.ts"
import {
  DaemonIpc, type DaemonBridgeState, type DaemonStatus, type GetEcosystemDiagnosticsInput, type GetEcosystemDiagnosticsResponse,
  type GetRecentHumanSessionsInput, type GetSessionTrajectoryInput, type HubResponse, type InstallSkillsInput, type InstallSkillsResponse,
  type PrefetchModelsInput, type PrefetchModelsResponse, type ReassignWorkstreamInput, type ReassignWorkstreamResponse,
  type RecentHumanSessionsResponse, type RunImpactedTestsInput, type RunImpactedTestsResponse, type RunStageAInitInput,
  type RunStageAInitResponse, type SessionTrajectoryResponse, type SetupReadinessResponse, type StageHandoffPacketInput,
  type StageHandoffPacketResponse, type StartDaemonResponse, type WireHarnessesInput, type WireHarnessesResponse,
} from "./ipc-contract.ts"
import {
  dirNameOf, resolveDaemonSpawnSpec, type ChildProcessLike, type DaemonMainBridgeDeps, type DaemonMainBridgeOptions,
  type FsLike, type OsLike, type PathLike, type SpawnedProcessLike, type SpawnedStderrLike, type SpawnSyncResultLike,
} from "./launcher.ts"
import {
  buildStageHandoffBody, execCliSubprocessJson, extractOpenDirectories, extractProjectDirectory, extractProjectId,
  inspectLocalSkillsReadiness, inspectProjectHarnessOverrides, isRecord, makeEmptyHub,
  makeOfflineSetup, mapEcosystemDiagnosticsResponse, mapHandoffFromDaemon, mapHubResponse, mapInstallSkillsResponse,
  mapPrefetchModelsResponse, mapReassignWorkstreamResponse, mapRunTestsResponse, mapSetupReadinessResponse, mapStageAResponse,
  mapWireHarnessesResponse, parseSseEventBlock, recs, sanitizeScrubbedError, str, type ExecFileChildProcessLike,
} from "./response-mappers.ts"
import {
  buildRecentSessionsQueryString, makeBlankFallbackTrajectory, makeOfflineTrajectory,
  mapRecentHumanSessionsResponse, mapSessionTrajectoryResponse,
} from "./trajectory-mappers.ts"

export type {
  ChildProcessLike,
  DaemonMainBridgeDeps,
  DaemonMainBridgeOptions,
  FsLike,
  OsLike,
  PathLike,
  SpawnedProcessLike,
  SpawnedStderrLike,
  SpawnSyncResultLike,
}

// Narrow module-scoped Electron Main globals so tsconfig.gui.json keeps `"types": []`
// and browser renderer files never gain access to Node/Bun globals.
interface MainProcessLike {
  readonly pid: number
  readonly env: Readonly<Record<string, string | undefined>>
  readonly versions: Readonly<Record<string, string | undefined>>
  readonly execPath: string
  kill(pid: number, signal?: number | string): boolean
}

interface MainRequireLike {
  (id: "node:fs"): FsLike
  (id: "node:os"): OsLike
  (id: "node:path"): PathLike
  (id: "node:child_process"): ExecFileChildProcessLike
  readonly resolve?: (id: string) => string
}

declare const process: MainProcessLike
declare const require: MainRequireLike

export interface DaemonMainBridgeHandle {
  readonly provider: IpcProvider<typeof DaemonIpc.spec>
  getState(): DaemonBridgeState
  dispose(): void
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

function defaultKillPid(pid: number, signal?: number | string): void {
  process.kill(pid, signal)
}

function resolveRuntimeModuleDir(pathMod: PathLike): string | undefined {
  const resolveFn = typeof require === "function" ? require.resolve : undefined
  if (typeof resolveFn === "function") {
    try {
      const pkgJson = resolveFn(["hivemind-substrate", "package.json"].join("/"))
      if (typeof pkgJson === "string" && pkgJson.trim()) return dirNameOf(pkgJson.trim(), pathMod)
    } catch {
      // intentional: sandboxed OpenCode require() does not expose external package resolution
    }
  }
  return undefined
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
  const killPidFn = options.deps?.killPid ?? defaultKillPid
  const currentPid = options.deps?.currentPid ?? process.pid
  const nowFn = options.deps?.now ?? Date.now
  const versionsObj: unknown = options.deps?.versions ?? process.versions
  const execPathStr = options.deps?.execPath ?? process.execPath
  const envObj = options.deps?.env ?? process.env
  const moduleDir =
    options.deps && "moduleDir" in options.deps ? options.deps.moduleDir : resolveRuntimeModuleDir(pathMod)

  const healthTimeoutMs = Math.max(40, Math.trunc(options.healthTimeoutMs ?? 250))
  const startTimeoutMs = Math.max(250, Math.trunc(options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS))
  const baseDelayMs = Math.max(20, Math.trunc(options.reconnectDelayMs ?? 200))
  const maxDelayMs = Math.max(baseDelayMs, Math.trunc(options.maxReconnectDelayMs ?? 3000))
  const autoStartOnBoot =
    options.autoStartOnBoot !== undefined ? options.autoStartOnBoot : envObj.HIVEMIND_NO_AUTOSTART !== "1"
  const allowAutoRegisterPrefixes = options.allowAutoRegisterPrefixes

  let disposed = false
  const disposeAbort = new AbortController()
  let activeAbort: AbortController | null = null
  let waitTimer: ReturnType<typeof setTimeout> | null = null
  let waitResolver: (() => void) | null = null
  let lastConnection: DaemonConnection | null = null
  let inFlightStart: Promise<StartDaemonResponse> | null = null
  let passiveAutoInitSeq = 0
  const attemptedAutoInitDirs = new Set<string>()
  const inFlightAutoInit = new Map<string, Promise<PassiveAutoInitOutcome>>()

  let currentState: DaemonBridgeState = {
    status: "stopped",
    repoCount: 0,
    runningCount: 0,
    attentionCount: 0,
    daemonPort: null,
    lastError: null,
    updatedAt: nowFn(),
  }

  const resolveUserHome = (): string => envObj.HOME?.trim() || osMod.homedir()

  const resolveHomeDir = (): string => {
    const raw = options.homeDir?.trim() || envObj.HIVEMIND_HOME?.trim()
    return raw ? pathMod.resolve(raw) : pathMod.join(resolveUserHome(), ".hivemind")
  }

  const probeStatus = (): Promise<DaemonProbeResult> =>
    probeDaemonStatus({
      homeDir: resolveHomeDir(),
      healthTimeoutMs,
      fsMod,
      pathMod,
      fetchFn,
      isPidAliveFn,
    })

  const probeDaemon = async (): Promise<DaemonConnection | null> => {
    const probe = await probeStatus()
    if (probe.kind !== "ready") return null
    lastConnection = probe.connection
    return probe.connection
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

  const requestDaemonJson = (
    pathname: string,
    opts: {
      readonly method?: "GET" | "POST"
      readonly body?: unknown
      readonly signal?: AbortSignal
    } = {},
  ): Promise<DaemonJsonResult> =>
    requestDaemonJsonWithRetry({
      pathname,
      method: opts.method,
      body: opts.body,
      signal: opts.signal,
      fetchFn,
      getCachedConnection: () => lastConnection,
      clearCachedConnection: () => {
        lastConnection = null
      },
      probeReadyConnection: probeDaemon,
      onStatePatch: (patch) => {
        updateState(patch)
      },
    })

  const refreshCounts = async (): Promise<void> => {
    if (disposed) return
    const res = await requestDaemonJson("/api/projects")
    if (!res.ok || !res.data) return
    const counts = computeDaemonProjectCounts(recs(res.data, "projects"))
    updateState({ status: "running", ...counts, lastError: null })
  }

  const buildSpawnSpec = () =>
    resolveDaemonSpawnSpec({
      homeDir: resolveHomeDir(),
      userHome: resolveUserHome(),
      env: envObj,
      versions: versionsObj,
      execPath: execPathStr,
      fsMod,
      pathMod,
      spawnCommand: options.spawnCommand,
      moduleDir,
    })

  const ensureDaemonStarted = (signal?: AbortSignal): Promise<StartDaemonResponse> => {
    if (disposed || signal?.aborted) {
      return Promise.resolve({ ok: false, status: "stopped", port: null, pid: null, error: "Operation aborted" })
    }
    if (!inFlightStart) {
      const run = startOrRecycleDaemonOnce({
        homeDir: resolveHomeDir(),
        userHome: resolveUserHome(),
        currentPid,
        healthTimeoutMs,
        startTimeoutMs,
        env: envObj,
        fsMod,
        pathMod,
        childProcMod,
        fetchFn,
        isPidAliveFn,
        killPidFn,
        nowFn,
        isDisposed: () => disposed,
        buildSpawnSpec,
        onConnectionReady: (conn) => {
          lastConnection = conn
        },
        onConnectionCleared: () => {
          lastConnection = null
        },
        onStatePatch: (patch) => {
          updateState(patch)
        },
        onWakeAndRefresh: () => {
          wakeSleep()
          void refreshCounts()
        },
      }).finally(() => {
        if (inFlightStart === run) inFlightStart = null
      })
      inFlightStart = run
    }
    return raceWithAbortSignal(inFlightStart, signal, {
      ok: false,
      status: "stopped",
      port: null,
      pid: null,
      error: "Operation aborted",
    })
  }

  const tryPassiveAutoRegister = (
    rawCandidates: readonly string[],
    projects: readonly Record<string, unknown>[],
    signal?: AbortSignal,
  ): Promise<boolean> =>
    passiveAutoRegisterDirectories({
      rawCandidates,
      projects,
      homeDir: resolveHomeDir(),
      userHome: resolveUserHome(),
      allowAutoRegisterPrefixes,
      attemptedAutoInitDirs,
      inFlightAutoInit,
      fsMod,
      pathMod,
      isDisposed: () => disposed,
      signal,
      initRepo: async (gitRoot) => {
        if (disposed || disposeAbort.signal.aborted) return "retryable"
        const reqAbort = new AbortController()
        const onDispose = () => reqAbort.abort()
        disposeAbort.signal.addEventListener("abort", onDispose, { once: true })
        const timer = setTimeout(() => reqAbort.abort(), Math.max(startTimeoutMs, 15_000))
        try {
          const initRes = await requestDaemonJson("/api/projects/bootstrap/init", {
            method: "POST",
            body: { repo_path: gitRoot, portable: false },
            signal: reqAbort.signal,
          })
          const outcome = classifyPassiveAutoInitOutcome(initRes)
          if (outcome === "registered") passiveAutoInitSeq += 1
          return outcome
        } catch {
          // intentional: passive registration failure stays retryable so transient errors never poison future calls
          return "retryable"
        } finally {
          clearTimeout(timer)
          disposeAbort.signal.removeEventListener("abort", onDispose)
        }
      },
    })

  const resolveProjectIdForRequest = async (
    explicitId: string | undefined,
    directory: string | undefined,
    signal?: AbortSignal,
    needProjects = true,
  ): Promise<{
    readonly projectId: string | null
    readonly projects: Record<string, unknown>[]
    readonly error: string | null
    readonly daemonStatus: DaemonStatus
  }> => {
    const cleanExplicit = explicitId?.trim() || undefined
    if (cleanExplicit && !needProjects) {
      return { projectId: cleanExplicit, projects: [], error: null, daemonStatus: "running" }
    }
    const listRes = await requestDaemonJson("/api/projects", { signal })
    if (!listRes.ok || !listRes.data) {
      return { projectId: cleanExplicit ?? null, projects: [], error: listRes.error, daemonStatus: listRes.daemonStatus }
    }
    const projects = recs(listRes.data, "projects")
    if (cleanExplicit) return { projectId: cleanExplicit, projects, error: null, daemonStatus: "running" }
    const cleanDir = directory?.trim() || undefined
    if (cleanDir) {
      return { projectId: matchProjectWithRealpathDi(projects, cleanDir, fsMod), projects, error: null, daemonStatus: "running" }
    }
    const firstId = projects[0] ? (str(projects[0], "project_id") ?? null) : null
    return { projectId: firstId, projects, error: null, daemonStatus: "running" }
  }

  const parseSseBlock = (block: string): void => {
    if (disposed) return
    const parsed = parseSseEventBlock(block)
    if (!parsed) return
    provider.emit("hubUpdated", { ...(parsed.projectId !== null ? { projectId: parsed.projectId } : {}), kind: parsed.kind, ts: nowFn() })
    void refreshCounts()
  }

  const runSseLoop = async (): Promise<void> => {
    let attempt = 0
    let bootAutoStartAttempted = false
    while (!disposed) {
      const probe = await probeStatus()
      if (disposed) break
      if (probe.kind !== "ready") {
        lastConnection = null
        if (autoStartOnBoot && !bootAutoStartAttempted) {
          bootAutoStartAttempted = true
          const bootRes = await ensureDaemonStarted(undefined)
          if (disposed) break
          if (bootRes.ok) {
            provider.emit("hubUpdated", { kind: "daemon_started", ts: nowFn() })
            continue
          }
          if (bootRes.status !== "error") updateState({ status: "stopped", daemonPort: null })
        } else {
          updateState({ status: "stopped", daemonPort: null })
        }
        attempt += 1
        await sleepInterruptible(Math.min(maxDelayMs, baseDelayMs * Math.pow(2, Math.min(attempt - 1, 4))))
        continue
      }

      bootAutoStartAttempted = true
      const conn = probe.connection
      lastConnection = conn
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
          updateState({
            status: "reconnecting",
            lastError: sanitizeScrubbedError(
              err instanceof Error ? err.message : String(err),
              "SSE stream disconnected",
              400,
            ),
          })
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
    const spec = buildSpawnSpec()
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
      const explicitId = extractProjectId(input)
      const reqDir = extractProjectDirectory(input)
      const openDirs = extractOpenDirectories(input, MAX_OPEN_DIRECTORIES)
      const seqBefore = passiveAutoInitSeq
      let resolved = await resolveProjectIdForRequest(explicitId, reqDir, caller.signal)
      if (resolved.error) return makeEmptyHub(resolved.daemonStatus, resolved.error)

      const candidates = [...(reqDir ? [reqDir] : []), ...openDirs]
      if (candidates.length > 0) {
        const didRegister = await tryPassiveAutoRegister(candidates, resolved.projects, caller.signal)
        if (didRegister || passiveAutoInitSeq !== seqBefore) {
          if (didRegister) void refreshCounts()
          const refreshed = await resolveProjectIdForRequest(explicitId, reqDir, caller.signal)
          if (!refreshed.error) resolved = refreshed
        }
      }

      if (!resolved.projectId) {
        const setupRes = await requestDaemonJson("/api/setup", { signal: caller.signal })
        return { ...makeEmptyHub("running", null), ok: true, projects: resolved.projects, setup: setupRes.ok ? setupRes.data : null }
      }
      const hubRes = await requestDaemonJson(`/api/projects/${encodeURIComponent(resolved.projectId)}/hub`, { signal: caller.signal })
      if (!hubRes.ok || !hubRes.data) return makeEmptyHub(hubRes.daemonStatus, hubRes.error)
      const mapped = mapHubResponse(hubRes.data, resolved.projects)
      return reqDir && mapped.project ? { ...mapped, project: { ...mapped.project, resolved_directory: reqDir } } : mapped
    },

    async getSessionTrajectory(input: GetSessionTrajectoryInput, caller): Promise<SessionTrajectoryResponse> {
      const explicitId = input.projectId?.trim() || undefined
      const seqBefore = passiveAutoInitSeq
      let resolved = await resolveProjectIdForRequest(explicitId, input.directory, caller.signal, false)
      if (resolved.error) return makeOfflineTrajectory(resolved.daemonStatus, input.sessionId, resolved.error)
      if (!explicitId && !resolved.projectId && input.directory.trim()) {
        const didRegister = await tryPassiveAutoRegister([input.directory], resolved.projects, caller.signal)
        if (didRegister || passiveAutoInitSeq !== seqBefore) {
          if (didRegister) void refreshCounts()
          const refreshed = await resolveProjectIdForRequest(undefined, input.directory, caller.signal, false)
          if (!refreshed.error) resolved = refreshed
        }
      }
      if (!resolved.projectId) return makeBlankFallbackTrajectory(input.sessionId, input.directory, pathMod)
      const sidSeg = input.sessionId.trim() || "_"
      const res = await requestDaemonJson(
        `/api/projects/${encodeURIComponent(resolved.projectId)}/sessions/${encodeURIComponent(sidSeg)}/trajectory`,
        { signal: caller.signal },
      )
      if (!res.ok || !res.data) return makeOfflineTrajectory(res.daemonStatus, input.sessionId, res.error)
      return mapSessionTrajectoryResponse(res.data, resolved.projectId, input.sessionId)
    },

    async getRecentHumanSessions(input: GetRecentHumanSessionsInput, caller): Promise<RecentHumanSessionsResponse> {
      const resolved = await resolveProjectIdForRequest(
        input.projectId?.trim() || undefined,
        input.directory ?? undefined,
        caller.signal,
        false,
      )
      if (resolved.error || !resolved.projectId) {
        return {
          ok: !resolved.error,
          daemonStatus: resolved.daemonStatus,
          ...(resolved.error ? { error: resolved.error } : {}),
          project_id: resolved.projectId ?? "",
          sessions: [],
          total: 0,
        }
      }
      const qs = buildRecentSessionsQueryString(input)
      const res = await requestDaemonJson(
        `/api/projects/${encodeURIComponent(resolved.projectId)}/sessions/recent${qs ? `?${qs}` : ""}`,
        { signal: caller.signal },
      )
      if (!res.ok || !res.data) {
        return {
          ok: false,
          daemonStatus: res.daemonStatus,
          ...(res.error ? { error: res.error } : {}),
          project_id: resolved.projectId,
          sessions: [],
          total: 0,
        }
      }
      return mapRecentHumanSessionsResponse(res.data, resolved.projectId)
    },

    async prefetchModels(input: PrefetchModelsInput, caller): Promise<PrefetchModelsResponse> {
      const body: Record<string, unknown> = {}
      if (isRecord(input)) {
        if (input.offline === true) body.offline = true
        if (typeof input.repo === "string" && input.repo.trim()) body.repo = input.repo.trim()
      }
      const res = await requestDaemonJson("/api/models/prefetch", { method: "POST", body, signal: caller.signal })
      if (!res.ok && !res.data) {
        return mapPrefetchModelsResponse({}, res.error ?? "Model prefetch failed")
      }
      return mapPrefetchModelsResponse(res.data ?? {}, res.ok ? null : res.error)
    },

    async runStageAInit(input: RunStageAInitInput, caller): Promise<RunStageAInitResponse> {
      const started = await ensureDaemonStarted(caller.signal)
      if (!started.ok) {
        return {
          ok: false,
          error: sanitizeScrubbedError(
            started.error,
            "Failed to start Hivemind daemon before initializing repository.",
            4096,
          ),
        }
      }
      const targetId = input.projectId?.trim() || "bootstrap"
      const res = await requestDaemonJson(`/api/projects/${encodeURIComponent(targetId)}/init`, {
        method: "POST",
        body: { repo_path: input.repoPath, portable: input.portable === true },
        signal: caller.signal,
      })
      if (!res.ok || !res.data) {
        const errObj = res.data && isRecord(res.data.error) ? res.data.error : null
        const errCode = errObj ? str(errObj, "code") : undefined
        const rawErr =
          errCode === "NOT_A_GIT_REPO"
            ? "Not a Git repository: selected folder is not inside a Git repository. Choose a Git repository folder or subfolder."
            : (res.error ?? "Stage A deterministic init failed")
        return { ok: false, error: sanitizeScrubbedError(rawErr, "Stage A deterministic init failed", 400) }
      }
      void refreshCounts()
      return mapStageAResponse(res.data)
    },

    async startDaemon(_input, caller): Promise<StartDaemonResponse> {
      return await ensureDaemonStarted(caller.signal)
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
      const projectRoot = (selectedProject ? (str(selectedProject, "canonical_root") ?? null) : null) ?? extractProjectDirectory(input) ?? null
      const localSkills = inspectLocalSkillsReadiness({
        userHome: resolveUserHome(),
        projectRoot,
        fsMod,
        pathMod,
      })
      const projectHarnesses = inspectProjectHarnessOverrides({ projectRoot, fsMod, pathMod })
      return mapSetupReadinessResponse(setupRes.data, selectedProject, localSkills, projectHarnesses)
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
    disposeAbort.abort()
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
