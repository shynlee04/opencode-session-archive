import type { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import path from "node:path"
import type {
  ClassificationTagRecord,
  CoChangeEdgeRecord,
  CommitBatchRecord,
  GitFileEventRecord,
  LivingArtifactFamily,
  LivingArtifactRecord,
  ModuleNodeRecord,
  ProjectRecord,
  RepoDocFreshness,
  RepoDocKind,
  RepoDocRecord,
  RetrospectiveNoteRecord,
  WorkingTreeDeltaRecord,
  WorktreeRecord,
} from "../../core/index.ts"
import {
  runImmediate,
  upsertBlobParseCacheBatch,
  upsertClassificationTagsBatch,
  upsertCoChangeEdgesBatch,
  upsertCommitBatchesBatch,
  upsertEcosystemEdgesBatch,
  upsertGitFileEventsBatch,
  upsertLivingArtifactsBatch,
  upsertModuleNode,
  upsertProject,
  upsertRetrospectiveNote,
  upsertWorkingTreeDelta,
  upsertWorktree,
  upsertWorktreeFileEntriesBatch,
  type BlobParseCacheRecord,
  type WorktreeFileEntryRecord,
} from "../../store/index.ts"
import { scanCodeAtlas, type EcosystemEdgeInput } from "./blob-atlas.ts"
import { computePolyglotCoChange } from "./cochange.ts"
import { indexCommitHistory } from "./commit-batch.ts"
import { scanWorkingTreeDeltas } from "./delta-attr.ts"
import { enumerateWorktrees, inspectRepositoryGitIdentity, type WorktreeDeltaCounts } from "./git-watch.ts"
import { collectArtifactWorkstreamBindingsFromDb } from "./living-artifact-helpers.ts"
import { scanLivingArtifacts, type ScanLivingArtifactsOptions } from "./living-artifacts.ts"
import { listTrackedRepoFiles, scanModuleNodes, type ScanModulesOptions } from "./module-scan.ts"
import { validateAndIngestStageBMap, type StageBIngestOptions, type StageBIngestResult } from "./stage-b-ingest.ts"

export type { ScanLivingArtifactsOptions, ScanModulesOptions, StageBIngestOptions, StageBIngestResult }
export { scanModuleNodes, validateAndIngestStageBMap }

export interface StageAScanOptions {
  readonly repoRoot: string
  readonly db?: Database
  readonly maxCommits?: number
  readonly computeAsyncPatchIds?: boolean
  readonly scheduleAsyncWrite?: (fn: () => void) => Promise<void>
  readonly nowMs?: number
}

export interface StageAScanResult {
  readonly project: ProjectRecord
  readonly worktrees: readonly WorktreeRecord[]
  readonly modules: readonly ModuleNodeRecord[]
  readonly docs: readonly RepoDocRecord[]
  readonly livingArtifacts: readonly LivingArtifactRecord[]
  readonly classificationTags: readonly ClassificationTagRecord[]
  readonly retrospectiveNotes: readonly RetrospectiveNoteRecord[]
  readonly blobCacheHits: number
  readonly blobCacheMisses: number
  readonly blobCacheRecords?: readonly BlobParseCacheRecord[]
  readonly workflowContractTier?: "0_default" | "1_standardized"
  readonly worktreeFileEntries: readonly WorktreeFileEntryRecord[]
  readonly atlasEdges: readonly EcosystemEdgeInput[]
  readonly commitBatches: readonly CommitBatchRecord[]
  readonly fileEvents: readonly GitFileEventRecord[]
  readonly deltas: readonly WorkingTreeDeltaRecord[]
  readonly cochangeEdges: readonly CoChangeEdgeRecord[]
  readonly pendingPatchIdPromise: Promise<number> | null
  readonly elapsedMs: number
}

function toCompatDocKind(family: LivingArtifactFamily, subtype: string): RepoDocKind {
  switch (family) {
    case "constitution": return "constitution"
    case "architecture_decision": return subtype === "adr" ? "adr" : "architecture"
    case "product_breakdown": return "spec"
    case "execution_plan": return "plan"
    case "ticket": return "ticket"
    default: return "notes"
  }
}

function toCompatFreshness(verdict: LivingArtifactRecord["fact_verdict"]): RepoDocFreshness {
  if (verdict === "CONTRADICTS_CODE") return "stale"
  if (verdict === "PARTIAL_DRIFT") return "code_drifted"
  return "current"
}

function toCompatRepoDoc(art: LivingArtifactRecord): RepoDocRecord {
  return {
    doc_id: art.artifact_id,
    project_id: art.project_id,
    rel_path: art.rel_path,
    inferred_kind: toCompatDocKind(art.artifact_family, art.artifact_subtype),
    title: art.title,
    headings_json: "[]",
    summary_1line: art.artifact_subtype || art.title,
    content_sha256: art.content_sha256,
    last_commit_sha: art.checked_at_head_sha,
    linked_modules_json: art.owning_module_id ? JSON.stringify([art.owning_module_id]) : "[]",
    freshness_state: toCompatFreshness(art.fact_verdict),
    updated_at: art.updated_at,
  }
}

export function runStageADeterministicScan(options: StageAScanOptions): StageAScanResult {
  const t0 = performance.now()
  const now = options.nowMs ?? Date.now()
  const identity = inspectRepositoryGitIdentity(options.repoRoot)
  const trackedFiles = listTrackedRepoFiles(identity.canonicalRoot)
  const modules = scanModuleNodes({
    repoRoot: identity.canonicalRoot,
    projectId: identity.projectId,
    headSha: identity.headSha,
    trackedFiles,
    nowMs: now,
  })

  const rawWorktrees = enumerateWorktrees(identity.canonicalRoot, identity.projectId, { updatedAt: now })
  const allDeltas: WorkingTreeDeltaRecord[] = []
  const countsMap = new Map<string, WorktreeDeltaCounts>()
  for (const wt of rawWorktrees) {
    const scanned = scanWorkingTreeDeltas({ repoRoot: wt.path, worktreeId: wt.worktree_id, modules, nowMs: now })
    allDeltas.push(...scanned.deltas)
    countsMap.set(wt.path, { material: scanned.materialDirtyCount, noise: scanned.noiseDirtyCount, digest: null })
  }
  const worktrees = enumerateWorktrees(identity.canonicalRoot, identity.projectId, {
    deltasByWorktreePath: countsMap,
    updatedAt: now,
  })

  const workflowTier = existsSync(path.join(identity.canonicalRoot, "docs/agents/artifacts.md"))
    ? "1_standardized"
    : "0_default"
  const project: ProjectRecord = {
    project_id: identity.projectId,
    canonical_root: identity.canonicalRoot,
    name: identity.name,
    git_remote_fp: identity.gitRemoteFp,
    default_branch: identity.defaultBranch,
    init_stage: "A_deterministic",
    last_head_sha: identity.headSha,
    updated_at: now,
  }

  if (options.db) {
    runImmediate(options.db, () => {
      upsertProject(options.db!, { ...project, workflow_contract_tier: workflowTier, last_indexed_at: now })
      for (const wt of worktrees) upsertWorktree(options.db!, wt)
      for (const mod of modules) upsertModuleNode(options.db!, mod)
      options.db!
        .query("DELETE FROM working_tree_delta WHERE worktree_id IN (SELECT worktree_id FROM worktree WHERE project_id = ?)")
        .run(project.project_id)
      for (const d of allDeltas) upsertWorkingTreeDelta(options.db!, d)
    })
  }

  const atlas = scanCodeAtlas({
    repoRoot: identity.canonicalRoot,
    projectId: identity.projectId,
    worktrees,
    modules,
    db: options.db,
    nowMs: now,
  })

  const workstreamIdByPath = options.db
    ? collectArtifactWorkstreamBindingsFromDb(options.db, identity.projectId)
    : undefined
  const living = scanLivingArtifacts({
    repoRoot: identity.canonicalRoot,
    projectId: identity.projectId,
    modules,
    trackedFiles,
    headSymbols: atlas.headSymbols,
    headSha: identity.headSha,
    workstreamIdByPath,
    nowMs: now,
  })

  if (options.db) {
    runImmediate(options.db, () => {
      const admittedIds = new Set(living.artifacts.map((a) => a.artifact_id))
      const existingArts = options.db!
        .query("SELECT artifact_id FROM living_artifact WHERE project_id = ?")
        .all(project.project_id) as Array<{ artifact_id: string }>
      const delArt = options.db!.prepare("DELETE FROM living_artifact WHERE artifact_id = ?")
      try {
        for (const row of existingArts) {
          if (!admittedIds.has(row.artifact_id)) delArt.run(row.artifact_id)
        }
      } finally {
        delArt.finalize()
      }
      upsertLivingArtifactsBatch(options.db!, living.artifacts)
      for (const note of living.retrospectiveNotes) {
        upsertRetrospectiveNote(options.db!, note)
      }
      options.db!
        .query("DELETE FROM classification_tag WHERE project_id = ? AND entity_kind = 'living_artifact'")
        .run(project.project_id)
      upsertClassificationTagsBatch(options.db!, living.tags)
      options.db!
        .query(
          "DELETE FROM ecosystem_edge WHERE src_project_id = ? AND src_kind = 'living_artifact' AND edge_kind IN ('breaks_down_to', 'specifies', 'verifies')",
        )
        .run(project.project_id)
      upsertEcosystemEdgesBatch(options.db!, living.edges)
    })
  }

  const history = indexCommitHistory({
    repoRoot: identity.canonicalRoot,
    projectId: identity.projectId,
    db: options.db,
    maxCommits: options.maxCommits ?? 500,
    computeAsyncPatchIds: options.computeAsyncPatchIds,
    scheduleAsyncWrite: options.scheduleAsyncWrite,
    modules,
  })
  const cochange = computePolyglotCoChange({
    repoRoot: identity.canonicalRoot,
    projectId: identity.projectId,
    db: options.db,
    maxCommits: options.maxCommits ?? 500,
    commitsOverride: history.batches.map((b) => ({
      hash: b.commit_sha,
      files: JSON.parse(b.paths_json) as string[],
      committedAt: b.committed_at,
    })),
    nowMs: now,
  })

  const elapsedMs = performance.now() - t0
  if (options.db) {
    runImmediate(options.db, () => {
      options.db!
        .query("UPDATE project SET last_index_duration_ms = ? WHERE project_id = ?")
        .run(Math.max(0, Math.round(elapsedMs)), project.project_id)
    })
  }

  return {
    project,
    worktrees,
    modules,
    docs: living.artifacts.map(toCompatRepoDoc),
    livingArtifacts: living.artifacts,
    classificationTags: living.tags,
    retrospectiveNotes: living.retrospectiveNotes,
    blobCacheHits: atlas.cacheHits,
    blobCacheMisses: atlas.cacheMisses,
    blobCacheRecords: atlas.cacheRecords,
    workflowContractTier: workflowTier,
    worktreeFileEntries: atlas.fileEntries,
    atlasEdges: [...atlas.edges, ...living.edges],
    commitBatches: history.batches,
    fileEvents: history.fileEvents,
    deltas: allDeltas,
    cochangeEdges: cochange.edges,
    pendingPatchIdPromise: history.pendingPatchIdPromise,
    elapsedMs,
  }
}

export function persistStageAScanResult(db: Database, scan: StageAScanResult): void {
  const now = scan.project.updated_at || Date.now()
  runImmediate(db, () => {
    upsertProject(db, {
      ...scan.project,
      workflow_contract_tier: scan.workflowContractTier ?? "0_default",
      last_indexed_at: now,
      last_index_duration_ms: Math.max(0, Math.round(scan.elapsedMs)),
    })
    for (const wt of scan.worktrees) upsertWorktree(db, wt)
    for (const mod of scan.modules) upsertModuleNode(db, mod)
    db.query("DELETE FROM working_tree_delta WHERE worktree_id IN (SELECT worktree_id FROM worktree WHERE project_id = ?)")
      .run(scan.project.project_id)
    for (const d of scan.deltas) upsertWorkingTreeDelta(db, d)
    if (scan.blobCacheRecords && scan.blobCacheRecords.length > 0) {
      upsertBlobParseCacheBatch(db, scan.blobCacheRecords)
    }
    upsertWorktreeFileEntriesBatch(db, scan.worktreeFileEntries)
    for (const wt of scan.worktrees) {
      const activePaths = new Set(scan.worktreeFileEntries.filter((e) => e.worktree_id === wt.worktree_id).map((e) => e.rel_path))
      const dbPaths = db
        .query("SELECT rel_path FROM worktree_file_entry WHERE worktree_id = ? AND valid_to IS NULL")
        .all(wt.worktree_id) as Array<{ rel_path: string }>
      const retireStmt = db.prepare("UPDATE worktree_file_entry SET valid_to = ? WHERE worktree_id = ? AND rel_path = ?")
      try {
        for (const row of dbPaths) {
          if (!activePaths.has(row.rel_path)) retireStmt.run(now, wt.worktree_id, row.rel_path)
        }
      } finally {
        retireStmt.finalize()
      }
    }
    const admittedIds = new Set(scan.livingArtifacts.map((a) => a.artifact_id))
    const existingArts = db
      .query("SELECT artifact_id FROM living_artifact WHERE project_id = ?")
      .all(scan.project.project_id) as Array<{ artifact_id: string }>
    const delArt = db.prepare("DELETE FROM living_artifact WHERE artifact_id = ?")
    try {
      for (const row of existingArts) {
        if (!admittedIds.has(row.artifact_id)) delArt.run(row.artifact_id)
      }
    } finally {
      delArt.finalize()
    }
    upsertLivingArtifactsBatch(db, scan.livingArtifacts)
    for (const note of scan.retrospectiveNotes) upsertRetrospectiveNote(db, note)
    db.query("DELETE FROM classification_tag WHERE project_id = ? AND entity_kind = 'living_artifact'").run(scan.project.project_id)
    upsertClassificationTagsBatch(db, scan.classificationTags)
    db.query(
      "DELETE FROM ecosystem_edge WHERE src_project_id = ? AND src_kind = 'living_artifact' AND edge_kind IN ('breaks_down_to', 'specifies', 'verifies')",
    ).run(scan.project.project_id)
    upsertEcosystemEdgesBatch(db, scan.atlasEdges)
    upsertCommitBatchesBatch(db, scan.commitBatches)
    upsertGitFileEventsBatch(db, scan.fileEvents)
    db.query("DELETE FROM cochange_edge WHERE project_id = ?").run(scan.project.project_id)
    upsertCoChangeEdgesBatch(db, scan.cochangeEdges)
  })
}
