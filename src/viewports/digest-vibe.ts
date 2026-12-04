import { existsSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join, resolve, sep } from "node:path"
import type { Database } from "bun:sqlite"
import { estimateTokens } from "../archive/primitives.ts"
import { formatVerificationGateLabel } from "./continuity-queries.ts"

export const INTENT_PIVOT_KINDS = [
  "initial_goal", "course_correction", "approval", "handoff_resume", "prune_or_continuity",
  "followup", "verification_directive", "scope_narrowing", "continuation_after_compaction",
] as const

export type IntentPivotKind = (typeof INTENT_PIVOT_KINDS)[number]
export type PivotKind = IntentPivotKind
export type VerificationState =
  | "verified_passed" | "verified_failed_or_blocked" | "verified_stale_by_later_touch"
  | "completed_report_only" | "in_progress_or_unverified"

export interface ClassifyIntentPivotContext {
  readonly indexInSession?: number; readonly isFirstPrompt?: boolean; readonly isFirstUserPrompt?: boolean
  readonly afterCompaction?: boolean; readonly lastCompactionSeq?: number | null; readonly prevPromptSeq?: number | null
}
export interface IntentPivotRow {
  readonly id?: number; readonly session_id: string; readonly message_id: string; readonly seq: number
  readonly t: string; readonly prompt_excerpt: string; readonly blob_ref: string
  readonly prompt_blob_ref?: string; readonly pivot_kind: IntentPivotKind
}
export interface CompactIntentPivot {
  readonly seq: number; readonly message_id: string; readonly pivot_kind: IntentPivotKind
  readonly excerpt: string; readonly blob_ref: string
}
export interface SessionSemanticDigestRow {
  readonly session_id: string; readonly root_id: string; readonly headline: string
  readonly intent_pivots_json: string; readonly touched_files_json: string
  readonly key_decisions_json: string; readonly verification_state: VerificationState
}
export interface VibeNavigationOptions {
  readonly query?: string; readonly sessionID?: string; readonly rootSessionID?: string
  readonly activeRootSessionID?: string; readonly limit?: number; readonly maxTokens?: number
  readonly maxTokensBudget?: number; readonly maxPivots?: number; readonly maxDelegations?: number
  readonly maxTouchedFiles?: number; readonly maxDecisions?: number
}
export interface VibeNavigationCandidate {
  readonly sessionId: string; readonly session_id: string; readonly headline: string
  readonly verificationState: VerificationState; readonly verification_state: VerificationState
  readonly score: number; readonly combinedScore: number; readonly bestBm25: number
  readonly matchedTokenCount: number; readonly matched_token_count: number
  readonly queryTokenCount: number; readonly query_token_count: number
  readonly tokenCoverage: number; readonly token_coverage: number
  readonly pivotsCount: number; readonly delegationsCount: number
}
export type VibeNavigationMatchedSession = VibeNavigationCandidate
export interface VibeNavigationDigest {
  readonly query: string; readonly total_root_sessions: number; readonly matched_count: number
  readonly matched_root: {
    readonly session_id: string; readonly headline: string; readonly verification_state: VerificationState
    readonly score: number; readonly best_bm25: number; readonly matched_token_count: number
    readonly query_token_count: number; readonly token_coverage: number
  } | null
  readonly intent_pivots: readonly { readonly seq: number; readonly kind: IntentPivotKind; readonly excerpt: string; readonly blob_ref: string }[]
  readonly delegations: readonly {
    readonly child_session: string; readonly harness: string; readonly agent: string
    readonly description: string; readonly status: string; readonly reported_outcome: string; readonly verified_outcome: string
  }[]
  readonly touched_files: readonly string[]; readonly key_decisions: readonly string[]
}
export interface VibeNavigationResult {
  readonly digest: VibeNavigationDigest; readonly markdown: string; readonly matchedRootSessionID: string
  readonly session_id: string; readonly headline: string; readonly verificationState: VerificationState
  readonly score: number; readonly bestBm25: number; readonly matchedTokenCount: number
  readonly queryTokenCount: number; readonly tokenCoverage: number; readonly tokenCount: number
  readonly estimatedTokens: number; readonly totalRootSessions: number
  readonly matchedSessions: readonly VibeNavigationMatchedSession[]; readonly candidates: readonly VibeNavigationCandidate[]
  readonly metrics: {
    readonly markdown_chars: number; readonly markdown_tokens: number; readonly json_chars: number; readonly json_tokens: number
    readonly fts_hits: number; readonly pivots_returned: number; readonly delegations_returned: number
    readonly total_root_sessions: number; readonly matched_root_sessions: number; readonly elapsed_ms: number
  }
}
export interface BenchmarkSummary {
  readonly query: string; readonly samples: number; readonly median_ms: number; readonly min_ms: number; readonly max_ms: number
  readonly markdown_tokens: number; readonly json_tokens: number; readonly matched_root: string; readonly limiter: string
}

const SYNTHETIC_USER_PREFIXES = [
  "<subagent ", "<shell ", "<conversation-checkpoint>",
  "The available project references have changed.", "The server restarted while you were working.",
  "The Code Mode tool catalog has changed.", "The previous response was interrupted.",
] as const

const PIVOT_RULES: readonly { readonly kind: IntentPivotKind; readonly test: (norm: string) => boolean }[] = [
  {
    kind: "continuation_after_compaction",
    test: (norm) =>
      /^(on\s+the\s+same\s+working\s+posture)\b/i.test(norm) ||
      /\b(after\s+compaction|post[- ]compaction|following\s+compaction|compaction\s+checkpoint|compaction\s+packet|compaction\s+summary|resume\s+after\s+compaction|continue\s+after\s+compaction|continuing\s+from\s+compaction|from\s+the\s+compaction|continuation\s+packet)\b/i.test(norm),
  },
  {
    kind: "prune_or_continuity",
    test: (norm) =>
      /^(?:please\s+)?(?:run|call|use|trigger|test|check)?\s*(?:substrate\.valve|context[- ]prune|\/compact|\/substrate-prune)\b/i.test(norm) ||
      (norm.length <= 260 && /\b(prune\s+the\s+context|context[- ]prune|compaction[- ]continuity|context[- ]archive|(persist|perist|export)\s+(this\s+)?(fucking\s+)?(session|sezsion|sessision)|session\s+archive\s+this|archive\.persist|substrate\.valve)\b/i.test(norm)),
  },
  {
    kind: "verification_directive",
    test: (norm) =>
      /\b(run\s+bun\s+test|bun\s+test|bun\s+run\s+typecheck|verify\b|verification\s+gate|check\s+gate|prove\s+it\s+works|run\s+the\s+tests|run\s+tests|7[- ]sample\s+benchmark|validate\s+the\s+gate|search\s+how\s+much\s+tokens\s+you\s+spend)\b/i.test(norm),
  },
  {
    kind: "scope_narrowing",
    test: (norm) =>
      /\b(only\s+do\b|skip\b|out\s+of\s+scope|narrow\s+scope(\s+to)?|narrow\s+to\b|restrict\s+(focus|scope)|write\s+lease\s+only|do\s+not\s+widen|do\s+not\s+expand|stop\s+further\b|stop\/hold\b|limit\s+scope\s+to)\b/i.test(norm),
  },
  {
    kind: "approval",
    test: (norm) =>
      /^(ok|okay|yes|approved|that's it|ship it|proceed|go ahead|lgtm|looks good)\b/i.test(norm) ||
      /\b(you can use (devin|antigravity) for these|explicitly approved|authorized to proceed)\b/i.test(norm),
  },
  {
    kind: "handoff_resume",
    test: (norm) =>
      /^(continue\b|move this session to\b|here is the handoff\b|from the previous persisted session\b|i have reloaded this\b|resume\s+from\b)/i.test(norm) ||
      /\b(point of handoff|continue on from this|pickup from handoff)\b/i.test(norm),
  },
  {
    kind: "course_correction",
    test: (norm) =>
      /\b(wrong position|not asking to|only fucking read|do not keep reading|do not keep probing|do not expanding more|getting nowhere|such disap+ointment|cannot keep delaying|can not keep delaying|dead designs concepts|very obvious error|the devin error is very obvious|should not throw error|wasting tokens|you dont take it literately|stop doing|that is wrong|fix the regression|broken behavior)\b/i.test(norm),
  },
]

const INITIAL_GOAL_FALLBACK_RE =
  /^(initial\s+goal|opening\s+goal|goal\s*:|objective\s*:|mission\s*:|implement\b|build\b|create\b|design\b|deliver\b|phase\s+[a-z0-9.]+|wave\s+\d+)/i

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "can", "do", "for", "from",
  "have", "how", "i", "in", "into", "is", "it", "look", "me", "my", "of", "on",
  "or", "our", "same", "so", "that", "the", "their", "them", "this", "to", "try",
  "up", "use", "we", "what", "where", "with", "you", "your", "exact",
])

export { estimateTokens }

export function isHumanPromptText(text: string): boolean {
  const trimmed = text.trim()
  return trimmed.length > 0 && !SYNTHETIC_USER_PREFIXES.some((prefix) => trimmed.startsWith(prefix))
}

export function expandCompoundBoundaryTokens(text: string): string {
  return text
    .replace(/([a-zA-Z])(\d)/g, "$1 $2")
    .replace(/(\d)([a-zA-Z])/g, "$1 $2")
    .replace(/([a-zA-Z0-9])[-_]+(?=[a-zA-Z0-9])/g, "$1 ")
}

export const expandCompoundTokens = expandCompoundBoundaryTokens
export const expandCompoundTokensForFts = expandCompoundBoundaryTokens

export function cleanExcerpt(text: string, maxChars = 110): string {
  const singleLine = text.replace(/```[\s\S]*?```/g, " [code] ").replace(/\s+/g, " ").trim()
  return singleLine.length <= maxChars ? singleLine : `${singleLine.slice(0, maxChars - 1).trimEnd()}…`
}

export function classifyIntentPivot(text: string, seq = 1, context?: ClassifyIntentPivotContext): IntentPivotKind {
  if (context?.afterCompaction === true) return "continuation_after_compaction"
  if (seq === 0 || context?.indexInSession === 0 || context?.isFirstPrompt === true || context?.isFirstUserPrompt === true) {
    return "initial_goal"
  }
  const norm = text.replace(/\s+/g, " ").trim()
  for (const rule of PIVOT_RULES) if (rule.test(norm)) return rule.kind
  if (seq === 1 && context?.indexInSession === undefined && INITIAL_GOAL_FALLBACK_RE.test(norm)) return "initial_goal"
  if (typeof context?.lastCompactionSeq === "number" && context.lastCompactionSeq > (context.prevPromptSeq ?? 0) && seq > context.lastCompactionSeq) {
    return "continuation_after_compaction"
  }
  return "followup"
}

export const classifyPivotKind = classifyIntentPivot

export function tokenizeVibeQuery(queryText: string): string[] {
  const rawTokens = expandCompoundBoundaryTokens(queryText ?? "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((tok) => tok.length > 0 && !STOP_WORDS.has(tok))
  const unique = [...new Set(rawTokens)]
  const nonSingleDigits = unique.filter((tok) => !/^\d$/.test(tok))
  return nonSingleDigits.length > 0 ? nonSingleDigits : unique
}

export const extractFtsTokens = tokenizeVibeQuery

function hasTable(db: Database, tableName: string): boolean {
  try {
    return Boolean(db.query("SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view') AND name = ? LIMIT 1").get(tableName))
  } catch {
    return false
  }
}

export const HEX_SHA_RE = /^(?:blob:)?([0-9a-f]{12,64})$/i

export function resolveContainedArchivePath(archiveDir: string, relPath: string): string | null {
  if (!archiveDir || !relPath || relPath.trim().length === 0) return null
  const base = resolve(archiveDir)
  const target = resolve(base, relPath)
  return target.startsWith(`${base}${sep}`) ? target : null
}

export function readContainedBlobFile(
  archiveDir: string,
  rawRef: string,
  options?: { readonly maxChars?: number; readonly blobCache?: { files: readonly string[] | null } },
): { readonly text: string; readonly blobRef: string } | null {
  const m = HEX_SHA_RE.exec(rawRef.trim())
  if (!m) return null
  const shaOrPrefix = m[1]!.toLowerCase()
  const blobsDir = resolve(archiveDir, "blobs")
  const direct = resolve(blobsDir, `${shaOrPrefix}.txt`)
  if (!direct.startsWith(`${blobsDir}${sep}`)) return null
  const cap = options?.maxChars
  if (existsSync(direct)) {
    const raw = readFileSync(direct, "utf8")
    return { text: cap !== undefined ? raw.slice(0, cap) : raw, blobRef: `blob:${shaOrPrefix}` }
  }
  if (shaOrPrefix.length < 64 && existsSync(blobsDir)) {
    const cache = options?.blobCache
    const files = cache ? (cache.files ??= readdirSync(blobsDir)) : readdirSync(blobsDir)
    const hit = files.find((f) => f.startsWith(shaOrPrefix) && f.endsWith(".txt"))
    if (hit) {
      const target = resolve(blobsDir, hit)
      if (!target.startsWith(`${blobsDir}${sep}`)) return null
      const raw = readFileSync(target, "utf8")
      return { text: cap !== undefined ? raw.slice(0, cap) : raw, blobRef: `blob:${hit.slice(0, -4)}` }
    }
  }
  return null
}

export function resolvePromptBlob(db: Database, blobRef: string, archiveDir?: string): string | null {
  const m = HEX_SHA_RE.exec(blobRef.trim())
  if (!m) return null
  const normalized = `blob:${m[1]!.toLowerCase()}`
  if (hasTable(db, "substrate_fts")) {
    const row = db
      .query("SELECT body FROM substrate_fts WHERE kind = 'intent_pivot' AND symbol_or_path LIKE ? LIMIT 1")
      .get(`%|${normalized}%`) as { body: string } | null
    if (row?.body) return row.body
  }
  const effArchiveDir = archiveDir ?? (db.filename && db.filename !== ":memory:" ? dirname(db.filename) : undefined)
  return effArchiveDir ? (readContainedBlobFile(effArchiveDir, normalized)?.text ?? null) : null
}

export function renderIntentTimeline(
  db: Database,
  sessionID: string,
  options: { readonly maxPivots?: number; readonly archiveDir?: string } = {},
) {
  const maxPivots = options.maxPivots ?? 25
  const digest = hasTable(db, "session_semantic_digest")
    ? (db.query("SELECT headline, verification_state FROM session_semantic_digest WHERE session_id = ?").get(sessionID) as { headline: string; verification_state: string } | null)
    : null
  const pivots = hasTable(db, "intent_pivot")
    ? (db.query("SELECT id, session_id, message_id, seq, t, prompt_excerpt, blob_ref, pivot_kind FROM intent_pivot WHERE session_id = ? ORDER BY seq ASC LIMIT ?").all(sessionID, maxPivots) as IntentPivotRow[])
    : []
  const headline = digest?.headline ?? sessionID
  const verificationState = digest?.verification_state ?? "in_progress_or_unverified"
  const markdown = [
    `## Intent Pivot Timeline · \`${sessionID}\` (${pivots.length} pivots)`,
    `**Headline:** ${headline} | **Gate:** \`${formatVerificationGateLabel(verificationState)}\``,
    ...pivots.map((p) => `- \`seq=${p.seq}\` [${p.pivot_kind}] ${p.prompt_excerpt} (\`${p.blob_ref.slice(0, 17)}\`)`),
  ].join("\n")
  return { sessionID, headline, verificationState, pivots, markdown, tokenCount: estimateTokens(markdown) }
}

interface PreparedNavQueries {
  readonly ftsStmt: ReturnType<Database["query"]>
  readonly digestStmt: ReturnType<Database["query"]>
  readonly allRootDigestsStmt: ReturnType<Database["query"]>
  readonly totalDigestsStmt: ReturnType<Database["query"]>
  readonly pivotsStmt: ReturnType<Database["query"]>
  readonly delegationsStmt: ReturnType<Database["query"]> | null
  readonly delegationTurnsStmt: ReturnType<Database["query"]> | null
}

const preparedNavCache = new WeakMap<Database, PreparedNavQueries>()
export function invalidateVibeNavCache(db: Database): void { preparedNavCache.delete(db) }

function getPreparedNavQueries(db: Database): PreparedNavQueries {
  let cached = preparedNavCache.get(db)
  if (!cached) {
    const hasSession = hasTable(db, "session")
    cached = {
      ftsStmt: db.query(
        hasSession
          ? `SELECT f.session_id, COALESCE(NULLIF(s.root_id, ''), f.session_id) AS root_id, COALESCE(s.depth, 0) AS depth,
                    f.kind, substr(f.symbol_or_path, 1, 240) AS sym, substr(f.body, 1, 600) AS snippet, bm25(substrate_fts) AS rank
             FROM substrate_fts f LEFT JOIN session s ON s.id = f.session_id
             WHERE substrate_fts MATCH ? AND f.session_id != '' ORDER BY rank LIMIT 50`
          : `SELECT f.session_id, f.session_id AS root_id, 0 AS depth, f.kind,
                    substr(f.symbol_or_path, 1, 240) AS sym, substr(f.body, 1, 600) AS snippet, bm25(substrate_fts) AS rank
             FROM substrate_fts f WHERE substrate_fts MATCH ? AND f.session_id != '' ORDER BY rank LIMIT 50`,
      ),
      digestStmt: db.query("SELECT * FROM session_semantic_digest WHERE session_id = ?"),
      allRootDigestsStmt: db.query(
        hasSession
          ? "SELECT d.* FROM session_semantic_digest d LEFT JOIN session s ON s.id = d.session_id WHERE COALESCE(s.depth, 0) = 0 ORDER BY COALESCE(s.t_updated, s.t_created, 0) DESC, d.session_id ASC"
          : "SELECT * FROM session_semantic_digest ORDER BY session_id ASC",
      ),
      totalDigestsStmt: db.query("SELECT COUNT(*) as c FROM session_semantic_digest"),
      pivotsStmt: db.query("SELECT seq, message_id, t, prompt_excerpt, blob_ref, pivot_kind FROM intent_pivot WHERE session_id = ? ORDER BY seq ASC LIMIT ?"),
      delegationsStmt: hasTable(db, "delegation")
        ? db.query("SELECT call_id, child_session, harness, agent, description, status FROM delegation WHERE parent_session = ? ORDER BY t_created DESC LIMIT ?")
        : null,
      delegationTurnsStmt: hasTable(db, "delegation_turn")
        ? db.query("SELECT call_id, child_session_id, turn_index, harness, agent, reported_outcome, verified_outcome FROM delegation_turn WHERE parent_session_id = ? ORDER BY turn_index DESC")
        : null,
    }
    preparedNavCache.set(db, cached)
  }
  return cached
}

function emptyVibeResult(queryText: string, tokens: readonly string[], totalRootSessions: number, ftsHits: number, elapsedMs: number): VibeNavigationResult {
  const body = [
    "## Vibe Navigation Digest · `0` matches",
    `_Indexed root sessions: ${totalRootSessions} | Matched: 0 | Query tokens: [${tokens.join(", ")}] (${elapsedMs.toFixed(2)} ms)_`,
    "", `No matching sessions found for query "${queryText}" across ${totalRootSessions} indexed root session(s).`,
  ].join("\n")
  const tokEst = estimateTokens(`${body}\n\n_Strategist Viewport search (000 tokens, ${elapsedMs.toFixed(2)} ms | matched 0 of ${totalRootSessions} indexed root session(s))._`)
  const markdown = `${body}\n\n_Strategist Viewport search (${tokEst} tokens, ${elapsedMs.toFixed(2)} ms | matched 0 of ${totalRootSessions} indexed root session(s))._`
  const markdownTokens = estimateTokens(markdown)
  const digest: VibeNavigationDigest = { query: queryText, total_root_sessions: totalRootSessions, matched_count: 0, matched_root: null, intent_pivots: [], delegations: [], touched_files: [], key_decisions: [] }
  const jsonStr = JSON.stringify(digest)
  return {
    digest, markdown, matchedRootSessionID: "", session_id: "", headline: "", verificationState: "in_progress_or_unverified",
    score: 0, bestBm25: 0, matchedTokenCount: 0, queryTokenCount: Math.max(1, tokens.length), tokenCoverage: 0,
    tokenCount: markdownTokens, estimatedTokens: markdownTokens, totalRootSessions, matchedSessions: [], candidates: [],
    metrics: {
      markdown_chars: markdown.length, markdown_tokens: markdownTokens, json_chars: jsonStr.length, json_tokens: estimateTokens(jsonStr),
      fts_hits: ftsHits, pivots_returned: 0, delegations_returned: 0, total_root_sessions: totalRootSessions,
      matched_root_sessions: 0, elapsed_ms: Number(elapsedMs.toFixed(3)),
    },
  }
}

export function queryVibeNavigation(db: Database, queryText: string, options?: VibeNavigationOptions): VibeNavigationResult
export function queryVibeNavigation(db: Database, optionsWithQuery: VibeNavigationOptions): VibeNavigationResult
export function queryVibeNavigation(
  db: Database,
  queryOrOptions: string | VibeNavigationOptions,
  maybeOptions: VibeNavigationOptions = {},
): VibeNavigationResult {
  const t0Ns = Bun.nanoseconds()
  const rawQueryText = typeof queryOrOptions === "string" ? queryOrOptions : (queryOrOptions.query ?? "")
  const options: VibeNavigationOptions = typeof queryOrOptions === "string" ? maybeOptions : queryOrOptions

  if (!hasTable(db, "substrate_fts") || !hasTable(db, "session_semantic_digest")) {
    return emptyVibeResult(rawQueryText, tokenizeVibeQuery(rawQueryText), 0, 0, (Bun.nanoseconds() - t0Ns) / 1_000_000)
  }

  const maxPivots = options.maxPivots ?? 9
  const maxDelegations = options.maxDelegations ?? 3
  const maxTouchedFiles = options.maxTouchedFiles ?? 3
  const maxDecisions = options.maxDecisions ?? 2
  const candidateLimit = options.limit ?? 5
  const maxTokens = options.maxTokens ?? options.maxTokensBudget ?? 600

  const q = getPreparedNavQueries(db)
  const allRootDigests = q.allRootDigestsStmt.all() as SessionSemanticDigestRow[]
  const totalDigestCount = (q.totalDigestsStmt.get() as { c: number } | null)?.c ?? 0
  const totalRootSessions = allRootDigests.length > 0 ? allRootDigests.length : totalDigestCount

  const explicitDirectRoot = options.rootSessionID ?? (!rawQueryText.trim() ? options.sessionID : undefined)
  const directRootDigest = explicitDirectRoot ? (q.digestStmt.get(explicitDirectRoot) as SessionSemanticDigestRow | null) : null
  const queryText = rawQueryText.trim().length > 0 ? rawQueryText : (directRootDigest?.headline ?? explicitDirectRoot ?? "")
  const tokens = tokenizeVibeQuery(queryText)
  const substantiveTokens = tokens.filter((t) => !/^\d+$/.test(t))
  const queryTokenCount = Math.max(1, tokens.length)
  const ftsQuery = tokens.map((t) => `"${t}"*`).join(" OR ")

  let ftsHits: Array<{ session_id: string; root_id: string; depth: number; kind: string; sym: string; snippet: string; rank: number }> = []
  if (ftsQuery.length > 0) {
    try { ftsHits = q.ftsStmt.all(ftsQuery) as typeof ftsHits } catch {}
  }

  const rootStats = new Map<string, { matchedTokens: Set<string>; bestSingleRowMatchCount: number; bestRowKindWeight: number; bm25Sum: number; bestBm25: number }>()
  for (const hit of ftsHits) {
    if (!hit.root_id) continue
    const entry = rootStats.get(hit.root_id) ?? { matchedTokens: new Set<string>(), bestSingleRowMatchCount: 0, bestRowKindWeight: 0, bm25Sum: 0, bestBm25: 0 }
    const textLower = `${hit.sym} ${hit.snippet}`.toLowerCase()
    const isDigest = hit.kind === "headline" || hit.kind === "session_digest"
    const kindWeight = (hit.kind === "intent_pivot" || hit.kind === "decision") && hit.depth === 0 ? 6.0
      : isDigest && hit.depth === 0 ? 4.0
      : hit.kind === "delegation" || hit.kind === "delegation_turn" ? 2.0 : 1.0
    let rowMatches = 0
    for (const tok of tokens) {
      const stem = tok.length >= 5 ? tok.slice(0, tok.length - 2) : tok
      if (textLower.includes(tok) || (stem.length >= 3 && textLower.includes(stem))) { rowMatches += 1; entry.matchedTokens.add(tok) }
    }
    if (rowMatches > entry.bestSingleRowMatchCount || (rowMatches === entry.bestSingleRowMatchCount && kindWeight > entry.bestRowKindWeight)) {
      entry.bestSingleRowMatchCount = rowMatches
      entry.bestRowKindWeight = kindWeight
    }
    const rawBm25 = Math.abs(hit.rank)
    if (rawBm25 > entry.bestBm25) entry.bestBm25 = rawBm25
    entry.bm25Sum = Math.min(20, entry.bm25Sum + Math.min(3, rawBm25))
    rootStats.set(hit.root_id, entry)
  }

  const scoredRoots: Array<{ rootId: string; score: number; bestBm25: number; matchedTokenCount: number; tokenCoverage: number }> = []
  for (const [rootId, st] of rootStats.entries()) {
    const matchedTokenCount = st.matchedTokens.size
    if (matchedTokenCount === 0) continue
    if (substantiveTokens.length > 0 && ![...st.matchedTokens].some((tok) => !/^\d+$/.test(tok))) continue
    const tokenCoverage = Number((matchedTokenCount / queryTokenCount).toFixed(4))
    const activeBoost = options.activeRootSessionID && rootId === options.activeRootSessionID ? 2.5 : 0
    const total = matchedTokenCount * 30 + st.bestSingleRowMatchCount * 20 + st.bestRowKindWeight * 5 + st.bm25Sum + activeBoost
    scoredRoots.push({ rootId, score: Number(total.toFixed(2)), bestBm25: Number(st.bestBm25.toFixed(2)), matchedTokenCount, tokenCoverage })
  }
  if (scoredRoots.length === 0 && directRootDigest && rawQueryText.trim().length === 0) {
    scoredRoots.push({ rootId: directRootDigest.session_id, score: 100, bestBm25: 1.0, matchedTokenCount: queryTokenCount, tokenCoverage: 1.0 })
  }
  scoredRoots.sort((a, b) => b.score - a.score || b.tokenCoverage - a.tokenCoverage || b.bestBm25 - a.bestBm25)

  const candidates: VibeNavigationCandidate[] = scoredRoots.slice(0, candidateLimit).flatMap((sr) => {
    const d = q.digestStmt.get(sr.rootId) as SessionSemanticDigestRow | null
    if (!d) return []
    let pivotsCount = 0
    try { pivotsCount = (JSON.parse(d.intent_pivots_json) as unknown[]).length } catch {}
    const delRows = q.delegationsStmt ? (q.delegationsStmt.all(d.session_id, 20) as unknown[]) : []
    return [{
      sessionId: d.session_id, session_id: d.session_id, headline: d.headline, verificationState: d.verification_state, verification_state: d.verification_state,
      score: sr.score, combinedScore: sr.score, bestBm25: sr.bestBm25, matchedTokenCount: sr.matchedTokenCount, matched_token_count: sr.matchedTokenCount,
      queryTokenCount, query_token_count: queryTokenCount, tokenCoverage: sr.tokenCoverage, token_coverage: sr.tokenCoverage, pivotsCount, delegationsCount: delRows.length,
    }]
  })

  if (candidates.length === 0) return emptyVibeResult(queryText, tokens, totalRootSessions, ftsHits.length, (Bun.nanoseconds() - t0Ns) / 1_000_000)

  const primary = candidates[0]!
  const bestRootId = primary.session_id
  const rootDigest = q.digestStmt.get(bestRootId) as SessionSemanticDigestRow
  const pivots = hasTable(db, "intent_pivot")
    ? (q.pivotsStmt.all(bestRootId, maxPivots) as Array<{ seq: number; message_id: string; t: string; prompt_excerpt: string; blob_ref: string; pivot_kind: IntentPivotKind }>)
    : []
  const delegations = q.delegationsStmt
    ? (q.delegationsStmt.all(bestRootId, maxDelegations) as Array<{ call_id: string; child_session: string | null; harness: string | null; agent: string | null; description: string | null; status: string | null }>)
    : []
  const turns = q.delegationTurnsStmt
    ? (q.delegationTurnsStmt.all(bestRootId) as Array<{ call_id: string; child_session_id: string; turn_index: number; harness: string; agent: string | null; reported_outcome: string | null; verified_outcome: string }>)
    : []
  const turnByKey = new Map<string, (typeof turns)[number]>()
  for (const t of turns) {
    if (!turnByKey.has(t.call_id)) turnByKey.set(t.call_id, t)
    if (!turnByKey.has(t.child_session_id)) turnByKey.set(t.child_session_id, t)
  }

  const touchedFiles = (JSON.parse(rootDigest.touched_files_json) as string[]).slice(0, maxTouchedFiles)
  const keyDecisions = (JSON.parse(rootDigest.key_decisions_json) as string[]).filter((d) => !d.includes("->")).slice(0, maxDecisions)
  const compactDelegations = delegations.map((d) => {
    const turn = turnByKey.get(d.call_id) ?? (d.child_session ? turnByKey.get(d.child_session) : undefined)
    const status = d.status ?? "completed"
    return {
      child_session: d.child_session ?? "none", harness: d.harness ?? turn?.harness ?? "opencode", agent: d.agent ?? turn?.agent ?? "subagent",
      description: cleanExcerpt(d.description ?? "delegated task", 24), status,
      reported_outcome: turn?.reported_outcome ?? (status === "completed" ? "succeeded" : status),
      verified_outcome: turn?.verified_outcome ?? (status === "error" || status === "failed" ? "tool_error_inside" : "clean"),
    }
  })
  if (compactDelegations.length === 0 && turns.length > 0) {
    for (const t of turns.slice(0, maxDelegations)) {
      compactDelegations.push({
        child_session: t.child_session_id, harness: t.harness, agent: t.agent ?? "subagent", description: `turn ${t.turn_index}`,
        status: t.reported_outcome ?? "completed", reported_outcome: t.reported_outcome ?? "succeeded", verified_outcome: t.verified_outcome,
      })
    }
  }

  const elapsedMs = (Bun.nanoseconds() - t0Ns) / 1_000_000
  const renderMd = (pivotCap: number, pivotsMax: number, hitsMax: number): string => {
    const body = [
      `## Vibe Navigation Digest · \`${bestRootId}\``,
      `_Indexed root sessions: ${totalRootSessions} | Matched: ${candidates.length} | Query tokens: [${tokens.join(", ")}] (${elapsedMs.toFixed(2)} ms)_`,
      `**Headline:** ${rootDigest.headline} | **Gate:** \`${formatVerificationGateLabel(rootDigest.verification_state)}\``,
      `- **Score:** coverage=${primary.matchedTokenCount}/${primary.queryTokenCount} (${Math.round(primary.tokenCoverage * 100)}%) | bm25=${primary.bestBm25.toFixed(2)} | score=${primary.combinedScore.toFixed(2)} | pivots=${primary.pivotsCount} | delegations=${primary.delegationsCount}`,
      ...candidates.slice(1, hitsMax).map((h) => `- **Alt \`${h.sessionId}\`:** coverage=${h.matchedTokenCount}/${h.queryTokenCount} (${Math.round(h.tokenCoverage * 100)}%) | bm25=${h.bestBm25.toFixed(2)} | score=${h.combinedScore.toFixed(2)}`),
      "", `### Intent Pivots (${Math.min(pivots.length, pivotsMax)})`,
      ...pivots.slice(0, pivotsMax).map((p) => `- \`seq=${p.seq}\` [${p.pivot_kind}] ${cleanExcerpt(p.prompt_excerpt, pivotCap)} (\`${p.blob_ref.slice(0, 17)}\`)`),
      "", `### Child Delegations (${compactDelegations.length})`,
      ...compactDelegations.map((d) => `- \`${d.child_session}\` (${d.harness}/${d.agent}): ${d.description} [\`${d.status}\` · reported=\`${d.reported_outcome}\` -> verified=\`${d.verified_outcome}\`]`),
      "", "### Touched Files & Trajectory Notes",
      `- **Files:** ${touchedFiles.map((f) => `\`${f}\``).join(", ") || "none"}`,
      ...keyDecisions.map((k) => `- **Note:** ${cleanExcerpt(k, 68)}`),
    ].join("\n")
    const tokEst = estimateTokens(`${body}\n\n_Strategist Viewport search (000 tokens, ${elapsedMs.toFixed(2)} ms | matched ${candidates.length} of ${totalRootSessions} indexed root session(s))._`)
    return `${body}\n\n_Strategist Viewport search (${tokEst} tokens, ${elapsedMs.toFixed(2)} ms | matched ${candidates.length} of ${totalRootSessions} indexed root session(s))._`
  }

  let markdown = renderMd(44, pivots.length, Math.min(candidates.length, 3))
  if (estimateTokens(markdown) >= maxTokens) markdown = renderMd(28, pivots.length, 1)
  if (estimateTokens(markdown) >= maxTokens) markdown = renderMd(24, Math.max(1, Math.min(pivots.length, 5)), 1)
  const markdownTokens = estimateTokens(markdown)

  const buildDigest = (pCap: number, dCap: number, dCnt: number, fCnt: number, delCnt: number): VibeNavigationDigest => ({
    query: queryText, total_root_sessions: totalRootSessions, matched_count: candidates.length,
    matched_root: {
      session_id: bestRootId, headline: rootDigest.headline, verification_state: rootDigest.verification_state,
      score: Number(primary.score.toFixed(2)), best_bm25: primary.bestBm25,
      matched_token_count: primary.matchedTokenCount, query_token_count: queryTokenCount, token_coverage: primary.tokenCoverage,
    },
    intent_pivots: pivots.map((p) => ({ seq: p.seq, kind: p.pivot_kind, excerpt: cleanExcerpt(p.prompt_excerpt, pCap), blob_ref: p.blob_ref.slice(0, 17) })),
    delegations: compactDelegations.slice(0, delCnt),
    touched_files: touchedFiles.slice(0, fCnt),
    key_decisions: keyDecisions.slice(0, dCnt).map((k) => cleanExcerpt(k, dCap)),
  })

  let digest = buildDigest(18, 32, Math.min(1, keyDecisions.length), Math.min(4, touchedFiles.length), compactDelegations.length)
  let jsonStr = JSON.stringify(digest)
  for (const [pCap, dCap, dCnt, fCap, delCap] of [[14, 24, 1, 3, 3], [10, 20, 0, 2, 2]] as const) {
    if (estimateTokens(jsonStr) < maxTokens) break
    digest = buildDigest(pCap, dCap, Math.min(dCnt, keyDecisions.length), Math.min(fCap, touchedFiles.length), Math.min(delCap, compactDelegations.length))
    jsonStr = JSON.stringify(digest)
  }

  return {
    digest, markdown, matchedRootSessionID: bestRootId, session_id: bestRootId, headline: rootDigest.headline,
    verificationState: rootDigest.verification_state, score: Number(primary.score.toFixed(2)), bestBm25: primary.bestBm25,
    matchedTokenCount: primary.matchedTokenCount, queryTokenCount, tokenCoverage: primary.tokenCoverage,
    tokenCount: markdownTokens, estimatedTokens: markdownTokens, totalRootSessions, matchedSessions: candidates, candidates,
    metrics: {
      markdown_chars: markdown.length, markdown_tokens: markdownTokens, json_chars: jsonStr.length, json_tokens: estimateTokens(jsonStr),
      fts_hits: ftsHits.length, pivots_returned: pivots.length, delegations_returned: compactDelegations.length,
      total_root_sessions: totalRootSessions, matched_root_sessions: candidates.length, elapsed_ms: Number(elapsedMs.toFixed(3)),
    },
  }
}

export function runSevenSampleBenchmark(
  db: Database,
  queries: readonly string[] = ["look at my prompting throughout and continue from Wave 2 slice", "semantic session digest intent pivots", "cochange matrix pagerank"],
): readonly BenchmarkSummary[] {
  const timings = new Map<string, number[]>(queries.map((q) => [q, []]))
  const lastResult = new Map<string, VibeNavigationResult>()
  for (const q of queries) queryVibeNavigation(db, q)

  for (let sample = 0; sample < 7; sample += 1) {
    for (const q of sample % 2 === 0 ? [...queries] : [...queries].reverse()) {
      const t0 = Bun.nanoseconds()
      const res = queryVibeNavigation(db, q)
      const elapsedMs = (Bun.nanoseconds() - t0) / 1_000_000
      if (res.metrics.pivots_returned === 0) throw new Error(`Benchmark completed-work check failed for query: ${q}`)
      timings.get(q)!.push(elapsedMs)
      lastResult.set(q, res)
    }
  }

  return queries.map((q) => {
    const sorted = [...timings.get(q)!].sort((a, b) => a - b)
    const res = lastResult.get(q)!
    return {
      query: q, samples: sorted.length, median_ms: Number(sorted[Math.floor(sorted.length / 2)]!.toFixed(3)),
      min_ms: Number(sorted[0]!.toFixed(3)), max_ms: Number(sorted[sorted.length - 1]!.toFixed(3)),
      markdown_tokens: res.metrics.markdown_tokens, json_tokens: res.metrics.json_tokens,
      matched_root: res.digest.matched_root?.session_id ?? "",
      limiter: "SQLite FTS5 BM25 inverted-index scan + point lookups in-process (CPU-bound in bun:sqlite)",
    }
  })
}
