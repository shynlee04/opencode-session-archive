---
id: WF-SUB-12
kind: wayfinder
uri: hm://coding-projects/hivemind-substrate/wayfinder/WF-SUB-12
title: "Redirection Directives: Package Boundaries, Freeze/Retire List, Salvage Seams, L1-L4 & Steward Contracts, and Phase-0 -> to-spec Roadmap"
status: active_spec_ready
date: 2026-12-04
owner: Wave-3-Spec-Synthesizer
depends_on:
  - RF-SUB-04
  - RF-SUB-05
  - RF-SUB-06
  - RF-SUB-07
  - RF-SUB-08
  - RF-SUB-09
  - REDIRECTION-DECISION-MAP
  - prototype/human-cockpit
  - prototype/agent-intel-daemon
---

# WF-SUB-12 — Redirection Directives for `hivemind-substrate`

Actionable architectural, packaging, cleanup, and sequencing directives converting Wave 1–3 research (`RF-SUB-04..09`), settled decisions (`DEC-01..DEC-06` + Hybrid ACP Registry in `REDIRECTION-DECISION-MAP.md`), and Wave 2 prototype proof (`prototype/human-cockpit/`, `prototype/agent-intel-daemon/`) into [`.planning/SPEC.md`](../SPEC.md) (`SPEC-CTL-01`) and [`CONTROL-PLANE-BLUEPRINT.md`](../architecture/CONTROL-PLANE-BLUEPRINT.md) for the next team's `/to-tickets` and E2E TDD implementation.

**Execution Gate:** `DEC-01..DEC-06`, Wave 2 prototype spikes (`16 pass, 1,114 expect()`), and independent Stage-1 `spec-review` ([`.planning/reviews/SPEC-REVIEW.md`](../reviews/SPEC-REVIEW.md)) are **`PASS`**. Production `src/` edits begin once tickets are sliced under `E2.0..E2.5` (`CTL0..CTL5`) and authorized.

---

## 1. Repository & Package Positioning Relative to `hivemind-steward-oc-devin-dev`

### DIR-PKG-01 — Maintain Two Separate Repositories with Disjoint Custody
- **Custody boundary (`RF-SUB-04` §2.3, `RF-SUB-06` §4.3, `RF-SUB-07` §4.4):**
  - **`hivemind-steward-oc-devin-dev` owns execution & ACP delegation:** Harness-as-Model provider registration (`devin-native`, `antigravity-native`), ACP v1/v2 canonical spine (`../hivemind-steward-oc-devin-dev/src/protocol/`, `src/core/`), `kv` binding writes (`bindings/*`, `root-bindings/*`), pre-turn catalog discovery, and permission relays — while explicitly forbidding any Steward Settings page or Settings RPC under `REQ-HM-10` / `REQ-HM-21` (`../hivemind-steward-oc-devin-dev/.planning/SPEC.md:183-184,272-274,339-341`, quarantined in `legacy/`, with zero active `@opencode/plugin/gui` `SettingsPage` usages in `src/`), keeping `../hivemind-steward-oc-devin-dev/tui.tsx:1-6` a 6-line no-op and completing Steward's Phase 4 de-bloat (shedding its ~60% replaceable bloat across `148` active `src/` code files / `39,569` LOC + `59,214` LOC `legacy/` — hardcoded `1.4.3` `ANTIGRAVITY_REGISTRY`, `cross-os-archive.mjs`, `< 500`-LOC shredding across `75` `src/opencode/` files, `8/11` unused runtime deps, Freebuff remnants at `src/wire-dialect.ts:29-176`, and `1,168` LOC Antigravity disk watchers inside `src/opencode/` — down to `<= 42` files / `<= 15,500` LOC per `../hivemind-steward-oc-devin-dev/.planning/research/2026-12-03-t3code-antigravity-acp-comparison.md:1-135`). Consequently, any future GUI `SettingsPage` or control-plane panel either belongs in `hivemind-substrate` or requires an explicit Steward `SPEC.md` amendment.
  - **`hivemind-substrate` owns L1–L4 memory, intelligence, governance & inspection:** Layer-1 Code/Test Intelligence, Layer-2 Living Core Governance, Layer-3 Project Synthesis KB, Layer-4 Cross-Harness Trajectory Control Plane (`src/changes/` attribution + RRF recall), TUI inspection (`tui.tsx` + `src/tui/*` upgraded to `@opencode/plugin@2.4.x` / `@opentui/solid@0.9.x`), and (under `DEC-01` `FF3`) `substrate-daemon` + standalone Web/TUI Inspector + `@opencode/plugin/gui` `Server`/`Panel` wrapper.
  - **Shared Zero-Runtime-Dep `@hivemind/acp-contract` Seam:** Connect both repos via a lightweight pure-TS contract module holding Registry/Provenance schemas (`RegistryHarnessId`, `ArtifactIntegrityVerdict`), Canonical ACP v2/v1 event types, declarative `STANDARD`/`DEVIN`/`ANTIGRAVITY_SPELLINGS`, and typed Steward `kv` binding schemas — eliminating cross-repo schema drift while keeping execution and control-plane runtimes strictly disjoint (`DEC-02` Option A).

### DIR-PKG-02 — Unblock Steward Coexistence (`../hivemind-steward-oc-devin-dev/opencode.json:6-8`)
- `../hivemind-steward-oc-devin-dev/opencode.json:6-8` currently disables Substrate via `"-/Users/MAC/Documents/coding-projects/hivemind-substrate/.local-builds/d98f0f41..."` because of Substrate's unscoped `context` hook collision (`NATIVE_CONSUMED_KEY`) and synchronous read-path `ensureSyncedDb` (`RF-SUB-04` §2.3, `RF-SUB-06` §4.3).
- **Mandatory prerequisites before requesting Steward re-enablement:**
  1. Scope `ctx.session.hook("context")` (`src/plugin.ts:1324-1338`) away from `devin-native`, `antigravity-native`, and any foreign native-delegation provider.
  2. Eliminate synchronous `ensureSyncedDb` (`src/plugin.ts:393-448,1047`) from all read/viewport paths.
  3. Skip Substrate `compaction` injection whenever `event.result !== undefined` (`../hivemind-steward-oc-devin-dev/src/delegation/native-registration.ts:444-534`).
  4. Replace regex heuristics over `opencode.db` `kv` (`5,799` of `5,905` live rows belong to Steward, `RF-SUB-04` §4.1) with a typed read-only schema aligned to `../hivemind-steward-oc-devin-dev/src/core/native-binding.ts`.
  5. Pass **Spike P0-2** (joint OpenCode co-load test confirming intact `NATIVE_CONSUMED_KEY` hashes and `< 2 ms` hook latency).

### DIR-PKG-03 — Multi-Entrypoint Package & Daemon Distribution Split
- Upgrade `package.json:66-77` from `@opencode/*@2.0.32` + `@opentui/*@0.5.17` to **`@opencode/*@2.4.4` + `@opentui/{core,solid}@0.9.12` + `solid-js@1.9.17`** (`RF-SUB-04` §3.1–3.3).
- Preserve `scripts/build.ts:7-39`'s zero-external-dep constraint **strictly for the thin OpenCode server edge** (or `.local-builds/` staging via `scripts/local-build.mjs`), while compiling `./gui-experimental` as a separate CommonJS bundle (`dist/gui-experimental.cjs`) via Vite `gui()` (`@opencode/plugin/gui/vite` — keeping `effect`, `solid-js*`, `@opencode/client*`, `@opencode/plugin/gui*` external without subpath imports like `effect/Schema`, per [GUI | OpenCode](https://opencode.ai/docs/build/plugins/gui/), fetched `2026-12-04`, section "Build with Vite") and isolating native addons (`web-tree-sitter`, `@ast-grep/napi`, `sqlite-vec` via `setCustomSQLite`) strictly inside `substrate-daemon` (`RF-SUB-05` §3.1, `RF-SUB-06` §5.3).

---

## 2. Immediate Freeze & Retirement Directives (Dead / Contradicted Surfaces)

The following surfaces are empirically verified as defective, superseded, or hazardous (`RF-SUB-04` §§1.2–1.3, §4.1) and MUST be frozen from further feature additions immediately and retired in Phase 0:

| Target (`File:Line / Symbol`) | Defect / Contradiction Verified on Disk | Retirement / Repair Directive |
|---|---|---|
| `AGENTS.md` architecture-table references to `.opencode/plugins/context-prune.ts`, `.opencode/plugins/compaction-continuity.ts` | `.opencode/plugins/` was already empty on disk (`total 0`) and `scripts/build.ts` cleans legacy plugin files (`RF-SUB-04` §1.3). | **Retired.** Stale prototype references removed from `AGENTS.md`. |
| `src/plugin.ts:393-448,1047` (`ensureSyncedDb`) + `src/cli.ts:258,1151` (`new Database`) | Runs synchronous `persist()` + full FTS rebuild on 10/12 read `viewport` calls; CLI opens `index.sqlite` read-write on read queries (`RF-SUB-04` §1.2–1.3). | **Delete sync-on-read.** Force `{ readonly: true }` on all read tools, CLI queries, and TUI/GUI panels (`RF-SUB-07` `L1-DIR-01`). |
| `src/plugin.ts:1299-1315` (`executeViewport` fallthrough) + `src/cli.ts:1136-1137` | Unknown `action` silently falls back to `status`; unknown CLI flags are silently dropped (`RF-SUB-04` §1.2). | **Retire silent fallbacks.** Reject unknown actions/flags with structured validation errors (`L1-DIR-07`, `WF-SUB-10` invariant). |
| `src/plugin.ts:1324-1338` + `src/archive/valve.ts:1520-1611` (`applyContextHookInMemory`) | Unscoped `context` hook mutates `event.messages` and unshifts dynamic text into `event.system[0]`, breaking Steward `NATIVE_CONSUMED_KEY` & prompt-cache prefixes (`RF-SUB-04` §2.3, `RF-SUB-05` §1.6). | **Freeze opportunistic mutation.** Scope away from foreign/Steward providers; stop mid-turn prefix unshifts; migrate dynamic signals to `ctx.session.instructions.entry.put` (`L2-DIR-02`, `L4-DIR-03`). |
| `src/archive/valve.ts:21` (`KEEP_RESULT`) + `:1464,1482` (`persistBlobsToDisk: false`) | Exempts delegation tool outputs from pruning and disables blob disk persistence on 65% auto-prune (`RF-SUB-04` §1.2–1.3). | **Retire both.** Persist pruned blobs cleanly to `blobs/<sha>.txt` and allow step-watermark pruning on settled delegation outputs (`L4-DIR-03`). |
| `src/archive/valve.ts:881-909` (`WorkingSetValve.resolveBlob`) | Ignores `maxTokens`/`query` parity implemented only in `src/plugin.ts:908-948` (`RF-SUB-04` §1.2). | **Enforce hard `maxTokens` + `query` filtering** inside `resolveBlob` itself (`WF-SUB-10` invariant). |
| `src/viewports/semantic-digest.ts:689-702,996-1163,1323-1329` | Hardcoded 2-bug-string "decision" regexes; `DELETE FROM ...` full rebuilds; omits `delegation_turn.response_blob`; root-collapse bias (`RF-SUB-04` §1.2–1.3). | **Retire regex extractors & full `DELETE` rebuilds.** Replace generic OpenCode message FTS with OpenCode `SessionSearchIndex` awareness (`opencode@v2.4.2:packages/core/src/session/search-index.ts:1-90`); index `delegation_turn.response_blob` + L1–L4 entities incrementally (`L4-DIR-01`). |
| `src/viewports/continuity.ts:2100-2117` | Dead `LIKE` search branch (`RF-SUB-04` §1.2–1.3). | **Delete** during `continuity.ts` decomposition. |
| `src/archive/index-db.ts` (`milestone`, `snapshot_artifact`, `spill_artifact`) | Historical 0-row tables `(historical 2026-10-19 audit: FEATURE-MAP.md)` (`RF-SUB-04` §1.3). | **Verify zero active readers/writers** and prune or consolidate into `trajectory_item` / `trajectory_edit_attribution` / `blob_ref`. |
| `src/changes/model.ts:251-253` (`estimateTokens`) | Duplicate helper diverging from `src/archive/primitives.ts:51-54` (`RF-SUB-07` §1.3). | **Delete duplicate;** import canonical primitive from `src/archive/primitives.ts` (dogfooding L1 `intel.similar`). |
| `src/changes/host-ledger.ts:651-653` (`patch`/`apply_patch` hashing) | Circularly hashes current on-disk bytes (`diskText`) as expected `after` and stamps `scope: "file"`. | **Apply patch hunks to baseline/prior content** (or stay honest `scope: "fragment"` when unapplicable); never circularly hash disk bytes (`REQ-CTL-01`). |
| `src/changes/model.ts:531-545,675-681,696-702,289` & `src/changes/git.ts:349,496` | `--commit` stamps `agent_sealed` without verifying `runLedger`; baseline external deletions (`current === null && mtime === 0`) classify as `pre_existing` + `fresh`; `**/credentials*` blocks `src/auth/credentials.ts` as `secret`; `@wtName/...` linked-worktree paths fail `readFileDiffExcerpt` & sealed-commit lookup. | **Fix all 4 bugs in `E2.0` (`REQ-CTL-01`):** require `runLedger`/actor provenance for `agent_sealed` (else `owner_or_external`); classify baseline external deletions as `owner_or_external` + `stale`; narrow secret globs to credential data/config files (`credentials.{json,yml,yaml,toml,ini,env,txt}`, `.env*`, `*.{pem,key,p12}`); resolve `@wtName/...` via worktree-root lookup map. |
| `src/honeycomb/cochange.ts:426`, `src/honeycomb/ast-skeleton.ts:1275` & `src/changes/model.ts:486-487` | Hardcoded `pathPrefix ?? "src/"` and `subDir = "src"` omit root entrypoints (`index.ts`, `tui.tsx`), `test/**`, and `.planning/**` from co-change & structural graphs; session-edited Layer-2 governance docs fall into passive `context`. | **Enforce 3-Sector `Planning <-> Code <-> Test` Parity (`REQ-CTL-08`):** remove `src/`-only defaults and elevate session-edited Layer-2 governance artifacts (`SPEC.md`, `ADR-*`, `GLOSSARY.md`, `tickets/*.md`) to active `governance`/`material` signals. |

---

## 3. Salvage Extraction & Module Decomposition Boundaries

### DIR-SAL-01 — Core Salvage Assets (Preserve & Harden)
1. **`src/changes/{model,git,host-ledger,store,trace}.ts` (`3,360` LOC):** Highest-value differentiating asset in the repo (project-agnostic git/worktree diffs, `HEAD`-seeded edit SHA-256 hash-chains, verification `evidence`, subagent `actors`, and 2-call `trace` disclosure `<= 800` tok). Fix `host-ledger.ts` (`session_part` join + honest patch hunk application at `:651-653`), `model.ts` (ledger-backed `--commit` at `:531-545`, external baseline deletions at `:675-681,696-702`, narrowed secret globs at `:289`, Layer-2 governance materiality at `:486-487`), and `git.ts` (`@wtName/...` worktree-root lookup at `:349,496`), and map its output directly onto canonical `trajectory_edit_attribution` (`RF-SUB-07` §4.1, `REQ-CTL-01`).
2. **`src/archive/primitives.ts` (`439` LOC) & `src/archive/layout.ts` (`17` LOC):** Canonical SHA-256, path normalization, token estimation, and `.session-archive/` lane safety.
3. **`src/rpc.ts` (`195` LOC) & `src/viewports/brief.ts` (`558` LOC):** Clean RPC seam (`Rpc.portable`) for TUI/CLI/daemon bridging and bounded implementor brief assembly.
4. **`src/honeycomb/{cochange,pagerank}.ts`:** Proven algorithmic core (`git_cochange` + `Float64Array` PageRank), upgraded for **3-Sector `Planning <-> Code <-> Test` parity** (removing hardcoded `pathPrefix ?? "src/"` at `cochange.ts:426` and `subDir = "src"` at `ast-skeleton.ts:1275`) and shifted from synchronous read triggers into the async `effect_outbox`.
5. **`scripts/local-build.mjs` (`490-496`):** Content-addressed `.local-builds/<sha>/` staging harness for multi-file plugin + `node_modules` testing.

### DIR-SAL-02 — Mandatory Decomposition of All 9 Oversized Monoliths (`>= 1,000` LOC -> `< 600` LOC)
Every file violating `AGENTS.md` / HQ §6's `< 1,000` LOC ceiling (`RF-SUB-04` §1.1) MUST be split along deep-module boundaries during Phase 0/1:
- `src/viewports/continuity.ts` (`2,267` LOC) -> `compaction-packet.ts`, `continuity-queries.ts`, `provenance-view.ts`
- `src/archive/valve.ts` (`1,955` LOC) -> `valve-state.ts`, `context-hook.ts`, `blob-resolver.ts`
- `src/honeycomb/ast-skeleton.ts` (`1,915` LOC) -> `analyzer-contract.ts`, `ts-bun-analyzer.ts`, `skeleton-renderer.ts` (+ Phase-2 daemon `cst-tree-sitter.ts`)
- `src/viewports/semantic-digest.ts` (`1,861` LOC) -> `digest-incremental.ts`, `rrf-recall.ts` (retiring regex heuristics)
- `src/plugin.ts` (`1,754` LOC) -> `plugin.ts` (thin entry `< 250` LOC), `tool-router.ts`, `lifecycle-hooks.ts`, `background-worker.ts`
- `src/archive/normalize.ts` (`1,464` LOC) -> `part-normalizer.ts` (`session_part`-first), `delegation-extractor.ts`, `blob-sink.ts`
- `src/archive/index-db.ts` (`1,299` LOC) -> `schema-ddl.ts`, `watermark-repo.ts`, `outbox-repo.ts`
- `src/changes/model.ts` (`1,254` LOC) -> `changes-types.ts`, `hash-chain-solver.ts`, `evidence-classifier.ts`
- `src/cli.ts` (`1,230` LOC) -> `cli.ts` (strict arg parser), `cli-renderers.ts`, `daemon-ctl.ts`

Enforce module boundaries structurally (mirroring `../hivemind-steward-oc-devin-dev/test/phase3-boundaries.test.ts` and `t3code@7b7ca65f9a:docs/internals/03_providers.md:22-26`): e.g., `src/tui/**` never imports `bun:sqlite`; read query modules never import writable DB constructors; L1 analyzers never depend on OpenCode plugin types.

---

## 4. Layer-by-Layer (L1–L4) & Cross-Layer Operational Directives

### DIR-L1 — Code & Test Intelligence (Augmenting Native `rg`/`glob`/`shell`)
1. **Single-Writer `effect_outbox` Indexing:** Trigger incremental L1 updates exclusively via debounced fs-watcher (daemon), `execute.after` / `FileChanged` / `afterFileEdit` hooks, Git `post-commit` / `idle` deltas, and test-runner completions — gated by `(path, sha256(bytes))` (`RF-SUB-07` `L1-DIR-02..03`).
2. **Tiered `CodeLanguageAnalyzer` & 3 New SQLite Tables:** Run Tier-0 `Bun.Transpiler` (Phase 0/1) -> Tier-1 `web-tree-sitter` + `@ast-grep/napi` + Tier-2 `tsgo`/LSP/SCIP (Phase 2 daemon) into `code_call_edge`, `test_impact_edge`, and `code_fingerprint` (`norm_cst_sha256` + 64x `uint32` MinHash) (`RF-SUB-07` `L1-DIR-04..05`).
3. **4 Bounded Agent Signals (`<= 400–800` tok, `codemode: true`):** Expose `intel.impact` (minimal test set + blast radius + hidden `git_cochange`), `intel.similar` (pre-authoring duplicate probe), `intel.drift` (boundary/cycle/`>700`/`>1000` LOC/stale-export checks), and `intel.overview` (`[path:L1-L2]` jumps for `read`/`rg`) (`RF-SUB-07` `L1-DIR-06..07`).

### DIR-L2 — Living Core Governance & Artifacts
1. **Bootstrap `hivemind-substrate` Own Layer-2 Parity First:** Add YAML frontmatter to `STATE.md` and `ROADMAP.md`, maintain `STRUCTURE.md`, `GLOSSARY.md`, `docs/agents/harness-and-agents.md`, and `.agents/{rules,skills}.json` aligned to `/Users/MAC/Documents/coding-projects/.agents/skills/setup-project-workflow/SKILL.md:1-124` and `../hivemind-steward-oc-devin-dev/.planning/SPEC.md:1-360` (`RF-SUB-04` §1.1, §2.2).
2. **Standardized YAML Frontmatter & `hm://` URI Graph:** Index `SPEC`, `ADR`, `GLOSSARY`, `STATE`, `STRUCTURE`, `tickets/*.md`, `code_anchors`, and `test_anchors` into `governance_doc` and `governance_edge` (`RF-SUB-07` §2.2, §4.2).
3. **Cache-Safe Onboarding & Drift Audits:** Keep `SessionStart` onboarding prefix-pinned, push dynamic task-intent pointers (`<= 600` tok) asynchronously via keyed `ctx.session.instructions.entry.put` / `thread/inject_items` / `additionalContext`, and run `l2.drift_audit` to catch stale path/symbol anchors, unverified `REQ-*`, violated `ADR` boundaries, `STATE.md` gate inflation, and overloaded `GLOSSARY.md` terms (`RF-SUB-07` `L2-DIR-01..02`, §2.3).

### DIR-L3 — Project Synthesis Knowledge-Base
1. **Task-Conditional Index Over Exact-Pin `references` & Skills:** Track `opencode.json` `references` HEADs vs installed `node_modules` pins (`resolve-references.mjs inspect-ref`, flagging e.g. `opencode@v2@4617210822` lagging `2.4.2` `./gui*`), surface `<= 150`-token skill hints filtered by `skill_load_ledger`, and preserve `UNKNOWN / UNVERIFIED` spans on `RF-*` entries (`RF-SUB-07` §3.1).
2. **Grounded `kb_error_pattern` & 3-Way Validation:** Replace regex decision guessing with paired `(failing tool/verification_receipt)` -> `(src/changes/ repair diff -> passing receipt)` records, promoting `recurrence_count >= 2` into Layer-1 structural rules; enforce 3-way SDK verification (`node_modules .d.ts` + `inspect-ref` + dated live doc URL) and tamper-evident `verification_receipt` (`git_head_sha`, `worktree_tree_sha`, `test_files_sha256_json`) (`RF-SUB-07` §3.2).

### DIR-L4 — Trajectory Control Plane
1. **Canonical `trajectory_*` Projection & `Command -> Event -> Outbox`:** Implement `trajectory_session`, `trajectory_turn`, `trajectory_item`, `trajectory_edit_attribution`, `verification_receipt`, `provenance_edge`, `command_receipt`, and `effect_outbox` (`RF-SUB-07` §§4.1, 5.2).
2. **Respect Stable Seam Boundaries Across All 8 Harnesses:**
   - *Tier 1:* OpenCode (`opencode.db` `session_part` + `kv` + plugin hooks), Steward-hosted Devin & Antigravity (`kv` + ACP v1/v2 via `@hivemind/acp-contract`), and generic ACP v1/v2 (`@agentclientprotocol/sdk` dual router + Steward `src/protocol/` + ACP Registry `registry.json` explicitly merged with `quarantine.json`, `v1-verified` matrix caveat per `protocol_matrix.py:51,239`, client-resolved `RegistryHarnessId` keying per `v2/security.mdx:13`, and 3-state `ArtifactIntegrityVerdict`).
   - *Tier 2:* Claude Code (`hooks` `PostToolBatch`/`FileChanged` + Agent SDK / `claude-agent-acp`), Cursor (`agent acp` + `.cursor/hooks.json`), Codex (`codex app-server` `thread/*`/`item/*`/`thread/inject_items` + `hooks.json`), and T3 Code (read-only `~/.t3/userdata/statev2.sqlite`).
   - **Strict non-coupling rule:** Never write parsers coupled to undocumented private stores marked **`UNKNOWN / UNVERIFIED`** (`~/.claude/projects/.../*.jsonl`, Cursor `state.vscdb`, `~/.codex/*.sqlite`/rollout JSONLs — `RF-SUB-05` §1.5, `RF-SUB-07` §4.1).
3. **3-Ranker RRF Hybrid Recall (`k = 60`):** Fuse FTS5 BM25 (scoped to `delegation_turn.response_blob`, `trajectory_item.summary`, L1 symbols, L2 docs, L3 patterns — not duplicating OpenCode `SessionSearchIndex`) + optional dense cosine (`Float32Array` in-plugin or `sqlite-vec` + Ollama/MLX in daemon, degrading cleanly to 2-way offline) + 1–2 hop graph & recency prior (`RF-SUB-07` `L4-DIR-01..02`).

---

## 5. Sequenced Phase-0 Spike -> `grill-with-docs` -> `to-spec` Readiness Roadmap

```text
[Gate 0 (SETTLED): DEC-01..DEC-06 + Hybrid ACP Registry + 6 src/changes fixes settled in REDIRECTION-DECISION-MAP.md & decisions.tsv #8..14]
   │
   ├──> [Wave 2 Empirical Spikes (PASSED): prototype/human-cockpit/ & prototype/agent-intel-daemon/]
   │      • P0-1: session_part + Steward kv read-only ingestion (part-ingestion.ts)
   │      • P0-2: <2ms Steward-scoped context hook + cache-prefix & compaction yield (hooks-coexistence.ts)
   │      • P0-3: Zero-leak 4-tab Human Coordination Cockpit + NL router (human-cockpit/)
   │      • P0-4/P0-5: Daemon WAL setCustomSQLite + RRF + ACP Registry SHA-256 + intel.* (daemon-wal.ts, agent-intel.ts)
   │
   ├──> [Wave 3 Governance & Spec Alignment (COMPLETE): .planning/SPEC.md, CONTROL-PLANE-BLUEPRINT.md, ADR-004..006]
   │      • Aligned STATE.md, ROADMAP.md (E2.0..E2.5), STRUCTURE.md, GLOSSARY.md, docs/agents/*.md, AGENTS.md
   │      • Marked E1.1..E1.3 & WF-SUB-10 superseded_folded_into_spec per DEC-06
   │
   └──> [Next Gate: independent spec-review (PASS) -> /to-tickets (CTL0..CTL5) -> Single Owner Frontier Approval -> E2.0..E2.5 TDD]
```

### Readiness Checklist (Wave 1–3 Status)
- [x] Decisions `DEC-01..DEC-06`, ACP Registry hybrid policy (`v1-verified`, `ArtifactIntegrityVerdict`, `quarantine.json` merge, `@hivemind/acp-contract`), and 6 verified `src/changes/`/`src/honeycomb/` fixes settled and recorded in `.planning/decisions.tsv` (`8..14`), `.planning/SPEC.md`, and `ADR-004..006`.
- [x] **Spike P0-1 (`part-ingestion.ts`)** passed: `session_part` (`48` ordinal parts on `msg_23c839da9001...`) + `200` Steward `kv` bindings read-only (`0` host writes).
- [x] **Spike P0-2 (`hooks-coexistence.ts`)** passed (mocked seam): `0.0702 ms` p95 `context`, `NATIVE_CONSUMED_KEY` intact, byte-identical `event.system[0]`, `51` tok `instructions.entry`. *(Live `@opencode/plugin@2.4.2+` async `instructions.entry.put` + real Steward co-load gated at `E2.0` Live Gate.)*
- [x] **Spike P0-3 / Human UX (`prototype/human-cockpit/`)** passed (pure-ASCII UX spike): `8 pass` (`1,029` asserts), `0` banned strings at `100x32` / `120x36`, dynamic catalog NL routing, `quarantine.json` & 3-state `integrityPolicy`. *(Live `@opentui/solid@0.9.x` `KeymapLayer` gated at `E2.0` Live Gate; live `@opencode/client` dispatch & async `[y]` runner gated at `E2.1` Live Gate.)*
- [x] **Spikes P0-4 / P0-5 (`daemon-wal.ts`, `agent-intel.ts`, `acp-registry-spike.ts`)** passed (WAL/L1/ACP spike): WAL `0` `SQLITE_BUSY`, `0.413 ms` p95 RRF, `intel.*`, fail-closed SHA-256, dialect normalization. *(Real `sqlite-vec`/Ollama/`web-tree-sitter`/`@ast-grep/napi` + live Tier-2 `P0-5` wire capture gated at `E2.5` Live Gate.)*
- [x] Authoritative `.planning/SPEC.md` (`status: approved_ready_for_ticketing`), `CONTROL-PLANE-BLUEPRINT.md`, `STRUCTURE.md`, `GLOSSARY.md`, `PROJECT.md`, `ROADMAP.md`, `STATE.md`, `.agents/{rules,skills}.json`, and `docs/agents/harness-and-agents.md` aligned; independent Stage-1 `spec-review` recorded **`PASS`** at `.planning/reviews/SPEC-REVIEW.md` — ready for `/to-tickets` (`CTL0..CTL5`).
