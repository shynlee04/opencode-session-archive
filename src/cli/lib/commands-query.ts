import path from "node:path"
import {
  ValidationError,
  evaluateStalenessVerdict,
  formatFreshnessPillHuman,
  formatReceiptBadgeHuman,
  sanitizeHumanText,
} from "../../core/index.ts"
import { inspectRepositoryGitIdentity, runStageADeterministicScan } from "../../git-intel/index.ts"
import {
  checkpointAndClose,
  openControlPlaneStore,
  resolveHivemindHome,
} from "../../store/index.ts"
import {
  closeReadOnlyControlPlane,
  openReadOnlyControlPlane,
  queryGraphInspect,
  queryImpactData,
  queryOrientData,
} from "../../store/readonly.ts"
import { refreshProjectViews, type CliCommandOutcome } from "./commands-init.ts"
import type { ParsedCliArgs } from "./parse.ts"
import {
  IMPACT_TOKEN_CEILING,
  ORIENT_TOKEN_CEILING,
  TRAVERSE_TOKEN_CEILING,
  clampTokenBudget,
  renderBudgetedText,
  serializeBudgetedJson,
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

export function runOrientCommand(args: ParsedCliArgs, homeDirInput?: string): CliCommandOutcome {
  const homeDir = resolveHivemindHome(args.hivemindHome ?? homeDirInput)
  const identity = inspectRepositoryGitIdentity(args.repo)
  const bootstrapped = ensureRepoBootstrappedIfCold(identity.canonicalRoot, identity.projectId, homeDir)
  const maxTokens = clampTokenBudget(args.maxTokens, ORIENT_TOKEN_CEILING)

  const dbPath = path.join(homeDir, "control-plane.sqlite")
  const data = queryOrientData(dbPath, {
    projectId: identity.projectId,
    canonicalRoot: identity.canonicalRoot,
    runId: args.runId,
    paths: args.paths,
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
  const latestReceipt = data.recentReceipts[0] ?? null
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
    receipt: formatReceiptBadgeHuman(latestReceipt),
    ...(siblingOverlapAlert ? { sibling_overlap_alert: siblingOverlapAlert } : {}),
    worktrees: worktreeSummary,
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

  if (args.json) {
    const { json } = serializeBudgetedJson(payload, maxTokens, [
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
    `Verification: ${formatReceiptBadgeHuman(latestReceipt)} | Modules: ${data.modules.length} | Docs: ${data.docs.length} | Deltas: ${data.deltas.length}`,
    ...(siblingOverlapAlert ? [`Alert: ${siblingOverlapAlert}`] : []),
    ...activeWorkUnits.map((wu) => `WU [${wu.status}] ${wu.id}: ${wu.title}`),
    ...recentCommits.map((c) => `Commit ${c.sha} [${c.sector}/${c.harness}]: ${c.summary}`),
    ...recentRuns.map((r) => `Run ${r.run_id} (${r.harness}/${r.status}): ${r.verdict}`),
    ...activePatterns.map((p) => `Pitfall ${p.id} (${p.category}): ${p.fix_rule}`),
    ...activeDecisions.map((d) => `Decision ${d.id}: ${d.summary}`),
  ]
  const rendered = renderBudgetedText(lines, maxTokens)
  return { exitCode: 0, stdout: rendered.text, stderr: "" }
}

export function runTraverseCommand(args: ParsedCliArgs, homeDirInput?: string): CliCommandOutcome {
  const homeDir = resolveHivemindHome(args.hivemindHome ?? homeDirInput)
  const identity = inspectRepositoryGitIdentity(args.repo)
  const maxTokens = clampTokenBudget(args.maxTokens, TRAVERSE_TOKEN_CEILING)
  const queryText = args.query ?? (args.positionals.length > 0 ? args.positionals.join(" ") : undefined)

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

export function runImpactCommand(args: ParsedCliArgs, homeDirInput?: string): CliCommandOutcome {
  const homeDir = resolveHivemindHome(args.hivemindHome ?? homeDirInput)
  const targetPaths = args.paths.length > 0 ? args.paths : args.positionals
  if (targetPaths.length === 0) {
    throw new ValidationError("impact requires at least one path via --paths <p1,p2>", "--paths")
  }
  const identity = inspectRepositoryGitIdentity(args.repo)
  const maxTokens = clampTokenBudget(args.maxTokens, IMPACT_TOKEN_CEILING)

  const dbPath = path.join(homeDir, "control-plane.sqlite")
  const impact = queryImpactData(dbPath, {
    projectId: identity.projectId,
    canonicalRoot: identity.canonicalRoot,
    paths: targetPaths,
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
  }

  if (args.json) {
    const { json } = serializeBudgetedJson(payload, maxTokens, [
      () => (linkedDocs.length > 1 ? (linkedDocs.pop(), true) : false),
      () => (cochangeNeighbors.length > 3 ? (cochangeNeighbors.pop(), true) : false),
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
    ...affectedModules.map((m) => `Module ${m.name} (${m.root_path}) tests=${m.test_commands.join("; ") || "none"}`),
    ...cochangeNeighbors.map((c) => `Co-change: ${c.source} <-> ${c.neighbor} (${c.co_commits} commits, p=${c.probability})`),
    ...receipts.map((r) => `Receipt ${r.receipt_id}: ${r.command} [${r.is_stale === 1 ? "STALE" : r.outcome}]`),
    ...matchingPatterns.map((p) => `Pattern ${p.pattern_id} (${p.category}): ${p.fix_rule}`),
    ...linkedDocs.map((d) => `Doc ${d.rel_path} [${d.kind}/${d.freshness}]`),
  ]
  const rendered = renderBudgetedText(lines, maxTokens)
  return { exitCode: 0, stdout: rendered.text, stderr: "" }
}
