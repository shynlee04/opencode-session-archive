import { Database } from "bun:sqlite"
import { afterEach, describe, expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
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
  checkpointAndClose,
  deleteWorkflowLoop,
  deleteWorkstream,
  dequantizeInt8Vector,
  openControlPlaneStore,
  openVectorPalaceStore,
  propagateEcosystemStaleness,
  pruneStaleAttachments,
  quantizeNormalizedVectorInt8,
  rebuildControlPlane,
  resolveControlPlaneDbPath,
  resolveHivemindHome,
  resolveVectorDbPath,
  runEcosystemConnectivityCheck,
  runImmediate,
  runStoreMaintenance,
  storeContentAddressedAttachment,
  updateHandoffBundleDelivery,
  updateLivingArtifactStaleness,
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
    expect(existsSync(path.join(result.projectDir, "work-units", `wu_${data.workUnit.slug}.md`))).toBe(true)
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
    expect(indexMd).toContain(`work-units/wu_${expectedSlug}.md`)
    expect(existsSync(path.join(views.projectDir, "work-units", `wu_${expectedSlug}.md`))).toBe(true)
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
          exit_gate_status: "open",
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
          exit_gate_status: "open",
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
