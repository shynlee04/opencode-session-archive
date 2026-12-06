import type { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import {
  SchemaDriftError,
  mintEpochId,
  type CompactionEpochRecord,
  type ExecutionRunMode,
  type ExecutionRunRecord,
  type ExecutionRunStatus,
  type ForeignRunLinkRecord,
  type GraphEdgeRecord,
} from "../../core/index.ts"
import type {
  StewardAuthStateRecord,
  StewardCatalogEvidenceRecord,
  StewardKvRecord,
} from "../../../packages/acp-contract/index.ts"
import {
  ORPHAN_RUNNING_CEILING_MS,
  assertExternalPathAllowed,
  asNonEmptyString,
  deriveProjectIdForRoot,
  deriveRunId,
  isPlainRecord,
  isSameFileStatStamp,
  orderExecutionRunsTopologically,
  readSqliteFileStatStamp,
  safeRealpath,
  sanitizeModelRef,
  type ExecutionRunTimestamps,
  type FileStatStamp,
  type ObservedCommandEvent,
  type ObservedRunBundle,
} from "./adapter-shared.ts"
import type { DistilledTurnAnchor, ObservedTaskDispatch } from "./loop-synthesizer.ts"
import {
  extractOpenCodeTaskDispatchesFromDb,
  extractOpenCodeTurnAnchorsFromDb,
  extractStewardKvData,
} from "./opencode-turns.ts"
import { mergeChildSubagentTurnAnchors } from "./opencode-subagent-io.ts"
import { extractCommandEventsFromOpenCodeDb } from "./passive-receipts.ts"
import { queryExternalSqliteReadOnly } from "./readonly-sqlite.ts"

export class SessionPartSchemaDriftError extends SchemaDriftError {
  readonly column?: string

  constructor(table: string, column?: string) {
    super(
      column
        ? `session-archive: host schema drift: ${table}.${column} missing`
        : `session-archive: host schema drift: ${table} table missing`,
      table,
    )
    this.name = "SessionPartSchemaDriftError"
    this.column = column
  }
}

export const REQUIRED_OPENCODE_V244_SCHEMA: Readonly<Record<string, readonly string[]>> = {
  project: ["id", "worktree", "time_created", "time_updated", "sandboxes"],
  session_v2: [
    "id", "project_id", "workspace_id", "parent_id", "fork_session_id", "fork_boundary", "slug", "directory", "path",
    "title", "version", "share_url", "summary_additions", "summary_deletions", "summary_files", "summary_diffs",
    "metadata", "cost", "tokens_input", "tokens_output", "tokens_reasoning", "tokens_cache_read", "tokens_cache_write",
    "revert", "permission", "agent", "model", "time_created", "time_updated", "time_idle", "time_viewed",
    "idle_outcome", "time_compacting", "time_archived", "time_suspended", "resume_attempts", "time_busy",
  ],
  session_message: ["id", "session_id", "type", "seq", "time_created", "time_updated", "data"],
  session_part: ["message_id", "session_id", "ordinal", "type", "call_id", "time_created", "time_updated", "data"],
  kv: ["key", "value", "time_created", "time_updated"],
}

export interface StewardBindingLink {
  readonly hostSessionId: string
  readonly hostRunId: string
  readonly parentSessionId: string | null
  readonly foreignSessionId: string
  readonly harness: string
  readonly model: string | null
  readonly phase: string | null
  readonly observedAt: number
  readonly rawKey: string
}

export interface ObserveOpenCodeDbOptions {
  readonly projectId?: string
  readonly canonicalRoot?: string
  readonly projectIdsByRoot?: ReadonlyMap<string, string>
  readonly limit?: number
  readonly sinceMs?: number
  readonly nowMs?: number
  readonly liveSessionIds?: ReadonlySet<string>
  readonly activeSessionIds?: readonly string[]
  readonly existingRunsByUri?: ReadonlyMap<string, ExecutionRunRecord>
  readonly headSha?: string | null
  readonly headShaByProjectId?: ReadonlyMap<string, string | null>
  readonly treeSha?: string
  readonly includeRawKv?: boolean
  readonly includeTurns?: boolean
  readonly includeDispatches?: boolean
  readonly includeCommandEvents?: boolean
  readonly previousStat?: FileStatStamp
}

export interface OpenCodeObservationResult extends ObservedRunBundle {
  readonly dbPath: string
  readonly exists: boolean
  readonly fileStat?: FileStatStamp
  readonly skippedUnchanged?: boolean
  readonly turnAnchors: readonly DistilledTurnAnchor[]
  readonly taskDispatches: readonly ObservedTaskDispatch[]
  readonly commandEvents: readonly ObservedCommandEvent[]
  readonly sessionIdToRunId: ReadonlyMap<string, string>
  readonly stewardBindings: readonly StewardBindingLink[]
  readonly stewardKvRecords: readonly StewardKvRecord[]
  readonly authStates: readonly StewardAuthStateRecord[]
  readonly catalogEvidence: readonly StewardCatalogEvidenceRecord[]
}

interface RawProjectRow {
  readonly id: string
  readonly worktree: string
}

interface RawSessionRow {
  readonly id: string
  readonly project_id: string
  readonly parent_id: string | null
  readonly fork_session_id: string | null
  readonly slug: string
  readonly directory: string
  readonly title: string | null
  readonly permission: string | null
  readonly agent: string | null
  readonly model: string | null
  readonly idle_outcome: string | null
  readonly tokens_input: number
  readonly tokens_output: number
  readonly tokens_cache_read: number
  readonly time_created: number
  readonly time_updated: number
  readonly time_idle: number | null
  readonly time_viewed: number | null
  readonly time_compacting: number | null
  readonly time_busy: number | null
}

interface RawMessageRow {
  readonly id: string
  readonly session_id: string
  readonly type: string
  readonly seq: number
  readonly time_created: number
  readonly data: string
}

const SESSION_V2_SELECT_COLS = [
  "id", "project_id", "parent_id", "fork_session_id", "slug", "directory", "title", "permission", "agent", "model",
  "idle_outcome", "tokens_input", "tokens_output", "tokens_cache_read", "time_created", "time_updated",
  "time_idle", "time_viewed", "time_compacting", "time_busy",
].join(", ")

const SQL_IN_CHUNK_SIZE = 500

export function defaultOpenCodeDbPath(homeDirOverride?: string): string {
  const xdg = process.env.XDG_DATA_HOME?.trim()
  const base = xdg || path.join(homeDirOverride ?? (process.env.HOME?.trim() || homedir()), ".local", "share")
  return path.join(base, "opencode", "opencode.db")
}

export function validateOpenCodeHostSchema(db: Database): void {
  const tables = new Set(
    (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(
      (r) => r.name,
    ),
  )
  for (const [table, columns] of Object.entries(REQUIRED_OPENCODE_V244_SCHEMA)) {
    if (!tables.has(table)) {
      throw new SessionPartSchemaDriftError(table)
    }
    const cols = new Set(
      (db.query("SELECT name FROM pragma_table_info(?)").all(table) as Array<{ name: string }>).map((r) => r.name),
    )
    for (const column of columns) {
      if (!cols.has(column)) {
        throw new SessionPartSchemaDriftError(table, column)
      }
    }
  }
}

function parseJsonSafe(raw: string | null | undefined): Record<string, unknown> | null {
  if (typeof raw !== "string" || raw.trim().length === 0) return null
  try {
    const parsed = JSON.parse(raw)
    return isPlainRecord(parsed) ? parsed : null
  } catch {
    // intentional: malformed JSON metadata in host row degrades to null
    return null
  }
}

function formatModelRef(rawModelJson: string | null): {
  readonly modelRef: string | null
  readonly providerId: string | null
} {
  const parsed = parseJsonSafe(rawModelJson)
  if (!parsed) return { modelRef: null, providerId: null }
  const providerId = asNonEmptyString(parsed.providerID)
  const id = asNonEmptyString(parsed.id)
  const variant = asNonEmptyString(parsed.variant)
  if (!id) return { modelRef: null, providerId }
  const base = providerId ? `${providerId}/${id}` : id
  return { modelRef: variant ? `${base}#${variant}` : base, providerId }
}

function inferOpenCodeHarness(
  providerId: string | null,
  agent: string | null,
  title: string | null,
  bindingHarness?: string | null,
): string {
  if (bindingHarness) {
    if (
      bindingHarness === "antigravity-acp" ||
      bindingHarness === "antigravity" ||
      bindingHarness === "antigravity-native"
    ) {
      return "antigravity"
    }
    if (
      bindingHarness === "claude-acp" ||
      bindingHarness === "claude_code" ||
      bindingHarness === "claude-native" ||
      bindingHarness === "claude"
    ) {
      return "claude_code"
    }
    if (bindingHarness === "cursor-native" || bindingHarness === "cursor") return "cursor"
    if (bindingHarness === "devin-native" || bindingHarness === "devin") return "devin"
    if (bindingHarness === "github-copilot" || bindingHarness === "github-copilot-acp") return "copilot"
    return bindingHarness
  }
  if (providerId === "devin-native" || providerId === "devin") return "devin"
  if (providerId === "antigravity-native" || providerId === "antigravity" || providerId === "antigravity-acp") {
    return "antigravity"
  }
  if (providerId === "claude-acp" || providerId === "claude-native" || providerId === "claude") return "claude_code"
  if (providerId === "cursor-native" || providerId === "cursor") return "cursor"
  if (providerId === "github-copilot-acp") return "copilot"
  // First-party OpenCode providerId === "github-copilot" remains "opencode"
  if (agent?.includes("antigravity") || title?.startsWith("Antigravity")) return "antigravity"
  if (agent?.includes("devin") || title?.startsWith("Devin")) return "devin"
  return "opencode"
}

const TERMINAL_EXECUTION_STATUSES = new Set<ExecutionRunStatus>([
  "idle",
  "completed",
  "failed",
  "cancelled",
  "stale_snapshot",
])

const RESOLVED_PERMISSION_STATUSES = new Set([
  "approved",
  "allowed",
  "allow",
  "denied",
  "deny",
  "rejected",
  "replied",
  "completed",
  "resolved",
  "none",
])
const PENDING_PERMISSION_STATUSES = new Set(["pending", "waiting", "waiting_human", "asked", "ask", "requires_action"])
const TERMINAL_IDLE_OUTCOMES = new Set(["failed", "interrupted", "completed", "succeeded"])

function isPendingPermissionEntry(entry: unknown): boolean {
  if (!isPlainRecord(entry)) return false
  if (entry.resolved === true) return false
  const status = (asNonEmptyString(entry.status) ?? "").toLowerCase()
  if (status && RESOLVED_PERMISSION_STATUSES.has(status)) return false
  if (status && PENDING_PERMISSION_STATUSES.has(status)) return true
  if (entry.pending === true || entry.waiting === true) return true
  if (Array.isArray(entry.pending) && entry.pending.some((item) => isPendingPermissionEntry(item))) return true
  if (Array.isArray(entry.requests) && entry.requests.some((item) => isPendingPermissionEntry(item))) return true

  const id = asNonEmptyString(entry.id) ?? asNonEmptyString(entry.requestID)
  if (id && (id.startsWith("per") || entry.action !== undefined || entry.permission !== undefined || entry.tool !== undefined)) {
    return true
  }
  const effect = (asNonEmptyString(entry.effect) ?? "").toLowerCase()
  if (effect === "ask" && (entry.sessionID !== undefined || Array.isArray(entry.resources))) {
    return true
  }
  return false
}

function hasPendingOpenCodePermission(rawPermission: string | null | undefined): boolean {
  if (typeof rawPermission !== "string") return false
  const trimmed = rawPermission.trim()
  if (!trimmed || trimmed === "null" || trimmed === "[]" || trimmed === "{}") return false
  const lower = trimmed.toLowerCase()
  if (PENDING_PERMISSION_STATUSES.has(lower)) return true
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    // intentional: malformed permission JSON degrades cleanly to false
    return false
  }
  if (Array.isArray(parsed)) {
    return parsed.some((entry) => isPendingPermissionEntry(entry))
  }
  return isPendingPermissionEntry(parsed)
}

function mapSessionStatus(
  row: RawSessionRow,
  nowMsOverride?: number,
  liveSessionIds?: ReadonlySet<string>,
): ExecutionRunStatus {
  const idleTs = row.time_idle ?? -1
  const lastWatermark = Math.max(
    row.time_created,
    row.time_updated,
    row.time_idle ?? 0,
    row.time_busy ?? 0,
    row.time_compacting ?? 0,
  )
  const effectiveNowMs = nowMsOverride ?? (lastWatermark >= 1_000_000_000_000 ? Date.now() : lastWatermark)
  const hasHeartbeat = liveSessionIds?.has(row.id) === true

  if (row.time_compacting !== null && row.time_compacting > 0 && row.time_compacting >= idleTs) {
    if (hasHeartbeat || effectiveNowMs - row.time_compacting <= ORPHAN_RUNNING_CEILING_MS) {
      return "compacting"
    }
    if (row.idle_outcome === "failed") return "failed"
    if (row.idle_outcome === "interrupted") return "cancelled"
    return "stale_snapshot"
  }
  const isCurrentlyBusy = row.time_busy !== null && row.time_busy > idleTs
  const permAnchorTs = Math.max(row.time_busy ?? 0, row.time_updated, row.time_created)
  const isIdleTerminalOutcome =
    row.idle_outcome === "failed" ||
    row.idle_outcome === "interrupted" ||
    (!isCurrentlyBusy && row.idle_outcome !== null && TERMINAL_IDLE_OUTCOMES.has(row.idle_outcome))
  if (
    hasPendingOpenCodePermission(row.permission) &&
    (row.time_idle === null || permAnchorTs > row.time_idle) &&
    !isIdleTerminalOutcome
  ) {
    if (hasHeartbeat || effectiveNowMs - permAnchorTs <= ORPHAN_RUNNING_CEILING_MS) {
      return "waiting_human"
    }
    return "stale_snapshot"
  }
  if (row.time_busy !== null && row.time_busy > idleTs) {
    if (hasHeartbeat || effectiveNowMs - row.time_busy <= ORPHAN_RUNNING_CEILING_MS) {
      return "running"
    }
    if (row.idle_outcome === "failed") return "failed"
    if (row.idle_outcome === "interrupted") return "cancelled"
    return "stale_snapshot"
  }
  if (row.idle_outcome === "failed") return "failed"
  if (row.idle_outcome === "interrupted") return "cancelled"
  return row.parent_id ? "completed" : "idle"
}

function resolveOpenCodeStructuralMode(row: RawSessionRow): ExecutionRunMode {
  if (row.parent_id) return "subagent"
  return "interactive"
}

function resolveProjectId(
  row: RawSessionRow,
  projectRootsById: ReadonlyMap<string, string>,
  realProjectIdsByRoot: ReadonlyMap<string, string> | null,
  options: ObserveOpenCodeDbOptions,
): string {
  const worktree = projectRootsById.get(row.project_id) ?? safeRealpath(row.directory)
  const dirReal = safeRealpath(row.directory)
  return (
    realProjectIdsByRoot?.get(worktree) ??
    realProjectIdsByRoot?.get(dirReal) ??
    options.projectIdsByRoot?.get(worktree) ??
    options.projectIdsByRoot?.get(row.directory) ??
    options.projectId ??
    deriveProjectIdForRoot(worktree)
  )
}

function computeDepthAndRoot(
  sessionId: string,
  byId: ReadonlyMap<string, RawSessionRow>,
): { readonly rootSessionId: string; readonly depth: number } {
  let curId = sessionId
  let depth = 0
  const visited = new Set<string>([sessionId])
  while (depth < 32) {
    const row = byId.get(curId)
    if (!row || !row.parent_id || !byId.has(row.parent_id) || visited.has(row.parent_id)) break
    visited.add(row.parent_id)
    curId = row.parent_id
    depth += 1
  }
  return { rootSessionId: curId, depth }
}

function emptyOpenCodeObservation(
  dbPath: string,
  exists: boolean,
  skippedUnchanged: boolean,
  fileStat?: FileStatStamp,
): OpenCodeObservationResult {
  return {
    dbPath, exists, ...(fileStat ? { fileStat } : {}), skippedUnchanged,
    runs: [], foreignRunLinks: [], compactionEpochs: [], graphEdges: [], deltas: [], warnings: [],
    runTimestampsById: new Map(), turnAnchors: [], taskDispatches: [], commandEvents: [],
    sessionIdToRunId: new Map(), stewardBindings: [], stewardKvRecords: [], authStates: [], catalogEvidence: [],
  }
}

export function observeOpenCodeDb(
  dbPath = defaultOpenCodeDbPath(),
  options: ObserveOpenCodeDbOptions = {},
): OpenCodeObservationResult {
  assertExternalPathAllowed(dbPath, "openCodeDbPath")
  if (!existsSync(dbPath)) return emptyOpenCodeObservation(dbPath, false, false)

  const fileStat = readSqliteFileStatStamp(dbPath) ?? undefined
  if (options.previousStat && fileStat && isSameFileStatStamp(options.previousStat, fileStat)) {
    return emptyOpenCodeObservation(dbPath, true, true, fileStat)
  }

  return queryExternalSqliteReadOnly(dbPath, (db) => {
    validateOpenCodeHostSchema(db)

    const projectRows = db.query("SELECT id, worktree FROM project").all() as RawProjectRow[]
    const projectRootsById = new Map<string, string>()
    for (const p of projectRows) {
      projectRootsById.set(p.id, safeRealpath(p.worktree))
    }

    let realProjectIdsByRoot: Map<string, string> | null = null
    if (options.projectIdsByRoot && options.projectIdsByRoot.size > 0) {
      realProjectIdsByRoot = new Map<string, string>()
      for (const [root, pid] of options.projectIdsByRoot.entries()) {
        realProjectIdsByRoot.set(safeRealpath(root), pid)
      }
    }

    const normFilterRoot = options.canonicalRoot ? safeRealpath(options.canonicalRoot) : null
    const matchedProjectIds: string[] = []
    if (realProjectIdsByRoot) {
      for (const p of projectRows) {
        const realWt = projectRootsById.get(p.id)!
        if (!realProjectIdsByRoot.has(realWt)) continue
        if (normFilterRoot && realWt !== normFilterRoot) continue
        matchedProjectIds.push(p.id)
      }
    }

    const limit = Math.max(1, Math.min(5000, Math.trunc(options.limit ?? 2000)))
    const whereClauses: string[] = []
    const queryParams: Array<string | number> = []
    if (matchedProjectIds.length > 0) {
      whereClauses.push(`project_id IN (${matchedProjectIds.map(() => "?").join(", ")})`)
      queryParams.push(...matchedProjectIds)
    }
    if (options.sinceMs !== undefined) {
      whereClauses.push("MAX(time_updated, COALESCE(time_idle, 0), COALESCE(time_busy, 0)) >= ?")
      queryParams.push(options.sinceMs)
    }
    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : ""
    const sessionRows = db
      .query(`SELECT ${SESSION_V2_SELECT_COLS} FROM session_v2 ${whereSql} ORDER BY time_updated DESC, id ASC LIMIT ?`)
      .all(...queryParams, limit) as RawSessionRow[]

    const fetchedIds = new Set(sessionRows.map((r) => r.id))
    if (options.activeSessionIds && options.activeSessionIds.length > 0) {
      const missingActiveIds = options.activeSessionIds.filter((id) => !fetchedIds.has(id))
      for (let offset = 0; offset < missingActiveIds.length; offset += SQL_IN_CHUNK_SIZE) {
        const chunk = missingActiveIds.slice(offset, offset + SQL_IN_CHUNK_SIZE)
        const placeholders = chunk.map(() => "?").join(", ")
        const activeRows = db
          .query(`SELECT ${SESSION_V2_SELECT_COLS} FROM session_v2 WHERE id IN (${placeholders})`)
          .all(...chunk) as RawSessionRow[]
        for (const ar of activeRows) {
          if (matchedProjectIds.length > 0 && !matchedProjectIds.includes(ar.project_id)) continue
          if (!fetchedIds.has(ar.id)) {
            fetchedIds.add(ar.id)
            sessionRows.push(ar)
          }
        }
      }
    }

    const filteredRows = normFilterRoot
      ? sessionRows.filter((r) => {
          const wt = projectRootsById.get(r.project_id) ?? safeRealpath(r.directory)
          return wt === normFilterRoot || safeRealpath(r.directory) === normFilterRoot
        })
      : sessionRows

    const sessionById = new Map(filteredRows.map((r) => [r.id, r]))
    if (options.sinceMs !== undefined && filteredRows.length > 0) {
      let frontier: RawSessionRow[] = filteredRows
      for (let hop = 0; hop < 8 && frontier.length > 0; hop += 1) {
        const missingIds = new Set<string>()
        for (const row of frontier) {
          if (row.parent_id && !sessionById.has(row.parent_id)) missingIds.add(row.parent_id)
          if (row.fork_session_id && !sessionById.has(row.fork_session_id)) missingIds.add(row.fork_session_id)
        }
        if (missingIds.size === 0) break
        const missingList = [...missingIds]
        const nextFrontier: RawSessionRow[] = []
        for (let offset = 0; offset < missingList.length; offset += SQL_IN_CHUNK_SIZE) {
          const chunk = missingList.slice(offset, offset + SQL_IN_CHUNK_SIZE)
          const placeholders = chunk.map(() => "?").join(", ")
          const rows = db
            .query(`SELECT ${SESSION_V2_SELECT_COLS} FROM session_v2 WHERE id IN (${placeholders})`)
            .all(...chunk) as RawSessionRow[]
          for (const row of rows) {
            if (!sessionById.has(row.id)) {
              sessionById.set(row.id, row)
              nextFrontier.push(row)
            }
          }
        }
        frontier = nextFrontier
      }
    }

    const kvData = extractStewardKvData(db, options.sinceMs, options.includeRawKv !== false, [...sessionById.keys()])

    const sessionIdToRunId = new Map<string, string>()
    const runs: ExecutionRunRecord[] = []
    const graphEdges: GraphEdgeRecord[] = []

    // First pass: assign deterministic run_id per session (including chased ancestors/forks)
    const harnessBySessionId = new Map<string, string>()
    for (const row of sessionById.values()) {
      const binding = kvData.rawBindingsBySessionId.get(row.id)
      const { providerId } = formatModelRef(row.model)
      const harness = inferOpenCodeHarness(providerId, row.agent, row.title, binding?.harness)
      harnessBySessionId.set(row.id, harness)
      sessionIdToRunId.set(row.id, deriveRunId(harness, `opencode:${row.id}`))
    }

    // Scope message counts strictly to fetched session IDs so SQLite uses session_message_session_type_seq_idx
    const sessionIds = filteredRows.map((r) => r.id)
    const msgCountBySession = new Map<string, number>()
    for (let offset = 0; offset < sessionIds.length; offset += SQL_IN_CHUNK_SIZE) {
      const chunk = sessionIds.slice(offset, offset + SQL_IN_CHUNK_SIZE)
      const placeholders = chunk.map(() => "?").join(", ")
      const rows = db
        .query(
          `SELECT session_id, COUNT(*) AS cnt FROM session_message WHERE session_id IN (${placeholders}) GROUP BY session_id`,
        )
        .all(...chunk) as Array<{ session_id: string; cnt: number }>
      for (const row of rows) {
        msgCountBySession.set(row.session_id, Number(row.cnt ?? 0))
      }
    }

    // Second pass: construct ExecutionRunRecord tree + 5-timestamp records
    const runTimestampsById = new Map<string, ExecutionRunTimestamps>()
    const sessionWorkdirById = new Map<string, string>()
    const projectIdBySessionId = new Map<string, string>()

    for (const row of filteredRows) {
      const runId = sessionIdToRunId.get(row.id)!
      const harness = harnessBySessionId.get(row.id)!
      const binding = kvData.rawBindingsBySessionId.get(row.id)
      const { modelRef } = formatModelRef(row.model)
      const resolvedModelRef = sanitizeModelRef(binding?.model) ?? sanitizeModelRef(modelRef)
      const { rootSessionId, depth } = computeDepthAndRoot(row.id, sessionById)
      const rootRunId = sessionIdToRunId.get(rootSessionId) ?? runId
      const parentRunId = row.parent_id ? (sessionIdToRunId.get(row.parent_id) ?? null) : null
      const supersedesRunId = row.fork_session_id ? (sessionIdToRunId.get(row.fork_session_id) ?? null) : null
      const projectId = resolveProjectId(row, projectRootsById, realProjectIdsByRoot, options)
      const runHeadSha = options.headShaByProjectId?.get(projectId) ?? options.headSha ?? null
      const nativeUri = `opencode://session/${row.id}`
      const existingRun = options.existingRunsByUri?.get(nativeUri)
      const startHeadSha = existingRun?.start_head_sha ?? runHeadSha
      const lastHeadSha =
        existingRun && TERMINAL_EXECUTION_STATUSES.has(existingRun.status) && existingRun.last_head_sha !== null
          ? existingRun.last_head_sha
          : runHeadSha

      const status = mapSessionStatus(row, options.nowMs, options.liveSessionIds)
      const isTerminal = TERMINAL_EXECUTION_STATUSES.has(status)
      const createdAt = row.time_created
      const activeStartedAt = row.time_busy ?? null
      const completedAt = isTerminal ? (row.time_idle ?? row.time_updated) : null
      const lastEventAt = Math.max(
        row.time_created,
        row.time_updated,
        row.time_idle ?? 0,
        row.time_busy ?? 0,
        row.time_compacting ?? 0,
      )
      const durationMs =
        completedAt !== null ? Math.max(0, completedAt - createdAt) : Math.max(0, lastEventAt - createdAt)

      sessionWorkdirById.set(row.id, row.directory)
      projectIdBySessionId.set(row.id, projectId)
      runTimestampsById.set(runId, {
        runId,
        created_at: createdAt,
        active_started_at: activeStartedAt,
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
        supersedes_run_id: supersedesRunId,
        depth: Math.min(3, depth),
        harness,
        driver: "opencode_db",
        mode: resolveOpenCodeStructuralMode(row),
        role: row.agent ?? (parentRunId ? "subagent" : "lead"),
        model_ref: resolvedModelRef,
        worktree_id: null,
        title: row.title ?? row.slug ?? row.id,
        status,
        native_uri: nativeUri,
        start_head_sha: startHeadSha,
        last_head_sha: lastHeadSha,
        step_count: msgCountBySession.get(row.id) ?? 0,
        tok_in: row.tokens_input ?? 0,
        tok_cache_read: row.tokens_cache_read ?? 0,
        tok_out: row.tokens_output ?? 0,
        started_at: createdAt,
        last_active_at: lastEventAt,
      })

      if (supersedesRunId) {
        graphEdges.push({
          src_id: runId,
          dst_id: supersedesRunId,
          edge_kind: "supersedes",
          weight: 1.0,
          confidence: 1.0,
          evidence_ref: `opencode://session/${row.id}`,
          updated_at: row.time_updated,
        })
      }
    }

    // Compaction epochs from session_message(session_id IN (...), type = 'compaction')
    const compactionEpochs: CompactionEpochRecord[] = []
    if (sessionIds.length > 0) {
      const compRows: RawMessageRow[] = []
      for (let offset = 0; offset < sessionIds.length; offset += SQL_IN_CHUNK_SIZE) {
        const chunk = sessionIds.slice(offset, offset + SQL_IN_CHUNK_SIZE)
        const placeholders = chunk.map(() => "?").join(", ")
        const rows = db
          .query(
            `SELECT id, session_id, type, seq, time_created, data FROM session_message WHERE session_id IN (${placeholders}) AND type = 'compaction' ORDER BY session_id ASC, seq ASC`,
          )
          .all(...chunk) as RawMessageRow[]
        compRows.push(...rows)
      }

      const seqCounterByRun = new Map<string, number>()
      for (const msg of compRows) {
        const sessionRow = sessionById.get(msg.session_id)
        const runId = sessionIdToRunId.get(msg.session_id)
        if (!sessionRow || !runId) continue

        const dataObj = parseJsonSafe(msg.data)
        if (dataObj?.status === "failed" || Boolean(dataObj?.error)) continue
        const seq = seqCounterByRun.get(runId) ?? 0
        seqCounterByRun.set(runId, seq + 1)

        const reason = asNonEmptyString(dataObj?.reason)
        const summary =
          asNonEmptyString(dataObj?.summary) ??
          asNonEmptyString(dataObj?.text) ??
          "OpenCode context compaction"
        const projectId = resolveProjectId(sessionRow, projectRootsById, realProjectIdsByRoot, options)
        const epochHeadSha = options.headShaByProjectId?.get(projectId) ?? options.headSha ?? ""

        compactionEpochs.push({
          epoch_id: mintEpochId(runId, seq),
          run_id: runId,
          project_id: projectId,
          seq,
          kind: reason === "manual" ? "manual" : "auto",
          git_head_sha: epochHeadSha,
          worktree_tree_sha: options.treeSha ?? "",
          summary_md: summary,
          touched_paths_json: "[]",
          decisions_json: "[]",
          open_blockers_json: "[]",
          raw_source_ref: `opencode://session/${msg.session_id}/message/${msg.id}`,
          created_at: msg.time_created,
        })
      }
    }

    // Build Steward binding links for cross-harness Antigravity FK joins
    const stewardBindings: StewardBindingLink[] = []
    const seenLink = new Set<string>()
    for (const [childSid, b] of kvData.rawBindingsBySessionId.entries()) {
      const hostRunId = sessionIdToRunId.get(childSid) ?? deriveRunId(b.harness, `opencode:${childSid}`)
      const key = `${hostRunId}\0${b.foreignSessionId}`
      if (seenLink.has(key)) continue
      seenLink.add(key)
      stewardBindings.push({
        hostSessionId: childSid,
        hostRunId,
        parentSessionId: b.parentSessionId ?? sessionById.get(childSid)?.parent_id ?? null,
        foreignSessionId: b.foreignSessionId,
        harness: b.harness,
        model: b.model,
        phase: b.phase,
        observedAt: b.observedAt,
        rawKey: b.rawKey,
      })
    }
    for (const fi of kvData.foreignIndex) {
      const hostRunId = sessionIdToRunId.get(fi.childSessionId) ?? deriveRunId(fi.harness, `opencode:${fi.childSessionId}`)
      const key = `${hostRunId}\0${fi.foreignSessionId}`
      if (seenLink.has(key)) continue
      seenLink.add(key)
      stewardBindings.push({
        hostSessionId: fi.childSessionId,
        hostRunId,
        parentSessionId: sessionById.get(fi.childSessionId)?.parent_id ?? null,
        foreignSessionId: fi.foreignSessionId,
        harness: fi.harness,
        model: null,
        phase: null,
        observedAt: fi.observedAt,
        rawKey: fi.rawKey,
      })
    }

    const orderedRuns = orderExecutionRunsTopologically(runs)
    const rawTurnAnchors: DistilledTurnAnchor[] =
      options.includeTurns !== false
        ? extractOpenCodeTurnAnchorsFromDb(db, sessionIds, sessionIdToRunId, { projectIdBySessionId })
        : []
    const taskDispatches: ObservedTaskDispatch[] =
      options.includeDispatches !== false
        ? extractOpenCodeTaskDispatchesFromDb(db, sessionIds, sessionIdToRunId, orderedRuns, rawTurnAnchors, {
            projectIdBySessionId,
            sessionWorkdirById,
          })
        : []
    const sessionIdByRunId = new Map<string, string>()
    for (const [sid, rid] of sessionIdToRunId.entries()) sessionIdByRunId.set(rid, sid)
    const turnAnchors: DistilledTurnAnchor[] =
      options.includeTurns !== false
        ? mergeChildSubagentTurnAnchors({
            runs: orderedRuns,
            rootAndRawTurns: rawTurnAnchors,
            taskDispatches,
            sessionIdByRunId,
          })
        : []
    const commandEvents: ObservedCommandEvent[] =
      options.includeCommandEvents !== false
        ? extractCommandEventsFromOpenCodeDb(db, sessionIds, sessionIdToRunId, sessionWorkdirById, harnessBySessionId)
        : []

    return {
      dbPath,
      exists: true,
      fileStat,
      skippedUnchanged: false,
      runs: orderedRuns,
      foreignRunLinks: [],
      compactionEpochs,
      graphEdges,
      deltas: [],
      warnings: [],
      runTimestampsById,
      turnAnchors,
      taskDispatches,
      commandEvents,
      sessionIdToRunId,
      stewardBindings,
      stewardKvRecords: kvData.stewardKvRecords,
      authStates: kvData.authStates,
      catalogEvidence: kvData.catalogEvidence,
    }
  })
}
