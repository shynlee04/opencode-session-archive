import { afterEach, describe, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fetchDaemonApi } from "../src/daemon/client.ts"
import {
  addIgnoredRepo,
  autoRegisterObservedReposAsync,
  discoverCandidateRepoRootsFromHarnesses,
  findEnclosingGitRoot,
  isAutoRegisterExcludedPath,
  startControlPlaneDaemon,
  type ControlPlaneDaemonHandle,
} from "../src/daemon/index.ts"
import { inspectRepositoryGitIdentity, runStageADeterministicScan } from "../src/git-intel/index.ts"
import { checkpointAndClose, openControlPlaneStore, upsertProject } from "../src/store/index.ts"
import { DDL as OPENCODE_V244_DDL } from "./helpers.ts"

const tempDirs: string[] = []
const activeDaemons: ControlPlaneDaemonHandle[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function initGitRepo(
  repoDir: string,
  fileName = "index.ts",
  content = "export const ok = true\n",
  extraFiles?: Readonly<Record<string, string>>,
): string {
  mkdirSync(repoDir, { recursive: true })
  const run = (args: string[]) =>
    execFileSync("git", args, {
      cwd: repoDir,
      stdio: "pipe",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Hivemind Test",
        GIT_AUTHOR_EMAIL: "test@hivemind.local",
        GIT_COMMITTER_NAME: "Hivemind Test",
        GIT_COMMITTER_EMAIL: "test@hivemind.local",
      },
    })
  run(["init", "-b", "main"])
  const writeRepoFile = (relPath: string, body: string) => {
    const abs = path.join(repoDir, relPath)
    mkdirSync(path.dirname(abs), { recursive: true })
    writeFileSync(abs, body, "utf8")
  }
  writeRepoFile(fileName, content)
  if (extraFiles) {
    for (const [relPath, body] of Object.entries(extraFiles)) {
      writeRepoFile(relPath, body)
    }
  }
  run(["add", "."])
  run(["commit", "-m", "feat: initial commit"])
  return realpathSync(repoDir)
}

function createSyntheticOpenCodeDb(
  dbPath: string,
  entries: {
    readonly projects: ReadonlyArray<{ readonly id: string; readonly worktree: string; readonly time_updated?: number }>
    readonly sessions: ReadonlyArray<{
      readonly id: string
      readonly project_id: string
      readonly directory: string
      readonly time_updated?: number
    }>
    readonly omitTimeUpdated?: boolean
  },
): void {
  const db = new Database(dbPath)
  try {
    if (entries.omitTimeUpdated) {
      db.exec(`
        CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT NOT NULL);
        CREATE TABLE session_v2 (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, directory TEXT NOT NULL);
      `)
      const insP = db.query("INSERT INTO project (id, worktree) VALUES (?, ?)")
      for (const p of entries.projects) insP.run(p.id, p.worktree)
      const insS = db.query("INSERT INTO session_v2 (id, project_id, directory) VALUES (?, ?, ?)")
      for (const s of entries.sessions) insS.run(s.id, s.project_id, s.directory)
    } else {
      db.exec(OPENCODE_V244_DDL)
      const insP = db.query("INSERT INTO project (id, worktree, sandboxes, time_created, time_updated) VALUES (?, ?, '[]', ?, ?)")
      for (const p of entries.projects) {
        const ts = p.time_updated ?? 1_000
        insP.run(p.id, p.worktree, ts, ts)
      }
      const insS = db.query(
        "INSERT INTO session_v2 (id, project_id, slug, directory, version, time_created, time_updated) VALUES (?, ?, ?, ?, '2.4.4', ?, ?)",
      )
      for (const s of entries.sessions) {
        const ts = s.time_updated ?? 1_000
        insS.run(s.id, s.project_id, `slug-${s.id}`, s.directory, ts, ts)
      }
    }
  } finally {
    db.close()
  }
}

afterEach(async () => {
  while (activeDaemons.length > 0) {
    const d = activeDaemons.pop()!
    await d.stop()
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe("GAP-01: Recency-first pre-cap poller-autoreg, Git-root walk-up & allowAutoRegisterPrefixes", () => {
  test("1. 75 noisy temp/worktree/segment-excluded opencode.db rows never starve 2 real repos (including nested subdir walk-up) while segment exclusions remain enforced inside allowed prefixes", async () => {
    const workspace = makeTempDir("hm-autoreg-ws-")
    const homeDir = path.join(workspace, "hivemind-home")
    const allowedPrefix = path.join(workspace, "repos")
    mkdirSync(allowedPrefix, { recursive: true })

    const repoAlpha = initGitRepo(path.join(allowedPrefix, "alpha-repo"))
    const repoBeta = initGitRepo(path.join(allowedPrefix, "beta-repo"))
    const betaNestedSubdir = path.join(repoBeta, "packages", "sub")
    mkdirSync(betaNestedSubdir, { recursive: true })

    // Segment-excluded real git repos INSIDE the allowed prefix MUST STILL be excluded
    const extractedNoiseRepo = initGitRepo(path.join(allowedPrefix, ".hivemind-extracted", "backup-repo"))
    const deskGateNoiseRepo = initGitRepo(path.join(allowedPrefix, ".desk-gate-run", "gate-repo"))
    // Symlink inside allowedPrefix pointing outside allowedPrefix (into system temp) MUST be excluded
    const outsideTempRepo = initGitRepo(path.join(workspace, "outside-temp-repo"))
    const escapingLink = path.join(allowedPrefix, "escaping-link")
    symlinkSync(outsideTempRepo, escapingLink)

    const projects: Array<{ id: string; worktree: string; time_updated: number }> = []
    const sessions: Array<{ id: string; project_id: string; directory: string; time_updated: number }> = []
    const baseTs = Date.now()

    for (let i = 0; i < 25; i += 1) {
      projects.push({ id: `p_tmp_${i}`, worktree: `/private/tmp/hm-noise-${i}`, time_updated: baseTs + 500 + i })
    }
    for (let i = 0; i < 20; i += 1) {
      projects.push({
        id: `p_var_${i}`,
        worktree: `/private/var/folders/zz/noise/T/hm-var-${i}`,
        time_updated: baseTs + 400 + i,
      })
    }
    for (let i = 0; i < 15; i += 1) {
      sessions.push({
        id: `s_wt_${i}`,
        project_id: "p_tmp_0",
        directory: `/Users/dev/.local/share/opencode/worktree/abc/wt-${i}`,
        time_updated: baseTs + 600 + i,
      })
    }
    for (let i = 0; i < 15; i += 1) {
      sessions.push({
        id: `s_ext_${i}`,
        project_id: "p_tmp_0",
        directory:
          i % 2 === 0
            ? `/Users/dev/work/.hivemind-extracted/snap-${i}`
            : `/Users/dev/work/.desk-gate-${i}/app`,
        time_updated: baseTs + 700 + i,
      })
    }
    projects.push({ id: "p_in_extracted", worktree: extractedNoiseRepo, time_updated: baseTs + 900 })
    projects.push({ id: "p_in_deskgate", worktree: deskGateNoiseRepo, time_updated: baseTs + 901 })
    projects.push({ id: "p_in_escape", worktree: escapingLink, time_updated: baseTs + 902 })

    projects.push({ id: "p_alpha", worktree: repoAlpha, time_updated: baseTs + 10 })
    sessions.push({ id: "s_beta_sub", project_id: "p_beta", directory: betaNestedSubdir, time_updated: baseTs + 20 })

    const ocDbPath = path.join(workspace, "opencode.db")
    createSyntheticOpenCodeDb(ocDbPath, { projects, sessions })

    const daemon = await startControlPlaneDaemon({
      homeDir,
      host: "127.0.0.1",
      port: 0,
      pollIntervalMs: 60_000,
      installSignalHandlers: false,
      immediateStartupPoll: false,
      opencodeDbPath: ocDbPath,
      geminiDirs: [],
      stewardAccountsDir: path.join(workspace, "no-steward"),
      t3DbPath: path.join(workspace, "no-t3.sqlite"),
      allowAutoRegisterPrefixes: [allowedPrefix],
    })
    activeDaemons.push(daemon)

    await daemon.pollObserversNow()

    const listed = await fetchDaemonApi<{
      ok: boolean
      projects: Array<{ project_id: string; canonical_root: string }>
    }>("/api/projects", { homeDir })
    const roots = listed.projects.map((p) => p.canonical_root).sort()
    expect(roots).toEqual([repoAlpha, repoBeta].sort())
  })

  test("2. Recency ordering puts newest real repos ahead of 64-cap AND ignored-repos.json still blocks muted repos", async () => {
    const workspace = makeTempDir("hm-autoreg-recency-")
    const homeDir = path.join(workspace, "hivemind-home")
    const allowedPrefix = path.join(workspace, "repos")
    mkdirSync(allowedPrefix, { recursive: true })

    const oldestRepo = initGitRepo(path.join(allowedPrefix, "oldest-repo"))
    const newestRepo = initGitRepo(path.join(allowedPrefix, "newest-repo"))
    const mutedRepo = initGitRepo(path.join(allowedPrefix, "muted-repo"))

    const projects: Array<{ id: string; worktree: string; time_updated: number }> = []
    for (let i = 0; i < 66; i += 1) {
      projects.push({
        id: `p_old_${i}`,
        worktree: path.join(allowedPrefix, `old-filler-${String(i).padStart(2, "0")}`),
        time_updated: 1_000 + i,
      })
    }
    projects.push({ id: "p_oldest_real", worktree: oldestRepo, time_updated: 500 })
    projects.push({ id: "p_newest_real", worktree: newestRepo, time_updated: 50_000 })
    projects.push({ id: "p_muted_real", worktree: mutedRepo, time_updated: 60_000 })

    const ocDbPath = path.join(workspace, "opencode.db")
    createSyntheticOpenCodeDb(ocDbPath, { projects, sessions: [] })

    addIgnoredRepo(mutedRepo, homeDir)

    const daemon = await startControlPlaneDaemon({
      homeDir,
      host: "127.0.0.1",
      port: 0,
      pollIntervalMs: 60_000,
      installSignalHandlers: false,
      immediateStartupPoll: false,
      opencodeDbPath: ocDbPath,
      geminiDirs: [],
      stewardAccountsDir: path.join(workspace, "no-steward"),
      t3DbPath: path.join(workspace, "no-t3.sqlite"),
      allowAutoRegisterPrefixes: [allowedPrefix],
    })
    activeDaemons.push(daemon)

    await daemon.pollObserversNow()

    const listed = await fetchDaemonApi<{
      ok: boolean
      projects: Array<{ project_id: string; canonical_root: string }>
    }>("/api/projects", { homeDir })
    const roots = listed.projects.map((p) => p.canonical_root)
    expect(roots).toContain(newestRepo)
    expect(roots).not.toContain(mutedRepo)
    expect(roots).not.toContain(oldestRepo)
  })

  test("3. Direct seams: minimal schema without time_updated degrades cleanly, findEnclosingGitRoot resolves linked worktree .git files, and isAutoRegisterExcludedPath enforces strict rules", () => {
    const workspace = makeTempDir("hm-autoreg-seams-")
    const allowedPrefix = path.join(workspace, "repos")
    mkdirSync(allowedPrefix, { recursive: true })

    // Minimal schema without time_updated column still discovers real repos
    const minDbPath = path.join(workspace, "minimal-oc.db")
    createSyntheticOpenCodeDb(minDbPath, {
      omitTimeUpdated: true,
      projects: [
        { id: "p_noise", worktree: "/private/tmp/skip-me" },
        { id: "p_real", worktree: "/workspace/real-app" },
      ],
      sessions: [{ id: "s_real", project_id: "p_real", directory: "/workspace/real-app/sub" }],
    })
    const discovered = discoverCandidateRepoRootsFromHarnesses({
      opencodeDbPath: minDbPath,
      geminiDirs: [],
      stewardAccountsDir: path.join(workspace, "no-steward"),
      t3DbPath: path.join(workspace, "no-t3.sqlite"),
    })
    expect(discovered).toEqual(["/workspace/real-app", "/workspace/real-app/sub"])

    // Linked Git worktree (.git file, not dir) + nested subdir resolves via findEnclosingGitRoot
    const mainRepo = initGitRepo(path.join(allowedPrefix, "main-repo"))
    const wtDir = path.join(allowedPrefix, "wt-lane")
    execFileSync("git", ["worktree", "add", "-b", "feat/wt", wtDir], { cwd: mainRepo, stdio: "pipe" })
    const wtSub = path.join(wtDir, "src", "nested")
    mkdirSync(wtSub, { recursive: true })
    expect(findEnclosingGitRoot(wtSub, [allowedPrefix])).toBe(realpathSync(wtDir))

    // Non-git folder inside allowedPrefix stops cleanly and returns null
    const nonGit = path.join(allowedPrefix, "plain-folder", "deep")
    mkdirSync(nonGit, { recursive: true })
    expect(findEnclosingGitRoot(nonGit, [allowedPrefix])).toBeNull()

    // Segment exclusions hold everywhere; temp exclusion lifted ONLY inside allowedPrefix
    expect(isAutoRegisterExcludedPath("/private/tmp/any")).toBe(true)
    expect(isAutoRegisterExcludedPath("/Users/dev/.hivemind-extracted/repo")).toBe(true)
    expect(isAutoRegisterExcludedPath("/Users/dev/.local/share/opencode/worktree/abc/repo")).toBe(true)
    expect(isAutoRegisterExcludedPath("/Users/dev/project-rollback-01")).toBe(true)
    expect(isAutoRegisterExcludedPath("/Users/dev/.desk-gate-123/repo")).toBe(true)
    expect(isAutoRegisterExcludedPath(path.join(allowedPrefix, "ok-repo"), [allowedPrefix])).toBe(false)
    expect(isAutoRegisterExcludedPath(path.join(allowedPrefix, ".hivemind-extracted", "no"), [allowedPrefix])).toBe(true)
    expect(isAutoRegisterExcludedPath(path.join(allowedPrefix, ".desk-gate-1", "no"), [allowedPrefix])).toBe(true)

    // Symlink placed inside .hivemind-extracted/ pointing to a valid repo MUST NOT bypass findEnclosingGitRoot exclusion
    const extractedDir = path.join(allowedPrefix, ".hivemind-extracted")
    mkdirSync(extractedDir, { recursive: true })
    const symlinkInsideExcluded = path.join(extractedDir, "link-to-main-repo")
    symlinkSync(mainRepo, symlinkInsideExcluded)
    expect(findEnclosingGitRoot(symlinkInsideExcluded, [allowedPrefix])).toBeNull()
  })

  test("4. GAP-01 remediation: stageAScanOffThread serializes via runSerialWrite, genuine scan errors do NOT fall back in-thread or abort remaining repos, and daemon.stop() drains active worker cleanly", async () => {
    const workspace = makeTempDir("hm-autoreg-serial-")
    const homeDir = path.join(workspace, "hivemind-home")
    const allowedPrefix = path.join(workspace, "repos")
    mkdirSync(allowedPrefix, { recursive: true })

    const repoBad = initGitRepo(path.join(allowedPrefix, "repo-bad"))
    const repoGood = initGitRepo(
      path.join(allowedPrefix, "repo-good"),
      "src/b/index.ts",
      "export const beta = 42\n",
      {
        "src/a/index.ts": 'import { beta } from "../b/index.ts"\nexport const alpha = beta + 1\n',
      },
    )
    const repoFallback = initGitRepo(path.join(allowedPrefix, "repo-fallback"))
    const ocDbPath = path.join(workspace, "opencode.db")
    const baseTs = Date.now()
    createSyntheticOpenCodeDb(ocDbPath, {
      projects: [
        { id: "p_bad", worktree: repoBad, time_updated: baseTs + 300 },
        { id: "p_fallback", worktree: repoFallback, time_updated: baseTs + 200 },
        { id: "p_good", worktree: repoGood, time_updated: baseTs + 100 },
      ],
      sessions: [],
    })

    const db = openControlPlaneStore({ homeDir })
    try {
      let inSerialWrite = false
      let serialWriteCallCount = 0
      const observedInsideSerialWrite: boolean[] = []
      const attemptedFailedRoots = new Set<string>()

      const registered = await autoRegisterObservedReposAsync(
        {
          db,
          homeDir,
          opencodeDbPath: ocDbPath,
          geminiDirs: [],
          stewardAccountsDir: path.join(workspace, "no-steward"),
          t3DbPath: path.join(workspace, "no-t3.sqlite"),
          allowAutoRegisterPrefixes: [allowedPrefix],
          attemptedFailedRoots,
        },
        {
          runSerialWrite: async (fn) => {
            serialWriteCallCount += 1
            inSerialWrite = true
            try {
              return await fn()
            } finally {
              inSerialWrite = false
            }
          },
          yieldEventLoop: async () => Promise.resolve(),
          isClosed: () => false,
          stageAScanOffThread: async (canonicalRoot) => {
            observedInsideSerialWrite.push(inSerialWrite)
            if (canonicalRoot === repoBad) {
              throw new Error("corrupt git object database")
            }
            if (canonicalRoot === repoFallback) {
              const err = new Error("worker crashed during spawn")
              err.name = "PollerWorkerUnavailableError"
              throw err
            }
            return runStageADeterministicScan({ repoRoot: canonicalRoot, computeAsyncPatchIds: false })
          },
        },
      )

      // 1. Read-only worker Git/FS scan MUST run outside runSerialWrite (zero writeChain blocking), while ALL SQLite persistence runs inside runSerialWrite
      expect(observedInsideSerialWrite.length).toBe(3)
      expect(observedInsideSerialWrite.every((v) => v === false)).toBe(true)
      expect(serialWriteCallCount).toBe(2) // 1 fallback persist (repoFallback) + 1 main-thread persist (repoGood)

      // 2. Genuine scan error on repoBad MUST NOT fall back in-thread, MUST record in attemptedFailedRoots, and MUST NOT abort remaining repos
      expect(attemptedFailedRoots.has(repoBad)).toBe(true)
      const registeredRoots = registered.map((r) => r.canonicalRoot)
      expect(registeredRoots).not.toContain(repoBad)
      expect(registeredRoots).toContain(repoFallback)
      expect(registeredRoots).toContain(repoGood)
      const badRow = db.query("SELECT project_id FROM project WHERE canonical_root = ?").get(repoBad)
      expect(badRow).toBeNull()
      const goodRow = db.query("SELECT project_id FROM project WHERE canonical_root = ?").get(repoGood) as {
        project_id: string
      } | null
      expect(goodRow).not.toBeNull()
      const edgeRow = db
        .query("SELECT COUNT(*) AS cnt FROM ecosystem_edge WHERE src_project_id = ?")
        .get(goodRow!.project_id) as { cnt: number } | null
      expect(edgeRow?.cnt ?? 0).toBeGreaterThan(0)
    } finally {
      checkpointAndClose(db)
    }

    // 3. Real daemon: concurrent startup off-thread auto-register + POST /api/projects/bootstrap/init + immediate stop() closes cleanly with zero SQLITE_BUSY
    const liveHome = path.join(workspace, "live-home")
    const repoExtra = initGitRepo(path.join(allowedPrefix, "repo-extra"))
    const liveDaemon = await startControlPlaneDaemon({
      homeDir: liveHome,
      host: "127.0.0.1",
      port: 0,
      pollIntervalMs: 60_000,
      installSignalHandlers: false,
      immediateStartupPoll: true,
      opencodeDbPath: ocDbPath,
      geminiDirs: [],
      stewardAccountsDir: path.join(workspace, "no-steward"),
      t3DbPath: path.join(workspace, "no-t3.sqlite"),
      allowAutoRegisterPrefixes: [allowedPrefix],
    })
    try {
      // Interleave a main-thread write with the background startup auto-register worker, then stop promptly
      const initReq = fetch(`${liveDaemon.baseUrl}/api/projects/bootstrap/init`, {
        method: "POST",
        headers: {
          Host: `${liveDaemon.host}:${liveDaemon.port}`,
          Authorization: `Bearer ${liveDaemon.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ repo_path: repoExtra }),
      })
      const [initRes] = await Promise.all([initReq])
      expect(initRes.status).toBe(200)
      await liveDaemon.stop()
    } finally {
      await liveDaemon.stop()
    }
    const verifyDb = openControlPlaneStore({ homeDir: liveHome })
    try {
      const integrity = verifyDb.query("PRAGMA quick_check").get() as { quick_check?: string } | null
      expect(integrity?.quick_check).toBe("ok")
    } finally {
      checkpointAndClose(verifyDb)
    }
  })

  test("5. runInThreadFallback skips redundant rescan if a concurrent foreground init already registered the project", async () => {
    const workspace = makeTempDir("hm-autoreg-fallback-guard-")
    const homeDir = path.join(workspace, "hivemind-home")
    const allowedPrefix = path.join(workspace, "repos")
    mkdirSync(allowedPrefix, { recursive: true })

    const repoConcurrent = initGitRepo(path.join(allowedPrefix, "repo-concurrent"))
    const identity = inspectRepositoryGitIdentity(repoConcurrent)
    const ocDbPath = path.join(workspace, "opencode.db")
    createSyntheticOpenCodeDb(ocDbPath, {
      projects: [{ id: "p_concurrent", worktree: repoConcurrent, time_updated: Date.now() }],
      sessions: [],
    })

    const db = openControlPlaneStore({ homeDir })
    try {
      const watched: string[] = []
      const registered = await autoRegisterObservedReposAsync(
        {
          db,
          homeDir,
          opencodeDbPath: ocDbPath,
          geminiDirs: [],
          stewardAccountsDir: path.join(workspace, "no-steward"),
          t3DbPath: path.join(workspace, "no-t3.sqlite"),
          allowAutoRegisterPrefixes: [allowedPrefix],
          ensureWatched: (root) => {
            watched.push(root)
          },
        },
        {
          runSerialWrite: async (fn) => fn(),
          yieldEventLoop: async () => Promise.resolve(),
          isClosed: () => false,
          stageAScanOffThread: async () => {
            // Simulate concurrent foreground init committing the project before fallback enters runSerialWrite
            upsertProject(db, {
              project_id: identity.projectId,
              canonical_root: identity.canonicalRoot,
              name: identity.name,
              git_remote_fp: identity.gitRemoteFp,
              default_branch: identity.defaultBranch,
              init_stage: "B_enriched",
              last_head_sha: identity.headSha,
              last_indexed_at: 123_456,
              updated_at: 123_456,
            })
            const err = new Error("worker unavailable")
            err.name = "PollerWorkerUnavailableError"
            throw err
          },
        },
      )

      expect(registered).toEqual([])
      expect(watched).toContain(repoConcurrent)
      const row = db
        .query("SELECT init_stage, last_indexed_at FROM project WHERE project_id = ?")
        .get(identity.projectId) as { init_stage: string; last_indexed_at: number } | null
      expect(row?.init_stage).toBe("B_enriched")
      expect(row?.last_indexed_at).toBe(123_456)
    } finally {
      checkpointAndClose(db)
    }
  })
})
