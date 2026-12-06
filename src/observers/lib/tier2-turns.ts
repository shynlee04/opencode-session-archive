import { scrubPortableText, type ExecutionRunRecord } from "../../core/index.ts"
import {
  asNonEmptyString,
  deriveProjectIdForRoot,
  deriveRunId,
  excerptText,
  isPlainRecord,
  parseTimestampMs,
  sanitizeModelRef,
  type AdapterNormalizeOptions,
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
  mergeChildSubagentTurnAnchors,
} from "./opencode-subagent-io.ts"

export type Tier2TurnHarness = "claude" | "cursor" | "codex"

const SUBAGENT_TOOL_NAMES = new Set(["task", "agent", "subagent", "invoke_subagent", "delegate"])

interface MutableTurnDraft {
  readonly sessionId: string
  readonly runId: string
  readonly turnKey: string
  readonly messageId: string
  promptText: string | null
  assistantTexts: string[]
  startedAt: number
  endedAt: number | null
}

function readCodexSessionId(raw: Record<string, unknown>): string {
  const params = isPlainRecord(raw.params) ? raw.params : {}
  const threadObj = isPlainRecord(params.thread) ? params.thread : {}
  return (
    asNonEmptyString(threadObj.id) ??
    asNonEmptyString(params.threadId) ??
    asNonEmptyString(params.thread_id) ??
    asNonEmptyString(params["thread-id"]) ??
    asNonEmptyString(raw.threadId) ??
    asNonEmptyString(raw.thread_id) ??
    asNonEmptyString(raw["thread-id"]) ??
    asNonEmptyString(raw.session_id) ??
    "codex_default"
  )
}

function readCodexTurnId(raw: Record<string, unknown>): string | null {
  const params = isPlainRecord(raw.params) ? raw.params : {}
  return (
    asNonEmptyString(params.turnId) ??
    asNonEmptyString(params.turn_id) ??
    asNonEmptyString(params["turn-id"]) ??
    asNonEmptyString(raw.turnId) ??
    asNonEmptyString(raw.turn_id) ??
    asNonEmptyString(raw["turn-id"])
  )
}

function extractCodexInputMessages(raw: Record<string, unknown>): string | null {
  const params = isPlainRecord(raw.params) ? raw.params : {}
  const candidates = raw["input-messages"] ?? raw.input_messages ?? params["input-messages"] ?? params.inputMessages
  if (Array.isArray(candidates)) {
    const parts: string[] = []
    for (const entry of candidates) {
      if (typeof entry === "string" && entry.trim().length > 0) parts.push(entry.trim())
      else if (isPlainRecord(entry)) {
        const txt = asNonEmptyString(entry.text) ?? asNonEmptyString(entry.content) ?? asNonEmptyString(entry.prompt)
        if (txt) parts.push(txt)
      }
    }
    if (parts.length > 0) return parts.join("\n")
  }
  return asNonEmptyString(raw.prompt) ?? asNonEmptyString(params.prompt) ?? asNonEmptyString(params.input)
}

function extractResponseText(raw: Record<string, unknown>): string | null {
  const params = isPlainRecord(raw.params) ? raw.params : {}
  return (
    asNonEmptyString(raw["last-assistant-message"]) ??
    asNonEmptyString(raw.last_assistant_message) ??
    asNonEmptyString(raw.assistant_response) ??
    asNonEmptyString(raw.response) ??
    asNonEmptyString(raw.output) ??
    asNonEmptyString(params["last-assistant-message"]) ??
    asNonEmptyString(params.lastAssistantMessage) ??
    asNonEmptyString(params.summary) ??
    asNonEmptyString(raw.summary)
  )
}

export function extractTier2TurnsAndDispatches(
  harness: Tier2TurnHarness,
  rawList: readonly Record<string, unknown>[],
  runs: readonly ExecutionRunRecord[],
  options: AdapterNormalizeOptions,
): {
  readonly turnAnchors: readonly DistilledTurnAnchor[]
  readonly taskDispatches: readonly ObservedTaskDispatch[]
} {
  const canonicalHarness = harness === "claude" ? "claude_code" : harness
  const projectId = options.projectId ?? deriveProjectIdForRoot(options.projectRoot)
  const baseNow = options.nowMs ?? Date.now()
  const baseTurnSeqOffset =
    typeof options.turnSeqOffset === "number" && Number.isFinite(options.turnSeqOffset) && options.turnSeqOffset > 0
      ? Math.trunc(options.turnSeqOffset)
      : 0
  const dispatchTurnSeq = baseTurnSeqOffset + 1
  const runById = new Map(runs.map((r) => [r.run_id, r]))
  const sessionIdByRunId = new Map<string, string>()
  for (const r of runs) {
    const prefix = `hm://trajectory/${canonicalHarness}/`
    if (r.native_uri.startsWith(prefix)) {
      sessionIdByRunId.set(r.run_id, r.native_uri.slice(prefix.length))
    }
  }

  const draftsByKey = new Map<string, MutableTurnDraft>()
  const draftOrder: string[] = []
  const dispatchByKey = new Map<string, ObservedTaskDispatch>()

  const upsertDraft = (sessionId: string, turnKey: string, ts: number): MutableTurnDraft => {
    const runId = deriveRunId(canonicalHarness, `${canonicalHarness}:${sessionId}`)
    const key = `${sessionId}\0${turnKey}`
    let draft = draftsByKey.get(key)
    if (!draft) {
      draft = {
        sessionId,
        runId,
        turnKey,
        messageId: `${canonicalHarness}:${sessionId}:${turnKey}`,
        promptText: null,
        assistantTexts: [],
        startedAt: ts,
        endedAt: null,
      }
      draftsByKey.set(key, draft)
      draftOrder.push(key)
    } else {
      draft.startedAt = Math.min(draft.startedAt, ts)
    }
    return draft
  }

  const recordDispatch = (input: {
    readonly parentSessionId: string
    readonly turnSeq: number
    readonly key: string
    readonly childSessionId: string | null
    readonly role: string
    readonly modelRef: string | null
    readonly taskTitle: string
    readonly rawPrompt: string
    readonly outputText: string
    readonly rawStatus: string
    readonly worktreeRoot: string
    readonly startedAt: number
    readonly endedAt: number | null
  }): void => {
    const parentRunId = deriveRunId(canonicalHarness, `${canonicalHarness}:${input.parentSessionId}`)
    const candidateChildRunId = input.childSessionId
      ? deriveRunId(canonicalHarness, `${canonicalHarness}:${input.childSessionId}`)
      : null
    const childRunId = candidateChildRunId && runById.has(candidateChildRunId) ? candidateChildRunId : null
    const childRun = childRunId ? runById.get(childRunId) : undefined
    const citations = extractDeliverableCitations(input.outputText, 12, input.worktreeRoot)
    const { reportedOutcome, verifiedOutcome } = classifySubagentOutcome({
      rawStatus: input.rawStatus,
      outputText: input.outputText,
      childRunStatus: childRun?.status,
      deliverableCitationsCount: citations.length,
    })
    const scrubbedTitle = scrubPortableText(input.taskTitle, { allowSecretOnly: true })
    const cleanDeliverableSummary = input.outputText ? (cleanAssistantOutcomeText(input.outputText, 400) ?? "") : ""
    const dispatch: ObservedTaskDispatch = {
      dispatchId: mintDeterministicDispatchId(parentRunId, input.turnSeq, input.key),
      projectId,
      parentRunId,
      parentSessionId: input.parentSessionId,
      turnSeq: input.turnSeq,
      childRunId,
      childSessionId: input.childSessionId,
      workflowLoopId: null,
      role: input.role,
      modelRef: sanitizeModelRef(input.modelRef ?? childRun?.model_ref),
      taskTitle: scrubbedTitle,
      taskPromptAnchor: distillPromptAnchor(input.rawPrompt),
      scopePaths: extractScopePaths([input.rawPrompt, input.taskTitle], [], input.worktreeRoot),
      reportedOutcome,
      verifiedOutcome,
      commitShas: [],
      deliverableCardPath: null,
      deliverableSummary: cleanDeliverableSummary,
      deliverableCitations: citations,
      invokedSkills: [],
      startedAt: input.startedAt,
      endedAt: input.endedAt,
      durationMs: input.endedAt !== null ? Math.max(0, input.endedAt - input.startedAt) : 0,
    }
    const hasRealDeliverable = (d: ObservedTaskDispatch): boolean =>
      d.deliverableSummary.length > 0 &&
      d.deliverableSummary !== d.taskTitle &&
      d.deliverableSummary !== excerptText(d.taskTitle, 400)

    const dedupeKey = childRunId
      ? `child:${parentRunId}:${childRunId}`
      : input.childSessionId
        ? `childSession:${parentRunId}:${input.childSessionId}`
        : `id:${dispatch.dispatchId}`
    const prev = dispatchByKey.get(dedupeKey)
    if (!prev) {
      dispatchByKey.set(dedupeKey, dispatch)
    } else {
      const keepIncomingPrompt = dispatch.taskPromptAnchor.length > prev.taskPromptAnchor.length
      const incomingHasOutput = hasRealDeliverable(dispatch)
      const prevHasOutput = hasRealDeliverable(prev)
      const verdictRank = (v: ObservedTaskDispatch["verifiedOutcome"]): number => {
        if (v === "failed") return 5
        if (v === "blocked") return 4
        if (v === "changes_requested") return 3
        if (v === "pass") return 2
        return 1
      }
      const prevRank = verdictRank(prev.verifiedOutcome)
      const incomingRank = verdictRank(dispatch.verifiedOutcome)
      const preferIncomingDeliverable =
        incomingHasOutput &&
        (!prevHasOutput ||
          incomingRank > prevRank ||
          (incomingRank === prevRank && dispatch.deliverableSummary.length >= prev.deliverableSummary.length))
      const useIncomingOutcome =
        preferIncomingDeliverable ||
        (!prevHasOutput &&
          ((dispatch.verifiedOutcome !== "unverified" && prev.verifiedOutcome === "unverified") ||
            (dispatch.reportedOutcome !== "running" &&
              dispatch.reportedOutcome !== "pending" &&
              (prev.reportedOutcome === "running" || prev.reportedOutcome === "pending"))))
      const mergedStartedAt = Math.min(prev.startedAt, dispatch.startedAt)
      const mergedEndedAt =
        prev.endedAt !== null && dispatch.endedAt !== null
          ? Math.max(prev.endedAt, dispatch.endedAt)
          : (dispatch.endedAt ?? prev.endedAt)
      const mergedScopePaths = [...new Set([...prev.scopePaths, ...dispatch.scopePaths])].slice(0, 24)
      const mergedSummary = preferIncomingDeliverable
        ? dispatch.deliverableSummary
        : prevHasOutput
          ? prev.deliverableSummary
          : incomingHasOutput
            ? dispatch.deliverableSummary
            : ""
      const mergedCitations = preferIncomingDeliverable
        ? dispatch.deliverableCitations.length > 0
          ? dispatch.deliverableCitations
          : prev.deliverableCitations
        : prev.deliverableCitations.length > 0
          ? prev.deliverableCitations
          : dispatch.deliverableCitations

      dispatchByKey.set(dedupeKey, {
        ...prev,
        role: prev.role !== "subagent" ? prev.role : dispatch.role,
        modelRef: dispatch.modelRef ?? prev.modelRef,
        taskTitle: keepIncomingPrompt ? dispatch.taskTitle : prev.taskTitle,
        taskPromptAnchor: keepIncomingPrompt ? dispatch.taskPromptAnchor : prev.taskPromptAnchor,
        scopePaths: mergedScopePaths,
        reportedOutcome: useIncomingOutcome ? dispatch.reportedOutcome : prev.reportedOutcome,
        verifiedOutcome: useIncomingOutcome ? dispatch.verifiedOutcome : prev.verifiedOutcome,
        deliverableSummary: mergedSummary,
        deliverableCitations: mergedCitations,
        startedAt: mergedStartedAt,
        endedAt: mergedEndedAt,
        durationMs: mergedEndedAt !== null ? Math.max(0, mergedEndedAt - mergedStartedAt) : 0,
      })
    }
  }

  for (let idx = 0; idx < rawList.length; idx += 1) {
    const raw = rawList[idx]!
    const ts = parseTimestampMs(raw.timestamp ?? raw.created_at, baseNow + idx)

    if (harness === "claude") {
      const eventName = asNonEmptyString(raw.hook_event_name) ?? "PostToolUse"
      const sessionId = asNonEmptyString(raw.session_id) ?? "claude_default"
      const turnKey = asNonEmptyString(raw.turn_id) ?? "default"
      const worktreeRoot = asNonEmptyString(raw.cwd) ?? options.projectRoot
      const promptText = asNonEmptyString(raw.prompt) ?? asNonEmptyString(raw.user_prompt) ?? asNonEmptyString(raw.message)

      if (eventName === "UserPromptSubmit" || (eventName === "SessionStart" && promptText)) {
        const draft = upsertDraft(sessionId, turnKey, ts)
        if (promptText) draft.promptText = promptText
      } else if (eventName === "Stop") {
        const resp = extractResponseText(raw)
        if (resp || draftsByKey.has(`${sessionId}\0${turnKey}`)) {
          const draft = upsertDraft(sessionId, turnKey, ts)
          if (resp) draft.assistantTexts.push(resp)
          draft.endedAt = ts
        }
      } else if (eventName === "SubagentStop") {
        const subId = asNonEmptyString(raw.subagent_id) ?? asNonEmptyString(raw.agent_id)
        if (subId && subId !== "main" && subId !== sessionId) {
          const output = extractResponseText(raw) ?? ""
          const rawPrompt = promptText ?? asNonEmptyString(raw.description) ?? `Subagent ${subId}`
          recordDispatch({
            parentSessionId: sessionId,
            turnSeq: dispatchTurnSeq,
            key: subId,
            childSessionId: subId,
            role: asNonEmptyString(raw.agent_type) ?? asNonEmptyString(raw.role) ?? "subagent",
            modelRef: asNonEmptyString(raw.model),
            taskTitle: asNonEmptyString(raw.description) ?? `Subagent ${subId}`,
            rawPrompt,
            outputText: output,
            rawStatus: asNonEmptyString(raw.stop_reason) ?? "completed",
            worktreeRoot,
            startedAt: parseTimestampMs(raw.started_at, ts),
            endedAt: ts,
          })
        }
      } else if (eventName === "PostToolUse" || eventName === "PostToolBatch") {
        const entries =
          eventName === "PostToolBatch" && Array.isArray(raw.batch) ? raw.batch.filter(isPlainRecord) : [raw]
        for (let ei = 0; ei < entries.length; ei += 1) {
          const entry = entries[ei]!
          const toolName = (asNonEmptyString(entry.tool_name) ?? "").toLowerCase()
          if (!SUBAGENT_TOOL_NAMES.has(toolName)) continue
          const inputObj = isPlainRecord(entry.tool_input) ? entry.tool_input : {}
          const respObj = isPlainRecord(entry.tool_response) ? entry.tool_response : {}
          const childId =
            asNonEmptyString(inputObj.session_id) ??
            asNonEmptyString(inputObj.sessionID) ??
            asNonEmptyString(inputObj.subagent_id) ??
            asNonEmptyString(respObj.session_id) ??
            asNonEmptyString(respObj.subagent_id)
          const role =
            asNonEmptyString(inputObj.subagent_type) ??
            asNonEmptyString(inputObj.agent) ??
            asNonEmptyString(inputObj.role) ??
            "subagent"
          const taskTitle = asNonEmptyString(inputObj.description) ?? asNonEmptyString(inputObj.title) ?? role
          const rawPrompt = asNonEmptyString(inputObj.prompt) ?? asNonEmptyString(inputObj.task) ?? taskTitle
          const outputText =
            asNonEmptyString(respObj.output) ??
            asNonEmptyString(respObj.text) ??
            asNonEmptyString(respObj.summary) ??
            ""
          recordDispatch({
            parentSessionId: sessionId,
            turnSeq: dispatchTurnSeq,
            key: asNonEmptyString(entry.tool_use_id) ?? childId ?? `claude_task_${idx}_${ei}`,
            childSessionId: childId,
            role,
            modelRef: asNonEmptyString(inputObj.model) ?? asNonEmptyString(raw.model),
            taskTitle,
            rawPrompt,
            outputText,
            rawStatus: respObj.success === false ? "failed" : (asNonEmptyString(entry.status) ?? "completed"),
            worktreeRoot,
            startedAt: parseTimestampMs(entry.started_at, ts),
            endedAt: parseTimestampMs(entry.completed_at, ts),
          })
        }
      }
      continue
    }

    if (harness === "cursor") {
      const eventName = asNonEmptyString(raw.hook_event_name) ?? ""
      const sessionId = asNonEmptyString(raw.conversation_id) ?? asNonEmptyString(raw.session_id) ?? "cursor_default"
      const turnKey = asNonEmptyString(raw.generation_id) ?? "default"
      const roots = Array.isArray(raw.workspace_roots) ? raw.workspace_roots : []
      const worktreeRoot = asNonEmptyString(roots[0]) ?? asNonEmptyString(raw.cwd) ?? options.projectRoot
      const promptText = asNonEmptyString(raw.prompt) ?? asNonEmptyString(raw.message)
      const responseText = extractResponseText(raw) ?? asNonEmptyString(raw.text)

      if (eventName === "beforeSubmitPrompt" && promptText) {
        const draft = upsertDraft(sessionId, turnKey, ts)
        draft.promptText = promptText
      } else if (eventName === "afterAgentResponse" || eventName === "stop") {
        if (responseText || draftsByKey.has(`${sessionId}\0${turnKey}`)) {
          const draft = upsertDraft(sessionId, turnKey, ts)
          if (responseText) draft.assistantTexts.push(responseText)
          draft.endedAt = ts
        }
      } else if (eventName === "subagentStop" || eventName === "subagentStart") {
        const subId = asNonEmptyString(raw.subagent_id) ?? asNonEmptyString(raw.task_id)
        recordDispatch({
          parentSessionId: sessionId,
          turnSeq: dispatchTurnSeq,
          key: subId ?? `cursor_sub_${idx}`,
          childSessionId: subId,
          role: asNonEmptyString(raw.subagent_type) ?? asNonEmptyString(raw.role) ?? "subagent",
          modelRef: asNonEmptyString(raw.model),
          taskTitle: asNonEmptyString(raw.description) ?? subId ?? "subagent",
          rawPrompt: promptText ?? asNonEmptyString(raw.description) ?? "subagent",
          outputText: responseText ?? "",
          rawStatus: eventName === "subagentStart" ? "running" : (asNonEmptyString(raw.status) ?? "completed"),
          worktreeRoot,
          startedAt: ts,
          endedAt: eventName === "subagentStart" ? null : ts,
        })
      }
      continue
    }

    // Codex notify & app-server frames
    const sessionId = readCodexSessionId(raw)
    const turnKey = readCodexTurnId(raw) ?? "default"
    const params = isPlainRecord(raw.params) ? raw.params : {}
    const itemObj = isPlainRecord(params.item) ? params.item : {}
    const eventTs = parseTimestampMs(params.completedAtMs ?? params.startedAtMs ?? raw.timestamp, ts)
    const inputPrompt = extractCodexInputMessages(raw)
    const assistantResp = extractResponseText(raw)
    const itemType = (asNonEmptyString(itemObj.type) ?? "").toLowerCase()

    if (inputPrompt || assistantResp) {
      const draft = upsertDraft(sessionId, turnKey, eventTs)
      if (inputPrompt) draft.promptText = inputPrompt
      if (assistantResp) {
        draft.assistantTexts.push(assistantResp)
        draft.endedAt = eventTs
      }
    } else if (itemType === "usermessage" && asNonEmptyString(itemObj.text)) {
      const draft = upsertDraft(sessionId, turnKey, eventTs)
      draft.promptText = asNonEmptyString(itemObj.text)
    } else if ((itemType === "agentmessage" || itemType === "assistantmessage") && asNonEmptyString(itemObj.text)) {
      const draft = upsertDraft(sessionId, turnKey, eventTs)
      draft.assistantTexts.push(asNonEmptyString(itemObj.text)!)
      draft.endedAt = eventTs
    }
  }

  const seqBySession = new Map<string, number>()
  const rootTurns: DistilledTurnAnchor[] = []
  for (const key of draftOrder) {
    const draft = draftsByKey.get(key)!
    if (!draft.promptText && draft.assistantTexts.length === 0) continue
    const turnSeq = (seqBySession.get(draft.sessionId) ?? baseTurnSeqOffset) + 1
    seqBySession.set(draft.sessionId, turnSeq)
    const assistantOutcomeSummary = cleanAssistantOutcomeSummary(draft.assistantTexts, MAX_ASSISTANT_SUMMARY_CHARS)
    const endedAt = draft.endedAt
    const durationMs = endedAt !== null ? Math.max(0, endedAt - draft.startedAt) : 0
    rootTurns.push(
      distillTurnAnchor({
        sessionId: draft.sessionId,
        runId: draft.runId,
        messageId: draft.messageId,
        turnSeq,
        displayText: draft.promptText ?? assistantOutcomeSummary ?? `Turn ${turnSeq}`,
        attachments: [],
        comments: [],
        agentNames: ["lead"],
        skillNames: [],
        assistantOutcomeSummary,
        startedAt: draft.startedAt,
        endedAt,
        durationMs,
        projectId,
      }),
    )
  }

  const taskDispatches = [...dispatchByKey.values()]
  const turnAnchors = mergeChildSubagentTurnAnchors({
    runs,
    rootAndRawTurns: rootTurns,
    taskDispatches,
    sessionIdByRunId,
  })

  return { turnAnchors, taskDispatches }
}
