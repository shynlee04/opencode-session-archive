---
id: CONTROL-PLANE-BLUEPRINT
kind: architecture
uri: hm://coding-projects/hivemind-substrate/architecture/CONTROL-PLANE-BLUEPRINT
title: "Epic E2 Control Plane Blueprint — Deep-Module Decomposition, SQLite DDL Delta, Daemon IPC/RPC Contracts & Structural Boundaries"
status: ready_for_ticketing
date: 2026-12-04
spec_ref: .planning/SPEC.md
adrs:
  - ADR-004
  - ADR-005
  - ADR-006
---

# Control Plane Blueprint (`Epic E2`)

Actionable architectural blueprint translating [`SPEC-CTL-01`](../SPEC.md) and [`ADR-004..006`](./ADR-004-hybrid-daemon-and-steward-coplugin-boundary.md) into exact deep-module boundaries (`< 600` LOC target, `< 1,000` hard ceiling), SQLite schema deltas, RPC/daemon IPC contracts, and structural test rules for the next team's `/to-tickets` and E2E TDD execution.

---

## 1. End-to-End 4-Layer Control-Plane Topology (`FF3` Phased Path A)

```text
+---------------------------------------------------------------------------------------------------+
|                                   8 HARNESSES & LIVE REPO SOURCES                                 |
|  Tier 1: OpenCode (opencode.db session_part + kv + hooks) | Steward ACP (devin, antigravity)    |
|          Generic ACP v1/v2 (standardDialect + WireDialect plugins + ACP Registry catalog)         |
|  Tier 2: Claude Code (hooks/SDK) | Codex (app-server/hooks) | Cursor (agent acp/hooks) | T3 DB  |
+-------------------+-----------------------------------+-------------------------------------------+
                    | (Read-only SQLite + Hooks +       | (FS Watcher + Git Hooks +
                    |  ACP / App-Server / SDK Streams)  |  Test Runner Receipts)
                    v                                   v
+---------------------------------------------------------------------------------------------------+
|               SINGLE-WRITER CONTROL PLANE (In-Process Outbox E2.0-E2.4 -> Daemon E2.5)            |
|  CommandHandler (idempotent command_receipt)                                                      |
|     └── 1 SQLite WAL Transaction ──> Projections (L1..L4) + effect_outbox (30s lease recovery)    |
|  EffectWorker (async, outside DB locks; single-writer busy_timeout=5000):                         |
|     • L1: CodeLanguageAnalyzer (Tier 0 Bun.Transpiler -> Tier 1/2 web-tree-sitter/ast-grep/tsgo)  |
|     • L2: GovernanceReadiness + YAML frontmatter + hm:// governance_doc/governance_edge drift     |
|     • L3: resolve-references pin check + kb_error_pattern (failed->repaired->passed receipt)      |
|     • L4: session_part join + src/changes SHA-256 attribution + FTS5 + Float32/sqlite-vec RRF     |
+-------------------+-----------------------------------+-------------------------------------------+
                    | (Strict { readonly: true } SQLite | (Cache-Safe Keyed Instructions /
                    |  + Typed RPC / MCP / Loopback WS) |  Dual-Persona Surfaces)
                    v                                   v
+---------------------------------------------------------------------------------------------------+
|                                  DUAL-PERSONA SURFACES                                            |
|  HUMAN END-USER (Zero Mechanical Leaks):                                                          |
|     • OpenTUI Cockpit (tui.tsx @0.9.12) + Standalone Web/CLI Inspector + GUI Panel                |
|     • 1:Agents | 2:Timeline | 3:Actions (approvals/nudges) | 4:Harnesses (ACP Registry catalog)   |
|     • <=65-char pill | 4-row sidebar | NL intent router (steer/handoff/cancel_and_summarize)     |
|  AGENT / SUBAGENT (Expert Tooling, <=600-800 tok):                                                |
|     • substrate.{intel,trace,recall,resolve,valve,gov} (codemode: true, loud errors)              |
|     • <=180-tok execute.after JIT footer | async <=600-tok instructions.entry ({sessionID,key,val})|
|     • <2 ms in-memory context hook (0 I/O, suffix manifest/signal, skips Steward providers)       |
+---------------------------------------------------------------------------------------------------+
```

---

## 2. Deep-Module `< 600` LOC Decomposition Map (All 9 Monoliths + Pivoted Modules)

Every module below targets `300–600` LOC (strict `< 1,000` LOC hard ceiling) with narrow entry points:

| Frozen Baseline (`LOC`) | Target Deep Modules (`< 600` LOC each) | Public Seam & Responsibility |
|---|---|---|
| `src/viewports/continuity.ts` (`2,267`) | `src/viewports/compaction-packet.ts`<br>`src/viewports/continuity-queries.ts`<br>`src/viewports/provenance-view.ts` | Read-only `< 1,200`-tok compaction continuity packet (yields on `event.result`), default session resolution (no child->root collapse), provenance staleness query (delete dead `LIKE` branch). |
| `src/archive/valve.ts` (`1,955`) | `src/viewports/valve-state.ts`<br>`src/viewports/context-hook.ts`<br>`src/viewports/blob-resolver.ts` | Step-watermark `WorkingSetValve` state, `< 2 ms` provider-scoped `context` hook (skips Steward, zero `system[0]` unshift, retires `KEEP_RESULT` & `persistBlobsToDisk: false`), hard `maxTokens` + `query` `resolveBlob`. |
| `src/honeycomb/ast-skeleton.ts` (`1,915`) | `src/honeycomb/analyzer-contract.ts`<br>`src/honeycomb/ts-bun-analyzer.ts`<br>`src/honeycomb/skeleton-renderer.ts` | `CodeLanguageAnalyzer` interface, Tier-0 `Bun.Transpiler` + lexical extractor (**remove `subDir = "src"` default at `:1275`** for 3-Sector `Planning <-> Code <-> Test` parity including root entrypoints `index.ts`/`tui.tsx` & `test/**`), bounded `[Lstart-Lend]` skeleton & `<= 180`-tok JIT footer renderer (+ Phase `E2.5` `cst-tree-sitter.ts` in daemon). |
| `src/viewports/semantic-digest.ts` (`1,861`) | `src/viewports/digest-incremental.ts`<br>`src/viewports/rrf-recall.ts` | Incremental per-session/per-doc FTS5 updates (retires full `DELETE` rebuilds & hardcoded 2-bug-string regexes), indexes `delegation_turn.response_blob` + L1–L3, 3-way RRF (`k = 60`) with 2-way offline fallback. |
| `src/plugin.ts` (`1,754`) | `src/plugin.ts` (`< 250`)<br>`src/opencode/tool-router.ts`<br>`src/opencode/lifecycle-hooks.ts`<br>`src/opencode/background-worker.ts` | Thin `@opencode/plugin@2.4.4` shell (pre-ticketing sweep already fixed V2 `ctx.event.subscribe({ types: ["session.status", "session.idle"] })` `AsyncIterable` contract), strict `codemode: true` tool router (`substrate.{intel,trace,recall,resolve,valve,gov}`; retires `viewport`/`archive.persist`/`ctx.context-prune`; loud `ValidationError` on unknown actions), scoped `< 2 ms` `context` hook + async `instructions.entry.put({ sessionID, key, value })` on transitions, outbox enqueue (zero `ensureSyncedDb` on reads). |
| `src/archive/normalize.ts` (`1,464`) | `src/spine/part-normalizer.ts`<br>`src/spine/delegation-extractor.ts`<br>`src/spine/blob-sink.ts` | `session_part`-first (`ordinal`-ordered) normalizer, multi-stop `DelegationTurn` + `ReportedOutcome` vs `VerifiedOutcome` classifier, atomic `blobs/<sha256>.txt` & spill/snapshot sinking. |
| `src/archive/index-db.ts` (`1,299`) | `src/honeycomb/schema-ddl.ts`<br>`src/honeycomb/watermark-repo.ts`<br>`src/honeycomb/outbox-repo.ts` | Single-owner DDL + migrations (retiring empty `milestone`/`snapshot_artifact`/`spill_artifact` after verification), monotonic `sync_watermark`, WAL `command_receipt` + `effect_outbox` (`30 s` lease). |
| `src/changes/model.ts` (`1,254`) | `src/changes/changes-types.ts`<br>`src/changes/hash-chain-solver.ts`<br>`src/changes/evidence-classifier.ts` | Canonical `src/changes/` types importing `estimateTokens` from `src/archive/primitives.ts` (delete duplicate at `:251-253`); fix all verified attribution bugs (`host-ledger.ts:651-653` hunk application instead of circular disk hashing; `model.ts:531-545` ledger-backed `--commit` provenance; `model.ts:675-681,696-702` baseline external deletions as `owner_or_external` + `stale`; `model.ts:289` narrow secret globs sparing `src/auth/credentials.ts`; `git.ts:349,496` `@wtName/...` worktree-root resolution; `model.ts:486-487` elevate session-edited Layer-2 `.planning/**` governance files from passive `context` to active `governance`/`material`). |
| `src/cli.ts` (`1,230`) | `src/cli.ts`<br>`src/cli-renderers.ts`<br>`src/daemon/daemon-ctl.ts` | Strict CLI parser (fails loudly on unknown flags; `{ readonly: true }` on all query commands), output formatters, `substrate ui` / `substrate daemon {start,stop,status}` control. |
| `src/tui/*` (`1,526`) & `tui.tsx` (`373`) | `tui.tsx` (`@opentui/solid@0.9.12`)<br>`src/tui/{cockpit-view,agents-tab,timeline-tab,actions-tab,harnesses-tab,sidebar,status,commands}.tsx`<br>`src/control/{cockpit-state,intent-router,handoff}.ts` | Pivoted Dual-Persona Human Coordination Cockpit (zero mechanical leaks, `nativeSceneVerify: true` + `await screen.dispose()`), NL intent router (`steer`, `handoff`, `cancel_and_summarize`, `clarify`), `< 1,200`-tok `HandoffPacket`, single-keystroke actions. |
| **New Control-Plane Modules (`E2.2–E2.5`)** | `@hivemind/acp-contract` (shared zero-runtime-dep contract)<br>`src/registry/acp-registry.ts`<br>`src/governance/{readiness,frontmatter,closeout-gate}.ts`<br>`src/kb/{error-patterns,reference-pins}.ts`<br>`src/daemon/{server,mcp,effect-worker,adapters/}.ts` | Shared zero-runtime-dep `@hivemind/acp-contract` (Registry/Provenance `RegistryHarnessId` + `ArtifactIntegrityVerdict`, Canonical ACP v2/v1 events, declarative `STANDARD`/`DEVIN`/`ANTIGRAVITY_SPELLINGS`, typed Steward `kv` schemas — preserving `DEC-02` Option A disjoint custody across Steward's ~40% load-bearing vs ~60% replaceable codebase); ACP Registry loader (`registry.json` + explicit `quarantine.json` merge + `v1-verified` matrix + 3-state `ArtifactIntegrityVerdict` + client-resolved `RegistryHarnessId` keying + `HarnessProfile` overrides); L2 governance graph & `verifyCloseoutReceipt`; L3 `kb_error_pattern` & `resolve-references` drift; `substrate-daemon` + Tier 1/2 `TrajectoryAdapter`s. |

**Salvaged Unchanged / Lightly Hardened:** `index.ts` (`11`), `src/archive/layout.ts` (`17`), `src/archive/primitives.ts` (`439`), `src/changes/{git,store,trace}.ts` (with `git.ts:349,496` `@wtName/...` worktree-root lookup fix), `src/honeycomb/{cochange,pagerank}.ts` (remove `pathPrefix ?? "src/"` default at `cochange.ts:426` for **3-Sector `Planning <-> Code <-> Test` co-change parity** across `.planning/**`, root entrypoints, `src/**`, and `test/**`; wired into `effect_outbox` + `intel.*`), `src/viewports/brief.ts` (`558`).

---

## 3. SQLite DDL Delta (`.session-archive/index.sqlite` / `substrate.sqlite`)

Single-writer WAL mode (`PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;`); all write transactions MUST open with **`BEGIN IMMEDIATE`** (never deferred `BEGIN`), and during `E2.0–E2.4` (before `E2.5` `substrate-daemon` centralizes writes) cross-process writers acquire `<canonicalRoot>/.session-archive/.writer.lock` with PID/timestamp stale-lease recovery. All readers open `{ readonly: true }`.

```sql
-- 1. Unified Command/Outbox Control (E2.0+)
CREATE TABLE IF NOT EXISTS command_receipt (
  command_id TEXT PRIMARY KEY,
  command_kind TEXT NOT NULL,
  idempotency_key TEXT UNIQUE,
  status TEXT NOT NULL, -- 'accepted'|'applied'|'rejected'
  applied_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS effect_outbox (
  effect_id TEXT PRIMARY KEY,
  effect_type TEXT NOT NULL, -- 'l1.reindex_files'|'l1.git_cochange'|'l1.record_test_impact'|'l2.drift_audit'|'l3.ref_check'|'l4.embed_items'
  dedup_key TEXT NOT NULL,   -- coalesces burst writes via ON CONFLICT(effect_type, dedup_key) WHERE status = 'pending' DO UPDATE
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', -- 'pending'|'leased'|'completed'|'dead_letter'
  attempt_count INTEGER NOT NULL DEFAULT 0, -- max_attempts = 3 -> dead_letter + 3:Actions warning
  lease_owner TEXT,
  lease_expires_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_outbox_pending_dedup
  ON effect_outbox(effect_type, dedup_key)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_outbox_ready ON effect_outbox(status, lease_expires_at, created_at);

-- 2. Layer 1 Code & Test Intelligence Extensions (E2.3 / E2.5)
CREATE TABLE IF NOT EXISTS code_call_edge (
  from_path TEXT NOT NULL,
  from_symbol TEXT NOT NULL,
  to_path TEXT NOT NULL,
  to_symbol TEXT NOT NULL,
  resolution TEXT NOT NULL, -- 'cst_heuristic'|'lsp'|'scip'
  call_line INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (from_path, from_symbol, to_path, to_symbol, call_line)
);
CREATE INDEX IF NOT EXISTS idx_code_call_to ON code_call_edge(to_path, to_symbol);

CREATE TABLE IF NOT EXISTS test_impact_edge (
  source_path TEXT NOT NULL,
  source_symbol TEXT NOT NULL DEFAULT '*',
  test_path TEXT NOT NULL,
  edge_kind TEXT NOT NULL, -- 'static_import'|'cochange'|'observed_coverage'
  weight REAL NOT NULL DEFAULT 1.0,
  last_verified_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (source_path, source_symbol, test_path, edge_kind)
);
CREATE INDEX IF NOT EXISTS idx_test_impact_source ON test_impact_edge(source_path, weight DESC);

CREATE TABLE IF NOT EXISTS code_fingerprint (
  path TEXT NOT NULL,
  qualified_name TEXT NOT NULL,
  start_line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  loc INTEGER NOT NULL,
  norm_cst_sha256 TEXT NOT NULL,
  minhash_sig BLOB NOT NULL,
  exported INTEGER NOT NULL DEFAULT 0,
  in_degree INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (path, qualified_name)
);
CREATE INDEX IF NOT EXISTS idx_code_fp_sha ON code_fingerprint(norm_cst_sha256);

-- 3. Layer 2 Governance & Layer 3 Grounded KB (E2.4)
CREATE TABLE IF NOT EXISTS governance_doc (
  uri TEXT PRIMARY KEY,
  id TEXT NOT NULL,
  kind TEXT NOT NULL,
  rel_path TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  phase TEXT,
  github_issue INTEGER,
  content_sha256 TEXT NOT NULL,
  frontmatter_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS governance_edge (
  src_uri TEXT NOT NULL,
  dst_uri TEXT NOT NULL,
  relation TEXT NOT NULL, -- 'requires'|'governed_by_adr'|'depends_on'|'leases_path'|'binds_symbol'|'verified_by_test'|'verified_by_receipt'
  metadata_json TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (src_uri, dst_uri, relation)
);
CREATE INDEX IF NOT EXISTS idx_gov_edge_dst ON governance_edge(dst_uri, relation);

CREATE TABLE IF NOT EXISTS kb_error_pattern (
  pattern_id TEXT PRIMARY KEY,
  error_class TEXT NOT NULL,
  tool_or_command TEXT NOT NULL,
  code_anchor TEXT NOT NULL,
  root_cause_summary TEXT NOT NULL,
  failing_receipt_uri TEXT NOT NULL,
  repair_commit_or_blob_uri TEXT NOT NULL,
  passing_receipt_uri TEXT NOT NULL,
  recurrence_count INTEGER NOT NULL DEFAULT 1,
  promoted_check_uri TEXT,
  updated_at INTEGER NOT NULL
);

-- 4. Layer 4 Canonical 8-Harness Trajectory & Hybrid Vectors (E2.0 / E2.5)
CREATE TABLE IF NOT EXISTS trajectory_session (
  session_uri TEXT PRIMARY KEY,
  session_id TEXT NOT NULL UNIQUE,
  root_session_id TEXT NOT NULL,
  parent_session_id TEXT,
  depth INTEGER NOT NULL DEFAULT 0,
  harness TEXT NOT NULL, -- 'opencode'|'antigravity'|'claude_code'|'cursor'|'devin'|'t3code'|'codex'|'acp'
  driver TEXT NOT NULL,  -- 'opencode_db'|'steward_acp_v1'|'acp_v2'|'claude_hooks'|'cursor_acp'|'codex_app_server'|'t3_statev2'
  native_session_ref TEXT,
  native_parent_ref TEXT,
  project_root TEXT NOT NULL,
  worktree_root TEXT NOT NULL,
  branch TEXT,
  model_ref TEXT,
  slice_slug TEXT,
  ticket_id TEXT,
  status TEXT NOT NULL, -- 'running'|'idle'|'requires_action'|'compacting'|'completed'|'error'|'unknown'
  cost_usd REAL NOT NULL DEFAULT 0,
  tok_in INTEGER NOT NULL DEFAULT 0,
  tok_out INTEGER NOT NULL DEFAULT 0,
  tok_cache_read INTEGER NOT NULL DEFAULT 0,
  tok_cache_write INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_traj_session_root ON trajectory_session(root_session_id, depth);
CREATE INDEX IF NOT EXISTS idx_traj_session_native ON trajectory_session(harness, native_session_ref);

CREATE TABLE IF NOT EXISTS trajectory_turn (
  turn_uri TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  turn_index INTEGER NOT NULL,
  native_turn_id TEXT,
  prompt_blob_sha TEXT,
  stop_reason TEXT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  UNIQUE (session_id, turn_index)
);

CREATE TABLE IF NOT EXISTS trajectory_item (
  item_uri TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  turn_index INTEGER NOT NULL,
  ordinal INTEGER NOT NULL,
  item_kind TEXT NOT NULL, -- 'user'|'assistant'|'reasoning'|'tool_call'|'subagent_spawn'|'diff'|'permission'|'compaction'|'skill'
  call_id TEXT,
  tool_name TEXT,
  status TEXT,
  target_path TEXT,
  summary TEXT NOT NULL DEFAULT '',
  payload_blob_sha TEXT,
  raw_source_ref TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (session_id, turn_index, ordinal)
);
CREATE INDEX IF NOT EXISTS idx_traj_item_path ON trajectory_item(target_path, created_at DESC);

CREATE TABLE IF NOT EXISTS trajectory_edit_attribution (
  attribution_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  turn_index INTEGER,
  call_id TEXT,
  rel_path TEXT NOT NULL,
  op TEXT NOT NULL, -- 'add'|'modify'|'delete'|'rename'
  before_sha256 TEXT,
  after_sha256 TEXT,
  disk_sha256 TEXT,
  attribution_kind TEXT NOT NULL, -- 'agent'|'agent_sealed'|'agent_fragment'|'agent_shell'|'agent_then_changed'|'other_session'|'owner_or_external'|'pre_existing'|'unknown'
  proof_rule TEXT NOT NULL, -- 'commit'|'ledger'|'ledger-fragment'|'git_patch'|'shell'|'baseline'
  commit_sha TEXT,
  hidden_checkpoint_ref TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_traj_attr_path ON trajectory_edit_attribution(rel_path, created_at DESC);

CREATE TABLE IF NOT EXISTS verification_receipt (
  receipt_uri TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  turn_index INTEGER,
  command TEXT NOT NULL,
  cwd TEXT NOT NULL,
  exit_code INTEGER NOT NULL,
  outcome TEXT NOT NULL, -- 'pass'|'fail'|'unknown'
  git_head_sha TEXT NOT NULL,
  worktree_tree_sha TEXT NOT NULL, -- hashes code/test/config paths excluding .planning/** & .session-archive/** (non-git deterministic manifest fallback)
  test_files_sha256_json TEXT NOT NULL,
  output_blob_sha TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  executed_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS provenance_edge (
  src_uri TEXT NOT NULL,
  dst_uri TEXT NOT NULL,
  relation TEXT NOT NULL, -- 'spawns'|'reads'|'edits'|'verifies'|'implements_ticket'|'cites_kb'|'violates_adr'|'repairs'
  session_id TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (src_uri, dst_uri, relation)
);
CREATE INDEX IF NOT EXISTS idx_prov_dst ON provenance_edge(dst_uri, relation);

CREATE TABLE IF NOT EXISTS embedding_vector (
  uri TEXT NOT NULL,
  model_id TEXT NOT NULL,
  dims INTEGER NOT NULL,
  vec_blob BLOB NOT NULL, -- Float32Array / Int8 fallback when sqlite-vec unavailable
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (uri, model_id)
);
```

*(Note: verify zero active readers/writers on historical 0-row tables `milestone`, `snapshot_artifact`, `spill_artifact` before dropping/migrating them into `trajectory_item` / `trajectory_edit_attribution` / `blob_ref`.)*

---

## 4. Typed RPC & Daemon IPC Contract (`src/rpc.ts` Evolution)

1. **`CockpitSnapshot` (replaces mechanical `SubstrateSnapshotOutput` on UI surfaces):**
   - `leadHarness`, `currentGoal`, `attentionCount`, `latestOutcomeSummary`, `footerPillText` (`<= 65` chars)
   - `agents: readonly AgentRunSummary[]` (`status`: `Working | Waiting for you | Verified pass | Claimed done — check failed | Blocked | Paused`, plain-English `currentTask`, `changedFilesSummary`, `verifiedOutcome`)
   - `timeline: readonly PlainTimelineEntry[]` (`goal | delegation | verified | warning | handoff | user`)
   - `actions: readonly CockpitActionItem[]` (`permission | nudge` with keybind hints)
   - `harnesses: readonly RegistryHarnessEntry[]` (parsed from ACP Registry + explicit `quarantine.json` merge keyed strictly by client-resolved `RegistryHarnessId` — never wire `initialize.info` — plus `.protocol-matrix` `v1-verified` status, local `PATH` override, and 3-state `integrityVerdict: "sha256-verified" | "local-override" | "unpinned-upstream"`)
   - *Explicit exclusion:* `topCentralFiles`, `mudballHotspots`, `tokenEconomics`, and `FRESH/SLICE/STALE` counts are **not** projected to the Human Cockpit snapshot; they live strictly in Agent `intel.*` / `valve.status` responses.
2. **`CockpitAction` RPC, Tier-1 Dispatch & Daemon HTTP-WS Routes:**
   - `cockpit.snapshot({ sessionID? })` (hydrates pending permissions from `ctx.data.session.permission.list(sessionID)`)
   - `cockpit.steer({ sessionID?, naturalLanguageInput })` -> `IntentRouteResult` (`steer | handoff | cancel_and_summarize | clarify`, resolving targets dynamically against live `AgentRunSummary[]` + `RegistryHarnessEntry[]`; Tier-1 dispatches via `ctx.client.session.prompt` / `interrupt`; Tier-2 via `E2.5` daemon ACP/Codex/Claude/Cursor adapters)
   - `cockpit.handoff({ targetHarnessId, confirm })` -> `HandoffPacket` (`transplantedForeignSessionId: false`, `< 1,200` tok; `E2.2` executes live for Tier-1 OpenCode/Steward/opted-in ACP via `ctx.client.session.create` + `prompt` and stages copyable packet for Tier-2 CLIs until `E2.5`)
   - `cockpit.resolveAction({ actionId, decision: "allow_once" | "allow_always" | "deny" | "run_tests" })` (permissions dispatch via `ctx.client.permission.reply`; `"run_tests"` spawns `intel.impact` command asynchronously in `worktree_root` with `120 s` `AbortSignal` timeout, never blocking UI)
   - `cockpit.pauseAgent({ agentId })` (`ctx.client.session.interrupt` in Tier 1; ACP `session/cancel` / Codex `turn/interrupt` in `E2.5`)
   - TUI keybindings register inside focus-scoped `@opencode/plugin/tui` `KeymapLayer` so `1-4`, `j/k`, `a/A/d`, `y`, `h`, `p`/`/`, `x` never shadow OpenCode's `base` composer layer.
   - Daemon loopback transport (`127.0.0.1:<port>` + `~/.hivemind/substrate.sock` with bearer token) exposes `/rpc/*`, `/mcp`, `/hooks/{claude,cursor,codex}`, and WebSocket stream with monotonic `cursor` replay.

---

## 5. Structural Boundary Rules (Enforced in `test/boundaries.test.ts`)

1. `src/tui/**` and any standalone UI (`src/ui/**`) MUST NOT import `bun:sqlite`, `src/archive/**`, `src/honeycomb/**`, or `src/plugin.ts` — communicate solely via `src/rpc.ts` / `src/control/`.
2. Read-only query modules (`src/viewports/**`, `src/changes/**`, `src/cli-renderers.ts`) MUST NOT import writable DB init helpers (`initSyncDatabase` / `outbox-repo`).
3. `src/changes/**`, `src/registry/**`, and `src/control/**` MUST NOT import `@opencode/plugin` runtime code.
4. `src/plugin.ts` MUST keep `@opencode/*` imports strictly `import type` (host supplies runtime).
5. **LOC Gate:** Zero active files under `src/`, `tui.tsx`, `index.ts` may reach `>= 1,000` LOC (target `300–600` LOC).

---

## 6. First-Ticket Live Verification Gates (Unproven Prototype Seams)

Each phase opens with a mandatory live integration gate proving the seams that Wave 2 prototypes exercised in isolation:

1. **`E2.0` Live Gate (`CTL0-01`):** Real `@opencode/plugin@2.4.4` async `await ctx.session.instructions.entry.put({ sessionID, key, value })` on prompt/task/idle transitions + real co-load with `../hivemind-steward-oc-devin-dev` (`NATIVE_CONSUMED_KEY` preservation) + `@opentui/solid@0.9.12` `KeymapLayer` compile and `nativeSceneVerify: true` frame render (`await screen.dispose()`).
2. **`E2.1` Live Gate (`CTL1-01`):** Live `@opencode/client` `permission.reply` / `session.prompt` / `session.interrupt` dispatch + dynamic NL catalog resolution against live `AgentRunSummary[]` & `RegistryHarnessEntry[]` + bounded async `[y]` runner (`cwd: worktree_root`, `AbortSignal` timeout & cancellation).
3. **`E2.5` Live Gate (`CTL5-01`):** Real `sqlite-vec` (via `setCustomSQLite`), Ollama local embeddings, `web-tree-sitter`, and `@ast-grep/napi` daemon load with offline fallback + live Tier-2 harness wire capture (`P0-5`: Claude Code `PostToolBatch`/`FileChanged`, Cursor `.cursor/hooks.json`, Codex `app-server` `thread/inject_items`).
