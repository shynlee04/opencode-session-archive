import { ValidationError } from "../../core/index.ts"

export type CliCommandName =
  | "init"
  | "rebuild"
  | "ingest-map"
  | "ignore"
  | "doctor"
  | "orient"
  | "search"
  | "warmup"
  | "models"
  | "traverse"
  | "impact"
  | "record"
  | "run"
  | "workstream"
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
  readonly repoSpecified: boolean
  readonly hivemindHome?: string
  readonly json: boolean
  readonly portable: boolean
  readonly stdin: boolean
  readonly global: boolean
  readonly local: boolean
  readonly projectDir?: string
  readonly check: boolean
  readonly all: boolean
  readonly onlyRepo: boolean
  readonly harnesses: readonly string[]
  readonly includeOpencode: boolean
  readonly foreground: boolean
  readonly ecosystem: boolean
  readonly strict: boolean
  readonly stage?: "layer1" | "layer2" | "full" | "schema_only"
  readonly gc: boolean
  readonly fix: boolean
  readonly unignore: boolean
  readonly list: boolean
  readonly port?: number
  readonly host?: string
  readonly runId?: string
  readonly workUnitId?: string
  readonly workstreamId?: string
  readonly paths: readonly string[]
  readonly nodeId?: string
  readonly query?: string
  readonly wing?: string
  readonly room?: string
  readonly hall?: string
  readonly includeHistory: boolean
  readonly limit?: number
  readonly mode?: "main" | "subagent"
  readonly role?: string
  readonly hint?: string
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
  "ignore",
  "doctor",
  "orient",
  "search",
  "warmup",
  "models",
  "traverse",
  "impact",
  "record",
  "run",
  "workstream",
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
  "--run",
  "--work-unit-id",
  "--workstream",
  "--workstream-id",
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
  "--stage",
  "--wing",
  "--room",
  "--hall",
  "--limit",
  "--mode",
  "--role",
  "--hint",
  "--prompt-hint",
])

const BOOLEAN_FLAGS = new Set<string>([
  "--json",
  "--portable",
  "--stdin",
  "--global",
  "--local",
  "--check",
  "--all",
  "--only-repo",
  "--include-opencode",
  "--foreground",
  "--ecosystem",
  "--strict",
  "--gc",
  "--fix",
  "--unignore",
  "--list",
  "--history",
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
      repoSpecified: false,
      json: false,
      portable: false,
      stdin: false,
      global: false,
      local: false,
      check: false,
      all: false,
      onlyRepo: false,
      harnesses: [],
      includeOpencode: false,
      foreground: false,
      ecosystem: false,
      strict: false,
      gc: false,
      fix: false,
      unignore: false,
      list: false,
      includeHistory: false,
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
    } else if (commandRaw === "run") {
      // Once the child command starts (e.g. `hivemind run bun --version`), forward all trailing tokens verbatim.
      positionals.push(...headTokens.slice(i))
      break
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
      repoSpecified: false,
      json: bools.has("--json"),
      portable: false,
      stdin: false,
      global: false,
      local: false,
      check: false,
      all: false,
      onlyRepo: false,
      harnesses: [],
      includeOpencode: false,
      foreground: false,
      ecosystem: false,
      strict: false,
      gc: false,
      fix: false,
      unignore: false,
      list: false,
      includeHistory: false,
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

  const stageRaw = getLast("--stage")?.trim().toLowerCase()
  let stage: "layer1" | "layer2" | "full" | "schema_only" | undefined
  if (stageRaw !== undefined) {
    if (stageRaw === "layer1" || stageRaw === "layer2" || stageRaw === "full" || stageRaw === "schema_only") {
      stage = stageRaw
    } else {
      throw new ValidationError(
        `Invalid --stage "${stageRaw}" (must be layer1, layer2, full, or schema_only)`,
        "--stage",
      )
    }
  }

  const limitRaw = getLast("--limit")
  let limit: number | undefined
  if (limitRaw !== undefined) {
    const parsed = Number.parseInt(limitRaw, 10)
    if (!Number.isFinite(parsed) || parsed <= 0) {
      throw new ValidationError(`Invalid --limit "${limitRaw}" (must be a positive integer)`, "--limit")
    }
    limit = parsed
  }

  const modeRaw = getLast("--mode")?.trim().toLowerCase()
  let mode: "main" | "subagent" | undefined
  if (modeRaw !== undefined) {
    if (modeRaw === "main" || modeRaw === "subagent") {
      mode = modeRaw
    } else {
      throw new ValidationError(`Invalid --mode "${modeRaw}" (must be main or subagent)`, "--mode")
    }
  }

  const runCommand =
    command === "run"
      ? (passthrough.length > 0 ? passthrough : positionals)
      : passthrough

  return {
    command,
    repo: getLast("--repo") ?? ".",
    repoSpecified: flags.has("--repo"),
    hivemindHome: getLast("--hivemind-home") ?? getLast("--home"),
    json: bools.has("--json"),
    portable: bools.has("--portable"),
    stdin: bools.has("--stdin"),
    global: bools.has("--global"),
    local: bools.has("--local"),
    projectDir: getLast("--project"),
    check: bools.has("--check"),
    all: bools.has("--all"),
    onlyRepo: bools.has("--only-repo"),
    harnesses: getAllCsv("--harnesses"),
    includeOpencode: bools.has("--include-opencode"),
    foreground: bools.has("--foreground"),
    ecosystem: bools.has("--ecosystem"),
    strict: bools.has("--strict"),
    stage,
    gc: bools.has("--gc"),
    fix: bools.has("--fix"),
    unignore: bools.has("--unignore"),
    list: bools.has("--list"),
    port,
    host: getLast("--host"),
    runId: getLast("--run-id") ?? getLast("--run"),
    workUnitId: getLast("--work-unit-id"),
    workstreamId: getLast("--workstream") ?? getLast("--workstream-id"),
    paths: getAllCsv("--paths"),
    nodeId: getLast("--node-id"),
    query: getLast("--query"),
    wing: getLast("--wing"),
    room: getLast("--room"),
    hall: getLast("--hall"),
    includeHistory: bools.has("--history"),
    limit,
    mode,
    role: getLast("--role"),
    hint: getLast("--hint") ?? getLast("--prompt-hint"),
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

const SUBCOMMAND_HELP: Readonly<Record<string, string>> = {
  init: [
    "Usage: hivemind init [--repo <path>] [--portable] [--home <dir>] [--json]",
    "",
    "Run deterministic Stage A Git/module/doc indexing into ~/.hivemind/control-plane.sqlite.",
    "Routes through the live daemon when running; writes zero repo files unless --portable is set.",
  ].join("\n"),
  rebuild: [
    "Usage: hivemind rebuild [--repo <path>] [--only-repo] [--home <dir>] [--json]",
    "",
    "Atomically rebuild ~/.hivemind/control-plane.sqlite from Git history, portable .hivemind/ views,",
    "and read-only host observers (OpenCode, Antigravity, T3 Code). Preserves all registered projects",
    "unless --only-repo is specified.",
  ].join("\n"),
  "ingest-map": [
    "Usage: hivemind ingest-map [--repo <path>] (--stdin | --payload <json>) [--portable] [--home <dir>] [--json]",
    "",
    "Validate and ingest Stage B agent-enriched architecture map JSON against live Git paths/SHAs.",
    "Routes via POST /api/projects/by-path/ingest-map without restarting the live daemon.",
  ].join("\n"),
  orient: [
    "Usage: hivemind orient [--repo <path>] [--mode <main|subagent>] [--role <role>] [--hint <text>] [--run-id <id>] [--paths <p1,p2>] [--max-tokens <n>] [--home <dir>] [--json]",
    "",
    "Return <= 500 tok (main) / <= 450 tok (subagent) L0/L1 warm-up with Git pulse, active workstreams, sessions, commits, and pitfalls.",
  ].join("\n"),
  search: [
    "Usage: hivemind search <query> [--repo <dir>] [--wing <id>] [--room <id>] [--hall <hall>] [--history] [--limit <n>] [--max-tokens <n>] [--home <dir>] [--json]",
    "",
    "Run relevance-gated hybrid search (local vectors + full-text BM25 + graph links + validity) scoped by repo, module, and record kind (<= 800 tok).",
  ].join("\n"),
  warmup: [
    "Usage: hivemind warmup [--repo <dir>] [--mode <main|subagent>] [--role <role>] [--hint <text>] [--paths <csv>] [--max-tokens <n>] [--home <dir>] [--json]",
    "",
    "Craft cache-safe L0/L1 session warm-up context for main sessions (<= 500 tok) or role-scoped subagents (<= 450 tok).",
  ].join("\n"),
  models: [
    "Usage: hivemind models <prefetch|status> [--home <dir>] [--json]",
    "",
    "Prefetch or inspect cached local quantized ONNX embedding model artifacts (~/.hivemind/models/).",
  ].join("\n"),
  traverse: [
    "Usage: hivemind traverse [--repo <path>] [--node-id <id>] [--query <q>] [--depth <1|2>] [--kinds <k1,k2>] [--max-tokens <n>] [--json]",
    "",
    "Traverse 1-2 hops across the trajectory graph and FTS5 recall index (<= 800 tok).",
  ].join("\n"),
  impact: [
    "Usage: hivemind impact [--repo <path>] --paths <p1,p2> [--max-tokens <n>] [--json]",
    "",
    "Inspect Engine A owning ModuleBoundary contracts, nested AGENTS/GLOSSARY constraints, cross-module callers,",
    "filtered co-change neighbors, covering test commands, patterns, and CONTRADICTS_CODE warnings (<= 800 tok).",
  ].join("\n"),
  ignore: [
    "Usage: hivemind ignore [<path> | --repo <path>] [--unignore] [--list] [--home <dir>] [--json]",
    "",
    "Mute or unmute repository paths in ~/.hivemind/ignored-repos.json so auto-registration and re-indexing skip them.",
  ].join("\n"),
  doctor: [
    "Usage: hivemind doctor [--ecosystem] [--strict] [--stage <full|layer2|layer1|schema_only>] [--gc] [--fix] [--home <dir>] [--json]",
    "",
    "Run database health, foreign-key, query-plan, vector, and graph checks. Pass --fix for an idempotent hygiene sweep (closes stale inactive workstreams and purges non-living artifact rows without touching notes).",
  ].join("\n"),
  record: [
    "Usage: hivemind record [--repo <path>] --kind <checkpoint|decision|pattern|receipt|retro|work_unit|workstream|loop_gate|workstream_reassign|workflow_init> [--payload <json> | --stdin] [--json]",
    "",
    "Git-validated atomic record write (<= 300 tok ack).",
    "Convenience flags: --workstream <ws_*> --work-unit-id <wu_*> --run-id <run_*> --summary <text> --target <path>",
    "  --evidence <sha|path> --scope <project|module|harness|loop> --category <name> --command <cmd>",
    "  --exit-code <n> --outcome <pass|fail|timeout|cancelled> --output <text> --covered <p1,p2> --portable",
    "Payload shapes:",
    "  checkpoint : { summary_md|summary, touched_paths?, kind?, git_head_sha?, decisions?, open_blockers?, run_id? }",
    "  decision   : { summary, target_ref?, evidence_ref?, scope?, category? }",
    "  retro      : { summary, target_ref?, evidence_ref?, scope?, category? }",
    "  pattern    : { symptom, root_cause, fix_rule, category?, trigger_glob?, module_id?, failing_receipt_id?, passing_receipt_id? }",
    "  receipt    : { command, exit_code?, outcome?, covered_paths?, git_head_sha?, dirty_tree_digest?, output_excerpt?, run_id?, module_id? }",
    "  work_unit  : { title|goal_summary, slug?, kind?, status?, branch|branch_name?, external_ref?, target_modules? }",
  ].join("\n"),
  run: [
    "Usage: hivemind run [--repo <path>] [--workstream <id>] [--work-unit-id <id>] [--run-id <id>] [--covered <p1,p2>] [--json] [--] <cmd...>",
    "",
    "Run a verification command, stream its output, mint a VerificationReceipt bound to HEAD + dirty tree digest,",
    "invalidate stale receipts, and synthesize bounded LearnedPatterns on fail->pass chains.",
  ].join("\n"),
  daemon: [
    "Usage: hivemind daemon <start|stop|status> [--foreground] [--host 127.0.0.1] [--port <n>] [--home <dir>] [--json]",
    "",
    "Manage the single-instance loopback control-plane HTTP/MCP/SSE daemon.",
  ].join("\n"),
  hook: [
    "Usage: hivemind hook <antigravity|claude|cursor|codex> [--repo <path>] [--home <dir>] [--json]",
    "",
    "Ingest harness lifecycle hook payloads from stdin (antigravity/gemini emits SessionStart injectSteps JSON;",
    "claude/cursor emit {} by default or diagnostic JSON with --json).",
  ].join("\n"),
  setup: [
    "Usage: hivemind setup [--global | --local | --project <dir>] [--harnesses <gemini,cursor,claude,codex,devin,opencode>] [--all] [--include-opencode] [--check] [--json]",
    "",
    "Wire launchd-safe MCP stdio servers and hooks into standalone harness configs with .bak backups.",
    "Defaults strictly to --global so repositories are never polluted unless --local or --project <dir> is requested.",
    "OpenCode config is protected by default; pass --include-opencode explicitly to wire hivemind-substrate.",
  ].join("\n"),
  "setup-skills": [
    "Usage: hivemind setup-skills [--global | --project <dir>] [--check] [--json]",
    "",
    "Atomically install or verify all 4 bundled hivemind skills (hivemind-workflow-init, hivemind-project-init, hivemind-breakdown-and-spec, hivemind-loop-and-memory).",
  ].join("\n"),
  "mcp-stdio": [
    "Usage: hivemind mcp-stdio [--hivemind-home <dir> | --home <dir>]",
    "",
    "Run the JSON-RPC 2.0 MCP stdio bridge (auto-starts the loopback daemon when stopped).",
  ].join("\n"),
  workstream: [
    "Usage: hivemind workstream reassign --run <id> --workstream <id> [--repo <path>] [--home <dir>] [--json]",
    "",
    "Confirm or reassign a run (and its loops/commits/receipts) to a target Workstream.",
  ].join("\n"),
}

export function renderHelpText(topic?: string): string {
  const cleanTopic = topic?.trim().toLowerCase()
  if (cleanTopic && SUBCOMMAND_HELP[cleanTopic]) {
    return `${SUBCOMMAND_HELP[cleanTopic]}\n`
  }
  if (cleanTopic) {
    return `Hivemind Substrate CLI — unknown topic "${cleanTopic}". Run "hivemind --help" for command reference.\n`
  }
  return [
    "hivemind — Repo/Git-first multi-project Trajectory Control Plane",
    "",
    "Commands:",
    "  hivemind init [--repo <path>] [--portable] [--home <dir>] [--json]",
    "  hivemind rebuild [--repo <path>] [--only-repo] [--home <dir>] [--json]",
    "  hivemind ingest-map [--repo <path>] (--stdin | --payload <json>) [--portable] [--home <dir>] [--json]",
    "  hivemind ignore [<path>] [--unignore] [--list] [--home <dir>] [--json]",
    "  hivemind doctor [--ecosystem] [--strict] [--stage <full|layer2|layer1|schema_only>] [--gc] [--fix] [--home <dir>] [--json]",
    "  hivemind orient [--repo <path>] [--mode <main|subagent>] [--role <role>] [--hint <text>] [--paths <p1,p2>] [--max-tokens <n>] [--json]",
    "  hivemind search <query> [--repo <dir>] [--wing <id>] [--room <id>] [--hall <hall>] [--history] [--limit <n>] [--max-tokens <n>] [--json]",
    "  hivemind warmup [--repo <dir>] [--mode <main|subagent>] [--role <role>] [--hint <text>] [--paths <csv>] [--max-tokens <n>] [--json]",
    "  hivemind models <prefetch|status> [--home <dir>] [--json]",
    "  hivemind traverse [--repo <path>] [--node-id <id> | --query <q>] [--depth <1|2>] [--kinds <k1,k2>] [--max-tokens <n>] [--json]",
    "  hivemind impact [--repo <path>] --paths <p1,p2> [--max-tokens <n>] [--json]",
    "  hivemind record [--repo <path>] --kind <checkpoint|decision|pattern|receipt|retro|work_unit|workstream|loop_gate|workstream_reassign|workflow_init> [--payload <json> | --stdin] [--json]",
    "  hivemind workstream reassign --run <id> --workstream <id> [--repo <path>] [--json]",
    "  hivemind run [--repo <path>] [--work-unit-id <id>] [--run-id <id>] [--covered <p1,p2>] [--json] -- <cmd...>",
    "  hivemind daemon <start|stop|status> [--foreground] [--port <n>] [--home <dir>] [--json]",
    "  hivemind hook <antigravity|claude|cursor|codex> [--repo <path>] [--home <dir>] [--json]",
    "  hivemind setup [--global | --local | --project <dir>] [--harnesses <h1,h2>] [--include-opencode] [--check] [--json]",
    "  hivemind setup-skills [--global | --project <dir>] [--check] [--json]",
    "  hivemind mcp-stdio [--hivemind-home <dir> | --home <dir>]",
    "",
    "Global Flags:",
    "  --home <dir>, --hivemind-home <dir>  Override ~/.hivemind storage directory",
    "  --json                               Emit machine-readable JSON output",
    "  --help, -h                           Show general or per-subcommand help (e.g. hivemind record --help)",
    "  --version, -v                        Print hivemind-substrate package version",
  ].join("\n") + "\n"
}
