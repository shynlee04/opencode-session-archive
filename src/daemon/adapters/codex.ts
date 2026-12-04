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
  shouldPreserveTerminalStatus,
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
  type TrajectoryItemKind,
  type TrajectorySessionStatus,
} from "./index.ts"

export interface CodexInjectItemsWireRequest {
  readonly jsonrpc: "2.0"
  readonly id: number | string
  readonly method: "thread/inject_items"
  readonly params: {
    readonly threadId: string
    readonly items: ReadonlyArray<{
      readonly type: "message"
      readonly role: "developer"
      readonly content: ReadonlyArray<{ readonly type: "input_text"; readonly text: string }>
    }>
  }
}

export interface CodexAppServerTransport {
  startThread?(input: { readonly cwd: string; readonly title?: string }): Promise<{ readonly threadId: string }>
  sendJsonRpc?(request: Readonly<Record<string, unknown>>): Promise<Record<string, unknown>>
}

let codexRpcSeq = 1

export function assertCodexSourceAllowed(sourcePath: string): void {
  assertNoForbiddenPrivateStorePath(sourcePath, "codexSourcePath")
}

function mapCodexSessionStatus(raw: string | null): TrajectorySessionStatus {
  const s = (raw ?? "").trim().toLowerCase()
  if (s === "running" || s === "inprogress" || s === "in_progress" || s === "active") return "running"
  if (s === "completed") return "completed"
  if (s === "error" || s === "failed") return "error"
  if (s === "idle") return "idle"
  return "idle"
}

function mapCodexItemKind(itemType: string): TrajectoryItemKind {
  if (itemType === "fileChange" || itemType === "file_change") return "diff"
  if (itemType === "agentMessage" || itemType === "agent_message") return "assistant"
  if (itemType === "reasoning") return "reasoning"
  if (itemType === "userMessage" || itemType === "user_message") return "user"
  return "tool_call"
}

function extractInjectedItemsText(rawItems: unknown): string {
  if (!Array.isArray(rawItems)) return ""
  const parts: string[] = []
  for (const item of rawItems) {
    if (!isPlainRecord(item)) continue
    const direct = asNonEmptyString(item.text)
    if (direct) parts.push(direct)
    if (Array.isArray(item.content)) {
      for (const block of item.content) {
        if (isPlainRecord(block)) {
          const text = asNonEmptyString(block.text)
          if (text) parts.push(text)
        }
      }
    }
  }
  return parts.join(" ").trim()
}

function extractCodexFileChanges(
  item: Record<string, unknown>,
  worktreeRoot: string,
  projectRoot: string,
): ReadonlyArray<{ readonly relPath: string; readonly op: ReturnType<typeof mapEditOp>; readonly afterSha256: string | null }> {
  const rawList = Array.isArray(item.changes)
    ? item.changes
    : Array.isArray(item.files)
      ? item.files
      : asNonEmptyString(item.path) || asNonEmptyString(item.filePath) || asNonEmptyString(item.file_path)
        ? [{ path: item.path ?? item.filePath ?? item.file_path, kind: item.kind ?? item.op ?? "modify" }]
        : []
  const out: Array<{ readonly relPath: string; readonly op: ReturnType<typeof mapEditOp>; readonly afterSha256: string | null }> = []
  for (const entry of rawList) {
    if (typeof entry === "string") {
      const relPath = normalizeAdapterPath(entry, worktreeRoot, projectRoot)
      if (relPath) out.push({ relPath, op: "modify", afterSha256: null })
      continue
    }
    if (!isPlainRecord(entry)) continue
    const relPath = normalizeAdapterPath(
      asNonEmptyString(entry.path) ?? asNonEmptyString(entry.filePath) ?? asNonEmptyString(entry.file_path),
      worktreeRoot,
      projectRoot,
    )
    if (!relPath) continue
    const op = mapEditOp(asNonEmptyString(entry.kind) ?? asNonEmptyString(entry.op) ?? asNonEmptyString(entry.changeType))
    const diffStr = typeof entry.diff === "string" ? entry.diff : typeof entry.patch === "string" ? entry.patch : null
    const sha = asNonEmptyString(entry.sha256) ?? (diffStr ? sha256Hex(diffStr) : null)
    out.push({ relPath, op, afterSha256: sha })
  }
  return out
}

export function normalizeCodexEvents(
  rawEvents: readonly Record<string, unknown>[] | Record<string, unknown>,
  options: TrajectoryAdapterNormalizeOptions,
): CanonicalTrajectoryBatch {
  const frames = Array.isArray(rawEvents) ? rawEvents : [rawEvents]
  const baseNow = options.nowMs ?? Date.now()
  const sessions = new Map<string, CanonicalTrajectorySession>()
  const turns = new Map<string, CanonicalTrajectoryTurn>()
  const turnIdxBySession = new Map<string, number>()
  const ordByTurn = new Map<string, number>()
  const itemsByUri = new Map<string, CanonicalTrajectoryItem>()
  const editAttributions: CanonicalEditAttribution[] = []

  const ensureSession = (sessionId: string, worktreeRoot: string, status: TrajectorySessionStatus, ts: number, modelRef?: string | null): void => {
    const prev = sessions.get(sessionId)
    sessions.set(sessionId, {
      sessionUri: `hm://trajectory/codex/${sessionId}`,
      sessionId,
      rootSessionId: prev?.rootSessionId ?? sessionId,
      parentSessionId: prev?.parentSessionId ?? null,
      depth: prev?.depth ?? 0,
      harness: "codex",
      driver: "codex_app_server",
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
    stopReason?: string | null,
    endedAt?: number | null,
  ): CanonicalTrajectoryTurn => {
    const turnKey = nativeTurnId ?? "default"
    const turnUri = `hm://trajectory/codex/${sessionId}/turn/${turnKey}`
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
      callId: item.callId ?? prev.callId ?? null,
      toolName: item.toolName ?? prev.toolName ?? null,
      targetPath: item.targetPath ?? prev.targetPath ?? null,
      payloadBlobSha: item.payloadBlobSha ?? prev.payloadBlobSha ?? null,
      status: keepPrev ? prev.status : (item.status ?? prev.status),
      summary: keepPrev && prev.summary.length > 0 ? prev.summary : item.summary,
      createdAt: Math.min(prev.createdAt, item.createdAt),
    })
  }

  for (let idx = 0; idx < frames.length; idx += 1) {
    const raw = frames[idx]
    if (!isPlainRecord(raw)) continue
    assertNoForbiddenPrivateStorePayload(raw, { opaqueKeys: OPAQUE_HOOK_METADATA_KEYS, keyPath: `codex.frames[${idx}]` })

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
      sessions.get(sessionId)?.worktreeRoot ??
      options.projectRoot
    const ts = parseTimestampMs(
      params.completedAtMs ?? params.startedAtMs ?? threadObj.createdAt ?? raw.timestamp,
      baseNow + idx,
    )
    const payloadSha = sha256Hex(JSON.stringify(raw))

    if (method === "thread/started") {
      const statusType = isPlainRecord(threadObj.status) ? asNonEmptyString(threadObj.status.type) : null
      ensureSession(sessionId, worktreeRoot, mapCodexSessionStatus(statusType), ts, asNonEmptyString(threadObj.model))
      const turn = ensureTurn(sessionId, turnId, ts)
      putItem({
        itemUri: `hm://trajectory/codex/${sessionId}/item/thread_started`,
        sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, ordinal: nextOrdinal(turn.turnUri),
        itemKind: "user", callId: null, toolName: "thread/started", status: statusType ?? "idle",
        targetPath: null, summary: `thread/started (${worktreeRoot})`, payloadBlobSha: payloadSha,
        rawSourceRef: "codex:thread/started", createdAt: ts,
      })
      continue
    }

    if (method === "turn/completed") {
      const stopReason = asNonEmptyString(params.status) ?? asNonEmptyString(params.stopReason) ?? "completed"
      ensureSession(sessionId, worktreeRoot, stopReason === "failed" ? "error" : "idle", ts)
      const turn = ensureTurn(sessionId, turnId, ts, stopReason, ts)
      putItem({
        itemUri: `hm://trajectory/codex/${sessionId}/item/turn_completed:${turnId ?? "default"}`,
        sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, ordinal: nextOrdinal(turn.turnUri),
        itemKind: "assistant", callId: turnId, toolName: "turn/completed", status: stopReason,
        targetPath: null, summary: `turn/completed (${stopReason})`, payloadBlobSha: payloadSha,
        rawSourceRef: "codex:turn/completed", createdAt: ts,
      })
      continue
    }

    if (method === "thread/inject_items") {
      ensureSession(sessionId, worktreeRoot, sessions.get(sessionId)?.status ?? "running", ts)
      const turn = ensureTurn(sessionId, turnId, ts)
      const injectedText = extractInjectedItemsText(params.items)
      const itemId = `inject:${stableShortHash(`${sessionId}|${injectedText || payloadSha}`)}`
      putItem({
        itemUri: `hm://trajectory/codex/${sessionId}/item/${itemId}`,
        sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, ordinal: nextOrdinal(turn.turnUri),
        itemKind: "user", callId: raw.id !== undefined ? String(raw.id) : null, toolName: "thread/inject_items",
        status: "completed", targetPath: null,
        summary: injectedText ? `thread/inject_items: ${excerptText(injectedText, 120)}` : "thread/inject_items",
        payloadBlobSha: payloadSha, rawSourceRef: "codex:thread/inject_items", createdAt: ts,
      })
      continue
    }

    // item/started, item/completed, or Codex hooks.json events
    const itemType = asNonEmptyString(itemObj.type) ?? asNonEmptyString(raw.tool_name) ?? method
    const itemStatus = asNonEmptyString(itemObj.status) ?? (method === "item/started" ? "inProgress" : "completed")
    ensureSession(sessionId, worktreeRoot, mapCodexSessionStatus(itemStatus), ts, asNonEmptyString(raw.model))
    const turn = ensureTurn(sessionId, turnId, ts)
    const callId = asNonEmptyString(itemObj.id) ?? asNonEmptyString(raw.call_id) ?? turnId
    const itemKey = callId ?? stableShortHash(`${method}:${itemType}:${payloadSha}`)
    const itemKind = mapCodexItemKind(itemType)
    const cmd = asNonEmptyString(itemObj.command) ?? asNonEmptyString(raw.command)
    const exitCode = typeof itemObj.exitCode === "number" ? itemObj.exitCode : null
    const aggOut = asNonEmptyString(itemObj.aggregatedOutput) ?? asNonEmptyString(itemObj.text) ?? asNonEmptyString(raw.summary)
    const changes = extractCodexFileChanges(itemObj, worktreeRoot, options.projectRoot)
    const directPath = normalizeAdapterPath(
      changes[0]?.relPath ?? asNonEmptyString(raw.file_path) ?? asNonEmptyString(itemObj.filePath),
      worktreeRoot,
      options.projectRoot,
    )

    let summary: string
    if (cmd) {
      const detail = [exitCode !== null ? `exit ${exitCode}` : null, aggOut ? excerptText(aggOut, 80) : null].filter(Boolean).join(" — ")
      summary = detail ? `${method}: ${excerptText(cmd, 80)} (${detail})` : `${method}: ${excerptText(cmd, 80)}`
    } else if (changes.length > 0) {
      summary = `${method} (${itemType}): ${changes.map((c) => c.relPath).join(", ")}`
    } else if (aggOut) {
      summary = `${method} (${itemType}): ${excerptText(aggOut, 120)}`
    } else {
      summary = `${method} (${itemType})`
    }

    putItem({
      itemUri: `hm://trajectory/codex/${sessionId}/item/${itemKey}`,
      sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, ordinal: nextOrdinal(turn.turnUri),
      itemKind, callId, toolName: itemType, status: itemStatus, targetPath: directPath, summary,
      payloadBlobSha: payloadSha, rawSourceRef: `codex:${method}`, createdAt: ts,
    })

    for (const ch of changes) {
      editAttributions.push({
        attributionId: `attr:codex:${stableShortHash(`${sessionId}|${callId ?? itemKey}|${ch.relPath}|${ch.op}`)}`,
        sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, callId,
        relPath: ch.relPath, op: ch.op, beforeSha256: null, afterSha256: ch.afterSha256, diskSha256: null,
        attributionKind: "agent", proofRule: "git_patch", createdAt: ts,
      })
    }
  }

  return { sessions: [...sessions.values()], turns: [...turns.values()], items: [...itemsByUri.values()], editAttributions }
}

export async function dispatchCodexLiveHandoff(
  input: Tier2LiveHandoffInput<CodexAppServerTransport>,
): Promise<Tier2LiveHandoffResult> {
  const checked = validateHandoffPacketForTier2(input.packet, input)
  if (!checked.ok) return buildRefusedHandoffResult("codex", checked)

  const transport = input.transport
  if (!transport || !transport.sendJsonRpc) {
    return buildStagedHandoffResult("codex", "codex-app-server", checked.markdown, checked.tokenEstimate)
  }

  try {
    let freshThreadId: string | null = null
    if (transport.startThread) {
      const started = await transport.startThread({
        cwd: input.worktreeRoot,
        title: input.title ?? `Handoff: ${input.packet.goal.slice(0, 64)}`,
      })
      assertNoRpcError(started, "Codex startThread")
      freshThreadId = asNonEmptyString(started.threadId)
    } else {
      const startRes = await transport.sendJsonRpc({
        jsonrpc: "2.0",
        id: codexRpcSeq++,
        method: "thread/start",
        params: { cwd: input.worktreeRoot },
      })
      assertNoRpcError(startRes, "Codex thread/start")
      const resultRec = isPlainRecord(startRes.result) ? startRes.result : startRes
      const threadRec = isPlainRecord(resultRec.thread) ? resultRec.thread : resultRec
      freshThreadId = asNonEmptyString(threadRec.id) ?? asNonEmptyString(resultRec.threadId)
    }
    if (!freshThreadId) throw new Error("Codex app-server transport returned empty threadId")

    const wireRequest: CodexInjectItemsWireRequest = {
      jsonrpc: "2.0",
      id: codexRpcSeq++,
      method: "thread/inject_items",
      params: {
        threadId: freshThreadId,
        items: [
          {
            type: "message",
            role: "developer",
            content: [{ type: "input_text", text: checked.markdown }],
          },
        ],
      },
    }
    const injectRes = await transport.sendJsonRpc(wireRequest as unknown as Record<string, unknown>)
    assertNoRpcError(injectRes, "Codex thread/inject_items")
    const resRec = isPlainRecord(injectRes.result) ? injectRes.result : injectRes
    const dispatchId = asNonEmptyString(resRec.itemId) ?? asNonEmptyString(resRec.turnId) ?? `codex:${freshThreadId}:${wireRequest.id}`

    return buildLiveDispatchedHandoffResult({
      harnessId: "codex",
      protocol: "codex-app-server/thread/inject_items",
      nativeSessionId: freshThreadId,
      dispatchId,
      markdown: checked.markdown,
      tokenEstimate: checked.tokenEstimate,
      wireRequest: wireRequest as unknown as Record<string, unknown>,
    })
  } catch (err) {
    return buildFailedHandoffResult("codex", err)
  }
}

export const codexAdapter: TrajectoryAdapter<Record<string, unknown>, CodexAppServerTransport> = {
  harnessId: "codex",
  canonicalHarness: "codex",
  driver: "codex_app_server",
  tier: "tier2",
  supportsLiveHandoff: true,
  normalizeEvents: normalizeCodexEvents,
  dispatchLiveHandoff: dispatchCodexLiveHandoff,
}
