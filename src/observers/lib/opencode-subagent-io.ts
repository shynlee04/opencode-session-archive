import type { Database } from "bun:sqlite"
import {
  mintTurnAnchorId,
  scrubPortableText,
  type ExecutionRunRecord,
  type ExecutionRunStatus,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import {
  asNonEmptyString,
  deriveRunId,
  excerptText,
  isPlainRecord,
  parseTimestampMs,
  sanitizeModelRef,
} from "./adapter-shared.ts"
import {
  classifyTurnIntentClass,
  distillPromptAnchor,
  extractDeliverableCitations,
  extractScopePaths,
  mintDeterministicDispatchId,
  stripSkillContentXml,
  type DistilledTurnAnchor,
  type ObservedTaskDispatch,
} from "./loop-synthesizer.ts"

export const MAX_ASSISTANT_SUMMARY_CHARS = 320
const SQL_IN_CHUNK_SIZE = 500

const BOILERPLATE_TAG_NAMES =
  "skill_content|system_message|hivemind_orient|opencode_project_references|tool_call|tool_result|function_calls|invoke|thinking|reasoning"
const BOILERPLATE_TAG_RE = new RegExp(`<(${BOILERPLATE_TAG_NAMES})\\b[^>]*>[\\s\\S]*?<\\/\\1>`, "gi")
const UNCLOSED_BOILERPLATE_TAG_RE = new RegExp(`<(${BOILERPLATE_TAG_NAMES})\\b[\\s\\S]*$`, "gi")
const KNOWN_WRAPPER_TAG_RE =
  /(?:<\/|(?<![A-Za-z0-9_$])<)(?:skill_content|system_message|hivemind_orient|opencode_project_references|tool_call|tool_result|function_calls|invoke|thinking|reasoning|div|span|p|br|hr|details|summary|section|article|header|footer|main|nav|ul|ol|li|pre|code|blockquote|table|thead|tbody|tr|th|td|strong|em|h[1-6]|mark|del|ins)(?:\s+[^>]*)?\s*\/?>/gi
const JSON_FENCE_BLOCK_RE = /```(?:json|jsonl|xml|tool)\s*[\r\n]+[\s\S]*?```/gi

const VERDICT_INSPECT_EDGE_CHARS = 4_096
const EXPLICIT_VERDICT_MARKER_RE =
  /\bverdict(?:\*\*)?\s*[:=-]\s*(?:\*\*)?(changes_requested|blocked|fail(?:ed)?|pass(?:ed)?|approved?)(?:\*\*)?\b/gi
const CHANGES_REQUESTED_RE =
  /\bverdict(?:\*\*)?\s*[:=-]\s*(?:\*\*)?changes_requested(?:\*\*)?\b|(?:^|[\r\n])\s*(?:\*\*)?changes_requested(?:\*\*)?\s*(?:[:—-]|$)/im
const BLOCKED_VERDICT_RE =
  /\bverdict(?:\*\*)?\s*[:=-]\s*(?:\*\*)?blocked(?:\*\*)?\b|(?:^|[\r\n])\s*(?:\*\*)?blocked(?:\*\*)?\s*[:—-]/im
const FAILED_VERDICT_RE =
  /\bverdict(?:\*\*)?\s*[:=-]\s*(?:\*\*)?fail(?:ed)?(?:\*\*)?\b|(?:^|[\r\n])\s*(?:fatal\s+)?(?:error|failed)\s*:\s*\S/im
const UNRESOLVED_OUTPUT_RE =
  /\b(?:unable\s+to\s+complete|could\s+not\s+complete|not\s+implemented|skipped\s+due\s+to)\b/i
const VERIFIED_SIGNAL_RE =
  /\b(?:pass(?:ed)?|verified|completed|fixed|confirmed|resolved|implemented|audited|mapped|root\s+causes?|not\s+shippable|verdict(?:\*\*)?\s*[:=-]\s*(?:\*\*)?pass)\b/i

interface RawTextPartRow {
  readonly message_id: string
  readonly session_id: string
  readonly ordinal: number
  readonly part_text: string | null
}

function isPureJsonPayload(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed.length < 2) return false
  const startsObj = trimmed.startsWith("{") && trimmed.endsWith("}")
  const startsArr = trimmed.startsWith("[") && trimmed.endsWith("]")
  if (!startsObj && !startsArr) return false
  try {
    const parsed = JSON.parse(trimmed)
    return typeof parsed === "object" && parsed !== null
  } catch {
    // intentional: non-JSON prose starting with bracket/brace is kept
    return false
  }
}

function stripBoilerplatePreserveLines(raw: string): string {
  let cleaned = stripSkillContentXml(raw)
    .replace(BOILERPLATE_TAG_RE, "\n")
    .replace(UNCLOSED_BOILERPLATE_TAG_RE, "\n")
    .replace(JSON_FENCE_BLOCK_RE, "\n")
    .replace(KNOWN_WRAPPER_TAG_RE, " ")
    .trim()
  if (!cleaned || isPureJsonPayload(cleaned)) return ""
  const nonJsonLines = cleaned
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !isPureJsonPayload(l))
  return nonJsonLines.join("\n")
}

export function cleanAssistantOutcomeText(raw: string | null | undefined, maxChars = MAX_ASSISTANT_SUMMARY_CHARS): string | null {
  if (typeof raw !== "string" || raw.trim().length === 0) return null
  const stripped = stripBoilerplatePreserveLines(raw)
  if (!stripped) return null
  const scrubbed = scrubPortableText(stripped, { allowSecretOnly: true })
  const joined = scrubbed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !isPureJsonPayload(l))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
  if (!joined) return null
  return excerptText(joined, maxChars)
}

export function cleanAssistantOutcomeSummary(
  rawTexts: readonly (string | null | undefined)[],
  maxChars = MAX_ASSISTANT_SUMMARY_CHARS,
): string | null {
  let latestClean: string | null = null
  for (const raw of rawTexts) {
    const cleaned = cleanAssistantOutcomeText(raw, maxChars)
    if (cleaned) latestClean = cleaned
  }
  return latestClean
}

export function queryAssistantTextPartsByMessageId(
  db: Database,
  sessionIds: readonly string[],
): Map<string, string[]> {
  const byMessageId = new Map<string, string[]>()
  if (sessionIds.length === 0) return byMessageId

  for (let offset = 0; offset < sessionIds.length; offset += SQL_IN_CHUNK_SIZE) {
    const chunk = sessionIds.slice(offset, offset + SQL_IN_CHUNK_SIZE)
    const placeholders = chunk.map(() => "?").join(", ")
    const rows = db
      .query(
        `SELECT message_id, session_id, ordinal,
                CASE
                  WHEN length(COALESCE(json_extract(data, '$.text'), '')) > 4800
                  THEN substr(json_extract(data, '$.text'), 1, 2400) || char(10) || substr(json_extract(data, '$.text'), -2400)
                  ELSE COALESCE(json_extract(data, '$.text'), '')
                END AS part_text
         FROM session_part
         WHERE session_id IN (${placeholders})
           AND type = 'text'
           AND json_valid(data) = 1
           AND length(COALESCE(json_extract(data, '$.text'), '')) > 0
         ORDER BY session_id ASC, message_id ASC, ordinal ASC`,
      )
      .all(...chunk) as RawTextPartRow[]
    for (const row of rows) {
      const txt = asNonEmptyString(row.part_text)
      if (!txt) continue
      const list = byMessageId.get(row.message_id)
      if (list) list.push(txt)
      else byMessageId.set(row.message_id, [txt])
    }
  }
  return byMessageId
}

export function classifySubagentOutcome(opts: {
  readonly rawStatus: string
  readonly outputText: string
  readonly childRunStatus?: ExecutionRunStatus
  readonly deliverableCitationsCount: number
}): { readonly reportedOutcome: string; readonly verifiedOutcome: string } {
  const status = opts.rawStatus.trim().toLowerCase()
  const multilineClean = stripBoilerplatePreserveLines(opts.outputText)
  const inspectText =
    multilineClean.length <= VERDICT_INSPECT_EDGE_CHARS * 2
      ? multilineClean
      : `${multilineClean.slice(0, VERDICT_INSPECT_EDGE_CHARS)}\n${multilineClean.slice(-VERDICT_INSPECT_EDGE_CHARS)}`

  if (status === "error" || status === "failed" || opts.childRunStatus === "failed") {
    return { reportedOutcome: "failed", verifiedOutcome: "failed" }
  }
  if (
    status === "cancelled" ||
    status === "canceled" ||
    status === "interrupted" ||
    opts.childRunStatus === "cancelled"
  ) {
    return { reportedOutcome: "cancelled", verifiedOutcome: "cancelled" }
  }
  if (status === "running" || status === "in_progress") {
    return { reportedOutcome: "running", verifiedOutcome: "unverified" }
  }
  if (status === "pending") {
    return { reportedOutcome: "pending", verifiedOutcome: "unverified" }
  }

  // Inspect multiline head+tail BEFORE excerpting so trailing handoff verdicts & line-2+ markers are accurate
  let explicitPass = false
  if (inspectText) {
    let lastExplicitVerdict: string | null = null
    for (const m of inspectText.matchAll(EXPLICIT_VERDICT_MARKER_RE)) {
      lastExplicitVerdict = (m[1] ?? "").toLowerCase()
    }
    if (lastExplicitVerdict === "changes_requested") {
      return { reportedOutcome: "changes_requested", verifiedOutcome: "changes_requested" }
    }
    if (lastExplicitVerdict === "blocked") {
      return { reportedOutcome: "blocked", verifiedOutcome: "blocked" }
    }
    if (lastExplicitVerdict === "fail" || lastExplicitVerdict === "failed") {
      return { reportedOutcome: "failed", verifiedOutcome: "failed" }
    }
    if (lastExplicitVerdict === "pass" || lastExplicitVerdict === "passed" || lastExplicitVerdict === "approve" || lastExplicitVerdict === "approved") {
      explicitPass = true
    } else {
      if (CHANGES_REQUESTED_RE.test(inspectText)) {
        return { reportedOutcome: "changes_requested", verifiedOutcome: "changes_requested" }
      }
      if (BLOCKED_VERDICT_RE.test(inspectText)) {
        return { reportedOutcome: "blocked", verifiedOutcome: "blocked" }
      }
      if (FAILED_VERDICT_RE.test(inspectText)) {
        return { reportedOutcome: "failed", verifiedOutcome: "failed" }
      }
    }
  }

  const isCompleted = status === "completed" || status === "idle" || opts.childRunStatus === "completed"
  const reportedOutcome = isCompleted ? "completed" : status || "unverified"
  if (!isCompleted) {
    return { reportedOutcome, verifiedOutcome: "unverified" }
  }
  if (!inspectText) {
    return { reportedOutcome, verifiedOutcome: "unverified" }
  }
  if (explicitPass) {
    return { reportedOutcome, verifiedOutcome: "pass" }
  }
  if (UNRESOLVED_OUTPUT_RE.test(inspectText)) {
    return { reportedOutcome, verifiedOutcome: "unverified" }
  }
  if (opts.deliverableCitationsCount > 0 || VERIFIED_SIGNAL_RE.test(inspectText) || inspectText.length >= 24) {
    return { reportedOutcome, verifiedOutcome: "pass" }
  }
  return { reportedOutcome, verifiedOutcome: "unverified" }
}

export function buildChildSubagentTurnAnchor(input: {
  readonly childRun: ExecutionRunRecord
  readonly childSessionId: string
  readonly inputPrompt: string
  readonly outputSummary: string | null
  readonly skillNames?: readonly string[]
  readonly startedAt: number
  readonly endedAt: number | null
}): DistilledTurnAnchor {
  const scrubbedInput = scrubPortableText(stripSkillContentXml(input.inputPrompt), { allowSecretOnly: true })
  const cleanInput = scrubbedInput.replace(/\s+/g, " ").trim()
  const scrubbedTitle = scrubPortableText(input.childRun.title || "", { allowSecretOnly: true }).replace(/\s+/g, " ").trim()
  const intentSummary = excerptText(cleanInput || scrubbedTitle || "Subagent task", 240)
  const assistantOutcomeSummary = cleanAssistantOutcomeText(input.outputSummary, MAX_ASSISTANT_SUMMARY_CHARS)
  const durationMs = input.endedAt !== null ? Math.max(0, input.endedAt - input.startedAt) : 0
  const messageId = `${input.childRun.run_id}:subagent_io:1`
  const turnId = mintTurnAnchorId(sha256Hex(`${input.childRun.run_id}|1|${messageId}`).slice(0, 12))
  const skillNames = input.skillNames ?? []

  return {
    sessionId: input.childSessionId,
    runId: input.childRun.run_id,
    messageId,
    turnSeq: 1,
    displayText: cleanInput || scrubbedTitle,
    attachments: [],
    comments: [],
    agentNames: input.childRun.role ? [input.childRun.role] : [],
    skillNames,
    assistantOutcomeSummary,
    startedAt: input.startedAt,
    endedAt: input.endedAt,
    durationMs,
    turnId,
    projectId: input.childRun.project_id,
    intentSummary,
    intentClass: classifyTurnIntentClass({ displayText: intentSummary, skillNames }),
    pivotKind: "initial",
    // Subagent prompt guardrails MUST NEVER leak into DO NOT RE-PROPOSE
    rejectedClaims: [],
    classificationTags: [],
  }
}

export function mergeChildSubagentTurnAnchors(opts: {
  readonly runs: readonly ExecutionRunRecord[]
  readonly rootAndRawTurns: readonly DistilledTurnAnchor[]
  readonly taskDispatches: readonly ObservedTaskDispatch[]
  readonly sessionIdByRunId: ReadonlyMap<string, string>
}): DistilledTurnAnchor[] {
  const runById = new Map(opts.runs.map((r) => [r.run_id, r]))
  const childRunIds = new Set(opts.runs.filter((r) => r.parent_run_id !== null).map((r) => r.run_id))

  // Keep all root turns verbatim; hold raw child turns as fallback I/O sources
  const out: DistilledTurnAnchor[] = []
  const rawChildTurnsByRunId = new Map<string, DistilledTurnAnchor[]>()
  for (const turn of opts.rootAndRawTurns) {
    if (childRunIds.has(turn.runId)) {
      const list = rawChildTurnsByRunId.get(turn.runId)
      if (list) list.push(turn)
      else rawChildTurnsByRunId.set(turn.runId, [turn])
    } else {
      out.push(turn)
    }
  }

  const dispatchByChildRunId = new Map<string, ObservedTaskDispatch>()
  for (const d of opts.taskDispatches) {
    if (!d.childRunId || !childRunIds.has(d.childRunId)) continue
    const prev = dispatchByChildRunId.get(d.childRunId)
    if (!prev || d.taskPromptAnchor.length >= prev.taskPromptAnchor.length) {
      dispatchByChildRunId.set(d.childRunId, d)
    }
  }

  for (const childRunId of childRunIds) {
    const childRun = runById.get(childRunId)!
    const dispatch = dispatchByChildRunId.get(childRunId)
    const rawChildTurns = rawChildTurnsByRunId.get(childRunId) ?? []
    const firstChildTurn = rawChildTurns[0]
    const lastChildAssistant = cleanAssistantOutcomeSummary(rawChildTurns.map((t) => t.assistantOutcomeSummary))

    const inputPrompt =
      asNonEmptyString(dispatch?.taskPromptAnchor) ??
      asNonEmptyString(firstChildTurn?.displayText) ??
      childRun.title
    const dispatchOutput =
      dispatch &&
      dispatch.deliverableSummary &&
      dispatch.deliverableSummary !== dispatch.taskTitle &&
      dispatch.deliverableSummary !== excerptText(dispatch.taskTitle, 400)
        ? dispatch.deliverableSummary
        : null
    const outputSummary = cleanAssistantOutcomeSummary([lastChildAssistant, dispatchOutput])
    if (!inputPrompt && !outputSummary) continue

    const childSessionId =
      dispatch?.childSessionId ??
      opts.sessionIdByRunId.get(childRunId) ??
      childRunId
    const startedAt = dispatch?.startedAt ?? firstChildTurn?.startedAt ?? childRun.started_at
    const endedAt =
      dispatch?.endedAt ??
      rawChildTurns[rawChildTurns.length - 1]?.endedAt ??
      (childRun.status === "running" ? null : childRun.last_active_at)

    out.push(
      buildChildSubagentTurnAnchor({
        childRun,
        childSessionId,
        inputPrompt,
        outputSummary,
        skillNames: dispatch?.invokedSkills ?? firstChildTurn?.skillNames ?? [],
        startedAt,
        endedAt,
      }),
    )
  }

  return out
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

function parseDispatchJsonSafe(raw: string | null | undefined): Record<string, unknown> | null {
  if (typeof raw !== "string" || raw.trim().length === 0) return null
  try {
    const parsed = JSON.parse(raw)
    return isPlainRecord(parsed) ? parsed : null
  } catch {
    // intentional: malformed dispatch tool JSON degrades cleanly to null
    return null
  }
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
      const parsed = parseDispatchJsonSafe(row.data)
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
      const { reportedOutcome, verifiedOutcome } = classifySubagentOutcome({
        rawStatus,
        outputText,
        childRunStatus: childRun?.status,
        deliverableCitationsCount: deliverableCitations.length,
      })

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
        taskTitle: scrubPortableText(taskTitle, { allowSecretOnly: true }),
        taskPromptAnchor,
        scopePaths,
        reportedOutcome,
        verifiedOutcome,
        commitShas: [],
        deliverableCardPath: null,
        deliverableSummary: outputText ? (cleanAssistantOutcomeText(outputText, 400) ?? "") : "",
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
    const childTurns = childSid ? (turnsBySession.get(childSid) ?? []) : []
    const childOutput = cleanAssistantOutcomeSummary(childTurns.map((t) => t.assistantOutcomeSummary)) ?? ""
    const childInput = childTurns[0]?.displayText || run.title
    const { reportedOutcome, verifiedOutcome } = classifySubagentOutcome({
      rawStatus: run.status,
      outputText: childOutput,
      childRunStatus: run.status,
      deliverableCitationsCount: 0,
    })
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
      taskTitle: scrubPortableText(run.title, { allowSecretOnly: true }),
      taskPromptAnchor: distillPromptAnchor(childInput),
      scopePaths: extractScopePaths([childInput, run.title], [], options.sessionWorkdirById?.get(parentSid)),
      reportedOutcome,
      verifiedOutcome,
      commitShas: [],
      deliverableCardPath: null,
      deliverableSummary: childOutput ? (cleanAssistantOutcomeText(childOutput, 400) ?? "") : "",
      deliverableCitations: [],
      invokedSkills: [],
      startedAt: run.started_at,
      endedAt: isDone || isErr ? run.last_active_at : null,
      durationMs: isDone || isErr ? Math.max(0, run.last_active_at - run.started_at) : 0,
    })
  }

  return dispatches
}
