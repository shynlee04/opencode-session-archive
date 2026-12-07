---
id: CONTROL-PLANE-BLUEPRINT
kind: architecture
uri: hm://coding-projects/hivemind-substrate/architecture/CONTROL-PLANE-BLUEPRINT
title: "Epic E4 Control Plane Blueprint (Rev 2) — 7-Module Acyclic Topology, 25-Object SQLite DDL, Session-Bound Trajectory/Canvas/Mention IPC, MCP/CLI Contracts & Structural Gates"
status: accepted
date: 2026-12-07
epic: E4
spec_ref: .planning/SPEC.md
ui_spec_ref: .planning/UI-SPEC.md
adrs:
  - ADR-004
  - ADR-005
  - ADR-007
  - ADR-008
  - ADR-009
  - ADR-010
  - ADR-011
  - ADR-012
  - ADR-013
  - ADR-014
research_ref: .planning/research/RF-SUB-13-pure-code-adversarial-and-live-stress-audit.md
---

# Control Plane Blueprint (`Epic E4` Rev 2)

> **Epic `E4` Rev 2 Status (`2026-12-07`, `accepted`):** This blueprint is the authoritative technical module, **25-object** SQLite DDL (`23` relational + `hivemind_fts` in `control-plane.sqlite` + `memory_chunk` in `vectors.sqlite`), HTTP/MCP/CLI, and Electron `DaemonIpc` contract for approved [`SPEC-E4-01`](../SPEC.md) Rev 2, approved [`UI-SPEC-E4-01`](../UI-SPEC.md) Rev 2, and accepted [`ADR-009..014`](./INDEX.md) (cleared via [`SPEC-REVIEW-E4-REV2.md`](../reviews/SPEC-REVIEW-E4-REV2.md) Pass #2 `PASS`), grounded in [`RF-SUB-11`](../research/RF-SUB-11-live-session-forensics-and-e3-premise-failure.md), [`RF-SUB-12`](../research/RF-SUB-12-bun-onnx-embedder-spike.md), and [`RF-SUB-13`](../research/RF-SUB-13-pure-code-adversarial-and-live-stress-audit.md). Preserves [`ADR-004`](./ADR-004-hybrid-daemon-and-steward-coplugin-boundary.md) (`DEC-02`), [`ADR-005`](./ADR-005-acp-registry-hybrid-and-tiered-harness-rollout.md), [`ADR-007`](./ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md), and [`ADR-008`](./ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md)'s Electron IPC boundary.

## Phase schedule and ticket prefixes

| Phase | Slug | Prefix | Focus | Status |
|---|---|---|---|---|
| `E4.1..E4.5` | See `.planning/ROADMAP.md` | `E41`–`E45` | Core E4 dual-engine, 25-object DDL, loops, vectors, initial GUI (`HEAD 057f190`) | `engineering_verified` (`uat_pending`) |
| `E4.6` | `session-trajectory-canvas-and-ecosystem-truth` | `E46` | Session-bound `1:Trajectory` + `2:Map` canvas + `3:Setup` + Click-to-`@ Mention` `ComposerNote` chips + 5-law live-DB truth repairs + cross-module hardening & `verify-hivemind-substrate` (`ADR-014`, `REQ-E4-13`, `REQ-E4-14`, `J5`) | `engineering_verified` (`uat_pending`; `E46-01..05` `03600b4..824d797`, hardening `8689c25`, verifier `41a0ed2`) |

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
| **`packages/acp-contract/`** | `packages/acp-contract/index.ts` (`./acp-contract`, `5` files / `1,029` LOC) | Flat leaf package (`events.ts`, `registry-types.ts`, `spellings.ts`, `steward-kv.ts`) | None (`0` external or repo deps) | Any `src/**`, `node:*`, `bun:*`, or npm package |
| **`src/core/`** | `src/core/index.ts` (browser-safe pure JS/TS: domain types, canonical ID generators, `ValidationError`, 6-factor `StalenessVerdict`, 6-signal `Auto-Split`, Secret/PII scrubber, newline/identifier-safe `sanitizeHumanText` + `sanitizeHumanMarkdown`, evidence-first raw-Markdown `HandoffBundle`, `LearnedPattern` normalizer, multi-lane closeout receipt verifier, `LivingArtifact` classifier, `WorkflowLoop` & `WorkstreamNamespace`, `HybridPalaceRanker`, pure `record-normalize`, and pure `SessionTrajectory` + `TrajectoryCanvas` layout + `ComposerNote` mention builder)<br>`src/core/crypto.ts` (`sha256Hex` via `node:crypto`) | `src/core/lib/{ids,noise,staleness,autosplit,scrubber,handoff,patterns,closeout,sanitize,mcp-schemas,living-artifacts,ecosystem-audit,workflow-loop,workstream-ns,palace-ranker,record-normalize,trajectory,trajectory-filters,types,errors}.ts` | `index.ts`: zero runtime deps.<br>`crypto.ts`: `node:crypto` only. | `src/core/index.ts` and `src/core/lib/**` forbid `node:*`, `bun:*`, `@opencode/*`, and all sibling `src/*` modules. |
| **`src/store/`** | `src/store/index.ts` (single-writer WAL DDL for 23 relational tables + `hivemind_fts` in `control-plane.sqlite` & `memory_chunk` in `vectors.sqlite`, `user_version < 4` cutover, `BEGIN IMMEDIATE`, `PRAGMA wal_checkpoint(TRUNCATE)`, atomic temp-file-and-rename markdown views under `~/.hivemind/`)<br>`src/store/readonly.ts` (`{ readonly: true }` queries, `querySessionTrajectory`, `queryRecentHumanSessions`, 5-signal `hasObservedSessionActivity`, batched `lookupGraphNodesLiteFromDb`, FTS5 search & quantized vector palace search) | `src/store/lib/{ddl,vectors,wal,wal-maintenance,views,queries,queries-atlas,queries-artifacts,queries-loops,queries-trajectory,queries-trajectory-helpers,safe-read,fts,rebuild,rebuild-atlas,rebuild-loops,staleness,ecosystem-audit}.ts` | `src/core/{index,crypto}.ts`, `bun:sqlite`, `node:*` | `src/{git-intel,observers,daemon,cli,surfaces}/`, `@opencode/*` |
| **`src/git-intel/`** | `src/git-intel/index.ts` | Focused `< 400`-LOC files: `src/git-intel/lib/{git-watch,commit-batch,commit-module-map,commit-trailers,commit-rewrites,delta-attr,cochange,module-scan,module-manifests,blob-atlas,blob-extractors,living-artifacts,living-artifact-helpers,patch-solver,project-scan,receipt-digest,portable,path-safety,stage-b-ingest}.ts` | `src/core/{index,crypto}.ts`, `src/store/{index,readonly}.ts`, `node:*` | `src/{observers,daemon,cli,surfaces}/`, `@opencode/*`, `git write-tree` temp-index calls |
| **`src/observers/`** | `src/observers/index.ts` | `src/observers/lib/{readonly-sqlite,adapter-shared,opencode-db,opencode-turns,opencode-subagent-io,antigravity-db,antigravity-protobuf,antigravity-protobuf-tail,antigravity-artifacts,antigravity-checkpoint,t3code-db,tier2-hooks,tier2-receipts,tier2-turns,tier2-bundle,passive-receipts,loop-synthesizer,rejection-filter,acp-registry,dialect-router}.ts` | `packages/acp-contract`, `src/core/{index,crypto}.ts`, `src/store/{index,readonly}.ts`, `bun:sqlite` (`{ readonly: true }` AST-locked), `node:*` | `src/{git-intel,daemon,cli,surfaces}/`, `@opencode/*`, writable SQLite opens, forbidden private stores, Steward on-disk OAuth/credential files |
| **`src/daemon/`** | `src/daemon/index.ts` (multi-project single-instance daemon, `daemon.lock`/`daemon.json`/`token`, HTTP/MCP/API/trajectory/hooks/SSE server, fail-closed `X-Hivemind-Repo` resolution, `.git/` watch + observer poller + `LocalEmbedder` + `tunnels` + `warmup`)<br>`src/daemon/client.ts` (zero-`bun:sqlite` loopback HTTP/SSE/health/spawn client) | `src/daemon/lib/{lock,auth,http-router,repo-resolution,mcp-server,mcp-traverse,impact-helper,sse,poller,poller-loops,poller-autoreg,poller-hygiene,poller-tier2,project-routes,trajectory-routes,handoff-stage,run-route,hook-routes,record-ops,embedder,local-dense-embedder,memory-chunks,tunnels,tunnels-noise,warmup,setup-readiness,lifecycle}.ts` | `index.ts`: `src/{core,store,git-intel,observers}/`, `node:*`.<br>`client.ts`: `src/core/index.ts`, `node:*` only (zero `bun:sqlite`). | `src/{cli,surfaces}/`, `@opencode/*` |
| **`src/cli/`** | `src/cli/index.ts` (`"hivemind"` CLI bin via `bin/hivemind.mjs`) | `src/cli/lib/{parse,commands-init,commands-query,commands-search,commands-doctor,commands-record,commands-daemon,commands-hook,mcp-stdio,setup,codex-toml,render}.ts` | `src/{core,store,git-intel,observers,daemon}/`, `node:*` | `src/surfaces/`, `@opencode/*` |
| **`src/surfaces/`** | `src/surfaces/opencode.ts` (bundled -> `dist/session-archive.ts`; imports **only** `src/core/index.ts` + `src/daemon/client.ts` + `import type` from `@opencode/*`)<br>`src/surfaces/gui.tsx` & `src/surfaces/gui-bridge.ts` (bundled -> `dist/gui-experimental.cjs`; `Plugin.define({ main(ctx), setup(ctx) })`, `Ipc.define({ id: "hivemind-substrate.daemon.v2" })`) | `src/surfaces/lib/opencode/{hooks,orientation}.ts`<br>`src/surfaces/lib/gui/{ipc-contract,main-bridge,response-mappers,trajectory-mappers,launcher,panel-body,trajectory-tab,blank-session-view,canvas-tab,setup-tab,dialog,composer-pill,styles.css,css.d.ts}` | `opencode.ts`: `src/core/index.ts`, `src/daemon/client.ts`, `import type` `@opencode/*`.<br>`gui.tsx`: `src/core/index.ts`, `pluginSharedModules` + `pluginWindowModules`, lazy `require("node:*")` strictly inside `main(ctx)`. | **Mutually forbidden:** `src/surfaces/opencode.ts` + `lib/opencode/**` MUST NOT import `gui.tsx`, `gui-bridge.ts`, or `lib/gui/**`, and vice versa. Both forbid `bun:sqlite`, `src/{store,git-intel,observers,cli}/`, `src/daemon/index.ts`, and `@opentui/*`. |

---

## 2. Exact 25-Object E4 SQLite DDL (`~/.hivemind/control-plane.sqlite` + `~/.hivemind/vectors.sqlite`) & WAL custody

`~/.hivemind/control-plane.sqlite` holds **23 canonical relational tables + 1 FTS5 virtual table (`hivemind_fts`) = 24 objects** (`PRAGMA user_version = 4`), and sibling `~/.hivemind/vectors.sqlite` holds **1 relational table (`memory_chunk` + 5 composite palace indexes) = 1 object**, matching [`SPEC.md`](../SPEC.md) §5.0–5.2 and [`CODEBASE-DESIGN-E4.md`](./CODEBASE-DESIGN-E4.md) §4.1 column-for-column (**25 total objects**).

### Pragmas, transaction & file custody rules

- **Single-writer WAL initialization (`src/store/index.ts` + `src/store/lib/vectors.ts`):**
  ```sql
  PRAGMA auto_vacuum = INCREMENTAL;
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  PRAGMA user_version = 4;
  ```
- **Cutover (`user_version < 4`):** When opening an existing `control-plane.sqlite` with `user_version < 4`, `openControlPlaneStore` snapshots operator-authored `project`, `retrospective_note` (`decision`/`retrospective`), and `learned_pattern` rows, atomically recreates `control-plane.sqlite` with E4 `PRAGMA user_version = 4` + `PRAGMA auto_vacuum = INCREMENTAL`, re-seeds preserved rows and FTS5 entries, and initializes sibling `~/.hivemind/vectors.sqlite`.
- **Write serialization:** Every write transaction opens with **`BEGIN IMMEDIATE`** (never deferred `BEGIN`). Graceful shutdown (`SIGTERM`/`SIGINT`) drains in-flight writes, executes `PRAGMA wal_checkpoint(TRUNCATE);`, closes SQLite, and removes `~/.hivemind/daemon.json` and `~/.hivemind/daemon.lock`.
- **Read queries (`src/store/readonly.ts`):** Always open `new Database(dbPath, { readonly: true })` with zero sync-on-read.
- **Disposable rebuild recovery (`REQ-E4-04`):** `hivemind rebuild` reconstructs `control-plane.sqlite` deterministically from `.git`, code atlas blob extraction, living artifacts, opt-in `--portable` `.hivemind/{decisions,patterns}.jsonl`, and read-only harness stores.
- **Progressive-disclosure markdown views:** Mirrored under `~/.hivemind/projects/<project_slug>-<sha8>/{00-WARMUP.md, 00-INDEX.md, 01-ATLAS.md, modules/<mod>.md, artifacts/<id>.md, loops/<id>.md, workstreams/<slug>.md, deliverables/<d>.md, handoffs/<ho_id>/MANIFEST.md, patterns/<pat>.md}` using atomic temp-file-and-rename writes (`writeFileSync(tmp)` -> `renameSync(tmp, dst)`), with zero duplicate `work-units/` directory, exact matching `01-ATLAS.md` -> `modules/*.md` links, and stale-file garbage collection.
- **Canonical E4 ID prefixes (minted exclusively in `src/core/index.ts`):**
  - `prj_<slug>_<sha8>` -> `project.project_id`
  - `ws_<slug>_<sha8>` (legacy alias `wu_<slug>_<sha8>`) -> `workstream.workstream_id`
  - `loop_<kind>_<hash12>` -> `workflow_loop.workflow_loop_id`
  - `run_<harness>_<hash12>` -> `execution_run.run_id`
  - `turn_<hash12>` -> `turn_anchor.turn_id`
  - `disp_<hash12>` -> `task_dispatch.dispatch_id`
  - `ep_<run8>_<seq3>` -> `compaction_epoch.epoch_id`
  - `hnd_<hash12>` -> `handoff_bundle.handoff_id`
  - `art_<hash12>` -> `living_artifact.artifact_id`
  - `rcpt_<hash12>` -> `verification_receipt.receipt_id`
  - `pat_<category>_<hash10>` -> `learned_pattern.pattern_id`
  - `dec_<hash12>` -> `retrospective_note.retro_id` (`kind = 'decision'`, 1:1 with `--portable` `.hivemind/decisions.jsonl`)
  - `retro_<hash12>` -> `retrospective_note.retro_id` (`kind = 'retrospective'`)
  - `edge_<hash12>` -> `ecosystem_edge.edge_id`
  - `chk_<hash12>` -> `memory_chunk.chunk_id`
  *(Internal deterministic keys use `wt_*`, `cb_*`, `mod_*`.)*

### Authoritative DDL (`~/.hivemind/control-plane.sqlite` — 23 tables + `hivemind_fts`)

```sql
-- =============================================================================
-- Layer 0: Repository & Change Truth (5 relational tables)
--   project, worktree, commit_batch, git_file_event, working_tree_delta
-- Layer 1: Dual-Engine Code Atlas & Living Artifacts (5 relational tables)
--   module_node, blob_parse_cache, worktree_file_entry, cochange_edge, living_artifact
-- Layer 2: Workstreams, Nested Workflow Loops & Cross-Harness Custody (8 tables)
--   workstream, workflow_loop, execution_run, foreign_run_link, turn_anchor,
--   task_dispatch, compaction_epoch, handoff_bundle
-- Layer 3: Verification Receipts & Self-Learning (3 relational tables)
--   verification_receipt, learned_pattern, retrospective_note
-- Cross-Layer & Memory: (2 relational tables + FTS5)
--   ecosystem_edge, classification_tag, hivemind_fts
-- Total in control-plane.sqlite: 24 objects (PRAGMA user_version = 4)
-- Sibling vectors.sqlite: 1 table (memory_chunk) => 25 canonical E4 objects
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
  workflow_contract_tier TEXT NOT NULL DEFAULT '0_default'
    CHECK (workflow_contract_tier IN ('0_default', '1_standardized')),
  last_head_sha TEXT,
  created_at INTEGER NOT NULL DEFAULT 0,
  last_indexed_at INTEGER NOT NULL DEFAULT 0,
  last_index_duration_ms INTEGER NOT NULL DEFAULT 0,
  last_active_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_project_tier_active
  ON project(workflow_contract_tier, last_active_at DESC);
CREATE INDEX IF NOT EXISTS idx_project_updated
  ON project(updated_at DESC);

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
  is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
  created_at INTEGER NOT NULL DEFAULT 0,
  removed_at INTEGER,
  valid_to INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  last_sync_duration_ms INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_worktree_project_branch
  ON worktree(project_id, branch);
CREATE INDEX IF NOT EXISTS idx_worktree_active_dirty
  ON worktree(project_id, valid_to, material_dirty_count DESC);
CREATE INDEX IF NOT EXISTS idx_worktree_project_updated
  ON worktree(project_id, updated_at DESC);

-- 3. module_node (Layer 1)
CREATE TABLE IF NOT EXISTS module_node (
  module_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  parent_module_id TEXT REFERENCES module_node(module_id) ON DELETE SET NULL,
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
  contract_fingerprint TEXT,
  updated_commit_sha TEXT,
  valid_from INTEGER NOT NULL DEFAULT 0,
  valid_to INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  last_scan_duration_ms INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0,
  UNIQUE (project_id, root_path)
);
CREATE INDEX IF NOT EXISTS idx_module_node_parent
  ON module_node(project_id, parent_module_id);
CREATE INDEX IF NOT EXISTS idx_module_node_active_kind
  ON module_node(project_id, valid_to, kind, language_primary);

-- 4. blob_parse_cache (Layer 1)
CREATE TABLE IF NOT EXISTS blob_parse_cache (
  blob_sha TEXT NOT NULL,
  extractor_version TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'unknown',
  exports_json TEXT NOT NULL DEFAULT '[]',
  imports_json TEXT NOT NULL DEFAULT '[]',
  contract_tokens_json TEXT NOT NULL DEFAULT '[]',
  test_targets_json TEXT NOT NULL DEFAULT '[]',
  loc_approx INTEGER NOT NULL DEFAULT 0,
  indexed_at INTEGER NOT NULL,
  parse_duration_ms INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (blob_sha, extractor_version)
);
CREATE INDEX IF NOT EXISTS idx_blob_parse_cache_lang
  ON blob_parse_cache(language, indexed_at DESC);

-- 5. worktree_file_entry (Layer 1)
CREATE TABLE IF NOT EXISTS worktree_file_entry (
  worktree_id TEXT NOT NULL REFERENCES worktree(worktree_id) ON DELETE CASCADE,
  rel_path TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  blob_sha TEXT NOT NULL,
  extractor_version TEXT NOT NULL,
  module_id TEXT REFERENCES module_node(module_id) ON DELETE SET NULL,
  sector TEXT NOT NULL
    CHECK (sector IN ('code', 'test', 'docs', 'config', 'infra', 'generated')),
  is_dirty INTEGER NOT NULL DEFAULT 0 CHECK (is_dirty IN (0, 1)),
  first_observed_at INTEGER NOT NULL,
  observed_at INTEGER NOT NULL,
  valid_to INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (worktree_id, rel_path),
  FOREIGN KEY (blob_sha, extractor_version) REFERENCES blob_parse_cache(blob_sha, extractor_version) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_worktree_file_entry_mod
  ON worktree_file_entry(project_id, module_id, valid_to);
CREATE INDEX IF NOT EXISTS idx_worktree_file_entry_blob
  ON worktree_file_entry(blob_sha, extractor_version);

-- 6. cochange_edge (Layer 1) — canonical ordering path_a < path_b
CREATE TABLE IF NOT EXISTS cochange_edge (
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  path_a TEXT NOT NULL,
  path_b TEXT NOT NULL,
  co_commits INTEGER NOT NULL,
  prob_a_given_b REAL NOT NULL,
  prob_b_given_a REAL NOT NULL,
  first_cochanged_at INTEGER NOT NULL DEFAULT 0,
  last_cochanged_at INTEGER NOT NULL DEFAULT 0,
  span_duration_ms INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, path_a, path_b),
  CHECK (path_a < path_b)
);
CREATE INDEX IF NOT EXISTS idx_cochange_edge_a
  ON cochange_edge(project_id, path_a, prob_b_given_a DESC);
CREATE INDEX IF NOT EXISTS idx_cochange_edge_b
  ON cochange_edge(project_id, path_b, prob_a_given_b DESC);

-- 7. workstream (Layer 2)
CREATE TABLE IF NOT EXISTS workstream (
  workstream_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  parent_workstream_id TEXT REFERENCES workstream(workstream_id) ON DELETE SET NULL,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL
    CHECK (kind IN ('epic', 'milestone', 'pr', 'ticket', 'branch_goal', 'adhoc', 'investigation', 'feature', 'bug', 'refactor')),
  external_ref TEXT,
  current_stage TEXT NOT NULL DEFAULT 'intake'
    CHECK (current_stage IN ('intake', 'research', 'design', 'spec', 'implement', 'review', 'remediate', 'verify', 'commit', 'uat', 'closed')),
  status TEXT NOT NULL DEFAULT 'discovered'
    CHECK (status IN ('discovered', 'active', 'blocked', 'engineering_verified', 'uat_pending', 'done', 'superseded')),
  assignment_state TEXT NOT NULL DEFAULT 'confirmed'
    CHECK (assignment_state IN ('confirmed', 'ambiguous')),
  candidate_workstream_ids_json TEXT NOT NULL DEFAULT '[]',
  branch TEXT,
  base_commit_sha TEXT,
  latest_commit_sha TEXT,
  target_modules_json TEXT NOT NULL DEFAULT '[]',
  staleness_verdict TEXT NOT NULL DEFAULT 'VALID'
    CHECK (staleness_verdict IN ('VALID', 'BEHIND_CLEAN', 'PARTIAL_DRIFT', 'PRECEDENT_INVALIDATED', 'SUPERSEDED')),
  conflict_state TEXT NOT NULL DEFAULT 'NONE'
    CHECK (conflict_state IN ('NONE', 'CONCURRENT_WRITER_OVERLAP', 'ARTIFACT_CODE_CONTRADICTION', 'DECISION_CONTRADICTION', 'GATE_REGRESSION')),
  started_at INTEGER NOT NULL DEFAULT 0,
  ended_at INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  last_active_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  UNIQUE (project_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_workstream_status
  ON workstream(project_id, status, last_active_at DESC);
CREATE INDEX IF NOT EXISTS idx_workstream_parent
  ON workstream(parent_workstream_id, last_active_at DESC);
CREATE INDEX IF NOT EXISTS idx_workstream_updated
  ON workstream(project_id, updated_at DESC);

-- 8. workflow_loop (Layer 2)
CREATE TABLE IF NOT EXISTS workflow_loop (
  workflow_loop_id TEXT PRIMARY KEY,
  parent_loop_id TEXT REFERENCES workflow_loop(workflow_loop_id) ON DELETE SET NULL,
  root_loop_id TEXT NOT NULL,
  preceding_loop_id TEXT REFERENCES workflow_loop(workflow_loop_id) ON DELETE SET NULL,
  depth INTEGER NOT NULL DEFAULT 0 CHECK (depth IN (0, 1, 2)),
  iteration_seq INTEGER NOT NULL DEFAULT 1,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  workstream_id TEXT REFERENCES workstream(workstream_id) ON DELETE SET NULL,
  primary_run_id TEXT REFERENCES execution_run(run_id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED,
  loop_kind TEXT NOT NULL
    CHECK (loop_kind IN ('delivery', 'discovery', 'research', 'design', 'breakdown', 'spec', 'ticket_sync', 'implement', 'tdd', 'review_remediate', 'debug', 'verify', 'commit', 'uat', 'triage', 'handoff')),
  orchestration_pattern TEXT NOT NULL DEFAULT 'interactive'
    CHECK (orchestration_pattern IN ('interactive', 'teamwork', 'boost', 'swarm', 'workflow', 'subagent', 'headless')),
  intent_class TEXT NOT NULL DEFAULT 'continuation'
    CHECK (intent_class IN ('new_capability', 'architecture_redesign', 'bug_fix', 'bug_triage', 'deep_debug', 'spec_slicing', 'slice_implementation', 'audit_review', 'refactor', 'verification_gate', 'atomic_commit_closure', 'uat_acceptance', 'doc_alignment', 'onboarding', 'continuation')),
  stage TEXT NOT NULL DEFAULT 'intake'
    CHECK (stage IN ('intake', 'research', 'design', 'spec', 'implement', 'review', 'remediate', 'verify', 'commit', 'uat', 'closed')),
  primary_actor_role TEXT NOT NULL DEFAULT 'orchestrator',
  preflight_gate_status TEXT NOT NULL DEFAULT 'none'
    CHECK (preflight_gate_status IN ('none', 'pending', 'passed', 'failed', 'waived')),
  preflight_evidence_json TEXT NOT NULL DEFAULT '{}',
  exit_gate_status TEXT NOT NULL DEFAULT 'open'
    CHECK (exit_gate_status IN ('open', 'passed', 'failed', 'blocked', 'changes_requested', 'uat_pending', 'closed')),
  next_recommended_loop_kind TEXT,
  next_continuation_target TEXT,
  staleness_verdict TEXT NOT NULL DEFAULT 'VALID'
    CHECK (staleness_verdict IN ('VALID', 'BEHIND_CLEAN', 'PARTIAL_DRIFT', 'PRECEDENT_INVALIDATED', 'SUPERSEDED')),
  conflict_state TEXT NOT NULL DEFAULT 'NONE'
    CHECK (conflict_state IN ('NONE', 'CONCURRENT_WRITER_OVERLAP', 'ARTIFACT_CODE_CONTRADICTION', 'DECISION_CONTRADICTION', 'GATE_REGRESSION')),
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_workflow_loop_tree
  ON workflow_loop(workstream_id, parent_loop_id, iteration_seq);
CREATE INDEX IF NOT EXISTS idx_workflow_loop_preceding
  ON workflow_loop(preceding_loop_id);
CREATE INDEX IF NOT EXISTS idx_workflow_loop_gate
  ON workflow_loop(project_id, exit_gate_status, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_workflow_loop_pattern
  ON workflow_loop(project_id, orchestration_pattern, loop_kind);

-- 9. living_artifact (Layer 1)
CREATE TABLE IF NOT EXISTS living_artifact (
  artifact_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  parent_artifact_id TEXT REFERENCES living_artifact(artifact_id) ON DELETE SET NULL,
  owning_module_id TEXT REFERENCES module_node(module_id) ON DELETE SET NULL,
  workstream_id TEXT REFERENCES workstream(workstream_id) ON DELETE SET NULL,
  last_mutating_loop_id TEXT REFERENCES workflow_loop(workflow_loop_id) ON DELETE SET NULL,
  rel_path TEXT NOT NULL,
  artifact_family TEXT NOT NULL
    CHECK (artifact_family IN ('constitution', 'skeleton', 'domain_vocabulary', 'architecture_decision', 'product_breakdown', 'execution_plan', 'ticket', 'discovery_research', 'quality_loop_artifact')),
  artifact_subtype TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  lifecycle_status TEXT NOT NULL DEFAULT 'active'
    CHECK (lifecycle_status IN ('draft', 'active', 'verified', 'superseded', 'archived')),
  fact_verdict TEXT NOT NULL DEFAULT 'GROUNDED'
    CHECK (fact_verdict IN ('GROUNDED', 'PARTIAL_DRIFT', 'CONTRADICTS_CODE')),
  staleness_verdict TEXT NOT NULL DEFAULT 'VALID'
    CHECK (staleness_verdict IN ('VALID', 'BEHIND_CLEAN', 'PARTIAL_DRIFT', 'PRECEDENT_INVALIDATED', 'SUPERSEDED')),
  conflict_state TEXT NOT NULL DEFAULT 'NONE'
    CHECK (conflict_state IN ('NONE', 'CONCURRENT_WRITER_OVERLAP', 'ARTIFACT_CODE_CONTRADICTION', 'DECISION_CONTRADICTION', 'GATE_REGRESSION')),
  covered_digest TEXT,
  github_issue_num INTEGER,
  semantic_hash TEXT NOT NULL DEFAULT '',
  content_sha256 TEXT NOT NULL,
  checked_at_head_sha TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  ended_at INTEGER,
  lifecycle_duration_ms INTEGER NOT NULL DEFAULT 0,
  last_verified_at INTEGER NOT NULL DEFAULT 0,
  UNIQUE (project_id, rel_path)
);
CREATE INDEX IF NOT EXISTS idx_living_artifact_parent
  ON living_artifact(parent_artifact_id);
CREATE INDEX IF NOT EXISTS idx_living_artifact_family
  ON living_artifact(project_id, artifact_family, lifecycle_status);
CREATE INDEX IF NOT EXISTS idx_living_artifact_module
  ON living_artifact(owning_module_id);
CREATE INDEX IF NOT EXISTS idx_living_artifact_issue
  ON living_artifact(project_id, github_issue_num);
CREATE INDEX IF NOT EXISTS idx_living_artifact_workstream
  ON living_artifact(workstream_id);

-- 10. execution_run (Layer 2)
CREATE TABLE IF NOT EXISTS execution_run (
  run_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  workstream_id TEXT REFERENCES workstream(workstream_id) ON DELETE SET NULL,
  workflow_loop_id TEXT REFERENCES workflow_loop(workflow_loop_id) ON DELETE SET NULL,
  root_run_id TEXT NOT NULL,
  parent_run_id TEXT REFERENCES execution_run(run_id) ON DELETE SET NULL,
  supersedes_run_id TEXT REFERENCES execution_run(run_id) ON DELETE SET NULL,
  depth INTEGER NOT NULL DEFAULT 0,
  harness TEXT NOT NULL,
  driver TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'interactive'
    CHECK (mode IN ('interactive', 'teamwork', 'boost', 'swarm', 'workflow', 'subagent', 'headless')),
  role TEXT NOT NULL DEFAULT 'lead',
  model_ref TEXT,
  worktree_id TEXT REFERENCES worktree(worktree_id) ON DELETE SET NULL,
  canonical_namespace TEXT,
  assignment_state TEXT NOT NULL DEFAULT 'confirmed'
    CHECK (assignment_state IN ('confirmed', 'ambiguous')),
  candidate_workstream_ids_json TEXT NOT NULL DEFAULT '[]',
  title TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL
    CHECK (status IN ('running', 'waiting_human', 'compacting', 'idle', 'completed', 'failed', 'cancelled', 'stale_snapshot')),
  native_uri TEXT NOT NULL,
  start_head_sha TEXT,
  end_head_sha TEXT,
  step_count INTEGER NOT NULL DEFAULT 0,
  tok_in INTEGER NOT NULL DEFAULT 0,
  tok_cache_read INTEGER NOT NULL DEFAULT 0,
  tok_out INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT 0,
  active_started_at INTEGER NOT NULL DEFAULT 0,
  completed_at INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  last_event_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_execution_run_status
  ON execution_run(project_id, status, last_event_at DESC);
CREATE INDEX IF NOT EXISTS idx_execution_run_project_active
  ON execution_run(project_id, last_event_at DESC);
CREATE INDEX IF NOT EXISTS idx_execution_run_root
  ON execution_run(root_run_id, depth);
CREATE INDEX IF NOT EXISTS idx_execution_run_workstream
  ON execution_run(workstream_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_execution_run_native
  ON execution_run(harness, native_uri);
CREATE INDEX IF NOT EXISTS idx_execution_run_supersedes
  ON execution_run(supersedes_run_id) WHERE supersedes_run_id IS NOT NULL;

-- 11. foreign_run_link (Layer 2)
CREATE TABLE IF NOT EXISTS foreign_run_link (
  host_run_id TEXT NOT NULL REFERENCES execution_run(run_id) ON DELETE CASCADE,
  foreign_run_id TEXT NOT NULL REFERENCES execution_run(run_id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  foreign_harness TEXT NOT NULL,
  bridge_kind TEXT NOT NULL DEFAULT 'steward_binding',
  linked_at INTEGER NOT NULL,
  last_verified_at INTEGER NOT NULL,
  valid_to INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (host_run_id, foreign_run_id)
);
CREATE INDEX IF NOT EXISTS idx_foreign_run_link_foreign
  ON foreign_run_link(foreign_run_id);
CREATE INDEX IF NOT EXISTS idx_foreign_run_link_bridge
  ON foreign_run_link(project_id, bridge_kind, valid_to);
CREATE INDEX IF NOT EXISTS idx_foreign_run_link_project_time
  ON foreign_run_link(project_id, last_verified_at DESC);

-- 12. commit_batch (Layer 0)
CREATE TABLE IF NOT EXISTS commit_batch (
  batch_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  workstream_id TEXT REFERENCES workstream(workstream_id) ON DELETE SET NULL,
  workflow_loop_id TEXT REFERENCES workflow_loop(workflow_loop_id) ON DELETE SET NULL,
  commit_sha TEXT NOT NULL,
  parent_shas_json TEXT NOT NULL DEFAULT '[]',
  tree_sha TEXT NOT NULL,
  patch_id TEXT,
  seq_order INTEGER NOT NULL,
  sector TEXT NOT NULL
    CHECK (sector IN ('code', 'test', 'docs', 'config', 'infra', 'generated')),
  primary_module_id TEXT REFERENCES module_node(module_id) ON DELETE SET NULL,
  author_name TEXT NOT NULL DEFAULT '',
  author_email TEXT NOT NULL DEFAULT '',
  pr_number INTEGER,
  trailers_json TEXT NOT NULL DEFAULT '{}',
  attribution_method TEXT NOT NULL DEFAULT 'external_git',
  attributed_harness TEXT NOT NULL DEFAULT 'external_git',
  attributed_run_id TEXT REFERENCES execution_run(run_id) ON DELETE SET NULL,
  file_count INTEGER NOT NULL DEFAULT 0,
  additions INTEGER NOT NULL DEFAULT 0,
  deletions INTEGER NOT NULL DEFAULT 0,
  paths_json TEXT NOT NULL DEFAULT '[]',
  summary TEXT NOT NULL DEFAULT '',
  is_reachable INTEGER NOT NULL DEFAULT 1 CHECK (is_reachable IN (0, 1)),
  superseded_by_sha TEXT,
  authored_at INTEGER NOT NULL DEFAULT 0,
  committed_at INTEGER NOT NULL,
  indexed_at INTEGER NOT NULL DEFAULT 0,
  cycle_duration_ms INTEGER NOT NULL DEFAULT 0,
  UNIQUE (project_id, commit_sha)
);
CREATE INDEX IF NOT EXISTS idx_commit_batch_project_order
  ON commit_batch(project_id, seq_order DESC);
CREATE INDEX IF NOT EXISTS idx_commit_batch_project_time
  ON commit_batch(project_id, committed_at DESC);
CREATE INDEX IF NOT EXISTS idx_commit_batch_workstream
  ON commit_batch(workstream_id, committed_at DESC);
CREATE INDEX IF NOT EXISTS idx_commit_batch_patch_id
  ON commit_batch(project_id, patch_id) WHERE patch_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_commit_batch_run
  ON commit_batch(attributed_run_id) WHERE attributed_run_id IS NOT NULL;

-- 13. git_file_event (Layer 0)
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
  indexed_at INTEGER NOT NULL DEFAULT 0,
  churn_interval_ms INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, rel_path, commit_sha)
);
CREATE INDEX IF NOT EXISTS idx_git_file_event_path_time
  ON git_file_event(project_id, rel_path, committed_at DESC);
CREATE INDEX IF NOT EXISTS idx_git_file_event_commit
  ON git_file_event(project_id, commit_sha);

-- 14. working_tree_delta (Layer 0)
CREATE TABLE IF NOT EXISTS working_tree_delta (
  worktree_id TEXT NOT NULL REFERENCES worktree(worktree_id) ON DELETE CASCADE,
  rel_path TEXT NOT NULL,
  base_head_sha TEXT,
  op TEXT NOT NULL,
  sector TEXT NOT NULL
    CHECK (sector IN ('code', 'test', 'docs', 'config', 'infra', 'generated')),
  module_id TEXT REFERENCES module_node(module_id) ON DELETE SET NULL,
  workstream_id TEXT REFERENCES workstream(workstream_id) ON DELETE SET NULL,
  workflow_loop_id TEXT REFERENCES workflow_loop(workflow_loop_id) ON DELETE SET NULL,
  materiality TEXT NOT NULL
    CHECK (materiality IN ('material', 'context', 'noise', 'blocked')),
  attribution_kind TEXT NOT NULL DEFAULT 'unknown',
  attributing_run_id TEXT REFERENCES execution_run(run_id) ON DELETE SET NULL,
  content_sha256 TEXT,
  first_dirty_at INTEGER NOT NULL DEFAULT 0,
  cleared_at INTEGER,
  dirty_duration_ms INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (worktree_id, rel_path)
);
CREATE INDEX IF NOT EXISTS idx_working_tree_delta_materiality
  ON working_tree_delta(worktree_id, materiality, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_working_tree_delta_updated
  ON working_tree_delta(worktree_id, updated_at DESC);

-- 15. turn_anchor (Layer 2)
CREATE TABLE IF NOT EXISTS turn_anchor (
  turn_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES execution_run(run_id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  workflow_loop_id TEXT REFERENCES workflow_loop(workflow_loop_id) ON DELETE SET NULL,
  turn_seq INTEGER NOT NULL,
  pivot_kind TEXT NOT NULL DEFAULT 'initial'
    CHECK (pivot_kind IN ('initial', 'refine', 'pivot', 'reject', 'approve', 'steer')),
  intent_class TEXT NOT NULL DEFAULT 'continuation'
    CHECK (intent_class IN ('new_capability', 'architecture_redesign', 'bug_fix', 'bug_triage', 'deep_debug', 'spec_slicing', 'slice_implementation', 'audit_review', 'refactor', 'verification_gate', 'atomic_commit_closure', 'uat_acceptance', 'doc_alignment', 'onboarding', 'continuation')),
  intent_summary TEXT NOT NULL DEFAULT '',
  rejected_claims_json TEXT NOT NULL DEFAULT '[]',
  attachment_refs_json TEXT NOT NULL DEFAULT '[]',
  assistant_outcome_summary TEXT NOT NULL DEFAULT '',
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  UNIQUE (run_id, turn_seq)
);
CREATE INDEX IF NOT EXISTS idx_turn_anchor_run_seq
  ON turn_anchor(run_id, turn_seq);
CREATE INDEX IF NOT EXISTS idx_turn_anchor_pivot
  ON turn_anchor(project_id, pivot_kind, started_at DESC);

-- 16. task_dispatch (Layer 2)
CREATE TABLE IF NOT EXISTS task_dispatch (
  dispatch_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  parent_run_id TEXT NOT NULL REFERENCES execution_run(run_id) ON DELETE CASCADE,
  turn_seq INTEGER NOT NULL,
  child_run_id TEXT REFERENCES execution_run(run_id) ON DELETE SET NULL,
  workflow_loop_id TEXT REFERENCES workflow_loop(workflow_loop_id) ON DELETE SET NULL,
  role TEXT NOT NULL DEFAULT 'executor',
  model_ref TEXT,
  task_title TEXT NOT NULL DEFAULT '',
  task_prompt_anchor TEXT NOT NULL DEFAULT '',
  scope_paths_json TEXT NOT NULL DEFAULT '[]',
  reported_outcome TEXT NOT NULL DEFAULT 'pending',
  verified_outcome TEXT NOT NULL DEFAULT 'unverified',
  commit_shas_json TEXT NOT NULL DEFAULT '[]',
  deliverable_card_path TEXT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_task_dispatch_parent
  ON task_dispatch(parent_run_id, turn_seq);
CREATE INDEX IF NOT EXISTS idx_task_dispatch_loop
  ON task_dispatch(workflow_loop_id, started_at);
CREATE INDEX IF NOT EXISTS idx_task_dispatch_child
  ON task_dispatch(child_run_id) WHERE child_run_id IS NOT NULL;

-- 17. compaction_epoch (Layer 2)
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
  content_fingerprint TEXT NOT NULL DEFAULT '',
  started_at INTEGER NOT NULL DEFAULT 0,
  ended_at INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  UNIQUE (run_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_compaction_epoch_project
  ON compaction_epoch(project_id, ended_at DESC);

-- 18. handoff_bundle (Layer 2)
CREATE TABLE IF NOT EXISTS handoff_bundle (
  handoff_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  workstream_id TEXT NOT NULL REFERENCES workstream(workstream_id) ON DELETE CASCADE,
  source_run_id TEXT REFERENCES execution_run(run_id) ON DELETE SET NULL,
  target_run_id TEXT REFERENCES execution_run(run_id) ON DELETE SET NULL,
  source_loop_id TEXT REFERENCES workflow_loop(workflow_loop_id) ON DELETE SET NULL,
  target_loop_id TEXT REFERENCES workflow_loop(workflow_loop_id) ON DELETE SET NULL,
  trigger_signal TEXT NOT NULL,
  stage_from TEXT NOT NULL,
  stage_to TEXT NOT NULL,
  delivery_status TEXT NOT NULL DEFAULT 'prepared'
    CHECK (delivery_status IN ('prepared', 'dispatched', 'bound', 'expired', 'cancelled')),
  manifest_path TEXT NOT NULL,
  attachments_json TEXT NOT NULL DEFAULT '[]',
  git_head_sha TEXT NOT NULL,
  dirty_tree_digest TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  bound_at INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_handoff_bundle_workstream
  ON handoff_bundle(workstream_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_handoff_bundle_project
  ON handoff_bundle(project_id, created_at DESC);

-- 19. verification_receipt (Layer 3)
CREATE TABLE IF NOT EXISTS verification_receipt (
  receipt_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  workstream_id TEXT REFERENCES workstream(workstream_id) ON DELETE SET NULL,
  workflow_loop_id TEXT REFERENCES workflow_loop(workflow_loop_id) ON DELETE SET NULL,
  run_id TEXT REFERENCES execution_run(run_id) ON DELETE SET NULL,
  module_id TEXT REFERENCES module_node(module_id) ON DELETE SET NULL,
  command TEXT NOT NULL,
  exit_code INTEGER NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('pass', 'fail', 'timeout', 'cancelled')),
  origin TEXT NOT NULL DEFAULT 'cli' CHECK (origin IN ('observed_tool', 'cli', 'hook', 'ci')),
  receipt_scope TEXT NOT NULL DEFAULT 'targeted_test'
    CHECK (receipt_scope IN ('full_gate', 'suite_test', 'targeted_test', 'typecheck', 'lint', 'build')),
  capture_timing TEXT NOT NULL DEFAULT 'synchronous'
    CHECK (capture_timing IN ('synchronous', 'polled_log')),
  freshness_state TEXT NOT NULL DEFAULT 'current'
    CHECK (freshness_state IN ('current', 'stale_by_commit', 'stale_by_edit', 'missing')),
  git_head_sha TEXT NOT NULL,
  dirty_tree_digest TEXT NOT NULL,
  covered_paths_sha256_json TEXT NOT NULL DEFAULT '{}',
  error_sig_normalized TEXT,
  output_excerpt TEXT NOT NULL DEFAULT '',
  started_at INTEGER NOT NULL DEFAULT 0,
  completed_at INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  is_stale INTEGER NOT NULL DEFAULT 0 CHECK (is_stale IN (0, 1))
);
CREATE INDEX IF NOT EXISTS idx_verification_receipt_lanes
  ON verification_receipt(project_id, receipt_scope, freshness_state, completed_at DESC);
CREATE INDEX IF NOT EXISTS idx_verification_receipt_project_time
  ON verification_receipt(project_id, completed_at DESC);
CREATE INDEX IF NOT EXISTS idx_verification_receipt_cmd
  ON verification_receipt(project_id, command, is_stale, completed_at DESC);

-- 20. learned_pattern (Layer 3)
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
  first_seen_at INTEGER NOT NULL DEFAULT 0,
  last_seen_at INTEGER NOT NULL,
  valid_from INTEGER NOT NULL DEFAULT 0,
  valid_to INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_learned_pattern_module_active
  ON learned_pattern(project_id, module_id, valid_to, occurrences DESC);
CREATE INDEX IF NOT EXISTS idx_learned_pattern_project_sig
  ON learned_pattern(project_id, normalized_sig);
CREATE INDEX IF NOT EXISTS idx_learned_pattern_project_seen
  ON learned_pattern(project_id, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_learned_pattern_occ
  ON learned_pattern(project_id, occurrences DESC, last_seen_at DESC);

-- 21. retrospective_note (Layer 3)
-- kind = 'decision' uses dec_* IDs (projected 1:1 to/from --portable .hivemind/decisions.jsonl)
-- kind = 'retrospective' uses retro_* IDs
CREATE TABLE IF NOT EXISTS retrospective_note (
  retro_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  workflow_loop_id TEXT REFERENCES workflow_loop(workflow_loop_id) ON DELETE SET NULL,
  superseded_by_id TEXT REFERENCES retrospective_note(retro_id) ON DELETE SET NULL,
  kind TEXT NOT NULL DEFAULT 'retrospective'
    CHECK (kind IN ('decision', 'retrospective')),
  scope TEXT NOT NULL CHECK (scope IN ('project', 'module', 'harness', 'loop')),
  target_ref TEXT NOT NULL,
  category TEXT NOT NULL,
  summary TEXT NOT NULL,
  evidence_ref TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'promoted', 'superseded', 'obsolete')),
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  valid_from INTEGER NOT NULL DEFAULT 0,
  valid_to INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_retrospective_note_active
  ON retrospective_note(project_id, kind, status, valid_to);
CREATE INDEX IF NOT EXISTS idx_retrospective_note_project_kind
  ON retrospective_note(project_id, kind, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_retrospective_note_updated
  ON retrospective_note(project_id, updated_at DESC);

-- 22. ecosystem_edge (Cross-Layer Temporal KG & Dual Tunnels)
CREATE TABLE IF NOT EXISTS ecosystem_edge (
  edge_id TEXT PRIMARY KEY,
  src_id TEXT NOT NULL,
  dst_id TEXT NOT NULL,
  src_kind TEXT NOT NULL DEFAULT 'unknown',
  dst_kind TEXT NOT NULL DEFAULT 'unknown',
  edge_kind TEXT NOT NULL,
  src_project_id TEXT REFERENCES project(project_id) ON DELETE CASCADE,
  dst_project_id TEXT REFERENCES project(project_id) ON DELETE CASCADE,
  is_tunnel INTEGER NOT NULL DEFAULT 0 CHECK (is_tunnel IN (0, 1)),
  weight REAL NOT NULL DEFAULT 1.0,
  confidence REAL NOT NULL DEFAULT 1.0,
  evidence_ref TEXT,
  superseded_by_id TEXT REFERENCES ecosystem_edge(edge_id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  valid_from INTEGER NOT NULL DEFAULT 0,
  valid_to INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  UNIQUE (src_id, dst_id, edge_kind, valid_from)
);
CREATE INDEX IF NOT EXISTS idx_ecosystem_edge_dst
  ON ecosystem_edge(dst_id, valid_to, edge_kind);
CREATE INDEX IF NOT EXISTS idx_ecosystem_edge_src
  ON ecosystem_edge(src_id, valid_to, edge_kind);
CREATE INDEX IF NOT EXISTS idx_ecosystem_edge_tunnel_src
  ON ecosystem_edge(is_tunnel, src_project_id, valid_to, weight DESC);
CREATE INDEX IF NOT EXISTS idx_ecosystem_edge_tunnel_dst
  ON ecosystem_edge(is_tunnel, dst_project_id, valid_to, weight DESC);
CREATE INDEX IF NOT EXISTS idx_ecosystem_edge_tunnel_pair
  ON ecosystem_edge(is_tunnel, src_project_id, dst_project_id, valid_to, weight DESC);
CREATE INDEX IF NOT EXISTS idx_ecosystem_edge_proj
  ON ecosystem_edge(src_project_id, dst_project_id, valid_to);

-- 23. classification_tag (Cross-Layer Normalized Multi-Valued Facet Index)
CREATE TABLE IF NOT EXISTS classification_tag (
  project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
  entity_kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  tag_namespace TEXT NOT NULL
    CHECK (tag_namespace IN ('github_label', 'triage_role', 'actor_role', 'skill', 'loop_tag', 'domain_facet')),
  tag_value TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'frontmatter',
  applied_at INTEGER NOT NULL,
  valid_to INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (entity_kind, entity_id, tag_namespace, tag_value, applied_at)
);
CREATE INDEX IF NOT EXISTS idx_classification_tag_facet
  ON classification_tag(project_id, tag_namespace, tag_value, valid_to, applied_at DESC);
CREATE INDEX IF NOT EXISTS idx_classification_tag_entity
  ON classification_tag(entity_kind, entity_id, valid_to);

-- 24. hivemind_fts (Memory — FTS5 Virtual Table)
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

### Authoritative DDL (`~/.hivemind/vectors.sqlite` — 25th canonical object `memory_chunk`)

```sql
-- 25. memory_chunk (Memory Palace — quantized Int8 semantic vectors)
CREATE TABLE IF NOT EXISTS memory_chunk (
  chunk_id TEXT PRIMARY KEY,
  parent_chunk_id TEXT REFERENCES memory_chunk(chunk_id) ON DELETE SET NULL,
  wing_project_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  hall TEXT NOT NULL
    CHECK (hall IN ('code_contracts', 'living_artifacts', 'glossary_terms', 'loops_gates', 'turns_intents', 'deliverables', 'commits_trailers', 'decisions_patterns')),
  entity_kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  chunk_seq INTEGER NOT NULL DEFAULT 0,
  text_body TEXT NOT NULL DEFAULT '',
  vec BLOB,
  scale REAL NOT NULL DEFAULT 1.0,
  embed_model TEXT,
  embed_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (embed_status IN ('pending', 'ready', 'failed')),
  content_fingerprint TEXT NOT NULL,
  staleness_verdict TEXT NOT NULL DEFAULT 'VALID'
    CHECK (staleness_verdict IN ('VALID', 'BEHIND_CLEAN', 'PARTIAL_DRIFT', 'PRECEDENT_INVALIDATED', 'SUPERSEDED')),
  conflict_state TEXT NOT NULL DEFAULT 'NONE'
    CHECK (conflict_state IN ('NONE', 'CONCURRENT_WRITER_OVERLAP', 'ARTIFACT_CODE_CONTRADICTION', 'DECISION_CONTRADICTION', 'GATE_REGRESSION')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  embedded_at INTEGER,
  embed_duration_ms INTEGER NOT NULL DEFAULT 0,
  valid_from INTEGER NOT NULL,
  valid_to INTEGER,
  UNIQUE (entity_kind, entity_id, chunk_seq)
);
CREATE INDEX IF NOT EXISTS idx_memory_chunk_room
  ON memory_chunk(wing_project_id, valid_to, room_id, hall);
CREATE INDEX IF NOT EXISTS idx_memory_chunk_wing
  ON memory_chunk(wing_project_id, valid_to, hall);
CREATE INDEX IF NOT EXISTS idx_memory_chunk_hall
  ON memory_chunk(valid_to, hall, wing_project_id);
CREATE INDEX IF NOT EXISTS idx_memory_chunk_embed
  ON memory_chunk(embed_status, updated_at) WHERE embed_status = 'pending';
CREATE INDEX IF NOT EXISTS idx_memory_chunk_entity
  ON memory_chunk(entity_kind, entity_id, chunk_seq);
```

- **Strict Vector-Space Isolation & Upgrade Re-Queue (`vectors.sqlite`, `REQ-E4-08`, `REQ-E4-14`, `ADR-014`):**
  - Canonical `embed_model` IDs: `onnx:all-MiniLM-L6-v2-int8` (`theta_vec = 0.25`), `ollama:<model>` (`theta_vec = 0.25`), and deterministic zero-dep **`fallback:local-dense-384`** (384-dim signed random-projection / char-3-gram+token hash int8 vectorization with calibrated relevance floor **`theta_vec_fallback = 0.20`**, guaranteeing `with_vec > 0` out of the box offline).
  - `searchVectorPalaceExact` MUST filter **`+embed_model = ?`** (matching the active query embedder ID; unary `+` preserves `idx_memory_chunk_wing` / `idx_memory_chunk_room` index selection so fallback and ONNX/Ollama vector spaces are NEVER dot-producted together).
  - Whenever the active embedder changes or upgrades (e.g., `POST /api/models/prefetch` or runtime tier promotion), the daemon MUST execute `UPDATE memory_chunk SET embed_status = 'pending' WHERE embed_model IS NULL OR embed_model != ?` and run batched re-embedding so fallback vectors upgrade cleanly without deadlock.

### Opt-in `--portable` sync & Secret/PII scrubber contract (`REQ-E3-04`)

- Disabled by default (zero files written inside any Git repository).
- When opted in via `hivemind init --portable`, `src/git-intel/lib/portable.ts` maintains `<repo>/.hivemind/{map.md, decisions.jsonl, patterns.jsonl}` with `.gitattributes` `merge=union` and standard Git trailers (`Work-Unit:`, `Harness:`, `Verified-By:`).
- Every outbound record passes through the fail-closed pure scrubber in `src/core/index.ts` before disk writes, redacting credentials, private keys, JWTs, `.env` secret pairs, home prefixes, emails, and high-entropy unassigned strings while exempting valid 40-char Git SHAs, valid 64-char SHA-256 checksum fields (`content_sha256`, `dirty_tree_digest`, `covered_paths_sha256_json`), and the 8 canonical ID prefixes.

---

## 3. Loopback HTTP, `/mcp`, `/api/*`, `/hooks/*`, SSE, `hivemind` CLI & Electron `main(ctx)` `Ipc` contracts

### 3.1 Single-instance daemon security & lifecycle (`src/daemon/index.ts`)

| Mechanism | Contract |
|---|---|
| **Bind & lock custody** | Single instance via `~/.hivemind/daemon.lock` (`0600`). Binds strictly `127.0.0.1:<port>` (never `0.0.0.0` or non-loopback). Writes `{ pid, host, port, token_file, version, api_version: 2, capabilities, started_at }` atomically via temp-file-and-rename to `~/.hivemind/daemon.json` (`0600`) **before** attaching synchronous multi-repo Git watchers so `GET /health` responds in `< 200 ms`. |
| **Crash & stale-version recovery** | On startup (`daemon start`, `init`, `mcp-stdio`, Desktop boot/[Start Daemon]), reclaim stale `daemon.lock`/`daemon.json` when `process.kill(pid, 0)` throws `ESRCH` or `< 100 ms` `GET /health` fails; recycle live daemons reporting missing/`api_version < 2` via PID-verified `SIGTERM` + bounded exit wait (capped at 1 recycle attempt per startup/call). |
| **Auth & DNS-rebinding defense** | Every route except `GET /health` requires `Authorization: Bearer <token>` matching `~/.hivemind/token` (`0600`, 32-byte hex) via `crypto.timingSafeEqual` (HTTP `401` otherwise). Reject query-parameter tokens (`?token=`). Validate `Host` strictly against `127.0.0.1[:<port>]` or `localhost[:<port>]` (HTTP `403` otherwise). Never emit `Access-Control-Allow-Origin: *`. |
| **Background ingestion** | Deferred post-listen passive `.git/{HEAD, logs/HEAD, refs/**, worktrees/*/HEAD, index}` watch (`500 ms` debounce; zero `core.hooksPath` mutation) + immediate non-blocking startup `pollObserversNow()` + recency-ordered pre-cap filtered `poller-autoreg.ts` (filtering `.hivemind-extracted`, `.desk-gate*`, `/tmp`, `/var/folders`, OpenCode worktrees before 64-cap + Git-root walk-up) via `src/observers/lib/readonly-sqlite.ts` (`Adaptive Read-Only Opener` via `pathToFileURL`). |

### 3.2 HTTP endpoints (`127.0.0.1:<port>`)

| Method & Path | Auth | Behavior & Response |
|---|---|---|
| `GET /health` | None (strict `Host` `403`) | `{ ok: true, pid, version, api_version: 2, capabilities: ["trajectory_v1", "recent_sessions_v1", "slim_hub_v2", "models_prefetch_v1", "setup_v2"], projects, uptime_ms }` (`< 5 ms`; used by crash-recovery, stale-daemon recycling, and Steward liveness guard). |
| `POST /mcp` | Bearer `401` | JSON-RPC 2.0 Streamable HTTP MCP serving `tools/list` (strict `4` tools, **zero `eager: true` / `antigravity/alwaysLoad`** flags, plain-NL descriptions) and `tools/call` for `hivemind_orient` (`<= 500` tok main / `<= 450` tok subagent, single non-duplicated budget), `hivemind_search` (`<= 800` tok, strict `repo` Wing filter, zero `results === hits` duplication, batched `lookupGraphNodesLiteFromDb` `< 50 ms`), `hivemind_traverse` (`<= 800` tok, `mode: "impact"|"lineage"|"artifacts"|"loops"|"tunnels"`, FTS5 `AND -> OR` fallback before seed expansion, full CLI `impact` parity), and `hivemind_record` (`<= 300` tok ack, exact schema parity on `scope: "loop"`, `loop_gate.gate_status`, `workstream_reassign.to_workstream_id`, `workflow_init.target_modules`). Enforces fail-closed **`X-Hivemind-Repo`** absolute-path header resolution whenever a relative `repo` path (e.g. `"."`) is passed over HTTP `/mcp`, `/api/search`, or `/api/warmup` (`src/daemon/lib/repo-resolution.ts`). Loud `JSON-RPC -32602` on unknown tool/args or hallucinated paths/SHAs. |
| `GET /api/projects` | Bearer `401` | Multi-project hub summary across all registered repos (`head_sha`, truthful active run counts, material vs noise delta counts, latest-per-scope receipt status). |
| `GET /api/projects/:id/sessions/:sessionId/trajectory` | Bearer `401` | Active-session-bound `SessionTrajectory` (`< 50 KB`, `< 20 ms` p95): resolves native OpenCode run OR Steward-bridged Antigravity/Devin run via `foreign_run_link`, returning compact header + one status badge, default-collapsed `TurnAnchor` / nested `WorkflowLoop` / nested `TaskDispatch` subagent I/O (backed zero-DDL by `turn_anchor(run_id = child_run_id, turn_seq = 1)` with deliverables-contained `safe-read.ts` `deliverable_card_path`/`hivemind_fts` fallback while root aggregators filter `execution_run.depth = 0`) / linked commits & files, and collapsed **Related Cross-Harness Activity** (`edited_same_files`, `foreign_bridge`, `shared_artifact`, `same_branch`). Whenever `sessionId` is empty, brand-new, unobserved in `execution_run`, or has zero observed activity under the unified 5-signal **`hasObservedSessionActivity`** predicate (`turnCount`, `commitCount`, `subagentCount`, `touchedFileCount`, `hasRunReceipt`), MUST return **`HTTP 200`** `{ ok: true, state: "blank", project_id, session_id, trajectory: null, pulse, recent_sessions, canvas }` (never `404`; reserve `HTTP 404` strictly for unknown `projectId`). |
| `GET /api/projects/:id/sessions/recent` | Bearer `401` | Searchable, 4-layer categorized top-level `RecentHumanSessionSummary[]` (strictly excluding subagent runs, prompt-noise slugs, and 0-activity sessions via `hasObservedSessionActivity`) for blank sessions in `1:Trajectory` and `2:Map`. |
| `GET /api/projects/:id/hub` | Bearer `401` | Slimmed project pulse & `ComposerPill` state (`projects`, `project`, `worktrees`, `material_deltas`, `patterns`, `active_staleness`, `receipt_health`, `active_count`, `closeout_gate`, `setup` — dropping unrendered `work_units`/`notes`/`modules`/`docs` bloat; `ComposerPill` binds explicitly to active `SessionTrajectory` + slim `/hub`). |
| `POST /api/models/prefetch` | Bearer `401` | Triggers non-blocking local ONNX model prefetch (`Xenova/all-MiniLM-L6-v2` `q8` into `~/.hivemind/models/`), clears cached fallback embedder state, executes `UPDATE memory_chunk SET embed_status = 'pending' WHERE embed_model IS NULL OR embed_model != ?`, and triggers time-sliced batched re-embedding so `with_vec > 0` upgrades cleanly from `fallback:local-dense-384` to `onnx:all-MiniLM-L6-v2-int8`. |
| `POST /api/projects/:id/init` | Bearer `401` | Triggers deterministic Stage A init (`< 5 s` on 500k LOC) and emits SSE refresh. |
| `POST /api/projects/:id/handoffs/stage` | Bearer `401` | Materializes durable secret-scrubbed raw-Markdown `HandoffBundle` (`MANIFEST.md` + SHA-256 `attachments/` with `.env`/`mcp_config.json`/key denylist & UTF-8 non-NUL binary scrubbing), honoring `create_successor_run` and automatically resolving/synthesizing an active `workstream` on 0-workstream repos (zero HTTP 500!). |
| `POST /hooks/{claude,cursor,codex}` | Bearer `401` | Validates official Tier-2 hook payloads, updates `execution_run`/`turn_anchor`/`task_dispatch`/`working_tree_delta`/`verification_receipt`, returns `400` on malformed payload without crashing sibling observers. |
| `GET /events` | Bearer `401` (`fetch`-based SSE only) | Bounded Server-Sent Events stream (`cache-control: no-store, no-transform`, `x-accel-buffering: no`, `20 s` `: ping\n\n` heartbeat, bounded per-subscriber queue dropping oldest overflow cleanly with resync flag, per-event encode isolation). |

### 3.3 `hivemind` CLI binary contract (`src/cli/index.ts`)

Exposed via `package.json` `"bin": { "hivemind": "bin/hivemind.mjs", "hivemind-substrate": "bin/install.mjs" }`:

- **Project & ingestion:** `hivemind init --repo <path> [--portable] [--json]`, `hivemind rebuild [--repo <path>] [--json]`, `hivemind ingest-map --repo <path> --stdin` (Git-validated Stage B enrichment; rejects hallucinated paths/SHAs loudly), `hivemind doctor [--strict] [--fix] [--json]` (honest user-friendly health: daemon liveness, global wiring, embedder/vector readiness, DB integrity, orphan cleanup).
- **Universal agent/operator queries:** `hivemind orient`, `hivemind search`, `hivemind traverse`, `hivemind impact`, `hivemind record` (1:1 unified parity with the 4 `/mcp` tools — zero 400-LOC drifted offline copy!).
- **Receipts, hooks & bridges:** `hivemind run -- <cmd>` (streams command stdout/stderr cleanly, preserves child flags such as `hivemind run bun --version`, Parallel Method 1 `O(dirty)` `--no-renames` receipt capture + auto-invalidation + bounded `LearnedPattern` synthesis), `hivemind mcp-stdio` (stdin/stdout JSON-RPC bridge to loopback daemon resolving relative `repo: "."` from client CWD + project names, auto-starting daemon if stopped, emitting `claude-agent-acp`-compatible entries omitting `"type"`, zero `eager: true`), `hivemind daemon {start,stop,status}`, `hivemind hook <antigravity|claude|cursor|codex>` (reads live E4 orient schema with zero `- Commit undefined: undefined`), `hivemind setup [--global | --project <dir>] [--check]` (**defaults to `--global`**, never polluting git repos by default; `bin/install.mjs` supports `--skip-opencode`), `hivemind setup-skills [--global | --project <dir>] [--check]`, `hivemind models prefetch`.

### 3.4 OpenCode server plugin & Desktop Electron `main(ctx)` `Ipc` contracts (`src/surfaces/`)

1. **Thin cache-safe OpenCode server plugin (`src/surfaces/opencode.ts` -> `dist/session-archive.ts`):**
   - Imports **only** `src/core/index.ts`, `src/daemon/client.ts`, and statement-level `import type` from `@opencode/*`.
   - Registers loopback HTTP MCP natively via verified `ctx.mcp.transform` (passing `X-Hivemind-Repo: projectRoot` for fail-closed relative `repo` resolution) + async `ctx.mcp.reload()` (retiring duplicate `ctx.tool.transform` custom tools; zero `eager: true`). `src/daemon/client.ts` discovers validated `hivemind-substrate` roots from `~/.config/opencode/opencode.json{,c}` (for single-file `dist/session-archive.ts` auto-start) and recycles stale `api_version < 2` daemons cleanly.
   - Passively registers `ctx.location.{worktree,directory}` out-of-repo against the daemon on `setup(ctx)` / daemon ready (deduplicated, non-blocking, idempotent no-op if already registered or non-Git) regardless of whether the session uses a native or `STEWARD_OWNED_PROVIDERS` model.
   - Retains `STEWARD_OWNED_PROVIDERS` KV-prefix safety (deferring onboarding while `providerID` is unresolved, re-checking `session.get` on model switches, invalidating warmup generation & clearing publisher cache on Steward transition), `shouldYieldCompaction` (yield whenever `compaction` `event.result !== undefined`, restoring compaction pitfalls), fixes `sessionLookedUp` provider-resolution race and cold orient timeout, and delivers cache-safe `L0/L1` warm-up via `ctx.session.instructions?.entry?.put` (`2.4.4`) with `ctx.session.synthetic` (`resume: false`, `metadata: { source: "hivemind_warmup" }`) fallback.
   - Zero `event.messages` mutations, zero `event.system[0]` mutations, zero `WorkingSetValve`, zero `bun:sqlite`.
2. **OpenCode Desktop Control Center (`src/surfaces/gui.tsx` -> `dist/gui-experimental.cjs`):**
   - Exports `Plugin.define({ main(ctx), setup(ctx) })` compiled as one CJS chunk via Babel filter `/[\\/]src[\\/]surfaces[\\/](?:gui\.tsx|lib[\\/]gui[\\/].*\.tsx)$/` with `"effect": "4.1.0"` externalized via `pluginSharedModules`.
   - Defines `DaemonIpc = Ipc.define({ id: "hivemind-substrate.daemon.v2", state, methods, events })` in `src/surfaces/lib/gui/ipc-contract.ts` (`ADR-014` `D-14.6` — versioned `.v2` channel defeats OpenCode Desktop `v2.4.5` `IpcClient` hot-reload cache):
     - `state`: daemon status (`running | stopped | reconnecting | error`), registered project pulse (`repoCount`, `runningCount`, `attentionCount`).
     - `methods` (**exact `13` live zero-orphan methods — deleting `queryGraph`, `evaluateAutoSplit`, AND `getOrientChip`**): `getHub` (`ProjectRefInputSchema` with additive optional `openDirectories?: readonly string[]`; `gui.tsx` shared slim pulse -> `ComposerPill`, `MultiProjectHubDialog`, header), `getSessionTrajectory` (`1:Trajectory`, `2:Map`, `ComposerPill`), `getRecentHumanSessions` (optional `directory?: string | null`; `1:Trajectory` & `2:Map` blank-session 4-layer search/filter), `getSetupReadiness` (`3:Setup`), `runStageAInit` (auto-starts/recycles daemon first; `MultiProjectHubDialog` & `3:Setup`), `runImpactedTests` (`1:Trajectory` compact `[Run Checks]` verification button), `stageHandoffPacket` (`ComposerPill`), `reassignWorkstream` (`1:Trajectory` header when `assignment_state === "ambiguous"`), `installSkills` (`3:Setup`), `wireHarnesses` (`3:Setup`), `prefetchModels` (`3:Setup` `[Prefetch Models]`), `getEcosystemDiagnostics` (`3:Setup` collapsed Doctor drawer), `startDaemon` (`TitlebarItem`, `Slot["window.bottom"]`, `MultiProjectHubDialog`, `3:Setup`). *(Internal `main-bridge.ts` `refreshCounts()` remains private, not an exposed IPC method.)*
     - `events`: `hubUpdated` (forwarded from daemon `GET /events` `fetch`-based Bearer SSE stream; consumed via one deduplicated reactive subscription in `gui.tsx`, eliminating the 4× `/hub` storm).
   - **`main(ctx)` (Electron main process):** Loads `node:fs`, `node:os`, `node:path`, and `node:child_process` strictly via lazy `require("node:*")` inside `main(ctx)` (never top-level imports), resolves validated `hivemind-substrate` roots from `~/.config/opencode/opencode.json{,c}` (strict `realpathSync` + `package.json` verification, zero `launcher.json`) when Electron's 3-arg sandbox leaves `moduleDir === undefined`, launches CLI directly via expanded-PATH `bunAbs` with bounded scrubbed stderr capture (`<= 4 KB`), verifies `api_version >= 2` on `GET /health` (recycling stale `api_version < 2` daemons once via verified PID `SIGTERM`), attempts one non-blocking daemon auto-start on boot and inside `runStageAInit` (`10_000 ms` timeout), passively registers valid Git directories passed in `openDirectories`, and registers `ctx.provide(DaemonIpc, impl)`.
   - **`setup(ctx)` (Renderer window at `oc://renderer`, strictly synchronous):** Calls `ctx.main(DaemonIpc)` (zero `node:*`, zero `electron`, zero bearer token in renderer), collects live open OpenCode sidebar project directories from `ctx.servers.get(id)?.data.project.list()` (`.canonical`, `.sandboxes`) + `ctx.sessions.*` for `getHub({ openDirectories })`, mounts global `TitlebarItem` + collapsible `Slot["window.bottom"]` + truthful Multi-Project Dialog (`ctx.dialogs.open`, never showing false `Registered Repositories (0)` when stopped/errored and always keeping `Add Repository Folder` visible), and delegates the **3-tab active-session-bound right `Panel(region: "side", width: 480)`** to extracted `src/surfaces/lib/gui/panel-body.tsx` (keeping `gui.tsx` under `450` LOC with unregistered-directory isolation & longest-prefix project matching):
     - **`1:Trajectory`** (default, bound to `MountedSession.id`): compact header + one status badge + conditional `reassignWorkstream` selector (`assignment_state === "ambiguous"`) + conditional `[Run Checks]` (`runImpactedTests`), default-collapsed turn/loop/subagent I/O timeline, collapsed related cross-harness runs, blank-session 4-layer Recent Human Sessions picker, and Click-to-`@ Mention` (`screen.composer.attach(ComposerNote)` + `screen.composer.focus()`, raw multi-line `subject`, working across native & Steward providers!).
     - **`2:Map`**: browser-safe interactive SVG/HTML relationship canvas (pan, zoom, fit, `+N` expand/collapse, docked inspector with timeline, I/O messages, files/commits, edges, `@ Mention in Chat`, and `Open Session` via `ctx.tabs.open`).
     - **`3:Setup`**: daemon health, installed/detected harnesses only (uninstalled in collapsed `"Other Harnesses"` drawer), `--global` wiring aligned with `/api/setup`, local vector embedder status + `[Prefetch Models]`, collapsed ACP catalog & honest `doctor` health, and Steward deep-link (`ctx.layout.settings("steward-acp-harnesses")`).
     - Plus Steward-aware quiet `ComposerPill` bound explicitly to active `SessionTrajectory` + slim `/hub` (`project`, `worktrees`, `material_deltas`, `patterns`, `active_staleness`, `receipt_health`, `active_count`, `closeout_gate`, `setup`), with 6-signal Auto-Split + raw-Markdown `HandoffBundle` + verified `PromptInput.FileAttachment[]` + newline-preserving `sanitizeHumanMarkdown()` in `handleContinueHereAttach`.
3. **Steward cross-plugin loopback MCP passthrough (`D5`, deferred — sibling repo remains read-only during `E4.6`):**
   - In `../hivemind-steward-oc-devin-dev/src/opencode/runtime/mcp-bridge-session.ts`, `openRuntimeSessionMcpBridge` may later append Substrate's loopback HTTP `McpServerEntry` independently of subagent-bridge early returns behind a fast PID + `< 100 ms` `GET /health` liveness check. Meanwhile, Click-to-`@ Mention` `ComposerNote` chips (`ADR-014`) work immediately across all Steward-hosted providers with zero edits to the sibling repository.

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

Install `dependency-cruiser@18.9.0` as a `devDependency` in Ticket `E31-01`, add `"lint:boundaries": "node ./node_modules/.bin/depcruise --config .dependency-cruiser.cjs src packages index.ts scripts bin test"` to `package.json`, and chain it into `prepublishOnly` (expanded in `E4.6` hardening `8689c25` to include `scripts` and `bin`, cruising `196` modules / `1,046` dependencies at `ACTIVE_WAVE = 3`).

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
| **3** | **Updated `isGuiFile` & surface isolation** | W2 (`opencode.ts`), W3 (`gui.tsx`) | `isGuiFile(relPath)` matches `src/surfaces/gui*.ts(x)` (including `src/surfaces/gui-bridge.ts`) and `src/surfaces/lib/gui/**`. Forbid `bun:sqlite`, bare/non-lazy Node builtins, `@opentui/*`, `src/{store,git-intel,observers,daemon,cli}/`, `src/core/crypto.ts`, and `src/surfaces/{opencode.ts,lib/opencode/}` in GUI files; forbid `src/surfaces/{gui*.ts(x),lib/gui/}` and `@opencode/*` runtime imports in `src/surfaces/opencode.ts`; ban unexempt non-literal dynamic `import(...)` across both `test/**/*.ts` and `src/**`. |
| **4** | **Strict 3-arg window-sandbox eval + `main(ctx)` Effect 4 `Schema` round-trip (`dist/gui-experimental.cjs`)** | W3, `E4.6` Rev 2.1 | Evaluate `dist/gui-experimental.cjs` inside `new Function("require", "module", "exports", code)` with a strict window `require` providing **only** `pluginSharedModules` + `pluginWindowModules` (zero `require.resolve`, zero `node:path` bypass). Assert zero top-level `require("node:*")`, zero top-level `require("electron")`, zero dynamic `import(...)` syntax, zero executable `__dirname`/host-path/`launcher.json` leaks, single chunk (`outputs.length === 1`), and exported `typeof def.setup === "function"` + `typeof def.main === "function"`. Separately execute `def.main(mockMainCtx)` under the 3-arg sandbox (with `HIVEMIND_NO_AUTOSTART = "1"`) and run real Effect 4 `Schema.encodeUnknownSync` + `Schema.decodeUnknownSync` round-trips across all 13 `DaemonIpc` methods (`id === "hivemind-substrate.daemon.v2"`), state, and events. |
| **5** | **Universal `{ readonly: true }` observer AST guard** | W2 | Extend the TypeScript AST `bun:sqlite` open checker from legacy `src/daemon/adapters/t3code.ts` to **every file in `src/observers/**`** (including `src/observers/lib/readonly-sqlite.ts`): ban dynamic `import`/`require("bun:sqlite")`, require `{ readonly: true }` on every `new Database(...)` / `Database.open(...)`, forbid writable `src/store/index.ts` imports inside external-DB reader helpers, and forbid `encodeURI(` in SQLite URI construction (require `pathToFileURL`). |
| **6** | **Retained `FORBIDDEN_STORE_LITERAL_CHECKS` + scoped Steward OAuth/credential ban** | W1–W3 | Retain all **6** existing regexes (`.claude/projects/.../*.jsonl`, `state.vscdb`, `.codex/*.sqlite`, `.codex/sessions/.../*.jsonl`, `userdata/secrets`, `userdata/clerk`). Add a **path-scoped** Steward credential filesystem ban rejecting disk references to `hivemind-steward-oc-devin/accounts/` outside the `antigravity-acp/` allowlist and on-disk `oauth`/`credentials`/`tokens`/`secrets` files inside Steward account directories, while explicitly permitting OpenCode `kv` logical prefix `"auth-state/"` in `packages/acp-contract/steward-kv.ts` and `src/observers/` (`BR-10`). |
| **7** | **Empty `catch {}` ban on E3 production code** | W1 (scoped) -> W3 (global) | AST-walk all `ts.isCatchClause` nodes across E3 `src/` modules: fail on empty `catch {}` blocks (`clause.block.statements.length === 0`) unless the block carries an explicit `// intentional:` recovery comment on a documented fail-soft seam (e.g., `step_type=23` protobuf fallback). |
| **8** | **Exact 25-object `sqlite_master` check (`23` relational + `hivemind_fts` + `memory_chunk`)** | Global | Initialize temporary `control-plane.sqlite` and `vectors.sqlite` through `src/store/index.ts` and assert `sqlite_master` matches `CANONICAL_E4_CONTROL_PLANE_OBJECTS` (24 objects) and `CANONICAL_E4_VECTOR_OBJECTS` (`memory_chunk`), plus `runEcosystemConnectivityCheck(..., "schema_only")` returns `0` violations. |
| **9** | **Documentation & constant consistency check (`checkE4DocConsistency`)** | Global | Verify locked constants across tracked repo docs (`GLOSSARY.md` purity: `0` file paths/extensions/IDs/CLI flags; active `SPEC.md` `SPEC-E4-01` Rev 2 & `CONTROL-PLANE-BLUEPRINT.md` schema table names match `CANONICAL_E4_SCHEMA_OBJECTS` + `src/store/lib/{ddl,vectors}.ts`; `0` volatile sibling line citations across `ADR-007..014` & blueprint — `adr014` wired live into `test/boundaries.test.ts` in `E46-05`). |
| **10** | **Packaging, snapshot & project-local verifier parity gate** | W1–W3, `E4.6` Rev 2.1 | Verify every target declared in `package.json` `exports`, `bin`, and `files` exists on disk, `dist/session-archive.ts` contains zero non-builtin/daemon/native-engine imports, `tsc -p tsconfig.gui.json --noEmit` is wired into `typecheck` & `prepublishOnly`, `node scripts/local-build.mjs list` exits `0`, and `.agents/skills/verify-hivemind-substrate/SKILL.md` exercises Drives A–D: Drive A (3-arg sandbox `main(ctx)` Effect 4 `Schema` round-trip + unmocked stripped-`PATH` snapshot launcher), Drive B (Phase 0 cold-start `0`-project 75-noise `opencode.db` auto-detection + stopped `runStageAInit` + isolated `/tmp` daemon/CLI/MCP/vectors), Drive C (opt-in read-only live host DB sidecar check), and Drive D (read-only snapshot/`DaemonIpc.id` + live daemon `api_version >= 2` parity). |
