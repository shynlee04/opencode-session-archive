import type { Database } from "bun:sqlite"
import {
  budgetPromptSection,
  charTrigramSimilarity,
  estimateTokens,
  evaluateReceiptHealth,
  normalizeRepoPath,
  resolveVectorRelevanceFloor,
  sanitizeHumanText,
  scrubPortableText,
  type ConflictVerdict,
  type LivingArtifactRecord,
  type MultiFactorStalenessVerdict,
  type ReceiptHealth,
} from "../../core/index.ts"
import { resolveProjectViewDirName } from "../../store/index.ts"
import {
  queryEcosystemEdges,
  queryLivingArtifacts,
  queryModuleHierarchy,
  queryOrientData,
  queryTaskDispatchesIndexed,
  searchFts5,
  searchVectorPalaceExact,
  type EcosystemEdgeRecord,
  type ModuleNodeE4Record,
  type OrientDataResult,
  type TaskDispatchRecord,
  type WorkflowLoopRecord,
  type WorkstreamRecord,
} from "../../store/readonly.ts"
import type { LocalEmbedder } from "./embedder.ts"

export const MAIN_WARMUP_MAX_TOKENS = 500
export const SUBAGENT_WARMUP_MAX_TOKENS = 450

export interface WarmupRequest {
  readonly repoPath: string
  readonly projectId?: string
  readonly mode: "main" | "subagent"
  readonly promptHint?: string
  readonly role?: string
  readonly scopePaths?: readonly string[]
  readonly runId?: string
  readonly maxTokens?: number
}

export interface WarmupRelevantSession {
  readonly workstreamId: string | null
  readonly canonicalNamespace: string | null
  readonly runId: string
  readonly nativeSessionId: string | null
  readonly harness: string
  readonly status: string
  readonly stage: string
  readonly stalenessVerdict: MultiFactorStalenessVerdict
  readonly conflictState: ConflictVerdict
  readonly jumpPath: string | null
  readonly suggestedNextAction: string
}

export interface WarmupSubagentContract {
  readonly moduleId: string
  readonly name: string
  readonly rootPath: string
  readonly testCommands: readonly string[]
  readonly constraintDocs: readonly string[]
}

export interface WarmupDeliverableOverlap {
  readonly dispatchId: string
  readonly role: string
  readonly taskTitle: string
  readonly verifiedOutcome: string
  readonly cardPath: string
  readonly overlappingPaths: readonly string[]
}

export interface SessionWarmupPacket {
  readonly ok: boolean
  readonly exists: boolean
  readonly projectId: string
  readonly repoName: string
  readonly mode: "main" | "subagent"
  readonly role: string | null
  readonly branch: string
  readonly headSha: string | null
  readonly materialDirtyCount: number
  readonly receiptHealth: ReceiptHealth
  readonly activeLoopSummary: string | null
  readonly skeletonPath: string | null
  readonly recentCommits: readonly string[]
  readonly relevantSessions: readonly WarmupRelevantSession[]
  readonly rejectedClaims: readonly string[]
  readonly contracts: readonly WarmupSubagentContract[]
  readonly matchedArtifacts: readonly string[]
  readonly pitfalls: readonly string[]
  readonly overlappingDeliverables: readonly WarmupDeliverableOverlap[]
  readonly tunnels: readonly string[]
  readonly summaryMarkdown: string
  readonly tokenEstimate: number
  readonly maxTokens: number
  readonly truncated: boolean
}

export interface CraftWarmupOptions {
  readonly queryVec?: Float32Array
  readonly embedModel?: string
  readonly liveHeadSha?: string | null
  readonly liveDirtyDigest?: string
  readonly receiptHealth?: ReceiptHealth
  readonly orientData?: OrientDataResult
}

function safeParseArray(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : []
  } catch {
    // intentional: malformed JSON metadata falls back to empty array
    return []
  }
}

function safeParseTrailers(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return []
    const out: string[] = []
    for (const key of ["Ticket", "Issue", "ADR", "Spec", "Verified-by", "TDD"]) {
      const val = parsed[key] ?? parsed[key.toLowerCase()]
      if (typeof val === "string" && val.trim()) out.push(`${key}: ${val.trim()}`)
      else if (Array.isArray(val) && val.length > 0) out.push(`${key}: ${val.map(String).join(", ")}`)
    }
    return out
  } catch {
    // intentional: malformed trailers_json falls back to empty list
    return []
  }
}

function extractNativeSessionId(nativeUri: string): string | null {
  const m = /(?:opencode:\/\/session\/|antigravity:\/\/conversation\/|t3:\/\/thread\/|handoff:\/\/[^/]+\/|mcp:\/\/[^/]+\/)([^/?#]+)$/.exec(
    nativeUri.trim(),
  )
  return m ? m[1]! : null
}

function slugifySegment(raw: string, fallback = "item"): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "")
  return cleaned || fallback
}

function pathMatchesModule(relPath: string, modRoot: string): boolean {
  const cleanPath = normalizeRepoPath(relPath)
  const cleanRoot = modRoot.replace(/\/+$/, "")
  if (!cleanPath) return false
  if (cleanRoot === ".") return true
  return cleanPath === cleanRoot || cleanPath.startsWith(`${cleanRoot}/`)
}

function collectRelevanceBoosts(
  db: Database,
  vecDb: Database | null,
  projectId: string,
  promptHint: string,
  queryVec?: Float32Array,
  embedModel?: string,
): Map<string, number> {
  const boosts = new Map<string, number>()
  const bump = (entityId: string, score: number) => {
    const prev = boosts.get(entityId) ?? 0
    if (score > prev) boosts.set(entityId, score)
  }

  const turnBoosts = new Map<string, number>()
  const dispatchBoosts = new Map<string, number>()
  const loopBoosts = new Map<string, number>()
  const recordEntityHit = (entityKind: string, entityId: string, score: number) => {
    bump(entityId, score)
    if (entityKind === "turn_anchor") {
      turnBoosts.set(entityId, Math.max(turnBoosts.get(entityId) ?? 0, score))
    } else if (entityKind === "task_dispatch") {
      dispatchBoosts.set(entityId, Math.max(dispatchBoosts.get(entityId) ?? 0, score))
    } else if (entityKind === "workflow_loop") {
      loopBoosts.set(entityId, Math.max(loopBoosts.get(entityId) ?? 0, score))
    }
  }

  if (queryVec && vecDb) {
    const floor = resolveVectorRelevanceFloor(embedModel)
    const vecHits = searchVectorPalaceExact(vecDb, queryVec, {
      wingProjectId: projectId,
      embedModel,
      limit: 20,
    })
    for (const hit of vecHits) {
      if (hit.score >= floor) recordEntityHit(hit.entityKind, hit.entityId, hit.score * 2.0)
    }
  }

  if (promptHint.trim()) {
    const ftsHits = searchFts5(db, {
      query: promptHint,
      projectId,
      matchMode: "or",
      limit: 20,
    })
    ftsHits.forEach((h, idx) => {
      recordEntityHit(h.entityKind, h.entityId, 1.0 / (idx + 1))
    })
  }

  // Roll up turn_anchor, task_dispatch, and workflow_loop hits to their owning run_id / workstream_id
  if (turnBoosts.size > 0) {
    const ids = [...turnBoosts.keys()].slice(0, 50)
    const ph = ids.map(() => "?").join(", ")
    const rows = db
      .query(
        `SELECT ta.turn_id, ta.run_id, er.workstream_id
         FROM turn_anchor ta
         LEFT JOIN execution_run er ON er.run_id = ta.run_id
         WHERE ta.project_id = ? AND ta.turn_id IN (${ph})`,
      )
      .all(projectId, ...ids) as Array<{ turn_id: string; run_id: string; workstream_id: string | null }>
    for (const r of rows) {
      const s = turnBoosts.get(r.turn_id) ?? 0
      if (s > 0) {
        bump(r.run_id, s)
        if (r.workstream_id) bump(r.workstream_id, s * 0.9)
      }
    }
  }
  if (dispatchBoosts.size > 0) {
    const ids = [...dispatchBoosts.keys()].slice(0, 50)
    const ph = ids.map(() => "?").join(", ")
    const rows = db
      .query(
        `SELECT td.dispatch_id, td.parent_run_id, er.workstream_id
         FROM task_dispatch td
         LEFT JOIN execution_run er ON er.run_id = td.parent_run_id
         WHERE td.project_id = ? AND td.dispatch_id IN (${ph})`,
      )
      .all(projectId, ...ids) as Array<{ dispatch_id: string; parent_run_id: string; workstream_id: string | null }>
    for (const r of rows) {
      const s = dispatchBoosts.get(r.dispatch_id) ?? 0
      if (s > 0) {
        bump(r.parent_run_id, s)
        if (r.workstream_id) bump(r.workstream_id, s * 0.9)
      }
    }
  }
  if (loopBoosts.size > 0) {
    const ids = [...loopBoosts.keys()].slice(0, 50)
    const ph = ids.map(() => "?").join(", ")
    const rows = db
      .query(
        `SELECT workflow_loop_id, primary_run_id, workstream_id
         FROM workflow_loop
         WHERE project_id = ? AND workflow_loop_id IN (${ph})`,
      )
      .all(projectId, ...ids) as Array<{
      workflow_loop_id: string
      primary_run_id: string | null
      workstream_id: string | null
    }>
    for (const r of rows) {
      const s = loopBoosts.get(r.workflow_loop_id) ?? 0
      if (s > 0) {
        if (r.primary_run_id) bump(r.primary_run_id, s)
        if (r.workstream_id) bump(r.workstream_id, s * 0.9)
      }
    }
  }
  return boosts
}

function suggestNextAction(
  ws: WorkstreamRecord | undefined,
  activeLoop: WorkflowLoopRecord | undefined,
  tunnels: readonly EcosystemEdgeRecord[],
  runId?: string,
): string {
  if (ws?.conflict_state && ws.conflict_state !== "NONE") {
    return `resolve conflict (${ws.conflict_state})`
  }
  if (activeLoop && (activeLoop.exit_gate_status === "failed" || activeLoop.exit_gate_status === "blocked" || activeLoop.exit_gate_status === "changes_requested")) {
    return `resolve gate (${activeLoop.loop_kind}:${activeLoop.exit_gate_status})`
  }
  if (ws?.staleness_verdict === "PRECEDENT_INVALIDATED" || ws?.staleness_verdict === "PARTIAL_DRIFT") {
    return `review drift (${ws.staleness_verdict})`
  }
  if (activeLoop?.next_recommended_loop_kind) {
    return `continue loop -> ${activeLoop.next_recommended_loop_kind}`
  }
  const matchingTunnel = tunnels.find(
    (t) =>
      (runId && (t.src_id === runId || t.dst_id === runId)) ||
      (ws && (t.src_id === ws.workstream_id || t.dst_id === ws.workstream_id)) ||
      (activeLoop && (t.src_id === activeLoop.workflow_loop_id || t.dst_id === activeLoop.workflow_loop_id)),
  )
  if (matchingTunnel) {
    return `check tunnel (${matchingTunnel.evidence_ref ?? matchingTunnel.edge_kind})`
  }
  if (ws?.current_stage === "verify" || ws?.current_stage === "commit") {
    return "verify closeout gate"
  }
  return `continue ${ws?.current_stage ?? "active"} loop`
}

function renderMainWarmupMarkdown(state: {
  readonly repoName: string
  readonly projectId: string
  readonly branch: string
  readonly headSha: string | null
  readonly materialDirtyCount: number
  readonly receiptSummary: string
  readonly activeLoopSummary: string | null
  readonly skeletonPath: string | null
  readonly recentCommits: string[]
  readonly relevantSessions: WarmupRelevantSession[]
  readonly unlinkedWorkstreams: Array<{
    readonly workstreamId: string
    readonly canonicalNamespace: string
    readonly stage: string
    readonly stalenessVerdict: MultiFactorStalenessVerdict
    readonly jumpPath: string
    readonly suggestedNextAction: string
  }>
  readonly rejectedClaims: string[]
  readonly tunnels: string[]
}): string {
  const headShort = state.headSha ? state.headSha.slice(0, 12) : "unborn"
  const lines: string[] = [
    `# Session Warm-Up: ${state.repoName} (${state.projectId})`,
    `Pulse: \`${state.branch}@${headShort}\` | Dirty: ${state.materialDirtyCount} | Gate: ${state.receiptSummary}${state.activeLoopSummary ? ` | Loop: ${state.activeLoopSummary}` : ""}${state.skeletonPath ? ` | Skeleton: \`${state.skeletonPath}\`` : ""}`,
  ]

  if (state.recentCommits.length > 0) {
    lines.push("", "## Recent Loop Commits", ...state.recentCommits.map((c) => `- ${c}`))
  }

  if (state.relevantSessions.length > 0 || state.unlinkedWorkstreams.length > 0) {
    lines.push("", "## Relevant Sessions & Workstreams")
    for (const s of state.relevantSessions) {
      const wsPart = s.workstreamId ? `\`${s.workstreamId}\` ` : ""
      const nsPart = s.canonicalNamespace ? `[${s.canonicalNamespace}] ` : ""
      const nativePart = s.nativeSessionId ? ` (${s.nativeSessionId})` : ""
      const jumpPart = s.jumpPath ? ` -> \`${s.jumpPath}\`` : ""
      lines.push(
        `- ${wsPart}${nsPart}\`${s.runId}\`${nativePart} [${s.stage}/${s.stalenessVerdict}]${jumpPart} — Next: ${s.suggestedNextAction}`,
      )
    }
    for (const ws of state.unlinkedWorkstreams) {
      lines.push(
        `- \`${ws.workstreamId}\` [${ws.canonicalNamespace}] [${ws.stage}/${ws.stalenessVerdict}] -> \`${ws.jumpPath}\` — Next: ${ws.suggestedNextAction}`,
      )
    }
  }

  if (state.rejectedClaims.length > 0) {
    lines.push("", "## DO NOT RE-PROPOSE", ...state.rejectedClaims.map((r) => `- ${r}`))
  }

  if (state.tunnels.length > 0) {
    lines.push("", "## Cross-Wing Tunnels", ...state.tunnels.map((t) => `- ${t}`))
  }

  return lines.join("\n")
}

function renderSubagentWarmupMarkdown(state: {
  readonly repoName: string
  readonly projectId: string
  readonly role: string
  readonly branch: string
  readonly headSha: string | null
  readonly contracts: WarmupSubagentContract[]
  readonly matchedArtifacts: string[]
  readonly pitfalls: string[]
  readonly rejectedClaims: string[]
  readonly overlappingDeliverables: WarmupDeliverableOverlap[]
}): string {
  const headShort = state.headSha ? state.headSha.slice(0, 12) : "unborn"
  const lines: string[] = [
    `# Subagent Warm-Up (${state.role}): ${state.repoName} (${state.projectId})`,
    `Scope: \`${state.branch}@${headShort}\``,
  ]

  if (state.contracts.length > 0) {
    lines.push("", "## Target Contracts & Tests")
    for (const c of state.contracts) {
      const tests = c.testCommands.length > 0 ? ` | tests: \`${c.testCommands.slice(0, 2).join(" && ")}\`` : ""
      const docs = c.constraintDocs.length > 0 ? ` | rules: ${c.constraintDocs.map((d) => `\`${d}\``).join(", ")}` : ""
      lines.push(`- \`${c.rootPath}\` (\`${c.moduleId}\`)${tests}${docs}`)
    }
  }

  if (state.matchedArtifacts.length > 0) {
    lines.push("", "## Relevant Specs, ADRs & Debug", ...state.matchedArtifacts.map((a) => `- ${a}`))
  }

  if (state.pitfalls.length > 0) {
    lines.push("", "## Module Pitfalls", ...state.pitfalls.map((p) => `- ${p}`))
  }

  if (state.rejectedClaims.length > 0) {
    lines.push("", "## DO NOT RE-PROPOSE", ...state.rejectedClaims.map((r) => `- ${r}`))
  }

  if (state.overlappingDeliverables.length > 0) {
    lines.push("", "## Overlapping Prior Deliverables")
    for (const d of state.overlappingDeliverables) {
      lines.push(
        `- \`${d.dispatchId}\` (${d.role}, ${d.verifiedOutcome}): ${d.taskTitle} -> \`${d.cardPath}\``,
      )
    }
  }

  return lines.join("\n")
}

export function craftSessionWarmup(
  db: Database,
  vecDb: Database | null,
  req: WarmupRequest,
  options: CraftWarmupOptions = {},
): SessionWarmupPacket {
  const mode: "main" | "subagent" = req.mode === "subagent" ? "subagent" : "main"
  const hardCap = mode === "subagent" ? SUBAGENT_WARMUP_MAX_TOKENS : MAIN_WARMUP_MAX_TOKENS
  const maxTokens = Math.max(
    64,
    Math.min(hardCap, Math.trunc(req.maxTokens ?? hardCap)),
  )

  const orient =
    options.orientData ??
    queryOrientData(db, {
      projectId: req.projectId,
      canonicalRoot: req.repoPath,
      runId: req.runId,
      paths: req.scopePaths,
    })

  if (!orient.exists || !orient.project) {
    const emptyReceipt = evaluateReceiptHealth([], "", "")
    const summaryMarkdown = `# Session Warm-Up: ${req.repoPath}\nProject not yet indexed in control-plane.`
    return {
      ok: true,
      exists: false,
      projectId: req.projectId ?? "",
      repoName: req.repoPath,
      mode,
      role: req.role ?? null,
      branch: "main",
      headSha: null,
      materialDirtyCount: 0,
      receiptHealth: emptyReceipt,
      activeLoopSummary: null,
      skeletonPath: null,
      recentCommits: [],
      relevantSessions: [],
      rejectedClaims: [],
      contracts: [],
      matchedArtifacts: [],
      pitfalls: [],
      overlappingDeliverables: [],
      tunnels: [],
      summaryMarkdown,
      tokenEstimate: estimateTokens(summaryMarkdown),
      maxTokens,
      truncated: false,
    }
  }

  const project = orient.project
  const pid = project.project_id
  const headSha = options.liveHeadSha ?? project.last_head_sha ?? null
  const dirtyCount = orient.worktrees.reduce((sum, wt) => sum + wt.material_dirty_count, 0)
  const receiptHealth =
    options.receiptHealth ??
    evaluateReceiptHealth(
      orient.recentReceipts,
      headSha ?? "",
      options.liveDirtyDigest ?? orient.worktrees[0]?.tree_digest ?? "",
    )

  const promptHint = req.promptHint?.trim() ?? ""
  const boosts = promptHint || options.queryVec
    ? collectRelevanceBoosts(db, vecDb, pid, promptHint, options.queryVec, options.embedModel)
    : new Map<string, number>()
  const cleanScopePaths = mode === "subagent"
    ? (req.scopePaths ?? []).map((p) => normalizeRepoPath(p, project.canonical_root)).filter(Boolean)
    : []

  const needModules = mode === "subagent" || orient.recentCommits.some((c) => Boolean(c.module_id))
  const allModules = needModules ? (queryModuleHierarchy(db, pid, true) as ModuleNodeE4Record[]) : []
  const moduleById = new Map(allModules.map((m) => [m.module_id, m]))
  const allArtifacts = mode === "subagent" ? queryLivingArtifacts(db, { projectId: pid, limit: 200 }) : []
  const allDispatches = mode === "subagent" ? (queryTaskDispatchesIndexed(db, { projectId: pid, limit: 80 }) as TaskDispatchRecord[]) : []
  const tunnelsRaw = queryEcosystemEdges(db, { projectId: pid, isTunnel: true, activeOnly: true, limit: 8 })

  const rejectedClaims: string[] = []
  const seenReject = new Set<string>()
  const rejectRows = db
    .query("SELECT rejected_claims_json FROM turn_anchor WHERE project_id = ? AND rejected_claims_json != '[]' ORDER BY started_at DESC LIMIT 30")
    .all(pid) as Array<{ rejected_claims_json: string }>
  for (const row of rejectRows) {
    for (const claim of safeParseArray(row.rejected_claims_json)) {
      const clean = scrubPortableText(claim, { allowSecretOnly: true }).trim()
      if (clean && !seenReject.has(clean)) {
        seenReject.add(clean)
        rejectedClaims.push(clean.slice(0, 120))
      }
    }
  }

  const linkedForeignIds = new Set(orient.foreignRunLinks.map((f) => f.foreign_run_id))
  const deduplicatedRuns = orient.recentRuns.filter((r) => !linkedForeignIds.has(r.run_id))
  const wsById = new Map(orient.activeWorkstreams.map((w) => [w.workstream_id, w]))
  const activeLoop = orient.activeLoops.find((l) => l.exit_gate_status === "open" || l.exit_gate_status === "failed" || l.exit_gate_status === "blocked") ?? orient.activeLoops[0]
  const activeLoopSummary = activeLoop
    ? `${activeLoop.loop_kind}(${activeLoop.orchestration_pattern}):${activeLoop.exit_gate_status}`
    : null

  const skeletonArt =
    mode === "subagent"
      ? (allArtifacts.find((a) => a.rel_path === "STATE.md" || a.rel_path === ".planning/STATE.md") ??
        allArtifacts.find((a) => a.artifact_family === "skeleton") ??
        null)
      : (db
          .query(
            "SELECT rel_path FROM living_artifact WHERE project_id = ? AND (rel_path IN ('STATE.md', '.planning/STATE.md') OR artifact_family = 'skeleton') LIMIT 1",
          )
          .get(pid) as { rel_path: string } | null)

  const recentCommits = orient.recentCommits.slice(0, 4).map((cb) => {
    const modName = cb.module_id ? moduleById.get(cb.module_id)?.name : null
    const trailers = safeParseTrailers(cb.trailers_json)
    const trailerText = trailers.length > 0 ? ` [${trailers.slice(0, 2).join("; ")}]` : ""
    const modText = modName ? ` (${modName})` : ""
    return `\`${cb.commit_sha.slice(0, 8)}\` ${sanitizeHumanText(cb.summary).slice(0, 68)}${modText}${trailerText}`
  })

  const projectViewPrefix = `projects/${resolveProjectViewDirName(project)}`
  const rankedRuns = [...deduplicatedRuns]
    .map((run) => {
      const ws = run.work_unit_id ? wsById.get(run.work_unit_id) : undefined
      const isRunning = run.status === "running" || run.status === "waiting_human" || run.status === "compacting"
      const recencyScore = isRunning ? 3 : 1
      const titleSim = promptHint && run.title ? charTrigramSimilarity(promptHint, run.title) * 2.0 : 0
      const wsSim = promptHint && ws ? charTrigramSimilarity(promptHint, `${ws.title} ${ws.slug}`) * 1.5 : 0
      const relBoost =
        (boosts.get(run.run_id) ?? 0) * 2.0 +
        (ws ? (boosts.get(ws.workstream_id) ?? 0) * 1.5 : 0) +
        titleSim +
        wsSim
      return { run, ws, score: recencyScore + relBoost }
    })
    .sort((a, b) => b.score - a.score || b.run.last_active_at - a.run.last_active_at)

  const relevantSessions: WarmupRelevantSession[] = rankedRuns.slice(0, 3).map(({ run, ws }) => {
    const wsLoop = ws
      ? orient.activeLoops.find((l) => l.workstream_id === ws.workstream_id)
      : activeLoop
    const stage = ws?.current_stage ?? wsLoop?.stage ?? "implement"
    const wsSlug = ws ? slugifySegment(ws.slug, ws.workstream_id) : null
    return {
      workstreamId: ws?.workstream_id ?? null,
      canonicalNamespace: ws ? `${slugifySegment(project.name, "repo")}/${ws.slug}/${stage}#01` : null,
      runId: run.run_id,
      nativeSessionId: extractNativeSessionId(run.native_uri),
      harness: run.harness,
      status: run.status,
      stage,
      stalenessVerdict: ws?.staleness_verdict ?? wsLoop?.staleness_verdict ?? "VALID",
      conflictState: ws?.conflict_state ?? wsLoop?.conflict_state ?? "NONE",
      jumpPath: wsSlug ? `workstreams/${wsSlug}.md` : null,
      suggestedNextAction: suggestNextAction(ws, wsLoop, tunnelsRaw, run.run_id),
    }
  })

  const linkedWsIds = new Set(relevantSessions.map((s) => s.workstreamId).filter((id): id is string => Boolean(id)))
  const unlinkedWorkstreamsAll = orient.activeWorkstreams
    .filter((ws) => !linkedWsIds.has(ws.workstream_id))
    .slice(0, Math.max(0, 3 - relevantSessions.length))
    .map((ws) => {
      const wsLoop = orient.activeLoops.find((l) => l.workstream_id === ws.workstream_id)
      const wsSlug = slugifySegment(ws.slug, ws.workstream_id)
      return {
        workstreamId: ws.workstream_id,
        canonicalNamespace: `${slugifySegment(project.name, "repo")}/${ws.slug}/${ws.current_stage}#01`,
        stage: ws.current_stage,
        stalenessVerdict: ws.staleness_verdict,
        jumpPath: `workstreams/${wsSlug}.md`,
        suggestedNextAction: suggestNextAction(ws, wsLoop, tunnelsRaw),
      }
    })

  const tunnelLines = tunnelsRaw.slice(0, 3).map(
    (t) => `${t.edge_kind}: \`${t.src_id}\` <-> \`${t.dst_id}\` (${t.evidence_ref ?? "linked"})`,
  )

  // Subagent-specific scoping: prefer specific matched modules over the root "." catch-all
  const matchingModules = cleanScopePaths.length > 0
    ? allModules
        .filter((m) => cleanScopePaths.some((p) => pathMatchesModule(p, m.root_path)))
        .sort((a, b) => (b.root_path === "." ? 0 : b.root_path.length) - (a.root_path === "." ? 0 : a.root_path.length))
    : allModules.slice(0, 3)
  const specificMatches = matchingModules.filter((m) => m.root_path !== ".")
  const effectiveModules = (specificMatches.length > 0 ? specificMatches : matchingModules.length > 0 ? matchingModules : allModules).slice(0, 3)
  const effectiveModuleIds = new Set(effectiveModules.map((m) => m.module_id))

  const contracts: WarmupSubagentContract[] = effectiveModules.map((m) => {
    const constraintDocs = allArtifacts
      .filter(
        (a) =>
          (a.artifact_family === "constitution" || a.artifact_family === "domain_vocabulary") &&
          (a.owning_module_id === m.module_id ||
            (m.root_path !== "." && a.rel_path.startsWith(`${m.root_path.replace(/\/+$/, "")}/`)) ||
            a.rel_path === "AGENTS.md" ||
            a.rel_path === "GLOSSARY.md"),
      )
      .slice(0, 3)
      .map((a) => a.rel_path)
    return {
      moduleId: m.module_id,
      name: m.name,
      rootPath: m.root_path,
      testCommands: safeParseArray(m.test_commands_json).slice(0, 3),
      constraintDocs,
    }
  })

  const scoredArtifacts = allArtifacts
    .filter((a) => a.artifact_family !== "constitution" && a.artifact_family !== "domain_vocabulary")
    .map((a) => {
      const modMatch = a.owning_module_id && effectiveModuleIds.has(a.owning_module_id) ? 1.5 : 0
      const pathMatch = cleanScopePaths.some((p) => a.rel_path === p) ? 2.0 : 0
      const relBoost = boosts.get(a.artifact_id) ?? 0
      const tri = promptHint ? charTrigramSimilarity(promptHint, `${a.title} ${a.rel_path}`) : 0
      const isDebug = a.artifact_subtype === "debug" ? 0.5 : 0
      return { art: a, score: modMatch + pathMatch + relBoost + tri + isDebug }
    })
    .sort((a, b) => b.score - a.score || b.art.updated_at - a.art.updated_at)

  const matchedArtifacts = scoredArtifacts
    .slice(0, 4)
    .map(({ art }) => `\`${art.rel_path}\` (${art.artifact_family}/${art.fact_verdict}): ${sanitizeHumanText(art.title).slice(0, 60)}`)

  const scopedPatterns = orient.activePatterns
    .filter((p) => !p.module_id || effectiveModuleIds.has(p.module_id) || effectiveModuleIds.size === 0)
    .slice(0, 4)
  const pitfalls = (scopedPatterns.length > 0 ? scopedPatterns : orient.activePatterns.slice(0, 3)).map(
    (p) => `[${p.category}] ${scrubPortableText(p.fix_rule, { allowSecretOnly: true }).slice(0, 100)}`,
  )

  const overlappingDeliverables: WarmupDeliverableOverlap[] = []
  for (const td of allDispatches) {
    const tdPaths = safeParseArray(td.scope_paths_json).map((p) => normalizeRepoPath(p)).filter(Boolean)
    const overlap =
      cleanScopePaths.length === 0
        ? tdPaths.slice(0, 3)
        : tdPaths.filter((p) =>
            cleanScopePaths.some(
              (sp) => p === sp || p.startsWith(`${sp}/`) || sp.startsWith(`${p}/`),
            ),
          )
    if (cleanScopePaths.length > 0 && overlap.length === 0) continue
    overlappingDeliverables.push({
      dispatchId: td.dispatch_id,
      role: td.role,
      taskTitle: sanitizeHumanText(td.task_title).slice(0, 60),
      verifiedOutcome: td.verified_outcome,
      cardPath: td.deliverable_card_path ?? `${projectViewPrefix}/deliverables/${td.dispatch_id}.md`,
      overlappingPaths: overlap,
    })
    if (overlappingDeliverables.length >= 4) break
  }

  // Mutable copies for deterministic shrink loop
  const commitsCopy = [...recentCommits]
  const sessionsCopy = [...relevantSessions]
  const unlinkedWsCopy = [...unlinkedWorkstreamsAll]
  const rejectedCopy = rejectedClaims.slice(0, 4)
  const tunnelsCopy = [...tunnelLines]
  const contractsCopy = [...contracts]
  const artifactsCopy = [...matchedArtifacts]
  const pitfallsCopy = [...pitfalls]
  const delivCopy = [...overlappingDeliverables]

  const renderCurrent = (): string =>
    mode === "main"
      ? renderMainWarmupMarkdown({
          repoName: project.name,
          projectId: pid,
          branch: project.default_branch,
          headSha,
          materialDirtyCount: dirtyCount,
          receiptSummary: receiptHealth.summary,
          activeLoopSummary,
          skeletonPath: skeletonArt?.rel_path ?? null,
          recentCommits: commitsCopy,
          relevantSessions: sessionsCopy,
          unlinkedWorkstreams: unlinkedWsCopy,
          rejectedClaims: rejectedCopy,
          tunnels: tunnelsCopy,
        })
      : renderSubagentWarmupMarkdown({
          repoName: project.name,
          projectId: pid,
          role: req.role?.trim() || "subagent",
          branch: project.default_branch,
          headSha,
          contracts: contractsCopy,
          matchedArtifacts: artifactsCopy,
          pitfalls: pitfallsCopy,
          rejectedClaims: rejectedCopy,
          overlappingDeliverables: delivCopy,
        })

  const shrinkSteps: Array<() => boolean> =
    mode === "main"
      ? [
          () => (tunnelsCopy.length > 0 ? (tunnelsCopy.pop(), true) : false),
          () => (commitsCopy.length > 2 ? (commitsCopy.pop(), true) : false),
          () => (rejectedCopy.length > 2 ? (rejectedCopy.pop(), true) : false),
          () => (unlinkedWsCopy.length > 1 ? (unlinkedWsCopy.pop(), true) : false),
          () => (sessionsCopy.length > 1 ? (sessionsCopy.pop(), true) : false),
          () => (commitsCopy.length > 1 ? (commitsCopy.pop(), true) : false),
          () => (rejectedCopy.length > 1 ? (rejectedCopy.pop(), true) : false),
          () => (unlinkedWsCopy.length > 0 ? (unlinkedWsCopy.pop(), true) : false),
        ]
      : [
          () => (delivCopy.length > 1 ? (delivCopy.pop(), true) : false),
          () => (artifactsCopy.length > 1 ? (artifactsCopy.pop(), true) : false),
          () => (pitfallsCopy.length > 1 ? (pitfallsCopy.pop(), true) : false),
          () => (rejectedCopy.length > 1 ? (rejectedCopy.pop(), true) : false),
          () => (contractsCopy.length > 1 ? (contractsCopy.pop(), true) : false),
        ]

  let truncated = false
  let summaryMarkdown = renderCurrent()
  while (estimateTokens(summaryMarkdown) > maxTokens) {
    let shrank = false
    for (const step of shrinkSteps) {
      if (step()) {
        shrank = true
        truncated = true
        break
      }
    }
    if (!shrank) break
    summaryMarkdown = renderCurrent()
  }

  if (estimateTokens(summaryMarkdown) > maxTokens) {
    const budgeted = budgetPromptSection(summaryMarkdown, maxTokens)
    summaryMarkdown = budgeted.text
    truncated = true
  }

  return {
    ok: true,
    exists: true,
    projectId: pid,
    repoName: project.name,
    mode,
    role: req.role?.trim() || null,
    branch: project.default_branch,
    headSha,
    materialDirtyCount: dirtyCount,
    receiptHealth,
    activeLoopSummary,
    skeletonPath: skeletonArt?.rel_path ?? null,
    recentCommits: commitsCopy,
    relevantSessions: sessionsCopy,
    rejectedClaims: rejectedCopy,
    contracts: contractsCopy,
    matchedArtifacts: artifactsCopy,
    pitfalls: pitfallsCopy,
    overlappingDeliverables: delivCopy,
    tunnels: tunnelsCopy,
    summaryMarkdown,
    tokenEstimate: estimateTokens(summaryMarkdown),
    maxTokens,
    truncated,
  }
}

export async function craftSessionWarmupAsync(
  db: Database,
  vecDb: Database | null,
  req: WarmupRequest,
  options: CraftWarmupOptions & { readonly embedder?: LocalEmbedder } = {},
): Promise<SessionWarmupPacket> {
  let queryVec = options.queryVec
  if (!queryVec && options.embedder?.available && req.promptHint?.trim()) {
    try {
      const vecs = await options.embedder.embedBatch([req.promptHint.trim()])
      queryVec = vecs[0]
    } catch {
      // intentional: degrade cleanly to FTS5 + trigram warmup ranking if embedder fails
    }
  }
  return craftSessionWarmup(db, vecDb, req, {
    ...options,
    queryVec,
    embedModel: options.embedModel ?? options.embedder?.id,
  })
}
