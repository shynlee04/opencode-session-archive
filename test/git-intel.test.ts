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
  upsertWorkUnit,
} from "../src/store/index.ts"
import { queryHubSnapshot } from "../src/store/readonly.ts"
import {
  applyPatchBlock,
  attributeDelta,
  classifyChangeSector,
  classifyDeltaMateriality,
  computeBatchPatchIds,
  computeCoveredPathsSha256,
  computeDirtyTreeDigest,
  computePolyglotCoChange,
  ensurePortableGitattributes,
  enumerateWorktrees,
  exportPortableLayer,
  formatGitTrailers,
  importPortableLayer,
  indexCommitHistory,
  inferRepoDocKind,
  inspectRepositoryGitIdentity,
  parseGitTrailers,
  parsePatchBlocks,
  queryCoChangeNeighborsFromDb,
  runStageADeterministicScan,
  scanModuleNodes,
  scanRepoDocs,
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
        .query("SELECT work_unit_id FROM commit_batch WHERE project_id = ? AND commit_sha = ?")
        .get(identity.projectId, postAmendSha) as { work_unit_id: string | null }
      expect(newAmendRow.work_unit_id).toBe(wuId)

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
        .query("SELECT work_unit_id FROM commit_batch WHERE project_id = ? AND commit_sha = ?")
        .get(identity.projectId, squashSha) as { work_unit_id: string | null }
      expect(squashRow.work_unit_id).toBe(wuId)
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
      expect(res.edges.length).toBeGreaterThanOrEqual(4)
      for (const edge of res.edges) {
        expect(edge.path_a < edge.path_b).toBe(true)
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
      path.join(repo, "docs/adr/0001-use-rust.md"),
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

      const docs = scanRepoDocs({ repoRoot: repo, projectId: scan.project.project_id, modules })
      const adrDoc = docs.find((d) => d.rel_path === "docs/adr/0001-use-rust.md")
      const agentsDoc = docs.find((d) => d.rel_path === "AGENTS.md")
      const ciDoc = docs.find((d) => d.rel_path === ".github/workflows/ci.yml")
      expect(adrDoc?.inferred_kind).toBe("adr")
      expect(adrDoc?.freshness_state).toBe("code_drifted")
      expect(agentsDoc?.inferred_kind).toBe("constitution")
      expect(ciDoc?.inferred_kind).toBe("ci")
      expect(inferRepoDocKind("docs/specs/auth-spec.md")).toBe("spec")
      expect(inferRepoDocKind(".planning/phases/e3/PLAN.md")).toBe("plan")
      expect(inferRepoDocKind(".planning/phases/e3/tickets/E31-04.md")).toBe("ticket")
      expect(inferRepoDocKind("docs/runbooks/deploy.md")).toBe("runbook")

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
