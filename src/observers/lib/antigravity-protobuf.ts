import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import type {
  CompactionEpochRecord,
  ExecutionRunMode,
  ExecutionRunRecord,
  ExecutionRunStatus,
  ForeignRunLinkRecord,
} from "../../core/index.ts"
import {
  assertExternalPathAllowed,
  asNonEmptyString,
  deriveRunId,
  excerptText,
  isPlainRecord,
  orderExecutionRunsTopologically,
  parseTimestampMs,
  sanitizeModelRef,
  type ExecutionRunTimestamps,
  type ObservedAttachmentRef,
  type ObservedCommandEvent,
  type ObservedTurnAnchor,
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

export interface DecodedAntigravitySummaryProtobuf {
  readonly parentConversationId: string | null
  readonly rootConversationId: string | null
  readonly depth: number | null
  readonly typeName: string | null
  readonly role: string | null
  readonly modelTier: string | null
  readonly workspaceUris: readonly string[]
}

export interface ParsedPbtxtAnnotation {
  readonly lastUserViewTimeMs: number | null
  readonly title: string | null
}

export interface StewardBindingLike {
  readonly hostSessionId: string
  readonly hostRunId: string
  readonly foreignSessionId: string
  readonly harness: string
  readonly model: string | null
}

export interface CollapseCanonicalExecutionTreeInput {
  readonly opencodeResult?: {
    readonly runs: readonly ExecutionRunRecord[]
    readonly stewardBindings?: readonly StewardBindingLike[]
    readonly compactionEpochs?: readonly CompactionEpochRecord[]
    readonly turnAnchors?: readonly (ObservedTurnAnchor | DistilledTurnAnchor)[]
    readonly taskDispatches?: readonly ObservedTaskDispatch[]
    readonly commandEvents?: readonly ObservedCommandEvent[]
  }
  readonly antigravityResult?: {
    readonly runs: readonly ExecutionRunRecord[]
    readonly foreignRunLinks?: readonly ForeignRunLinkRecord[]
    readonly compactionEpochs?: readonly CompactionEpochRecord[]
    readonly turnAnchors?: readonly (ObservedTurnAnchor | DistilledTurnAnchor)[]
    readonly taskDispatches?: readonly ObservedTaskDispatch[]
    readonly commandEvents?: readonly ObservedCommandEvent[]
  }
  readonly extraRuns?: readonly ExecutionRunRecord[]
  readonly extraLinks?: readonly ForeignRunLinkRecord[]
}

export interface CollapseCanonicalExecutionTreeResult {
  readonly runs: readonly ExecutionRunRecord[]
  readonly collapsedCount: number
  readonly canonicalRunIdByOriginalRunId: ReadonlyMap<string, string>
  readonly compactionEpochs: readonly CompactionEpochRecord[]
  readonly turnAnchors: readonly DistilledTurnAnchor[]
  readonly taskDispatches: readonly ObservedTaskDispatch[]
  readonly commandEvents: readonly ObservedCommandEvent[]
}

const MAX_PROTO_FIELDS = 256
const TERMINAL_RUN_STATUSES = new Set<ExecutionRunStatus>(["idle", "completed", "failed", "cancelled", "stale_snapshot"])

function readVarint(
  bytes: Uint8Array,
  startOffset: number,
): { readonly value: number; readonly nextOffset: number } | null {
  let offset = startOffset
  let result = 0
  let shift = 0
  while (offset < bytes.length && shift <= 49) {
    const byte = bytes[offset]!
    offset += 1
    result += (byte & 0x7f) * 2 ** shift
    if ((byte & 0x80) === 0) {
      return { value: result, nextOffset: offset }
    }
    shift += 7
  }
  return null
}

function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes)
  } catch {
    // intentional: arbitrary binary payload falls back to empty string
    return ""
  }
}

function isPrintableIdentifier(text: string): boolean {
  if (!text || text.length > 512) return false
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code < 0x20 || code === 0x7f || code === 0xfffd) return false
  }
  return true
}

function parseDescriptorF8(buf: Uint8Array): {
  readonly typeName: string | null
  readonly role: string | null
  readonly modelTier: string | null
} {
  let typeName: string | null = null
  let role: string | null = null
  let modelTier: string | null = null
  let offset = 0
  let fields = 0
  while (offset < buf.length && fields < MAX_PROTO_FIELDS) {
    fields += 1
    const tag = readVarint(buf, offset)
    if (!tag || tag.value <= 0) break
    const fieldNum = tag.value >>> 3
    const wireType = tag.value & 0x07
    offset = tag.nextOffset
    if (wireType === 0) {
      const val = readVarint(buf, offset)
      if (!val) break
      offset = val.nextOffset
    } else if (wireType === 1) {
      if (offset + 8 > buf.length) break
      offset += 8
    } else if (wireType === 2) {
      const len = readVarint(buf, offset)
      if (!len || len.value < 0 || len.nextOffset + len.value > buf.length) break
      const slice = buf.subarray(len.nextOffset, len.nextOffset + len.value)
      offset = len.nextOffset + len.value
      const txt = decodeUtf8(slice)
      if (isPrintableIdentifier(txt)) {
        if (fieldNum === 1 && !typeName) typeName = txt.trim()
        else if (fieldNum === 2 && !role) role = txt.trim()
        else if (fieldNum === 12 && !modelTier) modelTier = txt.trim()
      }
    } else if (wireType === 5) {
      if (offset + 4 > buf.length) break
      offset += 4
    } else {
      break
    }
  }
  return { typeName, role, modelTier }
}

function parseWorkspaceF9(buf: Uint8Array): string | null {
  let offset = 0
  let fields = 0
  while (offset < buf.length && fields < 32) {
    fields += 1
    const tag = readVarint(buf, offset)
    if (!tag || tag.value <= 0) break
    const fieldNum = tag.value >>> 3
    const wireType = tag.value & 0x07
    offset = tag.nextOffset
    if (wireType === 0) {
      const val = readVarint(buf, offset)
      if (!val) break
      offset = val.nextOffset
    } else if (wireType === 1) {
      if (offset + 8 > buf.length) break
      offset += 8
    } else if (wireType === 2) {
      const len = readVarint(buf, offset)
      if (!len || len.value < 0 || len.nextOffset + len.value > buf.length) break
      const slice = buf.subarray(len.nextOffset, len.nextOffset + len.value)
      offset = len.nextOffset + len.value
      if (fieldNum === 1) {
        const txt = decodeUtf8(slice).trim()
        if (isPrintableIdentifier(txt)) return txt
      }
    } else if (wireType === 5) {
      if (offset + 4 > buf.length) break
      offset += 4
    } else {
      break
    }
  }
  return null
}

function parseMetadataBlob(buf: Uint8Array, depthLevel: number): DecodedAntigravitySummaryProtobuf {
  let parentConversationId: string | null = null
  let rootConversationId: string | null = null
  let depth: number | null = null
  let typeName: string | null = null
  let role: string | null = null
  let modelTier: string | null = null
  const workspaceUris: string[] = []

  let offset = 0
  let fields = 0
  while (offset < buf.length && fields < MAX_PROTO_FIELDS) {
    fields += 1
    const tag = readVarint(buf, offset)
    if (!tag || tag.value <= 0) break
    const fieldNum = tag.value >>> 3
    const wireType = tag.value & 0x07
    offset = tag.nextOffset

    if (wireType === 0) {
      const val = readVarint(buf, offset)
      if (!val) break
      offset = val.nextOffset
      if (fieldNum === 17 && depth === null && val.value >= 0 && val.value <= 32) {
        depth = val.value
      }
    } else if (wireType === 1) {
      if (offset + 8 > buf.length) break
      offset += 8
    } else if (wireType === 2) {
      const len = readVarint(buf, offset)
      if (!len || len.value < 0 || len.nextOffset + len.value > buf.length) break
      const slice = buf.subarray(len.nextOffset, len.nextOffset + len.value)
      offset = len.nextOffset + len.value

      if (fieldNum === 5) {
        const txt = decodeUtf8(slice).trim()
        if (isPrintableIdentifier(txt) && !parentConversationId) parentConversationId = txt
      } else if (fieldNum === 6) {
        const txt = decodeUtf8(slice).trim()
        if (isPrintableIdentifier(txt) && !rootConversationId) rootConversationId = txt
      } else if (fieldNum === 7) {
        const txt = decodeUtf8(slice).trim()
        if (isPrintableIdentifier(txt) && !workspaceUris.includes(txt)) workspaceUris.push(txt)
      } else if (fieldNum === 8) {
        const desc = parseDescriptorF8(slice)
        typeName ??= desc.typeName
        role ??= desc.role
        modelTier ??= desc.modelTier
      } else if (fieldNum === 9) {
        const ws = parseWorkspaceF9(slice)
        if (ws && !workspaceUris.includes(ws)) workspaceUris.push(ws)
      } else if (fieldNum === 17 && depthLevel < 2) {
        const nested = parseMetadataBlob(slice, depthLevel + 1)
        parentConversationId ??= nested.parentConversationId
        rootConversationId ??= nested.rootConversationId
        depth ??= nested.depth
        typeName ??= nested.typeName
        role ??= nested.role
        modelTier ??= nested.modelTier
        for (const u of nested.workspaceUris) {
          if (!workspaceUris.includes(u)) workspaceUris.push(u)
        }
      }
    } else if (wireType === 5) {
      if (offset + 4 > buf.length) break
      offset += 4
    } else {
      break
    }
  }

  return { parentConversationId, rootConversationId, depth, typeName, role, modelTier, workspaceUris }
}

export function decodeAntigravityRawSummaryProtobuf(
  rawBytes: Uint8Array | ArrayBuffer | Buffer | null | undefined,
): DecodedAntigravitySummaryProtobuf {
  if (!rawBytes) {
    return {
      parentConversationId: null,
      rootConversationId: null,
      depth: null,
      typeName: null,
      role: null,
      modelTier: null,
      workspaceUris: [],
    }
  }
  const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes)
  if (bytes.length === 0) {
    return {
      parentConversationId: null,
      rootConversationId: null,
      depth: null,
      typeName: null,
      role: null,
      modelTier: null,
      workspaceUris: [],
    }
  }
  try {
    return parseMetadataBlob(bytes, 0)
  } catch {
    // intentional: fail-soft protobuf decoder returns empty metadata on malformed input
    return {
      parentConversationId: null,
      rootConversationId: null,
      depth: null,
      typeName: null,
      role: null,
      modelTier: null,
      workspaceUris: [],
    }
  }
}

export function parseAnnotationPbtxt(text: string): ParsedPbtxtAnnotation {
  let lastUserViewTimeMs: number | null = null
  const viewMatch = /last_user_view_time\s*:\s*\{[^}]*?seconds\s*:\s*(\d+)(?:[^}]*?nanos\s*:\s*(\d+))?[^}]*\}/i.exec(text)
  if (viewMatch) {
    const sec = Number(viewMatch[1])
    const nanos = viewMatch[2] ? Number(viewMatch[2]) : 0
    if (Number.isFinite(sec) && sec > 0) {
      lastUserViewTimeMs = sec * 1000 + Math.floor((Number.isFinite(nanos) ? nanos : 0) / 1_000_000)
    }
  }
  const titleMatch = /^(?:title|summary)\s*:\s*"([^"\n]+)"/m.exec(text)
  const title = titleMatch ? asNonEmptyString(titleMatch[1]) : null
  return { lastUserViewTimeMs, title }
}

export function resolveStructuralAntigravityMode(opts: {
  readonly typeName?: string | null
  readonly agentName?: string | null
  readonly transcriptMode?: ExecutionRunMode | null
  readonly hasTeamworkArtifact?: boolean
  readonly parentId?: string | null
}): ExecutionRunMode {
  const structuralTag = (opts.typeName ?? opts.agentName ?? "").trim().toLowerCase()
  if (opts.hasTeamworkArtifact || structuralTag.startsWith("teamwork") || structuralTag.includes("teamwork_")) {
    return "teamwork"
  }
  if (structuralTag.startsWith("boost") || structuralTag.includes("boost_")) {
    return "boost"
  }
  if (structuralTag.startsWith("swarm") || structuralTag.includes("swarm_")) {
    return "swarm"
  }
  if (opts.transcriptMode) return opts.transcriptMode
  if (opts.parentId) return "subagent"
  return "interactive"
}

export function resolveAntigravityRole(opts: {
  readonly role?: string | null
  readonly typeName?: string | null
  readonly agentName?: string | null
  readonly parentId?: string | null
}): string {
  return (
    asNonEmptyString(opts.role) ??
    asNonEmptyString(opts.typeName) ??
    asNonEmptyString(opts.agentName) ??
    (opts.parentId ? "subagent" : "lead")
  )
}

function isGenericRunTitle(run: ExecutionRunRecord): boolean {
  const t = run.title.trim()
  if (!t) return true
  if (run.native_uri.endsWith(`/${t}`)) return true
  if (t.startsWith("ses_fsub") || t.startsWith(`${run.harness}:`)) return true
  return false
}

export function collapseCanonicalExecutionTree(
  input: CollapseCanonicalExecutionTreeInput,
): CollapseCanonicalExecutionTreeResult {
  const allRuns = [
    ...(input.opencodeResult?.runs ?? []),
    ...(input.antigravityResult?.runs ?? []),
    ...(input.extraRuns ?? []),
  ]
  const runById = new Map<string, ExecutionRunRecord>()
  for (const r of allRuns) {
    runById.set(r.run_id, r)
  }

  const allLinks: ForeignRunLinkRecord[] = [
    ...(input.antigravityResult?.foreignRunLinks ?? []),
    ...(input.extraLinks ?? []),
  ]

  const bindingByHostRunId = new Map<string, StewardBindingLike>()
  for (const b of input.opencodeResult?.stewardBindings ?? []) {
    bindingByHostRunId.set(b.hostRunId, b)
  }

  const collapseIntoHost = new Map<string, string>()
  const hostByForeignId = new Map<string, string>()

  // 1. Collapse Steward foreignRunLinks (host_run_id <-> foreign_run_id) 1-to-1
  for (const link of allLinks) {
    if (!runById.has(link.host_run_id) || !runById.has(link.foreign_run_id)) continue
    const existingHost = hostByForeignId.get(link.foreign_run_id)
    if (existingHost && existingHost !== link.host_run_id) {
      // Deduplicate duplicate ses_fsub* mirrors pointing to the same foreign run
      const existingRun = runById.get(existingHost)!
      const candidateRun = runById.get(link.host_run_id)!
      const existingIsFsub = existingRun.native_uri.includes("ses_fsub")
      const candidateIsFsub = candidateRun.native_uri.includes("ses_fsub")
      if (existingIsFsub && !candidateIsFsub) {
        collapseIntoHost.set(existingHost, link.host_run_id)
        hostByForeignId.set(link.foreign_run_id, link.host_run_id)
        collapseIntoHost.set(link.foreign_run_id, link.host_run_id)
      } else {
        collapseIntoHost.set(link.host_run_id, existingHost)
      }
      continue
    }
    hostByForeignId.set(link.foreign_run_id, link.host_run_id)
    collapseIntoHost.set(link.foreign_run_id, link.host_run_id)
  }

  const resolveCanonicalId = (rawId: string): string => {
    let cur = rawId
    const seen = new Set<string>([cur])
    while (collapseIntoHost.has(cur)) {
      const next = collapseIntoHost.get(cur)!
      if (seen.has(next)) break
      seen.add(next)
      cur = next
    }
    return cur
  }

  // Merge foreign runs into their canonical host run
  const mergedRunsById = new Map<string, ExecutionRunRecord>()
  for (const run of allRuns) {
    const targetId = resolveCanonicalId(run.run_id)
    if (targetId === run.run_id) {
      mergedRunsById.set(run.run_id, {
        ...run,
        model_ref: sanitizeModelRef(run.model_ref),
      })
    }
  }

  let collapsedCount = 0
  for (const [sourceId] of collapseIntoHost.entries()) {
    const targetId = resolveCanonicalId(sourceId)
    if (targetId === sourceId) continue
    const sourceRun = runById.get(sourceId)
    const targetRun = mergedRunsById.get(targetId)
    if (!sourceRun || !targetRun) continue
    collapsedCount += 1

    const binding = bindingByHostRunId.get(targetId)
    const mergedModel =
      sanitizeModelRef(sourceRun.model_ref) ??
      sanitizeModelRef(binding?.model) ??
      sanitizeModelRef(targetRun.model_ref)

    const mergedStatus =
      TERMINAL_RUN_STATUSES.has(sourceRun.status) &&
      (!TERMINAL_RUN_STATUSES.has(targetRun.status) || sourceRun.last_active_at >= targetRun.last_active_at)
        ? sourceRun.status
        : targetRun.status

    const mergedMode: ExecutionRunMode =
      sourceRun.mode !== "interactive" && sourceRun.mode !== "subagent" ? sourceRun.mode : targetRun.mode
    const mergedRole =
      sourceRun.role !== "lead" && sourceRun.role !== "subagent" ? sourceRun.role : targetRun.role
    const mergedTitle = isGenericRunTitle(targetRun) && !isGenericRunTitle(sourceRun) ? sourceRun.title : targetRun.title

    mergedRunsById.set(targetId, {
      ...targetRun,
      mode: mergedMode,
      role: mergedRole,
      model_ref: mergedModel,
      title: mergedTitle,
      status: mergedStatus,
      step_count: Math.max(targetRun.step_count, sourceRun.step_count),
      tok_in: Math.max(targetRun.tok_in, sourceRun.tok_in),
      tok_cache_read: Math.max(targetRun.tok_cache_read, sourceRun.tok_cache_read),
      tok_out: Math.max(targetRun.tok_out, sourceRun.tok_out),
      started_at: Math.min(targetRun.started_at, sourceRun.started_at),
      last_active_at: Math.max(targetRun.last_active_at, sourceRun.last_active_at),
      last_head_sha: targetRun.last_head_sha ?? sourceRun.last_head_sha,
    })
  }

  // Re-parent and clamp depth strictly to D0..D3 (0..3)
  const computeDepthAndRoot = (runId: string): { readonly rootRunId: string; readonly depth: number } => {
    let cur = runId
    let depth = 0
    const seen = new Set<string>([cur])
    while (depth < 16) {
      const r = mergedRunsById.get(cur)
      const parentRaw = r?.parent_run_id ? resolveCanonicalId(r.parent_run_id) : null
      if (!parentRaw || parentRaw === cur || !mergedRunsById.has(parentRaw) || seen.has(parentRaw)) break
      seen.add(parentRaw)
      cur = parentRaw
      depth += 1
    }
    return { rootRunId: cur, depth: Math.min(3, depth) }
  }

  const finalRuns: ExecutionRunRecord[] = []
  for (const run of mergedRunsById.values()) {
    const parentId = run.parent_run_id ? resolveCanonicalId(run.parent_run_id) : null
    const supersedesId = run.supersedes_run_id ? resolveCanonicalId(run.supersedes_run_id) : null
    const { rootRunId, depth } = computeDepthAndRoot(run.run_id)
    finalRuns.push({
      ...run,
      parent_run_id: parentId && parentId !== run.run_id && mergedRunsById.has(parentId) ? parentId : null,
      supersedes_run_id:
        supersedesId && supersedesId !== run.run_id && mergedRunsById.has(supersedesId) ? supersedesId : null,
      root_run_id: rootRunId,
      depth,
    })
  }

  const canonicalRunIdByOriginalRunId = new Map<string, string>()
  for (const r of allRuns) {
    canonicalRunIdByOriginalRunId.set(r.run_id, resolveCanonicalId(r.run_id))
  }

  const epochSeen = new Set<string>()
  const compactionEpochs: CompactionEpochRecord[] = []
  for (const ep of [
    ...(input.opencodeResult?.compactionEpochs ?? []),
    ...(input.antigravityResult?.compactionEpochs ?? []),
  ]) {
    const mappedRunId = resolveCanonicalId(ep.run_id)
    const dedupeKey = `${mappedRunId}\0${ep.seq}`
    if (epochSeen.has(dedupeKey)) continue
    epochSeen.add(dedupeKey)
    compactionEpochs.push({ ...ep, run_id: mappedRunId })
  }

  const rawTurns = [
    ...(input.opencodeResult?.turnAnchors ?? []),
    ...(input.antigravityResult?.turnAnchors ?? []),
  ]
  const isDistilledTurn = (t: ObservedTurnAnchor | DistilledTurnAnchor): t is DistilledTurnAnchor =>
    "turnId" in t && "pivotKind" in t

  const turnSeen = new Set<string>()
  const turnAnchors: DistilledTurnAnchor[] = []
  for (const t of rawTurns) {
    const mappedRunId = resolveCanonicalId(t.runId)
    const distilled: DistilledTurnAnchor = isDistilledTurn(t)
      ? { ...t, runId: mappedRunId }
      : distillTurnAnchor({ ...t, runId: mappedRunId })
    const key = `${mappedRunId}\0${distilled.turnSeq}\0${distilled.messageId}`
    if (turnSeen.has(key)) continue
    turnSeen.add(key)
    turnAnchors.push(distilled)
  }

  const rawDispatches = [
    ...(input.opencodeResult?.taskDispatches ?? []),
    ...(input.antigravityResult?.taskDispatches ?? []),
  ]
  const dispatchByKey = new Map<string, ObservedTaskDispatch>()
  for (const d of rawDispatches) {
    const mappedParent = resolveCanonicalId(d.parentRunId)
    const mappedChild = d.childRunId ? resolveCanonicalId(d.childRunId) : null
    const mapped: ObservedTaskDispatch = {
      ...d,
      parentRunId: mappedParent,
      childRunId: mappedChild,
    }
    const dedupeKey = mappedChild ? `child:${mappedParent}:${mappedChild}` : `id:${mapped.dispatchId}`
    const prev = dispatchByKey.get(dedupeKey)
    if (!prev || mapped.taskPromptAnchor.length > prev.taskPromptAnchor.length) {
      dispatchByKey.set(dedupeKey, mapped)
    }
  }
  const taskDispatches = [...dispatchByKey.values()]

  const commandEvents: ObservedCommandEvent[] = [
    ...(input.opencodeResult?.commandEvents ?? []),
    ...(input.antigravityResult?.commandEvents ?? []),
  ].map((ev) => ({
    ...ev,
    runId: ev.runId ? resolveCanonicalId(ev.runId) : null,
  }))

  return {
    runs: orderExecutionRunsTopologically(finalRuns),
    collapsedCount,
    canonicalRunIdByOriginalRunId,
    compactionEpochs,
    turnAnchors,
    taskDispatches,
    commandEvents,
  }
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
    const name = typeof item === "string" ? asNonEmptyString(item) : isPlainRecord(item) ? asNonEmptyString(item.name) : null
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
}): {
  readonly turnAnchors: DistilledTurnAnchor[]
  readonly taskDispatches: ObservedTaskDispatch[]
} {
  const runById = new Map(opts.runs.map((r) => [r.run_id, r]))
  const cidByRunId = new Map<string, string>()
  for (const [cid, rid] of opts.conversationRunIds.entries()) {
    cidByRunId.set(rid, cid)
  }

  interface RawTranscriptTurn {
    readonly conversationId: string
    readonly type: "user" | "assistant"
    readonly text: string
    readonly attachments: ObservedAttachmentRef[]
    readonly skillNames: string[]
    readonly agentNames: string[]
    readonly timestamp: number
  }

  const turnsByCid = new Map<string, RawTranscriptTurn[]>()
  const subagentMetaByChildCid = new Map<string, { readonly parentCid: string; readonly raw: Record<string, unknown>; readonly updatedAt: number }>()

  for (const root of opts.roots) {
    const transcriptPath = path.join(root.rootDir, "transcript.jsonl")
    if (existsSync(transcriptPath)) {
      assertExternalPathAllowed(transcriptPath, "antigravityTranscript")
      try {
        const st = statSync(transcriptPath)
        if (st.isFile() && st.size > 0 && st.size <= 4_194_304) {
          const lines = readFileSync(transcriptPath, "utf8").split(/\r?\n/)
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
            if (rawType !== "user" && rawType !== "assistant") continue
            const rawText =
              asNonEmptyString(meta?.displayText) ??
              asNonEmptyString(parsed.displayText) ??
              asNonEmptyString(parsed.text) ??
              asNonEmptyString(parsed.prompt) ??
              ""
            if (!rawText) continue

            const ts = parseTimestampMs(parsed.timestamp ?? parsed.updated_at ?? parsed.created_at, Date.now())
            const bucket = turnsByCid.get(cid) ?? []
            bucket.push({
              conversationId: cid,
              type: rawType,
              text: stripSkillContentXml(rawText).slice(0, 2_000),
              attachments: parseAttachmentsArray(meta?.attachments ?? parsed.attachments),
              skillNames: extractSkillNamesOnly(parsed.skills),
              agentNames: extractSkillNamesOnly(parsed.agents),
              timestamp: ts,
            })
            turnsByCid.set(cid, bucket)
          }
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
            try {
              const st = statSync(filePath)
              const parsed = JSON.parse(readFileSync(filePath, "utf8"))
              if (!isPlainRecord(parsed)) continue
              const childCid = asNonEmptyString(parsed.conversationId) ?? subFile.name.slice(0, -5)
              subagentMetaByChildCid.set(childCid, { parentCid, raw: parsed, updatedAt: Math.floor(st.mtimeMs) })
            } catch {
              // intentional: malformed subagent JSON degrades cleanly
            }
          }
        }
      }
    }
  }

  const turnAnchors: DistilledTurnAnchor[] = []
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
        let assistantSummary: string | null = null
        let endedAt: number | null = null
        for (let j = i + 1; j < rawTurns.length; j += 1) {
          const next = rawTurns[j]!
          if (next.type === "user") break
          if (next.type === "assistant") {
            assistantSummary = excerptText(next.text, 320)
            endedAt = next.timestamp
          }
        }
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
        turnAnchors.push(d)
      }
    } else if (uploadRefs.length > 0 || (run.title && run.title !== cid)) {
      const startedAt = runTs?.created_at ?? run.started_at
      const endedAt = runTs?.completed_at ?? null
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
        assistantOutcomeSummary: null,
        startedAt,
        endedAt,
        durationMs: endedAt !== null ? Math.max(0, endedAt - startedAt) : 0,
        projectId: run.project_id,
      })
      distilledList.push(d)
      turnAnchors.push(d)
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
    const rawPrompt =
      asNonEmptyString(raw.prompt) ??
      asNonEmptyString(raw.taskPrompt) ??
      asNonEmptyString(raw.instructions) ??
      taskTitle
    const explicitScopes = Array.isArray(raw.scopePaths)
      ? raw.scopePaths.filter((x): x is string => typeof x === "string")
      : Array.isArray(raw.scope_paths)
        ? raw.scope_paths.filter((x): x is string => typeof x === "string")
        : []
    const scopePaths = extractScopePaths([rawPrompt, taskTitle], explicitScopes, workdir)
    const outputText = asNonEmptyString(raw.output) ?? asNonEmptyString(raw.deliverable) ?? ""
    const deliverableCitations = extractDeliverableCitations(outputText, 12, workdir)
    const stateStr = (asNonEmptyString(raw.state) ?? "").toUpperCase()
    const reportedOutcome =
      childRun?.status === "failed" || stateStr.includes("FAIL") || stateStr.includes("ERROR")
        ? "failed"
        : childRun?.status === "cancelled" || stateStr.includes("CANCEL") || stateStr.includes("ABORT")
          ? "cancelled"
          : childRun?.status === "running" || stateStr.includes("RUNNING")
            ? "running"
            : "completed"
    const verifiedOutcome =
      reportedOutcome === "failed"
        ? "failed"
        : reportedOutcome === "cancelled"
          ? "cancelled"
          : reportedOutcome === "completed" &&
              (deliverableCitations.length > 0 || outputText.length > 0 || childRun?.status === "completed")
            ? "pass"
            : "unverified"

    const startedAt = parseTimestampMs(raw.startedAt ?? raw.started_at, childRun?.started_at ?? info.updatedAt)
    const endedAt =
      reportedOutcome === "running"
        ? null
        : parseTimestampMs(raw.endedAt ?? raw.ended_at, childRun?.last_active_at ?? info.updatedAt)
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
      taskTitle,
      taskPromptAnchor: distillPromptAnchor(rawPrompt),
      scopePaths,
      reportedOutcome,
      verifiedOutcome,
      commitShas: [],
      deliverableCardPath: null,
      deliverableSummary: excerptText(outputText || taskTitle, 400),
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
    const isDone = run.status === "completed" || run.status === "idle"
    const isErr = run.status === "failed" || run.status === "cancelled"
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
      taskTitle: run.title,
      taskPromptAnchor: distillPromptAnchor(run.title),
      scopePaths: extractScopePaths([run.title], [], opts.workdirByConversationId?.get(parentCid) ?? undefined),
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

  return { turnAnchors, taskDispatches }
}
