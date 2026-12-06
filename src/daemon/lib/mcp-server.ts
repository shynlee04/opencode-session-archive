import { existsSync } from "node:fs"
import path from "node:path"
import {
  NotAGitRepoError,
  ValidationError,
  budgetPromptSection,
  evaluateStalenessVerdict,
  formatFreshnessPillHuman,
  formatReceiptBadgeHuman,
  sanitizeHumanText,
} from "../../core/index.ts"
import {
  inspectRepositoryGitIdentity,
  runStageADeterministicScan,
  type RepositoryGitIdentity,
} from "../../git-intel/index.ts"
import { queryGraphInspect, queryImpactData, queryOrientData } from "../../store/readonly.ts"
import { jsonResponse } from "./auth.ts"
import { readFileHeadShaFast, refreshProjectViewsFromDb } from "./poller.ts"
import {
  clampBudget,
  executeRecordTool,
  serializeBoundedPayload,
  type McpToolContext,
} from "./record-ops.ts"

export const ORIENT_TOKEN_CEILING = 600
export const TRAVERSE_TOKEN_CEILING = 800
export const IMPACT_TOKEN_CEILING = 600
export type { McpToolContext }

export interface McpToolDefinition {
  readonly name: string
  readonly description: string
  readonly inputSchema: Record<string, unknown>
  readonly _meta?: Record<string, unknown>
}

export const MCP_TOOL_DEFINITIONS: readonly McpToolDefinition[] = [
  {
    name: "hivemind_orient",
    description:
      "Orient on live Repo/Git state, active WorkUnits, sibling-harness overlap, recent CommitBatches, run StalenessVerdicts, and module pitfalls (<= 600 tok). Auto-bootstraps cold Git repos.",
    _meta: { "antigravity/alwaysLoad": true },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["repo"],
      properties: {
        repo: { type: "string", description: "Path inside the target Git repository" },
        run_id: { type: "string", description: "Optional execution run ID for epoch focus" },
        paths: { type: "array", items: { type: "string" }, description: "Optional repo-relative focus paths" },
        max_tokens: { type: "number", description: "Optional token cap (max 600)" },
      },
    },
  },
  {
    name: "hivemind_traverse",
    description:
      "Traverse 1-2 hops across WorkUnits, CommitBatches, ExecutionRuns, CompactionEpochs, VerificationReceipts, LearnedPatterns, RetrospectiveNotes, and RepoDocs with FTS5 recall (<= 800 tok).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["repo"],
      properties: {
        repo: { type: "string" },
        node_id: { type: "string" },
        query: { type: "string" },
        depth: { type: "number", enum: [1, 2] },
        kinds: { type: "array", items: { type: "string" } },
        max_tokens: { type: "number" },
      },
    },
  },
  {
    name: "hivemind_impact",
    description:
      "Analyze polyglot CoChangeEdge neighbors, affected ModuleNodes + test commands, stale/missing VerificationReceipts, and matching LearnedPatterns for paths (<= 600 tok).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["repo", "paths"],
      properties: {
        repo: { type: "string" },
        paths: { type: "array", items: { type: "string" }, minItems: 1 },
        max_tokens: { type: "number" },
      },
    },
  },
  {
    name: "hivemind_record",
    description:
      "Git-validated atomic write for checkpoints, decisions, learned patterns, verification receipts, and retrospective notes (<= 300 tok ack).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["repo", "kind", "payload"],
      properties: {
        repo: { type: "string" },
        kind: { type: "string", enum: ["checkpoint", "decision", "pattern", "receipt", "retro"] },
        work_unit_id: { type: "string" },
        run_id: { type: "string" },
        portable: { type: "boolean" },
        payload: { type: "object" },
      },
    },
  },
]

const cachedIdentities = new Map<string, RepositoryGitIdentity>()
const inflightIdentityLookups = new Map<string, Promise<RepositoryGitIdentity>>()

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
  const runId = typeof args.run_id === "string" && args.run_id.trim() ? args.run_id.trim() : undefined
  const paths = Array.isArray(args.paths) ? args.paths.map(String) : undefined
  const maxTokens = clampBudget(args.max_tokens, ORIENT_TOKEN_CEILING)

  const identity = await resolveGitIdentityFast(repo)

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
        computeAsyncPatchIds: false,
      })
      refreshProjectViewsFromDb(ctx.db, ctx.homeDir, scan.project.project_id, identity.canonicalRoot, false)
      ctx.poller.ensureWatched(identity.canonicalRoot)
      ctx.sse.publish("hubUpdated", {
        projectId: scan.project.project_id,
        kind: "init",
        stage: "A_deterministic",
      })
      return true
    })
  }

  const data = queryOrientData(ctx.db, {
    projectId: identity.projectId,
    canonicalRoot: identity.canonicalRoot,
    runId,
    paths,
  })

  const liveHead = identity.headSha
  const distinctHarnesses = [...new Set(data.recentRuns.map((r) => r.harness))]
  const siblingOverlapAlert =
    distinctHarnesses.length > 1
      ? `Multiple active harnesses observed: ${distinctHarnesses.join(", ")}`
      : null

  const activeWorkUnits = data.activeWorkUnits.slice(0, 6).map((wu) => ({
    id: wu.work_unit_id,
    title: sanitizeHumanText(wu.title),
    status: wu.status,
    branch: wu.branch,
  }))
  const recentCommits = data.recentCommits.slice(0, 5).map((cb) => ({
    sha: cb.commit_sha.slice(0, 12),
    sector: cb.sector,
    harness: cb.attributed_harness,
    summary: sanitizeHumanText(cb.summary).slice(0, 80),
  }))
  const recentRuns = data.recentRuns.slice(0, 5).map((r) => {
    const epoch = data.recentEpochs.find((e) => e.run_id === r.run_id)
    const touched = epoch ? safeParseArray(epoch.touched_paths_json) : []
    const staleness = evaluateStalenessVerdict({
      anchorHeadSha: r.last_head_sha,
      currentHeadSha: liveHead,
      touchedPaths: touched,
      externallyChangedPaths: data.deltas.map((d) => d.rel_path),
      superseded: r.status === "stale_snapshot",
    })
    return {
      run_id: r.run_id,
      harness: r.harness,
      status: r.status,
      verdict: staleness.verdict,
      freshness: formatFreshnessPillHuman(staleness.verdict),
    }
  })
  const activePatterns = data.activePatterns.slice(0, 4).map((p) => ({
    id: p.pattern_id,
    category: p.category,
    fix_rule: sanitizeHumanText(p.fix_rule).slice(0, 90),
  }))
  const activeDecisions = data.activeDecisions.slice(0, 4).map((d) => ({
    id: d.retro_id,
    summary: sanitizeHumanText(d.summary).slice(0, 90),
  }))
  const worktrees = data.worktrees.slice(0, 3).map((wt) => ({
    branch: wt.branch,
    material_dirty: wt.material_dirty_count,
    noise_dirty: wt.noise_dirty_count,
  }))
  const latestReceipt = data.recentReceipts[0] ?? null

  const payload = {
    ok: true,
    bootstrapped,
    project_id: identity.projectId,
    repo: identity.name,
    branch: identity.defaultBranch,
    head_sha: liveHead ? liveHead.slice(0, 12) : null,
    receipt: formatReceiptBadgeHuman(latestReceipt),
    ...(siblingOverlapAlert ? { sibling_overlap_alert: siblingOverlapAlert } : {}),
    worktrees,
    active_work_units: activeWorkUnits,
    recent_commits: recentCommits,
    recent_runs: recentRuns,
    active_patterns: activePatterns,
    active_decisions: activeDecisions,
    counts: {
      modules: data.modules.length,
      docs: data.docs.length,
      deltas: data.deltas.length,
    },
  }

  return serializeBoundedPayload(payload, maxTokens, [
    () => (activeDecisions.length > 0 ? (activeDecisions.pop(), true) : false),
    () => (activePatterns.length > 0 ? (activePatterns.pop(), true) : false),
    () => (recentRuns.length > 1 ? (recentRuns.pop(), true) : false),
    () => (recentCommits.length > 1 ? (recentCommits.pop(), true) : false),
    () => (activeWorkUnits.length > 1 ? (activeWorkUnits.pop(), true) : false),
    () => (worktrees.length > 1 ? (worktrees.pop(), true) : false),
    () => (recentCommits.length > 0 ? (recentCommits.pop(), true) : false),
    () => (recentRuns.length > 0 ? (recentRuns.pop(), true) : false),
    () => (activeWorkUnits.length > 0 ? (activeWorkUnits.pop(), true) : false),
    () => (worktrees.length > 0 ? (worktrees.pop(), true) : false),
  ])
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
  const nodeId = typeof args.node_id === "string" && args.node_id.trim() ? args.node_id.trim() : undefined
  const query = typeof args.query === "string" && args.query.trim() ? args.query.trim() : undefined
  const kinds = Array.isArray(args.kinds) ? args.kinds.map(String).filter(Boolean) : undefined
  const maxTokens = clampBudget(args.max_tokens, TRAVERSE_TOKEN_CEILING)

  const identity = await resolveGitIdentityFast(repo)
  const result = queryGraphInspect(ctx.db, {
    projectId: identity.projectId,
    nodeId,
    query,
    depth: depthRaw,
    kinds,
    limit: 25,
  })

  const nodes = result.nodes.map((n) => ({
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

export async function executeImpactTool(
  ctx: McpToolContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const repo = typeof args.repo === "string" ? args.repo.trim() : ""
  if (!repo) throw new ValidationError("hivemind_impact requires non-empty repo path", "repo")
  const paths = Array.isArray(args.paths) ? args.paths.map((p) => String(p).trim()).filter(Boolean) : []
  if (paths.length === 0) {
    throw new ValidationError("hivemind_impact requires non-empty paths array", "paths")
  }
  const maxTokens = clampBudget(args.max_tokens, IMPACT_TOKEN_CEILING)

  const identity = await resolveGitIdentityFast(repo)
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
  const receipts = impact.receipts.slice(0, 6).map((r) => ({
    receipt_id: r.receipt_id,
    command: r.command,
    outcome: r.outcome,
    is_stale: r.is_stale,
  }))
  const matchingPatterns = impact.matchingPatterns.slice(0, 6).map((p) => ({
    pattern_id: p.pattern_id,
    category: p.category,
    fix_rule: sanitizeHumanText(p.fix_rule).slice(0, 90),
  }))
  const linkedDocs = impact.linkedDocs.slice(0, 6).map((d) => ({
    rel_path: d.rel_path,
    kind: d.inferred_kind,
    freshness: d.freshness_state,
  }))

  return serializeBoundedPayload(
    {
      ok: true,
      exists: impact.exists,
      project_id: identity.projectId,
      target_paths: impact.targetPaths,
      cochange_neighbors: cochangeNeighbors,
      affected_modules: affectedModules,
      receipts,
      matching_patterns: matchingPatterns,
      linked_docs: linkedDocs,
    },
    maxTokens,
    [
      () => (linkedDocs.length > 1 ? (linkedDocs.pop(), true) : false),
      () => (cochangeNeighbors.length > 3 ? (cochangeNeighbors.pop(), true) : false),
      () => (matchingPatterns.length > 2 ? (matchingPatterns.pop(), true) : false),
      () => (receipts.length > 2 ? (receipts.pop(), true) : false),
      () => (affectedModules.length > 2 ? (affectedModules.pop(), true) : false),
      () => (linkedDocs.length > 0 ? (linkedDocs.pop(), true) : false),
      () => (cochangeNeighbors.length > 0 ? (cochangeNeighbors.pop(), true) : false),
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
      case "hivemind_traverse":
        payload = await executeTraverseTool(ctx, toolArgs)
        break
      case "hivemind_impact":
        payload = await executeImpactTool(ctx, toolArgs)
        break
      case "hivemind_record":
        payload = await executeRecordTool(ctx, toolArgs)
        break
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
