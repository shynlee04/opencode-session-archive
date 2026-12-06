import type { Database } from "bun:sqlite"
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import {
  ValidationError,
  buildHandoffPacket,
  evaluateAutoSplit,
  evaluateStalenessVerdict,
  formatFreshnessPillHuman,
  formatReceiptBadgeHuman,
  mintReceiptId,
  mintRunId,
  normalizeErrorSignature,
  normalizeRepoPath,
  verifyCloseoutReceipts,
  type AutoSplitInput,
  type CompactionEpochRecord,
  type ExecutionRunRecord,
  type ProjectRecord,
  type ReceiptOutcome,
  type VerificationReceiptRecord,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import {
  computeCoveredPathsSha256,
  computeDirtyTreeDigest,
  inspectRepositoryGitIdentity,
  runStageADeterministicScan,
} from "../../git-intel/index.ts"
import {
  loadRegistryCatalog,
} from "../../observers/index.ts"
import {
  runImmediate,
  upsertExecutionRun,
  upsertVerificationReceipt,
} from "../../store/index.ts"
import { queryHubSnapshot } from "../../store/readonly.ts"
import { jsonResponse } from "./auth.ts"
import {
  invalidateStaleReceiptsInTx,
  refreshProjectViewsFromDb,
} from "./poller.ts"
import { synthesizePatternFromChainInTx, type McpToolContext } from "./record-ops.ts"

const MAX_HTTP_BODY_BYTES = 1024 * 1024 // 1 MiB
const UNBORN_SHA = "0".repeat(40)

export interface DaemonRouterContext extends McpToolContext {
  readonly token: string
  readonly startedAt: number
  readonly getPort: () => number
  readonly setRequestTimeout?: (req: Request, seconds: number) => void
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

async function readBoundedJsonObject(req: Request): Promise<Record<string, unknown>> {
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

function safeParseStringArray(raw: string): string[] {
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

export function inspectSetupReadiness(db: Database, ctx: DaemonRouterContext): Record<string, unknown> {
  const userHome = process.env.HOME?.trim() || homedir()
  const configChecks = [
    { harness: "opencode", path: path.join(userHome, ".config", "opencode", "opencode.json") },
    { harness: "antigravity", path: path.join(userHome, ".gemini", "config", "mcp_config.json") },
    { harness: "cursor", path: path.join(userHome, ".cursor", "mcp.json") },
    { harness: "claude", path: path.join(userHome, ".claude", "settings.json") },
    { harness: "codex", path: path.join(userHome, ".codex", "config.toml") },
  ].map((entry) => {
    const exists = existsSync(entry.path)
    let wired = false
    if (exists) {
      try {
        wired = /hivemind/i.test(readFileSync(entry.path, "utf8"))
      } catch {
        // intentional: unreadable host config file reports wired=false cleanly
      }
    }
    return { harness: entry.harness, config_path: entry.path, exists, wired }
  })

  let acpRegistry: {
    available: boolean
    entry_count: number
    quarantined_count: number
    v1_verified_count: number
    entries: unknown[]
  } = {
    available: false,
    entry_count: 0,
    quarantined_count: 0,
    v1_verified_count: 0,
    entries: [],
  }
  try {
    const catalog = loadRegistryCatalog({ probeLocalClis: true })
    acpRegistry = {
      available: true,
      entry_count: catalog.entries.length,
      quarantined_count: catalog.quarantinedCount,
      v1_verified_count: catalog.v1VerifiedCount,
      entries: catalog.entries.slice(0, 30),
    }
  } catch {
    // intentional: missing local ACP registry checkout reports unavailable without failing setup
  }

  const projectsCount = Number(
    (db.query("SELECT COUNT(*) AS cnt FROM project").get() as { cnt?: number } | null)?.cnt ?? 0,
  )

  return {
    ok: true,
    daemon: {
      ok: true,
      pid: process.pid,
      host: "127.0.0.1",
      port: ctx.getPort(),
      uptime_ms: Math.max(0, Date.now() - ctx.startedAt),
      db_path: path.join(ctx.homeDir, "control-plane.sqlite"),
    },
    projects_count: projectsCount,
    harnesses: configChecks,
    acp_registry: acpRegistry,
  }
}

export function buildProjectsSummary(db: Database): Array<Record<string, unknown>> {
  const projects = db.query("SELECT * FROM project ORDER BY updated_at DESC").all() as ProjectRecord[]
  return projects.map((proj) => {
    const activeRunsCount = Number(
      (
        db
          .query(
            "SELECT COUNT(*) AS cnt FROM execution_run WHERE project_id = ? AND status IN ('running', 'waiting_human', 'compacting')",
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
    const latestReceipt = db
      .query("SELECT * FROM verification_receipt WHERE project_id = ? ORDER BY executed_at DESC LIMIT 1")
      .get(proj.project_id) as VerificationReceiptRecord | null

    return {
      project_id: proj.project_id,
      name: proj.name,
      canonical_root: proj.canonical_root,
      default_branch: proj.default_branch,
      head_sha: proj.last_head_sha,
      init_stage: proj.init_stage,
      active_runs_count: activeRunsCount,
      material_dirty_count: Number(deltaAgg?.material ?? 0),
      noise_dirty_count: Number(deltaAgg?.noise ?? 0),
      latest_receipt: latestReceipt,
      receipt_badge: formatReceiptBadgeHuman(latestReceipt),
      updated_at: proj.updated_at,
    }
  })
}

export async function handleGetHub(ctx: DaemonRouterContext, projectId: string): Promise<Response> {
  const project = resolveProjectByIdOrThrow(ctx.db, projectId)
  const snap = queryHubSnapshot(ctx.db, { projectId })
  const epochs = ctx.db
    .query("SELECT * FROM compaction_epoch WHERE project_id = ? ORDER BY created_at DESC LIMIT 40")
    .all(projectId) as CompactionEpochRecord[]

  const linkedForeignIds = new Set<string>()
  const foreignByHost = new Map<string, Array<{ foreign_run_id: string; harness: string; link_kind: string }>>()
  const runById = new Map(snap.runs.map((r) => [r.run_id, r]))
  for (const link of snap.foreignRunLinks) {
    linkedForeignIds.add(link.foreign_run_id)
    const arr = foreignByHost.get(link.host_run_id) ?? []
    arr.push({ foreign_run_id: link.foreign_run_id, harness: link.harness, link_kind: link.link_kind })
    foreignByHost.set(link.host_run_id, arr)
  }

  const materialDeltas = snap.deltas.filter((d) => d.materiality === "material")
  const noiseDeltas = snap.deltas.filter((d) => d.materiality !== "material")
  const externallyChanged = materialDeltas.map((d) => d.rel_path)

  const deduplicatedRuns = snap.runs
    .filter((r) => !linkedForeignIds.has(r.run_id))
    .sort((a, b) => b.last_active_at - a.last_active_at)
    .map((r) => {
      const epoch = epochs.find((e) => e.run_id === r.run_id)
      const touched = epoch ? safeParseStringArray(epoch.touched_paths_json) : []
      const staleness = evaluateStalenessVerdict({
        anchorHeadSha: r.last_head_sha,
        currentHeadSha: project.last_head_sha,
        touchedPaths: touched,
        externallyChangedPaths: externallyChanged,
        superseded: r.status === "stale_snapshot",
      })
      const links = (foreignByHost.get(r.run_id) ?? []).map((fl) => ({
        ...fl,
        foreign_run: runById.get(fl.foreign_run_id) ?? null,
      }))
      return {
        ...r,
        foreign_links: links,
        staleness,
        freshness_pill: formatFreshnessPillHuman(staleness.verdict),
      }
    })

  const latestReceipt = snap.receipts[0] ?? null
  let closeoutGate: ReturnType<typeof verifyCloseoutReceipts> | null = null
  if (existsSync(project.canonical_root)) {
    try {
      const liveDigest = await computeDirtyTreeDigest(project.canonical_root)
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
        liveHeadSha: liveDigest.headSha ?? project.last_head_sha ?? UNBORN_SHA,
        liveDirtyDigest: liveDigest.dirtyTreeDigest,
        liveCoveredPathsSha256: liveCovered,
      })
    } catch {
      // intentional: unreachable repo checkout skips live closeout digest computation
    }
  }

  return jsonResponse(200, {
    ok: true,
    project,
    projects: snap.projects,
    worktrees: snap.worktrees,
    work_units: snap.workUnits,
    runs: deduplicatedRuns,
    foreign_run_links: snap.foreignRunLinks,
    commit_batches: snap.commitBatches,
    deltas: snap.deltas,
    material_deltas: materialDeltas,
    noise_deltas: noiseDeltas,
    receipts: snap.receipts,
    latest_receipt: latestReceipt,
    receipt_badge: formatReceiptBadgeHuman(latestReceipt),
    closeout_gate: closeoutGate,
    patterns: snap.patterns,
    notes: snap.notes,
    modules: snap.modules,
    docs: snap.docs,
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
      computeAsyncPatchIds: false,
    })
    refreshProjectViewsFromDb(ctx.db, ctx.homeDir, res.project.project_id, identity.canonicalRoot, portable)
    ctx.poller.ensureWatched(identity.canonicalRoot)
    return res
  })

  ctx.sse.publish("hubUpdated", {
    projectId: scan.project.project_id,
    kind: "init",
    stage: "A_deterministic",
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
    cochange_edges: scan.cochangeEdges.length,
    repo_docs: scan.docs.length,
    deltas: scan.deltas.length,
  })
}

export async function handlePostRun(
  ctx: DaemonRouterContext,
  projectId: string,
  req: Request,
): Promise<Response> {
  const project = resolveProjectByIdOrThrow(ctx.db, projectId)
  const body = await readBoundedJsonObject(req)
  const actionKind = body.actionKind === "audit" ? "audit" : "test"

  if (actionKind === "audit") {
    return jsonResponse(200, {
      ok: true,
      actionKind: "audit",
      project_id: project.project_id,
      receipt: null,
    })
  }

  let command = typeof body.command === "string" ? body.command.trim() : ""
  if (!command) {
    const mods = ctx.db
      .query("SELECT test_commands_json FROM module_node WHERE project_id = ?")
      .all(project.project_id) as Array<{ test_commands_json: string }>
    for (const m of mods) {
      const cmds = safeParseStringArray(m.test_commands_json)
      if (cmds.length > 0) {
        command = cmds[0]!
        break
      }
    }
  }
  if (!command) {
    throw new ValidationError("No test command provided or discovered on module_node", "command")
  }

  const workUnitId = typeof body.work_unit_id === "string" && body.work_unit_id.trim() ? body.work_unit_id.trim() : null
  const runId = typeof body.run_id === "string" && body.run_id.trim() ? body.run_id.trim() : null
  const coveredRaw = Array.isArray(body.covered_paths) ? body.covered_paths.map(String) : []
  for (const p of coveredRaw) {
    const norm = normalizeRepoPath(p, project.canonical_root)
    if (!norm || norm.includes("..")) {
      throw new ValidationError(`Invalid covered path "${p}"`, "covered_paths")
    }
  }
  const timeoutMs =
    typeof body.timeout_ms === "number" && Number.isFinite(body.timeout_ms) && body.timeout_ms > 0
      ? Math.trunc(body.timeout_ms)
      : 120_000

  const t0 = performance.now()
  const proc = Bun.spawn(["sh", "-c", command], {
    cwd: project.canonical_root,
    stdout: "pipe",
    stderr: "pipe",
  })

  let timedOut = false
  let cancelled = false
  const timer = setTimeout(() => {
    timedOut = true
    try {
      proc.kill("SIGTERM")
    } catch {
      // intentional: process may have already exited
    }
  }, timeoutMs)

  const onAbort = () => {
    cancelled = true
    try {
      proc.kill("SIGTERM")
    } catch {
      // intentional: process may have already exited
    }
  }
  req.signal?.addEventListener("abort", onAbort, { once: true })

  let stdoutText = ""
  let stderrText = ""
  let exitCode = 1
  try {
    ;[stdoutText, stderrText, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
  } finally {
    clearTimeout(timer)
    req.signal?.removeEventListener("abort", onAbort)
  }

  const durationMs = Math.max(0, Math.round(performance.now() - t0))
  const outcome: ReceiptOutcome = cancelled ? "cancelled" : timedOut ? "timeout" : exitCode === 0 ? "pass" : "fail"
  const digest = await computeDirtyTreeDigest(project.canonical_root, {
    includeUntracked: body.include_untracked !== false,
  })
  const gitHeadSha = digest.headSha ?? project.last_head_sha ?? UNBORN_SHA
  const coveredSet = new Set<string>(coveredRaw.map((p) => normalizeRepoPath(p, project.canonical_root)).filter(Boolean))
  for (const df of digest.dirtyFiles) {
    if (df.kind === "file") coveredSet.add(df.relPath)
  }
  const coveredShaMap = computeCoveredPathsSha256(project.canonical_root, [...coveredSet])
  const combinedOutput = `${stderrText}\n${stdoutText}`.trim()
  const errorSig = outcome === "pass" ? null : normalizeErrorSignature(combinedOutput || command).normalizedSignature
  const executedAt = Date.now()
  const receiptId = mintReceiptId(
    sha256Hex(`${project.project_id}:${command}:${gitHeadSha}:${digest.dirtyTreeDigest}:${executedAt}`).slice(0, 12),
  )

  const newReceipt: VerificationReceiptRecord = {
    receipt_id: receiptId,
    project_id: project.project_id,
    work_unit_id: workUnitId,
    run_id: runId,
    module_id: null,
    command,
    exit_code: exitCode,
    outcome,
    git_head_sha: gitHeadSha,
    dirty_tree_digest: digest.dirtyTreeDigest,
    covered_paths_sha256_json: JSON.stringify(coveredShaMap),
    duration_ms: durationMs,
    error_sig_normalized: errorSig,
    output_excerpt: combinedOutput.slice(0, 800),
    origin: "cli",
    executed_at: executedAt,
    is_stale: 0,
  }

  const { staleInvalidated, synthesizedPatternId } = await ctx.runSerialWrite(() => {
    let staleCount = 0
    let patternId: string | null = null
    const identity = inspectRepositoryGitIdentity(project.canonical_root)

    runImmediate(ctx.db, () => {
      const prevSameCmd = ctx.db
        .query("SELECT * FROM verification_receipt WHERE project_id = ? AND command = ? ORDER BY executed_at DESC LIMIT 1")
        .get(project.project_id, command) as VerificationReceiptRecord | null

      staleCount = invalidateStaleReceiptsInTx(
        ctx.db,
        project.canonical_root,
        project.project_id,
        gitHeadSha,
        digest.dirtyTreeDigest,
        command,
      )
      upsertVerificationReceipt(ctx.db, newReceipt)
      patternId = synthesizePatternFromChainInTx(ctx.db, {
        canonicalRoot: project.canonical_root,
        projectId: project.project_id,
        branch: identity.defaultBranch,
        command,
        prevSameCmd,
        newReceipt,
        dirtyFiles: digest.dirtyFiles,
      })
    })

    refreshProjectViewsFromDb(ctx.db, ctx.homeDir, project.project_id, project.canonical_root, false)
    return { staleInvalidated: staleCount, synthesizedPatternId: patternId }
  })

  const closeoutGate = verifyCloseoutReceipts({
    receipts: [newReceipt],
    liveHeadSha: gitHeadSha,
    liveDirtyDigest: digest.dirtyTreeDigest,
    liveCoveredPathsSha256: coveredShaMap,
  })

  ctx.sse.publish("hubUpdated", {
    projectId: project.project_id,
    kind: "receipt",
    receiptId,
    outcome,
  })

  return jsonResponse(200, {
    ok: exitCode === 0 && outcome === "pass",
    actionKind: "test",
    receipt: newReceipt,
    stale_invalidated: staleInvalidated,
    synthesized_pattern_id: synthesizedPatternId,
    closeout_gate: closeoutGate,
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
    const sourceRun = ctx.db
      .query("SELECT * FROM execution_run WHERE run_id = ? AND project_id = ?")
      .get(sourceRunId, project.project_id) as ExecutionRunRecord | null
    if (!sourceRun) {
      throw new ValidationError(`Unknown source_run_id "${sourceRunId}" for project ${project.project_id}`, "source_run_id")
    }
    const now = Date.now()
    successorRunId =
      typeof body.successor_run_id === "string" && body.successor_run_id.trim()
        ? body.successor_run_id.trim()
        : mintRunId(targetHarnessId, sha256Hex(`${project.project_id}:${sourceRunId}:${targetHarnessId}:${now}`).slice(0, 12))

    const newRun: ExecutionRunRecord = {
      run_id: successorRunId,
      project_id: project.project_id,
      work_unit_id: typeof body.work_unit_id === "string" ? body.work_unit_id : sourceRun.work_unit_id,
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
  const input: AutoSplitInput = {
    ...(body as unknown as AutoSplitInput),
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
  return jsonResponse(200, evaluateAutoSplit(input))
}
