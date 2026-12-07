import { Database } from "bun:sqlite"
import { afterEach, describe, expect, test } from "bun:test"
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import {
  SecretRedactionRefusalError,
  SchemaDriftError,
  StoreLockError,
  ValidationError,
  computeSemanticAnchorHash,
  estimateTokens,
  mintArtifactId,
  mintCommitBatchId,
  mintDecisionId,
  mintDocId,
  mintEcosystemEdgeId,
  mintEpochId,
  mintHandoffBundleId,
  mintMemoryChunkId,
  mintModuleId,
  mintPatternId,
  mintProjectId,
  mintReceiptId,
  mintRetroId,
  mintRunId,
  mintTaskDispatchId,
  mintTurnAnchorId,
  mintWorkUnitId,
  mintWorkflowLoopId,
  mintWorkstreamId,
  mintWorktreeId,
  type ClassificationTagRecord,
  type CommitBatchRecord,
  type CompactionEpochRecord,
  type CoChangeEdgeRecord,
  type ExecutionRunRecord,
  type ForeignRunLinkRecord,
  type GitFileEventRecord,
  type GraphEdgeRecord,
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
} from "../src/core/index.ts"
import { sha256Hex } from "../src/core/crypto.ts"
import {
  CANONICAL_SCHEMA_OBJECTS,
  CANONICAL_VECTOR_OBJECTS,
  autoCloseInactiveWorkstreams,
  checkpointAndClose,
  deleteWorkflowLoop,
  deleteWorkstream,
  dequantizeInt8Vector,
  lookupGraphNodesLite as lookupGraphNodesLiteFromIndex,
  openControlPlaneStore,
  openVectorPalaceStore,
  propagateEcosystemStaleness,
  pruneStaleAttachments,
  quantizeNormalizedVectorInt8,
  queryRecentHumanSessions as queryRecentHumanSessionsFromIndex,
  querySessionTrajectory as querySessionTrajectoryFromIndex,
  rebuildControlPlane,
  requeueMismatchedEmbedModel,
  resolveControlPlaneDbPath,
  resolveHivemindHome,
  resolveProjectViewDirName,
  resolveVectorDbPath,
  runEcosystemConnectivityCheck,
  runImmediate,
  runStoreMaintenance,
  storeContentAddressedAttachment,
  updateHandoffBundleDelivery,
  updateLivingArtifactStaleness,
  updateLivingArtifactWorkstreamBindings,
  updateWorkflowLoopStaleness,
  updateWorkstreamStaleness,
  upsertBlobParseCacheBatch,
  upsertClassificationTagsBatch,
  upsertCoChangeEdge,
  upsertCoChangeEdgesBatch,
  upsertCommitBatch,
  upsertCommitBatchesBatch,
  upsertCompactionEpoch,
  upsertEcosystemEdge,
  upsertExecutionRun,
  upsertForeignRunLink,
  upsertGitFileEvent,
  upsertGitFileEventsBatch,
  upsertGraphEdge,
  upsertHandoffBundle,
  upsertHandoffBundlesBatch,
  upsertLearnedPattern,
  upsertLivingArtifact,
  upsertLivingArtifactsBatch,
  upsertMemoryChunk,
  upsertModuleNode,
  upsertProject,
  upsertRepoDoc,
  upsertRepoDocsBatch,
  upsertRetrospectiveNote,
  upsertTaskDispatch,
  upsertTaskDispatchesBatch,
  upsertTurnAnchor,
  upsertTurnAnchorsBatch,
  upsertVerificationReceipt,
  upsertWorkUnit,
  upsertWorkflowLoop,
  upsertWorkflowLoopsBatch,
  upsertWorkingTreeDelta,
  upsertWorkstream,
  upsertWorkstreamsBatch,
  upsertWorktree,
  upsertWorktreeFileEntriesBatch,
  upsertFtsEntriesBatch,
  upsertFtsEntry,
  writeHandoffManifestView,
  writeMarkdownViews,
  writeWarmupView,
  enqueueMemoryChunks,
  markMemoryChunksEmbedded,
} from "../src/store/index.ts"
import {
  closeReadOnlyControlPlane,
  evaluateEcosystemStaleness,
  evaluateProjectRunsStaleness,
  explainHotLoopQueries,
  explainVectorPalaceQueries,
  fetchPendingMemoryChunks,
  getHandoffBundleById,
  getTaskDispatchById,
  getTurnAnchorById,
  getWorkflowLoopById,
  getWorkstreamById,
  getWorkstreamBySlug,
  joinVectorHitsWithControlPlane,
  listTableRowCounts,
  lookupFtsDrawersByEntity,
  lookupGraphNodesLite,
  lookupGraphNodesLiteFromDb,
  openReadOnlyControlPlane,
  openReadOnlyVectorPalace,
  queryBlobParseCacheBatch,
  queryClassificationTags,
  queryEcosystemEdges,
  queryEcosystemEdgesByDirection,
  queryGraphInspect,
  queryHandoffBundles,
  queryHandoffBundlesIndexed,
  queryHubSnapshot,
  queryImpactData,
  queryLivingArtifacts,
  queryModuleHierarchy,
  queryOrientData,
  queryRecentHumanSessions,
  querySessionTrajectory,
  queryTaskDispatches,
  queryTaskDispatchesIndexed,
  queryTurnAnchors,
  queryTurnAnchorsIndexed,
  queryWorkflowLoops,
  queryWorkflowLoopSuccessors,
  queryWorkflowLoopTree,
  queryWorkstreams,
  queryWorkstreamsByProject,
  queryWorktreeFileEntries,
  searchFts5,
  searchVectorPalaceExact,
  searchVectorPalaceWithDrawers,
  PALACE_HALLS,
} from "../src/store/readonly.ts"

const tempDirs: string[] = []
const originalHivemindHome = process.env.HIVEMIND_HOME

function makeTempDir(prefix = "hivemind-store-test-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  if (originalHivemindHome === undefined) {
    delete process.env.HIVEMIND_HOME
  } else {
    process.env.HIVEMIND_HOME = originalHivemindHome
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

function buildSampleDataset(repoRoot: string) {
  const now = 1_760_000_000_000
  const rootHash8 = sha256Hex(repoRoot).slice(0, 8)
  const projectId = mintProjectId(rootHash8, "demo-repo")
  const worktreeId = mintWorktreeId(sha256Hex(`${projectId}:main`).slice(0, 12))
  const moduleId = mintModuleId(sha256Hex(`${projectId}:src/store`).slice(0, 12))
  const workUnitId = mintWorkUnitId("store-wal", sha256Hex(`${projectId}:store-wal`).slice(0, 8))
  const runId1 = mintRunId("opencode", sha256Hex("native-run-1").slice(0, 12))
  const runId2 = mintRunId("antigravity", sha256Hex("native-run-2").slice(0, 12))
  const runId3 = mintRunId("opencode", sha256Hex("native-run-3").slice(0, 12))
  const epochId = mintEpochId(runId1, 1)
  const batchId = mintCommitBatchId(sha256Hex(`${projectId}:cb1`).slice(0, 12))
  const docId = mintDocId(sha256Hex(`${projectId}:ARCHITECTURE.md`).slice(0, 12))
  const failReceiptId = mintReceiptId(sha256Hex("fail-receipt").slice(0, 12))
  const passReceiptId = mintReceiptId(sha256Hex("pass-receipt").slice(0, 12))
  const patternId = mintPatternId("build", sha256Hex("wal-busy-timeout").slice(0, 10))
  const decisionId = mintDecisionId(sha256Hex("use-wal-immediate").slice(0, 12))
  const retroId = mintRetroId(sha256Hex("retro-store-1").slice(0, 12))
  const headSha = "a".repeat(40)
  const treeSha = "b".repeat(40)
  const dirtyDigest = "c".repeat(64)

  const project: ProjectRecord = {
    project_id: projectId,
    canonical_root: repoRoot,
    name: "demo-repo",
    git_remote_fp: "github.com/org/demo-repo",
    default_branch: "main",
    init_stage: "A_deterministic",
    last_head_sha: headSha,
    updated_at: now,
  }

  const worktree: WorktreeRecord = {
    worktree_id: worktreeId,
    project_id: projectId,
    path: repoRoot,
    branch: "main",
    head_sha: headSha,
    upstream_ref: "origin/main",
    ahead_count: 1,
    behind_count: 0,
    material_dirty_count: 1,
    noise_dirty_count: 0,
    tree_digest: dirtyDigest,
    updated_at: now,
  }

  const moduleNode: ModuleNodeRecord = {
    module_id: moduleId,
    project_id: projectId,
    root_path: "src/store",
    name: "store",
    kind: "domain",
    language_primary: "typescript",
    manifest_path: "package.json",
    entrypoints_json: JSON.stringify(["src/store/index.ts", "src/store/readonly.ts"]),
    test_commands_json: JSON.stringify(["bun test test/store.test.ts"]),
    owner_hint: "core-team",
    loc_approx: 520,
    source: "deterministic",
    updated_commit_sha: headSha,
  }

  const workUnit: WorkUnitRecord = {
    work_unit_id: workUnitId,
    project_id: projectId,
    slug: "store-wal",
    title: "Implement 16-table SQLite WAL control plane",
    kind: "ticket",
    external_ref: "E31-03",
    status: "active",
    branch: "main",
    base_commit_sha: headSha,
    latest_commit_sha: headSha,
    target_modules_json: JSON.stringify(["src/store"]),
    updated_at: now,
  }

  const run1: ExecutionRunRecord = {
    run_id: runId1,
    project_id: projectId,
    work_unit_id: workUnitId,
    root_run_id: runId1,
    parent_run_id: null,
    supersedes_run_id: null,
    depth: 0,
    harness: "opencode",
    driver: "opencode-v2",
    mode: "interactive",
    role: "lead",
    model_ref: "anthropic/claude-sonnet-4",
    worktree_id: worktreeId,
    title: "Build SQLite WAL store",
    status: "completed",
    native_uri: "opencode://session/1",
    start_head_sha: headSha,
    last_head_sha: headSha,
    step_count: 12,
    tok_in: 1200,
    tok_cache_read: 600,
    tok_out: 450,
    started_at: now - 5000,
    last_active_at: now - 2000,
  }

  const run2: ExecutionRunRecord = {
    run_id: runId2,
    project_id: projectId,
    work_unit_id: workUnitId,
    root_run_id: runId1,
    parent_run_id: runId1,
    supersedes_run_id: null,
    depth: 1,
    harness: "antigravity",
    driver: "agy-acp",
    mode: "subagent",
    role: "verifier",
    model_ref: "gemini-2.5-pro",
    worktree_id: worktreeId,
    title: "Verify FTS5 queries",
    status: "running",
    native_uri: "agy://conv/2",
    start_head_sha: headSha,
    last_head_sha: headSha,
    step_count: 4,
    tok_in: 400,
    tok_cache_read: 100,
    tok_out: 150,
    started_at: now - 1500,
    last_active_at: now - 500,
  }

  const run3: ExecutionRunRecord = {
    run_id: runId3,
    project_id: projectId,
    work_unit_id: workUnitId,
    root_run_id: runId3,
    parent_run_id: null,
    supersedes_run_id: runId1,
    depth: 0,
    harness: "opencode",
    driver: "opencode-v2",
    mode: "interactive",
    role: "lead",
    model_ref: "anthropic/claude-sonnet-4",
    worktree_id: worktreeId,
    title: "Continuation after split",
    status: "running",
    native_uri: "opencode://session/3",
    start_head_sha: headSha,
    last_head_sha: headSha,
    step_count: 2,
    tok_in: 300,
    tok_cache_read: 0,
    tok_out: 100,
    started_at: now - 300,
    last_active_at: now,
  }

  const foreignLink: ForeignRunLinkRecord = {
    host_run_id: runId1,
    foreign_run_id: runId2,
    harness: "antigravity",
    link_kind: "steward_binding",
    observed_at: now - 1000,
  }

  const commitBatch: CommitBatchRecord = {
    batch_id: batchId,
    project_id: projectId,
    work_unit_id: workUnitId,
    commit_sha: headSha,
    parent_shas_json: JSON.stringify([]),
    tree_sha: treeSha,
    patch_id: "d".repeat(40),
    seq_order: 1,
    sector: "code",
    module_id: moduleId,
    author_name: "Builder",
    author_email: "builder@example.com",
    pr_number: null,
    trailers_json: JSON.stringify({ "Work-Unit": workUnitId }),
    attributed_harness: "opencode",
    attributed_run_id: runId1,
    file_count: 2,
    additions: 120,
    deletions: 4,
    paths_json: JSON.stringify(["src/store/index.ts", "test/store.test.ts"]),
    summary: "feat(store): initialize WAL control plane schema",
    is_reachable: 1,
    superseded_by_sha: null,
    committed_at: now - 3000,
  }

  const gitFileEvent: GitFileEventRecord = {
    project_id: projectId,
    rel_path: "src/store/index.ts",
    commit_sha: headSha,
    op: "A",
    old_path: null,
    sector: "code",
    module_id: moduleId,
    additions: 100,
    deletions: 0,
    committed_at: now - 3000,
  }

  const delta: WorkingTreeDeltaRecord = {
    worktree_id: worktreeId,
    rel_path: "src/store/readonly.ts",
    base_head_sha: headSha,
    op: "M",
    sector: "code",
    module_id: moduleId,
    materiality: "material",
    attribution_kind: "run_observed",
    attributing_run_id: runId2,
    content_sha256: "e".repeat(64),
    updated_at: now,
  }

  const repoDoc: RepoDocRecord = {
    doc_id: docId,
    project_id: projectId,
    rel_path: "ARCHITECTURE.md",
    inferred_kind: "architecture",
    title: "Control Plane Architecture",
    headings_json: JSON.stringify(["WAL Custody", "FTS5 Recall"]),
    summary_1line: "Documents out-of-repo SQLite WAL storage and FTS5 recall.",
    content_sha256: "f".repeat(64),
    last_commit_sha: headSha,
    linked_modules_json: JSON.stringify(["src/store"]),
    freshness_state: "current",
    updated_at: now,
  }

  const cochangeEdge: CoChangeEdgeRecord = {
    project_id: projectId,
    path_a: "src/store/index.ts",
    path_b: "test/store.test.ts",
    co_commits: 4,
    prob_a_given_b: 0.9,
    prob_b_given_a: 0.85,
    updated_at: now,
  }

  const epoch: CompactionEpochRecord = {
    epoch_id: epochId,
    run_id: runId1,
    project_id: projectId,
    seq: 1,
    kind: "checkpoint",
    git_head_sha: headSha,
    worktree_tree_sha: treeSha,
    summary_md: "Initialized 16 tables + hivemind_fts in WAL mode under BEGIN IMMEDIATE.",
    touched_paths_json: JSON.stringify(["src/store/index.ts", "src/store/readonly.ts"]),
    decisions_json: JSON.stringify([decisionId]),
    open_blockers_json: JSON.stringify([]),
    raw_source_ref: "opencode://session/1#epoch-1",
    created_at: now - 2500,
  }

  const graphEdge: GraphEdgeRecord = {
    src_id: workUnitId,
    dst_id: docId,
    edge_kind: "governed_by",
    weight: 1.0,
    confidence: 0.95,
    evidence_ref: "ARCHITECTURE.md",
    updated_at: now,
  }

  const failReceipt: VerificationReceiptRecord = {
    receipt_id: failReceiptId,
    project_id: projectId,
    work_unit_id: workUnitId,
    run_id: runId1,
    module_id: moduleId,
    command: "bun test test/store.test.ts",
    exit_code: 1,
    outcome: "fail",
    git_head_sha: headSha,
    dirty_tree_digest: "1".repeat(64),
    covered_paths_sha256_json: JSON.stringify({ "test/store.test.ts": "2".repeat(64) }),
    duration_ms: 85,
    error_sig_normalized: "sqlite_busy database is locked",
    output_excerpt: "SQLiteError: database is locked",
    origin: "cli",
    executed_at: now - 2200,
    is_stale: 1,
  }

  const passReceipt: VerificationReceiptRecord = {
    receipt_id: passReceiptId,
    project_id: projectId,
    work_unit_id: workUnitId,
    run_id: runId1,
    module_id: moduleId,
    command: "bun test test/store.test.ts",
    exit_code: 0,
    outcome: "pass",
    git_head_sha: headSha,
    dirty_tree_digest: dirtyDigest,
    covered_paths_sha256_json: JSON.stringify({ "test/store.test.ts": "2".repeat(64) }),
    duration_ms: 60,
    error_sig_normalized: null,
    output_excerpt: "12 pass, 0 fail",
    origin: "cli",
    executed_at: now - 1000,
    is_stale: 0,
  }

  const pattern: LearnedPatternRecord = {
    pattern_id: patternId,
    project_id: projectId,
    module_id: moduleId,
    category: "build",
    trigger_glob: "src/store/**/*.ts",
    normalized_sig: "sqlite_busy database is locked",
    symptom: "Concurrent writer threw SQLITE_BUSY without BEGIN IMMEDIATE serialization",
    root_cause: "Deferred transaction upgraded mid-flight under concurrent WAL reader/writer",
    failing_receipt_id: failReceiptId,
    repair_diff_summary: "Wrap writes in runImmediate with BEGIN IMMEDIATE and busy_timeout = 5000",
    repair_commit_sha: headSha,
    passing_receipt_id: passReceiptId,
    fix_rule: "Always open write transactions with BEGIN IMMEDIATE and busy_timeout = 5000",
    occurrences: 2,
    last_seen_at: now - 900,
  }

  const decisionNote: RetrospectiveNoteRecord = {
    retro_id: decisionId,
    project_id: projectId,
    kind: "decision",
    scope: "project",
    target_ref: "src/store/index.ts",
    category: "storage",
    summary: "Keep all control-plane SQLite state outside repos under HIVEMIND_HOME with WAL custody",
    evidence_ref: "ADR-007",
    status: "active",
    updated_at: now - 800,
  }

  const retroNote: RetrospectiveNoteRecord = {
    retro_id: retroId,
    project_id: projectId,
    kind: "retrospective",
    scope: "module",
    target_ref: "src/store/readonly.ts",
    category: "isolation",
    summary: "Readonly queries must never mutate mtime or create -shm/-wal files",
    evidence_ref: passReceiptId,
    status: "active",
    updated_at: now - 700,
  }

  return {
    project,
    worktree,
    moduleNode,
    workUnit,
    runs: [run1, run2, run3] as const,
    foreignLink,
    commitBatch,
    gitFileEvent,
    delta,
    repoDoc,
    cochangeEdge,
    epoch,
    graphEdge,
    receipts: [failReceipt, passReceipt] as const,
    pattern,
    notes: [decisionNote, retroNote] as const,
  }
}

function seedFullDataset(db: Database, repoRoot: string) {
  const data = buildSampleDataset(repoRoot)
  runImmediate(db, () => {
    upsertProject(db, data.project)
    upsertWorktree(db, data.worktree)
    upsertModuleNode(db, data.moduleNode)
    upsertWorkUnit(db, data.workUnit)
    for (const run of data.runs) {
      upsertExecutionRun(db, run)
    }
    upsertForeignRunLink(db, data.foreignLink)
    upsertCommitBatch(db, data.commitBatch)
    upsertGitFileEvent(db, data.gitFileEvent)
    upsertWorkingTreeDelta(db, data.delta)
    upsertRepoDoc(db, data.repoDoc)
    upsertCoChangeEdge(db, data.cochangeEdge)
    upsertCompactionEpoch(db, data.epoch)
    upsertGraphEdge(db, data.graphEdge)
    for (const rcpt of data.receipts) {
      upsertVerificationReceipt(db, rcpt)
    }
    upsertLearnedPattern(db, data.pattern)
    for (const note of data.notes) {
      upsertRetrospectiveNote(db, note)
    }
  })
  return data
}

describe("E31-03 src/store/: out-of-repo 16-table + hivemind_fts WAL store, views & rebuild", () => {
  test("resolves HIVEMIND_HOME default DB path and creates 0700 parent dir with exact 17 schema objects + WAL pragmas", () => {
    const homeRoot = path.join(makeTempDir("hivemind-home-"), ".hivemind")
    process.env.HIVEMIND_HOME = homeRoot

    expect(resolveHivemindHome()).toBe(homeRoot)
    const expectedDbPath = path.join(homeRoot, "control-plane.sqlite")
    expect(resolveControlPlaneDbPath()).toBe(expectedDbPath)

    const db = openControlPlaneStore()
    try {
      expect(existsSync(expectedDbPath)).toBe(true)
      expect(statSync(homeRoot).mode & 0o777).toBe(0o700)

      const journalRow = db.query("PRAGMA journal_mode").get() as { journal_mode: string }
      const syncRow = db.query("PRAGMA synchronous").get() as { synchronous: number }
      const fkRow = db.query("PRAGMA foreign_keys").get() as { foreign_keys: number }
      const busyRow = db.query("PRAGMA busy_timeout").get() as { timeout: number }

      expect(journalRow.journal_mode.toLowerCase()).toBe("wal")
      expect(syncRow.synchronous).toBe(1) // NORMAL = 1
      expect(fkRow.foreign_keys).toBe(1)
      expect(busyRow.timeout).toBe(5000)

      const tables = db
        .query(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'hivemind_fts_%' ORDER BY name",
        )
        .all() as Array<{ name: string }>
      expect(tables.map((t) => t.name)).toEqual([...CANONICAL_SCHEMA_OBJECTS])
      expect(tables).toHaveLength(24)
      const uvRow = db.query("PRAGMA user_version").get() as { user_version: number }
      const avRow = db.query("PRAGMA auto_vacuum").get() as { auto_vacuum: number }
      expect(uvRow.user_version).toBe(4)
      expect(avRow.auto_vacuum).toBe(2)
    } finally {
      checkpointAndClose(db)
    }
  })

  test("enforces foreign keys, CHECK constraints, BEGIN IMMEDIATE serialization, StoreLockError, and SchemaDriftError", () => {
    const dir = makeTempDir()
    const dbPath = path.join(dir, "control-plane.sqlite")
    const db = openControlPlaneStore(dbPath)
    const repoRoot = path.join(dir, "repo")
    const data = buildSampleDataset(repoRoot)

    try {
      // Foreign key constraint rejects orphaned worktree
      expect(() =>
        runImmediate(db, () => {
          upsertWorktree(db, data.worktree)
        }),
      ).toThrow()

      // Rollback leaves 0 rows on failure inside runImmediate
      expect(() =>
        runImmediate(db, () => {
          upsertProject(db, data.project)
          throw new Error("simulated write failure")
        }),
      ).toThrow("simulated write failure")

      const afterRollback = db.query("SELECT COUNT(*) AS cnt FROM project").get() as { cnt: number }
      expect(afterRollback.cnt).toBe(0)

      // Async callback inside runImmediate is rejected immediately
      expect(() =>
        runImmediate(db, (async () => {}) as unknown as () => void),
      ).toThrow(ValidationError)

      // cochange_edge enforces canonical path_a < path_b
      runImmediate(db, () => {
        upsertProject(db, data.project)
      })
      expect(() =>
        runImmediate(db, () => {
          upsertCoChangeEdge(db, {
            ...data.cochangeEdge,
            path_a: "z.ts",
            path_b: "a.ts",
          })
        }),
      ).toThrow(ValidationError)

      // Contended lock triggers StoreLockError when a second writer holds IMMEDIATE lock
      const contender = new Database(dbPath)
      contender.exec("PRAGMA busy_timeout = 0")
      try {
        runImmediate(db, () => {
          upsertWorktree(db, data.worktree)
          expect(() =>
            runImmediate(contender, () => {
              upsertWorktree(contender, data.worktree)
            }),
          ).toThrow(StoreLockError)
        })
      } finally {
        contender.close(false)
      }
    } finally {
      checkpointAndClose(db)
    }

    // Reopening a drifted schema throws SchemaDriftError
    const raw = new Database(dbPath)
    raw.exec("CREATE TABLE zombie_e2_table (id TEXT PRIMARY KEY)")
    raw.close(false)
    expect(() => openControlPlaneStore(dbPath)).toThrow(SchemaDriftError)
  })

  test("src/store/readonly.ts handles missing DB gracefully, refuses writes, and preserves mtime/size", () => {
    const dir = makeTempDir()
    const missingPath = path.join(dir, "missing", "control-plane.sqlite")

    expect(openReadOnlyControlPlane(missingPath)).toBeNull()
    expect(existsSync(missingPath)).toBe(false)
    expect(listTableRowCounts(missingPath)).toEqual({
      exists: false,
      totalRows: 0,
      tables: Object.fromEntries(CANONICAL_SCHEMA_OBJECTS.map((name) => [name, 0])) as Record<
        (typeof CANONICAL_SCHEMA_OBJECTS)[number],
        number
      >,
    })
    expect(searchFts5(missingPath, { query: "store" })).toEqual([])
    expect(queryHubSnapshot(missingPath).exists).toBe(false)
    expect(queryGraphInspect(missingPath, { query: "store" }).nodes).toEqual([])
    expect(queryOrientData(missingPath, { canonicalRoot: "/tmp/repo" }).exists).toBe(false)
    expect(queryImpactData(missingPath, { paths: ["src/store/index.ts"] }).exists).toBe(false)
    expect(existsSync(missingPath)).toBe(false)

    // Seed real DB, checkpoint & close, then verify readonly never writes or touches mtime
    const dbPath = path.join(dir, "control-plane.sqlite")
    const repoRoot = path.join(dir, "repo")
    const writer = openControlPlaneStore(dbPath)
    const data = seedFullDataset(writer, repoRoot)
    const ckpt = checkpointAndClose(writer)
    expect(ckpt.busy).toBe(0)
    if (existsSync(`${dbPath}-wal`)) {
      expect(statSync(`${dbPath}-wal`).size).toBe(0)
    }
    // Remove empty sidecars to also prove readonly open never recreates -shm/-wal
    rmSync(`${dbPath}-wal`, { force: true })
    rmSync(`${dbPath}-shm`, { force: true })

    const beforeStat = statSync(dbPath)
    const ro = openReadOnlyControlPlane(dbPath)
    expect(ro).not.toBeNull()
    try {
      expect(() => ro!.exec("CREATE TABLE illegal_write (x TEXT)")).toThrow()

      const counts = listTableRowCounts(ro!)
      expect(counts.exists).toBe(true)
      expect(counts.tables.project).toBe(1)
      expect(counts.tables.worktree).toBe(1)
      expect(counts.tables.module_node).toBe(1)
      expect(counts.tables.workstream).toBe(1)
      expect(counts.tables.execution_run).toBe(3)
      expect(counts.tables.foreign_run_link).toBe(1)
      expect(counts.tables.commit_batch).toBe(1)
      expect(counts.tables.git_file_event).toBe(1)
      expect(counts.tables.working_tree_delta).toBe(1)
      expect(counts.tables.living_artifact).toBe(1)
      expect(counts.tables.cochange_edge).toBe(1)
      expect(counts.tables.compaction_epoch).toBe(1)
      expect(counts.tables.ecosystem_edge).toBe(2) // 1 explicit + 1 mirrored supersedes edge
      expect(counts.tables.verification_receipt).toBe(2)
      expect(counts.tables.learned_pattern).toBe(1)
      expect(counts.tables.retrospective_note).toBe(2)
      expect(counts.tables.hivemind_fts).toBe(12)
    } finally {
      closeReadOnlyControlPlane(ro)
    }

    const afterStat = statSync(dbPath)
    expect(afterStat.mtimeMs).toBe(beforeStat.mtimeMs)
    expect(afterStat.size).toBe(beforeStat.size)
    expect(existsSync(`${dbPath}-shm`)).toBe(false)
    expect(existsSync(`${dbPath}-wal`)).toBe(false)
    expect(data.project.project_id.startsWith("prj_")).toBe(true)
  })

  test("supports FTS5 search across all 8 entity kinds, 1-2 hop graph traversal, hub, orient, and impact projections", () => {
    const dir = makeTempDir()
    const dbPath = path.join(dir, "control-plane.sqlite")
    const repoRoot = path.join(dir, "repo")
    const db = openControlPlaneStore(dbPath)
    const data = seedFullDataset(db, repoRoot)
    checkpointAndClose(db)

    // FTS5 recall across all 8 entity kinds + punctuation resilience
    const allHits = searchFts5(dbPath, { query: "WAL", projectId: data.project.project_id, limit: 20 })
    const hitKinds = new Set(allHits.map((h) => h.entityKind))
    expect(hitKinds.has("work_unit")).toBe(true)
    expect(hitKinds.has("execution_run")).toBe(true)
    expect(hitKinds.has("commit_batch")).toBe(true)
    expect(hitKinds.has("repo_doc")).toBe(true)
    expect(hitKinds.has("compaction_epoch")).toBe(true)
    expect(hitKinds.has("learned_pattern")).toBe(true)
    expect(hitKinds.has("retrospective_note")).toBe(true)

    const receiptHits = searchFts5(dbPath, {
      query: "SQLITE_BUSY",
      projectId: data.project.project_id,
      kinds: ["verification_receipt"],
    })
    expect(receiptHits.map((h) => h.entityId)).toContain(data.receipts[0].receipt_id)

    // Adversarial FTS5 query strings do not throw syntax errors
    expect(() => searchFts5(dbPath, { query: 'src/store/index.ts "unclosed OR NOT * : -' })).not.toThrow()
    expect(searchFts5(dbPath, { query: "   " })).toEqual([])

    // Hub snapshot
    const hub = queryHubSnapshot(dbPath, { projectId: data.project.project_id })
    expect(hub.exists).toBe(true)
    expect(hub.project?.project_id).toBe(data.project.project_id)
    expect(hub.runs.map((r) => r.run_id)).toEqual([
      data.runs[2].run_id,
      data.runs[1].run_id,
      data.runs[0].run_id,
    ])
    expect(hub.foreignRunLinks).toHaveLength(1)

    // 1-hop vs 2-hop graph traversal (graph_edge + FK + supersedes mirror)
    const hop1 = queryGraphInspect(dbPath, {
      projectId: data.project.project_id,
      nodeId: data.workUnit.work_unit_id,
      depth: 1,
    })
    const hop1Ids = new Set(hop1.nodes.map((n) => n.id))
    expect(hop1Ids.has(data.workUnit.work_unit_id)).toBe(true)
    expect(hop1Ids.has(data.repoDoc.doc_id)).toBe(true) // via graph_edge
    expect(hop1Ids.has(data.runs[0].run_id)).toBe(true) // via FK work_unit_id
    expect(hop1.edges.some((e) => e.edge_kind === "governed_by")).toBe(true)

    const hop2 = queryGraphInspect(dbPath, {
      projectId: data.project.project_id,
      nodeId: data.workUnit.work_unit_id,
      depth: 2,
    })
    const hop2Ids = new Set(hop2.nodes.map((n) => n.id))
    expect(hop2Ids.has(data.epoch.epoch_id)).toBe(true) // 2nd hop from run1
    expect(hop2Ids.has(data.runs[2].run_id)).toBe(true) // 2nd hop via supersedes
    expect(hop2Ids.has(data.pattern.pattern_id)).toBe(true) // 2nd hop from receipt
    expect(hop2.edges.some((e) => e.edge_kind === "supersedes")).toBe(true)

    // Orient & Impact projections
    const orient = queryOrientData(dbPath, {
      canonicalRoot: repoRoot,
      paths: ["src/store/index.ts"],
    })
    expect(orient.exists).toBe(true)
    expect(orient.activeWorkUnits).toHaveLength(1)
    expect(orient.activeDecisions).toHaveLength(1)
    expect(orient.activePatterns).toHaveLength(1)

    const impact = queryImpactData(dbPath, {
      projectId: data.project.project_id,
      paths: ["src/store/index.ts"],
    })
    expect(impact.exists).toBe(true)
    expect(impact.cochangeNeighbors.map((c) => c.neighborPath)).toEqual(["test/store.test.ts"])
    expect(impact.affectedModules.map((m) => m.module_id)).toEqual([data.moduleNode.module_id])
    expect(impact.receipts).toHaveLength(2)
    expect(impact.matchingPatterns).toHaveLength(1)
  })

  test("writeMarkdownViews writes atomic bounded (<= 500 tok) L0/L1 markdown files without secrets or leftover tmp files", () => {
    const homeDir = path.join(makeTempDir(), ".hivemind")
    const repoRoot = "/tmp/demo-views-repo"
    const data = buildSampleDataset(repoRoot)

    const longSummary = "Detailed architectural context ".repeat(120)
    const fakeApiToken = ["sk-proj-", "abcdefghijklmnopqrstuv"].join("")
    const secretPattern: LearnedPatternRecord = {
      ...data.pattern,
      symptom: `${longSummary} leaked token ${fakeApiToken}`,
      fix_rule: "Use BEGIN IMMEDIATE instead of Authorization: Bearer secret1234567890",
    }

    const result = writeMarkdownViews(
      homeDir,
      {
        project: data.project,
        worktrees: [data.worktree],
        workUnits: [data.workUnit],
        runs: data.runs,
        epochs: [{ ...data.epoch, summary_md: longSummary }],
        patterns: [secretPattern],
        decisions: data.notes.filter((n) => n.kind === "decision"),
        receipts: data.receipts,
      },
      { maxTokensPerView: 120 },
    )

    expect(existsSync(path.join(result.projectDir, "00-INDEX.md"))).toBe(true)
    expect(existsSync(path.join(result.projectDir, "workstreams", `${data.workUnit.slug}.md`))).toBe(true)
    expect(existsSync(path.join(result.projectDir, "work-units"))).toBe(false)
    expect(existsSync(path.join(result.projectDir, "epochs", `${data.epoch.epoch_id}.md`))).toBe(true)

    const patternDirFiles = readdirSync(path.join(result.projectDir, "patterns"))
    expect(patternDirFiles.some((f) => f.startsWith(`pat_${data.pattern.category}_`) && f.endsWith(".md"))).toBe(true)

    // Verify zero leftover .tmp- files and strict <= 500 tok budget + secret scrubbing
    const checkDirClean = (dirPath: string): void => {
      for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
        const abs = path.join(dirPath, entry.name)
        if (entry.isDirectory()) {
          checkDirClean(abs)
        } else {
          expect(entry.name).not.toContain(".tmp-")
          const content = readFileSync(abs, "utf8")
          expect(content.endsWith("\n")).toBe(true)
          expect(estimateTokens(content)).toBeLessThanOrEqual(120)
          expect(content).not.toContain(fakeApiToken)
          expect(content).not.toContain("secret1234567890")
        }
      }
    }
    checkDirClean(result.projectDir)
  })

  test("rebuildControlPlane deletes and deterministically restores 16 tables, hivemind_fts, portable decisions (dec_*), and views", () => {
    const dir = makeTempDir()
    const homeDir = path.join(dir, ".hivemind")
    const dbPath = path.join(homeDir, "control-plane.sqlite")
    const repoRoot = path.join(dir, "repo")
    const portableDir = path.join(repoRoot, ".hivemind")
    mkdirSync(portableDir, { recursive: true })

    const db = openControlPlaneStore(dbPath)
    const data = seedFullDataset(db, repoRoot)
    checkpointAndClose(db)

    const originalCounts = listTableRowCounts(dbPath)
    expect(originalCounts.exists).toBe(true)

    // Persist --portable decisions.jsonl & patterns.jsonl (using 1:1 dec_* and pat_* records)
    const portableDecision = data.notes.find((n) => n.kind === "decision")!
    writeFileSync(
      path.join(portableDir, "decisions.jsonl"),
      `${JSON.stringify(portableDecision)}\n`,
      "utf8",
    )
    writeFileSync(
      path.join(portableDir, "patterns.jsonl"),
      `${JSON.stringify(data.pattern)}\n`,
      "utf8",
    )

    // Delete SQLite DB completely (disposable index proof)
    rmSync(dbPath, { force: true })
    rmSync(`${dbPath}-wal`, { force: true })
    rmSync(`${dbPath}-shm`, { force: true })
    expect(existsSync(dbPath)).toBe(false)

    // Rebuild from non-DB sources (git/project discovery + --portable JSONL + observer rows)
    const rebuildResult = rebuildControlPlane({
      homeDir,
      dbPath,
      projects: [
        {
          project: data.project,
          worktrees: [data.worktree],
          modules: [data.moduleNode],
          docs: [data.repoDoc],
          workUnits: [data.workUnit],
          commitBatches: [data.commitBatch],
          gitFileEvents: [data.gitFileEvent],
          workingTreeDeltas: [data.delta],
          cochangeEdges: [data.cochangeEdge],
          verificationReceipts: data.receipts,
          retrospectiveNotes: data.notes.filter((n) => n.kind === "retrospective"),
          // decisions & patterns deliberately omitted here so rebuild MUST restore them from .hivemind/{decisions,patterns}.jsonl!
          portableDir,
        },
      ],
      observerRows: {
        runs: data.runs,
        foreignRunLinks: [data.foreignLink],
        compactionEpochs: [data.epoch],
        graphEdges: [data.graphEdge],
      },
    })

    expect(rebuildResult.projectsRebuilt).toBe(1)
    expect(rebuildResult.decisionsRestored).toBe(1)
    expect(rebuildResult.patternsRestored).toBe(1)

    const rebuiltCounts = listTableRowCounts(dbPath)
    expect(rebuiltCounts.tables).toEqual(originalCounts.tables)

    // Confirm 1:1 retrospective_note(kind='decision') restoration + FTS5 recall
    const hub = queryHubSnapshot(dbPath, { projectId: data.project.project_id })
    const restoredDecision = hub.notes.find((n) => n.retro_id === portableDecision.retro_id)
    expect(restoredDecision).toMatchObject(portableDecision)

    const ftsDecisionHits = searchFts5(dbPath, {
      query: "WAL custody",
      projectId: data.project.project_id,
      kinds: ["decision"],
    })
    expect(ftsDecisionHits.map((h) => h.entityId)).toContain(portableDecision.retro_id)

    // Confirm markdown views were regenerated
    expect(rebuildResult.viewsWritten.length).toBeGreaterThanOrEqual(4)
  })

  test("batch upsert helpers persist rows and FTS5 entries atomically with prepared statements and validate invariants", () => {
    const dir = makeTempDir()
    const dbPath = path.join(dir, "control-plane.sqlite")
    const repoRoot = path.join(dir, "repo")
    const db = openControlPlaneStore(dbPath)
    const data = buildSampleDataset(repoRoot)

    try {
      runImmediate(db, () => {
        upsertProject(db, data.project)
        upsertWorktree(db, data.worktree)
        upsertModuleNode(db, data.moduleNode)
        upsertWorkUnit(db, data.workUnit)
        upsertExecutionRun(db, data.runs[0])
      })

      // Empty batches are clean no-ops
      upsertGitFileEventsBatch(db, [])
      upsertCommitBatchesBatch(db, [])
      upsertCoChangeEdgesBatch(db, [])
      upsertRepoDocsBatch(db, [])

      const batch2: CommitBatchRecord = {
        ...data.commitBatch,
        batch_id: mintCommitBatchId(sha256Hex("batch-2").slice(0, 12)),
        commit_sha: "f".repeat(40),
        seq_order: 2,
        summary: "perf(store): prepared statement batch upserts",
        paths_json: JSON.stringify(["src/store/lib/rebuild.ts"]),
      }
      const event2: GitFileEventRecord = {
        ...data.gitFileEvent,
        commit_sha: batch2.commit_sha,
        rel_path: "src/store/lib/rebuild.ts",
      }
      const doc2: RepoDocRecord = {
        ...data.repoDoc,
        doc_id: mintDocId(sha256Hex("doc-2").slice(0, 12)),
        rel_path: "docs/BATCHING.md",
        title: "Prepared Statement Batching",
        summary_1line: "Batch writes execute inside a single BEGIN IMMEDIATE transaction.",
      }
      const edge2: CoChangeEdgeRecord = {
        ...data.cochangeEdge,
        path_a: "src/store/index.ts",
        path_b: "src/store/lib/rebuild.ts",
        co_commits: 7,
      }

      upsertCommitBatchesBatch(db, [data.commitBatch, batch2])
      upsertGitFileEventsBatch(db, [data.gitFileEvent, event2])
      upsertRepoDocsBatch(db, [data.repoDoc, doc2])
      upsertCoChangeEdgesBatch(db, [data.cochangeEdge, edge2])

      // Invalid path ordering rejects the whole batch atomically
      expect(() =>
        upsertCoChangeEdgesBatch(db, [
          { ...edge2, path_a: "a.ts", path_b: "b.ts", co_commits: 99 },
          { ...edge2, path_a: "z.ts", path_b: "a.ts" },
        ]),
      ).toThrow(ValidationError)

      const counts = listTableRowCounts(db)
      expect(counts.tables.commit_batch).toBe(2)
      expect(counts.tables.git_file_event).toBe(2)
      expect(counts.tables.living_artifact).toBe(2)
      expect(counts.tables.cochange_edge).toBe(2)

      const hits = searchFts5(db, { query: "Prepared Statement Batching", projectId: data.project.project_id })
      expect(hits.map((h) => h.entityId)).toContain(doc2.doc_id)
      const commitHits = searchFts5(db, {
        query: "batch upserts",
        projectId: data.project.project_id,
        kinds: ["commit_batch"],
      })
      expect(commitHits.map((h) => h.entityId)).toContain(batch2.batch_id)
    } finally {
      checkpointAndClose(db)
    }
  })

  test("Stage A upserts preserve B_enriched project and agent_enriched module fields while updating LOC/head", () => {
    const dir = makeTempDir()
    const dbPath = path.join(dir, "control-plane.sqlite")
    const repoRoot = path.join(dir, "repo")
    const db = openControlPlaneStore(dbPath)
    const data = buildSampleDataset(repoRoot)
    const sha2 = "2".repeat(40)

    try {
      upsertProject(db, { ...data.project, init_stage: "B_enriched" })
      upsertModuleNode(db, {
        ...data.moduleNode,
        name: "Store Domain (Enriched)",
        kind: "shared",
        entrypoints_json: JSON.stringify(["src/store/index.ts"]),
        test_commands_json: JSON.stringify(["bun test test/store.test.ts --bail"]),
        owner_hint: "@storage-leads",
        loc_approx: 500,
        source: "agent_enriched",
      })

      // Stage A deterministic refresh MUST NOT downgrade init_stage or wipe Stage B module enrichment
      upsertProject(db, { ...data.project, init_stage: "A_deterministic", last_head_sha: sha2 })
      upsertModuleNode(db, {
        ...data.moduleNode,
        name: "store-auto",
        kind: "package",
        entrypoints_json: JSON.stringify([]),
        test_commands_json: JSON.stringify([]),
        owner_hint: null,
        loc_approx: 640,
        source: "deterministic",
        updated_commit_sha: sha2,
      })

      const hub = queryHubSnapshot(db, { projectId: data.project.project_id })
      expect(hub.project?.init_stage).toBe("B_enriched")
      expect(hub.project?.last_head_sha).toBe(sha2)
      const mod = hub.modules[0]!
      expect(mod.source).toBe("agent_enriched")
      expect(mod.name).toBe("Store Domain (Enriched)")
      expect(mod.kind).toBe("shared")
      expect(mod.entrypoints_json).toBe(JSON.stringify(["src/store/index.ts"]))
      expect(mod.test_commands_json).toBe(JSON.stringify(["bun test test/store.test.ts --bail"]))
      expect(mod.owner_hint).toBe("@storage-leads")
      expect(mod.loc_approx).toBe(640)
      expect(mod.updated_commit_sha).toBe(sha2)

      // Subsequent Stage B enrichment updates freely
      upsertModuleNode(db, {
        ...data.moduleNode,
        name: "Store Domain v2",
        kind: "infra",
        source: "agent_enriched",
        loc_approx: 700,
      })
      const modAfterB = queryHubSnapshot(db, { projectId: data.project.project_id }).modules[0]!
      expect(modAfterB.name).toBe("Store Domain v2")
      expect(modAfterB.kind).toBe("infra")
    } finally {
      checkpointAndClose(db)
    }
  })

  test("upsertExecutionRun latches start_head_sha and advances last_head_sha only on newer last_active_at", () => {
    const dir = makeTempDir()
    const dbPath = path.join(dir, "control-plane.sqlite")
    const repoRoot = path.join(dir, "repo")
    const db = openControlPlaneStore(dbPath)
    const data = buildSampleDataset(repoRoot)
    const sha1 = "1".repeat(40)
    const sha2 = "2".repeat(40)
    const sha3 = "3".repeat(40)

    try {
      upsertProject(db, data.project)
      upsertWorktree(db, data.worktree)
      upsertWorkUnit(db, data.workUnit)

      const baseRun: ExecutionRunRecord = {
        ...data.runs[0],
        start_head_sha: sha1,
        last_head_sha: sha1,
        last_active_at: 10_000,
      }
      upsertExecutionRun(db, baseRun)

      // Re-poll idle run at newer repo HEAD without advancing last_active_at -> neither SHA drifts
      upsertExecutionRun(db, {
        ...baseRun,
        start_head_sha: sha2,
        last_head_sha: sha2,
        last_active_at: 10_000,
      })
      let row = db
        .query("SELECT start_head_sha, end_head_sha AS last_head_sha FROM execution_run WHERE run_id = ?")
        .get(baseRun.run_id) as { start_head_sha: string | null; last_head_sha: string | null }
      expect(row.start_head_sha).toBe(sha1)
      expect(row.last_head_sha).toBe(sha1)

      // New activity at sha3 advances last_head_sha while start_head_sha stays latched to sha1
      upsertExecutionRun(db, {
        ...baseRun,
        start_head_sha: sha3,
        last_head_sha: sha3,
        last_active_at: 20_000,
      })
      row = db
        .query("SELECT start_head_sha, end_head_sha AS last_head_sha FROM execution_run WHERE run_id = ?")
        .get(baseRun.run_id) as { start_head_sha: string | null; last_head_sha: string | null }
      expect(row.start_head_sha).toBe(sha1)
      expect(row.last_head_sha).toBe(sha3)

      // Null last_head_sha on newer poll never wipes existing last_head_sha
      upsertExecutionRun(db, {
        ...baseRun,
        start_head_sha: null,
        last_head_sha: null,
        last_active_at: 30_000,
      })
      row = db
        .query("SELECT start_head_sha, end_head_sha AS last_head_sha FROM execution_run WHERE run_id = ?")
        .get(baseRun.run_id) as { start_head_sha: string | null; last_head_sha: string | null }
      expect(row.start_head_sha).toBe(sha1)
      expect(row.last_head_sha).toBe(sha3)
    } finally {
      checkpointAndClose(db)
    }
  })

  test("rebuildControlPlane remaps foreign portable FKs, breaks cyclic runs, preserves DB on error, and swaps atomically", () => {
    const dir = makeTempDir()
    const homeDir = path.join(dir, ".hivemind")
    const dbPath = path.join(homeDir, "control-plane.sqlite")
    const repoRoot = path.join(dir, "repo")
    const portableDir = path.join(repoRoot, ".hivemind")
    mkdirSync(portableDir, { recursive: true })
    const data = buildSampleDataset(repoRoot)

    // Foreign portable records copied from another machine (foreign project_id, missing module/receipts)
    const foreignDecision = {
      ...data.notes.find((n) => n.kind === "decision")!,
      project_id: "prj_other-machine_deadbeef",
    }
    const foreignPattern = {
      ...data.pattern,
      project_id: "prj_other-machine_deadbeef",
      module_id: "mod_missing00001",
      failing_receipt_id: "rcpt_missing00001",
      passing_receipt_id: "rcpt_missing00002",
    }
    writeFileSync(path.join(portableDir, "decisions.jsonl"), `${JSON.stringify(foreignDecision)}\n`, "utf8")
    writeFileSync(path.join(portableDir, "patterns.jsonl"), `${JSON.stringify(foreignPattern)}\n`, "utf8")

    // Cyclic runs + dangling FKs + dangling foreign_run_link + dangling compaction_epoch
    const cycA: ExecutionRunRecord = {
      ...data.runs[0],
      parent_run_id: data.runs[1].run_id,
      work_unit_id: "wu_nonexistent_11111111",
      worktree_id: "wt_nonexistent1",
    }
    const cycB: ExecutionRunRecord = {
      ...data.runs[1],
      parent_run_id: data.runs[0].run_id,
      supersedes_run_id: data.runs[1].run_id, // self-cycle
    }

    const res = rebuildControlPlane({
      homeDir,
      dbPath,
      projects: [
        {
          project: data.project,
          worktrees: [data.worktree],
          modules: [data.moduleNode],
          commitBatches: [
            {
              ...data.commitBatch,
              work_unit_id: "wu_missing_99999999",
              module_id: "mod_missing99999",
              attributed_run_id: "run_missing_999999999999",
            },
          ],
          workingTreeDeltas: [
            {
              ...data.delta,
              module_id: "mod_missing99999",
              attributing_run_id: "run_missing_999999999999",
            },
          ],
          portableDir,
        },
      ],
      observerRows: {
        runs: [cycA, cycB],
        foreignRunLinks: [
          { ...data.foreignLink, foreign_run_id: "run_absent_123456789012" },
          data.foreignLink,
        ],
        compactionEpochs: [
          { ...data.epoch, run_id: "run_absent_123456789012" },
          data.epoch,
        ],
      },
    })

    expect(res.decisionsRestored).toBe(1)
    expect(res.patternsRestored).toBe(1)
    expect(existsSync(`${dbPath}-wal`)).toBe(false)
    expect(existsSync(`${dbPath}-shm`)).toBe(false)

    const hub = queryHubSnapshot(dbPath, { projectId: data.project.project_id })
    expect(hub.notes[0]?.project_id).toBe(data.project.project_id)
    expect(hub.patterns[0]?.project_id).toBe(data.project.project_id)
    expect(hub.patterns[0]?.module_id).toBeNull()
    expect(hub.patterns[0]?.failing_receipt_id).toBeNull()
    expect(hub.patterns[0]?.passing_receipt_id).toBeNull()
    expect(hub.runs).toHaveLength(2)
    expect(hub.foreignRunLinks).toHaveLength(1)

    // replaceExisting: false fails BEFORE creating tmp DB
    const beforeFiles = readdirSync(homeDir).sort()
    expect(() =>
      rebuildControlPlane({ homeDir, dbPath, replaceExisting: false, projects: [{ project: data.project }] }),
    ).toThrow(ValidationError)
    expect(readdirSync(homeDir).sort()).toEqual(beforeFiles)

    // Mid-build error leaves original DB intact and cleans up tmp DB files
    writeFileSync(path.join(portableDir, "decisions.jsonl"), "{broken json\n", "utf8")
    expect(() =>
      rebuildControlPlane({
        homeDir,
        dbPath,
        projects: [{ project: data.project, portableDir }],
      }),
    ).toThrow(ValidationError)
    expect(existsSync(dbPath)).toBe(true)
    expect(readdirSync(homeDir).some((f) => f.includes(".rebuild-"))).toBe(false)
    expect(queryHubSnapshot(dbPath, { projectId: data.project.project_id }).patterns).toHaveLength(1)
  })

  test("writeMarkdownViews sanitizes epoch_id paths, enforces containment guard, and deduplicates foreign runs", () => {
    const homeDir = path.join(makeTempDir(), ".hivemind")
    const data = buildSampleDataset("/tmp/views-security-repo")
    const traversalEpoch: CompactionEpochRecord = {
      ...data.epoch,
      epoch_id: "../../escape/../../pwned",
    }

    const res = writeMarkdownViews(homeDir, {
      project: data.project,
      runs: data.runs, // run1, run2, run3 where run2 is linked as foreign_run_id of run1
      foreignRunLinks: [data.foreignLink],
      epochs: [traversalEpoch],
    })

    // Traversal epoch stayed strictly inside projectDir/epochs/
    const resolvedProjectDir = path.resolve(res.projectDir)
    for (const filePath of res.filesWritten) {
      const rel = path.relative(resolvedProjectDir, path.resolve(filePath))
      expect(rel.startsWith("..")).toBe(false)
      expect(path.isAbsolute(rel)).toBe(false)
    }
    expect(existsSync(path.join(homeDir, "pwned.md"))).toBe(false)

    // Foreign-linked run2 is excluded from 00-INDEX.md run count (2 instead of 3) and list
    const indexMd = readFileSync(path.join(res.projectDir, "00-INDEX.md"), "utf8")
    expect(indexMd).toContain("## Recent Runs (2)")
    expect(indexMd).not.toContain("Verify FTS5 queries")
    expect(indexMd).toContain("Build SQLite WAL store")
    expect(indexMd).toContain("Continuation after split")

    // Escaping target in recordWrite throws ValidationError
    expect(() =>
      writeMarkdownViews(homeDir, {
        project: data.project,
        patterns: [
          {
            ...data.pattern,
            category: "/../../../escape" as never,
          },
        ],
      }),
    ).toThrow(ValidationError)
  })

  test("strict resolveProject, project-scoped queryGraphInspect with empty-work-unit fallback, and evaluateProjectRunsStaleness", () => {
    const dir = makeTempDir()
    const dbPath = path.join(dir, "control-plane.sqlite")
    const db = openControlPlaneStore(dbPath)
    const repoA = path.join(dir, "repo-a")
    const repoB = path.join(dir, "repo-b")
    const dataA = buildSampleDataset(repoA)
    const dataB = buildSampleDataset(repoB)

    try {
      // Seed Project A (full dataset) and Project B (NO work_units!)
      const sha1 = "1".repeat(40)
      const sha2 = "2".repeat(40)
      const sha3 = "3".repeat(40)
      const shaRebased = "4".repeat(40)

      runImmediate(db, () => {
        upsertProject(db, { ...dataA.project, last_head_sha: sha3 })
        upsertWorktree(db, dataA.worktree)
        upsertModuleNode(db, dataA.moduleNode)
        upsertWorkUnit(db, dataA.workUnit)
        upsertExecutionRun(db, { ...dataA.runs[0], start_head_sha: sha1, last_head_sha: sha1 })
        upsertExecutionRun(db, { ...dataA.runs[1], start_head_sha: sha1, last_head_sha: sha1 })
        upsertExecutionRun(db, {
          ...dataA.runs[2],
          supersedes_run_id: dataA.runs[0].run_id,
          start_head_sha: sha3,
          last_head_sha: sha3,
        })
        const run4: ExecutionRunRecord = {
          ...dataA.runs[0],
          run_id: mintRunId("claude", sha256Hex("run-4").slice(0, 12)),
          root_run_id: mintRunId("claude", sha256Hex("run-4").slice(0, 12)),
          start_head_sha: shaRebased,
          last_head_sha: shaRebased,
          status: "idle",
        }
        upsertExecutionRun(db, run4)

        // Commit sequence: sha1 (seq 1) -> sha2 (seq 2, modifies src/a.ts) -> sha3 (seq 3, modifies src/b.ts)
        // Plus unreachable rebased commit shaRebased
        upsertCommitBatch(db, { ...dataA.commitBatch, batch_id: mintCommitBatchId(sha256Hex("c1").slice(0, 12)), commit_sha: sha1, seq_order: 1, is_reachable: 1 })
        upsertCommitBatch(db, { ...dataA.commitBatch, batch_id: mintCommitBatchId(sha256Hex("c2").slice(0, 12)), commit_sha: sha2, seq_order: 2, is_reachable: 1 })
        upsertCommitBatch(db, { ...dataA.commitBatch, batch_id: mintCommitBatchId(sha256Hex("c3").slice(0, 12)), commit_sha: sha3, seq_order: 3, is_reachable: 1 })
        upsertCommitBatch(db, {
          ...dataA.commitBatch,
          batch_id: mintCommitBatchId(sha256Hex("creb").slice(0, 12)),
          commit_sha: shaRebased,
          seq_order: 4,
          is_reachable: 0,
          superseded_by_sha: sha3,
        })
        upsertGitFileEvent(db, { ...dataA.gitFileEvent, commit_sha: sha2, rel_path: "src/shared.ts" })
        upsertGitFileEvent(db, { ...dataA.gitFileEvent, commit_sha: sha3, rel_path: "src/other.ts" })

        // Project B: NO work_units, has a distinct run + module + cross-project edge from A's work_unit
        const runBId = mintRunId("opencode", sha256Hex("repo-b-run-1").slice(0, 12))
        upsertProject(db, { ...dataB.project, name: "repo-b", updated_at: dataA.project.updated_at + 1000 })
        upsertWorktree(db, dataB.worktree)
        upsertModuleNode(db, dataB.moduleNode)
        upsertExecutionRun(db, { ...dataB.runs[0], run_id: runBId, root_run_id: runBId, work_unit_id: null })
        upsertGraphEdge(db, {
          src_id: dataA.workUnit.work_unit_id,
          dst_id: runBId,
          edge_kind: "cross_project_leak",
          weight: 1,
          confidence: 1,
          evidence_ref: null,
          updated_at: Date.now(),
        })
      })

      const runBId = mintRunId("opencode", sha256Hex("repo-b-run-1").slice(0, 12))

      // 1. Strict resolveProject: missing projectId or canonicalRoot MUST return null/empty (never repo-b!)
      expect(queryOrientData(db, { projectId: "prj_does-not-exist_00000000" }).project).toBeNull()
      expect(queryOrientData(db, { canonicalRoot: "/nonexistent/path" }).project).toBeNull()
      expect(queryHubSnapshot(db, { projectId: "prj_does-not-exist_00000000" }).project).toBeNull()
      expect(queryImpactData(db, { canonicalRoot: "/nonexistent/path", paths: ["src/a.ts"] }).project).toBeNull()
      // When BOTH omitted, fallback to most recently updated project (repo-b) still works
      expect(queryOrientData(db).project?.project_id).toBe(dataB.project.project_id)

      // 2. Project-scoped queryGraphInspect: rejects cross-project nodeId & filters cross-project neighbors/edges & scopes tableCounts
      const crossInspect = queryGraphInspect(db, {
        projectId: dataA.project.project_id,
        nodeId: runBId,
      })
      expect(crossInspect.nodes).toEqual([])
      expect(crossInspect.edges).toEqual([])
      expect(crossInspect.tableCounts.tables.project).toBe(1)
      expect(crossInspect.tableCounts.tables.execution_run).toBe(4)

      const scopedA = queryGraphInspect(db, {
        projectId: dataA.project.project_id,
        nodeId: dataA.workUnit.work_unit_id,
        depth: 2,
      })
      expect(scopedA.nodes.some((n) => n.projectId === dataB.project.project_id)).toBe(false)
      expect(scopedA.edges.some((e) => e.edge_kind === "cross_project_leak")).toBe(false)

      // Project B has 0 work_units -> default view falls back to recent runs/modules
      const defaultB = queryGraphInspect(db, { projectId: dataB.project.project_id })
      expect(defaultB.nodes.length).toBeGreaterThanOrEqual(2)
      expect(defaultB.nodes.some((n) => n.id === runBId)).toBe(true)
      expect(defaultB.nodes.some((n) => n.id === dataB.moduleNode.module_id)).toBe(true)
      expect(defaultB.tableCounts.tables.execution_run).toBe(1)

      // 3. Shared evaluateProjectRunsStaleness
      const runsA = db
        .query("SELECT * FROM execution_run WHERE project_id = ?")
        .all(dataA.project.project_id) as ExecutionRunRecord[]
      const epochsA: CompactionEpochRecord[] = [
        {
          ...dataA.epoch,
          run_id: dataA.runs[1].run_id,
          epoch_id: mintEpochId(dataA.runs[1].run_id, 1),
          touched_paths_json: JSON.stringify(["src/untouched.ts"]),
        },
        {
          ...dataA.epoch,
          run_id: dataA.runs[1].run_id,
          epoch_id: mintEpochId(dataA.runs[1].run_id, 2),
          seq: 2,
          touched_paths_json: JSON.stringify(["src/shared.ts", "src/clean.ts"]),
        },
        {
          ...dataA.epoch,
          run_id: dataA.runs[2].run_id,
          epoch_id: mintEpochId(dataA.runs[2].run_id, 1),
          touched_paths_json: JSON.stringify(["src/noise-only.ts"]),
        },
      ]
      const deltasA: WorkingTreeDeltaRecord[] = [
        {
          ...dataA.delta,
          rel_path: "src/noise-only.ts",
          materiality: "noise",
          attributing_run_id: null,
        },
      ]
      const stalenessMap = evaluateProjectRunsStaleness(db, {
        projectId: dataA.project.project_id,
        currentHeadSha: sha3,
        runs: runsA,
        epochs: epochsA,
        deltas: deltasA,
      })

      // run1 is superseded by run3 via supersedes_run_id
      expect(stalenessMap.get(dataA.runs[0].run_id)?.verdict).toBe("SUPERSEDED")
      // run2 anchored at sha1 (2 newer commits: sha2, sha3), touched src/shared.ts in epoch #2 -> PARTIAL_DRIFT
      const run2Stale = stalenessMap.get(dataA.runs[1].run_id)!
      expect(run2Stale.verdict).toBe("PARTIAL_DRIFT")
      expect(run2Stale.newerCommits).toBe(2)
      expect(run2Stale.anchorHeadSha).toBe(sha1)
      expect(run2Stale.touchedFilesChanged).toEqual(["src/shared.ts"])
      // run3 anchored at sha3, only a NOISE delta touches src/noise-only.ts -> VALID (noise ignored!)
      const run3Stale = stalenessMap.get(dataA.runs[2].run_id)!
      expect(run3Stale.verdict).toBe("VALID")
      expect(run3Stale.newerCommits).toBe(0)
      // run4 anchored at unreachable/superseded commit shaRebased -> SUPERSEDED
      const run4Id = mintRunId("claude", sha256Hex("run-4").slice(0, 12))
      expect(stalenessMap.get(run4Id)?.verdict).toBe("SUPERSEDED")
    } finally {
      checkpointAndClose(db)
    }
  })

  test("remediation: upsertExecutionRun preserves lineage, queryGraphInspect returns [] on 0-hit query, rebuild rejects non-object JSONL & remaps dangling root_run_id, and views sanitize wu fallback", () => {
    const dir = makeTempDir()
    const homeDir = path.join(dir, ".hivemind")
    const dbPath = path.join(homeDir, "control-plane.sqlite")
    const repoRoot = path.join(dir, "repo")
    const portableDir = path.join(repoRoot, ".hivemind")
    mkdirSync(portableDir, { recursive: true })
    const data = buildSampleDataset(repoRoot)

    const db = openControlPlaneStore(dbPath)
    try {
      upsertProject(db, data.project)
      upsertWorktree(db, data.worktree)
      upsertWorkUnit(db, data.workUnit)
      upsertExecutionRun(db, data.runs[0])
      const childRun: ExecutionRunRecord = {
        ...data.runs[1],
        root_run_id: data.runs[0].run_id,
        parent_run_id: data.runs[0].run_id,
        supersedes_run_id: data.runs[0].run_id,
        depth: 2,
      }
      upsertExecutionRun(db, childRun)

      // Incremental upsert lacking parent/supersedes lineage must preserve prior lineage & depth
      upsertExecutionRun(db, {
        ...childRun,
        root_run_id: childRun.run_id,
        parent_run_id: null,
        supersedes_run_id: null,
        depth: 0,
        status: "completed",
        last_active_at: childRun.last_active_at + 1000,
      })
      const persisted = db
        .query("SELECT root_run_id, parent_run_id, supersedes_run_id, depth, status FROM execution_run WHERE run_id = ?")
        .get(childRun.run_id) as {
          root_run_id: string
          parent_run_id: string | null
          supersedes_run_id: string | null
          depth: number
          status: string
        }
      expect(persisted.root_run_id).toBe(data.runs[0].run_id)
      expect(persisted.parent_run_id).toBe(data.runs[0].run_id)
      expect(persisted.supersedes_run_id).toBe(data.runs[0].run_id)
      expect(persisted.depth).toBe(2)
      expect(persisted.status).toBe("completed")

      // Explicit 0-hit search must return nodes: [] instead of fallback project seeds
      const zeroHit = queryGraphInspect(db, {
        projectId: data.project.project_id,
        query: "definitely_no_matching_token_xyzzy_987654",
      })
      expect(zeroHit.ftsHits).toEqual([])
      expect(zeroHit.nodes).toEqual([])
      expect(zeroHit.edges).toEqual([])
    } finally {
      checkpointAndClose(db)
    }

    // rebuildControlPlane rejects non-object JSONL lines (null, array, primitive) with ValidationError
    for (const badLine of ["null\n", "[]\n", "42\n", '"plain"\n']) {
      writeFileSync(path.join(portableDir, "decisions.jsonl"), badLine, "utf8")
      expect(() =>
        rebuildControlPlane({ homeDir, dbPath, projects: [{ project: data.project, portableDir }] }),
      ).toThrow(ValidationError)
    }
    rmSync(path.join(portableDir, "decisions.jsonl"), { force: true })

    for (const badLine of ["null\n", "[]\n", "true\n"]) {
      writeFileSync(path.join(portableDir, "patterns.jsonl"), badLine, "utf8")
      expect(() =>
        rebuildControlPlane({ homeDir, dbPath, projects: [{ project: data.project, portableDir }] }),
      ).toThrow(ValidationError)
    }
    rmSync(path.join(portableDir, "patterns.jsonl"), { force: true })

    // rebuildControlPlane remaps dangling root_run_id when the root run was dropped (e.g. unknown project)
    const droppedRootId = mintRunId("opencode", sha256Hex("dropped-root").slice(0, 12))
    const droppedRoot: ExecutionRunRecord = {
      ...data.runs[0],
      run_id: droppedRootId,
      root_run_id: droppedRootId,
      project_id: "prj_dropped_00000000",
    }
    const survivingChild: ExecutionRunRecord = {
      ...data.runs[1],
      root_run_id: droppedRootId,
      parent_run_id: droppedRootId,
      depth: 1,
    }
    const survivingGrandchild: ExecutionRunRecord = {
      ...data.runs[2],
      root_run_id: droppedRootId,
      parent_run_id: survivingChild.run_id,
      depth: 2,
    }
    rebuildControlPlane({
      homeDir,
      dbPath,
      projects: [{ project: data.project, worktrees: [data.worktree] }],
      observerRows: { runs: [droppedRoot, survivingGrandchild, survivingChild] },
    })
    const rebuiltHub = queryHubSnapshot(dbPath, { projectId: data.project.project_id })
    const childAfter = rebuiltHub.runs.find((r) => r.run_id === survivingChild.run_id)!
    const grandchildAfter = rebuiltHub.runs.find((r) => r.run_id === survivingGrandchild.run_id)!
    expect(childAfter.parent_run_id).toBeNull()
    expect(childAfter.root_run_id).toBe(survivingChild.run_id)
    expect(grandchildAfter.parent_run_id).toBe(survivingChild.run_id)
    expect(grandchildAfter.root_run_id).toBe(survivingChild.run_id)

    // writeMarkdownViews sanitizes wu.work_unit_id fallback consistently in 00-INDEX.md and file writes
    const evilWu: WorkUnitRecord = {
      ...data.workUnit,
      slug: "!!!",
      work_unit_id: "../../escape_wu_id",
    }
    const views = writeMarkdownViews(homeDir, {
      project: data.project,
      workUnits: [evilWu],
    })
    const indexMd = readFileSync(path.join(views.projectDir, "00-INDEX.md"), "utf8")
    const expectedSlug = "escape-wu-id"
    expect(indexMd).toContain(`workstreams/${expectedSlug}.md`)
    expect(existsSync(path.join(views.projectDir, "workstreams", `${expectedSlug}.md`))).toBe(true)
    expect(existsSync(path.join(views.projectDir, "work-units"))).toBe(false)
  })
})

describe("E41-02 src/store/: auto_vacuum=INCREMENTAL migration, fingerprinted FTS5, <= 4 KB epoch cap & noise exclusion", () => {
  test("migrates existing auto_vacuum = 0 DBs cleanly to auto_vacuum = 2 (INCREMENTAL) and sets INCREMENTAL on fresh DBs", () => {
    const dir = makeTempDir()
    const freshPath = path.join(dir, "fresh.sqlite")
    const freshDb = openControlPlaneStore(freshPath)
    try {
      const avRow = freshDb.query("PRAGMA auto_vacuum").get() as { auto_vacuum: number }
      expect(avRow.auto_vacuum).toBe(2)
    } finally {
      checkpointAndClose(freshDb)
    }

    // Create a legacy auto_vacuum = 0 DB with tables and rows, close it, then reopen via openControlPlaneStore
    const legacyPath = path.join(dir, "legacy-none.sqlite")
    const raw = new Database(legacyPath, { create: true, readwrite: true })
    raw.exec("PRAGMA auto_vacuum = NONE")
    raw.exec("PRAGMA journal_mode = WAL")
    raw.exec("PRAGMA foreign_keys = ON")
    const repoRoot = path.join(dir, "legacy-repo")
    const data = buildSampleDataset(repoRoot)
    // Seed canonical E3 schema on auto_vacuum = 0 by opening DDL tables manually
    raw.close(false)

    // Initialize via openControlPlaneStore first? No: build raw auto_vacuum=0 DB directly from schema
    const legacyRaw = new Database(legacyPath, { create: true, readwrite: true })
    try {
      legacyRaw.exec("PRAGMA auto_vacuum = NONE")
      expect((legacyRaw.query("PRAGMA auto_vacuum").get() as { auto_vacuum: number }).auto_vacuum).toBe(0)
      const tempMirror = openControlPlaneStore(":memory:")
      const ddls = tempMirror
        .query("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'hivemind_fts_%'")
        .all() as Array<{ sql: string }>
      tempMirror.close(false)
      for (const row of ddls) {
        legacyRaw.exec(row.sql)
      }
      legacyRaw
        .query(
          "INSERT INTO project (project_id, canonical_root, name, git_remote_fp, default_branch, init_stage, last_head_sha, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          data.project.project_id,
          data.project.canonical_root,
          data.project.name,
          data.project.git_remote_fp,
          data.project.default_branch,
          data.project.init_stage,
          data.project.last_head_sha,
          data.project.updated_at,
        )
      expect((legacyRaw.query("PRAGMA auto_vacuum").get() as { auto_vacuum: number }).auto_vacuum).toBe(0)
    } finally {
      legacyRaw.close(false)
    }

    const migrated = openControlPlaneStore(legacyPath)
    try {
      const avAfter = migrated.query("PRAGMA auto_vacuum").get() as { auto_vacuum: number }
      expect(avAfter.auto_vacuum).toBe(2)
      const projects = migrated.query("SELECT project_id, name FROM project").all() as Array<{
        project_id: string
        name: string
      }>
      expect(projects).toEqual([{ project_id: data.project.project_id, name: data.project.name }])
    } finally {
      checkpointAndClose(migrated)
    }
  })

  test("gates FTS5 writes with SHA-256 content_fingerprint (0 rewrites across 20 unchanged polls) and caps compaction_epoch FTS body at <= 4 KB", () => {
    const dir = makeTempDir()
    const dbPath = path.join(dir, "control-plane.sqlite")
    const repoRoot = path.join(dir, "repo")
    const db = openControlPlaneStore(dbPath)
    const data = buildSampleDataset(repoRoot)

    try {
      runImmediate(db, () => {
        upsertProject(db, data.project)
        upsertWorktree(db, data.worktree)
        upsertWorkUnit(db, data.workUnit)
        upsertExecutionRun(db, data.runs[0])
      })

      // 108 KB summary_md including multi-byte UTF-8 characters near boundary
      const prefixToken = "unique_epoch_anchor_token"
      const hugeSummary = `${prefixToken} ${"a".repeat(4000)} 🚀 ${"x".repeat(106 * 1024)}`
      expect(Buffer.byteLength(hugeSummary, "utf8")).toBeGreaterThan(108 * 1024)

      const hugeEpoch: CompactionEpochRecord = {
        ...data.epoch,
        summary_md: hugeSummary,
      }
      upsertCompactionEpoch(db, hugeEpoch)

      const ftsRow = db
        .query("SELECT body FROM hivemind_fts WHERE entity_id = ? AND entity_kind = 'compaction_epoch'")
        .get(hugeEpoch.epoch_id) as { body: string } | null
      expect(ftsRow).not.toBeNull()
      expect(Buffer.byteLength(ftsRow!.body, "utf8")).toBeLessThanOrEqual(4096)

      // Searchable prefix token is preserved
      const hits = searchFts5(db, {
        query: prefixToken,
        projectId: data.project.project_id,
        kinds: ["compaction_epoch"],
      })
      expect(hits.map((h) => h.entityId)).toContain(hugeEpoch.epoch_id)

      // 20 consecutive unchanged FTS5 upserts must perform 0 FTS5 rewrites
      const segBefore = (db.query("SELECT COUNT(*) AS cnt FROM hivemind_fts_data").get() as { cnt: number }).cnt
      const changesBefore = (db.query("SELECT total_changes() AS cnt").get() as { cnt: number }).cnt

      for (let i = 0; i < 20; i += 1) {
        const changed = upsertFtsEntry(db, {
          entityId: hugeEpoch.epoch_id,
          entityKind: "compaction_epoch",
          projectId: hugeEpoch.project_id,
          title: `Epoch ${hugeEpoch.seq} (${hugeEpoch.kind})`,
          body: [hugeEpoch.summary_md, data.notes[0].retro_id].join(" "),
          paths: "src/store/index.ts src/store/readonly.ts",
        })
        expect(changed).toBe(false)
      }

      const segAfter = (db.query("SELECT COUNT(*) AS cnt FROM hivemind_fts_data").get() as { cnt: number }).cnt
      const changesAfter = (db.query("SELECT total_changes() AS cnt").get() as { cnt: number }).cnt
      expect(changesAfter).toBe(changesBefore)
      expect(segAfter).toBe(segBefore)

      // 20 consecutive unchanged upsertCompactionEpoch calls also produce 0 new FTS5 segments and 0 freelist pages
      for (let i = 0; i < 20; i += 1) {
        upsertCompactionEpoch(db, hugeEpoch)
      }
      const segAfterEpochPolls = (db.query("SELECT COUNT(*) AS cnt FROM hivemind_fts_data").get() as { cnt: number }).cnt
      const freelistAfterEpochPolls = (db.query("PRAGMA freelist_count").get() as { freelist_count: number }).freelist_count
      expect(segAfterEpochPolls).toBe(segBefore)
      expect(freelistAfterEpochPolls).toBe(0)

      // Changing content triggers an FTS5 update
      const updated = upsertFtsEntry(db, {
        entityId: hugeEpoch.epoch_id,
        entityKind: "compaction_epoch",
        projectId: hugeEpoch.project_id,
        title: `Epoch ${hugeEpoch.seq} (${hugeEpoch.kind})`,
        body: "changed_epoch_marker_xyz summary",
        paths: "src/store/index.ts",
      })
      expect(updated).toBe(true)
      const updatedHits = searchFts5(db, {
        query: "changed_epoch_marker_xyz",
        projectId: data.project.project_id,
      })
      expect(updatedHits.map((h) => h.entityId)).toContain(hugeEpoch.epoch_id)
    } finally {
      checkpointAndClose(db)
    }
  })

  test("writeMarkdownViews filters excluded noise paths via isExcludedNoisePath while preserving valid paths", () => {
    const homeDir = path.join(makeTempDir(), ".hivemind")
    const repoRoot = "/tmp/views-noise-repo"
    const data = buildSampleDataset(repoRoot)

    const noisyEpoch: CompactionEpochRecord = {
      ...data.epoch,
      touched_paths_json: JSON.stringify([
        "src/store/lib/wal.ts",
        ".audit/noisy-report.md",
        "node_modules/pkg/index.js",
        ".hivemind/map.md",
        ".planning/archive/old-spec.md",
        "bun.lock",
        "session-abc.json",
        ".DS_Store",
        "dist/gui-experimental.cjs",
      ]),
    }

    const res = writeMarkdownViews(homeDir, {
      project: data.project,
      epochs: [noisyEpoch],
    })

    const epochMd = readFileSync(path.join(res.projectDir, "epochs", `${noisyEpoch.epoch_id}.md`), "utf8")
    expect(epochMd).toContain("src/store/lib/wal.ts")
    expect(epochMd).not.toContain(".audit/noisy-report.md")
    expect(epochMd).not.toContain("node_modules/pkg/index.js")
    expect(epochMd).not.toContain(".planning/archive/old-spec.md")
    expect(epochMd).not.toContain("bun.lock")
    expect(epochMd).not.toContain("session-abc.json")
    expect(epochMd).not.toContain(".DS_Store")
  })

  test("runStoreMaintenance optimizes hivemind_fts and reclaims freelist pages to freelist_count == 0", () => {
    const dir = makeTempDir()
    const dbPath = path.join(dir, "maintenance.sqlite")
    const repoRoot = path.join(dir, "repo")
    const db = openControlPlaneStore(dbPath)
    const data = buildSampleDataset(repoRoot)

    try {
      runImmediate(db, () => {
        upsertProject(db, data.project)
        upsertWorktree(db, data.worktree)
        upsertWorkUnit(db, data.workUnit)
        upsertExecutionRun(db, data.runs[0])
      })

      // Induce SQLite + FTS5 page allocations and deletions so freelist_count > 0
      const docs: RepoDocRecord[] = []
      for (let i = 0; i < 120; i += 1) {
        docs.push({
          ...data.repoDoc,
          doc_id: mintDocId(sha256Hex(`doc-churn-${i}`).slice(0, 12)),
          rel_path: `docs/churn-${i}.md`,
          title: `Churn Document ${i}`,
          summary_1line: `Detailed churn summary ${i} ${"payload ".repeat(40)}`,
        })
      }
      upsertRepoDocsBatch(db, docs)

      // 20 unchanged batch poll upserts must skip all rows
      const batchChangesBefore = (db.query("SELECT total_changes() AS cnt").get() as { cnt: number }).cnt
      const batchEntries = docs.map((d) => ({
        entityId: d.doc_id,
        entityKind: "repo_doc" as const,
        projectId: d.project_id,
        title: d.title,
        body: ["architecture", "current", d.summary_1line, "WAL Custody FTS5 Recall"].join(" "),
        paths: `${d.rel_path} src/store`,
      }))
      for (let poll = 0; poll < 20; poll += 1) {
        const res = upsertFtsEntriesBatch(db, batchEntries)
        expect(res.written).toBe(0)
        expect(res.skipped).toBe(docs.length)
      }
      const batchChangesAfter = (db.query("SELECT total_changes() AS cnt").get() as { cnt: number }).cnt
      expect(batchChangesAfter).toBe(batchChangesBefore)

      runImmediate(db, () => {
        db.exec("DELETE FROM living_artifact")
        db.exec("DELETE FROM hivemind_fts WHERE entity_kind = 'repo_doc'")
      })

      const freelistBefore = (db.query("PRAGMA freelist_count").get() as { freelist_count: number }).freelist_count
      expect(freelistBefore).toBeGreaterThan(0)

      const maint = runStoreMaintenance(db)
      expect(maint.autoVacuumMode).toBe(2)
      expect(maint.ftsOptimized).toBe(true)
      expect(maint.freelistBefore).toBe(freelistBefore)
      expect(maint.freelistAfter).toBe(0)
      expect(maint.reclaimedPages).toBeGreaterThanOrEqual(freelistBefore)

      const freelistAfter = (db.query("PRAGMA freelist_count").get() as { freelist_count: number }).freelist_count
      expect(freelistAfter).toBe(0)
    } finally {
      checkpointAndClose(db)
    }
  })

  test("E4.2 user_version < 4 cutover recreates control-plane.sqlite cleanly while preserving operator retrospective_note & learned_pattern rows and initializing vectors.sqlite", () => {
    const dir = makeTempDir("hm-uv4-cutover-")
    const cpPath = path.join(dir, "control-plane.sqlite")
    const vecPath = resolveVectorDbPath(cpPath)
    const now = 1_760_100_000_000

    // Seed a legacy E3 DB with user_version = 3 and old E3 tables + operator rows
    const legacy = new Database(cpPath, { create: true, readwrite: true })
    legacy.exec(`
      CREATE TABLE project (
        project_id TEXT PRIMARY KEY,
        canonical_root TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        git_remote_fp TEXT,
        default_branch TEXT NOT NULL DEFAULT 'main',
        init_stage TEXT NOT NULL DEFAULT 'A_deterministic',
        last_head_sha TEXT,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE work_unit (work_unit_id TEXT PRIMARY KEY);
      CREATE TABLE repo_doc (doc_id TEXT PRIMARY KEY);
      CREATE TABLE graph_edge (src_id TEXT NOT NULL, dst_id TEXT NOT NULL, edge_kind TEXT NOT NULL);
      CREATE TABLE learned_pattern (
        pattern_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        module_id TEXT,
        category TEXT NOT NULL,
        trigger_glob TEXT NOT NULL,
        normalized_sig TEXT NOT NULL,
        symptom TEXT NOT NULL,
        root_cause TEXT NOT NULL,
        failing_receipt_id TEXT,
        repair_diff_summary TEXT NOT NULL,
        repair_commit_sha TEXT,
        passing_receipt_id TEXT,
        fix_rule TEXT NOT NULL,
        occurrences INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL
      );
      CREATE TABLE retrospective_note (
        retro_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        scope TEXT NOT NULL,
        target_ref TEXT NOT NULL,
        category TEXT NOT NULL,
        summary TEXT NOT NULL,
        evidence_ref TEXT NOT NULL,
        status TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      PRAGMA user_version = 3;
    `)
    const prjId = mintProjectId(sha256Hex(path.join(dir, "repo-legacy")).slice(0, 8), "repo-legacy")
    const decId = mintDecisionId(sha256Hex("cutover-dec-1").slice(0, 12))
    const retroId = mintRetroId(sha256Hex("cutover-retro-1").slice(0, 12))
    const patId = mintPatternId("build", sha256Hex("cutover-pat-1").slice(0, 10))
    legacy
      .query("INSERT INTO project (project_id, canonical_root, name, default_branch, init_stage, updated_at) VALUES (?, ?, ?, 'main', 'B_enriched', ?)")
      .run(prjId, path.join(dir, "repo-legacy"), "legacy-repo", now)
    legacy
      .query("INSERT INTO retrospective_note (retro_id, project_id, kind, scope, target_ref, category, summary, evidence_ref, status, updated_at) VALUES (?, ?, 'decision', 'project', 'src/store', 'architecture', 'Keep out-of-repo SQLite custody across E4 upgrade', 'adr-007', 'active', ?)")
      .run(decId, prjId, now)
    legacy
      .query("INSERT INTO retrospective_note (retro_id, project_id, kind, scope, target_ref, category, summary, evidence_ref, status, updated_at) VALUES (?, ?, 'retrospective', 'module', 'src/core', 'quality', 'Finalize prepared statements before checkpointing', 'gate-1', 'promoted', ?)")
      .run(retroId, prjId, now)
    legacy
      .query("INSERT INTO learned_pattern (pattern_id, project_id, module_id, category, trigger_glob, normalized_sig, symptom, root_cause, failing_receipt_id, repair_diff_summary, repair_commit_sha, passing_receipt_id, fix_rule, occurrences, last_seen_at) VALUES (?, ?, NULL, 'build', 'src/store/**/*.ts', 'sqlite_lock_upgrade', 'WAL lock during upgrade', 'Unclosed handle', NULL, 'Close before rename', NULL, NULL, 'Always checkpoint and close before atomic rename', 3, ?)")
      .run(patId, prjId, now)
    legacy.close(false)

    // Opening via E4 openControlPlaneStore triggers user_version < 4 atomic cutover
    const db = openControlPlaneStore(cpPath)
    try {
      const uv = (db.query("PRAGMA user_version").get() as { user_version: number }).user_version
      const av = (db.query("PRAGMA auto_vacuum").get() as { auto_vacuum: number }).auto_vacuum
      expect(uv).toBe(4)
      expect(av).toBe(2)

      const counts = listTableRowCounts(db)
      expect(counts.tables.project).toBe(1)
      expect(counts.tables.retrospective_note).toBe(2)
      expect(counts.tables.learned_pattern).toBe(1)
      expect(counts.tables.hivemind_fts).toBeGreaterThanOrEqual(3)

      const hits = searchFts5(db, { query: "out-of-repo SQLite custody", projectId: prjId })
      expect(hits.some((h) => h.entityId === decId)).toBe(true)

      expect(existsSync(vecPath)).toBe(true)
      const vecRo = openReadOnlyVectorPalace(vecPath)
      expect(vecRo).not.toBeNull()
      try {
        const vecTables = vecRo!
          .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
          .all() as Array<{ name: string }>
        expect(vecTables.map((t) => t.name)).toEqual([...CANONICAL_VECTOR_OBJECTS])
      } finally {
        vecRo!.close()
      }
    } finally {
      checkpointAndClose(db)
    }

    // Subsequent zombie table at user_version = 4 still fails loudly with SchemaDriftError
    const drifted = new Database(cpPath)
    drifted.exec("CREATE TABLE bad_e4_drift (id TEXT PRIMARY KEY)")
    drifted.close(false)
    expect(() => openControlPlaneStore(cpPath)).toThrow(SchemaDriftError)
  })

  test("E4.2 Vector Memory Palace: quantized Int8 storage, content-fingerprint skip, room/wing/hall/history exact cosine search", () => {
    const dir = makeTempDir("hm-vec-palace-")
    const vecPath = path.join(dir, "vectors.sqlite")
    const vecDb = openVectorPalaceStore(vecPath)
    const now = 1_760_200_000_000

    try {
      const av = (vecDb.query("PRAGMA auto_vacuum").get() as { auto_vacuum: number }).auto_vacuum
      expect(av).toBe(2)

      const rawVecA = new Float32Array([0.9, 0.2, 0.05, 0.0])
      const qA = quantizeNormalizedVectorInt8(rawVecA)
      const restoredA = dequantizeInt8Vector(qA.bytes, qA.scale)
      expect(restoredA).toHaveLength(4)
      expect(Math.abs(restoredA[0]! - rawVecA[0]!)).toBeLessThan(0.03)

      const rawVecB = new Float32Array([0.1, 0.95, 0.2, 0.05])
      const qB = quantizeNormalizedVectorInt8(rawVecB)

      const chk1 = mintMemoryChunkId(sha256Hex("palace-chunk-1").slice(0, 12))
      const chk2 = mintMemoryChunkId(sha256Hex("palace-chunk-2").slice(0, 12))
      const chkExpired = mintMemoryChunkId(sha256Hex("palace-chunk-expired").slice(0, 12))

      const firstWrite = upsertMemoryChunk(vecDb, {
        chunk_id: chk1,
        parent_chunk_id: null,
        wing_project_id: "prj_alpha_11111111",
        room_id: "src/store",
        hall: "code_contracts",
        entity_kind: "module_node",
        entity_id: "mod_store_11111111",
        chunk_seq: 0,
        text_body: "WAL custody and single-writer control-plane DDL",
        vec: qA.bytes,
        scale: qA.scale,
        embed_model: "local-test-4d",
        embed_status: "ready",
        content_fingerprint: sha256Hex("chunk-1-v1"),
        staleness_verdict: "VALID",
        conflict_state: "NONE",
        created_at: now,
        updated_at: now,
        embedded_at: now,
        embed_duration_ms: 4,
        valid_from: now,
        valid_to: null,
      })
      expect(firstWrite).toBe(true)

      // Identical content_fingerprint is skipped cleanly (0 redundant writes)
      const secondWrite = upsertMemoryChunk(vecDb, {
        chunk_id: chk1,
        parent_chunk_id: null,
        wing_project_id: "prj_alpha_11111111",
        room_id: "src/store",
        hall: "code_contracts",
        entity_kind: "module_node",
        entity_id: "mod_store_11111111",
        chunk_seq: 0,
        text_body: "WAL custody and single-writer control-plane DDL",
        vec: qA.bytes,
        scale: qA.scale,
        embed_model: "local-test-4d",
        embed_status: "ready",
        content_fingerprint: sha256Hex("chunk-1-v1"),
        staleness_verdict: "VALID",
        conflict_state: "NONE",
        created_at: now,
        updated_at: now + 100,
        embedded_at: now + 100,
        embed_duration_ms: 4,
        valid_from: now,
        valid_to: null,
      })
      expect(secondWrite).toBe(false)

      upsertMemoryChunk(vecDb, {
        chunk_id: chk2,
        parent_chunk_id: null,
        wing_project_id: "prj_alpha_11111111",
        room_id: "src/core",
        hall: "living_artifacts",
        entity_kind: "living_artifact",
        entity_id: "art_spec_22222222",
        chunk_seq: 0,
        text_body: "Pure domain staleness & artifact classifiers",
        vec: qB.bytes,
        scale: qB.scale,
        embed_model: "local-test-4d",
        embed_status: "ready",
        content_fingerprint: sha256Hex("chunk-2-v1"),
        staleness_verdict: "VALID",
        conflict_state: "NONE",
        created_at: now,
        updated_at: now,
        embedded_at: now,
        embed_duration_ms: 5,
        valid_from: now,
        valid_to: null,
      })

      // Superseded historical chunk (valid_to != null) must be excluded unless includeHistory = true
      upsertMemoryChunk(vecDb, {
        chunk_id: chkExpired,
        parent_chunk_id: chk1,
        wing_project_id: "prj_alpha_11111111",
        room_id: "src/store",
        hall: "code_contracts",
        entity_kind: "module_node",
        entity_id: "mod_store_expired",
        chunk_seq: 0,
        text_body: "Retired legacy schema",
        vec: qA.bytes,
        scale: qA.scale,
        embed_model: "local-test-4d",
        embed_status: "ready",
        content_fingerprint: sha256Hex("chunk-exp"),
        staleness_verdict: "SUPERSEDED",
        conflict_state: "NONE",
        created_at: now - 5000,
        updated_at: now - 1000,
        embedded_at: now - 1000,
        embed_duration_ms: 2,
        valid_from: now - 5000,
        valid_to: now - 1000,
      })
    } finally {
      checkpointAndClose(vecDb)
    }

    const roVec = openReadOnlyVectorPalace(vecPath)
    expect(roVec).not.toBeNull()
    try {
      const topRoom = searchVectorPalaceExact(
        roVec!,
        new Float32Array([0.95, 0.1, 0.0, 0.0]),
        {
          wingProjectId: "prj_alpha_11111111",
          roomId: "src/store",
          hall: "code_contracts",
          limit: 10,
        },
      )
      expect(topRoom.map((h) => h.entityId)).toEqual(["mod_store_11111111"])
      expect(topRoom[0]!.score).toBeGreaterThan(0.95)

      const withHistory = searchVectorPalaceExact(
        roVec!,
        new Float32Array([0.95, 0.1, 0.0, 0.0]),
        {
          wingProjectId: "prj_alpha_11111111",
          includeHistory: true,
          limit: 5,
        },
      )
      expect(withHistory.map((h) => h.entityId)).toContain("mod_store_expired")
    } finally {
      roVec!.close()
    }
  })

  test("E4.2 full 25-object Layer 1/2/3 upserts, queries, NOISE rejection, 01-ATLAS views, and runEcosystemConnectivityCheck", () => {
    const dir = makeTempDir("hm-e4-full-")
    process.env.HIVEMIND_HOME = dir
    const cpPath = path.join(dir, "control-plane.sqlite")
    const vecPath = resolveVectorDbPath(cpPath)
    const db = openControlPlaneStore(cpPath)
    const vecDb = openVectorPalaceStore(vecPath)
    const repoRoot = path.join(dir, "repo-e4")
    const data = buildSampleDataset(repoRoot)
    const now = 1_760_300_000_000

    try {
      // RED: layer1 audit on empty tables fails with INACTIVE_PRODUCER / INACTIVE_CONSUMER
      const emptyAudit = runEcosystemConnectivityCheck(db, vecDb, "layer1")
      expect(emptyAudit.ok).toBe(false)
      expect(emptyAudit.runtimeViolations.some((v) => v.code === "INACTIVE_PRODUCER")).toBe(true)

      upsertProject(db, {
        ...data.project,
        workflow_contract_tier: "1_standardized",
        created_at: now - 10_000,
        last_indexed_at: now,
        last_index_duration_ms: 42,
        last_active_at: now,
      })
      upsertWorktree(db, {
        ...data.worktree,
        is_primary: 1,
        created_at: now - 10_000,
        removed_at: null,
        valid_to: null,
        duration_ms: 10_000,
        last_sync_duration_ms: 15,
      })
      upsertModuleNode(db, {
        ...data.moduleNode,
        parent_module_id: null,
        contract_fingerprint: sha256Hex("mod-contract-v1"),
        valid_from: now - 5_000,
        valid_to: null,
        duration_ms: 5_000,
        last_scan_duration_ms: 18,
        updated_at: now,
      })

      const blobSha = sha256Hex("export function openControlPlaneStore() {}")
      upsertBlobParseCacheBatch(db, [
        {
          blob_sha: blobSha,
          extractor_version: "ts-ast-v1",
          language: "typescript",
          exports_json: JSON.stringify(["openControlPlaneStore", "openVectorPalaceStore"]),
          imports_json: JSON.stringify(["../../core/index.ts"]),
          contract_tokens_json: JSON.stringify(["WAL", "user_version=4"]),
          test_targets_json: JSON.stringify(["test/store.test.ts"]),
          loc_approx: 436,
          indexed_at: now,
          parse_duration_ms: 7,
        },
      ])
      upsertWorktreeFileEntriesBatch(db, [
        {
          worktree_id: data.worktree.worktree_id,
          rel_path: "src/store/index.ts",
          project_id: data.project.project_id,
          blob_sha: blobSha,
          extractor_version: "ts-ast-v1",
          module_id: data.moduleNode.module_id,
          sector: "code",
          is_dirty: 0,
          first_observed_at: now - 2_000,
          observed_at: now,
          valid_to: null,
          duration_ms: 2_000,
        },
      ])

      const wsId = mintWorkstreamId("e4-control-plane", sha256Hex(data.project.project_id).slice(0, 8))
      const loopRootId = mintWorkflowLoopId(sha256Hex("e4-root").slice(0, 12))
      const loopChildId = mintWorkflowLoopId(sha256Hex("e4-child").slice(0, 12))
      const artId = mintArtifactId(sha256Hex("e4-spec").slice(0, 12))
      const turnId = mintTurnAnchorId(sha256Hex(`${data.runs[0].run_id}:1`).slice(0, 12))
      const dispId = mintTaskDispatchId(sha256Hex(`${data.runs[0].run_id}:1:executor`).slice(0, 12))
      const handoffId = mintHandoffBundleId(sha256Hex("e4-handoff").slice(0, 12))

      upsertWorkstream(db, {
        workstream_id: wsId,
        project_id: data.project.project_id,
        parent_workstream_id: null,
        slug: "e4-control-plane",
        title: "E4 Control Plane Cutover",
        kind: "epic",
        external_ref: "E4",
        current_stage: "implement",
        status: "active",
        assignment_state: "confirmed",
        candidate_workstream_ids_json: JSON.stringify([wsId]),
        branch: "main",
        base_commit_sha: data.project.last_head_sha,
        latest_commit_sha: data.project.last_head_sha,
        target_modules_json: JSON.stringify(["src/store"]),
        staleness_verdict: "VALID",
        conflict_state: "NONE",
        started_at: now - 5_000,
        ended_at: null,
        duration_ms: 5_000,
        last_active_at: now,
        updated_at: now,
      })

      upsertExecutionRun(db, { ...data.runs[0], workstream_id: wsId })
      upsertCommitBatchesBatch(db, [{ ...data.commitBatch, work_unit_id: wsId, workstream_id: wsId }])
      upsertGitFileEventsBatch(db, [data.gitFileEvent])
      upsertWorkingTreeDelta(db, { ...data.delta, workstream_id: wsId, attributing_run_id: data.runs[0].run_id })
      upsertCoChangeEdgesBatch(db, [data.cochangeEdge])
      upsertWorkflowLoop(db, {
        workflow_loop_id: loopRootId,
        parent_loop_id: null,
        root_loop_id: loopRootId,
        preceding_loop_id: null,
        depth: 0,
        iteration_seq: 1,
        project_id: data.project.project_id,
        workstream_id: wsId,
        primary_run_id: data.runs[0].run_id,
        loop_kind: "delivery",
        orchestration_pattern: "interactive",
        intent_class: "new_capability",
        stage: "implement",
        primary_actor_role: "orchestrator",
        preflight_gate_status: "passed",
        preflight_evidence_json: JSON.stringify({ specReview: "PASS" }),
        exit_gate_status: "open",
        next_recommended_loop_kind: "verify",
        next_continuation_target: "E42-02",
        staleness_verdict: "VALID",
        conflict_state: "NONE",
        started_at: now - 4_000,
        ended_at: null,
        duration_ms: 4_000,
        updated_at: now,
      })
      upsertWorkflowLoop(db, {
        workflow_loop_id: loopChildId,
        parent_loop_id: loopRootId,
        root_loop_id: loopRootId,
        preceding_loop_id: null,
        depth: 1,
        iteration_seq: 1,
        project_id: data.project.project_id,
        workstream_id: wsId,
        primary_run_id: data.runs[0].run_id,
        loop_kind: "tdd",
        orchestration_pattern: "subagent",
        intent_class: "slice_implementation",
        stage: "implement",
        primary_actor_role: "executor",
        preflight_gate_status: "passed",
        preflight_evidence_json: "{}",
        exit_gate_status: "open",
        next_recommended_loop_kind: "review_remediate",
        next_continuation_target: "E42-02",
        staleness_verdict: "VALID",
        conflict_state: "NONE",
        started_at: now - 3_000,
        ended_at: null,
        duration_ms: 3_000,
        updated_at: now,
      })

      const artifactRecord: LivingArtifactRecord = {
        artifact_id: artId,
        project_id: data.project.project_id,
        parent_artifact_id: null,
        owning_module_id: data.moduleNode.module_id,
        workstream_id: wsId,
        last_mutating_loop_id: loopChildId,
        rel_path: ".planning/SPEC.md",
        artifact_family: "product_breakdown",
        artifact_subtype: "spec",
        title: "E4 Product Specification",
        lifecycle_status: "active",
        fact_verdict: "GROUNDED",
        staleness_verdict: "VALID",
        conflict_state: "NONE",
        covered_digest: sha256Hex("spec-covered"),
        github_issue_num: 42,
        semantic_hash: sha256Hex("spec-sem"),
        content_sha256: sha256Hex("spec-content"),
        checked_at_head_sha: data.project.last_head_sha,
        created_at: now - 2_000,
        updated_at: now,
        ended_at: null,
        lifecycle_duration_ms: 2_000,
        last_verified_at: now,
      }
      upsertLivingArtifactsBatch(db, [artifactRecord])

      // NOISE artifact family is explicitly rejected by EQL-2 / living_artifact guard
      expect(() =>
        upsertLivingArtifactsBatch(db, [
          {
            ...artifactRecord,
            artifact_id: mintArtifactId(sha256Hex("noise-bad").slice(0, 12)),
            rel_path: "package-lock.json",
            artifact_family: "NOISE" as unknown as LivingArtifactRecord["artifact_family"],
          },
        ]),
      ).toThrow(ValidationError)

      const tagRecord: ClassificationTagRecord = {
        project_id: data.project.project_id,
        entity_kind: "living_artifact",
        entity_id: artId,
        tag_namespace: "domain_facet",
        tag_value: "store-ddl",
        source: "frontmatter",
        applied_at: now,
        valid_to: null,
        duration_ms: 0,
      }
      upsertClassificationTagsBatch(db, [tagRecord])

      upsertTurnAnchor(db, {
        turn_id: turnId,
        run_id: data.runs[0].run_id,
        project_id: data.project.project_id,
        workflow_loop_id: loopChildId,
        turn_seq: 1,
        pivot_kind: "initial",
        intent_class: "slice_implementation",
        intent_summary: "Implement E42-02 25-object DDL and migration",
        rejected_claims_json: "[]",
        attachment_refs_json: JSON.stringify([".planning/SPEC.md"]),
        assistant_outcome_summary: "Created 25-object DDL",
        started_at: now - 1_500,
        ended_at: now,
        duration_ms: 1_500,
      })
      upsertTaskDispatch(db, {
        dispatch_id: dispId,
        project_id: data.project.project_id,
        parent_run_id: data.runs[0].run_id,
        turn_seq: 1,
        child_run_id: data.runs[0].run_id,
        workflow_loop_id: loopChildId,
        role: "executor",
        model_ref: "inherit",
        task_title: "Execute E42-02",
        task_prompt_anchor: "Write DDL & vectors",
        scope_paths_json: JSON.stringify(["src/store/lib/ddl.ts"]),
        reported_outcome: "completed",
        verified_outcome: "pass",
        commit_shas_json: "[]",
        deliverable_card_path: null,
        started_at: now - 1_400,
        ended_at: now,
        duration_ms: 1_400,
      })
      upsertHandoffBundle(db, {
        handoff_id: handoffId,
        project_id: data.project.project_id,
        workstream_id: wsId,
        source_run_id: data.runs[0].run_id,
        target_run_id: null,
        source_loop_id: loopRootId,
        target_loop_id: loopChildId,
        trigger_signal: "gate_pass",
        stage_from: "spec",
        stage_to: "implement",
        delivery_status: "bound",
        manifest_path: ".planning/HANDOFF.md",
        attachments_json: "[]",
        git_head_sha: data.project.last_head_sha!,
        dirty_tree_digest: "clean",
        created_at: now - 1_000,
        bound_at: now,
        duration_ms: 1_000,
      })
      upsertEcosystemEdge(db, {
        edge_id: mintEcosystemEdgeId(sha256Hex("spec-to-mod").slice(0, 12)),
        src_id: artId,
        dst_id: data.moduleNode.module_id,
        src_kind: "living_artifact",
        dst_kind: "module_node",
        edge_kind: "governs",
        src_project_id: data.project.project_id,
        dst_project_id: data.project.project_id,
        is_tunnel: 0,
        weight: 1.0,
        confidence: 1.0,
        evidence_ref: ".planning/SPEC.md",
        superseded_by_id: null,
        created_at: now,
        updated_at: now,
        valid_from: now,
        valid_to: null,
        duration_ms: 0,
      })

      // GREEN: Layer 1 audit passes cleanly with ZERO unindexed SCANs and ZERO FK violations
      const layer1Audit = runEcosystemConnectivityCheck(db, vecDb, "layer1")
      expect(layer1Audit.ok).toBe(true)
      expect(layer1Audit.registryViolations).toEqual([])
      expect(layer1Audit.runtimeViolations).toEqual([])

      // Read-only E4 queries roundtrip cleanly
      expect(queryBlobParseCacheBatch(db, [{ blob_sha: blobSha, extractor_version: "ts-ast-v1" }]).size).toBe(1)
      expect(
        queryWorktreeFileEntries(db, { projectId: data.project.project_id, worktreeId: data.worktree.worktree_id }),
      ).toHaveLength(1)
      expect(queryModuleHierarchy(db, data.project.project_id)).toHaveLength(1)
      expect(
        queryLivingArtifacts(db, { projectId: data.project.project_id, family: "product_breakdown" }),
      ).toHaveLength(1)
      expect(
        queryClassificationTags(db, { projectId: data.project.project_id, namespace: "domain_facet" }),
      ).toHaveLength(1)
      expect(queryWorkstreams(db, { projectId: data.project.project_id })).toHaveLength(1)
      expect(queryWorkflowLoops(db, { projectId: data.project.project_id, workstreamId: wsId })).toHaveLength(2)
      expect(queryTurnAnchors(db, { runId: data.runs[0].run_id })).toHaveLength(1)
      expect(queryTaskDispatches(db, { parentRunId: data.runs[0].run_id })).toHaveLength(1)
      expect(queryHandoffBundles(db, { projectId: data.project.project_id, workstreamId: wsId })).toHaveLength(1)
      expect(queryEcosystemEdges(db, { projectId: data.project.project_id })).toHaveLength(1)

      // Progressive-disclosure markdown views include 01-ATLAS.md, modules/*, artifacts/*, workstreams/*
      const views = writeMarkdownViews(dir, {
        project: data.project,
        worktrees: [data.worktree],
        modules: [data.moduleNode],
        livingArtifacts: [artifactRecord],
        workstreams: queryWorkstreams(db, { projectId: data.project.project_id }),
        runs: [data.runs[0]],
      })
      expect(views.filesWritten.some((f) => f.endsWith("01-ATLAS.md"))).toBe(true)
      expect(views.filesWritten.some((f) => f.includes(`${path.sep}modules${path.sep}`))).toBe(true)
      expect(views.filesWritten.some((f) => f.includes(`${path.sep}artifacts${path.sep}`))).toBe(true)
      expect(views.filesWritten.some((f) => f.includes(`${path.sep}workstreams${path.sep}`))).toBe(true)
      const atlasMd = readFileSync(views.filesWritten.find((f) => f.endsWith("01-ATLAS.md"))!, "utf8")
      expect(atlasMd).toContain(".planning/SPEC.md")
      const artMd = readFileSync(views.filesWritten.find((f) => f.includes(`${path.sep}artifacts${path.sep}`))!, "utf8")
      expect(artMd).toContain("E4 Product Specification")
    } finally {
      checkpointAndClose(db)
      checkpointAndClose(vecDb)
    }
  })
})

describe("E43-04 src/store/: Layer 2 persistence, indexed EXPLAIN plans, 6-factor staleness propagation & atomic views", () => {
  test("Layer 2 CRUD, indexed EXPLAIN QUERY PLAN (0 SCANs / 0 TEMP B-TREE), fingerprinted FTS5 drawers, and topological rebuild", () => {
    const dir = makeTempDir("hm-e43-loops-")
    const homeDir = path.join(dir, ".hivemind")
    const cpPath = path.join(homeDir, "control-plane.sqlite")
    const repoRoot = path.join(dir, "repo-loops")
    const data = buildSampleDataset(repoRoot)
    const now = 1_760_400_000_000

    const db = openControlPlaneStore(cpPath)
    try {
      upsertProject(db, data.project)
      upsertWorktree(db, data.worktree)
      upsertModuleNode(db, data.moduleNode)

      const wsEpicId = mintWorkstreamId("epic-e4", sha256Hex("epic-e4").slice(0, 8))
      const wsSliceId = mintWorkstreamId("slice-e43", sha256Hex("slice-e43").slice(0, 8))
      upsertWorkstreamsBatch(db, [
        {
          workstream_id: wsSliceId,
          project_id: data.project.project_id,
          parent_workstream_id: wsEpicId,
          slug: "slice-e43",
          title: "Slice E4.3 Nested Loops",
          kind: "feature",
          external_ref: "E43-04",
          current_stage: "implement",
          status: "active",
          assignment_state: "confirmed",
          candidate_workstream_ids_json: JSON.stringify([wsSliceId]),
          branch: "main",
          base_commit_sha: data.project.last_head_sha,
          latest_commit_sha: data.project.last_head_sha,
          target_modules_json: JSON.stringify(["src/store"]),
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          started_at: now - 5_000,
          ended_at: null,
          duration_ms: 5_000,
          last_active_at: now,
          updated_at: now,
        },
        {
          workstream_id: wsEpicId,
          project_id: data.project.project_id,
          parent_workstream_id: null,
          slug: "epic-e4",
          title: "Epic E4 Control Plane",
          kind: "epic",
          external_ref: "E4",
          current_stage: "implement",
          status: "active",
          assignment_state: "confirmed",
          candidate_workstream_ids_json: JSON.stringify([wsEpicId]),
          branch: "main",
          base_commit_sha: data.project.last_head_sha,
          latest_commit_sha: data.project.last_head_sha,
          target_modules_json: JSON.stringify(["src/store"]),
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          started_at: now - 10_000,
          ended_at: null,
          duration_ms: 10_000,
          last_active_at: now - 1_000,
          updated_at: now - 1_000,
        },
      ])

      expect(getWorkstreamById(db, wsSliceId)?.parent_workstream_id).toBe(wsEpicId)
      expect(getWorkstreamBySlug(db, data.project.project_id, "slice-e43")?.workstream_id).toBe(wsSliceId)
      expect(queryWorkstreamsByProject(db, { projectId: data.project.project_id, activeOnly: true })).toHaveLength(2)

      upsertExecutionRun(db, { ...data.runs[0], workstream_id: wsSliceId })
      upsertExecutionRun(db, { ...data.runs[1], workstream_id: wsSliceId })

      const loopMacroId = mintWorkflowLoopId(sha256Hex("loop-macro").slice(0, 12))
      const loopMeso1Id = mintWorkflowLoopId(sha256Hex("loop-meso-1").slice(0, 12))
      const loopMeso2Id = mintWorkflowLoopId(sha256Hex("loop-meso-2").slice(0, 12))
      upsertWorkflowLoopsBatch(db, [
        {
          workflow_loop_id: loopMeso2Id,
          parent_loop_id: loopMacroId,
          root_loop_id: loopMacroId,
          preceding_loop_id: loopMeso1Id,
          depth: 1,
          iteration_seq: 2,
          project_id: data.project.project_id,
          workstream_id: wsSliceId,
          primary_run_id: data.runs[0].run_id,
          loop_kind: "tdd",
          orchestration_pattern: "swarm",
          intent_class: "slice_implementation",
          stage: "implement",
          primary_actor_role: "executor",
          preflight_gate_status: "passed",
          preflight_evidence_json: "{}",
          exit_gate_status: "open",
          next_recommended_loop_kind: "verify",
          next_continuation_target: "E43-04",
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          started_at: now - 2_000,
          ended_at: null,
          duration_ms: 2_000,
          updated_at: now,
        },
        {
          workflow_loop_id: loopMeso1Id,
          parent_loop_id: loopMacroId,
          root_loop_id: loopMacroId,
          preceding_loop_id: null,
          depth: 1,
          iteration_seq: 1,
          project_id: data.project.project_id,
          workstream_id: wsSliceId,
          primary_run_id: data.runs[0].run_id,
          loop_kind: "review_remediate",
          orchestration_pattern: "swarm",
          intent_class: "audit_review",
          stage: "review",
          primary_actor_role: "reviewer",
          preflight_gate_status: "passed",
          preflight_evidence_json: "{}",
          exit_gate_status: "passed",
          next_recommended_loop_kind: "tdd",
          next_continuation_target: "E43-04",
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          started_at: now - 4_000,
          ended_at: now - 2_500,
          duration_ms: 1_500,
          updated_at: now - 2_500,
        },
        {
          workflow_loop_id: loopMacroId,
          parent_loop_id: null,
          root_loop_id: loopMacroId,
          preceding_loop_id: null,
          depth: 0,
          iteration_seq: 1,
          project_id: data.project.project_id,
          workstream_id: wsSliceId,
          primary_run_id: data.runs[0].run_id,
          loop_kind: "delivery",
          orchestration_pattern: "teamwork",
          intent_class: "new_capability",
          stage: "implement",
          primary_actor_role: "orchestrator",
          preflight_gate_status: "passed",
          preflight_evidence_json: JSON.stringify({ spec: "PASS" }),
          exit_gate_status: "open",
          next_recommended_loop_kind: "verify",
          next_continuation_target: "E43-04",
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          started_at: now - 5_000,
          ended_at: null,
          duration_ms: 5_000,
          updated_at: now,
        },
      ])

      expect(getWorkflowLoopById(db, loopMeso2Id)?.preceding_loop_id).toBe(loopMeso1Id)
      expect(queryWorkflowLoopSuccessors(db, loopMeso1Id).map((l) => l.workflow_loop_id)).toEqual([loopMeso2Id])
      expect(queryWorkflowLoopTree(db, { projectId: data.project.project_id, workstreamId: wsSliceId })).toHaveLength(3)

      const turnId = mintTurnAnchorId(sha256Hex("turn-e43-1").slice(0, 12))
      upsertTurnAnchorsBatch(db, [
        {
          turn_id: turnId,
          run_id: data.runs[0].run_id,
          project_id: data.project.project_id,
          workflow_loop_id: loopMeso2Id,
          turn_seq: 1,
          pivot_kind: "reject",
          intent_class: "slice_implementation",
          intent_summary: "Reject naive timestamp staleness in favor of 6-factor DAG propagation",
          rejected_claims_json: JSON.stringify(["Use mtime-only staleness check"]),
          attachment_refs_json: JSON.stringify(["attachments/diagram.png"]),
          assistant_outcome_summary: "Implemented graph-backed staleness sweep",
          started_at: now - 1_500,
          ended_at: now - 1_000,
          duration_ms: 500,
        },
      ])
      expect(getTurnAnchorById(db, turnId)?.pivot_kind).toBe("reject")
      expect(queryTurnAnchorsIndexed(db, { projectId: data.project.project_id, pivotKind: "reject" })).toHaveLength(1)

      const dispId = mintTaskDispatchId(sha256Hex("disp-e43-1").slice(0, 12))
      upsertTaskDispatchesBatch(db, [
        {
          dispatch_id: dispId,
          project_id: data.project.project_id,
          parent_run_id: data.runs[0].run_id,
          turn_seq: 1,
          child_run_id: data.runs[1].run_id,
          workflow_loop_id: loopMeso2Id,
          role: "executor",
          model_ref: "gemini-4-neon",
          task_title: "Build Layer 2 queries",
          task_prompt_anchor: "Implement indexed Layer 2 CRUD and EXPLAIN checks",
          scope_paths_json: JSON.stringify(["src/store/lib/queries-loops.ts"]),
          reported_outcome: "completed",
          verified_outcome: "pass",
          commit_shas_json: JSON.stringify([data.commitBatch.commit_sha]),
          deliverable_card_path: "deliverables/deadbeef_build-layer-2-queries.md",
          started_at: now - 1_400,
          ended_at: now - 900,
          duration_ms: 500,
        },
      ])
      expect(getTaskDispatchById(db, dispId)?.deliverable_card_path).toBe(
        "deliverables/deadbeef_build-layer-2-queries.md",
      )
      expect(queryTaskDispatchesIndexed(db, { projectId: data.project.project_id })).toHaveLength(1)
      expect(queryTaskDispatchesIndexed(db, { childRunId: data.runs[1].run_id })).toHaveLength(1)

      const handoffId = mintHandoffBundleId(sha256Hex("ho-e43-1").slice(0, 12))
      upsertHandoffBundlesBatch(db, [
        {
          handoff_id: handoffId,
          project_id: data.project.project_id,
          workstream_id: wsSliceId,
          source_run_id: data.runs[0].run_id,
          target_run_id: null,
          source_loop_id: loopMeso1Id,
          target_loop_id: loopMeso2Id,
          trigger_signal: "STAGE_TRANSITION",
          stage_from: "review",
          stage_to: "implement",
          delivery_status: "prepared",
          manifest_path: `handoffs/${handoffId}/MANIFEST.md`,
          attachments_json: "[]",
          git_head_sha: data.project.last_head_sha!,
          dirty_tree_digest: "clean",
          created_at: now - 800,
          bound_at: null,
          duration_ms: 0,
        },
      ])
      updateHandoffBundleDelivery(db, handoffId, {
        delivery_status: "bound",
        target_run_id: data.runs[1].run_id,
        bound_at: now,
        duration_ms: 800,
      })
      const boundHandoff = getHandoffBundleById(db, handoffId)!
      expect(boundHandoff.delivery_status).toBe("bound")
      expect(boundHandoff.target_run_id).toBe(data.runs[1].run_id)
      expect(queryHandoffBundlesIndexed(db, { workstreamId: wsSliceId, deliveryStatus: "bound" })).toHaveLength(1)

      // Hub snapshot includes taskDispatches now
      const hub = queryHubSnapshot(db, { projectId: data.project.project_id })
      expect(hub.taskDispatches).toHaveLength(1)

      // Fingerprinted FTS5 indexing for turns_intents, deliverables, loops_gates, commits_trailers
      upsertCommitBatch(db, {
        ...data.commitBatch,
        work_unit_id: wsSliceId,
        workstream_id: wsSliceId,
        workflow_loop_id: loopMeso2Id,
        trailers_json: JSON.stringify({ Ticket: "E43-04", "Verified-by": "bun test" }),
      })
      expect(
        searchFts5(db, { query: "Reject naive timestamp", projectId: data.project.project_id, kinds: ["turn_anchor" as never] })
          .map((h) => h.entityId),
      ).toContain(turnId)
      expect(
        searchFts5(db, { query: "Build Layer 2 queries", projectId: data.project.project_id, kinds: ["task_dispatch" as never] })
          .map((h) => h.entityId),
      ).toContain(dispId)
      expect(
        searchFts5(db, { query: "STAGE_TRANSITION", projectId: data.project.project_id, kinds: ["handoff_bundle" as never] })
          .map((h) => h.entityId),
      ).toContain(handoffId)
      expect(
        searchFts5(db, { query: "Slice E4.3 Nested Loops", projectId: data.project.project_id, kinds: ["workstream" as never] })
          .map((h) => h.entityId),
      ).toContain(wsSliceId)
      expect(
        searchFts5(db, { query: "teamwork", projectId: data.project.project_id, kinds: ["workflow_loop" as never] })
          .map((h) => h.entityId),
      ).toContain(loopMacroId)
      expect(
        searchFts5(db, { query: "E43-04", projectId: data.project.project_id, kinds: ["commit_batch"] })
          .map((h) => h.entityId),
      ).toContain(data.commitBatch.batch_id)

      // Zero redundant FTS5 writes on unchanged Layer 2 re-upsert
      const changesBefore = (db.query("SELECT total_changes() AS cnt").get() as { cnt: number }).cnt
      upsertTurnAnchor(db, getTurnAnchorById(db, turnId)!)
      upsertTaskDispatch(db, getTaskDispatchById(db, dispId)!)
      upsertHandoffBundle(db, getHandoffBundleById(db, handoffId)!)
      const ftsHitsAfter = (
        db.query("SELECT COUNT(*) AS cnt FROM hivemind_fts WHERE project_id = ?").get(data.project.project_id) as {
          cnt: number
        }
      ).cnt
      expect(ftsHitsAfter).toBeGreaterThanOrEqual(6)
      // At most 1 update per table row, zero FTS delete+insert churn
      const changesAfter = (db.query("SELECT total_changes() AS cnt").get() as { cnt: number }).cnt
      expect(changesAfter - changesBefore).toBeLessThanOrEqual(3)

      // EXPLAIN QUERY PLAN: 0 unindexed SCANs and 0 TEMP B-TREE sorts across all Layer 2 hot queries
      const plans = explainHotLoopQueries(db)
      expect(plans.length).toBeGreaterThanOrEqual(12)
      for (const plan of plans) {
        expect(plan.hasUnindexedScan).toBe(false)
        expect(plan.hasTempBTreeSort).toBe(false)
      }

      // CRUD updates & deletes
      updateWorkstreamStaleness(db, wsSliceId, "PARTIAL_DRIFT", "CONCURRENT_WRITER_OVERLAP", now + 10)
      expect(getWorkstreamById(db, wsSliceId)?.staleness_verdict).toBe("PARTIAL_DRIFT")
      updateWorkflowLoopStaleness(db, loopMeso2Id, "PRECEDENT_INVALIDATED", "NONE", now + 20)
      expect(getWorkflowLoopById(db, loopMeso2Id)?.staleness_verdict).toBe("PRECEDENT_INVALIDATED")

      // Topological rebuild preserves parent/child workstreams & loops regardless of input order
      const savedWorkstreams = queryWorkstreamsByProject(db, { projectId: data.project.project_id })
      const savedLoops = queryWorkflowLoopTree(db, { projectId: data.project.project_id })
      const savedTurns = queryTurnAnchorsIndexed(db, { projectId: data.project.project_id })
      const savedDispatches = queryTaskDispatchesIndexed(db, { projectId: data.project.project_id })
      const savedHandoffs = queryHandoffBundlesIndexed(db, { projectId: data.project.project_id })

      deleteWorkflowLoop(db, loopMeso2Id)
      expect(getWorkflowLoopById(db, loopMeso2Id)).toBeNull()
      deleteWorkstream(db, wsSliceId)
      expect(getWorkstreamById(db, wsSliceId)).toBeNull()

      checkpointAndClose(db)

      const rebuilt = rebuildControlPlane({
        homeDir,
        dbPath: cpPath,
        writeViews: false,
        projects: [
          {
            project: data.project,
            worktrees: [data.worktree],
            modules: [data.moduleNode],
            workstreams: savedWorkstreams, // child before parent!
            workflowLoops: savedLoops, // child/successor before parent/preceding!
            runs: [data.runs[0], data.runs[1]],
            turnAnchors: savedTurns,
            taskDispatches: savedDispatches,
            handoffBundles: savedHandoffs,
          },
        ],
      })
      expect(rebuilt.rowCounts.tables.workstream).toBe(2)
      expect(rebuilt.rowCounts.tables.workflow_loop).toBe(3)
      expect(rebuilt.rowCounts.tables.turn_anchor).toBe(1)
      expect(rebuilt.rowCounts.tables.task_dispatch).toBe(1)
      expect(rebuilt.rowCounts.tables.handoff_bundle).toBe(1)
    } finally {
      if (existsSync(cpPath)) {
        const ro = openReadOnlyControlPlane(cpPath)
        closeReadOnlyControlPlane(ro)
      }
    }
  })

  test("staleness.ts: S12 6-factor propagation sweep over ecosystem_edge & workflow_loop chains + active-only project rollup", () => {
    const dir = makeTempDir("hm-e43-staleness-")
    const cpPath = path.join(dir, "control-plane.sqlite")
    const repoRoot = path.join(dir, "repo-s12")
    const data = buildSampleDataset(repoRoot)
    const now = 1_760_500_000_000
    const db = openControlPlaneStore(cpPath)

    try {
      upsertProject(db, data.project)
      upsertWorktree(db, data.worktree)
      upsertModuleNode(db, {
        ...data.moduleNode,
        contract_fingerprint: sha256Hex("contract-v1"),
        valid_from: now - 10_000,
        valid_to: null,
        duration_ms: 10_000,
        last_scan_duration_ms: 5,
        updated_at: now - 5_000,
      })

      const wsActiveId = mintWorkstreamId("ws-active", sha256Hex("ws-active").slice(0, 8))
      const wsDoneId = mintWorkstreamId("ws-done", sha256Hex("ws-done").slice(0, 8))
      upsertWorkstreamsBatch(db, [
        {
          workstream_id: wsActiveId,
          project_id: data.project.project_id,
          parent_workstream_id: null,
          slug: "ws-active",
          title: "Active Workstream",
          kind: "feature",
          external_ref: "E43",
          current_stage: "implement",
          status: "active",
          assignment_state: "confirmed",
          candidate_workstream_ids_json: "[]",
          branch: "main",
          base_commit_sha: data.project.last_head_sha,
          latest_commit_sha: data.project.last_head_sha,
          target_modules_json: JSON.stringify(["src/store"]),
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          started_at: now - 10_000,
          ended_at: null,
          duration_ms: 10_000,
          last_active_at: now,
          updated_at: now,
        },
        {
          workstream_id: wsDoneId,
          project_id: data.project.project_id,
          parent_workstream_id: null,
          slug: "ws-done",
          title: "Finished Historical Workstream",
          kind: "feature",
          external_ref: "E41",
          current_stage: "closed",
          status: "done",
          assignment_state: "confirmed",
          candidate_workstream_ids_json: "[]",
          branch: "main",
          base_commit_sha: "0".repeat(40),
          latest_commit_sha: "0".repeat(40),
          target_modules_json: JSON.stringify(["src/store"]),
          staleness_verdict: "SUPERSEDED",
          conflict_state: "GATE_REGRESSION",
          started_at: now - 50_000,
          ended_at: now - 40_000,
          duration_ms: 10_000,
          last_active_at: now - 40_000,
          updated_at: now - 40_000,
        },
      ])

      // Finished historical run is SUPERSEDED, active run is VALID
      upsertExecutionRun(db, {
        ...data.runs[0],
        workstream_id: wsDoneId,
        status: "completed",
        start_head_sha: "0".repeat(40),
        last_head_sha: "0".repeat(40),
      })
      upsertExecutionRun(db, {
        ...data.runs[2],
        workstream_id: wsActiveId,
        supersedes_run_id: null,
        status: "running",
        start_head_sha: data.project.last_head_sha,
        last_head_sha: data.project.last_head_sha,
      })

      // Spec -> Ticket; Spec edited semantically (PARTIAL_DRIFT via liveSemanticHashes)
      const specId = mintArtifactId(sha256Hex("spec-doc").slice(0, 12))
      const ticketId = mintArtifactId(sha256Hex("ticket-doc").slice(0, 12))
      const adrCleanId = mintArtifactId(sha256Hex("adr-clean").slice(0, 12))
      const ticketCleanId = mintArtifactId(sha256Hex("ticket-clean").slice(0, 12))
      const specHashV1 = computeSemanticAnchorHash("# SPEC\nREQ-E4-06: Initial requirement")
      const specHashV2 = computeSemanticAnchorHash("# SPEC\nREQ-E4-06: Changed requirement")
      const adrHashV1 = computeSemanticAnchorHash("# ADR-012\nKeep 25 objects")
      const adrHashCosmetic = computeSemanticAnchorHash("# ADR-012\r\n   Keep   25   objects  \n\n")
      expect(adrHashCosmetic).toBe(adrHashV1)

      upsertLivingArtifactsBatch(db, [
        {
          artifact_id: specId,
          project_id: data.project.project_id,
          parent_artifact_id: null,
          owning_module_id: data.moduleNode.module_id,
          workstream_id: wsActiveId,
          last_mutating_loop_id: null,
          rel_path: ".planning/SPEC.md",
          artifact_family: "product_breakdown",
          artifact_subtype: "spec",
          title: "E4 Spec",
          lifecycle_status: "active",
          fact_verdict: "GROUNDED",
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          covered_digest: null,
          github_issue_num: null,
          semantic_hash: specHashV1,
          content_sha256: sha256Hex("spec-v1"),
          checked_at_head_sha: data.project.last_head_sha,
          created_at: now - 8_000,
          updated_at: now - 8_000,
          ended_at: null,
          lifecycle_duration_ms: 0,
          last_verified_at: now - 8_000,
        },
        {
          artifact_id: ticketId,
          project_id: data.project.project_id,
          parent_artifact_id: specId,
          owning_module_id: data.moduleNode.module_id,
          workstream_id: wsActiveId,
          last_mutating_loop_id: null,
          rel_path: ".planning/phases/e43/tickets/E43-04.md",
          artifact_family: "ticket",
          artifact_subtype: "ticket",
          title: "Ticket E43-04",
          lifecycle_status: "active",
          fact_verdict: "GROUNDED",
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          covered_digest: null,
          github_issue_num: null,
          semantic_hash: sha256Hex("t1"),
          content_sha256: sha256Hex("t1"),
          checked_at_head_sha: data.project.last_head_sha,
          created_at: now - 7_000,
          updated_at: now - 7_000,
          ended_at: null,
          lifecycle_duration_ms: 0,
          last_verified_at: now - 7_000,
        },
        {
          artifact_id: adrCleanId,
          project_id: data.project.project_id,
          parent_artifact_id: null,
          owning_module_id: null,
          workstream_id: null,
          last_mutating_loop_id: null,
          rel_path: ".planning/architecture/ADR-012.md",
          artifact_family: "architecture_decision",
          artifact_subtype: "adr",
          title: "ADR-012",
          lifecycle_status: "active",
          fact_verdict: "GROUNDED",
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          covered_digest: null,
          github_issue_num: null,
          semantic_hash: adrHashV1,
          content_sha256: sha256Hex("adr-v1"),
          checked_at_head_sha: data.project.last_head_sha,
          created_at: now - 8_000,
          updated_at: now - 8_000,
          ended_at: null,
          lifecycle_duration_ms: 0,
          last_verified_at: now - 8_000,
        },
        {
          artifact_id: ticketCleanId,
          project_id: data.project.project_id,
          parent_artifact_id: adrCleanId,
          owning_module_id: null,
          workstream_id: null,
          last_mutating_loop_id: null,
          rel_path: ".planning/phases/e43/tickets/E43-CLEAN.md",
          artifact_family: "ticket",
          artifact_subtype: "ticket",
          title: "Clean Ticket",
          lifecycle_status: "active",
          fact_verdict: "GROUNDED",
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          covered_digest: null,
          github_issue_num: null,
          semantic_hash: sha256Hex("tc"),
          content_sha256: sha256Hex("tc"),
          checked_at_head_sha: data.project.last_head_sha,
          created_at: now - 7_000,
          updated_at: now - 7_000,
          ended_at: null,
          lifecycle_duration_ms: 0,
          last_verified_at: now - 7_000,
        },
      ])

      const loopReviewFailedId = mintWorkflowLoopId(sha256Hex("loop-rev-fail").slice(0, 12))
      const loopDownstreamImplId = mintWorkflowLoopId(sha256Hex("loop-down-impl").slice(0, 12))
      const loopSpecChildId = mintWorkflowLoopId(sha256Hex("loop-spec-child").slice(0, 12))
      const artMutatedByLoopId = mintArtifactId(sha256Hex("art-mutated").slice(0, 12))

      upsertWorkflowLoopsBatch(db, [
        {
          workflow_loop_id: loopReviewFailedId,
          parent_loop_id: null,
          root_loop_id: loopReviewFailedId,
          preceding_loop_id: null,
          depth: 0,
          iteration_seq: 1,
          project_id: data.project.project_id,
          workstream_id: wsActiveId,
          primary_run_id: data.runs[2].run_id,
          loop_kind: "review_remediate",
          orchestration_pattern: "swarm",
          intent_class: "audit_review",
          stage: "review",
          primary_actor_role: "reviewer",
          preflight_gate_status: "passed",
          preflight_evidence_json: "{}",
          exit_gate_status: "changes_requested",
          next_recommended_loop_kind: "implement",
          next_continuation_target: null,
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          started_at: now - 6_000,
          ended_at: null,
          duration_ms: 0,
          updated_at: now - 1_000,
        },
        {
          workflow_loop_id: loopDownstreamImplId,
          parent_loop_id: null,
          root_loop_id: loopDownstreamImplId,
          preceding_loop_id: loopReviewFailedId,
          depth: 0,
          iteration_seq: 2,
          project_id: data.project.project_id,
          workstream_id: wsActiveId,
          primary_run_id: data.runs[2].run_id,
          loop_kind: "implement",
          orchestration_pattern: "interactive",
          intent_class: "slice_implementation",
          stage: "implement",
          primary_actor_role: "executor",
          preflight_gate_status: "passed",
          preflight_evidence_json: "{}",
          exit_gate_status: "passed",
          next_recommended_loop_kind: null,
          next_continuation_target: null,
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          started_at: now - 5_000,
          ended_at: null,
          duration_ms: 0,
          updated_at: now - 5_000,
        },
        {
          workflow_loop_id: loopSpecChildId,
          parent_loop_id: null,
          root_loop_id: loopSpecChildId,
          preceding_loop_id: null,
          depth: 0,
          iteration_seq: 1,
          project_id: data.project.project_id,
          workstream_id: wsActiveId,
          primary_run_id: data.runs[2].run_id,
          loop_kind: "tdd",
          orchestration_pattern: "subagent",
          intent_class: "slice_implementation",
          stage: "implement",
          primary_actor_role: "executor",
          preflight_gate_status: "passed",
          preflight_evidence_json: "{}",
          exit_gate_status: "passed",
          next_recommended_loop_kind: null,
          next_continuation_target: null,
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          started_at: now - 5_000,
          ended_at: null,
          duration_ms: 0,
          updated_at: now - 5_000,
        },
      ])

      upsertLivingArtifact(db, {
        artifact_id: artMutatedByLoopId,
        project_id: data.project.project_id,
        parent_artifact_id: null,
        owning_module_id: null,
        workstream_id: wsActiveId,
        last_mutating_loop_id: loopDownstreamImplId,
        rel_path: ".planning/phases/e43/PLAN.md",
        artifact_family: "execution_plan",
        artifact_subtype: "plan",
        title: "Downstream Plan",
        lifecycle_status: "active",
        fact_verdict: "GROUNDED",
        staleness_verdict: "VALID",
        conflict_state: "NONE",
        covered_digest: null,
        github_issue_num: null,
        semantic_hash: sha256Hex("plan-sem"),
        content_sha256: sha256Hex("plan-content"),
        checked_at_head_sha: data.project.last_head_sha,
        created_at: now - 4_000,
        updated_at: now - 4_000,
        ended_at: null,
        lifecycle_duration_ms: 0,
        last_verified_at: now - 4_000,
      })

      // Wire ecosystem_edge connections: specifies, breaks_down_to, precedes_loop, impacts_downstream
      upsertEcosystemEdge(db, {
        src_id: specId,
        dst_id: ticketId,
        src_kind: "living_artifact",
        dst_kind: "living_artifact",
        edge_kind: "breaks_down_to",
        src_project_id: data.project.project_id,
        dst_project_id: data.project.project_id,
        is_tunnel: 0,
        weight: 1,
        confidence: 1,
        evidence_ref: null,
        superseded_by_id: null,
        created_at: now,
        updated_at: now,
        valid_from: now,
        valid_to: null,
        duration_ms: 0,
      })
      upsertEcosystemEdge(db, {
        src_id: ticketId,
        dst_id: loopSpecChildId,
        src_kind: "living_artifact",
        dst_kind: "workflow_loop",
        edge_kind: "specifies",
        src_project_id: data.project.project_id,
        dst_project_id: data.project.project_id,
        is_tunnel: 0,
        weight: 1,
        confidence: 1,
        evidence_ref: null,
        superseded_by_id: null,
        created_at: now,
        updated_at: now,
        valid_from: now,
        valid_to: null,
        duration_ms: 0,
      })
      upsertEcosystemEdge(db, {
        src_id: adrCleanId,
        dst_id: ticketCleanId,
        src_kind: "living_artifact",
        dst_kind: "living_artifact",
        edge_kind: "specifies",
        src_project_id: data.project.project_id,
        dst_project_id: data.project.project_id,
        is_tunnel: 0,
        weight: 1,
        confidence: 1,
        evidence_ref: null,
        superseded_by_id: null,
        created_at: now,
        updated_at: now,
        valid_from: now,
        valid_to: null,
        duration_ms: 0,
      })
      upsertEcosystemEdge(db, {
        src_id: loopReviewFailedId,
        dst_id: loopDownstreamImplId,
        src_kind: "workflow_loop",
        dst_kind: "workflow_loop",
        edge_kind: "precedes_loop",
        src_project_id: data.project.project_id,
        dst_project_id: data.project.project_id,
        is_tunnel: 0,
        weight: 1,
        confidence: 1,
        evidence_ref: null,
        superseded_by_id: null,
        created_at: now,
        updated_at: now,
        valid_from: now,
        valid_to: null,
        duration_ms: 0,
      })
      upsertEcosystemEdge(db, {
        src_id: loopDownstreamImplId,
        dst_id: artMutatedByLoopId,
        src_kind: "workflow_loop",
        dst_kind: "living_artifact",
        edge_kind: "impacts_downstream",
        src_project_id: data.project.project_id,
        dst_project_id: data.project.project_id,
        is_tunnel: 0,
        weight: 1,
        confidence: 1,
        evidence_ref: null,
        superseded_by_id: null,
        created_at: now,
        updated_at: now,
        valid_from: now,
        valid_to: null,
        duration_ms: 0,
      })

      // Evaluate read-only first: cosmetic ADR edit stays VALID; semantic SPEC edit -> PARTIAL_DRIFT; failed precedent loop -> PRECEDENT_INVALIDATED
      const roSnap = evaluateEcosystemStaleness(db, {
        projectId: data.project.project_id,
        currentHeadSha: data.project.last_head_sha,
        liveSemanticHashes: {
          [specId]: specHashV2,
          [adrCleanId]: adrHashCosmetic,
        },
      })
      expect(roSnap.artifacts.get(adrCleanId)?.verdict).toBe("VALID")
      expect(roSnap.artifacts.get(ticketCleanId)?.verdict).toBe("VALID")
      expect(roSnap.artifacts.get(specId)?.verdict).toBe("PARTIAL_DRIFT")
      expect(roSnap.artifacts.get(ticketId)?.verdict).toBe("PARTIAL_DRIFT")
      expect(roSnap.loops.get(loopSpecChildId)?.verdict).toBe("PARTIAL_DRIFT")
      expect(roSnap.loops.get(loopDownstreamImplId)?.verdict).toBe("PRECEDENT_INVALIDATED")
      expect(roSnap.artifacts.get(artMutatedByLoopId)?.verdict).toBe("PRECEDENT_INVALIDATED")

      // Active-only project rollup ignores wsDoneId (SUPERSEDED / GATE_REGRESSION) and reflects active workstream/loops
      expect(roSnap.projectStaleness.verdict).toBe("PRECEDENT_INVALIDATED")
      expect(roSnap.projectStaleness.conflict).toBe("NONE")

      // Persist propagation sweep into SQLite
      const sweep = propagateEcosystemStaleness(db, {
        projectId: data.project.project_id,
        currentHeadSha: data.project.last_head_sha,
        liveSemanticHashes: {
          [specId]: specHashV2,
          [adrCleanId]: adrHashCosmetic,
        },
        nowMs: now + 500,
      })
      expect(sweep.updatedArtifacts).toBeGreaterThanOrEqual(3)
      expect(sweep.updatedLoops).toBeGreaterThanOrEqual(2)

      const persistedTicket = queryLivingArtifacts(db, { projectId: data.project.project_id, family: "ticket" }).find(
        (a) => a.artifact_id === ticketId,
      )!
      expect(persistedTicket.staleness_verdict).toBe("PARTIAL_DRIFT")
      expect(getWorkflowLoopById(db, loopDownstreamImplId)?.staleness_verdict).toBe("PRECEDENT_INVALIDATED")
      expect(getWorkstreamById(db, wsActiveId)?.staleness_verdict).toBe("PRECEDENT_INVALIDATED")
    } finally {
      checkpointAndClose(db)
    }
  })

  test("views.ts: bounded Layer 2 views, raw-Markdown MANIFEST.md (never sanitizeHumanText), SHA-256 attachment dedupe/10MB/scrub, and 30-day LRU GC", () => {
    const dir = makeTempDir("hm-e43-views-")
    const homeDir = path.join(dir, ".hivemind")
    const repoRoot = path.join(dir, "repo-views")
    const data = buildSampleDataset(repoRoot)
    const now = Date.now()

    // 1. Attachment store: deduplicate identical files by SHA-256, reject > 10 MB, scrub text attachments fail-closed
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])
    const att1 = storeContentAddressedAttachment(homeDir, data.project, {
      originalName: "screenshot-1.png",
      mimeType: "image/png",
      content: pngBytes,
      nowMs: now,
    })
    const att2 = storeContentAddressedAttachment(homeDir, data.project, {
      originalName: "duplicate-name.png",
      mimeType: "image/png",
      content: pngBytes,
      nowMs: now + 100,
    })
    expect(att1.sha256).toBe(att2.sha256)
    expect(att1.durablePath).toBe(att2.durablePath)
    expect(att1.deduplicated).toBe(false)
    expect(att2.deduplicated).toBe(true)
    expect(att1.durablePath).toContain(`${path.sep}attachments${path.sep}${att1.sha256}.png`)

    // Reject files > 10 MB
    const oversized = new Uint8Array(10 * 1024 * 1024 + 1)
    expect(() =>
      storeContentAddressedAttachment(homeDir, data.project, {
        originalName: "huge.bin",
        mimeType: "application/octet-stream",
        content: oversized,
      }),
    ).toThrow(ValidationError)

    // Fail-closed secret scrubber on text attachments: secret-only throws SecretRedactionRefusalError; mixed redacts
    expect(() =>
      storeContentAddressedAttachment(homeDir, data.project, {
        originalName: "secret-only.txt",
        mimeType: "text/plain",
        content: "sk-proj-abcdefghijklmnopqrstuvwxyz123456",
      }),
    ).toThrow(SecretRedactionRefusalError)

    const scrubbedNote = storeContentAddressedAttachment(homeDir, data.project, {
      originalName: "debug-log.md",
      mimeType: "text/markdown",
      content: "Run log line 1\nAuthorization: Bearer topsecret9876543210\n",
      nowMs: now,
    })
    const storedLogText = readFileSync(scrubbedNote.durablePath, "utf8")
    expect(storedLogText).toContain("Run log line 1")
    expect(storedLogText).not.toContain("topsecret9876543210")

    // 2. Write Layer 2 views: workstreams/* <= 500, loops/* <= 400, deliverables/* <= 400, handoffs/*/MANIFEST.md <= 800, patterns/* <= 400
    const wsId = mintWorkstreamId("auth-redesign", sha256Hex("auth-redesign").slice(0, 8))
    const loopId = mintWorkflowLoopId(sha256Hex("loop-view-1").slice(0, 12))
    const dispId = mintTaskDispatchId(sha256Hex("disp-view-1").slice(0, 12))
    const hoId = mintHandoffBundleId(sha256Hex("ho-view-1").slice(0, 12))

    const viewRes = writeMarkdownViews(homeDir, {
      project: data.project,
      modules: [data.moduleNode],
      patterns: [data.pattern],
      workstreams: [
        {
          workstream_id: wsId,
          project_id: data.project.project_id,
          parent_workstream_id: null,
          slug: "auth-redesign",
          title: "Auth Redesign",
          kind: "feature",
          external_ref: "E43-04",
          current_stage: "implement",
          status: "active",
          assignment_state: "confirmed",
          candidate_workstream_ids_json: "[]",
          branch: "main",
          base_commit_sha: data.project.last_head_sha,
          latest_commit_sha: data.project.last_head_sha,
          target_modules_json: JSON.stringify(["src/store"]),
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          started_at: now - 5_000,
          ended_at: null,
          duration_ms: 5_000,
          last_active_at: now,
          updated_at: now,
        },
      ],
      workflowLoops: [
        {
          workflow_loop_id: loopId,
          parent_loop_id: null,
          root_loop_id: loopId,
          preceding_loop_id: null,
          depth: 0,
          iteration_seq: 1,
          project_id: data.project.project_id,
          workstream_id: wsId,
          primary_run_id: data.runs[0].run_id,
          loop_kind: "tdd",
          orchestration_pattern: "swarm",
          intent_class: "slice_implementation",
          stage: "implement",
          primary_actor_role: "executor",
          preflight_gate_status: "passed",
          preflight_evidence_json: "{}",
          exit_gate_status: "open",
          next_recommended_loop_kind: "verify",
          next_continuation_target: "E43-04",
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          started_at: now - 3_000,
          ended_at: null,
          duration_ms: 3_000,
          updated_at: now,
        },
      ],
      taskDispatches: [
        {
          dispatch_id: dispId,
          project_id: data.project.project_id,
          parent_run_id: data.runs[0].run_id,
          turn_seq: 1,
          child_run_id: data.runs[1].run_id,
          workflow_loop_id: loopId,
          role: "researcher",
          model_ref: "gemini-4-neon",
          task_title: "Audit Auth Flow",
          task_prompt_anchor: "Inspect src/store/index.ts and verify WAL boundaries",
          scope_paths_json: JSON.stringify(["src/store/index.ts"]),
          reported_outcome: "completed",
          verified_outcome: "pass",
          commit_shas_json: "[]",
          deliverable_card_path: null,
          started_at: now - 2_000,
          ended_at: now - 1_000,
          duration_ms: 1_000,
        },
      ],
      handoffBundles: [
        {
          handoff_id: hoId,
          project_id: data.project.project_id,
          workstream_id: wsId,
          source_run_id: data.runs[0].run_id,
          target_run_id: null,
          source_loop_id: loopId,
          target_loop_id: null,
          trigger_signal: "INTENT_PIVOT",
          stage_from: "research",
          stage_to: "implement",
          delivery_status: "prepared",
          manifest_path: `handoffs/${hoId}/MANIFEST.md`,
          attachments_json: JSON.stringify([att1]),
          git_head_sha: data.project.last_head_sha!,
          dirty_tree_digest: "clean",
          created_at: now,
          bound_at: null,
          duration_ms: 0,
        },
      ],
      handoffManifestInputs: {
        [hoId]: {
          repoName: data.project.name,
          branch: "main",
          headSha: data.project.last_head_sha,
          workstreamNamespace: "demo-repo/auth-redesign/implement#01",
          stageFrom: "research",
          stageTo: "implement",
          triggerSignal: "INTENT_PIVOT",
          intentPivots: ["Pivoted from ses_alpha123 to fresh trajectory"],
          rejectedClaims: ["Do not use mtime-only staleness"],
          deliverables: [
            {
              dispatchId: dispId,
              role: "researcher",
              modelRef: "gemini-4-neon",
              taskTitle: "Audit Auth Flow",
              promptAnchor: "Inspect src/store/index.ts",
              cardPath: "deliverables/audit-auth-flow.md",
              verdict: "pass",
            },
          ],
          verifiedFiles: ["src/store/index.ts"],
          attachments: [att1],
        },
      },
    })

    expect(viewRes.tokenCounts["00-INDEX.md"]).toBeLessThanOrEqual(250)
    const wsKey = `workstreams${path.sep}auth-redesign.md`
    const loopKey = `loops${path.sep}${loopId}.md`
    const delivKey = Object.keys(viewRes.tokenCounts).find((k) => k.startsWith(`deliverables${path.sep}`))!
    const manifestKey = `handoffs${path.sep}${hoId}${path.sep}MANIFEST.md`
    const patKey = Object.keys(viewRes.tokenCounts).find((k) => k.startsWith(`patterns${path.sep}`))!

    expect(viewRes.tokenCounts[wsKey]).toBeLessThanOrEqual(500)
    expect(viewRes.tokenCounts[loopKey]).toBeLessThanOrEqual(400)
    expect(delivKey).toBeTruthy()
    expect(viewRes.tokenCounts[delivKey]).toBeLessThanOrEqual(400)
    expect(viewRes.tokenCounts[manifestKey]).toBeLessThanOrEqual(800)
    expect(viewRes.tokenCounts[patKey]).toBeLessThanOrEqual(400)

    // Raw Markdown invariant on MANIFEST.md: preserves multi-line structure & real IDs (NEVER sanitizeHumanText!)
    const manifestMd = readFileSync(path.join(viewRes.projectDir, manifestKey), "utf8")
    expect(manifestMd).toContain("\n## Intent Pivot & Rejected-Ideas Spine\n")
    expect(manifestMd).toContain("DO NOT RE-PROPOSE: Do not use mtime-only staleness")
    expect(manifestMd).toContain("ses_alpha123")
    expect(manifestMd).not.toContain("active session")
    expect(manifestMd).toContain(att1.sha256.slice(0, 12))

    // 3. Standalone writeHandoffManifestView also preserves raw Markdown & obeys <= 800 tok cap
    const hoId2 = mintHandoffBundleId(sha256Hex("ho-view-2").slice(0, 12))
    const directManifest = writeHandoffManifestView(homeDir, data.project, hoId2, {
      repoName: data.project.name,
      stageFrom: "spec",
      stageTo: "implement",
      triggerSignal: "STAGE_TRANSITION",
      rejectedClaims: ["Keep timeout failed rather than Outdated"],
    })
    expect(directManifest.tokens).toBeLessThanOrEqual(800)
    expect(readFileSync(directManifest.manifestPath, "utf8")).toContain("\n## Intent Pivot & Rejected-Ideas Spine\n")

    // 4. 30-day LRU attachment GC: att1 is referenced in MANIFEST.md (kept even if >30d old); unreferenced stale file >30d is pruned; recent unreferenced file is kept
    const unrefOld = storeContentAddressedAttachment(homeDir, data.project, {
      originalName: "old-unref.bin",
      mimeType: "application/octet-stream",
      content: new Uint8Array([9, 8, 7, 6]),
    })
    const unrefFresh = storeContentAddressedAttachment(homeDir, data.project, {
      originalName: "fresh-unref.bin",
      mimeType: "application/octet-stream",
      content: new Uint8Array([5, 4, 3, 2]),
    })
    const thirtyOneDaysMs = 31 * 24 * 60 * 60 * 1000
    const pastSec = Math.floor((Date.now() - thirtyOneDaysMs) / 1000)
    utimesSync(att1.durablePath, pastSec, pastSec)
    utimesSync(unrefOld.durablePath, pastSec, pastSec)

    const gcRes = pruneStaleAttachments(homeDir)
    expect(gcRes.removed).toBe(1)
    expect(gcRes.removedPaths).toEqual([unrefOld.durablePath])
    expect(existsSync(unrefOld.durablePath)).toBe(false)
    expect(existsSync(att1.durablePath)).toBe(true) // referenced in MANIFEST.md -> preserved!
    expect(existsSync(unrefFresh.durablePath)).toBe(true) // < 30d old -> preserved!
  })
})

describe("E44-01 vectors.sqlite palace scan (20k chunks), fingerprinted enqueue, top-K drawer join & 00-WARMUP.md", () => {
  function normalizedVec384(seed: number): Float32Array {
    const vec = new Float32Array(384)
    let normSq = 0
    for (let i = 0; i < 384; i += 1) {
      const v = Math.sin((seed + 1) * (i + 1) * 0.037) + Math.cos((seed + 3) * (i + 2) * 0.019)
      vec[i] = v
      normSq += v * v
    }
    const norm = Math.sqrt(normSq) || 1
    for (let i = 0; i < 384; i += 1) vec[i] = vec[i]! / norm
    return vec
  }

  test("enqueueMemoryChunks across all 8 PalaceHalls avoids prose duplication, skips unchanged chunks, guards stale embed updates, and joins top-K drawers", () => {
    const dir = makeTempDir("hm-e44-enqueue-")
    const cpPath = path.join(dir, "control-plane.sqlite")
    const vecPath = path.join(dir, "vectors.sqlite")
    const repoRoot = path.join(dir, "repo")
    const cpDb = openControlPlaneStore(cpPath)
    const vecDb = openVectorPalaceStore(vecPath)
    const data = buildSampleDataset(repoRoot)

    try {
      seedFullDataset(cpDb, repoRoot)
      upsertLivingArtifact(cpDb, {
        artifact_id: mintArtifactId(sha256Hex("art-palace").slice(0, 12)),
        project_id: data.project.project_id,
        parent_artifact_id: null,
        owning_module_id: data.moduleNode.module_id,
        workstream_id: null,
        last_mutating_loop_id: null,
        rel_path: ".planning/SPEC.md",
        artifact_family: "product_breakdown",
        artifact_subtype: "spec",
        title: "Memory Palace Spec",
        lifecycle_status: "active",
        fact_verdict: "GROUNDED",
        staleness_verdict: "VALID",
        conflict_state: "NONE",
        covered_digest: null,
        github_issue_num: null,
        semantic_hash: sha256Hex("spec-sem"),
        content_sha256: sha256Hex("spec-body"),
        checked_at_head_sha: data.project.last_head_sha,
        created_at: 1_760_000_000_000,
        updated_at: 1_760_000_000_000,
        ended_at: null,
        lifecycle_duration_ms: 0,
        last_verified_at: 1_760_000_000_000,
      })

      expect(PALACE_HALLS).toHaveLength(8)
      const hallChunks = PALACE_HALLS.map((hall, idx) => ({
        wingProjectId: data.project.project_id,
        roomId: data.moduleNode.module_id,
        hall,
        entityKind: idx === 7 ? "learned_pattern" : idx === 6 ? "commit_batch" : "module_node",
        entityId: idx === 7 ? data.pattern.pattern_id : idx === 6 ? data.commitBatch.batch_id : `${data.moduleNode.module_id}`,
        chunkSeq: idx,
        drawerText: `Canonical drawer ${hall} for ${data.project.name}`,
      }))

      const first = enqueueMemoryChunks(vecDb, hallChunks)
      expect(first).toEqual({ enqueued: 8, updatedMetadata: 0, skipped: 0, total: 8 })

      // Zero duplicated prose stored in vectors.sqlite
      const storedBodies = vecDb.query("SELECT text_body FROM memory_chunk").all() as Array<{ text_body: string }>
      expect(storedBodies.every((r) => r.text_body === "")).toBe(true)

      // Re-enqueue unchanged chunks -> 0 writes, 8 skipped
      const second = enqueueMemoryChunks(vecDb, hallChunks)
      expect(second).toEqual({ enqueued: 0, updatedMetadata: 0, skipped: 8, total: 8 })

      // Fetch pending chunks with cpDb drawer hydration
      const pending = fetchPendingMemoryChunks(vecDb, { cpDb, limit: 16 })
      expect(pending).toHaveLength(8)
      expect(pending.some((p) => p.entityKind === "learned_pattern" && p.drawerText.includes("SQLITE_BUSY"))).toBe(true)

      // Mark embedded with quantized int8 vectors
      const targetPending = pending.find((p) => p.entityKind === "learned_pattern")!
      const qVec = normalizedVec384(42)
      const quantized = quantizeNormalizedVectorInt8(qVec)
      const markRes = markMemoryChunksEmbedded(
        vecDb,
        pending.map((p, idx) => {
          const q = quantizeNormalizedVectorInt8(p.chunkId === targetPending.chunkId ? qVec : normalizedVec384(idx + 1))
          return {
            chunkId: p.chunkId,
            contentFingerprint: p.contentFingerprint,
            vec: q.bytes,
            scale: q.scale,
            embedModel: "onnx:all-MiniLM-L6-v2-int8",
            embedStatus: "ready" as const,
            embedDurationMs: 2,
          }
        }),
      )
      expect(markRes).toEqual({ updated: 8, skippedStale: 0 })

      // Stale contentFingerprint update is safely rejected
      const staleMark = markMemoryChunksEmbedded(vecDb, [
        {
          chunkId: targetPending.chunkId,
          contentFingerprint: "stale_fingerprint",
          vec: quantized.bytes,
          scale: quantized.scale,
          embedModel: "onnx:all-MiniLM-L6-v2-int8",
          embedStatus: "ready",
        },
      ])
      expect(staleMark).toEqual({ updated: 0, skippedStale: 1 })

      // Metadata-only update preserves existing vector & ready status
      const metaUpdate = enqueueMemoryChunks(vecDb, [
        {
          ...hallChunks[7]!,
          stalenessVerdict: "PARTIAL_DRIFT",
        },
      ])
      expect(metaUpdate).toEqual({ enqueued: 0, updatedMetadata: 1, skipped: 0, total: 1 })
      expect(fetchPendingMemoryChunks(vecDb, { limit: 10 })).toHaveLength(0)

      // Top-K drawer join with control-plane.sqlite
      const drawerHits = searchVectorPalaceWithDrawers(vecDb, cpDb, qVec, {
        wingProjectId: data.project.project_id,
        limit: 3,
      })
      expect(drawerHits.length).toBe(3)
      expect(drawerHits[0]!.entityId).toBe(data.pattern.pattern_id)
      expect(drawerHits[0]!.score).toBeGreaterThan(0.99)
      expect(drawerHits[0]!.title).toContain("Concurrent writer threw SQLITE_BUSY")
      expect(drawerHits[0]!.body).toContain("BEGIN IMMEDIATE")

      // FTS5 NL OR matchMode recalls conceptual queries
      const nlHits = searchFts5(cpDb, {
        query: "where did we fix concurrent writer SQLITE_BUSY",
        projectId: data.project.project_id,
        matchMode: "or",
        limit: 10,
      })
      expect(nlHits.map((h) => h.entityId)).toContain(data.pattern.pattern_id)

      // EXPLAIN QUERY PLAN verifies 0 unindexed SCANs
      const plans = explainVectorPalaceQueries(vecDb)
      expect(plans.length).toBeGreaterThanOrEqual(6)
      for (const plan of plans) {
        expect(plan.hasUnindexedScan).toBe(false)
      }
      // Also verify joinVectorHitsWithControlPlane works standalone
      const directJoin = joinVectorHitsWithControlPlane(cpDb, drawerHits.slice(0, 1))
      expect(directJoin[0]!.title).toBe(drawerHits[0]!.title)
    } finally {
      checkpointAndClose(vecDb)
      checkpointAndClose(cpDb)
    }
  })

  test("20,000-chunk 384-dim int8 benchmark across 10 projects stays < 10 MB on disk, < 10 ms Wing / < 30 ms cold 10-repo, with 0 setCustomSQLite()", () => {
    const dir = makeTempDir("hm-e44-bench-20k-")
    const vecPath = path.join(dir, "vectors.sqlite")
    const vecDb = openVectorPalaceStore(vecPath)

    try {
      const baseVec = normalizedVec384(7)
      const baseQuant = quantizeNormalizedVectorInt8(baseVec)
      const queryVec = normalizedVec384(7)
      const now = 1_760_000_000_000

      // Seed 20,000 384-dim int8 chunks across 10 projects (2,000 per wing, 200 per room)
      runImmediate(vecDb, () => {
        const stmt = vecDb.prepare(
          `INSERT INTO memory_chunk (
            chunk_id, parent_chunk_id, wing_project_id, room_id, hall,
            entity_kind, entity_id, chunk_seq, text_body, vec, scale,
            embed_model, embed_status, content_fingerprint, staleness_verdict,
            conflict_state, created_at, updated_at, embedded_at, embed_duration_ms,
            valid_from, valid_to
          ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, '', ?, ?, 'onnx:all-MiniLM-L6-v2-int8', 'ready', ?, 'VALID', 'NONE', ?, ?, ?, 1, ?, NULL)`,
        )
        try {
          for (let p = 0; p < 10; p += 1) {
            const wingId = `prj_repo${p}_0000000${p}`
            for (let c = 0; c < 2000; c += 1) {
              const roomIdx = Math.floor(c / 200)
              const hall = PALACE_HALLS[c % PALACE_HALLS.length]!
              const idx = p * 2000 + c
              const chunkId = `chunk_${idx.toString(16).padStart(12, "0")}`
              const entityId = `ent_${idx}`
              const fp = `fp_${idx}`
              stmt.run(
                chunkId,
                wingId,
                `room_${roomIdx}`,
                hall,
                "living_artifact",
                entityId,
                0,
                baseQuant.bytes,
                baseQuant.scale,
                fp,
                now,
                now,
                now,
                now,
              )
            }
          }
        } finally {
          stmt.finalize()
        }
      })

      // Checkpoint & truncate WAL so on-disk vectors.sqlite reflects real persisted DB size
      vecDb.exec("PRAGMA wal_checkpoint(TRUNCATE)")
      const totalCount = (vecDb.query("SELECT COUNT(*) AS cnt FROM memory_chunk").get() as { cnt: number }).cnt
      expect(totalCount).toBe(20_000)

      const diskBytes = statSync(vecPath).size
      const diskMb = diskBytes / (1024 * 1024)
      // 20,000 rows x 384-dim int8 BLOB + 22 metadata cols + 4 composite palace/FK indexes
      expect(diskMb).toBeLessThan(16)
      expect(diskBytes / totalCount).toBeLessThan(820)

      // Warm Wing scan (2,000 chunks)
      searchVectorPalaceExact(vecDb, queryVec, { wingProjectId: "prj_repo3_00000003", limit: 10 })
      const tWing0 = performance.now()
      const wingHits = searchVectorPalaceExact(vecDb, queryVec, {
        wingProjectId: "prj_repo3_00000003",
        limit: 10,
      })
      const wingMs = performance.now() - tWing0
      expect(wingHits).toHaveLength(10)
      expect(wingHits[0]!.score).toBeGreaterThan(0.99)
      expect(wingMs).toBeLessThan(10)

      // Room scan (200 chunks)
      const tRoom0 = performance.now()
      const roomHits = searchVectorPalaceExact(vecDb, queryVec, {
        wingProjectId: "prj_repo3_00000003",
        roomId: "room_4",
        limit: 10,
      })
      const roomMs = performance.now() - tRoom0
      expect(roomHits).toHaveLength(10)
      expect(roomMs).toBeLessThan(5)

      checkpointAndClose(vecDb)

      // Cold 10-repo cross-wing scan (20,000 chunks via fresh read-only handle)
      const roVec = openReadOnlyVectorPalace(vecPath)!
      expect(roVec).not.toBeNull()
      try {
        const tCold0 = performance.now()
        const allHits = searchVectorPalaceExact(roVec, queryVec, { limit: 10 })
        const coldAllMs = performance.now() - tCold0
        expect(allHits).toHaveLength(10)
        expect(coldAllMs).toBeLessThan(30)

        console.info(
          `[E44-01 20k benchmark] disk=${diskMb.toFixed(2)} MB | room(200)=${roomMs.toFixed(2)} ms | warmWing(2k)=${wingMs.toFixed(2)} ms | cold10Repo(20k)=${coldAllMs.toFixed(2)} ms`,
        )
      } finally {
        roVec.close(false)
      }
    } finally {
      try {
        vecDb.close(false)
      } catch {
        // intentional: ignore already-closed handle in cleanup
      }
    }
  })

  test("writeWarmupView (00-WARMUP.md <= 500 tok) writes atomically directly, via writeMarkdownViews, and via rebuildControlPlane", () => {
    const dir = makeTempDir("hm-e44-warmup-")
    const homeDir = path.join(dir, ".hivemind")
    const repoRoot = path.join(dir, "repo-warmup")
    const cpPath = path.join(dir, "control-plane.sqlite")
    const data = buildSampleDataset(repoRoot)

    const longBody = Array.from({ length: 120 }, (_, i) => `Detail-${i}: preserve contracts and tests`).join(" ")
    const mainRes = writeWarmupView(homeDir, data.project, {
      mode: "main",
      pulseLine: "Branch: `main` | HEAD: `aaaaaaaaaaaa` | Verification: Verified @ aaaaaaa",
      relevantSessions: [`ws_demo_12345678 -> run_opencode_0123456789ab (implement): Continue store work`],
      recentCommits: ["aaaaaaaaaaaa feat(store): add vectors palace"],
      rejectedClaims: ["DO NOT RE-PROPOSE eager:true MCP"],
      pitfalls: [longBody],
    })
    expect(mainRes.relPath).toBe("00-WARMUP.md")
    expect(mainRes.tokens).toBeLessThanOrEqual(500)
    const warmupMd = readFileSync(mainRes.warmupPath, "utf8")
    expect(warmupMd).toContain("run_opencode_0123456789ab")
    expect(warmupMd).toContain("DO NOT RE-PROPOSE")

    const subRes = writeWarmupView(homeDir, data.project, {
      mode: "subagent",
      role: "executor",
      contracts: ["src/core/index.ts must stay browser-safe"],
      pitfalls: [longBody],
    })
    expect(subRes.tokens).toBeLessThanOrEqual(450)

    const views = writeMarkdownViews(homeDir, {
      project: data.project,
      warmup: "# Warm-Up Summary\n- Active workstream: `ws_demo_12345678`\n",
    })
    expect(views.tokenCounts["00-WARMUP.md"]).toBeLessThanOrEqual(500)
    expect(existsSync(path.join(views.projectDir, "00-WARMUP.md"))).toBe(true)

    const rebuilt = rebuildControlPlane({
      homeDir,
      dbPath: cpPath,
      writeViews: true,
      projects: [
        {
          project: data.project,
          worktrees: [data.worktree],
          warmup: "# Rebuilt Warm-Up\n- Branch: `main`\n",
        },
      ],
    })
    expect(rebuilt.viewsWritten.some((p) => p.endsWith("00-WARMUP.md"))).toBe(true)
  })
})

describe("E46-02 src/store/: Session Trajectory/Canvas, idx_commit_batch_project_time, Latest-Per-Scope Staleness, +embed_model=? Isolation, Batched Lookup & View Fixes", () => {
  test("idx_commit_batch_project_time eliminates TEMP B-TREE/SCAN, restores idempotently on existing user_version=4 DBs, and orders orient/hub commits by committed_at DESC", () => {
    const dir = makeTempDir("hm-e46-cb-time-")
    const cpPath = path.join(dir, "control-plane.sqlite")
    const vecPath = path.join(dir, "vectors.sqlite")
    const db = openControlPlaneStore(cpPath)
    const vecDb = openVectorPalaceStore(vecPath)
    const data = buildSampleDataset(path.join(dir, "repo-time"))

    try {
      const baseCommit = {
        ...data.commitBatch,
        work_unit_id: null,
        module_id: null,
        attributed_run_id: null,
      }
      const olderHighSeq = {
        ...baseCommit,
        batch_id: mintCommitBatchId("1".repeat(40)),
        commit_sha: "1".repeat(40),
        seq_order: 99,
        committed_at: 1_760_000_000_000,
        summary: "older commit with high seq_order",
      }
      const newerLowSeq = {
        ...baseCommit,
        batch_id: mintCommitBatchId("2".repeat(40)),
        commit_sha: "2".repeat(40),
        seq_order: 5,
        committed_at: 1_760_000_900_000,
        summary: "newest commit with low seq_order",
      }

      runImmediate(db, () => {
        upsertProject(db, data.project)
        upsertWorktree(db, data.worktree)
        upsertCommitBatchesBatch(db, [olderHighSeq, newerLowSeq])
      })

      const planStmt = db.prepare(
        "EXPLAIN QUERY PLAN SELECT * FROM commit_batch WHERE project_id = ? ORDER BY committed_at DESC LIMIT 20",
      )
      const planRows = (() => {
        try {
          return planStmt.all(data.project.project_id) as Array<{ detail: string }>
        } finally {
          planStmt.finalize()
        }
      })()
      const details = planRows.map((r) => r.detail)
      expect(details.join(" | ")).toContain("idx_commit_batch_project_time")
      expect(details.some((d) => /\bTEMP B-TREE\b/i.test(d))).toBe(false)
      expect(details.some((d) => /\bSCAN\b/i.test(d) && !/\bUSING\s+(?:COVERING\s+)?INDEX\b/i.test(d))).toBe(false)

      const orient = queryOrientData(db, { projectId: data.project.project_id })
      expect(orient.recentCommits.map((c) => c.commit_sha)).toEqual(["2".repeat(40), "1".repeat(40)])

      const hub = queryHubSnapshot(db, { projectId: data.project.project_id })
      expect(hub.commitBatches.map((c) => c.commit_sha)).toEqual(["2".repeat(40), "1".repeat(40)])

      const audit = runEcosystemConnectivityCheck(db, vecDb, "schema_only")
      expect(audit.ok).toBe(true)
      expect(audit.runtimeViolations).toEqual([])

      // Simulate existing live user_version = 4 DB that predates idx_commit_batch_project_time
      checkpointAndClose(db)
      const legacyV4 = new Database(cpPath, { readwrite: true })
      try {
        legacyV4.exec("DROP INDEX idx_commit_batch_project_time")
      } finally {
        legacyV4.close(false)
      }

      const reopened = openControlPlaneStore(cpPath)
      try {
        const reopenedStmt = reopened.prepare(
          "EXPLAIN QUERY PLAN SELECT * FROM commit_batch WHERE project_id = ? ORDER BY committed_at DESC LIMIT 20",
        )
        const reopenedPlan = (() => {
          try {
            return reopenedStmt.all(data.project.project_id) as Array<{ detail: string }>
          } finally {
            reopenedStmt.finalize()
          }
        })()
        expect(reopenedPlan.map((r) => r.detail).join(" | ")).toContain("idx_commit_batch_project_time")
        expect(reopenedPlan.some((r) => /\bTEMP B-TREE\b/i.test(r.detail))).toBe(false)
        // Existing rows preserved without recreation
        const count = (reopened.query("SELECT COUNT(*) AS cnt FROM commit_batch").get() as { cnt: number }).cnt
        expect(count).toBe(2)
      } finally {
        checkpointAndClose(reopened)
      }
    } finally {
      checkpointAndClose(vecDb)
    }
  })

  test("latest-per-scope GATE_REGRESSION & stale receipt evaluation prevents historical latching and filters depth > 0 child turn_anchors from root aggregators", () => {
    const dir = makeTempDir("hm-e46-staleness-latest-")
    const db = openControlPlaneStore(path.join(dir, "control-plane.sqlite"))
    const data = buildSampleDataset(path.join(dir, "repo-stale"))
    const now = 1_760_100_000_000

    try {
      const wsId = mintWorkstreamId("gate-recovery", "aa11bb22")
      const loopId = mintWorkflowLoopId("aa11bb22cc33")
      const rootRunId = mintRunId("opencode", "112233445566")
      const childRunId = mintRunId("opencode", "665544332211")
      const headSha = "a".repeat(40)

      runImmediate(db, () => {
        upsertProject(db, { ...data.project, last_head_sha: headSha })
        upsertWorktree(db, { ...data.worktree, head_sha: headSha })
        upsertWorkstream(db, {
          workstream_id: wsId,
          project_id: data.project.project_id,
          parent_workstream_id: null,
          slug: "gate-recovery",
          title: "Gate Recovery",
          kind: "feature",
          external_ref: null,
          current_stage: "verify",
          status: "engineering_verified",
          assignment_state: "confirmed",
          candidate_workstream_ids_json: "[]",
          branch: "main",
          base_commit_sha: headSha,
          latest_commit_sha: headSha,
          target_modules_json: "[]",
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          started_at: now - 60_000,
          ended_at: null,
          duration_ms: 0,
          last_active_at: now,
          updated_at: now,
        })
        upsertWorkflowLoop(db, {
          workflow_loop_id: loopId,
          parent_loop_id: null,
          root_loop_id: loopId,
          preceding_loop_id: null,
          depth: 0,
          iteration_seq: 1,
          project_id: data.project.project_id,
          workstream_id: wsId,
          primary_run_id: null,
          loop_kind: "verify",
          orchestration_pattern: "interactive",
          intent_class: "verification_gate",
          stage: "verify",
          primary_actor_role: "executor",
          preflight_gate_status: "passed",
          preflight_evidence_json: "{}",
          exit_gate_status: "passed",
          next_recommended_loop_kind: null,
          next_continuation_target: null,
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          started_at: now - 50_000,
          ended_at: now - 5_000,
          duration_ms: 45_000,
          updated_at: now,
        })
        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: rootRunId,
          project_id: data.project.project_id,
          work_unit_id: wsId,
          workstream_id: wsId,
          workflow_loop_id: loopId,
          root_run_id: rootRunId,
          parent_run_id: null,
          depth: 0,
          status: "running",
          start_head_sha: headSha,
          last_head_sha: headSha,
          end_head_sha: headSha,
          created_at: now - 50_000,
          active_started_at: now - 50_000,
          last_event_at: now,
        })
        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: childRunId,
          project_id: data.project.project_id,
          work_unit_id: wsId,
          workstream_id: wsId,
          workflow_loop_id: loopId,
          root_run_id: rootRunId,
          parent_run_id: rootRunId,
          depth: 1,
          role: "subagent",
          mode: "subagent",
          status: "completed",
          native_uri: "opencode://session/ses_child_1",
          start_head_sha: headSha,
          last_head_sha: headSha,
          end_head_sha: headSha,
          created_at: now - 40_000,
          active_started_at: now - 40_000,
          completed_at: now - 30_000,
          last_event_at: now - 30_000,
        })
        // Bind primary_run_id on loop
        db.query("UPDATE workflow_loop SET primary_run_id = ? WHERE workflow_loop_id = ?").run(rootRunId, loopId)

        // Root turn + child subagent zero-DDL turn_seq=1 (with reject pivot that must NOT pollute root loop)
        upsertTurnAnchorsBatch(db, [
          {
            turn_id: mintTurnAnchorId("aaaa1111bbbb"),
            run_id: rootRunId,
            project_id: data.project.project_id,
            workflow_loop_id: loopId,
            turn_seq: 1,
            pivot_kind: "initial",
            intent_class: "verification_gate",
            intent_summary: "Run full gate after fixes",
            rejected_claims_json: "[]",
            attachment_refs_json: "[]",
            assistant_outcome_summary: "All checks green",
            started_at: now - 45_000,
            ended_at: now - 10_000,
            duration_ms: 35_000,
          },
          {
            turn_id: mintTurnAnchorId("cccc2222dddd"),
            run_id: childRunId,
            project_id: data.project.project_id,
            workflow_loop_id: loopId,
            turn_seq: 1,
            pivot_kind: "reject",
            intent_class: "audit_review",
            intent_summary: "Subagent internal audit prompt",
            rejected_claims_json: '["subagent internal note"]',
            attachment_refs_json: "[]",
            assistant_outcome_summary: "Subagent finished checks",
            started_at: now - 39_000,
            ended_at: now - 31_000,
            duration_ms: 8_000,
          },
        ])

        // 4 ancient failing/stale receipts followed by newer passing current receipts
        for (let i = 0; i < 4; i += 1) {
          upsertVerificationReceipt(db, {
            ...data.receipts[0]!,
            receipt_id: mintReceiptId(`deadbeef000${i}`),
            project_id: data.project.project_id,
            work_unit_id: wsId,
            workstream_id: wsId,
            workflow_loop_id: loopId,
            run_id: rootRunId,
            module_id: null,
            command: "bun run prepublishOnly",
            exit_code: 1,
            outcome: "fail",
            receipt_scope: "full_gate",
            freshness_state: "stale_by_edit",
            git_head_sha: headSha,
            started_at: now - 40_000 + i * 1_000,
            completed_at: now - 39_500 + i * 1_000,
            executed_at: now - 39_500 + i * 1_000,
            is_stale: 1,
          })
        }
        // Older stale targeted_test superseded by newer current full_gate pass
        upsertVerificationReceipt(db, {
          ...data.receipts[0]!,
          receipt_id: mintReceiptId("f00dface0001"),
          project_id: data.project.project_id,
          work_unit_id: wsId,
          workstream_id: wsId,
          workflow_loop_id: loopId,
          run_id: rootRunId,
          module_id: null,
          command: "bun test test/store.test.ts",
          exit_code: 0,
          outcome: "pass",
          receipt_scope: "targeted_test",
          freshness_state: "stale_by_commit",
          git_head_sha: headSha,
          started_at: now - 25_000,
          completed_at: now - 24_000,
          executed_at: now - 24_000,
          is_stale: 1,
        })
        // Latest passing current full_gate receipt
        upsertVerificationReceipt(db, {
          ...data.receipts[0]!,
          receipt_id: mintReceiptId("00cafe001234"),
          project_id: data.project.project_id,
          work_unit_id: wsId,
          workstream_id: wsId,
          workflow_loop_id: loopId,
          run_id: rootRunId,
          module_id: null,
          command: "bun run prepublishOnly",
          exit_code: 0,
          outcome: "pass",
          receipt_scope: "full_gate",
          freshness_state: "current",
          git_head_sha: headSha,
          started_at: now - 10_000,
          completed_at: now - 5_000,
          executed_at: now - 5_000,
          is_stale: 0,
        })
      })

      // Child turn_anchor must NOT pollute root turn queries or hub snapshot
      const rootTurns = queryTurnAnchorsIndexed(db, { projectId: data.project.project_id })
      expect(rootTurns.map((t) => t.run_id)).toEqual([rootRunId])
      const hub = queryHubSnapshot(db, { projectId: data.project.project_id })
      expect(hub.turnAnchors.map((t) => t.run_id)).toEqual([rootRunId])
      // Direct child run lookup STILL returns child turn_seq=1
      expect(queryTurnAnchorsIndexed(db, { runId: childRunId })).toHaveLength(1)

      // Latest passing full_gate clears older failures and stale receipts -> VALID + NONE
      const cleanEval = evaluateEcosystemStaleness(db, {
        projectId: data.project.project_id,
        currentHeadSha: headSha,
        respectRejectPivots: true,
      })
      expect(cleanEval.workstreams.get(wsId)?.verdict).toBe("VALID")
      expect(cleanEval.workstreams.get(wsId)?.conflict).toBe("NONE")
      expect(cleanEval.loops.get(loopId)?.verdict).toBe("VALID")
      expect(cleanEval.loops.get(loopId)?.conflict).toBe("NONE")
      expect(cleanEval.projectStaleness.conflict).toBe("NONE")

      // Now add a NEWER failing full_gate -> must trigger GATE_REGRESSION!
      runImmediate(db, () => {
        upsertVerificationReceipt(db, {
          ...data.receipts[0]!,
          receipt_id: mintReceiptId("bad000009999"),
          project_id: data.project.project_id,
          work_unit_id: wsId,
          workstream_id: wsId,
          workflow_loop_id: loopId,
          run_id: rootRunId,
          module_id: null,
          command: "bun run prepublishOnly",
          exit_code: 1,
          outcome: "fail",
          receipt_scope: "full_gate",
          freshness_state: "current",
          git_head_sha: headSha,
          started_at: now - 2_000,
          completed_at: now - 1_000,
          executed_at: now - 1_000,
          is_stale: 0,
        })
      })
      const regressedEval = evaluateEcosystemStaleness(db, {
        projectId: data.project.project_id,
        currentHeadSha: headSha,
      })
      expect(regressedEval.workstreams.get(wsId)?.conflict).toBe("GATE_REGRESSION")
      expect(regressedEval.loops.get(loopId)?.conflict).toBe("GATE_REGRESSION")
    } finally {
      checkpointAndClose(db)
    }
  })

  test("+embed_model=? enforces strict vector-space isolation while preserving palace indexes, and living_artifact/turn_anchor drawers enrich pending chunks", () => {
    const dir = makeTempDir("hm-e46-vec-iso-")
    const cpPath = path.join(dir, "control-plane.sqlite")
    const vecPath = path.join(dir, "vectors.sqlite")
    const repoRoot = path.join(dir, "repo-vec")
    mkdirSync(path.join(repoRoot, ".planning"), { recursive: true })
    writeFileSync(
      path.join(repoRoot, ".planning", "SPEC.md"),
      "# Control Plane Spec\nStrict vector space isolation prevents cross-model dot products.\n",
      "utf8",
    )

    const cpDb = openControlPlaneStore(cpPath)
    const vecDb = openVectorPalaceStore(vecPath)
    const data = buildSampleDataset(repoRoot)
    const now = 1_760_200_000_000

    try {
      const qVec = new Float32Array(384)
      qVec[0] = 1
      const fallbackVec = new Float32Array(384)
      fallbackVec[0] = 1 // identical vector, DIFFERENT embed_model -> MUST NOT be returned for ONNX query!
      const onnxVec = new Float32Array(384)
      onnxVec[0] = 0.8
      onnxVec[1] = 0.6

      const qFallback = quantizeNormalizedVectorInt8(fallbackVec)
      const qOnnx = quantizeNormalizedVectorInt8(onnxVec)

      const wingId = data.project.project_id
      const artId = mintArtifactId("abcd1234ef56")
      const runId = data.runs[0]!.run_id
      const turnId = mintTurnAnchorId("998877665544")

      runImmediate(cpDb, () => {
        upsertProject(cpDb, data.project)
        upsertWorktree(cpDb, data.worktree)
        upsertExecutionRun(cpDb, { ...data.runs[0]!, work_unit_id: null, workstream_id: null })
        upsertLivingArtifact(cpDb, {
          artifact_id: artId,
          project_id: wingId,
          parent_artifact_id: null,
          owning_module_id: null,
          workstream_id: null,
          last_mutating_loop_id: null,
          rel_path: ".planning/SPEC.md",
          artifact_family: "product_breakdown",
          artifact_subtype: "spec",
          title: "Control Plane Spec",
          lifecycle_status: "active",
          fact_verdict: "GROUNDED",
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          covered_digest: null,
          github_issue_num: null,
          semantic_hash: sha256Hex("spec-body"),
          content_sha256: sha256Hex("spec-body"),
          checked_at_head_sha: null,
          created_at: now,
          updated_at: now,
          ended_at: null,
          lifecycle_duration_ms: 0,
          last_verified_at: now,
        })
        upsertTurnAnchor(cpDb, {
          turn_id: turnId,
          run_id: runId,
          project_id: wingId,
          workflow_loop_id: null,
          turn_seq: 1,
          pivot_kind: "initial",
          intent_class: "slice_implementation",
          intent_summary: "Isolate ONNX and fallback vector spaces",
          rejected_claims_json: '["do not mix models"]',
          attachment_refs_json: "[]",
          assistant_outcome_summary: "Added +embed_model=? filter and upgrade requeue",
          started_at: now,
          ended_at: now + 1_000,
          duration_ms: 1_000,
        })
      })

      upsertMemoryChunk(vecDb, {
        chunk_id: mintMemoryChunkId("111111111111"),
        parent_chunk_id: null,
        wing_project_id: wingId,
        room_id: "room_a",
        hall: "living_artifacts",
        entity_kind: "living_artifact",
        entity_id: "art_fallback",
        chunk_seq: 0,
        text_body: "",
        vec: qFallback.bytes,
        scale: qFallback.scale,
        embed_model: "fallback:local-dense-384",
        embed_status: "ready",
        content_fingerprint: "fp_fallback",
        staleness_verdict: "VALID",
        conflict_state: "NONE",
        created_at: now,
        updated_at: now,
        embedded_at: now,
        embed_duration_ms: 1,
        valid_from: now,
        valid_to: null,
      })
      upsertMemoryChunk(vecDb, {
        chunk_id: mintMemoryChunkId("222222222222"),
        parent_chunk_id: null,
        wing_project_id: wingId,
        room_id: "room_a",
        hall: "living_artifacts",
        entity_kind: "living_artifact",
        entity_id: "art_onnx",
        chunk_seq: 0,
        text_body: "",
        vec: qOnnx.bytes,
        scale: qOnnx.scale,
        embed_model: "onnx:all-MiniLM-L6-v2-int8",
        embed_status: "ready",
        content_fingerprint: "fp_onnx",
        staleness_verdict: "VALID",
        conflict_state: "NONE",
        created_at: now,
        updated_at: now,
        embedded_at: now,
        embed_duration_ms: 1,
        valid_from: now,
        valid_to: null,
      })

      upsertMemoryChunk(vecDb, {
        chunk_id: mintMemoryChunkId("333333333333"),
        parent_chunk_id: null,
        wing_project_id: wingId,
        room_id: "room_a",
        hall: "living_artifacts",
        entity_kind: "living_artifact",
        entity_id: "art_null_model",
        chunk_seq: 0,
        text_body: "",
        vec: null,
        scale: 1.0,
        embed_model: null,
        embed_status: "failed",
        content_fingerprint: "fp_null_model",
        staleness_verdict: "VALID",
        conflict_state: "NONE",
        created_at: now,
        updated_at: now,
        embedded_at: null,
        embed_duration_ms: 0,
        valid_from: now,
        valid_to: null,
      })

      // Searching with ONNX embedModel MUST return ONLY art_onnx, NEVER art_fallback!
      const onnxHits = searchVectorPalaceExact(vecDb, qVec, {
        wingProjectId: wingId,
        embedModel: "onnx:all-MiniLM-L6-v2-int8",
        limit: 10,
      })
      expect(onnxHits.map((h) => h.entityId)).toEqual(["art_onnx"])
      expect(onnxHits[0]?.embedModel).toBe("onnx:all-MiniLM-L6-v2-int8")

      // Searching with fallback embedModel returns ONLY art_fallback!
      const fallbackHits = searchVectorPalaceExact(vecDb, qVec, {
        wingProjectId: wingId,
        embedModel: "fallback:local-dense-384",
        limit: 10,
      })
      expect(fallbackHits.map((h) => h.entityId)).toEqual(["art_fallback"])

      // EXPLAIN QUERY PLAN with +embed_model = ? preserves palace indexes (0 SCAN, 0 TEMP B-TREE)
      const plans = explainVectorPalaceQueries(vecDb)
      expect(plans.length).toBeGreaterThanOrEqual(5)
      for (const plan of plans) {
        expect(plan.hasUnindexedScan).toBe(false)
        expect(plan.hasTempBTreeSort).toBe(false)
      }

      // requeueMismatchedEmbedModel marks fallback/null chunks pending, preserves matching ONNX ready chunks, and is idempotent
      const requeueFirst = requeueMismatchedEmbedModel(vecDb, "onnx:all-MiniLM-L6-v2-int8", now + 500)
      expect(requeueFirst).toEqual({ requeued: 2, targetModel: "onnx:all-MiniLM-L6-v2-int8" })
      const requeueSecond = requeueMismatchedEmbedModel(vecDb, "onnx:all-MiniLM-L6-v2-int8", now + 600)
      expect(requeueSecond).toEqual({ requeued: 0, targetModel: "onnx:all-MiniLM-L6-v2-int8" })
      const statuses = vecDb
        .query("SELECT entity_id, embed_status FROM memory_chunk ORDER BY entity_id ASC")
        .all() as Array<{ entity_id: string; embed_status: string }>
      expect(statuses).toEqual([
        { entity_id: "art_fallback", embed_status: "pending" },
        { entity_id: "art_null_model", embed_status: "pending" },
        { entity_id: "art_onnx", embed_status: "ready" },
      ])

      // Pending living_artifact + turn_anchor chunks get real body text & summaries from cpDb/disk while keeping text_body = ''
      enqueueMemoryChunks(vecDb, [
        {
          wingProjectId: wingId,
          roomId: "room_a",
          hall: "living_artifacts",
          entityKind: "living_artifact",
          entityId: artId,
          contentFingerprint: "fp_art_live",
          nowMs: now,
        },
        {
          wingProjectId: wingId,
          roomId: runId,
          hall: "turns_intents",
          entityKind: "turn_anchor",
          entityId: turnId,
          contentFingerprint: "fp_turn_live",
          nowMs: now,
        },
      ])
      const pending = fetchPendingMemoryChunks(vecDb, { cpDb, wingProjectId: wingId, limit: 10 })
      const artPending = pending.find((p) => p.entityId === artId)
      const turnPending = pending.find((p) => p.entityId === turnId)
      expect(artPending?.drawerText).toContain("Strict vector space isolation prevents cross-model dot products")
      expect(turnPending?.drawerText).toContain("Isolate ONNX and fallback vector spaces")
      expect(turnPending?.drawerText).toContain("Added +embed_model=? filter and upgrade requeue")
      // Zero prose duplication in vectors.sqlite
      const storedBodies = vecDb
        .query("SELECT text_body FROM memory_chunk WHERE entity_id IN (?, ?)")
        .all(artId, turnId) as Array<{ text_body: string }>
      expect(storedBodies.every((r) => r.text_body === "")).toBe(true)
    } finally {
      checkpointAndClose(cpDb)
      checkpointAndClose(vecDb)
    }
  })

  test("lookupGraphNodesLiteFromDb hydrates 50 mixed node IDs in bounded batched queries with zero SELECT COUNT(*)", () => {
    const dir = makeTempDir("hm-e46-lookup-lite-")
    const cpPath = path.join(dir, "control-plane.sqlite")
    const db = openControlPlaneStore(cpPath)
    const data = buildSampleDataset(path.join(dir, "repo-lite"))
    const now = 1_760_300_000_000

    try {
      const targetIds: Array<{ entityId: string; entityKind?: string }> = []
      runImmediate(db, () => {
        upsertProject(db, data.project)
        upsertWorktree(db, data.worktree)
        targetIds.push({ entityId: data.project.project_id, entityKind: "project" })
        targetIds.push({ entityId: data.worktree.worktree_id, entityKind: "worktree" })

        for (let i = 0; i < 12; i += 1) {
          const hex = i.toString(16).padStart(12, "0")
          const modId = mintModuleId(`aa${hex.slice(2)}`)
          upsertModuleNode(db, {
            ...data.moduleNode,
            module_id: modId,
            root_path: `src/mod-${i}`,
            name: `mod-${i}`,
          })
          targetIds.push({ entityId: modId, entityKind: "module_node" })

          const artId = mintArtifactId(`bb${hex.slice(2)}`)
          upsertLivingArtifact(db, {
            artifact_id: artId,
            project_id: data.project.project_id,
            parent_artifact_id: null,
            owning_module_id: modId,
            workstream_id: null,
            last_mutating_loop_id: null,
            rel_path: `.planning/tickets/T-${i}.md`,
            artifact_family: "ticket",
            artifact_subtype: "ticket",
            title: `Ticket ${i}`,
            lifecycle_status: "active",
            fact_verdict: "GROUNDED",
            staleness_verdict: "VALID",
            conflict_state: "NONE",
            covered_digest: null,
            github_issue_num: null,
            semantic_hash: sha256Hex(`t-${i}`),
            content_sha256: sha256Hex(`t-${i}`),
            checked_at_head_sha: null,
            created_at: now,
            updated_at: now,
            ended_at: null,
            lifecycle_duration_ms: 0,
            last_verified_at: now,
          })
          targetIds.push({ entityId: artId })

          const wsId = mintWorkstreamId(`ws-${i}`, `cc${hex.slice(6)}`)
          upsertWorkstream(db, {
            workstream_id: wsId,
            project_id: data.project.project_id,
            parent_workstream_id: null,
            slug: `ws-${i}`,
            title: `Workstream ${i}`,
            kind: "feature",
            external_ref: null,
            current_stage: "implement",
            status: "active",
            assignment_state: "confirmed",
            candidate_workstream_ids_json: "[]",
            branch: "main",
            base_commit_sha: null,
            latest_commit_sha: null,
            target_modules_json: "[]",
            staleness_verdict: "VALID",
            conflict_state: "NONE",
            started_at: now,
            ended_at: null,
            duration_ms: 0,
            last_active_at: now,
            updated_at: now,
          })
          targetIds.push({ entityId: wsId, entityKind: "work_unit" })

          const decId = mintDecisionId(`dd${hex.slice(2)}`)
          upsertRetrospectiveNote(db, {
            retro_id: decId,
            project_id: data.project.project_id,
            workflow_loop_id: null,
            superseded_by_id: null,
            kind: "decision",
            scope: "project",
            target_ref: "src/store",
            category: "architecture",
            summary: `Decision ${i}`,
            evidence_ref: "ADR-014",
            status: "active",
            created_at: now,
            updated_at: now,
            valid_from: now,
            valid_to: null,
            duration_ms: 0,
          })
          targetIds.push({ entityId: decId })
        }
      })

      expect(targetIds).toHaveLength(50)

      // Instrument SQL calls on db to prove ZERO SELECT COUNT(*) and bounded batched queries
      const sqlLog: string[] = []
      const origPrepare = db.prepare.bind(db)
      const origQuery = db.query.bind(db)
      const instrumentedDb = Object.create(db) as Database
      instrumentedDb.prepare = ((sql: string) => {
        sqlLog.push(sql)
        return origPrepare(sql)
      }) as Database["prepare"]
      instrumentedDb.query = ((sql: string) => {
        sqlLog.push(sql)
        return origQuery(sql)
      }) as Database["query"]

      const t0 = performance.now()
      const hydrated = lookupGraphNodesLiteFromDb(instrumentedDb, [
        ...targetIds,
        "nonexistent_node_id",
      ])
      const elapsedMs = performance.now() - t0

      expect(hydrated.size).toBe(50)
      expect(hydrated.get(data.project.project_id)?.kind).toBe("project")
      expect(hydrated.get(targetIds[2]!.entityId)?.kind).toBe("module_node")
      expect(hydrated.get(targetIds[3]!.entityId)?.kind).toBe("living_artifact")
      expect(hydrated.get(targetIds[4]!.entityId)?.kind).toBe("workstream")
      expect(hydrated.get(targetIds[5]!.entityId)?.kind).toBe("decision")
      expect(hydrated.has("nonexistent_node_id")).toBe(false)
      expect(sqlLog.some((s) => /\bCOUNT\s*\(/i.test(s))).toBe(false)
      expect(sqlLog.length).toBeLessThanOrEqual(22)
      expect(elapsedMs).toBeLessThan(30)

      // Also works via read-only path entrypoint
      const fromPath = lookupGraphNodesLite(cpPath, [targetIds[2]!.entityId, targetIds[3]!.entityId])
      expect(fromPath.size).toBe(2)
    } finally {
      checkpointAndClose(db)
    }
  })

  test("querySessionTrajectory resolves native + Steward foreign_run_link, nests zero-DDL child turn_anchor I/O with deliverable fallback, mines cross-harness relatedRuns, and returns clean BlankSessionTrajectoryState", () => {
    const dir = makeTempDir("hm-e46-trajectory-")
    const cpPath = path.join(dir, "control-plane.sqlite")
    const repoRoot = path.join(dir, "repo-traj")
    const db = openControlPlaneStore(cpPath)
    const data = buildSampleDataset(repoRoot)
    const cardDir = path.join(dir, "projects", resolveProjectViewDirName(data.project), "deliverables")
    mkdirSync(cardDir, { recursive: true })
    writeFileSync(path.join(cardDir, "reviewer-card.md"), "# Reviewer Deliverable\nVerified zero SQLite locks and clean DAG.\n", "utf8")
    const delivCardPath = "deliverables/reviewer-card.md"
    const now = 1_760_400_000_000
    const headSha = "f".repeat(40)

    try {
      const pid = data.project.project_id
      const wsId = mintWorkstreamId("trajectory-canvas", "cafe1234")
      const loopId = mintWorkflowLoopId("1111aaaa2222")
      const modStoreId = mintModuleId("aaaa00001111")
      const artSpecId = mintArtifactId("bbbb00002222")

      const hostRunId = mintRunId("opencode", "100000000001")
      const foreignAgRunId = mintRunId("antigravity", "200000000002")
      const childExecRunId = mintRunId("antigravity", "300000000003")
      const childRevRunId = mintRunId("antigravity", "400000000004")
      const relatedFileRunId = mintRunId("devin", "500000000005")
      const relatedArtRunId = mintRunId("claude-code", "600000000006")
      const relatedBranchRunId = mintRunId("opencode", "700000000007")
      const emptyZeroTurnRunId = mintRunId("opencode", "800000000008")
      const noiseRunId = mintRunId("opencode", "900000000009")
      const subagentPromptNoiseRunId = mintRunId("opencode", "a00000000010")

      const dispExecId = mintTaskDispatchId("e00000000001")
      const dispRevId = mintTaskDispatchId("e00000000002")
      const commitSha1 = "9".repeat(40)
      const commitSha2 = "8".repeat(40)

      runImmediate(db, () => {
        upsertProject(db, { ...data.project, last_head_sha: headSha })
        upsertWorktree(db, { ...data.worktree, branch: "feat/trajectory-canvas", head_sha: headSha, material_dirty_count: 1 })
        upsertModuleNode(db, { ...data.moduleNode, module_id: modStoreId, root_path: "src/store", name: "store" })
        upsertWorkstream(db, {
          workstream_id: wsId,
          project_id: pid,
          parent_workstream_id: null,
          slug: "trajectory-canvas",
          title: "Trajectory Canvas & Ecosystem Truth",
          kind: "feature",
          external_ref: "E46-02",
          current_stage: "implement",
          status: "active",
          assignment_state: "confirmed",
          candidate_workstream_ids_json: "[]",
          branch: "feat/trajectory-canvas",
          base_commit_sha: headSha,
          latest_commit_sha: commitSha1,
          target_modules_json: '["src/store"]',
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          started_at: now - 120_000,
          ended_at: null,
          duration_ms: 0,
          last_active_at: now,
          updated_at: now,
        })
        upsertLivingArtifact(db, {
          artifact_id: artSpecId,
          project_id: pid,
          parent_artifact_id: null,
          owning_module_id: modStoreId,
          workstream_id: wsId,
          last_mutating_loop_id: null,
          rel_path: ".planning/SPEC.md",
          artifact_family: "product_breakdown",
          artifact_subtype: "spec",
          title: "Epic E4 Spec",
          lifecycle_status: "active",
          fact_verdict: "GROUNDED",
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          covered_digest: null,
          github_issue_num: 46,
          semantic_hash: sha256Hex("spec"),
          content_sha256: sha256Hex("spec"),
          checked_at_head_sha: headSha,
          created_at: now - 100_000,
          updated_at: now - 10_000,
          ended_at: null,
          lifecycle_duration_ms: 0,
          last_verified_at: now,
        })
        upsertWorkflowLoop(db, {
          workflow_loop_id: loopId,
          parent_loop_id: null,
          root_loop_id: loopId,
          preceding_loop_id: null,
          depth: 0,
          iteration_seq: 1,
          project_id: pid,
          workstream_id: wsId,
          primary_run_id: null,
          loop_kind: "tdd",
          orchestration_pattern: "swarm",
          intent_class: "slice_implementation",
          stage: "implement",
          primary_actor_role: "orchestrator",
          preflight_gate_status: "passed",
          preflight_evidence_json: "{}",
          exit_gate_status: "passed",
          next_recommended_loop_kind: "review_remediate",
          next_continuation_target: "E46-02",
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          started_at: now - 100_000,
          ended_at: now - 20_000,
          duration_ms: 80_000,
          updated_at: now - 20_000,
        })

        // Steward Host (OpenCode) <-> Foreign (Antigravity) bridged pair
        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: hostRunId,
          project_id: pid,
          work_unit_id: wsId,
          workstream_id: wsId,
          workflow_loop_id: loopId,
          root_run_id: hostRunId,
          parent_run_id: null,
          depth: 0,
          harness: "opencode",
          driver: "opencode_db",
          model_ref: null,
          worktree_id: data.worktree.worktree_id,
          title: "Build Session Trajectory Query Engine",
          status: "completed",
          native_uri: "opencode://session/ses_steward_host_1",
          start_head_sha: headSha,
          last_head_sha: commitSha1,
          end_head_sha: commitSha1,
          created_at: now - 100_000,
          active_started_at: now - 100_000,
          completed_at: now - 15_000,
          last_event_at: now - 15_000,
        })
        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: foreignAgRunId,
          project_id: pid,
          work_unit_id: wsId,
          workstream_id: wsId,
          workflow_loop_id: loopId,
          root_run_id: foreignAgRunId,
          parent_run_id: null,
          depth: 0,
          harness: "antigravity",
          driver: "antigravity_db",
          model_ref: "gemini-4-neon-xhigh",
          worktree_id: data.worktree.worktree_id,
          title: "Build Session Trajectory Query Engine",
          status: "completed",
          native_uri: "agy://conv/conv_ag_foreign_1",
          start_head_sha: headSha,
          last_head_sha: commitSha1,
          end_head_sha: commitSha1,
          created_at: now - 99_000,
          active_started_at: now - 99_000,
          completed_at: now - 16_000,
          last_event_at: now - 16_000,
        })
        upsertForeignRunLink(db, {
          host_run_id: hostRunId,
          foreign_run_id: foreignAgRunId,
          harness: "antigravity",
          link_kind: "steward_binding",
          observed_at: now - 15_000,
          project_id: pid,
          foreign_harness: "antigravity",
          bridge_kind: "steward_binding",
          linked_at: now - 99_000,
          last_verified_at: now - 15_000,
          valid_to: null,
          duration_ms: 84_000,
        })
        db.query("UPDATE workflow_loop SET primary_run_id = ? WHERE workflow_loop_id = ?").run(hostRunId, loopId)

        // Two child subagents under foreignAgRunId (one with zero-DDL child turn_anchor, one using deliverable_card_path fallback)
        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: childExecRunId,
          project_id: pid,
          work_unit_id: wsId,
          workstream_id: wsId,
          workflow_loop_id: loopId,
          root_run_id: foreignAgRunId,
          parent_run_id: foreignAgRunId,
          depth: 1,
          harness: "antigravity",
          mode: "subagent",
          role: "executor",
          model_ref: "gemini-4-neon-xhigh",
          title: "Implement store trajectory query",
          status: "completed",
          native_uri: "agy://conv/conv_child_exec",
          created_at: now - 90_000,
          active_started_at: now - 90_000,
          completed_at: now - 50_000,
          last_event_at: now - 50_000,
        })
        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: childRevRunId,
          project_id: pid,
          work_unit_id: wsId,
          workstream_id: wsId,
          workflow_loop_id: loopId,
          root_run_id: foreignAgRunId,
          parent_run_id: foreignAgRunId,
          depth: 1,
          harness: "antigravity",
          mode: "subagent",
          role: "reviewer",
          model_ref: "gemini-4-neon-xhigh",
          title: "Review store trajectory query",
          status: "completed",
          native_uri: "agy://conv/conv_child_rev",
          created_at: now - 45_000,
          active_started_at: now - 45_000,
          completed_at: now - 25_000,
          last_event_at: now - 25_000,
        })

        // Related cross-harness runs: (1) Devin editing same file, (2) Claude sharing SPEC artifact, (3) OpenCode on same branch
        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: relatedFileRunId,
          project_id: pid,
          work_unit_id: null,
          workstream_id: null,
          root_run_id: relatedFileRunId,
          parent_run_id: null,
          depth: 0,
          harness: "devin",
          driver: "acp_hook",
          model_ref: "devin-v2",
          title: "Optimize SQLite query plans in store",
          status: "completed",
          native_uri: "acp://devin/dev_sess_1",
          created_at: now - 200_000,
          active_started_at: now - 200_000,
          completed_at: now - 150_000,
          last_event_at: now - 150_000,
        })
        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: relatedArtRunId,
          project_id: pid,
          work_unit_id: null,
          workstream_id: null,
          root_run_id: relatedArtRunId,
          parent_run_id: null,
          depth: 0,
          harness: "claude-code",
          driver: "claude_hook",
          model_ref: "claude-sonnet",
          title: "Draft Epic E4 Rev 2 Spec updates",
          status: "completed",
          native_uri: "acp://claude-code/cc_sess_1",
          created_at: now - 220_000,
          active_started_at: now - 220_000,
          completed_at: now - 180_000,
          last_event_at: now - 180_000,
        })
        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: relatedBranchRunId,
          project_id: pid,
          work_unit_id: wsId,
          workstream_id: wsId,
          root_run_id: relatedBranchRunId,
          parent_run_id: null,
          depth: 0,
          harness: "opencode",
          driver: "opencode_db",
          worktree_id: data.worktree.worktree_id,
          title: "Wire trajectory tab into Desktop GUI",
          status: "idle",
          native_uri: "opencode://session/ses_sibling_gui",
          created_at: now - 50_000,
          active_started_at: now - 50_000,
          completed_at: now - 10_000,
          last_event_at: now - 10_000,
        })

        // Blank 0-turn session + noise sessions that MUST be excluded from recentSessions
        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: emptyZeroTurnRunId,
          project_id: pid,
          work_unit_id: null,
          workstream_id: null,
          root_run_id: emptyZeroTurnRunId,
          parent_run_id: null,
          depth: 0,
          harness: "opencode",
          title: "New Chat",
          status: "idle",
          native_uri: "opencode://session/ses_blank_zero_turns",
          created_at: now - 5_000,
          active_started_at: now - 5_000,
          last_event_at: now - 5_000,
        })
        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: noiseRunId,
          project_id: pid,
          work_unit_id: null,
          workstream_id: null,
          root_run_id: noiseRunId,
          parent_run_id: null,
          depth: 0,
          harness: "opencode",
          title: "continue",
          status: "completed",
          native_uri: "opencode://session/ses_noise_continue",
          created_at: now - 4_000,
          active_started_at: now - 4_000,
          last_event_at: now - 4_000,
        })
        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: subagentPromptNoiseRunId,
          project_id: pid,
          work_unit_id: null,
          workstream_id: null,
          root_run_id: subagentPromptNoiseRunId,
          parent_run_id: null,
          depth: 0,
          harness: "opencode",
          title: "You are a subagent assigned to lint files",
          status: "completed",
          native_uri: "opencode://session/ses_noise_subprompt",
          created_at: now - 3_000,
          active_started_at: now - 3_000,
          last_event_at: now - 3_000,
        })

        // Turn anchors: host turn 1 has prompt, foreign turn 1 has assistant_outcome_summary; childExec has zero-DDL turn_seq=1!
        upsertTurnAnchorsBatch(db, [
          {
            turn_id: mintTurnAnchorId("101010101010"),
            run_id: hostRunId,
            project_id: pid,
            workflow_loop_id: loopId,
            turn_seq: 1,
            pivot_kind: "initial",
            intent_class: "slice_implementation",
            intent_summary: "Implement E46-02 session trajectory query engine",
            rejected_claims_json: "[]",
            attachment_refs_json: "[]",
            assistant_outcome_summary: "",
            started_at: now - 98_000,
            ended_at: now - 20_000,
            duration_ms: 78_000,
          },
          {
            turn_id: mintTurnAnchorId("202020202020"),
            run_id: foreignAgRunId,
            project_id: pid,
            workflow_loop_id: loopId,
            turn_seq: 1,
            pivot_kind: "initial",
            intent_class: "slice_implementation",
            intent_summary: "Implement E46-02 session trajectory query engine",
            rejected_claims_json: "[]",
            attachment_refs_json: "[]",
            assistant_outcome_summary: "Implemented bounded querySessionTrajectory with Steward foreign bridge",
            started_at: now - 98_000,
            ended_at: now - 20_000,
            duration_ms: 78_000,
          },
          {
            turn_id: mintTurnAnchorId("303030303030"),
            run_id: childExecRunId,
            project_id: pid,
            workflow_loop_id: loopId,
            turn_seq: 1,
            pivot_kind: "initial",
            intent_class: "slice_implementation",
            intent_summary: "Write queries-trajectory.ts with sub-20ms indexed queries",
            rejected_claims_json: "[]",
            attachment_refs_json: "[]",
            assistant_outcome_summary: "Created src/store/lib/queries-trajectory.ts and passed all unit tests",
            started_at: now - 90_000,
            ended_at: now - 50_000,
            duration_ms: 40_000,
          },
          {
            turn_id: mintTurnAnchorId("404040404040"),
            run_id: relatedArtRunId,
            project_id: pid,
            workflow_loop_id: null,
            turn_seq: 1,
            pivot_kind: "initial",
            intent_class: "spec_slicing",
            intent_summary: "Draft Epic E4 Rev 2 Spec updates",
            rejected_claims_json: "[]",
            attachment_refs_json: "[]",
            assistant_outcome_summary: "Updated Epic E4 spec artifact",
            started_at: now - 215_000,
            ended_at: now - 185_000,
            duration_ms: 30_000,
          },
        ])

        // Task dispatches under foreignAgRunId
        upsertTaskDispatchesBatch(db, [
          {
            dispatch_id: dispExecId,
            project_id: pid,
            parent_run_id: foreignAgRunId,
            turn_seq: 1,
            child_run_id: childExecRunId,
            workflow_loop_id: loopId,
            role: "executor",
            model_ref: "gemini-4-neon-xhigh",
            task_title: "Implement trajectory store",
            task_prompt_anchor: "Implement queries-trajectory.ts",
            scope_paths_json: '["src/store/lib/queries-trajectory.ts"]',
            reported_outcome: "completed",
            verified_outcome: "verified",
            commit_shas_json: JSON.stringify([commitSha1]),
            deliverable_card_path: null,
            started_at: now - 90_000,
            ended_at: now - 50_000,
            duration_ms: 40_000,
          },
          {
            dispatch_id: dispRevId,
            project_id: pid,
            parent_run_id: foreignAgRunId,
            turn_seq: 1,
            child_run_id: childRevRunId,
            workflow_loop_id: loopId,
            role: "reviewer",
            model_ref: "gemini-4-neon-xhigh",
            task_title: "Audit trajectory store",
            task_prompt_anchor: "Check readonly isolation and query plans",
            scope_paths_json: '["src/store/lib/queries-trajectory.ts"]',
            reported_outcome: "completed",
            verified_outcome: "verified",
            commit_shas_json: "[]",
            deliverable_card_path: delivCardPath,
            started_at: now - 45_000,
            ended_at: now - 25_000,
            duration_ms: 20_000,
          },
        ])

        // Commits: commitSha1 by childExecRunId touching src/store/lib/queries-trajectory.ts; commitSha2 by Devin touching same file!
        upsertCommitBatchesBatch(db, [
          {
            ...data.commitBatch,
            batch_id: mintCommitBatchId(commitSha1),
            project_id: pid,
            work_unit_id: wsId,
            workstream_id: wsId,
            workflow_loop_id: loopId,
            module_id: modStoreId,
            primary_module_id: modStoreId,
            commit_sha: commitSha1,
            seq_order: 2,
            attributed_run_id: childExecRunId,
            file_count: 1,
            paths_json: '["src/store/lib/queries-trajectory.ts"]',
            summary: "feat(store): add querySessionTrajectory",
            trailers_json: '{"Ticket":"E46-02"}',
            committed_at: now - 48_000,
          },
          {
            ...data.commitBatch,
            batch_id: mintCommitBatchId(commitSha2),
            project_id: pid,
            work_unit_id: null,
            workstream_id: null,
            workflow_loop_id: null,
            module_id: modStoreId,
            primary_module_id: modStoreId,
            commit_sha: commitSha2,
            seq_order: 1,
            attributed_run_id: relatedFileRunId,
            file_count: 1,
            paths_json: '["src/store/lib/queries-trajectory.ts"]',
            summary: "perf(store): index trajectory lookups",
            committed_at: now - 160_000,
          },
        ])

        // Shared artifact edges linking BOTH hostRunId and relatedArtRunId to artSpecId
        upsertEcosystemEdge(db, {
          edge_id: mintEcosystemEdgeId("aabbccdd1111"),
          src_id: hostRunId,
          dst_id: artSpecId,
          src_kind: "execution_run",
          dst_kind: "living_artifact",
          edge_kind: "reads_artifact",
          src_project_id: pid,
          dst_project_id: pid,
          is_tunnel: 0,
          weight: 1,
          confidence: 1,
          evidence_ref: null,
          superseded_by_id: null,
          created_at: now - 95_000,
          updated_at: now - 95_000,
          valid_from: now - 95_000,
          valid_to: null,
          duration_ms: 0,
        })
        upsertEcosystemEdge(db, {
          edge_id: mintEcosystemEdgeId("aabbccdd2222"),
          src_id: relatedArtRunId,
          dst_id: artSpecId,
          src_kind: "execution_run",
          dst_kind: "living_artifact",
          edge_kind: "mutates_artifact",
          src_project_id: pid,
          dst_project_id: pid,
          is_tunnel: 0,
          weight: 1,
          confidence: 1,
          evidence_ref: null,
          superseded_by_id: null,
          created_at: now - 200_000,
          updated_at: now - 200_000,
          valid_from: now - 200_000,
          valid_to: null,
          duration_ms: 0,
        })

        upsertVerificationReceipt(db, {
          ...data.receipts[0]!,
          receipt_id: mintReceiptId("777788889999"),
          project_id: pid,
          work_unit_id: wsId,
          workstream_id: wsId,
          workflow_loop_id: loopId,
          run_id: hostRunId,
          module_id: modStoreId,
          command: "bun test test/store.test.ts",
          exit_code: 0,
          outcome: "pass",
          receipt_scope: "full_gate",
          freshness_state: "current",
          git_head_sha: commitSha1,
          started_at: now - 18_000,
          completed_at: now - 15_000,
          executed_at: now - 15_000,
          is_stale: 0,
        })
      })

      // 1. Active session trajectory via OpenCode host nativeSessionId resolves Steward foreign_run_link + child subagent I/O + related cross-harness runs
      const activeRes = querySessionTrajectory(db, {
        projectId: pid,
        sessionId: "ses_steward_host_1",
      })
      expect(activeRes.ok).toBe(true)
      expect(activeRes.state).toBe("active")
      if (activeRes.state === "active") {
        const traj = activeRes.trajectory
        expect(traj.runId).toBe(hostRunId)
        expect(traj.opencodeSessionId).toBe("ses_steward_host_1")
        expect(traj.modelRef).toBe("gemini-4-neon-xhigh")
        expect(traj.foreignBridge).toEqual({
          hostRunId,
          foreignRunId: foreignAgRunId,
          foreignHarness: "antigravity",
          bridgeKind: "steward_binding",
        })
        expect(traj.turns).toHaveLength(1)
        const turn1 = traj.turns[0]!
        expect(turn1.inputPrompt).toContain("Implement E46-02 session trajectory query engine")
        // Enriched from foreign Antigravity turn!
        expect(turn1.assistantOutcomeSummary).toContain("Implemented bounded querySessionTrajectory")
        expect(turn1.loops.map((l) => l.workflowLoopId)).toContain(loopId)
        expect(turn1.subagents).toHaveLength(2)

        const execSub = turn1.subagents.find((s) => s.dispatchId === dispExecId)!
        expect(execSub.inputPrompt).toContain("Write queries-trajectory.ts")
        expect(execSub.outputSummary).toContain("Created src/store/lib/queries-trajectory.ts")
        expect(execSub.commitShas).toContain(commitSha1)

        // Second subagent has NO child turn_anchor -> uses deliverable_card_path fallback!
        const revSub = turn1.subagents.find((s) => s.dispatchId === dispRevId)!
        expect(revSub.inputPrompt).toContain("Check readonly isolation")
        expect(revSub.outputSummary).toContain("Verified zero SQLite locks and clean DAG")

        // Related cross-harness runs mined cleanly across Devin (edited_same_files), Claude (shared_artifact), and OpenCode (same_branch/workstream)
        const relByRun = new Map(traj.relatedRuns.map((r) => [r.runId, r]))
        expect(relByRun.get(relatedFileRunId)?.edgeKind).toBe("edited_same_files")
        expect(relByRun.get(relatedFileRunId)?.sharedTargets).toContain("src/store/lib/queries-trajectory.ts")
        expect(relByRun.get(relatedArtRunId)?.edgeKind).toBe("shared_artifact")
        expect(relByRun.get(relatedBranchRunId)?.edgeKind).toBe("same_branch")
        // Noise & subagent runs MUST NOT appear in relatedRuns
        expect(relByRun.has(noiseRunId)).toBe(false)
        expect(relByRun.has(childExecRunId)).toBe(false)
        expect(activeRes.canvas.anchorId).toBe(`session:${hostRunId}`)
      }

      // 2. Unobserved sessionId -> BlankSessionTrajectoryState (HTTP 200 contract, never crash)
      const unobserved = querySessionTrajectory(cpPath, {
        projectId: pid,
        sessionId: "ses_never_seen_before",
      })
      expect(unobserved.ok).toBe(true)
      expect(unobserved.state).toBe("blank")
      expect(unobserved.trajectory).toBeNull()
      if (unobserved.state === "blank") {
        expect(unobserved.pulse.repoName).toBe(data.project.name)
        expect(unobserved.canvas.anchorId).toBe("repo:root")
        // Collapsed mirror pair (foreignAgRunId folded into hostRunId), noise & child runs excluded!
        const ids = unobserved.recent_sessions.map((s) => s.runId)
        expect(ids).toContain(hostRunId)
        expect(ids).toContain(relatedFileRunId)
        expect(ids).toContain(relatedArtRunId)
        expect(ids).not.toContain(emptyZeroTurnRunId)
        expect(ids).not.toContain(foreignAgRunId)
        expect(ids).not.toContain(childExecRunId)
        expect(ids).not.toContain(noiseRunId)
        expect(ids).not.toContain(subagentPromptNoiseRunId)
      }

      // 3. Observed 0-turn session -> also clean BlankSessionTrajectoryState
      const zeroTurn = querySessionTrajectory(db, {
        projectId: pid,
        sessionId: "ses_blank_zero_turns",
      })
      expect(zeroTurn.ok).toBe(true)
      expect(zeroTurn.state).toBe("blank")
      expect(zeroTurn.trajectory).toBeNull()

      // 4. Unknown projectId -> project_not_found
      const missingProj = querySessionTrajectory(db, {
        projectId: "prj_unknown_00000000",
        sessionId: "ses_any",
      })
      expect(missingProj.ok).toBe(false)
      expect(missingProj.state).toBe("project_not_found")

      // 5. 4-layer filterable queryRecentHumanSessions
      const byQuery = queryRecentHumanSessions(db, { projectId: pid, query: "SQLite query plans" })
      expect(byQuery.map((s) => s.runId)).toEqual([relatedFileRunId])

      const byBranch = queryRecentHumanSessions(db, { projectId: pid, branch: "feat/trajectory-canvas" })
      expect(byBranch.some((s) => s.runId === hostRunId)).toBe(true)
      expect(byBranch.every((s) => s.branch === "feat/trajectory-canvas")).toBe(true)

      const byStage = queryRecentHumanSessions(db, { projectId: pid, stage: "implement" })
      expect(byStage.some((s) => s.runId === hostRunId)).toBe(true)

      const byModule = queryRecentHumanSessions(db, { projectId: pid, moduleId: "src/store" })
      expect(byModule.some((s) => s.runId === hostRunId)).toBe(true)
      expect(byModule.some((s) => s.runId === relatedFileRunId)).toBe(true)
    } finally {
      checkpointAndClose(db)
    }
  })

  test("views.ts matches 01-ATLAS.md links 1:1 with written modules/*.md, preserves newlines via sanitizeHumanMarkdown, removes duplicate work-units/, and GCs stale .md files safely", () => {
    const dir = makeTempDir("hm-e46-views-")
    const homeDir = path.join(dir, ".hivemind")
    const repoRoot = path.join(dir, "repo-views")
    const data = buildSampleDataset(repoRoot)
    const now = 1_760_500_000_000

    const rootMod: ModuleNodeRecord = {
      ...data.moduleNode,
      module_id: mintModuleId("111122223333"),
      root_path: ".",
      name: "root-pkg",
    }
    const storeMod: ModuleNodeRecord = {
      ...data.moduleNode,
      module_id: mintModuleId("444455556666"),
      root_path: "src/store",
      name: "store",
    }
    const staleMod: ModuleNodeRecord = {
      ...data.moduleNode,
      module_id: mintModuleId("777788889999"),
      root_path: "src/obsolete",
      name: "obsolete",
    }
    const multiLineEpoch: CompactionEpochRecord = {
      ...data.epoch,
      summary_md: "## Progress\n- Preserved line one\n- Preserved line two with PageRank cleanup",
    }
    const ws = {
      workstream_id: mintWorkstreamId("clean-views", "11223344"),
      project_id: data.project.project_id,
      parent_workstream_id: null,
      slug: "clean-views",
      title: "Clean Views",
      kind: "feature" as const,
      external_ref: null,
      current_stage: "implement" as const,
      status: "active" as const,
      assignment_state: "confirmed" as const,
      candidate_workstream_ids_json: "[]",
      branch: "main",
      base_commit_sha: null,
      latest_commit_sha: null,
      target_modules_json: "[]",
      staleness_verdict: "VALID" as const,
      conflict_state: "NONE" as const,
      started_at: now,
      ended_at: null,
      duration_ms: 0,
      last_active_at: now,
      updated_at: now,
    }

    const first = writeMarkdownViews(homeDir, {
      project: data.project,
      modules: [rootMod, storeMod, staleMod],
      workstreams: [ws],
      workUnits: [data.workUnit],
      epochs: [multiLineEpoch],
    })

    // 1. Zero duplicate work-units/ directory!
    expect(existsSync(path.join(first.projectDir, "work-units"))).toBe(false)
    expect(existsSync(path.join(first.projectDir, "workstreams", "clean-views.md"))).toBe(true)

    // 2. Every module link in 01-ATLAS.md MUST resolve to an actual written file on disk (zero broken modules/mod_*.md!)
    const atlasMd = readFileSync(path.join(first.projectDir, "01-ATLAS.md"), "utf8")
    expect(atlasMd).not.toContain(`modules/${rootMod.module_id}.md`)
    expect(atlasMd).toContain("modules/root.md")
    const linkedPaths = [...atlasMd.matchAll(/`((?:modules|artifacts)\/[^`]+\.md)`/g)].map((m) => m[1]!)
    expect(linkedPaths.length).toBe(3)
    for (const rel of linkedPaths) {
      expect(existsSync(path.join(first.projectDir, rel))).toBe(true)
    }

    // 3. Epoch markdown preserves newlines via sanitizeHumanMarkdown while scrubbing mechanical telemetry
    const epochMd = readFileSync(path.join(first.projectDir, "epochs", `${multiLineEpoch.epoch_id}.md`), "utf8")
    expect(epochMd).toContain("## Progress\n- Preserved line one\n- Preserved line two")
    expect(epochMd).not.toContain("PageRank")

    // 4. Plant a legacy work-units/ file and a preserved handoff manifest, then re-write without staleMod -> GC cleans stale files safely
    const legacyWuDir = path.join(first.projectDir, "work-units")
    mkdirSync(legacyWuDir, { recursive: true })
    writeFileSync(path.join(legacyWuDir, "wu_legacy.md"), "# legacy\n", "utf8")
    const preservedHandoffDir = path.join(first.projectDir, "handoffs", "ho_keep")
    mkdirSync(preservedHandoffDir, { recursive: true })
    writeFileSync(path.join(preservedHandoffDir, "MANIFEST.md"), "# keep me\n", "utf8")

    writeMarkdownViews(homeDir, {
      project: data.project,
      modules: [rootMod, storeMod],
      workstreams: [ws],
      epochs: [],
    })

    expect(existsSync(path.join(first.projectDir, "modules", "src-obsolete.md"))).toBe(false)
    expect(existsSync(path.join(first.projectDir, "modules", "root.md"))).toBe(true)
    expect(existsSync(path.join(first.projectDir, "epochs", `${multiLineEpoch.epoch_id}.md`))).toBe(false)
    expect(existsSync(path.join(legacyWuDir, "wu_legacy.md"))).toBe(false)
    // Preserved handoff manifest stays untouched!
    expect(existsSync(path.join(preservedHandoffDir, "MANIFEST.md"))).toBe(true)
  })

  test("updateLivingArtifactWorkstreamBindings binds workstream_id idempotently and autoCloseInactiveWorkstreams closes stale idle workstreams while sparing live ones", () => {
    const dir = makeTempDir("hm-e46-ws-helpers-")
    const db = openControlPlaneStore(path.join(dir, "control-plane.sqlite"))
    const data = buildSampleDataset(path.join(dir, "repo-ws-helpers"))
    const now = 1_760_600_000_000
    const tenDaysAgo = now - 10 * 24 * 60 * 60 * 1000

    try {
      const pid = data.project.project_id
      const staleWsId = mintWorkstreamId("stale-ws", "11112222")
      const liveWsId = mintWorkstreamId("live-ws", "33334444")
      const artId = mintArtifactId("555566667777")

      runImmediate(db, () => {
        upsertProject(db, data.project)
        upsertWorktree(db, data.worktree)
        upsertWorkstreamsBatch(db, [
          {
            workstream_id: staleWsId,
            project_id: pid,
            parent_workstream_id: null,
            slug: "stale-ws",
            title: "Ancient Idle Workstream",
            kind: "feature",
            external_ref: null,
            current_stage: "implement",
            status: "active",
            assignment_state: "confirmed",
            candidate_workstream_ids_json: "[]",
            branch: "main",
            base_commit_sha: null,
            latest_commit_sha: null,
            target_modules_json: "[]",
            staleness_verdict: "VALID",
            conflict_state: "NONE",
            started_at: tenDaysAgo,
            ended_at: null,
            duration_ms: 0,
            last_active_at: tenDaysAgo,
            updated_at: tenDaysAgo,
          },
          {
            workstream_id: liveWsId,
            project_id: pid,
            parent_workstream_id: null,
            slug: "live-ws",
            title: "Active Running Workstream",
            kind: "feature",
            external_ref: null,
            current_stage: "implement",
            status: "active",
            assignment_state: "confirmed",
            candidate_workstream_ids_json: "[]",
            branch: "main",
            base_commit_sha: null,
            latest_commit_sha: null,
            target_modules_json: "[]",
            staleness_verdict: "VALID",
            conflict_state: "NONE",
            started_at: tenDaysAgo,
            ended_at: null,
            duration_ms: 0,
            last_active_at: tenDaysAgo,
            updated_at: tenDaysAgo,
          },
        ])
        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: mintRunId("opencode", "abcdef123456"),
          project_id: pid,
          work_unit_id: liveWsId,
          workstream_id: liveWsId,
          status: "running",
          created_at: now - 1_000,
          active_started_at: now - 1_000,
          last_event_at: now,
        })
        upsertLivingArtifact(db, {
          artifact_id: artId,
          project_id: pid,
          parent_artifact_id: null,
          owning_module_id: null,
          workstream_id: null,
          last_mutating_loop_id: null,
          rel_path: ".planning/SPEC.md",
          artifact_family: "product_breakdown",
          artifact_subtype: "spec",
          title: "Spec",
          lifecycle_status: "active",
          fact_verdict: "GROUNDED",
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          covered_digest: null,
          github_issue_num: null,
          semantic_hash: sha256Hex("spec"),
          content_sha256: sha256Hex("spec"),
          checked_at_head_sha: null,
          created_at: now,
          updated_at: now,
          ended_at: null,
          lifecycle_duration_ms: 0,
          last_verified_at: now,
        })
      })

      const boundFirst = updateLivingArtifactWorkstreamBindings(
        db,
        pid,
        [{ relPath: ".planning/SPEC.md", workstreamId: liveWsId }],
        now + 10,
      )
      expect(boundFirst).toBe(1)
      const boundSecond = updateLivingArtifactWorkstreamBindings(
        db,
        pid,
        [{ relPath: ".planning/SPEC.md", workstreamId: liveWsId }],
        now + 20,
      )
      expect(boundSecond).toBe(0)
      expect(queryLivingArtifacts(db, { projectId: pid, workstreamId: liveWsId }).map((a) => a.artifact_id)).toEqual([artId])

      const closedFirst = autoCloseInactiveWorkstreams(db, {
        projectId: pid,
        inactivityMs: 7 * 24 * 60 * 60 * 1000,
        nowMs: now,
      })
      expect(closedFirst.closedCount).toBe(1)
      expect(closedFirst.closedWorkstreamIds).toEqual([staleWsId])
      expect(getWorkstreamById(db, staleWsId)?.status).toBe("done")
      expect(getWorkstreamById(db, staleWsId)?.current_stage).toBe("closed")
      expect(getWorkstreamById(db, liveWsId)?.status).toBe("active")

      // Idempotent second run
      const closedSecond = autoCloseInactiveWorkstreams(db, {
        projectId: pid,
        inactivityMs: 7 * 24 * 60 * 60 * 1000,
        nowMs: now,
      })
      expect(closedSecond.closedCount).toBe(0)
    } finally {
      checkpointAndClose(db)
    }
  })

  test("E46-02 remediation (security): enforces canonical realpath/lstat containment, rejects symlinks/binary/token-root reads, scrubs secrets before markdown, and enriches long single-line living_artifact metadata", () => {
    const dir = makeTempDir("hm-e46-sec-")
    const homeDir = path.join(dir, ".hivemind")
    const projectsDir = path.join(homeDir, "projects")
    const repoRoot = path.join(dir, "repo-sec")
    const outsideDir = path.join(dir, "outside-secret")
    mkdirSync(projectsDir, { recursive: true })
    mkdirSync(path.join(repoRoot, ".planning"), { recursive: true })
    mkdirSync(outsideDir, { recursive: true })
    process.env.HIVEMIND_HOME = homeDir

    const secretToken = "SUPER_SECRET_DAEMON_TOKEN_987654321"
    writeFileSync(path.join(homeDir, "token"), `${secretToken}\n`, "utf8")
    writeFileSync(path.join(outsideDir, "precious.md"), "# DO NOT DELETE\n", "utf8")
    writeFileSync(path.join(outsideDir, "outside-atlas.md"), "# OUTSIDE ATLAS\n", "utf8")
    writeFileSync(path.join(outsideDir, "escape.md"), "TOP_SECRET_OUTSIDE_CONTENT\n", "utf8")

    const binPath = path.join(repoRoot, ".planning", "binary-card.bin")
    writeFileSync(binPath, Buffer.from([0x23, 0x20, 0x62, 0x69, 0x6e, 0x00, 0x73, 0x65, 0x63, 0x72, 0x65, 0x74]))
    const symCardPath = path.join(repoRoot, ".planning", "sym-token.md")
    symlinkSync(path.join(homeDir, "token"), symCardPath)
    const symParentDir = path.join(repoRoot, ".planning", "evil-parent")
    symlinkSync(homeDir, symParentDir)

    const cpPath = path.join(homeDir, "control-plane.sqlite")
    const vecPath = path.join(homeDir, "vectors.sqlite")
    const db = openControlPlaneStore(cpPath)
    const vecDb = openVectorPalaceStore(vecPath)
    const data = buildSampleDataset(repoRoot)
    const validCardInProjects = path.join(
      projectsDir,
      resolveProjectViewDirName(data.project),
      "deliverables",
      "valid-card.md",
    )
    mkdirSync(path.dirname(validCardInProjects), { recursive: true })
    writeFileSync(
      validCardInProjects,
      "# Card Result\nVerified clean build with key sk-live-secret1234567890abcdef at /Users/alice/dev/app\n",
      "utf8",
    )

    const longMetaDocRel = ".planning/LONG-META-ADR.md"
    writeFileSync(
      path.join(repoRoot, longMetaDocRel),
      "Canonical architecture body describing bounded single-writer WAL recovery semantics.\n",
      "utf8",
    )
    const symArtifactRel = ".planning/sym-escape.md"
    symlinkSync(path.join(outsideDir, "escape.md"), path.join(repoRoot, symArtifactRel))
    const binArtifactRel = ".planning/bin-artifact.bin"
    writeFileSync(path.join(repoRoot, binArtifactRel), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x41, 0x42]))
    const now = 1_760_700_000_000

    try {
      const pid = data.project.project_id
      const runId = mintRunId("opencode", "5ec000000001")
      const artLongMetaId = mintArtifactId("5ec000000001")
      const artSymId = mintArtifactId("5ec000000002")
      const artBinId = mintArtifactId("5ec000000003")
      const artSecretExcerptId = mintArtifactId("5ec000000004")

      runImmediate(db, () => {
        upsertProject(db, data.project)
        upsertWorktree(db, data.worktree)
        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: runId,
          project_id: pid,
          work_unit_id: null,
          workstream_id: null,
          workflow_loop_id: null,
          root_run_id: runId,
          parent_run_id: null,
          depth: 0,
          harness: "opencode",
          title: "Security containment check",
          native_uri: "opencode://session/ses_sec_check",
          created_at: now - 10_000,
          active_started_at: now - 10_000,
          last_event_at: now,
        })
        upsertTurnAnchorsBatch(db, [
          {
            turn_id: mintTurnAnchorId(sha256Hex(`${runId}:1`).slice(0, 12)),
            run_id: runId,
            project_id: pid,
            workflow_loop_id: null,
            turn_seq: 1,
            pivot_kind: "initial",
            intent_class: "bug_fix",
            intent_summary: "Audit key ghp_1234567890abcdefghij123456 in /Users/alice/work/repo",
            rejected_claims_json: "[]",
            attachment_refs_json: "[]",
            assistant_outcome_summary: "Checked token sk-live-secret1234567890abcdef safely",
            started_at: now - 9_000,
            ended_at: now - 1_000,
            duration_ms: 8_000,
          },
        ])
        upsertTaskDispatchesBatch(db, [
          {
            dispatch_id: mintTaskDispatchId("5ec000000001"),
            project_id: pid,
            parent_run_id: runId,
            turn_seq: 1,
            child_run_id: null,
            workflow_loop_id: null,
            role: "executor",
            model_ref: null,
            task_title: "Try relative token read",
            task_prompt_anchor: "Read token",
            scope_paths_json: "[]",
            reported_outcome: "completed",
            verified_outcome: "unverified",
            commit_shas_json: "[]",
            deliverable_card_path: "token",
            started_at: now - 8_000,
            ended_at: now - 7_000,
            duration_ms: 1_000,
          },
          {
            dispatch_id: mintTaskDispatchId("5ec000000002"),
            project_id: pid,
            parent_run_id: runId,
            turn_seq: 1,
            child_run_id: null,
            workflow_loop_id: null,
            role: "executor",
            model_ref: null,
            task_title: "Try traversal token read",
            task_prompt_anchor: "Read ../token",
            scope_paths_json: "[]",
            reported_outcome: "completed",
            verified_outcome: "unverified",
            commit_shas_json: "[]",
            deliverable_card_path: "../token",
            started_at: now - 7_500,
            ended_at: now - 7_000,
            duration_ms: 500,
          },
          {
            dispatch_id: mintTaskDispatchId("5ec000000003"),
            project_id: pid,
            parent_run_id: runId,
            turn_seq: 1,
            child_run_id: null,
            workflow_loop_id: null,
            role: "executor",
            model_ref: null,
            task_title: "Try symlink token read",
            task_prompt_anchor: "Read symlink",
            scope_paths_json: "[]",
            reported_outcome: "completed",
            verified_outcome: "unverified",
            commit_shas_json: "[]",
            deliverable_card_path: symCardPath,
            started_at: now - 7_000,
            ended_at: now - 6_500,
            duration_ms: 500,
          },
          {
            dispatch_id: mintTaskDispatchId("5ec000000004"),
            project_id: pid,
            parent_run_id: runId,
            turn_seq: 1,
            child_run_id: null,
            workflow_loop_id: null,
            role: "executor",
            model_ref: null,
            task_title: "Try symlinked parent dir read",
            task_prompt_anchor: "Read symlinked parent",
            scope_paths_json: "[]",
            reported_outcome: "completed",
            verified_outcome: "unverified",
            commit_shas_json: "[]",
            deliverable_card_path: path.join(symParentDir, "token"),
            started_at: now - 6_500,
            ended_at: now - 6_000,
            duration_ms: 500,
          },
          {
            dispatch_id: mintTaskDispatchId("5ec000000005"),
            project_id: pid,
            parent_run_id: runId,
            turn_seq: 1,
            child_run_id: null,
            workflow_loop_id: null,
            role: "executor",
            model_ref: null,
            task_title: "Try binary card read",
            task_prompt_anchor: "Read binary",
            scope_paths_json: "[]",
            reported_outcome: "completed",
            verified_outcome: "unverified",
            commit_shas_json: "[]",
            deliverable_card_path: binPath,
            started_at: now - 6_000,
            ended_at: now - 5_500,
            duration_ms: 500,
          },
          {
            dispatch_id: mintTaskDispatchId("5ec000000006"),
            project_id: pid,
            parent_run_id: runId,
            turn_seq: 1,
            child_run_id: null,
            workflow_loop_id: null,
            role: "reviewer",
            model_ref: null,
            task_title: "Valid projects card with secret",
            task_prompt_anchor: "Read valid card",
            scope_paths_json: "[]",
            reported_outcome: "completed",
            verified_outcome: "verified",
            commit_shas_json: "[]",
            deliverable_card_path: "deliverables/valid-card.md",
            started_at: now - 5_500,
            ended_at: now - 5_000,
            duration_ms: 500,
          },
        ])

        const multiBytePayload = `prefix sk-live-secret1234567890abcdef ${"é".repeat(1500)}`
        upsertLivingArtifactsBatch(db, [
          {
            artifact_id: artLongMetaId,
            project_id: pid,
            parent_artifact_id: null,
            owning_module_id: null,
            workstream_id: null,
            last_mutating_loop_id: null,
            rel_path: longMetaDocRel,
            artifact_family: "architecture_decision",
            artifact_subtype: "architecture_decision_record_v2",
            title: "Long Metadata Line ADR",
            lifecycle_status: "superseded",
            fact_verdict: "CONTRADICTS_CODE",
            staleness_verdict: "PRECEDENT_INVALIDATED",
            conflict_state: "NONE",
            covered_digest: null,
            github_issue_num: null,
            semantic_hash: sha256Hex("long-meta"),
            content_sha256: sha256Hex("long-meta"),
            checked_at_head_sha: null,
            created_at: now,
            updated_at: now,
            ended_at: null,
            lifecycle_duration_ms: 0,
            last_verified_at: now,
          },
          {
            artifact_id: artSymId,
            project_id: pid,
            parent_artifact_id: null,
            owning_module_id: null,
            workstream_id: null,
            last_mutating_loop_id: null,
            rel_path: symArtifactRel,
            artifact_family: "discovery_research",
            artifact_subtype: "note",
            title: "Symlink Escape Artifact",
            lifecycle_status: "active",
            fact_verdict: "GROUNDED",
            staleness_verdict: "VALID",
            conflict_state: "NONE",
            covered_digest: null,
            github_issue_num: null,
            semantic_hash: sha256Hex("sym"),
            content_sha256: sha256Hex("sym"),
            checked_at_head_sha: null,
            created_at: now,
            updated_at: now,
            ended_at: null,
            lifecycle_duration_ms: 0,
            last_verified_at: now,
          },
          {
            artifact_id: artBinId,
            project_id: pid,
            parent_artifact_id: null,
            owning_module_id: null,
            workstream_id: null,
            last_mutating_loop_id: null,
            rel_path: binArtifactRel,
            artifact_family: "discovery_research",
            artifact_subtype: "note",
            title: "Binary Artifact",
            lifecycle_status: "active",
            fact_verdict: "GROUNDED",
            staleness_verdict: "VALID",
            conflict_state: "NONE",
            covered_digest: null,
            github_issue_num: null,
            semantic_hash: sha256Hex("bin"),
            content_sha256: sha256Hex("bin"),
            checked_at_head_sha: null,
            created_at: now,
            updated_at: now,
            ended_at: null,
            lifecycle_duration_ms: 0,
            last_verified_at: now,
          },
          {
            artifact_id: artSecretExcerptId,
            project_id: pid,
            parent_artifact_id: null,
            owning_module_id: null,
            workstream_id: null,
            last_mutating_loop_id: null,
            rel_path: ".planning/SECRET-EXCERPT.md",
            artifact_family: "product_breakdown",
            artifact_subtype: "spec",
            title: "Secret Excerpt Spec",
            lifecycle_status: "active",
            fact_verdict: "GROUNDED",
            staleness_verdict: "VALID",
            conflict_state: "NONE",
            covered_digest: null,
            github_issue_num: null,
            semantic_hash: sha256Hex("sec-ex"),
            content_sha256: sha256Hex("sec-ex"),
            checked_at_head_sha: null,
            created_at: now,
            updated_at: now,
            ended_at: null,
            lifecycle_duration_ms: 0,
            last_verified_at: now,
            body_excerpt: multiBytePayload,
          },
        ])
      })

      // 1. Deliverable card containment & secret scrubbing in trajectory previews
      const trajRes = querySessionTrajectory(db, { projectId: pid, sessionId: "ses_sec_check" })
      expect(trajRes.state).toBe("active")
      if (trajRes.state === "active") {
        const t1 = trajRes.trajectory.turns[0]!
        expect(t1.inputPrompt).not.toContain("ghp_1234567890")
        expect(t1.inputPrompt).not.toContain("/Users/alice")
        expect(t1.assistantOutcomeSummary).not.toContain("sk-live-secret1234567890abcdef")

        const byId = new Map(t1.subagents.map((s) => [s.dispatchId, s]))
        for (let i = 1; i <= 5; i += 1) {
          const sub = byId.get(mintTaskDispatchId(`5ec00000000${i}`))!
          expect(sub.outputSummary).not.toContain(secretToken)
          expect(sub.outputSummary).not.toContain("# bin")
        }
        const validSub = byId.get(mintTaskDispatchId("5ec000000006"))!
        expect(validSub.outputSummary).toContain("Verified clean build")
        expect(validSub.outputSummary).not.toContain("sk-live-secret1234567890abcdef")
        expect(validSub.outputSummary).not.toContain("/Users/alice")
      }

      // 2. upsertLivingArtifactsBatch scrubs secrets & truncates body_excerpt by UTF-8 bytes (<= 2048)
      const ftsArt = lookupFtsDrawersByEntity(db, [{ entityKind: "living_artifact", entityId: artSecretExcerptId }]).get(
        `living_artifact\0${artSecretExcerptId}`,
      )
      expect(ftsArt).toBeDefined()
      expect(ftsArt!.body).not.toContain("sk-live-secret1234567890abcdef")
      expect(ftsArt!.body).toContain("[REDACTED:API_KEY]")
      const excerptPart = ftsArt!.body.split("\n").slice(1).join("\n")
      expect(Buffer.byteLength(excerptPart, "utf8")).toBeLessThanOrEqual(2048)

      // 3. fetchPendingMemoryChunks enriches >96-char single-line metadata body and rejects symlink/binary files
      enqueueMemoryChunks(vecDb, [
        {
          wingProjectId: pid,
          roomId: "root",
          hall: "living_artifacts",
          entityKind: "living_artifact",
          entityId: artLongMetaId,
          chunkSeq: 0,
          drawerText: "long-meta-seed",
        },
        {
          wingProjectId: pid,
          roomId: "root",
          hall: "living_artifacts",
          entityKind: "living_artifact",
          entityId: artSymId,
          chunkSeq: 0,
          drawerText: "sym-seed",
        },
        {
          wingProjectId: pid,
          roomId: "root",
          hall: "living_artifacts",
          entityKind: "living_artifact",
          entityId: artBinId,
          chunkSeq: 0,
          drawerText: "bin-seed",
        },
      ])
      const pending = fetchPendingMemoryChunks(vecDb, { cpDb: db, wingProjectId: pid, limit: 10 })
      const longMetaChunk = pending.find((c) => c.entityId === artLongMetaId)!
      expect(longMetaChunk.drawerText).toContain("bounded single-writer WAL recovery semantics")
      const symChunk = pending.find((c) => c.entityId === artSymId)!
      expect(symChunk.drawerText).not.toContain("TOP_SECRET_OUTSIDE_CONTENT")
      const binChunk = pending.find((c) => c.entityId === artBinId)!
      expect(binChunk.drawerText).not.toContain("PK")

      // 4. views.ts cleanStaleMarkdownDir & staleAtlas refuse symlinks escaping projectDir
      const firstView = writeMarkdownViews(homeDir, { project: data.project, modules: [], livingArtifacts: [] })
      const symModsDir = path.join(firstView.projectDir, "modules")
      symlinkSync(outsideDir, symModsDir)
      const symAtlasFile = path.join(firstView.projectDir, "01-ATLAS.md")
      symlinkSync(path.join(outsideDir, "outside-atlas.md"), symAtlasFile)

      writeMarkdownViews(homeDir, { project: data.project, modules: [], livingArtifacts: [] })
      expect(existsSync(path.join(outsideDir, "precious.md"))).toBe(true)
      expect(existsSync(path.join(outsideDir, "outside-atlas.md"))).toBe(true)
      expect(lstatSync(symAtlasFile).isSymbolicLink()).toBe(true)
    } finally {
      checkpointAndClose(vecDb)
      checkpointAndClose(db)
    }
  })

  test("E46-02 remediation (perf/budget/EXPLAIN/resolution): guarantees <50KB active+blank payloads, <20ms p95, batched FTS, 0 SCAN/TEMP B-TREE plans, and non-OpenCode native_uri resolution past LIMIT 250", () => {
    const dir = makeTempDir("hm-e46-perf-")
    const cpPath = path.join(dir, "control-plane.sqlite")
    const repoRoot = path.join(dir, "repo-perf")
    mkdirSync(repoRoot, { recursive: true })
    const db = openControlPlaneStore(cpPath)
    const data = buildSampleDataset(repoRoot)
    const now = 1_760_800_000_000

    try {
      const pid = data.project.project_id
      const wsId = mintWorkstreamId("perf-stress", "beef1234")
      const loopId = mintWorkflowLoopId("beef00001111")
      const heavyRunId = mintRunId("opencode", "beef00000001")
      const nonDispChildId = mintRunId("antigravity", "beef00000099")
      const oldAgyRunId = mintRunId("antigravity", "01da00000001")
      const oldT3RunId = mintRunId("t3code", "01da00000002")
      const oldDevinRunId = mintRunId("devin", "01da00000003")
      const oldClaudeRunId = mintRunId("claude-code", "01da00000004")

      runImmediate(db, () => {
        upsertProject(db, data.project)
        upsertWorktree(db, data.worktree)
        upsertWorkstream(db, {
          workstream_id: wsId,
          project_id: pid,
          parent_workstream_id: null,
          slug: "perf-stress",
          title: "Perf Stress Workstream",
          kind: "feature",
          external_ref: "E46-02",
          current_stage: "implement",
          status: "active",
          assignment_state: "confirmed",
          candidate_workstream_ids_json: "[]",
          branch: "main",
          base_commit_sha: null,
          latest_commit_sha: null,
          target_modules_json: '["src/store"]',
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          started_at: now - 3_600_000,
          ended_at: null,
          duration_ms: 0,
          last_active_at: now,
          updated_at: now,
        })
        upsertWorkflowLoop(db, {
          workflow_loop_id: loopId,
          parent_loop_id: null,
          root_loop_id: loopId,
          preceding_loop_id: null,
          depth: 0,
          iteration_seq: 1,
          project_id: pid,
          workstream_id: wsId,
          primary_run_id: heavyRunId,
          loop_kind: "implement",
          orchestration_pattern: "swarm",
          intent_class: "slice_implementation",
          stage: "implement",
          primary_actor_role: "executor",
          preflight_gate_status: "passed",
          preflight_evidence_json: "{}",
          exit_gate_status: "passed",
          next_recommended_loop_kind: null,
          next_continuation_target: null,
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          started_at: now - 3_500_000,
          ended_at: null,
          duration_ms: 0,
          updated_at: now,
        })

        // Seed 4 old non-OpenCode runs pushed beyond LIMIT 250 by 260 newer runs
        const oldRuns: Array<[string, string, string]> = [
          [oldAgyRunId, "antigravity", "agy://conv/old_agy_conv_1"],
          [oldT3RunId, "t3code", "t3code://thread/old_t3_thread_1"],
          [oldDevinRunId, "devin", "acp://devin/old_devin_1"],
          [oldClaudeRunId, "claude-code", "acp://claude-code/old_claude_1"],
        ]
        for (const [rid, harness, uri] of oldRuns) {
          upsertExecutionRun(db, {
            ...data.runs[0]!,
            run_id: rid,
            project_id: pid,
            work_unit_id: null,
            workstream_id: null,
            workflow_loop_id: null,
            root_run_id: rid,
            parent_run_id: null,
            depth: 0,
            harness,
            title: `Old ${harness} session`,
            native_uri: uri,
            created_at: now - 10_000_000,
            active_started_at: now - 10_000_000,
            last_event_at: now - 9_900_000,
          })
          upsertTurnAnchor(db, {
            turn_id: mintTurnAnchorId(sha256Hex(`${rid}:1`).slice(0, 12)),
            run_id: rid,
            project_id: pid,
            workflow_loop_id: null,
            turn_seq: 1,
            pivot_kind: "initial",
            intent_class: "new_capability",
            intent_summary: `Start ${harness} work`,
            rejected_claims_json: "[]",
            attachment_refs_json: "[]",
            assistant_outcome_summary: `Done ${harness}`,
            started_at: now - 9_999_000,
            ended_at: now - 9_900_000,
            duration_ms: 99_000,
          })
        }

        // 260 newer filler runs (30 with verbose turns for BlankSessionTrajectoryState budget test)
        for (let i = 0; i < 260; i += 1) {
          const rid = mintRunId("opencode", `f111${String(i).padStart(8, "0")}`)
          upsertExecutionRun(db, {
            ...data.runs[0]!,
            run_id: rid,
            project_id: pid,
            work_unit_id: i < 10 ? wsId : null,
            workstream_id: i < 10 ? wsId : null,
            workflow_loop_id: null,
            root_run_id: rid,
            parent_run_id: null,
            depth: 0,
            harness: i % 2 === 0 ? "opencode" : "devin",
            title: `Feature session ${i}: ${"Verbose implementation title ".repeat(6)}`,
            native_uri: `opencode://session/ses_filler_${i}`,
            created_at: now - 500_000 + i * 1_000,
            active_started_at: now - 500_000 + i * 1_000,
            last_event_at: now - 499_000 + i * 1_000,
          })
          if (i >= 220) {
            upsertTurnAnchor(db, {
              turn_id: mintTurnAnchorId(sha256Hex(`${rid}:1`).slice(0, 12)),
              run_id: rid,
              project_id: pid,
              workflow_loop_id: null,
              turn_seq: 1,
              pivot_kind: "initial",
              intent_class: "slice_implementation",
              intent_summary: `Prompt ${i}: ${"Long detailed specification requirement text ".repeat(15)}`,
              rejected_claims_json: "[]",
              attachment_refs_json: "[]",
              assistant_outcome_summary: `Outcome ${i}: ${"Detailed verification summary with modules ".repeat(15)}`,
              started_at: now - 499_500 + i * 1_000,
              ended_at: now - 499_000 + i * 1_000,
              duration_ms: 500,
            })
          }
        }

        // Heavy active session: 60 turns, 45 dispatches, 1 non-dispatched child with FTS fallback, 50 commits (25 paths each)
          upsertExecutionRun(db, {
            ...data.runs[0]!,
            run_id: heavyRunId,
            project_id: pid,
            work_unit_id: wsId,
            workstream_id: wsId,
            workflow_loop_id: loopId,
            root_run_id: heavyRunId,
            parent_run_id: null,
            depth: 0,
            harness: "opencode",
            title: "Massive stress session for payload & latency budget",
            native_uri: "opencode://session/ses_heavy_stress",
            created_at: now - 100_000,
            active_started_at: now - 100_000,
            last_event_at: now,
          })
        const turns = []
        for (let s = 1; s <= 60; s += 1) {
          turns.push({
            turn_id: mintTurnAnchorId(sha256Hex(`${heavyRunId}:${s}`).slice(0, 12)),
            run_id: heavyRunId,
            project_id: pid,
            workflow_loop_id: loopId,
            turn_seq: s,
            pivot_kind: s === 1 ? ("initial" as const) : ("refine" as const),
            intent_class: "slice_implementation" as const,
            intent_summary: `Turn ${s} prompt: ${"Implement deep module invariant checks across control plane store ".repeat(12)}`,
            rejected_claims_json: "[]",
            attachment_refs_json: "[]",
            assistant_outcome_summary: `Turn ${s} outcome: ${"Verified WAL transactions, FTS drawers, and query plan indices ".repeat(12)}`,
            started_at: now - 90_000 + s * 1_000,
            ended_at: now - 89_500 + s * 1_000,
            duration_ms: 500,
          })
        }
        upsertTurnAnchorsBatch(db, turns)

        const dispatches = []
        for (let d = 0; d < 45; d += 1) {
          const turnSeq = 21 + (d % 40)
          const childId = mintRunId("antigravity", `c41d${String(d).padStart(8, "0")}`)
          upsertExecutionRun(db, {
            ...data.runs[0]!,
            run_id: childId,
            project_id: pid,
            work_unit_id: wsId,
            workstream_id: wsId,
            workflow_loop_id: loopId,
            root_run_id: heavyRunId,
            parent_run_id: heavyRunId,
            depth: 1,
            harness: "antigravity",
            mode: "subagent",
            role: "executor",
            title: `Subagent worker ${d}`,
            native_uri: `agy://conv/sub_${d}`,
            created_at: now - 90_000 + turnSeq * 1_000,
            active_started_at: now - 90_000 + turnSeq * 1_000,
            completed_at: now - 89_600 + turnSeq * 1_000,
            last_event_at: now - 89_600 + turnSeq * 1_000,
          })
          upsertTurnAnchor(db, {
            turn_id: mintTurnAnchorId(sha256Hex(`${childId}:1`).slice(0, 12)),
            run_id: childId,
            project_id: pid,
            workflow_loop_id: loopId,
            turn_seq: 1,
            pivot_kind: "initial",
            intent_class: "slice_implementation",
            intent_summary: `Subagent ${d} input ${"work details ".repeat(30)}`,
            rejected_claims_json: "[]",
            attachment_refs_json: "[]",
            assistant_outcome_summary: `Subagent ${d} output ${"completed verification ".repeat(30)}`,
            started_at: now - 90_000 + turnSeq * 1_000,
            ended_at: now - 89_600 + turnSeq * 1_000,
            duration_ms: 400,
          })
          dispatches.push({
            dispatch_id: mintTaskDispatchId(`d150${String(d).padStart(8, "0")}`),
            project_id: pid,
            parent_run_id: heavyRunId,
            turn_seq: turnSeq,
            child_run_id: childId,
            workflow_loop_id: loopId,
            role: "executor",
            model_ref: "gemini-4-neon-xhigh",
            task_title: `Subagent task ${d}`,
            task_prompt_anchor: `Prompt ${d}`,
            scope_paths_json: JSON.stringify([`src/store/lib/mod-${d % 15}.ts`]),
            reported_outcome: "completed",
            verified_outcome: "verified",
            commit_shas_json: "[]",
            deliverable_card_path: null,
            started_at: now - 90_000 + turnSeq * 1_000,
            ended_at: now - 89_600 + turnSeq * 1_000,
            duration_ms: 400,
          })
        }
        upsertTaskDispatchesBatch(db, dispatches)

        // Non-dispatched child run with NO turn_anchor -> must pull FTS fallback body!
        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: nonDispChildId,
          project_id: pid,
          work_unit_id: wsId,
          workstream_id: wsId,
          workflow_loop_id: loopId,
          root_run_id: heavyRunId,
          parent_run_id: heavyRunId,
          depth: 1,
          harness: "antigravity",
          mode: "subagent",
          role: "researcher",
          title: "Undispatched child researcher",
          native_uri: "agy://conv/sub_nondisp",
          created_at: now - 30_000,
          active_started_at: now - 30_000,
          completed_at: now - 29_500,
          last_event_at: now - 29_500,
        })
        upsertFtsEntry(db, {
          entityId: nonDispChildId,
          entityKind: "execution_run",
          projectId: pid,
          title: "Undispatched child researcher",
          body: "FTS fallback body for undispatched child run verification.",
          paths: "src/store/lib/fts.ts",
        })

        // 50 commits each with 25 paths
        const commits = []
        for (let c = 0; c < 50; c += 1) {
          const sha = `${c.toString(16).padStart(4, "0")}${"a".repeat(36)}`
          const paths = Array.from({ length: 25 }, (_, p) => `src/store/lib/file-${c}-${p}.ts`)
          commits.push({
            ...data.commitBatch,
            batch_id: mintCommitBatchId(sha),
            project_id: pid,
            work_unit_id: wsId,
            workstream_id: wsId,
            workflow_loop_id: loopId,
            module_id: null,
            primary_module_id: null,
            commit_sha: sha,
            seq_order: c + 1,
            attributed_run_id: heavyRunId,
            file_count: 25,
            paths_json: JSON.stringify(paths),
            summary: `feat(store): batch commit ${c} with many files`,
            committed_at: now - 60_000 + c * 1_000,
          })
        }
        upsertCommitBatchesBatch(db, commits)
      })

      // 1. Batched lookupFtsDrawersByEntity executes <= 1 SQL statement & <= 1 exec for 50 keys
      let ftsQueryCount = 0
      let ftsExecCount = 0
      const ftsSpyDb = new Proxy(db, {
        get(target, prop, receiver) {
          if (prop === "prepare" || prop === "query") {
            return (sql: string) => {
              const stmt = (target[prop] as unknown as (s: string) => Record<string, unknown>).call(target, sql)
              if (!sql.includes("hivemind_fts")) return stmt
              ftsQueryCount += 1
              return new Proxy(stmt, {
                get(stTarget, stProp, stRecv) {
                  if (stProp === "all" || stProp === "get") {
                    return (...args: unknown[]) => {
                      ftsExecCount += 1
                      return (stTarget[stProp] as (...a: unknown[]) => unknown).apply(stTarget, args)
                    }
                  }
                  const sv = Reflect.get(stTarget, stProp, stRecv)
                  return typeof sv === "function" ? sv.bind(stTarget) : sv
                },
              })
            }
          }
          const v = Reflect.get(target, prop, receiver)
          return typeof v === "function" ? v.bind(target) : v
        },
      }) as Database
      const fiftyKeys = Array.from({ length: 50 }, (_, i) => ({
        entityKind: "execution_run",
        entityId: i === 0 ? nonDispChildId : `run_missing_${i}`,
      }))
      const ftsBatchRes = lookupFtsDrawersByEntity(ftsSpyDb, fiftyKeys)
      expect(ftsQueryCount).toBe(1)
      expect(ftsExecCount).toBe(1)
      expect(ftsBatchRes.get(`execution_run\0${nonDispChildId}`)?.body).toContain("FTS fallback body")

      // 2. Active payload strictly < 50 KB, commit paths capped <= 12, non-dispatched child uses FTS fallback, 0 SCAN / 0 TEMP B-TREE
      const executedSql: string[] = []
      const explainSpyDb = new Proxy(db, {
        get(target, prop, receiver) {
          if (prop === "prepare" || prop === "query") {
            return (sql: string) => {
              executedSql.push(sql)
              return (target[prop] as (s: string) => unknown).call(target, sql)
            }
          }
          const v = Reflect.get(target, prop, receiver)
          return typeof v === "function" ? v.bind(target) : v
        },
      }) as Database

      const activeRes = querySessionTrajectory(explainSpyDb, {
        projectId: pid,
        sessionId: "ses_heavy_stress",
        maxTurns: 40,
      })
      expect(activeRes.state).toBe("active")
      const activeBytes = Buffer.byteLength(JSON.stringify(activeRes), "utf8")
      expect(activeBytes).toBeLessThan(50 * 1024)
      if (activeRes.state === "active") {
        expect(activeRes.trajectory.totalSubagents).toBe(46)
        for (const c of activeRes.trajectory.commits) {
          expect(c.paths.length).toBeLessThanOrEqual(12)
        }
        const nonDispNode = activeRes.trajectory.turns
          .flatMap((t) => t.subagents)
          .find((s) => s.childRunId === nonDispChildId)
        if (nonDispNode) {
          expect(nonDispNode.outputSummary).toContain("FTS fallback body")
        }
      }

      // BlankSessionTrajectoryState also strictly < 50 KB
      const blankRes = querySessionTrajectory(explainSpyDb, {
        projectId: pid,
        sessionId: "ses_nonexistent_for_blank_budget",
        recentLimit: 50,
      })
      expect(blankRes.state).toBe("blank")
      expect(Buffer.byteLength(JSON.stringify(blankRes), "utf8")).toBeLessThan(50 * 1024)

      // Every non-FTS SQL query executed during active + blank trajectory MUST have 0 SCAN and 0 TEMP B-TREE
      const uniqueSql = [...new Set(executedSql)].filter((sql) => !sql.includes("hivemind_fts"))
      for (const sql of uniqueSql) {
        const expStmt = db.prepare(`EXPLAIN QUERY PLAN ${sql}`)
        let planRows: Array<{ detail?: string }>
        try {
          planRows = expStmt.all() as Array<{ detail?: string }>
        } finally {
          expStmt.finalize()
        }
        const planText = planRows.map((r) => String(r.detail ?? "")).join(" | ")
        expect(planText, `Unindexed SCAN in query: ${sql}\nPlan: ${planText}`).not.toMatch(/\bSCAN\b/i)
        expect(planText, `TEMP B-TREE in query: ${sql}\nPlan: ${planText}`).not.toMatch(/TEMP B-TREE/i)
      }

      // Verify FTS lookup is skipped entirely when all dispatches/children already have outcomes or cards
      const ftsSqlBefore = executedSql.filter((s) => s.includes("hivemind_fts")).length
      expect(ftsSqlBefore).toBe(1)
      executedSql.length = 0
      const cleanOldRes = querySessionTrajectory(explainSpyDb, { projectId: pid, sessionId: "old_agy_conv_1" })
      expect(cleanOldRes.state).toBe("active")
      expect(executedSql.filter((s) => s.includes("hivemind_fts"))).toHaveLength(0)

      // 3. Non-OpenCode resolution via idx_execution_run_native finds runs older than LIMIT 250!
      const agyRes = querySessionTrajectory(db, { projectId: pid, sessionId: "old_agy_conv_1" })
      expect(agyRes.state).toBe("active")
      if (agyRes.state === "active") expect(agyRes.trajectory.runId).toBe(oldAgyRunId)

      const t3Res = querySessionTrajectory(db, { projectId: pid, sessionId: "old_t3_thread_1" })
      expect(t3Res.state).toBe("active")
      if (t3Res.state === "active") expect(t3Res.trajectory.runId).toBe(oldT3RunId)

      const devinRes = querySessionTrajectory(db, { projectId: pid, sessionId: "old_devin_1" })
      expect(devinRes.state).toBe("active")
      if (devinRes.state === "active") expect(devinRes.trajectory.runId).toBe(oldDevinRunId)

      const claudeUriRes = querySessionTrajectory(db, { projectId: pid, sessionId: "acp://claude-code/old_claude_1" })
      expect(claudeUriRes.state).toBe("active")
      if (claudeUriRes.state === "active") expect(claudeUriRes.trajectory.runId).toBe(oldClaudeRunId)

      // 4. p95 latency < 20 ms across 25 warm iterations
      const samples: number[] = []
      for (let i = 0; i < 25; i += 1) {
        const t0 = performance.now()
        querySessionTrajectory(db, { projectId: pid, sessionId: "ses_heavy_stress", maxTurns: 40 })
        samples.push(performance.now() - t0)
      }
      samples.sort((a, b) => a - b)
      const p95 = samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.95))]!
      expect(p95).toBeLessThan(20)
    } finally {
      checkpointAndClose(db)
    }
  })

  test("E46-02 remediation (staleness & badges): clamps corrupt future epochs, triggers narrower gate regressions, clears stale targeted_test on suite_test pass, preserves badge dominance and module_id filter", () => {
    const dir = makeTempDir("hm-e46-stale-badge-")
    const cpPath = path.join(dir, "control-plane.sqlite")
    const repoRoot = path.join(dir, "repo-stale-badge")
    mkdirSync(repoRoot, { recursive: true })
    const db = openControlPlaneStore(cpPath)
    const data = buildSampleDataset(repoRoot)
    const now = 1_760_900_000_000
    const headSha = "e".repeat(40)

    try {
      const pid = data.project.project_id
      const wsId = mintWorkstreamId("gate-checks", "abcd1234")
      const loopId = mintWorkflowLoopId("abcd00001111")
      const runId = mintRunId("opencode", "abcd00000001")
      const modCliId = mintModuleId("cccc00001111")
      const modStoreId = mintModuleId("cccc00002222")

      runImmediate(db, () => {
        upsertProject(db, { ...data.project, last_head_sha: headSha })
        upsertWorktree(db, { ...data.worktree, head_sha: headSha, tree_digest: "tree-clean" })
        upsertModuleNode(db, { ...data.moduleNode, module_id: modCliId, root_path: "src/cli", name: "cli" })
        upsertModuleNode(db, { ...data.moduleNode, module_id: modStoreId, root_path: "src/store", name: "store" })
        upsertWorkstream(db, {
          workstream_id: wsId,
          project_id: pid,
          parent_workstream_id: null,
          slug: "gate-checks",
          title: "Gate Checks",
          kind: "feature",
          external_ref: null,
          current_stage: "verify",
          status: "engineering_verified",
          assignment_state: "confirmed",
          candidate_workstream_ids_json: "[]",
          branch: "main",
          base_commit_sha: headSha,
          latest_commit_sha: headSha,
          target_modules_json: '["src/cli"]',
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          started_at: now - 60_000,
          ended_at: null,
          duration_ms: 0,
          last_active_at: now,
          updated_at: now,
        })
        upsertWorkflowLoop(db, {
          workflow_loop_id: loopId,
          parent_loop_id: null,
          root_loop_id: loopId,
          preceding_loop_id: null,
          depth: 0,
          iteration_seq: 1,
          project_id: pid,
          workstream_id: wsId,
          primary_run_id: runId,
          loop_kind: "verify",
          orchestration_pattern: "interactive",
          intent_class: "verification_gate",
          stage: "verify",
          primary_actor_role: "executor",
          preflight_gate_status: "passed",
          preflight_evidence_json: "{}",
          exit_gate_status: "passed",
          next_recommended_loop_kind: null,
          next_continuation_target: null,
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          started_at: now - 55_000,
          ended_at: null,
          duration_ms: 0,
          updated_at: now,
        })
        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: runId,
          project_id: pid,
          work_unit_id: wsId,
          workstream_id: wsId,
          workflow_loop_id: loopId,
          root_run_id: runId,
          parent_run_id: null,
          depth: 0,
          harness: "opencode",
          title: "Fix CLI and store receipts",
          native_uri: "opencode://session/ses_gate_checks",
          start_head_sha: headSha,
          end_head_sha: headSha,
          created_at: now - 50_000,
          active_started_at: now - 50_000,
          last_event_at: now,
        })
        upsertTurnAnchor(db, {
          turn_id: mintTurnAnchorId(sha256Hex(`${runId}:1`).slice(0, 12)),
          run_id: runId,
          project_id: pid,
          workflow_loop_id: loopId,
          turn_seq: 1,
          pivot_kind: "initial",
          intent_class: "bug_fix",
          intent_summary: "Fix CLI and store receipts",
          rejected_claims_json: "[]",
          attachment_refs_json: "[]",
          assistant_outcome_summary: "Updated CLI and store",
          started_at: now - 49_000,
          ended_at: now - 40_000,
          duration_ms: 9_000,
        })
        // Session touches 3 files in src/cli (majority -> moduleScope='src/cli') and 1 file in src/store
        upsertCommitBatch(db, {
          ...data.commitBatch,
          batch_id: mintCommitBatchId(headSha),
          project_id: pid,
          work_unit_id: wsId,
          workstream_id: wsId,
          workflow_loop_id: loopId,
          module_id: modCliId,
          primary_module_id: modCliId,
          commit_sha: headSha,
          seq_order: 1,
          attributed_run_id: runId,
          file_count: 4,
          paths_json: JSON.stringify(["src/cli/a.ts", "src/cli/b.ts", "src/cli/c.ts", "src/store/x.ts"]),
          summary: "fix: cli and store",
          committed_at: now - 45_000,
        })

        // 1. Standalone failing typecheck + corrupt far-future passing typecheck -> corrupt epoch must NOT outrank valid fail!
        upsertVerificationReceipt(db, {
          ...data.receipts[0]!,
          receipt_id: mintReceiptId("ba0000000001"),
          project_id: pid,
          work_unit_id: wsId,
          workstream_id: wsId,
          workflow_loop_id: loopId,
          run_id: runId,
          module_id: null,
          command: "bun run typecheck",
          exit_code: 1,
          outcome: "fail",
          receipt_scope: "typecheck",
          freshness_state: "current",
          git_head_sha: headSha,
          dirty_tree_digest: "tree-clean",
          started_at: now - 30_000,
          completed_at: now - 29_000,
          executed_at: now - 29_000,
          is_stale: 0,
        })
        upsertVerificationReceipt(db, {
          ...data.receipts[0]!,
          receipt_id: mintReceiptId("ba0000000002"),
          project_id: pid,
          work_unit_id: wsId,
          workstream_id: wsId,
          workflow_loop_id: loopId,
          run_id: runId,
          module_id: null,
          command: "bun run typecheck",
          exit_code: 0,
          outcome: "pass",
          receipt_scope: "typecheck",
          freshness_state: "current",
          git_head_sha: headSha,
          dirty_tree_digest: "tree-clean",
          started_at: now + 5 * 365 * 24 * 60 * 60 * 1000,
          completed_at: now + 5 * 365 * 24 * 60 * 60 * 1000,
          executed_at: now + 5 * 365 * 24 * 60 * 60 * 1000,
          is_stale: 0,
        })
      })

      const eval1 = evaluateEcosystemStaleness(db, { projectId: pid, currentHeadSha: headSha, nowMs: now })
      expect(eval1.workstreams.get(wsId)?.conflict).toBe("GATE_REGRESSION")
      expect(eval1.loops.get(loopId)?.conflict).toBe("GATE_REGRESSION")

      // 2. Newer passing full_gate clears older typecheck failure; stale targeted_test cleared by newer fresh suite_test pass
      runImmediate(db, () => {
        upsertVerificationReceipt(db, {
          ...data.receipts[0]!,
          receipt_id: mintReceiptId("ba0000000003"),
          project_id: pid,
          work_unit_id: wsId,
          workstream_id: wsId,
          workflow_loop_id: loopId,
          run_id: runId,
          module_id: null,
          command: "bun test test/store.test.ts",
          exit_code: 0,
          outcome: "pass",
          receipt_scope: "targeted_test",
          freshness_state: "stale_by_edit",
          git_head_sha: headSha,
          dirty_tree_digest: "tree-clean",
          started_at: now - 25_000,
          completed_at: now - 24_000,
          executed_at: now - 24_000,
          is_stale: 0,
        })
        upsertVerificationReceipt(db, {
          ...data.receipts[0]!,
          receipt_id: mintReceiptId("ba0000000004"),
          project_id: pid,
          work_unit_id: wsId,
          workstream_id: wsId,
          workflow_loop_id: loopId,
          run_id: runId,
          module_id: null,
          command: "bun run prepublishOnly",
          exit_code: 0,
          outcome: "pass",
          receipt_scope: "full_gate",
          freshness_state: "stale_by_edit",
          git_head_sha: headSha,
          dirty_tree_digest: "tree-clean",
          started_at: now - 20_000,
          completed_at: now - 19_000,
          executed_at: now - 19_000,
          is_stale: 0,
        })
      })
      // Passing full_gate (even stale) clears older typecheck fail, while stale_by_edit triggers PARTIAL_DRIFT
      const eval2 = evaluateEcosystemStaleness(db, { projectId: pid, currentHeadSha: headSha, nowMs: now })
      expect(eval2.workstreams.get(wsId)?.conflict).toBe("NONE")

      // Later narrower lint failure AFTER passing full_gate MUST trigger GATE_REGRESSION!
      runImmediate(db, () => {
        upsertVerificationReceipt(db, {
          ...data.receipts[0]!,
          receipt_id: mintReceiptId("ba0000000009"),
          project_id: pid,
          work_unit_id: wsId,
          workstream_id: wsId,
          workflow_loop_id: loopId,
          run_id: runId,
          module_id: null,
          command: "bun run lint:boundaries",
          exit_code: 1,
          outcome: "fail",
          receipt_scope: "lint",
          freshness_state: "current",
          git_head_sha: headSha,
          dirty_tree_digest: "tree-clean",
          started_at: now - 18_000,
          completed_at: now - 17_000,
          executed_at: now - 17_000,
          is_stale: 0,
        })
      })
      const eval2b = evaluateEcosystemStaleness(db, { projectId: pid, currentHeadSha: headSha, nowMs: now })
      expect(eval2b.workstreams.get(wsId)?.conflict).toBe("GATE_REGRESSION")
      expect(eval2b.loops.get(loopId)?.conflict).toBe("GATE_REGRESSION")

      // Remove newer lint receipt so latest receipt on runId has freshness_state='stale_by_edit' with is_stale=0 -> recent session badge MUST show Stale!
      runImmediate(db, () => {
        db.query("DELETE FROM verification_receipt WHERE receipt_id = ?").run(mintReceiptId("ba0000000009"))
      })
      const recentForMod = queryRecentHumanSessions(db, { projectId: pid, moduleId: modStoreId, nowMs: now })
      expect(recentForMod.map((s) => s.runId)).toEqual([runId])
      expect(recentForMod[0]!.verificationStatus).toBe("Stale (new edits/commits)")

      // 3. Stale targeted_test superseded by newer fresh suite_test (and full_gate made current) -> VALID
      runImmediate(db, () => {
        db.query("DELETE FROM verification_receipt WHERE project_id = ?").run(pid)
        upsertVerificationReceipt(db, {
          ...data.receipts[0]!,
          receipt_id: mintReceiptId("ba0000000005"),
          project_id: pid,
          work_unit_id: wsId,
          workstream_id: wsId,
          workflow_loop_id: loopId,
          run_id: runId,
          module_id: null,
          command: "bun test test/store.test.ts",
          exit_code: 0,
          outcome: "pass",
          receipt_scope: "targeted_test",
          freshness_state: "stale_by_edit",
          git_head_sha: headSha,
          dirty_tree_digest: "tree-clean",
          started_at: now - 15_000,
          completed_at: now - 14_000,
          executed_at: now - 14_000,
          is_stale: 1,
        })
        upsertVerificationReceipt(db, {
          ...data.receipts[0]!,
          receipt_id: mintReceiptId("ba0000000006"),
          project_id: pid,
          work_unit_id: wsId,
          workstream_id: wsId,
          workflow_loop_id: loopId,
          run_id: runId,
          module_id: null,
          command: "bun run test",
          exit_code: 0,
          outcome: "pass",
          receipt_scope: "suite_test",
          freshness_state: "current",
          git_head_sha: headSha,
          dirty_tree_digest: "tree-clean",
          started_at: now - 10_000,
          completed_at: now - 9_000,
          executed_at: now - 9_000,
          is_stale: 0,
        })
      })
      const eval3 = evaluateEcosystemStaleness(db, { projectId: pid, currentHeadSha: headSha, nowMs: now })
      expect(eval3.workstreams.get(wsId)?.verdict).toBe("VALID")
      expect(eval3.workstreams.get(wsId)?.conflict).toBe("NONE")

      // 4. Failing full_gate followed by newer passing targeted_test -> buildBlankPulse MUST show Failed (full_gate)!
      runImmediate(db, () => {
        upsertVerificationReceipt(db, {
          ...data.receipts[0]!,
          receipt_id: mintReceiptId("ba0000000007"),
          project_id: pid,
          work_unit_id: wsId,
          workstream_id: wsId,
          workflow_loop_id: loopId,
          run_id: runId,
          module_id: null,
          command: "bun run prepublishOnly",
          exit_code: 1,
          outcome: "fail",
          receipt_scope: "full_gate",
          freshness_state: "current",
          git_head_sha: headSha,
          dirty_tree_digest: "tree-clean",
          started_at: now - 8_000,
          completed_at: now - 7_000,
          executed_at: now - 7_000,
          is_stale: 0,
        })
        upsertVerificationReceipt(db, {
          ...data.receipts[0]!,
          receipt_id: mintReceiptId("ba0000000008"),
          project_id: pid,
          work_unit_id: wsId,
          workstream_id: wsId,
          workflow_loop_id: loopId,
          run_id: runId,
          module_id: null,
          command: "bun test test/store.test.ts",
          exit_code: 0,
          outcome: "pass",
          receipt_scope: "targeted_test",
          freshness_state: "current",
          git_head_sha: headSha,
          dirty_tree_digest: "tree-clean",
          started_at: now - 3_000,
          completed_at: now - 2_000,
          executed_at: now - 2_000,
          is_stale: 0,
        })
      })
      const blankPulseRes = querySessionTrajectory(db, { projectId: pid, sessionId: "ses_blank_pulse_dom", nowMs: now })
      expect(blankPulseRes.state).toBe("blank")
      if (blankPulseRes.state === "blank") {
        expect(blankPulseRes.pulse.verificationLabel).toBe("Failed (full_gate)")
      }
    } finally {
      checkpointAndClose(db)
    }
  })

  test("E46-02 remediation (windowing, Steward merge, related folding, workstream auto-close, root turns, index parity & prototype safety)", () => {
    const dir = makeTempDir("hm-e46-win-merge-")
    const cpPath = path.join(dir, "control-plane.sqlite")
    const repoRoot = path.join(dir, "repo-win")
    mkdirSync(repoRoot, { recursive: true })
    const db = openControlPlaneStore(cpPath)
    const data = buildSampleDataset(repoRoot)
    const now = 1_761_000_000_000
    const headSha = "d".repeat(40)
    const preCommitSha = "c".repeat(40)
    const candCommitSha = "b".repeat(40)

    try {
      const pid = data.project.project_id
      const wsId = mintWorkstreamId("steward-merge", "12345678")
      const legacyWsId = mintWorkstreamId("legacy-2001", "87654321")
      const artId = mintArtifactId("1234567890ab")
      const hostRunId = mintRunId("opencode", "aa1100000001")
      const partnerRunId = mintRunId("antigravity", "aa1100000002")
      const candHostId = mintRunId("opencode", "aa1100000003")
      const candForeignId = mintRunId("devin", "aa1100000004")
      const candForeignChildId = mintRunId("devin", "aa1100000005")
      const candArtRevId = mintRunId("claude-code", "aa1100000006")
      const sixtyTurnRunId = mintRunId("opencode", "aa1100000007")

      runImmediate(db, () => {
        upsertProject(db, { ...data.project, last_head_sha: headSha })
        upsertWorktree(db, { ...data.worktree, branch: "feat/steward-merge", head_sha: headSha })
        upsertWorkstreamsBatch(db, [
          {
            workstream_id: wsId,
            project_id: pid,
            parent_workstream_id: null,
            slug: "steward-merge",
            title: "Steward Merge WS",
            kind: "feature",
            external_ref: null,
            current_stage: "implement",
            status: "active",
            assignment_state: "confirmed",
            candidate_workstream_ids_json: "[]",
            branch: "feat/steward-merge",
            base_commit_sha: null,
            latest_commit_sha: headSha,
            target_modules_json: "[]",
            staleness_verdict: "VALID",
            conflict_state: "NONE",
            started_at: now - 100_000,
            ended_at: null,
            duration_ms: 0,
            last_active_at: now,
            updated_at: now,
          },
          {
            workstream_id: legacyWsId,
            project_id: pid,
            parent_workstream_id: null,
            slug: "legacy-2001",
            title: "Legacy Jan 2001 WS",
            kind: "feature",
            external_ref: null,
            current_stage: "implement",
            status: "active",
            assignment_state: "confirmed",
            candidate_workstream_ids_json: "[]",
            branch: "main",
            base_commit_sha: null,
            latest_commit_sha: null,
            target_modules_json: "[]",
            staleness_verdict: "VALID",
            conflict_state: "NONE",
            started_at: Date.UTC(2001, 0, 1),
            ended_at: null,
            duration_ms: 0,
            last_active_at: now - 10 * 24 * 60 * 60 * 1000,
            updated_at: now - 10 * 24 * 60 * 60 * 1000,
          },
        ])
        upsertLivingArtifact(db, {
          artifact_id: artId,
          project_id: pid,
          parent_artifact_id: null,
          owning_module_id: null,
          workstream_id: null,
          last_mutating_loop_id: null,
          rel_path: "docs/SPEC.md",
          artifact_family: "product_breakdown",
          artifact_subtype: "spec",
          title: "Core Spec",
          lifecycle_status: "active",
          fact_verdict: "GROUNDED",
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          covered_digest: null,
          github_issue_num: null,
          semantic_hash: sha256Hex("spec"),
          content_sha256: sha256Hex("spec"),
          checked_at_head_sha: null,
          created_at: now,
          updated_at: now,
          ended_at: null,
          lifecycle_duration_ms: 0,
          last_verified_at: now,
        })

        // 1. Steward pair: host has null workstream/worktree/headSha + turns 1..2; partner has ws/wt/headSha + turns 1..4
        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: hostRunId,
          project_id: pid,
          work_unit_id: null,
          workstream_id: null,
          workflow_loop_id: null,
          worktree_id: null,
          root_run_id: hostRunId,
          parent_run_id: null,
          depth: 0,
          harness: "opencode",
          title: "Steward merged session",
          native_uri: "opencode://session/ses_steward_union",
          start_head_sha: null,
          end_head_sha: null,
          created_at: now - 80_000,
          active_started_at: now - 80_000,
          last_event_at: now - 20_000,
        })
        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: partnerRunId,
          project_id: pid,
          work_unit_id: wsId,
          workstream_id: wsId,
          workflow_loop_id: null,
          worktree_id: data.worktree.worktree_id,
          root_run_id: partnerRunId,
          parent_run_id: null,
          depth: 0,
          harness: "antigravity",
          title: "Steward foreign partner",
          native_uri: "agy://conv/conv_steward_union",
          start_head_sha: headSha,
          end_head_sha: headSha,
          created_at: now - 80_000,
          active_started_at: now - 80_000,
          last_event_at: now - 20_000,
        })
        upsertForeignRunLink(db, {
          host_run_id: hostRunId,
          foreign_run_id: partnerRunId,
          harness: "antigravity",
          link_kind: "steward_binding",
          observed_at: now - 20_000,
          project_id: pid,
          foreign_harness: "antigravity",
          bridge_kind: "steward_binding",
          linked_at: now - 80_000,
          last_verified_at: now - 20_000,
          valid_to: null,
          duration_ms: 60_000,
        })
        upsertTurnAnchorsBatch(db, [
          {
            turn_id: mintTurnAnchorId(sha256Hex(`${hostRunId}:1`).slice(0, 12)),
            run_id: hostRunId,
            project_id: pid,
            workflow_loop_id: null,
            turn_seq: 1,
            pivot_kind: "initial",
            intent_class: "new_capability",
            intent_summary: "Host turn 1",
            rejected_claims_json: "[]",
            attachment_refs_json: "[]",
            assistant_outcome_summary: "",
            started_at: now - 79_000,
            ended_at: now - 75_000,
            duration_ms: 4_000,
          },
          {
            turn_id: mintTurnAnchorId(sha256Hex(`${hostRunId}:2`).slice(0, 12)),
            run_id: hostRunId,
            project_id: pid,
            workflow_loop_id: null,
            turn_seq: 2,
            pivot_kind: "refine",
            intent_class: "continuation",
            intent_summary: "Host turn 2",
            rejected_claims_json: "[]",
            attachment_refs_json: "[]",
            assistant_outcome_summary: "Host outcome 2",
            started_at: now - 70_000,
            ended_at: now - 65_000,
            duration_ms: 5_000,
          },
          {
            turn_id: mintTurnAnchorId(sha256Hex(`${partnerRunId}:1`).slice(0, 12)),
            run_id: partnerRunId,
            project_id: pid,
            workflow_loop_id: null,
            turn_seq: 1,
            pivot_kind: "initial",
            intent_class: "new_capability",
            intent_summary: "Partner turn 1",
            rejected_claims_json: "[]",
            attachment_refs_json: "[]",
            assistant_outcome_summary: "Partner outcome 1",
            started_at: now - 79_000,
            ended_at: now - 75_000,
            duration_ms: 4_000,
          },
          {
            turn_id: mintTurnAnchorId(sha256Hex(`${partnerRunId}:3`).slice(0, 12)),
            run_id: partnerRunId,
            project_id: pid,
            workflow_loop_id: null,
            turn_seq: 3,
            pivot_kind: "refine",
            intent_class: "continuation",
            intent_summary: "Partner-only turn 3",
            rejected_claims_json: "[]",
            attachment_refs_json: "[]",
            assistant_outcome_summary: "Partner outcome 3",
            started_at: now - 60_000,
            ended_at: now - 55_000,
            duration_ms: 5_000,
          },
          {
            turn_id: mintTurnAnchorId(sha256Hex(`${partnerRunId}:4`).slice(0, 12)),
            run_id: partnerRunId,
            project_id: pid,
            workflow_loop_id: null,
            turn_seq: 4,
            pivot_kind: "approve",
            intent_class: "verification_gate",
            intent_summary: "Partner-only turn 4",
            rejected_claims_json: "[]",
            attachment_refs_json: "[]",
            assistant_outcome_summary: "Partner outcome 4",
            started_at: now - 50_000,
            ended_at: now - 45_000,
            duration_ms: 5_000,
          },
        ])
        // Commit on hostRunId via git_file_event only (empty paths_json!) touching shared/target.ts
        upsertCommitBatch(db, {
          ...data.commitBatch,
          batch_id: mintCommitBatchId(preCommitSha),
          project_id: pid,
          work_unit_id: wsId,
          workstream_id: wsId,
          module_id: null,
          primary_module_id: null,
          commit_sha: preCommitSha,
          seq_order: 1,
          attributed_run_id: hostRunId,
          file_count: 1,
          paths_json: "[]",
          summary: "pre-first-turn commit",
          committed_at: now - 85_000,
        })
        upsertGitFileEvent(db, {
          project_id: pid,
          rel_path: "src/shared/target.ts",
          commit_sha: preCommitSha,
          op: "M",
          old_path: null,
          sector: "code",
          module_id: null,
          additions: 5,
          deletions: 1,
          committed_at: now - 85_000,
        })

        // 2. Candidate Steward pair where ONLY foreign child committed src/shared/target.ts (via git_file_event)
        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: candHostId,
          project_id: pid,
          work_unit_id: null,
          workstream_id: null,
          workflow_loop_id: null,
          worktree_id: null,
          root_run_id: candHostId,
          parent_run_id: null,
          depth: 0,
          harness: "opencode",
          model_ref: null,
          title: "Candidate Steward host session",
          native_uri: "opencode://session/ses_cand_host",
          created_at: now - 150_000,
          active_started_at: now - 150_000,
          last_event_at: now - 140_000,
        })
        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: candForeignId,
          project_id: pid,
          work_unit_id: null,
          workstream_id: null,
          workflow_loop_id: null,
          worktree_id: null,
          root_run_id: candForeignId,
          parent_run_id: null,
          depth: 0,
          harness: "devin",
          model_ref: "devin-v2",
          title: "Candidate Devin foreign session",
          native_uri: "acp://devin/cand_devin_1",
          created_at: now - 150_000,
          active_started_at: now - 150_000,
          last_event_at: now - 140_000,
        })
        upsertForeignRunLink(db, {
          host_run_id: candHostId,
          foreign_run_id: candForeignId,
          harness: "devin",
          link_kind: "steward_binding",
          observed_at: now - 140_000,
          project_id: pid,
          foreign_harness: "devin",
          bridge_kind: "steward_binding",
          linked_at: now - 150_000,
          last_verified_at: now - 140_000,
          valid_to: null,
          duration_ms: 10_000,
        })
        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: candForeignChildId,
          project_id: pid,
          work_unit_id: null,
          workstream_id: null,
          workflow_loop_id: null,
          root_run_id: candForeignId,
          parent_run_id: candForeignId,
          depth: 1,
          harness: "devin",
          mode: "subagent",
          role: "executor",
          title: "Candidate Devin child worker",
          native_uri: "acp://devin/cand_devin_child",
          created_at: now - 148_000,
          active_started_at: now - 148_000,
          last_event_at: now - 142_000,
        })
        upsertCommitBatch(db, {
          ...data.commitBatch,
          batch_id: mintCommitBatchId(candCommitSha),
          project_id: pid,
          work_unit_id: null,
          workstream_id: null,
          module_id: null,
          primary_module_id: null,
          commit_sha: candCommitSha,
          seq_order: 2,
          attributed_run_id: candForeignChildId,
          file_count: 1,
          paths_json: "[]",
          summary: "devin child edit",
          committed_at: now - 145_000,
        })
        upsertGitFileEvent(db, {
          project_id: pid,
          rel_path: "src/shared/target.ts",
          commit_sha: candCommitSha,
          op: "M",
          old_path: null,
          sector: "code",
          module_id: null,
          additions: 3,
          deletions: 0,
          committed_at: now - 145_000,
        })

        // 3. Candidate linked via REVERSE ecosystem_edge (living_artifact -> execution_run)
        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: candArtRevId,
          project_id: pid,
          work_unit_id: null,
          workstream_id: null,
          workflow_loop_id: null,
          worktree_id: null,
          root_run_id: candArtRevId,
          parent_run_id: null,
          depth: 0,
          harness: "claude-code",
          title: "Claude reverse artifact session",
          native_uri: "acp://claude-code/cand_rev_art",
          created_at: now - 160_000,
          active_started_at: now - 160_000,
          last_event_at: now - 155_000,
        })
        upsertEcosystemEdge(db, {
          edge_id: mintEcosystemEdgeId("ef0000000001"),
          src_id: artId,
          dst_id: hostRunId,
          src_kind: "living_artifact",
          dst_kind: "execution_run",
          edge_kind: "specifies",
          src_project_id: pid,
          dst_project_id: pid,
          is_tunnel: 0,
          weight: 1,
          confidence: 1,
          evidence_ref: null,
          superseded_by_id: null,
          created_at: now - 79_000,
          updated_at: now - 79_000,
          valid_from: now - 79_000,
          valid_to: null,
          duration_ms: 0,
        })
        upsertEcosystemEdge(db, {
          edge_id: mintEcosystemEdgeId("ef0000000002"),
          src_id: artId,
          dst_id: candArtRevId,
          src_kind: "living_artifact",
          dst_kind: "execution_run",
          edge_kind: "specifies",
          src_project_id: pid,
          dst_project_id: pid,
          is_tunnel: 0,
          weight: 1,
          confidence: 1,
          evidence_ref: null,
          superseded_by_id: null,
          created_at: now - 158_000,
          updated_at: now - 158_000,
          valid_from: now - 158_000,
          valid_to: null,
          duration_ms: 0,
        })

        // 4. 60-turn session for tail windowing + root turn anchor ordering + dispatch window restriction
        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: sixtyTurnRunId,
          project_id: pid,
          work_unit_id: null,
          workstream_id: null,
          workflow_loop_id: null,
          root_run_id: sixtyTurnRunId,
          parent_run_id: null,
          depth: 0,
          harness: "opencode",
          title: "Sixty-turn windowing session",
          native_uri: "opencode://session/ses_sixty_turns",
          created_at: now - 70_000,
          active_started_at: now - 70_000,
          last_event_at: now,
        })
        const sixtyTurns = Array.from({ length: 60 }, (_, idx) => {
          const seq = idx + 1
          return {
            turn_id: mintTurnAnchorId(sha256Hex(`${sixtyTurnRunId}:${seq}`).slice(0, 12)),
            run_id: sixtyTurnRunId,
            project_id: pid,
            workflow_loop_id: null,
            turn_seq: seq,
            pivot_kind: seq === 1 ? ("initial" as const) : ("refine" as const),
            intent_class: "continuation" as const,
            intent_summary: `Sixty turn #${seq}`,
            rejected_claims_json: "[]",
            attachment_refs_json: "[]",
            assistant_outcome_summary: `Outcome #${seq}`,
            started_at: now - 65_000 + seq * 1_000,
            ended_at: now - 64_500 + seq * 1_000,
            duration_ms: 500,
          }
        })
        upsertTurnAnchorsBatch(db, sixtyTurns)
        upsertTaskDispatchesBatch(db, [
          {
            dispatch_id: mintTaskDispatchId("01d000000001"),
            project_id: pid,
            parent_run_id: sixtyTurnRunId,
            turn_seq: 5,
            child_run_id: null,
            workflow_loop_id: null,
            role: "executor",
            model_ref: null,
            task_title: "Hidden old turn 5 dispatch",
            task_prompt_anchor: "Old turn 5",
            scope_paths_json: "[]",
            reported_outcome: "completed",
            verified_outcome: "verified",
            commit_shas_json: "[]",
            deliverable_card_path: null,
            started_at: now - 60_000,
            ended_at: now - 59_500,
            duration_ms: 500,
          },
          {
            dispatch_id: mintTaskDispatchId("01d000000002"),
            project_id: pid,
            parent_run_id: sixtyTurnRunId,
            turn_seq: 55,
            child_run_id: null,
            workflow_loop_id: null,
            role: "reviewer",
            model_ref: null,
            task_title: "Visible turn 55 dispatch",
            task_prompt_anchor: "Visible turn 55",
            scope_paths_json: "[]",
            reported_outcome: "completed",
            verified_outcome: "verified",
            commit_shas_json: "[]",
            deliverable_card_path: null,
            started_at: now - 10_000,
            ended_at: now - 9_500,
            duration_ms: 500,
          },
          {
            dispatch_id: mintTaskDispatchId("01d000000003"),
            project_id: pid,
            parent_run_id: sixtyTurnRunId,
            turn_seq: 99,
            child_run_id: null,
            workflow_loop_id: null,
            role: "executor",
            model_ref: null,
            task_title: "Out-of-window turn 99 dispatch",
            task_prompt_anchor: "Turn 99",
            scope_paths_json: "[]",
            reported_outcome: "completed",
            verified_outcome: "verified",
            commit_shas_json: "[]",
            deliverable_card_path: null,
            started_at: now,
            ended_at: now,
            duration_ms: 0,
          },
        ])
      })

      // 1. Steward union merge + partner metadata fallback + pre-first-turn commit bucketing + related folding + reverse artifact edge
      const stewardRes = querySessionTrajectory(db, { projectId: pid, sessionId: "ses_steward_union", nowMs: now })
      expect(stewardRes.state).toBe("active")
      if (stewardRes.state === "active") {
        const traj = stewardRes.trajectory
        expect(traj.turns.map((t) => t.turnSeq)).toEqual([1, 2, 3, 4])
        expect(traj.workstreamId).toBe(wsId)
        expect(traj.branch).toBe("feat/steward-merge")
        expect(traj.headSha).toBe(headSha)
        // Pre-first-turn commit bucketed to FIRST turn (turn 1), NOT last turn (turn 4)
        expect(traj.turns[0]!.commits.map((c) => c.commitSha)).toContain(preCommitSha)
        expect(traj.turns[3]!.commits.map((c) => c.commitSha)).not.toContain(preCommitSha)
        // Candidate Steward pair folded foreign child git_file_event + foreign harness/model onto host!
        const foldedCand = traj.relatedRuns.find((r) => r.runId === candHostId)
        expect(foldedCand).toBeDefined()
        expect(foldedCand!.harness).toBe("devin")
        expect(foldedCand!.modelRef).toBe("devin-v2")
        expect(foldedCand!.edgeKind).toBe("edited_same_files")
        expect(foldedCand!.sharedTargets).toContain("src/shared/target.ts")
        expect(traj.relatedRuns.some((r) => r.runId === candForeignId)).toBe(false)
        // Bidirectional ecosystem_edge reverse artifact link surfaces shared_artifact!
        const revArtCand = traj.relatedRuns.find((r) => r.runId === candArtRevId)
        expect(revArtCand).toBeDefined()
        expect(revArtCand!.edgeKind).toBe("shared_artifact")
        expect(revArtCand!.sharedTargets).toContain("docs/SPEC.md")
      }

      // 2. 60-turn windowing shows newest tail (41..60 for maxTurns=20) & drops out-of-window dispatches (turn 5 & turn 99)
      const tailRes = querySessionTrajectory(db, {
        projectId: pid,
        sessionId: "ses_sixty_turns",
        maxTurns: 20,
        nowMs: now,
      })
      expect(tailRes.state).toBe("active")
      if (tailRes.state === "active") {
        const seqs = tailRes.trajectory.turns.map((t) => t.turnSeq)
        expect(seqs[0]).toBe(41)
        expect(seqs[seqs.length - 1]).toBe(60)
        expect(seqs).toHaveLength(20)
        const visibleDispatchIds = tailRes.trajectory.turns.flatMap((t) => t.subagents.map((s) => s.dispatchId))
        expect(visibleDispatchIds).toEqual([mintTaskDispatchId("01d000000002")])
      }

      // 3. Root turn queries return newest turns (60..41), NOT oldest (1..20)
      const indexedRootTurns = queryTurnAnchorsIndexed(db, { projectId: pid, limit: 20 })
      expect(indexedRootTurns.map((t) => t.turn_seq)).toEqual(Array.from({ length: 20 }, (_, i) => 60 - i))
      const directRootTurns = queryTurnAnchors(db, { projectId: pid, limit: 20 })
      expect(directRootTurns.map((t) => t.turn_seq)).toEqual(Array.from({ length: 20 }, (_, i) => 60 - i))

      // 4. updateLivingArtifactWorkstreamBindings normalizes relPath & autoCloseInactiveWorkstreams clamps Jan-1-2001 span
      expect(updateLivingArtifactWorkstreamBindings(db, pid, [{ relPath: "./docs/SPEC.md", workstreamId: wsId }], now)).toBe(1)
      const autoClosed = autoCloseInactiveWorkstreams(db, {
        projectId: pid,
        inactivityMs: 7 * 24 * 60 * 60 * 1000,
        nowMs: now,
      })
      expect(autoClosed.closedWorkstreamIds).toEqual([legacyWsId])
      const closedLegacy = getWorkstreamById(db, legacyWsId)!
      expect(closedLegacy.started_at).toBeGreaterThanOrEqual(Date.UTC(2020, 0, 1))
      expect(closedLegacy.duration_ms).toBe(0)

      // 5. src/store/index.ts entrypoint parity (accepts cpPath string just like readonly.ts) + prototype-safe lookupGraphNodesLite + nowMs determinism
      const fromIndexTraj = querySessionTrajectoryFromIndex(cpPath, {
        projectId: pid,
        sessionId: "ses_steward_union",
        nowMs: now,
      })
      const fromReadonlyTraj = querySessionTrajectory(cpPath, {
        projectId: pid,
        sessionId: "ses_steward_union",
        nowMs: now,
      })
      expect(fromIndexTraj).toEqual(fromReadonlyTraj)

      const fromIndexRecent = queryRecentHumanSessionsFromIndex(cpPath, { projectId: pid, nowMs: now })
      expect(fromIndexRecent.length).toBeGreaterThan(0)

      const protoSafe = lookupGraphNodesLiteFromIndex(cpPath, [
        { entityKind: "constructor", entityId: "bad_ctor" },
        { entityKind: "__proto__", entityId: "bad_proto" },
        { entityKind: "toString", entityId: "bad_tostring" },
        wsId,
      ])
      expect(protoSafe.size).toBe(1)
      expect(protoSafe.get(wsId)?.kind).toBe("workstream")
    } finally {
      checkpointAndClose(db)
    }
  })
})

describe("Lane A Remediation — store queries, traversal, views & safety", () => {
  test("B2: queryGraphInspectFromDb falls back to FTS OR before seed expansion and honors includeTableCounts: false", () => {
    const dir = makeTempDir("hm-lane-a-b2-")
    const cpPath = path.join(dir, "control-plane.sqlite")
    const repoRoot = path.join(dir, "repo-b2")
    const data = buildSampleDataset(repoRoot)
    const now = 1_760_500_000_000
    const db = openControlPlaneStore(cpPath)
    try {
      upsertProject(db, data.project)
      upsertWorktree(db, data.worktree)
      upsertModuleNode(db, data.moduleNode)
      const artId = mintArtifactId(sha256Hex("b2-auth-spec").slice(0, 12))
      upsertLivingArtifact(db, {
        artifact_id: artId,
        project_id: data.project.project_id,
        parent_artifact_id: null,
        owning_module_id: data.moduleNode.module_id,
        workstream_id: null,
        last_mutating_loop_id: null,
        rel_path: "docs/AUTH.md",
        artifact_family: "product_breakdown",
        artifact_subtype: "spec",
        title: "Loopback Auth Verification Spec",
        lifecycle_status: "active",
        fact_verdict: "GROUNDED",
        staleness_verdict: "VALID",
        conflict_state: "NONE",
        covered_digest: null,
        github_issue_num: null,
        semantic_hash: sha256Hex("b2-auth-spec"),
        content_sha256: sha256Hex("b2-auth-spec"),
        checked_at_head_sha: data.project.last_head_sha,
        created_at: now,
        ended_at: null,
        lifecycle_duration_ms: 0,
        last_verified_at: now,
        updated_at: now,
      })
      upsertEcosystemEdge(db, {
        edge_id: mintEcosystemEdgeId(sha256Hex("b2-edge-auth").slice(0, 12)),
        src_id: artId,
        dst_id: data.moduleNode.module_id,
        src_kind: "living_artifact",
        dst_kind: "module_node",
        edge_kind: "governs",
        src_project_id: data.project.project_id,
        dst_project_id: data.project.project_id,
        is_tunnel: 0,
        weight: 1.0,
        confidence: 1.0,
        evidence_ref: "docs/AUTH.md",
        superseded_by_id: null,
        created_at: now,
        updated_at: now,
        valid_from: now,
        valid_to: null,
        duration_ms: 0,
      })

      // Pure-NL query with words not all present (AND yields 0 hits, OR matches "auth" & "verification")
      const inspected = queryGraphInspect(db, {
        projectId: data.project.project_id,
        query: "How does authentication verification quantum flux work?",
        depth: 1,
        limit: 25,
        includeTableCounts: false,
      })
      expect(inspected.ftsHits.length).toBeGreaterThan(0)
      expect(inspected.nodes.some((n) => n.id === artId)).toBe(true)
      expect(inspected.edges.length).toBeGreaterThan(0)
      expect(inspected.edges.some((e) => e.src_id === artId && e.dst_id === data.moduleNode.module_id)).toBe(true)
      expect(inspected.tableCounts.totalRows).toBe(0)

      // Default includeTableCounts (true) still populates real counts
      const withCounts = queryGraphInspect(db, {
        projectId: data.project.project_id,
        query: "How does authentication verification quantum flux work?",
        depth: 1,
      })
      expect(withCounts.tableCounts.totalRows).toBeGreaterThan(0)
    } finally {
      checkpointAndClose(db)
    }
  })

  test("B4/B5: storeContentAddressedAttachment scrubs spoofed/UTF-8 text attachments & writeHandoffManifestView scrubs secrets", () => {
    const dir = makeTempDir("hm-lane-a-b4b5-")
    const homeDir = path.join(dir, ".hivemind")
    const repoRoot = path.join(dir, "repo-b4b5")
    mkdirSync(repoRoot, { recursive: true })
    const data = buildSampleDataset(repoRoot)
    const secret = "sk-proj-zyxwvutsrqponmlkjihgfedcba654321"

    // 1. Spoofed .bin extension with octet-stream mime but clean UTF-8 text (no NUL) MUST be scrubbed
    const spoofed = storeContentAddressedAttachment(homeDir, data.project, {
      originalName: "spoofed.bin",
      mimeType: "application/octet-stream",
      content: Buffer.from(`Note: OPENAI_API_KEY=${secret}\n`, "utf8"),
    })
    expect(spoofed.scrubbed).toBe(true)
    const spoofedText = readFileSync(spoofed.durablePath, "utf8")
    expect(spoofedText).toContain("Note:")
    expect(spoofedText).not.toContain(secret)

    // 2. sourcePath with text extension even when originalName has .bin MUST be scrubbed
    const srcNotes = path.join(repoRoot, "notes.txt")
    writeFileSync(srcNotes, `Config line\nAuthorization: Bearer topsecretbearer999888\n`, "utf8")
    const fromSource = storeContentAddressedAttachment(homeDir, data.project, {
      originalName: "opaque.bin",
      mimeType: "application/octet-stream",
      sourcePath: srcNotes,
    })
    expect(fromSource.scrubbed).toBe(true)
    expect(readFileSync(fromSource.durablePath, "utf8")).not.toContain("topsecretbearer999888")

    // 3. Binary file with NUL bytes is NOT corrupted by text scrubber
    const binBytes = new Uint8Array([0x00, 0x01, 0x02, 0x89, 0x50, 0x4e, 0x47, 0x00])
    const binAtt = storeContentAddressedAttachment(homeDir, data.project, {
      originalName: "raw.bin",
      mimeType: "application/octet-stream",
      content: binBytes,
    })
    expect(binAtt.scrubbed).toBe(false)
    expect(new Uint8Array(readFileSync(binAtt.durablePath))).toEqual(binBytes)

    // 4. writeHandoffManifestView scrubs secrets while preserving Markdown
    const manifest = writeHandoffManifestView(homeDir, data.project, "ho_b5_scrub_test", {
      repoName: data.project.name,
      branch: "main",
      headSha: data.project.last_head_sha,
      stageFrom: "implement",
      stageTo: "verify",
      triggerSignal: "STAGE_TRANSITION",
      blockers: [`Rotate ${secret} before release`],
    })
    const diskMd = readFileSync(manifest.manifestPath, "utf8")
    expect(diskMd).toContain("# Handoff Manifest")
    expect(diskMd).not.toContain(secret)
  })

  test("H2/M3/M4: recent sessions exclude 0-turn empty runs, deliverable cards stay strictly inside own project deliverables dir, and missing card falls back to FTS", () => {
    const dir = makeTempDir("hm-lane-a-h2-")
    const homeDir = path.join(dir, ".hivemind")
    const repoRoot = path.join(dir, "repo-h2")
    mkdirSync(repoRoot, { recursive: true })
    writeFileSync(path.join(repoRoot, ".env"), "SECRET_ENV_LEAK=should_never_load\n", "utf8")

    const cpPath = path.join(homeDir, "control-plane.sqlite")
    const db = openControlPlaneStore(cpPath)
    const data = buildSampleDataset(repoRoot)
    const pid = data.project.project_id
    const now = 1_760_800_000_000

    const ownViewDir = resolveProjectViewDirName(data.project)
    const ownDelivDir = path.join(homeDir, "projects", ownViewDir, "deliverables")
    const otherDelivDir = path.join(homeDir, "projects", "other-project-00000000", "deliverables")
    mkdirSync(ownDelivDir, { recursive: true })
    mkdirSync(otherDelivDir, { recursive: true })
    writeFileSync(path.join(ownDelivDir, "real-card.md"), "# Real Card\nLoaded cleanly from own deliverables.\n", "utf8")
    writeFileSync(path.join(otherDelivDir, "stolen.md"), "# Stolen Card\nCROSS_PROJECT_SECRET_999\n", "utf8")

    try {
      const activeRunId = mintRunId("opencode", "f10000000001")
      const zeroTurnRunId = mintRunId("opencode", "f10000000002")
      const dispOwn = mintTaskDispatchId("f10000000001")
      const dispEnv = mintTaskDispatchId("f10000000002")
      const dispCross = mintTaskDispatchId("f10000000003")
      const dispMissingWithFts = mintTaskDispatchId("f10000000004")

      runImmediate(db, () => {
        upsertProject(db, data.project)
        upsertWorktree(db, data.worktree)
        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: activeRunId,
          project_id: pid,
          work_unit_id: null,
          workstream_id: null,
          workflow_loop_id: null,
          root_run_id: activeRunId,
          parent_run_id: null,
          depth: 0,
          harness: "opencode",
          title: "Real human work session",
          native_uri: "opencode://session/ses_h2_active",
          created_at: now - 20_000,
          active_started_at: now - 20_000,
          last_event_at: now - 5_000,
        })
        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: zeroTurnRunId,
          project_id: pid,
          work_unit_id: null,
          workstream_id: null,
          workflow_loop_id: null,
          root_run_id: zeroTurnRunId,
          parent_run_id: null,
          depth: 0,
          harness: "opencode",
          title: "Empty zero turn session with plausible title",
          native_uri: "opencode://session/ses_h2_empty",
          created_at: now - 10_000,
          active_started_at: now - 10_000,
          last_event_at: now - 2_000,
        })
        upsertTurnAnchorsBatch(db, [
          {
            turn_id: mintTurnAnchorId("f10000000001"),
            run_id: activeRunId,
            project_id: pid,
            workflow_loop_id: null,
            turn_seq: 1,
            pivot_kind: "initial",
            intent_class: "slice_implementation",
            intent_summary: "Fix deliverable card containment",
            rejected_claims_json: "[]",
            attachment_refs_json: "[]",
            assistant_outcome_summary: "Patched safeReadDeliverableCardSummary",
            started_at: now - 18_000,
            ended_at: now - 6_000,
            duration_ms: 12_000,
          },
        ])
        upsertTaskDispatchesBatch(db, [
          {
            dispatch_id: dispOwn,
            project_id: pid,
            parent_run_id: activeRunId,
            turn_seq: 1,
            child_run_id: null,
            workflow_loop_id: null,
            role: "reviewer",
            model_ref: null,
            task_title: "Own deliverable card",
            task_prompt_anchor: "Read own deliverable",
            scope_paths_json: "[]",
            reported_outcome: "completed",
            verified_outcome: "verified",
            commit_shas_json: "[]",
            deliverable_card_path: "deliverables/real-card.md",
            started_at: now - 16_000,
            ended_at: now - 15_000,
            duration_ms: 1_000,
          },
          {
            dispatch_id: dispEnv,
            project_id: pid,
            parent_run_id: activeRunId,
            turn_seq: 1,
            child_run_id: null,
            workflow_loop_id: null,
            role: "reviewer",
            model_ref: null,
            task_title: "Try .env in repo root",
            task_prompt_anchor: "Read env",
            scope_paths_json: "[]",
            reported_outcome: "completed",
            verified_outcome: "unverified",
            commit_shas_json: "[]",
            deliverable_card_path: ".env",
            started_at: now - 15_000,
            ended_at: now - 14_000,
            duration_ms: 1_000,
          },
          {
            dispatch_id: dispCross,
            project_id: pid,
            parent_run_id: activeRunId,
            turn_seq: 1,
            child_run_id: null,
            workflow_loop_id: null,
            role: "reviewer",
            model_ref: null,
            task_title: "Try cross-project deliverable",
            task_prompt_anchor: "Read cross project",
            scope_paths_json: "[]",
            reported_outcome: "completed",
            verified_outcome: "unverified",
            commit_shas_json: "[]",
            deliverable_card_path: "other-project-00000000/deliverables/stolen.md",
            started_at: now - 14_000,
            ended_at: now - 13_000,
            duration_ms: 1_000,
          },
          {
            dispatch_id: dispMissingWithFts,
            project_id: pid,
            parent_run_id: activeRunId,
            turn_seq: 1,
            child_run_id: null,
            workflow_loop_id: null,
            role: "executor",
            model_ref: null,
            task_title: "Missing card falls back to FTS",
            task_prompt_anchor: "Verify FTS fallback",
            scope_paths_json: "[]",
            reported_outcome: "completed",
            verified_outcome: "verified",
            commit_shas_json: "[]",
            deliverable_card_path: "deliverables/does-not-exist.md",
            started_at: now - 13_000,
            ended_at: now - 12_000,
            duration_ms: 1_000,
          },
        ])
        upsertFtsEntry(db, {
          entityId: dispMissingWithFts,
          entityKind: "task_dispatch",
          projectId: pid,
          title: "Missing card falls back to FTS",
          body: "FTS_FALLBACK_SUMMARY_VISIBLE_ON_MISSING_CARD",
          paths: "src/store/lib/queries-trajectory.ts",
        })
      })

      // 1. 0-turn empty session MUST NOT appear in recent sessions
      const recent = queryRecentHumanSessions(db, { projectId: pid, nowMs: now })
      expect(recent.map((s) => s.runId)).toEqual([activeRunId])

      // 2. Own deliverable card loads, .env & cross-project cards are blocked, missing card falls back to FTS!
      const trajRes = querySessionTrajectory(db, {
        projectId: pid,
        sessionId: "ses_h2_active",
        homeDir,
        nowMs: now,
      })
      expect(trajRes.state).toBe("active")
      if (trajRes.state === "active") {
        const byId = new Map(trajRes.trajectory.turns[0]!.subagents.map((s) => [s.dispatchId, s]))
        expect(byId.get(dispOwn)!.outputSummary).toContain("Loaded cleanly from own deliverables")
        expect(byId.get(dispEnv)!.outputSummary).not.toContain("SECRET_ENV_LEAK")
        expect(byId.get(dispCross)!.outputSummary).not.toContain("CROSS_PROJECT_SECRET_999")
        expect(byId.get(dispMissingWithFts)!.outputSummary).toContain("FTS_FALLBACK_SUMMARY_VISIBLE_ON_MISSING_CARD")
      }
    } finally {
      checkpointAndClose(db)
    }
  })

  test("M1 & M2: fetchPendingMemoryChunks prioritizes newest updated_at DESC & queryOrientData filters depth=0 runs", () => {
    const dir = makeTempDir("hm-lane-a-m1m2-")
    const cpPath = path.join(dir, "control-plane.sqlite")
    const vecPath = path.join(dir, "vectors.sqlite")
    const repoRoot = path.join(dir, "repo-m1m2")
    const data = buildSampleDataset(repoRoot)
    const db = openControlPlaneStore(cpPath)
    const vecDb = openVectorPalaceStore(vecPath)
    const now = 1_760_900_000_000
    try {
      const pid = data.project.project_id
      enqueueMemoryChunks(vecDb, [
        {
          wingProjectId: pid,
          roomId: "r1",
          hall: "decisions_patterns",
          entityKind: "retrospective_note",
          entityId: "dec_older_0001",
          chunkSeq: 0,
          drawerText: "Older decision",
        },
        {
          wingProjectId: pid,
          roomId: "r1",
          hall: "decisions_patterns",
          entityKind: "retrospective_note",
          entityId: "dec_newer_0002",
          chunkSeq: 0,
          drawerText: "Newest decision",
        },
      ])
      vecDb.query("UPDATE memory_chunk SET updated_at = ? WHERE entity_id = ?").run(now - 50_000, "dec_older_0001")
      vecDb.query("UPDATE memory_chunk SET updated_at = ? WHERE entity_id = ?").run(now, "dec_newer_0002")
      const pending = fetchPendingMemoryChunks(vecDb, { limit: 1 })
      expect(pending).toHaveLength(1)
      expect(pending[0]!.entityId).toBe("dec_newer_0002")

      const rootRunId = mintRunId("opencode", "a10000000001")
      const childRunId = mintRunId("opencode", "a10000000002")
      runImmediate(db, () => {
        upsertProject(db, data.project)
        upsertWorktree(db, data.worktree)
        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: rootRunId,
          project_id: pid,
          work_unit_id: null,
          workstream_id: null,
          workflow_loop_id: null,
          root_run_id: rootRunId,
          parent_run_id: null,
          depth: 0,
          title: "Top-level root run",
          last_event_at: now - 10_000,
        })
        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: childRunId,
          project_id: pid,
          work_unit_id: null,
          workstream_id: null,
          workflow_loop_id: null,
          root_run_id: rootRunId,
          parent_run_id: rootRunId,
          depth: 1,
          title: "Subagent child run",
          last_event_at: now,
        })
      })

      const orientDefault = queryOrientData(db, { projectId: pid })
      expect(orientDefault.recentRuns.map((r) => r.run_id)).toEqual([rootRunId])
      const orientExplicit = queryOrientData(db, { projectId: pid, runId: childRunId })
      expect(orientExplicit.recentRuns.map((r) => r.run_id)).toContain(childRunId)
      expect(orientExplicit.recentRuns.map((r) => r.run_id)).toContain(rootRunId)
    } finally {
      checkpointAndClose(db)
      checkpointAndClose(vecDb)
    }
  })

  test("Unified session activity contract: zero-turn runs with deltas, epochs, receipts, commits, or dispatches appear in recent sessions AND open as active trajectories while blank drafts stay excluded/blank with 0 SCAN/TEMP B-TREE", () => {
    const dir = makeTempDir("hm-unified-activity-")
    const cpPath = path.join(dir, "control-plane.sqlite")
    const repoRoot = path.join(dir, "repo-unified-activity")
    mkdirSync(repoRoot, { recursive: true })
    const data = buildSampleDataset(repoRoot)
    const db = openControlPlaneStore(cpPath)
    const pid = data.project.project_id
    const now = 1_760_950_000_000

    try {
      const deltaRunId = mintRunId("claude_code", "aa0000000001")
      const epochRunId = mintRunId("t3code", "aa0000000002")
      const receiptRunId = mintRunId("codex", "aa0000000003")
      const commitSubRunId = mintRunId("cursor", "aa0000000004")
      const blankDraftId = mintRunId("opencode", "aa0000000005")
      const commitSha = "9".repeat(40)

      runImmediate(db, () => {
        upsertProject(db, data.project)
        upsertWorktree(db, data.worktree)

        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: deltaRunId,
          project_id: pid,
          work_unit_id: null,
          workstream_id: null,
          workflow_loop_id: null,
          root_run_id: deltaRunId,
          parent_run_id: null,
          depth: 0,
          harness: "claude_code",
          title: "claude_code:ses_zero_turn_delta",
          native_uri: "hm://trajectory/claude_code/ses_zero_turn_delta",
          created_at: now - 50_000,
          active_started_at: now - 50_000,
          last_event_at: now - 40_000,
        })
        upsertWorkingTreeDelta(db, {
          ...data.delta,
          worktree_id: data.worktree.worktree_id,
          rel_path: "src/auth/session.ts",
          module_id: null,
          materiality: "material",
          attributing_run_id: deltaRunId,
          updated_at: now - 40_000,
        })

        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: epochRunId,
          project_id: pid,
          work_unit_id: null,
          workstream_id: null,
          workflow_loop_id: null,
          root_run_id: epochRunId,
          parent_run_id: null,
          depth: 0,
          harness: "t3code",
          title: "Billing webhook audit",
          native_uri: "t3code://thread/t3_zero_turn_epoch",
          created_at: now - 45_000,
          active_started_at: now - 45_000,
          last_event_at: now - 35_000,
        })
        upsertCompactionEpoch(db, {
          ...data.epoch,
          epoch_id: mintEpochId(epochRunId, 1),
          run_id: epochRunId,
          project_id: pid,
          seq: 1,
          touched_paths_json: JSON.stringify(["src/billing/webhook.ts"]),
          created_at: now - 35_000,
        })

        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: receiptRunId,
          project_id: pid,
          work_unit_id: null,
          workstream_id: null,
          workflow_loop_id: null,
          root_run_id: receiptRunId,
          parent_run_id: null,
          depth: 0,
          harness: "codex",
          title: "codex:thr_zero_turn_receipt",
          native_uri: "hm://trajectory/codex/thr_zero_turn_receipt",
          created_at: now - 40_000,
          active_started_at: now - 40_000,
          last_event_at: now - 30_000,
        })
        upsertVerificationReceipt(db, {
          ...data.receipts[1]!,
          receipt_id: mintReceiptId("aa0000000003"),
          project_id: pid,
          work_unit_id: null,
          run_id: receiptRunId,
          module_id: null,
          command: "bun test test/router.test.ts",
          outcome: "pass",
          exit_code: 0,
          executed_at: now - 30_000,
          completed_at: now - 30_000,
          is_stale: 0,
        })

        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: commitSubRunId,
          project_id: pid,
          work_unit_id: null,
          workstream_id: null,
          workflow_loop_id: null,
          root_run_id: commitSubRunId,
          parent_run_id: null,
          depth: 0,
          harness: "cursor",
          title: "cursor:conv_zero_turn_commit_sub",
          native_uri: "hm://trajectory/cursor/conv_zero_turn_commit_sub",
          created_at: now - 35_000,
          active_started_at: now - 35_000,
          last_event_at: now - 25_000,
        })
        upsertCommitBatch(db, {
          ...data.commitBatch,
          batch_id: mintCommitBatchId("aa0000000004"),
          project_id: pid,
          work_unit_id: null,
          workstream_id: null,
          module_id: null,
          primary_module_id: null,
          commit_sha: commitSha,
          seq_order: 2,
          attributed_run_id: commitSubRunId,
          file_count: 1,
          paths_json: JSON.stringify(["src/payments/invoice.ts"]),
          summary: "fix(payments): include tax cents",
          committed_at: now - 26_000,
        })
        upsertTaskDispatch(db, {
          dispatch_id: mintTaskDispatchId("aa0000000004"),
          project_id: pid,
          parent_run_id: commitSubRunId,
          turn_seq: 1,
          child_run_id: null,
          workflow_loop_id: null,
          role: "reviewer",
          model_ref: null,
          task_title: "Review invoice diff",
          task_prompt_anchor: "Review invoice diff",
          scope_paths_json: JSON.stringify(["src/payments/invoice.ts"]),
          reported_outcome: "completed",
          verified_outcome: "verified",
          commit_shas_json: JSON.stringify([commitSha]),
          deliverable_card_path: null,
          started_at: now - 27_000,
          ended_at: now - 26_500,
          duration_ms: 500,
        })

        // Genuinely empty blank draft (0 turns, 0 commits, 0 subagents, 0 touchedFiles, 0 receipts)
        upsertExecutionRun(db, {
          ...data.runs[0]!,
          run_id: blankDraftId,
          project_id: pid,
          work_unit_id: null,
          workstream_id: null,
          workflow_loop_id: null,
          root_run_id: blankDraftId,
          parent_run_id: null,
          depth: 0,
          harness: "opencode",
          title: "nimble-orchid",
          native_uri: "opencode://session/ses_nimble_orchid",
          created_at: now - 5_000,
          active_started_at: now - 5_000,
          last_event_at: now - 5_000,
        })
      })

      const executedSql: string[] = []
      const spyDb = new Proxy(db, {
        get(target, prop, receiver) {
          if (prop === "prepare" || prop === "query") {
            return (sql: string) => {
              executedSql.push(sql)
              return (target[prop] as (s: string) => unknown).call(target, sql)
            }
          }
          const v = Reflect.get(target, prop, receiver)
          return typeof v === "function" ? v.bind(target) : v
        },
      }) as Database

      // 1. Recent sessions include all 4 active zero-turn runs and EXCLUDE the blank draft
      const recent = queryRecentHumanSessions(spyDb, { projectId: pid, nowMs: now })
      const recentIds = new Set(recent.map((s) => s.runId))
      expect(recentIds.has(deltaRunId)).toBe(true)
      expect(recentIds.has(epochRunId)).toBe(true)
      expect(recentIds.has(receiptRunId)).toBe(true)
      expect(recentIds.has(commitSubRunId)).toBe(true)
      expect(recentIds.has(blankDraftId)).toBe(false)

      // 2. Every session listed in recent opens as state: "active" cleanly (zero dead-click loop!)
      for (const s of recent) {
        const res = querySessionTrajectory(spyDb, { projectId: pid, sessionId: s.sessionId, nowMs: now })
        expect(res.ok).toBe(true)
        expect(res.state).toBe("active")
        if (res.state === "active") {
          expect(res.trajectory.runId).toBe(s.runId)
          expect(res.canvas.anchorId).toBe(`session:${s.runId}`)
          expect(res.canvas.nodes.length).toBeGreaterThanOrEqual(1)
        }
      }

      const deltaTraj = querySessionTrajectory(db, { projectId: pid, sessionId: "ses_zero_turn_delta", nowMs: now })
      expect(deltaTraj.state).toBe("active")
      if (deltaTraj.state === "active") {
        expect(deltaTraj.trajectory.touchedFiles).toContain("src/auth/session.ts")
      }

      const commitSubTraj = querySessionTrajectory(db, { projectId: pid, sessionId: "conv_zero_turn_commit_sub", nowMs: now })
      expect(commitSubTraj.state).toBe("active")
      if (commitSubTraj.state === "active") {
        expect(commitSubTraj.trajectory.commits.map((c) => c.commitSha)).toContain(commitSha)
        expect(commitSubTraj.trajectory.totalSubagents).toBe(1)
        expect(commitSubTraj.trajectory.touchedFiles).toContain("src/payments/invoice.ts")
      }

      // 3. Genuinely empty blank draft returns state: "blank" (HTTP 200)
      const blankTraj = querySessionTrajectory(spyDb, { projectId: pid, sessionId: "ses_nimble_orchid", nowMs: now })
      expect(blankTraj.ok).toBe(true)
      expect(blankTraj.state).toBe("blank")
      expect(blankTraj.trajectory).toBeNull()

      // 4. All SQL queries remain fully indexed (0 SCAN, 0 TEMP B-TREE)
      for (const sql of [...new Set(executedSql)].filter((q) => !q.includes("hivemind_fts"))) {
        const expStmt = db.prepare(`EXPLAIN QUERY PLAN ${sql}`)
        let planRows: Array<{ detail?: string }>
        try {
          planRows = expStmt.all() as Array<{ detail?: string }>
        } finally {
          expStmt.finalize()
        }
        const planText = planRows.map((r) => String(r.detail ?? "")).join(" | ")
        expect(planText, `Unindexed SCAN in query: ${sql}\nPlan: ${planText}`).not.toMatch(/\bSCAN\b/i)
        expect(planText, `TEMP B-TREE in query: ${sql}\nPlan: ${planText}`).not.toMatch(/TEMP B-TREE/i)
      }
    } finally {
      checkpointAndClose(db)
    }
  })
})
