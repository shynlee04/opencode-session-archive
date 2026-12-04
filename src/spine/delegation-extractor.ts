import { existsSync, readFileSync } from "node:fs"
import { normalizeRepoPath, resolveDiskPath, sha256Hex } from "../archive/primitives.ts"
import type {
  BlobSink,
  ChildStopSegment,
  DelegationTurnRow,
  FileReadLedgerRow,
  FileTouchRow,
  Harness,
  KvBindingRow,
  MessageRow,
  ModelRef,
  NormalizedMessage,
  ProvenanceChainRow,
  ReportedOutcome,
  VerifiedOutcome,
} from "../archive/types.ts"
import { sha256hex, stripBlobPrefix } from "./blob-sink.ts"
import { summarizePayload } from "./part-normalizer.ts"
import { asArr, asNum, asObj, asStr, hydrateMessageDataWithParts, inferHarness, type SessionPartRow } from "./source.ts"

const DELEGATION_TOOLS = new Set(["subagent", "delegate-devin", "hivemind-delegate"])
const SHELL_VERIFY_TOOLS = new Set(["bash", "shell", "run_command", "exec"])

const BLOCKER_PATTERNS: ReadonlyArray<{ readonly label: string; readonly regex: RegExp }> = [
  { label: "mcp_init_failed", regex: /MCP server [^\n]+ failed to initialize/i },
  { label: "mcp_timeout", regex: /MCP server [^\n]+ timed out/i },
  { label: "mcp_tool_failed", regex: /MCP tool (?:call )?failed|[^\n]*MCP tool failed with an error/i },
  { label: "read_lease_violation", regex: /read lease violation|Access denied:[^\n]*outside allowed directories/i },
  { label: "explicit_blocked", regex: /(?:^|\n)\s*(?:[-*]\s*)?(?:\*\*BLOCKED\*\*|BLOCKED\s*[—:—-]|Status:\s*`?BLOCKED`?)/ },
]

const normalizeReportedOutcome = (value: unknown): ReportedOutcome =>
  value === "succeeded" || value === "failed" || value === "interrupted" || value === "running" ? value : null

export type VerifiedStatus = "verified_pass" | "verified_fail" | "unverified"

export interface MessageOutcomeInput {
  readonly id?: string
  readonly session_id?: string
  readonly type: string
  readonly seq?: number
  readonly time_created?: number
  readonly time_updated?: number
  readonly data: unknown
  readonly parts?: readonly SessionPartRow[]
}

export interface OutcomeClassification {
  readonly reported_outcome: ReportedOutcome
  readonly verified_outcome: VerifiedOutcome
  readonly host_idle_outcome: ReportedOutcome
  readonly verified_status: VerifiedStatus
  readonly semantic_status: VerifiedOutcome
  readonly blocker_summary: string | null
  readonly tool_error_count: number
  readonly tool_completed_count: number
  readonly text_char_count: number
}

export interface ChildSessionTurnInput {
  readonly id: string
  readonly project_id?: string
  readonly parent_id?: string | null
  readonly directory?: string
  readonly title?: string | null
  readonly agent?: string | null
  readonly model?: ModelRef | null
  readonly model_id?: string | null
  readonly provider_id?: string | null
  readonly idle_outcome?: string | null
}

function resolveMessageContent(
  msg: MessageOutcomeInput,
  partsByMessage?: ReadonlyMap<string, readonly SessionPartRow[]>,
): readonly unknown[] {
  const parts = msg.parts ?? (msg.id ? partsByMessage?.get(msg.id) : undefined)
  if (parts && parts.length > 0) return asArr(asObj(hydrateMessageDataWithParts(msg.data, parts)).content)
  return asArr(asObj(msg.data).content)
}

function toVerifiedStatus(semantic: VerifiedOutcome): VerifiedStatus {
  if (semantic === "verified_pass") return "verified_pass"
  if (semantic === "verified_fail" || semantic === "tool_error_inside" || semantic === "blocked_in_text") return "verified_fail"
  return "unverified"
}

function readToolExitCode(part: Record<string, unknown>): number | null {
  const meta = asObj(asObj(part.state).metadata)
  return asNum(meta.exitCode) ?? asNum(meta.exit_code)
}

export function classifyMessagesOutcome(
  messages: readonly MessageOutcomeInput[],
  fallbackReportedOutcome: string | null = null,
  partsByMessage?: ReadonlyMap<string, readonly SessionPartRow[]>,
): OutcomeClassification {
  let reported: ReportedOutcome = normalizeReportedOutcome(fallbackReportedOutcome)
  let toolErrorCount = 0
  let toolCompletedCount = 0
  let textCharCount = 0
  const blockerReasons: string[] = []

  for (const msg of messages) {
    const data = asObj(msg.data)
    if (msg.type === "idle") {
      const idleOut = normalizeReportedOutcome(data.outcome)
      if (idleOut !== null) reported = idleOut
      continue
    }
    if (msg.type !== "assistant") continue
    for (const rawPart of resolveMessageContent(msg, partsByMessage)) {
      const part = asObj(rawPart)
      if (part.type === "text") {
        const text = asStr(part.text) ?? ""
        textCharCount += text.trim().length
        for (const pat of BLOCKER_PATTERNS) {
          const m = text.match(pat.regex)
          if (m) blockerReasons.push(`${pat.label}: ${m[0].trim().slice(0, 120)}`)
        }
      } else if (part.type === "tool") {
        const state = asObj(part.state)
        const status = asStr(state.status)
        const toolName = asStr(part.name) ?? "tool"
        const exitCode = SHELL_VERIFY_TOOLS.has(toolName.toLowerCase()) ? readToolExitCode(part) : null
        if (status === "error" || state.error !== undefined || (exitCode !== null && exitCode !== 0)) {
          toolErrorCount += 1
          const errMsg =
            asStr(asObj(state.error).message) ??
            (typeof state.error === "string"
              ? state.error
              : exitCode !== null && exitCode !== 0
                ? `exit code ${exitCode}`
                : (JSON.stringify(state.error) ?? "error"))
          if (blockerReasons.length < 4) blockerReasons.push(`tool_error(${toolName}): ${errMsg.slice(0, 120)}`)
        } else if (status === "completed") {
          toolCompletedCount += 1
        }
      }
    }
  }

  const hasTextBlocker = blockerReasons.some((r) => !r.startsWith("tool_error("))
  const semantic: VerifiedOutcome =
    textCharCount === 0 && toolCompletedCount === 0 && toolErrorCount === 0 ? "empty_output"
      : toolErrorCount > 0 ? "tool_error_inside"
        : hasTextBlocker ? "blocked_in_text"
          : reported === "failed" ? "verified_fail"
            : toolCompletedCount > 0 ? "verified_pass" : "reported_only"

  return {
    reported_outcome: reported, verified_outcome: semantic, host_idle_outcome: reported,
    verified_status: toVerifiedStatus(semantic), semantic_status: semantic,
    blocker_summary: blockerReasons.length > 0 ? blockerReasons.slice(0, 3).join("; ") : null,
    tool_error_count: toolErrorCount, tool_completed_count: toolCompletedCount, text_char_count: textCharCount,
  }
}

export function segmentChildStops(
  messagesOrSession: readonly MessageOutcomeInput[] | { readonly idle_outcome?: string | null },
  outcomeOrMessages?: string | null | readonly MessageOutcomeInput[],
  partsByMessage?: ReadonlyMap<string, readonly SessionPartRow[]>,
): ChildStopSegment[] {
  const messages: readonly MessageOutcomeInput[] = Array.isArray(messagesOrSession)
    ? messagesOrSession
    : Array.isArray(outcomeOrMessages) ? outcomeOrMessages : []
  const sessionIdleOutcome: string | null = Array.isArray(messagesOrSession)
    ? typeof outcomeOrMessages === "string" ? outcomeOrMessages : null
    : ((messagesOrSession as { readonly idle_outcome?: string | null }).idle_outcome ?? null)
  if (messages.length === 0) return []

  const groups: MessageOutcomeInput[][] = []
  let current: MessageOutcomeInput[] = []
  let seenAssistant = false
  for (const msg of messages) {
    if (msg.type === "user" && current.length > 0 && seenAssistant) {
      groups.push(current)
      current = [msg]
      seenAssistant = false
      continue
    }
    current.push(msg)
    if (msg.type === "assistant") seenAssistant = true
    if (msg.type === "idle") {
      groups.push(current)
      current = []
      seenAssistant = false
    }
  }
  if (current.length > 0) groups.push(current)

  return groups.map((group, idx) => {
    const first = group[0]!
    const last = group[group.length - 1]!
    const promptTexts: string[] = []
    const responseTexts: string[] = []
    for (const m of group) {
      if (m.type === "user") {
        const t = asStr(asObj(m.data).text)
        if (t) {
          promptTexts.push(t)
        } else {
          for (const rawPart of resolveMessageContent(m, partsByMessage)) {
            const p = asObj(rawPart)
            if (p.type === "text" && typeof p.text === "string" && p.text.length > 0) promptTexts.push(p.text)
          }
        }
      } else if (m.type === "assistant") {
        for (const rawPart of resolveMessageContent(m, partsByMessage)) {
          const p = asObj(rawPart)
          if (p.type === "text" && typeof p.text === "string") responseTexts.push(p.text)
        }
      }
    }
    const cls = classifyMessagesOutcome(group, sessionIdleOutcome, partsByMessage)
    return {
      turn_index: idx, start_seq: first.seq ?? idx + 1, end_seq: last.seq ?? idx + 1,
      start_message_id: first.id ?? "", end_message_id: last.id ?? "",
      prompt_text: promptTexts.join("\n"), response_text: responseTexts.join("\n"),
      reported_outcome: cls.reported_outcome, verified_outcome: cls.verified_outcome,
      blocker_summary: cls.blocker_summary, tool_error_count: cls.tool_error_count,
      tool_completed_count: cls.tool_completed_count, text_char_count: cls.text_char_count,
    }
  })
}

export function normalizeDelegationTurns(
  parentSessionId: string,
  parentMessages: readonly MessageOutcomeInput[],
  childSessions: readonly ChildSessionTurnInput[],
  childMessagesById: ReadonlyMap<string, readonly MessageOutcomeInput[]>,
  kvByChildId: ReadonlyMap<string, KvBindingRow> = new Map(),
  sinkText: BlobSink = (t) => `blob:${sha256hex(t)}`,
  sourceOrigin = "host_db",
  partsByMessage?: ReadonlyMap<string, readonly SessionPartRow[]>,
): DelegationTurnRow[] {
  interface ParentCallFact {
    readonly call_id: string
    readonly child_session_id: string
    readonly mode: "spawn" | "send" | "continue"
    readonly agent: string | null
    readonly harness: Harness | null
    readonly prompt: string | null
  }

  const callsByChild = new Map<string, ParentCallFact[]>()
  for (const msg of parentMessages) {
    if (msg.type !== "assistant") continue
    for (const rawPart of resolveMessageContent(msg, partsByMessage)) {
      const part = asObj(rawPart)
      if (part.type !== "tool") continue
      const toolName = asStr(part.name) ?? ""
      if (!DELEGATION_TOOLS.has(toolName)) continue
      const state = asObj(part.state)
      const input = asObj(state.input)
      const childId = asStr(asObj(state.metadata).sessionID) ?? asStr(input.sessionID)
      if (!childId) continue
      const list = callsByChild.get(childId) ?? []
      const hStr = asStr(input.harness)
      const harness: Harness | null =
        hStr === "devin" || hStr === "antigravity" || hStr === "opencode" ? hStr : toolName === "delegate-devin" ? "devin" : null
      list.push({
        call_id: asStr(part.id) ?? `call:${parentSessionId}:${msg.seq ?? 0}`,
        child_session_id: childId,
        mode: (typeof input.sessionID === "string" && input.sessionID.length > 0) || list.length > 0 ? "send" : "spawn",
        agent: asStr(input.agent), harness, prompt: asStr(input.prompt),
      })
      callsByChild.set(childId, list)
    }
  }

  const turns: DelegationTurnRow[] = []
  for (const child of childSessions) {
    const stops = segmentChildStops(childMessagesById.get(child.id) ?? [], child.idle_outcome ?? null, partsByMessage)
    const parentCalls = callsByChild.get(child.id) ?? []
    const kv = kvByChildId.get(child.id)
    const common = {
      parent_session_id: parentSessionId,
      child_session_id: child.id,
      harness: inferHarness(kv?.harness ?? parentCalls[0]?.harness ?? null, child.agent ?? kv?.agent, child.title ?? kv?.title, child.provider_id ?? child.model?.providerID ?? null),
      agent: child.agent ?? kv?.agent ?? parentCalls[0]?.agent ?? null,
      model: kv?.confirmed_model ?? kv?.model ?? child.model_id ?? child.model?.id ?? null,
      foreign_session_id: kv?.foreign_session_id ?? null,
      source_origin: sourceOrigin,
    }

    if (stops.length === 0) {
      const callFact = parentCalls[0]
      turns.push({
        ...common, call_id: callFact?.call_id ?? kv?.call_id ?? `parent:${child.id}`, turn_index: 0,
        mode: callFact?.mode ?? "spawn", start_seq: 0, end_seq: 0, start_message_id: "", end_message_id: "",
        reported_outcome: normalizeReportedOutcome(child.idle_outcome), verified_outcome: "empty_output",
        blocker_summary: null, tool_error_count: 0, tool_completed_count: 0, text_char_count: 0,
        prompt_blob: callFact?.prompt ? sinkText(callFact.prompt) : null, response_blob: null,
      })
      continue
    }

    for (let i = 0; i < stops.length; i += 1) {
      const stop = stops[i]!
      const callFact = parentCalls[i]
      const promptText = stop.prompt_text || callFact?.prompt || ""
      turns.push({
        ...common, call_id: callFact?.call_id ?? kv?.call_id ?? `turn:${child.id}:${i}`, turn_index: i,
        mode: i === 0 ? "spawn" : (callFact?.mode ?? "send"),
        start_seq: stop.start_seq, end_seq: stop.end_seq, start_message_id: stop.start_message_id, end_message_id: stop.end_message_id,
        reported_outcome: stop.reported_outcome, verified_outcome: stop.verified_outcome, blocker_summary: stop.blocker_summary,
        tool_error_count: stop.tool_error_count, tool_completed_count: stop.tool_completed_count, text_char_count: stop.text_char_count,
        prompt_blob: promptText.length > 0 ? sinkText(promptText) : null,
        response_blob: stop.response_text.length > 0 ? sinkText(stop.response_text) : null,
      })
    }
  }
  return turns
}

export function extractSessionProvenanceChains(
  rootSessionId: string,
  sessionId: string,
  messages: readonly NormalizedMessage[],
  rawRows?: readonly MessageRow[],
  canonicalRoot?: string,
  partsByMessage?: ReadonlyMap<string, readonly SessionPartRow[]>,
): ProvenanceChainRow[] {
  if (messages.length === 0) return []
  const rawById = new Map<string, MessageRow>()
  if (rawRows) for (const r of rawRows) rawById.set(r.id, r)

  const latestReadByPath = new Map<string, FileReadLedgerRow>()
  const latestTouchByPath = new Map<string, FileTouchRow>()
  const chainsByTargetPath = new Map<string, ProvenanceChainRow>()

  interface ChainBuilder {
    intentSeq: number
    intentMessageId: string
    intentSummary: string
    decisionSeq: number | null
    decisionSummary: string | null
    touchedFiles: Set<string>
    readFiles: Set<string>
    repairSeq: number | null
    verificationCommand: string | null
    verificationExitCode: number | null
    verificationSeq: number | null
    verificationBlobRef: string | null
    lastTimestamp: number
    hasActivity: boolean
  }

  let current: ChainBuilder | null = null
  const newBuilder = (seq: number, id: string, summary: string, t: number): ChainBuilder => ({
    intentSeq: seq, intentMessageId: id, intentSummary: summary, decisionSeq: null, decisionSummary: null,
    touchedFiles: new Set(), readFiles: new Set(), repairSeq: null, verificationCommand: null,
    verificationExitCode: null, verificationSeq: null, verificationBlobRef: null, lastTimestamp: t, hasActivity: false,
  })

  const flushCurrent = (): void => {
    if (!current || !current.hasActivity) return
    const touchedFiles = [...current.touchedFiles]
    const readFiles = [...current.readFiles]
    if (touchedFiles.length === 0 && readFiles.length === 0) return
    const targetPaths = [...new Set([...touchedFiles, ...readFiles])]
    const updatedIso = new Date(current.lastTimestamp).toISOString()

    for (let idx = 0; idx < targetPaths.length; idx += 1) {
      const targetPath = targetPaths[idx]!
      if (!targetPath || targetPath === "session" || targetPath === "(unknown)") continue
      const existing = chainsByTargetPath.get(targetPath)
      const wasTouchedInTurn = current.touchedFiles.has(targetPath)
      const latestRead = latestReadByPath.get(targetPath)
      const latestTouch = latestTouchByPath.get(targetPath)
      const isTouched = wasTouchedInTurn || latestTouch !== undefined

      const readSliceSha = latestRead?.slice_sha || stripBlobPrefix(latestRead?.read_blob_sha ?? "") || latestRead?.blob_sha256 || existing?.read_or_review_blob_sha || ""
      const touchSha = latestTouch?.blob_sha256 || ""
      const repairSha = isTouched ? touchSha || readSliceSha || existing?.repair_blob_sha || null : readSliceSha || existing?.repair_blob_sha || null

      let diskSha = (isTouched ? touchSha : "") || readSliceSha || existing?.disk_blob_sha || ""
      if (canonicalRoot) {
        const absPath = resolveDiskPath(targetPath, canonicalRoot)
        if (existsSync(absPath)) {
          try { diskSha = sha256Hex(readFileSync(absPath)) } catch { /* fallback sha */ }
        }
      }

      const outcome: ProvenanceChainRow["outcome"] =
        current.verificationCommand !== null && current.verificationExitCode !== null && (isTouched || touchedFiles.length === 0)
          ? current.verificationExitCode === 0 ? "VERIFIED_PASS" : "VERIFIED_FAIL"
          : isTouched
            ? existing?.outcome === "VERIFIED_PASS" && !wasTouchedInTurn ? "VERIFIED_PASS" : "UNVERIFIED"
            : (existing?.outcome ?? "IN_PROGRESS")

      const stalenessStatus =
        outcome === "VERIFIED_PASS" ? "VERIFIED_FRESH"
          : outcome === "VERIFIED_FAIL" ? "STALE (modified since read/review — re-verify slice)" : "FRESH — DO NOT REREAD"

      let prevTouched: string[] = []
      if (existing) {
        try {
          const parsed = JSON.parse(existing.touched_files_json)
          if (Array.isArray(parsed)) prevTouched = parsed.filter((x): x is string => typeof x === "string")
        } catch { prevTouched = [] }
      }
      const repairSeq = wasTouchedInTurn ? current.repairSeq : (existing?.repair_seq ?? null)

      chainsByTargetPath.set(targetPath, {
        chain_id: existing?.chain_id ?? `${sessionId}:chain:${current.intentSeq}${idx === 0 ? "" : `:${idx}`}`,
        root_session_id: rootSessionId, session_id: sessionId,
        finding_id: existing?.finding_id ?? `F-${sessionId.slice(-6).toUpperCase()}-${current.intentSeq}${idx === 0 ? "" : `-${idx}`}`,
        finding_seq: existing?.finding_seq ?? current.intentSeq, finding_session_id: existing?.finding_session_id ?? sessionId,
        finding_summary: existing?.finding_summary ?? (current.decisionSummary ?? current.intentSummary),
        child_session_id: sessionId !== rootSessionId ? sessionId : null,
        intent_seq: current.intentSeq, intent_message_id: current.intentMessageId, intent_summary: current.intentSummary,
        decision_seq: current.decisionSeq ?? existing?.decision_seq ?? null,
        decision_pivot_seq: current.decisionSeq ?? existing?.decision_pivot_seq ?? current.intentSeq,
        decision_summary: current.decisionSummary ?? existing?.decision_summary ?? null,
        target_path: targetPath, touched_files_json: JSON.stringify([...new Set([...prevTouched, ...touchedFiles])]),
        read_or_review_blob_sha: readSliceSha || touchSha || "", repair_seq: repairSeq,
        repair_session_id: repairSeq !== null ? sessionId : null, repair_blob_sha: repairSha,
        receipt_command: current.verificationCommand ?? existing?.receipt_command ?? null,
        verification_command: current.verificationCommand ?? existing?.verification_command ?? null,
        receipt_exit_code: current.verificationExitCode ?? existing?.receipt_exit_code ?? null,
        verification_exit_code: current.verificationExitCode ?? existing?.verification_exit_code ?? null,
        verification_seq: current.verificationSeq ?? existing?.verification_seq ?? null,
        receipt_blob_sha: current.verificationBlobRef ?? existing?.receipt_blob_sha ?? null,
        verification_blob_ref: current.verificationBlobRef ?? existing?.verification_blob_ref ?? null,
        head_sha: null, worktree_tree_sha: null, disk_blob_sha: diskSha, staleness_status: stalenessStatus, outcome,
        created_at: existing?.created_at ?? current.lastTimestamp, updated_at: updatedIso,
      })
    }
  }

  for (const norm of messages) {
    const rec = norm.record
    const seq = rec.raw_ref.seq
    const t = rec.t || Date.now()
    for (const r of norm.fileReads) {
      const p = normalizeRepoPath(r.path, canonicalRoot)
      latestReadByPath.set(p, r)
      if (current) { current.readFiles.add(p); current.hasActivity = true }
    }
    if (rec.kind === "user") {
      flushCurrent()
      current = newBuilder(seq, rec.id, summarizePayload(rec.text, "User intent"), t)
      continue
    }
    if (!current) current = newBuilder(seq, rec.id, "Session start", t)
    current.lastTimestamp = Math.max(current.lastTimestamp, t)

    for (const touch of norm.fileTouches) {
      const tp = normalizeRepoPath(touch.path, canonicalRoot)
      current.touchedFiles.add(tp)
      latestTouchByPath.set(tp, touch)
      current.repairSeq = seq
      current.hasActivity = true
    }

    if (rec.kind === "shell" && rec.command) {
      current.verificationCommand = rec.command
      current.verificationExitCode = rec.exit_code ?? 0
      current.verificationSeq = seq
      current.verificationBlobRef = rec.output_ref ?? null
      current.hasActivity = true
    } else if (rec.kind === "assistant") {
      for (const part of rec.parts) {
        if (part.type === "text" && part.text.trim().length > 0 && current.decisionSummary === null) {
          current.decisionSeq = seq
          current.decisionSummary = summarizePayload(part.text, "Assistant decision")
          current.hasActivity = true
        } else if (part.type === "tool" && SHELL_VERIFY_TOOLS.has(part.name.toLowerCase())) {
          const inputObj = asObj(part.input)
          const cmd = asStr(inputObj.command) ?? asStr(inputObj.CommandLine) ?? asStr(inputObj.cmd) ?? part.name
          if (!cmd) continue
          current.verificationCommand = cmd
          current.verificationSeq = seq
          current.verificationBlobRef = part.output_ref ?? null
          current.hasActivity = true
          let exitCode: number | null = null
          const rawMsg = rawById.get(rec.id)
          if (rawMsg) {
            for (const rp of resolveMessageContent(rawMsg, partsByMessage)) {
              const rpObj = asObj(rp)
              if (rpObj.id === part.call_id) exitCode = readToolExitCode(rpObj)
            }
          }
          if (exitCode === null) {
            const m = part.output.match(/exit(?:\s+code)?[:\s]+(-?\d+)/i)
            if (m?.[1]) exitCode = Number.parseInt(m[1], 10)
          }
          current.verificationExitCode = exitCode ?? (part.status === "error" || part.error !== undefined ? 1 : 0)
        }
      }
    }
  }

  flushCurrent()
  return [...chainsByTargetPath.values()]
}
