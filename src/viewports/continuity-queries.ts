import { existsSync, statSync } from "node:fs"
import type { Database } from "bun:sqlite"
import { estimateTokens, normalizeRepoPath, sha256Hex } from "../archive/primitives.ts"

export { estimateTokens, normalizeRepoPath, sha256Hex }

export type FileStalenessStatus =
  | "FRESH — DO NOT REREAD"
  | `SLICE L${number}-L${number}${" — FRESH SLICE" | ` of ${number} — FRESH SLICE`}`
  | "STALE (modified since read/review — re-verify slice)"
  | string

export type ProvenanceStalenessStatus =
  | "VERIFIED_FRESH" | "verified_fresh" | "SLICE_FRESH" | "FRESH — DO NOT REREAD"
  | "verified_stale_by_later_touch" | "STALE_BY_LATER_TOUCH"
  | "STALE (modified since read/review — re-verify slice)"

export type SessionResolutionSource = "explicit_input" | "hook_context" | "sqlite_latest_root"

export interface ProvenanceChainRow {
  readonly chain_id: string; readonly root_session_id: string; readonly finding_id: string
  readonly finding_seq?: number; readonly finding_session_id?: string; readonly finding_summary: string
  readonly child_session_id: string | null; readonly decision_seq?: number | null
  readonly decision_pivot_seq: number | null; readonly target_path: string
  readonly read_or_review_blob_sha: string; readonly repair_seq?: number | null
  readonly repair_session_id?: string | null; readonly repair_blob_sha: string | null
  readonly receipt_command?: string | null; readonly verification_command: string | null
  readonly receipt_exit_code?: number | null; readonly verification_exit_code: number | null
  readonly receipt_blob_sha?: string | null; readonly verification_blob_ref: string | null
  readonly head_sha?: string | null; readonly worktree_tree_sha?: string | null
  readonly disk_blob_sha: string; readonly staleness_status: ProvenanceStalenessStatus
  readonly updated_at: string; readonly rowid?: number
}

export interface FileReadLedgerRow {
  readonly session_id: string; readonly path: string; readonly normalized_path?: string
  readonly line_range: string; readonly start_line?: number | null; readonly end_line?: number | null
  readonly total_lines?: number | null; readonly is_truncated?: number | boolean
  readonly blob_sha?: string; readonly blob_sha256?: string; readonly read_blob_sha: string
  readonly read_seq: number; readonly disk_blob_sha: string; readonly staleness_status: FileStalenessStatus
}

export interface SkillLoadLedgerRow {
  readonly session_id: string; readonly skill_name: string; readonly blob_sha: string
  readonly blob_ref: string; readonly load_seq: number
  readonly status: "ACTIVE — DO NOT RE-INVOKE" | string
}

export interface StalenessReconciliationResult {
  readonly sessionId: string; readonly sessionID: string; readonly totalFilesChecked: number
  readonly freshFilesCount: number; readonly sliceFilesCount: number; readonly staleFilesCount: number
  readonly freshFiles: readonly FileReadLedgerRow[]; readonly sliceFiles: readonly FileReadLedgerRow[]
  readonly staleFiles: readonly FileReadLedgerRow[]; readonly totalChainsChecked: number
  readonly verifiedFreshChainsCount: number; readonly staleChainsCount: number
  readonly transitionedFilePaths: readonly string[]; readonly transitionedChainIds: readonly string[]
  readonly fileRows: readonly FileReadLedgerRow[]; readonly chainRows: readonly ProvenanceChainRow[]
  readonly elapsedMs: number
}

export type ReconcileResult = StalenessReconciliationResult

export interface SubstrateHookContext {
  readonly sessionID?: string | null
  readonly sessionId?: string | null
}

export interface ResolveDefaultSessionOptions {
  readonly sessionID?: string | null
  readonly sessionId?: string | null
  readonly hookContext?: SubstrateHookContext
  readonly preserveChildSession?: boolean
}

export interface CompactionPacketOptions {
  readonly sessionID?: string; readonly sessionId?: string
  readonly hookContext?: SubstrateHookContext; readonly preserveChildSession?: boolean
  readonly canonicalRoot?: string; readonly projectRoot?: string; readonly rootDir?: string
  readonly seq?: number; readonly compactionSeq?: number
  readonly maxTokens?: number; readonly maxTokensBudget?: number
  readonly currentDiskHashes?: ReadonlyMap<string, string> | Record<string, string>
}

export interface CompactionContinuationPacket {
  readonly sessionId: string; readonly sessionID: string; readonly compactionSeq: number
  readonly compactionReason: string; readonly compactionTokensInput: number
  readonly headline: string; readonly verificationGateStatus: string; readonly markdown: string
  readonly charCount: number; readonly tokenCount: number; readonly tokenEstimate: number
  readonly withinBudget: boolean; readonly yielded?: boolean
  readonly yieldReason?: "existing_result" | "steward_owned_provider"
  readonly sections: {
    readonly headlineAndGate: string; readonly intentPivotsCount: number
    readonly activeSkillsCount: number; readonly filesReadCount: number
    readonly freshFilesCount: number; readonly staleFilesCount: number
    readonly delegationTurnsCount: number; readonly flaggedDelegationCount: number
    readonly provenanceChainsCount: number; readonly staleProvenanceCount: number
    readonly repoMapFilesCount: number; readonly cochangeAlertsCount: number
  }
}

export type SubstrateContinuityAction = "status" | "overview" | "timeline" | "intents" | "provenance" | "latest" | "session"

export interface SubstrateContinuityInput {
  readonly action?: SubstrateContinuityAction; readonly sessionID?: string
  readonly query?: string; readonly seq?: number; readonly preserveChildSession?: boolean
}

export interface SubstrateContinuityResult {
  readonly ok: boolean; readonly action: SubstrateContinuityAction
  readonly resolvedSessionID: string; readonly resolutionSource: SessionResolutionSource
  readonly content: string; readonly data: Record<string, unknown>
}

export interface ResolvedSessionId {
  readonly sessionId: string; readonly sessionID: string
  readonly rootSessionId: string; readonly rootSessionID: string
  readonly resolvedChildSessionID: string | null; readonly source: SessionResolutionSource
}

export interface CompactionSummaryRow {
  readonly session_id: string; readonly seq: number; readonly reason: string | null
  readonly status: string | null; readonly summary_ref: string | null; readonly tok_input: number | null
}

export interface SessionDigestSummaryRow {
  readonly headline: string; readonly verification_state: string; readonly touched_files_json: string
}

export interface IntentPivotSummaryRow {
  readonly seq: number; readonly message_id: string; readonly pivot_kind: string
  readonly prompt_excerpt: string; readonly blob_ref: string; readonly t: string
}

export interface DelegationTurnSummaryRow {
  readonly call_id: string; readonly turn_index: number; readonly child_session_id: string
  readonly mode: string; readonly harness: string; readonly agent: string | null
  readonly reported_outcome: string | null; readonly verified_outcome: string
  readonly tool_error_count: number; readonly blocker_summary: string | null
}

export interface TopCodeFileRow {
  readonly path: string; readonly pagerank: number; readonly loc: number; readonly skeleton_tokens: number
}

export interface TopCodeSymbolRow {
  readonly name: string; readonly start_line: number; readonly end_line: number
}

export interface CochangeAlertRow {
  readonly file_a: string; readonly file_b: string; readonly co_commits: number
  readonly prob_a_given_b: number; readonly prob_b_given_a: number; readonly has_static_edge: number
}

export interface CompactionOverviewRow {
  readonly session_id: string; readonly seq: number; readonly reason: string
  readonly tok_input: number; readonly headline: string | null; readonly verification_state: string | null
}

type ColumnInfoRow = { name: string; notnull: number; dflt_value: string | null }
type ColumnSpec = readonly [name: string, ddl: string]

const FILE_READ_COLUMNS: readonly ColumnSpec[] = [
  ["normalized_path", "TEXT NOT NULL DEFAULT ''"], ["call_id", "TEXT NOT NULL DEFAULT ''"],
  ["message_id", "TEXT NOT NULL DEFAULT ''"], ["seq", "INTEGER NOT NULL DEFAULT 0"],
  ["read_seq", "INTEGER NOT NULL DEFAULT 0"], ["line_range", "TEXT NOT NULL DEFAULT 'L1-L120'"],
  ["start_line", "INTEGER"], ["end_line", "INTEGER"], ["total_lines", "INTEGER"],
  ["is_truncated", "INTEGER NOT NULL DEFAULT 0"], ["chars", "INTEGER NOT NULL DEFAULT 0"],
  ["char_len", "INTEGER NOT NULL DEFAULT 0"], ["blob_sha", "TEXT NOT NULL DEFAULT ''"],
  ["blob_sha256", "TEXT NOT NULL DEFAULT ''"], ["read_blob_sha", "TEXT NOT NULL DEFAULT ''"],
  ["disk_blob_sha", "TEXT NOT NULL DEFAULT ''"], ["summary", "TEXT NOT NULL DEFAULT ''"],
  ["staleness_status", "TEXT NOT NULL DEFAULT 'FRESH — DO NOT REREAD'"],
  ["t", "INTEGER NOT NULL DEFAULT 0"], ["updated_at", "TEXT NOT NULL DEFAULT ''"],
]

const SKILL_LOAD_COLUMNS: readonly ColumnSpec[] = [
  ["call_id", "TEXT NOT NULL DEFAULT ''"], ["message_id", "TEXT NOT NULL DEFAULT ''"],
  ["seq", "INTEGER NOT NULL DEFAULT 0"], ["loaded_seq", "INTEGER NOT NULL DEFAULT 0"],
  ["load_seq", "INTEGER NOT NULL DEFAULT 0"], ["chars", "INTEGER NOT NULL DEFAULT 0"],
  ["char_len", "INTEGER NOT NULL DEFAULT 0"], ["blob_sha", "TEXT NOT NULL DEFAULT ''"],
  ["blob_sha256", "TEXT NOT NULL DEFAULT ''"], ["skill_blob_sha", "TEXT NOT NULL DEFAULT ''"],
  ["blob_ref", "TEXT NOT NULL DEFAULT ''"], ["summary", "TEXT NOT NULL DEFAULT ''"],
  ["status", "TEXT NOT NULL DEFAULT 'ACTIVE — DO NOT RE-INVOKE'"], ["t", "INTEGER NOT NULL DEFAULT 0"],
]

const PROVENANCE_COLUMNS: readonly ColumnSpec[] = [
  ["session_id", "TEXT NOT NULL DEFAULT ''"], ["finding_seq", "INTEGER NOT NULL DEFAULT 0"],
  ["finding_session_id", "TEXT NOT NULL DEFAULT ''"], ["finding_summary", "TEXT NOT NULL DEFAULT ''"],
  ["child_session_id", "TEXT"], ["decision_seq", "INTEGER"], ["decision_pivot_seq", "INTEGER"],
  ["read_or_review_blob_sha", "TEXT NOT NULL DEFAULT ''"], ["repair_seq", "INTEGER"],
  ["repair_session_id", "TEXT"], ["repair_blob_sha", "TEXT"], ["receipt_command", "TEXT"],
  ["verification_command", "TEXT"], ["receipt_exit_code", "INTEGER"], ["verification_exit_code", "INTEGER"],
  ["receipt_blob_sha", "TEXT"], ["verification_blob_ref", "TEXT"], ["head_sha", "TEXT"],
  ["worktree_tree_sha", "TEXT"], ["disk_blob_sha", "TEXT NOT NULL DEFAULT ''"],
  ["staleness_status", "TEXT NOT NULL DEFAULT 'VERIFIED_FRESH'"], ["updated_at", "TEXT NOT NULL DEFAULT ''"],
]

const COMPACTION_LEDGER_COLUMNS: readonly ColumnSpec[] = [
  ["compaction_reason", "TEXT NOT NULL DEFAULT 'auto'"], ["reason", "TEXT NOT NULL DEFAULT 'auto'"],
  ["tok_input", "INTEGER NOT NULL DEFAULT 0"], ["headline", "TEXT NOT NULL DEFAULT ''"],
  ["verification_gate_status", "TEXT NOT NULL DEFAULT 'in_progress_or_unverified'"],
  ["packet_markdown", "TEXT NOT NULL DEFAULT ''"], ["packet_chars", "INTEGER NOT NULL DEFAULT 0"],
  ["packet_tokens", "INTEGER NOT NULL DEFAULT 0"], ["summary_hash", "TEXT"],
  ["fresh_files_count", "INTEGER NOT NULL DEFAULT 0"], ["stale_files_count", "INTEGER NOT NULL DEFAULT 0"],
  ["active_skills_count", "INTEGER NOT NULL DEFAULT 0"], ["provenance_chains_count", "INTEGER NOT NULL DEFAULT 0"],
  ["created_at", "TEXT NOT NULL DEFAULT ''"], ["updated_at", "TEXT NOT NULL DEFAULT ''"],
]

const colsDdl = (specs: readonly ColumnSpec[]): string => specs.map(([n, d]) => `${n} ${d}`).join(", ")

const CONTINUITY_BASE_DDL = `
CREATE TABLE IF NOT EXISTS session (
  id TEXT PRIMARY KEY, root_id TEXT NOT NULL DEFAULT '', project_id TEXT NOT NULL DEFAULT '',
  parent_id TEXT, depth INTEGER NOT NULL DEFAULT 0, lane_kind TEXT NOT NULL DEFAULT 'root',
  lane_path TEXT NOT NULL DEFAULT '', title TEXT, agent TEXT, provider TEXT, model_id TEXT,
  variant TEXT, harness TEXT DEFAULT 'opencode', outcome TEXT, cost REAL DEFAULT 0,
  tok_in INTEGER DEFAULT 0, tok_out INTEGER DEFAULT 0, tok_reason INTEGER DEFAULT 0,
  tok_cache_r INTEGER DEFAULT 0, tok_cache_w INTEGER DEFAULT 0, files_changed INTEGER,
  additions INTEGER, deletions INTEGER, t_created INTEGER DEFAULT 0, t_updated INTEGER DEFAULT 0,
  t_idle INTEGER, t_compacting INTEGER, t_archived INTEGER, resume_attempts INTEGER DEFAULT 0,
  message_count INTEGER DEFAULT 0, transcript_path TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS compaction (
  session_id TEXT NOT NULL, seq INTEGER NOT NULL, reason TEXT, status TEXT, summary_ref TEXT, tok_input INTEGER,
  PRIMARY KEY (session_id, seq)
);
CREATE TABLE IF NOT EXISTS session_semantic_digest (
  session_id TEXT PRIMARY KEY, root_id TEXT NOT NULL DEFAULT '', headline TEXT NOT NULL DEFAULT '',
  intent_pivots_json TEXT NOT NULL DEFAULT '[]', touched_files_json TEXT NOT NULL DEFAULT '[]',
  key_decisions_json TEXT NOT NULL DEFAULT '[]', verification_state TEXT NOT NULL DEFAULT 'in_progress_or_unverified'
);
CREATE TABLE IF NOT EXISTS intent_pivot (
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, message_id TEXT NOT NULL DEFAULT '',
  seq INTEGER NOT NULL DEFAULT 0, t TEXT NOT NULL DEFAULT '', prompt_excerpt TEXT NOT NULL DEFAULT '',
  blob_ref TEXT NOT NULL DEFAULT '', pivot_kind TEXT NOT NULL DEFAULT 'followup'
);
CREATE TABLE IF NOT EXISTS delegation_turn (
  parent_session_id TEXT NOT NULL, call_id TEXT NOT NULL, turn_index INTEGER NOT NULL,
  child_session_id TEXT NOT NULL DEFAULT '', mode TEXT NOT NULL DEFAULT 'spawn',
  harness TEXT NOT NULL DEFAULT 'opencode', agent TEXT, model TEXT, foreign_session_id TEXT,
  start_seq INTEGER NOT NULL DEFAULT 0, end_seq INTEGER NOT NULL DEFAULT 0,
  start_message_id TEXT NOT NULL DEFAULT '', end_message_id TEXT NOT NULL DEFAULT '',
  reported_outcome TEXT, verified_outcome TEXT NOT NULL DEFAULT 'clean', blocker_summary TEXT,
  tool_error_count INTEGER NOT NULL DEFAULT 0, tool_completed_count INTEGER NOT NULL DEFAULT 0,
  text_char_count INTEGER NOT NULL DEFAULT 0, prompt_blob TEXT, response_blob TEXT,
  source_origin TEXT NOT NULL DEFAULT 'host_db', PRIMARY KEY (parent_session_id, call_id, turn_index)
);
CREATE TABLE IF NOT EXISTS code_file (
  path TEXT PRIMARY KEY, blob_sha TEXT NOT NULL DEFAULT '', loc INTEGER NOT NULL DEFAULT 0,
  raw_tokens INTEGER NOT NULL DEFAULT 0, skeleton_tokens INTEGER NOT NULL DEFAULT 0,
  skeleton_text TEXT NOT NULL DEFAULT '', pagerank REAL NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS code_symbol (
  path TEXT NOT NULL, name TEXT NOT NULL, qualified_name TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'function', depth INTEGER NOT NULL DEFAULT 1, parent_symbol TEXT,
  exported INTEGER NOT NULL DEFAULT 0, start_line INTEGER NOT NULL DEFAULT 1, end_line INTEGER NOT NULL DEFAULT 1,
  signature TEXT NOT NULL DEFAULT '', blob_sha TEXT NOT NULL DEFAULT '', PRIMARY KEY (path, start_line, qualified_name)
);
CREATE TABLE IF NOT EXISTS git_cochange (
  file_a TEXT NOT NULL, file_b TEXT NOT NULL, co_commits INTEGER NOT NULL DEFAULT 0,
  commits_a INTEGER NOT NULL DEFAULT 0, commits_b INTEGER NOT NULL DEFAULT 0,
  prob_a_given_b REAL NOT NULL DEFAULT 0, prob_b_given_a REAL NOT NULL DEFAULT 0,
  jaccard REAL NOT NULL DEFAULT 0, has_static_edge INTEGER NOT NULL DEFAULT 0,
  recent_subjects_json TEXT NOT NULL DEFAULT '[]', PRIMARY KEY (file_a, file_b)
);
CREATE TABLE IF NOT EXISTS provenance_chain (
  chain_id TEXT PRIMARY KEY, root_session_id TEXT NOT NULL, finding_id TEXT NOT NULL,
  target_path TEXT NOT NULL, ${colsDdl(PROVENANCE_COLUMNS)}
);
CREATE INDEX IF NOT EXISTS idx_provenance_chain_session ON provenance_chain(root_session_id);
CREATE INDEX IF NOT EXISTS idx_provenance_chain_target ON provenance_chain(root_session_id, target_path);
CREATE TABLE IF NOT EXISTS file_read_ledger (
  session_id TEXT NOT NULL, path TEXT NOT NULL, ${colsDdl(FILE_READ_COLUMNS)}, PRIMARY KEY (session_id, path)
);
CREATE INDEX IF NOT EXISTS idx_file_read_ledger_session ON file_read_ledger(session_id, read_seq);
CREATE TABLE IF NOT EXISTS skill_load_ledger (
  session_id TEXT NOT NULL, skill_name TEXT NOT NULL, ${colsDdl(SKILL_LOAD_COLUMNS)}, PRIMARY KEY (session_id, skill_name)
);
CREATE INDEX IF NOT EXISTS idx_skill_load_ledger_session ON skill_load_ledger(session_id, load_seq);
CREATE TABLE IF NOT EXISTS compaction_continuation_ledger (
  session_id TEXT NOT NULL, compaction_seq INTEGER NOT NULL, ${colsDdl(COMPACTION_LEDGER_COLUMNS)},
  PRIMARY KEY (session_id, compaction_seq)
);
`

const initializedContinuityDbs = new WeakSet<Database>()

export const hasContinuityTable = (db: Database, tableName: string): boolean => {
  try { return Boolean(db.query("SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view') AND name = ? LIMIT 1").get(tableName)) }
  catch { return false }
}

export const isReadOnlySqliteError = (error: unknown): boolean =>
  /readonly|read-only|SQLITE_READONLY/i.test(error instanceof Error ? error.message : String(error ?? ""))

export const safeReadAll = <T>(db: Database, sql: string, ...params: (string | number | null)[]): T[] => {
  try { return db.query(sql).all(...params) as T[] } catch { return [] }
}

export const safeReadGet = <T>(db: Database, sql: string, ...params: (string | number | null)[]): T | null => {
  try { return (db.query(sql).get(...params) as T | null) ?? null } catch { return null }
}

function ensureColumnsExist(db: Database, table: string, specs: readonly ColumnSpec[]): void {
  const existing = new Set((db.query(`PRAGMA table_info(${table})`).all() as ColumnInfoRow[]).map((c) => c.name))
  for (const [name, ddl] of specs) if (!existing.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${ddl}`)
}

const needsNotNullDefaultMigration = (db: Database, table: string, colName: string): boolean => {
  const col = (db.query(`PRAGMA table_info(${table})`).all() as ColumnInfoRow[]).find((c) => c.name === colName)
  return Boolean(col && col.notnull === 1 && col.dflt_value === null)
}

export function ensureContinuitySchema(db: Database): void {
  if (initializedContinuityDbs.has(db) && hasContinuityTable(db, "provenance_chain")) return

  for (const [table, requiredCol] of [
    ["provenance_chain", "target_path"], ["compaction_continuation_ledger", "packet_markdown"],
    ["session_semantic_digest", "headline"], ["intent_pivot", "seq"],
    ["code_file", "loc"], ["code_symbol", "qualified_name"], ["git_cochange", "co_commits"],
  ] as const) {
    const cols = new Set((db.query(`PRAGMA table_info(${table})`).all() as ColumnInfoRow[]).map((c) => c.name))
    if (cols.size > 0 && !cols.has(requiredCol)) db.exec(`DROP TABLE IF EXISTS ${table};`)
  }

  if (needsNotNullDefaultMigration(db, "delegation_turn", "start_seq")) {
    const dtCount = (db.query("SELECT COUNT(*) as c FROM delegation_turn").get() as { c: number }).c
    if (dtCount === 0) db.exec("DROP TABLE IF EXISTS delegation_turn;")
  }

  db.exec(CONTINUITY_BASE_DDL)

  if (needsNotNullDefaultMigration(db, "file_read_ledger", "normalized_path")) {
    ensureColumnsExist(db, "file_read_ledger", [["total_lines", "INTEGER"], ["is_truncated", "INTEGER NOT NULL DEFAULT 0"]])
    const cols = `session_id, path, ${FILE_READ_COLUMNS.map(([n]) => n).join(", ")}`
    db.exec(`
      CREATE TABLE file_read_ledger_migrated (session_id TEXT NOT NULL, path TEXT NOT NULL, ${colsDdl(FILE_READ_COLUMNS)}, PRIMARY KEY (session_id, path));
      INSERT INTO file_read_ledger_migrated (${cols})
      SELECT session_id, path, COALESCE(normalized_path, path), COALESCE(call_id, ''), COALESCE(message_id, ''),
        COALESCE(seq, 0), COALESCE(read_seq, 0), COALESCE(line_range, 'L1-L120'), start_line, end_line, total_lines,
        COALESCE(is_truncated, 0), COALESCE(chars, 0), COALESCE(char_len, 0), COALESCE(blob_sha, ''),
        COALESCE(blob_sha256, ''), COALESCE(read_blob_sha, ''), COALESCE(disk_blob_sha, ''), COALESCE(summary, ''),
        COALESCE(staleness_status, 'FRESH — DO NOT REREAD'), COALESCE(t, 0), COALESCE(CAST(updated_at AS TEXT), '')
      FROM file_read_ledger;
      DROP TABLE file_read_ledger;
      ALTER TABLE file_read_ledger_migrated RENAME TO file_read_ledger;
      CREATE INDEX IF NOT EXISTS idx_file_read_ledger_session ON file_read_ledger(session_id, read_seq);
    `)
  } else {
    ensureColumnsExist(db, "file_read_ledger", FILE_READ_COLUMNS)
  }

  if (needsNotNullDefaultMigration(db, "skill_load_ledger", "call_id")) {
    const cols = `session_id, skill_name, ${SKILL_LOAD_COLUMNS.map(([n]) => n).join(", ")}`
    db.exec(`
      CREATE TABLE skill_load_ledger_migrated (session_id TEXT NOT NULL, skill_name TEXT NOT NULL, ${colsDdl(SKILL_LOAD_COLUMNS)}, PRIMARY KEY (session_id, skill_name));
      INSERT INTO skill_load_ledger_migrated (${cols})
      SELECT session_id, skill_name, COALESCE(call_id, ''), COALESCE(message_id, ''), COALESCE(seq, 0),
        COALESCE(loaded_seq, 0), COALESCE(load_seq, 0), COALESCE(chars, 0), COALESCE(char_len, 0),
        COALESCE(blob_sha, ''), COALESCE(blob_sha256, ''), COALESCE(skill_blob_sha, ''), COALESCE(blob_ref, ''),
        COALESCE(summary, ''), COALESCE(status, 'ACTIVE — DO NOT RE-INVOKE'), COALESCE(t, 0)
      FROM skill_load_ledger;
      DROP TABLE skill_load_ledger;
      ALTER TABLE skill_load_ledger_migrated RENAME TO skill_load_ledger;
      CREATE INDEX IF NOT EXISTS idx_skill_load_ledger_session ON skill_load_ledger(session_id, load_seq);
    `)
  } else {
    ensureColumnsExist(db, "skill_load_ledger", SKILL_LOAD_COLUMNS)
  }

  ensureColumnsExist(db, "provenance_chain", PROVENANCE_COLUMNS)
  ensureColumnsExist(db, "compaction_continuation_ledger", COMPACTION_LEDGER_COLUMNS)

  const symbolCols = new Set((db.query("PRAGMA table_info(code_symbol)").all() as ColumnInfoRow[]).map((c) => c.name))
  if (symbolCols.size > 0) {
    if (!symbolCols.has("qualified_name")) {
      db.exec("ALTER TABLE code_symbol ADD COLUMN qualified_name TEXT NOT NULL DEFAULT ''")
      db.exec("UPDATE code_symbol SET qualified_name = CASE WHEN parent_symbol IS NOT NULL AND parent_symbol != '' THEN parent_symbol || '.' || name ELSE name END WHERE qualified_name = ''")
    }
    if (!symbolCols.has("blob_sha")) db.exec("ALTER TABLE code_symbol ADD COLUMN blob_sha TEXT NOT NULL DEFAULT ''")
  }

  try {
    db.exec(`
      DELETE FROM provenance_chain WHERE target_path IN ('session', '(unknown)', '');
      UPDATE file_read_ledger SET line_range = 'L1-L' || COALESCE(NULLIF(end_line, 0), NULLIF(total_lines, 0), 1)
      WHERE line_range IN ('all', '#all');
    `)
  } catch {
    // Ignore cleanup errors on partial schemas.
  }

  initializedContinuityDbs.add(db)
}

export function shortBlobRef(shaOrRef: string | null | undefined): string {
  if (!shaOrRef) return "blob:unknown"
  const raw = shaOrRef.startsWith("blob:") ? shaOrRef.slice(5) : shaOrRef
  return `blob:${raw.slice(0, 12)}`
}

export const stripBlobPrefix = (shaOrRef: string | null | undefined): string =>
  !shaOrRef ? "" : shaOrRef.startsWith("blob:") ? shaOrRef.slice(5) : shaOrRef

export const toHashMap = (input?: ReadonlyMap<string, string> | Record<string, string>): ReadonlyMap<string, string> =>
  !input ? new Map() : input instanceof Map ? input : new Map(Object.entries(input as Record<string, string>))

export function hashesMatch(expectedSha: string, diskSha: string): boolean {
  const a = stripBlobPrefix(expectedSha)
  const b = stripBlobPrefix(diskSha)
  if (!a || !b) return a === b
  if (a === b) return true
  return Math.min(a.length, b.length) >= 12 && (a.startsWith(b) || b.startsWith(a))
}

export const isSliceStatus = (status: string): boolean => status.startsWith("SLICE ") && status.endsWith("— FRESH SLICE")
export const isFreshOrSliceStatus = (status: string): boolean => status === "FRESH — DO NOT REREAD" || isSliceStatus(status)

export function formatProvenanceStatusLabel(status: ProvenanceStalenessStatus | string): string {
  if (status === "VERIFIED_FRESH" || status === "verified_fresh" || status === "verified_pass") return "VERIFIED_FRESH (FRESH — DO NOT REREAD)"
  if (status === "SLICE_FRESH") return "SLICE_FRESH (FRESH SLICE — DO NOT REREAD SLICE)"
  if (status === "FRESH — DO NOT REREAD" || isSliceStatus(status)) return status
  if (status === "verified_stale_by_later_touch" || status === "STALE_BY_LATER_TOUCH") {
    return "STALE (modified since read/review — re-verify slice) [verified_stale_by_later_touch]"
  }
  return "STALE (modified since read/review — re-verify slice)"
}

export function formatVerificationGateLabel(verificationState: string | null | undefined, stalePaths?: readonly string[]): string {
  const state = (verificationState ?? "unverified").trim() || "unverified"
  if (state === "verified_stale_by_later_touch" || state === "STALE_BY_LATER_TOUCH") {
    const suffix = stalePaths && stalePaths.length > 0
      ? `${stalePaths.length} file(s) modified since last test pass: ${stalePaths.slice(0, 3).join(", ")}`
      : "tracked files modified since last test pass"
    return `verified_stale_by_later_touch — NEEDS RE-VERIFY (${suffix})`
  }
  if (state === "verified_passed" || state === "verified_pass") return "verified_passed — PASS (all verified files fresh on disk)"
  if (state === "verified_failed_or_blocked" || state === "verified_fail") return `${state} — FAILED / BLOCKED`
  if (state === "completed_report_only") return "completed_report_only — UNVERIFIED (edits recorded without test receipt)"
  return `${state} — UNVERIFIED (no test/typecheck receipt recorded yet)`
}

export function sanitizeLineRange(rawLineRange: string | null | undefined, totalLines?: number | null, endLine?: number | null): string {
  const stripped = (rawLineRange ?? "").trim().replace(/^#+/, "")
  if (stripped === "" || stripped.toLowerCase() === "all") {
    if (typeof totalLines === "number" && totalLines > 0) return `L1-L${totalLines}`
    if (typeof endLine === "number" && endLine > 0 && endLine < 1_000_000) return `L1-L${endLine}`
    return "L1-L1"
  }
  return stripped
}

function resolveCandidateToRoot(db: Database, candidateId: string): { readonly rootId: string; readonly childId: string | null } {
  if (!hasContinuityTable(db, "session")) return { rootId: candidateId, childId: null }
  const row = safeReadGet<{ id: string; root_id: string | null; depth: number }>(db, "SELECT id, root_id, depth FROM session WHERE id = ? LIMIT 1", candidateId)
  return row && row.depth > 0 && row.root_id && row.root_id !== candidateId
    ? { rootId: row.root_id, childId: candidateId }
    : { rootId: candidateId, childId: null }
}

export function resolveDefaultSessionId(
  db: Database,
  explicitSessionIdOrOptions?: string | null | ResolveDefaultSessionOptions,
  hookContext?: SubstrateHookContext & { readonly preserveChildSession?: boolean },
): ResolvedSessionId {
  let explicitSessionId: string | null | undefined
  let effectiveHookCtx: SubstrateHookContext | undefined = hookContext
  let preserveChildOpt: boolean | undefined = hookContext?.preserveChildSession

  if (typeof explicitSessionIdOrOptions === "string" || explicitSessionIdOrOptions === null) {
    explicitSessionId = explicitSessionIdOrOptions
  } else if (explicitSessionIdOrOptions && typeof explicitSessionIdOrOptions === "object") {
    explicitSessionId = explicitSessionIdOrOptions.sessionID ?? explicitSessionIdOrOptions.sessionId
    effectiveHookCtx = explicitSessionIdOrOptions.hookContext ?? hookContext
    preserveChildOpt = explicitSessionIdOrOptions.preserveChildSession ?? preserveChildOpt
  }

  if (typeof explicitSessionId === "string" && explicitSessionId.trim().length > 0) {
    const { rootId, childId } = resolveCandidateToRoot(db, explicitSessionId.trim())
    const targetId = (preserveChildOpt ?? true) && childId ? childId : rootId
    return { sessionId: targetId, sessionID: targetId, rootSessionId: rootId, rootSessionID: rootId, resolvedChildSessionID: childId, source: "explicit_input" }
  }

  const rawHookId = effectiveHookCtx?.sessionID ?? effectiveHookCtx?.sessionId
  if (typeof rawHookId === "string" && rawHookId.trim().length > 0) {
    const { rootId, childId } = resolveCandidateToRoot(db, rawHookId.trim())
    const targetId = (preserveChildOpt ?? false) && childId ? childId : rootId
    return { sessionId: targetId, sessionID: targetId, rootSessionId: rootId, rootSessionID: rootId, resolvedChildSessionID: childId, source: "hook_context" }
  }

  const latestId =
    (hasContinuityTable(db, "session") ? safeReadGet<{ id: string }>(db, "SELECT id FROM session WHERE depth = 0 ORDER BY COALESCE(t_updated, t_created, 0) DESC, id DESC LIMIT 1")?.id : undefined) ??
    (hasContinuityTable(db, "session_semantic_digest") ? safeReadGet<{ session_id: string }>(db, "SELECT session_id FROM session_semantic_digest LIMIT 1")?.session_id : undefined) ??
    (hasContinuityTable(db, "compaction") ? safeReadGet<{ session_id: string }>(db, "SELECT session_id FROM compaction ORDER BY rowid DESC LIMIT 1")?.session_id : undefined) ??
    (hasContinuityTable(db, "provenance_chain") ? safeReadGet<{ root_session_id: string }>(db, "SELECT root_session_id FROM provenance_chain LIMIT 1")?.root_session_id : undefined) ??
    (hasContinuityTable(db, "file_read_ledger") ? safeReadGet<{ session_id: string }>(db, "SELECT session_id FROM file_read_ledger LIMIT 1")?.session_id : undefined) ??
    "ses_default"

  return { sessionId: latestId, sessionID: latestId, rootSessionId: latestId, rootSessionID: latestId, resolvedChildSessionID: null, source: "sqlite_latest_root" }
}

export function isLikelySessionId(db: Database, candidate: string): boolean {
  if (candidate.startsWith("ses_")) return true
  if (candidate.includes("/") || candidate.includes("\\") || candidate.startsWith(".")) return false
  if (existsSync(candidate)) {
    try { if (statSync(candidate).isDirectory()) return false } catch {}
  }
  return Boolean(
    (hasContinuityTable(db, "session") && safeReadGet(db, "SELECT 1 FROM session WHERE id = ? LIMIT 1", candidate)) ||
    (hasContinuityTable(db, "file_read_ledger") && safeReadGet(db, "SELECT 1 FROM file_read_ledger WHERE session_id = ? LIMIT 1", candidate)) ||
    (hasContinuityTable(db, "provenance_chain") && safeReadGet(db, "SELECT 1 FROM provenance_chain WHERE root_session_id = ? LIMIT 1", candidate)),
  )
}

export const queryCompactionRow = (db: Database, sessionId: string, requestedSeq?: number): CompactionSummaryRow | null =>
  !hasContinuityTable(db, "compaction") ? null : requestedSeq !== undefined
    ? safeReadGet<CompactionSummaryRow>(db, "SELECT session_id, seq, reason, status, summary_ref, tok_input FROM compaction WHERE session_id = ? AND seq = ? LIMIT 1", sessionId, requestedSeq)
    : safeReadGet<CompactionSummaryRow>(db, "SELECT session_id, seq, reason, status, summary_ref, tok_input FROM compaction WHERE session_id = ? ORDER BY seq DESC LIMIT 1", sessionId)

export const querySessionDigest = (db: Database, sessionId: string): SessionDigestSummaryRow | null =>
  hasContinuityTable(db, "session_semantic_digest")
    ? safeReadGet<SessionDigestSummaryRow>(db, "SELECT headline, verification_state, touched_files_json FROM session_semantic_digest WHERE session_id = ? LIMIT 1", sessionId)
    : null

const clampSqlLimit = (limit: number, fallback: number, max = 10_000): number =>
  Number.isFinite(limit) ? Math.min(max, Math.max(1, Math.floor(limit))) : fallback

export const queryIntentPivots = (db: Database, sessionId: string, limit?: number): readonly IntentPivotSummaryRow[] =>
  !hasContinuityTable(db, "intent_pivot")
    ? []
    : limit === undefined
      ? safeReadAll<IntentPivotSummaryRow>(db, "SELECT seq, message_id, pivot_kind, prompt_excerpt, blob_ref, t FROM intent_pivot WHERE session_id = ? ORDER BY seq ASC", sessionId)
      : safeReadAll<IntentPivotSummaryRow>(db, "SELECT seq, message_id, pivot_kind, prompt_excerpt, blob_ref, t FROM intent_pivot WHERE session_id = ? ORDER BY seq ASC LIMIT ?", sessionId, clampSqlLimit(limit, 50))

export const querySkillLoadLedger = (db: Database, sessionId: string): readonly SkillLoadLedgerRow[] =>
  hasContinuityTable(db, "skill_load_ledger")
    ? safeReadAll<SkillLoadLedgerRow>(db, "SELECT session_id, skill_name, blob_sha, blob_ref, load_seq, status FROM skill_load_ledger WHERE session_id = ? ORDER BY load_seq ASC", sessionId)
    : []

export const queryFileReadLedger = (db: Database, sessionId: string): readonly FileReadLedgerRow[] =>
  hasContinuityTable(db, "file_read_ledger")
    ? safeReadAll<FileReadLedgerRow>(db, "SELECT session_id, path, normalized_path, line_range, start_line, end_line, total_lines, is_truncated, blob_sha, blob_sha256, read_blob_sha, read_seq, disk_blob_sha, staleness_status FROM file_read_ledger WHERE session_id = ? ORDER BY read_seq ASC, path ASC", sessionId)
    : []

export const queryDelegationTurns = (db: Database, sessionId: string): readonly DelegationTurnSummaryRow[] =>
  hasContinuityTable(db, "delegation_turn")
    ? safeReadAll<DelegationTurnSummaryRow>(db, "SELECT call_id, turn_index, child_session_id, mode, harness, agent, reported_outcome, verified_outcome, tool_error_count, blocker_summary FROM delegation_turn WHERE parent_session_id = ? ORDER BY start_seq ASC, turn_index ASC", sessionId)
    : []

export function queryRawProvenanceChains(db: Database, sessionId: string): readonly ProvenanceChainRow[] {
  if (!hasContinuityTable(db, "provenance_chain")) return []
  const byBoth = safeReadAll<ProvenanceChainRow>(db, "SELECT rowid, * FROM provenance_chain WHERE root_session_id = ? OR session_id = ? ORDER BY chain_id ASC", sessionId, sessionId)
  return byBoth.length > 0 ? byBoth : safeReadAll<ProvenanceChainRow>(db, "SELECT rowid, * FROM provenance_chain WHERE root_session_id = ? ORDER BY chain_id ASC", sessionId)
}

export const queryTopCodeFiles = (db: Database, limit = 4): readonly TopCodeFileRow[] =>
  hasContinuityTable(db, "code_file")
    ? safeReadAll<TopCodeFileRow>(db, "SELECT path, pagerank, loc, skeleton_tokens FROM code_file ORDER BY pagerank DESC LIMIT ?", clampSqlLimit(limit, 4))
    : []

export const queryExportedTopSymbol = (db: Database, filePath: string): readonly TopCodeSymbolRow[] =>
  hasContinuityTable(db, "code_symbol")
    ? safeReadAll<TopCodeSymbolRow>(db, "SELECT name, start_line, end_line FROM code_symbol WHERE path = ? AND depth = 1 AND exported = 1 ORDER BY start_line ASC LIMIT 1", filePath)
    : []

export const queryCochangeAlerts = (db: Database, limit = 3): readonly CochangeAlertRow[] =>
  hasContinuityTable(db, "git_cochange")
    ? safeReadAll<CochangeAlertRow>(db, "SELECT file_a, file_b, co_commits, prob_a_given_b, prob_b_given_a, has_static_edge FROM git_cochange WHERE (prob_a_given_b >= 0.40 OR prob_b_given_a >= 0.40) ORDER BY has_static_edge ASC, co_commits DESC, MAX(prob_a_given_b, prob_b_given_a) DESC LIMIT ?", clampSqlLimit(limit, 3))
    : []

export const queryCompactionOverview = (db: Database): readonly CompactionOverviewRow[] =>
  !hasContinuityTable(db, "compaction") ? [] : hasContinuityTable(db, "session_semantic_digest")
    ? safeReadAll<CompactionOverviewRow>(db, "SELECT c.session_id, c.seq, COALESCE(c.reason, 'auto') AS reason, COALESCE(c.tok_input, 0) AS tok_input, d.headline, d.verification_state FROM compaction c LEFT JOIN session_semantic_digest d ON d.session_id = c.session_id ORDER BY c.session_id, c.seq")
    : safeReadAll<CompactionOverviewRow>(db, "SELECT session_id, seq, COALESCE(reason, 'auto') AS reason, COALESCE(tok_input, 0) AS tok_input, NULL AS headline, NULL AS verification_state FROM compaction ORDER BY session_id, seq")
