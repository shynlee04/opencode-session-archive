import { chmodSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import path from "node:path"
import {
  ValidationError,
  budgetPromptSection,
  estimateTokens,
  formatReceiptBadgeHuman,
  isExcludedNoisePath,
  sanitizeHumanText,
  scrubPortableText,
  type CoChangeEdgeRecord,
  type CompactionEpochRecord,
  type ForeignRunLinkRecord,
  type LearnedPatternRecord,
  type LivingArtifactRecord,
  type ModuleNodeRecord,
  type ProjectRecord,
  type RetrospectiveNoteRecord,
  type VerificationReceiptRecord,
  type WorkUnitRecord,
  type WorkingTreeDeltaRecord,
  type WorktreeRecord,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import type { WorkstreamRecord } from "./queries-artifacts.ts"
import { resolveHivemindHome } from "./wal.ts"

export interface MarkdownViewsSnapshot {
  readonly project: ProjectRecord
  readonly worktrees?: readonly WorktreeRecord[]
  readonly modules?: readonly ModuleNodeRecord[]
  readonly cochangeEdges?: readonly CoChangeEdgeRecord[]
  readonly livingArtifacts?: readonly LivingArtifactRecord[]
  readonly workstreams?: readonly WorkstreamRecord[]
  readonly workUnits?: readonly WorkUnitRecord[]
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
}

export interface WriteMarkdownViewsOptions {
  readonly maxTokensPerView?: number
}

export interface WriteMarkdownViewsResult {
  readonly projectDir: string
  readonly filesWritten: readonly string[]
  readonly tokenCounts: Readonly<Record<string, number>>
}

const DEFAULT_VIEW_TOKEN_CAP = 450
const MAX_VIEW_TOKEN_CAP = 800

function sanitizeViewText(raw: string): string {
  const scrubbed = scrubPortableText(raw, { allowSecretOnly: true })
  return sanitizeHumanText(scrubbed)
}

function filterNoiseJsonPaths(
  rawJson: string,
  canonicalRoot: string,
  preserveRootDot = false,
): string {
  try {
    const parsed = JSON.parse(rawJson)
    if (!Array.isArray(parsed)) return rawJson
    const filtered = parsed.filter((item): item is string => {
      if (typeof item !== "string") return false
      if (preserveRootDot && item.trim() === ".") return true
      return !isExcludedNoisePath(item, canonicalRoot)
    })
    return JSON.stringify(filtered)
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

function resolveWorkUnitFileSlug(wu: Pick<WorkUnitRecord, "slug" | "work_unit_id">): string {
  return slugifyFileSegment(wu.slug, slugifyFileSegment(wu.work_unit_id, "item"))
}

function resolveWorkstreamFileSlug(ws: Pick<WorkstreamRecord, "slug" | "workstream_id">): string {
  return slugifyFileSegment(ws.slug, slugifyFileSegment(ws.workstream_id, "item"))
}

function sanitizeEpochFileStem(epochId: string): string {
  const cleaned = epochId
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 80)
  return cleaned || `epoch-${sha256Hex(epochId).slice(0, 8)}`
}

export function resolveProjectViewDirName(project: ProjectRecord): string {
  const match = /^prj_([a-z0-9-]+)_([0-9a-f]{8})$/.exec(project.project_id)
  if (match) {
    return `${match[1]}-${match[2]}`
  }
  const slug = slugifyFileSegment(project.name, "project")
  const sha8 = sha256Hex(project.canonical_root).slice(0, 8)
  return `${slug}-${sha8}`
}

function writeFileAtomic(dstPath: string, content: string): void {
  const dir = path.dirname(dstPath)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const nonce = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const tmpPath = path.join(dir, `.${path.basename(dstPath)}.tmp-${nonce}`)
  try {
    writeFileSync(tmpPath, content, { encoding: "utf8", mode: 0o600 })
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
  const budgeted = budgetPromptSection(raw, maxTokens)
  const candidate = budgeted.text.endsWith("\n") ? budgeted.text : `${budgeted.text}\n`
  if (estimateTokens(candidate) <= maxTokens) {
    return candidate
  }
  const inner = budgetPromptSection(raw, Math.max(1, maxTokens - 1))
  return inner.text.endsWith("\n") ? inner.text : `${inner.text}\n`
}

function buildIndexMarkdown(snapshot: MarkdownViewsSnapshot, maxTokens: number): string {
  const { project } = snapshot
  const workstreams = snapshot.workstreams ?? []
  const workUnits = snapshot.workUnits ?? []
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

  const latestReceipt = receipts[0] ?? null
  const receiptSummary = formatReceiptBadgeHuman(latestReceipt)
  const headShort = project.last_head_sha ? project.last_head_sha.slice(0, 12) : "unborn"
  const materialDirty =
    worktrees.length > 0
      ? worktrees.reduce((sum, wt) => sum + wt.material_dirty_count, 0)
      : nonNoiseDeltas.filter((d) => d.materiality === "material").length

  const lines: string[] = [
    `# ${sanitizeViewText(project.name)} (${project.project_id})`,
    `Root: \`${scrubPortableText(project.canonical_root, { allowSecretOnly: true })}\` | Branch: \`${project.default_branch}\` | HEAD: \`${headShort}\``,
    `Stage: ${project.init_stage} | Verification: ${receiptSummary} | Dirty: ${materialDirty} | Modules: ${modules.length} | Artifacts: ${artifacts.length}`,
    "",
    ...(workstreams.length > 0
      ? [
          `## Active Workstreams (${workstreams.length})`,
          ...workstreams.slice(0, 6).map(
            (ws) =>
              `- [${ws.current_stage}/${ws.status}] ${sanitizeViewText(ws.title)} -> \`workstreams/${resolveWorkstreamFileSlug(ws)}.md\``,
          ),
        ]
      : [
          `## Active Work Units (${workUnits.length})`,
          ...(workUnits.length > 0
            ? workUnits.slice(0, 6).map(
                (wu) => `- [${wu.status}] ${sanitizeViewText(wu.title)} -> \`work-units/wu_${resolveWorkUnitFileSlug(wu)}.md\``,
              )
            : ["- none"]),
        ]),
    "",
    `## Recent Runs (${runs.length})`,
    ...(runs.length > 0
      ? runs.slice(0, 5).map((r) => `- ${r.harness} (${r.status}): ${sanitizeViewText(r.title || r.run_id)}`)
      : ["- none"]),
    "",
    `## Decisions (${decisions.length}) & Patterns (${patterns.length})`,
    ...(decisions.length > 0
      ? decisions.slice(0, 3).map((d) => `- [${d.retro_id}] ${sanitizeViewText(d.summary)}`)
      : ["- no active decisions"]),
  ]
  return renderBudgetedMarkdown(lines, maxTokens)
}

function buildAtlasMarkdown(snapshot: MarkdownViewsSnapshot, maxTokens: number): string {
  const { project } = snapshot
  const modules = snapshot.modules ?? []
  const artifacts = snapshot.livingArtifacts ?? []
  const cochanges = snapshot.cochangeEdges ?? []
  const lines: string[] = [
    `# Code Atlas: ${sanitizeViewText(project.name)}`,
    `Modules: ${modules.length} | Living Artifacts: ${artifacts.length} | Co-change Edges: ${cochanges.length}`,
    "",
    "## Modules",
    ...(modules.length > 0
      ? modules.slice(0, 12).map(
          (m) =>
            `- \`${m.root_path}\` (${m.kind}/${m.language_primary}, ~${m.loc_approx} LOC) -> \`modules/${slugifyFileSegment(m.root_path, m.module_id)}.md\``,
        )
      : ["- none"]),
    "",
    "## Living Artifacts",
    ...(artifacts.length > 0
      ? artifacts.slice(0, 12).map(
          (a) =>
            `- [${a.artifact_family}/${a.fact_verdict}] \`${a.rel_path}\` -> \`artifacts/${slugifyFileSegment(a.artifact_id, "art")}.md\``,
        )
      : ["- none"]),
  ]
  return renderBudgetedMarkdown(lines, maxTokens)
}

function buildModuleMarkdown(mod: ModuleNodeRecord, maxTokens: number, canonicalRoot: string): string {
  const entrypoints = filterNoiseJsonPaths(mod.entrypoints_json, canonicalRoot, true)
  const testCommands = sanitizeViewText(mod.test_commands_json)
  const lines: string[] = [
    `# Module: ${sanitizeViewText(mod.name)} (${mod.module_id})`,
    `Root: \`${mod.root_path}\` | Kind: ${mod.kind} | Lang: ${mod.language_primary} | LOC: ${mod.loc_approx}`,
    ...(mod.manifest_path ? [`Manifest: \`${mod.manifest_path}\``] : []),
    ...(mod.owner_hint ? [`Owner: ${sanitizeViewText(mod.owner_hint)}`] : []),
    `Entrypoints: ${sanitizeViewText(entrypoints)}`,
    `Tests: ${testCommands}`,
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

function buildWorkstreamMarkdown(ws: WorkstreamRecord, maxTokens: number, canonicalRoot: string): string {
  const targetModules = filterNoiseJsonPaths(ws.target_modules_json, canonicalRoot, true)
  const lines: string[] = [
    `# Workstream: ${sanitizeViewText(ws.title)}`,
    `ID: \`${ws.workstream_id}\` | Kind: ${ws.kind} | Stage: ${ws.current_stage} | Status: ${ws.status}`,
    `Staleness: ${ws.staleness_verdict} | Conflict: ${ws.conflict_state} | Assignment: ${ws.assignment_state}`,
    `Branch: \`${ws.branch ?? "detached"}\` | Base: \`${ws.base_commit_sha?.slice(0, 12) ?? "none"}\` | Latest: \`${ws.latest_commit_sha?.slice(0, 12) ?? "none"}\``,
    ...(ws.external_ref ? [`Ref: ${sanitizeViewText(ws.external_ref)}`] : []),
    `Target Modules: ${sanitizeViewText(targetModules)}`,
  ]
  return renderBudgetedMarkdown(lines, maxTokens)
}

function buildWorkUnitMarkdown(wu: WorkUnitRecord, maxTokens: number, canonicalRoot: string): string {
  const targetModules = filterNoiseJsonPaths(wu.target_modules_json, canonicalRoot, true)
  const lines: string[] = [
    `# Work Unit: ${sanitizeViewText(wu.title)}`,
    `ID: \`${wu.work_unit_id}\` | Kind: ${wu.kind} | Status: ${wu.status}`,
    `Branch: \`${wu.branch ?? "detached"}\` | Base: \`${wu.base_commit_sha?.slice(0, 12) ?? "none"}\` | Latest: \`${wu.latest_commit_sha?.slice(0, 12) ?? "none"}\``,
    ...(wu.external_ref ? [`Ref: ${sanitizeViewText(wu.external_ref)}`] : []),
    `Target Modules: ${sanitizeViewText(targetModules)}`,
  ]
  return renderBudgetedMarkdown(lines, maxTokens)
}

function buildEpochMarkdown(epoch: CompactionEpochRecord, maxTokens: number, canonicalRoot: string): string {
  const touchedPaths = filterNoiseJsonPaths(epoch.touched_paths_json, canonicalRoot)
  const lines: string[] = [
    `# Epoch ${epoch.epoch_id} (seq ${epoch.seq}, ${epoch.kind})`,
    `Run: \`${epoch.run_id}\` | HEAD: \`${epoch.git_head_sha.slice(0, 12)}\` | Tree: \`${epoch.worktree_tree_sha.slice(0, 12)}\``,
    "",
    "## Summary",
    sanitizeViewText(epoch.summary_md),
    "",
    `Touched: ${sanitizeViewText(touchedPaths)}`,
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

export function writeMarkdownViews(
  homeDirInput: string | undefined,
  snapshot: MarkdownViewsSnapshot,
  options: WriteMarkdownViewsOptions = {},
): WriteMarkdownViewsResult {
  const homeDir = resolveHivemindHome(homeDirInput)
  mkdirSync(homeDir, { recursive: true, mode: 0o700 })
  chmodSync(homeDir, 0o700)

  const requestedCap = options.maxTokensPerView ?? DEFAULT_VIEW_TOKEN_CAP
  const maxTokens = Math.max(80, Math.min(MAX_VIEW_TOKEN_CAP, Math.trunc(requestedCap)))
  const atlasMaxTokens = options.maxTokensPerView !== undefined ? maxTokens : 800
  const cardMaxTokens = options.maxTokensPerView !== undefined ? maxTokens : 400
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

  recordWrite("00-INDEX.md", buildIndexMarkdown(snapshot, maxTokens))

  if ((snapshot.modules?.length ?? 0) > 0 || (snapshot.livingArtifacts?.length ?? 0) > 0) {
    recordWrite("01-ATLAS.md", buildAtlasMarkdown(snapshot, atlasMaxTokens))
  }

  const usedModNames = new Set<string>()
  for (const mod of snapshot.modules ?? []) {
    const baseSlug = slugifyFileSegment(mod.root_path === "." ? "root" : mod.root_path, "mod")
    let fileName = `${baseSlug}.md`
    if (usedModNames.has(fileName)) {
      fileName = `${baseSlug}-${sha256Hex(mod.module_id).slice(0, 6)}.md`
    }
    usedModNames.add(fileName)
    recordWrite(
      path.join("modules", fileName),
      buildModuleMarkdown(mod, cardMaxTokens, snapshot.project.canonical_root),
    )
  }

  const usedArtNames = new Set<string>()
  for (const art of snapshot.livingArtifacts ?? []) {
    const baseStem = slugifyFileSegment(art.artifact_id, "art")
    let fileName = `${baseStem}.md`
    if (usedArtNames.has(fileName)) {
      fileName = `${baseStem}-${sha256Hex(art.rel_path).slice(0, 6)}.md`
    }
    usedArtNames.add(fileName)
    recordWrite(path.join("artifacts", fileName), buildArtifactMarkdown(art, cardMaxTokens))
  }

  for (const ws of snapshot.workstreams ?? []) {
    const wsSlug = resolveWorkstreamFileSlug(ws)
    recordWrite(
      path.join("workstreams", `${wsSlug}.md`),
      buildWorkstreamMarkdown(ws, maxTokens, snapshot.project.canonical_root),
    )
  }

  for (const wu of snapshot.workUnits ?? []) {
    const wuSlug = resolveWorkUnitFileSlug(wu)
    recordWrite(
      path.join("work-units", `wu_${wuSlug}.md`),
      buildWorkUnitMarkdown(wu, maxTokens, snapshot.project.canonical_root),
    )
  }

  const usedEpochNames = new Set<string>()
  for (const ep of snapshot.epochs ?? []) {
    const baseStem = sanitizeEpochFileStem(ep.epoch_id)
    let fileName = `${baseStem}.md`
    if (usedEpochNames.has(fileName)) {
      fileName = `${baseStem}-${sha256Hex(ep.epoch_id).slice(0, 6)}.md`
    }
    usedEpochNames.add(fileName)
    recordWrite(
      path.join("epochs", fileName),
      buildEpochMarkdown(ep, maxTokens, snapshot.project.canonical_root),
    )
  }

  const usedPatternNames = new Set<string>()
  for (const pat of snapshot.patterns ?? []) {
    const baseSlug = slugifyFileSegment(pat.normalized_sig, "pattern")
    let fileName = `pat_${pat.category}_${baseSlug}.md`
    if (usedPatternNames.has(fileName)) {
      const suffix = pat.pattern_id.split("_").pop()?.slice(0, 6) ?? "1"
      fileName = `pat_${pat.category}_${baseSlug}-${suffix}.md`
    }
    usedPatternNames.add(fileName)
    recordWrite(path.join("patterns", fileName), buildPatternMarkdown(pat, maxTokens))
  }

  return { projectDir, filesWritten, tokenCounts }
}
