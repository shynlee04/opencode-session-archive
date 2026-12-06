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
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import {
  SchemaDriftError,
  StoreLockError,
  ValidationError,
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
  dequantizeInt8Vector,
  openControlPlaneStore,
  openVectorPalaceStore,
  quantizeNormalizedVectorInt8,
  rebuildControlPlane,
  resolveControlPlaneDbPath,
  resolveHivemindHome,
  resolveVectorDbPath,
  runEcosystemConnectivityCheck,
  runImmediate,
  runStoreMaintenance,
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
  upsertLearnedPattern,
  upsertLivingArtifactsBatch,
  upsertMemoryChunk,
  upsertModuleNode,
  upsertProject,
  upsertRepoDoc,
  upsertRepoDocsBatch,
  upsertRetrospectiveNote,
  upsertTaskDispatch,
  upsertTurnAnchor,
  upsertVerificationReceipt,
  upsertWorkUnit,
  upsertWorkflowLoop,
  upsertWorkingTreeDelta,
  upsertWorkstream,
  upsertWorktree,
  upsertWorktreeFileEntriesBatch,
  upsertFtsEntriesBatch,
  upsertFtsEntry,
  writeMarkdownViews,
} from "../src/store/index.ts"
import {
  closeReadOnlyControlPlane,
  evaluateProjectRunsStaleness,
  listTableRowCounts,
  openReadOnlyControlPlane,
  openReadOnlyVectorPalace,
  queryBlobParseCacheBatch,
  queryClassificationTags,
  queryEcosystemEdges,
  queryGraphInspect,
  queryHandoffBundles,
  queryHubSnapshot,
  queryImpactData,
  queryLivingArtifacts,
  queryModuleHierarchy,
  queryOrientData,
  queryTaskDispatches,
  queryTurnAnchors,
  queryWorkflowLoops,
  queryWorkstreams,
  queryWorktreeFileEntries,
  searchFts5,
  searchVectorPalaceExact,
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
