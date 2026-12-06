import type { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import {
  classifyTestCommandScope,
  normalizeErrorSignature,
  type CaptureTiming,
  type ReceiptOutcome,
} from "../../core/index.ts"
import {
  assertExternalPathAllowed,
  asNonEmptyString,
  deriveRunId,
  excerptText,
  isPlainRecord,
  parseTimestampMs,
  stableShortHash,
  type ObservedCommandEvent,
} from "./adapter-shared.ts"
import { queryExternalSqliteReadOnly } from "./readonly-sqlite.ts"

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

const VERIFICATION_TOOL_NAMES = new Set([
  "shell",
  "bash",
  "run_command",
  "commandexecution",
  "execute_command",
  "terminal",
])

const RECOGNIZED_COMMAND_RE =
  /^(?:(?:bun|npm|pnpm|yarn)\s+(?:run\s+)?(?:test(?::[^\s]+)?|typecheck(?::[^\s]+)?|lint(?::[^\s]+)?|build(?::[^\s]+)?|check(?::all)?|verify(?::all)?|ci|gate|prepublishonly)\b|bun\s+test\b|npm\s+test\b|pnpm\s+test\b|yarn\s+test\b|(?:npx\s+)?(?:vitest|jest|mocha|ava|pytest|tsc|tsgo|pyright|mypy|svelte-check|vue-tsc|eslint|biome|oxlint|ruff|flake8|golangci-lint|depcruise|dependency-cruiser|tsup|esbuild|vite\s+build)\b|(?:python3?\s+-m\s+pytest)\b|(?:go|cargo)\s+(?:test|build)\b|cargo\s+clippy\b|prettier\s+--check\b|node\s+--test\b|(?:make|just)\s+(?:check|ci|verify|test|build)\b|(?:mvn|gradle)\s+(?:test|compile|build)\b|ty\s+check\b|hivemind\s+run\b)/i

export function unwrapShellCommandText(rawCmd: string): string {
  let cmd = rawCmd.trim()
  if (!cmd) return ""

  // Drop leading shell option / directory preamble lines such as `set -o pipefail\n...` or `cd /repo && ...`
  const lines = cmd
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !/^set\s+-[a-z]+\b/i.test(l) && !/^set\s+-o\s+[a-z]+\b/i.test(l))
  cmd = lines.join(" && ").trim()

  while (/^cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*/i.test(cmd)) {
    cmd = cmd.replace(/^cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*/i, "").trim()
  }

  // Strip leading env assignments
  while (/^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S+)\s+/.test(cmd)) {
    cmd = cmd.replace(/^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S+)\s+/, "").trim()
  }

  // Strip trailing log/stream pipes (`2>&1 | tail -n 20`, `| head ...`, `| tee ...`)
  cmd = cmd.replace(/\s*(?:2>&1\s*)?\|\s*(?:tail|head|tee|cat|grep)\b.*$/i, "").trim()
  cmd = cmd.replace(/\s+2>&1$/, "").trim()
  return cmd
}

export function isRecognizedVerificationCommand(rawCommand: string | null | undefined): boolean {
  if (!rawCommand || typeof rawCommand !== "string") return false
  const cleaned = unwrapShellCommandText(rawCommand)
  if (!cleaned) return false
  const segments = cleaned
    .split(/\s*(?:&&|\|\||;)\s*/)
    .map((s) => unwrapShellCommandText(s))
    .filter(Boolean)
  if (segments.length === 0) return false
  return segments.some((seg) => RECOGNIZED_COMMAND_RE.test(seg))
}

export function resolveCommandOutcome(opts: {
  readonly exitCode?: number | null
  readonly status?: string | null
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
  if (typeof opts.exitCode === "number" && Number.isFinite(opts.exitCode)) {
    const code = Math.trunc(opts.exitCode)
    return { outcome: code === 0 && status !== "error" && status !== "failed" ? "pass" : "fail", exitCode: code }
  }
  if (status === "error" || status === "failed" || status === "fail") {
    return { outcome: "fail", exitCode: 1 }
  }
  return { outcome: "pass", exitCode: 0 }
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
  const unwrapped = unwrapShellCommandText(input.command) || input.command.trim()
  const receiptScope = classifyTestCommandScope(unwrapped)
  const rawCombinedOutput = [input.errorText, input.outputText].filter((s) => typeof s === "string" && s.trim().length > 0).join("\n")
  const outputExcerpt = rawCombinedOutput ? excerptText(rawCombinedOutput, 800) : ""
  const errorSig =
    input.outcome === "pass"
      ? null
      : normalizeErrorSignature(rawCombinedOutput || unwrapped).normalizedSignature || null
  const completedAt = Math.max(input.startedAt, input.completedAt)
  const durationMs =
    typeof input.durationMs === "number" && Number.isFinite(input.durationMs) && input.durationMs >= 0
      ? Math.trunc(input.durationMs)
      : Math.max(0, completedAt - input.startedAt)
  const eventId = `cmd_${stableShortHash(
    `${input.harness}|${input.sessionId ?? ""}|${input.rawSourceRef}|${unwrapped}|${completedAt}|${input.exitCode}`,
  )}`

  return {
    eventId,
    command: input.command.trim(),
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

export function extractOpenCodeCommandEvents(
  dbPath: string,
  options: { readonly sessionIds?: readonly string[]; readonly sinceMs?: number } = {},
): ObservedCommandEvent[] {
  assertExternalPathAllowed(dbPath, "openCodeDbPath")
  if (!existsSync(dbPath)) return []

  return queryExternalSqliteReadOnly(dbPath, (db) => {
    const rows = (
      options.sessionIds && options.sessionIds.length > 0
        ? db
            .query(
              `SELECT id, directory FROM session_v2 WHERE id IN (${options.sessionIds.map(() => "?").join(", ")})`,
            )
            .all(...options.sessionIds)
        : options.sinceMs !== undefined
          ? db
              .query(
                "SELECT id, directory FROM session_v2 WHERE MAX(time_updated, COALESCE(time_idle, 0), COALESCE(time_busy, 0)) >= ? ORDER BY time_updated DESC LIMIT 500",
              )
              .all(options.sinceMs)
          : db.query("SELECT id, directory FROM session_v2 ORDER BY time_updated DESC LIMIT 500").all()
    ) as Array<{ id: string; directory: string }>

    const sessionIds = rows.map((r) => r.id)
    const runMap = new Map<string, string>()
    const dirMap = new Map<string, string>()
    for (const r of rows) {
      runMap.set(r.id, deriveRunId("opencode", `opencode:${r.id}`))
      dirMap.set(r.id, r.directory)
    }
    return extractCommandEventsFromOpenCodeDb(db, sessionIds, runMap, dirMap)
  })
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
