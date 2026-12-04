import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import type { Database } from "bun:sqlite"
import {
  computeDiskSliceSha,
  estimateTokens,
  normalizeRepoPath,
  resolveDiskPath,
  sha256Hex,
} from "./archive/primitives.ts"
import {
  collectTypeScriptFiles,
  filterAstSkeletonSymbols,
  renderAstSkeleton,
  skeletonizeFile,
  skeletonizeSource,
  type SymbolKind,
} from "./honeycomb/ast-skeleton.ts"
import { listDeadLetterEffects } from "./honeycomb/outbox-repo.ts"
import { openReadOnlyIndexDatabase } from "./honeycomb/schema-ddl.ts"
import type {
  SubstrateCentralFileSummary,
  SubstrateMudballHotspotSummary,
  SubstrateSnapshotOutput,
  SubstrateTokenEconomicsSummary,
} from "./rpc.ts"
import { isFreshOrSliceStatus, isSliceStatus, shortBlobRef } from "./viewports/continuity.ts"
import { queryVibeNavigation } from "./viewports/semantic-digest.ts"

export type OutputFormat = "markdown" | "json" | "both"

const SYMBOL_KINDS = new Set<SymbolKind>(["function", "class", "interface", "type", "const", "enum", "method", "property"])
const toSymbolKind = (raw: string): SymbolKind => (SYMBOL_KINDS.has(raw as SymbolKind) ? (raw as SymbolKind) : "const")

export function boundMarkdownToTokens(
  input: string | readonly string[],
  maxTokens: number,
): { readonly markdown: string; readonly tokens: number; readonly truncated: boolean } {
  const maxChars = Math.max(1, Math.floor(maxTokens) * 4)
  const lines = typeof input === "string" ? input.split("\n") : input
  const kept: string[] = []
  let used = 0
  let truncated = false
  for (const line of lines) {
    const sep = kept.length === 0 ? 0 : 1
    if (used + sep + line.length <= maxChars) {
      kept.push(line)
      used += sep + line.length
      continue
    }
    truncated = true
    const rem = maxChars - used - sep
    if (kept.length === 0) kept.push(maxChars <= 1 ? line.slice(0, maxChars) : `${line.slice(0, maxChars - 1)}…`)
    else if (rem >= 16) kept.push(`${line.slice(0, rem - 1)}…`)
    break
  }
  const markdown = kept.join("\n")
  return { markdown, tokens: estimateTokens(markdown), truncated }
}

export class ValidationError extends Error {
  readonly code = "VALIDATION_ERROR" as const
  readonly field?: string
  readonly details?: Readonly<Record<string, unknown>>

  constructor(message: string, options?: { readonly field?: string; readonly details?: Readonly<Record<string, unknown>> }) {
    super(message)
    this.name = "ValidationError"
    this.field = options?.field
    this.details = options?.details
  }
}

export function withReadOnlyIndexDb<T>(indexDbPath: string, fn: (db: Database | null) => T): T {
  if (!indexDbPath || !existsSync(indexDbPath)) return fn(null)
  const db = openReadOnlyIndexDatabase(indexDbPath)
  try {
    return fn(db)
  } finally {
    db.close()
  }
}

export function hasTable(db: Database | null, tableName: string): boolean {
  if (!db) return false
  try {
    return Boolean(db.query("SELECT 1 FROM sqlite_master WHERE type IN ('table','view') AND name = ? LIMIT 1").get(tableName))
  } catch {
    return false
  }
}

export function safeQueryAll<T>(db: Database | null, sql: string, ...params: (string | number | null)[]): T[] {
  if (!db) return []
  try {
    return db.query(sql).all(...params) as T[]
  } catch {
    return []
  }
}

export function safeQueryGet<T>(db: Database | null, sql: string, ...params: (string | number | null)[]): T | null {
  if (!db) return null
  try {
    return (db.query(sql).get(...params) as T | null) ?? null
  } catch {
    return null
  }
}

export function safeScalarCount(db: Database | null, sql: string, ...params: (string | number | null)[]): number {
  const row = safeQueryGet<{ c?: number }>(db, sql, ...params)
  return typeof row?.c === "number" ? row.c : 0
}

export function resolveSessionIdReadOnly(db: Database | null, explicit?: string | null, hookSessionID?: string | null): string {
  if (typeof explicit === "string" && explicit.trim().length > 0) return explicit.trim()
  if (typeof hookSessionID === "string" && hookSessionID.trim().length > 0) return hookSessionID.trim()
  if (hasTable(db, "session")) {
    const root = safeQueryGet<{ id?: string }>(db, "SELECT id FROM session WHERE depth = 0 ORDER BY COALESCE(t_updated,t_created,0) DESC, id ASC LIMIT 1")
    if (root?.id) return root.id
    const anyRow = safeQueryGet<{ id?: string }>(db, "SELECT id FROM session ORDER BY COALESCE(t_updated,t_created,0) DESC, id ASC LIMIT 1")
    if (anyRow?.id) return anyRow.id
  }
  return "unknown"
}

export interface LiveFileReadRow {
  readonly path: string
  readonly normalizedPath: string
  readonly lineRange: string
  readonly stalenessStatus: string
  readonly blobRef: string
}

export function computeLiveFileReadRows(db: Database | null, sessionID: string, canonicalRoot?: string): readonly LiveFileReadRow[] {
  if (!hasTable(db, "file_read_ledger")) return []
  const rows = safeQueryAll<{
    path: string; normalized_path?: string; line_range?: string
    start_line?: number | null; end_line?: number | null; total_lines?: number | null
    is_truncated?: number | null; slice_sha?: string | null; read_blob_sha?: string | null
    blob_sha?: string | null; staleness_status?: string | null
  }>(
    db,
    "SELECT path, normalized_path, line_range, start_line, end_line, total_lines, is_truncated, slice_sha, read_blob_sha, blob_sha, staleness_status FROM file_read_ledger WHERE session_id = ? ORDER BY read_seq ASC, path ASC",
    sessionID,
  )
  return rows.map((r) => {
    const normPath = r.normalized_path || (canonicalRoot ? normalizeRepoPath(r.path, canonicalRoot) : r.path)
    const recordedSha = r.slice_sha || r.read_blob_sha || r.blob_sha || ""
    let lineRange = r.line_range || "L1-L1"
    let stalenessStatus = r.staleness_status || "FRESH — DO NOT REREAD"
    if (canonicalRoot && recordedSha) {
      const absPath = resolveDiskPath(r.path, canonicalRoot)
      if (existsSync(absPath)) {
        const recon = computeDiskSliceSha(absPath, {
          startLine: r.start_line ?? 1,
          endLine: r.end_line ?? r.total_lines ?? 1,
          totalLines: r.total_lines ?? null,
          isTruncated: Boolean(r.is_truncated),
          sliceSha: recordedSha.replace(/^blob:/, ""),
          rawBlobSha: r.blob_sha?.replace(/^blob:/, "") ?? null,
        })
        stalenessStatus = recon.stalenessStatus
        lineRange = recon.lineRange
      }
    }
    return { path: r.path, normalizedPath: normPath, lineRange, stalenessStatus, blobRef: shortBlobRef(recordedSha || r.path) }
  })
}

export function buildCompactionPacketReadOnly(
  db: Database | null,
  options: { readonly sessionID?: string; readonly hookSessionID?: string; readonly canonicalRoot?: string; readonly maxTokens?: number } = {},
): { readonly sessionID: string; readonly markdown: string; readonly tokens: number; readonly budgetTokens: number; readonly indexed: boolean; readonly truncated: boolean } {
  const budgetTokens = Math.max(1, Math.floor(options.maxTokens ?? 1200))
  const sessionID = resolveSessionIdReadOnly(db, options.sessionID, options.hookSessionID)
  if (!db) {
    const bounded = boundMarkdownToTokens([
      `## Substrate Continuity · Headline & Gate · \`${sessionID}\``,
      "- **Status:** Unindexed cold workspace (`index.sqlite` absent; run `substrate sync` or wait for idle sync).",
      "",
      "### Working-Memory Manifest",
      "- No indexed files yet.",
    ], budgetTokens)
    return { sessionID, markdown: bounded.markdown, tokens: bounded.tokens, budgetTokens, indexed: false, truncated: bounded.truncated }
  }

  const sess = safeQueryGet<{ title?: string }>(db, "SELECT title FROM session WHERE id = ? LIMIT 1", sessionID)
  const digest = safeQueryGet<{ headline?: string; verification_state?: string }>(db, "SELECT headline, verification_state FROM session_semantic_digest WHERE session_id = ? LIMIT 1", sessionID)
  const files = computeLiveFileReadRows(db, sessionID, options.canonicalRoot)
  const pivots = safeQueryAll<{ seq: number; pivot_kind: string; prompt_excerpt: string; blob_ref: string }>(
    db, "SELECT seq, pivot_kind, prompt_excerpt, blob_ref FROM intent_pivot WHERE session_id = ? ORDER BY seq ASC LIMIT 6", sessionID,
  )
  const chains = safeQueryAll<{ chain_id: string; finding_id: string; target_path: string; verification_command: string | null; verification_exit_code: number | null; staleness_status: string }>(
    db, "SELECT chain_id, finding_id, target_path, verification_command, verification_exit_code, staleness_status FROM provenance_chain WHERE root_session_id = ? OR session_id = ? ORDER BY chain_id ASC LIMIT 6",
    sessionID, sessionID,
  )
  const topFiles = safeQueryAll<{ path: string; loc: number }>(db, "SELECT path, loc FROM code_file ORDER BY pagerank DESC, loc DESC LIMIT 5")

  const lines: string[] = [
    `## Substrate Continuity · Headline & Gate · \`${sessionID}\``,
    `- **Headline:** ${digest?.headline || sess?.title || `Session ${sessionID}`}`,
    `- **Gate:** \`${digest?.verification_state || "in_progress_or_unverified"}\``,
    "",
    `### Working-Memory Manifest (${files.length} files)`,
    ...(files.length > 0
      ? files.slice(0, 12).map((f) => `- \`${f.normalizedPath}\` (${f.lineRange}) · **${f.stalenessStatus}** · \`${f.blobRef}\``)
      : ["- No tracked files in ledger."]),
  ]
  if (pivots.length > 0) {
    lines.push("", `### Intent Pivots (${pivots.length})`)
    for (const p of pivots) lines.push(`- \`seq=${p.seq}\` [${p.pivot_kind}] ${p.prompt_excerpt.slice(0, 120)} (\`${shortBlobRef(p.blob_ref)}\`)`)
  }
  if (chains.length > 0) {
    lines.push("", `### Provenance (${chains.length})`)
    for (const c of chains) {
      lines.push(`- \`${c.finding_id || c.chain_id}\` \`${c.target_path}\` · ${c.staleness_status}${c.verification_command ? ` (\`${c.verification_command}\` exit=${c.verification_exit_code ?? "?"})` : ""}`)
    }
  }
  if (topFiles.length > 0) {
    lines.push("", "### Structural Entrypoints", ...topFiles.map((f) => `- \`${f.path}\` (${f.loc} LOC)`))
  }

  const bounded = boundMarkdownToTokens(lines, budgetTokens)
  return { sessionID, markdown: bounded.markdown, tokens: bounded.tokens, budgetTokens, indexed: true, truncated: bounded.truncated }
}

export function renderProvenanceReadOnly(db: Database | null, sessionID: string, canonicalRoot?: string): string {
  if (!db) return `## Provenance & Staleness Report · \`${sessionID}\`\nWorkspace unindexed (\`index.sqlite\` absent; run \`substrate sync\`).`
  const files = computeLiveFileReadRows(db, sessionID, canonicalRoot)
  const chains = safeQueryAll<{
    chain_id: string; finding_id: string; finding_summary: string; target_path: string
    verification_command: string | null; verification_exit_code: number | null
    disk_blob_sha: string | null; repair_blob_sha: string | null; staleness_status: string
  }>(
    db,
    "SELECT chain_id, finding_id, finding_summary, target_path, verification_command, verification_exit_code, disk_blob_sha, repair_blob_sha, staleness_status FROM provenance_chain WHERE root_session_id = ? OR session_id = ? ORDER BY chain_id ASC",
    sessionID, sessionID,
  )
  const lines = [`## Provenance & Staleness Report · \`${sessionID}\``, "", `### Provenance Chains (${chains.length})`]
  if (chains.length === 0) lines.push("- No provenance chains recorded.")
  for (const c of chains) {
    let status = c.staleness_status
    if (canonicalRoot && c.target_path && (c.repair_blob_sha || c.disk_blob_sha)) {
      const abs = resolveDiskPath(c.target_path, canonicalRoot)
      if (existsSync(abs)) {
        const expected = (c.repair_blob_sha || c.disk_blob_sha || "").replace(/^blob:/, "")
        if (expected && sha256Hex(readFileSync(abs)) !== expected) status = "STALE (modified since verification)"
      }
    }
    lines.push(`- **${c.finding_id || c.chain_id}** · \`${c.target_path}\` · ${status} — ${c.finding_summary || "verified change"}${c.verification_command ? ` (\`${c.verification_command}\` exit=${c.verification_exit_code ?? "?"})` : ""}`)
  }
  lines.push("", `### File Read Ledger (${files.length})`)
  if (files.length === 0) lines.push("- No file reads tracked.")
  for (const f of files) lines.push(`- \`${f.normalizedPath}\` (${f.lineRange}) · **${f.stalenessStatus}** · \`${f.blobRef}\``)
  return lines.join("\n")
}

export function renderTimelineReadOnly(db: Database | null, sessionID: string): string {
  if (!db) return `## Intent Pivot Timeline · \`${sessionID}\`\nNo indexed timeline yet (cold workspace).`
  const digest = safeQueryGet<{ headline?: string; verification_state?: string }>(db, "SELECT headline, verification_state FROM session_semantic_digest WHERE session_id = ? LIMIT 1", sessionID)
  const pivots = safeQueryAll<{ seq: number; pivot_kind: string; prompt_excerpt: string; blob_ref: string }>(
    db, "SELECT seq, pivot_kind, prompt_excerpt, blob_ref FROM intent_pivot WHERE session_id = ? ORDER BY seq ASC", sessionID,
  )
  return [
    `## Intent Pivot Timeline · \`${sessionID}\` (${pivots.length} pivots)`,
    `**Headline:** ${digest?.headline ?? sessionID} | **Gate:** \`${digest?.verification_state ?? "unknown"}\``,
    ...(pivots.length > 0 ? pivots.map((p) => `- \`seq=${p.seq}\` [${p.pivot_kind}] ${p.prompt_excerpt} (\`${shortBlobRef(p.blob_ref)}\`)`) : ["- No intent pivots recorded."]),
  ].join("\n")
}

export function renderStatusReadOnly(
  db: Database | null,
  sessionID: string,
  options: { readonly canonicalRoot?: string; readonly maxTokens?: number } = {},
): { readonly markdown: string; readonly indexed: boolean; readonly deadLetterCount: number } {
  if (!db) {
    return {
      indexed: false,
      deadLetterCount: 0,
      markdown: `## Substrate Status · \`${sessionID}\`\n- **Index:** uninitialized (\`index.sqlite\` absent; read-only cold state)\n- **Action:** Run \`substrate sync\` or wait for idle background sync.`,
    }
  }
  const pkt = buildCompactionPacketReadOnly(db, { sessionID, canonicalRoot: options.canonicalRoot, maxTokens: options.maxTokens ?? 900 })
  const deadLetters = listDeadLetterEffects(db, { limit: 5 })
  const warn = deadLetters.length > 0 ? `\n\n> **Outbox Warning:** ${deadLetters.length} dead-letter effect(s) pending inspection.` : ""
  return { indexed: true, deadLetterCount: deadLetters.length, markdown: `${pkt.markdown}${warn}` }
}

export function renderRecallSearchReadOnly(
  db: Database | null,
  query: string,
  options: {
    readonly limit?: number
    readonly maxTokens?: number
    readonly sessionID?: string
    readonly activeSessionID?: string
    readonly scope?: "session" | "project" | "all-projects"
  } = {},
): { readonly markdown: string; readonly matchedCount: number; readonly indexed: boolean; readonly truncated: boolean } {
  const maxTokens = Math.max(1, Math.floor(options.maxTokens ?? 600))
  const filterSessionID = options.sessionID?.trim() || undefined
  if (!db || !hasTable(db, "substrate_fts") || !hasTable(db, "session_semantic_digest")) {
    const out = boundMarkdownToTokens([`## Recall Search · \`0\` matches`, `No indexed session digests available for "${query}".`], maxTokens)
    return { indexed: Boolean(db), matchedCount: 0, markdown: out.markdown, truncated: out.truncated }
  }
  const resolveRoot = (sid: string): string =>
    safeQueryGet<{ root_id?: string }>(db, "SELECT COALESCE(root_id, id) AS root_id FROM session WHERE id = ? LIMIT 1", sid)?.root_id ?? sid
  const targetRootID = filterSessionID ? resolveRoot(filterSessionID) : undefined
  try {
    const nav = queryVibeNavigation(db, query, {
      limit: targetRootID ? 50 : (options.limit ?? 5),
      maxTokens,
      activeRootSessionID: targetRootID ?? (options.activeSessionID ? resolveRoot(options.activeSessionID) : undefined),
    })
    if (targetRootID) {
      const match = nav.candidates.find((c) => c.sessionId === targetRootID)
      if (!match) {
        const out = boundMarkdownToTokens([`## Recall Search · \`0\` matches`, `No matches in session \`${filterSessionID}\` for "${query}".`], maxTokens)
        return { markdown: out.markdown, matchedCount: 0, indexed: true, truncated: out.truncated }
      }
      const pivots = safeQueryAll<{ seq: number; pivot_kind: string; prompt_excerpt: string }>(
        db, "SELECT seq, pivot_kind, prompt_excerpt FROM intent_pivot WHERE session_id = ? ORDER BY seq ASC LIMIT 5", targetRootID,
      )
      const lines = [
        `## Recall Search · \`${match.sessionId}\` (session-scoped)`,
        `**Headline:** ${match.headline} | **Gate:** \`${match.verificationState}\``,
        `- **Score:** coverage=${match.matchedTokenCount}/${match.queryTokenCount} (${Math.round(match.tokenCoverage * 100)}%) | score=${match.score.toFixed(2)}`,
        ...pivots.map((p) => `- \`seq=${p.seq}\` [${p.pivot_kind}] ${p.prompt_excerpt.slice(0, 80)}`),
      ]
      const out = boundMarkdownToTokens(lines, maxTokens)
      return { markdown: out.markdown, matchedCount: 1, indexed: true, truncated: out.truncated }
    }
    const out = boundMarkdownToTokens(nav.markdown, maxTokens)
    return { markdown: out.markdown, matchedCount: nav.candidates.length, indexed: true, truncated: out.truncated }
  } catch {
    const rows = targetRootID
      ? safeQueryAll<{ session_id: string; headline: string; verification_state: string }>(
          db, "SELECT session_id, headline, verification_state FROM session_semantic_digest WHERE session_id = ? AND lower(headline) LIKE ? LIMIT ?", targetRootID, `%${query.toLowerCase()}%`, options.limit ?? 5,
        )
      : safeQueryAll<{ session_id: string; headline: string; verification_state: string }>(
          db, "SELECT session_id, headline, verification_state FROM session_semantic_digest WHERE lower(headline) LIKE ? LIMIT ?", `%${query.toLowerCase()}%`, options.limit ?? 5,
        )
    const lines = [`## Recall Search · \`${rows.length}\` matches`, ...(rows.length > 0 ? rows.map((r) => `- \`${r.session_id}\` · ${r.headline} (\`${r.verification_state}\`)`) : [`No matches for "${query}".`])]
    const out = boundMarkdownToTokens(lines, maxTokens)
    return { markdown: out.markdown, matchedCount: rows.length, indexed: true, truncated: out.truncated }
  }
}

export function buildSubstrateSnapshotFromDb(
  db: Database | null,
  options: { readonly projectRoot: string; readonly archiveDir: string; readonly indexDbPath: string; readonly sessionID?: string },
): SubstrateSnapshotOutput {
  const { projectRoot, archiveDir, indexDbPath } = options
  const resolvedSessionID = resolveSessionIdReadOnly(db, options.sessionID)
  const sessRow = safeQueryGet<{ title?: string }>(db, "SELECT title FROM session WHERE id = ? LIMIT 1", resolvedSessionID)
  const digestRow = safeQueryGet<{ headline?: string; verification_state?: string }>(db, "SELECT headline, verification_state FROM session_semantic_digest WHERE session_id = ? LIMIT 1", resolvedSessionID)
  const fileRows = computeLiveFileReadRows(db, resolvedSessionID, projectRoot)
  const freshFiles = fileRows.filter((f) => isFreshOrSliceStatus(f.stalenessStatus) && !isSliceStatus(f.stalenessStatus)).length
  const sliceFiles = fileRows.filter((f) => isSliceStatus(f.stalenessStatus)).length
  const staleFiles = fileRows.filter((f) => !isFreshOrSliceStatus(f.stalenessStatus)).length
  const staleAlerts = fileRows
    .filter((f) => !isFreshOrSliceStatus(f.stalenessStatus) || isSliceStatus(f.stalenessStatus))
    .map((f) => ({ path: f.path, lineRange: f.lineRange, status: f.stalenessStatus }))

  const recentPivots = safeQueryAll<{ seq: number; pivot_kind: string; prompt_excerpt: string; blob_ref: string }>(
    db, "SELECT seq, pivot_kind, prompt_excerpt, blob_ref FROM intent_pivot WHERE session_id = ? ORDER BY seq DESC LIMIT 5", resolvedSessionID,
  ).map((p) => ({ seq: p.seq, pivotKind: p.pivot_kind, excerpt: p.prompt_excerpt, blobRef: shortBlobRef(p.blob_ref) }))

  const codeFiles = safeQueryAll<{ path: string; loc: number; raw_tokens: number; skeleton_tokens: number; pagerank: number }>(
    db, "SELECT path, loc, raw_tokens, skeleton_tokens, pagerank FROM code_file ORDER BY pagerank DESC, loc DESC, path ASC",
  )
  const edges = safeQueryAll<{ from_path: string; to_path: string }>(db, "SELECT from_path, to_path FROM code_import_edge")
  const inDeg = new Map<string, number>()
  const outDeg = new Map<string, number>()
  for (const e of edges) {
    if (e.from_path === e.to_path) continue
    outDeg.set(e.from_path, (outDeg.get(e.from_path) ?? 0) + 1)
    inDeg.set(e.to_path, (inDeg.get(e.to_path) ?? 0) + 1)
  }
  const allSyms = safeQueryAll<{
    path: string; name: string; kind: string; start_line: number; end_line: number; signature: string; exported: number; depth: number
  }>(db, "SELECT path, name, kind, start_line, end_line, signature, exported, depth FROM code_symbol ORDER BY path ASC, start_line ASC")

  const symsByPath = new Map<string, typeof allSyms>()
  const mudballHotspots: SubstrateMudballHotspotSummary[] = []
  for (const s of allSyms) {
    const list = symsByPath.get(s.path) ?? []
    list.push(s)
    symsByPath.set(s.path, list)
    const span = s.end_line - s.start_line + 1
    if (s.depth === 1 && s.kind !== "interface" && s.kind !== "type" && span >= 120) {
      mudballHotspots.push({ kind: "god_symbol", severity: span >= 200 ? "high" : "warn", target: `${s.path}#${s.name}`, detail: `${s.kind} spans ${span} lines [L${s.start_line}-L${s.end_line}]`, metric: `${span}L` })
    }
  }

  let rawTokensTotal = 0
  let skeletonTokensTotal = 0
  for (const f of codeFiles) {
    const skel = Math.max(1, f.skeleton_tokens || Math.ceil(f.loc * 1.2))
    const raw = Math.max(skel, f.raw_tokens || f.loc * 10)
    rawTokensTotal += raw
    skeletonTokensTotal += skel
    if (f.loc >= 600) mudballHotspots.push({ kind: "god_file", severity: f.loc >= 1000 ? "high" : "warn", target: f.path, detail: `${f.loc} LOC`, metric: `${f.loc}L` })
    const deg = (inDeg.get(f.path) ?? 0) + (outDeg.get(f.path) ?? 0)
    if (deg >= 8) mudballHotspots.push({ kind: "high_coupling_hub", severity: deg >= 14 ? "high" : "warn", target: f.path, detail: `in=${inDeg.get(f.path) ?? 0}, out=${outDeg.get(f.path) ?? 0}`, metric: `deg=${deg}` })
  }
  for (const h of safeQueryAll<{ file_a: string; file_b: string; co_commits: number; prob_b_given_a: number }>(
    db, "SELECT file_a, file_b, co_commits, prob_b_given_a FROM git_cochange WHERE has_static_edge = 0 AND co_commits >= 2 ORDER BY co_commits DESC LIMIT 6",
  )) {
    mudballHotspots.push({ kind: "hidden_coupling", severity: h.co_commits >= 4 ? "high" : "warn", target: `${h.file_a} <-> ${h.file_b}`, detail: `${h.co_commits} co-commits without static import`, metric: `${Math.round((h.prob_b_given_a || 0) * 100)}%` })
  }

  const topCentralFiles: SubstrateCentralFileSummary[] = codeFiles.slice(0, 12).map((f) => {
    const fileSyms = symsByPath.get(f.path) ?? []
    return {
      path: f.path, pagerank: f.pagerank, loc: f.loc, inDegree: inDeg.get(f.path) ?? 0, outDegree: outDeg.get(f.path) ?? 0,
      rawTokens: f.raw_tokens, skeletonTokens: f.skeleton_tokens, symbolsCount: fileSyms.length,
      exportedSymbols: fileSyms.filter((s) => s.exported === 1 && s.depth === 1).slice(0, 10).map((s) => ({
        name: s.name, kind: s.kind, startLine: s.start_line, endLine: s.end_line, lineSpan: s.end_line - s.start_line + 1, signature: s.signature,
      })),
    }
  })

  const valRow = safeQueryGet<{ mode: string; step_count: number; watermark_step_index: number; saved_chars: number; saved_tokens: number }>(
    db, "SELECT mode, step_count, watermark_step_index, saved_chars, saved_tokens FROM working_valve_state WHERE session_id = ? LIMIT 1", resolvedSessionID,
  )
  const latestValuation = valRow
    ? { mode: valRow.mode, stepCount: valRow.step_count, watermarkStepIndex: valRow.watermark_step_index, savedChars: valRow.saved_chars, savedTokens: valRow.saved_tokens }
    : null
  const skeletonTokensSaved = Math.max(0, rawTokensTotal - skeletonTokensTotal)
  const tokenEconomics: SubstrateTokenEconomicsSummary = {
    rawTokensTotal, skeletonTokensTotal, skeletonTokensSaved,
    compressionPct: rawTokensTotal > 0 ? Number(((skeletonTokensSaved / rawTokensTotal) * 100).toFixed(1)) : 0,
    valveSavedTokens: latestValuation?.savedTokens ?? 0,
  }

  const verificationState = digestRow?.verification_state || "in_progress_or_unverified"
  const staleChains = safeScalarCount(db, "SELECT COUNT(*) as c FROM provenance_chain WHERE root_session_id = ? AND staleness_status IN ('verified_stale_by_later_touch', 'STALE (modified since read/review — re-verify slice)')", resolvedSessionID)
  const passingReceipts = safeScalarCount(db, "SELECT COUNT(*) as c FROM provenance_chain WHERE root_session_id = ? AND verification_exit_code = 0 AND COALESCE(verification_command,'') != '' AND staleness_status IN ('VERIFIED_FRESH','verified_fresh','SLICE_FRESH')", resolvedSessionID)
  const gateLabel =
    staleFiles > 0 || staleChains > 0
      ? `NEEDS RE-VERIFY (${staleFiles} stale files, ${staleChains} stale chains)`
      : verificationState === "verified_failed_or_blocked" || verificationState === "verified_fail"
        ? "FAILED / BLOCKED"
        : passingReceipts > 0 ? "PASS (all verified files fresh)" : "UNVERIFIED (no passing verification receipt)"

  return {
    projectRoot, archiveDir, indexDbPath, resolvedSessionID,
    sessionTitle: sessRow?.title || digestRow?.headline || `Session ${resolvedSessionID}`,
    verificationState, gateLabel,
    counts: {
      sessions: safeScalarCount(db, "SELECT COUNT(*) as c FROM session"),
      rootSessions: safeScalarCount(db, "SELECT COUNT(*) as c FROM session WHERE depth = 0"),
      delegations: safeScalarCount(db, "SELECT COUNT(*) as c FROM delegation_turn WHERE parent_session_id = ?", resolvedSessionID),
      flaggedDelegations: safeScalarCount(db, "SELECT COUNT(*) as c FROM delegation_turn WHERE parent_session_id = ? AND (verified_outcome IN ('blocked_in_text','tool_error_inside') OR tool_error_count > 0)", resolvedSessionID),
      codeFiles: codeFiles.length, codeSymbols: allSyms.length,
      cochangePairs: safeScalarCount(db, "SELECT COUNT(*) as c FROM git_cochange"),
      hiddenCochangePairs: safeScalarCount(db, "SELECT COUNT(*) as c FROM git_cochange WHERE has_static_edge = 0"),
      freshFiles, sliceFiles, staleFiles,
      activeSkills: safeScalarCount(db, "SELECT COUNT(*) as c FROM skill_load_ledger WHERE session_id = ?", resolvedSessionID),
      provenanceChains: safeScalarCount(db, "SELECT COUNT(*) as c FROM provenance_chain WHERE root_session_id = ?", resolvedSessionID),
      staleChains,
      compactions: safeScalarCount(db, "SELECT COUNT(*) as c FROM compaction WHERE session_id = ?", resolvedSessionID),
    },
    latestValuation, recentPivots, staleAlerts, topCentralFiles, mudballHotspots, tokenEconomics,
    compactionPreview: buildCompactionPacketReadOnly(db, { sessionID: resolvedSessionID, canonicalRoot: projectRoot, maxTokens: 1200 }).markdown,
    updatedAt: new Date().toISOString(),
  }
}

export function renderRepoMapReadOnly(db: Database | null, targetRoot: string, options: { readonly focusPaths?: readonly string[]; readonly budgetTokens?: number } = {}): string {
  const budget = Math.max(80, options.budgetTokens ?? 1000)
  const files = safeQueryAll<{ path: string; loc: number; pagerank: number }>(db, "SELECT path, loc, pagerank FROM code_file ORDER BY pagerank DESC, loc DESC, path ASC LIMIT 40")
  const lines: string[] = []
  if (files.length > 0) {
    const focus = new Set((options.focusPaths ?? []).map((p) => normalizeRepoPath(p, targetRoot)))
    const ordered = focus.size > 0 ? [...files.filter((f) => focus.has(f.path)), ...files.filter((f) => !focus.has(f.path))] : files
    lines.push(`# Tier-1 RepoMap (${ordered.length} indexed files)`)
    for (let i = 0; i < ordered.length; i++) {
      const f = ordered[i]!
      const syms = safeQueryAll<{ name: string; start_line: number; end_line: number }>(db, "SELECT name, start_line, end_line FROM code_symbol WHERE path = ? AND depth = 1 AND exported = 1 ORDER BY start_line ASC LIMIT 6", f.path)
      const row = `${i + 1}. ${f.path} (PR=${f.pagerank.toFixed(4)}, ${f.loc} LOC): ${syms.map((s) => `${s.name}[L${s.start_line}-L${s.end_line}]`).join(", ") || `module[L1-L${f.loc}]`}`
      if (estimateTokens([...lines, row].join("\n")) > budget) break
      lines.push(row)
    }
    return lines.join("\n")
  }
  const diskFiles = collectTypeScriptFiles(targetRoot, "src").slice(0, 20)
  if (diskFiles.length === 0) return `# Tier-1 RepoMap (0 files indexed in ${targetRoot})`
  lines.push(`# Tier-1 RepoMap (${diskFiles.length} live read-only files)`)
  for (let i = 0; i < diskFiles.length; i++) {
    const rel = diskFiles[i]!
    try {
      const skel = skeletonizeFile(targetRoot, rel)
      const syms = skel.symbols.filter((s) => s.exported && s.depth === 1).slice(0, 6).map((s) => `${s.name}[L${s.start_line}-L${s.end_line}]`).join(", ")
      const row = `${i + 1}. ${rel} (${skel.loc} LOC): ${syms || `module[L1-L${skel.loc}]`}`
      if (estimateTokens([...lines, row].join("\n")) > budget) break
      lines.push(row)
    } catch {}
  }
  return lines.join("\n")
}

export function renderSkeletonReadOnly(db: Database | null, targetRoot: string, filePath: string, includePrivate = false): string {
  const norm = normalizeRepoPath(filePath, targetRoot)
  const row = safeQueryGet<{ path: string; loc: number; skeleton_text: string }>(db, "SELECT path, loc, skeleton_text FROM code_file WHERE path = ? LIMIT 1", norm)
  if (row) {
    const syms = safeQueryAll<{
      path: string; name: string; qualified_name: string; kind: string; depth: number; parent_symbol: string | null; exported: number; start_line: number; end_line: number; signature: string
    }>(db, "SELECT path, name, qualified_name, kind, depth, parent_symbol, exported, start_line, end_line, signature FROM code_symbol WHERE path = ? ORDER BY start_line ASC", norm)
    if (syms.length > 0) {
      const mapped = syms.map((s) => ({
        path: s.path, name: s.name, qualified_name: s.qualified_name || s.name, kind: toSymbolKind(s.kind),
        depth: (s.depth === 2 ? 2 : 1) as 1 | 2, parent_symbol: s.parent_symbol, exported: Boolean(s.exported),
        start_line: s.start_line, end_line: s.end_line, signature: s.signature,
      }))
      return renderAstSkeleton({ path: row.path, loc: row.loc, imports: [], symbols: filterAstSkeletonSymbols(mapped, includePrivate) }, { includePrivate })
    }
    return row.skeleton_text
  }
  const abs = resolveDiskPath(filePath, targetRoot)
  return existsSync(abs) ? skeletonizeFile(targetRoot, norm, { includePrivate }).skeletonText : `No indexed AST skeleton found for \`${norm}\`.`
}

export function renderSymbolSliceReadOnly(db: Database | null, targetRoot: string, filePath: string, symbolOrRange: string): string {
  const norm = normalizeRepoPath(filePath, targetRoot)
  const abs = existsSync(path.join(targetRoot, norm)) ? path.join(targetRoot, norm) : resolveDiskPath(filePath, targetRoot)
  if (!existsSync(abs)) return `No symbol slice found for \`${norm}#${symbolOrRange}\`.`
  const source = readFileSync(abs, "utf8")
  const lines = source.split("\n")
  let start = 0
  let end = 0
  let label = symbolOrRange
  const rangeMatch = /^\[?L?(\d+)\s*(?:-|\.\.)\s*L?(\d+)\]?$/i.exec(symbolOrRange.trim())
  if (rangeMatch) {
    start = Math.max(1, Number(rangeMatch[1]))
    end = Math.min(lines.length, Number(rangeMatch[2]))
  } else {
    const row = safeQueryGet<{ start_line: number; end_line: number; qualified_name: string }>(
      db, "SELECT start_line, end_line, qualified_name FROM code_symbol WHERE path = ? AND (qualified_name = ? OR name = ?) ORDER BY depth ASC, start_line ASC LIMIT 1", norm, symbolOrRange, symbolOrRange,
    )
    if (row) {
      start = row.start_line
      end = row.end_line
      label = row.qualified_name || symbolOrRange
    } else {
      const hit = skeletonizeSource(norm, source, { rootDir: targetRoot }).symbols.find((s) => s.qualified_name === symbolOrRange || s.name === symbolOrRange)
      if (!hit) return `No symbol slice found for \`${norm}#${symbolOrRange}\`.`
      start = hit.start_line
      end = hit.end_line
      label = hit.qualified_name
    }
  }
  const clampedEnd = Math.min(lines.length, Math.max(start, end))
  const numbered = Array.from({ length: clampedEnd - start + 1 }, (_, i) => `L${start + i}: ${lines[start + i - 1] ?? ""}`)
  return `// ${norm} [L${start}-L${clampedEnd}] (${label})\n${numbered.join("\n")}`
}

export function renderCoupledReadOnly(db: Database | null, targetRoot: string, filePath: string): string {
  const norm = normalizeRepoPath(filePath, targetRoot)
  const rows = safeQueryAll<{ file_a: string; file_b: string; co_commits: number; prob_a_given_b: number; prob_b_given_a: number; has_static_edge: number }>(
    db, "SELECT file_a, file_b, co_commits, prob_a_given_b, prob_b_given_a, has_static_edge FROM git_cochange WHERE file_a = ? OR file_b = ? ORDER BY co_commits DESC LIMIT 10", norm, norm,
  )
  if (rows.length === 0) return `No temporal co-change couplings found for \`${norm}\`.`
  return [
    `### Temporal Co-Change Couplings · \`${norm}\``,
    ...rows.map((r) => {
      const other = r.file_a === norm ? r.file_b : r.file_a
      const prob = r.file_a === norm ? r.prob_b_given_a : r.prob_a_given_b
      return `- \`${other}\` (co_commits=${r.co_commits}, P=${Math.round(prob * 100)}%${r.has_static_edge === 0 ? ", HIDDEN" : ""})`
    }),
  ].join("\n")
}

export function renderBriefReadOnly(
  db: Database | null,
  targetRoot: string,
  options: { readonly targetPaths: readonly string[]; readonly symbolNames?: readonly string[]; readonly sessionID: string; readonly maxTokens?: number },
): string {
  const budget = Math.max(150, options.maxTokens ?? 1500)
  const targets = options.targetPaths.map((p) => normalizeRepoPath(p, targetRoot))
  const parts = [`# Implementor Viewport Brief · \`${options.sessionID}\``, "", renderRepoMapReadOnly(db, targetRoot, { focusPaths: targets, budgetTokens: Math.floor(budget * 0.35) })]
  for (const t of targets.slice(0, 4)) parts.push("", renderSkeletonReadOnly(db, targetRoot, t))
  for (const sym of options.symbolNames ?? []) {
    for (const t of targets) {
      const slice = renderSymbolSliceReadOnly(db, targetRoot, t, sym)
      if (!slice.startsWith("No symbol slice")) { parts.push("", slice); break }
    }
  }
  const combined = parts.join("\n")
  const maxChars = budget * 4
  return combined.length <= maxChars ? combined : `${combined.slice(0, maxChars - 16)}\n...(truncated)`
}
