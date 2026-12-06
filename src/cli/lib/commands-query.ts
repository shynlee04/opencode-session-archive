import { existsSync } from "node:fs"
import path from "node:path"
import {
  ValidationError,
  formatFreshnessPillHuman,
  formatReceiptBadgeHuman,
  sanitizeHumanText,
} from "../../core/index.ts"
import {
  computeDirtyTreeDigest,
  inspectRepositoryGitIdentity,
  runStageADeterministicScan,
} from "../../git-intel/index.ts"
import {
  checkpointAndClose,
  openControlPlaneStore,
  propagateEcosystemStaleness,
  resolveHivemindHome,
  runImmediate,
} from "../../store/index.ts"
import {
  closeReadOnlyControlPlane,
  evaluateProjectRunsStaleness,
  openReadOnlyControlPlane,
  queryBlobParseCacheBatch,
  queryEcosystemEdges,
  queryGraphInspect,
  queryImpactData,
  queryLivingArtifacts,
  queryModuleHierarchy,
  queryOrientData,
  queryWorktreeFileEntries,
} from "../../store/readonly.ts"
import { callMcpTool, discoverDaemon, fetchDaemonApi } from "../../daemon/client.ts"
import { refreshProjectViews } from "./commands-init.ts"
import type { ParsedCliArgs } from "./parse.ts"
import {
  IMPACT_TOKEN_CEILING,
  ORIENT_TOKEN_CEILING,
  TRAVERSE_TOKEN_CEILING,
  clampTokenBudget,
  renderBudgetedText,
  serializeBudgetedJson,
  type CliCommandOutcome,
} from "./render.ts"

function safeParseArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : []
  } catch {
    // intentional: malformed JSON array falls back to empty array on query render
    return []
  }
}

function ensureRepoBootstrappedIfCold(
  canonicalRoot: string,
  projectId: string,
  homeDir: string,
): boolean {
  const dbPath = path.join(homeDir, "control-plane.sqlite")
  const roDb = openReadOnlyControlPlane(dbPath)
  try {
    if (roDb) {
      const existing = roDb.query("SELECT project_id FROM project WHERE project_id = ?").get(projectId) as {
        project_id?: string
      } | null
      if (existing?.project_id) {
        return false
      }
    }
  } finally {
    closeReadOnlyControlPlane(roDb)
  }

  // Cold valid Git repo: transparently run deterministic Stage A (0 in-repo files)
  const db = openControlPlaneStore({ dbPath, homeDir })
  try {
    const scan = runStageADeterministicScan({
      repoRoot: canonicalRoot,
      db,
      computeAsyncPatchIds: false,
    })
    refreshProjectViews(db, homeDir, scan.project.project_id, canonicalRoot, false)
    return true
  } finally {
    checkpointAndClose(db)
  }
}

export async function runOrientCommand(args: ParsedCliArgs, homeDirInput?: string): Promise<CliCommandOutcome> {
  const homeDir = resolveHivemindHome(args.hivemindHome ?? homeDirInput)
  const identity = inspectRepositoryGitIdentity(args.repo)
  const maxTokens = clampTokenBudget(args.maxTokens, ORIENT_TOKEN_CEILING)

  const liveDaemon = await discoverDaemon({ homeDir })
  if (liveDaemon) {
    const res = await callMcpTool<{
      ok: boolean
      bootstrapped?: boolean
      project_id: string
      repo?: string
      branch?: string
      head_sha?: string | null
      receipt?: string
      sibling_overlap_alert?: string
      active_work_units?: Array<{ id: string; status: string; title: string }>
      recent_commits?: Array<{ sha: string; sector: string; harness: string; summary: string }>
      recent_runs?: Array<{ run_id: string; harness: string; status: string; verdict: string }>
      active_patterns?: Array<{ id: string; category: string; fix_rule: string }>
      active_decisions?: Array<{ id: string; summary: string }>
      counts?: { modules: number; docs: number; deltas: number }
    }>(
      "hivemind_orient",
      {
        repo: identity.canonicalRoot,
        ...(args.runId ? { run_id: args.runId } : {}),
        ...(args.paths.length > 0 ? { paths: args.paths } : {}),
        max_tokens: maxTokens,
      },
      { homeDir },
    )
    if (args.json) {
      return { exitCode: 0, stdout: `${JSON.stringify(res)}\n`, stderr: "" }
    }
    const lines = [
      `Orient: ${res.repo ?? identity.name} (${res.project_id ?? identity.projectId}) | branch=${res.branch ?? identity.defaultBranch} | HEAD=${res.head_sha ?? "unborn"} | bootstrapped=${Boolean(res.bootstrapped)}`,
      `Verification: ${res.receipt ?? "No receipt"} | Modules: ${res.counts?.modules ?? 0} | Docs: ${res.counts?.docs ?? 0} | Deltas: ${res.counts?.deltas ?? 0}`,
      ...(res.sibling_overlap_alert ? [`Alert: ${res.sibling_overlap_alert}`] : []),
      ...(res.active_work_units ?? []).map((wu) => `WU [${wu.status}] ${wu.id}: ${wu.title}`),
      ...(res.recent_commits ?? []).map((c) => `Commit ${c.sha} [${c.sector}/${c.harness}]: ${c.summary}`),
      ...(res.recent_runs ?? []).map((r) => `Run ${r.run_id} (${r.harness}/${r.status}): ${r.verdict}`),
      ...(res.active_patterns ?? []).map((p) => `Pitfall ${p.id} (${p.category}): ${p.fix_rule}`),
      ...(res.active_decisions ?? []).map((d) => `Decision ${d.id}: ${d.summary}`),
    ]
    const rendered = renderBudgetedText(lines, maxTokens)
    return { exitCode: 0, stdout: rendered.text, stderr: "" }
  }

  const bootstrapped = ensureRepoBootstrappedIfCold(identity.canonicalRoot, identity.projectId, homeDir)

  const dbPath = path.join(homeDir, "control-plane.sqlite")
  const roDb = openReadOnlyControlPlane(dbPath)
  let data: ReturnType<typeof queryOrientData>
  let stalenessMap = new Map<string, ReturnType<typeof evaluateProjectRunsStaleness> extends Map<string, infer V> ? V : never>()
  let liveHead = identity.headSha
  let deduplicatedRuns: ReturnType<typeof queryOrientData>["recentRuns"] = []
  let activeWorkstreamsSummary: Array<{
    id: string
    slug: string
    stage: string
    assignment_state: string
    jump_path: string
  }> = []
  let deliverablesSummary: Array<{ id: string; title: string; path: string | null }> = []
  let rejectedClaimsSummary: string[] = []
  try {
    data = queryOrientData(roDb, {
      projectId: identity.projectId,
      canonicalRoot: identity.canonicalRoot,
      runId: args.runId,
      paths: args.paths,
    })
    const linkedForeignIds = new Set(data.foreignRunLinks.map((fl) => fl.foreign_run_id))
    deduplicatedRuns = data.recentRuns.filter((r) => !linkedForeignIds.has(r.run_id))
    if (roDb) {
      stalenessMap = evaluateProjectRunsStaleness(roDb, {
        projectId: identity.projectId,
        currentHeadSha: liveHead,
        runs: deduplicatedRuns.slice(0, 5),
        epochs: data.recentEpochs,
        deltas: data.deltas,
      })
      try {
        const wsRows = roDb
          .query("SELECT workstream_id, slug, current_stage, assignment_state FROM workstream WHERE project_id = ? AND status NOT IN ('done', 'superseded') ORDER BY last_active_at DESC LIMIT 4")
          .all(identity.projectId) as Array<{ workstream_id: string; slug: string; current_stage: string; assignment_state: string }>
        activeWorkstreamsSummary = wsRows.map((w) => ({
          id: w.workstream_id,
          slug: w.slug,
          stage: w.current_stage,
          assignment_state: w.assignment_state,
          jump_path: `workstreams/${w.slug}.md`,
        }))
        const dispRows = roDb
          .query("SELECT dispatch_id, task_title, deliverable_card_path FROM task_dispatch WHERE project_id = ? ORDER BY started_at DESC LIMIT 4")
          .all(identity.projectId) as Array<{ dispatch_id: string; task_title: string; deliverable_card_path: string | null }>
        deliverablesSummary = dispRows.map((d) => ({
          id: d.dispatch_id,
          title: sanitizeHumanText(d.task_title).slice(0, 60),
          path: d.deliverable_card_path,
        }))
        const turnRows = roDb
          .query("SELECT rejected_claims_json FROM turn_anchor WHERE project_id = ? AND rejected_claims_json != '[]' ORDER BY started_at DESC LIMIT 4")
          .all(identity.projectId) as Array<{ rejected_claims_json: string }>
        rejectedClaimsSummary = turnRows.flatMap((t) => safeParseArray(t.rejected_claims_json)).slice(0, 4)
      } catch {
        // intentional: legacy or cold stores without Layer 2 rows skip workstream/deliverable summaries
      }
    }
  } finally {
    closeReadOnlyControlPlane(roDb)
  }

  const activeRuns = deduplicatedRuns.filter(
    (r) => r.status === "running" || r.status === "waiting_human" || r.status === "compacting",
  )
  const distinctHarnesses = [...new Set(activeRuns.map((r) => r.harness))]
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
  const recentRuns = deduplicatedRuns.slice(0, 5).map((r) => {
    const staleness = stalenessMap.get(r.run_id)
    const verdict = staleness?.verdict ?? "VALID"
    return {
      run_id: r.run_id,
      harness: r.harness,
      status: r.status,
      verdict,
      freshness: formatFreshnessPillHuman(verdict),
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
  const latestReceipt = data.recentReceipts[0] ?? null
  let effectiveReceipt = latestReceipt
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
  const worktreeSummary = data.worktrees.slice(0, 3).map((wt) => ({
    branch: wt.branch,
    material_dirty: wt.material_dirty_count,
    noise_dirty: wt.noise_dirty_count,
  }))

  const payload: Record<string, unknown> = {
    ok: true,
    bootstrapped,
    project_id: identity.projectId,
    repo: identity.name,
    branch: identity.defaultBranch,
    head_sha: liveHead ? liveHead.slice(0, 12) : null,
    receipt: formatReceiptBadgeHuman(effectiveReceipt),
    ...(siblingOverlapAlert ? { sibling_overlap_alert: siblingOverlapAlert } : {}),
    worktrees: worktreeSummary,
    active_work_units: activeWorkUnits,
    ...(activeWorkstreamsSummary.length > 0 ? { active_workstreams: activeWorkstreamsSummary } : {}),
    ...(deliverablesSummary.length > 0 ? { deliverables: deliverablesSummary } : {}),
    ...(rejectedClaimsSummary.length > 0 ? { rejected_claims: rejectedClaimsSummary } : {}),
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

  if (args.json) {
    const { json } = serializeBudgetedJson(payload, maxTokens, [
      () => (rejectedClaimsSummary.length > 0 ? (rejectedClaimsSummary.pop(), true) : false),
      () => (deliverablesSummary.length > 0 ? (deliverablesSummary.pop(), true) : false),
      () => (activeWorkstreamsSummary.length > 1 ? (activeWorkstreamsSummary.pop(), true) : false),
      () => (activeDecisions.length > 0 ? (activeDecisions.pop(), true) : false),
      () => (activePatterns.length > 0 ? (activePatterns.pop(), true) : false),
      () => (recentRuns.length > 1 ? (recentRuns.pop(), true) : false),
      () => (recentCommits.length > 1 ? (recentCommits.pop(), true) : false),
      () => (activeWorkUnits.length > 1 ? (activeWorkUnits.pop(), true) : false),
      () => (worktreeSummary.length > 1 ? (worktreeSummary.pop(), true) : false),
      () => (recentCommits.length > 0 ? (recentCommits.pop(), true) : false),
      () => (recentRuns.length > 0 ? (recentRuns.pop(), true) : false),
      () => (activeWorkUnits.length > 0 ? (activeWorkUnits.pop(), true) : false),
    ])
    return { exitCode: 0, stdout: json, stderr: "" }
  }

  const lines = [
    `Orient: ${identity.name} (${identity.projectId}) | branch=${identity.defaultBranch} | HEAD=${liveHead?.slice(0, 12) ?? "unborn"} | bootstrapped=${bootstrapped}`,
    `Verification: ${formatReceiptBadgeHuman(effectiveReceipt)} | Modules: ${data.modules.length} | Docs: ${data.docs.length} | Deltas: ${data.deltas.length}`,
    ...(siblingOverlapAlert ? [`Alert: ${siblingOverlapAlert}`] : []),
    ...activeWorkUnits.map((wu) => `WU [${wu.status}] ${wu.id}: ${wu.title}`),
    ...activeWorkstreamsSummary.map((ws) => `WS [${ws.stage}/${ws.assignment_state}] ${ws.id} -> ${ws.jump_path}`),
    ...deliverablesSummary.map((d) => `Deliverable ${d.id}: ${d.title}${d.path ? ` -> ${d.path}` : ""}`),
    ...rejectedClaimsSummary.map((rej) => `Rejected: ${rej}`),
    ...recentCommits.map((c) => `Commit ${c.sha} [${c.sector}/${c.harness}]: ${c.summary}`),
    ...recentRuns.map((r) => `Run ${r.run_id} (${r.harness}/${r.status}): ${r.verdict}`),
    ...activePatterns.map((p) => `Pitfall ${p.id} (${p.category}): ${p.fix_rule}`),
    ...activeDecisions.map((d) => `Decision ${d.id}: ${d.summary}`),
  ]
  const rendered = renderBudgetedText(lines, maxTokens)
  return { exitCode: 0, stdout: rendered.text, stderr: "" }
}

export async function runTraverseCommand(args: ParsedCliArgs, homeDirInput?: string): Promise<CliCommandOutcome> {
  const homeDir = resolveHivemindHome(args.hivemindHome ?? homeDirInput)
  const identity = inspectRepositoryGitIdentity(args.repo)
  const maxTokens = clampTokenBudget(args.maxTokens, TRAVERSE_TOKEN_CEILING)
  const queryText = args.query ?? (args.positionals.length > 0 ? args.positionals.join(" ") : undefined)

  const liveDaemon = await discoverDaemon({ homeDir })
  if (liveDaemon) {
    const res = await callMcpTool<{
      ok: boolean
      exists?: boolean
      project_id: string
      depth: number
      nodes?: Array<{ id: string; kind: string; title: string; summary: string; paths: string[] }>
      edges?: Array<{ src: string; dst: string; kind: string }>
      fts_hits?: Array<{ id: string; kind: string; title: string }>
    }>(
      "hivemind_traverse",
      {
        repo: identity.canonicalRoot,
        ...(args.nodeId ? { node_id: args.nodeId } : {}),
        ...(queryText ? { query: queryText } : {}),
        depth: args.depth,
        ...(args.kinds.length > 0 ? { kinds: args.kinds } : {}),
        max_tokens: maxTokens,
      },
      { homeDir },
    )
    if (args.json) {
      return { exitCode: 0, stdout: `${JSON.stringify(res)}\n`, stderr: "" }
    }
    const nodes = res.nodes ?? []
    const edges = res.edges ?? []
    const ftsHits = res.fts_hits ?? []
    const lines = [
      `Traverse (${res.project_id ?? identity.projectId}, depth=${res.depth ?? args.depth}): nodes=${nodes.length}, edges=${edges.length}, fts_hits=${ftsHits.length}`,
      ...nodes.map((n) => `- [${n.kind}] ${n.id}: ${n.title} — ${n.summary}${n.paths.length ? ` (${n.paths.join(", ")})` : ""}`),
      ...edges.map((e) => `  edge: ${e.src} -[${e.kind}]-> ${e.dst}`),
      ...ftsHits.map((h) => `  fts: [${h.kind}] ${h.id}: ${h.title}`),
    ]
    const rendered = renderBudgetedText(lines, maxTokens)
    return { exitCode: 0, stdout: rendered.text, stderr: "" }
  }

  const dbPath = path.join(homeDir, "control-plane.sqlite")
  const result = queryGraphInspect(dbPath, {
    projectId: identity.projectId,
    nodeId: args.nodeId,
    query: queryText,
    depth: args.depth,
    kinds: args.kinds.length > 0 ? args.kinds : undefined,
    limit: 25,
  })

  const nodes = result.nodes.map((n) => ({
    id: n.id,
    kind: n.kind,
    title: sanitizeHumanText(n.title).slice(0, 80),
    summary: sanitizeHumanText(n.summary).slice(0, 100),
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

  const payload: Record<string, unknown> = {
    ok: true,
    exists: result.exists,
    project_id: identity.projectId,
    depth: args.depth,
    nodes,
    edges,
    fts_hits: ftsHits,
  }

  if (args.json) {
    const { json } = serializeBudgetedJson(payload, maxTokens, [
      () => (edges.length > 4 ? (edges.pop(), true) : false),
      () => (ftsHits.length > 3 ? (ftsHits.pop(), true) : false),
      () => (nodes.length > 3 ? (nodes.pop(), true) : false),
      () => (edges.length > 0 ? (edges.pop(), true) : false),
      () => (ftsHits.length > 1 ? (ftsHits.pop(), true) : false),
      () => (nodes.length > 1 ? (nodes.pop(), true) : false),
    ])
    return { exitCode: 0, stdout: json, stderr: "" }
  }

  const lines = [
    `Traverse (${identity.projectId}, depth=${args.depth}): nodes=${nodes.length}, edges=${edges.length}, fts_hits=${ftsHits.length}`,
    ...nodes.map((n) => `- [${n.kind}] ${n.id}: ${n.title} — ${n.summary}${n.paths.length ? ` (${n.paths.join(", ")})` : ""}`),
    ...edges.map((e) => `  edge: ${e.src} -[${e.kind}]-> ${e.dst}`),
    ...ftsHits.map((h) => `  fts: [${h.kind}] ${h.id}: ${h.title}`),
  ]
  const rendered = renderBudgetedText(lines, maxTokens)
  return { exitCode: 0, stdout: rendered.text, stderr: "" }
}

function collectEngineAImpactDetails(
  dbPath: string,
  projectId: string,
  targetPaths: readonly string[],
  affectedModuleIds: ReadonlySet<string>,
  affectedRootPaths: readonly string[],
) {
  const roDb = openReadOnlyControlPlane(dbPath)
  if (!roDb) {
    return {
      contractsByModuleId: new Map<string, { contracts: string[]; entrypoints: string[]; testTargets: string[] }>(),
      constraints: [] as Array<{ rel_path: string; family: string; verdict: string; summary: string }>,
      crossModuleCallers: [] as Array<{ from_module: string; to_module: string; edge_kind: string }>,
      contradictionWarnings: [] as Array<{ rel_path: string; verdict: string; summary: string }>,
    }
  }
  try {
    const modules = queryModuleHierarchy(roDb, projectId)
    const moduleById = new Map(modules.map((m) => [m.module_id, m]))
    const fileEntries = queryWorktreeFileEntries(roDb, { projectId, limit: 400 })
    const relevantEntries = fileEntries.filter(
      (e) =>
        (e.module_id && affectedModuleIds.has(e.module_id)) ||
        targetPaths.includes(e.rel_path),
    )
    const blobCache =
      relevantEntries.length > 0
        ? queryBlobParseCacheBatch(
            roDb,
            relevantEntries.map((e) => ({ blob_sha: e.blob_sha, extractor_version: e.extractor_version })),
          )
        : new Map()

    const tokensByMod = new Map<string, Set<string>>()
    const testTargetsByMod = new Map<string, Set<string>>()
    for (const entry of relevantEntries) {
      if (!entry.module_id) continue
      const parsed = blobCache.get(`${entry.blob_sha}:${entry.extractor_version}`)
      if (!parsed) continue
      const cSet = tokensByMod.get(entry.module_id) ?? new Set<string>()
      for (const tok of safeParseArray(parsed.contract_tokens_json).slice(0, 6)) cSet.add(tok)
      for (const exp of safeParseArray(parsed.exports_json).slice(0, 4)) cSet.add(exp)
      tokensByMod.set(entry.module_id, cSet)

      const tSet = testTargetsByMod.get(entry.module_id) ?? new Set<string>()
      for (const tt of safeParseArray(parsed.test_targets_json).slice(0, 4)) tSet.add(tt)
      testTargetsByMod.set(entry.module_id, tSet)
    }

    const contractsByModuleId = new Map<string, { contracts: string[]; entrypoints: string[]; testTargets: string[] }>()
    for (const m of modules) {
      const entrypoints = safeParseArray(m.entrypoints_json).slice(0, 4)
      const contracts = [...(tokensByMod.get(m.module_id) ?? new Set<string>())].slice(0, 6)
      const testTargets = [...(testTargetsByMod.get(m.module_id) ?? new Set<string>())].slice(0, 4)
      contractsByModuleId.set(m.module_id, { contracts, entrypoints, testTargets })
    }

    const artifacts = queryLivingArtifacts(roDb, { projectId })
    const isScopedOrRootDoc = (relPath: string, owningModuleId: string | null): boolean => {
      if (owningModuleId && affectedModuleIds.has(owningModuleId)) return true
      const dir = path.posix.dirname(relPath.replaceAll("\\", "/"))
      if (dir === "." || dir === "docs/agents") return true
      return (
        targetPaths.some((tp) => tp.startsWith(`${dir}/`)) ||
        affectedRootPaths.some((rp) => rp !== "." && (rp.startsWith(dir) || dir.startsWith(rp)))
      )
    }

    const constraints = artifacts
      .filter(
        (a) =>
          (a.artifact_family === "constitution" || a.artifact_family === "domain_vocabulary") &&
          a.lifecycle_status !== "archived" &&
          isScopedOrRootDoc(a.rel_path, a.owning_module_id),
      )
      .slice(0, 6)
      .map((a) => ({
        rel_path: a.rel_path,
        family: a.artifact_family,
        verdict: a.fact_verdict,
        summary: sanitizeHumanText(a.title || a.rel_path).slice(0, 90),
      }))

    const contradictionWarnings = artifacts
      .filter((a) => a.fact_verdict === "CONTRADICTS_CODE")
      .sort((a, b) => {
        const aOwned = a.owning_module_id && affectedModuleIds.has(a.owning_module_id) ? 1 : 0
        const bOwned = b.owning_module_id && affectedModuleIds.has(b.owning_module_id) ? 1 : 0
        return bOwned - aOwned
      })
      .slice(0, 5)
      .map((a) => ({
        rel_path: a.rel_path,
        verdict: a.fact_verdict,
        summary: sanitizeHumanText(a.title || a.artifact_subtype).slice(0, 80),
      }))

    const edges = queryEcosystemEdges(roDb, { projectId })
    const seenEdges = new Set<string>()
    const crossModuleCallers: Array<{ from_module: string; to_module: string; edge_kind: string }> = []
    for (const e of edges) {
      if (e.edge_kind !== "imports" && e.edge_kind !== "contract_ref") continue
      if (!affectedModuleIds.has(e.src_id) && !affectedModuleIds.has(e.dst_id)) continue
      const fromMod = moduleById.get(e.src_id)?.root_path ?? e.src_id
      const toMod = moduleById.get(e.dst_id)?.root_path ?? e.dst_id
      const key = `${fromMod}->${toMod}:${e.edge_kind}`
      if (seenEdges.has(key)) continue
      seenEdges.add(key)
      crossModuleCallers.push({ from_module: fromMod, to_module: toMod, edge_kind: e.edge_kind })
      if (crossModuleCallers.length >= 8) break
    }

    return { contractsByModuleId, constraints, crossModuleCallers, contradictionWarnings }
  } finally {
    closeReadOnlyControlPlane(roDb)
  }
}

export async function runImpactCommand(args: ParsedCliArgs, homeDirInput?: string): Promise<CliCommandOutcome> {
  const homeDir = resolveHivemindHome(args.hivemindHome ?? homeDirInput)
  const targetPaths = args.paths.length > 0 ? args.paths : args.positionals
  if (targetPaths.length === 0) {
    throw new ValidationError("impact requires at least one path via --paths <p1,p2>", "--paths")
  }
  const identity = inspectRepositoryGitIdentity(args.repo)
  const maxTokens = clampTokenBudget(args.maxTokens, IMPACT_TOKEN_CEILING)
  const dbPath = path.join(homeDir, "control-plane.sqlite")

  const liveDaemon = await discoverDaemon({ homeDir })
  if (liveDaemon) {
    const res = await callMcpTool<{
      ok: boolean
      exists?: boolean
      project_id: string
      target_paths?: string[]
      cochange_neighbors?: Array<{ source: string; neighbor: string; co_commits: number; probability: number }>
      affected_modules?: Array<{ module_id?: string; name: string; root_path: string; test_commands: string[] }>
      receipts?: Array<{ receipt_id: string; command: string; outcome: string; is_stale: number }>
      matching_patterns?: Array<{ pattern_id: string; category: string; fix_rule: string }>
      linked_docs?: Array<{ rel_path: string; kind: string; freshness: string }>
    }>(
      "hivemind_impact",
      {
        repo: identity.canonicalRoot,
        paths: targetPaths,
        max_tokens: maxTokens,
      },
      { homeDir },
    )
    const daemonModules = res.affected_modules ?? []
    const daemonModIds = new Set(daemonModules.map((m) => m.module_id).filter((id): id is string => Boolean(id)))
    const engineA = collectEngineAImpactDetails(
      dbPath,
      identity.projectId,
      res.target_paths ?? targetPaths,
      daemonModIds,
      daemonModules.map((m) => m.root_path),
    )
    const enrichedModules = daemonModules.map((m) => {
      const extra = m.module_id ? engineA.contractsByModuleId.get(m.module_id) : undefined
      return extra && extra.contracts.length > 0 ? { ...m, contracts: extra.contracts } : m
    })
    const filteredCochange = (res.cochange_neighbors ?? []).filter((c) => c.co_commits >= 2)
    const enrichedRes: Record<string, unknown> = {
      ...res,
      affected_modules: enrichedModules,
      cochange_neighbors: filteredCochange,
      ...(engineA.constraints.length > 0 ? { constraints: engineA.constraints } : {}),
      ...(engineA.crossModuleCallers.length > 0 ? { cross_module_callers: engineA.crossModuleCallers } : {}),
      ...(engineA.contradictionWarnings.length > 0 ? { contradiction_warnings: engineA.contradictionWarnings } : {}),
    }
    if (args.json) {
      const { json } = serializeBudgetedJson(enrichedRes, maxTokens, [
        () => (engineA.constraints.length > 1 ? (engineA.constraints.pop(), true) : false),
        () => (engineA.crossModuleCallers.length > 2 ? (engineA.crossModuleCallers.pop(), true) : false),
        () => (filteredCochange.length > 2 ? (filteredCochange.pop(), true) : false),
        () => (engineA.contradictionWarnings.length > 1 ? (engineA.contradictionWarnings.pop(), true) : false),
      ])
      return { exitCode: 0, stdout: json, stderr: "" }
    }
    const lines = [
      `Impact (${res.project_id ?? identity.projectId}): targets=${(res.target_paths ?? targetPaths).join(", ")}`,
      ...enrichedModules.map((m) => `Module ${m.name} (${m.root_path}) tests=${m.test_commands.join("; ") || "none"}${"contracts" in m && Array.isArray(m.contracts) && m.contracts.length ? ` contracts=${m.contracts.join(", ")}` : ""}`),
      ...engineA.constraints.map((c) => `Constraint ${c.rel_path} [${c.verdict}]: ${c.summary}`),
      ...engineA.crossModuleCallers.map((e) => `Caller [${e.edge_kind}]: ${e.from_module} -> ${e.to_module}`),
      ...filteredCochange.map((c) => `Co-change: ${c.source} <-> ${c.neighbor} (${c.co_commits} commits, p=${c.probability})`),
      ...(res.receipts ?? []).map((r) => `Receipt ${r.receipt_id}: ${r.command} [${r.is_stale === 1 ? "Outdated" : r.outcome}]`),
      ...(res.matching_patterns ?? []).map((p) => `Pattern ${p.pattern_id} (${p.category}): ${p.fix_rule}`),
      ...engineA.contradictionWarnings.map((w) => `WARN ${w.verdict}: ${w.rel_path} (${w.summary})`),
      ...(res.linked_docs ?? []).map((d) => `Doc ${d.rel_path} [${d.kind}/${d.freshness}]`),
    ]
    const rendered = renderBudgetedText(lines, maxTokens)
    return { exitCode: 0, stdout: rendered.text, stderr: "" }
  }

  const impact = queryImpactData(dbPath, {
    projectId: identity.projectId,
    canonicalRoot: identity.canonicalRoot,
    paths: targetPaths,
  })
  const affectedModIds = new Set(impact.affectedModules.map((m) => m.module_id))
  const engineA = collectEngineAImpactDetails(
    dbPath,
    identity.projectId,
    impact.targetPaths,
    affectedModIds,
    impact.affectedModules.map((m) => m.root_path),
  )

  const cochangeNeighbors = impact.cochangeNeighbors
    .filter((c) => c.coCommits >= 2)
    .slice(0, 10)
    .map((c) => ({
      source: c.sourcePath,
      neighbor: c.neighborPath,
      co_commits: c.coCommits,
      probability: Math.round(c.probability * 1000) / 1000,
    }))
  const affectedModules = impact.affectedModules.slice(0, 8).map((m) => {
    const extra = engineA.contractsByModuleId.get(m.module_id)
    return {
      module_id: m.module_id,
      name: m.name,
      root_path: m.root_path,
      test_commands: safeParseArray(m.test_commands_json),
      ...(extra && extra.contracts.length > 0 ? { contracts: extra.contracts } : {}),
    }
  })
  const slicedReceipts = impact.receipts.slice(0, 6)
  let liveHead = identity.headSha
  let liveDirtyDigest: string | null = null
  const needsLiveDigestCheck = slicedReceipts.some(
    (r) =>
      r.is_stale === 0 &&
      r.exit_code === 0 &&
      r.outcome === "pass" &&
      (!liveHead || r.git_head_sha === liveHead),
  )
  if (needsLiveDigestCheck && existsSync(identity.canonicalRoot)) {
    try {
      const liveDigest = await computeDirtyTreeDigest(identity.canonicalRoot, { includeUntracked: true })
      if (liveDigest.headSha) liveHead = liveDigest.headSha
      liveDirtyDigest = liveDigest.dirtyTreeDigest
    } catch {
      // intentional: unreadable repo checkout falls back to stored receipt state
    }
  }
  const receipts = slicedReceipts.map((r) => {
    let effectiveStale: 0 | 1 = r.is_stale
    if (effectiveStale === 0 && r.exit_code === 0 && r.outcome === "pass") {
      if (
        (liveHead && r.git_head_sha !== liveHead) ||
        (liveDirtyDigest !== null && r.dirty_tree_digest !== liveDirtyDigest)
      ) {
        effectiveStale = 1
      }
    }
    return {
      receipt_id: r.receipt_id,
      command: r.command,
      outcome: r.outcome,
      is_stale: effectiveStale,
    }
  })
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

  const payload: Record<string, unknown> = {
    ok: true,
    exists: impact.exists,
    project_id: identity.projectId,
    target_paths: impact.targetPaths,
    cochange_neighbors: cochangeNeighbors,
    affected_modules: affectedModules,
    receipts,
    matching_patterns: matchingPatterns,
    linked_docs: linkedDocs,
    ...(engineA.constraints.length > 0 ? { constraints: engineA.constraints } : {}),
    ...(engineA.crossModuleCallers.length > 0 ? { cross_module_callers: engineA.crossModuleCallers } : {}),
    ...(engineA.contradictionWarnings.length > 0 ? { contradiction_warnings: engineA.contradictionWarnings } : {}),
  }

  if (args.json) {
    const { json } = serializeBudgetedJson(payload, maxTokens, [
      () => (linkedDocs.length > 1 ? (linkedDocs.pop(), true) : false),
      () => (engineA.crossModuleCallers.length > 2 ? (engineA.crossModuleCallers.pop(), true) : false),
      () => (engineA.constraints.length > 2 ? (engineA.constraints.pop(), true) : false),
      () => (cochangeNeighbors.length > 3 ? (cochangeNeighbors.pop(), true) : false),
      () => (engineA.contradictionWarnings.length > 1 ? (engineA.contradictionWarnings.pop(), true) : false),
      () => (matchingPatterns.length > 2 ? (matchingPatterns.pop(), true) : false),
      () => (receipts.length > 2 ? (receipts.pop(), true) : false),
      () => (affectedModules.length > 2 ? (affectedModules.pop(), true) : false),
      () => (linkedDocs.length > 0 ? (linkedDocs.pop(), true) : false),
      () => (cochangeNeighbors.length > 0 ? (cochangeNeighbors.pop(), true) : false),
    ])
    return { exitCode: 0, stdout: json, stderr: "" }
  }

  const lines = [
    `Impact (${identity.projectId}): targets=${impact.targetPaths.join(", ")}`,
    ...affectedModules.map((m) => `Module ${m.name} (${m.root_path}) tests=${m.test_commands.join("; ") || "none"}${"contracts" in m && Array.isArray(m.contracts) && m.contracts.length ? ` contracts=${m.contracts.join(", ")}` : ""}`),
    ...engineA.constraints.map((c) => `Constraint ${c.rel_path} [${c.verdict}]: ${c.summary}`),
    ...engineA.crossModuleCallers.map((e) => `Caller [${e.edge_kind}]: ${e.from_module} -> ${e.to_module}`),
    ...cochangeNeighbors.map((c) => `Co-change: ${c.source} <-> ${c.neighbor} (${c.co_commits} commits, p=${c.probability})`),
    ...receipts.map((r) => `Receipt ${r.receipt_id}: ${r.command} [${r.is_stale === 1 ? "Outdated" : r.outcome}]`),
    ...matchingPatterns.map((p) => `Pattern ${p.pattern_id} (${p.category}): ${p.fix_rule}`),
    ...engineA.contradictionWarnings.map((w) => `WARN ${w.verdict}: ${w.rel_path} (${w.summary})`),
    ...linkedDocs.map((d) => `Doc ${d.rel_path} [${d.kind}/${d.freshness}]`),
  ]
  const rendered = renderBudgetedText(lines, maxTokens)
  return { exitCode: 0, stdout: rendered.text, stderr: "" }
}

export async function runWorkstreamCommand(args: ParsedCliArgs, homeDirInput?: string): Promise<CliCommandOutcome> {
  const homeDir = resolveHivemindHome(args.hivemindHome ?? homeDirInput)
  const subcommand = args.positionals[0]?.trim().toLowerCase() ?? ""
  if (subcommand !== "reassign") {
    throw new ValidationError(
      `Unsupported workstream subcommand "${subcommand || "(none)"}". Expected: hivemind workstream reassign --run <id> --workstream <id>`,
      "workstream",
    )
  }
  const runId = args.runId?.trim() ?? ""
  const workstreamId = (args.workstreamId ?? args.workUnitId)?.trim() ?? ""
  if (!runId || !workstreamId) {
    throw new ValidationError("workstream reassign requires --run <id> and --workstream <id>", "workstream")
  }
  const identity = inspectRepositoryGitIdentity(args.repo)
  const liveDaemon = await discoverDaemon({ homeDir })
  if (liveDaemon) {
    const res = await fetchDaemonApi<{
      ok: boolean
      project_id: string
      run_id: string
      workstream_id: string
      canonical_namespace: string
      assignment_state: string
      updated_loops: number
      updated_commits: number
      updated_receipts: number
    }>("/api/workstreams/reassign", {
      homeDir,
      method: "POST",
      body: {
        repo: identity.canonicalRoot,
        project_id: identity.projectId,
        run_id: runId,
        workstream_id: workstreamId,
      },
    })
    if (args.json) return { exitCode: 0, stdout: `${JSON.stringify(res)}\n`, stderr: "" }
    return {
      exitCode: 0,
      stdout: `Reassigned ${res.run_id} -> ${res.workstream_id} (${res.canonical_namespace}) [loops=${res.updated_loops}, commits=${res.updated_commits}]\n`,
      stderr: "",
    }
  }

  const db = openControlPlaneStore({ homeDir })
  try {
    const runRow = db
      .query("SELECT run_id, root_run_id FROM execution_run WHERE run_id = ? AND project_id = ?")
      .get(runId, identity.projectId) as { run_id: string; root_run_id: string | null } | null
    if (!runRow) throw new ValidationError(`Unknown run_id "${runId}" for project ${identity.projectId}`, "run_id")

    const wsRow = db
      .query("SELECT workstream_id, slug, current_stage FROM workstream WHERE workstream_id = ? AND project_id = ?")
      .get(workstreamId, identity.projectId) as { workstream_id: string; slug: string; current_stage: string } | null
    if (!wsRow) {
      throw new ValidationError(`Unknown workstream_id "${workstreamId}" for project ${identity.projectId}`, "workstream_id")
    }

    const now = Date.now()
    const projSlug = identity.name.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "project"
    const canonicalNs = `${projSlug}/${wsRow.slug}/${wsRow.current_stage}#01`
    let updatedLoops = 0
    let updatedCommits = 0
    let updatedReceipts = 0

    runImmediate(db, () => {
      db.query(
        "UPDATE execution_run SET workstream_id = ?, assignment_state = 'confirmed', candidate_workstream_ids_json = ?, canonical_namespace = ? WHERE run_id = ?",
      ).run(wsRow.workstream_id, JSON.stringify([wsRow.workstream_id]), canonicalNs, runRow.run_id)
      db.query(
        "UPDATE execution_run SET workstream_id = ?, assignment_state = 'confirmed', candidate_workstream_ids_json = ? WHERE root_run_id = ? AND project_id = ?",
      ).run(wsRow.workstream_id, JSON.stringify([wsRow.workstream_id]), runRow.root_run_id || runRow.run_id, identity.projectId)
      updatedLoops = Number(
        db
          .query("UPDATE workflow_loop SET workstream_id = ?, updated_at = ? WHERE primary_run_id = ? AND project_id = ?")
          .run(wsRow.workstream_id, now, runRow.run_id, identity.projectId).changes ?? 0,
      )
      updatedCommits = Number(
        db
          .query("UPDATE commit_batch SET workstream_id = ? WHERE attributed_run_id = ? AND project_id = ?")
          .run(wsRow.workstream_id, runRow.run_id, identity.projectId).changes ?? 0,
      )
      updatedReceipts = Number(
        db
          .query("UPDATE verification_receipt SET workstream_id = ? WHERE run_id = ? AND project_id = ?")
          .run(wsRow.workstream_id, runRow.run_id, identity.projectId).changes ?? 0,
      )
      db.query("UPDATE workstream SET last_active_at = ?, updated_at = ? WHERE workstream_id = ?").run(
        now,
        now,
        wsRow.workstream_id,
      )
      propagateEcosystemStaleness(db, {
        projectId: identity.projectId,
        currentHeadSha: identity.headSha,
        respectRejectPivots: true,
        persist: true,
      })
    })
    refreshProjectViews(db, homeDir, identity.projectId, identity.canonicalRoot, args.portable)

    const out = {
      ok: true,
      project_id: identity.projectId,
      run_id: runRow.run_id,
      workstream_id: wsRow.workstream_id,
      canonical_namespace: canonicalNs,
      assignment_state: "confirmed",
      updated_loops: updatedLoops,
      updated_commits: updatedCommits,
      updated_receipts: updatedReceipts,
    }
    if (args.json) return { exitCode: 0, stdout: `${JSON.stringify(out)}\n`, stderr: "" }
    return {
      exitCode: 0,
      stdout: `Reassigned ${out.run_id} -> ${out.workstream_id} (${out.canonical_namespace}) [loops=${updatedLoops}, commits=${updatedCommits}]\n`,
      stderr: "",
    }
  } finally {
    checkpointAndClose(db)
  }
}
