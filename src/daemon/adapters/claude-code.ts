import { sha256Hex } from "../../archive/primitives.ts"
import {
  OPAQUE_HOOK_METADATA_KEYS,
  asNonEmptyString,
  assertNoForbiddenPrivateStorePath,
  assertNoForbiddenPrivateStorePayload,
  assertNoRpcError,
  buildFailedHandoffResult,
  buildLiveDispatchedHandoffResult,
  buildRefusedHandoffResult,
  buildStagedHandoffResult,
  excerptText,
  isPlainRecord,
  mapEditOp,
  normalizeAdapterPath,
  parseTimestampMs,
  stableShortHash,
  validateHandoffPacketForTier2,
  type CanonicalEditAttribution,
  type CanonicalTrajectoryBatch,
  type CanonicalTrajectoryItem,
  type CanonicalTrajectorySession,
  type CanonicalTrajectoryTurn,
  type Tier2LiveHandoffInput,
  type Tier2LiveHandoffResult,
  type TrajectoryAdapter,
  type TrajectoryAdapterNormalizeOptions,
  type TrajectorySessionStatus,
} from "./index.ts"

export interface ClaudeLiveHandoffTransport {
  createSession?(input: { readonly cwd: string; readonly title?: string }): Promise<{ readonly sessionId: string }>
  sendPrompt?(input: {
    readonly sessionId: string
    readonly prompt: string
    readonly freshNativeTrajectory: true
  }): Promise<{ readonly messageId?: string; readonly dispatchId?: string }>
  request?(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>>
}

const CLAUDE_EDIT_TOOLS = new Set(["edit", "multiedit", "write", "notebookedit", "patch"])

export function assertClaudeSourceAllowed(sourcePath: string): void {
  assertNoForbiddenPrivateStorePath(sourcePath, "claudeSourcePath")
}

function summarizeToolEvent(
  eventName: string,
  toolName: string,
  targetPath: string | null,
  toolInput: Record<string, unknown>,
  toolResponse: Record<string, unknown>,
): string {
  const cmd = asNonEmptyString(toolInput.command)
  if (cmd) {
    const exitCode = typeof toolResponse.exit_code === "number" ? toolResponse.exit_code : null
    const stdout = asNonEmptyString(toolResponse.stdout)
    const suffix = [exitCode !== null ? `exit ${exitCode}` : null, stdout ? excerptText(stdout, 80) : null]
      .filter(Boolean)
      .join(" — ")
    return suffix ? `${eventName}: ${toolName} \`${excerptText(cmd, 80)}\` (${suffix})` : `${eventName}: ${toolName} \`${excerptText(cmd, 80)}\``
  }
  if (targetPath) return `${eventName}: ${toolName} (${targetPath})`
  return `${eventName}: ${toolName}`
}

function buildClaudeEditAttribution(params: {
  readonly sessionId: string
  readonly turnUri: string
  readonly turnIndex: number
  readonly callId: string | null
  readonly toolName: string
  readonly relPath: string
  readonly toolInput: Record<string, unknown>
  readonly toolResponse: Record<string, unknown>
  readonly createdAt: number
}): CanonicalEditAttribution {
  const oldStr = typeof params.toolInput.old_string === "string" ? params.toolInput.old_string : null
  const newStr =
    typeof params.toolInput.new_string === "string"
      ? params.toolInput.new_string
      : typeof params.toolInput.content === "string"
        ? params.toolInput.content
        : null
  const hasPatch = Array.isArray(params.toolResponse.structuredPatch) && params.toolResponse.structuredPatch.length > 0
  const op = params.toolName.toLowerCase() === "write" ? "add" : "modify"
  const key = `${params.sessionId}|${params.callId ?? "nocall"}|${params.relPath}|${op}`
  return {
    attributionId: `attr:claude_code:${stableShortHash(key)}`,
    sessionId: params.sessionId,
    turnUri: params.turnUri,
    turnIndex: params.turnIndex,
    callId: params.callId,
    relPath: params.relPath,
    op,
    beforeSha256: oldStr !== null ? sha256Hex(oldStr) : null,
    afterSha256: newStr !== null ? sha256Hex(newStr) : null,
    diskSha256: null,
    attributionKind: "agent",
    proofRule: hasPatch ? "git_patch" : "ledger",
    createdAt: params.createdAt,
  }
}

export function normalizeClaudeHookEvents(
  rawEvents: readonly Record<string, unknown>[] | Record<string, unknown>,
  options: TrajectoryAdapterNormalizeOptions,
): CanonicalTrajectoryBatch {
  const events = Array.isArray(rawEvents) ? rawEvents : [rawEvents]
  const baseNow = options.nowMs ?? Date.now()
  const sessions = new Map<string, CanonicalTrajectorySession>()
  const turns = new Map<string, CanonicalTrajectoryTurn>()
  const turnIdxBySession = new Map<string, number>()
  const ordByTurn = new Map<string, number>()
  const items: CanonicalTrajectoryItem[] = []
  const editAttributions: CanonicalEditAttribution[] = []

  const ensureSession = (
    sessionId: string,
    worktreeRoot: string,
    status: TrajectorySessionStatus,
    ts: number,
    modelRef: string | null,
    parentSessionId?: string | null,
  ): void => {
    const prev = sessions.get(sessionId)
    sessions.set(sessionId, {
      sessionUri: `hm://trajectory/claude_code/${sessionId}`,
      sessionId,
      rootSessionId: parentSessionId ?? prev?.rootSessionId ?? sessionId,
      parentSessionId: parentSessionId ?? prev?.parentSessionId ?? null,
      depth: parentSessionId ? 1 : (prev?.depth ?? 0),
      harness: "claude_code",
      driver: "claude_hooks",
      nativeSessionRef: sessionId,
      nativeParentRef: parentSessionId ?? prev?.nativeParentRef ?? null,
      projectRoot: options.projectRoot,
      worktreeRoot,
      modelRef: modelRef ?? prev?.modelRef ?? null,
      status,
      createdAt: prev ? Math.min(prev.createdAt, ts) : ts,
      updatedAt: prev ? Math.max(prev.updatedAt, ts) : ts,
    })
  }

  const ensureTurn = (
    sessionId: string,
    nativeTurnId: string | null,
    ts: number,
    stopReason?: string | null,
    endedAt?: number | null,
  ): CanonicalTrajectoryTurn => {
    const turnKey = nativeTurnId ?? "default"
    const turnUri = `hm://trajectory/claude_code/${sessionId}/turn/${turnKey}`
    const existing = turns.get(turnUri)
    if (existing) {
      const updated: CanonicalTrajectoryTurn = {
        ...existing,
        stopReason: stopReason ?? existing.stopReason ?? null,
        startedAt: Math.min(existing.startedAt, ts),
        endedAt: endedAt ?? existing.endedAt ?? null,
      }
      turns.set(turnUri, updated)
      return updated
    }
    const nextIdx = turnIdxBySession.get(sessionId) ?? 0
    turnIdxBySession.set(sessionId, nextIdx + 1)
    const created: CanonicalTrajectoryTurn = {
      turnUri,
      sessionId,
      turnIndex: nextIdx,
      nativeTurnId,
      stopReason: stopReason ?? null,
      startedAt: ts,
      endedAt: endedAt ?? null,
    }
    turns.set(turnUri, created)
    return created
  }

  const nextOrdinal = (turnUri: string): number => {
    const next = (ordByTurn.get(turnUri) ?? 0) + 1
    ordByTurn.set(turnUri, next)
    return next
  }

  for (let idx = 0; idx < events.length; idx += 1) {
    const raw = events[idx]
    if (!isPlainRecord(raw)) continue
    // Explicitly ignore opaque transcript_path / agent_transcript_path without reading disk; reject any other private store path.
    assertNoForbiddenPrivateStorePayload(raw, { opaqueKeys: OPAQUE_HOOK_METADATA_KEYS, keyPath: `claude.events[${idx}]` })

    const ts = parseTimestampMs(raw.timestamp ?? raw.created_at, baseNow + idx)
    const eventName = asNonEmptyString(raw.hook_event_name) ?? "PostToolUse"
    const sessionId = asNonEmptyString(raw.session_id) ?? "claude_default"
    const worktreeRoot = asNonEmptyString(raw.cwd) ?? options.projectRoot
    const modelRef = asNonEmptyString(raw.model)
    const nativeTurnId = asNonEmptyString(raw.turn_id)
    const payloadSha = sha256Hex(JSON.stringify(raw))

    if (eventName === "SessionStart") {
      ensureSession(sessionId, worktreeRoot, "running", ts, modelRef)
      const turn = ensureTurn(sessionId, nativeTurnId, ts)
      items.push({
        itemUri: `hm://trajectory/claude_code/${sessionId}/item/session_start:${nativeTurnId ?? "0"}`,
        sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, ordinal: nextOrdinal(turn.turnUri),
        itemKind: "user", callId: null, toolName: "SessionStart", status: "completed",
        targetPath: null, summary: `SessionStart (${worktreeRoot})`, payloadBlobSha: payloadSha,
        rawSourceRef: "hook:claude:SessionStart", createdAt: ts,
      })
      continue
    }

    if (eventName === "Stop" || eventName === "SubagentStop") {
      const stopReason = asNonEmptyString(raw.stop_reason) ?? "completed"
      const isSubagent = eventName === "SubagentStop"
      const subId = isSubagent ? asNonEmptyString(raw.subagent_id) ?? asNonEmptyString(raw.agent_id) : null
      ensureSession(sessionId, worktreeRoot, "idle", ts, modelRef)
      if (isSubagent && subId && subId !== "main" && subId !== sessionId) {
        ensureSession(subId, worktreeRoot, "completed", ts, modelRef, sessionId)
      }
      const turn = ensureTurn(sessionId, nativeTurnId, ts, stopReason, ts)
      items.push({
        itemUri: `hm://trajectory/claude_code/${sessionId}/item/${eventName.toLowerCase()}:${nativeTurnId ?? stableShortHash(payloadSha)}`,
        sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, ordinal: nextOrdinal(turn.turnUri),
        itemKind: isSubagent ? "subagent_spawn" : "assistant", callId: subId, toolName: eventName, status: "completed",
        targetPath: null,
        summary: isSubagent ? `SubagentStop (${subId ?? "subagent"}): ${stopReason}` : `Stop (${stopReason})`,
        payloadBlobSha: payloadSha, rawSourceRef: `hook:claude:${eventName}`, createdAt: ts,
      })
      continue
    }

    if (eventName === "FileChanged") {
      ensureSession(sessionId, worktreeRoot, "running", ts, modelRef)
      const turn = ensureTurn(sessionId, nativeTurnId, ts)
      const relPath = normalizeAdapterPath(asNonEmptyString(raw.file_path), worktreeRoot, options.projectRoot)
      const changeType = asNonEmptyString(raw.change_type) ?? "modified"
      const op = mapEditOp(changeType)
      const fileSha = asNonEmptyString(raw.sha256)
      const stableKey = `${relPath ?? "unknown"}:${fileSha ?? stableShortHash(payloadSha)}`
      items.push({
        itemUri: `hm://trajectory/claude_code/${sessionId}/item/file_changed:${stableShortHash(stableKey)}`,
        sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, ordinal: nextOrdinal(turn.turnUri),
        itemKind: "diff", callId: nativeTurnId, toolName: "FileChanged", status: "completed",
        targetPath: relPath, summary: `FileChanged (${changeType}): ${relPath ?? "workspace file"}`,
        payloadBlobSha: fileSha ?? payloadSha, rawSourceRef: "hook:claude:FileChanged", createdAt: ts,
      })
      if (relPath) {
        editAttributions.push({
          attributionId: `attr:claude_code:fc:${stableShortHash(`${sessionId}|${relPath}|${op}|${fileSha ?? ""}`)}`,
          sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, callId: nativeTurnId,
          relPath, op, beforeSha256: null, afterSha256: fileSha, diskSha256: fileSha,
          attributionKind: "agent", proofRule: "ledger", createdAt: ts,
        })
      }
      continue
    }

    if (eventName === "PostToolBatch") {
      ensureSession(sessionId, worktreeRoot, "running", ts, modelRef)
      const turn = ensureTurn(sessionId, nativeTurnId, ts)
      const batch = Array.isArray(raw.batch) ? raw.batch.filter(isPlainRecord) : []
      if (batch.length === 0) {
        items.push({
          itemUri: `hm://trajectory/claude_code/${sessionId}/item/batch:${nativeTurnId ?? stableShortHash(payloadSha)}`,
          sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, ordinal: nextOrdinal(turn.turnUri),
          itemKind: "tool_call", callId: nativeTurnId, toolName: "PostToolBatch", status: "completed",
          targetPath: null, summary: "PostToolBatch (0 tool items)", payloadBlobSha: payloadSha,
          rawSourceRef: "hook:claude:PostToolBatch", createdAt: ts,
        })
        continue
      }
      for (let bi = 0; bi < batch.length; bi += 1) {
        const entry = batch[bi]!
        const toolName = asNonEmptyString(entry.tool_name) ?? "tool"
        const callId = asNonEmptyString(entry.tool_use_id) ?? `${nativeTurnId ?? "batch"}_${bi}`
        const toolInput = isPlainRecord(entry.tool_input) ? entry.tool_input : {}
        const toolResponse = isPlainRecord(entry.tool_response) ? entry.tool_response : {}
        const relPath = normalizeAdapterPath(
          asNonEmptyString(toolInput.file_path) ?? asNonEmptyString(toolInput.path),
          worktreeRoot,
          options.projectRoot,
        )
        const status = asNonEmptyString(entry.status) ?? (toolResponse.success === false ? "failed" : "completed")
        items.push({
          itemUri: `hm://trajectory/claude_code/${sessionId}/item/${callId}`,
          sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, ordinal: nextOrdinal(turn.turnUri),
          itemKind: "tool_call", callId, toolName, status, targetPath: relPath,
          summary: summarizeToolEvent("PostToolBatch", toolName, relPath, toolInput, toolResponse),
          payloadBlobSha: sha256Hex(JSON.stringify(entry)), rawSourceRef: "hook:claude:PostToolBatch", createdAt: ts + bi,
        })
        if (relPath && CLAUDE_EDIT_TOOLS.has(toolName.toLowerCase())) {
          editAttributions.push(
            buildClaudeEditAttribution({
              sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, callId, toolName, relPath,
              toolInput, toolResponse, createdAt: ts + bi,
            }),
          )
        }
      }
      continue
    }

    // Default / PostToolUse
    ensureSession(sessionId, worktreeRoot, "running", ts, modelRef)
    const turn = ensureTurn(sessionId, nativeTurnId, ts)
    const toolName = asNonEmptyString(raw.tool_name) ?? eventName
    const toolInput = isPlainRecord(raw.tool_input) ? raw.tool_input : {}
    const toolResponse = isPlainRecord(raw.tool_response) ? raw.tool_response : {}
    const callId = asNonEmptyString(raw.tool_use_id) ?? nativeTurnId
    const relPath = normalizeAdapterPath(
      asNonEmptyString(raw.file_path) ?? asNonEmptyString(toolInput.file_path) ?? asNonEmptyString(toolResponse.filePath),
      worktreeRoot,
      options.projectRoot,
    )
    const status = toolResponse.success === false ? "failed" : (asNonEmptyString(raw.status) ?? "completed")
    const itemId = callId ?? stableShortHash(`${eventName}:${toolName}:${payloadSha}`)
    items.push({
      itemUri: `hm://trajectory/claude_code/${sessionId}/item/${itemId}`,
      sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, ordinal: nextOrdinal(turn.turnUri),
      itemKind: "tool_call", callId, toolName, status, targetPath: relPath,
      summary: summarizeToolEvent(eventName, toolName, relPath, toolInput, toolResponse),
      payloadBlobSha: payloadSha, rawSourceRef: `hook:claude:${eventName}`, createdAt: ts,
    })
    if (relPath && CLAUDE_EDIT_TOOLS.has(toolName.toLowerCase())) {
      editAttributions.push(
        buildClaudeEditAttribution({
          sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, callId, toolName, relPath,
          toolInput, toolResponse, createdAt: ts,
        }),
      )
    }
  }

  return { sessions: [...sessions.values()], turns: [...turns.values()], items, editAttributions }
}

export async function dispatchClaudeLiveHandoff(
  input: Tier2LiveHandoffInput<ClaudeLiveHandoffTransport>,
): Promise<Tier2LiveHandoffResult> {
  const checked = validateHandoffPacketForTier2(input.packet, input)
  if (!checked.ok) return buildRefusedHandoffResult("claude_code", checked)

  const transport = input.transport
  if (!transport) return buildStagedHandoffResult("claude_code", "claude-sdk/acp", checked.markdown, checked.tokenEstimate)

  try {
    if (transport.createSession && transport.sendPrompt) {
      const created = await transport.createSession({
        cwd: input.worktreeRoot,
        title: input.title ?? `Handoff: ${input.packet.goal.slice(0, 64)}`,
      })
      assertNoRpcError(created, "Claude SDK createSession")
      const nativeSessionId = asNonEmptyString(created.sessionId)
      if (!nativeSessionId) throw new Error("Claude SDK transport returned empty sessionId")
      const sent = await transport.sendPrompt({
        sessionId: nativeSessionId,
        prompt: checked.markdown,
        freshNativeTrajectory: true,
      })
      assertNoRpcError(sent, "Claude SDK sendPrompt")
      const dispatchId = asNonEmptyString(sent.messageId) ?? asNonEmptyString(sent.dispatchId) ?? `claude:${nativeSessionId}`
      return buildLiveDispatchedHandoffResult({
        harnessId: "claude_code", protocol: "claude-sdk", nativeSessionId, dispatchId,
        markdown: checked.markdown, tokenEstimate: checked.tokenEstimate,
      })
    }
    if (transport.request) {
      const created = await transport.request("session/new", { cwd: input.worktreeRoot })
      assertNoRpcError(created, "claude-acp session/new")
      const nativeSessionId = asNonEmptyString(created.sessionId)
      if (!nativeSessionId) throw new Error("claude-acp transport returned empty sessionId")
      const wireRequest = {
        method: "session/prompt",
        params: { sessionId: nativeSessionId, prompt: [{ type: "text", text: checked.markdown }] },
      }
      const promptRes = await transport.request(wireRequest.method, wireRequest.params)
      assertNoRpcError(promptRes, "claude-acp session/prompt")
      const dispatchId = asNonEmptyString(promptRes.stopReason) ?? asNonEmptyString(promptRes.messageId) ?? `claude-acp:${nativeSessionId}`
      return buildLiveDispatchedHandoffResult({
        harnessId: "claude_code", protocol: "claude-acp", nativeSessionId, dispatchId,
        markdown: checked.markdown, tokenEstimate: checked.tokenEstimate, wireRequest,
      })
    }
    return buildStagedHandoffResult("claude_code", "claude-sdk/acp", checked.markdown, checked.tokenEstimate)
  } catch (err) {
    return buildFailedHandoffResult("claude_code", err)
  }
}

export const claudeCodeAdapter: TrajectoryAdapter<Record<string, unknown>, ClaudeLiveHandoffTransport> = {
  harnessId: "claude_code",
  canonicalHarness: "claude_code",
  driver: "claude_hooks",
  tier: "tier2",
  supportsLiveHandoff: true,
  normalizeEvents: normalizeClaudeHookEvents,
  dispatchLiveHandoff: dispatchClaudeLiveHandoff,
}
