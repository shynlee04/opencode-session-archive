import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

export const DAEMON_API_VERSION = 2
export const DAEMON_CAPABILITIES = [
  "trajectory_v1",
  "recent_sessions_v1",
  "slim_hub_v2",
  "models_prefetch_v1",
  "setup_v2",
] as const
export type DaemonCapability = (typeof DAEMON_CAPABILITIES)[number]

export const HIVEMIND_DAEMON_CMD_RE = /hivemind|src[\\/]daemon[\\/]index\.ts/i
export const DEFAULT_DAEMON_START_TIMEOUT_MS = 10_000
export const IGNORED_REPOS_FILENAME = "ignored-repos.json"

const BUN_BINARY_NAME_RE = /^bun(?:\.exe)?$/i
const OPENCODE_WORKTREE_RE = /\/\.local\/share\/opencode\/worktree(?:\/|$)/
const MAX_GIT_ROOT_WALK_DEPTH = 32

const AUTOREG_EXCLUDED_SEGMENTS = new Set([
  ".hivemind",
  ".hivemind-extracted",
  ".git",
  "node_modules",
  ".agents",
  ".claude",
  ".codex",
  ".cursor",
  ".gemini",
  ".opencode",
  ".config",
  ".local",
  ".audit",
  ".obsidian",
  ".local-builds",
  "dist",
  "build",
])

export interface VerifyDaemonPidForSignalOptions {
  readonly currentPid?: number
  readonly rawPath?: string
  readonly spawnSyncFn?: typeof spawnSync
}

export interface DiscoveredOpenCodePackage {
  readonly packageRoot: string
  readonly daemonEntry: string | null
  readonly cliEntry: string | null
  readonly binScript: string | null
}

export interface ResolveAutoStartOverrides {
  readonly execPath?: string
  readonly rawPath?: string
  readonly metaDir?: string
  readonly hivemindBinEnv?: string
  readonly includeTrustedDirs?: boolean
  readonly userHome?: string
  readonly xdgConfigHome?: string
  readonly opencodeConfigPaths?: readonly string[]
}

function isRegularFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile()
  } catch {
    // intentional: missing or inaccessible candidate is not a runnable file
    return false
  }
}

function resolveRealPathStrict(targetPath: string): string | null {
  try {
    return realpathSync(targetPath)
  } catch {
    // intentional: unresolvable symlink fails closed inside trust checks
    return null
  }
}

function normalizePosixSlashed(raw: string): string {
  const unified = raw.replaceAll("\\", "/")
  return unified.length > 1 ? unified.replace(/\/+$/, "") : unified
}

function isWithinRealRoot(realRoot: string, targetPath: string): boolean {
  const realTarget = resolveRealPathStrict(targetPath)
  if (!realTarget) return false
  const normRoot = normalizePosixSlashed(realRoot)
  const normTarget = normalizePosixSlashed(realTarget)
  if (!normRoot || normRoot === "/") return false
  return normTarget === normRoot || normTarget.startsWith(`${normRoot}/`)
}

function isSystemTempPath(slashedPath: string): boolean {
  return (
    slashedPath === "/tmp" ||
    slashedPath.startsWith("/tmp/") ||
    slashedPath === "/private/tmp" ||
    slashedPath.startsWith("/private/tmp/") ||
    slashedPath === "/var/folders" ||
    slashedPath.startsWith("/var/folders/") ||
    slashedPath === "/private/var/folders" ||
    slashedPath.startsWith("/private/var/folders/") ||
    slashedPath === "/var/tmp" ||
    slashedPath.startsWith("/var/tmp/") ||
    slashedPath === "/private/var/tmp" ||
    slashedPath.startsWith("/private/var/tmp/")
  )
}

function expandAllowedPrefixForms(prefixes: readonly string[] | undefined): string[] {
  if (!prefixes || prefixes.length === 0) return []
  const forms = new Set<string>()
  for (const raw of prefixes) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    const resolved = normalizePosixSlashed(path.resolve(trimmed))
    if (resolved && resolved !== "/" && !isExactSystemTempRoot(resolved)) {
      forms.add(resolved)
    }
    const real = resolveRealPathStrict(path.resolve(trimmed))
    if (real) {
      const realNorm = normalizePosixSlashed(real)
      if (realNorm && realNorm !== "/" && !isExactSystemTempRoot(realNorm)) {
        forms.add(realNorm)
      }
    }
  }
  return [...forms]
}

function isExactSystemTempRoot(normPath: string): boolean {
  return (
    normPath === "/tmp" ||
    normPath === "/private/tmp" ||
    normPath === "/var/folders" ||
    normPath === "/private/var/folders" ||
    normPath === "/var/tmp" ||
    normPath === "/private/var/tmp"
  )
}

function matchesAnyPrefix(normPath: string, prefixForms: readonly string[]): boolean {
  return prefixForms.some((prefix) => normPath === prefix || normPath.startsWith(`${prefix}/`))
}

export function setBoundedMapEntry<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (map.has(key)) map.delete(key)
  map.set(key, value)
  while (map.size > maxSize) {
    const oldestKey = map.keys().next().value
    if (oldestKey === undefined) break
    map.delete(oldestKey)
  }
}

export function isIgnoredRepoPath(candidatePath: string, ignoredPaths: readonly string[]): boolean {
  if (ignoredPaths.length === 0) return false
  const normalized = normalizeRepoFilterPath(candidatePath)
  const resolved = path.resolve(candidatePath.trim() || ".")
  for (const ignored of ignoredPaths) {
    if (!ignored) continue
    if (
      normalized === ignored ||
      normalized.startsWith(`${ignored}/`) ||
      resolved === ignored ||
      resolved.startsWith(`${ignored}/`)
    ) {
      return true
    }
  }
  return false
}

export function normalizeRepoFilterPath(rawPath: string): string {
  const trimmed = rawPath.trim()
  if (!trimmed) return ""
  const resolved = path.resolve(trimmed)
  return resolveRealPathStrict(resolved) ?? resolved
}

export function readIgnoredReposSync(homeDirOverride?: string): string[] {
  const filePath = path.join(resolveDaemonHomeDir(homeDirOverride), IGNORED_REPOS_FILENAME)
  if (!existsSync(filePath)) return []
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as unknown
    const list = Array.isArray(raw)
      ? raw
      : raw && typeof raw === "object" && Array.isArray((raw as { paths?: unknown }).paths)
        ? (raw as { paths: unknown[] }).paths
        : []
    const deduped = new Set<string>()
    for (const item of list) {
      if (typeof item !== "string") continue
      const normalized = normalizeRepoFilterPath(item)
      if (normalized) deduped.add(normalized)
    }
    return [...deduped].sort()
  } catch {
    // intentional: corrupt ignored-repos.json degrades safely to empty ignore set
    return []
  }
}

export function findEnclosingGitRoot(
  candidatePath: string,
  allowAutoRegisterPrefixes?: readonly string[],
): string | null {
  const trimmed = candidatePath.trim()
  if (!trimmed) return null
  if (isAutoRegisterExcludedPath(trimmed, allowAutoRegisterPrefixes)) return null
  let cur = normalizeRepoFilterPath(trimmed)
  if (!cur || !existsSync(cur)) return null
  try {
    if (!statSync(cur).isDirectory()) {
      cur = path.dirname(cur)
    }
  } catch {
    // intentional: inaccessible candidate cannot resolve enclosing git root
    return null
  }
  const userHome = normalizeRepoFilterPath(process.env.HOME?.trim() || homedir())
  for (let depth = 0; depth < MAX_GIT_ROOT_WALK_DEPTH; depth += 1) {
    if (!cur || cur === "/" || cur === userHome) return null
    if (isAutoRegisterExcludedPath(cur, allowAutoRegisterPrefixes)) return null
    if (existsSync(path.join(cur, ".git"))) {
      return cur
    }
    const parent = path.dirname(cur)
    if (parent === cur) return null
    cur = parent
  }
  return null
}

export function buildRequestSignal(
  options: { readonly timeoutMs?: number; readonly signal?: AbortSignal },
  defaultTimeoutMs: number,
): AbortSignal {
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

export function isAbortOrTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  return err.name === "AbortError" || err.name === "TimeoutError"
}

export function isAutoRegisterExcludedPath(
  candidatePath: string,
  allowAutoRegisterPrefixes?: readonly string[],
): boolean {
  const trimmed = candidatePath.trim()
  if (!trimmed || trimmed === "/") return true
  const rawSlashed = normalizePosixSlashed(trimmed)
  const resolved = path.resolve(trimmed)
  const resolvedSlashed = normalizePosixSlashed(resolved)
  const real = resolveRealPathStrict(resolved)
  const realSlashed = real ? normalizePosixSlashed(real) : resolvedSlashed

  const allowPrefixForms = expandAllowedPrefixForms(allowAutoRegisterPrefixes)
  const exemptFromSystemTemp =
    allowPrefixForms.length > 0 &&
    matchesAnyPrefix(resolvedSlashed, allowPrefixForms) &&
    matchesAnyPrefix(realSlashed, allowPrefixForms)

  const checks = new Set([rawSlashed, resolvedSlashed, realSlashed])
  for (const p of checks) {
    if (!p || p === "/") return true
    if (!exemptFromSystemTemp && isSystemTempPath(p)) {
      return true
    }
    if (OPENCODE_WORKTREE_RE.test(p)) {
      return true
    }
    const segments = p.split("/").filter(Boolean)
    if (
      segments.some(
        (seg) =>
          AUTOREG_EXCLUDED_SEGMENTS.has(seg) ||
          seg.includes("-rollback-") ||
          seg.startsWith(".desk-gate"),
      )
    ) {
      return true
    }
  }
  return false
}

export function trustedBinaryDirs(userHomeOverride?: string): string[] {
  const home = userHomeOverride?.trim() || process.env.HOME?.trim() || homedir()
  return [
    path.join(home, ".bun", "bin"),
    path.join(home, ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    path.join(home, ".mise", "shims"),
    path.join(home, ".asdf", "shims"),
    path.join(home, ".volta", "bin"),
    path.join(home, ".npm-global", "bin"),
  ]
}

export function isBunBinaryPath(execPath: string): boolean {
  if (!execPath || !isRegularFile(execPath)) return false
  if (!BUN_BINARY_NAME_RE.test(path.basename(execPath))) return false
  const real = resolveRealPathStrict(execPath)
  if (!real) return false
  return BUN_BINARY_NAME_RE.test(path.basename(real))
}

export function buildLaunchdSafePath(existingPath: string | undefined, userHomeOverride?: string): string {
  const seen = new Set<string>()
  const dirs: string[] = []
  const addDir = (dir: string): void => {
    const trimmed = dir.trim()
    if (!trimmed || !path.isAbsolute(trimmed) || seen.has(trimmed)) return
    seen.add(trimmed)
    dirs.push(trimmed)
  }
  for (const part of (existingPath ?? "").split(path.delimiter)) addDir(part)
  for (const dir of trustedBinaryDirs(userHomeOverride)) addDir(dir)
  addDir("/usr/bin")
  addDir("/bin")
  addDir("/usr/sbin")
  addDir("/sbin")
  return dirs.join(path.delimiter)
}

function findExecutableInDirs(
  binName: string,
  extraPath: string | undefined,
  includeTrustedDirs = true,
  userHomeOverride?: string,
): string | null {
  const searchDirs = includeTrustedDirs ? [...trustedBinaryDirs(userHomeOverride)] : []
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

// Fail-CLOSED PID verifier strictly for destructive signal (SIGTERM) authorization.
// Unlike lock.ts:isHivemindDaemonProcess (which fails OPEN to protect locks), this returns false on ANY failure.
export function isVerifiedHivemindDaemonPidForSignal(
  pid: number,
  healthPid: number | null | undefined,
  options: VerifyDaemonPidForSignalOptions = {},
): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  if (!Number.isInteger(healthPid) || healthPid !== pid) return false
  const selfPid = options.currentPid ?? process.pid
  if (pid === selfPid) return false

  const psBin = isRegularFile("/bin/ps")
    ? "/bin/ps"
    : isRegularFile("/usr/bin/ps")
      ? "/usr/bin/ps"
      : "ps"
  const envPath = buildLaunchdSafePath(options.rawPath ?? process.env.PATH)
  const runSpawnSync = options.spawnSyncFn ?? spawnSync
  try {
    const proc = runSpawnSync(psBin, ["-p", String(pid), "-o", "command="], {
      encoding: "utf8",
      timeout: 1_000,
      env: { ...process.env, PATH: envPath },
    })
    if (proc.error || proc.status !== 0 || proc.signal !== null) {
      return false
    }
    const cmd = typeof proc.stdout === "string" ? proc.stdout.trim() : ""
    if (cmd.length === 0) {
      return false
    }
    return HIVEMIND_DAEMON_CMD_RE.test(cmd)
  } catch {
    // intentional: fail-closed on any ps invocation error before sending SIGTERM
    return false
  }
}

export function stripJsoncComments(raw: string): string {
  let out = ""
  let inString = false
  let escaped = false
  let i = 0
  while (i < raw.length) {
    const ch = raw[i]!
    const next = raw[i + 1]
    if (inString) {
      out += ch
      if (escaped) {
        escaped = false
      } else if (ch === "\\") {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      i += 1
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      i += 1
      continue
    }
    if (ch === "/" && next === "/") {
      i += 2
      while (i < raw.length && raw[i] !== "\n" && raw[i] !== "\r") i += 1
      continue
    }
    if (ch === "/" && next === "*") {
      i += 2
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) {
        if (raw[i] === "\n") out += "\n"
        i += 1
      }
      i += 2
      continue
    }
    out += ch
    i += 1
  }

  // Strip trailing commas before '}' or ']' outside double-quoted strings
  let cleaned = ""
  inString = false
  escaped = false
  for (let j = 0; j < out.length; j += 1) {
    const ch = out[j]!
    if (inString) {
      cleaned += ch
      if (escaped) escaped = false
      else if (ch === "\\") escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      cleaned += ch
      continue
    }
    if (ch === ",") {
      let k = j + 1
      while (k < out.length && /\s/.test(out[k]!)) k += 1
      if (out[k] === "}" || out[k] === "]") {
        continue
      }
    }
    cleaned += ch
  }
  return cleaned
}

function extractPluginEntrySpecifiers(parsed: unknown): string[] {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return []
  const obj = parsed as Record<string, unknown>
  const rawLists = [obj.plugin, obj.plugins]
  const out: string[] = []
  for (const list of rawLists) {
    if (!Array.isArray(list)) continue
    for (const item of list) {
      if (typeof item === "string" && item.trim()) {
        out.push(item.trim())
      } else if (item && typeof item === "object" && !Array.isArray(item)) {
        const rec = item as Record<string, unknown>
        for (const key of ["package", "path", "url"] as const) {
          const val = rec[key]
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

function resolvePluginEntryToPath(specifier: string, configDir: string, userHome: string): string | null {
  const trimmed = specifier.trim()
  if (!trimmed) return null
  if (trimmed.startsWith("file://")) {
    try {
      return fileURLToPath(trimmed)
    } catch {
      // intentional: malformed file URL is ignored during OpenCode config plugin discovery
      return null
    }
  }
  if (trimmed === "~") return userHome
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(userHome, trimmed.slice(2))
  }
  if (path.isAbsolute(trimmed)) return trimmed
  if (trimmed.startsWith("./") || trimmed.startsWith("../")) {
    return path.resolve(configDir, trimmed)
  }
  return null
}

function probeValidatedHivemindPackageRoot(candidateDir: string): DiscoveredOpenCodePackage | null {
  if (!candidateDir || !path.isAbsolute(candidateDir)) return null
  const realRoot = resolveRealPathStrict(path.resolve(candidateDir))
  if (!realRoot) return null
  const pkgPath = path.join(realRoot, "package.json")
  if (!isRegularFile(pkgPath) || !isWithinRealRoot(realRoot, pkgPath)) return null
  try {
    const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as { name?: unknown }
    if (parsed?.name !== "hivemind-substrate") return null
  } catch {
    // intentional: unreadable or malformed package.json fails closed
    return null
  }

  const daemonCandidate = path.join(realRoot, "src", "daemon", "index.ts")
  const cliCandidate = path.join(realRoot, "src", "cli", "index.ts")
  const binCandidate = path.join(realRoot, "bin", "hivemind.mjs")

  const daemonEntry =
    isRegularFile(daemonCandidate) && isWithinRealRoot(realRoot, daemonCandidate)
      ? resolveRealPathStrict(daemonCandidate)
      : null
  const cliEntry =
    isRegularFile(cliCandidate) && isWithinRealRoot(realRoot, cliCandidate)
      ? resolveRealPathStrict(cliCandidate)
      : null
  const binScript =
    isRegularFile(binCandidate) && isWithinRealRoot(realRoot, binCandidate)
      ? resolveRealPathStrict(binCandidate)
      : null

  if (!daemonEntry && !cliEntry && !binScript) return null
  return { packageRoot: realRoot, daemonEntry, cliEntry, binScript }
}

export function discoverHivemindPackageFromOpenCodeConfig(options: {
  readonly userHome?: string
  readonly xdgConfigHome?: string
  readonly opencodeConfigPaths?: readonly string[]
} = {}): DiscoveredOpenCodePackage | null {
  const userHome = options.userHome?.trim() || process.env.HOME?.trim() || homedir()
  const xdgConfigHome =
    options.xdgConfigHome !== undefined ? options.xdgConfigHome.trim() : process.env.XDG_CONFIG_HOME?.trim() ?? ""

  const configPaths: string[] = []
  const seenConfigPaths = new Set<string>()
  const pushConfig = (filePath: string): void => {
    const resolved = path.resolve(filePath)
    if (seenConfigPaths.has(resolved)) return
    seenConfigPaths.add(resolved)
    configPaths.push(resolved)
  }

  if (options.opencodeConfigPaths && options.opencodeConfigPaths.length > 0) {
    for (const p of options.opencodeConfigPaths) {
      if (p.trim()) pushConfig(p)
    }
  } else {
    if (xdgConfigHome && path.isAbsolute(xdgConfigHome)) {
      pushConfig(path.join(xdgConfigHome, "opencode", "opencode.jsonc"))
      pushConfig(path.join(xdgConfigHome, "opencode", "opencode.json"))
    }
    pushConfig(path.join(userHome, ".config", "opencode", "opencode.jsonc"))
    pushConfig(path.join(userHome, ".config", "opencode", "opencode.json"))
  }

  const probedDirs = new Set<string>()
  for (const cfgPath of configPaths) {
    if (!isRegularFile(cfgPath)) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(stripJsoncComments(readFileSync(cfgPath, "utf8")))
    } catch {
      // intentional: malformed opencode.json(c) fails soft to next config candidate
      continue
    }
    const configDir = path.dirname(cfgPath)
    for (const spec of extractPluginEntrySpecifiers(parsed)) {
      const targetPath = resolvePluginEntryToPath(spec, configDir, userHome)
      if (!targetPath) continue
      const dirCandidates = [targetPath, path.dirname(targetPath), path.dirname(path.dirname(targetPath))]
      const realTarget = resolveRealPathStrict(targetPath)
      if (realTarget && realTarget !== targetPath) {
        dirCandidates.push(realTarget, path.dirname(realTarget), path.dirname(path.dirname(realTarget)))
      }
      for (const dir of dirCandidates) {
        if (!dir || probedDirs.has(dir)) continue
        probedDirs.add(dir)
        const hit = probeValidatedHivemindPackageRoot(dir)
        if (hit) return hit
      }
    }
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

function resolveCommandFromDiscoveredPackage(
  pkg: DiscoveredOpenCodePackage,
  bunBin: string | null,
  homeDir: string,
  envPath: string,
): { readonly cmd: string; readonly args: string[]; readonly envPath: string } | null {
  if (bunBin && pkg.daemonEntry) {
    return { cmd: bunBin, args: ["run", pkg.daemonEntry, "--home", homeDir], envPath }
  }
  if (bunBin && pkg.cliEntry) {
    return { cmd: bunBin, args: ["run", pkg.cliEntry, "daemon", "start", "--home", homeDir], envPath }
  }
  if (pkg.binScript) {
    if (bunBin && /\.(?:[cm]?[jt]s)$/i.test(pkg.binScript)) {
      return { cmd: bunBin, args: ["run", pkg.binScript, "daemon", "start", "--home", homeDir], envPath }
    }
    return { cmd: pkg.binScript, args: ["daemon", "start", "--home", homeDir], envPath }
  }
  return null
}

export function resolveAutoStartCommand(
  homeDir: string,
  overrides: ResolveAutoStartOverrides = {},
): { readonly cmd: string; readonly args: string[]; readonly envPath: string } {
  const userHome = overrides.userHome?.trim() || process.env.HOME?.trim() || homedir()
  const rawPath = overrides.rawPath !== undefined ? overrides.rawPath : process.env.PATH
  const execPath = overrides.execPath ?? process.execPath
  const includeTrustedDirs = overrides.includeTrustedDirs !== false
  const envPath = buildLaunchdSafePath(rawPath, userHome)
  const bunBin =
    (typeof process.versions.bun === "string" && isBunBinaryPath(execPath) ? execPath : null) ??
    findExecutableInDirs("bun", rawPath, includeTrustedDirs, userHome)

  const metaDir =
    overrides.metaDir !== undefined ? overrides.metaDir : (typeof import.meta.dir === "string" ? path.resolve(import.meta.dir, "..") : "")
  if (metaDir && isOwnSourceDaemonDir(metaDir) && bunBin) {
    const daemonEntry = path.resolve(metaDir, "index" + ".ts")
    if (isRegularFile(daemonEntry)) {
      return { cmd: bunBin, args: ["run", daemonEntry, "--home", homeDir], envPath }
    }
  }
  if (metaDir) {
    const metaPkg = probeValidatedHivemindPackageRoot(metaDir)
    const metaCmd = metaPkg ? resolveCommandFromDiscoveredPackage(metaPkg, bunBin, homeDir, envPath) : null
    if (metaCmd) return metaCmd
  }

  const envBin = (overrides.hivemindBinEnv !== undefined ? overrides.hivemindBinEnv : process.env.HIVEMIND_BIN)?.trim()
  if (envBin && path.isAbsolute(envBin) && isRegularFile(envBin)) {
    const realEnvBin = resolveRealPathStrict(envBin) ?? envBin
    if (bunBin && /\.(?:[cm]?[jt]s)$/i.test(realEnvBin)) {
      return { cmd: bunBin, args: ["run", realEnvBin, "daemon", "start", "--home", homeDir], envPath }
    }
    return { cmd: realEnvBin, args: ["daemon", "start", "--home", homeDir], envPath }
  }

  // Scan validated hivemind-substrate package roots from ~/.config/opencode/opencode.json(c) before global PATH fallback
  const shouldScanOpenCodeConfig =
    includeTrustedDirs ||
    overrides.userHome !== undefined ||
    overrides.xdgConfigHome !== undefined ||
    overrides.opencodeConfigPaths !== undefined
  const discoveredPkg = shouldScanOpenCodeConfig
    ? discoverHivemindPackageFromOpenCodeConfig({
        userHome,
        xdgConfigHome: overrides.xdgConfigHome,
        opencodeConfigPaths: overrides.opencodeConfigPaths,
      })
    : null
  if (discoveredPkg) {
    const pkgCmd = resolveCommandFromDiscoveredPackage(discoveredPkg, bunBin, homeDir, envPath)
    if (pkgCmd) return pkgCmd
  }

  const hivemindBin = findExecutableInDirs("hivemind", rawPath, includeTrustedDirs, userHome)
  if (hivemindBin) {
    const realBin = resolveRealPathStrict(hivemindBin) ?? hivemindBin
    if (bunBin && /\.(?:[cm]?[jt]s)$/i.test(realBin)) {
      return { cmd: bunBin, args: ["run", realBin, "daemon", "start", "--home", homeDir], envPath }
    }
    return { cmd: realBin, args: ["daemon", "start", "--home", homeDir], envPath }
  }

  return { cmd: "hivemind", args: ["daemon", "start", "--home", homeDir], envPath }
}

export function resolveDaemonHomeDir(homeDirOverride?: string): string {
  const raw = homeDirOverride?.trim() || process.env.HIVEMIND_HOME?.trim()
  if (raw) return path.resolve(raw)
  return path.join(homedir(), ".hivemind")
}

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM"
  }
}

export async function recycleStaleDaemonOnce(params: {
  readonly pid: number
  readonly healthPid: number
  readonly apiVersion: number
  readonly requiredApiVersion: number
  readonly homeDir: string
  readonly waitTimeoutMs: number
  readonly onCacheClear?: () => void
}): Promise<void> {
  if (!isPidAlive(params.pid)) {
    params.onCacheClear?.()
    return
  }
  if (!isVerifiedHivemindDaemonPidForSignal(params.pid, params.healthPid)) {
    if (!isPidAlive(params.pid)) {
      params.onCacheClear?.()
      return
    }
    throw new Error(
      `Refusing to recycle stale Hivemind daemon (pid=${params.pid}, api_version=${params.apiVersion} < ${params.requiredApiVersion}): fail-closed process verification failed`,
    )
  }
  try {
    process.kill(params.pid, "SIGTERM")
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ESRCH") {
      throw err
    }
  }
  const lockPath = path.join(params.homeDir, "daemon.lock")
  const descPath = path.join(params.homeDir, "daemon.json")
  const stopDeadline = Date.now() + Math.max(500, Math.min(5_000, params.waitTimeoutMs))
  while (Date.now() < stopDeadline) {
    if (!isPidAlive(params.pid)) {
      if (!existsSync(lockPath) && !existsSync(descPath)) break
      await new Promise((resolve) => setTimeout(resolve, 40))
      break
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  params.onCacheClear?.()
  if (isPidAlive(params.pid)) {
    throw new Error(
      `Timed out waiting for stale Hivemind daemon (pid=${params.pid}, api_version=${params.apiVersion}) to stop before recycle`,
    )
  }
}
