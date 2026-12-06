import {
  ValidationError,
  type ExecutionRunRecord,
  type ExecutionRunStatus,
  type WorkingTreeDeltaRecord,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import {
  parseRegistryHarnessId,
  type AcpWireFrame,
  type RegistryHarnessId,
} from "../../../packages/acp-contract/index.ts"
import {
  OPAQUE_HOOK_METADATA_KEYS,
  assertExternalPayloadAllowed,
  asNonEmptyString,
  deriveProjectIdForRoot,
  deriveRunId,
  excerptText,
  isPlainRecord,
  mapEditOp,
  normalizeObserverPath,
  parseTimestampMs,
  shouldPreserveTerminalStatus,
  stableShortHash,
  type AdapterNormalizeOptions,
  type CanonicalDriverId,
  type CanonicalEditAttribution,
  type CanonicalHarnessId,
  type CanonicalTrajectoryBatch,
  type CanonicalTrajectoryItem,
  type CanonicalTrajectorySession,
  type CanonicalTrajectoryTurn,
  type ObservedCommandEvent,
  type ObservedRunBundle,
  type TrajectorySessionStatus,
} from "./adapter-shared.ts"
import { normalizeAcpFrame } from "./dialect-router.ts"
import { extractAcpCommandEvents, extractTier2CommandEvents } from "./tier2-receipts.ts"

export type Tier2HookHarness = "claude" | "cursor" | "codex"

const CLAUDE_EDIT_TOOLS = new Set(["edit", "multiedit", "write", "notebookedit", "patch"])

function toRunStatus(status: TrajectorySessionStatus): ExecutionRunStatus {
  if (status === "requires_action") return "waiting_human"
  if (status === "error") return "failed"
  if (status === "unknown") return "idle"
  return status
}

function createBatchBuilder(
  harness: CanonicalHarnessId,
  driver: CanonicalDriverId,
  projectRoot: string,
) {
  const sessions = new Map<string, CanonicalTrajectorySession>()
  const turns = new Map<string, CanonicalTrajectoryTurn>()
  const turnIdxBySession = new Map<string, number>()
  const ordByTurn = new Map<string, number>()
  const itemsByUri = new Map<string, CanonicalTrajectoryItem>()
  const editAttributions: CanonicalEditAttribution[] = []

  const ensureSession = (
    sessionId: string,
    worktreeRoot: string,
    status: TrajectorySessionStatus,
    ts: number,
    modelRef?: string | null,
    parentSessionId?: string | null,
  ): void => {
    const prev = sessions.get(sessionId)
    sessions.set(sessionId, {
      sessionUri: `hm://trajectory/${harness}/${sessionId}`,
      sessionId,
      rootSessionId: parentSessionId ?? prev?.rootSessionId ?? sessionId,
      parentSessionId: parentSessionId ?? prev?.parentSessionId ?? null,
      depth: parentSessionId ? 1 : (prev?.depth ?? 0),
      harness,
      driver,
      nativeSessionRef: sessionId,
      nativeParentRef: parentSessionId ?? prev?.nativeParentRef ?? null,
      projectRoot,
      worktreeRoot: worktreeRoot || prev?.worktreeRoot || projectRoot,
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
    const turnUri = `hm://trajectory/${harness}/${sessionId}/turn/${turnKey}`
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

  const putItem = (item: CanonicalTrajectoryItem): void => {
    const prev = itemsByUri.get(item.itemUri)
    if (!prev) {
      itemsByUri.set(item.itemUri, item)
      return
    }
    const keepPrev = shouldPreserveTerminalStatus(prev.status, item.status)
    itemsByUri.set(item.itemUri, {
      ...item,
      ordinal: prev.ordinal,
      status: keepPrev ? prev.status : (item.status ?? prev.status),
      summary: keepPrev && prev.summary.length > 0 ? prev.summary : item.summary,
      createdAt: Math.min(prev.createdAt, item.createdAt),
    })
  }

  const finish = (): CanonicalTrajectoryBatch => ({
    sessions: [...sessions.values()],
    turns: [...turns.values()],
    items: [...itemsByUri.values()],
    editAttributions,
  })

  return { sessions, editAttributions, ensureSession, ensureTurn, nextOrdinal, putItem, finish }
}

function batchToObservedBundle(batch: CanonicalTrajectoryBatch, options: AdapterNormalizeOptions): ObservedRunBundle {
  const projectId = options.projectId ?? deriveProjectIdForRoot(options.projectRoot)
  const headSha = options.headSha ?? null
  const runIdBySession = new Map<string, string>()
  for (const s of batch.sessions) {
    runIdBySession.set(s.sessionId, deriveRunId(s.harness, `${s.harness}:${s.sessionId}`))
  }

  const itemCountBySession = new Map<string, number>()
  for (const it of batch.items) {
    itemCountBySession.set(it.sessionId, (itemCountBySession.get(it.sessionId) ?? 0) + 1)
  }

  const runs: ExecutionRunRecord[] = batch.sessions.map((s) => {
    const runId = runIdBySession.get(s.sessionId)!
    const parentRunId = s.parentSessionId ? (runIdBySession.get(s.parentSessionId) ?? null) : null
    const rootRunId = runIdBySession.get(s.rootSessionId) ?? runId
    return {
      run_id: runId,
      project_id: projectId,
      work_unit_id: null,
      root_run_id: rootRunId,
      parent_run_id: parentRunId,
      supersedes_run_id: null,
      depth: s.depth ?? (parentRunId ? 1 : 0),
      harness: s.harness,
      driver: s.driver,
      mode: parentRunId ? "subagent" : "interactive",
      role: parentRunId ? "subagent" : "lead",
      model_ref: s.modelRef ?? null,
      worktree_id: options.worktreeId ?? null,
      title: `${s.harness}:${s.sessionId}`,
      status: toRunStatus(s.status),
      native_uri: s.sessionUri,
      start_head_sha: headSha,
      last_head_sha: headSha,
      step_count: itemCountBySession.get(s.sessionId) ?? 0,
      tok_in: s.tokIn ?? 0,
      tok_cache_read: s.tokCacheRead ?? 0,
      tok_out: s.tokOut ?? 0,
      started_at: s.createdAt,
      last_active_at: s.updatedAt,
    }
  })

  const deltas: WorkingTreeDeltaRecord[] = []
  if (options.worktreeId) {
    for (const attr of batch.editAttributions) {
      deltas.push({
        worktree_id: options.worktreeId,
        rel_path: attr.relPath,
        base_head_sha: headSha,
        op: attr.op === "add" ? "A" : attr.op === "delete" ? "D" : attr.op === "rename" ? "R" : "M",
        sector: attr.relPath.startsWith("test/") || attr.relPath.includes(".test.") ? "test" : "code",
        module_id: null,
        materiality: "material",
        attribution_kind: attr.attributionKind,
        attributing_run_id: runIdBySession.get(attr.sessionId) ?? null,
        content_sha256: attr.afterSha256 ?? attr.diskSha256 ?? null,
        updated_at: attr.createdAt,
      })
    }
  }

  return { runs, foreignRunLinks: [], compactionEpochs: [], graphEdges: [], deltas, warnings: [] }
}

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

    if (eventName === "afterShellExecution") {
      b.ensureSession(sessionId, worktreeRoot, "running", ts, modelRef)
      const turn = b.ensureTurn(sessionId, generationId, ts)
      const cmd = asNonEmptyString(raw.command) ?? "shell"
      const exitCode = typeof raw.exit_code === "number" ? raw.exit_code : 0
      b.putItem({
        itemUri: `hm://trajectory/cursor/${sessionId}/item/shell:${generationId ?? "0"}:${stableShortHash(`${cmd}|${exitCode}`)}`,
        sessionId,
        turnUri: turn.turnUri,
        turnIndex: turn.turnIndex,
        ordinal: b.nextOrdinal(turn.turnUri),
        itemKind: "tool_call",
        callId: generationId,
        toolName: "shell",
        status: exitCode === 0 ? "completed" : "failed",
        targetPath: null,
        summary: `afterShellExecution: ${excerptText(cmd, 80)} (exit ${exitCode})`,
        payloadBlobSha: payloadSha,
        rawSourceRef: "hook:cursor:afterShellExecution",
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
    const method = asNonEmptyString(raw.method) ?? asNonEmptyString(raw.hook_event_name) ?? "item/completed"
    const sessionId =
      asNonEmptyString(threadObj.id) ??
      asNonEmptyString(params.threadId) ??
      asNonEmptyString(raw.threadId) ??
      asNonEmptyString(raw.session_id) ??
      "codex_default"
    const turnId = asNonEmptyString(params.turnId) ?? asNonEmptyString(raw.turn_id)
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

    if (method === "turn/completed") {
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
        toolName: "turn/completed",
        status: stopReason,
        targetPath: null,
        summary: `turn/completed (${stopReason})`,
        payloadBlobSha: payloadSha,
        rawSourceRef: "codex:turn/completed",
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
  readonly bundle: ObservedRunBundle
  readonly commandEvents: readonly ObservedCommandEvent[]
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
      asNonEmptyString(rec.frameKind) !== null
    const params = isPlainRecord(rec.params) ? rec.params : null
    const threadObj = params && isPlainRecord(params.thread) ? params.thread : null
    const hasSessionRef =
      asNonEmptyString(rec.session_id) !== null ||
      asNonEmptyString(rec.conversation_id) !== null ||
      asNonEmptyString(rec.sessionId) !== null ||
      asNonEmptyString(rec.threadId) !== null ||
      asNonEmptyString(params?.threadId) !== null ||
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
  const bundle = { ...batchToObservedBundle(batch, options), commandEvents }
  return { batch, bundle, commandEvents }
}

export function normalizeAcpFramesToObservedBundle(
  rawFrames: readonly AcpWireFrame[] | AcpWireFrame,
  options: AdapterNormalizeOptions & { readonly clientResolvedHarnessId: RegistryHarnessId },
): ObservedRunBundle {
  const harnessId = parseRegistryHarnessId(options.clientResolvedHarnessId)
  const frames = Array.isArray(rawFrames) ? rawFrames : [rawFrames]
  const baseNow = options.nowMs ?? Date.now()
  const projectId = options.projectId ?? deriveProjectIdForRoot(options.projectRoot)
  const headSha = options.headSha ?? null
  const runsBySession = new Map<string, ExecutionRunRecord>()
  const deltas: WorkingTreeDeltaRecord[] = []

  for (let i = 0; i < frames.length; i += 1) {
    const frame = frames[i]!
    assertExternalPayloadAllowed(frame, { keyPath: `acp.frames[${i}]` })
    const events = normalizeAcpFrame(frame, { clientResolvedHarnessId: harnessId })
    for (const ev of events) {
      const ts = parseTimestampMs(ev.timestamp, baseNow + i)
      const runId = deriveRunId(harnessId, `acp:${harnessId}:${ev.sessionId}`)
      const prev = runsBySession.get(ev.sessionId)
      const status: ExecutionRunStatus =
        ev.kind === "turn_complete"
          ? "idle"
          : ev.kind === "error"
            ? "failed"
            : ev.kind === "permission_request"
              ? "waiting_human"
              : "running"
      runsBySession.set(ev.sessionId, {
        run_id: runId,
        project_id: projectId,
        work_unit_id: null,
        root_run_id: prev?.root_run_id ?? runId,
        parent_run_id: prev?.parent_run_id ?? null,
        supersedes_run_id: null,
        depth: prev?.depth ?? 0,
        harness: harnessId,
        driver: ev.protocolVersion === "v2" ? "acp_v2" : "acp_v1",
        mode: "interactive",
        role: "lead",
        model_ref: ev.kind === "session_start" && ev.model ? ev.model : (prev?.model_ref ?? null),
        worktree_id: options.worktreeId ?? null,
        title: prev?.title ?? `${harnessId}:${ev.sessionId}`,
        status,
        native_uri: `acp://${harnessId}/${ev.sessionId}`,
        start_head_sha: headSha,
        last_head_sha: headSha,
        step_count: (prev?.step_count ?? 0) + 1,
        tok_in: Math.max(prev?.tok_in ?? 0, ev.kind === "turn_complete" ? (ev.inputTokens ?? 0) : 0),
        tok_cache_read: Math.max(prev?.tok_cache_read ?? 0, ev.kind === "turn_complete" ? (ev.cachedReadTokens ?? 0) : 0),
        tok_out: Math.max(prev?.tok_out ?? 0, ev.kind === "turn_complete" ? (ev.outputTokens ?? 0) : 0),
        started_at: prev ? Math.min(prev.started_at, ts) : ts,
        last_active_at: prev ? Math.max(prev.last_active_at, ts) : ts,
      })
      if (ev.kind === "file_edit" && options.worktreeId) {
        const relPath = normalizeObserverPath(ev.filePath, options.projectRoot, options.projectRoot) ?? ev.filePath
        deltas.push({
          worktree_id: options.worktreeId,
          rel_path: relPath,
          base_head_sha: headSha,
          op: ev.oldText.length === 0 ? "A" : "M",
          sector: "code",
          module_id: null,
          materiality: "material",
          attribution_kind: "agent",
          attributing_run_id: runId,
          content_sha256: sha256Hex(ev.newText),
          updated_at: ts,
        })
      }
    }
  }

  const commandEvents = extractAcpCommandEvents(frames, options)
  return { runs: [...runsBySession.values()], foreignRunLinks: [], compactionEpochs: [], graphEdges: [], deltas, warnings: [], commandEvents }
}
