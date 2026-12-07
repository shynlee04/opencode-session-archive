export interface FsLike {
  existsSync(targetPath: string): boolean
  readFileSync(targetPath: string, encoding: "utf8"): string
  realpathSync?(targetPath: string): string
  statSync?(targetPath: string): { isFile(): boolean; mtimeMs?: number }
  readdirSync?(targetPath: string): readonly string[]
}

export interface OsLike {
  homedir(): string
}

export interface PathLike {
  join(...parts: string[]): string
  resolve(...parts: string[]): string
  basename?(targetPath: string): string
  dirname?(targetPath: string): string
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
  readonly moduleDir?: string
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
  readonly moduleDir?: string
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

export function dirNameOf(targetPath: string, pathMod?: PathLike): string | undefined {
  if (typeof pathMod?.dirname === "function") return pathMod.dirname(targetPath)
  const trimmed = targetPath.replace(/[\\/]+$/, "")
  const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"))
  return idx > 0 ? trimmed.slice(0, idx) : undefined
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

export interface PackagedCliCandidate {
  readonly binScript: string | null
  readonly cliEntry: string | null
}

function normalizePathForContain(raw: string): string {
  const unified = raw.replace(/\\/g, "/")
  return unified.length > 1 ? unified.replace(/\/+$/, "") : unified
}

function resolveRealPathStrict(targetPath: string, fsMod: FsLike): string | null {
  if (typeof fsMod.realpathSync !== "function") return targetPath
  try {
    return fsMod.realpathSync(targetPath)
  } catch {
    // intentional: fail-closed when symlink resolution fails inside trust-boundary checks
    return null
  }
}

function isWithinRealRoot(rootDir: string, targetPath: string, fsMod: FsLike, pathMod: PathLike): boolean {
  if (!rootDir || !targetPath) return false
  const resolvedRoot = resolveRealPathStrict(pathMod.resolve(rootDir), fsMod)
  const resolvedTarget = resolveRealPathStrict(pathMod.resolve(targetPath), fsMod)
  if (!resolvedRoot || !resolvedTarget) return false
  const realRoot = normalizePathForContain(resolvedRoot)
  const realTarget = normalizePathForContain(resolvedTarget)
  if (!realRoot || !realTarget || realRoot === "/") return false
  return realTarget === realRoot || realTarget.startsWith(`${realRoot}/`)
}

function isSafeChildEntry(entry: string, allowLeadingDot: boolean): boolean {
  if (!entry || entry === "." || entry === "..") return false
  if (entry.includes("/") || entry.includes("\\") || entry.includes("\0")) return false
  if (!allowLeadingDot && entry.startsWith(".")) return false
  return true
}

function hasAllowedPackageIdentity(realPkgRoot: string, fsMod: FsLike, pathMod: PathLike): boolean {
  const pkgJsonPath = pathMod.join(realPkgRoot, "package.json")
  if (!fsMod.existsSync(pkgJsonPath)) return false
  if (!isRegularFile(pkgJsonPath, fsMod) || !isWithinRealRoot(realPkgRoot, pkgJsonPath, fsMod, pathMod)) return false
  try {
    const parsed: unknown = JSON.parse(fsMod.readFileSync(pkgJsonPath, "utf8"))
    return isRecord(parsed) && parsed.name === "hivemind-substrate"
  } catch {
    // intentional: reject malformed package.json when probing package roots
    return false
  }
}

function probePackageRoot(
  pkgRoot: string,
  allowedRoots: readonly string[] | null,
  fsMod: FsLike,
  pathMod: PathLike,
): PackagedCliCandidate | null {
  if (!pkgRoot || !isAbsoluteDir(pkgRoot)) return null
  const realPkgRoot = resolveRealPathStrict(pathMod.resolve(pkgRoot), fsMod)
  if (!realPkgRoot) return null
  if (allowedRoots !== null && !allowedRoots.some((root) => isWithinRealRoot(root, realPkgRoot, fsMod, pathMod))) {
    return null
  }
  if (!hasAllowedPackageIdentity(realPkgRoot, fsMod, pathMod)) return null
  const binMjs = pathMod.join(realPkgRoot, "bin", "hivemind.mjs")
  const cliTs = pathMod.join(realPkgRoot, "src", "cli", "index.ts")
  const realBin =
    isRegularFile(binMjs, fsMod) && isWithinRealRoot(realPkgRoot, binMjs, fsMod, pathMod)
      ? resolveRealPathStrict(binMjs, fsMod)
      : null
  const realCli =
    isRegularFile(cliTs, fsMod) && isWithinRealRoot(realPkgRoot, cliTs, fsMod, pathMod)
      ? resolveRealPathStrict(cliTs, fsMod)
      : null
  if (!realBin && !realCli) return null
  return {
    binScript: realBin,
    cliEntry: realCli,
  }
}

function safeReadDirEntries(dirPath: string, fsMod: FsLike): readonly string[] {
  if (!dirPath || typeof fsMod.readdirSync !== "function" || !fsMod.existsSync(dirPath)) return []
  try {
    return fsMod.readdirSync(dirPath)
  } catch {
    // intentional: missing or unreadable cache directory yields no entries
    return []
  }
}

function readEntryMtimeMs(entryPath: string, fsMod: FsLike): number {
  if (typeof fsMod.statSync !== "function") return 0
  try {
    const mtime = fsMod.statSync(entryPath).mtimeMs
    return typeof mtime === "number" && Number.isFinite(mtime) ? mtime : 0
  } catch {
    // intentional: missing or unreadable snapshot dir falls back to 0 mtime
    return 0
  }
}

function parseSemverTuple(raw: string): readonly [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(raw.trim())
  if (!m) return null
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

function compareCacheEntryDesc(a: string, b: string): number {
  const verA = a.includes("@") ? a.slice(a.lastIndexOf("@") + 1) : ""
  const verB = b.includes("@") ? b.slice(b.lastIndexOf("@") + 1) : ""
  const semA = parseSemverTuple(verA)
  const semB = parseSemverTuple(verB)
  if (semA && semB) {
    if (semA[0] !== semB[0]) return semB[0] - semA[0]
    if (semA[1] !== semB[1]) return semB[1] - semA[1]
    if (semA[2] !== semB[2]) return semB[2] - semA[2]
  } else if (semA || semB) {
    if (verA === "latest" && verB !== "latest") return -1
    if (verB === "latest" && verA !== "latest") return 1
    return semA ? -1 : 1
  }
  return b.localeCompare(a)
}

export function resolveInstalledCliCandidate(params: {
  readonly homeDir: string
  readonly userHome: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly fsMod: FsLike
  readonly pathMod: PathLike
}): PackagedCliCandidate {
  const { homeDir, userHome, env, fsMod, pathMod } = params

  const seenDirs = new Set<string>()
  const addUnique = (list: string[], candidate: string | undefined): void => {
    const clean = candidate?.trim() ?? ""
    if (!clean || !isAbsoluteDir(clean) || seenDirs.has(clean)) return
    seenDirs.add(clean)
    list.push(clean)
  }

  // 1. OpenCode npm plugin caches (~/.cache/opencode/npm/hivemind-substrate@*)
  const npmCacheDirs: string[] = []
  if (env.XDG_CACHE_HOME?.trim()) addUnique(npmCacheDirs, pathMod.join(env.XDG_CACHE_HOME.trim(), "opencode", "npm"))
  addUnique(npmCacheDirs, pathMod.join(userHome, ".cache", "opencode", "npm"))
  for (const npmDir of npmCacheDirs) {
    const entries = [...safeReadDirEntries(npmDir, fsMod)]
      .filter((e) => isSafeChildEntry(e, false) && (e === "hivemind-substrate" || e.startsWith("hivemind-substrate@")))
      .sort(compareCacheEntryDesc)
    for (const entry of entries) {
      const nested = probePackageRoot(
        pathMod.join(npmDir, entry, "node_modules", "hivemind-substrate"),
        [npmDir],
        fsMod,
        pathMod,
      )
      if (nested) return nested
      const direct = probePackageRoot(pathMod.join(npmDir, entry), [npmDir], fsMod, pathMod)
      if (direct) return direct
    }
  }

  // 2. OpenCode config/home node_modules installs
  const directSpecs: Array<{ readonly base: string; readonly root: string }> = []
  const addDirectSpec = (baseDir: string | undefined): void => {
    const cleanBase = baseDir?.trim() ?? ""
    if (!cleanBase || !isAbsoluteDir(cleanBase)) return
    const pkgRoot = pathMod.join(cleanBase, "node_modules", "hivemind-substrate")
    if (seenDirs.has(pkgRoot)) return
    seenDirs.add(pkgRoot)
    directSpecs.push({ base: cleanBase, root: pkgRoot })
  }
  if (env.XDG_CACHE_HOME?.trim()) addDirectSpec(pathMod.join(env.XDG_CACHE_HOME.trim(), "opencode"))
  addDirectSpec(pathMod.join(userHome, ".cache", "opencode"))
  if (env.XDG_CONFIG_HOME?.trim()) addDirectSpec(pathMod.join(env.XDG_CONFIG_HOME.trim(), "opencode"))
  addDirectSpec(pathMod.join(userHome, ".config", "opencode"))
  addDirectSpec(pathMod.join(userHome, ".opencode"))
  for (const spec of directSpecs) {
    const hit = probePackageRoot(spec.root, [spec.base], fsMod, pathMod)
    if (hit) return hit
  }

  // 3. ~/.hivemind/.local-builds/* snapshots (newest mtime first, skipping dot-prefixed staging dirs)
  const localBuildDirs: string[] = []
  addUnique(localBuildDirs, pathMod.join(homeDir, ".local-builds"))
  addUnique(localBuildDirs, pathMod.join(userHome, ".hivemind", ".local-builds"))
  for (const lbDir of localBuildDirs) {
    const entries = [...safeReadDirEntries(lbDir, fsMod)]
      .filter((e) => isSafeChildEntry(e, false))
      .map((entry) => ({ entry, mtimeMs: readEntryMtimeMs(pathMod.join(lbDir, entry), fsMod) }))
      .sort((a, b) => (b.mtimeMs !== a.mtimeMs ? b.mtimeMs - a.mtimeMs : b.entry.localeCompare(a.entry)))
    for (const { entry } of entries) {
      const nested = probePackageRoot(
        pathMod.join(lbDir, entry, "node_modules", "hivemind-substrate"),
        [lbDir],
        fsMod,
        pathMod,
      )
      if (nested) return nested
      const direct = probePackageRoot(pathMod.join(lbDir, entry), [lbDir], fsMod, pathMod)
      if (direct) return direct
    }
  }

  return { binScript: null, cliEntry: null }
}

export function resolvePackagedCliCandidate(
  moduleDir: string | undefined,
  fsMod: FsLike,
  pathMod: PathLike,
): PackagedCliCandidate {
  const start = moduleDir?.trim() ?? ""
  if (!start || !isAbsoluteDir(start)) return { binScript: null, cliEntry: null }
  // Walk up from dist/ (1 hop) or src/surfaces/lib/gui/ (4 hops) strictly anchored on moduleDir — NEVER process.cwd()
  const starts = [start]
  const realStart = resolveRealPathStrict(pathMod.resolve(start), fsMod)
  if (realStart && realStart !== start) starts.push(realStart)
  const relativeRoots = ["..", pathMod.join("..", "..", "..", ".."), "."]
  const seen = new Set<string>()
  for (const base of starts) {
    for (const rel of relativeRoots) {
      const pkgRoot = pathMod.resolve(base, rel)
      if (!pkgRoot || seen.has(pkgRoot)) continue
      seen.add(pkgRoot)
      const hit = probePackageRoot(pkgRoot, [pkgRoot], fsMod, pathMod)
      if (hit) return hit
    }
  }
  return { binScript: null, cliEntry: null }
}

export function resolveDaemonSpawnSpec(params: ResolveDaemonSpawnParams): DaemonSpawnSpec {
  const { homeDir, userHome, env, versions, execPath, fsMod, pathMod, spawnCommand, moduleDir } = params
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

  const bunAbs = resolveBunExecutable({
    userHome,
    envPath: env.PATH,
    versions,
    execPath,
    fsMod,
    pathMod,
  })

  // 2. Explicit HIVEMIND_BIN
  const envBin = typeof env.HIVEMIND_BIN === "string" ? env.HIVEMIND_BIN.trim() : ""
  if (envBin && isAbsoluteDir(envBin) && isRegularFile(envBin, fsMod)) {
    const realEnvBin = resolveRealPathSafe(envBin, fsMod)
    if (bunAbs && SCRIPT_EXT_RE.test(realEnvBin)) {
      return { cmd: bunAbs, args: ["run", realEnvBin, "daemon", "start", "--home", homeDir], env: spawnEnv }
    }
    return { cmd: envBin, args: ["daemon", "start", "--home", homeDir], env: spawnEnv }
  }

  // 3. Packaged local CLI binary relative to moduleDir OR OpenCode plugin install caches BEFORE global PATH fallback
  const fromModule = resolvePackagedCliCandidate(moduleDir, fsMod, pathMod)
  const packaged =
    fromModule.cliEntry || fromModule.binScript
      ? fromModule
      : resolveInstalledCliCandidate({ homeDir, userHome, env, fsMod, pathMod })
  if (packaged.cliEntry && bunAbs) {
    return {
      cmd: bunAbs,
      args: ["run", resolveRealPathSafe(packaged.cliEntry, fsMod), "daemon", "start", "--home", homeDir],
      env: spawnEnv,
    }
  }
  if (packaged.binScript) {
    const realBinScript = resolveRealPathSafe(packaged.binScript, fsMod)
    if (bunAbs && SCRIPT_EXT_RE.test(realBinScript)) {
      return { cmd: bunAbs, args: ["run", realBinScript, "daemon", "start", "--home", homeDir], env: spawnEnv }
    }
    return { cmd: packaged.binScript, args: ["daemon", "start", "--home", homeDir], env: spawnEnv }
  }

  // 4. Trusted user/system absolute search + PATH -> fallback "hivemind"
  const resolvedBin = findBinaryInDirs("hivemind", trustedHivemindDirs(userHome, pathMod), env.PATH, fsMod, pathMod)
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
