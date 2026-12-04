import { existsSync } from "node:fs"
import type { Database, SQLQueryBindings } from "bun:sqlite"
import type {
  DelegationTurnRow,
  FileReadLedgerRow,
  FileTouchRow,
  Harness,
  KvBindingRow,
  KvContextPruneRow,
  KvForeignIndexRow,
  ProvenanceChainRow,
  SkillLoadLedgerRow,
  SnapshotArtifactRow,
  SpillArtifactRow,
  SyncWatermarkRow,
} from "../archive/types.ts"
import { initSyncDatabase, openReadOnlyIndexDatabase, runImmediateTransaction } from "./schema-ddl.ts"
import { withWriterLock, writerLockPathForDb, type WriterLockOptions } from "./outbox-repo.ts"

export interface IndexSessionRow {
  readonly id: string
  readonly project_id: string
  readonly parent_id: string | null
  readonly depth: number
  readonly lane_kind: string
  readonly lane_path: string
  readonly title: string | null
  readonly agent: string | null
  readonly provider: string | null
  readonly model_id: string | null
  readonly variant: string | null
  readonly harness: Harness
  readonly outcome: string | null
  readonly cost: number
  readonly tok_in: number
  readonly tok_out: number
  readonly tok_reason: number
  readonly tok_cache_r: number
  readonly tok_cache_w: number
  readonly files_changed: number | null
  readonly additions: number | null
  readonly deletions: number | null
  readonly t_created: number
  readonly t_updated: number
  readonly t_idle: number | null
  readonly t_compacting: number | null
  readonly t_archived: number | null
  readonly resume_attempts: number
  readonly message_count: number
  readonly transcript_path: string
}

export interface IndexDelegationRow {
  readonly call_id: string
  readonly parent_session: string
  readonly parent_message_id: string | null
  readonly child_session: string | null
  readonly tool: string | null
  readonly agent: string | null
  readonly harness: Harness | null
  readonly mode: "spawn" | "continue" | null
  readonly background: boolean | null
  readonly description: string | null
  readonly prompt_ref: string | null
  readonly status: string | null
  readonly t_created: number | null
  readonly t_completed: number | null
}

export interface IndexMessageRow {
  readonly session_id: string
  readonly seq: number
  readonly id: string
  readonly kind: string
  readonly t: number
  readonly agent: string | null
  readonly model_id: string | null
  readonly tok_in: number | null
  readonly tok_out: number | null
}

export interface IndexToolCallRow {
  readonly call_id: string
  readonly session_id: string
  readonly seq: number
  readonly name: string
  readonly status: string | null
  readonly duration_ms: number | null
  readonly truncated: boolean
  readonly output_path: string | null
}

export interface IndexCompactionRow {
  readonly session_id: string
  readonly seq: number
  readonly reason: string | null
  readonly status: string | null
  readonly summary_ref: string | null
  readonly tok_input: number | null
}

export interface IndexInstructionRow {
  readonly session_id: string
  readonly seq: number
  readonly path: string
  readonly blob_sha: string
}

export interface IndexInput {
  readonly rootID: string
  readonly sessionIDs: readonly string[]
  readonly sessions: readonly IndexSessionRow[]
  readonly delegations: readonly IndexDelegationRow[]
  readonly messages: readonly IndexMessageRow[]
  readonly toolCalls: readonly IndexToolCallRow[]
  readonly compactions: readonly IndexCompactionRow[]
  readonly instructions: readonly IndexInstructionRow[]
  readonly kvBindings?: readonly KvBindingRow[]
  readonly kvForeignIndex?: readonly KvForeignIndexRow[]
  readonly kvContextPrunes?: readonly KvContextPruneRow[]
  readonly delegationTurns?: readonly DelegationTurnRow[]
  readonly fileReads?: readonly FileReadLedgerRow[]
  readonly skillLoads?: readonly SkillLoadLedgerRow[]
  readonly fileTouches?: readonly FileTouchRow[]
  readonly snapshotArtifacts?: readonly SnapshotArtifactRow[]
  readonly spillArtifacts?: readonly SpillArtifactRow[]
  readonly provenanceChains?: readonly ProvenanceChainRow[]
  readonly watermarks?: readonly SyncWatermarkRow[]
  readonly fileCount?: number
}

export interface IncrementalIndexInput {
  readonly isCold: boolean
  readonly rootID: string
  readonly sessions: readonly IndexSessionRow[]
  readonly delegations: readonly IndexDelegationRow[]
  readonly messages: readonly IndexMessageRow[]
  readonly toolCalls: readonly IndexToolCallRow[]
  readonly compactions: readonly IndexCompactionRow[]
  readonly instructions: readonly IndexInstructionRow[]
  readonly kvBindings: readonly KvBindingRow[]
  readonly kvForeignIndex: readonly KvForeignIndexRow[]
  readonly kvContextPrunes: readonly KvContextPruneRow[]
  readonly delegationTurns: readonly DelegationTurnRow[]
  readonly fileReads: readonly FileReadLedgerRow[]
  readonly skillLoads: readonly SkillLoadLedgerRow[]
  readonly fileTouches: readonly FileTouchRow[]
  readonly snapshotArtifacts: readonly SnapshotArtifactRow[]
  readonly spillArtifacts: readonly SpillArtifactRow[]
  readonly provenanceChains?: readonly ProvenanceChainRow[]
  readonly watermarks: readonly SyncWatermarkRow[]
  readonly fileCount: number
}

export interface RootWatermarksSnapshot {
  readonly watermarks: Map<string, SyncWatermarkRow>
  readonly fileCount: number
  readonly totalMessages: number
  readonly totalDelegations: number
}

export interface IncrementalWriteResult {
  readonly totalMessages: number
  readonly totalDelegations: number
}

export function readRootWatermarks(targetPath: string, rootID: string): RootWatermarksSnapshot | null {
  if (!existsSync(targetPath)) return null
  const db = openReadOnlyIndexDatabase(targetPath)
  try {
    const hasWm = db
      .query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sync_watermark'")
      .get()
    if (!hasWm) return null

    const rows = db
      .query(
        "SELECT session_id, root_id, last_time_updated, last_max_seq, last_message_id, last_kv_updated, synced_at FROM sync_watermark WHERE root_id = ?",
      )
      .all(rootID) as SyncWatermarkRow[]
    if (rows.length === 0) return null

    const watermarks = new Map<string, SyncWatermarkRow>()
    for (const r of rows) watermarks.set(r.session_id, r)

    const metaRow = db
      .query("SELECT file_count FROM sync_root_meta WHERE root_id = ?")
      .get(rootID) as { file_count: number } | null
    const msgRow = db
      .query("SELECT COALESCE(SUM(message_count), 0) AS m FROM session WHERE root_id = ?")
      .get(rootID) as { m: number } | null
    const delRow = db
      .query("SELECT COUNT(*) AS d FROM delegation WHERE root_id = ?")
      .get(rootID) as { d: number } | null

    return {
      watermarks,
      fileCount: metaRow?.file_count ?? 0,
      totalMessages: msgRow?.m ?? 0,
      totalDelegations: delRow?.d ?? 0,
    }
  } finally {
    db.close()
  }
}

const SESSION_COLS = [
  "id", "root_id", "project_id", "parent_id", "depth", "lane_kind", "lane_path",
  "title", "agent", "provider", "model_id", "variant", "harness", "outcome", "cost",
  "tok_in", "tok_out", "tok_reason", "tok_cache_r", "tok_cache_w",
  "files_changed", "additions", "deletions", "t_created", "t_updated",
  "t_idle", "t_compacting", "t_archived", "resume_attempts", "message_count", "transcript_path",
] as const

const DELEGATION_COLS = [
  "call_id", "root_id", "parent_session", "parent_message_id", "child_session",
  "tool", "agent", "harness", "mode", "background", "description", "prompt_ref",
  "status", "t_created", "t_completed",
] as const

const MESSAGE_COLS = ["session_id", "seq", "id", "kind", "t", "agent", "model_id", "tok_in", "tok_out"] as const
const TOOL_CALL_COLS = ["call_id", "session_id", "seq", "name", "status", "duration_ms", "truncated", "output_path"] as const
const COMPACTION_COLS = ["session_id", "seq", "reason", "status", "summary_ref", "tok_input"] as const
const INSTRUCTION_COLS = ["session_id", "seq", "path", "blob_sha"] as const

const KV_BINDING_COLS = [
  "child_session_id", "raw_key", "scope", "driver_kind", "harness", "foreign_session_id",
  "parent_session_id", "call_id", "title", "cwd", "agent", "model", "effort", "mode", "background",
  "requested_model", "confirmed_model", "confirmed_effort", "turn", "phase",
  "foreign_ack_turn", "foreign_ack_stop_reason", "serving_witness_model", "serving_witness_at",
  "consumed_inputs_json", "created_at", "updated_at", "source_origin",
] as const

const KV_FOREIGN_COLS = ["harness", "foreign_session_id", "child_session_id", "raw_key"] as const
const KV_PRUNE_COLS = ["session_id", "raw_key", "scope", "mode", "anchor_message_id", "recorded_at", "updated_at"] as const

const DELEGATION_TURN_COLS = [
  "parent_session_id", "call_id", "turn_index", "child_session_id", "mode", "harness",
  "agent", "model", "foreign_session_id", "start_seq", "end_seq", "start_message_id", "end_message_id",
  "reported_outcome", "verified_outcome", "blocker_summary",
  "tool_error_count", "tool_completed_count", "text_char_count",
  "prompt_blob", "response_blob", "source_origin",
] as const

const FILE_READ_COLS = [
  "session_id", "path", "normalized_path", "call_id", "message_id", "seq", "read_seq",
  "line_range", "start_line", "end_line", "total_lines", "is_truncated", "chars", "char_len",
  "blob_sha", "blob_sha256", "slice_sha", "read_blob_sha", "disk_blob_sha",
  "summary", "staleness_status", "t", "updated_at",
] as const

const SKILL_LOAD_COLS = [
  "session_id", "skill_name", "call_id", "message_id", "seq", "loaded_seq", "load_seq",
  "chars", "char_len", "blob_sha", "blob_sha256", "skill_blob_sha", "blob_ref",
  "summary", "status", "t",
] as const

const FILE_TOUCH_COLS = ["session_id", "seq", "call_id", "tool", "op", "path", "normalized_path", "detail", "t"] as const

const SNAPSHOT_COLS = [
  "session_id", "message_id", "seq", "path", "start_tree_sha", "end_tree_sha",
  "start_blob_sha", "end_blob_sha", "start_git_blob_sha", "end_git_blob_sha",
  "start_byte_len", "end_byte_len", "byte_len", "source_origin",
] as const

const SPILL_COLS = [
  "session_id", "call_id", "message_id", "seq", "tool_name", "spill_kind",
  "spill_source", "inline_byte_len", "full_byte_len", "blob_sha", "source_origin",
] as const

const PROVENANCE_CHAIN_COLS = [
  "chain_id", "root_session_id", "session_id", "finding_id", "finding_seq", "finding_session_id",
  "finding_summary", "child_session_id", "intent_seq", "intent_message_id", "intent_summary",
  "decision_seq", "decision_pivot_seq", "decision_summary", "target_path", "touched_files_json",
  "read_or_review_blob_sha", "repair_seq", "repair_session_id", "repair_blob_sha",
  "receipt_command", "verification_command", "receipt_exit_code", "verification_exit_code",
  "verification_seq", "receipt_blob_sha", "verification_blob_ref", "head_sha",
  "worktree_tree_sha", "disk_blob_sha", "staleness_status", "outcome", "created_at", "updated_at",
] as const

const WATERMARK_COLS = [
  "session_id", "root_id", "last_time_updated", "last_max_seq", "last_message_id", "last_kv_updated", "synced_at",
] as const

const bool = (v: boolean | null | undefined): number | null => (v === null || v === undefined ? null : v ? 1 : 0)

function upsertBatch<T>(
  db: Database,
  table: string,
  cols: readonly string[],
  rows: readonly T[] | undefined,
  bind: (row: T) => readonly SQLQueryBindings[],
): void {
  if (!rows || rows.length === 0) return
  const stmt = db.query(`INSERT OR REPLACE INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`)
  for (const row of rows) {
    stmt.run(...bind(row))
  }
}

export function applyIncrementalIndex(db: Database, input: IncrementalIndexInput): IncrementalWriteResult {
  return runImmediateTransaction(db, () => {
    if (input.isCold) {
      db.query("DELETE FROM sync_watermark WHERE root_id = ?").run(input.rootID)
      db.query("DELETE FROM session WHERE root_id = ?").run(input.rootID)
      db.query("DELETE FROM delegation WHERE root_id = ?").run(input.rootID)
    }

    upsertBatch(db, "session", SESSION_COLS, input.sessions, (s) => [
      s.id, input.rootID, s.project_id, s.parent_id, s.depth, s.lane_kind, s.lane_path,
      s.title, s.agent, s.provider, s.model_id, s.variant, s.harness, s.outcome, s.cost,
      s.tok_in, s.tok_out, s.tok_reason, s.tok_cache_r, s.tok_cache_w,
      s.files_changed, s.additions, s.deletions, s.t_created, s.t_updated,
      s.t_idle, s.t_compacting, s.t_archived, s.resume_attempts, s.message_count, s.transcript_path,
    ])
    upsertBatch(db, "delegation", DELEGATION_COLS, input.delegations, (d) => [
      d.call_id, input.rootID, d.parent_session, d.parent_message_id, d.child_session,
      d.tool, d.agent, d.harness, d.mode, bool(d.background), d.description, d.prompt_ref,
      d.status, d.t_created, d.t_completed,
    ])
    upsertBatch(db, "message", MESSAGE_COLS, input.messages, (m) => [
      m.session_id, m.seq, m.id, m.kind, m.t, m.agent, m.model_id, m.tok_in, m.tok_out,
    ])
    upsertBatch(db, "tool_call", TOOL_CALL_COLS, input.toolCalls, (t) => [
      t.call_id, t.session_id, t.seq, t.name, t.status, t.duration_ms, t.truncated ? 1 : 0, t.output_path,
    ])
    upsertBatch(db, "compaction", COMPACTION_COLS, input.compactions, (c) => [
      c.session_id, c.seq, c.reason, c.status, c.summary_ref, c.tok_input,
    ])
    upsertBatch(db, "instruction", INSTRUCTION_COLS, input.instructions, (i) => [
      i.session_id, i.seq, i.path, i.blob_sha,
    ])
    upsertBatch(db, "kv_binding", KV_BINDING_COLS, input.kvBindings, (b) => [
      b.child_session_id, b.raw_key, b.scope, b.driver_kind, b.harness, b.foreign_session_id,
      b.parent_session_id, b.call_id, b.title, b.cwd, b.agent, b.model, b.effort, b.mode, bool(b.background),
      b.requested_model, b.confirmed_model, b.confirmed_effort, b.turn, b.phase,
      b.foreign_ack_turn, b.foreign_ack_stop_reason, b.serving_witness_model, b.serving_witness_at,
      b.consumed_inputs_json, b.created_at, b.updated_at, b.source_origin ?? "host_db",
    ])
    upsertBatch(db, "kv_foreign_index", KV_FOREIGN_COLS, input.kvForeignIndex, (f) => [
      f.harness, f.foreign_session_id, f.child_session_id, f.raw_key,
    ])
    upsertBatch(db, "kv_context_prune", KV_PRUNE_COLS, input.kvContextPrunes, (p) => [
      p.session_id, p.raw_key, p.scope, p.mode, p.anchor_message_id, p.recorded_at, p.updated_at,
    ])
    upsertBatch(db, "delegation_turn", DELEGATION_TURN_COLS, input.delegationTurns, (t) => [
      t.parent_session_id, t.call_id, t.turn_index, t.child_session_id, t.mode, t.harness,
      t.agent, t.model, t.foreign_session_id, t.start_seq, t.end_seq, t.start_message_id, t.end_message_id,
      t.reported_outcome, t.verified_outcome, t.blocker_summary,
      t.tool_error_count, t.tool_completed_count, t.text_char_count,
      t.prompt_blob, t.response_blob, t.source_origin,
    ])
    upsertBatch(db, "file_read_ledger", FILE_READ_COLS, input.fileReads, (r) => [
      r.session_id, r.path, r.normalized_path, r.call_id, r.message_id, r.seq, r.read_seq,
      r.line_range, r.start_line, r.end_line, r.total_lines ?? null,
      typeof r.is_truncated === "boolean" ? (r.is_truncated ? 1 : 0) : (r.is_truncated ?? 0),
      r.chars, r.char_len, r.blob_sha, r.blob_sha256, r.slice_sha ?? r.read_blob_sha,
      r.read_blob_sha, r.disk_blob_sha, r.summary, r.staleness_status, r.t, r.updated_at,
    ])
    upsertBatch(db, "skill_load_ledger", SKILL_LOAD_COLS, input.skillLoads, (s) => [
      s.session_id, s.skill_name, s.call_id, s.message_id, s.seq, s.loaded_seq, s.load_seq,
      s.chars, s.char_len, s.blob_sha, s.blob_sha256, s.skill_blob_sha, s.blob_ref,
      s.summary, s.status, s.t,
    ])
    upsertBatch(db, "file_touch", FILE_TOUCH_COLS, input.fileTouches, (ft) => [
      ft.session_id, ft.seq, ft.call_id, ft.tool, ft.op ?? ft.operation, ft.path,
      ft.normalized_path, ft.detail ?? null, ft.t,
    ])
    upsertBatch(db, "snapshot_artifact", SNAPSHOT_COLS, input.snapshotArtifacts, (sa) => [
      sa.session_id, sa.message_id, sa.seq, sa.path, sa.start_tree_sha, sa.end_tree_sha,
      sa.start_blob_sha, sa.end_blob_sha, sa.start_git_blob_sha, sa.end_git_blob_sha,
      sa.start_byte_len, sa.end_byte_len, sa.byte_len, sa.source_origin,
    ])
    upsertBatch(db, "spill_artifact", SPILL_COLS, input.spillArtifacts, (sp) => [
      sp.session_id, sp.call_id, sp.message_id, sp.seq, sp.tool_name, sp.spill_kind,
      sp.spill_source, sp.inline_byte_len, sp.full_byte_len, sp.blob_sha, sp.source_origin,
    ])
    upsertBatch(db, "provenance_chain", PROVENANCE_CHAIN_COLS, input.provenanceChains, (pc) => [
      pc.chain_id, pc.root_session_id, pc.session_id, pc.finding_id, pc.finding_seq, pc.finding_session_id,
      pc.finding_summary, pc.child_session_id, pc.intent_seq, pc.intent_message_id, pc.intent_summary,
      pc.decision_seq, pc.decision_pivot_seq, pc.decision_summary, pc.target_path, pc.touched_files_json,
      pc.read_or_review_blob_sha, pc.repair_seq, pc.repair_session_id, pc.repair_blob_sha,
      pc.receipt_command, pc.verification_command, pc.receipt_exit_code, pc.verification_exit_code,
      pc.verification_seq, pc.receipt_blob_sha, pc.verification_blob_ref, pc.head_sha,
      pc.worktree_tree_sha, pc.disk_blob_sha, pc.staleness_status, pc.outcome, pc.created_at, pc.updated_at,
    ])
    upsertBatch(db, "sync_watermark", WATERMARK_COLS, input.watermarks, (wm) => [
      wm.session_id, wm.root_id, wm.last_time_updated, wm.last_max_seq,
      wm.last_message_id, wm.last_kv_updated, wm.synced_at,
    ])

    db.query("INSERT OR REPLACE INTO sync_root_meta (root_id, file_count) VALUES (?, ?)").run(
      input.rootID,
      input.fileCount,
    )

    const msgRow = db
      .query("SELECT COALESCE(SUM(message_count), 0) AS m FROM session WHERE root_id = ?")
      .get(input.rootID) as { m: number } | null
    const delRow = db
      .query("SELECT COUNT(*) AS d FROM delegation WHERE root_id = ?")
      .get(input.rootID) as { d: number } | null
    return { totalMessages: msgRow?.m ?? 0, totalDelegations: delRow?.d ?? 0 }
  })
}

export function writeIncrementalIndex(
  targetPath: string,
  input: IncrementalIndexInput,
  lockOptions?: WriterLockOptions,
): IncrementalWriteResult {
  const runWrite = (): IncrementalWriteResult => {
    const db = initSyncDatabase(targetPath)
    try {
      return applyIncrementalIndex(db, input)
    } finally {
      db.close()
    }
  }
  if (targetPath === ":memory:") return runWrite()
  return withWriterLock(writerLockPathForDb(targetPath), runWrite, lockOptions)
}

export function writeIndex(targetPath: string, input: IndexInput): "written" | "unchanged" {
  writeIncrementalIndex(targetPath, {
    isCold: true,
    rootID: input.rootID,
    sessions: input.sessions,
    delegations: input.delegations,
    messages: input.messages,
    toolCalls: input.toolCalls,
    compactions: input.compactions,
    instructions: input.instructions,
    kvBindings: input.kvBindings ?? [],
    kvForeignIndex: input.kvForeignIndex ?? [],
    kvContextPrunes: input.kvContextPrunes ?? [],
    delegationTurns: input.delegationTurns ?? [],
    fileReads: input.fileReads ?? [],
    skillLoads: input.skillLoads ?? [],
    fileTouches: input.fileTouches ?? [],
    snapshotArtifacts: input.snapshotArtifacts ?? [],
    spillArtifacts: input.spillArtifacts ?? [],
    provenanceChains: input.provenanceChains ?? [],
    watermarks: input.watermarks ?? [],
    fileCount: input.fileCount ?? 0,
  })
  return "written"
}
