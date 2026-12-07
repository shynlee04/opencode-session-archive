---
id: UI-SPEC-E4-01
kind: ui-spec
uri: hm://coding-projects/hivemind-substrate/spec/UI-SPEC-E4-01
title: "Hivemind Substrate — Session-Bound Trajectory, Interactive Map Canvas & Clean Setup Desktop Control Center UI Specification (E4 Rev 2.1)"
status: approved
revision: 2.1
epic: E4
supersedes: UI-SPEC-E3-01
date: 2026-12-07
requirements: [REQ-E4-01, REQ-E4-07, REQ-E4-10, REQ-E4-11, REQ-E4-12, REQ-E4-13, REQ-E4-14]
adr_anchors: [ADR-004, ADR-005, ADR-008, ADR-011, ADR-014]
depends_on:
  - SPEC-E4-01
  - ADR-008
  - ADR-011
  - ADR-014
  - RF-SUB-13
---

# Hivemind Substrate — Session-Bound Trajectory, Interactive Map Canvas & Clean Setup UI Specification (`UI-SPEC-E4-01` Rev 2.1)

> **Subordinate Companion Notice:** This document is the subordinate UX, interaction, and visual design companion to the sole authoritative product specification [`.planning/SPEC.md`](./SPEC.md) (`SPEC-E4-01` Rev 2.1, `status: approved`, cleared via [`SPEC-REVIEW-E4-REV2.md`](./reviews/SPEC-REVIEW-E4-REV2.md) Pass #2 `PASS` + authorized [`PLAN-E46-UAT-GAPS.md`](./phases/session-trajectory-canvas-and-ecosystem-truth/PLAN-E46-UAT-GAPS.md)) and accepted [`ADR-014`](./architecture/ADR-014-session-bound-trajectory-canvas-mention-and-ecosystem-truth.md) (`D-14.6..D-14.9`, partially superseding `ADR-011`'s `1:Workstreams` & `2:Setup & Harnesses` layout while preserving `ADR-008` Electron IPC and `ADR-011`'s `ComposerPill` handoff flow). It introduces **zero competing requirements**; if any detail conflicts, `SPEC-E4-01` governs.
>
> **Runtime Target (`E4.6` Rev 2.1):** OpenCode Desktop GUI (`@opencode/plugin@2.4.4/gui` / live `v2.4.5` Desktop host -> `./gui-experimental` CJS bundle `dist/gui-experimental.cjs`, `solid-js@1.9.17`, `effect@4.1.0` devDep for host-shared `Schema`) plus the unified `hivemind` CLI binary.

---

## 1. Paradigm Shift & Hard Exclusions (`RF-SUB-13`, Accepted `ADR-014`)

Live production screenshot forensics on `hivemind-steward-oc-devin-dev` ([`RF-SUB-13`](./research/RF-SUB-13-pure-code-adversarial-and-live-stress-audit.md)) proved that `E4.5`'s `1:Workstreams` sidebar duplicated OpenCode Desktop's left session list while dumping ~10,000 rows of internal agent-memory plumbing onto the human screen (`WORKSTREAMS (101)`, `LIVING ARTIFACT CHAIN (100)` cloned onto every card, raw 412-char `/private/var/folders/...` bash scripts, 4 identical orange stale pills, grey error pills, and permanent yellow banners for uninstalled harnesses).

### Hard Human-Surface Exclusions (MUST NEVER APPEAR in the Side Panel)
OpenCode Desktop and Antigravity IDE **already** provide the left session list, file tree, git diff, and artifact files. The Hivemind Desktop side panel MUST NEVER render:
1. **Living artifact lists or chains** (`LIVING ARTIFACT CHAIN (100)`, `ADR-FORMAT.md`, etc. — those stay agent-internal context in DB/views/MCP!).
2. **Raw code-intelligence walls** (module/symbol lists, contract-token dumps, PageRank, `[GOD FILE]`, `AST estimate`, `FRESH`/`SLICE`/`STALE`).
3. **Raw git commit log walls** (surface only compact, high-level commits linked to the inspected session or node).
4. **Raw shell wrappers or temp paths** (`/private/var/folders/.../g3d.log`, unclamped `cd ... && ...` scripts).
5. **A duplicate flat list of sessions or workstreams** (`WORKSTREAMS (101)`, subagent prompts like `You are a subagent...`, `"what next?"`, or raw `ses_*` IDs as titles).
6. **Permanent false yellow banners for uninstalled harnesses** or `2:Graph & DB` 17-table raw SQLite counters.

---

## 2. Preserved `ADR-008` Electron Dual-Process Boundary & `DaemonIpc` Rev 2.1 (`v2`)

All proven `ADR-008` Electron/Solid-DOM isolation guarantees remain strictly intact:

1. **Dual-Process Entrypoint & Versioned Typed IPC (`src/surfaces/gui.tsx`, `src/surfaces/gui-bridge.ts`, `src/surfaces/lib/gui/ipc-contract.ts`, `ADR-014` `D-14.6`):**
   - Export `Plugin.define({ main(ctx), setup(ctx) })` from `src/surfaces/gui.tsx` using **`Ipc.define({ id: "hivemind-substrate.daemon.v2", ... })`** (versioned `.v2` suffix prevents OpenCode Desktop `v2.4.5`'s `IpcClient` hot-reload cache from decoding Rev 2 payloads against stale pre-Rev-2 Effect `Schema` objects while satisfying `id.startsWith("hivemind-substrate.")` ownership) and host-shared `{ Schema } from "effect"` (`effect@4.1.0` devDep; zero `effect/*` subpath imports). All `13` method inputs, outputs, state, and events MUST pass real Effect 4 `Schema` round-trip validation in `test/gui-ipc.test.ts` and verifier Drive A.
   - **Rev 2.1 `DaemonIpc` Methods — Exact 13 Live Methods, Zero Orphans (Every Method Has an Explicit UI Caller):**
     - **Deleted (3 Obsolete IPC Methods Removed):** `queryGraph`, `evaluateAutoSplit`, AND `getOrientChip` (superseded by native `TrajectoryMentionChip` `@ Mention` + `1:Trajectory`!).
     - **Added (3 New Methods):**
       1. `getSessionTrajectory` (`{ projectId?: string | null, sessionId: string, directory: string }` -> `SessionTrajectoryResponse` `< 50 KB`; callers: `1:Trajectory`, `2:Map`, `ComposerPill`): resolves native OpenCode + Steward `foreign_run_link`, returning compact header + one status badge, ordered `turns[]`, nested `loops[]`, nested `subagents[]` (input/output backed zero-DDL by `turn_anchor(run_id = child_run_id, turn_seq = 1)` with `deliverable_card_path`/`hivemind_fts` fallback, files, commits), and `relatedRuns[]` (`edited_same_files | foreign_bridge | shared_artifact | same_branch`). Whenever `sessionId` is empty, brand-new (0 turns), or unobserved in `execution_run`, the daemon endpoint MUST return **`HTTP 200`** `{ ok: true, state: "blank", project_id, session_id, trajectory: null, pulse, recent_sessions, canvas }` (never `404`; `404` reserved strictly for unknown `projectId`).
       2. `getRecentHumanSessions` (`{ projectId?: string | null, directory?: string | null, query?: string, branch?: string, moduleId?: string, stage?: string, status?: string, harness?: string, limit?: number }` — `directory` optional matching `main-bridge.ts` runtime handling -> 4-layer categorized top-level human sessions strictly excluding subagent/prompt noise; callers: `1:Trajectory` blank-session searchable 4-layer picker & `2:Map` blank-session live filtering).
       3. `prefetchModels` (`{}` -> triggers `POST /api/models/prefetch`, executes upgrade re-queue `UPDATE memory_chunk SET embed_status = 'pending' WHERE embed_model IS NULL OR embed_model != ?`, and reports embedder progress/availability; caller: `3:Setup` `[Prefetch Models]`).
     - **Retained (10 Live Methods, Zero Orphans):**
       4. `getHub` (accepts `{ projectId?: string | null, directory?: string | null, openDirectories?: readonly string[] } | string | null | undefined` — additive `openDirectories` forwards live OpenCode sidebar projects from `ctx.servers.get(id)?.data.project.list()` and `ctx.sessions.*` for passive out-of-repo registration; slimmed output to `projects`, `project`, `worktrees`, `material_deltas`, `patterns`, `active_staleness`, `receipt_health`, `active_count`, `closeout_gate`, `setup` — dropping unrendered `work_units`/`notes`/`modules`/`docs` bloat; callers: `gui.tsx` single shared hub resource -> `ComposerPill`, `MultiProjectHubDialog`, header pulse).
       5. `getSetupReadiness` (local embedder status, installed vs uninstalled harness split, global wiring truth; caller: `3:Setup` resource).
       6. `runStageAInit` (auto-starts/recycles daemon if stopped before calling `/api/projects/:id/init`, resolves enclosing Git roots cleanly for nested subfolders while surfacing actionable copy on `NotAGitRepoError`; callers: `MultiProjectHubDialog` `[Add Repository Folder]` / `[Refresh Atlas]` & `3:Setup` `[Refresh Atlas]`).
       7. `runImpactedTests` (caller: `1:Trajectory` compact verification status pill/button `[Run Checks]`, rendered when a test command is discovered and checks are missing/outdated/failed, displaying bounded error summary on failure).
       8. `stageHandoffPacket` (zero HTTP 500 on 0-workstream repos; caller: `ComposerPill` `[Split + Bundle Handoff]`).
       9. `reassignWorkstream` (caller: `1:Trajectory` compact session header whenever `activeSession.assignment_state === "ambiguous"`, preserving `S8`'s 1-click GUI reassign).
       10. `installSkills` (caller: `3:Setup` `[Install 4 Skills (Global)]` / opt-in project).
       11. `wireHarnesses` (`--global` default matching `/api/setup`; caller: `3:Setup` `[Wire Harnesses (Global)]` / opt-in project).
       12. `getEcosystemDiagnostics` (caller: `3:Setup` collapsed `[▸] Health Diagnostics (Doctor)` drawer).
       13. `startDaemon` (recycles stale `api_version < 2` daemons cleanly & spawns via validated `opencode.json(c)` package root + direct `bunAbs`; callers: `TitlebarItem`, `Slot["window.bottom"]`, `MultiProjectHubDialog`, `3:Setup` `[Start Daemon]`).
     *(Internal main-process `refreshCounts()` remains a private `main-bridge.ts` helper updating `DaemonBridgeState`, not an exposed IPC method.)*
2. **Main-Process Owner (`main(ctx)`, `ADR-014` `D-14.7`, `D-14.8`):**
   - Lazy CJS `require("node:*")` strictly inside `main(ctx)` (`src/surfaces/lib/gui/main-bridge.ts`) within `["node:child_process", "node:fs", "node:os", "node:path"]` — zero top-level `node:*` imports, zero dynamic `import(...)`.
   - `launcher.ts` resolves validated `hivemind-substrate` package roots from `~/.config/opencode/opencode.json{,c}` (and `XDG_CONFIG_HOME`, strict `realpathSync` + `package.json` `name === "hivemind-substrate"`, zero `launcher.json` regression) when Electron's 3-arg sandbox leaves `moduleDir === undefined`, expands `trustedBunDirs` (`~/.bun/bin`, `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, `~/.mise/shims`, `~/.asdf/shims`, `~/.volta/bin` — mirrored in `bin/hivemind.mjs`), invokes packaged CLI scripts directly via `bunAbs` (`["run", ...]`), and captures SIGPIPE-safe bounded scrubbed stderr (`<= 4 KB`, optional `SpawnedProcessLike.stderr`) on early exit.
   - Verifies `api_version >= 2` on `GET /health` (recycling stale pre-Rev-2 daemons once via fail-closed `isVerifiedHivemindDaemonPidForSignal(pid)` in pure-DI `src/surfaces/lib/gui/daemon-lifecycle.ts`, keeping `main-bridge.ts < 800` LOC), attempts one non-blocking daemon auto-start on boot (`autoStartOnBoot?: boolean`, default `true` unless `HIVEMIND_NO_AUTOSTART === "1"` or `disposed`), uses a `10_000 ms` start timeout, and passively registers valid Git directories forwarded in `getHub({ openDirectories })` (honoring `allowAutoRegisterPrefixes` for isolated tests).
   - Maintains one Node `fetch`-based Bearer SSE stream (`Authorization: Bearer <token>`) to `http://127.0.0.1:<port>/events`; `gui.tsx` subscribes via **one deduplicated reactive resource** per `(session.id, directory, refreshTick)` (eliminating the `4×` `/hub` fetch storm!).
3. **Synchronous Window Setup (`setup(ctx)`), Build & Sandbox Invariants:**
   - `setup(ctx)` stays strictly synchronous, binds directly to `PanelProps.session: MountedSession` (`session.id`, `session.key`, `session.directory`, `session.server`, `session.background`) and `PanelProps.screen: SessionScreen` (`screen.composer`), and degrades honestly in Web mode (`ctx.desktop === undefined`).
   - Dedicated `tsconfig.gui.json` (`jsxImportSource: "solid-js"`, DOM `lib`, `0` errors); `dist/gui-experimental.cjs` (`format: "cjs"`, `target: "browser"`) passes strict `new Function(...)` window-sandbox eval with zero third-party graph-library bloat.
   - Styled exclusively with OpenCode Desktop semantic CSS tokens via `?inline` (`styles.css`), `createKeyed` per-session state stability (`session.key`), `createLatest` error/retry recovery, and `userSelectedTab` anti-jump latch.

---

## 3. Global Surfaces & 3-Tab Active-Session Side Panel (`Panel(region: "side", width: 480)`)

### 3.1 Global Multi-Project Surfaces (Home, Draft, Active) & Degraded State Matrix (`ADR-014` `D-14.8`, `D-14.9`)
- **`TitlebarItem` & `Slot["window.bottom"]`:** Show truthful live pulse (`Hivemind · N repos · M active`, counting real live/waiting sessions and excluding dotfiles/temp dirs from attention noise) or `Daemon Off` with `[Start Daemon]` (`busy` + toast). Collapsing `Slot["window.bottom"]` compacts it cleanly rather than keeping a full-height placeholder bar.
- **Multi-Project Hub Dialog (`ctx.dialogs.open`) & Live Sidebar Project Discovery:**
  - Lists registered `~/.hivemind/` repositories (`branch@head_sha`, truthful active count, single clean status pill, `[Open Draft]`, `[Refresh Atlas]`, `[Focus]`), and forwards live OpenCode sidebar projects (`ctx.servers.get(id)?.data.project.list()` `.canonical` & `.sandboxes` plus `ctx.sessions.*` directories) via `getHub({ openDirectories })` so active OpenCode Git projects auto-register out-of-repo without manual ceremony.
  - **Degraded Stopped-Daemon & Error State Matrix (Zero False Empty Lists or Hidden Actions):**
    | Dialog / Setup State | Required Visual Truth | Actionable Recovery Controls | Explicitly Forbidden |
    |---|---|---|---|
    | **Daemon Stopped** | Calm stopped banner (`Hivemind daemon is currently stopped. Start it or pick a Git repository folder to launch automatically.`) | `[Start Daemon]` AND always-visible **`[Add Repository Folder]`** (clicking auto-starts daemon before calling `runStageAInit`) | Rendering false `Registered Repositories (0)` / `"No repositories registered yet"`, or hiding `Add Repository Folder` while referencing it in copy |
    | **Hub / IPC Error** | Scrubbed error banner with exact cause (`[Retry]` + `[Start Daemon]` when connection/stale failure) | `[Retry]`, `[Start Daemon]`, **`[Add Repository Folder]`** | Rendering false `Registered Repositories (0)` under an active error banner |
    | **Non-Git Folder Selected** | Inline scrubbed notice/toast explaining `"Selected folder is not inside a Git repository. Choose a Git repository folder or subfolder."` (`NotAGitRepoError`) | Keep dialog open so user can pick another folder; nested subfolders inside a Git repo auto-resolve to enclosing Git root | Generic opaque failure or silent swallow |
    | **Daemon Running + 0 Repos** | Honest `Registered Repositories (0)` empty state after live `openDirectories` discovery completes | **`[Add Repository Folder]`** + `hivemind init` hint | Blocking forever on initial load |
    | **`3:Setup` Partial / Degraded Payload** | Defensive guards on `installed_harnesses` / `uninstalled_harnesses` / `harnesses`, `acp_registry?.entries`, `acp_registry?.quarantined_count`, and `skillsPack()?.skills` (optional chaining + `Array.isArray` fallback) | Clean error banner + `[Retry]` + `[Start Daemon]` | Uncaught `TypeError: Cannot read properties of undefined (reading 'length')` |
- **Global Command & Menu:** `Command` (`id: "hivemind-control-center"`, `bind: "mod+shift+h"`, `suggested: true`, `slash: { name: "hivemind" }`) and `MenuItem` (`menu: "session.panel"`).

### 3.2 Three-Tab Side Panel Header & Navigation

```text
┌─ [Project Switcher v]  branch@shortSha  ● Daemon  [↻] ───────┐
│  [1:Trajectory]     [2:Map]     [3:Setup]                    │
├──────────────────────────────────────────────────────────────┤
│  Active tab body (bound reactively to MountedSession.id)     │
└──────────────────────────────────────────────────────────────┘
```

### 3.3 Tab `1:Trajectory` (Default — Active-Session-Bound!)
As the human clicks ANY session in OpenCode's left sidebar (`MountedSession.id`), `1:Trajectory` immediately loads **that parent session's live `SessionTrajectory`** (resolving native OpenCode runs AND Steward-bridged Antigravity/Devin runs via `foreign_run_link`):

1. **Compact High-Level Header (Zero Visual Spam):**
   - Session title (never raw UUID/subagent prompt), `branch@shortSha`, harness + actual executed `model_ref`, start time + human duration (epoch-clamped — never 25.9 years!), **`@ Mention`** button for the whole session, and **ONE** clean high-level status badge:
     - Tone mapping strictly handles both single and combined verdicts (e.g., `"Precedent invalidated · Conflict: ..."` renders `error` red, NEVER neutral grey!).
     - Latest-per-scope `ReceiptHealth` only — zero 4× duplicate orange stale pills and zero raw bash scripts!
   - **Conditional Ambiguous Workstream Reassign (`S8`, wires `DaemonIpc.reassignWorkstream`):** Whenever `activeSession.assignment_state === "ambiguous"`, render a compact inline reassign selector (`candidate_workstream_ids_json`, max-2 candidates) directly in the session header so the human resolves ambiguity in 1 click (`busy` + toast).
   - **Conditional Verification Action (`wires DaemonIpc.runImpactedTests`):** Render a compact **`[Run Checks]`** button alongside the verification status pill whenever a project test command is discovered and checks are missing, outdated, or failed — running `DaemonIpc.runImpactedTests` (`busy` + toast) and showing a bounded sanitized error summary on failure.
2. **Default-Collapsed Hierarchical Progressive Disclosure Timeline (Following Skeleton & Branches):**
   - **Turn Nodes (Default Collapsed):**
     - Collapsed row: `[▸] T<seq> · <time / duration> · <prompt headline> · <agent/harness> · <loop kind/status> · <commits/files/subagents counts>` + **`[@ Mention]`**.
     - Clicking **Expand** reveals:
       - **Input Prompt** (clean distilled prompt text, newline-preserving via `sanitizeHumanMarkdown()` where appropriate; `sanitizeHumanText` NEVER flattens markdown or mutates `interface ` -> `type `).
       - **Tasks & Nested `WorkflowLoop`s** (compact loop kind, orchestration pattern, and gate outcome).
       - **Assistant Output Summary** (real distilled outcome summary from `opencode-db` / `antigravity-protobuf`).
       - **Nested Subagent Runs (Each Default Collapsed):**
         - Collapsed row: `[▸] <role> · <harness/model> · <duration> · <status>` + **`[@ Mention]`**.
         - Clicking **Expand** reveals: subagent's **Input Prompt** and **Output Summary** (backed zero-DDL by `turn_anchor(run_id = child_run_id, turn_seq = 1)` with `deliverable_card_path` / `hivemind_fts` fallback), touched files (compact path chips), and linked commit SHA(s).
       - **Linked Commits & Files** (compact high-level summary only — zero raw diff walls).
3. **Related Cross-Harness / Cross-Session Activity (Default Collapsed Section):**
   - Collapsed header: `[▸] Related Cross-Harness Activity (<N>)`
   - Expanding surfaces related runs across Antigravity, Devin, Claude Code, Cursor, Codex, T3, or other OpenCode sessions that share **edited files** (`edited same files`), **foreign bridge** (`foreign bridge`), **shared artifacts/tickets** (`shared artifact`), or **same branch/lineage** (`same branch`). Each row shows harness badge, title, edge label, timing, **`[@ Mention]`**, and **`[Open Session]`** (when backed by an OpenCode session).
4. **Fresh Blank Session Experience (0 Turns Yet):**
   - Shows a calm, minimal **Repo / Branch / Verification Status Pulse** (1 compact strip) followed by a searchable, **4-layer categorized Recent Human Sessions** picker:
     - Search input + quick facet pills across the 4 layers (**Repo/Branch**, **Module/Scope**, **Stage/Frame**, **Verification Status**).
     - Lists **top-level human sessions ONLY** (never subagent prompts like `You are a subagent...` or `"what next?"`!).
     - Expanding any past session reveals its high-level turn/subagent summary and commits; clicking **`[@ Mention]`** cites that session directly into the new blank chat composer so the AI agent immediately pulls the connected ecosystem!

### 3.4 Tab `2:Map` (Interactive Visual Trajectory & Cross-Harness Relationship Canvas)
- **Browser-Safe Interactive SVG/HTML Node-Graph Canvas** (`src/surfaces/lib/gui/canvas-tab.tsx` powered by pure layout coordinates from `src/core/lib/trajectory.ts`, zero third-party graph libraries):
  - Anchored on the **currently selected session** (`MountedSession.id`), or on the **repo skeleton + top recent human sessions** when on a fresh blank session.
  - **Controls:** Pointer drag-to-pan, wheel & `[+]`/`[-]` zoom, `[Fit]` view reset, `[Collapse All]`/`[Expand Active]` toggles.
  - **Visual Nodes & Labeled Edges:**
    - `Parent Session` -> `Skeleton / Branches / Turn Nodes` (default collapsed with `+N` expand badges) -> `Spawned Subagents` (harness-badged) -> `Related Cross-Harness Sessions/Runs` (e.g. Antigravity runs editing the same files/artifacts) connected by labeled edges (`edited same files`, `foreign bridge`, `shared artifact`, `same branch`).
  - **Docked Node Inspector (Opens on Node Click):**
    - Displays node type/harness/model, exact timeline (`started_at`, `ended_at`, `duration_ms`), **Input & Output Messages**, touched files & linked commit SHAs, incoming/outgoing relationship edges, **`[Expand / Collapse Children]`**, **`[@ Mention in Chat]`**, and **`[Open Session]`** (`ctx.tabs.open({ server: session.server.id, id: opencodeSessionId }, { focus: true })` when backed by an OpenCode session).

### 3.5 Tab `3:Setup` (Clean Setup & Harnesses)
- **Daemon & Indexing Health:** Live daemon status (`running | reconnecting | stopped | error`), `[Start Daemon]`, `[Refresh Atlas]` (`busy` + toast), and bounded live daemon health.
- **Installed / Detected Harnesses Only:** Primary list displays ONLY harnesses actually installed/detected on this machine (OpenCode, Antigravity, Claude Code, Cursor, Codex, T3, etc.) with accurate global wiring badges matching `GET /api/setup` 1:1. Uninstalled harnesses are tucked inside a default-collapsed **`[▸] Other Harnesses (<N>)`** drawer — **zero permanent false yellow warnings**!
- **Global-Default Wiring (`0` Git Repo Pollution):** `[Wire Harnesses (Global)]` and `[Install 4 Skills (Global)]` default strictly to `--global` (`~/.agents/skills/**` + global harness configs), matching `/api/setup` readiness checks immediately without dropping untracked files into the active Git repo. Optional project-scoped wiring stays explicitly labeled and opt-in.
- **Local Vector Embedder Status & `[Prefetch Models]`:** Displays active embedder tier (`onnx:all-MiniLM-L6-v2-int8`, `ollama:<model>`, or local semantic fallback), embedded chunk count (`with_vec / total_chunks`), and a 1-click **`[Prefetch Models]`** button (`DaemonIpc.prefetchModels` -> `POST /api/models/prefetch`, `busy` + toast).
- **Collapsed Utility Drawers & Steward Deep-Link:**
  - Default-collapsed **`[▸] ACP Agent Catalog (<N>)`** (preserving `ADR-005` `sha256-verified | local-override | unpinned-upstream` & `Quarantined Harness` visibility without bloating the screen).
  - Default-collapsed **`[▸] Health Diagnostics (Doctor)`** displaying plain-English user-friendly health checks (daemon liveness, global wiring, local vectors, DB integrity, orphan cleanup) — never raw `EQL-1..5` developer counters on initial load.
  - Steward co-surface deep-link (`ADR-004` / `ADR-008`): `[Open ACP Harnesses Settings]` -> `ctx.layout.settings("steward-acp-harnesses")`.

---

## 4. Universal Click-to-`@ Mention` (`TrajectoryMentionChip` -> Native `ComposerNote`)

Verified against `node_modules/@opencode/plugin/dist/gui/host-apis.d.ts` (`ComposerNote` + `Composer.attach` + `Composer.focus`):

- Clicking **`@ Mention`** on ANY node (session header, turn, loop, subagent dispatch, related cross-harness run, blank-session recent picker item, or `2:Map` canvas node/inspector) invokes:
  ```ts
  screen.composer.attach({
    type: "note",
    origin: ctx.id,
    commentID: `hm-mention-${node.kind}-${node.id}`,
    label: node.chipLabel,        // e.g. "@Antigravity · auth fix (T3)"
    title: node.title,
    subtitle: node.subtitle,      // e.g. "main@057f190 · antigravity · 4 files"
    icon: node.icon,              // valid AppIconName: "sessions-stack" | "branch" | "task" | "link"
    subject: node.rawAnchorBlock, // multi-line structured anchor (NEVER passed through sanitizeHumanText!)
    comment: "",
  })
  screen.composer.focus()
  ```
- **Structured Anchor Format (`subject`, preserving newlines):** Includes canonical session/run/turn/subagent reference, harness & model, branch@SHA, touched files & commit SHAs, relationship edge (if related cross-harness run), and distilled prompt/outcome summary (`<= 250` tok).
- **Steward Provider Continuity Guarantee:** OpenCode delivers attached `ComposerNote` parts verbatim inside the user message across **every** provider — including **`STEWARD_OWNED_PROVIDERS` (Antigravity, Devin, Claude-ACP, Cursor)** — without mutating `event.messages` or `event.system[0]` and without touching sibling Steward code!

---

## 5. `ComposerPill` Raw-Markdown `HandoffBundle` & `FileAttachment[]` Flow (Preserved from `ADR-011`)

The center OpenCode/Steward composer remains the sole prompt input surface:

1. **Explicit Data Binding (`SessionTrajectory` + Slim `/hub`):** `ComposerPill` binds explicitly to the active **`SessionTrajectory`** (active run, turns, loops, subagents, commits, workstream, foreign bridge from `DaemonIpc.getSessionTrajectory`) **plus** slim **`/hub`** (`project`, `worktrees`, `material_deltas`, `patterns`, `active_staleness`, `receipt_health`, `active_count`, `closeout_gate`, `setup` from `DaemonIpc.getHub`) — never depending on removed `/hub` bloat arrays (`work_units`, `notes`, `modules`, `docs`)!
2. **Quiet-When-Clean Default & 6-Signal Pulse:** Reads `screen.composer.model()` + Steward `kv` identity + `SessionTrajectory` + `hub.active_staleness`; stays quiet on `stay` and pulses on `suggest_split` or `strong_split` (`COMMIT_STAGE_CLOSED`, `STAGE_TRANSITION`, `INTENT_PIVOT`, `STALE_RESUMPTION`, `WINDOW_FATIGUE`, `MULTI_SLICE_SPLIT`) with plain-English rationale.
3. **Unsent-Composer-Image Notice:** Displays the inline notice that sent session attachments auto-bundle while unsent images sitting in the source composer box should be dragged over if attached prior to send.
4. **Separated SDK-Valid Actions (`busy` + Toast Feedback):**
   - **`[Split + Bundle Handoff]`:** Captures `draftText = screen.composer.text()`, requests raw-Markdown `HandoffBundle` (never HTTP 500 on 0-workstream repos, never flattened by `sanitizeHumanText()`, never duplicating `draftText`), verifies attachment existence (`existsSync` + `isFile()`) and OpenCode supported MIME types (`image/*`, `application/pdf`, `text/plain`), creates & focuses native session, submits via `session.prompt({ sessionID, text: manifestMarkdown + "\n\n" + draftText, files: filteredFileAttachments })`, and clears source composer only after `session.prompt` succeeds.
   - **`[Open Fresh Draft]`:** Calls `ctx.layout.draft({ server: server.id, directory, prompt: manifestMarkdown + "\n\n" + draftText })`.
   - **`[Continue Here + Attach Drift Summary]` (`composer-pill.tsx` `handleContinueHereAttach`):** Calls `screen.composer.attach(ComposerNote)` using newline-preserving **`sanitizeHumanMarkdown()`** (NEVER `sanitizeHumanText()`!).
   - **`[Switch Harness / Model]`:** Invokes `screen.composer.setModel` / `screen.composer.setVariant`.
