import type { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import path from "node:path"
import {
  decodeStewardKvKey,
  parseStewardKvRecord,
  type StewardAuthStateRecord,
  type StewardCatalogEvidenceRecord,
  type StewardKvRecord,
} from "../../../packages/acp-contract/index.ts"
import type { ExecutionRunRecord } from "../../core/index.ts"
import {
  assertExternalPathAllowed,
  asNonEmptyString,
  deriveRunId,
  excerptText,
  isPlainRecord,
  parseTimestampMs,
  sanitizeModelRef,
  type ObservedAttachmentRef,
  type ObservedTurnComment,
} from "./adapter-shared.ts"
import {
  distillPromptAnchor,
  distillTurnAnchor,
  extractDeliverableCitations,
  extractScopePaths,
  mintDeterministicDispatchId,
  stripSkillContentXml,
  type DistilledTurnAnchor,
  type ObservedTaskDispatch,
} from "./loop-synthesizer.ts"
import { queryExternalSqliteReadOnly } from "./readonly-sqlite.ts"

interface RawKvRow {
  readonly key: string
  readonly value: string
  readonly time_created: number | null
  readonly time_updated: number | null
}

interface RawScalarBindingKvRow {
  readonly key: string
  readonly time_created: number | null
  readonly time_updated: number | null
  readonly version: unknown
  readonly child_session_id: unknown
  readonly foreign_session_id: unknown
  readonly foreign_session_id_alt: unknown
  readonly harness: unknown
  readonly turn: unknown
  readonly phase: unknown
  readonly digest: unknown
  readonly foreign_ack_type: string | null
  readonly ack_turn: unknown
  readonly ack_stop_reason: unknown
  readonly serving_witness_type: string | null
  readonly witness_model: unknown
  readonly witness_serving_model: unknown
  readonly witness_observed_at: unknown
  readonly witness_at: unknown
  readonly model: unknown
  readonly parent_session_id: unknown
  readonly parent_session_id_alt: unknown
  readonly recovered_at: unknown
  readonly creation_admission: unknown
  readonly creation_refusal: unknown
  readonly foreign_executed_type: string | null
}

export interface RawBindingInfo {
  readonly foreignSessionId: string
  readonly harness: string
  readonly model: string | null
  readonly phase: string | null
  readonly observedAt: number
  readonly rawKey: string
  readonly parentSessionId: string | null
}

export interface RawForeignIndexEntry {
  readonly harness: string
  readonly foreignSessionId: string
  readonly childSessionId: string
  readonly rawKey: string
  readonly observedAt: number
}

interface RawTurnMessageRow {
  readonly id: string
  readonly session_id: string
  readonly type: string
  readonly seq: number
  readonly time_created: number
  readonly time_updated: number
  readonly display_text: string | null
  readonly fallback_text: string | null
  readonly source: string | null
  readonly meta_agent: string | null
  readonly attachments_json: string | null
  readonly comments_json: string | null
  readonly agents_json: string | null
  readonly skills_names_json: string | null
}

interface RawSkillPartRow {
  readonly session_id: string
  readonly skill_name: string | null
}

const SQL_IN_CHUNK_SIZE = 500
const MAX_DISPLAY_TEXT_CHARS = 2_000
const MAX_ASSISTANT_SUMMARY_CHARS = 320

function parseJsonSafe(raw: string | null | undefined): Record<string, unknown> | null {
  if (typeof raw !== "string" || raw.trim().length === 0) return null
  try {
    const parsed = JSON.parse(raw)
    return isPlainRecord(parsed) ? parsed : null
  } catch {
    // intentional: malformed message JSON degrades cleanly to null
    return null
  }
}

function extractAttachmentsFromJson(rawJson: string | null): ObservedAttachmentRef[] {
  if (!rawJson) return []
  let rawList: unknown
  try {
    rawList = JSON.parse(rawJson)
  } catch {
    // intentional: malformed attachments JSON degrades cleanly
    return []
  }
  if (!Array.isArray(rawList)) return []
  const out: ObservedAttachmentRef[] = []
  const seen = new Set<string>()
  for (const item of rawList) {
    if (!isPlainRecord(item)) continue
    const attPath = asNonEmptyString(item.path) ?? asNonEmptyString(item.url)
    const name = asNonEmptyString(item.name) ?? asNonEmptyString(item.filename) ?? (attPath ? attPath.split("/").pop() ?? "attachment" : null)
    if (!name) continue
    const mime = asNonEmptyString(item.mime) ?? asNonEmptyString(item.mimeType)
    const key = `${name}\0${attPath ?? ""}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ name, mime, path: attPath })
  }
  return out
}

function extractCommentsFromJson(rawJson: string | null): ObservedTurnComment[] {
  if (!rawJson) return []
  let rawList: unknown
  try {
    rawList = JSON.parse(rawJson)
  } catch {
    // intentional: malformed comments JSON degrades cleanly
    return []
  }
  if (!Array.isArray(rawList)) return []
  const out: ObservedTurnComment[] = []
  for (const item of rawList) {
    if (typeof item === "string") {
      const clean = asNonEmptyString(item)
      if (clean) out.push({ label: null, text: excerptText(clean, 240) })
      continue
    }
    if (!isPlainRecord(item)) continue
    const text = asNonEmptyString(item.text) ?? asNonEmptyString(item.body) ?? asNonEmptyString(item.summary)
    if (!text) continue
    const label = asNonEmptyString(item.label) ?? asNonEmptyString(item.kind) ?? asNonEmptyString(item.title)
    out.push({ label, text: excerptText(text, 240) })
  }
  return out
}

function extractNamedListFromJson(rawJson: string | null): string[] {
  if (!rawJson) return []
  let rawList: unknown
  try {
    rawList = JSON.parse(rawJson)
  } catch {
    // intentional: malformed JSON array degrades cleanly
    return []
  }
  if (!Array.isArray(rawList)) return []
  const names: string[] = []
  const seen = new Set<string>()
  for (const entry of rawList) {
    const name = typeof entry === "string" ? asNonEmptyString(entry) : isPlainRecord(entry) ? asNonEmptyString(entry.name) : null
    if (!name || seen.has(name)) continue
    seen.add(name)
    names.push(name)
  }
  return names
}

function extractInlineAttachedFiles(rawText: string, existing: ObservedAttachmentRef[]): ObservedAttachmentRef[] {
  const seen = new Set(existing.map((a) => `${a.name}\0${a.path ?? ""}`))
  const out = [...existing]
  for (const m of rawText.matchAll(/Attached file:\s*`([^`]+)`/gi)) {
    const rawPath = m[1]?.trim()
    if (!rawPath) continue
    const name = path.basename(rawPath) || rawPath
    const key = `${name}\0${rawPath}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ name, mime: null, path: rawPath })
  }
  return out
}

export function extractOpenCodeTurnAnchorsFromDb(
  db: Database,
  sessionIds: readonly string[],
  sessionIdToRunId: ReadonlyMap<string, string>,
  options: { readonly projectIdBySessionId?: ReadonlyMap<string, string> } = {},
): DistilledTurnAnchor[] {
  if (sessionIds.length === 0) return []

  const messageRows: RawTurnMessageRow[] = []
  const skillPartNamesBySession = new Map<string, Set<string>>()

  for (let offset = 0; offset < sessionIds.length; offset += SQL_IN_CHUNK_SIZE) {
    const chunk = sessionIds.slice(offset, offset + SQL_IN_CHUNK_SIZE)
    const placeholders = chunk.map(() => "?").join(", ")
    // Project scalar/bounded fields in SQLite so 60 KB skills[].text XML bodies never enter JS heap
    const rows = db
      .query(
        `SELECT id, session_id, type, seq, time_created, time_updated,
                CASE WHEN json_valid(data) = 1 THEN json_extract(data, '$.metadata.displayText') END AS display_text,
                CASE WHEN json_valid(data) = 1 THEN substr(COALESCE(json_extract(data, '$.text'), ''), 1, 2400) END AS fallback_text,
                CASE WHEN json_valid(data) = 1 THEN json_extract(data, '$.metadata.source') END AS source,
                CASE WHEN json_valid(data) = 1 THEN json_extract(data, '$.metadata.agent') END AS meta_agent,
                CASE WHEN json_valid(data) = 1 THEN json_extract(data, '$.metadata.attachments') END AS attachments_json,
                CASE WHEN json_valid(data) = 1 THEN json_extract(data, '$.metadata.comments') END AS comments_json,
                CASE WHEN json_valid(data) = 1 THEN json_extract(data, '$.agents') END AS agents_json,
                CASE WHEN json_valid(data) = 1 AND json_type(data, '$.skills') = 'array'
                     THEN (SELECT json_group_array(json_extract(value, '$.name')) FROM json_each(data, '$.skills'))
                END AS skills_names_json
         FROM session_message
         WHERE session_id IN (${placeholders}) AND type IN ('user', 'assistant')
         ORDER BY session_id ASC, seq ASC`,
      )
      .all(...chunk) as RawTurnMessageRow[]
    messageRows.push(...rows)

    const skillParts = db
      .query(
        `SELECT session_id,
                COALESCE(json_extract(data, '$.state.input.id'), json_extract(data, '$.state.input.name')) AS skill_name
         FROM session_part
         WHERE session_id IN (${placeholders})
           AND type = 'tool'
           AND json_valid(data) = 1
           AND json_extract(data, '$.name') = 'skill'`,
      )
      .all(...chunk) as RawSkillPartRow[]
    for (const sp of skillParts) {
      const skillName = asNonEmptyString(sp.skill_name)
      if (!skillName) continue
      let set = skillPartNamesBySession.get(sp.session_id)
      if (!set) {
        set = new Set<string>()
        skillPartNamesBySession.set(sp.session_id, set)
      }
      set.add(skillName)
    }
  }

  const bySession = new Map<string, RawTurnMessageRow[]>()
  for (const row of messageRows) {
    let arr = bySession.get(row.session_id)
    if (!arr) {
      arr = []
      bySession.set(row.session_id, arr)
    }
    arr.push(row)
  }

  const anchors: DistilledTurnAnchor[] = []
  for (const [sessionId, msgs] of bySession.entries()) {
    const runId = sessionIdToRunId.get(sessionId) ?? deriveRunId("opencode", `opencode:${sessionId}`)
    const projectId = options.projectIdBySessionId?.get(sessionId) ?? null
    let turnSeq = 0

    for (let i = 0; i < msgs.length; i += 1) {
      const msg = msgs[i]!
      if (msg.type !== "user") continue

      // Exclude injected hivemind_warmup synthetic messages from TurnAnchors!
      if (asNonEmptyString(msg.source) === "hivemind_warmup") {
        continue
      }

      const rawDisplay =
        asNonEmptyString(msg.display_text) ??
        asNonEmptyString(msg.fallback_text) ??
        ""
      const displayText = stripSkillContentXml(rawDisplay).slice(0, MAX_DISPLAY_TEXT_CHARS)
      const attachments = extractInlineAttachedFiles(rawDisplay, extractAttachmentsFromJson(msg.attachments_json))
      const comments = extractCommentsFromJson(msg.comments_json)

      const agentNames = extractNamedListFromJson(msg.agents_json)
      const metaAgent = asNonEmptyString(msg.meta_agent)
      if (metaAgent && !agentNames.includes(metaAgent)) {
        agentNames.push(metaAgent)
      }

      // Extract ONLY skills[].name — NEVER ingest skills[].text (60 KB XML bloat)!
      const skillNames = extractNamedListFromJson(msg.skills_names_json)
      if (skillNames.length === 0) {
        const partSkills = skillPartNamesBySession.get(sessionId)
        if (partSkills) {
          for (const sn of partSkills) {
            if (!skillNames.includes(sn)) skillNames.push(sn)
          }
        }
      }

      let assistantSummary: string | null = null
      let endedAt: number | null = null
      for (let j = i + 1; j < msgs.length; j += 1) {
        const nextMsg = msgs[j]!
        if (nextMsg.type === "user") break
        if (nextMsg.type === "assistant") {
          const aText = asNonEmptyString(nextMsg.fallback_text)
          if (aText) assistantSummary = excerptText(aText, MAX_ASSISTANT_SUMMARY_CHARS)
          endedAt = Math.max(nextMsg.time_updated || 0, nextMsg.time_created || 0) || null
        }
      }

      turnSeq += 1
      const startedAt = msg.time_created
      const durationMs = endedAt !== null ? Math.max(0, endedAt - startedAt) : 0
      anchors.push(
        distillTurnAnchor({
          sessionId,
          runId,
          messageId: msg.id,
          turnSeq,
          displayText,
          attachments,
          comments,
          agentNames,
          skillNames,
          assistantOutcomeSummary: assistantSummary,
          startedAt,
          endedAt,
          durationMs,
          projectId,
        }),
      )
    }
  }

  return anchors
}

export function extractOpenCodeTurnAnchors(
  dbPath: string,
  options: { readonly sessionIds?: readonly string[]; readonly sinceMs?: number } = {},
): DistilledTurnAnchor[] {
  assertExternalPathAllowed(dbPath, "openCodeDbPath")
  if (!existsSync(dbPath)) return []

  return queryExternalSqliteReadOnly(dbPath, (db) => {
    let targetIds = options.sessionIds ? [...options.sessionIds] : []
    if (targetIds.length === 0) {
      const rows = (
        options.sinceMs !== undefined
          ? db
              .query(
                "SELECT id FROM session_v2 WHERE MAX(time_updated, COALESCE(time_idle, 0), COALESCE(time_busy, 0)) >= ? ORDER BY time_updated DESC LIMIT 500",
              )
              .all(options.sinceMs)
          : db.query("SELECT id FROM session_v2 ORDER BY time_updated DESC LIMIT 500").all()
      ) as Array<{ id: string }>
      targetIds = rows.map((r) => r.id)
    }
    const runMap = new Map<string, string>()
    for (const sid of targetIds) {
      runMap.set(sid, deriveRunId("opencode", `opencode:${sid}`))
    }
    return extractOpenCodeTurnAnchorsFromDb(db, targetIds, runMap)
  })
}

interface RawDispatchPartRow {
  readonly message_id: string
  readonly session_id: string
  readonly ordinal: number
  readonly call_id: string | null
  readonly time_created: number
  readonly time_updated: number
  readonly data: string
}

function extractPartText(state: Record<string, unknown>): string {
  const direct = asNonEmptyString(state.output)
  if (direct) return direct
  if (Array.isArray(state.content)) {
    const parts: string[] = []
    for (const item of state.content) {
      if (isPlainRecord(item)) {
        const txt = asNonEmptyString(item.text)
        if (txt) parts.push(txt)
      }
    }
    return parts.join("\n")
  }
  return ""
}

function resolveTurnSeqForTimestamp(turns: readonly DistilledTurnAnchor[], ts: number): number {
  if (turns.length === 0) return 1
  let best = turns[0]!
  for (const t of turns) {
    if (t.startedAt <= ts) best = t
    else break
  }
  return best.turnSeq
}

export function extractOpenCodeTaskDispatchesFromDb(
  db: Database,
  sessionIds: readonly string[],
  sessionIdToRunId: ReadonlyMap<string, string>,
  runs: readonly ExecutionRunRecord[],
  turnAnchors: readonly DistilledTurnAnchor[],
  options: {
    readonly projectIdBySessionId?: ReadonlyMap<string, string>
    readonly sessionWorkdirById?: ReadonlyMap<string, string>
  } = {},
): ObservedTaskDispatch[] {
  if (sessionIds.length === 0) return []
  const runsById = new Map(runs.map((r) => [r.run_id, r]))
  const turnsBySession = new Map<string, DistilledTurnAnchor[]>()
  for (const t of turnAnchors) {
    const arr = turnsBySession.get(t.sessionId)
    if (arr) arr.push(t)
    else turnsBySession.set(t.sessionId, [t])
  }

  const dispatches: ObservedTaskDispatch[] = []
  const seenChildRuns = new Set<string>()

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
           AND (
             lower(COALESCE(json_extract(data, '$.name'), json_extract(data, '$.tool'), '')) IN (
               'subagent', 'task', 'delegate', 'invoke_subagent', 'agent'
             )
             OR lower(COALESCE(json_extract(data, '$.name'), json_extract(data, '$.tool'), '')) LIKE '%-delegate'
             OR lower(COALESCE(json_extract(data, '$.name'), json_extract(data, '$.tool'), '')) LIKE '%_delegate'
           )
         ORDER BY session_id ASC, time_created ASC, ordinal ASC`,
      )
      .all(...chunk) as RawDispatchPartRow[]

    for (const row of rows) {
      const parsed = parseJsonSafe(row.data)
      if (!parsed) continue
      const state = isPlainRecord(parsed.state) ? parsed.state : null
      if (!state) continue
      const input = isPlainRecord(state.input) ? state.input : {}
      const meta = isPlainRecord(state.metadata) ? state.metadata : {}
      const parentRunId = sessionIdToRunId.get(row.session_id) ?? deriveRunId("opencode", `opencode:${row.session_id}`)
      const workdir = options.sessionWorkdirById?.get(row.session_id)
      const childSessionId =
        asNonEmptyString(input.sessionID) ??
        asNonEmptyString(input.sessionId) ??
        asNonEmptyString(input.childSessionID) ??
        asNonEmptyString(input.childSessionId) ??
        asNonEmptyString(input.task_id) ??
        asNonEmptyString(meta.sessionID) ??
        asNonEmptyString(meta.sessionId) ??
        asNonEmptyString(meta.childSessionId) ??
        asNonEmptyString(meta.conversationId)
      const childRunId = childSessionId ? (sessionIdToRunId.get(childSessionId) ?? null) : null
      if (childRunId) seenChildRuns.add(childRunId)
      const childRun = childRunId ? runsById.get(childRunId) : undefined

      const role =
        asNonEmptyString(input.agent) ??
        asNonEmptyString(input.subagent_type) ??
        asNonEmptyString(input.role) ??
        childRun?.role ??
        "subagent"
      const taskTitle =
        asNonEmptyString(input.description) ??
        asNonEmptyString(input.title) ??
        asNonEmptyString(input.task_title) ??
        childRun?.title ??
        role
      const rawPrompt =
        asNonEmptyString(input.prompt) ??
        asNonEmptyString(input.task) ??
        asNonEmptyString(input.instructions) ??
        taskTitle
      const taskPromptAnchor = distillPromptAnchor(rawPrompt)
      const explicitScopes = Array.isArray(input.scope_paths)
        ? input.scope_paths.filter((x): x is string => typeof x === "string")
        : Array.isArray(input.scopePaths)
          ? input.scopePaths.filter((x): x is string => typeof x === "string")
          : Array.isArray(input.paths)
            ? input.paths.filter((x): x is string => typeof x === "string")
            : Array.isArray(input.files)
              ? input.files.filter((x): x is string => typeof x === "string")
              : []
      const scopePaths = extractScopePaths([rawPrompt, taskTitle], explicitScopes, workdir)
      const outputText = extractPartText(state)
      const deliverableCitations = extractDeliverableCitations(outputText, 12, workdir)
      const rawStatus = (asNonEmptyString(state.status) ?? childRun?.status ?? "pending").toLowerCase()
      const reportedOutcome =
        rawStatus === "error" || rawStatus === "failed"
          ? "failed"
          : rawStatus === "cancelled" || rawStatus === "canceled" || rawStatus === "interrupted"
            ? "cancelled"
            : rawStatus === "running" || rawStatus === "in_progress"
              ? "running"
              : rawStatus === "completed" || rawStatus === "idle"
                ? "completed"
                : rawStatus
      const verifiedOutcome =
        reportedOutcome === "failed"
          ? "failed"
          : reportedOutcome === "cancelled"
            ? "cancelled"
            : reportedOutcome === "completed" &&
                (deliverableCitations.length > 0 || outputText.length > 0 || childRun?.status === "completed")
              ? "pass"
              : "unverified"

      const invokedSkills = Array.isArray(input.skills)
        ? input.skills
            .map((s) => (typeof s === "string" ? asNonEmptyString(s) : isPlainRecord(s) ? asNonEmptyString(s.name) : null))
            .filter((s): s is string => s !== null)
        : []
      const timeObj = isPlainRecord(state.time) ? state.time : null
      const startedAt = parseTimestampMs(timeObj?.start ?? row.time_created, row.time_created)
      const endedAt =
        reportedOutcome === "running" || reportedOutcome === "pending"
          ? null
          : parseTimestampMs(timeObj?.end ?? row.time_updated, Math.max(startedAt, row.time_updated))
      const durationMs = endedAt !== null ? Math.max(0, endedAt - startedAt) : 0
      const turnSeq = resolveTurnSeqForTimestamp(turnsBySession.get(row.session_id) ?? [], startedAt)
      const key = row.call_id ?? `${row.message_id}#${row.ordinal}`

      dispatches.push({
        dispatchId: mintDeterministicDispatchId(parentRunId, turnSeq, key),
        projectId: options.projectIdBySessionId?.get(row.session_id) ?? childRun?.project_id ?? null,
        parentRunId,
        parentSessionId: row.session_id,
        turnSeq,
        childRunId,
        childSessionId,
        workflowLoopId: null,
        role,
        modelRef: sanitizeModelRef(childRun?.model_ref ?? asNonEmptyString(input.model) ?? asNonEmptyString(meta.model)),
        taskTitle,
        taskPromptAnchor,
        scopePaths,
        reportedOutcome,
        verifiedOutcome,
        commitShas: [],
        deliverableCardPath: null,
        deliverableSummary: excerptText(outputText || taskTitle, 400),
        deliverableCitations,
        invokedSkills,
        startedAt,
        endedAt,
        durationMs,
      })
    }
  }

  // Backfill any child ExecutionRunRecord that was spawned without an explicit session_part tool call
  const sessionIdByRunId = new Map<string, string>()
  for (const [sid, rid] of sessionIdToRunId.entries()) sessionIdByRunId.set(rid, sid)
  for (const run of runs) {
    if (!run.parent_run_id || seenChildRuns.has(run.run_id)) continue
    const parentSid = sessionIdByRunId.get(run.parent_run_id)
    if (!parentSid) continue
    const childSid = sessionIdByRunId.get(run.run_id) ?? null
    const turnSeq = resolveTurnSeqForTimestamp(turnsBySession.get(parentSid) ?? [], run.started_at)
    const isDone = run.status === "completed" || run.status === "idle"
    const isErr = run.status === "failed" || run.status === "cancelled"
    dispatches.push({
      dispatchId: mintDeterministicDispatchId(run.parent_run_id, turnSeq, run.run_id),
      projectId: run.project_id,
      parentRunId: run.parent_run_id,
      parentSessionId: parentSid,
      turnSeq,
      childRunId: run.run_id,
      childSessionId: childSid,
      workflowLoopId: null,
      role: run.role,
      modelRef: sanitizeModelRef(run.model_ref),
      taskTitle: run.title,
      taskPromptAnchor: distillPromptAnchor(run.title),
      scopePaths: extractScopePaths([run.title], [], options.sessionWorkdirById?.get(parentSid)),
      reportedOutcome: isDone ? "completed" : run.status,
      verifiedOutcome: isErr ? run.status : isDone ? "pass" : "unverified",
      commitShas: [],
      deliverableCardPath: null,
      deliverableSummary: excerptText(run.title, 400),
      deliverableCitations: [],
      invokedSkills: [],
      startedAt: run.started_at,
      endedAt: isDone || isErr ? run.last_active_at : null,
      durationMs: isDone || isErr ? Math.max(0, run.last_active_at - run.started_at) : 0,
    })
  }

  return dispatches
}

function buildScalarBindingJson(row: RawScalarBindingKvRow): string {
  const obj: Record<string, unknown> = {}
  if (row.version !== null && row.version !== undefined) obj.version = row.version
  if (row.child_session_id !== null && row.child_session_id !== undefined) obj.childSessionID = row.child_session_id
  if (row.foreign_session_id !== null && row.foreign_session_id !== undefined) obj.foreignSessionID = row.foreign_session_id
  if (row.harness !== null && row.harness !== undefined) obj.harness = row.harness
  if (row.turn !== null && row.turn !== undefined) obj.turn = row.turn
  if (row.phase !== null && row.phase !== undefined) obj.phase = row.phase
  if (row.digest !== null && row.digest !== undefined) obj.digest = row.digest
  if (row.foreign_ack_type === "null") {
    obj.foreignAck = null
  } else if (row.foreign_ack_type === "object") {
    obj.foreignAck = { turn: row.ack_turn, stopReason: row.ack_stop_reason }
  } else if (row.foreign_ack_type !== null) {
    obj.foreignAck = "invalid"
  }
  if (row.serving_witness_type === "object") {
    const witness: Record<string, unknown> = {}
    if (row.witness_model !== null && row.witness_model !== undefined) witness.model = row.witness_model
    if (row.witness_serving_model !== null && row.witness_serving_model !== undefined) {
      witness.servingModel = row.witness_serving_model
    }
    if (row.witness_observed_at !== null && row.witness_observed_at !== undefined) {
      witness.observedAt = row.witness_observed_at
    }
    if (row.witness_at !== null && row.witness_at !== undefined) witness.at = row.witness_at
    obj.servingWitness = witness
  } else if (row.serving_witness_type !== null) {
    obj.servingWitness = "invalid"
  }
  if (row.recovered_at !== null && row.recovered_at !== undefined) obj.recoveredAt = row.recovered_at
  if (row.creation_admission !== null && row.creation_admission !== undefined) {
    obj.creationAdmission = row.creation_admission
  }
  if (row.creation_refusal !== null && row.creation_refusal !== undefined) obj.creationRefusal = row.creation_refusal
  if (row.foreign_executed_type === "true") obj.foreignExecuted = true
  else if (row.foreign_executed_type !== null) obj.foreignExecuted = false
  return JSON.stringify(obj)
}

const KV_BINDING_SESSION_EXPR =
  "CASE WHEN instr(key, ':bindings/') > 0 THEN substr(key, instr(key, ':bindings/') + 10) WHEN instr(key, ':root-bindings/') > 0 THEN substr(key, instr(key, ':root-bindings/') + 15) END"

const SCALAR_BINDING_SELECT = `
  SELECT
    key, time_created, time_updated,
    json_extract(value, '$.version') AS version,
    json_extract(value, '$.childSessionID') AS child_session_id,
    json_extract(value, '$.foreignSessionID') AS foreign_session_id,
    json_extract(value, '$.foreignSessionId') AS foreign_session_id_alt,
    json_extract(value, '$.harness') AS harness,
    json_extract(value, '$.turn') AS turn,
    json_extract(value, '$.phase') AS phase,
    json_extract(value, '$.digest') AS digest,
    json_type(value, '$.foreignAck') AS foreign_ack_type,
    json_extract(value, '$.foreignAck.turn') AS ack_turn,
    json_extract(value, '$.foreignAck.stopReason') AS ack_stop_reason,
    json_type(value, '$.servingWitness') AS serving_witness_type,
    json_extract(value, '$.servingWitness.model') AS witness_model,
    json_extract(value, '$.servingWitness.servingModel') AS witness_serving_model,
    json_extract(value, '$.servingWitness.observedAt') AS witness_observed_at,
    json_extract(value, '$.servingWitness.at') AS witness_at,
    json_extract(value, '$.model') AS model,
    json_extract(value, '$.parentSessionID') AS parent_session_id,
    json_extract(value, '$.parentSessionId') AS parent_session_id_alt,
    json_extract(value, '$.recoveredAt') AS recovered_at,
    json_extract(value, '$.creationAdmission') AS creation_admission,
    json_extract(value, '$.creationRefusal') AS creation_refusal,
    json_type(value, '$.foreignExecuted') AS foreign_executed_type
  FROM kv
`

export function extractStewardKvData(
  db: Database,
  sinceMs?: number,
  includeRawKv = true,
  activeSessionIds: readonly string[] = [],
): {
  readonly stewardKvRecords: StewardKvRecord[]
  readonly rawBindingsBySessionId: Map<string, RawBindingInfo>
  readonly foreignIndex: RawForeignIndexEntry[]
  readonly authStates: StewardAuthStateRecord[]
  readonly catalogEvidence: StewardCatalogEvidenceRecord[]
} {
  const stewardKvRecords: StewardKvRecord[] = []
  const rawBindingsBySessionId = new Map<string, RawBindingInfo>()
  const foreignIndex: RawForeignIndexEntry[] = []
  const authStates: StewardAuthStateRecord[] = []
  const catalogEvidence: StewardCatalogEvidenceRecord[] = []

  const processFullKvRow = (row: RawKvRow): void => {
    const parsedStrict = parseStewardKvRecord(row.key, row.value, row.time_created, row.time_updated)
    if (parsedStrict) {
      stewardKvRecords.push(parsedStrict)
      if (parsedStrict.kind === "auth-state") {
        authStates.push(parsedStrict)
      } else if (parsedStrict.kind === "catalog-evidence") {
        catalogEvidence.push(parsedStrict)
      } else if (parsedStrict.kind === "binding") {
        rawBindingsBySessionId.set(parsedStrict.childSessionID || parsedStrict.sessionID, {
          foreignSessionId: parsedStrict.foreignSessionID,
          harness: parsedStrict.harness,
          model: parsedStrict.servingWitness?.model ?? null,
          phase: parsedStrict.phase,
          observedAt: row.time_updated ?? row.time_created ?? Date.now(),
          rawKey: row.key,
          parentSessionId: null,
        })
      }
      return
    }

    const decoded = decodeStewardKvKey(row.key)
    if (!decoded) return
    const val = parseJsonSafe(row.value)
    if (!val) return

    const logicalKey = decoded.logicalKey
    if (logicalKey.startsWith("bindings/") || logicalKey.startsWith("root-bindings/")) {
      const prefixLen = logicalKey.startsWith("bindings/") ? 9 : 14
      const targetSessionId = logicalKey.slice(prefixLen)
      const foreignSessionId = asNonEmptyString(val.foreignSessionID) ?? asNonEmptyString(val.foreignSessionId)
      if (targetSessionId && foreignSessionId) {
        const harness = asNonEmptyString(val.harness) ?? "antigravity"
        const witness = isPlainRecord(val.servingWitness) ? val.servingWitness : null
        rawBindingsBySessionId.set(targetSessionId, {
          foreignSessionId,
          harness,
          model: asNonEmptyString(witness?.model) ?? asNonEmptyString(witness?.servingModel) ?? asNonEmptyString(val.model),
          phase: asNonEmptyString(val.phase),
          observedAt: row.time_updated ?? row.time_created ?? Date.now(),
          rawKey: row.key,
          parentSessionId: asNonEmptyString(val.parentSessionID) ?? asNonEmptyString(val.parentSessionId),
        })
      }
    } else if (logicalKey === "foreign-session-index") {
      for (const [k, v] of Object.entries(val)) {
        const childSessionId = asNonEmptyString(v)
        if (!childSessionId) continue
        const colonIdx = k.indexOf(":")
        const harness = colonIdx > 0 ? k.slice(0, colonIdx) : "unknown"
        const foreignSessionId = colonIdx > 0 ? k.slice(colonIdx + 1) : k
        if (foreignSessionId) {
          foreignIndex.push({
            harness,
            foreignSessionId,
            childSessionId,
            rawKey: row.key,
            observedAt: row.time_updated ?? row.time_created ?? Date.now(),
          })
        }
      }
    }
  }

  const seenKvKeys = new Set<string>()
  const bindingChunkSize = Math.floor(SQL_IN_CHUNK_SIZE / 2)

  if (includeRawKv) {
    const rows = (
      sinceMs !== undefined
        ? db
            .query(
              "SELECT key, value, time_created, time_updated FROM kv WHERE key LIKE 'plugin:%' AND time_updated >= ? ORDER BY time_updated ASC, key ASC",
            )
            .all(sinceMs)
        : db
            .query(
              "SELECT key, value, time_created, time_updated FROM kv WHERE key LIKE 'plugin:%' ORDER BY time_updated ASC, key ASC",
            )
            .all()
    ) as RawKvRow[]
    for (const row of rows) {
      seenKvKeys.add(row.key)
      processFullKvRow(row)
    }
    if (sinceMs !== undefined && activeSessionIds.length > 0) {
      for (let offset = 0; offset < activeSessionIds.length; offset += bindingChunkSize) {
        const chunk = activeSessionIds.slice(offset, offset + bindingChunkSize)
        const placeholders = chunk.map(() => "?").join(", ")
        const extra = db
          .query(
            `SELECT key, value, time_created, time_updated FROM kv
             WHERE (key LIKE 'plugin:%:bindings/%' OR key LIKE 'plugin:%:root-bindings/%')
               AND (${KV_BINDING_SESSION_EXPR} IN (${placeholders}) OR (json_valid(value) = 1 AND json_extract(value, '$.childSessionID') IN (${placeholders})))
             ORDER BY time_updated ASC, key ASC`,
          )
          .all(...chunk, ...chunk) as RawKvRow[]
        for (const row of extra) {
          if (seenKvKeys.has(row.key)) continue
          seenKvKeys.add(row.key)
          processFullKvRow(row)
        }
      }
    }
    return { stewardKvRecords, rawBindingsBySessionId, foreignIndex, authStates, catalogEvidence }
  }

  const processScalarBindingRow = (row: RawScalarBindingKvRow): void => {
    if (seenKvKeys.has(row.key)) return
    seenKvKeys.add(row.key)
    const parsedStrict = parseStewardKvRecord(row.key, buildScalarBindingJson(row), row.time_created, row.time_updated)
    if (parsedStrict && parsedStrict.kind === "binding") {
      stewardKvRecords.push(parsedStrict)
      rawBindingsBySessionId.set(parsedStrict.childSessionID || parsedStrict.sessionID, {
        foreignSessionId: parsedStrict.foreignSessionID,
        harness: parsedStrict.harness,
        model: parsedStrict.servingWitness?.model ?? null,
        phase: parsedStrict.phase,
        observedAt: row.time_updated ?? row.time_created ?? Date.now(),
        rawKey: row.key,
        parentSessionId: asNonEmptyString(row.parent_session_id) ?? asNonEmptyString(row.parent_session_id_alt),
      })
      return
    }

    const decoded = decodeStewardKvKey(row.key)
    if (!decoded) return
    const logicalKey = decoded.logicalKey
    if (logicalKey.startsWith("bindings/") || logicalKey.startsWith("root-bindings/")) {
      const prefixLen = logicalKey.startsWith("bindings/") ? 9 : 14
      const targetSessionId = logicalKey.slice(prefixLen)
      const foreignSessionId =
        asNonEmptyString(row.foreign_session_id) ?? asNonEmptyString(row.foreign_session_id_alt)
      if (targetSessionId && foreignSessionId) {
        rawBindingsBySessionId.set(targetSessionId, {
          foreignSessionId,
          harness: asNonEmptyString(row.harness) ?? "antigravity",
          model:
            asNonEmptyString(row.witness_model) ??
            asNonEmptyString(row.witness_serving_model) ??
            asNonEmptyString(row.model),
          phase: asNonEmptyString(row.phase),
          observedAt: row.time_updated ?? row.time_created ?? Date.now(),
          rawKey: row.key,
          parentSessionId: asNonEmptyString(row.parent_session_id) ?? asNonEmptyString(row.parent_session_id_alt),
        })
      }
    }
  }

  // Scalar json_extract projection excludes multi-hundred-KB sentText/consumedInputs blobs from JS heap
  const scalarSelectSql = `
    ${SCALAR_BINDING_SELECT}
    WHERE (key LIKE 'plugin:%:bindings/%' OR key LIKE 'plugin:%:root-bindings/%')
      AND json_valid(value) = 1
      ${sinceMs !== undefined ? "AND time_updated >= ?" : ""}
    ORDER BY time_updated ASC, key ASC
  `
  const bindingRows = (
    sinceMs !== undefined ? db.query(scalarSelectSql).all(sinceMs) : db.query(scalarSelectSql).all()
  ) as RawScalarBindingKvRow[]
  for (const row of bindingRows) processScalarBindingRow(row)

  if (sinceMs !== undefined && activeSessionIds.length > 0) {
    for (let offset = 0; offset < activeSessionIds.length; offset += bindingChunkSize) {
      const chunk = activeSessionIds.slice(offset, offset + bindingChunkSize)
      const placeholders = chunk.map(() => "?").join(", ")
      const extraRows = db
        .query(
          `${SCALAR_BINDING_SELECT}
           WHERE (key LIKE 'plugin:%:bindings/%' OR key LIKE 'plugin:%:root-bindings/%')
             AND json_valid(value) = 1
             AND (${KV_BINDING_SESSION_EXPR} IN (${placeholders}) OR json_extract(value, '$.childSessionID') IN (${placeholders}))
           ORDER BY time_updated ASC, key ASC`,
        )
        .all(...chunk, ...chunk) as RawScalarBindingKvRow[]
      for (const row of extraRows) processScalarBindingRow(row)
    }
  }

  const smallKvSql = `
    SELECT key, value, time_created, time_updated
    FROM kv
    WHERE (
      key LIKE 'plugin:%:auth-state/%'
      OR key LIKE 'plugin:%:catalog-evidence/%'
      OR key LIKE 'plugin:%:foreign-session-index'
    )
    ${sinceMs !== undefined ? "AND time_updated >= ?" : ""}
    ORDER BY time_updated ASC, key ASC
  `
  const smallRows = (
    sinceMs !== undefined ? db.query(smallKvSql).all(sinceMs) : db.query(smallKvSql).all()
  ) as RawKvRow[]
  for (const row of smallRows) processFullKvRow(row)

  return { stewardKvRecords, rawBindingsBySessionId, foreignIndex, authStates, catalogEvidence }
}
