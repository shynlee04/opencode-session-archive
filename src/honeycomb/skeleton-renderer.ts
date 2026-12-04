import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import path from "node:path"
import type { Database } from "bun:sqlite"
import { estimateTokens, JIT_SKELETON_MARKER, normalizeRepoPath, resolveDiskPath, sha256Hex } from "../archive/primitives.ts"
import {
  type CodeFileRow, type CodeImportEdgeRow, type CodeLanguageAnalyzer, type CodeSymbolRow,
  type ExtractedImport, type ExtractedSymbol, type L1GitCochangePayload, type L1RecordTestImpactPayload,
  type L1ReindexFilesPayload, type ProcessL1OutboxResult, type SymbolKind, type TestImpactEdgeKind,
  type TestImpactEdgeRecord, THREE_SECTOR_EXCLUDED_DIRS,
  isPlanningGovernanceDoc, isThreeSectorDefaultExcluded, normalizeRelPath,
} from "./analyzer-contract.ts"
import { mineGitCochange, updateGitCoChangeIncremental } from "./cochange.ts"
import type { EffectOutboxRow } from "./outbox-repo.ts"
import {
  type AnalyzedFileWriteEntry, defaultCodeLanguageAnalyzer, ensureCodeGraphSchema,
  recordTestImpactEdges, syncAnalyzedFilesToDb,
} from "./ts-bun-analyzer.ts"

export interface SkeletonizeOptions {
  readonly rootDir?: string; readonly knownPaths?: ReadonlySet<string>
  readonly closureFactoryMinLines?: number; readonly factoryLineThreshold?: number
  readonly includePrivate?: boolean; readonly analyzer?: CodeLanguageAnalyzer
}
export interface QueryAstSkeletonOptions { readonly includePrivate?: boolean; readonly rootDir?: string }
export interface SkeletonizeResult {
  readonly filePath: string; readonly loc: number; readonly rawChars: number; readonly rawTokens: number
  readonly skeletonChars: number; readonly skeletonTokens: number; readonly reductionRatio: number
  readonly exports: readonly string[]; readonly imports: readonly ExtractedImport[]
  readonly symbols: readonly ExtractedSymbol[]; readonly skeletonText: string
}
export interface IndexCodebaseOptions {
  readonly paths?: readonly string[]; readonly relPaths?: readonly string[]; readonly subDirs?: readonly string[]
  readonly subDir?: string; readonly force?: boolean; readonly forceRebuild?: boolean
  readonly closureFactoryMinLines?: number; readonly factoryLineThreshold?: number; readonly analyzer?: CodeLanguageAnalyzer
}
export interface IndexCodebaseStats {
  readonly totalFiles: number; readonly parsedFiles: number; readonly skippedWarmFiles: number
  readonly skippedUnchangedFiles: number; readonly removedFiles: number; readonly totalLoc: number
  readonly totalRawTokens: number; readonly totalSkeletonTokens: number; readonly reductionRatio: number
  readonly tokenReductionPct: number; readonly totalSymbols: number; readonly extractedSymbols: number
  readonly depth1Symbols: number; readonly depth2Symbols: number; readonly totalImportEdges: number
  readonly importEdges: number; readonly totalCallEdges: number; readonly totalTestImpactEdges: number
  readonly totalFingerprints: number; readonly elapsedMs: number
}
export interface AstSkeletonView {
  readonly path: string; readonly blob_sha: string; readonly loc: number; readonly raw_tokens: number
  readonly skeleton_tokens: number; readonly reduction_ratio: number; readonly pagerank: number
  readonly updated_at: number; readonly skeleton_text: string; readonly symbols: readonly ExtractedSymbol[]
  readonly imports: readonly {
    readonly to_path: string; readonly specifier: string; readonly specifiers: readonly string[]
    readonly symbols: readonly string[]; readonly is_type_only: boolean
  }[]
  readonly imported_by: readonly {
    readonly from_path: string; readonly specifier: string; readonly specifiers: readonly string[]
    readonly symbols: readonly string[]; readonly is_type_only: boolean
  }[]
}
export interface SymbolSliceView {
  readonly path: string; readonly symbol: string | null; readonly qualified_name: string | null
  readonly kind: SymbolKind | null; readonly depth: number | null; readonly parent_symbol: string | null
  readonly start_line: number; readonly end_line: number; readonly line_count: number
  readonly slice_tokens: number; readonly raw_file_tokens: number; readonly header: string; readonly slice_text: string
}
export interface JitReadSkeletonMeta {
  readonly startLine: number; readonly endLine: number; readonly totalLines: number | null; readonly isTruncated: boolean
}

const capSignatureHeader = (header: string): string => {
  const trimmed = header.trim()
  return trimmed.length > 120 ? `${trimmed.slice(0, 117).trimEnd()}...` : trimmed
}

export function filterAstSkeletonSymbols(symbols: readonly ExtractedSymbol[], includePrivate = false): ExtractedSymbol[] {
  if (includePrivate) return [...symbols]
  const includedDepth1 = new Set<string>()
  for (const s of symbols) if (s.depth === 1 && s.exported) includedDepth1.add(s.name)
  if (includedDepth1.size === 0) return [...symbols]
  return symbols.filter((s) => (s.depth === 1 ? s.exported : Boolean((s.parent_symbol && includedDepth1.has(s.parent_symbol)) || s.exported)))
}

export function renderAstSkeleton(
  target: {
    readonly path?: string; readonly filePath?: string; readonly loc: number
    readonly imports?: readonly { readonly to_path?: string; readonly resolvedPath?: string | null; readonly specifier: string }[]
    readonly importHeaderLine?: string | null; readonly symbols: readonly ExtractedSymbol[]
  },
  options?: { readonly includePrivate?: boolean },
): string {
  const normPath = normalizeRelPath(target.path ?? target.filePath ?? "")
  const visibleSymbols = filterAstSkeletonSymbols(target.symbols, Boolean(options?.includePrivate))
  const skeletonLines: string[] = [`// ${normPath} (${target.loc} LOC)`]

  if (target.importHeaderLine) {
    skeletonLines.push(target.importHeaderLine)
  } else if (target.imports && target.imports.length > 0) {
    skeletonLines.push(`// imports: ${target.imports.map((im) => im.resolvedPath ?? im.to_path ?? im.specifier).join(", ")}`)
  }
  for (const sym of visibleSymbols) {
    const rangeTag = `[L${sym.start_line}-L${sym.end_line}]`
    const cleanedSig = sym.signature
      .replace(/\s*\{\s*\/\*\s*L\d+-L\d+\s*\*\/\s*\}\s*$/, "")
      .replace(/\s*\/\*\s*L\d+-L\d+\s*\*\/\s*$/, "")
      .trim()
    const lineBody = cleanedSig.includes(rangeTag) ? cleanedSig : `${capSignatureHeader(cleanedSig)} ${rangeTag}`
    skeletonLines.push(sym.depth === 2 ? `  ${lineBody}` : lineBody)
  }
  return skeletonLines.join("\n")
}

function renderAnalyzedSkeleton(analyzed: {
  readonly path: string; readonly loc: number; readonly imports: readonly ExtractedImport[]; readonly symbols: readonly ExtractedSymbol[]
}, includePrivate = false): string {
  return renderAstSkeleton(
    { filePath: analyzed.path, loc: analyzed.loc, imports: analyzed.imports, symbols: analyzed.symbols },
    { includePrivate },
  )
}

export function skeletonizeSource(filePath: string, sourceText: string, options: SkeletonizeOptions = {}): SkeletonizeResult {
  const analyzer = options.analyzer ?? defaultCodeLanguageAnalyzer
  const analyzed = analyzer.analyze(filePath, sourceText, {
    rootDir: options.rootDir, knownPaths: options.knownPaths,
    closureFactoryMinLines: options.closureFactoryMinLines, factoryLineThreshold: options.factoryLineThreshold,
    includePrivate: options.includePrivate,
  })
  const skeletonText = renderAnalyzedSkeleton(analyzed, options.includePrivate ?? false)
  const skeletonTokens = estimateTokens(skeletonText)
  return {
    filePath: analyzed.path, loc: analyzed.loc, rawChars: analyzed.rawChars, rawTokens: analyzed.rawTokens,
    skeletonChars: skeletonText.length, skeletonTokens,
    reductionRatio: analyzed.rawTokens > 0 ? 1 - skeletonTokens / analyzed.rawTokens : 0,
    exports: analyzed.exports, imports: analyzed.imports, symbols: analyzed.symbols, skeletonText,
  }
}

export function skeletonizeFile(rootDir: string, relPath: string, options: SkeletonizeOptions = {}): SkeletonizeResult {
  const normPath = normalizeRepoPath(relPath, rootDir)
  const sourceText = readFileSync(path.join(rootDir, normPath), "utf8")
  return skeletonizeSource(normPath, sourceText, { ...options, rootDir: options.rootDir ?? rootDir })
}

function walkCodeFiles(rootDir: string, startDir: string, out: string[]): void {
  if (!existsSync(startDir)) return
  const walk = (dir: string): void => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (ent.isDirectory()) {
        if (!THREE_SECTOR_EXCLUDED_DIRS.has(ent.name)) walk(path.join(dir, ent.name))
      } else if (/\.(?:ts|tsx)$/.test(ent.name) && !ent.name.endsWith(".d.ts")) {
        const rel = normalizeRelPath(path.relative(rootDir, path.join(dir, ent.name)))
        if (!isThreeSectorDefaultExcluded(rel)) out.push(rel)
      }
    }
  }
  walk(startDir)
}

export function collectTypeScriptFiles(rootDir: string, subDir?: string): string[] {
  const results: string[] = []
  if (subDir !== undefined) {
    walkCodeFiles(rootDir, path.join(rootDir, subDir), results)
    return [...new Set(results)].sort()
  }
  for (const rootEntry of ["index.ts", "tui.tsx"]) {
    const abs = path.join(rootDir, rootEntry)
    if (existsSync(abs) && statSync(abs).isFile()) results.push(rootEntry)
  }
  for (const dirName of ["src", "test", "packages"]) walkCodeFiles(rootDir, path.join(rootDir, dirName), results)
  return [...new Set(results)].sort()
}

export function collectThreeSectorFiles(rootDir: string): string[] {
  const results = new Set<string>(collectTypeScriptFiles(rootDir))
  for (const docName of ["AGENTS.md", "GLOSSARY.md", "STRUCTURE.md", "PROJECT.md", "ROADMAP.md", "STATE.md"]) {
    const abs = path.join(rootDir, docName)
    if (existsSync(abs) && statSync(abs).isFile()) results.add(docName)
  }
  const walkPlanningDir = (dir: string): void => {
    if (!existsSync(dir)) return
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name), rel = normalizeRelPath(path.relative(rootDir, full))
      if (isThreeSectorDefaultExcluded(rel)) continue
      if (ent.isDirectory()) walkPlanningDir(full)
      else if (ent.isFile() && isPlanningGovernanceDoc(rel)) results.add(rel)
    }
  }
  walkPlanningDir(path.join(rootDir, ".planning"))
  walkPlanningDir(path.join(rootDir, "docs", "agents"))
  return [...results].sort()
}

const resolveDbAndRootDir = (first: Database | string, second: string | Database) =>
  typeof first === "string" ? { rootDir: first, db: second as Database } : { db: first, rootDir: second as string }

export function indexCodebase(
  first: Database | string,
  second: string | Database,
  pathsOrOptions?: readonly string[] | IndexCodebaseOptions,
): IndexCodebaseStats {
  const t0 = performance.now()
  const { db, rootDir } = resolveDbAndRootDir(first, second)
  ensureCodeGraphSchema(db)

  let explicitPaths: readonly string[] | undefined
  let options: IndexCodebaseOptions = {}
  if (Array.isArray(pathsOrOptions)) explicitPaths = pathsOrOptions
  else if (pathsOrOptions && typeof pathsOrOptions === "object") {
    options = pathsOrOptions as IndexCodebaseOptions
    explicitPaths = options.paths ?? options.relPaths
  }

  const analyzer = options.analyzer ?? defaultCodeLanguageAnalyzer
  const force = Boolean(options.force ?? options.forceRebuild)
  const discoveredPaths = explicitPaths ?? (
    options.subDirs !== undefined
      ? options.subDirs.flatMap((sd) => collectTypeScriptFiles(rootDir, sd))
      : options.subDir !== undefined
        ? collectTypeScriptFiles(rootDir, options.subDir)
        : collectThreeSectorFiles(rootDir)
  )
  const targetPaths = [...new Set(discoveredPaths.map((p) => normalizeRelPath(p, rootDir)).filter(Boolean))].sort()
  const targetPathSet = new Set<string>(targetPaths)
  const knownPaths = new Set<string>(targetPaths)

  const existingRows = db
    .query("SELECT path, blob_sha, loc, raw_tokens, skeleton_tokens FROM code_file")
    .all() as { path: string; blob_sha: string; loc: number; raw_tokens: number; skeleton_tokens: number }[]
  const existingByPath = new Map(existingRows.map((r) => [r.path, r]))
  for (const r of existingRows) {
    if (targetPathSet.has(r.path) || existsSync(path.join(rootDir, r.path))) knownPaths.add(r.path)
  }
  const removedPaths: string[] = []
  for (const r of existingRows) {
    if (explicitPaths === undefined ? !targetPathSet.has(r.path) : !existsSync(path.join(rootDir, r.path))) {
      removedPaths.push(r.path)
    }
  }

  const toUpdate: AnalyzedFileWriteEntry[] = []
  let skippedWarmFiles = 0, totalLoc = 0, totalRawTokens = 0, totalSkeletonTokens = 0
  for (const relPath of targetPaths) {
    const absPath = path.join(rootDir, relPath)
    if (!existsSync(absPath)) {
      if (existingByPath.has(relPath) && !removedPaths.includes(relPath)) removedPaths.push(relPath)
      continue
    }
    if (!analyzer.supports(relPath)) continue
    const rawBytes = readFileSync(absPath), blobSha = sha256Hex(rawBytes)
    const prev = existingByPath.get(relPath)
    if (!force && prev !== undefined && prev.blob_sha === blobSha) {
      skippedWarmFiles++; totalLoc += prev.loc; totalRawTokens += prev.raw_tokens; totalSkeletonTokens += prev.skeleton_tokens
      continue
    }
    const analyzed = analyzer.analyze(relPath, rawBytes.toString("utf8"), {
      rootDir, knownPaths, closureFactoryMinLines: options.closureFactoryMinLines, factoryLineThreshold: options.factoryLineThreshold,
    })
    const skeletonText = renderAnalyzedSkeleton(analyzed)
    const skeletonTokens = estimateTokens(skeletonText)
    totalLoc += analyzed.loc; totalRawTokens += analyzed.rawTokens; totalSkeletonTokens += skeletonTokens
    toUpdate.push({ analyzed, skeletonText, skeletonTokens })
  }

  syncAnalyzedFilesToDb(db, toUpdate, removedPaths)

  const symCounts = db
    .query("SELECT COUNT(*) AS total, SUM(CASE WHEN depth = 2 THEN 1 ELSE 0 END) AS d2 FROM code_symbol")
    .get() as { total: number; d2: number | null }
  const edgeCounts = db.query("SELECT COUNT(*) AS total FROM code_import_edge").get() as { total: number }
  const callCounts = db.query("SELECT COUNT(*) AS total FROM code_call_edge").get() as { total: number }
  const impactCounts = db.query("SELECT COUNT(*) AS total FROM test_impact_edge").get() as { total: number }
  const fpCounts = db.query("SELECT COUNT(*) AS total FROM code_fingerprint").get() as { total: number }
  const reductionRatio = totalRawTokens > 0 ? 1 - totalSkeletonTokens / totalRawTokens : 0
  const depth2Symbols = symCounts.d2 ?? 0

  return {
    totalFiles: skippedWarmFiles + toUpdate.length, parsedFiles: toUpdate.length,
    skippedWarmFiles, skippedUnchangedFiles: skippedWarmFiles, removedFiles: removedPaths.length,
    totalLoc, totalRawTokens, totalSkeletonTokens, reductionRatio, tokenReductionPct: reductionRatio * 100,
    totalSymbols: symCounts.total, extractedSymbols: symCounts.total,
    depth1Symbols: Math.max(0, symCounts.total - depth2Symbols), depth2Symbols,
    totalImportEdges: edgeCounts.total, importEdges: edgeCounts.total,
    totalCallEdges: callCounts.total, totalTestImpactEdges: impactCounts.total,
    totalFingerprints: fpCounts.total, elapsedMs: performance.now() - t0,
  }
}

function hasCodeGraphTable(db: Database, tableName: string): boolean {
  return db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(tableName) !== null
}

export function readAstSkeleton(db: Database, filePath: string, options?: QueryAstSkeletonOptions): AstSkeletonView | null {
  try { ensureCodeGraphSchema(db) } catch { /* read-only handle */ }
  if (!hasCodeGraphTable(db, "code_file")) return null
  const normCandidate = normalizeRepoPath(filePath, options?.rootDir ?? process.cwd())
  let fileRow = db.query("SELECT * FROM code_file WHERE path = ?").get(normCandidate) as CodeFileRow | null
  let normPath = normCandidate
  if (!fileRow) {
    for (const marker of ["src/", "test/", ".planning/", "docs/agents/"]) {
      const idx = normCandidate.indexOf(marker)
      if (idx > 0) {
        const fallbackPath = normCandidate.slice(idx)
        fileRow = db.query("SELECT * FROM code_file WHERE path = ?").get(fallbackPath) as CodeFileRow | null
        if (fileRow) { normPath = fallbackPath; break }
      }
    }
  }
  if (!fileRow) return null

  const symbolRows = db.query("SELECT * FROM code_symbol WHERE path = ? ORDER BY start_line ASC, depth ASC").all(normPath) as CodeSymbolRow[]
  const outEdgeRows = db.query("SELECT * FROM code_import_edge WHERE from_path = ? ORDER BY to_path ASC").all(normPath) as CodeImportEdgeRow[]
  const inEdgeRows = db.query("SELECT * FROM code_import_edge WHERE to_path = ? ORDER BY from_path ASC").all(normPath) as CodeImportEdgeRow[]
  const allSymbols: ExtractedSymbol[] = symbolRows.map((s) => ({
    path: s.path, name: s.name, qualified_name: s.qualified_name || (s.parent_symbol ? `${s.parent_symbol}.${s.name}` : s.name),
    kind: s.kind, depth: (s.depth === 2 ? 2 : 1) as 1 | 2, parent_symbol: s.parent_symbol,
    start_line: s.start_line, end_line: s.end_line, signature: s.signature, exported: Boolean(s.exported),
  }))

  const includePrivate = Boolean(options?.includePrivate)
  const storedImportLine = fileRow.skeleton_text.split("\n").find((l) => l.startsWith("// imports: ")) ?? null
  const renderedSkeletonText = renderAstSkeleton(
    {
      path: fileRow.path, loc: fileRow.loc, importHeaderLine: storedImportLine,
      imports: outEdgeRows.map((e) => ({ to_path: e.to_path, specifier: e.specifier || e.to_path })), symbols: allSymbols,
    },
    { includePrivate },
  )
  const renderedSkeletonTokens = estimateTokens(renderedSkeletonText)

  const mapEdge = (e: CodeImportEdgeRow) => {
    const parsed = JSON.parse(e.symbols_json || e.specifiers_json || "[]") as string[]
    return { specifier: e.specifier ?? "", specifiers: parsed, symbols: parsed, is_type_only: Boolean(e.is_type_only) }
  }
  return {
    path: fileRow.path, blob_sha: fileRow.blob_sha, loc: fileRow.loc, raw_tokens: fileRow.raw_tokens,
    skeleton_tokens: renderedSkeletonTokens,
    reduction_ratio: fileRow.raw_tokens > 0 ? 1 - renderedSkeletonTokens / fileRow.raw_tokens : 0,
    pagerank: fileRow.pagerank, updated_at: fileRow.updated_at, skeleton_text: renderedSkeletonText,
    symbols: filterAstSkeletonSymbols(allSymbols, includePrivate),
    imports: outEdgeRows.map((e) => ({ to_path: e.to_path, ...mapEdge(e) })),
    imported_by: inEdgeRows.map((e) => ({ from_path: e.from_path, ...mapEdge(e) })),
  }
}

export const queryAstSkeleton = readAstSkeleton

export function readSymbolSlice(
  first: string | Database,
  second: Database | string,
  filePath: string,
  symbolOrLineRange: string | { readonly startLine: number; readonly endLine: number } | { readonly start_line: number; readonly end_line: number },
): SymbolSliceView | null {
  const { db, rootDir } = resolveDbAndRootDir(first, second)
  try { ensureCodeGraphSchema(db) } catch { /* read-only handle */ }
  const normPath = normalizeRepoPath(filePath, rootDir)
  const candidateAbs = path.join(rootDir, normPath)
  const absPath = existsSync(candidateAbs) ? candidateAbs : resolveDiskPath(filePath, rootDir)
  if (!existsSync(absPath)) return null

  const sourceText = readFileSync(absPath, "utf8"), lines = sourceText.split("\n"), rawFileTokens = estimateTokens(sourceText)
  let startLine: number, endLine: number
  let symbolName: string | null = null, kind: SymbolKind | null = null, depth: number | null = null, parentSymbol: string | null = null

  if (typeof symbolOrLineRange === "object") {
    startLine = Math.max(1, "startLine" in symbolOrLineRange ? symbolOrLineRange.startLine : symbolOrLineRange.start_line)
    endLine = Math.min(lines.length, "endLine" in symbolOrLineRange ? symbolOrLineRange.endLine : symbolOrLineRange.end_line)
  } else {
    const rangeMatch = /^\[?L?(\d+)\s*(?:-|\.\.)\s*L?(\d+)\]?$/i.exec(symbolOrLineRange.trim())
    if (rangeMatch) {
      startLine = Math.max(1, Number(rangeMatch[1])); endLine = Math.min(lines.length, Number(rangeMatch[2]))
    } else {
      const query = symbolOrLineRange.trim()
      const hasSymTable = hasCodeGraphTable(db, "code_symbol")
      const findSym = (sql: string, ...args: string[]) =>
        hasSymTable ? (db.query(sql).get(...args) as CodeSymbolRow | null) : null
      let row = findSym(
        "SELECT * FROM code_symbol WHERE path = ? AND qualified_name = ? ORDER BY start_line ASC LIMIT 1", normPath, query,
      )
      if (!row && query.includes(".")) {
        const [parent, child] = query.split(".", 2)
        row = findSym(
          "SELECT * FROM code_symbol WHERE path = ? AND parent_symbol = ? AND name = ? ORDER BY start_line ASC LIMIT 1",
          normPath, parent!, child!,
        )
      }
      if (!row) {
        row = findSym("SELECT * FROM code_symbol WHERE path = ? AND name = ? ORDER BY depth ASC, start_line ASC LIMIT 1", normPath, query)
      }
      if (!row) {
        const fallbackSkel = skeletonizeSource(normPath, sourceText, { rootDir })
        const matched = fallbackSkel.symbols.find((s) => s.qualified_name === query) ?? fallbackSkel.symbols.find((s) => s.name === query)
        if (!matched) return null
        startLine = matched.start_line; endLine = matched.end_line; symbolName = matched.qualified_name
        kind = matched.kind; depth = matched.depth; parentSymbol = matched.parent_symbol
      } else {
        startLine = row.start_line; endLine = row.end_line
        symbolName = row.qualified_name || (row.parent_symbol ? `${row.parent_symbol}.${row.name}` : row.name)
        kind = row.kind; depth = row.depth; parentSymbol = row.parent_symbol
      }
    }
  }

  if (startLine > endLine || startLine > lines.length) return null
  const clampedEnd = Math.min(lines.length, endLine)
  const numberedLines: string[] = []
  for (let L = startLine; L <= clampedEnd; L++) numberedLines.push(`L${L}: ${lines[L - 1] ?? ""}`)
  const metaParts: string[] = []
  if (symbolName) metaParts.push(symbolName)
  if (kind) metaParts.push(`kind=${kind}`)
  if (depth !== null) metaParts.push(`depth=${depth}`)
  const header = `// ${normPath} [L${startLine}-L${clampedEnd}]${metaParts.length > 0 ? ` (${metaParts.join(", ")})` : ""}`
  const sliceText = `${header}\n${numberedLines.join("\n")}`

  return {
    path: normPath, symbol: symbolName, qualified_name: symbolName, kind, depth, parent_symbol: parentSymbol,
    start_line: startLine, end_line: clampedEnd, line_count: clampedEnd - startLine + 1,
    slice_tokens: estimateTokens(sliceText), raw_file_tokens: rawFileTokens, header, slice_text: sliceText,
  }
}

export function indexSingleFileSkeleton(
  first: string | Database,
  second: Database | string,
  filePath: string,
  options?: { readonly analyzer?: CodeLanguageAnalyzer },
): AstSkeletonView | null {
  const { db, rootDir } = resolveDbAndRootDir(first, second)
  ensureCodeGraphSchema(db)
  const normPath = normalizeRepoPath(filePath, rootDir)
  const absPath = resolveDiskPath(filePath, rootDir)
  if (!existsSync(absPath)) return readAstSkeleton(db, normPath, { rootDir })

  let rawBytes: Buffer
  try {
    if (!statSync(absPath).isFile()) return readAstSkeleton(db, normPath, { rootDir })
    rawBytes = readFileSync(absPath)
  } catch {
    return readAstSkeleton(db, normPath, { rootDir })
  }

  const blobSha = sha256Hex(rawBytes)
  const existing = db.query("SELECT blob_sha FROM code_file WHERE path = ?").get(normPath) as { blob_sha: string } | null
  if (existing && existing.blob_sha === blobSha) return readAstSkeleton(db, normPath, { rootDir })

  const analyzer = options?.analyzer ?? defaultCodeLanguageAnalyzer
  if (!analyzer.supports(normPath)) return readAstSkeleton(db, normPath, { rootDir })
  const analyzed = analyzer.analyze(normPath, rawBytes.toString("utf8"), { rootDir })
  const skeletonText = renderAnalyzedSkeleton(analyzed)
  syncAnalyzedFilesToDb(db, [{ analyzed, skeletonText, skeletonTokens: estimateTokens(skeletonText) }], [])
  return readAstSkeleton(db, normPath, { rootDir })
}

export function buildJitReadSkeletonFooter(
  first: string | Database,
  second: Database | string,
  filePath: string,
  readMeta: JitReadSkeletonMeta,
): string | null {
  const isPartial = readMeta.isTruncated || readMeta.startLine > 1 || (readMeta.totalLines !== null && readMeta.endLine < readMeta.totalLines)
  if (!isPartial) return null
  const { db, rootDir } = resolveDbAndRootDir(first, second)
  const skel = indexSingleFileSkeleton(db, rootDir, filePath)
  if (!skel || skel.symbols.length === 0) return null

  const unread = skel.symbols.filter((s) => (s.depth === 1 || s.exported) && (s.start_line < readMeta.startLine || s.end_line > readMeta.endLine))
  if (unread.length === 0) return null

  const totalLoc = readMeta.totalLines ?? skel.loc
  const headerLine =
    `\n\n${JIT_SKELETON_MARKER} ${skel.path} (shown L${readMeta.startLine}-L${readMeta.endLine} of ${totalLoc}; ${unread.length} unread symbols):`
  const hintLine = `Hint: Use substrate.viewport({ action: "slice", path: "${skel.path}", symbol: "<symbol>" }) or read with offset/limit.`
  const maxChars = 148 * 4
  let usedChars = headerLine.length + 1 + hintLine.length
  const bulletLines: string[] = []

  for (let i = 0; i < unread.length; i++) {
    const s = unread[i]!
    const partialSuffix = s.start_line <= readMeta.endLine && s.end_line > readMeta.endLine ? ` (partial L${s.start_line}-L${readMeta.endLine} shown)` : ""
    const item = `- [L${s.start_line}-L${s.end_line}] ${s.qualified_name} (${s.kind})${partialSuffix}`
    const remaining = unread.length - (i + 1)
    const moreLine = remaining > 0 ? `- ... (+${remaining} more unread symbols)` : ""
    if (usedChars + 1 + item.length + (moreLine ? 1 + moreLine.length : 0) > maxChars) {
      const restLine = `- ... (+${unread.length - i} more unread symbols)`
      if (usedChars + 1 + restLine.length <= maxChars) bulletLines.push(restLine)
      break
    }
    bulletLines.push(item)
    usedChars += 1 + item.length
  }
  return [headerLine, ...bulletLines, hintLine].join("\n")
}

function resolveContainedReindexPath(rootResolved: string, rawItem: string): string | null {
  let trimmed = rawItem.trim()
  if (!trimmed) return null
  if (trimmed.startsWith("file://")) {
    try { trimmed = decodeURIComponent(new URL(trimmed).pathname) } catch { trimmed = trimmed.slice("file://".length) }
  }
  const insideRoot = (abs: string) => abs === rootResolved || abs.startsWith(`${rootResolved}${path.sep}`)
  if (path.isAbsolute(trimmed) && !insideRoot(path.resolve(trimmed))) return null
  const relPath = normalizeRelPath(trimmed, rootResolved)
  if (!relPath) return null
  const absPath = path.resolve(rootResolved, relPath)
  if (!insideRoot(absPath)) return null
  const safeRel = normalizeRelPath(path.relative(rootResolved, absPath))
  if (!safeRel || safeRel === "." || isThreeSectorDefaultExcluded(relPath) || isThreeSectorDefaultExcluded(safeRel)) return null
  return safeRel
}

export function processL1OutboxEffect(
  db: Database,
  canonicalRoot: string,
  effect: Pick<EffectOutboxRow, "effect_type" | "payload_json"> & { readonly effect_id?: string },
  options?: { readonly analyzer?: CodeLanguageAnalyzer },
): ProcessL1OutboxResult {
  const analyzer = options?.analyzer ?? defaultCodeLanguageAnalyzer
  const payload = JSON.parse(effect.payload_json || "{}") as Record<string, unknown>
  const base = {
    effectType: effect.effect_type, indexedPaths: [] as string[], skippedPaths: [] as string[],
    removedPaths: [] as string[], cochangePairsUpdated: 0, testImpactRecorded: 0,
  }

  if (effect.effect_type === "l1.reindex_files") {
    ensureCodeGraphSchema(db)
    const p = payload as L1ReindexFilesPayload
    const rawList = p.paths && p.paths.length > 0 ? p.paths : p.path ? [p.path] : []
    const rootResolved = path.resolve(canonicalRoot)
    const targetSet = new Set<string>()
    for (const item of rawList) {
      if (typeof item !== "string" || !item.trim()) continue
      const safeRel = resolveContainedReindexPath(rootResolved, item)
      if (!safeRel) { base.skippedPaths.push(item.trim()); continue }
      targetSet.add(safeRel)
    }
    const targets = [...targetSet].sort()
    const existingRows = db.query("SELECT path, blob_sha FROM code_file").all() as { path: string; blob_sha: string }[]
    const existingSha = new Map(existingRows.map((r) => [r.path, r.blob_sha]))
    const knownPaths = new Set<string>([...existingSha.keys(), ...targets])
    const updates: AnalyzedFileWriteEntry[] = []
    for (const relPath of targets) {
      const absPath = path.resolve(rootResolved, relPath)
      if (!existsSync(absPath) || !statSync(absPath).isFile()) {
        if (existingSha.has(relPath)) base.removedPaths.push(relPath)
        continue
      }
      if (!analyzer.supports(relPath)) continue
      const bytes = readFileSync(absPath), blobSha = sha256Hex(bytes)
      if (!p.force && existingSha.get(relPath) === blobSha) { base.skippedPaths.push(relPath); continue }
      const analyzed = analyzer.analyze(relPath, bytes.toString("utf8"), { rootDir: rootResolved, knownPaths })
      const skeletonText = renderAnalyzedSkeleton(analyzed)
      updates.push({ analyzed, skeletonText, skeletonTokens: estimateTokens(skeletonText) })
      base.indexedPaths.push(relPath)
    }
    syncAnalyzedFilesToDb(db, updates, base.removedPaths)
    return { ...base, handled: true }
  }
  if (effect.effect_type === "l1.git_cochange") {
    const p = payload as L1GitCochangePayload
    const range = p.revRange ?? p.range
    const updated = range
      ? updateGitCoChangeIncremental(db, canonicalRoot, range, {
          maxFilesPerCommit: p.maxFilesPerCommit, pathPrefix: p.pathPrefix, forceReapply: p.force,
        }).pairsUpdated
      : mineGitCochange(db, canonicalRoot, {
          maxCommits: p.maxCommits, maxFilesPerCommit: p.maxFilesPerCommit, pathPrefix: p.pathPrefix, force: p.force,
        }).pairsPersisted
    return { ...base, handled: true, cochangePairsUpdated: updated }
  }
  if (effect.effect_type === "l1.record_test_impact") {
    const p = payload as L1RecordTestImpactPayload
    const now = p.verifiedAt ?? Date.now()
    const edgeKind: TestImpactEdgeKind = p.edgeKind ?? "observed_coverage"
    const weight = p.weight ?? 1.0
    const edges: TestImpactEdgeRecord[] = []
    if (Array.isArray(p.edges)) {
      for (const item of p.edges) {
        if (item.source_path && item.test_path) {
          edges.push({
            source_path: item.source_path, source_symbol: item.source_symbol ?? "*", test_path: item.test_path,
            edge_kind: item.edge_kind ?? edgeKind, weight: item.weight ?? weight, last_verified_at: item.last_verified_at ?? now,
          })
        }
      }
    } else if (p.testPath && Array.isArray(p.sourcePaths)) {
      for (const srcPath of p.sourcePaths) {
        edges.push({
          source_path: srcPath, source_symbol: p.sourceSymbol ?? "*", test_path: p.testPath,
          edge_kind: edgeKind, weight, last_verified_at: now,
        })
      }
    }
    return { ...base, handled: true, testImpactRecorded: recordTestImpactEdges(db, edges, canonicalRoot) }
  }
  return { ...base, handled: false }
}
