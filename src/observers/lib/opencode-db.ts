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
  orderExecutionRunsTopologically,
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
    "id",
    "project_id",
    "workspace_id",
    "parent_id",
    "fork_session_id",
    "fork_boundary",
    "slug",
    "directory",
    "path",
    "title",
    "version",
    "share_url",
    "summary_additions",
    "summary_deletions",
    "summary_files",
    "summary_diffs",
    "metadata",
    "cost",
    "tokens_input",
    "tokens_output",
    "tokens_reasoning",
    "tokens_cache_read",
    "tokens_cache_write",
    "revert",
    "permission",
    "agent",
    "model",
    "time_created",
    "time_updated",
    "time_idle",
    "time_viewed",
    "idle_outcome",
    "time_compacting",
    "time_archived",
    "time_suspended",
    "resume_attempts",
    "time_busy",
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
  readonly headSha?: string
  readonly treeSha?: string
}

export interface OpenCodeObservationResult extends ObservedRunBundle {
  readonly dbPath: string
  readonly exists: boolean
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
    if (bindingHarness === "antigravity-acp" || bindingHarness === "antigravity") return "antigravity"
    if (bindingHarness === "claude-acp" || bindingHarness === "claude_code") return "claude_code"
    if (bindingHarness === "github-copilot") return "copilot"
    return bindingHarness
  }
  if (providerId === "devin-native" || providerId === "devin") return "devin"
  if (providerId === "antigravity-native" || providerId === "antigravity" || providerId === "antigravity-acp") {
    return "antigravity"
  }
  if (providerId === "claude-acp") return "claude_code"
  if (providerId === "cursor") return "cursor"
  if (providerId === "github-copilot") return "copilot"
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
  options: ObserveOpenCodeDbOptions,
): string {
  const worktree = projectRootsById.get(row.project_id) ?? row.directory
  const clean = worktree.replace(/\/+$/, "") || "/"
  return (
    options.projectIdsByRoot?.get(clean) ??
    options.projectIdsByRoot?.get(worktree) ??
    options.projectId ??
    deriveProjectIdForRoot(clean)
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

function extractStewardKvData(
  db: Database,
  sinceMs?: number,
): {
  readonly stewardKvRecords: StewardKvRecord[]
  readonly rawBindingsBySessionId: Map<string, { foreignSessionId: string; harness: string; model: string | null; phase: string | null; observedAt: number; rawKey: string; parentSessionId: string | null }>
  readonly foreignIndex: Array<{ harness: string; foreignSessionId: string; childSessionId: string; rawKey: string; observedAt: number }>
  readonly authStates: StewardAuthStateRecord[]
  readonly catalogEvidence: StewardCatalogEvidenceRecord[]
} {
  const rows = (
    sinceMs !== undefined
      ? db.query("SELECT key, value, time_created, time_updated FROM kv WHERE time_updated >= ? ORDER BY time_updated ASC, key ASC").all(sinceMs)
      : db.query("SELECT key, value, time_created, time_updated FROM kv ORDER BY time_updated ASC, key ASC").all()
  ) as RawKvRow[]

  const stewardKvRecords: StewardKvRecord[] = []
  const rawBindingsBySessionId = new Map<
    string,
    {
      foreignSessionId: string
      harness: string
      model: string | null
      phase: string | null
      observedAt: number
      rawKey: string
      parentSessionId: string | null
    }
  >()
  const foreignIndex: Array<{
    harness: string
    foreignSessionId: string
    childSessionId: string
    rawKey: string
    observedAt: number
  }> = []
  const authStates: StewardAuthStateRecord[] = []
  const catalogEvidence: StewardCatalogEvidenceRecord[] = []

  for (const row of rows) {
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
      continue
    }

    const decoded = decodeStewardKvKey(row.key)
    if (!decoded) continue
    const val = parseJsonSafe(row.value)
    if (!val) continue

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

  return { stewardKvRecords, rawBindingsBySessionId, foreignIndex, authStates, catalogEvidence }
}

export function observeOpenCodeDb(
  dbPath = defaultOpenCodeDbPath(),
  options: ObserveOpenCodeDbOptions = {},
): OpenCodeObservationResult {
  assertExternalPathAllowed(dbPath, "openCodeDbPath")
  if (!existsSync(dbPath)) {
    return {
      dbPath,
      exists: false,
      runs: [],
      foreignRunLinks: [],
      compactionEpochs: [],
      graphEdges: [],
      deltas: [],
      warnings: [],
      sessionIdToRunId: new Map(),
      stewardBindings: [],
      stewardKvRecords: [],
      authStates: [],
      catalogEvidence: [],
    }
  }

  return queryExternalSqliteReadOnly(dbPath, (db) => {
    validateOpenCodeHostSchema(db)

    const projectRows = db.query("SELECT id, worktree FROM project").all() as RawProjectRow[]
    const projectRootsById = new Map(projectRows.map((p) => [p.id, p.worktree]))

    const limit = Math.max(1, Math.min(5000, Math.trunc(options.limit ?? 2000)))
    const sessionRows = (
      options.sinceMs !== undefined
        ? db
            .query("SELECT * FROM session_v2 WHERE time_updated >= ? ORDER BY time_updated DESC, id ASC LIMIT ?")
            .all(options.sinceMs, limit)
        : db.query("SELECT * FROM session_v2 ORDER BY time_updated DESC, id ASC LIMIT ?").all(limit)
    ) as RawSessionRow[]

    const filteredRows = options.canonicalRoot
      ? sessionRows.filter((r) => {
          const wt = projectRootsById.get(r.project_id) ?? r.directory
          const normTarget = options.canonicalRoot!.replace(/\/+$/, "")
          return wt.replace(/\/+$/, "") === normTarget || r.directory.replace(/\/+$/, "") === normTarget
        })
      : sessionRows

    const sessionById = new Map(filteredRows.map((r) => [r.id, r]))
    const kvData = extractStewardKvData(db, options.sinceMs)

    const sessionIdToRunId = new Map<string, string>()
    const runs: ExecutionRunRecord[] = []
    const graphEdges: GraphEdgeRecord[] = []

    // First pass: assign deterministic run_id per session
    const harnessBySessionId = new Map<string, string>()
    for (const row of filteredRows) {
      const binding = kvData.rawBindingsBySessionId.get(row.id)
      const { providerId } = formatModelRef(row.model)
      const harness = inferOpenCodeHarness(providerId, row.agent, row.title, binding?.harness)
      harnessBySessionId.set(row.id, harness)
      sessionIdToRunId.set(row.id, deriveRunId(harness, `opencode:${row.id}`))
    }

    // Preload message counts in one indexed GROUP BY pass
    const msgCountBySession = new Map<string, number>()
    for (const row of db
      .query("SELECT session_id, COUNT(*) AS cnt FROM session_message GROUP BY session_id")
      .all() as Array<{ session_id: string; cnt: number }>) {
      msgCountBySession.set(row.session_id, Number(row.cnt ?? 0))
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
      const projectId = resolveProjectId(row, projectRootsById, options)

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
        start_head_sha: null,
        last_head_sha: null,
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

    // Compaction epochs from session_message(type = 'compaction')
    const compactionEpochs: CompactionEpochRecord[] = []
    if (filteredRows.length > 0) {
      const compRows = db
        .query(
          "SELECT id, session_id, type, seq, time_created, data FROM session_message WHERE type = 'compaction' ORDER BY session_id ASC, seq ASC",
        )
        .all() as RawMessageRow[]

      const seqCounterByRun = new Map<string, number>()
      for (const msg of compRows) {
        const sessionRow = sessionById.get(msg.session_id)
        const runId = sessionIdToRunId.get(msg.session_id)
        if (!sessionRow || !runId) continue

        const dataObj = parseJsonSafe(msg.data)
        const seq = seqCounterByRun.get(runId) ?? 0
        seqCounterByRun.set(runId, seq + 1)

        const reason = asNonEmptyString(dataObj?.reason)
        const summary =
          asNonEmptyString(dataObj?.summary) ??
          asNonEmptyString(dataObj?.text) ??
          "OpenCode context compaction"
        const projectId = resolveProjectId(sessionRow, projectRootsById, options)

        compactionEpochs.push({
          epoch_id: mintEpochId(runId, seq),
          run_id: runId,
          project_id: projectId,
          seq,
          kind: reason === "manual" ? "manual" : "auto",
          git_head_sha: options.headSha ?? "",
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
