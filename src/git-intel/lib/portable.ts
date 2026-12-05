import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import path from "node:path"
import {
  ValidationError,
  mintDecisionId,
  mintPatternId,
  scrubPortableRecord,
  scrubPortableText,
  type LearnedPatternCategory,
  type LearnedPatternRecord,
  type ModuleNodeRecord,
  type ProjectRecord,
  type RetrospectiveNoteRecord,
  type RetrospectiveNoteScope,
  type RetrospectiveNoteStatus,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"

export interface FormatGitTrailersInput {
  readonly workUnitId?: string | null
  readonly harness?: string | null
  readonly verifiedBy?: string | null
}

export interface ExportPortableLayerOptions {
  readonly repoRoot: string
  readonly project: ProjectRecord
  readonly modules?: readonly ModuleNodeRecord[]
  readonly decisions?: readonly RetrospectiveNoteRecord[]
  readonly patterns?: readonly LearnedPatternRecord[]
  readonly ensureGitattributes?: boolean
}

export interface ExportPortableLayerResult {
  readonly portableDir: string
  readonly mapPath: string
  readonly decisionsPath: string
  readonly patternsPath: string
  readonly gitattributesUpdated: boolean
  readonly decisionsWritten: number
  readonly patternsWritten: number
}

export interface ImportPortableLayerResult {
  readonly decisions: readonly RetrospectiveNoteRecord[]
  readonly patterns: readonly LearnedPatternRecord[]
}

const VALID_SCOPES = new Set<RetrospectiveNoteScope>(["project", "module", "harness"])
const VALID_STATUSES = new Set<RetrospectiveNoteStatus>(["active", "promoted", "superseded", "obsolete"])
const VALID_CATEGORIES = new Set<LearnedPatternCategory>(["pitfall", "build", "test", "contract", "tool_quirk"])

function atomicWriteFile(dstPath: string, content: string): void {
  const dir = path.dirname(dstPath)
  mkdirSync(dir, { recursive: true })
  const tmpPath = `${dstPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
  writeFileSync(tmpPath, content, "utf8")
  renameSync(tmpPath, dstPath)
}

function stableJsonLine(record: Record<string, unknown>): string {
  const ordered: Record<string, unknown> = {}
  for (const key of Object.keys(record).sort()) {
    ordered[key] = record[key]
  }
  return JSON.stringify(ordered)
}

export function ensurePortableGitattributes(repoRoot: string): { readonly path: string; readonly updated: boolean } {
  const attrPath = path.join(repoRoot, ".gitattributes")
  const existing = existsSync(attrPath) ? readFileSync(attrPath, "utf8") : ""
  const hasUnionRule = existing
    .split(/\r?\n/)
    .some((line) => /^\s*(?:\.hivemind\/)?\*\.jsonl\s+.*\bmerge=union\b/.test(line))
  if (hasUnionRule) {
    return { path: attrPath, updated: false }
  }
  const prefix = existing.length === 0 || existing.endsWith("\n") ? existing : `${existing}\n`
  atomicWriteFile(attrPath, `${prefix}*.jsonl merge=union\n`)
  return { path: attrPath, updated: true }
}

export function formatGitTrailers(input: FormatGitTrailersInput): string {
  const lines: string[] = []
  if (input.workUnitId?.trim()) {
    lines.push(`Work-Unit: ${scrubPortableText(input.workUnitId.trim())}`)
  }
  if (input.harness?.trim()) {
    lines.push(`Harness: ${scrubPortableText(input.harness.trim())}`)
  }
  if (input.verifiedBy?.trim()) {
    lines.push(`Verified-By: ${scrubPortableText(input.verifiedBy.trim())}`)
  }
  return lines.join("\n")
}

function buildScrubbedMapMarkdown(project: ProjectRecord, modules: readonly ModuleNodeRecord[]): string {
  const lines: string[] = [
    `# ${project.name} — Portable Project Map`,
    "",
    `- Project: \`${project.project_id}\``,
    `- Default Branch: \`${project.default_branch}\``,
    `- Init Stage: \`${project.init_stage}\``,
    "",
    "## Modules",
    "",
  ]
  if (modules.length === 0) {
    lines.push("- No modules indexed yet.")
  } else {
    for (const m of [...modules].sort((a, b) => a.root_path.localeCompare(b.root_path))) {
      lines.push(`- \`${m.root_path}\` (\`${m.kind}\`, ${m.language_primary}) — ${m.name}`)
    }
  }
  return scrubPortableText(`${lines.join("\n")}\n`)
}

export function exportPortableLayer(options: ExportPortableLayerOptions): ExportPortableLayerResult {
  const { repoRoot, project } = options
  const portableDir = path.join(repoRoot, ".hivemind")
  const mapPath = path.join(portableDir, "map.md")
  const decisionsPath = path.join(portableDir, "decisions.jsonl")
  const patternsPath = path.join(portableDir, "patterns.jsonl")

  // Scrub everything BEFORE touching disk (fail-closed on secret-only payloads)
  const scrubbedMap = buildScrubbedMapMarkdown(project, options.modules ?? [])

  const decisionRows = (options.decisions ?? [])
    .filter((d) => d.kind === "decision")
    .map((d) => scrubPortableRecord(d))
    .sort((a, b) => a.retro_id.localeCompare(b.retro_id))

  const patternRows = (options.patterns ?? [])
    .map((p) => scrubPortableRecord(p))
    .sort((a, b) => a.pattern_id.localeCompare(b.pattern_id))

  const decisionsBody =
    decisionRows.length === 0
      ? ""
      : `${decisionRows.map((d) => stableJsonLine(d as unknown as Record<string, unknown>)).join("\n")}\n`
  const patternsBody =
    patternRows.length === 0
      ? ""
      : `${patternRows.map((p) => stableJsonLine(p as unknown as Record<string, unknown>)).join("\n")}\n`

  const gitattributesUpdated = options.ensureGitattributes !== false ? ensurePortableGitattributes(repoRoot).updated : false

  atomicWriteFile(mapPath, scrubbedMap)
  atomicWriteFile(decisionsPath, decisionsBody)
  atomicWriteFile(patternsPath, patternsBody)

  return {
    portableDir,
    mapPath,
    decisionsPath,
    patternsPath,
    gitattributesUpdated,
    decisionsWritten: decisionRows.length,
    patternsWritten: patternRows.length,
  }
}

export function importPortableLayer(repoRoot: string, projectId: string): ImportPortableLayerResult {
  const portableDir = path.join(repoRoot, ".hivemind")
  const decisionsPath = path.join(portableDir, "decisions.jsonl")
  const patternsPath = path.join(portableDir, "patterns.jsonl")
  const decisions: RetrospectiveNoteRecord[] = []
  const patterns: LearnedPatternRecord[] = []

  if (existsSync(decisionsPath)) {
    for (const rawLine of readFileSync(decisionsPath, "utf8").split(/\r?\n/)) {
      const trimmed = rawLine.trim()
      if (!trimmed) continue
      let parsed: Record<string, unknown>
      try {
        parsed = JSON.parse(trimmed) as Record<string, unknown>
      } catch {
        throw new ValidationError(`Invalid JSON line in ${decisionsPath}`, "decisions.jsonl")
      }
      const rawId = typeof parsed.retro_id === "string" ? parsed.retro_id : ""
      const retroId = rawId.startsWith("dec_") ? rawId : mintDecisionId(sha256Hex(trimmed).slice(0, 12))
      decisions.push({
        retro_id: retroId,
        project_id: typeof parsed.project_id === "string" && parsed.project_id ? parsed.project_id : projectId,
        kind: "decision",
        scope: VALID_SCOPES.has(parsed.scope as RetrospectiveNoteScope) ? (parsed.scope as RetrospectiveNoteScope) : "project",
        target_ref: typeof parsed.target_ref === "string" ? parsed.target_ref : ".",
        category: typeof parsed.category === "string" && parsed.category ? parsed.category : "architecture",
        summary: typeof parsed.summary === "string" ? parsed.summary : "",
        evidence_ref: typeof parsed.evidence_ref === "string" ? parsed.evidence_ref : "",
        status: VALID_STATUSES.has(parsed.status as RetrospectiveNoteStatus) ? (parsed.status as RetrospectiveNoteStatus) : "active",
        updated_at: typeof parsed.updated_at === "number" ? parsed.updated_at : Date.now(),
      })
    }
  }

  if (existsSync(patternsPath)) {
    for (const rawLine of readFileSync(patternsPath, "utf8").split(/\r?\n/)) {
      const trimmed = rawLine.trim()
      if (!trimmed) continue
      let parsed: Record<string, unknown>
      try {
        parsed = JSON.parse(trimmed) as Record<string, unknown>
      } catch {
        throw new ValidationError(`Invalid JSON line in ${patternsPath}`, "patterns.jsonl")
      }
      const category = VALID_CATEGORIES.has(parsed.category as LearnedPatternCategory)
        ? (parsed.category as LearnedPatternCategory)
        : "pitfall"
      const rawId = typeof parsed.pattern_id === "string" ? parsed.pattern_id : ""
      const patternId = rawId.startsWith("pat_") ? rawId : mintPatternId(category, sha256Hex(trimmed).slice(0, 10))
      patterns.push({
        pattern_id: patternId,
        project_id: typeof parsed.project_id === "string" && parsed.project_id ? parsed.project_id : projectId,
        module_id: typeof parsed.module_id === "string" ? parsed.module_id : null,
        category,
        trigger_glob: typeof parsed.trigger_glob === "string" && parsed.trigger_glob ? parsed.trigger_glob : "**/*",
        normalized_sig: typeof parsed.normalized_sig === "string" ? parsed.normalized_sig : "",
        symptom: typeof parsed.symptom === "string" ? parsed.symptom : "",
        root_cause: typeof parsed.root_cause === "string" ? parsed.root_cause : "",
        failing_receipt_id: typeof parsed.failing_receipt_id === "string" ? parsed.failing_receipt_id : null,
        repair_diff_summary: typeof parsed.repair_diff_summary === "string" ? parsed.repair_diff_summary : "",
        repair_commit_sha: typeof parsed.repair_commit_sha === "string" ? parsed.repair_commit_sha : null,
        passing_receipt_id: typeof parsed.passing_receipt_id === "string" ? parsed.passing_receipt_id : null,
        fix_rule: typeof parsed.fix_rule === "string" ? parsed.fix_rule : "",
        occurrences: typeof parsed.occurrences === "number" ? parsed.occurrences : 1,
        last_seen_at: typeof parsed.last_seen_at === "number" ? parsed.last_seen_at : Date.now(),
      })
    }
  }

  return { decisions, patterns }
}
