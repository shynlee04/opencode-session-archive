---
id: ADR-013
kind: adr
uri: hm://coding-projects/hivemind-substrate/architecture/ADR-013
title: "Thin Local-Run Vector Embedded Memory (MemPalace-Inspired), Dual Main/Subagent Session Warm-Up & Strict 4-Tool Cross-Platform MCP Surface"
status: accepted
date: 2026-12-06
epic: E4
amends:
  - ADR-007
  - ADR-009
preserves:
  - ADR-004
  - ADR-005
  - ADR-012
evidence:
  - .planning/research/RF-SUB-11-live-session-forensics-and-e3-premise-failure.md
  - .planning/research/RF-SUB-12-bun-onnx-embedder-spike.md
  - .planning/architecture/PRODUCT-REDESIGN-E4.md
  - .planning/architecture/DOMAIN-MODEL-E4.md
  - .planning/architecture/CODEBASE-DESIGN-E4.md
  - .planning/architecture/ADR-012-living-artifact-skills-nested-loops-and-ecosystem-laws.md
---

# ADR-013: Thin Local-Run Vector Embedded Memory (MemPalace-Inspired), Dual Main/Subagent Session Warm-Up & Strict 4-Tool Cross-Platform MCP Surface

- **Status:** `accepted` — Accepted on `2026-12-06` following owner HITL ratification of `D-E4-1..D-E4-8`, pre-`E4.4` Bun ONNX spike confirmation ([`RF-SUB-12`](../research/RF-SUB-12-bun-onnx-embedder-spike.md)), and independent `spec-review` Pass #2 `PASS` ([`SPEC-REVIEW-E4.md`](../reviews/SPEC-REVIEW-E4.md)) on `SPEC-E4-01`.
- **Date:** 2026-12-06
- **Amends / Refines:** [`ADR-007`](./ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md) (upgrades FTS5-only recall to relevance-gated 4-signal local vector + FTS5 + graph + temporal hybrid recall; replaces OpenCode-only `ctx.tool.transform` tool divergence with one canonical cross-platform MCP contract) and [`ADR-009`](./ADR-009-dual-engine-code-atlas-and-zero-ceremony-programmatic-projection.md) (elevates E3's `Hop-0` orientation into MemPalace-inspired `L0/L1` Main & Subagent Session Warm-Up and consolidates MCP strictly to `4` tools).
- **Preserves:** [`ADR-004`](./ADR-004-hybrid-daemon-and-steward-coplugin-boundary.md), [`ADR-005`](./ADR-005-acp-registry-hybrid-and-tiered-harness-rollout.md), KV-prefix-cache protection (zero mid-session `event.messages` or `event.system[0]` mutation), zero `eager: true` global MCP flag, and out-of-repo `~/.hivemind/` single-daemon custody.

## Context

Three compounding gaps remained in agent recall, session warm-up, and cross-platform tool ergonomics:

1. **Keyword-Only FTS5 Misses Natural-Language Intent & Cross-Entity Connections:** E3's `hivemind_fts` matches only exact lexical tokens. When a user prompts *"Continue with the rethinking product designs why it fail"* or an agent asks *"where did we hit the duplicate permission ID bug in OpenCode?"*, lexical matching misses conceptual paraphrases and fails to connect nested hierarchies (e.g., linking a `ModuleBoundary` -> `ADR-*` -> past rejected `TurnAnchor` -> `LearnedPattern` -> sibling-repo `CommitBatch`).
2. **Cold, Thin-on-Signal Session Starts for Both Main and Subagent Runs:** Live `<hivemind_orient>` hooks emitted only 1 line of repo status + 3 raw commit headers (with `Verification: Outdated`), providing **zero** awareness of relevant active/recent sessions or conversations (with IDs and suggested next actions), **zero** loop/gate state, and **zero** role-scoped warm-up context for spawned subagents (causing subagents to repeat identical codebase scans or re-propose already-rejected directions).
3. **Tool Proliferation & Platform Fragmentation:** Most modern agent harnesses (OpenCode, Antigravity, Claude Code, Codex, Cursor, Devin, Copilot) already give models strong native terminal shell + `read`/`rg`/`glob`/`git`. Registering host-only tools (like OpenCode's `ctx.tool.transform`, which never runs on Steward-bridged or standalone harnesses) or shipping 15–30 fine-grained memory tools bloats system prompts, increases tool-selection errors, and fragments workflows across platforms.

### Lessons Adopted From `mempalace/mempalace` (With First-Principles Engineering Adaptation)

Inspection of MemPalace's local-first architecture (`github.com/mempalace/mempalace`, `mempalace.net/about`) highlights four proven ideas — and two hazards we explicitly avoid:
- **Adopt 1 — Spatial-Hierarchical Scoping (`Wing / Room / Hall / Closet / Drawer / Tunnel`):** Scoping vector search by hierarchy (`Wing = Project`, `Room = ModuleBoundary | Workstream`, `Hall = Memory Class`) instead of searching one flat corpus dramatically improves retrieval precision (`R@5`) and keeps search sub-15 ms.
- **Adopt 2 — Verbatim-First Drawers Over Lossy LLM Summaries:** Preserve verbatim structured anchors (`TurnAnchor` intents/rejections, `TaskDispatch` input prompts & `file:line` citations, `LivingArtifact` requirements/decisions, `/atomic-git-commit` trailers, `LearnedPattern` fixes) rather than lossy LLM paraphrases.
- **Adopt 3 — Temporal Knowledge Graph (`valid_from` / `valid_to`) & Cross-Wing Tunnels:** Track time-bounded validity on facts/decisions/edges so current truth never collides with superseded history, while cross-room/cross-wing **Tunnels** surface non-obvious links across modules and sibling repos (e.g., `hivemind-substrate` <-> `hivemind-steward-oc-devin-dev`).
- **Adopt 4 — Progressive `L0–L3` Wake-Up / Warm-Up Stack:** Inject a tiny cached `L0+L1` warm-up frame at session start (`<= 350–500` tok) and load `L2` scoped cards / `L3` deep vector recall strictly on demand.
- **Explicitly Avoid (First-Principles Engineering Corrections to MemPalace's Known Weaknesses):**
  1. **NO Python + ChromaDB sidecar server** (adds heavy install friction and breaks single-daemon Bun/TS custody).
  2. **NO 20+ fine-grained MCP tools** (replace with atomic terminal views + `hivemind` CLI + strictly **`4` coarse-grained cross-platform MCP tools** paired with `.agents/skills/**`).
  3. **NO AAAK lossy regex abbreviation dialect** (independent audits of `mempalace/mempalace` showed AAAK truncates sentences to ~55 chars and sacrifices fidelity; E4 uses human-readable bounded Markdown Closets + verbatim Drawers instead).
  4. **NO exact-match-only KG deduplication or room-name-only Tunnels** (MemPalace's `knowledge_graph.py` only deduplicates identical open triples, allowing conflicting assertions to coexist silently, and forms Tunnels only when two Wings share an exact room string; E4 enforces typed `ConflictVerdict` + surrogate `edge_id` with explicit `superseded_by_id`/`valid_to` closure on `ecosystem_edge` AND mines **dual** cross-room/cross-wing Tunnels in `ecosystem_edge` keyed by `(src_project_id, dst_project_id, is_tunnel)`: deterministic **`tunnel_structural`** from shared contract tokens/error signatures/room slugs/cross-repo refs that work `100%` offline PLUS semantic **`tunnel_similar`** cosine `>= 0.78` across distinct room names).

## Alternatives Considered

1. **Option A — Run MemPalace's Python + ChromaDB Server as a Sidecar Process:** Reuses Python libraries, but requires Python venv + ChromaDB daemon lifecycle + dual DB sync alongside `~/.hivemind/control-plane.sqlite` and exposes ~20 fine-grained MCP tools.
2. **Option B — Stay FTS5-Only With Zero Embeddings:** Zero model weights, but fails natural-language recall, paraphrases, semantic tunnel discovery, and relevance-ranked warm-up crafting.
3. **Option C — Native Bun/TS Thin Local Vector Layer (`int8` SQLite BLOBs + Local ONNX `LocalEmbedder` + 4-Signal RRF) + Dual Main/Subagent Warm-Up + Strict 4-Tool Cross-Platform MCP Paired With Skills *(Proposed)*:** Single daemon, zero cloud APIs, zero Python server, zero `setCustomSQLite()` macOS lock hazard, empirically measured on `20,000` `384`-dim `int8` chunks across `10` projects at **`9.63 MB`** on-disk `vectors.sqlite` (including composite palace scope indexes), **`1.19 ms`** room (`200` chunks) / **`7.25 ms`** cold `bun:sqlite` (`0.89 ms` warm daemon buffer) wing (`2,000–2,500` chunks) / **`24.49 ms`** cold (`6.98 ms` warm) full 10-repo cross-wing exact scan, with seamless offline BM25+graph fallback.

## Decision

### 1. Build a Thin, Local-Run Vector Embedded Memory Layer Inside the Existing Single Daemon
- **Thin-Layer Rule (Never Embed Raw 500k LOC Source or 20 MB Transcripts):** Project ONLY high-leverage semantic anchors (`memory_chunk`, `<= 512` tok each) connecting nested hierarchies across layers:
  - `hall = 'code_contracts'` (`ModuleBoundary` contracts, entrypoints, test owners)
  - `hall = 'living_artifacts'` (`epic.md`, `arch.md`, `prd.md`, `implementation-plan.md`, `SPEC`, `UI-SPEC`, `AI-SPEC`, `PLAN`, `Ticket`, `ADR`, `.planning/debug/*`, `VALIDATION`, `VERIFICATION`, `UAT`, `wayfinder`, `.planning/research/*`, `.planning/codebase/*`, root/sub-`AGENTS.md`)
  - `hall = 'glossary_terms'` (root `GLOSSARY.md` / `GLOSSARY-MAP.md` + nested module `**/GLOSSARY.md` terms & invariants)
  - `hall = 'loops_gates'` (`Workstream` summaries & nested `WorkflowLoop` intents, gate results, mutated artifacts)
  - `hall = 'turns_intents'` (`TurnAnchor` human intents + explicit `DO NOT RE-PROPOSE` rejected claims)
  - `hall = 'deliverables'` (`TaskDispatch` input prompt anchors + `DeliverableCard` findings/`file:line` citations + `HandoffBundle` manifests)
  - `hall = 'commits_trailers'` (`/atomic-git-commit` headers, bodies, and forensic trailers)
  - `hall = 'decisions_patterns'` (`LearnedPattern` symptom->fix rules + `RetrospectiveNote` / `Decision` records)
- **Palace Coordinates + Derived Vector Custody (`~/.hivemind/vectors.sqlite`):**
  - Every `memory_chunk` carries `(chunk_id, parent_chunk_id, wing_project_id, room_id, hall, entity_kind, entity_id, chunk_seq, content_fingerprint, valid_from, valid_to, staleness_verdict, conflict_state)` — storing **zero duplicated prose** in `vectors.sqlite` (top-K matches join canonical verbatim `<= 512`-tok drawers stored once in `control-plane.sqlite`'s `hivemind_fts` & Layer 0–3 source rows, obeying `EQL-1` zero-redundancy and holding `20,000` chunks at `9.63 MB`!).
  - Store `384`-dim **int8 scalar-quantized normalized vectors** (`384 B` BLOB + `scale REAL`) inside a sibling disposable derived store `~/.hivemind/vectors.sqlite` (managed by the same single-writer daemon; rebuildable or model-upgradable independently of `control-plane.sqlite` without touching transactional WAL checkpoints!), indexed on `(wing_project_id, valid_to, room_id, hall)`, `(wing_project_id, valid_to, hall)`, and `(valid_to, hall, wing_project_id)` so active room, wing, wing+hall, and 10-repo cross-wing scans execute with zero unindexed full-table `SCAN`s.
  - **Empirical `bun:sqlite`, Warm-Buffer, `int8` Fidelity & Pre-`E4.4` ONNX Spike Benchmarks (Verified `2026-12-06`, [`RF-SUB-12`](../research/RF-SUB-12-bun-onnx-embedder-spike.md)):** `20,000` thin `384`-dim `int8` chunks across `10` projects occupy **`9.63 MB`** on-disk `vectors.sqlite` size (including B-tree & composite palace scope indexes); cold `bun:sqlite` `SELECT` + exact `Int8Array` cosine scan completes in **`1.19 ms`** per room (`200` chunks), **`7.25 ms`** per wing (`2,000` chunks), and **`24.49 ms`** across all 10 projects (`20,000` chunks), while warm in-daemon typed-buffer scan completes in **`0.89 ms`** per wing (`2,500` chunks) and **`6.98 ms`** across all `20,000` chunks — with **zero native SQLite extension / `setCustomSQLite()` hazard**. Synthetic clustered `int8` quantization fidelity (`N = 2,000`, `Q = 50`) measured `maxCosineAbsError = 0.00267` (`96%` top-1, `98%` top-5). On real `bun@1.4.5` (macOS `arm64`, `Xenova/all-MiniLM-L6-v2` `q8`, `38` corpus chunks x `10` NL queries), **`onnxruntime-node@1.30.0` (`device: "cpu"`) + `@huggingface/tokenizers`** confirmed **`GO`** with **`67.02 ms`** cold load, **`1.63 ms` p50** single-query (`1.39–1.91 ms`), **`5.18 ms/chunk`** sequential 50-chunk batch (`259.13 ms` total; `280.64 MB` peak JS RSS), **`maxCosineAbsError = 0.001824`**, **`100%` top-5 overlap (`10/10` top-1)**, **`R@5 = 1.000`**, **`MRR = 1.000`** (hybrid RRF `R@5 = 0.950`, `MRR = 1.000`; Tier-2 offline FTS5-OR + trigram RRF `R@5 = 0.800`, `MRR = 0.848`), and **`theta_vec = 0.25`** relevance gate floor (`0.346–0.628` zero-lexical-overlap paraphrases).
- **Local-Run Embedder Port (`LocalEmbedder`) & Graceful Offline Fallback:**
  - **Tier 1A (Primary, Spike-Confirmed `GO`):** Local quantized ONNX model (`Xenova/all-MiniLM-L6-v2` `q8`, `384`-dim, `~23 MB` cached lazily under `~/.hivemind/models/`), executed locally inside the daemon background worker (`$0` cloud cost, `100%` private, offline after one-time fetch) via lazy/optional **`onnxruntime-node` (`device: "cpu"`) + `@huggingface/tokenizers`** (`600 KB`, avoiding the `511 MB` `@huggingface/transformers` hard dependency and avoiding `device: "coreml"` which regressed to `654.79 ms` load / `83.8 ms` inference). If `onnxruntime-web` WASM fallback is ever used, invoke `onnxruntime-web` + `@huggingface/tokenizers` directly with **`numThreads: 1`** (`numThreads: 4` regresses 3.8x) and local `wasmPaths` (never `cdn.jsdelivr.net`; `@huggingface/transformers` throws `Unsupported device: "wasm"` in Bun). Daemon cron embeds sequential `1x` items in small batches (`batch = 1..8`) with `setTimeout` yields, and `dist/session-archive.ts` / `dist/gui-experimental.cjs` carry zero ONNX/tokenizer imports.
  - **Tier 1B (Opt-In Local Endpoint):** User's existing local Ollama (`http://127.0.0.1:11434/api/embed`) or `llama.cpp` embedding endpoint (e.g. `embeddinggemma`, `nomic-embed-text`) if configured or auto-detected locally.
  - **Tier 2 (Zero-Dep Offline Fallback):** If offline before weights are cached (or in headless/CI tests), search degrades seamlessly to **FTS5 BM25 + Character/Identifier Trigram Sparse Similarity + Relevance-Gated Graph & Structural-Tunnel RRF** with zero errors, while queueing `embed_status = 'pending'` chunks for async daemon cron backfill.
- **Daemon Background Relevance Enhancer (Event-Driven + Routined Cron):**
  - Event-driven triggers enqueue only changed `content_fingerprint` chunks (zero unchanged re-embedding!).
  - Routined daemon cron jobs: (a) embed pending chunks in small non-blocking batches (recording `embed_duration_ms`), (b) mine **dual** cross-room and cross-wing **Tunnels** in `ecosystem_edge` (`src_project_id`, `dst_project_id`, `is_tunnel = 1`): deterministic **`tunnel_structural`** (shared contract tokens, shared error signatures, shared room slugs, cross-repo citations — active even offline!) AND semantic **`tunnel_similar`** (cosine `>= 0.78` across disjoint rooms/wings), (c) run 6-factor staleness & conflict propagation (`ADR-012`), and (d) refresh pre-baked `L0/L1` warm-up files (`00-WARMUP.md`, `00-INDEX.md`).
- **Relevance-Gated 4-Signal Hybrid RRF Search Ranking:**
  - **Mandatory Relevance Gate:** Only candidates passing at least one content-relevance threshold (`vectorCosine >= θ_vec`, `bm25 > 0`, or offline `trigramSim >= θ_tri`) enter rank fusion — preventing zero-relevance local `graphHop = 1` neighbors from outranking exact cross-wing Tunnel hits (verified via live negative-proof behavioral check!).
  - Over matched candidates, fuse via weighted RRF: (1) Palace-scoped local vector cosine (or Tier-2 trigram sparse) rank (`w = 1.0`), (2) SQLite FTS5 BM25 exact symbol/path/SHA/ticket rank (`w = 1.0`), and (3) 1–2 hop relational `ecosystem_edge` / `cochange_edge` / Tunnel proximity rank (`w = 0.35`), multiplied by (4) temporal validity & code-grounding weight (`valid_to IS NULL` + `GROUNDED` `1.0`, active-wing tie-break `1.05`; `CONTRADICTS_CODE` / `SUPERSEDED` / `PRECEDENT_INVALIDATED` downranked `0.25–0.40` and explicitly badged unless `include_history: true`).

### 2. Craft Dual `L0/L1` Session Warm-Up Context for Both Main Sessions AND Subagent Runs
Combining relational tables, graph topology, and local vector relevance, the daemon crafts **two distinct thin warm-up frames** — delivered cache-safely (NEVER mutating `system[0]` mid-session!) via `SessionStart` hooks (Antigravity/Claude/Cursor), atomic `00-WARMUP.md`, and OpenCode plugin lifecycle hooks (`ctx.session.get({ sessionID })` detects `mode: "subagent"` whenever `parentID != null` alongside `agent` role + prompt `scopePaths`; delivers via feature-detected `ctx.session.instructions?.entry?.put` on pinned OpenCode `2.4.4`, with automatic fallback to dedup-metadata `ctx.session.synthetic` on newer `opencode@v2` hosts where `ExperimentalSessionApi.instructions` was removed from `Plugin.Context.session`!):
- **Main Session Warm-Up (`<= 500` tok, `mode: "main"`):**
  1. **L0 Repo Identity & Truth Pulse:** `project`, `branch@HEAD`, material dirty count, multi-lane `ReceiptHealth`, active `WorkflowLoop` & gate status, living skeleton pointer (`STATE.md` / active `Epic`/`Milestone`).
  2. **L1 Latest Code, Tests & Loop Commits:** Last 3–5 attributed `/atomic-git-commit` batches with trailers (`Ticket:`, `ADR:`, `Verified-by:`) and impacted modules.
  3. **L1 Relevant Sessions / Threads / Workstreams (With Exact IDs & Actionable Suggestions):** Top 2–3 relevant active or recent cross-harness sessions/workstreams (ranked by recency + vector/graph match to branch/initial cue), showing canonical namespace, exact ID (`ws_*` / `run_*` / native session ID), `DevelopmentStage`, multi-factor `StalenessVerdict`, jump card path (`workstreams/*.md`), active `DO NOT RE-PROPOSE` rejections, and 1-line suggested next step (`continue loop`, `resolve gate`, `check tunnel`).
- **Subagent Run Warm-Up (`<= 450` tok, `mode: "subagent"`, keyed to `role` + `task_prompt_anchor` + `scope_paths`):**
  1. **Target Scope Contracts & Rules:** Owning `ModuleBoundary` contracts, covering test command(s), and matching nested `sub-AGENTS.md` / `**/GLOSSARY.md` constraints for `scope_paths`.
  2. **Relevant Living Artifacts & Decisions:** Graph + vector matched `ADR-*`, `SPEC` requirements, `Ticket` acceptance criteria, or active `DEBUG.md` hypothesis.
  3. **Pitfalls & Rejections Guard:** Matching module `LearnedPattern`s + parent `TurnAnchor` `DO NOT RE-PROPOSE` list.
  4. **Overlapping Sibling/Prior Sessions & Deliverables (With Exact IDs):** Prior `TaskDispatch` / `DeliverableCard` jump paths touching overlapping files so the subagent reuses verified findings instead of re-auditing from scratch!

### 3. Enforce Terminal-First Default + Strict 4-Tool Cross-Platform MCP Surface Paired With Skills
- **Terminal-First Zero-Tool Default:** Every agent platform already provides native shell + `read`/`rg`/`glob`/`git`. Atomic Markdown projections under `~/.hivemind/projects/<slug>/` (`00-WARMUP.md`, `00-INDEX.md`, `01-ATLAS.md`, `modules/*`, `artifacts/*`, `loops/*`, `workstreams/*`, `deliverables/*`, `handoffs/*`, `patterns/*`) + the universal `hivemind` CLI (`orient`, `search`, `traverse`, `impact`, `init`, `record`, `doctor`) deliver `100%` baseline utility with **zero custom tools required**.
- **Strict 4-Tool Cross-Platform MCP Cap (Zero Host-Only Custom Tool Divergence):**
  - Custom tools are exposed **exclusively via standard MCP** (loopback Streamable HTTP `127.0.0.1/mcp` + `hivemind mcp-stdio`, with **zero `eager: true` / `antigravity/alwaysLoad: true`** flags!) so the exact same 4 tools work identically across OpenCode (native + Steward-bridged), Antigravity, Claude Code, Codex, Cursor, Devin, and GitHub Copilot — paired directly with the `.agents/skills/**` pack (`ADR-012`):
    1. **`hivemind_orient`** *(L0/L1 Session Warm-Up — `mode: "main" | "subagent"`, `<= 500` tok)*
    2. **`hivemind_search`** *(Natural-Language 4-Signal Local Vector + FTS5 + Graph Recall + Tunnels, `<= 800` tok)*
    3. **`hivemind_traverse`** *(Unified Deterministic Graph Traversal — `mode: "impact" | "lineage" | "artifacts" | "loops" | "tunnels"`, `<= 800` tok; folds E3's `hivemind_impact` into `mode: "impact"` while keeping `hivemind impact` as a first-class CLI shorthand!)*
    4. **`hivemind_record`** *(Explicit High-Trust Gate / Workflow-Init / Decision / Reassign / Override Write, `<= 300` tok)*
  - **Converge OpenCode Onto Standard MCP via Verified `ctx.mcp.transform` (Retire Divergent `ctx.tool.transform`):** Verified directly against installed `@opencode/plugin@2.4.4` (`mcp.d.ts`) AND moving `opencode@v2` HEAD (`packages/plugin/src/promise/mcp.ts` + `packages/core/src/plugin/provider/opencode.ts`): OpenCode V2 natively exposes **`ctx.mcp.transform((editor) => editor.set("hivemind", { type: "remote", url, headers, oauth: false, codemode: false }))`** + `ctx.mcp.reload()` (respecting user overrides via `if (editor.get("hivemind")) return`), eliminating manual `opencode.json` edits and retiring OpenCode-only `ctx.tool.transform` tool duplication (`D-E4-8`). Because Steward's `openRuntimeSessionMcpBridge` (`mcp-bridge-session.ts`) currently forwards only its own delegation bridge server to external ACP engines, Steward-bridged providers consume the same `4` tools via standalone harness MCP setup (`hivemind setup`, zero `eager: true`) or the deferred post-Plan 05 Steward loopback HTTP MCP passthrough (`D5`), plus terminal-first `00-WARMUP.md` and `hivemind` CLI.

## Consequences & Risks

- **Positive:** Gives every agent natural-language semantic recall and cross-wing tunnel discovery at `$0` cloud cost in `< 15 ms` without Python/ChromaDB overhead; gives both main sessions and subagents laser-scoped warm-up context citing exact relevant session IDs & suggestions; eliminates platform tool fragmentation and caps MCP schema overhead at exactly `4` tools paired with cross-platform `.agents/skills/**`.
- **Risk — First-Time Local ONNX Model Download (`~23 MB`) on Air-Gapped Machines:** Fresh installs without internet cannot fetch `all-MiniLM-L6-v2` weights automatically. *Mitigation:* Lazy non-blocking background fetch with explicit `hivemind models prefetch` / `HIVEMIND_EMBEDDER=ollama|onnx|none` control, plus full Tier 2 offline degradation (FTS5 BM25 + Character/Identifier Trigram Sparse Similarity + Relevance-Gated Graph & Structural-Tunnel RRF) so hooks, CLI, and MCP never fail offline.
- **Risk — Consolidating `hivemind_impact` Into `hivemind_traverse(mode="impact")` Breaks Old E3 Prompts:** Existing prompts/skills mentioning `hivemind_impact` could hit unknown-tool errors during migration. *Mitigation:* Surface this explicitly as Owner Decision `D-E4-8` (`4` consolidated MCP tools + CLI `hivemind impact` shorthand vs `5` MCP tools keeping `hivemind_impact`), and update all shipped `.agents/skills/**` + `AGENTS.md` atomically when `SPEC-E4-01` lands.
