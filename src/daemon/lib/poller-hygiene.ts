import type { Database } from "bun:sqlite"
import { existsSync, lstatSync, readFileSync } from "node:fs"
import path from "node:path"
import {
  EXCLUDED_NOISE_DIRS,
  isExcludedNoisePath,
  mintDecisionId,
  mintEcosystemEdgeId,
  mintPatternId,
  mintReceiptId,
  normalizeErrorSignature,
  normalizeRepoPath,
  scrubPortableText,
  validateLearnedPatternChain,
  type LearnedPatternCategory,
  type VerificationReceiptRecord,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import {
  classifyDeltaMateriality,
  computeCoveredPathsSha256,
  computeDirtyTreeDigest,
} from "../../git-intel/index.ts"
import {
  ORPHAN_RUNNING_CEILING_MS,
  safeRealpath,
  type ObservedCommandEvent,
} from "../../observers/index.ts"
import {
  autoCloseInactiveWorkstreams,
  runImmediate,
  updateLivingArtifactWorkstreamBindings,
  upsertEcosystemEdgesBatch,
  upsertLearnedPattern,
  upsertRetrospectiveNote,
  upsertVerificationReceipt,
  type LivingArtifactWorkstreamBinding,
} from "../../store/index.ts"
import {
  buildHandoffManifestInput,
  deliverableCardRelPath,
  extractRun8,
  hydrateRunsForProject,
  reassignWorkstreamInTx,
  rescueAttachments,
  slugifyHygieneSegment,
  stageHandoffBundleInTx,
  type HydratedEngineBRun,
  type RawCommitBatchRow,
  type ReassignWorkstreamResult,
  type StageHandoffParams,
  type StageHandoffResult,
} from "./handoff-stage.ts"
import { invalidateStaleReceiptsInTx } from "./poller-autoreg.ts"

export {
  buildHandoffManifestInput,
  deliverableCardRelPath,
  extractRun8,
  hydrateRunsForProject,
  reassignWorkstreamInTx,
  rescueAttachments,
  slugifyHygieneSegment,
  stageHandoffBundleInTx,
  type HydratedEngineBRun,
  type RawCommitBatchRow,
  type ReassignWorkstreamResult,
  type StageHandoffParams,
  type StageHandoffResult,
}

const UNBORN_SHA = "0".repeat(40)
const yieldEventLoop = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

export interface LiveProjectGitSnapshot {
  readonly projectId: string
  readonly canonicalRoot: string
  readonly defaultBranch: string
  readonly headSha: string
  readonly dirtyTreeDigest: string
  readonly dirtyFiles: ReadonlyArray<{ readonly relPath: string; readonly kind: string }>
  readonly liveMaterialFileMtimes: ReadonlyMap<string, number>
  readonly liveHeadCommitMs: number | null
}

async function readLiveHeadCommitMs(repoRoot: string): Promise<number | null> {
  try {
    const proc = Bun.spawn(["git", "show", "-s", "--format=%ct", "HEAD"], { cwd: repoRoot, stdout: "pipe", stderr: "pipe" })
    const [exitCode, stdout] = await Promise.all([proc.exited, new Response(proc.stdout).text()])
    if (exitCode !== 0) return null
    const sec = Number.parseInt(stdout.trim(), 10)
    return Number.isFinite(sec) && sec > 0 ? sec * 1000 : null
  } catch {
    // intentional: unborn HEAD or unreadable repo returns null commit timestamp
    return null
  }
}

export async function prepareLiveProjectGitSnapshots(
  db: Database,
  projectIds: Iterable<string>,
): Promise<Map<string, LiveProjectGitSnapshot>> {
  const uniqueIds = [...new Set(projectIds)]
  const out = new Map<string, LiveProjectGitSnapshot>()
  if (uniqueIds.length === 0) return out
  const selectProj = db.query("SELECT project_id, canonical_root, default_branch, last_head_sha FROM project WHERE project_id = ?")
  for (const pid of uniqueIds) {
    const row = selectProj.get(pid) as {
      project_id: string
      canonical_root: string
      default_branch: string
      last_head_sha: string | null
    } | null
    if (!row || !existsSync(row.canonical_root)) continue
    try {
      const digest = await computeDirtyTreeDigest(row.canonical_root, {
        includeUntracked: true,
        excludePrefixes: EXCLUDED_NOISE_DIRS,
      })
      const liveMaterialFileMtimes = new Map<string, number>()
      for (const df of digest.dirtyFiles) {
        if ((df.kind !== "file" && df.kind !== "symlink") || isExcludedNoisePath(df.relPath, row.canonical_root)) continue
        if (classifyDeltaMateriality(df.relPath).materiality !== "material") continue
        try {
          liveMaterialFileMtimes.set(df.relPath, lstatSync(path.join(row.canonical_root, df.relPath)).mtimeMs)
        } catch {
          // intentional: file disappeared between git status and stat
        }
      }
      out.set(pid, {
        projectId: row.project_id,
        canonicalRoot: row.canonical_root,
        defaultBranch: row.default_branch,
        headSha: digest.headSha ?? row.last_head_sha ?? UNBORN_SHA,
        dirtyTreeDigest: digest.dirtyTreeDigest,
        dirtyFiles: digest.dirtyFiles,
        liveMaterialFileMtimes,
        liveHeadCommitMs: await readLiveHeadCommitMs(row.canonical_root),
      })
    } catch {
      // intentional: non-git or unreadable repo checkout skips live snapshot
    }
    await yieldEventLoop()
  }
  return out
}

function collectPassiveDiffStats(
  repoRoot: string,
  fromHead: string,
  toHead: string,
  dirtyFiles: ReadonlyArray<{ readonly relPath: string; readonly kind: string }>,
): { readonly files: string[]; readonly loc: number } {
  const fileSet = new Set<string>()
  let totalLoc = 0
  const addNumstat = (raw: string) => {
    for (const line of raw.split(/\r?\n/)) {
      const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line.trim())
      if (!m) continue
      const adds = m[1] === "-" ? 0 : Number.parseInt(m[1]!, 10)
      const dels = m[2] === "-" ? 0 : Number.parseInt(m[2]!, 10)
      const rel = normalizeRepoPath(m[3]!)
      if (rel && !isExcludedNoisePath(rel, repoRoot)) {
        fileSet.add(rel)
        totalLoc += adds + dels
      }
    }
  }
  if (fromHead && toHead && fromHead !== UNBORN_SHA && toHead !== UNBORN_SHA && fromHead !== toHead) {
    const diff = Bun.spawnSync(["git", "diff", "--numstat", fromHead, toHead], { cwd: repoRoot, stdout: "pipe", stderr: "pipe" })
    if (diff.exitCode === 0) addNumstat(diff.stdout.toString("utf8"))
  }
  if (toHead && toHead !== UNBORN_SHA) {
    const wtDiff = Bun.spawnSync(["git", "diff", "--numstat", "HEAD"], { cwd: repoRoot, stdout: "pipe", stderr: "pipe" })
    if (wtDiff.exitCode === 0) addNumstat(wtDiff.stdout.toString("utf8"))
  }
  for (const df of dirtyFiles) {
    if (fileSet.has(df.relPath) || isExcludedNoisePath(df.relPath, repoRoot)) continue
    fileSet.add(df.relPath)
    if (df.kind === "file") {
      try {
        const abs = path.join(repoRoot, df.relPath)
        const st = lstatSync(abs)
        if (st.isFile() && st.size <= 512_000) totalLoc += readFileSync(abs, "utf8").split(/\r?\n/).length
      } catch {
        // intentional: unreadable dirty file contributes 0 LOC
      }
    }
  }
  return { files: [...fileSet].sort(), loc: totalLoc }
}

function inferPassivePatternCategory(command: string): LearnedPatternCategory {
  const lower = command.toLowerCase()
  if (/\b(?:test|vitest|jest|pytest|mocha)\b/.test(lower)) return "test"
  if (/\b(?:build|tsc|typecheck|compile|cargo\s+build|go\s+build)\b/.test(lower)) return "build"
  return "pitfall"
}

function resolveMatchingModuleId(
  modules: ReadonlyArray<{ readonly module_id: string; readonly root_path: string }>,
  candidatePaths: readonly string[],
): string | null {
  if (modules.length === 0) return null
  const sorted = [...modules].sort(
    (a, b) =>
      (b.root_path === "." ? 0 : b.root_path.replace(/\/+$/, "").length) -
      (a.root_path === "." ? 0 : a.root_path.replace(/\/+$/, "").length),
  )
  for (const rel of candidatePaths) {
    const cleanRel = normalizeRepoPath(rel)
    if (!cleanRel) continue
    for (const mod of sorted) {
      const root = mod.root_path.replace(/\/+$/, "")
      if (root !== "." && (cleanRel === root || cleanRel.startsWith(`${root}/`))) return mod.module_id
    }
  }
  return sorted.find((m) => m.root_path !== ".")?.module_id ?? sorted[0]?.module_id ?? null
}

function resolveProjectIdForCommandEvent(
  event: ObservedCommandEvent,
  runLookup: ReadonlyMap<string, { readonly project_id: string; readonly work_unit_id: string | null }>,
  projects: ReadonlyArray<{ readonly project_id: string; readonly realRoot: string }>,
  worktrees: ReadonlyArray<{ readonly project_id: string; readonly realPath: string }>,
  fallbackProjectId?: string,
): string | null {
  if (event.runId && runLookup.has(event.runId)) return runLookup.get(event.runId)!.project_id
  if (event.worktreePath) {
    const realWt = safeRealpath(event.worktreePath)
    for (const wt of worktrees) if (realWt === wt.realPath || realWt.startsWith(`${wt.realPath}/`)) return wt.project_id
    let bestPid: string | null = null
    let bestLen = -1
    for (const p of projects) {
      if ((realWt === p.realRoot || realWt.startsWith(`${p.realRoot}/`)) && p.realRoot.length > bestLen) {
        bestLen = p.realRoot.length
        bestPid = p.project_id
      }
    }
    if (bestPid) return bestPid
  }
  return fallbackProjectId ?? null
}

function computeMaxMaterialEditMs(
  canonicalRoot: string,
  snap: LiveProjectGitSnapshot | undefined,
  deltaRows: ReadonlyArray<{ readonly rel_path: string; readonly updated_at: number }>,
): number | null {
  let maxMs: number | null = null
  const bump = (ts: number) => {
    if (Number.isFinite(ts) && ts > 0 && (maxMs === null || ts > maxMs)) maxMs = ts
  }
  if (snap) for (const mtime of snap.liveMaterialFileMtimes.values()) bump(mtime)
  for (const d of deltaRows) {
    if (snap?.liveMaterialFileMtimes.has(d.rel_path)) {
      bump(snap.liveMaterialFileMtimes.get(d.rel_path)!)
      continue
    }
    const abs = path.join(canonicalRoot, d.rel_path)
    if (existsSync(abs)) {
      try {
        bump(lstatSync(abs).mtimeMs)
        continue
      } catch {
        // intentional: fall back to DB delta timestamp when lstat fails
      }
    }
    bump(d.updated_at)
  }
  return maxMs
}

export function persistObservedCommandEventsInTx(
  db: Database,
  events: readonly ObservedCommandEvent[],
  snapshotsByProjectId: ReadonlyMap<string, LiveProjectGitSnapshot>,
  fallbackProjectId?: string,
): { readonly receiptsPersisted: number; readonly patternsSynthesized: number } {
  if (events.length === 0) return { receiptsPersisted: 0, patternsSynthesized: 0 }
  const sortedEvents = [...events].sort((a, b) => a.completedAt - b.completedAt)
  const projects = (
    db.query("SELECT project_id, canonical_root, default_branch, last_head_sha FROM project").all() as Array<{
      project_id: string
      canonical_root: string
      default_branch: string
      last_head_sha: string | null
    }>
  ).map((p) => ({ ...p, realRoot: safeRealpath(p.canonical_root) }))
  if (projects.length === 0) return { receiptsPersisted: 0, patternsSynthesized: 0 }

  const projectById = new Map(projects.map((p) => [p.project_id, p]))
  const worktrees = (
    db.query("SELECT project_id, path FROM worktree").all() as Array<{ project_id: string; path: string }>
  ).map((w) => ({ project_id: w.project_id, realPath: safeRealpath(w.path) }))
  const runRows = db
    .query("SELECT run_id, project_id, workstream_id AS work_unit_id FROM execution_run")
    .all() as Array<{ run_id: string; project_id: string; work_unit_id: string | null }>
  const runLookup = new Map(runRows.map((r) => [r.run_id, r]))

  let receiptsPersisted = 0
  let patternsSynthesized = 0

  runImmediate(db, () => {
    const existingReceiptCheck = db.query("SELECT 1 AS ok FROM verification_receipt WHERE receipt_id = ?")
    const latestCommitQuery = db.query("SELECT MAX(committed_at) AS max_ts FROM commit_batch WHERE project_id = ? AND is_reachable = 1")
    const materialDeltasQuery = db.query(
      "SELECT d.rel_path, d.updated_at FROM working_tree_delta d JOIN worktree w ON w.worktree_id = d.worktree_id WHERE w.project_id = ? AND d.materiality = 'material'",
    )
    const modulesQuery = db.query("SELECT module_id, root_path FROM module_node WHERE project_id = ?")
    const prevSameCmdQuery = db.query("SELECT * FROM verification_receipt WHERE project_id = ? AND command = ? ORDER BY completed_at DESC LIMIT 1")
    const prevScopeFailQuery = db.query(
      "SELECT * FROM verification_receipt WHERE project_id = ? AND receipt_scope = ? AND (exit_code != 0 OR outcome = 'fail') AND completed_at >= ? ORDER BY completed_at DESC LIMIT 1",
    )
    const recentTouchedPathsQuery = db.query(
      "SELECT DISTINCT rel_path FROM git_file_event WHERE project_id = ? AND indexed_at >= ? LIMIT 20",
    )
    const invalidatedProjects = new Set<string>()

    for (const ev of sortedEvents) {
      const projectId = resolveProjectIdForCommandEvent(ev, runLookup, projects, worktrees, fallbackProjectId)
      const proj = projectId ? projectById.get(projectId) : undefined
      if (!projectId || !proj) continue

      const snap = snapshotsByProjectId.get(projectId)
      if (snap && !invalidatedProjects.has(projectId)) {
        invalidatedProjects.add(projectId)
        invalidateStaleReceiptsInTx(db, proj.canonical_root, projectId, snap.headSha, snap.dirtyTreeDigest)
      }

      const receiptId = mintReceiptId(sha256Hex(`${projectId}:${ev.eventId}`).slice(0, 12))
      if ((existingReceiptCheck.get(receiptId) as { ok?: number } | null)?.ok === 1) continue

      const dbCommitAt = (latestCommitQuery.get(projectId) as { max_ts: number | null } | null)?.max_ts ?? null
      const liveCommitAt = snap?.liveHeadCommitMs ?? null
      const latestCommitAt =
        dbCommitAt !== null && liveCommitAt !== null ? Math.max(dbCommitAt, liveCommitAt) : (dbCommitAt ?? liveCommitAt)
      const maxMaterialEditAt = computeMaxMaterialEditMs(
        proj.canonical_root,
        snap,
        materialDeltasQuery.all(projectId) as Array<{ rel_path: string; updated_at: number }>,
      )

      const staleByCommit = latestCommitAt !== null && latestCommitAt > ev.completedAt
      const staleByEdit = maxMaterialEditAt !== null && maxMaterialEditAt > ev.completedAt
      const isStale: 0 | 1 = staleByCommit || staleByEdit ? 1 : 0
      const freshnessState = staleByCommit ? "stale_by_commit" : staleByEdit ? "stale_by_edit" : "current"
      const gitHeadSha = snap?.headSha ?? proj.last_head_sha ?? UNBORN_SHA
      const dirtyTreeDigest =
        isStale === 1
          ? sha256Hex(`stale:${ev.eventId}:${ev.completedAt}`)
          : (snap?.dirtyTreeDigest ?? sha256Hex(`clean:${gitHeadSha}`))
      const coveredShaMap =
        isStale === 0 && snap
          ? computeCoveredPathsSha256(
              snap.canonicalRoot,
              snap.dirtyFiles.filter((f) => f.kind === "file").map((f) => f.relPath),
            )
          : {}

      const scrubbedOutput = scrubPortableText(ev.outputExcerpt, { allowSecretOnly: true }).slice(0, 800)
      const scrubbedCommand = scrubPortableText(ev.command, { allowSecretOnly: true })
      const errorSig =
        ev.outcome === "pass"
          ? null
          : ev.errorSig
            ? scrubPortableText(ev.errorSig, { allowSecretOnly: true })
            : normalizeErrorSignature(scrubbedOutput || scrubbedCommand).normalizedSignature

      const projectModules = modulesQuery.all(projectId) as Array<{ module_id: string; root_path: string }>
      const moduleId = resolveMatchingModuleId(projectModules, snap?.dirtyFiles.map((f) => f.relPath) ?? [])
      const runInfo = ev.runId ? runLookup.get(ev.runId) : undefined
      let prevSameCmdRaw = prevSameCmdQuery.get(projectId, scrubbedCommand) as Record<string, unknown> | null
      if (!prevSameCmdRaw || (Number(prevSameCmdRaw.exit_code ?? 0) === 0 && prevSameCmdRaw.outcome === "pass")) {
        const scopeFail = prevScopeFailQuery.get(
          projectId,
          ev.receiptScope,
          Math.max(0, ev.completedAt - 24 * 60 * 60 * 1000),
        ) as Record<string, unknown> | null
        if (scopeFail && Number(scopeFail.completed_at ?? 0) <= ev.completedAt) {
          prevSameCmdRaw = scopeFail
        }
      }
      const prevSameCmd: VerificationReceiptRecord | null = prevSameCmdRaw
        ? {
            ...(prevSameCmdRaw as unknown as VerificationReceiptRecord),
            work_unit_id: (prevSameCmdRaw.workstream_id as string | null | undefined) ?? null,
            executed_at: Number(prevSameCmdRaw.completed_at ?? prevSameCmdRaw.executed_at ?? 0),
          }
        : null

      if (isStale === 0) {
        invalidateStaleReceiptsInTx(db, proj.canonical_root, projectId, gitHeadSha, dirtyTreeDigest, scrubbedCommand)
      }

      const newReceipt: VerificationReceiptRecord = {
        receipt_id: receiptId,
        project_id: projectId,
        work_unit_id: runInfo?.work_unit_id ?? null,
        run_id: runInfo ? ev.runId : null,
        module_id: moduleId,
        command: scrubbedCommand,
        exit_code: ev.exitCode,
        outcome: ev.outcome,
        git_head_sha: gitHeadSha,
        dirty_tree_digest: dirtyTreeDigest,
        covered_paths_sha256_json: JSON.stringify(coveredShaMap),
        duration_ms: ev.durationMs,
        error_sig_normalized: errorSig,
        output_excerpt: scrubbedOutput,
        origin: ev.captureTiming === "synchronous" ? "hook" : "observed_tool",
        receipt_scope: ev.receiptScope,
        capture_timing: ev.captureTiming,
        freshness_state: freshnessState,
        started_at: ev.startedAt,
        completed_at: ev.completedAt,
        executed_at: ev.completedAt,
        is_stale: isStale,
      }
      upsertVerificationReceipt(db, newReceipt)
      receiptsPersisted += 1

      if (
        isStale === 0 &&
        newReceipt.outcome === "pass" &&
        prevSameCmd &&
        (prevSameCmd.exit_code !== 0 || prevSameCmd.outcome === "fail")
      ) {
        const diff = collectPassiveDiffStats(proj.canonical_root, prevSameCmd.git_head_sha, newReceipt.git_head_sha, snap?.dirtyFiles ?? [])
        const fallbackFiles =
          diff.files.length > 0
            ? diff.files
            : (recentTouchedPathsQuery.all(projectId, Math.max(0, prevSameCmd.executed_at - 60_000)) as Array<{ rel_path: string }>)
                .map((r) => normalizeRepoPath(r.rel_path))
                .filter((p) => Boolean(p) && !isExcludedNoisePath(p, proj.canonical_root))
        const changedFiles = fallbackFiles.length > 0 ? fallbackFiles : diff.files
        const changedLoc = diff.loc > 0 ? diff.loc : Math.max(changedFiles.length, 1)
        const validation = validateLearnedPatternChain({
          failingReceipt: prevSameCmd,
          passingReceipt: newReceipt,
          rawErrorOutput: prevSameCmd.output_excerpt || prevSameCmd.error_sig_normalized || "",
          changedFiles,
          changedLoc,
          repairDiffSummary: `${changedFiles.length} file(s), ${changedLoc} LOC changed`,
          failingBranch: proj.default_branch,
          passingBranch: proj.default_branch,
        })
        if (validation.valid) {
          const category = inferPassivePatternCategory(scrubbedCommand)
          const patModuleId = resolveMatchingModuleId(projectModules, changedFiles) ?? newReceipt.module_id ?? prevSameCmd.module_id
          upsertLearnedPattern(db, {
            pattern_id: mintPatternId(category, sha256Hex(`${projectId}:${validation.signature.errorSignatureHash}:${scrubbedCommand}`).slice(0, 10)),
            project_id: projectId,
            module_id: patModuleId,
            category,
            trigger_glob: changedFiles.length === 1 ? changedFiles[0]! : "**/*",
            normalized_sig: validation.signature.normalizedSignature,
            symptom: scrubPortableText(validation.signature.symptomSummary, { allowSecretOnly: true }),
            root_cause: scrubPortableText(`Resolved failure on ${scrubbedCommand} (${validation.signature.errorClass})`, { allowSecretOnly: true }),
            failing_receipt_id: prevSameCmd.receipt_id,
            repair_diff_summary: scrubPortableText(validation.repairDiffSummary, { allowSecretOnly: true }),
            repair_commit_sha: newReceipt.git_head_sha !== UNBORN_SHA ? newReceipt.git_head_sha : null,
            passing_receipt_id: newReceipt.receipt_id,
            fix_rule: scrubPortableText(`Check ${changedFiles.slice(0, 3).join(", ")} and re-run "${scrubbedCommand}"`, { allowSecretOnly: true }),
            occurrences: 1,
            last_seen_at: newReceipt.executed_at,
          })
          patternsSynthesized += 1
        }
      }
    }
  })
  return { receiptsPersisted, patternsSynthesized }
}

export function reconcileOrphanRunningRunsInTx(
  db: Database,
  nowMs = Date.now(),
  protectedRunIds?: ReadonlySet<string>,
): number {
  const cutoffMs = nowMs - ORPHAN_RUNNING_CEILING_MS
  const staleRows = db
    .query(
      "SELECT run_id FROM execution_run WHERE status IN ('running', 'compacting') AND MAX(COALESCE(last_event_at, 0), COALESCE(completed_at, 0), COALESCE(active_started_at, 0), COALESCE(created_at, 0)) < ?",
    )
    .all(cutoffMs) as Array<{ run_id: string }>
  const toUpdate = staleRows.filter((r) => !protectedRunIds?.has(r.run_id))
  if (toUpdate.length === 0) return 0
  let updated = 0
  runImmediate(db, () => {
    const stmt = db.query("UPDATE execution_run SET status = 'stale_snapshot' WHERE run_id = ? AND status IN ('running', 'compacting')")
    for (const row of toUpdate) {
      stmt.run(row.run_id)
      updated += 1
    }
  })
  return updated
}

export function syncRetrospectiveNotesFromRepoInTx(
  db: Database,
  projectId: string,
  canonicalRoot: string,
  nowMs = Date.now(),
): number {
  const existingIds = new Set(
    (
      db.query("SELECT retro_id FROM retrospective_note WHERE project_id = ?").all(projectId) as Array<{
        retro_id: string
      }>
    ).map((r) => r.retro_id),
  )
  const pending: Array<{
    retroId: string
    summary: string
    targetRef: string
    evidenceRef: string
  }> = []

  const adrs = db
    .query(
      `SELECT artifact_id, rel_path, title, lifecycle_status FROM living_artifact
       WHERE project_id = ? AND artifact_family = 'architecture_decision' AND lifecycle_status != 'archived'
       ORDER BY updated_at DESC LIMIT 40`,
    )
    .all(projectId) as Array<{ artifact_id: string; rel_path: string; title: string; lifecycle_status: string }>
  for (const adr of adrs) {
    const retroId = mintDecisionId(sha256Hex(`${projectId}:adr:${adr.rel_path}`).slice(0, 12))
    if (existingIds.has(retroId)) continue
    const cleanTitle = scrubPortableText(adr.title || path.basename(adr.rel_path, ".md"), { allowSecretOnly: true }).slice(0, 220)
    if (!cleanTitle) continue
    pending.push({
      retroId,
      summary: cleanTitle,
      targetRef: adr.rel_path,
      evidenceRef: adr.rel_path,
    })
    existingIds.add(retroId)
  }

  const decisionsTsvPath = path.join(canonicalRoot, ".planning", "decisions.tsv")
  if (existsSync(decisionsTsvPath)) {
    try {
      const raw = readFileSync(decisionsTsvPath, "utf8")
      const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0)
      for (let i = 1; i < lines.length && i <= 60; i += 1) {
        const cols = lines[i]!.split("\t").map((c) => c.trim())
        if (cols.length < 3) continue
        const decId = cols[0] ?? `row-${i}`
        const titleCol = cols[2] || cols[1] || ""
        const rationaleCol = cols[4] || cols[3] || ""
        const combined = rationaleCol ? `${decId}: ${titleCol} — ${rationaleCol}` : `${decId}: ${titleCol}`
        const cleanSummary = scrubPortableText(combined, { allowSecretOnly: true }).slice(0, 240)
        if (!cleanSummary) continue
        const retroId = mintDecisionId(sha256Hex(`${projectId}:decisions_tsv:${decId}`).slice(0, 12))
        if (existingIds.has(retroId)) continue
        pending.push({
          retroId,
          summary: cleanSummary,
          targetRef: ".planning/decisions.tsv",
          evidenceRef: `.planning/decisions.tsv#${decId}`,
        })
        existingIds.add(retroId)
      }
    } catch {
      // intentional: unreadable decisions.tsv degrades cleanly without failing poller
    }
  }

  if (pending.length === 0) return 0
  runImmediate(db, () => {
    for (const item of pending) {
      upsertRetrospectiveNote(db, {
        retro_id: item.retroId,
        project_id: projectId,
        kind: "decision",
        scope: "project",
        target_ref: item.targetRef,
        category: "architecture",
        summary: item.summary,
        evidence_ref: item.evidenceRef,
        status: "active",
        created_at: nowMs,
        updated_at: nowMs,
      })
    }
  })
  return pending.length
}

const ARTIFACT_ID_TOKEN_RE = /\b(?:ADR-\d{2,4}|E\d{2,3}-\d{2,4}|SPEC-[A-Z0-9-]+|PLAN-[A-Z0-9-]+)\b/gi

export function bindLivingArtifactsAndAutoClose(
  db: Database,
  projectId: string,
  extraBindings: readonly LivingArtifactWorkstreamBinding[] = [],
  nowMs = Date.now(),
): { readonly boundCount: number; readonly closedCount: number } {
  const artifacts = db
    .query(
      "SELECT artifact_id, rel_path, title, workstream_id FROM living_artifact WHERE project_id = ? AND lifecycle_status != 'archived'",
    )
    .all(projectId) as Array<{
    artifact_id: string
    rel_path: string
    title: string
    workstream_id: string | null
  }>

  const bindingByRelPath = new Map<string, LivingArtifactWorkstreamBinding>()
  const artifactByRelPath = new Map<string, { artifact_id: string; rel_path: string }>()
  for (const a of artifacts) {
    const norm = normalizeRepoPath(a.rel_path)
    if (norm) artifactByRelPath.set(norm, { artifact_id: a.artifact_id, rel_path: norm })
  }

  for (const b of extraBindings) {
    const norm = b.relPath ? normalizeRepoPath(b.relPath) : ""
    if (norm && artifactByRelPath.has(norm)) {
      bindingByRelPath.set(norm, { ...b, relPath: norm, artifactId: artifactByRelPath.get(norm)!.artifact_id })
    }
  }

  // Bind artifacts touched in attributed commits
  const attributedCommits = db
    .query(
      "SELECT workstream_id, workflow_loop_id, paths_json FROM commit_batch WHERE project_id = ? AND workstream_id IS NOT NULL ORDER BY committed_at DESC LIMIT 80",
    )
    .all(projectId) as Array<{ workstream_id: string; workflow_loop_id: string | null; paths_json: string }>
  for (const c of attributedCommits) {
    let paths: string[] = []
    try {
      const parsed = JSON.parse(c.paths_json)
      if (Array.isArray(parsed)) paths = parsed.filter((x): x is string => typeof x === "string")
    } catch {
      // intentional: skip malformed commit paths_json
    }
    for (const rel of paths) {
      const norm = normalizeRepoPath(rel)
      const art = artifactByRelPath.get(norm)
      if (art && !bindingByRelPath.has(norm)) {
        bindingByRelPath.set(norm, {
          artifactId: art.artifact_id,
          relPath: norm,
          workstreamId: c.workstream_id,
          lastMutatingLoopId: c.workflow_loop_id,
        })
      }
    }
  }

  // Bind artifacts cited by ID/token or path inside runs & turns assigned to a workstream
  if (artifacts.length > 0) {
    const wsRuns = db
      .query(
        `SELECT er.run_id, er.workstream_id, er.workflow_loop_id, er.title
         FROM execution_run er
         WHERE er.project_id = ? AND er.workstream_id IS NOT NULL
         ORDER BY er.last_event_at DESC LIMIT 120`,
      )
      .all(projectId) as Array<{
      run_id: string
      workstream_id: string
      workflow_loop_id: string | null
      title: string
    }>
    const turnTextsByRun = new Map<string, string[]>()
    for (const t of db
      .query("SELECT run_id, intent_summary FROM turn_anchor WHERE project_id = ? ORDER BY started_at DESC LIMIT 300")
      .all(projectId) as Array<{ run_id: string; intent_summary: string }>) {
      const arr = turnTextsByRun.get(t.run_id)
      if (arr) arr.push(t.intent_summary)
      else turnTextsByRun.set(t.run_id, [t.intent_summary])
    }
    for (const r of wsRuns) {
      const blob = [r.title, ...(turnTextsByRun.get(r.run_id) ?? [])].join(" ")
      if (!blob.trim()) continue
      const upperTokens = new Set((blob.match(ARTIFACT_ID_TOKEN_RE) ?? []).map((tok) => tok.toUpperCase()))
      for (const art of artifacts) {
        const norm = normalizeRepoPath(art.rel_path)
        if (!norm || bindingByRelPath.has(norm)) continue
        const matchedByPath = blob.includes(norm)
        const baseUpper = path.basename(norm).toUpperCase()
        const matchedByToken =
          upperTokens.size > 0 &&
          [...upperTokens].some((tok) => baseUpper.includes(tok) || art.title.toUpperCase().includes(tok))
        if (matchedByPath || matchedByToken) {
          bindingByRelPath.set(norm, {
            artifactId: art.artifact_id,
            relPath: norm,
            workstreamId: r.workstream_id,
            lastMutatingLoopId: r.workflow_loop_id,
          })
        }
      }
    }
  }

  const finalBindings = [...bindingByRelPath.values()]
  const boundCount =
    finalBindings.length > 0 ? updateLivingArtifactWorkstreamBindings(db, projectId, finalBindings, nowMs) : 0

  if (finalBindings.length > 0) {
    const edges = finalBindings
      .filter((b) => Boolean(b.artifactId))
      .map((b) => ({
        edge_id: mintEcosystemEdgeId(sha256Hex(`${b.workstreamId}:${b.artifactId}:cites`).slice(0, 12)),
        src_id: b.workstreamId,
        dst_id: b.artifactId!,
        src_kind: "workstream",
        dst_kind: "living_artifact",
        edge_kind: "cites",
        src_project_id: projectId,
        dst_project_id: projectId,
        is_tunnel: 0 as const,
        weight: 1,
        confidence: 1,
        evidence_ref: b.relPath ?? null,
        superseded_by_id: null,
        created_at: nowMs,
        updated_at: nowMs,
        valid_from: nowMs,
        valid_to: null,
        duration_ms: 0,
      }))
    if (edges.length > 0) {
      runImmediate(db, () => {
        upsertEcosystemEdgesBatch(db, edges)
      })
    }
  }

  const closeRes = autoCloseInactiveWorkstreams(db, { projectId, nowMs })
  return { boundCount, closedCount: closeRes.closedCount }
}
