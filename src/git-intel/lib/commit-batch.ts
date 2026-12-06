import type { Database } from "bun:sqlite"
import path from "node:path"
import {
  NotAGitRepoError,
  mintCommitBatchId,
  normalizeRepoPath,
  type ChangeSector,
  type GitFileEventRecord,
  type GitFileOp,
  type ModuleNodeRecord,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import {
  runImmediate,
  upsertCommitBatchesBatch,
  upsertGitFileEventsBatch,
  type CommitBatchE4Input,
} from "../../store/index.ts"
import {
  computeBatchPatchIds,
  computeBatchPatchIdsAsync,
  reconcileCommitRewrites,
  type SupersededCommitInfo,
} from "./commit-rewrites.ts"
import {
  attributeCommitBatch,
  computeCommitCycleDurationMs,
  parseCommitTrailers,
  parseGitTrailers,
  type CommitAttributionDeltaCandidate,
  type CommitAttributionLoopCandidate,
  type CommitAttributionMethod,
  type CommitAttributionRunCandidate,
  type CommitAttributionWorkstreamCandidate,
  type CommitHookMatch,
  type ParsedGitTrailers,
  type TicketArtifactMatch,
} from "./commit-trailers.ts"

export type { ParsedGitTrailers, SupersededCommitInfo }
export { computeBatchPatchIds, computeBatchPatchIdsAsync, parseGitTrailers }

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
  readonly workstreamSlugToId?: ReadonlyMap<string, string>
  readonly runs?: readonly CommitAttributionRunCandidate[]
  readonly workflowLoops?: readonly CommitAttributionLoopCandidate[]
  readonly workingTreeDeltas?: readonly CommitAttributionDeltaCandidate[]
  readonly hookMatches?: readonly CommitHookMatch[]
  readonly ticketWorkstreamMap?: ReadonlyMap<string, TicketArtifactMatch>
  readonly commitFileSha256s?: ReadonlyMap<string, ReadonlyMap<string, string | null>>
  readonly nowMs?: number
}

export interface IndexCommitHistoryResult {
  readonly batches: readonly CommitBatchE4Input[]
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
  readonly authoredAt: number
  readonly committedAt: number
  readonly summary: string
  readonly body: string
  readonly fileEvents: Array<{ readonly relPath: string; readonly oldPath: string | null; readonly op: GitFileOp; readonly additions: number; readonly deletions: number }>
}

const GENERATED_RE =
  /(?:^|\/)(?:dist|build|out|\.next|coverage)\/|(?:\.min\.(?:js|css)|\.generated\.[^/]+|\.pb\.go|_pb2\.py|\.d\.ts)$|(?:^|\/)(?:package-lock\.json|bun\.lockb?|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|go\.sum)$/i
const TEST_RE = /(?:^|\/)(?:__tests__|tests?)\/|\.(?:test|spec)\.[^/]+$|(?:_test\.(?:go|py|rs)|^test_[^/]+\.py|_spec\.rb)$/i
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

function parseGitCommitStream(raw: string): ParsedRawCommit[] {
  const commits: ParsedRawCommit[] = []
  for (const rec of raw.split("\x1e")) {
    const trimmed = rec.trim()
    if (!trimmed) continue
    const parts = trimmed.split("\x1f")
    if (parts.length < 9) continue
    const commitSha = parts[0]!.trim().toLowerCase()
    if (!/^[0-9a-f]{40}$/.test(commitSha)) continue
    const parentShas = parts[1]!.trim() ? parts[1]!.trim().toLowerCase().split(/\s+/) : []
    const committedAt = (Number.parseInt(parts[6]!.trim(), 10) || 0) * 1000
    const authoredAtRaw = (Number.parseInt(parts[5]!.trim(), 10) || 0) * 1000
    const rest = parts[8] ?? ""
    const nlIdx = rest.indexOf("\x1d")
    const body = (nlIdx === -1 ? rest : rest.slice(0, nlIdx)).trim()
    const statBlock = nlIdx === -1 ? "" : rest.slice(nlIdx + 1)
    const statByPath = new Map<string, { adds: number; dels: number }>()
    const events: ParsedRawCommit["fileEvents"] = []
    for (const line of statBlock.split(/\r?\n/)) {
      if (!line.trim()) continue
      const numMatch = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line)
      if (numMatch) {
        const rel = normalizeRepoPath(numMatch[3]!)
        if (rel) statByPath.set(rel, { adds: numMatch[1] === "-" ? 0 : Number.parseInt(numMatch[1]!, 10), dels: numMatch[2] === "-" ? 0 : Number.parseInt(numMatch[2]!, 10) })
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
    commits.push({
      commitSha, parentShas, treeSha: parts[2]!.trim().toLowerCase(), authorName: parts[3]!.trim(), authorEmail: parts[4]!.trim(),
      authoredAt: authoredAtRaw > 0 ? authoredAtRaw : committedAt, committedAt, summary: parts[7]!.trim(), body, fileEvents: events,
    })
  }
  return commits
}

function resolvePrimarySector(sectors: readonly ChangeSector[]): ChangeSector {
  if (sectors.length === 0) return "code"
  const priority: readonly ChangeSector[] = ["code", "test", "infra", "config", "docs", "generated"]
  const counts = new Set(sectors)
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

function loadDbAttributionContext(db: Database, projectId: string, needModules: boolean) {
  const workstreams = (db.query("SELECT workstream_id AS workstreamId, slug, external_ref AS externalRef, branch FROM workstream WHERE project_id = ?").all(projectId) as CommitAttributionWorkstreamCandidate[])
  const workflowLoops = (db.query("SELECT workflow_loop_id AS workflowLoopId, workstream_id AS workstreamId, primary_run_id AS primaryRunId, started_at AS startedAt, ended_at AS endedAt FROM workflow_loop WHERE project_id = ?").all(projectId) as CommitAttributionLoopCandidate[])
  const runs = (db.query("SELECT run_id AS runId, root_run_id AS rootRunId, harness, workstream_id AS workstreamId, workflow_loop_id AS workflowLoopId, worktree_id AS worktreeId, status, created_at AS createdAt, completed_at AS completedAt FROM execution_run WHERE project_id = ?").all(projectId) as CommitAttributionRunCandidate[])
  const deltas = (db.query(
    "SELECT d.worktree_id AS worktreeId, d.rel_path AS relPath, d.attributing_run_id AS attributingRunId, d.workstream_id AS workstreamId, d.workflow_loop_id AS workflowLoopId, d.content_sha256 AS contentSha256, d.first_dirty_at AS firstDirtyAt, d.updated_at AS updatedAt FROM working_tree_delta d JOIN worktree w ON w.worktree_id = d.worktree_id WHERE w.project_id = ?",
  ).all(projectId) as CommitAttributionDeltaCandidate[])
  const modules = needModules
    ? (db.query("SELECT * FROM module_node WHERE project_id = ? AND valid_to IS NULL").all(projectId) as ModuleNodeRecord[])
    : []
  const ticketMap = new Map<string, TicketArtifactMatch>()
  for (const t of db.query("SELECT artifact_id, workstream_id, last_mutating_loop_id, rel_path, github_issue_num FROM living_artifact WHERE project_id = ? AND artifact_family = 'ticket'").all(projectId) as Array<{ artifact_id: string; workstream_id: string | null; last_mutating_loop_id: string | null; rel_path: string; github_issue_num: number | null }>) {
    const m: TicketArtifactMatch = { workstreamId: t.workstream_id, workflowLoopId: t.last_mutating_loop_id, artifactId: t.artifact_id }
    const base = path.basename(t.rel_path, path.extname(t.rel_path))
    ticketMap.set(base, m); ticketMap.set(base.toUpperCase(), m); ticketMap.set(t.rel_path, m); ticketMap.set(t.artifact_id, m)
    if (t.github_issue_num !== null) ticketMap.set(`#${t.github_issue_num}`, m)
  }
  const existingAttr = new Map<string, { workstreamId: string | null; workflowLoopId: string | null; attributionMethod: string; attributedHarness: string; attributedRunId: string | null }>()
  for (const row of db.query("SELECT commit_sha, workstream_id, workflow_loop_id, attribution_method, attributed_harness, attributed_run_id FROM commit_batch WHERE project_id = ?").all(projectId) as Array<{ commit_sha: string; workstream_id: string | null; workflow_loop_id: string | null; attribution_method: string; attributed_harness: string; attributed_run_id: string | null }>) {
    existingAttr.set(row.commit_sha, { workstreamId: row.workstream_id, workflowLoopId: row.workflow_loop_id, attributionMethod: row.attribution_method, attributedHarness: row.attributed_harness, attributedRunId: row.attributed_run_id })
  }
  return { workstreams, workflowLoops, runs, deltas, modules, ticketMap, existingAttr }
}

function readCommittedHashesForDeltaOverlap(repoRoot: string, commit: ParsedRawCommit, deltaPathSet: ReadonlySet<string>): Map<string, string | null> {
  const hashes = new Map<string, string | null>()
  for (const ev of commit.fileEvents) {
    if (ev.op === "D" || !deltaPathSet.has(ev.relPath)) continue
    const proc = Bun.spawnSync(["git", "show", `${commit.commitSha}:${ev.relPath}`], { cwd: repoRoot, stdout: "pipe", stderr: "pipe" })
    if (proc.exitCode === 0) hashes.set(ev.relPath, sha256Hex(proc.stdout))
  }
  return hashes
}

export function indexCommitHistory(options: IndexCommitHistoryOptions): IndexCommitHistoryResult {
  const { repoRoot, projectId, db } = options
  const nowMs = options.nowMs ?? Date.now()
  const maxCommits = Math.max(1, Math.trunc(options.maxCommits ?? 500))
  const syncLimit = Math.max(0, Math.trunc(options.syncPatchIdLimit ?? 50))
  const asyncLimit = Math.max(0, Math.trunc(options.asyncPatchIdLimit ?? 450))

  const revListProc = Bun.spawnSync(["git", "rev-list", "--all"], { cwd: repoRoot, stdout: "pipe", stderr: "pipe" })
  if (revListProc.exitCode !== 0 && !revListProc.stderr.toString("utf8").includes("does not have any commits")) {
    throw new NotAGitRepoError(repoRoot, revListProc.stderr.toString("utf8").trim())
  }
  const reachableSet = new Set(revListProc.stdout.toString("utf8").trim().split(/\r?\n/).filter(Boolean).map((s) => s.toLowerCase()))
  if (reachableSet.size === 0) {
    return { batches: [], fileEvents: [], supersededCommits: [], migratedWorkUnits: 0, pendingPatchIdPromise: null }
  }

  const logProc = Bun.spawnSync(
    ["git", "log", "--all", "-n", String(maxCommits), "--date-order", "--numstat", "--name-status", "--format=%x1e%H%x1f%P%x1f%T%x1f%an%x1f%ae%x1f%at%x1f%ct%x1f%s%x1f%b%x1d"],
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
    if (!isBulkOrGrafted && syncShas.length < syncLimit) syncShas.push(c.commitSha)
    else if (asyncShas.length < asyncLimit) asyncShas.push(c.commitSha)
  }
  const syncPatchMap = computeBatchPatchIds(repoRoot, syncShas)

  const dbCtx = db ? loadDbAttributionContext(db, projectId, !options.modules || options.modules.length === 0) : null
  const modules = options.modules && options.modules.length > 0 ? options.modules : (dbCtx?.modules ?? [])
  const workstreams: CommitAttributionWorkstreamCandidate[] = [...(dbCtx?.workstreams ?? [])]
  for (const map of [options.workUnitSlugToId, options.workstreamSlugToId]) {
    if (!map) continue
    for (const [slug, id] of map) {
      if (!workstreams.some((w) => w.workstreamId === id)) workstreams.push({ workstreamId: id, slug })
    }
  }
  const workflowLoops = options.workflowLoops ?? dbCtx?.workflowLoops ?? []
  const runs = options.runs ?? dbCtx?.runs ?? []
  const deltas = options.workingTreeDeltas ?? dbCtx?.deltas ?? []
  const ticketWorkstreamMap = options.ticketWorkstreamMap ?? dbCtx?.ticketMap
  const validWorkstreamIds = db ? new Set(workstreams.map((w) => w.workstreamId)) : undefined
  const validWorkflowLoopIds = db ? new Set(workflowLoops.map((l) => l.workflowLoopId)) : undefined
  const validRunIds = db ? new Set(runs.map((r) => r.runId)) : undefined
  const deltaPathSet = new Set(deltas.filter((d) => d.contentSha256).map((d) => normalizeRepoPath(d.relPath)).filter(Boolean))
  const runById = new Map(runs.map((r) => [r.runId, r]))
  const minRunWin = runs.length > 0 ? Math.min(...runs.map((r) => r.createdAt)) - 5_000 : Infinity
  const maxRunWin = runs.length > 0 ? Math.max(...runs.map((r) => (r.completedAt ?? nowMs))) + 120_000 : -Infinity

  const total = parsed.length
  const attrsByIdx = parsed.map((c) => {
    const parsedTrailers = parseCommitTrailers(c.body, c.summary)
    const paths = c.fileEvents.map((e) => e.relPath)
    let fileBlobSha256s = options.commitFileSha256s?.get(c.commitSha)
    if (!fileBlobSha256s && deltaPathSet.size > 0 && c.committedAt >= minRunWin && c.committedAt <= maxRunWin && paths.some((p) => deltaPathSet.has(p))) {
      fileBlobSha256s = readCommittedHashesForDeltaOverlap(repoRoot, c, deltaPathSet)
    }
    const attr = attributeCommitBatch({
      commitSha: c.commitSha, committedAt: c.committedAt, authoredAt: c.authoredAt, paths, parsedTrailers,
      fileBlobSha256s, hookMatches: options.hookMatches, workstreams, workflowLoops, runs,
      workingTreeDeltas: deltas, ticketWorkstreamMap, validWorkstreamIds, validWorkflowLoopIds, validRunIds, nowMs,
    })
    const prevDb = dbCtx?.existingAttr.get(c.commitSha)
    if (prevDb && attr.attributionMethod === "external_git" && (prevDb.workstreamId || prevDb.workflowLoopId || prevDb.attributedRunId)) {
      return {
        parsedTrailers, workstreamId: prevDb.workstreamId, workflowLoopId: prevDb.workflowLoopId,
        attributionMethod: prevDb.attributionMethod as CommitAttributionMethod,
        attributedHarness: prevDb.attributedHarness, attributedRunId: prevDb.attributedRunId, matchedFirstDirtyAt: attr.matchedFirstDirtyAt,
      }
    }
    return {
      parsedTrailers, workstreamId: attr.workstreamId, workflowLoopId: attr.workflowLoopId,
      attributionMethod: attr.attributionMethod, attributedHarness: attr.attributedHarness,
      attributedRunId: attr.attributedRunId, matchedFirstDirtyAt: attr.matchedFirstDirtyAt,
    }
  })

  const cycleDurations = new Array<number>(total).fill(0)
  const prevCommitByRun = new Map<string, number>()
  for (let idx = total - 1; idx >= 0; idx -= 1) {
    const c = parsed[idx]!, a = attrsByIdx[idx]!
    const runId = a.attributedRunId
    cycleDurations[idx] = computeCommitCycleDurationMs({
      authoredAt: c.authoredAt, committedAt: c.committedAt, runCreatedAt: runId ? runById.get(runId)?.createdAt : null,
      prevRunCommitAt: runId ? prevCommitByRun.get(runId) : null, firstDirtyAt: a.matchedFirstDirtyAt,
    })
    if (runId) prevCommitByRun.set(runId, c.committedAt)
  }

  const batches: CommitBatchE4Input[] = []
  const fileEvents: GitFileEventRecord[] = []
  for (let idx = 0; idx < total; idx += 1) {
    const c = parsed[idx]!, a = attrsByIdx[idx]!
    const paths = c.fileEvents.map((e) => e.relPath)
    const moduleId = matchModuleId(paths, modules)
    const sectors = c.fileEvents.map((e) => classifyChangeSector(e.relPath))
    const batchId = mintCommitBatchId(sha256Hex(`${projectId}:${c.commitSha}`).slice(0, 12))
    let additions = 0, deletions = 0
    const isBulkCommit = c.fileEvents.length > 500
    for (const ev of c.fileEvents) {
      additions += ev.additions; deletions += ev.deletions
      if (!isBulkCommit) {
        fileEvents.push({
          project_id: projectId, rel_path: ev.relPath, commit_sha: c.commitSha, op: ev.op, old_path: ev.oldPath,
          sector: classifyChangeSector(ev.relPath), module_id: moduleId, additions: ev.additions, deletions: ev.deletions, committed_at: c.committedAt,
        })
      }
    }
    const storedPaths = paths.length > 200 ? paths.slice(0, 100) : paths
    batches.push({
      batch_id: batchId, project_id: projectId, work_unit_id: a.workstreamId, workstream_id: a.workstreamId,
      workflow_loop_id: a.workflowLoopId, commit_sha: c.commitSha, parent_shas_json: JSON.stringify(c.parentShas),
      tree_sha: c.treeSha, patch_id: syncPatchMap.get(c.commitSha) ?? null, seq_order: total - idx,
      sector: resolvePrimarySector(sectors), module_id: moduleId, primary_module_id: moduleId,
      author_name: c.authorName, author_email: c.authorEmail, pr_number: a.parsedTrailers.prNumber,
      trailers_json: JSON.stringify(a.parsedTrailers.trailers), attribution_method: a.attributionMethod,
      attributed_harness: a.attributedHarness, attributed_run_id: a.attributedRunId,
      file_count: c.fileEvents.length, additions, deletions, paths_json: JSON.stringify(storedPaths),
      summary: c.summary, is_reachable: reachableSet.has(c.commitSha) ? 1 : 0, superseded_by_sha: null,
      authored_at: c.authoredAt, committed_at: c.committedAt, indexed_at: nowMs, cycle_duration_ms: cycleDurations[idx]!,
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
    for (const sup of supersededCommits) {
      if (!sup.supersededBySha) continue
      const idx = batches.findIndex((b) => b.commit_sha === sup.supersededBySha)
      if (idx !== -1) {
        const cur = batches[idx]!
        batches[idx] = {
          ...cur,
          workstream_id: cur.workstream_id ?? sup.migratedWorkstreamId,
          work_unit_id: cur.work_unit_id ?? sup.migratedWorkUnitId,
          workflow_loop_id: cur.workflow_loop_id ?? sup.migratedWorkflowLoopId,
        }
      }
    }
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
          if (options.scheduleAsyncWrite) await options.scheduleAsyncWrite(applyUpdates)
          else applyUpdates()
          return patchMap.size
        } catch {
          // intentional: store may have closed or scheduler aborted before async patch-id update finished
          return 0
        }
      })
    : null

  return { batches, fileEvents, supersededCommits, migratedWorkUnits, pendingPatchIdPromise }
}
