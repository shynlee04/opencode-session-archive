import type {
  ExecutionRunRecord,
  ExecutionRunStatus,
  WorkingTreeDeltaRecord,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import {
  parseRegistryHarnessId,
  type AcpWireFrame,
  type RegistryHarnessId,
} from "../../../packages/acp-contract/index.ts"
import {
  assertExternalPayloadAllowed,
  deriveProjectIdForRoot,
  deriveRunId,
  normalizeObserverPath,
  parseTimestampMs,
  shouldPreserveTerminalStatus,
  type AdapterNormalizeOptions,
  type CanonicalDriverId,
  type CanonicalEditAttribution,
  type CanonicalHarnessId,
  type CanonicalTrajectoryBatch,
  type CanonicalTrajectoryItem,
  type CanonicalTrajectorySession,
  type CanonicalTrajectoryTurn,
  type ObservedRunBundle,
  type TrajectorySessionStatus,
} from "./adapter-shared.ts"
import { normalizeAcpFrame } from "./dialect-router.ts"
import { extractAcpCommandEvents } from "./tier2-receipts.ts"

function toRunStatus(status: TrajectorySessionStatus): ExecutionRunStatus {
  if (status === "requires_action") return "waiting_human"
  if (status === "error") return "failed"
  if (status === "unknown") return "idle"
  return status
}

export function createBatchBuilder(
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

export function batchToObservedBundle(
  batch: CanonicalTrajectoryBatch,
  options: AdapterNormalizeOptions,
): ObservedRunBundle {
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
