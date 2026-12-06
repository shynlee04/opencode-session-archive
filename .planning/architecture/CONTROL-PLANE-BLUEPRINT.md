---
id: CONTROL-PLANE-BLUEPRINT
kind: architecture
uri: hm://coding-projects/hivemind-substrate/architecture/CONTROL-PLANE-BLUEPRINT
title: "Epic E3 Control Plane Blueprint — 7-Module Acyclic Topology, 16-Table SQLite DDL, Daemon/IPC/CLI Contracts, 3-Wave Cutover & Structural Gates"
status: ready_for_ticketing
date: 2026-12-06
epic: E3
spec_ref: .planning/SPEC.md
ui_spec_ref: .planning/UI-SPEC.md
adrs:
  - ADR-004
  - ADR-005
  - ADR-007
  - ADR-008
research_ref: .planning/research/RF-SUB-10-e3-architecture-remediation-and-patterns.md
---

# Control Plane Blueprint (`Epic E3` As-Built)

> **Proposed Epic `E4` Redesign Notice (`2026-12-06`):** This document remains the **as-built Epic `E3` technical blueprint** (`16` tables + `hivemind_fts`) currently enforced by live `test/boundaries.test.ts` and `src/store/lib/ddl.ts`. Following live UAT forensics ([`RF-SUB-11`](../research/RF-SUB-11-live-session-forensics-and-e3-premise-failure.md)), the proposed Epic `E4` architecture lives in [`INDEX.md`](./INDEX.md), [`PRODUCT-REDESIGN-E4.md`](./PRODUCT-REDESIGN-E4.md), [`DOMAIN-MODEL-E4.md`](./DOMAIN-MODEL-E4.md), [`CODEBASE-DESIGN-E4.md`](./CODEBASE-DESIGN-E4.md), and proposed [`ADR-009..013`](./INDEX.md).

Sole active E3 as-built blueprint translating [`SPEC-E3-01`](../SPEC.md), [`.planning/UI-SPEC.md`](../UI-SPEC.md), accepted [`ADR-007`](./ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md) and [`ADR-008`](./ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md), preserved [`ADR-004`](./ADR-004-hybrid-daemon-and-steward-coplugin-boundary.md) (`DEC-02`) and [`ADR-005`](./ADR-005-acp-registry-hybrid-and-tiered-harness-rollout.md), and [`RF-SUB-10`](../research/RF-SUB-10-e3-architecture-remediation-and-patterns.md) into executable module boundaries, SQLite DDL, protocol contracts, a 3-wave cutover plan, `.dependency-cruiser.cjs` enforcement, and `test/boundaries.test.ts` gates.

## Phase schedule and ticket prefixes

| Phase | Slug | Prefix | Wave / Slices | Status |
|---|---|---|---|---|
| `E3.0` | `wave-0-kv-cache-valve-protection` | — | Wave 0 (`archive/e2-baseline` at `e00d212`) | `done` (`9995c7d`) |
| `E3.1` | `repo-git-first-core-and-zero-yaml-intel` | `E31` | Wave 1 (`VS-1`) | Ready for `/to-tickets` |
| `E3.2` | `cross-harness-observers-mcp-and-receipts` | `E32` | Wave 2 (`VS-2`, `VS-3`) | Ready for `/to-tickets` |
| `E3.3` | `desktop-control-center-autosplit-and-cutover` | `E33` | Wave 3 (`VS-4`) | Ready for `/to-tickets` |

---

## 1. Seven-module acyclic deep-module topology & multi-entrypoint seams

All production code conforms to `PACKAGES_ROOT = "src"` with **depth-2 public entrypoints** (`src/<pkg>/<entry>.ts(x)`) and **private internals inside `src/<pkg>/lib/`**. External callers and tests (`test/*.test.ts` and `src/<pkg>/tests/*`) import only depth-2 entrypoints. Every active file targets `300–700` LOC (`< 1,000` LOC hard ceiling; `< 400` LOC inside `src/git-intel/lib/`).

```mermaid
flowchart TD
    ACP["packages/acp-contract/ (flat zero-dep leaf, ./acp-contract)"]
    CORE_PUB["src/core/index.ts (100% browser-safe, 0 node:/bun:)"]
    CORE_CRY["src/core/crypto.ts (node:crypto isolated)"]
    STORE["src/store/{index.ts, readonly.ts}"]
    GIT["src/git-intel/index.ts"]
    OBS["src/observers/index.ts"]
    DAEMON["src/daemon/{index.ts, client.ts}"]
    CLI["src/cli/index.ts"]
    OC["src/surfaces/opencode.ts -> dist/session-archive.ts"]
    GUI["src/surfaces/gui.tsx -> dist/gui-experimental.cjs"]

    STORE --> CORE_PUB
    STORE --> CORE_CRY
    GIT --> CORE_PUB
    GIT --> CORE_CRY
    GIT --> STORE
    OBS --> ACP
    OBS --> CORE_PUB
    OBS --> CORE_CRY
    OBS --> STORE
    DAEMON --> CORE_PUB
    DAEMON --> CORE_CRY
    DAEMON --> STORE
    DAEMON --> GIT
    DAEMON --> OBS
    CLI --> CORE_PUB
    CLI --> CORE_CRY
    CLI --> STORE
    CLI --> GIT
    CLI --> OBS
    CLI --> DAEMON
    OC --> CORE_PUB
    OC --> DAEMON
    GUI --> CORE_PUB
```

*(Note: `src/surfaces/opencode.ts` imports **only** `src/core/index.ts` and `src/daemon/client.ts` — never `src/daemon/index.ts`, `src/store/`, or `bun:sqlite`. `src/surfaces/gui.tsx` imports `src/core/index.ts` for pure browser-safe logic and calls `node:*` strictly via lazy `require("node:*")` inside `main(ctx)`.)*

### Module seam contract table

| Module | Depth-2 Public Entrypoint(s) | Private Internals (`lib/`) | Allowed Dependencies | Forbidden Dependencies |
|---|---|---|---|---|
| **`packages/acp-contract/`** | `packages/acp-contract/index.ts` (`./acp-contract`, `5` files / `1,011` LOC) | Flat leaf package (`events.ts`, `registry-types.ts`, `spellings.ts`, `steward-kv.ts`) | None (`0` external or repo deps) | Any `src/**`, `node:*`, `bun:*`, or npm package |
| **`src/core/`** | `src/core/index.ts` (browser-safe pure JS/TS: domain types, all 8 ID generators, `ValidationError`, `StalenessVerdict`, total 4-signal `Auto-Split`, Secret/PII scrubber, `sanitizeHumanText`, `< 1,200`-tok `HandoffPacket` + `< 600`-tok interactive split packet, `LearnedPattern` normalizer, closeout receipt verifier)<br>`src/core/crypto.ts` (`sha256Hex` via `node:crypto`) | `src/core/lib/{ids,staleness,autosplit,scrubber,handoff,patterns,closeout,sanitize}.ts` | `index.ts`: zero runtime deps.<br>`crypto.ts`: `node:crypto` only. | `src/core/index.ts` and `src/core/lib/**` forbid `node:*`, `bun:*`, `@opencode/*`, and all sibling `src/*` modules. |
| **`src/store/`** | `src/store/index.ts` (single-writer WAL DDL for 16 relational tables + `hivemind_fts`, `BEGIN IMMEDIATE`, `PRAGMA wal_checkpoint(TRUNCATE)`, atomic temp-file-and-rename markdown views under `~/.hivemind/`)<br>`src/store/readonly.ts` (`{ readonly: true }` queries & FTS5 search) | `src/store/lib/{ddl,wal,views,queries,fts,rebuild}.ts` | `src/core/{index,crypto}.ts`, `bun:sqlite`, `node:*` | `src/{git-intel,observers,daemon,cli,surfaces}/`, `@opencode/*` |
| **`src/git-intel/`** | `src/git-intel/index.ts` | Focused `< 400`-LOC files: `src/git-intel/lib/{git-watch,commit-batch,delta-attr,cochange,project-scan,receipt-digest,portable}.ts` | `src/core/{index,crypto}.ts`, `src/store/{index,readonly}.ts`, `node:*` | `src/{observers,daemon,cli,surfaces}/`, `@opencode/*`, `git write-tree` temp-index calls |
| **`src/observers/`** | `src/observers/index.ts` | `src/observers/lib/{readonly-sqlite,adapter-shared,opencode-db,antigravity-db,antigravity-checkpoint,t3code-db,tier2-hooks,acp-registry,dialect-router}.ts` | `packages/acp-contract`, `src/core/{index,crypto}.ts`, `src/store/{index,readonly}.ts`, `bun:sqlite` (`{ readonly: true }` AST-locked), `node:*` | `src/{git-intel,daemon,cli,surfaces}/`, `@opencode/*`, writable SQLite opens, forbidden private stores, Steward on-disk OAuth/credential files |
| **`src/daemon/`** | `src/daemon/index.ts` (multi-project single-instance daemon, `daemon.lock`/`daemon.json`/`token`, HTTP/MCP/API/hooks/SSE server, `.git/` watch + observer poller)<br>`src/daemon/client.ts` (zero-`bun:sqlite` loopback HTTP/SSE/health/spawn client) | `src/daemon/lib/{lock,auth,http-router,mcp-server,sse,poller,lifecycle}.ts` | `index.ts`: `src/{core,store,git-intel,observers}/`, `node:*`.<br>`client.ts`: `src/core/index.ts`, `node:*` only (zero `bun:sqlite`). | `src/{cli,surfaces}/`, `@opencode/*` |
| **`src/cli/`** | `src/cli/index.ts` (`"hivemind"` CLI bin; use explicit `.ts` imports during Waves 1–2 to avoid `src/cli.ts` resolution shadow) | `src/cli/lib/{parse,commands-init,commands-query,commands-record,commands-daemon,mcp-stdio,setup,render}.ts` | `src/{core,store,git-intel,observers,daemon}/`, `node:*` | `src/surfaces/`, `@opencode/*` |
| **`src/surfaces/`** | `src/surfaces/opencode.ts` (bundled -> `dist/session-archive.ts`; imports **only** `src/core/index.ts` + `src/daemon/client.ts` + `import type` from `@opencode/*`)<br>`src/surfaces/gui.tsx` (bundled -> `dist/gui-experimental.cjs`; `Plugin.define({ main(ctx), setup(ctx) })`, `Ipc.define({ id: "hivemind-substrate.daemon" })`) | `src/surfaces/lib/opencode/{hooks,orientation}.ts`<br>`src/surfaces/lib/gui/{ipc-contract,main-bridge,hub-tab,graph-tab,setup-tab,dialog,composer-pill,styles.css,css.d.ts}` | `opencode.ts`: `src/core/index.ts`, `src/daemon/client.ts`, `import type` `@opencode/*`.<br>`gui.tsx`: `src/core/index.ts`, `pluginSharedModules` + `pluginWindowModules`, lazy `require("node:*")` strictly inside `main(ctx)`. | **Mutually forbidden:** `src/surfaces/opencode.ts` + `lib/opencode/**` MUST NOT import `gui.tsx` or `lib/gui/**`, and vice versa. Both forbid `bun:sqlite`, `src/{store,git-intel,observers,cli}/`, `src/daemon/index.ts`, and `@opentui/*`. |

---

## 2. Exact 16-table + `hivemind_fts` SQLite DDL (`~/.hivemind/control-plane.sqlite`) & WAL custody

`~/.hivemind/control-plane.sqlite` holds **16 canonical relational tables + 1 FTS5 virtual table (`hivemind_fts`) = 17 logical objects**, matching [`SPEC-E3-01`](../SPEC.md) §6.1 column-for-column. Target footprint is `< 15 MB` across 10 active repositories (`6.53 MB` measured on `opencode@v2` in Spike `S4`).

### Pragmas, transaction & file custody rules

- **Single-writer WAL initialization (`src/store/index.ts`):**
  ```sql
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  ```
- **Write serialization:** Every write transaction opens with **`BEGIN IMMEDIATE`** (never deferred `BEGIN`). Graceful shutdown (`SIGTERM`/`SIGINT`) drains in-flight writes, executes `PRAGMA wal_checkpoint(TRUNCATE);`, closes SQLite, and removes `~/.hivemind/daemon.json` and `~/.hivemind/daemon.lock`.
- **Read queries (`src/store/readonly.ts`):** Always open `new Database(dbPath, { readonly: true })` with zero sync-on-read.
- **Disposable rebuild recovery (`REQ-E3-01`):** `hivemind rebuild` reconstructs `control-plane.sqlite` deterministically from `.git`, repo docs, opt-in `--portable` `.hivemind/{decisions,patterns}.jsonl`, and read-only harness stores.
- **Progressive-disclosure markdown views:** Mirrored under `~/.hivemind/projects/<project_slug>-<sha8>/{00-INDEX.md, work-units/wu_<slug>.md, epochs/ep_<run8>_<seq3>.md, patterns/pat_<category>_<slug>.md}` using atomic temp-file-and-rename writes (`writeFileSync(tmp)` -> `renameSync(tmp, dst)`).
- **Programmatic ID prefixes (all 8 canonical prefixes, minted exclusively in `src/core/index.ts`):**
  - `prj_<slug>_<sha8>` -> `project.project_id`
  - `wu_<slug>_<sha8>` -> `work_unit.work_unit_id`
  - `run_<harness>_<hash12>` -> `execution_run.run_id`
  - `ep_<run8>_<seq3>` -> `compaction_epoch.epoch_id`
  - `rcpt_<hash12>` -> `verification_receipt.receipt_id`
  - `pat_<category>_<hash10>` -> `learned_pattern.pattern_id`
  - `dec_<hash12>` -> `retrospective_note.retro_id` (`kind = 'decision'`, 1:1 with `--portable` `.hivemind/decisions.jsonl`)
  - `retro_<hash12>` -> `retrospective_note.retro_id` (`kind = 'retrospective'`)
  *(Internal deterministic keys use `wt_*`, `cb_*`, `mod_*`, `doc_*`.)*

### Authoritative DDL (topologically ordered for `PRAGMA foreign_keys = ON`)

```sql
-- =============================================================================
-- Layer 0: Repository & Change Truth (5 relational tables)
--   project, worktree, commit_batch, git_file_event, working_tree_delta
-- Layer 1: Project-Wide Intelligence (3 relational tables)
--   module_node, repo_doc, cochange_edge
-- Layer 2: Cross-Harness Trajectory Lenses (5 relational tables + hivemind_fts)
--   work_unit, execution_run, foreign_run_link, compaction_epoch, graph_edge
-- Layer 3: Verification Receipts & Self-Learning (3 relational tables)
--   verification_receipt, learned_pattern, retrospective_note
-- Total: 16 canonical relational tables + 1 FTS5 virtual table = 17 objects
-- =============================================================================

-- 1. project (Layer 0)
CREATE TABLE IF NOT EXISTS project (
  project_id TEXT PRIMARY KEY,
  canonical_root TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  git_remote_fp TEXT,
  default_branch TEXT NOT NULL DEFAULT 'main',
  init_stage TEXT NOT NULL DEFAULT 'A_deterministic'
    CHECK (init_stage IN ('A_deterministic', 'B_enriched')),
  last_head_sha TEXT,
  updated_at INTEGER NOT NULL
);

-- 2. worktree (Layer 0)
CREATE TABLE IF NOT EXISTS worktree (
  worktree_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  path TEXT NOT NULL UNIQUE,
  branch TEXT,
  head_sha TEXT,
  upstream_ref TEXT,
  ahead_count INTEGER NOT NULL DEFAULT 0,
  behind_count INTEGER NOT NULL DEFAULT 0,
  material_dirty_count INTEGER NOT NULL DEFAULT 0,
  noise_dirty_count INTEGER NOT NULL DEFAULT 0,
  tree_digest TEXT,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_worktree_project
  ON worktree(project_id);

-- 3. module_node (Layer 1)
CREATE TABLE IF NOT EXISTS module_node (
  module_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  root_path TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL
    CHECK (kind IN ('workspace', 'app', 'service', 'package', 'domain', 'shared', 'infra')),
  language_primary TEXT NOT NULL DEFAULT 'unknown',
  manifest_path TEXT,
  entrypoints_json TEXT NOT NULL DEFAULT '[]',
  test_commands_json TEXT NOT NULL DEFAULT '[]',
  owner_hint TEXT,
  loc_approx INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'deterministic'
    CHECK (source IN ('deterministic', 'agent_enriched')),
  updated_commit_sha TEXT,
  UNIQUE (project_id, root_path)
);
CREATE INDEX IF NOT EXISTS idx_module_node_project
  ON module_node(project_id);

-- 4. work_unit (Layer 2)
CREATE TABLE IF NOT EXISTS work_unit (
  work_unit_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL
    CHECK (kind IN ('epic', 'milestone', 'pr', 'ticket', 'branch_goal', 'adhoc')),
  external_ref TEXT,
  status TEXT NOT NULL DEFAULT 'discovered'
    CHECK (status IN ('discovered', 'active', 'blocked', 'engineering_verified', 'uat_pending', 'done', 'superseded')),
  branch TEXT,
  base_commit_sha TEXT,
  latest_commit_sha TEXT,
  target_modules_json TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL,
  UNIQUE (project_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_work_unit_project_status
  ON work_unit(project_id, status, updated_at DESC);

-- 5. execution_run (Layer 2)
CREATE TABLE IF NOT EXISTS execution_run (
  run_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  work_unit_id TEXT REFERENCES work_unit(work_unit_id) ON DELETE SET NULL,
  root_run_id TEXT NOT NULL,
  parent_run_id TEXT REFERENCES execution_run(run_id) ON DELETE SET NULL,
  supersedes_run_id TEXT REFERENCES execution_run(run_id) ON DELETE SET NULL,
  depth INTEGER NOT NULL DEFAULT 0,
  harness TEXT NOT NULL,
  driver TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'interactive'
    CHECK (mode IN ('interactive', 'teamwork', 'boost', 'swarm', 'subagent', 'headless')),
  role TEXT NOT NULL DEFAULT 'lead',
  model_ref TEXT,
  worktree_id TEXT REFERENCES worktree(worktree_id) ON DELETE SET NULL,
  title TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL
    CHECK (status IN ('running', 'waiting_human', 'compacting', 'idle', 'completed', 'failed', 'cancelled', 'stale_snapshot')),
  native_uri TEXT NOT NULL,
  start_head_sha TEXT,
  last_head_sha TEXT,
  step_count INTEGER NOT NULL DEFAULT 0,
  tok_in INTEGER NOT NULL DEFAULT 0,
  tok_cache_read INTEGER NOT NULL DEFAULT 0,
  tok_out INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER NOT NULL,
  last_active_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_execution_run_project_active
  ON execution_run(project_id, last_active_at DESC);
CREATE INDEX IF NOT EXISTS idx_execution_run_root
  ON execution_run(root_run_id, depth);
CREATE INDEX IF NOT EXISTS idx_execution_run_native
  ON execution_run(harness, native_uri);
CREATE INDEX IF NOT EXISTS idx_execution_run_supersedes
  ON execution_run(supersedes_run_id) WHERE supersedes_run_id IS NOT NULL;

-- 6. foreign_run_link (Layer 2)
CREATE TABLE IF NOT EXISTS foreign_run_link (
  host_run_id TEXT NOT NULL REFERENCES execution_run(run_id) ON DELETE CASCADE,
  foreign_run_id TEXT NOT NULL REFERENCES execution_run(run_id) ON DELETE CASCADE,
  harness TEXT NOT NULL,
  link_kind TEXT NOT NULL DEFAULT 'steward_binding',
  observed_at INTEGER NOT NULL,
  PRIMARY KEY (host_run_id, foreign_run_id)
);
CREATE INDEX IF NOT EXISTS idx_foreign_run_link_foreign
  ON foreign_run_link(foreign_run_id);

-- 7. commit_batch (Layer 0)
CREATE TABLE IF NOT EXISTS commit_batch (
  batch_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  work_unit_id TEXT REFERENCES work_unit(work_unit_id) ON DELETE SET NULL,
  commit_sha TEXT NOT NULL,
  parent_shas_json TEXT NOT NULL DEFAULT '[]',
  tree_sha TEXT NOT NULL,
  patch_id TEXT,
  seq_order INTEGER NOT NULL,
  sector TEXT NOT NULL
    CHECK (sector IN ('code', 'test', 'docs', 'config', 'infra', 'generated')),
  module_id TEXT REFERENCES module_node(module_id) ON DELETE SET NULL,
  author_name TEXT NOT NULL DEFAULT '',
  author_email TEXT NOT NULL DEFAULT '',
  pr_number INTEGER,
  trailers_json TEXT NOT NULL DEFAULT '{}',
  attributed_harness TEXT NOT NULL DEFAULT 'external_git',
  attributed_run_id TEXT REFERENCES execution_run(run_id) ON DELETE SET NULL,
  file_count INTEGER NOT NULL DEFAULT 0,
  additions INTEGER NOT NULL DEFAULT 0,
  deletions INTEGER NOT NULL DEFAULT 0,
  paths_json TEXT NOT NULL DEFAULT '[]',
  summary TEXT NOT NULL DEFAULT '',
  is_reachable INTEGER NOT NULL DEFAULT 1 CHECK (is_reachable IN (0, 1)),
  superseded_by_sha TEXT,
  committed_at INTEGER NOT NULL,
  UNIQUE (project_id, commit_sha)
);
CREATE INDEX IF NOT EXISTS idx_commit_batch_project_order
  ON commit_batch(project_id, seq_order DESC);
CREATE INDEX IF NOT EXISTS idx_commit_batch_patch_id
  ON commit_batch(project_id, patch_id) WHERE patch_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_commit_batch_work_unit
  ON commit_batch(work_unit_id) WHERE work_unit_id IS NOT NULL;

-- 8. git_file_event (Layer 0)
CREATE TABLE IF NOT EXISTS git_file_event (
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  rel_path TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  op TEXT NOT NULL CHECK (op IN ('A', 'M', 'D', 'R')),
  old_path TEXT,
  sector TEXT NOT NULL
    CHECK (sector IN ('code', 'test', 'docs', 'config', 'infra', 'generated')),
  module_id TEXT REFERENCES module_node(module_id) ON DELETE SET NULL,
  additions INTEGER NOT NULL DEFAULT 0,
  deletions INTEGER NOT NULL DEFAULT 0,
  committed_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, rel_path, commit_sha)
);
CREATE INDEX IF NOT EXISTS idx_git_file_event_path_time
  ON git_file_event(project_id, rel_path, committed_at DESC);
CREATE INDEX IF NOT EXISTS idx_git_file_event_commit
  ON git_file_event(project_id, commit_sha);

-- 9. working_tree_delta (Layer 0)
CREATE TABLE IF NOT EXISTS working_tree_delta (
  worktree_id TEXT NOT NULL REFERENCES worktree(worktree_id) ON DELETE CASCADE,
  rel_path TEXT NOT NULL,
  base_head_sha TEXT,
  op TEXT NOT NULL,
  sector TEXT NOT NULL
    CHECK (sector IN ('code', 'test', 'docs', 'config', 'infra', 'generated')),
  module_id TEXT REFERENCES module_node(module_id) ON DELETE SET NULL,
  materiality TEXT NOT NULL
    CHECK (materiality IN ('material', 'context', 'noise', 'blocked')),
  attribution_kind TEXT NOT NULL DEFAULT 'unknown',
  attributing_run_id TEXT REFERENCES execution_run(run_id) ON DELETE SET NULL,
  content_sha256 TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (worktree_id, rel_path)
);
CREATE INDEX IF NOT EXISTS idx_working_tree_delta_materiality
  ON working_tree_delta(worktree_id, materiality);

-- 10. repo_doc (Layer 1)
CREATE TABLE IF NOT EXISTS repo_doc (
  doc_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  rel_path TEXT NOT NULL,
  inferred_kind TEXT NOT NULL
    CHECK (inferred_kind IN ('constitution', 'architecture', 'adr', 'spec', 'plan', 'ticket', 'runbook', 'ci', 'readme', 'notes', 'unknown')),
  title TEXT NOT NULL,
  headings_json TEXT NOT NULL DEFAULT '[]',
  summary_1line TEXT NOT NULL DEFAULT '',
  content_sha256 TEXT NOT NULL,
  last_commit_sha TEXT,
  linked_modules_json TEXT NOT NULL DEFAULT '[]',
  freshness_state TEXT NOT NULL DEFAULT 'current'
    CHECK (freshness_state IN ('current', 'code_drifted', 'stale')),
  updated_at INTEGER NOT NULL,
  UNIQUE (project_id, rel_path)
);
CREATE INDEX IF NOT EXISTS idx_repo_doc_project_freshness
  ON repo_doc(project_id, freshness_state);

-- 11. cochange_edge (Layer 1) — canonical ordering path_a < path_b
CREATE TABLE IF NOT EXISTS cochange_edge (
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  path_a TEXT NOT NULL,
  path_b TEXT NOT NULL,
  co_commits INTEGER NOT NULL,
  prob_a_given_b REAL NOT NULL,
  prob_b_given_a REAL NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, path_a, path_b),
  CHECK (path_a < path_b)
);
CREATE INDEX IF NOT EXISTS idx_cochange_edge_a
  ON cochange_edge(project_id, path_a, prob_b_given_a DESC);
CREATE INDEX IF NOT EXISTS idx_cochange_edge_b
  ON cochange_edge(project_id, path_b, prob_a_given_b DESC);

-- 12. compaction_epoch (Layer 2)
CREATE TABLE IF NOT EXISTS compaction_epoch (
  epoch_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES execution_run(run_id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('auto', 'manual', 'checkpoint', 'handoff')),
  git_head_sha TEXT NOT NULL,
  worktree_tree_sha TEXT NOT NULL,
  summary_md TEXT NOT NULL,
  touched_paths_json TEXT NOT NULL DEFAULT '[]',
  decisions_json TEXT NOT NULL DEFAULT '[]',
  open_blockers_json TEXT NOT NULL DEFAULT '[]',
  raw_source_ref TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (run_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_compaction_epoch_project
  ON compaction_epoch(project_id, created_at DESC);

-- 13. graph_edge (Layer 2)
-- Mirrors execution_run.supersedes_run_id via edge_kind = 'supersedes'
CREATE TABLE IF NOT EXISTS graph_edge (
  src_id TEXT NOT NULL,
  dst_id TEXT NOT NULL,
  edge_kind TEXT NOT NULL,
  weight REAL NOT NULL DEFAULT 1.0,
  confidence REAL NOT NULL DEFAULT 1.0,
  evidence_ref TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (src_id, dst_id, edge_kind)
);
CREATE INDEX IF NOT EXISTS idx_graph_edge_dst
  ON graph_edge(dst_id, edge_kind);

-- 14. verification_receipt (Layer 3)
CREATE TABLE IF NOT EXISTS verification_receipt (
  receipt_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  work_unit_id TEXT REFERENCES work_unit(work_unit_id) ON DELETE SET NULL,
  run_id TEXT REFERENCES execution_run(run_id) ON DELETE SET NULL,
  module_id TEXT REFERENCES module_node(module_id) ON DELETE SET NULL,
  command TEXT NOT NULL,
  exit_code INTEGER NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('pass', 'fail', 'timeout', 'cancelled')),
  git_head_sha TEXT NOT NULL,
  dirty_tree_digest TEXT NOT NULL,
  covered_paths_sha256_json TEXT NOT NULL DEFAULT '{}',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  error_sig_normalized TEXT,
  output_excerpt TEXT NOT NULL DEFAULT '',
  origin TEXT NOT NULL DEFAULT 'cli' CHECK (origin IN ('cli', 'hook', 'ci')),
  executed_at INTEGER NOT NULL,
  is_stale INTEGER NOT NULL DEFAULT 0 CHECK (is_stale IN (0, 1))
);
CREATE INDEX IF NOT EXISTS idx_verification_receipt_project_time
  ON verification_receipt(project_id, executed_at DESC);
CREATE INDEX IF NOT EXISTS idx_verification_receipt_cmd
  ON verification_receipt(project_id, command, is_stale, executed_at DESC);

-- 15. learned_pattern (Layer 3)
CREATE TABLE IF NOT EXISTS learned_pattern (
  pattern_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  module_id TEXT REFERENCES module_node(module_id) ON DELETE SET NULL,
  category TEXT NOT NULL
    CHECK (category IN ('pitfall', 'build', 'test', 'contract', 'tool_quirk')),
  trigger_glob TEXT NOT NULL DEFAULT '**/*',
  normalized_sig TEXT NOT NULL,
  symptom TEXT NOT NULL,
  root_cause TEXT NOT NULL,
  failing_receipt_id TEXT REFERENCES verification_receipt(receipt_id) ON DELETE SET NULL,
  repair_diff_summary TEXT NOT NULL DEFAULT '',
  repair_commit_sha TEXT,
  passing_receipt_id TEXT REFERENCES verification_receipt(receipt_id) ON DELETE SET NULL,
  fix_rule TEXT NOT NULL,
  occurrences INTEGER NOT NULL DEFAULT 1,
  last_seen_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_learned_pattern_project_sig
  ON learned_pattern(project_id, normalized_sig);

-- 16. retrospective_note (Layer 3)
-- kind = 'decision' uses dec_* IDs (projected 1:1 to/from --portable .hivemind/decisions.jsonl)
-- kind = 'retrospective' uses retro_* IDs
CREATE TABLE IF NOT EXISTS retrospective_note (
  retro_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'retrospective'
    CHECK (kind IN ('decision', 'retrospective')),
  scope TEXT NOT NULL CHECK (scope IN ('project', 'module', 'harness')),
  target_ref TEXT NOT NULL,
  category TEXT NOT NULL,
  summary TEXT NOT NULL,
  evidence_ref TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'promoted', 'superseded', 'obsolete')),
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_retrospective_note_project_kind
  ON retrospective_note(project_id, kind, status, updated_at DESC);

-- 17. hivemind_fts (Layer 2 FTS5 Virtual Table — maintained transactionally in BEGIN IMMEDIATE)
CREATE VIRTUAL TABLE IF NOT EXISTS hivemind_fts USING fts5(
  entity_id UNINDEXED,
  entity_kind UNINDEXED,
  project_id UNINDEXED,
  title,
  body,
  paths,
  tokenize = 'unicode61 tokenchars ''._/-:'''
);
```

### Opt-in `--portable` sync & Secret/PII scrubber contract (`REQ-E3-04`)

- Disabled by default (zero files written inside any Git repository).
- When opted in via `hivemind init --portable`, `src/git-intel/lib/portable.ts` maintains `<repo>/.hivemind/{map.md, decisions.jsonl, patterns.jsonl}` with `.gitattributes` `merge=union` and standard Git trailers (`Work-Unit:`, `Harness:`, `Verified-By:`).
- Every outbound record passes through the fail-closed pure scrubber in `src/core/index.ts` before disk writes, redacting credentials, private keys, JWTs, `.env` secret pairs, home prefixes, emails, and high-entropy unassigned strings while exempting valid 40-char Git SHAs, valid 64-char SHA-256 checksum fields (`content_sha256`, `dirty_tree_digest`, `covered_paths_sha256_json`), and the 8 canonical ID prefixes.

---

## 3. Loopback HTTP, `/mcp`, `/api/*`, `/hooks/*`, SSE, `hivemind` CLI & Electron `main(ctx)` `Ipc` contracts

### 3.1 Single-instance daemon security & lifecycle (`src/daemon/index.ts`)

| Mechanism | Contract |
|---|---|
| **Bind & lock custody** | Single instance via `~/.hivemind/daemon.lock` (`0600`). Binds strictly `127.0.0.1:<port>` (never `0.0.0.0` or non-loopback). Writes `{ pid, host, port, token_file, version, started_at }` atomically via temp-file-and-rename to `~/.hivemind/daemon.json` (`0600`). |
| **Crash recovery** | On startup (`daemon start`, `init`, `mcp-stdio`, Desktop `[Start Daemon]`), reclaim stale `daemon.lock`/`daemon.json` when `process.kill(pid, 0)` throws `ESRCH` or `< 100 ms` `GET /health` fails. |
| **Auth & DNS-rebinding defense** | Every route except `GET /health` requires `Authorization: Bearer <token>` matching `~/.hivemind/token` (`0600`, 32-byte hex) via `crypto.timingSafeEqual` (HTTP `401` otherwise). Reject query-parameter tokens (`?token=`). Validate `Host` strictly against `127.0.0.1[:<port>]` or `localhost[:<port>]` (HTTP `403` otherwise). Never emit `Access-Control-Allow-Origin: *`. |
| **Background ingestion** | Passive `.git/{HEAD, logs/HEAD, refs/**, worktrees/*/HEAD, index}` watch (`500 ms` debounce; zero `core.hooksPath` mutation) + read-only observer poller via `src/observers/lib/readonly-sqlite.ts` (`Adaptive Read-Only Opener` via `pathToFileURL`). |

### 3.2 HTTP endpoints (`127.0.0.1:<port>`)

| Method & Path | Auth | Behavior & Response |
|---|---|---|
| `GET /health` | None (strict `Host` `403`) | `{ ok: true, pid, version, projects, uptime_ms }` (`< 5 ms`; used by crash-recovery and Steward liveness guard). |
| `POST /mcp` | Bearer `401` | JSON-RPC 2.0 Streamable HTTP MCP serving `tools/list` (`hivemind_orient` carries `_meta: { "antigravity/alwaysLoad": true }`) and `tools/call` for the 4 universal tools (`hivemind_orient` `<= 600` tok, `hivemind_traverse` `<= 800` tok, `hivemind_impact` `<= 600` tok, `hivemind_record` `<= 300` tok ack). Loud `JSON-RPC -32602` on unknown tool/args or hallucinated paths/SHAs. |
| `GET /api/projects` | Bearer `401` | Multi-project hub summary across all registered repos (`head_sha`, active run counts, material vs noise delta counts, latest receipt status). |
| `GET /api/projects/:id/hub` | Bearer `401` | Project Switcher payload: deduplicated cross-harness `ExecutionRun` tree (`last_active_at DESC`, `ForeignRunLink` merged, `StalenessVerdict`), ordered `CommitBatch`es, `WorkingTreeDelta`, `VerificationReceipt`s, setup readiness & Hybrid ACP Registry entries. |
| `GET /api/projects/:id/graph` | Bearer `401` | Read-only SQLite table counts, FTS5 search (`?q=...`), and 1–2 hop node/edge inspection for `2:Graph & DB`. |
| `POST /api/projects/:id/init` | Bearer `401` | Triggers deterministic Stage A init (`< 5 s` on 500k LOC) and emits SSE refresh. |
| `POST /api/projects/:id/autosplit` | Bearer `401` | Evaluates the total deterministic 4-signal `Auto-Split` scorer (`< 5 ms`, `0` LLM) against active session state and draft text. |
| `POST /hooks/{claude,cursor,codex}` | Bearer `401` | Validates official Tier-2 hook payloads, updates `execution_run`/`working_tree_delta`/`verification_receipt`, returns `400` on malformed payload without crashing sibling observers. |
| `GET /events` | Bearer `401` (`fetch`-based SSE only) | Bounded Server-Sent Events stream (`cache-control: no-store, no-transform`, `x-accel-buffering: no`, `20 s` `: ping\n\n` heartbeat, bounded per-subscriber queue dropping oldest overflow cleanly with resync flag, per-event encode isolation). |

### 3.3 `hivemind` CLI binary contract (`src/cli/index.ts`)

Exposed via `package.json` `"bin": { "hivemind": "src/cli/index.ts", "hivemind-substrate": "bin/install.mjs" }` (retiring `"trace"` in Wave 3):

- **Project & ingestion:** `hivemind init --repo <path> [--portable] [--json]`, `hivemind rebuild [--repo <path>] [--json]`, `hivemind ingest-map --repo <path> --stdin` (Git-validated Stage B enrichment; rejects hallucinated paths/SHAs loudly).
- **Universal agent/operator queries:** `hivemind orient`, `hivemind traverse`, `hivemind impact`, `hivemind record` (1:1 parity with the 4 `/mcp` tools).
- **Receipts & bridges:** `hivemind run -- <cmd>` (Parallel Method 1 `O(dirty)` `--no-renames` receipt capture + auto-invalidation + bounded `LearnedPattern` synthesis), `hivemind mcp-stdio` (stdin/stdout JSON-RPC bridge to loopback daemon, auto-starting daemon if stopped, emitting `claude-agent-acp`-compatible entries omitting `"type"`), `hivemind daemon {start,stop,status}`, `hivemind hook <claude|cursor|codex>`, `hivemind setup` (wires native standalone harness MCP configs).

### 3.4 OpenCode server plugin & Desktop Electron `main(ctx)` `Ipc` contracts (`src/surfaces/`)

1. **Thin cache-safe OpenCode server plugin (`src/surfaces/opencode.ts` -> `dist/session-archive.ts`):**
   - Imports **only** `src/core/index.ts`, `src/daemon/client.ts`, and statement-level `import type` from `@opencode/*`.
   - Retains `STEWARD_OWNED_PROVIDERS`, `shouldYieldCompaction` (yield whenever `compaction` `event.result !== undefined`), and async `ctx.session.instructions.entry.put({ sessionID, key, value })` on task transitions (`Hop-0 <= 300` tok).
   - Zero `event.messages` mutations, zero `event.system[0]` mutations, zero `WorkingSetValve`, zero `bun:sqlite`.
2. **OpenCode Desktop Control Center (`src/surfaces/gui.tsx` -> `dist/gui-experimental.cjs`):**
   - Exports `Plugin.define({ main(ctx), setup(ctx) })` compiled as one CJS chunk via Babel filter `/[\\/]src[\\/]surfaces[\\/](?:gui\.tsx|lib[\\/]gui[\\/].*\.tsx)$/` with `"effect": "4.1.0"` externalized via `pluginSharedModules`.
   - Defines `DaemonIpc = Ipc.define({ id: "hivemind-substrate.daemon", state, methods, events })` in `src/surfaces/lib/gui/ipc-contract.ts`:
     - `state`: daemon status (`running | stopped | error`), registered project pulse (`repoCount`, `runningCount`, `attentionCount`).
     - `methods`: `getHub(projectId)`, `queryGraph(projectId, query)`, `runStageAInit(repoPath)`, `evaluateAutoSplit(input)`, `startDaemon()`, `getSetupReadiness(projectId)`.
     - `events`: `hubUpdated` (forwarded from daemon `GET /events` `fetch`-based Bearer SSE stream).
   - **`main(ctx)` (Electron main process):** Loads `node:fs`, `node:os`, `node:path`, and `node:child_process` strictly via lazy `require("node:*")` inside `main(ctx)` (never top-level imports), reads `~/.hivemind/{daemon.json,token}`, connects to `127.0.0.1:<port>` with Bearer auth, spawns `hivemind daemon start` on demand, and registers `ctx.provide(DaemonIpc, impl)`.
   - **`setup(ctx)` (Renderer window at `oc://renderer`, strictly synchronous):** Calls `ctx.main(DaemonIpc)` (zero `node:*`, zero `electron`, zero bearer token in renderer), mounts global `TitlebarItem` + collapsible `Slot["window.bottom"]` + Multi-Project Dialog (`ctx.dialogs.open`), 3-tab right `Panel(region: "side", width: 480)` (`1:Hub`, `2:Graph & DB`, `3:Setup & Harnesses` linking Steward auth via `ctx.layout.settings("steward-acp-harnesses")` and launching live streaming Stage B sessions via `server.client.session.create({ location: { directory }, model?, agent? })` -> `ctx.tabs.open({ server: server.id, id }, { focus: true })` -> `server.client.session.prompt({ sessionID: id, text })`), and Steward-aware quiet `ComposerPill` with all three separated SDK-valid split actions (`REQ-E3-11`).
3. **Steward cross-plugin loopback MCP passthrough (`D5`, post-Plan 05 UAT — read-only during Waves 1–2):**
   - In `../hivemind-steward-oc-devin-dev/src/opencode/runtime/mcp-bridge-session.ts`, `openRuntimeSessionMcpBridge` appends Substrate's loopback HTTP `McpServerEntry` independently of the three subagent-bridge early returns (`runtime.options.subagentPort === undefined`, `!isBridgeEnabled(runtime.options.bridge)`, and `!hasSameProviderCustomAgents(...)`) whenever `sessionAcceptsHttpMcp` holds and `~/.hivemind/daemon.json` + `~/.hivemind/token` pass a fast PID (`process.kill(pid, 0)`) + `< 100 ms` `GET /health` liveness check.

---

## 4. Ironclad 3-wave subtraction-before-addition cutover matrix

Verified against the live TS/TSX AST graph and clean pre-Wave 1 `main` (`100` active TS/TSX files / `39,483` LOC; `30` TS test files / `29,117` LOC, `34` total; `39` pre-E3 Desktop GUI/TUI WIP files archived cleanly to local Git ref `archive/e2-gui-wip` `1150534`). Rollback safety is pinned at local Git refs `archive/e2-baseline` (`e00d212`) and `archive/e2-gui-wip` (`1150534`).

| Wave & Phase | New / Cutover Modules Built | Hard Deletions & Retirements | Cycles Eliminated & Gate State |
|---|---|---|---|
| **Wave 1 (`E3.1`, `E31`, `VS-1`)** | Install `dependency-cruiser@18.9.0` + `.dependency-cruiser.cjs` Wave-1 ratchet (`E31-01`); build `src/core/{index,crypto}.ts` + `lib/*`, `src/store/{index,readonly}.ts` + `lib/*`, `src/git-intel/index.ts` + `lib/*`, `src/cli/index.ts` + `lib/*` (explicit `.ts` imports avoiding `BR-4`); add `"hivemind"` CLI `bin` in `package.json`. | **`0` legacy `src/` deletions** — FREEZE all 18 legacy E2 dirs/files (`12` W2 backend + `6` W3 UI) so 44 `src/archive/` callers, 17 `src/honeycomb/` callers, 4 `src/changes/` callers, `scripts/trace-live.ts`, and legacy `test/boundaries.test.ts` assertions remain green (`BR-1..BR-3`, `BR-6`). | New E3 packages (`core`, `store`, `git-intel`, `cli` + `packages/acp-contract`) are 100% acyclic & boundary-enforced from Day 1. |
| **Wave 2 (`E3.2`, `E32`, `VS-2`, `VS-3`)** | Build `src/observers/index.ts` + `lib/{readonly-sqlite,adapter-shared,opencode-db,antigravity-*,t3code-db,tier2-hooks,acp-registry,dialect-router}.ts`; rewrite `src/daemon/{index,client}.ts` + `lib/*`; build `src/surfaces/opencode.ts` + `lib/opencode/*`; cut over root `index.ts` & `scripts/build.ts` server entry (`src/surfaces/opencode.ts` -> `dist/session-archive.ts`); migrate `test/{boundaries,acp-registry,realdb,tier2-adapters,helpers}.test.ts`. | **MASS HARD-DELETE 12 legacy backend dirs/files:** `src/archive/`, `src/changes/`, `src/honeycomb/`, `src/spine/`, `src/viewports/`, `src/governance/`, `src/kb/`, `src/registry/`, `src/opencode/`, `src/daemon/{adapters/,native-engines.ts,effect-worker.ts}`, `src/plugin.ts`, `src/cli.ts`, `src/cli-renderers.ts`, `scripts/trace-live.ts` + `21` retired backend test files. | Eliminates **both** file SCC cycles (`skeleton-renderer <-> ts-bun-analyzer` and 6-file `adapters/*`) + **2 of 3** dir cycles. Legacy UI (`0` backend imports) compiles cleanly. Expand `.dependency-cruiser.cjs` ratchet to `core\|store\|git-intel\|observers\|daemon\|cli\|surfaces/opencode.ts`. |
| **Wave 3 (`E3.3`, `E33`, `VS-4`)** | Add `"effect": "4.1.0"` devDep + `tsconfig.gui.json` (chained into `package.json` `typecheck` & `prepublishOnly`); build `src/surfaces/gui.tsx` + `lib/gui/*` (`Plugin.define({ main, setup })`, `Ipc.define({ id: "hivemind-substrate.daemon" })`); cut over `scripts/build.ts` GUI entry + Babel regex `/[\\/]src[\\/]surfaces[\\/](?:gui\.tsx\|lib[\\/]gui[\\/].*\.tsx)$/` + remove TUI/control `copyFileSync` loops; update `package.json` (drop `./tui`, `./rpc`, `tui.tsx`, `@opentui/*`, `"trace"`) & `bin/install.mjs`; update `test/boundaries.test.ts` + `test/gui-plugin.test.ts`. | **HARD-DELETE all 6 remaining legacy UI dirs/files:** `tui.tsx`, `src/tui/` (`14` files; total `15` OpenTUI files / `4,815` LOC), `src/gui.tsx`, `src/gui/`, `src/control/`, `src/rpc.ts` + `7` retired UI test files + Wave 3 `prototype/` housekeeping. | Eliminates the 3rd dir cycle (`control <-> rpc.ts`). Remove `.dependency-cruiser.cjs` ratchet allow-scope -> **100% global deep-module & zero-cycle enforcement**. |

### Disposition of archived pre-E3 WIP (`archive/e2-gui-wip` `1150534`) & `BR-1..BR-10` summary

- **Clean `main` working tree (`D7-5`, `decisions.tsv` `#23`):** All `39` pre-E3 Desktop GUI/TUI code/test/build WIP paths (`22` modified tracked + `16` untracked `src/`/`test/` + `scripts/babel.d.ts`) have been archived cleanly to local Git ref **`archive/e2-gui-wip`** (`1150534`, branched from `e00d212`) and restored/cleaned from `main` so Wave 1 (`E31-01`) starts with **`0` dirty code/test/config files** and a 100% clean `package.json`. Reusable `D2` assets (`scripts/build.ts` Solid-DOM CJS bundler, `scripts/babel.d.ts`, `src/control/sanitize-human.ts`, `src/gui/{css.d.ts,styles.css}`, and `test/boundaries.test.ts` `M3` CJS eval checks) remain retrievable on demand via `git show archive/e2-gui-wip:<path>`.
- **Protected/forensic artifacts forever untouched on disk (`16` untracked files):** `session-0f02ab71-744d-4f55-a66f-70ad1731f3ff.md`, `session-1d2da931-e99b-4b39-8688-29022520ae6f.md`, `7` files under `.planning/human-used-prompting/self-validation-criticism/**`, and `7` untracked screenshots under `.planning/screenshots/**`.
- **Committed planning docs (`2` files):** `.planning/UI-SPEC.md` (`UI-SPEC-E3-01`) and `.planning/architecture/hivemind-substrate-first-principles-redesign.md`.
- **Settled Wave 1–3 sequencing choices (`D7-1`–`D7-4`, `decisions.tsv` `#23`):** (1) `dependency-cruiser@18.9.0` manual legitimacy waiver approved for `E31-01`; (2) `hivemind-project-init` Stage B skill ships bundled at `skills/hivemind-project-init/SKILL.md` + `hivemind setup-skills [--global | --project]`; (3) cold-repo `hivemind_orient({ repo })` auto-runs deterministic Stage A bootstrap (`bootstrapped: true`; typed `NOT_A_GIT_REPO` outside Git); (4) Wave 3 MVP includes `Command` `mod+shift+h`, `MenuItem("session.panel")`, `1:Hub` quick shortcuts, and `ComposerPill` `[Switch Harness / Model]`.

---

## 5. Complete `.dependency-cruiser.cjs` 3-wave ratchet configuration (ready for `E31-01`)

Install `dependency-cruiser@18.9.0` as a `devDependency` in Ticket `E31-01`, add `"lint:boundaries": "depcruise --config .dependency-cruiser.cjs src packages index.ts test"` to `package.json`, and chain it into `prepublishOnly`.

```js
// @ts-check
// .dependency-cruiser.cjs — Epic E3 deep-module & acyclic DAG ratchet.
// Advance ACTIVE_WAVE from 1 -> 2 -> 3 as Waves 1..3 land.

const ACTIVE_WAVE = 1; // 1 = E31 | 2 = E32 | 3 = E33 (global, zero legacy scope)
const R = "src";
const PACKAGE_INTERNALS = `^${R}/[^/]+/[^/]+/`;

const WAVE_SCOPES = {
  1: `^${R}/(core|store|git-intel|cli)/`,
  2: `^${R}/(core|store|git-intel|observers|daemon|cli|surfaces)/`,
  3: `^${R}/([^/]+)/`,
};
const ACTIVE_PKG_RE = WAVE_SCOPES[ACTIVE_WAVE];
const ACTIVE_INTERNALS_RE =
  ACTIVE_WAVE === 3
    ? PACKAGE_INTERNALS
    : `${ACTIVE_PKG_RE}[^/]+/`;

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    // --- 1. Deep-module entrypoint boundaries (Rule 1 fixed with ^src/[^/]+/) ---
    {
      name: "entrypoint-boundary-from-app",
      comment:
        "Code outside any depth-2 package (root files, flat src/*.ts files, scripts, root test/) may import only depth-2 entrypoints, never subfolders.",
      severity: "error",
      from: { pathNot: `^${R}/[^/]+/` },
      to: { path: ACTIVE_INTERNALS_RE },
    },
    {
      name: "entrypoint-boundary-across-packages",
      comment:
        "A package's internals import each other freely, but cross-package imports into active E3 packages must target depth-2 entrypoints only.",
      severity: "error",
      from: { path: `^${R}/([^/]+)/`, pathNot: `^${R}/[^/]+/tests/` },
      to: { path: ACTIVE_INTERNALS_RE, pathNot: `^${R}/$1/` },
    },
    {
      name: "tests-through-entrypoints",
      comment:
        "Co-located package tests exercise only depth-2 entrypoints and their own tests/ fixtures.",
      severity: "error",
      from: { path: `^${R}/([^/]+)/tests/` },
      to: { path: ACTIVE_INTERNALS_RE, pathNot: `^${R}/$1/tests/` },
    },
    {
      name: "tests-folder-is-private",
      comment: "Package tests/ folders are unreachable from production code.",
      severity: "error",
      from: { pathNot: `(^${R}/[^/]+/tests/|^test/)` },
      to: { path: `^${R}/[^/]+/tests/` },
    },

    // --- 2. Acyclic graph ratchet ---
    {
      name: "no-circular",
      comment: "Zero dependency cycles across active E3 packages (global in Wave 3).",
      severity: "error",
      from: ACTIVE_WAVE === 3 ? {} : { path: `(${ACTIVE_PKG_RE}|^packages/acp-contract/)` },
      to: { circular: true },
    },

    // --- 3. Flat zero-dep leaf & browser-safe core ---
    {
      name: "acp-contract-zero-deps",
      severity: "error",
      from: { path: "^packages/acp-contract/" },
      to: { pathNot: "^packages/acp-contract/" },
    },
    {
      name: "core-index-browser-safe",
      comment: "src/core/index.ts and src/core/lib/** must remain 100% browser-safe (0 node:*, 0 bun:*, 0 sibling packages).",
      severity: "error",
      from: { path: `^${R}/core/(index\\.ts|lib/)` },
      to: { pathNot: `^${R}/core/(index\\.ts|lib/)` },
    },
    {
      name: "core-crypto-only-node-crypto",
      comment: "src/core/crypto.ts may import only node:crypto and pure src/core/ internals.",
      severity: "error",
      from: { path: `^${R}/core/crypto\\.ts$` },
      to: { pathNot: `(^${R}/core/(index\\.ts|lib/)|^(?:node:)?crypto$)` },
    },

    // --- 4. Strict 7-module acyclic layering matrix ---
    {
      name: "layer-store-deps",
      severity: "error",
      from: { path: `^${R}/store/` },
      to: { path: `^${R}/(git-intel|observers|daemon|cli|surfaces)/` },
    },
    {
      name: "layer-git-intel-deps",
      severity: "error",
      from: { path: `^${R}/git-intel/` },
      to: { path: `^${R}/(observers|daemon|cli|surfaces)/` },
    },
    {
      name: "layer-observers-deps",
      severity: "error",
      from: { path: `^${R}/observers/` },
      to: { path: `^${R}/(git-intel|daemon|cli|surfaces)/` },
    },
    {
      name: "layer-daemon-deps",
      severity: "error",
      from: { path: `^${R}/daemon/` },
      to: { path: `^${R}/(cli|surfaces)/` },
    },
    {
      name: "daemon-client-no-sqlite-or-server",
      severity: "error",
      from: { path: `^${R}/daemon/client\\.ts$` },
      to: { path: `(^bun:sqlite$|^${R}/(store|git-intel|observers)/|^${R}/daemon/index\\.ts$)` },
    },
    {
      name: "layer-cli-no-surfaces",
      severity: "error",
      from: { path: `^${R}/cli/` },
      to: { path: `^${R}/surfaces/` },
    },

    // --- 5. Surface isolation & mutually forbidden opencode <-> gui cross-imports ---
    {
      name: "surfaces-opencode-narrow-deps",
      severity: "error",
      from: { path: `^${R}/surfaces/(opencode\\.ts|lib/opencode/)` },
      to: {
        path: `(^bun:sqlite$|^${R}/(store|git-intel|observers|cli)/|^${R}/daemon/index\\.ts$|^${R}/core/crypto\\.ts$|^${R}/surfaces/(gui\\.tsx|lib/gui/))`,
      },
    },
    {
      name: "surfaces-gui-narrow-deps",
      severity: "error",
      from: { path: `^${R}/surfaces/(gui\\.tsx|lib/gui/)` },
      to: {
        path: `(^bun:sqlite$|^@opentui/|^${R}/(store|git-intel|observers|daemon|cli)/|^${R}/core/crypto\\.ts$|^${R}/surfaces/(opencode\\.ts|lib/opencode/))`,
      },
    },
    {
      name: "surfaces-opencode-type-only",
      comment: "src/surfaces/opencode.ts and lib/opencode/** must keep @opencode/* imports strictly type-only.",
      severity: "error",
      from: { path: `^${R}/surfaces/(opencode\\.ts|lib/opencode/)` },
      to: { path: "^@opencode/", dependencyTypesNot: ["type-only"] },
    },
    {
      name: "no-opencode-runtime-in-backend",
      severity: "error",
      from: { path: `^${R}/(core|store|git-intel|observers|daemon|cli)/` },
      to: { path: "^@opencode/", dependencyTypesNot: ["type-only"] },
    },
  ],
  options: {
    cache: false,
    tsPreCompilationDeps: true,
    doNotFollow: { path: ["node_modules", "^bun:"] },
    tsConfig: { fileName: "tsconfig.json" },
    enhancedResolveOptions: {
      extensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"],
      extensionAlias: {
        ".js": [".ts", ".tsx", ".js"],
        ".jsx": [".tsx", ".jsx"],
      },
    },
  },
};
```

---

## 6. Epic `E3` `test/boundaries.test.ts` structural gate specification

`test/boundaries.test.ts` evolves across Waves 1–3 from E2 file-inventory checks (`CTL0-02..CTL5-03`) to the following 10 permanent executable invariants (every gate pairs a negative synthetic RED proof with a live repository check):

| # | Gate Name | Wave | Exact Enforcement Mechanism |
|---|---|---|---|
| **1** | **Tarjan SCC cycle detection** | W1 (scoped) -> W3 (global) | Build AST import graph over `src/`, `packages/acp-contract/`, and `index.ts`; compute file-level and directory-level strongly connected components via Tarjan's algorithm and assert `sccs.length === 0`. |
| **2** | **LOC ceilings** | W1–W3 | Assert `0` active files `>= 1,000` LOC (`LEGACY_MONOLITH_ALLOWLIST = {}`), every file in `src/git-intel/lib/*.ts` `< 400` LOC, and new E3 modules `< 700` LOC target. |
| **3** | **Updated `isGuiFile` & surface isolation** | W2 (`opencode.ts`), W3 (`gui.tsx`) | Update `isGuiFile(relPath)` to `relPath === "src/surfaces/gui.tsx" || relPath.startsWith("src/surfaces/lib/gui/")`. Forbid `bun:sqlite`, `@opentui/*`, `src/{store,git-intel,observers,daemon,cli}/`, `src/core/crypto.ts`, and `src/surfaces/{opencode.ts,lib/opencode/}` in GUI files; forbid `src/surfaces/{gui.tsx,lib/gui/}` and `@opencode/*` runtime imports in `src/surfaces/opencode.ts`. |
| **4** | **Strict window-sandbox bundle eval (`dist/gui-experimental.cjs`)** | W3 | Evaluate `dist/gui-experimental.cjs` inside `new Function("require", "module", "exports", code)` with a strict window `require` providing **only** `pluginSharedModules` + `pluginWindowModules` (removing the legacy `if (id === "node:path") return path` bypass!). Assert zero top-level `require("node:*")`, zero top-level `require("electron")`, zero dynamic `import(...)` syntax in the bundle, single chunk (`outputs.length === 1`), and exported `typeof def.setup === "function"` + `typeof def.main === "function"`. Separately verify lazy `require("node:*")` executes only when `def.main(mockMainCtx)` runs. |
| **5** | **Universal `{ readonly: true }` observer AST guard** | W2 | Extend the TypeScript AST `bun:sqlite` open checker from legacy `src/daemon/adapters/t3code.ts` to **every file in `src/observers/**`** (including `src/observers/lib/readonly-sqlite.ts`): ban dynamic `import`/`require("bun:sqlite")`, require `{ readonly: true }` on every `new Database(...)` / `Database.open(...)`, forbid writable `src/store/index.ts` imports inside external-DB reader helpers, and forbid `encodeURI(` in SQLite URI construction (require `pathToFileURL`). |
| **6** | **Retained `FORBIDDEN_STORE_LITERAL_CHECKS` + scoped Steward OAuth/credential ban** | W1–W3 | Retain all **6** existing regexes (`.claude/projects/.../*.jsonl`, `state.vscdb`, `.codex/*.sqlite`, `.codex/sessions/.../*.jsonl`, `userdata/secrets`, `userdata/clerk`). Add a **path-scoped** Steward credential filesystem ban rejecting disk references to `hivemind-steward-oc-devin/accounts/` outside the `antigravity-acp/` allowlist and on-disk `oauth`/`credentials`/`tokens`/`secrets` files inside Steward account directories, while explicitly permitting OpenCode `kv` logical prefix `"auth-state/"` in `packages/acp-contract/steward-kv.ts` and `src/observers/` (`BR-10`). |
| **7** | **Empty `catch {}` ban on E3 production code** | W1 (scoped) -> W3 (global) | AST-walk all `ts.isCatchClause` nodes across E3 `src/` modules: fail on empty `catch {}` blocks (`clause.block.statements.length === 0`) unless the block carries an explicit `// intentional:` recovery comment on a documented fail-soft seam (e.g., `step_type=23` protobuf fallback). |
| **8** | **Exact 16-table + `hivemind_fts` `sqlite_master` check** | W1–W3 | Initialize a temporary SQLite DB through `src/store/index.ts` and assert `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'hivemind_fts_%' ORDER BY name` equals the exact sorted 17-entry list (`16` canonical relational tables + `hivemind_fts`), catching any undeclared table or zombie E1/E2 schema drift. |
| **9** | **Documentation & constant consistency check** | W1–W3 | Verify locked constants across tracked repo docs (`GLOSSARY.md` purity: `0` file paths/IDs/CLI flags; active `SPEC.md` `SPEC-E3-01` & `CONTROL-PLANE-BLUEPRINT.md` schema table names match `src/store/` DDL; `0` volatile sibling line citations in E3 architecture docs). |
| **10** | **Packaging & snapshot parity gate** | W1–W3 | Verify every target declared in `package.json` `exports`, `bin`, and `files` exists on disk, `dist/session-archive.ts` contains zero non-builtin/daemon/native-engine imports, `tsc -p tsconfig.gui.json --noEmit` is wired into `typecheck` & `prepublishOnly` (Wave 3), and `node scripts/local-build.mjs list` exits `0`. |
