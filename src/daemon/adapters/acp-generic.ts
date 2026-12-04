import {
  parseRegistryHarnessId,
  type AcpProtocolVersion,
  type AcpWireFrame,
  type RegistryHarnessId,
  type WireDialect,
} from "../../../packages/acp-contract/index.ts"
import { sha256Hex } from "../../archive/primitives.ts"
import {
  evaluateMidTurnSteerCapability,
  type EvaluateMidTurnSteerInput,
  type MidTurnSteerCapabilityResult,
} from "../../control/handoff.ts"
import { normalizeAcpFrame } from "../../registry/dialect-router.ts"
import {
  asNonEmptyString,
  assertNoForbiddenPrivateStorePayload,
  assertNoRpcError,
  buildFailedHandoffResult,
  buildLiveDispatchedHandoffResult,
  buildRefusedHandoffResult,
  buildStagedHandoffResult,
  excerptText,
  normalizeAdapterPath,
  parseTimestampMs,
  shouldPreserveTerminalStatus,
  stableShortHash,
  validateHandoffPacketForTier2,
  type CanonicalDriverId,
  type CanonicalEditAttribution,
  type CanonicalHarnessId,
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

export interface AcpSessionTransport {
  sessionNew?(input: { readonly cwd: string; readonly title?: string }): Promise<{ readonly sessionId: string }>
  sessionPrompt?(input: {
    readonly sessionId: string
    readonly prompt: ReadonlyArray<{ readonly type: "text"; readonly text: string }>
  }): Promise<{ readonly stopReason?: string; readonly messageId?: string }>
  request?(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>>
}

export interface NormalizeAcpTrajectoryOptions extends TrajectoryAdapterNormalizeOptions {
  readonly clientResolvedHarnessId: RegistryHarnessId
  readonly attachVendorDialect?: boolean
  readonly customDialects?: readonly WireDialect[]
}

const DEFAULT_GENERIC_ACP_HARNESS = "acp-generic" as RegistryHarnessId

function mapRegistryHarnessToCanonical(harnessId: RegistryHarnessId): CanonicalHarnessId {
  if (harnessId === "devin") return "devin"
  if (harnessId === "antigravity-acp" || harnessId === "antigravity") return "antigravity"
  if (harnessId === "claude-acp" || harnessId === "claude-code") return "claude_code"
  if (harnessId === "cursor") return "cursor"
  if (harnessId === "codex" || harnessId === "codex-acp") return "codex"
  if (harnessId === "opencode") return "opencode"
  return "acp"
}

function selectAcpDriver(protocolVersion: AcpProtocolVersion, dialectId: string): CanonicalDriverId {
  if (protocolVersion === "v2") return "acp_v2"
  return dialectId === "devin" || dialectId === "antigravity" ? "steward_acp_v1" : "acp_v1"
}

export function normalizeAcpEventWithDialect(
  rawFrames: readonly AcpWireFrame[] | AcpWireFrame,
  options: NormalizeAcpTrajectoryOptions,
): CanonicalTrajectoryBatch {
  // Security invariant: key strictly off client-resolved RegistryHarnessId, never wire agentInfo.name.
  const harnessId = parseRegistryHarnessId(options.clientResolvedHarnessId)
  const canonicalHarness = mapRegistryHarnessToCanonical(harnessId)
  const frames = Array.isArray(rawFrames) ? rawFrames : [rawFrames]
  const baseNow = options.nowMs ?? Date.now()

  const sessions = new Map<string, CanonicalTrajectorySession>()
  const turns = new Map<string, CanonicalTrajectoryTurn>()
  const turnIdxBySession = new Map<string, number>()
  const ordByTurn = new Map<string, number>()
  const occByKey = new Map<string, number>()
  const itemsByUri = new Map<string, CanonicalTrajectoryItem>()
  const editAttributions: CanonicalEditAttribution[] = []

  const ensureSession = (params: {
    readonly sessionId: string
    readonly driver: CanonicalDriverId
    readonly worktreeRoot: string
    readonly status: TrajectorySessionStatus
    readonly ts: number
    readonly modelRef?: string | null
    readonly parentSessionId?: string | null
    readonly usage?: {
      readonly tokIn?: number
      readonly tokOut?: number
      readonly tokCacheRead?: number
      readonly costUsd?: number
    }
  }): void => {
    const prev = sessions.get(params.sessionId)
    const parentId = params.parentSessionId ?? prev?.parentSessionId ?? null
    sessions.set(params.sessionId, {
      sessionUri: `hm://trajectory/${canonicalHarness}/${params.sessionId}`,
      sessionId: params.sessionId,
      rootSessionId: parentId ?? prev?.rootSessionId ?? params.sessionId,
      parentSessionId: parentId,
      depth: parentId ? 1 : (prev?.depth ?? 0),
      harness: canonicalHarness,
      driver: params.driver,
      nativeSessionRef: params.sessionId,
      nativeParentRef: parentId,
      projectRoot: options.projectRoot,
      worktreeRoot: params.worktreeRoot || prev?.worktreeRoot || options.projectRoot,
      modelRef: params.modelRef ?? prev?.modelRef ?? null,
      status: params.status,
      costUsd: Math.max(prev?.costUsd ?? 0, params.usage?.costUsd ?? 0),
      tokIn: Math.max(prev?.tokIn ?? 0, params.usage?.tokIn ?? 0),
      tokOut: Math.max(prev?.tokOut ?? 0, params.usage?.tokOut ?? 0),
      tokCacheRead: Math.max(prev?.tokCacheRead ?? 0, params.usage?.tokCacheRead ?? 0),
      tokCacheWrite: prev?.tokCacheWrite ?? 0,
      createdAt: prev ? Math.min(prev.createdAt, params.ts) : params.ts,
      updatedAt: prev ? Math.max(prev.updatedAt, params.ts) : params.ts,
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
    const turnUri = `hm://trajectory/${canonicalHarness}/${sessionId}/turn/${turnKey}`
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

  const nextUniqueSuffix = (turnUri: string, kindTag: string, baseHash: string): string => {
    const key = `${turnUri}\0${kindTag}:${baseHash}`
    const occ = occByKey.get(key) ?? 0
    occByKey.set(key, occ + 1)
    return occ === 0 ? baseHash : `${baseHash}:${occ}`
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
    const frame = frames[idx]!
    assertNoForbiddenPrivateStorePayload(frame, { keyPath: `acp.frames[${idx}]` })
    const events = normalizeAcpFrame(frame, {
      clientResolvedHarnessId: harnessId,
      attachVendorDialect: options.attachVendorDialect,
      customDialects: options.customDialects,
    })

    for (let ei = 0; ei < events.length; ei += 1) {
      const ev = events[ei]!
      const ts = parseTimestampMs(ev.timestamp, baseNow + idx * 10 + ei)
      const driver = selectAcpDriver(ev.protocolVersion, ev.dialectId)
      const worktreeRoot =
        ev.kind === "session_start" && ev.cwd
          ? ev.cwd
          : (sessions.get(ev.sessionId)?.worktreeRoot ?? options.projectRoot)
      const rawRef = `acp:${ev.protocolVersion}:${harnessId}:${ev.dialectId}:${ev.kind}`

      switch (ev.kind) {
        case "session_start": {
          ensureSession({
            sessionId: ev.sessionId,
            driver,
            worktreeRoot,
            status: "running",
            ts,
            modelRef: ev.model ?? null,
            parentSessionId: ev.parentSessionId ?? null,
          })
          const turn = ensureTurn(ev.sessionId, null, ts)
          putItem({
            itemUri: `hm://trajectory/${canonicalHarness}/${ev.sessionId}/item/session_start`,
            sessionId: ev.sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, ordinal: nextOrdinal(turn.turnUri),
            itemKind: "user", callId: null, toolName: "session_start", status: "completed",
            targetPath: null, summary: `ACP ${ev.protocolVersion} session_start (${harnessId})`,
            payloadBlobSha: sha256Hex(JSON.stringify(ev)), rawSourceRef: rawRef, createdAt: ts,
          })
          break
        }

        case "prompt_turn": {
          ensureSession({ sessionId: ev.sessionId, driver, worktreeRoot, status: "running", ts })
          const turn = ensureTurn(ev.sessionId, ev.turnId ?? null, ts)
          const baseHash = stableShortHash(`${ev.role}|${ev.turnId ?? ""}|${ev.timestamp ?? ""}|${ev.text}`)
          const suffix = nextUniqueSuffix(turn.turnUri, "msg", baseHash)
          putItem({
            itemUri: `hm://trajectory/${canonicalHarness}/${ev.sessionId}/item/msg:${suffix}`,
            sessionId: ev.sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, ordinal: nextOrdinal(turn.turnUri),
            itemKind: ev.thought ? "reasoning" : ev.role === "user" ? "user" : "assistant",
            callId: ev.turnId ?? null, toolName: null, status: "completed", targetPath: null,
            summary: excerptText(ev.text, 160), payloadBlobSha: sha256Hex(ev.text), rawSourceRef: rawRef, createdAt: ts,
          })
          break
        }

        case "tool_call": {
          ensureSession({ sessionId: ev.sessionId, driver, worktreeRoot, status: "running", ts })
          const turn = ensureTurn(ev.sessionId, null, ts)
          const relPath = normalizeAdapterPath(ev.filePath, worktreeRoot, options.projectRoot)
          putItem({
            itemUri: `hm://trajectory/${canonicalHarness}/${ev.sessionId}/item/${ev.toolCallId}`,
            sessionId: ev.sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, ordinal: nextOrdinal(turn.turnUri),
            itemKind: "tool_call", callId: ev.toolCallId, toolName: ev.toolName, status: ev.status ?? "inProgress",
            targetPath: relPath, summary: excerptText(ev.summary, 160),
            payloadBlobSha: sha256Hex(JSON.stringify(ev.rawInput ?? {})), rawSourceRef: rawRef, createdAt: ts,
          })
          break
        }

        case "tool_result": {
          ensureSession({ sessionId: ev.sessionId, driver, worktreeRoot, status: "running", ts })
          const turn = ensureTurn(ev.sessionId, null, ts)
          putItem({
            itemUri: `hm://trajectory/${canonicalHarness}/${ev.sessionId}/item/${ev.toolCallId}`,
            sessionId: ev.sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, ordinal: nextOrdinal(turn.turnUri),
            itemKind: "tool_call", callId: ev.toolCallId, toolName: ev.toolName ?? "tool", status: ev.status,
            targetPath: null, summary: excerptText(ev.summary, 160),
            payloadBlobSha: ev.output ? sha256Hex(ev.output) : null, rawSourceRef: rawRef, createdAt: ts,
          })
          break
        }

        case "file_edit": {
          ensureSession({ sessionId: ev.sessionId, driver, worktreeRoot, status: "running", ts })
          const turn = ensureTurn(ev.sessionId, null, ts)
          const relPath = normalizeAdapterPath(ev.filePath, worktreeRoot, options.projectRoot) ?? ev.filePath
          putItem({
            itemUri: `hm://trajectory/${canonicalHarness}/${ev.sessionId}/item/diff:${ev.toolCallId}:${stableShortHash(relPath)}`,
            sessionId: ev.sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, ordinal: nextOrdinal(turn.turnUri),
            itemKind: "diff", callId: ev.toolCallId, toolName: ev.attributionSource, status: "completed",
            targetPath: relPath, summary: excerptText(ev.summary, 160),
            payloadBlobSha: sha256Hex(ev.newText), rawSourceRef: rawRef, createdAt: ts,
          })
          editAttributions.push({
            attributionId: `attr:${canonicalHarness}:${stableShortHash(`${ev.sessionId}|${ev.toolCallId}|${relPath}`)}`,
            sessionId: ev.sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, callId: ev.toolCallId,
            relPath, op: ev.oldText.length === 0 ? "add" : "modify",
            beforeSha256: ev.oldText.length > 0 ? sha256Hex(ev.oldText) : null,
            afterSha256: sha256Hex(ev.newText), diskSha256: null,
            attributionKind: "agent",
            proofRule: ev.attributionSource === "standard_diff" ? "git_patch" : "ledger",
            createdAt: ts,
          })
          break
        }

        case "permission_request": {
          ensureSession({ sessionId: ev.sessionId, driver, worktreeRoot, status: "requires_action", ts })
          const turn = ensureTurn(ev.sessionId, null, ts)
          putItem({
            itemUri: `hm://trajectory/${canonicalHarness}/${ev.sessionId}/item/perm:${ev.requestId}`,
            sessionId: ev.sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, ordinal: nextOrdinal(turn.turnUri),
            itemKind: "permission", callId: ev.requestId, toolName: ev.action ?? "permission_request",
            status: "pending", targetPath: ev.targetPaths?.[0] ? normalizeAdapterPath(ev.targetPaths[0], worktreeRoot, options.projectRoot) : null,
            summary: excerptText(ev.title, 160), payloadBlobSha: sha256Hex(JSON.stringify(ev.options)),
            rawSourceRef: rawRef, createdAt: ts,
          })
          break
        }

        case "subagent_spawn": {
          ensureSession({ sessionId: ev.sessionId, driver, worktreeRoot, status: "running", ts })
          if (ev.childSessionId) {
            ensureSession({
              sessionId: ev.childSessionId,
              driver,
              worktreeRoot,
              status: ev.status === "failed" ? "error" : ev.status === "completed" ? "completed" : "running",
              ts,
              modelRef: ev.model ?? null,
              parentSessionId: ev.parentSessionId ?? ev.sessionId,
            })
          }
          const turn = ensureTurn(ev.sessionId, null, ts)
          putItem({
            itemUri: `hm://trajectory/${canonicalHarness}/${ev.sessionId}/item/sub:${ev.toolCallId}`,
            sessionId: ev.sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, ordinal: nextOrdinal(turn.turnUri),
            itemKind: "subagent_spawn", callId: ev.toolCallId, toolName: ev.subagentType ?? "subagent",
            status: ev.status ?? "started", targetPath: null, summary: excerptText(ev.summary, 160),
            payloadBlobSha: ev.prompt ? sha256Hex(ev.prompt) : null, rawSourceRef: rawRef, createdAt: ts,
          })
          break
        }

        case "turn_complete": {
          ensureSession({
            sessionId: ev.sessionId,
            driver,
            worktreeRoot,
            status: "idle",
            ts,
            usage: {
              tokIn: ev.inputTokens,
              tokOut: ev.outputTokens,
              tokCacheRead: ev.cachedReadTokens,
              costUsd: ev.costUsd,
            },
          })
          const turn = ensureTurn(ev.sessionId, null, ts, ev.stopReason, ts)
          putItem({
            itemUri: `hm://trajectory/${canonicalHarness}/${ev.sessionId}/item/turn_complete:${turn.turnIndex}`,
            sessionId: ev.sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, ordinal: nextOrdinal(turn.turnUri),
            itemKind: "assistant", callId: null, toolName: "turn_complete", status: ev.stopReason,
            targetPath: null, summary: ev.summary ?? `turn_complete (${ev.stopReason})`,
            payloadBlobSha: null, rawSourceRef: rawRef, createdAt: ts,
          })
          break
        }

        case "error": {
          ensureSession({ sessionId: ev.sessionId, driver, worktreeRoot, status: "error", ts })
          const turn = ensureTurn(ev.sessionId, null, ts, ev.failureClass, ts)
          const errHash = stableShortHash(`${ev.failureClass}|${ev.timestamp ?? ""}|${ev.message}`)
          const errSuffix = nextUniqueSuffix(turn.turnUri, "err", errHash)
          putItem({
            itemUri: `hm://trajectory/${canonicalHarness}/${ev.sessionId}/item/err:${errSuffix}`,
            sessionId: ev.sessionId, turnUri: turn.turnUri, turnIndex: turn.turnIndex, ordinal: nextOrdinal(turn.turnUri),
            itemKind: "assistant", callId: null, toolName: "acp_error", status: "failed",
            targetPath: null, summary: `ACP error [${ev.failureClass}]: ${excerptText(ev.message, 120)}`,
            payloadBlobSha: sha256Hex(ev.message), rawSourceRef: rawRef, createdAt: ts,
          })
          break
        }
      }
    }
  }

  return { sessions: [...sessions.values()], turns: [...turns.values()], items: [...itemsByUri.values()], editAttributions }
}

export function evaluateAcpMidTurnSteer(input: EvaluateMidTurnSteerInput): MidTurnSteerCapabilityResult {
  return evaluateMidTurnSteerCapability(input)
}

export async function dispatchAcpLiveHandoff(
  input: Tier2LiveHandoffInput<AcpSessionTransport>,
): Promise<Tier2LiveHandoffResult> {
  const targetId = input.targetEntry?.id ?? input.packet.targetHarnessId ?? "acp_generic"
  const checked = validateHandoffPacketForTier2(input.packet, input)
  if (!checked.ok) return buildRefusedHandoffResult(targetId, checked)

  const proto = `acp-${input.protocolVersion ?? "v1"}`
  const transport = input.transport
  if (!transport) return buildStagedHandoffResult(targetId, proto, checked.markdown, checked.tokenEstimate)

  try {
    if (transport.sessionNew && transport.sessionPrompt) {
      const created = await transport.sessionNew({
        cwd: input.worktreeRoot,
        title: input.title ?? `Handoff: ${input.packet.goal.slice(0, 64)}`,
      })
      assertNoRpcError(created, "ACP sessionNew")
      const nativeSessionId = asNonEmptyString(created.sessionId)
      if (!nativeSessionId) throw new Error("ACP transport sessionNew returned empty sessionId")
      const promptRes = await transport.sessionPrompt({
        sessionId: nativeSessionId,
        prompt: [{ type: "text", text: checked.markdown }],
      })
      assertNoRpcError(promptRes, "ACP sessionPrompt")
      const dispatchId = asNonEmptyString(promptRes.messageId) ?? asNonEmptyString(promptRes.stopReason) ?? `acp:${nativeSessionId}`
      return buildLiveDispatchedHandoffResult({
        harnessId: targetId, protocol: proto, nativeSessionId, dispatchId,
        markdown: checked.markdown, tokenEstimate: checked.tokenEstimate,
      })
    }
    if (transport.request) {
      const created = await transport.request("session/new", { cwd: input.worktreeRoot })
      assertNoRpcError(created, "ACP session/new")
      const nativeSessionId = asNonEmptyString(created.sessionId)
      if (!nativeSessionId) throw new Error("ACP transport session/new returned empty sessionId")
      const wireRequest = {
        method: "session/prompt",
        params: { sessionId: nativeSessionId, prompt: [{ type: "text", text: checked.markdown }] },
      }
      const promptRes = await transport.request(wireRequest.method, wireRequest.params)
      assertNoRpcError(promptRes, "ACP session/prompt")
      const dispatchId = asNonEmptyString(promptRes.messageId) ?? asNonEmptyString(promptRes.stopReason) ?? `acp:${nativeSessionId}`
      return buildLiveDispatchedHandoffResult({
        harnessId: targetId, protocol: proto, nativeSessionId, dispatchId,
        markdown: checked.markdown, tokenEstimate: checked.tokenEstimate, wireRequest,
      })
    }
    return buildStagedHandoffResult(targetId, proto, checked.markdown, checked.tokenEstimate)
  } catch (err) {
    return buildFailedHandoffResult(targetId, err)
  }
}

export const acpGenericAdapter: TrajectoryAdapter<AcpWireFrame, AcpSessionTransport> = {
  harnessId: "acp_generic",
  canonicalHarness: "acp",
  driver: "acp_v1",
  tier: "tier1",
  supportsLiveHandoff: true,
  normalizeEvents(events, options) {
    return normalizeAcpEventWithDialect(events, {
      ...options,
      clientResolvedHarnessId: options.clientResolvedHarnessId ?? DEFAULT_GENERIC_ACP_HARNESS,
    })
  },
  dispatchLiveHandoff: dispatchAcpLiveHandoff,
}
