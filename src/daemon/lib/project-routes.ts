import type { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import {
  EXCLUDED_NOISE_DIRS,
  ValidationError,
  buildHandoffPacket,
  evaluateAutoSplit,
  evaluateReceiptHealth,
  evaluateStageBoundaryAutoSplit,
  formatFreshnessPillHuman,
  formatReceiptBadgeHuman,
  mintRunId,
  verifyCloseoutReceipts,
  type AutoSplitInput,
  type CompactionEpochRecord,
  type E4AutoSplitInput,
  type ExecutionRunRecord,
  type ProjectRecord,
  type StalenessVerdict,
  type VerificationReceiptRecord,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import {
  computeCoveredPathsSha256,
  computeDirtyTreeDigest,
  inspectRepositoryGitIdentity,
  runStageADeterministicScan,
  validateAndIngestStageBMap,
} from "../../git-intel/index.ts"
import {
  runImmediate,
  upsertExecutionRun,
} from "../../store/index.ts"
import {
  evaluateProjectRunsStaleness,
  queryHubSnapshot,
} from "../../store/readonly.ts"
import { jsonResponse } from "./auth.ts"
import {
  invalidateStaleReceiptsInTx,
  reassignWorkstreamInTx,
  refreshEngineBProjectViews,
  refreshProjectViewsFromDb,
  stageHandoffBundleInTx,
} from "./poller.ts"
import type { McpToolContext } from "./record-ops.ts"
import { inspectSetupReadiness } from "./setup-readiness.ts"

const MAX_HTTP_BODY_BYTES = 1024 * 1024 // 1 MiB
const UNBORN_SHA = "0".repeat(40)

const STALENESS_RANK: Readonly<Record<StalenessVerdict, number>> = {
  VALID: 1,
  BEHIND_CLEAN: 2,
  PARTIAL_DRIFT: 3,
  SUPERSEDED: 4,
}

export interface DaemonRouterContext extends McpToolContext {
  readonly token: string
  readonly startedAt: number
  readonly getPort: () => number
  readonly setRequestTimeout?: (req: Request, seconds: number) => void
  readonly recordLiveSessionHeartbeat?: (sessionId: string) => void
}

export class PayloadTooLargeError extends Error {
  readonly code = "PAYLOAD_TOO_LARGE" as const
  constructor() {
    super("Request body exceeds 1 MiB limit")
    this.name = "PayloadTooLargeError"
  }
}

export async function readBoundedBodyText(req: Request): Promise<string> {
  const lenHeader = req.headers.get("content-length")
  if (lenHeader) {
    const parsedLen = Number.parseInt(lenHeader, 10)
    if (Number.isFinite(parsedLen) && parsedLen > MAX_HTTP_BODY_BYTES) {
      throw new PayloadTooLargeError()
    }
  }
  const reader = req.body?.getReader()
  if (!reader) return ""
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    total += value.byteLength
    if (total > MAX_HTTP_BODY_BYTES) {
      await reader.cancel().catch(() => {
        // intentional: abort stream read once body limit exceeded
      })
      throw new PayloadTooLargeError()
    }
    chunks.push(value)
  }
  const combined = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    combined.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(combined)
}

export async function readBoundedJsonObject(req: Request): Promise<Record<string, unknown>> {
  const raw = await readBoundedBodyText(req)
  if (!raw.trim()) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    throw new ValidationError(`Invalid JSON body: ${err instanceof Error ? err.message : String(err)}`, "body")
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ValidationError("Request body must be a JSON object", "body")
  }
  return parsed as Record<string, unknown>
}

export function safeParseStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : []
  } catch {
    // intentional: malformed JSON metadata falls back to empty array
    return []
  }
}

export function resolveProjectByIdOrThrow(db: Database, projectId: string): ProjectRecord {
  const row = db.query("SELECT * FROM project WHERE project_id = ?").get(projectId) as ProjectRecord | null
  if (!row) {
    throw new ValidationError(`Unknown project "${projectId}"`, "project_id")
  }
  return row
}

function worstVerdictFromMap(verdicts: Iterable<{ readonly verdict: StalenessVerdict }>): StalenessVerdict | null {
  let worst: StalenessVerdict | null = null
  let worstRank = 0
  for (const item of verdicts) {
    const rank = STALENESS_RANK[item.verdict]
    if (rank > worstRank) {
      worstRank = rank
      worst = item.verdict
    }
  }
  return worst
}

export async function buildProjectsSummary(db: Database): Promise<Array<Record<string, unknown>>> {
  const projects = db.query("SELECT * FROM project ORDER BY updated_at DESC").all() as ProjectRecord[]
  const summaries: Array<Record<string, unknown>> = []

  for (const proj of projects) {
    const activeRunsCount = Number(
      (
        db
          .query(
            `SELECT COUNT(*) AS cnt FROM execution_run
             WHERE project_id = ?
               AND status IN ('running', 'waiting_human', 'compacting')
               AND NOT EXISTS (SELECT 1 FROM foreign_run_link fl WHERE fl.foreign_run_id = execution_run.run_id)`,
          )
          .get(proj.project_id) as { cnt?: number } | null
      )?.cnt ?? 0,
    )
    const deltaAgg = db
      .query(
        `SELECT COALESCE(SUM(material_dirty_count), 0) AS material, COALESCE(SUM(noise_dirty_count), 0) AS noise
         FROM worktree WHERE project_id = ?`,
      )
      .get(proj.project_id) as { material?: number; noise?: number } | null
    const rawLatestReceipt = db
      .query("SELECT * FROM verification_receipt WHERE project_id = ? ORDER BY completed_at DESC LIMIT 1")
      .get(proj.project_id) as Record<string, unknown> | null
    const latestReceipt: VerificationReceiptRecord | null = rawLatestReceipt
      ? {
          ...(rawLatestReceipt as unknown as VerificationReceiptRecord),
          work_unit_id: (rawLatestReceipt.workstream_id as string | null | undefined) ?? null,
          executed_at: Number(rawLatestReceipt.completed_at ?? rawLatestReceipt.executed_at ?? 0),
        }
      : null

    const visibleRunRows = db
      .query(
        `SELECT * FROM execution_run
         WHERE project_id = ?
           AND NOT EXISTS (SELECT 1 FROM foreign_run_link fl WHERE fl.foreign_run_id = execution_run.run_id)
         ORDER BY last_event_at DESC LIMIT 40`,
      )
      .all(proj.project_id) as Array<Record<string, unknown>>
    const visibleRuns: ExecutionRunRecord[] = visibleRunRows.map((row) => ({
      ...(row as unknown as ExecutionRunRecord),
      work_unit_id: (row.workstream_id as string | null | undefined) ?? null,
      last_head_sha: (row.end_head_sha as string | null | undefined) ?? null,
      started_at: Number(row.active_started_at || row.created_at || 0),
      last_active_at: Number(row.last_event_at ?? 0),
    }))
    const projectEpochs = (
      db
        .query("SELECT * FROM compaction_epoch WHERE project_id = ? ORDER BY ended_at DESC LIMIT 40")
        .all(proj.project_id) as Array<Record<string, unknown>>
    ).map((row) => ({
      ...(row as unknown as CompactionEpochRecord),
      created_at: Number(row.ended_at ?? row.started_at ?? 0),
    }))

    let liveHead = proj.last_head_sha
    let effectiveReceipt: VerificationReceiptRecord | null = latestReceipt

    if (
      latestReceipt &&
      latestReceipt.is_stale === 0 &&
      latestReceipt.exit_code === 0 &&
      latestReceipt.outcome === "pass"
    ) {
      let drifted = Boolean(liveHead && latestReceipt.git_head_sha !== liveHead)
      if (!drifted && existsSync(proj.canonical_root)) {
        try {
          const liveDigest = await computeDirtyTreeDigest(proj.canonical_root, {
            includeUntracked: true,
            excludePrefixes: EXCLUDED_NOISE_DIRS,
          })
          if (liveDigest.headSha) liveHead = liveDigest.headSha
          if (
            (liveDigest.headSha && latestReceipt.git_head_sha !== liveDigest.headSha) ||
            liveDigest.dirtyTreeDigest !== latestReceipt.dirty_tree_digest
          ) {
            drifted = true
          }
        } catch {
          // intentional: unreadable repo checkout falls back to stored receipt state
        }
      }
      if (drifted) {
        effectiveReceipt = { ...latestReceipt, is_stale: 1 }
      }
    }

    const stalenessByRun = evaluateProjectRunsStaleness(db, {
      projectId: proj.project_id,
      currentHeadSha: liveHead,
      runs: visibleRuns,
      epochs: projectEpochs,
    })
    const worstStalenessVerdict = worstVerdictFromMap(stalenessByRun.values())

    summaries.push({
      project_id: proj.project_id,
      name: proj.name,
      canonical_root: proj.canonical_root,
      default_branch: proj.default_branch,
      head_sha: liveHead,
      init_stage: proj.init_stage,
      active_runs_count: activeRunsCount,
      material_dirty_count: Number(deltaAgg?.material ?? 0),
      noise_dirty_count: Number(deltaAgg?.noise ?? 0),
      latest_receipt: effectiveReceipt,
      receipt_badge: formatReceiptBadgeHuman(effectiveReceipt),
      worst_staleness_verdict: worstStalenessVerdict,
      updated_at: proj.updated_at,
    })
  }

  return summaries
}

export async function handleGetHub(ctx: DaemonRouterContext, projectId: string): Promise<Response> {
  const project = resolveProjectByIdOrThrow(ctx.db, projectId)
  const snap = queryHubSnapshot(ctx.db, { projectId })
  const epochs = (
    ctx.db
      .query("SELECT * FROM compaction_epoch WHERE project_id = ? ORDER BY ended_at DESC LIMIT 40")
      .all(projectId) as Array<Record<string, unknown>>
  ).map((row) => ({
    ...(row as unknown as CompactionEpochRecord),
    created_at: Number(row.ended_at ?? row.started_at ?? 0),
  }))

  const linkedForeignIds = new Set<string>()
  for (const link of snap.foreignRunLinks) {
    linkedForeignIds.add(link.foreign_run_id)
  }

  const materialDeltas = snap.deltas.filter((d) => d.materiality === "material")

  let liveHead = project.last_head_sha
  let liveDirtyDigest: string | undefined
  let closeoutGate: ReturnType<typeof verifyCloseoutReceipts> | null = null
  if (existsSync(project.canonical_root)) {
    try {
      const liveDigest = await computeDirtyTreeDigest(project.canonical_root, {
        includeUntracked: true,
        excludePrefixes: EXCLUDED_NOISE_DIRS,
      })
      if (liveDigest.headSha) liveHead = liveDigest.headSha
      liveDirtyDigest = liveDigest.dirtyTreeDigest
      const coveredKeys = snap.receipts.flatMap((r) => {
        try {
          return Object.keys(JSON.parse(r.covered_paths_sha256_json) as Record<string, string>)
        } catch {
          // intentional: skip malformed covered map during hub closeout check
          return []
        }
      })
      const liveCovered = computeCoveredPathsSha256(project.canonical_root, coveredKeys)
      closeoutGate = verifyCloseoutReceipts({
        receipts: snap.receipts,
        liveHeadSha: liveHead ?? UNBORN_SHA,
        liveDirtyDigest: liveDigest.dirtyTreeDigest,
        liveCoveredPathsSha256: liveCovered,
      })
    } catch {
      // intentional: unreachable repo checkout skips live closeout digest computation
    }
  }

  const visibleRuns = snap.runs
    .filter((r) => !linkedForeignIds.has(r.run_id))
    .sort((a, b) => b.last_active_at - a.last_active_at)

  const stalenessMap = evaluateProjectRunsStaleness(ctx.db, {
    projectId: project.project_id,
    currentHeadSha: liveHead,
    runs: visibleRuns,
    epochs,
    deltas: snap.deltas,
  })

  const activeRuns = visibleRuns.filter(
    (r) => r.status === "running" || r.status === "waiting_human" || r.status === "compacting",
  )
  const activeCount = activeRuns.length
  const stalenessPool = activeRuns
  let worstVerdict: StalenessVerdict = "VALID"
  let worstReason = "Up to date"
  let maxNewerCommits = 0
  const affectedRunIds: string[] = []
  for (const r of stalenessPool) {
    const st = stalenessMap.get(r.run_id)
    if (!st) continue
    if (st.newerCommits > maxNewerCommits) maxNewerCommits = st.newerCommits
    if (st.verdict !== "VALID") affectedRunIds.push(r.run_id)
    if (STALENESS_RANK[st.verdict] > STALENESS_RANK[worstVerdict]) {
      worstVerdict = st.verdict
      worstReason = st.reason
    }
  }
  const activeStaleness = {
    verdict: worstVerdict,
    reason: worstReason,
    newer_commits: maxNewerCommits,
    freshness_pill: formatFreshnessPillHuman(worstVerdict),
    affected_run_ids: affectedRunIds.slice(0, 10),
  }

  const rawLatestReceipt = snap.receipts[0] ?? null
  if (closeoutGate && !closeoutGate.verified && rawLatestReceipt && rawLatestReceipt.is_stale === 0 && liveHead) {
    const targetHead = liveHead
    const targetDigest = liveDirtyDigest
    void ctx
      .runSerialWrite(() => {
        if (ctx.isStopping?.()) return
        runImmediate(ctx.db, () => {
          invalidateStaleReceiptsInTx(
            ctx.db,
            project.canonical_root,
            project.project_id,
            targetHead,
            targetDigest,
          )
        })
      })
      .catch(() => {
        // intentional: best-effort background invalidation of stale receipt
      })
  }

  const receiptHealth = evaluateReceiptHealth(
    snap.receipts,
    liveHead ?? UNBORN_SHA,
    liveDirtyDigest ?? "",
  )

  return jsonResponse(200, {
    ok: true,
    projects: snap.projects,
    project,
    worktrees: snap.worktrees,
    material_deltas: materialDeltas,
    patterns: snap.patterns,
    active_staleness: activeStaleness,
    receipt_health: receiptHealth,
    active_count: activeCount,
    closeout_gate: closeoutGate,
    setup: inspectSetupReadiness(ctx.db, ctx),
  })
}

export async function handlePostInit(
  ctx: DaemonRouterContext,
  projectIdParam: string,
  req: Request,
): Promise<Response> {
  const body = await readBoundedJsonObject(req)
  const existing = ctx.db.query("SELECT * FROM project WHERE project_id = ?").get(projectIdParam) as ProjectRecord | null
  const rawRepo =
    (typeof body.repo_path === "string" && body.repo_path.trim()) ||
    (typeof body.repo === "string" && body.repo.trim()) ||
    existing?.canonical_root ||
    ""
  if (!rawRepo) {
    return jsonResponse(404, {
      ok: false,
      error: { code: "PROJECT_NOT_FOUND", message: `Unknown project "${projectIdParam}" and no repo_path supplied` },
    })
  }

  const identity = inspectRepositoryGitIdentity(rawRepo)
  const portable = body.portable === true

  const scan = await ctx.runSerialWrite(() => {
    const res = runStageADeterministicScan({
      repoRoot: identity.canonicalRoot,
      db: ctx.db,
      computeAsyncPatchIds: true,
      scheduleAsyncWrite: (fn) =>
        ctx.runSerialWrite(() => {
          if (ctx.isStopping?.()) return
          fn()
        }),
    })
    if (res.pendingPatchIdPromise) {
      ctx.trackBackgroundTask?.(res.pendingPatchIdPromise)
    }
    refreshProjectViewsFromDb(ctx.db, ctx.homeDir, res.project.project_id, identity.canonicalRoot, portable)
    ctx.poller.ensureWatched(identity.canonicalRoot)
    return res
  })

  ctx.sse.publish("hubUpdated", {
    projectId: scan.project.project_id,
    kind: "init",
    stage: scan.project.init_stage,
  })

  return jsonResponse(200, {
    ok: true,
    project_id: scan.project.project_id,
    canonical_root: scan.project.canonical_root,
    name: scan.project.name,
    head_sha: scan.project.last_head_sha,
    init_stage: scan.project.init_stage,
    worktrees: scan.worktrees.length,
    commits_indexed: scan.commitBatches.length,
    modules: scan.modules.length,
    living_artifacts: scan.livingArtifacts.length,
    cochange_edges: scan.cochangeEdges.length,
    repo_docs: scan.docs.length || scan.livingArtifacts.length,
    deltas: scan.deltas.length,
  })
}

export async function handlePostIngestMap(
  ctx: DaemonRouterContext,
  projectIdParam: string,
  req: Request,
): Promise<Response> {
  const body = await readBoundedJsonObject(req)
  const existing = ctx.db.query("SELECT * FROM project WHERE project_id = ?").get(projectIdParam) as ProjectRecord | null
  const rawRepo =
    (typeof body.canonical_root === "string" && body.canonical_root.trim()) ||
    (typeof body.repo_path === "string" && body.repo_path.trim()) ||
    (typeof body.repo === "string" && body.repo.trim()) ||
    existing?.canonical_root ||
    ""
  if (!rawRepo) {
    return jsonResponse(404, {
      ok: false,
      error: { code: "PROJECT_NOT_FOUND", message: `Unknown project "${projectIdParam}" and no repo supplied` },
    })
  }

  const identity = inspectRepositoryGitIdentity(rawRepo)
  const mapPayload = body.map !== undefined ? body.map : body
  const portable = body.portable === true

  // Validate against live Git before acquiring serial DB write lock
  validateAndIngestStageBMap(identity.canonicalRoot, mapPayload)

  const result = await ctx.runSerialWrite(() => {
    const res = validateAndIngestStageBMap(identity.canonicalRoot, mapPayload, { db: ctx.db })
    refreshProjectViewsFromDb(ctx.db, ctx.homeDir, res.projectId, identity.canonicalRoot, portable)
    ctx.poller.ensureWatched(identity.canonicalRoot)
    return res
  })

  ctx.sse.publish("hubUpdated", {
    projectId: result.projectId,
    kind: "ingest_map",
    stage: "B_enriched",
  })

  return jsonResponse(200, {
    ok: true,
    project_id: result.projectId,
    init_stage: "B_enriched",
    modules_updated: result.modulesUpdated,
    docs_updated: result.docsUpdated,
    decisions_recorded: result.decisionsRecorded,
    base_commit_sha: result.baseCommitSha,
  })
}

export async function handlePostHandoff(
  ctx: DaemonRouterContext,
  projectId: string,
  req: Request,
): Promise<Response> {
  const project = resolveProjectByIdOrThrow(ctx.db, projectId)
  const body = await readBoundedJsonObject(req)
  const targetHarnessId =
    typeof body.target_harness_id === "string" && body.target_harness_id.trim()
      ? body.target_harness_id.trim()
      : "opencode"
  const sourceRunId = typeof body.source_run_id === "string" && body.source_run_id.trim() ? body.source_run_id.trim() : null
  const goal = typeof body.goal === "string" && body.goal.trim() ? body.goal.trim() : `Continue work on ${project.name}`
  const requestedWorkUnitId =
    typeof body.workstream_id === "string" && body.workstream_id.trim()
      ? body.workstream_id.trim()
      : typeof body.work_unit_id === "string" && body.work_unit_id.trim()
        ? body.work_unit_id.trim()
        : null
  if (requestedWorkUnitId) {
    const wu = ctx.db
      .query("SELECT workstream_id FROM workstream WHERE workstream_id = ? AND project_id = ?")
      .get(requestedWorkUnitId, project.project_id)
    if (!wu) {
      throw new ValidationError(
        `Unknown workstream_id "${requestedWorkUnitId}" for project ${project.project_id}`,
        "work_unit_id",
      )
    }
  }

  const snap = queryHubSnapshot(ctx.db, { projectId: project.project_id })
  const packet = buildHandoffPacket({
    targetHarnessId,
    targetHarnessLabel: typeof body.target_harness_label === "string" ? body.target_harness_label : targetHarnessId,
    sourceHarnessId: typeof body.source_harness_id === "string" ? body.source_harness_id : undefined,
    repoName: project.name,
    branch: project.default_branch,
    headSha: project.last_head_sha,
    goal,
    verifiedFiles: Array.isArray(body.verified_files) ? body.verified_files.map(String) : [],
    unverifiedFiles: Array.isArray(body.unverified_files)
      ? body.unverified_files.map(String)
      : snap.deltas.filter((d) => d.materiality === "material").map((d) => d.rel_path),
    blockers: Array.isArray(body.blockers) ? body.blockers.map(String) : [],
    pitfalls: Array.isArray(body.pitfalls)
      ? body.pitfalls.map(String)
      : snap.patterns.slice(0, 3).map((p) => p.fix_rule),
    recentCommits: snap.commitBatches.slice(0, 3).map((c) => `${c.commit_sha.slice(0, 8)} ${c.summary}`),
    focusSpans: Array.isArray(body.focus_spans) ? (body.focus_spans as string[]) : [],
    intentPivots: Array.isArray(body.intent_pivots) ? body.intent_pivots.map(String) : [],
    rejectForeignSessionIdsInProse: body.reject_foreign_session_ids_in_prose === true,
    transplantedForeignSessionId: body.transplanted_foreign_session_id === true ? true : undefined,
    foreignSessionId: typeof body.foreign_session_id === "string" ? body.foreign_session_id : undefined,
  })

  let successorRunId: string | null = null
  if (sourceRunId && body.create_successor_run !== false) {
    const sourceRunRaw = ctx.db
      .query("SELECT * FROM execution_run WHERE run_id = ? AND project_id = ?")
      .get(sourceRunId, project.project_id) as Record<string, unknown> | null
    if (!sourceRunRaw) {
      throw new ValidationError(`Unknown source_run_id "${sourceRunId}" for project ${project.project_id}`, "source_run_id")
    }
    const sourceRun: ExecutionRunRecord = {
      ...(sourceRunRaw as unknown as ExecutionRunRecord),
      work_unit_id: (sourceRunRaw.workstream_id as string | null | undefined) ?? null,
      last_head_sha: (sourceRunRaw.end_head_sha as string | null | undefined) ?? null,
      started_at: Number(sourceRunRaw.active_started_at || sourceRunRaw.created_at || 0),
      last_active_at: Number(sourceRunRaw.last_event_at ?? 0),
    }
    const now = Date.now()
    successorRunId =
      typeof body.successor_run_id === "string" && body.successor_run_id.trim()
        ? body.successor_run_id.trim()
        : mintRunId(targetHarnessId, sha256Hex(`${project.project_id}:${sourceRunId}:${targetHarnessId}:${now}`).slice(0, 12))

    const newRun: ExecutionRunRecord = {
      run_id: successorRunId,
      project_id: project.project_id,
      work_unit_id: requestedWorkUnitId ?? sourceRun.work_unit_id,
      root_run_id: sourceRun.root_run_id,
      parent_run_id: null,
      supersedes_run_id: sourceRun.run_id,
      depth: sourceRun.depth,
      harness: targetHarnessId,
      driver: "hivemind-handoff",
      mode: "interactive",
      role: sourceRun.role,
      model_ref: typeof body.model_ref === "string" ? body.model_ref : null,
      worktree_id: sourceRun.worktree_id,
      title: `Handoff -> ${targetHarnessId}`,
      status: "running",
      native_uri: `handoff://${project.project_id}/${successorRunId}`,
      start_head_sha: project.last_head_sha,
      last_head_sha: project.last_head_sha,
      step_count: 0,
      tok_in: 0,
      tok_cache_read: 0,
      tok_out: 0,
      started_at: now,
      last_active_at: now,
    }

    await ctx.runSerialWrite(() => {
      runImmediate(ctx.db, () => {
        upsertExecutionRun(ctx.db, newRun)
      })
      refreshProjectViewsFromDb(ctx.db, ctx.homeDir, project.project_id, project.canonical_root, false)
    })

    ctx.sse.publish("hubUpdated", {
      projectId: project.project_id,
      kind: "handoff",
      successorRunId,
      supersedesRunId: sourceRun.run_id,
    })
  }

  return jsonResponse(200, {
    ok: true,
    project_id: project.project_id,
    packet,
    successor_run_id: successorRunId,
    supersedes_run_id: sourceRunId,
  })
}

export async function handlePostAutoSplit(
  ctx: DaemonRouterContext,
  projectId: string,
  req: Request,
): Promise<Response> {
  const project = resolveProjectByIdOrThrow(ctx.db, projectId)
  const body = await readBoundedJsonObject(req)
  const snap = queryHubSnapshot(ctx.db, { projectId: project.project_id })

  const requestedRunId = typeof body.run_id === "string" && body.run_id.trim() ? body.run_id.trim() : null
  const linkedForeignIds = new Set(snap.foreignRunLinks.map((fl) => fl.foreign_run_id))
  const rawRequestedRun = requestedRunId
    ? (ctx.db
        .query("SELECT * FROM execution_run WHERE run_id = ? AND project_id = ?")
        .get(requestedRunId, project.project_id) as Record<string, unknown> | null)
    : null
  const targetRun: ExecutionRunRecord | null = rawRequestedRun
    ? {
        ...(rawRequestedRun as unknown as ExecutionRunRecord),
        work_unit_id: (rawRequestedRun.workstream_id as string | null | undefined) ?? null,
        last_head_sha: (rawRequestedRun.end_head_sha as string | null | undefined) ?? null,
        started_at: Number(rawRequestedRun.active_started_at || rawRequestedRun.created_at || 0),
        last_active_at: Number(rawRequestedRun.last_event_at ?? 0),
      }
    : !requestedRunId
      ? (snap.runs.find(
          (r) =>
            !linkedForeignIds.has(r.run_id) &&
            (r.status === "running" || r.status === "waiting_human" || r.status === "compacting"),
        ) ?? null)
      : null

  let derivedNewerCommits: number | undefined
  let derivedExternalOverlapRatio: number | undefined
  if (targetRun) {
    const autoSplitEpochs = (
      ctx.db
        .query("SELECT * FROM compaction_epoch WHERE project_id = ? ORDER BY ended_at DESC LIMIT 40")
        .all(project.project_id) as Array<Record<string, unknown>>
    ).map((row) => ({
      ...(row as unknown as CompactionEpochRecord),
      created_at: Number(row.ended_at ?? row.started_at ?? 0),
    }))
    const stalenessMap = evaluateProjectRunsStaleness(ctx.db, {
      projectId: project.project_id,
      currentHeadSha: typeof body.headSha === "string" ? body.headSha : project.last_head_sha,
      runs: [targetRun],
      epochs: autoSplitEpochs,
      deltas: snap.deltas,
    })
    const evalRes = stalenessMap.get(targetRun.run_id)
    if (evalRes) {
      derivedNewerCommits = evalRes.newerCommits
      derivedExternalOverlapRatio = evalRes.externalOverlapRatio
    }
  }

  const input: AutoSplitInput = {
    ...(body as unknown as AutoSplitInput),
    ...(typeof body.newerCommits !== "number" && derivedNewerCommits !== undefined
      ? { newerCommits: derivedNewerCommits }
      : {}),
    ...(typeof body.externalOverlapRatio !== "number" && derivedExternalOverlapRatio !== undefined
      ? { externalOverlapRatio: derivedExternalOverlapRatio }
      : {}),
    repoName: typeof body.repoName === "string" ? body.repoName : project.name,
    branch: typeof body.branch === "string" ? body.branch : project.default_branch,
    headSha: typeof body.headSha === "string" ? body.headSha : project.last_head_sha,
    goal: typeof body.goal === "string" && body.goal.trim() ? body.goal : `Continue work on ${project.name}`,
    recentCommits: Array.isArray(body.recentCommits)
      ? body.recentCommits.map(String)
      : snap.commitBatches.slice(0, 3).map((c) => `${c.commit_sha.slice(0, 8)} ${c.summary}`),
    pitfalls: Array.isArray(body.pitfalls)
      ? body.pitfalls.map(String)
      : snap.patterns.slice(0, 3).map((p) => p.fix_rule),
  }
  const legacyEval = evaluateAutoSplit(input)
  const hasStageBoundaryFields =
    body.stage_boundary === true ||
    body.e4 === true ||
    typeof body.hasClosureSignal === "boolean" ||
    typeof body.hasMidBurstTddRed === "boolean" ||
    typeof body.atomicCommitCount === "number" ||
    typeof body.majorLoopExitPassed === "boolean"
  if (!hasStageBoundaryFields) {
    return jsonResponse(200, legacyEval)
  }
  const e4Input: E4AutoSplitInput = {
    ...(body as unknown as E4AutoSplitInput),
    repoName: input.repoName,
    branch: input.branch,
    headSha: input.headSha,
    goal: input.goal,
    recentCommits: input.recentCommits,
    pitfalls: input.pitfalls,
  }
  const stageEval = evaluateStageBoundaryAutoSplit(e4Input)
  return jsonResponse(200, {
    ...legacyEval,
    ...(body.stage_boundary === true ? { verdict: stageEval.verdict, activeSignals: stageEval.activeSignals } : {}),
    autoFork: stageEval.autoFork,
    recommendedAction: stageEval.recommendedAction,
    handoffManifest: stageEval.handoffManifest,
    stage_boundary: stageEval,
  })
}

function resolveProjectFromParamOrBody(
  db: Database,
  projectIdParam: string | undefined,
  body: Record<string, unknown>,
): ProjectRecord {
  if (projectIdParam) return resolveProjectByIdOrThrow(db, projectIdParam)
  if (typeof body.project_id === "string" && body.project_id.trim()) {
    return resolveProjectByIdOrThrow(db, body.project_id.trim())
  }
  const rawRepo =
    (typeof body.repo === "string" && body.repo.trim()) ||
    (typeof body.repo_path === "string" && body.repo_path.trim()) ||
    ""
  if (rawRepo) {
    const id = inspectRepositoryGitIdentity(rawRepo)
    return resolveProjectByIdOrThrow(db, id.projectId)
  }
  const only = db.query("SELECT * FROM project ORDER BY last_active_at DESC LIMIT 2").all() as ProjectRecord[]
  if (only.length === 1) return only[0]!
  throw new ValidationError("project_id or repo is required", "project_id")
}

export async function handlePostStageHandoff(
  ctx: DaemonRouterContext,
  projectIdParam: string | undefined,
  req: Request,
): Promise<Response> {
  const body = await readBoundedJsonObject(req)
  const project = resolveProjectFromParamOrBody(ctx.db, projectIdParam, body)
  const attachments = Array.isArray(body.attachments)
    ? body.attachments
        .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === "object"))
        .map((a) => ({
          name: String(a.name ?? a.originalName ?? "attachment"),
          mime: typeof a.mime === "string" ? a.mime : typeof a.mimeType === "string" ? a.mimeType : null,
          path: typeof a.path === "string" ? a.path : typeof a.sourcePath === "string" ? a.sourcePath : null,
        }))
    : []

  const staged = await ctx.runSerialWrite(() => {
    const res = stageHandoffBundleInTx(ctx.db, ctx.homeDir, {
      projectId: project.project_id,
      workstreamId:
        typeof body.workstream_id === "string"
          ? body.workstream_id.trim()
          : typeof body.work_unit_id === "string"
            ? body.work_unit_id.trim()
            : null,
      sourceRunId: typeof body.source_run_id === "string" ? body.source_run_id.trim() : typeof body.run_id === "string" ? body.run_id.trim() : null,
      targetRunId: typeof body.target_run_id === "string" ? body.target_run_id.trim() : null,
      sourceLoopId: typeof body.source_loop_id === "string" ? body.source_loop_id.trim() : null,
      triggerSignal: typeof body.trigger_signal === "string" ? body.trigger_signal.trim() : null,
      stageFrom: typeof body.stage_from === "string" ? body.stage_from.trim() : null,
      stageTo: typeof body.stage_to === "string" ? body.stage_to.trim() : null,
      gitHeadSha: typeof body.git_head_sha === "string" ? body.git_head_sha.trim() : null,
      dirtyTreeDigest: typeof body.dirty_tree_digest === "string" ? body.dirty_tree_digest.trim() : null,
      attachments,
      draftText: typeof body.draft_text === "string" ? body.draft_text : typeof body.draftText === "string" ? body.draftText : null,
      createSuccessorRun: Boolean(body.create_successor_run),
      targetHarnessId: typeof body.target_harness_id === "string" ? body.target_harness_id.trim() : null,
      goal: typeof body.goal === "string" ? body.goal.trim() : null,
      modelRef: typeof body.model_ref === "string" ? body.model_ref.trim() : null,
    })
    refreshEngineBProjectViews(ctx.db, ctx.homeDir, project.project_id, project.canonical_root, false)
    return res
  })

  ctx.sse.publish("hubUpdated", {
    projectId: project.project_id,
    kind: "handoff_staged",
    handoffId: staged.handoffBundle.handoff_id,
  })
  return jsonResponse(200, {
    ok: true,
    project_id: project.project_id,
    handoff_id: staged.handoffBundle.handoff_id,
    workstream_id: staged.handoffBundle.workstream_id,
    handoff_bundle: staged.handoffBundle,
    manifest_path: staged.manifestPath,
    rel_path: staged.relPath,
    tokens: staged.tokens,
    attachments: staged.attachments,
    successor_run_id: staged.successorRunId,
    supersedes_run_id: staged.supersedesRunId,
  })
}

export async function handlePostReassignWorkstream(
  ctx: DaemonRouterContext,
  projectIdParam: string | undefined,
  req: Request,
): Promise<Response> {
  const body = await readBoundedJsonObject(req)
  const project = resolveProjectFromParamOrBody(ctx.db, projectIdParam, body)
  const runId = typeof body.run_id === "string" ? body.run_id.trim() : ""
  const workstreamId =
    (typeof body.workstream_id === "string" && body.workstream_id.trim()) ||
    (typeof body.work_unit_id === "string" && body.work_unit_id.trim()) ||
    ""
  if (!runId || !workstreamId) {
    throw new ValidationError("run_id and workstream_id are required", "workstream_id")
  }

  const res = await ctx.runSerialWrite(() => {
    const out = reassignWorkstreamInTx(ctx.db, ctx.homeDir, {
      projectId: project.project_id,
      runId,
      workstreamId,
    })
    refreshEngineBProjectViews(ctx.db, ctx.homeDir, project.project_id, project.canonical_root, false)
    return out
  })

  ctx.sse.publish("hubUpdated", {
    projectId: project.project_id,
    kind: "workstream_reassign",
    runId: res.run_id,
    workstreamId: res.workstream_id,
  })
  return jsonResponse(200, res)
}
