// Audited disposable fixture builders for `.agents/skills/verify-hivemind-substrate` (Drive B).
import { Database } from "bun:sqlite"
import { mkdirSync, writeFileSync } from "node:fs"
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
CREATE TABLE project (
  id text PRIMARY KEY, worktree text NOT NULL, vcs text, name text,
  icon_url text, icon_url_override text, icon_color text,
  time_created integer NOT NULL, time_updated integer NOT NULL,
  time_initialized integer, time_active integer DEFAULT 0 NOT NULL,
  sandboxes text NOT NULL, commands text, time_archived integer
);
CREATE TABLE workspace (
  id text PRIMARY KEY, provider text NOT NULL, binding text,
  created_at integer NOT NULL, last_used_at integer NOT NULL
);
CREATE TABLE worktree (
  project_id text NOT NULL, directory text NOT NULL, strategy text, time_created integer NOT NULL,
  CONSTRAINT worktree_pk PRIMARY KEY(project_id, directory),
  CONSTRAINT fk_worktree_project_id_project_id_fk FOREIGN KEY (project_id) REFERENCES project(id) ON DELETE CASCADE
);
CREATE TABLE session_v2 (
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
CREATE TABLE session_message (
  id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL, seq integer NOT NULL,
  time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL,
  CONSTRAINT fk_session_message_session_id_session_v2_id_fk FOREIGN KEY (session_id) REFERENCES session_v2(id) ON DELETE CASCADE
);
CREATE TABLE session_part (
  message_id text NOT NULL, session_id text NOT NULL, ordinal integer NOT NULL,
  type text NOT NULL, call_id text, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL,
  CONSTRAINT session_part_pk PRIMARY KEY(message_id, ordinal),
  CONSTRAINT fk_session_part_message_id_session_message_id_fk FOREIGN KEY (message_id) REFERENCES session_message(id) ON DELETE CASCADE,
  CONSTRAINT fk_session_part_session_id_session_v2_id_fk FOREIGN KEY (session_id) REFERENCES session_v2(id) ON DELETE CASCADE
);
CREATE TABLE blob (
  hash text PRIMARY KEY, mime text NOT NULL, bytes integer NOT NULL,
  width integer, height integer, data blob NOT NULL, time_created integer NOT NULL
);
CREATE TABLE kv (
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

export function redactReport(value: unknown, secrets: readonly string[]): unknown {
  if (typeof value === "string") {
    let out = value
    for (const s of secrets) {
      if (s && s.length >= 8) out = out.split(s).join("[REDACTED]")
    }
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
