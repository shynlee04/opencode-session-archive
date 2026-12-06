export interface FsLike {
  existsSync(targetPath: string): boolean
  readFileSync(targetPath: string, encoding: "utf8"): string
  realpathSync?(targetPath: string): string
  statSync?(targetPath: string): { isFile(): boolean }
}

export interface OsLike {
  homedir(): string
}

export interface PathLike {
  join(...parts: string[]): string
  resolve(...parts: string[]): string
  basename?(targetPath: string): string
  readonly delimiter?: string
}

export interface SpawnedProcessLike {
  unref(): void
  on?(event: "error", listener: (error: Error) => void): void
  on?(event: "exit", listener: (code: number | null, signal: string | null) => void): void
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
  readonly env?: Readonly<Record<string, string | undefined>>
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

export interface DaemonSpawnSpec {
  readonly cmd: string
  readonly args: readonly string[]
  readonly env: Record<string, string | undefined>
}

export interface ResolveDaemonSpawnParams {
  readonly homeDir: string
  readonly userHome: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly versions: unknown
  readonly execPath: string
  readonly fsMod: FsLike
  readonly pathMod: PathLike
  readonly spawnCommand?: readonly string[]
}

const SCRIPT_EXT_RE = /\.(?:[cm]?[jt]s)$/i
const BUN_BINARY_BASENAME_RE = /^bun(?:\.exe)?$/i

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

function isAbsoluteDir(dir: string): boolean {
  return dir.startsWith("/") || /^[A-Za-z]:[\\/]/.test(dir)
}

function trustedHivemindDirs(userHome: string, pathMod: PathLike): readonly string[] {
  return [
    pathMod.join(userHome, ".bun", "bin"),
    pathMod.join(userHome, ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    pathMod.join(userHome, ".npm-global", "bin"),
    pathMod.join(userHome, ".volta", "bin"),
  ]
}

function trustedBunDirs(userHome: string, pathMod: PathLike): readonly string[] {
  return [
    pathMod.join(userHome, ".bun", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ]
}

export function buildAugmentedPath(
  existingPath: string | undefined,
  userHome: string,
  pathMod: PathLike,
): string {
  const delimiter = pathMod.delimiter || ":"
  const seen = new Set<string>()
  const dirs: string[] = []
  const addDir = (raw: string): void => {
    const trimmed = raw.trim()
    if (!trimmed || seen.has(trimmed)) return
    seen.add(trimmed)
    dirs.push(trimmed)
  }

  for (const part of (existingPath ?? "").split(delimiter)) {
    addDir(part)
  }
  const extraDirs = [
    pathMod.join(userHome, ".bun", "bin"),
    pathMod.join(userHome, ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    pathMod.join(userHome, ".volta", "bin"),
    pathMod.join(userHome, ".npm-global", "bin"),
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ]
  for (const dir of extraDirs) {
    addDir(dir)
  }
  return dirs.join(delimiter)
}

function collectAbsolutePathDirs(existingPath: string | undefined, delimiter: string): string[] {
  const dirs: string[] = []
  const seen = new Set<string>()
  for (const raw of (existingPath ?? "").split(delimiter)) {
    const trimmed = raw.trim()
    if (!trimmed || !isAbsoluteDir(trimmed) || seen.has(trimmed)) continue
    seen.add(trimmed)
    dirs.push(trimmed)
  }
  return dirs
}

function isRegularFile(targetPath: string, fsMod: FsLike): boolean {
  if (!targetPath) return false
  if (typeof fsMod.statSync === "function") {
    try {
      return fsMod.statSync(targetPath).isFile()
    } catch {
      // intentional: missing or inaccessible candidate path is not a runnable binary
      return false
    }
  }
  return fsMod.existsSync(targetPath)
}

function baseNameOf(targetPath: string, pathMod?: PathLike): string {
  if (typeof pathMod?.basename === "function") return pathMod.basename(targetPath)
  const trimmed = targetPath.replace(/[\\/]+$/, "")
  const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"))
  return idx === -1 ? trimmed : trimmed.slice(idx + 1)
}

function findBinaryInDirs(
  binName: string,
  orderedDirs: readonly string[],
  existingPath: string | undefined,
  fsMod: FsLike,
  pathMod: PathLike,
): string | null {
  const delimiter = pathMod.delimiter || ":"
  const seen = new Set<string>()
  const candidates = [...orderedDirs, ...collectAbsolutePathDirs(existingPath, delimiter)]
  for (const dir of candidates) {
    if (!dir || seen.has(dir)) continue
    seen.add(dir)
    const full = pathMod.join(dir, binName)
    if (isRegularFile(full, fsMod)) return full
  }
  return null
}

function resolveRealPathSafe(targetPath: string, fsMod: FsLike): string {
  if (typeof fsMod.realpathSync !== "function") return targetPath
  try {
    return fsMod.realpathSync(targetPath)
  } catch {
    // intentional: unresolvable symlink falls back to logical executable path
    return targetPath
  }
}

export function isBunBinaryPath(candidate: string, fsMod: FsLike, pathMod?: PathLike): boolean {
  const trimmed = candidate.trim()
  if (!trimmed || !isRegularFile(trimmed, fsMod)) return false
  if (!BUN_BINARY_BASENAME_RE.test(baseNameOf(trimmed, pathMod))) return false
  const resolved = resolveRealPathSafe(trimmed, fsMod)
  return BUN_BINARY_BASENAME_RE.test(baseNameOf(resolved, pathMod))
}

export function resolveBunExecutable(params: {
  readonly userHome: string
  readonly envPath: string | undefined
  readonly versions: unknown
  readonly execPath: string
  readonly fsMod: FsLike
  readonly pathMod: PathLike
}): string | null {
  const isBunRuntime = isRecord(params.versions) && typeof params.versions.bun === "string"
  if (isBunRuntime && params.execPath && isBunBinaryPath(params.execPath, params.fsMod, params.pathMod)) {
    return params.execPath
  }
  return findBinaryInDirs(
    "bun",
    trustedBunDirs(params.userHome, params.pathMod),
    params.envPath,
    params.fsMod,
    params.pathMod,
  )
}

export function resolveDaemonSpawnSpec(params: ResolveDaemonSpawnParams): DaemonSpawnSpec {
  const { homeDir, userHome, env, versions, execPath, fsMod, pathMod, spawnCommand } = params
  const augmentedPath = buildAugmentedPath(env.PATH, userHome, pathMod)
  const spawnEnv: Record<string, string | undefined> = {
    ...env,
    PATH: augmentedPath,
    HIVEMIND_HOME: homeDir,
  }

  // 1. Explicit host/test override
  if (spawnCommand && spawnCommand.length > 0) {
    return {
      cmd: spawnCommand[0]!,
      args: spawnCommand.slice(1),
      env: spawnEnv,
    }
  }

  // 2. Explicit HIVEMIND_BIN -> 3. Trusted user/system absolute search + PATH -> fallback "hivemind"
  const envBin = typeof env.HIVEMIND_BIN === "string" ? env.HIVEMIND_BIN.trim() : ""
  const resolvedBin =
    (envBin && isRegularFile(envBin, fsMod) ? envBin : null) ??
    findBinaryInDirs("hivemind", trustedHivemindDirs(userHome, pathMod), env.PATH, fsMod, pathMod)

  if (!resolvedBin) {
    return {
      cmd: "hivemind",
      args: ["daemon", "start", "--home", homeDir],
      env: spawnEnv,
    }
  }

  // Resolve symlinks; if target is a JS/TS script and an absolute bun binary exists, spawn bun directly
  // so macOS launchd minimal PATH never fails on `#!/usr/bin/env bun`.
  const realScriptPath = resolveRealPathSafe(resolvedBin, fsMod)
  const bunAbs = resolveBunExecutable({
    userHome,
    envPath: env.PATH,
    versions,
    execPath,
    fsMod,
    pathMod,
  })

  if (bunAbs && SCRIPT_EXT_RE.test(realScriptPath)) {
    return {
      cmd: bunAbs,
      args: ["run", realScriptPath, "daemon", "start", "--home", homeDir],
      env: spawnEnv,
    }
  }

  return {
    cmd: resolvedBin,
    args: ["daemon", "start", "--home", homeDir],
    env: spawnEnv,
  }
}

export function spawnDaemonDetached(
  childProcMod: ChildProcessLike,
  spec: DaemonSpawnSpec,
): { readonly getFailure: () => string | null } {
  let failure: string | null = null
  const child = childProcMod.spawn(spec.cmd, spec.args, {
    detached: true,
    stdio: "ignore",
    env: spec.env,
  })
  child.on?.("error", (err) => {
    failure = err.message
  })
  child.on?.("exit", (code, signal) => {
    if (code !== 0) {
      failure = `Hivemind daemon failed to start (exit=${code === null ? "null" : String(code)}, signal=${signal ?? "null"}, cmd=${spec.cmd})`
    }
  })
  child.unref()
  return {
    getFailure: () => failure,
  }
}
