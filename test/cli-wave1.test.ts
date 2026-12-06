import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { estimateTokens } from "../src/core/index.ts"
import { listTableRowCounts, openReadOnlyControlPlane, closeReadOnlyControlPlane, queryHubSnapshot } from "../src/store/readonly.ts"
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

    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as {
      bin?: Record<string, string>
      files?: string[]
    }
    expect(pkg.bin?.hivemind).toBe("src/cli/index.ts")
    expect(pkg.bin?.["hivemind-substrate"]).toBe("bin/install.mjs")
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
    commitFile(repo, "README.md", "# Demo App\n\nArchitecture overview.\n", "docs: add readme")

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

    const rebuilt = await runCli(["rebuild", "--repo", repo, "--json"], { hivemindHome })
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
})
