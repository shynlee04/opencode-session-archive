import type { Database } from "bun:sqlite"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import { parse as parseJsonc } from "jsonc-parser"
import { MCP_TOOL_DEFINITIONS } from "../../core/index.ts"
import { loadRegistryCatalog } from "../../observers/index.ts"
import {
  DEFAULT_ONNX_MODEL_ID,
  FALLBACK_EMBEDDER_ID,
  LOCAL_DENSE_EMBEDDER_ID,
  getOrOpenDaemonVectorDb,
  hasCachedOnnxModelArtifacts,
  readVectorChunkCounts,
} from "./embedder.ts"

export interface SetupReadinessDaemonContext {
  readonly homeDir: string
  readonly startedAt: number
  readonly getPort: () => number
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function readJsoncObject(filePath: string): Record<string, unknown> | null {
  if (!existsSync(filePath)) return null
  try {
    const raw = readFileSync(filePath, "utf8")
    if (!raw.trim()) return null
    const parsed = parseJsonc(raw, undefined, { allowTrailingComma: true }) as unknown
    return isPlainObject(parsed) ? parsed : null
  } catch {
    // intentional: unreadable or malformed host config reports not wired cleanly
    return null
  }
}

function matchesHivemindSubstrateSpec(spec: string): boolean {
  const trimmed = spec.trim()
  if (!trimmed) return false
  const withoutNpm = trimmed.startsWith("npm:") ? trimmed.slice(4) : trimmed
  const atIdx = withoutNpm.indexOf("@")
  const bareName = atIdx > 0 ? withoutNpm.slice(0, atIdx) : withoutNpm
  if (bareName === "hivemind-substrate") return true
  return /(?:^|[/\\])hivemind-substrate(?:$|[/\\@])/i.test(withoutNpm)
}

function hasOpenCodeSubstratePlugin(obj: Record<string, unknown> | null): boolean {
  if (!obj || !Array.isArray(obj.plugins)) return false
  for (const entry of obj.plugins) {
    if (typeof entry === "string" && matchesHivemindSubstrateSpec(entry)) return true
    if (isPlainObject(entry) && typeof entry.package === "string" && matchesHivemindSubstrateSpec(entry.package)) {
      return true
    }
  }
  return false
}

function hasMcpEagerFlag(obj: Record<string, unknown> | null): boolean {
  if (!obj || !isPlainObject(obj.mcpServers)) return false
  const srv = obj.mcpServers.hivemind
  if (!isPlainObject(srv)) return false
  if (srv.eager === true || srv.alwaysLoad === true) return true
  if (isPlainObject(srv._meta)) {
    for (const [key, val] of Object.entries(srv._meta)) {
      if ((key === "alwaysLoad" || key.endsWith("/alwaysLoad")) && val === true) {
        return true
      }
    }
  }
  return false
}

function readParsedCodexHivemindServer(filePath: string): Record<string, unknown> | null {
  if (!existsSync(filePath)) return null
  try {
    const raw = readFileSync(filePath, "utf8")
    const parsed = Bun.TOML.parse(raw) as unknown
    if (!isPlainObject(parsed) || !isPlainObject(parsed.mcp_servers)) return null
    const srv = parsed.mcp_servers.hivemind
    return isPlainObject(srv) ? srv : null
  } catch {
    // intentional: malformed TOML falls back to line scanner below
    return null
  }
}

function hasCodexEagerFlag(filePath: string): boolean {
  if (!existsSync(filePath)) return false
  const parsedSrv = readParsedCodexHivemindServer(filePath)
  if (parsedSrv) {
    if (parsedSrv.eager === true || parsedSrv.alwaysLoad === true) return true
    return false
  }
  let raw = ""
  try {
    raw = readFileSync(filePath, "utf8")
  } catch {
    // intentional: unreadable TOML config reports no eager flag cleanly
    return false
  }
  let inHivemindSection = false
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = stripTomlComment(line).trim()
    if (!trimmed) continue
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      const header = trimmed.replace(/^\[+|\]+$/g, "").replace(/["']/g, "").trim()
      inHivemindSection = header === "mcp_servers.hivemind"
      continue
    }
    if (inHivemindSection && /^(?:eager|alwaysLoad)\s*=\s*true\b/i.test(trimmed)) {
      return true
    }
  }
  return false
}

function countMcpToolEagerFlags(): number {
  let count = 0
  for (const def of MCP_TOOL_DEFINITIONS) {
    const meta = def._meta
    if (!meta || typeof meta !== "object") continue
    for (const [key, val] of Object.entries(meta)) {
      if ((key === "alwaysLoad" || key.endsWith("/alwaysLoad") || key === "eager") && val === true) {
        count += 1
      }
    }
  }
  return count
}

function hasMcpHivemindServer(obj: Record<string, unknown> | null): boolean {
  if (!obj || !isPlainObject(obj.mcpServers)) return false
  const srv = obj.mcpServers.hivemind
  if (!isPlainObject(srv)) return false
  return (
    (typeof srv.command === "string" && srv.command.trim().length > 0) ||
    (typeof srv.url === "string" && srv.url.trim().length > 0)
  )
}

function entryMentionsHivemindCommand(entry: unknown): boolean {
  if (!isPlainObject(entry)) return false
  if (
    typeof entry.command === "string" &&
    /\bhivemind\b|\bhook\s+(?:antigravity|claude|cursor)\b/i.test(entry.command)
  ) {
    return true
  }
  if (Array.isArray(entry.hooks)) {
    return entry.hooks.some((h) => entryMentionsHivemindCommand(h))
  }
  return false
}

function hasAntigravityHooks(obj: Record<string, unknown> | null): boolean {
  if (!obj) return false
  const group = obj["hivemind-substrate"]
  if (!isPlainObject(group) || !Array.isArray(group.SessionStart)) return false
  return group.SessionStart.some((item) => entryMentionsHivemindCommand(item))
}

function hasClaudeHooks(obj: Record<string, unknown> | null): boolean {
  if (!obj || !isPlainObject(obj.hooks)) return false
  const hooks = obj.hooks
  const postTool = Array.isArray(hooks.PostToolUse) ? hooks.PostToolUse : []
  const stop = Array.isArray(hooks.Stop) ? hooks.Stop : []
  return [...postTool, ...stop].some((item) => entryMentionsHivemindCommand(item))
}

function hasCursorHooks(obj: Record<string, unknown> | null): boolean {
  if (!obj || !isPlainObject(obj.hooks)) return false
  const hooks = obj.hooks
  const keys = ["afterFileEdit", "afterShellExecution", "stop"]
  for (const key of keys) {
    const arr = hooks[key]
    if (Array.isArray(arr) && arr.some((item) => entryMentionsHivemindCommand(item))) {
      return true
    }
  }
  return false
}

function stripTomlComment(line: string): string {
  let inDouble = false
  let inSingle = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!
    if (!inDouble && !inSingle) {
      if (ch === "#") return line.slice(0, i)
      if (ch === '"') inDouble = true
      else if (ch === "'") inSingle = true
    } else if (inDouble) {
      if (ch === "\\" && i + 1 < line.length) i += 1
      else if (ch === '"') inDouble = false
    } else if (inSingle && ch === "'") {
      inSingle = false
    }
  }
  return line
}

function hasCodexHivemindSection(filePath: string): boolean {
  if (!existsSync(filePath)) return false
  const parsedSrv = readParsedCodexHivemindServer(filePath)
  if (parsedSrv) {
    return typeof parsedSrv.command === "string" && parsedSrv.command.trim().length > 0
  }
  let raw = ""
  try {
    raw = readFileSync(filePath, "utf8")
  } catch {
    // intentional: unreadable TOML config reports wired=false cleanly
    return false
  }
  let inHivemindSection = false
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = stripTomlComment(line).trim()
    if (!trimmed) continue
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      const header = trimmed.replace(/^\[+|\]+$/g, "").replace(/["']/g, "").trim()
      inHivemindSection = header === "mcp_servers.hivemind"
      continue
    }
    if (inHivemindSection && /^command\s*=\s*"[^"]+"/.test(trimmed)) {
      return true
    }
  }
  return false
}

function hasBinaryOnPath(names: readonly string[]): boolean {
  if (typeof Bun.which !== "function") return false
  const envPath = process.env.PATH ?? ""
  return names.some((name) => Boolean(Bun.which(name, { PATH: envPath })))
}

function hasMacAppBundle(userHome: string, appNames: readonly string[]): boolean {
  if (process.platform !== "darwin") return false
  const checkSystemApps = path.resolve(userHome) === path.resolve(homedir())
  for (const appName of appNames) {
    if (existsSync(path.join(userHome, "Applications", appName))) return true
    if (checkSystemApps && existsSync(path.join("/Applications", appName))) return true
  }
  return false
}

function hasDirEntriesOtherThan(dirPath: string, ignoredNames: ReadonlySet<string>): boolean {
  if (!existsSync(dirPath)) return false
  try {
    for (const entry of readdirSync(dirPath)) {
      if (entry.startsWith(".")) continue
      if (!ignoredNames.has(entry.toLowerCase())) return true
    }
    return false
  } catch {
    // intentional: unreadable directory does not prove harness installation
    return false
  }
}

function collectOpenCodeCandidatePaths(db: Database, userHome: string): string[] {
  const candidates: string[] = []
  const seen = new Set<string>()
  const addPair = (dir: string) => {
    for (const file of ["opencode.jsonc", "opencode.json"]) {
      const full = path.join(dir, file)
      if (!seen.has(full)) {
        seen.add(full)
        candidates.push(full)
      }
    }
  }
  addPair(path.join(userHome, ".config", "opencode"))
  try {
    const rows = db.query("SELECT canonical_root FROM project ORDER BY updated_at DESC LIMIT 20").all() as Array<{
      canonical_root: string
    }>
    for (const row of rows) {
      addPair(row.canonical_root)
      const parent = path.dirname(row.canonical_root)
      if (parent && parent !== row.canonical_root) {
        addPair(parent)
      }
    }
  } catch {
    // intentional: project lookup failure falls back to user-global opencode config only
  }
  return candidates
}

export function inspectSetupReadiness(db: Database, ctx: SetupReadinessDaemonContext): Record<string, unknown> {
  const userHome = process.env.HOME?.trim() || homedir()

  const ocCandidates = collectOpenCodeCandidatePaths(db, userHome)
  let ocConfigPath = path.join(userHome, ".config", "opencode", "opencode.json")
  let ocExists = false
  let ocWired = false
  for (const candidate of ocCandidates) {
    if (!existsSync(candidate)) continue
    if (!ocExists) {
      ocExists = true
      ocConfigPath = candidate
    }
    if (hasOpenCodeSubstratePlugin(readJsoncObject(candidate))) {
      ocWired = true
      ocConfigPath = candidate
      break
    }
  }

  const agyMcpPath = path.join(userHome, ".gemini", "config", "mcp_config.json")
  const agyHooksPath = path.join(userHome, ".gemini", "config", "hooks.json")
  const agyMcpObj = readJsoncObject(agyMcpPath)
  const agyMcpWired = hasMcpHivemindServer(agyMcpObj)
  const agyEager = hasMcpEagerFlag(agyMcpObj)
  const agyHooksWired = hasAntigravityHooks(readJsoncObject(agyHooksPath))

  const claudeMcpPath = path.join(userHome, ".claude.json")
  const claudeHooksPath = path.join(userHome, ".claude", "settings.json")
  const claudeMcpObj = readJsoncObject(claudeMcpPath)
  const claudeMcpWired = hasMcpHivemindServer(claudeMcpObj)
  const claudeEager = hasMcpEagerFlag(claudeMcpObj)
  const claudeHooksWired = hasClaudeHooks(readJsoncObject(claudeHooksPath))

  const cursorMcpPath = path.join(userHome, ".cursor", "mcp.json")
  const cursorHooksPath = path.join(userHome, ".cursor", "hooks.json")
  const cursorMcpObj = readJsoncObject(cursorMcpPath)
  const cursorMcpWired = hasMcpHivemindServer(cursorMcpObj)
  const cursorEager = hasMcpEagerFlag(cursorMcpObj)
  const cursorHooksWired = hasCursorHooks(readJsoncObject(cursorHooksPath))

  const codexConfigPath = path.join(userHome, ".codex", "config.toml")
  const codexExists = existsSync(codexConfigPath)
  const codexWired = hasCodexHivemindSection(codexConfigPath)
  const codexEager = hasCodexEagerFlag(codexConfigPath)

  const devinMcpPath = path.join(userHome, ".config", "devin", "mcp_config.json")
  const devinExists = existsSync(devinMcpPath)
  const devinMcpObj = readJsoncObject(devinMcpPath)
  const devinWired = hasMcpHivemindServer(devinMcpObj)
  const devinEager = hasMcpEagerFlag(devinMcpObj)

  let acpRegistry: {
    available: boolean
    entry_count: number
    quarantined_count: number
    v1_verified_count: number
    entries: unknown[]
  } = {
    available: false,
    entry_count: 0,
    quarantined_count: 0,
    v1_verified_count: 0,
    entries: [],
  }
  const installedRegistryIds = new Set<string>()
  try {
    const catalog = loadRegistryCatalog({
      probeLocalClis: true,
      localQuarantinePath: path.join(ctx.homeDir, "quarantine.json"),
    })
    for (const entry of catalog.entries) {
      if (entry.localOverride || entry.availability !== "not_installed") {
        installedRegistryIds.add(entry.id)
      }
    }
    acpRegistry = {
      available: true,
      entry_count: catalog.entries.length,
      quarantined_count: catalog.quarantinedCount,
      v1_verified_count: catalog.v1VerifiedCount,
      entries: catalog.entries.slice(0, 30),
    }
  } catch {
    // intentional: missing local ACP registry checkout reports unavailable without failing setup
  }

  const eagerFlagsCount =
    countMcpToolEagerFlags() +
    [agyEager, claudeEager, cursorEager, codexEager, devinEager].filter(Boolean).length

  // Do NOT treat an orphan MCP/hooks config file alone as proof of harness installation:
  // require a real binary on PATH, app bundle, or non-config harness home state.
  const ocInstalled =
    hasBinaryOnPath(["opencode"]) ||
    hasMacAppBundle(userHome, ["OpenCode.app"]) ||
    existsSync(path.join(userHome, ".local", "share", "opencode")) ||
    hasDirEntriesOtherThan(path.join(userHome, ".config", "opencode"), new Set(["opencode.json", "opencode.jsonc", "opencode.json.bak", "opencode.jsonc.bak"]))
  const agyInstalled =
    hasBinaryOnPath(["agy", "antigravity", "gemini"]) ||
    hasMacAppBundle(userHome, ["Antigravity.app"]) ||
    existsSync(path.join(userHome, ".gemini", "antigravity")) ||
    existsSync(path.join(userHome, ".gemini", "antigravity-cli")) ||
    existsSync(path.join(userHome, ".gemini", "antigravity-acp")) ||
    hasDirEntriesOtherThan(path.join(userHome, ".gemini"), new Set(["config"])) ||
    hasDirEntriesOtherThan(path.join(userHome, ".gemini", "config"), new Set(["mcp_config.json", "mcp_config.json.bak", "hooks.json", "hooks.json.bak"]))
  const claudeInstalled =
    hasBinaryOnPath(["claude", "claude-code", "claude-agent-acp"]) ||
    hasMacAppBundle(userHome, ["Claude.app"]) ||
    hasDirEntriesOtherThan(path.join(userHome, ".claude"), new Set(["settings.json", "settings.json.bak"]))
  const cursorInstalled =
    hasBinaryOnPath(["cursor", "cursor-agent"]) ||
    hasMacAppBundle(userHome, ["Cursor.app"]) ||
    hasDirEntriesOtherThan(path.join(userHome, ".cursor"), new Set(["mcp.json", "mcp.json.bak", "hooks.json", "hooks.json.bak"]))
  const codexInstalled =
    hasBinaryOnPath(["codex", "codex-acp"]) ||
    hasMacAppBundle(userHome, ["Codex.app"]) ||
    hasDirEntriesOtherThan(path.join(userHome, ".codex"), new Set(["config.toml", "config.toml.bak"]))
  const devinInstalled =
    hasBinaryOnPath(["devin"]) ||
    hasMacAppBundle(userHome, ["Devin.app"]) ||
    hasDirEntriesOtherThan(path.join(userHome, ".config", "devin"), new Set(["mcp_config.json", "mcp_config.json.bak"])) ||
    hasDirEntriesOtherThan(path.join(userHome, ".devin"), new Set(["mcp_config.json", "mcp_config.json.bak"]))

  const configChecks = [
    {
      harness: "opencode",
      config_path: ocConfigPath,
      exists: ocExists,
      installed: ocInstalled,
      eager_flag_detected: false,
      wired: ocWired,
    },
    {
      harness: "antigravity",
      config_path: agyMcpPath,
      hooks_path: agyHooksPath,
      exists: existsSync(agyMcpPath) || existsSync(agyHooksPath),
      installed: agyInstalled,
      mcp_wired: agyMcpWired && !agyEager,
      hooks_wired: agyHooksWired,
      eager_flag_detected: agyEager,
      wired: agyMcpWired && agyHooksWired && !agyEager,
    },
    {
      harness: "claude",
      config_path: claudeMcpPath,
      hooks_path: claudeHooksPath,
      exists: existsSync(claudeMcpPath) || existsSync(claudeHooksPath),
      installed: claudeInstalled,
      mcp_wired: claudeMcpWired && !claudeEager,
      hooks_wired: claudeHooksWired,
      eager_flag_detected: claudeEager,
      wired: claudeMcpWired && claudeHooksWired && !claudeEager,
    },
    {
      harness: "cursor",
      config_path: cursorMcpPath,
      hooks_path: cursorHooksPath,
      exists: existsSync(cursorMcpPath) || existsSync(cursorHooksPath),
      installed: cursorInstalled,
      mcp_wired: cursorMcpWired && !cursorEager,
      hooks_wired: cursorHooksWired,
      eager_flag_detected: cursorEager,
      wired: cursorMcpWired && cursorHooksWired && !cursorEager,
    },
    {
      harness: "codex",
      config_path: codexConfigPath,
      exists: codexExists,
      installed: codexInstalled,
      eager_flag_detected: codexEager,
      wired: codexWired && !codexEager,
    },
    {
      harness: "devin",
      config_path: devinMcpPath,
      exists: devinExists,
      installed: devinInstalled,
      eager_flag_detected: devinEager,
      wired: devinWired && !devinEager,
    },
  ]

  const installedHarnesses = configChecks.filter((h) => h.installed)
  const uninstalledHarnesses = configChecks.filter((h) => !h.installed)

  let embedderStatus = {
    active_model:
      process.env.HIVEMIND_EMBEDDER?.trim().toLowerCase() === "none"
        ? FALLBACK_EMBEDDER_ID
        : LOCAL_DENSE_EMBEDDER_ID,
    with_vec: 0,
    total_chunks: 0,
    onnx_available: false,
  }
  try {
    const vecDb = getOrOpenDaemonVectorDb(db, ctx.homeDir)
    const counts = readVectorChunkCounts(vecDb)
    const onnxCached = hasCachedOnnxModelArtifacts(ctx.homeDir)
    const activeModel =
      counts.dominant_model ??
      (process.env.HIVEMIND_EMBEDDER?.trim().toLowerCase() === "none"
        ? FALLBACK_EMBEDDER_ID
        : onnxCached
          ? DEFAULT_ONNX_MODEL_ID
          : LOCAL_DENSE_EMBEDDER_ID)
    embedderStatus = {
      active_model: activeModel,
      with_vec: counts.with_vec,
      total_chunks: counts.total_chunks,
      onnx_available: onnxCached || activeModel.startsWith("onnx:"),
    }
  } catch {
    // intentional: vector DB probe failure degrades safely to default embedder metadata
  }

  const projectsCount = Number(
    (db.query("SELECT COUNT(*) AS cnt FROM project").get() as { cnt?: number } | null)?.cnt ?? 0,
  )

  return {
    ok: true,
    daemon: {
      ok: true,
      pid: process.pid,
      host: "127.0.0.1",
      port: ctx.getPort(),
      uptime_ms: Math.max(0, Date.now() - ctx.startedAt),
      db_path: path.join(ctx.homeDir, "control-plane.sqlite"),
    },
    projects_count: projectsCount,
    eager_flags_count: eagerFlagsCount,
    zero_eager_flags: eagerFlagsCount === 0,
    harnesses: configChecks,
    installed_harnesses: installedHarnesses,
    uninstalled_harnesses: uninstalledHarnesses,
    embedder: embedderStatus,
    acp_registry: acpRegistry,
  }
}
