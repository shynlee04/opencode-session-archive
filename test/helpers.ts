import { Database } from "bun:sqlite"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { encodeUtf16BeHex } from "../packages/acp-contract/index.ts"

// Verbatim host DDL from OpenCode v2.4.4 (`opencode.db` `sqlite_master`).
// Includes 37-column `session_v2`, `session_part`, `session_message`, `project`, `kv`,
// `worktree`, `workspace`, and `blob`.
export const DDL = `
CREATE TABLE project (
  id text PRIMARY KEY,
  worktree text NOT NULL,
  vcs text,
  name text,
  icon_url text,
  icon_url_override text,
  icon_color text,
  time_created integer NOT NULL,
  time_updated integer NOT NULL,
  time_initialized integer,
  time_active integer DEFAULT 0 NOT NULL,
  sandboxes text NOT NULL,
  commands text,
  time_archived integer
);
CREATE TABLE workspace (
  id text PRIMARY KEY,
  provider text NOT NULL,
  binding text,
  created_at integer NOT NULL,
  last_used_at integer NOT NULL
);
CREATE TABLE worktree (
  project_id text NOT NULL,
  directory text NOT NULL,
  strategy text,
  time_created integer NOT NULL,
  CONSTRAINT worktree_pk PRIMARY KEY(project_id, directory),
  CONSTRAINT fk_worktree_project_id_project_id_fk FOREIGN KEY (project_id) REFERENCES project(id) ON DELETE CASCADE
);
CREATE TABLE session_v2 (
  id text PRIMARY KEY,
  project_id text NOT NULL,
  workspace_id text,
  parent_id text,
  fork_session_id text,
  fork_boundary text,
  slug text NOT NULL,
  directory text NOT NULL,
  path text,
  title text,
  version text NOT NULL,
  share_url text,
  summary_additions integer,
  summary_deletions integer,
  summary_files integer,
  summary_diffs text,
  metadata text,
  cost real DEFAULT 0 NOT NULL,
  tokens_input integer DEFAULT 0 NOT NULL,
  tokens_output integer DEFAULT 0 NOT NULL,
  tokens_reasoning integer DEFAULT 0 NOT NULL,
  tokens_cache_read integer DEFAULT 0 NOT NULL,
  tokens_cache_write integer DEFAULT 0 NOT NULL,
  revert text,
  permission text,
  agent text,
  model text,
  time_created integer NOT NULL,
  time_updated integer NOT NULL,
  time_idle integer,
  time_viewed integer,
  idle_outcome text,
  time_compacting integer,
  time_archived integer,
  time_suspended integer,
  resume_attempts integer DEFAULT 0 NOT NULL,
  time_busy integer,
  CONSTRAINT fk_session_v2_project_id_project_id_fk FOREIGN KEY (project_id) REFERENCES project(id) ON DELETE CASCADE
);
CREATE INDEX session_v2_project_idx ON session_v2 (project_id);
CREATE INDEX session_v2_workspace_idx ON session_v2 (workspace_id);
CREATE INDEX session_v2_parent_idx ON session_v2 (parent_id);
CREATE INDEX session_v2_time_suspended_idx ON session_v2 (time_suspended) WHERE session_v2.time_suspended is not null;
CREATE TABLE session_message (
  id text PRIMARY KEY,
  session_id text NOT NULL,
  type text NOT NULL,
  seq integer NOT NULL,
  time_created integer NOT NULL,
  time_updated integer NOT NULL,
  data text NOT NULL,
  CONSTRAINT fk_session_message_session_id_session_v2_id_fk FOREIGN KEY (session_id) REFERENCES session_v2(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX session_message_session_seq_idx ON session_message (session_id, seq);
CREATE INDEX session_message_session_type_seq_idx ON session_message (session_id, type, seq);
CREATE INDEX session_message_session_time_created_id_idx ON session_message (session_id, time_created, id);
CREATE INDEX session_message_time_created_idx ON session_message (time_created);
CREATE TABLE session_part (
  message_id text NOT NULL,
  session_id text NOT NULL,
  ordinal integer NOT NULL,
  type text NOT NULL,
  call_id text,
  time_created integer NOT NULL,
  time_updated integer NOT NULL,
  data text NOT NULL,
  CONSTRAINT session_part_pk PRIMARY KEY(message_id, ordinal),
  CONSTRAINT fk_session_part_message_id_session_message_id_fk FOREIGN KEY (message_id) REFERENCES session_message(id) ON DELETE CASCADE,
  CONSTRAINT fk_session_part_session_id_session_v2_id_fk FOREIGN KEY (session_id) REFERENCES session_v2(id) ON DELETE CASCADE
);
CREATE INDEX session_part_session_message_idx ON session_part (session_id, message_id, ordinal);
CREATE TABLE blob (
  hash text PRIMARY KEY,
  mime text NOT NULL,
  bytes integer NOT NULL,
  width integer,
  height integer,
  data blob NOT NULL,
  time_created integer NOT NULL
);
CREATE TABLE kv (
  key text PRIMARY KEY,
  value text NOT NULL,
  time_created integer NOT NULL,
  time_updated integer NOT NULL
);
`

export const PROJECT_ID = "proj_test"

export const makeTmpDir = (): string => mkdtempSync(path.join(tmpdir(), "session-archive-test-"))

/** Creates a real SQLite file with the verbatim OpenCode v2.4.4 host schema; returns its path. */
export const makeDbFile = (dir: string): { db: Database; dbPath: string } => {
  const dbPath = path.join(dir, "opencode.db")
  const db = new Database(dbPath)
  db.exec(DDL)
  return { db, dbPath }
}

export const addProject = (db: Database, id = PROJECT_ID, worktree = "/repo") => {
  db.query("INSERT INTO project (id, worktree, sandboxes, time_created, time_updated) VALUES (?, ?, '[]', 0, 0)").run(
    id,
    worktree,
  )
}

export interface SessionSeed {
  readonly id: string
  readonly project_id?: string
  readonly parent_id?: string | null
  readonly fork_session_id?: string | null
  readonly fork_boundary?: string | null
  readonly directory?: string
  readonly title?: string | null
  readonly version?: string
  readonly agent?: string | null
  readonly model?: unknown
  readonly idle_outcome?: string | null
  readonly cost?: number
  readonly time_created?: number
  readonly time_updated?: number
  readonly time_busy?: number | null
  readonly resume_attempts?: number
}

export const addSession = (db: Database, seed: SessionSeed) => {
  db.query(
    `INSERT INTO session_v2 (id, project_id, parent_id, fork_session_id, fork_boundary, slug, directory, title,
      version, agent, model, idle_outcome, cost, tokens_input, tokens_output, tokens_reasoning,
      tokens_cache_read, tokens_cache_write, summary_additions, summary_deletions, summary_files,
      time_created, time_updated, resume_attempts, time_busy)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 10, 20, 5, 3, 2, 4, 6, 2, ?, ?, ?, ?)`,
  ).run(
    seed.id,
    seed.project_id ?? PROJECT_ID,
    seed.parent_id ?? null,
    seed.fork_session_id ?? null,
    seed.fork_boundary ?? null,
    `slug-${seed.id}`,
    seed.directory ?? "/repo",
    seed.title ?? null,
    seed.version ?? "2.4.4",
    seed.agent ?? "build",
    seed.model === undefined
      ? JSON.stringify({ id: "gpt-6.1-sol", providerID: "openai", variant: "max" })
      : seed.model === null
        ? null
        : JSON.stringify(seed.model),
    seed.idle_outcome ?? "succeeded",
    seed.cost ?? 0.5,
    seed.time_created ?? 1000,
    seed.time_updated ?? 2000,
    seed.resume_attempts ?? 0,
    seed.time_busy ?? null,
  )
}

export interface MessageSeed {
  readonly id: string
  readonly session_id: string
  readonly type: string
  readonly seq: number
  readonly data: unknown
  readonly time_created?: number
  readonly time_updated?: number
}

export const addMessage = (db: Database, seed: MessageSeed) => {
  db.query(
    "INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(
    seed.id,
    seed.session_id,
    seed.type,
    seed.seq,
    seed.time_created ?? 1000 + seed.seq,
    seed.time_updated ?? 1000 + seed.seq,
    JSON.stringify(seed.data),
  )
}

export interface SessionPartSeed {
  readonly message_id: string
  readonly session_id: string
  readonly ordinal: number
  readonly type: string
  readonly call_id?: string | null
  readonly time_created?: number
  readonly time_updated?: number
  readonly data: unknown
}

export const addSessionPart = (db: Database, seed: SessionPartSeed) => {
  db.query(
    "INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    seed.message_id,
    seed.session_id,
    seed.ordinal,
    seed.type,
    seed.call_id ?? null,
    seed.time_created ?? 1000 + seed.ordinal,
    seed.time_updated ?? 1000 + seed.ordinal,
    typeof seed.data === "string" ? seed.data : JSON.stringify(seed.data),
  )
}

export { encodeUtf16BeHex }

export const addKv = (
  db: Database,
  seed: { key: string; value: unknown; time_created?: number; time_updated?: number },
) => {
  db.query("INSERT OR REPLACE INTO kv (key, value, time_created, time_updated) VALUES (?, ?, ?, ?)").run(
    seed.key,
    typeof seed.value === "string" ? seed.value : JSON.stringify(seed.value),
    seed.time_created ?? 1000,
    seed.time_updated ?? 2000,
  )
}

export const addStewardKv = (
  db: Database,
  seed: {
    readonly pluginId?: string
    readonly logicalKey: string
    readonly value: unknown
    readonly time_created?: number
    readonly time_updated?: number
  },
): string => {
  const pluginId = seed.pluginId ?? "hivemind-steward-oc-devin"
  const key = `plugin:${encodeUtf16BeHex(pluginId)}:${seed.logicalKey}`
  addKv(db, {
    key,
    value: seed.value,
    time_created: seed.time_created,
    time_updated: seed.time_updated,
  })
  return key
}
