---
id: REDIRECTION-DECISION-MAP
kind: wayfinder
uri: hm://coding-projects/hivemind-substrate/wayfinder/REDIRECTION-DECISION-MAP
title: "hivemind-substrate Redirection Decision Map (Settled Decisions DEC-01..DEC-06 + ACP Registry, Prototype Verification Gates)"
status: settled
date: 2026-12-04
owner: Wave-3-Spec-Synthesizer
depends_on:
  - RF-SUB-04
  - RF-SUB-05
  - RF-SUB-06
  - RF-SUB-07
  - RF-SUB-08
  - RF-SUB-09
  - prototype/human-cockpit
  - prototype/agent-intel-daemon
---

# Redirection Decision Map — `hivemind-substrate`

Wayfinder synthesis grounding the redirection of `hivemind-substrate` from a single-project OpenCode V2 context/archive plugin (`E1.1..E1.3`, `.planning/ROADMAP.md:35-43`) into a **cross-agent-harness, four-layer context-management and Trajectory control plane** integrated with `hivemind-steward-oc-devin-dev`.

This map preserves prior owner approvals (`WF-SUB-08` `Q1..Q3` and UAT remediation `A1..A4` in `.planning/decisions.tsv:6-8`) as historical baseline context without silently pre-approving new material product/scope choices (`DEC-01..DEC-06`).

---

## Part A — Settled Architectural & Empirical Findings

The findings below are directly verified in primary sources (`RF-SUB-04`, `RF-SUB-05`, `RF-SUB-06`, `RF-SUB-07`) and do **not** require product re-debate before engineering remediation or Phase-0 spikes.

### A1. P0 `opencode.db` `session_part` Blindness (`v2.4.x` Schema Drift)
- **Empirical fact:** Live `~/.local/share/opencode/opencode.db` (`sqlite3 -readonly`, `6.4 GiB`, WAL mode, `RF-SUB-04` §4.1) stores message parts in `session_part` (**87,220 rows** across **516 sessions**: `53,074` `tool`, `30,193` `reasoning`, `3,953` `text`) and leaves `session_message.data.content = []` (`msg_23c839da9001xj2fYgwCYznv35` `part_cnt=48`, `msg_23b7f067b001WAA61X6gMMYONJ` `part_cnt=2`, `msg_23b7eddbd00124bIufT63VG0tC` `part_cnt=2`), matching `opencode@v2.4.2:packages/core/src/database/migration/20261029002625_session_part.ts:1-28`. Meanwhile `session_v2` grew from 25 to **37 columns** (`workspace_id`, `slug`, `path`, `version`, `share_url`, `summary_diffs`, `metadata`, `revert`, `permission`, `time_viewed`, `time_suspended`, `time_busy`).
- **Settled defect:** `src/archive/source.ts:25-56` (`sqliteSource`) checks only the legacy 25 columns of `session_v2`, 7 columns of `session_message`, `project`, and `kv`, so it passes silently while `src/archive/normalize.ts` and `src/changes/host-ledger.ts` miss all modern `session_part`-backed tool calls, edits, and actor turns (`RF-SUB-04` §1.3, §4.1). Joining `session_part` ordered by `(session_id, message_id, ordinal)` is mandatory under every form factor.

### A2. Unscoped `context` Hook Collision with Steward & Prompt-Cache Invalidation
- **Empirical fact:** `src/plugin.ts:1324-1338` registers an unscoped `ctx.session.hook("context")` that mutates `event.messages` in place (`src/archive/valve.ts:1540-1611`) and unshifts `WorkingMemoryManifest` (`src/archive/valve.ts:1520-1535`) plus `[substrate] dirty|commit ...` (`src/plugin.ts:1335`) into `event.system[0]`. In parallel, Steward registers a provider-scoped hook (`../hivemind-steward-oc-devin-dev/src/delegation/native-registration.ts:369-443`) computing `NATIVE_CONSUMED_KEY` hashes over `event.messages` and `event.system`, plus an unscoped `context|compaction|generate` sanitizer (`../hivemind-steward-oc-devin-dev/src/delegation/context-replay.ts:79,84-95`). Consequently, `../hivemind-steward-oc-devin-dev/opencode.json:6-8` explicitly opts out of Substrate (`"-/.../d98f0f41..."`) (`RF-SUB-04` §2.3).
- **Prompt-cache impact:** Artificial Analysis benchmark methodology ([Coding Agent Index v1.5 Methodology | Artificial Analysis](https://artificialanalysis.ai/methodology/coding-agents-benchmarking), fetched `2026-12-04`, section "Efficiency Metrics"; `RF-SUB-05` §1.6) demonstrates that cached vs. uncached input tokens dominate agent economics; mutating `event.system[0]` or `event.messages` mid-session invalidates provider prompt-cache prefixes (`RF-SUB-07` §2.1).
- **Settled requirement:** Substrate's `context` hook must stay `< 2 ms` in-memory, **skip** foreign/Steward-custodied providers (`devin-native`, `antigravity-native`), avoid opportunistic `event.messages` mutation below real pressure thresholds, move dynamic injections to keyed suffix blocks (`ctx.session.instructions.entry.put` per [Server | OpenCode](https://opencode.ai/docs/build/plugins/server/), fetched `2026-12-04`, section "Transforms"), and skip `compaction` injection whenever `event.result !== undefined` (`../hivemind-steward-oc-devin-dev/src/delegation/native-registration.ts:444-534`).

### A3. Elimination of Sync-on-Read (`ensureSyncedDb`) & Single-Writer Outbox Discipline
- **Empirical fact:** `(historical 2026-10-19/20 audit: RF-SUB-03, FEATURE-MAP.md)` flagged synchronous `persist()` on read calls — **verified still current** for 10 of 12 `viewport` actions (`src/plugin.ts:393-448,1047`, bypassed only by `resolve` and `trace` at `:899-1043`), executing `DELETE FROM session_semantic_digest / intent_pivot / substrate_fts` + full rebuild (`src/viewports/semantic-digest.ts:996-1163`). `src/cli.ts:258,1151` also opens `index.sqlite` read-write on query commands (`RF-SUB-04` §1.2–1.3). Meanwhile, `src/plugin.ts:1299-1315` silently falls back to `status` on unknown `action` inputs, and `src/cli.ts:1136-1137` silently ignores unknown flags.
- **Settled requirement:** Adopt `t3code`'s `Command -> Event -> Projection + EffectOutbox` separation (`t3code@7b7ca65f9a:docs/internals/01_architecture.md:30-65`, empirically observed in `~/.t3/userdata/statev2.sqlite` `orchestration_v2_*` tables via `sqlite3 -readonly`, `RF-SUB-04` §3.4, §4.2): all read tools, CLI queries, and UI panels open `index.sqlite` strictly `{ readonly: true }`, unknown actions/flags fail loudly, and heavy sync/AST/embedding writes run asynchronously through a single-writer outbox/worker (`RF-SUB-07` §1.1, §5.2).

### A4. macOS `bun:sqlite` Process-Lock Boundary (`setCustomSQLite()`) & Single-File Bundle Limits
- **Empirical fact:** Verified directly on `Bun 1.4.5` (`sqlite 3.54.0`, darwin-arm64, `RF-SUB-05` §3.1): `ENABLE_FTS5` is compiled in, whereas `db.loadExtension()` fails with `"This build of sqlite3 does not support dynamic extension loading"` unless `Database.setCustomSQLite("/opt/homebrew/opt/sqlite/lib/libsqlite3.dylib")` runs **before any `Database` opens in the process**. Furthermore, `scripts/build.ts:7-39` rejects all non-`bun:`/`node:` imports in `dist/session-archive.ts`.
- **Settled requirement:** An in-process OpenCode plugin cannot safely call `setCustomSQLite()` (OpenCode already holds `opencode.db`) or load native N-API/WASM engines (`sqlite-vec`, `@ast-grep/napi`, `web-tree-sitter`, `onnxruntime`). Native extensions and multi-language indexers belong in a **standalone process/daemon**, while in-process OpenCode plugins stay pure Bun + FTS5 + `Bun.Transpiler` + optional pure-TS `Float32Array` cosine (`RF-SUB-06` §1, `RF-SUB-07` §0).

### A5. Retirement of Broken Prototypes, Hardcoded Regexes & Duplicative FTS
- **Verified current defects on disk (`RF-SUB-04` §1.2–1.3):**
  1. Stale `AGENTS.md` architecture-table references to `.opencode/plugins/context-prune.ts` and `.opencode/plugins/compaction-continuity.ts` prototypes (verified `.opencode/plugins/` was empty on disk and stale references in `AGENTS.md` have now been retired).
  2. `src/archive/valve.ts:21` `KEEP_RESULT` exempts delegation tools from pruning; `:1464,1482` sets `persistBlobsToDisk: false` on auto-prune; `WorkingSetValve.resolveBlob` (`:881-909`) lacks `maxTokens`/`query` parity with `src/plugin.ts:908-948`.
  3. `src/viewports/semantic-digest.ts:689-702` retains 2 historical hardcoded bug-string regexes as "decision" extractors; `:1081-1159` omits `delegation_turn.response_blob`; `:1323-1329` collapses child queries toward root order; `src/viewports/continuity.ts:2100-2117` keeps a dead `LIKE` branch.
  4. `opencode@v2.4.2:packages/core/src/session/search-index.ts:1-90` adds native trigger-maintained FTS5 `session_search` over titles and `user | assistant | compaction` messages. Substrate's `substrate_fts` should stop duplicating generic OpenCode prose search and focus incrementally on `delegation_turn.response_blob`, cross-harness `trajectory_item`, L1 `code_symbol`, L2 `governance_doc`, and L3 `kb_error_pattern` (`RF-SUB-07` §4.3).

### A6. Package Baseline & Local Reference Drift (`2.0.32 -> 2.4.x` / `0.5.17 -> 0.9.x`)
- **Empirical fact:** `hivemind-substrate/package.json:66-77` still pins `@opencode/plugin@2.0.32` and `@opentui/{core,solid}@0.5.17`, whereas sibling `../hivemind-steward-oc-devin-dev/node_modules/@opencode/plugin@2.4.2` exposes `./gui*`, `ToolHooks.codemode`, `SessionCompactionResult.native`, `Data.job.list`, and `ctx.session.instructions.entry`, alongside `@opentui/solid@0.9.9` (`opentui@81983f305f` at `0.9.13`) (`RF-SUB-04` §3.1–3.3). Additionally, cached `opencode-plugins-docs@4617210822` lacks `gui.mdx` and `v2.4.4` (`5b84793fac`) (`RF-SUB-05` §1.1, `RF-SUB-04` §3.2).
- **Settled requirement:** Any OpenCode plugin work must upgrade to `@opencode/*@2.4.x` + `@opentui/*@0.9.x` and validate APIs against installed `node_modules` `.d.ts` + live `opencode.ai/docs` (never trusting stale `@v2` cache tags).

### A7. Salvage Core & Deep-Module Decomposition (`< 1,000` LOC Ceiling)
- **Empirical fact:** `hivemind-substrate` totals `24,420` LOC across `34` files (`index.ts`, `tui.tsx`, `src/**`), with **9 files exceeding `1,000` LOC** (`continuity.ts` 2,267, `valve.ts` 1,955, `ast-skeleton.ts` 1,915, `semantic-digest.ts` 1,861, `plugin.ts` 1,754, `normalize.ts` 1,464, `index-db.ts` 1,299, `changes/model.ts` 1,254, `cli.ts` 1,230) and helper duplication (`estimateTokens` in `src/changes/model.ts:251-253` vs `src/archive/primitives.ts:51-54`) (`RF-SUB-04` §1.1, `RF-SUB-07` §1.3).
- **High-value salvage verified:** `src/changes/{model,git,host-ledger,store,trace}.ts` (with `model.ts` split `< 600` LOC and `host-ledger.ts` fixed for `session_part`), `src/archive/primitives.ts`, `src/archive/layout.ts`, `src/rpc.ts`, `src/viewports/brief.ts`, and `src/honeycomb/{cochange,pagerank}.ts` directly address the benchmark-validated failure axes of rollback burden, diff attribution, and cross-file overview ([AI Coding Agents Need Receipts | BenchLM.ai](https://benchlm.ai/blog/posts/ai-coding-agents), fetched `2026-12-04`; `RF-SUB-05` §1.6, §2.3).

### A8. Live Stream & Non-OpenCode Store Boundaries
- **Empirical fact:** OpenCode `client.event.subscribe()` and plugin `events.subscribe()` are **live-only with no replay or auto-reconnect** (`opencode-v2-docs@4617210822:services/www/src/docs/content/build/client/index.mdx:74-76,128-130`; [JavaScript | OpenCode](https://opencode.ai/docs/build/client/), fetched `2026-12-04`). Meanwhile, private internal files of peer harnesses — Claude Code `~/.claude/projects/<project>/<session-id>.jsonl` ([Manage sessions](https://code.claude.com/docs/en/sessions), fetched `2026-12-04`), Cursor `state.vscdb` / `~/.cursor/projects/`, and Codex `~/.codex/*.sqlite` / rollout JSONLs ([Hooks](https://developers.openai.com/codex/hooks), fetched `2026-12-04`) — are unstable or uninspected (`UNKNOWN / UNVERIFIED`, `RF-SUB-05` §1.5).
- **Settled requirement:** Trajectory capture must combine documented stable seams (OpenCode DB `session_part` + `kv`, ACP v1/v2 streams, Claude/Cursor/Codex hooks, Codex `app-server`, `statev2.sqlite`) with watermark catch-up rather than relying on live SSE alone or fragile private transcript schemas.

---

## Part B — Settled Decisions (`DEC-01..DEC-06` + ACP Registry)

> **Settlement Status (`2026-12-04`):** All six decisions (`DEC-01..DEC-06`), the ACP Registry vs. Steward boundary (`RF-SUB-08`), and the `src/changes/` + 3-sector parity hardening are **settled** from Wave 1 primary-source research (`RF-SUB-04..09`) and Wave 2 evidential prototype proof (`prototype/human-cockpit/` and `prototype/agent-intel-daemon/`). Recorded in [`.planning/SPEC.md`](../SPEC.md), [`.planning/decisions.tsv`](../decisions.tsv) (`8..14`), and [`ADR-004..006`](../architecture/ADR-004-hybrid-daemon-and-steward-coplugin-boundary.md).

```text
DEC-01 (Form Factor: FF1 / FF2 / FF3 + Phasing)
 ├──> DEC-02 (Steward Boundary: Co-Plugins / Merge / Daemon-Subsumed)
 ├──> DEC-03 (8-Harness Priority: Tiered vs All-at-Once vs OpenCode+ACP)
 └──> DEC-04 (L1/L3 Runtime Budget: Pure Bun vs Daemon AST/Vec vs Progressive)
       └──> DEC-05 (L2 Governance Strictness & Push<=600 tok vs Pull)
             └──> DEC-06 (Legacy E1.1..E1.3 / WF-SUB-10 Transition Policy)
```

---

### `DEC-01` — Target Form Factor & Delivery Phasing

- **Question:** Which delivery topology (`FF1` vs `FF2` vs `FF3`, `RF-SUB-06` §§2–6) and rollout sequence should `hivemind-substrate` adopt?
- **Concrete Options:**
  - **Option A (`FF1` — OpenCode Extension Plugin with GUI/TUI):** Single multi-entrypoint OpenCode plugin (`./`, `./tui` `@opentui/solid@0.9.x`, `./gui-experimental` Vite CJS via `@opencode/plugin/gui`) using pure Bun + FTS5 + `Bun.Transpiler` + optional Ollama HTTP.
  - **Option B (`FF2` — Standalone T3-Code-Like App via OpenCode SDK & ACP):** Standalone Electron/Web/TUI workbench (from scratch or by forking `pingdotgg/t3code`) embedding `OpenCode.create()` / `Service.ensure()` and dual-stack ACP v1/v2 + `codex app-server` + Claude SDK.
  - **Option C (`FF3` — Hybrid Local Daemon + Thin OpenCode Plugin + Standalone Inspector UI):** Standalone `substrate-daemon` (HTTP/WS/Unix + MCP + SQLite WAL outbox + native L1/L3/L4 engines) paired with a thin `< 2 ms` OpenCode plugin (`./`, `./tui`, optional `./gui-experimental` `Server`/`Panel` + `<ctx.embeds.View>`) and standalone browser/TUI Trajectory Inspector, delivered via **Path A (Thin-Plugin Cleanup -> Extract Daemon -> Multi-Harness UI)** or **Path B (Daemon-First)**.
- **Pros / Cons:**

| Option | Pros | Cons / Risks |
|---|---|---|
| **A (`FF1`)** | Zero daemon lifecycle/PID management; deepest OpenCode `instructions.entry` & `Slot` ergonomics; fastest if scope shrinks to OpenCode-only. | **Fails R3.4** (misses standalone Claude Code, Cursor IDE, Codex CLI, T3 Code); blocked from `setCustomSQLite`/`sqlite-vec`/`@ast-grep/napi` (`RF-SUB-05` §3.1); Desktop GUI dies if server plugin fails ([GUI \| OpenCode](https://opencode.ai/docs/build/plugins/gui/), fetched `2026-12-04`). |
| **B (`FF2`)** | Full UX/state-machine sovereignty (`t3code` `Orchestrator -> EventSink -> EffectWorker`); clean multi-agent workbench. | Massive "build an IDE" tax (PTYs, OAuth shims, composer, Electron `~150+ MB`) competing with OpenCode Desktop & T3 Code (`33` packages); misses native Cursor IDE / Claude CLI / Codex CLI runs unless users abandon them; live `client.event.subscribe()` lacks replay (`RF-SUB-06` §3, §6.2). |
| **C (`FF3`)** | **Only option covering all 4 layers AND all 8 harnesses *in situ***; isolates `setCustomSQLite`/AST/LSP away from OpenCode host; thin plugin stays `< 2 ms`; avoids rebuilding a chat client (`inspector-only` UI). | Adds daemon supervision (auto-start, socket/port discovery, plugin-daemon version handshake) and SQLite WAL single-writer discipline (`RF-SUB-06` §4.5, §6.3). |

- **Prerequisites:** Spike **P0-1** (`session_part`), Spike **P0-2** (Steward `context` coexistence), Spike **P0-3** (`2.4.x` / `0.9.x` build), plus Spike **P0-4** (daemon WAL/`setCustomSQLite`) if Option C is chosen.
- **Settled Resolution (`2026-12-04`, `ADR-004`, `decisions.tsv` #8):** **Option C (`FF3`) via Phased Path A (Thin-Plugin & Cockpit Cleanup -> Extract Daemon -> Tier-2 Harness Hooks & Standalone UI)** (`RF-SUB-06` §6.4). Sealed by `prototype/human-cockpit/` (`8 pass, 1,029 expect()`) and `prototype/agent-intel-daemon/daemon-wal.ts` (`0` `SQLITE_BUSY`, `0.413 ms` p95 RRF).
- **Downstream Architectural Impact:** Locks whether `scripts/build.ts` single-file distribution remains a thin edge or whether `hivemind-substrate` adds a `substrate-daemon` binary + Electron/Web inspector, and gates `DEC-02`, `DEC-03`, and `DEC-04`.

---

### `DEC-02` — Ownership & Integration Boundary with `hivemind-steward-oc-devin-dev`

- **Question:** How should repository custody, runtime execution, and UI surfaces be partitioned between `hivemind-substrate` and `hivemind-steward-oc-devin-dev`?
- **Concrete Options:**
  - **Option A (Separate Co-Plugins Over Typed `kv` / RPC / Daemon Contract):** Steward finishes Phase 4 de-bloat (`<= 42` files / `<= 15,500` LOC, `tui.tsx:1-6` no-op, ACP v1/v2 spine `src/protocol/` + `src/core/`), keeping any Steward Settings page/RPC forbidden under `REQ-HM-10` / `REQ-HM-21` (`../hivemind-steward-oc-devin-dev/.planning/SPEC.md:183-184,272-274,339-341`, quarantined in `legacy/`, with zero active `@opencode/plugin/gui` `SettingsPage` usages in `src/`); Substrate owns L1–L4 read/index/trajectory/TUI inspector (`tui.tsx` + daemon, plus any future GUI `SettingsPage`/control-plane panel unless Steward's `SPEC.md` is explicitly amended), sharing typed `opencode.db` `kv` schema (`../hivemind-steward-oc-devin-dev/src/core/native-binding.ts`), `@opencode/plugin/rpc` / GUI `Contract`, and optional ACP event emission (`RF-SUB-04` §2.3, `RF-SUB-06` §4.3).
  - **Option B (Hard Merge into One Unified Plugin Repo):** Merge `hivemind-substrate` (`24,420` LOC) and `hivemind-steward` (`39,569` active `src/` LOC per `RF-SUB-08`) into a single OpenCode plugin package.
  - **Option C (Daemon-First Consolidation — Substrate Absorbs ACP Runner):** Extract Steward's `src/protocol/` + `src/harnesses/{devin,antigravity}/` into `substrate-daemon`, leaving Steward as a thin OpenCode provider wrapper or retiring Steward.
- **Pros / Cons:**

| Option | Pros | Cons / Risks |
|---|---|---|
| **A (Separate Co-Plugins / Shared Contract)** | Preserves Steward's Phase 4 LOC target (`<= 15,500` LOC); isolates ACP transport crashes from context/index reloads; zero migration tax on Steward Phases `1A–3D`. | Requires strict cross-repo contract tests for `kv` schemas and `context`/`compaction` non-interference (`opencode.json:6-8` opt-out removal). |
| **B (Hard Merge)** | Eliminates cross-repo `opencode.json` opt-outs and `kv` schema drift by construction. | Directly blows up Steward's Phase 4 de-bloat goal; couples two distinct failure domains inside one hot-reloaded OpenCode plugin (`RF-SUB-06` §4.3). |
| **C (Substrate Absorbs ACP Runner)** | Centralizes all ACP v1/v2 sessions in one daemon regardless of OpenCode. | Rewrites Steward mid-Phase 4; strands OpenCode TUI/CLI `subagent` native-provider ergonomics unless bridged back (`REQ-HM-01..24`). |

- **Prerequisites:** Spike **P0-2** (verify joint load after scoping Substrate's `context`/`compaction` hooks and removing `../hivemind-steward-oc-devin-dev/opencode.json:6-8` opt-out) + formalizing shared `kv` TypeScript schema against `../hivemind-steward-oc-devin-dev/src/core/native-binding.ts`.
- **Settled Resolution (`2026-12-04`, `ADR-004`, `ADR-005`, `decisions.tsv` #9–10, #14):** **Option A (Separate Co-Plugins Over Typed `kv` / RPC / Daemon Boundary + Shared Zero-Runtime-Dep `@hivemind/acp-contract`) + Hybrid ACP Registry Strategy (`RF-SUB-08`)**. Official `agentclientprotocol/registry` (`registry.json` + explicit `quarantine.json` merge keyed strictly by client-resolved `RegistryHarnessId` per `v2/security.mdx:13` + `.protocol-matrix` `v1-verified` semantics) powers discovery/distribution with explicit 3-state `ArtifactIntegrityVerdict` (`sha256-verified` fail-closed when pinned, `local-override` default when unpinned like `devin`/`cursor` `0/6`, or explicit `allowUnpinnedArtifact: true` -> `unpinned-upstream`) and baseline `authMethods`, while Steward retains its load-bearing `HarnessProfile` host CLI override (`agy acp`), `WireDialect`, `NativeBinding`, `OAuth/authEpoch`, and `DetachedSubagentWatcherPort`. Sealed by `prototype/agent-intel-daemon/hooks-coexistence.ts` (`0.0702 ms` p95, `100%` `NATIVE_CONSUMED_KEY` preserved) and `acp-registry-spike.ts`.
- **Downstream Architectural Impact:** Determines whether `hivemind-steward` Phase 4 continues uninterrupted, preserves `REQ-HM-10`/`REQ-HM-21` UI boundaries (Steward stays strictly no-Settings / no-op `tui.tsx:1-6` unless Steward's `SPEC.md` is amended, while GUI `Panel`/TUI Inspector and any control-plane settings live in Substrate), and defines how `trajectory_session` receives Steward ACP v1/v2 events.

---

### `DEC-03` — Cross-Harness Ingestion & Orchestration Priority Order

- **Question:** In what sequence should `hivemind-substrate` implement the 8-harness Trajectory Control Plane (`RF-SUB-07` §4.1: OpenCode, Antigravity, Devin, Claude Code, Cursor, Codex, T3 Code, generic ACP)?
- **Concrete Options:**
  - **Option A (Tiered Rollout — Tier 1 OpenCode + Steward/ACP first, Tier 2 Claude/Codex/Cursor/T3 second):**
    - *Tier 1 (Phase 0/1):* OpenCode (`opencode.db` `session_part` + `kv` + plugin hooks), Steward-hosted Devin & Antigravity, and generic ACP v1/v2 (`src/protocol/` / `@agentclientprotocol/sdk`).
    - *Tier 2 (Phase 2/3):* Claude Code (`hooks` `PostToolBatch`/`FileChanged` + Agent SDK / `claude-agent-acp`), Codex (`codex app-server` `thread/*`/`item/*`/`thread/inject_items` + `hooks.json`), Cursor (`agent acp` + `.cursor/hooks.json`), and T3 Code (`statev2.sqlite` read-only projector).
  - **Option B (Parallel All-8 Adapter Build):** Build daemon ingestion adapters for all 8 harnesses simultaneously in Phase 1 before closing OpenCode/Steward P0s.
  - **Option C (OpenCode + ACP-Only Scope):** Ingest only OpenCode and ACP-native/wrapped agents (`opencode`, `devin`, `agy`, `claude-agent-acp`, `codex-acp`, `cursor-agent acp`), omitting Claude/Cursor/Codex native hooks and `codex app-server`.
- **Pros / Cons:**

| Option | Pros | Cons / Risks |
|---|---|---|
| **A (Tiered: Tier 1 -> Tier 2)** | Fixes real active `opencode.db` (`516` `session_part` sessions) & Steward blindness immediately; validates canonical `trajectory_*` schema on live traffic before building 4 external hook/RPC adapters. | Non-OpenCode/non-ACP native sessions (Claude CLI, Cursor IDE Tab/Composer, Codex TUI) remain unindexed until Tier 2. |
| **B (All-8 Parallel)** | Reaches full R3.4 surface faster on paper. | High integration thrash across 4 external hook/RPC specs before `trajectory_*` projections and `Command -> Outbox` are battle-tested; delays OpenCode P0 fixes. |
| **C (OpenCode + ACP-Only)** | Minimal adapter count (everything speaks ACP or `opencode.db`). | Misses Cursor IDE native Composer/Tab (`beforeTabFileRead`/`afterTabFileEdit`), Codex `thread/inject_items`, and Claude Code native CLI runs (`PostToolBatch`) (`RF-SUB-05` §1.5). |

- **Prerequisites:** Spike **P0-1** (`session_part`) for Tier 1; Spike **P0-5** (live hook/RPC payload capture for Claude Code, Cursor, Codex) before locking Tier-2 adapter contracts in `SPEC.md`.
- **Settled Resolution (`2026-12-04`, `ADR-005`, `decisions.tsv` #11):** **Option A (Tier 1 OpenCode `session_part` + Steward Devin/Antigravity + Generic ACP v1/v2 -> Tier 2 Claude Code, Codex, Cursor, T3 Code)** (`RF-SUB-08`, `prototype/agent-intel-daemon/part-ingestion.ts` recovering `48` ordinal parts & `200` Steward `kv` bindings read-only).
- **Downstream Architectural Impact:** Sets Phase 1 vs Phase 2/3 ticket scope, determines whether `codex app-server` (`thread/inject_items`) and `.claude/settings.json`/`.cursor/hooks.json` installers are MVP or Phase-2 deliverables, and enforces the `UNKNOWN / UNVERIFIED` boundary against private `.jsonl`/`state.vscdb`/`~/.codex/*.sqlite` stores.

---

### `DEC-04` — Code Intelligence (L1) & Local Embedding (L3/L4) Runtime Budget

- **Question:** What parser, static/semantic analysis, and local vector/embedding stack should Layer 1 and Layers 3–4 target, given the single-file Bun vs. daemon boundary (`RF-SUB-05` §§2–3)?
- **Concrete Options:**
  - **Option A (Zero-Native-Addon Pure Bun Baseline):** Split `Bun.Transpiler` + lexical scan (TS/TSX/JS/JSX `< 500` LOC) + `git` CLI (`src/changes/`, `git_cochange`) + SQLite FTS5 + pure-TS `Float32Array` cosine + optional Ollama `fetch()` (`127.0.0.1:11434/api/embed`).
  - **Option B (Daemon Full Multi-Language + Native Vector Stack):** Worker-isolated `web-tree-sitter` (40+ languages) + `@ast-grep/napi` (drift/overlap rules) + long-lived `tsgo`/LSP/SCIP sidecar + `Database.setCustomSQLite()` (`sqlite-vec`) or `usearch` + Ollama / Apple MLX (`mlx-embeddings`) / `@huggingface/transformers` ONNX (`RF-SUB-05` §§2.2, 3.2).
  - **Option C (Tiered Progressive Budget behind `CodeLanguageAnalyzer` & `HybridRetriever` Seams):** Phase 0/1 runs Option A (zero native addons, pure TS/JS `Bun.Transpiler` + `test_impact_edge` static imports + FTS5/Graph 2-way RRF); Phase 2 daemon unlocks Option B (`web-tree-sitter`, `@ast-grep/napi`, `tsgo`/LSP, `sqlite-vec` + Ollama/MLX) with automatic graceful fallback to 2-way `(FTS5 + Graph)`.
- **Pros / Cons:**

| Option | Pros | Cons / Risks |
|---|---|---|
| **A (Zero-Native Pure Bun)** | Works in single-file `scripts/build.ts` bundle; zero `.wasm`/`.node`/Homebrew `sqlite` dependencies. | TS/JS-only (`Bun.Transpiler` blind to Python, Go, Rust, SQL, Swift); no structural MinHash/CST rules (`@ast-grep/napi`); `O(N)` cosine scan caps practical vector scale around `~25k–50k` chunks (`RF-SUB-05` §3.2). |
| **B (Daemon Full Native Stack)** | True multi-language CST (`40+` langs), compiler-accurate `code_call_edge` (`tsgo`/LSP), structural overlap/drift detection, and `sqlite-vec`/HNSW scale. | Requires `substrate-daemon` (`DEC-01` Option C), Homebrew SQLite or `Float32Array` fallback on macOS, and `.wasm`/`.node`/model lifecycle management (`RF-SUB-05` §3.1). |
| **C (Tiered Progressive)** | Immediate Phase 0/1 progress without native build blockers; clean `CodeLanguageAnalyzer` and `HybridRetriever` interfaces avoid rewrite when daemon lands; always degrades gracefully offline. | Must define stable SQLite L1 (`code_call_edge`, `test_impact_edge`, `code_fingerprint`) and RRF contracts up front so Phase 2 enriches rather than breaks Phase 1 queries. |

- **Prerequisites:** `DEC-01` (Option A prevents `setCustomSQLite()`/`@ast-grep/napi`); Spike **P0-4** (Homebrew `/opt/homebrew/opt/sqlite/lib/libsqlite3.dylib` + `sqlite-vec` + Ollama/MLX latency probe) for Option B/C Phase 2.
- **Settled Resolution (`2026-12-04`, `ADR-006`, `decisions.tsv` #12):** **Option C (Tiered Progressive Budget: Tier-0 Pure Bun in Phase 1 -> Tier-1/2 Daemon Multi-Language CST + `sqlite-vec`/Ollama/MLX in Phase 2)**. Sealed by `prototype/agent-intel-daemon/agent-intel.ts` (`intel.*` + `55` tok JIT footer) and `daemon-wal.ts` (`setCustomSQLite` `3.54.1` + 2-way offline degradation).
- **Downstream Architectural Impact:** Controls `package.json` dependencies, `scripts/build.ts` vs `.local-builds/`/`daemon` packaging, multi-language support (Python/Rust/Go/Swift), and whether `test_impact_edge` starts import-only or adds observed coverage + `tsgo`/LSP call hierarchy.

---

### `DEC-05` — Layer-2 Governance Strictness & Push-vs-Pull Context Budget

- **Question:** How strictly should Layer-2 Living Core Governance enforce artifact-to-code/test alignment (`l2.drift_audit`, `verification_receipt` freshness), and how much context may be pushed automatically vs. pulled via tools (`RF-SUB-07` §2)?
- **Concrete Options:**
  - **Option A (Purely Advisory + Strict `<= 600`-Token Keyed Push Ceiling):** Auto-detect `setup-project-workflow` readiness non-destructively; keep `SessionStart` onboarding prefix-pinned; push at most `<= 600` tokens of task-intent `instructions.entry` (`ADR`/`REQ`/`write_lease` pointers); report `l2.drift_audit` warnings passively in `status`/`intel.drift`/`gov.audit` without ever blocking tools or closeout.
  - **Option B (Always-Gated Enforcement + Rich Auto-Push):** Actively block pre-commit/tool completion on stale `STATE.md` gates, orphaned `ADR` boundary violations, or missing `test_anchors`; automatically push richer L2/L3 cards (`~1,500–2,500` tokens) on task/prompt transitions.
  - **Option C (Dual-Mode: Advisory & Cache-Safe `<= 600` tok In-Turn + Gated on Verification/Closeout):** Keep exploration and coding turns completely unblocked and strictly capped at `<= 600` tokens in `ctx.session.instructions.entry` (zero prefix mutation), while enforcing hard verification gates (`verification_receipt.worktree_tree_sha == current_tree_sha`, `REQ-*` -> `test_anchors` coverage, `ADR` boundary check) when transitioning `ticket`/`STATE.md` status to `engineering_verified` or `done` (`RF-SUB-07` §2.3, §3.2).
- **Pros / Cons:**

| Option | Pros | Cons / Risks |
|---|---|---|
| **A (Advisory Only)** | Zero false-positive friction during exploratory prototypes; lowest token tax. | Allows `STATE.md` gate inflation and `REQ-*` test gaps to persist silently (exact anti-pattern observed in `RF-SUB-04` §1.1 & AA reward-hacking checks). |
| **B (Always-Gated + Rich Push)** | Strongest continuous discipline. | High friction during WIP/red TDD phases; larger dynamic pushes risk overflowing Codex's `~2,500`-token `additionalContextLimit` ([Hooks \| OpenAI Developers](https://developers.openai.com/codex/hooks), fetched `2026-12-04`) or diluting prompt attention. |
| **C (Advisory In-Turn / Gated Closeout)** | Protects developer/agent flow during active coding + preserves prompt-cache hit rates; catches stale receipts, tampered test hashes, and unverified `STATE.md` claims at the exact closeout gate. | Requires explicit `status` transition hook/command (`substrate gov verify` or `verify-work` integration) so closeout checks actually run. |

- **Prerequisites:** Layer-2 YAML frontmatter schema + `governance_doc`/`governance_edge` tables (`RF-SUB-07` §2.2) + `verification_receipt` worktree SHA capture (`src/changes/`).
- **Settled Resolution (`2026-12-04`, `ADR-006`, `decisions.tsv` #12):** **Option C (Advisory & `<= 600` tok Cache-Safe `instructions.entry` In-Turn + Gated on `verify-work`/`STATE.md` Closeout)**. Sealed by `hooks-coexistence.ts` (byte-identical `event.system[0]` across 5 turns, `51` tok entry) and `agent-intel.ts` (`verifyCloseoutReceipt`).
- **Downstream Architectural Impact:** Defines whether `l2.drift_audit` emits advisory telemetry vs failing exit codes, shapes async `ctx.session.instructions.entry.put` / Claude `additionalContext` / Codex `thread/inject_items` token budgets, and governs how `hivemind-substrate` itself adopts `setup-project-workflow` (`STRUCTURE.md`, `GLOSSARY.md`, `docs/agents/harness-and-agents.md`).

---

### `DEC-06` — Legacy Prototype & `E1.1..E1.3` / `WF-SUB-10` Transition Policy

- **Question:** Should the team finish owner UAT and `WF-SUB-10` on the current `E1.1..E1.3` codebase before redirecting, or pivot immediately with targeted salvage?
- **Concrete Options:**
  - **Option A (Close Out Legacy `E1.1..E1.3` UAT & `WF-SUB-10` First):** Keep `.planning/STATE.md` (`UAT_PENDING`), execute owner UAT across the current 4-tool surface (`substrate.valve`, `substrate.viewport`, `archive.persist`, `ctx.context-prune`), and implement `WF-SUB-10` (`substrate.recall`/`substrate.zoom`) on `@opencode/plugin@2.0.32` before redirection.
  - **Option B (Immediate Hard Pivot + Full Salvage Extraction):** Mark `E1.1..E1.3` superseded immediately, close `WF-SUB-10` without implementation, salvage core assets (`src/changes/*`, `primitives.ts`, `rpc.ts`, `brief.ts`, `honeycomb/{cochange,pagerank}`), and start a fresh Phase-0 stabilization + redirected `SPEC.md`.
  - **Option C (Targeted Fold — Pivot Immediately While Carrying `WF-SUB-10` Design Invariants Forward):** Declare legacy `E1.1..E1.3` UAT moot/superseded (because `opencode.db` `session_part` blindness, `ensureSyncedDb`, and Steward `opencode.json` opt-out invalidate live UAT on `2.0.32`), salvage core assets, and fold `WF-SUB-10`'s validated 2-call ergonomics (`<= 2` surgical calls, hard `maxTokens`, `delegation_turn.response_blob` indexing, zero child→root collapse, loud unknown-action failure — `.planning/wayfinder/tickets/WF-SUB-10-two-surgical-calls-recall-and-zoom.md:18-45`) directly into Phase-0 remediation and the redirected `SPEC.md`.
- **Pros / Cons:**

| Option | Pros | Cons / Risks |
|---|---|---|
| **A (Finish Legacy UAT First)** | Honors pre-redirection `STATE.md:25-27` queue. | Wastes owner UAT time testing a `2.0.32` plugin that is **blind to all 516 `session_part` sessions**, **blocked in Steward's `opencode.json`**, and **18 minor `@opentui` versions behind** (`RF-SUB-04` §§3–4). |
| **B (Hard Pivot, Drop `WF-SUB-10`)** | Cleanest break from legacy backlog. | Risks losing `WF-SUB-10`'s empirically grounded recall/zoom fixes (`delegation_turn.response_blob` FTS gap, hard `maxTokens`, surface reduction). |
| **C (Targeted Fold into Pivot)** | Avoids dead-end UAT on broken `2.0.32` assumptions while preserving every verified lesson from `RF-SUB-01..03`, `src/changes/`, and `WF-SUB-10` inside the clean redirected architecture. | Updates `STATE.md`, `ROADMAP.md`, and `WF-SUB-10` status (`superseded_folded_into_spec`) under `SPEC-CTL-01`. |

- **Prerequisites:** Settled `DEC-01..DEC-05` + Wave 2 prototype gates (**P0-1..P0-5**, passed).
- **Settled Resolution (`2026-12-04`, `ADR-004`, `ADR-006`, `decisions.tsv` #13):** **Option C (Targeted Fold — Immediate Pivot Superseding `E1.1..E1.3` UAT & Folding `WF-SUB-10` 2-Call / Hard-`maxTokens` / `response_blob` FTS / No-Child-Collapse / Loud-Error Invariants + `src/changes/` into `SPEC-CTL-01`)**.
- **Downstream Architectural Impact:** Supersedes `E1.1..E1.3` UAT, consolidates agent tools to `substrate.{intel,trace,recall,resolve,valve,gov}` (`zoom` retired in favor of `resolve`; `archive.persist` & `ctx.context-prune` retired in `E2.0`), and updates `.planning/ROADMAP.md` / `STATE.md`.

---

## Part C — Prototype Verification Gates (Passed in Wave 2)

| Gate ID | Empirical Spike & Scope | Measured Wave 2 Prototype Result | Status | Blocks |
|---|---|---|---|---|
| **P0-1 / R3-ACP-2** | **`session_part` + `kv` Schema Sync & Normalization** (`prototype/agent-intel-daemon/part-ingestion.ts`) | Host read-only query on `msg_23c839da9001xj2fYgwCYznv35` (`48` parts ordinal-ordered) + `200` Steward UTF-16BE `kv` bindings decoded; `0` host DB writes; loud `SessionPartSchemaDriftError` on missing table/col. | **PASS** | `DEC-01..06` |
| **P0-2** | **Steward Co-Load & `NATIVE_CONSUMED_KEY` Smoke Gate** (`prototype/agent-intel-daemon/hooks-coexistence.ts`) | `context` hook `0.0702 ms` p95 (`< 2 ms`); `NATIVE_CONSUMED_KEY` 100% preserved across Steward providers; `event.system[0]` byte-identical across 5 turns; `instructions.entry` `51` tok (in-memory mock); `compaction` yields on `event.result`. *(Real `@opencode/plugin@2.4.2+` async `instructions.entry.put` + live Steward co-load gated at `E2.0` Live Gate.)* | **PASS** (mocked seam) | `DEC-02`, `FF3` |
| **P0-3 / Human UX** | **Human Coordination Cockpit & Dual-Persona Gate** (`prototype/human-cockpit/`) | `8 pass, 0 fail` across `1,029 expect()` calls (`tsc` exit `0`); `0` banned strings/clipped tabs at `100x32` & `120x36`; `46` `registry@main` + `41/41` `v1-verified` matrix (`PROTOCOL_VERSION = 1`) + explicit `quarantine.json` merge + 3-state `integrityPolicy` + `agy 1.5.23` override; dynamic catalog NL steering/handoff (`0` foreign IDs, `< 1,200` tok); honest verified vs claimed labels. *(Live `@opentui/solid@0.9.x` `KeymapLayer` compiles in `E2.0`; live `@opencode/client` dispatch & async `[y]` runner gated at `E2.1` Live Gate.)* | **PASS** (UX spike) | `E2.1` |
| **P0-4** | **Daemon WAL, `setCustomSQLite` & RRF Stress** (`prototype/agent-intel-daemon/daemon-wal.ts`) | `setCustomSQLite("/opt/homebrew/opt/sqlite/lib/libsqlite3.dylib")` (`3.54.1`) + `EffectWorker` WAL + `50` `{ readonly: true }` RRF queries: `0` `SQLITE_BUSY`, `0.413 ms` p95, offline 2-way degradation proved. *(Real `sqlite-vec` / Ollama / `web-tree-sitter` / `@ast-grep/napi` daemon load gated at `E2.5` Live Gate.)* | **PASS** (WAL spike) | `DEC-01`, `DEC-04` |
| **P0-5 / R3-ACP-1,3** | **ACP Registry, Integrity Verdict & Dialect Normalization** (`prototype/agent-intel-daemon/acp-registry-spike.ts`, `agent-intel.ts`) | `6` featured + `46` registry entries resolved; fail-closed `ArtifactSha256MismatchError` (extended in `SPEC.md` `REQ-CTL-11` to 3-state `ArtifactIntegrityVerdict` + explicit `quarantine.json` merge keyed by client-resolved `RegistryHarnessId`); `0`-rule standard ACP vs dialect-gated Devin/Agy; `intel.*` (`<= 600` tok), `55`-tok JIT footer, loud `"bogus"` error, `verifyCloseoutReceipt` stale rejection. *(Live Tier-2 harness wire capture — Claude Code `PostToolBatch`/`FileChanged`, Cursor `.cursor/hooks.json`, Codex `app-server` `thread/inject_items` — gated at `E2.5` Live Gate.)* | **PASS** (ACP/L1 spike) | `DEC-03`, `E2.5` |

---

## Decision Summary Sheet (Settled `2026-12-04`)

| Decision | Topic | Settled Resolution | Evidence & ADR |
|---|---|---|---|
| `DEC-01` | Target Form Factor & Phasing | **Option C (`FF3`) via Phased Path A** (Thin-Plugin & Cockpit -> Extract Daemon -> Multi-Harness UI) | `ADR-004`, `daemon-wal.ts` |
| `DEC-02` | Steward Integration Boundary | **Option A** (Separate Co-Plugins over typed `kv` / RPC / Daemon) + **Hybrid ACP Registry** | `ADR-004`, `ADR-005`, `hooks-coexistence.ts` |
| `DEC-03` | 8-Harness Rollout Priority | **Option A** (Tier 1 OpenCode + Steward/ACP -> Tier 2 Claude/Codex/Cursor/T3) | `ADR-005`, `part-ingestion.ts`, `acp-registry-spike.ts` |
| `DEC-04` | L1 / L3–L4 Runtime Budget | **Option C** (Tier-0 Pure Bun in `E2.0–E2.3` -> Tier-1/2 Daemon AST/LSP/`sqlite-vec` in `E2.5`) | `ADR-006`, `agent-intel.ts`, `daemon-wal.ts` |
| `DEC-05` | L2 Governance & Context Budget | **Option C** (Advisory + `<= 600` tok cache-safe `instructions.entry` in-turn; gated closeout) | `ADR-006`, `hooks-coexistence.ts`, `agent-intel.ts` |
| `DEC-06` | Legacy `E1.1..E1.3` & `WF-SUB-10` | **Option C** (Immediate Pivot + Fold `WF-SUB-10` & `src/changes/` invariants into `SPEC-CTL-01`) | `ADR-004`, `ADR-006`, `SPEC.md` |
