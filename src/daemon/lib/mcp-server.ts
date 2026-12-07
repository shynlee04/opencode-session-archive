import type { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import path from "node:path"
import {
  EXCLUDED_NOISE_DIRS,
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
  queryOrientData,
} from "../../store/readonly.ts"
import { jsonResponse } from "./auth.ts"
import {
  createLocalEmbedder,
  enqueueProjectMemoryChunks,
  getOrOpenDaemonVectorDb,
  registerEmbedderCacheReset,
  type LocalEmbedder,
} from "./embedder.ts"
import { TRAVERSE_TOKEN_CEILING, executeTraverseWithIdentity } from "./mcp-traverse.ts"
import { readFileHeadShaFast, refreshEngineBProjectViews } from "./poller.ts"
import {
  clampBudget,
  executeRecordTool,
  resolveRelativeRepoInput,
  serializeBoundedPayload,
  type McpToolContext,
  type RepoResolutionOptions,
} from "./record-ops.ts"
import { runHybridPalaceSearch } from "./tunnels.ts"
import { craftSessionWarmup, craftSessionWarmupAsync } from "./warmup.ts"

export const ORIENT_MAIN_TOKEN_CEILING = 600
export const ORIENT_MAIN_DEFAULT_TOKENS = 500
export const ORIENT_SUBAGENT_TOKEN_CEILING = 450
export const SEARCH_TOKEN_CEILING = 800
export { MCP_TOOL_DEFINITIONS, TRAVERSE_TOKEN_CEILING, type McpToolContext, type McpToolDefinition }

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

const cachedIdentities = new Map<string, RepositoryGitIdentity>()
const inflightIdentityLookups = new Map<string, Promise<RepositoryGitIdentity>>()
let embedderCacheGeneration = 0
const cachedDaemonEmbedders = new WeakMap<Database, { generation: number; promise: Promise<LocalEmbedder> }>()
const cachedOrientPayloads = new WeakMap<Database, Map<string, Record<string, unknown>>>()

registerEmbedderCacheReset(() => {
  embedderCacheGeneration += 1
})

function readOrientStateStamp(db: Database, vecDb: Database | null): string {
  const tc = (db.query("SELECT total_changes() AS c").get() as { c: number }).c
  const dv = (db.query("PRAGMA data_version").get() as { data_version: number }).data_version
  const vtc = vecDb ? (vecDb.query("SELECT total_changes() AS c").get() as { c: number }).c : 0
  return `${tc}:${dv}:${vtc}`
}

async function getDaemonEmbedder(ctx: McpToolContext): Promise<LocalEmbedder> {
  if (ctx.embedder) return ctx.embedder
  const existing = cachedDaemonEmbedders.get(ctx.db)
  if (existing && existing.generation === embedderCacheGeneration) {
    const resolved = await existing.promise
    if (resolved.available) return resolved
    cachedDaemonEmbedders.delete(ctx.db)
  }
  const gen = embedderCacheGeneration
  const promise = createLocalEmbedder({ homeDir: ctx.homeDir })
  cachedDaemonEmbedders.set(ctx.db, { generation: gen, promise })
  const resolved = await promise
  if (!resolved.available) {
    cachedDaemonEmbedders.delete(ctx.db)
  }
  return resolved
}

function slugifyRepoMatch(raw: string): string {
  return raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
}

async function resolveProjectOrIdentity(
  db: Database,
  rawRepo: string,
  repoOptions?: RepoResolutionOptions,
): Promise<RepositoryGitIdentity> {
  const trimmed = resolveRelativeRepoInput(rawRepo, repoOptions, "repo")
  if (!trimmed) throw new ValidationError("Repository path or project name is required", "repo")
  const rows = db
    .query("SELECT project_id, name, canonical_root, default_branch, last_head_sha FROM project")
    .all() as Array<{
    project_id: string
    name: string
    canonical_root: string
    default_branch: string
    last_head_sha: string | null
  }>
  const lower = trimmed.toLowerCase()
  const slug = slugifyRepoMatch(trimmed)
  const matched = rows.find(
    (r) =>
      r.project_id === trimmed ||
      r.canonical_root === trimmed ||
      r.name.toLowerCase() === lower ||
      slugifyRepoMatch(r.name) === slug,
  )
  if (matched) {
    if (existsSync(matched.canonical_root)) {
      try {
        return await resolveGitIdentityFast(matched.canonical_root)
      } catch {
        // intentional: fall back to stored project identity when repo checkout moved
      }
    }
    return {
      projectId: matched.project_id,
      slug: slugifyRepoMatch(matched.name) || "project",
      name: matched.name,
      canonicalRoot: matched.canonical_root,
      gitCommonDir: path.join(matched.canonical_root, ".git"),
      gitDir: path.join(matched.canonical_root, ".git"),
      gitRemoteFp: null,
      defaultBranch: matched.default_branch,
      headSha: matched.last_head_sha,
    }
  }
  if (!path.isAbsolute(trimmed) && repoOptions?.disallowImplicitCwd) {
    const header = repoOptions.clientRepoHeader?.trim() || ""
    if (header && path.isAbsolute(header)) {
      return await resolveGitIdentityFast(path.resolve(header, trimmed))
    }
    throw new ValidationError(
      "Relative repo path requires X-Hivemind-Repo header over HTTP MCP; pass an absolute repo path or registered project name.",
      "repo",
    )
  }
  return await resolveGitIdentityFast(trimmed)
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
  repoOptions?: RepoResolutionOptions,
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

  const identity = await resolveProjectOrIdentity(ctx.db, repo, repoOptions)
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
        const liveDigest = await computeDirtyTreeDigest(identity.canonicalRoot, {
          includeUntracked: true,
          excludePrefixes: EXCLUDED_NOISE_DIRS,
        })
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
  const effectiveBudget = Math.min(maxTokens, warmupCeiling)
  const markdownBudget = Math.max(64, Math.floor(effectiveBudget * (mode === "subagent" ? 0.52 : 0.48)))
  const warmupReq = {
    repoPath: identity.canonicalRoot,
    projectId: identity.projectId,
    mode,
    role,
    promptHint,
    scopePaths,
    runId,
    maxTokens: markdownBudget,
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
  const activePatterns = data.activePatterns.slice(0, 3).map((p) => ({
    id: p.pattern_id,
    category: p.category,
    fix_rule: sanitizeHumanText(p.fix_rule).slice(0, 90),
  }))
  const activeDecisions = data.activeDecisions.slice(0, 2).map((d) => ({
    id: d.retro_id,
    summary: sanitizeHumanText(d.summary).slice(0, 90),
  }))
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
    ...(mode === "subagent"
      ? { contracts, matched_artifacts: matchedArtifacts, pitfalls, overlapping_deliverables: overlappingDeliverables }
      : {
          ...(pitfalls.length > 0 ? { pitfalls } : {}),
          ...(activePatterns.length > 0 ? { active_patterns: activePatterns } : {}),
          ...(activeDecisions.length > 0 ? { active_decisions: activeDecisions } : {}),
        }),
    ...(tunnels.length > 0 ? { tunnels } : {}),
    active_work_units: activeWorkUnits,
    recent_runs: recentRuns,
    counts: {
      modules: data.modules.length,
      artifacts: data.livingArtifacts.length,
      deltas: data.deltas.length,
    },
  }

  const compactPulseSummary = warmup.summaryMarkdown
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .slice(0, 5)
    .join("\n")
    .trim()

  const syncSummary = () => {
    payload.summary_markdown = summaryLines.value
  }

  const slimmedSessionsRef = { slimmed: false }
  const slimRelevantSessions = (): boolean => {
    if (slimmedSessionsRef.slimmed || relevantSessions.length === 0) return false
    slimmedSessionsRef.slimmed = true
    const compact = relevantSessions.map((s) => ({
      runId: s.runId,
      ...(s.workstreamId ? { workstreamId: s.workstreamId } : {}),
      ...(s.stage ? { stage: s.stage } : {}),
      ...(s.status ? { status: s.status } : {}),
      ...(s.jumpPath ? { jumpPath: s.jumpPath } : {}),
    }))
    relevantSessions.splice(0, relevantSessions.length, ...(compact as typeof relevantSessions))
    return true
  }

  const compactedSubagentRef = { done: false }
  const compactSubagentItems = (): boolean => {
    if (mode !== "subagent" || compactedSubagentRef.done) return false
    compactedSubagentRef.done = true
    let changed = false
    for (let i = 0; i < matchedArtifacts.length; i += 1) {
      const next = matchedArtifacts[i]!.slice(0, 56)
      if (next.length < matchedArtifacts[i]!.length) {
        matchedArtifacts[i] = next
        changed = true
      }
    }
    for (let i = 0; i < pitfalls.length; i += 1) {
      const next = pitfalls[i]!.slice(0, 56)
      if (next.length < pitfalls[i]!.length) {
        pitfalls[i] = next
        changed = true
      }
    }
    for (let i = 0; i < rejectedClaims.length; i += 1) {
      const next = rejectedClaims[i]!.slice(0, 56)
      if (next.length < rejectedClaims[i]!.length) {
        rejectedClaims[i] = next
        changed = true
      }
    }
    for (let i = 0; i < contracts.length; i += 1) {
      const c = contracts[i]!
      if (c.testCommands.length > 1 || c.constraintDocs.length > 1) {
        contracts[i] = { ...c, testCommands: c.testCommands.slice(0, 1), constraintDocs: c.constraintDocs.slice(0, 1) }
        changed = true
      }
    }
    if (overlappingDeliverables.length > 0) {
      const slimmed = overlappingDeliverables.map((d) => ({
        dispatchId: d.dispatchId,
        role: d.role,
        cardPath: d.cardPath.split("/").slice(-2).join("/"),
      }))
      overlappingDeliverables.splice(0, overlappingDeliverables.length, ...(slimmed as typeof overlappingDeliverables))
      changed = true
    }
    if (relevantSessions.length > 0) {
      const minimal = relevantSessions.map((s) => ({
        runId: s.runId,
        ...(s.stage ? { stage: s.stage } : {}),
      }))
      relevantSessions.splice(0, relevantSessions.length, ...(minimal as typeof relevantSessions))
      changed = true
    }
    return changed
  }

  const compactedSummaryLinesRef = { done: false }
  const compactSummaryLines = (): boolean => {
    if (compactedSummaryLinesRef.done) return false
    compactedSummaryLinesRef.done = true
    const compacted = summaryLines.value
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0)
      .map((l) => (l.length > 110 && !l.startsWith("#") ? `${l.slice(0, 107)}...` : l))
      .join("\n")
    if (compacted.length < summaryLines.value.length) {
      summaryLines.value = compacted
      syncSummary()
      return true
    }
    return false
  }

  const trimSummaryProportional = (floorChars: number): boolean => {
    if (summaryLines.value.length <= floorChars) return false
    const prev = summaryLines.value
    const targetTok = Math.max(Math.ceil(floorChars / 4), Math.floor((prev.length / 4) * 0.72))
    const next = budgetPromptSection(prev, targetTok).text
    if (next.length < prev.length) {
      summaryLines.value = next
      syncSummary()
      return true
    }
    return false
  }

  // Single-budget prioritization: shrink multi-item arrays to 1, trim secondary duplicates, compact
  // JSON duplicates and long markdown lines, then trim summary_markdown proportionally BEFORE wiping
  // primary arrays (relevant_sessions, rejected_claims, matched_artifacts, pitfalls) down to 0.
  const bounded = serializeBoundedPayload(payload, maxTokens, [
    () => (recentRuns.length > 1 ? (recentRuns.pop(), true) : false),
    () => (activeWorkUnits.length > 1 ? (activeWorkUnits.pop(), true) : false),
    () => (mode === "main" && activeDecisions.length > 1 ? (activeDecisions.pop(), true) : false),
    () => (mode === "main" && activePatterns.length > 2 ? (activePatterns.pop(), true) : false),
    () => (tunnels.length > 1 ? (tunnels.pop(), true) : false),
    () => slimRelevantSessions(),
    () => (relevantSessions.length > 1 ? (relevantSessions.pop(), true) : false),
    () => (recentCommits.length > 2 ? (recentCommits.pop(), true) : false),
    () => (rejectedClaims.length > 1 ? (rejectedClaims.pop(), true) : false),
    () => (mode === "subagent" && overlappingDeliverables.length > 1 ? (overlappingDeliverables.pop(), true) : false),
    () => (mode === "subagent" && matchedArtifacts.length > 1 ? (matchedArtifacts.pop(), true) : false),
    () => (mode === "subagent" && pitfalls.length > 1 ? (pitfalls.pop(), true) : false),
    () => (mode === "main" && pitfalls.length > 2 ? (pitfalls.pop(), true) : false),
    () => (mode === "subagent" && contracts.length > 1 ? (contracts.pop(), true) : false),
    () => (recentRuns.length > 0 ? (recentRuns.pop(), true) : false),
    () => (activeWorkUnits.length > 0 ? (activeWorkUnits.pop(), true) : false),
    () => {
      if (mode === "main" && activeDecisions.length > 0) {
        activeDecisions.pop()
        if (activeDecisions.length === 0) delete payload.active_decisions
        return true
      }
      return false
    },
    () => (mode === "main" && activePatterns.length > 1 ? (activePatterns.pop(), true) : false),
    () => {
      if (tunnels.length > 0) {
        tunnels.pop()
        if (tunnels.length === 0) delete payload.tunnels
        return true
      }
      return false
    },
    () => (recentCommits.length > 1 ? (recentCommits.pop(), true) : false),
    () => (mode === "subagent" && recentCommits.length > 0 ? (recentCommits.pop(), true) : false),
    () => compactSubagentItems(),
    () => compactSummaryLines(),
    () => trimSummaryProportional(220),
    () => {
      if (summaryLines.value.length > compactPulseSummary.length && compactPulseSummary.length > 0) {
        summaryLines.value = compactPulseSummary
        syncSummary()
        return true
      }
      return false
    },
    () => (mode === "subagent" && overlappingDeliverables.length > 0 ? (overlappingDeliverables.pop(), true) : false),
    () => trimSummaryProportional(120),
    () => (recentCommits.length > 0 ? (recentCommits.pop(), true) : false),
    () => (mode === "subagent" && contracts.length > 0 ? (contracts.pop(), true) : false),
    () => trimSummaryProportional(64),
    () => (mode === "subagent" && pitfalls.length > 0 ? (pitfalls.pop(), true) : false),
    () => {
      if (mode === "main" && activePatterns.length > 0) {
        activePatterns.pop()
        if (activePatterns.length === 0) delete payload.active_patterns
        return true
      }
      return false
    },
    () => {
      if (mode === "main" && pitfalls.length > 0) {
        pitfalls.pop()
        if (pitfalls.length === 0) delete payload.pitfalls
        return true
      }
      return false
    },
    () => (mode === "subagent" && matchedArtifacts.length > 0 ? (matchedArtifacts.pop(), true) : false),
    () => (rejectedClaims.length > 0 ? (rejectedClaims.pop(), true) : false),
    () => (relevantSessions.length > 0 ? (relevantSessions.pop(), true) : false),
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
  repoOptions?: RepoResolutionOptions,
): Promise<Record<string, unknown>> {
  const query = typeof args.query === "string" ? args.query.trim() : ""
  if (!query) throw new ValidationError("hivemind_search requires non-empty query", "query")

  const rawRepo =
    typeof args.repo === "string" && args.repo.trim()
      ? args.repo.trim()
      : typeof args.repo_path === "string" && args.repo_path.trim()
        ? args.repo_path.trim()
        : undefined
  const resolvedRawRepo = rawRepo
    ? resolveRelativeRepoInput(rawRepo, repoOptions, args.repo !== undefined ? "repo" : "repo_path")
    : undefined
  const explicitWing =
    typeof args.wing_project_id === "string" && args.wing_project_id.trim()
      ? args.wing_project_id.trim()
      : undefined
  const activeWingHint =
    typeof args.active_wing_project_id === "string" && args.active_wing_project_id.trim()
      ? args.active_wing_project_id.trim()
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

  let activeWingProjectId = explicitWing ?? activeWingHint
  let repoWingProjectId: string | undefined
  if (resolvedRawRepo) {
    const identity = await resolveProjectOrIdentity(ctx.db, resolvedRawRepo, repoOptions)
    repoWingProjectId = identity.projectId
    if (!activeWingProjectId) activeWingProjectId = identity.projectId
  }
  const effectiveExplicitWing = explicitWing ?? repoWingProjectId

  const vecDb = getDaemonVectorDb(ctx)
  const embedder = await getDaemonEmbedder(ctx)
  const result = await runHybridPalaceSearch(ctx.db, vecDb, embedder, {
    query,
    activeWingProjectId,
    explicitWingProjectId: effectiveExplicitWing,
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

export async function executeTraverseTool(
  ctx: McpToolContext,
  args: Record<string, unknown>,
  repoOptions?: RepoResolutionOptions,
): Promise<Record<string, unknown>> {
  const repo = typeof args.repo === "string" ? args.repo.trim() : ""
  if (!repo) throw new ValidationError("hivemind_traverse requires non-empty repo path", "repo")
  const identity = await resolveProjectOrIdentity(ctx.db, repo, repoOptions)
  return await executeTraverseWithIdentity(ctx, args, identity)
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
  options?: { readonly clientRepoHeader?: string | null },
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

  const repoOptions: RepoResolutionOptions = {
    clientRepoHeader: options?.clientRepoHeader ?? null,
    disallowImplicitCwd: true,
  }

  try {
    let payload: Record<string, unknown>
    switch (toolName) {
      case "hivemind_orient":
        payload = await executeOrientTool(ctx, toolArgs, repoOptions)
        break
      case "hivemind_search":
        payload = await executeSearchTool(ctx, toolArgs, repoOptions)
        break
      case "hivemind_traverse":
        payload = await executeTraverseTool(ctx, toolArgs, repoOptions)
        break
      case "hivemind_record": {
        payload = await executeRecordTool(ctx, toolArgs, repoOptions)
        const pid = typeof payload.project_id === "string" ? payload.project_id : ""
        const vecDb = getDaemonVectorDb(ctx)
        if (pid && vecDb) {
          await ctx.runSerialWrite(() => {
            if (!ctx.isStopping?.()) {
              enqueueProjectMemoryChunks(ctx.db, vecDb, pid)
            }
          })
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
