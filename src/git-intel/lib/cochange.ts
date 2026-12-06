import type { Database } from "bun:sqlite"
import {
  NotAGitRepoError,
  isCochangeExcludedPath,
  normalizeRepoPath,
  type CoChangeEdgeRecord,
} from "../../core/index.ts"
import { runImmediate, upsertCoChangeEdgesBatch, type CoChangeEdgeE4Input } from "../../store/index.ts"

export interface CoChangeCommitInput {
  readonly hash: string
  readonly files: readonly string[]
  readonly committedAt?: number
}

export interface ComputeCoChangeOptions {
  readonly repoRoot: string
  readonly projectId: string
  readonly db?: Database
  readonly maxCommits?: number
  readonly maxFilesPerCommit?: number
  readonly minCoCommits?: number
  readonly commitsOverride?: readonly CoChangeCommitInput[]
  readonly nowMs?: number
}

export interface ComputeCoChangeResult {
  readonly edges: readonly CoChangeEdgeE4Input[]
  readonly commitsScanned: number
  readonly commitsSkippedBulk: number
  readonly distinctFiles: number
}

export interface CoChangeNeighbor {
  readonly sourcePath: string
  readonly neighborPath: string
  readonly coCommits: number
  readonly probAGivenB: number
  readonly probBGivenA: number
  readonly probability: number
}

const EXTRA_COCHANGE_EXCLUDED_RE = /(?:^|\/)(?:\.session-archive|\.worktree|coverage)\//i

function isCochangePathIncluded(relPath: string): boolean {
  const norm = normalizeRepoPath(relPath)
  if (!norm) return false
  if (isCochangeExcludedPath(norm)) return false
  return !EXTRA_COCHANGE_EXCLUDED_RE.test(norm)
}

function parseGitLogNames(rawOutput: string): CoChangeCommitInput[] {
  const commits: CoChangeCommitInput[] = []
  let currentHash = ""
  let currentTime = 0
  let files: string[] = []
  let inCommit = false

  for (const rawLine of rawOutput.split(/\r?\n/)) {
    if (rawLine.startsWith("COMMIT:")) {
      if (inCommit && files.length > 0) {
        commits.push({ hash: currentHash, files: [...new Set(files)], committedAt: currentTime })
      }
      const rest = rawLine.slice("COMMIT:".length).trim()
      const [hashPart, tsPart] = rest.split(":")
      currentHash = (hashPart ?? "").trim()
      const sec = Number.parseInt(tsPart ?? "0", 10)
      currentTime = Number.isFinite(sec) && sec > 0 ? sec * 1000 : 0
      files = []
      inCommit = true
    } else if (inCommit) {
      const trimmed = normalizeRepoPath(rawLine.trim())
      if (trimmed) files.push(trimmed)
    }
  }
  if (inCommit && files.length > 0) {
    commits.push({ hash: currentHash, files: [...new Set(files)], committedAt: currentTime })
  }
  return commits
}

export function computePolyglotCoChange(options: ComputeCoChangeOptions): ComputeCoChangeResult {
  const { repoRoot, projectId, db } = options
  const maxCommits = Math.max(1, Math.trunc(options.maxCommits ?? 500))
  const maxFilesPerCommit = Math.min(15, Math.max(2, Math.trunc(options.maxFilesPerCommit ?? 15)))
  const minCoCommits = Math.max(2, Math.trunc(options.minCoCommits ?? 2))
  const nowMs = options.nowMs ?? Date.now()

  let commits: readonly CoChangeCommitInput[]
  if (options.commitsOverride !== undefined) {
    commits = options.commitsOverride
  } else {
    const proc = Bun.spawnSync(
      ["git", "log", "-n", String(maxCommits), "--pretty=format:COMMIT:%H:%ct", "--name-only"],
      { cwd: repoRoot, stdout: "pipe", stderr: "pipe" },
    )
    if (proc.exitCode !== 0) {
      const err = proc.stderr.toString("utf8").trim()
      if (err.includes("does not have any commits")) {
        commits = []
      } else {
        throw new NotAGitRepoError(repoRoot, err || undefined)
      }
    } else {
      commits = parseGitLogNames(proc.stdout.toString("utf8"))
    }
  }

  const seenHashes = new Set<string>()
  const fileCounts = new Map<string, number>()
  const pairStats = new Map<string, { count: number; firstAt: number; lastAt: number }>()
  let commitsSkippedBulk = 0

  for (const commit of commits) {
    if (seenHashes.has(commit.hash)) continue
    seenHashes.add(commit.hash)

    const rawDistinctCount = new Set(commit.files.map((f) => normalizeRepoPath(f)).filter(Boolean)).size
    const distinctFiles = [...new Set(commit.files.map((f) => normalizeRepoPath(f)).filter(isCochangePathIncluded))].sort()
    if (distinctFiles.length === 0) continue
    if (rawDistinctCount > maxFilesPerCommit || distinctFiles.length > maxFilesPerCommit) {
      commitsSkippedBulk += 1
      continue
    }

    const ts = commit.committedAt && commit.committedAt > 0 ? commit.committedAt : nowMs
    for (const f of distinctFiles) {
      fileCounts.set(f, (fileCounts.get(f) ?? 0) + 1)
    }

    for (let i = 0; i < distinctFiles.length; i += 1) {
      const pathA = distinctFiles[i]!
      for (let j = i + 1; j < distinctFiles.length; j += 1) {
        const pathB = distinctFiles[j]!
        if (!(pathA < pathB)) continue
        const key = `${pathA}\0${pathB}`
        const existing = pairStats.get(key)
        if (existing) {
          existing.count += 1
          if (ts < existing.firstAt) existing.firstAt = ts
          if (ts > existing.lastAt) existing.lastAt = ts
        } else {
          pairStats.set(key, { count: 1, firstAt: ts, lastAt: ts })
        }
      }
    }
  }

  const edges: CoChangeEdgeE4Input[] = []
  for (const [key, stat] of pairStats) {
    if (stat.count < minCoCommits) continue
    const sep = key.indexOf("\0")
    const pathA = key.slice(0, sep)
    const pathB = key.slice(sep + 1)
    const commitsA = fileCounts.get(pathA) ?? stat.count
    const commitsB = fileCounts.get(pathB) ?? stat.count
    const probAGivenB = commitsB > 0 ? stat.count / commitsB : 0
    const probBGivenA = commitsA > 0 ? stat.count / commitsA : 0

    edges.push({
      project_id: projectId,
      path_a: pathA,
      path_b: pathB,
      co_commits: stat.count,
      prob_a_given_b: Number(probAGivenB.toFixed(6)),
      prob_b_given_a: Number(probBGivenA.toFixed(6)),
      first_cochanged_at: stat.firstAt,
      last_cochanged_at: stat.lastAt,
      span_duration_ms: Math.max(0, stat.lastAt - stat.firstAt),
      updated_at: nowMs,
    })
  }

  edges.sort((a, b) => b.co_commits - a.co_commits || a.path_a.localeCompare(b.path_a) || a.path_b.localeCompare(b.path_b))

  if (db) {
    runImmediate(db, () => {
      db.query("DELETE FROM cochange_edge WHERE project_id = ?").run(projectId)
      upsertCoChangeEdgesBatch(db, edges)
    })
  }

  return {
    edges,
    commitsScanned: commits.length,
    commitsSkippedBulk,
    distinctFiles: fileCounts.size,
  }
}

export function queryCoChangeNeighborsFromDb(
  db: Database,
  projectId: string,
  targetPaths: readonly string[],
  limit = 25,
): CoChangeNeighbor[] {
  const targets = new Set(targetPaths.map((p) => normalizeRepoPath(p)).filter(Boolean))
  if (targets.size === 0) return []

  const rows = db
    .query("SELECT * FROM cochange_edge WHERE project_id = ?")
    .all(projectId) as CoChangeEdgeRecord[]

  const out: CoChangeNeighbor[] = []
  for (const row of rows) {
    if (targets.has(row.path_a)) {
      out.push({
        sourcePath: row.path_a,
        neighborPath: row.path_b,
        coCommits: row.co_commits,
        probAGivenB: row.prob_a_given_b,
        probBGivenA: row.prob_b_given_a,
        probability: row.prob_b_given_a,
      })
    } else if (targets.has(row.path_b)) {
      out.push({
        sourcePath: row.path_b,
        neighborPath: row.path_a,
        coCommits: row.co_commits,
        probAGivenB: row.prob_a_given_b,
        probBGivenA: row.prob_b_given_a,
        probability: row.prob_a_given_b,
      })
    }
  }

  out.sort((a, b) => b.probability - a.probability || b.coCommits - a.coCommits || a.neighborPath.localeCompare(b.neighborPath))
  return out.slice(0, Math.max(1, limit))
}
