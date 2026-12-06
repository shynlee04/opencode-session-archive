---
id: CODEBASE-DESIGN-E4
kind: codebase-design
uri: hm://coding-projects/hivemind-substrate/architecture/CODEBASE-DESIGN-E4
title: "Epic E4 Deep-Module Codebase Design — 7-Module Acyclic DAG, 25-Object Connected Ecosystem Schema (EQL-1..5), Local Vector Memory Palace & Strict 4-Tool MCP Contract"
status: approved_for_spec
date: 2026-12-06
epic: E4
domain_ref: .planning/architecture/DOMAIN-MODEL-E4.md
product_ref: .planning/architecture/PRODUCT-REDESIGN-E4.md
as_built_e3_blueprint: .planning/architecture/CONTROL-PLANE-BLUEPRINT.md
adrs:
  - ADR-004
  - ADR-005
  - ADR-009
  - ADR-010
  - ADR-011
  - ADR-012
  - ADR-013
---

# Epic E4 Deep-Module Codebase Design (`/codebase-design`)

> **Skill Posture:** Deep module design (`codebase-design` + `DESIGN-IT-TWICE` + `DEEPENING`). Keeps E3's **proven 7-module acyclic DAG shell** (`packages/acp-contract/` + `src/{core,store,git-intel,observers,daemon,cli,surfaces}/`, `0` cycles, `< 1,000` LOC ceiling) and replaces shallow, disconnected internals with deep modules passing all **Five Ecosystem Qualification Laws (`EQL-1..EQL-5`)**.
> **Note on As-Built E3 Blueprint:** [`CONTROL-PLANE-BLUEPRINT.md`](./CONTROL-PLANE-BLUEPRINT.md) remains the as-built E3 specification (`16` tables + `hivemind_fts`) enforced by live `test/boundaries.test.ts` until owner approval of Epic `E4` (`SPEC-E4-01`).

---

## 1. Diagnosis of E3's Shallow Internals (Applying the Deletion Test)

| E3 Module | Why It Was Shallow / Hollow in Practice | E4 Deepening Strategy |
|---|---|---|
| `src/git-intel/` | `module-scan.ts` collapsed 8 modules into `module_node = 1`; `cochange.ts` saved `minCoCommits = 1` noise; `doc-scan.ts` dumped `2,594` files (`1,555` `.audit/`) into flat `repo_doc` without distinguishing living artifacts or checking code drift. | Deepen behind **`CodeAtlasEngine` + `LivingArtifactScanner`**: normalized `blob_parse_cache` + `worktree_file_entry`, multi-level `ModuleBoundary`, filtered co-change, strict 9-family **`living_artifact`** admission (multi-level `PRD -> Epic -> Arch -> Spec -> Plan -> Ticket <-> GitHub`, root+nested `AGENTS.md`/`GLOSSARY.md`, `gsd-core` skeleton/research/quality files), `DocFactVerdict`, and `/atomic-git-commit` trailer attribution. |
| `src/observers/` | `opencode-db.ts` checked `time_busy > 0` blindly, omitted `time_idle` from cursors, dropped `TurnAnchor`/`TaskDispatch`, leaked `antigravity/nd-delegate`, risked `60 KB` `skills[].text` ingestion; `antigravity-db.ts` ignored protobuf `f5/f6/f17/f8.1/f8.2`, `subagents/*.json`, `transcript.jsonl`, `killed`, `.user_uploaded/`, and hardcoded `model_ref: null`. | Deepen behind **`CanonicalTrajectoryObserver` + `WorkflowLoopSynthesizer` + `PassiveReceiptObserver`**: 5-timestamp + duration liveness (`+ 6h` orphan ceiling), full protobuf/subagent/transcript/attachment decoding (`metadata.attachments[]`, `.user_uploaded/`, `skills[].name` only), 1-to-1 tree collapse, self-nested **`WorkflowLoop`** synthesis (`orchestration_pattern`: `/teamwork`, `/boost`, `/swarm`, `/workflow`; `loop_kind`: `tdd`, `debug`, `review_remediate`, `uat`), `TurnAnchor`/`TaskDispatch` extraction, and timing-sound multi-lane `PassiveReceipt` capture. |
| `src/core/` | `autosplit.ts` checked only 4 file-path metrics; `handoff.ts` popped all evidence before shrinking `goal`; `sanitize.ts` mislabeled `timeout`/`fail` as `"Outdated"`; no stage/loop classifier, 6-factor staleness, palace RRF ranker, or ecosystem validator. | Deepen pure browser-safe domain engines: **`WorkstreamNamespaceEngine`** (`confirmed`/`ambiguous` margin), **`WorkflowLoopEngine`**, **`MultiFactorStalenessEngine`** (6-factor staleness + conflict verdicts), **`StageBoundaryAutoSplit`** (6 signals + mid-burst guard), **`HandoffBundleBuilder`** (evidence-first raw Markdown), **`ReceiptHealth`**, **`HybridPalaceRanker`** (relevance-gated 4-signal RRF + `Int8Array` cosine), and **`EcosystemAuditValidator`** (`EQL-1..5`). |
| `src/store/` | `poller.ts` rewrote `446` uncapped `compaction_epoch` blobs into FTS5 every `15s` with `auto_vacuum = 0` (`69.7 MB`); `views.ts` only emitted `00-INDEX.md` with `Active Work Units (0)`. | Deepen behind **`ControlPlaneStore` + `VectorPalaceStore` (`~/.hivemind/vectors.sqlite`) + `TerminalViewProjector`**: fingerprinted differential upserts, `auto_vacuum = INCREMENTAL` + FTS5 `'optimize'` (`control-plane.sqlite < 15 MB`), disposable sibling `vectors.sqlite` (`int8` 384-dim BLOBs, `< 10 MB` for 10 repos), temporal `ecosystem_edge` + normalized `classification_tag`, and atomic bounded views (`00-WARMUP`, `00-INDEX`, `01-ATLAS`, `modules/*`, `artifacts/*`, `loops/*`, `workstreams/*`, `deliverables/*`, `handoffs/*/MANIFEST`, `patterns/*`). |
| `src/daemon/` | Poller lacked background relevance enhancement, local embedding queue, tunnel mining, multi-factor staleness sweep, and subagent warm-up; `mcp-server.ts` served keyword-only FTS and lacked `hivemind_search`. | Deepen **`DaemonPipelineOrchestrator`**: event-driven watchers + **`RoutinedCronScheduler`** (`LocalEmbedder` background batch worker, Dual Structural/Semantic Tunnel Builder, 6-factor Staleness/Conflict Propagation sweep, FTS5/vacuum maintenance, Warm-Up pre-computation) + **`SessionWarmupCrafter`** (`main` & `subagent`) + **strict `4`-tool cross-platform MCP server** (`hivemind_orient`, `hivemind_search`, `hivemind_traverse`, `hivemind_record`). |
| `src/cli/` | Bundled only 1 skill (`hivemind-project-init`); `setup.ts:587` emitted `eager: true` breaking `agy 1.5.25`; lacked `search`, `warmup`, `workflow-init`, and `doctor --ecosystem --strict`. | Deepen **`hivemind` CLI** + **Shipped 4-Skill `.agents/skills/**` Pack** (`hivemind-workflow-init`, `hivemind-project-init`, `hivemind-breakdown-and-spec`, `hivemind-loop-and-memory`), remove `eager: true`, unify Node/Bun launcher, add `search`, `warmup`, `doctor --ecosystem --strict`. |
| `src/surfaces/` | `opencode.ts` forked OpenCode-only tools via `ctx.tool.transform`; `hub-tab.tsx` stripped titles/trees; `graph-tab.tsx` burned a primary tab on 17 SQLite counters; `project-routes.ts` poisoned `Behind (clean)` from finished runs; `composer-pill.tsx:360` destroyed Markdown newlines and duplicated prompts. | Slim & unify: `opencode.ts` registers loopback HTTP MCP natively via verified **`ctx.mcp.transform`** + `ctx.mcp.reload()` (retiring duplicate `ctx.tool.transform`, `D-E4-8`), detects `main` vs `subagent` via `ctx.session.get` `parentID`/`agent`, and delivers cache-safe `L0/L1` warm-up via feature-detected `ctx.session.instructions?.entry?.put` (`2.4.4`) with `ctx.session.synthetic` fallback (`v2` HEAD); Desktop GUI becomes a slim 2-tab **Workstream/Loop/Artifact-First mirror** (`1:Workstreams`, `2:Setup & Harnesses`), demoting raw DB diagnostics to CLI/modal, preserving Electron `main(ctx)` `Ipc.define` & Steward isolation. |

**Deletion Test Candidates (Retire Cleanly in E4):**
- Delete `2:Graph & DB` raw 17-table counter screen as a primary human tab.
- Delete flat catch-all `repo_doc` table scraping `.audit/` and scratch markdown (replaced by strict 9-family `living_artifact`).
- Delete `inferMode()` title-substring regex (`opencode-db.ts:283-290`), unconditional 15s `compaction_epoch` FTS re-upsert loop (`poller.ts:293-297`), global `eager: true` MCP flag (`setup.ts:587`), synthetic permanent `"running"` handoff row (`project-routes.ts:561`), and divergent OpenCode-only tool registration (`src/surfaces/opencode.ts:112-141`, pending `D-E4-8`).

---

## 2. Design-It-Twice: Alternative Interfaces for the 5 Hardest Seams

### Seam 1 — Polyglot Code, Contract & Test Intelligence (`src/git-intel/`)
- **Option A:** Native Tree-Sitter + LSP daemon (`30–120 s` cold on `913k` LOC, multi-GB RAM, blind to SQL/YAML/CI).
- **Option B *(Chosen)*:** Git-blob-SHA-cached lexical/manifest/contract/test-map engine behind narrow `BlobExtractor` seam — empirically verified **`286–838 ms`** cold / **`2.24 ms`** incremental (`5` blobs) / **`2.66 MB`** DB on `opencode@v2` (`913,832` LOC). Optional `web-tree-sitter` plugs behind the same seam later if needed.

### Seam 2 — Automatic Trajectory, Loop & Artifact Distillation (`src/core/` + `src/observers/` + `src/daemon/`)
- **Option A:** Background LLM summarizer + manual `hivemind_record` (failed in E3 with `0` rows; fails offline; burns quota; paraphrases away `file:line` anchors).
- **Option B *(Chosen)*:** 100% deterministic programmatic pipeline (`< 15 ms` inc, `$0` LLM default) extracting verbatim structured anchors (`TurnAnchor`, `TaskDispatch`, nested `WorkflowLoop`, `LivingArtifact`, `/atomic-git-commit` trailers, `PassiveReceipt`), with optional Stage-B enrichment layered cleanly on top.

### Seam 3 — Primary Agent Consumption Surface (`src/store/` + `src/cli/` + `src/surfaces/`)
- **Option A:** MCP-first (`eager: true`) + competing Desktop GUI view-models (broke in `agy 1.5.25`, unusable in plain shell).
- **Option B *(Chosen)*:** Terminal-first atomic bounded Markdown projections (`~/.hivemind/projects/<slug>/`) + universal `hivemind` CLI + slim read-only Desktop mirror over Electron `Ipc.define`.

### Seam 4 — Thin Local-Run Vector Embedded Memory Runtime (`src/store/` + `src/daemon/`, `ADR-013`)

| Dimension | Option A: Python + ChromaDB Sidecar (Literal MemPalace) | Option B: `sqlite-vec` Native C Extension | Option C: Sibling `vectors.sqlite` (`int8` BLOBs) + Bun Exact Palace Scan + `LocalEmbedder` Port *(Chosen)* |
|---|---|---|---|
| **Operational / OS Risk** | High (Python venv, second daemon process, dual-store sync) | High on macOS (`bun:sqlite` `setCustomSQLite()` process lock — `decisions.tsv #8`!) | **Zero:** pure `bun:sqlite` BLOBs + typed `Int8Array` dot product inside existing single daemon; 100% cross-OS |
| **Measured Latency & Footprint** | `50–150 ms` IPC + `200+ MB` RSS | `< 5 ms` (when loadable) | **Empirically verified (`2026-12-06`, [`RF-SUB-12`](../research/RF-SUB-12-bun-onnx-embedder-spike.md)):** **`9.63 MB`** on-disk `vectors.sqlite` (`20,000` chunks / `10` repos incl. indexes); cold `bun:sqlite` **`1.19 ms`** room (`200`) / **`7.25 ms`** wing (`2,000`) / **`24.49 ms`** 10-repo; warm daemon `Int8Array` buffer **`0.89 ms`** wing (`2,500`) / **`6.98 ms`** 10-repo (`20,000`). Pre-`E4.4` Bun spike (`bun@1.4.5`, `Xenova/all-MiniLM-L6-v2` `q8`): `onnxruntime-node` (`device: "cpu"`) + `@huggingface/tokenizers` lazy/optional runtime (zero `511 MB` `@huggingface/transformers` hard bloat, zero `device: "coreml"`) measured **`67.02 ms`** cold load, **`1.63 ms` p50** single-query, **`5.18 ms/chunk`** sequential (`numThreads: 1` WASM fallback caveat), **`maxCosineAbsError = 0.001824`**, **`100%` top-5 overlap**, **`R@5 = 1.000`**, **`MRR = 1.000`**, and **`theta_vec = 0.25`** relevance gate floor! |
| **Offline / Air-Gapped Resilience** | Requires local Python/ONNX packages upfront | Same | **Graceful 3-tier `LocalEmbedder`:** lazy/optional `onnxruntime-node` (`device: "cpu"`) + `@huggingface/tokenizers` (`~23 MB` model cache, `numThreads: 1` WASM fallback with local `wasmPaths`) -> optional Ollama local -> zero-dep FTS5 BM25 + trigram sparse (`R@5 = 0.800, MRR = 0.848`) + relevance-gated graph & `tunnel_structural` RRF (never blocks/crashes offline!) |

### Seam 5 — Agent Tool Surface & Skill Pairing (`src/daemon/` + `src/cli/` + `skills/`, `ADR-012`/`ADR-013`)

| Dimension | Option A: 15–25 Fine-Grained Tools + Host-Specific OpenCode Plugin Tools | Option B: Terminal-First Views/CLI + Strictly `4` Cross-Platform MCP Tools + Shipped `.agents/skills/**` *(Chosen)* |
|---|---|---|
| **Prompt Bloat & Model Confusion** | High schema overhead; models duplicate native `read`/`rg`/`git` | **Minimal:** native shell/file tools handle `80%` of work; strictly `4` coarse MCP tools (`orient`, `search`, `traverse`, `record`) handle structured warm-up, NL vector+graph recall, multi-hop traversal, and gated writes |
| **Cross-Platform Parity** | Diverges between OpenCode native vs Steward-bridged vs standalone harnesses | **100% identical** across OpenCode, Antigravity, Claude Code, Codex, Cursor, Devin, and Copilot via MCP + shared `.agents/skills/**` |

---

## 3. Preserved 7-Module Acyclic Topology & Narrow Public Interfaces

The **7-module acyclic DAG** from `CONTROL-PLANE-BLUEPRINT.md` stays **100% preserved** (`0` new top-level modules, `0` cycles, depth-2 public entrypoints only, `< 1,000` LOC file ceiling):

```text
packages/acp-contract/ (zero runtime deps)
  └─> src/core/{index.ts (browser-safe), crypto.ts}
        └─> src/store/{index.ts (ControlPlaneStore + VectorPalaceStore + TerminalViewProjector), readonly.ts}
              ├─> src/git-intel/index.ts  (Engine A: Git Custody + Blob Code Atlas + LivingArtifactScanner + Commit Attribution)
              ├─> src/observers/index.ts  (Engine B: Adaptive RO Observers + Tree Collapse + WorkflowLoopSynthesizer + Turn/Dispatch + PassiveReceipts)
              └─> src/daemon/{index.ts, client.ts}  (Event+Cron Pipeline Orchestrator + LocalEmbedder + Tunnel Builder + WarmupCrafter + 4-Tool MCP + HTTP/SSE)
                    ├─> src/cli/index.ts  (Universal `hivemind` binary + 4-Skill `.agents/skills/**` Pack Installer + Ecosystem Doctor)
                    └─> src/surfaces/{opencode.ts, gui.tsx}  (Cache-safe OC Warm-Up Hooks + Workstream/Loop/Artifact Desktop Mirror)
```

### Key Narrow Public Interfaces

#### 3.1 `src/core/index.ts` (Pure, Browser-Safe Domain Engines)
```ts
export type DevelopmentStage =
  | "intake" | "research" | "design" | "spec" | "implement"
  | "review" | "remediate" | "verify" | "commit" | "uat" | "closed"

export type LivingArtifactFamily =
  | "constitution" | "skeleton" | "domain_vocabulary" | "architecture_decision"
  | "product_breakdown" | "execution_plan" | "ticket"
  | "discovery_research" | "quality_loop_artifact"

export type DocFactVerdict =
  | "GROUNDED" | "PARTIAL_DRIFT" | "CONTRADICTS_CODE" | "NOISE" // NOISE rejected before living_artifact insert

export type IntentClass =
  | "new_capability" | "architecture_redesign" | "bug_fix" | "bug_triage"
  | "deep_debug" | "spec_slicing" | "slice_implementation" | "audit_review"
  | "refactor" | "verification_gate" | "atomic_commit_closure"
  | "uat_acceptance" | "doc_alignment" | "onboarding" | "continuation"

export type WorkflowLoopKind =
  | "delivery" | "discovery" | "research" | "design" | "breakdown" | "spec"
  | "ticket_sync" | "implement" | "tdd" | "review_remediate" | "debug"
  | "verify" | "commit" | "uat" | "triage" | "handoff"

export type OrchestrationPattern =
  | "interactive" | "teamwork" | "boost" | "swarm" | "workflow" | "subagent" | "headless"

export type EcosystemEdgeKind =
  | "imports" | "contract_ref" | "test_covers" | "specifies" | "breaks_down_to"
  | "implements" | "blocks" | "verifies" | "reads_artifact" | "mutates_artifact"
  | "touches_module" | "produces_commit" | "gated_by_receipt" | "impacts_downstream"
  | "precedes_loop" | "splits_from" | "continues" | "supersedes" | "conflicts_with"
  | "tunnel_structural" | "tunnel_similar"

export type ClassificationTagNamespace =
  | "github_label" | "triage_role" | "actor_role" | "skill" | "loop_tag" | "domain_facet"

export type MultiFactorStalenessVerdict =
  | "VALID" | "BEHIND_CLEAN" | "PARTIAL_DRIFT" | "PRECEDENT_INVALIDATED" | "SUPERSEDED"

export type ConflictVerdict =
  | "NONE" | "CONCURRENT_WRITER_OVERLAP" | "ARTIFACT_CODE_CONTRADICTION"
  | "DECISION_CONTRADICTION" | "GATE_REGRESSION"

export type PalaceHall =
  | "code_contracts" | "living_artifacts" | "glossary_terms" | "loops_gates"
  | "turns_intents" | "deliverables" | "commits_trailers" | "decisions_patterns"

export function classifyLivingArtifact(relPath: string, contract: ProjectArtifactContract): LivingArtifactClassification | null // null => NOT admitted to living_artifact!
export function evaluateMultiFactorStaleness(input: MultiFactorStalenessInput): {
  readonly verdict: MultiFactorStalenessVerdict
  readonly conflict: ConflictVerdict
  readonly factors: readonly StalenessFactorReason[]
}
export function assignWorkstreamNamespace(input: WorkstreamAssignInput): NamespaceAssignment
export function evaluateReceiptHealth(receipts: readonly VerificationReceiptRecord[], liveHead: string, liveDirtyDigest: string, latestMaterialEditAt: number): ReceiptHealth
export function evaluateStageBoundaryAutoSplit(input: E4AutoSplitInput): E4AutoSplitEvaluation
export function buildEvidenceFirstHandoffManifest(input: HandoffBundleInput): HandoffManifestResult
export function fusePalaceHybridScores(input: FourSignalRrfInput): readonly RankedPalaceHit[] // relevance-gated vector/trigram(1.0) + FTS5(1.0) + graph/tunnel(0.35) * validity/grounding
```

#### 3.2 `src/store/{index.ts, readonly.ts}` & `src/daemon/index.ts` (Thin Local Vector + Warm-Up + Strict 4-Tool MCP)
```ts
// Local-run embedder port (daemon background worker only; NEVER blocks hooks or queries!)
export interface LocalEmbedder {
  readonly id: string              // "onnx:all-MiniLM-L6-v2-int8" | "ollama:<model>" | "fallback:trigram-sparse"
  readonly dim: number             // 384
  readonly available: boolean
  embedBatch(texts: readonly string[]): Promise<readonly Float32Array[]>
}

// Palace-scoped quantized vector store (~/.hivemind/vectors.sqlite, sibling disposable WAL)
export function quantizeNormalizedVectorInt8(vec: Float32Array): { readonly bytes: Uint8Array; readonly scale: number }
export function searchVectorPalaceExact(
  vecDb: Database,
  queryVec: Float32Array,
  scope: { readonly wingProjectId?: string; readonly roomId?: string; readonly hall?: PalaceHall; readonly includeHistory?: boolean; readonly limit: number },
): readonly VectorScoreHit[]

// Dual Main & Subagent Session Warm-Up Crafter (<= 500 tok main / <= 450 tok subagent)
export interface WarmupRequest {
  readonly repoPath: string
  readonly mode: "main" | "subagent"
  readonly promptHint?: string
  readonly role?: string
  readonly scopePaths?: readonly string[]
  readonly runId?: string
  readonly maxTokens?: number
}
export function craftSessionWarmup(ctx: DaemonReadContext, req: WarmupRequest): SessionWarmupPacket

// Strict 4-Tool Cross-Platform MCP Surface (JSON-RPC 2.0 HTTP + stdio; zero eager: true!)
// 1. hivemind_orient   -> craftSessionWarmup (main | subagent)
// 2. hivemind_search   -> relevance-gated 4-signal hybrid vector + FTS5 + graph/tunnel + temporal recall
// 3. hivemind_traverse -> mode: "impact" | "lineage" | "artifacts" | "loops" | "tunnels"
// 4. hivemind_record   -> explicit high-trust gate/decision/retro/workflow-init/reassign write
```

#### 3.3 Shipped-Along Cross-Platform `.agents/skills/**` Pack (`skills/` -> `~/.agents/skills/**` or `<project>/.agents/skills/**`)
`hivemind setup-skills [--global | --project <dir>] [--check]` atomically installs **4 cohesive cross-platform skills**:
1. `skills/hivemind-workflow-init/SKILL.md` — Standardizes `docs/agents/{artifacts,domain,issue-tracker,triage-labels,harness-and-agents}.md`, `.agents/{rules,skills}.json`, nested `AGENTS.md`/`GLOSSARY.md` module keys, and GitHub issue/label conventions (compatible with `mattpocock/skills` `setup-project-workflow` & `project-skeleton`).
2. `skills/hivemind-project-init/SKILL.md` — Runs Stage A + Code Atlas + Living Artifact scan, Git-verified Stage B enrichment (`hivemind ingest-map`), and living research baselines (`.planning/research/*`, `.planning/codebase/{STACK,ARCHITECTURE}.md`).
3. `skills/hivemind-breakdown-and-spec/SKILL.md` — Connects multi-level slicing (`breakdown-epic-pm` `epic.md` -> `breakdown-epic-arch` `arch.md` -> `breakdown-feature-prd` `prd.md` / `SPEC` / `UI-SPEC` / `AI-SPEC` -> `breakdown-feature-implementation` `implementation-plan.md` / `PLAN` -> `Tickets` <-> GitHub) and quality loop files (`{phase}-VALIDATION.md`, `.planning/debug/<slug>.md`, `{phase}-VERIFICATION.md`, `{phase}-UAT.md`).
4. `skills/hivemind-loop-and-memory/SKILL.md` — Teaches every harness the terminal-first `L0–L3` progressive disclosure protocol (`L0/L1` `00-WARMUP.md` -> `L2` native `read`/`rg`/`glob`/`git` over atomic views -> `L3` strict 4-tool MCP when structured NL recall/traversal adds value) and `/atomic-git-commit` trailer discipline.

---

## 4. Complete 25-Object Connected Ecosystem Schema & Qualification Matrix (`EQL-1..EQL-5`)

> **Migration & Storage Discipline:** Both `~/.hivemind/control-plane.sqlite` (`23` relational tables + `1` FTS5 table = `24` objects, `PRAGMA user_version = 4`, `< 15 MB` across 10 repos) and sibling `~/.hivemind/vectors.sqlite` (`1` quantized vector table `memory_chunk` = **`25` objects total**, `< 10 MB` across 10 repos) are disposable derived WAL stores (`PRAGMA auto_vacuum = INCREMENTAL`, SHA-256 content fingerprinting before every FTS5/vector write, periodic `'optimize'` + incremental vacuum, `hivemind rebuild`).
> **Live `bun:sqlite` Verification (`2026-12-06`):** Executed the complete 25-object DDL with `PRAGMA foreign_keys = ON` and a connected cross-layer seed across all 25 objects -> **`PRAGMA foreign_key_check = 0` errors**, **`0` empty tables**, and **`0` unindexed full-table `SCAN`s or `TEMP B-TREE` sorts** (`EXPLAIN QUERY PLAN` confirmed `SEARCH ... USING INDEX` across `classification_tag`, `ecosystem_edge` active forward/reverse impact & outgoing/incoming wing tunnels, `workflow_loop` children & precedent cascade, `living_artifact` family/parent/path lookups, `verification_receipt` lanes, and `memory_chunk` room/wing/wing+hall/cross-wing active scans!).
> **Zero-Orphan & 3-Layer Enforcement Proof (`EQL-3`):** Every `deterministic_enforced_tool` below is backed by (a) mandatory skill exit-gate commands in `.agents/skills/**`, (b) fail-closed input/Git/label validators in `hivemind ingest-map` & `hivemind_record`, and (c) `CloseoutReceiptGate` + `hivemind doctor --ecosystem --strict` non-zero CI/review checks!

### 4.1 Complete 25-Object Ecosystem Qualification Matrix

| # | Layer & Store | Table / Object | `EQL-1` Own Hierarchy, Order & Cross-Layer Links (FK / Graph) | `EQL-2` Disclosure Tier (`L0–L3`) & Loop Role | `EQL-3` Pipeline Role & Activation Trigger (`hook` / `event` / `cron` / `enforced_tool`) | `EQL-4` Temporal Start/End/Duration & Multi-Factor Staleness / Conflict Inputs | `EQL-5` Classification, Sort Indexes & NL Vector (`PalaceHall`) |
|---|---|---|---|---|---|---|---|
| **1** | Layer 0 (`cp.sqlite`) | **`project`** | Wing root (`project_id`); order `last_active_at DESC`; parents `worktree`, `module_node`, `living_artifact`, `workstream`, `workflow_loop`, `execution_run`, `commit_batch` | `L0` Identity/Pulse | `trigger_source` + `consumer`; `event_driven` (`.git/` watch, observer auto-reg) + `enforced_tool` (`init`, `workflow-init`) | `created_at`, `last_indexed_at`, `last_index_duration_ms`, `last_active_at`, `updated_at`; `workflow_contract_tier` (`0_default\|1_standardized`); active-only aggregate staleness | Indexed `(workflow_contract_tier, last_active_at DESC)`; Wing coordinate root |
| **2** | Layer 0 (`cp.sqlite`) | **`worktree`** | Child of `project` (`is_primary`); order `updated_at DESC`; parents `working_tree_delta`, `worktree_file_entry`; links active `execution_run`s | `L0`, `L1` | `trigger_source`; `event_driven` (`.git/worktrees` & `HEAD`/`index` watch) | `created_at`, `removed_at` (nullable `valid_to` on prune), `duration_ms`, `last_sync_duration_ms`, `updated_at`, `head_sha`, `tree_digest`; detects cross-worktree `CONCURRENT_WRITER_OVERLAP` | Indexed `(project_id, branch)`, `(project_id, valid_to, material_dirty_count DESC)` |
| **3** | Layer 0 (`cp.sqlite`) | **`commit_batch`** | Order `(project_id, seq_order DESC)`; lineage `parent_shas_json` + `patch_id`/`superseded_by_sha`; links `workstream_id`, `workflow_loop_id`, `attributed_run_id`, `primary_module_id`, trailers -> `living_artifact` & `verification_receipt` | `L1` Warm-Up, `L2` Lineage, `L3` Search | `trigger_source` + `consumer`; `event_driven` (`.git/logs/HEAD`) + `hook` (`PostToolUse` git commit) + `enforced_tool` (`/atomic-git-commit`) | `authored_at`, `committed_at`, `indexed_at`, `cycle_duration_ms`, `is_reachable`; drives `stale_by_commit`, rebase survival, `COMMIT_STAGE_CLOSED` | Classified `sector`, `commit_type`, `attribution_method`; indexed `(project_id, seq_order DESC)`, `(workstream_id, committed_at DESC)`, `(project_id, patch_id)`; **Vector + FTS5 (`commits_trailers`)** |
| **4** | Layer 0 (`cp.sqlite`) | **`git_file_event`** | Child of `commit_batch`; order `(project_id, rel_path, committed_at DESC)`; links `rel_path` -> `module_id` -> `cochange_edge` & `living_artifact` | `L2` Impact/Churn | `consumer`; `event_driven` (atomic commit ingestion) | `committed_at`, `indexed_at`, `churn_interval_ms` (delta from prior file commit; inherits parent `commit_batch` `authored_at`/`cycle_duration_ms` span); feeds churn recency & doc-vs-code commit ordering | Classified `op`, `sector`; indexed `(project_id, rel_path, committed_at DESC)` |
| **5** | Layer 0 (`cp.sqlite`) | **`working_tree_delta`** | Child of `worktree` PK `(worktree_id, rel_path)`; links `module_id`, `attributing_run_id`, `workflow_loop_id`, receipt invalidation | `L0`, `L1`, `L2` | `trigger_source`; `event_driven` (fs/git status watch) + `hook` (`PostToolUse` Edit/Write) | `first_dirty_at`, `cleared_at` (nullable), `dirty_duration_ms`, `updated_at`, `content_sha256`; drives `stale_by_edit`, polled-receipt soundness, & multi-writer conflict | Classified `materiality`, `sector`; indexed `(worktree_id, materiality, updated_at DESC)` |
| **6** | Layer 1 (`cp.sqlite`) | **`module_node`** | Self-hierarchical (`parent_module_id`: depth-2 pkgs under manifests!); Room root; links `worktree_file_entry`, nested `living_artifact` (`sub-AGENTS.md`, `**/GLOSSARY.md`), `verification_receipt`, `learned_pattern`, `ecosystem_edge` | `L1` Subagent Warm-Up, `L2` Atlas | `consumer` + `gate_enforcer`; `event_driven` (manifest/tree change) + `enforced_tool` (`init`/`ingest-map`) + `routined_cron` | `valid_from` (`created_at`), `valid_to` (nullable on retire/rename), `duration_ms`, `last_scan_duration_ms`, `updated_at`, `contract_fingerprint`, `updated_commit_sha`; contract/retirement changes propagate `PARTIAL_DRIFT` to dependent artifacts & loops | Classified `kind`, `language_primary`, `source`; indexed `(project_id, parent_module_id)`, `(project_id, valid_to, kind, language_primary)`; **Vector + FTS5 (`code_contracts`, Room root)** |
| **7** | Layer 1 (`cp.sqlite`) | **`blob_parse_cache`** | Immutable PK `(blob_sha, extractor_version)`; joined `O(1)` by `worktree_file_entry`; extracts imports, exports, contracts, test targets | `L2` (projected into `01-ATLAS` & `modules/*`) | `consumer`; `event_driven` (unseen Git blob SHA) + `routined_cron` (unreachable blob GC) | `indexed_at`, `parse_duration_ms` (immutable content-addressed cache per `(blob_sha, extractor_version)` — zero cross-worktree clobber) | Classified `language`; PK `(blob_sha, extractor_version)`, indexed `(language, indexed_at DESC)` |
| **8** | Layer 1 (`cp.sqlite`) | **`worktree_file_entry`** | Per-worktree PK `(worktree_id, rel_path)` with `project_id` FK + composite FK `(blob_sha, extractor_version) -> blob_parse_cache` + `module_id -> module_node` + `sector` | `L2` Atlas/Impact | `consumer`; `event_driven` (`git ls-tree` + dirty diff) | `first_observed_at`, `observed_at`, `valid_to` (nullable on removal), `duration_ms`, `is_dirty`; isolates linked worktrees on different branches | Classified `sector`, `is_dirty`; indexed `(project_id, module_id, valid_to)`, `(blob_sha, extractor_version)` |
| **9** | Layer 1 (`cp.sqlite`) | **`cochange_edge`** | Canonical pair `(project_id, path_a, path_b)` (`path_a < path_b`); order `prob DESC`; links cross-sector code/test/config/infra | `L2` Impact & Subagent Warm-Up | `consumer`; `event_driven` (commit batch) + `routined_cron` (noise prune `co_commits >= 2, max_files <= 15`) | `first_cochanged_at`, `last_cochanged_at`, `span_duration_ms`, `updated_at`; time-decayed coupling | Indexed `(project_id, path_a, prob_b_given_a DESC)`, `(project_id, path_b, prob_a_given_b DESC)` |
| **10** | Layer 1 (`cp.sqlite`) | **`living_artifact`** *(Replaces flat `repo_doc`)* | Self-hierarchical (`parent_artifact_id`: `epic.md -> arch.md -> prd.md / SPEC / UI-SPEC / AI-SPEC -> implementation-plan.md / PLAN -> Ticket`; root -> nested `AGENTS.md`/`GLOSSARY.md`!), `UNIQUE(project_id, rel_path)`; links `owning_module_id`, `workstream_id`, `last_mutating_loop_id`, `github_issue_num`, `covered_digest`, `classification_tag`, `ecosystem_edge` | `L0` Skeleton, `L1` Warm-Up, `L2` Lineage, `L3` Search | `actor` + `consumer` + `gate_enforcer`; `event_driven` (standardized runtime path watch) + `routined_cron` (`DocFactVerdict` + 6-factor drift sweep) + `enforced_tool` (`hivemind-workflow-init`, `to-spec`, `to-tickets`, `verify-work`) | `created_at`, `updated_at`, `ended_at` (nullable), `lifecycle_duration_ms`, `last_verified_at`, `checked_at_head_sha`, `semantic_hash`; computes `fact_verdict` (`GROUNDED\|PARTIAL_DRIFT\|CONTRADICTS_CODE`; `NOISE` rejected pre-insert) + propagated `staleness_verdict` + `conflict_state` (`ARTIFACT_CODE_CONTRADICTION`) | Classified `artifact_family` (9 canonical families), `artifact_subtype`, `lifecycle_status`, `fact_verdict`; `UNIQUE(project_id, rel_path)`, indexed `(parent_artifact_id)`, `(project_id, artifact_family, lifecycle_status)`, `(owning_module_id)`, `(project_id, github_issue_num)`; multi-valued GitHub/triage labels in `classification_tag`; **Vector + FTS5 (`living_artifacts` / `glossary_terms`)** |
| **11** | Layer 2 (`cp.sqlite`) | **`workstream`** *(Evolves `work_unit`)* | Self-hierarchical (`parent_workstream_id`: Epic -> Slice!); Room root; order `last_active_at DESC`; parents `workflow_loop`, `execution_run`, `handoff_bundle`; links `living_artifact`, `commit_batch`, `verification_receipt` | `L0`, `L1`, `L2` | `actor` + `consumer`; `event_driven` (auto-synthesized; zero write-waiting!) + `enforced_tool` (manual reassign) | `started_at`, `ended_at`, `duration_ms`, `last_active_at`, `updated_at`, `staleness_verdict`, `conflict_state`; 6-factor composite staleness & conflict | Classified `kind`, `current_stage`, `status`; indexed `(project_id, status, last_active_at DESC)`, `(parent_workstream_id, last_active_at DESC)`; **Vector + FTS5 (`loops_gates`, Room root)** |
| **12** | Layer 2 (`cp.sqlite`) | **`workflow_loop`** *(NEW)* | Self-hierarchical (`parent_loop_id`, `root_loop_id`, `depth` `0\|1\|2`, `iteration_seq`) + sequential `preceding_loop_id`; scalar FKs `project_id`, `workstream_id`, `primary_run_id` + structured `preflight_evidence_json`; **all many-to-many artifact/module/commit/receipt/impact links stored canonically in indexed `ecosystem_edge`** and multi-actor/label tags in `classification_tag` (zero unindexed JSON shadow arrays!) | `L0` Gate Pulse, `L1` Warm-Up, `L2` Loop Tree, `L3` Search | `actor` + `gate_enforcer` + `trigger_source`; `event_driven` (observers decoding `/teamwork`/`/boost`/`/swarm`/`/workflow`/TDD/debug/review/commit) + `hook` + `enforced_tool` | `started_at`, `ended_at`, `duration_ms`, `updated_at`, `staleness_verdict`, `conflict_state`; **Factor 4 Precedent Causality:** failed/reopened loop traverses `preceding_loop_id` & `ecosystem_edge` (`precedes_loop`, `impacts_downstream`) to mark downstream loops/artifacts `PRECEDENT_INVALIDATED` | Classified `loop_kind`, `orchestration_pattern`, `intent_class`, `stage`, `primary_actor_role`, `preflight_gate_status`, `exit_gate_status`; indexed `(workstream_id, parent_loop_id, iteration_seq)`, `(preceding_loop_id)`, `(project_id, exit_gate_status, started_at DESC)`, `(project_id, orchestration_pattern, loop_kind)`; **Vector + FTS5 (`loops_gates`)** |
| **13** | Layer 2 (`cp.sqlite`) | **`execution_run`** | Self-hierarchical canonical `ExecutionTree` (`root_run_id`, `parent_run_id`, `depth` `0..3` [`D0..D3`], `supersedes_run_id`); links `workstream_id`, `workflow_loop_id`, `worktree_id`, `foreign_run_link`, `commit_batch`, `verification_receipt`, bounded `candidate_workstream_ids_json` (max-2 ambiguity hint when `assignment_state='ambiguous'`) | `L0` Active Count, `L1` Relevant Sessions/IDs, `L2` Tree | `actor` + `trigger_source`; `event_driven` (RO observers + active-run recheck) + `hook` (`SessionStart`/`PostToolUse`/`PreCompact`/`Stop`) | **5 Timestamps + Duration:** `created_at`, `active_started_at`, `completed_at`, `duration_ms`, `last_event_at`, immutable `start_head_sha`/`end_head_sha` + `6h` orphan ceiling | Classified `harness`, `driver`, structural `mode`, `role`, `stage`, `status`, `assignment_state`; indexed `(project_id, status, last_event_at DESC)`, `(root_run_id, depth)`, `(workstream_id, created_at DESC)`; **NL recall via linked `workstream` (`loops_gates`), `turn_anchor` (`turns_intents`), & `task_dispatch` (`deliverables`) chunks** |
| **14** | Layer 2 (`cp.sqlite`) | **`foreign_run_link`** | Composite PK `(host_run_id, foreign_run_id)` + `project_id` FK; enforces 1-to-1 cross-harness mirror collapse across OpenCode + Steward `kv` + `ses_fsub*` + Antigravity/Devin/Claude/Cursor/Copilot | `L2` Canonical Tree Collapse | `consumer`; `event_driven` (Steward `kv` + observer FK join) | `linked_at`, `last_verified_at`, `valid_to` (nullable for rebind/detach), `duration_ms`; tracks bridge provenance | Classified `bridge_kind`, `foreign_harness`; indexed `(foreign_run_id)`, `(project_id, bridge_kind, valid_to)` |
| **15** | Layer 2 (`cp.sqlite`) | **`turn_anchor`** *(NEW)* | Child of root `execution_run` (`UNIQUE(run_id, turn_seq)`); carries `rejected_claims_json` (`DO NOT RE-PROPOSE`) & `attachment_refs_json`; feeds `workflow_loop`, `INTENT_PIVOT` Auto-Split, `handoff_bundle`, `classification_tag` (`skill`), & warm-up guard | `L1` Rejections/Intent, `L2` Spine, `L3` Verbatim Drawer | `trigger_source`; `event_driven` (reads `metadata.displayText`, `metadata.attachments[]`, `skills[].name` — NEVER `skills[].text`) + `hook` | `started_at`, `ended_at`, `duration_ms`; `reject` pivots trigger `PRECEDENT_INVALIDATED` / `DECISION_CONTRADICTION` | Classified `pivot_kind`, `intent_class`; indexed `(run_id, turn_seq)`, `(project_id, pivot_kind, started_at DESC)`; **Vector + FTS5 (`turns_intents`)** |
| **16** | Layer 2 (`cp.sqlite`) | **`task_dispatch`** *(NEW)* | Child of `(parent_run_id, turn_seq)` -> `child_run_id` + `workflow_loop_id`; binds **`task_prompt_anchor`**, `scope_paths_json`, real `model_ref`, `reported_outcome` vs `verified_outcome`, & `DeliverableCard` (commits linked canonically via `commit_batch.attributed_run_id` & `ecosystem_edge(produces_commit)`) | `L1` Subagent Overlap, `L2` Deliverable Card, `L3` Verbatim Drawer | `actor` + `consumer`; `event_driven` (subagent tool calls + Antigravity `subagents/*.json` + report citations) + `hook` | `started_at`, `ended_at`, `duration_ms`; detects stale deliverables when `scope_paths` drifted or parent loop pivoted | Classified `role`, `reported_outcome`, `verified_outcome`; indexed `(parent_run_id, turn_seq)`, `(workflow_loop_id, started_at)`; **Vector + FTS5 (`deliverables`)** |
| **17** | Layer 2 (`cp.sqlite`) | **`compaction_epoch`** | Child of `execution_run` (`UNIQUE(run_id, seq)`); hard `<= 4 KB` fingerprinted checkpoint; feeds `WINDOW_FATIGUE` Auto-Split | `L2` Checkpoint | `trigger_source`; `hook` (`PreCompact`) + `event_driven` (observer) | `started_at`, `ended_at`, `duration_ms`, `git_head_sha`, `worktree_tree_sha`, `content_fingerprint` (zero unchanged FTS churn) | Classified `kind`; indexed `(project_id, ended_at DESC)` |
| **18** | Layer 2 (`cp.sqlite`) | **`handoff_bundle`** *(NEW)* | Child of `workstream_id` (`source_run_id -> target_run_id`, `source_loop_id -> target_loop_id`); persists raw-Markdown `MANIFEST.md`, durable SHA-256 `attachment_refs_json`, deliverables, rejections, commit trailers | `L1` Split Pickup, `L2` Manifest | `consumer` + `trigger_source`; `event_driven` (6-signal Auto-Split) + `enforced_tool` (`[Split + Bundle]`, `/handoff`) | `created_at`, `bound_at`, `duration_ms` (pickup lag), `git_head_sha`, `dirty_tree_digest`; flags drift before pickup | Classified `trigger_signal`, `stage_from`, `stage_to`, `delivery_status`; indexed `(workstream_id, created_at DESC)`; **Vector + FTS5 (`deliverables`)** |
| **19** | Layer 3 (`cp.sqlite`) | **`verification_receipt`** | Order `(project_id, receipt_scope, completed_at DESC)`; links `workstream_id`, `workflow_loop_id`, `run_id`, `module_id`, `commit_batch`, `living_artifact` (`VALIDATION`/`VERIFICATION` `covered_digest`); feeds `CloseoutReceiptGate` & `learned_pattern` | `L0` Health Badge, `L1` Warm-Up, `L2` Gate Evidence | `gate_enforcer` + `trigger_source`; `hook` (`PostToolUse` sync) + `event_driven` (`PassiveReceipt` polled with post-edit check) + `enforced_tool` (`hivemind run --`, CI) | `started_at`, `completed_at`, `duration_ms`; multi-lane `receipt_scope` x `outcome` x `freshness_state`; drives `GATE_REGRESSION` | Classified `origin`, `receipt_scope`, `capture_timing`, `outcome`, `freshness_state`; indexed `(project_id, receipt_scope, freshness_state, completed_at DESC)` |
| **20** | Layer 3 (`cp.sqlite`) | **`learned_pattern`** | Scoped `(project_id, module_id)`; order `(occurrences DESC, last_seen_at DESC)`; links `failing_receipt_id -> passing_receipt_id` + `repair_commit_sha`; feeds module cards, `impact`, & subagent warm-up | `L1` Subagent Guard, `L2` Module Card, `L3` Search | `consumer` + `gate_enforcer`; `event_driven` (`fail -> bounded repair -> pass` auto-synthesizer) + `routined_cron` (trigger-glob validity check) | `first_seen_at`, `last_seen_at`, `valid_from`, `valid_to`, `duration_ms` (auto-invalidated if trigger files removed) | Classified `category`, `trigger_glob`; indexed `(project_id, module_id, valid_to, occurrences DESC)`; **Vector + FTS5 (`decisions_patterns`)** |
| **21** | Layer 3 (`cp.sqlite`) | **`retrospective_note`** *(Decisions & Retros)* | Scoped `(project \| module \| harness \| loop)` with supersession chain `superseded_by_id`; links `living_artifact` (`ADR-*`, `decisions.tsv`), `workflow_loop_id`, `evidence_ref`; syncs `--portable` JSONL | `L1` Warm-Up, `L2` Decisions, `L3` Search | `consumer` + `gate_enforcer`; `event_driven` (synced from living `ADR-*`/`decisions.tsv`) + `enforced_tool` (`hivemind_record`, `reflect`) | `created_at`, `updated_at`, `valid_from`, `valid_to`, `duration_ms`, `superseded_by_id`; drives `DECISION_CONTRADICTION` | Classified `kind` (`decision\|retrospective`), `scope`, `status`; indexed `(project_id, kind, status, valid_to)`; **Vector + FTS5 (`decisions_patterns`)** |
| **22** | Cross (`cp.sqlite`) | **`ecosystem_edge`** *(Evolves `graph_edge` — Temporal KG!)* | Surrogate PK `edge_id` + `UNIQUE(src_id, dst_id, edge_kind, valid_from)` + nullable self-FK `superseded_by_id -> ecosystem_edge(edge_id)` + `src_project_id`, `dst_project_id`, `valid_to`; **single canonical store for ALL cross-layer, loop, & cross-wing Tunnel M:N edges** (`imports`, `contract_ref`, `test_covers`, `specifies`, `breaks_down_to`, `implements`, `blocks`, `verifies`, `reads_artifact`, `mutates_artifact`, `touches_module`, `produces_commit`, `gated_by_receipt`, `impacts_downstream`, `precedes_loop`, `splits_from`, `continues`, `supersedes`, `conflicts_with`, `tunnel_structural`, `tunnel_similar`) | `L1` Warm-Up Ranking, `L2` Graph Traversal, `L3` Dual Tunnels | `trigger_source` + `consumer`; `event_driven` (all Layer 0–3 ingesters) + `routined_cron` (Dual Structural+Semantic Tunnel Builder + 6-factor Staleness & Conflict Propagation!) | `created_at`, `updated_at`, `valid_from`, `valid_to`, `duration_ms`, `superseded_by_id`, `confidence`, `weight`; **drives Factors 3–6 staleness/conflict cascade!** | Classified `edge_kind`, `src_kind`, `dst_kind`, `is_tunnel`; indexed `(dst_id, valid_to, edge_kind)`, `(src_id, valid_to, edge_kind)`, `(is_tunnel, src_project_id, valid_to, weight DESC)`, `(is_tunnel, dst_project_id, valid_to, weight DESC)`, `(is_tunnel, src_project_id, dst_project_id, valid_to, weight DESC)` |
| **23** | Cross (`cp.sqlite`) | **`classification_tag`** *(NEW — Normalized Multi-Valued Facet Index)* | Normalized PK `(entity_kind, entity_id, tag_namespace, tag_value, applied_at)` FK `project_id`; eliminates ALL unindexed `github_labels_json`, `actor_roles_json`, and `skills_invoked_json` shadow arrays across `living_artifact`, `workflow_loop`, `workstream`, `turn_anchor`, and `retrospective_note` | `L0` Badges, `L1` Warm-Up Filter, `L2` Facet Grouping, `L3` Pre-Filter | `consumer` + `gate_enforcer`; `event_driven` (frontmatter/observer/skill extraction) + `enforced_tool` (`hivemind-workflow-init`, GitHub label sync) | `applied_at`, `valid_to`, `duration_ms` (tracks triage/debug/blocked dwell time & flags label/blocker contradiction!) | Classified `tag_namespace` (`github_label\|triage_role\|actor_role\|skill\|loop_tag\|domain_facet`), `tag_value`, `source`; indexed `(project_id, tag_namespace, tag_value, valid_to, applied_at DESC)`, `(entity_kind, entity_id, valid_to)` |
| **24** | Memory (`cp.sqlite`) | **`hivemind_fts`** *(FTS5 Virtual Table)* | Synced transactionally by `content_fingerprint` from all 8 searchable halls (holds verbatim `<= 512`-tok drawer text once — zero duplication in `vectors.sqlite`!); exact symbol/path/SHA/ticket/error lexical index | `L1` Warm-Up, `L3` Relevance-Gated 4-Signal RRF | `consumer`; `event_driven` (fingerprinted differential write) + `routined_cron` (`'optimize'`) | Fingerprint-gated (0 unchanged rewrites!); mirrors source `valid_to`/`updated_at` & logs `'optimize'` maintenance duration | `unicode61 tokenchars '._/-:'`; exact lexical leg (`w=1.0`) + Tier-2 trigram text source of relevance-gated RRF |
| **25** | Memory (`vectors.sqlite`) | **`memory_chunk`** *(MemPalace Local Vector Store — Sibling Disposable WAL)* | Spatial Palace PK `chunk_id` + hierarchy `parent_chunk_id` + coordinates `(wing_project_id, room_id, hall, entity_kind, entity_id, chunk_seq)`; stores **ONLY** coordinates, validity/staleness metadata, & `384`-dim `int8` BLOB (`vec`) + `scale` (`9.63 MB` / `20k` chunks — zero duplicated prose; top-K joins canonical verbatim drawers in `control-plane.sqlite`!) | `L1` Warm-Up Relevancy, `L2` Scoped Room Recall, `L3` Deep NL Search & Tunnels | `consumer` + `trigger_source`; `event_driven` (enqueues changed `content_fingerprint` chunks as `embed_status='pending'`) + **`routined_cron`** (local ONNX/Ollama batch embedder + cross-room/cross-wing `tunnel_similar` builder!) | `created_at`, `updated_at`, `embedded_at`, `embed_duration_ms`, `valid_from`, `valid_to`, `staleness_verdict`, `conflict_state`, `content_fingerprint`, `embed_model` | Classified `(wing_project_id, valid_to, room_id, hall)`, `(wing_project_id, valid_to, hall)`, `(valid_to, hall, wing_project_id)`, `(embed_status, updated_at)`, `(entity_kind, entity_id, chunk_seq)`; **`0.89 ms` warm / `7.25 ms` cold wing; `6.98 ms` warm / `24.49 ms` cold 10-repo!** |

### 4.2 Unified Noise Exclusion Contract (`src/core/lib/noise.ts`)
Shared identically across `git-intel`, `observers`, `store`, and `daemon`:
- **Banned Directories:** `.git/`, `node_modules/`, `.hivemind/`, `.audit/`, `.planning/archive/`, `.planning/screenshots/`, `.planning/human-used-prompting/`, `.obsidian/`, `dist/`, `build/`, `.next/`, `target/`, `vendor/`, `.local-builds/`
- **Banned Files:** `session-*.{md,json}`, `*.lock`, `package-lock.json`, `bun.lock`, `pnpm-lock.yaml`, `yarn.lock`, `.DS_Store`, plus co-change exclusion for `STATE.md`/`STRUCTURE.md`/`UAT.md` (which remain first-class `living_artifact` rows while never polluting file-level co-change pairs).

---

## 5. Dependency Classification & Anti-Fixture Behavioral Verification Surface

E4 mandates **real-shape behavioral regressions** at every module's public seam (zero mocks of internals, zero sanitized fake shapes):

| Module Seam | Dependency Category | Mandatory Behavioral Test Proof |
|---|---|---|
| `src/observers/index.ts` | Read-only external SQLite + FS | 1. Replay live `opencode.db` shape (`time_busy > 0 && time_idle >= time_busy`, `projectIdle` not bumping `time_updated`, 24-day-old `misty-rocket` orphan) -> `0` phantom `"running"` rows.<br>2. Replay `session_message.data` with `60 KB` `skills[].text` + `metadata.attachments[]` -> indexes `skills[].name` into `classification_tag(skill)` & extracts attachments with zero `skills[].text` bloat.<br>3. Replay Antigravity protobuf (`f5/f6/f17/f8.1/f8.2`) + `subagents/*.json` + `killed=1` + `transcript.jsonl` + `.user_uploaded/` + Steward `ses_fsub*` -> 1-to-1 collapsed tree, real model, structural `mode`, nested `WorkflowLoop` (`/teamwork`, `/boost`, `/swarm`), and `TaskDispatch` prompt-to-deliverable cards.<br>4. Verify `0` `-shm`/`-wal` sidecars on external DBs. |
| `src/git-intel/index.ts` | Local Git subprocess + FS | 1. Multi-worktree multi-branch polyglot fixture + opt-in live `opencode@v2` (`913k` LOC) benchmark -> `> 1` module on single-manifest repo, zero cross-worktree cache clobber in `blob_parse_cache` + `worktree_file_entry`, `extractor_version` invalidation, `co_commits >= 2` filtering.<br>2. Strict 9-family `living_artifact` fixture containing `100` `.audit/` noise files, `5` `session-*.json` exports, multi-level `docs/ways-of-work/plan/<epic>/{epic,arch}.md` -> `<feature>/{prd,implementation-plan}.md` + `.planning/phases/<slug>/{phase}-{SPEC,VALIDATION,VERIFICATION,UAT}.md` + `.planning/debug/<slug>.md` + `.planning/research/*` + `.planning/codebase/{STACK,ARCHITECTURE}.md` + `Ticket` (`github_issue` + GitHub/triage labels), and nested `src/foo/{AGENTS.md,GLOSSARY.md}` -> asserts **only** canonical living artifacts admitted, nested `AGENTS.md`/`GLOSSARY.md` bound to owning `ModuleBoundary`, `{phase}-VERIFICATION.md` `covered_digest` bound to `VerificationReceipt`, GitHub labels & 5 triage roles indexed in `classification_tag`, `0` noise rows, and `CONTRADICTS_CODE` on stale refs.<br>3. `/atomic-git-commit` trailer parsing (`Ticket:`, `Issue:`, `ADR:`, `Spec:`, `TDD:`, `Verified-by:`) + run/loop attribution + `git rebase` `patch-id` survival. |
| `src/core/index.ts` | Pure in-process computation | 1. **6-Factor Multi-Factor Staleness & Conflict tests:** upstream `SPEC`/`ADR` edit propagates `PARTIAL_DRIFT` to downstream ticket/loop (while whitespace edit does not); failed/reopened precedent `WorkflowLoop` propagates `PRECEDENT_INVALIDATED`; overlapping active runs emit `CONCURRENT_WRITER_OVERLAP`.<br>2. **Auto-Split, Ambiguity & Handoff tests:** all 6 split signals (including negative proof that mid-burst `TDD: red` does NOT split); bare `"continue"` with 2 active workstreams -> `assignmentState="ambiguous"`; 20 KB new prompt -> 100% evidence + raw Markdown newlines preserved without duplicating draft.<br>3. **Multi-Lane Receipt & Relevance-Gated RRF tests:** `timeout` -> `"Timed out"` (`error`), never `"Outdated"`; `full_gate=fail` dominates `targeted_test=pass`; `polled_log` post-edit race -> `stale_by_edit`; **negative-proof RRF test** proving a zero-relevance `graphHop=1` active-wing chunk NEVER outranks an exact cross-wing hit (`"duplicate permission ID"` in `steward` wing), and `GROUNDED` active hits outrank `CONTRADICTS_CODE`/`SUPERSEDED`. |
| `src/store/index.ts` | Local WAL SQLite (`control-plane.sqlite` + `vectors.sqlite`) + Atomic Views | 1. 20 consecutive poll cycles with unchanged epochs -> `0` FTS5/vector rewrites, `freelist_count == 0`, `control-plane.sqlite < 15 MB`.<br>2. `vectors.sqlite` `int8` palace-scoped exact scan across `20,000` chunks -> `< 10 ms` cold / `< 2 ms` warm wing, `< 30 ms` cold / `< 10 ms` warm 10-repo, `< 10 MB` disk, zero `setCustomSQLite()`.<br>3. `projectTerminalViews` writes `00-WARMUP.md`, `00-INDEX.md`, `01-ATLAS.md`, `modules/*`, `artifacts/*`, `loops/*`, `workstreams/*`, `deliverables/*`, `handoffs/*/MANIFEST.md`, `patterns/*` within strict token caps.<br>4. **`EcosystemConnectivityCheck` (`EQL-1..5`):** verifies all `25` objects (`PRAGMA foreign_key_check = 0`, `0` unindexed `SCAN`s in `EXPLAIN QUERY PLAN`, active producers & consumers, `classification_tag` O(log N) label/role seeks, and zero orphan tables). |
| `src/daemon/index.ts` & `src/cli/index.ts` | Loopback HTTP/MCP/Cron + CLI + Shipped Skills | 1. **`MCP_TOOL_DEFINITIONS.length === 4`** (`hivemind_orient`, `hivemind_search`, `hivemind_traverse`, `hivemind_record`) with zero `eager: true` flags; `hivemind_orient` returns crafted `<= 500`-tok Main warm-up (with relevant session IDs & suggestions) AND `<= 450`-tok Subagent warm-up (contracts, tests, nested `AGENTS.md`/`GLOSSARY.md`, pitfalls, rejections, overlapping deliverables).<br>2. Offline `LocalEmbedder` test -> zero-dep FTS5 + trigram sparse + relevance-gated graph & `tunnel_structural` RRF returns ranked cross-wing hits with zero crash; mock local embedder -> daemon cron backfills `vectors.sqlite` and discovers cross-wing `tunnel_similar` edges.<br>3. `hivemind setup-skills --project` & `--global` atomically installs all `4` skills into `.agents/skills/**`; `hivemind doctor --ecosystem --strict` exits non-zero on orphan/contradicting schema states; packaged CLI launcher works outside repo checkout. |
| `src/surfaces/{opencode.ts, gui.tsx}` | OpenCode Plugin + Electron `Ipc.define` | 1. `opencode.ts` registers loopback HTTP MCP via verified `ctx.mcp.transform` (respecting user overrides, zero `ctx.tool.transform` divergence, `D-E4-8`), detects `main` vs `subagent` via `ctx.session.get` `parentID`/`agent`, pushes cache-safe `L0/L1` warm-up via `ctx.session.instructions?.entry?.put` (`2.4.4`) with `ctx.session.synthetic` fallback (`v2` HEAD), and performs zero `event.messages`/`system[0]` mutation.<br>2. `1:Workstreams` renders Workstream + nested `WorkflowLoop` + `LivingArtifact` collapsible trees, active-only project staleness, multi-lane `Failed`/`Timed out` badges, zero `2:Graph & DB` primary tab, toasts/`busy` on all actions; `ComposerPill` preserves raw Markdown newlines and passes `PromptInput.Prompt.files` on `session.prompt`. |
