import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { applyEdits, modify, parse as parseJsonc, type ParseError } from "jsonc-parser"
import { ValidationError } from "../../core/index.ts"
import {
  buildMcpStdioServerConfig,
  resolveLaunchdLauncher,
  type LaunchdLauncherInfo,
} from "./mcp-stdio.ts"
import type { ParsedCliArgs } from "./parse.ts"
import type { CliCommandOutcome } from "./render.ts"

export const BUNDLED_SKILL_NAMES = [
  "hivemind-workflow-init",
  "hivemind-project-init",
  "hivemind-breakdown-and-spec",
  "hivemind-loop-and-memory",
] as const

const STANDALONE_HARNESSES = ["gemini", "cursor", "claude", "codex", "devin"] as const
type StandaloneHarness = (typeof STANDALONE_HARNESSES)[number]
type SetupHarness = StandaloneHarness | "opencode"

export interface SetupTargetResult {
  readonly harness: string
  readonly kind: "mcp" | "hooks" | "opencode" | "rules"
  readonly path: string
  readonly action: "installed" | "updated" | "unchanged" | "check"
  readonly exists: boolean
  readonly up_to_date: boolean
  readonly backup_path?: string
}

const CURSOR_RULE_MDC = `---
description: Hivemind Substrate control-plane warm-up, hybrid recall, graph impact traversal, and Git-anchored recording
alwaysApply: true
---

# Hivemind Substrate Control Plane

- Call \`hivemind_orient\` at session start (\`mode: "main"\` or \`"subagent"\`) for L0/L1 warm-up with live Git pulse, active workstreams, pitfalls, and rejections.
- Call \`hivemind_search\` for relevance-gated hybrid recall across indexed project decisions, sessions, artifacts, and learned patterns.
- Call \`hivemind_traverse\` (\`mode: "impact"\`) before editing shared modules to check owning contracts, nested AGENTS/GLOSSARY constraints, co-change neighbors, and module test commands.
- Call \`hivemind_record\` to persist verified checkpoints, architectural decisions, learned patterns, receipts, loop gates, and workstreams.
`

function resolveBundledSkillPath(skillName: string): string {
  const candidate = path.resolve(import.meta.dir, "../../../skills", skillName, "SKILL.md")
  if (!existsSync(candidate)) {
    throw new ValidationError(`Bundled skill missing at ${candidate}`, "skill")
  }
  return candidate
}

function writeFileAtomic(dstPath: string, content: string, mode = 0o644): void {
  const dir = path.dirname(dstPath)
  mkdirSync(dir, { recursive: true })
  const tmpPath = path.join(dir, `.${path.basename(dstPath)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`)
  try {
    writeFileSync(tmpPath, content, { encoding: "utf8", mode })
    renameSync(tmpPath, dstPath)
  } catch (err) {
    try {
      unlinkSync(tmpPath)
    } catch {
      // intentional: best-effort cleanup of temp file after rename failure
    }
    throw err
  }
}

export function runSetupSkillsCommand(args: ParsedCliArgs, homeDirOverride?: string): CliCommandOutcome {
  if (args.global && args.projectDir) {
    throw new ValidationError("Specify either --global or --project <dir>, not both", "scope")
  }

  const homeDir = homeDirOverride?.trim() || process.env.HOME?.trim() || os.homedir()
  const scope = args.global ? "global" : "project"
  const baseSkillsDir = args.global
    ? path.join(homeDir, ".agents", "skills")
    : path.join(path.resolve(args.projectDir ?? "."), ".agents", "skills")

  // Phase 1: Validate and read all 4 bundled skills atomically before writing any target
  const planned = BUNDLED_SKILL_NAMES.map((skillName) => {
    const sourcePath = resolveBundledSkillPath(skillName)
    const sourceContent = readFileSync(sourcePath, "utf8")
    const targetPath = path.join(baseSkillsDir, skillName, "SKILL.md")
    const alreadyExists = existsSync(targetPath)
    const existingContent = alreadyExists ? readFileSync(targetPath, "utf8") : null
    const upToDate = existingContent === sourceContent
    return { skillName, sourcePath, sourceContent, targetPath, alreadyExists, upToDate }
  })

  const allInstalled = planned.every((item) => item.alreadyExists)
  const allUpToDate = planned.every((item) => item.upToDate)
  const primary = planned.find((p) => p.skillName === "hivemind-project-init") ?? planned[0]!

  if (args.check) {
    const skills = planned.map((item) => ({
      name: item.skillName,
      action: "check" as const,
      installed: item.alreadyExists,
      up_to_date: item.upToDate,
      target_path: item.targetPath,
      source_path: item.sourcePath,
    }))
    const out = {
      ok: true,
      action: "check",
      scope,
      installed: allInstalled,
      up_to_date: allUpToDate,
      skills_count: skills.length,
      skills,
      target_path: primary.targetPath,
      source_path: primary.sourcePath,
    }
    if (args.json) {
      return { exitCode: 0, stdout: `${JSON.stringify(out)}\n`, stderr: "" }
    }
    const lines = planned.map((item) => {
      const statusText = !item.alreadyExists
        ? `not installed at ${item.targetPath}`
        : item.upToDate
          ? `installed and up to date at ${item.targetPath}`
          : `installed but drifted at ${item.targetPath}`
      return `${item.skillName} (${scope}): ${statusText}`
    })
    return { exitCode: 0, stdout: `${lines.join("\n")}\n`, stderr: "" }
  }

  // Phase 2: Write all missing/drifted skills atomically
  const skills = planned.map((item) => {
    let itemAction: "unchanged" | "installed" | "updated"
    if (item.upToDate) {
      itemAction = "unchanged"
    } else {
      writeFileAtomic(item.targetPath, item.sourceContent)
      itemAction = item.alreadyExists ? "updated" : "installed"
    }
    return {
      name: item.skillName,
      action: itemAction,
      installed: true,
      up_to_date: true,
      target_path: item.targetPath,
      source_path: item.sourcePath,
    }
  })

  const overallAction: "unchanged" | "installed" | "updated" = skills.every((s) => s.action === "unchanged")
    ? "unchanged"
    : skills.every((s) => s.action === "installed")
      ? "installed"
      : "updated"

  const out = {
    ok: true,
    action: overallAction,
    scope,
    installed: true,
    up_to_date: true,
    skills_count: skills.length,
    skills,
    target_path: primary.targetPath,
    source_path: primary.sourcePath,
  }
  if (args.json) {
    return { exitCode: 0, stdout: `${JSON.stringify(out)}\n`, stderr: "" }
  }
  const lines = skills.map((s) => `${s.name} (${scope}): ${s.action} -> ${s.target_path}`)
  return {
    exitCode: 0,
    stdout: `${lines.join("\n")}\n`,
    stderr: "",
  }
}

function parseJsonObjectStrict(raw: string | null, filePath: string): Record<string, unknown> {
  if (raw === null || raw.trim().length === 0) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    throw new ValidationError(
      `Refusing to overwrite malformed JSON in ${filePath}: ${err instanceof Error ? err.message : String(err)}`,
      filePath,
    )
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ValidationError(`Expected top-level JSON object in ${filePath}`, filePath)
  }
  return parsed as Record<string, unknown>
}

function formatHookShellCommand(launcher: LaunchdLauncherInfo, subcommand: string): string {
  const quote = (s: string) => `"${s.replace(/(["\\$`])/g, "\\$1")}"`
  return `${quote(launcher.bunBin)} run ${quote(launcher.cliEntry)} ${subcommand}`
}

function mergeMcpServersJson(
  raw: string | null,
  filePath: string,
  homeDir: string,
): string {
  const root = parseJsonObjectStrict(raw, filePath)
  const prevServers =
    root.mcpServers !== undefined
      ? (() => {
          if (!root.mcpServers || typeof root.mcpServers !== "object" || Array.isArray(root.mcpServers)) {
            throw new ValidationError(`Expected mcpServers object in ${filePath}`, filePath)
          }
          return root.mcpServers as Record<string, unknown>
        })()
      : {}
  const entry = buildMcpStdioServerConfig({ homeDir })
  const next = {
    ...root,
    mcpServers: {
      ...prevServers,
      hivemind: entry,
    },
  }
  return `${JSON.stringify(next, null, 2)}\n`
}

function containsHivemindHookCommand(entry: unknown, needle: string): boolean {
  if (!entry || typeof entry !== "object") return false
  const rec = entry as Record<string, unknown>
  if (typeof rec.command === "string" && rec.command.includes(needle)) return true
  if (Array.isArray(rec.hooks)) {
    return rec.hooks.some((h) => containsHivemindHookCommand(h, needle))
  }
  return false
}

function mergeGeminiHooksJson(raw: string | null, filePath: string, launcher: LaunchdLauncherInfo): string {
  const root = parseJsonObjectStrict(raw, filePath)
  const hookEntry = {
    type: "command",
    command: formatHookShellCommand(launcher, "hook antigravity"),
    timeout: 5,
  }

  // Always write under the named top-level "hivemind-substrate" group per Antigravity hooks.json contract
  const next = {
    ...root,
    "hivemind-substrate": {
      SessionStart: [hookEntry],
    },
  }
  return `${JSON.stringify(next, null, 2)}\n`
}

function mergeClaudeSettingsJson(raw: string | null, filePath: string, launcher: LaunchdLauncherInfo): string {
  const root = parseJsonObjectStrict(raw, filePath)
  const prevHooks =
    root.hooks === undefined
      ? {}
      : (() => {
          if (!root.hooks || typeof root.hooks !== "object" || Array.isArray(root.hooks)) {
            throw new ValidationError(`Expected hooks object in ${filePath}`, filePath)
          }
          return root.hooks as Record<string, unknown>
        })()

  const ensureEventArray = (key: string): unknown[] => {
    const val = prevHooks[key]
    if (val === undefined) return []
    if (!Array.isArray(val)) {
      throw new ValidationError(`Expected hooks.${key} array in ${filePath}`, filePath)
    }
    return val as unknown[]
  }

  const hookCommand = formatHookShellCommand(launcher, "hook claude")
  const postToolPrev = ensureEventArray("PostToolUse").filter((e) => !containsHivemindHookCommand(e, "hook claude"))
  const stopPrev = ensureEventArray("Stop").filter((e) => !containsHivemindHookCommand(e, "hook claude"))

  const postEntry = {
    matcher: "Edit|MultiEdit|Write|Bash",
    hooks: [{ type: "command", command: hookCommand }],
  }
  const stopEntry = {
    hooks: [{ type: "command", command: hookCommand }],
  }

  const next = {
    ...root,
    hooks: {
      ...prevHooks,
      PostToolUse: [...postToolPrev, postEntry],
      Stop: [...stopPrev, stopEntry],
    },
  }
  return `${JSON.stringify(next, null, 2)}\n`
}

function mergeCursorHooksJson(raw: string | null, filePath: string, launcher: LaunchdLauncherInfo): string {
  const root = parseJsonObjectStrict(raw, filePath)
  const prevHooks =
    root.hooks === undefined
      ? {}
      : (() => {
          if (!root.hooks || typeof root.hooks !== "object" || Array.isArray(root.hooks)) {
            throw new ValidationError(`Expected hooks object in ${filePath}`, filePath)
          }
          return root.hooks as Record<string, unknown>
        })()

  const hookCommand = formatHookShellCommand(launcher, "hook cursor")
  const mergeArr = (eventKey: string): unknown[] => {
    const val = prevHooks[eventKey]
    if (val !== undefined && !Array.isArray(val)) {
      throw new ValidationError(`Expected hooks.${eventKey} array in ${filePath}`, filePath)
    }
    const base = (Array.isArray(val) ? val : []).filter((e) => !containsHivemindHookCommand(e, "hook cursor"))
    return [...base, { command: hookCommand }]
  }

  const next = {
    version: typeof root.version === "number" ? root.version : 1,
    ...root,
    hooks: {
      ...prevHooks,
      afterFileEdit: mergeArr("afterFileEdit"),
      afterShellExecution: mergeArr("afterShellExecution"),
      stop: mergeArr("stop"),
    },
  }
  return `${JSON.stringify(next, null, 2)}\n`
}

function matchesSubstratePluginEntry(entry: unknown): boolean {
  const spec =
    typeof entry === "string"
      ? entry
      : entry && typeof entry === "object" && typeof (entry as { package?: unknown }).package === "string"
        ? (entry as { package: string }).package
        : ""
  if (!spec.trim()) return false
  const withoutNpm = spec.startsWith("npm:") ? spec.slice(4) : spec
  const atIdx = withoutNpm.indexOf("@")
  const bare = atIdx > 0 ? withoutNpm.slice(0, atIdx) : withoutNpm
  if (bare === "hivemind-substrate") return true
  return /(?:^|[/\\])hivemind-substrate(?:$|[/\\@])/i.test(withoutNpm)
}

function mergeOpenCodeConfigJsonc(raw: string | null, filePath: string): string {
  const entry = { package: "hivemind-substrate" }
  if (raw === null || raw.trim().length === 0) {
    return `${JSON.stringify({ $schema: "https://opencode.ai/config.json", plugins: [entry] }, null, 2)}\n`
  }

  const errors: ParseError[] = []
  const parsed = parseJsonc(raw, errors, { allowTrailingComma: true }) as unknown
  if (errors.length > 0 || !parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ValidationError(`Refusing to overwrite malformed OpenCode JSON/JSONC in ${filePath}`, filePath)
  }
  const obj = parsed as Record<string, unknown>
  if (obj.plugins !== undefined && !Array.isArray(obj.plugins)) {
    throw new ValidationError(`Expected plugins array in ${filePath}`, filePath)
  }
  const plugins = Array.isArray(obj.plugins) ? obj.plugins : []
  if (plugins.some((item) => matchesSubstratePluginEntry(item))) {
    return raw
  }

  const edits = modify(raw, ["plugins", plugins.length], entry, {
    formattingOptions: { tabSize: 2, insertSpaces: true },
  })
  const merged = applyEdits(raw, edits)
  return merged.endsWith("\n") ? merged : `${merged}\n`
}

function countTomlLineBracketDelta(
  line: string,
  state: { inMultilineDouble: boolean; inMultilineSingle: boolean; bracketDepth: number },
  filePath: string,
  lineNum: number,
): { readonly stripped: string } {
  let stripped = ""
  let inDouble = false
  let inSingle = false

  for (let j = 0; j < line.length; j += 1) {
    const ch = line[j]!
    if (state.inMultilineDouble) {
      if (line.slice(j, j + 3) === '"""') {
        state.inMultilineDouble = false
        j += 2
      }
      continue
    }
    if (state.inMultilineSingle) {
      if (line.slice(j, j + 3) === "'''") {
        state.inMultilineSingle = false
        j += 2
      }
      continue
    }
    if (!inDouble && !inSingle) {
      if (line.slice(j, j + 3) === '"""') {
        state.inMultilineDouble = true
        j += 2
        continue
      }
      if (line.slice(j, j + 3) === "'''") {
        state.inMultilineSingle = true
        j += 2
        continue
      }
      if (ch === "#") break
      if (ch === '"') inDouble = true
      else if (ch === "'") inSingle = true
      else if (ch === "[") state.bracketDepth += 1
      else if (ch === "]") {
        if (state.bracketDepth === 0) {
          throw new ValidationError(`Unexpected ']' in ${filePath}:${lineNum}`, filePath)
        }
        state.bracketDepth -= 1
      }
      stripped += ch
    } else if (inDouble) {
      if (ch === "\\" && j + 1 < line.length) {
        j += 1
      } else if (ch === '"') {
        inDouble = false
      }
      stripped += ch
    } else if (inSingle) {
      if (ch === "'") inSingle = false
      stripped += ch
    }
  }

  if (inDouble || inSingle) {
    throw new ValidationError(`Malformed TOML string literal in ${filePath}:${lineNum}`, filePath)
  }
  return { stripped }
}

function validateAndMergeCodexToml(raw: string | null, filePath: string, launcher: LaunchdLauncherInfo): string {
  const desiredLines = [
    "[mcp_servers.hivemind]",
    `command = ${JSON.stringify(launcher.bunBin)}`,
    `args = ["run", ${JSON.stringify(launcher.cliEntry)}, "mcp-stdio"]`,
    `env = { PATH = ${JSON.stringify(launcher.pathEnv)} }`,
  ]
  const desiredSection = desiredLines.join("\n")
  if (raw === null || raw.trim().length === 0) {
    return `${desiredSection}\n`
  }

  const lines = raw.split(/\r?\n/)
  const state = { inMultilineDouble: false, inMultilineSingle: false, bracketDepth: 0 }
  let sectionStart = -1
  let sectionEnd = lines.length
  let hivemindHeaderCount = 0

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    const lineStartBracketDepth = state.bracketDepth
    const { stripped } = countTomlLineBracketDelta(line, state, filePath, i + 1)

    if (state.inMultilineDouble || state.inMultilineSingle) continue

    const trimmed = stripped.trim()
    if (!trimmed) continue

    if (lineStartBracketDepth === 0 && trimmed.startsWith("[")) {
      if (!trimmed.endsWith("]") || state.bracketDepth > 0) {
        throw new ValidationError(`Malformed TOML section header in ${filePath}:${i + 1}`, filePath)
      }
      const headerName = trimmed.replace(/^\[+|\]+$/g, "").trim()
      if (!headerName) {
        throw new ValidationError(`Empty TOML section header in ${filePath}:${i + 1}`, filePath)
      }
      if (sectionStart >= 0 && sectionEnd === lines.length) {
        sectionEnd = i
      }
      if (headerName === "mcp_servers.hivemind") {
        hivemindHeaderCount += 1
        if (hivemindHeaderCount > 1) {
          throw new ValidationError(`Duplicate [mcp_servers.hivemind] section in ${filePath}`, filePath)
        }
        sectionStart = i
        sectionEnd = lines.length
      }
    } else if (lineStartBracketDepth === 0) {
      if (/^mcp_servers(?:\.hivemind)?\s*=/.test(trimmed)) {
        throw new ValidationError(`Conflicting non-table mcp_servers assignment in ${filePath}:${i + 1}`, filePath)
      }
      if (!trimmed.includes("=")) {
        throw new ValidationError(`Invalid TOML statement in ${filePath}:${i + 1}`, filePath)
      }
    }
  }

  if (state.inMultilineDouble || state.inMultilineSingle || state.bracketDepth > 0) {
    throw new ValidationError(`Unterminated TOML multiline string or array in ${filePath}`, filePath)
  }

  if (sectionStart === -1) {
    const base = raw.endsWith("\n") ? raw : `${raw}\n`
    return `${base}\n${desiredSection}\n`
  }

  const existingBody = lines.slice(sectionStart + 1, sectionEnd)
  const keptExtraLines: string[] = []
  const bodyState = { inMultilineDouble: false, inMultilineSingle: false, bracketDepth: 0 }
  let skippingMultiline = false

  for (let idx = 0; idx < existingBody.length; idx += 1) {
    const l = existingBody[idx]!
    const startDepth = bodyState.bracketDepth
    const { stripped } = countTomlLineBracketDelta(l, bodyState, filePath, sectionStart + idx + 2)
    if (skippingMultiline) {
      if (bodyState.bracketDepth === 0 && !bodyState.inMultilineDouble && !bodyState.inMultilineSingle) {
        skippingMultiline = false
      }
      continue
    }
    const t = stripped.trim()
    if (startDepth === 0 && /^(?:command|args|type|env)\s*=/.test(t)) {
      if (bodyState.bracketDepth > 0 || bodyState.inMultilineDouble || bodyState.inMultilineSingle) {
        skippingMultiline = true
      }
      continue
    }
    keptExtraLines.push(l)
  }

  const replacement = [...desiredLines, ...keptExtraLines]
  const merged = [...lines.slice(0, sectionStart), ...replacement, ...lines.slice(sectionEnd)].join("\n")
  return merged.endsWith("\n") ? merged : `${merged}\n`
}

function normalizeSelectedHarnesses(args: ParsedCliArgs): {
  readonly harnesses: SetupHarness[]
  readonly explicitDevin: boolean
} {
  if (args.harnesses.length === 0) {
    const list: SetupHarness[] = [...STANDALONE_HARNESSES]
    if (args.includeOpencode) list.push("opencode")
    return { harnesses: list, explicitDevin: false }
  }
  const selected: SetupHarness[] = []
  const seen = new Set<SetupHarness>()
  let explicitDevin = false
  for (const raw of args.harnesses) {
    const norm = raw.trim().toLowerCase()
    const mapped: string =
      norm === "antigravity" || norm === "agy"
        ? "gemini"
        : norm === "claude-code"
          ? "claude"
          : norm
    if (mapped === "opencode") {
      if (!args.includeOpencode) {
        throw new ValidationError(
          "Global/parent opencode.json is protected; pass --include-opencode explicitly to include opencode",
          "--include-opencode",
        )
      }
      if (!seen.has("opencode")) {
        seen.add("opencode")
        selected.push("opencode")
      }
      continue
    }
    if (!STANDALONE_HARNESSES.includes(mapped as StandaloneHarness)) {
      throw new ValidationError(
        `Unknown harness "${raw}" (supported: gemini, cursor, claude, codex, devin, opencode)`,
        "--harnesses",
      )
    }
    const h = mapped as StandaloneHarness
    if (h === "devin") explicitDevin = true
    if (!seen.has(h)) {
      seen.add(h)
      selected.push(h)
    }
  }
  if (args.includeOpencode && !seen.has("opencode")) {
    selected.push("opencode")
  }
  return { harnesses: selected, explicitDevin }
}

interface PlannedSetupWrite {
  readonly harness: string
  readonly kind: "mcp" | "hooks" | "opencode" | "rules"
  readonly path: string
  readonly exists: boolean
  readonly prevRaw: string | null
  readonly nextRaw: string
}

export function runSetupCommand(args: ParsedCliArgs, homeDirOverride?: string): CliCommandOutcome {
  if (args.global && (args.projectDir || args.local)) {
    throw new ValidationError("Specify either --global or --local / --project <dir>, not both", "scope")
  }
  if (!args.includeOpencode && args.harnesses.some((h) => h.trim().toLowerCase() === "opencode")) {
    throw new ValidationError(
      "Global/parent opencode.json is protected; pass --include-opencode explicitly to include opencode",
      "--include-opencode",
    )
  }

  const homeDir = homeDirOverride?.trim() || process.env.HOME?.trim() || os.homedir()
  // Default strictly to global scope so running `hivemind setup` never dirties a Git repo unless --local/--project is requested.
  const isGlobalScope = !args.projectDir && !args.local
  const scope = isGlobalScope ? "global" : "project"
  const projectRoot = path.resolve(args.projectDir ?? ".")
  const launcher = resolveLaunchdLauncher(homeDir)
  const { harnesses, explicitDevin } = normalizeSelectedHarnesses(args)

  const targetSpecs: Array<{
    readonly harness: SetupHarness
    readonly kind: "mcp" | "hooks" | "opencode" | "rules"
    readonly targetPath: string
    readonly transform: (raw: string | null, filePath: string) => string
  }> = []

  for (const harness of harnesses) {
    if (harness === "gemini") {
      const mcpPath = isGlobalScope
        ? path.join(homeDir, ".gemini", "config", "mcp_config.json")
        : path.join(projectRoot, ".agents", "mcp_config.json")
      const hooksPath = isGlobalScope
        ? path.join(homeDir, ".gemini", "config", "hooks.json")
        : path.join(projectRoot, ".agents", "hooks.json")
      targetSpecs.push(
        { harness, kind: "mcp", targetPath: mcpPath, transform: (r, p) => mergeMcpServersJson(r, p, homeDir) },
        { harness, kind: "hooks", targetPath: hooksPath, transform: (r, p) => mergeGeminiHooksJson(r, p, launcher) },
      )
    } else if (harness === "cursor") {
      const mcpPath = isGlobalScope
        ? path.join(homeDir, ".cursor", "mcp.json")
        : path.join(projectRoot, ".cursor", "mcp.json")
      const hooksPath = isGlobalScope
        ? path.join(homeDir, ".cursor", "hooks.json")
        : path.join(projectRoot, ".cursor", "hooks.json")
      targetSpecs.push(
        { harness, kind: "mcp", targetPath: mcpPath, transform: (r, p) => mergeMcpServersJson(r, p, homeDir) },
        { harness, kind: "hooks", targetPath: hooksPath, transform: (r, p) => mergeCursorHooksJson(r, p, launcher) },
      )
      if (!isGlobalScope) {
        targetSpecs.push({
          harness,
          kind: "rules",
          targetPath: path.join(projectRoot, ".cursor", "rules", "hivemind.mdc"),
          transform: () => CURSOR_RULE_MDC,
        })
      }
    } else if (harness === "claude") {
      const mcpPath = isGlobalScope
        ? path.join(homeDir, ".claude.json")
        : path.join(projectRoot, ".mcp.json")
      const settingsPath = isGlobalScope
        ? path.join(homeDir, ".claude", "settings.json")
        : path.join(projectRoot, ".claude", "settings.json")
      targetSpecs.push(
        { harness, kind: "mcp", targetPath: mcpPath, transform: (r, p) => mergeMcpServersJson(r, p, homeDir) },
        { harness, kind: "hooks", targetPath: settingsPath, transform: (r, p) => mergeClaudeSettingsJson(r, p, launcher) },
      )
    } else if (harness === "codex") {
      const tomlPath = isGlobalScope
        ? path.join(homeDir, ".codex", "config.toml")
        : path.join(projectRoot, ".codex", "config.toml")
      targetSpecs.push({
        harness,
        kind: "mcp",
        targetPath: tomlPath,
        transform: (r, p) => validateAndMergeCodexToml(r, p, launcher),
      })
    } else if (harness === "devin") {
      if (isGlobalScope) {
        targetSpecs.push({
          harness,
          kind: "mcp",
          targetPath: path.join(homeDir, ".config", "devin", "mcp_config.json"),
          transform: (r, p) => mergeMcpServersJson(r, p, homeDir),
        })
      } else if (explicitDevin) {
        targetSpecs.push({
          harness,
          kind: "mcp",
          targetPath: path.join(projectRoot, ".devin", "mcp_config.json"),
          transform: (r, p) => mergeMcpServersJson(r, p, homeDir),
        })
      }
    } else if (harness === "opencode") {
      const baseDir = isGlobalScope ? path.join(homeDir, ".config", "opencode") : projectRoot
      const jsoncPath = path.join(baseDir, "opencode.jsonc")
      const jsonPath = path.join(baseDir, "opencode.json")
      const ocTarget = existsSync(jsoncPath) ? jsoncPath : jsonPath
      targetSpecs.push({
        harness,
        kind: "opencode",
        targetPath: ocTarget,
        transform: mergeOpenCodeConfigJsonc,
      })
    }
  }

  // Phase 1: Validate & compute all merges fail-closed BEFORE touching any file or .bak
  const planned: PlannedSetupWrite[] = targetSpecs.map((spec) => {
    const exists = existsSync(spec.targetPath)
    const prevRaw = exists ? readFileSync(spec.targetPath, "utf8") : null
    const nextRaw = spec.transform(prevRaw, spec.targetPath)
    return {
      harness: spec.harness,
      kind: spec.kind,
      path: spec.targetPath,
      exists,
      prevRaw,
      nextRaw,
    }
  })

  // Phase 2: Execute (--check or write with .bak backup)
  const results: SetupTargetResult[] = planned.map((item) => {
    const upToDate = item.prevRaw === item.nextRaw
    if (args.check) {
      return {
        harness: item.harness,
        kind: item.kind,
        path: item.path,
        action: "check",
        exists: item.exists,
        up_to_date: upToDate,
      }
    }
    if (upToDate) {
      return {
        harness: item.harness,
        kind: item.kind,
        path: item.path,
        action: "unchanged",
        exists: true,
        up_to_date: true,
      }
    }
    let backupPath: string | undefined
    if (item.exists && item.prevRaw !== null) {
      backupPath = `${item.path}.bak`
      writeFileAtomic(backupPath, item.prevRaw)
    }
    writeFileAtomic(item.path, item.nextRaw)
    return {
      harness: item.harness,
      kind: item.kind,
      path: item.path,
      action: item.exists ? "updated" : "installed",
      exists: true,
      up_to_date: true,
      ...(backupPath ? { backup_path: backupPath } : {}),
    }
  })

  const out = {
    ok: true,
    scope,
    check: args.check,
    opencode_untouched: !args.includeOpencode,
    targets: results,
  }
  if (args.json) {
    return { exitCode: 0, stdout: `${JSON.stringify(out)}\n`, stderr: "" }
  }
  const lines = [
    `Hivemind setup (${scope}${args.check ? ", check" : ""}):`,
    ...results.map(
      (r) =>
        `  [${r.harness}/${r.kind}] ${r.action}${args.check ? ` (up_to_date=${r.up_to_date})` : ""} -> ${r.path}${r.backup_path ? ` (backup: ${r.backup_path})` : ""}`,
    ),
  ]
  return { exitCode: 0, stdout: `${lines.join("\n")}\n`, stderr: "" }
}
