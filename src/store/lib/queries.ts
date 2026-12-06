import { realpathSync } from "node:fs"
import type { Database } from "bun:sqlite"
import {
  normalizeRepoPath,
  type CoChangeEdgeRecord,
  type CommitBatchRecord,
  type CompactionEpochRecord,
  type ExecutionRunRecord,
  type ForeignRunLinkRecord,
  type GraphEdgeRecord,
  type LearnedPatternRecord,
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
  readonly workUnits: readonly WorkUnitRecord[]
  readonly runs: readonly ExecutionRunRecord[]
  readonly foreignRunLinks: readonly ForeignRunLinkRecord[]
  readonly commitBatches: readonly CommitBatchRecord[]
  readonly deltas: readonly WorkingTreeDeltaRecord[]
  readonly receipts: readonly VerificationReceiptRecord[]
  readonly patterns: readonly LearnedPatternRecord[]
  readonly notes: readonly RetrospectiveNoteRecord[]
  readonly modules: readonly ModuleNodeRecord[]
  readonly docs: readonly RepoDocRecord[]
}

export interface GraphInspectOptions {
  readonly projectId?: string
  readonly nodeId?: string
  readonly query?: string
  readonly depth?: 1 | 2
  readonly kinds?: readonly string[]
  readonly limit?: number
}

export interface GraphInspectNode {
  readonly id: string
  readonly kind: string
  readonly projectId: string | null
  readonly title: string
  readonly summary: string
  readonly paths: readonly string[]
  readonly status?: string
}

export interface GraphInspectEdge {
  readonly src_id: string
  readonly dst_id: string
  readonly edge_kind: string
  readonly source: "graph_edge" | "fk"
  readonly weight: number
  readonly confidence: number
  readonly evidence_ref: string | null
}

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
  readonly activeWorkUnits: readonly WorkUnitRecord[]
  readonly recentCommits: readonly CommitBatchRecord[]
  readonly recentRuns: readonly ExecutionRunRecord[]
  readonly foreignRunLinks: readonly ForeignRunLinkRecord[]
  readonly recentEpochs: readonly CompactionEpochRecord[]
  readonly deltas: readonly WorkingTreeDeltaRecord[]
  readonly modules: readonly ModuleNodeRecord[]
  readonly recentReceipts: readonly VerificationReceiptRecord[]
  readonly activePatterns: readonly LearnedPatternRecord[]
  readonly activeDecisions: readonly RetrospectiveNoteRecord[]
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
  "work_unit",
  "execution_run",
  "commit_batch",
  "git_file_event",
  "repo_doc",
  "cochange_edge",
  "compaction_epoch",
  "verification_receipt",
  "learned_pattern",
  "retrospective_note",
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
    } else if (name === "working_tree_delta") {
      row = db
        .query(
          `SELECT COUNT(*) AS cnt FROM working_tree_delta d
           JOIN worktree w ON w.worktree_id = d.worktree_id
           WHERE w.project_id = ?`,
        )
        .get(scopedPid) as { cnt?: number } | null
    } else if (name === "foreign_run_link") {
      row = db
        .query(
          `SELECT COUNT(*) AS cnt FROM foreign_run_link fl
           JOIN execution_run er ON er.run_id = fl.host_run_id
           WHERE er.project_id = ?`,
        )
        .get(scopedPid) as { cnt?: number } | null
    } else {
      row = db
        .query(
          `WITH project_entities(id) AS (
             SELECT project_id FROM project WHERE project_id = ?
             UNION SELECT worktree_id FROM worktree WHERE project_id = ?
             UNION SELECT module_id FROM module_node WHERE project_id = ?
             UNION SELECT work_unit_id FROM work_unit WHERE project_id = ?
             UNION SELECT run_id FROM execution_run WHERE project_id = ?
             UNION SELECT batch_id FROM commit_batch WHERE project_id = ?
             UNION SELECT doc_id FROM repo_doc WHERE project_id = ?
             UNION SELECT epoch_id FROM compaction_epoch WHERE project_id = ?
             UNION SELECT receipt_id FROM verification_receipt WHERE project_id = ?
             UNION SELECT pattern_id FROM learned_pattern WHERE project_id = ?
             UNION SELECT retro_id FROM retrospective_note WHERE project_id = ?
           )
           SELECT COUNT(*) AS cnt FROM graph_edge
           WHERE src_id IN (SELECT id FROM project_entities)
             AND dst_id IN (SELECT id FROM project_entities)`,
        )
        .get(
          scopedPid,
          scopedPid,
          scopedPid,
          scopedPid,
          scopedPid,
          scopedPid,
          scopedPid,
          scopedPid,
          scopedPid,
          scopedPid,
          scopedPid,
        ) as { cnt?: number } | null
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

function safeParseJsonArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : []
  } catch {
    // intentional: malformed JSON metadata falls back to empty array on read
    return []
  }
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
    exists, projects, project: null, worktrees: [], workUnits: [], runs: [], foreignRunLinks: [],
    commitBatches: [], deltas: [], receipts: [], patterns: [], notes: [], modules: [], docs: [],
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
  return {
    exists: true,
    projects,
    project,
    worktrees: db.query("SELECT * FROM worktree WHERE project_id = ? ORDER BY updated_at DESC").all(pid) as WorktreeRecord[],
    workUnits: db.query("SELECT * FROM work_unit WHERE project_id = ? ORDER BY updated_at DESC LIMIT ?").all(pid, limit) as WorkUnitRecord[],
    runs: db.query("SELECT * FROM execution_run WHERE project_id = ? ORDER BY last_active_at DESC LIMIT ?").all(pid, limit) as ExecutionRunRecord[],
    foreignRunLinks: db
      .query(
        `SELECT fl.* FROM foreign_run_link fl
         JOIN execution_run er ON er.run_id = fl.host_run_id
         WHERE er.project_id = ? ORDER BY fl.observed_at DESC`,
      )
      .all(pid) as ForeignRunLinkRecord[],
    commitBatches: db.query("SELECT * FROM commit_batch WHERE project_id = ? ORDER BY seq_order DESC LIMIT ?").all(pid, limit) as CommitBatchRecord[],
    deltas: db
      .query(
        `SELECT d.* FROM working_tree_delta d
         JOIN worktree w ON w.worktree_id = d.worktree_id
         WHERE w.project_id = ? ORDER BY d.updated_at DESC`,
      )
      .all(pid) as WorkingTreeDeltaRecord[],
    receipts: db.query("SELECT * FROM verification_receipt WHERE project_id = ? ORDER BY executed_at DESC LIMIT ?").all(pid, limit) as VerificationReceiptRecord[],
    patterns: db.query("SELECT * FROM learned_pattern WHERE project_id = ? ORDER BY last_seen_at DESC LIMIT ?").all(pid, limit) as LearnedPatternRecord[],
    notes: db.query("SELECT * FROM retrospective_note WHERE project_id = ? ORDER BY updated_at DESC LIMIT ?").all(pid, limit) as RetrospectiveNoteRecord[],
    modules: db.query("SELECT * FROM module_node WHERE project_id = ? ORDER BY root_path ASC").all(pid) as ModuleNodeRecord[],
    docs: db.query("SELECT * FROM repo_doc WHERE project_id = ? ORDER BY rel_path ASC").all(pid) as RepoDocRecord[],
  }
}

function hydrateNodeById(db: Database, id: string): GraphInspectNode | null {
  const wu = db.query("SELECT * FROM work_unit WHERE work_unit_id = ?").get(id) as WorkUnitRecord | null
  if (wu) {
    return {
      id: wu.work_unit_id,
      kind: "work_unit",
      projectId: wu.project_id,
      title: wu.title,
      summary: `${wu.kind} (${wu.status})${wu.external_ref ? ` [${wu.external_ref}]` : ""}`,
      paths: safeParseJsonArray(wu.target_modules_json),
      status: wu.status,
    }
  }
  const run = db.query("SELECT * FROM execution_run WHERE run_id = ?").get(id) as ExecutionRunRecord | null
  if (run) {
    return {
      id: run.run_id,
      kind: "execution_run",
      projectId: run.project_id,
      title: run.title || `${run.harness} ${run.mode}`,
      summary: `${run.harness} (${run.status}) steps=${run.step_count}`,
      paths: [],
      status: run.status,
    }
  }
  const ep = db.query("SELECT * FROM compaction_epoch WHERE epoch_id = ?").get(id) as CompactionEpochRecord | null
  if (ep) {
    return {
      id: ep.epoch_id,
      kind: "compaction_epoch",
      projectId: ep.project_id,
      title: `Epoch #${ep.seq} (${ep.kind})`,
      summary: ep.summary_md,
      paths: safeParseJsonArray(ep.touched_paths_json),
    }
  }
  const cb = db.query("SELECT * FROM commit_batch WHERE batch_id = ?").get(id) as CommitBatchRecord | null
  if (cb) {
    return {
      id: cb.batch_id,
      kind: "commit_batch",
      projectId: cb.project_id,
      title: `${cb.commit_sha.slice(0, 8)} ${cb.summary}`,
      summary: `${cb.sector} (${cb.file_count} files)`,
      paths: safeParseJsonArray(cb.paths_json),
    }
  }
  const rcpt = db.query("SELECT * FROM verification_receipt WHERE receipt_id = ?").get(id) as VerificationReceiptRecord | null
  if (rcpt) {
    return {
      id: rcpt.receipt_id,
      kind: "verification_receipt",
      projectId: rcpt.project_id,
      title: `${rcpt.command} (${rcpt.outcome})`,
      summary: rcpt.output_excerpt || `exit=${rcpt.exit_code}`,
      paths: safeParseJsonKeys(rcpt.covered_paths_sha256_json),
      status: rcpt.is_stale === 1 ? "stale" : rcpt.outcome,
    }
  }
  const pat = db.query("SELECT * FROM learned_pattern WHERE pattern_id = ?").get(id) as LearnedPatternRecord | null
  if (pat) {
    return {
      id: pat.pattern_id,
      kind: "learned_pattern",
      projectId: pat.project_id,
      title: `${pat.category}: ${pat.symptom}`,
      summary: pat.fix_rule,
      paths: [pat.trigger_glob],
    }
  }
  const note = db.query("SELECT * FROM retrospective_note WHERE retro_id = ?").get(id) as RetrospectiveNoteRecord | null
  if (note) {
    return {
      id: note.retro_id,
      kind: note.kind === "decision" ? "decision" : "retrospective_note",
      projectId: note.project_id,
      title: `${note.kind} (${note.category})`,
      summary: note.summary,
      paths: [note.target_ref],
      status: note.status,
    }
  }
  const doc = db.query("SELECT * FROM repo_doc WHERE doc_id = ?").get(id) as RepoDocRecord | null
  if (doc) {
    return {
      id: doc.doc_id,
      kind: "repo_doc",
      projectId: doc.project_id,
      title: doc.title,
      summary: doc.summary_1line,
      paths: [doc.rel_path],
      status: doc.freshness_state,
    }
  }
  const mod = db.query("SELECT * FROM module_node WHERE module_id = ?").get(id) as ModuleNodeRecord | null
  if (mod) {
    return {
      id: mod.module_id,
      kind: "module_node",
      projectId: mod.project_id,
      title: mod.name,
      summary: `${mod.kind} (${mod.language_primary})`,
      paths: [mod.root_path],
    }
  }
  const wt = db.query("SELECT * FROM worktree WHERE worktree_id = ?").get(id) as WorktreeRecord | null
  if (wt) {
    return {
      id: wt.worktree_id,
      kind: "worktree",
      projectId: wt.project_id,
      title: wt.branch ?? wt.path,
      summary: `ahead=${wt.ahead_count} behind=${wt.behind_count}`,
      paths: [wt.path],
    }
  }
  const prj = db.query("SELECT * FROM project WHERE project_id = ?").get(id) as ProjectRecord | null
  return prj
    ? { id: prj.project_id, kind: "project", projectId: prj.project_id, title: prj.name, summary: prj.canonical_root, paths: [prj.canonical_root] }
    : null
}

function collectFkNeighbors(
  db: Database,
  nodeId: string,
): Array<{ neighborId: string; edge: GraphInspectEdge }> {
  const out: Array<{ neighborId: string; edge: GraphInspectEdge }> = []
  const add = (src: string, dst: string, kind: string) => {
    const neighborId = src === nodeId ? dst : src
    if (!neighborId || neighborId === nodeId) return
    out.push({
      neighborId,
      edge: { src_id: src, dst_id: dst, edge_kind: kind, source: "fk", weight: 1, confidence: 1, evidence_ref: null },
    })
  }
  const qIds = (sql: string) => db.query(sql).all(nodeId) as Array<{ id: string }>

  const run = db.query("SELECT work_unit_id, parent_run_id, supersedes_run_id, worktree_id FROM execution_run WHERE run_id = ?").get(nodeId) as {
    work_unit_id: string | null
    parent_run_id: string | null
    supersedes_run_id: string | null
    worktree_id: string | null
  } | null
  if (run) {
    if (run.work_unit_id) add(nodeId, run.work_unit_id, "belongs_to_work_unit")
    if (run.parent_run_id) add(nodeId, run.parent_run_id, "child_of_run")
    if (run.supersedes_run_id) add(nodeId, run.supersedes_run_id, "supersedes")
    if (run.worktree_id) add(nodeId, run.worktree_id, "runs_in_worktree")
  }
  for (const r of qIds("SELECT run_id AS id FROM execution_run WHERE parent_run_id = ?")) add(r.id, nodeId, "child_of_run")
  for (const r of qIds("SELECT run_id AS id FROM execution_run WHERE supersedes_run_id = ?")) add(r.id, nodeId, "supersedes")
  for (const l of db.query("SELECT * FROM foreign_run_link WHERE host_run_id = ? OR foreign_run_id = ?").all(nodeId, nodeId) as ForeignRunLinkRecord[]) {
    add(l.host_run_id, l.foreign_run_id, l.link_kind)
  }
  for (const r of qIds("SELECT epoch_id AS id FROM compaction_epoch WHERE run_id = ?")) add(r.id, nodeId, "epoch_of_run")
  for (const r of qIds("SELECT receipt_id AS id FROM verification_receipt WHERE run_id = ?")) add(r.id, nodeId, "verified_in_run")
  for (const r of qIds("SELECT batch_id AS id FROM commit_batch WHERE attributed_run_id = ?")) add(r.id, nodeId, "attributed_to_run")

  for (const r of qIds("SELECT run_id AS id FROM execution_run WHERE work_unit_id = ?")) add(r.id, nodeId, "belongs_to_work_unit")
  for (const r of qIds("SELECT batch_id AS id FROM commit_batch WHERE work_unit_id = ?")) add(r.id, nodeId, "commit_for_work_unit")
  for (const r of qIds("SELECT receipt_id AS id FROM verification_receipt WHERE work_unit_id = ?")) add(r.id, nodeId, "receipt_for_work_unit")

  const ep = db.query("SELECT run_id FROM compaction_epoch WHERE epoch_id = ?").get(nodeId) as { run_id: string } | null
  if (ep) add(nodeId, ep.run_id, "epoch_of_run")

  const rcpt = db.query("SELECT work_unit_id, run_id, module_id FROM verification_receipt WHERE receipt_id = ?").get(nodeId) as {
    work_unit_id: string | null
    run_id: string | null
    module_id: string | null
  } | null
  if (rcpt) {
    if (rcpt.work_unit_id) add(nodeId, rcpt.work_unit_id, "receipt_for_work_unit")
    if (rcpt.run_id) add(nodeId, rcpt.run_id, "verified_in_run")
    if (rcpt.module_id) add(nodeId, rcpt.module_id, "covers_module")
  }
  for (const p of db
    .query("SELECT pattern_id, failing_receipt_id, passing_receipt_id FROM learned_pattern WHERE failing_receipt_id = ? OR passing_receipt_id = ?")
    .all(nodeId, nodeId) as Array<{ pattern_id: string; failing_receipt_id: string | null; passing_receipt_id: string | null }>) {
    if (p.failing_receipt_id) add(p.pattern_id, p.failing_receipt_id, "learned_from_failure")
    if (p.passing_receipt_id) add(p.pattern_id, p.passing_receipt_id, "verified_by_pass")
  }
  const pat = db.query("SELECT failing_receipt_id, passing_receipt_id, module_id FROM learned_pattern WHERE pattern_id = ?").get(nodeId) as {
    failing_receipt_id: string | null
    passing_receipt_id: string | null
    module_id: string | null
  } | null
  if (pat) {
    if (pat.failing_receipt_id) add(nodeId, pat.failing_receipt_id, "learned_from_failure")
    if (pat.passing_receipt_id) add(nodeId, pat.passing_receipt_id, "verified_by_pass")
    if (pat.module_id) add(nodeId, pat.module_id, "applies_to_module")
  }
  return out
}

export function queryGraphInspectFromDb(db: Database | null, options: GraphInspectOptions = {}): GraphInspectResult {
  const scopedProjectId = options.projectId?.trim() || undefined
  const tableCounts = listTableRowCountsFromDb(db, scopedProjectId)
  if (!db) return { exists: false, nodes: [], edges: [], ftsHits: [], tableCounts }

  const depth: 1 | 2 = options.depth === 2 ? 2 : 1
  const limit = Math.max(1, Math.min(200, Math.trunc(options.limit ?? 50)))
  const ftsHits = options.query
    ? queryFts5(db, {
        query: options.query,
        projectId: scopedProjectId,
        kinds: options.kinds as readonly FtsKindFilter[] | undefined,
        limit,
      })
    : []

  const nodeCache = new Map<string, GraphInspectNode | null>()
  const getNodeInScope = (id: string): GraphInspectNode | null => {
    if (nodeCache.has(id)) return nodeCache.get(id)!
    const hydrated = hydrateNodeById(db, id)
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
    if (seedNode) {
      seedIds.push(seedNode.id)
    }
  } else if (ftsHits.length > 0) {
    for (const hit of ftsHits.slice(0, 10)) {
      if (getNodeInScope(hit.entityId)) seedIds.push(hit.entityId)
    }
  } else if (!options.query?.trim() && scopedProjectId) {
    const wuRows = db
      .query("SELECT work_unit_id FROM work_unit WHERE project_id = ? ORDER BY updated_at DESC LIMIT 5")
      .all(scopedProjectId) as Array<{ work_unit_id: string }>
    for (const row of wuRows) seedIds.push(row.work_unit_id)
    if (seedIds.length === 0) {
      const fallbackSqls = [
        "SELECT run_id AS id FROM execution_run WHERE project_id = ? ORDER BY last_active_at DESC LIMIT 4",
        "SELECT batch_id AS id FROM commit_batch WHERE project_id = ? AND is_reachable = 1 ORDER BY seq_order DESC LIMIT 4",
        "SELECT module_id AS id FROM module_node WHERE project_id = ? ORDER BY root_path ASC LIMIT 4",
        "SELECT receipt_id AS id FROM verification_receipt WHERE project_id = ? ORDER BY executed_at DESC LIMIT 3",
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
      const explicitEdges = db
        .query("SELECT * FROM graph_edge WHERE src_id = ? OR dst_id = ?")
        .all(currentId, currentId) as GraphEdgeRecord[]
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
      for (const { neighborId, edge } of collectFkNeighbors(db, currentId)) {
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
      !(hydrated.kind === "decision" && kindFilter.has("retrospective_note"))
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
    exists, project: null, worktrees: [], activeWorkUnits: [], recentCommits: [], recentRuns: [],
    foreignRunLinks: [], recentEpochs: [], deltas: [], modules: [], recentReceipts: [],
    activePatterns: [], activeDecisions: [], docs: [],
  }
}

export function queryOrientDataFromDb(db: Database | null, options: OrientQueryOptions = {}): OrientDataResult {
  if (!db) return emptyOrient(false)
  const project = resolveProject(db, options.projectId, options.canonicalRoot)
  if (!project) return emptyOrient(true)

  const pid = project.project_id
  const modules = db.query("SELECT * FROM module_node WHERE project_id = ? ORDER BY root_path ASC").all(pid) as ModuleNodeRecord[]
  const allPatterns = db
    .query("SELECT * FROM learned_pattern WHERE project_id = ? ORDER BY occurrences DESC, last_seen_at DESC LIMIT 30")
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

  return {
    exists: true,
    project,
    worktrees: db.query("SELECT * FROM worktree WHERE project_id = ? ORDER BY updated_at DESC").all(pid) as WorktreeRecord[],
    activeWorkUnits: db
      .query(
        `SELECT * FROM work_unit
         WHERE project_id = ? AND status IN ('discovered', 'active', 'blocked', 'engineering_verified', 'uat_pending')
         ORDER BY updated_at DESC LIMIT 20`,
      )
      .all(pid) as WorkUnitRecord[],
    recentCommits: db
      .query("SELECT * FROM commit_batch WHERE project_id = ? AND is_reachable = 1 ORDER BY seq_order DESC LIMIT 20")
      .all(pid) as CommitBatchRecord[],
    recentRuns: db
      .query("SELECT * FROM execution_run WHERE project_id = ? ORDER BY last_active_at DESC LIMIT 20")
      .all(pid) as ExecutionRunRecord[],
    foreignRunLinks: db
      .query(
        `SELECT fl.* FROM foreign_run_link fl
         JOIN execution_run er ON er.run_id = fl.host_run_id
         WHERE er.project_id = ? ORDER BY fl.observed_at DESC`,
      )
      .all(pid) as ForeignRunLinkRecord[],
    recentEpochs: options.runId
      ? (db
          .query("SELECT * FROM compaction_epoch WHERE project_id = ? AND run_id = ? ORDER BY seq DESC LIMIT 10")
          .all(pid, options.runId) as CompactionEpochRecord[])
      : (db
          .query("SELECT * FROM compaction_epoch WHERE project_id = ? ORDER BY created_at DESC LIMIT 10")
          .all(pid) as CompactionEpochRecord[]),
    deltas: db
      .query(
        `SELECT d.* FROM working_tree_delta d
         JOIN worktree w ON w.worktree_id = d.worktree_id
         WHERE w.project_id = ? ORDER BY d.updated_at DESC`,
      )
      .all(pid) as WorkingTreeDeltaRecord[],
    modules,
    recentReceipts: db
      .query("SELECT * FROM verification_receipt WHERE project_id = ? ORDER BY executed_at DESC LIMIT 20")
      .all(pid) as VerificationReceiptRecord[],
    activePatterns,
    activeDecisions: db
      .query(
        "SELECT * FROM retrospective_note WHERE project_id = ? AND kind = 'decision' AND status = 'active' ORDER BY updated_at DESC LIMIT 20",
      )
      .all(pid) as RetrospectiveNoteRecord[],
    docs: db.query("SELECT * FROM repo_doc WHERE project_id = ? ORDER BY rel_path ASC LIMIT 50").all(pid) as RepoDocRecord[],
  }
}

function emptyImpact(exists: boolean): ImpactDataResult {
  return {
    exists, project: null, targetPaths: [], cochangeNeighbors: [], affectedModules: [],
    receipts: [], matchingPatterns: [], linkedDocs: [],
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

  for (const edge of db.query("SELECT * FROM cochange_edge WHERE project_id = ?").all(pid) as CoChangeEdgeRecord[]) {
    if (targetSet.has(edge.path_a)) {
      cochangeNeighbors.push({ sourcePath: edge.path_a, neighborPath: edge.path_b, coCommits: edge.co_commits, probability: edge.prob_b_given_a })
      impactedPathSet.add(edge.path_b)
    } else if (targetSet.has(edge.path_b)) {
      cochangeNeighbors.push({ sourcePath: edge.path_b, neighborPath: edge.path_a, coCommits: edge.co_commits, probability: edge.prob_a_given_b })
      impactedPathSet.add(edge.path_a)
    }
  }
  cochangeNeighbors.sort((a, b) => b.probability - a.probability || b.coCommits - a.coCommits)

  const allImpactedPaths = [...impactedPathSet]
  const modules = db.query("SELECT * FROM module_node WHERE project_id = ?").all(pid) as ModuleNodeRecord[]
  const affectedModules = modules.filter((m) => {
    const root = m.root_path.replace(/\/+$/, "")
    return allImpactedPaths.some((p) => root === "." || p === root || p.startsWith(`${root}/`))
  })
  const affectedModuleIds = new Set(affectedModules.map((m) => m.module_id))
  const affectedModulePaths = new Set(affectedModules.map((m) => m.root_path))

  const receipts = (
    db.query("SELECT * FROM verification_receipt WHERE project_id = ? ORDER BY executed_at DESC LIMIT 100").all(pid) as VerificationReceiptRecord[]
  ).filter(
    (r) =>
      (r.module_id !== null && affectedModuleIds.has(r.module_id)) ||
      safeParseJsonKeys(r.covered_paths_sha256_json).some((k) => impactedPathSet.has(normalizeRepoPath(k))),
  )

  const matchingPatterns = (
    db.query("SELECT * FROM learned_pattern WHERE project_id = ? ORDER BY occurrences DESC, last_seen_at DESC").all(pid) as LearnedPatternRecord[]
  ).filter((p) => {
    if (p.module_id && affectedModuleIds.has(p.module_id)) return true
    if (p.trigger_glob === "**/*") return true
    const prefix = p.trigger_glob.split("*")[0]?.replace(/\/+$/, "") ?? ""
    return prefix.length > 0 && allImpactedPaths.some((tp) => tp.startsWith(prefix))
  })

  const linkedDocs = (
    db.query("SELECT * FROM repo_doc WHERE project_id = ?").all(pid) as RepoDocRecord[]
  ).filter((doc) => {
    if (impactedPathSet.has(doc.rel_path)) return true
    return safeParseJsonArray(doc.linked_modules_json).some((m) => affectedModuleIds.has(m) || affectedModulePaths.has(m))
  })

  return { exists: true, project, targetPaths, cochangeNeighbors, affectedModules, receipts, matchingPatterns, linkedDocs }
}
