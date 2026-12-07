import { afterEach, describe, expect, test } from "bun:test"
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import {
  ANTIGRAVITY_SPELLINGS,
  DEVIN_SPELLINGS,
  STANDARD_SPELLINGS,
  readFirstSafeInt,
  readFirstString,
} from "../packages/acp-contract/index.ts"
import {
  NotAGitRepoError,
  SecretRedactionRefusalError,
  ValidationError,
  mintDecisionId,
  mintPatternId,
  mintReceiptId,
  mintRunId,
  mintWorkUnitId,
  type LearnedPatternRecord,
  type RetrospectiveNoteRecord,
} from "../src/core/index.ts"
import { sha256Hex } from "../src/core/crypto.ts"
import {
  checkpointAndClose,
  openControlPlaneStore,
  queryBlobParseCacheBatch,
  queryClassificationTags,
  queryEcosystemEdges,
  queryLivingArtifacts,
  queryModuleHierarchy,
  queryWorktreeFileEntries,
  upsertWorkUnit,
} from "../src/store/index.ts"
import { queryHubSnapshot } from "../src/store/readonly.ts"
import {
  DEFAULT_BLOB_EXTRACTOR_VERSION,
  applyPatchBlock,
  attributeCommitBatch,
  attributeDelta,
  classifyChangeSector,
  classifyCommitClosure,
  classifyDeltaMateriality,
  computeBatchPatchIds,
  computeCoveredPathsSha256,
  computeDirtyTreeDigest,
  computePolyglotCoChange,
  createLexicalBlobExtractor,
  ensurePortableGitattributes,
  enumerateWorktrees,
  exportPortableLayer,
  formatGitTrailers,
  importPortableLayer,
  indexCommitHistory,
  inspectRepositoryGitIdentity,
  isClosureCommit,
  linkWorkingTreeDeltaChain,
  parseCommitTrailers,
  parseConventionalHeader,
  parseGitTrailers,
  parsePatchBlocks,
  queryCoChangeNeighborsFromDb,
  runStageADeterministicScan,
  scanCodeAtlas,
  scanLivingArtifacts,
  scanModuleNodes,
  scanWorkingTreeDeltas,
  validateAndIngestStageBMap,
  watchGitRepository,
  type GitWatchEvent,
} from "../src/git-intel/index.ts"

const tempDirs: string[] = []

function makeTempDir(prefix = "hivemind-git-intel-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function runGit(cwd: string, args: readonly string[], env?: Record<string, string>): string {
  const proc = Bun.spawnSync(["git", ...args], {
    cwd,
    env: env ? { ...process.env, ...env } : process.env,
    stdout: "pipe",
    stderr: "pipe",
  })
  if (proc.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${proc.stderr.toString("utf8")}`)
  }
  return proc.stdout.toString("utf8").trim()
}

function initGitRepo(dir: string, defaultBranch = "main"): string {
  runGit(dir, ["init", "-b", defaultBranch])
  runGit(dir, ["config", "user.name", "Hivemind Test"])
  runGit(dir, ["config", "user.email", "test@example.com"])
  return dir
}

function commitFile(
  dir: string,
  relPath: string,
  content: string,
  message: string,
  timestampIso = "2026-12-01T10:00:00Z",
): string {
  const abs = path.join(dir, relPath)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, "utf8")
  runGit(dir, ["add", relPath])
  runGit(dir, ["commit", "-m", message], {
    GIT_AUTHOR_DATE: timestampIso,
    GIT_COMMITTER_DATE: timestampIso,
  })
  return runGit(dir, ["rev-parse", "HEAD"])
}

function countGitObjectFiles(gitDir: string): number {
  const objectsDir = path.join(gitDir, "objects")
  if (!existsSync(objectsDir)) return 0
  let total = 0
  for (const entry of readdirSync(objectsDir, { withFileTypes: true })) {
    if (entry.isDirectory() && /^[0-9a-f]{2}$/i.test(entry.name)) {
      total += readdirSync(path.join(objectsDir, entry.name)).length
    } else if (entry.name === "pack") {
      total += readdirSync(path.join(objectsDir, "pack")).length
    }
  }
  return total
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe("E31-04 src/git-intel/ passive watch, worktrees & identity", () => {
  test("throws NotAGitRepoError outside a Git repository", () => {
    const nonGit = makeTempDir("hivemind-nongit-")
    expect(() => inspectRepositoryGitIdentity(nonGit)).toThrow(NotAGitRepoError)
  })

  test("enumerates linked worktrees via git worktree list --porcelain and watches .git/ passively without mutating hooks", async () => {
    const repo = initGitRepo(makeTempDir("hivemind-watch-"))
    commitFile(repo, "README.md", "# Demo\n", "init")
    const linkedWtParent = makeTempDir("hivemind-wt-parent-")
    const linkedWt = path.join(linkedWtParent, "feature-wt")
    runGit(repo, ["worktree", "add", "-b", "feat/passive-watch", linkedWt])

    const identity = inspectRepositoryGitIdentity(repo)
    const worktrees = enumerateWorktrees(repo, identity.projectId)
    expect(worktrees.length).toBe(2)
    expect(worktrees.some((wt) => wt.branch === "main")).toBe(true)
    expect(worktrees.some((wt) => wt.branch === "feat/passive-watch")).toBe(true)

    const hooksConfigProc = Bun.spawnSync(["git", "config", "--get", "core.hooksPath"], {
      cwd: repo,
      stdout: "pipe",
      stderr: "pipe",
    })
    expect(hooksConfigProc.exitCode).not.toBe(0)

    const hooksDirBefore = readdirSync(path.join(repo, ".git", "hooks")).sort()
    const events: GitWatchEvent[] = []
    const watcher = watchGitRepository(repo, {
      debounceMs: 120,
      onChange: (ev) => events.push(ev),
    })

    try {
      expect(watcher.watchedPaths.length).toBeGreaterThan(0)
      commitFile(repo, "src/app.ts", "export const v = 1\n", "feat: add app")
      await new Promise((r) => setTimeout(r, 320))
      expect(events.length).toBeGreaterThanOrEqual(1)

      const hooksConfigAfter = Bun.spawnSync(["git", "config", "--get", "core.hooksPath"], {
        cwd: repo,
        stdout: "pipe",
        stderr: "pipe",
      })
      expect(hooksConfigAfter.exitCode).not.toBe(0)
      expect(readdirSync(path.join(repo, ".git", "hooks")).sort()).toEqual(hooksDirBefore)
    } finally {
      watcher.close()
      expect(watcher.isClosed()).toBe(true)
    }

    const countAfterClose = events.length
    commitFile(repo, "src/app.ts", "export const v = 2\n", "feat: post close")
    await new Promise((r) => setTimeout(r, 250))
    expect(events.length).toBe(countAfterClose)
  })
})

describe("E31-04 CommitBatch, patch-id rewrite tracking, trailers & 6 sectors", () => {
  test("classifies all 6 ChangeSectors and parses standard Git trailers", () => {
    expect(classifyChangeSector("src/core/index.ts")).toBe("code")
    expect(classifyChangeSector("test/git-intel.test.ts")).toBe("test")
    expect(classifyChangeSector("docs/architecture.md")).toBe("docs")
    expect(classifyChangeSector("tsconfig.json")).toBe("config")
    expect(classifyChangeSector(".github/workflows/ci.yml")).toBe("infra")
    expect(classifyChangeSector("dist/bundle.min.js")).toBe("generated")

    const parsed = parseGitTrailers(
      [
        "Implement passive git tracking",
        "",
        "Work-Unit: wu_gitintel_12345678",
        "Harness: antigravity",
        "Verified-By: rcpt_abcdef123456",
      ].join("\n"),
      "feat: passive git tracking (#42)",
    )
    expect(parsed.workUnitRef).toBe("wu_gitintel_12345678")
    expect(parsed.harness).toBe("antigravity")
    expect(parsed.verifiedBy).toBe("rcpt_abcdef123456")
    expect(parsed.prNumber).toBe(42)
  })

  test("marks rebased, amended, and squash-merged commits unreachable with superseded_by_sha and migrates work_unit_id", () => {
    const repo = initGitRepo(makeTempDir("hivemind-rewrite-"))
    const dbPath = path.join(makeTempDir("hivemind-db-"), "control-plane.sqlite")
    const db = openControlPlaneStore(dbPath)
    try {
      const baseSha = commitFile(repo, "README.md", "# Repo\n", "chore: root", "2026-12-01T10:00:00Z")
      const identity = inspectRepositoryGitIdentity(repo)
      const wuId = mintWorkUnitId("feature-rewrite", sha256Hex("feature-rewrite").slice(0, 8))

      runStageADeterministicScan({ repoRoot: repo, db })
      upsertWorkUnit(db, {
        work_unit_id: wuId,
        project_id: identity.projectId,
        slug: "feature-rewrite",
        title: "Feature rewrite survival",
        kind: "ticket",
        external_ref: null,
        status: "active",
        branch: "feat/rewrite",
        base_commit_sha: baseSha,
        latest_commit_sha: null,
        target_modules_json: '["src"]',
        updated_at: Date.now(),
      })

      // 1) Rebase scenario
      runGit(repo, ["checkout", "-b", "feat/rebase-branch", baseSha])
      const oldRebaseSha = commitFile(
        repo,
        "src/feature.ts",
        "export const feat = 1\n",
        `feat: rebase target\n\nWork-Unit: ${wuId}\nHarness: opencode`,
        "2026-12-01T10:05:00Z",
      )
      indexCommitHistory({ repoRoot: repo, projectId: identity.projectId, db })

      // Advance main and rebase feat/rebase-branch onto it
      runGit(repo, ["checkout", "main"])
      commitFile(repo, "docs/changelog.md", "v1\n", "docs: advance main", "2026-12-01T10:06:00Z")
      runGit(repo, ["checkout", "feat/rebase-branch"])
      runGit(repo, ["rebase", "main"])
      const newRebasedSha = runGit(repo, ["rev-parse", "HEAD"])
      expect(newRebasedSha).not.toBe(oldRebaseSha)

      // 2) Amend scenario (message/content tweaked, same parent)
      const preAmendSha = commitFile(
        repo,
        "src/amend-me.ts",
        "export const amendVal = 1\n",
        `feat: before amend\n\nWork-Unit: ${wuId}`,
        "2026-12-01T10:07:00Z",
      )
      indexCommitHistory({ repoRoot: repo, projectId: identity.projectId, db })
      writeFileSync(path.join(repo, "src/amend-me.ts"), "export const amendVal = 2\n", "utf8")
      runGit(repo, ["add", "src/amend-me.ts"])
      runGit(repo, ["commit", "--amend", "-m", "feat: after amend (no trailer)"], {
        GIT_AUTHOR_DATE: "2026-12-01T10:08:00Z",
        GIT_COMMITTER_DATE: "2026-12-01T10:08:00Z",
      })
      const postAmendSha = runGit(repo, ["rev-parse", "HEAD"])
      expect(postAmendSha).not.toBe(preAmendSha)

      indexCommitHistory({ repoRoot: repo, projectId: identity.projectId, db })

      const oldRebaseRow = db
        .query("SELECT is_reachable, superseded_by_sha FROM commit_batch WHERE project_id = ? AND commit_sha = ?")
        .get(identity.projectId, oldRebaseSha) as { is_reachable: number; superseded_by_sha: string | null }
      expect(oldRebaseRow.is_reachable).toBe(0)
      expect(oldRebaseRow.superseded_by_sha).toBe(newRebasedSha)

      const oldAmendRow = db
        .query("SELECT is_reachable, superseded_by_sha FROM commit_batch WHERE project_id = ? AND commit_sha = ?")
        .get(identity.projectId, preAmendSha) as { is_reachable: number; superseded_by_sha: string | null }
      expect(oldAmendRow.is_reachable).toBe(0)
      expect(oldAmendRow.superseded_by_sha).toBe(postAmendSha)

      const newAmendRow = db
        .query("SELECT workstream_id FROM commit_batch WHERE project_id = ? AND commit_sha = ?")
        .get(identity.projectId, postAmendSha) as { workstream_id: string | null }
      expect(newAmendRow.workstream_id).toBe(wuId)

      // 3) Squash-merge scenario
      runGit(repo, ["checkout", "main"])
      runGit(repo, ["checkout", "-b", "feat/squash-me"])
      const sq1 = commitFile(
        repo,
        "src/squash-a.ts",
        "export const a = 10\n",
        `feat: part 1\n\nWork-Unit: ${wuId}`,
        "2026-12-01T10:09:00Z",
      )
      const sq2 = commitFile(
        repo,
        "src/squash-b.ts",
        "export const b = 20\n",
        "feat: part 2",
        "2026-12-01T10:10:00Z",
      )
      indexCommitHistory({ repoRoot: repo, projectId: identity.projectId, db })

      runGit(repo, ["checkout", "main"])
      runGit(repo, ["merge", "--squash", "feat/squash-me"])
      runGit(repo, ["commit", "-m", "feat: squash merged feature"], {
        GIT_AUTHOR_DATE: "2026-12-01T10:11:00Z",
        GIT_COMMITTER_DATE: "2026-12-01T10:11:00Z",
      })
      const squashSha = runGit(repo, ["rev-parse", "HEAD"])
      runGit(repo, ["branch", "-D", "feat/squash-me"])

      const result = indexCommitHistory({ repoRoot: repo, projectId: identity.projectId, db })
      expect(result.supersededCommits.length).toBeGreaterThan(0)

      const sq1Row = db
        .query("SELECT is_reachable, superseded_by_sha FROM commit_batch WHERE project_id = ? AND commit_sha = ?")
        .get(identity.projectId, sq1) as { is_reachable: number; superseded_by_sha: string | null }
      const sq2Row = db
        .query("SELECT is_reachable, superseded_by_sha FROM commit_batch WHERE project_id = ? AND commit_sha = ?")
        .get(identity.projectId, sq2) as { is_reachable: number; superseded_by_sha: string | null }
      expect(sq1Row.is_reachable).toBe(0)
      expect(sq1Row.superseded_by_sha).toBe(squashSha)
      expect(sq2Row.is_reachable).toBe(0)
      expect(sq2Row.superseded_by_sha).toBe(squashSha)

      const squashRow = db
        .query("SELECT workstream_id FROM commit_batch WHERE project_id = ? AND commit_sha = ?")
        .get(identity.projectId, squashSha) as { workstream_id: string | null }
      expect(squashRow.workstream_id).toBe(wuId)
    } finally {
      checkpointAndClose(db)
    }
  })

  test("computes 50 sync + async remaining git patch-id --stable values cleanly", async () => {
    const repo = initGitRepo(makeTempDir("hivemind-patchid-"))
    const shas: string[] = []
    for (let i = 1; i <= 55; i += 1) {
      shas.push(
        commitFile(
          repo,
          "src/counter.ts",
          `export const count = ${i}\n`,
          `chore: commit ${i}`,
          `2026-12-01T10:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}Z`,
        ),
      )
    }

    const syncMap = computeBatchPatchIds(repo, shas.slice(0, 5))
    expect(syncMap.size).toBe(5)

    const dbPath = path.join(makeTempDir("hivemind-patchid-db-"), "control-plane.sqlite")
    const db = openControlPlaneStore(dbPath)
    try {
      const identity = inspectRepositoryGitIdentity(repo)
      runStageADeterministicScan({ repoRoot: repo, db, computeAsyncPatchIds: false })
      const indexed = indexCommitHistory({
        repoRoot: repo,
        projectId: identity.projectId,
        db,
        syncPatchIdLimit: 50,
        asyncPatchIdLimit: 450,
        computeAsyncPatchIds: true,
      })
      const syncPopulated = db
        .query("SELECT COUNT(*) AS cnt FROM commit_batch WHERE project_id = ? AND patch_id IS NOT NULL")
        .get(identity.projectId) as { cnt: number }
      expect(syncPopulated.cnt).toBe(50)

      expect(indexed.pendingPatchIdPromise).not.toBeNull()
      await indexed.pendingPatchIdPromise
      const allPopulated = db
        .query("SELECT COUNT(*) AS cnt FROM commit_batch WHERE project_id = ? AND patch_id IS NOT NULL")
        .get(identity.projectId) as { cnt: number }
      expect(allPopulated.cnt).toBe(55)
    } finally {
      checkpointAndClose(db)
    }
  })
})

describe("E31-04 delta-attr & salvaged SHA-256 hash-chain solver", () => {
  test("parses/applies patch blocks, attributes agent vs external edits, and isolates untracked noise", () => {
    const blocks = parsePatchBlocks(
      [
        "*** Begin Patch",
        "*** Update File: src/app.ts",
        "@@",
        "-export const x = 1",
        "+export const x = 2",
        "*** End Patch",
      ].join("\n"),
    )
    expect(blocks.length).toBe(1)
    const applied = applyPatchBlock(blocks[0]!, "export const x = 1\n")
    expect(applied.ok).toBe(true)
    if (applied.ok) {
      expect(applied.content).toBe("export const x = 2\n")
    }

    const runId = mintRunId("opencode", "111122223333")
    const afterHash = sha256Hex("export const x = 2\n")
    const attr = attributeDelta({
      path: "src/app.ts",
      current: afterHash,
      currentContent: "export const x = 2\n",
      baseline: new Map([["src/app.ts", sha256Hex("export const x = 1\n")]]),
      runLedger: [
        {
          session: runId,
          path: "src/app.ts",
          op: "modify",
          tool: "edit",
          before: sha256Hex("export const x = 1\n"),
          after: afterHash,
          scope: "file",
          t: 1000,
        },
      ],
      otherLedger: [],
      shellWrites: new Map(),
      runStart: 500,
      mtime: 1000,
    })
    expect(attr.attribution).toBe("agent")
    expect(attr.fresh).toBe("fresh")

    expect(classifyDeltaMateriality(".claude/skills/foo/SKILL.md", "??").materiality).toBe("noise")
    expect(classifyDeltaMateriality(".hivemind/map.md", "??").materiality).toBe("noise")
    expect(classifyDeltaMateriality(".planning/screenshots/verify.png", "??").materiality).toBe("noise")
    expect(classifyDeltaMateriality(".env.local", "??").materiality).toBe("blocked")
    expect(classifyDeltaMateriality("src/core/new.ts", " M").materiality).toBe("material")
    expect(classifyDeltaMateriality("docs/guide.md", " M").materiality).toBe("context")

    const repo = initGitRepo(makeTempDir("hivemind-delta-"))
    commitFile(repo, "src/main.ts", "export const a = 1\n", "init")
    writeFileSync(path.join(repo, "src/main.ts"), "export const a = 2\n", "utf8")
    mkdirSync(path.join(repo, ".claude/skills/noise"), { recursive: true })
    writeFileSync(path.join(repo, ".claude/skills/noise/SKILL.md"), "# noise\n", "utf8")
    mkdirSync(path.join(repo, ".planning/screenshots"), { recursive: true })
    writeFileSync(path.join(repo, ".planning/screenshots/s1.png"), "png", "utf8")

    const identity = inspectRepositoryGitIdentity(repo)
    const wt = enumerateWorktrees(repo, identity.projectId)[0]!
    const deltaScan = scanWorkingTreeDeltas({
      repoRoot: repo,
      worktreeId: wt.worktree_id,
      runId,
      runStart: 500,
      runLedger: [
        {
          session: runId,
          path: "src/main.ts",
          op: "modify",
          tool: "edit",
          before: sha256Hex("export const a = 1\n"),
          after: sha256Hex("export const a = 2\n"),
          scope: "file",
          t: 1000,
        },
      ],
    })
    expect(deltaScan.materialDirtyCount).toBe(1)
    expect(deltaScan.noiseDirtyCount).toBe(2)
    const material = deltaScan.deltas.find((d) => d.rel_path === "src/main.ts")
    expect(material?.materiality).toBe("material")
    expect(material?.attribution_kind).toBe("agent")
    expect(material?.attributing_run_id).toBe(runId)
  })
})

describe("E31-04 polyglot cochange, zero-YAML Stage A & Git-validated Stage B", () => {
  test("mines polyglot co-change edges across all sectors with canonical path_a < path_b", () => {
    const repo = initGitRepo(makeTempDir("hivemind-cochange-"))
    const dbPath = path.join(makeTempDir("hivemind-cochange-db-"), "control-plane.sqlite")
    const db = openControlPlaneStore(dbPath)
    try {
      runGit(repo, ["commit", "--allow-empty", "-m", "empty"])
      const identity = inspectRepositoryGitIdentity(repo)
      runStageADeterministicScan({ repoRoot: repo, db })

      const commits = [
        { hash: "1".repeat(40), files: ["src/worker.py", "tests/test_worker.py", "pyproject.toml"] },
        { hash: "2".repeat(40), files: ["src/worker.py", "tests/test_worker.py", ".github/workflows/ci.yml"] },
        { hash: "3".repeat(40), files: ["src/worker.py", "docs/worker.md"] },
      ]
      const res = computePolyglotCoChange({
        repoRoot: repo,
        projectId: identity.projectId,
        db,
        commitsOverride: commits,
      })
      // E4 default: co_commits >= 2 filters out single-commit edges
      expect(res.edges.length).toBe(1)
      for (const edge of res.edges) {
        expect(edge.path_a < edge.path_b).toBe(true)
        expect(edge.co_commits).toBeGreaterThanOrEqual(2)
      }
      const pyTestEdge = res.edges.find(
        (e) => e.path_a === "src/worker.py" && e.path_b === "tests/test_worker.py",
      )
      expect(pyTestEdge?.co_commits).toBe(2)
      expect(pyTestEdge?.prob_b_given_a).toBeCloseTo(2 / 3, 4)
      expect(pyTestEdge?.prob_a_given_b).toBeCloseTo(1, 4)

      const neighbors = queryCoChangeNeighborsFromDb(db, identity.projectId, ["src/worker.py"], 10)
      expect(neighbors[0]?.neighborPath).toBe("tests/test_worker.py")
    } finally {
      checkpointAndClose(db)
    }
  })

  test("discovers polyglot ModuleNodes, zero-YAML RepoDoc kinds/freshness, leaves 0 repo files, and rejects hallucinated Stage B payloads", () => {
    const repo = initGitRepo(makeTempDir("hivemind-scan-"))
    // Polyglot manifests + CODEOWNERS + zero-YAML docs
    writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({ name: "root-app", scripts: { test: "bun test" } }, null, 2),
      "utf8",
    )
    mkdirSync(path.join(repo, "services/billing"), { recursive: true })
    writeFileSync(
      path.join(repo, "services/billing/Cargo.toml"),
      '[package]\nname = "billing-rs"\nversion = "0.1.0"\n',
      "utf8",
    )
    writeFileSync(path.join(repo, "services/billing/src_lib.rs"), "pub fn bill() -> i32 { 1 }\n", "utf8")
    mkdirSync(path.join(repo, "ml"), { recursive: true })
    writeFileSync(
      path.join(repo, "ml/pyproject.toml"),
      '[project]\nname = "ml-py"\n[tool.pytest.ini_options]\ntestpaths = ["tests"]\n',
      "utf8",
    )
    writeFileSync(path.join(repo, "ml/model.py"), "def predict():\n    return 1\n", "utf8")
    mkdirSync(path.join(repo, ".github/workflows"), { recursive: true })
    writeFileSync(path.join(repo, ".github/CODEOWNERS"), "/services/billing/ @billing-team\n", "utf8")
    writeFileSync(path.join(repo, ".github/workflows/ci.yml"), "name: CI\non: [push]\n", "utf8")

    // Zero-YAML docs
    mkdirSync(path.join(repo, "docs/adr"), { recursive: true })
    writeFileSync(path.join(repo, "README.md"), "# Polyglot Repo\n\nOverview of billing-rs and ml-py.\n", "utf8")
    writeFileSync(path.join(repo, "AGENTS.md"), "# Agent Rules\n\nAlways verify before commit.\n", "utf8")
    writeFileSync(
      path.join(repo, "docs/adr/ADR-0001-use-rust.md"),
      "# Use Rust for Billing\n\nWe use services/billing for latency.\n",
      "utf8",
    )

    runGit(repo, ["add", "."])
    runGit(repo, ["commit", "-m", "feat: initial polyglot repo"], {
      GIT_AUTHOR_DATE: "2026-12-01T10:00:00Z",
      GIT_COMMITTER_DATE: "2026-12-01T10:00:00Z",
    })

    // Advance code in services/billing after ADR commit -> code_drifted
    const headSha = commitFile(
      repo,
      "services/billing/src_lib.rs",
      "pub fn bill() -> i32 { 2 }\n",
      "feat: update billing logic",
      "2026-12-01T10:10:00Z",
    )

    const dbPath = path.join(makeTempDir("hivemind-scan-db-"), "control-plane.sqlite")
    const db = openControlPlaneStore(dbPath)
    try {
      const scan = runStageADeterministicScan({ repoRoot: repo, db })
      expect(scan.project.init_stage).toBe("A_deterministic")
      expect(existsSync(path.join(repo, ".hivemind"))).toBe(false)
      expect(runGit(repo, ["status", "--porcelain"])).toBe("")

      const modules = scanModuleNodes({ repoRoot: repo, projectId: scan.project.project_id, headSha })
      expect(modules.some((m) => m.language_primary === "rust" && m.owner_hint === "@billing-team")).toBe(true)
      expect(modules.some((m) => m.language_primary === "python")).toBe(true)
      expect(modules.some((m) => m.root_path === ".github/workflows" && m.kind === "infra")).toBe(true)

      const living = scanLivingArtifacts({ repoRoot: repo, projectId: scan.project.project_id, modules, headSha })
      const adrArt = living.artifacts.find((a) => a.rel_path === "docs/adr/ADR-0001-use-rust.md")
      const agentsArt = living.artifacts.find((a) => a.rel_path === "AGENTS.md")
      expect(adrArt?.artifact_family).toBe("architecture_decision")
      expect(adrArt?.artifact_subtype).toBe("adr")
      expect(agentsArt?.artifact_family).toBe("constitution")
      // README.md and .github/workflows/ci.yml must NOT be admitted as living_artifact
      expect(living.artifacts.some((a) => a.rel_path === "README.md")).toBe(false)
      expect(living.artifacts.some((a) => a.rel_path === ".github/workflows/ci.yml")).toBe(false)

      // Hallucinated path in Stage B must throw ValidationError with ZERO DB mutation
      expect(() =>
        validateAndIngestStageBMap(
          repo,
          {
            base_commit_sha: headSha,
            modules: [
              {
                root_path: "services/nonexistent-hallucinated",
                name: "ghost",
                kind: "service",
                language_primary: "rust",
              },
            ],
          },
          { db },
        ),
      ).toThrow(ValidationError)

      // Hallucinated commit SHA in Stage B must throw ValidationError
      expect(() =>
        validateAndIngestStageBMap(
          repo,
          {
            base_commit_sha: "deadbeef".repeat(5),
            modules: [
              {
                root_path: "services/billing",
                name: "billing-service",
                kind: "service",
                language_primary: "rust",
              },
            ],
          },
          { db },
        ),
      ).toThrow(ValidationError)

      const hubBeforeValid = queryHubSnapshot(db, { projectId: scan.project.project_id })
      expect(hubBeforeValid.project?.init_stage).toBe("A_deterministic")

      // Valid Stage B succeeds
      const stageB = validateAndIngestStageBMap(
        repo,
        {
          base_commit_sha: headSha,
          modules: [
            {
              root_path: "services/billing",
              name: "billing-domain",
              kind: "domain",
              language_primary: "rust",
              entrypoints: ["services/billing/src_lib.rs"],
              test_commands: ["cargo test"],
            },
          ],
          decisions: [
            {
              summary: "Keep billing isolated in Rust crate",
              target_ref: "services/billing",
              evidence_ref: headSha,
            },
          ],
        },
        { db },
      )
      expect(stageB.modulesUpdated).toBe(1)
      expect(stageB.decisionsRecorded).toBe(1)

      const hubAfterValid = queryHubSnapshot(db, { projectId: scan.project.project_id })
      expect(hubAfterValid.project?.init_stage).toBe("B_enriched")
      expect(hubAfterValid.modules.find((m) => m.root_path === "services/billing")?.source).toBe("agent_enriched")
    } finally {
      checkpointAndClose(db)
    }
  })
})

describe("E31-04 Parallel Method 1 O(dirty) receipt-digest", () => {
  test("handles clean/dirty/untracked files, excludes .hivemind/.planning, skips gitlinks & broken symlinks safely, and creates 0 git objects", async () => {
    const subRepo = initGitRepo(makeTempDir("hivemind-submod-"))
    commitFile(subRepo, "sub.txt", "submodule content\n", "init submodule")

    const repo = initGitRepo(makeTempDir("hivemind-digest-"))
    commitFile(repo, "src/index.ts", "export const ok = true\n", "init main")

    // Add submodule gitlink (mode 160000) safely via update-index --cacheinfo or git submodule
    const subSha = runGit(subRepo, ["rev-parse", "HEAD"])
    mkdirSync(path.join(repo, "vendor/sub"), { recursive: true })
    writeFileSync(path.join(repo, "vendor/sub/README"), "placeholder\n", "utf8")
    runGit(repo, ["update-index", "--add", "--cacheinfo", `160000,${subSha},vendor/sub`])
    runGit(repo, ["commit", "-m", "chore: add gitlink submodule"])

    // Add valid and broken symlinks
    symlinkSync("src/index.ts", path.join(repo, "src/link-ok.ts"))
    symlinkSync("src/does-not-exist.ts", path.join(repo, "src/link-broken.ts"))

    // Add excluded .hivemind/ & .planning/ files that MUST NOT alter digest
    mkdirSync(path.join(repo, ".hivemind"), { recursive: true })
    writeFileSync(path.join(repo, ".hivemind/map.md"), "ignored\n", "utf8")
    mkdirSync(path.join(repo, ".planning"), { recursive: true })
    writeFileSync(path.join(repo, ".planning/scratch.md"), "ignored\n", "utf8")

    const gitDir = path.join(repo, ".git")
    const objCountBefore = countGitObjectFiles(gitDir)

    const d1 = await computeDirtyTreeDigest(repo)
    // Modify excluded .planning file -> digest MUST remain identical
    writeFileSync(path.join(repo, ".planning/scratch.md"), "ignored v2\n", "utf8")
    const d2 = await computeDirtyTreeDigest(repo)
    expect(d2.dirtyTreeDigest).toBe(d1.dirtyTreeDigest)

    // Modify tracked file -> digest MUST change
    writeFileSync(path.join(repo, "src/index.ts"), "export const ok = false\n", "utf8")
    const d3 = await computeDirtyTreeDigest(repo)
    expect(d3.dirtyTreeDigest).not.toBe(d1.dirtyTreeDigest)

    // -uno mode ignores untracked files
    writeFileSync(path.join(repo, "src/untracked-new.ts"), "export const u = 1\n", "utf8")
    const withUntracked = await computeDirtyTreeDigest(repo, { includeUntracked: true })
    const trackedOnly = await computeDirtyTreeDigest(repo, { includeUntracked: false })
    expect(withUntracked.dirtyTreeDigest).not.toBe(trackedOnly.dirtyTreeDigest)

    // ZERO git write-tree object pollution
    const objCountAfter = countGitObjectFiles(gitDir)
    expect(objCountAfter).toBe(objCountBefore)

    // Covered paths sha256 safely handles regular files and skips non-regular files
    expect(lstatSync(path.join(repo, "vendor/sub")).isDirectory()).toBe(true)
    const covered = computeCoveredPathsSha256(repo, [
      "src/index.ts",
      "vendor/sub",
      "src/link-broken.ts",
    ])
    expect(covered["src/index.ts"]).toBe(sha256Hex("export const ok = false\n"))
    expect(covered["vendor/sub"]).toBeUndefined()
    expect(covered["src/link-broken.ts"]).toBeUndefined()
  })
})

describe("E31-04 opt-in --portable layer & fail-closed scrubbing", () => {
  test("writes scrubbed .hivemind/{map.md,decisions.jsonl,patterns.jsonl} + .gitattributes merge=union and refuses secret-only payloads", () => {
    const repo = initGitRepo(makeTempDir("hivemind-portable-"))
    commitFile(repo, "src/app.ts", "export const a = 1\n", "init")
    const identity = inspectRepositoryGitIdentity(repo)
    const scan = runStageADeterministicScan({ repoRoot: repo })

    const decision: RetrospectiveNoteRecord = {
      retro_id: mintDecisionId(sha256Hex("dec-1").slice(0, 12)),
      project_id: identity.projectId,
      kind: "decision",
      scope: "project",
      target_ref: "/Users/alice/repo/src/app.ts",
      category: "architecture",
      summary: "Use key ghp_AbCdEfGhIjKlMnOpQrStUvWxYz123456 with alice@example.com carefully",
      evidence_ref: scan.project.last_head_sha ?? "a".repeat(40),
      status: "active",
      updated_at: 1_760_000_000_000,
    }
    const pattern: LearnedPatternRecord = {
      pattern_id: mintPatternId("build", sha256Hex("pat-1").slice(0, 10)),
      project_id: identity.projectId,
      module_id: null,
      category: "build",
      trigger_glob: "src/**/*.ts",
      normalized_sig: "ts2304",
      symptom: "Missing export in /Users/alice/repo/src/app.ts",
      root_cause: "Bearer superSecretTokenValue12345 leaked in fixture",
      failing_receipt_id: mintReceiptId(sha256Hex("fail").slice(0, 12)),
      repair_diff_summary: "Added export",
      repair_commit_sha: scan.project.last_head_sha,
      passing_receipt_id: mintReceiptId(sha256Hex("pass").slice(0, 12)),
      fix_rule: "Always export public types",
      occurrences: 1,
      last_seen_at: 1_760_000_000_000,
    }

    const attrResult = ensurePortableGitattributes(repo)
    expect(attrResult.updated).toBe(true)
    expect(readFileSync(path.join(repo, ".gitattributes"), "utf8")).toContain("*.jsonl merge=union")
    expect(ensurePortableGitattributes(repo).updated).toBe(false)

    const exp = exportPortableLayer({
      repoRoot: repo,
      project: scan.project,
      modules: scan.modules,
      decisions: [decision],
      patterns: [pattern],
    })
    expect(exp.decisionsWritten).toBe(1)
    expect(exp.patternsWritten).toBe(1)

    const decisionsText = readFileSync(path.join(repo, ".hivemind/decisions.jsonl"), "utf8")
    const patternsText = readFileSync(path.join(repo, ".hivemind/patterns.jsonl"), "utf8")
    expect(decisionsText).not.toContain("ghp_AbCdEfGhIjKlMnOpQrStUvWxYz123456")
    expect(decisionsText).not.toContain("alice@example.com")
    expect(decisionsText).not.toContain("/Users/alice")
    expect(decisionsText).toContain("[REDACTED:GITHUB_TOKEN]")
    expect(decisionsText).toContain("[REDACTED:EMAIL]")
    expect(patternsText).not.toContain("superSecretTokenValue12345")
    expect(patternsText).toContain("[REDACTED:BEARER_TOKEN]")

    const imported = importPortableLayer(repo, identity.projectId)
    expect(imported.decisions.length).toBe(1)
    expect(imported.patterns.length).toBe(1)

    const trailers = formatGitTrailers({
      workUnitId: "wu_demo_12345678",
      harness: "antigravity",
      verifiedBy: "rcpt_abcdef123456",
    })
    expect(trailers).toBe(
      "Work-Unit: wu_demo_12345678\nHarness: antigravity\nVerified-By: rcpt_abcdef123456",
    )

    // Fail-closed refusal on secret-only decision summary
    expect(() =>
      exportPortableLayer({
        repoRoot: repo,
        project: scan.project,
        modules: scan.modules,
        decisions: [
          {
            ...decision,
            retro_id: mintDecisionId(sha256Hex("dec-secret").slice(0, 12)),
            summary: "ghp_AbCdEfGhIjKlMnOpQrStUvWxYz123456",
          },
        ],
        patterns: [],
      }),
    ).toThrow(SecretRedactionRefusalError)
  })
})

describe("PLAN-E33-STAB-01 git-intel truth: trailing trailers, FK-safe cold init, async write scheduler, noise-free digest & atomic-rename watcher", () => {
  test("parses Work-Unit only from trailing Git trailer paragraph and avoids FK crashes on unknown Work-Unit during cold init", () => {
    const proseOnly = parseGitTrailers(
      [
        "Documented Work-Unit: wu_prose_12345678 in the first paragraph.",
        "",
        "Work-Unit: wu_middle_87654321",
        "",
        "Final paragraph is plain prose so none of the above is a trailer block.",
      ].join("\n"),
      "docs: explain trailers",
    )
    expect(proseOnly.workUnitRef).toBeNull()
    expect(proseOnly.trailers).toEqual({})

    const mixedLastPara = parseGitTrailers(
      "Not a trailer line\nWork-Unit: wu_mixed_12345678",
      "chore: mixed paragraph",
    )
    expect(mixedLastPara.workUnitRef).toBeNull()

    const validTrailer = parseGitTrailers(
      "Body summary.\n\nWork-Unit: wu_real_12345678\nHarness: opencode",
      "feat: real trailer",
    )
    expect(validTrailer.workUnitRef).toBe("wu_real_12345678")
    expect(validTrailer.harness).toBe("opencode")

    // Cold init with unknown Work-Unit trailer MUST NOT crash with SQLITE_CONSTRAINT_FOREIGNKEY
    const repo = initGitRepo(makeTempDir("hivemind-wu-fk-"))
    commitFile(
      repo,
      "src/a.ts",
      "export const a = 1\n",
      "feat: carry unknown work unit\n\nWork-Unit: wu_unknown_deadbeef\nHarness: claude",
    )
    const dbPath = path.join(makeTempDir("hivemind-wu-fk-db-"), "control-plane.sqlite")
    const db = openControlPlaneStore(dbPath)
    try {
      const scan = runStageADeterministicScan({ repoRoot: repo, db, computeAsyncPatchIds: false })
      expect(scan.commitBatches).toHaveLength(1)
      expect(scan.commitBatches[0]!.work_unit_id).toBeNull()
      expect(JSON.parse(scan.commitBatches[0]!.trailers_json)).toEqual({
        "Work-Unit": "wu_unknown_deadbeef",
        Harness: "claude",
      })

      // Once a real work_unit exists in DB, indexing resolves both ID and slug trailers cleanly
      const wuId = mintWorkUnitId("my-slice", sha256Hex("my-slice").slice(0, 8))
      upsertWorkUnit(db, {
        work_unit_id: wuId,
        project_id: scan.project.project_id,
        slug: "my-slice",
        title: "My Slice",
        kind: "ticket",
        external_ref: null,
        status: "active",
        branch: "main",
        base_commit_sha: scan.project.last_head_sha,
        latest_commit_sha: null,
        target_modules_json: "[]",
        updated_at: Date.now(),
      })
      commitFile(repo, "src/b.ts", "export const b = 2\n", "feat: resolve by slug\n\nWork-Unit: my-slice")
      const indexed = indexCommitHistory({
        repoRoot: repo,
        projectId: scan.project.project_id,
        db,
        computeAsyncPatchIds: false,
      })
      const slugBatch = indexed.batches.find((b) => b.summary === "feat: resolve by slug")
      expect(slugBatch?.work_unit_id).toBe(wuId)
    } finally {
      checkpointAndClose(db)
    }
  })

  test("routes async patch-id DB updates through scheduleAsyncWrite and preserves Stage B enrichment across Stage A refreshes", async () => {
    const repo = initGitRepo(makeTempDir("hivemind-sched-"))
    let headSha = ""
    for (let i = 1; i <= 5; i += 1) {
      headSha = commitFile(
        repo,
        "src/counter.ts",
        `export const n = ${i}\n`,
        `chore: step ${i}`,
        `2026-12-01T12:00:0${i}Z`,
      )
    }

    const dbPath = path.join(makeTempDir("hivemind-sched-db-"), "control-plane.sqlite")
    const db = openControlPlaneStore(dbPath)
    try {
      let scheduledCalls = 0
      const scheduleAsyncWrite = async (fn: () => void): Promise<void> => {
        scheduledCalls += 1
        await Promise.resolve()
        fn()
      }

      const scan = runStageADeterministicScan({
        repoRoot: repo,
        db,
        computeAsyncPatchIds: true,
        scheduleAsyncWrite,
      })
      const idx = indexCommitHistory({
        repoRoot: repo,
        projectId: scan.project.project_id,
        db,
        syncPatchIdLimit: 2,
        asyncPatchIdLimit: 10,
        computeAsyncPatchIds: true,
        scheduleAsyncWrite,
      })
      expect(idx.pendingPatchIdPromise).not.toBeNull()
      await idx.pendingPatchIdPromise
      expect(scheduledCalls).toBe(1)

      const populated = db
        .query("SELECT COUNT(*) AS cnt FROM commit_batch WHERE project_id = ? AND patch_id IS NOT NULL")
        .get(scan.project.project_id) as { cnt: number }
      expect(populated.cnt).toBe(5)

      // Stage B enrichment survives subsequent Stage A deterministic scan
      validateAndIngestStageBMap(
        repo,
        {
          base_commit_sha: headSha,
          modules: [
            {
              root_path: ".",
              name: "Enriched Root",
              kind: "domain",
              language_primary: "typescript",
              entrypoints: ["src/counter.ts"],
              test_commands: ["bun test"],
              owner_hint: "@core",
            },
          ],
        },
        { db },
      )
      runStageADeterministicScan({ repoRoot: repo, db, computeAsyncPatchIds: false })
      const hub = queryHubSnapshot(db, { projectId: scan.project.project_id })
      expect(hub.project?.init_stage).toBe("B_enriched")
      expect(hub.modules.find((m) => m.root_path === ".")?.name).toBe("Enriched Root")
      expect(hub.modules.find((m) => m.root_path === ".")?.source).toBe("agent_enriched")
    } finally {
      checkpointAndClose(db)
    }
  })

  test("computeDirtyTreeDigest excludes noise files classified by delta-attr (.DS_Store, session-*.md, .local-builds/, .worktree/, *-rollback-*)", async () => {
    const repo = initGitRepo(makeTempDir("hivemind-digest-noise-"))
    commitFile(repo, "src/index.ts", "export const ok = true\n", "init")

    const cleanDigest = await computeDirtyTreeDigest(repo)

    writeFileSync(path.join(repo, ".DS_Store"), "mac-finder-noise\n", "utf8")
    writeFileSync(path.join(repo, "session-export.md"), "# export\n", "utf8")
    mkdirSync(path.join(repo, ".local-builds"), { recursive: true })
    writeFileSync(path.join(repo, ".local-builds/bundle.js"), "console.log(1)\n", "utf8")
    mkdirSync(path.join(repo, ".worktree/lane-1"), { recursive: true })
    writeFileSync(path.join(repo, ".worktree/lane-1/tmp.ts"), "export const x = 1\n", "utf8")
    mkdirSync(path.join(repo, "e2-rollback-snap"), { recursive: true })
    writeFileSync(path.join(repo, "e2-rollback-snap/old.ts"), "export const old = 1\n", "utf8")

    const noisyDigest = await computeDirtyTreeDigest(repo)
    expect(noisyDigest.dirtyTreeDigest).toBe(cleanDigest.dirtyTreeDigest)
    expect(noisyDigest.dirtyFiles).toEqual([])
  })

  test("watchGitRepository watches directories only, ignores lock/objects/FETCH_HEAD, and survives atomic .git/HEAD renames", async () => {
    const repo = initGitRepo(makeTempDir("hivemind-watch-atomic-"))
    commitFile(repo, "src/app.ts", "export const v = 1\n", "init")

    const events: GitWatchEvent[] = []
    const watcher = watchGitRepository(repo, {
      debounceMs: 100,
      onChange: (ev) => events.push(ev),
    })

    try {
      // Must NEVER watch .git/HEAD or .git/index files directly (all watchedPaths are directories)
      for (const p of watcher.watchedPaths) {
        expect(lstatSync(p).isDirectory()).toBe(true)
        expect(p.endsWith(`${path.sep}HEAD`)).toBe(false)
        expect(p.endsWith(`${path.sep}index`)).toBe(false)
      }

      // Noise inside .git (lock files, objects, FETCH_HEAD) must NOT trigger callbacks
      writeFileSync(path.join(repo, ".git", "FETCH_HEAD"), "dummy\n", "utf8")
      writeFileSync(path.join(repo, ".git", "index.lock"), "dummy\n", "utf8")
      rmSync(path.join(repo, ".git", "index.lock"), { force: true })
      await new Promise((r) => setTimeout(r, 220))
      expect(events.length).toBe(0)

      // Repeated atomic HEAD renames (branch switch + new branch + commit) keep firing events
      runGit(repo, ["checkout", "-b", "feat/branch-one"])
      await new Promise((r) => setTimeout(r, 250))
      const afterFirstSwitch = events.length
      expect(afterFirstSwitch).toBeGreaterThanOrEqual(1)

      runGit(repo, ["checkout", "main"])
      await new Promise((r) => setTimeout(r, 250))
      expect(events.length).toBeGreaterThan(afterFirstSwitch)
    } finally {
      watcher.close()
    }
  })

  test("remediation: computeCoveredPathsSha256 blocks symlink escapes/NUL/traversal while allowing src/a..b.ts, and parseGitTrailers handles cherry-pick + continuation lines", () => {
    const outsideDir = makeTempDir("hivemind-outside-")
    const outsideSecret = path.join(outsideDir, "secret.txt")
    writeFileSync(outsideSecret, "TOP_SECRET_OUTSIDE\n", "utf8")

    const repo = initGitRepo(makeTempDir("hivemind-path-safety-"))
    commitFile(repo, "src/a..b.ts", "export const dotdot = 1\n", "feat: allow double-dot filename")
    symlinkSync(outsideSecret, path.join(repo, "src/escape-file.ts"))
    symlinkSync(path.join(outsideDir, "nonexistent-dangling.txt"), path.join(repo, "src/escape-dangling.ts"))
    symlinkSync(outsideDir, path.join(repo, "escape-dir"))
    symlinkSync("../hop2", path.join(repo, "src/hop1"))
    symlinkSync(outsideSecret, path.join(repo, "hop2"))

    // Legitimate filename with ".." inside a segment succeeds
    const okCovered = computeCoveredPathsSha256(repo, ["src/a..b.ts"])
    expect(okCovered["src/a..b.ts"]).toBe(sha256Hex("export const dotdot = 1\n"))

    // All traversal, NUL, absolute outside, symlink, dangling-symlink, dir-symlink, and chained-symlink escapes throw ValidationError
    for (const badPath of [
      "../secret.txt",
      "src/../../secret.txt",
      "src/a.ts\0bad",
      outsideSecret,
      "src/escape-file.ts",
      "src/escape-dangling.ts",
      "escape-dir/secret.txt",
      "src/hop1",
    ]) {
      expect(() => computeCoveredPathsSha256(repo, [badPath])).toThrow(ValidationError)
    }

    // parseGitTrailers accepts (cherry picked from commit ...) and indented continuation lines
    const cherryPicked = parseGitTrailers(
      [
        "Backport fix to release branch.",
        "",
        "Work-Unit: wu_backport_12345678",
        "Harness: opencode",
        "Verified-By: rcpt_abc123",
        "  (extra continuation note)",
        "(cherry picked from commit 0123456789abcdef0123456789abcdef01234567)",
      ].join("\n"),
      "fix: backport",
    )
    expect(cherryPicked.workUnitRef).toBe("wu_backport_12345678")
    expect(cherryPicked.harness).toBe("opencode")
    expect(cherryPicked.verifiedBy).toBe("rcpt_abc123 (extra continuation note)")

    // Indented block with no preceding trailer is not parsed as a trailer block
    const orphanIndent = parseGitTrailers("  indented line\nWork-Unit: wu_ignored_12345678", "chore: code sample")
    expect(orphanIndent.workUnitRef).toBeNull()
  })
})

describe("E42-03 Engine A: Two-Tier ModuleBoundary, Blob-SHA Polyglot Code Atlas, Filtered CoChange & LivingArtifactScanner", () => {
  test("Two-tier ModuleBoundary discovers > 1 module in single-manifest multi-package repo, expands workspaces, and links parent_module_id", () => {
    const repo = initGitRepo(makeTempDir("hivemind-e4-modules-"))
    writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({ name: "mono-root", workspaces: ["packages/*", "apps/*"], scripts: { test: "bun test" } }, null, 2),
      "utf8",
    )
    const files: Record<string, string> = {
      "src/core/index.ts": "export const coreReady = true\n",
      "src/store/index.ts": "export const storeReady = true\n",
      "packages/shared/index.ts": "export const sharedId = 1\n",
      "apps/web/main.ts": "export const appBoot = () => true\n",
      "services/auth/server.go": "package auth\nfunc VerifyToken() bool { return true }\n",
      "internal/metrics/collector.go": "package metrics\nfunc RecordGauge() {}\n",
      "infra/terraform/main.tf": 'resource "aws_s3_bucket" "artifacts" {\n  bucket = "hm-artifacts"\n}\n',
      "deploy/Dockerfile": "FROM oven/bun:1.2\nEXPOSE 8080\nENV HIVEMIND_PORT=8080\n",
      ".github/workflows/ci.yml": "name: CI\non: [push]\njobs:\n  verify:\n    runs-on: ubuntu-latest\n",
      ".github/CODEOWNERS": "/src/core/ @core-team\n/services/auth/ @auth-team\n",
    }
    for (const [rel, content] of Object.entries(files)) {
      const abs = path.join(repo, rel)
      mkdirSync(path.dirname(abs), { recursive: true })
      writeFileSync(abs, content, "utf8")
    }
    runGit(repo, ["add", "."])
    runGit(repo, ["commit", "-m", "feat: single-manifest multi-package monorepo"])

    const dbPath = path.join(makeTempDir("hivemind-e4-mod-db-"), "control-plane.sqlite")
    const db = openControlPlaneStore(dbPath)
    try {
      const scan = runStageADeterministicScan({ repoRoot: repo, db, computeAsyncPatchIds: false })
      const mods = queryModuleHierarchy(db, scan.project.project_id)
      expect(mods.length).toBeGreaterThanOrEqual(8)

      const rootMod = mods.find((m) => m.root_path === ".")
      expect(rootMod).toBeDefined()
      expect(rootMod?.kind).toBe("workspace")
      expect(rootMod?.parent_module_id).toBeNull()

      for (const expectedRoot of [
        "src/core",
        "src/store",
        "packages/shared",
        "apps/web",
        "services/auth",
        "internal/metrics",
        "infra/terraform",
        "deploy",
        ".github/workflows",
      ]) {
        const mod = mods.find((m) => m.root_path === expectedRoot)
        expect(mod).toBeDefined()
        expect(mod?.parent_module_id).toBe(rootMod!.module_id)
      }
      expect(mods.find((m) => m.root_path === "src/core")?.owner_hint).toBe("@core-team")
      expect(mods.find((m) => m.root_path === "services/auth")?.owner_hint).toBe("@auth-team")
    } finally {
      checkpointAndClose(db)
    }
  })

  test("Blob-SHA CodeAtlasEngine isolates per-worktree entries across branches, invalidates on extractorVersion bump, extracts polyglot exports/imports/contracts/test_covers, and caches incrementally", () => {
    const repo = initGitRepo(makeTempDir("hivemind-e4-atlas-"))
    writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({ name: "atlas-repo", scripts: { test: "bun test" } }),
      "utf8",
    )
    const initialFiles: Record<string, string> = {
      "src/core/contracts.ts": [
        "export interface UserPayload { id: string }",
        'export const USER_ROUTE = "/api/v1/users"',
        'export const DAEMON_CHANNEL = "hivemind-substrate.daemon"',
        "export function getEnvPort() { return process.env.HIVEMIND_PORT }",
      ].join("\n"),
      "src/api/routes.ts": [
        'import { USER_ROUTE, type UserPayload } from "../core/contracts.ts"',
        'app.get("/api/v1/users", () => ({ ok: true }))',
        'export async function handleUsers(p: UserPayload) { return `${USER_ROUTE}:${p.id}` }',
      ].join("\n"),
      "src/workers/sync.py": [
        "import os",
        "from typing import Dict",
        'TABLE_SQL = "SELECT * FROM living_artifact WHERE project_id = ?"',
        "def run_sync(cfg: Dict[str, str]):",
        '    return os.environ["HIVEMIND_PORT"]',
      ].join("\n"),
      "services/auth/handler.go": [
        "package auth",
        'import "os"',
        "func CheckSession() string {",
        '    return os.Getenv("HIVEMIND_PORT")',
        "}",
      ].join("\n"),
      "services/billing/lib.rs": [
        "use std::env;",
        "pub fn charge_invoice() -> bool {",
        '    let _ = env::var("HIVEMIND_PORT");',
        "    true",
        "}",
      ].join("\n"),
      "services/jvm/Main.kt": [
        "package com.hivemind.jvm",
        "import kotlin.collections.List",
        "class BillingController {",
        "  fun health(): String = \"ok\"",
        "}",
      ].join("\n"),
      "db/schema.sql": [
        "CREATE TABLE IF NOT EXISTS living_artifact (artifact_id TEXT PRIMARY KEY);",
        "SELECT artifact_id FROM living_artifact;",
      ].join("\n"),
      "infra/Dockerfile": "FROM oven/bun:1.2\nEXPOSE 9090\nENV HIVEMIND_PORT=9090\n",
      "infra/main.tf": 'resource "aws_sqs_queue" "events" {\n  name = "events"\n}\n',
      ".github/workflows/ci.yml": "name: CI\non: [push]\njobs:\n  unit_test:\n    runs-on: ubuntu-latest\n",
      "test/api-routes.test.ts": [
        'import { expect, test } from "bun:test"',
        'import { handleUsers } from "../src/api/routes.ts"',
        'test("handleUsers", async () => { expect(await handleUsers({ id: "1" })).toContain("/api/v1/users") })',
      ].join("\n"),
    }
    for (const [rel, content] of Object.entries(initialFiles)) {
      const abs = path.join(repo, rel)
      mkdirSync(path.dirname(abs), { recursive: true })
      writeFileSync(abs, content, "utf8")
    }
    runGit(repo, ["add", "."])
    runGit(repo, ["commit", "-m", "feat: polyglot atlas baseline"])

    // Create linked worktree on feat/alt with different content at src/core/contracts.ts
    const wtParent = makeTempDir("hivemind-e4-wt-")
    const featWt = path.join(wtParent, "feat-alt")
    runGit(repo, ["worktree", "add", "-b", "feat/alt", featWt])
    commitFile(
      featWt,
      "src/core/contracts.ts",
      'export const FEAT_ONLY_TOKEN = "alt-branch"\nexport const USER_ROUTE = "/api/v2/users"\n',
      "feat: diverge contracts on alt branch",
    )

    const dbPath = path.join(makeTempDir("hivemind-e4-atlas-db-"), "control-plane.sqlite")
    const db = openControlPlaneStore(dbPath)
    try {
      const first = runStageADeterministicScan({ repoRoot: repo, db, computeAsyncPatchIds: false })
      expect(first.blobCacheMisses).toBeGreaterThanOrEqual(10)

      const mainWt = first.worktrees.find((w) => w.branch === "main")!
      const altWt = first.worktrees.find((w) => w.branch === "feat/alt")!
      expect(mainWt).toBeDefined()
      expect(altWt).toBeDefined()

      const mainEntries = queryWorktreeFileEntries(db, { projectId: first.project.project_id, worktreeId: mainWt.worktree_id })
      const altEntries = queryWorktreeFileEntries(db, { projectId: first.project.project_id, worktreeId: altWt.worktree_id })
      const mainContract = mainEntries.find((e) => e.rel_path === "src/core/contracts.ts")!
      const altContract = altEntries.find((e) => e.rel_path === "src/core/contracts.ts")!
      expect(mainContract.blob_sha).not.toBe(altContract.blob_sha)

      const cachedMap = queryBlobParseCacheBatch(db, [
        { blob_sha: mainContract.blob_sha, extractor_version: DEFAULT_BLOB_EXTRACTOR_VERSION },
        { blob_sha: altContract.blob_sha, extractor_version: DEFAULT_BLOB_EXTRACTOR_VERSION },
      ])
      const mainParsed = cachedMap.get(`${mainContract.blob_sha}:${DEFAULT_BLOB_EXTRACTOR_VERSION}`)!
      const altParsed = cachedMap.get(`${altContract.blob_sha}:${DEFAULT_BLOB_EXTRACTOR_VERSION}`)!
      expect(JSON.parse(mainParsed.exports_json)).toContain("UserPayload")
      expect(JSON.parse(altParsed.exports_json)).toContain("FEAT_ONLY_TOKEN")
      expect(JSON.parse(altParsed.exports_json)).not.toContain("UserPayload")

      // Verify polyglot language extraction (Python, Go, Rust, Kotlin, SQL, Docker, Terraform, YAML)
      const pyEntry = mainEntries.find((e) => e.rel_path === "src/workers/sync.py")!
      const goEntry = mainEntries.find((e) => e.rel_path === "services/auth/handler.go")!
      const rsEntry = mainEntries.find((e) => e.rel_path === "services/billing/lib.rs")!
      const ktEntry = mainEntries.find((e) => e.rel_path === "services/jvm/Main.kt")!
      const sqlEntry = mainEntries.find((e) => e.rel_path === "db/schema.sql")!
      const tfEntry = mainEntries.find((e) => e.rel_path === "infra/main.tf")!
      const parsedPoly = queryBlobParseCacheBatch(db, [
        { blob_sha: pyEntry.blob_sha, extractor_version: DEFAULT_BLOB_EXTRACTOR_VERSION },
        { blob_sha: goEntry.blob_sha, extractor_version: DEFAULT_BLOB_EXTRACTOR_VERSION },
        { blob_sha: rsEntry.blob_sha, extractor_version: DEFAULT_BLOB_EXTRACTOR_VERSION },
        { blob_sha: ktEntry.blob_sha, extractor_version: DEFAULT_BLOB_EXTRACTOR_VERSION },
        { blob_sha: sqlEntry.blob_sha, extractor_version: DEFAULT_BLOB_EXTRACTOR_VERSION },
        { blob_sha: tfEntry.blob_sha, extractor_version: DEFAULT_BLOB_EXTRACTOR_VERSION },
      ])
      expect(JSON.parse(parsedPoly.get(`${pyEntry.blob_sha}:${DEFAULT_BLOB_EXTRACTOR_VERSION}`)!.exports_json)).toContain("run_sync")
      expect(JSON.parse(parsedPoly.get(`${goEntry.blob_sha}:${DEFAULT_BLOB_EXTRACTOR_VERSION}`)!.exports_json)).toContain("CheckSession")
      expect(JSON.parse(parsedPoly.get(`${rsEntry.blob_sha}:${DEFAULT_BLOB_EXTRACTOR_VERSION}`)!.exports_json)).toContain("charge_invoice")
      expect(JSON.parse(parsedPoly.get(`${ktEntry.blob_sha}:${DEFAULT_BLOB_EXTRACTOR_VERSION}`)!.exports_json)).toContain("BillingController")
      expect(JSON.parse(parsedPoly.get(`${sqlEntry.blob_sha}:${DEFAULT_BLOB_EXTRACTOR_VERSION}`)!.contract_tokens_json)).toContain("sql_table:living_artifact")
      expect(JSON.parse(parsedPoly.get(`${tfEntry.blob_sha}:${DEFAULT_BLOB_EXTRACTOR_VERSION}`)!.contract_tokens_json)).toContain("tf_resource:aws_sqs_queue.events")

      // Cross-module imports, contract_ref, and test_covers edges in ecosystem_edge
      const coreMod = first.modules.find((m) => m.root_path === "src/core")!
      const apiMod = first.modules.find((m) => m.root_path === "src/api")!
      const apiEdges = queryEcosystemEdges(db, { nodeId: apiMod.module_id, projectId: first.project.project_id })
      expect(apiEdges.some((e) => e.edge_kind === "imports" && e.src_id === apiMod.module_id && e.dst_id === coreMod.module_id)).toBe(true)
      expect(apiEdges.some((e) => e.edge_kind === "contract_ref")).toBe(true)
      expect(apiEdges.some((e) => e.edge_kind === "test_covers" && e.dst_id === apiMod.module_id)).toBe(true)

      // Incremental re-scan with 1 changed blob hits cache for unchanged blobs
      commitFile(repo, "src/api/routes.ts", 'import { USER_ROUTE } from "../core/contracts.ts"\nexport const v = 2\n', "chore: small edit")
      const second = runStageADeterministicScan({ repoRoot: repo, db, computeAsyncPatchIds: false })
      expect(second.blobCacheHits).toBeGreaterThanOrEqual(10)
      expect(second.blobCacheMisses).toBe(1)

      // Bumping extractorVersion invalidates stale cache entries cleanly
      const baseExtractor = createLexicalBlobExtractor()
      const bumpedAtlas = scanCodeAtlas({
        repoRoot: repo,
        projectId: first.project.project_id,
        worktrees: second.worktrees,
        modules: second.modules,
        db,
        extractor: {
          version: "e4-lexical-v3",
          canHandle: (p) => baseExtractor.canHandle(p),
          extract: (inp) => baseExtractor.extract(inp),
        },
      })
      expect(bumpedAtlas.cacheHits).toBe(0)
      expect(bumpedAtlas.cacheMisses).toBeGreaterThanOrEqual(10)
    } finally {
      checkpointAndClose(db)
    }
  })

  test("Filtered CoChangeEdge enforces co_commits >= 2, max_files <= 15, and excludes .audit/, STATE.md, STRUCTURE.md, UAT.md, and session-*.json", () => {
    const repo = initGitRepo(makeTempDir("hivemind-e4-cochange-"))
    const dbPath = path.join(makeTempDir("hivemind-e4-cochange-db-"), "control-plane.sqlite")
    const db = openControlPlaneStore(dbPath)
    try {
      runGit(repo, ["commit", "--allow-empty", "-m", "empty"])
      const identity = inspectRepositoryGitIdentity(repo)
      runStageADeterministicScan({ repoRoot: repo, db, computeAsyncPatchIds: false })

      const bulkFiles = Array.from({ length: 16 }, (_, idx) => `src/bulk_${idx}.ts`)
      const res = computePolyglotCoChange({
        repoRoot: repo,
        projectId: identity.projectId,
        db,
        commitsOverride: [
          { hash: "a".repeat(40), files: ["src/a.ts", "src/b.ts", ".audit/report.md", "STATE.md", "STRUCTURE.md", "UAT.md", "session-1.json"] },
          { hash: "b".repeat(40), files: ["src/a.ts", "src/b.ts", ".audit/report.md", "STATE.md", "STRUCTURE.md", "UAT.md", "session-1.json"] },
          { hash: "c".repeat(40), files: ["src/a.ts", "src/single.ts"] },
          { hash: "d".repeat(40), files: bulkFiles },
          { hash: "e".repeat(40), files: bulkFiles },
        ],
      })
      expect(res.commitsSkippedBulk).toBe(2)
      expect(res.edges).toHaveLength(1)
      expect(res.edges[0]?.path_a).toBe("src/a.ts")
      expect(res.edges[0]?.path_b).toBe("src/b.ts")
      expect(res.edges[0]?.co_commits).toBe(2)
    } finally {
      checkpointAndClose(db)
    }
  })

  test("LivingArtifactScanner admits all 9 families, rejects 100 .audit/ + session-*.json noise rows, binds nested AGENTS/GLOSSARY to modules, links parent hierarchy & covered_digest, indexes labels/triage roles, and flags CONTRADICTS_CODE", () => {
    const repo = initGitRepo(makeTempDir("hivemind-e4-living-"))
    const write = (rel: string, content: string) => {
      const abs = path.join(repo, rel)
      mkdirSync(path.dirname(abs), { recursive: true })
      writeFileSync(abs, content, "utf8")
    }

    write("package.json", JSON.stringify({ name: "living-repo", scripts: { test: "bun test" } }))
    write("src/auth/index.ts", "export function authenticateUser() { return true }\n")
    write("AGENTS.md", "# Root Constitution\n\nFollow rules.\n")
    write("src/auth/AGENTS.md", "# Auth Module Rules\n\nUses `src/auth/index.ts` and `authenticateUser()`.\n")
    write("GLOSSARY.md", "# Root Glossary\n\n- **Token:** Auth token.\n")
    write("src/auth/GLOSSARY.md", "# Auth Glossary\n\n- **Session:** `src/auth/index.ts` session.\n")
    write(".planning/STATE.md", "# State\n\nActive.\n")
    write(".planning/decisions.tsv", "id\tstatus\nADR-001\taccepted\n")
    write("docs/ways-of-work/plan/auth-epic/epic.md", "---\ntitle: Auth Epic\n---\n# Auth Epic\n")
    write("docs/ways-of-work/plan/auth-epic/arch.md", "---\ntitle: Auth Arch\n---\n# Auth Arch\n")
    write("docs/ways-of-work/plan/auth-epic/login/prd.md", "---\ntitle: Login PRD\n---\n# Login PRD\n")
    write("docs/ways-of-work/plan/auth-epic/login/implementation-plan.md", "---\ntitle: Login Plan\n---\n# Login Plan\n")
    write(".planning/SPEC.md", "---\ntitle: Master Spec\n---\n# Master Spec\n")
    write(".planning/phases/auth-p1/auth-p1-SPEC.md", "# Auth Phase Spec\n")
    write(".planning/phases/auth-p1/TICKET-INDEX.md", "# Tickets\n")
    write(
      ".planning/phases/auth-p1/tickets/AUTH-01.md",
      [
        "---",
        "title: Implement Auth Token",
        "status: active",
        "phase: auth-p1",
        "epic: auth-epic",
        "github_issue_num: 101",
        "labels: [ticket, \"phase:auth-p1\", ready-for-agent, \"loop:implement\"]",
        "owner: executor",
        "---",
        "# AUTH-01",
        "",
        "Covers `src/auth/index.ts` and `authenticateUser()`.",
      ].join("\n"),
    )
    write(".planning/research/SUMMARY.md", "# Research Summary\n")
    write(
      ".planning/phases/auth-p1/auth-p1-VERIFICATION.md",
      [
        "---",
        "title: Auth Verification",
        `covered_digest: ${"a".repeat(64)}`,
        "---",
        "# Verification",
        "",
        "Stale reference to `src/auth/deleted-legacy.ts` and `missingLegacyFn()`.",
      ].join("\n"),
    )
    // Non-living noise that MUST NEVER enter living_artifact
    write("README.md", "# Readme\n")
    write("notes/scratch.md", "# Scratch\n")
    write("session-1.json", '{"turns":[]}\n')
    for (let i = 0; i < 100; i += 1) {
      write(`.audit/audit-${String(i).padStart(3, "0")}.md`, `# Audit ${i}\n`)
    }

    runGit(repo, ["add", "."])
    runGit(repo, ["commit", "-m", "feat: living artifact ecosystem fixture"])

    const dbPath = path.join(makeTempDir("hivemind-e4-living-db-"), "control-plane.sqlite")
    const db = openControlPlaneStore(dbPath)
    try {
      const scan = runStageADeterministicScan({ repoRoot: repo, db, computeAsyncPatchIds: false })
      const artifacts = queryLivingArtifacts(db, { projectId: scan.project.project_id, limit: 200 })

      // 0 noise rows in living_artifact
      expect(artifacts.some((a) => a.rel_path.includes(".audit/"))).toBe(false)
      expect(artifacts.some((a) => a.rel_path.includes("session-1.json"))).toBe(false)
      expect(artifacts.some((a) => a.rel_path === "README.md")).toBe(false)
      expect(artifacts.some((a) => a.rel_path === "notes/scratch.md")).toBe(false)

      // All 9 canonical families admitted
      const families = new Set(artifacts.map((a) => a.artifact_family))
      expect(families.size).toBe(9)

      // Nested AGENTS.md & GLOSSARY.md bound to owning_module_id (src/auth)
      const authMod = scan.modules.find((m) => m.root_path === "src/auth")!
      expect(authMod).toBeDefined()
      const nestedAgents = artifacts.find((a) => a.rel_path === "src/auth/AGENTS.md")!
      const nestedGlossary = artifacts.find((a) => a.rel_path === "src/auth/GLOSSARY.md")!
      expect(nestedAgents.owning_module_id).toBe(authMod.module_id)
      expect(nestedGlossary.owning_module_id).toBe(authMod.module_id)

      // Parent hierarchy: epic.md -> arch.md & prd.md -> implementation-plan.md; TICKET-INDEX.md -> Ticket
      const epic = artifacts.find((a) => a.rel_path === "docs/ways-of-work/plan/auth-epic/epic.md")!
      const arch = artifacts.find((a) => a.rel_path === "docs/ways-of-work/plan/auth-epic/arch.md")!
      const prd = artifacts.find((a) => a.rel_path === "docs/ways-of-work/plan/auth-epic/login/prd.md")!
      const implPlan = artifacts.find((a) => a.rel_path === "docs/ways-of-work/plan/auth-epic/login/implementation-plan.md")!
      const ticketIdx = artifacts.find((a) => a.rel_path === ".planning/phases/auth-p1/TICKET-INDEX.md")!
      const ticket = artifacts.find((a) => a.rel_path === ".planning/phases/auth-p1/tickets/AUTH-01.md")!
      expect(arch.parent_artifact_id).toBe(epic.artifact_id)
      expect(prd.parent_artifact_id).toBe(epic.artifact_id)
      expect(implPlan.parent_artifact_id).toBe(prd.artifact_id)
      expect(ticket.parent_artifact_id).toBe(ticketIdx.artifact_id)
      expect(ticket.github_issue_num).toBe(101)

      // Tags indexed in classification_tag (github_label & triage_role)
      const ticketTags = queryClassificationTags(db, {
        projectId: scan.project.project_id,
        entityKind: "living_artifact",
        entityId: ticket.artifact_id,
      })
      expect(ticketTags.some((t) => t.tag_namespace === "triage_role" && t.tag_value === "ready-for-agent")).toBe(true)
      expect(ticketTags.some((t) => t.tag_namespace === "github_label" && t.tag_value === "phase:auth-p1")).toBe(true)
      expect(ticketTags.some((t) => t.tag_namespace === "actor_role" && t.tag_value === "executor")).toBe(true)

      // Verification covered_digest & CONTRADICTS_CODE
      const verif = artifacts.find((a) => a.rel_path === ".planning/phases/auth-p1/auth-p1-VERIFICATION.md")!
      expect(verif.covered_digest).toBe("a".repeat(64))
      expect(verif.fact_verdict).toBe("CONTRADICTS_CODE")
      expect(verif.conflict_state).toBe("ARTIFACT_CODE_CONTRADICTION")
      expect(ticket.fact_verdict).toBe("GROUNDED")
    } finally {
      checkpointAndClose(db)
    }
  })

  test("readBlobText skips git cat-file fallback for binary and oversized (> 512 KB) files present on disk", () => {
    const repo = initGitRepo(makeTempDir("hivemind-e4-binary-oversize-"))
    mkdirSync(path.join(repo, "assets"), { recursive: true })
    mkdirSync(path.join(repo, "src"), { recursive: true })
    writeFileSync(path.join(repo, "assets/icon.bin"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]))
    writeFileSync(path.join(repo, "assets/huge.ts"), `export const s = "${"a".repeat(600_000)}"\n`, "utf8")
    writeFileSync(path.join(repo, "src/ok.ts"), "export const ok = 1\n", "utf8")
    runGit(repo, ["add", "."])
    runGit(repo, ["commit", "-m", "chore: add binary and huge files"])

    const dbPath = path.join(makeTempDir("hivemind-e4-bin-db-"), "control-plane.sqlite")
    const db = openControlPlaneStore(dbPath)
    const origSpawnSync = Bun.spawnSync
    let catFileCalls = 0
    ;(Bun as unknown as { spawnSync: typeof Bun.spawnSync }).spawnSync = ((cmd: unknown, ...rest: unknown[]) => {
      if (Array.isArray(cmd) && cmd[0] === "git" && cmd[1] === "cat-file" && cmd[2] === "blob") {
        catFileCalls += 1
      }
      return (origSpawnSync as (...a: unknown[]) => ReturnType<typeof Bun.spawnSync>)(cmd, ...rest)
    }) as typeof Bun.spawnSync
    try {
      const scan = runStageADeterministicScan({ repoRoot: repo, db, computeAsyncPatchIds: false })
      expect(catFileCalls).toBe(0)
      expect(scan.worktreeFileEntries.length).toBe(3)
      const entries = queryWorktreeFileEntries(db, { projectId: scan.project.project_id })
      const binEntry = entries.find((e) => e.rel_path === "assets/icon.bin")!
      const hugeEntry = entries.find((e) => e.rel_path === "assets/huge.ts")!
      const cache = queryBlobParseCacheBatch(db, [
        { blob_sha: binEntry.blob_sha, extractor_version: DEFAULT_BLOB_EXTRACTOR_VERSION },
        { blob_sha: hugeEntry.blob_sha, extractor_version: DEFAULT_BLOB_EXTRACTOR_VERSION },
      ])
      expect(JSON.parse(cache.get(`${binEntry.blob_sha}:${DEFAULT_BLOB_EXTRACTOR_VERSION}`)!.exports_json)).toEqual([])
      expect(JSON.parse(cache.get(`${hugeEntry.blob_sha}:${DEFAULT_BLOB_EXTRACTOR_VERSION}`)!.exports_json)).toEqual([])
    } finally {
      ;(Bun as unknown as { spawnSync: typeof Bun.spawnSync }).spawnSync = origSpawnSync
      checkpointAndClose(db)
    }
  })

  test("doc-scan.ts is deleted and every src/git-intel/lib/*.ts file is strictly < 400 LOC", () => {
    const libDir = path.resolve(import.meta.dir, "../src/git-intel/lib")
    expect(existsSync(path.join(libDir, "doc-scan.ts"))).toBe(false)
    for (const file of readdirSync(libDir)) {
      if (!file.endsWith(".ts")) continue
      const lines = readFileSync(path.join(libDir, file), "utf8").replace(/\r?\n$/, "").split(/\r?\n/).length
      expect(lines).toBeLessThan(400)
    }
  })
})

describe("E43-02 /atomic-git-commit forensic trailers, 4-tier attribution, patch-id lineage & WorkingTreeDelta chains", () => {
  test("parses conventional headers and all forensic trailers with cherry-pick and continuation lines", () => {
    const header = parseConventionalHeader("feat(git-intel)!: implement forensic trailers")
    expect(header).toEqual({
      type: "feat",
      scope: "git-intel",
      breaking: true,
      outcome: "implement forensic trailers",
      raw: "feat(git-intel)!: implement forensic trailers",
    })
    expect(parseConventionalHeader("WIP merge stuff")).toBeNull()

    const body = [
      "Implement trailer extraction and attribution.",
      "",
      "Ticket: E43-02, E43-03",
      "Issue: #142",
      "ADR: ADR-010, ADR-012",
      "Spec: REQ-E4-07",
      "Spec: REQ-E4-12",
      "TDD: green",
      "Finding: RF-SUB-11",
      "Verified-by: rcpt_abcdef123456",
      "  (bun test test/git-intel.test.ts)",
      "Workstream: ws_e4-3-loop_deadbeef",
      "Workflow-Loop: loop_123456abcdef",
      "Work-Unit: wu_legacy_12345678",
      "Harness: opencode",
      "(cherry picked from commit 0123456789abcdef0123456789abcdef01234567)",
    ].join("\n")

    const parsed = parseCommitTrailers(body, "feat(git-intel): forensic trailers (#142)")
    expect(parsed.header?.type).toBe("feat")
    expect(parsed.header?.scope).toBe("git-intel")
    expect(parsed.header?.outcome).toBe("forensic trailers (#142)")
    expect(parsed.tickets).toEqual(["E43-02", "E43-03"])
    expect(parsed.issues).toEqual(["#142"])
    expect(parsed.adrs).toEqual(["ADR-010", "ADR-012"])
    expect(parsed.specs).toEqual(["REQ-E4-07", "REQ-E4-12"])
    expect(parsed.findings).toEqual(["RF-SUB-11"])
    expect(parsed.tddPhase).toBe("green")
    expect(parsed.verifiedBy).toBe("rcpt_abcdef123456 (bun test test/git-intel.test.ts)")
    expect(parsed.workstreamRef).toBe("ws_e4-3-loop_deadbeef")
    expect(parsed.workflowLoopRef).toBe("loop_123456abcdef")
    expect(parsed.workUnitRef).toBe("wu_legacy_12345678")
    expect(parsed.harness).toBe("opencode")
    expect(parsed.prNumber).toBe(142)
  })

  test("classifies closure commits (docs(state), Verified-by:, UAT) while rejecting mid-burst TDD: red", () => {
    expect(isClosureCommit({ summary: "docs(state): close E4.3 checkpoint", body: "" })).toBe(true)
    expect(isClosureCommit({ summary: "feat(core): land autosplit", body: "Body\n\nVerified-by: rcpt_123456abcdef" })).toBe(true)
    expect(isClosureCommit({ summary: "chore(uat): mark slice ready", body: "Body\n\nUAT: passed" })).toBe(true)

    const tddRed = classifyCommitClosure({
      summary: "test(git-intel): add failing regression",
      body: "Body\n\nTDD: red\nVerified-by: rcpt_should_not_close",
    })
    expect(tddRed.isClosure).toBe(false)
    expect(tddRed.isMidBurstTddRed).toBe(true)
    expect(isClosureCommit({ summary: "test(git-intel): add failing regression", body: "Body\n\nTDD: red" })).toBe(false)
    expect(isClosureCommit({ summary: "feat(git-intel): partial impl", body: "Body\n\nTDD: green" })).toBe(false)
  })

  test("enforces deterministic 4-tier attributeCommitBatch priority (trailer/hook 1.0 -> window_overlap 0.90 -> single_writer 0.75 -> external_git)", () => {
    const t0 = 1_760_000_000_000
    const shaA = sha256Hex("file-a")
    const shaB = sha256Hex("file-b")
    const workstreams = [
      { workstreamId: "ws_alpha_11112222", slug: "alpha", externalRef: "E43-02", branch: "feat/alpha" },
      { workstreamId: "ws_beta_33334444", slug: "beta", externalRef: "E43-99", branch: "feat/beta" },
    ]
    const runs = [
      {
        runId: "run_opencode_111122223333",
        rootRunId: "run_opencode_111122223333",
        harness: "opencode",
        workstreamId: "ws_alpha_11112222",
        workflowLoopId: "loop_111122223333",
        worktreeId: "wt_main_00000001",
        createdAt: t0,
        completedAt: t0 + 30_000,
        touchedPaths: ["src/a.ts", "src/b.ts"],
        deltaHashes: new Map<string, string | null>([
          ["src/a.ts", shaA],
          ["src/b.ts", shaB],
        ]),
      },
      {
        runId: "run_claude_444455556666",
        rootRunId: "run_claude_444455556666",
        harness: "claude",
        workstreamId: "ws_beta_33334444",
        workflowLoopId: "loop_444455556666",
        worktreeId: "wt_main_00000001",
        createdAt: t0 + 1_000,
        completedAt: t0 + 40_000,
        touchedPaths: ["src/c.ts"],
        deltaHashes: new Map<string, string | null>(),
      },
    ]

    // Tier 1a: Explicit trailer (confidence = 1.0)
    const trailerAttr = attributeCommitBatch({
      commitSha: "a".repeat(40),
      committedAt: t0 + 15_000,
      paths: ["src/unrelated.ts"],
      parsedTrailers: parseCommitTrailers("Body\n\nTicket: E43-02\nHarness: antigravity", "feat(core): ticket link"),
      workstreams,
      runs,
    })
    expect(trailerAttr.attributionMethod).toBe("trailer")
    expect(trailerAttr.confidence).toBe(1.0)
    expect(trailerAttr.workstreamId).toBe("ws_alpha_11112222")
    expect(trailerAttr.attributedHarness).toBe("antigravity")

    // Tier 1b: Synchronous PostToolUse hook match (confidence = 1.0)
    const hookAttr = attributeCommitBatch({
      commitSha: "b".repeat(40),
      committedAt: t0 + 16_000,
      paths: ["src/hooked.ts"],
      parsedTrailers: parseCommitTrailers("", "feat(core): hook commit"),
      hookMatches: [
        {
          commitSha: "b".repeat(40),
          runId: "run_opencode_111122223333",
          workstreamId: "ws_alpha_11112222",
          workflowLoopId: "loop_111122223333",
          harness: "opencode",
        },
      ],
      workstreams,
      runs,
    })
    expect(hookAttr.attributionMethod).toBe("hook")
    expect(hookAttr.confidence).toBe(1.0)
    expect(hookAttr.attributedRunId).toBe("run_opencode_111122223333")
    expect(hookAttr.workflowLoopId).toBe("loop_111122223333")

    // Tier 2: Window [created_at - 5s, completed_at + 120s] + >= 50% path/SHA-256 overlap (confidence = 0.90)
    const windowAttr = attributeCommitBatch({
      commitSha: "c".repeat(40),
      committedAt: t0 + 145_000, // within completedAt (t0 + 30s) + 120s = t0 + 150s
      worktreeId: "wt_main_00000001",
      paths: ["src/a.ts", "src/extra.ts"], // 1/2 = 50% overlap
      fileBlobSha256s: new Map([["src/a.ts", shaA]]),
      parsedTrailers: parseCommitTrailers("", "feat(core): window overlap"),
      workstreams,
      runs,
    })
    expect(windowAttr.attributionMethod).toBe("window_overlap")
    expect(windowAttr.confidence).toBe(0.9)
    expect(windowAttr.attributedRunId).toBe("run_opencode_111122223333")
    expect(windowAttr.shaMatchedPaths).toEqual(["src/a.ts"])

    // Tier 3 rejection when 2 concurrent writers exist in the same worktree & window (< 50% overlap) -> external_git
    const multiWriterFallback = attributeCommitBatch({
      commitSha: "d".repeat(40),
      committedAt: t0 + 20_000,
      worktreeId: "wt_main_00000001",
      paths: ["src/completely-different.ts"],
      parsedTrailers: parseCommitTrailers("", "chore: manual commit"),
      workstreams,
      runs,
    })
    expect(multiWriterFallback.attributionMethod).toBe("external_git")
    expect(multiWriterFallback.confidence).toBe(0)

    // Tier 3: Single active writer in worktree within window (confidence = 0.75)
    const singleWriterAttr = attributeCommitBatch({
      commitSha: "e".repeat(40),
      committedAt: t0 + 20_000,
      worktreeId: "wt_main_00000001",
      paths: ["src/new-file.ts"],
      parsedTrailers: parseCommitTrailers("", "feat(core): single writer commit"),
      workstreams,
      runs: [runs[0]!],
    })
    expect(singleWriterAttr.attributionMethod).toBe("single_writer")
    expect(singleWriterAttr.confidence).toBe(0.75)
    expect(singleWriterAttr.attributedRunId).toBe("run_opencode_111122223333")
    expect(singleWriterAttr.workstreamId).toBe("ws_alpha_11112222")

    // Tier 4: Out-of-window -> external_git
    const outOfWindowAttr = attributeCommitBatch({
      commitSha: "f".repeat(40),
      committedAt: t0 + 200_000, // > completedAt + 120s
      worktreeId: "wt_main_00000001",
      paths: ["src/a.ts"],
      parsedTrailers: parseCommitTrailers("", "chore: late external commit"),
      workstreams,
      runs: [runs[0]!],
    })
    expect(outOfWindowAttr.attributionMethod).toBe("external_git")
    expect(outOfWindowAttr.attributedRunId).toBeNull()
  })

  test("persists authored_at, cycle_duration_ms, attribution_method, and preserves workstream_id + workflow_loop_id across git rebase (S7)", () => {
    const repo = initGitRepo(makeTempDir("hivemind-e43-lineage-"))
    const dbPath = path.join(makeTempDir("hivemind-e43-lineage-db-"), "control-plane.sqlite")
    const db = openControlPlaneStore(dbPath)
    try {
      const baseSha = commitFile(repo, "README.md", "# Demo\n", "chore: root", "2026-12-01T10:00:00Z")
      const scan = runStageADeterministicScan({ repoRoot: repo, db, computeAsyncPatchIds: false })
      const projectId = scan.project.project_id
      const now = Date.parse("2026-12-01T10:05:00Z")
      const wsId = `ws_e43-lineage_${sha256Hex("e43-lineage").slice(0, 8)}`
      const loopId = `loop_${sha256Hex("loop-e43").slice(0, 12)}`
      const runId = mintRunId("opencode", sha256Hex("run-e43").slice(0, 12))

      db.query(
        `INSERT INTO workstream (workstream_id, project_id, slug, title, kind, current_stage, status, started_at, last_active_at, updated_at)
         VALUES (?, ?, 'e43-lineage', 'E43 Lineage', 'feature', 'implement', 'active', ?, ?, ?)`,
      ).run(wsId, projectId, now - 60_000, now, now)

      db.query(
        `INSERT INTO execution_run (run_id, project_id, workstream_id, root_run_id, depth, harness, driver, mode, role, status, native_uri, created_at, active_started_at, last_event_at)
         VALUES (?, ?, ?, ?, 0, 'opencode', 'opencode-v2', 'interactive', 'executor', 'running', 'opencode://run', ?, ?, ?)`,
      ).run(runId, projectId, wsId, runId, now - 60_000, now - 60_000, now)

      db.query(
        `INSERT INTO workflow_loop (workflow_loop_id, root_loop_id, project_id, workstream_id, primary_run_id, loop_kind, orchestration_pattern, intent_class, stage, started_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'implement', 'interactive', 'slice_implementation', 'implement', ?, ?)`,
      ).run(loopId, loopId, projectId, wsId, runId, now - 60_000, now)

      runGit(repo, ["checkout", "-b", "feat/lineage", baseSha])
      const oldSha = commitFile(
        repo,
        "src/feature.ts",
        "export const lineage = 1\n",
        `feat(core): implement lineage\n\nWorkstream: ${wsId}\nWorkflow-Loop: ${loopId}\nHarness: opencode\nVerified-by: rcpt_123456abcdef`,
        "2026-12-01T10:05:00Z",
      )
      indexCommitHistory({ repoRoot: repo, projectId, db, computeAsyncPatchIds: false })

      const beforeRebase = db
        .query("SELECT workstream_id, workflow_loop_id, attribution_method, authored_at, cycle_duration_ms, primary_module_id FROM commit_batch WHERE project_id = ? AND commit_sha = ?")
        .get(projectId, oldSha) as {
          workstream_id: string | null
          workflow_loop_id: string | null
          attribution_method: string
          authored_at: number
          cycle_duration_ms: number
          primary_module_id: string | null
        }
      expect(beforeRebase.workstream_id).toBe(wsId)
      expect(beforeRebase.workflow_loop_id).toBe(loopId)
      expect(beforeRebase.attribution_method).toBe("trailer")
      expect(beforeRebase.authored_at).toBe(now)
      expect(beforeRebase.cycle_duration_ms).toBe(60_000)
      expect(beforeRebase.primary_module_id).toBeTruthy()

      // Advance main and rebase without keeping trailers (simulating rewrite/amend)
      runGit(repo, ["checkout", "main"])
      commitFile(repo, "docs/other.md", "note\n", "docs: advance main", "2026-12-01T10:06:00Z")
      runGit(repo, ["checkout", "feat/lineage"])
      runGit(repo, ["rebase", "main"])
      const rebasedSha = runGit(repo, ["rev-parse", "HEAD"])
      expect(rebasedSha).not.toBe(oldSha)

      const res = indexCommitHistory({ repoRoot: repo, projectId, db, computeAsyncPatchIds: false })
      expect(res.supersededCommits.some((s) => s.oldCommitSha === oldSha && s.supersededBySha === rebasedSha && s.migratedWorkflowLoopId === loopId)).toBe(true)

      const oldAfter = db
        .query("SELECT is_reachable, superseded_by_sha FROM commit_batch WHERE project_id = ? AND commit_sha = ?")
        .get(projectId, oldSha) as { is_reachable: number; superseded_by_sha: string | null }
      expect(oldAfter.is_reachable).toBe(0)
      expect(oldAfter.superseded_by_sha).toBe(rebasedSha)

      const newAfter = db
        .query("SELECT workstream_id, workflow_loop_id, attribution_method FROM commit_batch WHERE project_id = ? AND commit_sha = ?")
        .get(projectId, rebasedSha) as { workstream_id: string | null; workflow_loop_id: string | null; attribution_method: string }
      expect(newAfter.workstream_id).toBe(wsId)
      expect(newAfter.workflow_loop_id).toBe(loopId)

      // Idempotent second index pass preserves migrated workstream_id & workflow_loop_id
      indexCommitHistory({ repoRoot: repo, projectId, db, computeAsyncPatchIds: false })
      const afterSecondPass = db
        .query("SELECT workstream_id, workflow_loop_id FROM commit_batch WHERE project_id = ? AND commit_sha = ?")
        .get(projectId, rebasedSha) as { workstream_id: string | null; workflow_loop_id: string | null }
      expect(afterSecondPass.workstream_id).toBe(wsId)
      expect(afterSecondPass.workflow_loop_id).toBe(loopId)
    } finally {
      checkpointAndClose(db)
    }
  })

  test("tracks WorkingTreeDelta SHA-256 chains (first_dirty_at, cleared_at, dirty_duration_ms) with workstream_id and workflow_loop_id", () => {
    const repo = initGitRepo(makeTempDir("hivemind-e43-delta-chain-"))
    commitFile(repo, "src/mod.ts", "export const x = 1\n", "init")
    const identity = inspectRepositoryGitIdentity(repo)
    const wt = enumerateWorktrees(repo, identity.projectId)[0]!
    const runId = mintRunId("opencode", sha256Hex("delta-run").slice(0, 12))
    const wsId = `ws_delta-chain_${sha256Hex("ws-delta").slice(0, 8)}`
    const loopId = `loop_${sha256Hex("loop-delta").slice(0, 12)}`

    const t1 = 1_760_000_000_000
    const content1 = "export const x = 2\n"
    writeFileSync(path.join(repo, "src/mod.ts"), content1, "utf8")
    const scan1 = scanWorkingTreeDeltas({
      repoRoot: repo,
      worktreeId: wt.worktree_id,
      runId,
      workstreamId: wsId,
      workflowLoopId: loopId,
      runStart: t1 - 5_000,
      runLedger: [
        {
          session: runId,
          path: "src/mod.ts",
          op: "modify",
          tool: "edit",
          before: sha256Hex("export const x = 1\n"),
          after: sha256Hex(content1),
          scope: "file",
          t: t1 - 1_000,
        },
      ],
      nowMs: t1,
    })
    expect(scan1.deltas).toHaveLength(1)
    expect(scan1.deltas[0]!.workstream_id).toBe(wsId)
    expect(scan1.deltas[0]!.workflow_loop_id).toBe(loopId)
    expect(scan1.deltas[0]!.first_dirty_at).toBe(t1 - 1_000)
    expect(scan1.deltas[0]!.cleared_at).toBeNull()
    expect(scan1.deltas[0]!.dirty_duration_ms).toBe(1_000)

    // Still dirty at t2
    const t2 = t1 + 5_000
    const scan2 = scanWorkingTreeDeltas({
      repoRoot: repo,
      worktreeId: wt.worktree_id,
      runId,
      previousDeltas: scan1.deltas,
      nowMs: t2,
    })
    expect(scan2.deltas[0]!.first_dirty_at).toBe(t1 - 1_000)
    expect(scan2.deltas[0]!.dirty_duration_ms).toBe(6_000)
    expect(scan2.deltas[0]!.workstream_id).toBe(wsId)
    expect(scan2.deltas[0]!.workflow_loop_id).toBe(loopId)

    // Committed at t3 -> clearedDeltas populated and SHA-256 chain links cleanly
    const t3 = t1 + 12_000
    const commitSha = commitFile(repo, "src/mod.ts", content1, "feat(mod): commit delta")
    const scan3 = scanWorkingTreeDeltas({
      repoRoot: repo,
      worktreeId: wt.worktree_id,
      previousDeltas: scan2.deltas,
      nowMs: t3,
    })
    expect(scan3.deltas).toHaveLength(0)
    expect(scan3.clearedDeltas).toHaveLength(1)
    expect(scan3.clearedDeltas[0]!.cleared_at).toBe(t3)
    expect(scan3.clearedDeltas[0]!.dirty_duration_ms).toBe(13_000)

    const chain = linkWorkingTreeDeltaChain({
      deltas: scan2.deltas,
      commitSha,
      committedAt: t3,
      committedFileHashes: new Map([["src/mod.ts", sha256Hex(content1)]]),
    })
    expect(chain).toHaveLength(1)
    expect(chain[0]!.shaMatched).toBe(true)
    expect(chain[0]!.workstreamId).toBe(wsId)
    expect(chain[0]!.workflowLoopId).toBe(loopId)
    expect(chain[0]!.dirtyDurationMs).toBe(13_000)
  })
})

describe("E46-01 Git-Intel Fixes & ACP Spellings (REQ-E4-12, REQ-E4-14)", () => {
  test("S19: blob-extractors.ts eliminates SQL stopword false positives (a/the/finished/steward) and noisy .agents/expect(received) tokens while keeping real SQL tables", () => {
    const extractor = createLexicalBlobExtractor()

    const tsWithProseAndSql = [
      "// Read from the cache and update finished runs migrated into steward",
      "// Pull a record from a list or join finished rows",
      'import { helper } from "./.agents/skills/helper.ts"',
      'const rows = db.query("SELECT id FROM execution_run JOIN workstream ON workstream.workstream_id = execution_run.workstream_id").all()',
      'db.query("UPDATE living_artifact SET updated_at = 1 WHERE artifact_id = ?").run("art_1")',
      'db.query("INSERT INTO classification_tag VALUES (?)").run("t")',
    ].join("\n")

    const tsOut = extractor.extract({ relPath: "src/store/lib/query.ts", content: tsWithProseAndSql })
    expect(tsOut.contractTokens).toContain("sql_table:execution_run")
    expect(tsOut.contractTokens).toContain("sql_table:workstream")
    expect(tsOut.contractTokens).toContain("sql_table:living_artifact")
    expect(tsOut.contractTokens).toContain("sql_table:classification_tag")
    expect(tsOut.contractTokens).not.toContain("sql_table:a")
    expect(tsOut.contractTokens).not.toContain("sql_table:the")
    expect(tsOut.contractTokens).not.toContain("sql_table:finished")
    expect(tsOut.contractTokens).not.toContain("sql_table:steward")
    expect(tsOut.imports.some((imp) => imp.includes(".agents"))).toBe(false)

    // Markdown files containing prose SQL examples must NEVER emit sql_table:* contracts
    const mdOut = extractor.extract({
      relPath: "docs/guide.md",
      content: "# Guide\nSELECT * FROM the table; UPDATE finished SET ok = 1; INSERT INTO steward VALUES (1);\n",
    })
    expect(mdOut.contractTokens.filter((t) => t.startsWith("sql_table:"))).toEqual([])

    // Noisy test titles like expect(received) or .agents are filtered out of testTargets
    const testOut = extractor.extract({
      relPath: "test/sample.test.ts",
      content: [
        'import { x } from "../src/core/index.ts"',
        'test("expect(received) fails on .agents/skills", () => {})',
        'test("validates auth token expiry", () => {})',
      ].join("\n"),
    })
    expect(testOut.testTargets).toContain("validates auth token expiry")
    expect(testOut.testTargets.some((t) => t.includes("expect(received)") || t.includes(".agents"))).toBe(false)
  })

  test("S17: living-artifacts.ts rejects .agents/**, skills/**, *-FORMAT.md, binds workstream_id, and extracts retrospectiveNotes from living ADR-* & decisions.tsv", () => {
    const repo = initGitRepo(makeTempDir("hivemind-e46-living-"))
    const write = (rel: string, content: string) => {
      const abs = path.join(repo, rel)
      mkdirSync(path.dirname(abs), { recursive: true })
      writeFileSync(abs, content, "utf8")
    }

    write("package.json", JSON.stringify({ name: "living-e46" }))
    write("src/core/index.ts", "export function runCore() { return 1 }\n")
    write(".agents/skills/domain-modeling/ADR-FORMAT.md", "---\ntitle: ADR Template\n---\n# ADR-FORMAT\n")
    write("skills/hivemind-workflow-init/ADR-FORMAT.md", "# Template ADR\n")
    write(
      ".planning/architecture/ADR-014-canvas.md",
      [
        "---",
        "id: ADR-014",
        "kind: adr",
        "title: Session-Bound Trajectory Canvas",
        "status: accepted",
        "---",
        "# ADR-014: Session-Bound Trajectory Canvas",
        "",
        "Replaces retired `src/surfaces/lib/gui/hub-tab.tsx` and `legacyWall()` while using `src/core/index.ts`.",
      ].join("\n"),
    )
    write(
      ".planning/decisions.tsv",
      [
        "id\tdate\tdecision\tstatus",
        "26\t2026-12-07\tAdopt active-session trajectory canvas and click-to-mention chips\taccepted",
      ].join("\n"),
    )
    runGit(repo, ["add", "."])
    runGit(repo, ["commit", "-m", "feat: living artifacts e46 fixture"])

    const identity = inspectRepositoryGitIdentity(repo)
    const modules = scanModuleNodes({ repoRoot: repo, projectId: identity.projectId })
    const wsId = "ws_canvas_12345678"
    const res = scanLivingArtifacts({
      repoRoot: repo,
      projectId: identity.projectId,
      modules,
      workstreamIdByPath: new Map([[".planning/architecture/ADR-014-canvas.md", wsId]]),
    })

    expect(res.artifacts.some((a) => a.rel_path.includes(".agents/"))).toBe(false)
    expect(res.artifacts.some((a) => a.rel_path.includes("skills/"))).toBe(false)
    expect(res.artifacts.some((a) => a.rel_path.includes("-FORMAT.md"))).toBe(false)

    const adr = res.artifacts.find((a) => a.rel_path === ".planning/architecture/ADR-014-canvas.md")!
    expect(adr).toBeDefined()
    expect(adr.workstream_id).toBe(wsId)
    expect(adr.fact_verdict).toBe("PARTIAL_DRIFT")
    expect(adr.conflict_state).toBe("NONE")

    expect(res.retrospectiveNotes.some((n) => n.kind === "decision" && n.target_ref === ".planning/architecture/ADR-014-canvas.md")).toBe(true)
    expect(res.retrospectiveNotes.some((n) => n.kind === "decision" && n.target_ref === ".planning/decisions.tsv" && n.summary.includes("trajectory canvas"))).toBe(true)
  })

  test("S17: commit-batch.ts resolves per-file git_file_event.module_id from each file's own rel_path instead of paths[0]", () => {
    const repo = initGitRepo(makeTempDir("hivemind-e46-commit-mod-"))
    const write = (rel: string, content: string) => {
      const abs = path.join(repo, rel)
      mkdirSync(path.dirname(abs), { recursive: true })
      writeFileSync(abs, content, "utf8")
    }
    write("package.json", JSON.stringify({ name: "multi-mod" }))
    write("src/alpha/a.ts", "export const a = 1\n")
    write("src/beta/b.ts", "export const b = 1\n")
    runGit(repo, ["add", "."])
    runGit(repo, ["commit", "-m", "feat: touch alpha and beta modules together"])

    const identity = inspectRepositoryGitIdentity(repo)
    const modules = scanModuleNodes({ repoRoot: repo, projectId: identity.projectId })
    const alphaMod = modules.find((m) => m.root_path === "src/alpha")!
    const betaMod = modules.find((m) => m.root_path === "src/beta")!
    expect(alphaMod).toBeDefined()
    expect(betaMod).toBeDefined()
    expect(alphaMod.module_id).not.toBe(betaMod.module_id)

    const hist = indexCommitHistory({
      repoRoot: repo,
      projectId: identity.projectId,
      modules,
      computeAsyncPatchIds: false,
    })
    const alphaEv = hist.fileEvents.find((e) => e.rel_path === "src/alpha/a.ts")!
    const betaEv = hist.fileEvents.find((e) => e.rel_path === "src/beta/b.ts")!
    expect(alphaEv.module_id).toBe(alphaMod.module_id)
    expect(betaEv.module_id).toBe(betaMod.module_id)
  })

  test("cochange.ts filters noise paths BEFORE applying the max_files <= 15 commit cap", () => {
    const repo = initGitRepo(makeTempDir("hivemind-e46-cochange-"))
    runGit(repo, ["commit", "--allow-empty", "-m", "empty"])
    const identity = inspectRepositoryGitIdentity(repo)

    const noise20 = Array.from({ length: 20 }, (_, i) => `.audit/report-${i}.md`)
    const res = computePolyglotCoChange({
      repoRoot: repo,
      projectId: identity.projectId,
      commitsOverride: [
        { hash: "1".repeat(40), files: ["src/a.ts", "src/b.ts", "STATE.md", "bun.lock", ...noise20] },
        { hash: "2".repeat(40), files: ["src/a.ts", "src/b.ts", "STATE.md", "bun.lock", ...noise20] },
      ],
    })
    expect(res.commitsSkippedBulk).toBe(0)
    expect(res.edges).toHaveLength(1)
    expect(res.edges[0]!.path_a).toBe("src/a.ts")
    expect(res.edges[0]!.path_b).toBe("src/b.ts")
    expect(res.edges[0]!.co_commits).toBe(2)
  })

  test("module-scan.ts computes source-only LOC excluding large binary, markdown, and json assets", () => {
    const repo = initGitRepo(makeTempDir("hivemind-e46-src-loc-"))
    const write = (rel: string, content: string | Buffer) => {
      const abs = path.join(repo, rel)
      mkdirSync(path.dirname(abs), { recursive: true })
      writeFileSync(abs, content)
    }
    write("package.json", JSON.stringify({ name: "loc-repo" }))
    write("src/core/index.ts", "export const ok = true\nexport function run() { return ok }\n")
    write("src/core/huge-asset.png", Buffer.alloc(120_000, 0x41))
    write("src/core/long-doc.md", "# Doc\n" + "prose ".repeat(15_000))
    write("src/core/fixture.json", JSON.stringify({ payload: "x".repeat(80_000) }))
    runGit(repo, ["add", "."])
    runGit(repo, ["commit", "-m", "chore: source plus non-source assets"])

    const identity = inspectRepositoryGitIdentity(repo)
    const modules = scanModuleNodes({ repoRoot: repo, projectId: identity.projectId })
    const coreMod = modules.find((m) => m.root_path === "src/core")!
    expect(coreMod).toBeDefined()
    // Source-only LOC reflects only src/core/index.ts (< 50 LOC), never inflated to ~7,500 LOC by png/md/json
    expect(coreMod.loc_approx).toBeGreaterThan(0)
    expect(coreMod.loc_approx).toBeLessThan(50)
  })

  test("packages/acp-contract/spellings.ts completes vendor shell/subagent/output/exitCode spellings while preserving STANDARD_SPELLINGS.command", () => {
    expect(STANDARD_SPELLINGS.command).toEqual(["command"])
    expect(readFirstSafeInt({ exit_code: 2 }, STANDARD_SPELLINGS.exitCode ?? [])).toBe(2)
    expect(readFirstSafeInt({ return_code: 1 }, DEVIN_SPELLINGS.exitCode ?? [])).toBe(1)
    expect(readFirstSafeInt({ ExitCode: 127 }, ANTIGRAVITY_SPELLINGS.exitCode ?? [])).toBe(127)
    expect(readFirstString({ shell_command: "bun test" }, DEVIN_SPELLINGS.command)).toBe("bun test")
    expect(readFirstString({ conversation_id: "conv_123" }, ANTIGRAVITY_SPELLINGS.subagentChildId)).toBe("conv_123")
    expect(DEVIN_SPELLINGS.toolRoles?.bash).toBe("shell")
    expect(ANTIGRAVITY_SPELLINGS.toolRoles?.execute_command).toBe("shell")
  })

  test("Review Round 1 regressions: ADR ## Decision & CI jobs without \\Z truncation, stable decisions.tsv retro_id, multiline/glob-safe SQL & ReDoS guard", () => {
    const extractor = createLexicalBlobExtractor()

    // 1. Multi-line SQL + "**/*" glob string before SQL + quoted/schema-qualified UPDATE + ReDoS bound
    const tsSql = [
      'const glob = "**/*"',
      "const q = `",
      "  SELECT",
      "    workstream_id,",
      "    title",
      "  FROM workstream",
      "  WHERE project_id = ?",
      "`",
      'const glob2 = "*/end"',
      'db.query(`UPDATE "public"."execution_run" SET status = \'idle\'`).run()',
    ].join("\n")
    const sqlOut = extractor.extract({ relPath: "src/store/lib/multiline.ts", content: tsSql })
    expect(sqlOut.contractTokens).toContain("sql_table:workstream")
    expect(sqlOut.contractTokens).toContain("sql_table:execution_run")

    // ReDoS bound: huge line with SELECT and no FROM completes fast (< 50ms)
    const hugeLine = `const x = "SELECT ${"col ".repeat(20_000)}"`
    const t0 = performance.now()
    extractor.extract({ relPath: "src/store/lib/huge.ts", content: hugeLine })
    expect(performance.now() - t0).toBeLessThan(50)

    // 2. GitHub workflow jobs: at EOF containing literal 'Z' (e.g. TZ: UTC) must NOT truncate
    const ciYaml = [
      "name: CI",
      "on: [push]",
      "jobs:",
      "  build:",
      "    env:",
      "      TZ: UTC",
      "    runs-on: ubuntu-latest",
      "  verify:",
      "    runs-on: ubuntu-latest",
    ].join("\n")
    const ciOut = extractor.extract({ relPath: ".github/workflows/ci.yml", content: ciYaml })
    expect(ciOut.contractTokens).toContain("ci_job:build")
    expect(ciOut.contractTokens).toContain("ci_job:verify")

    // 3. ADR ## Decision at EOF containing 'z'/'Z' must NOT truncate, and editing decisions.tsv wording keeps retro_id stable
    const repo = initGitRepo(makeTempDir("hivemind-e46-r1-"))
    const write = (rel: string, content: string) => {
      const abs = path.join(repo, rel)
      mkdirSync(path.dirname(abs), { recursive: true })
      writeFileSync(abs, content, "utf8")
    }
    write("package.json", JSON.stringify({ name: "r1-reg" }))
    write(
      ".planning/architecture/ADR-020-zero-copy.md",
      [
        "---",
        "id: ADR-020",
        "kind: adr",
        "title: Zero Copy Normalization",
        "status: accepted",
        "---",
        "# ADR-020: Zero Copy Normalization",
        "",
        "## Decision",
        "",
        "Normalize timezone zero-copy snapshots cleanly without truncating at Z.",
      ].join("\n"),
    )
    write(
      ".planning/decisions.tsv",
      [
        "id\tdate\tdecision\tstatus",
        "42\t2026-12-07\tKeep initial decision wording for row 42\taccepted",
      ].join("\n"),
    )
    runGit(repo, ["add", "."])
    runGit(repo, ["commit", "-m", "feat: r1 adr and decisions fixture"])

    const identity = inspectRepositoryGitIdentity(repo)
    const modules = scanModuleNodes({ repoRoot: repo, projectId: identity.projectId })
    const scan1 = scanLivingArtifacts({ repoRoot: repo, projectId: identity.projectId, modules })
    const adrNote = scan1.retrospectiveNotes.find((n) => n.target_ref === ".planning/architecture/ADR-020-zero-copy.md")
    expect(adrNote?.summary).toContain("Normalize timezone zero-copy snapshots cleanly without truncating at Z.")

    const tsvNote1 = scan1.retrospectiveNotes.find((n) => n.target_ref === ".planning/decisions.tsv")!
    expect(tsvNote1).toBeDefined()

    // Edit summary wording on row 42 -> retro_id MUST remain identical!
    write(
      ".planning/decisions.tsv",
      [
        "id\tdate\tdecision\tstatus",
        "42\t2026-12-07\tRefined summary wording for the same row 42 decision\taccepted",
      ].join("\n"),
    )
    runGit(repo, ["add", ".planning/decisions.tsv"])
    runGit(repo, ["commit", "-m", "docs: refine row 42 summary"])

    const scan2 = scanLivingArtifacts({ repoRoot: repo, projectId: identity.projectId, modules })
    const tsvNote2 = scan2.retrospectiveNotes.find((n) => n.target_ref === ".planning/decisions.tsv")!
    expect(tsvNote2.retro_id).toBe(tsvNote1.retro_id)
    expect(tsvNote2.summary).toContain("Refined summary wording")
  })

  test("M4: lexical blob extractor excludes ubiquitous OS env vars while preserving domain env tokens", () => {
    const extractor = createLexicalBlobExtractor()
    const out = extractor.extract({
      relPath: "src/config.ts",
      content: [
        "const a = process.env.HOME",
        "const b = process.env.PATH",
        "const c = process.env.TMPDIR",
        "const d = process.env.USER",
        "const e = process.env.PWD",
        "const f = process.env.NODE_ENV",
        "const g = process.env.CI",
        "const h = process.env.SHELL",
        "const i = process.env.LANG",
        "const j = process.env.TERM",
        "const k = process.env.XDG_CONFIG_HOME",
        "const real = process.env.HIVEMIND_HOME",
        "const custom = process.env.BILLING_API_KEY",
      ].join("\n"),
    })
    for (const noisy of [
      "env:HOME",
      "env:PATH",
      "env:TMPDIR",
      "env:USER",
      "env:PWD",
      "env:NODE_ENV",
      "env:CI",
      "env:SHELL",
      "env:LANG",
      "env:TERM",
      "env:XDG_CONFIG_HOME",
    ]) {
      expect(out.contractTokens).not.toContain(noisy)
    }
    expect(out.contractTokens).toContain("env:HIVEMIND_HOME")
    expect(out.contractTokens).toContain("env:BILLING_API_KEY")
  })
})
