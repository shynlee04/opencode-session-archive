import { parseRegistryHarnessId, type AcpWireFrame, type RegistryHarnessId } from "../../../packages/acp-contract/index.ts"
import {
  assertExternalPayloadAllowed,
  asNonEmptyString,
  deriveRunId,
  isPlainRecord,
  OPAQUE_HOOK_METADATA_KEYS,
  parseTimestampMs,
  type AdapterNormalizeOptions,
  type ObservedCommandEvent,
} from "./adapter-shared.ts"
import { normalizeAcpFrame } from "./dialect-router.ts"
import {
  buildObservedCommandEvent,
  isRecognizedVerificationCommand,
  resolveCommandOutcome,
} from "./passive-receipts.ts"

export type Tier2ReceiptHarness = "claude" | "cursor" | "codex"

const SHELL_TOOL_NAMES = new Set(["bash", "shell", "execute_command", "run_command", "commandexecution"])
const MAX_PENDING_STARTS = 512
const PENDING_START_TTL_MS = 6 * 60 * 60 * 1000

interface PendingCommandStart {
  readonly startedAt: number
  readonly workdir: string | null
  readonly recordedAt: number
}

const pendingCommandStarts = new Map<string, PendingCommandStart>()

function rememberPendingCommandStart(key: string, startedAt: number, workdir: string | null, nowMs: number): void {
  if (pendingCommandStarts.size >= MAX_PENDING_STARTS) {
    for (const [k, v] of pendingCommandStarts.entries()) {
      if (nowMs - v.recordedAt > PENDING_START_TTL_MS || pendingCommandStarts.size >= MAX_PENDING_STARTS) {
        pendingCommandStarts.delete(k)
        if (pendingCommandStarts.size < MAX_PENDING_STARTS) break
      }
    }
  }
  pendingCommandStarts.set(key, { startedAt, workdir, recordedAt: nowMs })
}

function consumePendingCommandStart(key: string, nowMs: number): PendingCommandStart | null {
  const entry = pendingCommandStarts.get(key)
  if (!entry) return null
  pendingCommandStarts.delete(key)
  if (nowMs - entry.recordedAt > PENDING_START_TTL_MS) return null
  return entry
}

function extractClaudeToolCommandEvent(
  sessionId: string,
  harness: string,
  worktreeRoot: string,
  callId: string | null,
  toolName: string,
  toolInput: Record<string, unknown>,
  toolResponse: Record<string, unknown>,
  rawStatus: string | null,
  startedAt: number,
  completedAt: number,
  rawSourceRef: string,
): ObservedCommandEvent | null {
  if (!SHELL_TOOL_NAMES.has(toolName.toLowerCase())) return null
  const command = asNonEmptyString(toolInput.command) ?? asNonEmptyString(toolInput.cmd)
  if (!command || !isRecognizedVerificationCommand(command)) return null

  const exitVal =
    typeof toolResponse.exit_code === "number"
      ? toolResponse.exit_code
      : typeof toolResponse.exitCode === "number"
        ? toolResponse.exitCode
        : typeof toolResponse.exit === "number"
          ? toolResponse.exit
          : toolResponse.success === false
            ? 1
            : null
  const stdout = asNonEmptyString(toolResponse.stdout) ?? asNonEmptyString(toolResponse.output) ?? ""
  const stderr = asNonEmptyString(toolResponse.stderr) ?? asNonEmptyString(toolResponse.error) ?? ""
  const { outcome, exitCode } = resolveCommandOutcome({
    exitCode: exitVal,
    status: rawStatus ?? (toolResponse.success === false ? "failed" : "completed"),
    outputText: stdout,
    errorText: stderr,
    timedOut: toolResponse.timedOut === true || toolResponse.timeout === true,
    cancelled: toolResponse.cancelled === true || toolResponse.canceled === true,
  })
  const runId = deriveRunId(harness, `${harness}:${sessionId}`)

  return buildObservedCommandEvent({
    command,
    captureTiming: "synchronous",
    outcome,
    exitCode,
    outputText: stdout,
    errorText: stderr,
    startedAt,
    completedAt,
    durationMs: typeof toolResponse.duration_ms === "number" ? toolResponse.duration_ms : undefined,
    runId,
    sessionId,
    harness,
    worktreePath: asNonEmptyString(toolInput.workdir) ?? asNonEmptyString(toolInput.cwd) ?? worktreeRoot,
    rawSourceRef: callId ? `${rawSourceRef}:${callId}` : rawSourceRef,
  })
}

export function extractTier2CommandEvents(
  harness: Tier2ReceiptHarness,
  payload: unknown,
  options: AdapterNormalizeOptions,
): readonly ObservedCommandEvent[] {
  const rawList = Array.isArray(payload)
    ? payload
    : isPlainRecord(payload) && Array.isArray(payload.events)
      ? payload.events
      : isPlainRecord(payload) && Array.isArray(payload.frames)
        ? payload.frames
        : [payload]
  if (rawList.length === 0) return []

  const baseNow = options.nowMs ?? Date.now()
  const events: ObservedCommandEvent[] = []

  if (harness === "claude") {
    for (let idx = 0; idx < rawList.length; idx += 1) {
      const raw = rawList[idx]
      if (!isPlainRecord(raw)) continue
      assertExternalPayloadAllowed(raw, { opaqueKeys: OPAQUE_HOOK_METADATA_KEYS, keyPath: `claude.events[${idx}]` })
      const eventName = asNonEmptyString(raw.hook_event_name) ?? "PostToolUse"
      const sessionId = asNonEmptyString(raw.session_id) ?? "claude_default"
      const worktreeRoot = asNonEmptyString(raw.cwd) ?? options.projectRoot
      const ts = parseTimestampMs(raw.timestamp ?? raw.created_at, baseNow + idx)

      if (eventName === "PostToolBatch") {
        const batch = Array.isArray(raw.batch) ? raw.batch.filter(isPlainRecord) : []
        for (let bi = 0; bi < batch.length; bi += 1) {
          const entry = batch[bi]!
          const toolName = asNonEmptyString(entry.tool_name) ?? ""
          const callId = asNonEmptyString(entry.tool_use_id)
          const toolInput = isPlainRecord(entry.tool_input) ? entry.tool_input : {}
          const toolResponse = isPlainRecord(entry.tool_response) ? entry.tool_response : {}
          const pending = callId ? consumePendingCommandStart(`claude:${sessionId}\0${callId}`, baseNow) : null
          const startedAt = parseTimestampMs(entry.started_at ?? entry.startedAtMs ?? pending?.startedAt, ts + bi)
          const completedAt = parseTimestampMs(entry.completed_at ?? entry.completedAtMs, Math.max(startedAt, ts + bi))
          const ev = extractClaudeToolCommandEvent(
            sessionId,
            "claude_code",
            pending?.workdir ?? worktreeRoot,
            callId,
            toolName,
            toolInput,
            toolResponse,
            asNonEmptyString(entry.status),
            startedAt,
            completedAt,
            "hook:claude:PostToolBatch",
          )
          if (ev) events.push(ev)
        }
        continue
      }

      if (eventName === "PreToolUse") {
        const toolName = (asNonEmptyString(raw.tool_name) ?? "").toLowerCase()
        const callId = asNonEmptyString(raw.tool_use_id)
        if (callId && SHELL_TOOL_NAMES.has(toolName)) {
          const toolInput = isPlainRecord(raw.tool_input) ? raw.tool_input : {}
          const command = asNonEmptyString(toolInput.command) ?? asNonEmptyString(toolInput.cmd)
          if (!command || isRecognizedVerificationCommand(command)) {
            rememberPendingCommandStart(
              `claude:${sessionId}\0${callId}`,
              ts,
              asNonEmptyString(toolInput.workdir) ?? asNonEmptyString(toolInput.cwd) ?? worktreeRoot,
              baseNow,
            )
          }
        }
        continue
      }

      if (eventName === "PostToolUse") {
        const toolName = asNonEmptyString(raw.tool_name) ?? ""
        const callId = asNonEmptyString(raw.tool_use_id)
        const toolInput = isPlainRecord(raw.tool_input) ? raw.tool_input : {}
        const toolResponse = isPlainRecord(raw.tool_response) ? raw.tool_response : {}
        const pending = callId ? consumePendingCommandStart(`claude:${sessionId}\0${callId}`, baseNow) : null
        const startedAt = parseTimestampMs(raw.started_at ?? raw.startedAtMs ?? pending?.startedAt, ts)
        const completedAt = parseTimestampMs(raw.completed_at ?? raw.completedAtMs, Math.max(startedAt, ts))
        const ev = extractClaudeToolCommandEvent(
          sessionId,
          "claude_code",
          pending?.workdir ?? worktreeRoot,
          callId,
          toolName,
          toolInput,
          toolResponse,
          asNonEmptyString(raw.status),
          startedAt,
          completedAt,
          "hook:claude:PostToolUse",
        )
        if (ev) events.push(ev)
      }
    }
    return events
  }

  if (harness === "cursor") {
    for (let idx = 0; idx < rawList.length; idx += 1) {
      const raw = rawList[idx]
      if (!isPlainRecord(raw)) continue
      assertExternalPayloadAllowed(raw, { opaqueKeys: OPAQUE_HOOK_METADATA_KEYS, keyPath: `cursor.events[${idx}]` })
      const eventName = asNonEmptyString(raw.hook_event_name)
      if (eventName !== "afterShellExecution") continue

      const sessionId = asNonEmptyString(raw.conversation_id) ?? asNonEmptyString(raw.session_id) ?? "cursor_default"
      const command = asNonEmptyString(raw.command)
      if (!command || !isRecognizedVerificationCommand(command)) continue

      const roots = Array.isArray(raw.workspace_roots) ? raw.workspace_roots : []
      const worktreeRoot = asNonEmptyString(roots[0]) ?? asNonEmptyString(raw.cwd) ?? options.projectRoot
      const ts = parseTimestampMs(raw.timestamp ?? raw.created_at, baseNow + idx)
      const durationMs = typeof raw.duration_ms === "number" && Number.isFinite(raw.duration_ms) ? Math.max(0, Math.trunc(raw.duration_ms)) : 0
      const startedAt = Math.max(0, ts - durationMs)
      const exitVal =
        typeof raw.exit_code === "number" ? raw.exit_code : typeof raw.exitCode === "number" ? raw.exitCode : null
      const output = asNonEmptyString(raw.output) ?? asNonEmptyString(raw.stdout) ?? ""
      const errorText = asNonEmptyString(raw.stderr) ?? asNonEmptyString(raw.error)
      const { outcome, exitCode } = resolveCommandOutcome({
        exitCode: exitVal,
        status: asNonEmptyString(raw.status),
        outputText: output,
        errorText,
        timedOut: raw.timedOut === true || raw.timeout === true,
        cancelled: raw.cancelled === true || raw.canceled === true,
      })

      events.push(
        buildObservedCommandEvent({
          command,
          captureTiming: "synchronous",
          outcome,
          exitCode,
          outputText: output,
          errorText,
          startedAt,
          completedAt: ts,
          durationMs,
          runId: deriveRunId("cursor", `cursor:${sessionId}`),
          sessionId,
          harness: "cursor",
          worktreePath: worktreeRoot,
          rawSourceRef: `hook:cursor:afterShellExecution:${asNonEmptyString(raw.generation_id) ?? idx}`,
        }),
      )
    }
    return events
  }

  // Codex app-server item/started + item/completed correlation (supports same-batch and cross-POST)
  for (let idx = 0; idx < rawList.length; idx += 1) {
    const raw = rawList[idx]
    if (!isPlainRecord(raw)) continue
    assertExternalPayloadAllowed(raw, { opaqueKeys: OPAQUE_HOOK_METADATA_KEYS, keyPath: `codex.frames[${idx}]` })
    const params = isPlainRecord(raw.params) ? raw.params : {}
    const itemObj = isPlainRecord(params.item) ? params.item : {}
    const method = asNonEmptyString(raw.method) ?? asNonEmptyString(raw.hook_event_name) ?? ""
    const itemType = (asNonEmptyString(itemObj.type) ?? "").toLowerCase()
    const itemId = asNonEmptyString(itemObj.id)
    if (itemType !== "commandexecution") continue

    const threadObj = isPlainRecord(params.thread) ? params.thread : {}
    const sessionId =
      asNonEmptyString(threadObj.id) ??
      asNonEmptyString(params.threadId) ??
      asNonEmptyString(params.thread_id) ??
      asNonEmptyString(params["thread-id"]) ??
      asNonEmptyString(raw.threadId) ??
      asNonEmptyString(raw.thread_id) ??
      asNonEmptyString(raw["thread-id"]) ??
      asNonEmptyString(raw.session_id) ??
      "codex_default"
    const pendingKey = itemId ? `codex:${sessionId}\0${itemId}` : null

    if (method === "item/started" && pendingKey) {
      const startCommand = asNonEmptyString(itemObj.command)
      if (startCommand && !isRecognizedVerificationCommand(startCommand)) continue
      const startMs = parseTimestampMs(params.startedAtMs ?? raw.timestamp, baseNow + idx)
      const cwd = asNonEmptyString(itemObj.cwd) ?? asNonEmptyString(params.cwd)
      rememberPendingCommandStart(pendingKey, startMs, cwd, baseNow)
      continue
    }

    if (method === "item/completed") {
      const pending = pendingKey ? consumePendingCommandStart(pendingKey, baseNow) : null
      const command = asNonEmptyString(itemObj.command)
      if (!command || !isRecognizedVerificationCommand(command)) continue
      const completedAt = parseTimestampMs(params.completedAtMs ?? raw.timestamp, baseNow + idx)
      const startedAt = pending?.startedAt ?? parseTimestampMs(params.startedAtMs, completedAt)
      const worktreeRoot =
        asNonEmptyString(itemObj.cwd) ??
        pending?.workdir ??
        asNonEmptyString(params.cwd) ??
        options.projectRoot
      const exitVal =
        typeof itemObj.exitCode === "number"
          ? itemObj.exitCode
          : typeof itemObj.exit_code === "number"
            ? itemObj.exit_code
            : null
      const output = asNonEmptyString(itemObj.aggregatedOutput) ?? asNonEmptyString(itemObj.output) ?? ""
      const errorText = asNonEmptyString(itemObj.error) ?? asNonEmptyString(itemObj.stderr)
      const { outcome, exitCode } = resolveCommandOutcome({
        exitCode: exitVal,
        status: asNonEmptyString(itemObj.status),
        outputText: output,
        errorText,
      })

      events.push(
        buildObservedCommandEvent({
          command,
          captureTiming: "synchronous",
          outcome,
          exitCode,
          outputText: output,
          errorText,
          startedAt,
          completedAt,
          runId: deriveRunId("codex", `codex:${sessionId}`),
          sessionId,
          harness: "codex",
          worktreePath: worktreeRoot,
          rawSourceRef: `codex:item/completed:${itemId ?? idx}`,
        }),
      )
    }
  }
  return events
}

export function extractAcpCommandEvents(
  rawFrames: readonly AcpWireFrame[] | AcpWireFrame,
  options: AdapterNormalizeOptions & { readonly clientResolvedHarnessId: RegistryHarnessId },
): readonly ObservedCommandEvent[] {
  const harnessId = parseRegistryHarnessId(options.clientResolvedHarnessId)
  const frames = Array.isArray(rawFrames) ? rawFrames : [rawFrames]
  const baseNow = options.nowMs ?? Date.now()

  const callInfoById = new Map<string, { readonly command: string; readonly workdir: string | null; readonly startedAt: number }>()
  const events: ObservedCommandEvent[] = []

  for (let i = 0; i < frames.length; i += 1) {
    const frame = frames[i]!
    assertExternalPayloadAllowed(frame, { keyPath: `acp.frames[${i}]` })
    const canonical = normalizeAcpFrame(frame, { clientResolvedHarnessId: harnessId })
    for (const ev of canonical) {
      const ts = parseTimestampMs(ev.timestamp, baseNow + i)
      const key = `${ev.sessionId}\0${"toolCallId" in ev ? ev.toolCallId : ""}`
      if (ev.kind === "tool_call" && ev.command) {
        callInfoById.set(key, {
          command: ev.command,
          workdir: ev.workdir ?? options.projectRoot,
          startedAt: ts,
        })
      } else if (ev.kind === "tool_result") {
        const callInfo = callInfoById.get(key)
        const command = ev.command ?? callInfo?.command
        if (!command || !isRecognizedVerificationCommand(command)) continue
        const startedAt = callInfo?.startedAt ?? ts
        const { outcome, exitCode } = resolveCommandOutcome({
          exitCode: ev.exitCode,
          status: ev.status,
          outputText: ev.output,
          errorText: ev.errorMessage,
        })
        events.push(
          buildObservedCommandEvent({
            command,
            captureTiming: "synchronous",
            outcome,
            exitCode,
            outputText: ev.output,
            errorText: ev.errorMessage,
            startedAt,
            completedAt: ts,
            runId: deriveRunId(harnessId, `acp:${harnessId}:${ev.sessionId}`),
            sessionId: ev.sessionId,
            harness: harnessId,
            worktreePath: ev.workdir ?? callInfo?.workdir ?? options.projectRoot,
            rawSourceRef: `acp://${harnessId}/${ev.sessionId}#tool=${ev.toolCallId}`,
          }),
        )
      }
    }
  }

  return events
}
