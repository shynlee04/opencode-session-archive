import { existsSync } from "node:fs"
import { isAbsolute } from "node:path"
import {
  computeDiskSliceSha,
  formatStalenessStatus,
  normalizeRepoPath,
  parseReadToolOutput,
  resolveDiskPath,
  splitDiskLines,
} from "../archive/primitives.ts"
import type {
  AssistantPart,
  AssistantRecord,
  BlobSink,
  BoundaryRecord,
  CompactionRecord,
  ContextRecord,
  DelegationFact,
  FileReadLedgerRow,
  FileTouchRow,
  Harness,
  Lane,
  MessageRecord,
  MessageRow,
  ModelRef,
  NormalizedMessage,
  SessionHeader,
  SessionRow,
  ShellRecord,
  SkillLoadLedgerRow,
  SkillRecord,
  UnknownRecord,
  UserRecord,
} from "../archive/types.ts"
import { sha256hex, stripBlobPrefix } from "./blob-sink.ts"
import { asArr, asNum, asObj, asStr, hydrateMessageDataWithParts, type SessionPartRow } from "./source.ts"

const BLOB_LIMIT = 4096
const DELEGATION_TOOLS = new Set(["subagent", "delegate-devin", "hivemind-delegate"])
const READ_TOOLS = new Set(["read", "read_file", "view_file"])
const TOUCH_TOOLS = new Set(["write", "edit", "patch", "apply_patch", "multi_edit", "write_to_file", "replace_file_content"])
const SKILL_TOOLS = new Set(["skill", "load_skill"])
const BOUNDARY_TYPES = new Set(["idle", "agent-switched", "model-switched", "location-switched"])
const SKILL_CONTENT_BLOCK_RE = /<skill_content\s+name="([^"]+)">([\s\S]*?)<\/skill_content>/g
const SKILL_MD_PATH_RE = /(?:^|\/)skills\/([^/]+)\/SKILL\.md$/i

export function summarizePayload(text: string, fallback: string): string {
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim()
    if (line.length > 0 && !line.startsWith("<skill_content")) {
      return line.length > 120 ? `${line.slice(0, 117)}...` : line
    }
  }
  return fallback
}

const modelRef = (value: unknown): ModelRef | null => {
  const m = asObj(value)
  const id = asStr(m.id)
  const providerID = asStr(m.providerID)
  if (id === null || providerID === null) return null
  const variant = asStr(m.variant)
  return variant === null ? { id, providerID } : { id, providerID, variant }
}

const asHarness = (value: unknown): Harness | null => {
  const s = asStr(value)
  return s === "devin" || s === "antigravity" || s === "opencode" ? s : null
}

export function harnessOf(model: ModelRef | null): Harness {
  if (model?.providerID === "devin-native" || model?.providerID === "devin") return "devin"
  if (model?.providerID === "antigravity-native" || model?.providerID === "antigravity") return "antigravity"
  return "opencode"
}

export function mergeMessageParts(data: Record<string, unknown>, parts?: readonly SessionPartRow[]): readonly unknown[] {
  if (!parts || parts.length === 0) return asArr(data.content)
  return asArr(asObj(hydrateMessageDataWithParts(data, parts)).content)
}

export function sessionHeader(
  row: SessionRow,
  info: {
    readonly root_id: string
    readonly depth: number
    readonly lane: Lane
    readonly children: readonly string[]
    readonly message_count: number
  },
): SessionHeader {
  return {
    kind: "session", schema: 1, id: row.id, project_id: row.project_id, root_id: info.root_id,
    parent_id: row.parent_id, depth: info.depth, lane: info.lane, directory: row.directory,
    title: row.title, agent: row.agent, model: row.model, harness: harnessOf(row.model),
    outcome: row.idle_outcome,
    fork: row.fork_session_id === null ? null : { from: row.fork_session_id, boundary: row.fork_boundary },
    cost: row.cost,
    tokens: {
      input: row.tokens_input, output: row.tokens_output, reasoning: row.tokens_reasoning,
      cache_read: row.tokens_cache_read, cache_write: row.tokens_cache_write,
    },
    summary: { files: row.summary_files, additions: row.summary_additions, deletions: row.summary_deletions },
    time: {
      created: row.time_created, updated: row.time_updated, idle: row.time_idle,
      compacting: row.time_compacting, archived: row.time_archived,
    },
    resume_attempts: row.resume_attempts, message_count: info.message_count, children: info.children,
  }
}

interface NormalizeCtx {
  readonly row: MessageRow
  readonly sink: BlobSink
  readonly canonicalRoot?: string
  readonly delegations: DelegationFact[]
  readonly fileReads: FileReadLedgerRow[]
  readonly skillLoads: SkillLoadLedgerRow[]
  readonly fileTouches: FileTouchRow[]
}

const baseRecord = (row: MessageRow) => ({
  id: row.id,
  raw_ref: { session_id: row.session_id, message_id: row.id, seq: row.seq },
  t: row.time_created,
})

const thinStrings = (value: unknown, sink: BlobSink): unknown => {
  if (typeof value === "string") return value.length > BLOB_LIMIT ? sink(value) : value
  if (Array.isArray(value)) return value.map((item) => thinStrings(item, sink))
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([k, item]) => [k, thinStrings(item, sink)]))
  }
  return value
}

function makeSkillRow(
  row: MessageRow, callId: string, skillName: string, body: string, sink: BlobSink, summaryFallback?: string,
): SkillLoadLedgerRow {
  const blobRef = body.length > 0 ? sink(body) : `blob:${sha256hex("")}`
  const blobSha = stripBlobPrefix(blobRef)
  return {
    session_id: row.session_id, skill_name: skillName, call_id: callId, message_id: row.id,
    seq: row.seq, loaded_seq: row.seq, load_seq: row.seq, chars: body.length, char_len: body.length,
    blob_sha: blobSha, blob_sha256: blobSha, skill_blob_sha: blobSha, blob_ref: blobRef,
    summary: summarizePayload(body, summaryFallback ?? `skill:${skillName}`),
    status: "ACTIVE — DO NOT RE-INVOKE", t: row.time_created,
  }
}

function extractInlineSkills(text: string, ctx: NormalizeCtx, callIdPrefix: string): void {
  if (!text.includes("<skill_content")) return
  for (const match of text.matchAll(SKILL_CONTENT_BLOCK_RE)) {
    const skillName = match[1]?.trim()
    if (skillName) ctx.skillLoads.push(makeSkillRow(ctx.row, `${callIdPrefix}:${skillName}`, skillName, match[2] ?? "", ctx.sink))
  }
}

function recordToolLedgers(
  ctx: NormalizeCtx, name: string, callID: string, status: string | null, rawInput: Record<string, unknown>,
  outputText: string, childSessionID: string | null, tCreated: number | null, tCompleted: number | null,
): void {
  const { row, sink, canonicalRoot } = ctx
  if (childSessionID !== null && DELEGATION_TOOLS.has(name)) {
    const prompt = asStr(rawInput.prompt)
    ctx.delegations.push({
      call_id: callID, message_id: row.id, seq: row.seq, child_session_id: childSessionID, tool: name,
      agent: asStr(rawInput.agent), harness: asHarness(rawInput.harness),
      mode: typeof rawInput.sessionID === "string" ? "continue" : "spawn",
      background: rawInput.background === true, description: asStr(rawInput.description),
      prompt_ref: prompt === null ? null : sink(prompt), status, t_created: tCreated, t_completed: tCompleted,
    })
  }
  if (status === "error") return

  if (READ_TOOLS.has(name)) {
    const rawPath = asStr(rawInput.filePath) ?? asStr(rawInput.path) ?? asStr(rawInput.AbsolutePath) ?? asStr(rawInput.file)
    if (!rawPath) return
    const capture = parseReadToolOutput(outputText, { ...rawInput, filePath: rawPath }, canonicalRoot)
    const blobSha = stripBlobPrefix(outputText.length > 0 ? sink(outputText) : `blob:${sha256hex("")}`)
    const normPath = normalizeRepoPath(rawPath, canonicalRoot)

    let diskBlobSha = capture.sliceSha
    let stalenessStatus =
      capture.isTruncated || capture.startLine > 1
        ? formatStalenessStatus("SLICE", capture.startLine, capture.endLine, capture.totalLines)
        : "FRESH — DO NOT REREAD"

    if ((canonicalRoot && canonicalRoot.length > 0) || (isAbsolute(rawPath) && existsSync(rawPath))) {
      const diskPath = resolveDiskPath(rawPath, canonicalRoot)
      if (existsSync(diskPath)) {
        const recon = computeDiskSliceSha(diskPath, capture)
        diskBlobSha = recon.diskSliceSha ?? capture.sliceSha
        stalenessStatus = recon.stalenessStatus
      }
    }

    const lineRange =
      capture.lineRange === "all" || capture.lineRange === "#all"
        ? `L${capture.startLine}-L${Math.max(capture.startLine, capture.endLine || capture.totalLines || splitDiskLines(capture.cleanText).length || 1)}`
        : capture.lineRange

    ctx.fileReads.push({
      session_id: row.session_id, path: rawPath, normalized_path: normPath,
      call_id: callID || `read:${row.id}:${row.seq}`, message_id: row.id, seq: row.seq, read_seq: row.seq,
      line_range: lineRange, start_line: capture.startLine, end_line: capture.endLine,
      total_lines: capture.totalLines, is_truncated: capture.isTruncated ? 1 : 0,
      chars: outputText.length, char_len: outputText.length, blob_sha: blobSha, blob_sha256: blobSha,
      slice_sha: capture.sliceSha, read_blob_sha: capture.sliceSha === blobSha ? `blob:${capture.sliceSha}` : capture.sliceSha,
      disk_blob_sha: diskBlobSha, summary: summarizePayload(outputText, normPath),
      staleness_status: stalenessStatus, t: row.time_created,
      updated_at: new Date(row.time_updated || row.time_created || Date.now()).toISOString(),
    })

    const skillMatch = normPath.match(SKILL_MD_PATH_RE)
    if (skillMatch?.[1]) ctx.skillLoads.push(makeSkillRow(row, callID || `skill-read:${row.id}`, skillMatch[1], outputText, sink))
    return
  }

  if (SKILL_TOOLS.has(name)) {
    const explicitName = asStr(rawInput.name) ?? asStr(rawInput.skill) ?? asStr(rawInput.id)
    const before = ctx.skillLoads.length
    extractInlineSkills(outputText, ctx, callID || `skill:${row.id}`)
    if (ctx.skillLoads.length === before && explicitName) {
      ctx.skillLoads.push(makeSkillRow(row, callID || `skill:${row.id}`, explicitName, outputText, sink))
    }
    return
  }

  if (TOUCH_TOOLS.has(name)) {
    const rawPath = asStr(rawInput.filePath) ?? asStr(rawInput.path) ?? asStr(rawInput.TargetFile) ?? asStr(rawInput.file)
    if (!rawPath) return
    const contentCandidate =
      asStr(rawInput.content) ?? asStr(rawInput.newString) ?? asStr(rawInput.CodeContent) ?? asStr(rawInput.ReplacementContent) ?? outputText
    const blobSha = stripBlobPrefix(contentCandidate.length > 0 ? sink(contentCandidate) : `blob:${sha256hex("")}`)
    const opKind = name.includes("write") ? "write" : "edit"
    ctx.fileTouches.push({
      session_id: row.session_id, message_id: row.id, call_id: callID || `${name}:${row.id}:${row.seq}`,
      seq: row.seq, tool: name, op: opKind, operation: opKind, path: rawPath,
      normalized_path: normalizeRepoPath(rawPath, canonicalRoot), detail: null, blob_sha256: blobSha, t: row.time_created,
    })
  }
}

function normalizePart(value: unknown, ctx: NormalizeCtx): AssistantPart {
  const part = asObj(value)
  if (part.type === "text") {
    const text = asStr(part.text) ?? ""
    extractInlineSkills(text, ctx, `text:${ctx.row.id}`)
    return { type: "text", text }
  }
  if (part.type === "reasoning") {
    const text = asStr(part.text)
    const encrypted = asStr(asObj(part.state).reasoningEncryptedContent)
    return {
      type: "reasoning",
      text_ref: text === null || text.length === 0 ? null : ctx.sink(text),
      chars: text?.length ?? 0,
      encrypted_bytes: encrypted?.length ?? 0,
    }
  }
  if (part.type !== "tool") return { type: "unknown-part", raw_type: asStr(part.type) ?? "", raw: value }

  const state = asObj(part.state)
  const meta = asObj(state.metadata)
  const rawInput = asObj(state.input)
  const outputText = asArr(state.content)
    .flatMap((item) => {
      const c = asObj(item)
      return c.type === "text" && typeof c.text === "string" ? [c.text] : []
    })
    .join("")
  const callID = asStr(part.id) ?? ""
  const name = asStr(part.name) ?? ""
  const status = asStr(state.status)
  const childSessionID = asStr(meta.sessionID)
  const time = asObj(part.time)
  const tCreated = asNum(time.created)
  const tCompleted = asNum(time.completed)

  recordToolLedgers(ctx, name, callID, status, rawInput, outputText, childSessionID, tCreated, tCompleted)

  const record: AssistantPart = {
    type: "tool", call_id: callID, name, status,
    time: { created: tCreated, ran: asNum(time.ran), completed: tCompleted },
    input: thinStrings(state.input, ctx.sink),
    output: outputText.length > BLOB_LIMIT ? outputText.slice(0, BLOB_LIMIT) : outputText,
    truncated: meta.truncated === true, output_path: asStr(meta.outputPath), child_session_id: childSessionID,
  }
  const withRef = outputText.length > BLOB_LIMIT ? { ...record, output_ref: ctx.sink(outputText) } : record
  return state.error === undefined ? withRef : { ...withRef, error: state.error }
}

function normalizeUser(ctx: NormalizeCtx, data: Record<string, unknown>, parts?: readonly SessionPartRow[]): UserRecord {
  const directText = asStr(data.text)
  const rawContent = parts && parts.length > 0 ? mergeMessageParts(data, parts) : asArr(data.content ?? data.parts)
  const contentText = rawContent.flatMap((p) => {
    const o = asObj(p)
    return o.type === "text" && typeof o.text === "string" ? [o.text] : []
  }).join("\n")
  const text = directText !== null && directText.length > 0 ? directText : contentText
  const textRef = text.length > 0 ? ctx.sink(text) : undefined
  extractInlineSkills(text, ctx, `user:${ctx.row.id}`)

  const skills = asArr(data.skills).map((s, idx) => {
    const skill = asObj(s)
    const skillText = asStr(skill.text)
    const id = asStr(skill.id)
    const name = asStr(skill.name)
    if ((name ?? id) && skillText !== null) {
      ctx.skillLoads.push(makeSkillRow(ctx.row, id ?? `user-skill:${ctx.row.id}:${idx}`, (name ?? id)!, skillText, ctx.sink))
    }
    return { id, name, text_ref: skillText === null ? null : ctx.sink(skillText) }
  })

  return {
    ...baseRecord(ctx.row), kind: "user", text, ...(textRef !== undefined ? { text_ref: textRef } : {}),
    agents: asArr(data.agents).flatMap((a) => {
      const n = asStr(asObj(a).name)
      return n === null ? [] : [n]
    }),
    files: asArr(data.files).map((f) => {
      const file = asObj(f)
      const blob = asStr(file.data)
      return { name: asStr(file.name), mime: asStr(file.mime), source: asStr(file.source), data_ref: blob === null ? null : ctx.sink(blob) }
    }),
    skills,
  }
}

function normalizeSkill(ctx: NormalizeCtx, data: Record<string, unknown>): SkillRecord {
  const name = asStr(data.name) ?? asStr(data.skill) ?? asStr(data.id)
  const description = asStr(data.description)
  const rawText = asStr(data.text) ?? asStr(data.content) ?? ""
  if (name) {
    ctx.skillLoads.push(
      makeSkillRow(ctx.row, asStr(data.call_id) ?? asStr(data.id) ?? ctx.row.id, name, rawText, ctx.sink, description ?? `skill:${name}`),
    )
  }
  return {
    ...baseRecord(ctx.row), kind: "skill", name, description,
    text: rawText.length > BLOB_LIMIT ? rawText.slice(0, BLOB_LIMIT) : rawText,
    text_ref: rawText.length > 0 ? ctx.sink(rawText) : null, chars: rawText.length,
  }
}

function normalizeShell(ctx: NormalizeCtx, data: Record<string, unknown>): ShellRecord {
  const inputObj = asObj(data.input)
  const rawOutput = asStr(data.output) ?? asStr(data.text) ??
    asArr(data.content).flatMap((c) => (typeof asObj(c).text === "string" ? [asObj(c).text as string] : [])).join("")
  return {
    ...baseRecord(ctx.row), kind: "shell",
    command: asStr(data.command) ?? asStr(inputObj.command), cwd: asStr(data.cwd) ?? asStr(inputObj.cwd),
    exit_code: asNum(data.exitCode) ?? asNum(data.exit_code),
    output: rawOutput.length > BLOB_LIMIT ? rawOutput.slice(0, BLOB_LIMIT) : rawOutput,
    output_ref: rawOutput.length > 0 ? ctx.sink(rawOutput) : null,
  }
}

function normalizeAssistant(ctx: NormalizeCtx, data: Record<string, unknown>, parts?: readonly SessionPartRow[]): AssistantRecord {
  const time = asObj(data.time)
  const completed = asNum(time.completed)
  const record: AssistantRecord = {
    ...baseRecord(ctx.row), kind: "assistant", agent: asStr(data.agent), model: modelRef(data.model),
    finish: asStr(data.finish), cost: asNum(data.cost), tokens: data.tokens ?? null,
    time: { created: asNum(time.created), completed }, incomplete: completed === null,
    parts: mergeMessageParts(data, parts).map((part) => normalizePart(part, ctx)),
  }
  const extras: Record<string, unknown> = {}
  for (const key of ["error", "retry", "snapshot"] as const) if (data[key] !== undefined) extras[key] = data[key]
  return { ...record, ...extras }
}

function normalizeContext(ctx: NormalizeCtx, data: Record<string, unknown>): ContextRecord {
  const meta = asObj(data.metadata)
  const text = asStr(data.text)
  return {
    ...baseRecord(ctx.row), kind: "context", source: asStr(meta.source) ?? asStr(meta.notice) ?? ctx.row.type,
    description: asStr(data.description),
    paths: asArr(asObj(meta.instruction).paths).flatMap((p) => { const s = asStr(p); return s === null ? [] : [s] }),
    text_ref: text === null || text.length === 0 ? null : ctx.sink(text),
  }
}

function normalizeCompaction(ctx: NormalizeCtx, data: Record<string, unknown>, prevSeq: number | null): CompactionRecord {
  const summary = asStr(data.summary)
  const summaryRef = summary !== null && summary.length > 0 ? ctx.sink(summary) : null
  return {
    ...baseRecord(ctx.row), kind: "compaction", reason: asStr(data.reason), status: asStr(data.status),
    summary, ...(summaryRef !== null ? { summary_ref: summaryRef } : {}), recent: asStr(data.recent),
    tokens: data.tokens ?? null, covers_through_seq: prevSeq,
  }
}

function normalizeBoundary(row: MessageRow, data: Record<string, unknown>): BoundaryRecord {
  const rest: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(data)) if (key !== "time" && key !== "providerState") rest[key] = value
  return { ...baseRecord(row), kind: "boundary", subtype: row.type as BoundaryRecord["subtype"], ...rest }
}

export function normalizeMessage(
  row: MessageRow, sink: BlobSink, prevSeq: number | null, canonicalRoot?: string, parts?: readonly SessionPartRow[],
): NormalizedMessage {
  const ctx: NormalizeCtx = { row, sink, canonicalRoot, delegations: [], fileReads: [], skillLoads: [], fileTouches: [] }
  const data = asObj(row.data)
  const record: MessageRecord =
    row.type === "user" ? normalizeUser(ctx, data, parts)
      : row.type === "assistant" ? normalizeAssistant(ctx, data, parts)
        : row.type === "skill" ? normalizeSkill(ctx, data)
          : row.type === "shell" ? normalizeShell(ctx, data)
            : row.type === "synthetic" || row.type === "system" ? normalizeContext(ctx, data)
              : row.type === "compaction" ? normalizeCompaction(ctx, data, prevSeq)
                : BOUNDARY_TYPES.has(row.type) ? normalizeBoundary(row, data)
                  : ({ ...baseRecord(row), kind: "unknown", raw_type: row.type, data: row.data } satisfies UnknownRecord)
  return { record, delegations: ctx.delegations, fileReads: ctx.fileReads, skillLoads: ctx.skillLoads, fileTouches: ctx.fileTouches }
}

export function normalizeSessionMessages(
  rows: readonly MessageRow[],
  sink: BlobSink,
  options: { readonly partsByMessage?: ReadonlyMap<string, readonly SessionPartRow[]>; readonly canonicalRoot?: string; readonly initialPrevSeq?: number | null } = {},
): NormalizedMessage[] {
  const out: NormalizedMessage[] = []
  let prevSeq: number | null = options.initialPrevSeq ?? null
  for (const row of rows) {
    out.push(normalizeMessage(row, sink, prevSeq, options.canonicalRoot, options.partsByMessage?.get(row.id)))
    prevSeq = row.seq
  }
  return out
}

export function foldSessionLedgers(
  rawReads: readonly FileReadLedgerRow[], rawSkills: readonly SkillLoadLedgerRow[], rawTouches: readonly FileTouchRow[],
): { readonly fileReads: FileReadLedgerRow[]; readonly skillLoads: SkillLoadLedgerRow[]; readonly fileTouches: FileTouchRow[] } {
  const readsByKey = new Map<string, FileReadLedgerRow>()
  for (const r of rawReads) {
    const key = `${r.session_id}\0${r.path}`
    const prev = readsByKey.get(key)
    if (!prev || r.read_seq >= prev.read_seq) {
      const lr = r.line_range === "all" || r.line_range === "#all"
        ? `L${r.start_line ?? 1}-L${Math.max(r.start_line ?? 1, r.end_line ?? r.total_lines ?? 1)}`
        : r.line_range
      readsByKey.set(key, lr === r.line_range ? r : { ...r, line_range: lr })
    }
  }
  for (const touch of rawTouches) {
    for (const [key, readRow] of readsByKey.entries()) {
      if (readRow.session_id === touch.session_id && (readRow.path === touch.path || readRow.normalized_path === touch.normalized_path) && touch.seq > readRow.read_seq) {
        readsByKey.set(key, {
          ...readRow, disk_blob_sha: touch.blob_sha256,
          staleness_status: formatStalenessStatus("STALE", readRow.start_line ?? 1, readRow.end_line ?? 1, readRow.total_lines ?? null),
        })
      }
    }
  }
  const skillsByKey = new Map<string, SkillLoadLedgerRow>()
  for (const s of rawSkills) {
    const key = `${s.session_id}\0${s.skill_name}`
    const prev = skillsByKey.get(key)
    if (!prev || s.load_seq >= prev.load_seq) skillsByKey.set(key, s)
  }
  const touchesByKey = new Map<string, FileTouchRow>()
  for (const t of rawTouches) touchesByKey.set(`${t.session_id}\0${t.message_id}\0${t.call_id}\0${t.path}`, t)
  return { fileReads: [...readsByKey.values()], skillLoads: [...skillsByKey.values()], fileTouches: [...touchesByKey.values()] }
}

export function extractSessionLedgers(
  rows: readonly MessageRow[], sink: BlobSink, canonicalRoot?: string, partsByMessage?: ReadonlyMap<string, readonly SessionPartRow[]>,
): { readonly fileReads: FileReadLedgerRow[]; readonly skillLoads: SkillLoadLedgerRow[]; readonly fileTouches: FileTouchRow[] } {
  const rawReads: FileReadLedgerRow[] = []
  const rawSkills: SkillLoadLedgerRow[] = []
  const rawTouches: FileTouchRow[] = []
  let prevSeq: number | null = null
  for (const row of rows) {
    const norm = normalizeMessage(row, sink, prevSeq, canonicalRoot, partsByMessage?.get(row.id))
    rawReads.push(...norm.fileReads)
    rawSkills.push(...norm.skillLoads)
    rawTouches.push(...norm.fileTouches)
    prevSeq = row.seq
  }
  return foldSessionLedgers(rawReads, rawSkills, rawTouches)
}
