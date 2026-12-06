import { existsSync, readdirSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import {
  MAX_FUTURE_EPOCH_SKEW_MS,
  MIN_VALID_EPOCH_MS,
  clampValidEpochMs,
  mintEpochId,
  type CompactionEpochRecord,
  type ExecutionRunMode,
  type ExecutionRunRecord,
  type ExecutionRunStatus,
  type ForeignRunLinkRecord,
  type GraphEdgeRecord,
} from "../../core/index.ts"
import {
  ORPHAN_RUNNING_CEILING_MS,
  assertExternalPathAllowed,
  asNonEmptyString,
  deriveProjectIdForRoot,
  deriveRunId,
  orderExecutionRunsTopologically,
  parseTimestampMs,
  resolveOsDataDir,
  safeRealpath,
  sanitizeModelRef,
  type ExecutionRunTimestamps,
  type ObservedCommandEvent,
  type ObservedRunBundle,
} from "./adapter-shared.ts"
import {
  listSortedConversationCandidates,
  parseWorkspaceUri,
  readConversationDb,
  readConversationMeta,
  readSummariesDb,
  readTranscriptJsonl,
  scanAntigravityBrainAndAnnotations,
  scanTeamworkArtifacts,
  type AntigravityCachedEntry,
  type CandidateConvFile,
  type ParsedConversationCheckpoint,
  type ParsedConversationDbData,
  type RawSummaryRow,
} from "./antigravity-artifacts.ts"
import {
  decodeAntigravityRawSummaryProtobuf,
  extractAntigravityTurnsAndDispatches,
  resolveAntigravityRole,
  resolveStructuralAntigravityMode,
} from "./antigravity-protobuf.ts"
import type { DistilledTurnAnchor, ObservedTaskDispatch } from "./loop-synthesizer.ts"
import {
  extractAntigravityCommandEventsFromTranscript,
  type ParsedTranscriptCommandEntry,
} from "./passive-receipts.ts"
import type { StewardBindingLink } from "./opencode-db.ts"

export type { AntigravityCachedEntry }

export interface AntigravityRootSpec {
  readonly rootDir: string
  readonly sourceKind: "standalone" | "steward"
}

export interface ObserveAntigravityOptions {
  readonly homeDir?: string
  readonly osDataDir?: string
  readonly geminiDirs?: readonly string[]
  readonly stewardAccountsDir?: string
  readonly projectId?: string
  readonly canonicalRoot?: string
  readonly projectIdsByRoot?: ReadonlyMap<string, string>
  readonly stewardBindings?: readonly StewardBindingLink[]
  readonly existingRunsByUri?: ReadonlyMap<string, ExecutionRunRecord>
  readonly conversationIds?: readonly string[]
  readonly limit?: number
  readonly nowMs?: number
  readonly headSha?: string | null
  readonly headShaByProjectId?: ReadonlyMap<string, string | null>
  readonly treeSha?: string
  readonly fileCache?: Map<string, AntigravityCachedEntry>
  readonly yieldEvery?: number
  readonly includeTurns?: boolean
  readonly includeDispatches?: boolean
  readonly includeCommandEvents?: boolean
}

export interface AntigravityObservationResult extends ObservedRunBundle {
  readonly rootsScanned: readonly string[]
  readonly turnAnchors: readonly DistilledTurnAnchor[]
  readonly taskDispatches: readonly ObservedTaskDispatch[]
  readonly conversationRunIds: ReadonlyMap<string, string>
  readonly userUploadsByConversationId: ReadonlyMap<string, readonly string[]>
  readonly joinedBindingCount: number
  readonly totalBindingCount: number
}

interface RawConversationRecord {
  readonly conversationId: string
  readonly title: string
  readonly workspacePath: string | null
  readonly parentId: string | null
  readonly rootIdHint: string | null
  readonly depth: number
  readonly status: ExecutionRunStatus
  readonly mode: ExecutionRunMode | null
  readonly typeName: string | null
  readonly agentName: string | null
  readonly role: string | null
  readonly modelRef: string | null
  readonly killed: boolean
  readonly hasTeamworkArtifact: boolean
  readonly tokIn: number
  readonly tokOut: number
  readonly tokCacheRead: number
  readonly stepCount: number
  readonly createdAt: number
  readonly activeStartedAt: number | null
  readonly updatedAt: number
  readonly hasCorruptUpdatedAt?: boolean
  readonly nativeUri: string
  readonly cascadeId: string | null
  readonly checkpoints: readonly ParsedConversationCheckpoint[]
}

const TERMINAL_AGY_STATUSES = new Set<ExecutionRunStatus>(["idle", "completed", "failed", "cancelled", "stale_snapshot"])

function isEpochOutOfRange(tsMs: number, nowMs: number): boolean {
  if (!Number.isFinite(tsMs)) return true
  const truncated = Math.trunc(tsMs)
  return truncated < MIN_VALID_EPOCH_MS || truncated > nowMs + MAX_FUTURE_EPOCH_SKEW_MS
}

function mapAntigravityStatus(
  rawStatus: string | null | undefined,
  opts: { readonly killed?: boolean; readonly hasDeliverable?: boolean; readonly isChild?: boolean } = {},
): ExecutionRunStatus {
  const s = (rawStatus ?? "").toUpperCase()
  if (opts.killed) {
    if (s.includes("CANCEL") || s.includes("ABORT")) return "cancelled"
    return opts.hasDeliverable ? "completed" : "cancelled"
  }
  if (s.includes("RUNNING") || s.includes("EXECUTING")) return "running"
  if (s.includes("WAIT") || s.includes("PERMISSION")) return "waiting_human"
  if (s.includes("COMPACT")) return "compacting"
  if (s.includes("FAIL") || s.includes("ERROR")) return "failed"
  if (s.includes("CANCEL") || s.includes("ABORT")) return "cancelled"
  return opts.isChild ? "completed" : "idle"
}

export function discoverAntigravityRoots(options: ObserveAntigravityOptions = {}): AntigravityRootSpec[] {
  const roots: AntigravityRootSpec[] = []
  const seen = new Set<string>()
  const home = options.homeDir ?? (process.env.HOME?.trim() || homedir())
  const geminiDirs = options.geminiDirs ?? [
    path.join(home, ".gemini", "antigravity"),
    path.join(home, ".gemini", "antigravity-cli"),
    path.join(home, ".gemini", "antigravity-acp"),
  ]

  for (const dir of geminiDirs) {
    if (!existsSync(dir)) continue
    assertExternalPathAllowed(dir, "antigravityRoot")
    const resolved = path.resolve(dir)
    if (!seen.has(resolved)) {
      seen.add(resolved)
      roots.push({ rootDir: resolved, sourceKind: "standalone" })
    }
  }

  const stewardRootName = ["hivemind", "steward", "oc", "devin"].join("-")
  const stewardBaseDir = path.join(
    options.osDataDir ?? path.join(resolveOsDataDir(home), "opencode"),
    stewardRootName,
  )
  const stewardAccountsDir = options.stewardAccountsDir ?? path.join(stewardBaseDir, "accounts")

  if (existsSync(stewardAccountsDir)) {
    for (const acctEntry of readdirSync(stewardAccountsDir, { withFileTypes: true })) {
      if (!acctEntry.isDirectory()) continue
      const acctDir = path.join(stewardAccountsDir, acctEntry.name)
      for (const provEntry of readdirSync(acctDir, { withFileTypes: true })) {
        if (!provEntry.isDirectory()) continue
        const acpDir = path.join(acctDir, provEntry.name, "antigravity-acp")
        if (!existsSync(acpDir)) continue
        assertExternalPathAllowed(acpDir, "stewardAntigravityAcpRoot")
        const resolved = path.resolve(acpDir)
        if (!seen.has(resolved)) {
          seen.add(resolved)
          roots.push({ rootDir: resolved, sourceKind: "steward" })
        }
      }
    }
  }

  return roots
}

function resolveMultiLevelParent(
  conversationId: string,
  recordsById: ReadonlyMap<string, RawConversationRecord>,
  parentMap: ReadonlyMap<string, string>,
): { readonly rootId: string; readonly directParentId: string | null; readonly depth: number } {
  const directParentId = recordsById.get(conversationId)?.parentId ?? parentMap.get(conversationId) ?? null
  let curId = conversationId
  let depth = 0
  const visited = new Set<string>([conversationId])
  while (depth < 32) {
    const nextParent = recordsById.get(curId)?.parentId ?? parentMap.get(curId) ?? null
    if (!nextParent || visited.has(nextParent)) break
    visited.add(nextParent)
    curId = nextParent
    depth += 1
  }
  return { rootId: curId, directParentId, depth }
}

function mergeConversationCandidate(
  candidate: CandidateConvFile,
  recordsById: Map<string, RawConversationRecord>,
  globalParentMap: ReadonlyMap<string, string>,
  warnings: string[],
  fileCache?: Map<string, AntigravityCachedEntry>,
): boolean {
  const { cid, dbPath, metaPath, dbStat, metaStat } = candidate
  const meta = readConversationMeta(metaPath, metaStat, fileCache)
  let openedDb = false
  let dbData: ParsedConversationDbData = { trajectoryId: null, cascadeId: null, stepCount: 0, checkpoints: [] }
  if (dbStat) {
    const res = readConversationDb(dbPath, warnings, fileCache)
    dbData = res.data
    openedDb = res.openedDb
  }

  const existing = recordsById.get(cid)
  const workspacePath = asNonEmptyString(meta?.cwd) ?? existing?.workspacePath ?? null
  const updatedMs = Math.floor(Math.max(dbStat?.mtimeMs ?? 0, metaStat?.mtimeMs ?? 0))
  const rawBirthMs =
    dbStat && dbStat.birthtimeMs > 0
      ? Math.floor(dbStat.birthtimeMs)
      : metaStat && metaStat.birthtimeMs > 0
        ? Math.floor(metaStat.birthtimeMs)
        : updatedMs
  const createdMs = updatedMs > 0 ? Math.min(rawBirthMs > 0 ? rawBirthMs : updatedMs, updatedMs) : rawBirthMs

  recordsById.set(cid, {
    conversationId: cid,
    title: existing?.title ?? cid,
    workspacePath,
    parentId: existing?.parentId ?? globalParentMap.get(cid) ?? null,
    rootIdHint: existing?.rootIdHint ?? null,
    depth: existing?.depth ?? 0,
    status: existing?.status ?? "idle",
    mode: existing?.mode ?? null,
    typeName: existing?.typeName ?? null,
    agentName: existing?.agentName ?? null,
    role: existing?.role ?? null,
    modelRef: existing?.modelRef ?? null,
    killed: existing?.killed ?? false,
    hasTeamworkArtifact: existing?.hasTeamworkArtifact ?? false,
    tokIn: existing?.tokIn ?? 0,
    tokOut: existing?.tokOut ?? 0,
    tokCacheRead: existing?.tokCacheRead ?? 0,
    stepCount: Math.max(existing?.stepCount ?? 0, dbData.stepCount),
    createdAt: existing?.createdAt ?? createdMs,
    activeStartedAt: existing?.activeStartedAt ?? createdMs,
    updatedAt: existing?.updatedAt ?? updatedMs,
    hasCorruptUpdatedAt: existing?.hasCorruptUpdatedAt,
    nativeUri: existing?.nativeUri ?? `antigravity://conversation/${cid}`,
    cascadeId: dbData.cascadeId ?? dbData.trajectoryId ?? existing?.cascadeId ?? null,
    checkpoints: dbData.checkpoints.length > 0 ? dbData.checkpoints : (existing?.checkpoints ?? []),
  })
  return openedDb
}

function applyRootEnrichments(
  root: AntigravityRootSpec,
  filterSet: ReadonlySet<string> | null,
  recordsById: Map<string, RawConversationRecord>,
  globalParentMap: Map<string, string>,
  userUploadsByCid: Map<string, string[]>,
  transcriptCommands: ParsedTranscriptCommandEntry[],
  warnings: string[],
  fileCache?: Map<string, AntigravityCachedEntry>,
): void {
  const transcript = readTranscriptJsonl(root.rootDir, fileCache)
  for (const cmd of transcript.commandEntries) {
    if (!filterSet || filterSet.has(cmd.conversationId)) {
      transcriptCommands.push(cmd)
    }
  }
  for (const entry of transcript.entries) {
    if (filterSet && !filterSet.has(entry.conversationId)) continue
    if (entry.parentId && !globalParentMap.has(entry.conversationId)) {
      globalParentMap.set(entry.conversationId, entry.parentId)
    }
    const existing = recordsById.get(entry.conversationId)
    if (existing) {
      const enrichedTitle =
        (!existing.title || existing.title === existing.conversationId) && entry.title ? entry.title : existing.title
      recordsById.set(entry.conversationId, {
        ...existing,
        title: enrichedTitle,
        workspacePath: existing.workspacePath ?? entry.workspacePath,
        parentId: existing.parentId ?? entry.parentId,
        mode: existing.mode ?? entry.mode,
        modelRef: sanitizeModelRef(entry.modelRef) ?? existing.modelRef,
        role: existing.role ?? entry.role,
        tokIn: Math.max(existing.tokIn, entry.tokIn),
        tokOut: Math.max(existing.tokOut, entry.tokOut),
        tokCacheRead: Math.max(existing.tokCacheRead, entry.tokCacheRead),
        updatedAt: Math.max(existing.updatedAt, entry.updatedAt ?? 0),
      })
    } else if (entry.workspacePath) {
      const ts = entry.updatedAt ?? transcript.mtimeMs
      recordsById.set(entry.conversationId, {
        conversationId: entry.conversationId,
        title: entry.title ?? entry.conversationId,
        workspacePath: entry.workspacePath,
        parentId: entry.parentId,
        rootIdHint: null,
        depth: entry.parentId ? 1 : 0,
        status: entry.parentId ? "completed" : "idle",
        mode: entry.mode,
        typeName: null,
        agentName: null,
        role: entry.role,
        modelRef: sanitizeModelRef(entry.modelRef),
        killed: false,
        hasTeamworkArtifact: false,
        tokIn: entry.tokIn,
        tokOut: entry.tokOut,
        tokCacheRead: entry.tokCacheRead,
        stepCount: 0,
        createdAt: ts,
        activeStartedAt: ts,
        updatedAt: ts,
        nativeUri: `antigravity://conversation/${entry.conversationId}`,
        cascadeId: null,
        checkpoints: [],
      })
    }
  }

  if (root.sourceKind === "standalone") {
    const brainScan = scanAntigravityBrainAndAnnotations(root.rootDir, filterSet, fileCache)
    for (const sub of brainScan.subagents) {
      if (sub.parentConversationId && !globalParentMap.has(sub.conversationId)) {
        globalParentMap.set(sub.conversationId, sub.parentConversationId)
      }
      const existing = recordsById.get(sub.conversationId)
      if (existing) {
        const nextKilled = existing.killed || sub.killed
        const nextParent = existing.parentId ?? sub.parentConversationId
        const nextStatus =
          nextKilled && existing.status === "running"
            ? mapAntigravityStatus(null, {
                killed: true,
                hasDeliverable: existing.stepCount > 0 || existing.checkpoints.length > 0 || sub.completed,
                isChild: Boolean(nextParent),
              })
            : existing.status
        recordsById.set(sub.conversationId, {
          ...existing,
          parentId: nextParent,
          typeName: existing.typeName ?? sub.typeName,
          role: sub.role ?? existing.role,
          killed: nextKilled,
          status: nextStatus,
          workspacePath: existing.workspacePath ?? sub.workspacePath,
        })
      } else if (sub.workspacePath) {
        recordsById.set(sub.conversationId, {
          conversationId: sub.conversationId,
          title: sub.role ?? sub.typeName ?? sub.conversationId,
          workspacePath: sub.workspacePath,
          parentId: sub.parentConversationId,
          rootIdHint: null,
          depth: 1,
          status: mapAntigravityStatus(null, {
            killed: sub.killed,
            hasDeliverable: sub.completed,
            isChild: true,
          }),
          mode: null,
          typeName: sub.typeName,
          agentName: null,
          role: sub.role,
          modelRef: null,
          killed: sub.killed,
          hasTeamworkArtifact: false,
          tokIn: 0,
          tokOut: 0,
          tokCacheRead: 0,
          stepCount: 0,
          createdAt: sub.updatedAt,
          activeStartedAt: sub.updatedAt,
          updatedAt: sub.updatedAt,
          nativeUri: `antigravity://conversation/${sub.conversationId}`,
          cascadeId: null,
          checkpoints: [],
        })
      }
    }
    for (const [cid, paths] of brainScan.userUploadsByCid.entries()) {
      const prev = userUploadsByCid.get(cid) ?? []
      userUploadsByCid.set(cid, [...new Set([...prev, ...paths])])
    }
    for (const [cid, ann] of brainScan.annotationsByCid.entries()) {
      const existing = recordsById.get(cid)
      if (!existing) continue
      recordsById.set(cid, {
        ...existing,
        title: (!existing.title || existing.title === cid) && ann.title ? ann.title : existing.title,
        updatedAt: Math.max(existing.updatedAt, ann.lastUserViewTimeMs ?? 0),
      })
    }
  }

  const teamworkMap = scanTeamworkArtifacts(root.rootDir, filterSet, fileCache)
  for (const [cid, tw] of teamworkMap.entries()) {
    const existing = recordsById.get(cid)
    if (!existing) {
      // S2: Hallucinated spliced UUID folder without conversation record -> quarantine as warning!
      warnings.push(`Quarantined orphan Antigravity teamwork directory (S2): ${cid}`)
      continue
    }
    const enrichedTitle = (!existing.title || existing.title === cid) && tw.title ? tw.title : existing.title
    recordsById.set(cid, {
      ...existing,
      hasTeamworkArtifact: true,
      mode: "teamwork",
      title: enrichedTitle,
    })
  }
}

function mergeSummaryRows(
  rows: readonly RawSummaryRow[],
  parentMap: ReadonlyMap<string, string>,
  fallbackMtimeMs: number,
  filterSet: ReadonlySet<string> | null,
  recordsById: Map<string, RawConversationRecord>,
  globalParentMap: Map<string, string>,
  effectiveNowMs: number,
): void {
  for (const [cid, pid] of parentMap.entries()) {
    if (!globalParentMap.has(cid)) globalParentMap.set(cid, pid)
  }
  const fallbackUpdated = fallbackMtimeMs > 0 ? fallbackMtimeMs : effectiveNowMs
  for (const row of rows) {
    if (filterSet && !filterSet.has(row.conversation_id)) continue
    const proto = decodeAntigravityRawSummaryProtobuf(row.raw_summary)
    const parentId = asNonEmptyString(row.resolved_parent_id) ?? proto.parentConversationId ?? null
    if (parentId) globalParentMap.set(row.conversation_id, parentId)
    const protoWs = proto.workspaceUris[0] ? parseWorkspaceUri(proto.workspaceUris[0]) : null
    const wsPath = parseWorkspaceUri(row.workspace_uris) ?? protoWs
    const hasExplicitUpdated =
      row.last_modified_time !== null &&
      row.last_modified_time !== undefined &&
      String(row.last_modified_time).trim().length > 0
    const explicitUpdatedMs = hasExplicitUpdated ? parseTimestampMs(row.last_modified_time, Number.NaN) : null
    const hasCorruptUpdatedAt = explicitUpdatedMs !== null && isEpochOutOfRange(explicitUpdatedMs, effectiveNowMs)
    const rawUpdated =
      explicitUpdatedMs !== null && Number.isFinite(explicitUpdatedMs) ? explicitUpdatedMs : fallbackUpdated
    const updatedAt = clampValidEpochMs(rawUpdated, fallbackUpdated, effectiveNowMs)
    const rawCreated = parseTimestampMs(row.last_user_input_time, updatedAt)
    const createdAt = Math.min(clampValidEpochMs(rawCreated, updatedAt, effectiveNowMs), updatedAt)
    const killed = Number(row.killed ?? 0) === 1
    const stepCount = row.step_count ?? 0
    recordsById.set(row.conversation_id, {
      conversationId: row.conversation_id,
      title: row.title || proto.role || row.conversation_id,
      workspacePath: wsPath,
      parentId,
      rootIdHint: proto.rootConversationId,
      depth: Math.max(row.nesting_depth ?? 0, proto.depth ?? 0),
      status: mapAntigravityStatus(row.status, {
        killed,
        hasDeliverable: stepCount > 0,
        isChild: Boolean(parentId),
      }),
      mode: null,
      typeName: proto.typeName,
      agentName: asNonEmptyString(row.agent_name),
      role: proto.role,
      modelRef: null,
      killed,
      hasTeamworkArtifact: false,
      tokIn: 0,
      tokOut: 0,
      tokCacheRead: 0,
      stepCount,
      createdAt,
      activeStartedAt: createdAt || null,
      updatedAt,
      hasCorruptUpdatedAt,
      nativeUri: `antigravity://conversation/${row.conversation_id}`,
      cascadeId: null,
      checkpoints: [],
    })
  }
}

function finalizeAntigravityObservation(
  roots: readonly AntigravityRootSpec[],
  recordsById: ReadonlyMap<string, RawConversationRecord>,
  globalParentMap: ReadonlyMap<string, string>,
  userUploadsByConversationId: ReadonlyMap<string, readonly string[]>,
  transcriptCommands: readonly ParsedTranscriptCommandEntry[],
  warnings: readonly string[],
  options: ObserveAntigravityOptions,
  effectiveNowMs: number,
): AntigravityObservationResult {
  const normFilterRoot = options.canonicalRoot ? safeRealpath(options.canonicalRoot) : null
  let realProjectIdsByRoot: Map<string, string> | null = null
  if (options.projectIdsByRoot && options.projectIdsByRoot.size > 0) {
    realProjectIdsByRoot = new Map<string, string>()
    for (const [root, pid] of options.projectIdsByRoot.entries()) {
      realProjectIdsByRoot.set(safeRealpath(root), pid)
    }
  }

  const activeRecords = [...recordsById.values()].filter((rec) => {
    if (!normFilterRoot) return true
    if (!rec.workspacePath) return false
    return safeRealpath(rec.workspacePath) === normFilterRoot
  })

  const activeById = new Map(activeRecords.map((r) => [r.conversationId, r]))
  const conversationRunIds = new Map<string, string>()
  const lookupByForeignKey = new Map<string, string>()
  const workdirByCid = new Map<string, string | null>()
  const bindings = options.stewardBindings ?? []
  const bindingByForeignId = new Map<string, StewardBindingLink>()
  for (const b of bindings) {
    bindingByForeignId.set(b.foreignSessionId, b)
  }

  for (const rec of activeRecords) {
    const runId = deriveRunId("antigravity", rec.nativeUri)
    conversationRunIds.set(rec.conversationId, runId)
    lookupByForeignKey.set(rec.conversationId, runId)
    workdirByCid.set(rec.conversationId, rec.workspacePath)
    if (rec.cascadeId) lookupByForeignKey.set(rec.cascadeId, runId)
  }

  const runs: ExecutionRunRecord[] = []
  const compactionEpochs: CompactionEpochRecord[] = []
  const runTimestampsById = new Map<string, ExecutionRunTimestamps>()

  for (const rec of activeRecords) {
    const runId = conversationRunIds.get(rec.conversationId)!
    const { rootId, directParentId, depth } = resolveMultiLevelParent(rec.conversationId, activeById, globalParentMap)
    const parentRunId = directParentId ? (conversationRunIds.get(directParentId) ?? null) : null
    const rootRunId =
      conversationRunIds.get(rootId) ??
      (rec.rootIdHint ? conversationRunIds.get(rec.rootIdHint) : undefined) ??
      runId

    const rawRoot = rec.workspacePath || options.canonicalRoot || "/"
    const cleanRoot = rawRoot === "/" ? "/" : safeRealpath(rawRoot)
    const projectId =
      realProjectIdsByRoot?.get(cleanRoot) ??
      options.projectIdsByRoot?.get(cleanRoot) ??
      options.projectId ??
      deriveProjectIdForRoot(cleanRoot)
    const runHeadSha = options.headShaByProjectId?.get(projectId) ?? options.headSha ?? null
    const existingRun = options.existingRunsByUri?.get(rec.nativeUri)
    const startHeadSha = existingRun?.start_head_sha ?? runHeadSha
    const lastHeadSha =
      existingRun && TERMINAL_AGY_STATUSES.has(existingRun.status) && existingRun.last_head_sha !== null
        ? existingRun.last_head_sha
        : runHeadSha

    const linkedBinding =
      bindingByForeignId.get(rec.conversationId) ?? (rec.cascadeId ? bindingByForeignId.get(rec.cascadeId) : undefined)
    const resolvedModelRef = sanitizeModelRef(rec.modelRef) ?? sanitizeModelRef(linkedBinding?.model)
    const resolvedMode = resolveStructuralAntigravityMode({
      typeName: rec.typeName,
      agentName: rec.agentName,
      transcriptMode: rec.mode,
      hasTeamworkArtifact: rec.hasTeamworkArtifact,
      parentId: directParentId,
    })
    const resolvedRole = resolveAntigravityRole({
      role: rec.role,
      typeName: rec.typeName,
      agentName: rec.agentName,
      parentId: directParentId,
    })

    const updatedAtCorrupt = rec.hasCorruptUpdatedAt === true || isEpochOutOfRange(rec.updatedAt, effectiveNowMs)
    const safeUpdatedAt = clampValidEpochMs(rec.updatedAt, effectiveNowMs, effectiveNowMs)
    const safeCreatedAt = Math.min(clampValidEpochMs(rec.createdAt, safeUpdatedAt, effectiveNowMs), safeUpdatedAt)
    const safeActiveStartedAt =
      rec.activeStartedAt !== null ? clampValidEpochMs(rec.activeStartedAt, safeCreatedAt, effectiveNowMs) : null
    const lastEventAt = Math.max(safeCreatedAt, safeActiveStartedAt ?? 0, safeUpdatedAt)
    let resolvedStatus: ExecutionRunStatus = rec.status
    if (
      (resolvedStatus === "running" || resolvedStatus === "waiting_human" || resolvedStatus === "compacting") &&
      (updatedAtCorrupt || effectiveNowMs - lastEventAt > ORPHAN_RUNNING_CEILING_MS)
    ) {
      resolvedStatus = "stale_snapshot"
    }

    const isTerminal = TERMINAL_AGY_STATUSES.has(resolvedStatus)
    const completedAt = isTerminal ? safeUpdatedAt : null
    const durationMs =
      completedAt !== null ? Math.max(0, completedAt - safeCreatedAt) : Math.max(0, lastEventAt - safeCreatedAt)
    runTimestampsById.set(runId, {
      runId,
      created_at: safeCreatedAt,
      active_started_at: safeActiveStartedAt,
      completed_at: completedAt,
      duration_ms: durationMs,
      last_event_at: lastEventAt,
      start_head_sha: startHeadSha,
      end_head_sha: isTerminal ? lastHeadSha : null,
    })

    runs.push({
      run_id: runId,
      project_id: projectId,
      work_unit_id: null,
      root_run_id: rootRunId,
      parent_run_id: parentRunId,
      supersedes_run_id: null,
      depth: Math.min(3, Math.max(depth, rec.depth)),
      harness: "antigravity",
      driver: "antigravity_db",
      mode: resolvedMode,
      role: resolvedRole,
      model_ref: resolvedModelRef,
      worktree_id: null,
      title: rec.title,
      status: resolvedStatus,
      native_uri: rec.nativeUri,
      start_head_sha: startHeadSha,
      last_head_sha: lastHeadSha,
      step_count: rec.stepCount,
      tok_in: rec.tokIn,
      tok_cache_read: rec.tokCacheRead,
      tok_out: rec.tokOut,
      started_at: safeCreatedAt,
      last_active_at: lastEventAt,
    })

    for (let seq = 0; seq < rec.checkpoints.length; seq += 1) {
      const cp = rec.checkpoints[seq]!
      compactionEpochs.push({
        epoch_id: mintEpochId(runId, seq),
        run_id: runId,
        project_id: projectId,
        seq,
        kind: "checkpoint",
        git_head_sha: lastHeadSha ?? "",
        worktree_tree_sha: options.treeSha ?? "",
        summary_md: cp.summaryMd,
        touched_paths_json: JSON.stringify(cp.touchedPaths),
        decisions_json: JSON.stringify(cp.decisions),
        open_blockers_json: JSON.stringify(cp.openBlockers),
        raw_source_ref: `${rec.nativeUri}#step=${cp.idx}`,
        created_at: safeUpdatedAt,
      })
    }
  }

  // Steward FK join -> ForeignRunLinkRecord
  const foreignRunLinks: ForeignRunLinkRecord[] = []
  const graphEdges: GraphEdgeRecord[] = []
  const seenLinks = new Set<string>()
  let joinedBindingCount = 0

  for (const b of bindings) {
    const foreignRunId = lookupByForeignKey.get(b.foreignSessionId)
    if (!foreignRunId) continue
    joinedBindingCount += 1
    const key = `${b.hostRunId}\0${foreignRunId}`
    if (seenLinks.has(key)) continue
    seenLinks.add(key)
    foreignRunLinks.push({
      host_run_id: b.hostRunId,
      foreign_run_id: foreignRunId,
      harness: b.harness === "antigravity-acp" ? "antigravity" : b.harness,
      link_kind: "steward_binding",
      observed_at: b.observedAt,
    })
    graphEdges.push({
      src_id: b.hostRunId,
      dst_id: foreignRunId,
      edge_kind: "steward_binding",
      weight: 1.0,
      confidence: 1.0,
      evidence_ref: b.rawKey,
      updated_at: b.observedAt,
    })
  }

  const orderedRuns = orderExecutionRunsTopologically(runs)
  const { turnAnchors, taskDispatches } =
    options.includeTurns !== false || options.includeDispatches !== false
      ? extractAntigravityTurnsAndDispatches({
          roots,
          runs: orderedRuns,
          conversationRunIds,
          userUploadsByConversationId,
          runTimestampsById,
          workdirByConversationId: workdirByCid,
          nowMs: effectiveNowMs,
        })
      : { turnAnchors: [] as DistilledTurnAnchor[], taskDispatches: [] as ObservedTaskDispatch[] }

  const commandEvents: ObservedCommandEvent[] =
    options.includeCommandEvents !== false
      ? extractAntigravityCommandEventsFromTranscript(transcriptCommands, conversationRunIds, workdirByCid)
      : []

  return {
    rootsScanned: roots.map((r) => r.rootDir),
    runs: orderedRuns,
    foreignRunLinks,
    compactionEpochs,
    graphEdges,
    deltas: [],
    warnings,
    runTimestampsById,
    turnAnchors: options.includeTurns !== false ? turnAnchors : [],
    taskDispatches: options.includeDispatches !== false ? taskDispatches : [],
    commandEvents,
    conversationRunIds,
    userUploadsByConversationId,
    joinedBindingCount,
    totalBindingCount: bindings.length,
  }
}

export function observeAntigravitySources(options: ObserveAntigravityOptions = {}): AntigravityObservationResult {
  const effectiveNowMs = options.nowMs ?? Date.now()
  const roots = discoverAntigravityRoots(options)
  const limit = Math.max(1, Math.min(5000, Math.trunc(options.limit ?? 500)))
  const filterSet = options.conversationIds ? new Set(options.conversationIds) : null
  const warnings: string[] = []
  const recordsById = new Map<string, RawConversationRecord>()
  const globalParentMap = new Map<string, string>()
  const userUploadsByConversationId = new Map<string, string[]>()
  const transcriptCommands: ParsedTranscriptCommandEntry[] = []

  for (const root of roots) {
    const sumDbPath = path.join(root.rootDir, "conversation_summaries.db")
    if (existsSync(sumDbPath)) {
      const { rows, parentMap, fallbackMtimeMs } = readSummariesDb(sumDbPath, limit, warnings, options.fileCache)
      mergeSummaryRows(rows, parentMap, fallbackMtimeMs, filterSet, recordsById, globalParentMap, effectiveNowMs)
    }

    const convDir = path.join(root.rootDir, "conversations")
    if (existsSync(convDir)) {
      assertExternalPathAllowed(convDir, "antigravityConversationsDir")
      const candidates = listSortedConversationCandidates(convDir, filterSet, limit)
      for (const candidate of candidates) {
        mergeConversationCandidate(candidate, recordsById, globalParentMap, warnings, options.fileCache)
      }
    }

    applyRootEnrichments(
      root,
      filterSet,
      recordsById,
      globalParentMap,
      userUploadsByConversationId,
      transcriptCommands,
      warnings,
      options.fileCache,
    )
  }

  return finalizeAntigravityObservation(
    roots,
    recordsById,
    globalParentMap,
    userUploadsByConversationId,
    transcriptCommands,
    warnings,
    options,
    effectiveNowMs,
  )
}

export async function observeAntigravitySourcesAsync(
  options: ObserveAntigravityOptions = {},
): Promise<AntigravityObservationResult> {
  const effectiveNowMs = options.nowMs ?? Date.now()
  const roots = discoverAntigravityRoots(options)
  const limit = Math.max(1, Math.min(5000, Math.trunc(options.limit ?? 500)))
  const yieldEvery = Math.max(1, Math.trunc(options.yieldEvery ?? 10))
  const filterSet = options.conversationIds ? new Set(options.conversationIds) : null
  const warnings: string[] = []
  const recordsById = new Map<string, RawConversationRecord>()
  const globalParentMap = new Map<string, string>()
  const userUploadsByConversationId = new Map<string, string[]>()
  const transcriptCommands: ParsedTranscriptCommandEntry[] = []
  let dbOpensSinceYield = 0

  const maybeYield = async (): Promise<void> => {
    dbOpensSinceYield += 1
    if (dbOpensSinceYield >= yieldEvery) {
      dbOpensSinceYield = 0
      await Bun.sleep(0)
    }
  }

  for (const root of roots) {
    const sumDbPath = path.join(root.rootDir, "conversation_summaries.db")
    if (existsSync(sumDbPath)) {
      const { rows, parentMap, fallbackMtimeMs, openedDb } = readSummariesDb(
        sumDbPath,
        limit,
        warnings,
        options.fileCache,
      )
      mergeSummaryRows(rows, parentMap, fallbackMtimeMs, filterSet, recordsById, globalParentMap, effectiveNowMs)
      if (openedDb) await maybeYield()
    }

    const convDir = path.join(root.rootDir, "conversations")
    if (existsSync(convDir)) {
      assertExternalPathAllowed(convDir, "antigravityConversationsDir")
      const candidates = listSortedConversationCandidates(convDir, filterSet, limit)
      for (const candidate of candidates) {
        const openedDb = mergeConversationCandidate(candidate, recordsById, globalParentMap, warnings, options.fileCache)
        if (openedDb) await maybeYield()
      }
    }

    applyRootEnrichments(
      root,
      filterSet,
      recordsById,
      globalParentMap,
      userUploadsByConversationId,
      transcriptCommands,
      warnings,
      options.fileCache,
    )
  }

  return finalizeAntigravityObservation(
    roots,
    recordsById,
    globalParentMap,
    userUploadsByConversationId,
    transcriptCommands,
    warnings,
    options,
    effectiveNowMs,
  )
}
