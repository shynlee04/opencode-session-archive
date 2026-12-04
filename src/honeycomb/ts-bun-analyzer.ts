import type { Database } from "bun:sqlite"
import { estimateTokens, normalizeRepoPath } from "../archive/primitives.ts"
import {
  type AnalyzedFileResult, type AnalyzeFileContext, type CallEdgeRecord, type CodeFingerprintRecord,
  type CodeLanguageAnalyzer, type ExtractedImport, type ExtractedSymbol, type LexicalLines,
  type SymbolKind, type TestImpactEdgeRecord,
  analyzeMarkdownDocument, classifyFileSector, computeBlobSha, computeSymbolFingerprint,
  normalizeRelPath, resolveImportSpecifier, scanLexicalLines,
} from "./analyzer-contract.ts"
import { ensureHoneycombSchema, runImmediateTransaction } from "./schema-ddl.ts"

export { processL1OutboxEffect } from "./skeleton-renderer.ts"

export const CODE_GRAPH_DDL = `
CREATE TABLE IF NOT EXISTS code_file (
  path TEXT PRIMARY KEY, blob_sha TEXT NOT NULL, loc INTEGER NOT NULL, raw_tokens INTEGER NOT NULL,
  skeleton_tokens INTEGER NOT NULL, skeleton_text TEXT NOT NULL, pagerank REAL NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS code_symbol (
  path TEXT NOT NULL, name TEXT NOT NULL, qualified_name TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL,
  depth INTEGER NOT NULL, parent_symbol TEXT, exported INTEGER NOT NULL, start_line INTEGER NOT NULL,
  end_line INTEGER NOT NULL, signature TEXT NOT NULL, blob_sha TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (path, start_line, qualified_name)
);
CREATE INDEX IF NOT EXISTS idx_code_symbol_path_name ON code_symbol(path, name);
CREATE INDEX IF NOT EXISTS idx_code_symbol_path_qualified ON code_symbol(path, qualified_name);
CREATE INDEX IF NOT EXISTS idx_code_symbol_parent ON code_symbol(path, parent_symbol);
CREATE TABLE IF NOT EXISTS code_import_edge (
  from_path TEXT NOT NULL, to_path TEXT NOT NULL, specifier TEXT NOT NULL DEFAULT '',
  symbols_json TEXT NOT NULL DEFAULT '[]', specifiers_json TEXT NOT NULL DEFAULT '[]',
  is_type_only INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (from_path, to_path)
);
CREATE INDEX IF NOT EXISTS idx_code_import_edge_to ON code_import_edge(to_path);`

const initializedCodeGraphDbs = new WeakSet<Database>()
const tsTranspiler = new Bun.Transpiler({ loader: "ts" })
const tsxTranspiler = new Bun.Transpiler({ loader: "tsx" })
const jsTranspiler = new Bun.Transpiler({ loader: "js" })
const jsxTranspiler = new Bun.Transpiler({ loader: "jsx" })
const CALL_SKIP_KEYWORDS = new Set([
  "if", "for", "while", "switch", "catch", "return", "typeof", "new", "function", "super", "import", "await", "delete",
])
const SUPPORTED_EXTS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".md"] as const
const DECL_RE = /^(export\s+)?(declare\s+)?(default\s+)?(async\s+)?(function|class|interface|type|const|let|enum|const\s+enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/

export function ensureCodeGraphSchema(db: Database): void {
  ensureHoneycombSchema(db)
  if (initializedCodeGraphDbs.has(db) && db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'code_file'").get()) return
  db.exec(CODE_GRAPH_DDL)
  const colSet = (t: string) => new Set((db.query(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name))
  const symCols = colSet("code_symbol")
  if (!symCols.has("qualified_name")) {
    db.exec(`
      ALTER TABLE code_symbol ADD COLUMN qualified_name TEXT NOT NULL DEFAULT '';
      UPDATE code_symbol
      SET qualified_name = CASE WHEN parent_symbol IS NOT NULL AND parent_symbol != '' THEN parent_symbol || '.' || name ELSE name END
      WHERE qualified_name = '';
      CREATE INDEX IF NOT EXISTS idx_code_symbol_path_qualified ON code_symbol(path, qualified_name)`)
  }
  if (!symCols.has("blob_sha")) db.exec("ALTER TABLE code_symbol ADD COLUMN blob_sha TEXT NOT NULL DEFAULT ''")
  const edgeCols = colSet("code_import_edge")
  if (!edgeCols.has("specifier")) db.exec("ALTER TABLE code_import_edge ADD COLUMN specifier TEXT NOT NULL DEFAULT ''")
  if (!edgeCols.has("symbols_json")) {
    db.exec("ALTER TABLE code_import_edge ADD COLUMN symbols_json TEXT NOT NULL DEFAULT '[]'")
    if (edgeCols.has("specifiers_json")) db.exec("UPDATE code_import_edge SET symbols_json = specifiers_json WHERE symbols_json = '[]'")
  }
  if (!edgeCols.has("specifiers_json")) {
    db.exec("ALTER TABLE code_import_edge ADD COLUMN specifiers_json TEXT NOT NULL DEFAULT '[]'")
    if (edgeCols.has("symbols_json")) db.exec("UPDATE code_import_edge SET specifiers_json = symbols_json WHERE specifiers_json = '[]'")
  }
  if (!edgeCols.has("is_type_only")) db.exec("ALTER TABLE code_import_edge ADD COLUMN is_type_only INTEGER NOT NULL DEFAULT 0")
  initializedCodeGraphDbs.add(db)
}

function firstNonSpaceCode(s: string): number {
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c > 32) return c }
  return 0
}

function extractImportsAndReexports(
  fromRelPath: string,
  lex: LexicalLines,
  scannedImports: readonly { readonly kind: string; readonly path: string }[],
  knownPaths?: ReadonlySet<string>,
  rootDir?: string,
): { readonly imports: readonly ExtractedImport[]; readonly reexportedNames: ReadonlySet<string> } {
  const bySpec = new Map<string, { names: Set<string>; typeOnly: boolean; bindings: Record<string, string>; namespaces: Set<string> }>()
  for (const im of scannedImports) {
    if (!bySpec.has(im.path)) bySpec.set(im.path, { names: new Set(), typeOnly: false, bindings: {}, namespaces: new Set() })
  }
  const reexportedNames = new Set<string>()
  const { numLines, rawLines, lineStartBrace, lineStartParen, lineStartInLiteral } = lex

  for (let L = 1; L <= numLines; L++) {
    if (lineStartBrace[L] !== 0 || lineStartParen[L] !== 0 || lineStartInLiteral[L]) continue
    const fc = firstNonSpaceCode(rawLines[L - 1]!)
    if (fc !== 105 && fc !== 101) continue
    const t = lex.getDisplayLine(L).trim()
    if (!t) continue
    const isImport = t.startsWith("import ") || t.startsWith("import\t")
    const isExportBraceOrStar = /^export\s+(?:type\s+)?(?:\*|\{)/.test(t)
    if (!isImport && !isExportBraceOrStar) continue

    let stmt = t, endL = L
    while (endL < numLines) {
      if (/from\s+["'][^"']+["']/.test(stmt) || (isImport && /^import\s+["'][^"']+["']/.test(stmt))) break
      if (isExportBraceOrStar && stmt.includes("}") && !/}\s*from\b/.test(stmt) && !lex.getDisplayLine(endL + 1).trim().startsWith("from")) break
      endL++; stmt += " " + lex.getDisplayLine(endL).trim()
    }
    L = endL

    const fromMatch = /^(import|export)\s+(type\s+)?([\s\S]*?)\s+from\s+["']([^"']+)["']/.exec(stmt)
    if (fromMatch) {
      const kw = fromMatch[1]!, isType = Boolean(fromMatch[2]), clause = fromMatch[3]!.trim(), spec = fromMatch[4]!.trim()
      let entry = bySpec.get(spec)
      if (!entry) { entry = { names: new Set(), typeOnly: isType, bindings: {}, namespaces: new Set() }; bySpec.set(spec, entry) }
      else if (!isType) entry.typeOnly = false

      const braceMatch = /\{([\s\S]*?)\}/.exec(clause)
      if (braceMatch) {
        for (const part of braceMatch[1]!.split(",")) {
          const isPartType = /^\s*type\s+/.test(part)
          const clean = part.replace(/^\s*type\s+/, "").trim()
          if (!clean) continue
          const pieces = clean.split(/\s+as\s+/)
          const orig = pieces[0]!.trim(), alias = (pieces[1] ?? pieces[0])!.trim()
          if (orig) entry.names.add(orig)
          if (kw === "import" && !isType && !isPartType && orig && alias) entry.bindings[alias] = orig
          if (kw === "export" && alias) reexportedNames.add(alias)
        }
      }
      const nsMatch = /\*\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(clause)
      if (nsMatch) {
        entry.names.add("*")
        if (kw === "import" && !isType) entry.namespaces.add(nsMatch[1]!)
      } else if (clause.includes("*")) {
        entry.names.add("*")
      } else if (!braceMatch && clause) {
        const defName = clause.replace(/^\s*type\s+/, "").trim()
        if (defName) { entry.names.add(defName); if (kw === "import" && !isType) entry.bindings[defName] = "default" }
      }
    } else if (isExportBraceOrStar) {
      const braceMatch = /\{([\s\S]*?)\}/.exec(stmt)
      if (braceMatch) {
        for (const part of braceMatch[1]!.split(",")) {
          const clean = part.replace(/^\s*type\s+/, "").trim()
          if (!clean) continue
          const pieces = clean.split(/\s+as\s+/)
          const alias = (pieces[1] ?? pieces[0])!.trim()
          if (alias) reexportedNames.add(alias)
        }
      }
    }
  }
  const imports: ExtractedImport[] = [...bySpec.entries()].map(([specifier, info]) => ({
    specifier, resolvedPath: resolveImportSpecifier(fromRelPath, specifier, knownPaths, rootDir),
    names: [...info.names].sort(), typeOnly: info.typeOnly, bindings: info.bindings, namespaceAliases: [...info.namespaces],
  }))
  return { imports, reexportedNames }
}

interface SpanResult { readonly sigEndLine: number; readonly endLine: number; readonly isFunctionLike: boolean }

function findDeclarationSpan(lex: LexicalLines, startLine: number, kind: SymbolKind): SpanResult {
  const { numLines, lineStartBrace, lineEndBrace, lineMinBrace, lineStartParen, lineEndParen, lineStartBracket, lineEndBracket, lineStartInLiteral } = lex
  const baseB = lineStartBrace[startLine]!, baseP = lineStartParen[startLine]!, baseK = lineStartBracket[startLine]!
  const isNewExpr = /=\s*new\s+[A-Za-z_$]/.test(lex.getCodeLine(startLine).trim())

  if (kind === "interface" || kind === "class" || kind === "enum") {
    let opened = false, sigEndLine = startLine, b = baseB
    for (let L = startLine; L <= numLines; L++) {
      const s = lex.getCodeLine(L)
      for (let i = 0; i < s.length; i++) {
        if (s[i] === "{") { if (!opened && b === baseB) { opened = true; sigEndLine = L }; b++ }
        else if (s[i] === "}") { b--; if (opened && b === baseB) return { sigEndLine, endLine: L, isFunctionLike: false } }
      }
      if (opened && b > baseB) {
        let closeL = L + 1
        while (closeL <= numLines && lineMinBrace[closeL]! > baseB) closeL++
        return { sigEndLine, endLine: Math.min(numLines, closeL), isFunctionLike: false }
      }
    }
    return { sigEndLine, endLine: numLines, isFunctionLike: false }
  }
  if (kind === "type") {
    for (let L = startLine; L <= numLines; L++) {
      if (lineEndBrace[L]! <= baseB && lineEndParen[L]! <= baseP && lineEndBracket[L]! <= baseK && !lineStartInLiteral[L + 1]) {
        if (/[=|&?:<,]$/.test(lex.getCodeLine(L).trim()) || /^[|&?:]/.test(lex.getCodeLine(L + 1).trim())) continue
        return { sigEndLine: startLine, endLine: L, isFunctionLike: false }
      }
    }
    return { sigEndLine: startLine, endLine: numLines, isFunctionLike: false }
  }

  let b = baseB, p = baseP, k = baseK, seenParens = false, paramsClosed = false, seenArrow = false, bodyOpened = false, sigEndLine = startLine
  for (let L = startLine; L <= numLines; L++) {
    const s = lex.getCodeLine(L)
    for (let i = 0; i < s.length; i++) {
      const c = s[i]!, nxt = i + 1 < s.length ? s[i + 1]! : ""
      if (!isNewExpr && !bodyOpened && c === "=" && nxt === ">" && b === baseB && p === baseP) { seenArrow = true; sigEndLine = L; i++; continue }
      if (c === "(") { if (b === baseB && p === baseP && !seenParens) seenParens = true; p++ }
      else if (c === ")") { p--; if (seenParens && p === baseP && b === baseB) paramsClosed = true }
      else if (c === "[") k++
      else if (c === "]") k--
      else if (c === "{") {
        if (!bodyOpened && b === baseB && p === baseP && (kind === "function" || kind === "method" || seenArrow)) {
          let tb = 1, tl = L, ti = i + 1
          for (; tl <= numLines; tl++) {
            const ts = lex.getCodeLine(tl)
            for (; ti < ts.length; ti++) { if (ts[ti] === "{") tb++; else if (ts[ti] === "}") { tb--; if (tb === 0) break } }
            if (tb === 0) break
            ti = 0
            while (tl + 1 <= numLines && lineMinBrace[tl + 1]! > b + 1) tl++
          }
          if (tb === 0) {
            const after = lex.getCodeLine(tl).slice(ti + 1).trim() || lex.getCodeLine(tl + 1).trim()
            if (after.startsWith("{") || after.startsWith("=>")) { b++; continue }
          }
          bodyOpened = true; sigEndLine = L
        }
        b++
      } else if (c === "}") {
        b--
        if (bodyOpened && b === baseB && p === baseP) return { sigEndLine, endLine: L, isFunctionLike: true }
      }
    }
    if (bodyOpened && b > baseB) {
      let closeL = L + 1
      while (closeL <= numLines && lineMinBrace[closeL]! > baseB) closeL++
      return { sigEndLine, endLine: Math.min(numLines, closeL), isFunctionLike: true }
    }
    if (!bodyOpened && !seenArrow && (kind === "const" || kind === "property") && (isNewExpr || !seenParens)) {
      while (L < numLines && (lineEndBrace[L]! > baseB || lineEndParen[L]! > baseP || lineEndBracket[L]! > baseK || lineStartInLiteral[L + 1] === 1)) L++
      b = lineEndBrace[L]!; p = lineEndParen[L]!; k = lineEndBracket[L]!
    }
    if (!bodyOpened && b <= baseB && p <= baseP && k <= baseK && !lineStartInLiteral[L + 1]) {
      const curTrim = lex.getCodeLine(L).trim(), nextTrim = lex.getCodeLine(L + 1).trim()
      if (seenArrow) {
        if (/(=>|&&|\|\||\?\?|\?|:|\+|-|\*|=|\()$/.test(curTrim) || /^(\.|\?|:|&&|\|\||\?\?)/.test(nextTrim)) continue
        return { sigEndLine, endLine: L, isFunctionLike: true }
      }
      if (kind === "const" || kind === "property") {
        if (/(=|\+|\||&&|\|\||\?\?|\()$/.test(curTrim)) continue
        if (!seenParens || isNewExpr || (paramsClosed && !curTrim.endsWith(":") && !nextTrim.startsWith("=>"))) {
          return { sigEndLine: startLine, endLine: L, isFunctionLike: false }
        }
      }
    }
  }
  return { sigEndLine, endLine: numLines, isFunctionLike: seenArrow }
}

function buildSignature(lex: LexicalLines, startLine: number, sigEndLine: number, endLine: number, kind: SymbolKind): string {
  const raw: string[] = []
  for (let L = startLine; L <= sigEndLine; L++) { const t = lex.getDisplayLine(L).trim(); if (t) raw.push(t) }
  const joined = raw.join(" ").replace(/\s+/g, " ").trim()
  let header: string
  if (kind === "interface" || kind === "class" || kind === "enum") {
    header = joined.replace(/\s*\{.*$/, "")
  } else if (kind === "type") {
    header = startLine === endLine && joined.length <= 120
      ? joined
      : joined.indexOf("=") !== -1 ? joined.slice(0, joined.indexOf("=") + 1).trim() : joined
  } else {
    const arrowIdx = joined.lastIndexOf("=>")
    if (arrowIdx !== -1) header = joined.slice(0, arrowIdx + 2).trim()
    else if (kind === "function" || kind === "method") header = joined.lastIndexOf("{") !== -1 ? joined.slice(0, joined.lastIndexOf("{")).trim() : joined
    else if (startLine === endLine && joined.length <= 120) header = joined
    else header = joined.indexOf("=") !== -1 ? joined.slice(0, joined.indexOf("=") + 1).trim() : joined
  }
  const capped = header.trim().length > 120 ? `${header.trim().slice(0, 117).trimEnd()}...` : header.trim()
  return `${capped} [L${startLine}-L${endLine}]`
}

function extractCallEdges(
  normPath: string, lex: LexicalLines, symbols: readonly ExtractedSymbol[], imports: readonly ExtractedImport[],
): readonly CallEdgeRecord[] {
  const importedCalls = new Map<string, { readonly toPath: string; readonly toSymbol: string }>()
  const namespaceImports = new Map<string, string>()
  for (const imp of imports) {
    if (!imp.resolvedPath || imp.typeOnly) continue
    if (imp.bindings) {
      for (const [localName, origName] of Object.entries(imp.bindings)) {
        importedCalls.set(localName, { toPath: imp.resolvedPath, toSymbol: origName })
      }
    }
    if (imp.namespaceAliases) for (const ns of imp.namespaceAliases) namespaceImports.set(ns, imp.resolvedPath)
  }
  const localCalls = new Map<string, string>()
  for (const sym of symbols) {
    if (sym.kind !== "interface" && sym.kind !== "type" && sym.kind !== "heading" && (!localCalls.has(sym.name) || sym.depth === 1)) {
      localCalls.set(sym.name, sym.qualified_name)
    }
  }
  if (importedCalls.size === 0 && namespaceImports.size === 0 && localCalls.size === 0) return []

  const edges: CallEdgeRecord[] = [], seen = new Set<string>()
  const callRe = /(?:([A-Za-z_$][A-Za-z0-9_$]*)\s*\.\s*)?([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>()\n]*>)?\s*\(/g
  for (let L = 1; L <= lex.numLines; L++) {
    if (lex.lineStartInLiteral[L]) continue
    let code = lex.getCodeLine(L)
    if (!code.includes("(")) continue
    let owner: ExtractedSymbol | null = null
    for (const s of symbols) {
      if (s.kind !== "interface" && s.kind !== "type" && s.kind !== "heading" && L >= s.start_line && L <= s.end_line) {
        if (!owner || s.depth >= owner.depth) owner = s
      }
    }
    if (owner && L === owner.start_line) {
      const cut = Math.max(code.indexOf("=>"), code.indexOf("{"))
      if (cut === -1) continue
      code = code.slice(cut + 1)
    }
    callRe.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = callRe.exec(code)) !== null) {
      const receiver = match[1], fnName = match[2]!
      if (CALL_SKIP_KEYWORDS.has(fnName)) continue
      const target = receiver
        ? (namespaceImports.has(receiver) ? { toPath: namespaceImports.get(receiver)!, toSymbol: fnName } : null)
        : (importedCalls.get(fnName) ?? (localCalls.has(fnName) ? { toPath: normPath, toSymbol: localCalls.get(fnName)! } : null))
      if (!target) continue
      const fromSymbol = owner ? owner.qualified_name : "<module>"
      const key = `${fromSymbol}|${target.toPath}|${target.toSymbol}|${L}`
      if (seen.has(key)) continue
      seen.add(key)
      edges.push({
        from_path: normPath, from_symbol: fromSymbol, to_path: target.toPath,
        to_symbol: target.toSymbol, resolution: "cst_heuristic", call_line: L,
      })
    }
  }
  return edges
}

function extractStaticTestImpactEdges(normPath: string, imports: readonly ExtractedImport[]): readonly TestImpactEdgeRecord[] {
  if (classifyFileSector(normPath) !== "test") return []
  const edges: TestImpactEdgeRecord[] = [], seen = new Set<string>()
  const push = (src: string, sym: string, weight: number) => {
    const key = `${src}|${sym}`
    if (!seen.has(key)) {
      seen.add(key)
      edges.push({ source_path: src, source_symbol: sym, test_path: normPath, edge_kind: "static_import", weight, last_verified_at: 0 })
    }
  }
  for (const imp of imports) {
    if (!imp.resolvedPath || classifyFileSector(imp.resolvedPath) === "test") continue
    push(imp.resolvedPath, "*", imp.typeOnly ? 0.4 : 1.0)
    if (!imp.typeOnly) for (const s of imp.names) if (s && s !== "*") push(imp.resolvedPath, s, 1.0)
  }
  return edges
}

export function createTsBunAnalyzer(): CodeLanguageAnalyzer {
  return {
    id: "tier0-bun-transpiler",
    tier: "tier0_bun",
    supportedExtensions: SUPPORTED_EXTS,
    supports(relPath: string): boolean {
      const lower = normalizeRelPath(relPath).toLowerCase()
      return !lower.endsWith(".d.ts") && SUPPORTED_EXTS.some((ext) => lower.endsWith(ext))
    },
    analyze(relPath: string, sourceText: string, context: AnalyzeFileContext = {}): AnalyzedFileResult {
      const normPath = normalizeRepoPath(relPath, context.rootDir)
      if (normPath.toLowerCase().endsWith(".md")) return analyzeMarkdownDocument(normPath, sourceText, context)
      const transpiler = normPath.endsWith(".tsx")
        ? tsxTranspiler
        : normPath.endsWith(".jsx") ? jsxTranspiler : /\.(?:[cm]?js)$/.test(normPath) ? jsTranspiler : tsTranspiler
      const scanned = transpiler.scan(sourceText)
      const lex = scanLexicalLines(sourceText)
      const { imports, reexportedNames } = extractImportsAndReexports(normPath, lex, scanned.imports ?? [], context.knownPaths, context.rootDir)
      const exportSet = new Set<string>([...(scanned.exports ?? []), ...reexportedNames])
      const explicitThreshold = context.closureFactoryMinLines ?? context.factoryLineThreshold
      const factoryThreshold = explicitThreshold ?? 200
      const symbols: ExtractedSymbol[] = []
      const pushD2 = (parent: string, symName: string, kind: SymbolKind, start: number, sp: SpanResult, exp: boolean) => {
        symbols.push({
          path: normPath, name: symName, qualified_name: `${parent}.${symName}`, kind, depth: 2,
          parent_symbol: parent, start_line: start, end_line: sp.endLine,
          signature: buildSignature(lex, start, sp.sigEndLine, sp.endLine, kind), exported: exp,
        })
      }
      const { numLines, rawLines, lineStartBrace, lineStartParen, lineStartInLiteral } = lex

      for (let L = 1; L <= numLines; L++) {
        if (lineStartBrace[L] !== 0 || lineStartParen[L] !== 0 || lineStartInLiteral[L]) continue
        const fc = firstNonSpaceCode(rawLines[L - 1]!)
        if (fc !== 101 && fc !== 102 && fc !== 99 && fc !== 105 && fc !== 116 && fc !== 97 && fc !== 100 && fc !== 108) continue
        const s = lex.getCodeLine(L).trim()
        const m = s ? DECL_RE.exec(s) : null
        if (!m) continue
        const name = m[6]!, exported = Boolean(m[1]) || exportSet.has(name)
        if (exported) exportSet.add(name)
        const rawKind = m[5]!.replace(/^const\s+/, "").trim()
        const baseKind = (rawKind === "let" ? "const" : rawKind) as SymbolKind
        const span = findDeclarationSpan(lex, L, baseKind)
        const effectiveKind: SymbolKind = baseKind === "const" && span.isFunctionLike ? "function" : baseKind
        symbols.push({
          path: normPath, name, qualified_name: name, kind: effectiveKind, depth: 1, parent_symbol: null,
          start_line: L, end_line: span.endLine, signature: buildSignature(lex, L, span.sigEndLine, span.endLine, effectiveKind), exported,
        })
        const spanLen = span.endLine - L + 1
        const shouldDescend = baseKind === "class" || ((baseKind === "function" || baseKind === "const") &&
          (spanLen >= factoryThreshold || (explicitThreshold === undefined && (spanLen > 50 || /^create[A-Z]/.test(name)))))
        if (shouldDescend) {
          for (let cL = span.sigEndLine + 1; cL < span.endLine; cL++) {
            if (lineStartInLiteral[cL] || lineStartParen[cL] !== 0 || lineStartBrace[cL] !== 1) continue
            const cfc = firstNonSpaceCode(rawLines[cL - 1]!)
            if (cfc === 0 || cfc === 47 || cfc === 42 || cfc === 125) continue
            if (baseKind !== "class" && cfc !== 99 && cfc !== 102 && cfc !== 97 && cfc !== 114) continue
            const cs = lex.getCodeLine(cL).trim()
            if (!cs) continue
            if (baseKind === "class") {
              const cm = /^(?:(public|private|protected|static|readonly|async|get|set|override)\s+)*([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>]*>)?\s*\(/.exec(cs)
              if (cm && !["if", "for", "while", "switch", "catch"].includes(cm[2]!)) {
                const mSpan = findDeclarationSpan(lex, cL, "method")
                pushD2(name, cm[2]!, "method", cL, mSpan, exported)
                cL = mSpan.endLine
              }
            } else {
              const fm = /^(async\s+)?(function|const)\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(cs)
              if (fm) {
                const fKind = fm[2] as SymbolKind, fSpan = findDeclarationSpan(lex, cL, fKind)
                if (fKind === "function" || fSpan.isFunctionLike) pushD2(name, fm[3]!, "function", cL, fSpan, false)
                cL = fSpan.endLine; continue
              }
              if (cs.startsWith("return") && /^return\s*\{/.test(cs)) {
                const retSpan = findDeclarationSpan(lex, cL, "interface")
                for (let rL = cL + 1; rL < retSpan.endLine; rL++) {
                  if (lineStartBrace[rL] !== 2 || lineStartParen[rL] !== 0 || lineStartInLiteral[rL]) continue
                  const rfc = firstNonSpaceCode(rawLines[rL - 1]!)
                  if (rfc === 0 || rfc === 47 || rfc === 42 || rfc === 125) continue
                  const rs = lex.getCodeLine(rL).trim()
                  const rm = /^(?:(async)\s+)?([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::\s*(?:async\s*)?\(|:\s*[A-Za-z_$][A-Za-z0-9_$]*\s*=>|\()/.exec(rs)
                  if (rm) {
                    const isMethod = rs.startsWith("async ") || /^([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/.test(rs)
                    const rSpan = findDeclarationSpan(lex, rL, isMethod ? "method" : "property")
                    pushD2(name, rm[2]!, "method", rL, rSpan, true)
                    rL = rSpan.endLine
                  }
                }
                cL = retSpan.endLine
              }
            }
          }
        }
        L = span.endLine
      }

      const callEdges = extractCallEdges(normPath, lex, symbols, imports)
      const testImpactEdges = extractStaticTestImpactEdges(normPath, imports)
      const fingerprints: CodeFingerprintRecord[] = [], seenFp = new Set<string>()
      for (const sym of symbols) {
        if (sym.kind === "heading" || seenFp.has(sym.qualified_name)) continue
        seenFp.add(sym.qualified_name)
        fingerprints.push(computeSymbolFingerprint({
          path: normPath, qualified_name: sym.qualified_name, start_line: sym.start_line, end_line: sym.end_line,
          sourceSlice: rawLines.slice(sym.start_line - 1, sym.end_line).join("\n"), symbolName: sym.name, exported: sym.exported,
        }))
      }
      return {
        path: normPath, sector: classifyFileSector(normPath), analyzerId: this.id, tier: this.tier,
        blobSha: computeBlobSha(sourceText), loc: numLines, rawChars: sourceText.length, rawTokens: estimateTokens(sourceText),
        exports: [...exportSet].sort(), imports, symbols, callEdges, testImpactEdges, fingerprints,
      }
    },
  }
}

export const defaultCodeLanguageAnalyzer: CodeLanguageAnalyzer = createTsBunAnalyzer()
export interface AnalyzedFileWriteEntry { readonly analyzed: AnalyzedFileResult; readonly skeletonText: string; readonly skeletonTokens: number }

export function syncAnalyzedFilesToDb(db: Database, updates: readonly AnalyzedFileWriteEntry[], removedPaths: readonly string[]): void {
  if (updates.length === 0 && removedPaths.length === 0) return
  ensureCodeGraphSchema(db)
  const now = Date.now()
  const delSingle = [
    db.query("DELETE FROM code_file WHERE path = ?"),
    db.query("DELETE FROM code_symbol WHERE path = ?"),
    db.query("DELETE FROM code_import_edge WHERE from_path = ?"),
    db.query("DELETE FROM code_import_edge WHERE to_path = ?"),
    db.query("DELETE FROM code_call_edge WHERE from_path = ?"),
    db.query("DELETE FROM code_call_edge WHERE to_path = ?"),
    db.query("DELETE FROM code_fingerprint WHERE path = ?"),
  ]
  const delSyms = delSingle[1]!, delImpFrom = delSingle[2]!, delCallFrom = delSingle[4]!, delFp = delSingle[6]!
  const delImpactAll = db.query("DELETE FROM test_impact_edge WHERE source_path = ? OR test_path = ?")
  const delStaticImpact = db.query("DELETE FROM test_impact_edge WHERE test_path = ? AND edge_kind = 'static_import'")
  const upsertFile = db.query(`INSERT INTO code_file (path, blob_sha, loc, raw_tokens, skeleton_tokens, skeleton_text, pagerank, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, COALESCE((SELECT pagerank FROM code_file WHERE path = ?), 0), ?)
    ON CONFLICT(path) DO UPDATE SET blob_sha = excluded.blob_sha, loc = excluded.loc, raw_tokens = excluded.raw_tokens,
      skeleton_tokens = excluded.skeleton_tokens, skeleton_text = excluded.skeleton_text, updated_at = excluded.updated_at`)
  const insSym = db.query(`INSERT OR REPLACE INTO code_symbol
    (path, name, qualified_name, kind, depth, parent_symbol, start_line, end_line, signature, exported, blob_sha)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  const insImp = db.query(`INSERT OR REPLACE INTO code_import_edge
    (from_path, to_path, specifier, symbols_json, specifiers_json, is_type_only) VALUES (?, ?, ?, ?, ?, ?)`)
  const insCall = db.query(`INSERT OR REPLACE INTO code_call_edge
    (from_path, from_symbol, to_path, to_symbol, resolution, call_line) VALUES (?, ?, ?, ?, ?, ?)`)
  const insImpact = db.query(`INSERT INTO test_impact_edge (source_path, source_symbol, test_path, edge_kind, weight, last_verified_at)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(source_path, source_symbol, test_path, edge_kind)
    DO UPDATE SET weight = excluded.weight, last_verified_at = excluded.last_verified_at`)
  const insFp = db.query(`INSERT OR REPLACE INTO code_fingerprint
    (path, qualified_name, start_line, end_line, loc, norm_cst_sha256, minhash_sig, exported, in_degree) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  const priorCallTargets = db.query("SELECT DISTINCT to_path FROM code_call_edge WHERE from_path = ?")
  const refreshInDeg = db.query(`UPDATE code_fingerprint SET in_degree = (SELECT COUNT(*) FROM code_call_edge c
    WHERE c.to_path = code_fingerprint.path AND c.to_symbol = code_fingerprint.qualified_name) WHERE path = ?`)

  runImmediateTransaction(db, () => {
    const removedSet = new Set(removedPaths)
    const touchedTargets = new Set<string>()
    const collectPriorTargets = (fromPath: string) => {
      const rows = priorCallTargets.all(fromPath) as { to_path: string }[]
      for (const row of rows) if (!removedSet.has(row.to_path)) touchedTargets.add(row.to_path)
    }
    for (const rem of removedPaths) {
      collectPriorTargets(rem)
      for (const stmt of delSingle) stmt.run(rem)
      delImpactAll.run(rem, rem)
    }
    for (const { analyzed, skeletonText, skeletonTokens } of updates) {
      const relPath = analyzed.path
      touchedTargets.add(relPath)
      collectPriorTargets(relPath)
      upsertFile.run(relPath, analyzed.blobSha, analyzed.loc, analyzed.rawTokens, skeletonTokens, skeletonText, relPath, now)
      delSyms.run(relPath)
      for (const sym of analyzed.symbols) {
        insSym.run(
          sym.path, sym.name, sym.qualified_name, sym.kind, sym.depth, sym.parent_symbol,
          sym.start_line, sym.end_line, sym.signature, sym.exported ? 1 : 0, analyzed.blobSha,
        )
      }
      delImpFrom.run(relPath)
      const edgesByTarget = new Map<string, { specifier: string; names: Set<string>; typeOnly: boolean }>()
      for (const imp of analyzed.imports) {
        if (!imp.resolvedPath) continue
        let entry = edgesByTarget.get(imp.resolvedPath)
        if (!entry) { entry = { specifier: imp.specifier, names: new Set(), typeOnly: imp.typeOnly }; edgesByTarget.set(imp.resolvedPath, entry) }
        else if (!imp.typeOnly) entry.typeOnly = false
        for (const n of imp.names) entry.names.add(n)
      }
      for (const [toPath, info] of edgesByTarget.entries()) {
        const json = JSON.stringify([...info.names].sort())
        insImp.run(relPath, toPath, info.specifier, json, json, info.typeOnly ? 1 : 0)
      }
      delCallFrom.run(relPath)
      for (const ce of analyzed.callEdges) {
        insCall.run(ce.from_path, ce.from_symbol, ce.to_path, ce.to_symbol, ce.resolution, ce.call_line)
        if (!removedSet.has(ce.to_path)) touchedTargets.add(ce.to_path)
      }
      delStaticImpact.run(relPath)
      for (const ti of analyzed.testImpactEdges) {
        insImpact.run(ti.source_path, ti.source_symbol, ti.test_path, ti.edge_kind, ti.weight, ti.last_verified_at)
      }
      delFp.run(relPath)
      for (const fp of analyzed.fingerprints) {
        insFp.run(
          fp.path, fp.qualified_name, fp.start_line, fp.end_line, fp.loc,
          fp.norm_cst_sha256, fp.minhash_sig, fp.exported ? 1 : 0, fp.in_degree,
        )
      }
    }
    for (const targetPath of touchedTargets) refreshInDeg.run(targetPath)
  })
}

export function recordTestImpactEdges(db: Database, edges: readonly TestImpactEdgeRecord[], canonicalRoot?: string): number {
  if (edges.length === 0) return 0
  ensureCodeGraphSchema(db)
  const stmt = db.query(`INSERT INTO test_impact_edge (source_path, source_symbol, test_path, edge_kind, weight, last_verified_at)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(source_path, source_symbol, test_path, edge_kind)
    DO UPDATE SET weight = excluded.weight, last_verified_at = MAX(test_impact_edge.last_verified_at, excluded.last_verified_at)`)
  let count = 0
  runImmediateTransaction(db, () => {
    for (const edge of edges) {
      const src = normalizeRelPath(edge.source_path, canonicalRoot), tst = normalizeRelPath(edge.test_path, canonicalRoot)
      if (!src || !tst) continue
      stmt.run(src, edge.source_symbol || "*", tst, edge.edge_kind, edge.weight, edge.last_verified_at); count++
    }
  })
  return count
}
