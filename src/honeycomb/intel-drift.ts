import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import type { Database } from "bun:sqlite"
import { estimateTokens, sha256Hex } from "../archive/primitives.ts"
import { ValidationError, boundMarkdownToTokens, hasTable, safeQueryAll } from "../cli-renderers.ts"
import { classifyFileSector, scanLexicalLines, type FileSector } from "./analyzer-contract.ts"

export type IntelBoundaryRule =
  | "tui-forbidden-import"
  | "readonly-writable-db-import"
  | "non-opencode-runtime-import"
  | "plugin-opencode-type-only"

export interface IntelDriftBoundaryViolation {
  readonly rule: IntelBoundaryRule; readonly path: string; readonly target: string
  readonly detail: string; readonly anchor: string
}
export interface IntelDriftCycle { readonly cycle: readonly string[]; readonly display: string }
export interface IntelDriftMonolith {
  readonly path: string; readonly sector: FileSector; readonly loc: number
  readonly severity: "high" | "warn"; readonly anchor: string
}
export interface IntelDriftDeadExport {
  readonly path: string; readonly qualifiedName: string; readonly startLine: number
  readonly endLine: number; readonly anchor: string
}
export interface IntelDriftData {
  readonly indexed: boolean
  readonly boundaryViolations: readonly IntelDriftBoundaryViolation[]
  readonly importCycles: readonly IntelDriftCycle[]
  readonly monoliths: readonly IntelDriftMonolith[]
  readonly deadExports: readonly IntelDriftDeadExport[]
  readonly counts: {
    readonly boundaryViolations: number; readonly importCycles: number
    readonly hardMonoliths: number; readonly warnMonoliths: number; readonly deadExports: number
  }
}
export interface IntelDriftOptions {
  readonly rootDir?: string; readonly maxTokens?: number
  readonly warnLocThreshold?: number; readonly hardLocThreshold?: number
}
export interface IntelDriftResult {
  readonly action: "drift"; readonly markdown: string; readonly tokens: number
  readonly maxTokens: number; readonly truncated: boolean; readonly data: IntelDriftData
}

const MAX_RENDERED_DEAD_EXPORTS = 20
const WRITABLE_DB_EXPORTS = new Set([
  "initSyncDatabase", "ensureHoneycombSchema", "runImmediateTransaction", "configureWalPragmas",
  "writeIncrementalIndex", "writeIndex", "applyIncrementalIndex", "commitWithOutbox",
  "commitWithOutboxLocked", "enqueueEffect", "acquireWriterLock", "acquireWriterLockAsync",
  "releaseWriterLock", "withWriterLock", "withWriterLockAsync", "reclaimExpiredLeases",
  "leaseNextEffect", "completeEffect", "failEffect", "runEffectWorkerOnce",
  "syncAnalyzedFilesToDb", "recordTestImpactEdges", "processL1OutboxEffect", "indexCodebase",
  "indexSingleFileSkeleton", "mineGitCochange", "updateGitCoChangeIncremental",
  "ensureCodeGraphSchema", "ensureCochangeSchema",
])
const WRITABLE_INDEX_DB_RE = /^src\/archive\/index-db(?:\.[cm]?[jt]s)?$/
const WRITABLE_BARREL_RE = /^src\/(?:archive|spine)(?:\/index(?:\.[cm]?[jt]s)?)?$/
const WRITABLE_HONEYCOMB_MODULE_RE =
  /^src\/honeycomb(?:\/(?:index|schema-ddl|watermark-repo|outbox-repo)(?:\.[cm]?[jt]s)?)?$/
const tsScanner = new Bun.Transpiler({ loader: "ts" })
const tsxScanner = new Bun.Transpiler({ loader: "tsx" })

const isUiFile = (p: string): boolean => p === "tui.tsx" || p.startsWith("src/tui/") || p.startsWith("src/ui/")
const isReadonlyQueryFile = (p: string): boolean =>
  p.startsWith("src/viewports/") || p.startsWith("src/changes/") || p === "src/cli-renderers.ts"
const isHostFreeFile = (p: string): boolean =>
  p.startsWith("src/changes/") || p.startsWith("src/registry/") || p.startsWith("src/control/")
const isPluginFile = (p: string): boolean => p === "src/plugin.ts" || p.startsWith("src/opencode/")

export function parsePositiveIntOption(raw: unknown, field: string, fallback: number): number {
  if (raw === undefined) return fallback
  if (typeof raw !== "number" || !Number.isFinite(raw) || Math.floor(raw) < 1) {
    throw new ValidationError(`Invalid ${field} "${String(raw)}"; expected finite integer >= 1`, { field })
  }
  return Math.floor(raw)
}

export function parseJsonStrings(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : []
  } catch {
    return []
  }
}

function resolveRelativeTarget(fromPath: string, specifier: string): string {
  if (!specifier.startsWith(".")) return specifier
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(fromPath), specifier)).replace(/\/+$/, "")
  return resolved === "" ? "." : resolved
}

function isForbiddenUiTarget(rawTarget: string, resolved: string): boolean {
  if (rawTarget === "bun:sqlite" || rawTarget === "hivemind-substrate" || rawTarget === "hivemind-substrate/server") {
    return true
  }
  if (resolved === "." || /^index(?:\.[cm]?[jt]s)?$/.test(resolved) || /^src\/plugin(?:\.[cm]?[jt]s)?$/.test(resolved)) {
    return true
  }
  return (
    resolved === "src/archive" || resolved.startsWith("src/archive/") ||
    resolved === "src/spine" || resolved.startsWith("src/spine/") ||
    resolved === "src/honeycomb" || resolved.startsWith("src/honeycomb/")
  )
}

function readTrustedSource(relPath: string, blobSha: string, rootDir?: string): string | null {
  const abs = path.join(rootDir ?? process.cwd(), relPath)
  if (!existsSync(abs)) return null
  try {
    const raw = readFileSync(abs)
    // Require exact blob_sha when rootDir is absent so unrelated cwd files are never misattributed.
    if (!rootDir && (!blobSha || sha256Hex(raw) !== blobSha)) return null
    return raw.toString("utf8")
  } catch {
    return null
  }
}

function scanTopLevelModuleStatements(sourceText: string): readonly string[] {
  const lex = scanLexicalLines(sourceText)
  const statements: string[] = []
  for (let line = 1; line <= lex.numLines; line++) {
    if (lex.lineStartBrace[line] !== 0 || lex.lineStartParen[line] !== 0 || lex.lineStartInLiteral[line]) continue
    const trimmed = lex.getDisplayLine(line).trim()
    if (!trimmed) continue
    const isImport = trimmed.startsWith("import ") || trimmed.startsWith("import\t") || /^import["']/.test(trimmed)
    const isExportFrom = /^export\s+(?:type\s+)?(?:\*|\{)/.test(trimmed)
    if (!isImport && !isExportFrom) continue

    let stmt = trimmed
    let endLine = line
    while (endLine < lex.numLines) {
      if (/\bfrom\s+["'][^"']+["']/.test(stmt) || (isImport && /^import\s*["'][^"']+["']/.test(stmt))) break
      const nextTrim = lex.getDisplayLine(endLine + 1).trim()
      if (isExportFrom && stmt.includes("}") && !/}\s*from\b/.test(stmt) && !nextTrim.startsWith("from")) break
      endLine += 1
      stmt += ` ${nextTrim}`
    }
    line = endLine
    statements.push(stmt)
  }
  return statements
}

function inspectSourceImports(relPath: string, sourceText: string): {
  readonly nonTypeOpencode: ReadonlySet<string>
  readonly defaultImportSpecifiers: ReadonlySet<string>
} {
  const nonTypeOpencode = new Set<string>()
  const defaultImportSpecifiers = new Set<string>()
  const scanner = relPath.endsWith(".tsx") ? tsxScanner : tsScanner
  try {
    for (const im of scanner.scanImports(sourceText)) {
      if (im.path.startsWith("@opencode/")) nonTypeOpencode.add(im.path)
    }
  } catch {}

  for (const stmt of scanTopLevelModuleStatements(sourceText)) {
    const fromMatch = /^(import|export)\s+(type\s+)?([\s\S]*?)\s+from\s+["']([^"']+)["']/.exec(stmt)
    if (fromMatch) {
      const isType = Boolean(fromMatch[2])
      const clause = fromMatch[3]!.trim()
      const spec = fromMatch[4]!
      if (!isType && spec.startsWith("@opencode/")) nonTypeOpencode.add(spec)
      if (fromMatch[1] === "import" && !isType && /^[A-Za-z_$][A-Za-z0-9_$]*(?:\s*,|$)/.test(clause)) {
        defaultImportSpecifiers.add(spec)
      }
      continue
    }
    const bareImport = /^import\s*["'](@opencode\/[^"']+)["']/.exec(stmt)
    if (bareImport) nonTypeOpencode.add(bareImport[1]!)
  }
  return { nonTypeOpencode, defaultImportSpecifiers }
}

function isExemptFromDeadExport(relPath: string): boolean {
  if (classifyFileSector(relPath) !== "code") return true
  if (relPath === "index.ts" || relPath === "tui.tsx" || relPath === "src/plugin.ts" || relPath === "src/cli.ts") {
    return true
  }
  return relPath.startsWith("bin/") || relPath.startsWith("scripts/") || /(?:^|\/)index\.[cm]?[jt]sx?$/.test(relPath)
}

function detectImportCycles(
  edges: readonly { readonly from_path: string; readonly to_path: string; readonly is_type_only: number }[],
): IntelDriftCycle[] {
  const adj = new Map<string, string[]>()
  for (const e of edges) {
    if (e.is_type_only !== 0 || e.from_path === e.to_path) continue
    if (classifyFileSector(e.from_path) === "planning" || classifyFileSector(e.to_path) === "planning") continue
    const list = adj.get(e.from_path) ?? []
    list.push(e.to_path)
    adj.set(e.from_path, list)
  }
  const color = new Map<string, 0 | 1 | 2>()
  const stack: string[] = []
  const seen = new Set<string>()
  const cycles: IntelDriftCycle[] = []
  const dfs = (node: string) => {
    color.set(node, 1)
    stack.push(node)
    for (const next of (adj.get(node) ?? []).sort()) {
      const c = color.get(next) ?? 0
      if (c === 1) {
        const idx = stack.indexOf(next)
        if (idx >= 0) {
          const raw = stack.slice(idx)
          let minIdx = 0
          for (let i = 1; i < raw.length; i++) if (raw[i]! < raw[minIdx]!) minIdx = i
          const rotated = [...raw.slice(minIdx), ...raw.slice(0, minIdx)]
          const key = rotated.join(" -> ")
          if (!seen.has(key)) {
            seen.add(key)
            cycles.push({ cycle: rotated, display: `${key} -> ${rotated[0]!}` })
          }
        }
      } else if (c === 0) dfs(next)
    }
    stack.pop()
    color.set(node, 2)
  }
  for (const node of [...adj.keys()].sort()) if ((color.get(node) ?? 0) === 0) dfs(node)
  return cycles.sort((a, b) => a.display.localeCompare(b.display))
}

function buildDriftResult(
  lines: readonly string[],
  maxTokens: number,
  data: IntelDriftData,
  extraTruncated = false,
): IntelDriftResult {
  const b = boundMarkdownToTokens(lines, maxTokens)
  return { action: "drift", markdown: b.markdown, tokens: estimateTokens(b.markdown), maxTokens, truncated: b.truncated || extraTruncated, data }
}

export function queryIntelDrift(db: Database | null, options: IntelDriftOptions = {}): IntelDriftResult {
  const maxTokens = parsePositiveIntOption(options.maxTokens, "maxTokens", 600)
  const warnLoc = parsePositiveIntOption(options.warnLocThreshold, "warnLocThreshold", 700)
  const hardLoc = parsePositiveIntOption(options.hardLocThreshold, "hardLocThreshold", 1000)
  if (options.warnLocThreshold !== undefined && options.hardLocThreshold !== undefined && hardLoc < warnLoc) {
    throw new ValidationError(
      `Invalid hardLocThreshold (${hardLoc}); must be >= warnLocThreshold (${warnLoc})`,
      { field: "hardLocThreshold" },
    )
  }

  if (!db || !hasTable(db, "code_file")) {
    return buildDriftResult(
      ["## Intel Drift (unindexed)", "- Code graph unindexed (`index.sqlite` absent or empty)."],
      maxTokens,
      {
        indexed: false, boundaryViolations: [], importCycles: [], monoliths: [], deadExports: [],
        counts: { boundaryViolations: 0, importCycles: 0, hardMonoliths: 0, warnMonoliths: 0, deadExports: 0 },
      },
    )
  }

  const files = safeQueryAll<{ path: string; blob_sha: string; loc: number; skeleton_text: string }>(
    db, "SELECT path, blob_sha, loc, skeleton_text FROM code_file ORDER BY path ASC",
  )
  const edges = hasTable(db, "code_import_edge")
    ? safeQueryAll<{ from_path: string; to_path: string; specifier: string; symbols_json: string; is_type_only: number }>(
        db, "SELECT from_path, to_path, specifier, symbols_json, is_type_only FROM code_import_edge",
      )
    : []

  const boundaryViolations: IntelDriftBoundaryViolation[] = []
  const seenBoundary = new Set<string>()
  const pushBoundary = (rule: IntelBoundaryRule, relPath: string, target: string, detail: string, anchor: string) => {
    const key = `${rule}|${relPath}|${target}`
    if (!seenBoundary.has(key)) { seenBoundary.add(key); boundaryViolations.push({ rule, path: relPath, target, detail, anchor }) }
  }
  const fileByPath = new Map(files.map((f) => [f.path, f]))
  const inspectedCache = new Map<string, ReturnType<typeof inspectSourceImports> | null>()
  const getInspected = (relPath: string): ReturnType<typeof inspectSourceImports> | null => {
    if (!inspectedCache.has(relPath)) {
      const src = readTrustedSource(relPath, fileByPath.get(relPath)?.blob_sha ?? "", options.rootDir)
      inspectedCache.set(relPath, src === null ? null : inspectSourceImports(relPath, src))
    }
    return inspectedCache.get(relPath) ?? null
  }

  for (const e of edges) {
    const anchor = `[${e.from_path}:L1-L${Math.max(1, fileByPath.get(e.from_path)?.loc ?? 1)}]`
    if (isUiFile(e.from_path)) {
      const resolvedSpec = resolveRelativeTarget(e.from_path, e.specifier)
      if (isForbiddenUiTarget(e.to_path, e.to_path) || isForbiddenUiTarget(e.specifier, resolvedSpec)) {
        pushBoundary("tui-forbidden-import", e.from_path, e.to_path, `UI imports forbidden ${e.to_path}`, anchor)
      }
    }
    if (isReadonlyQueryFile(e.from_path) && e.is_type_only === 0) {
      const symbols = parseJsonStrings(e.symbols_json)
      const badNamed = symbols.filter((s) => WRITABLE_DB_EXPORTS.has(s))
      const isWritableBarrel =
        WRITABLE_BARREL_RE.test(e.to_path) || WRITABLE_HONEYCOMB_MODULE_RE.test(e.to_path) || e.specifier.includes("outbox-repo")
      const isUnscoped =
        symbols.length === 0 || symbols.includes("*") || symbols.includes("default") ||
        (isWritableBarrel && Boolean(getInspected(e.from_path)?.defaultImportSpecifiers.has(e.specifier)))
      if (badNamed.length > 0) {
        pushBoundary("readonly-writable-db-import", e.from_path, e.to_path, `Imports writable ${badNamed.join(", ")}`, anchor)
      } else if (WRITABLE_INDEX_DB_RE.test(e.to_path)) {
        pushBoundary("readonly-writable-db-import", e.from_path, e.to_path, `Imports writable initializer ${e.to_path}`, anchor)
      } else if (isUnscoped && isWritableBarrel) {
        pushBoundary("readonly-writable-db-import", e.from_path, e.to_path, `Unscoped import from writable ${e.to_path}`, anchor)
      }
    }
    if (e.is_type_only === 0 && (e.to_path.startsWith("@opencode/") || e.specifier.startsWith("@opencode/"))) {
      const target = e.specifier.startsWith("@opencode/") ? e.specifier : e.to_path
      if (isHostFreeFile(e.from_path)) {
        pushBoundary("non-opencode-runtime-import", e.from_path, target, `Runtime import of ${target}`, anchor)
      } else if (isPluginFile(e.from_path)) {
        pushBoundary("plugin-opencode-type-only", e.from_path, target, `Non-type import of ${target}`, anchor)
      }
    }
  }

  for (const f of files) {
    const anchor = `[${f.path}:L1-L${Math.max(1, f.loc)}]`
    const importLine = f.skeleton_text.split("\n").find((l) => l.startsWith("// imports: "))
    const targets = importLine ? importLine.slice("// imports: ".length).split(",").map((s) => s.trim()).filter(Boolean) : []
    for (const target of targets) {
      if (isUiFile(f.path) && isForbiddenUiTarget(target, resolveRelativeTarget(f.path, target))) {
        pushBoundary("tui-forbidden-import", f.path, target, `UI imports forbidden ${target}`, anchor)
      }
      if (target.startsWith("@opencode/") && (isHostFreeFile(f.path) || isPluginFile(f.path))) {
        const inspected = getInspected(f.path)
        if (inspected !== null && inspected.nonTypeOpencode.has(target)) {
          const hostFree = isHostFreeFile(f.path)
          pushBoundary(
            hostFree ? "non-opencode-runtime-import" : "plugin-opencode-type-only",
            f.path, target, hostFree ? `Runtime import of ${target}` : `Non-type import of ${target}`, anchor,
          )
        }
      }
    }
  }

  const importCycles = detectImportCycles(edges)
  const monoliths: IntelDriftMonolith[] = files
    .filter((f) => classifyFileSector(f.path) === "code" && (f.loc > warnLoc || f.loc >= hardLoc))
    .map((f) => ({
      path: f.path, sector: "code" as FileSector, loc: f.loc,
      severity: (f.loc >= hardLoc ? "high" : "warn") as "high" | "warn", anchor: `[${f.path}:L1-L${f.loc}]`,
    }))
    .sort((a, b) => b.loc - a.loc || a.path.localeCompare(b.path))

  const importedSyms = new Map<string, Set<string>>()
  const wildcardTargets = new Set<string>()
  for (const e of edges) {
    if (e.from_path === e.to_path) continue
    let set = importedSyms.get(e.to_path)
    if (!set) { set = new Set(); importedSyms.set(e.to_path, set) }
    for (const sym of parseJsonStrings(e.symbols_json)) {
      if (sym === "*") wildcardTargets.add(e.to_path)
      else set.add(sym)
    }
  }
  const deadSql =
    "SELECT path, qualified_name, start_line, end_line FROM code_fingerprint " +
    "WHERE exported = 1 AND in_degree = 0 ORDER BY path ASC, start_line ASC"
  const deadExports: IntelDriftDeadExport[] = hasTable(db, "code_fingerprint")
    ? safeQueryAll<{ path: string; qualified_name: string; start_line: number; end_line: number }>(db, deadSql)
        .filter((r) =>
          !r.qualified_name.includes(".") && !isExemptFromDeadExport(r.path) &&
          !wildcardTargets.has(r.path) && !(importedSyms.get(r.path)?.has(r.qualified_name) ?? false),
        )
        .map((r) => ({
          path: r.path, qualifiedName: r.qualified_name, startLine: r.start_line, endLine: r.end_line,
          anchor: `[${r.path}:L${r.start_line}-L${r.end_line}]`,
        }))
    : []

  const counts = {
    boundaryViolations: boundaryViolations.length, importCycles: importCycles.length,
    hardMonoliths: monoliths.filter((m) => m.severity === "high").length,
    warnMonoliths: monoliths.filter((m) => m.severity === "warn").length, deadExports: deadExports.length,
  }
  const summary =
    `${counts.boundaryViolations} boundary, ${counts.importCycles} cycles, ` +
    `${counts.hardMonoliths} hard/${counts.warnMonoliths} warn monoliths, ${counts.deadExports} dead exports`
  const lines = [
    `## Intel Drift (${summary})`,
    ...boundaryViolations.map((v) => `- [HIGH ${v.rule}] ${v.anchor} ${v.detail}`),
    ...importCycles.map((c) => `- [HIGH import_cycle] ${c.display}`),
    ...monoliths.map((m) => `- [${m.severity === "high" ? "HIGH" : "WARN"} monolith] ${m.anchor} (${m.loc} LOC)`),
    ...deadExports.slice(0, MAX_RENDERED_DEAD_EXPORTS).map((d) => `- [WARN dead_export] ${d.anchor} \`${d.qualifiedName}\``),
  ]
  if (lines.length === 1) lines.push("- No architectural or structural drift findings detected.")
  return buildDriftResult(
    lines, maxTokens,
    { indexed: true, boundaryViolations, importCycles, monoliths, deadExports, counts },
    deadExports.length > MAX_RENDERED_DEAD_EXPORTS,
  )
}
