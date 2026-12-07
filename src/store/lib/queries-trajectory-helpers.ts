import type { Database } from "bun:sqlite"
import path from "node:path"
import {
  MAX_FUTURE_EPOCH_SKEW_MS,
  MIN_VALID_EPOCH_MS,
  clampLifecycleSpan,
  classifyHumanStatusTone,
  evaluateReceiptHealth,
  formatReceiptHealthBadgeHuman,
  formatTrajectoryEdgeLabel,
  isHumanTopLevelSession,
  normalizeRepoPath,
  sanitizeHumanMarkdown,
  sanitizeHumanText,
  scrubPortableText,
  type AssignmentState,
  type BlankSessionPulse,
  type CommitBatchRecord,
  type DevelopmentStage,
  type ExecutionRunRecord,
  type ModuleNodeRecord,
  type ProjectRecord,
  type RecentHumanSessionSummary,
  type RelatedCrossHarnessRun,
  type TrajectoryEdgeKind,
  type VerificationReceiptRecord,
  type WorktreeRecord,
} from "../../core/index.ts"
import { hydrateCommitBatchCompat, hydrateReceiptCompat, hydrateRunCompat, queryModuleHierarchy } from "./queries-atlas.ts"
import type { TurnAnchorRecord, WorkflowLoopRecord, WorkstreamRecord } from "./queries-artifacts.ts"
import { readSafeContainedTextFile, resolveProjectViewDirName, tryRealpath } from "./safe-read.ts"
import { resolveHivemindHome } from "./wal.ts"

export interface RecentHumanSessionsQueryOptions {
  readonly projectId?: string
  readonly canonicalRoot?: string
  readonly query?: string
  readonly branch?: string
  readonly moduleId?: string
  readonly stage?: DevelopmentStage | string
  readonly status?: string
  readonly harness?: string
  readonly limit?: number
  readonly nowMs?: number
}

export interface RawForeignLinkRow {
  readonly host_run_id: string
  readonly foreign_run_id: string
  readonly foreign_harness: string
  readonly bridge_kind: string
  readonly last_verified_at: number
}

export type WorktreeRow = WorktreeRecord & {
  readonly is_primary?: number
}

export interface RawRunRow extends Record<string, unknown> {
  readonly run_id: string
  readonly workstream_id: string | null
  readonly workflow_loop_id: string | null
  readonly assignment_state: AssignmentState
  readonly candidate_workstream_ids_json: string
  readonly created_at: number
  readonly active_started_at: number
  readonly completed_at: number | null
  readonly duration_ms: number
  readonly last_event_at: number
  readonly end_head_sha: string | null
}

const TICKET_REF_RE = /\b(?:[A-Z]{1,6}\d{0,3}-\d{1,4}|#\d{1,6})\b/g
const MAX_CARD_READ_BYTES = 4096
export const MAX_TEXT_PREVIEW_CHARS = 900

export function parseJsonStringArray(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : []
  } catch {
    // intentional: malformed JSON metadata falls back to empty array
    return []
  }
}

function parseTrailerTickets(rawJson: string | null | undefined): string[] {
  if (!rawJson) return []
  const found: string[] = []
  try {
    const parsed = JSON.parse(rawJson)
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (/^(?:ticket|issue|refs?)$/i.test(k) && typeof v === "string") {
          for (const m of v.matchAll(TICKET_REF_RE)) found.push(m[0])
        }
      }
    }
  } catch {
    // intentional: malformed trailers_json falls back to empty match
  }
  return found
}

export function trimPreview(raw: string | null | undefined, maxChars = MAX_TEXT_PREVIEW_CHARS): string {
  if (!raw) return ""
  const scrubbed = scrubPortableText(raw, { allowSecretOnly: true })
  const clean = sanitizeHumanMarkdown(scrubbed)
  if (!clean) return ""
  return clean.length <= maxChars ? clean : `${clean.slice(0, maxChars - 1).trimEnd()}…`
}

export function extractOpenCodeSessionId(nativeUri: string | null | undefined): string | null {
  if (!nativeUri) return null
  const prefix = "opencode://session/"
  return nativeUri.startsWith(prefix) ? nativeUri.slice(prefix.length).trim() || null : null
}

export function extractSessionIdFromUri(nativeUri: string | null | undefined, fallbackRunId: string): string {
  if (!nativeUri) return fallbackRunId
  const oc = extractOpenCodeSessionId(nativeUri)
  if (oc) return oc
  const slashIdx = nativeUri.lastIndexOf("/")
  if (slashIdx >= 0 && slashIdx < nativeUri.length - 1) return nativeUri.slice(slashIdx + 1)
  return nativeUri.trim() || fallbackRunId
}

export function resolveProjectForTrajectory(
  db: Database,
  projectId?: string,
  canonicalRoot?: string,
): ProjectRecord | null {
  const trimmedId = projectId?.trim() ?? ""
  const trimmedRoot = canonicalRoot?.trim() ?? ""
  if (trimmedId) {
    const row = db.query("SELECT * FROM project WHERE project_id = ?").get(trimmedId) as ProjectRecord | null
    if (row) return row
  }
  if (trimmedRoot) {
    const clean = trimmedRoot.replace(/\/+$/, "") || "/"
    const row = db
      .query("SELECT * FROM project WHERE canonical_root = ? OR canonical_root = ?")
      .get(trimmedRoot, clean) as ProjectRecord | null
    if (row) return row
    const realRaw = tryRealpath(clean)
    const real = realRaw ? realRaw.replace(/\/+$/, "") || "/" : null
    if (real && real !== clean && real !== trimmedRoot) {
      const realRow = db.query("SELECT * FROM project WHERE canonical_root = ?").get(real) as ProjectRecord | null
      if (realRow) return realRow
    }
  }
  if (trimmedId || trimmedRoot) return null
  return (db.query("SELECT * FROM project ORDER BY updated_at DESC LIMIT 1").get() as ProjectRecord | null) ?? null
}

export function safeReadDeliverableCardSummary(
  cardPath: string | null,
  project: ProjectRecord,
  homeDir?: string,
): string {
  const trimmed = cardPath?.trim() ?? ""
  if (!trimmed) return ""
  const resolvedHome = resolveHivemindHome(homeDir)
  const viewDirName = resolveProjectViewDirName(project)
  const projectViewDir = path.join(resolvedHome, "projects", viewDirName)
  const deliverablesDir = path.join(projectViewDir, "deliverables")
  const roots = [deliverablesDir]
  const candidates: string[] = []
  if (path.isAbsolute(trimmed)) {
    candidates.push(trimmed)
  } else {
    const norm = trimmed.replaceAll("\\", "/").replace(/^\.\//, "")
    if (norm.startsWith("deliverables/")) {
      candidates.push(path.resolve(projectViewDir, norm))
    } else {
      candidates.push(path.resolve(deliverablesDir, norm))
      candidates.push(path.resolve(path.join(resolvedHome, "projects"), norm))
      candidates.push(path.resolve(resolvedHome, norm))
    }
  }
  const raw = readSafeContainedTextFile(candidates, roots, MAX_CARD_READ_BYTES)
  if (!raw) return ""
  return trimPreview(raw, 600)
}

export function queryInBatches<T>(
  db: Database,
  ids: readonly string[],
  buildSql: (placeholders: string) => string,
  prefixParams: readonly (string | number)[] = [],
  suffixParams: readonly (string | number)[] = [],
): T[] {
  if (ids.length === 0) return []
  const unique = [...new Set(ids)]
  const out: T[] = []
  for (let i = 0; i < unique.length; i += 200) {
    const chunk = unique.slice(i, i + 200)
    const placeholders = chunk.map(() => "?").join(", ")
    const stmt = db.prepare(buildSql(placeholders))
    try {
      out.push(...(stmt.all(...prefixParams, ...chunk, ...suffixParams) as T[]))
    } finally {
      stmt.finalize()
    }
  }
  return out
}

function validReceiptTimestamp(rcpt: VerificationReceiptRecord, nowMs: number): number {
  const maxAllowed = nowMs + MAX_FUTURE_EPOCH_SKEW_MS
  const completed = rcpt.completed_at ?? rcpt.executed_at ?? 0
  if (Number.isFinite(completed) && completed >= MIN_VALID_EPOCH_MS && completed <= maxAllowed) {
    return Math.trunc(completed)
  }
  const started = rcpt.started_at ?? 0
  if (Number.isFinite(started) && started >= MIN_VALID_EPOCH_MS && started <= maxAllowed) {
    return Math.trunc(started)
  }
  return 0
}

export function buildBlankPulse(
  db: Database,
  project: ProjectRecord,
  worktrees: readonly WorktreeRow[],
  nowMs = Date.now(),
): BlankSessionPulse {
  const primaryWt = worktrees.find((w) => w.is_primary === 1) ?? worktrees[0] ?? null
  const headSha = primaryWt?.head_sha ?? project.last_head_sha ?? null
  const materialDirtyCount = worktrees.reduce((sum, w) => sum + (w.material_dirty_count ?? 0), 0)
  const activeRunRow = db
    .query(
      "SELECT COUNT(*) AS cnt FROM execution_run WHERE project_id = ? AND depth = 0 AND status IN ('running', 'waiting_human', 'compacting')",
    )
    .get(project.project_id) as { cnt?: number } | null
  const recentReceiptRows = db
    .query("SELECT * FROM verification_receipt WHERE project_id = ? ORDER BY completed_at DESC LIMIT 50")
    .all(project.project_id) as Record<string, unknown>[]
  const recentReceipts = recentReceiptRows.map((row) => {
    const rcpt = hydrateReceiptCompat(row)
    const ts = validReceiptTimestamp(rcpt, nowMs)
    return { ...rcpt, completed_at: ts, executed_at: ts }
  })
  const health =
    recentReceipts.length > 0
      ? evaluateReceiptHealth(recentReceipts, headSha ?? "", primaryWt?.tree_digest ?? "")
      : null
  const verificationLabel = formatReceiptHealthBadgeHuman(health, headSha)
  return {
    repoName: project.name,
    branch: primaryWt?.branch ?? project.default_branch ?? null,
    headSha,
    shortSha: headSha ? headSha.slice(0, 7) : null,
    verificationLabel,
    verificationTone: classifyHumanStatusTone(verificationLabel),
    materialDirtyCount,
    activeRunCount: Number(activeRunRow?.cnt ?? 0),
  }
}

function resolveModuleScope(
  files: readonly string[],
  modules: readonly ModuleNodeRecord[],
  wsTargetModules: readonly string[],
): string | null {
  const specific = modules.filter((m) => m.root_path !== ".").sort((a, b) => b.root_path.length - a.root_path.length)
  const counts = new Map<string, number>()
  for (const file of files) {
    const hit = specific.find((m) => file === m.root_path || file.startsWith(`${m.root_path.replace(/\/+$/, "")}/`))
    if (hit) counts.set(hit.root_path, (counts.get(hit.root_path) ?? 0) + 1)
  }
  if (counts.size > 0) {
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]![0]
  }
  return wsTargetModules.find((m) => m.trim().length > 0) ?? modules[0]?.root_path ?? null
}

export function collectRunFileMap(
  db: Database,
  projectId: string,
  canonicalRoot: string,
  runIds: readonly string[],
): {
  readonly filesByRun: Map<string, Set<string>>
  readonly commitsByRun: Map<string, CommitBatchRecord[]>
} {
  const filesByRun = new Map<string, Set<string>>()
  const commitsByRun = new Map<string, CommitBatchRecord[]>()
  const addFile = (rid: string, rawPath: string) => {
    const norm = normalizeRepoPath(rawPath, canonicalRoot)
    if (!norm) return
    let set = filesByRun.get(rid)
    if (!set) {
      set = new Set<string>()
      filesByRun.set(rid, set)
    }
    set.add(norm)
  }

  const rawCommits = queryInBatches<Record<string, unknown>>(
    db,
    runIds,
    (ph) => `SELECT * FROM commit_batch WHERE attributed_run_id IN (${ph}) AND +project_id = ?`,
    [],
    [projectId],
  )
  const runIdsByCommitSha = new Map<string, Set<string>>()
  for (const row of rawCommits) {
    const cb = hydrateCommitBatchCompat(row)
    if (!cb.attributed_run_id) continue
    const list = commitsByRun.get(cb.attributed_run_id) ?? []
    list.push(cb)
    commitsByRun.set(cb.attributed_run_id, list)
    let shaOwners = runIdsByCommitSha.get(cb.commit_sha)
    if (!shaOwners) {
      shaOwners = new Set<string>()
      runIdsByCommitSha.set(cb.commit_sha, shaOwners)
    }
    shaOwners.add(cb.attributed_run_id)
    for (const p of parseJsonStringArray(cb.paths_json)) addFile(cb.attributed_run_id, p)
  }
  for (const list of commitsByRun.values()) {
    list.sort((a, b) => b.committed_at - a.committed_at)
  }

  if (runIdsByCommitSha.size > 0) {
    const fileEvents = queryInBatches<{ commit_sha: string; rel_path: string; op: string }>(
      db,
      [...runIdsByCommitSha.keys()],
      (ph) => `SELECT commit_sha, rel_path, op FROM git_file_event WHERE project_id = ? AND commit_sha IN (${ph})`,
      [projectId],
    )
    for (const fe of fileEvents) {
      for (const rid of runIdsByCommitSha.get(fe.commit_sha) ?? []) addFile(rid, fe.rel_path)
    }
  }

  const deltas = queryInBatches<{ attributing_run_id: string; rel_path: string }>(
    db,
    runIds,
    (ph) =>
      `SELECT d.attributing_run_id, d.rel_path FROM working_tree_delta d
       JOIN worktree w ON w.worktree_id = d.worktree_id
       WHERE w.project_id = ? AND d.materiality != 'noise' AND d.attributing_run_id IN (${ph})`,
    [projectId],
  )
  for (const d of deltas) addFile(d.attributing_run_id, d.rel_path)

  const dispatches = queryInBatches<{ parent_run_id: string; child_run_id: string | null; scope_paths_json: string }>(
    db,
    runIds,
    (ph) => `SELECT parent_run_id, child_run_id, scope_paths_json FROM task_dispatch WHERE parent_run_id IN (${ph})`,
  )
  for (const td of dispatches) {
    for (const p of parseJsonStringArray(td.scope_paths_json)) {
      addFile(td.parent_run_id, p)
      if (td.child_run_id) addFile(td.child_run_id, p)
    }
  }

  const epochs = queryInBatches<{ run_id: string; touched_paths_json: string }>(
    db,
    runIds,
    (ph) => `SELECT run_id, touched_paths_json FROM compaction_epoch WHERE run_id IN (${ph})`,
  )
  for (const ep of epochs) {
    for (const p of parseJsonStringArray(ep.touched_paths_json)) addFile(ep.run_id, p)
  }

  return { filesByRun, commitsByRun }
}

export interface SessionActivitySignals {
  readonly turnCount: number
  readonly commitCount: number
  readonly subagentCount: number
  readonly touchedFileCount: number
  readonly hasRunReceipt: boolean
}

export function hasObservedSessionActivity(signals: SessionActivitySignals): boolean {
  return (
    signals.turnCount > 0 ||
    signals.commitCount > 0 ||
    signals.subagentCount > 0 ||
    signals.touchedFileCount > 0 ||
    signals.hasRunReceipt
  )
}

export function queryRecentHumanSessionsFromDb(
  db: Database | null,
  options: RecentHumanSessionsQueryOptions = {},
): RecentHumanSessionSummary[] {
  if (!db) return []
  const project = resolveProjectForTrajectory(db, options.projectId, options.canonicalRoot)
  if (!project) return []

  const pid = project.project_id
  const nowMs = options.nowMs ?? Date.now()
  const limit = Math.max(1, Math.min(100, Math.trunc(options.limit ?? 20)))
  const rawRuns = db
    .query("SELECT * FROM execution_run WHERE project_id = ? AND depth = 0 AND parent_run_id IS NULL ORDER BY last_event_at DESC LIMIT 200")
    .all(pid) as RawRunRow[]
  if (rawRuns.length === 0) return []

  const runById = new Map<string, ExecutionRunRecord>(rawRuns.map((r) => [r.run_id, hydrateRunCompat(r)]))
  const links = db
    .query("SELECT host_run_id, foreign_run_id, foreign_harness, bridge_kind, last_verified_at FROM foreign_run_link WHERE project_id = ? AND valid_to IS NULL ORDER BY last_verified_at DESC")
    .all(pid) as RawForeignLinkRow[]
  const foreignByHost = new Map<string, RawForeignLinkRow>()
  const collapsedForeignIds = new Set<string>()
  for (const link of links) {
    if (runById.has(link.host_run_id) && !foreignByHost.has(link.host_run_id)) {
      foreignByHost.set(link.host_run_id, link)
      collapsedForeignIds.add(link.foreign_run_id)
    }
  }

  const rootRuns = rawRuns.filter((r) => !collapsedForeignIds.has(r.run_id))
  const allRelevantRunIds = [
    ...rootRuns.map((r) => r.run_id),
    ...[...foreignByHost.values()].map((l) => l.foreign_run_id),
  ]

  const turns = queryInBatches<TurnAnchorRecord>(
    db,
    allRelevantRunIds,
    (ph) => `SELECT * FROM turn_anchor WHERE run_id IN (${ph})`,
  )
  const turnsByRun = new Map<string, TurnAnchorRecord[]>()
  for (const t of turns) {
    const arr = turnsByRun.get(t.run_id) ?? []
    arr.push(t)
    turnsByRun.set(t.run_id, arr)
  }
  for (const arr of turnsByRun.values()) arr.sort((a, b) => a.turn_seq - b.turn_seq)

  const dispatchRows = queryInBatches<{ parent_run_id: string; child_run_id: string | null }>(
    db,
    allRelevantRunIds,
    (ph) => `SELECT parent_run_id, child_run_id FROM task_dispatch WHERE parent_run_id IN (${ph})`,
  )
  const subCountByParent = new Map<string, number>()
  const childRunIds: string[] = []
  const childrenByParent = new Map<string, Set<string>>()
  for (const td of dispatchRows) {
    subCountByParent.set(td.parent_run_id, (subCountByParent.get(td.parent_run_id) ?? 0) + 1)
    if (td.child_run_id) {
      childRunIds.push(td.child_run_id)
      let set = childrenByParent.get(td.parent_run_id)
      if (!set) {
        set = new Set<string>()
        childrenByParent.set(td.parent_run_id, set)
      }
      set.add(td.child_run_id)
    }
  }

  const { filesByRun, commitsByRun } = collectRunFileMap(db, pid, project.canonical_root, [...allRelevantRunIds, ...childRunIds])
  const wsById = new Map((db.query("SELECT * FROM workstream WHERE project_id = ?").all(pid) as WorkstreamRecord[]).map((w) => [w.workstream_id, w]))
  const worktrees = db.query("SELECT * FROM worktree WHERE project_id = ?").all(pid) as WorktreeRow[]
  const wtById = new Map(worktrees.map((w) => [w.worktree_id, w]))
  const primaryWt = worktrees.find((w) => w.is_primary === 1) ?? worktrees[0] ?? null
  const modules = queryModuleHierarchy(db, pid, false)
  const loopById = new Map((db.query("SELECT * FROM workflow_loop WHERE project_id = ?").all(pid) as WorkflowLoopRecord[]).map((l) => [l.workflow_loop_id, l]))

  const rawReceipts = db
    .query("SELECT * FROM verification_receipt WHERE project_id = ? ORDER BY completed_at DESC LIMIT 200")
    .all(pid) as Record<string, unknown>[]
  const latestReceiptByRun = new Map<string, { readonly rcpt: VerificationReceiptRecord; readonly ts: number }>()
  const latestReceiptByWs = new Map<string, { readonly rcpt: VerificationReceiptRecord; readonly ts: number }>()
  for (const row of rawReceipts) {
    const rcpt = hydrateReceiptCompat(row)
    const ts = validReceiptTimestamp(rcpt, nowMs)
    if (rcpt.run_id) {
      const prev = latestReceiptByRun.get(rcpt.run_id)
      if (!prev || ts > prev.ts || (ts === prev.ts && rcpt.receipt_id > prev.rcpt.receipt_id)) {
        latestReceiptByRun.set(rcpt.run_id, { rcpt, ts })
      }
    }
    if (rcpt.work_unit_id) {
      const prev = latestReceiptByWs.get(rcpt.work_unit_id)
      if (!prev || ts > prev.ts || (ts === prev.ts && rcpt.receipt_id > prev.rcpt.receipt_id)) {
        latestReceiptByWs.set(rcpt.work_unit_id, { rcpt, ts })
      }
    }
  }

  const qLower = options.query?.trim().toLowerCase() || ""
  const branchFilter = options.branch?.trim().toLowerCase() || ""
  const moduleFilter = options.moduleId?.trim().toLowerCase() || ""
  const targetMod = moduleFilter ? (modules.find((m) => m.module_id.toLowerCase() === moduleFilter) ?? null) : null
  const targetModRoot = targetMod ? targetMod.root_path.replace(/\/+$/, "").toLowerCase() : null
  const stageFilter = options.stage?.trim().toLowerCase() || ""
  const statusFilter = options.status?.trim().toLowerCase() || ""
  const harnessFilter = options.harness?.trim().toLowerCase() || ""

  const summaries: RecentHumanSessionSummary[] = []
  for (const raw of rootRuns) {
    const run = runById.get(raw.run_id)!
    const bridge = foreignByHost.get(run.run_id)
    const foreignRun = bridge ? runById.get(bridge.foreign_run_id) : undefined
    const partnerIds = bridge ? [run.run_id, bridge.foreign_run_id] : [run.run_id]
    const hostTurns = turnsByRun.get(run.run_id) ?? []
    const foreignTurns = bridge ? (turnsByRun.get(bridge.foreign_run_id) ?? []) : []
    const effectiveTurns = hostTurns.length > 0 ? hostTurns : foreignTurns
    const firstTurn = effectiveTurns[0] ?? null
    const lastTurn = effectiveTurns[effectiveTurns.length - 1] ?? null

    if (!isHumanTopLevelSession({ depth: run.depth, parent_run_id: run.parent_run_id, role: run.role, title: run.title, promptText: firstTurn?.intent_summary ?? null, harness: run.harness })) {
      continue
    }

    const ws = raw.workstream_id ? (wsById.get(raw.workstream_id) ?? null) : null
    const wt = run.worktree_id ? (wtById.get(run.worktree_id) ?? null) : null
    const loop = raw.workflow_loop_id ? (loopById.get(raw.workflow_loop_id) ?? null) : null

    const touchedSet = new Set<string>()
    const commits: CommitBatchRecord[] = []
    let subagentCount = 0
    let hasRunReceipt = false
    for (const rid of partnerIds) {
      subagentCount += subCountByParent.get(rid) ?? 0
      if (latestReceiptByRun.has(rid)) hasRunReceipt = true
      for (const f of filesByRun.get(rid) ?? []) touchedSet.add(f)
      commits.push(...(commitsByRun.get(rid) ?? []))
      for (const childId of childrenByParent.get(rid) ?? []) {
        if (latestReceiptByRun.has(childId)) hasRunReceipt = true
        for (const f of filesByRun.get(childId) ?? []) touchedSet.add(f)
        commits.push(...(commitsByRun.get(childId) ?? []))
      }
    }

    if (
      !hasObservedSessionActivity({
        turnCount: effectiveTurns.length,
        commitCount: commits.length,
        subagentCount,
        touchedFileCount: touchedSet.size,
        hasRunReceipt,
      })
    ) {
      continue
    }

    const touchedFiles = [...touchedSet].slice(0, 24)
    const moduleScope = resolveModuleScope(touchedFiles, modules, parseJsonStringArray(ws?.target_modules_json))
    const branch = wt?.branch ?? ws?.branch ?? primaryWt?.branch ?? project.default_branch ?? null
    const headSha = raw.end_head_sha ?? run.start_head_sha ?? project.last_head_sha ?? null
    const stage: DevelopmentStage = ws?.current_stage ?? loop?.stage ?? "intake"

    const ticketSet = new Set<string>()
    if (ws?.external_ref) for (const m of ws.external_ref.matchAll(TICKET_REF_RE)) ticketSet.add(m[0])
    for (const cb of commits) for (const t of parseTrailerTickets(cb.trailers_json)) ticketSet.add(t)

    const rcpt =
      latestReceiptByRun.get(run.run_id)?.rcpt ??
      (bridge ? latestReceiptByRun.get(bridge.foreign_run_id)?.rcpt : undefined) ??
      (ws ? latestReceiptByWs.get(ws.workstream_id)?.rcpt : undefined) ??
      null
    const verificationStatus = formatReceiptHealthBadgeHuman(
      rcpt ? { ...rcpt, freshness: rcpt.freshness_state } : null,
      headSha,
    )
    const span = clampLifecycleSpan({
      startedAt: raw.active_started_at || raw.created_at,
      endedAt: raw.completed_at,
      fallbackMs: raw.last_event_at || nowMs,
      nowMs,
    })

    const item: RecentHumanSessionSummary = {
      runId: run.run_id,
      sessionId: extractSessionIdFromUri(run.native_uri, run.run_id),
      opencodeSessionId: extractOpenCodeSessionId(run.native_uri),
      title: sanitizeHumanText(run.title, run.run_id),
      harness: bridge && run.harness === "opencode" ? bridge.foreign_harness : run.harness,
      modelRef: run.model_ref ?? foreignRun?.model_ref ?? null,
      branch,
      headSha,
      moduleScope,
      stage,
      workstreamId: ws?.workstream_id ?? null,
      workstreamTitle: ws ? sanitizeHumanText(ws.title, ws.slug) : null,
      tickets: [...ticketSet].slice(0, 8),
      verificationStatus,
      verificationTone: classifyHumanStatusTone(verificationStatus),
      status: run.status,
      startedAt: span.startedAt,
      endedAt: span.endedAt,
      durationMs: span.durationMs,
      turnCount: effectiveTurns.length,
      subagentCount,
      commitCount: commits.length,
      summary: trimPreview(lastTurn?.assistant_outcome_summary || foreignTurns[foreignTurns.length - 1]?.assistant_outcome_summary || firstTurn?.intent_summary || run.title, 240),
      touchedFiles,
    }

    if (branchFilter && (item.branch ?? "").toLowerCase() !== branchFilter) continue
    if (stageFilter && item.stage.toLowerCase() !== stageFilter) continue
    if (harnessFilter && item.harness.toLowerCase() !== harnessFilter) continue
    if (statusFilter && item.status.toLowerCase() !== statusFilter && !item.verificationStatus.toLowerCase().includes(statusFilter)) continue
    if (moduleFilter) {
      const matchesPrefix = (file: string, prefix: string): boolean => {
        const f = file.toLowerCase()
        return prefix === "." ? f.length > 0 : f === prefix || f.startsWith(`${prefix}/`)
      }
      const modMatch =
        (item.moduleScope ?? "").toLowerCase() === moduleFilter ||
        (targetModRoot !== null && (item.moduleScope ?? "").toLowerCase() === targetModRoot) ||
        item.touchedFiles.some(
          (f) => matchesPrefix(f, moduleFilter) || (targetModRoot !== null && matchesPrefix(f, targetModRoot)),
        )
      if (!modMatch) continue
    }
    if (qLower) {
      const hay = [item.title, item.summary, item.workstreamTitle ?? "", item.branch ?? "", item.moduleScope ?? "", item.harness, ...item.tickets, ...item.touchedFiles].join(" ").toLowerCase()
      if (!hay.includes(qLower)) continue
    }

    summaries.push(item)
    if (summaries.length >= limit) break
  }

  return summaries
}

export function mineRelatedCrossHarnessRuns(
  db: Database,
  input: {
    readonly project: ProjectRecord
    readonly anchorRunIds: readonly string[]
    readonly allSessionRunIds: ReadonlySet<string>
    readonly loopIds: readonly string[]
    readonly workstreamId: string | null
    readonly branch: string | null
    readonly sessionFiles: ReadonlySet<string>
    readonly maxRelated: number
    readonly nowMs?: number
  },
): RelatedCrossHarnessRun[] {
  const pid = input.project.project_id
  const nowMs = input.nowMs ?? Date.now()
  const recentRoots = db
    .query("SELECT * FROM execution_run WHERE project_id = ? AND depth = 0 AND parent_run_id IS NULL ORDER BY last_event_at DESC LIMIT 150")
    .all(pid) as RawRunRow[]
  const candidates = recentRoots.filter((r) => !input.allSessionRunIds.has(r.run_id))
  if (candidates.length === 0) return []

  const candidateById = new Map(candidates.map((c) => [c.run_id, c]))
  const links = db
    .query("SELECT host_run_id, foreign_run_id, foreign_harness, bridge_kind, last_verified_at FROM foreign_run_link WHERE project_id = ? AND valid_to IS NULL ORDER BY last_verified_at DESC")
    .all(pid) as RawForeignLinkRow[]
  const foreignBridgeByHost = new Map<string, RawForeignLinkRow>()
  const collapsedForeign = new Set<string>()
  const extraBridgeRunIds = new Set<string>()
  for (const l of links) {
    if (input.anchorRunIds.includes(l.host_run_id) && !input.allSessionRunIds.has(l.foreign_run_id)) extraBridgeRunIds.add(l.foreign_run_id)
    else if (input.anchorRunIds.includes(l.foreign_run_id) && !input.allSessionRunIds.has(l.host_run_id)) extraBridgeRunIds.add(l.host_run_id)
    else if (!input.allSessionRunIds.has(l.host_run_id) && candidateById.has(l.host_run_id) && !foreignBridgeByHost.has(l.host_run_id)) {
      foreignBridgeByHost.set(l.host_run_id, l)
      collapsedForeign.add(l.foreign_run_id)
    }
  }

  const missingForeignIds = [...foreignBridgeByHost.values()]
    .map((l) => l.foreign_run_id)
    .filter((id) => !candidateById.has(id))
  const extraForeignById = new Map(
    queryInBatches<RawRunRow>(db, missingForeignIds, (ph) => `SELECT * FROM execution_run WHERE run_id IN (${ph})`).map((r) => [r.run_id, r]),
  )
  const candRootIds = [...new Set([...candidates.map((c) => c.run_id), ...[...foreignBridgeByHost.values()].map((l) => l.foreign_run_id)])]
  const candChildRows = queryInBatches<{ run_id: string; root_run_id: string }>(
    db,
    candRootIds,
    (ph) => `SELECT run_id, root_run_id FROM execution_run WHERE root_run_id IN (${ph}) AND depth > 0 AND +project_id = ?`,
    [],
    [pid],
  )
  const childIdsByRoot = new Map<string, string[]>()
  for (const row of candChildRows) {
    const arr = childIdsByRoot.get(row.root_run_id) ?? []
    arr.push(row.run_id)
    childIdsByRoot.set(row.root_run_id, arr)
  }

  const { filesByRun } = collectRunFileMap(db, pid, input.project.canonical_root, [
    ...candRootIds,
    ...candChildRows.map((r) => r.run_id),
  ])
  const sessionArtifactIds = new Set<string>()
  const edgeSeeds = [...input.anchorRunIds, ...(input.workstreamId ? [input.workstreamId] : []), ...input.loopIds]
  for (const e of queryInBatches<{ dst_id: string; dst_kind: string }>(db, edgeSeeds, (ph) => `SELECT dst_id, dst_kind FROM ecosystem_edge WHERE src_id IN (${ph}) AND valid_to IS NULL`)) {
    if (e.dst_kind === "living_artifact" || e.dst_id.startsWith("art_")) sessionArtifactIds.add(e.dst_id)
  }
  for (const e of queryInBatches<{ src_id: string; src_kind: string }>(db, edgeSeeds, (ph) => `SELECT src_id, src_kind FROM ecosystem_edge WHERE dst_id IN (${ph}) AND valid_to IS NULL`)) {
    if (e.src_kind === "living_artifact" || e.src_id.startsWith("art_")) sessionArtifactIds.add(e.src_id)
  }

  const candArtMap = new Map<string, Set<string>>()
  const artPathById = new Map<string, string>()
  const addCandArt = (entityId: string, artId: string) => {
    if (input.allSessionRunIds.has(entityId)) return
    let set = candArtMap.get(entityId)
    if (!set) {
      set = new Set<string>()
      candArtMap.set(entityId, set)
    }
    set.add(artId)
  }
  if (sessionArtifactIds.size > 0) {
    const artIds = [...sessionArtifactIds]
    for (const e of queryInBatches<{ src_id: string; dst_id: string }>(db, artIds, (ph) => `SELECT src_id, dst_id FROM ecosystem_edge WHERE dst_id IN (${ph}) AND valid_to IS NULL`)) {
      addCandArt(e.src_id, e.dst_id)
    }
    for (const e of queryInBatches<{ src_id: string; dst_id: string }>(db, artIds, (ph) => `SELECT src_id, dst_id FROM ecosystem_edge WHERE src_id IN (${ph}) AND valid_to IS NULL`)) {
      addCandArt(e.dst_id, e.src_id)
    }
    for (const a of queryInBatches<{ artifact_id: string; rel_path: string }>(db, artIds, (ph) => `SELECT artifact_id, rel_path FROM living_artifact WHERE artifact_id IN (${ph})`)) {
      artPathById.set(a.artifact_id, a.rel_path)
    }
  }

  const wtBranchById = new Map((db.query("SELECT worktree_id, branch FROM worktree WHERE project_id = ?").all(pid) as Array<{ worktree_id: string; branch: string | null }>).map((w) => [w.worktree_id, w.branch]))
  const wsById = new Map((db.query("SELECT workstream_id, slug, branch FROM workstream WHERE project_id = ?").all(pid) as Array<{ workstream_id: string; slug: string; branch: string | null }>).map((w) => [w.workstream_id, w]))

  const ranked: Array<{ readonly priority: number; readonly item: RelatedCrossHarnessRun }> = []
  for (const raw of candidates) {
    if (collapsedForeign.has(raw.run_id) && !extraBridgeRunIds.has(raw.run_id)) continue
    const run = hydrateRunCompat(raw)
    const isBridge = extraBridgeRunIds.has(run.run_id)
    if (!isBridge && !isHumanTopLevelSession({ depth: run.depth, parent_run_id: run.parent_run_id, role: run.role, title: run.title, harness: run.harness })) continue

    const bridge = foreignBridgeByHost.get(run.run_id)
    const foreignRaw = bridge ? (candidateById.get(bridge.foreign_run_id) ?? extraForeignById.get(bridge.foreign_run_id)) : undefined
    const foreignRun = foreignRaw ? hydrateRunCompat(foreignRaw) : null
    const effectiveHarness = bridge && run.harness === "opencode" ? bridge.foreign_harness : run.harness
    const effectiveModelRef = run.model_ref ?? foreignRun?.model_ref ?? null
    const memberIds = [run.run_id, ...(bridge ? [bridge.foreign_run_id] : [])]

    const candFiles = new Set<string>()
    const sharedArtIds = new Set<string>()
    for (const mid of memberIds) {
      for (const f of filesByRun.get(mid) ?? []) candFiles.add(f)
      for (const a of candArtMap.get(mid) ?? []) sharedArtIds.add(a)
      for (const cid of childIdsByRoot.get(mid) ?? []) {
        for (const f of filesByRun.get(cid) ?? []) candFiles.add(f)
        for (const a of candArtMap.get(cid) ?? []) sharedArtIds.add(a)
      }
    }
    if (raw.workflow_loop_id) for (const a of candArtMap.get(raw.workflow_loop_id) ?? []) sharedArtIds.add(a)
    if (foreignRaw?.workflow_loop_id) for (const a of candArtMap.get(foreignRaw.workflow_loop_id) ?? []) sharedArtIds.add(a)

    const sharedFiles = [...candFiles].filter((f) => input.sessionFiles.has(f))
    const sharedArts = [...sharedArtIds].map((id) => artPathById.get(id) ?? id)
    const effectiveWsId = raw.workstream_id ?? foreignRaw?.workstream_id ?? null
    const effectiveWtId = run.worktree_id ?? foreignRun?.worktree_id ?? null
    const sameWs = Boolean(input.workstreamId && effectiveWsId === input.workstreamId)
    const candBranch = (effectiveWtId ? wtBranchById.get(effectiveWtId) : null) ?? (effectiveWsId ? wsById.get(effectiveWsId)?.branch : null) ?? null
    const sameBranch = Boolean(input.branch && candBranch && candBranch === input.branch)

    let edgeKind: TrajectoryEdgeKind | null = null
    let edgeLabel = ""
    let sharedTargets: string[] = []
    let priority = 99
    if (isBridge) {
      edgeKind = "foreign_bridge"; edgeLabel = formatTrajectoryEdgeLabel("foreign_bridge"); sharedTargets = [effectiveHarness]; priority = 0
    } else if (sharedFiles.length > 0) {
      edgeKind = "edited_same_files"; edgeLabel = formatTrajectoryEdgeLabel("edited_same_files"); sharedTargets = sharedFiles.slice(0, 8); priority = 1
    } else if (sharedArts.length > 0) {
      edgeKind = "shared_artifact"; edgeLabel = formatTrajectoryEdgeLabel("shared_artifact"); sharedTargets = sharedArts.slice(0, 8); priority = 2
    } else if (sameWs || sameBranch) {
      edgeKind = "same_branch"; edgeLabel = sameWs ? "same workstream" : formatTrajectoryEdgeLabel("same_branch")
      sharedTargets = [sameWs ? (wsById.get(effectiveWsId!)?.slug ?? input.workstreamId!) : input.branch!]
      priority = sameWs ? 3 : 4
    }
    if (!edgeKind) continue

    const span = clampLifecycleSpan({
      startedAt: raw.active_started_at || raw.created_at,
      endedAt: raw.completed_at,
      fallbackMs: raw.last_event_at || nowMs,
      nowMs,
    })
    ranked.push({
      priority,
      item: {
        runId: run.run_id,
        opencodeSessionId: extractOpenCodeSessionId(run.native_uri),
        title: sanitizeHumanText(run.title, run.run_id),
        harness: effectiveHarness,
        modelRef: effectiveModelRef,
        branch: candBranch,
        headSha: raw.end_head_sha ?? foreignRaw?.end_head_sha ?? run.start_head_sha ?? foreignRun?.start_head_sha ?? null,
        status: run.status,
        edgeKind,
        edgeLabel,
        sharedTargets,
        startedAt: span.startedAt,
        endedAt: span.endedAt,
        durationMs: span.durationMs,
        summary: `${effectiveHarness} · ${edgeLabel}${sharedTargets.length > 0 ? ` (${sharedTargets.slice(0, 2).join(", ")})` : ""}`,
      },
    })
  }

  ranked.sort((a, b) => a.priority - b.priority || b.item.startedAt - a.item.startedAt)
  return ranked.slice(0, input.maxRelated).map((r) => r.item)
}
