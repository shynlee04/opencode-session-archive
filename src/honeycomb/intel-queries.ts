import type { Database } from "bun:sqlite"
import { estimateTokens } from "../archive/primitives.ts"
import { ValidationError, boundMarkdownToTokens, hasTable, safeQueryAll } from "../cli-renderers.ts"
import {
  classifyFileSector, computeMinHashSignature, computeNormalizedCstSha256,
  minHashJaccardSimilarity, normalizeRelPath, normalizeSymbolBodyTokens,
  type FileSector, type TestImpactEdgeKind,
} from "./analyzer-contract.ts"
import {
  parseJsonStrings, parsePositiveIntOption, queryIntelDrift,
  type IntelBoundaryRule, type IntelDriftBoundaryViolation, type IntelDriftCycle,
  type IntelDriftData, type IntelDriftDeadExport, type IntelDriftMonolith,
  type IntelDriftOptions, type IntelDriftResult,
} from "./intel-drift.ts"
import { computeCodebasePageRank } from "./pagerank.ts"

export { queryIntelDrift }
export type {
  IntelBoundaryRule, IntelDriftBoundaryViolation, IntelDriftCycle,
  IntelDriftData, IntelDriftDeadExport, IntelDriftMonolith, IntelDriftOptions, IntelDriftResult,
}

export type IntelActionVerb = "overview" | "impact" | "similar" | "drift"
export type IntelSimilarMatchKind = "exact_cst" | "minhash" | "name_match"

export interface IntelQueryResult<TData = Record<string, unknown>, TAction extends IntelActionVerb = IntelActionVerb> {
  readonly action: TAction; readonly markdown: string; readonly tokens: number
  readonly maxTokens: number; readonly truncated: boolean; readonly data: TData
}
export interface IntelOverviewHub {
  readonly path: string; readonly sector: FileSector; readonly loc: number; readonly pagerank: number
  readonly inDegree: number; readonly outDegree: number
  readonly symbols: readonly { readonly name: string; readonly startLine: number; readonly endLine: number; readonly anchor: string }[]
}
export interface IntelOverviewData {
  readonly indexed: boolean; readonly totalFiles: number
  readonly sectorSummary: Readonly<Record<FileSector, number>>; readonly hubs: readonly IntelOverviewHub[]
}
export interface IntelOverviewOptions {
  readonly focusPaths?: readonly string[]; readonly rootDir?: string; readonly maxTokens?: number
  readonly maxFiles?: number; readonly maxSymbolsPerFile?: number
}
export interface IntelImpactedTest {
  readonly testPath: string; readonly edgeKind: TestImpactEdgeKind; readonly weight: number
  readonly sourcePath: string; readonly sourceSymbol: string; readonly hop: 0 | 1 | 2; readonly anchor: string
}
export interface IntelBlastNode { readonly path: string; readonly sector: FileSector; readonly hop: 1 | 2; readonly anchor: string }
export interface IntelCallerAnchor {
  readonly fromPath: string; readonly fromSymbol: string; readonly toPath: string
  readonly toSymbol: string; readonly callLine: number; readonly anchor: string
}
export interface IntelCochangeHint {
  readonly targetPath: string; readonly path: string; readonly sector: FileSector; readonly coCommits: number
  readonly probability: number; readonly hidden: boolean; readonly recentSubjects: readonly string[]
}
export interface IntelImpactData {
  readonly indexed: boolean; readonly targets: readonly string[]; readonly symbol: string | null
  readonly impactedTests: readonly IntelImpactedTest[]; readonly testCommand: string | null
  readonly directDependents: readonly IntelBlastNode[]; readonly hop2Dependents: readonly IntelBlastNode[]
  readonly callers: readonly IntelCallerAnchor[]; readonly cochange: readonly IntelCochangeHint[]
}
export interface IntelImpactOptions {
  readonly paths?: readonly string[]; readonly path?: string; readonly symbol?: string
  readonly rootDir?: string; readonly maxTokens?: number
}
export interface IntelSimilarMember {
  readonly path: string; readonly qualifiedName: string; readonly startLine: number
  readonly endLine: number; readonly loc: number; readonly exported: boolean; readonly anchor: string
}
export interface IntelSimilarCluster {
  readonly matchKind: IntelSimilarMatchKind; readonly similarity: number
  readonly normCstSha256: string | null; readonly members: readonly IntelSimilarMember[]
}
export interface IntelSimilarData {
  readonly indexed: boolean; readonly threshold: number; readonly query: string | null
  readonly clusters: readonly IntelSimilarCluster[]
  readonly matches: readonly (IntelSimilarMember & { readonly similarity: number; readonly matchKind: IntelSimilarMatchKind })[]
}
export interface IntelSimilarOptions {
  readonly symbolName?: string; readonly query?: string; readonly path?: string; readonly codeSnippet?: string
  readonly threshold?: number; readonly rootDir?: string; readonly maxTokens?: number
}
export type IntelDispatchResult =
  | IntelQueryResult<IntelOverviewData, "overview">
  | IntelQueryResult<IntelImpactData, "impact">
  | IntelQueryResult<IntelSimilarData, "similar">
  | IntelQueryResult<IntelDriftData, "drift">

const TEST_PRIORITY: Readonly<Record<TestImpactEdgeKind, number>> = { observed_coverage: 3, static_import: 2, cochange: 1 }
const BEHAVIORAL_KINDS = new Set(["function", "method", "class"])

function parseThreshold(raw: unknown, fallback = 0.55): number {
  if (raw === undefined) return fallback
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw > 1) {
    throw new ValidationError(`Invalid threshold "${String(raw)}"; expected number in [0, 1]`, { field: "threshold" })
  }
  return raw
}
function parseOptionalString(raw: unknown, field: string): string | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== "string") throw new ValidationError(`Invalid ${field}; expected string`, { field })
  return raw
}
function parseOptionalStringArray(raw: unknown, field: string): readonly string[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw) || raw.some((item) => typeof item !== "string")) {
    throw new ValidationError(`Invalid ${field}; expected an array of strings`, { field })
  }
  return raw as string[]
}
const toBytes = (raw: unknown): Uint8Array =>
  raw instanceof Uint8Array ? raw : raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(0)
const hasNonZero = (buf: Uint8Array): boolean => buf.some((b) => b !== 0)
const leafName = (q: string): string => (q.lastIndexOf(".") >= 0 ? q.slice(q.lastIndexOf(".") + 1) : q)
const qMarks = (items: readonly string[]): string => items.map(() => "?").join(",")
function fileAnchor(db: Database, relPath: string): string {
  if (hasTable(db, "code_symbol")) {
    const sql = "SELECT start_line, end_line FROM code_symbol WHERE path = ? AND depth = 1 ORDER BY exported DESC, start_line ASC LIMIT 1"
    const s = safeQueryAll<{ start_line: number; end_line: number }>(db, sql, relPath)[0]
    if (s) return `[${relPath}:L${s.start_line}-L${s.end_line}]`
  }
  const f = hasTable(db, "code_file") ? safeQueryAll<{ loc: number }>(db, "SELECT loc FROM code_file WHERE path = ? LIMIT 1", relPath)[0] : undefined
  return `[${relPath}:L1-L${Math.max(1, f?.loc ?? 1)}]`
}
function buildResult<TAction extends IntelActionVerb, TData>(
  action: TAction, lines: readonly string[], maxTokens: number, data: TData, extraTruncated = false,
): IntelQueryResult<TData, TAction> {
  const b = boundMarkdownToTokens(lines, maxTokens)
  return { action, markdown: b.markdown, tokens: estimateTokens(b.markdown), maxTokens, truncated: b.truncated || extraTruncated, data }
}

export function queryIntelOverview(db: Database | null, options: IntelOverviewOptions = {}): IntelQueryResult<IntelOverviewData, "overview"> {
  const maxTokens = parsePositiveIntOption(options.maxTokens, "maxTokens", 800)
  const focusPaths = parseOptionalStringArray(options.focusPaths, "focusPaths")
  const maxFiles = parsePositiveIntOption(options.maxFiles, "maxFiles", 25)
  const maxSyms = parsePositiveIntOption(options.maxSymbolsPerFile, "maxSymbolsPerFile", 5)
  const emptySectors: Record<FileSector, number> = { planning: 0, code: 0, test: 0, config: 0 }

  const fileSql = "SELECT path, loc, pagerank FROM code_file ORDER BY pagerank DESC, loc DESC, path ASC"
  let files = db && hasTable(db, "code_file") ? safeQueryAll<{ path: string; loc: number; pagerank: number }>(db, fileSql) : []
  if (!db || files.length === 0) {
    const emptyMsg = "- Code graph unindexed (`index.sqlite` absent or empty; run `substrate sync` or wait for idle sync)."
    return buildResult("overview", ["## Intel Overview (unindexed)", emptyMsg], maxTokens, { indexed: false, totalFiles: 0, sectorSummary: emptySectors, hubs: [] })
  }
  if (files.every((f) => f.pagerank === 0) && hasTable(db, "code_import_edge")) {
    const scoreByPath = new Map(computeCodebasePageRank(db, { persist: false }).nodes.map((n) => [n.path, n.pagerank]))
    files = files.map((f) => ({ ...f, pagerank: scoreByPath.get(f.path) ?? 0 }))
  }
  const edgeSql = "SELECT from_path, to_path FROM code_import_edge"
  const edges = hasTable(db, "code_import_edge") ? safeQueryAll<{ from_path: string; to_path: string }>(db, edgeSql) : []
  const inDeg = new Map<string, number>(), outDeg = new Map<string, number>()
  for (const e of edges) {
    if (e.from_path === e.to_path) continue
    outDeg.set(e.from_path, (outDeg.get(e.from_path) ?? 0) + 1)
    inDeg.set(e.to_path, (inDeg.get(e.to_path) ?? 0) + 1)
  }
  const sectorSummary: Record<FileSector, number> = { planning: 0, code: 0, test: 0, config: 0 }
  for (const f of files) sectorSummary[classifyFileSector(f.path)] += 1
  const focusSet = new Set((focusPaths ?? []).map((p) => normalizeRelPath(p, options.rootDir)).filter(Boolean))
  const sorted = [...files].sort((a, b) =>
    Number(focusSet.has(b.path)) - Number(focusSet.has(a.path)) ||
    b.pagerank - a.pagerank || (inDeg.get(b.path) ?? 0) - (inDeg.get(a.path) ?? 0) || b.loc - a.loc || a.path.localeCompare(b.path),
  )
  const hasSym = hasTable(db, "code_symbol")
  let extraTruncated = files.length > maxFiles
  const symSql = "SELECT name, start_line, end_line FROM code_symbol WHERE path = ? AND depth = 1 AND exported = 1 ORDER BY start_line ASC LIMIT ?"
  const hubs: IntelOverviewHub[] = sorted.slice(0, maxFiles).map((f) => {
    const rawSyms = hasSym ? safeQueryAll<{ name: string; start_line: number; end_line: number }>(db, symSql, f.path, maxSyms + 1) : []
    if (rawSyms.length > maxSyms) extraTruncated = true
    return {
      path: f.path, sector: classifyFileSector(f.path), loc: f.loc, pagerank: f.pagerank,
      inDegree: inDeg.get(f.path) ?? 0, outDegree: outDeg.get(f.path) ?? 0,
      symbols: rawSyms.slice(0, maxSyms).map((s) => ({
        name: s.name, startLine: s.start_line, endLine: s.end_line, anchor: `[${f.path}:L${s.start_line}-L${s.end_line}]`,
      })),
    }
  })
  const cfgTag = sectorSummary.config > 0 ? `, config=${sectorSummary.config}` : ""
  const lines = [
    `## Intel Overview (${files.length} files | code=${sectorSummary.code}, test=${sectorSummary.test}, planning=${sectorSummary.planning}${cfgTag})`,
    ...hubs.map((h) => `- [${h.sector}] \`${h.path}\` (${h.loc}L, PR=${h.pagerank.toFixed(3)}, in=${h.inDegree}): ${h.symbols.map((s) => `${s.name} ${s.anchor}`).join(", ") || `[${h.path}:L1-L${Math.max(1, h.loc)}]`}`),
  ]
  return buildResult("overview", lines, maxTokens, { indexed: true, totalFiles: files.length, sectorSummary, hubs }, extraTruncated)
}

export function queryIntelImpact(db: Database | null, options: IntelImpactOptions): IntelQueryResult<IntelImpactData, "impact"> {
  const maxTokens = parsePositiveIntOption(options.maxTokens, "maxTokens", 600)
  const pathsArg = parseOptionalStringArray(options.paths, "paths")
  const pathArg = parseOptionalString(options.path, "path")
  const symbolArg = parseOptionalString(options.symbol, "symbol")
  const rawList = [...(pathsArg ?? []), ...(pathArg !== undefined ? [pathArg] : [])]
  const targets = [...new Set(rawList.map((p) => p.trim()).filter(Boolean).map((p) => normalizeRelPath(p, options.rootDir)).filter(Boolean))]
  if (targets.length === 0) throw new ValidationError('intel.impact requires at least one non-empty path in "paths"', { field: "paths" })
  const symbol = symbolArg?.trim() || null
  const hasAny = Boolean(db && ["code_file", "code_import_edge", "test_impact_edge", "git_cochange"].some((t) => hasTable(db, t)))
  if (!db || !hasAny) {
    return buildResult(
      "impact", [`## Intel Impact · \`${targets.join(", ")}\``, "- Code graph unindexed (`index.sqlite` absent or empty)."], maxTokens,
      { indexed: false, targets, symbol, impactedTests: [], testCommand: null, directDependents: [], hop2Dependents: [], callers: [], cochange: [] },
    )
  }
  const targetSet = new Set(targets), directSrc = new Map<string, string>(), hop2Src = new Map<string, string>()
  const addReverse = (table: "code_import_edge" | "code_call_edge", seed: readonly string[], dest: Map<string, string>, excl: ReadonlySet<string>) => {
    if (seed.length === 0 || !hasTable(db, table)) return
    const sql = `SELECT DISTINCT from_path, to_path FROM ${table} WHERE to_path IN (${qMarks(seed)}) ORDER BY from_path ASC, to_path ASC`
    for (const r of safeQueryAll<{ from_path: string; to_path: string }>(db, sql, ...seed)) {
      if (!targetSet.has(r.from_path) && !excl.has(r.from_path) && !dest.has(r.from_path)) dest.set(r.from_path, r.to_path)
    }
  }
  addReverse("code_import_edge", targets, directSrc, targetSet)
  const callSql =
    "SELECT from_path, from_symbol, to_path, to_symbol, call_line FROM code_call_edge " +
    `WHERE to_path IN (${qMarks(targets)}) ORDER BY from_path ASC, call_line ASC`
  const rawCallers = hasTable(db, "code_call_edge")
    ? safeQueryAll<{ from_path: string; from_symbol: string; to_path: string; to_symbol: string; call_line: number }>(db, callSql, ...targets)
    : []
  const activeCallers = symbol ? rawCallers.filter((c) => c.to_symbol === symbol || leafName(c.to_symbol) === symbol) : rawCallers
  for (const c of activeCallers) if (!targetSet.has(c.from_path) && !directSrc.has(c.from_path)) directSrc.set(c.from_path, c.to_path)
  const directSet = new Set(directSrc.keys()), hop1Seed = [...directSet].filter((p) => classifyFileSector(p) !== "test")
  addReverse("code_import_edge", hop1Seed, hop2Src, directSet)
  addReverse("code_call_edge", hop1Seed, hop2Src, directSet)
  const directDependents: IntelBlastNode[] = hop1Seed.sort().map((p) => ({
    path: p, sector: classifyFileSector(p), hop: 1 as const, anchor: fileAnchor(db, p),
  }))
  const hop2Dependents: IntelBlastNode[] = [...hop2Src.keys()].filter((p) => classifyFileSector(p) !== "test").sort()
    .map((p) => ({ path: p, sector: classifyFileSector(p), hop: 2 as const, anchor: fileAnchor(db, p) }))
  const callers: IntelCallerAnchor[] = activeCallers.slice(0, 15).map((c) => ({
    fromPath: c.from_path, fromSymbol: c.from_symbol, toPath: c.to_path, toSymbol: c.to_symbol,
    callLine: c.call_line, anchor: `[${c.from_path}:L${c.call_line}-L${c.call_line}]`,
  }))

  const coMap = new Map<string, IntelCochangeHint>()
  if (hasTable(db, "git_cochange")) {
    const coSql =
      "SELECT file_a, file_b, co_commits, prob_a_given_b, prob_b_given_a, has_static_edge, recent_subjects_json " +
      `FROM git_cochange WHERE file_a IN (${qMarks(targets)}) OR file_b IN (${qMarks(targets)}) ` +
      "ORDER BY has_static_edge ASC, co_commits DESC, jaccard DESC"
    for (const r of safeQueryAll<{
      file_a: string; file_b: string; co_commits: number; prob_a_given_b: number
      prob_b_given_a: number; has_static_edge: number; recent_subjects_json: string
    }>(db, coSql, ...targets, ...targets)) {
      const targetPath = targetSet.has(r.file_a) ? r.file_a : r.file_b
      const otherPath = r.file_a === targetPath ? r.file_b : r.file_a
      if (targetSet.has(otherPath)) continue
      const probability = Number((r.file_a === targetPath ? r.prob_b_given_a : r.prob_a_given_b).toFixed(3))
      const hidden = r.has_static_edge === 0, prev = coMap.get(otherPath)
      const better = !prev || (hidden && !prev.hidden) ||
        (hidden === prev.hidden && (r.co_commits > prev.coCommits || (r.co_commits === prev.coCommits && probability > prev.probability)))
      if (better) {
        coMap.set(otherPath, {
          targetPath, path: otherPath, sector: classifyFileSector(otherPath), coCommits: r.co_commits,
          probability, hidden, recentSubjects: parseJsonStrings(r.recent_subjects_json).slice(0, 2),
        })
      }
    }
  }
  const cochange = [...coMap.values()].sort(
    (a, b) => Number(b.hidden) - Number(a.hidden) || b.coCommits - a.coCommits || b.probability - a.probability || a.path.localeCompare(b.path),
  )

  const rankTest = (a: IntelImpactedTest, b: IntelImpactedTest): number =>
    TEST_PRIORITY[b.edgeKind] - TEST_PRIORITY[a.edgeKind] ||
    Number(Boolean(symbol && b.sourceSymbol === symbol)) - Number(Boolean(symbol && a.sourceSymbol === symbol)) ||
    a.hop - b.hop || b.weight - a.weight || a.testPath.localeCompare(b.testPath)
  const testBest = new Map<string, IntelImpactedTest>()
  const pushTest = (testPath: string, edgeKind: TestImpactEdgeKind, weight: number, sourcePath: string, sourceSymbol: string, hop: 0 | 1 | 2) => {
    const cand: IntelImpactedTest = { testPath, edgeKind, weight, sourcePath, sourceSymbol, hop, anchor: fileAnchor(db, testPath) }
    const prev = testBest.get(testPath)
    if (!prev || rankTest(cand, prev) < 0) testBest.set(testPath, cand)
  }

  const allSources = [...targets, ...directDependents.map((d) => d.path), ...hop2Dependents.map((d) => d.path)]
  if (allSources.length > 0 && hasTable(db, "test_impact_edge")) {
    const tiSql = `SELECT source_path, source_symbol, test_path, edge_kind, weight FROM test_impact_edge WHERE source_path IN (${qMarks(allSources)})`
    type TiRow = { source_path: string; source_symbol: string; test_path: string; edge_kind: TestImpactEdgeKind; weight: number }
    for (const r of safeQueryAll<TiRow>(db, tiSql, ...allSources)) {
      if (!(r.edge_kind in TEST_PRIORITY)) continue
      const hop: 0 | 1 | 2 = targetSet.has(r.source_path) ? 0 : directSet.has(r.source_path) ? 1 : 2
      pushTest(r.test_path, r.edge_kind, r.weight, r.source_path, r.source_symbol, hop)
    }
  }
  for (const [p, src] of directSrc.entries()) if (classifyFileSector(p) === "test") pushTest(p, "static_import", 1, src, "*", 0)
  for (const [p, src] of hop2Src.entries()) if (classifyFileSector(p) === "test") pushTest(p, "static_import", 0.7, src, "*", 1)
  for (const c of cochange) if (c.sector === "test") pushTest(c.path, "cochange", c.probability, c.targetPath, "*", 0)

  const impactedTests = [...testBest.values()].sort(rankTest)
  const testCommand = impactedTests.length > 0 ? `bun test ${impactedTests.map((t) => t.testPath).join(" ")}` : null
  const testsLine = impactedTests.map((t) => `${t.anchor} (${t.edgeKind}, w=${t.weight.toFixed(2)})`).join(", ")
  const callersLine = callers.slice(0, 8).map((c) => `${c.anchor} \`${c.fromSymbol}->${c.toSymbol}\``).join(", ")
  const coLine = cochange.slice(0, 8)
    .map((c) => `\`${c.path}\` [${c.sector}${c.hidden ? ",hidden" : ""}] (${c.coCommits}x, P=${Math.round(c.probability * 100)}%)`)
    .join(", ")
  const lines = [
    `## Intel Impact · \`${targets.join(", ")}\`${symbol ? ` (\`${symbol}\`)` : ""}`,
    `- **Suggested Test Command:** ${testCommand ? `\`${testCommand}\`` : "none (no impacted tests indexed)"}`,
    `- **Impacted Tests (${impactedTests.length}):** ${testsLine || "none"}`,
    `- **Direct Blast Radius 1-hop (${directDependents.length}):** ${directDependents.map((d) => d.anchor).join(", ") || "none"}`,
    `- **Transitive Blast Radius 2-hop (${hop2Dependents.length}):** ${hop2Dependents.map((d) => d.anchor).join(", ") || "none"}`,
    ...(callers.length > 0 ? [`- **Callers (${callers.length}):** ${callersLine}`] : []),
    `- **Co-Change (${cochange.length}):** ${coLine || "none"}`,
  ]
  return buildResult(
    "impact", lines, maxTokens,
    { indexed: true, targets, symbol, impactedTests, testCommand, directDependents, hop2Dependents, callers, cochange },
    activeCallers.length > 15 || callers.length > 8 || cochange.length > 8,
  )
}

interface RawFpRow {
  readonly path: string; readonly qualified_name: string; readonly start_line: number; readonly end_line: number
  readonly loc: number; readonly norm_cst_sha256: string; readonly minhash_sig: Uint8Array
  readonly exported: number; readonly sym_kind: string | null
}
const toMember = (r: Pick<RawFpRow, "path" | "qualified_name" | "start_line" | "end_line" | "loc" | "exported">): IntelSimilarMember => ({
  path: r.path, qualifiedName: r.qualified_name, startLine: r.start_line, endLine: r.end_line,
  loc: r.loc, exported: Boolean(r.exported), anchor: `[${r.path}:L${r.start_line}-L${r.end_line}]`,
})
function unpackSlots(sig: Uint8Array): Uint32Array {
  const n = sig.byteLength >>> 2, out = new Uint32Array(n), v = new DataView(sig.buffer, sig.byteOffset, sig.byteLength)
  for (let i = 0; i < n; i++) out[i] = v.getUint32(i * 4, true)
  return out
}
function fastJaccard(a: Uint32Array, b: Uint32Array, minHits: number): number {
  const n = Math.min(a.length, b.length)
  if (n <= 0) return 0
  let hits = 0
  for (let i = 0; i < n; i++) { if (a[i] === b[i]) hits += 1; else if (hits + (n - 1 - i) < minHits) return 0 }
  return hits / n
}

export function queryIntelSimilar(db: Database | null, options: IntelSimilarOptions = {}): IntelQueryResult<IntelSimilarData, "similar"> {
  const maxTokens = parsePositiveIntOption(options.maxTokens, "maxTokens", 600)
  const threshold = parseThreshold(options.threshold, 0.55)
  const rawQuery = (parseOptionalString(options.symbolName, "symbolName") ?? parseOptionalString(options.query, "query") ?? "").trim()
  const pathArg = parseOptionalString(options.path, "path")
  const normPath = pathArg?.trim() ? normalizeRelPath(pathArg.trim(), options.rootDir) : null
  const snippet = parseOptionalString(options.codeSnippet, "codeSnippet")?.trim() || null

  if (!db || (!hasTable(db, "code_fingerprint") && !hasTable(db, "code_symbol"))) {
    return buildResult(
      "similar", ["## Intel Similar (unindexed)", "- Code fingerprint index unavailable (`index.sqlite` absent or empty)."], maxTokens,
      { indexed: false, threshold, query: rawQuery || null, clusters: [], matches: [] },
    )
  }

  const fpSql = hasTable(db, "code_symbol")
    ? "SELECT f.path, f.qualified_name, f.start_line, f.end_line, f.loc, f.norm_cst_sha256, f.minhash_sig, f.exported, s.kind AS sym_kind " +
      "FROM code_fingerprint f LEFT JOIN code_symbol s " +
      "ON s.path = f.path AND s.start_line = f.start_line AND s.qualified_name = f.qualified_name " +
      "ORDER BY f.path ASC, f.start_line ASC"
    : "SELECT path, qualified_name, start_line, end_line, loc, norm_cst_sha256, minhash_sig, exported, NULL AS sym_kind " +
      "FROM code_fingerprint ORDER BY path ASC, start_line ASC"
  const fps = hasTable(db, "code_fingerprint")
    ? safeQueryAll<RawFpRow>(db, fpSql).map((r) => ({ ...r, minhash_sig: toBytes(r.minhash_sig) }))
    : []
  const isBehavioral = (fp: RawFpRow): boolean => fp.loc >= 3 && (fp.sym_kind === null || BEHAVIORAL_KINDS.has(fp.sym_kind))
  const behavioralFps = fps.filter(isBehavioral)

  let extraTruncated = false
  const clusters: IntelSimilarCluster[] = []
  const flatMatches = new Map<string, IntelSimilarMember & { similarity: number; matchKind: IntelSimilarMatchKind }>()
  const pushCluster = (matchKind: IntelSimilarMatchKind, similarity: number, normCstSha256: string | null, members: readonly IntelSimilarMember[]) => {
    clusters.push({ matchKind, similarity: Number(similarity.toFixed(3)), normCstSha256, members })
  }
  const addMatch = (m: IntelSimilarMember, similarity: number, matchKind: IntelSimilarMatchKind) => {
    const key = `${m.path}::${m.qualifiedName}`, prev = flatMatches.get(key)
    if (!prev || similarity > prev.similarity || (similarity === prev.similarity && matchKind === "exact_cst")) {
      flatMatches.set(key, { ...m, similarity: Number(similarity.toFixed(3)), matchKind })
    }
  }
  const comparePool = (pool: readonly RawFpRow[], sha: string, sig: Uint8Array, selfKey: string | null) => {
    const exact: IntelSimilarMember[] = [], near: Array<{ member: IntelSimilarMember; sim: number }> = []
    for (const fp of pool) {
      if (selfKey && `${fp.path}::${fp.qualified_name}` === selfKey) continue
      if (fp.norm_cst_sha256 === sha) { const mem = toMember(fp); exact.push(mem); addMatch(mem, 1, "exact_cst") }
      else if (hasNonZero(sig) && hasNonZero(fp.minhash_sig)) {
        const sim = minHashJaccardSimilarity(sig, fp.minhash_sig)
        if (sim >= threshold) { const mem = toMember(fp); near.push({ member: mem, sim }); addMatch(mem, sim, "minhash") }
      }
    }
    near.sort((a, b) => b.sim - a.sim)
    return { exact, near }
  }

  if (snippet) {
    const tokens = normalizeSymbolBodyTokens(snippet), sha = computeNormalizedCstSha256(tokens), sig = computeMinHashSignature(tokens)
    const { exact, near } = comparePool(fps, sha, sig, null)
    if (exact.length > 0) pushCluster("exact_cst", 1, sha, exact)
    if (near.length > 0) pushCluster("minhash", near[0]!.sim, null, near.map((n) => n.member))
  } else if (rawQuery || normPath) {
    const qLower = rawQuery.toLowerCase(), qTokens = qLower.split(/[^a-z0-9_]+/).filter((t) => t.length >= 2)
    let seeds: readonly RawFpRow[]
    if (rawQuery) {
      const inScope = normPath ? fps.filter((f) => f.path === normPath) : fps
      let matched = inScope.filter((f) => f.qualified_name === rawQuery || leafName(f.qualified_name) === rawQuery)
      if (matched.length === 0) {
        matched = inScope.filter((f) => {
          const hay = `${f.qualified_name} ${f.path}`.toLowerCase()
          return hay.includes(qLower) || (qTokens.length > 0 && qTokens.every((t) => hay.includes(t)))
        })
      }
      if (matched.length > 12) { extraTruncated = true; seeds = matched.slice(0, 12) } else seeds = matched
    } else {
      seeds = behavioralFps.filter((f) => f.path === normPath)
    }

    for (const seed of seeds) {
      const seedMem = toMember(seed), pool = rawQuery ? (isBehavioral(seed) ? behavioralFps : fps) : behavioralFps
      const { exact, near } = comparePool(pool, seed.norm_cst_sha256, seed.minhash_sig, `${seed.path}::${seed.qualified_name}`)
      if (exact.length > 0) { addMatch(seedMem, 1, "exact_cst"); pushCluster("exact_cst", 1, seed.norm_cst_sha256, [seedMem, ...exact]) }
      if (near.length > 0) {
        if (exact.length === 0) addMatch(seedMem, near[0]!.sim, "minhash")
        pushCluster("minhash", near[0]!.sim, null, [seedMem, ...near.map((p) => p.member)])
      } else if (exact.length === 0 && rawQuery) {
        addMatch(seedMem, 1, "name_match"); pushCluster("name_match", 1, seed.norm_cst_sha256, [seedMem])
      }
    }
    if (flatMatches.size === 0 && rawQuery && hasTable(db, "code_symbol")) {
      type SymRow = { path: string; qualified_name: string; name: string; start_line: number; end_line: number; exported: number }
      const symSql = "SELECT path, qualified_name, name, start_line, end_line, exported FROM code_symbol ORDER BY path ASC, start_line ASC"
      for (const s of safeQueryAll<SymRow>(db, symSql)) {
        const qName = s.qualified_name || s.name, hay = `${qName} ${s.path}`.toLowerCase()
        if (hay.includes(qLower) || (qTokens.length > 0 && qTokens.some((t) => hay.includes(t)))) {
          if (flatMatches.size >= 15) { extraTruncated = true; break }
          const loc = Math.max(1, s.end_line - s.start_line + 1)
          addMatch(toMember({ path: s.path, qualified_name: qName, start_line: s.start_line, end_line: s.end_line, loc, exported: s.exported }), 0.5, "name_match")
        }
      }
      if (flatMatches.size > 0) pushCluster("name_match", 0.5, null, [...flatMatches.values()])
    }
  } else {
    const bySha = new Map<string, RawFpRow[]>()
    for (const fp of behavioralFps) { const l = bySha.get(fp.norm_cst_sha256) ?? []; l.push(fp); bySha.set(fp.norm_cst_sha256, l) }
    for (const [sha, group] of bySha.entries()) {
      if (group.length < 2) continue
      const members = group.map(toMember)
      for (const m of members) addMatch(m, 1, "exact_cst")
      pushCluster("exact_cst", 1, sha, members)
    }
    const cands = behavioralFps.filter((f) => hasNonZero(f.minhash_sig)), unpacked = cands.map((c) => unpackSlots(c.minhash_sig))
    let pairCount = 0
    outer: for (let i = 0; i < cands.length; i++) {
      const a = cands[i]!, slotsA = unpacked[i]!, minHits = Math.ceil(threshold * slotsA.length)
      for (let j = i + 1; j < cands.length; j++) {
        const b = cands[j]!
        if (a.norm_cst_sha256 === b.norm_cst_sha256 || (a.path === b.path && a.qualified_name === b.qualified_name)) continue
        const sim = fastJaccard(slotsA, unpacked[j]!, minHits)
        if (sim >= threshold) {
          if (pairCount >= 500) { extraTruncated = true; break outer }
          pairCount += 1
          const ma = toMember(a), mb = toMember(b)
          addMatch(ma, sim, "minhash"); addMatch(mb, sim, "minhash")
          pushCluster("minhash", sim, null, [ma, mb])
        }
      }
    }
  }

  const maxLocOf = (c: IntelSimilarCluster): number => c.members.reduce((max, m) => (m.loc > max ? m.loc : max), 0)
  const dedupClusters: IntelSimilarCluster[] = [], seenKeys = new Set<string>()
  for (const c of clusters.sort((a, b) =>
    b.similarity - a.similarity || maxLocOf(b) - maxLocOf(a) || b.members.length - a.members.length ||
    (a.members[0]?.path ?? "").localeCompare(b.members[0]?.path ?? "") ||
    (a.members[0]?.qualifiedName ?? "").localeCompare(b.members[0]?.qualifiedName ?? ""),
  )) {
    const key = `${c.matchKind}:${c.members.map((m) => `${m.path}#${m.qualifiedName}`).sort().join("|")}`
    if (!seenKeys.has(key)) { seenKeys.add(key); dedupClusters.push(c) }
  }
  const matches = [...flatMatches.values()].sort((a, b) => b.similarity - a.similarity || a.path.localeCompare(b.path) || a.startLine - b.startLine)
  if (dedupClusters.length > 20) extraTruncated = true
  const clusterLines = dedupClusters.slice(0, 20).map((c) => {
    const shown = c.members.slice(0, 6), omitted = c.members.length - shown.length
    if (omitted > 0) extraTruncated = true
    const body = shown.map((m) => `${m.anchor} \`${m.qualifiedName}\``).join(" <-> ")
    return `- [${c.matchKind} sim=${c.similarity.toFixed(2)}] ${body}${omitted > 0 ? ` (+${omitted} more)` : ""}`
  })
  const label = rawQuery ? ` · \`${rawQuery}\`` : normPath ? ` · \`${normPath}\`` : ""
  const lines = [
    `## Intel Similar${label} (${dedupClusters.length} clusters, ${matches.length} matches, threshold=${threshold})`,
    ...(clusterLines.length > 0 ? clusterLines : ["- No duplicate or near-duplicate symbols found above threshold."]),
  ]
  return buildResult("similar", lines, maxTokens, { indexed: true, threshold, query: rawQuery || null, clusters: dedupClusters, matches }, extraTruncated)
}

export function dispatchIntelQuery(db: Database | null, action: string, params: Record<string, unknown> = {}): IntelDispatchResult {
  const normalized = typeof action === "string" ? action.trim().toLowerCase() : ""
  if (normalized === "overview") return queryIntelOverview(db, params as IntelOverviewOptions)
  if (normalized === "impact") return queryIntelImpact(db, params as IntelImpactOptions)
  if (normalized === "similar") return queryIntelSimilar(db, params as IntelSimilarOptions)
  if (normalized === "drift") return queryIntelDrift(db, params as IntelDriftOptions)
  throw new ValidationError(
    `Unknown action "${String(action)}" for substrate.intel; expected overview | impact | similar | drift`,
    { field: "action", details: { tool: "substrate.intel", received: action, allowed: ["overview", "impact", "similar", "drift"] } },
  )
}
