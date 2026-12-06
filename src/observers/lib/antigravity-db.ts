import type { Database } from "bun:sqlite"
import { existsSync, readdirSync, readFileSync, type Stats } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import {
  mintEpochId,
  type CompactionEpochRecord,
  type ExecutionRunMode,
  type ExecutionRunRecord,
  type ExecutionRunStatus,
  type ForeignRunLinkRecord,
  type GraphEdgeRecord,
} from "../../core/index.ts"
import {
  assertExternalPathAllowed,
  asNonEmptyString,
  deriveProjectIdForRoot,
  deriveRunId,
  isPlainRecord,
  orderExecutionRunsTopologically,
  parseTimestampMs,
  readSqliteFileStatStamp,
  resolveOsDataDir,
  safeRealpath,
  type ObservedRunBundle,
} from "./adapter-shared.ts"
import {
  cacheMatchesFile,
  cacheMatchesSqlite,
  parseWorkspaceUri,
  putFileCache,
  readTranscriptJsonl,
  scanTeamworkArtifacts,
  statSafe,
  type AntigravityCachedEntry,
} from "./antigravity-artifacts.ts"
import { decodeCheckpointStepPayload } from "./antigravity-checkpoint.ts"
import type { StewardBindingLink } from "./opencode-db.ts"
import { queryExternalSqliteReadOnly } from "./readonly-sqlite.ts"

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
  readonly conversationIds?: readonly string[]
  readonly limit?: number
  readonly headSha?: string | null
  readonly headShaByProjectId?: ReadonlyMap<string, string | null>
  readonly treeSha?: string
  readonly fileCache?: Map<string, AntigravityCachedEntry>
  readonly yieldEvery?: number
}

export interface AntigravityObservationResult extends ObservedRunBundle {
  readonly rootsScanned: readonly string[]
  readonly conversationRunIds: ReadonlyMap<string, string>
  readonly joinedBindingCount: number
  readonly totalBindingCount: number
}

interface RawSummaryRow {
  readonly conversation_id: string
  readonly title: string
  readonly step_count: number
  readonly last_modified_time: string
  readonly workspace_uris: string
  readonly status: string
  readonly agent_name: string
  readonly resolved_parent_id: string | null
  readonly nesting_depth: number
  readonly last_user_input_time: string
}

interface RawConvStepRow {
  readonly idx: number
  readonly step_type: number
  readonly step_payload: Uint8Array | null
  readonly metadata: Uint8Array | null
}

interface RawTrajectoryMetaRow {
  readonly trajectory_id: string
  readonly cascade_id: string | null
}

interface RawConversationMetaFile {
  readonly cwd?: string
  readonly mode_id?: string
}

interface ParsedConversationDbData {
  readonly trajectoryId: string | null
  readonly cascadeId: string | null
  readonly stepCount: number
  readonly checkpoints: RawConversationRecord["checkpoints"]
}

interface RawConversationRecord {
  readonly conversationId: string
  readonly title: string
  readonly workspacePath: string | null
  readonly parentId: string | null
  readonly depth: number
  readonly status: ExecutionRunStatus
  readonly mode: ExecutionRunMode | null
  readonly stepCount: number
  readonly createdAt: number
  readonly updatedAt: number
  readonly nativeUri: string
  readonly cascadeId: string | null
  readonly checkpoints: ReadonlyArray<{
    readonly idx: number
    readonly summaryMd: string
    readonly touchedPaths: readonly string[]
    readonly decisions: readonly string[]
    readonly openBlockers: readonly string[]
  }>
}

function mapAntigravityStatus(rawStatus: string | null | undefined): ExecutionRunStatus {
  const s = (rawStatus ?? "").toUpperCase()
  if (s.includes("RUNNING") || s.includes("EXECUTING")) return "running"
  if (s.includes("WAIT") || s.includes("PERMISSION")) return "waiting_human"
  if (s.includes("COMPACT")) return "compacting"
  if (s.includes("FAIL") || s.includes("ERROR")) return "failed"
  if (s.includes("CANCEL") || s.includes("ABORT")) return "cancelled"
  if (s.includes("IDLE") || s.includes("DONE") || s.includes("COMPLETE")) return "idle"
  return "idle"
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

function readSummariesDb(
  sumDbPath: string,
  limit: number,
  warnings: string[],
  fileCache?: Map<string, AntigravityCachedEntry>,
): {
  readonly rows: RawSummaryRow[]
  readonly parentMap: Map<string, string>
  readonly fallbackMtimeMs: number
  readonly openedDb: boolean
} {
  assertExternalPathAllowed(sumDbPath, "antigravitySummariesDb")
  const stamp = readSqliteFileStatStamp(sumDbPath)
  const fallbackMtimeMs = stamp ? Math.floor(stamp.mtimeMs) : 0
  const cacheKey = `${sumDbPath}#limit=${limit}`
  if (stamp && fileCache) {
    const cached = fileCache.get(cacheKey)
    if (cacheMatchesSqlite(cached, stamp)) {
      const parsed = cached!.parsed as { rows: RawSummaryRow[]; parentEntries: Array<[string, string]> }
      return {
        rows: parsed.rows,
        parentMap: new Map(parsed.parentEntries),
        fallbackMtimeMs,
        openedDb: false,
      }
    }
  }

  const parentMap = new Map<string, string>()
  try {
    const rows = queryExternalSqliteReadOnly(sumDbPath, (db: Database) => {
      const tableRows = db
        .query("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as Array<{ name: string }>
      const tables = new Set(tableRows.map((t) => t.name))
      if (!tables.has("conversation_summaries")) return [] as RawSummaryRow[]

      const hasParentsTable = tables.has("conversation_parents")
      if (hasParentsTable) {
        const pRows = db
          .query("SELECT conversation_id, parent_id FROM conversation_parents")
          .all() as Array<{ conversation_id: string; parent_id: string }>
        for (const p of pRows) {
          if (p.conversation_id && p.parent_id) parentMap.set(p.conversation_id, p.parent_id)
        }
      }

      const sql = hasParentsTable
        ? `SELECT
             cs.conversation_id,
             cs.title,
             cs.step_count,
             cs.last_modified_time,
             cs.workspace_uris,
             cs.status,
             cs.agent_name,
             COALESCE(NULLIF(cs.parent_conversation_id, ''), cp.parent_id) AS resolved_parent_id,
             cs.nesting_depth,
             cs.last_user_input_time
           FROM conversation_summaries cs
           LEFT JOIN conversation_parents cp ON cp.conversation_id = cs.conversation_id
           ORDER BY cs.last_modified_time DESC
           LIMIT ?`
        : `SELECT
             cs.conversation_id,
             cs.title,
             cs.step_count,
             cs.last_modified_time,
             cs.workspace_uris,
             cs.status,
             cs.agent_name,
             NULLIF(cs.parent_conversation_id, '') AS resolved_parent_id,
             cs.nesting_depth,
             cs.last_user_input_time
           FROM conversation_summaries cs
           ORDER BY cs.last_modified_time DESC
           LIMIT ?`

      return db.query(sql).all(limit) as RawSummaryRow[]
    })
    if (stamp) {
      putFileCache(fileCache, cacheKey, {
        mtimeMs: stamp.mtimeMs,
        size: stamp.size,
        walMtimeMs: stamp.walMtimeMs,
        walSize: stamp.walSize,
        parsed: { rows, parentEntries: [...parentMap.entries()] },
      })
    }
    return { rows, parentMap, fallbackMtimeMs, openedDb: true }
  } catch (error) {
    warnings.push(`antigravity summaries read warning (${sumDbPath}): ${error instanceof Error ? error.message : String(error)}`)
    return { rows: [], parentMap, fallbackMtimeMs, openedDb: true }
  }
}

function readConversationMeta(
  metaPath: string,
  metaStat: Stats | null,
  fileCache?: Map<string, AntigravityCachedEntry>,
): RawConversationMetaFile | null {
  assertExternalPathAllowed(metaPath, "antigravityMetaPath")
  if (!metaStat) return null
  if (fileCache) {
    const cached = fileCache.get(metaPath)
    if (cacheMatchesFile(cached, metaStat)) {
      return cached!.parsed as RawConversationMetaFile | null
    }
  }
  try {
    const parsed = JSON.parse(readFileSync(metaPath, "utf8"))
    const result = isPlainRecord(parsed) ? (parsed as RawConversationMetaFile) : null
    putFileCache(fileCache, metaPath, { mtimeMs: metaStat.mtimeMs, size: metaStat.size, parsed: result })
    return result
  } catch {
    // intentional: malformed .meta JSON degrades cleanly to null
    return null
  }
}

function readConversationDb(
  convDbPath: string,
  warnings: string[],
  fileCache?: Map<string, AntigravityCachedEntry>,
): { readonly data: ParsedConversationDbData; readonly openedDb: boolean } {
  assertExternalPathAllowed(convDbPath, "antigravityConvDbPath")
  const stamp = readSqliteFileStatStamp(convDbPath)
  if (stamp && fileCache) {
    const cached = fileCache.get(convDbPath)
    if (cacheMatchesSqlite(cached, stamp)) {
      return { data: cached!.parsed as ParsedConversationDbData, openedDb: false }
    }
  }

  try {
    const data = queryExternalSqliteReadOnly(convDbPath, (db: Database) => {
      const tableRows = db
        .query("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as Array<{ name: string }>
      const tables = new Set(tableRows.map((t) => t.name))

      let trajectoryId: string | null = null
      let cascadeId: string | null = null
      if (tables.has("trajectory_meta")) {
        const metaRow = db
          .query("SELECT trajectory_id, cascade_id FROM trajectory_meta LIMIT 1")
          .get() as RawTrajectoryMetaRow | null
        trajectoryId = metaRow?.trajectory_id ?? null
        cascadeId = metaRow?.cascade_id ?? null
      }

      let stepCount = 0
      const checkpoints: Array<{
        readonly idx: number
        readonly summaryMd: string
        readonly touchedPaths: readonly string[]
        readonly decisions: readonly string[]
        readonly openBlockers: readonly string[]
      }> = []

      if (tables.has("steps")) {
        const cntRow = db.query("SELECT COUNT(*) AS cnt FROM steps").get() as { cnt: number } | null
        stepCount = Number(cntRow?.cnt ?? 0)
        const cpRows = db
          .query("SELECT idx, step_type, step_payload, metadata FROM steps WHERE step_type = 23 ORDER BY idx ASC")
          .all() as RawConvStepRow[]

        for (const cp of cpRows) {
          const decoded = decodeCheckpointStepPayload(cp.step_payload, cp.metadata)
          if (decoded.summaryMd.length > 0 || decoded.decodeMode !== "empty_fallback") {
            checkpoints.push({
              idx: cp.idx,
              summaryMd: decoded.summaryMd || `Antigravity checkpoint step ${cp.idx}`,
              touchedPaths: decoded.touchedPaths,
              decisions: decoded.decisions,
              openBlockers: decoded.openBlockers,
            })
          }
        }
      }

      return { trajectoryId, cascadeId, stepCount, checkpoints }
    })
    if (stamp) {
      putFileCache(fileCache, convDbPath, {
        mtimeMs: stamp.mtimeMs,
        size: stamp.size,
        walMtimeMs: stamp.walMtimeMs,
        walSize: stamp.walSize,
        parsed: data,
      })
    }
    return { data, openedDb: true }
  } catch (error) {
    warnings.push(`antigravity conversation read warning (${convDbPath}): ${error instanceof Error ? error.message : String(error)}`)
    return { data: { trajectoryId: null, cascadeId: null, stepCount: 0, checkpoints: [] }, openedDb: true }
  }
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

interface CandidateConvFile {
  readonly cid: string
  readonly dbPath: string
  readonly metaPath: string
  readonly dbStat: Stats | null
  readonly metaStat: Stats | null
  readonly sortMtimeMs: number
}

function listSortedConversationCandidates(
  convDir: string,
  filterSet: ReadonlySet<string> | null,
  limit: number,
): CandidateConvFile[] {
  const entries = readdirSync(convDir, { withFileTypes: true })
  const idsInDir = new Set<string>()
  for (const entry of entries) {
    if (!entry.isFile()) continue
    if (entry.name.endsWith(".db")) idsInDir.add(entry.name.slice(0, -3))
    else if (entry.name.endsWith(".meta")) idsInDir.add(entry.name.slice(0, -5))
  }

  const candidates: CandidateConvFile[] = []
  for (const cid of idsInDir) {
    if (filterSet && !filterSet.has(cid)) continue
    const dbPath = path.join(convDir, `${cid}.db`)
    const metaPath = path.join(convDir, `${cid}.meta`)
    const dbStat = statSafe(dbPath)
    const metaStat = statSafe(metaPath)
    const sortMtimeMs = Math.max(dbStat?.mtimeMs ?? 0, metaStat?.mtimeMs ?? 0)
    candidates.push({ cid, dbPath, metaPath, dbStat, metaStat, sortMtimeMs })
  }

  // Sort newest mtimeMs descending before applying limit so active conversations are never dropped
  candidates.sort((a, b) => (b.sortMtimeMs !== a.sortMtimeMs ? b.sortMtimeMs - a.sortMtimeMs : a.cid.localeCompare(b.cid)))
  return candidates.slice(0, limit)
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
    depth: existing?.depth ?? 0,
    status: existing?.status ?? "idle",
    mode: existing?.mode ?? null,
    stepCount: Math.max(existing?.stepCount ?? 0, dbData.stepCount),
    createdAt: existing?.createdAt ?? createdMs,
    updatedAt: existing?.updatedAt ?? updatedMs,
    nativeUri: existing?.nativeUri ?? `antigravity://conversation/${cid}`,
    cascadeId: dbData.cascadeId ?? dbData.trajectoryId ?? existing?.cascadeId ?? null,
    checkpoints: dbData.checkpoints.length > 0 ? dbData.checkpoints : (existing?.checkpoints ?? []),
  })
  return openedDb
}

function applyRootEnrichments(
  rootDir: string,
  filterSet: ReadonlySet<string> | null,
  recordsById: Map<string, RawConversationRecord>,
  fileCache?: Map<string, AntigravityCachedEntry>,
): void {
  const transcript = readTranscriptJsonl(rootDir, fileCache)
  for (const entry of transcript.entries) {
    if (filterSet && !filterSet.has(entry.conversationId)) continue
    const existing = recordsById.get(entry.conversationId)
    if (existing) {
      const enrichedTitle =
        (!existing.title || existing.title === existing.conversationId) && entry.title ? entry.title : existing.title
      recordsById.set(entry.conversationId, {
        ...existing,
        title: enrichedTitle,
        workspacePath: existing.workspacePath ?? entry.workspacePath,
        mode: existing.mode ?? entry.mode,
      })
    } else if (entry.workspacePath) {
      const ts = entry.updatedAt ?? transcript.mtimeMs
      recordsById.set(entry.conversationId, {
        conversationId: entry.conversationId,
        title: entry.title ?? entry.conversationId,
        workspacePath: entry.workspacePath,
        parentId: null,
        depth: 0,
        status: "idle",
        mode: entry.mode,
        stepCount: 0,
        createdAt: ts,
        updatedAt: ts,
        nativeUri: `antigravity://conversation/${entry.conversationId}`,
        cascadeId: null,
        checkpoints: [],
      })
    }
  }

  const teamworkMap = scanTeamworkArtifacts(rootDir, filterSet, fileCache)
  for (const [cid, tw] of teamworkMap.entries()) {
    const existing = recordsById.get(cid)
    if (!existing) continue
    const enrichedTitle = (!existing.title || existing.title === cid) && tw.title ? tw.title : existing.title
    recordsById.set(cid, {
      ...existing,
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
): void {
  for (const [cid, pid] of parentMap.entries()) {
    if (!globalParentMap.has(cid)) globalParentMap.set(cid, pid)
  }
  for (const row of rows) {
    if (filterSet && !filterSet.has(row.conversation_id)) continue
    if (row.resolved_parent_id) globalParentMap.set(row.conversation_id, row.resolved_parent_id)
    const wsPath = parseWorkspaceUri(row.workspace_uris)
    const updatedAt = parseTimestampMs(row.last_modified_time, fallbackMtimeMs)
    const createdAt = parseTimestampMs(row.last_user_input_time, updatedAt)
    recordsById.set(row.conversation_id, {
      conversationId: row.conversation_id,
      title: row.title || row.conversation_id,
      workspacePath: wsPath,
      parentId: row.resolved_parent_id,
      depth: row.nesting_depth ?? 0,
      status: mapAntigravityStatus(row.status),
      mode: null,
      stepCount: row.step_count ?? 0,
      createdAt: Math.min(createdAt, updatedAt),
      updatedAt,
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
  warnings: readonly string[],
  options: ObserveAntigravityOptions,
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

  for (const rec of activeRecords) {
    const runId = deriveRunId("antigravity", rec.nativeUri)
    conversationRunIds.set(rec.conversationId, runId)
    lookupByForeignKey.set(rec.conversationId, runId)
    if (rec.cascadeId) lookupByForeignKey.set(rec.cascadeId, runId)
  }

  const runs: ExecutionRunRecord[] = []
  const compactionEpochs: CompactionEpochRecord[] = []

  for (const rec of activeRecords) {
    const runId = conversationRunIds.get(rec.conversationId)!
    const { rootId, directParentId, depth } = resolveMultiLevelParent(rec.conversationId, activeById, globalParentMap)
    const parentRunId = directParentId ? (conversationRunIds.get(directParentId) ?? null) : null
    const rootRunId = conversationRunIds.get(rootId) ?? runId

    const rawRoot = rec.workspacePath || options.canonicalRoot || "/"
    const cleanRoot = rawRoot === "/" ? "/" : safeRealpath(rawRoot)
    const projectId =
      realProjectIdsByRoot?.get(cleanRoot) ??
      options.projectIdsByRoot?.get(cleanRoot) ??
      options.projectId ??
      deriveProjectIdForRoot(cleanRoot)
    const runHeadSha = options.headShaByProjectId?.get(projectId) ?? options.headSha ?? null

    runs.push({
      run_id: runId,
      project_id: projectId,
      work_unit_id: null,
      root_run_id: rootRunId,
      parent_run_id: parentRunId,
      supersedes_run_id: null,
      depth: Math.max(depth, rec.depth),
      harness: "antigravity",
      driver: "antigravity_db",
      mode: rec.mode ?? (directParentId ? "subagent" : "interactive"),
      role: directParentId ? "subagent" : "lead",
      model_ref: null,
      worktree_id: null,
      title: rec.title,
      status: rec.status,
      native_uri: rec.nativeUri,
      start_head_sha: runHeadSha,
      last_head_sha: runHeadSha,
      step_count: rec.stepCount,
      tok_in: 0,
      tok_cache_read: 0,
      tok_out: 0,
      started_at: rec.createdAt,
      last_active_at: rec.updatedAt,
    })

    for (let seq = 0; seq < rec.checkpoints.length; seq += 1) {
      const cp = rec.checkpoints[seq]!
      compactionEpochs.push({
        epoch_id: mintEpochId(runId, seq),
        run_id: runId,
        project_id: projectId,
        seq,
        kind: "checkpoint",
        git_head_sha: runHeadSha ?? "",
        worktree_tree_sha: options.treeSha ?? "",
        summary_md: cp.summaryMd,
        touched_paths_json: JSON.stringify(cp.touchedPaths),
        decisions_json: JSON.stringify(cp.decisions),
        open_blockers_json: JSON.stringify(cp.openBlockers),
        raw_source_ref: `${rec.nativeUri}#step=${cp.idx}`,
        created_at: rec.updatedAt,
      })
    }
  }

  // Steward FK join -> ForeignRunLinkRecord
  const foreignRunLinks: ForeignRunLinkRecord[] = []
  const graphEdges: GraphEdgeRecord[] = []
  const bindings = options.stewardBindings ?? []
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

  return {
    rootsScanned: roots.map((r) => r.rootDir),
    runs: orderExecutionRunsTopologically(runs),
    foreignRunLinks,
    compactionEpochs,
    graphEdges,
    deltas: [],
    warnings,
    conversationRunIds,
    joinedBindingCount,
    totalBindingCount: bindings.length,
  }
}

export function observeAntigravitySources(options: ObserveAntigravityOptions = {}): AntigravityObservationResult {
  const roots = discoverAntigravityRoots(options)
  const limit = Math.max(1, Math.min(5000, Math.trunc(options.limit ?? 500)))
  const filterSet = options.conversationIds ? new Set(options.conversationIds) : null
  const warnings: string[] = []
  const recordsById = new Map<string, RawConversationRecord>()
  const globalParentMap = new Map<string, string>()

  for (const root of roots) {
    const sumDbPath = path.join(root.rootDir, "conversation_summaries.db")
    if (existsSync(sumDbPath)) {
      const { rows, parentMap, fallbackMtimeMs } = readSummariesDb(sumDbPath, limit, warnings, options.fileCache)
      mergeSummaryRows(rows, parentMap, fallbackMtimeMs, filterSet, recordsById, globalParentMap)
    }

    const convDir = path.join(root.rootDir, "conversations")
    if (existsSync(convDir)) {
      assertExternalPathAllowed(convDir, "antigravityConversationsDir")
      const candidates = listSortedConversationCandidates(convDir, filterSet, limit)
      for (const candidate of candidates) {
        mergeConversationCandidate(candidate, recordsById, globalParentMap, warnings, options.fileCache)
      }
    }

    applyRootEnrichments(root.rootDir, filterSet, recordsById, options.fileCache)
  }

  return finalizeAntigravityObservation(roots, recordsById, globalParentMap, warnings, options)
}

export async function observeAntigravitySourcesAsync(
  options: ObserveAntigravityOptions = {},
): Promise<AntigravityObservationResult> {
  const roots = discoverAntigravityRoots(options)
  const limit = Math.max(1, Math.min(5000, Math.trunc(options.limit ?? 500)))
  const yieldEvery = Math.max(1, Math.trunc(options.yieldEvery ?? 10))
  const filterSet = options.conversationIds ? new Set(options.conversationIds) : null
  const warnings: string[] = []
  const recordsById = new Map<string, RawConversationRecord>()
  const globalParentMap = new Map<string, string>()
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
      mergeSummaryRows(rows, parentMap, fallbackMtimeMs, filterSet, recordsById, globalParentMap)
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

    applyRootEnrichments(root.rootDir, filterSet, recordsById, options.fileCache)
  }

  return finalizeAntigravityObservation(roots, recordsById, globalParentMap, warnings, options)
}
