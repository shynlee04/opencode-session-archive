import type { Database } from "bun:sqlite"
import {
  NotAGitRepoError,
  mintCommitBatchId,
  normalizeRepoPath,
  type ChangeSector,
  type CommitBatchRecord,
  type GitFileEventRecord,
  type GitFileOp,
  type ModuleNodeRecord,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import { runImmediate, upsertCommitBatchesBatch, upsertGitFileEventsBatch } from "../../store/index.ts"
import {
  computeBatchPatchIds,
  computeBatchPatchIdsAsync,
  reconcileCommitRewrites,
  type SupersededCommitInfo,
} from "./commit-rewrites.ts"

export type { SupersededCommitInfo }
export { computeBatchPatchIds, computeBatchPatchIdsAsync }

export interface ParsedGitTrailers {
  readonly trailers: Record<string, string>
  readonly workUnitRef: string | null
  readonly harness: string | null
  readonly verifiedBy: string | null
  readonly prNumber: number | null
}

export interface IndexCommitHistoryOptions {
  readonly repoRoot: string
  readonly projectId: string
  readonly db?: Database
  readonly maxCommits?: number
  readonly syncPatchIdLimit?: number
  readonly asyncPatchIdLimit?: number
  readonly computeAsyncPatchIds?: boolean
  readonly scheduleAsyncWrite?: (fn: () => void) => Promise<void>
  readonly modules?: readonly ModuleNodeRecord[]
  readonly workUnitSlugToId?: ReadonlyMap<string, string>
}

export interface IndexCommitHistoryResult {
  readonly batches: readonly CommitBatchRecord[]
  readonly fileEvents: readonly GitFileEventRecord[]
  readonly supersededCommits: readonly SupersededCommitInfo[]
  readonly migratedWorkUnits: number
  readonly pendingPatchIdPromise: Promise<number> | null
}

interface ParsedRawCommit {
  readonly commitSha: string
  readonly parentShas: readonly string[]
  readonly treeSha: string
  readonly authorName: string
  readonly authorEmail: string
  readonly committedAt: number
  readonly summary: string
  readonly body: string
  readonly fileEvents: Array<{
    readonly relPath: string
    readonly oldPath: string | null
    readonly op: GitFileOp
    readonly additions: number
    readonly deletions: number
  }>
}

const GENERATED_RE =
  /(?:^|\/)(?:dist|build|out|\.next|coverage)\/|(?:\.min\.(?:js|css)|\.generated\.[^/]+|\.pb\.go|_pb2\.py|\.d\.ts)$|(?:^|\/)(?:package-lock\.json|bun\.lockb?|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|go\.sum)$/i
const TEST_RE =
  /(?:^|\/)(?:__tests__|tests?)\/|\.(?:test|spec)\.[^/]+$|(?:_test\.(?:go|py|rs)|^test_[^/]+\.py|_spec\.rb)$/i
const INFRA_RE =
  /^(?:\.github|\.gitlab-ci|\.buildkite|deploy|k8s|helm|terraform)\/|(?:^|\/)(?:Dockerfile[^/]*|docker-compose[^/]*|\.dockerignore|Jenkinsfile|Makefile|CMakeLists\.txt|BUILD\.bazel|WORKSPACE[^/]*)$|^(?:scripts|bin)\//i
const DOCS_RE = /\.(?:md|mdx|rst|adoc)$/i
const CONFIG_RE =
  /\.(?:json|jsonc|ya?ml|toml|ini|conf|cfg)$|(?:^|\/)(?:\.env[^/]*|\.eslintrc[^/]*|\.prettierrc[^/]*|\.gitignore|\.gitattributes|CODEOWNERS|tsconfig[^/]*\.json|pyproject\.toml|Cargo\.toml|go\.mod|package\.json)$/i

export function classifyChangeSector(relPath: string): ChangeSector {
  const norm = normalizeRepoPath(relPath)
  if (!norm) return "config"
  if (GENERATED_RE.test(norm)) return "generated"
  if (TEST_RE.test(norm)) return "test"
  if (INFRA_RE.test(norm)) return "infra"
  if (DOCS_RE.test(norm) || norm.startsWith("docs/") || norm.startsWith(".planning/")) return "docs"
  if (CONFIG_RE.test(norm)) return "config"
  return "code"
}

const TRAILER_LINE_RE = /^([A-Za-z][A-Za-z0-9-]{1,40}):\s+(.+?)\s*$/
const CHERRY_PICK_LINE_RE = /^\(cherry picked from commit [0-9a-f]{7,40}\)$/i
const TRAILER_CONTINUATION_RE = /^[ \t]+(\S.*)$/

export function parseGitTrailers(commitBody: string, subject = ""): ParsedGitTrailers {
  const trailers: Record<string, string> = {}
  const trimmedEnd = commitBody.trimEnd()
  if (trimmedEnd.trim().length > 0) {
    const paragraphs = trimmedEnd.split(/\r?\n[ \t]*\r?\n/)
    const lastParagraph = paragraphs[paragraphs.length - 1] ?? ""
    const rawLines = lastParagraph.split(/\r?\n/).filter((line) => line.trim().length > 0)
    const parsedEntries: Array<{ key: string; value: string }> = []
    let validTrailerBlock = rawLines.length > 0
    let lastWasTrailer = false

    for (const rawLine of rawLines) {
      if (TRAILER_CONTINUATION_RE.test(rawLine)) {
        if (!lastWasTrailer || parsedEntries.length === 0) {
          validTrailerBlock = false
          break
        }
        const prev = parsedEntries[parsedEntries.length - 1]!
        prev.value = `${prev.value} ${rawLine.trim()}`
        continue
      }
      const trimmedLine = rawLine.trim()
      if (CHERRY_PICK_LINE_RE.test(trimmedLine)) {
        lastWasTrailer = false
        continue
      }
      const m = TRAILER_LINE_RE.exec(trimmedLine)
      if (!m) {
        validTrailerBlock = false
        break
      }
      parsedEntries.push({ key: m[1]!, value: m[2]! })
      lastWasTrailer = true
    }

    if (validTrailerBlock && parsedEntries.length > 0) {
      for (const entry of parsedEntries) {
        trailers[entry.key] = entry.value
      }
    }
  }
  const getCi = (key: string): string | null => {
    const lower = key.toLowerCase()
    for (const [k, v] of Object.entries(trailers)) {
      if (k.toLowerCase() === lower) return v
    }
    return null
  }
  const prMatch = /\(#(\d+)\)|Merge pull request #(\d+)/i.exec(`${subject}\n${commitBody}`)
  const prNumber = prMatch ? Number.parseInt(prMatch[1] ?? prMatch[2] ?? "", 10) : null
  return {
    trailers,
    workUnitRef: getCi("Work-Unit"),
    harness: getCi("Harness"),
    verifiedBy: getCi("Verified-By"),
    prNumber: Number.isFinite(prNumber) ? prNumber : null,
  }
}

function parseGitCommitStream(raw: string): ParsedRawCommit[] {
  const commits: ParsedRawCommit[] = []
  for (const rec of raw.split("\x1e")) {
    const trimmed = rec.trim()
    if (!trimmed) continue
    const parts = trimmed.split("\x1f")
    if (parts.length < 8) continue
    const commitSha = parts[0]!.trim().toLowerCase()
    if (!/^[0-9a-f]{40}$/.test(commitSha)) continue
    const parentShas = parts[1]!.trim() ? parts[1]!.trim().toLowerCase().split(/\s+/) : []
    const treeSha = parts[2]!.trim().toLowerCase()
    const authorName = parts[3]!.trim()
    const authorEmail = parts[4]!.trim()
    const committedAt = (Number.parseInt(parts[5]!.trim(), 10) || 0) * 1000
    const summary = parts[6]!.trim()
    const rest = parts[7] ?? ""
    const nlIdx = rest.indexOf("\x1d")
    const body = (nlIdx === -1 ? rest : rest.slice(0, nlIdx)).trim()
    const statBlock = nlIdx === -1 ? "" : rest.slice(nlIdx + 1)

    const statByPath = new Map<string, { adds: number; dels: number }>()
    const events: ParsedRawCommit["fileEvents"] = []
    for (const line of statBlock.split(/\r?\n/)) {
      if (!line.trim()) continue
      const numMatch = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line)
      if (numMatch) {
        const adds = numMatch[1] === "-" ? 0 : Number.parseInt(numMatch[1]!, 10)
        const dels = numMatch[2] === "-" ? 0 : Number.parseInt(numMatch[2]!, 10)
        const rel = normalizeRepoPath(numMatch[3]!)
        if (rel) statByPath.set(rel, { adds, dels })
        continue
      }
      const cols = line.split("\t")
      const statusCode = cols[0]?.[0]
      if (statusCode === "A" || statusCode === "M" || statusCode === "D") {
        const rel = normalizeRepoPath(cols[1] ?? "")
        if (!rel) continue
        const s = statByPath.get(rel)
        events.push({ relPath: rel, oldPath: null, op: statusCode, additions: s?.adds ?? 0, deletions: s?.dels ?? 0 })
      } else if (statusCode === "R") {
        const oldPath = normalizeRepoPath(cols[1] ?? "")
        const rel = normalizeRepoPath(cols[2] ?? "")
        if (!rel) continue
        const s = statByPath.get(rel)
        events.push({ relPath: rel, oldPath: oldPath || null, op: "R", additions: s?.adds ?? 0, deletions: s?.dels ?? 0 })
      }
    }
    commits.push({ commitSha, parentShas, treeSha, authorName, authorEmail, committedAt, summary, body, fileEvents: events })
  }
  return commits
}

function resolvePrimarySector(sectors: readonly ChangeSector[]): ChangeSector {
  if (sectors.length === 0) return "code"
  const priority: readonly ChangeSector[] = ["code", "test", "infra", "config", "docs", "generated"]
  const counts = new Map<ChangeSector, number>()
  for (const s of sectors) counts.set(s, (counts.get(s) ?? 0) + 1)
  return priority.find((s) => counts.has(s)) ?? sectors[0]!
}

function matchModuleId(paths: readonly string[], modules: readonly ModuleNodeRecord[]): string | null {
  if (modules.length === 0 || paths.length === 0) return null
  const sorted = [...modules].sort((a, b) => b.root_path.length - a.root_path.length)
  for (const p of paths) {
    for (const m of sorted) {
      const root = m.root_path.replace(/\/+$/, "")
      if (root === "." || p === root || p.startsWith(`${root}/`)) return m.module_id
    }
  }
  return null
}

export function indexCommitHistory(options: IndexCommitHistoryOptions): IndexCommitHistoryResult {
  const { repoRoot, projectId, db } = options
  const maxCommits = Math.max(1, Math.trunc(options.maxCommits ?? 500))
  const syncLimit = Math.max(0, Math.trunc(options.syncPatchIdLimit ?? 50))
  const asyncLimit = Math.max(0, Math.trunc(options.asyncPatchIdLimit ?? 450))
  const modules = options.modules ?? []

  const revListProc = Bun.spawnSync(["git", "rev-list", "--all"], { cwd: repoRoot, stdout: "pipe", stderr: "pipe" })
  if (revListProc.exitCode !== 0 && !revListProc.stderr.toString("utf8").includes("does not have any commits")) {
    throw new NotAGitRepoError(repoRoot, revListProc.stderr.toString("utf8").trim())
  }
  const reachableSet = new Set(revListProc.stdout.toString("utf8").trim().split(/\r?\n/).filter(Boolean).map((s) => s.toLowerCase()))
  if (reachableSet.size === 0) {
    return { batches: [], fileEvents: [], supersededCommits: [], migratedWorkUnits: 0, pendingPatchIdPromise: null }
  }

  const logProc = Bun.spawnSync(
    ["git", "log", "--all", "-n", String(maxCommits), "--date-order", "--numstat", "--name-status", "--format=%x1e%H%x1f%P%x1f%T%x1f%an%x1f%ae%x1f%ct%x1f%s%x1f%b%x1d"],
    { cwd: repoRoot, stdout: "pipe", stderr: "pipe" },
  )
  if (logProc.exitCode !== 0) throw new NotAGitRepoError(repoRoot, logProc.stderr.toString("utf8").trim())

  const parsed = parseGitCommitStream(logProc.stdout.toString("utf8"))
  const syncShas: string[] = []
  const asyncShas: string[] = []
  for (const c of parsed) {
    if (c.parentShas.length > 1) continue
    let totalLines = 0
    for (const ev of c.fileEvents) totalLines += ev.additions + ev.deletions
    const isBulkOrGrafted = c.fileEvents.length > 200 || totalLines > 50_000
    if (!isBulkOrGrafted && syncShas.length < syncLimit) {
      syncShas.push(c.commitSha)
    } else if (asyncShas.length < asyncLimit) {
      asyncShas.push(c.commitSha)
    }
  }
  const syncPatchMap = computeBatchPatchIds(repoRoot, syncShas)

  let validWorkUnitIds: Set<string> | null = null
  const dbSlugToId = new Map<string, string>(options.workUnitSlugToId ?? [])
  if (db) {
    validWorkUnitIds = new Set<string>()
    const wuRows = db
      .query("SELECT workstream_id, slug FROM workstream WHERE project_id = ?")
      .all(projectId) as Array<{ workstream_id: string; slug: string }>
    for (const row of wuRows) {
      validWorkUnitIds.add(row.workstream_id)
      dbSlugToId.set(row.slug, row.workstream_id)
    }
  }

  const batches: CommitBatchRecord[] = []
  const fileEvents: GitFileEventRecord[] = []
  const total = parsed.length

  for (let idx = 0; idx < total; idx += 1) {
    const c = parsed[idx]!
    const parsedTrailers = parseGitTrailers(c.body, c.summary)
    const paths = c.fileEvents.map((e) => e.relPath)
    const moduleId = matchModuleId(paths, modules)
    const sectors = c.fileEvents.map((e) => classifyChangeSector(e.relPath))
    const candidateWorkUnitId = parsedTrailers.workUnitRef
      ? parsedTrailers.workUnitRef.startsWith("wu_")
        ? parsedTrailers.workUnitRef
        : (dbSlugToId.get(parsedTrailers.workUnitRef) ?? null)
      : null
    const workUnitId =
      candidateWorkUnitId && (!validWorkUnitIds || validWorkUnitIds.has(candidateWorkUnitId))
        ? candidateWorkUnitId
        : null
    const batchId = mintCommitBatchId(sha256Hex(`${projectId}:${c.commitSha}`).slice(0, 12))
    let additions = 0
    let deletions = 0
    const isBulkCommit = c.fileEvents.length > 500
    for (const ev of c.fileEvents) {
      additions += ev.additions
      deletions += ev.deletions
      if (!isBulkCommit) {
        fileEvents.push({
          project_id: projectId, rel_path: ev.relPath, commit_sha: c.commitSha, op: ev.op, old_path: ev.oldPath,
          sector: classifyChangeSector(ev.relPath), module_id: moduleId, additions: ev.additions, deletions: ev.deletions, committed_at: c.committedAt,
        })
      }
    }
    const storedPaths = paths.length > 200 ? paths.slice(0, 100) : paths
    batches.push({
      batch_id: batchId, project_id: projectId, work_unit_id: workUnitId, commit_sha: c.commitSha,
      parent_shas_json: JSON.stringify(c.parentShas), tree_sha: c.treeSha, patch_id: syncPatchMap.get(c.commitSha) ?? null,
      seq_order: total - idx, sector: resolvePrimarySector(sectors), module_id: moduleId, author_name: c.authorName, author_email: c.authorEmail,
      pr_number: parsedTrailers.prNumber, trailers_json: JSON.stringify(parsedTrailers.trailers),
      attributed_harness: parsedTrailers.harness ?? "external_git", attributed_run_id: null,
      file_count: c.fileEvents.length, additions, deletions, paths_json: JSON.stringify(storedPaths), summary: c.summary,
      is_reachable: reachableSet.has(c.commitSha) ? 1 : 0, superseded_by_sha: null, committed_at: c.committedAt,
    })
  }

  let supersededCommits: SupersededCommitInfo[] = []
  let migratedWorkUnits = 0
  if (db) {
    runImmediate(db, () => {
      upsertCommitBatchesBatch(db, batches)
      upsertGitFileEventsBatch(db, fileEvents)
      const reconciled = reconcileCommitRewrites(db, repoRoot, projectId, reachableSet, batches)
      supersededCommits = reconciled.superseded
      migratedWorkUnits = reconciled.migratedWorkUnits
    })
  }

  const shouldRunAsync = Boolean(db && options.computeAsyncPatchIds !== false && asyncShas.length > 0)
  const pendingPatchIdPromise = shouldRunAsync
    ? computeBatchPatchIdsAsync(repoRoot, asyncShas).then(async (patchMap) => {
        if (!db || patchMap.size === 0) return 0
        const applyUpdates = () => {
          runImmediate(db, () => {
            const stmt = db.query("UPDATE commit_batch SET patch_id = ? WHERE project_id = ? AND commit_sha = ?")
            for (const [sha, pid] of patchMap) stmt.run(pid, projectId, sha)
          })
        }
        try {
          if (options.scheduleAsyncWrite) {
            await options.scheduleAsyncWrite(applyUpdates)
          } else {
            applyUpdates()
          }
          return patchMap.size
        } catch {
          // intentional: store may have closed or scheduler aborted before async patch-id update finished
          return 0
        }
      })
    : null

  return { batches, fileEvents, supersededCommits, migratedWorkUnits, pendingPatchIdPromise }
}
