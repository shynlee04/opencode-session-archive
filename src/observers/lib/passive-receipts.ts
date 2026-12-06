import type { Database } from "bun:sqlite"
import {
  classifyTestCommandScopeOrNull,
  normalizeErrorSignature,
  splitShellCommandSegments,
  stripShellRedirections,
  type CaptureTiming,
  type ReceiptOutcome,
  type VerificationScope,
} from "../../core/index.ts"
import {
  asNonEmptyString,
  deriveRunId,
  excerptText,
  isPlainRecord,
  parseTimestampMs,
  stableShortHash,
  type ObservedCommandEvent,
} from "./adapter-shared.ts"

export interface ParsedTranscriptCommandEntry {
  readonly conversationId: string
  readonly command: string
  readonly exitCode: number
  readonly outcome: ReceiptOutcome
  readonly outputExcerpt: string
  readonly startedAt: number
  readonly completedAt: number
  readonly worktreePath: string | null
  readonly rawSourceRef: string
}

interface RawToolPartRow {
  readonly message_id: string
  readonly session_id: string
  readonly ordinal: number
  readonly call_id: string | null
  readonly time_created: number
  readonly time_updated: number
  readonly data: string
}

const SQL_IN_CHUNK_SIZE = 500
const MAX_COMMAND_LABEL_CHARS = 200

const VERIFICATION_TOOL_NAMES = new Set([
  "shell",
  "bash",
  "run_command",
  "commandexecution",
  "execute_command",
  "terminal",
])

const RECOGNIZED_COMMAND_RE =
  /^(?:(?:bun|npm|pnpm|yarn)\s+(?:run\s+)?(?:test(?::[^\s]+)?|typecheck(?::[^\s]+)?|lint(?::[^\s]+)?|build(?::[^\s]+)?|check(?::all)?|verify(?::all)?|ci|gate|prepublishonly)\b|(?:(?:npx|bunx|pnpm\s+exec|yarn\s+exec)\s+)?(?:vitest|jest|mocha|ava|pytest|tsc|tsgo|pyright|mypy|svelte-check|vue-tsc|eslint|biome|oxlint|ruff|flake8|golangci-lint|depcruise|dependency-cruiser|tsup|esbuild|vite\s+build)\b|(?:(?:uv|poetry)\s+run\s+)?(?:pytest|pyright|mypy|ruff|flake8|ty\s+check|python3?\s+-m\s+(?:pytest|unittest|mypy|pyright))\b|(?:python3?\s+-m\s+(?:pytest|unittest|mypy|pyright))\b|(?:go|cargo)\s+(?:test|build)\b|cargo\s+(?:clippy|nextest(?:\s+run)?)\b|deno\s+(?:test|check|lint)\b|swift\s+(?:test|build)\b|dotnet\s+(?:test|build)\b|(?:\.\/)?gradlew\s+(?:test\w*|check|verify|build|compile\w*|lint\w*)\b|(?:(?:npx|bunx|pnpm\s+exec|yarn\s+exec)\s+)?prettier\s+--check\b|node\s+--test\b|(?:make|just)\s+(?:check|ci|verify|test|build)\b|(?:mvn|gradle)\s+(?:test|compile|build|check)\b|hivemind\s+run\b)/i

const WRAPPER_NOISE_SEGMENT_RE =
  /^(?:set\s+-[a-z]|set\s+-o\s+|cd\s+|export\s+|unset\s+|echo\s+|printf\s+|exit(?:\s|$)|true(?:\s|$)|:(?:\s|$)|tail\s+|head\s+|tee\s+|cat\s+|grep\s+|rg\s+|awk\s+|sed\s+|wc\s+|sort\s+|uniq\s+)/i

const STRICT_WRAPPER_EXIT_LINE_RE = /(?:^|[\r\n])\s*EXIT(?:_CODE)?=(\d+)(?=\s|$)/gm
const LINE_EXIT_CODE_RE =
  /(?:^|[\r\n])\s*(?:(?:command|process)\s+)?(?:exited\s+with\s+(?:exit\s+)?(?:code|status)|exit\s+code)\s*[:=]?\s*(\d+)\b/gim
const OUTPUT_FAILURE_SIGNAL_RE =
  /\b(?:FAIL|FAILED|AssertionError|TypeError|SyntaxError|ReferenceError|RangeError|Command failed|error TS\d{3,5})\b|\bERR!(?=\s|$)|\bTraceback \(most recent call last\)(?=:|\s|$)|\bpanic:(?=\s|$)|(?:^|[\r\n\s])[1-9]\d*\s+fail(?:ed|ures?)?\b/m

function stripOneLeadingEnvAssignment(cmd: string): string | null {
  const prefixMatch = /^(?:env\s+)?[A-Za-z_][A-Za-z0-9_]*=/.exec(cmd)
  if (!prefixMatch) return null
  let i = prefixMatch[0].length
  let quote: "'" | '"' | null = null
  let escaped = false
  let subDepth = 0
  while (i < cmd.length) {
    const ch = cmd[i]!
    if (escaped) {
      escaped = false
      i += 1
      continue
    }
    if (ch === "\\" && quote !== "'") {
      escaped = true
      i += 1
      continue
    }
    if (quote !== null) {
      if (ch === quote) quote = null
      i += 1
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      i += 1
      continue
    }
    if (ch === "$" && cmd[i + 1] === "(") {
      subDepth += 1
      i += 2
      continue
    }
    if (ch === "(" && subDepth > 0) {
      subDepth += 1
      i += 1
      continue
    }
    if (ch === ")" && subDepth > 0) {
      subDepth -= 1
      i += 1
      continue
    }
    if (subDepth === 0 && /\s/.test(ch)) {
      return cmd.slice(i).trim()
    }
    i += 1
  }
  // Entire segment was a bare variable assignment (e.g., start=$(date +%s) or code=$?)
  return ""
}

function cleanCommandSegment(rawSegment: string): string {
  let cmd = stripShellRedirections(rawSegment).trim()
  let prev = ""
  while (cmd && cmd !== prev) {
    prev = cmd
    const afterEnv = stripOneLeadingEnvAssignment(cmd)
    if (afterEnv !== null) {
      cmd = afterEnv
      continue
    }
    const hivemindRunMatch = /^hivemind\s+run(?:\s+[\s\S]*?)?\s--\s+(.+)$/i.exec(cmd)
    if (hivemindRunMatch) {
      cmd = hivemindRunMatch[1]!.trim()
      continue
    }
    if (/^(?:time|command|exec)\s+/i.test(cmd)) {
      cmd = cmd.replace(/^(?:time|command|exec)\s+/i, "").trim()
      continue
    }
  }
  return cmd.replace(/\s{2,}/g, " ").trim()
}

function classifyExpandedSegmentScope(cmd: string): VerificationScope | null {
  const coreScope = classifyTestCommandScopeOrNull(cmd)
  if (coreScope !== null) return coreScope

  const lower = cmd.toLowerCase()
  const prefixMatch = /^(?:pnpm\s+exec|yarn\s+exec|uv\s+run|poetry\s+run)\s+(.+)$/i.exec(cmd)
  if (prefixMatch) {
    return classifyExpandedSegmentScope(prefixMatch[1]!.trim())
  }

  const pyModMatch = /^python3?\s+-m\s+(pytest|unittest|mypy|pyright)(?:\s+(.*))?$/i.exec(cmd)
  if (pyModMatch) {
    const mod = pyModMatch[1]!.toLowerCase()
    const rest = (pyModMatch[2] ?? "").trim()
    if (mod === "mypy" || mod === "pyright") return "typecheck"
    if (mod === "pytest") return classifyTestCommandScopeOrNull(rest ? `pytest ${rest}` : "pytest") ?? "suite_test"
    if (!rest || /^discover(?:\s|$)/i.test(rest)) return "suite_test"
    return "targeted_test"
  }

  if (/^(?:(?:\.\/)?gradlew|gradle)\s+/i.test(cmd)) {
    if (/\b(?:check|verify)\b/i.test(lower)) return "full_gate"
    if (/\blint\w*\b/i.test(lower)) return "lint"
    if (/\b(?:build|compile\w*|assemble\w*)\b/i.test(lower)) return "build"
    if (/\btest\w*\b/i.test(lower)) {
      return /\s--tests\b/i.test(lower) ? "targeted_test" : "suite_test"
    }
    return null
  }

  if (/^mvn\s+/i.test(cmd)) {
    if (/\b(?:check|verify)\b/i.test(lower)) return "full_gate"
    if (/\btest\b/i.test(lower)) {
      return /(?:^|\s)-D(?:test|it\.test)=/i.test(cmd) ? "targeted_test" : "suite_test"
    }
    if (/\b(?:compile|build|package)\b/i.test(lower)) return "build"
    return null
  }

  if (/^(?:make|just)\s+build\b/i.test(cmd)) return "build"
  if (/^(?:make|just)\s+(?:check|ci|verify)\b/i.test(cmd)) return "full_gate"
  const makeJustTestMatch = /^(?:make|just)\s+test(?:\s+(.*))?$/i.exec(cmd)
  if (makeJustTestMatch) {
    const rest = (makeJustTestMatch[1] ?? "").trim()
    if (!rest) return "suite_test"
    const positionals = rest.split(/\s+/).filter((t) => t.length > 0 && !t.startsWith("-"))
    return positionals.length > 0 ? "targeted_test" : "suite_test"
  }

  if (/^cargo\s+nextest\b/i.test(cmd)) {
    const rest = cmd.replace(/^cargo\s+nextest(?:\s+run)?\s*/i, "").trim()
    if (/\s(?:-e|-E|--filter-expr|--test)\b/.test(cmd)) return "targeted_test"
    const positionals = rest.split(/\s+/).filter((t) => t.length > 0 && !t.startsWith("-"))
    return positionals.length > 0 ? "targeted_test" : "suite_test"
  }

  if (/^deno\s+check\b/i.test(cmd)) return "typecheck"
  if (/^deno\s+lint\b/i.test(cmd)) return "lint"
  if (/^(?:swift|dotnet)\s+build\b/i.test(cmd)) return "build"

  const extraTestMatch = /^(deno|swift|dotnet)\s+test(?:\s+(.*))?$/i.exec(cmd)
  if (extraTestMatch) {
    const rest = (extraTestMatch[2] ?? "").trim()
    if (!rest) return "suite_test"
    if (/(?:^|\s)(?:--filter|--test-name-pattern|-f)\b/.test(rest)) return "targeted_test"
    const positionals = rest.split(/\s+/).filter((t) => t.length > 0 && !t.startsWith("-"))
    return positionals.length > 0 ? "targeted_test" : "suite_test"
  }

  return null
}

function extractRecognizedVerificationSegments(rawCommand: string): string[] {
  const rawSegments = splitShellCommandSegments(rawCommand)
  const recognized: string[] = []
  for (const rawSeg of rawSegments) {
    const cleaned = cleanCommandSegment(rawSeg)
    if (!cleaned || WRAPPER_NOISE_SEGMENT_RE.test(cleaned)) continue
    if (RECOGNIZED_COMMAND_RE.test(cleaned) || classifyExpandedSegmentScope(cleaned) !== null) {
      recognized.push(cleaned)
    }
  }
  return recognized
}

function classifyObservedCommandScope(recognizedSegments: readonly string[], fallbackCmd: string): VerificationScope {
  const scopes: VerificationScope[] = []
  for (const seg of recognizedSegments) {
    const scope = classifyExpandedSegmentScope(seg)
    if (scope !== null) scopes.push(scope)
  }
  if (scopes.length === 0) {
    return classifyExpandedSegmentScope(fallbackCmd) ?? "targeted_test"
  }
  if (scopes.includes("full_gate")) return "full_gate"
  const hasTests = scopes.includes("suite_test") || scopes.includes("targeted_test")
  const hasStaticOrBuild = scopes.includes("typecheck") || scopes.includes("lint") || scopes.includes("build")
  if (hasTests && hasStaticOrBuild) return "full_gate"
  for (const preferred of ["suite_test", "typecheck", "lint", "build", "targeted_test"] as const) {
    if (scopes.includes(preferred)) return preferred
  }
  return "targeted_test"
}

export function unwrapShellCommandText(rawCmd: string): string {
  const recognized = extractRecognizedVerificationSegments(rawCmd)
  if (recognized.length > 0) {
    return excerptText(recognized.join(" && "), MAX_COMMAND_LABEL_CHARS)
  }
  const cleanedSegments = splitShellCommandSegments(rawCmd)
    .map((s) => cleanCommandSegment(s))
    .filter((s) => s.length > 0 && !WRAPPER_NOISE_SEGMENT_RE.test(s))
  if (cleanedSegments.length > 0) {
    return excerptText(cleanedSegments.join(" && "), MAX_COMMAND_LABEL_CHARS)
  }
  return excerptText(rawCmd.trim(), MAX_COMMAND_LABEL_CHARS)
}

export function isRecognizedVerificationCommand(rawCommand: string | null | undefined): boolean {
  if (!rawCommand || typeof rawCommand !== "string") return false
  return extractRecognizedVerificationSegments(rawCommand).length > 0
}

function tailNonEmptyLines(text: string | null | undefined, maxLines = 5): string {
  if (typeof text !== "string" || text.length === 0) return ""
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0)
  return lines.slice(-maxLines).join("\n")
}

function extractExitCodeNonZeroPriority(text: string, regex: RegExp): number | null {
  if (!text) return null
  let sawZero = false
  let nonZero: number | null = null
  for (const m of text.matchAll(regex)) {
    const parsed = Number.parseInt(m[1]!, 10)
    if (!Number.isFinite(parsed)) continue
    if (parsed !== 0) {
      nonZero = parsed
    } else {
      sawZero = true
    }
  }
  return nonZero !== null ? nonZero : sawZero ? 0 : null
}

function parseExplicitWrapperExitCode(
  outputText?: string | null,
  errorText?: string | null,
  tailOnlyStrict = false,
): number | null {
  if (tailOnlyStrict) {
    const tailCombined = [tailNonEmptyLines(errorText, 5), tailNonEmptyLines(outputText, 5)]
      .filter((s) => s.length > 0)
      .join("\n")
    return extractExitCodeNonZeroPriority(tailCombined, STRICT_WRAPPER_EXIT_LINE_RE)
  }

  const combined = [errorText, outputText].filter((s): s is string => typeof s === "string" && s.length > 0).join("\n")
  if (!combined) return null
  const strictExit = extractExitCodeNonZeroPriority(combined, STRICT_WRAPPER_EXIT_LINE_RE)
  const lineExit = extractExitCodeNonZeroPriority(combined, LINE_EXIT_CODE_RE)
  if (strictExit !== null && strictExit !== 0) return strictExit
  if (lineExit !== null && lineExit !== 0) return lineExit
  if (strictExit === 0 || lineExit === 0) return 0
  return null
}

function hasOutputFailureSignal(outputText?: string | null, errorText?: string | null): boolean {
  if (typeof errorText === "string" && errorText.trim().length > 0) return true
  if (typeof outputText !== "string" || outputText.trim().length === 0) return false
  return OUTPUT_FAILURE_SIGNAL_RE.test(outputText)
}

export function resolveCommandOutcome(opts: {
  readonly exitCode?: number | null
  readonly status?: string | null
  readonly outputText?: string | null
  readonly errorText?: string | null
  readonly timedOut?: boolean
  readonly cancelled?: boolean
}): { readonly outcome: ReceiptOutcome; readonly exitCode: number } {
  const status = (opts.status ?? "").trim().toLowerCase()
  const errLower = (opts.errorText ?? "").toLowerCase()

  if (opts.timedOut || status === "timeout" || status === "timed_out" || /\btimed?\s*out\b/.test(errLower)) {
    return { outcome: "timeout", exitCode: opts.exitCode ?? 124 }
  }
  if (
    opts.cancelled ||
    status === "cancelled" ||
    status === "canceled" ||
    status === "aborted" ||
    status === "interrupted"
  ) {
    return { outcome: "cancelled", exitCode: opts.exitCode ?? 130 }
  }

  const statusFailed = status === "error" || status === "failed" || status === "fail"
  if (typeof opts.exitCode === "number" && Number.isFinite(opts.exitCode)) {
    const code = Math.trunc(opts.exitCode)
    if (code !== 0) {
      return { outcome: "fail", exitCode: code }
    }
    const tailWrapperExit = parseExplicitWrapperExitCode(opts.outputText, opts.errorText, true)
    if (tailWrapperExit !== null && tailWrapperExit !== 0) {
      return { outcome: "fail", exitCode: tailWrapperExit }
    }
    return { outcome: !statusFailed ? "pass" : "fail", exitCode: 0 }
  }

  const wrapperExit = parseExplicitWrapperExitCode(opts.outputText, opts.errorText, false)
  if (wrapperExit !== null && wrapperExit !== 0) {
    return { outcome: "fail", exitCode: wrapperExit }
  }
  if (statusFailed) {
    return { outcome: "fail", exitCode: 1 }
  }
  if (wrapperExit === 0 && !hasOutputFailureSignal(opts.outputText, opts.errorText)) {
    return { outcome: "pass", exitCode: 0 }
  }
  // Never default missing structured exit code blindly to pass
  return { outcome: "fail", exitCode: 1 }
}

export function buildObservedCommandEvent(input: {
  readonly command: string
  readonly captureTiming: CaptureTiming
  readonly outcome: ReceiptOutcome
  readonly exitCode: number
  readonly outputText?: string | null
  readonly errorText?: string | null
  readonly startedAt: number
  readonly completedAt: number
  readonly durationMs?: number | null
  readonly runId: string | null
  readonly sessionId: string | null
  readonly harness: string
  readonly worktreePath: string | null
  readonly rawSourceRef: string
}): ObservedCommandEvent {
  const recognizedSegments = extractRecognizedVerificationSegments(input.command)
  const cleanLabel =
    recognizedSegments.length > 0
      ? excerptText(recognizedSegments.join(" && "), MAX_COMMAND_LABEL_CHARS)
      : unwrapShellCommandText(input.command) || excerptText(input.command.trim(), MAX_COMMAND_LABEL_CHARS)
  const receiptScope = classifyObservedCommandScope(recognizedSegments, cleanLabel)
  const rawCombinedOutput = [input.errorText, input.outputText]
    .filter((s) => typeof s === "string" && s.trim().length > 0)
    .join("\n")
  const outputExcerpt = rawCombinedOutput ? excerptText(rawCombinedOutput, 800) : ""
  const errorSig =
    input.outcome === "pass"
      ? null
      : normalizeErrorSignature(rawCombinedOutput || cleanLabel).normalizedSignature || null
  const completedAt = Math.max(input.startedAt, input.completedAt)
  const durationMs =
    typeof input.durationMs === "number" && Number.isFinite(input.durationMs) && input.durationMs >= 0
      ? Math.trunc(input.durationMs)
      : Math.max(0, completedAt - input.startedAt)
  const eventId = `cmd_${stableShortHash(
    `${input.harness}|${input.sessionId ?? ""}|${input.rawSourceRef}|${cleanLabel}|${completedAt}|${input.exitCode}`,
  )}`

  return {
    eventId,
    command: cleanLabel,
    receiptScope,
    captureTiming: input.captureTiming,
    outcome: input.outcome,
    exitCode: input.exitCode,
    errorSig,
    outputExcerpt,
    startedAt: input.startedAt,
    completedAt,
    durationMs,
    runId: input.runId,
    sessionId: input.sessionId,
    harness: input.harness,
    worktreePath: input.worktreePath,
    rawSourceRef: input.rawSourceRef,
  }
}

function parseJsonSafe(raw: string | null | undefined): Record<string, unknown> | null {
  if (typeof raw !== "string" || raw.trim().length === 0) return null
  try {
    const parsed = JSON.parse(raw)
    return isPlainRecord(parsed) ? parsed : null
  } catch {
    // intentional: malformed tool JSON degrades cleanly to null
    return null
  }
}

function extractOpenCodePartOutput(state: Record<string, unknown>): string {
  const direct = asNonEmptyString(state.output)
  if (direct) return direct
  if (Array.isArray(state.content)) {
    const parts: string[] = []
    for (const block of state.content) {
      if (isPlainRecord(block)) {
        const text = asNonEmptyString(block.text)
        if (text) parts.push(text)
      }
    }
    if (parts.length > 0) return parts.join("\n")
  }
  return ""
}

export function extractCommandEventsFromOpenCodeDb(
  db: Database,
  sessionIds: readonly string[],
  sessionIdToRunId: ReadonlyMap<string, string>,
  sessionWorkdirById: ReadonlyMap<string, string>,
  sessionHarnessById?: ReadonlyMap<string, string>,
): ObservedCommandEvent[] {
  if (sessionIds.length === 0) return []

  const events: ObservedCommandEvent[] = []
  for (let offset = 0; offset < sessionIds.length; offset += SQL_IN_CHUNK_SIZE) {
    const chunk = sessionIds.slice(offset, offset + SQL_IN_CHUNK_SIZE)
    const placeholders = chunk.map(() => "?").join(", ")
    const rows = db
      .query(
        `SELECT message_id, session_id, ordinal, call_id, time_created, time_updated, data
         FROM session_part
         WHERE session_id IN (${placeholders})
           AND type = 'tool'
           AND json_valid(data) = 1
           AND lower(COALESCE(json_extract(data, '$.name'), json_extract(data, '$.tool'), '')) IN (
             'shell', 'bash', 'run_command', 'commandexecution', 'execute_command', 'terminal'
           )
         ORDER BY session_id ASC, time_created ASC, ordinal ASC`,
      )
      .all(...chunk) as RawToolPartRow[]

    for (const row of rows) {
      const parsed = parseJsonSafe(row.data)
      if (!parsed) continue
      const toolName = (asNonEmptyString(parsed.name) ?? asNonEmptyString(parsed.tool) ?? "").toLowerCase()
      if (!VERIFICATION_TOOL_NAMES.has(toolName)) continue

      const state = isPlainRecord(parsed.state) ? parsed.state : null
      if (!state) continue
      const status = (asNonEmptyString(state.status) ?? "").toLowerCase()
      if (status === "pending" || status === "running" || status === "in_progress") continue

      const input = isPlainRecord(state.input) ? state.input : null
      const command = asNonEmptyString(input?.command) ?? asNonEmptyString(input?.cmd)
      if (!command || !isRecognizedVerificationCommand(command)) continue

      const meta = isPlainRecord(state.metadata) ? state.metadata : null
      const rawExit =
        typeof meta?.exit === "number"
          ? meta.exit
          : typeof meta?.exitCode === "number"
            ? meta.exitCode
            : typeof meta?.exit_code === "number"
              ? meta.exit_code
              : typeof state.exitCode === "number"
                ? state.exitCode
                : null
      const errorText = asNonEmptyString(state.error) ?? asNonEmptyString(meta?.error)
      const outputText = extractOpenCodePartOutput(state)
      const { outcome, exitCode } = resolveCommandOutcome({
        exitCode: rawExit,
        status,
        outputText,
        errorText,
        timedOut: meta?.timedOut === true || meta?.timeout === true,
        cancelled: meta?.cancelled === true || meta?.canceled === true || meta?.aborted === true,
      })

      const timeObj = isPlainRecord(state.time) ? state.time : null
      const startedAt = parseTimestampMs(timeObj?.start ?? row.time_created, row.time_created)
      const completedAt = parseTimestampMs(timeObj?.end ?? row.time_updated, Math.max(startedAt, row.time_updated))
      const worktreePath =
        asNonEmptyString(input?.workdir) ??
        asNonEmptyString(input?.cwd) ??
        sessionWorkdirById.get(row.session_id) ??
        null
      const runId = sessionIdToRunId.get(row.session_id) ?? deriveRunId("opencode", `opencode:${row.session_id}`)
      const harness = sessionHarnessById?.get(row.session_id) ?? "opencode"

      events.push(
        buildObservedCommandEvent({
          command,
          captureTiming: "polled_log",
          outcome,
          exitCode,
          outputText,
          errorText,
          startedAt,
          completedAt,
          runId,
          sessionId: row.session_id,
          harness,
          worktreePath,
          rawSourceRef: `opencode://session/${row.session_id}/message/${row.message_id}#part=${row.ordinal}`,
        }),
      )
    }
  }

  return events
}

export function extractAntigravityCommandEventsFromTranscript(
  entries: readonly ParsedTranscriptCommandEntry[],
  conversationRunIds: ReadonlyMap<string, string>,
  fallbackWorkdirByCid?: ReadonlyMap<string, string | null>,
): ObservedCommandEvent[] {
  const events: ObservedCommandEvent[] = []
  for (const entry of entries) {
    if (!isRecognizedVerificationCommand(entry.command)) continue
    const runId =
      conversationRunIds.get(entry.conversationId) ??
      deriveRunId("antigravity", `antigravity://conversation/${entry.conversationId}`)
    const worktreePath = entry.worktreePath ?? fallbackWorkdirByCid?.get(entry.conversationId) ?? null
    events.push(
      buildObservedCommandEvent({
        command: entry.command,
        captureTiming: "polled_log",
        outcome: entry.outcome,
        exitCode: entry.exitCode,
        outputText: entry.outputExcerpt,
        startedAt: entry.startedAt,
        completedAt: entry.completedAt,
        runId,
        sessionId: entry.conversationId,
        harness: "antigravity",
        worktreePath,
        rawSourceRef: entry.rawSourceRef,
      }),
    )
  }
  return events
}
