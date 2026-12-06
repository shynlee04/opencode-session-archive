import type { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import path from "node:path"
import {
  MCP_TOOL_DEFINITIONS,
  NotAGitRepoError,
  ValidationError,
  budgetPromptSection,
  evaluateReceiptHealth,
  formatFreshnessPillHuman,
  formatReceiptBadgeHuman,
  sanitizeHumanText,
  type McpToolDefinition,
  type PalaceHall,
} from "../../core/index.ts"
import {
  computeDirtyTreeDigest,
  inspectRepositoryGitIdentity,
  runStageADeterministicScan,
  type RepositoryGitIdentity,
} from "../../git-intel/index.ts"
import {
  evaluateProjectRunsStaleness,
  queryEcosystemEdges,
  queryGraphInspect,
  queryImpactData,
  queryLivingArtifacts,
  queryOrientData,
  queryWorkflowLoopTree,
  type GraphInspectNode,
} from "../../store/readonly.ts"
import { jsonResponse } from "./auth.ts"
import {
  createLocalEmbedder,
  enqueueProjectMemoryChunks,
  getOrOpenDaemonVectorDb,
  type LocalEmbedder,
} from "./embedder.ts"
import { readFileHeadShaFast, refreshEngineBProjectViews } from "./poller.ts"
import {
  clampBudget,
  executeRecordTool,
  serializeBoundedPayload,
  type McpToolContext,
} from "./record-ops.ts"
import { runHybridPalaceSearch } from "./tunnels.ts"
import { craftSessionWarmup, craftSessionWarmupAsync } from "./warmup.ts"

export const ORIENT_MAIN_TOKEN_CEILING = 600
export const ORIENT_MAIN_DEFAULT_TOKENS = 500
export const ORIENT_SUBAGENT_TOKEN_CEILING = 450
export const SEARCH_TOKEN_CEILING = 800
export const TRAVERSE_TOKEN_CEILING = 800
export { MCP_TOOL_DEFINITIONS, type McpToolContext, type McpToolDefinition }

const VALID_PALACE_HALLS: ReadonlySet<string> = new Set<PalaceHall>([
  "code_contracts",
  "living_artifacts",
  "glossary_terms",
  "loops_gates",
  "turns_intents",
  "deliverables",
  "commits_trailers",
  "decisions_patterns",
])

const VALID_TRAVERSE_MODES = new Set(["impact", "lineage", "artifacts", "loops", "tunnels"])

const cachedIdentities = new Map<string, RepositoryGitIdentity>()
const inflightIdentityLookups = new Map<string, Promise<RepositoryGitIdentity>>()
const cachedDaemonEmbedders = new WeakMap<Database, Promise<LocalEmbedder>>()
const cachedOrientPayloads = new WeakMap<Database, Map<string, Record<string, unknown>>>()

function readOrientStateStamp(db: Database, vecDb: Database | null): string {
  const tc = (db.query("SELECT total_changes() AS c").get() as { c: number }).c
  const dv = (db.query("PRAGMA data_version").get() as { data_version: number }).data_version
  const vtc = vecDb ? (vecDb.query("SELECT total_changes() AS c").get() as { c: number }).c : 0
  return `${tc}:${dv}:${vtc}`
}

async function getDaemonEmbedder(ctx: McpToolContext): Promise<LocalEmbedder> {
  if (ctx.embedder) return ctx.embedder
  let pending = cachedDaemonEmbedders.get(ctx.db)
  if (!pending) {
    pending = createLocalEmbedder({ homeDir: ctx.homeDir })
    cachedDaemonEmbedders.set(ctx.db, pending)
  }
  return await pending
}

function getDaemonVectorDb(ctx: McpToolContext): Database | null {
  if (ctx.vecDb !== undefined) return ctx.vecDb
  return getOrOpenDaemonVectorDb(ctx.db, ctx.homeDir)
}

async function resolveGitIdentityFast(repoPath: string): Promise<RepositoryGitIdentity> {
  const resolved = path.resolve(repoPath)
  const cached = cachedIdentities.get(resolved)
  if (cached && existsSync(resolved) && existsSync(cached.gitDir)) {
    const fastHead = readFileHeadShaFast(cached.gitCommonDir, cached.gitDir)
    if (fastHead && fastHead.headSha !== null) {
      return {
        ...cached,
        headSha: fastHead.headSha,
        defaultBranch: fastHead.defaultBranch || cached.defaultBranch,
      }
    }
  }
  const existingPromise = inflightIdentityLookups.get(resolved)
  if (existingPromise) return existingPromise

  const lookup = Promise.resolve().then(() => {
    const fresh = inspectRepositoryGitIdentity(repoPath)
    cachedIdentities.set(resolved, fresh)
    return fresh
  })
  inflightIdentityLookups.set(resolved, lookup)
  try {
    return await lookup
  } finally {
    inflightIdentityLookups.delete(resolved)
  }
}

function safeParseArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : []
  } catch {
    // intentional: malformed JSON metadata falls back to empty list on read
    return []
  }
}

export async function executeOrientTool(
  ctx: McpToolContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const repo = typeof args.repo === "string" ? args.repo.trim() : ""
  if (!repo) throw new ValidationError("hivemind_orient requires non-empty repo path", "repo")
  const mode: "main" | "subagent" = args.mode === "subagent" ? "subagent" : "main"
  const role = typeof args.role === "string" && args.role.trim() ? args.role.trim() : undefined
  const promptHint =
    typeof args.prompt_hint === "string" && args.prompt_hint.trim()
      ? args.prompt_hint.trim()
      : typeof args.promptHint === "string" && args.promptHint.trim()
        ? args.promptHint.trim()
        : undefined
  const rawScopePaths = Array.isArray(args.scope_paths)
    ? args.scope_paths
    : Array.isArray(args.paths)
      ? args.paths
      : undefined
  const scopePaths = rawScopePaths?.map(String).filter(Boolean)
  const runId = typeof args.run_id === "string" && args.run_id.trim() ? args.run_id.trim() : undefined
  const ceiling = mode === "subagent" ? ORIENT_SUBAGENT_TOKEN_CEILING : ORIENT_MAIN_TOKEN_CEILING
  const warmupCeiling = mode === "subagent" ? ORIENT_SUBAGENT_TOKEN_CEILING : ORIENT_MAIN_DEFAULT_TOKENS
  const maxTokens =
    args.max_tokens === undefined || args.max_tokens === null
      ? warmupCeiling
      : clampBudget(args.max_tokens, ceiling)

  const identity = await resolveGitIdentityFast(repo)
  const vecDb = getDaemonVectorDb(ctx)

  const existingRow = ctx.db
    .query("SELECT project_id FROM project WHERE project_id = ?")
    .get(identity.projectId) as { project_id?: string } | null
  let bootstrapped = false
  if (!existingRow?.project_id) {
    bootstrapped = await ctx.runSerialWrite(() => {
      const recheck = ctx.db
        .query("SELECT project_id FROM project WHERE project_id = ?")
        .get(identity.projectId) as { project_id?: string } | null
      if (recheck?.project_id) return false
      const scan = runStageADeterministicScan({
        repoRoot: identity.canonicalRoot,
        db: ctx.db,
        computeAsyncPatchIds: true,
        scheduleAsyncWrite: (fn) =>
          ctx.runSerialWrite(() => {
            if (ctx.isStopping?.()) return
            fn()
          }),
      })
      if (scan.pendingPatchIdPromise) {
        ctx.trackBackgroundTask?.(scan.pendingPatchIdPromise)
      }
      if (vecDb) {
        enqueueProjectMemoryChunks(ctx.db, vecDb, scan.project.project_id)
      }
      refreshEngineBProjectViews(ctx.db, ctx.homeDir, scan.project.project_id, identity.canonicalRoot, false)
      ctx.poller.ensureWatched(identity.canonicalRoot)
      ctx.sse.publish("hubUpdated", {
        projectId: scan.project.project_id,
        kind: "init",
        stage: "A_deterministic",
      })
      return true
    })
  }

  const stateStamp = !bootstrapped ? readOrientStateStamp(ctx.db, vecDb) : ""
  const cacheKey = `${identity.projectId}\0${identity.headSha ?? ""}\0${stateStamp}\0${mode}\0${role ?? ""}\0${promptHint ?? ""}\0${scopePaths?.join(",") ?? ""}\0${runId ?? ""}\0${maxTokens}`
  if (!bootstrapped) {
    const cached = cachedOrientPayloads.get(ctx.db)?.get(cacheKey)
    if (cached) return cached
  }

  const data = queryOrientData(ctx.db, {
    projectId: identity.projectId,
    canonicalRoot: identity.canonicalRoot,
    runId,
    paths: scopePaths,
  })

  const liveHead = identity.headSha
  const linkedForeignIds = new Set(data.foreignRunLinks.map((fl) => fl.foreign_run_id))
  const deduplicatedRuns = data.recentRuns.filter((r) => !linkedForeignIds.has(r.run_id))
  const activeRuns = deduplicatedRuns.filter(
    (r) => r.status === "running" || r.status === "waiting_human" || r.status === "compacting",
  )
  const distinctHarnesses = [...new Set(activeRuns.map((r) => r.harness))]
  const siblingOverlapAlert =
    distinctHarnesses.length > 1 ? `Multiple active harnesses: ${distinctHarnesses.join(", ")}` : null

  const latestReceipt = data.recentReceipts[0] ?? null
  let effectiveReceipt = latestReceipt
  let liveDirtyDigest = data.worktrees[0]?.tree_digest ?? ""
  if (
    latestReceipt &&
    latestReceipt.is_stale === 0 &&
    latestReceipt.exit_code === 0 &&
    latestReceipt.outcome === "pass"
  ) {
    let drifted = Boolean(liveHead && latestReceipt.git_head_sha !== liveHead)
    if (!drifted && existsSync(identity.canonicalRoot)) {
      try {
        const liveDigest = await computeDirtyTreeDigest(identity.canonicalRoot, { includeUntracked: true })
        liveDirtyDigest = liveDigest.dirtyTreeDigest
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

  const receiptHealth = evaluateReceiptHealth(
    effectiveReceipt ? [effectiveReceipt, ...data.recentReceipts.slice(1)] : data.recentReceipts,
    liveHead ?? "",
    liveDirtyDigest,
  )

  const warmupOpts = {
    liveHeadSha: liveHead,
    liveDirtyDigest,
    receiptHealth,
    orientData: data,
  }
  const warmupReq = {
    repoPath: identity.canonicalRoot,
    projectId: identity.projectId,
    mode,
    role,
    promptHint,
    scopePaths,
    runId,
    maxTokens: Math.min(maxTokens, warmupCeiling),
  }
  const warmup = promptHint
    ? await craftSessionWarmupAsync(ctx.db, vecDb, warmupReq, {
        ...warmupOpts,
        embedder: await getDaemonEmbedder(ctx),
      })
    : craftSessionWarmup(ctx.db, vecDb, warmupReq, warmupOpts)

  const topRuns = deduplicatedRuns.slice(0, 4)
  const stalenessMap = evaluateProjectRunsStaleness(ctx.db, {
    projectId: identity.projectId,
    currentHeadSha: liveHead,
    runs: topRuns,
    epochs: data.recentEpochs,
    deltas: data.deltas,
  })

  const recentCommits = [...warmup.recentCommits]
  const relevantSessions = [...warmup.relevantSessions]
  const rejectedClaims = [...warmup.rejectedClaims]
  const contracts = [...warmup.contracts]
  const matchedArtifacts = [...warmup.matchedArtifacts]
  const pitfalls = [...warmup.pitfalls]
  const overlappingDeliverables = [...warmup.overlappingDeliverables]
  const tunnels = [...warmup.tunnels]
  const recentRuns = topRuns.map((r) => {
    const st = stalenessMap.get(r.run_id)!
    return {
      run_id: r.run_id,
      harness: r.harness,
      status: r.status,
      verdict: st.verdict,
      freshness: formatFreshnessPillHuman(st.verdict),
    }
  })
  const activeWorkUnits = data.activeWorkUnits.slice(0, 4).map((wu) => ({
    id: wu.work_unit_id,
    title: sanitizeHumanText(wu.title).slice(0, 70),
    status: wu.status,
  }))
  const summaryLines = { value: warmup.summaryMarkdown }

  const payload: Record<string, unknown> = {
    ok: true,
    bootstrapped,
    mode,
    ...(role ? { role } : {}),
    project_id: identity.projectId,
    repo: identity.name,
    branch: identity.defaultBranch,
    head_sha: liveHead ? liveHead.slice(0, 12) : null,
    receipt: formatReceiptBadgeHuman(effectiveReceipt),
    ...(siblingOverlapAlert ? { sibling_overlap_alert: siblingOverlapAlert } : {}),
    ...(warmup.activeLoopSummary ? { active_loop: warmup.activeLoopSummary } : {}),
    ...(warmup.skeletonPath ? { skeleton_path: warmup.skeletonPath } : {}),
    summary_markdown: summaryLines.value,
    recent_commits: recentCommits,
    relevant_sessions: relevantSessions,
    rejected_claims: rejectedClaims,
    ...(mode === "subagent" ? { contracts, matched_artifacts: matchedArtifacts, pitfalls, overlapping_deliverables: overlappingDeliverables } : {}),
    ...(tunnels.length > 0 ? { tunnels } : {}),
    active_work_units: activeWorkUnits,
    recent_runs: recentRuns,
    counts: {
      modules: data.modules.length,
      artifacts: data.livingArtifacts.length,
      deltas: data.deltas.length,
    },
  }

  const syncSummary = () => {
    payload.summary_markdown = summaryLines.value
  }

  const bounded = serializeBoundedPayload(payload, maxTokens, [
    () => {
      if (tunnels.length > 0) {
        tunnels.pop()
        if (tunnels.length === 0) delete payload.tunnels
        return true
      }
      return false
    },
    () => (relevantSessions.length > 0 ? (relevantSessions.pop(), true) : false),
    () => (rejectedClaims.length > 0 ? (rejectedClaims.pop(), true) : false),
    () => (recentCommits.length > 0 ? (recentCommits.pop(), true) : false),
    () => (mode === "subagent" && overlappingDeliverables.length > 1 ? (overlappingDeliverables.pop(), true) : false),
    () => (mode === "subagent" && matchedArtifacts.length > 1 ? (matchedArtifacts.pop(), true) : false),
    () => (mode === "subagent" && pitfalls.length > 1 ? (pitfalls.pop(), true) : false),
    () => (mode === "subagent" && contracts.length > 1 ? (contracts.pop(), true) : false),
    () => (mode === "subagent" && overlappingDeliverables.length > 0 ? (overlappingDeliverables.pop(), true) : false),
    () => (mode === "subagent" && matchedArtifacts.length > 0 ? (matchedArtifacts.pop(), true) : false),
    () => (mode === "subagent" && pitfalls.length > 0 ? (pitfalls.pop(), true) : false),
    () => (mode === "subagent" && contracts.length > 0 ? (contracts.pop(), true) : false),
    () => (activeWorkUnits.length > 1 ? (activeWorkUnits.pop(), true) : false),
    () => (recentRuns.length > 3 ? (recentRuns.pop(), true) : false),
    () => {
      if (summaryLines.value.length > 80) {
        const prev = summaryLines.value
        const curTok = Math.max(12, Math.floor(prev.length / 8))
        const next = budgetPromptSection(prev, curTok).text
        if (next.length < prev.length) {
          summaryLines.value = next
          syncSummary()
          return true
        }
      }
      return false
    },
    () => (recentRuns.length > 0 ? (recentRuns.pop(), true) : false),
    () => (activeWorkUnits.length > 0 ? (activeWorkUnits.pop(), true) : false),
  ])

  const hasFreshPassingReceipt = Boolean(latestReceipt && latestReceipt.is_stale === 0 && latestReceipt.exit_code === 0 && latestReceipt.outcome === "pass")
  if (!bootstrapped && !hasFreshPassingReceipt) {
    let dbCache = cachedOrientPayloads.get(ctx.db)
    if (!dbCache) {
      dbCache = new Map()
      cachedOrientPayloads.set(ctx.db, dbCache)
    }
    if (dbCache.size >= 32) dbCache.clear()
    dbCache.set(cacheKey, bounded)
  }
  return bounded
}

export async function executeSearchTool(
  ctx: McpToolContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const query = typeof args.query === "string" ? args.query.trim() : ""
  if (!query) throw new ValidationError("hivemind_search requires non-empty query", "query")

  const rawRepo =
    typeof args.repo === "string" && args.repo.trim()
      ? args.repo.trim()
      : typeof args.repo_path === "string" && args.repo_path.trim()
        ? args.repo_path.trim()
        : undefined
  const explicitWing =
    typeof args.wing_project_id === "string" && args.wing_project_id.trim()
      ? args.wing_project_id.trim()
      : undefined
  const roomId = typeof args.room_id === "string" && args.room_id.trim() ? args.room_id.trim() : undefined
  const hallRaw = typeof args.hall === "string" && args.hall.trim() ? args.hall.trim() : undefined
  if (hallRaw && !VALID_PALACE_HALLS.has(hallRaw)) {
    throw new ValidationError(`Invalid PalaceHall "${hallRaw}"`, "hall")
  }
  const hall = hallRaw as PalaceHall | undefined
  const includeHistory = args.include_history === true
  const limit =
    typeof args.limit === "number" && Number.isFinite(args.limit)
      ? Math.max(1, Math.min(50, Math.trunc(args.limit)))
      : 10
  const maxTokens = clampBudget(args.max_tokens, SEARCH_TOKEN_CEILING)

  let activeWingProjectId = explicitWing
  if (!activeWingProjectId && rawRepo) {
    const identity = await resolveGitIdentityFast(rawRepo)
    activeWingProjectId = identity.projectId
  }

  const vecDb = getDaemonVectorDb(ctx)
  const embedder = await getDaemonEmbedder(ctx)
  const result = await runHybridPalaceSearch(ctx.db, vecDb, embedder, {
    query,
    activeWingProjectId,
    explicitWingProjectId: explicitWing,
    roomId,
    hall,
    includeHistory,
    limit,
  })
  const hits = [...result.hits]

  return serializeBoundedPayload(
    {
      ok: true,
      ...result,
      results: hits,
      hits,
    },
    maxTokens,
    [
      () => (hits.length > 3 ? (hits.pop(), true) : false),
      () => (hits.length > 1 ? (hits.pop(), true) : false),
      () => (hits.length > 0 ? (hits.pop(), true) : false),
    ],
  )
}

async function executeImpactTraversal(
  ctx: McpToolContext,
  identity: RepositoryGitIdentity,
  paths: readonly string[],
  maxTokens: number,
): Promise<Record<string, unknown>> {
  const impact = queryImpactData(ctx.db, {
    projectId: identity.projectId,
    canonicalRoot: identity.canonicalRoot,
    paths,
  })

  const cochangeNeighbors = impact.cochangeNeighbors.slice(0, 10).map((c) => ({
    source: c.sourcePath,
    neighbor: c.neighborPath,
    co_commits: c.coCommits,
    probability: Math.round(c.probability * 1000) / 1000,
  }))
  const affectedModules = impact.affectedModules.slice(0, 8).map((m) => ({
    module_id: m.module_id,
    name: m.name,
    root_path: m.root_path,
    test_commands: safeParseArray(m.test_commands_json),
  }))

  const rawReceipts = impact.receipts.slice(0, 6)
  let liveHeadSha = identity.headSha
  let liveDirtyDigest: string | null = null
  if (rawReceipts.some((r) => r.is_stale === 0) && existsSync(identity.canonicalRoot)) {
    try {
      const liveDigest = await computeDirtyTreeDigest(identity.canonicalRoot, { includeUntracked: true })
      if (liveDigest.headSha) liveHeadSha = liveDigest.headSha
      liveDirtyDigest = liveDigest.dirtyTreeDigest
    } catch {
      // intentional: unreadable repo checkout falls back to stored receipt staleness
    }
  }
  const receipts = rawReceipts.map((r) => {
    let isStale = r.is_stale
    if (isStale === 0) {
      const headDrifted = Boolean(liveHeadSha && r.git_head_sha !== liveHeadSha)
      const dirtyDrifted = liveDirtyDigest !== null && r.dirty_tree_digest !== liveDirtyDigest
      if (headDrifted || dirtyDrifted) isStale = 1
    }
    return { receipt_id: r.receipt_id, command: r.command, outcome: r.outcome, is_stale: isStale }
  })
  const matchingPatterns = impact.matchingPatterns.slice(0, 6).map((p) => ({
    pattern_id: p.pattern_id,
    category: p.category,
    fix_rule: sanitizeHumanText(p.fix_rule).slice(0, 90),
  }))
  const linkedArtifacts = impact.linkedArtifacts.slice(0, 6).map((a) => ({
    artifact_id: a.artifact_id,
    rel_path: a.rel_path,
    family: a.artifact_family,
    fact_verdict: a.fact_verdict,
  }))

  return serializeBoundedPayload(
    {
      ok: true,
      mode: "impact",
      exists: impact.exists,
      project_id: identity.projectId,
      target_paths: impact.targetPaths,
      cochange_neighbors: cochangeNeighbors,
      affected_modules: affectedModules,
      receipts,
      matching_patterns: matchingPatterns,
      linked_artifacts: linkedArtifacts,
    },
    maxTokens,
    [
      () => (linkedArtifacts.length > 1 ? (linkedArtifacts.pop(), true) : false),
      () => (cochangeNeighbors.length > 3 ? (cochangeNeighbors.pop(), true) : false),
      () => (matchingPatterns.length > 2 ? (matchingPatterns.pop(), true) : false),
      () => (receipts.length > 2 ? (receipts.pop(), true) : false),
      () => (affectedModules.length > 2 ? (affectedModules.pop(), true) : false),
      () => (linkedArtifacts.length > 0 ? (linkedArtifacts.pop(), true) : false),
      () => (cochangeNeighbors.length > 0 ? (cochangeNeighbors.pop(), true) : false),
    ],
  )
}

export async function executeTraverseTool(
  ctx: McpToolContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const repo = typeof args.repo === "string" ? args.repo.trim() : ""
  if (!repo) throw new ValidationError("hivemind_traverse requires non-empty repo path", "repo")
  const depthRaw = args.depth ?? 1
  if (depthRaw !== 1 && depthRaw !== 2) {
    throw new ValidationError("hivemind_traverse depth must be 1 or 2", "depth")
  }
  const paths = Array.isArray(args.paths) ? args.paths.map((p) => String(p).trim()).filter(Boolean) : []
  const nodeId = typeof args.node_id === "string" && args.node_id.trim() ? args.node_id.trim() : undefined
  const query = typeof args.query === "string" && args.query.trim() ? args.query.trim() : undefined
  const modeRaw =
    typeof args.mode === "string" && args.mode.trim()
      ? args.mode.trim().toLowerCase()
      : paths.length > 0 && !nodeId && !query
        ? "impact"
        : "lineage"
  if (!VALID_TRAVERSE_MODES.has(modeRaw)) {
    throw new ValidationError(`Invalid hivemind_traverse mode "${modeRaw}"`, "mode")
  }
  const mode = modeRaw as "impact" | "lineage" | "artifacts" | "loops" | "tunnels"
  const kinds = Array.isArray(args.kinds) ? args.kinds.map(String).filter(Boolean) : undefined
  const maxTokens = clampBudget(args.max_tokens, TRAVERSE_TOKEN_CEILING)

  const identity = await resolveGitIdentityFast(repo)

  if (mode === "impact") {
    if (paths.length === 0) {
      throw new ValidationError("hivemind_traverse mode='impact' requires non-empty paths array", "paths")
    }
    return await executeImpactTraversal(ctx, identity, paths, maxTokens)
  }

  if (mode === "tunnels") {
    const edgesRaw = queryEcosystemEdges(ctx.db, {
      projectId: identity.projectId,
      isTunnel: true,
      activeOnly: true,
      limit: 30,
    })
    const nodeCache = new Map<string, GraphInspectNode | null>()
    const nodes: Array<{ id: string; kind: string; project_id: string | null; title: string }> = []
    for (const e of edgesRaw) {
      for (const id of [e.src_id, e.dst_id]) {
        if (!nodeCache.has(id)) {
          const h = queryGraphInspect(ctx.db, { nodeId: id, depth: 1, limit: 1 }).nodes[0] ?? null
          nodeCache.set(id, h)
          if (h) nodes.push({ id: h.id, kind: h.kind, project_id: h.projectId, title: sanitizeHumanText(h.title).slice(0, 80) })
        }
      }
    }
    const edges = edgesRaw.map((e) => ({
      edge_id: e.edge_id,
      src: e.src_id,
      dst: e.dst_id,
      kind: e.edge_kind,
      src_project_id: e.src_project_id,
      dst_project_id: e.dst_project_id,
      weight: e.weight,
      evidence: e.evidence_ref,
    }))
    return serializeBoundedPayload(
      { ok: true, mode: "tunnels", project_id: identity.projectId, nodes, edges },
      maxTokens,
      [
        () => (edges.length > 3 ? (edges.pop(), true) : false),
        () => (nodes.length > 4 ? (nodes.pop(), true) : false),
        () => (edges.length > 0 ? (edges.pop(), true) : false),
        () => (nodes.length > 0 ? (nodes.pop(), true) : false),
      ],
    )
  }

  const effectiveKinds =
    kinds ??
    (mode === "artifacts"
      ? ["living_artifact", "module_node"]
      : mode === "loops"
        ? ["workflow_loop", "workstream", "turn_anchor", "task_dispatch"]
        : undefined)

  const result = queryGraphInspect(ctx.db, {
    projectId: identity.projectId,
    nodeId,
    query,
    depth: depthRaw,
    kinds: effectiveKinds,
    limit: 25,
  })

  const rawNodes = [...result.nodes]

  if (mode === "artifacts" && rawNodes.length === 0) {
    const arts = queryLivingArtifacts(ctx.db, { projectId: identity.projectId, limit: 15 })
    for (const a of arts) {
      rawNodes.push({
        id: a.artifact_id,
        kind: "living_artifact",
        projectId: a.project_id,
        title: a.title,
        summary: `${a.artifact_family}/${a.artifact_subtype} (${a.fact_verdict})`,
        paths: [a.rel_path],
        status: a.fact_verdict,
      })
    }
  } else if (mode === "loops" && rawNodes.length === 0) {
    const loops = queryWorkflowLoopTree(ctx.db, { projectId: identity.projectId, limit: 15 })
    for (const l of loops) {
      rawNodes.push({
        id: l.workflow_loop_id,
        kind: "workflow_loop",
        projectId: l.project_id,
        title: `${l.loop_kind} (${l.orchestration_pattern})`,
        summary: `${l.stage} exit=${l.exit_gate_status}`,
        paths: [],
        status: l.exit_gate_status,
      })
    }
  }

  const nodes = rawNodes.map((n) => ({
    id: n.id,
    kind: n.kind,
    title: sanitizeHumanText(n.title).slice(0, 80),
    summary: budgetPromptSection(sanitizeHumanText(n.summary), 30).text,
    paths: n.paths.slice(0, 5),
    ...(n.status ? { status: n.status } : {}),
  }))
  const edges = result.edges.slice(0, 20).map((e) => ({
    src: e.src_id,
    dst: e.dst_id,
    kind: e.edge_kind,
  }))
  const ftsHits = result.ftsHits.slice(0, 10).map((h) => ({
    id: h.entityId,
    kind: h.entityKind,
    title: sanitizeHumanText(h.title).slice(0, 70),
    paths: h.paths.slice(0, 80),
  }))

  return serializeBoundedPayload(
    {
      ok: true,
      mode,
      exists: result.exists,
      project_id: identity.projectId,
      depth: depthRaw,
      nodes,
      edges,
      fts_hits: ftsHits,
    },
    maxTokens,
    [
      () => (edges.length > 4 ? (edges.pop(), true) : false),
      () => (ftsHits.length > 3 ? (ftsHits.pop(), true) : false),
      () => (nodes.length > 3 ? (nodes.pop(), true) : false),
      () => (edges.length > 0 ? (edges.pop(), true) : false),
      () => (ftsHits.length > 1 ? (ftsHits.pop(), true) : false),
      () => (nodes.length > 1 ? (nodes.pop(), true) : false),
    ],
  )
}

function rpcError(id: string | number | null, code: number, message: string, data?: Record<string, unknown>): Response {
  return jsonResponse(200, {
    jsonrpc: "2.0",
    id,
    error: { code, message, ...(data ? { data } : {}) },
  })
}

export async function handleMcpHttpRequest(
  rawBodyText: string,
  ctx: McpToolContext,
): Promise<Response> {
  let reqObj: Record<string, unknown>
  try {
    const parsed = JSON.parse(rawBodyText) as unknown
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return rpcError(null, -32600, "Invalid JSON-RPC 2.0 request object")
    }
    reqObj = parsed as Record<string, unknown>
  } catch {
    return rpcError(null, -32700, "Parse error: invalid JSON")
  }

  const id = typeof reqObj.id === "string" || typeof reqObj.id === "number" ? reqObj.id : null
  if (reqObj.jsonrpc !== "2.0" || typeof reqObj.method !== "string") {
    return rpcError(id, -32600, "Invalid Request: expected jsonrpc '2.0' and string method")
  }

  const method = reqObj.method
  if (method === "initialize") {
    return jsonResponse(200, {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "hivemind-substrate", version: ctx.version },
      },
    })
  }
  if (method === "notifications/initialized" || method === "ping") {
    return jsonResponse(200, { jsonrpc: "2.0", id, result: {} })
  }
  if (method === "tools/list") {
    return jsonResponse(200, {
      jsonrpc: "2.0",
      id,
      result: { tools: MCP_TOOL_DEFINITIONS },
    })
  }
  if (method !== "tools/call") {
    return rpcError(id, -32601, `Method not found: ${method}`)
  }

  const params = reqObj.params
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    return rpcError(id, -32602, "Invalid params: expected { name, arguments }")
  }
  const toolName = (params as Record<string, unknown>).name
  const toolArgsRaw = (params as Record<string, unknown>).arguments ?? {}
  if (typeof toolName !== "string" || !toolArgsRaw || typeof toolArgsRaw !== "object" || Array.isArray(toolArgsRaw)) {
    return rpcError(id, -32602, "Invalid params: tool name and object arguments required")
  }
  const toolArgs = toolArgsRaw as Record<string, unknown>

  try {
    let payload: Record<string, unknown>
    switch (toolName) {
      case "hivemind_orient":
        payload = await executeOrientTool(ctx, toolArgs)
        break
      case "hivemind_search":
        payload = await executeSearchTool(ctx, toolArgs)
        break
      case "hivemind_traverse":
        payload = await executeTraverseTool(ctx, toolArgs)
        break
      case "hivemind_record": {
        payload = await executeRecordTool(ctx, toolArgs)
        const pid = typeof payload.project_id === "string" ? payload.project_id : ""
        const vecDb = getDaemonVectorDb(ctx)
        if (pid && vecDb) {
          enqueueProjectMemoryChunks(ctx.db, vecDb, pid)
        }
        break
      }
      default:
        return rpcError(id, -32602, `Unknown MCP tool: ${toolName}`, { code: "UNKNOWN_TOOL" })
    }

    return jsonResponse(200, {
      jsonrpc: "2.0",
      id,
      result: {
        content: [{ type: "text", text: JSON.stringify(payload) }],
        structuredContent: payload,
        isError: false,
      },
    })
  } catch (err) {
    if (err instanceof ValidationError || err instanceof NotAGitRepoError) {
      return rpcError(id, -32602, err.message, {
        code: err.code,
        ...(err instanceof ValidationError && err.field ? { field: err.field } : {}),
      })
    }
    return rpcError(id, -32603, err instanceof Error ? err.message : String(err))
  }
}
