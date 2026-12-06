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
  mintCommitBatchId,
  mintDecisionId,
  mintDocId,
  mintEpochId,
  mintModuleId,
  mintPatternId,
  mintProjectId,
  mintReceiptId,
  mintRetroId,
  mintRunId,
  mintWorkUnitId,
  mintWorktreeId,
  type CommitBatchRecord,
  type CompactionEpochRecord,
  type CoChangeEdgeRecord,
  type ExecutionRunRecord,
  type ForeignRunLinkRecord,
  type GitFileEventRecord,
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
} from "../src/core/index.ts"
import { sha256Hex } from "../src/core/crypto.ts"
import {
  CANONICAL_SCHEMA_OBJECTS,
  checkpointAndClose,
  openControlPlaneStore,
  rebuildControlPlane,
  resolveControlPlaneDbPath,
  resolveHivemindHome,
  runImmediate,
  upsertCoChangeEdge,
  upsertCoChangeEdgesBatch,
  upsertCommitBatch,
  upsertCommitBatchesBatch,
  upsertCompactionEpoch,
  upsertExecutionRun,
  upsertForeignRunLink,
  upsertGitFileEvent,
  upsertGitFileEventsBatch,
  upsertGraphEdge,
  upsertLearnedPattern,
  upsertModuleNode,
  upsertProject,
  upsertRepoDoc,
  upsertRepoDocsBatch,
  upsertRetrospectiveNote,
  upsertVerificationReceipt,
  upsertWorkUnit,
  upsertWorkingTreeDelta,
  upsertWorktree,
  writeMarkdownViews,
} from "../src/store/index.ts"
import {
  closeReadOnlyControlPlane,
  listTableRowCounts,
  openReadOnlyControlPlane,
  queryGraphInspect,
  queryHubSnapshot,
  queryImpactData,
  queryOrientData,
  searchFts5,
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
      expect(tables).toHaveLength(17)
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
      expect(counts.tables.work_unit).toBe(1)
      expect(counts.tables.execution_run).toBe(3)
      expect(counts.tables.foreign_run_link).toBe(1)
      expect(counts.tables.commit_batch).toBe(1)
      expect(counts.tables.git_file_event).toBe(1)
      expect(counts.tables.working_tree_delta).toBe(1)
      expect(counts.tables.repo_doc).toBe(1)
      expect(counts.tables.cochange_edge).toBe(1)
      expect(counts.tables.compaction_epoch).toBe(1)
      expect(counts.tables.graph_edge).toBe(2) // 1 explicit + 1 mirrored supersedes edge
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
    expect(restoredDecision).toEqual(portableDecision)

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
      expect(counts.tables.repo_doc).toBe(2)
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
})
