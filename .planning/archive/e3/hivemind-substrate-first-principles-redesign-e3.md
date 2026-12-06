# `hivemind-substrate` — First-Principles Product & Architecture Redesign

> **Executive Verdict:** The current `hivemind-substrate` (`109` active files / `42,492` LOC across `src/` + `packages/`, `44` logical SQLite tables) is anchored upside-down on **session transcripts** instead of **Repository + Git reality**. Live production forensics prove its runtime actively degrades frontier coding models (`96.67%` KV prefix cache invalidated by `WorkingSetValve`, `100%` of actual `substrate.*` tool calls spent recovering files it pruned off disk, `0` calls to `intel`/`trace`/`recall`/`valve`/`gov`, `0` rows across all `E2` runtime tables, a 3-week silent sync freeze on a `281.8 MB` E1 archive, and a Desktop GUI that fabricates agent/timeline state while forcing the user to manually export a `139,194`-line JSON transcript to hand off across harnesses).
>
> **Redesign Thesis:** Invert the entire control plane around **Repo + Ordered Git Commit Batches as Layer 0 ground truth**, add **polyglot zero-YAML Project Intelligence (Layer 1)**, normalize **cross-harness Execution Trees & Compaction Epochs as decaying lenses over Git (Layer 2)**, and hardwire **tamper-evident Verification Receipts & bounded Learned Patterns (Layer 3)** inside a single out-of-repo multi-project local daemon (`~/.hivemind/`) serving **4 universal loopback HTTP/stdio MCP + CLI tools** and a truthful **OpenCode Desktop Multi-Project Control Center**.

---

## 1. Brutal Self-Critique: Forensic Audit of What Actually Broke

Every defect below is verified directly against the live codebase, live SQLite databases (`~/.local/share/opencode/opencode.db`, both `.session-archive/index.sqlite` DBs, `~/.gemini/antigravity*/conversation_summaries.db`), exported session transcripts, and all 4 Desktop GUI screenshots.

### 1.1 Runtime & Data Forensics

| Defect Area | Observed Live Evidence | Root Cause in Code | Real Impact on User & Agents |
|---|---|---|---|
| **1. Inverted Anchor (Session > Git)** | User had to manually export [`session-8a8d214a...json`](file:///Users/MAC/Documents/coding-projects/hivemind-steward-oc-devin-dev/session-8a8d214a-2026-43ab-88b5-099e5361841d.json) (`139,194` lines) and prompt `GPT-6.2 Sol` to reconcile it against newer Git commits (Screenshot `22.47.35`). | Session IDs drive archive indexing, onboarding, and cockpit snapshots; Git is bolted on as an afterthought. | Old sessions carry stale assumptions, hallucinate over superseded commits, and cannot hand off cleanly across harnesses. |
| **2. `WorkingSetValve` Destroys KV Cache & Wastes Turns** | In `opencode.db` (`56,825` tool calls): **`71/71` (`100%`)** of `substrate.*` calls were `substrate.resolve`; **`0` calls** to `intel`, `trace`, `recall`, `valve`, or `gov`. In `ses_db9feee93ffe166fmMtXMLtimn` ([`example-run-coding-intelligence-toolings.md`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/.planning/human-used-prompting/self-validation-criticism/example-run-coding-intelligence-toolings.md)), `8/10` execute calls paged local markdown files (`ACP-V2-08.md`, `STATE.md`, `GLOSSARY.md`) via SHA tombstones. Exported session proves **`289,481,408` cached vs `9,983,533` uncached input tokens (`96.67%` cache hit rate)**. | [`context-hook.ts`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/src/viewports/context-hook.ts#L483-L571) mutates `event.messages[i]` in-place every 4 steps and rewrites trailing `system` manifests, replacing on-disk file reads with opaque SHA blobs while hardcoding a `200,000` token cap (ignoring `gpt-6.2-sol`'s `300,000` limit). | Destroys ~97% prompt prefix caching, forces extra tool roundtrips to re-read disk files, and traps tools inside OpenCode-only `codemode`. |
| **3. Dead `E2` Runtime & `281.8 MB` E1 Bloat** | `hivemind-steward-oc-devin-dev/.session-archive/index.sqlite` is **`281.8 MB`** (`281,755,648` B) of mirrored E1 raw parts, frozen at **`sync_watermark = 2026-11-14T12:31:47Z`** (missing `~774` of `3,123` steward sessions), with **`0` rows** across all E2 tables (`trajectory_*`, `governance_*`, `kb_error_pattern`, `verification_receipt`, `provenance_edge`, `code_call_edge`, `test_impact_edge`) and **`21` stuck `pending` `effect_outbox` rows** (`attempt_count = 0`) including leaked `/private/var/folders/...` temp paths. `hivemind-substrate/.session-archive/index.sqlite` lacks the 15 E2 tables entirely. | [`background-worker.ts`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/src/opencode/background-worker.ts#L203-L323) only runs legacy E1 writers (`persist`, `indexCodebase`, `mineGitCochange`) and swallows stream/sync errors with bare `catch {}` (`:244, :264, :268, :318, :403`). Zero runtime callers ever enqueue `L2_DRIFT_AUDIT` or `L3_REF_CHECK` or write `trajectory_*` / `verification_receipt` / `kb_error_pattern`. | `44` logical tables (`49` physical w/ FTS5) exist on paper while production runs blind on a 3-week-stale, bloated raw-part mirror. |
| **4. Split-Brain Context & Wrong Prompt Heuristics** | Agents received wrong `Ticket=ACP-V2-01` and `0 active docs` while GUI claimed `14/14 docs`. `213` `read` calls received `JIT_SKELETON_MARKER` footers with **`0/213` follow-through**. | [`lifecycle-hooks.ts`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/src/opencode/lifecycle-hooks.ts#L248-L337) grabs the first regex ticket match in prompt text; [`onboarding.ts`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/src/governance/onboarding.ts#L139-L142) reads empty SQLite `governance_doc` while [`workspace-probe.ts`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/src/opencode/workspace-probe.ts#L160) reads disk. | Agents get poisoned metadata and useless prompt footers that add tokens without changing behavior. |
| **5. Fabricated Desktop GUI Gimmicks** | Screenshots [`21.07.57`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/.planning/human-used-prompting/self-validation-criticism/Screenshot%202026-12-05%20at%2021.07.57.png), [`22.47.35`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/.planning/human-used-prompting/self-validation-criticism/Screenshot%202026-12-05%20at%2022.47.35.png), [`22.48.04`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/.planning/human-used-prompting/self-validation-criticism/Screenshot%202026-12-05%20at%2022.48.04.png), [`22.48.27`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/.planning/human-used-prompting/self-validation-criticism/Screenshot%202026-12-05%20at%2022.48.27.png) show: `Lead & Harnesses: OpenCode` + `Lead · OpenCode [Working]` even while the active composer runs `Antigravity (native) / gemini-4-*` and is idle; `Tracked: 113` counting untracked `.claude/skills/...` noise; `Timeline (1)` repeating the dirty-count string twice; `MCP servers configured: 0`; a competing prompt box with TUI vim hints (`[0-4]`, `[j/k]`, `[a/A/d]`); and dead-end `"Open a session first"` toasts on Draft screens. | [`cockpit-rpc.ts`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/src/opencode/cockpit-rpc.ts#L137-L273) hardcodes `leadHarness: "OpenCode"`, synthesizes `lead-opencode` as `Working`, and substitutes `dirtyFilesCount` for `trackedFilesCount`; [`workspace-probe.ts`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/src/opencode/workspace-probe.ts#L136-L157) skips `~/.config/opencode/opencode.json`, misreads `mcp.servers`, and sets `archiveReady = existsSync(indexPath)`; [`cockpit-panel.tsx`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/src/gui/cockpit-panel.tsx#L348-L369) duplicates the composer; [`gui.tsx`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/src/gui.tsx#L71-L79) blocks Draft screens. | Zero human trust. The panel adds noise and misrepresents reality instead of acting as a multi-project, cross-harness control hub. |
| **6. Missed Cross-Harness Identity & LLM ID Drift** | Live `opencode.db` `kv` Steward bindings (`bindings/*`, `root-bindings/*`) contain `418` unique Antigravity `foreignSessionID`s (`29` join default `~/.gemini/antigravity/conversation_summaries.db`, remainder in `antigravity-acp` / Steward isolated `--app-data-dir` per [`child-disk.ts`](file:///Users/MAC/Documents/coding-projects/hivemind-steward-oc-devin-dev/src/harnesses/antigravity/child-disk.ts#L6)). Separately, [`antigravity-teamwork-run-example.md`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/.planning/human-used-prompting/self-validation-criticism/antigravity-teamwork-run-example.md#L30-L57) proves an LLM spliced two UUIDs (`af8ad52e-608d-4ad8-9b8f-105dbe25fcd9` vs real `af8ad52e-608d-4842-8be7-76fb7ac8e8ff`) into an orphan scratch folder. | No deterministic FK join between OpenCode Steward `kv` and external Antigravity/Devin/ACP trees; LLMs allowed to mint paths/IDs freehand. | Naive cross-harness ingestion double-counts Steward-bridged runs as orphan sessions, and LLM-minted IDs fracture traversal graphs. |

---

## 2. Product-Manager First-Principles Framing (`/product-manager`)

### 2.1 Extreme 4/4 Corporate Stress-Test Baseline
Any design that only works on tidy greenfield TypeScript repos with `.planning/` YAML headers is a toy. The redesigned `hivemind-substrate` must work out-of-the-box on:
- **Codebase scale & polyglotism:** `100k–500k+` LOC production code + `2x–5x` test LOC across TypeScript, Python, Go, Rust, Java/Kotlin, SQL, Terraform, Dockerfiles, and CI YAML.
- **Chaotic documentation:** Zero YAML frontmatter; scattered `README.md`, half-updated wiki dumps, conflicting ADRs, Jira/Linear/GitHub issue references, and stale `AGENTS.md` / `CLAUDE.md` files.
- **Messy Git & CI/CD:** 4–5 engineers shipping simultaneously via feature branches, parallel git worktrees, rebases, amends, squash merges, and GitHub Actions.
- **Heterogeneous AI harnesses:** Simultaneous usage across **OpenCode (+ Steward ACP)**, **Antigravity (`/teamwork`, `/boost`, `/swarm`)**, **Claude Code**, **Codex**, **Cursor**, **Devin**, **T3 Code**, and **GitHub Copilot** — across **multiple open repositories** on the same machine.

### 2.2 How Modern AI SWEs & Agent Hierarchies Actually Work
Modern SWEs ("vibe-coders" and tech leads alike) do **not** babysit low-level symbol tables or manually curate session memory. They fire **high-level natural-language prompts** across whichever harness fits the moment — starting fresh sessions or resuming old ones across multiple repos — expecting **long-horizon AFK orchestration** where:
1. A **Front-Facing Orchestrator** decomposes the ask against live repo state, sets gates/milestones, and delegates downward.
2. **Coordinators / Swarms / Role-Specific Subagents** (`researcher`, `planner`, `implementer`, `reviewer`, `verifier`) execute multi-turn tool chains in bounded slices, producing real file diffs, tests, and commits.
3. Even SOTA models with full shell access fail solo on 500k LOC long-horizon work because **context windows saturate and compact**, losing **which prior runs produced which commits, which tests were invalidated by subsequent commits or sibling harnesses, and which pitfalls were already learned**.

**Therefore, the single job of `hivemind-substrate` is NOT to mirror transcripts or replace `rg`/`read`/`git`.** Its job is to provide a **Git-anchored, cross-harness Project Trajectory Graph** that answers four questions in `< 20 ms` and `< 600` tokens:
1. *What is the true state of this repo right now* (ordered commit batches by sector/module, dirty working trees, teammate/CI merges, active sibling harnesses)?
2. *Which prior sessions, compaction epochs, docs, and verification receipts are still **VALID** vs **DRIFTED** vs **SUPERSEDED** against live `HEAD`?*
3. *Where are the exact files, tests, co-changed modules, and learned failure patterns for the slice I am about to touch?*
4. *For the human lead in the GUI: across all my projects and harnesses, what is actually moving right now, what needs setup or approval, and should my next prompt stay here or split into a fresh Git-seeded session?*

### 2.3 Personas, Actors, Owners & Progressive Disclosure Contract

| Persona / Actor | Core Question | Owns | Receives (Strictly Progressive) | Explicitly Forbidden |
|---|---|---|---|---|
| **Human Vibe-Coder / Lead** (OpenCode Desktop MVP) | Across my projects & harnesses, what changed in Git, which sessions are running/stale, what prerequisites are missing, and where do I prompt next? | Product intent, harness/model pick (via Steward), approvals, setup, UAT. | Multi-Project **Control Center**, deduplicated **Cross-Harness Run Tree** sorted by latest real activity, **Git Batch & Receipt status**, **1-Click Setup Wizard**, **DB/Graph Explorer**, actionable **Composer Split/Attach hints**. | Fake `Lead · Working`, TUI vim bindings, `PageRank`/`GOD FILE`/`AST estimate`, untracked noise counted as tracked files, raw SHA blob dumps. |
| **Front-Facing Orchestrator** (OpenCode main, Antigravity root/`teamwork_orchestrator`, Claude lead) | What is live Repo/Git state vs prior work, which runs/compactions are still valid, what sibling harnesses are editing, and how do I slice & delegate? | Decomposition, milestones/gates, thin delegation briefs, closeout. | **Hop-0 (`<= 300` tok, cache-safe):** Repo/branch/`HEAD`, active `WorkUnit`s, sibling-harness collision alert, last 2 commit batches, active pitfalls, tool pointer. **Hop-1 (`<= 800` tok on demand):** Graph traversal (`orient`, `traverse`, `impact`) with `StalenessVerdict`s. | In-place message pruning (`WorkingSetValve`), raw parent transcripts, fake regex-matched tickets, OpenCode-only `codemode` traps. |
| **Role Subagent / Executor** (`implementer`, `reviewer`, `researcher`, `verifier`) | What exact module boundaries, test commands, historical co-change couplings, and learned pitfalls govern my bounded slice? | Scoped code/test edits, reviews, targeted research, verification receipts. | Bounded `WorkUnit` pointer + `git_head_sha`, `hivemind_impact(paths)` co-change + module pitfalls, and native `read(offset,limit)` / `rg` / `glob` / `git`. | Full-repo PageRank dumps, parent chatter, `substrate.resolve` SHA paging for files on disk. |
| **External Teammates & CI/CD** (Zero Hivemind installed) | *(Zero friction / zero repo footprint.)* | Remote branches, PRs, rebases/squashes, CI pipelines. | Clean `git status` (zero `.hivemind/` pollution by default; zero clobbered Husky/lefthook hooks). Their commits & PRs ingest automatically into Layer 0. | Untracked archive directories or broken git hooks. |

### 2.4 Inverted 4-Layer Architecture (Repo-First, Never Session-First)

```mermaid
flowchart TD
    L0["Layer 0: Immutable Reality Anchor - Projects, Worktrees, Ordered Git Commit DAG, Typed CommitBatches, SHA-256 WorkingTreeDelta"]
    L1["Layer 1: Project-Wide Intelligence - Polyglot ModuleGraph, Zero-YAML RepoDocs, Git Temporal Co-Change Coupling"]
    L2["Layer 2: Cross-Harness Trajectory Lenses - WorkUnits, Unified ExecutionRun Trees, CompactionEpochs, StalenessVerdict vs HEAD"]
    L3["Layer 3: Grounded Receipts & Self-Learning - VerificationReceipts, Auto-Synthesized LearnedPatterns, Categorized Retrospectives"]

    L0 --> L1
    L0 --> L2
    L1 --> L2
    L2 --> L3
    L0 -->|"Invalidates stale epochs & receipts on every commit/edit"| L3
```

### 2.5 Explicit Non-Goals & Anti-Gimmicks
- **No in-place conversation pruning / shadow blob paging:** Never mutate `event.messages` or `event.system[0]` mid-session; preserve `~97%` KV prefix caching.
- **No language-specific AST / PageRank / `[GOD FILE]` theatre:** Native `rg`, `glob`, `read(offset, limit)`, and `git` beat custom AST wrappers on polyglot 500k LOC repos.
- **No full transcript mirroring:** Never duplicate 200+ MB of raw OpenCode parts or Antigravity protobuf steps into Substrate's DB; store thin normalized summaries + `native_uri` pointers.
- **No mandatory YAML frontmatter or rigid repo doc layouts:** Governance metadata enriches Layer 1 if present, never gates readiness if absent.
- **No silent git-hook takeover or repo-root clutter:** Default storage lives strictly out-of-repo under `~/.hivemind/`; Git observation uses passive filesystem watching by default.

---

## 3. Empirical Cross-Harness Normalization Matrix & Steward Seam

### 3.1 Observed Reality Across OpenCode, Antigravity (`/teamwork` vs `/boost`) & Steward

Direct inspection of `opencode.db`, exported JSON/MD transcripts in `hivemind-steward-oc-devin-dev/`, Antigravity `/teamwork` (`9263dbd4-e11c-4ad8-9b8f-105dbe25fcd9`, 4 levels, 25 nodes) vs `/boost` (`cfcca710-8315-448c-8ed0-90bbbed4fb54`, 3 levels, 9 nodes), and `hivemind-steward-oc-devin-dev` establishes the exact universal mapping:

| Canonical Concept | OpenCode (`opencode.db`) | OpenCode Manual Exports (`.json`/`.md`) | Antigravity `/teamwork` (`9263dbd4`) | Antigravity `/boost` (`cfcca710`) | Normalized Substrate Entity |
|---|---|---|---|---|---|
| **Project / Workspace** | `session_v2.directory` -> canonical git root | `info.location.directory` | `conversation_summaries.workspace_uris` | `workspace_uris` | `Project(project_id, canonical_root, git_remote_fp)` |
| **Session Tree & Hierarchy** | `session_v2.{id, parent_id, fork_session_id}` + `kv` `bindings/*` | Flat `info.id` snapshot | `L0` Front (`9263dbd4`) -> `L1` Sentinel (`af8ad52e`) -> `L2` Orchestrator (`7fe13ff9`) -> `L3` 21 workers (`conversation_parents`) | `L0` Front (`cfcca710`) -> `L1` `DeepInvestigator` (`c2cb9aeb`) -> `L2` 7 workers (`3x WorkerL0` + `4x ImprovementWorker`) | `ExecutionRun(run_id, root_run_id, parent_run_id, depth, harness, mode, role, model_ref)` |
| **Cross-Harness Deduplication Join** | `kv` UTF-16BE `bindings/*` & `root-bindings/*` -> `foreignSessionID` | None | `conversation_summaries.conversation_id` across `antigravity`, `antigravity-cli`, `antigravity-acp`, and Steward `--app-data-dir` ([`child-disk.ts:6`](file:///Users/MAC/Documents/coding-projects/hivemind-steward-oc-devin-dev/src/harnesses/antigravity/child-disk.ts#L6)) | Same `conversation_id` join | `ForeignRunLink(host_run_id, foreign_run_id, harness, link_kind)` — **unifies Steward-bridged runs into 1 tree with zero double-counting** |
| **Context Flowing DOWN** | Subagent prompt + `instruction_entry` | Frozen `messages[]` | `scratch/teamwork/<L1>/.agents/teamwork/{ORIGINAL_REQUEST, SPEC, PEERS}.md` + commit SHAs | Scoped worker task prompt + verified evidence pointers | `WorkUnit` pointer + `git_head_sha` + bounded brief |
| **Context Flowing UP** | Subagent return summary + file diffs | Frozen snapshot (`stale_snapshot`) | Bounded `messages/<id>/*.md`, `GATE_RESULT.md` (`2748 pass`), `BRIEFING.md` + SHAs | `send_message` -> `brain/<L0>/*.md` | `ActionBatch` + `CommitBatch` + `VerificationReceipt` |
| **Compaction Continuity** | `session_message(type='compaction')` (`430` rows: `summary`, `keepID`, `fold`) | Compaction blocks (`18` in exported JSON) | `conversations/<uuid>.db` `steps(step_type=23)` CHECKPOINT (`idx=247`, `56.6 KB`) + `transcript.jsonl` `CHECKPOINT` | `steps(step_type=23)` CHECKPOINT + `transcript.jsonl` | `CompactionEpoch(epoch_id, run_id, seq, git_head_sha, worktree_tree_sha, summary_md, touched_paths_json)` |
| **Runtime Source Type** | `session_v2.time_busy > time_idle`, `idle_outcome` | Manual static export (opt-in `hivemind import`) | `conversation_summaries.source` (`"CORTEX_TRAJECTORY_SOURCE_CLI"` = CLI vs `""` = App), `status`, `not_fully_idle` | Same | `RunStatus` (`running`, `waiting_human`, `compacting`, `idle`, `completed`, `failed`, `cancelled`, `stale_snapshot`) |

### 3.2 Verified `hivemind-steward` (`ACP-V2-12`) & Antigravity CLI Ground Truth

1. **Antigravity CLI (`agy 1.5.24`):** Exposes **no** `--hub` query API; `agy conversations` only supports `list | clean | compact` (ASCII table, no JSON/parent tree). Its official stable integration seams are:
   - `agy acp` (`_meta.antigravity.systemPrompt.append` + `acceptsUnadvertisedHttpMcp: true`)
   - MCP servers supporting `_meta: { "antigravity/alwaysLoad": true }`
   - Lifecycle hooks in `~/.gemini/config/hooks.json` (`SessionStart`, firing as `step_type = 101`)
   - Fail-soft read-only local observation (`mode=ro&immutable=1`) over `conversation_summaries.db` (`conversation_parents`, `source`, `workspace_uris`) and on-demand `CHECKPOINT` (`step_type = 23`) / `transcript.jsonl` tailing.
2. **Exact Steward <-> Substrate Seam (Fixing the "OpenCode-Native Only" Trap):**
   Inspection of `hivemind-steward-oc-devin-dev/src/harnesses/*/session.ts` and `mcp-bridge-session.ts` reveals an important asymmetry:

| Harness (via Steward) | ACP Loopback HTTP MCP | ACP `stdio` MCP | `systemPrompt.append` | Reliable Substrate Orientation Delivery |
|---|---|---|---|---|
| **Antigravity (`1.5+`)** | **Yes** (`acceptsUnadvertisedHttpMcp: true`) | Yes | **Yes** (only harness wired today) | `systemPrompt.append` + loopback HTTP MCP (`alwaysLoad: true`) |
| **Claude Agent ACP** | Only if `mcpCapabilities.http === true` | Yes (`hivemind mcp-stdio`) | No | MCP `InitializeResult.instructions` + Claude hooks / `CLAUDE.md` |
| **Devin CLI ACP** | Only if `mcpCapabilities.http === true` | Yes (`hivemind mcp-stdio`) | No | MCP `InitializeResult.instructions` + `AGENTS.md` / Turn-1 preface |
| **Cursor Agent ACP** | Only if `mcpCapabilities.http === true` | Yes (`hivemind mcp-stdio`) | No | MCP `InitializeResult.instructions` + `.cursor/rules/` / hooks |
| **GitHub Copilot ACP** | Only if `mcpCapabilities.http === true` | **No** (Copilot CLI rejects `stdio`) | No | HTTP MCP (when advertised) + `.github/copilot-instructions.md` |

   - **Clean Zero-Cycle Wiring:** A ~15-LOC extension in Steward's `openRuntimeSessionMcpBridge` (`mcp-bridge-session.ts`) reads `~/.hivemind/daemon.json` if present and attaches Substrate's loopback HTTP MCP (`http://127.0.0.1:<port>/mcp`, bearer auth) or `hivemind mcp-stdio` fallback — making the exact same 4 Substrate tools available across **both** OpenCode native models AND Steward-bridged harnesses.

---

## 4. Code-Intelligence & Tooling ROI Audit

Directly answering every question raised in [`example-run-coding-intelligence-toolings.md`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/.planning/human-used-prompting/self-validation-criticism/example-run-coding-intelligence-toolings.md#L55-L60):

| Tool / Feature | Measured Production Value | Native Tool Comparison (`rg`, `glob`, `read`, `git`) | Verdict |
|---|---|---|---|
| `WorkingSetValve` + `substrate.resolve` | **`71/71` (`100%`)** of calls purely undid self-inflicted context pruning of local markdown files while destroying **`96.67%`** KV prefix caching. | Native `read(offset, limit)` is direct, 1-hop, cache-preserving, and never creates opaque SHA tombstones. | **KILL.** Negative ROI; actively harms reasoning, speed, and token cost. |
| `JIT_SKELETON_MARKER` read footer | **`0/213` (`0%`)** follow-through across all reads. | Pure token tax appended to every file read. | **KILL.** |
| TS-only AST `skeleton` / `repomap` / `PageRank` (`ts-bun-analyzer.ts`, `pagerank.ts`) | **`0`** calls in production; breaks completely on Go/Python/Rust/Java/SQL/Terraform 500k LOC repos. Prior audit (`REPORT-native-vs-substrate.md`) confirmed native `rg`/`ast-grep` matches or beats it. | Native `rg` + `glob` + `read(offset, limit)` + `git` win unconditionally on polyglot codebases. | **KILL.** |
| OpenCode-only `codemode` tool router (`tool-router.ts`) | Forces 2-step `search` -> `execute` ceremony, leaks unreachable schemas into foreign harnesses, invisible to Antigravity/Claude/Cursor/Steward sessions. | Loopback HTTP + `stdio` MCP + CLI works identically across every harness. | **REPLACE** with 4 universal MCP/CLI tools. |
| **`hivemind_orient`** *(New, `<= 600` tok)* | Answers what native shell takes 8–12 messy commands to piece together: active `WorkUnit`s, ordered typed `CommitBatch`es, sibling-harness collisions, and **VALID vs DRIFTED vs SUPERSEDED** verdicts on prior runs/compactions vs live `HEAD`. | Native `git log` shows flat per-file diffs with zero cross-harness lineage, compaction linkage, or receipt freshness. | **BUILD** (always-loaded via `_meta: {"antigravity/alwaysLoad": true}`). |
| **`hivemind_traverse`** *(New, `<= 800` tok)* | Deterministic 1-hop graph jump + FTS5 recall across `WorkUnit <-> CommitBatch <-> ExecutionRun <-> CompactionEpoch <-> VerificationReceipt <-> LearnedPattern <-> RepoDoc` returning exact file paths, line ranges, SHAs, and bounded excerpts. | Native `rg` cannot jump across out-of-repo compaction epochs, multi-harness runs, or historical verification receipts. | **BUILD.** |
| **`hivemind_impact`** *(New, `<= 600` tok)* | Polyglot **git temporal co-change coupling** across sectors (e.g., `auth.go` historically co-changes with `gateway.yaml` + `e2e/auth.spec.ts`), invalidated test receipts, and module-scoped `LearnedPattern` pitfalls for target paths. | Native `rg` only finds literal string references; misses config/schema/infra/test co-change couplings and historical failure patterns. | **BUILD.** |
| **`hivemind_record`** *(New)* | Programmatic write gate for checkpoints, decisions, patterns, and receipts anchored to live `git_head_sha` + `worktree_tree_sha` — emitting live SSE events straight to the Desktop GUI so every checkpoint, receipt, and pattern visibly updates the Control Center in real time. | Fixes the zero-connection gap between agent tool calls and human visual feedback. | **BUILD.** |

---

## 5. Exhausting the Design Space (`/principle-exhaust-the-design-space`)

Comparing three structurally distinct architectures against the **4/4 Corporate Reality** baseline (`500k+` LOC, 4–5 devs, 8 harnesses, messy Git/CI, zero YAML):

| Evaluation Axis | Option A: Stateless Git-Native CLI & Markdown | Option B+: Local Multi-Project Graph Daemon + Loopback MCP/CLI + Optional Portable Team Layer **(Recommended)** | Option C: In-Repo Shared `git notes` / Orphan Ledger Branch |
|---|---|---|---|
| **Repo Hygiene (4–5 Dev Team)** | Clean repo, but slow re-scans on every prompt. | **Tier 1 (Default):** `~/.hivemind/control-plane.sqlite` (zero files inside repo; immune to `git clean`, branch switches, and worktrees). **Tier 2 (Opt-in `--portable`):** standard Git commit trailers (`Work-Unit:`, `Harness:`, `Verified-By:`) + append-only `.hivemind/{decisions,patterns}.jsonl` (`merge=union`) + `.hivemind/map.md`. | `git notes` causes painful merge conflicts across 5 devs and gets blocked by corporate GitHub branch/ref protection rules. |
| **500k LOC Query Speed** | `2–8 s` per call; no FTS5 or cross-repo index. | **`< 15 ms`** indexed SQLite graph + FTS5 + incremental passive Git/harness observers across 10+ simultaneous repos. | Blind to uncommitted working trees, local IDE/CLI sessions, and cross-repo workspaces. |
| **Rebase, Squash & CI Resilience** | Manual markdown sync only. | Tracks `patch_id` (`git patch-id --stable`) + `tree_sha` + `is_reachable`; ingests teammate PRs & CI receipts natively on fetch/merge. | Rebase/squash breaks note SHA attachments continuously. |
| **Multi-Project Live Desktop GUI** | Not viable (no live state or event stream). | Native: daemon serves OpenCode Desktop GUI plugin + standalone `http://127.0.0.1:<port>` Hub via SSE/HTTP. | Single-repo only; no real-time run tree or live streaming status. |
| **Failure Recovery** | Trivial. | **Disposable derived cache:** `hivemind rebuild` reconstructs the SQLite DB deterministically from `.git`, repo docs, Tier-2 JSONL, and read-only harness stores. | Manual git plumbing recovery. |

**Why Option B+ Wins:** It separates **disposable fast local intelligence** (`~/.hivemind/`, zero repo pollution, `< 15 ms` multi-project graph queries, real-time cross-harness GUI) from **optional, merge-safe team knowledge** (Git trailers + append-only `merge=union` JSONL), while never assuming teammates run Hivemind or follow YAML conventions.

---

## 6. Domain Model & Glossary Disposition (`/domain-modeling`)

### 6.1 Four Bounded Contexts & Ownership
1. **Repository & Change Truth:** `Project`, `Worktree`, `CommitBatch`, `GitFileEvent`, `WorkingTreeDelta`, `ModuleNode`, `RepoDoc`, `CoChangeEdge`. *Owner:* Deterministic Git + manifest/doc scanner (`src/git-intel/`).
2. **Work & Trajectory:** `WorkUnit`, `ExecutionRun`, `ForeignRunLink`, `CompactionEpoch`, `ActionBatch`. *Owner:* Multi-harness read-only observers + hook receivers (`src/observers/`).
3. **Verification & Self-Learning:** `VerificationReceipt`, `StalenessVerdict`, `LearnedPattern`, `RetrospectiveNote`. *Owner:* Pure domain evaluator + receipt capture gate (`src/core/`, `src/daemon/`).
4. **Surface & Dispatch:** Loopback HTTP/stdio MCP, CLI, Auto-Split evaluator, OpenCode server bridge & Desktop GUI Hub (`src/daemon/`, `src/cli/`, `src/surfaces/`).

### 6.2 Core Aggregate State Machines

```mermaid
stateDiagram-v2
    state "WorkUnit (wu_*)" as WU {
        [*] --> discovered
        discovered --> active
        active --> blocked
        blocked --> active
        active --> engineering_verified : "Requires valid pass VerificationReceipt"
        engineering_verified --> active : "New commit invalidates receipt"
        engineering_verified --> uat_pending
        uat_pending --> done : "Human acceptance only"
        active --> superseded
        uat_pending --> active : "UAT gap reported"
    }

    state "VerificationReceipt (rcpt_*)" as VR {
        [*] --> pass_valid : "exit_code == 0"
        [*] --> fail : "exit_code != 0"
        [*] --> timeout
        pass_valid --> stale_invalidated : "HEAD or covered dirty tree digest changed"
    }

    state "StalenessVerdict (Computed on Read)" as SV {
        [*] --> VALID : "0 overlapping commits or external edits"
        [*] --> BEHIND_CLEAN : "HEAD moved on disjoint paths only"
        [*] --> PARTIAL_DRIFT : "1..79% touched paths modified externally"
        [*] --> SUPERSEDED : "Branch merged/rebased or >=80% overwritten"
    }
```

### 6.3 Eight Non-Negotiable Invariants
1. **Git-First Truth:** Every `CommitBatch`, `CompactionEpoch`, and `VerificationReceipt` binds `(git_head_sha, worktree_tree_sha)`. Sessions never override Git.
2. **Zero Raw Transcript Mirroring:** Store thin summaries, action batches, and `native_uri` pointers — never duplicate 200 MB raw message/tool blobs.
3. **Zero Prompt Prefix Cache Mutation:** Never mutate `event.messages` or `event.system[0]` mid-session; push asynchronous orientation strictly through cache-safe boundary channels (`instructions.entry.put`, `SessionStart`, `ComposerNote`, MCP).
4. **Zero-YAML Corporate Survival:** All layers degrade cleanly on unstructured 500k LOC repos with zero YAML frontmatter or custom `.planning/` schemas.
5. **Single-Writer Control Plane + Strictly Read-Only Foreign Stores:** `~/.hivemind/control-plane.sqlite` uses single-writer WAL; all foreign DBs (`opencode.db`, `conversation_summaries.db`, `statev2.sqlite`) open strictly `{ readonly: true }` (or `mode=ro&immutable=1`), preserving AST-enforced bans on forbidden private stores (`.claude/projects/*.jsonl`, `state.vscdb`, `.codex/*.sqlite`, `.codex/sessions/*.jsonl`, `userdata/{secrets,clerk}`).
6. **Programmatic ID Minting Only:** Canonical IDs (`prj_*`, `wu_*`, `run_*`, `ep_*`, `rcpt_*`, `pat_*`) and paths are minted exclusively by deterministic daemon/CLI code — never synthesized by LLMs.
7. **Fresh-Trajectory Handoff:** Cross-harness continuation transfers a `< 1,200`-tok Git-verified packet (`HEAD`, verified/unverified files, open blockers, `epoch_id`), never transplanting foreign session IDs.
8. **Truthful UI Reporting:** Never fabricate agents, timeline items, tracked counts, or `"Ready"` badges when data is absent or stale.

### 6.4 `GLOSSARY.md` Disposition
- **Retire:** `WorkingSetValve`, `Assistant Step Watermark`, `Fact Breadcrumb`, `Working-Memory Manifest`, `File Read Slice`, `JIT Read Skeleton Footer`, `AST Code Skeleton`, `Code Fingerprint`, `The Honeycomb` (AST/PageRank sense), `The Spine` (raw blob mirror sense).
- **Demote to Optional Extension:** YAML `hm://` governance graph and 14-file hardcoded readiness checks.
- **Rename & Sharpen:** `Human Coordination Cockpit` -> `Multi-Project Control Center`; `Semantic Session Digest` -> `CompactionEpoch` + `WorkUnit Summary`.
- **Keep & Elevate:** `Trajectory Control Plane`, `VerificationReceipt`, `Closeout Receipt Gate`, `Temporal Co-Change Coupling`, `Handoff Packet`, `Workflow Nudge`, `Shared ACP Contract`, `ACP Agents Registry`.

---

## 7. The 4 Design Pillars & Graphical SQLite Blueprint

### 7.1 Graphical Entity-Relationship Overview (`~/.hivemind/control-plane.sqlite`)

```mermaid
erDiagram
    project ||--o{ worktree : "has"
    project ||--o{ module_node : "contains"
    project ||--o{ repo_doc : "contains"
    project ||--o{ work_unit : "tracks"
    project ||--o{ commit_batch : "records"
    project ||--o{ execution_run : "observes"
    project ||--o{ verification_receipt : "validates"
    project ||--o{ learned_pattern : "learns"
    work_unit ||--o{ commit_batch : "groups"
    work_unit ||--o{ execution_run : "executes"
    work_unit ||--o{ verification_receipt : "gates"
    execution_run ||--o{ execution_run : "parent_run_id"
    execution_run ||--o{ foreign_run_link : "bridges"
    execution_run ||--o{ compaction_epoch : "compacts_into"
    verification_receipt ||--o{ learned_pattern : "proves_fix"
```

*(Target footprint: `~2–15 MB` across 10 active repos vs `281.8 MB` for a single repo today.)*

### Pillar 1 — The Git Tracking + Commits That Tell (Layer 0)
- **Tables:**
  1. `project (project_id PK, canonical_root UNIQUE, name, git_remote_fp, default_branch, init_stage, last_head_sha, updated_at)`
  2. `worktree (worktree_id PK, project_id FK, path UNIQUE, branch, head_sha, upstream_ref, ahead_count, behind_count, material_dirty_count, noise_dirty_count, tree_digest, updated_at)`
  3. `commit_batch (batch_id PK, project_id FK, work_unit_id, commit_sha, parent_shas_json, tree_sha, patch_id, seq_order, sector [code|test|docs|config|infra|generated], module_id, author_name, author_email, pr_number, trailers_json, attributed_harness, attributed_run_id, file_count, additions, deletions, paths_json, summary, is_reachable, superseded_by_sha, committed_at)`
  4. `git_file_event (project_id, rel_path, commit_sha, op [A|M|D|R], old_path, sector, module_id, additions, deletions, committed_at, PK(project_id, rel_path, commit_sha))` — indexed on `(project_id, rel_path, committed_at DESC)` for `< 2 ms` provenance queries.
  5. `working_tree_delta (worktree_id, rel_path, base_head_sha, op, sector, module_id, materiality [material|context|noise|blocked], attribution_kind, attributing_run_id, content_sha256, updated_at, PK(worktree_id, rel_path))` — salvages SHA-256 hash-chain attribution (`src/changes/`) and isolates untracked noise (e.g., `.claude/skills/...`) from real tracked edits.
- **Why It Solves Raw Git Blindness:** Groups every commit into **ordered sector/module batches** linked to `WorkUnit`, `ExecutionRun`, PR `#`, and commit trailers; survives **rebases, amends, and squash merges** by matching `patch_id` (`git patch-id --stable`) + `tree_sha` and setting `is_reachable = 0, superseded_by_sha = <new_sha>` so provenance migrates intact; ingests teammate commits natively (`attributed_harness = 'external_git'`).
- **Zero-Mutation Observation:** By default, the daemon passively watches `.git/{HEAD, logs/HEAD, refs/**, worktrees/*/HEAD, index}` (`500 ms` debounce) and runs incremental `git rev-list <last>..HEAD` (`< 30 ms`). It **never** overwrites `core.hooksPath` or clobbers corporate Husky/lefthook hooks.

### Pillar 2 — Project-Wide Intelligence & Trajectory Control (Layers 1 & 2)
- **Tables:**
  6. `module_node (module_id PK, project_id FK, root_path, name, kind [workspace|app|service|package|domain|shared|infra], language_primary, manifest_path, entrypoints_json, test_commands_json, owner_hint, loc_approx, source [deterministic|agent_enriched], updated_commit_sha)` — discovered polyglot-first from `package.json`, `pnpm-workspace.yaml`, `pyproject.toml`, `go.mod`, `Cargo.toml`, `pom.xml`, `build.gradle*`, `Makefile`, `Dockerfile*`, `.github/workflows/*`, `CODEOWNERS`.
  7. `repo_doc (doc_id PK, project_id FK, rel_path, inferred_kind [constitution|architecture|adr|spec|plan|ticket|runbook|ci|readme|notes|unknown], title, headings_json, summary_1line, content_sha256, last_commit_sha, linked_modules_json, freshness_state [current|code_drifted|stale], updated_at)` — zero YAML required; reads frontmatter when present, falls back seamlessly to path/heading/commit heuristics.
  8. `cochange_edge (project_id, path_a, path_b, co_commits, prob_a_given_b, prob_b_given_a, updated_at, PK(project_id, path_a, path_b))` — polyglot historical co-change coupling across code, tests, config, and infra.
  9. `work_unit (work_unit_id PK, project_id FK, slug, title, kind [epic|milestone|pr|ticket|branch_goal|adhoc], external_ref, status, branch, base_commit_sha, latest_commit_sha, target_modules_json, updated_at)`
  10. `execution_run (run_id PK, project_id FK, work_unit_id, root_run_id, parent_run_id, depth, harness, driver, mode [interactive|teamwork|boost|swarm|subagent|headless], role, model_ref, worktree_id, title, status, native_uri, start_head_sha, last_head_sha, step_count, tok_in, tok_cache_read, tok_out, started_at, last_active_at)` + `foreign_run_link (host_run_id, foreign_run_id, harness, link_kind, observed_at, PK(host_run_id, foreign_run_id))` — unifies multi-level subagent trees AND deduplicates Steward `foreignSessionID == antigravity.conversation_id`.
  11. `compaction_epoch (epoch_id PK, run_id FK, project_id FK, seq, kind [auto|manual|checkpoint|handoff], git_head_sha, worktree_tree_sha, summary_md, touched_paths_json, decisions_json, open_blockers_json, raw_source_ref, created_at)` + thin `graph_edge (src_id, dst_id, edge_kind, weight, confidence, evidence_ref, updated_at)` + `hivemind_fts` (FTS5 over titles, summaries, paths, and error signatures).
- **3-Hop Progressive Disclosure (Every Harness):**
  - **Hop-0 (`<= 300` tok, auto-injected, cache-safe):** Repo/branch/`HEAD`, active `WorkUnit`s, sibling-harness overlap alert, top 2 commit batches, active module pitfalls, 1-line tool pointer.
  - **Hop-1 (`<= 800` tok, 1 MCP/CLI call):** `hivemind_orient` / `hivemind_traverse` / `hivemind_impact` returning deterministic `StalenessVerdict`s (`VALID` / `BEHIND_CLEAN` / `PARTIAL_DRIFT` / `SUPERSEDED`) and exact jump pointers.
  - **Hop-2 (Native Disk Tools):** Agent uses native `read(offset, limit)`, `rg`, `glob`, and `git show/diff`.

### Pillar 3 — Per-Project Init, Multi-Project Daemon & Progressive Directory Layout
- **Out-of-Repo Progressive Disclosure Layout (Supporting grep/glob/jump AND SQLite):**
  ```text
  ~/.hivemind/                                     # Zero repo pollution
  ├── daemon.json                                  # { pid, host, port, token_file, version, started_at } (0600)
  ├── token                                        # 32-byte hex bearer secret (0600)
  ├── control-plane.sqlite                         # Multi-project WAL DB
  └── projects/<project_slug>-<sha8>/
      ├── 00-INDEX.md                              # L0 (<=400 tok): modules, active WorkUnits, recent commit batches
      ├── work-units/wu_<slug>.md                  # L1 (<=500 tok): goal, commits, runs, receipts, blockers
      ├── epochs/ep_<run8>_<seq3>.md               # L2: CompactionEpochs anchored to git_head_sha
      └── patterns/pat_<category>_<slug>.md        # L2: greppable failure->fix rules
  <repo>/.hivemind/                                # OPTIONAL (--portable team layer, .gitattributes merge=union)
  ├── map.md                                       # L0 team module/boundary map (<=600 tok)
  └── {decisions,patterns}.jsonl                   # Append-only 1-line JSON records (secret-scrubbed)
  ```
- **Stage A — Deterministic Zero-LLM Init (`< 3s` on 500k LOC, idempotent, zero YAML):**
  ```sh
  hivemind init --repo /path/to/repo [--portable] [--json]
  ```
  Fingerprints repo & linked worktrees -> registers in `control-plane.sqlite` -> walks last `500` commits across refs into `commit_batch`, `git_file_event`, and `cochange_edge` -> discovers polyglot `module_node`s and zero-YAML `repo_doc`s -> backfills read-only `opencode.db`, `~/.gemini/antigravity*/conversation_summaries.db` (`antigravity`, `antigravity-cli`, `antigravity-acp`, Steward account dirs), and T3 `statev2.sqlite` with FK deduplication -> writes `00-INDEX.md` -> returns structured JSON:
  ```json
  {"ok":true,"project_id":"prj_foo_a1b2c3d4","stage":"A_deterministic","head_sha":"e00d512","worktrees":2,"commits_indexed":500,"modules":14,"cochange_edges":1420,"repo_docs":87,"runs_backfilled":34,"next_recommended":"stage_b_skill_optional"}
  ```
- **Stage B — Optional Model-Agnostic Multi-Agent Bootstrap (`hivemind-project-init` Skill):**
  For chaotic 4/4 corporate repos, any AI model on any harness executes deterministic CLI reads (`hivemind init --status --json`, `hivemind traverse --dump-skeleton --json`), optionally fans out 1–3 read-only scouts (W1: manifests + co-change -> domain boundaries & test commands; W2: chaotic docs -> active `WorkUnit`s, decisions & drifted docs; W3: recent `fix`/`revert` commits -> candidate `LearnedPattern`s), and pipes strict JSON into:
  ```sh
  hivemind ingest-map --repo /path/to/repo --stdin < stage-b-synthesis.json
  ```
  The daemon validates every referenced file path and commit SHA against live Git (rejecting hallucinations) before persisting. LLMs **never** execute raw SQL.
- **Single Multi-Project Background Daemon (`hivemind-daemon`):**
  Auto-started by OpenCode plugin / CLI / launchd; binds `127.0.0.1:<port>` with `0600` bearer token; watches **all** registered repos passively; serves both the 4-tool loopback HTTP MCP (plus `hivemind mcp-stdio` bridge) and the Desktop GUI / standalone Web Hub SSE stream.

### Pillar 4 — Hardwired Programmatic Auto-Updates Across All 8 Harnesses & CI (Layer 3)
- **Layer 3 Tables:**
  12. `verification_receipt (receipt_id PK, project_id FK, work_unit_id, run_id, module_id, command, exit_code, outcome [pass|fail|timeout|cancelled], git_head_sha, dirty_tree_digest, covered_paths_sha256_json, duration_ms, error_sig_normalized, output_excerpt, origin [cli|hook|ci], executed_at, is_stale)`
  13. `learned_pattern (pattern_id PK, project_id FK, module_id, category [pitfall|build|test|contract|tool_quirk], trigger_glob, normalized_sig, symptom, root_cause, failing_receipt_id, repair_diff_summary, repair_commit_sha, passing_receipt_id, fix_rule, occurrences, last_seen_at)`
  14. `retrospective_note (retro_id PK, project_id FK, scope [project|module|harness], target_ref, category, summary, evidence_ref, status [active|promoted|obsolete], updated_at)`
- **Anti-Noise Auto-Synthesis of Learned Patterns:**
  - Every recognized test/typecheck/build/lint run computes an **O(dirty_files) digest** (`HEAD` tree SHA + sorted SHA-256 of tracked/non-ignored dirty code/test/config files — never touching the user's Git index!) so subsequent edits flip `is_stale = 1` automatically.
  - A `learned_pattern` is auto-synthesized **only** when a failing receipt (`error_sig_normalized` on `module_id`) is followed on the **same branch / `WorkUnit`** by a passing receipt of the **same command** within a bounded repair diff (`<= 15` files, `<= 400` changed LOC). Future runs on **any harness** touching `module_id` automatically receive that pitfall inside Hop-0 / `hivemind_impact`.
- **Complete Programmatic Wiring Matrix (Zero Wishful Prompting):**

| Harness / Source | Thin Orientation Read Path (Cache-Safe) | Programmatic Write / Observation Seam |
|---|---|---|
| **Git Local & Remote** | N/A | **Default:** Passive daemon watch on `.git/{HEAD, logs/HEAD, refs/**, worktrees/*/HEAD, index}` (`500 ms` debounce, zero git-hook mutation). **Opt-in:** `--install-git-hooks` only when `core.hooksPath` is unset. |
| **Test Runners & CI** | N/A | `hivemind run -- <cmd>` wrapper, post-tool command hooks, and optional GitHub Actions receipt upload -> `verification_receipt`. |
| **OpenCode Native** | Loopback HTTP MCP (`hivemind_*`) + `ctx.session.instructions.entry.put` on task switch + Git Compaction Packet in `session.hook("compaction")` (yielding when `event.result !== undefined`). | Daemon read-only tail on `opencode.db` (`session_v2`, `compaction`, `kv`) + thin plugin idle/compaction ping. |
| **Steward ACP (5 Harnesses)** | Steward `openRuntimeSessionMcpBridge` forwards loopback HTTP MCP (`http://127.0.0.1:<port>/mcp`) or `hivemind mcp-stdio` + Antigravity `systemPrompt.append` + MCP `InitializeResult.instructions`. | Daemon joins Steward `kv` (`bindings/*`, `root-bindings/*` -> `foreignSessionID`) to foreign run trees + passive Git observer. |
| **Antigravity Standalone** | `~/.gemini/config/hooks.json` `SessionStart` (`hivemind orient --format hook`, `<= 300` tok) + MCP (`_meta: {"antigravity/alwaysLoad": true}`). | Daemon fail-soft read-only observer (`mode=ro&immutable=1`) on `conversation_summaries.db` (`antigravity`, `antigravity-cli`, `antigravity-acp`, Steward account dirs) + `step_type=23` CHECKPOINTs + `transcript.jsonl` + `scratch/teamwork/*/{PEERS, GATE_RESULT}.md`. |
| **Claude Code Standalone** | `.claude/settings.json` `SessionStart` + loopback MCP. | `PostToolUse` / `Stop` / `PreCompact` hooks POST to `127.0.0.1:<port>/hooks/claude` (never reads `.claude/projects/*.jsonl`). |
| **Cursor Standalone** | `.cursor/rules/hivemind.mdc` + loopback MCP. | Cursor hooks POST to `127.0.0.1:<port>/hooks/cursor` (never reads `state.vscdb`). |
| **Codex / Devin Standalone** | 3-line `AGENTS.md` pointer + MCP / `hivemind` CLI. | `hivemind hook codex` + passive Git observer (never reads `.codex/*.sqlite` or `.codex/sessions/*.jsonl`). |
| **T3 Code** | MCP / `AGENTS.md`. | Daemon `{ readonly: true }` AST-locked observer on `~/.t3/userdata/statev2.sqlite` (bans `userdata/{secrets,clerk}`). |

---

## 8. Target Deep-Module Codebase Architecture (`/codebase-design`)

Replaces **`109` active files (`42,492` LOC)** and **`44` logical SQLite tables** with **7 deep modules (`~3,500–4,800` LOC total, 300–700 LOC per module, strictly acyclic)**:

```mermaid
flowchart LR
    ACP["packages/acp-contract - Keep ~600 LOC, zero-dep"]
    CORE["src/core - ~650 LOC, pure 0 I/O - Domain, IDs, Staleness, Auto-Split"]
    STORE["src/store - ~600 LOC - control-plane.sqlite WAL + FTS5"]
    GIT["src/git-intel - ~650 LOC - CommitBatch, patch-id, CoChange, RepoDoc, Receipts"]
    OBS["src/observers - ~700 LOC - Read-only OC, AGY, T3, hooks, Steward FK join"]
    DAEMON["src/daemon - ~650 LOC - Multi-project loop, FS watchers, 4-tool MCP, SSE"]
    CLI["src/cli - ~500 LOC - init, orient, traverse, impact, record, ingest-map, mcp-stdio"]
    SURF["src/surfaces - ~700 LOC - Thin OpenCode server + SolidJS Desktop GUI"]

    STORE --> CORE
    GIT --> CORE
    OBS --> CORE
    OBS --> ACP
    DAEMON --> CORE
    DAEMON --> STORE
    DAEMON --> GIT
    DAEMON --> OBS
    CLI --> CORE
    CLI --> STORE
    CLI --> GIT
    CLI --> DAEMON
    SURF --> CORE
    SURF --> DAEMON
```

### Salvage / Rewrite / Retire Disposition
- **Salvage & Refine:** `packages/acp-contract/*`, `src/spine/source.ts` (UTF-16BE Steward KV decoder + schema drift guard), `src/changes/{git, hash-chain-solver, evidence-classifier}.ts`, `src/honeycomb/cochange.ts` (stripped of TS-only symbol edges), `src/governance/closeout-gate.ts` (SHA-256 verification), `src/kb/error-patterns.ts`, `src/registry/acp-registry.ts`, `src/daemon/adapters/t3code.ts` (`{ readonly: true }`), and `test/boundaries.test.ts` (forbidden-store AST guards).
- **Rewrite Cleanly:** `src/daemon/{server, mcp, daemon-ctl}.ts` (single-project -> multi-project daemon), `src/opencode/{background-worker, lifecycle-hooks, cockpit-rpc}.ts` (thin HTTP client to daemon), `src/gui.tsx` + `src/gui/*` (Desktop Hub).
- **Retire & Delete (`~28k+` LOC eliminated):** `src/viewports/{valve-state, context-hook, blob-resolver, digest-vibe, digest-incremental, provenance-view, brief}.ts`, `src/honeycomb/{pagerank, skeleton-renderer, ast-skeleton, ts-bun-analyzer, analyzer-contract, intel-queries, intel-drift}.ts`, `src/archive/{index, snapshots, spills}.ts`, `src/governance/{readiness, frontmatter-graph, onboarding}.ts`, `src/opencode/tool-router.ts`, `src/control/{intent-router, cockpit-state, workspace-insights}.ts`.

---

## 9. MVP OpenCode Desktop GUI Redesign & Auto-Split UX

Grounded strictly in verified **`@opencode/plugin@2.4.4/gui`** SDK contracts ([`registries.d.ts:838-875`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/node_modules/@opencode/plugin/dist/gui/registries.d.ts#L838-L875), `host-apis.d.ts:551-679`):

| SDK Surface | Home / Draft Screen (`sessions.current() === undefined`) | Active Session Screen |
|---|---|---|
| `TitlebarItem` + `Slot["window.bottom"]` + `ctx.dialogs.open` + `ctx.servers.get(id).data` | **Mounts & Active** — eliminates `"Open a session first"` dead ends. | **Mounts & Active** — global multi-project pulse. |
| `Panel(region: "side")` + `Slot["session.header" \| "session.location.menu" \| "session.panel.end"]` | Not mounted by host. | **Mounts & Active** — 3-tab Control Hub. |
| `ComposerPill` + `ctx.screen.current().composer.{model, setModel, setVariant, attach}` | Not mounted by host. | **Mounts & Active** — Steward-aware & actionable only. |

### 9.1 Layout & First-Tab Control Center Design

1. **Global Bar (`TitlebarItem` + optional collapsible `Slot["window.bottom"]`):**
   - Shows live multi-project status: `Hivemind · 3 repos · 2 running (AGY, OC)`.
   - Clicking opens the **Multi-Project Control Center Dialog (`ctx.dialogs.open`)** (or standalone `http://127.0.0.1:<port>` Hub) — works identically on Home, New Draft, and Active Session screens.
2. **Center Column (Active Session + Steward Harness/Model Selection):**
   - Remains the sole prompt composer (**delete** the competing right-panel input bar and TUI vim hints `[0-4]`, `[j/k]`, `[a/A/d]`).
   - **`ComposerPill` (Quiet when clean; actionable when relevant):** Reads real active model/harness from `screen.composer.model()` + Steward `kv` (never hardcoded `"OpenCode"`). Appears on actionable states (`Stale +14 commits`, `Conflict: Antigravity editing src/acp.ts`, `Context 76% · Split Recommended`, `1 Stale Receipt`), offering custom JSX menu actions:
     - `[Attach Hop-0 Git Context]` -> inserts a clean `ComposerNote` chip via `screen.composer.attach(...)`.
     - `[Split to Fresh Linked Session]` -> opens fresh tab seeded with `< 600`-tok Git Continuity Packet.
     - `[Switch Harness / Model]` -> uses `screen.composer.setModel`/`setVariant` (Steward-aware).
3. **Right Side Panel (`Panel(region: "side")`, `width = 480`, First Active Tab = `1:Hub`):**
   - **Sticky Header:** `[Project Switcher]` (defaults to `props.session.directory`, switches across all registered `~/.hivemind/` repos) · `branch@head_sha` · `[Daemon Live/Off]` · `[↻]`.
   - **Tab `1:Hub` (Default Control Center):**
     - **Prerequisite Alert Strip** (shown only if uninitialized / daemon off / MCP unwired) -> launches Setup Wizard.
     - **Cross-Harness Session & Child Tree** sorted by **`last_active_at DESC`** (real git/step activity): displays OpenCode native, Steward-bridged ACP (deduplicated via `foreignSessionID == conversation_id`!), standalone Antigravity (`/teamwork`, `/boost`), Claude, Codex, Cursor, and T3 Code. Expandable `root -> coordinator -> worker` tree showing real harness/model, real status, `VALID` / `PARTIAL_DRIFT` / `SUPERSEDED` badge, and 1-click actions (`ctx.tabs.open` for OpenCode; inspect / *"Continue in Fresh OpenCode Session"* for external harnesses).
     - **Trajectory & Git Commit-Batch Widget:** Latest typed `CommitBatch`es (local + teammates), material `WorkingTreeDelta` (with untracked noise collapsed separately), and truthful `VerificationReceipt` status (`PASS @ e00d512` vs `STALE` vs `NO RECEIPT`).
     - **Quick Shortcuts:** `[+ Fresh Session]` (`ctx.layout.draft`), `[Attach Orient Chip]` (`screen.composer.attach`), `[Run Impacted Tests]`, `[Stage Handoff Packet]`.
   - **Tab `2:Graph & DB`:** Read-only live SQLite table & graph inspector over all `~/.hivemind/control-plane.sqlite` tables (`project`, `work_unit`, `commit_batch`, `execution_run`, `compaction_epoch`, `verification_receipt`, `learned_pattern`, `repo_doc`) with row counts, FTS5 search, and node-edge jump view.
   - **Tab `3:Setup & Harnesses` (Interactive Prerequisite Wizard -> Live Streaming Session):**
     - Live readiness checklist: Daemon status · Stage A Init (`< 3s`) · Loopback MCP wired per harness (fixing `mcp.servers` parsing in `~/.config/opencode/opencode.json`) · Steward harness health · Optional Stage B Semantic Bootstrap.
     - Clicking `[Run Deterministic Init]` runs Stage A via daemon RPC and fills counts immediately.
     - Clicking `[Run Agent Semantic Bootstrap]` (with model/harness picker + optional focus input) calls `session.server.client.session.create({ directory })` -> `ctx.tabs.open({ server, id }, { focus: true })` -> `session.server.client.session.prompt(...)`, **transitioning directly into the live streaming OpenCode init session**!

### 9.2 User-Flow Matrix (Brand-New vs Random Old vs Valid Session)
- **Brand-New Session (Home / Draft):** `TitlebarItem` + `Slot["window.bottom"]` show live multi-project/cross-harness pulse and `[Open Hub / Init]`. If the project is uninitialized, 1 click runs Stage A (`< 3s`) or launches the streaming Stage B init session. Once the first prompt sends, the side `Hub` panel mounts with real Hop-0 Git state.
- **Opening a Random Past Session (e.g., 14 commits behind `HEAD`):** Daemon evaluates `StalenessVerdict` in `< 5 ms`. `ComposerPill` immediately surfaces: **`Stale Session (+14 commits · 6/8 touched files changed by Antigravity & main)`** with two clear choices:
  1. **`[Start Fresh Linked Session]`** — creates clean session pre-attached with a `< 600`-tok Git-verified delta brief (no stale transcript bloat).
  2. **`[Continue Here + Attach Drift Summary]`** — attaches exact drifted paths & SHAs via `screen.composer.attach` so the model does not hallucinate over old file contents.
- **Resuming a Fresh Recent Session (`0` drift):** `ComposerPill` stays silent; zero modal clutter.

### 9.3 Honest Automatic Session Split Decision Engine (`src/core/staleness.ts`, `< 5 ms`, `0` LLM)
Verified in `@opencode/plugin@2.4.4/dist/promise/session.d.ts`: OpenCode's `session.hook("prompt")` cannot silently teleport an already-submitted prompt to a different `sessionID`. Splitting therefore runs honestly in two deterministic tiers:

1. **4 Objective Signals (`stay | suggest_split | strong_split`):**
   - **Git / Sibling-Harness Drift:** `>= 5` newer commits OR `>= 30%` session-touched files modified externally (`STALE_RESUMPTION`).
   - **Context / Compaction Fatigue:** `>= 2` `CompactionEpoch`s OR live token fill `>= 75%` of the **active model's actual** context limit (never hardcoded `200k`) OR `>= 4` consecutive failing tool loops (`WINDOW_FATIGUE`).
   - **Scope Discontinuity:** Draft prompt (`screen.composer.text()`) targets modules/files with `< 15%` overlap with session + co-change neighborhood (`TOPIC_SWITCH`).
   - **Multi-Slice Overload:** Prompt spans `>= 3` disjoint services/modules (`MULTI_SLICE_SPLIT`).
2. **Execution Modes:**
   - **Interactive GUI (`suggest`, default):** Never hijacks the user mid-thought. On `strong_split`, `ComposerPill` pulses **`[Send in Fresh Linked Session]`** -> captures draft text, opens clean tab (`session.create` + `ctx.tabs.open`), attaches `< 600`-tok Git Continuity Packet (`ComposerNote`), and submits cleanly.
   - **Autonomous AFK Runs (`auto-fork`, opt-in):** On `WINDOW_FATIGUE` or milestone closeout, the orchestrator calls `hivemind_record(checkpoint)`, seals the `CompactionEpoch`, and spawns a fresh successor session linked via `supersedes_run_id` seeded strictly with the `< 1,200`-tok Git packet.

---

## 10. Wayfinder (`/wayfinder`): Decisions, Spikes & Cutover Roadmap

### 10.1 Five Owner Decisions Needed Before `ADR-007` / `ADR-008` & New `SPEC.md`

| ID | Decision Question | Recommended Default | Alternative |
|---|---|---|---|
| **D1** | **Portable Team Layer Default** | Zero-touch `~/.hivemind/` by default + opt-in `--portable` `.hivemind/{map.md, decisions.jsonl, patterns.jsonl}` (`merge=union`, secret-scrubbed) | Scaffold `.hivemind/` inside every repo on `init` |
| **D2** | **Legacy E1/E2 Code Disposition (`~28k` LOC)** | Hard-delete retired valve/AST/PageRank/codemode bloat on `main` (preserved in Git history) | Move retired modules into `legacy/` quarantine |
| **D3** | **Antigravity Local Store Policy** | Authorize fail-soft read-only (`mode=ro&immutable=1`) observation of `~/.gemini/antigravity*/conversation_summaries.db`, Steward `--app-data-dir`, and `step_type=23` CHECKPOINTs in `ADR-007` & `test/boundaries.test.ts` (matching T3 Code precedent; keeping forbidden private stores AST-banned) | Hooks-only Antigravity integration (no retroactive run tree or CHECKPOINT visibility) |
| **D4** | **Session Auto-Split Behavior** | Default `suggest` (1-click `ComposerPill` action) in interactive GUI + opt-in `auto-fork` for AFK goals | Automatic silent fork whenever split threshold triggers |
| **D5** | **Steward Cross-Plugin MCP Seam** | Authorize ~15-LOC loopback MCP passthrough in `hivemind-steward-oc-devin-dev/src/opencode/runtime/mcp-bridge-session.ts` after Plan 05 UAT | Rely only on per-harness manual MCP config files |

### 10.2 Four Pre-Spec Empirical Verification Spikes (`1–2h` Each)
- **S1 (Multi-Project Daemon + Loopback MCP):** Prove `< 20 ms` `hivemind_orient` across 2 live repos simultaneously from OpenCode native, Antigravity (`alwaysLoad: true`), and a Steward ACP session; probe live `mcpCapabilities.http` on `devin`, `claude-agent-acp`, `cursor-agent`, and `copilot` binaries to lock exact HTTP vs `hivemind mcp-stdio` routing.
- **S2 (OpenCode `v2.4.4` GUI Draft & Active Surface):** Prove `TitlebarItem` + `ctx.dialogs.open` + `server.data` on Home/Draft screens launching a live streaming Stage B init session, plus `screen.composer.attach(ComposerNote)` on Active Session screens.
- **S3 (Antigravity Concurrent Read Safety):** Stress-test `mode=ro&immutable=1` reads against `conversation_summaries.db` and `step_type=23` CHECKPOINTs during live `agy` writes (`0` `SQLITE_BUSY`, `< 10 ms`, fail-soft protobuf fallback).
- **S4 (500k LOC Corporate Scale Init & Receipt Digest):** Benchmark Stage A `hivemind init` and O(dirty) receipt hashing against the `opencode@v2` checkout (`< 5s` cold init, `< 50 ms` receipt capture, `< 15 MB` SQLite).

### 10.3 Phased Cutover Roadmap
1. **Wave 0 — Stop the Bleeding & Governance:** Ratify `D1`–`D5`; immediately disable `WorkingSetValve` auto-arming in the serving build; author `ADR-007` (Repo/Git-First Control Plane & Valve Retirement; supersedes `ADR-001/002/003`), `ADR-008` (Desktop Hub, Steward Co-Surface & Cross-Harness Deduplication; supersedes `ADR-006`/`UI-SPEC-01`), refreshed `GLOSSARY.md`, and new authoritative `SPEC.md` -> independent `spec-review`.
2. **Wave 1 — Layer 0+1 Multi-Project Core:** Ship `src/core/`, `src/store/` (`~/.hivemind/control-plane.sqlite`), `src/git-intel/` (passive `.git/` observer, typed `CommitBatch`, `patch_id` rebase tracking, polyglot `ModuleNode`, zero-YAML `RepoDoc`, `CoChangeEdge`), and `hivemind init` / `ingest-map` CLI.
3. **Wave 2 — Cross-Harness Observers, Layer 2/3 Auto-Capture & 4-Tool MCP:** Ship `src/observers/` (OpenCode + Steward FK join + fail-soft Antigravity + T3 + Claude/Cursor/Codex hooks), `src/daemon/` (multi-project daemon + loopback HTTP/stdio MCP), bounded `LearnedPattern` auto-synthesis, and `hivemind-project-init` skill.
4. **Wave 3 — Desktop GUI Control Center, Auto-Split & Legacy Removal:** Ship redesigned `src/surfaces/` (Global `TitlebarItem`/`window.bottom`, 3-tab `Hub` + `Graph & DB` + `Setup Wizard -> Live Session`, Steward-aware `ComposerPill`, Auto-Split engine), wire Steward ~15-LOC MCP passthrough (`D5`), delete retired E1/E2 bloat (`D2`), and close through `verify-work`.
