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

export interface SpawnSyncResultLike {
  readonly status: number | null
  readonly signal: string | null
  readonly stdout: unknown
  readonly error?: Error | null
}

export interface SpawnedStderrLike {
  on?(event: "data" | "error", listener: (chunk: unknown) => void): void
  unref?(): void
  destroy?(): void
}

export interface SpawnedProcessLike {
  unref(): void
  readonly stderr?: SpawnedStderrLike | null
  on?(event: "error", listener: (error: Error) => void): void
  on?(event: "exit", listener: (code: number | null, signal: string | null) => void): void
}

export interface ChildProcessLike {
  spawn(
    command: string,
    args: readonly string[],
    options: {
      detached?: boolean
      stdio?: "ignore" | readonly ["ignore", "ignore", "pipe"]
      env?: Record<string, string | undefined>
    },
  ): SpawnedProcessLike
  spawnSync?(
    command: string,
    args: readonly string[],
    options?: {
      readonly encoding?: "utf8"
      readonly timeout?: number
      readonly env?: Readonly<Record<string, string | undefined>>
    },
  ): SpawnSyncResultLike
}

export interface DaemonMainBridgeDeps {
  readonly fs?: FsLike
  readonly os?: OsLike
  readonly path?: PathLike
  readonly childProcess?: ChildProcessLike
  readonly fetch?: typeof globalThis.fetch
  readonly isPidAlive?: (pid: number) => boolean
  readonly killPid?: (pid: number, signal?: number | string) => void
  readonly currentPid?: number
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
  readonly autoStartOnBoot?: boolean
  readonly allowAutoRegisterPrefixes?: readonly string[]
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

function sharedTrustedDirs(
  userHome: string,
  env: Readonly<Record<string, string | undefined>> | undefined,
  pathMod: PathLike,
  includeNpmGlobal: boolean,
): string[] {
  const dirs: string[] = []
  const bunInstall = env?.BUN_INSTALL?.trim() ?? ""
  if (bunInstall && isAbsoluteDir(bunInstall)) {
    dirs.push(pathMod.join(bunInstall, "bin"))
  }
  dirs.push(
    pathMod.join(userHome, ".bun", "bin"),
    pathMod.join(userHome, ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    pathMod.join(userHome, ".mise", "shims"),
    pathMod.join(userHome, ".asdf", "shims"),
    pathMod.join(userHome, ".volta", "bin"),
  )
  if (includeNpmGlobal) dirs.push(pathMod.join(userHome, ".npm-global", "bin"))
  return dirs
}

export function buildAugmentedPath(
  existingPath: string | undefined,
  userHome: string,
  pathMod: PathLike,
  fsMod?: FsLike,
  env?: Readonly<Record<string, string | undefined>>,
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

  for (const part of (existingPath ?? "").split(delimiter)) addDir(part)
  for (const dir of sharedTrustedDirs(userHome, env, pathMod, true)) addDir(dir)
  if (fsMod) {
    for (const dir of [
      pathMod.join(userHome, ".fnm", "aliases", "default", "bin"),
      pathMod.join(userHome, ".local", "share", "fnm", "aliases", "default", "bin"),
      pathMod.join(userHome, ".nvm", "current", "bin"),
    ]) {
      if (fsMod.existsSync(dir)) addDir(dir)
    }
  }
  for (const sysDir of ["/usr/bin", "/bin", "/usr/sbin", "/sbin"]) addDir(sysDir)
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
  readonly env?: Readonly<Record<string, string | undefined>>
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
    sharedTrustedDirs(params.userHome, params.env, params.pathMod, false),
    params.envPath,
    params.fsMod,
    params.pathMod,
  )
}

export interface PackagedCliCandidate {
  readonly binScript: string | null
  readonly cliEntry: string | null
}

const EXACT_SYSTEM_TEMP_ROOTS = new Set([
  "/tmp", "/private/tmp", "/var/folders", "/private/var/folders", "/var/tmp", "/private/var/tmp",
])
const KNOWN_PACKAGE_ENTRY_DIRS = new Set(["dist", "bin", "src"])

export function isExactSystemTempRoot(normPath: string): boolean {
  return EXACT_SYSTEM_TEMP_ROOTS.has(normPath)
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
  return { binScript: realBin, cliEntry: realCli }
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

function stripJsoncComments(raw: string): string {
  let noComments = ""
  let inStr = false
  let esc = false
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!
    const next = raw[i + 1]
    if (inStr) {
      noComments += ch
      if (esc) esc = false
      else if (ch === "\\") esc = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') {
      inStr = true
      noComments += ch
    } else if (ch === "/" && next === "/") {
      i += 1
      while (i + 1 < raw.length && raw[i + 1] !== "\n" && raw[i + 1] !== "\r") i += 1
    } else if (ch === "/" && next === "*") {
      i += 2
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) {
        if (raw[i] === "\n") noComments += "\n"
        i += 1
      }
      i += 1
    } else {
      noComments += ch
    }
  }
  let cleaned = ""
  inStr = false
  esc = false
  for (let i = 0; i < noComments.length; i += 1) {
    const ch = noComments[i]!
    if (inStr) {
      cleaned += ch
      if (esc) esc = false
      else if (ch === "\\") esc = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') inStr = true
    if (ch === ",") {
      let k = i + 1
      while (k < noComments.length && /\s/.test(noComments[k]!)) k += 1
      if (noComments[k] === "}" || noComments[k] === "]") continue
    }
    cleaned += ch
  }
  return cleaned
}

function extractOpenCodePluginSpecifiers(parsed: unknown): string[] {
  if (!isRecord(parsed)) return []
  const out: string[] = []
  for (const list of [parsed.plugin, parsed.plugins]) {
    if (!Array.isArray(list)) continue
    for (const item of list) {
      if (typeof item === "string" && item.trim()) {
        out.push(item.trim())
      } else if (isRecord(item)) {
        for (const key of ["package", "path", "url"]) {
          const val = item[key]
          if (typeof val === "string" && val.trim()) {
            out.push(val.trim())
            break
          }
        }
      }
    }
  }
  return out
}

function parseFileUrlToPath(specifier: string): string | null {
  if (!specifier.startsWith("file://")) return null
  try {
    const u = new URL(specifier)
    if (u.protocol !== "file:") return null
    if (u.hostname && u.hostname !== "localhost") return null
    const decoded = decodeURIComponent(u.pathname)
    if (/^\/[A-Za-z]:\//.test(decoded)) return decoded.slice(1)
    return decoded || null
  } catch {
    // intentional: malformed file:// plugin URL is ignored during OpenCode config discovery
    return null
  }
}

function resolvePluginEntryPath(
  specifier: string,
  configDir: string | undefined,
  userHome: string,
  pathMod: PathLike,
): string | null {
  const trimmed = specifier.trim()
  if (!trimmed) return null
  if (trimmed.startsWith("file://")) return parseFileUrlToPath(trimmed)
  if (trimmed === "~") return userHome
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return pathMod.join(userHome, trimmed.slice(2))
  }
  if (isAbsoluteDir(trimmed)) return trimmed
  if (configDir && (trimmed.startsWith("./") || trimmed.startsWith("../"))) {
    return pathMod.resolve(configDir, trimmed)
  }
  return null
}

function discoverFromOpenCodeConfig(params: {
  readonly userHome: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly fsMod: FsLike
  readonly pathMod: PathLike
}): PackagedCliCandidate | null {
  const { userHome, env, fsMod, pathMod } = params
  const configFiles: string[] = []
  const seenConfigs = new Set<string>()
  const pushConfig = (filePath: string): void => {
    const resolved = pathMod.resolve(filePath)
    if (!resolved || seenConfigs.has(resolved)) return
    seenConfigs.add(resolved)
    configFiles.push(resolved)
  }

  const xdgConfig = env.XDG_CONFIG_HOME?.trim() ?? ""
  if (xdgConfig && isAbsoluteDir(xdgConfig)) {
    pushConfig(pathMod.join(xdgConfig, "opencode", "opencode.jsonc"))
    pushConfig(pathMod.join(xdgConfig, "opencode", "opencode.json"))
  }
  pushConfig(pathMod.join(userHome, ".config", "opencode", "opencode.jsonc"))
  pushConfig(pathMod.join(userHome, ".config", "opencode", "opencode.json"))

  const forbiddenRoots = new Set<string>(["/", "/Users", "/home"])
  const addForbiddenRoot = (raw: string | undefined): void => {
    const trimmed = raw?.trim() ?? ""
    if (!trimmed || !isAbsoluteDir(trimmed)) return
    const resolved = pathMod.resolve(trimmed)
    forbiddenRoots.add(normalizePathForContain(resolved))
    const real = resolveRealPathStrict(resolved, fsMod)
    if (real) forbiddenRoots.add(normalizePathForContain(real))
  }
  addForbiddenRoot(userHome)
  addForbiddenRoot(env.TMPDIR)

  const probedDirs = new Set<string>()
  for (const cfgPath of configFiles) {
    if (!isRegularFile(cfgPath, fsMod)) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(stripJsoncComments(fsMod.readFileSync(cfgPath, "utf8")))
    } catch {
      // intentional: malformed opencode.json(c) fails soft to next candidate
      continue
    }
    const cfgDir = dirNameOf(cfgPath, pathMod)
    for (const spec of extractOpenCodePluginSpecifiers(parsed)) {
      const target = resolvePluginEntryPath(spec, cfgDir, userHome, pathMod)
      if (!target) continue
      const realTarget = resolveRealPathStrict(target, fsMod)
      const bases = realTarget && realTarget !== target ? [target, realTarget] : [target]
      const candidates: string[] = []
      for (const base of bases) {
        candidates.push(base)
        const parent1 = dirNameOf(base, pathMod)
        if (parent1 && (isRegularFile(base, fsMod) || KNOWN_PACKAGE_ENTRY_DIRS.has(baseNameOf(base, pathMod)))) {
          candidates.push(parent1)
        }
        if (parent1 && KNOWN_PACKAGE_ENTRY_DIRS.has(baseNameOf(parent1, pathMod))) {
          const parent2 = dirNameOf(parent1, pathMod)
          if (parent2) candidates.push(parent2)
        }
      }
      for (const dir of candidates) {
        if (!dir || probedDirs.has(dir)) continue
        probedDirs.add(dir)
        const resolvedDir = pathMod.resolve(dir)
        const normDir = normalizePathForContain(resolvedDir)
        const realDir = resolveRealPathStrict(resolvedDir, fsMod)
        const normReal = realDir ? normalizePathForContain(realDir) : ""
        const isDisallowed =
          !normDir || !normReal || forbiddenRoots.has(normDir) || forbiddenRoots.has(normReal) ||
          isExactSystemTempRoot(normDir) || isExactSystemTempRoot(normReal)
        if (isDisallowed) continue
        const hit = probePackageRoot(dir, null, fsMod, pathMod)
        if (hit) return hit
      }
    }
  }
  return null
}

export function resolveInstalledCliCandidate(params: {
  readonly homeDir: string
  readonly userHome: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly fsMod: FsLike
  readonly pathMod: PathLike
}): PackagedCliCandidate {
  const { homeDir, userHome, env, fsMod, pathMod } = params

  // 0. Validated active OpenCode user config (~/.config/opencode/opencode.json{,c}) BEFORE caches or stale .local-builds
  const fromConfig = discoverFromOpenCodeConfig({ userHome, env, fsMod, pathMod })
  if (fromConfig) return fromConfig

  const seenDirs = new Set<string>()
  const addUnique = (list: string[], candidate: string | undefined): void => {
    const clean = candidate?.trim() ?? ""
    if (!clean || !isAbsoluteDir(clean) || seenDirs.has(clean)) return
    seenDirs.add(clean)
    list.push(clean)
  }

  const probeContainedEntry = (baseDir: string, entry: string): PackagedCliCandidate | null =>
    probePackageRoot(pathMod.join(baseDir, entry, "node_modules", "hivemind-substrate"), [baseDir], fsMod, pathMod) ??
    probePackageRoot(pathMod.join(baseDir, entry), [baseDir], fsMod, pathMod)

  // 1. OpenCode npm plugin caches (~/.cache/opencode/npm/hivemind-substrate@*)
  const npmCacheDirs: string[] = []
  if (env.XDG_CACHE_HOME?.trim()) addUnique(npmCacheDirs, pathMod.join(env.XDG_CACHE_HOME.trim(), "opencode", "npm"))
  addUnique(npmCacheDirs, pathMod.join(userHome, ".cache", "opencode", "npm"))
  for (const npmDir of npmCacheDirs) {
    const entries = [...safeReadDirEntries(npmDir, fsMod)]
      .filter((e) => isSafeChildEntry(e, false) && (e === "hivemind-substrate" || e.startsWith("hivemind-substrate@")))
      .sort(compareCacheEntryDesc)
    for (const entry of entries) {
      const hit = probeContainedEntry(npmDir, entry)
      if (hit) return hit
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
      const hit = probeContainedEntry(lbDir, entry)
      if (hit) return hit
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
  const augmentedPath = buildAugmentedPath(env.PATH, userHome, pathMod, fsMod, env)
  const spawnEnv: Record<string, string | undefined> = {
    ...env,
    PATH: augmentedPath,
    HIVEMIND_HOME: homeDir,
  }

  // 1. Explicit host/test override
  if (spawnCommand && spawnCommand.length > 0) {
    return { cmd: spawnCommand[0]!, args: spawnCommand.slice(1), env: spawnEnv }
  }

  const daemonArgs = ["daemon", "start", "--home", homeDir]
  const bunAbs = resolveBunExecutable({ userHome, env, envPath: env.PATH, versions, execPath, fsMod, pathMod })
  const buildExecSpec = (binPath: string): DaemonSpawnSpec => {
    // Resolve symlinks; spawn bun directly for JS/TS scripts so launchd minimal PATH never fails on `#!/usr/bin/env bun`.
    const realTarget = resolveRealPathSafe(binPath, fsMod)
    if (bunAbs && SCRIPT_EXT_RE.test(realTarget)) {
      return { cmd: bunAbs, args: ["run", realTarget, ...daemonArgs], env: spawnEnv }
    }
    return { cmd: binPath, args: daemonArgs, env: spawnEnv }
  }

  // 2. Explicit HIVEMIND_BIN
  const envBin = typeof env.HIVEMIND_BIN === "string" ? env.HIVEMIND_BIN.trim() : ""
  if (envBin && isAbsoluteDir(envBin) && isRegularFile(envBin, fsMod)) {
    return buildExecSpec(envBin)
  }

  // 3. Packaged local CLI binary relative to moduleDir OR OpenCode plugin install caches BEFORE global PATH fallback
  const fromModule = resolvePackagedCliCandidate(moduleDir, fsMod, pathMod)
  const packaged =
    fromModule.cliEntry || fromModule.binScript
      ? fromModule
      : resolveInstalledCliCandidate({ homeDir, userHome, env, fsMod, pathMod })
  if (packaged.cliEntry && bunAbs) {
    return { cmd: bunAbs, args: ["run", resolveRealPathSafe(packaged.cliEntry, fsMod), ...daemonArgs], env: spawnEnv }
  }
  if (packaged.binScript) return buildExecSpec(packaged.binScript)

  // 4. Trusted user/system absolute search + PATH -> fallback "hivemind"
  const resolvedBin = findBinaryInDirs("hivemind", sharedTrustedDirs(userHome, env, pathMod, true), env.PATH, fsMod, pathMod)
  return resolvedBin ? buildExecSpec(resolvedBin) : { cmd: "hivemind", args: daemonArgs, env: spawnEnv }
}

const MAX_CAPTURED_STDERR_BYTES = 4096

function isShortLivedCliWrapper(args: readonly string[]): boolean {
  return args.includes("daemon") && args.includes("start") && !args.includes("--foreground")
}

function decodeStderrChunk(chunk: unknown): string {
  if (typeof chunk === "string") return chunk
  if (chunk instanceof Uint8Array) return new TextDecoder().decode(chunk)
  return typeof chunk === "number" || typeof chunk === "boolean" ? String(chunk) : ""
}

export function spawnDaemonDetached(
  childProcMod: ChildProcessLike,
  spec: DaemonSpawnSpec,
): { readonly getFailure: () => string | null; readonly getStderrExcerpt: () => string; readonly closeStderr: () => void } {
  let spawnError: string | null = null
  let exitFailureBase: string | null = null
  let stderrBuf = ""
  const captureStderr = isShortLivedCliWrapper(spec.args)
  const child = childProcMod.spawn(spec.cmd, spec.args, {
    detached: true,
    stdio: captureStderr ? ["ignore", "ignore", "pipe"] : "ignore",
    env: spec.env,
  })
  const stderrStream = captureStderr ? (child.stderr ?? null) : null
  if (stderrStream) {
    stderrStream.on?.("error", () => {
      // intentional: swallow stderr pipe errors so Electron Main never receives uncaught stream errors
    })
    stderrStream.on?.("data", (chunk) => {
      if (stderrBuf.length >= MAX_CAPTURED_STDERR_BYTES) return
      const text = decodeStderrChunk(chunk)
      if (!text) return
      stderrBuf = (stderrBuf + text).slice(0, MAX_CAPTURED_STDERR_BYTES)
    })
    stderrStream.unref?.()
  }
  child.on?.("error", (err) => {
    spawnError = err.message
  })
  child.on?.("exit", (code, signal) => {
    if (code !== 0) {
      exitFailureBase = `Hivemind daemon failed to start (exit=${code === null ? "null" : String(code)}, signal=${signal ?? "null"}, cmd=${spec.cmd})`
    }
  })
  child.unref()
  return {
    getFailure: () => {
      if (spawnError) return spawnError
      if (!exitFailureBase) return null
      const excerpt = stderrBuf.trim()
      return excerpt ? `${exitFailureBase}: ${excerpt}` : exitFailureBase
    },
    getStderrExcerpt: () => stderrBuf.trim(),
    closeStderr: () => {
      try {
        stderrStream?.destroy?.()
      } catch {
        // intentional: best-effort stderr pipe cleanup on timeout or dispose
      }
    },
  }
}
