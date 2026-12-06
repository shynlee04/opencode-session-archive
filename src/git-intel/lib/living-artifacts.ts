import { existsSync, lstatSync, readFileSync } from "node:fs"
import path from "node:path"
import {
  analyzeDocFactVerdict,
  classifyLivingArtifact,
  extractLivingArtifactMetadata,
  mintArtifactId,
  normalizeRepoPath,
  type ArtifactLifecycleStatus,
  type ClassificationTagRecord,
  type LivingArtifactClassification,
  type LivingArtifactRecord,
  type ModuleNodeRecord,
  type ProjectArtifactContract,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import type { EcosystemEdgeInput } from "./blob-atlas.ts"
import { listTrackedRepoFiles, resolveOwningModule } from "./module-scan.ts"

export interface ScanLivingArtifactsOptions {
  readonly repoRoot: string
  readonly projectId: string
  readonly modules?: readonly ModuleNodeRecord[]
  readonly trackedFiles?: readonly string[]
  readonly headSymbols?: ReadonlySet<string> | readonly string[]
  readonly headSha?: string | null
  readonly contract?: ProjectArtifactContract
  readonly nowMs?: number
  readonly includeUntracked?: boolean
}

export interface ScanLivingArtifactsResult {
  readonly artifacts: readonly LivingArtifactRecord[]
  readonly tags: readonly ClassificationTagRecord[]
  readonly edges: readonly EcosystemEdgeInput[]
  readonly rejectedCount: number
}

const MAX_ARTIFACT_BYTES = 524_288
const VALID_LIFECYCLE_STATUSES = new Set<ArtifactLifecycleStatus>([
  "draft",
  "active",
  "verified",
  "superseded",
  "archived",
])

function mapLifecycleStatus(raw: string | null): ArtifactLifecycleStatus {
  if (!raw) return "active"
  const lower = raw.trim().toLowerCase()
  if (VALID_LIFECYCLE_STATUSES.has(lower as ArtifactLifecycleStatus)) {
    return lower as ArtifactLifecycleStatus
  }
  if (lower === "done" || lower === "accepted" || lower === "approved" || lower === "engineering_verified") {
    return "verified"
  }
  if (lower === "deprecated" || lower === "obsolete" || lower === "replaced") {
    return "superseded"
  }
  if (lower === "proposed" || lower === "pending" || lower === "todo") {
    return "draft"
  }
  return "active"
}

function listUntrackedRepoFiles(repoRoot: string): string[] {
  const proc = Bun.spawnSync(["git", "ls-files", "-z", "--others", "--exclude-standard"], {
    cwd: repoRoot,
    stdout: "pipe",
    stderr: "pipe",
  })
  if (proc.exitCode !== 0) return []
  return proc.stdout
    .toString("utf8")
    .split("\0")
    .map((p) => normalizeRepoPath(p))
    .filter(Boolean)
}

function collectGitFileTimestamps(repoRoot: string): Map<string, { firstAt: number; lastAt: number; lastSha: string }> {
  const out = new Map<string, { firstAt: number; lastAt: number; lastSha: string }>()
  const proc = Bun.spawnSync(["git", "log", "-n", "200", "--pretty=format:COMMIT:%H:%ct", "--name-only"], {
    cwd: repoRoot,
    stdout: "pipe",
    stderr: "pipe",
  })
  if (proc.exitCode !== 0) return out
  let sha = ""
  let ts = 0
  for (const rawLine of proc.stdout.toString("utf8").split(/\r?\n/)) {
    if (rawLine.startsWith("COMMIT:")) {
      const [h, t] = rawLine.slice(7).split(":")
      sha = (h ?? "").trim().toLowerCase()
      const sec = Number.parseInt(t ?? "0", 10)
      ts = Number.isFinite(sec) && sec > 0 ? sec * 1000 : 0
    } else if (sha) {
      const rel = normalizeRepoPath(rawLine.trim())
      if (!rel) continue
      const prev = out.get(rel)
      if (!prev) {
        out.set(rel, { firstAt: ts, lastAt: ts, lastSha: sha })
      } else {
        if (ts > 0 && (prev.firstAt === 0 || ts < prev.firstAt)) prev.firstAt = ts
        if (ts > prev.lastAt) {
          prev.lastAt = ts
          prev.lastSha = sha
        }
      }
    }
  }
  return out
}

interface DraftArtifact {
  readonly record: LivingArtifactRecord
  readonly classification: LivingArtifactClassification
  readonly parentHint: string | null
}

function resolveParentArtifactId(
  draft: DraftArtifact,
  byLowerPath: ReadonlyMap<string, DraftArtifact>,
): string | null {
  const { rel_path: relPath, artifact_id: selfId } = draft.record
  const candidates: string[] = []
  if (draft.parentHint) {
    const raw = draft.parentHint.trim()
    const cleanRel = normalizeRepoPath(raw)
    if (cleanRel) candidates.push(cleanRel)
    const dirJoined = normalizeRepoPath(path.posix.join(path.posix.dirname(relPath), raw))
    if (dirJoined) candidates.push(dirJoined)
  }
  if (draft.classification.expectedParentHint) {
    const exp = normalizeRepoPath(draft.classification.expectedParentHint)
    if (exp) candidates.push(exp)
  }

  // Walk ancestor dirs for nested AGENTS.md or GLOSSARY.md
  if (draft.classification.subtype === "nested_agents_md" || draft.classification.subtype === "nested_glossary") {
    const targetName = draft.classification.subtype === "nested_agents_md" ? "AGENTS.md" : "GLOSSARY.md"
    let dir = path.posix.dirname(path.posix.dirname(relPath))
    while (dir && dir !== ".") {
      candidates.push(`${dir}/${targetName}`)
      dir = path.posix.dirname(dir)
    }
    candidates.push(targetName)
    if (targetName === "GLOSSARY.md") candidates.push("GLOSSARY-MAP.md")
  }

  for (const cand of candidates) {
    const found = byLowerPath.get(cand.toLowerCase())
    if (found && found.record.artifact_id !== selfId) {
      return found.record.artifact_id
    }
  }
  return null
}

function sortTopologically(records: readonly LivingArtifactRecord[]): LivingArtifactRecord[] {
  const byId = new Map(records.map((r) => [r.artifact_id, r]))
  const depthMemo = new Map<string, number>()
  const visiting = new Set<string>()

  const getDepth = (id: string): number => {
    const cached = depthMemo.get(id)
    if (cached !== undefined) return cached
    if (visiting.has(id)) return 0
    visiting.add(id)
    const rec = byId.get(id)
    const d = rec?.parent_artifact_id && byId.has(rec.parent_artifact_id) ? getDepth(rec.parent_artifact_id) + 1 : 0
    visiting.delete(id)
    depthMemo.set(id, d)
    return d
  }

  return [...records].sort((a, b) => getDepth(a.artifact_id) - getDepth(b.artifact_id) || a.rel_path.localeCompare(b.rel_path))
}

export function scanLivingArtifacts(options: ScanLivingArtifactsOptions): ScanLivingArtifactsResult {
  const { repoRoot, projectId } = options
  const now = options.nowMs ?? Date.now()
  const modules = options.modules ?? []
  const tracked = options.trackedFiles ?? listTrackedRepoFiles(repoRoot)
  const untracked = options.includeUntracked !== false ? listUntrackedRepoFiles(repoRoot) : []
  const allCandidates = [...new Set([...tracked, ...untracked])].sort()

  const contract: ProjectArtifactContract = options.contract ?? {
    tier: existsSync(path.join(repoRoot, "docs/agents/artifacts.md")) ? "1_standardized" : "0_default",
    moduleRoots: modules.map((m) => m.root_path),
  }

  const headPathSet = new Set(tracked.map((p) => normalizeRepoPath(p)).filter(Boolean))
  const fileTimes = collectGitFileTimestamps(repoRoot)

  const drafts: DraftArtifact[] = []
  const tags: ClassificationTagRecord[] = []
  let rejectedCount = 0

  for (const relPath of allCandidates) {
    const classification = classifyLivingArtifact(relPath, contract)
    if (!classification) {
      rejectedCount += 1
      continue
    }

    const abs = path.join(repoRoot, relPath)
    let raw = ""
    try {
      const st = lstatSync(abs)
      if (!st.isFile() || st.size > MAX_ARTIFACT_BYTES) continue
      const buf = readFileSync(abs)
      if (buf.includes(0)) continue
      raw = buf.toString("utf8")
    } catch {
      // intentional: skip unreadable or concurrently deleted living artifact
      continue
    }

    const meta = extractLivingArtifactMetadata(relPath, raw)
    const analysis = analyzeDocFactVerdict(raw, headPathSet, options.headSymbols)
    const owningMod = resolveOwningModule(relPath, modules)
    const artifactId = mintArtifactId(sha256Hex(`${projectId}:${relPath}`).slice(0, 12))
    const ts = fileTimes.get(relPath)
    const createdAt = ts && ts.firstAt > 0 ? ts.firstAt : now
    const updatedAt = ts && ts.lastAt > 0 ? ts.lastAt : now
    const semanticNormalized = raw
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .join("\n")

    const lifecycleStatus = mapLifecycleStatus(meta.lifecycleStatus)
    const conflictState = analysis.verdict === "CONTRADICTS_CODE" ? "ARTIFACT_CODE_CONTRADICTION" : "NONE"
    const stalenessVerdict =
      analysis.verdict === "CONTRADICTS_CODE" || analysis.verdict === "PARTIAL_DRIFT" ? "PARTIAL_DRIFT" : "VALID"

    drafts.push({
      classification,
      parentHint: meta.parentRef,
      record: {
        artifact_id: artifactId,
        project_id: projectId,
        parent_artifact_id: null,
        owning_module_id: owningMod?.module_id ?? null,
        workstream_id: null,
        last_mutating_loop_id: null,
        rel_path: relPath,
        artifact_family: classification.family,
        artifact_subtype: classification.subtype,
        title: meta.title ?? path.posix.basename(relPath),
        lifecycle_status: lifecycleStatus,
        fact_verdict: analysis.verdict,
        staleness_verdict: stalenessVerdict,
        conflict_state: conflictState,
        covered_digest: meta.coveredDigest,
        github_issue_num: meta.githubIssueNum,
        semantic_hash: sha256Hex(semanticNormalized).slice(0, 32),
        content_sha256: sha256Hex(raw),
        checked_at_head_sha: options.headSha ?? ts?.lastSha ?? null,
        created_at: createdAt,
        updated_at: updatedAt,
        ended_at: lifecycleStatus === "archived" || lifecycleStatus === "superseded" ? updatedAt : null,
        lifecycle_duration_ms: Math.max(0, updatedAt - createdAt),
        last_verified_at: now,
      },
    })

    for (const tag of meta.tags) {
      tags.push({
        project_id: projectId,
        entity_kind: "living_artifact",
        entity_id: artifactId,
        tag_namespace: tag.namespace,
        tag_value: tag.value,
        source: tag.source,
        applied_at: now,
        valid_to: null,
        duration_ms: 0,
      })
    }
  }

  const byLowerPath = new Map(drafts.map((d) => [d.record.rel_path.toLowerCase(), d]))
  const resolvedRecords: LivingArtifactRecord[] = []
  const edges: EcosystemEdgeInput[] = []

  for (const draft of drafts) {
    let parentId = resolveParentArtifactId(draft, byLowerPath)
    // Cycle guard
    if (parentId) {
      const seen = new Set<string>([draft.record.artifact_id])
      let cursor: string | null = parentId
      while (cursor) {
        if (seen.has(cursor)) {
          parentId = null
          break
        }
        seen.add(cursor)
        const p = drafts.find((d) => d.record.artifact_id === cursor)
        cursor = p ? resolveParentArtifactId(p, byLowerPath) : null
      }
    }

    const record: LivingArtifactRecord = {
      ...draft.record,
      parent_artifact_id: parentId,
    }
    resolvedRecords.push(record)

    if (parentId) {
      edges.push({
        src_id: parentId,
        dst_id: record.artifact_id,
        src_kind: "living_artifact",
        dst_kind: "living_artifact",
        edge_kind: "breaks_down_to",
        src_project_id: projectId,
        dst_project_id: projectId,
        is_tunnel: 0,
        weight: 1,
        confidence: 1,
        evidence_ref: record.rel_path,
        superseded_by_id: null,
        created_at: now,
        updated_at: now,
        valid_from: now,
        valid_to: null,
        duration_ms: 0,
      })
    }
    if (record.owning_module_id) {
      edges.push({
        src_id: record.artifact_id,
        dst_id: record.owning_module_id,
        src_kind: "living_artifact",
        dst_kind: "module_node",
        edge_kind: record.artifact_family === "quality_loop_artifact" ? "verifies" : "specifies",
        src_project_id: projectId,
        dst_project_id: projectId,
        is_tunnel: 0,
        weight: 1,
        confidence: 0.95,
        evidence_ref: record.rel_path,
        superseded_by_id: null,
        created_at: now,
        updated_at: now,
        valid_from: now,
        valid_to: null,
        duration_ms: 0,
      })
    }
  }

  return {
    artifacts: sortTopologically(resolvedRecords),
    tags,
    edges,
    rejectedCount,
  }
}
