// PROTOTYPE: evidential spike — not production code

import { existsSync, readdirSync, readFileSync } from "node:fs"
import path from "node:path"

export class IntelValidationError extends Error {
  readonly code: "UNKNOWN_ACTION" | "INVALID_PARAMS"
  readonly action: string
  constructor(code: "UNKNOWN_ACTION" | "INVALID_PARAMS", action: string, message: string) {
    super(message)
    this.name = "IntelValidationError"
    this.code = code
    this.action = action
  }
}

export interface ExtractedSymbol {
  readonly name: string
  readonly path: string
  readonly startLine: number
  readonly endLine: number
  readonly exported: boolean
  readonly normalizedTokens: readonly string[]
  readonly bodyPreview: string
}

export interface RepoCodeIndex {
  readonly repoRoot: string
  readonly fileLines: Map<string, number>
  readonly fileImports: Map<string, string[]>
  readonly testImports: Map<string, string[]>
  readonly symbols: ExtractedSymbol[]
  readonly coChangeCounts: Map<string, Map<string, number>>
}

export interface CloseoutReceipt {
  readonly receipt_id: string
  readonly git_head_sha: string
  readonly worktree_tree_sha: string
  readonly test_files_sha256: Readonly<Record<string, string>>
  readonly req_anchors: readonly string[]
  readonly exit_code: number
}

export interface CurrentRepoVerificationState {
  readonly worktree_tree_sha: string
  readonly current_test_hashes: Readonly<Record<string, string>>
}

export interface CloseoutGateResult {
  readonly ok: boolean
  readonly reason: "verified" | "stale_tree" | "test_tampered" | "nonzero_exit" | "missing_req_anchors"
  readonly details: string
}

const tsTranspiler = new Bun.Transpiler({ loader: "ts" })
const tsxTranspiler = new Bun.Transpiler({ loader: "tsx" })

function scanFileImports(relPath: string, content: string) {
  const t = relPath.endsWith(".tsx") ? tsxTranspiler : tsTranspiler
  const sanitized = content.startsWith("#!") ? content.replace(/^#![^\r\n]*(?:\r?\n|$)/, "") : content
  return t.scanImports(sanitized)
}

export function estimateTokens(text: string): number {
  return text ? Math.ceil(text.length / 4) : 0
}

function walkTsFiles(dir: string, repoRoot: string, out: string[]): void {
  if (!existsSync(dir)) return
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "dist") continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      walkTsFiles(full, repoRoot, out)
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      out.push(path.relative(repoRoot, full).replace(/\\/g, "/"))
    }
  }
}

function resolveImportToRel(fromRel: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null
  const baseDir = path.dirname(fromRel)
  const joined = path.posix.normalize(path.posix.join(baseDir, spec))
  if (/\.(ts|tsx)$/.test(joined)) return joined
  return `${joined}.ts`
}

function tokenizeBody(src: string): string[] {
  return src
    .replace(/\/\/.*$/gm, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .match(/[A-Za-z_][A-Za-z0-9_]*|\d+|[{}()[\].:;+-/*=<>!&|?]+/g) ?? []
}

function extractFunctionSymbols(relPath: string, content: string): ExtractedSymbol[] {
  const lines = content.split("\n")
  const out: ExtractedSymbol[] = []
  const fnRe = /^(export\s+)?(?:async\s+)?function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(fnRe)
    if (!m) continue
    const exported = Boolean(m[1])
    const name = m[2]
    let depth = 0
    let opened = false
    let endIdx = i
    for (let j = i; j < Math.min(lines.length, i + 180); j++) {
      for (const ch of lines[j]) {
        if (ch === "{") {
          depth++
          opened = true
        } else if (ch === "}") {
          depth--
        }
      }
      endIdx = j
      if (opened && depth <= 0) break
    }
    const body = lines.slice(i, endIdx + 1).join("\n")
    out.push({
      name,
      path: relPath,
      startLine: i + 1,
      endLine: endIdx + 1,
      exported,
      normalizedTokens: tokenizeBody(body.replace(new RegExp(`\\b${name}\\b`, "g"), "__FN__")),
      bodyPreview: lines[i].trim(),
    })
  }
  return out
}

function loadGitCoChanges(repoRoot: string, maxCommits = 60): Map<string, Map<string, number>> {
  const map = new Map<string, Map<string, number>>()
  const proc = Bun.spawnSync(["git", "-C", repoRoot, "log", "--name-only", "--pretty=format:__COMMIT__", `-n`, String(maxCommits)], {
    stdout: "pipe",
    stderr: "pipe",
  })
  if (proc.exitCode !== 0) return map
  const text = new TextDecoder().decode(proc.stdout)
  let current: string[] = []
  const flush = () => {
    const srcFiles = current.filter((f) => f.startsWith("src/") || f.startsWith("test/"))
    if (srcFiles.length >= 2 && srcFiles.length <= 25) {
      for (const a of srcFiles) {
        let inner = map.get(a)
        if (!inner) {
          inner = new Map<string, number>()
          map.set(a, inner)
        }
        for (const b of srcFiles) {
          if (a === b) continue
          inner.set(b, (inner.get(b) ?? 0) + 1)
        }
      }
    }
    current = []
  }
  for (const raw of text.split("\n")) {
    const line = raw.trim()
    if (line === "__COMMIT__") {
      flush()
    } else if (line.length > 0) {
      current.push(line)
    }
  }
  flush()
  return map
}

export function buildReadOnlyRepoIndex(repoRoot: string): RepoCodeIndex {
  const srcFiles: string[] = []
  const testFiles: string[] = []
  walkTsFiles(path.join(repoRoot, "src"), repoRoot, srcFiles)
  walkTsFiles(path.join(repoRoot, "test"), repoRoot, testFiles)

  const fileLines = new Map<string, number>()
  const fileImports = new Map<string, string[]>()
  const testImports = new Map<string, string[]>()
  const symbols: ExtractedSymbol[] = []

  for (const rel of srcFiles) {
    const content = readFileSync(path.join(repoRoot, rel), "utf8")
    fileLines.set(rel, content.split("\n").length)
    const imports = scanFileImports(rel, content)
      .map((i) => resolveImportToRel(rel, i.path) ?? i.path)
    fileImports.set(rel, imports)
    symbols.push(...extractFunctionSymbols(rel, content))
  }

  for (const rel of testFiles) {
    const content = readFileSync(path.join(repoRoot, rel), "utf8")
    const imports = scanFileImports(rel, content)
      .map((i) => resolveImportToRel(rel, i.path) ?? i.path)
    testImports.set(rel, imports)
  }

  return {
    repoRoot,
    fileLines,
    fileImports,
    testImports,
    symbols,
    coChangeCounts: loadGitCoChanges(repoRoot),
  }
}

function jaccardSimilarity(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return 0
  const sa = new Set(a)
  const sb = new Set(b)
  let inter = 0
  for (const tok of sa) {
    if (sb.has(tok)) inter++
  }
  const union = sa.size + sb.size - inter
  return union === 0 ? 0 : inter / union
}

function enforceTokenBudget<T>(
  items: readonly T[],
  maxTokens: number,
  renderItem: (item: T) => string,
): { readonly kept: T[]; readonly text: string; readonly tokens: number; readonly truncated: boolean } {
  const kept: T[] = []
  const lines: string[] = []
  let truncated = false
  for (const item of items) {
    const line = renderItem(item)
    const candidate = [...lines, line].join("\n")
    if (estimateTokens(candidate) > maxTokens) {
      truncated = true
      break
    }
    kept.push(item)
    lines.push(line)
  }
  const text = lines.join("\n")
  return { kept, text, tokens: estimateTokens(text), truncated }
}

export function intelOverview(index: RepoCodeIndex, opts?: { readonly focusPaths?: readonly string[]; readonly maxTokens?: number }) {
  const maxTokens = opts?.maxTokens ?? 600
  if (!Number.isFinite(maxTokens) || maxTokens <= 0) {
    throw new IntelValidationError("INVALID_PARAMS", "overview", "maxTokens must be a positive finite number")
  }
  const inDegree = new Map<string, number>()
  for (const f of index.fileLines.keys()) inDegree.set(f, 0)
  for (const imports of [...index.fileImports.values(), ...index.testImports.values()]) {
    for (const imp of imports) {
      if (inDegree.has(imp)) inDegree.set(imp, (inDegree.get(imp) ?? 0) + 1)
    }
  }
  const focus = new Set(opts?.focusPaths ?? [])
  const ranked = [...index.fileLines.entries()]
    .map(([file, loc]) => {
      const syms = index.symbols.filter((s) => s.path === file && s.exported)
      const topSpan = syms[0] ? `${file}:L${syms[0].startLine}-L${syms[0].endLine}` : `${file}:L1-L${Math.min(40, loc)}`
      const score = (inDegree.get(file) ?? 0) * 10 + syms.length + (focus.has(file) ? 50 : 0)
      return { file, loc, inDegree: inDegree.get(file) ?? 0, exportedSymbols: syms.length, span: topSpan, score }
    })
    .sort((a, b) => b.score - a.score)

  const budgeted = enforceTokenBudget(
    ranked,
    maxTokens,
    (r) => `[${r.span}] in=${r.inDegree} exports=${r.exportedSymbols} loc=${r.loc}`,
  )
  return {
    action: "overview" as const,
    hubs: budgeted.kept,
    tokens: budgeted.tokens,
    maxTokens,
    truncated: budgeted.truncated,
    rendered: budgeted.text,
  }
}

export function intelImpact(index: RepoCodeIndex, opts: { readonly paths: readonly string[]; readonly maxTokens?: number }) {
  const maxTokens = opts.maxTokens ?? 600
  if (!Array.isArray(opts?.paths) || opts.paths.length === 0) {
    throw new IntelValidationError("INVALID_PARAMS", "impact", "paths must be a non-empty array")
  }
  const targets = new Set(opts.paths)
  const impactedTests = new Set<string>()
  for (const [testRel, imports] of index.testImports.entries()) {
    if (imports.some((imp) => targets.has(imp))) {
      impactedTests.add(testRel)
    }
  }
  for (const target of targets) {
    const stem = path.basename(target, path.extname(target))
    for (const testRel of index.testImports.keys()) {
      if (testRel.includes(stem)) impactedTests.add(testRel)
    }
  }
  const coChanged: Array<{ readonly path: string; readonly commits: number }> = []
  for (const target of targets) {
    const neighbors = index.coChangeCounts.get(target)
    if (!neighbors) continue
    for (const [peer, commits] of neighbors.entries()) {
      if (!targets.has(peer)) coChanged.push({ path: peer, commits })
    }
  }
  coChanged.sort((a, b) => b.commits - a.commits)
  const rows = [
    ...[...impactedTests].map((t) => ({ kind: "test" as const, path: t, score: 100 })),
    ...coChanged.slice(0, 8).map((c) => ({ kind: "cochange" as const, path: c.path, score: c.commits })),
  ]
  const budgeted = enforceTokenBudget(rows, maxTokens, (r) => `${r.kind}: ${r.path} (weight=${r.score})`)
  return {
    action: "impact" as const,
    impactedTests: [...impactedTests],
    coChanged: coChanged.slice(0, 8),
    tokens: budgeted.tokens,
    maxTokens,
    truncated: budgeted.truncated,
    rendered: budgeted.text,
  }
}

export function intelSimilar(index: RepoCodeIndex, opts: { readonly symbolName: string; readonly maxTokens?: number }) {
  const maxTokens = opts.maxTokens ?? 600
  if (!opts?.symbolName || typeof opts.symbolName !== "string") {
    throw new IntelValidationError("INVALID_PARAMS", "similar", "symbolName is required")
  }
  const matches = index.symbols.filter((s) => s.name === opts.symbolName)
  const seed = matches[0]
  if (!seed) {
    return {
      action: "similar" as const,
      matches: [],
      tokens: 0,
      maxTokens,
      truncated: false,
      rendered: "",
    }
  }
  const scored = index.symbols
    .filter((s) => !(s.path === seed.path && s.startLine === seed.startLine))
    .map((s) => ({
      name: s.name,
      path: s.path,
      span: `${s.path}:L${s.startLine}-L${s.endLine}`,
      similarity: Number(jaccardSimilarity(seed.normalizedTokens, s.normalizedTokens).toFixed(3)),
    }))
    .filter((m) => m.name === opts.symbolName || m.similarity >= 0.65)
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, 5)

  const allMatches = [
    { name: seed.name, path: seed.path, span: `${seed.path}:L${seed.startLine}-L${seed.endLine}`, similarity: 1 },
    ...scored,
  ]
  const budgeted = enforceTokenBudget(
    allMatches,
    maxTokens,
    (m) => `[${m.span}] ${m.name} sim=${m.similarity}`,
  )
  return {
    action: "similar" as const,
    matches: budgeted.kept,
    tokens: budgeted.tokens,
    maxTokens,
    truncated: budgeted.truncated,
    rendered: budgeted.text,
  }
}

export function intelDrift(index: RepoCodeIndex, opts?: { readonly maxTokens?: number }) {
  const maxTokens = opts?.maxTokens ?? 600
  const monoliths = [...index.fileLines.entries()]
    .filter(([, loc]) => loc > 1000)
    .map(([file, loc]) => ({ kind: "monolith_gt_1000_loc" as const, file, loc }))
    .sort((a, b) => b.loc - a.loc)

  const boundaryViolations: Array<{ readonly kind: "tui_imports_sqlite"; readonly file: string; readonly loc: number }> = []
  for (const [file, imports] of index.fileImports.entries()) {
    if (file.startsWith("src/tui/") && imports.includes("bun:sqlite")) {
      boundaryViolations.push({ kind: "tui_imports_sqlite", file, loc: index.fileLines.get(file) ?? 0 })
    }
  }

  const findings = [...boundaryViolations, ...monoliths]
  const budgeted = enforceTokenBudget(findings, maxTokens, (f) => `[${f.kind}] ${f.file} (${f.loc} LOC)`)
  return {
    action: "drift" as const,
    monolithCount: monoliths.length,
    boundaryViolationCount: boundaryViolations.length,
    findings: budgeted.kept,
    tokens: budgeted.tokens,
    maxTokens,
    truncated: budgeted.truncated,
    rendered: budgeted.text,
  }
}

export function dispatchIntelAction(
  action: string,
  params: Record<string, unknown>,
  index: RepoCodeIndex,
) {
  switch (action) {
    case "overview":
      return intelOverview(index, params as { focusPaths?: string[]; maxTokens?: number })
    case "impact":
      return intelImpact(index, params as { paths: string[]; maxTokens?: number })
    case "similar":
      return intelSimilar(index, params as { symbolName: string; maxTokens?: number })
    case "drift":
      return intelDrift(index, params as { maxTokens?: number })
    default:
      throw new IntelValidationError(
        "UNKNOWN_ACTION",
        action,
        `Unknown intel action "${action}". Expected one of: overview, impact, similar, drift`,
      )
  }
}

export function formatJitReadFooter(filePath: string, truncated: boolean, index: RepoCodeIndex): string {
  if (!truncated) return ""
  const syms = index.symbols
    .filter((s) => s.path === filePath)
    .slice(0, 5)
    .map((s) => `${s.name}[L${s.startLine}-L${s.endLine}]`)
  const topCoChange = [...(index.coChangeCounts.get(filePath)?.entries() ?? [])]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([p, c]) => `${p}(${c})`)
  const lines = [
    "--- [substrate.jit-skeleton] ---",
    `symbols: ${syms.join(", ") || "none"}`,
    `cochange: ${topCoChange.join(", ") || "none"}`,
  ]
  let footer = lines.join("\n")
  if (estimateTokens(footer) > 180) {
    footer = footer.slice(0, 180 * 4)
  }
  return footer
}

export function verifyCloseoutReceipt(
  receipt: CloseoutReceipt,
  current: CurrentRepoVerificationState,
): CloseoutGateResult {
  if (receipt.worktree_tree_sha !== current.worktree_tree_sha) {
    return {
      ok: false,
      reason: "stale_tree",
      details: `Receipt tree ${receipt.worktree_tree_sha} != current ${current.worktree_tree_sha}`,
    }
  }
  if (receipt.exit_code !== 0) {
    return { ok: false, reason: "nonzero_exit", details: `Test run exited with ${receipt.exit_code}` }
  }
  if (receipt.req_anchors.length === 0) {
    return { ok: false, reason: "missing_req_anchors", details: "Closeout requires at least one REQ-* anchor" }
  }
  for (const [file, hash] of Object.entries(receipt.test_files_sha256)) {
    if (current.current_test_hashes[file] !== hash) {
      return {
        ok: false,
        reason: "test_tampered",
        details: `Test file ${file} changed after verification receipt`,
      }
    }
  }
  return { ok: true, reason: "verified", details: "Closeout receipt matches live tree and test hashes" }
}
