import { ValidationError } from "../../core/index.ts"

export type CliCommandName =
  | "init"
  | "rebuild"
  | "ingest-map"
  | "orient"
  | "traverse"
  | "impact"
  | "record"
  | "run"
  | "setup-skills"
  | "mcp-stdio"
  | "daemon"
  | "hook"
  | "setup"
  | "help"
  | "version"

export interface ParsedCliArgs {
  readonly command: CliCommandName
  readonly repo: string
  readonly hivemindHome?: string
  readonly json: boolean
  readonly portable: boolean
  readonly stdin: boolean
  readonly global: boolean
  readonly projectDir?: string
  readonly check: boolean
  readonly harnesses: readonly string[]
  readonly includeOpencode: boolean
  readonly foreground: boolean
  readonly port?: number
  readonly host?: string
  readonly runId?: string
  readonly workUnitId?: string
  readonly paths: readonly string[]
  readonly nodeId?: string
  readonly query?: string
  readonly depth: 1 | 2
  readonly kinds: readonly string[]
  readonly maxTokens?: number
  readonly kind?: string
  readonly payload?: string
  readonly summary?: string
  readonly category?: string
  readonly scope?: string
  readonly target?: string
  readonly evidence?: string
  readonly commandStr?: string
  readonly exitCode?: number
  readonly outcome?: string
  readonly outputText?: string
  readonly coveredPaths: readonly string[]
  readonly runCommand: readonly string[]
  readonly positionals: readonly string[]
}

const KNOWN_COMMANDS = new Set<string>([
  "init",
  "rebuild",
  "ingest-map",
  "orient",
  "traverse",
  "impact",
  "record",
  "run",
  "setup-skills",
  "mcp-stdio",
  "daemon",
  "hook",
  "setup",
  "help",
  "version",
])

const VALUE_FLAGS = new Set<string>([
  "--repo",
  "--hivemind-home",
  "--home",
  "--project",
  "--harnesses",
  "--port",
  "--host",
  "--run-id",
  "--work-unit-id",
  "--paths",
  "--node-id",
  "--query",
  "--depth",
  "--kinds",
  "--max-tokens",
  "--kind",
  "--payload",
  "--summary",
  "--category",
  "--scope",
  "--target",
  "--evidence",
  "--command",
  "--exit-code",
  "--outcome",
  "--output",
  "--covered",
])

const BOOLEAN_FLAGS = new Set<string>([
  "--json",
  "--portable",
  "--stdin",
  "--global",
  "--check",
  "--include-opencode",
  "--foreground",
  "--help",
  "-h",
  "--version",
  "-v",
])

function splitCsv(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
}

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const tokens = [...argv]
  const dashDashIdx = tokens.indexOf("--")
  const headTokens = dashDashIdx >= 0 ? tokens.slice(0, dashDashIdx) : tokens
  const passthrough = dashDashIdx >= 0 ? tokens.slice(dashDashIdx + 1) : []

  if (headTokens.length === 0) {
    return {
      command: "help",
      repo: ".",
      json: false,
      portable: false,
      stdin: false,
      global: false,
      check: false,
      harnesses: [],
      includeOpencode: false,
      foreground: false,
      paths: [],
      depth: 1,
      kinds: [],
      coveredPaths: [],
      runCommand: [],
      positionals: [],
    }
  }

  let commandRaw: string | null = null
  const flags = new Map<string, string[]>()
  const bools = new Set<string>()
  const positionals: string[] = []

  for (let i = 0; i < headTokens.length; i += 1) {
    const tok = headTokens[i]!
    if (tok === "--help" || tok === "-h") {
      bools.add("--help")
      continue
    }
    if (tok === "--version" || tok === "-v") {
      bools.add("--version")
      continue
    }

    if (tok.startsWith("--") && tok.includes("=")) {
      const eqIdx = tok.indexOf("=")
      const flagName = tok.slice(0, eqIdx)
      const flagVal = tok.slice(eqIdx + 1)
      if (!VALUE_FLAGS.has(flagName)) {
        throw new ValidationError(`Unknown flag: ${flagName}`, "argv")
      }
      const list = flags.get(flagName) ?? []
      list.push(flagVal)
      flags.set(flagName, list)
      continue
    }

    if (BOOLEAN_FLAGS.has(tok)) {
      bools.add(tok)
      continue
    }

    if (VALUE_FLAGS.has(tok)) {
      const next = headTokens[i + 1]
      if (next === undefined) {
        throw new ValidationError(`Missing value for flag ${tok}`, tok)
      }
      const list = flags.get(tok) ?? []
      list.push(next)
      flags.set(tok, list)
      i += 1
      continue
    }

    if (tok.startsWith("-")) {
      throw new ValidationError(`Unknown flag: ${tok}`, "argv")
    }

    if (commandRaw === null) {
      commandRaw = tok
    } else {
      positionals.push(tok)
    }
  }

  if (bools.has("--help") && (commandRaw === null || commandRaw === "help")) {
    commandRaw = "help"
  } else if (bools.has("--version") && commandRaw === null) {
    commandRaw = "version"
  }

  if (!commandRaw) {
    commandRaw = "help"
  }

  if (!KNOWN_COMMANDS.has(commandRaw)) {
    throw new ValidationError(`Unknown command "${commandRaw}". Run "hivemind --help" for usage.`, "command")
  }

  const command = commandRaw as CliCommandName
  if (bools.has("--help") && command !== "help") {
    return {
      command: "help",
      repo: ".",
      json: bools.has("--json"),
      portable: false,
      stdin: false,
      global: false,
      check: false,
      harnesses: [],
      includeOpencode: false,
      foreground: false,
      paths: [],
      depth: 1,
      kinds: [],
      coveredPaths: [],
      runCommand: [],
      positionals: [command],
    }
  }

  const getLast = (name: string): string | undefined => {
    const list = flags.get(name)
    return list && list.length > 0 ? list[list.length - 1] : undefined
  }
  const getAllCsv = (name: string): string[] => {
    const list = flags.get(name) ?? []
    const out: string[] = []
    for (const item of list) out.push(...splitCsv(item))
    return out
  }

  const depthRaw = getLast("--depth")
  let depth: 1 | 2 = 1
  if (depthRaw !== undefined) {
    if (depthRaw === "1") depth = 1
    else if (depthRaw === "2") depth = 2
    else throw new ValidationError(`Invalid --depth "${depthRaw}" (must be 1 or 2)`, "--depth")
  }

  const maxTokensRaw = getLast("--max-tokens")
  let maxTokens: number | undefined
  if (maxTokensRaw !== undefined) {
    const parsed = Number.parseInt(maxTokensRaw, 10)
    if (!Number.isFinite(parsed) || parsed <= 0) {
      throw new ValidationError(`Invalid --max-tokens "${maxTokensRaw}" (must be a positive integer)`, "--max-tokens")
    }
    maxTokens = parsed
  }

  const exitCodeRaw = getLast("--exit-code")
  let exitCode: number | undefined
  if (exitCodeRaw !== undefined) {
    const parsed = Number.parseInt(exitCodeRaw, 10)
    if (!Number.isFinite(parsed)) {
      throw new ValidationError(`Invalid --exit-code "${exitCodeRaw}"`, "--exit-code")
    }
    exitCode = parsed
  }

  const portRaw = getLast("--port")
  let port: number | undefined
  if (portRaw !== undefined) {
    const parsed = Number.parseInt(portRaw, 10)
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
      throw new ValidationError(`Invalid --port "${portRaw}" (must be 0..65535)`, "--port")
    }
    port = parsed
  }

  const runCommand =
    command === "run"
      ? (passthrough.length > 0 ? passthrough : positionals)
      : passthrough

  return {
    command,
    repo: getLast("--repo") ?? ".",
    hivemindHome: getLast("--hivemind-home") ?? getLast("--home"),
    json: bools.has("--json"),
    portable: bools.has("--portable"),
    stdin: bools.has("--stdin"),
    global: bools.has("--global"),
    projectDir: getLast("--project"),
    check: bools.has("--check"),
    harnesses: getAllCsv("--harnesses"),
    includeOpencode: bools.has("--include-opencode"),
    foreground: bools.has("--foreground"),
    port,
    host: getLast("--host"),
    runId: getLast("--run-id"),
    workUnitId: getLast("--work-unit-id"),
    paths: getAllCsv("--paths"),
    nodeId: getLast("--node-id"),
    query: getLast("--query"),
    depth,
    kinds: getAllCsv("--kinds"),
    maxTokens,
    kind: getLast("--kind"),
    payload: getLast("--payload"),
    summary: getLast("--summary"),
    category: getLast("--category"),
    scope: getLast("--scope"),
    target: getLast("--target"),
    evidence: getLast("--evidence"),
    commandStr: getLast("--command"),
    exitCode,
    outcome: getLast("--outcome"),
    outputText: getLast("--output"),
    coveredPaths: getAllCsv("--covered"),
    runCommand,
    positionals,
  }
}

export function renderHelpText(topic?: string): string {
  if (topic) {
    return `Hivemind Substrate CLI — topic: ${topic}\nRun "hivemind --help" for full Wave 1 command reference.\n`
  }
  return [
    "hivemind — Repo/Git-first multi-project Trajectory Control Plane",
    "",
    "Wave 1–2 Commands:",
    "  hivemind init --repo <path> [--portable] [--json]",
    "  hivemind rebuild [--repo <path>] [--json]",
    "  hivemind ingest-map --repo <path> --stdin [--json]",
    "  hivemind orient [--repo <path>] [--run-id <id>] [--paths <p1,p2>] [--max-tokens <n>] [--json]",
    "  hivemind traverse [--repo <path>] [--node-id <id> | --query <q>] [--depth <1|2>] [--kinds <k1,k2>] [--max-tokens <n>] [--json]",
    "  hivemind impact [--repo <path>] --paths <p1,p2> [--max-tokens <n>] [--json]",
    "  hivemind record [--repo <path>] --kind <checkpoint|decision|pattern|receipt|retro> [--payload <json> | --stdin] [--json]",
    "  hivemind run [--repo <path>] [--work-unit-id <id>] [--covered <p1,p2>] [--json] -- <cmd...>",
    "  hivemind setup-skills [--global | --project <dir>] [--check] [--json]",
    "  hivemind mcp-stdio [--hivemind-home <dir>]",
    "  hivemind daemon <start|stop|status> [--hivemind-home <dir>] [--port <n>] [--json]",
    "  hivemind hook <claude|cursor|codex> [--repo <path>] [--json]",
    "  hivemind setup [--global | --project <dir>] [--harnesses <h1,h2>] [--check] [--json]",
  ].join("\n") + "\n"
}
