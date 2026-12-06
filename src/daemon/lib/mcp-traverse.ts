import { existsSync } from "node:fs"
import {
  EXCLUDED_NOISE_DIRS,
  ValidationError,
  budgetPromptSection,
  sanitizeHumanText,
} from "../../core/index.ts"
import {
  computeDirtyTreeDigest,
  type RepositoryGitIdentity,
} from "../../git-intel/index.ts"
import {
  lookupGraphNodesLiteFromDb,
  queryEcosystemEdges,
  queryGraphInspect,
  queryImpactData,
  queryLivingArtifacts,
  queryWorkflowLoopTree,
  searchFts5,
} from "../../store/readonly.ts"
import { collectEngineAImpactDetailsFromDb } from "./impact-helper.ts"
import {
  clampBudget,
  serializeBoundedPayload,
  type McpToolContext,
} from "./record-ops.ts"

export const TRAVERSE_TOKEN_CEILING = 800
const VALID_TRAVERSE_MODES = new Set(["impact", "lineage", "artifacts", "loops", "tunnels"])

function safeParseArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : []
  } catch {
    // intentional: malformed JSON metadata falls back to empty list on read
    return []
  }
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

  const affectedModuleIds = new Set(impact.affectedModules.map((m) => m.module_id))
  const affectedRootPaths = impact.affectedModules.map((m) => m.root_path)
  const engineA = collectEngineAImpactDetailsFromDb(
    ctx.db,
    identity.projectId,
    impact.targetPaths,
    affectedModuleIds,
    affectedRootPaths,
  )

  const cochangeNeighbors = impact.cochangeNeighbors.slice(0, 10).map((c) => ({
    source: c.sourcePath,
    neighbor: c.neighborPath,
    co_commits: c.coCommits,
    probability: Math.round(c.probability * 1000) / 1000,
  }))
  const affectedModules = impact.affectedModules.slice(0, 8).map((m) => {
    const detail = engineA.contractsByModuleId.get(m.module_id)
    return {
      module_id: m.module_id,
      name: m.name,
      root_path: m.root_path,
      test_commands: safeParseArray(m.test_commands_json),
      ...(detail?.contracts.length ? { contracts: detail.contracts } : {}),
      ...(detail?.entrypoints.length ? { entrypoints: detail.entrypoints } : {}),
      ...(detail?.testTargets.length ? { test_targets: detail.testTargets } : {}),
    }
  })

  const rawReceipts = impact.receipts.slice(0, 6)
  let liveHeadSha = identity.headSha
  let liveDirtyDigest: string | null = null
  if (rawReceipts.some((r) => r.is_stale === 0) && existsSync(identity.canonicalRoot)) {
    try {
      const liveDigest = await computeDirtyTreeDigest(identity.canonicalRoot, {
        includeUntracked: true,
        excludePrefixes: EXCLUDED_NOISE_DIRS,
      })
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
  const constraints = [...engineA.constraints]
  const crossModuleCallers = [...engineA.crossModuleCallers]
  const contradictionWarnings = [...engineA.contradictionWarnings]

  return serializeBoundedPayload(
    {
      ok: true,
      mode: "impact",
      exists: impact.exists,
      project_id: identity.projectId,
      target_paths: impact.targetPaths,
      cochange_neighbors: cochangeNeighbors,
      affected_modules: affectedModules,
      constraints,
      cross_module_callers: crossModuleCallers,
      contradiction_warnings: contradictionWarnings,
      receipts,
      matching_patterns: matchingPatterns,
      linked_artifacts: linkedArtifacts,
    },
    maxTokens,
    [
      () => (linkedArtifacts.length > 1 ? (linkedArtifacts.pop(), true) : false),
      () => (cochangeNeighbors.length > 3 ? (cochangeNeighbors.pop(), true) : false),
      () => (crossModuleCallers.length > 2 ? (crossModuleCallers.pop(), true) : false),
      () => (constraints.length > 2 ? (constraints.pop(), true) : false),
      () => (contradictionWarnings.length > 1 ? (contradictionWarnings.pop(), true) : false),
      () => (matchingPatterns.length > 2 ? (matchingPatterns.pop(), true) : false),
      () => (receipts.length > 2 ? (receipts.pop(), true) : false),
      () => (affectedModules.length > 2 ? (affectedModules.pop(), true) : false),
      () => (linkedArtifacts.length > 0 ? (linkedArtifacts.pop(), true) : false),
      () => (cochangeNeighbors.length > 0 ? (cochangeNeighbors.pop(), true) : false),
    ],
  )
}

export async function executeTraverseWithIdentity(
  ctx: McpToolContext,
  args: Record<string, unknown>,
  identity: RepositoryGitIdentity,
): Promise<Record<string, unknown>> {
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
    const targets: Array<{ entityId: string; entityKind: string }> = []
    const seenTargetIds = new Set<string>()
    for (const e of edgesRaw) {
      for (const [id, kind] of [
        [e.src_id, e.src_kind],
        [e.dst_id, e.dst_kind],
      ] as const) {
        if (!seenTargetIds.has(id)) {
          seenTargetIds.add(id)
          targets.push({ entityId: id, entityKind: kind })
        }
      }
    }
    const hydratedMap = lookupGraphNodesLiteFromDb(ctx.db, targets)
    const nodes: Array<{ id: string; kind: string; project_id: string | null; title: string }> = []
    for (const t of targets) {
      const h = hydratedMap.get(t.entityId)
      if (h) {
        nodes.push({ id: h.id, kind: h.kind, project_id: h.projectId, title: sanitizeHumanText(h.title).slice(0, 80) })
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

  if (rawNodes.length === 0 && query) {
    const orHits = searchFts5(ctx.db, {
      query,
      projectId: identity.projectId,
      matchMode: "or",
      limit: 15,
    })
    const kindSet = effectiveKinds ? new Set(effectiveKinds) : null
    const filteredHits = kindSet ? orHits.filter((h) => kindSet.has(h.entityKind)) : orHits
    const hydrated = lookupGraphNodesLiteFromDb(
      ctx.db,
      filteredHits.map((h) => ({ entityId: h.entityId, entityKind: h.entityKind })),
    )
    const seenIds = new Set<string>()
    for (const hit of filteredHits) {
      if (seenIds.has(hit.entityId)) continue
      seenIds.add(hit.entityId)
      const node = hydrated.get(hit.entityId)
      rawNodes.push({
        id: hit.entityId,
        kind: node?.kind ?? hit.entityKind,
        projectId: node?.projectId ?? hit.projectId,
        title: node?.title ?? hit.title,
        summary: node?.summary ?? hit.snippet,
        paths: node?.paths ?? (hit.paths ? hit.paths.split(/\s+/).filter(Boolean) : []),
        status: node?.status,
      })
    }
  }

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
