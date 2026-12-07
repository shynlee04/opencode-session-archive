import { realpathSync } from "node:fs"
import type { Database } from "bun:sqlite"
import {
  normalizeRepoPath,
  type CoChangeEdgeRecord,
  type CommitBatchRecord,
  type CompactionEpochRecord,
  type ExecutionRunRecord,
  type ForeignRunLinkRecord,
  type LearnedPatternRecord,
  type LivingArtifactRecord,
  type ModuleNodeRecord,
  type ProjectRecord,
  type RepoDocRecord,
  type RetrospectiveNoteRecord,
  type VerificationReceiptRecord,
  type WorkUnitRecord,
  type WorkingTreeDeltaRecord,
  type WorktreeRecord,
} from "../../core/index.ts"
import { CANONICAL_SCHEMA_OBJECTS, type CanonicalSchemaObject } from "./ddl.ts"
import { queryFts5, type FtsKindFilter, type FtsSearchHit } from "./fts.ts"
import {
  hydrateCommitBatchCompat,
  hydrateEpochCompat,
  hydrateForeignLinkCompat,
  hydrateReceiptCompat,
  hydrateRunCompat,
  queryCochangeNeighborsForPaths,
  queryModuleHierarchy,
  toCompatRepoDoc,
  toCompatWorkUnit,
} from "./queries-atlas.ts"
import {
  collectEcosystemFkNeighbors,
  hydrateEcosystemGraphNode,
  queryEcosystemEdges,
  queryLivingArtifacts,
  type EcosystemEdgeRecord,
  type HandoffBundleRecord,
  type HydratedGraphEdge,
  type HydratedGraphNode,
  type TaskDispatchRecord,
  type TurnAnchorRecord,
  type WorkflowLoopRecord,
  type WorkstreamRecord,
} from "./queries-artifacts.ts"
import {
  queryHandoffBundlesIndexed,
  queryTaskDispatchesIndexed,
  queryTurnAnchorsIndexed,
  queryWorkflowLoopTree,
  queryWorkstreamsByProject,
} from "./queries-loops.ts"

export interface TableRowCountsResult {
  readonly exists: boolean
  readonly totalRows: number
  readonly tables: Record<CanonicalSchemaObject, number>
}

export interface HubQueryOptions {
  readonly projectId?: string
  readonly canonicalRoot?: string
  readonly limit?: number
}

export interface HubSnapshot {
  readonly exists: boolean
  readonly projects: readonly ProjectRecord[]
  readonly project: ProjectRecord | null
  readonly worktrees: readonly WorktreeRecord[]
  readonly workstreams: readonly WorkstreamRecord[]
  readonly workUnits: readonly WorkUnitRecord[]
  readonly workflowLoops: readonly WorkflowLoopRecord[]
  readonly runs: readonly ExecutionRunRecord[]
  readonly foreignRunLinks: readonly ForeignRunLinkRecord[]
  readonly turnAnchors: readonly TurnAnchorRecord[]
  readonly taskDispatches: readonly TaskDispatchRecord[]
  readonly handoffBundles: readonly HandoffBundleRecord[]
  readonly commitBatches: readonly CommitBatchRecord[]
  readonly deltas: readonly WorkingTreeDeltaRecord[]
  readonly receipts: readonly VerificationReceiptRecord[]
  readonly patterns: readonly LearnedPatternRecord[]
  readonly notes: readonly RetrospectiveNoteRecord[]
  readonly modules: readonly ModuleNodeRecord[]
  readonly livingArtifacts: readonly LivingArtifactRecord[]
  readonly docs: readonly RepoDocRecord[]
}

export interface GraphInspectOptions {
  readonly projectId?: string
  readonly nodeId?: string
  readonly query?: string
  readonly depth?: 1 | 2
  readonly kinds?: readonly string[]
  readonly limit?: number
  readonly includeTableCounts?: boolean
}

export type GraphInspectNode = HydratedGraphNode
export type GraphInspectEdge = HydratedGraphEdge

export interface GraphInspectResult {
  readonly exists: boolean
  readonly nodes: readonly GraphInspectNode[]
  readonly edges: readonly GraphInspectEdge[]
  readonly ftsHits: readonly FtsSearchHit[]
  readonly tableCounts: TableRowCountsResult
}

export interface OrientQueryOptions {
  readonly projectId?: string
  readonly canonicalRoot?: string
  readonly runId?: string
  readonly paths?: readonly string[]
}

export interface OrientDataResult {
  readonly exists: boolean
  readonly project: ProjectRecord | null
  readonly worktrees: readonly WorktreeRecord[]
  readonly activeWorkstreams: readonly WorkstreamRecord[]
  readonly activeWorkUnits: readonly WorkUnitRecord[]
  readonly activeLoops: readonly WorkflowLoopRecord[]
  readonly recentCommits: readonly CommitBatchRecord[]
  readonly recentRuns: readonly ExecutionRunRecord[]
  readonly foreignRunLinks: readonly ForeignRunLinkRecord[]
  readonly recentEpochs: readonly CompactionEpochRecord[]
  readonly deltas: readonly WorkingTreeDeltaRecord[]
  readonly modules: readonly ModuleNodeRecord[]
  readonly recentReceipts: readonly VerificationReceiptRecord[]
  readonly activePatterns: readonly LearnedPatternRecord[]
  readonly activeDecisions: readonly RetrospectiveNoteRecord[]
  readonly livingArtifacts: readonly LivingArtifactRecord[]
  readonly docs: readonly RepoDocRecord[]
}

export interface ImpactQueryOptions {
  readonly projectId?: string
  readonly canonicalRoot?: string
  readonly paths: readonly string[]
}

export interface ImpactCoChangeNeighbor {
  readonly sourcePath: string
  readonly neighborPath: string
  readonly coCommits: number
  readonly probability: number
}

export interface ImpactDataResult {
  readonly exists: boolean
  readonly project: ProjectRecord | null
  readonly targetPaths: readonly string[]
  readonly cochangeNeighbors: readonly ImpactCoChangeNeighbor[]
  readonly affectedModules: readonly ModuleNodeRecord[]
  readonly receipts: readonly VerificationReceiptRecord[]
  readonly matchingPatterns: readonly LearnedPatternRecord[]
  readonly linkedArtifacts: readonly LivingArtifactRecord[]
  readonly linkedDocs: readonly RepoDocRecord[]
}

function emptyRowCounts(): Record<CanonicalSchemaObject, number> {
  const counts = {} as Record<CanonicalSchemaObject, number>
  for (const name of CANONICAL_SCHEMA_OBJECTS) counts[name] = 0
  return counts
}

const DIRECT_PROJECT_SCOPED_TABLES = new Set<CanonicalSchemaObject>([
  "project",
  "worktree",
  "module_node",
  "cochange_edge",
  "workstream",
  "workflow_loop",
  "living_artifact",
  "execution_run",
  "foreign_run_link",
  "commit_batch",
  "git_file_event",
  "turn_anchor",
  "task_dispatch",
  "compaction_epoch",
  "handoff_bundle",
  "verification_receipt",
  "learned_pattern",
  "retrospective_note",
  "classification_tag",
  "hivemind_fts",
])

export function listTableRowCountsFromDb(db: Database | null, projectId?: string): TableRowCountsResult {
  const tables = emptyRowCounts()
  if (!db) return { exists: false, totalRows: 0, tables }
  const scopedPid = projectId?.trim() || undefined
  let totalRows = 0
  for (const name of CANONICAL_SCHEMA_OBJECTS) {
    let row: { cnt?: number } | null
    if (!scopedPid) {
      row = db.query(`SELECT COUNT(*) AS cnt FROM "${name}"`).get() as { cnt?: number } | null
    } else if (DIRECT_PROJECT_SCOPED_TABLES.has(name)) {
      row = db.query(`SELECT COUNT(*) AS cnt FROM "${name}" WHERE project_id = ?`).get(scopedPid) as {
        cnt?: number
      } | null
    } else if (name === "working_tree_delta" || name === "worktree_file_entry") {
      row = db
        .query(
          `SELECT COUNT(*) AS cnt FROM "${name}" d
           JOIN worktree w ON w.worktree_id = d.worktree_id
           WHERE w.project_id = ?`,
        )
        .get(scopedPid) as { cnt?: number } | null
    } else if (name === "blob_parse_cache") {
      row = db
        .query(
          `SELECT COUNT(*) AS cnt FROM blob_parse_cache b
           WHERE EXISTS (
             SELECT 1 FROM worktree_file_entry wfe
             WHERE wfe.project_id = ? AND wfe.blob_sha = b.blob_sha AND wfe.extractor_version = b.extractor_version
           )`,
        )
        .get(scopedPid) as { cnt?: number } | null
    } else {
      row = db
        .query(
          `SELECT COUNT(*) AS cnt FROM ecosystem_edge
           WHERE src_project_id = ? OR dst_project_id = ?`,
        )
        .get(scopedPid, scopedPid) as { cnt?: number } | null
    }
    const cnt = Number(row?.cnt ?? 0)
    tables[name] = cnt
    totalRows += cnt
  }
  return { exists: true, totalRows, tables }
}

function resolveProject(db: Database, projectId?: string, canonicalRoot?: string): ProjectRecord | null {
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
    try {
      const real = realpathSync(clean).replace(/\/+$/, "") || "/"
      if (real !== clean && real !== trimmedRoot) {
        const realRow = db.query("SELECT * FROM project WHERE canonical_root = ?").get(real) as ProjectRecord | null
        if (realRow) return realRow
      }
    } catch {
      // intentional: non-existent canonicalRoot cannot be realpathed and resolves strictly to null
    }
  }
  if (trimmedId || trimmedRoot) {
    return null
  }
  return (db.query("SELECT * FROM project ORDER BY updated_at DESC LIMIT 1").get() as ProjectRecord | null) ?? null
}

function safeParseJsonKeys(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? Object.keys(parsed) : []
  } catch {
    // intentional: malformed JSON map falls back to empty keys array on read
    return []
  }
}

function emptyHub(exists: boolean, projects: readonly ProjectRecord[] = []): HubSnapshot {
  return {
    exists,
    projects,
    project: null,
    worktrees: [],
    workstreams: [],
    workUnits: [],
    workflowLoops: [],
    runs: [],
    foreignRunLinks: [],
    turnAnchors: [],
    taskDispatches: [],
    handoffBundles: [],
    commitBatches: [],
    deltas: [],
    receipts: [],
    patterns: [],
    notes: [],
    modules: [],
    livingArtifacts: [],
    docs: [],
  }
}

export function queryHubSnapshotFromDb(db: Database | null, options: HubQueryOptions = {}): HubSnapshot {
  if (!db) return emptyHub(false)
  const limit = Math.max(1, Math.min(500, Math.trunc(options.limit ?? 100)))
  const projects = db.query("SELECT * FROM project ORDER BY updated_at DESC").all() as ProjectRecord[]
  const project =
    options.projectId || options.canonicalRoot
      ? resolveProject(db, options.projectId, options.canonicalRoot)
      : (projects[0] ?? null)
  if (!project) return emptyHub(true, projects)

  const pid = project.project_id
  const workstreams = queryWorkstreamsByProject(db, { projectId: pid, limit })
  const livingArtifacts = queryLivingArtifacts(db, { projectId: pid, limit })
  const rawRuns = db
    .query("SELECT * FROM execution_run WHERE project_id = ? ORDER BY last_event_at DESC LIMIT ?")
    .all(pid, limit) as Record<string, unknown>[]
  const rawLinks = db
    .query("SELECT * FROM foreign_run_link WHERE project_id = ? ORDER BY last_verified_at DESC")
    .all(pid) as Record<string, unknown>[]
  const rawBatches = db
    .query("SELECT * FROM commit_batch WHERE project_id = ? ORDER BY committed_at DESC LIMIT ?")
    .all(pid, limit) as Record<string, unknown>[]
  const rawReceipts = db
    .query("SELECT * FROM verification_receipt WHERE project_id = ? ORDER BY completed_at DESC LIMIT ?")
    .all(pid, limit) as Record<string, unknown>[]

  return {
    exists: true,
    projects,
    project,
    worktrees: db.query("SELECT * FROM worktree WHERE project_id = ? ORDER BY updated_at DESC").all(pid) as WorktreeRecord[],
    workstreams,
    workUnits: workstreams.map(toCompatWorkUnit),
    workflowLoops: queryWorkflowLoopTree(db, { projectId: pid, limit }),
    runs: rawRuns.map(hydrateRunCompat),
    foreignRunLinks: rawLinks.map(hydrateForeignLinkCompat),
    turnAnchors: queryTurnAnchorsIndexed(db, { projectId: pid, limit }),
    taskDispatches: queryTaskDispatchesIndexed(db, { projectId: pid, limit }),
    handoffBundles: queryHandoffBundlesIndexed(db, { projectId: pid, limit }),
    commitBatches: rawBatches.map(hydrateCommitBatchCompat),
    deltas: db
      .query(
        `SELECT d.* FROM working_tree_delta d
         JOIN worktree w ON w.worktree_id = d.worktree_id
         WHERE w.project_id = ? ORDER BY d.updated_at DESC`,
      )
      .all(pid) as WorkingTreeDeltaRecord[],
    receipts: rawReceipts.map(hydrateReceiptCompat),
    patterns: db
      .query("SELECT * FROM learned_pattern WHERE project_id = ? ORDER BY last_seen_at DESC LIMIT ?")
      .all(pid, limit) as LearnedPatternRecord[],
    notes: db
      .query("SELECT * FROM retrospective_note WHERE project_id = ? ORDER BY updated_at DESC LIMIT ?")
      .all(pid, limit) as RetrospectiveNoteRecord[],
    modules: queryModuleHierarchy(db, pid, false),
    livingArtifacts,
    docs: livingArtifacts.map(toCompatRepoDoc),
  }
}

export function queryGraphInspectFromDb(db: Database | null, options: GraphInspectOptions = {}): GraphInspectResult {
  const scopedProjectId = options.projectId?.trim() || undefined
  const includeTableCounts = options.includeTableCounts !== false
  const tableCounts: TableRowCountsResult = includeTableCounts
    ? listTableRowCountsFromDb(db, scopedProjectId)
    : {
        exists: db !== null,
        totalRows: 0,
        tables: Object.fromEntries(
          CANONICAL_SCHEMA_OBJECTS.map((obj) => [obj, 0]),
        ) as Record<CanonicalSchemaObject, number>,
      }
  if (!db) return { exists: false, nodes: [], edges: [], ftsHits: [], tableCounts }

  const depth: 1 | 2 = options.depth === 2 ? 2 : 1
  const limit = Math.max(1, Math.min(200, Math.trunc(options.limit ?? 50)))
  const trimmedQuery = options.query?.trim() ?? ""
  let ftsHits: FtsSearchHit[] = trimmedQuery
    ? queryFts5(db, {
        query: trimmedQuery,
        projectId: scopedProjectId,
        kinds: options.kinds as readonly FtsKindFilter[] | undefined,
        matchMode: "and",
        limit,
      })
    : []
  if (trimmedQuery && ftsHits.length === 0) {
    ftsHits = queryFts5(db, {
      query: trimmedQuery,
      projectId: scopedProjectId,
      kinds: options.kinds as readonly FtsKindFilter[] | undefined,
      matchMode: "or",
      limit,
    })
  }

  const nodeCache = new Map<string, GraphInspectNode | null>()
  const getNodeInScope = (id: string): GraphInspectNode | null => {
    if (nodeCache.has(id)) return nodeCache.get(id)!
    const hydrated = hydrateEcosystemGraphNode(db, id)
    const inScope =
      hydrated && (!scopedProjectId || hydrated.projectId === null || hydrated.projectId === scopedProjectId)
        ? hydrated
        : null
    nodeCache.set(id, inScope)
    return inScope
  }

  const seedIds: string[] = []
  if (options.nodeId) {
    const seedNode = getNodeInScope(options.nodeId)
    if (seedNode) seedIds.push(seedNode.id)
  } else if (ftsHits.length > 0) {
    for (const hit of ftsHits.slice(0, 10)) {
      if (getNodeInScope(hit.entityId)) seedIds.push(hit.entityId)
    }
  } else if (!options.query?.trim() && scopedProjectId) {
    const wsRows = db
      .query("SELECT workstream_id FROM workstream WHERE project_id = ? ORDER BY updated_at DESC LIMIT 5")
      .all(scopedProjectId) as Array<{ workstream_id: string }>
    for (const row of wsRows) seedIds.push(row.workstream_id)
    if (seedIds.length === 0) {
      const fallbackSqls = [
        "SELECT run_id AS id FROM execution_run WHERE project_id = ? ORDER BY last_event_at DESC LIMIT 4",
        "SELECT batch_id AS id FROM commit_batch WHERE project_id = ? AND is_reachable = 1 ORDER BY committed_at DESC LIMIT 4",
        "SELECT module_id AS id FROM module_node WHERE project_id = ? ORDER BY root_path ASC LIMIT 4",
        "SELECT receipt_id AS id FROM verification_receipt WHERE project_id = ? ORDER BY completed_at DESC LIMIT 3",
        "SELECT retro_id AS id FROM retrospective_note WHERE project_id = ? ORDER BY updated_at DESC LIMIT 3",
      ] as const
      const maxSeeds = Math.min(limit, 12)
      for (const sql of fallbackSqls) {
        const rows = db.query(sql).all(scopedProjectId) as Array<{ id: string }>
        for (const row of rows) {
          if (!seedIds.includes(row.id) && seedIds.length < maxSeeds) {
            seedIds.push(row.id)
          }
        }
      }
    }
  }

  const visitedIds = new Set<string>(seedIds)
  const edgeMap = new Map<string, GraphInspectEdge>()
  let frontier = [...seedIds]

  for (let hop = 0; hop < depth && frontier.length > 0; hop += 1) {
    const nextFrontier: string[] = []
    for (const currentId of frontier) {
      const explicitEdges: EcosystemEdgeRecord[] = queryEcosystemEdges(db, {
        nodeId: currentId,
        activeOnly: true,
        limit: 100,
      })
      for (const ge of explicitEdges) {
        const neighborId = ge.src_id === currentId ? ge.dst_id : ge.src_id
        if (!getNodeInScope(neighborId)) continue
        const key = `${ge.src_id}\0${ge.dst_id}\0${ge.edge_kind}`
        if (!edgeMap.has(key)) {
          edgeMap.set(key, {
            src_id: ge.src_id,
            dst_id: ge.dst_id,
            edge_kind: ge.edge_kind,
            source: "graph_edge",
            weight: ge.weight,
            confidence: ge.confidence,
            evidence_ref: ge.evidence_ref,
          })
        }
        if (!visitedIds.has(neighborId) && visitedIds.size < limit) {
          visitedIds.add(neighborId)
          nextFrontier.push(neighborId)
        }
      }
      for (const { neighborId, edge } of collectEcosystemFkNeighbors(db, currentId)) {
        if (!getNodeInScope(neighborId)) continue
        const key = `${edge.src_id}\0${edge.dst_id}\0${edge.edge_kind}`
        if (!edgeMap.has(key)) edgeMap.set(key, edge)
        if (!visitedIds.has(neighborId) && visitedIds.size < limit) {
          visitedIds.add(neighborId)
          nextFrontier.push(neighborId)
        }
      }
    }
    frontier = nextFrontier
  }

  const kindFilter = options.kinds && options.kinds.length > 0 ? new Set(options.kinds) : null
  const nodes: GraphInspectNode[] = []
  for (const id of visitedIds) {
    const hydrated = getNodeInScope(id)
    if (!hydrated) continue
    if (
      kindFilter &&
      id !== options.nodeId &&
      !kindFilter.has(hydrated.kind) &&
      !(hydrated.kind === "decision" && kindFilter.has("retrospective_note")) &&
      !(hydrated.kind === "workstream" && kindFilter.has("work_unit")) &&
      !(hydrated.kind === "living_artifact" && kindFilter.has("repo_doc"))
    ) {
      continue
    }
    nodes.push(hydrated)
  }

  const keptNodes = nodes.slice(0, limit)
  const keptIds = new Set(keptNodes.map((n) => n.id))
  const keptEdges = [...edgeMap.values()].filter((e) => keptIds.has(e.src_id) && keptIds.has(e.dst_id))
  return { exists: true, nodes: keptNodes, edges: keptEdges, ftsHits, tableCounts }
}

function emptyOrient(exists: boolean): OrientDataResult {
  return {
    exists,
    project: null,
    worktrees: [],
    activeWorkstreams: [],
    activeWorkUnits: [],
    activeLoops: [],
    recentCommits: [],
    recentRuns: [],
    foreignRunLinks: [],
    recentEpochs: [],
    deltas: [],
    modules: [],
    recentReceipts: [],
    activePatterns: [],
    activeDecisions: [],
    livingArtifacts: [],
    docs: [],
  }
}

export function queryOrientDataFromDb(db: Database | null, options: OrientQueryOptions = {}): OrientDataResult {
  if (!db) return emptyOrient(false)
  const project = resolveProject(db, options.projectId, options.canonicalRoot)
  if (!project) return emptyOrient(true)

  const pid = project.project_id
  const modules = queryModuleHierarchy(db, pid, false)
  const allPatterns = db
    .query("SELECT * FROM learned_pattern WHERE project_id = ? AND valid_to IS NULL ORDER BY occurrences DESC, last_seen_at DESC LIMIT 30")
    .all(pid) as LearnedPatternRecord[]
  const normPaths = (options.paths ?? []).map((p) => normalizeRepoPath(p, project.canonical_root)).filter(Boolean)
  const matchingModuleIds = new Set(
    modules
      .filter((m) =>
        normPaths.some((p) => m.root_path === "." || p === m.root_path || p.startsWith(`${m.root_path.replace(/\/+$/, "")}/`)),
      )
      .map((m) => m.module_id),
  )
  const activePatterns =
    normPaths.length === 0
      ? allPatterns
      : [...allPatterns].sort((a, b) => {
          const aMatch = a.module_id && matchingModuleIds.has(a.module_id) ? 1 : 0
          const bMatch = b.module_id && matchingModuleIds.has(b.module_id) ? 1 : 0
          return aMatch !== bMatch ? bMatch - aMatch : b.occurrences - a.occurrences
        })

  const activeWorkstreams = db
    .query(
      `SELECT * FROM workstream
       WHERE project_id = ? AND status IN ('discovered', 'active', 'blocked', 'engineering_verified', 'uat_pending')
       ORDER BY last_active_at DESC LIMIT 20`,
    )
    .all(pid) as WorkstreamRecord[]
  const livingArtifacts = queryLivingArtifacts(db, { projectId: pid, limit: 50 })
  const rawBatches = db
    .query("SELECT * FROM commit_batch WHERE project_id = ? AND is_reachable = 1 ORDER BY committed_at DESC LIMIT 20")
    .all(pid) as Record<string, unknown>[]
  const rawRuns = options.runId
    ? (db
        .query(
          "SELECT * FROM execution_run WHERE project_id = ? AND (depth = 0 OR run_id = ?) ORDER BY CASE WHEN run_id = ? THEN 0 ELSE 1 END, last_event_at DESC LIMIT 20",
        )
        .all(pid, options.runId, options.runId) as Record<string, unknown>[])
    : (db
        .query("SELECT * FROM execution_run WHERE project_id = ? AND depth = 0 ORDER BY last_event_at DESC LIMIT 20")
        .all(pid) as Record<string, unknown>[])
  const rawLinks = db
    .query("SELECT * FROM foreign_run_link WHERE project_id = ? ORDER BY last_verified_at DESC")
    .all(pid) as Record<string, unknown>[]
  const rawEpochs = options.runId
    ? (db
        .query("SELECT * FROM compaction_epoch WHERE project_id = ? AND run_id = ? ORDER BY seq DESC LIMIT 10")
        .all(pid, options.runId) as Record<string, unknown>[])
    : (db
        .query("SELECT * FROM compaction_epoch WHERE project_id = ? ORDER BY ended_at DESC LIMIT 10")
        .all(pid) as Record<string, unknown>[])
  const rawReceipts = db
    .query("SELECT * FROM verification_receipt WHERE project_id = ? ORDER BY completed_at DESC LIMIT 20")
    .all(pid) as Record<string, unknown>[]

  return {
    exists: true,
    project,
    worktrees: db.query("SELECT * FROM worktree WHERE project_id = ? ORDER BY updated_at DESC").all(pid) as WorktreeRecord[],
    activeWorkstreams,
    activeWorkUnits: activeWorkstreams.map(toCompatWorkUnit),
    activeLoops: queryWorkflowLoopTree(db, { projectId: pid, limit: 20 }),
    recentCommits: rawBatches.map(hydrateCommitBatchCompat),
    recentRuns: rawRuns.map(hydrateRunCompat),
    foreignRunLinks: rawLinks.map(hydrateForeignLinkCompat),
    recentEpochs: rawEpochs.map(hydrateEpochCompat),
    deltas: db
      .query(
        `SELECT d.* FROM working_tree_delta d
         JOIN worktree w ON w.worktree_id = d.worktree_id
         WHERE w.project_id = ? ORDER BY d.updated_at DESC`,
      )
      .all(pid) as WorkingTreeDeltaRecord[],
    modules,
    recentReceipts: rawReceipts.map(hydrateReceiptCompat),
    activePatterns,
    activeDecisions: db
      .query(
        "SELECT * FROM retrospective_note WHERE project_id = ? AND kind = 'decision' AND status = 'active' AND valid_to IS NULL ORDER BY updated_at DESC LIMIT 20",
      )
      .all(pid) as RetrospectiveNoteRecord[],
    livingArtifacts,
    docs: livingArtifacts.map(toCompatRepoDoc),
  }
}

function emptyImpact(exists: boolean): ImpactDataResult {
  return {
    exists,
    project: null,
    targetPaths: [],
    cochangeNeighbors: [],
    affectedModules: [],
    receipts: [],
    matchingPatterns: [],
    linkedArtifacts: [],
    linkedDocs: [],
  }
}

export function queryImpactDataFromDb(db: Database | null, options: ImpactQueryOptions): ImpactDataResult {
  if (!db) return emptyImpact(false)
  const project = resolveProject(db, options.projectId, options.canonicalRoot)
  if (!project) return emptyImpact(true)

  const pid = project.project_id
  const targetPaths = [...new Set(options.paths.map((p) => normalizeRepoPath(p, project.canonical_root)).filter(Boolean))]
  const targetSet = new Set(targetPaths)
  const impactedPathSet = new Set(targetPaths)
  const cochangeNeighbors: ImpactCoChangeNeighbor[] = []

  for (const edge of queryCochangeNeighborsForPaths(db, pid, targetPaths) as CoChangeEdgeRecord[]) {
    if (targetSet.has(edge.path_a)) {
      cochangeNeighbors.push({
        sourcePath: edge.path_a,
        neighborPath: edge.path_b,
        coCommits: edge.co_commits,
        probability: edge.prob_b_given_a,
      })
      impactedPathSet.add(edge.path_b)
    } else if (targetSet.has(edge.path_b)) {
      cochangeNeighbors.push({
        sourcePath: edge.path_b,
        neighborPath: edge.path_a,
        coCommits: edge.co_commits,
        probability: edge.prob_a_given_b,
      })
      impactedPathSet.add(edge.path_a)
    }
  }
  cochangeNeighbors.sort((a, b) => b.probability - a.probability || b.coCommits - a.coCommits)

  const allImpactedPaths = [...impactedPathSet]
  const modules = queryModuleHierarchy(db, pid, false)
  const affectedModules = modules.filter((m) => {
    const root = m.root_path.replace(/\/+$/, "")
    return allImpactedPaths.some((p) => root === "." || p === root || p.startsWith(`${root}/`))
  })
  const affectedModuleIds = new Set(affectedModules.map((m) => m.module_id))

  const rawReceipts = db
    .query("SELECT * FROM verification_receipt WHERE project_id = ? ORDER BY completed_at DESC LIMIT 100")
    .all(pid) as Record<string, unknown>[]
  const receipts = rawReceipts
    .map(hydrateReceiptCompat)
    .filter(
      (r) =>
        (r.module_id !== null && affectedModuleIds.has(r.module_id)) ||
        safeParseJsonKeys(r.covered_paths_sha256_json).some((k) => impactedPathSet.has(normalizeRepoPath(k))),
    )

  const matchingPatterns = (
    db
      .query("SELECT * FROM learned_pattern WHERE project_id = ? AND valid_to IS NULL ORDER BY occurrences DESC, last_seen_at DESC")
      .all(pid) as LearnedPatternRecord[]
  ).filter((p) => {
    if (p.module_id && affectedModuleIds.has(p.module_id)) return true
    if (p.trigger_glob === "**/*") return true
    const prefix = p.trigger_glob.split("*")[0]?.replace(/\/+$/, "") ?? ""
    return prefix.length > 0 && allImpactedPaths.some((tp) => tp.startsWith(prefix))
  })

  const linkedArtifacts = queryLivingArtifacts(db, { projectId: pid, limit: 200 }).filter(
    (art) =>
      impactedPathSet.has(art.rel_path) ||
      (art.owning_module_id !== null && affectedModuleIds.has(art.owning_module_id)),
  )

  return {
    exists: true,
    project,
    targetPaths,
    cochangeNeighbors,
    affectedModules,
    receipts,
    matchingPatterns,
    linkedArtifacts,
    linkedDocs: linkedArtifacts.map(toCompatRepoDoc),
  }
}
