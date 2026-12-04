import { mkdirSync } from "node:fs"
import path from "node:path"
import { Database } from "bun:sqlite"

export const DEFAULT_BUSY_TIMEOUT_MS = 5000

export const EPIC_E2_TABLES = [
  "command_receipt",
  "effect_outbox",
  "code_call_edge",
  "test_impact_edge",
  "code_fingerprint",
  "governance_doc",
  "governance_edge",
  "kb_error_pattern",
  "trajectory_session",
  "trajectory_turn",
  "trajectory_item",
  "trajectory_edit_attribution",
  "verification_receipt",
  "provenance_edge",
  "embedding_vector",
] as const

export type EpicE2TableName = (typeof EPIC_E2_TABLES)[number]

export interface WalPragmaStatus {
  readonly journalMode: string
  readonly synchronousMode: number
  readonly busyTimeoutMs: number
}

export interface OpenDatabaseOptions {
  readonly busyTimeoutMs?: number
}

const ARCHIVE_E1_DDL = `
CREATE TABLE IF NOT EXISTS session (
  id TEXT PRIMARY KEY, root_id TEXT NOT NULL DEFAULT '', project_id TEXT NOT NULL DEFAULT '',
  parent_id TEXT, depth INTEGER NOT NULL DEFAULT 0,
  lane_kind TEXT NOT NULL DEFAULT 'root', lane_path TEXT NOT NULL DEFAULT '',
  title TEXT, agent TEXT, provider TEXT, model_id TEXT, variant TEXT,
  harness TEXT DEFAULT 'opencode', outcome TEXT, cost REAL DEFAULT 0,
  tok_in INTEGER DEFAULT 0, tok_out INTEGER DEFAULT 0, tok_reason INTEGER DEFAULT 0,
  tok_cache_r INTEGER DEFAULT 0, tok_cache_w INTEGER DEFAULT 0,
  files_changed INTEGER, additions INTEGER, deletions INTEGER,
  t_created INTEGER DEFAULT 0, t_updated INTEGER DEFAULT 0,
  t_idle INTEGER, t_compacting INTEGER, t_archived INTEGER,
  resume_attempts INTEGER DEFAULT 0, message_count INTEGER DEFAULT 0, transcript_path TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS delegation (
  call_id TEXT NOT NULL, root_id TEXT NOT NULL DEFAULT '', parent_session TEXT NOT NULL,
  parent_message_id TEXT, child_session TEXT, tool TEXT, agent TEXT, harness TEXT,
  mode TEXT, background INTEGER, description TEXT, prompt_ref TEXT, status TEXT,
  t_created INTEGER, t_completed INTEGER,
  PRIMARY KEY (parent_session, call_id)
);
CREATE TABLE IF NOT EXISTS message (
  session_id TEXT NOT NULL, seq INTEGER NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL,
  t INTEGER, agent TEXT, model_id TEXT, tok_in INTEGER, tok_out INTEGER,
  PRIMARY KEY (session_id, seq)
);
CREATE TABLE IF NOT EXISTS tool_call (
  call_id TEXT NOT NULL, session_id TEXT NOT NULL, seq INTEGER, name TEXT,
  status TEXT, duration_ms INTEGER, truncated INTEGER, output_path TEXT,
  PRIMARY KEY (session_id, call_id)
);
CREATE TABLE IF NOT EXISTS compaction (
  session_id TEXT NOT NULL, seq INTEGER NOT NULL, reason TEXT, status TEXT,
  summary_ref TEXT, tok_input INTEGER,
  PRIMARY KEY (session_id, seq)
);
CREATE TABLE IF NOT EXISTS instruction (
  session_id TEXT NOT NULL, seq INTEGER NOT NULL, path TEXT NOT NULL, blob_sha TEXT,
  PRIMARY KEY (session_id, seq, path)
);
CREATE TABLE IF NOT EXISTS kv_binding (
  child_session_id TEXT PRIMARY KEY, raw_key TEXT NOT NULL, scope TEXT, driver_kind TEXT,
  harness TEXT, foreign_session_id TEXT, parent_session_id TEXT, call_id TEXT, title TEXT,
  cwd TEXT, agent TEXT, model TEXT, effort TEXT, mode TEXT, background INTEGER,
  requested_model TEXT, confirmed_model TEXT, confirmed_effort TEXT, turn INTEGER, phase TEXT,
  foreign_ack_turn INTEGER, foreign_ack_stop_reason TEXT,
  serving_witness_model TEXT, serving_witness_at TEXT, consumed_inputs_json TEXT,
  created_at INTEGER, updated_at INTEGER, source_origin TEXT DEFAULT 'host_db'
);
CREATE TABLE IF NOT EXISTS kv_foreign_index (
  harness TEXT NOT NULL, foreign_session_id TEXT NOT NULL,
  child_session_id TEXT NOT NULL, raw_key TEXT NOT NULL,
  PRIMARY KEY (harness, foreign_session_id)
);
CREATE TABLE IF NOT EXISTS kv_context_prune (
  session_id TEXT PRIMARY KEY, raw_key TEXT NOT NULL, scope TEXT, mode TEXT,
  anchor_message_id TEXT, recorded_at TEXT, updated_at INTEGER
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
  source_origin TEXT NOT NULL DEFAULT 'host_db',
  PRIMARY KEY (parent_session_id, call_id, turn_index)
);
CREATE TABLE IF NOT EXISTS file_read_ledger (
  session_id TEXT NOT NULL, path TEXT NOT NULL, normalized_path TEXT NOT NULL DEFAULT '',
  call_id TEXT NOT NULL DEFAULT '', message_id TEXT NOT NULL DEFAULT '',
  seq INTEGER NOT NULL DEFAULT 0, read_seq INTEGER NOT NULL DEFAULT 0,
  line_range TEXT NOT NULL DEFAULT 'L1-L120', start_line INTEGER, end_line INTEGER, total_lines INTEGER,
  is_truncated INTEGER NOT NULL DEFAULT 0, chars INTEGER NOT NULL DEFAULT 0, char_len INTEGER NOT NULL DEFAULT 0,
  blob_sha TEXT NOT NULL DEFAULT '', blob_sha256 TEXT NOT NULL DEFAULT '', slice_sha TEXT,
  read_blob_sha TEXT NOT NULL DEFAULT '', disk_blob_sha TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '', staleness_status TEXT NOT NULL DEFAULT 'FRESH — DO NOT REREAD',
  t INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (session_id, path)
);
CREATE INDEX IF NOT EXISTS idx_file_read_ledger_session ON file_read_ledger(session_id, read_seq);
CREATE TABLE IF NOT EXISTS skill_load_ledger (
  session_id TEXT NOT NULL, skill_name TEXT NOT NULL, call_id TEXT NOT NULL DEFAULT '',
  message_id TEXT NOT NULL DEFAULT '', seq INTEGER NOT NULL DEFAULT 0,
  loaded_seq INTEGER NOT NULL DEFAULT 0, load_seq INTEGER NOT NULL DEFAULT 0,
  chars INTEGER NOT NULL DEFAULT 0, char_len INTEGER NOT NULL DEFAULT 0,
  blob_sha TEXT NOT NULL DEFAULT '', blob_sha256 TEXT NOT NULL DEFAULT '',
  skill_blob_sha TEXT NOT NULL DEFAULT '', blob_ref TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'ACTIVE — DO NOT RE-INVOKE',
  t INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (session_id, skill_name)
);
CREATE INDEX IF NOT EXISTS idx_skill_load_ledger_session ON skill_load_ledger(session_id, load_seq);
CREATE TABLE IF NOT EXISTS file_touch (
  session_id TEXT NOT NULL, seq INTEGER NOT NULL, call_id TEXT NOT NULL,
  tool TEXT NOT NULL, op TEXT NOT NULL, path TEXT NOT NULL, normalized_path TEXT NOT NULL,
  detail TEXT, t INTEGER NOT NULL,
  PRIMARY KEY (session_id, seq, call_id, path, op)
);
CREATE TABLE IF NOT EXISTS snapshot_artifact (
  session_id TEXT NOT NULL, message_id TEXT NOT NULL, seq INTEGER NOT NULL, path TEXT NOT NULL,
  start_tree_sha TEXT NOT NULL, end_tree_sha TEXT NOT NULL,
  start_blob_sha TEXT, end_blob_sha TEXT, start_git_blob_sha TEXT, end_git_blob_sha TEXT,
  start_byte_len INTEGER, end_byte_len INTEGER, byte_len INTEGER NOT NULL,
  source_origin TEXT NOT NULL DEFAULT 'host_db',
  PRIMARY KEY (session_id, message_id, path)
);
CREATE TABLE IF NOT EXISTS spill_artifact (
  session_id TEXT NOT NULL, call_id TEXT NOT NULL, message_id TEXT NOT NULL, seq INTEGER NOT NULL,
  tool_name TEXT NOT NULL, spill_kind TEXT NOT NULL, spill_source TEXT NOT NULL,
  inline_byte_len INTEGER NOT NULL, full_byte_len INTEGER NOT NULL,
  blob_sha TEXT NOT NULL, source_origin TEXT NOT NULL DEFAULT 'host_db',
  PRIMARY KEY (session_id, call_id)
);
CREATE TABLE IF NOT EXISTS sync_watermark (
  session_id TEXT PRIMARY KEY, root_id TEXT NOT NULL, last_time_updated INTEGER NOT NULL,
  last_max_seq INTEGER NOT NULL, last_message_id TEXT NOT NULL,
  last_kv_updated INTEGER NOT NULL DEFAULT 0, synced_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sync_watermark_root ON sync_watermark(root_id);
CREATE TABLE IF NOT EXISTS sync_root_meta (
  root_id TEXT PRIMARY KEY, file_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS provenance_chain (
  chain_id TEXT PRIMARY KEY, root_session_id TEXT NOT NULL DEFAULT '', session_id TEXT NOT NULL DEFAULT '',
  finding_id TEXT NOT NULL DEFAULT '', finding_seq INTEGER NOT NULL DEFAULT 0,
  finding_session_id TEXT NOT NULL DEFAULT '', finding_summary TEXT NOT NULL DEFAULT '',
  child_session_id TEXT, intent_seq INTEGER NOT NULL DEFAULT 0,
  intent_message_id TEXT NOT NULL DEFAULT '', intent_summary TEXT NOT NULL DEFAULT '',
  decision_seq INTEGER, decision_pivot_seq INTEGER, decision_summary TEXT,
  target_path TEXT NOT NULL DEFAULT '', touched_files_json TEXT NOT NULL DEFAULT '[]',
  read_or_review_blob_sha TEXT NOT NULL DEFAULT '', repair_seq INTEGER,
  repair_session_id TEXT, repair_blob_sha TEXT, receipt_command TEXT, verification_command TEXT,
  receipt_exit_code INTEGER, verification_exit_code INTEGER, verification_seq INTEGER,
  receipt_blob_sha TEXT, verification_blob_ref TEXT, head_sha TEXT, worktree_tree_sha TEXT,
  disk_blob_sha TEXT NOT NULL DEFAULT '', staleness_status TEXT NOT NULL DEFAULT 'VERIFIED_FRESH',
  outcome TEXT NOT NULL DEFAULT 'VERIFIED_PASS',
  created_at INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_provenance_chain_session ON provenance_chain(root_session_id);
CREATE INDEX IF NOT EXISTS idx_provenance_chain_target ON provenance_chain(root_session_id, target_path);
CREATE TABLE IF NOT EXISTS compaction_continuation_ledger (
  session_id TEXT NOT NULL, compaction_seq INTEGER NOT NULL,
  compaction_reason TEXT NOT NULL DEFAULT 'auto', reason TEXT NOT NULL DEFAULT 'auto',
  tok_input INTEGER NOT NULL DEFAULT 0, headline TEXT NOT NULL DEFAULT '',
  verification_gate_status TEXT NOT NULL DEFAULT 'in_progress_or_unverified',
  packet_markdown TEXT NOT NULL DEFAULT '', packet_chars INTEGER NOT NULL DEFAULT 0,
  packet_tokens INTEGER NOT NULL DEFAULT 0, summary_hash TEXT,
  fresh_files_count INTEGER NOT NULL DEFAULT 0, stale_files_count INTEGER NOT NULL DEFAULT 0,
  active_skills_count INTEGER NOT NULL DEFAULT 0, provenance_chains_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (session_id, compaction_seq)
);
CREATE TABLE IF NOT EXISTS session_semantic_digest (
  session_id TEXT PRIMARY KEY, root_id TEXT NOT NULL DEFAULT '', headline TEXT NOT NULL DEFAULT '',
  intent_pivots_json TEXT NOT NULL DEFAULT '[]', touched_files_json TEXT NOT NULL DEFAULT '[]',
  key_decisions_json TEXT NOT NULL DEFAULT '[]',
  verification_state TEXT NOT NULL DEFAULT 'in_progress_or_unverified'
);
CREATE INDEX IF NOT EXISTS idx_semantic_digest_root ON session_semantic_digest(root_id);
CREATE TABLE IF NOT EXISTS intent_pivot (
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL,
  message_id TEXT NOT NULL DEFAULT '', seq INTEGER NOT NULL DEFAULT 0, t TEXT NOT NULL DEFAULT '',
  prompt_excerpt TEXT NOT NULL DEFAULT '', blob_ref TEXT NOT NULL DEFAULT '',
  prompt_blob_ref TEXT, pivot_kind TEXT NOT NULL DEFAULT 'followup'
);
CREATE INDEX IF NOT EXISTS idx_intent_pivot_session_seq ON intent_pivot(session_id, seq);
CREATE INDEX IF NOT EXISTS idx_intent_pivot_blob_ref ON intent_pivot(blob_ref);
CREATE TABLE IF NOT EXISTS milestone (
  id TEXT, session_id TEXT NOT NULL, seq INTEGER NOT NULL DEFAULT 1,
  kind TEXT NOT NULL DEFAULT 'decision', summary TEXT, text TEXT, prompt_text TEXT,
  blob_ref TEXT, reported_outcome TEXT, verified_outcome TEXT, t INTEGER,
  PRIMARY KEY (session_id, seq, kind)
);
CREATE VIRTUAL TABLE IF NOT EXISTS substrate_fts USING fts5(
  session_id, kind, symbol_or_path, body, tokenize = 'porter unicode61'
);
CREATE TABLE IF NOT EXISTS code_file (
  path TEXT PRIMARY KEY, blob_sha TEXT NOT NULL DEFAULT '', loc INTEGER NOT NULL DEFAULT 0,
  raw_tokens INTEGER NOT NULL DEFAULT 0, skeleton_tokens INTEGER NOT NULL DEFAULT 0,
  skeleton_text TEXT NOT NULL DEFAULT '', pagerank REAL NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS code_symbol (
  path TEXT NOT NULL, name TEXT NOT NULL, qualified_name TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'function', depth INTEGER NOT NULL DEFAULT 1, parent_symbol TEXT,
  exported INTEGER NOT NULL DEFAULT 0, start_line INTEGER NOT NULL DEFAULT 1,
  end_line INTEGER NOT NULL DEFAULT 1, signature TEXT NOT NULL DEFAULT '',
  blob_sha TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (path, start_line, qualified_name)
);
CREATE INDEX IF NOT EXISTS idx_code_symbol_path_name ON code_symbol(path, name);
CREATE INDEX IF NOT EXISTS idx_code_symbol_path_qualified ON code_symbol(path, qualified_name);
CREATE INDEX IF NOT EXISTS idx_code_symbol_parent ON code_symbol(path, parent_symbol);
CREATE TABLE IF NOT EXISTS code_import_edge (
  from_path TEXT NOT NULL, to_path TEXT NOT NULL, specifier TEXT NOT NULL DEFAULT '',
  symbols_json TEXT NOT NULL DEFAULT '[]', specifiers_json TEXT NOT NULL DEFAULT '[]',
  is_type_only INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (from_path, to_path)
);
CREATE INDEX IF NOT EXISTS idx_code_import_edge_to ON code_import_edge(to_path);
CREATE TABLE IF NOT EXISTS git_cochange (
  file_a TEXT NOT NULL, file_b TEXT NOT NULL, co_commits INTEGER NOT NULL DEFAULT 0,
  commits_a INTEGER NOT NULL DEFAULT 0, commits_b INTEGER NOT NULL DEFAULT 0,
  prob_a_given_b REAL NOT NULL DEFAULT 0, prob_b_given_a REAL NOT NULL DEFAULT 0,
  jaccard REAL NOT NULL DEFAULT 0, has_static_edge INTEGER NOT NULL DEFAULT 0,
  recent_subjects_json TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (file_a, file_b)
);
CREATE INDEX IF NOT EXISTS idx_git_cochange_file_a ON git_cochange(file_a);
CREATE INDEX IF NOT EXISTS idx_git_cochange_file_b ON git_cochange(file_b);
CREATE INDEX IF NOT EXISTS idx_git_cochange_hidden ON git_cochange(has_static_edge, co_commits DESC);
CREATE TABLE IF NOT EXISTS git_cochange_file_stats (
  path TEXT PRIMARY KEY, commit_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS git_cochange_commit (
  hash TEXT PRIMARY KEY, subject TEXT NOT NULL DEFAULT '',
  files_json TEXT NOT NULL DEFAULT '[]', applied_at INTEGER NOT NULL DEFAULT 0
);
`

export const EPIC_E2_DDL = `
CREATE TABLE IF NOT EXISTS command_receipt (
  command_id TEXT PRIMARY KEY,
  command_kind TEXT NOT NULL,
  idempotency_key TEXT UNIQUE,
  status TEXT NOT NULL,
  applied_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS effect_outbox (
  effect_id TEXT PRIMARY KEY,
  effect_type TEXT NOT NULL,
  dedup_key TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempt_count INTEGER NOT NULL DEFAULT 0,
  lease_owner TEXT,
  lease_expires_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_outbox_pending_dedup
  ON effect_outbox(effect_type, dedup_key)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_outbox_ready ON effect_outbox(status, lease_expires_at, created_at);
CREATE TABLE IF NOT EXISTS code_call_edge (
  from_path TEXT NOT NULL, from_symbol TEXT NOT NULL, to_path TEXT NOT NULL, to_symbol TEXT NOT NULL,
  resolution TEXT NOT NULL, call_line INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (from_path, from_symbol, to_path, to_symbol, call_line)
);
CREATE INDEX IF NOT EXISTS idx_code_call_to ON code_call_edge(to_path, to_symbol);
CREATE TABLE IF NOT EXISTS test_impact_edge (
  source_path TEXT NOT NULL, source_symbol TEXT NOT NULL DEFAULT '*',
  test_path TEXT NOT NULL, edge_kind TEXT NOT NULL,
  weight REAL NOT NULL DEFAULT 1.0, last_verified_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (source_path, source_symbol, test_path, edge_kind)
);
CREATE INDEX IF NOT EXISTS idx_test_impact_source ON test_impact_edge(source_path, weight DESC);
CREATE TABLE IF NOT EXISTS code_fingerprint (
  path TEXT NOT NULL, qualified_name TEXT NOT NULL,
  start_line INTEGER NOT NULL, end_line INTEGER NOT NULL, loc INTEGER NOT NULL,
  norm_cst_sha256 TEXT NOT NULL, minhash_sig BLOB NOT NULL,
  exported INTEGER NOT NULL DEFAULT 0, in_degree INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (path, qualified_name)
);
CREATE INDEX IF NOT EXISTS idx_code_fp_sha ON code_fingerprint(norm_cst_sha256);
CREATE TABLE IF NOT EXISTS governance_doc (
  uri TEXT PRIMARY KEY, id TEXT NOT NULL, kind TEXT NOT NULL, rel_path TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL, status TEXT NOT NULL, phase TEXT, github_issue INTEGER,
  content_sha256 TEXT NOT NULL, frontmatter_json TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS governance_edge (
  src_uri TEXT NOT NULL, dst_uri TEXT NOT NULL, relation TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (src_uri, dst_uri, relation)
);
CREATE INDEX IF NOT EXISTS idx_gov_edge_dst ON governance_edge(dst_uri, relation);
CREATE TABLE IF NOT EXISTS kb_error_pattern (
  pattern_id TEXT PRIMARY KEY, error_class TEXT NOT NULL, tool_or_command TEXT NOT NULL,
  code_anchor TEXT NOT NULL, root_cause_summary TEXT NOT NULL,
  failing_receipt_uri TEXT NOT NULL, repair_commit_or_blob_uri TEXT NOT NULL,
  passing_receipt_uri TEXT NOT NULL, recurrence_count INTEGER NOT NULL DEFAULT 1,
  promoted_check_uri TEXT, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS trajectory_session (
  session_uri TEXT PRIMARY KEY, session_id TEXT NOT NULL UNIQUE,
  root_session_id TEXT NOT NULL, parent_session_id TEXT, depth INTEGER NOT NULL DEFAULT 0,
  harness TEXT NOT NULL, driver TEXT NOT NULL, native_session_ref TEXT, native_parent_ref TEXT,
  project_root TEXT NOT NULL, worktree_root TEXT NOT NULL, branch TEXT, model_ref TEXT,
  slice_slug TEXT, ticket_id TEXT, status TEXT NOT NULL, cost_usd REAL NOT NULL DEFAULT 0,
  tok_in INTEGER NOT NULL DEFAULT 0, tok_out INTEGER NOT NULL DEFAULT 0,
  tok_cache_read INTEGER NOT NULL DEFAULT 0, tok_cache_write INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_traj_session_root ON trajectory_session(root_session_id, depth);
CREATE INDEX IF NOT EXISTS idx_traj_session_native ON trajectory_session(harness, native_session_ref);
CREATE TABLE IF NOT EXISTS trajectory_turn (
  turn_uri TEXT PRIMARY KEY, session_id TEXT NOT NULL, turn_index INTEGER NOT NULL,
  native_turn_id TEXT, prompt_blob_sha TEXT, stop_reason TEXT,
  started_at INTEGER NOT NULL, ended_at INTEGER,
  UNIQUE (session_id, turn_index)
);
CREATE TABLE IF NOT EXISTS trajectory_item (
  item_uri TEXT PRIMARY KEY, session_id TEXT NOT NULL, turn_index INTEGER NOT NULL,
  ordinal INTEGER NOT NULL, item_kind TEXT NOT NULL, call_id TEXT, tool_name TEXT,
  status TEXT, target_path TEXT, summary TEXT NOT NULL DEFAULT '',
  payload_blob_sha TEXT, raw_source_ref TEXT NOT NULL, created_at INTEGER NOT NULL,
  UNIQUE (session_id, turn_index, ordinal)
);
CREATE INDEX IF NOT EXISTS idx_traj_item_path ON trajectory_item(target_path, created_at DESC);
CREATE TABLE IF NOT EXISTS trajectory_edit_attribution (
  attribution_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, turn_index INTEGER, call_id TEXT,
  rel_path TEXT NOT NULL, op TEXT NOT NULL, before_sha256 TEXT, after_sha256 TEXT,
  disk_sha256 TEXT, attribution_kind TEXT NOT NULL, proof_rule TEXT NOT NULL,
  commit_sha TEXT, hidden_checkpoint_ref TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_traj_attr_path ON trajectory_edit_attribution(rel_path, created_at DESC);
CREATE TABLE IF NOT EXISTS verification_receipt (
  receipt_uri TEXT PRIMARY KEY, session_id TEXT NOT NULL, turn_index INTEGER,
  command TEXT NOT NULL, cwd TEXT NOT NULL, exit_code INTEGER NOT NULL, outcome TEXT NOT NULL,
  git_head_sha TEXT NOT NULL, worktree_tree_sha TEXT NOT NULL,
  test_files_sha256_json TEXT NOT NULL, output_blob_sha TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0, executed_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS provenance_edge (
  src_uri TEXT NOT NULL, dst_uri TEXT NOT NULL, relation TEXT NOT NULL,
  session_id TEXT, created_at INTEGER NOT NULL,
  PRIMARY KEY (src_uri, dst_uri, relation)
);
CREATE INDEX IF NOT EXISTS idx_prov_dst ON provenance_edge(dst_uri, relation);
CREATE TABLE IF NOT EXISTS embedding_vector (
  uri TEXT NOT NULL, model_id TEXT NOT NULL, dims INTEGER NOT NULL,
  vec_blob BLOB NOT NULL, updated_at INTEGER NOT NULL,
  PRIMARY KEY (uri, model_id)
);
`

export const DDL = `${ARCHIVE_E1_DDL}\n${EPIC_E2_DDL}`
export const SCHEMA_DDL = DDL

const FILE_READ_LEDGER_MIGRATION_COLS: ReadonlyArray<readonly [string, string]> = [
  ["start_line", "INTEGER"],
  ["end_line", "INTEGER"],
  ["total_lines", "INTEGER"],
  ["is_truncated", "INTEGER DEFAULT 0"],
  ["slice_sha", "TEXT"],
]

const PROVENANCE_CHAIN_MIGRATION_COLS: ReadonlyArray<readonly [string, string]> = [
  ["session_id", "TEXT NOT NULL DEFAULT ''"],
  ["finding_seq", "INTEGER NOT NULL DEFAULT 0"],
  ["finding_session_id", "TEXT NOT NULL DEFAULT ''"],
  ["finding_summary", "TEXT NOT NULL DEFAULT ''"],
  ["child_session_id", "TEXT"],
  ["intent_seq", "INTEGER NOT NULL DEFAULT 0"],
  ["intent_message_id", "TEXT NOT NULL DEFAULT ''"],
  ["intent_summary", "TEXT NOT NULL DEFAULT ''"],
  ["decision_seq", "INTEGER"],
  ["decision_summary", "TEXT"],
  ["touched_files_json", "TEXT NOT NULL DEFAULT '[]'"],
  ["verification_seq", "INTEGER"],
  ["outcome", "TEXT NOT NULL DEFAULT 'VERIFIED_PASS'"],
  ["created_at", "INTEGER NOT NULL DEFAULT 0"],
  ["decision_pivot_seq", "INTEGER"],
  ["read_or_review_blob_sha", "TEXT NOT NULL DEFAULT ''"],
  ["repair_seq", "INTEGER"],
  ["repair_session_id", "TEXT"],
  ["repair_blob_sha", "TEXT"],
  ["receipt_command", "TEXT"],
  ["verification_command", "TEXT"],
  ["receipt_exit_code", "INTEGER"],
  ["verification_exit_code", "INTEGER"],
  ["receipt_blob_sha", "TEXT"],
  ["verification_blob_ref", "TEXT"],
  ["head_sha", "TEXT"],
  ["worktree_tree_sha", "TEXT"],
  ["disk_blob_sha", "TEXT NOT NULL DEFAULT ''"],
  ["staleness_status", "TEXT NOT NULL DEFAULT 'VERIFIED_FRESH'"],
  ["updated_at", "TEXT NOT NULL DEFAULT ''"],
]

function sanitizeBusyTimeout(busyTimeoutMs: number): number {
  if (!Number.isFinite(busyTimeoutMs) || busyTimeoutMs < 0) return DEFAULT_BUSY_TIMEOUT_MS
  return Math.floor(busyTimeoutMs)
}

function addMissingColumns(db: Database, table: string, cols: ReadonlyArray<readonly [string, string]>): void {
  const existing = new Set(
    (db.query(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name),
  )
  for (const [colName, colDef] of cols) {
    if (!existing.has(colName)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${colName} ${colDef}`)
    }
  }
}

export function ensureHoneycombSchema(db: Database): void {
  db.exec(DDL)
  addMissingColumns(db, "file_read_ledger", FILE_READ_LEDGER_MIGRATION_COLS)
  addMissingColumns(db, "provenance_chain", PROVENANCE_CHAIN_MIGRATION_COLS)

  // Re-sync pre-A3 watermarks whose file_read_ledger rows lack slice_sha.
  try {
    const legacyCount =
      (
        db
          .query(
            "SELECT COUNT(*) AS cnt FROM file_read_ledger WHERE slice_sha IS NULL OR slice_sha = '' OR read_blob_sha = blob_sha",
          )
          .get() as { cnt?: number } | null
      )?.cnt ?? 0
    if (legacyCount > 0) {
      db.exec(
        "DELETE FROM sync_watermark WHERE session_id IN (SELECT DISTINCT session_id FROM file_read_ledger WHERE slice_sha IS NULL OR slice_sha = '' OR read_blob_sha = blob_sha)",
      )
    }
  } catch {
    // Table may be freshly created without legacy rows.
  }
}

export function configureWalPragmas(
  db: Database,
  busyTimeoutMs = DEFAULT_BUSY_TIMEOUT_MS,
): WalPragmaStatus {
  const timeout = sanitizeBusyTimeout(busyTimeoutMs)
  db.exec(`PRAGMA busy_timeout = ${timeout};`)
  const jmRow = db.query("PRAGMA journal_mode = WAL;").get() as { journal_mode?: string } | null
  db.exec("PRAGMA synchronous = NORMAL;")
  const syncRow = db.query("PRAGMA synchronous;").get() as { synchronous?: number } | null
  const btRow = db.query("PRAGMA busy_timeout;").get() as { timeout?: number } | null
  return {
    journalMode: String(jmRow?.journal_mode ?? "wal").toLowerCase(),
    synchronousMode: Number(syncRow?.synchronous ?? 1),
    busyTimeoutMs: Number(btRow?.timeout ?? timeout),
  }
}

export function configureReadOnlyPragmas(
  db: Database,
  busyTimeoutMs = DEFAULT_BUSY_TIMEOUT_MS,
): { readonly busyTimeoutMs: number } {
  const timeout = sanitizeBusyTimeout(busyTimeoutMs)
  db.exec(`PRAGMA busy_timeout = ${timeout};`)
  const btRow = db.query("PRAGMA busy_timeout;").get() as { timeout?: number } | null
  return { busyTimeoutMs: Number(btRow?.timeout ?? timeout) }
}

export function initSyncDatabase(sqlitePath: string, options?: OpenDatabaseOptions): Database {
  if (sqlitePath !== ":memory:") {
    mkdirSync(path.dirname(sqlitePath), { recursive: true })
  }
  const db = new Database(sqlitePath)
  try {
    configureWalPragmas(db, options?.busyTimeoutMs)
    ensureHoneycombSchema(db)
    return db
  } catch (err) {
    db.close()
    throw err
  }
}

export function openReadOnlyIndexDatabase(sqlitePath: string, options?: OpenDatabaseOptions): Database {
  const db = new Database(sqlitePath, { readonly: true })
  try {
    configureReadOnlyPragmas(db, options?.busyTimeoutMs)
    return db
  } catch (err) {
    db.close()
    throw err
  }
}

let savepointCounter = 0

export function runImmediateTransaction<T>(db: Database, fn: () => T): T {
  if (db.inTransaction) {
    const sp = `sp_imm_${++savepointCounter}`
    db.exec(`SAVEPOINT ${sp};`)
    try {
      const result = fn()
      db.exec(`RELEASE SAVEPOINT ${sp};`)
      return result
    } catch (err) {
      if (db.inTransaction) {
        try {
          db.exec(`ROLLBACK TO SAVEPOINT ${sp};`)
          db.exec(`RELEASE SAVEPOINT ${sp};`)
        } catch {
          // Outer transaction/savepoint may already be aborted; preserve original error.
        }
      }
      throw err
    }
  }

  db.exec("BEGIN IMMEDIATE;")
  try {
    const result = fn()
    db.exec("COMMIT;")
    return result
  } catch (err) {
    if (db.inTransaction) {
      try {
        db.exec("ROLLBACK;")
      } catch {
        // Ignore secondary rollback error so original failure propagates.
      }
    }
    throw err
  }
}
