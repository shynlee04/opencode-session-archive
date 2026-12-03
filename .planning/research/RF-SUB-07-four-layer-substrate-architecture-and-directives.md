---
id: RF-SUB-07
kind: research
title: "Four-Layer Substrate Architecture, Cross-Layer Contracts, and Design Directives"
status: complete
date: 2026-12-04
owner: W2-B
scope: research-only
uri: hm://coding-projects/hivemind-substrate/research/RF-SUB-07
depends_on:
  - RF-SUB-04
  - RF-SUB-05
---

# RF-SUB-07: Four-Layer Substrate Architecture, Cross-Layer Contracts & Design Directives

Concrete architectural recommendations, explicit cross-layer data/metadata contracts, SQLite/URI/YAML schemas, and actionable design directives for redirecting `hivemind-substrate` into a form-factor-aware, cross-harness **Four-Layer Context & Trajectory Control Plane** integrated cleanly with `hivemind-steward-oc-devin-dev`.

Every architectural choice below respects two empirical invariants verified in `RF-SUB-04` and `RF-SUB-05`:
1. **Prompt-critical-path & cache stability:** OpenCode's `ctx.session.hook("context")` runs synchronously on every LLM step (`AGENTS.md`, `src/plugin.ts:1322-1338`), and Artificial Analysis token-mix benchmarks show cached vs. uncached input tokens dominate cost ([Methodology v1.5](https://artificialanalysis.ai/methodology/coding-agents-benchmarking), fetched `2026-12-04`). Therefore, **zero indexing, git spawning, or SQLite writes may run on LLM read tools or inside `context` hooks**, and stable prompt prefixes must never be mutated mid-session.
2. **Process-lifecycle boundary for native SQLite/AST extensions:** On macOS `Bun 1.4.5` (`sqlite 3.54.0`), `db.loadExtension()` fails unless `Database.setCustomSQLite(...)` is called **before any `Database` opens in the process** (`RF-SUB-05` §3.1). Because OpenCode already opens `opencode.db` in-process, native extensions (`sqlite-vec`, `@ast-grep/napi`, `onnxruntime`, WASM/LSP pools) belong in a standalone daemon (`FF2`/`FF3`), while thin in-process plugins (`FF1` or `FF3` plugin edge) remain pure Bun + FTS5 + `Bun.Transpiler` + pure-TS cosine.

---

## 0. Four-Layer Architecture & Form-Factor Capability Split (FF1 / FF2 / FF3)

| Layer | Responsibility | In-Process Thin Plugin Baseline (`FF1` / `FF3` Plugin Edge) | Standalone Daemon / App Extension (`FF2` / `FF3` Daemon) |
|---|---|---|---|
| **L1: Code & Test Intelligence** | Event-driven code graph, drift/duplicate/dead-export detection, test-impact minimal suites, augmenting `rg`/`glob`/`shell`/`code-mode` | `Bun.Transpiler` + lexical scan (TS/TSX), SQLite `code_*` / `git_cochange`, PageRank hubs, read-only `<=800` tok jump cards (`src/honeycomb/*`) | Debounced `fs.watch` + Git hooks + outbox worker; `web-tree-sitter` WASM / `@ast-grep/napi` (40+ languages); `tsgo` / LSP / SCIP pools; MinHash/CST duplicate detector; observed test-coverage edges |
| **L2: Living Core Governance & Artifacts** | Repo auto-detection, cache-friendly onboarding context, YAML-frontmatter + URI linking (`SPEC`/`GLOSSARY`/`ADR`/`STATE`/tickets <-> code & tests), doc-to-code drift checks | Repo-root `setup-project-workflow` detection; `ctx.session.instructions.entry.put` keyed prefix-safe injection; YAML frontmatter parser + SQLite `governance_*` check | Continuous doc-to-code drift watcher across repos/worktrees; issue-tracker metadata projection; cross-repo workspace governance index |
| **L3: Project Synthesis Knowledge-Base** | Task-conditional synthesis of `opencode.json` `references`, authored skills, `RF-*` research, and grounded failure patterns; API/arch/test validation | Read-only FTS5 lookup over pre-indexed `references` metadata, skills (`skill_load_ledger`), `.planning/research/`, and `verification_receipt` checks | Background `resolve-references` / `inspect-ref` pin-drift scanner; automatic failure-pattern clustering from verified `tool_call` errors; live doc freshness validator |
| **L4: Trajectory Control Plane** | Cross-harness 8-agent trajectory schema, `src/changes/` SHA-256 attribution, RRF hybrid retrieval, ACP/OpenCode projection, Steward integration | Read-only `opencode.db` (`session_part`-aware) + `kv` binding reader; scoped `context` hook (no Steward collision); `src/changes/` trace; FTS5 + `Float32Array` cosine (2/3-way RRF) | Single-writer `Command -> Event -> Projection + EffectOutbox` engine; 8-harness ingestion (OpenCode, ACP v1/v2, Claude Code, Cursor, Codex, T3 Code); `sqlite-vec`/`usearch` + Ollama/ONNX/MLX embeddings; standalone TUI/Web/Electron UI + `@opencode/plugin/gui` `Server` |

---

## 1. Layer 1 — Code & Test Intelligence

### 1.1 Event-Driven Indexing Pipeline (Zero Sync-on-Read)

Currently, `src/plugin.ts:393-448,1047` calls `ensureSyncedDb()` synchronously inside 10 of 12 `substrate.viewport` actions, triggering full `DELETE` + rebuild cycles in `src/viewports/semantic-digest.ts:996-1163`. Only `trace` and `resolve` bypass it (`src/plugin.ts:899-1043`).

**Directives:**
- **L1-DIR-01 (Delete sync-on-read immediately):** Every read tool (`viewport`, `cli.ts` query subcommands, TUI/GUI panels) MUST open `index.sqlite` strictly `{ readonly: true }` (`RF-SUB-04` §1.3) and return pre-committed projections plus live `git` / `host-ledger` read-only diffs (`src/changes/`).
- **L1-DIR-02 (Four event triggers into an `effect_outbox`):** Move all L1 AST, import, co-change, PageRank, and fingerprint updates behind an asynchronous, single-writer **Index Outbox** modeled on `t3code@7b7ca65f9a:docs/internals/01_architecture.md:30-47`:
  1. **Filesystem watcher (FF2/FF3 daemon):** Debounced (150–300 ms) per-worktree watcher ignoring `.git`, `.session-archive`, `node_modules`, and `.local-builds`, enqueuing `{ kind: "l1.reindex_files", paths, worktree }`.
  2. **Tool/hook triggers (FF1/FF3 plugin edge):** `ctx.tool.hook("execute.after")` on `write|edit|patch|apply_patch` (`src/plugin.ts:1381-1400`), Claude Code `FileChanged` / `PostToolUse` ([Hooks](https://code.claude.com/docs/en/hooks), fetched `2026-12-04`), and Cursor `afterFileEdit` ([Hooks](https://cursor.com/docs/hooks), fetched `2026-12-04`) emit non-blocking `l1.reindex_files` commands.
  3. **Git hooks / VCS events:** `post-commit`, `post-merge`, `post-checkout`, and `session.status:idle` enqueue incremental `l1.git_cochange_delta` (processing only commits after `git_cochange_commit` watermark rather than scanning full history).
  4. **Test-runner hooks / `shell` completions:** `execute.after` on `shell`/`execute` (or CI/test wrapper) enqueues `l1.record_test_impact` linking executed test files to touched source files via observed `coverage` or import closure.
- **L1-DIR-03 (Content-addressed file skip):** Before re-parsing any file, compare `(path, sha256(bytes))` against `code_file.blob_sha` (`src/archive/index-db.ts:522-531`). Unchanged files cost `O(1)` stat/hash.

### 1.2 Multi-Language AST / Symbol / Call / Test-Impact Graph

Currently `src/honeycomb/ast-skeleton.ts:239-240,1054-1200` uses `new Bun.Transpiler({ loader: "ts" | "tsx" }).scan()` plus a 1,915-LOC TS/TSX lexical scanner (`RF-SUB-05` §2.1). It cannot parse Python, Go, Rust, SQL, or shell, has no call edges, and stores no test-impact graph.

**Directives:**
- **L1-DIR-04 (Tiered parser behind one `CodeLanguageAnalyzer` seam):**
  - **Tier 0 (Zero-dep / FF1 bundle-safe):** Split `src/honeycomb/ast-skeleton.ts` (`1,915` LOC) into `< 500` LOC `Bun.Transpiler` + lexical extractor for TS/TSX/JS/JSX.
  - **Tier 1 (Multi-language CST / FF2 & FF3 daemon):** `web-tree-sitter` (40+ languages via `.wasm` grammars) + `@ast-grep/napi` structural pattern matcher (`RF-SUB-05` §2.2) populating the same SQLite tables (`code_file`, `code_symbol`, `code_import_edge`) with language-agnostic normalized symbol kinds (`function`, `class`, `interface`, `type`, `const`, `method`, `module`).
  - **Tier 2 (Compiler-accurate semantic enrichment / FF3 daemon):** Long-lived LSP / `tsgo` (`@typescript/native-preview`) / SCIP batch indexer populating exact cross-file `code_call_edge` and `reference_count` asynchronously without blocking fast CST updates.
- **L1-DIR-05 (Extend SQLite L1 schema for calls, test impact, and structural fingerprints):** Add three tables alongside existing `code_file`, `code_symbol`, `code_import_edge`, and `git_cochange` (`src/archive/index-db.ts:522-584`):

```sql
CREATE TABLE IF NOT EXISTS code_call_edge (
  from_path TEXT NOT NULL,
  from_symbol TEXT NOT NULL,
  to_path TEXT NOT NULL,
  to_symbol TEXT NOT NULL,
  resolution TEXT NOT NULL, -- 'cst_heuristic' | 'lsp' | 'scip'
  call_line INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (from_path, from_symbol, to_path, to_symbol, call_line)
);
CREATE INDEX IF NOT EXISTS idx_code_call_to ON code_call_edge(to_path, to_symbol);

CREATE TABLE IF NOT EXISTS test_impact_edge (
  source_path TEXT NOT NULL,
  source_symbol TEXT NOT NULL DEFAULT '*',
  test_path TEXT NOT NULL,
  edge_kind TEXT NOT NULL, -- 'static_import' | 'cochange' | 'observed_coverage'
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
  norm_cst_sha256 TEXT NOT NULL, -- normalized AST/token hash (alpha-renamed identifiers)
  minhash_sig BLOB NOT NULL,      -- 64x uint32 MinHash signature over 5-token shingles
  exported INTEGER NOT NULL DEFAULT 0,
  in_degree INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (path, qualified_name)
);
CREATE INDEX IF NOT EXISTS idx_code_fp_sha ON code_fingerprint(norm_cst_sha256);
```

### 1.3 Structural & Semantic Signals Built for AI Coding Agents

1. **Architectural Drift Detection (`l1.drift_report`):**
   - **Boundary rules:** Declarative layer rules stored in `.planning/architecture/boundaries.json` (or `SPEC.md` YAML) evaluated over `code_import_edge` and `@ast-grep/napi` queries on changed files (e.g., `src/tui/**` must not import `bun:sqlite`; `src/protocol/**` must not import `src/opencode/**` — mirroring `../hivemind-steward-oc-devin-dev/test/phase3-boundaries.test.ts` and `t3code@7b7ca65f9a:docs/internals/03_providers.md:22-26`).
   - **Circular dependency & module-ceiling checks:** Run Tarjan strongly-connected-components on `code_import_edge` delta to surface *newly introduced* import cycles; flag files crossing `> 700` LOC (warning) and `>= 1,000` LOC (ceiling violation — catching `hivemind-substrate`'s 9 oversized files documented in `RF-SUB-04` §1.1).
2. **Overlapping / Redundant / Stale Code Detection (`l1.overlap_check`):**
   - **Pre-authoring duplicate probe:** Before an agent writes a new utility or during `pre-commit`/review, query `code_fingerprint` (`norm_cst_sha256` exact match or `minhash_sig` Jaccard `>= 0.70`) + FTS5/vector match on `(qualified_name, signature)`. Example output: `"Existing helper estimateTokens at src/archive/primitives.ts:51-54 (0.94 structural match) — reuse instead of reimplementing in src/changes/model.ts:251"` (grounded in actual repo duplication visible in `src/changes/model.ts:251-253` vs `src/archive/primitives.ts:51-54`).
   - **Dead / stale export check:** Query `code_fingerprint WHERE exported = 1 AND in_degree = 0` filtered against `package.json` `exports` / plugin entrypoints (`index.ts`, `tui.tsx`), emitting candidate dead exports for `rg` confirmation.
3. **Cross-File Overview Restoration (`l1.overview_card`):**
   - Combine `code_file.pagerank` (`src/honeycomb/pagerank.ts`), 2-hop reverse-import blast radius (`code_import_edge`), and hidden temporal coupling (`git_cochange WHERE has_static_edge = 0`, `src/honeycomb/cochange.ts`) into a `<= 600`-token map anchored with `[path:L1-L2]` jumps so an agent regaining orientation after compaction or entering an unfamiliar slice sees the structural spine without reading 15 files.

### 1.4 Augmenting Native Agent Tools (`rg`, `glob`, `shell`, `code-mode`)

Benchmarks and UAT (`RF-SUB-05` §2.3, `(historical 2026-10-19 audit: REPORT-native-vs-substrate.md)`) show agents already dominate literal text search via `rg`/`grep` and `glob`. Substrate **loses** when it competes with `rg` or dumps full ASTs/files; it **wins** when it answers **multi-hop structural questions `rg` cannot answer in one call** and hands back exact `[path:L1-L2]` ranges for `read` / `rg`.

**Directives:**
- **L1-DIR-06 (Thin Tool/CLI/MCP Surface — `<= 400–800` tokens per card):** Expose four surgical read-only queries over CLI (`substrate intel ...`), MCP (`substrate_intel_*`), and OpenCode tools (`options: { namespace: "substrate", codemode: true }` per `@opencode/plugin@2.4.2` `Server` doc):
  1. `intel.impact({ paths, symbols? })` -> Returns **minimal impacted test set** (ordered by `observed_coverage` > `static_import` > `cochange` with exact `bun test <files>` command), **reverse-import blast radius** (`<= 10` callers with `[path:L1-L2]`), and **hidden `git_cochange` partners** (`has_static_edge = 0`).
  2. `intel.similar({ signatureOrSnippet, intent?, limit? })` -> Pre-authoring duplicate check returning top `<= 5` existing helpers (`[path:L1-L2]`, Jaccard/cosine score, signature).
  3. `intel.drift({ scopePaths? })` -> Boundary violations, newly added import cycles, `>700`/`>1000` LOC breaches, and `exported=1, in_degree=0` stale export candidates.
  4. `intel.overview({ focusPaths, maxTokens: 600 })` -> Top PageRank hubs + depth-1/2 symbol line-ranges (`[path:L1-L2]`) + entrypoints, formatted specifically to feed directly into native `read(offset, limit)` or `rg(path)`.
- **L1-DIR-07 (Never dump raw AST JSON or full files):** Every response carries `truncated: boolean`, `tokenEstimate`, and a narrowing parameter (`path`, `symbol`, `depth`). Unknown actions MUST throw a typed validation error (never silently fall back to `status` as `src/plugin.ts:1299-1315` currently does).

---

## 2. Layer 2 — Living Core Governance & Artifacts

### 2.1 Auto-Detected Repository Initialization & Onboarding Context Embedding

`hivemind-substrate`'s own `.planning/STATE.md` and `.planning/ROADMAP.md` lack YAML frontmatter, `STRUCTURE.md` and `GLOSSARY-MAP.md` do not exist, and `docs/agents/` omits `harness-and-agents.md` (`RF-SUB-04` §1.1), whereas `hivemind-steward-oc-devin-dev` implements the full `/Users/MAC/Documents/coding-projects/.agents/skills/setup-project-workflow/SKILL.md:1-124` 5-variable convention (`RF-SUB-04` §2.2).

**Directives:**
- **L2-DIR-01 (Auto-detected initialization probe on repo registration — non-destructive):** On first workspace/project attach (or CLI `substrate gov init-check`), detect read-only:
  1. Git root (`git rev-parse --show-toplevel`) & multi-repo parent workspace (`../AGENTS.md`, `../.agents/skills.json`).
  2. Instruction & steering files (`AGENTS.md`, `CLAUDE.md`, `## Agent skills` block).
  3. Workflow docs (`docs/agents/{issue-tracker,triage-labels,domain,artifacts,harness-and-agents}.md`).
  4. Living skeleton (`PROJECT.md` / `.planning/PROJECT.md`, `ROADMAP.md`, `STATE.md`, `STRUCTURE.md`, `GLOSSARY.md` / `GLOSSARY-MAP.md`, `.planning/phases/<slug>/{SPEC.md,TICKET-INDEX.md,tickets/*.md,UAT.md}`).
  5. Antigravity `.git`-boundary manifests (`.agents/rules.json`, `.agents/skills.json` — validating zero `~/` paths per `setup-project-workflow/SKILL.md:64,113`) and `opencode.json` `references` (`resolve-references.mjs list`).
  - Emit a structured `GovernanceReadiness` report (`complete | partial | uninitialized`, listing exact missing artifacts and proposing `setup-project-workflow` bootstrap without mutating files silently).
- **L2-DIR-02 (Cache-friendly, task-intent onboarding context embedding):**
  - Artificial Analysis token-mix telemetry (`RF-SUB-05` §1.6) proves unshifting changing text to `event.system[0]` (as `src/archive/valve.ts:1528` and `src/plugin.ts:1335` currently do) **invalidates provider prompt caches** on every turn.
  - **Fix:** Split onboarding injection into two tiers:
    1. **Stable session-start tier (prefix-pinned):** `AGENTS.md` + compact `GLOSSARY` shared kernel + `STRUCTURE.md` module map loaded once at session start (`SessionStart` / initial `system` prompt). Never mutated mid-session.
    2. **Task-intent dynamic tier (keyed suffix / non-prefix):** Resolve the active task's `slice`, `ticket`, `REQ-*`, `ADR-*`, and `write_lease` symbols via Layer-4 hybrid recall + `GLOSSARY-MAP.md` bounded-context routing (`../hivemind-steward-oc-devin-dev/GLOSSARY-MAP.md:5-17`), and inject into a **keyed instruction block** (`ctx.session.instructions.entry.put("substrate.onboarding", ...)` in OpenCode `v2.4.x` per [Server](https://opencode.ai/docs/build/plugins/server/), fetched `2026-12-04`; `thread/inject_items` in Codex per [App Server](https://developers.openai.com/codex/app-server), fetched `2026-12-04`; or `SessionStart`/`UserPromptSubmit` `additionalContext` in Claude Code/Cursor) strictly `<= 600` tokens.

### 2.2 Standardized YAML-Frontmatter & Canonical URI Metadata

Aligning directly with `../hivemind-steward-oc-devin-dev/.planning/SPEC.md:1-23`, `../hivemind-steward-oc-devin-dev/.planning/phases/acp-v2-canonical-core/tickets/ACP-V2-06.md:1-72`, `hivemind-substrate/docs/agents/artifacts.md:29-33`, and `setup-project-workflow/SKILL.md:32,55-58`, every Layer-2 artifact carries a validated YAML frontmatter header:

```yaml
---
id: ACP-V2-06                              # or SPEC-SUB-01, ADR-013, GLOSSARY-PROTOCOL, STATE, STRUCTURE
kind: ticket                               # project | roadmap | state | structure | glossary | spec | adr | plan | ticket | uat | research
uri: hm://coding-projects/hivemind-steward/acp-v2-canonical-core/ticket/ACP-V2-06
title: "Antigravity 1.5.22 readiness and host permission lifecycle"
status: open                               # draft | active | open | in_progress | engineering_verified | uat_pending | done | blocked | superseded
phase: acp-v2-canonical-core               # phase slug (nullable for root docs)
dependencies: [ACP-V2-04]                  # upstream IDs / URIs
github_issue: 42                           # integer or null (null = local-only / unpublished)
requirements: [REQ-HM-08, REQ-HM-16]       # spec REQ-* IDs governed or implemented
adr_anchors: [ADR-013, ADR-012]            # governing ADR IDs
glossary_domains: [GLOSSARY.md, src/protocol/GLOSSARY.md]
write_lease:                               # explicit disjoint file/glob ownership
  - src/harnesses/antigravity/**
  - test/antigravity-*.test.ts
code_anchors:                              # optional symbol-level links -> Layer 1
  - path: src/core/permission-policy.ts
    symbols: [evaluatePermissionPolicy]
test_anchors:                              # required when status in [engineering_verified, done]
  - path: test/phase3d-antigravity.test.ts
    proves: [REQ-HM-08, REQ-HM-16]
proves:                                    # machine-checkable command/grep/receipt assertions
  - kind: test
    command: "bun test test/phase3d-antigravity.test.ts"
updated: "2026-12-04T01:00:00Z"
---
```

**SQLite Layer-2 Projection Tables (in `index.sqlite`):**

```sql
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
  relation TEXT NOT NULL, -- 'requires' | 'governed_by_adr' | 'depends_on' | 'leases_path' | 'binds_symbol' | 'verified_by_test' | 'verified_by_receipt'
  metadata_json TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (src_uri, dst_uri, relation)
);
CREATE INDEX IF NOT EXISTS idx_gov_edge_dst ON governance_edge(dst_uri, relation);
```

### 2.3 Artifact-to-Code Drift Detection (`l2.drift_audit`)

As `src/changes/model.ts:4-8` notes, uncontrolled markdown docs drift rapidly in the wild. Layer 2 turns drift detection into a deterministic query joining `governance_doc`/`governance_edge` with Layer 1 (`code_file`, `code_symbol`, `test_impact_edge`) and Layer 4 (`verification_receipt`, `src/changes/`):

| Drift Class | Detection Rule | Actionable Diagnostic |
|---|---|---|
| **Stale Path / Symbol Anchor** | `STRUCTURE.md` entry, `write_lease` literal path, or `code_anchors` symbol missing from `code_file` / `code_symbol` | `"STRUCTURE.md:44 references src/hosted/lane.ts (deleted); code_symbol missing evaluateLegacyLane"` |
| **Unverified Requirement (`REQ-*`)** | `SPEC.md` `requirements[]` item has zero `governance_edge` to any `test_anchors` or `verification_receipt` (`exit_code = 0`, `fresh = 'fresh'`) while `status` claims `engineering_verified` or `done` | `"REQ-SUB-14 has no fresh verification_receipt; ticket status downgraded to unverified"` |
| **Orphaned / Violated `ADR-*`** | Accepted `ADR-*` with architectural boundary rule (`forbidden_imports` / `required_contract`) violated in Layer-1 `code_import_edge`, or referencing retired modules | `"ADR-008 boundary violated: src/tui/panel.tsx imports bun:sqlite"` |
| **Gate Inflation (`STATE.md`)** | `STATE.md` claims `ENGINEERING_VERIFIED` or `DONE`, yet `src/changes/` shows dirty `material` source edits newer than the latest `verification_receipt` (`receipt.worktree_tree_sha != current_tree_sha`) | `"STATE.md gate stale: 3 material edits occurred after last bun test receipt"` |
| **Cross-Context Term Collision** | New symbol/doc uses an overloaded term listed in `GLOSSARY-MAP.md` (`Binding`, `Admission`, `Lane`, `Generation`, `Unknown`, `Continuation` per `../hivemind-steward-oc-devin-dev/GLOSSARY-MAP.md:23-30`) without domain qualifier | `"Ambiguous term 'Binding' in SPEC draft; qualify as Child binding vs Root binding"` |

---

## 3. Layer 3 — Project Synthesis Knowledge-Base

### 3.1 Event-Driven, Task-Conditional Synthesis

Rather than injecting static mega-prompts or relying on hardcoded bug-string regexes (such as the two historical regexes in `src/viewports/semantic-digest.ts:689-702`), Layer 3 maintains a **structured Knowledge-Base index** updated asynchronously on workspace/config/test/session events and queried only when task context matches:

1. **Local `opencode.json` `references` (`~/.local/share/opencode/repos/**`):**
   - Index declared `references` (`alias`, `repo_url`, `tracked_ref`, `local_checkout_path`, `local_head_sha`, `installed_pkg_version`, `last_checked_at`).
   - Enforce **exact-tag anti-drift discipline** (`AGENTS.md` / HQ §3.1): when an agent queries a reference (e.g., `opencode-v2`, `opentui`, `t3code`), verify via `resolve-references.mjs inspect-ref` whether the local checkout HEAD matches the installed `node_modules` pin. Example surfaced by `RF-SUB-04` §3.2 and `RF-SUB-05` §1.1: `opencode@v2@4617210822` lacks `gui.mdx` and `server.mdx` while `../hivemind-steward-oc-devin-dev/node_modules/@opencode/plugin@2.4.2` exports `./gui*` — Layer 3 tags local `opencode-plugins-docs@4617210822` as `stale_for_gui_api` and triggers live doc validation.
2. **Curated Authored Skills (`SKILL.md` across repo -> workspace -> global tiers):**
   - Index YAML frontmatter (`name`, `description`, file/path/tool triggers) + SHA-256 of body.
   - Surface **task-conditional skill recommendations** (`<= 150` tokens) only when active `write_lease` / edited paths / intent match (`src/changes/` or `UserPromptSubmit`), skipping skills already recorded as active in `skill_load_ledger` (`src/archive/index-db.ts:343-362`).
3. **Research Artifacts (`.planning/research/RF-*.md`):**
   - Index section headings, `source_ledger` URLs/commits, `fetched_at` dates, and explicit `UNKNOWN / UNVERIFIED` spans (`SPEC.md` §3.4) so agents never treat an `UNKNOWN / UNVERIFIED` claim or expired external fetch as settled truth.
4. **Implementation Retrospectives & Grounded Repeated-Error Patterns:**
   - **Retire** hardcoded regex decision extraction (`src/viewports/semantic-digest.ts:689-702`).
   - Synthesize `kb_error_pattern` records **only from grounded execution failures**: paired `(failing tool_call / PostToolUseFailure / verification_receipt exit != 0)` -> `(subsequent diff in src/changes/ that made the same check pass with fresh receipt)`.
   - Store normalized failure signature (`error_class`, `tool_or_command`, `stack_or_code_anchor`, `root_cause_summary`, `repair_commit_or_blob_uri`, `recurrence_count`, `promoted_to_structural_check_uri`). When an agent hits a matching failure signature or touches the same fragile module, Layer 3 injects the grounded 3-line precedent (`what failed`, `why`, `exact fix commit/test`) and flags recurring patterns (`recurrence_count >= 2`) for promotion into Layer-1 lint/boundary rules (`principle-encode-lessons-in-structure`).

### 3.2 Concrete Validation Strategies

| Synthesis Domain | Concrete Validation Protocol | Failure / Rejection Condition |
|---|---|---|
| **External APIs & SDKs** | **3-Way Pin & Contract Triangulation:** (1) Read installed `node_modules/<pkg>/package.json` + `.d.ts` exports (`RF-SUB-04` §3.1); (2) Run `inspect-ref --ref <tag>` on `~/.local/share/opencode/repos/**` when tag matches; (3) If tag lags (`4617210822` < `2.4.2`) or API is external, fetch primary doc URL with retrieval date & section heading (`RF-SUB-05` §1.1). | **Reject** any synthesized API guide that relies on an unverified moving branch (`@main`/`@v2`) without checking `node_modules` `.d.ts`, or omits `fetched_at` / marks guessed flags as verified. |
| **Architectures** | **Boundary + Failure-Mode Matrix Validation:** (1) Check proposed module dependencies against Layer-1 `code_import_edge` & Layer-2 `ADR-*` boundary rules; (2) Validate runtime constraints empirically (e.g., `setCustomSQLite` process-lock probe in `RF-SUB-05` §3.1, `client.event.subscribe` live-only replay drop in `RF-SUB-05` §1.2); (3) Check clean-room architectural parity (e.g., Steward `REQ-HM-04` single execution owner vs `t3code` `Orchestrator -> EventSink -> EffectWorker`). | **Reject** architecture proposals that place blocking I/O on `<2 ms` hooks, split execution ownership across competing controllers, or assume live SSE streams provide durable replay. |
| **Test Strategies** | **Public-Seam + Minimal-Impact + Tamper-Evident Receipt:** (1) Verify tests target public interfaces (`src/rpc.ts`, tool handlers, ACP translator seams) rather than private helper mocks; (2) Cross-check test selection against Layer-1 `test_impact_edge` so all reverse-import impacted suites run; (3) Compute a **tamper-evident `verification_receipt`** recording `(command, cwd, exit_code, git_head_sha, worktree_tree_sha, test_files_sha256_json, duration_ms, executed_at)`. | **Reject** (anti-reward-hacking, aligned with AA Harbor judge in `RF-SUB-05` §1.6) any pass claim where `test_files_sha256` changed inside the same edit without explicit test-ticket authorization, `worktree_tree_sha` is older than latest dirty edit (`stale`), or `exit_code != 0`. |

---

## 4. Layer 4 — Trajectory Control Plane

### 4.1 Standardized Cross-Harness Trajectory Schema (All 8 Named Harnesses)

To unify trajectories across **OpenCode, Antigravity, Claude Code, Cursor, Devin, T3-Code, Codex, and generic ACP agents** without coupling to unstable private files (`RF-SUB-05` §1.5), Layer 4 adopts a **canonical event-sourced projection schema** inspired by `t3code`'s `orchestration_v2_*` tables (`statev2.sqlite`, `RF-SUB-04` §4.2), `hivemind-steward`'s `src/protocol/canonical.ts` + `src/core/native-binding.ts`, and `hivemind-substrate`'s `src/changes/model.ts` hash-chain attribution.

#### Canonical SQLite Trajectory Tables

```sql
-- 1. Cross-harness session / thread identity (app IDs primary, provider IDs scoped refs)
CREATE TABLE IF NOT EXISTS trajectory_session (
  session_uri TEXT PRIMARY KEY,           -- hm://<ws>/<proj>/<slice>/<session_id>
  session_id TEXT NOT NULL UNIQUE,        -- canonical app/substrate ID
  root_session_id TEXT NOT NULL,
  parent_session_id TEXT,
  depth INTEGER NOT NULL DEFAULT 0,
  harness TEXT NOT NULL,                  -- 'opencode'|'antigravity'|'claude_code'|'cursor'|'devin'|'t3code'|'codex'|'acp'
  driver TEXT NOT NULL,                   -- 'opencode_db'|'steward_acp_v1'|'acp_v2'|'claude_hooks'|'cursor_acp'|'codex_app_server'|'t3_statev2'
  native_session_ref TEXT,                -- provider/foreign session or thread ID
  native_parent_ref TEXT,
  project_root TEXT NOT NULL,
  worktree_root TEXT NOT NULL,
  branch TEXT,
  model_ref TEXT,                         -- provider/model#effort
  slice_slug TEXT,
  ticket_id TEXT,
  status TEXT NOT NULL,                   -- 'running'|'idle'|'requires_action'|'compacting'|'completed'|'error'|'unknown'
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

-- 2. Turns & normalized step items (messages, reasoning, tool_call, diff, permission, compaction)
CREATE TABLE IF NOT EXISTS trajectory_turn (
  turn_uri TEXT PRIMARY KEY,              -- <session_uri>/turn/<turn_index>
  session_id TEXT NOT NULL,
  turn_index INTEGER NOT NULL,
  native_turn_id TEXT,
  prompt_blob_sha TEXT,
  stop_reason TEXT,                       -- 'end_turn'|'cancelled'|'max_tokens'|'tool_use'|'error'|'unknown'
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  UNIQUE (session_id, turn_index)
);

CREATE TABLE IF NOT EXISTS trajectory_item (
  item_uri TEXT PRIMARY KEY,              -- <turn_uri>/item/<ordinal>
  session_id TEXT NOT NULL,
  turn_index INTEGER NOT NULL,
  ordinal INTEGER NOT NULL,
  item_kind TEXT NOT NULL,                -- 'user'|'assistant'|'reasoning'|'tool_call'|'subagent_spawn'|'diff'|'permission'|'compaction'|'skill'
  call_id TEXT,
  tool_name TEXT,
  status TEXT,                            -- 'pending'|'running'|'completed'|'error'|'cancelled'
  target_path TEXT,
  summary TEXT NOT NULL DEFAULT '',       -- bounded <=240 char digest for fast viewport/FTS
  payload_blob_sha TEXT,                  -- content-addressed full text/JSON in blobs/<sha>.txt
  raw_source_ref TEXT NOT NULL,           -- e.g. 'opencode.db:session_part:<id>' | 'acp:tool_call:<id>' | 'codex:item:<id>'
  created_at INTEGER NOT NULL,
  UNIQUE (session_id, turn_index, ordinal)
);
CREATE INDEX IF NOT EXISTS idx_traj_item_path ON trajectory_item(target_path, created_at DESC);

-- 3. Hash-chained edit attribution & checkpoints (generalized from src/changes/model.ts)
CREATE TABLE IF NOT EXISTS trajectory_edit_attribution (
  attribution_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  turn_index INTEGER,
  call_id TEXT,
  rel_path TEXT NOT NULL,
  op TEXT NOT NULL,                       -- 'add'|'modify'|'delete'|'rename'
  before_sha256 TEXT,
  after_sha256 TEXT,
  disk_sha256 TEXT,
  attribution_kind TEXT NOT NULL,         -- 'agent'|'agent_sealed'|'agent_fragment'|'agent_shell'|'other_session'|'pre_existing'|'unknown'
  proof_rule TEXT NOT NULL,               -- 'commit'|'ledger'|'ledger-fragment'|'git_patch'|'shell'|'baseline'
  commit_sha TEXT,
  hidden_checkpoint_ref TEXT,             -- refs/hivemind/checkpoints/<id> (t3code pattern)
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_traj_attr_path ON trajectory_edit_attribution(rel_path, created_at DESC);

-- 4. Tamper-evident verification receipts (Layer 1/3/4 shared truth)
CREATE TABLE IF NOT EXISTS verification_receipt (
  receipt_uri TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  turn_index INTEGER,
  command TEXT NOT NULL,
  cwd TEXT NOT NULL,
  exit_code INTEGER NOT NULL,
  outcome TEXT NOT NULL,                  -- 'pass'|'fail'|'unknown'
  git_head_sha TEXT NOT NULL,
  worktree_tree_sha TEXT NOT NULL,
  test_files_sha256_json TEXT NOT NULL,   -- map of executed test paths -> sha256 at run time
  output_blob_sha TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  executed_at INTEGER NOT NULL
);

-- 5. Cross-layer provenance graph edges (bridges L1 code, L2 gov, L3 kb, L4 trajectory)
CREATE TABLE IF NOT EXISTS provenance_edge (
  src_uri TEXT NOT NULL,
  dst_uri TEXT NOT NULL,
  relation TEXT NOT NULL,                 -- 'spawns'|'reads'|'edits'|'verifies'|'implements_ticket'|'cites_kb'|'violates_adr'|'repairs'
  session_id TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (src_uri, dst_uri, relation)
);
CREATE INDEX IF NOT EXISTS idx_prov_dst ON provenance_edge(dst_uri, relation);
```

#### 8-Harness Ingestion & Normalization Matrix

Every harness adapter outputs canonical `TrajectoryCommand` events into the single-writer outbox, relying strictly on verified stable interfaces (`RF-SUB-04`, `RF-SUB-05`) and marking uninspected private disk stores `UNKNOWN / UNVERIFIED`:

| Harness | Verified Stable Ingestion Seams (Primary Sources) | Normalized Mapping to `trajectory_*` | Private / Uninspected Store Status (`UNKNOWN / UNVERIFIED`) |
|---|---|---|---|
| **1. OpenCode** | Read-only `opencode.db` joining `session_v2` + `session_message` + **`session_part`** (`ordinal` ordered — fixing the 87,220-part `v2.4.x` blindness in `RF-SUB-04` §4.1) + `kv` + `blob*`; `@opencode/plugin` hooks (`execute.after`, `compaction`, `session.status`); `@opencode/sdk` / `OpenCode.make`. | `session_v2.id` -> `session_id`; `session_part.type` (`tool`/`reasoning`/`text`) -> `trajectory_item`; `write`/`edit`/`patch` -> `trajectory_edit_attribution` (`src/changes/`). | None for primary OpenCode tables inspected (`opencode.db` non-sensitive schema verified in `RF-SUB-04` §4.1). |
| **2. Antigravity** | `hivemind-steward` ACP driver (`src/harnesses/antigravity/`, `src/protocol/canonical.ts`) + `opencode.db` `kv` bindings (`bindings/*`, `root-bindings/*`, `3,846`/`1,867` rows in `RF-SUB-04` §4.1) + `agy acp` wire events. | `kv_binding.foreign_session_id` -> `native_session_ref`; `child_session_id` -> `session_id`; ACP `tool_call` / diffs -> `trajectory_item` & `trajectory_edit_attribution`. | Standalone Antigravity App/CLI internal session store outside ACP wire & `opencode.db` `kv`: **`UNKNOWN / UNVERIFIED`**. |
| **3. Devin** | `hivemind-steward` `devin acp` driver (`src/harnesses/devin/`) + `kv` bindings + ACP v1 `session/update` (`tool_call`, `diff`, `plan`) & permission relays. | `foreign_session_id` -> `native_session_ref`; Steward `consumedInputs` / `servingWitness` -> turn provenance; ACP `diff` (`oldText`/`newText` -> SHA-256) -> attribution. | Devin cloud/CLI internal transcript DB outside ACP wire & `opencode.db` `kv`: **`UNKNOWN / UNVERIFIED`**. |
| **4. Claude Code** | `.claude/settings.json` / plugin HTTP & command hooks (`SessionStart`, `PreToolUse`, `PostToolUse` incl. `bashEditDiff`, `PostToolBatch`, `SubagentStart`/`Stop`, `PreCompact`/`PostCompact`, `FileChanged`, `WorktreeCreate`, `SessionEnd`); Agent SDK callbacks; `-p --output-format stream-json`; `@agentclientprotocol/claude-agent-acp` (`RF-SUB-05` §1.5.A). | `session_id` + `agent_id` -> `trajectory_session` parent/child tree; `PostToolBatch` -> batched `trajectory_item`; `FileChanged` + `bashEditDiff` -> `trajectory_edit_attribution`. | `~/.claude/projects/<project>/<session-id>.jsonl` internal record keys: **`UNKNOWN / UNVERIFIED`** (explicitly documented as unstable internal format; do not couple parser to it). |
| **5. Cursor** | Native `agent acp` (`cursor-agent acp`, `cursor/*` extensions + ACP `subagents`) and `.cursor/hooks.json` (`sessionStart`/`End`, `preToolUse`, `postToolUse`, `subagentStart`/`Stop`, `afterShellExecution`, `afterFileEdit`, `preCompact`, `afterAgentResponse`) (`RF-SUB-05` §1.5.B). | `conversation_id` + `generation_id` -> `session_id`/`turn_index`; `agent_transcript_path` / subagent ACP `sessionId` -> child actor; `afterFileEdit` -> `trajectory_edit_attribution`. | Cursor Desktop `state.vscdb`, `~/.cursor/projects/`, and raw `transcript_path` internal schema: **`UNKNOWN / UNVERIFIED`**. |
| **6. Codex** | `codex app-server` JSON-RPC (`thread/*`, `turn/*`, `item/*`, `thread/inject_items`), `@openai/codex-sdk`, `hooks.json` (`PreModelRequest`, `PostModelRequest` with `token_usage`, `PreToolUse`, `PostToolUse`, `SubagentStart`/`Stop`, `PreCompact`/`PostCompact`), or `@agentclientprotocol/codex-acp` (`RF-SUB-05` §1.5.C). | `thread.id` -> `native_session_ref`; `turn.id` -> `trajectory_turn`; `item/*` -> `trajectory_item`; `PostModelRequest.token_usage` -> token accounting. | `~/.codex/*.sqlite` (`state_5.sqlite`, `logs_2.sqlite`, `thread_history_1.sqlite`) & rollout `.jsonl` internal schema: **`UNKNOWN / UNVERIFIED`** (explicitly marked unstable in Codex hooks docs). |
| **7. T3 Code** | Read-only `~/.t3/userdata/statev2.sqlite` (`orchestration_v2_projection_threads`, `runs`, `run_attempts`, `nodes`, `turn_items`, `subagents`, `checkpoints`, `RF-SUB-04` §4.2) + T3 RPC contracts (`t3code@7b7ca65f9a`). | Direct 1:1 mapping: `thread_id`/`node_id` -> `trajectory_session`/`actor`; `turn_items` -> `trajectory_item`; `checkpoints` -> `hidden_checkpoint_ref`. | Verified read-only against live `statev2.sqlite` (`RF-SUB-04` §4.2); internal auth/secret tables untouched (`SPEC.md` §1.4). |
| **8. Generic ACP Agents** | Dual-stack ACP v1 + v2 Preview canonical adapter (`src/protocol/canonical.ts`, `v1-translator.ts`, `v2-transport.ts`, `@agentclientprotocol/sdk` `protocol-router.ts`, `RF-SUB-05` §1.4). | v2 `messageId` + `state_update` (`running`/`idle`/`requires_action`) -> `trajectory_turn`; `subagent_update` -> child `trajectory_session`; `git_patch` + `changes[]` -> `trajectory_edit_attribution`; `compaction_update` -> compaction item. | Vendor-specific internal stores behind third-party ACP servers: **`UNKNOWN / UNVERIFIED`** (governed by strict ACP compliance rule `t3code@7b7ca65f9a:docs/internals/03_providers.md:14-21`). |

### 4.2 Hierarchical Namespace & Canonical URI Metadata

Every entity across Layers 1–4 carries a deterministic, collision-free `hm://` URI so `provenance_edge`, Layer-2 YAML frontmatter, Layer-3 citations, and Layer-4 search results resolve through one address space:

```text
Root Workspace / Project:   hm://<workspace_slug>/<project_slug>
Layer 1 (Code / Test):      hm://<ws>/<proj>/code/<rel_path>[#<qualified_symbol>[:L<start>-L<end>]]
Layer 2 (Governance Doc):   hm://<ws>/<proj>/gov/<kind>/<id>[#<req_or_section>]
Layer 3 (Synthesis KB):     hm://<ws>/<proj>/kb/<ref_or_skill_or_pattern>/<id>
Layer 4 (Trajectory):       hm://<ws>/<proj>/<slice_or_default>/<session_id>[/turn/<n>[/item/<ord>]]
Layer 4 (Blob / Receipt):   hm://<ws>/<proj>/blob/<sha256>  |  hm://<ws>/<proj>/receipt/<receipt_id>
```

### 4.3 Relational + Graph + Local-Embedding Hybrid Retrieval

Pure vector search drops exact IDs (`ACP-V2-06`, `call_abc123`, `session/request_permission`), while pure FTS5 misses intent phrasing (`"where we prevented steward context collision"`).

**Directives:**
- **L4-DIR-01 (Scoped FTS5 to avoid duplicating OpenCode's `SessionSearchIndex`):** OpenCode `v2.4.2` already introduces trigger-maintained FTS5 `session_search` over titles and `user|assistant|compaction` messages (`opencode@v2.4.2:packages/core/src/session/search-index.ts:1-90`). Substrate FTS5 (`substrate_fts`) MUST focus on what OpenCode does **not** index cleanly: (1) `delegation_turn.response_blob` & cross-harness `trajectory_item.summary`, (2) Layer-1 `code_symbol` + docstrings, (3) Layer-2 `governance_doc` (`SPEC`/`ADR`/`REQ`/`ticket`), and (4) Layer-3 `kb_error_pattern` & `references` metadata — updated **incrementally by session/doc key**, never via full-table `DELETE` (`src/viewports/semantic-digest.ts:997-999`).
- **L4-DIR-02 (3-Ranker RRF Fusion with `k = 60`):**

$$\text{RRF}(d) = \sum_{r \in \{\text{FTS5}, \text{Dense}, \text{GraphRecency}\}} \frac{w_r}{60 + \text{rank}_r(d)}$$

  - **Ranker 1 (FTS5 BM25):** `bm25(substrate_fts, 2.0, 1.5, 3.0, 1.0)` weighting `symbol_or_path` highest (`3.0`).
  - **Ranker 2 (Dense Local Cosine — graceful offline degradation):**
    - *FF1 / zero-native-addon mode:* Store optional quantized `Float32Array` / `Int8` blobs in `embedding_vector(uri, model_id, dims, vec_blob)` and compute dot-product scan in Bun (`~1–4 ms` up to 50k vectors, `RF-SUB-05` §3.2) populated via Ollama (`127.0.0.1:11434/api/embed`) when reachable.
    - *FF2 / FF3 daemon mode:* Call `Database.setCustomSQLite("/opt/homebrew/opt/sqlite/lib/libsqlite3.dylib")` once at daemon boot (`RF-SUB-05` §3.1) to enable `sqlite-vec` (`vec0`) or `usearch` backed by Ollama, `@huggingface/transformers` / `fastembed`, or Apple MLX sidecar.
    - *Degradation rule:* If embedder is offline or vector table is empty, seamlessly fall back to 2-way `(FTS5 + GraphRecency)` with zero user-facing error.
  - **Ranker 3 (Graph + Recency Prior):** 1–2 hop expansion from active `slice` / `session_id` / `write_lease` across `provenance_edge`, `governance_edge`, `code_import_edge`, and `git_cochange`, combined with exponential recency decay `exp(-age_days / 14)` for trajectory items.

### 4.4 ACP / OpenCode Session Projection & Multi-Harness UI Seams with `hivemind-steward-oc-devin-dev`

Verified `RF-SUB-04` §2.3 shows `hivemind-steward-oc-devin-dev/opencode.json:6-8` currently **opts out** of `hivemind-substrate` due to hook collision. Integration requires four strict boundary contracts:

1. **Resolve the dual `context` hook collision (P0 blocker):**
   - Steward registers a provider-scoped `context` hook (`src/delegation/native-registration.ts:369-443`) that hashes `event.messages` and `event.system` into `options[NATIVE_CONSUMED_KEY]`, plus an unscoped `context|compaction|generate` sanitizer (`context-replay.ts:79-95`).
   - Substrate (`src/plugin.ts:1324-1338`) currently registers an **unscoped** `context` hook mutating `event.messages` in place and unshifting strings into `event.system[0]`, corrupting Steward's `NATIVE_CONSUMED_KEY` provenance and busting prompt caches.
   - **Directive (L4-DIR-03):** Substrate MUST (a) inspect `event.providerID` / `ctx.session.get` and **skip** foreign native-delegation providers (`devin-native`, `antigravity-native`, or any provider declaring `nativeHarnessCustody`) in its `context` hook, (b) stop opportunistic `event.messages` mutation below real context-pressure threshold, (c) move dynamic signals to `ctx.session.instructions.entry` (cache-prefix safe), and (d) skip `compaction` injection whenever `event.result !== undefined` (`../hivemind-steward-oc-devin-dev/src/delegation/native-registration.ts:445`). Also retire `KEEP_RESULT` delegation exemptions (`src/archive/valve.ts:21`) and `persistBlobsToDisk: false` (`:1464,1482`) for native OpenCode sessions once blobs are archived cleanly.
2. **Clean Ownership Split (No Competing Execution Owners):**
   - **Steward owns (`REQ-HM-01..24`):** Harness-as-Model provider registration, ACP v1/v2 canonical spine (`src/protocol/`), `kv` binding custody (`bindings/*`, `root-bindings/*`), pre-turn catalog discovery, and permission relays. Per `../hivemind-steward-oc-devin-dev/.planning/SPEC.md` (`REQ-HM-10:183-184`, `REQ-HM-21:272-274`, `:339-341`), Steward **explicitly forbids** a Steward Settings page, Settings RPC, or custom session UI (quarantined in `legacy/`), keeps `tui.tsx` a 6-line no-op, and has zero active `@opencode/plugin/gui` usages in `src/`.
   - **Substrate owns:** 4-layer read/index substrate (L1 code/test intel, L2 governance, L3 synthesis KB, L4 cross-harness trajectory + `src/changes/` attribution + RRF recall), TUI inspection (`tui.tsx` updated to `@opencode/plugin@2.4.2` / `@opentui/solid@0.9.x`), and any future ACP/control-plane GUI panel or `SettingsPage` (`@opencode/plugin/gui` `Server` + `Panel` + `Contract` or standalone T3-like shell in FF2/FF3) — unless Steward's `SPEC.md` is explicitly amended.
3. **Adopt `Command -> Event -> Projection + EffectOutbox` (`t3code` clean-room):**
   - Ingested turns, ACP `state_update`/`subagent_update` frames, `opencode.db` `session_part` deltas, and hook payloads enter a serialized `Command` handler -> atomic SQLite transaction updating `trajectory_*` projections + `effect_outbox` -> async `EffectWorker` running L1 AST, L2 drift, L3 pattern synthesis, embeddings, and hidden Git checkpoint refs (`refs/hivemind/checkpoints/*`) outside DB locks.
   - Because `@opencode/client` `events.subscribe()` is **live-only with no replay** (`RF-SUB-05` §1.2), the daemon pairs live event streams with periodic/on-reconnect `(session_id, max_seq, source_updated_at)` watermark reconciliation against `opencode.db` and `kv`.
4. **Cross-Harness Session UI & Steering Projection:**
   - Project every active root and subagent session (`trajectory_session`) with live `status` (`running | idle | requires_action`), `src/changes/` dirty attribution summary, pending permission requests, and `verification_receipt` badges.
   - Route user steering/cancellation by harness capability: OpenCode SDK (`session.prompt` / `abort`), Steward ACP (`session/prompt` / `session/cancel` via OpenCode native `subagent`), Codex `app-server` (`turn/steer` / `turn/interrupt` / `thread/inject_items`), or Cursor/Claude ACP (`session/cancel`). Never fabricate rewind on harnesses that lack native rewind (`t3code@7b7ca65f9a:docs/internals/03_providers.md:62-63`).

---

## 5. Cross-Layer Contract Diagram, Boundary Schemas & Operational Guarantees

### 5.1 End-to-End Cross-Layer Contract Diagram

```text
+---------------------------------------------------------------------------------------------------+
|                                   8 HARNESSES & LIVE REPO SOURCES                                 |
|  [OpenCode DB+Hooks] [Steward ACP v1/v2: Devin, Agy] [Claude Hooks/SDK] [Cursor ACP/Hooks]        |
|  [Codex app-server/Hooks] [T3 statev2.sqlite] [Generic ACP] [Git Worktrees / FS / Test Runners]   |
+-------------------+-----------------------------------+-------------------------------------------+
                    | (Read-only SQLite + Hooks +       | (FS Watcher + Git Hooks +
                    |  ACP / App-Server / SDK Streams)  |  Test Runner Receipts)
                    v                                   v
+---------------------------------------------------------------------------------------------------+
|                         SINGLE-WRITER CONTROL PLANE (Daemon in FF2/FF3; Outbox in FF1)            |
|  CommandHandler (idempotent command_receipt)                                                      |
|     └── 1 SQLite WAL Transaction ──> Projections (L1..L4 tables) + effect_outbox (leased)        |
|  EffectWorker (async, outside DB locks):                                                          |
|     • L1: web-tree-sitter / @ast-grep/napi / tsgo / PageRank / git_cochange / test_impact_edge    |
|     • L2: YAML frontmatter parser / REQ<->code<->test drift audit                                 |
|     • L3: resolve-references pin check / skill & RF-* indexer / failure->fix pattern synthesis    |
|     • L4: session_part join / src/changes SHA-256 chain / FTS5 + Ollama/MLX vector embeddings     |
+-------------------+-----------------------------------+-------------------------------------------+
                    | (Strict { readonly: true } SQLite | (Keyed prefix-safe context /
                    |  + Local RPC / HTTP / Unix Socket)|  MCP / CLI / GUI / TUI)
                    v                                   v
+---------------------------------------------------------------------------------------------------+
|                                  AGENT & USER SURFACES (L1-L4)                                    |
|  • Native Tools Augmented: intel.{impact,similar,drift,overview} -> [path:L1-L2] for rg/read/test |
|  • Cache-Safe Injection:   ctx.session.instructions.entry (<=600 tok) | Codex thread/inject_items |
|  • Unified Recall:         RRF(FTS5 + Dense + GraphRecency, k=60) over hm:// URIs & blobs/        |
|  • UI Surfaces:            OpenCode TUI (tui.tsx @0.9.x) / GUI Panel+Server / Standalone App UI   |
+---------------------------------------------------------------------------------------------------+
```

### 5.2 Unified Outbox & Operational Guarantees

```sql
CREATE TABLE IF NOT EXISTS command_receipt (
  command_id TEXT PRIMARY KEY,
  command_kind TEXT NOT NULL,
  idempotency_key TEXT UNIQUE,
  status TEXT NOT NULL, -- 'accepted'|'applied'|'rejected'
  applied_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS effect_outbox (
  effect_id TEXT PRIMARY KEY,
  effect_type TEXT NOT NULL, -- 'l1.reindex_files'|'l1.git_cochange'|'l2.drift_audit'|'l3.ref_check'|'l4.embed_items'|'l4.checkpoint'
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', -- 'pending'|'leased'|'completed'|'dead_letter'
  attempt_count INTEGER NOT NULL DEFAULT 0,
  lease_owner TEXT,
  lease_expires_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_outbox_ready ON effect_outbox(status, lease_expires_at, created_at);
```

**Non-Negotiable Operational Guarantees:**

| Guarantee | Mechanism & Contract |
|---|---|
| **Single-Writer SQLite WAL + Read-Only Queries** | Only the daemon's `CommandHandler` / `EffectWorker` (or background `idle` batch in `FF1`) opens `index.sqlite` read-write with `PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;`. Every agent viewport, `src/cli.ts` read subcommand, and TUI/GUI query opens `{ readonly: true }` (`RF-SUB-04` §1.3). |
| **Strict Read-Only Host Stores** | `opencode.db` and `statev2.sqlite` are **always** opened `{ readonly: true }` with WAL/SHM sidecars preserved (`SPEC.md` §1.4). Schema checks verify `session_part` and `kv` up front and fail loudly on missing required columns (`src/archive/source.ts:25-56`). |
| **Incremental Watermarks & Bounded Rebuilds** | Replace `DELETE FROM session_semantic_digest / intent_pivot / substrate_fts` (`src/viewports/semantic-digest.ts:997-999`) with per-key `DELETE WHERE session_id = ?` / `WHERE path = ?` gated by `(session_id, last_max_seq, last_time_updated)` and `(path, blob_sha)`. |
| **Crash Recovery & Leased Outbox** | If the daemon/worker crashes mid-AST or mid-embedding, `lease_expires_at` expires (e.g., 30 s) and the next worker reclaims `leased` rows idempotently (`attempt_count < max_attempts`, else `dead_letter` surfaced in `status` without crashing queries). |
| **`< 2 ms` Hook & Cache-Prefix Guarantee** | `ctx.session.hook("context")` performs strictly in-memory lookups (`Map` of pre-materialized `WorkingMemoryManifest` / `trace` signal) scoped **away** from Steward-managed foreign providers, never spawns `git`, never opens SQLite, and never unshifts dynamic strings before stable system prefix blocks. |
| **Honest Degradation Under Missing Capabilities** | Missing embedder -> 2-way `(FTS5 + Graph)` RRF; missing `sqlite-vec` -> `Float32Array` cosine or FTS5-only; missing `web-tree-sitter`/`tsgo` -> Tier-0 `Bun.Transpiler` TS/TSX; missing live SSE events -> watermark catch-up from `opencode.db` / hooks. Every degraded capability is reported explicitly in `status` metadata, never silently faked. |

---

## 6. Source Ledger (Direct Primary Verification)

- `hivemind-substrate`: `src/plugin.ts:393-448,897-1047,1299-1435,1550-1600`, `src/changes/model.ts:1-300`, `src/changes/trace.ts:1-215`, `src/changes/host-ledger.ts:1-100`, `src/archive/source.ts:13-80`, `src/archive/index-db.ts:154-600`, `src/archive/valve.ts:21,881-909,1464,1482,1520-1615`, `src/honeycomb/{ast-skeleton,cochange,pagerank}.ts`, `src/viewports/{brief,semantic-digest,continuity}.ts`, `docs/agents/artifacts.md:1-33`, `.planning/{STATE,ROADMAP}.md`.
- `hivemind-steward-oc-devin-dev`: `.planning/SPEC.md:1-360`, `.planning/phases/acp-v2-canonical-core/tickets/ACP-V2-06.md:1-80`, `STRUCTURE.md:1-100`, `GLOSSARY-MAP.md:1-35`, `STATE.md:1-24`, `src/protocol/canonical.ts:1-90`, `src/delegation/native-registration.ts:365-450`.
- Workflow skill & Wave-1 research: `/Users/MAC/Documents/coding-projects/.agents/skills/setup-project-workflow/SKILL.md:1-124`, `RF-SUB-04-salvage-retire-steward-and-host-stores.md`, `RF-SUB-05-external-ecosystem-sdk-acp-t3-benchmarks.md` (including fetched `2026-12-04` docs for OpenCode GUI/TUI/Server/SDK/Client, T3 Code `providers-acp`, ACP v1/v2 migration, Claude Code, Cursor, Codex, BenchLM, Artificial Analysis, and local `opencode@v2@4617210822`, `t3code@7b7ca65f9a`, `opentui@81983f305f`, `opencode.db`, and `statev2.sqlite` observations).
