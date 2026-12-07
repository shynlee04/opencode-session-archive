// Audited disposable fixture builders for `.agents/skills/verify-hivemind-substrate` (Drive B).
import { Database } from "bun:sqlite"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"

export interface CommandOutput {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  readonly elapsedMs: number
}

export interface CheckResult {
  readonly proves: string
  readonly status: "pass" | "fail" | "blocked"
  readonly expected: string
  readonly actual: string
  readonly elapsed_ms: number
  readonly details?: Record<string, unknown>
}

export interface EvidenceReport {
  readonly drive: string
  readonly ok: boolean
  readonly status: "pass" | "fail" | "blocked"
  readonly timestamp_utc: string
  readonly revision: {
    readonly git_head: string
    readonly bun_version: string
    readonly node_version: string
  }
  readonly test_doubles: readonly string[]
  readonly limitations: readonly string[]
  readonly checks: readonly CheckResult[]
  readonly cleanup?: Record<string, unknown>
}

export const OPENCODE_V244_DDL = `
CREATE TABLE IF NOT EXISTS project (
  id text PRIMARY KEY, worktree text NOT NULL, vcs text, name text,
  icon_url text, icon_url_override text, icon_color text,
  time_created integer NOT NULL, time_updated integer NOT NULL,
  time_initialized integer, time_active integer DEFAULT 0 NOT NULL,
  sandboxes text NOT NULL, commands text, time_archived integer
);
CREATE TABLE IF NOT EXISTS workspace (
  id text PRIMARY KEY, provider text NOT NULL, binding text,
  created_at integer NOT NULL, last_used_at integer NOT NULL
);
CREATE TABLE IF NOT EXISTS worktree (
  project_id text NOT NULL, directory text NOT NULL, strategy text, time_created integer NOT NULL,
  CONSTRAINT worktree_pk PRIMARY KEY(project_id, directory),
  CONSTRAINT fk_worktree_project_id_project_id_fk FOREIGN KEY (project_id) REFERENCES project(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS session_v2 (
  id text PRIMARY KEY, project_id text NOT NULL, workspace_id text, parent_id text,
  fork_session_id text, fork_boundary text, slug text NOT NULL, directory text NOT NULL,
  path text, title text, version text NOT NULL, share_url text,
  summary_additions integer, summary_deletions integer, summary_files integer, summary_diffs text,
  metadata text, cost real DEFAULT 0 NOT NULL,
  tokens_input integer DEFAULT 0 NOT NULL, tokens_output integer DEFAULT 0 NOT NULL,
  tokens_reasoning integer DEFAULT 0 NOT NULL, tokens_cache_read integer DEFAULT 0 NOT NULL,
  tokens_cache_write integer DEFAULT 0 NOT NULL,
  revert text, permission text, agent text, model text,
  time_created integer NOT NULL, time_updated integer NOT NULL,
  time_idle integer, time_viewed integer, idle_outcome text, time_compacting integer,
  time_archived integer, time_suspended integer, resume_attempts integer DEFAULT 0 NOT NULL, time_busy integer,
  CONSTRAINT fk_session_v2_project_id_project_id_fk FOREIGN KEY (project_id) REFERENCES project(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS session_message (
  id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL, seq integer NOT NULL,
  time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL,
  CONSTRAINT fk_session_message_session_id_session_v2_id_fk FOREIGN KEY (session_id) REFERENCES session_v2(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS session_part (
  message_id text NOT NULL, session_id text NOT NULL, ordinal integer NOT NULL,
  type text NOT NULL, call_id text, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL,
  CONSTRAINT session_part_pk PRIMARY KEY(message_id, ordinal),
  CONSTRAINT fk_session_part_message_id_session_message_id_fk FOREIGN KEY (message_id) REFERENCES session_message(id) ON DELETE CASCADE,
  CONSTRAINT fk_session_part_session_id_session_v2_id_fk FOREIGN KEY (session_id) REFERENCES session_v2(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS blob (
  hash text PRIMARY KEY, mime text NOT NULL, bytes integer NOT NULL,
  width integer, height integer, data blob NOT NULL, time_created integer NOT NULL
);
CREATE TABLE IF NOT EXISTS kv (
  key text PRIMARY KEY, value text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL
);
`

export function runSync(
  cmd: readonly string[],
  opts: { cwd?: string; env?: Record<string, string | undefined>; stdin?: string; repoRoot: string },
): CommandOutput {
  const t0 = performance.now()
  const proc = Bun.spawnSync([...cmd], {
    cwd: opts.cwd ?? opts.repoRoot,
    env: opts.env,
    stdin: opts.stdin !== undefined ? Buffer.from(opts.stdin, "utf8") : undefined,
    stdout: "pipe",
    stderr: "pipe",
  })
  return {
    exitCode: proc.exitCode,
    stdout: proc.stdout.toString("utf8"),
    stderr: proc.stderr.toString("utf8"),
    elapsedMs: Math.round((performance.now() - t0) * 100) / 100,
  }
}

export async function runAsync(
  cmd: readonly string[],
  opts: { cwd?: string; env?: Record<string, string | undefined>; stdin?: string; repoRoot: string },
): Promise<CommandOutput> {
  const t0 = performance.now()
  const proc = Bun.spawn([...cmd], {
    cwd: opts.cwd ?? opts.repoRoot,
    env: opts.env,
    stdin: opts.stdin !== undefined ? new Response(opts.stdin) : undefined,
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return {
    exitCode,
    stdout,
    stderr,
    elapsedMs: Math.round((performance.now() - t0) * 100) / 100,
  }
}

export function collectRevision(repoRoot: string): EvidenceReport["revision"] {
  const head = runSync(["git", "rev-parse", "--short=12", "HEAD"], { repoRoot })
  const node = runSync(["node", "--version"], { repoRoot })
  return {
    git_head: head.exitCode === 0 ? head.stdout.trim() : "unknown",
    bun_version: Bun.version,
    node_version: node.exitCode === 0 ? node.stdout.trim() : "unavailable",
  }
}

const BEARER_TOKEN_RE = /Bearer\s+[A-Za-z0-9._~+/-]{8,}/g
const GITHUB_TOKEN_RE = /ghp_[A-Za-z0-9_]{8,}/g

export function collectDaemonTokenSecret(hmHome: string, secrets: string[]): void {
  const tokenPath = path.join(hmHome, "token")
  if (!existsSync(tokenPath)) return
  try {
    const token = readFileSync(tokenPath, "utf8").trim()
    if (token.length >= 8 && !secrets.includes(token)) {
      secrets.push(token)
    }
  } catch {
    // intentional: unreadable token file cannot be added to redaction list
  }
}

export function redactReport(value: unknown, secrets: readonly string[]): unknown {
  if (typeof value === "string") {
    let out = value
    for (const s of secrets) {
      if (s && s.length >= 8) out = out.split(s).join("[REDACTED]")
    }
    out = out.replace(BEARER_TOKEN_RE, "Bearer [REDACTED]").replace(GITHUB_TOKEN_RE, "[REDACTED]")
    return out
  }
  if (Array.isArray(value)) return value.map((v) => redactReport(v, secrets))
  if (value && typeof value === "object") {
    const next: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      next[k] = redactReport(v, secrets)
    }
    return next
  }
  return value
}

export function assertCheck(
  checks: CheckResult[],
  proves: string,
  expected: string,
  actual: string,
  passed: boolean,
  elapsedMs: number,
  details?: Record<string, unknown>,
): void {
  checks.push({
    proves,
    status: passed ? "pass" : "fail",
    expected,
    actual,
    elapsed_ms: Math.round(elapsedMs * 100) / 100,
    ...(details ? { details } : {}),
  })
}

export function createTempGitRepo(
  repoRoot: string,
  repoDir: string,
  files: Readonly<Record<string, string>>,
  commitMsg: string,
): string {
  mkdirSync(repoDir, { recursive: true })
  for (const args of [
    ["init", "-b", "main"],
    ["config", "user.name", "Hivemind Verifier"],
    ["config", "user.email", "verify@hivemind.local"],
  ]) {
    const r = runSync(["git", ...args], { cwd: repoDir, repoRoot })
    if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`)
  }
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(repoDir, rel)
    mkdirSync(path.dirname(abs), { recursive: true })
    writeFileSync(abs, content, "utf8")
  }
  const addRes = runSync(["git", "add", "."], { cwd: repoDir, repoRoot })
  if (addRes.exitCode !== 0) throw new Error(`git add failed: ${addRes.stderr}`)
  const commitRes = runSync(["git", "commit", "-m", commitMsg], { cwd: repoDir, repoRoot })
  if (commitRes.exitCode !== 0) throw new Error(`git commit failed: ${commitRes.stderr}`)
  return runSync(["git", "rev-parse", "HEAD"], { cwd: repoDir, repoRoot }).stdout.trim()
}

export function seedSyntheticOpencodeDb(dbPath: string, repoAlpha: string): {
  rootSessionId: string
  childSessionId: string
  noiseSessionId: string
} {
  mkdirSync(path.dirname(dbPath), { recursive: true })
  const db = new Database(dbPath)
  const now = Date.now()
  const rootSessionId = "ses_verify_root"
  const childSessionId = "ses_verify_child"
  const noiseSessionId = "ses_verify_noise"
  try {
    db.exec(OPENCODE_V244_DDL)
    db.query("INSERT INTO project (id, worktree, sandboxes, time_created, time_updated) VALUES (?, ?, '[]', ?, ?)").run(
      "oc_proj_verify",
      repoAlpha,
      now - 60_000,
      now,
    )
    const insertSes = db.query(
      `INSERT INTO session_v2 (id, project_id, parent_id, slug, directory, title, version, agent, model,
        idle_outcome, cost, time_created, time_updated, time_idle, time_busy)
       VALUES (?, 'oc_proj_verify', ?, ?, ?, ?, '2.4.4', ?, ?, ?, 0.1, ?, ?, ?, ?)`,
    )
    insertSes.run(
      rootSessionId,
      null,
      "slug-verify-root",
      repoAlpha,
      "Verify Trajectory & Local Vectors",
      "build",
      JSON.stringify({ id: "gemini-4-neon", providerID: "google" }),
      "succeeded",
      now - 40_000,
      now - 2_000,
      now - 2_000,
      null,
    )
    insertSes.run(
      childSessionId,
      rootSessionId,
      "slug-verify-child",
      repoAlpha,
      "Audit Alpha Contract",
      "reviewer",
      JSON.stringify({ id: "gemini-4-neon", providerID: "google" }),
      "succeeded",
      now - 35_000,
      now - 10_000,
      now - 10_000,
      null,
    )
    insertSes.run(
      noiseSessionId,
      rootSessionId,
      "slug-verify-noise",
      repoAlpha,
      "You are a subagent checking internal state",
      "subagent",
      JSON.stringify({ id: "gemini-4-neon", providerID: "google" }),
      "succeeded",
      now - 30_000,
      now - 25_000,
      now - 25_000,
      null,
    )

    const insertMsg = db.query(
      "INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    const insertPart = db.query(
      "INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    insertMsg.run(
      "msg_root_u1",
      rootSessionId,
      "user",
      1,
      now - 38_000,
      now - 38_000,
      JSON.stringify({ metadata: { displayText: "Audit src/alpha.ts\nVerify trajectory and subagent I/O." } }),
    )
    insertMsg.run(
      "msg_root_a1",
      rootSessionId,
      "assistant",
      2,
      now - 37_000,
      now - 5_000,
      JSON.stringify({ finish: "stop" }),
    )
    insertPart.run(
      "msg_root_a1",
      rootSessionId,
      0,
      "tool",
      "call_edit_alpha",
      now - 36_000,
      now - 35_500,
      JSON.stringify({
        name: "edit",
        state: { status: "completed", input: { filePath: path.join(repoAlpha, "src/alpha.ts") } },
      }),
    )
    insertPart.run(
      "msg_root_a1",
      rootSessionId,
      1,
      "text",
      null,
      now - 6_000,
      now - 5_000,
      JSON.stringify({ type: "text", text: "Updated src/alpha.ts and reviewed trajectory contract." }),
    )
    insertMsg.run(
      "msg_child_u1",
      childSessionId,
      "user",
      1,
      now - 34_000,
      now - 34_000,
      JSON.stringify({ metadata: { displayText: "Review src/alpha.ts contract and verify invariants." } }),
    )
    insertMsg.run(
      "msg_child_a1",
      childSessionId,
      "assistant",
      2,
      now - 33_000,
      now - 10_000,
      JSON.stringify({ finish: "stop" }),
    )
    insertPart.run(
      "msg_child_a1",
      childSessionId,
      0,
      "text",
      null,
      now - 11_000,
      now - 10_000,
      JSON.stringify({ type: "text", text: "Verdict: PASS — src/alpha.ts invariants verified." }),
    )
  } finally {
    db.close()
  }
  return { rootSessionId, childSessionId, noiseSessionId }
}

export interface NoisyOpenCodeFixtureOptions {
  readonly repoCold: string
  readonly repoNestedSubdir: string
  readonly extractedNoiseRepo?: string
  readonly stewardNoiseCount?: number
  readonly uploadsNoiseCount?: number
  readonly extractedNoiseCount?: number
}

export interface NoisyOpenCodeFixtureResult {
  readonly noiseRowsInserted: number
  readonly nestedSessionId: string
}

export function seedNoisyOpenCodeProjectsFixture(
  dbPath: string,
  opts: NoisyOpenCodeFixtureOptions,
): NoisyOpenCodeFixtureResult {
  mkdirSync(path.dirname(dbPath), { recursive: true })
  const db = new Database(dbPath)
  const now = Date.now()
  const stewardCount = opts.stewardNoiseCount ?? 35
  const uploadsCount = opts.uploadsNoiseCount ?? 25
  const extractedCount = opts.extractedNoiseCount ?? 15
  const nestedSessionId = "ses_cold_nested"
  let noiseRowsInserted = 0
  try {
    db.exec(OPENCODE_V244_DDL)
    const insertProj = db.query(
      "INSERT OR REPLACE INTO project (id, worktree, sandboxes, time_created, time_updated) VALUES (?, ?, '[]', ?, ?)",
    )
    const insertSes = db.query(
      `INSERT OR REPLACE INTO session_v2 (id, project_id, parent_id, slug, directory, title, version, agent, model,
        idle_outcome, cost, time_created, time_updated, time_idle, time_busy)
       VALUES (?, ?, NULL, ?, ?, ?, '2.4.4', 'build', ?, 'succeeded', 0.01, ?, ?, ?, NULL)`,
    )
    const insertMsg = db.query(
      "INSERT OR REPLACE INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    const insertPart = db.query(
      "INSERT OR REPLACE INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    const modelJson = JSON.stringify({ id: "gemini-4-neon", providerID: "google" })

    // Seed 75+ noisy temp/uploads/extracted/worktree rows with NEWER timestamps ahead of the real repos
    for (let i = 0; i < stewardCount; i += 1) {
      const ts = now + 2_000 + i
      insertProj.run(`oc_noise_steward_${i}`, `/private/tmp/steward-run-${String(i).padStart(2, "0")}`, ts, ts)
      noiseRowsInserted += 1
    }
    for (let i = 0; i < uploadsCount; i += 1) {
      const ts = now + 2_100 + i
      insertProj.run(
        `oc_noise_uploads_${i}`,
        `/private/var/folders/zz/hm-verify/T/opencode/uploads/run-${String(i).padStart(2, "0")}`,
        ts,
        ts,
      )
      noiseRowsInserted += 1
    }
    for (let i = 0; i < extractedCount; i += 1) {
      const ts = now + 2_200 + i
      if (i % 2 === 0) {
        insertProj.run(
          `oc_noise_extracted_${i}`,
          `/Users/dev/work/.hivemind-extracted/snap-${String(i).padStart(2, "0")}`,
          ts,
          ts,
        )
      } else {
        insertSes.run(
          `ses_noise_wt_${i}`,
          "oc_noise_steward_0",
          `slug-noise-wt-${i}`,
          `/Users/dev/.local/share/opencode/worktree/verify/wt-${String(i).padStart(2, "0")}`,
          `Worktree noise ${i}`,
          modelJson,
          ts,
          ts,
          ts,
        )
      }
      noiseRowsInserted += 1
    }
    if (opts.extractedNoiseRepo) {
      const ts = now + 2_500
      insertProj.run("oc_noise_in_prefix_extracted", opts.extractedNoiseRepo, ts, ts)
      noiseRowsInserted += 1
    }

    // Real isolated Git repos have OLDER timestamps than all 75+ noise rows to prove pre-cap filtering
    insertProj.run("oc_proj_cold_root", opts.repoCold, now + 10, now + 10)
    insertProj.run("oc_proj_cold_nested", opts.repoNestedSubdir, now + 15, now + 15)
    insertSes.run(
      nestedSessionId,
      "oc_proj_cold_nested",
      "slug-cold-nested",
      opts.repoNestedSubdir,
      "Cold-start nested subdir session",
      modelJson,
      now + 16,
      now + 20,
      now + 20,
    )
    insertMsg.run(
      "msg_cold_nested_u1",
      nestedSessionId,
      "user",
      1,
      now + 17,
      now + 17,
      JSON.stringify({ metadata: { displayText: "Inspect nested module under src/sub." } }),
    )
    insertMsg.run(
      "msg_cold_nested_a1",
      nestedSessionId,
      "assistant",
      2,
      now + 18,
      now + 19,
      JSON.stringify({ finish: "stop" }),
    )
    insertPart.run(
      "msg_cold_nested_a1",
      nestedSessionId,
      0,
      "text",
      null,
      now + 19,
      now + 19,
      JSON.stringify({ type: "text", text: "Verified nested subdir walk-up." }),
    )
  } finally {
    db.close()
  }
  return { noiseRowsInserted, nestedSessionId }
}

export async function waitForCondition(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs: number,
  intervalMs = 50,
): Promise<{ readonly matched: boolean; readonly elapsedMs: number }> {
  const t0 = performance.now()
  const deadline = Date.now() + timeoutMs
  while (Date.now() <= deadline) {
    if (await predicate()) {
      return { matched: true, elapsedMs: Math.round((performance.now() - t0) * 100) / 100 }
    }
    await Bun.sleep(intervalMs)
  }
  const matched = Boolean(await predicate())
  return { matched, elapsedMs: Math.round((performance.now() - t0) * 100) / 100 }
}
