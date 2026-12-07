import { Database } from "bun:sqlite"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import {
  ValidationError,
  budgetPromptSection,
  buildEvidenceFirstHandoffManifest,
  estimateTokens,
  formatReceiptBadgeHuman,
  isExcludedNoisePath,
  sanitizeHumanMarkdown,
  sanitizeHumanText,
  scrubPortableText,
  type CoChangeEdgeRecord,
  type CompactionEpochRecord,
  type ForeignRunLinkRecord,
  type HandoffAttachmentRef,
  type HandoffBundleInput,
  type HandoffManifestResult,
  type LearnedPatternRecord,
  type LivingArtifactRecord,
  type ModuleNodeRecord,
  type ProjectRecord,
  type VerificationReceiptRecord,
  type WorkUnitRecord,
  type WorkingTreeDeltaRecord,
  type WorktreeRecord,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import type {
  HandoffBundleRecord,
  TaskDispatchRecord,
  TurnAnchorRecord,
  WorkflowLoopRecord,
  WorkstreamRecord,
} from "./queries-artifacts.ts"
import { isRealDirInsideRoot, isRealFileInsideRoot, resolveProjectViewDirName } from "./safe-read.ts"
import { resolveHivemindHome } from "./wal.ts"

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
export const DEFAULT_ATTACHMENT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

export interface MarkdownViewsSnapshot {
  readonly project: ProjectRecord
  readonly worktrees?: readonly WorktreeRecord[]
  readonly modules?: readonly ModuleNodeRecord[]
  readonly cochangeEdges?: readonly CoChangeEdgeRecord[]
  readonly livingArtifacts?: readonly LivingArtifactRecord[]
  readonly workstreams?: readonly WorkstreamRecord[]
  readonly workUnits?: readonly WorkUnitRecord[]
  readonly workflowLoops?: readonly WorkflowLoopRecord[]
  readonly turnAnchors?: readonly TurnAnchorRecord[]
  readonly taskDispatches?: readonly TaskDispatchRecord[]
  readonly handoffBundles?: readonly HandoffBundleRecord[]
  readonly handoffManifestInputs?: Readonly<Record<string, HandoffBundleInput>>
  readonly runs?: readonly {
    readonly run_id: string
    readonly harness: string
    readonly status: string
    readonly title: string
    readonly last_active_at?: number
    readonly last_event_at?: number
  }[]
  readonly foreignRunLinks?: readonly Pick<ForeignRunLinkRecord, "foreign_run_id">[]
  readonly epochs?: readonly CompactionEpochRecord[]
  readonly patterns?: readonly LearnedPatternRecord[]
  readonly decisions?: readonly { readonly retro_id: string; readonly kind: string; readonly summary: string }[]
  readonly receipts?: readonly VerificationReceiptRecord[]
  readonly deltas?: readonly WorkingTreeDeltaRecord[]
  readonly warmup?: WarmupViewInput | string
}

export interface WarmupViewInput {
  readonly mode?: "main" | "subagent"
  readonly role?: string
  readonly summaryMarkdown?: string
  readonly pulseLine?: string
  readonly relevantSessions?: readonly string[]
  readonly recentCommits?: readonly string[]
  readonly rejectedClaims?: readonly string[]
  readonly pitfalls?: readonly string[]
  readonly contracts?: readonly string[]
}

export interface WriteWarmupViewResult { readonly warmupPath: string; readonly relPath: string; readonly tokens: number }

export interface WriteMarkdownViewsOptions {
  readonly maxTokensPerView?: number
}

export interface WriteMarkdownViewsResult {
  readonly projectDir: string
  readonly filesWritten: readonly string[]
  readonly tokenCounts: Readonly<Record<string, number>>
}

export interface StoreAttachmentInput { readonly originalName: string; readonly mimeType?: string; readonly content?: Uint8Array | string; readonly sourcePath?: string; readonly nowMs?: number }
export interface StoredAttachmentResult extends HandoffAttachmentRef { readonly deduplicated: boolean; readonly scrubbed: boolean }
export interface PruneAttachmentsOptions { readonly db?: Database; readonly referencedSha256s?: ReadonlySet<string>; readonly referencedPaths?: ReadonlySet<string>; readonly nowMs?: number }
export interface PruneAttachmentsResult { readonly scanned: number; readonly removed: number; readonly kept: number; readonly freedBytes: number; readonly removedPaths: readonly string[] }
export interface WriteHandoffManifestResult { readonly manifestPath: string; readonly relPath: string; readonly tokens: number; readonly result: HandoffManifestResult }

const DEFAULT_VIEW_TOKEN_CAP = 450
const MAX_VIEW_TOKEN_CAP = 800

const TEXT_ATTACHMENT_EXTS = new Set([
  ".txt", ".md", ".markdown", ".json", ".jsonl", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
  ".yml", ".yaml", ".toml", ".csv", ".log", ".sh", ".zsh", ".bash", ".sql", ".py", ".rs", ".go",
  ".css", ".html", ".htm", ".xml", ".env", ".ini", ".cfg", ".conf", ".pbtxt", ".diff", ".patch",
])

const sanitizeViewText = (raw: string): string => sanitizeHumanText(scrubPortableText(raw, { allowSecretOnly: true }))
const sanitizeViewMarkdown = (raw: string): string => sanitizeHumanMarkdown(scrubPortableText(raw, { allowSecretOnly: true }))

function safeParseStringArray(rawJson: string): string[] {
  try {
    const parsed = JSON.parse(rawJson)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : []
  } catch {
    // intentional: malformed JSON array falls back to empty list
    return []
  }
}

function filterNoiseJsonPaths(rawJson: string, canonicalRoot: string, preserveRootDot = false): string {
  try {
    const parsed = JSON.parse(rawJson)
    if (!Array.isArray(parsed)) return rawJson
    return JSON.stringify(
      parsed.filter((item): item is string => {
        if (typeof item !== "string") return false
        return (preserveRootDot && item.trim() === ".") || !isExcludedNoisePath(item, canonicalRoot)
      }),
    )
  } catch {
    // intentional: non-JSON path strings fall back to sanitized text rendering
    return rawJson
  }
}

function slugifyFileSegment(raw: string, fallback = "item"): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "")
  return cleaned || fallback
}

const resolveWorkstreamFileSlug = (ws: Pick<WorkstreamRecord, "slug" | "workstream_id">) =>
  slugifyFileSegment(ws.slug, slugifyFileSegment(ws.workstream_id, "item"))

function toWorkstreamFromLegacyWorkUnit(wu: WorkUnitRecord): WorkstreamRecord {
  return {
    workstream_id: wu.work_unit_id,
    project_id: wu.project_id,
    parent_workstream_id: null,
    slug: wu.slug,
    title: wu.title,
    kind: wu.kind,
    external_ref: wu.external_ref,
    current_stage: "intake",
    status: wu.status,
    assignment_state: "confirmed",
    candidate_workstream_ids_json: "[]",
    branch: wu.branch,
    base_commit_sha: wu.base_commit_sha,
    latest_commit_sha: wu.latest_commit_sha,
    target_modules_json: wu.target_modules_json,
    staleness_verdict: "VALID",
    conflict_state: "NONE",
    started_at: wu.updated_at,
    ended_at: null,
    duration_ms: 0,
    last_active_at: wu.updated_at,
    updated_at: wu.updated_at,
  }
}

function resolveSnapshotWorkstreams(snapshot: MarkdownViewsSnapshot): readonly WorkstreamRecord[] {
  if (snapshot.workstreams && snapshot.workstreams.length > 0) return snapshot.workstreams
  if (snapshot.workUnits && snapshot.workUnits.length > 0) {
    return snapshot.workUnits.map(toWorkstreamFromLegacyWorkUnit)
  }
  return []
}

function sanitizeSafeFileStem(rawId: string, fallbackPrefix = "item"): string {
  const cleaned = rawId
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 80)
  return cleaned || `${fallbackPrefix}-${sha256Hex(rawId).slice(0, 8)}`
}

function extractRun8(runId: string): string {
  const match = /^run_[a-z0-9-]+_([0-9a-f]{8,})$/.exec(runId.trim().toLowerCase())
  return match ? match[1]!.slice(0, 8) : sha256Hex(runId).slice(0, 8)
}

export { resolveProjectViewDirName }

export function resolveProjectAttachmentsDir(homeDirInput: string | undefined, project: ProjectRecord): string {
  return path.join(resolveHivemindHome(homeDirInput), "projects", resolveProjectViewDirName(project), "attachments")
}

function writeFileAtomic(dstPath: string, content: string | Uint8Array): void {
  if (typeof content === "string" && existsSync(dstPath)) {
    try {
      if (readFileSync(dstPath, "utf8") === content) return
    } catch {
      // intentional: fall through to atomic rewrite when existing file cannot be read
    }
  }
  const dir = path.dirname(dstPath)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmpPath = path.join(dir, `.${path.basename(dstPath)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
  try {
    writeFileSync(tmpPath, content, typeof content === "string" ? { encoding: "utf8", mode: 0o600 } : { mode: 0o600 })
    renameSync(tmpPath, dstPath)
  } catch (error) {
    try {
      unlinkSync(tmpPath)
    } catch {
      // intentional: best-effort cleanup of temp file after atomic rename failure
    }
    throw error
  }
}

function renderBudgetedMarkdown(lines: string[], maxTokens: number): string {
  const raw = lines.join("\n").trim()
  const candidate = budgetPromptSection(raw, maxTokens).text
  const withNewline = candidate.endsWith("\n") ? candidate : `${candidate}\n`
  if (estimateTokens(withNewline) <= maxTokens) return withNewline
  const inner = budgetPromptSection(raw, Math.max(1, maxTokens - 1)).text
  return inner.endsWith("\n") ? inner : `${inner}\n`
}

function sanitizeAttachmentExt(originalName: string): string {
  const cleaned = path.extname(originalName.trim()).toLowerCase().replace(/[^.a-z0-9]/g, "")
  return cleaned.length >= 2 && cleaned.length <= 12 && cleaned.startsWith(".") ? cleaned : ".bin"
}

function isCleanUtf8WithoutNul(bytes: Uint8Array): boolean {
  if (bytes.byteLength === 0 || bytes.includes(0)) return false
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    return true
  } catch {
    return false
  }
}

function isTextAttachment(originalName: string, mimeType?: string | null): boolean {
  const mime = (mimeType ?? "").trim().toLowerCase()
  if (
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/javascript" ||
    mime === "application/typescript" ||
    mime === "application/xml" ||
    mime === "application/x-yaml"
  ) {
    return true
  }
  return TEXT_ATTACHMENT_EXTS.has(sanitizeAttachmentExt(originalName))
}

function touchFileMtime(filePath: string, nowSec: number): void {
  try {
    utimesSync(filePath, nowSec, nowSec)
  } catch {
    // intentional: best-effort LRU mtime update on attachment file
  }
}

export function storeContentAddressedAttachment(
  homeDirInput: string | undefined,
  project: ProjectRecord,
  input: StoreAttachmentInput,
): StoredAttachmentResult {
  const homeDir = resolveHivemindHome(homeDirInput)
  mkdirSync(homeDir, { recursive: true, mode: 0o700 })
  chmodSync(homeDir, 0o700)

  let rawBytes: Uint8Array
  if (input.content !== undefined) {
    rawBytes = typeof input.content === "string" ? new TextEncoder().encode(input.content) : input.content
  } else if (input.sourcePath) {
    const st = statSync(input.sourcePath)
    if (st.size > MAX_ATTACHMENT_BYTES) {
      throw new ValidationError(`Attachment "${input.originalName}" exceeds 10 MB limit (${st.size} bytes)`, "content")
    }
    rawBytes = new Uint8Array(readFileSync(input.sourcePath))
  } else {
    throw new ValidationError("Attachment requires either content or sourcePath", "content")
  }

  if (rawBytes.byteLength > MAX_ATTACHMENT_BYTES) {
    throw new ValidationError(`Attachment "${input.originalName}" exceeds 10 MB limit (${rawBytes.byteLength} bytes)`, "content")
  }

  let finalBytes = rawBytes
  let scrubbed = false
  const explicitText = isTextAttachment(input.originalName, input.mimeType)
  const sourceText = Boolean(input.sourcePath && isTextAttachment(path.basename(input.sourcePath), null))
  if (explicitText || sourceText || isCleanUtf8WithoutNul(rawBytes)) {
    const decoded = new TextDecoder("utf-8", { fatal: false }).decode(rawBytes)
    const cleanText = explicitText
      ? scrubPortableText(decoded)
      : scrubPortableText(decoded, { allowSecretOnly: true })
    scrubbed = cleanText !== decoded
    finalBytes = new TextEncoder().encode(cleanText)
    if (finalBytes.byteLength > MAX_ATTACHMENT_BYTES) {
      throw new ValidationError(`Scrubbed attachment "${input.originalName}" exceeds 10 MB limit`, "content")
    }
  }

  const sha256 = sha256Hex(finalBytes)
  const ext = sanitizeAttachmentExt(input.originalName)
  const durablePath = path.join(resolveProjectAttachmentsDir(homeDir, project), `${sha256}${ext}`)
  const nowSec = Math.floor((input.nowMs ?? Date.now()) / 1000)
  const baseRef = {
    sha256,
    originalName: path.basename(input.originalName.trim() || `${sha256}${ext}`),
    durablePath,
    ...(input.mimeType ? { mimeType: input.mimeType } : {}),
    bytes: finalBytes.byteLength,
    scrubbed,
  }

  if (existsSync(durablePath)) {
    touchFileMtime(durablePath, nowSec)
    return { ...baseRef, deduplicated: true }
  }
  writeFileAtomic(durablePath, finalBytes)
  touchFileMtime(durablePath, nowSec)
  return { ...baseRef, deduplicated: false }
}

function collectReferencedAttachmentsFromManifests(
  projectsDir: string,
  referencedShas: Set<string>,
  referencedShaPrefixes: Set<string>,
  referencedPaths: Set<string>,
): void {
  if (!existsSync(projectsDir)) return
  for (const projEntry of readdirSync(projectsDir, { withFileTypes: true })) {
    if (!projEntry.isDirectory()) continue
    const handoffsDir = path.join(projectsDir, projEntry.name, "handoffs")
    if (!existsSync(handoffsDir)) continue
    for (const hoEntry of readdirSync(handoffsDir, { withFileTypes: true })) {
      if (!hoEntry.isDirectory()) continue
      const manifestPath = path.join(handoffsDir, hoEntry.name, "MANIFEST.md")
      if (!existsSync(manifestPath)) continue
      const content = readFileSync(manifestPath, "utf8")
      for (const m of content.matchAll(/attachments\/([0-9a-f]{64})(?:\.[a-z0-9]+)?/gi)) referencedShas.add(m[1]!.toLowerCase())
      for (const m of content.matchAll(/sha256:\s*`?([0-9a-f]{12,64})`?/gi)) {
        const tok = m[1]!.toLowerCase()
        if (tok.length === 64) referencedShas.add(tok)
        else referencedShaPrefixes.add(tok)
      }
      for (const m of content.matchAll(/`([^`\n]*attachments[^`\n]+)`/gi)) referencedPaths.add(path.resolve(m[1]!))
    }
  }
}

function collectReferencedAttachmentsFromDb(db: Database, referencedShas: Set<string>, referencedPaths: Set<string>): void {
  const hbRows = db.query("SELECT attachments_json FROM handoff_bundle").all() as Array<{ attachments_json: string }>
  for (const row of hbRows) {
    try {
      const parsed = JSON.parse(row.attachments_json)
      if (!Array.isArray(parsed)) continue
      for (const item of parsed) {
        if (typeof item === "string") {
          referencedPaths.add(path.resolve(item))
        } else if (item && typeof item === "object") {
          const obj = item as { sha256?: unknown; durablePath?: unknown }
          if (typeof obj.sha256 === "string" && obj.sha256) referencedShas.add(obj.sha256.toLowerCase())
          if (typeof obj.durablePath === "string" && obj.durablePath) referencedPaths.add(path.resolve(obj.durablePath))
        }
      }
    } catch {
      // intentional: skip malformed attachments_json during GC scan
    }
  }
  const turnRows = db.query("SELECT attachment_refs_json FROM turn_anchor").all() as Array<{ attachment_refs_json: string }>
  for (const row of turnRows) {
    for (const ref of safeParseStringArray(row.attachment_refs_json)) referencedPaths.add(path.resolve(ref))
  }
}

export function pruneStaleAttachments(
  homeDirInput?: string,
  maxAgeMs = DEFAULT_ATTACHMENT_MAX_AGE_MS,
  options: PruneAttachmentsOptions = {},
): PruneAttachmentsResult {
  const homeDir = resolveHivemindHome(homeDirInput)
  const projectsDir = path.join(homeDir, "projects")
  if (!existsSync(projectsDir)) return { scanned: 0, removed: 0, kept: 0, freedBytes: 0, removedPaths: [] }

  const referencedShas = new Set([...(options.referencedSha256s ?? [])].map((s) => s.toLowerCase()))
  const referencedShaPrefixes = new Set<string>()
  const referencedPaths = new Set([...(options.referencedPaths ?? [])].map((p) => path.resolve(p)))
  collectReferencedAttachmentsFromManifests(projectsDir, referencedShas, referencedShaPrefixes, referencedPaths)

  if (options.db) {
    collectReferencedAttachmentsFromDb(options.db, referencedShas, referencedPaths)
  } else {
    const cpPath = path.join(homeDir, "control-plane.sqlite")
    if (existsSync(cpPath)) {
      let roDb: Database | null = null
      try {
        roDb = new Database(`${pathToFileURL(cpPath).href}?mode=ro&immutable=1`, { readonly: true })
        collectReferencedAttachmentsFromDb(roDb, referencedShas, referencedPaths)
      } catch {
        // intentional: unreadable or uninitialized DB falls back to manifest-based GC references
      } finally {
        if (roDb) roDb.close(false)
      }
    }
  }

  const cutoffMs = (options.nowMs ?? Date.now()) - Math.max(0, maxAgeMs)
  let scanned = 0
  let removed = 0
  let kept = 0
  let freedBytes = 0
  const removedPaths: string[] = []

  for (const projEntry of readdirSync(projectsDir, { withFileTypes: true })) {
    if (!projEntry.isDirectory()) continue
    const attDir = path.join(projectsDir, projEntry.name, "attachments")
    if (!existsSync(attDir)) continue
    for (const fileEntry of readdirSync(attDir, { withFileTypes: true })) {
      if (!fileEntry.isFile() || fileEntry.name.startsWith(".")) continue
      scanned += 1
      const absPath = path.resolve(path.join(attDir, fileEntry.name))
      const sha = (/^([0-9a-f]{64})(?:\.|$)/i.exec(fileEntry.name)?.[1] ?? "").toLowerCase()
      const isReferenced =
        referencedPaths.has(absPath) ||
        (sha.length === 64 && (referencedShas.has(sha) || [...referencedShaPrefixes].some((p) => sha.startsWith(p))))
      if (isReferenced) {
        kept += 1
        continue
      }
      const st = statSync(absPath)
      if (st.mtimeMs < cutoffMs) {
        unlinkSync(absPath)
        removed += 1
        freedBytes += st.size
        removedPaths.push(absPath)
      } else {
        kept += 1
      }
    }
  }
  return { scanned, removed, kept, freedBytes, removedPaths }
}

function buildIndexMarkdown(
  snapshot: MarkdownViewsSnapshot,
  workstreams: readonly WorkstreamRecord[],
  maxTokens: number,
): string {
  const { project } = snapshot
  const modules = snapshot.modules ?? []
  const artifacts = snapshot.livingArtifacts ?? []
  const foreignRunIds = new Set((snapshot.foreignRunLinks ?? []).map((link) => link.foreign_run_id))
  const seenRunIds = new Set<string>()
  const runs = (snapshot.runs ?? []).filter((run) => {
    if (foreignRunIds.has(run.run_id) || seenRunIds.has(run.run_id)) return false
    seenRunIds.add(run.run_id)
    return true
  })
  const decisions = snapshot.decisions ?? []
  const patterns = snapshot.patterns ?? []
  const receipts = snapshot.receipts ?? []
  const worktrees = snapshot.worktrees ?? []
  const nonNoiseDeltas = (snapshot.deltas ?? []).filter(
    (d) => d.materiality !== "noise" && !isExcludedNoisePath(d.rel_path, project.canonical_root),
  )
  const headShort = project.last_head_sha ? project.last_head_sha.slice(0, 12) : "unborn"
  const materialDirty =
    worktrees.length > 0
      ? worktrees.reduce((sum, wt) => sum + wt.material_dirty_count, 0)
      : nonNoiseDeltas.filter((d) => d.materiality === "material").length

  const lines: string[] = [
    `# ${sanitizeViewText(project.name)} (${project.project_id})`,
    `Root: \`${scrubPortableText(project.canonical_root, { allowSecretOnly: true })}\` | Branch: \`${project.default_branch}\` | HEAD: \`${headShort}\``,
    `Stage: ${project.init_stage} | Verification: ${formatReceiptBadgeHuman(receipts[0] ?? null)} | Dirty: ${materialDirty} | Modules: ${modules.length} | Artifacts: ${artifacts.length}`,
    "",
    `## Active Workstreams (${workstreams.length})`,
    ...(workstreams.length > 0
      ? workstreams.slice(0, 5).map((ws) => `- [${ws.current_stage}/${ws.status}] ${sanitizeViewText(ws.title)} -> \`workstreams/${resolveWorkstreamFileSlug(ws)}.md\``)
      : ["- none"]),
    "",
    `## Recent Runs (${runs.length})`,
    ...(runs.length > 0 ? runs.slice(0, 4).map((r) => `- ${r.harness} (${r.status}): ${sanitizeViewText(r.title || r.run_id)}`) : ["- none"]),
    "",
    `## Decisions (${decisions.length}) & Patterns (${patterns.length})`,
    ...(decisions.length > 0 ? decisions.slice(0, 2).map((d) => `- [${d.retro_id}] ${sanitizeViewText(d.summary)}`) : ["- no active decisions"]),
  ]
  return renderBudgetedMarkdown(lines, maxTokens)
}

function buildAtlasMarkdown(
  snapshot: MarkdownViewsSnapshot,
  moduleFileById: ReadonlyMap<string, string>,
  artifactFileById: ReadonlyMap<string, string>,
  maxTokens: number,
): string {
  const modules = snapshot.modules ?? []
  const artifacts = snapshot.livingArtifacts ?? []
  const lines: string[] = [
    `# Code Atlas: ${sanitizeViewText(snapshot.project.name)}`,
    `Modules: ${modules.length} | Living Artifacts: ${artifacts.length} | Co-change Edges: ${(snapshot.cochangeEdges ?? []).length}`,
    "",
    "## Modules",
    ...(modules.length > 0
      ? modules.slice(0, 12).map((m) => {
          const fileName = moduleFileById.get(m.module_id) ?? `${slugifyFileSegment(m.root_path === "." ? "root" : m.root_path, "mod")}.md`
          return `- \`${m.root_path}\` (${m.kind}/${m.language_primary}, ~${m.loc_approx} LOC) -> \`modules/${fileName}\``
        })
      : ["- none"]),
    "",
    "## Living Artifacts",
    ...(artifacts.length > 0
      ? artifacts.slice(0, 12).map((a) => {
          const fileName = artifactFileById.get(a.artifact_id) ?? `${slugifyFileSegment(a.artifact_id, "art")}.md`
          return `- [${a.artifact_family}/${a.fact_verdict}] \`${a.rel_path}\` -> \`artifacts/${fileName}\``
        })
      : ["- none"]),
  ]
  return renderBudgetedMarkdown(lines, maxTokens)
}

function buildModuleMarkdown(mod: ModuleNodeRecord, maxTokens: number, canonicalRoot: string): string {
  const entrypoints = filterNoiseJsonPaths(mod.entrypoints_json, canonicalRoot, true)
  const lines: string[] = [
    `# Module: ${sanitizeViewText(mod.name)} (${mod.module_id})`,
    `Root: \`${mod.root_path}\` | Kind: ${mod.kind} | Lang: ${mod.language_primary} | LOC: ${mod.loc_approx}`,
    ...(mod.manifest_path ? [`Manifest: \`${mod.manifest_path}\``] : []),
    ...(mod.owner_hint ? [`Owner: ${sanitizeViewText(mod.owner_hint)}`] : []),
    `Entrypoints: ${sanitizeViewText(entrypoints)}`,
    `Tests: ${sanitizeViewText(mod.test_commands_json)}`,
  ]
  return renderBudgetedMarkdown(lines, maxTokens)
}

function buildArtifactMarkdown(art: LivingArtifactRecord, maxTokens: number): string {
  const lines: string[] = [
    `# Artifact: ${sanitizeViewText(art.title)} (${art.artifact_id})`,
    `Path: \`${art.rel_path}\` | Family: ${art.artifact_family} (${art.artifact_subtype || "standard"})`,
    `Status: ${art.lifecycle_status} | Fact: ${art.fact_verdict} | Staleness: ${art.staleness_verdict} | Conflict: ${art.conflict_state}`,
    ...(art.owning_module_id ? [`Module: \`${art.owning_module_id}\``] : []),
    ...(art.parent_artifact_id ? [`Parent: \`${art.parent_artifact_id}\``] : []),
    ...(art.github_issue_num !== null ? [`GitHub Issue: #${art.github_issue_num}`] : []),
    ...(art.covered_digest ? [`Covered Digest: \`${art.covered_digest.slice(0, 12)}\``] : []),
  ]
  return renderBudgetedMarkdown(lines, maxTokens)
}

function buildWorkstreamMarkdown(
  ws: WorkstreamRecord,
  maxTokens: number,
  canonicalRoot: string,
  loops: readonly WorkflowLoopRecord[],
): string {
  const targetModules = filterNoiseJsonPaths(ws.target_modules_json, canonicalRoot, true)
  const wsLoops = loops.filter((l) => l.workstream_id === ws.workstream_id).slice(0, 4)
  const lines: string[] = [
    `# Workstream: ${sanitizeViewText(ws.title)}`,
    `ID: \`${ws.workstream_id}\` | Kind: ${ws.kind} | Stage: ${ws.current_stage} | Status: ${ws.status}`,
    `Staleness: ${ws.staleness_verdict} | Conflict: ${ws.conflict_state} | Assignment: ${ws.assignment_state}`,
    `Branch: \`${ws.branch ?? "detached"}\` | Base: \`${ws.base_commit_sha?.slice(0, 12) ?? "none"}\` | Latest: \`${ws.latest_commit_sha?.slice(0, 12) ?? "none"}\``,
    ...(ws.external_ref ? [`Ref: ${sanitizeViewText(ws.external_ref)}`] : []),
    `Target Modules: ${sanitizeViewText(targetModules)}`,
    ...(wsLoops.length > 0
      ? ["", "## Loops", ...wsLoops.map((l) => `- [${l.loop_kind}/${l.orchestration_pattern}] exit=${l.exit_gate_status} -> \`loops/${sanitizeSafeFileStem(l.workflow_loop_id, "loop")}.md\``)]
      : []),
  ]
  return renderBudgetedMarkdown(lines, maxTokens)
}

function buildLoopMarkdown(loop: WorkflowLoopRecord, maxTokens: number): string {
  const lines: string[] = [
    `# Loop: ${loop.loop_kind} (${loop.orchestration_pattern}) #${loop.iteration_seq}`,
    `ID: \`${loop.workflow_loop_id}\` | Root: \`${loop.root_loop_id}\` | Depth: ${loop.depth}`,
    `Stage: ${loop.stage} | Intent: ${loop.intent_class} | Actor: ${loop.primary_actor_role}`,
    `Preflight: ${loop.preflight_gate_status} | Exit: ${loop.exit_gate_status}`,
    `Staleness: ${loop.staleness_verdict} | Conflict: ${loop.conflict_state}`,
    `Workstream: \`${loop.workstream_id ?? "none"}\` | Run: \`${loop.primary_run_id ?? "none"}\``,
    ...(loop.parent_loop_id ? [`Parent Loop: \`${loop.parent_loop_id}\``] : []),
    ...(loop.preceding_loop_id ? [`Preceding Loop: \`${loop.preceding_loop_id}\``] : []),
    ...(loop.next_recommended_loop_kind || loop.next_continuation_target
      ? [`Next: ${loop.next_recommended_loop_kind ?? "none"} -> ${sanitizeViewText(loop.next_continuation_target ?? "")}`]
      : []),
  ]
  return renderBudgetedMarkdown(lines, maxTokens)
}

function buildDeliverableMarkdown(td: TaskDispatchRecord, maxTokens: number, canonicalRoot: string): string {
  const lines: string[] = [
    `# Deliverable: ${sanitizeViewText(td.task_title || td.role)} (${td.dispatch_id})`,
    `Role: ${td.role} | Model: ${td.model_ref ?? "unknown"} | Reported: ${td.reported_outcome} | Verified: ${td.verified_outcome}`,
    `Parent Run: \`${td.parent_run_id}\` | Child Run: \`${td.child_run_id ?? "none"}\` | Turn: ${td.turn_seq} | Loop: \`${td.workflow_loop_id ?? "none"}\``,
    "",
    `Prompt Anchor: ${sanitizeViewText(td.task_prompt_anchor)}`,
    `Scope Paths: ${sanitizeViewText(filterNoiseJsonPaths(td.scope_paths_json, canonicalRoot))}`,
    `Commits: ${sanitizeViewText(td.commit_shas_json)}`,
  ]
  return renderBudgetedMarkdown(lines, maxTokens)
}

function buildEpochMarkdown(epoch: CompactionEpochRecord, maxTokens: number, canonicalRoot: string): string {
  const lines: string[] = [
    `# Epoch ${epoch.epoch_id} (seq ${epoch.seq}, ${epoch.kind})`,
    `Run: \`${epoch.run_id}\` | HEAD: \`${epoch.git_head_sha.slice(0, 12)}\` | Tree: \`${epoch.worktree_tree_sha.slice(0, 12)}\``,
    "",
    "## Summary",
    sanitizeViewMarkdown(epoch.summary_md),
    "",
    `Touched: ${sanitizeViewText(filterNoiseJsonPaths(epoch.touched_paths_json, canonicalRoot))}`,
    `Decisions: ${sanitizeViewText(epoch.decisions_json)}`,
    `Blockers: ${sanitizeViewText(epoch.open_blockers_json)}`,
  ]
  return renderBudgetedMarkdown(lines, maxTokens)
}

function buildPatternMarkdown(pattern: LearnedPatternRecord, maxTokens: number): string {
  const lines: string[] = [
    `# Pattern: ${pattern.category} (${pattern.pattern_id})`,
    `Glob: \`${pattern.trigger_glob}\` | Occurrences: ${pattern.occurrences}`,
    "",
    `Symptom: ${sanitizeViewText(pattern.symptom)}`,
    `Root Cause: ${sanitizeViewText(pattern.root_cause)}`,
    `Fix Rule: ${sanitizeViewText(pattern.fix_rule)}`,
    ...(pattern.repair_diff_summary ? [`Repair: ${sanitizeViewText(pattern.repair_diff_summary)}`] : []),
  ]
  return renderBudgetedMarkdown(lines, maxTokens)
}

function synthesizeHandoffInputFromRecord(hb: HandoffBundleRecord, snapshot: MarkdownViewsSnapshot): HandoffBundleInput {
  const ws = (snapshot.workstreams ?? []).find((w) => w.workstream_id === hb.workstream_id)
  const matchingTurns = (snapshot.turnAnchors ?? []).filter(
    (t) => t.run_id === hb.source_run_id || (hb.source_loop_id && t.workflow_loop_id === hb.source_loop_id),
  )
  const matchingDispatches = (snapshot.taskDispatches ?? []).filter(
    (d) => d.parent_run_id === hb.source_run_id || (hb.source_loop_id && d.workflow_loop_id === hb.source_loop_id),
  )
  let attachments: HandoffAttachmentRef[] = []
  try {
    const parsed = JSON.parse(hb.attachments_json)
    if (Array.isArray(parsed)) {
      attachments = parsed.filter(
        (x): x is HandoffAttachmentRef => Boolean(x && typeof x === "object" && typeof (x as HandoffAttachmentRef).sha256 === "string"),
      )
    }
  } catch {
    // intentional: malformed attachments_json falls back to empty list
  }
  return {
    repoName: snapshot.project.name,
    branch: ws?.branch ?? snapshot.project.default_branch,
    headSha: hb.git_head_sha,
    workstreamNamespace: ws ? `${snapshot.project.name}/${ws.slug}/${hb.stage_to}#01` : null,
    stageFrom: hb.stage_from,
    stageTo: hb.stage_to,
    triggerSignal: hb.trigger_signal,
    intentPivots: matchingTurns.map((t) => `[${t.pivot_kind}] ${t.intent_summary}`).filter(Boolean),
    rejectedClaims: matchingTurns.flatMap((t) => safeParseStringArray(t.rejected_claims_json)),
    deliverables: matchingDispatches.map((d) => ({
      dispatchId: d.dispatch_id,
      role: d.role,
      modelRef: d.model_ref,
      taskTitle: d.task_title,
      promptAnchor: d.task_prompt_anchor,
      cardPath:
        d.deliverable_card_path ??
        `deliverables/${extractRun8(d.child_run_id ?? d.parent_run_id)}_${slugifyFileSegment(d.task_title || d.role, d.dispatch_id)}.md`,
      verdict: d.verified_outcome,
    })),
    attachments,
  }
}

export function writeHandoffManifestView(
  homeDirInput: string | undefined,
  project: ProjectRecord,
  handoffId: string,
  input: HandoffBundleInput,
  options: WriteMarkdownViewsOptions = {},
): WriteHandoffManifestResult {
  const homeDir = resolveHivemindHome(homeDirInput)
  mkdirSync(homeDir, { recursive: true, mode: 0o700 })
  chmodSync(homeDir, 0o700)

  const projectDir = path.resolve(path.join(homeDir, "projects", resolveProjectViewDirName(project)))
  const relPath = path.join("handoffs", sanitizeSafeFileStem(handoffId, "ho"), "MANIFEST.md")
  const manifestPath = path.resolve(projectDir, relPath)
  const relCheck = path.relative(projectDir, manifestPath)
  if (!relCheck || relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
    throw new ValidationError(`Handoff manifest path escapes project view directory: "${relPath}"`, "handoffId")
  }

  const maxTokens = Math.max(64, Math.min(800, Math.trunc(options.maxTokensPerView ?? 800)))
  const result = buildEvidenceFirstHandoffManifest({ ...input, maxEvidenceTokenBudget: maxTokens })
  // Raw Markdown invariant: NEVER run sanitizeHumanText() on agent-bound MANIFEST.md; scrub secrets/PII preserving Markdown
  const scrubbedManifest = scrubPortableText(result.manifestMarkdown, { allowSecretOnly: true })
  const rawContent = scrubbedManifest.endsWith("\n") ? scrubbedManifest : `${scrubbedManifest}\n`
  writeFileAtomic(manifestPath, rawContent)
  return { manifestPath, relPath, tokens: estimateTokens(rawContent), result }
}

function claimUniqueFileName(used: Set<string>, baseStem: string, uniqueSeed: string): string {
  let fileName = `${baseStem}.md`
  if (used.has(fileName)) fileName = `${baseStem}-${sha256Hex(uniqueSeed).slice(0, 6)}.md`
  used.add(fileName)
  return fileName
}

export function writeWarmupView(
  homeDirInput: string | undefined,
  project: ProjectRecord,
  warmupInput: WarmupViewInput | string,
  options: WriteMarkdownViewsOptions = {},
): WriteWarmupViewResult {
  const homeDir = resolveHivemindHome(homeDirInput)
  mkdirSync(homeDir, { recursive: true, mode: 0o700 })
  chmodSync(homeDir, 0o700)

  const defaultCap = typeof warmupInput === "object" && warmupInput.mode === "subagent" ? 450 : 500
  const maxTokens = Math.max(64, Math.min(500, Math.trunc(options.maxTokensPerView ?? defaultCap)))
  const projectDir = path.resolve(path.join(homeDir, "projects", resolveProjectViewDirName(project)))
  const warmupPath = path.resolve(projectDir, "00-WARMUP.md")
  const relCheck = path.relative(projectDir, warmupPath)
  if (!relCheck || relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
    throw new ValidationError("Warmup view path escapes project view directory", "relPath")
  }
  const scrub = (s: string) => sanitizeViewMarkdown(s)
  const rawLines: string[] =
    typeof warmupInput === "string"
      ? [scrub(warmupInput)]
      : warmupInput.summaryMarkdown
        ? [scrub(warmupInput.summaryMarkdown)]
        : [
            `# ${warmupInput.mode === "subagent" ? `Subagent Warm-Up (${warmupInput.role || "subagent"})` : "Session Warm-Up"}: ${sanitizeViewText(project.name)} (${project.project_id})`,
            warmupInput.pulseLine ? scrub(warmupInput.pulseLine) : `Branch: \`${project.default_branch}\` | HEAD: \`${project.last_head_sha?.slice(0, 12) ?? "unborn"}\``,
            ...(warmupInput.contracts?.length ? ["", "## Contracts", ...warmupInput.contracts.map((c) => `- ${scrub(c)}`)] : []),
            ...(warmupInput.relevantSessions?.length ? ["", "## Relevant Sessions", ...warmupInput.relevantSessions.map((s) => `- ${scrub(s)}`)] : []),
            ...(warmupInput.recentCommits?.length ? ["", "## Recent Commits", ...warmupInput.recentCommits.map((c) => `- ${scrub(c)}`)] : []),
            ...(warmupInput.rejectedClaims?.length ? ["", "## DO NOT RE-PROPOSE", ...warmupInput.rejectedClaims.map((r) => `- ${scrub(r)}`)] : []),
            ...(warmupInput.pitfalls?.length ? ["", "## Pitfalls", ...warmupInput.pitfalls.map((p) => `- ${scrub(p)}`)] : []),
          ]

  const content = renderBudgetedMarkdown(rawLines, maxTokens)
  writeFileAtomic(warmupPath, content)
  return { warmupPath, relPath: "00-WARMUP.md", tokens: estimateTokens(content) }
}

function cleanStaleMarkdownDir(
  resolvedProjectDir: string,
  subDir: string,
  keepFileNames: ReadonlySet<string>,
  removeDirIfEmpty = false,
): void {
  const dirPath = path.resolve(resolvedProjectDir, subDir)
  if (!isRealDirInsideRoot(resolvedProjectDir, dirPath)) return
  try {
    for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
      if (!entry.isFile() || entry.isSymbolicLink() || entry.name.startsWith(".") || !entry.name.endsWith(".md")) continue
      if (keepFileNames.has(entry.name)) continue
      const target = path.resolve(dirPath, entry.name)
      if (!isRealFileInsideRoot(resolvedProjectDir, target)) continue
      try {
        unlinkSync(target)
      } catch {
        // intentional: skip already-removed stale view file
      }
    }
    if (removeDirIfEmpty && readdirSync(dirPath).length === 0) {
      rmdirSync(dirPath)
    }
  } catch {
    // intentional: ignore unreadable directory during stale view GC
  }
}

export function writeMarkdownViews(
  homeDirInput: string | undefined,
  snapshot: MarkdownViewsSnapshot,
  options: WriteMarkdownViewsOptions = {},
): WriteMarkdownViewsResult {
  const homeDir = resolveHivemindHome(homeDirInput)
  mkdirSync(homeDir, { recursive: true, mode: 0o700 })
  chmodSync(homeDir, 0o700)

  const maxTokens = Math.max(80, Math.min(MAX_VIEW_TOKEN_CAP, Math.trunc(options.maxTokensPerView ?? DEFAULT_VIEW_TOKEN_CAP)))
  const indexMaxTokens = options.maxTokensPerView !== undefined ? maxTokens : 250
  const atlasMaxTokens = options.maxTokensPerView !== undefined ? maxTokens : 800
  const cardMaxTokens = options.maxTokensPerView !== undefined ? maxTokens : 400
  const workstreamMaxTokens = options.maxTokensPerView !== undefined ? maxTokens : 500
  const handoffMaxTokens = options.maxTokensPerView !== undefined ? maxTokens : 800

  const projectDir = path.join(homeDir, "projects", resolveProjectViewDirName(snapshot.project))
  const resolvedProjectDir = path.resolve(projectDir)
  const filesWritten: string[] = []
  const tokenCounts: Record<string, number> = {}

  const recordWrite = (relFile: string, content: string) => {
    const dst = path.resolve(resolvedProjectDir, relFile)
    const rel = path.relative(resolvedProjectDir, dst)
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new ValidationError(`View file path escapes project view directory: "${relFile}"`, "relFile")
    }
    writeFileAtomic(dst, content)
    filesWritten.push(dst)
    tokenCounts[relFile] = estimateTokens(content)
  }

  const effectiveWorkstreams = resolveSnapshotWorkstreams(snapshot)

  // Pre-compute canonical module & artifact filenames so 01-ATLAS.md links match disk writes 1:1
  const usedModNames = new Set<string>()
  const moduleFileById = new Map<string, string>()
  for (const mod of snapshot.modules ?? []) {
    const stem = slugifyFileSegment(mod.root_path === "." ? "root" : mod.root_path, "mod")
    moduleFileById.set(mod.module_id, claimUniqueFileName(usedModNames, stem, mod.module_id))
  }
  const usedArtNames = new Set<string>()
  const artifactFileById = new Map<string, string>()
  for (const art of snapshot.livingArtifacts ?? []) {
    const stem = slugifyFileSegment(art.artifact_id, "art")
    artifactFileById.set(art.artifact_id, claimUniqueFileName(usedArtNames, stem, art.rel_path))
  }

  if (snapshot.warmup !== undefined) {
    const warmupRes = writeWarmupView(homeDir, snapshot.project, snapshot.warmup, {
      maxTokensPerView: options.maxTokensPerView !== undefined ? Math.min(500, maxTokens) : undefined,
    })
    filesWritten.push(warmupRes.warmupPath)
    tokenCounts[warmupRes.relPath] = warmupRes.tokens
  }
  recordWrite("00-INDEX.md", buildIndexMarkdown(snapshot, effectiveWorkstreams, indexMaxTokens))
  if ((snapshot.modules?.length ?? 0) > 0 || (snapshot.livingArtifacts?.length ?? 0) > 0) {
    recordWrite("01-ATLAS.md", buildAtlasMarkdown(snapshot, moduleFileById, artifactFileById, atlasMaxTokens))
  } else if (snapshot.modules !== undefined && snapshot.livingArtifacts !== undefined) {
    const staleAtlas = path.resolve(resolvedProjectDir, "01-ATLAS.md")
    if (isRealFileInsideRoot(resolvedProjectDir, staleAtlas)) {
      try {
        unlinkSync(staleAtlas)
      } catch {
        // intentional: best-effort stale 01-ATLAS.md cleanup
      }
    }
  }

  for (const mod of snapshot.modules ?? []) {
    recordWrite(path.join("modules", moduleFileById.get(mod.module_id)!), buildModuleMarkdown(mod, cardMaxTokens, snapshot.project.canonical_root))
  }
  for (const art of snapshot.livingArtifacts ?? []) {
    recordWrite(path.join("artifacts", artifactFileById.get(art.artifact_id)!), buildArtifactMarkdown(art, cardMaxTokens))
  }
  const usedWsNames = new Set<string>()
  for (const ws of effectiveWorkstreams) {
    const fileName = `${resolveWorkstreamFileSlug(ws)}.md`
    usedWsNames.add(fileName)
    recordWrite(path.join("workstreams", fileName), buildWorkstreamMarkdown(ws, workstreamMaxTokens, snapshot.project.canonical_root, snapshot.workflowLoops ?? []))
  }
  const usedLoopNames = new Set<string>()
  for (const loop of snapshot.workflowLoops ?? []) {
    const stem = sanitizeSafeFileStem(loop.workflow_loop_id, "loop")
    recordWrite(path.join("loops", claimUniqueFileName(usedLoopNames, stem, loop.workflow_loop_id)), buildLoopMarkdown(loop, cardMaxTokens))
  }
  const usedDelivNames = new Set<string>()
  for (const td of snapshot.taskDispatches ?? []) {
    const stem = `${extractRun8(td.child_run_id ?? td.parent_run_id)}_${slugifyFileSegment(td.task_title || td.role, slugifyFileSegment(td.dispatch_id, "task"))}`
    recordWrite(path.join("deliverables", claimUniqueFileName(usedDelivNames, stem, td.dispatch_id)), buildDeliverableMarkdown(td, cardMaxTokens, snapshot.project.canonical_root))
  }
  for (const hb of snapshot.handoffBundles ?? []) {
    const manifestInput = snapshot.handoffManifestInputs?.[hb.handoff_id] ?? synthesizeHandoffInputFromRecord(hb, snapshot)
    const written = writeHandoffManifestView(homeDir, snapshot.project, hb.handoff_id, manifestInput, { maxTokensPerView: handoffMaxTokens })
    filesWritten.push(written.manifestPath)
    tokenCounts[written.relPath] = written.tokens
  }
  const usedEpochNames = new Set<string>()
  for (const ep of snapshot.epochs ?? []) {
    const stem = sanitizeSafeFileStem(ep.epoch_id, "epoch")
    recordWrite(path.join("epochs", claimUniqueFileName(usedEpochNames, stem, ep.epoch_id)), buildEpochMarkdown(ep, maxTokens, snapshot.project.canonical_root))
  }
  const usedPatternNames = new Set<string>()
  for (const pat of snapshot.patterns ?? []) {
    const baseSlug = slugifyFileSegment(pat.normalized_sig, "pattern")
    let fileName = `pat_${pat.category}_${baseSlug}.md`
    if (usedPatternNames.has(fileName)) {
      fileName = `pat_${pat.category}_${baseSlug}-${pat.pattern_id.split("_").pop()?.slice(0, 6) ?? "1"}.md`
    }
    usedPatternNames.add(fileName)
    recordWrite(path.join("patterns", fileName), buildPatternMarkdown(pat, cardMaxTokens))
  }

  // Garbage-collect stale managed view files & remove obsolete duplicate work-units/ dir
  if (snapshot.modules !== undefined) cleanStaleMarkdownDir(resolvedProjectDir, "modules", usedModNames)
  if (snapshot.livingArtifacts !== undefined) cleanStaleMarkdownDir(resolvedProjectDir, "artifacts", usedArtNames)
  if (snapshot.workstreams !== undefined || snapshot.workUnits !== undefined) cleanStaleMarkdownDir(resolvedProjectDir, "workstreams", usedWsNames)
  if (snapshot.workflowLoops !== undefined) cleanStaleMarkdownDir(resolvedProjectDir, "loops", usedLoopNames)
  if (snapshot.taskDispatches !== undefined) cleanStaleMarkdownDir(resolvedProjectDir, "deliverables", usedDelivNames)
  if (snapshot.epochs !== undefined) cleanStaleMarkdownDir(resolvedProjectDir, "epochs", usedEpochNames)
  if (snapshot.patterns !== undefined) cleanStaleMarkdownDir(resolvedProjectDir, "patterns", usedPatternNames)
  cleanStaleMarkdownDir(resolvedProjectDir, "work-units", new Set<string>(), true)

  return { projectDir, filesWritten, tokenCounts }
}
