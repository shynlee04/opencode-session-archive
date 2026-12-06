import type { Database } from "bun:sqlite"
import {
  mintDecisionId,
  normalizeRepoPath,
  type ArtifactLifecycleStatus,
  type LivingArtifactRecord,
  type RetrospectiveNoteRecord,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"

const VALID_LIFECYCLE_STATUSES = new Set<ArtifactLifecycleStatus>([
  "draft",
  "active",
  "verified",
  "superseded",
  "archived",
])

export function mapArtifactLifecycleStatus(raw: string | null): ArtifactLifecycleStatus {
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

export function listUntrackedRepoFiles(repoRoot: string): string[] {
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

export function collectGitFileTimestamps(
  repoRoot: string,
): Map<string, { firstAt: number; lastAt: number; lastSha: string }> {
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

export function resolveArtifactWorkstreamId(
  relPath: string,
  workstreamIdByPath?: ReadonlyMap<string, string>,
  defaultWorkstreamId?: string | null,
): string | null {
  const norm = normalizeRepoPath(relPath)
  if (norm && workstreamIdByPath) {
    const direct = workstreamIdByPath.get(norm) ?? workstreamIdByPath.get(norm.toLowerCase())
    if (direct && direct.trim()) return direct.trim()
  }
  const fallback = (defaultWorkstreamId ?? "").trim()
  return fallback || null
}

export function collectArtifactWorkstreamBindingsFromDb(
  db: Database,
  projectId: string,
): Map<string, string> {
  const out = new Map<string, string>()

  // 1. Live working_tree_delta bindings (most recent active workstream touching the artifact)
  try {
    const deltaRows = db
      .query(
        "SELECT d.rel_path, d.workstream_id FROM working_tree_delta d JOIN worktree w ON w.worktree_id = d.worktree_id WHERE w.project_id = ? AND d.workstream_id IS NOT NULL ORDER BY d.updated_at DESC",
      )
      .all(projectId) as Array<{ rel_path: string; workstream_id: string }>
    for (const row of deltaRows) {
      const norm = normalizeRepoPath(row.rel_path)
      if (norm && row.workstream_id && !out.has(norm)) {
        out.set(norm, row.workstream_id)
      }
    }
  } catch {
    // intentional: ignore binding lookup errors on partial or unmigrated DB fixtures
  }

  // 2. Attributed commit_batch bindings for files touched in commits tied to a workstream
  try {
    const commitRows = db
      .query(
        "SELECT g.rel_path, c.workstream_id FROM git_file_event g JOIN commit_batch c ON c.project_id = g.project_id AND c.commit_sha = g.commit_sha WHERE g.project_id = ? AND c.workstream_id IS NOT NULL ORDER BY g.committed_at DESC LIMIT 500",
      )
      .all(projectId) as Array<{ rel_path: string; workstream_id: string }>
    for (const row of commitRows) {
      const norm = normalizeRepoPath(row.rel_path)
      if (norm && row.workstream_id && !out.has(norm)) {
        out.set(norm, row.workstream_id)
      }
    }
  } catch {
    // intentional: ignore binding lookup errors on partial or unmigrated DB fixtures
  }

  return out
}

function extractFirstDecisionParagraph(rawContent: string): string | null {
  const match = /(?:^|\r?\n)##\s+Decision[ \t]*\r?\n+([\s\S]*?)(?=\r?\n##\s+|$)/i.exec(rawContent)
  if (!match) return null
  const lines = match[1]!
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/^[-*]\s+/, ""))
    .filter((l) => l.length > 0 && !l.startsWith("```") && !l.startsWith("#"))
  const first = lines[0]?.replace(/\s+/g, " ").trim() ?? ""
  return first.length >= 12 ? first.slice(0, 240) : null
}

function parseDecisionsTsvNotes(
  artifact: LivingArtifactRecord,
  rawContent: string,
  nowMs: number,
): RetrospectiveNoteRecord[] {
  const lines = rawContent.split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim().length > 0)
  if (lines.length < 2) return []

  const headerCols = lines[0]!.split("\t").map((c) => c.trim().toLowerCase())
  const idIdx = headerCols.findIndex((c) => c === "id" || c === "#" || c === "num" || c === "seq")
  const summaryIdx = headerCols.findIndex(
    (c) => c === "decision" || c === "summary" || c === "title" || c === "rationale" || c === "resolution",
  )
  const statusIdx = headerCols.findIndex((c) => c === "status" || c === "state")
  if (summaryIdx < 0) return []

  const notes: RetrospectiveNoteRecord[] = []
  for (let i = 1; i < lines.length; i += 1) {
    const cols = lines[i]!.split("\t").map((c) => c.trim())
    const summaryText = (cols[summaryIdx] ?? "").replace(/\s+/g, " ").trim()
    if (summaryText.length < 8) continue
    const explicitRowId = idIdx >= 0 ? (cols[idIdx] ?? "").trim() : ""
    const rowId = explicitRowId || String(i)
    const rawStatus = statusIdx >= 0 ? (cols[statusIdx] ?? "").trim().toLowerCase() : "active"
    const status: RetrospectiveNoteRecord["status"] =
      rawStatus === "superseded" || rawStatus === "deprecated" || rawStatus === "replaced"
        ? "superseded"
        : rawStatus === "obsolete" || rawStatus === "rejected"
          ? "obsolete"
          : "active"
    const summary = rowId ? `[${rowId}] ${summaryText}`.slice(0, 280) : summaryText.slice(0, 280)
    const idSeed = explicitRowId
      ? `${artifact.project_id}:living:${artifact.rel_path}:${explicitRowId}`
      : `${artifact.project_id}:living:${artifact.rel_path}:${rowId}:${summary}`
    const retroId = mintDecisionId(sha256Hex(idSeed).slice(0, 12))
    notes.push({
      retro_id: retroId,
      project_id: artifact.project_id,
      kind: "decision",
      scope: "project",
      target_ref: artifact.rel_path,
      category: "architecture",
      summary,
      evidence_ref: artifact.checked_at_head_sha ?? artifact.rel_path,
      status,
      updated_at: artifact.updated_at || nowMs,
    })
  }
  return notes
}

export function extractRetrospectiveNotesFromLivingArtifact(
  artifact: LivingArtifactRecord,
  rawContent: string,
  nowMs: number,
): RetrospectiveNoteRecord[] {
  if (artifact.artifact_family !== "architecture_decision") return []

  if (artifact.artifact_subtype === "decisions_ledger") {
    return parseDecisionsTsvNotes(artifact, rawContent, nowMs)
  }

  if (artifact.artifact_subtype !== "adr") return []
  const title = artifact.title.trim()
  if (!title || title.length < 4) return []
  const decisionDetail = extractFirstDecisionParagraph(rawContent)
  const summary = decisionDetail ? `${title} — ${decisionDetail}`.slice(0, 280) : title.slice(0, 280)
  const status: RetrospectiveNoteRecord["status"] =
    artifact.lifecycle_status === "superseded"
      ? "superseded"
      : artifact.lifecycle_status === "archived"
        ? "obsolete"
        : "active"

  const retroId = mintDecisionId(
    sha256Hex(`${artifact.project_id}:living_adr:${artifact.rel_path}`).slice(0, 12),
  )
  return [
    {
      retro_id: retroId,
      project_id: artifact.project_id,
      kind: "decision",
      scope: artifact.owning_module_id ? "module" : "project",
      target_ref: artifact.rel_path,
      category: "architecture",
      summary,
      evidence_ref: artifact.checked_at_head_sha ?? artifact.rel_path,
      status,
      updated_at: artifact.updated_at || nowMs,
    },
  ]
}
