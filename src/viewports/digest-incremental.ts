import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { Database } from "bun:sqlite"
import { normalizeRepoPath, sha256Hex } from "../archive/primitives.ts"
import {
  HEX_SHA_RE, classifyIntentPivot, cleanExcerpt, expandCompoundBoundaryTokens, invalidateVibeNavCache,
  isHumanPromptText, readContainedBlobFile, resolveContainedArchivePath,
  type CompactIntentPivot, type VerificationState,
} from "./digest-vibe.ts"

export const RECALL_ENTITY_KINDS = [
  "delegation_turn", "trajectory_item", "session_digest", "intent_pivot",
  "code_symbol", "governance_doc", "kb_error_pattern", "delegation", "decision", "touched_file",
] as const

export type RecallEntityKind = (typeof RECALL_ENTITY_KINDS)[number]

export interface MaterializeSemanticDigestsOptions {
  readonly archiveDir?: string; readonly exportJsonPaths?: readonly string[]; readonly sourceArchiveDir?: string
  readonly exportedFixturePaths?: readonly string[]; readonly canonicalRoot?: string
  readonly sessionIds?: readonly string[]; readonly entityKinds?: readonly RecallEntityKind[]
}
export type IncrementalFtsSyncOptions = MaterializeSemanticDigestsOptions

export interface IncrementalFtsSyncReport {
  readonly sessionsIndexed: number; readonly intentPivotsIndexed: number; readonly ftsRowsIndexed: number
  readonly ftsInserted: number; readonly ftsUpdated: number; readonly ftsDeleted: number
  readonly skippedUnchanged: number; readonly byKind: Readonly<Record<RecallEntityKind, number>>; readonly dbPath?: string
}
export type MaterializeSemanticDigestsReport = IncrementalFtsSyncReport

export interface BuildIndexOptions {
  readonly sourceArchiveDir: string; readonly targetDbPath: string; readonly exportedFixturePaths?: readonly string[]
}

export const SEMANTIC_DIGEST_DDL = `
CREATE TABLE IF NOT EXISTS session_semantic_digest (session_id TEXT PRIMARY KEY, root_id TEXT NOT NULL, headline TEXT NOT NULL, intent_pivots_json TEXT NOT NULL, touched_files_json TEXT NOT NULL, key_decisions_json TEXT NOT NULL, verification_state TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_semantic_digest_root ON session_semantic_digest(root_id);
CREATE TABLE IF NOT EXISTS intent_pivot (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, message_id TEXT NOT NULL, seq INTEGER NOT NULL, t TEXT NOT NULL, prompt_excerpt TEXT NOT NULL, blob_ref TEXT NOT NULL, prompt_blob_ref TEXT, pivot_kind TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_intent_pivot_session_seq ON intent_pivot(session_id, seq);
CREATE INDEX IF NOT EXISTS idx_intent_pivot_blob_ref ON intent_pivot(blob_ref);
CREATE TABLE IF NOT EXISTS milestone (id TEXT, session_id TEXT NOT NULL, seq INTEGER NOT NULL DEFAULT 1, kind TEXT NOT NULL DEFAULT 'decision', summary TEXT, text TEXT, prompt_text TEXT, blob_ref TEXT, reported_outcome TEXT, verified_outcome TEXT, t INTEGER, PRIMARY KEY (session_id, seq, kind));
CREATE VIRTUAL TABLE IF NOT EXISTS substrate_fts USING fts5(session_id, kind, symbol_or_path, body, tokenize = 'porter unicode61');
CREATE TABLE IF NOT EXISTS substrate_fts_entry (entity_kind TEXT NOT NULL, entity_id TEXT NOT NULL, uri TEXT NOT NULL, session_id TEXT NOT NULL DEFAULT '', parent_session_id TEXT, symbol_or_path TEXT NOT NULL DEFAULT '', blob_ref TEXT, title TEXT NOT NULL DEFAULT '', snippet TEXT NOT NULL DEFAULT '', content_sha256 TEXT NOT NULL, fts_rowid INTEGER NOT NULL, updated_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (entity_kind, entity_id));
CREATE INDEX IF NOT EXISTS idx_substrate_fts_entry_rowid ON substrate_fts_entry(fts_rowid);
CREATE INDEX IF NOT EXISTS idx_substrate_fts_entry_uri ON substrate_fts_entry(uri);
CREATE INDEX IF NOT EXISTS idx_substrate_fts_entry_session ON substrate_fts_entry(session_id, entity_kind);
CREATE TABLE IF NOT EXISTS digest_session_watermark (session_id TEXT PRIMARY KEY, content_sha256 TEXT NOT NULL, updated_at INTEGER NOT NULL DEFAULT 0);
`

const MAX_BLOB_INDEX_CHARS = 32_768
let savepointSeq = 0

function runImmediateTx<T>(db: Database, fn: () => T): T {
  if (db.inTransaction) {
    const sp = `sp_dig_${++savepointSeq}`; db.exec(`SAVEPOINT ${sp};`)
    try { const res = fn(); db.exec(`RELEASE SAVEPOINT ${sp};`); return res }
    catch (err) { if (db.inTransaction) try { db.exec(`ROLLBACK TO SAVEPOINT ${sp}; RELEASE SAVEPOINT ${sp};`) } catch {} throw err }
  }
  db.exec("BEGIN IMMEDIATE;")
  try { const res = fn(); db.exec("COMMIT;"); return res }
  catch (err) { if (db.inTransaction) try { db.exec("ROLLBACK;") } catch {} throw err }
}

function getColumnSet(db: Database, table: string): Set<string> {
  const exists = db.query("SELECT 1 FROM sqlite_master WHERE type IN ('table','view') AND name = ? LIMIT 1").get(table)
  if (!exists) return new Set()
  return new Set((db.query(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name))
}

export function ensureSemanticDigestSchema(db: Database): void {
  runImmediateTx(db, () => {
    const ssdCols = getColumnSet(db, "session_semantic_digest")
    if (ssdCols.size > 0 && !ssdCols.has("headline")) db.exec("DROP TABLE IF EXISTS session_semantic_digest;")
    const pivotBefore = getColumnSet(db, "intent_pivot")
    if (pivotBefore.size > 0 && !pivotBefore.has("seq")) db.exec("DROP TABLE IF EXISTS intent_pivot;")
    const ftsBefore = db.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'substrate_fts'").get() as { sql?: string } | null
    if (ftsBefore?.sql && !ftsBefore.sql.includes("symbol_or_path")) db.exec("DROP TABLE IF EXISTS substrate_fts;")

    db.exec(SEMANTIC_DIGEST_DDL)

    if (!getColumnSet(db, "intent_pivot").has("prompt_blob_ref")) {
      db.exec("ALTER TABLE intent_pivot ADD COLUMN prompt_blob_ref TEXT; UPDATE intent_pivot SET prompt_blob_ref = blob_ref WHERE prompt_blob_ref IS NULL;")
    }
    const ftsAfter = db.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'substrate_fts'").get() as { sql?: string } | null
    if (ftsAfter?.sql && !ftsAfter.sql.toLowerCase().includes("porter")) {
      const existing = db.query("SELECT session_id, kind, symbol_or_path, body FROM substrate_fts").all() as Array<{ session_id: string; kind: string; symbol_or_path: string; body: string }>
      db.exec("DROP TABLE IF EXISTS substrate_fts; CREATE VIRTUAL TABLE substrate_fts USING fts5(session_id, kind, symbol_or_path, body, tokenize = 'porter unicode61');")
      db.query("DELETE FROM substrate_fts_entry WHERE fts_rowid >= 0").run()
      const ins = db.query("INSERT INTO substrate_fts (session_id, kind, symbol_or_path, body) VALUES (?, ?, ?, ?)")
      for (const r of existing) ins.run(r.session_id, r.kind, r.symbol_or_path, r.body)
    }
  })
}

function cleanTrackedPath(rawPath: string, canonicalRoot?: string): string | null {
  const trimmed = rawPath.trim().replace(/^['"`]|['"`]$/g, "")
  if (!trimmed || trimmed.includes("/.agents/") || trimmed.includes("/.config/") || trimmed.startsWith("/private/var/") || trimmed.startsWith("/var/folders/")) return null
  const wtIdx = trimmed.indexOf(".worktree/")
  if (wtIdx >= 0) {
    const afterWt = trimmed.slice(wtIdx + ".worktree/".length)
    const slashIdx = afterWt.indexOf("/")
    if (slashIdx >= 0) return normalizeRepoPath(afterWt.slice(slashIdx + 1), canonicalRoot)
  }
  return normalizeRepoPath(trimmed, canonicalRoot) || null
}

function resolveBlobBody(
  rawValue: string | null | undefined,
  archiveDir: string | undefined,
  sinkInlineToDisk: boolean,
  blobCache: { files: readonly string[] | null },
): { readonly text: string; readonly blobRef: string | null } {
  const trimmed = rawValue?.trim() ?? ""
  if (!trimmed) return { text: "", blobRef: null }
  const hexMatch = HEX_SHA_RE.exec(trimmed)
  if (hexMatch) {
    const fallbackRef = `blob:${hexMatch[1]!.toLowerCase()}`
    if (!archiveDir) return { text: "", blobRef: fallbackRef }
    const hit = readContainedBlobFile(archiveDir, trimmed, { maxChars: MAX_BLOB_INDEX_CHARS, blobCache })
    return hit ?? { text: "", blobRef: fallbackRef }
  }
  if (trimmed.startsWith("blob:")) return { text: "", blobRef: null }
  const sha = sha256Hex(rawValue!)
  if (sinkInlineToDisk && archiveDir) {
    const blobsDir = join(archiveDir, "blobs")
    const target = join(blobsDir, `${sha}.txt`)
    if (!existsSync(target)) { mkdirSync(blobsDir, { recursive: true }); writeFileSync(target, rawValue!, "utf8") }
  }
  return { text: rawValue!.slice(0, MAX_BLOB_INDEX_CHARS), blobRef: `blob:${sha}` }
}

const isoTime = (ms: number | null | undefined): string =>
  typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : "1970-01-01T00:00:00.000Z"

interface FtsIndexDoc {
  readonly entityKind: RecallEntityKind; readonly entityId: string; readonly uri: string
  readonly sessionId: string; readonly parentSessionId: string | null
  readonly symbolOrPath: string; readonly ftsSymbolOrPath: string; readonly blobRef: string | null
  readonly title: string; readonly snippet: string; readonly body: string; readonly updatedAt: number
}

function analyzeSessionStructured(params: {
  readonly db: Database; readonly sessionId: string; readonly transcriptRelPath: string | null
  readonly archiveDir: string | undefined; readonly canonicalRoot: string | undefined; readonly sessionOutcome: string | null
  readonly exported?: { readonly info: Record<string, unknown>; readonly messages: readonly Record<string, unknown>[] }
  readonly tables: ReadonlySet<string>
}) {
  const { db, sessionId, transcriptRelPath, archiveDir, canonicalRoot, sessionOutcome, exported, tables } = params
  const fullPath = archiveDir && transcriptRelPath ? resolveContainedArchivePath(archiveDir, transcriptRelPath) : null
  const lines: Record<string, unknown>[] = []
  if (fullPath && existsSync(fullPath)) {
    for (const rawLine of readFileSync(fullPath, "utf8").trim().split("\n")) {
      if (!rawLine) continue
      try { const p = JSON.parse(rawLine) as unknown; if (p && typeof p === "object" && !Array.isArray(p)) lines.push(p as Record<string, unknown>) } catch {}
    }
  }

  const promptById = new Map<string, { message_id: string; seq: number; t: number; text: string }>()
  const compactionSeqs = new Set<number>()
  const touchedSet = new Set<string>()
  const readSet = new Set<string>()
  const decisions: string[] = []
  let maxSeq = 0
  let sawPass = false
  let sawFail = false

  const addDecision = (text: string) => { if (text && !decisions.includes(text)) decisions.push(text) }

  for (const rec of lines) {
    const rawRef = (rec.raw_ref ?? {}) as Record<string, unknown>
    const seq = typeof rawRef.seq === "number" ? rawRef.seq : typeof rec.seq === "number" ? rec.seq : 0
    if (seq > maxSeq) maxSeq = seq
    if (rec.kind === "user") {
      let text = typeof rec.text === "string" ? rec.text : ""
      if (!text && typeof rec.text_ref === "string" && archiveDir) {
        text = readContainedBlobFile(archiveDir, rec.text_ref)?.text ?? ""
      }
      if (text && isHumanPromptText(text)) {
        const id = String(rec.id ?? `msg_${seq}`)
        promptById.set(id, { message_id: id, seq, t: typeof rec.t === "number" ? rec.t : 0, text })
      }
    } else if (rec.kind === "compaction") {
      compactionSeqs.add(seq)
      const tokIn = typeof (rec.tokens as Record<string, unknown> | null)?.input === "number" ? ((rec.tokens as Record<string, unknown>).input as number) : null
      addDecision(`Compaction checkpoint at seq=${seq} (${String(rec.reason ?? "auto")}${tokIn ? `, ${tokIn} tok_in` : ""})`)
    } else if (rec.kind === "assistant" && Array.isArray(rec.parts)) {
      for (const part of rec.parts as Record<string, unknown>[]) {
        if (part.type !== "tool" && part.kind !== "tool") continue
        const toolName = String(part.name ?? "")
        const input = (part.input ?? {}) as Record<string, unknown>
        const output = typeof part.output === "string" ? part.output : ""
        const pathArg = typeof input.path === "string" ? input.path : typeof input.filePath === "string" ? input.filePath : ""
        if (toolName === "write" || toolName === "edit") {
          const n = cleanTrackedPath(pathArg, canonicalRoot); if (n) touchedSet.add(n)
        } else if (toolName === "patch") {
          const raw = typeof input.patchText === "string" ? input.patchText : ""
          const body = raw.startsWith("blob:")
            ? (archiveDir ? (readContainedBlobFile(archiveDir, raw)?.text ?? "") : "")
            : raw
          for (const m of body.matchAll(/^\*\*\* (?:Update|Add|Delete) File:\s+(.+)$/gm)) {
            const n = cleanTrackedPath(m[1]!, canonicalRoot); if (n) touchedSet.add(n)
          }
          for (const m of output.matchAll(/^[AMD]\s+(.+)$/gm)) {
            const n = cleanTrackedPath(m[1]!, canonicalRoot); if (n) touchedSet.add(n)
          }
        } else if (toolName === "read") {
          const n = cleanTrackedPath(pathArg, canonicalRoot); if (n) readSet.add(n)
        } else if ((toolName === "shell" || toolName === "execute") && /\b\d+\s+pass\b[\s\S]*?\b0\s+fail\b|zero failures|Freshness passes/i.test(output)) {
          sawPass = true
        }
      }
    }
  }

  if (tables.has("compaction")) for (const c of db.query("SELECT seq, reason, tok_input FROM compaction WHERE session_id = ? ORDER BY seq ASC").all(sessionId) as Array<{ seq: number; reason: string | null; tok_input: number | null }>) {
    compactionSeqs.add(c.seq); addDecision(`Compaction checkpoint at seq=${c.seq} (${c.reason ?? "auto"}${c.tok_input ? `, ${c.tok_input} tok_in` : ""})`)
  }
  if (tables.has("milestone")) for (const m of db.query("SELECT * FROM milestone WHERE session_id = ? ORDER BY seq ASC").all(sessionId) as Record<string, unknown>[]) {
    const seq = typeof m.seq === "number" ? m.seq : 1; if (seq > maxSeq) maxSeq = seq
    const kind = String(m.kind ?? "decision"); const text = String(m.prompt_text ?? m.text ?? m.summary ?? "")
    if ((kind === "user" || kind === "prompt" || kind === "intent" || typeof m.prompt_text === "string") && isHumanPromptText(text)) {
      const msgId = String(m.id ?? `ms_${sessionId}_${seq}`)
      if (!promptById.has(msgId)) promptById.set(msgId, { message_id: msgId, seq, t: typeof m.t === "number" ? m.t : 0, text })
    } else addDecision(text)
    if (m.verified_outcome === "verified_pass" || m.verified_outcome === "verified_passed") sawPass = true
    if (m.verified_outcome === "verified_fail" || m.verified_outcome === "tool_error_inside" || m.verified_outcome === "blocked_in_text") sawFail = true
  }
  if (tables.has("file_touch")) for (const t of db.query("SELECT path, normalized_path FROM file_touch WHERE session_id = ? ORDER BY seq ASC").all(sessionId) as Array<{ path: string; normalized_path: string | null }>) {
    const n = cleanTrackedPath(t.normalized_path ?? t.path, canonicalRoot); if (n) touchedSet.add(n)
  }
  if (tables.has("file_read_ledger")) for (const r of db.query("SELECT path FROM file_read_ledger WHERE session_id = ? ORDER BY read_seq ASC").all(sessionId) as Array<{ path: string }>) {
    const n = cleanTrackedPath(r.path, canonicalRoot); if (n) readSet.add(n)
  }
  if (tables.has("kv_context_prune")) for (const p of db.query("SELECT mode, anchor_message_id FROM kv_context_prune WHERE session_id = ?").all(sessionId) as Array<{ mode: string | null; anchor_message_id: string | null }>) {
    addDecision(`context-prune watermark mode=${p.mode ?? "step-window"} anchor=${p.anchor_message_id ?? "none"}`)
  }
  if (tables.has("verification_receipt")) for (const r of db.query("SELECT command, exit_code, outcome FROM verification_receipt WHERE session_id = ? ORDER BY executed_at ASC").all(sessionId) as Array<{ command: string; exit_code: number; outcome: string }>) {
    if (r.exit_code === 0 && r.outcome === "pass") sawPass = true; else if (r.exit_code !== 0 || r.outcome === "fail") sawFail = true
    addDecision(`Verification receipt: ${cleanExcerpt(r.command, 60)} (exit=${r.exit_code}, ${r.outcome})`)
  }
  if (exported) for (const m of exported.messages) {
    const msgId = String(m.id ?? "")
    const tCreated = typeof (m.time as Record<string, unknown> | undefined)?.created === "number" ? ((m.time as Record<string, unknown>).created as number) : 0
    if (m.agent === undefined && typeof m.text === "string" && isHumanPromptText(m.text) && !promptById.has(msgId)) {
      maxSeq += 10; promptById.set(msgId, { message_id: msgId, seq: maxSeq, t: tCreated, text: m.text })
    }
  }

  if (sessionOutcome === "failed") sawFail = true
  const verificationState: VerificationState = sawPass ? "verified_passed" : sawFail ? "verified_failed_or_blocked" : touchedSet.size > 0 ? "completed_report_only" : "in_progress_or_unverified"
  return {
    prompts: [...promptById.values()].sort((a, b) => a.seq - b.seq || a.t - b.t),
    compactionSeqs: [...compactionSeqs].sort((a, b) => a - b),
    touchedFiles: touchedSet.size > 0 ? [...touchedSet] : [...readSet].slice(0, 8),
    decisions, verificationState,
  }
}

interface DelegationTurnRow {
  readonly parent_session_id: string; readonly call_id: string; readonly turn_index: number
  readonly child_session_id: string; readonly harness: string; readonly agent: string | null
  readonly mode: string; readonly reported_outcome: string | null; readonly verified_outcome: string
  readonly blocker_summary: string | null; readonly response_blob: string | null
}

function collectCrossLayerDocs(params: {
  readonly db: Database; readonly tables: ReadonlySet<string>; readonly allTurns: readonly DelegationTurnRow[]
  readonly sessionUpdatedById: ReadonlyMap<string, number>; readonly archiveDir: string | undefined
  readonly shouldSinkBlobs: boolean; readonly sessionFilter: ReadonlySet<string> | null
  readonly wantsKind: (k: RecallEntityKind) => boolean; readonly scannedKinds: Set<RecallEntityKind>
  readonly desiredDocs: FtsIndexDoc[]
}): void {
  const { db, tables, allTurns, sessionUpdatedById, archiveDir, shouldSinkBlobs, sessionFilter, wantsKind, scannedKinds, desiredDocs } = params
  const blobCache: { files: readonly string[] | null } = { files: null }

  if (wantsKind("delegation_turn") && tables.has("delegation_turn")) {
    scannedKinds.add("delegation_turn")
    for (const t of allTurns) {
      const targetSession = t.child_session_id?.trim() || t.parent_session_id
      if (sessionFilter && !sessionFilter.has(targetSession) && !sessionFilter.has(t.parent_session_id)) continue
      const resolved = resolveBlobBody(t.response_blob, archiveDir, shouldSinkBlobs, blobCache)
      const combined = [t.harness, t.agent ?? "", t.mode, t.reported_outcome ?? "", t.verified_outcome, t.blocker_summary ?? "", resolved.text].filter(Boolean).join(" ")
      if (!combined) continue
      const uri = `hm://delegation/${t.parent_session_id}/${t.call_id}/${t.turn_index}`
      const title = `Delegation turn ${t.turn_index} (${t.harness}/${t.agent ?? "subagent"} · ${t.verified_outcome})`
      desiredDocs.push({
        entityKind: "delegation_turn", entityId: `${t.parent_session_id}|${t.call_id}|${t.turn_index}`, uri, sessionId: targetSession,
        parentSessionId: t.parent_session_id, symbolOrPath: `${t.call_id}#turn${t.turn_index}`,
        ftsSymbolOrPath: `${uri}|${resolved.blobRef ?? ""}|${t.parent_session_id}|${t.child_session_id}`, blobRef: resolved.blobRef,
        title, snippet: cleanExcerpt(resolved.text || t.blocker_summary || title, 180),
        body: `${combined} ${expandCompoundBoundaryTokens(combined.slice(0, 8192))}`,
        updatedAt: sessionUpdatedById.get(targetSession) ?? sessionUpdatedById.get(t.parent_session_id) ?? 0,
      })
    }
  }

  if (wantsKind("trajectory_item") && tables.has("trajectory_item")) {
    scannedKinds.add("trajectory_item")
    for (const it of db.query("SELECT item_uri, session_id, item_kind, tool_name, status, target_path, summary, payload_blob_sha, created_at FROM trajectory_item WHERE length(trim(summary)) > 0").all() as Array<{ item_uri: string; session_id: string; item_kind: string; tool_name: string | null; status: string | null; target_path: string | null; summary: string; payload_blob_sha: string | null; created_at: number }>) {
      if (sessionFilter && !sessionFilter.has(it.session_id)) continue
      const sym = it.target_path || it.tool_name || it.item_kind
      desiredDocs.push({
        entityKind: "trajectory_item", entityId: it.item_uri, uri: it.item_uri, sessionId: it.session_id, parentSessionId: null, symbolOrPath: sym,
        ftsSymbolOrPath: `${it.item_uri}|${sym}|${it.item_kind}`, blobRef: it.payload_blob_sha ? (it.payload_blob_sha.startsWith("blob:") ? it.payload_blob_sha : `blob:${it.payload_blob_sha}`) : null,
        title: `[${it.item_kind}] ${cleanExcerpt(it.summary, 96)}`, snippet: cleanExcerpt(it.summary, 180),
        body: `${it.summary} ${sym} ${it.tool_name ?? ""} ${it.status ?? ""} ${expandCompoundBoundaryTokens(it.summary)}`, updatedAt: it.created_at ?? 0,
      })
    }
  }

  if (wantsKind("code_symbol") && !sessionFilter && tables.has("code_symbol")) {
    scannedKinds.add("code_symbol")
    for (const s of db.query("SELECT path, name, qualified_name, kind, start_line, end_line, signature, blob_sha FROM code_symbol").all() as Array<{ path: string; name: string; qualified_name: string; kind: string; start_line: number; end_line: number; signature: string; blob_sha: string }>) {
      const qn = s.qualified_name || s.name; const uri = `hm://symbol/${s.path}#${qn}`; const anchor = `${s.path}:L${s.start_line}-L${s.end_line}`
      const raw = `${s.name} ${qn} ${s.kind} ${s.path} ${s.signature}`
      desiredDocs.push({
        entityKind: "code_symbol", entityId: `${s.path}#${qn}@${s.start_line}`, uri, sessionId: "", parentSessionId: null,
        symbolOrPath: `${anchor} ${qn}`, ftsSymbolOrPath: `${uri}|${anchor}|${qn}`, blobRef: s.blob_sha ? `blob:${s.blob_sha.replace(/^blob:/, "")}` : null,
        title: `${qn} [${anchor}]`, snippet: cleanExcerpt(`${s.kind} ${s.signature || qn} (${anchor})`, 160), body: `${raw} ${expandCompoundBoundaryTokens(raw)}`, updatedAt: 0,
      })
    }
  }

  if (wantsKind("governance_doc") && !sessionFilter && tables.has("governance_doc")) {
    scannedKinds.add("governance_doc")
    for (const g of db.query("SELECT uri, id, kind, rel_path, title, status, phase, frontmatter_json, updated_at FROM governance_doc").all() as Array<{ uri: string; id: string; kind: string; rel_path: string; title: string; status: string; phase: string | null; frontmatter_json: string; updated_at: string }>) {
      let anchors = ""
      try { anchors = Object.values(JSON.parse(g.frontmatter_json) as Record<string, unknown>).flatMap((v) => (Array.isArray(v) ? v.map(String) : typeof v === "string" ? [v] : [])).join(" ") } catch {}
      const raw = `${g.id} ${g.title} ${g.kind} ${g.status} ${g.phase ?? ""} ${g.rel_path} ${anchors}`; const ts = Date.parse(g.updated_at)
      desiredDocs.push({
        entityKind: "governance_doc", entityId: g.uri, uri: g.uri, sessionId: "", parentSessionId: null, symbolOrPath: `${g.id}|${g.rel_path}`,
        ftsSymbolOrPath: `${g.uri}|${g.id}|${g.rel_path}|${g.kind}`, blobRef: null, title: `${g.id}: ${g.title}`,
        snippet: cleanExcerpt(`[${g.kind}/${g.status}] ${g.title} (${g.rel_path})`, 160), body: `${raw} ${expandCompoundBoundaryTokens(raw)}`, updatedAt: Number.isFinite(ts) ? ts : 0,
      })
    }
  }

  if (wantsKind("kb_error_pattern") && !sessionFilter && tables.has("kb_error_pattern")) {
    scannedKinds.add("kb_error_pattern")
    const cols = getColumnSet(db, "kb_error_pattern")
    const extra = [cols.has("symptom_summary") ? "symptom_summary" : "'' AS symptom_summary", cols.has("repair_diff_summary") ? "repair_diff_summary" : "'' AS repair_diff_summary", cols.has("error_signature_hash") ? "error_signature_hash" : "'' AS error_signature_hash"].join(", ")
    for (const k of db.query(`SELECT pattern_id, error_class, tool_or_command, code_anchor, root_cause_summary, repair_commit_or_blob_uri, updated_at, ${extra} FROM kb_error_pattern`).all() as Array<{ pattern_id: string; error_class: string; tool_or_command: string; code_anchor: string; root_cause_summary: string; repair_commit_or_blob_uri: string; updated_at: number; symptom_summary: string; repair_diff_summary: string; error_signature_hash: string }>) {
      const uri = `hm://kb/${k.pattern_id}`
      const raw = [k.pattern_id, k.error_class, k.tool_or_command, k.code_anchor, k.root_cause_summary, k.symptom_summary, k.repair_diff_summary, k.error_signature_hash].filter(Boolean).join(" ")
      desiredDocs.push({
        entityKind: "kb_error_pattern", entityId: k.pattern_id, uri, sessionId: "", parentSessionId: null, symbolOrPath: `${k.code_anchor}|${k.error_class}`,
        ftsSymbolOrPath: `${uri}|${k.pattern_id}|${k.code_anchor}|${k.error_class}`, blobRef: k.repair_commit_or_blob_uri?.startsWith("blob:") ? k.repair_commit_or_blob_uri : null,
        title: `${k.error_class} @ ${k.code_anchor}`, snippet: cleanExcerpt(k.root_cause_summary || k.symptom_summary || k.error_class, 180),
        body: `${raw} ${expandCompoundBoundaryTokens(raw)}`, updatedAt: k.updated_at ?? 0,
      })
    }
  }
}

export function syncIncrementalFtsIndex(db: Database, options: IncrementalFtsSyncOptions = {}): IncrementalFtsSyncReport {
  ensureSemanticDigestSchema(db)
  invalidateVibeNavCache(db)

  const archiveDir = options.archiveDir ?? options.sourceArchiveDir ?? (db.filename && db.filename !== ":memory:" ? dirname(db.filename) : undefined)
  const canonicalRoot = options.canonicalRoot ?? (archiveDir ? dirname(archiveDir) : undefined)
  const shouldSinkBlobs = Boolean(archiveDir) && existsSync(archiveDir!)
  const sessionFilter = options.sessionIds && options.sessionIds.length > 0 ? new Set(options.sessionIds) : null
  const kindFilter = options.entityKinds && options.entityKinds.length > 0 ? new Set<RecallEntityKind>(options.entityKinds) : null
  const wantsKind = (kind: RecallEntityKind): boolean => !kindFilter || kindFilter.has(kind)

  const exportedBySessionId = new Map<string, { readonly info: Record<string, unknown>; readonly messages: readonly Record<string, unknown>[] }>()
  for (const fixturePath of options.exportJsonPaths ?? options.exportedFixturePaths ?? []) {
    if (!existsSync(fixturePath)) continue
    const parsed = JSON.parse(readFileSync(fixturePath, "utf8")) as { info?: Record<string, unknown>; messages?: Record<string, unknown>[] }
    if (typeof parsed.info?.id === "string" && Array.isArray(parsed.messages)) exportedBySessionId.set(parsed.info.id, { info: parsed.info, messages: parsed.messages })
  }

  const tables = new Set((db.query("SELECT name FROM sqlite_master WHERE type IN ('table','view')").all() as Array<{ name: string }>).map((r) => r.name))
  const desiredDocs: FtsIndexDoc[] = []
  const scannedKinds = new Set<RecallEntityKind>()

  const sessionRows = tables.has("session")
    ? (db.query("SELECT id, root_id, parent_id, depth, title, agent, harness, outcome, transcript_path, t_created, t_updated FROM session ORDER BY depth ASC, t_created ASC").all() as Array<{
        id: string; root_id: string; parent_id: string | null; depth: number; title: string | null
        agent: string | null; harness: string | null; outcome: string | null; transcript_path: string | null; t_created: number | null; t_updated: number | null
      }>).filter((s) => !sessionFilter || sessionFilter.has(s.id))
    : []

  const delegationsByParent = new Map<string, Array<{ call_id: string; child_session: string | null; tool: string | null; agent: string | null; harness: string | null; mode: string | null; description: string | null; status: string | null }>>()
  if (tables.has("delegation")) {
    for (const d of db.query("SELECT call_id, parent_session, child_session, tool, agent, harness, mode, description, status FROM delegation ORDER BY t_created ASC").all() as Array<{ call_id: string; parent_session: string; child_session: string | null; tool: string | null; agent: string | null; harness: string | null; mode: string | null; description: string | null; status: string | null }>) {
      const list = delegationsByParent.get(d.parent_session) ?? []; list.push(d); delegationsByParent.set(d.parent_session, list)
    }
  }

  const allTurns = tables.has("delegation_turn")
    ? (db.query("SELECT parent_session_id, call_id, turn_index, child_session_id, harness, agent, mode, reported_outcome, verified_outcome, blocker_summary, response_blob FROM delegation_turn ORDER BY turn_index ASC").all() as DelegationTurnRow[])
    : []
  const turnsByParent = new Map<string, DelegationTurnRow[]>()
  for (const t of allTurns) { const list = turnsByParent.get(t.parent_session_id) ?? []; list.push(t); turnsByParent.set(t.parent_session_id, list) }

  const sessionWrites: Array<{
    sessionId: string; rootId: string; headline: string; verificationState: VerificationState
    compactPivots: CompactIntentPivot[]; touchedFiles: string[]; decisionList: string[]
    pivotInserts: Array<{ message_id: string; seq: number; t: number; tIso: string; excerpt: string; blobRef: string; pivotKind: string }>
    watermarkSha: string; updatedAt: number
  }> = []

  if (tables.has("session") && (wantsKind("session_digest") || wantsKind("intent_pivot") || wantsKind("decision") || wantsKind("delegation") || wantsKind("touched_file"))) {
    for (const k of ["session_digest", "intent_pivot", "decision", "delegation", "touched_file"] as const) if (wantsKind(k)) scannedKinds.add(k)
    for (const s of sessionRows) {
      const analysis = analyzeSessionStructured({ db, sessionId: s.id, transcriptRelPath: s.transcript_path, archiveDir, canonicalRoot, sessionOutcome: s.outcome, exported: exportedBySessionId.get(s.id), tables })
      const compactPivots: CompactIntentPivot[] = []
      const pivotInserts: Array<{ message_id: string; seq: number; t: number; tIso: string; excerpt: string; blobRef: string; pivotKind: string }> = []
      const updatedAt = s.t_updated ?? s.t_created ?? 0
      let prevSeq = 0

      analysis.prompts.forEach((p, idx) => {
        const lastComp = analysis.compactionSeqs.filter((c) => c > prevSeq && c < p.seq).pop() ?? null
        const pivotKind = classifyIntentPivot(p.text, p.seq, { indexInSession: idx, isFirstPrompt: idx === 0, lastCompactionSeq: lastComp, prevPromptSeq: prevSeq })
        prevSeq = p.seq
        const sha = sha256Hex(p.text)
        const blobRef = `blob:${sha}`
        if (shouldSinkBlobs && archiveDir) {
          const blobsDir = join(archiveDir, "blobs"); const blobPath = join(blobsDir, `${sha}.txt`)
          if (!existsSync(blobPath)) { mkdirSync(blobsDir, { recursive: true }); writeFileSync(blobPath, p.text, "utf8") }
        }
        const excerpt = cleanExcerpt(p.text, 120)
        compactPivots.push({ seq: p.seq, message_id: p.message_id, pivot_kind: pivotKind, excerpt, blob_ref: blobRef })
        pivotInserts.push({ message_id: p.message_id, seq: p.seq, t: p.t, tIso: isoTime(p.t), excerpt, blobRef, pivotKind })
        if (wantsKind("intent_pivot")) {
          desiredDocs.push({
            entityKind: "intent_pivot", entityId: `${s.id}|${p.message_id}|${p.seq}`, uri: `hm://pivot/${s.id}/${p.message_id}`,
            sessionId: s.id, parentSessionId: s.parent_id, symbolOrPath: `${p.message_id}|${pivotKind}`,
            ftsSymbolOrPath: `${p.message_id}|${blobRef}|${pivotKind}|${expandCompoundBoundaryTokens(p.text)}`,
            blobRef, title: `[${pivotKind}] ${excerpt}`, snippet: excerpt, body: p.text, updatedAt: p.t || updatedAt,
          })
        }
      })

      const turnByKey = new Map<string, DelegationTurnRow>()
      for (const t of turnsByParent.get(s.id) ?? []) { turnByKey.set(t.call_id, t); turnByKey.set(t.child_session_id, t) }
      const decisionList = [...analysis.decisions]
      if (wantsKind("decision")) analysis.decisions.forEach((d, idx) => desiredDocs.push({
        entityKind: "decision", entityId: `${s.id}|${idx}|${sha256Hex(d).slice(0, 12)}`, uri: `hm://decision/${s.id}/${idx}`,
        sessionId: s.id, parentSessionId: s.parent_id, symbolOrPath: s.root_id || s.id, ftsSymbolOrPath: s.root_id || s.id,
        blobRef: null, title: cleanExcerpt(d, 96), snippet: cleanExcerpt(d, 160), body: `${d} ${expandCompoundBoundaryTokens(d)}`, updatedAt,
      }))
      for (const d of delegationsByParent.get(s.id) ?? []) {
        if (!d.description) continue
        const turn = turnByKey.get(d.call_id) ?? (d.child_session ? turnByKey.get(d.child_session) : undefined)
        const outcomeTag = turn ? `${d.status ?? "completed"} · reported=${turn.reported_outcome ?? "succeeded"} -> verified=${turn.verified_outcome}` : `${d.status ?? "unknown"}`
        decisionList.push(`${d.harness ?? "opencode"}:${d.agent ?? "subagent"} (${d.mode ?? "spawn"}) -> ${d.description} [${outcomeTag}]`)
        if (wantsKind("delegation")) desiredDocs.push({
          entityKind: "delegation", entityId: `${s.id}|${d.call_id}`, uri: `hm://delegation/${s.id}/${d.call_id}`,
          sessionId: s.id, parentSessionId: s.parent_id, symbolOrPath: d.child_session ?? d.call_id, ftsSymbolOrPath: d.child_session ?? d.call_id,
          blobRef: null, title: cleanExcerpt(d.description, 96), snippet: cleanExcerpt(`${d.description} [${outcomeTag}]`, 160),
          body: `${d.description} ${expandCompoundBoundaryTokens(d.description)} ${d.agent ?? ""} ${d.harness ?? ""} ${d.tool ?? ""} ${outcomeTag}`, updatedAt,
        })
      }

      const headlineBase = s.title?.trim() || compactPivots[0]?.excerpt || `${s.harness ?? "opencode"}:${s.agent ?? "session"}`
      const headline = s.depth === 0 ? `[Root · ${s.agent ?? "ultra"}] ${headlineBase}` : `[Child · ${s.harness ?? "opencode"}/${s.agent ?? "subagent"}] ${headlineBase}`
      if (wantsKind("session_digest")) desiredDocs.push({
        entityKind: "session_digest", entityId: s.id, uri: `hm://session/${s.id}`, sessionId: s.id, parentSessionId: s.parent_id,
        symbolOrPath: s.root_id || s.id, ftsSymbolOrPath: s.root_id || s.id, blobRef: compactPivots[0]?.blob_ref ?? null,
        title: headline, snippet: cleanExcerpt(`${headline} · ${analysis.verificationState}`, 160),
        body: `${headline} ${expandCompoundBoundaryTokens(headline)} ${analysis.verificationState}`, updatedAt,
      })
      if (wantsKind("touched_file")) for (const fp of analysis.touchedFiles) desiredDocs.push({
        entityKind: "touched_file", entityId: `${s.id}|${fp}`, uri: `hm://file/${fp}`, sessionId: s.id, parentSessionId: s.parent_id,
        symbolOrPath: fp, ftsSymbolOrPath: fp, blobRef: null, title: fp, snippet: `${fp} (${headline})`,
        body: `${fp} ${expandCompoundBoundaryTokens(fp)} ${headline}`, updatedAt,
      })

      sessionWrites.push({
        sessionId: s.id, rootId: s.root_id, headline, verificationState: analysis.verificationState,
        compactPivots, touchedFiles: analysis.touchedFiles, decisionList, pivotInserts, updatedAt,
        watermarkSha: sha256Hex(JSON.stringify({ headline, v: analysis.verificationState, compactPivots, touchedFiles: analysis.touchedFiles, decisionList })),
      })
    }
  }

  collectCrossLayerDocs({
    db, tables, allTurns, sessionUpdatedById: new Map(sessionRows.map((s) => [s.id, s.t_updated ?? s.t_created ?? 0])),
    archiveDir, shouldSinkBlobs, sessionFilter, wantsKind, scannedKinds, desiredDocs,
  })

  let ftsInserted = 0; let ftsUpdated = 0; let ftsDeleted = 0; let skippedUnchanged = 0
  const byKind: Record<RecallEntityKind, number> = {
    delegation_turn: 0, trajectory_item: 0, session_digest: 0, intent_pivot: 0,
    code_symbol: 0, governance_doc: 0, kb_error_pattern: 0, delegation: 0, decision: 0, touched_file: 0,
  }

  runImmediateTx(db, () => {
    const getWm = db.query("SELECT content_sha256 FROM digest_session_watermark WHERE session_id = ?")
    const putWm = db.query("INSERT OR REPLACE INTO digest_session_watermark (session_id, content_sha256, updated_at) VALUES (?, ?, ?)")
    const upsertDigest = db.query("INSERT OR REPLACE INTO session_semantic_digest (session_id, root_id, headline, intent_pivots_json, touched_files_json, key_decisions_json, verification_state) VALUES (?, ?, ?, ?, ?, ?, ?)")
    const delPivots = db.query("DELETE FROM intent_pivot WHERE session_id = ?")
    const insPivot = db.query("INSERT INTO intent_pivot (session_id, message_id, seq, t, prompt_excerpt, blob_ref, prompt_blob_ref, pivot_kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    const insMsg = tables.has("message") ? db.query("INSERT OR IGNORE INTO message (session_id, seq, id, kind, t, agent, model_id, tok_in, tok_out) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)") : null

    for (const sw of sessionWrites) {
      if ((getWm.get(sw.sessionId) as { content_sha256: string } | null)?.content_sha256 === sw.watermarkSha) continue
      upsertDigest.run(sw.sessionId, sw.rootId, sw.headline, JSON.stringify(sw.compactPivots), JSON.stringify(sw.touchedFiles), JSON.stringify(sw.decisionList), sw.verificationState)
      delPivots.run(sw.sessionId)
      for (const p of sw.pivotInserts) {
        insMsg?.run(sw.sessionId, p.seq, p.message_id, "user", p.t, null, null, null, null)
        insPivot.run(sw.sessionId, p.message_id, p.seq, p.tIso, p.excerpt, p.blobRef, p.blobRef, p.pivotKind)
      }
      putWm.run(sw.sessionId, sw.watermarkSha, sw.updatedAt)
    }

    if (tables.has("session") && !sessionFilter) {
      db.query("DELETE FROM session_semantic_digest WHERE session_id NOT IN (SELECT id FROM session)").run()
      db.query("DELETE FROM intent_pivot WHERE session_id NOT IN (SELECT id FROM session)").run()
      db.query("DELETE FROM digest_session_watermark WHERE session_id NOT IN (SELECT id FROM session)").run()
    }

    const existingEntries = db.query("SELECT entity_kind, entity_id, session_id, parent_session_id, content_sha256, fts_rowid FROM substrate_fts_entry").all() as Array<{ entity_kind: RecallEntityKind; entity_id: string; session_id: string; parent_session_id: string | null; content_sha256: string; fts_rowid: number }>
    if (existingEntries.length === 0) {
      if (sessionFilter) {
        const ids = [...sessionFilter]
        db.query(`DELETE FROM substrate_fts WHERE session_id IN (${ids.map(() => "?").join(",")}) AND rowid NOT IN (SELECT fts_rowid FROM substrate_fts_entry)`).run(...ids)
      } else {
        db.query("DELETE FROM substrate_fts WHERE rowid NOT IN (SELECT fts_rowid FROM substrate_fts_entry)").run()
      }
    }
    const existingByKey = new Map(existingEntries.map((e) => [`${e.entity_kind}\0${e.entity_id}`, e]))
    const delFtsByRowid = db.query("DELETE FROM substrate_fts WHERE rowid = ?")
    const insFts = db.query("INSERT INTO substrate_fts (session_id, kind, symbol_or_path, body) VALUES (?, ?, ?, ?)")
    const upsertEntry = db.query("INSERT OR REPLACE INTO substrate_fts_entry (entity_kind, entity_id, uri, session_id, parent_session_id, symbol_or_path, blob_ref, title, snippet, content_sha256, fts_rowid, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    const delEntry = db.query("DELETE FROM substrate_fts_entry WHERE entity_kind = ? AND entity_id = ?")

    const seenKeys = new Set<string>()
    for (const doc of desiredDocs) {
      const key = `${doc.entityKind}\0${doc.entityId}`
      seenKeys.add(key)
      byKind[doc.entityKind] += 1
      const contentSha = sha256Hex(JSON.stringify([doc.sessionId, doc.parentSessionId, doc.uri, doc.ftsSymbolOrPath, doc.blobRef, doc.title, doc.snippet, doc.body]))
      const prev = existingByKey.get(key)
      if (prev && prev.content_sha256 === contentSha) { skippedUnchanged += 1; continue }
      if (prev) { delFtsByRowid.run(prev.fts_rowid); ftsUpdated += 1 } else { ftsInserted += 1 }
      const ftsRowid = Number(insFts.run(doc.sessionId, doc.entityKind, doc.ftsSymbolOrPath, doc.body).lastInsertRowid)
      upsertEntry.run(doc.entityKind, doc.entityId, doc.uri, doc.sessionId, doc.parentSessionId, doc.symbolOrPath, doc.blobRef, doc.title, doc.snippet, contentSha, ftsRowid, doc.updatedAt)
    }

    for (const [key, prev] of existingByKey.entries()) {
      if (seenKeys.has(key) || !scannedKinds.has(prev.entity_kind)) continue
      if (sessionFilter && !((prev.session_id.length > 0 && sessionFilter.has(prev.session_id)) || (prev.parent_session_id !== null && sessionFilter.has(prev.parent_session_id)))) continue
      delFtsByRowid.run(prev.fts_rowid)
      delEntry.run(prev.entity_kind, prev.entity_id)
      ftsDeleted += 1
    }
  })

  return {
    sessionsIndexed: sessionRows.length,
    intentPivotsIndexed: (db.query("SELECT COUNT(*) AS c FROM intent_pivot").get() as { c: number } | null)?.c ?? 0,
    ftsRowsIndexed: (db.query("SELECT COUNT(*) AS c FROM substrate_fts_entry").get() as { c: number } | null)?.c ?? 0,
    ftsInserted, ftsUpdated, ftsDeleted, skippedUnchanged, byKind,
    ...(db.filename ? { dbPath: db.filename } : {}),
  }
}

export const materializeSemanticDigests = (db: Database, options: MaterializeSemanticDigestsOptions = {}): MaterializeSemanticDigestsReport =>
  syncIncrementalFtsIndex(db, options)

export function buildSemanticDigestIndex(options: BuildIndexOptions): {
  readonly dbPath: string; readonly sessionsIndexed: number; readonly intentPivotsIndexed: number; readonly ftsRowsIndexed: number
} {
  const { sourceArchiveDir, targetDbPath, exportedFixturePaths = [] } = options
  mkdirSync(dirname(targetDbPath), { recursive: true })
  for (const suffix of ["", "-wal", "-shm"]) if (existsSync(`${targetDbPath}${suffix}`)) rmSync(`${targetDbPath}${suffix}`)
  copyFileSync(join(sourceArchiveDir, "index.sqlite"), targetDbPath)
  const db = new Database(targetDbPath)
  try {
    db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;")
    const report = syncIncrementalFtsIndex(db, { archiveDir: sourceArchiveDir, exportJsonPaths: exportedFixturePaths })
    db.exec("PRAGMA wal_checkpoint(TRUNCATE);")
    return { dbPath: targetDbPath, sessionsIndexed: report.sessionsIndexed, intentPivotsIndexed: report.intentPivotsIndexed, ftsRowsIndexed: report.ftsRowsIndexed }
  } finally {
    db.close()
  }
}
