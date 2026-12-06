---
id: ADR-011
kind: adr
uri: hm://coding-projects/hivemind-substrate/architecture/ADR-011
title: "Stage-Boundary Auto-Split, Evidence-First Durable Handoff Bundles & Truthful Workstream-First Desktop Mirror"
status: accepted
date: 2026-12-06
epic: E4
supersedes:
  - ADR-008 (Hub layout, 2:Graph & DB primary tab, 4-signal-only Auto-Split, goal-dominated HandoffPacket)
preserves:
  - ADR-004
  - ADR-005
  - ADR-008 (Electron main(ctx) Ipc.define bridge, OpenTUI retirement, Steward co-surface & post-Plan 05 MCP passthrough)
evidence:
  - .planning/research/RF-SUB-11-live-session-forensics-and-e3-premise-failure.md
  - .planning/architecture/PRODUCT-REDESIGN-E4.md
  - .planning/architecture/DOMAIN-MODEL-E4.md
  - .planning/architecture/CODEBASE-DESIGN-E4.md
---

# ADR-011: Stage-Boundary Auto-Split, Evidence-First Durable Handoff Bundles & Truthful Workstream-First Desktop Mirror

- **Status:** `accepted` — Accepted on `2026-12-06` following owner HITL ratification of `D-E4-1..D-E4-8`, pre-`E4.4` Bun ONNX spike confirmation ([`RF-SUB-12`](../research/RF-SUB-12-bun-onnx-embedder-spike.md)), and independent `spec-review` Pass #2 `PASS` ([`SPEC-REVIEW-E4.md`](../reviews/SPEC-REVIEW-E4.md)) on `SPEC-E4-01` & `UI-SPEC-E4-01`. Harmonized with [`ADR-012`](./ADR-012-living-artifact-skills-nested-loops-and-ecosystem-laws.md) and [`ADR-013`](./ADR-013-local-vector-memory-palace-warmup-and-minimal-mcp-surface.md).
- **Date:** 2026-12-06
- **Amends / Partially Supersedes:** [`ADR-008`](./ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md) (replaces the 4-signal-only Auto-Split evaluator, goal-dominated `HandoffPacket` shrink order, flat `1:Hub` run cards, and `2:Graph & DB` primary human tab).
- **Preserves:** [`ADR-008`](./ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md)'s Electron `main(ctx)` `Ipc.define({ id: "hivemind-substrate.daemon" })` security boundary, `tsconfig.gui.json` Solid-DOM isolation, OpenTUI retirement, Steward `steward-acp-harnesses` Settings deep-link, and deferred post-Plan 05 Steward loopback HTTP MCP passthrough (`D5`).

## Context

Live dogfooding of `quiet-engine -> cosmic-rocket` and the 4 Desktop screenshots ([`RF-SUB-11`](../research/RF-SUB-11-live-session-forensics-and-e3-premise-failure.md)) exposed three compounding design failures in `ADR-008`:

1. **Lobotomized & Flattened Split Handoff (`handoff.ts` Shrink-Order + `composer-pill.tsx:360` Markdown Destruction + Zero Attachments):** When `strong_split` created `cosmic-rocket`, `shrinkArraysAndGoal()` placed the user's giant new prompt inside `goal` and popped **every** `verifiedFiles`, `unverifiedFiles`, `blockers`, `pitfalls`, `recentCommits`, and `intentPivotSummary` item down to **`0`** before truncating `goal`. Worse, `composer-pill.tsx:360` then passed the handoff Markdown through `sanitizeHumanText()` (flattening all `\r\n\t` newlines into one giant line and rewriting `ses_*` IDs to `"active session"`) and appended `draftText` a second time, duplicating the 14 KB prompt! Simultaneously, all `3` uploaded screenshots (living in OpenCode `metadata.attachments[]` -> `/private/var/folders/.../opencode/uploads/...`) and all `3` completed subagent audit reports (`90.5 KB`) were omitted — forcing `cosmic-rocket` to re-run duplicate codebase audits from scratch!
2. **Auto-Split Blind to Real Workflow Boundaries:** E3's 4-signal `autosplit.ts` only recognized file-path overlap and token/commit counts. It completely missed the two cleanest real-world split points in SWE loops: (a) **Atomic Commit / Stage Closure (`COMMIT_STAGE_CLOSED`)** when `/atomic-git-commit` closes a verified slice cleanly on `HEAD` (while avoiding mid-burst splitting during multi-commit atomic waves like `calm-comet`'s `11` commits), and (b) **Stage Transition / Zero-Commit Intent Pivot (`STAGE_TRANSITION`, `INTENT_PIVOT`)** such as `research/review -> implement` (`crisp-engine -> calm-comet`) or `uat -> premise-attack redesign` (`quiet-engine T2–T3`).
3. **Developer-Debug, Stale-Bleed & Flat-Card GUI:** `1:Hub` rendered `96` flat identical `antigravity · subagent · subagent` cards (`NormalizedRunRow` discarded `title`, tree hierarchy, files, and commits); `project-routes.ts` computed `worstStalenessVerdict` across finished historical runs (poisoning active `main@73292a4` with `Behind (clean)` in Screenshot 1); `2:Graph & DB` burned half the viewport on `17` raw SQLite table counters (`git_file_event: 1265`, `work_unit: 0`); `sanitize.ts` mislabeled `timeout` / `exit_code = 1` test failures as `"Outdated"`; and `[Run Deterministic Init]`, `[Focus]`, `[Start Daemon]`, and `[Run Impacted Tests]` gave silent, toastless, progress-free clicks.

## Alternatives Considered

1. **Option A — Delete the Desktop GUI Completely (Headless CLI/Daemon Only):** Eliminates GUI maintenance, but leaves multi-project live pulse, 1-click Stage-Boundary `ComposerPill` split + attachment bundling, and visual cross-harness tree inspection unavailable in OpenCode Desktop.
2. **Option B — Keep E3's 3-Tab GUI (`1:Hub`, `2:Graph & DB`, `3:Setup`) and Patch Individual Card Fields:** Fixes the worst bugs, but retains a developer-debug SQLite table screen in human UI and keeps flat run-centric framing instead of Workstream & Stage framing.
3. **Option C — 6-Signal Stage-Boundary Auto-Split + Durable Evidence-First `HandoffBundle` + Slim Workstream-First Desktop Mirror *(Proposed)*:** Makes splits genuinely indispensable by carrying durable attachments & subagent deliverables automatically, and trims the Desktop GUI strictly to a truthful, low-noise mirror of Workstreams, Commits That Tell, honest Receipt Health, and 1-click Setup.

## Decision

1. **Upgrade Auto-Split to a Total 6-Signal Workflow-Boundary & Drift Engine (`src/core/`):**
   - Evaluate 3 **Workflow-Boundary Signals** (`COMMIT_STAGE_CLOSED` guarded by turn-idle + clean tree + passing `full_gate`/`suite_test` + closure commit or new-slice draft so mid-burst atomic commits never prematurely split, `STAGE_TRANSITION`, `INTENT_PIVOT`) alongside 3 **Health/Drift Signals** (`STALE_RESUMPTION` scoped strictly to active run's historical `end_head_sha` + touched paths, `WINDOW_FATIGUE`, `MULTI_SLICE_SPLIT`).
   - Preserve `ADR-008`'s honest OpenCode hook boundary: interactive Desktop defaults to non-intrusive `ComposerPill` (`suggest_split` / `strong_split`, 1-click `[Split + Bundle Handoff]`), while opt-in AFK runs support automated `auto-fork` cleanly between `/atomic-git-commit` / stage closures.
2. **Mandate Durable, Evidence-First `HandoffBundle` Materialization & Verified Host Delivery on Every Split/Handoff:**
   - Materialize `~/.hivemind/projects/<slug>/handoffs/<ho_id>/MANIFEST.md` (`<= 800` tok) + `attachments/` (SHA-256 deduplicated, secret-scanned durable copies rescued from OpenCode `session_message.data.metadata.attachments[]` / `/private/var/folders/.../opencode/uploads/`, Antigravity `brain/<uuid>/.user_uploaded/`, and cited doc refs).
   - **Strict Evidence-First Shrink & Raw Markdown Invariants:** Never budget the user's new draft prompt inside `HandoffBundle` continuity sections, never duplicate `draftText`, and **NEVER** run `sanitizeHumanText()` on agent-bound `MANIFEST.md` (preserving Markdown newlines and real identifiers). Always budget historical evidence first (`Anchor Header`, `Intent Pivot & Rejected-Ideas Spine`, `Completed Subagent Prompt-to-Deliverable Index`, `Landed /atomic-git-commit Batches & Verified/Unverified Paths`, `Auto-Included Attachments`), then append the user's new draft text **once** below the manifest fence.
   - **Verified OpenCode V2.4.4/2.4.5 Host Delivery:**
     - `[Split + Bundle Handoff]` (`session.create` + `session.prompt`) passes durable `file://` attachment URIs natively via `@opencode/schema`'s `PromptInput.Prompt.files` (`FileAttachment[]`) alongside `MANIFEST.md`.
     - `[Open Fresh Draft]` (`ctx.layout.draft({ server, directory, prompt })`) embeds durable attachment paths in `MANIFEST.md` (since `layout.draft` accepts `prompt: string` only).
     - Because `@opencode/plugin/gui`'s `Composer.text()` excludes unsent images currently sitting in the old composer box (`setText("")` keeps them attached to the old composer), surface an explicit note when the user wants to drag an unsent composer image over while automatically carrying `100%` of sent session attachments.
3. **Rebuild the Desktop Control Center Strictly as a Truthful Workstream-First & Git-First Mirror:**
   - **2 Primary Side-Panel Tabs (`1:Workstreams` default, `2:Setup & Harnesses`), demoting `Graph & DB` out of default human UI** (available strictly via CLI `hivemind doctor --db --ecosystem` or an opt-in Diagnostics modal button in Setup).
   - **`1:Workstreams` renders in strict truth order:**
     1. **Repo & Receipt Truth Strip:** `branch@HEAD`, material dirty count (noise collapsed), active-runs-only project staleness (never `Behind (clean)` from finished historical runs), **multi-lane `ReceiptHealth` badge** (`Verified @ <sha>` [success] | `Failed (full gate)` [error] | `Timed out` [error] | `Partial pass (targeted)` [warning] | `Stale (new edits/commits)` [warning] | `No receipt` [neutral]), and exact truthful live count (`N active`, never `1292 running`).
     2. **Active Workstreams, Nested Loops & Collapsible Canonical Trees:** Grouped by `<workstream-slug>` + `DevelopmentStage` / active `WorkflowLoop` gate badge + Multi-Factor `StalenessVerdict` & `ConflictVerdict` (computed against active runs, upstream living artifacts, and precedent loops — never stale finished history) -> expands to show linked `LivingArtifact` chain (`Epic -> Spec -> Ticket <-> GitHub #N`), nested `WorkflowLoop` nodes (`orchestration_pattern`: `/teamwork`, `/boost`, `/swarm`, `/workflow`; `loop_kind`: `tdd`, `debug`, `review_remediate`), `TurnAnchor` pivot arc, collapsible `Depth 0..3` (`D0..D3`) `ExecutionTree` with human titles, real models, and `TaskDispatch` prompt-anchor -> deliverable links -> attributed `/atomic-git-commit` `CommitBatch`es with trailers.
     3. **Actionable Controls with Mandatory UX Feedback:** Every button (`[Init / Refresh Atlas]`, `[Run Impacted Tests]`, `[Split + Bundle Handoff]`, `[Start Daemon]`, `[Wire Harnesses]`, `[Focus]`) MUST bind per-action `busy` spinners, stream/show completion metrics via `ctx.toast.show`, and `[Focus]` MUST open the side panel while staying overridable by active directory switching.
   - **Fix Packaging & Single-Command Onboarding:** Ship a clean Node-or-Bun safe compiled CLI launcher (`bin/hivemind.mjs` or bundled executable), unify `npx hivemind-substrate` / `hivemind setup` / `hivemind setup-skills` into one idempotent setup flow, and install the **4-skill shipped-along workflow pack** (`hivemind-workflow-init`, `hivemind-project-init`, `hivemind-breakdown-and-spec`, `hivemind-loop-and-memory` per [`ADR-012`](./ADR-012-living-artifact-skills-nested-loops-and-ecosystem-laws.md)) into shared `.agents/skills/**` (`~/.agents/skills/**` global or `<project>/.agents/skills/**` project, with optional harness symlinks/bridges across OpenCode, Antigravity, Claude Code, Codex, Cursor, Devin, and Copilot).

## Consequences & Risks

- **Positive:** Eliminates the exact failure mode witnessed across `session-1.json -> session-2.json` (lobotomized handoff + lost screenshots + re-run audits), stops the Desktop GUI from wasting half the screen on flat cards and 17 SQLite counters, and delivers truthful `Pass / Fail / Timeout / Stale` visibility.
- **Risk — Attachment Storage Growth in `~/.hivemind/projects/<slug>/handoffs/`:** Copying user screenshots/files on every split could accumulate disk space over months. *Mitigation:* Content-address attachments by SHA-256 under `~/.hivemind/projects/<slug>/attachments/<sha256>.<ext>` (hardlink/dedupe across handoffs), enforce a per-file size cap (`10 MB`), scan text attachments with the fail-closed secret scrubber, and apply an automatic 30-day LRU prune on unreferenced attachments during `hivemind doctor --gc`.
- **Risk — OpenCode `./gui-experimental` Attachment API Drift & Unsent Composer Drops:** `ctx.layout.draft` accepts `prompt: string` only, and `Composer.text()` cannot inspect unsent image drops before send; future host versions could also evolve `PromptInput.Prompt.files`. *Mitigation:* Always embed durable local attachment paths inside raw-Markdown `MANIFEST.md` so fallback text delivery lets the model `read_file` every preserved screenshot/attachment directly, pass `PromptInput.FileAttachment[]` natively on `session.prompt` when splitting, and warn cleanly about unsent composer drops.
