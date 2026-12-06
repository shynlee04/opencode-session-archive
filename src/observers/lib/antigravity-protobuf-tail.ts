import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs"
import path from "node:path"
import { clampValidEpochMs, scrubPortableText, type ExecutionRunRecord } from "../../core/index.ts"
import {
  assertExternalPathAllowed,
  asNonEmptyString,
  deriveRunId,
  excerptText,
  isPlainRecord,
  parseTimestampMs,
  sanitizeModelRef,
  type ExecutionRunTimestamps,
  type ObservedAttachmentRef,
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
import {
  MAX_ASSISTANT_SUMMARY_CHARS,
  classifySubagentOutcome,
  cleanAssistantOutcomeSummary,
  cleanAssistantOutcomeText,
  mergeChildSubagentTurnAnchors,
} from "./opencode-subagent-io.ts"

export const ANTIGRAVITY_TRANSCRIPT_FULL_LIMIT_BYTES = 4_194_304
export const ANTIGRAVITY_TRANSCRIPT_TAIL_BYTES = 1_048_576

interface RawTranscriptTurn {
  readonly conversationId: string
  readonly type: "user" | "assistant"
  readonly text: string
  readonly attachments: ObservedAttachmentRef[]
  readonly skillNames: string[]
  readonly agentNames: string[]
  readonly timestamp: number
}

export function readBoundedTranscriptLines(
  filePath: string,
  fullLimitBytes = ANTIGRAVITY_TRANSCRIPT_FULL_LIMIT_BYTES,
  tailBytes = ANTIGRAVITY_TRANSCRIPT_TAIL_BYTES,
): string[] {
  const st = statSync(filePath)
  if (!st.isFile() || st.size <= 0) return []
  if (st.size <= fullLimitBytes) {
    return readFileSync(filePath, "utf8").split(/\r?\n/)
  }

  const readLen = Math.min(st.size, Math.max(1, tailBytes))
  const startOffset = Math.max(0, st.size - readLen)
  const fd = openSync(filePath, "r")
  let tailText = ""
  try {
    const buf = Buffer.allocUnsafe(readLen)
    const bytesRead = readSync(fd, buf, 0, readLen, startOffset)
    tailText = buf.subarray(0, bytesRead).toString("utf8")
  } finally {
    closeSync(fd)
  }

  if (startOffset > 0) {
    const firstNewline = tailText.indexOf("\n")
    if (firstNewline === -1) return []
    tailText = tailText.slice(firstNewline + 1)
  }
  return tailText.split(/\r?\n/)
}

function parseAttachmentsArray(raw: unknown): ObservedAttachmentRef[] {
  if (!Array.isArray(raw)) return []
  const out: ObservedAttachmentRef[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!isPlainRecord(item)) continue
    const attPath = asNonEmptyString(item.path) ?? asNonEmptyString(item.url)
    const name = asNonEmptyString(item.name) ?? (attPath ? path.basename(attPath) : null)
    if (!name) continue
    const key = `${name}\0${attPath ?? ""}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ name, mime: asNonEmptyString(item.mime), path: attPath })
  }
  return out
}

function extractSkillNamesOnly(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    const name =
      typeof item === "string"
        ? asNonEmptyString(item)
        : isPlainRecord(item)
          ? asNonEmptyString(item.name)
          : null
    if (name && !out.includes(name)) out.push(name)
  }
  return out
}

export function extractAntigravityTurnsAndDispatches(opts: {
  readonly roots: readonly { readonly rootDir: string; readonly sourceKind: "standalone" | "steward" }[]
  readonly runs: readonly ExecutionRunRecord[]
  readonly conversationRunIds: ReadonlyMap<string, string>
  readonly userUploadsByConversationId: ReadonlyMap<string, readonly string[]>
  readonly runTimestampsById: ReadonlyMap<string, ExecutionRunTimestamps>
  readonly workdirByConversationId?: ReadonlyMap<string, string | null>
  readonly nowMs?: number
}): {
  readonly turnAnchors: DistilledTurnAnchor[]
  readonly taskDispatches: ObservedTaskDispatch[]
} {
  const effectiveNowMs = opts.nowMs ?? Date.now()
  const runById = new Map(opts.runs.map((r) => [r.run_id, r]))
  const cidByRunId = new Map<string, string>()
  for (const [cid, rid] of opts.conversationRunIds.entries()) {
    cidByRunId.set(rid, cid)
  }

  const turnsByCid = new Map<string, RawTranscriptTurn[]>()
  const subagentMetaByChildCid = new Map<
    string,
    { readonly parentCid: string; readonly raw: Record<string, unknown>; readonly updatedAt: number }
  >()

  for (const root of opts.roots) {
    const transcriptPath = path.join(root.rootDir, "transcript.jsonl")
    if (existsSync(transcriptPath)) {
      assertExternalPathAllowed(transcriptPath, "antigravityTranscript")
      try {
        const lines = readBoundedTranscriptLines(transcriptPath)
        for (const rawLine of lines) {
          const line = rawLine.trim()
          if (!line.startsWith("{")) continue
          let parsed: unknown
          try {
            parsed = JSON.parse(line)
          } catch {
            // intentional: malformed transcript JSONL line degrades cleanly
            continue
          }
          if (!isPlainRecord(parsed)) continue
          const cid =
            asNonEmptyString(parsed.conversation_id) ??
            asNonEmptyString(parsed.conversationId) ??
            asNonEmptyString(parsed.session_id)
          if (!cid || !opts.conversationRunIds.has(cid)) continue
          const meta = isPlainRecord(parsed.metadata) ? parsed.metadata : null
          if (asNonEmptyString(meta?.source) === "hivemind_warmup") continue

          const rawType = (asNonEmptyString(parsed.type) ?? asNonEmptyString(parsed.role) ?? "").toLowerCase()
          const turnType: "user" | "assistant" | null =
            rawType === "user"
              ? "user"
              : rawType === "assistant" || rawType === "model"
                ? "assistant"
                : null
          if (!turnType) continue
          const rawText =
            asNonEmptyString(meta?.displayText) ??
            asNonEmptyString(parsed.displayText) ??
            asNonEmptyString(parsed.text) ??
            asNonEmptyString(parsed.response) ??
            asNonEmptyString(parsed.output) ??
            asNonEmptyString(parsed.prompt) ??
            ""
          if (!rawText) continue

          const rawTs = parseTimestampMs(parsed.timestamp ?? parsed.updated_at ?? parsed.created_at, effectiveNowMs)
          const ts = clampValidEpochMs(rawTs, effectiveNowMs, effectiveNowMs)
          const scrubbedText = scrubPortableText(stripSkillContentXml(rawText), { allowSecretOnly: true })
          const bucket = turnsByCid.get(cid) ?? []
          bucket.push({
            conversationId: cid,
            type: turnType,
            text: scrubbedText.slice(0, 2_000),
            attachments: parseAttachmentsArray(meta?.attachments ?? parsed.attachments),
            skillNames: extractSkillNamesOnly(parsed.skills),
            agentNames: extractSkillNamesOnly(parsed.agents),
            timestamp: ts,
          })
          turnsByCid.set(cid, bucket)
        }
      } catch {
        // intentional: unreadable transcript.jsonl degrades cleanly
      }
    }

    if (root.sourceKind === "standalone") {
      const brainDir = path.join(root.rootDir, "brain")
      if (existsSync(brainDir)) {
        assertExternalPathAllowed(brainDir, "antigravityBrainDir")
        for (const entry of readdirSync(brainDir, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue
          const parentCid = entry.name
          const subDir = path.join(brainDir, parentCid, ".system_generated", "subagents")
          if (!existsSync(subDir)) continue
          for (const subFile of readdirSync(subDir, { withFileTypes: true })) {
            if (!subFile.isFile() || !subFile.name.endsWith(".json")) continue
            const filePath = path.join(subDir, subFile.name)
            assertExternalPathAllowed(filePath, "antigravitySubagentJson")
            try {
              const st = statSync(filePath)
              const parsed = JSON.parse(readFileSync(filePath, "utf8"))
              if (!isPlainRecord(parsed)) continue
              const childCid = asNonEmptyString(parsed.conversationId) ?? subFile.name.slice(0, -5)
              subagentMetaByChildCid.set(childCid, {
                parentCid,
                raw: parsed,
                updatedAt: clampValidEpochMs(Math.floor(st.mtimeMs), effectiveNowMs, effectiveNowMs),
              })
            } catch {
              // intentional: malformed subagent JSON degrades cleanly
            }
          }
        }
      }
    }
  }

  const rawTurnAnchors: DistilledTurnAnchor[] = []
  const turnsByCidDistilled = new Map<string, DistilledTurnAnchor[]>()

  for (const run of opts.runs) {
    if (run.parent_run_id !== null) continue
    const cid = cidByRunId.get(run.run_id)
    if (!cid) continue

    const rawUploads = opts.userUploadsByConversationId.get(cid) ?? []
    const uploadRefs: ObservedAttachmentRef[] = rawUploads.map((upPath) => ({
      name: path.basename(upPath),
      mime: null,
      path: upPath,
    }))

    const rawTurns = (turnsByCid.get(cid) ?? []).sort((a, b) => a.timestamp - b.timestamp)
    const runTs = opts.runTimestampsById.get(run.run_id)
    const distilledList: DistilledTurnAnchor[] = []

    if (rawTurns.some((t) => t.type === "user")) {
      let turnSeq = 0
      for (let i = 0; i < rawTurns.length; i += 1) {
        const cur = rawTurns[i]!
        if (cur.type !== "user") continue
        turnSeq += 1
        const assistantTexts: string[] = []
        let endedAt: number | null = null
        for (let j = i + 1; j < rawTurns.length; j += 1) {
          const next = rawTurns[j]!
          if (next.type === "user") break
          if (next.type === "assistant") {
            assistantTexts.push(next.text)
            endedAt = next.timestamp
          }
        }
        const assistantSummary = cleanAssistantOutcomeSummary(assistantTexts, MAX_ASSISTANT_SUMMARY_CHARS)
        const mergedAtts = turnSeq === 1 ? [...cur.attachments, ...uploadRefs] : cur.attachments
        const dedupAtts: ObservedAttachmentRef[] = []
        const seenAtt = new Set<string>()
        for (const att of mergedAtts) {
          const k = `${att.name}\0${att.path ?? ""}`
          if (!seenAtt.has(k)) {
            seenAtt.add(k)
            dedupAtts.push(att)
          }
        }
        const durationMs = endedAt !== null ? Math.max(0, endedAt - cur.timestamp) : 0
        const d = distillTurnAnchor({
          sessionId: cid,
          runId: run.run_id,
          messageId: `${cid}:t${turnSeq}`,
          turnSeq,
          displayText: cur.text,
          attachments: dedupAtts,
          comments: [],
          agentNames: cur.agentNames.length > 0 ? cur.agentNames : [run.role],
          skillNames: cur.skillNames,
          assistantOutcomeSummary: assistantSummary,
          startedAt: cur.timestamp,
          endedAt,
          durationMs,
          projectId: run.project_id,
        })
        distilledList.push(d)
        rawTurnAnchors.push(d)
      }
    } else if (uploadRefs.length > 0 || (run.title && run.title !== cid)) {
      const startedAt = runTs?.created_at ?? run.started_at
      const endedAt = runTs?.completed_at ?? null
      const assistantFallback = cleanAssistantOutcomeSummary(
        rawTurns.filter((t) => t.type === "assistant").map((t) => t.text),
        MAX_ASSISTANT_SUMMARY_CHARS,
      )
      const d = distillTurnAnchor({
        sessionId: cid,
        runId: run.run_id,
        messageId: `${cid}:t1`,
        turnSeq: 1,
        displayText: run.title,
        attachments: uploadRefs,
        comments: [],
        agentNames: [run.role],
        skillNames: [],
        assistantOutcomeSummary: assistantFallback,
        startedAt,
        endedAt,
        durationMs: endedAt !== null ? Math.max(0, endedAt - startedAt) : 0,
        projectId: run.project_id,
      })
      distilledList.push(d)
      rawTurnAnchors.push(d)
    }
    turnsByCidDistilled.set(cid, distilledList)
  }

  const taskDispatches: ObservedTaskDispatch[] = []
  const seenChildRunIds = new Set<string>()

  for (const [childCid, info] of subagentMetaByChildCid.entries()) {
    const childRunId = opts.conversationRunIds.get(childCid) ?? null
    const childRun = childRunId ? runById.get(childRunId) : undefined
    const parentRunId =
      opts.conversationRunIds.get(info.parentCid) ??
      childRun?.parent_run_id ??
      deriveRunId("antigravity", `antigravity://conversation/${info.parentCid}`)
    if (!runById.has(parentRunId) && !childRun) continue
    if (childRunId) seenChildRunIds.add(childRunId)

    const raw = info.raw
    const desc = isPlainRecord(raw.subagentDescriptor) ? raw.subagentDescriptor : null
    const workdir = opts.workdirByConversationId?.get(info.parentCid) ?? undefined
    const role = asNonEmptyString(desc?.role) ?? asNonEmptyString(desc?.typeName) ?? childRun?.role ?? "subagent"
    const taskTitle =
      asNonEmptyString(raw.description) ??
      asNonEmptyString(raw.taskTitle) ??
      asNonEmptyString(raw.title) ??
      childRun?.title ??
      role
    const childTranscriptTurns = turnsByCid.get(childCid) ?? []
    const childTranscriptPrompt = childTranscriptTurns.find((t) => t.type === "user")?.text ?? null
    const childTranscriptOutput = cleanAssistantOutcomeSummary(
      childTranscriptTurns.filter((t) => t.type === "assistant").map((t) => t.text),
      MAX_ASSISTANT_SUMMARY_CHARS,
    )
    const rawPrompt =
      asNonEmptyString(raw.prompt) ??
      asNonEmptyString(raw.taskPrompt) ??
      asNonEmptyString(raw.instructions) ??
      childTranscriptPrompt ??
      taskTitle
    const explicitScopes = Array.isArray(raw.scopePaths)
      ? raw.scopePaths.filter((x): x is string => typeof x === "string")
      : Array.isArray(raw.scope_paths)
        ? raw.scope_paths.filter((x): x is string => typeof x === "string")
        : []
    const scopePaths = extractScopePaths([rawPrompt, taskTitle], explicitScopes, workdir)
    const outputText =
      asNonEmptyString(raw.output) ??
      asNonEmptyString(raw.deliverable) ??
      asNonEmptyString(raw.summary) ??
      childTranscriptOutput ??
      ""
    const deliverableCitations = extractDeliverableCitations(outputText, 12, workdir)
    const stateStr = (asNonEmptyString(raw.state) ?? "").toUpperCase()
    const mappedStatus =
      childRun?.status === "failed" || stateStr.includes("FAIL") || stateStr.includes("ERROR")
        ? "failed"
        : childRun?.status === "cancelled" || stateStr.includes("CANCEL") || stateStr.includes("ABORT")
          ? "cancelled"
          : childRun?.status === "running" || stateStr.includes("RUNNING")
            ? "running"
            : "completed"
    const { reportedOutcome, verifiedOutcome } = classifySubagentOutcome({
      rawStatus: mappedStatus,
      outputText,
      childRunStatus: childRun?.status,
      deliverableCitationsCount: deliverableCitations.length,
    })

    const fallbackStart = clampValidEpochMs(childRun?.started_at ?? info.updatedAt, effectiveNowMs, effectiveNowMs)
    const startedAt = clampValidEpochMs(
      parseTimestampMs(raw.startedAt ?? raw.started_at, fallbackStart),
      fallbackStart,
      effectiveNowMs,
    )
    const fallbackEnd = Math.max(
      startedAt,
      clampValidEpochMs(childRun?.last_active_at ?? info.updatedAt, effectiveNowMs, effectiveNowMs),
    )
    const endedAt =
      reportedOutcome === "running"
        ? null
        : Math.max(
            startedAt,
            clampValidEpochMs(parseTimestampMs(raw.endedAt ?? raw.ended_at, fallbackEnd), fallbackEnd, effectiveNowMs),
          )
    const turnSeq =
      typeof raw.turnSeq === "number" && Number.isFinite(raw.turnSeq) && raw.turnSeq >= 1
        ? Math.trunc(raw.turnSeq)
        : (turnsByCidDistilled.get(info.parentCid)?.[0]?.turnSeq ?? 1)

    taskDispatches.push({
      dispatchId: mintDeterministicDispatchId(parentRunId, turnSeq, childCid),
      projectId: childRun?.project_id ?? runById.get(parentRunId)?.project_id ?? null,
      parentRunId,
      parentSessionId: info.parentCid,
      turnSeq,
      childRunId,
      childSessionId: childCid,
      workflowLoopId: null,
      role,
      modelRef: sanitizeModelRef(childRun?.model_ref ?? asNonEmptyString(raw.model) ?? asNonEmptyString(raw.modelRef)),
      taskTitle: scrubPortableText(taskTitle, { allowSecretOnly: true }),
      taskPromptAnchor: distillPromptAnchor(rawPrompt),
      scopePaths,
      reportedOutcome,
      verifiedOutcome,
      commitShas: [],
      deliverableCardPath: null,
      deliverableSummary: outputText ? (cleanAssistantOutcomeText(outputText, 400) ?? "") : "",
      deliverableCitations,
      invokedSkills: extractSkillNamesOnly(raw.skills),
      startedAt,
      endedAt,
      durationMs: endedAt !== null ? Math.max(0, endedAt - startedAt) : 0,
    })
  }

  for (const run of opts.runs) {
    if (!run.parent_run_id || seenChildRunIds.has(run.run_id)) continue
    const parentCid = cidByRunId.get(run.parent_run_id) ?? run.parent_run_id
    const childCid = cidByRunId.get(run.run_id) ?? null
    const childTranscriptTurns = childCid ? (turnsByCid.get(childCid) ?? []) : []
    const childPrompt = childTranscriptTurns.find((t) => t.type === "user")?.text ?? run.title
    const childOutput =
      cleanAssistantOutcomeSummary(
        childTranscriptTurns.filter((t) => t.type === "assistant").map((t) => t.text),
        MAX_ASSISTANT_SUMMARY_CHARS,
      ) ?? ""
    const isDone = run.status === "completed" || run.status === "idle"
    const isErr = run.status === "failed" || run.status === "cancelled"
    const { reportedOutcome, verifiedOutcome } = classifySubagentOutcome({
      rawStatus: run.status,
      outputText: childOutput,
      childRunStatus: run.status,
      deliverableCitationsCount: 0,
    })
    taskDispatches.push({
      dispatchId: mintDeterministicDispatchId(run.parent_run_id, 1, run.run_id),
      projectId: run.project_id,
      parentRunId: run.parent_run_id,
      parentSessionId: parentCid,
      turnSeq: 1,
      childRunId: run.run_id,
      childSessionId: childCid,
      workflowLoopId: null,
      role: run.role,
      modelRef: sanitizeModelRef(run.model_ref),
      taskTitle: scrubPortableText(run.title, { allowSecretOnly: true }),
      taskPromptAnchor: distillPromptAnchor(childPrompt),
      scopePaths: extractScopePaths([childPrompt, run.title], [], opts.workdirByConversationId?.get(parentCid) ?? undefined),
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

  const turnAnchors = mergeChildSubagentTurnAnchors({
    runs: opts.runs,
    rootAndRawTurns: rawTurnAnchors,
    taskDispatches,
    sessionIdByRunId: cidByRunId,
  })

  return { turnAnchors, taskDispatches }
}
