import type { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import {
  MAX_FUTURE_EPOCH_SKEW_MS,
  MIN_VALID_EPOCH_MS,
  clampValidEpochMs,
  mintEpochId,
  scrubPortableText,
  type CompactionEpochRecord,
  type ExecutionRunRecord,
  type ExecutionRunStatus,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import {
  ORPHAN_RUNNING_CEILING_MS,
  assertExternalPathAllowed,
  asNonEmptyString,
  deriveProjectIdForRoot,
  deriveRunId,
  excerptText,
  isPlainRecord,
  isSameFileStatStamp,
  mapEditOp,
  normalizeObserverPath,
  parseTimestampMs,
  readSqliteFileStatStamp,
  safeRealpath,
  stableShortHash,
  type AdapterNormalizeOptions,
  type CanonicalEditAttribution,
  type CanonicalTrajectoryBatch,
  type CanonicalTrajectoryItem,
  type CanonicalTrajectorySession,
  type CanonicalTrajectoryTurn,
  type FileStatStamp,
  type ObservedRunBundle,
  type TrajectoryItemKind,
  type TrajectorySessionStatus,
} from "./adapter-shared.ts"
import {
  distillPromptAnchor,
  distillTurnAnchor,
  extractDeliverableCitations,
  extractScopePaths,
  mintDeterministicDispatchId,
  type DistilledTurnAnchor,
  type ObservedTaskDispatch,
} from "./loop-synthesizer.ts"
import {
  MAX_ASSISTANT_SUMMARY_CHARS,
  classifySubagentOutcome,
  cleanAssistantOutcomeSummary,
  cleanAssistantOutcomeText,
} from "./opencode-subagent-io.ts"
import { queryExternalSqliteReadOnly } from "./readonly-sqlite.ts"

export interface ObserveT3CodeDbOptions {
  readonly projectRoot?: string
  readonly projectId?: string
  readonly projectIdsByRoot?: ReadonlyMap<string, string>
  readonly nowMs?: number
  readonly headSha?: string | null
  readonly headShaByProjectId?: ReadonlyMap<string, string | null>
  readonly includeBatch?: boolean
  readonly previousStat?: FileStatStamp
}

export interface T3CodeObservationResult extends ObservedRunBundle {
  readonly dbPath: string
  readonly exists: boolean
  readonly fileStat?: FileStatStamp
  readonly skippedUnchanged?: boolean
  readonly batch: CanonicalTrajectoryBatch
  readonly tablesRead: readonly string[]
  readonly turnAnchors: readonly DistilledTurnAnchor[]
  readonly taskDispatches: readonly ObservedTaskDispatch[]
}

interface T3ProjectionInput {
  readonly projects: readonly Record<string, unknown>[]
  readonly threads: readonly Record<string, unknown>[]
  readonly threadSessions: readonly Record<string, unknown>[]
  readonly turns: readonly Record<string, unknown>[]
  readonly messages: readonly Record<string, unknown>[]
  readonly activities: readonly Record<string, unknown>[]
  readonly orchestrationEvents: readonly Record<string, unknown>[]
}

export function defaultT3StateDbPath(homeDirOverride?: string): string {
  const home = homeDirOverride ?? (process.env.HOME?.trim() || homedir())
  return path.join(home, ".t3", "userdata", "statev2.sqlite")
}

function listTables(db: Database): Set<string> {
  const rows = db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>
  return new Set(rows.map((r) => r.name))
}

function listColumns(db: Database, tableName: string): Set<string> {
  const rows = db.query(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>
  return new Set(rows.map((r) => r.name))
}

function selectCols(cols: ReadonlySet<string>, wanted: readonly string[]): string {
  return wanted.map((c) => (cols.has(c) ? c : `NULL AS ${c}`)).join(", ")
}

function mapT3Status(raw: string | null): TrajectorySessionStatus {
  const s = (raw ?? "").trim().toLowerCase()
  if (s === "running" || s === "streaming" || s === "in_progress" || s === "active") return "running"
  if (s === "error" || s === "failed") return "error"
  if (s === "waiting" || s === "approval" || s === "requires_action") return "requires_action"
  if (s === "completed") return "completed"
  return "idle"
}

function mapT3RunStatus(
  status: TrajectorySessionStatus,
  updatedAt: number,
  nowMs: number,
): ExecutionRunStatus {
  const mapped: ExecutionRunStatus =
    status === "requires_action"
      ? "waiting_human"
      : status === "error"
        ? "failed"
        : status === "unknown"
          ? "idle"
          : status
  if (
    (mapped === "running" || mapped === "waiting_human" || mapped === "compacting") &&
    nowMs - updatedAt > ORPHAN_RUNNING_CEILING_MS
  ) {
    return "stale_snapshot"
  }
  return mapped
}

function mapT3ActivityKind(kind: string): TrajectoryItemKind {
  const k = kind.trim().toLowerCase()
  if (k.includes("edit") || k.includes("diff") || k.includes("file.write") || k.includes("checkpoint")) return "diff"
  if (k.includes("permission") || k.includes("approval")) return "permission"
  if (k.includes("subagent") || k.includes("delegate")) return "subagent_spawn"
  if (k.includes("reason") || k.includes("thought")) return "reasoning"
  if (k.includes("compact")) return "compaction"
  return "tool_call"
}

function parseJsonSafe(raw: unknown): unknown {
  if (typeof raw !== "string" || raw.trim().length === 0) return null
  try {
    return JSON.parse(raw)
  } catch {
    // intentional: malformed JSON in T3 projection degrades cleanly to null
    return null
  }
}

function projectT3Snapshot(
  snapshot: T3ProjectionInput,
  options: AdapterNormalizeOptions & {
    readonly projectIdsByRoot?: ReadonlyMap<string, string>
    readonly headShaByProjectId?: ReadonlyMap<string, string | null>
    readonly includeBatch?: boolean
  },
): {
  readonly batch: CanonicalTrajectoryBatch
  readonly bundle: ObservedRunBundle
  readonly turnAnchors: readonly DistilledTurnAnchor[]
  readonly taskDispatches: readonly ObservedTaskDispatch[]
} {
  const baseNow = options.nowMs ?? Date.now()
  const includeBatch = options.includeBatch !== false
  let realProjectIdsByRoot: Map<string, string> | null = null
  if (options.projectIdsByRoot && options.projectIdsByRoot.size > 0) {
    realProjectIdsByRoot = new Map<string, string>()
    for (const [root, pid] of options.projectIdsByRoot.entries()) {
      realProjectIdsByRoot.set(safeRealpath(root), pid)
    }
  }

  const projectById = new Map<string, Record<string, unknown>>()
  for (const p of snapshot.projects) {
    const id = asNonEmptyString(p.project_id)
    if (id && !p.deleted_at) projectById.set(id, p)
  }

  const sessionStateByThread = new Map<string, Record<string, unknown>>()
  for (const tsRow of snapshot.threadSessions) {
    const tid = asNonEmptyString(tsRow.thread_id)
    if (tid) sessionStateByThread.set(tid, tsRow)
  }

  const sessions: CanonicalTrajectorySession[] = []
  const runs: ExecutionRunRecord[] = []
  const worktreeByThread = new Map<string, string>()
  const runIdByThread = new Map<string, string>()
  const projectIdByThread = new Map<string, string>()
  const headShaByThread = new Map<string, string | null>()
  const threadIdSet = new Set<string>()

  for (const th of snapshot.threads) {
    if (th.deleted_at) continue
    const threadId = asNonEmptyString(th.thread_id)
    if (!threadId) continue
    threadIdSet.add(threadId)

    const proj = projectById.get(asNonEmptyString(th.project_id) ?? "")
    const rawProjRoot = asNonEmptyString(proj?.workspace_root) ?? options.projectRoot
    const cleanRoot = rawProjRoot === "/" ? "/" : safeRealpath(rawProjRoot)
    const rawWorktreeRoot = asNonEmptyString(th.worktree_path) ?? rawProjRoot
    const worktreeRoot = rawWorktreeRoot === "/" ? "/" : safeRealpath(rawWorktreeRoot)
    worktreeByThread.set(threadId, worktreeRoot)

    const runtime = sessionStateByThread.get(threadId)
    const rawUpdatedSource = runtime?.updated_at ?? th.updated_at
    const hasExplicitUpdated =
      rawUpdatedSource !== null && rawUpdatedSource !== undefined && String(rawUpdatedSource).trim().length > 0
    const explicitUpdatedMs = hasExplicitUpdated ? parseTimestampMs(rawUpdatedSource, Number.NaN) : null
    const updatedAtCorrupt =
      explicitUpdatedMs !== null &&
      (!Number.isFinite(explicitUpdatedMs) ||
        Math.trunc(explicitUpdatedMs) < MIN_VALID_EPOCH_MS ||
        Math.trunc(explicitUpdatedMs) > baseNow + MAX_FUTURE_EPOCH_SKEW_MS)
    const rawUpdated =
      explicitUpdatedMs !== null && Number.isFinite(explicitUpdatedMs) ? explicitUpdatedMs : baseNow
    const updatedAt = clampValidEpochMs(rawUpdated, baseNow, baseNow)
    const rawCreated = parseTimestampMs(th.created_at, updatedAt)
    const createdAt = Math.min(clampValidEpochMs(rawCreated, updatedAt, baseNow), updatedAt)
    const sessionStatus = mapT3Status(asNonEmptyString(runtime?.status))
    const runStatus =
      updatedAtCorrupt &&
      (sessionStatus === "running" || sessionStatus === "requires_action" || sessionStatus === "compacting")
        ? "stale_snapshot"
        : mapT3RunStatus(sessionStatus, updatedAt, baseNow)
    const modelRef = asNonEmptyString(th.model) ?? asNonEmptyString(proj?.default_model)
    const nativeUri = `t3code://thread/${threadId}`
    const runId = deriveRunId("t3code", nativeUri)
    const projectId =
      realProjectIdsByRoot?.get(cleanRoot) ??
      options.projectIdsByRoot?.get(cleanRoot) ??
      options.projectId ??
      deriveProjectIdForRoot(cleanRoot)
    const runHeadSha = options.headShaByProjectId?.get(projectId) ?? options.headSha ?? null

    runIdByThread.set(threadId, runId)
    projectIdByThread.set(threadId, projectId)
    headShaByThread.set(threadId, runHeadSha)

    if (includeBatch) {
      sessions.push({
        sessionUri: `hm://trajectory/t3code/${threadId}`,
        sessionId: threadId,
        rootSessionId: threadId,
        parentSessionId: null,
        depth: 0,
        harness: "t3code",
        driver: "t3_statev2",
        nativeSessionRef: asNonEmptyString(runtime?.provider_session_id) ?? threadId,
        nativeParentRef: null,
        projectRoot: cleanRoot,
        worktreeRoot,
        branch: asNonEmptyString(th.branch),
        modelRef,
        status: sessionStatus,
        createdAt,
        updatedAt,
      })
    }

    runs.push({
      run_id: runId,
      project_id: projectId,
      work_unit_id: null,
      root_run_id: runId,
      parent_run_id: null,
      supersedes_run_id: null,
      depth: 0,
      harness: "t3code",
      driver: "t3_statev2",
      mode: "interactive",
      role: "lead",
      model_ref: modelRef,
      worktree_id: null,
      title: asNonEmptyString(th.title) ?? threadId,
      status: runStatus,
      native_uri: nativeUri,
      start_head_sha: runHeadSha,
      last_head_sha: runHeadSha,
      step_count: 0,
      tok_in: 0,
      tok_cache_read: 0,
      tok_out: 0,
      started_at: createdAt,
      last_active_at: updatedAt,
    })
  }

  if (runs.length === 0) {
    return {
      batch: { sessions: [], turns: [], items: [], editAttributions: [] },
      bundle: { runs: [], foreignRunLinks: [], compactionEpochs: [], graphEdges: [], deltas: [], warnings: [] },
      turnAnchors: [],
      taskDispatches: [],
    }
  }

  const turns: CanonicalTrajectoryTurn[] = []
  const turnUriByThreadAndId = new Map<string, { readonly turnUri: string; readonly turnIndex: number }>()
  const nextTurnIndexByThread = new Map<string, number>()
  const turnCountByThread = new Map<string, number>()
  const ordByTurn = new Map<string, number>()
  const items: CanonicalTrajectoryItem[] = []
  const editAttributions: CanonicalEditAttribution[] = []
  const compactionEpochs: CompactionEpochRecord[] = []
  const epochSeqByRun = new Map<string, number>()

  const nextOrdinal = (turnUri: string): number => {
    const next = (ordByTurn.get(turnUri) ?? 0) + 1
    ordByTurn.set(turnUri, next)
    return next
  }

  for (const t of snapshot.turns) {
    const threadId = asNonEmptyString(t.thread_id)
    if (!threadId || !threadIdSet.has(threadId)) continue
    turnCountByThread.set(threadId, (turnCountByThread.get(threadId) ?? 0) + 1)

    const nativeTurnId = asNonEmptyString(t.turn_id) ?? (t.row_id !== undefined ? `row_${String(t.row_id)}` : null)
    const seqFallback = nextTurnIndexByThread.get(threadId) ?? 0
    const rawCount =
      typeof t.checkpoint_turn_count === "number" && Number.isFinite(t.checkpoint_turn_count)
        ? Math.max(0, Math.floor(t.checkpoint_turn_count) - 1)
        : seqFallback
    const turnIndex = rawCount >= seqFallback ? rawCount : seqFallback
    nextTurnIndexByThread.set(threadId, turnIndex + 1)

    const turnKey = nativeTurnId ?? `t${turnIndex}`
    const turnUri = `hm://trajectory/t3code/${threadId}/turn/${turnKey}`
    const startedAt = clampValidEpochMs(parseTimestampMs(t.started_at ?? t.requested_at, baseNow), baseNow, baseNow)
    const endedAt = t.completed_at
      ? Math.max(startedAt, clampValidEpochMs(parseTimestampMs(t.completed_at, startedAt), startedAt, baseNow))
      : null
    const stopReason = asNonEmptyString(t.state)

    if (includeBatch) {
      turns.push({
        turnUri,
        sessionId: threadId,
        turnIndex,
        nativeTurnId,
        stopReason,
        startedAt,
        endedAt,
      })
      if (nativeTurnId) turnUriByThreadAndId.set(`${threadId}\0${nativeTurnId}`, { turnUri, turnIndex })
    }

    const worktreeRoot = worktreeByThread.get(threadId) ?? options.projectRoot
    const checkpointRef = asNonEmptyString(t.checkpoint_ref)
    const parsedFiles = includeBatch || checkpointRef ? parseJsonSafe(t.checkpoint_files_json) : null
    const touchedPaths: string[] = []
    if (Array.isArray(parsedFiles)) {
      for (const f of parsedFiles) {
        const rawPath =
          typeof f === "string"
            ? f
            : isPlainRecord(f)
              ? (asNonEmptyString(f.path) ?? asNonEmptyString(f.filePath) ?? asNonEmptyString(f.relPath))
              : null
        const relPath = normalizeObserverPath(rawPath, worktreeRoot, options.projectRoot)
        if (!relPath) continue
        touchedPaths.push(relPath)
        if (includeBatch) {
          const op = isPlainRecord(f)
            ? mapEditOp(asNonEmptyString(f.op) ?? asNonEmptyString(f.status) ?? asNonEmptyString(f.kind))
            : "modify"
          const sha = isPlainRecord(f) ? (asNonEmptyString(f.sha256) ?? asNonEmptyString(f.afterSha256)) : null
          editAttributions.push({
            attributionId: `attr:t3code:${stableShortHash(`${threadId}|${turnKey}|${relPath}|${op}|${checkpointRef ?? ""}`)}`,
            sessionId: threadId,
            turnUri,
            turnIndex,
            callId: nativeTurnId,
            relPath,
            op,
            beforeSha256: null,
            afterSha256: sha,
            diskSha256: null,
            attributionKind: "agent",
            proofRule: checkpointRef ? "git_patch" : "ledger",
            hiddenCheckpointRef: checkpointRef,
            createdAt: endedAt ?? startedAt,
          })
        }
      }
    }

    if (checkpointRef) {
      const runId = runIdByThread.get(threadId)
      const projectId = projectIdByThread.get(threadId)
      if (runId && projectId) {
        const seq = epochSeqByRun.get(runId) ?? 0
        epochSeqByRun.set(runId, seq + 1)
        compactionEpochs.push({
          epoch_id: mintEpochId(runId, seq),
          run_id: runId,
          project_id: projectId,
          seq,
          kind: "checkpoint",
          git_head_sha: headShaByThread.get(threadId) ?? "",
          worktree_tree_sha: checkpointRef,
          summary_md: `T3 turn ${turnKey} checkpoint (${touchedPaths.length} file${touchedPaths.length === 1 ? "" : "s"})`,
          touched_paths_json: JSON.stringify(touchedPaths),
          decisions_json: "[]",
          open_blockers_json: "[]",
          raw_source_ref: `t3code://thread/${threadId}/turn/${turnKey}`,
          created_at: endedAt ?? startedAt,
        })
      }
    }
  }

  const enrichedRuns = runs.map((run) => {
    const sid = run.native_uri.slice("t3code://thread/".length)
    return { ...run, step_count: turnCountByThread.get(sid) ?? 0 }
  })

  if (!includeBatch) {
    return {
      batch: { sessions: [], turns: [], items: [], editAttributions: [] },
      bundle: {
        runs: enrichedRuns,
        foreignRunLinks: [],
        compactionEpochs,
        graphEdges: [],
        deltas: [],
        warnings: [],
      },
      turnAnchors: [],
      taskDispatches: [],
    }
  }

  for (const m of snapshot.messages) {
    const threadId = asNonEmptyString(m.thread_id)
    const messageId = asNonEmptyString(m.message_id)
    if (!threadId || !messageId || !threadIdSet.has(threadId)) continue
    const nativeTurnId = asNonEmptyString(m.turn_id)
    const turnRef = nativeTurnId ? turnUriByThreadAndId.get(`${threadId}\0${nativeTurnId}`) : undefined
    const turnUri = turnRef?.turnUri ?? `hm://trajectory/t3code/${threadId}/turn/default`
    const turnIndex = turnRef?.turnIndex ?? 0
    const role = (asNonEmptyString(m.role) ?? "assistant").toLowerCase()
    const text = typeof m.text === "string" ? m.text : ""
    const ts = clampValidEpochMs(parseTimestampMs(m.created_at ?? m.updated_at, baseNow), baseNow, baseNow)

    items.push({
      itemUri: `hm://trajectory/t3code/${threadId}/item/msg:${messageId}`,
      sessionId: threadId,
      turnUri,
      turnIndex,
      ordinal: nextOrdinal(turnUri),
      itemKind: role === "user" ? "user" : "assistant",
      callId: messageId,
      toolName: null,
      status: m.is_streaming === 1 ? "inProgress" : "completed",
      targetPath: null,
      summary: excerptText(text || `[${role} message]`, 160),
      payloadBlobSha: text ? sha256Hex(text) : null,
      rawSourceRef: "t3_statev2:projection_thread_messages",
      createdAt: ts,
    })
  }

  for (const act of snapshot.activities) {
    const threadId = asNonEmptyString(act.thread_id)
    const activityId = asNonEmptyString(act.activity_id)
    if (!threadId || !activityId || !threadIdSet.has(threadId)) continue
    const nativeTurnId = asNonEmptyString(act.turn_id)
    const turnRef = nativeTurnId ? turnUriByThreadAndId.get(`${threadId}\0${nativeTurnId}`) : undefined
    const turnUri = turnRef?.turnUri ?? `hm://trajectory/t3code/${threadId}/turn/default`
    const turnIndex = turnRef?.turnIndex ?? 0
    const kind = asNonEmptyString(act.kind) ?? "activity"
    const summary = asNonEmptyString(act.summary) ?? kind
    const payload = parseJsonSafe(act.payload_json)
    const payloadRec = isPlainRecord(payload) ? payload : {}
    const worktreeRoot = worktreeByThread.get(threadId) ?? options.projectRoot
    const relPath = normalizeObserverPath(
      asNonEmptyString(payloadRec.filePath) ?? asNonEmptyString(payloadRec.path) ?? asNonEmptyString(payloadRec.file_path),
      worktreeRoot,
      options.projectRoot,
    )
    const ts = clampValidEpochMs(parseTimestampMs(act.created_at, baseNow), baseNow, baseNow)

    items.push({
      itemUri: `hm://trajectory/t3code/${threadId}/item/act:${activityId}`,
      sessionId: threadId,
      turnUri,
      turnIndex,
      ordinal: nextOrdinal(turnUri),
      itemKind: mapT3ActivityKind(kind),
      callId: activityId,
      toolName: kind,
      status: asNonEmptyString(act.tone) === "error" ? "failed" : "completed",
      targetPath: relPath,
      summary: excerptText(summary, 160),
      payloadBlobSha: sha256Hex(String(act.payload_json ?? "{}")),
      rawSourceRef: "t3_statev2:projection_thread_activities",
      createdAt: ts,
    })

    if (relPath && mapT3ActivityKind(kind) === "diff") {
      const op = mapEditOp(asNonEmptyString(payloadRec.op) ?? asNonEmptyString(payloadRec.changeType))
      editAttributions.push({
        attributionId: `attr:t3code:act:${stableShortHash(`${threadId}|${activityId}|${relPath}|${op}`)}`,
        sessionId: threadId,
        turnUri,
        turnIndex,
        callId: activityId,
        relPath,
        op,
        beforeSha256: null,
        afterSha256: asNonEmptyString(payloadRec.sha256),
        diskSha256: null,
        attributionKind: "agent",
        proofRule: "ledger",
        createdAt: ts,
      })
    }
  }

  for (const oe of snapshot.orchestrationEvents) {
    const threadId = asNonEmptyString(oe.stream_id)
    const eventId = asNonEmptyString(oe.event_id)
    if (!threadId || !eventId || !threadIdSet.has(threadId)) continue
    const payload = parseJsonSafe(oe.payload_json)
    const payloadRec = isPlainRecord(payload) ? payload : {}
    const nativeTurnId = asNonEmptyString(payloadRec.turnId)
    const turnRef = nativeTurnId ? turnUriByThreadAndId.get(`${threadId}\0${nativeTurnId}`) : undefined
    const turnUri = turnRef?.turnUri ?? `hm://trajectory/t3code/${threadId}/turn/default`
    const turnIndex = turnRef?.turnIndex ?? 0
    const eventType = asNonEmptyString(oe.event_type) ?? "orchestration_event"
    const summary = asNonEmptyString(payloadRec.summary) ?? eventType
    const ts = clampValidEpochMs(parseTimestampMs(oe.occurred_at, baseNow), baseNow, baseNow)

    items.push({
      itemUri: `hm://trajectory/t3code/${threadId}/item/oe:${eventId}`,
      sessionId: threadId,
      turnUri,
      turnIndex,
      ordinal: nextOrdinal(turnUri),
      itemKind: eventType.includes("completed") ? "assistant" : "tool_call",
      callId: eventId,
      toolName: eventType,
      status: "completed",
      targetPath: null,
      summary: `${eventType}: ${excerptText(summary, 120)}`,
      payloadBlobSha: sha256Hex(String(oe.payload_json ?? "{}")),
      rawSourceRef: "t3_statev2:orchestration_events",
      createdAt: ts,
    })
  }

  const turnAnchors: DistilledTurnAnchor[] = []
  const taskDispatches: ObservedTaskDispatch[] = []
  const messagesByThread = new Map<
    string,
    Array<{ readonly id: string; readonly turnId: string | null; readonly role: string; readonly text: string; readonly ts: number }>
  >()
  for (const m of snapshot.messages) {
    const threadId = asNonEmptyString(m.thread_id)
    const messageId = asNonEmptyString(m.message_id)
    if (!threadId || !messageId || !threadIdSet.has(threadId)) continue
    const list = messagesByThread.get(threadId) ?? []
    list.push({
      id: messageId,
      turnId: asNonEmptyString(m.turn_id),
      role: (asNonEmptyString(m.role) ?? "assistant").toLowerCase(),
      text: typeof m.text === "string" ? m.text : "",
      ts: clampValidEpochMs(parseTimestampMs(m.created_at ?? m.updated_at, baseNow), baseNow, baseNow),
    })
    messagesByThread.set(threadId, list)
  }

  for (const [threadId, msgs] of messagesByThread.entries()) {
    const runId = runIdByThread.get(threadId)
    const projectId = projectIdByThread.get(threadId) ?? null
    if (!runId) continue
    let turnSeq = 0
    for (let i = 0; i < msgs.length; i += 1) {
      const msg = msgs[i]!
      if (msg.role !== "user") continue
      const userText = msg.text.trim()
      if (!userText) continue
      turnSeq += 1
      const assistantTexts: string[] = []
      let endedAt: number | null = null
      for (let j = i + 1; j < msgs.length; j += 1) {
        const next = msgs[j]!
        if (next.role === "user") break
        if (next.role === "assistant") {
          assistantTexts.push(next.text)
          endedAt = next.ts
        }
      }
      const assistantSummary = cleanAssistantOutcomeSummary(assistantTexts, MAX_ASSISTANT_SUMMARY_CHARS)
      const durationMs = endedAt !== null ? Math.max(0, endedAt - msg.ts) : 0
      turnAnchors.push(
        distillTurnAnchor({
          sessionId: threadId,
          runId,
          messageId: msg.id,
          turnSeq,
          displayText: userText,
          attachments: [],
          comments: [],
          agentNames: ["lead"],
          skillNames: [],
          assistantOutcomeSummary: assistantSummary,
          startedAt: msg.ts,
          endedAt,
          durationMs,
          projectId,
        }),
      )
    }
  }

  for (const act of snapshot.activities) {
    const threadId = asNonEmptyString(act.thread_id)
    const activityId = asNonEmptyString(act.activity_id)
    if (!threadId || !activityId || !threadIdSet.has(threadId)) continue
    const kind = asNonEmptyString(act.kind) ?? ""
    if (mapT3ActivityKind(kind) !== "subagent_spawn") continue
    const runId = runIdByThread.get(threadId)
    if (!runId) continue
    const payload = parseJsonSafe(act.payload_json)
    const payloadRec = isPlainRecord(payload) ? payload : {}
    const worktreeRoot = worktreeByThread.get(threadId) ?? options.projectRoot
    const role = asNonEmptyString(payloadRec.role) ?? asNonEmptyString(payloadRec.agent) ?? "subagent"
    const taskTitle = asNonEmptyString(act.summary) ?? asNonEmptyString(payloadRec.title) ?? role
    const rawPrompt = asNonEmptyString(payloadRec.prompt) ?? asNonEmptyString(payloadRec.task) ?? taskTitle
    const outputText = asNonEmptyString(payloadRec.output) ?? asNonEmptyString(payloadRec.summary) ?? ""
    const citations = extractDeliverableCitations(outputText, 12, worktreeRoot)
    const rawStatus = asNonEmptyString(act.tone) === "error" ? "failed" : "completed"
    const { reportedOutcome, verifiedOutcome } = classifySubagentOutcome({
      rawStatus,
      outputText,
      deliverableCitationsCount: citations.length,
    })
    const ts = clampValidEpochMs(parseTimestampMs(act.created_at, baseNow), baseNow, baseNow)
    const turnRef = asNonEmptyString(act.turn_id)
      ? turnUriByThreadAndId.get(`${threadId}\0${asNonEmptyString(act.turn_id)}`)
      : undefined
    const turnSeq = (turnRef?.turnIndex ?? 0) + 1
    taskDispatches.push({
      dispatchId: mintDeterministicDispatchId(runId, turnSeq, activityId),
      projectId: projectIdByThread.get(threadId) ?? null,
      parentRunId: runId,
      parentSessionId: threadId,
      turnSeq,
      childRunId: null,
      childSessionId: asNonEmptyString(payloadRec.childSessionId) ?? asNonEmptyString(payloadRec.subagentId),
      workflowLoopId: null,
      role,
      modelRef: asNonEmptyString(payloadRec.model),
      taskTitle: scrubPortableText(taskTitle, { allowSecretOnly: true }),
      taskPromptAnchor: distillPromptAnchor(rawPrompt),
      scopePaths: extractScopePaths([rawPrompt, taskTitle], [], worktreeRoot),
      reportedOutcome,
      verifiedOutcome,
      commitShas: [],
      deliverableCardPath: null,
      deliverableSummary: outputText ? (cleanAssistantOutcomeText(outputText, 400) ?? "") : "",
      deliverableCitations: citations,
      invokedSkills: [],
      startedAt: ts,
      endedAt: ts,
      durationMs: 0,
    })
  }

  return {
    batch: { sessions, turns, items, editAttributions },
    bundle: {
      runs: enrichedRuns,
      foreignRunLinks: [],
      compactionEpochs,
      graphEdges: [],
      deltas: [],
      warnings: [],
      turnAnchors,
    },
    turnAnchors,
    taskDispatches,
  }
}

export function observeT3CodeDb(
  dbPath = defaultT3StateDbPath(),
  options: ObserveT3CodeDbOptions = {},
): T3CodeObservationResult {
  assertExternalPathAllowed(dbPath, "t3StateDbPath")
  if (!existsSync(dbPath)) {
    return {
      dbPath,
      exists: false,
      skippedUnchanged: false,
      batch: { sessions: [], turns: [], items: [], editAttributions: [] },
      tablesRead: [],
      turnAnchors: [],
      taskDispatches: [],
      runs: [],
      foreignRunLinks: [],
      compactionEpochs: [],
      graphEdges: [],
      deltas: [],
      warnings: [],
    }
  }

  const fileStat = readSqliteFileStatStamp(dbPath) ?? undefined
  if (options.previousStat && fileStat && isSameFileStatStamp(options.previousStat, fileStat)) {
    return {
      dbPath,
      exists: true,
      fileStat,
      skippedUnchanged: true,
      batch: { sessions: [], turns: [], items: [], editAttributions: [] },
      tablesRead: [],
      turnAnchors: [],
      taskDispatches: [],
      runs: [],
      foreignRunLinks: [],
      compactionEpochs: [],
      graphEdges: [],
      deltas: [],
      warnings: [],
    }
  }

  const includeBatch = options.includeBatch !== false
  return queryExternalSqliteReadOnly(dbPath, (db) => {
    db.exec("PRAGMA query_only = ON;")
    const tables = listTables(db)
    const tablesRead: string[] = []

    const readTable = (name: string, wantedCols: readonly string[], orderBy?: string): Record<string, unknown>[] => {
      if (!tables.has(name)) return []
      const cols = listColumns(db, name)
      if (cols.size === 0) return []
      tablesRead.push(name)
      const orderClause = orderBy && cols.has(orderBy) ? ` ORDER BY ${orderBy} ASC` : ""
      return db.query(`SELECT ${selectCols(cols, wantedCols)} FROM ${name}${orderClause}`).all() as Record<string, unknown>[]
    }

    const snapshot: T3ProjectionInput = {
      projects: readTable(
        "projection_projects",
        ["project_id", "title", "workspace_root", "default_model", "created_at", "updated_at", "deleted_at"],
        "created_at",
      ),
      threads: readTable(
        "projection_threads",
        ["thread_id", "project_id", "title", "model", "branch", "worktree_path", "latest_turn_id", "created_at", "updated_at", "deleted_at"],
        "created_at",
      ),
      threadSessions: readTable("projection_thread_sessions", [
        "thread_id",
        "status",
        "provider_name",
        "provider_session_id",
        "provider_thread_id",
        "active_turn_id",
        "last_error",
        "updated_at",
      ]),
      turns: readTable(
        "projection_turns",
        [
          "row_id",
          "thread_id",
          "turn_id",
          "pending_message_id",
          "assistant_message_id",
          "state",
          "requested_at",
          "started_at",
          "completed_at",
          "checkpoint_turn_count",
          "checkpoint_ref",
          "checkpoint_status",
          "checkpoint_files_json",
        ],
        "row_id",
      ),
      messages: includeBatch
        ? readTable(
            "projection_thread_messages",
            ["message_id", "thread_id", "turn_id", "role", "text", "is_streaming", "created_at", "updated_at"],
            "created_at",
          )
        : [],
      activities: includeBatch
        ? readTable(
            "projection_thread_activities",
            ["activity_id", "thread_id", "turn_id", "tone", "kind", "summary", "payload_json", "created_at"],
            "created_at",
          )
        : [],
      orchestrationEvents: includeBatch
        ? readTable(
            "orchestration_events",
            ["sequence", "event_id", "aggregate_kind", "stream_id", "stream_version", "event_type", "occurred_at", "actor_kind", "payload_json"],
            "sequence",
          )
        : [],
    }

    const projected = projectT3Snapshot(snapshot, {
      projectRoot: options.projectRoot ?? process.cwd(),
      projectId: options.projectId,
      projectIdsByRoot: options.projectIdsByRoot,
      headSha: options.headSha,
      headShaByProjectId: options.headShaByProjectId,
      includeBatch,
      nowMs: options.nowMs,
    })

    return {
      dbPath,
      exists: true,
      fileStat,
      skippedUnchanged: false,
      batch: projected.batch,
      tablesRead,
      ...projected.bundle,
      turnAnchors: projected.turnAnchors,
      taskDispatches: projected.taskDispatches,
    }
  })
}
