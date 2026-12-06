import type {
  CompactionEpochRecord,
  ExecutionRunMode,
  ExecutionRunRecord,
  ExecutionRunStatus,
  ForeignRunLinkRecord,
} from "../../core/index.ts"
import {
  asNonEmptyString,
  orderExecutionRunsTopologically,
  sanitizeModelRef,
  type ObservedCommandEvent,
  type ObservedTurnAnchor,
} from "./adapter-shared.ts"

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
    readonly turnAnchors?: readonly ObservedTurnAnchor[]
    readonly commandEvents?: readonly ObservedCommandEvent[]
  }
  readonly antigravityResult?: {
    readonly runs: readonly ExecutionRunRecord[]
    readonly foreignRunLinks?: readonly ForeignRunLinkRecord[]
    readonly compactionEpochs?: readonly CompactionEpochRecord[]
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
  readonly turnAnchors: readonly ObservedTurnAnchor[]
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

  const turnAnchors: ObservedTurnAnchor[] = (input.opencodeResult?.turnAnchors ?? []).map((t) => ({
    ...t,
    runId: resolveCanonicalId(t.runId),
  }))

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
    commandEvents,
  }
}
