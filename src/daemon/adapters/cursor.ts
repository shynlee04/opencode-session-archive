import type { AcpWireFrame, RegistryHarnessId } from "../../../packages/acp-contract/index.ts"
import { sha256Hex } from "../../archive/primitives.ts"
import { normalizeAcpFrame } from "../../registry/dialect-router.ts"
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

export interface CursorAcpTransport {
  createSession?(input: { readonly cwd: string; readonly title?: string }): Promise<{ readonly sessionId: string }>
  sendPrompt?(input: {
    readonly sessionId: string
    readonly prompt: ReadonlyArray<{ readonly type: "text"; readonly text: string }>
  }): Promise<{ readonly stopReason?: string; readonly messageId?: string }>
  request?(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>>
}

const CURSOR_REGISTRY_ID = "cursor" as RegistryHarnessId

export function assertCursorSourceAllowed(sourcePath: string): void {
  assertNoForbiddenPrivateStorePath(sourcePath, "cursorSourcePath")
}

function isAcpWireFramePayload(raw: Record<string, unknown>): raw is Record<string, unknown> & AcpWireFrame {
  return (
    typeof raw.frameKind === "string" &&
    typeof raw.sessionId === "string" &&
    (raw.frameKind === "session_start" ||
      raw.frameKind === "session_update" ||
      raw.frameKind === "permission_request" ||
      raw.frameKind === "turn_complete" ||
      raw.frameKind === "error")
  )
}

export function normalizeCursorEvents(
  rawEvents: readonly Record<string, unknown>[] | Record<string, unknown>,
  options: TrajectoryAdapterNormalizeOptions,
): CanonicalTrajectoryBatch {
  const events = Array.isArray(rawEvents) ? rawEvents : [rawEvents]
  const baseNow = options.nowMs ?? Date.now()
  const sessions = new Map<string, CanonicalTrajectorySession>()
  const turns = new Map<string, CanonicalTrajectoryTurn>()
  const turnIdxBySession = new Map<string, number>()
  const ordByTurn = new Map<string, number>()
  const occByKey = new Map<string, number>()
  const items: CanonicalTrajectoryItem[] = []
  const editAttributions: CanonicalEditAttribution[] = []

  const ensureSession = (sessionId: string, worktreeRoot: string, status: TrajectorySessionStatus, ts: number, modelRef?: string | null): void => {
    const prev = sessions.get(sessionId)
    sessions.set(sessionId, {
      sessionUri: `hm://trajectory/cursor/${sessionId}`,
      sessionId,
      rootSessionId: prev?.rootSessionId ?? sessionId,
      parentSessionId: prev?.parentSessionId ?? null,
      depth: prev?.depth ?? 0,
      harness: "cursor",
      driver: "cursor_acp",
      nativeSessionRef: sessionId,
      nativeParentRef: prev?.nativeParentRef ?? null,
      projectRoot: options.projectRoot,
      worktreeRoot: worktreeRoot || prev?.worktreeRoot || options.projectRoot,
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
    opts?: { readonly promptBlobSha?: string | null; readonly stopReason?: string | null; readonly endedAt?: number | null },
  ): CanonicalTrajectoryTurn => {
    const turnKey = nativeTurnId ?? "default"
    const turnUri = `hm://trajectory/cursor/${sessionId}/turn/${turnKey}`
    const existing = turns.get(turnUri)
    if (existing) {
      const updated: CanonicalTrajectoryTurn = {
        ...existing,
        promptBlobSha: opts?.promptBlobSha ?? existing.promptBlobSha ?? null,
        stopReason: opts?.stopReason ?? existing.stopReason ?? null,
        startedAt: Math.min(existing.startedAt, ts),
        endedAt: opts?.endedAt ?? existing.endedAt ?? null,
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
      promptBlobSha: opts?.promptBlobSha ?? null,
      stopReason: opts?.stopReason ?? null,
      startedAt: ts,
      endedAt: opts?.endedAt ?? null,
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
    assertNoForbiddenPrivateStorePayload(raw, { opaqueKeys: OPAQUE_HOOK_METADATA_KEYS, keyPath: `cursor.events[${idx}]` })

    const ts = parseTimestampMs(raw.timestamp ?? raw.created_at, baseNow + idx)

    if (isAcpWireFramePayload(raw)) {
      const canonical = normalizeAcpFrame(raw, { clientResolvedHarnessId: CURSOR_REGISTRY_ID })
      for (let ci = 0; ci < canonical.length; ci += 1) {
        const ev = canonical[ci]!
        const worktreeRoot = ev.kind === "session_start" && ev.cwd ? ev.cwd : (sessions.get(ev.sessionId)?.worktreeRoot ?? options.projectRoot)
        ensureSession(ev.sessionId, worktreeRoot, ev.kind === "turn_complete" ? "idle" : ev.kind === "error" ? "error" : "running", ts)
        const turn = ensureTurn(ev.sessionId, ev.kind === "prompt_turn" ? (ev.turnId ?? null) : null, ts, ev.kind === "turn_complete" ? { stopReason: ev.stopReason, endedAt: ts } : undefined)
        if (ev.kind === "file_edit") {
          const relPath = normalizeAdapterPath(ev.filePath, worktreeRoot, options.projectRoot) ?? ev.filePath
          items.push({
            itemUri: `hm://trajectory/cursor/${ev.sessionId}/item/acp:${ev.toolCallId}:${stableShortHash(relPath)}`,
            sessionId: ev.sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, ordinal: nextOrdinal(turn.turnUri),
            itemKind: "diff", callId: ev.toolCallId, toolName: "acp_edit", status: "completed",
            targetPath: relPath, summary: ev.summary, payloadBlobSha: sha256Hex(ev.newText),
            rawSourceRef: "cursor:acp:file_edit", createdAt: ts + ci,
          })
          editAttributions.push({
            attributionId: `attr:cursor:acp:${stableShortHash(`${ev.sessionId}|${ev.toolCallId}|${relPath}`)}`,
            sessionId: ev.sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, callId: ev.toolCallId,
            relPath, op: ev.oldText.length === 0 ? "add" : "modify",
            beforeSha256: ev.oldText.length > 0 ? sha256Hex(ev.oldText) : null, afterSha256: sha256Hex(ev.newText),
            diskSha256: null, attributionKind: "agent", proofRule: "git_patch", createdAt: ts + ci,
          })
        } else if (ev.kind === "tool_call" || ev.kind === "tool_result") {
          const relPath = ev.kind === "tool_call" ? normalizeAdapterPath(ev.filePath, worktreeRoot, options.projectRoot) : null
          items.push({
            itemUri: `hm://trajectory/cursor/${ev.sessionId}/item/acp:${ev.toolCallId}`,
            sessionId: ev.sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, ordinal: nextOrdinal(turn.turnUri),
            itemKind: "tool_call", callId: ev.toolCallId, toolName: ev.toolName ?? "tool", status: ev.status ?? "completed",
            targetPath: relPath, summary: ev.summary, payloadBlobSha: sha256Hex(JSON.stringify(ev)),
            rawSourceRef: `cursor:acp:${ev.kind}`, createdAt: ts + ci,
          })
        } else if (ev.kind === "prompt_turn") {
          const baseHash = stableShortHash(`${ev.role}|${ev.turnId ?? ""}|${ev.timestamp ?? ""}|${ev.text}`)
          const occKey = `${turn.turnUri}\0msg:${baseHash}`
          const occ = occByKey.get(occKey) ?? 0
          occByKey.set(occKey, occ + 1)
          const suffix = occ === 0 ? baseHash : `${baseHash}:${occ}`
          items.push({
            itemUri: `hm://trajectory/cursor/${ev.sessionId}/item/acp:msg:${suffix}`,
            sessionId: ev.sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, ordinal: nextOrdinal(turn.turnUri),
            itemKind: ev.thought ? "reasoning" : ev.role === "user" ? "user" : "assistant", callId: null, toolName: null,
            status: "completed", targetPath: null, summary: excerptText(ev.text, 140), payloadBlobSha: sha256Hex(ev.text),
            rawSourceRef: "cursor:acp:prompt_turn", createdAt: ts + ci,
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
      ensureSession(sessionId, worktreeRoot, "running", ts, modelRef)
      const turn = ensureTurn(sessionId, generationId, ts)
      const relPath = normalizeAdapterPath(asNonEmptyString(raw.file_path), worktreeRoot, options.projectRoot)
      const edits = Array.isArray(raw.edits) ? raw.edits.filter(isPlainRecord) : []
      const beforeConcat = edits.map((e) => (typeof e.old_string === "string" ? e.old_string : "")).join("\n")
      const afterConcat = edits.map((e) => (typeof e.new_string === "string" ? e.new_string : "")).join("\n")
      const itemKey = `edit:${generationId ?? "0"}:${stableShortHash(`${relPath ?? ""}|${afterConcat || payloadSha}`)}`
      items.push({
        itemUri: `hm://trajectory/cursor/${sessionId}/item/${itemKey}`,
        sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, ordinal: nextOrdinal(turn.turnUri),
        itemKind: "diff", callId: generationId, toolName: "afterFileEdit", status: "completed",
        targetPath: relPath, summary: `afterFileEdit: ${relPath ?? "workspace file"}${edits.length > 0 ? ` (${edits.length} edit${edits.length === 1 ? "" : "s"})` : ""}`,
        payloadBlobSha: payloadSha, rawSourceRef: "hook:cursor:afterFileEdit", createdAt: ts,
      })
      if (relPath) {
        editAttributions.push({
          attributionId: `attr:cursor:${stableShortHash(`${sessionId}|${generationId ?? "0"}|${relPath}|${afterConcat}`)}`,
          sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, callId: generationId,
          relPath, op: "modify",
          beforeSha256: beforeConcat.length > 0 ? sha256Hex(beforeConcat) : null,
          afterSha256: afterConcat.length > 0 ? sha256Hex(afterConcat) : null,
          diskSha256: null, attributionKind: "agent", proofRule: "ledger", createdAt: ts,
        })
      }
      continue
    }

    if (eventName === "afterShellExecution") {
      ensureSession(sessionId, worktreeRoot, "running", ts, modelRef)
      const turn = ensureTurn(sessionId, generationId, ts)
      const cmd = asNonEmptyString(raw.command) ?? "shell"
      const exitCode = typeof raw.exit_code === "number" ? raw.exit_code : 0
      const output = asNonEmptyString(raw.output)
      const itemKey = `shell:${generationId ?? "0"}:${stableShortHash(`${cmd}|${exitCode}`)}`
      items.push({
        itemUri: `hm://trajectory/cursor/${sessionId}/item/${itemKey}`,
        sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, ordinal: nextOrdinal(turn.turnUri),
        itemKind: "tool_call", callId: generationId, toolName: "shell", status: exitCode === 0 ? "completed" : "failed",
        targetPath: null,
        summary: `afterShellExecution: ${excerptText(cmd, 80)} (exit ${exitCode})${output ? ` — ${excerptText(output, 80)}` : ""}`,
        payloadBlobSha: payloadSha, rawSourceRef: "hook:cursor:afterShellExecution", createdAt: ts,
      })
      continue
    }

    if (eventName === "beforeSubmitPrompt") {
      ensureSession(sessionId, worktreeRoot, "running", ts, modelRef)
      const prompt = asNonEmptyString(raw.prompt) ?? asNonEmptyString(raw.text) ?? ""
      const promptSha = prompt ? sha256Hex(prompt) : payloadSha
      const turn = ensureTurn(sessionId, generationId, ts, { promptBlobSha: promptSha })
      items.push({
        itemUri: `hm://trajectory/cursor/${sessionId}/item/prompt:${generationId ?? stableShortHash(promptSha)}`,
        sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, ordinal: nextOrdinal(turn.turnUri),
        itemKind: "user", callId: generationId, toolName: "beforeSubmitPrompt", status: "completed",
        targetPath: null, summary: prompt ? `beforeSubmitPrompt: ${excerptText(prompt, 120)}` : "beforeSubmitPrompt",
        payloadBlobSha: promptSha, rawSourceRef: "hook:cursor:beforeSubmitPrompt", createdAt: ts,
      })
      continue
    }

    // stop or fallback event
    const stopStatus = asNonEmptyString(raw.status) ?? "completed"
    ensureSession(sessionId, worktreeRoot, stopStatus === "error" || stopStatus === "failed" ? "error" : "idle", ts, modelRef)
    const turn = ensureTurn(sessionId, generationId, ts, { stopReason: stopStatus, endedAt: ts })
    items.push({
      itemUri: `hm://trajectory/cursor/${sessionId}/item/${eventName}:${generationId ?? stableShortHash(payloadSha)}`,
      sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, ordinal: nextOrdinal(turn.turnUri),
      itemKind: eventName === "stop" ? "assistant" : "tool_call", callId: generationId, toolName: eventName, status: stopStatus,
      targetPath: normalizeAdapterPath(asNonEmptyString(raw.file_path), worktreeRoot, options.projectRoot),
      summary: `${eventName}: ${stopStatus}`, payloadBlobSha: payloadSha, rawSourceRef: `hook:cursor:${eventName}`, createdAt: ts,
    })
  }

  return { sessions: [...sessions.values()], turns: [...turns.values()], items, editAttributions }
}

export async function dispatchCursorLiveHandoff(
  input: Tier2LiveHandoffInput<CursorAcpTransport>,
): Promise<Tier2LiveHandoffResult> {
  const checked = validateHandoffPacketForTier2(input.packet, input)
  if (!checked.ok) return buildRefusedHandoffResult("cursor", checked)

  const transport = input.transport
  if (!transport) return buildStagedHandoffResult("cursor", "cursor-agent-acp", checked.markdown, checked.tokenEstimate)

  try {
    if (transport.createSession && transport.sendPrompt) {
      const created = await transport.createSession({
        cwd: input.worktreeRoot,
        title: input.title ?? `Handoff: ${input.packet.goal.slice(0, 64)}`,
      })
      assertNoRpcError(created, "Cursor ACP createSession")
      const nativeSessionId = asNonEmptyString(created.sessionId)
      if (!nativeSessionId) throw new Error("Cursor ACP transport returned empty sessionId")
      const sent = await transport.sendPrompt({
        sessionId: nativeSessionId,
        prompt: [{ type: "text", text: checked.markdown }],
      })
      assertNoRpcError(sent, "Cursor ACP sendPrompt")
      const dispatchId = asNonEmptyString(sent.messageId) ?? asNonEmptyString(sent.stopReason) ?? `cursor:${nativeSessionId}`
      return buildLiveDispatchedHandoffResult({
        harnessId: "cursor", protocol: "cursor-agent-acp", nativeSessionId, dispatchId,
        markdown: checked.markdown, tokenEstimate: checked.tokenEstimate,
      })
    }
    if (transport.request) {
      const created = await transport.request("session/new", { cwd: input.worktreeRoot })
      assertNoRpcError(created, "Cursor ACP session/new")
      const nativeSessionId = asNonEmptyString(created.sessionId)
      if (!nativeSessionId) throw new Error("Cursor ACP request(session/new) returned empty sessionId")
      const wireRequest = {
        method: "session/prompt",
        params: { sessionId: nativeSessionId, prompt: [{ type: "text", text: checked.markdown }] },
      }
      const promptRes = await transport.request(wireRequest.method, wireRequest.params)
      assertNoRpcError(promptRes, "Cursor ACP session/prompt")
      const dispatchId = asNonEmptyString(promptRes.messageId) ?? asNonEmptyString(promptRes.stopReason) ?? `cursor:${nativeSessionId}`
      return buildLiveDispatchedHandoffResult({
        harnessId: "cursor", protocol: "cursor-agent-acp", nativeSessionId, dispatchId,
        markdown: checked.markdown, tokenEstimate: checked.tokenEstimate, wireRequest,
      })
    }
    return buildStagedHandoffResult("cursor", "cursor-agent-acp", checked.markdown, checked.tokenEstimate)
  } catch (err) {
    return buildFailedHandoffResult("cursor", err)
  }
}

export const cursorAdapter: TrajectoryAdapter<Record<string, unknown>, CursorAcpTransport> = {
  harnessId: "cursor",
  canonicalHarness: "cursor",
  driver: "cursor_acp",
  tier: "tier2",
  supportsLiveHandoff: true,
  normalizeEvents: normalizeCursorEvents,
  dispatchLiveHandoff: dispatchCursorLiveHandoff,
}
