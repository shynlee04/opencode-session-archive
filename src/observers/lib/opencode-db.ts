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
import {
  decodeStewardKvKey,
  parseStewardKvRecord,
  type StewardAuthStateRecord,
  type StewardCatalogEvidenceRecord,
  type StewardKvRecord,
} from "../../../packages/acp-contract/index.ts"
import {
  assertExternalPathAllowed,
  asNonEmptyString,
  deriveProjectIdForRoot,
  deriveRunId,
  isPlainRecord,
  isSameFileStatStamp,
  orderExecutionRunsTopologically,
  readSqliteFileStatStamp,
  safeRealpath,
  type FileStatStamp,
  type ObservedRunBundle,
} from "./adapter-shared.ts"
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
  readonly headSha?: string | null
  readonly headShaByProjectId?: ReadonlyMap<string, string | null>
  readonly treeSha?: string
  readonly includeRawKv?: boolean
  readonly previousStat?: FileStatStamp
}

export interface OpenCodeObservationResult extends ObservedRunBundle {
  readonly dbPath: string
  readonly exists: boolean
  readonly fileStat?: FileStatStamp
  readonly skippedUnchanged?: boolean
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
  readonly agent: string | null
  readonly model: string | null
  readonly idle_outcome: string | null
  readonly tokens_input: number
  readonly tokens_output: number
  readonly tokens_cache_read: number
  readonly time_created: number
  readonly time_updated: number
  readonly time_idle: number | null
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

interface RawKvRow {
  readonly key: string
  readonly value: string
  readonly time_created: number | null
  readonly time_updated: number | null
}

interface RawScalarBindingKvRow {
  readonly key: string
  readonly time_created: number | null
  readonly time_updated: number | null
  readonly version: unknown
  readonly child_session_id: unknown
  readonly foreign_session_id: unknown
  readonly foreign_session_id_alt: unknown
  readonly harness: unknown
  readonly turn: unknown
  readonly phase: unknown
  readonly digest: unknown
  readonly foreign_ack_type: string | null
  readonly ack_turn: unknown
  readonly ack_stop_reason: unknown
  readonly serving_witness_type: string | null
  readonly witness_model: unknown
  readonly witness_serving_model: unknown
  readonly witness_observed_at: unknown
  readonly witness_at: unknown
  readonly model: unknown
  readonly parent_session_id: unknown
  readonly parent_session_id_alt: unknown
  readonly recovered_at: unknown
  readonly creation_admission: unknown
  readonly creation_refusal: unknown
  readonly foreign_executed_type: string | null
}

const SESSION_V2_SELECT_COLS = [
  "id", "project_id", "parent_id", "fork_session_id", "slug", "directory", "title", "agent", "model",
  "idle_outcome", "tokens_input", "tokens_output", "tokens_cache_read", "time_created", "time_updated",
  "time_idle", "time_compacting", "time_busy",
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

function mapSessionStatus(row: RawSessionRow): ExecutionRunStatus {
  if (row.time_compacting !== null && row.time_compacting > 0) return "compacting"
  if (row.time_busy !== null && row.time_busy > 0) return "running"
  if (row.idle_outcome === "failed") return "failed"
  if (row.idle_outcome === "interrupted") return "cancelled"
  if (row.time_idle !== null && row.time_idle > 0) return "idle"
  return "idle"
}

function inferMode(row: RawSessionRow): ExecutionRunMode {
  const combined = `${row.agent ?? ""} ${row.title ?? ""}`.toLowerCase()
  if (combined.includes("teamwork")) return "teamwork"
  if (combined.includes("boost")) return "boost"
  if (combined.includes("swarm")) return "swarm"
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

function buildScalarBindingJson(row: RawScalarBindingKvRow): string {
  const obj: Record<string, unknown> = {}
  if (row.version !== null && row.version !== undefined) obj.version = row.version
  if (row.child_session_id !== null && row.child_session_id !== undefined) obj.childSessionID = row.child_session_id
  if (row.foreign_session_id !== null && row.foreign_session_id !== undefined) obj.foreignSessionID = row.foreign_session_id
  if (row.harness !== null && row.harness !== undefined) obj.harness = row.harness
  if (row.turn !== null && row.turn !== undefined) obj.turn = row.turn
  if (row.phase !== null && row.phase !== undefined) obj.phase = row.phase
  if (row.digest !== null && row.digest !== undefined) obj.digest = row.digest
  if (row.foreign_ack_type === "null") {
    obj.foreignAck = null
  } else if (row.foreign_ack_type === "object") {
    obj.foreignAck = { turn: row.ack_turn, stopReason: row.ack_stop_reason }
  } else if (row.foreign_ack_type !== null) {
    obj.foreignAck = "invalid"
  }
  if (row.serving_witness_type === "object") {
    const witness: Record<string, unknown> = {}
    if (row.witness_model !== null && row.witness_model !== undefined) witness.model = row.witness_model
    if (row.witness_serving_model !== null && row.witness_serving_model !== undefined) {
      witness.servingModel = row.witness_serving_model
    }
    if (row.witness_observed_at !== null && row.witness_observed_at !== undefined) {
      witness.observedAt = row.witness_observed_at
    }
    if (row.witness_at !== null && row.witness_at !== undefined) witness.at = row.witness_at
    obj.servingWitness = witness
  } else if (row.serving_witness_type !== null) {
    obj.servingWitness = "invalid"
  }
  if (row.recovered_at !== null && row.recovered_at !== undefined) obj.recoveredAt = row.recovered_at
  if (row.creation_admission !== null && row.creation_admission !== undefined) {
    obj.creationAdmission = row.creation_admission
  }
  if (row.creation_refusal !== null && row.creation_refusal !== undefined) obj.creationRefusal = row.creation_refusal
  if (row.foreign_executed_type === "true") obj.foreignExecuted = true
  else if (row.foreign_executed_type !== null) obj.foreignExecuted = false
  return JSON.stringify(obj)
}

const KV_BINDING_SESSION_EXPR =
  "CASE WHEN instr(key, ':bindings/') > 0 THEN substr(key, instr(key, ':bindings/') + 10) WHEN instr(key, ':root-bindings/') > 0 THEN substr(key, instr(key, ':root-bindings/') + 15) END"

const SCALAR_BINDING_SELECT = `
  SELECT
    key, time_created, time_updated,
    json_extract(value, '$.version') AS version,
    json_extract(value, '$.childSessionID') AS child_session_id,
    json_extract(value, '$.foreignSessionID') AS foreign_session_id,
    json_extract(value, '$.foreignSessionId') AS foreign_session_id_alt,
    json_extract(value, '$.harness') AS harness,
    json_extract(value, '$.turn') AS turn,
    json_extract(value, '$.phase') AS phase,
    json_extract(value, '$.digest') AS digest,
    json_type(value, '$.foreignAck') AS foreign_ack_type,
    json_extract(value, '$.foreignAck.turn') AS ack_turn,
    json_extract(value, '$.foreignAck.stopReason') AS ack_stop_reason,
    json_type(value, '$.servingWitness') AS serving_witness_type,
    json_extract(value, '$.servingWitness.model') AS witness_model,
    json_extract(value, '$.servingWitness.servingModel') AS witness_serving_model,
    json_extract(value, '$.servingWitness.observedAt') AS witness_observed_at,
    json_extract(value, '$.servingWitness.at') AS witness_at,
    json_extract(value, '$.model') AS model,
    json_extract(value, '$.parentSessionID') AS parent_session_id,
    json_extract(value, '$.parentSessionId') AS parent_session_id_alt,
    json_extract(value, '$.recoveredAt') AS recovered_at,
    json_extract(value, '$.creationAdmission') AS creation_admission,
    json_extract(value, '$.creationRefusal') AS creation_refusal,
    json_type(value, '$.foreignExecuted') AS foreign_executed_type
  FROM kv
`

interface RawBindingInfo {
  foreignSessionId: string
  harness: string
  model: string | null
  phase: string | null
  observedAt: number
  rawKey: string
  parentSessionId: string | null
}

interface RawForeignIndexEntry {
  harness: string
  foreignSessionId: string
  childSessionId: string
  rawKey: string
  observedAt: number
}

function extractStewardKvData(
  db: Database,
  sinceMs?: number,
  includeRawKv = true,
  activeSessionIds: readonly string[] = [],
): {
  readonly stewardKvRecords: StewardKvRecord[]
  readonly rawBindingsBySessionId: Map<string, RawBindingInfo>
  readonly foreignIndex: RawForeignIndexEntry[]
  readonly authStates: StewardAuthStateRecord[]
  readonly catalogEvidence: StewardCatalogEvidenceRecord[]
} {
  const stewardKvRecords: StewardKvRecord[] = []
  const rawBindingsBySessionId = new Map<string, RawBindingInfo>()
  const foreignIndex: RawForeignIndexEntry[] = []
  const authStates: StewardAuthStateRecord[] = []
  const catalogEvidence: StewardCatalogEvidenceRecord[] = []

  const processFullKvRow = (row: RawKvRow): void => {
    const parsedStrict = parseStewardKvRecord(row.key, row.value, row.time_created, row.time_updated)
    if (parsedStrict) {
      stewardKvRecords.push(parsedStrict)
      if (parsedStrict.kind === "auth-state") {
        authStates.push(parsedStrict)
      } else if (parsedStrict.kind === "catalog-evidence") {
        catalogEvidence.push(parsedStrict)
      } else if (parsedStrict.kind === "binding") {
        rawBindingsBySessionId.set(parsedStrict.childSessionID || parsedStrict.sessionID, {
          foreignSessionId: parsedStrict.foreignSessionID,
          harness: parsedStrict.harness,
          model: parsedStrict.servingWitness?.model ?? null,
          phase: parsedStrict.phase,
          observedAt: row.time_updated ?? row.time_created ?? Date.now(),
          rawKey: row.key,
          parentSessionId: null,
        })
      }
      return
    }

    const decoded = decodeStewardKvKey(row.key)
    if (!decoded) return
    const val = parseJsonSafe(row.value)
    if (!val) return

    const logicalKey = decoded.logicalKey
    if (logicalKey.startsWith("bindings/") || logicalKey.startsWith("root-bindings/")) {
      const prefixLen = logicalKey.startsWith("bindings/") ? 9 : 14
      const targetSessionId = logicalKey.slice(prefixLen)
      const foreignSessionId = asNonEmptyString(val.foreignSessionID) ?? asNonEmptyString(val.foreignSessionId)
      if (targetSessionId && foreignSessionId) {
        const harness = asNonEmptyString(val.harness) ?? "antigravity"
        const witness = isPlainRecord(val.servingWitness) ? val.servingWitness : null
        rawBindingsBySessionId.set(targetSessionId, {
          foreignSessionId,
          harness,
          model: asNonEmptyString(witness?.model) ?? asNonEmptyString(witness?.servingModel) ?? asNonEmptyString(val.model),
          phase: asNonEmptyString(val.phase),
          observedAt: row.time_updated ?? row.time_created ?? Date.now(),
          rawKey: row.key,
          parentSessionId: asNonEmptyString(val.parentSessionID) ?? asNonEmptyString(val.parentSessionId),
        })
      }
    } else if (logicalKey === "foreign-session-index") {
      for (const [k, v] of Object.entries(val)) {
        const childSessionId = asNonEmptyString(v)
        if (!childSessionId) continue
        const colonIdx = k.indexOf(":")
        const harness = colonIdx > 0 ? k.slice(0, colonIdx) : "unknown"
        const foreignSessionId = colonIdx > 0 ? k.slice(colonIdx + 1) : k
        if (foreignSessionId) {
          foreignIndex.push({
            harness,
            foreignSessionId,
            childSessionId,
            rawKey: row.key,
            observedAt: row.time_updated ?? row.time_created ?? Date.now(),
          })
        }
      }
    }
  }

  const seenKvKeys = new Set<string>()
  const bindingChunkSize = Math.floor(SQL_IN_CHUNK_SIZE / 2)

  if (includeRawKv) {
    const rows = (
      sinceMs !== undefined
        ? db
            .query(
              "SELECT key, value, time_created, time_updated FROM kv WHERE key LIKE 'plugin:%' AND time_updated >= ? ORDER BY time_updated ASC, key ASC",
            )
            .all(sinceMs)
        : db
            .query(
              "SELECT key, value, time_created, time_updated FROM kv WHERE key LIKE 'plugin:%' ORDER BY time_updated ASC, key ASC",
            )
            .all()
    ) as RawKvRow[]
    for (const row of rows) {
      seenKvKeys.add(row.key)
      processFullKvRow(row)
    }
    if (sinceMs !== undefined && activeSessionIds.length > 0) {
      for (let offset = 0; offset < activeSessionIds.length; offset += bindingChunkSize) {
        const chunk = activeSessionIds.slice(offset, offset + bindingChunkSize)
        const placeholders = chunk.map(() => "?").join(", ")
        const extra = db
          .query(
            `SELECT key, value, time_created, time_updated FROM kv
             WHERE (key LIKE 'plugin:%:bindings/%' OR key LIKE 'plugin:%:root-bindings/%')
               AND (${KV_BINDING_SESSION_EXPR} IN (${placeholders}) OR (json_valid(value) = 1 AND json_extract(value, '$.childSessionID') IN (${placeholders})))
             ORDER BY time_updated ASC, key ASC`,
          )
          .all(...chunk, ...chunk) as RawKvRow[]
        for (const row of extra) {
          if (seenKvKeys.has(row.key)) continue
          seenKvKeys.add(row.key)
          processFullKvRow(row)
        }
      }
    }
    return { stewardKvRecords, rawBindingsBySessionId, foreignIndex, authStates, catalogEvidence }
  }

  const processScalarBindingRow = (row: RawScalarBindingKvRow): void => {
    if (seenKvKeys.has(row.key)) return
    seenKvKeys.add(row.key)
    const parsedStrict = parseStewardKvRecord(row.key, buildScalarBindingJson(row), row.time_created, row.time_updated)
    if (parsedStrict && parsedStrict.kind === "binding") {
      stewardKvRecords.push(parsedStrict)
      rawBindingsBySessionId.set(parsedStrict.childSessionID || parsedStrict.sessionID, {
        foreignSessionId: parsedStrict.foreignSessionID,
        harness: parsedStrict.harness,
        model: parsedStrict.servingWitness?.model ?? null,
        phase: parsedStrict.phase,
        observedAt: row.time_updated ?? row.time_created ?? Date.now(),
        rawKey: row.key,
        parentSessionId: asNonEmptyString(row.parent_session_id) ?? asNonEmptyString(row.parent_session_id_alt),
      })
      return
    }

    const decoded = decodeStewardKvKey(row.key)
    if (!decoded) return
    const logicalKey = decoded.logicalKey
    if (logicalKey.startsWith("bindings/") || logicalKey.startsWith("root-bindings/")) {
      const prefixLen = logicalKey.startsWith("bindings/") ? 9 : 14
      const targetSessionId = logicalKey.slice(prefixLen)
      const foreignSessionId =
        asNonEmptyString(row.foreign_session_id) ?? asNonEmptyString(row.foreign_session_id_alt)
      if (targetSessionId && foreignSessionId) {
        rawBindingsBySessionId.set(targetSessionId, {
          foreignSessionId,
          harness: asNonEmptyString(row.harness) ?? "antigravity",
          model:
            asNonEmptyString(row.witness_model) ??
            asNonEmptyString(row.witness_serving_model) ??
            asNonEmptyString(row.model),
          phase: asNonEmptyString(row.phase),
          observedAt: row.time_updated ?? row.time_created ?? Date.now(),
          rawKey: row.key,
          parentSessionId: asNonEmptyString(row.parent_session_id) ?? asNonEmptyString(row.parent_session_id_alt),
        })
      }
    }
  }

  // Scalar json_extract projection excludes multi-hundred-KB sentText/consumedInputs blobs from JS heap
  const scalarSelectSql = `
    ${SCALAR_BINDING_SELECT}
    WHERE (key LIKE 'plugin:%:bindings/%' OR key LIKE 'plugin:%:root-bindings/%')
      AND json_valid(value) = 1
      ${sinceMs !== undefined ? "AND time_updated >= ?" : ""}
    ORDER BY time_updated ASC, key ASC
  `
  const bindingRows = (
    sinceMs !== undefined ? db.query(scalarSelectSql).all(sinceMs) : db.query(scalarSelectSql).all()
  ) as RawScalarBindingKvRow[]
  for (const row of bindingRows) processScalarBindingRow(row)

  if (sinceMs !== undefined && activeSessionIds.length > 0) {
    for (let offset = 0; offset < activeSessionIds.length; offset += bindingChunkSize) {
      const chunk = activeSessionIds.slice(offset, offset + bindingChunkSize)
      const placeholders = chunk.map(() => "?").join(", ")
      const extraRows = db
        .query(
          `${SCALAR_BINDING_SELECT}
           WHERE (key LIKE 'plugin:%:bindings/%' OR key LIKE 'plugin:%:root-bindings/%')
             AND json_valid(value) = 1
             AND (${KV_BINDING_SESSION_EXPR} IN (${placeholders}) OR json_extract(value, '$.childSessionID') IN (${placeholders}))
           ORDER BY time_updated ASC, key ASC`,
        )
        .all(...chunk, ...chunk) as RawScalarBindingKvRow[]
      for (const row of extraRows) processScalarBindingRow(row)
    }
  }

  const smallKvSql = `
    SELECT key, value, time_created, time_updated
    FROM kv
    WHERE (
      key LIKE 'plugin:%:auth-state/%'
      OR key LIKE 'plugin:%:catalog-evidence/%'
      OR key LIKE 'plugin:%:foreign-session-index'
    )
    ${sinceMs !== undefined ? "AND time_updated >= ?" : ""}
    ORDER BY time_updated ASC, key ASC
  `
  const smallRows = (
    sinceMs !== undefined ? db.query(smallKvSql).all(sinceMs) : db.query(smallKvSql).all()
  ) as RawKvRow[]
  for (const row of smallRows) processFullKvRow(row)

  return { stewardKvRecords, rawBindingsBySessionId, foreignIndex, authStates, catalogEvidence }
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
      whereClauses.push("time_updated >= ?")
      queryParams.push(options.sinceMs)
    }
    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : ""
    const sessionRows = db
      .query(`SELECT ${SESSION_V2_SELECT_COLS} FROM session_v2 ${whereSql} ORDER BY time_updated DESC, id ASC LIMIT ?`)
      .all(...queryParams, limit) as RawSessionRow[]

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

    // Second pass: construct ExecutionRunRecord tree
    for (const row of filteredRows) {
      const runId = sessionIdToRunId.get(row.id)!
      const harness = harnessBySessionId.get(row.id)!
      const { modelRef } = formatModelRef(row.model)
      const { rootSessionId, depth } = computeDepthAndRoot(row.id, sessionById)
      const rootRunId = sessionIdToRunId.get(rootSessionId) ?? runId
      const parentRunId = row.parent_id ? (sessionIdToRunId.get(row.parent_id) ?? null) : null
      const supersedesRunId = row.fork_session_id ? (sessionIdToRunId.get(row.fork_session_id) ?? null) : null
      const projectId = resolveProjectId(row, projectRootsById, realProjectIdsByRoot, options)
      const runHeadSha = options.headShaByProjectId?.get(projectId) ?? options.headSha ?? null

      runs.push({
        run_id: runId,
        project_id: projectId,
        work_unit_id: null,
        root_run_id: rootRunId,
        parent_run_id: parentRunId,
        supersedes_run_id: supersedesRunId,
        depth,
        harness,
        driver: "opencode_db",
        mode: inferMode(row),
        role: row.agent ?? (parentRunId ? "subagent" : "lead"),
        model_ref: modelRef,
        worktree_id: null,
        title: row.title ?? row.slug ?? row.id,
        status: mapSessionStatus(row),
        native_uri: `opencode://session/${row.id}`,
        start_head_sha: runHeadSha,
        last_head_sha: runHeadSha,
        step_count: msgCountBySession.get(row.id) ?? 0,
        tok_in: row.tokens_input ?? 0,
        tok_cache_read: row.tokens_cache_read ?? 0,
        tok_out: row.tokens_output ?? 0,
        started_at: row.time_created,
        last_active_at: row.time_updated,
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

    return {
      dbPath,
      exists: true,
      fileStat,
      skippedUnchanged: false,
      runs: orderExecutionRunsTopologically(runs),
      foreignRunLinks: [],
      compactionEpochs,
      graphEdges,
      deltas: [],
      warnings: [],
      sessionIdToRunId,
      stewardBindings,
      stewardKvRecords: kvData.stewardKvRecords,
      authStates: kvData.authStates,
      catalogEvidence: kvData.catalogEvidence,
    }
  })
}
