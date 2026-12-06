---
id: RF-SUB-09
kind: research
uri: hm://coding-projects/hivemind-substrate/research/RF-SUB-09
title: "Product-Manager & UX Pivot Audit, Dual-Persona Redesign, Vertical Feature Slices, DEC-01..DEC-06 Settlement Proposals, and Wave 2 Prototype Plan"
status: complete
date: 2026-12-04
owner: Research-Track-B
scope: research-only
uri: hm://coding-projects/hivemind-substrate/research/RF-SUB-09
depends_on:
  - RF-SUB-04
  - RF-SUB-05
  - RF-SUB-06
  - RF-SUB-07
  - REDIRECTION-DECISION-MAP
  - WF-SUB-12
---

# RF-SUB-09: Product-Manager & UX Pivot Audit, Dual-Persona Redesign, Vertical Feature Slices, `DEC-01..DEC-06` Settlement & Wave 2 Prototype Plan

Product-manager and systems-architect discovery synthesis pivoting `hivemind-substrate` from a raw technical TUI plugin (`tui.tsx` + `src/tui/*`) into a **dual-persona, cross-agent-harness, four-layer context-management and trajectory orchestration control plane**.

All claims below cite inspected files (`tui.tsx`, `src/tui/*`, `src/plugin.ts`, `src/cli.ts`, `src/rpc.ts`, `src/honeycomb/pagerank.ts`, `package.json`, `opencode.json`), the live TUI baseline screenshot (`.planning/screenshots/Screenshot 2026-12-04 at 03.31.20.png`), read-only sibling references (`../hivemind-steward-oc-devin-dev`), local ACP Registry checkouts (`registry@main`), and `RF-SUB-04..07`. No product source (`src/`, `tui.tsx`, `index.ts`, `package.json`) or sibling repo files were modified, and `.planning/SPEC.md` is intentionally deferred until Wave 2 `/prototype` evidence lands.

---

## 1. Scope Classification & `product-manager` Dual-Lens Framing

Applying `/Users/MAC/.agents/skills/product-manager/SKILL.md` (`:19-56`) and `references/scope-classification.md` (`:9-34`):

- **Skeleton location & classification:** `.planning/ROADMAP.md:6-18` tracks only Epic `E1` (`E1.1 trajectory-working-memory`, `E1.2 codebase-structural-graph`, `E1.3 viewport-synthesis-compaction`, single-repo OpenCode `2.0.32` plugin). The owner's redirection request (`ORIGINAL_REQUEST.md:3-28`) is a **Change of Mind + New Multi-Harness Capability** spanning all four layers (L1 Code/Test Intelligence, L2 Living Core Governance, L3 Synthesis KB, L4 Trajectory Control Plane) and inverting the primary TUI/tool persona split. Per `scope-classification.md:32`, decision records (`DEC-01..DEC-06`) and evidential prototypes settle **before** amending `SPEC.md` or slicing tickets.
- **PM + Systems Architect Dual-Lens Verdict on Baseline:**
  - **PM Lens Verdict (`FAIL — Persona Inversion`):** The current product exposes internal compiler/graph telemetry (PageRank floats, AST line spans, `[GOD FILE]` warnings, token-compression math) directly to the human operator while giving the human zero interactive coordination controls (no natural-language prompt/steer bar, no agent-in-charge view, no approval queue, no cross-harness handoff automation).
  - **Systems Architect Lens Verdict (`BLOCK until P0s fixed`):** Meanwhile, the agent-facing runtime (`src/plugin.ts`, `src/archive/valve.ts`, `src/changes/host-ledger.ts`) is blind to OpenCode `v2.4.x` `session_part` (`87,220` rows across `516` sessions, `RF-SUB-04` §4.1), collides with Steward's `NATIVE_CONSUMED_KEY` `context` hook (`RF-SUB-04` §2.3), busts prompt caches by unshifting `event.system[0]`, and runs synchronous `ensureSyncedDb()` + `DELETE`-and-rebuild FTS on 10 of 12 read `viewport` calls (`RF-SUB-04` §1.2–1.3).

---

## 2. Baseline UX Failure Audit (`file:line` + Screenshot Evidence)

### 2.1 Visual Baseline Evidence (`.planning/screenshots/Screenshot 2026-12-04 at 03.31.20.png`)

Inspecting the captured OpenCode terminal screenshot (`.planning/screenshots/Screenshot 2026-12-04 at 03.31.20.png`) confirms every structural failure of the current human-facing UI:

1. **Mechanical Title & Internal Gate Jargon:** Top header reads `HIVEMIND SUBSTRATE — MUDBALL & ARCHITECTURE ADV ● Gate: UNVERIFIED (no passing verification receipt)` (`src/tui/view.tsx:241,244`). A human operator trying to coordinate work sees compiler-lint terminology ("Mudball") instead of current task status or agent progress.
2. **Raw Working-Memory & Token-Math Bar:** Lines 2–3 render `Session: Current context substrate architecture (ses_dc4c9270   0 FRESH · 0 SLICE · 0 STALE · 0 Skills` and `AST estimate: 207538 -> 9518 tok (95.4% smaller) | Va  Graph: 32 files · 672 syms · 16 hidden coupled` (`src/tui/view.tsx:251-278`, `219-224`). None of these internal agent-context metrics help a human decide what to approve, steer, or hand off.
3. **Severely Clipped Tabs & Truncated Paths (`wrapMode="none"` overflow):**
   - Tab bar renders `[1:RepoMap & Mudball Advis  2:Provenance & Stalen  3:Intent Pivot  4:Compaction Previ  5:Live Viewpo` — 4 of 5 tab names are truncated mid-word.
   - Left column (`width="48%"`, `minWidth={38}` at `src/tui/view.tsx:337`) clips filenames into unreadable stubs: `src/archive/typ 0.134 · 546L`, `src/archive/pri 0.124 · 440L`, `src/changes/mo 0.059 · 1255L`, `[GOD FILE] src/viewports 2268 LOC`, `[GOD FILE] src/archive/v 1956 LOC`.
   - Right column clips the file path in the header (`Selected File Symbol Outline — src/ 546 LOC · 41 symbols`).
4. **Raw AST Symbol Dump in Primary Viewport:** Default Tab 1 forces the human to stare at `PageRank Central Files (12)` and `L63-L102 (40L) interface SessionHeader`, `L154-L180 (27L) type AssistantPart =` (`src/tui/view.tsx:348-508`), while `[GOD FILE]` warnings (`src/tui/view.tsx:409-446`) occupy the entire bottom-left quadrant.
5. **Zero Coordination Affordances:** Bottom bar offers only `1-5 view  ↑/↓/j/k file  ↵ skeleton  p prune  r/s sync  esc return` (`src/tui/view.tsx:25-32`). There is **no** prompt/steer input, **no** agent/subagent tree, **no** harness switcher/handoff action, **no** pending permission/approval prompt, and **no** plain-language next action.

### 2.2 Complete `file:line` Baseline Surface Audit (Human vs. Agent Inversion)

| Surface & `file:line` | What Is Exposed Today | Consumer Assigned Today | Why It Fails (Dual-Persona Audit) |
|---|---|---|---|
| **Full-Screen View (`src/tui/view.tsx:17-32,226-637`)** | 5 mechanical tabs (`RepoMap & Mudball Advisor`, `Provenance & Staleness`, `Intent Pivots`, `Compaction Preview`, `Live Viewport`); PageRank floats (`:389`); `[GOD FILE]`/`[GOD SYMBOL]`/`[HIDDEN COUPLING]` alerts (`:34-45,409-446`); AST symbol signatures & `[Lstart-Lend]` spans (`:470-508`); `AST estimate` token math (`:219-224`); `wrapMode="none"` clipping across all rows (`:240-614`). | Human end-user | **Dumps agent-only graph internals onto human.** Zero agent coordination, zero NL prompting, zero cross-harness status, zero approval workflows; `p` (`prune`) and `r/s` (`sync`) expose internal plumbing instead of user outcomes. |
| **Session Side Panel (`src/tui/panel.tsx:15-23,104-182,207-376`)** | Mini version of `view.tsx`: `FRESH/SLICE/STALE` counts (`:265-266`), `Token Economics` (`:275-279`), `Top PageRank RepoMap Files` (`:301-326`), `Selected File Symbol Outline` (`:331-352`), and raw `markdownLines()` slice (`:184-193`) capped at 12 lines with `[p] Prune · [s] Sync · [Enter] Skel` (`:212`). | Human end-user | **Redundant mechanical mirror.** Inside an active session panel, the human actually needs: which agent/subagent is running, what it changed in plain English, what needs approval/input, and quick steer/handoff controls. |
| **Sidebar Section (`src/tui/sidebar.tsx:14-214`)** | `Gate: UNVERIFIED` (`:33-48,95`), `Files: 0F 0P 0S · 0 Skills` (`:119-125`), `Pruned: 0 tok · AST est.: 0%` (`:138-142`), `Mudball alerts: 0 · 0 coupled` (`:155-159`), `Graph: 32 files · 672 syms` (`:168-172`), raw `ses_...` ID (`:181`), and `Stale Slices` path list (`:185-206`). | Human end-user | **5 of 6 sidebar rows are internal compiler/cache telemetry.** Fails to surface active child delegations, harness identity, blocker count, or automated workflow nudges. |
| **Footer Status Pill (`src/tui/status.tsx:61-119`)** | Single long unwrapped line (`:112`): `Substrate · Gate: ... · Files: 0F 0P 0S · Mudball alerts: 0 · AST est.: 0% smaller · Pruned: 0 tok`. | Human end-user | **Noise & width overflow in prompt footer.** Consumes prompt status bar space with token-compression percentages instead of `"2 agents active · 1 needs approval · Tests stale"`-style human signal. |
| **Slash Commands & Keybinds (`src/tui/commands.tsx:15-160`)** | `/substrate` (`ctrl+shift+s`), `/substrate-panel` (`ctrl+alt+s`), `/substrate-sync`, `/substrate-provenance`, `/substrate-prune`, `/substrate-brief`, `/substrate-repomap`, `/substrate-compaction` (`:16-138`). | Human end-user | **Plumbing-centric command palette.** Forces human to invoke internal substrate verbs (`sync`, `prune`, `repomap`, `compaction`) rather than user-goal commands (handoff, steer, approve, verify, timeline). |
| **Snapshot Builder (`src/cli.ts:271-514`)** | Opens `index.sqlite` read-write (`:258`), runs `ensureCodeGraphIndexed` (`:286`) & `reconcileProvenanceStaleness` (`:293`) synchronously on UI reads, queries `queryMudballAdvisor` (`:353-383`) and `buildCompactionContinuationPacket` (`:445`) to feed TUI. | TUI via `src/rpc.ts` | **Couples UI refresh to heavy write-capable indexing** and computes `topCentralFiles` + `mudballHotspots` + `tokenEconomics` purely to render them to the human, while agents lack dedicated `intel.impact`, `intel.similar`, and `intel.drift` tools! |
| **TUI Entrypoint (`tui.tsx:1-373`)** | Registers route `substrate`, slots `app`, `session.panel`, `sidebar.content`, `prompt.footer.status` (`:249-336`) against `@opencode/plugin@2.0.32` / `@opentui/solid@0.5.17` (`package.json:66-69`). | Human end-user | **18-minor-version `@opentui` lag (`0.5.17 -> 0.9.9/0.9.13`)** (`RF-SUB-04` §3.1, §3.3); zero GUI `./gui-experimental` surface; zero standalone Web/CLI surface for non-OpenCode harnesses. |
| **Agent Tools & Lifecycle Hooks (`src/plugin.ts:354-1754`)** | 4 tools (`substrate.valve`, `substrate.viewport`, `archive.persist`, `ctx.context-prune` at `:1625-1752`); `context` hook (`:1324-1338`), `compaction` hook (`:1341-1368`), `execute.after` (`:1373-1434`), `event.subscribe` (`:1511-1619`). | Agent / Subagent | **Starved & hazardous for AI agents:** (1) `ensureSyncedDb` blocks 10/12 read actions (`:1047`); (2) unknown `action` silently returns `status` (`:1299-1315`); (3) unscoped `context` hook mutates `event.messages` & unshifts `event.system[0]` (`:1324-1338`), colliding with Steward `NATIVE_CONSUMED_KEY` & busting prompt caches; (4) `session_part` ignored (`RF-SUB-04` §4.1); (5) `KEEP_RESULT` (`src/archive/valve.ts:21`), `persistBlobsToDisk: false` (`:1464,1482`), and hardcoded bug regexes (`src/viewports/semantic-digest.ts:689-702`); (6) **zero** `intel.impact`, `intel.similar`, `intel.drift`, `gov.*`, or `instructions.entry` tools/hooks. |

**Root Diagnosis:** `hivemind-substrate` accidentally built an **agent's internal diagnostic debugger** and mounted it as the **human's primary TUI**, while starving the **actual AI agents** of clean `intel.*`, `gov.*`, `recall`, and cache-safe hook primitives.

---

## 3. Dual-Persona Redesign (Scored Across All 3 `product-manager` Lenses)

Following `agent-harness-domain.md:5-35` and `ORIGINAL_REQUEST.md` R2, every capability is strictly partitioned by consumer so mechanical telemetry serves agents while coordination, clarity, and automation serve humans.

### 3.1 Consumer 1 — Human End-User Persona (Operator / Developer / Vibe Coder)

**Design Principle:** *Show who is in charge, what changed, what needs a human decision, and let the human act in 1 keystroke or 1 plain-English sentence.*

1. **Banned from Human TUI/UI Surfaces (Moved Exclusively to Agent Tooling):**
   - Raw PageRank floats (`0.134 · 546L`) and `PageRank Central Files` tables
   - Raw TypeScript AST symbol outline dumps (`L63-L102 interface SessionHeader`)
   - Internal `[GOD FILE]` / `[GOD SYMBOL]` LOC counters and `[HIDDEN COUPLING]` edge metrics
   - Internal token-savings math (`207538 -> 9518 tok (95.4% smaller)`, `Pruned: 0 tok`)
   - Raw working-set cache badges (`0 FRESH · 0 SLICE · 0 STALE`) and opaque `ses_...` IDs as primary labels
2. **Core Human-Facing Surfaces (4 Clean Coordination Views + 1-Line Footer Pill):**
   - **Footer Status Pill (`prompt.footer.status`):** Plain-English single line (`<= 65` chars), e.g.:
     `● Hivemind · 2 active (Devin, Claude) · 1 waiting approval · Checks stale`
   - **Sidebar Summary (`sidebar.content`):** 4 concise human rows:
     1. *Active Lead & Harness:* e.g., `Lead: OpenCode · Delegated: Devin (reviewing), Agy (idle)`
     2. *Current Goal / Slice:* Plain-English goal headline + active phase/ticket if Layer-2 detected
     3. *Attention Needed:* Count of pending permissions, failed checks, or stale verification nudges
     4. *Latest Outcome:* e.g., `3 files changed · tests not run yet`
   - **Coordination Panel / Cockpit (`session.panel` + full-screen `substrate` route + standalone Web/TUI Inspector):**
     1. **Agents & Subagents in Charge (`1:Agents`):** Live tree across OpenCode, Steward (`devin-native`, `antigravity-native`), ACP Registry agents (`claude-acp`, `codex-acp`, `cursor`), Claude Code, Codex, and T3 Code—showing **who** is running (`model/harness`), **status** (`Working`, `Waiting for you`, `Done`, `Blocked`), **plain-English current task**, **modified files count**, and quick actions (`[Enter]` Inspect outcome, `[p]` Prompt/Steer, `[x]` Stop/Cancel, `[h]` Handoff).
     2. **Trajectory & Milestones (`2:Timeline`):** Chronological plain-English story of the work: user goals & course corrections (`IntentPivot` rendered as human sentences, never raw `seq` + `blob_ref`), subagent handoffs & verified results (honestly separating `"Claimed done"` vs `"Tests passed"` vs `"Blocked by missing auth"`), and change summaries (`src/changes/` grouped by feature outcome rather than raw SHA-256 chains).
     3. **Action Queue & Workflow Automation (`3:Actions`):** Interactive inbox combining:
        - **Pending Approvals / Permissions:** Relaying ACP/harness `requires_action` prompts with `[a]` Approve once / `[A]` Always / `[d]` Deny.
        - **Automated Drift & Health Nudges:** Plain-English prompts generated by L1/L2/L3 signals—e.g., *"You edited `auth.ts` after the last test run. Run the 3 impacted tests?"* (`[y]` Run now), *"Architecture check: `src/tui/panel.tsx` now imports `bun:sqlite` directly."* (`[p]` Ask agent to fix), *"Repeated error seen twice in `session_part` — view suggested fix?"*
        - **Handoff & Checkpoint Confirmations:** One-keystroke handoff previews before switching harnesses.
     4. **Natural-Language Prompt / Steer & Cross-Harness Router (`/` or `[p]` Composer Bar):** Always-accessible plain-English command bar where the human types natural intent—e.g.:
        - `"Ask Devin to review the auth diff and run impacted tests"` -> routes via Steward/ACP with L1 `intel.impact` + `src/changes/` brief attached automatically.
        - `"Hand this off to Claude Code with current context"` -> packages `< 1,200`-tok verified handoff packet + active `write_lease` + unresolved blockers and launches/attaches target harness.
        - `"Pause Antigravity and summarize what's still broken"` -> cancels/pauses child + produces plain-English blocker digest.
     5. **Agent Catalog / Connect (`4:Harnesses`, backed by ACP Registry + local harness probes):** Shows detected local harnesses (`OpenCode`, `Devin`, `Antigravity`, `Claude Code`, `Cursor`, `Codex`, `T3 Code`) + installable/configurable verified peers from `agentclientprotocol/registry`, showing live availability & auth readiness (`Ready` / `Sign in required` / `Not installed`) without hardcoded fake options (`agent-harness-domain.md:11`).

### 3.2 Consumer 2 — Agent & Subagent Persona (Main Orchestrator + Delegated Specialists)

**Scored on the 6 Context-Engineering Axes (`agent-harness-domain.md:29-31`):**

| Capability / Tool / Hook | Consumer Role | JIT Loading | Progressive Disclosure | Noise Budget | Interface Simplicity | Pipeline Coherence | Native-First |
|---|---|---|---|---|---|---|---|
| **`intel.impact` / `similar` / `drift` / `overview`** | Specialist & Orchestrator | Queried pre-edit / pre-test / post-compaction | Jump cards `[path:L1-L2]` (`<= 600` tok) -> native `read(offset, limit)` | Strict `maxTokens` + `truncated` flag | 4 focused actions under `substrate` (`codemode: true`) or MCP | Feeds directly into `rg`, `read`, `bun test` | Augments `rg`/`glob`, never replaces them |
| **`execute.after` JIT Read Footer** | Specialist | Only when host `read` is truncated or `> N` lines | Appends symbol `[L1-L2]` spans + `cochange` hints inline | `<= 180` tok footer; idempotent marker | Zero extra tool call needed | Prevents blind full-file re-reads | Hooks native `read` |
| **`ctx.session.instructions.entry`** (`L2/L3`) | Orchestrator & Specialist | Updated only on task/slice transition | Keyed pointers (`SPEC`, `REQ-*`, `ADR-*`, `kb_error_pattern` URI) -> `recall`/`read` | `<= 600` tok hard cap; **zero** `event.system[0]` mutation | Native `instructions.entry.put` / `additionalContext` / `thread/inject_items` | Preserves Anthropic/OpenAI prompt-cache prefix | Uses host native instruction entry API |
| **`trace` (`src/changes/`)** | Orchestrator & Reviewer | Triggered on `idle` via 1-line signal | 3-tier (`signal` -> `package <= 800 tok` -> `leaf` diff/SHA-256) | `< 800` tok package; capped leaf | 1 tool action (`trace`) with `handle` | Separates `session` edits vs `pre-existing` dirty vs `actors` | Built over real `git` + `opencode.db` `session_part` |
| **`recall` + `resolve` (`L3/L4`)** | All Agents | On-demand post-compaction or cross-session lookup | 3-way RRF summary hits -> `resolve(blob, maxTokens, query)` | `<= 600` tok hits; hard `maxTokens` cap | Single `recall` + `resolve` pair | Bridges OpenCode `SessionSearchIndex` gaps (`delegation_turn.response_blob`, L1–L3) | Delegates generic chat prose to host search where available |
| **`valve` + `compaction` hook** | Orchestrator & Long-Run Specialist | Fires only above token pressure threshold (`>= 65%`) or explicit call | Replaces pruned tool outputs with `blob:<sha256>` breadcrumbs | Saves 60–90% stale context without cache thrashing | Scoped away from Steward (`devin-native`, `antigravity-native`); yields if `event.result` set | Preserves `WorkingMemoryManifest` + `FRESH/SLICE/STALE` truth across compaction | Cooperates with Steward `NATIVE_CONSUMED_KEY` |

### 3.3 Consumer 3 — Maintainer / Owner Lens

- **Zero Per-Platform Spaghetti:** Every harness adapter (`OpenCode`, `Steward ACP`, `ACP Registry`, `Claude Code`, `Cursor`, `Codex`, `T3 Code`) implements one canonical `TrajectoryAdapter` / `SteeringCapability` contract feeding `trajectory_*` tables (`RF-SUB-07` §4.1).
- **Deep Modules (`< 600` LOC target, `< 1,000` hard ceiling):** Split all 9 oversized files (`continuity.ts` 2,267 -> 3 modules; `valve.ts` 1,955 -> 3; `ast-skeleton.ts` 1,915 -> 3; `semantic-digest.ts` 1,861 -> 2; `plugin.ts` 1,754 -> 4; `normalize.ts` 1,464 -> 3; `index-db.ts` 1,299 -> 3; `changes/model.ts` 1,254 -> 3; `cli.ts` 1,230 -> 3 — `WF-SUB-12` `DIR-SAL-02`).
- **Structural Boundary Rules:** `src/tui/**` and `src/ui/**` never import `bun:sqlite`; read-only query modules never open writable SQLite handles; `src/protocol/` or `src/changes/` never import OpenCode plugin runtime types.

---

## 4. Product Vertical Feature Slices & Mapped Journeys (R2)

Per `product-manager` (`workflows/03-prd-breakdown.md`, `agent-harness-domain.md:33-35`), slices are end-to-end user+agent verticals with explicit error/recovery behavior and explicit non-goals—never horizontal backend-only tasks.

### Slice `VS-1`: Live Agent Coordination, Natural-Language Steering & Plain-English Trajectory

- **Target Personas:** Human End-User (primary cockpit) + OpenCode / Steward Agents (telemetry & attribution).
- **Human Journey (Given / When / Then):**
  1. **Given** an active coding session spawning subagents across OpenCode and Steward (`devin-native` / `antigravity-native`), **when** the user checks the prompt footer pill, sidebar, or opens the Coordination View (`ctrl+shift+s`), **then** they see plain-English agent cards (`Agent`, `Harness`, `Status`, `Current Task`, `Changed Files Summary`) and a chronological plain-English trajectory timeline—with **zero** PageRank floats, AST symbol outlines, `[GOD FILE]` tags, or token-math headers.
  2. **Given** a running or idle subagent, **when** the user types a plain-English directive in the Steering Bar (e.g., `"Tell Devin to focus only on src/auth/ and skip docs"`) or presses `[x]` to pause/cancel, **then** Substrate routes the instruction through the owning harness's steering seam (`session/prompt` / `session/cancel` via Steward/OpenCode, or `turn/steer` on Codex) and confirms delivery in the timeline.
- **Agent Event Flow:**
  - `opencode.db` (`session_v2` + `session_part` joined by `ordinal` + `kv` Steward bindings) & `ctx.tool.hook("execute.after")` -> `CommandHandler` writes normalized `trajectory_session`, `trajectory_turn`, `trajectory_item`, and `src/changes/` `trajectory_edit_attribution` asynchronously -> pushes RPC `substrate:updated` event to UI -> `ctx.session.hook("context")` skips `devin-native`/`antigravity-native` cleanly (`< 2 ms`).
- **Error & Recovery:**
  - If a subagent reports prose completion while tool calls failed or edited `0` files, the timeline displays `"Claimed done — check failed (exit 1)"` instead of green `"Done"`.
  - If a harness lacks mid-turn steering (e.g., an ACP v1 peer mid-prompt), `[p]` queues or offers cancel+reprompt honestly rather than pretending live steering succeeded.
- **Non-Goals:** Replacing OpenCode's primary chat composer; duplicating Steward's ACP `session/prompt` wire transport (`REQ-HM-04` stays in Steward); rendering raw diff hunks inline for every file by default.

### Slice `VS-2`: Automated Cross-Harness Handoff & Compaction Continuity

- **Target Personas:** Human End-User (one-action harness switch / resume) + Target Harness Agent (zero-amnesia handoff & compaction packet).
- **Human Journey:**
  1. **Given** a multi-turn trajectory on Harness A (e.g., OpenCode or Antigravity) that hits a quota limit, stalls, or needs a specialist harness (e.g., Devin or Claude Code), **when** the user triggers `[h]` Handoff or types `"Hand off to Devin with the auth context"`, **then** Substrate displays a plain-English Handoff Preview (current goal, verified vs. unverified files, active blockers, target harness/model from live catalog) and transfers custody on confirmation (`Enter`).
  2. **Given** a long session that hits host context compaction, **when** compaction completes, **then** the human sees a one-line reassurance (`"Context compacted — working memory & 4 active decisions preserved"`) with zero manual `archive.persist` choreography.
- **Agent Event Flow:**
  - `handoff.prepare` (or `ctx.session.hook("compaction")` when `event.result === undefined`) reads pre-synced `index.sqlite` (`{ readonly: true }`, zero `ensureSyncedDb`!) + `src/changes/` attribution -> packs `< 1,200`-tok `CompactionContinuationPacket` / `HandoffBrief` (goal pivots, `WorkingMemoryManifest` `FRESH/SLICE/STALE`, multi-turn `DelegationTurn` outcomes, `ProvenanceChain` blockers, `[path:L1-L2]` entrypoints) -> injects into target harness via native seam (`compaction` prompt, `instructions.entry`, `thread/inject_items`, or ACP `session/prompt` seed).
- **Error & Recovery:**
  - Never transplants foreign session IDs across harnesses (`REQ-HM-12` parity: a new harness starts a fresh native trajectory seeded with verified Substrate context).
  - If Steward already set `event.result` on a foreign compaction hook, Substrate yields immediately without colliding.
- **Non-Goals:** Pretending ACP agents support native conversation rewind when they do not (`t3code` `03_providers.md:62-63`); copying vendor credentials or rewriting vendor auth files.

### Slice `VS-3`: Agent-Only Code, Test-Impact & Anti-Drift Intelligence (`intel.*`)

- **Target Personas:** Specialist & Orchestrator Agents (primary consumers of PageRank/AST/co-change/test-impact/drift) + Human End-User (receives only plain-English verification/health outcomes).
- **Human Journey:**
  - Human never sees AST trees, PageRank tables, or `[GOD FILE]` lists. Only when an architectural boundary breaks or edits invalidate prior tests does a plain-English nudge appear in `3:Actions` (see `VS-4`).
- **Agent Event Flow:**
  1. File writes (`execute.after` on `write|edit|patch|apply_patch`, daemon `fs.watch`, Git `post-commit`, test runner exit) enqueue `l1.reindex_files` / `l1.git_cochange` / `l1.record_test_impact` into the single-writer `effect_outbox` (content-addressed skip by `sha256(bytes)`).
  2. Host `read` truncation (`execute.after` on `read`) appends a `<= 180`-tok `JIT Read Skeleton Footer` (`[Lstart-Lend]` spans + co-change hints) so the agent jumps via native `read(offset, limit)` instead of re-reading full files.
  3. Agent calls `substrate` (`codemode: true` / MCP / CLI):
     - `intel.overview({ focusPaths, maxTokens: 600 })` -> PageRank hubs + `[path:L1-L2]` spans (replacing the human TUI's Tab 1!).
     - `intel.impact({ paths, symbols? })` -> minimal impacted test command (`observed_coverage` > `static_import` > `cochange`), 2-hop blast radius, hidden `git_cochange`.
     - `intel.similar({ signatureOrSnippet })` -> top `<= 5` existing helpers (`norm_cst_sha256` / MinHash Jaccard) before authoring duplicates.
     - `intel.drift({ scopePaths? })` -> boundary violations, new import cycles, `> 700` / `>= 1,000` LOC breaches, dead exports.
  4. All reads open `index.sqlite` `{ readonly: true }`; unknown actions fail loudly with typed errors.
- **Error & Recovery:**
  - If daemon/Tier-1 WASM (`web-tree-sitter`/`@ast-grep/napi`) is unavailable, `CodeLanguageAnalyzer` degrades transparently to Tier-0 `Bun.Transpiler` (TS/TSX/JS/JSX) + `git_cochange`, flagging `degradedCapabilities` in tool metadata.
- **Non-Goals:** Replacing `rg`, `glob`, or `grep` for literal text search; dumping raw AST JSON or full file contents into context.

### Slice `VS-4`: Workflow & Communication Automation (Approvals, Drift Nudges, Governance Closeout)

- **Target Personas:** Human End-User (automated notifications, 1-keystroke approvals, closeout trust) + Agents (cache-safe `instructions.entry` onboarding & `kb_error_pattern` warnings).
- **Human Journey:**
  1. **Given** an agent has edited source files since the last passing test run, hit an architectural boundary rule, or paused on a tool permission/clarification, **when** the turn settles (`idle`) or stalls (`requires_action`), **then** Substrate surfaces a structured plain-English Action Card (`"Auth module edited after last test pass — Run 3 impacted tests?"` or `"Devin requests permission to run bun test"`).
  2. **When** the user presses `[a]` (Approve/Run) or replies in plain English (`"Yes, run tests and update STATE"`), **then** Substrate dispatches the action and records a tamper-evident `verification_receipt` (`git_head_sha`, `worktree_tree_sha`, `test_files_sha256_json`, `exit_code`).
- **Agent Event Flow:**
  - At `SessionStart`, stable `AGENTS.md` + `STRUCTURE.md` + `GLOSSARY` prefix is pinned (never mutated mid-session).
  - On task/slice change, L2/L3 computes a `<= 600`-tok task-intent card (`SPEC`/`REQ-*`/`ADR-*`/`write_lease` + matching `kb_error_pattern` from past `(failing check -> repairing diff -> passing receipt)` pairs + `resolve-references` pin-drift warning) and puts it asynchronously on prompt/task/idle transitions via `await ctx.session.instructions.entry.put({ sessionID, key: "substrate.onboarding", value })` (or `additionalContext` / `thread/inject_items`).
  - At closeout (`verify-work` / `gov.verify`), L2 enforces `DEC-05` gates: rejects `engineering_verified`/`done` claims if `worktree_tree_sha != current_tree_sha` or `REQ-*` lacks `test_anchors` + passing receipt.
- **Error & Recovery:**
  - Advisory mode never blocks WIP/red-TDD turns; hard checks activate strictly on status transition to `engineering_verified` / `done` (`DEC-05` Option C).
  - If a test file hash was tampered within a non-test edit without authorization, `verification_receipt` flags `tamper_review_required`.
- **Non-Goals:** Sending external messages (Slack/email/GitHub comments) without explicit user action; silently rewriting `STATE.md` or `SPEC.md` without agent/human confirmation.

### Slice `VS-5`: Cross-Harness Observation, ACP Registry Discovery & Hybrid Recall (`substrate-daemon`)

- **Target Personas:** Human End-User (unified visibility across all 8 harnesses + easy ACP agent discovery) + All Agents (MCP L1–L4 tools + 3-way RRF `recall`).
- **Human Journey:**
  1. **Given** a developer switching across OpenCode, Claude Code CLI, Cursor IDE, Codex CLI, T3 Code, and ACP agents during a week-long feature, **when** they open the standalone Web/CLI Trajectory Inspector (`substrate ui`) or OpenCode Desktop's embedded Panel (`<ctx.embeds.View>`), **then** they can search past work in plain English (`"where we fixed the Steward hook collision"`), see which harness/subagent completed each piece, and resume or attach a verified ACP Registry agent from a live catalog without editing raw JSON configs.
- **Agent Event Flow:**
  - `substrate-daemon` (single-writer WAL + `EffectWorker` + MCP server + loopback HTTP/WS with sequence replay cursor) ingests Tier-1 (OpenCode `session_part` + `kv`, Steward ACP v1/v2, ACP Registry peers) and Tier-2 (Claude Code `PostToolBatch`/`FileChanged` hooks, Cursor `agent acp`/`.cursor/hooks.json`, Codex `app-server` `thread/*`/`item/*` + `hooks.json`, T3 Code read-only `statev2.sqlite`).
  - `recall` executes 3-way RRF (`k = 60`: FTS5 BM25 + optional dense `sqlite-vec`/`Float32Array` cosine via Ollama/MLX + 1–2 hop graph & recency prior) over `delegation_turn.response_blob`, `trajectory_item.summary`, L1 `code_symbol`, L2 `governance_doc`, and L3 `kb_error_pattern` (avoiding duplication of OpenCode's native `SessionSearchIndex`).
- **Error & Recovery:**
  - If `substrate-daemon` is stopped or Ollama/Homebrew SQLite is absent, the thin OpenCode plugin & CLI fall back seamlessly to `{ readonly: true }` `index.sqlite` queries and 2-way `(FTS5 + Graph)` RRF, displaying `"Daemon offline — local read-only mode"` cleanly.
  - Never reads undocumented private stores marked `UNKNOWN / UNVERIFIED` (`~/.claude/projects/.../*.jsonl`, Cursor `state.vscdb`, `~/.codex/*.sqlite`/rollout JSONLs).
- **Non-Goals:** Rebuilding an Electron desktop IDE (`~150+ MB`) or competing with T3 Code/OpenCode Desktop's primary editor/terminal UI (`DEC-01` Option C vs Option B).

---

## 5. Self-Decision Proposals for `DEC-01..DEC-06` (Grounded in Research + PM Audit)

Each decision below resolves `REDIRECTION-DECISION-MAP.md` Part B directly from verified evidence in `RF-SUB-04..07`, `hivemind-steward` `SPEC.md`, `agentclientprotocol/registry`, and Section 2–4 above, while naming the exact Wave 2 prototype proof required to seal it before `to-spec`.

| ID | Settled Proposal | Empirical & PM Rationale | Wave 2 Prototype Evidence Required to Seal |
|---|---|---|---|
| **`DEC-01`** | **Option C (`FF3`): Hybrid Local Daemon + Thin OpenCode Plugin + Standalone Inspector UI**, delivered via **Phased Path A** (Phase 1: Thin-Plugin & Human Coordination TUI Pivot -> Phase 2: Extract `substrate-daemon` -> Phase 3: Tier-2 Harness Hooks & Standalone Web/TUI) | • `FF1` (OpenCode-only) fails cross-harness reach (`5/8` harnesses missed) and is blocked on macOS from `setCustomSQLite()` / `@ast-grep/napi` (`RF-SUB-05` §3.1).<br>• `FF2` (Standalone T3-like app) imposes a massive "build an IDE/PTY/OAuth client" tax competing with OpenCode Desktop & T3 Code (`RF-SUB-06` §6.2).<br>• `FF3` via Path A fixes `session_part`, Steward hook collision, and the Human TUI inversion immediately in Phase 1 while keeping `src/rpc.ts` + `Command -> Outbox` boundaries clean for Phase 2 daemon extraction (`RF-SUB-06` §6.4). | **Proto A** proves the Human Coordination UX + thin OpenCode TUI/CLI flow free of raw mechanical dumps; **Proto B** proves `substrate-daemon` single-writer WAL + `setCustomSQLite` (`sqlite-vec` / `Float32Array` fallback) + `{ readonly: true }` concurrent queries (`0` `SQLITE_BUSY`, `< 25 ms` RRF). |
| **`DEC-02`** | **Option A: Separate Co-Plugins Over Typed `kv` / RPC / Daemon Contract + Hybrid ACP Registry Strategy** | • Preserves Steward's Phase 4 de-bloat (`<= 42` files / `<= 15,500` LOC) and `REQ-HM-10`/`REQ-HM-21` (Steward forbids Settings pages/UI, keeps `tui.tsx:1-6` no-op).<br>• Merging (`Option B`) staples `24,420` LOC onto Steward (`36,847` LOC); subsuming ACP (`Option C`) rewrites Steward mid-Phase 4.<br>• **ACP Registry (`agentclientprotocol/registry`) vs. hand-woven adapters:** `registry@main` (`registry.json`, `antigravity-acp/agent.json`, `devin/agent.json`, `opencode/agent.json`, `claude-acp`, `codex-acp`, `cursor`) provides verified download/SHA-256/command metadata and CI-checked `authMethods` (`registry@main/README.md:9-13`). **Hybrid split:** Use the **official ACP Registry** for generic ACP agent discovery, distribution metadata, and Human UI "Connect Agent" catalog (`VS-5`), while preserving **Steward's** OpenCode-native `provider/model#variant` normalization, `agy` `brain/` detached child correlation, `NATIVE_CONSUMED_KEY`, and `HarnessOwnedPolicy` (`REQ-HM-08..16`) for OpenCode-hosted Devin & Antigravity. *(Cross-referenced with Track A's deep protocol/schema audit.)* | **Proto B** verifies Steward + Substrate co-load with provider-scoped `context` hook (`NATIVE_CONSUMED_KEY` untouched, `< 2 ms`), `compaction` yielding on `event.result`, and typed `kv` read alignment; **Proto A** parses `registry@main` manifests (`antigravity-acp`, `devin`, `claude-acp`, `codex-acp`, `cursor`) into the live Human Agent Catalog without hardcoded lists. |
| **`DEC-03`** | **Option A: Tiered Rollout — Tier 1 (OpenCode + Steward Devin/Antigravity + ACP Registry peers) -> Tier 2 (Claude Code, Codex, Cursor, T3 Code)** | • `opencode.db` has `87,220` unread `session_part` rows across `516` live sessions right now (`RF-SUB-04` §4.1). Fixing Tier 1 + validating `trajectory_*` projections and the Human Coordination Cockpit on live daily traffic before wiring 4 external hook/RPC drivers avoids integration thrash (`RF-SUB-07` §4.1). | **Proto B** validates real `session_part` + `kv` + ACP normalization in `trajectory_*`; **Proto A** renders multi-harness agent cards (Tier-1 live + Tier-2 fixture/adapter parity) under one uniform UI schema. |
| **`DEC-04`** | **Option C: Tiered Progressive Runtime Budget (`CodeLanguageAnalyzer` & `HybridRetriever` Seams)** | • Phase 1 keeps zero-native-addon `Bun.Transpiler` + FTS5 + `Float32Array` cosine (compatible with `scripts/build.ts` single-file plugin and macOS `opencode.db` process lock).<br>• Phase 2 `substrate-daemon` unlocks `web-tree-sitter` (40+ languages), `@ast-grep/napi`, `tsgo`/LSP, and `sqlite-vec` + Ollama/MLX behind the same SQLite L1/RRF schemas, degrading gracefully to 2-way `(FTS5 + Graph)` offline (`RF-SUB-05` §§2–3, `RF-SUB-07` §1.2, §4.3). | **Proto B** validates `CodeLanguageAnalyzer` (`intel.impact`, `intel.similar`, `intel.drift`, `intel.overview`) + `execute.after` JIT footer (`<= 180` tok) and 2-way/3-way RRF fallback under simulated offline embedder / missing Homebrew SQLite. |
| **`DEC-05`** | **Option C: Dual-Mode L2 Governance (Cache-Safe `<= 600` tok Keyed Push In-Turn + Gated Closeout)** | • Mutating `event.system[0]` mid-session busts prompt caches (`RF-SUB-05` §1.6, `RF-SUB-07` §2.1); always-blocking rules disrupt WIP/red-TDD flow.<br>• Keeping in-turn push strictly `<= 600` tokens in `ctx.session.instructions.entry` (advisory) while surfacing plain-English drift/stale-test nudges to the human (`VS-4`) and enforcing `verification_receipt` + `REQ-*` test coverage at `verify-work`/`STATE.md` closeout (`DEC-05` Option C) protects both flow and integrity. | **Proto B** proves prefix-hash invariance on `event.system[0]` while updating `instructions.entry` (`<= 600` tok) and verifies `gov.verify` rejects stale `worktree_tree_sha` receipts; **Proto A** demonstrates the plain-English `"Tests stale after edit — Run?"` nudge workflow. |
| **`DEC-06`** | **Option C: Targeted Fold — Immediate Pivot, Supersede `2.0.32` `E1.1..E1.3` UAT, Carry `WF-SUB-10` & `src/changes/` Invariants Forward** | • Running owner UAT on the current `2.0.32` plugin is meaningless: it is blind to `516` `session_part` sessions, opted out in Steward's `opencode.json`, `18` minor versions behind `@opentui@0.9.x`, and displays the inverted PageRank/AST UI (`RF-SUB-04` §§3–4, §2 above).<br>• Targeted Fold preserves `src/changes/` (`3,360` LOC), `primitives.ts`, `rpc.ts`, `cochange`/`pagerank` math (moved to agent `intel.*`), and `WF-SUB-10`'s 2-call / hard-`maxTokens` / zero-child-collapse / loud-error invariants inside the new `SPEC.md`. | **Proto A & B** collectively prove every carried-forward invariant (`src/changes/` trace, `maxTokens` hard cap, loud unknown-action errors, zero sync-on-read) works inside the pivoted dual-persona model. |

---

## 6. Wave 2 Evidential Prototype Plan (`R3`)

To uphold `ORIGINAL_REQUEST.md` R3/R4 (`src/`, `tui.tsx`, `index.ts`, and `package.json` stay frozen; `hivemind-steward-oc-devin-dev` stays read-only), Wave 2 executes two isolated runnable prototypes under **`prototype/`** before drafting `.planning/SPEC.md`.

### 6.1 Surface Selection Rationale

- **Why Paired Interactive CLI/TUI + Daemon/Hook Spikes (rather than OpenCode Desktop `./gui-experimental` first):**
  1. `hivemind-substrate` pins `@opencode/plugin@2.0.32` / `@opentui/solid@0.5.17`, which lacks `./gui*` (`RF-SUB-04` §3.1), and `src/`/`package.json` must remain frozen during prototype validation (`ORIGINAL_REQUEST.md` R4).
  2. Standalone runnable Bun scripts under `prototype/` can (a) render and script-drive the **Human Coordination Cockpit** directly in terminal/TTY (and/or lightweight localhost HTML preview) with zero `package.json` mutation, and (b) exercise **real read-only `opencode.db` (`session_part`) + `src/changes/` + ACP Registry manifests + SQLite WAL/outbox + mock Steward `context` hook** in seconds with deterministic automated assertions.

### 6.2 Prototype Specifications & Pass Criteria

#### Prototype A — `prototype/human-cockpit/` (Human Coordination, NL Steering & Workflow Automation Spike)

- **Core Questions Answered:**
  1. Does replacing PageRank/AST/mudball/token-math panels with a 4-view Coordination Cockpit (`1:Agents`, `2:Timeline`, `3:Actions`, `4:Harnesses`) + natural-language steering bar feel effortless and clutter-free at standard terminal widths (`100x32` and `120x36`) with **zero** clipped tabs or raw telemetry leaks?
  2. Can a human inspect agents in charge across harnesses (OpenCode + Steward Devin/Antigravity + ACP Registry peers), approve/deny a pending request, accept an automated `"tests stale after edit"` nudge, and route a plain-English steering or handoff prompt in `<= 2` keystrokes or 1 sentence?
- **Inputs & Read-Only Data:**
  - Live read-only sample from `~/.local/share/opencode/opencode.db` (`session_v2` + `session_part` + `kv` Steward bindings) + `src/changes/` fixture/live snapshot + local `registry@main` agent manifests (`antigravity-acp`, `devin`, `opencode`, `claude-acp`, `codex-acp`, `cursor`).
- **Scenarios & Objective Pass Criteria (`bun test prototype/human-cockpit/` or `bun run prototype/human-cockpit/verify.ts`):**
  1. **Zero-Leak Screen Render Test (`100x32` & `120x36`):** Render all 4 views + footer pill -> assert **0** occurrences of `PageRank`, `GOD FILE`, `GOD SYMBOL`, `AST estimate`, `FRESH`, `SLICE`, `STALE`, `interface `, or clipped tab strings (`Advis`, `Stalen`, `Previ`, `Viewpo`).
  2. **Agents-in-Charge & Honest Outcome Separation:** Given one succeeded child (`exit 0`, passing receipt) and one false-positive child (`idle_outcome = succeeded`, `tool_error_count > 0`), assert the UI renders `"Verified pass"` vs `"Claimed done — tool error"` distinctly.
  3. **Interactive Keybind & NL Intent Routing:** Simulate `1..4`, `j/k`, `a` (approve nudge/permission -> triggers mocked `bun test` receipt), `h` (handoff preview across harnesses -> preserves goal/files without leaking foreign session ID), and NL prompt `"Ask Devin to review auth changes"` -> routes structured command targeting `devin` with `src/changes/` package attached.
  4. **ACP Registry Live Catalog:** Parse `registry@main/*/agent.json` -> display verified agent entries (`name`, `version`, distribution binary/command availability check on `PATH`, auth requirement) with zero hardcoded static arrays.

#### Prototype B — `prototype/agent-intel-daemon/` (Agent Tooling, Hook Coexistence, `session_part` & Daemon WAL Spike)

- **Core Questions Answered:**
  1. Does `session_part`-joined ingestion (`ordinal`-ordered) recover `100%` of tool calls, edits, and reasoning turns on modern `opencode.db` sessions where `session_message.data.content = []` (`RF-SUB-04` §4.1)?
  2. Can Substrate's `context` hook run `< 2 ms` p95, skip `devin-native`/`antigravity-native`, keep `event.system[0]` byte-identical across turns (preserving Steward `NATIVE_CONSUMED_KEY` + prompt cache), and deliver dynamic L2/L3 context strictly via keyed `instructions.entry` (`<= 600` tok)?
  3. Do `intel.{impact,similar,drift,overview}` + `execute.after` JIT skeleton footer give agents bounded (`<= 600–800` tok) `[path:L1-L2]` answers without `ensureSyncedDb` on reads, and does the `substrate-daemon` WAL + `Command -> Outbox` + `setCustomSQLite` (`sqlite-vec` / `Float32Array` fallback) sustain 50 concurrent `{ readonly: true }` queries with `0` `SQLITE_BUSY` errors and `< 25 ms` p95 RRF recall?
- **Scenarios & Objective Pass Criteria (`bun test prototype/agent-intel-daemon/` or `bun run prototype/agent-intel-daemon/verify.ts`):**
  1. **`session_part` Real-DB Read-Only Smoke:** Query `msg_23c839da9001xj2fYgwCYznv35` (`48` parts) and 2 peer `session_part` sessions from `opencode.db` strictly `{ readonly: true }` -> assert `>= 48` parts normalized in `ordinal` order, `0` DB writes.
  2. **Steward Hook Non-Interference & Cache-Prefix Proof:** Run simulated `context` hook across `opencode`, `devin-native`, and `antigravity-native` turns -> assert `devin-native` / `antigravity-native` `NATIVE_CONSUMED_KEY` hash is `100%` invariant, `event.system[0]` hash is unchanged across 5 turns, `instructions.entry` payload `<= 600` tok, and p95 latency `< 2 ms`.
  3. **Agent `intel.*` + Loud Error Gate:** Execute `intel.overview`, `intel.impact`, `intel.similar` (catching duplicate `estimateTokens` at `src/archive/primitives.ts:51-54` vs `src/changes/model.ts:251-253`!), `intel.drift`, and unknown action `"bogus"` -> assert all cards `<= 800` tok with `[path:L1-L2]` ranges, `0` `ensureSyncedDb` writes during reads, and `"bogus"` throws a typed validation error (no `status` fallback).
  4. **Daemon Single-Writer WAL + `setCustomSQLite` + RRF Stress:** Boot isolated daemon process calling `Database.setCustomSQLite("/opt/homebrew/opt/sqlite/lib/libsqlite3.dylib")` (plus explicit fallback test when disabled) -> run `EffectWorker` writes concurrently with `50` `{ readonly: true }` FTS5+Vector+Graph RRF queries -> assert `0` `SQLITE_BUSY` errors and `< 25 ms` p95 query latency.

---

## 7. Source Ledger

| Source | Verified Ref / Lines | Key Evidence Used |
|---|---|---|
| `hivemind-substrate/tui.tsx` | `:1-373` | Route/slot registration (`session.panel`, `sidebar.content`, `prompt.footer.status`), RPC binding |
| `hivemind-substrate/src/tui/view.tsx` | `:17-45,219-637` | Tab labels, `wrapMode="none"`, PageRank/AST/Mudball/`AST estimate` human display |
| `hivemind-substrate/src/tui/panel.tsx` | `:15-23,104-182,207-376` | Mini mechanical inspector, `p` Prune / `s` Sync / `Enter` Skel |
| `hivemind-substrate/src/tui/sidebar.tsx` | `:33-48,89-206` | `Gate`, `Files 0F 0P 0S`, `Pruned tok`, `Mudball alerts`, `Graph` sidebar rows |
| `hivemind-substrate/src/tui/status.tsx` | `:61-119` | Unwrapped mechanical footer pill string |
| `hivemind-substrate/src/tui/commands.tsx` | `:15-160` | Plumbing-centric slash commands (`/substrate-*`) |
| `hivemind-substrate/src/cli.ts` | `:258,271-514` | Read-write DB open on snapshot build, `ensureCodeGraphIndexed`, `queryMudballAdvisor` |
| `hivemind-substrate/src/plugin.ts` | `:354-448,892-1435,1511-1754` | `ensureSyncedDb` on 10/12 reads, unknown action `status` fallback, unscoped `context` hook |
| `hivemind-substrate/src/honeycomb/pagerank.ts` | `:267-320` | `MudballHotspot` / `MudballFileOutline` contracts |
| `hivemind-substrate/package.json` & `opencode.json` | `package.json:55-78`, `opencode.json:3-24` | `@opencode/plugin@2.0.32`, `@opentui/solid@0.5.17`, dual plugin load |
| Baseline Screenshot | `.planning/screenshots/Screenshot 2026-12-04 at 03.31.20.png` | Live clipped tabs (`Advis`, `Stalen`, `Previ`, `Viewpo`), clipped paths, `[GOD FILE]`, AST dump |
| `../hivemind-steward-oc-devin-dev` (read-only) | `tui.tsx:1-6`, `.planning/SPEC.md:150-360` | `REQ-HM-10` / `REQ-HM-20` / `REQ-HM-21` prohibitions, zero Settings UI |
| `acp-registry@main` | `README.md:1-49`, `{antigravity-acp,devin,opencode}/agent.json` | Official CDN index, CI `authMethods` verification, SHA-256 platform distributions |
| `product-manager` skill | `SKILL.md:19-56`, `agent-harness-domain.md:5-35`, `scope-classification.md:9-34` | 3-persona scoring, 6 context-engineering axes, non-goals, behavior/event invariants |
| Prior Wave 1–2 Research & Wayfinders | `RF-SUB-04..07`, `REDIRECTION-DECISION-MAP.md`, `WF-SUB-12.md` | `session_part` (`87,220` rows), `NATIVE_CONSUMED_KEY`, `setCustomSQLite()`, `FF1/FF2/FF3`, `DEC-01..DEC-06` |
