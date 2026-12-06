import { ValidationError } from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import type { AcpWireFrame, RegistryHarnessId } from "../../../packages/acp-contract/index.ts"
import {
  OPAQUE_HOOK_METADATA_KEYS,
  assertExternalPayloadAllowed,
  asNonEmptyString,
  excerptText,
  isPlainRecord,
  mapEditOp,
  normalizeObserverPath,
  parseTimestampMs,
  stableShortHash,
  type AdapterNormalizeOptions,
  type CanonicalTrajectoryBatch,
  type CanonicalTrajectoryTurn,
  type ObservedCommandEvent,
  type ObservedRunBundle,
} from "./adapter-shared.ts"
import { normalizeAcpFrame } from "./dialect-router.ts"
import type { DistilledTurnAnchor, ObservedTaskDispatch } from "./loop-synthesizer.ts"
import { resolveCommandOutcome } from "./passive-receipts.ts"
import { batchToObservedBundle, createBatchBuilder, normalizeAcpFramesToObservedBundle } from "./tier2-bundle.ts"
import { extractTier2CommandEvents } from "./tier2-receipts.ts"
import { extractTier2TurnsAndDispatches } from "./tier2-turns.ts"

export { normalizeAcpFramesToObservedBundle }

export type Tier2HookHarness = "claude" | "cursor" | "codex"

const CLAUDE_EDIT_TOOLS = new Set(["edit", "multiedit", "write", "notebookedit", "patch"])

function recordClaudeEdit(
  b: ReturnType<typeof createBatchBuilder>,
  sessionId: string,
  turn: CanonicalTrajectoryTurn,
  callId: string | null,
  toolName: string,
  relPath: string,
  toolInput: Record<string, unknown>,
  toolResponse: Record<string, unknown>,
  ts: number,
): void {
  const oldStr = typeof toolInput.old_string === "string" ? toolInput.old_string : null
  const newStr =
    typeof toolInput.new_string === "string"
      ? toolInput.new_string
      : typeof toolInput.content === "string"
        ? toolInput.content
        : null
  const op = toolName.toLowerCase() === "write" ? "add" : "modify"
  const hasPatch = Array.isArray(toolResponse.structuredPatch) && toolResponse.structuredPatch.length > 0
  b.editAttributions.push({
    attributionId: `attr:claude_code:${stableShortHash(`${sessionId}|${callId ?? "nocall"}|${relPath}|${op}`)}`,
    sessionId,
    turnUri: turn.turnUri,
    turnIndex: turn.turnIndex,
    callId,
    relPath,
    op,
    beforeSha256: oldStr !== null ? sha256Hex(oldStr) : null,
    afterSha256: newStr !== null ? sha256Hex(newStr) : null,
    diskSha256: null,
    attributionKind: "agent",
    proofRule: hasPatch ? "git_patch" : "ledger",
    createdAt: ts,
  })
}

export function normalizeClaudeHookEvents(
  rawEvents: readonly Record<string, unknown>[] | Record<string, unknown>,
  options: AdapterNormalizeOptions,
): CanonicalTrajectoryBatch {
  const events = Array.isArray(rawEvents) ? rawEvents : [rawEvents]
  const baseNow = options.nowMs ?? Date.now()
  const b = createBatchBuilder("claude_code", "claude_hooks", options.projectRoot)

  for (let idx = 0; idx < events.length; idx += 1) {
    const raw = events[idx]
    if (!isPlainRecord(raw)) continue
    assertExternalPayloadAllowed(raw, { opaqueKeys: OPAQUE_HOOK_METADATA_KEYS, keyPath: `claude.events[${idx}]` })

    const ts = parseTimestampMs(raw.timestamp ?? raw.created_at, baseNow + idx)
    const eventName = asNonEmptyString(raw.hook_event_name) ?? "PostToolUse"
    const sessionId = asNonEmptyString(raw.session_id) ?? "claude_default"
    const worktreeRoot = asNonEmptyString(raw.cwd) ?? options.projectRoot
    const modelRef = asNonEmptyString(raw.model)
    const nativeTurnId = asNonEmptyString(raw.turn_id)
    const payloadSha = sha256Hex(JSON.stringify(raw))

    if (eventName === "SessionStart") {
      b.ensureSession(sessionId, worktreeRoot, "running", ts, modelRef)
      const turn = b.ensureTurn(sessionId, nativeTurnId, ts)
      b.putItem({
        itemUri: `hm://trajectory/claude_code/${sessionId}/item/session_start:${nativeTurnId ?? "0"}`,
        sessionId,
        turnUri: turn.turnUri,
        turnIndex: turn.turnIndex,
        ordinal: b.nextOrdinal(turn.turnUri),
        itemKind: "user",
        callId: null,
        toolName: "SessionStart",
        status: "completed",
        targetPath: null,
        summary: `SessionStart (${worktreeRoot})`,
        payloadBlobSha: payloadSha,
        rawSourceRef: "hook:claude:SessionStart",
        createdAt: ts,
      })
      continue
    }

    if (eventName === "UserPromptSubmit") {
      b.ensureSession(sessionId, worktreeRoot, "running", ts, modelRef)
      const turn = b.ensureTurn(sessionId, nativeTurnId, ts)
      const prompt = asNonEmptyString(raw.prompt) ?? asNonEmptyString(raw.user_prompt) ?? asNonEmptyString(raw.message)
      b.putItem({
        itemUri: `hm://trajectory/claude_code/${sessionId}/item/user_prompt:${nativeTurnId ?? stableShortHash(payloadSha)}`,
        sessionId,
        turnUri: turn.turnUri,
        turnIndex: turn.turnIndex,
        ordinal: b.nextOrdinal(turn.turnUri),
        itemKind: "user",
        callId: null,
        toolName: "UserPromptSubmit",
        status: "completed",
        targetPath: null,
        summary: excerptText(prompt ?? "UserPromptSubmit", 160),
        payloadBlobSha: payloadSha,
        rawSourceRef: "hook:claude:UserPromptSubmit",
        createdAt: ts,
      })
      continue
    }

    if (eventName === "Stop" || eventName === "SubagentStop") {
      const stopReason = asNonEmptyString(raw.stop_reason) ?? "completed"
      const isSubagent = eventName === "SubagentStop"
      const subId = isSubagent ? (asNonEmptyString(raw.subagent_id) ?? asNonEmptyString(raw.agent_id)) : null
      b.ensureSession(sessionId, worktreeRoot, "idle", ts, modelRef)
      if (isSubagent && subId && subId !== "main" && subId !== sessionId) {
        b.ensureSession(subId, worktreeRoot, "completed", ts, modelRef, sessionId)
      }
      const turn = b.ensureTurn(sessionId, nativeTurnId, ts, stopReason, ts)
      b.putItem({
        itemUri: `hm://trajectory/claude_code/${sessionId}/item/${eventName.toLowerCase()}:${nativeTurnId ?? stableShortHash(payloadSha)}`,
        sessionId,
        turnUri: turn.turnUri,
        turnIndex: turn.turnIndex,
        ordinal: b.nextOrdinal(turn.turnUri),
        itemKind: isSubagent ? "subagent_spawn" : "assistant",
        callId: subId,
        toolName: eventName,
        status: "completed",
        targetPath: null,
        summary: isSubagent ? `SubagentStop (${subId ?? "subagent"}): ${stopReason}` : `Stop (${stopReason})`,
        payloadBlobSha: payloadSha,
        rawSourceRef: `hook:claude:${eventName}`,
        createdAt: ts,
      })
      continue
    }

    if (eventName === "FileChanged") {
      b.ensureSession(sessionId, worktreeRoot, "running", ts, modelRef)
      const turn = b.ensureTurn(sessionId, nativeTurnId, ts)
      const relPath = normalizeObserverPath(asNonEmptyString(raw.file_path), worktreeRoot, options.projectRoot)
      const changeType = asNonEmptyString(raw.change_type) ?? "modified"
      const fileSha = asNonEmptyString(raw.sha256)
      b.putItem({
        itemUri: `hm://trajectory/claude_code/${sessionId}/item/file_changed:${stableShortHash(`${relPath ?? "unknown"}:${fileSha ?? payloadSha}`)}`,
        sessionId,
        turnUri: turn.turnUri,
        turnIndex: turn.turnIndex,
        ordinal: b.nextOrdinal(turn.turnUri),
        itemKind: "diff",
        callId: nativeTurnId,
        toolName: "FileChanged",
        status: "completed",
        targetPath: relPath,
        summary: `FileChanged (${changeType}): ${relPath ?? "workspace file"}`,
        payloadBlobSha: fileSha ?? payloadSha,
        rawSourceRef: "hook:claude:FileChanged",
        createdAt: ts,
      })
      if (relPath) {
        const op = mapEditOp(changeType)
        b.editAttributions.push({
          attributionId: `attr:claude_code:fc:${stableShortHash(`${sessionId}|${relPath}|${op}|${fileSha ?? ""}`)}`,
          sessionId,
          turnUri: turn.turnUri,
          turnIndex: turn.turnIndex,
          callId: nativeTurnId,
          relPath,
          op,
          beforeSha256: null,
          afterSha256: fileSha,
          diskSha256: fileSha,
          attributionKind: "agent",
          proofRule: "ledger",
          createdAt: ts,
        })
      }
      continue
    }

    if (eventName === "PostToolBatch") {
      b.ensureSession(sessionId, worktreeRoot, "running", ts, modelRef)
      const turn = b.ensureTurn(sessionId, nativeTurnId, ts)
      const batch = Array.isArray(raw.batch) ? raw.batch.filter(isPlainRecord) : []
      for (let bi = 0; bi < batch.length; bi += 1) {
        const entry = batch[bi]!
        const toolName = asNonEmptyString(entry.tool_name) ?? "tool"
        const callId = asNonEmptyString(entry.tool_use_id) ?? `${nativeTurnId ?? "batch"}_${bi}`
        const toolInput = isPlainRecord(entry.tool_input) ? entry.tool_input : {}
        const toolResponse = isPlainRecord(entry.tool_response) ? entry.tool_response : {}
        const relPath = normalizeObserverPath(
          asNonEmptyString(toolInput.file_path) ?? asNonEmptyString(toolInput.path),
          worktreeRoot,
          options.projectRoot,
        )
        const status = asNonEmptyString(entry.status) ?? (toolResponse.success === false ? "failed" : "completed")
        b.putItem({
          itemUri: `hm://trajectory/claude_code/${sessionId}/item/${callId}`,
          sessionId,
          turnUri: turn.turnUri,
          turnIndex: turn.turnIndex,
          ordinal: b.nextOrdinal(turn.turnUri),
          itemKind: "tool_call",
          callId,
          toolName,
          status,
          targetPath: relPath,
          summary: `${eventName}: ${toolName}${relPath ? ` (${relPath})` : ""}`,
          payloadBlobSha: sha256Hex(JSON.stringify(entry)),
          rawSourceRef: "hook:claude:PostToolBatch",
          createdAt: ts + bi,
        })
        if (relPath && CLAUDE_EDIT_TOOLS.has(toolName.toLowerCase())) {
          recordClaudeEdit(b, sessionId, turn, callId, toolName, relPath, toolInput, toolResponse, ts + bi)
        }
      }
      continue
    }

    b.ensureSession(sessionId, worktreeRoot, "running", ts, modelRef)
    const turn = b.ensureTurn(sessionId, nativeTurnId, ts)
    const toolName = asNonEmptyString(raw.tool_name) ?? eventName
    const toolInput = isPlainRecord(raw.tool_input) ? raw.tool_input : {}
    const toolResponse = isPlainRecord(raw.tool_response) ? raw.tool_response : {}
    const callId = asNonEmptyString(raw.tool_use_id) ?? nativeTurnId
    const relPath = normalizeObserverPath(
      asNonEmptyString(raw.file_path) ?? asNonEmptyString(toolInput.file_path) ?? asNonEmptyString(toolResponse.filePath),
      worktreeRoot,
      options.projectRoot,
    )
    const status = toolResponse.success === false ? "failed" : (asNonEmptyString(raw.status) ?? "completed")
    b.putItem({
      itemUri: `hm://trajectory/claude_code/${sessionId}/item/${callId ?? stableShortHash(`${eventName}:${toolName}:${payloadSha}`)}`,
      sessionId,
      turnUri: turn.turnUri,
      turnIndex: turn.turnIndex,
      ordinal: b.nextOrdinal(turn.turnUri),
      itemKind: "tool_call",
      callId,
      toolName,
      status,
      targetPath: relPath,
      summary: `${eventName}: ${toolName}${relPath ? ` (${relPath})` : ""}`,
      payloadBlobSha: payloadSha,
      rawSourceRef: `hook:claude:${eventName}`,
      createdAt: ts,
    })
    if (relPath && CLAUDE_EDIT_TOOLS.has(toolName.toLowerCase())) {
      recordClaudeEdit(b, sessionId, turn, callId, toolName, relPath, toolInput, toolResponse, ts)
    }
  }

  return b.finish()
}

export function normalizeCursorHookEvents(
  rawEvents: readonly Record<string, unknown>[] | Record<string, unknown>,
  options: AdapterNormalizeOptions,
): CanonicalTrajectoryBatch {
  const events = Array.isArray(rawEvents) ? rawEvents : [rawEvents]
  const baseNow = options.nowMs ?? Date.now()
  const b = createBatchBuilder("cursor", "cursor_acp", options.projectRoot)

  for (let idx = 0; idx < events.length; idx += 1) {
    const raw = events[idx]
    if (!isPlainRecord(raw)) continue
    assertExternalPayloadAllowed(raw, { opaqueKeys: OPAQUE_HOOK_METADATA_KEYS, keyPath: `cursor.events[${idx}]` })

    const ts = parseTimestampMs(raw.timestamp ?? raw.created_at, baseNow + idx)
    if (typeof raw.frameKind === "string" && typeof raw.sessionId === "string") {
      const canonical = normalizeAcpFrame(raw as unknown as AcpWireFrame, {
        clientResolvedHarnessId: "cursor" as RegistryHarnessId,
      })
      for (const ev of canonical) {
        const worktreeRoot =
          ev.kind === "session_start" && ev.cwd ? ev.cwd : (b.sessions.get(ev.sessionId)?.worktreeRoot ?? options.projectRoot)
        b.ensureSession(
          ev.sessionId,
          worktreeRoot,
          ev.kind === "turn_complete" ? "idle" : ev.kind === "error" ? "error" : "running",
          ts,
        )
        const turn = b.ensureTurn(
          ev.sessionId,
          null,
          ts,
          ev.kind === "turn_complete" ? ev.stopReason : undefined,
          ev.kind === "turn_complete" ? ts : undefined,
        )
        if (ev.kind === "file_edit") {
          const relPath = normalizeObserverPath(ev.filePath, worktreeRoot, options.projectRoot) ?? ev.filePath
          b.editAttributions.push({
            attributionId: `attr:cursor:acp:${stableShortHash(`${ev.sessionId}|${ev.toolCallId}|${relPath}`)}`,
            sessionId: ev.sessionId,
            turnUri: turn.turnUri,
            turnIndex: turn.turnIndex,
            callId: ev.toolCallId,
            relPath,
            op: ev.oldText.length === 0 ? "add" : "modify",
            beforeSha256: ev.oldText.length > 0 ? sha256Hex(ev.oldText) : null,
            afterSha256: sha256Hex(ev.newText),
            diskSha256: null,
            attributionKind: "agent",
            proofRule: "git_patch",
            createdAt: ts,
          })
        }
      }
      continue
    }

    const eventName = asNonEmptyString(raw.hook_event_name) ?? "afterFileEdit"
    const sessionId = asNonEmptyString(raw.conversation_id) ?? asNonEmptyString(raw.session_id) ?? "cursor_default"
    const generationId = asNonEmptyString(raw.generation_id)
    const modelRef = asNonEmptyString(raw.model)
    const roots = Array.isArray(raw.workspace_roots) ? raw.workspace_roots : []
    const worktreeRoot = asNonEmptyString(roots[0]) ?? asNonEmptyString(raw.cwd) ?? options.projectRoot
    const payloadSha = sha256Hex(JSON.stringify(raw))

    if (eventName === "afterFileEdit") {
      b.ensureSession(sessionId, worktreeRoot, "running", ts, modelRef)
      const turn = b.ensureTurn(sessionId, generationId, ts)
      const relPath = normalizeObserverPath(asNonEmptyString(raw.file_path), worktreeRoot, options.projectRoot)
      const edits = Array.isArray(raw.edits) ? raw.edits.filter(isPlainRecord) : []
      const beforeConcat = edits.map((e) => (typeof e.old_string === "string" ? e.old_string : "")).join("\n")
      const afterConcat = edits.map((e) => (typeof e.new_string === "string" ? e.new_string : "")).join("\n")
      b.putItem({
        itemUri: `hm://trajectory/cursor/${sessionId}/item/edit:${generationId ?? "0"}:${stableShortHash(`${relPath ?? ""}|${afterConcat || payloadSha}`)}`,
        sessionId,
        turnUri: turn.turnUri,
        turnIndex: turn.turnIndex,
        ordinal: b.nextOrdinal(turn.turnUri),
        itemKind: "diff",
        callId: generationId,
        toolName: "afterFileEdit",
        status: "completed",
        targetPath: relPath,
        summary: `afterFileEdit: ${relPath ?? "workspace file"}`,
        payloadBlobSha: payloadSha,
        rawSourceRef: "hook:cursor:afterFileEdit",
        createdAt: ts,
      })
      if (relPath) {
        b.editAttributions.push({
          attributionId: `attr:cursor:${stableShortHash(`${sessionId}|${generationId ?? "0"}|${relPath}|${afterConcat}`)}`,
          sessionId,
          turnUri: turn.turnUri,
          turnIndex: turn.turnIndex,
          callId: generationId,
          relPath,
          op: "modify",
          beforeSha256: beforeConcat.length > 0 ? sha256Hex(beforeConcat) : null,
          afterSha256: afterConcat.length > 0 ? sha256Hex(afterConcat) : null,
          diskSha256: null,
          attributionKind: "agent",
          proofRule: "ledger",
          createdAt: ts,
        })
      }
      continue
    }

    if (eventName === "beforeSubmitPrompt") {
      b.ensureSession(sessionId, worktreeRoot, "running", ts, modelRef)
      const turn = b.ensureTurn(sessionId, generationId, ts)
      const prompt = asNonEmptyString(raw.prompt) ?? asNonEmptyString(raw.message)
      b.putItem({
        itemUri: `hm://trajectory/cursor/${sessionId}/item/prompt:${generationId ?? stableShortHash(payloadSha)}`,
        sessionId,
        turnUri: turn.turnUri,
        turnIndex: turn.turnIndex,
        ordinal: b.nextOrdinal(turn.turnUri),
        itemKind: "user",
        callId: generationId,
        toolName: "beforeSubmitPrompt",
        status: "completed",
        targetPath: null,
        summary: excerptText(prompt ?? "beforeSubmitPrompt", 160),
        payloadBlobSha: payloadSha,
        rawSourceRef: "hook:cursor:beforeSubmitPrompt",
        createdAt: ts,
      })
      continue
    }

    if (eventName === "afterShellExecution") {
      b.ensureSession(sessionId, worktreeRoot, "running", ts, modelRef)
      const turn = b.ensureTurn(sessionId, generationId, ts)
      const cmd = asNonEmptyString(raw.command) ?? "shell"
      const rawExit =
        typeof raw.exit_code === "number" ? raw.exit_code : typeof raw.exitCode === "number" ? raw.exitCode : null
      const output = asNonEmptyString(raw.output) ?? asNonEmptyString(raw.stdout) ?? ""
      const errText = asNonEmptyString(raw.stderr) ?? asNonEmptyString(raw.error)
      const resolved = resolveCommandOutcome({
        exitCode: rawExit,
        status: asNonEmptyString(raw.status),
        outputText: output,
        errorText: errText,
        timedOut: raw.timedOut === true || raw.timeout === true,
        cancelled: raw.cancelled === true || raw.canceled === true,
      })
      const exitCode = resolved.exitCode
      b.putItem({
        itemUri: `hm://trajectory/cursor/${sessionId}/item/shell:${generationId ?? "0"}:${stableShortHash(`${cmd}|${exitCode}`)}`,
        sessionId,
        turnUri: turn.turnUri,
        turnIndex: turn.turnIndex,
        ordinal: b.nextOrdinal(turn.turnUri),
        itemKind: "tool_call",
        callId: generationId,
        toolName: "shell",
        status: resolved.outcome === "pass" ? "completed" : "failed",
        targetPath: null,
        summary: `afterShellExecution: ${excerptText(cmd, 80)} (exit ${exitCode})`,
        payloadBlobSha: payloadSha,
        rawSourceRef: "hook:cursor:afterShellExecution",
        createdAt: ts,
      })
      continue
    }

    if (eventName === "subagentStop") {
      const subId = asNonEmptyString(raw.subagent_id) ?? asNonEmptyString(raw.task_id)
      b.ensureSession(sessionId, worktreeRoot, "running", ts, modelRef)
      if (subId && subId !== sessionId) {
        b.ensureSession(subId, worktreeRoot, "completed", ts, modelRef, sessionId)
      }
      const turn = b.ensureTurn(sessionId, generationId, ts)
      b.putItem({
        itemUri: `hm://trajectory/cursor/${sessionId}/item/subagent_stop:${subId ?? stableShortHash(payloadSha)}`,
        sessionId,
        turnUri: turn.turnUri,
        turnIndex: turn.turnIndex,
        ordinal: b.nextOrdinal(turn.turnUri),
        itemKind: "subagent_spawn",
        callId: subId,
        toolName: "subagentStop",
        status: asNonEmptyString(raw.status) ?? "completed",
        targetPath: null,
        summary: `subagentStop (${subId ?? "subagent"})`,
        payloadBlobSha: payloadSha,
        rawSourceRef: "hook:cursor:subagentStop",
        createdAt: ts,
      })
      continue
    }

    const stopStatus = asNonEmptyString(raw.status) ?? "completed"
    b.ensureSession(
      sessionId,
      worktreeRoot,
      stopStatus === "error" || stopStatus === "failed" ? "error" : "idle",
      ts,
      modelRef,
    )
    const turn = b.ensureTurn(sessionId, generationId, ts, stopStatus, ts)
    b.putItem({
      itemUri: `hm://trajectory/cursor/${sessionId}/item/${eventName}:${generationId ?? stableShortHash(payloadSha)}`,
      sessionId,
      turnUri: turn.turnUri,
      turnIndex: turn.turnIndex,
      ordinal: b.nextOrdinal(turn.turnUri),
      itemKind: eventName === "stop" ? "assistant" : "tool_call",
      callId: generationId,
      toolName: eventName,
      status: stopStatus,
      targetPath: normalizeObserverPath(asNonEmptyString(raw.file_path), worktreeRoot, options.projectRoot),
      summary: `${eventName}: ${stopStatus}`,
      payloadBlobSha: payloadSha,
      rawSourceRef: `hook:cursor:${eventName}`,
      createdAt: ts,
    })
  }

  return b.finish()
}

export function normalizeCodexHookEvents(
  rawEvents: readonly Record<string, unknown>[] | Record<string, unknown>,
  options: AdapterNormalizeOptions,
): CanonicalTrajectoryBatch {
  const frames = Array.isArray(rawEvents) ? rawEvents : [rawEvents]
  const baseNow = options.nowMs ?? Date.now()
  const b = createBatchBuilder("codex", "codex_app_server", options.projectRoot)

  for (let idx = 0; idx < frames.length; idx += 1) {
    const raw = frames[idx]
    if (!isPlainRecord(raw)) continue
    assertExternalPayloadAllowed(raw, { opaqueKeys: OPAQUE_HOOK_METADATA_KEYS, keyPath: `codex.frames[${idx}]` })

    const params = isPlainRecord(raw.params) ? raw.params : {}
    const threadObj = isPlainRecord(params.thread) ? params.thread : {}
    const itemObj = isPlainRecord(params.item) ? params.item : {}
    const method =
      asNonEmptyString(raw.method) ??
      asNonEmptyString(raw.hook_event_name) ??
      asNonEmptyString(raw.type) ??
      "item/completed"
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
    const turnId =
      asNonEmptyString(params.turnId) ??
      asNonEmptyString(params.turn_id) ??
      asNonEmptyString(params["turn-id"]) ??
      asNonEmptyString(raw.turnId) ??
      asNonEmptyString(raw.turn_id) ??
      asNonEmptyString(raw["turn-id"])
    const worktreeRoot =
      asNonEmptyString(threadObj.cwd) ??
      asNonEmptyString(itemObj.cwd) ??
      asNonEmptyString(params.cwd) ??
      asNonEmptyString(raw.cwd) ??
      b.sessions.get(sessionId)?.worktreeRoot ??
      options.projectRoot
    const ts = parseTimestampMs(
      params.completedAtMs ?? params.startedAtMs ?? threadObj.createdAt ?? raw.timestamp,
      baseNow + idx,
    )
    const payloadSha = sha256Hex(JSON.stringify(raw))

    if (method === "thread/started") {
      const statusType = isPlainRecord(threadObj.status) ? asNonEmptyString(threadObj.status.type) : null
      b.ensureSession(sessionId, worktreeRoot, statusType === "running" ? "running" : "idle", ts, asNonEmptyString(threadObj.model))
      const turn = b.ensureTurn(sessionId, turnId, ts)
      b.putItem({
        itemUri: `hm://trajectory/codex/${sessionId}/item/thread_started`,
        sessionId,
        turnUri: turn.turnUri,
        turnIndex: turn.turnIndex,
        ordinal: b.nextOrdinal(turn.turnUri),
        itemKind: "user",
        callId: null,
        toolName: "thread/started",
        status: statusType ?? "idle",
        targetPath: null,
        summary: `thread/started (${worktreeRoot})`,
        payloadBlobSha: payloadSha,
        rawSourceRef: "codex:thread/started",
        createdAt: ts,
      })
      continue
    }

    if (method === "turn/completed" || method === "agent-turn-complete") {
      const stopReason = asNonEmptyString(params.status) ?? asNonEmptyString(params.stopReason) ?? "completed"
      b.ensureSession(sessionId, worktreeRoot, stopReason === "failed" ? "error" : "idle", ts)
      const turn = b.ensureTurn(sessionId, turnId, ts, stopReason, ts)
      b.putItem({
        itemUri: `hm://trajectory/codex/${sessionId}/item/turn_completed:${turnId ?? "default"}`,
        sessionId,
        turnUri: turn.turnUri,
        turnIndex: turn.turnIndex,
        ordinal: b.nextOrdinal(turn.turnUri),
        itemKind: "assistant",
        callId: turnId,
        toolName: method,
        status: stopReason,
        targetPath: null,
        summary: `${method} (${stopReason})`,
        payloadBlobSha: payloadSha,
        rawSourceRef: `codex:${method}`,
        createdAt: ts,
      })
      continue
    }

    const itemType = asNonEmptyString(itemObj.type) ?? asNonEmptyString(raw.tool_name) ?? method
    const itemStatus = asNonEmptyString(itemObj.status) ?? (method === "item/started" ? "inProgress" : "completed")
    b.ensureSession(
      sessionId,
      worktreeRoot,
      itemStatus === "inProgress" || itemStatus === "running" ? "running" : itemStatus === "failed" ? "error" : "idle",
      ts,
      asNonEmptyString(raw.model),
    )
    const turn = b.ensureTurn(sessionId, turnId, ts)
    const callId = asNonEmptyString(itemObj.id) ?? asNonEmptyString(raw.call_id) ?? turnId
    const itemKey = callId ?? stableShortHash(`${method}:${itemType}:${payloadSha}`)
    const rawChanges = Array.isArray(itemObj.changes) ? itemObj.changes : []
    for (const ch of rawChanges) {
      if (!isPlainRecord(ch)) continue
      const relPath = normalizeObserverPath(
        asNonEmptyString(ch.path) ?? asNonEmptyString(ch.filePath),
        worktreeRoot,
        options.projectRoot,
      )
      if (!relPath) continue
      const op = mapEditOp(asNonEmptyString(ch.kind) ?? asNonEmptyString(ch.op))
      b.editAttributions.push({
        attributionId: `attr:codex:${stableShortHash(`${sessionId}|${callId ?? itemKey}|${relPath}|${op}`)}`,
        sessionId,
        turnUri: turn.turnUri,
        turnIndex: turn.turnIndex,
        callId,
        relPath,
        op,
        beforeSha256: null,
        afterSha256: asNonEmptyString(ch.sha256),
        diskSha256: null,
        attributionKind: "agent",
        proofRule: "git_patch",
        createdAt: ts,
      })
    }

    b.putItem({
      itemUri: `hm://trajectory/codex/${sessionId}/item/${itemKey}`,
      sessionId,
      turnUri: turn.turnUri,
      turnIndex: turn.turnIndex,
      ordinal: b.nextOrdinal(turn.turnUri),
      itemKind: itemType === "fileChange" ? "diff" : "tool_call",
      callId,
      toolName: itemType,
      status: itemStatus,
      targetPath: null,
      summary: `${method} (${itemType})`,
      payloadBlobSha: payloadSha,
      rawSourceRef: `codex:${method}`,
      createdAt: ts,
    })
  }

  return b.finish()
}

export function normalizeTier2HookPayload(
  harness: Tier2HookHarness,
  payload: unknown,
  options: AdapterNormalizeOptions,
): {
  readonly batch: CanonicalTrajectoryBatch
  readonly bundle: ObservedRunBundle & {
    readonly turnAnchors: readonly DistilledTurnAnchor[]
    readonly taskDispatches: readonly ObservedTaskDispatch[]
  }
  readonly commandEvents: readonly ObservedCommandEvent[]
  readonly turnAnchors: readonly DistilledTurnAnchor[]
  readonly taskDispatches: readonly ObservedTaskDispatch[]
} {
  if (harness !== "claude" && harness !== "cursor" && harness !== "codex") {
    throw new ValidationError(`Unsupported Tier-2 hook harness: ${String(harness)}`, "harness")
  }

  const rawList = Array.isArray(payload)
    ? payload
    : isPlainRecord(payload) && Array.isArray(payload.events)
      ? payload.events
      : isPlainRecord(payload) && Array.isArray(payload.frames)
        ? payload.frames
        : [payload]
  if (rawList.length === 0 || !rawList.every(isPlainRecord)) {
    throw new ValidationError(`Malformed ${harness} hook payload: expected object or non-empty event array`, "payload")
  }

  for (let i = 0; i < rawList.length; i += 1) {
    const rec = rawList[i]!
    assertExternalPayloadAllowed(rec, { opaqueKeys: OPAQUE_HOOK_METADATA_KEYS, keyPath: `${harness}.payload[${i}]` })
    const hasEventKind =
      asNonEmptyString(rec.hook_event_name) !== null ||
      asNonEmptyString(rec.method) !== null ||
      asNonEmptyString(rec.frameKind) !== null ||
      (harness === "codex" && asNonEmptyString(rec.type) !== null)
    const params = isPlainRecord(rec.params) ? rec.params : null
    const threadObj = params && isPlainRecord(params.thread) ? params.thread : null
    const hasSessionRef =
      asNonEmptyString(rec.session_id) !== null ||
      asNonEmptyString(rec.conversation_id) !== null ||
      asNonEmptyString(rec.sessionId) !== null ||
      asNonEmptyString(rec.threadId) !== null ||
      asNonEmptyString(rec.thread_id) !== null ||
      asNonEmptyString(rec["thread-id"]) !== null ||
      asNonEmptyString(params?.threadId) !== null ||
      asNonEmptyString(params?.thread_id) !== null ||
      asNonEmptyString(params?.["thread-id"]) !== null ||
      asNonEmptyString(threadObj?.id) !== null
    if (!hasEventKind || !hasSessionRef) {
      throw new ValidationError(
        `Malformed ${harness} hook event at index ${i}: requires event kind (hook_event_name/method/frameKind) and session/thread identifier`,
        "payload",
      )
    }
  }

  const batch =
    harness === "claude"
      ? normalizeClaudeHookEvents(rawList, options)
      : harness === "cursor"
        ? normalizeCursorHookEvents(rawList, options)
        : normalizeCodexHookEvents(rawList, options)

  const commandEvents = extractTier2CommandEvents(harness, rawList, options)
  const baseBundle = batchToObservedBundle(batch, options)
  const { turnAnchors, taskDispatches } = extractTier2TurnsAndDispatches(harness, rawList, baseBundle.runs, options)
  const bundle = { ...baseBundle, commandEvents, turnAnchors, taskDispatches }
  return { batch, bundle, commandEvents, turnAnchors, taskDispatches }
}
