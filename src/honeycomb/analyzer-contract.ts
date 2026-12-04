import { existsSync, statSync } from "node:fs"
import path from "node:path"
import { estimateTokens, normalizeRepoPath, sha256Hex } from "../archive/primitives.ts"

export type FileSector = "planning" | "code" | "test" | "config"
export type AnalyzerTier = "tier0_bun" | "tier1_cst" | "tier2_semantic"
export type CallEdgeResolution = "cst_heuristic" | "lsp" | "scip"
export type TestImpactEdgeKind = "static_import" | "cochange" | "observed_coverage"
export type SymbolKind = "function" | "class" | "interface" | "type" | "const" | "enum" | "method" | "property" | "heading"

export interface LexicalLines {
  readonly numLines: number; readonly rawLines: readonly string[]
  readonly lineStartBrace: Int32Array; readonly lineEndBrace: Int32Array; readonly lineMinBrace: Int32Array
  readonly lineStartParen: Int32Array; readonly lineEndParen: Int32Array
  readonly lineStartBracket: Int32Array; readonly lineEndBracket: Int32Array
  readonly lineStartInLiteral: Uint8Array; readonly commentOrStringMask: Uint8Array
  getCodeLine(lineNum: number): string; getDisplayLine(lineNum: number): string
}

export interface ExtractedSymbol {
  readonly path: string; readonly name: string; readonly qualified_name: string; readonly kind: SymbolKind
  readonly depth: 1 | 2; readonly parent_symbol: string | null; readonly start_line: number
  readonly end_line: number; readonly signature: string; readonly exported: boolean
}

export interface ExtractedImport {
  readonly specifier: string; readonly resolvedPath: string | null; readonly names: readonly string[]
  readonly typeOnly: boolean; readonly bindings?: Readonly<Record<string, string>>; readonly namespaceAliases?: readonly string[]
}

export interface CallEdgeRecord {
  readonly from_path: string; readonly from_symbol: string; readonly to_path: string
  readonly to_symbol: string; readonly resolution: CallEdgeResolution; readonly call_line: number
}

export interface TestImpactEdgeRecord {
  readonly source_path: string; readonly source_symbol: string; readonly test_path: string
  readonly edge_kind: TestImpactEdgeKind; readonly weight: number; readonly last_verified_at: number
}

export interface CodeFingerprintRecord {
  readonly path: string; readonly qualified_name: string; readonly start_line: number; readonly end_line: number
  readonly loc: number; readonly norm_cst_sha256: string; readonly minhash_sig: Uint8Array
  readonly exported: boolean; readonly in_degree: number
}

export interface AnalyzeFileContext {
  readonly rootDir?: string; readonly knownPaths?: ReadonlySet<string>
  readonly closureFactoryMinLines?: number; readonly factoryLineThreshold?: number
  readonly includePrivate?: boolean; readonly nowMs?: number
}

export interface AnalyzedFileResult {
  readonly path: string; readonly sector: FileSector; readonly analyzerId: string; readonly tier: AnalyzerTier
  readonly blobSha: string; readonly loc: number; readonly rawChars: number; readonly rawTokens: number
  readonly exports: readonly string[]; readonly imports: readonly ExtractedImport[]
  readonly symbols: readonly ExtractedSymbol[]; readonly callEdges: readonly CallEdgeRecord[]
  readonly testImpactEdges: readonly TestImpactEdgeRecord[]; readonly fingerprints: readonly CodeFingerprintRecord[]
}

export interface CodeLanguageAnalyzer {
  readonly id: string; readonly tier: AnalyzerTier; readonly supportedExtensions: readonly string[]
  supports(relPath: string): boolean
  analyze(relPath: string, sourceText: string, context?: AnalyzeFileContext): AnalyzedFileResult
}

export interface CodeFileRow {
  readonly path: string; readonly blob_sha: string; readonly loc: number; readonly raw_tokens: number
  readonly skeleton_tokens: number; readonly skeleton_text: string; readonly pagerank: number; readonly updated_at: number
}

export interface CodeSymbolRow {
  readonly path: string; readonly name: string; readonly qualified_name: string; readonly kind: SymbolKind
  readonly depth: number; readonly parent_symbol: string | null; readonly start_line: number
  readonly end_line: number; readonly signature: string; readonly exported: number; readonly blob_sha: string
}

export interface CodeImportEdgeRow {
  readonly from_path: string; readonly to_path: string; readonly specifier: string
  readonly symbols_json: string; readonly specifiers_json: string; readonly is_type_only: number
}

export interface CodeCallEdgeRow {
  readonly from_path: string; readonly from_symbol: string; readonly to_path: string
  readonly to_symbol: string; readonly resolution: CallEdgeResolution; readonly call_line: number
}

export interface TestImpactEdgeRow {
  readonly source_path: string; readonly source_symbol: string; readonly test_path: string
  readonly edge_kind: TestImpactEdgeKind; readonly weight: number; readonly last_verified_at: number
}

export interface CodeFingerprintRow {
  readonly path: string; readonly qualified_name: string; readonly start_line: number; readonly end_line: number
  readonly loc: number; readonly norm_cst_sha256: string; readonly minhash_sig: Uint8Array
  readonly exported: number; readonly in_degree: number
}

export interface L1ReindexFilesPayload {
  readonly sessionID?: string; readonly path?: string; readonly paths?: readonly string[]; readonly force?: boolean
}

export interface L1GitCochangePayload {
  readonly revRange?: string; readonly range?: string; readonly maxCommits?: number
  readonly maxFilesPerCommit?: number; readonly pathPrefix?: string; readonly force?: boolean
}

export interface L1RecordTestImpactPayload {
  readonly testPath?: string; readonly sourcePaths?: readonly string[]; readonly sourceSymbol?: string
  readonly edgeKind?: TestImpactEdgeKind; readonly weight?: number; readonly verifiedAt?: number
  readonly edges?: readonly Partial<TestImpactEdgeRecord>[]
}

export interface ProcessL1OutboxResult {
  readonly effectType: string; readonly handled: boolean; readonly indexedPaths: readonly string[]
  readonly skippedPaths: readonly string[]; readonly removedPaths: readonly string[]
  readonly cochangePairsUpdated: number; readonly testImpactRecorded: number
}

export const MINHASH_NUM_HASHES = 32
export const THREE_SECTOR_EXCLUDED_DIRS = new Set([
  "node_modules", ".git", ".session-archive", ".local-builds", "dist", ".worktree", "prototype",
])

const EXCLUDED_PATH_PREFIXES = [
  "node_modules/", ".git/", ".session-archive/", ".local-builds/",
  "dist/", ".worktree/", "prototype/", ".planning/notes-for-human-used-only/",
] as const
const ROOT_GOVERNANCE_DOCS = new Set(["AGENTS.md", "GLOSSARY.md", "STRUCTURE.md", "PROJECT.md", "ROADMAP.md", "STATE.md"])
const ROOT_ENTRYPOINT_FILES = new Set(["index.ts", "tui.tsx"])
const TEST_FILE_RE = /(?:^|\/)(?:__tests__|tests?)\/|\.(?:test|spec)\.(?:[cm]?[jt]sx?)$/i
const CODE_EXT_RE = /\.(?:[cm]?ts|tsx|[cm]?js|jsx)$/i
const REGEX_TRIGGER_CODES = new Set([61, 62, 40, 44, 58, 91, 33, 38, 124, 63, 123, 125, 59, 126, 43, 45, 42, 37, 94])

export function normalizeRelPath(filePath: string, canonicalRoot?: unknown): string {
  return normalizeRepoPath(filePath, typeof canonicalRoot === "string" ? canonicalRoot : undefined)
}

export function computeBlobSha(content: string | Uint8Array): string {
  return sha256Hex(content)
}

export function resolveImportSpecifier(
  fromRelPath: string,
  specifier: string,
  knownPaths?: ReadonlySet<string>,
  rootDir?: string,
): string | null {
  if (!specifier.startsWith(".")) return null
  const fromDir = path.posix.dirname(normalizeRelPath(fromRelPath))
  const base = normalizeRelPath(path.posix.normalize(path.posix.join(fromDir, specifier)))
  const strippedExt = base.replace(/\.(?:js|jsx|mjs|cjs)$/, "")
  const candidates = [
    base, `${strippedExt}.ts`, `${strippedExt}.tsx`, `${strippedExt}.mts`, `${strippedExt}.cts`,
    `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.jsx`, `${base}/index.ts`, `${base}/index.tsx`,
  ]
  if (knownPaths) for (const c of candidates) if (knownPaths.has(c)) return c
  if (rootDir) for (const c of candidates) { const full = path.join(rootDir, c); if (existsSync(full) && statSync(full).isFile()) return c }
  return null
}

export function isThreeSectorDefaultExcluded(relPath: string): boolean {
  const norm = normalizeRelPath(relPath)
  if (!norm) return true
  for (const prefix of EXCLUDED_PATH_PREFIXES) {
    if (norm.startsWith(prefix) || norm === prefix.slice(0, -1)) return true
  }
  return norm.includes("/node_modules/") || norm.includes("/.git/") || norm.includes("/.worktree/")
}

export function isPlanningGovernanceDoc(relPath: string): boolean {
  const norm = normalizeRelPath(relPath)
  if (isThreeSectorDefaultExcluded(norm) || !norm.endsWith(".md")) return false
  if (ROOT_GOVERNANCE_DOCS.has(norm)) return true
  if (/^docs\/agents\/[^/]+\.md$/.test(norm)) return true
  if (/^\.planning\/(?:SPEC|PROJECT|ROADMAP|STATE)\.md$/.test(norm)) return true
  if (/^\.planning\/(?:architecture|decisions)\/[^/]+\.md$/.test(norm)) return true
  if (/^\.planning\/phases\/[^/]+\/(?:SPEC|PLAN|TICKET-INDEX)\.md$/.test(norm)) return true
  return /^\.planning\/phases\/[^/]+\/tickets\/[^/]+\.md$/.test(norm)
}

export function classifyFileSector(relPath: string): FileSector {
  const norm = normalizeRelPath(relPath)
  if (!norm) return "config"
  if (
    norm.startsWith(".planning/") || norm.startsWith("docs/agents/") ||
    ROOT_GOVERNANCE_DOCS.has(norm) || (!norm.includes("/") && norm.endsWith(".md")) || norm.endsWith("/AGENTS.md")
  ) return "planning"
  if (TEST_FILE_RE.test(norm)) return "test"
  if (
    ROOT_ENTRYPOINT_FILES.has(norm) || norm.startsWith("src/") || norm.startsWith("packages/") ||
    norm.startsWith("bin/") || norm.startsWith("scripts/") || CODE_EXT_RE.test(norm)
  ) return "code"
  return "config"
}

export function isCochangeThreeSectorIncluded(relPath: string): boolean {
  const norm = normalizeRelPath(relPath)
  if (isThreeSectorDefaultExcluded(norm)) return false
  if (ROOT_ENTRYPOINT_FILES.has(norm) || (!norm.includes("/") && norm.endsWith(".md"))) return true
  return (
    norm.startsWith("src/") || norm.startsWith("test/") || norm.startsWith("tests/") ||
    norm.startsWith("__tests__/") || norm.startsWith("packages/") ||
    norm.startsWith(".planning/") || norm.startsWith("docs/agents/")
  )
}

const PRESERVED_TOKENS = new Set([
  "async", "await", "break", "case", "catch", "class", "const", "continue", "default", "delete",
  "do", "else", "enum", "export", "extends", "false", "finally", "for", "from", "function",
  "if", "implements", "import", "in", "instanceof", "interface", "let", "new", "null", "of",
  "private", "protected", "public", "readonly", "return", "static", "super", "switch", "this",
  "throw", "true", "try", "type", "typeof", "undefined", "var", "void", "while", "yield",
  "string", "number", "boolean", "unknown", "never", "any", "bigint", "symbol", "object",
  "Math", "Number", "String", "Boolean", "Array", "Object", "Map", "Set", "WeakMap", "WeakSet",
  "Date", "JSON", "Promise", "Error", "RegExp", "Buffer", "Uint8Array", "Int32Array", "Float64Array",
  "console", "process", "Bun",
])

const isIdentStart = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36
const isIdentPart = (c: number): boolean => isIdentStart(c) || (c >= 48 && c <= 57)

export function normalizeSymbolBodyTokens(sourceSlice: string, _symbolName?: string): readonly string[] {
  const tokens: string[] = []
  const idMap = new Map<string, string>()
  const len = sourceSlice.length
  let i = 0, prevWasDot = false
  while (i < len) {
    const ch = sourceSlice.charCodeAt(i), next = i + 1 < len ? sourceSlice.charCodeAt(i + 1) : 0
    if (ch <= 32) { i++; continue }
    if (ch === 47 && next === 47) { i += 2; while (i < len && sourceSlice.charCodeAt(i) !== 10) i++; continue }
    if (ch === 47 && next === 42) {
      i += 2
      while (i + 1 < len && !(sourceSlice.charCodeAt(i) === 42 && sourceSlice.charCodeAt(i + 1) === 47)) i++
      i += 2; continue
    }
    if (ch === 34 || ch === 39 || ch === 96) {
      const q = ch; i++
      while (i < len) { const c = sourceSlice.charCodeAt(i); if (c === 92) { i += 2; continue }; i++; if (c === q) break }
      tokens.push("__STR__"); prevWasDot = false; continue
    }
    if (ch >= 48 && ch <= 57) {
      i++
      while (i < len) {
        const c = sourceSlice.charCodeAt(i)
        if ((c >= 48 && c <= 57) || c === 46 || c === 95 || c === 120 || c === 88 || (c >= 97 && c <= 102) || (c >= 65 && c <= 70)) i++
        else break
      }
      tokens.push("__NUM__"); prevWasDot = false; continue
    }
    if (isIdentStart(ch)) {
      const start = i; i++
      while (i < len && isIdentPart(sourceSlice.charCodeAt(i))) i++
      const word = sourceSlice.slice(start, i)
      if (prevWasDot || PRESERVED_TOKENS.has(word)) tokens.push(word)
      else {
        let mapped = idMap.get(word)
        if (!mapped) { mapped = `$id${idMap.size}`; idMap.set(word, mapped) }
        tokens.push(mapped)
      }
      prevWasDot = false; continue
    }
    const two = i + 1 < len ? sourceSlice.slice(i, i + 2) : ""
    const three = i + 2 < len ? sourceSlice.slice(i, i + 3) : ""
    if (three === "===" || three === "!==" || three === "..." || three === ">>>") {
      tokens.push(three); i += 3; prevWasDot = false
    } else if (
      two === "=>" || two === "==" || two === "!=" || two === "<=" || two === ">=" || two === "&&" ||
      two === "||" || two === "??" || two === "?." || two === "++" || two === "--" ||
      two === "+=" || two === "-=" || two === "*=" || two === "/="
    ) {
      tokens.push(two); i += 2; prevWasDot = false
    } else {
      const one = sourceSlice[i]!; tokens.push(one); prevWasDot = one === "."; i++
    }
  }
  return tokens
}

function fmix32(h: number): number {
  let x = h >>> 0
  x ^= x >>> 16; x = Math.imul(x, 0x85ebca6b) >>> 0
  x ^= x >>> 13; x = Math.imul(x, 0xc2b2ae35) >>> 0
  return (x ^ (x >>> 16)) >>> 0
}

function fnv1aSeeded(input: string, seed: number): number {
  let hash = seed >>> 0
  for (let i = 0; i < input.length; i++) hash = Math.imul(hash ^ input.charCodeAt(i), 0x01000193) >>> 0
  return fmix32(hash)
}

export function computeNormalizedCstSha256(tokens: readonly string[]): string {
  return sha256Hex(tokens.join(" "))
}

export function computeMinHashSignature(tokens: readonly string[], numHashes = MINHASH_NUM_HASHES): Uint8Array {
  const count = Math.max(1, Math.floor(numHashes))
  if (tokens.length === 0) return new Uint8Array(count * 4)
  const mins = new Uint32Array(count).fill(0xffffffff)
  const shingles: string[] = tokens.length < 3
    ? [...tokens]
    : Array.from({ length: tokens.length - 2 }, (_, i) => `${tokens[i]!}\0${tokens[i + 1]!}\0${tokens[i + 2]!}`)

  for (const shingle of shingles) {
    const h1 = fnv1aSeeded(shingle, 0x811c9dc5)
    const h2 = fnv1aSeeded(shingle, 0x9e3779b1) | 1
    for (let k = 0; k < count; k++) {
      const a = Math.imul(k + 1, 0x27d4eb2d) | 1
      const c = Math.imul(k + 1, 0x165667b1) >>> 0
      const perm = fmix32((Math.imul(h1, a) + Math.imul(h2, k * 2 + 1) + c) >>> 0)
      if (perm < mins[k]!) mins[k] = perm
    }
  }
  const out = new Uint8Array(count * 4)
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength)
  for (let k = 0; k < count; k++) view.setUint32(k * 4, mins[k]!, true)
  return out
}

export function minHashJaccardSimilarity(sigA: Uint8Array, sigB: Uint8Array): number {
  const slots = Math.floor(Math.min(sigA.byteLength, sigB.byteLength) / 4)
  if (slots <= 0) return 0
  const viewA = new DataView(sigA.buffer, sigA.byteOffset, sigA.byteLength)
  const viewB = new DataView(sigB.buffer, sigB.byteOffset, sigB.byteLength)
  let matches = 0
  for (let i = 0; i < slots; i++) if (viewA.getUint32(i * 4, true) === viewB.getUint32(i * 4, true)) matches++
  return matches / slots
}

export function computeSymbolFingerprint(params: {
  readonly path: string; readonly qualified_name: string; readonly start_line: number; readonly end_line: number
  readonly sourceSlice: string; readonly symbolName?: string; readonly exported: boolean; readonly in_degree?: number
}): CodeFingerprintRecord {
  const tokens = normalizeSymbolBodyTokens(params.sourceSlice, params.symbolName)
  return {
    path: params.path, qualified_name: params.qualified_name, start_line: params.start_line, end_line: params.end_line,
    loc: Math.max(1, params.end_line - params.start_line + 1),
    norm_cst_sha256: computeNormalizedCstSha256(tokens),
    minhash_sig: computeMinHashSignature(tokens),
    exported: params.exported, in_degree: params.in_degree ?? 0,
  }
}

function findClosingRegexSlash(line: string, startSlashIdx: number): number {
  let inCC = false
  for (let j = startSlashIdx + 1; j < line.length; j++) {
    const c = line.charCodeAt(j)
    if (c === 92) { j++; continue }
    if (c === 91) { inCC = true; continue }
    if (c === 93) { inCC = false; continue }
    if (c === 47 && !inCC) return j
  }
  return -1
}

function findClosingQuote(line: string, startQuoteIdx: number, quoteCode: number): number {
  for (let j = startQuoteIdx + 1; j < line.length; j++) {
    const c = line.charCodeAt(j)
    if (c === 92) { j++; continue }
    if (c === quoteCode) return j
  }
  return -1
}

function cleanSingleLine(line: string, maskStrings: boolean): string {
  const len = line.length
  let hasSpecial = false
  for (let i = 0; i < len; i++) { const c = line.charCodeAt(i); if (c === 47 || c === 39 || c === 34 || c === 96) { hasSpecial = true; break } }
  if (!hasSpecial) return line
  let out = "", segStart = 0, prevSig = 0
  for (let i = 0; i < len; i++) {
    const ch = line.charCodeAt(i), next = i + 1 < len ? line.charCodeAt(i + 1) : 0
    if (ch === 47) {
      if (next === 47) return out + line.slice(segStart, i)
      if (next === 42) {
        out += line.slice(segStart, i); i += 2
        while (i < len && !(line.charCodeAt(i) === 42 && line.charCodeAt(i + 1) === 47)) i++
        i++; segStart = i + 1; continue
      }
      if (REGEX_TRIGGER_CODES.has(prevSig) && next > 32 && next !== 47 && next !== 42 && next !== 61 && next !== 62) {
        const found = findClosingRegexSlash(line, i)
        if (found !== -1) {
          if (maskStrings) { out += line.slice(segStart, i) + "/r/"; segStart = found + 1 }
          i = found; prevSig = 47; continue
        }
      }
    }
    if (ch === 39 || ch === 34 || ch === 96) {
      const found = findClosingQuote(line, i, ch)
      if (found !== -1) {
        if (maskStrings) { out += line.slice(segStart, i) + '""'; segStart = found + 1 }
        i = found; prevSig = ch; continue
      }
    }
    if (ch > 32) prevSig = ch
  }
  return segStart === 0 ? line : segStart < len ? out + line.slice(segStart) : out
}

export function scanLexicalLines(src: string): LexicalLines {
  const rawLines = src.split("\n"), numLines = rawLines.length
  const lineStartBrace = new Int32Array(numLines + 2), lineEndBrace = new Int32Array(numLines + 2)
  const lineMinBrace = new Int32Array(numLines + 2), lineStartParen = new Int32Array(numLines + 2)
  const lineEndParen = new Int32Array(numLines + 2), lineStartBracket = new Int32Array(numLines + 2)
  const lineEndBracket = new Int32Array(numLines + 2), lineStartInLiteral = new Uint8Array(numLines + 2)
  const commentOrStringMask = new Uint8Array(numLines + 2)
  let brace = 0, paren = 0, bracket = 0, mode = 0, prevSig = 0
  const templateBraceStack: number[] = []

  for (let L = 1; L <= numLines; L++) {
    lineStartBrace[L] = brace; lineMinBrace[L] = brace; lineStartParen[L] = paren; lineStartBracket[L] = bracket
    const startsInLiteral = mode !== 0 ? 1 : 0
    lineStartInLiteral[L] = startsInLiteral
    let hasCommentOrString = startsInLiteral
    const line = rawLines[L - 1]!, len = line.length
    for (let i = 0; i < len; i++) {
      const ch = line.charCodeAt(i), next = i + 1 < len ? line.charCodeAt(i + 1) : 0
      if (mode === 1) { hasCommentOrString = 1; if (ch === 42 && next === 47) { mode = 0; i++ }; continue }
      if (mode === 2) {
        hasCommentOrString = 1
        if (ch === 92) { i++; continue }
        if (ch === 96) { mode = 0; continue }
        if (ch === 36 && next === 123) { templateBraceStack.push(brace); brace++; mode = 0; i++ }
        continue
      }
      if (ch === 47) {
        if (next === 47) { hasCommentOrString = 1; break }
        if (next === 42) { hasCommentOrString = 1; mode = 1; i++; continue }
        if (REGEX_TRIGGER_CODES.has(prevSig) && next > 32 && next !== 47 && next !== 42 && next !== 61 && next !== 62) {
          const found = findClosingRegexSlash(line, i)
          if (found !== -1) { hasCommentOrString = 1; i = found; prevSig = 47; continue }
        }
      }
      if (ch === 39 || ch === 34) {
        const found = findClosingQuote(line, i, ch)
        if (found !== -1) { hasCommentOrString = 1; i = found; prevSig = ch; continue }
      }
      if (ch === 96) { hasCommentOrString = 1; mode = 2; prevSig = ch; continue }
      if (ch === 123) { brace++; prevSig = ch; continue }
      if (ch === 125) {
        if (brace > 0) brace--
        if (brace < lineMinBrace[L]!) lineMinBrace[L] = brace
        if (templateBraceStack.length > 0 && brace === templateBraceStack[templateBraceStack.length - 1]) {
          templateBraceStack.pop(); mode = 2
        }
        prevSig = ch; continue
      }
      if (ch === 40) { paren++; prevSig = ch; continue }
      if (ch === 41) { if (paren > 0) paren--; prevSig = ch; continue }
      if (ch === 91) { bracket++; prevSig = ch; continue }
      if (ch === 93) { if (bracket > 0) bracket--; prevSig = ch; continue }
      if (ch > 32) prevSig = ch
    }
    commentOrStringMask[L] = hasCommentOrString; lineEndBrace[L] = brace; lineEndParen[L] = paren; lineEndBracket[L] = bracket
  }

  const codeCache = new Array<string | undefined>(numLines + 2), displayCache = new Array<string | undefined>(numLines + 2)
  return {
    numLines, rawLines, lineStartBrace, lineEndBrace, lineMinBrace, lineStartParen, lineEndParen,
    lineStartBracket, lineEndBracket, lineStartInLiteral, commentOrStringMask,
    getCodeLine: (n) => (n < 1 || n > numLines ? "" : (codeCache[n] ??= cleanSingleLine(rawLines[n - 1]!, true))),
    getDisplayLine: (n) => (n < 1 || n > numLines ? "" : (displayCache[n] ??= cleanSingleLine(rawLines[n - 1]!, false))),
  }
}

function resolveDocTarget(fromRelPath: string, rawRef: string, knownPaths?: ReadonlySet<string>, rootDir?: string): string | null {
  const cleaned = rawRef.split("#")[0]!.split("?")[0]!.trim()
  if (!cleaned || /^https?:|^mailto:|^hm:\/\//i.test(cleaned)) return null
  const cand = cleaned.startsWith(".")
    ? normalizeRelPath(path.posix.normalize(path.posix.join(path.posix.dirname(fromRelPath), cleaned)))
    : normalizeRelPath(cleaned)
  if (!cand || cand === fromRelPath) return null
  if (knownPaths?.has(cand)) return cand
  if (rootDir) {
    const full = path.join(rootDir, cand)
    if (existsSync(full) && statSync(full).isFile()) return cand
  }
  return null
}

export function analyzeMarkdownDocument(
  relPath: string,
  sourceText: string,
  context: AnalyzeFileContext = {},
): AnalyzedFileResult {
  const normPath = normalizeRepoPath(relPath, context.rootDir)
  const lines = sourceText.split("\n")
  const symbols: ExtractedSymbol[] = []
  const exports: string[] = []
  const importsByTarget = new Map<string, string>()

  let bodyStart = 1
  if (lines[0]?.trim() === "---") {
    for (let i = 1; i < lines.length; i++) {
      const trimmed = lines[i]!.trim()
      const idMatch = /^id:\s*["']?([A-Za-z0-9_.-]+)["']?/.exec(trimmed)
      if (idMatch) {
        const id = idMatch[1]!
        exports.push(id)
        symbols.push({
          path: normPath, name: id, qualified_name: id, kind: "const", depth: 1, parent_symbol: null,
          start_line: 1, end_line: i + 1, signature: `frontmatter id: ${id} [L1-L${i + 1}]`, exported: true,
        })
      }
      if (trimmed === "---") { bodyStart = i + 2; break }
    }
  }

  const rawHeadings: { level: number; title: string; startLine: number }[] = []
  let inFence = false
  for (let L = bodyStart; L <= lines.length; L++) {
    const line = lines[L - 1]!
    if (/^\s*(?:```|~~~)/.test(line)) { inFence = !inFence; continue }
    if (inFence) continue
    const hm = /^(#{1,4})\s+(.+?)\s*#*$/.exec(line)
    if (hm) rawHeadings.push({ level: hm[1]!.length, title: hm[2]!.trim().slice(0, 80), startLine: L })
  }
  let topHeading: string | null = null
  for (let i = 0; i < rawHeadings.length; i++) {
    const h = rawHeadings[i]!
    let endLine = lines.length
    for (let j = i + 1; j < rawHeadings.length; j++) {
      if (rawHeadings[j]!.level <= h.level) { endLine = rawHeadings[j]!.startLine - 1; break }
    }
    const depth: 1 | 2 = h.level <= 2 ? 1 : 2
    if (depth === 1) topHeading = h.title
    const parent = depth === 2 ? topHeading : null
    exports.push(h.title)
    const end = Math.max(h.startLine, endLine)
    symbols.push({
      path: normPath, name: h.title, qualified_name: parent ? `${parent}.${h.title}` : h.title, kind: "heading",
      depth, parent_symbol: parent, start_line: h.startLine, end_line: end,
      signature: `${"#".repeat(h.level)} ${h.title} [L${h.startLine}-L${end}]`, exported: true,
    })
  }

  const linkRe = /\[[^\]]*\]\(([^)\s]+)\)/g
  const backtickPathRe = /`((?:\.?\.?\/)?(?:src|test|\.planning|docs\/agents|packages)\/[^`\s:]+|(?:index\.ts|tui\.tsx|AGENTS\.md|GLOSSARY\.md|STRUCTURE\.md))`/g
  let m: RegExpExecArray | null
  while ((m = linkRe.exec(sourceText)) !== null) {
    const resolved = resolveDocTarget(normPath, m[1]!, context.knownPaths, context.rootDir)
    if (resolved && !importsByTarget.has(resolved)) importsByTarget.set(resolved, m[1]!)
  }
  while ((m = backtickPathRe.exec(sourceText)) !== null) {
    const resolved = resolveDocTarget(normPath, m[1]!, context.knownPaths, context.rootDir)
    if (resolved && !importsByTarget.has(resolved)) importsByTarget.set(resolved, m[1]!)
  }
  const imports: ExtractedImport[] = [...importsByTarget.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([resolvedPath, specifier]) => ({ specifier, resolvedPath, names: [], typeOnly: false }))

  return {
    path: normPath, sector: classifyFileSector(normPath), analyzerId: "tier0-bun-transpiler", tier: "tier0_bun",
    blobSha: computeBlobSha(sourceText), loc: lines.length, rawChars: sourceText.length,
    rawTokens: estimateTokens(sourceText), exports: [...new Set(exports)].sort(), imports, symbols,
    callEdges: [], testImpactEdges: [], fingerprints: [],
  }
}
