import type { Database } from "bun:sqlite"
import {
  MAX_FUTURE_EPOCH_SKEW_MS,
  MIN_VALID_EPOCH_MS,
  aggregateActiveProjectStaleness,
  evaluateMultiFactorStaleness,
  evaluateStalenessVerdict,
  type ActiveProjectStalenessResult,
  type CompactionEpochRecord,
  type ConflictVerdict,
  type ExecutionRunRecord,
  type LivingArtifactRecord,
  type ModuleNodeRecord,
  type MultiFactorStalenessEvaluation,
  type MultiFactorStalenessVerdict,
  type StalenessEvaluation,
  type WorkingTreeDeltaRecord,
} from "../../core/index.ts"
import type {
  EcosystemEdgeRecord,
  TaskDispatchRecord,
  TurnAnchorRecord,
  WorkflowLoopRecord,
  WorkstreamRecord,
} from "./queries-artifacts.ts"

export interface EvaluateProjectRunsStalenessInput {
  readonly projectId: string
  readonly currentHeadSha: string | null
  readonly runs: readonly ExecutionRunRecord[]
  readonly epochs?: readonly CompactionEpochRecord[]
  readonly deltas?: readonly WorkingTreeDeltaRecord[]
}

export type ProjectRunStaleness = StalenessEvaluation & {
  readonly newerCommits: number
  readonly anchorHeadSha: string | null
}

export interface EvaluateEcosystemStalenessInput {
  readonly projectId: string
  readonly currentHeadSha?: string | null
  readonly liveSemanticHashes?: Readonly<Record<string, string>>
  readonly liveModuleContractFingerprints?: Readonly<Record<string, string>>
  readonly respectRejectPivots?: boolean
  readonly nowMs?: number
}

export interface EcosystemStalenessResult {
  readonly projectId: string
  readonly currentHeadSha: string | null
  readonly projectStaleness: ActiveProjectStalenessResult
  readonly runs: ReadonlyMap<string, ProjectRunStaleness>
  readonly artifacts: ReadonlyMap<string, MultiFactorStalenessEvaluation>
  readonly loops: ReadonlyMap<string, MultiFactorStalenessEvaluation>
  readonly workstreams: ReadonlyMap<string, MultiFactorStalenessEvaluation>
}

export interface PropagateEcosystemStalenessInput extends EvaluateEcosystemStalenessInput {
  readonly nowMs?: number
  readonly persist?: boolean
}

export interface PropagateEcosystemStalenessResult extends EcosystemStalenessResult {
  readonly updatedArtifacts: number
  readonly updatedLoops: number
  readonly updatedWorkstreams: number
}

interface CommitBatchMeta {
  readonly commit_sha: string
  readonly seq_order: number
  readonly is_reachable: number
  readonly superseded_by_sha: string | null
}

interface ReceiptMeta {
  readonly receipt_id: string
  readonly workstream_id: string | null
  readonly workflow_loop_id: string | null
  readonly receipt_scope: string
  readonly outcome: string
  readonly freshness_state: string
  readonly completed_at: number
  readonly started_at: number
}

const VERDICT_RANK: Readonly<Record<MultiFactorStalenessVerdict, number>> = {
  VALID: 0,
  BEHIND_CLEAN: 1,
  PARTIAL_DRIFT: 2,
  PRECEDENT_INVALIDATED: 3,
  SUPERSEDED: 4,
}

const CONFLICT_RANK: Readonly<Record<ConflictVerdict, number>> = {
  NONE: 0,
  CONCURRENT_WRITER_OVERLAP: 1,
  ARTIFACT_CODE_CONTRADICTION: 2,
  DECISION_CONTRADICTION: 3,
  GATE_REGRESSION: 4,
}

const FAILED_LOOP_GATES = new Set(["failed", "blocked", "changes_requested"])
const ACTIVE_RUN_STATUSES = new Set(["running", "waiting_human", "compacting"])
const ARTIFACT_PROPAGATION_EDGES = new Set([
  "specifies",
  "breaks_down_to",
  "impacts_downstream",
  "reads_artifact",
  "implements",
  "verifies",
])
let stalenessSpSeq = 0

const maxVerdict = (a: MultiFactorStalenessVerdict, b: MultiFactorStalenessVerdict) =>
  VERDICT_RANK[b] > VERDICT_RANK[a] ? b : a

const maxConflict = (a: ConflictVerdict, b: ConflictVerdict) =>
  CONFLICT_RANK[b] > CONFLICT_RANK[a] ? b : a

function safeParsePaths(rawJson: string): string[] {
  try {
    const parsed = JSON.parse(rawJson)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : []
  } catch {
    // intentional: malformed touched_paths_json falls back to empty list
    return []
  }
}

export function evaluateProjectRunsStaleness(
  db: Database,
  input: EvaluateProjectRunsStalenessInput,
): Map<string, ProjectRunStaleness> {
  const results = new Map<string, ProjectRunStaleness>()
  if (input.runs.length === 0) return results

  const supersededRows = db
    .query("SELECT DISTINCT supersedes_run_id FROM execution_run WHERE project_id = ? AND supersedes_run_id IS NOT NULL")
    .all(input.projectId) as Array<{ supersedes_run_id: string }>
  const supersededRunIds = new Set(supersededRows.map((r) => r.supersedes_run_id))

  const batchRows = db
    .query("SELECT commit_sha, seq_order, is_reachable, superseded_by_sha FROM commit_batch WHERE project_id = ?")
    .all(input.projectId) as CommitBatchMeta[]
  const batchBySha = new Map<string, CommitBatchMeta>()
  const reachableBatches: CommitBatchMeta[] = []
  for (const row of batchRows) {
    batchBySha.set(row.commit_sha, row)
    if (row.is_reachable === 1) reachableBatches.push(row)
  }
  reachableBatches.sort((a, b) => a.seq_order - b.seq_order)
  const findFirstSeqGreaterThan = (targetSeq: number): number => {
    let lo = 0
    let hi = reachableBatches.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (reachableBatches[mid]!.seq_order <= targetSeq) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  const headSha = input.currentHeadSha?.trim() || null
  const headBatch = headSha ? (batchBySha.get(headSha) ?? null) : null

  const epochs: readonly CompactionEpochRecord[] =
    input.epochs ??
    (
      db
        .query("SELECT * FROM compaction_epoch WHERE project_id = ? ORDER BY ended_at DESC")
        .all(input.projectId) as Array<CompactionEpochRecord & { ended_at?: number; started_at?: number }>
    ).map((ep) => ({
      ...ep,
      created_at: ep.created_at ?? ep.ended_at ?? ep.started_at ?? 0,
    }))

  const deltas: readonly WorkingTreeDeltaRecord[] =
    input.deltas ??
    (db
      .query(
        `SELECT d.* FROM working_tree_delta d
         JOIN worktree w ON w.worktree_id = d.worktree_id
         WHERE w.project_id = ?`,
      )
      .all(input.projectId) as WorkingTreeDeltaRecord[])

  const touchedByRun = new Map<string, Set<string>>()
  const addTouched = (runId: string, relPath: string) => {
    let set = touchedByRun.get(runId)
    if (!set) {
      set = new Set<string>()
      touchedByRun.set(runId, set)
    }
    set.add(relPath)
  }
  for (const ep of epochs) {
    for (const relPath of safeParsePaths(ep.touched_paths_json)) addTouched(ep.run_id, relPath)
  }
  for (const delta of deltas) {
    if (delta.attributing_run_id && delta.materiality !== "noise") addTouched(delta.attributing_run_id, delta.rel_path)
  }

  const runMeta = new Map<
    string,
    { anchor: string | null; anchorBatch: CommitBatchMeta | null; newerCommits: number; newerShas: string[] }
  >()
  const allNeededShas = new Set<string>()
  for (const run of input.runs) {
    const anchor = run.last_head_sha ?? run.start_head_sha ?? null
    const anchorBatch = anchor ? (batchBySha.get(anchor) ?? null) : null
    let newerCommits = 0
    let newerShas: string[] = []
    if (anchor && headSha && anchor !== headSha) {
      if (anchorBatch && headBatch) {
        if (headBatch.seq_order > anchorBatch.seq_order) {
          const startIdx = findFirstSeqGreaterThan(anchorBatch.seq_order)
          const endIdx = findFirstSeqGreaterThan(headBatch.seq_order)
          const newer = reachableBatches.slice(startIdx, endIdx)
          newerCommits = newer.length
          newerShas = newer.map((b) => b.commit_sha)
          for (const sha of newerShas) allNeededShas.add(sha)
        }
      } else {
        newerCommits = 1
      }
    }
    runMeta.set(run.run_id, { anchor, anchorBatch, newerCommits, newerShas })
  }

  const committedPathsBySha = new Map<string, string[]>()
  const neededList = [...allNeededShas]
  for (let i = 0; i < neededList.length; i += 400) {
    const chunk = neededList.slice(i, i + 400)
    const placeholders = chunk.map(() => "?").join(", ")
    const rows = db
      .query(
        `SELECT gfe.commit_sha, gfe.rel_path
         FROM git_file_event gfe
         JOIN commit_batch cb ON cb.project_id = gfe.project_id AND cb.commit_sha = gfe.commit_sha
         WHERE gfe.project_id = ? AND cb.is_reachable = 1 AND gfe.commit_sha IN (${placeholders})`,
      )
      .all(input.projectId, ...chunk) as Array<{ commit_sha: string; rel_path: string }>
    for (const row of rows) {
      const arr = committedPathsBySha.get(row.commit_sha) ?? []
      arr.push(row.rel_path)
      committedPathsBySha.set(row.commit_sha, arr)
    }
  }

  const materialOwnersByPath = new Map<string, Set<string | null>>()
  for (const delta of deltas) {
    if (delta.materiality !== "material") continue
    let owners = materialOwnersByPath.get(delta.rel_path)
    if (!owners) {
      owners = new Set<string | null>()
      materialOwnersByPath.set(delta.rel_path, owners)
    }
    owners.add(delta.attributing_run_id)
  }
  const sharedExternalDeltaPaths: string[] = []
  const singleOwnerDeltaPaths = new Map<string, string[]>()
  for (const [relPath, owners] of materialOwnersByPath) {
    if (owners.size === 1) {
      const onlyOwner = owners.values().next().value ?? null
      if (onlyOwner) {
        const list = singleOwnerDeltaPaths.get(onlyOwner) ?? []
        list.push(relPath)
        singleOwnerDeltaPaths.set(onlyOwner, list)
        continue
      }
    }
    sharedExternalDeltaPaths.push(relPath)
  }

  for (const run of input.runs) {
    const meta = runMeta.get(run.run_id)!
    const externallyChanged = new Set<string>(sharedExternalDeltaPaths)
    for (const sha of meta.newerShas) {
      for (const relPath of committedPathsBySha.get(sha) ?? []) externallyChanged.add(relPath)
    }
    for (const [ownerId, paths] of singleOwnerDeltaPaths) {
      if (ownerId !== run.run_id) {
        for (const relPath of paths) externallyChanged.add(relPath)
      }
    }
    const superseded =
      run.status === "stale_snapshot" ||
      supersededRunIds.has(run.run_id) ||
      Boolean(meta.anchorBatch && (meta.anchorBatch.is_reachable === 0 || meta.anchorBatch.superseded_by_sha))

    const evaluation = evaluateStalenessVerdict({
      anchorHeadSha: meta.anchor,
      currentHeadSha: headSha,
      newerCommits: meta.newerCommits,
      touchedPaths: [...(touchedByRun.get(run.run_id) ?? [])],
      externallyChangedPaths: [...externallyChanged],
      superseded,
    })
    results.set(run.run_id, {
      ...evaluation,
      newerCommits: evaluation.newerCommits,
      anchorHeadSha: meta.anchor,
    })
  }
  return results
}

function hydrateRunsForProject(db: Database, projectId: string): ExecutionRunRecord[] {
  const rows = db
    .query("SELECT * FROM execution_run WHERE project_id = ?")
    .all(projectId) as Array<Record<string, unknown>>
  return rows.map((row) => ({
    ...(row as unknown as ExecutionRunRecord),
    work_unit_id: (row.workstream_id as string | null) ?? null,
    last_head_sha: (row.end_head_sha as string | null) ?? null,
    started_at: Number(row.active_started_at ?? row.created_at ?? 0),
    last_active_at: Number(row.last_event_at ?? 0),
  }))
}

export function evaluateEcosystemStaleness(
  db: Database,
  input: EvaluateEcosystemStalenessInput,
): EcosystemStalenessResult {
  const projectRow = db
    .query("SELECT last_head_sha FROM project WHERE project_id = ?")
    .get(input.projectId) as { last_head_sha: string | null } | null
  const currentHeadSha =
    input.currentHeadSha !== undefined ? input.currentHeadSha : (projectRow?.last_head_sha ?? null)

  const runs = hydrateRunsForProject(db, input.projectId)
  const runStaleness = evaluateProjectRunsStaleness(db, {
    projectId: input.projectId,
    currentHeadSha,
    runs,
  })
  const runById = new Map(runs.map((r) => [r.run_id, r]))
  const artifacts = db.query("SELECT * FROM living_artifact WHERE project_id = ?").all(input.projectId) as LivingArtifactRecord[]
  const loops = db.query("SELECT * FROM workflow_loop WHERE project_id = ?").all(input.projectId) as WorkflowLoopRecord[]
  const workstreams = db.query("SELECT * FROM workstream WHERE project_id = ?").all(input.projectId) as WorkstreamRecord[]
  const modules = db
    .query("SELECT * FROM module_node WHERE project_id = ?")
    .all(input.projectId) as Array<ModuleNodeRecord & { contract_fingerprint?: string | null; valid_to?: number | null }>
  const turns = db
    .query(
      `SELECT ta.* FROM turn_anchor ta
       JOIN execution_run er ON er.run_id = ta.run_id
       WHERE ta.project_id = ? AND er.depth = 0`,
    )
    .all(input.projectId) as TurnAnchorRecord[]
  const dispatches = db
    .query("SELECT td.* FROM execution_run er JOIN task_dispatch td ON td.parent_run_id = er.run_id WHERE er.project_id = ?")
    .all(input.projectId) as TaskDispatchRecord[]
  const receipts = db
    .query(
      `SELECT receipt_id, workstream_id, workflow_loop_id, receipt_scope, outcome, freshness_state, completed_at, started_at
       FROM verification_receipt WHERE project_id = ? ORDER BY completed_at DESC`,
    )
    .all(input.projectId) as ReceiptMeta[]
  const edges = db
    .query("SELECT * FROM ecosystem_edge WHERE src_project_id = ? AND dst_project_id = ? AND valid_to IS NULL")
    .all(input.projectId, input.projectId) as EcosystemEdgeRecord[]

  const artifactById = new Map(artifacts.map((a) => [a.artifact_id, a]))
  const loopById = new Map(loops.map((l) => [l.workflow_loop_id, l]))
  const workstreamById = new Map(workstreams.map((w) => [w.workstream_id, w]))
  const moduleById = new Map(modules.map((m) => [m.module_id, m]))

  const dispatchesByRunId = new Map<string, TaskDispatchRecord[]>()
  for (const d of dispatches) {
    const pArr = dispatchesByRunId.get(d.parent_run_id) ?? []
    pArr.push(d)
    dispatchesByRunId.set(d.parent_run_id, pArr)
    if (d.child_run_id && d.child_run_id !== d.parent_run_id) {
      const cArr = dispatchesByRunId.get(d.child_run_id) ?? []
      cArr.push(d)
      dispatchesByRunId.set(d.child_run_id, cArr)
    }
  }

  const activeWriters = runs
    .filter((r) => ACTIVE_RUN_STATUSES.has(r.status))
    .map((r) => ({
      runId: r.run_id,
      worktreeId: r.worktree_id,
      scopePaths: (dispatchesByRunId.get(r.run_id) ?? []).flatMap((d) => safeParsePaths(d.scope_paths_json)),
      moduleIds: [] as string[],
    }))

  const rejectLoops = new Set<string>()
  if (input.respectRejectPivots) {
    for (const turn of turns) {
      if (turn.pivot_kind === "reject" && turn.workflow_loop_id) rejectLoops.add(turn.workflow_loop_id)
    }
  }

  const safeNow =
    typeof input.nowMs === "number" && Number.isFinite(input.nowMs) && input.nowMs >= MIN_VALID_EPOCH_MS
      ? Math.trunc(input.nowMs)
      : Date.now()
  const maxValidEpoch = safeNow + MAX_FUTURE_EPOCH_SKEW_MS
  const normalizeReceiptEpoch = (raw: number): number =>
    Number.isFinite(raw) && raw >= MIN_VALID_EPOCH_MS && raw <= maxValidEpoch ? Math.trunc(raw) : 0
  const receiptTime = (r: ReceiptMeta): number => {
    const completed = normalizeReceiptEpoch(r.completed_at)
    return completed > 0 ? completed : normalizeReceiptEpoch(r.started_at)
  }
  const recordLatestByScope = (
    target: Map<string, Map<string, ReceiptMeta>>,
    ownerId: string | null,
    rcpt: ReceiptMeta,
  ): void => {
    if (!ownerId) return
    let byScope = target.get(ownerId)
    if (!byScope) {
      byScope = new Map<string, ReceiptMeta>()
      target.set(ownerId, byScope)
    }
    const prev = byScope.get(rcpt.receipt_scope)
    if (
      !prev ||
      receiptTime(rcpt) > receiptTime(prev) ||
      (receiptTime(rcpt) === receiptTime(prev) && rcpt.receipt_id > prev.receipt_id)
    ) {
      byScope.set(rcpt.receipt_scope, rcpt)
    }
  }

  const latestReceiptsByWs = new Map<string, Map<string, ReceiptMeta>>()
  const latestReceiptsByLoop = new Map<string, Map<string, ReceiptMeta>>()
  for (const rcpt of receipts) {
    recordLatestByScope(latestReceiptsByWs, rcpt.workstream_id, rcpt)
    recordLatestByScope(latestReceiptsByLoop, rcpt.workflow_loop_id, rcpt)
  }

  const NARROW_GATE_SCOPES: ReadonlySet<string> = new Set(["suite_test", "typecheck", "lint", "build"])
  const classifyOwnerReceipts = (
    byOwner: ReadonlyMap<string, ReadonlyMap<string, ReceiptMeta>>,
  ): { readonly failedFullGate: Set<string>; readonly staleReceipt: Set<string> } => {
    const failedFullGate = new Set<string>()
    const staleReceipt = new Set<string>()
    for (const [ownerId, byScope] of byOwner) {
      const latestFullGate = byScope.get("full_gate")
      const passingFullGateAt = latestFullGate?.outcome === "pass" ? receiptTime(latestFullGate) : -1
      const freshPassingFullGateAt =
        latestFullGate &&
        latestFullGate.outcome === "pass" &&
        latestFullGate.freshness_state === "current"
          ? receiptTime(latestFullGate)
          : -1
      const latestSuiteTest = byScope.get("suite_test")
      const freshPassingSuiteTestAt =
        latestSuiteTest &&
        latestSuiteTest.outcome === "pass" &&
        latestSuiteTest.freshness_state === "current"
          ? receiptTime(latestSuiteTest)
          : -1

      if (latestFullGate?.outcome === "fail") {
        failedFullGate.add(ownerId)
      } else {
        for (const [scope, latest] of byScope) {
          if (NARROW_GATE_SCOPES.has(scope) && latest.outcome === "fail" && passingFullGateAt < receiptTime(latest)) {
            failedFullGate.add(ownerId)
            break
          }
        }
      }

      for (const [scope, latest] of byScope) {
        if (latest.freshness_state !== "stale_by_edit" && latest.freshness_state !== "stale_by_commit") {
          continue
        }
        const latestTime = receiptTime(latest)
        if (freshPassingFullGateAt >= latestTime) {
          continue
        }
        if (scope === "targeted_test" && freshPassingSuiteTestAt >= latestTime) {
          continue
        }
        staleReceipt.add(ownerId)
        break
      }
    }
    return { failedFullGate, staleReceipt }
  }

  const wsReceiptHealth = classifyOwnerReceipts(latestReceiptsByWs)
  const loopReceiptHealth = classifyOwnerReceipts(latestReceiptsByLoop)
  const failedFullGateByWs = wsReceiptHealth.failedFullGate
  const staleReceiptByWs = wsReceiptHealth.staleReceipt
  const failedFullGateByLoop = loopReceiptHealth.failedFullGate
  const staleReceiptByLoop = loopReceiptHealth.staleReceipt

  const outEdges = new Map<string, EcosystemEdgeRecord[]>()
  const inEdges = new Map<string, EcosystemEdgeRecord[]>()
  const conflictPairs = new Set<string>()
  for (const edge of edges) {
    const outArr = outEdges.get(edge.src_id) ?? []
    outArr.push(edge)
    outEdges.set(edge.src_id, outArr)
    const inArr = inEdges.get(edge.dst_id) ?? []
    inArr.push(edge)
    inEdges.set(edge.dst_id, inArr)
    if (edge.edge_kind === "conflicts_with") {
      conflictPairs.add(edge.src_id)
      conflictPairs.add(edge.dst_id)
    }
  }

  const isModuleDrifted = (modId: string) => {
    const mod = moduleById.get(modId)
    if (!mod) return false
    const liveFp = input.liveModuleContractFingerprints?.[modId] ?? mod.contract_fingerprint ?? null
    return mod.valid_to != null || (mod.contract_fingerprint ?? null) !== liveFp
  }
  const getArtifactLiveHash = (art: LivingArtifactRecord): string =>
    input.liveSemanticHashes?.[art.artifact_id] ?? input.liveSemanticHashes?.[art.rel_path] ?? art.semantic_hash

  const artifactEval = new Map<string, MultiFactorStalenessEvaluation>()
  const loopEval = new Map<string, MultiFactorStalenessEvaluation>()
  const workstreamEval = new Map<string, MultiFactorStalenessEvaluation>()

  for (const art of artifacts) {
    const liveHash = getArtifactLiveHash(art)
    const mod = art.owning_module_id ? moduleById.get(art.owning_module_id) : undefined
    artifactEval.set(
      art.artifact_id,
      evaluateMultiFactorStaleness({
        superseded: art.lifecycle_status === "superseded",
        docFactVerdict: art.fact_verdict,
        upstreamArtifacts:
          liveHash !== art.semantic_hash || art.fact_verdict !== "GROUNDED"
            ? [{
                artifactId: art.artifact_id,
                relPath: art.rel_path,
                recordedSemanticHash: art.semantic_hash,
                liveSemanticHash: liveHash,
                factVerdict: art.fact_verdict,
                stalenessVerdict: art.staleness_verdict,
              }]
            : [],
        upstreamModules: mod
          ? [{
              moduleId: mod.module_id,
              recordedContractFingerprint: mod.contract_fingerprint ?? null,
              liveContractFingerprint: input.liveModuleContractFingerprints?.[mod.module_id] ?? mod.contract_fingerprint ?? null,
              validTo: mod.valid_to ?? null,
            }]
          : [],
        claimsVerified: art.lifecycle_status === "verified",
        fullGateFailed: art.workstream_id ? failedFullGateByWs.has(art.workstream_id) : false,
      }),
    )
  }

  for (const loop of loops) {
    const primaryRun = loop.primary_run_id ? runById.get(loop.primary_run_id) : undefined
    const runEval = loop.primary_run_id ? runStaleness.get(loop.primary_run_id) : undefined
    const parentLoop = loop.parent_loop_id ? loopById.get(loop.parent_loop_id) : undefined
    const precedingLoop = loop.preceding_loop_id ? loopById.get(loop.preceding_loop_id) : undefined
    const precedingReopened = Boolean(
      precedingLoop &&
        precedingLoop.exit_gate_status === "open" &&
        precedingLoop.ended_at === null &&
        precedingLoop.updated_at > loop.started_at &&
        loop.started_at >= precedingLoop.started_at &&
        loop.iteration_seq > precedingLoop.iteration_seq,
    )
    loopEval.set(
      loop.workflow_loop_id,
      evaluateMultiFactorStaleness({
        anchorHeadSha: runEval?.anchorHeadSha ?? primaryRun?.last_head_sha ?? null,
        currentHeadSha,
        newerCommits: runEval?.newerCommits ?? 0,
        superseded: runEval?.superseded ?? false,
        receiptFreshness: staleReceiptByLoop.has(loop.workflow_loop_id) ? "stale_by_edit" : "current",
        precedingLoopGateStatus: precedingLoop?.exit_gate_status ?? null,
        enclosingLoopGateStatus: parentLoop?.exit_gate_status ?? null,
        precedingLoopInvalidated:
          precedingReopened || precedingLoop?.staleness_verdict === "PRECEDENT_INVALIDATED",
        hasRejectPivot: rejectLoops.has(loop.workflow_loop_id),
        parentRunCancelled: primaryRun?.status === "cancelled",
        fullGateFailed: failedFullGateByLoop.has(loop.workflow_loop_id),
        claimsVerified: loop.exit_gate_status === "passed",
        concurrentWriters: activeWriters.length >= 2 ? activeWriters : undefined,
      }),
    )
  }

  for (const ws of workstreams) {
    workstreamEval.set(
      ws.workstream_id,
      evaluateMultiFactorStaleness({
        superseded: ws.status === "superseded",
        receiptFreshness: staleReceiptByWs.has(ws.workstream_id) ? "stale_by_edit" : "current",
        fullGateFailed: failedFullGateByWs.has(ws.workstream_id),
        claimsVerified: ws.status === "engineering_verified" || ws.status === "done",
        concurrentWriters: activeWriters.length >= 2 ? activeWriters : undefined,
      }),
    )
  }

  const activeLoopsByWs = new Map<string, WorkflowLoopRecord[]>()
  for (const loop of loops) {
    if (!loop.workstream_id || loop.exit_gate_status === "closed") continue
    const arr = activeLoopsByWs.get(loop.workstream_id) ?? []
    arr.push(loop)
    activeLoopsByWs.set(loop.workstream_id, arr)
  }
  const activeArtifactsByWs = new Map<string, LivingArtifactRecord[]>()
  for (const art of artifacts) {
    if (!art.workstream_id || art.lifecycle_status === "archived" || art.lifecycle_status === "superseded") continue
    const arr = activeArtifactsByWs.get(art.workstream_id) ?? []
    arr.push(art)
    activeArtifactsByWs.set(art.workstream_id, arr)
  }

  const maxIterations = Math.max(4, artifacts.length + loops.length + workstreams.length + 2)
  for (let iter = 0; iter < maxIterations; iter += 1) {
    let changed = false
    const bump = (
      map: Map<string, MultiFactorStalenessEvaluation>,
      id: string,
      nextVerdict: MultiFactorStalenessVerdict,
      nextConflict: ConflictVerdict,
      reasonAppend: string,
    ) => {
      const cur = map.get(id)!
      const mv = maxVerdict(cur.verdict, nextVerdict)
      const mc = maxConflict(cur.conflict, nextConflict)
      if (mv === cur.verdict && mc === cur.conflict) return
      changed = true
      map.set(id, {
        ...cur,
        verdict: mv,
        conflict: mc,
        reason: cur.reason.includes(reasonAppend) ? cur.reason : `${cur.reason} ${reasonAppend}`.trim(),
      })
    }

    for (const art of artifacts) {
      const id = art.artifact_id
      const upstreamIds: string[] = art.parent_artifact_id && artifactEval.has(art.parent_artifact_id) ? [art.parent_artifact_id] : []
      for (const edge of inEdges.get(id) ?? []) {
        if (ARTIFACT_PROPAGATION_EDGES.has(edge.edge_kind) && artifactEval.has(edge.src_id)) {
          upstreamIds.push(edge.src_id)
        }
        if ((edge.edge_kind === "impacts_downstream" || edge.edge_kind === "mutates_artifact") && loopEval.has(edge.src_id)) {
          const l = loopEval.get(edge.src_id)!
          const srcLoop = loopById.get(edge.src_id)
          if (l.verdict === "PRECEDENT_INVALIDATED" || (srcLoop && FAILED_LOOP_GATES.has(srcLoop.exit_gate_status))) {
            bump(artifactEval, id, "PRECEDENT_INVALIDATED", "NONE", `Loop ${edge.src_id} invalidated downstream artifact.`)
          }
        }
      }
      for (const edge of outEdges.get(id) ?? []) {
        if (edge.edge_kind === "touches_module" && isModuleDrifted(edge.dst_id)) {
          bump(artifactEval, id, "PARTIAL_DRIFT", "NONE", `Touched module ${edge.dst_id} contract drifted.`)
        }
      }
      if (art.last_mutating_loop_id && loopEval.has(art.last_mutating_loop_id)) {
        const mutEval = loopEval.get(art.last_mutating_loop_id)!
        const mutLoop = loopById.get(art.last_mutating_loop_id)
        if (mutEval.verdict === "PRECEDENT_INVALIDATED" || (mutLoop && FAILED_LOOP_GATES.has(mutLoop.exit_gate_status))) {
          bump(artifactEval, id, "PRECEDENT_INVALIDATED", "NONE", `Mutating loop ${art.last_mutating_loop_id} invalidated.`)
        }
      }
      for (const upId of upstreamIds) {
        const upArt = artifactById.get(upId)!
        const upEval = artifactEval.get(upId)!
        const hashChanged = getArtifactLiveHash(upArt) !== upArt.semantic_hash
        const editedAfterVerified =
          art.last_verified_at > 0 && upArt.updated_at > art.last_verified_at && art.covered_digest !== upArt.semantic_hash
        if (hashChanged || editedAfterVerified || VERDICT_RANK[upEval.verdict] >= VERDICT_RANK.PARTIAL_DRIFT) {
          bump(
            artifactEval,
            id,
            upEval.verdict === "PRECEDENT_INVALIDATED" ? "PRECEDENT_INVALIDATED" : "PARTIAL_DRIFT",
            "NONE",
            `Upstream artifact ${upId} drifted.`,
          )
        }
      }
      if (conflictPairs.has(id)) {
        bump(artifactEval, id, "VALID", "CONCURRENT_WRITER_OVERLAP", "Active conflicts_with edge.")
      }
    }

    for (const loop of loops) {
      const id = loop.workflow_loop_id
      if (loop.preceding_loop_id && loopEval.has(loop.preceding_loop_id)) {
        const pEval = loopEval.get(loop.preceding_loop_id)!
        const pLoop = loopById.get(loop.preceding_loop_id)
        if (pEval.verdict === "PRECEDENT_INVALIDATED" || (pLoop && FAILED_LOOP_GATES.has(pLoop.exit_gate_status))) {
          bump(loopEval, id, "PRECEDENT_INVALIDATED", "NONE", `Preceding loop ${loop.preceding_loop_id} invalidated.`)
        }
      }
      if (loop.parent_loop_id && loopEval.has(loop.parent_loop_id)) {
        const pEval = loopEval.get(loop.parent_loop_id)!
        if (pEval.verdict === "PRECEDENT_INVALIDATED" || pEval.verdict === "PARTIAL_DRIFT") {
          bump(loopEval, id, pEval.verdict, "NONE", `Parent loop ${loop.parent_loop_id} propagated ${pEval.verdict}.`)
        }
      }
      for (const edge of inEdges.get(id) ?? []) {
        if ((edge.edge_kind === "precedes_loop" || edge.edge_kind === "impacts_downstream") && loopEval.has(edge.src_id)) {
          const pEval = loopEval.get(edge.src_id)!
          const pLoop = loopById.get(edge.src_id)
          if (pEval.verdict === "PRECEDENT_INVALIDATED" || (pLoop && FAILED_LOOP_GATES.has(pLoop.exit_gate_status))) {
            bump(loopEval, id, "PRECEDENT_INVALIDATED", "NONE", `Edge ${edge.edge_kind} from ${edge.src_id} invalidated loop.`)
          }
        }
        if (ARTIFACT_PROPAGATION_EDGES.has(edge.edge_kind) && artifactEval.has(edge.src_id)) {
          const aEval = artifactEval.get(edge.src_id)!
          if (VERDICT_RANK[aEval.verdict] >= VERDICT_RANK.PARTIAL_DRIFT) {
            bump(
              loopEval,
              id,
              aEval.verdict === "PRECEDENT_INVALIDATED" ? "PRECEDENT_INVALIDATED" : "PARTIAL_DRIFT",
              aEval.conflict,
              `Upstream artifact ${edge.src_id} drifted.`,
            )
          }
        }
      }
      for (const edge of outEdges.get(id) ?? []) {
        if (edge.edge_kind === "touches_module" && isModuleDrifted(edge.dst_id)) {
          bump(loopEval, id, "PARTIAL_DRIFT", "NONE", `Touched module ${edge.dst_id} contract drifted.`)
        }
      }
      if (conflictPairs.has(id)) {
        bump(loopEval, id, "VALID", "CONCURRENT_WRITER_OVERLAP", "Active conflicts_with edge.")
      }
    }

    for (const ws of workstreams) {
      const id = ws.workstream_id
      if (ws.parent_workstream_id && workstreamEval.has(ws.parent_workstream_id)) {
        const parentWs = workstreamById.get(ws.parent_workstream_id)
        const parentEval = workstreamEval.get(ws.parent_workstream_id)!
        if (parentWs?.status === "superseded" || parentEval.verdict !== "VALID") {
          bump(
            workstreamEval,
            id,
            parentWs?.status === "superseded" ? "SUPERSEDED" : parentEval.verdict,
            parentEval.conflict,
            `Inherited from parent workstream ${ws.parent_workstream_id}.`,
          )
        }
      }
      if (ws.status !== "done" && ws.status !== "superseded") {
        for (const loop of activeLoopsByWs.get(id) ?? []) {
          const le = loopEval.get(loop.workflow_loop_id)!
          bump(workstreamEval, id, le.verdict === "SUPERSEDED" ? "VALID" : le.verdict, le.conflict, `Active loop ${loop.workflow_loop_id} state.`)
        }
        for (const art of activeArtifactsByWs.get(id) ?? []) {
          const ae = artifactEval.get(art.artifact_id)!
          bump(workstreamEval, id, ae.verdict === "SUPERSEDED" ? "VALID" : ae.verdict, ae.conflict, `Linked artifact ${art.artifact_id} state.`)
        }
      }
    }
    if (!changed) break
  }

  const projectStaleness = aggregateActiveProjectStaleness({
    runs: runs.map((r) => ({ status: r.status, verdict: runStaleness.get(r.run_id)?.verdict ?? "VALID", conflict: "NONE" })),
    workstreams: workstreams.map((ws) => {
      const ev = workstreamEval.get(ws.workstream_id)!
      return { status: ws.status, verdict: ev.verdict, conflict: ev.conflict }
    }),
    artifactConflicts: artifacts.map((art) => {
      const ev = artifactEval.get(art.artifact_id)!
      return {
        active: art.lifecycle_status !== "archived" && art.lifecycle_status !== "superseded",
        verdict: ev.verdict,
        conflict: ev.conflict,
      }
    }),
  })

  return {
    projectId: input.projectId,
    currentHeadSha,
    projectStaleness,
    runs: runStaleness,
    artifacts: artifactEval,
    loops: loopEval,
    workstreams: workstreamEval,
  }
}

function applyStalenessUpdates(
  db: Database,
  table: "living_artifact" | "workflow_loop" | "workstream",
  idCol: "artifact_id" | "workflow_loop_id" | "workstream_id",
  projectId: string,
  evalMap: ReadonlyMap<string, MultiFactorStalenessEvaluation>,
  now: number,
): number {
  const rows = db
    .query(`SELECT ${idCol} AS id, staleness_verdict, conflict_state FROM ${table} WHERE project_id = ?`)
    .all(projectId) as Array<{ id: string; staleness_verdict: MultiFactorStalenessVerdict; conflict_state: ConflictVerdict }>
  const upd = db.prepare(`UPDATE ${table} SET staleness_verdict = ?, conflict_state = ?, updated_at = ? WHERE ${idCol} = ?`)
  let count = 0
  try {
    for (const row of rows) {
      const next = evalMap.get(row.id)
      if (!next) continue
      if (row.staleness_verdict !== next.verdict || row.conflict_state !== next.conflict) {
        upd.run(next.verdict, next.conflict, now, row.id)
        count += 1
      }
    }
  } finally {
    upd.finalize()
  }
  return count
}

export function propagateEcosystemStaleness(
  db: Database,
  input: PropagateEcosystemStalenessInput,
): PropagateEcosystemStalenessResult {
  const evaluation = evaluateEcosystemStaleness(db, input)
  if (input.persist === false) {
    return { ...evaluation, updatedArtifacts: 0, updatedLoops: 0, updatedWorkstreams: 0 }
  }

  const now = input.nowMs ?? Date.now()
  const sp = `hm_staleness_sp_${++stalenessSpSeq}`
  db.exec(`SAVEPOINT ${sp}`)
  try {
    const updatedArtifacts = applyStalenessUpdates(db, "living_artifact", "artifact_id", input.projectId, evaluation.artifacts, now)
    const updatedLoops = applyStalenessUpdates(db, "workflow_loop", "workflow_loop_id", input.projectId, evaluation.loops, now)
    const updatedWorkstreams = applyStalenessUpdates(db, "workstream", "workstream_id", input.projectId, evaluation.workstreams, now)
    db.exec(`RELEASE SAVEPOINT ${sp}`)
    return { ...evaluation, updatedArtifacts, updatedLoops, updatedWorkstreams }
  } catch (error) {
    try {
      db.exec(`ROLLBACK TO SAVEPOINT ${sp}`)
      db.exec(`RELEASE SAVEPOINT ${sp}`)
    } catch {
      // intentional: preserve original error if savepoint rollback already occurred
    }
    throw error
  }
}
