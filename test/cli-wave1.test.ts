import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { estimateTokens } from "../src/core/index.ts"
import { openControlPlaneStore } from "../src/store/index.ts"
import { listTableRowCounts, openReadOnlyControlPlane, closeReadOnlyControlPlane, queryHubSnapshot } from "../src/store/readonly.ts"
import { inspectRepositoryGitIdentity, runStageADeterministicScan } from "../src/git-intel/index.ts"
import { runCli } from "../src/cli/index.ts"

const REPO_ROOT = path.resolve(import.meta.dir, "..")
const CLI_ENTRY = path.join(REPO_ROOT, "src/cli/index.ts")
const BUNDLED_SKILL_PATH = path.join(REPO_ROOT, "skills/hivemind-project-init/SKILL.md")
const OPENCODE_V2_REF = "/Users/MAC/.local/share/opencode/repos/github.com/anomalyco/opencode@v2"

const tempDirs: string[] = []

function makeTempDir(prefix = "hivemind-cli-w1-"): string {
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

function spawnCliBinary(
  args: readonly string[],
  options: { readonly cwd?: string; readonly env?: Record<string, string>; readonly stdin?: string } = {},
): { exitCode: number; stdout: string; stderr: string } {
  const proc = Bun.spawnSync([CLI_ENTRY, ...args], {
    cwd: options.cwd ?? REPO_ROOT,
    env: { ...process.env, ...(options.env ?? {}) },
    stdin: options.stdin !== undefined ? Buffer.from(options.stdin, "utf8") : undefined,
    stdout: "pipe",
    stderr: "pipe",
  })
  return {
    exitCode: proc.exitCode,
    stdout: proc.stdout.toString("utf8"),
    stderr: proc.stderr.toString("utf8"),
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe("E31-05 Wave 1 CLI & bundled skill", () => {
  test("CLI entrypoint has #!/usr/bin/env bun shebang + executable 0755 mode, and package.json exposes bin/files", () => {
    expect(existsSync(CLI_ENTRY)).toBe(true)
    const firstLine = readFileSync(CLI_ENTRY, "utf8").split(/\r?\n/)[0]
    expect(firstLine).toBe("#!/usr/bin/env bun")
    const mode = statSync(CLI_ENTRY).mode & 0o777
    expect(mode & 0o111).toBeGreaterThan(0)

    const launcherBin = path.join(REPO_ROOT, "bin/hivemind.mjs")
    expect(existsSync(launcherBin)).toBe(true)
    expect(readFileSync(launcherBin, "utf8").split(/\r?\n/)[0]).toBe("#!/usr/bin/env node")
    expect(statSync(launcherBin).mode & 0o111).toBeGreaterThan(0)

    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as {
      bin?: Record<string, string>
      files?: string[]
    }
    expect(pkg.bin?.hivemind).toBe("bin/hivemind.mjs")
    expect(pkg.bin?.["hivemind-substrate"]).toBe("bin/install.mjs")
    expect(pkg.files).toContain("bin")
    expect(pkg.files).toContain("skills")

    expect(existsSync(BUNDLED_SKILL_PATH)).toBe(true)
    const skillText = readFileSync(BUNDLED_SKILL_PATH, "utf8")
    expect(skillText).toContain("hivemind orient")
    expect(skillText).toContain("hivemind impact")
    expect(skillText).toContain("hivemind ingest-map")
  })

  test("init --repo <gitRepo> --json runs Stage A idempotently with 0 dirty repo files, and rejects non-Git dirs without corrupting SQLite", async () => {
    const hivemindHome = makeTempDir("hm-home-")
    const repo = initGitRepo(makeTempDir("hm-repo-"))
    commitFile(repo, "package.json", JSON.stringify({ name: "demo-app", scripts: { test: "bun test" } }, null, 2), "chore: init pkg")
    commitFile(repo, "src/app.ts", "export const ok = true\n", "feat: add app")
    commitFile(repo, "AGENTS.md", "# Demo App\n\nFollow strict types.\n", "docs: add agent constitution")

    const nonGit = makeTempDir("hm-nongit-")
    const badRes = await runCli(["init", "--repo", nonGit, "--json"], { hivemindHome })
    expect(badRes.exitCode).not.toBe(0)
    expect(badRes.stderr + badRes.stdout).toContain("NOT_A_GIT_REPO")
    expect(existsSync(path.join(hivemindHome, "control-plane.sqlite"))).toBe(false)

    const first = await runCli(["init", "--repo", repo, "--json"], { hivemindHome })
    expect(first.exitCode).toBe(0)
    const firstJson = JSON.parse(first.stdout) as Record<string, unknown>
    expect(String(firstJson.project_id)).toMatch(/^prj_/)
    expect(firstJson.commits_indexed).toBe(3)
    expect(Number(firstJson.modules)).toBeGreaterThanOrEqual(1)
    expect(Number(firstJson.repo_docs)).toBeGreaterThanOrEqual(1)
    expect(runGit(repo, ["status", "--porcelain"])).toBe("")
    expect(existsSync(path.join(repo, ".hivemind"))).toBe(false)
    expect(existsSync(path.join(hivemindHome, "control-plane.sqlite"))).toBe(true)

    const second = await runCli(["init", "--repo", repo, "--json"], { hivemindHome })
    expect(second.exitCode).toBe(0)
    const secondJson = JSON.parse(second.stdout) as Record<string, unknown>
    expect(secondJson.project_id).toBe(firstJson.project_id)
    expect(runGit(repo, ["status", "--porcelain"])).toBe("")

    const counts = listTableRowCounts(path.join(hivemindHome, "control-plane.sqlite"))
    expect(counts.tables.project).toBe(1)
    expect(counts.tables.commit_batch).toBe(3)
  })

  test("init --portable writes scrubbed .hivemind/ + .gitattributes merge=union, and rebuild restores control-plane.sqlite after deletion", async () => {
    const hivemindHome = makeTempDir("hm-home-")
    const repo = initGitRepo(makeTempDir("hm-portable-"))
    commitFile(repo, "package.json", JSON.stringify({ name: "portable-app" }), "chore: init")
    const headSha = commitFile(repo, "src/index.ts", "export const v = 1\n", "feat: index")

    const initPortable = await runCli(["init", "--repo", repo, "--portable", "--json"], { hivemindHome })
    expect(initPortable.exitCode).toBe(0)
    expect(existsSync(path.join(repo, ".hivemind", "map.md"))).toBe(true)
    expect(existsSync(path.join(repo, ".hivemind", "decisions.jsonl"))).toBe(true)
    expect(existsSync(path.join(repo, ".hivemind", "patterns.jsonl"))).toBe(true)
    expect(readFileSync(path.join(repo, ".gitattributes"), "utf8")).toContain("merge=union")

    const syntheticSecret = ["sk", "live", "secret1234567890"].join("-")
    const recDecision = await runCli(
      [
        "record",
        "--repo",
        repo,
        "--portable",
        "--kind",
        "decision",
        "--payload",
        JSON.stringify({
          summary: `Use out-of-repo SQLite WAL storage for alice@example.com without ${syntheticSecret}`,
          target_ref: "src/index.ts",
          evidence_ref: headSha,
          category: "architecture",
        }),
        "--json",
      ],
      { hivemindHome },
    )
    expect(recDecision.exitCode).toBe(0)
    const decJson = JSON.parse(recDecision.stdout) as { id: string }
    expect(decJson.id).toMatch(/^dec_/)

    const decisionsText = readFileSync(path.join(repo, ".hivemind", "decisions.jsonl"), "utf8")
    expect(decisionsText).toContain(decJson.id)
    expect(decisionsText).not.toContain("alice@example.com")
    expect(decisionsText).not.toContain(syntheticSecret)
    expect(decisionsText).toContain("[REDACTED:")

    const dbPath = path.join(hivemindHome, "control-plane.sqlite")
    rmSync(dbPath, { force: true })
    rmSync(`${dbPath}-wal`, { force: true })
    rmSync(`${dbPath}-shm`, { force: true })
    expect(existsSync(dbPath)).toBe(false)

    const fakeUserHome = makeTempDir("hm-portable-user-")
    const rebuilt = await runCli(["rebuild", "--repo", repo, "--json"], { hivemindHome, homeDir: fakeUserHome })
    expect(rebuilt.exitCode).toBe(0)
    const rebuiltJson = JSON.parse(rebuilt.stdout) as { decisions_restored: number; projects_rebuilt: number }
    expect(rebuiltJson.projects_rebuilt).toBe(1)
    expect(rebuiltJson.decisions_restored).toBe(1)

    const hub = queryHubSnapshot(dbPath, { canonicalRoot: repo })
    expect(hub.notes.some((n) => n.retro_id === decJson.id && n.kind === "decision")).toBe(true)
  })

  test("ingest-map validates paths and commit SHAs against live Git and refuses hallucinations with 0 partial writes", async () => {
    const hivemindHome = makeTempDir("hm-home-")
    const repo = initGitRepo(makeTempDir("hm-ingest-"))
    const sha1 = commitFile(repo, "src/core.ts", "export const core = 1\n", "feat: core")

    await runCli(["init", "--repo", repo, "--json"], { hivemindHome })
    const dbPath = path.join(hivemindHome, "control-plane.sqlite")
    const beforeCounts = listTableRowCounts(dbPath)

    const badPathRes = await runCli(["ingest-map", "--repo", repo, "--stdin", "--json"], {
      hivemindHome,
      stdinText: JSON.stringify({
        base_commit_sha: sha1,
        modules: [{ root_path: "src/hallucinated", name: "ghost", entrypoints: ["src/hallucinated/index.ts"] }],
      }),
    })
    expect(badPathRes.exitCode).not.toBe(0)

    const badShaRes = await runCli(["ingest-map", "--repo", repo, "--stdin", "--json"], {
      hivemindHome,
      stdinText: JSON.stringify({
        base_commit_sha: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
        modules: [{ root_path: "src", name: "src", entrypoints: ["src/core.ts"] }],
      }),
    })
    expect(badShaRes.exitCode).not.toBe(0)

    const afterBadCounts = listTableRowCounts(dbPath)
    expect(afterBadCounts.tables.module_node).toBe(beforeCounts.tables.module_node)
    expect(afterBadCounts.tables.retrospective_note).toBe(beforeCounts.tables.retrospective_note)

    const goodRes = await runCli(["ingest-map", "--repo", repo, "--stdin", "--json"], {
      hivemindHome,
      stdinText: JSON.stringify({
        base_commit_sha: sha1,
        modules: [
          {
            root_path: "src",
            name: "core-domain",
            kind: "domain",
            language_primary: "typescript",
            entrypoints: ["src/core.ts"],
            test_commands: ["bun test"],
          },
        ],
        decisions: [
          {
            target_ref: "src/core.ts",
            evidence_ref: sha1,
            category: "architecture",
            summary: "Keep core domain browser-safe",
          },
        ],
      }),
    })
    expect(goodRes.exitCode).toBe(0)
    const hub = queryHubSnapshot(dbPath, { canonicalRoot: repo })
    expect(hub.project?.init_stage).toBe("B_enriched")
    expect(hub.modules.some((m) => m.name === "core-domain" && m.source === "agent_enriched")).toBe(true)
    expect(hub.notes.some((n) => n.summary.includes("browser-safe"))).toBe(true)
  })

  test("orient (cold auto-bootstrap + <= 600 tok), traverse (<= 800 tok), impact (<= 600 tok), and record (all 5 kinds <= 300 tok)", async () => {
    const hivemindHome = makeTempDir("hm-home-")
    const repo = initGitRepo(makeTempDir("hm-query-"))
    commitFile(repo, "package.json", JSON.stringify({ name: "query-app", scripts: { test: "bun test" } }), "chore: pkg")
    const sha1 = commitFile(repo, "src/auth.ts", "export function login() { return true }\n", "feat: auth")
    writeFileSync(path.join(repo, "test_auth.ts"), "import './src/auth'\n", "utf8")
    runGit(repo, ["add", "src/auth.ts", "test_auth.ts"])
    writeFileSync(path.join(repo, "src/auth.ts"), "export function login() { return false }\n", "utf8")
    const sha2 = commitFile(repo, "src/auth.ts", "export function login() { return false }\n", "fix: auth toggle")

    const coldOrient = await runCli(["orient", "--repo", repo, "--json"], { hivemindHome })
    expect(coldOrient.exitCode).toBe(0)
    const orientJson = JSON.parse(coldOrient.stdout) as { bootstrapped: boolean; token_estimate: number; project_id: string }
    expect(orientJson.bootstrapped).toBe(true)
    expect(orientJson.token_estimate).toBeLessThanOrEqual(600)
    expect(estimateTokens(coldOrient.stdout)).toBeLessThanOrEqual(600)
    expect(runGit(repo, ["status", "--porcelain"])).toBe("")

    const warmOrient = await runCli(["orient", "--repo", repo, "--json"], { hivemindHome })
    expect(warmOrient.exitCode).toBe(0)
    expect((JSON.parse(warmOrient.stdout) as { bootstrapped: boolean }).bootstrapped).toBe(false)

    const nonGit = makeTempDir("hm-orient-nongit-")
    const badOrient = await runCli(["orient", "--repo", nonGit, "--json"], { hivemindHome })
    expect(badOrient.exitCode).not.toBe(0)

    const recDec = await runCli(
      [
        "record",
        "--repo",
        repo,
        "--kind",
        "decision",
        "--payload",
        JSON.stringify({ summary: "Auth token checks stay pure", target_ref: "src/auth.ts", evidence_ref: sha2 }),
        "--json",
      ],
      { hivemindHome },
    )
    expect(recDec.exitCode).toBe(0)
    expect(estimateTokens(recDec.stdout)).toBeLessThanOrEqual(300)

    const recRetro = await runCli(
      [
        "record",
        "--repo",
        repo,
        "--kind",
        "retro",
        "--payload",
        JSON.stringify({ summary: "Verify login toggle with integration test", target_ref: "src/auth.ts", evidence_ref: sha1 }),
        "--json",
      ],
      { hivemindHome },
    )
    expect(recRetro.exitCode).toBe(0)
    expect((JSON.parse(recRetro.stdout) as { id: string }).id).toMatch(/^retro_/)
    expect(estimateTokens(recRetro.stdout)).toBeLessThanOrEqual(300)

    const recCheckpoint = await runCli(
      [
        "record",
        "--repo",
        repo,
        "--kind",
        "checkpoint",
        "--payload",
        JSON.stringify({ summary_md: "Checkpoint after auth toggle", touched_paths: ["src/auth.ts"] }),
        "--json",
      ],
      { hivemindHome },
    )
    expect(recCheckpoint.exitCode).toBe(0)
    expect((JSON.parse(recCheckpoint.stdout) as { id: string }).id).toMatch(/^ep_/)
    expect(estimateTokens(recCheckpoint.stdout)).toBeLessThanOrEqual(300)

    const recPattern = await runCli(
      [
        "record",
        "--repo",
        repo,
        "--kind",
        "pattern",
        "--payload",
        JSON.stringify({
          category: "test",
          trigger_glob: "src/*.ts",
          symptom: "TypeError: auth mismatch",
          root_cause: "Stale return value",
          fix_rule: "Update login assertion",
        }),
        "--json",
      ],
      { hivemindHome },
    )
    expect(recPattern.exitCode).toBe(0)
    expect((JSON.parse(recPattern.stdout) as { id: string }).id).toMatch(/^pat_test_/)

    const recReceipt = await runCli(
      [
        "record",
        "--repo",
        repo,
        "--kind",
        "receipt",
        "--payload",
        JSON.stringify({ command: "bun test", exit_code: 0, outcome: "pass", covered_paths: ["src/auth.ts"] }),
        "--json",
      ],
      { hivemindHome },
    )
    expect(recReceipt.exitCode).toBe(0)
    expect((JSON.parse(recReceipt.stdout) as { id: string }).id).toMatch(/^rcpt_/)

    const badRecord = await runCli(
      [
        "record",
        "--repo",
        repo,
        "--kind",
        "decision",
        "--payload",
        JSON.stringify({ summary: "Bad ref", target_ref: "src/does-not-exist.ts", evidence_ref: sha2 }),
        "--json",
      ],
      { hivemindHome },
    )
    expect(badRecord.exitCode).not.toBe(0)

    const trav = await runCli(["traverse", "--repo", repo, "--query", "auth", "--depth", "2", "--json"], { hivemindHome })
    expect(trav.exitCode).toBe(0)
    expect(estimateTokens(trav.stdout)).toBeLessThanOrEqual(800)
    const travJson = JSON.parse(trav.stdout) as { nodes: unknown[]; fts_hits: unknown[] }
    expect(travJson.nodes.length + travJson.fts_hits.length).toBeGreaterThan(0)

    const imp = await runCli(["impact", "--repo", repo, "--paths", "src/auth.ts", "--json"], { hivemindHome })
    expect(imp.exitCode).toBe(0)
    expect(estimateTokens(imp.stdout)).toBeLessThanOrEqual(600)
    const impJson = JSON.parse(imp.stdout) as { affected_modules: Array<{ test_commands: string[] }>; matching_patterns: unknown[] }
    expect(impJson.affected_modules.length).toBeGreaterThanOrEqual(1)
    expect(impJson.matching_patterns.length).toBeGreaterThanOrEqual(1)
  })

  test("run -- <cmd> records O(dirty) VerificationReceipt, invalidates stale receipts, and synthesizes bounded LearnedPattern only within <=15 files / <=400 LOC", async () => {
    const hivemindHome = makeTempDir("hm-home-")
    const repo = initGitRepo(makeTempDir("hm-run-"))
    commitFile(repo, "src/math.ts", "export const add = (a: number, b: number) => a - b\n", "feat: buggy math")
    commitFile(
      repo,
      "check.ts",
      'import { add } from "./src/math.ts"\nif (add(2, 3) !== 5) { console.error("AssertionError: expected 5"); process.exit(1) }\n',
      "test: check script",
    )

    await runCli(["init", "--repo", repo, "--json"], { hivemindHome })
    const cmd = ["bun", "run", "check.ts"]

    const failRun = await runCli(["run", "--repo", repo, "--json", "--", ...cmd], { hivemindHome })
    expect(failRun.exitCode).toBe(1)
    const failJson = JSON.parse(failRun.stdout) as { receipt_id: string; outcome: string; error_sig_normalized: string | null }
    expect(failJson.receipt_id).toMatch(/^rcpt_/)
    expect(failJson.outcome).toBe("fail")
    expect(failJson.error_sig_normalized).toBeTruthy()

    // Bounded repair (1 file, 1 LOC)
    writeFileSync(path.join(repo, "src/math.ts"), "export const add = (a: number, b: number) => a + b\n", "utf8")
    const passRun = await runCli(["run", "--repo", repo, "--json", "--", ...cmd], { hivemindHome })
    expect(passRun.exitCode).toBe(0)
    const passJson = JSON.parse(passRun.stdout) as {
      receipt_id: string
      outcome: string
      synthesized_pattern_id: string | null
    }
    expect(passJson.outcome).toBe("pass")
    expect(passJson.synthesized_pattern_id).toMatch(/^pat_/)

    const dbPath = path.join(hivemindHome, "control-plane.sqlite")
    const hub = queryHubSnapshot(dbPath, { canonicalRoot: repo })
    const oldFail = hub.receipts.find((r) => r.receipt_id === failJson.receipt_id)
    expect(oldFail?.is_stale).toBe(1)
    expect(hub.patterns.some((p) => p.pattern_id === passJson.synthesized_pattern_id)).toBe(true)

    // Subsequent edit invalidates prior passing receipt; >15 files repair must NOT synthesize a pattern
    writeFileSync(path.join(repo, "src/math.ts"), "export const add = (a: number, b: number) => a + b + 0\n", "utf8")
    const failCmd2 = ["bun", "-e", 'if (require("node:fs").existsSync("flag.txt")) process.exit(0); console.error("Error: missing flag"); process.exit(1)']
    const fail2 = await runCli(["run", "--repo", repo, "--json", "--", ...failCmd2], { hivemindHome })
    expect(fail2.exitCode).toBe(1)

    const hubAfterEdit = queryHubSnapshot(dbPath, { canonicalRoot: repo })
    expect(hubAfterEdit.receipts.find((r) => r.receipt_id === passJson.receipt_id)?.is_stale).toBe(1)

    for (let i = 0; i < 16; i += 1) {
      writeFileSync(path.join(repo, `extra_${i}.ts`), `export const x${i} = ${i}\n`, "utf8")
    }
    writeFileSync(path.join(repo, "flag.txt"), "ok\n", "utf8")
    const pass2 = await runCli(["run", "--repo", repo, "--json", "--", ...failCmd2], { hivemindHome })
    expect(pass2.exitCode).toBe(0)
    const pass2Json = JSON.parse(pass2.stdout) as { synthesized_pattern_id: string | null }
    expect(pass2Json.synthesized_pattern_id).toBeNull()
  })

  test("setup-skills installs SKILL.md idempotently in isolated temp HOME and --project dirs without touching real ~/", () => {
    const fakeHome = makeTempDir("hm-fakehome-")
    const projectDir = makeTempDir("hm-proj-")

    const globalCheckBefore = spawnCliBinary(["setup-skills", "--global", "--check", "--json"], {
      env: { HOME: fakeHome },
    })
    expect(globalCheckBefore.exitCode).toBe(0)
    expect(JSON.parse(globalCheckBefore.stdout).installed).toBe(false)

    const globalInstall = spawnCliBinary(["setup-skills", "--global", "--json"], {
      env: { HOME: fakeHome },
    })
    expect(globalInstall.exitCode).toBe(0)
    const installedSkill = path.join(fakeHome, ".agents", "skills", "hivemind-project-init", "SKILL.md")
    expect(existsSync(installedSkill)).toBe(true)
    expect(readFileSync(installedSkill, "utf8")).toBe(readFileSync(BUNDLED_SKILL_PATH, "utf8"))

    const globalRepeat = spawnCliBinary(["setup-skills", "--global", "--json"], {
      env: { HOME: fakeHome },
    })
    expect(globalRepeat.exitCode).toBe(0)
    expect(JSON.parse(globalRepeat.stdout).action).toBe("unchanged")

    const projectInstall = spawnCliBinary(["setup-skills", "--project", projectDir, "--json"], {
      env: { HOME: fakeHome },
    })
    expect(projectInstall.exitCode).toBe(0)
    const projSkill = path.join(projectDir, ".agents", "skills", "hivemind-project-init", "SKILL.md")
    expect(existsSync(projSkill)).toBe(true)
    expect(readFileSync(projSkill, "utf8")).toBe(readFileSync(BUNDLED_SKILL_PATH, "utf8"))
  })

  test("corporate-scale opencode@v2 Stage A init (< 5s, < 15 MB DB, 0 dirty files) when local ref exists", () => {
    if (!existsSync(OPENCODE_V2_REF)) {
      return
    }
    const hivemindHome = makeTempDir("hm-opencode-scale-")
    const res = spawnCliBinary(["init", "--repo", OPENCODE_V2_REF, "--json"], {
      env: { HIVEMIND_HOME: hivemindHome },
    })
    expect(res.exitCode).toBe(0)
    const parsed = JSON.parse(res.stdout) as { elapsed_ms: number; commits_indexed: number; modules: number }
    expect(parsed.elapsed_ms).toBeLessThan(5000)
    expect(parsed.commits_indexed).toBe(500)
    expect(parsed.modules).toBeGreaterThan(5)

    const dbPath = path.join(hivemindHome, "control-plane.sqlite")
    const dbBytes = statSync(dbPath).size
    expect(dbBytes).toBeLessThan(15 * 1024 * 1024)

    const roDb = openReadOnlyControlPlane(dbPath)
    closeReadOnlyControlPlane(roDb)
    expect(runGit(OPENCODE_V2_REF, ["status", "--porcelain"])).toBe("")
  }, 15_000)

  test("Wave 2A: ingest-map routes through live daemon without restart, and rebuild preserves multi-project entries + runs host observers", async () => {
    const hivemindHome = makeTempDir("hm-w2a-cli-home-")
    const fakeUserHome = makeTempDir("hm-w2a-user-home-")
    const repoA = initGitRepo(makeTempDir("hm-w2a-repo-a-"))
    const repoB = initGitRepo(makeTempDir("hm-w2a-repo-b-"))
    const shaA = commitFile(repoA, "src/a.ts", "export const a = 1\n", "feat: a")
    commitFile(repoB, "src/b.ts", "export const b = 2\n", "feat: b")

    // Seed isolated T3 statev2.sqlite under fakeUserHome/.t3/userdata/statev2.sqlite for rebuild observer restoration
    const { Database } = await import("bun:sqlite")
    const t3Dir = path.join(fakeUserHome, ".t3", "userdata")
    mkdirSync(t3Dir, { recursive: true })
    const t3Db = new Database(path.join(t3Dir, "statev2.sqlite"))
    t3Db.exec(`
      CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT, workspace_root TEXT, default_model TEXT, scripts_json TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT);
      CREATE TABLE projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT, model TEXT, runtime_mode TEXT, branch TEXT, worktree_path TEXT, latest_turn_id TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT);
      CREATE TABLE projection_thread_sessions (thread_id TEXT PRIMARY KEY, status TEXT, provider_name TEXT, runtime_mode TEXT, active_turn_id TEXT, last_error TEXT, updated_at TEXT);
      CREATE TABLE projection_turns (turn_id TEXT PRIMARY KEY, thread_id TEXT, turn_index INTEGER, status TEXT, started_at TEXT, completed_at TEXT);
      CREATE TABLE projection_thread_messages (message_id TEXT PRIMARY KEY, thread_id TEXT, turn_id TEXT, role TEXT, text TEXT, created_at TEXT, updated_at TEXT);
      CREATE TABLE projection_thread_activities (activity_id TEXT PRIMARY KEY, thread_id TEXT, turn_id TEXT, tone TEXT, kind TEXT, summary TEXT, payload_json TEXT, sequence INTEGER, created_at TEXT);
      CREATE TABLE orchestration_events (sequence INTEGER PRIMARY KEY, event_id TEXT, aggregate_kind TEXT, aggregate_id TEXT, type TEXT, occurred_at TEXT, command_id TEXT, causation_event_id TEXT, correlation_id TEXT, metadata_json TEXT, payload_json TEXT);
    `)
    const nowIso = new Date().toISOString()
    t3Db.query("INSERT INTO projection_projects VALUES (?, ?, ?, ?, ?, ?, ?, NULL)").run(
      "t3_pa", "repo-a", repoA, "claude", "[]", nowIso, nowIso,
    )
    t3Db.query("INSERT INTO projection_threads VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL)").run(
      "t3_tha", "t3_pa", "Rebuild Observer Thread", "claude", "interactive", "main", repoA, nowIso, nowIso,
    )
    t3Db.query("INSERT INTO projection_thread_sessions VALUES (?, ?, ?, ?, NULL, NULL, ?)").run(
      "t3_tha", "idle", "claude", "interactive", nowIso,
    )
    t3Db.close(false)

    const { discoverDaemon } = await import("../src/daemon/client.ts")

    const prevHome = process.env.HOME
    process.env.HOME = fakeUserHome
    try {
    const started = await runCli(["daemon", "start", "--json"], { hivemindHome })
    expect(started.exitCode).toBe(0)
    const beforeDaemon = await discoverDaemon({ homeDir: hivemindHome })
    expect(beforeDaemon).not.toBeNull()
    const daemonPid = beforeDaemon!.pid

    try {
      expect((await runCli(["init", "--repo", repoA, "--json"], { hivemindHome })).exitCode).toBe(0)
      expect((await runCli(["init", "--repo", repoB, "--json"], { hivemindHome })).exitCode).toBe(0)

      // ingest-map routes via live daemon WITHOUT killing/restarting daemon
      const ingestRes = await runCli(["ingest-map", "--repo", repoA, "--stdin", "--json"], {
        hivemindHome,
        stdinText: JSON.stringify({
          base_commit_sha: shaA,
          modules: [{ root_path: "src", name: "a-mod", entrypoints: ["src/a.ts"] }],
        }),
      })
      expect(ingestRes.exitCode).toBe(0)
      const ingestJson = JSON.parse(ingestRes.stdout) as {
        via_daemon?: boolean
        daemon_restarted?: boolean
        init_stage?: string
      }
      expect(ingestJson.via_daemon).toBe(true)
      expect(ingestJson.daemon_restarted).toBe(false)
      const afterIngestDaemon = await discoverDaemon({ homeDir: hivemindHome })
      expect(afterIngestDaemon?.pid).toBe(daemonPid)

      // rebuild --repo repoA preserves repoB AND restores T3 observer run!
      const rebuildRes = await runCli(["rebuild", "--repo", repoA, "--json"], {
        hivemindHome,
        homeDir: fakeUserHome,
      })
      expect(rebuildRes.exitCode).toBe(0)
      const rebuildJson = JSON.parse(rebuildRes.stdout) as { projects_rebuilt: number }
      expect(rebuildJson.projects_rebuilt).toBe(2)

      const dbPath = path.join(hivemindHome, "control-plane.sqlite")
      const hubA = queryHubSnapshot(dbPath, { canonicalRoot: repoA })
      const hubB = queryHubSnapshot(dbPath, { canonicalRoot: repoB })
      expect(hubA.project).not.toBeNull()
      expect(hubB.project).not.toBeNull()
      expect(hubA.runs.some((r) => r.harness === "t3code")).toBe(true)
    } finally {
      await runCli(["daemon", "stop", "--json"], { hivemindHome })
    }
    } finally {
      if (prevHome === undefined) delete process.env.HOME
      else process.env.HOME = prevHome
    }
  })

  test("Wave 2A: offline record receipt digest parity + invalidation + pattern synthesis + work_unit, and human Outdated text in impact/orient", async () => {
    const hivemindHome = makeTempDir("hm-w2a-rec-home-")
    const repo = initGitRepo(makeTempDir("hm-w2a-rec-repo-"))
    commitFile(repo, "package.json", JSON.stringify({ name: "rec-app", scripts: { test: "bun test" } }), "chore: pkg")
    commitFile(repo, "src/lib.ts", "export const v = 1\n", "feat: lib")
    await runCli(["init", "--repo", repo, "--json"], { hivemindHome })

    // Offline record kind: work_unit
    const wuRes = await runCli(
      [
        "record",
        "--repo",
        repo,
        "--kind",
        "work_unit",
        "--payload",
        JSON.stringify({ slug: "offline-wu", title: "Offline Work Unit", kind: "ticket", status: "active" }),
        "--json",
      ],
      { hivemindHome },
    )
    expect(wuRes.exitCode).toBe(0)
    const wuId = (JSON.parse(wuRes.stdout) as { id: string }).id
    expect(wuId).toMatch(/^wu_offline-wu_[0-9a-f]{8}$/)

    // Offline record failing receipt -> edit file -> offline record passing receipt => real computeDirtyTreeDigest + invalidation + pattern synthesis!
    const { computeDirtyTreeDigest } = await import("../src/git-intel/index.ts")
    const failRec = await runCli(
      [
        "record",
        "--repo",
        repo,
        "--kind",
        "receipt",
        "--work-unit-id",
        wuId,
        "--payload",
        JSON.stringify({
          command: "bun test",
          exit_code: 1,
          outcome: "fail",
          output_excerpt: "AssertionError: expected 2 got 1",
          covered_paths: ["src/lib.ts"],
        }),
        "--json",
      ],
      { hivemindHome },
    )
    expect(failRec.exitCode).toBe(0)
    const failId = (JSON.parse(failRec.stdout) as { id: string }).id

    writeFileSync(path.join(repo, "src/lib.ts"), "export const v = 2\n", "utf8")
    const expectedDigest = (await computeDirtyTreeDigest(repo, { includeUntracked: true })).dirtyTreeDigest
    const passRec = await runCli(
      [
        "record",
        "--repo",
        repo,
        "--kind",
        "receipt",
        "--work-unit-id",
        wuId,
        "--payload",
        JSON.stringify({
          command: "bun test",
          exit_code: 0,
          outcome: "pass",
          covered_paths: ["src/lib.ts"],
        }),
        "--json",
      ],
      { hivemindHome },
    )
    expect(passRec.exitCode).toBe(0)
    const passJson = JSON.parse(passRec.stdout) as { id: string; synthesized_pattern_id?: string | null }
    expect(passJson.synthesized_pattern_id).toMatch(/^pat_/)

    const dbPath = path.join(hivemindHome, "control-plane.sqlite")
    const hub = queryHubSnapshot(dbPath, { canonicalRoot: repo })
    const passRow = hub.receipts.find((r) => r.receipt_id === passJson.id)!
    const failRow = hub.receipts.find((r) => r.receipt_id === failId)!
    expect(passRow.dirty_tree_digest).toBe(expectedDigest)
    expect(failRow.is_stale).toBe(1)

    // Dirty tree again -> offline orient reports "Outdated" and impact never leaks "[STALE]"
    writeFileSync(path.join(repo, "src/lib.ts"), "export const v = 3\n", "utf8")
    const orientAfterDirty = await runCli(["orient", "--repo", repo, "--json"], { hivemindHome })
    expect(orientAfterDirty.exitCode).toBe(0)
    expect((JSON.parse(orientAfterDirty.stdout) as { receipt: string }).receipt).toBe("Outdated")

    const impactText = await runCli(["impact", "--repo", repo, "--paths", "src/lib.ts"], { hivemindHome })
    expect(impactText.exitCode).toBe(0)
    expect(impactText.stdout).not.toContain("[STALE]")
  })

  test("Wave 2A: Antigravity/Claude/Cursor hook stdout contracts, foreground SIGTERM, and launchd-safe setup + --include-opencode + help", async () => {
    const hivemindHome = makeTempDir("hm-w2a-hook-home-")
    const fakeHome = makeTempDir("hm-w2a-setup-home-")
    const projectDir = makeTempDir("hm-w2a-setup-proj-")
    const nonGitDir = makeTempDir("hm-w2a-nongit-")
    const repo = initGitRepo(makeTempDir("hm-w2a-hook-repo-"))
    commitFile(repo, "src/main.ts", "export const x = 1\n", "feat: main")
    await runCli(["init", "--repo", repo, "--json"], { hivemindHome })

    // Antigravity hook on non-Git cwd fails soft with {} and exit 0
    const agyNonGit = await runCli(["hook", "antigravity"], {
      hivemindHome,
      stdinText: JSON.stringify({ conversationId: "conv-1", workspacePaths: [nonGitDir] }),
    })
    expect(agyNonGit.exitCode).toBe(0)
    expect(JSON.parse(agyNonGit.stdout)).toEqual({})

    // Antigravity hook on valid Git repo injects <hivemind_orient> systemMessage and exits 0
    const agyGit = await runCli(["hook", "antigravity"], {
      hivemindHome,
      stdinText: JSON.stringify({ conversationId: "conv-2", workspacePaths: [nonGitDir, repo] }),
    })
    expect(agyGit.exitCode).toBe(0)
    const agyParsed = JSON.parse(agyGit.stdout) as {
      injectSteps: Array<{ systemMessage: { systemMessage: string } }>
    }
    expect(agyParsed.injectSteps.length).toBe(1)
    expect(agyParsed.injectSteps[0]!.systemMessage.systemMessage).toContain("<hivemind_orient>")
    expect(agyParsed.injectSteps[0]!.systemMessage.systemMessage).toContain(path.basename(repo))

    // Claude & Cursor hooks emit {} by default (without --json) and fail soft on non-Git cwd
    const claudeDefault = await runCli(["hook", "claude"], {
      hivemindHome,
      stdinText: JSON.stringify({ hook_event_name: "Stop", session_id: "c1", cwd: nonGitDir }),
    })
    expect(claudeDefault.exitCode).toBe(0)
    expect(claudeDefault.stdout).toBe("{}\n")

    const cursorDefault = await runCli(["hook", "cursor"], {
      hivemindHome,
      stdinText: JSON.stringify({ hook_event_name: "stop", conversation_id: "cur1", workspace_roots: [nonGitDir] }),
    })
    expect(cursorDefault.exitCode).toBe(0)
    expect(cursorDefault.stdout).toBe("{}\n")

    // Setup --global emits launchd-safe absolute bun + cli + env.PATH, Antigravity named group hook, Cursor global hooks, and Devin MCP
    mkdirSync(path.join(fakeHome, ".gemini", "config"), { recursive: true })
    writeFileSync(
      path.join(fakeHome, ".gemini", "config", "hooks.json"),
      JSON.stringify({ hooks: { SessionStart: [{ type: "command", command: "echo other" }] } }, null, 2),
    )
    const globalSetup = await runCli(["setup", "--global", "--json"], { homeDir: fakeHome })
    expect(globalSetup.exitCode).toBe(0)

    const agyMcp = JSON.parse(readFileSync(path.join(fakeHome, ".gemini", "config", "mcp_config.json"), "utf8"))
    expect(path.isAbsolute(agyMcp.mcpServers.hivemind.command)).toBe(true)
    expect(agyMcp.mcpServers.hivemind.args[0]).toBe("run")
    expect(path.isAbsolute(agyMcp.mcpServers.hivemind.args[1])).toBe(true)
    expect(agyMcp.mcpServers.hivemind.args[2]).toBe("mcp-stdio")
    expect(agyMcp.mcpServers.hivemind.env?.PATH).toContain("/opt/homebrew/bin")
    expect("type" in agyMcp.mcpServers.hivemind).toBe(false)

    const agyHooks = JSON.parse(readFileSync(path.join(fakeHome, ".gemini", "config", "hooks.json"), "utf8"))
    expect(agyHooks["hivemind-substrate"]?.SessionStart?.[0]?.command).toContain("hook antigravity")

    expect(existsSync(path.join(fakeHome, ".cursor", "hooks.json"))).toBe(true)
    expect(existsSync(path.join(fakeHome, ".config", "devin", "mcp_config.json"))).toBe(true)

    // Setup --project creates .cursor/rules/hivemind.mdc and --include-opencode actually wires opencode.json with .bak
    writeFileSync(path.join(projectDir, "opencode.json"), '{\n  "plugins": []\n}\n', "utf8")
    const projSetup = await runCli(["setup", "--project", projectDir, "--include-opencode", "--json"], {
      homeDir: fakeHome,
    })
    expect(projSetup.exitCode).toBe(0)
    expect(existsSync(path.join(projectDir, ".cursor", "rules", "hivemind.mdc"))).toBe(true)
    expect(existsSync(path.join(projectDir, "opencode.json.bak"))).toBe(true)
    const wiredOc = JSON.parse(readFileSync(path.join(projectDir, "opencode.json"), "utf8")) as {
      plugins: Array<{ package?: string }>
    }
    expect(wiredOc.plugins.some((p) => p.package === "hivemind-substrate")).toBe(true)

    // Help text removes Wave 1 labels and supports rich per-subcommand help
    const helpRes = await runCli(["--help"])
    expect(helpRes.stdout).not.toContain("Wave 1")
    expect(helpRes.stdout).toContain("work_unit")
    expect(helpRes.stdout).toContain("antigravity")
    const recordHelp = await runCli(["record", "--help"])
    expect(recordHelp.stdout).not.toContain("Wave 1")
    expect(recordHelp.stdout).toContain("work_unit")

    // Foreground daemon SIGTERM shuts down cleanly and removes daemon.lock & daemon.json
    const fgHome = makeTempDir("hm-w2a-fg-home-")
    const fgProc = Bun.spawn([CLI_ENTRY, "daemon", "start", "--foreground", "--home", fgHome, "--port", "0"], {
      cwd: REPO_ROOT,
      stdout: "pipe",
      stderr: "pipe",
    })
    const { discoverDaemon } = await import("../src/daemon/client.ts")
    let fgConn: Awaited<ReturnType<typeof discoverDaemon>> = null
    const dl = Date.now() + 5000
    while (Date.now() < dl) {
      fgConn = await discoverDaemon({ homeDir: fgHome, timeoutMs: 200 })
      if (fgConn) break
      await Bun.sleep(40)
    }
    expect(fgConn).not.toBeNull()
    fgProc.kill("SIGTERM")
    const fgCode = await fgProc.exited
    expect(fgCode).toBe(0)
    expect(existsSync(path.join(fgHome, "daemon.lock"))).toBe(false)
    expect(existsSync(path.join(fgHome, "daemon.json"))).toBe(false)

    // daemon stop NEVER kills an unrelated/recycled live PID written into a stale daemon.lock
    const recycledHome = makeTempDir("hm-w2a-recycled-")
    const sleeper = Bun.spawn(["sleep", "30"], { stdout: "ignore", stderr: "ignore" })
    try {
      writeFileSync(path.join(recycledHome, "daemon.lock"), `${sleeper.pid} ${Date.now() - 60_000} deadbeef\n`)
      const stopRecycled = await runCli(["daemon", "stop", "--json"], { hivemindHome: recycledHome })
      expect(stopRecycled.exitCode).toBe(0)
      expect((JSON.parse(stopRecycled.stdout) as { stopped: boolean }).stopped).toBe(false)
      // Verify the unrelated sleep process is still alive (not killed!)
      let stillAlive = false
      try {
        process.kill(sleeper.pid, 0)
        stillAlive = true
      } catch {
        stillAlive = false
      }
      expect(stillAlive).toBe(true)
      expect(existsSync(path.join(recycledHome, "daemon.lock"))).toBe(false)
    } finally {
      try {
        sleeper.kill("SIGKILL")
      } catch {
        // intentional: cleanup test sleeper subprocess
      }
    }
  })

  test("Wave 2A: bin/install.mjs supports --project=<dir>, opencode.jsonc, atomic .bak, rejects flag value; local-build.mjs expands ~/", () => {
    const projDir = makeTempDir("hm-install-proj-")
    const jsoncPath = path.join(projDir, "opencode.jsonc")
    writeFileSync(jsoncPath, '// comment preserved\n{\n  "plugins": [],\n}\n', "utf8")

    const installBin = path.join(REPO_ROOT, "bin/install.mjs")
    // Flag-looking value after --project is rejected with exit 1
    const badInstall = Bun.spawnSync(["node", installBin, "--project", "--check"], { stdout: "pipe", stderr: "pipe" })
    expect(badInstall.exitCode).toBe(1)

    // --project=<dir> detects existing opencode.jsonc and creates .bak backup
    const goodInstall = Bun.spawnSync(["node", installBin, `--project=${projDir}`], { stdout: "pipe", stderr: "pipe" })
    expect(goodInstall.exitCode).toBe(0)
    expect(existsSync(`${jsoncPath}.bak`)).toBe(true)
    const updatedJsonc = readFileSync(jsoncPath, "utf8")
    expect(updatedJsonc).toContain("// comment preserved")
    expect(updatedJsonc).toContain("hivemind-substrate")

    // scripts/local-build.mjs expands ~/ before path.resolve
    const fakeHome = makeTempDir("hm-lb-home-")
    const cfgPath = path.join(fakeHome, "opencode.json")
    const relFromHome = path.relative(fakeHome, REPO_ROOT)
    // Only test ~ expansion when a symlink inside fakeHome points to REPO_ROOT
    const linkedCheckout = path.join(fakeHome, "checkout-link")
    const { symlinkSync } = require("node:fs") as typeof import("node:fs")
    symlinkSync(REPO_ROOT, linkedCheckout)
    writeFileSync(cfgPath, JSON.stringify({ plugins: ["~/checkout-link"] }, null, 2), "utf8")
    expect(relFromHome.length).toBeGreaterThan(0)
    const lbCheck = Bun.spawnSync(
      ["node", path.join(REPO_ROOT, "scripts/local-build.mjs"), "check", "--checkout", REPO_ROOT, "--config", cfgPath],
      { env: { ...process.env, HOME: fakeHome }, stdout: "pipe", stderr: "pipe" },
    )
    const lbOut = JSON.parse(lbCheck.stdout.toString("utf8")) as {
      entries: Array<{ status: string }>
    }
    expect(lbOut.entries[0]?.status).toBe("source")
  })

  test("Remediation B regressions: offline hook/impact dirty-tree invalidation, offline receipt scrubbing, Stage B rebuild preservation, lock PID check, and install.mjs hardening", async () => {
    const hivemindHome = makeTempDir("hm-remb-home-")
    const repo = initGitRepo(makeTempDir("hm-remb-repo-"))
    commitFile(repo, "package.json", JSON.stringify({ name: "remb-app", scripts: { test: "bun test" } }), "chore: pkg")
    const headSha = commitFile(repo, "src/app.ts", "export const ok = true\n", "feat: app")
    await runCli(["init", "--repo", repo, "--json"], { hivemindHome })

    // 1. Offline Antigravity hook + offline impact live dirty-tree receipt invalidation
    const passReceipt = await runCli(
      [
        "record",
        "--repo",
        repo,
        "--kind",
        "receipt",
        "--payload",
        JSON.stringify({ command: "bun test", exit_code: 0, outcome: "pass", covered_paths: ["src/app.ts"] }),
        "--json",
      ],
      { hivemindHome },
    )
    expect(passReceipt.exitCode).toBe(0)
    const passReceiptId = (JSON.parse(passReceipt.stdout) as { id: string }).id

    const cleanHook = await runCli(["hook", "antigravity"], {
      hivemindHome,
      stdinText: JSON.stringify({ conversationId: "c-clean", workspacePaths: [repo] }),
    })
    expect(cleanHook.exitCode).toBe(0)
    const cleanHookMsg = (JSON.parse(cleanHook.stdout) as { injectSteps: Array<{ systemMessage: { systemMessage: string } }> })
      .injectSteps[0]!.systemMessage.systemMessage
    expect(cleanHookMsg).toContain(`Verification: Verified @ ${headSha.slice(0, 7)}`)

    const cleanImpactJson = await runCli(["impact", "--repo", repo, "--paths", "src/app.ts", "--json"], { hivemindHome })
    expect(cleanImpactJson.exitCode).toBe(0)
    const cleanReceipts = (JSON.parse(cleanImpactJson.stdout) as { receipts: Array<{ receipt_id: string; is_stale: number }> }).receipts
    expect(cleanReceipts.find((r) => r.receipt_id === passReceiptId)?.is_stale).toBe(0)

    // Dirty src/app.ts at the SAME HEAD SHA -> BOTH offline hook antigravity AND offline impact MUST report Outdated / is_stale: 1
    writeFileSync(path.join(repo, "src/app.ts"), "export const ok = false\n", "utf8")

    const dirtyHook = await runCli(["hook", "antigravity"], {
      hivemindHome,
      stdinText: JSON.stringify({ conversationId: "c-dirty", workspacePaths: [repo] }),
    })
    expect(dirtyHook.exitCode).toBe(0)
    const dirtyHookMsg = (JSON.parse(dirtyHook.stdout) as { injectSteps: Array<{ systemMessage: { systemMessage: string } }> })
      .injectSteps[0]!.systemMessage.systemMessage
    expect(dirtyHookMsg).toContain("Verification: Outdated")
    expect(dirtyHookMsg).not.toContain("Verified @")

    const dirtyImpactJson = await runCli(["impact", "--repo", repo, "--paths", "src/app.ts", "--json"], { hivemindHome })
    expect(dirtyImpactJson.exitCode).toBe(0)
    const dirtyReceipts = (JSON.parse(dirtyImpactJson.stdout) as { receipts: Array<{ receipt_id: string; is_stale: number }> }).receipts
    expect(dirtyReceipts.find((r) => r.receipt_id === passReceiptId)?.is_stale).toBe(1)

    const dirtyImpactText = await runCli(["impact", "--repo", repo, "--paths", "src/app.ts"], { hivemindHome })
    expect(dirtyImpactText.exitCode).toBe(0)
    expect(dirtyImpactText.stdout).toContain("[Outdated]")
    expect(dirtyImpactText.stdout).not.toContain("[pass]")

    // 2. Offline record --kind receipt AND offline run MUST scrub secrets before persisting to SQLite/FTS/LearnedPattern
    const secretApiKey = ["sk", "live", "SuperSecretReceiptKey98765"].join("-")
    const secretGhTok = ["ghp", "AbCdEfGhIjKlMnOpQrStUvWxYz123456"].join("_")
    const secretRec = await runCli(
      [
        "record",
        "--repo",
        repo,
        "--kind",
        "receipt",
        "--payload",
        JSON.stringify({
          command: "bun test",
          exit_code: 1,
          outcome: "fail",
          output_excerpt: `AuthError: failed using ${secretApiKey} in test`,
          error_sig_normalized: `autherror: failed using ${secretGhTok}`,
          covered_paths: ["src/app.ts"],
        }),
        "--json",
      ],
      { hivemindHome },
    )
    expect(secretRec.exitCode).toBe(0)
    const secretRecId = (JSON.parse(secretRec.stdout) as { id: string }).id

    const dbPath = path.join(hivemindHome, "control-plane.sqlite")
    const hubAfterSecretRec = queryHubSnapshot(dbPath, { canonicalRoot: repo })
    const savedSecretRec = hubAfterSecretRec.receipts.find((r) => r.receipt_id === secretRecId)!
    expect(savedSecretRec.output_excerpt).not.toContain(secretApiKey)
    expect(savedSecretRec.output_excerpt).toContain("[REDACTED:")
    expect(savedSecretRec.error_sig_normalized).not.toContain(secretGhTok)
    expect(savedSecretRec.error_sig_normalized).toContain("[REDACTED:")

    // Offline `hivemind run` fail -> bounded fix -> pass synthesizes LearnedPattern with ZERO secrets in receipt, FTS, or pattern
    const secretRunTok = ["sk", "proj", "OfflineRunSecretToken1234567890"].join("-")
    const probeScript = path.join(repo, "probe.ts")
    writeFileSync(
      probeScript,
      `if (!process.env.PASS_PROBE) { console.error("AuthError: rejected ${secretRunTok}"); process.exit(1) }\n`,
      "utf8",
    )
    const failRunRes = await runCli(["run", "--repo", repo, "--json", "--", "bun", "run", "probe.ts"], { hivemindHome })
    expect(failRunRes.exitCode).toBe(1)
    const failRunJson = JSON.parse(failRunRes.stdout) as { receipt_id: string; error_sig_normalized: string | null }
    expect(failRunJson.error_sig_normalized ?? "").not.toContain(secretRunTok)

    writeFileSync(probeScript, 'console.log("ok")\n', "utf8")
    const passRunRes = await runCli(["run", "--repo", repo, "--json", "--", "bun", "run", "probe.ts"], { hivemindHome })
    expect(passRunRes.exitCode).toBe(0)
    const passRunJson = JSON.parse(passRunRes.stdout) as { synthesized_pattern_id: string | null }
    expect(passRunJson.synthesized_pattern_id).toMatch(/^pat_/)

    const roDb = openReadOnlyControlPlane(dbPath)!
    try {
      const ftsHits = roDb
        .query("SELECT entity_id, title, body FROM hivemind_fts WHERE body LIKE ? OR title LIKE ?")
        .all(`%${secretRunTok}%`, `%${secretRunTok}%`)
      expect(ftsHits.length).toBe(0)
      const ftsHitsApi = roDb
        .query("SELECT entity_id, title, body FROM hivemind_fts WHERE body LIKE ? OR body LIKE ?")
        .all(`%${secretApiKey}%`, `%${secretGhTok}%`)
      expect(ftsHitsApi.length).toBe(0)
    } finally {
      closeReadOnlyControlPlane(roDb)
    }
    const hubAfterRun = queryHubSnapshot(dbPath, { canonicalRoot: repo })
    const failRunRow = hubAfterRun.receipts.find((r) => r.receipt_id === failRunJson.receipt_id)!
    expect(failRunRow.output_excerpt).not.toContain(secretRunTok)
    expect(failRunRow.error_sig_normalized ?? "").not.toContain(secretRunTok)
    const synthPat = hubAfterRun.patterns.find((p) => p.pattern_id === passRunJson.synthesized_pattern_id)!
    expect(synthPat.symptom).not.toContain(secretRunTok)
    expect(synthPat.normalized_sig).not.toContain(secretRunTok)
    expect(synthPat.root_cause).not.toContain(secretRunTok)
    expect(synthPat.fix_rule).not.toContain(secretRunTok)

    // 3. Rebuild against a readable Stage B DB preserves B_enriched + agent_enriched modules
    const ingestStageB = await runCli(["ingest-map", "--repo", repo, "--stdin", "--json"], {
      hivemindHome,
      stdinText: JSON.stringify({
        base_commit_sha: headSha,
        modules: [
          {
            root_path: "src",
            name: "app-domain",
            kind: "domain",
            language_primary: "typescript",
            entrypoints: ["src/app.ts"],
            test_commands: ["bun test"],
          },
        ],
      }),
    })
    expect(ingestStageB.exitCode).toBe(0)
    const fakeUserHome = makeTempDir("hm-remb-user-")
    const rebuiltReadable = await runCli(["rebuild", "--repo", repo, "--json"], {
      hivemindHome,
      homeDir: fakeUserHome,
    })
    expect(rebuiltReadable.exitCode).toBe(0)
    const hubAfterRebuild = queryHubSnapshot(dbPath, { canonicalRoot: repo })
    expect(hubAfterRebuild.project?.init_stage).toBe("B_enriched")
    expect(
      hubAfterRebuild.modules.some((m) => m.name === "app-domain" && m.source === "agent_enriched"),
    ).toBe(true)

    // 4. quiesceLiveDaemon checks daemon.lock PID before unlinking so a lock freshly claimed by another PID is NEVER unlinked
    const lockRaceHome = makeTempDir("hm-remb-lockrace-")
    const sleeper = Bun.spawn(["sleep", "30"], { stdout: "ignore", stderr: "ignore" })
    try {
      // Simulate stale daemon.json from dead PID 999999 while another starter (sleeper.pid) freshly claimed daemon.lock
      writeFileSync(
        path.join(lockRaceHome, "daemon.json"),
        JSON.stringify({ pid: 999999, host: "127.0.0.1", port: 41234, token_file: path.join(lockRaceHome, "token") }),
        "utf8",
      )
      writeFileSync(path.join(lockRaceHome, "daemon.lock"), `${sleeper.pid} ${Date.now()} freshstarter\n`, "utf8")

      const stopRace = await runCli(["daemon", "stop", "--json"], { hivemindHome: lockRaceHome })
      expect(stopRace.exitCode).toBe(0)
      expect((JSON.parse(stopRace.stdout) as { stopped: boolean }).stopped).toBe(false)
      expect(existsSync(path.join(lockRaceHome, "daemon.lock"))).toBe(true)
      expect(readFileSync(path.join(lockRaceHome, "daemon.lock"), "utf8")).toContain(String(sleeper.pid))
    } finally {
      try {
        sleeper.kill("SIGKILL")
      } catch {
        // intentional: cleanup test sleeper subprocess
      }
    }

    // 5. bin/install.mjs rejects malformed JSONC, rejects non-array plugins, and recognizes local build snapshot paths
    const installBin = path.join(REPO_ROOT, "bin/install.mjs")

    const malformedDir = makeTempDir("hm-inst-badjsonc-")
    const malformedPath = path.join(malformedDir, "opencode.jsonc")
    const malformedRaw = '{\n  "plugins": [\n'
    writeFileSync(malformedPath, malformedRaw, "utf8")
    const badJsoncRes = Bun.spawnSync(["node", installBin, "--project", malformedDir], { stdout: "pipe", stderr: "pipe" })
    expect(badJsoncRes.exitCode).toBe(1)
    expect(badJsoncRes.stderr.toString("utf8")).toContain("invalid JSONC")
    expect(readFileSync(malformedPath, "utf8")).toBe(malformedRaw)

    const nonArrayDir = makeTempDir("hm-inst-nonarray-")
    const nonArrayPath = path.join(nonArrayDir, "opencode.json")
    const nonArrayRaw = JSON.stringify({ plugins: "hivemind-substrate" }, null, 2)
    writeFileSync(nonArrayPath, nonArrayRaw, "utf8")
    const nonArrayRes = Bun.spawnSync(["node", installBin, "--project", nonArrayDir], { stdout: "pipe", stderr: "pipe" })
    expect(nonArrayRes.exitCode).toBe(1)
    expect(nonArrayRes.stderr.toString("utf8")).toContain("non-array")
    expect(readFileSync(nonArrayPath, "utf8")).toBe(nonArrayRaw)

    const snapshotDir = makeTempDir("hm-inst-snapshot-")
    const snapshotPath = path.join(snapshotDir, "opencode.json")
    const snapshotRaw =
      JSON.stringify(
        {
          plugins: [
            {
              package:
                "/Users/MAC/Documents/coding-projects/hivemind-substrate/.local-builds/snapshots/deadbeef12345678",
            },
          ],
        },
        null,
        2,
      ) + "\n"
    writeFileSync(snapshotPath, snapshotRaw, "utf8")
    const snapshotRes = Bun.spawnSync(["node", installBin, "--project", snapshotDir], { stdout: "pipe", stderr: "pipe" })
    expect(snapshotRes.exitCode).toBe(0)
    expect(snapshotRes.stdout.toString("utf8")).toContain("already wired")
    expect(readFileSync(snapshotPath, "utf8")).toBe(snapshotRaw)

    const checkoutDir = makeTempDir("hm-inst-checkout-")
    const checkoutPath = path.join(checkoutDir, "opencode.json")
    const checkoutRaw = JSON.stringify({ plugins: ["/Users/MAC/Documents/coding-projects/hivemind-substrate"] }, null, 2) + "\n"
    writeFileSync(checkoutPath, checkoutRaw, "utf8")
    const checkoutRes = Bun.spawnSync(["node", installBin, "--project", checkoutDir], { stdout: "pipe", stderr: "pipe" })
    expect(checkoutRes.exitCode).toBe(0)
    expect(checkoutRes.stdout.toString("utf8")).toContain("already wired")
    expect(readFileSync(checkoutPath, "utf8")).toBe(checkoutRaw)
  })

  test("E42-04: ignore / --list / --unignore persists ~/.hivemind/ignored-repos.json idempotently", async () => {
    const hivemindHome = makeTempDir("hm-ignore-home-")
    const repo = initGitRepo(makeTempDir("hm-ignore-repo-"))
    commitFile(repo, "src/a.ts", "export const a = 1\n", "feat: init")

    const ign = await runCli(["ignore", repo, "--json"], { hivemindHome })
    expect(ign.exitCode).toBe(0)
    const ignJson = JSON.parse(ign.stdout) as { ok: boolean; added: boolean; path: string; paths: string[] }
    expect(ignJson.ok).toBe(true)
    expect(ignJson.added).toBe(true)
    expect(ignJson.paths).toContain(ignJson.path)
    expect(existsSync(path.join(hivemindHome, "ignored-repos.json"))).toBe(true)

    const listed = await runCli(["ignore", "--list", "--json"], { hivemindHome })
    expect(listed.exitCode).toBe(0)
    const listJson = JSON.parse(listed.stdout) as { paths: string[]; count: number }
    expect(listJson.count).toBe(1)

    const unign = await runCli(["ignore", repo, "--unignore", "--json"], { hivemindHome })
    expect(unign.exitCode).toBe(0)
    const unignJson = JSON.parse(unign.stdout) as { removed: boolean; paths: string[] }
    expect(unignJson.removed).toBe(true)
    expect(unignJson.paths).toEqual([])
  })

  test("E42-04: doctor --ecosystem --strict passes on live Layer 0/1 store and exits non-zero on injected FK or SCAN defect", async () => {
    const hivemindHome = makeTempDir("hm-doctor-home-")
    const repo = initGitRepo(makeTempDir("hm-doctor-repo-"))
    commitFile(
      repo,
      "package.json",
      JSON.stringify({ name: "doctor-ws", workspaces: ["packages/*"] }, null, 2),
      "chore: root pkg",
    )
    commitFile(
      repo,
      "packages/core/package.json",
      JSON.stringify({ name: "@doc/core", scripts: { test: "bun test packages/core" } }, null, 2),
      "chore: core pkg",
    )
    commitFile(repo, "packages/core/src/index.ts", "export function verifyToken(): boolean { return true }\n", "feat: core v1")
    commitFile(
      repo,
      "packages/app/package.json",
      JSON.stringify({ name: "@doc/app", scripts: { test: "bun test packages/app" } }, null, 2),
      "chore: app pkg",
    )
    commitFile(
      repo,
      "packages/app/src/index.ts",
      'import { verifyToken } from "../../core/src/index.ts"\nexport const ok = verifyToken()\n',
      "feat: pair1",
    )
    writeFileSync(path.join(repo, "packages/core/src/index.ts"), "export function verifyToken(): boolean { return true }\n// v2\n", "utf8")
    writeFileSync(
      path.join(repo, "packages/app/src/index.ts"),
      'import { verifyToken } from "../../core/src/index.ts"\nexport const ok = verifyToken()\n// v2\n',
      "utf8",
    )
    runGit(repo, ["add", "."])
    runGit(repo, ["commit", "-m", "feat: cochange commit 2"])
    writeFileSync(path.join(repo, "packages/core/src/index.ts"), "export function verifyToken(): boolean { return true }\n// v3\n", "utf8")
    writeFileSync(
      path.join(repo, "packages/app/src/index.ts"),
      'import { verifyToken } from "../../core/src/index.ts"\nexport const ok = verifyToken()\n// v3\n',
      "utf8",
    )
    runGit(repo, ["add", "."])
    runGit(repo, ["commit", "-m", "feat: cochange commit 3"])
    commitFile(repo, "AGENTS.md", "# Doctor Repo Rules\n\nverifyToken must stay pure.\n", "docs: AGENTS")
    commitFile(
      repo,
      ".planning/phases/p1/tickets/P1-01.md",
      "---\nlabels: [ticket]\nissue: #12\n---\n# P1-01\n\nImplement `packages/core/src/index.ts`.\n",
      "docs: ticket with label tag",
    )
    writeFileSync(path.join(repo, "packages/core/src/dirty.ts"), "export const dirty = 1\n", "utf8")

    const initRes = await runCli(["init", "--repo", repo, "--json"], { hivemindHome })
    expect(initRes.exitCode).toBe(0)

    const passDoc = await runCli(["doctor", "--ecosystem", "--strict", "--stage", "layer1", "--json"], { hivemindHome })
    expect(passDoc.exitCode).toBe(0)
    const passJson = JSON.parse(passDoc.stdout) as {
      ok: boolean
      checked_objects: number
      registry_objects: number
      registry_violations: unknown[]
      runtime_violations: unknown[]
    }
    expect(passJson.ok).toBe(true)
    expect(passJson.checked_objects).toBe(25)
    expect(passJson.registry_objects).toBe(25)
    expect(passJson.registry_violations).toEqual([])
    expect(passJson.runtime_violations).toEqual([])

    // Inject orphan FK violation -> --strict must exit non-zero
    const { Database } = await import("bun:sqlite")
    const fkDb = new Database(path.join(hivemindHome, "control-plane.sqlite"))
    fkDb.exec("PRAGMA foreign_keys = OFF")
    const now = Date.now()
    fkDb.query(
      `INSERT INTO living_artifact (
        artifact_id, project_id, parent_artifact_id, owning_module_id, workstream_id, last_mutating_loop_id,
        rel_path, artifact_family, artifact_subtype, title, lifecycle_status, fact_verdict,
        staleness_verdict, conflict_state, covered_digest, github_issue_num, semantic_hash,
        content_sha256, checked_at_head_sha, created_at, updated_at, ended_at, lifecycle_duration_ms, last_verified_at
      ) VALUES (
        'art_deadbeef0001', 'prj_nonexistent_00000000', NULL, NULL, NULL, NULL,
        'ORPHAN.md', 'skeleton', 'orphan', 'Orphan', 'active', 'GROUNDED',
        'VALID', 'NONE', NULL, NULL, 'h1', 'h2', NULL, ?, ?, NULL, 0, ?
      )`,
    ).run(now, now, now)
    fkDb.close()

    const fkDoc = await runCli(["doctor", "--ecosystem", "--strict", "--stage", "schema_only", "--json"], {
      hivemindHome,
    })
    expect(fkDoc.exitCode).not.toBe(0)
    const fkJson = JSON.parse(fkDoc.stdout) as {
      ok: boolean
      runtime_violations: Array<{ code: string }>
    }
    expect(fkJson.ok).toBe(false)
    expect(fkJson.runtime_violations.some((v) => v.code === "FOREIGN_KEY_VIOLATION")).toBe(true)

    // Remove orphan FK, drop index -> EXPLAIN QUERY PLAN unindexed SCAN triggers --strict failure
    const scanDb = new Database(path.join(hivemindHome, "control-plane.sqlite"))
    scanDb.query("DELETE FROM living_artifact WHERE artifact_id = 'art_deadbeef0001'").run()
    scanDb.exec("DROP INDEX IF EXISTS idx_living_artifact_parent")
    scanDb.close()

    const scanDoc = await runCli(["doctor", "--ecosystem", "--strict", "--stage", "schema_only", "--json"], {
      hivemindHome,
    })
    expect(scanDoc.exitCode).not.toBe(0)
    const scanJson = JSON.parse(scanDoc.stdout) as {
      ok: boolean
      runtime_violations: Array<{ code: string }>
    }
    expect(scanJson.ok).toBe(false)
    expect(scanJson.runtime_violations.some((v) => v.code === "UNINDEXED_SCAN")).toBe(true)
  })

  test("E42-04: Engine A hivemind impact returns <= 800 tok with contracts, nested AGENTS/GLOSSARY, callers, filtered co-change, tests, and CONTRADICTS_CODE", async () => {
    const hivemindHome = makeTempDir("hm-impact-e4-home-")
    const repo = initGitRepo(makeTempDir("hm-impact-e4-repo-"))
    commitFile(
      repo,
      "package.json",
      JSON.stringify({ name: "impact-ws", workspaces: ["packages/*"] }, null, 2),
      "chore: root pkg",
    )
    commitFile(
      repo,
      "packages/auth/package.json",
      JSON.stringify({ name: "@imp/auth", scripts: { test: "bun test packages/auth" } }, null, 2),
      "chore: auth pkg",
    )
    commitFile(
      repo,
      "packages/auth/AGENTS.md",
      "# Auth Rules\n\nAll callers MUST use `AuthSessionContract`.\n",
      "docs: auth agents",
    )
    commitFile(
      repo,
      "packages/auth/GLOSSARY.md",
      "# Auth Glossary\n\n`AuthSessionContract`: validated JWT token lease.\n",
      "docs: auth glossary",
    )
    commitFile(
      repo,
      "packages/auth/ADR-001.md",
      "# Auth ADR\n\nReplace `packages/auth/src/deleted-legacy.ts` and `legacyMissingAuthFn()` completely.\n",
      "docs: contradicting adr",
    )
    commitFile(
      repo,
      "packages/auth/src/index.ts",
      "export interface AuthSessionContract { readonly uid: string }\nexport function issueToken(uid: string): AuthSessionContract { return { uid } }\n",
      "feat: auth contract",
    )
    commitFile(
      repo,
      "packages/api/package.json",
      JSON.stringify({ name: "@imp/api", scripts: { test: "bun test packages/api" } }, null, 2),
      "chore: api pkg",
    )
    commitFile(
      repo,
      "packages/api/src/handler.ts",
      'import { issueToken, type AuthSessionContract } from "../../auth/src/index.ts"\nexport function handleLogin(): AuthSessionContract { return issueToken("u1") }\n',
      "feat: api caller 1",
    )
    writeFileSync(
      path.join(repo, "packages/auth/src/index.ts"),
      "export interface AuthSessionContract { readonly uid: string; readonly exp?: number }\nexport function issueToken(uid: string): AuthSessionContract { return { uid } }\n",
      "utf8",
    )
    writeFileSync(
      path.join(repo, "packages/api/src/handler.ts"),
      'import { issueToken, type AuthSessionContract } from "../../auth/src/index.ts"\nexport function handleLogin(u = "u1"): AuthSessionContract { return issueToken(u) }\n',
      "utf8",
    )
    runGit(repo, ["add", "."])
    runGit(repo, ["commit", "-m", "feat: cochange pair commit 2"])
    writeFileSync(
      path.join(repo, "packages/auth/src/index.ts"),
      "export interface AuthSessionContract { readonly uid: string; readonly exp?: number; readonly iss?: string }\nexport function issueToken(uid: string): AuthSessionContract { return { uid } }\n",
      "utf8",
    )
    writeFileSync(
      path.join(repo, "packages/api/src/handler.ts"),
      'import { issueToken, type AuthSessionContract } from "../../auth/src/index.ts"\nexport function handleLogin(u = "u2"): AuthSessionContract { return issueToken(u) }\n',
      "utf8",
    )
    runGit(repo, ["add", "."])
    runGit(repo, ["commit", "-m", "feat: cochange pair commit 3"])

    const initRes = await runCli(["init", "--repo", repo, "--json"], { hivemindHome })
    expect(initRes.exitCode).toBe(0)

    const impRes = await runCli(
      ["impact", "--repo", repo, "--paths", "packages/auth/src/index.ts", "--json"],
      { hivemindHome },
    )
    expect(impRes.exitCode).toBe(0)
    expect(estimateTokens(impRes.stdout)).toBeLessThanOrEqual(800)
    const impJson = JSON.parse(impRes.stdout) as {
      ok: boolean
      affected_modules: Array<{ name: string; test_commands: string[]; contracts?: string[] }>
      constraints?: Array<{ rel_path: string }>
      cross_module_callers?: Array<{ from_module: string; to_module: string; edge_kind: string }>
      cochange_neighbors: Array<{ co_commits: number }>
      contradiction_warnings?: Array<{ rel_path: string; verdict: string }>
    }
    expect(impJson.ok).toBe(true)
    expect(impJson.affected_modules.some((m) => m.test_commands.includes("bun test packages/auth"))).toBe(true)
    expect(impJson.affected_modules.some((m) => (m.contracts ?? []).includes("issueToken"))).toBe(true)
    expect(impJson.constraints?.some((c) => c.rel_path === "packages/auth/AGENTS.md")).toBe(true)
    expect(impJson.constraints?.some((c) => c.rel_path === "packages/auth/GLOSSARY.md")).toBe(true)
    expect(
      impJson.cross_module_callers?.some(
        (e) => e.from_module === "packages/api" && e.to_module === "packages/auth",
      ),
    ).toBe(true)
    expect(impJson.cochange_neighbors.every((c) => c.co_commits >= 2)).toBe(true)
    expect(
      impJson.contradiction_warnings?.some(
        (w) => w.rel_path === "packages/auth/ADR-001.md" && w.verdict === "CONTRADICTS_CODE",
      ),
    ).toBe(true)
  })

  test("E42-04 (J1): opencode@v2 Engine A impact <= 800 tok and incremental index latency check when local ref exists", async () => {
    if (!existsSync(OPENCODE_V2_REF)) {
      return
    }
    const hivemindHome = makeTempDir("hm-j1-scale-")
    const db = openControlPlaneStore({ homeDir: hivemindHome })
    try {
      const scan = runStageADeterministicScan({
        repoRoot: OPENCODE_V2_REF,
        db,
        computeAsyncPatchIds: false,
      })
      expect(scan.modules.length).toBeGreaterThan(1)
      expect(scan.livingArtifacts.length).toBeGreaterThan(0)
      expect(runGit(OPENCODE_V2_REF, ["status", "--porcelain"])).toBe("")

      const id = inspectRepositoryGitIdentity(OPENCODE_V2_REF)
      const targetEntry = scan.worktreeFileEntries.find((e) => e.rel_path.endsWith(".ts"))
      expect(targetEntry).toBeDefined()

      const incStart = performance.now()
      const incImpact = await runCli(
        ["impact", "--repo", id.canonicalRoot, "--paths", targetEntry!.rel_path, "--json"],
        { hivemindHome },
      )
      const incElapsedMs = performance.now() - incStart
      expect(incImpact.exitCode).toBe(0)
      expect(estimateTokens(incImpact.stdout)).toBeLessThanOrEqual(800)
      expect(incElapsedMs).toBeLessThan(1000)
    } finally {
      db.close()
    }
  }, 20_000)

  test("E45-03: bin/hivemind.mjs outside-repo smoke check (--help, symlink resolution, setup-skills --check, doctor --ecosystem --strict, and missing-Bun error)", () => {
    const externalCwd = makeTempDir("hm-ext-cwd-")
    const hivemindHome = makeTempDir("hm-ext-home-")
    const projDir = makeTempDir("hm-ext-proj-")
    const launcherBin = path.join(REPO_ROOT, "bin/hivemind.mjs")

    // 1. Direct Node invocation from outside repo checkout
    const helpProc = Bun.spawnSync(["node", launcherBin, "--help"], {
      cwd: externalCwd,
      env: process.env,
      stdout: "pipe",
      stderr: "pipe",
    })
    expect(helpProc.exitCode).toBe(0)
    const helpOut = helpProc.stdout.toString("utf8")
    expect(helpOut).toContain("hivemind search")
    expect(helpOut).toContain("hivemind warmup")
    expect(helpOut).toContain("hivemind models")
    expect(helpOut).toContain("hivemind doctor")
    expect(helpOut).toContain("hivemind setup-skills")

    // 2. Symlinked bin invocation from outside repo checkout
    const symlinkBin = path.join(externalCwd, "hivemind")
    symlinkSync(launcherBin, symlinkBin)
    const skillsCheck = Bun.spawnSync(
      ["node", symlinkBin, "setup-skills", "--project", projDir, "--check", "--json"],
      { cwd: externalCwd, env: process.env, stdout: "pipe", stderr: "pipe" },
    )
    expect(skillsCheck.exitCode).toBe(0)
    const skillsJson = JSON.parse(skillsCheck.stdout.toString("utf8")) as {
      ok: boolean
      installed: boolean
      skills_count: number
    }
    expect(skillsJson.ok).toBe(true)
    expect(skillsJson.installed).toBe(false)
    expect(skillsJson.skills_count).toBe(4)

    // 3. doctor --ecosystem --strict works from external cwd
    const docProc = Bun.spawnSync(
      ["node", symlinkBin, "doctor", "--ecosystem", "--strict", "--stage", "schema_only", "--json"],
      {
        cwd: externalCwd,
        env: { ...process.env, HIVEMIND_HOME: hivemindHome },
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    expect(docProc.exitCode).toBe(0)
    const docJson = JSON.parse(docProc.stdout.toString("utf8")) as { ok: boolean; checked_objects: number }
    expect(docJson.ok).toBe(true)
    expect(docJson.checked_objects).toBe(25)

    // 4. Clear actionable error when Bun is absent
    const missingBunProc = Bun.spawnSync(["node", launcherBin, "--help"], {
      cwd: externalCwd,
      env: { ...process.env, HIVEMIND_BUN_BIN: "" },
      stdout: "pipe",
      stderr: "pipe",
    })
    expect(missingBunProc.exitCode).toBe(1)
    const missingStderr = missingBunProc.stderr.toString("utf8")
    expect(missingStderr).toContain("Bun runtime")
    expect(missingStderr).toContain("https://bun.sh/")
  })

  test("E45-03: bin/install.mjs unifies opencode.json(c) + setup + 4-skill setup-skills (0 eager: true), honors --only-opencode/--check, and local-build includes bin/hivemind.mjs", () => {
    const installBin = path.join(REPO_ROOT, "bin/install.mjs")
    const fakeHome = makeTempDir("hm-inst-home-")
    const projUnified = makeTempDir("hm-inst-unified-")
    const projOnlyOc = makeTempDir("hm-inst-onlyoc-")
    const snapshotRoot = makeTempDir("hm-inst-snaproot-")

    // 1. --check is strictly read-only
    const checkBefore = Bun.spawnSync(["node", installBin, "--project", projUnified, "--check"], {
      cwd: REPO_ROOT,
      env: { ...process.env, HOME: fakeHome },
      stdout: "pipe",
      stderr: "pipe",
    })
    expect(checkBefore.exitCode).toBe(0)
    expect(checkBefore.stdout.toString("utf8")).toContain("not wired")
    expect(existsSync(path.join(projUnified, "opencode.json"))).toBe(false)
    expect(existsSync(path.join(projUnified, ".agents"))).toBe(false)

    // 2. Unified install wires opencode.json (no eager: true), standalone harnesses, and all 4 skills
    const unified = Bun.spawnSync(["node", installBin, "--project", projUnified], {
      cwd: REPO_ROOT,
      env: { ...process.env, HOME: fakeHome },
      stdout: "pipe",
      stderr: "pipe",
    })
    expect(unified.exitCode).toBe(0)
    const ocRaw = readFileSync(path.join(projUnified, "opencode.json"), "utf8")
    expect(ocRaw).toContain('"package": "hivemind-substrate"')
    expect(ocRaw).not.toContain("eager")
    expect(existsSync(path.join(projUnified, ".cursor", "mcp.json"))).toBe(true)
    expect(existsSync(path.join(projUnified, ".agents", "mcp_config.json"))).toBe(true)
    for (const skillName of [
      "hivemind-workflow-init",
      "hivemind-project-init",
      "hivemind-breakdown-and-spec",
      "hivemind-loop-and-memory",
    ]) {
      expect(existsSync(path.join(projUnified, ".agents", "skills", skillName, "SKILL.md"))).toBe(true)
    }

    // 3. Re-running is idempotent
    const repeat = Bun.spawnSync(["node", installBin, "--project", projUnified], {
      cwd: REPO_ROOT,
      env: { ...process.env, HOME: fakeHome },
      stdout: "pipe",
      stderr: "pipe",
    })
    expect(repeat.exitCode).toBe(0)
    expect(repeat.stdout.toString("utf8")).toContain("already wired")
    expect(repeat.stdout.toString("utf8")).toContain("skills (4): unchanged")

    // 4. --only-opencode skips standalone harnesses & skills
    const onlyOc = Bun.spawnSync(["node", installBin, "--project", projOnlyOc, "--only-opencode"], {
      cwd: REPO_ROOT,
      env: { ...process.env, HOME: fakeHome },
      stdout: "pipe",
      stderr: "pipe",
    })
    expect(onlyOc.exitCode).toBe(0)
    expect(existsSync(path.join(projOnlyOc, "opencode.json"))).toBe(true)
    expect(existsSync(path.join(projOnlyOc, ".agents"))).toBe(false)

    // 5. local-build completeness + build passes with bin/hivemind.mjs & 4 skills
    const lbBuild = Bun.spawnSync(
      ["node", path.join(REPO_ROOT, "scripts/local-build.mjs"), "build", "--checkout", REPO_ROOT, "--root", snapshotRoot],
      { cwd: REPO_ROOT, env: process.env, stdout: "pipe", stderr: "pipe" },
    )
    expect(lbBuild.exitCode).toBe(0)
    const lbJson = JSON.parse(lbBuild.stdout.toString("utf8")) as { status: string; path: string }
    expect(lbJson.status).toBe("created")
    expect(existsSync(path.join(lbJson.path, "bin", "hivemind.mjs"))).toBe(true)
    expect(existsSync(path.join(lbJson.path, "skills", "hivemind-loop-and-memory", "SKILL.md"))).toBe(true)
  })

  test("E46-04 Step 6: unified record-ops parity, Antigravity SessionStart 0 Commit undefined, global-default setup, install --skip-opencode, run stdout/flags & doctor --fix", async () => {
    const hivemindHome = makeTempDir("hm-e46-s6-home-")
    const fakeUserHome = makeTempDir("hm-e46-s6-user-")
    const repo = initGitRepo(makeTempDir("hm-e46-s6-repo-"))
    commitFile(repo, "src/lib.ts", "export const v = 1\n", "feat: seed lib")

    // 1. Default `hivemind setup` defaults strictly to --global -> 0 untracked files in clean git repo!
    const origCwd = process.cwd()
    try {
      process.chdir(repo)
      const defaultSetup = await runCli(["setup", "--json"], { homeDir: fakeUserHome, hivemindHome })
      expect(defaultSetup.exitCode).toBe(0)
      const setupParsed = JSON.parse(defaultSetup.stdout) as { scope: string; targets: Array<{ path: string }> }
      expect(setupParsed.scope).toBe("global")
      expect(setupParsed.targets.every((t) => t.path.startsWith(fakeUserHome))).toBe(true)
      const gitStatusProc = Bun.spawnSync(["git", "status", "--porcelain"], { cwd: repo, stdout: "pipe" })
      expect(gitStatusProc.stdout.toString("utf8").trim()).toBe("")
    } finally {
      process.chdir(origCwd)
    }

    // 2. bin/install.mjs --skip-opencode skips writing opencode.json(c) while wiring standalone setup + skills
    const projSkipOc = makeTempDir("hm-e46-s6-skipoc-")
    const skipOcProc = Bun.spawnSync(
      ["node", path.join(REPO_ROOT, "bin/install.mjs"), "--project", projSkipOc, "--skip-opencode"],
      { cwd: REPO_ROOT, env: { ...process.env, HOME: fakeUserHome }, stdout: "pipe", stderr: "pipe" },
    )
    expect(skipOcProc.exitCode).toBe(0)
    expect(existsSync(path.join(projSkipOc, "opencode.json"))).toBe(false)
    expect(existsSync(path.join(projSkipOc, "opencode.jsonc"))).toBe(false)
    expect(existsSync(path.join(projSkipOc, ".agents", "skills", "hivemind-loop-and-memory", "SKILL.md"))).toBe(true)

    // 3. `hivemind run bun --version` passes --version verbatim and streams stdout on success!
    const runVer = await runCli(["run", "--repo", repo, "bun", "--version"], { hivemindHome })
    expect(runVer.exitCode).toBe(0)
    expect(runVer.stdout).toMatch(/\d+\.\d+\.\d+/)

    // 4. Unified record-ops parity (scope:"loop", workflow_init.target_modules, --workstream, loop_gate.gate_status, workstream_reassign.to_workstream_id)
    const initRes = await runCli(["init", "--repo", repo, "--json"], { hivemindHome })
    expect(initRes.exitCode).toBe(0)

    const wfInit = await runCli(
      [
        "record",
        "--repo",
        repo,
        "--kind",
        "workflow_init",
        "--payload",
        JSON.stringify({ workflow_contract_tier: "1_standardized", target_modules: ["src"], summary: "Init with modules" }),
        "--json",
      ],
      { hivemindHome },
    )
    expect(wfInit.exitCode).toBe(0)

    const ws1Res = await runCli(
      [
        "record",
        "--repo",
        repo,
        "--kind",
        "workstream",
        "--payload",
        JSON.stringify({ slug: "ws-alpha", title: "Alpha stream", kind: "feature", current_stage: "implement" }),
        "--json",
      ],
      { hivemindHome },
    )
    expect(ws1Res.exitCode).toBe(0)
    const ws1Id = (JSON.parse(ws1Res.stdout) as { id: string }).id

    const ws2Res = await runCli(
      [
        "record",
        "--repo",
        repo,
        "--kind",
        "workstream",
        "--payload",
        JSON.stringify({ slug: "ws-beta", title: "Beta stream", kind: "feature", current_stage: "verify" }),
        "--json",
      ],
      { hivemindHome },
    )
    expect(ws2Res.exitCode).toBe(0)
    const ws2Id = (JSON.parse(ws2Res.stdout) as { id: string }).id

    // scope: "loop" accepted on decision/retro + --workstream honored
    const loopDecision = await runCli(
      [
        "record",
        "--repo",
        repo,
        "--kind",
        "decision",
        "--workstream",
        ws1Id,
        "--scope",
        "loop",
        "--summary",
        "Keep loop decisions bound cleanly",
        "--json",
      ],
      { hivemindHome },
    )
    expect(loopDecision.exitCode).toBe(0)

    // Seed an execution_run + workflow_loop + stale inactive workstream + non-living artifact row to verify loop_gate.gate_status, workstream_reassign.to_workstream_id, and doctor --fix!
    const { openControlPlaneStore, checkpointAndClose, runImmediate } = await import("../src/store/index.ts")
    const db = openControlPlaneStore({ homeDir: hivemindHome })
    const projId = (db.query("SELECT project_id FROM project LIMIT 1").get() as { project_id: string }).project_id
    const now = Date.now()
    const oldTs = now - 20 * 24 * 60 * 60 * 1000
    runImmediate(db, () => {
      db.query(
        `INSERT INTO execution_run (run_id, project_id, workstream_id, root_run_id, depth, harness, driver, mode, role, native_uri, title, status, created_at, active_started_at, last_event_at, duration_ms, start_head_sha, end_head_sha)
         VALUES (?, ?, ?, ?, 0, 'opencode', 'opencode', 'interactive', 'lead', 'opencode://session/ses_s6', 'S6 test run', 'idle', ?, ?, ?, 1000, NULL, NULL)`,
      ).run("run_opencode_s6000001", projId, ws1Id, "run_opencode_s6000001", now - 5_000, now - 5_000, now - 4_000)
      db.query(
        `INSERT INTO workflow_loop (workflow_loop_id, root_loop_id, project_id, workstream_id, primary_run_id, loop_kind, orchestration_pattern, intent_class, stage, exit_gate_status, preflight_gate_status, started_at, updated_at, duration_ms)
         VALUES (?, ?, ?, ?, ?, 'implement', 'interactive', 'slice_implementation', 'implement', 'open', 'none', ?, ?, 0)`,
      ).run("loop_s6_001", "loop_s6_001", projId, ws1Id, "run_opencode_s6000001", now - 4_000, now - 4_000)
      db.query(
        `INSERT INTO workstream (workstream_id, project_id, slug, kind, title, current_stage, status, assignment_state, started_at, last_active_at, updated_at, duration_ms)
         VALUES (?, ?, 'ancient-stale', 'feature', 'Ancient stale stream', 'implement', 'active', 'confirmed', ?, ?, ?, 0)`,
      ).run("ws_ancient_s6000001", projId, oldTs, oldTs, oldTs)
      db.query(
        `INSERT INTO living_artifact (artifact_id, project_id, rel_path, artifact_family, artifact_subtype, title, lifecycle_status, fact_verdict, content_sha256, created_at, updated_at)
         VALUES (?, ?, '.agents/skills/junk/SKILL.md', 'constitution', 'agents_guide', 'Junk Skill', 'active', 'GROUNDED', 'abc', ?, ?)`,
      ).run("art_junk_s6000001", projId, now, now)
      db.query(
        `INSERT INTO living_artifact (artifact_id, project_id, rel_path, artifact_family, artifact_subtype, title, lifecycle_status, fact_verdict, content_sha256, created_at, updated_at)
         VALUES (?, ?, 'docs/TICKET-FORMAT.md', 'ticket', 'ticket', 'Template', 'active', 'GROUNDED', 'def', ?, ?)`,
      ).run("art_tmpl_s6000002", projId, now, now)
    })
    checkpointAndClose(db)

    // loop_gate accepts gate_status alias
    const gateRes = await runCli(
      [
        "record",
        "--repo",
        repo,
        "--kind",
        "loop_gate",
        "--payload",
        JSON.stringify({ workflow_loop_id: "loop_s6_001", gate_status: "passed" }),
        "--json",
      ],
      { hivemindHome },
    )
    expect(gateRes.exitCode).toBe(0)

    // workstream_reassign accepts to_workstream_id alias
    const reassignRes = await runCli(
      [
        "record",
        "--repo",
        repo,
        "--kind",
        "workstream_reassign",
        "--payload",
        JSON.stringify({ run_id: "run_opencode_s6000001", to_workstream_id: ws2Id }),
        "--json",
      ],
      { hivemindHome },
    )
    expect(reassignRes.exitCode).toBe(0)

    // 5. Idempotent doctor --fix closes ancient workstream & purges non-living artifacts WITHOUT deleting retrospective_note
    const fix1 = await runCli(["doctor", "--fix", "--json"], { hivemindHome })
    expect(fix1.exitCode).toBe(0)
    const fix1Json = JSON.parse(fix1.stdout) as {
      fix: { closed_workstreams: number; purged_non_living_artifacts: number }
    }
    expect(fix1Json.fix.closed_workstreams).toBeGreaterThanOrEqual(1)
    expect(fix1Json.fix.purged_non_living_artifacts).toBe(2)

    const fix2 = await runCli(["doctor", "--fix", "--json"], { hivemindHome })
    expect(fix2.exitCode).toBe(0)
    const fix2Json = JSON.parse(fix2.stdout) as {
      fix: { closed_workstreams: number; purged_non_living_artifacts: number }
    }
    expect(fix2Json.fix.closed_workstreams).toBe(0)
    expect(fix2Json.fix.purged_non_living_artifacts).toBe(0)

    const verifyDb = openControlPlaneStore({ homeDir: hivemindHome })
    try {
      const notesCount = Number(
        (verifyDb.query("SELECT COUNT(*) AS cnt FROM retrospective_note WHERE project_id = ?").get(projId) as { cnt: number }).cnt,
      )
      expect(notesCount).toBeGreaterThanOrEqual(1)
    } finally {
      checkpointAndClose(verifyDb)
    }

    // 6. Antigravity SessionStart hook emits 0 "- Commit undefined: undefined"
    const agyHook = await runCli(["hook", "antigravity"], {
      hivemindHome,
      stdinText: JSON.stringify({ workspacePaths: [repo] }),
    })
    expect(agyHook.exitCode).toBe(0)
    expect(agyHook.stdout).not.toContain("undefined")
  })

  test("E46-04 Rem-S2: offline hivemind run scrubs command and bounds/scrubs stdout & stderr to 16 KiB", async () => {
    const hivemindHome = makeTempDir("hm-cli-rem-s2-home-")
    const repo = initGitRepo(makeTempDir("hm-cli-rem-s2-repo-"))
    commitFile(repo, "src/index.ts", "export const ok = true\n", "feat: init")

    const fakeGh = "ghp_abcdef1234567890abcdef1234567890abcd"
    const fakeSk = "sk-abcdef1234567890ABCDEFGHIJKLMNOPQRST"
    const script = [
      `process.stdout.write("OUT=${fakeGh} " + "A".repeat(25_000))`,
      `process.stderr.write("ERR=${fakeSk} " + "B".repeat(25_000))`,
    ].join("; ")

    const res = await runCli(
      [
        "run",
        "--repo",
        repo,
        "--json",
        "--",
        process.execPath,
        "-e",
        script,
        `--token=${fakeGh}`,
      ],
      { hivemindHome },
    )
    expect(res.exitCode).toBe(0)
    const parsed = JSON.parse(res.stdout) as {
      ok: boolean
      command: string
      stdout: string
      stderr: string
    }
    expect(parsed.ok).toBe(true)
    expect(parsed.command).not.toContain(fakeGh)
    expect(parsed.stdout).not.toContain(fakeGh)
    expect(parsed.stderr).not.toContain(fakeSk)
    expect(parsed.stdout.length).toBeLessThanOrEqual(16_500)
    expect(parsed.stderr.length).toBeLessThanOrEqual(16_500)

    const roDb = openReadOnlyControlPlane(path.join(hivemindHome, "control-plane.sqlite"))!
    try {
      const rows = roDb.query("SELECT command, output_excerpt FROM verification_receipt").all() as Array<{
        command: string
        output_excerpt: string
      }>
      expect(rows.length).toBe(1)
      expect(rows[0]!.command).not.toContain(fakeGh)
      expect(rows[0]!.output_excerpt).not.toContain(fakeGh)
      expect(rows[0]!.output_excerpt).not.toContain(fakeSk)
    } finally {
      closeReadOnlyControlPlane(roDb)
    }
  })

  test("Lane A Item 8 (M2, M3, Minor #1): setup --global skips uninstalled harnesses, Codex TOML merges quoted headers + env subtables, and search online/offline parity", async () => {
    const fakeHome = makeTempDir("hm-lane-a-setup-home-")
    // Seed ONLY Antigravity real state (.gemini/antigravity) + Codex quoted header & env subtable (.codex/auth.json + config.toml)
    mkdirSync(path.join(fakeHome, ".gemini", "antigravity"), { recursive: true })
    mkdirSync(path.join(fakeHome, ".codex"), { recursive: true })
    writeFileSync(path.join(fakeHome, ".codex", "auth.json"), '{"logged_in":true}\n', "utf8")
    writeFileSync(
      path.join(fakeHome, ".codex", "config.toml"),
      [
        'model = "gpt-5.4"',
        "",
        '[mcp_servers."hivemind"]',
        'command = "old-hivemind"',
        'args = ["old"]',
        "startup_timeout_sec = 45",
        "",
        '[mcp_servers."hivemind".env]',
        'CUSTOM_FLAG = "keep-me"',
        'PATH = "/old/path"',
        "",
      ].join("\n"),
      "utf8",
    )

    const prevPath = process.env.PATH
    process.env.PATH = path.join(fakeHome, "empty-path-bin")
    try {
      // M2: setup --global WITHOUT --all or --harnesses wires ONLY installed harnesses (gemini + codex), NEVER cursor/claude/devin!
      const res = await runCli(["setup", "--global", "--json"], { homeDir: fakeHome })
      expect(res.exitCode).toBe(0)
      const parsed = JSON.parse(res.stdout) as {
        targets: Array<{ harness: string; path: string }>
      }
      const wiredHarnesses = new Set(parsed.targets.map((t) => t.harness))
      expect(wiredHarnesses.has("gemini")).toBe(true)
      expect(wiredHarnesses.has("codex")).toBe(true)
      expect(wiredHarnesses.has("cursor")).toBe(false)
      expect(wiredHarnesses.has("claude")).toBe(false)
      expect(wiredHarnesses.has("devin")).toBe(false)
      expect(existsSync(path.join(fakeHome, ".cursor", "mcp.json"))).toBe(false)
      expect(existsSync(path.join(fakeHome, ".claude.json"))).toBe(false)
      expect(existsSync(path.join(fakeHome, ".config", "devin", "mcp_config.json"))).toBe(false)

      // M3: Merged Codex TOML parses cleanly via Bun.TOML.parse, preserves CUSTOM_FLAG & startup_timeout_sec, has zero duplicate env subtable
      const mergedToml = readFileSync(path.join(fakeHome, ".codex", "config.toml"), "utf8")
      const parsedToml = Bun.TOML.parse(mergedToml) as {
        model?: string
        mcp_servers?: {
          hivemind?: {
            command?: string
            args?: string[]
            startup_timeout_sec?: number
            env?: Record<string, string>
          }
        }
      }
      expect(parsedToml.model).toBe("gpt-5.4")
      expect(parsedToml.mcp_servers?.hivemind?.startup_timeout_sec).toBe(45)
      expect(parsedToml.mcp_servers?.hivemind?.env?.CUSTOM_FLAG).toBe("keep-me")
      expect(parsedToml.mcp_servers?.hivemind?.env?.PATH).toBeTruthy()
      expect(mergedToml).not.toContain('[mcp_servers."hivemind".env]')
      expect(mergedToml).not.toContain("[mcp_servers.hivemind.env]")
    } finally {
      process.env.PATH = prevPath
    }

    // Minor #1: hivemind search without --repo aligns online (live daemon) vs offline cross-wing behavior
    const searchHome = makeTempDir("hm-lane-a-search-home-")
    const repoA = initGitRepo(makeTempDir("hm-lane-a-search-a-"))
    const repoB = initGitRepo(makeTempDir("hm-lane-a-search-b-"))
    commitFile(repoA, "src/alpha.ts", "export const alpha = 1\n", "feat: alpha")
    commitFile(repoB, "src/beta.ts", "export const beta = 2\n", "feat: beta")

    expect((await runCli(["init", "--repo", repoA, "--json"], { hivemindHome: searchHome })).exitCode).toBe(0)
    expect((await runCli(["init", "--repo", repoB, "--json"], { hivemindHome: searchHome })).exitCode).toBe(0)
    expect(
      (
        await runCli(
          [
            "record",
            "--repo",
            repoB,
            "--kind",
            "decision",
            "--summary",
            "Use zephyr_crosswing_token_7788 for repoB billing",
            "--json",
          ],
          { hivemindHome: searchHome },
        )
      ).exitCode,
    ).toBe(0)

    const origCwd = process.cwd()
    const { startControlPlaneDaemon } = await import("../src/daemon/index.ts")
    try {
      process.chdir(repoA)
      // Offline search without --repo finds repoB hit across wings
      const offlineRes = await runCli(["search", "zephyr_crosswing_token_7788", "--json"], {
        hivemindHome: searchHome,
      })
      expect(offlineRes.exitCode).toBe(0)
      const offlineJson = JSON.parse(offlineRes.stdout) as { total_hits: number; hits: Array<{ id: string }> }
      expect(offlineJson.total_hits).toBeGreaterThan(0)

      // Online (live daemon) search without --repo MUST ALSO find repoB hit (parity with offline!)
      const daemon = await startControlPlaneDaemon({
        homeDir: searchHome,
        host: "127.0.0.1",
        port: 0,
        installSignalHandlers: false,
        pollIntervalMs: 60_000,
        opencodeDbPath: path.join(searchHome, "no-oc.db"),
        geminiDirs: [],
        stewardAccountsDir: path.join(searchHome, "no-steward"),
        t3DbPath: path.join(searchHome, "no-t3.db"),
      })
      try {
        const onlineRes = await runCli(["search", "zephyr_crosswing_token_7788", "--json"], {
          hivemindHome: searchHome,
        })
        expect(onlineRes.exitCode).toBe(0)
        const onlineJson = JSON.parse(onlineRes.stdout) as { total_hits: number; hits: Array<{ id: string }> }
        expect(onlineJson.total_hits).toBeGreaterThan(0)
      } finally {
        await daemon.stop()
      }
    } finally {
      process.chdir(origCwd)
    }
  })

  test("Final Polish #7, #8 & #12: Codex TOML allows nested mcp_servers keys and escaped quotes/backslashes in headers, and setup detects claude-agent-acp / codex-acp", async () => {
    const fakeHome = makeTempDir("hm-polish-cli-home-")
    const hivemindHome = makeTempDir("hm-polish-cli-hm-")
    const binDir = makeTempDir("hm-polish-cli-bin-")

    // #7 & #8: Valid Codex TOML with nested [profiles.dev] mcp_servers key AND escaped backslash in quoted section header
    mkdirSync(path.join(fakeHome, ".codex"), { recursive: true })
    const tomlPath = path.join(fakeHome, ".codex", "config.toml")
    writeFileSync(
      tomlPath,
      [
        "[profiles.dev]",
        'mcp_servers = ["other"]',
        "",
        '[mcp_servers."my\\\\"]',
        'command = "echo"',
        'args = ["hello"]',
        "",
      ].join("\n"),
      "utf8",
    )

    // #12: Only claude-agent-acp and codex-acp binaries on PATH (no claude / codex binaries)
    for (const binName of ["claude-agent-acp", "codex-acp"]) {
      const binPath = path.join(binDir, binName)
      writeFileSync(binPath, "#!/bin/sh\nexit 0\n", { mode: 0o755 })
    }

    const prevPath = process.env.PATH
    process.env.PATH = binDir
    try {
      const res = await runCli(["setup", "--json"], { homeDir: fakeHome, hivemindHome })
      expect(res.exitCode).toBe(0)
      const out = JSON.parse(res.stdout) as {
        ok: boolean
        skipped_uninstalled_harnesses: string[]
        targets: Array<{ harness: string; kind: string }>
      }
      expect(out.ok).toBe(true)
      const wiredHarnesses = new Set(out.targets.map((t) => t.harness))
      expect(wiredHarnesses.has("claude")).toBe(true)
      expect(wiredHarnesses.has("codex")).toBe(true)
      expect(out.skipped_uninstalled_harnesses).not.toContain("claude")
      expect(out.skipped_uninstalled_harnesses).not.toContain("codex")

      const mergedToml = readFileSync(tomlPath, "utf8")
      const parsed = Bun.TOML.parse(mergedToml) as {
        profiles?: { dev?: { mcp_servers?: string[] } }
        mcp_servers?: Record<string, { command?: string }>
      }
      expect(parsed.profiles?.dev?.mcp_servers).toEqual(["other"])
      expect(parsed.mcp_servers?.["my\\"]?.command).toBe("echo")
      expect(parsed.mcp_servers?.hivemind?.command).toBeTruthy()
    } finally {
      process.env.PATH = prevPath
    }
  })
})
