import { existsSync } from "node:fs"
import path from "node:path"
import type { Database } from "bun:sqlite"
import type { Plugin } from "@opencode/plugin"
import { sqliteSource } from "../archive/index.ts"
import { estimateTokens, normalizeRepoPath } from "../archive/primitives.ts"
import { buildTrace, renderTraceLeaf, renderTracePackage } from "../changes/trace.ts"
import {
  ValidationError,
  boundMarkdownToTokens,
  buildCompactionPacketReadOnly,
  computeLiveFileReadRows,
  hasTable,
  renderProvenanceReadOnly,
  renderRecallSearchReadOnly,
  renderStatusReadOnly,
  renderTimelineReadOnly,
  resolveSessionIdReadOnly,
  safeQueryAll,
  withReadOnlyIndexDb,
  type OutputFormat,
} from "../cli-renderers.ts"
import { renderCompactValveStatus, type PruningMode, type WorkingSetValve } from "../viewports/index.ts"
import type { SubstrateBackgroundWorker } from "./background-worker.ts"

export { ValidationError }

type ToolExecute = Parameters<Parameters<Plugin.Context["tool"]["transform"]>[0]>[0]["add"] extends (tool: infer T) => void
  ? T extends { execute: infer E } ? E : never
  : never

export interface ToolRouterDeps {
  readonly activeWorktreeRoot: string
  readonly dbPath: string
  readonly indexDbPath: string
  readonly codemode: boolean
  readonly valve: WorkingSetValve
  readonly backgroundWorker: SubstrateBackgroundWorker
}

export type IntelAction = "overview" | "impact" | "similar" | "drift"
export type TraceAction = "package" | "leaf"
export type RecallAction = "query" | "timeline" | "provenance" | "compaction" | "status"
export type ResolveAction = "blob" | "ref"
export type ValveAction = "prune" | "status" | "reset"
export type GovAction = "audit" | "verify"

const INTEL_ACTIONS = new Set<IntelAction>(["overview", "impact", "similar", "drift"])
const TRACE_ACTIONS = new Set<TraceAction>(["package", "leaf"])
const RECALL_ACTIONS = new Set<RecallAction>(["query", "timeline", "provenance", "compaction", "status"])
const RESOLVE_ACTIONS = new Set<ResolveAction>(["blob", "ref"])
const VALVE_ACTIONS = new Set<ValveAction>(["prune", "status", "reset"])
const GOV_ACTIONS = new Set<GovAction>(["audit", "verify"])
const VALVE_MODES = new Set<PruningMode>(["step-window", "recent", "initial", "all"])
const OUTPUT_FORMATS = new Set<OutputFormat>(["markdown", "json", "both"])
type RecallScope = "session" | "project" | "all-projects"
const RECALL_SCOPES = new Set<RecallScope>(["session", "project", "all-projects"])

function requireAction<T extends string>(toolId: string, raw: unknown, allowed: ReadonlySet<T>): T {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new ValidationError(`${toolId} requires action: ${[...allowed].join(" | ")}`, { field: "action" })
  }
  const normalized = raw.trim().toLowerCase() as T
  if (!allowed.has(normalized)) {
    throw new ValidationError(`Unknown action "${raw}" for ${toolId}; expected ${[...allowed].join(" | ")}`, {
      field: "action",
      details: { tool: toolId, received: raw, allowed: [...allowed] },
    })
  }
  return normalized
}

function parseOptionalFormat(raw: unknown): OutputFormat | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== "string" || !OUTPUT_FORMATS.has(raw as OutputFormat)) {
    throw new ValidationError(`Invalid format "${String(raw)}"; expected markdown | json | both`, { field: "format" })
  }
  return raw as OutputFormat
}

function parseOptionalInt(raw: unknown, field: string, min: number): number | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== "number" || !Number.isFinite(raw) || Math.floor(raw) < min) {
    throw new ValidationError(`Invalid ${field} "${String(raw)}"; expected finite integer >= ${min}`, { field })
  }
  return Math.floor(raw)
}

function parseOptionalScope(raw: unknown): RecallScope | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== "string" || !RECALL_SCOPES.has(raw as RecallScope)) {
    throw new ValidationError(`Invalid scope "${String(raw)}"; expected session | project | all-projects`, { field: "scope" })
  }
  return raw as RecallScope
}

function formatToolResult(params: {
  readonly action: string
  readonly markdown: string
  readonly metadata: Record<string, unknown>
  readonly format?: OutputFormat
  readonly elapsedMs?: number
  readonly skipFooter?: boolean
  readonly sessionID?: string | null
  readonly budgetTokens?: number | null
}): { readonly content: string; readonly metadata: Record<string, unknown> } {
  const fmt: OutputFormat = params.format ?? "markdown"
  const tokens = estimateTokens(params.markdown)
  const rawMeta = params.metadata ?? {}
  const ok = typeof rawMeta.ok === "boolean" ? rawMeta.ok : true
  const data: Record<string, unknown> = { ...rawMeta }
  delete data.ok
  delete data.content
  delete data.markdown
  delete data.tokenEstimate
  delete data.estimatedTokens
  delete data.maxTokens

  const sessionID = (params.sessionID ?? (typeof rawMeta.sessionID === "string" ? rawMeta.sessionID : null)) as string | null
  const budgetTokens = (params.budgetTokens ?? (typeof rawMeta.budgetTokens === "number" ? rawMeta.budgetTokens : null)) as number | null
  const latency = params.elapsedMs !== undefined ? { latencyMs: Number(params.elapsedMs.toFixed(2)) } : {}
  const base = { ok, action: params.action, sessionID, tokenCount: tokens, tokens, budgetTokens, ...latency }
  const metadata: Record<string, unknown> = { ...base, ...rawMeta, ok }
  const jsonEnvelope = { ...base, content: params.markdown, data }

  if (fmt === "json") return { content: JSON.stringify(jsonEnvelope, null, 2), metadata }
  const suppressFooter = params.skipFooter || budgetTokens !== null || params.markdown.includes("[substrate.telemetry")
  const footer = suppressFooter
    ? ""
    : `\n\n---\n[substrate.telemetry action=${params.action} tokens=${tokens}${params.elapsedMs !== undefined ? ` latencyMs=${params.elapsedMs.toFixed(2)}` : ""}]`
  const md = `${params.markdown}${footer}`
  return { content: fmt === "both" ? `${md}\n\n\`\`\`json\n${JSON.stringify(jsonEnvelope, null, 2)}\n\`\`\`` : md, metadata }
}

export function queryIntelReadOnly(
  db: Database | null,
  action: IntelAction,
  input: { readonly path?: string; readonly query?: string; readonly maxTokens?: number },
  worktreeRoot: string,
): { readonly markdown: string; readonly tokens: number; readonly truncated: boolean; readonly metadata: Record<string, unknown> } {
  const maxTokens = input.maxTokens ?? (action === "overview" ? 800 : 600)
  if (!db || !hasTable(db, "code_file")) {
    const out = boundMarkdownToTokens([`## substrate.intel (${action})`, "Code graph unindexed (`index.sqlite` absent or empty; run `substrate sync` or wait for idle sync)."], maxTokens)
    return { ...out, metadata: { indexed: false, truncated: out.truncated } }
  }
  if (action === "overview") {
    const files = safeQueryAll<{ path: string; loc: number; pagerank: number }>(db, "SELECT path, loc, pagerank FROM code_file ORDER BY pagerank DESC, loc DESC, path ASC LIMIT 25")
    const lines = [`## Intel Overview (${files.length} indexed files)`]
    for (const f of files) {
      const syms = safeQueryAll<{ name: string; start_line: number; end_line: number }>(db, "SELECT name, start_line, end_line FROM code_symbol WHERE path = ? AND depth = 1 AND exported = 1 ORDER BY start_line ASC LIMIT 5", f.path)
      lines.push(`- \`${f.path}\` (${f.loc}L, PR=${f.pagerank.toFixed(3)}): ${syms.map((s) => `${s.name} [${f.path}:L${s.start_line}-L${s.end_line}]`).join(", ") || `[${f.path}:L1-L${f.loc}]`}`)
    }
    const out = boundMarkdownToTokens(lines, maxTokens)
    return { ...out, metadata: { indexed: true, filesCount: files.length, truncated: out.truncated } }
  }
  if (action === "impact") {
    const target = input.path?.trim() ? normalizeRepoPath(input.path.trim(), worktreeRoot) : ""
    const direct = target ? safeQueryAll<{ from_path: string }>(db, "SELECT from_path FROM code_import_edge WHERE to_path = ? ORDER BY from_path ASC LIMIT 20", target).map((r) => r.from_path) : []
    const hop2 = direct.length > 0
      ? safeQueryAll<{ from_path: string }>(db, `SELECT DISTINCT from_path FROM code_import_edge WHERE to_path IN (${direct.map(() => "?").join(",")}) ORDER BY from_path ASC LIMIT 20`, ...direct)
          .map((r) => r.from_path)
          .filter((p) => p !== target && !direct.includes(p))
      : []
    const cochange = target
      ? safeQueryAll<{ file_a: string; file_b: string; co_commits: number; has_static_edge: number }>(db, "SELECT file_a, file_b, co_commits, has_static_edge FROM git_cochange WHERE file_a = ? OR file_b = ? ORDER BY co_commits DESC LIMIT 8", target, target)
          .map((r) => ({ path: r.file_a === target ? r.file_b : r.file_a, coCommits: r.co_commits, hidden: r.has_static_edge === 0 }))
      : []
    const impactedTests = [...new Set([...direct, ...hop2, ...cochange.map((c) => c.path)].filter((p) => /(?:^test\/|\.test\.|\.spec\.)/.test(p)))]
    const out = boundMarkdownToTokens([
      `## Intel Impact · \`${target || "(all)"}\``,
      `- **Direct Dependents (${direct.length}):** ${direct.join(", ") || "none"}`,
      `- **2-Hop Dependents (${hop2.length}):** ${hop2.join(", ") || "none"}`,
      `- **Impacted Tests (${impactedTests.length}):** ${impactedTests.join(", ") || "none"}`,
      `- **Co-Change (${cochange.length}):** ${cochange.map((c) => `${c.path}(${c.coCommits}${c.hidden ? ",hidden" : ""})`).join(", ") || "none"}`,
    ], maxTokens)
    return { ...out, metadata: { indexed: true, target, direct, hop2, impactedTests, cochange, truncated: out.truncated } }
  }
  if (action === "similar") {
    const q = (input.query ?? input.path ?? "").trim().toLowerCase()
    const tokens = q.split(/[^a-z0-9]+/).filter((t) => t.length >= 2)
    const syms = safeQueryAll<{ path: string; qualified_name: string; name: string; kind: string; start_line: number; end_line: number; signature: string }>(
      db, "SELECT path, qualified_name, name, kind, start_line, end_line, signature FROM code_symbol ORDER BY path ASC, start_line ASC",
    )
    const matches = syms.filter((s) => tokens.length === 0 || tokens.some((t) => `${s.qualified_name} ${s.name} ${s.signature} ${s.path}`.toLowerCase().includes(t))).slice(0, 15)
    const out = boundMarkdownToTokens([`## Intel Similar · \`${q || "all"}\` (${matches.length} matches)`, ...matches.map((m) => `- [${m.path}:L${m.start_line}-L${m.end_line}] \`${m.qualified_name || m.name}\` (${m.kind})`)], maxTokens)
    return { ...out, metadata: { indexed: true, matchCount: matches.length, truncated: out.truncated } }
  }
  const monoliths = safeQueryAll<{ path: string; loc: number }>(db, "SELECT path, loc FROM code_file WHERE loc > 700 ORDER BY loc DESC LIMIT 12")
  const godSyms = safeQueryAll<{ path: string; qualified_name: string; start_line: number; end_line: number }>(db, "SELECT path, qualified_name, start_line, end_line FROM code_symbol WHERE depth = 1 AND (end_line - start_line + 1) >= 120 ORDER BY (end_line - start_line) DESC LIMIT 10")
  const hidden = safeQueryAll<{ file_a: string; file_b: string; co_commits: number }>(db, "SELECT file_a, file_b, co_commits FROM git_cochange WHERE has_static_edge = 0 AND co_commits >= 2 ORDER BY co_commits DESC LIMIT 8")
  const lines = [
    `## Intel Drift (${monoliths.length} monoliths, ${godSyms.length} large symbols, ${hidden.length} hidden couplings)`,
    ...monoliths.map((m) => `- [${m.loc >= 1000 ? "HIGH" : "WARN"} monolith] [${m.path}:L1-L${m.loc}] (${m.loc} LOC)`),
    ...godSyms.map((s) => `- [WARN god_symbol] [${s.path}:L${s.start_line}-L${s.end_line}] \`${s.qualified_name}\``),
    ...hidden.map((h) => `- [WARN hidden_coupling] \`${h.file_a}\` <-> \`${h.file_b}\` (${h.co_commits} co-commits)`),
  ]
  if (lines.length === 1) lines.push("- No structural drift findings detected.")
  const out = boundMarkdownToTokens(lines, maxTokens)
  return { ...out, metadata: { indexed: true, monolithCount: monoliths.length, godSymbolCount: godSyms.length, hiddenCouplingCount: hidden.length, truncated: out.truncated } }
}

export function runGovernanceBaselineReadOnly(
  db: Database | null,
  worktreeRoot: string,
  action: GovAction,
  input: { readonly scope?: string; readonly reqAnchors?: readonly string[] },
): { readonly markdown: string; readonly metadata: Record<string, unknown> } {
  if (action === "audit") {
    const checks: ReadonlyArray<readonly [string, readonly string[]]> = [
      ["AGENTS.md", ["AGENTS.md"]],
      ["PROJECT.md", ["PROJECT.md", ".planning/PROJECT.md"]],
      ["ROADMAP.md", ["ROADMAP.md", ".planning/ROADMAP.md"]],
      ["STATE.md", ["STATE.md", ".planning/STATE.md"]],
      ["STRUCTURE.md", ["STRUCTURE.md"]],
      ["GLOSSARY.md", ["GLOSSARY.md"]],
      ["docs/agents", ["docs/agents"]],
      [".agents/rules.json", [".agents/rules.json"]],
      [".agents/skills.json", [".agents/skills.json"]],
      ["opencode.json", ["opencode.json", "opencode.jsonc"]],
    ]
    const present: string[] = []
    const missing: string[] = []
    for (const [label, cands] of checks) (cands.some((rel) => existsSync(path.join(worktreeRoot, rel))) ? present : missing).push(label)
    const readiness = present.length === 0 ? "uninitialized" : missing.length === 0 ? "complete" : "partial"
    return {
      markdown: [`## Governance Audit · \`${readiness}\` (${present.length}/${checks.length} artifacts)`, `- **Present:** ${present.join(", ") || "none"}`, `- **Missing:** ${missing.join(", ") || "none"}`, "- _Read-only baseline readiness (full L2 frontmatter & hm:// graph lands in E2.4)._"].join("\n"),
      metadata: { readiness, present, missing, scope: input.scope ?? "workspace" },
    }
  }
  const reqAnchors = input.reqAnchors ?? []
  const receipts = hasTable(db, "verification_receipt")
    ? safeQueryAll<{ receipt_uri: string; command: string; exit_code: number }>(
        db,
        "SELECT receipt_uri, command, exit_code FROM verification_receipt ORDER BY executed_at DESC, rowid DESC LIMIT 5",
      )
    : []
  const freshChains = hasTable(db, "provenance_chain")
    ? safeQueryAll<{ chain_id: string }>(
        db,
        "SELECT chain_id FROM provenance_chain WHERE verification_exit_code = 0 AND staleness_status IN ('VERIFIED_FRESH','verified_fresh','SLICE_FRESH') LIMIT 5",
      )
    : []
  const latestReceipt = receipts[0]
  const hasPassingReceipt = receipts.some((r) => r.exit_code === 0)
  const latestReceiptPassed = latestReceipt?.exit_code === 0
  const latestReceiptFailed = latestReceipt !== undefined && latestReceipt.exit_code !== 0
  const verified = reqAnchors.length > 0
    ? hasPassingReceipt && latestReceiptPassed
    : !latestReceiptFailed && (hasPassingReceipt || freshChains.length > 0)
  return {
    markdown: [`## Governance Verify · \`${verified ? "PASS" : "UNVERIFIED"}\``, `- **Receipts:** ${receipts.length} (${freshChains.length} fresh provenance chains)`, `- **Req Anchors:** ${reqAnchors.join(", ") || "none provided"}`].join("\n"),
    metadata: { verified, receiptCount: receipts.length, freshChainCount: freshChains.length, reqAnchors },
  }
}

export async function registerSubstrateTools(ctx: Plugin.Context, deps: ToolRouterDeps) {
  const loadMessagesForValve = async (sessionID: string): Promise<Record<string, unknown>[]> => {
    if (typeof ctx.session?.context === "function") {
      try {
        const msgs = await ctx.session.context({ sessionID })
        if (Array.isArray(msgs) && msgs.length > 0) return msgs as unknown as Record<string, unknown>[]
      } catch {}
    }
    if (existsSync(deps.dbPath)) {
      try {
        const source = sqliteSource(deps.dbPath)
        try {
          const rows = source.messages(sessionID)
          if (rows.length > 0) {
            return rows.map((row) => ({
              ...(typeof row.data === "object" && row.data !== null && !Array.isArray(row.data) ? (row.data as Record<string, unknown>) : {}),
              id: row.id, role: row.type, type: row.type, seq: row.seq,
            }))
          }
        } finally {
          source.close()
        }
      } catch {}
    }
    return []
  }

  const executeIntel = async (input: Record<string, unknown> | undefined, context: { sessionID?: string } | undefined) => {
    const t0 = performance.now()
    const action = requireAction("substrate.intel", input?.action, INTEL_ACTIONS)
    const format = parseOptionalFormat(input?.format)
    const maxTokens = parseOptionalInt(input?.maxTokens, "maxTokens", 1)
    const res = withReadOnlyIndexDb(deps.indexDbPath, (roDb) =>
      queryIntelReadOnly(roDb, action, { path: typeof input?.path === "string" ? input.path : undefined, query: typeof input?.query === "string" ? input.query : undefined, maxTokens }, deps.activeWorktreeRoot),
    )
    return formatToolResult({
      action, sessionID: context?.sessionID ?? null, budgetTokens: maxTokens ?? (action === "overview" ? 800 : 600),
      markdown: res.markdown, metadata: { ...res.metadata, tokens: res.tokens, truncated: res.truncated },
      format, elapsedMs: performance.now() - t0, skipFooter: true,
    })
  }

  const executeTrace = async (input: Record<string, unknown> | undefined, context: { sessionID?: string } | undefined) => {
    const t0 = performance.now()
    const action = requireAction("substrate.trace", input?.action, TRACE_ACTIONS)
    const format = parseOptionalFormat(input?.format)
    const maxTokens = parseOptionalInt(input?.maxTokens, "maxTokens", 1)
    const traceSession = typeof input?.sessionID === "string" ? input.sessionID : context?.sessionID
    const handle = typeof input?.handle === "string" ? input.handle : undefined
    const branch = typeof input?.branch === "string" ? input.branch : undefined
    const filePath = typeof input?.path === "string" ? input.path : undefined
    try {
      const result = buildTrace({
        root: deps.activeWorktreeRoot, hostDbPath: deps.dbPath, sessionID: traceSession,
        commit: typeof input?.commit === "string" ? input.commit : undefined, archiveDbPath: deps.indexDbPath,
      })
      const markdown = action === "leaf"
        ? renderTraceLeaf(result, handle, branch, filePath, maxTokens)
        : renderTracePackage(result, typeof input?.change === "string" ? input.change : undefined)
      return formatToolResult({
        action, markdown, format, elapsedMs: performance.now() - t0, sessionID: result.ledger.sessionID || traceSession || null,
        budgetTokens: maxTokens ?? null, skipFooter: format === undefined || maxTokens !== undefined,
        metadata: {
          ok: true, changeId: result.change.id, state: result.change.state, counts: result.change.counts, coverage: result.coverage,
          source: "git+host-ledger", notes: result.notes, packageTokens: estimateTokens(result.packageMarkdown), signal: result.signal, detail: action,
          ...(action === "leaf" ? { handle: handle ?? `${result.change.id}:${branch ?? "source"}`, path: filePath ?? null } : { handles: result.packageView.branches.map((b) => b.handle) }),
        },
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return formatToolResult({ action, markdown: `trace failed: ${message}`, metadata: { ok: false, error: message }, format, elapsedMs: performance.now() - t0, skipFooter: true })
    }
  }

  const executeRecall = async (input: Record<string, unknown> | undefined, context: { sessionID?: string } | undefined) => {
    const t0 = performance.now()
    const action = requireAction("substrate.recall", input?.action, RECALL_ACTIONS)
    const format = parseOptionalFormat(input?.format)
    const scope = parseOptionalScope(input?.scope)
    const maxTokens = parseOptionalInt(input?.maxTokens, "maxTokens", 1)
    const limit = parseOptionalInt(input?.limit, "limit", 1)
    const explicitSession = typeof input?.sessionID === "string" ? input.sessionID : undefined
    const hookSession = typeof context?.sessionID === "string" ? context.sessionID : undefined

    if (action === "query") {
      const query = typeof input?.query === "string" ? input.query.trim() : ""
      if (!query) throw new ValidationError('substrate.recall({ action: "query" }) requires a non-empty query string', { field: "query" })
      const budget = maxTokens ?? 600
      const filterSessionID = scope === "session" ? (explicitSession ?? hookSession) : (scope === undefined ? explicitSession : undefined)
      const res = withReadOnlyIndexDb(deps.indexDbPath, (roDb) =>
        renderRecallSearchReadOnly(roDb, query, { limit, maxTokens: budget, sessionID: filterSessionID, activeSessionID: explicitSession ?? hookSession, scope }),
      )
      return formatToolResult({
        action, sessionID: filterSessionID ?? explicitSession ?? hookSession ?? null, budgetTokens: budget,
        markdown: res.markdown, metadata: { indexed: res.indexed, matchedCount: res.matchedCount, truncated: res.truncated, query, scope: scope ?? (filterSessionID ? "session" : "project") },
        format, elapsedMs: performance.now() - t0, skipFooter: true,
      })
    }

    return withReadOnlyIndexDb(deps.indexDbPath, (roDb) => {
      const sessionID = resolveSessionIdReadOnly(roDb, explicitSession, hookSession)
      if (action === "timeline") {
        return formatToolResult({ action, sessionID, markdown: renderTimelineReadOnly(roDb, sessionID), metadata: { indexed: Boolean(roDb), sessionID }, format, elapsedMs: performance.now() - t0 })
      }
      if (action === "provenance") {
        return formatToolResult({ action, sessionID, markdown: renderProvenanceReadOnly(roDb, sessionID, deps.activeWorktreeRoot), metadata: { indexed: Boolean(roDb), sessionID }, format, elapsedMs: performance.now() - t0 })
      }
      if (action === "compaction") {
        const budget = maxTokens ?? 1200
        const pkt = buildCompactionPacketReadOnly(roDb, { sessionID, hookSessionID: hookSession, canonicalRoot: deps.activeWorktreeRoot, maxTokens: budget })
        return formatToolResult({ action, sessionID: pkt.sessionID, budgetTokens: budget, markdown: pkt.markdown, metadata: { indexed: pkt.indexed, tokens: pkt.tokens, truncated: pkt.truncated }, format, elapsedMs: performance.now() - t0, skipFooter: true })
      }
      const status = renderStatusReadOnly(roDb, sessionID, { canonicalRoot: deps.activeWorktreeRoot, maxTokens })
      return formatToolResult({ action, sessionID, markdown: status.markdown, metadata: { indexed: status.indexed, deadLetterCount: status.deadLetterCount }, format, elapsedMs: performance.now() - t0 })
    })
  }

  const executeResolve = async (input: Record<string, unknown> | undefined, context: { sessionID?: string } | undefined) => {
    const t0 = performance.now()
    const action = requireAction("substrate.resolve", input?.action, RESOLVE_ACTIONS)
    const format = parseOptionalFormat(input?.format)
    const handle = String(input?.blob ?? input?.ref ?? input?.blobRef ?? input?.sha ?? "").trim()
    if (!handle) throw new ValidationError(`substrate.resolve({ action: "${action}" }) requires a non-empty blob or ref handle`, { field: "blob" })
    const startLine = parseOptionalInt(input?.startLine, "startLine", 1)
    const endLine = parseOptionalInt(input?.endLine, "endLine", 1)
    const maxTokens = parseOptionalInt(input?.maxTokens, "maxTokens", 1)
    const contextLines = parseOptionalInt(input?.contextLines, "contextLines", 0)
    const query = typeof input?.query === "string" ? input.query.trim() || undefined : undefined

    let resolved: ReturnType<WorkingSetValve["resolveBlob"]>
    try {
      resolved = deps.valve.resolveBlob(handle, { startLine, endLine, query, maxTokens, contextLines })
    } catch (err) {
      throw new ValidationError(err instanceof Error ? err.message : String(err), { field: "maxTokens" })
    }
    if (!resolved) {
      return formatToolResult({ action, sessionID: context?.sessionID ?? null, markdown: `Blob not found: ${handle}`, metadata: { found: false, handle }, format, elapsedMs: performance.now() - t0, skipFooter: true })
    }
    return formatToolResult({
      action, sessionID: context?.sessionID ?? null, budgetTokens: maxTokens ?? null, markdown: resolved.slice, format,
      elapsedMs: performance.now() - t0, skipFooter: maxTokens !== undefined || format === undefined,
      metadata: {
        found: true, blobRef: resolved.blobRef, sha256: resolved.sha256, startLine: resolved.startLine, endLine: resolved.endLine,
        totalLines: resolved.totalLines, tokens: resolved.tokens, truncated: resolved.truncated, matchCount: resolved.matchCount,
        query: resolved.query, continuationHandle: resolved.continuationHandle, continuation: resolved.continuation,
      },
    })
  }

  const executeValve = async (input: Record<string, unknown> | undefined, context: { sessionID?: string } | undefined) => {
    const t0 = performance.now()
    const action = requireAction("substrate.valve", input?.action, VALVE_ACTIONS)
    const format = parseOptionalFormat(input?.format)
    const sessionID = withReadOnlyIndexDb(deps.indexDbPath, (roDb) =>
      resolveSessionIdReadOnly(roDb, typeof input?.sessionID === "string" ? input.sessionID : undefined, context?.sessionID),
    )
    const full = input?.full === true
    if (action === "reset") {
      const res = deps.valve.reset(sessionID)
      return formatToolResult({ action, sessionID, markdown: res.summaryMarkdown, metadata: res as unknown as Record<string, unknown>, format, elapsedMs: performance.now() - t0 })
    }
    if (action === "status") {
      const res = deps.valve.status(sessionID)
      const sqlFiles = withReadOnlyIndexDb(deps.indexDbPath, (roDb) => computeLiveFileReadRows(roDb, sessionID, deps.activeWorktreeRoot))
      const merged = new Map(res.filesRead.map((f) => [f.normalizedPath || f.path, f]))
      for (const r of sqlFiles) {
        if (!merged.has(r.normalizedPath)) {
          merged.set(r.normalizedPath, { path: r.path, normalizedPath: r.normalizedPath, lineRange: r.lineRange, chars: 0, blobSha256: "", blobRef: r.blobRef, summary: r.normalizedPath, status: r.stalenessStatus, messageId: "sqlite", sourceSessionId: sessionID })
        }
      }
      const filesRead = [...merged.values()]
      const compact = renderCompactValveStatus({ ...res, filesRead })
      const preview = filesRead.length > 0 && !compact.includes(filesRead[0]!.normalizedPath) ? `\nTracked: ${filesRead.slice(0, 4).map((f) => `\`${f.normalizedPath}\``).join(", ")}${filesRead.length > 4 ? ` (+${filesRead.length - 4})` : ""}` : ""
      const md = full ? `${res.summaryMarkdown}\n\n${res.manifestMarkdown}` : `${compact}${preview}`.slice(0, 880)
      return formatToolResult({ action, sessionID, markdown: md, budgetTokens: full ? null : 249, skipFooter: !full, metadata: { armed: res.armed, filesReadCount: filesRead.length, filesModifiedCount: res.filesModified.length }, format, elapsedMs: performance.now() - t0 })
    }
    const rawMode = input?.mode
    if (rawMode !== undefined && (typeof rawMode !== "string" || !VALVE_MODES.has(rawMode as PruningMode))) {
      throw new ValidationError(`Invalid valve mode "${String(rawMode)}"; expected step-window | recent | initial | all`, { field: "mode" })
    }
    const mode: PruningMode = (rawMode as PruningMode | undefined) ?? "step-window"
    const keepRecentSteps = parseOptionalInt(input?.keepRecentSteps, "keepRecentSteps", 1)
    const messages = await loadMessagesForValve(sessionID)
    const res = deps.valve.prune({ sessionID, mode, keepRecentSteps, messages })
    if (deps.valve.getPendingBlobs().length > 0) deps.backgroundWorker.scheduleBlobFlush()
    const compactFiles = res.ledger.manifest.filesRead.slice(0, 4).map((f) => `\`${f.normalizedPath}\``).join(", ")
    const compactBody = [res.summaryMarkdown, ...(compactFiles ? [`Tracked: ${compactFiles}`] : []), "## WorkingMemoryManifest (compact; pass full: true for all)"].join("\n")
    const markdown = full ? `${res.summaryMarkdown}\n\n${res.ledger.manifest.renderedMarkdown}` : compactBody.slice(0, 880)
    return formatToolResult({ action, sessionID, markdown, budgetTokens: full ? null : 249, skipFooter: !full, metadata: { armed: true, mode: res.ledger.mode, keepRecentSteps: res.ledger.keepRecentSteps, metrics: res.ledger.metrics }, format, elapsedMs: performance.now() - t0 })
  }

  const executeGov = async (input: Record<string, unknown> | undefined, context: { sessionID?: string } | undefined) => {
    const t0 = performance.now()
    const action = requireAction("substrate.gov", input?.action, GOV_ACTIONS)
    const format = parseOptionalFormat(input?.format)
    const scope = typeof input?.scope === "string" ? input.scope : undefined
    let reqAnchors: string[] | undefined
    if (input?.reqAnchors !== undefined) {
      if (!Array.isArray(input.reqAnchors) || input.reqAnchors.some((a) => typeof a !== "string" || a.trim().length === 0)) {
        throw new ValidationError("substrate.gov reqAnchors must be an array of non-empty strings", { field: "reqAnchors" })
      }
      reqAnchors = input.reqAnchors.map((a) => a.trim())
    }
    const res = withReadOnlyIndexDb(deps.indexDbPath, (roDb) => runGovernanceBaselineReadOnly(roDb, deps.activeWorktreeRoot, action, { scope, reqAnchors }))
    return formatToolResult({ action, sessionID: context?.sessionID ?? null, markdown: res.markdown, metadata: res.metadata, format, elapsedMs: performance.now() - t0 })
  }

  const formatProp = { type: "string", enum: ["markdown", "json", "both"] }
  const defs: ReadonlyArray<{ name: string; description: string; properties: Record<string, unknown>; execute: ToolExecute }> = [
    {
      name: "intel",
      description: "Read-only L1 code & test intelligence (overview | impact | similar | drift) with [path:L1-L2] anchors and hard maxTokens caps.",
      properties: { action: { type: "string", enum: ["overview", "impact", "similar", "drift"] }, path: { type: "string" }, query: { type: "string" }, maxTokens: { type: "number" }, format: formatProp },
      execute: executeIntel as unknown as ToolExecute,
    },
    {
      name: "trace",
      description: "Live 2-call git + host-ledger change-set attribution (package | leaf).",
      properties: { action: { type: "string", enum: ["package", "leaf"] }, sessionID: { type: "string" }, change: { type: "string" }, handle: { type: "string" }, branch: { type: "string" }, commit: { type: "string" }, path: { type: "string" }, maxTokens: { type: "number" }, format: formatProp },
      execute: executeTrace as unknown as ToolExecute,
    },
    {
      name: "recall",
      description: "Read-only cross-session trajectory recall & continuity (query | timeline | provenance | compaction | status).",
      properties: { action: { type: "string", enum: ["query", "timeline", "provenance", "compaction", "status"] }, query: { type: "string" }, scope: { type: "string", enum: ["session", "project", "all-projects"] }, sessionID: { type: "string" }, limit: { type: "number" }, maxTokens: { type: "number" }, format: formatProp },
      execute: executeRecall as unknown as ToolExecute,
    },
    {
      name: "resolve",
      description: "Resolve content-addressed pruned blobs or continuation handles (blob | ref) with hard maxTokens and query filtering.",
      properties: { action: { type: "string", enum: ["blob", "ref"] }, blob: { type: "string" }, ref: { type: "string" }, startLine: { type: "number" }, endLine: { type: "number" }, query: { type: "string" }, maxTokens: { type: "number" }, contextLines: { type: "number" }, format: formatProp },
      execute: executeResolve as unknown as ToolExecute,
    },
    {
      name: "valve",
      description: "Control the step-watermark WorkingSetValve (prune | status | reset) with compact < 250-token default manifest.",
      properties: { action: { type: "string", enum: ["prune", "status", "reset"] }, mode: { type: "string", enum: ["step-window", "recent", "initial", "all"] }, keepRecentSteps: { type: "number" }, sessionID: { type: "string" }, full: { type: "boolean" }, format: formatProp },
      execute: executeValve as unknown as ToolExecute,
    },
    {
      name: "gov",
      description: "Read-only governance readiness & closeout receipt verification (audit | verify).",
      properties: { action: { type: "string", enum: ["audit", "verify"] }, scope: { type: "string" }, reqAnchors: { type: "array", items: { type: "string" } }, format: formatProp },
      execute: executeGov as unknown as ToolExecute,
    },
  ]

  await ctx.tool.transform((editor) => {
    editor.namespace({ name: "substrate", description: "Hivemind Substrate 4-Layer Control Plane (intel, trace, recall, resolve, valve, gov)" })
    const opts = { namespace: "substrate", codemode: deps.codemode }
    for (const d of defs) {
      editor.add({
        name: d.name,
        options: opts,
        description: d.description,
        input: { type: "object", properties: d.properties, required: ["action"], additionalProperties: false },
        execute: d.execute,
      })
    }
  })

  return {
    executeValvePrune: (input: { readonly sessionID?: string; readonly mode?: PruningMode; readonly keepRecentSteps?: number; readonly full?: boolean }, contextSessionID?: string) =>
      executeValve({ action: "prune", ...input }, { sessionID: contextSessionID }),
  }
}
