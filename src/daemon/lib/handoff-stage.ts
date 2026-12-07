import type { Database } from "bun:sqlite"
import { existsSync, lstatSync, realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import {
  ValidationError,
  mintEcosystemEdgeId,
  mintHandoffBundleId,
  mintRunId,
  mintWorkstreamId,
  scrubPortableText,
  type DevelopmentStage,
  type ExecutionRunRecord,
  type HandoffAttachmentRef,
  type HandoffBundleInput,
  type HandoffDeliverableItem,
  type ProjectRecord,
  type TaskDispatchRecord,
  type TurnAnchorRecord,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import {
  findForbiddenExternalPathReason,
  safeRealpath,
  type ObservedAttachmentRef,
} from "../../observers/index.ts"
import {
  propagateEcosystemStaleness,
  resolveProjectViewDirName,
  runImmediate,
  storeContentAddressedAttachment,
  upsertEcosystemEdgesBatch,
  upsertExecutionRun,
  upsertHandoffBundle,
  upsertWorkstreamsBatch,
  writeHandoffManifestView,
  type HandoffBundleRecord,
  type WorkflowLoopRecord,
  type WorkstreamRecord,
} from "../../store/index.ts"

export interface HydratedEngineBRun extends ExecutionRunRecord {
  readonly workstream_id: string | null
  readonly workflow_loop_id: string | null
  readonly assignment_state: string | null
  readonly created_at: number
  readonly completed_at: number | null
  readonly duration_ms: number
  readonly last_event_at: number
  readonly end_head_sha: string | null
}

export interface RawCommitBatchRow {
  readonly commit_sha: string
  readonly workstream_id: string | null
  readonly workflow_loop_id: string | null
  readonly summary: string
  readonly paths_json: string
  readonly trailers_json: string
  readonly committed_at: number
}

export interface ReassignWorkstreamResult {
  readonly ok: true
  readonly project_id: string
  readonly run_id: string
  readonly workstream_id: string
  readonly canonical_namespace: string
  readonly assignment_state: "confirmed"
  readonly updated_loops: number
  readonly updated_commits: number
  readonly updated_receipts: number
}

export interface StageHandoffParams {
  readonly projectId: string
  readonly workstreamId?: string | null
  readonly sourceRunId?: string | null
  readonly targetRunId?: string | null
  readonly sourceLoopId?: string | null
  readonly triggerSignal?: string | null
  readonly stageFrom?: string | null
  readonly stageTo?: string | null
  readonly gitHeadSha?: string | null
  readonly dirtyTreeDigest?: string | null
  readonly attachments?: readonly ObservedAttachmentRef[]
  readonly draftText?: string | null
  readonly createSuccessorRun?: boolean
  readonly targetHarnessId?: string | null
  readonly goal?: string | null
  readonly modelRef?: string | null
}

export interface StageHandoffResult {
  readonly handoffBundle: HandoffBundleRecord
  readonly manifestPath: string
  readonly relPath: string
  readonly tokens: number
  readonly attachments: readonly HandoffAttachmentRef[]
  readonly successorRunId: string | null
  readonly supersedesRunId: string | null
}

const VALID_STAGES = new Set<DevelopmentStage>([
  "intake",
  "research",
  "design",
  "spec",
  "implement",
  "review",
  "remediate",
  "verify",
  "commit",
  "uat",
  "closed",
])

export function slugifyHygieneSegment(raw: string, fallback: string): string {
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

export function extractRun8(runId: string | null | undefined): string {
  const clean = (runId ?? "run").trim().toLowerCase()
  const match = /^run_[a-z0-9-]+_([0-9a-f]{8,})$/.exec(clean)
  return match ? match[1]!.slice(0, 8) : sha256Hex(runId ?? "run").slice(0, 8)
}

export function deliverableCardRelPath(
  td: Pick<TaskDispatchRecord, "dispatch_id" | "parent_run_id" | "child_run_id" | "task_title" | "role">,
): string {
  const stem = `${extractRun8(td.child_run_id ?? td.parent_run_id)}_${slugifyHygieneSegment(td.task_title || td.role, slugifyHygieneSegment(td.dispatch_id, "task"))}`
  return path.join("deliverables", `${stem}.md`)
}

function safeParseJsonArray<T>(raw: string | null | undefined): T[] {
  if (!raw || raw === "[]") return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as T[]) : []
  } catch {
    // intentional: malformed JSON array defaults cleanly to empty list
    return []
  }
}

function normalizeStage(raw: string | null | undefined): DevelopmentStage {
  const clean = (raw ?? "").trim().toLowerCase()
  return VALID_STAGES.has(clean as DevelopmentStage) ? (clean as DevelopmentStage) : "implement"
}

export function hydrateRunsForProject(db: Database, projectId: string): HydratedEngineBRun[] {
  return (
    db
      .query("SELECT * FROM execution_run WHERE project_id = ? ORDER BY created_at ASC, run_id ASC")
      .all(projectId) as Array<Record<string, unknown>>
  ).map((row) => ({
    ...(row as unknown as ExecutionRunRecord),
    work_unit_id: (row.workstream_id as string | null | undefined) ?? null,
    workstream_id: (row.workstream_id as string | null | undefined) ?? null,
    workflow_loop_id: (row.workflow_loop_id as string | null | undefined) ?? null,
    assignment_state: (row.assignment_state as string | null | undefined) ?? null,
    last_head_sha: (row.end_head_sha as string | null | undefined) ?? null,
    end_head_sha: (row.end_head_sha as string | null | undefined) ?? null,
    start_head_sha: (row.start_head_sha as string | null | undefined) ?? null,
    started_at: Number(row.active_started_at ?? row.created_at ?? 0),
    created_at: Number(row.created_at ?? row.active_started_at ?? 0),
    completed_at: typeof row.completed_at === "number" ? row.completed_at : null,
    duration_ms: Number(row.duration_ms ?? 0),
    last_event_at: Number(row.last_event_at ?? row.created_at ?? 0),
    last_active_at: Number(row.last_event_at ?? row.created_at ?? 0),
  }))
}

const HIVEMIND_SENSITIVE_FILES = new Set([
  "token",
  "control-plane.sqlite",
  "control-plane.sqlite-wal",
  "control-plane.sqlite-shm",
  "vectors.sqlite",
  "vectors.sqlite-wal",
  "vectors.sqlite-shm",
  "daemon.json",
  "daemon.lock",
])

function isStrictDescendantPath(candidate: string, allowedRoot: string): boolean {
  const normCandidate = candidate.replaceAll("\\", "/")
  const normRoot = allowedRoot.replaceAll("\\", "/").replace(/\/+$/, "")
  if (!normRoot) return false
  return normCandidate.startsWith(`${normRoot}/`)
}

function isSensitiveHivemindPath(candidate: string, realHomeDir: string, realDefaultHmHome: string): boolean {
  const norm = candidate.replaceAll("\\", "/")
  const base = path.posix.basename(norm).toLowerCase()
  if (!HIVEMIND_SENSITIVE_FILES.has(base)) return false
  const dir = path.posix.dirname(norm)
  if (dir === realHomeDir || dir === realDefaultHmHome) return true
  return norm.split("/").some((seg) => seg.toLowerCase() === ".hivemind")
}

const ANTIGRAVITY_ALLOWED_ARTIFACT_SUBDIRS = [
  "brain",
  "annotations",
  "user_uploads",
  "conversations",
] as const

function findSensitiveAttachmentFilenameReason(candidate: string): string | null {
  const norm = candidate.replaceAll("\\", "/")
  const lowerNorm = norm.toLowerCase()
  const base = path.posix.basename(lowerNorm)
  const displayBase = path.posix.basename(norm)
  if (base === ".env" || base.startsWith(".env.")) {
    return `Attachment path targets sensitive environment file: "${displayBase}"`
  }
  if (lowerNorm === ".git/config" || lowerNorm.endsWith("/.git/config")) {
    return `Attachment path targets sensitive Git config: "${displayBase}"`
  }
  if (base === "mcp_config.json") {
    return `Attachment path targets sensitive MCP config: "${displayBase}"`
  }
  if (
    base.endsWith(".pem") ||
    base.endsWith(".key") ||
    base.startsWith("id_rsa") ||
    base.startsWith("id_ed25519")
  ) {
    return `Attachment path targets sensitive key material: "${displayBase}"`
  }
  return null
}

function buildAllowedAttachmentRoots(homeDir: string, project: ProjectRecord): readonly string[] {
  const projectDir = path.join(homeDir, "projects", resolveProjectViewDirName(project))
  const userHome = homedir()
  const antigravityArtifactRoots: string[] = []
  for (const agyDir of ["antigravity", "antigravity-cli", "antigravity-acp"] as const) {
    for (const sub of ANTIGRAVITY_ALLOWED_ARTIFACT_SUBDIRS) {
      antigravityArtifactRoots.push(path.join(userHome, ".gemini", agyDir, sub))
    }
  }
  const rawRoots = [
    project.canonical_root,
    path.join(projectDir, "attachments"),
    ...antigravityArtifactRoots,
  ]
  return rawRoots.map((r) => safeRealpath(r))
}

function validateAttachmentSourcePath(
  homeDir: string,
  project: ProjectRecord,
  rawSourcePath: string,
): { readonly ok: true; readonly exists: boolean; readonly realPath: string | null } | { readonly ok: false; readonly reason: string } {
  const trimmed = rawSourcePath.trim()
  if (!trimmed || trimmed.includes("\0")) {
    return { ok: false, reason: "Invalid attachment path" }
  }
  const rawSlashed = trimmed.replaceAll("\\", "/")
  if (rawSlashed.split("/").includes("..")) {
    return { ok: false, reason: `Attachment path "${rawSourcePath}" contains disallowed relative traversal ('..')` }
  }

  const projectDir = path.join(homeDir, "projects", resolveProjectViewDirName(project))
  let logicalPath: string
  if (path.isAbsolute(trimmed)) {
    logicalPath = path.resolve(trimmed)
  } else {
    const inProjDir = path.resolve(projectDir, trimmed)
    const inRepoRoot = path.resolve(project.canonical_root, trimmed)
    logicalPath = existsSync(inProjDir) ? inProjDir : inRepoRoot
  }

  const realHomeDir = safeRealpath(homeDir)
  const realDefaultHmHome = safeRealpath(path.join(homedir(), ".hivemind"))
  const allowedRoots = buildAllowedAttachmentRoots(homeDir, project)

  const checkDeny = (p: string): string | null => {
    const forbidden = findForbiddenExternalPathReason(p)
    if (forbidden) return `Attachment path is forbidden: ${forbidden}`
    const sensitiveFile = findSensitiveAttachmentFilenameReason(p)
    if (sensitiveFile) return sensitiveFile
    if (isSensitiveHivemindPath(p, realHomeDir, realDefaultHmHome)) {
      return `Attachment path targets protected Hivemind control-plane state: "${path.basename(p)}"`
    }
    return null
  }

  const rawDeny = checkDeny(trimmed) ?? checkDeny(logicalPath)
  if (rawDeny) return { ok: false, reason: rawDeny }

  let lst: ReturnType<typeof lstatSync> | null = null
  try {
    lst = lstatSync(logicalPath)
  } catch {
    // intentional: missing attachment checked against logical root containment below
  }

  if (!lst) {
    const safeLogical = safeRealpath(logicalPath)
    const logicalDeny = checkDeny(safeLogical)
    if (logicalDeny) return { ok: false, reason: logicalDeny }
    if (!allowedRoots.some((root) => isStrictDescendantPath(safeLogical, root))) {
      return { ok: false, reason: `Attachment path "${rawSourcePath}" is outside allowlisted roots` }
    }
    return { ok: true, exists: false, realPath: null }
  }

  let realTarget: string
  try {
    realTarget = realpathSync(logicalPath).replaceAll("\\", "/")
  } catch {
    // intentional: broken or unreadable symlink is rejected
    return { ok: false, reason: `Attachment symlink "${rawSourcePath}" cannot be resolved` }
  }

  const targetDeny = checkDeny(realTarget)
  if (targetDeny) return { ok: false, reason: targetDeny }

  if (!allowedRoots.some((root) => isStrictDescendantPath(realTarget, root))) {
    return {
      ok: false,
      reason: lst.isSymbolicLink()
        ? `Attachment symlink "${rawSourcePath}" escapes allowlisted roots`
        : `Attachment path "${rawSourcePath}" is outside allowlisted roots`,
    }
  }

  try {
    if (!statSync(realTarget).isFile()) {
      return { ok: false, reason: `Attachment path "${rawSourcePath}" must reference a regular file` }
    }
  } catch {
    // intentional: unreadable target cannot be rescued
    return { ok: false, reason: `Attachment path "${rawSourcePath}" is unreadable` }
  }

  return { ok: true, exists: true, realPath: realTarget }
}

export function rescueAttachments(
  homeDir: string,
  project: ProjectRecord,
  refs: readonly ObservedAttachmentRef[],
  options?: { readonly strict?: boolean },
): { rescued: HandoffAttachmentRef[]; mergedRefs: ObservedAttachmentRef[] } {
  const strict = options?.strict === true
  const seenKey = new Set<string>()
  const dedupedRefs: ObservedAttachmentRef[] = []
  for (const att of refs) {
    const dedup = `${att.name}|${att.path ?? ""}`
    if (seenKey.has(dedup)) continue
    seenKey.add(dedup)
    dedupedRefs.push(att)
  }
  // Pre-validate every path in strict mode before copying any bytes (batch atomicity)
  const checks = dedupedRefs.map((att) =>
    att.path ? validateAttachmentSourcePath(homeDir, project, att.path) : null,
  )
  if (strict) {
    for (const check of checks) {
      if (check && !check.ok) {
        throw new ValidationError(check.reason, "attachments")
      }
    }
  }
  const mergedRefs: ObservedAttachmentRef[] = []
  const rescued: HandoffAttachmentRef[] = []
  const seenSha = new Set<string>()
  for (let i = 0; i < dedupedRefs.length; i += 1) {
    const att = dedupedRefs[i]!
    const check = checks[i]
    if (att.path && check) {
      if (!check.ok) {
        mergedRefs.push({ name: att.name, mime: att.mime ?? null, path: null })
        continue
      }
      if (check.exists && check.realPath) {
        try {
          const stored = storeContentAddressedAttachment(homeDir, project, {
            originalName: att.name,
            mimeType: att.mime ?? undefined,
            sourcePath: check.realPath,
          })
          if (!seenSha.has(stored.sha256)) {
            seenSha.add(stored.sha256)
            rescued.push({
              sha256: stored.sha256,
              originalName: stored.originalName,
              durablePath: stored.durablePath,
              mimeType: stored.mimeType,
              bytes: stored.bytes,
            })
          }
          mergedRefs.push({ name: att.name, mime: att.mime ?? stored.mimeType ?? null, path: stored.durablePath })
          continue
        } catch {
          // intentional: skip oversized or unreadable attachment paths while preserving sanitized ref
        }
      }
    }
    mergedRefs.push(att)
  }
  return { rescued, mergedRefs }
}

export function buildHandoffManifestInput(opts: {
  readonly homeDir: string
  readonly project: ProjectRecord
  readonly workstream: WorkstreamRecord | null
  readonly turns: readonly TurnAnchorRecord[]
  readonly dispatches: readonly TaskDispatchRecord[]
  readonly commits: readonly RawCommitBatchRow[]
  readonly receipts: readonly { readonly outcome: string; readonly is_stale: number; readonly covered_paths_sha256_json: string }[]
  readonly patterns: readonly { readonly fix_rule: string }[]
  readonly blockers: readonly string[]
  readonly attachments: readonly HandoffAttachmentRef[]
  readonly headSha: string | null
  readonly stageFrom: string
  readonly stageTo: string
  readonly triggerSignal: string
  readonly draftText?: string | null
}): HandoffBundleInput {
  const verifiedFiles = new Set<string>()
  for (const r of opts.receipts) {
    if (r.outcome === "pass" && r.is_stale === 0) {
      try {
        for (const rel of Object.keys(JSON.parse(r.covered_paths_sha256_json) as Record<string, string>)) verifiedFiles.add(rel)
      } catch {
        // intentional: skip malformed covered map JSON
      }
    }
  }
  const unverifiedFiles = new Set<string>()
  for (const c of opts.commits) {
    for (const p of safeParseJsonArray<string>(c.paths_json)) {
      if (!verifiedFiles.has(p)) unverifiedFiles.add(p)
    }
  }
  const ws = opts.workstream
  return {
    repoName: opts.project.name,
    branch: ws?.branch ?? opts.project.default_branch,
    headSha: opts.headSha,
    workstreamNamespace: ws
      ? `${slugifyHygieneSegment(opts.project.name, "project")}/${slugifyHygieneSegment(ws.slug, "ws")}/${opts.stageTo}#01`
      : null,
    stageFrom: opts.stageFrom,
    stageTo: opts.stageTo,
    triggerSignal: opts.triggerSignal,
    intentPivots: opts.turns
      .filter((t) => t.pivot_kind === "pivot" || t.pivot_kind === "reject" || t.pivot_kind === "steer")
      .slice(-4)
      .map((t) => `[${t.pivot_kind}] ${t.intent_summary}`),
    rejectedClaims: opts.turns.flatMap((t) => safeParseJsonArray<string>(t.rejected_claims_json)).slice(0, 6),
    deliverables: opts.dispatches.slice(-8).map((d): HandoffDeliverableItem => ({
      dispatchId: d.dispatch_id,
      role: d.role,
      modelRef: d.model_ref,
      taskTitle: d.task_title,
      promptAnchor: d.task_prompt_anchor,
      cardPath: d.deliverable_card_path ?? deliverableCardRelPath(d),
      verdict: d.verified_outcome,
    })),
    recentCommits: opts.commits.slice(0, 5).map((c) => `${c.commit_sha.slice(0, 8)} ${c.summary}`),
    verifiedFiles: [...verifiedFiles].slice(0, 10),
    unverifiedFiles: [...unverifiedFiles].slice(0, 10),
    blockers: [...opts.blockers],
    pitfalls: opts.patterns.slice(0, 5).map((p) => p.fix_rule),
    attachments: opts.attachments,
    ...(opts.draftText ? { draftText: opts.draftText } : {}),
    maxEvidenceTokenBudget: 800,
    transplantedForeignSessionId: false,
    freshNativeTrajectory: true,
  }
}

export function stageHandoffBundleInTx(db: Database, homeDir: string, params: StageHandoffParams): StageHandoffResult {
  const project = db.query("SELECT * FROM project WHERE project_id = ?").get(params.projectId) as ProjectRecord | null
  if (!project) throw new ValidationError(`Unknown project_id "${params.projectId}"`, "project_id")

  const now = Date.now()
  const runs = hydrateRunsForProject(db, project.project_id)
  const workstreams = db
    .query("SELECT * FROM workstream WHERE project_id = ? ORDER BY last_active_at DESC")
    .all(project.project_id) as WorkstreamRecord[]
  const loops = db
    .query("SELECT * FROM workflow_loop WHERE project_id = ? ORDER BY started_at DESC")
    .all(project.project_id) as WorkflowLoopRecord[]
  const turns = db
    .query("SELECT * FROM turn_anchor WHERE project_id = ? ORDER BY started_at ASC, turn_seq ASC")
    .all(project.project_id) as TurnAnchorRecord[]
  const dispatches = db
    .query("SELECT * FROM task_dispatch WHERE project_id = ? ORDER BY started_at ASC, turn_seq ASC")
    .all(project.project_id) as TaskDispatchRecord[]
  const commits = db
    .query(
      "SELECT commit_sha, workstream_id, workflow_loop_id, summary, paths_json, trailers_json, committed_at FROM commit_batch WHERE project_id = ? ORDER BY committed_at DESC LIMIT 20",
    )
    .all(project.project_id) as RawCommitBatchRow[]
  const patterns = db
    .query("SELECT fix_rule FROM learned_pattern WHERE project_id = ? ORDER BY last_seen_at DESC LIMIT 5")
    .all(project.project_id) as Array<{ fix_rule: string }>
  const blockers = (
    db
      .query(
        "SELECT summary FROM retrospective_note WHERE project_id = ? AND status = 'active' AND category = 'blocker' ORDER BY updated_at DESC LIMIT 5",
      )
      .all(project.project_id) as Array<{ summary: string }>
  ).map((b) => b.summary)
  const receipts = db
    .query("SELECT outcome, is_stale, covered_paths_sha256_json FROM verification_receipt WHERE project_id = ? ORDER BY completed_at DESC LIMIT 10")
    .all(project.project_id) as Array<{ outcome: string; is_stale: number; covered_paths_sha256_json: string }>

  const sourceRunCandidate = params.sourceRunId ? runs.find((r) => r.run_id === params.sourceRunId) ?? null : null
  const requestedWs =
    (params.workstreamId ? workstreams.find((w) => w.workstream_id === params.workstreamId) : null) ??
    (sourceRunCandidate?.workstream_id ? workstreams.find((w) => w.workstream_id === sourceRunCandidate.workstream_id) : null) ??
    workstreams.find((w) => w.status === "active") ??
    workstreams[0] ??
    null

  let synthesizedWs: WorkstreamRecord | null = null
  let ws: WorkstreamRecord
  if (requestedWs) {
    ws = requestedWs
  } else {
    const branchSlug = slugifyHygieneSegment(project.default_branch || "main", "main")
    const wsSlug = `${slugifyHygieneSegment(project.name, "repo")}-${branchSlug}`.slice(0, 48)
    const wsId = mintWorkstreamId(wsSlug, sha256Hex(`${project.project_id}:${wsSlug}:handoff`).slice(0, 8))
    const stageFromInit = normalizeStage(params.stageFrom)
    synthesizedWs = {
      workstream_id: wsId,
      project_id: project.project_id,
      parent_workstream_id: null,
      slug: wsSlug,
      kind: "feature",
      title: `${project.name} (${project.default_branch || "main"})`,
      external_ref: null,
      current_stage: stageFromInit,
      status: "active",
      assignment_state: "confirmed",
      branch: project.default_branch || "main",
      candidate_workstream_ids_json: JSON.stringify([wsId]),
      staleness_verdict: "VALID",
      conflict_state: "NONE",
      base_commit_sha: project.last_head_sha,
      latest_commit_sha: project.last_head_sha,
      target_modules_json: "[]",
      started_at: now,
      ended_at: null,
      duration_ms: 0,
      last_active_at: now,
      updated_at: now,
    }
    ws = synthesizedWs
  }

  const wsRunIds = new Set(runs.filter((r) => r.workstream_id === ws.workstream_id).map((r) => r.run_id))
  const sourceRun = sourceRunCandidate ?? runs.filter((r) => wsRunIds.has(r.run_id)).at(-1) ?? null
  const sourceLoop =
    (params.sourceLoopId ? loops.find((l) => l.workflow_loop_id === params.sourceLoopId) : null) ??
    loops.find((l) => l.workstream_id === ws.workstream_id) ??
    null

  const wsTurns = turns.filter((t) => wsRunIds.size === 0 || wsRunIds.has(t.run_id))
  const wsDispatches = dispatches.filter((d) => wsRunIds.size === 0 || wsRunIds.has(d.parent_run_id))
  const wsCommits = commits.filter(
    (c) => c.workstream_id === ws.workstream_id || (sourceLoop && c.workflow_loop_id === sourceLoop.workflow_loop_id),
  )

  const callerAttRefs: ObservedAttachmentRef[] = [...(params.attachments ?? [])]
  const historicalAttRefs: ObservedAttachmentRef[] = []
  for (const t of wsTurns) historicalAttRefs.push(...safeParseJsonArray<ObservedAttachmentRef>(t.attachment_refs_json))

  // Strictly validate caller-supplied attachment paths (throws ValidationError -> HTTP 400 on disallowed paths)
  const { rescued: callerRescued } = rescueAttachments(homeDir, project, callerAttRefs, { strict: true })
  const { rescued: historicalRescued } = rescueAttachments(homeDir, project, historicalAttRefs, { strict: false })
  const seenAttSha = new Set<string>()
  const attachments: HandoffAttachmentRef[] = []
  for (const item of [...callerRescued, ...historicalRescued]) {
    if (seenAttSha.has(item.sha256)) continue
    seenAttSha.add(item.sha256)
    attachments.push(item)
  }

  const headSha = params.gitHeadSha ?? wsCommits[0]?.commit_sha ?? project.last_head_sha ?? null
  const stageFrom = (params.stageFrom ?? sourceLoop?.stage ?? ws.current_stage ?? "implement").trim()
  const stageTo = (params.stageTo ?? (stageFrom === "research" ? "implement" : stageFrom === "implement" ? "verify" : "commit")).trim()
  const triggerSignal = params.triggerSignal?.trim() || "COMMIT_STAGE_CLOSED"
  const handoffId = mintHandoffBundleId(
    sha256Hex(`${project.project_id}:${ws.workstream_id}:${headSha ?? "unborn"}:${triggerSignal}:${stageTo}`).slice(0, 12),
  )
  const relPath = path.join("handoffs", handoffId, "MANIFEST.md")

  const cleanGoal = params.goal?.trim() ? scrubPortableText(params.goal.trim(), { allowSecretOnly: true }) : null
  const manifestInputBase = buildHandoffManifestInput({
    homeDir,
    project,
    workstream: ws,
    turns: wsTurns,
    dispatches: wsDispatches,
    commits: wsCommits.length > 0 ? wsCommits : commits.slice(0, 5),
    receipts,
    patterns,
    blockers,
    attachments,
    headSha,
    stageFrom,
    stageTo,
    triggerSignal,
    draftText: params.draftText,
  })
  const manifestInput: HandoffBundleInput = cleanGoal
    ? {
        ...manifestInputBase,
        intentPivots: [`[goal] ${cleanGoal}`, ...(manifestInputBase.intentPivots ?? [])].slice(0, 5),
      }
    : manifestInputBase

  const explicitTargetRunId = params.targetRunId?.trim() || null
  const supersedesRunId = sourceRun?.run_id ?? null
  let successorRun: ExecutionRunRecord | null = null
  let successorRunId: string | null = null
  if (params.createSuccessorRun && !explicitTargetRunId) {
    const targetHarnessId = params.targetHarnessId?.trim() || sourceRun?.harness || "opencode"
    successorRunId = mintRunId(
      "ho",
      sha256Hex(`${project.project_id}:${supersedesRunId ?? ws.workstream_id}:${targetHarnessId}:${now}`).slice(0, 12),
    )
    successorRun = {
      run_id: successorRunId,
      project_id: project.project_id,
      work_unit_id: ws.workstream_id,
      root_run_id: sourceRun?.root_run_id ?? successorRunId,
      parent_run_id: null,
      supersedes_run_id: supersedesRunId,
      depth: sourceRun?.depth ?? 0,
      harness: targetHarnessId,
      driver: "hivemind-handoff",
      mode: "interactive",
      role: sourceRun?.role ?? "primary",
      model_ref: params.modelRef?.trim() || null,
      worktree_id: sourceRun?.worktree_id ?? null,
      title: cleanGoal
        ? `Handoff -> ${targetHarnessId}: ${cleanGoal.slice(0, 80)}`
        : `Handoff -> ${targetHarnessId}`,
      status: "running",
      native_uri: `handoff://${project.project_id}/${successorRunId}`,
      start_head_sha: headSha,
      last_head_sha: headSha,
      step_count: 0,
      tok_in: 0,
      tok_cache_read: 0,
      tok_out: 0,
      started_at: now,
      last_active_at: now,
    }
  }
  const effectiveTargetRunId = explicitTargetRunId ?? successorRunId ?? null

  const bundleRecord: HandoffBundleRecord = {
    handoff_id: handoffId,
    project_id: project.project_id,
    workstream_id: ws.workstream_id,
    source_run_id: sourceRun?.run_id ?? null,
    target_run_id: effectiveTargetRunId,
    source_loop_id: sourceLoop?.workflow_loop_id ?? null,
    target_loop_id: null,
    trigger_signal: triggerSignal,
    stage_from: stageFrom,
    stage_to: stageTo,
    delivery_status: effectiveTargetRunId ? "bound" : "prepared",
    manifest_path: relPath,
    attachments_json: JSON.stringify(attachments),
    git_head_sha: headSha,
    dirty_tree_digest: params.dirtyTreeDigest ?? "",
    created_at: now,
    bound_at: effectiveTargetRunId ? now : null,
    duration_ms: 0,
  }

  let written = { manifestPath: "", relPath, tokens: 0 }
  runImmediate(db, () => {
    if (synthesizedWs) {
      upsertWorkstreamsBatch(db, [synthesizedWs])
    }
    if (successorRun) {
      upsertExecutionRun(db, successorRun)
    }
    upsertHandoffBundle(db, bundleRecord)
    if (sourceLoop) {
      upsertEcosystemEdgesBatch(db, [
        {
          edge_id: mintEcosystemEdgeId(sha256Hex(`${sourceLoop.workflow_loop_id}:${handoffId}:continues_from`).slice(0, 12)),
          src_id: handoffId,
          dst_id: sourceLoop.workflow_loop_id,
          src_kind: "handoff_bundle",
          dst_kind: "workflow_loop",
          edge_kind: "continues_from",
          src_project_id: project.project_id,
          dst_project_id: project.project_id,
          is_tunnel: 0,
          weight: 1,
          confidence: 1,
          evidence_ref: relPath,
          superseded_by_id: null,
          created_at: now,
          updated_at: now,
          valid_from: now,
          valid_to: null,
          duration_ms: 0,
        },
      ])
    }
    const res = writeHandoffManifestView(homeDir, project, handoffId, manifestInput, { maxTokensPerView: 800 })
    written = { manifestPath: res.manifestPath, relPath: res.relPath, tokens: res.tokens }
  })

  return {
    handoffBundle: bundleRecord,
    manifestPath: written.manifestPath,
    relPath: written.relPath,
    tokens: written.tokens,
    attachments,
    successorRunId,
    supersedesRunId: successorRunId ? supersedesRunId : null,
  }
}

export function reassignWorkstreamInTx(
  db: Database,
  _homeDir: string,
  input: { readonly projectId: string; readonly runId: string; readonly workstreamId: string },
): ReassignWorkstreamResult {
  const project = db.query("SELECT * FROM project WHERE project_id = ?").get(input.projectId) as ProjectRecord | null
  if (!project) throw new ValidationError(`Unknown project_id "${input.projectId}"`, "project_id")
  const run = db
    .query("SELECT * FROM execution_run WHERE run_id = ? AND project_id = ?")
    .get(input.runId, input.projectId) as HydratedEngineBRun | null
  if (!run) throw new ValidationError(`Unknown run_id "${input.runId}" for project ${input.projectId}`, "run_id")
  const ws = db
    .query("SELECT * FROM workstream WHERE workstream_id = ? AND project_id = ?")
    .get(input.workstreamId, input.projectId) as WorkstreamRecord | null
  if (!ws) throw new ValidationError(`Unknown workstream_id "${input.workstreamId}" for project ${input.projectId}`, "workstream_id")

  const now = Date.now()
  const canonicalNs = `${slugifyHygieneSegment(project.name, "project")}/${slugifyHygieneSegment(ws.slug, "workstream")}/${ws.current_stage}#01`
  let updatedLoops = 0
  let updatedCommits = 0
  let updatedReceipts = 0

  runImmediate(db, () => {
    db.query(
      "UPDATE execution_run SET workstream_id = ?, assignment_state = 'confirmed', candidate_workstream_ids_json = ?, canonical_namespace = ? WHERE run_id = ?",
    ).run(ws.workstream_id, JSON.stringify([ws.workstream_id]), canonicalNs, run.run_id)
    db.query("UPDATE execution_run SET workstream_id = ?, assignment_state = 'confirmed', candidate_workstream_ids_json = ? WHERE root_run_id = ? AND project_id = ?").run(
      ws.workstream_id,
      JSON.stringify([ws.workstream_id]),
      run.root_run_id || run.run_id,
      input.projectId,
    )
    updatedLoops = Number(
      db
        .query("UPDATE workflow_loop SET workstream_id = ?, updated_at = ? WHERE primary_run_id = ? AND project_id = ?")
        .run(ws.workstream_id, now, run.run_id, input.projectId).changes ?? 0,
    )
    updatedCommits = Number(
      db
        .query("UPDATE commit_batch SET workstream_id = ? WHERE attributed_run_id = ? AND project_id = ?")
        .run(ws.workstream_id, run.run_id, input.projectId).changes ?? 0,
    )
    updatedReceipts = Number(
      db
        .query("UPDATE verification_receipt SET workstream_id = ? WHERE run_id = ? AND project_id = ?")
        .run(ws.workstream_id, run.run_id, input.projectId).changes ?? 0,
    )
    db.query("UPDATE workstream SET last_active_at = ?, updated_at = ? WHERE workstream_id = ?").run(now, now, ws.workstream_id)
    propagateEcosystemStaleness(db, { projectId: input.projectId, currentHeadSha: project.last_head_sha, respectRejectPivots: true, persist: true })
  })

  return {
    ok: true,
    project_id: input.projectId,
    run_id: run.run_id,
    workstream_id: ws.workstream_id,
    canonical_namespace: canonicalNs,
    assignment_state: "confirmed",
    updated_loops: updatedLoops,
    updated_commits: updatedCommits,
    updated_receipts: updatedReceipts,
  }
}
