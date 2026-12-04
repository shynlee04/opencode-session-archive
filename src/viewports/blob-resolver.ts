import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { estimateTokens, sha256Hex } from "../archive/primitives.ts"
import { writeBlobAtomic } from "../spine/blob-sink.ts"

const SKILL_NAME_RE = /name="([^"]+)"/
const CONTINUATION_HANDLE_RE = /^(?:blob:)?([0-9a-f]{8,64})(?:@L(\d+)(?::C(\d+))?(?:-L(\d+))?)?(?:\?q=([^#]+))?$/i

export const DELEGATION_TOOLS: ReadonlySet<string> = new Set(["subagent", "task", "delegate-devin", "hivemind-delegate"])
export const FRESH_STATUS = "FRESH — DO NOT REREAD" as const
export const STALE_STATUS = "STALE (modified since read/review — re-verify slice)" as const
export const ACTIVE_SKILL_STATUS = "ACTIVE — DO NOT RE-INVOKE" as const
export const ACTIVE_SKILL_BREADCRUMB_STATUS = "ACTIVE IN MANIFEST — DO NOT RE-INVOKE" as const

export type FreshnessStatus =
  | typeof FRESH_STATUS
  | typeof STALE_STATUS
  | "STALE"
  | `SLICE L${number}-L${number} of ${number | "?"} — FRESH SLICE`
  | string

export type BreadcrumbStatus = FreshnessStatus | typeof ACTIVE_SKILL_BREADCRUMB_STATUS | typeof ACTIVE_SKILL_STATUS

export interface FactBreadcrumb {
  readonly callId: string
  readonly messageId: string
  readonly tool: string
  readonly target: string
  readonly lineRange: string | null
  readonly originalChars: number
  readonly blobSha256: string
  readonly blobRef: string
  readonly summary: string
  readonly status: BreadcrumbStatus
  readonly rendered: string
}

interface BlobAddress {
  readonly sha256: string
  readonly blobRef: string
  readonly relPath: string
}

export interface PendingBlobRecord extends BlobAddress {
  readonly content: string
  readonly byteLen: number
}

export interface BlobSinkResult extends BlobAddress {
  readonly writtenToDisk: boolean
  readonly queued: boolean
}

export interface BlobFlushResult {
  readonly written: number
  readonly reused: number
  readonly relPaths: readonly string[]
}

export interface BlobStoreOptions {
  readonly blobDir?: string
  readonly archiveDir?: string
  readonly readOnlyArchiveDir?: string | null
  /** @deprecated Retired in CTL0-05 (REQ-CTL-02); only `true` is accepted during transition. */
  readonly persistToDisk?: true
}

export interface ResolveBlobOptions {
  readonly startLine?: number
  readonly endLine?: number
  readonly startOffset?: number
  readonly query?: string
  readonly maxTokens?: number
  readonly contextLines?: number
}

export interface ResolvedBlobContinuation {
  readonly blobRef: string
  readonly sha256: string
  readonly nextStartLine: number
  readonly nextCharOffset?: number
  readonly endLine: number
  readonly remainingLines: number
  readonly query?: string
}

export interface ResolvedBlobResult {
  readonly blobRef: string
  readonly sha256: string
  readonly content: string
  readonly slice: string
  readonly startLine: number
  readonly endLine: number
  readonly totalLines: number
  readonly tokens: number
  readonly maxTokens: number | null
  readonly truncated: boolean
  readonly matchCount: number | null
  readonly query: string | null
  readonly continuationHandle: string | null
  readonly continuation: ResolvedBlobContinuation | null
}

export interface ParsedBlobContinuationHandle {
  readonly shaOrPrefix: string
  readonly startLine?: number
  readonly startOffset?: number
  readonly endLine?: number
  readonly query?: string
}

export function normalizeExplicitLineRange(lineRange: string, startLine?: number, endLine?: number, totalLines?: number | null): string {
  if (lineRange === "all" || lineRange === "#all" || lineRange.trim().length === 0) {
    const start = startLine ?? 1
    return `L${start}-L${Math.max(start, endLine ?? totalLines ?? 1)}`
  }
  return lineRange.startsWith("#") ? lineRange.slice(1) : lineRange
}

export function extractReadLineRange(input: Record<string, any>, outputText: string): string {
  const headerMatch = /^Read file [^\n]+, lines (\d+)-(\d+)/.exec(outputText)
  if (headerMatch) return `L${headerMatch[1]}-L${headerMatch[2]}`
  const start = typeof input.offset === "number" && input.offset > 0 ? input.offset : 1
  const lineMatches = [...outputText.matchAll(/^(\d+):/gm)]
  if (lineMatches.length > 0) return `L${lineMatches[0]![1]!}-L${lineMatches[lineMatches.length - 1]![1]!}`
  if (typeof input.limit === "number" && input.limit > 0) return `L${start}-L${start + input.limit - 1}`
  return `L${start}-L${start + Math.max(1, outputText.split("\n").length) - 1}`
}

export function summarizeReadOutput(filePath: string, outputText: string): string {
  const rawLines = outputText.split("\n")
  const slice = /^Read file [^\n]+/.test(rawLines[0] ?? "") ? rawLines.slice(1, 80) : rawLines.slice(0, 80)
  const lines = slice.map((l) => l.replace(/^\d+:\s?/, "").trim()).filter((l) => l.length > 0 && l !== "---")
  if (/\.(ts|tsx|js|mjs|cjs)$/.test(filePath)) {
    const exportsFound: string[] = []
    for (const line of lines) {
      const m = /^export\s+(?:async\s+)?(?:function|class|interface|type|const|enum)\s+([A-Za-z0-9_]+)/.exec(line)
      if (m && !exportsFound.includes(m[1]!)) exportsFound.push(m[1]!)
      if (exportsFound.length >= 4) break
    }
    if (exportsFound.length > 0) return `exports: ${exportsFound.join(", ")}`
    const testMatch = lines.find((l) => /^(?:describe|test|it)\(["'`]/.test(l))
    if (testMatch) return testMatch.slice(0, 96)
  }
  const heading = lines.find((l) => /^#{1,3}\s+/.test(l))
  if (heading) return heading.replace(/^#{1,3}\s+/, "").slice(0, 96)
  return (lines.find((l) => !l.startsWith("import ") && !l.startsWith("//")) ?? lines[0] ?? "file slice").slice(0, 96)
}

export function summarizeSkillOutput(skillName: string, outputText: string): string {
  const first = outputText
    .replace(/<\/?skill_content[^>]*>/g, "")
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length > 0 && !/^(?:#|---|name:|description:)/.test(l))
  return (first ?? `Loaded ${skillName} guidance`).slice(0, 96)
}

export function summarizeToolOutput(tool: string, _input: Record<string, any>, outputText: string): string {
  const trimmed = outputText.trim()
  if (trimmed.length === 0) return "empty output"
  if (tool === "grep") return (trimmed.split("\n")[0] ?? "grep results").slice(0, 96)
  if (tool === "glob") {
    const lines = trimmed.split("\n").filter((l) => l.trim().length > 0)
    return `${lines.length} paths matched (${lines[0]?.split("/").pop() ?? "files"})`.slice(0, 96)
  }
  if (tool === "patch" || tool === "write" || tool === "edit") return trimmed.replace(/\s+/g, " ").slice(0, 96)
  return trimmed.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 2).join(" · ").slice(0, 96)
}

export function extractTargetLabel(tool: string, input: Record<string, any>, outputText: string): string {
  if (tool === "read" || tool === "write" || tool === "edit") return String(input.path ?? input.filePath ?? "unknown")
  if (tool === "skill") {
    const fromInput = input.id ?? input.name ?? input.skill
    return typeof fromInput === "string" && fromInput.length > 0 ? fromInput : (SKILL_NAME_RE.exec(outputText)?.[1] ?? "unknown")
  }
  if (tool === "grep" || tool === "glob") {
    return `${String(input.pattern ?? "")}${input.path ? ` in ${String(input.path)}` : ""}`.trim().slice(0, 80) || tool
  }
  if (tool === "shell" || tool === "bash" || tool === "execute") {
    const raw = String(tool === "execute" ? (input.code ?? "") : (input.command ?? "")).replace(/\s+/g, " ").trim()
    return raw.length > 64 ? `${raw.slice(0, 64)}…` : raw || tool
  }
  if (tool === "patch") {
    const files = [...String(input.patchText ?? "").matchAll(/\*\*\* (?:Add|Update|Delete) File: ([^\n]+)/g)].map((m) => m[1]!.trim())
    return files.join(", ").slice(0, 80) || "patch"
  }
  return String(input.description ?? input.agent ?? input.path ?? tool).slice(0, 64)
}

export function formatFactBreadcrumb(params: Omit<FactBreadcrumb, "blobRef" | "rendered">): FactBreadcrumb {
  const shortSha = params.blobSha256.slice(0, 12)
  const blobRef = `blob:${shortSha}`
  const target =
    params.tool === "read" && params.lineRange && !params.target.includes("#L")
      ? `${params.target}#${params.lineRange}`
      : params.target
  const resolveCall = `substrate.viewport({ action: "resolve", blob: "${shortSha}" })`
  const rendered = `[Pruned ${params.tool} ${target} (${params.originalChars} chars) -> ${blobRef} | ${params.summary} | status: ${params.status}; call ${resolveCall} if exact lines needed]`
  return { ...params, blobRef, rendered }
}

export function extractShellCatSlices(command: string, outputText: string): readonly { readonly path: string; readonly content: string }[] {
  const catPaths: string[] = []
  for (const m of command.matchAll(/\bcat\s+([^\s;|&"']+)/g)) {
    const p = m[1]!.trim()
    if (!p.startsWith("-") && !p.startsWith("$") && (p.includes("/") || p.includes("."))) catPaths.push(p)
  }
  for (const m of command.matchAll(/for\s+\w+\s+in\s+([^\n;]+);\s*do\s+if\s+test\s+-f[\s\S]*?cat\s+"?\$\w+"?/g)) {
    const candidate = m[1]!.trim().split(/\s+/)[0]
    if (candidate) catPaths.push(candidate)
  }
  if (catPaths.length === 0) return []
  const sections = outputText.split(/\n(?=--- [A-Z0-9 _-]+ ---\n)/)
  return catPaths.map((rawPath) => {
    const base = (rawPath.split("/").pop() ?? rawPath).replace(/\.md$/, "").toLowerCase()
    const content = sections.find((sec) => sec.includes(rawPath)) ?? sections.find((sec) => sec.toLowerCase().includes(base)) ?? outputText
    return { path: rawPath, content }
  })
}

export function extractPatchFiles(patchText: string): readonly { readonly operation: "add" | "update"; readonly path: string; readonly hunkText: string }[] {
  const results: { operation: "add" | "update"; path: string; hunkText: string }[] = []
  for (const chunk of patchText.split(/(?=\*\*\* (?:Add|Update) File: )/)) {
    const m = /^\*\*\* (Add|Update) File: ([^\n]+)\n([\s\S]*)/.exec(chunk)
    if (m) results.push({ operation: m[1] === "Add" ? "add" : "update", path: m[2]!.trim(), hunkText: chunk.trim() })
  }
  return results
}

function writeAtomicToBlobDir(blobDir: string, archiveDir: string | null, sha256: string, content: string): boolean {
  if (archiveDir && resolve(join(archiveDir, "blobs")) === resolve(blobDir)) {
    return writeBlobAtomic(archiveDir, content).written
  }
  const bytes = Buffer.from(content, "utf8")
  const target = join(blobDir, `${sha256}.txt`)
  if (existsSync(target) && readFileSync(target).equals(bytes)) return false
  mkdirSync(blobDir, { recursive: true })
  const tmp = `${target}.tmp.${process.pid}.${Date.now()}.${randomBytes(4).toString("hex")}`
  try {
    writeFileSync(tmp, bytes)
    renameSync(tmp, target)
    return true
  } catch (err) {
    try { if (existsSync(tmp)) unlinkSync(tmp) } catch {}
    throw err
  }
}

export class BlobStore {
  readonly blobDir: string | null
  readonly archiveDir: string | null
  readonly readOnlyArchiveDir: string | null
  private readonly memoryBlobs = new Map<string, string>()
  private readonly prefixIndex = new Map<string, string>()
  private readonly pendingBlobs = new Map<string, PendingBlobRecord>()
  private readonly persistedShas = new Set<string>()
  private writtenCount = 0
  private reusedCount = 0

  constructor(options: BlobStoreOptions = {}) {
    if ((options as Record<string, unknown>).persistToDisk === false) {
      throw new RangeError("BlobStore persistToDisk: false is retired (REQ-CTL-02); pruned blobs must persist or queue for flush")
    }
    this.blobDir = options.blobDir ?? (options.archiveDir ? join(options.archiveDir, "blobs") : null)
    this.archiveDir = options.archiveDir ?? (this.blobDir && basename(this.blobDir) === "blobs" ? dirname(this.blobDir) : null)
    this.readOnlyArchiveDir = options.readOnlyArchiveDir ?? null
  }

  private remember(content: string): BlobAddress {
    const sha256 = sha256Hex(content)
    const short = sha256.slice(0, 12)
    this.prefixIndex.set(short, sha256)
    this.memoryBlobs.set(sha256, content)
    return { sha256, blobRef: `blob:${short}`, relPath: `blobs/${sha256}.txt` }
  }

  private searchDirs(): readonly string[] {
    return [this.blobDir, this.readOnlyArchiveDir ? join(this.readOnlyArchiveDir, "blobs") : null].filter((d): d is string => Boolean(d))
  }

  private persistBlob(blobDir: string, archiveDir: string | null, sha256: string, content: string): boolean {
    const wrote = writeAtomicToBlobDir(blobDir, archiveDir, sha256, content)
    this.persistedShas.add(sha256)
    this.pendingBlobs.delete(sha256)
    if (wrote) this.writtenCount += 1
    else this.reusedCount += 1
    return wrote
  }

  /** Zero-disk-I/O sink for synchronous context hooks: queues content-addressed records for outbox/explicit flush. */
  sinkDeferred(content: string): BlobSinkResult {
    const addr = this.remember(content)
    if (this.persistedShas.has(addr.sha256) || this.pendingBlobs.has(addr.sha256)) {
      this.reusedCount += 1
      return { ...addr, writtenToDisk: false, queued: this.pendingBlobs.has(addr.sha256) }
    }
    this.pendingBlobs.set(addr.sha256, { ...addr, content, byteLen: Buffer.byteLength(content, "utf8") })
    return { ...addr, writtenToDisk: false, queued: true }
  }

  sink(content: string): BlobSinkResult {
    if (!this.blobDir) return this.sinkDeferred(content)
    const addr = this.remember(content)
    if (this.persistedShas.has(addr.sha256)) {
      this.reusedCount += 1
      return { ...addr, writtenToDisk: false, queued: false }
    }
    return { ...addr, writtenToDisk: this.persistBlob(this.blobDir, this.archiveDir, addr.sha256, content), queued: false }
  }

  getPendingBlobs = (): readonly PendingBlobRecord[] => [...this.pendingBlobs.values()]

  drainPendingBlobs(): readonly PendingBlobRecord[] {
    const items = [...this.pendingBlobs.values()]
    this.pendingBlobs.clear()
    return items
  }

  flushPendingBlobs(targetArchiveDir?: string): BlobFlushResult {
    const effArchiveDir = targetArchiveDir ?? this.archiveDir
    const effBlobDir = targetArchiveDir ? join(targetArchiveDir, "blobs") : this.blobDir
    if (!effBlobDir) throw new Error("BlobStore.flushPendingBlobs requires a configured blobDir/archiveDir or targetArchiveDir")
    const relPaths: string[] = []
    let written = 0
    let reused = 0
    for (const rec of [...this.pendingBlobs.values()]) {
      if (this.persistBlob(effBlobDir, effArchiveDir, rec.sha256, rec.content)) {
        written += 1
        relPaths.push(rec.relPath)
      } else reused += 1
    }
    return { written, reused, relPaths }
  }

  registerExistingSha(sha256: string, content?: string): string {
    const short = sha256.slice(0, 12)
    this.prefixIndex.set(short, sha256)
    if (content !== undefined && !this.memoryBlobs.has(sha256)) this.memoryBlobs.set(sha256, content)
    return `blob:${short}`
  }

  resolveWithSha(blobRefOrSha: string): { readonly sha256: string; readonly content: string } | null {
    const raw = parseBlobContinuationHandle(blobRefOrSha).shaOrPrefix
    const fullSha = this.prefixIndex.get(raw) ?? (raw.length === 64 ? raw : this.findMatchingDiskSha(raw))
    if (!fullSha) return null
    const inMem = this.memoryBlobs.get(fullSha)
    if (inMem !== undefined) return { sha256: fullSha, content: inMem }
    for (const dir of this.searchDirs()) {
      const candidate = join(dir, `${fullSha}.txt`)
      if (!existsSync(candidate)) continue
      const txt = readFileSync(candidate, "utf8")
      this.memoryBlobs.set(fullSha, txt)
      this.persistedShas.add(fullSha)
      return { sha256: fullSha, content: txt }
    }
    return null
  }

  resolve = (blobRefOrSha: string): string | null => this.resolveWithSha(blobRefOrSha)?.content ?? null

  private findMatchingDiskSha(prefix: string): string | null {
    for (const [short, full] of this.prefixIndex.entries()) {
      if (short.startsWith(prefix) || full.startsWith(prefix)) return full
    }
    for (const dir of this.searchDirs()) {
      if (!existsSync(dir)) continue
      const match = readdirSync(dir).find((f) => f.startsWith(prefix) && f.endsWith(".txt"))
      if (match) {
        const full = match.slice(0, -4)
        this.prefixIndex.set(full.slice(0, 12), full)
        return full
      }
    }
    return null
  }

  stats = () => ({ written: this.writtenCount, reused: this.reusedCount, pending: this.pendingBlobs.size })
}

export function parseBlobContinuationHandle(refOrHandle: string): ParsedBlobContinuationHandle {
  const trimmed = refOrHandle.trim()
  const m = CONTINUATION_HANDLE_RE.exec(trimmed)
  if (!m) return { shaOrPrefix: trimmed.startsWith("blob:") ? trimmed.slice(5) : trimmed }
  let query: string | undefined
  if (m[5]) {
    try { query = decodeURIComponent(m[5]) } catch { query = m[5] }
  }
  return {
    shaOrPrefix: m[1]!.toLowerCase(),
    startLine: m[2] ? Number.parseInt(m[2], 10) : undefined,
    startOffset: m[3] ? Number.parseInt(m[3], 10) : undefined,
    endLine: m[4] ? Number.parseInt(m[4], 10) : undefined,
    query,
  }
}

type QueryMatchFinder = (line: string) => { readonly index: number; readonly length: number } | null

function parseBoundedInt(value: number | undefined, name: string, min: number): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "number" || !Number.isFinite(value) || Math.floor(value) < min) {
    throw new RangeError(`resolveBlob ${name} must be a finite number >= ${min} (received ${String(value)})`)
  }
  return Math.floor(value)
}

function createQueryMatchFinder(query: string): QueryMatchFinder {
  try {
    const re = new RegExp(query, "i")
    return (line) => {
      const m = re.exec(line)
      return m ? { index: m.index, length: m[0].length } : null
    }
  } catch {
    const lower = query.toLowerCase()
    return (line) => {
      const index = line.toLowerCase().indexOf(lower)
      return index >= 0 ? { index, length: lower.length } : null
    }
  }
}

function clipSingleLineToChars(line: string, budgetChars: number, findMatch: QueryMatchFinder | null, prefixLen = 0) {
  if (line.length <= budgetChars) return { text: line, windowEnd: line.length }
  if (budgetChars <= 1) return { text: line.slice(0, Math.max(0, budgetChars)), windowEnd: Math.max(0, budgetChars) }
  const bodyMatch = findMatch?.(prefixLen > 0 ? line.slice(prefixLen) : line)
  if (bodyMatch && bodyMatch.index + prefixLen + bodyMatch.length > budgetChars - 1) {
    const index = bodyMatch.index + prefixLen
    if (index === 0) return { text: `${line.slice(0, budgetChars - 1)}…`, windowEnd: budgetChars - 1 }
    if (budgetChars === 2) return { text: `…${line.slice(index, index + 1)}`, windowEnd: index + 1 }
    const inner = budgetChars - 2
    const start = Math.max(1, index - Math.max(0, Math.floor((inner - bodyMatch.length) / 2)))
    const end = start + inner
    if (line.length - index <= budgetChars - 1 || end >= line.length) {
      return { text: `…${line.slice(Math.max(1, line.length - (budgetChars - 1)))}`, windowEnd: line.length }
    }
    return { text: `…${line.slice(start, end)}…`, windowEnd: end }
  }
  return { text: `${line.slice(0, budgetChars - 1)}…`, windowEnd: budgetChars - 1 }
}

interface NumberedRow {
  readonly lineNo: number
  readonly text: string
  readonly baseCharOffset: number
  readonly prefixLen: number
}

function buildQueryRows(
  lines: readonly string[],
  range: { readonly startLine: number; readonly endLine: number; readonly startOffset: number },
  findMatch: QueryMatchFinder,
  requestedContextLines: number | undefined,
  budgetChars: number,
): { readonly rows: readonly NumberedRow[]; readonly matchCount: number } {
  const startIdx = range.startLine - 1
  const endIdx = range.endLine - 1
  const sliceAt = (i: number) => (i === startIdx && range.startOffset > 0 ? (lines[i] ?? "").slice(range.startOffset) : (lines[i] ?? ""))
  const matchIndices: number[] = []
  for (let i = startIdx; i <= endIdx; i++) if (findMatch(sliceAt(i)) !== null) matchIndices.push(i)
  if (matchIndices.length === 0) return { rows: [], matchCount: 0 }

  // Shrink leading context under tight maxTokens so the first actual match is never starved out.
  let ctx = requestedContextLines ?? 2
  if (requestedContextLines === undefined && Number.isFinite(budgetChars)) {
    const first = matchIndices[0]!
    while (ctx > 0) {
      const leadStart = Math.max(startIdx, first - ctx)
      let leadChars = 0
      for (let i = leadStart; i <= first; i++) leadChars += (i > leadStart ? 1 : 0) + `L${i + 1}: ${sliceAt(i)}`.length
      if (leadChars <= budgetChars) break
      ctx -= 1
    }
  }
  const included = new Set<number>()
  for (const idx of matchIndices) {
    for (let c = Math.max(startIdx, idx - ctx); c <= Math.min(endIdx, idx + ctx); c++) included.add(c)
  }
  const rows: NumberedRow[] = []
  let prevIdx = -2
  for (const idx of [...included].sort((a, b) => a - b)) {
    if (prevIdx >= 0 && idx > prevIdx + 1) rows.push({ lineNo: idx, text: "…", baseCharOffset: 0, prefixLen: 0 })
    const prefix = `L${idx + 1}: `
    rows.push({ lineNo: idx + 1, text: `${prefix}${sliceAt(idx)}`, baseCharOffset: idx === startIdx ? range.startOffset : 0, prefixLen: prefix.length })
    prevIdx = idx
  }
  return { rows, matchCount: matchIndices.length }
}

export function resolveBlobContent(resolved: { readonly sha256: string; readonly content: string }, options: ResolveBlobOptions = {}): ResolvedBlobResult {
  const maxTokens = parseBoundedInt(options.maxTokens, "maxTokens", 1) ?? null
  const startOffset = parseBoundedInt(options.startOffset, "startOffset", 0) ?? 0
  const validatedContext = parseBoundedInt(options.contextLines, "contextLines", 0)
  const budgetChars = maxTokens !== null ? maxTokens * 4 : Number.POSITIVE_INFINITY
  const shortSha = resolved.sha256.slice(0, 12)
  const blobRef = `blob:${shortSha}`
  const lines = resolved.content.split("\n")
  const totalLines = lines.length
  const startLine = Math.min(totalLines, parseBoundedInt(options.startLine, "startLine", 1) ?? 1)
  const endLine = Math.max(startLine, Math.min(totalLines, parseBoundedInt(options.endLine, "endLine", 1) ?? totalLines))
  const query = typeof options.query === "string" && options.query.trim().length > 0 ? options.query.trim() : null
  const findMatch = query ? createQueryMatchFinder(query) : null

  const finish = (slice: string, effEnd: number, truncated: boolean, matchCount: number | null, continuation: ResolvedBlobContinuation | null): ResolvedBlobResult => {
    const cSuffix = continuation?.nextCharOffset !== undefined ? `:C${continuation.nextCharOffset}` : ""
    const qSuffix = query ? `?q=${encodeURIComponent(query)}` : ""
    const continuationHandle = continuation ? `blob:${shortSha}@L${continuation.nextStartLine}${cSuffix}-L${continuation.endLine}${qSuffix}` : null
    return {
      blobRef, sha256: resolved.sha256, content: resolved.content, slice, startLine, endLine: effEnd, totalLines,
      tokens: estimateTokens(slice), maxTokens, truncated, matchCount, query, continuationHandle, continuation,
    }
  }

  let candidateRows: readonly NumberedRow[]
  let matchCount: number | null = null
  if (query && findMatch) {
    const filtered = buildQueryRows(lines, { startLine, endLine, startOffset }, findMatch, validatedContext, budgetChars)
    matchCount = filtered.matchCount
    if (filtered.matchCount === 0) {
      const msg = `No matches for "${query}" in ${blobRef} (lines ${startLine}-${endLine} of ${totalLines}).`
      return finish(maxTokens !== null ? clipSingleLineToChars(msg, budgetChars, null).text : msg, endLine, false, 0, null)
    }
    candidateRows = filtered.rows
  } else {
    candidateRows = lines.slice(startLine - 1, endLine).map((raw, idx) => ({
      lineNo: startLine + idx, text: idx === 0 && startOffset > 0 ? raw.slice(startOffset) : raw, baseCharOffset: idx === 0 ? startOffset : 0, prefixLen: 0,
    }))
  }

  const fullText = candidateRows.map((r) => r.text).join("\n")
  if (fullText.length <= budgetChars) return finish(fullText, endLine, false, matchCount, null)

  const keptTexts: string[] = []
  let usedChars = 0
  let lastEmittedLine = startLine
  let clipped: { readonly row: NumberedRow; readonly windowEnd: number } | null = null
  let emittedRows = 0
  for (let i = 0; i < candidateRows.length; i++) {
    const row = candidateRows[i]!
    const sep = keptTexts.length === 0 ? 0 : 1
    if (usedChars + sep + row.text.length <= budgetChars) {
      keptTexts.push(row.text)
      usedChars += sep + row.text.length
      if (row.text !== "…") lastEmittedLine = row.lineNo
      emittedRows = i + 1
      continue
    }
    if (keptTexts.length === 0) {
      const cut = clipSingleLineToChars(row.text, budgetChars, findMatch, row.prefixLen)
      keptTexts.push(cut.text)
      lastEmittedLine = row.lineNo
      clipped = { row, windowEnd: cut.windowEnd }
      emittedRows = i + 1
    }
    break
  }
  while (keptTexts.length > 0 && keptTexts[keptTexts.length - 1] === "…") keptTexts.pop()

  let continuation: ResolvedBlobContinuation | null = null
  if (clipped) {
    const rawSlice = clipped.row.prefixLen > 0 ? clipped.row.text.slice(clipped.row.prefixLen) : clipped.row.text
    const rawWindowEnd = Math.max(0, clipped.windowEnd - clipped.row.prefixLen)
    if (rawWindowEnd > 0 && rawWindowEnd < rawSlice.length && (!findMatch || findMatch(rawSlice.slice(rawWindowEnd)) !== null)) {
      continuation = {
        blobRef, sha256: resolved.sha256, nextStartLine: clipped.row.lineNo, nextCharOffset: clipped.row.baseCharOffset + rawWindowEnd,
        endLine, remainingLines: Math.max(0, endLine - clipped.row.lineNo), ...(query ? { query } : {}),
      }
    }
  }
  if (!continuation && lastEmittedLine < endLine && candidateRows.slice(emittedRows).some((r) => r.text !== "…")) {
    continuation = { blobRef, sha256: resolved.sha256, nextStartLine: lastEmittedLine + 1, endLine, remainingLines: endLine - lastEmittedLine, ...(query ? { query } : {}) }
  }
  return finish(keptTexts.join("\n"), lastEmittedLine, true, matchCount, continuation)
}

export function resolveBlob(store: BlobStore, blobRefOrSha: string, options?: ResolveBlobOptions): ResolvedBlobResult | null {
  const parsed = parseBlobContinuationHandle(blobRefOrSha)
  const resolved = store.resolveWithSha(parsed.shaOrPrefix)
  if (!resolved) return null
  const inheritOffset = options?.startLine === undefined || options.startLine === parsed.startLine
  return resolveBlobContent(resolved, {
    startLine: options?.startLine ?? parsed.startLine,
    endLine: options?.endLine ?? parsed.endLine,
    startOffset: options?.startOffset ?? (inheritOffset ? parsed.startOffset : undefined),
    query: options?.query ?? parsed.query,
    maxTokens: options?.maxTokens,
    contextLines: options?.contextLines,
  })
}
