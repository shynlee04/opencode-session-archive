---
id: UI-SPEC-E3-01
kind: ui-spec
uri: hm://coding-projects/hivemind-substrate/spec/UI-SPEC-E3-01
title: "Hivemind Substrate — OpenCode Desktop Multi-Project Control Center UI Specification (E3)"
status: aligned_to_SPEC-E3-01
epic: E3
supersedes: UI-SPEC-01
date: 2026-12-06
requirements: [REQ-E3-08, REQ-E3-09, REQ-E3-10, REQ-E3-11, REQ-E3-12]
adr_anchors: [ADR-004, ADR-005, ADR-007, ADR-008]
depends_on:
  - SPEC-E3-01
  - ADR-008
---

# Hivemind Substrate — OpenCode Desktop Multi-Project Control Center UI Specification (`UI-SPEC-E3-01`)

> **Subordinate Companion Notice:** This document is a subordinate UX, interaction, and visual design companion to the sole authoritative product specification [`.planning/SPEC.md`](./SPEC.md) (`SPEC-E3-01`) and [`ADR-008`](./architecture/ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md). It introduces **zero competing requirements**; if any detail conflicts, `SPEC-E3-01` and `ADR-008` govern.
>
> **Runtime Target (`Wave 3` / `E3.3`):** OpenCode Desktop GUI (`@opencode/plugin@2.4.4/gui` -> `./gui-experimental` CJS bundle `dist/gui-experimental.cjs`, `solid-js@1.9.17`, `effect@4.1.0` devDep for host-shared `Schema`) plus the `hivemind` CLI binary.

---

## 1. E2 Surface Retirement Notice (`D2`, `D6`)

Epic `E3` Wave 3 (`E33` — `desktop-control-center-autosplit-and-cutover`) retires the entire `E2` TUI and legacy Cockpit stack cleanly on `main` (preserved under local Git ref `archive/e2-baseline` at `e00d212`):

- **OpenTUI Fully Retired:** All `15` OpenTUI files (`tui.tsx` + `14` files in `src/tui/*.tsx`, `4,815` LOC), `"./tui"` package export, `"tui.tsx"` in `package.json` `"files"`, and `@opentui/{core,solid}` peer/devDependencies are deleted in Wave 3.
- **Legacy Cockpit & RPC Retired:** Legacy 5-tab Human Coordination Cockpit (`src/gui.tsx`, `src/gui/*`, `src/control/*`), `cockpitRpcContract` (`src/rpc.ts`), and `"./rpc"` export are deleted in Wave 3.
- **Deleted Anti-Patterns:** No competing right-panel prompt box, no TUI vim hints (`[0-4]`, `[j/k]`, `[a/A/d]`), no hardcoded `Lead · Working` / `"OpenCode"` fallbacks, no untracked noise counted as tracked files, and no `"Open a session first"` dead ends on Home or Draft screens.
- **Post-MVP Standalone Browser Hub:** Explicitly deferred beyond MVP (`D6`); the daemon's authenticated loopback HTTP/SSE API (`127.0.0.1:<port>`) stays clean so a standalone browser Hub served directly by `127.0.0.1:<port>` mounts later with same-origin `fetch`-based Bearer SSE.

---

## 2. Electron Dual-Process Architecture & Daemon Bridge (`oc://renderer` Fix)

OpenCode Desktop renders windows inside an isolated `oc://renderer` origin where renderer code cannot read `~/.hivemind/{daemon.json,token}` or spawn local daemons directly. The `./gui-experimental` bundle therefore splits cleanly across OpenCode's dual-process GUI plugin model (`src/surfaces/gui.tsx` + `src/surfaces/lib/gui/**`):

1. **Dual-Process Entrypoint & Typed IPC Contract:**
   - Export `Plugin.define({ main(ctx), setup(ctx) })` from `src/surfaces/gui.tsx`.
   - Define one typed main-to-window bridge via `@opencode/plugin/gui` `Ipc.define({ id: "hivemind-substrate.daemon", ... })` using host-shared `{ Schema } from "effect"` (`effect@4.1.0` devDep matching OpenCode Desktop's shared module allowlist; zero `effect/*` subpath imports).
2. **Main-Process Daemon Owner (`main(ctx)`):**
   - Load Node builtins exclusively via lazy CJS `require("node:*")` strictly inside `main(ctx)` — **zero top-level `node:*` imports** and **zero dynamic `import(...)`** so window bundle evaluation never touches Node globals.
   - Read `~/.hivemind/daemon.json` and `~/.hivemind/token` (`0600`) to discover the loopback daemon URL and Bearer token.
   - Spawn `hivemind daemon start` when the user invokes `[Start Daemon]` from any global or panel recovery banner.
   - Maintain a **single Node `fetch`-based Bearer SSE stream** (`Authorization: Bearer <token>`, never `EventSource` with URL query tokens) to `http://127.0.0.1:<port>/events` and fan out state snapshots and live invalidation events to all open Desktop windows via `IpcProvider`.
   - **Restart & Port-Rotation Resilience:** On `401 Unauthorized`, network drop, or EOF, re-read `~/.hivemind/{daemon.json,token}` (handling daemon restarts and ephemeral port rotation), reconnect with bounded backoff, and surface truthful `Daemon Off` / `Reconnecting` status until healthy.
   - **Cleanup Budget (`<= 3 s`):** Register `ctx.onCleanup` to abort the SSE `AbortController` and release listeners within `3 s` without killing the background `hivemind` daemon (which serves CLI, MCP, and sibling harnesses independently).
3. **Synchronous Window Setup (`setup(ctx)`) & Honest Web Fallback:**
   - `setup(ctx)` MUST remain strictly synchronous (never `async`; `@opencode/plugin@2.4.4/gui` rejects thenables).
   - When `ctx.desktop !== undefined`, consume `ctx.main(HivemindDaemonIpc)` for state, commands, and live updates.
   - When `ctx.desktop === undefined` (OpenCode Web browser host without an Electron main process), render an honest informational fallback (`Desktop daemon bridge unavailable in Web mode — run hivemind CLI or open OpenCode Desktop`) instead of throwing or hanging on IPC.
4. **Build, Topology & Sandbox Verification Gate:**
   - **Depth-2 Surface Isolation:** `src/surfaces/gui.tsx` is the sole GUI entrypoint; private components, styles, and IPC schemas live under `src/surfaces/lib/gui/**`. Cross-imports between `src/surfaces/lib/gui/**` and `src/surfaces/lib/opencode/**` are mutually forbidden by `.dependency-cruiser.cjs`. `src/surfaces/gui.tsx` and `src/surfaces/lib/gui/**` (`isGuiFile`) MUST NEVER import `bun:sqlite`, `@opentui/*`, or `src/core/crypto.ts` (`src/core/index.ts` is 100% browser-safe).
   - **Compilation & Sandbox Test:** `scripts/build.ts` compiles `src/surfaces/gui.tsx` -> `dist/gui-experimental.cjs` (`format: "cjs"`, `target: "browser"`) using Babel Solid-DOM filter `/[\\/]src[\\/]surfaces[\\/](?:gui\.tsx|lib[\\/]gui[\\/].*\.tsx)$/` against `node_modules/@opencode/plugin/dist/gui/modules.js` and typechecks under `tsconfig.gui.json` (`jsxImportSource: "solid-js"`, DOM `lib`, `0` errors, `0 any`, `0` casts). Automated Wave 3 tests MUST evaluate the built `dist/gui-experimental.cjs` inside a strict window-sandbox `new Function("require", "module", "exports", code)` harness proving zero top-level `node:*` calls during window load.

---

## 3. Preserved UX Invariants & Human-vs-Inspector Sanitization

All five proven Desktop UX invariants carry forward into `UI-SPEC-E3-01`:

1. **OpenCode Desktop CSS Tokens & `?inline` Styling:**
   - Style all views with OpenCode Desktop semantic CSS variables (`--background-base`, `--surface-raised-base`, `--text-base`, `--border-weak-base`, plus host feedback tokens) imported via `?inline` CSS and registered once via `ctx.add(Style, stylesCss)`. Never hardcode raw terminal black surfaces or `@opentui/*` widgets.
2. **Stable `PanelTab` Caching & Explicit Error/Retry Recovery:**
   - Cache stable `PanelTab` instances per mounted session key using `createKeyed` so session switching does not remount scroll state or flicker.
   - Drive async panel/dialog reads through `createLatest` with an explicit error and `[Retry]` banner whenever IPC or daemon queries fail — never rendering fabricated placeholder data or silent empty panes.
3. **`userSelectedTab` Anti-Jump Latch:**
   - Latch `userSelectedTab = true` on any explicit tab click (`1:Hub`, `2:Graph & DB`, `3:Setup & Harnesses`). Live SSE updates MUST NEVER override or reset the operator's chosen tab.
4. **Audit-vs-Test Separation (`actionKind: "test" | "audit"`):**
   - Separate verification actions (`actionKind: "test"`, running real test/typecheck/build commands via `hivemind run` to mint a `VerificationReceipt`) from setup/diagnostic actions (`actionKind: "audit"`, such as `[Run Deterministic Init]`, `[Run Agent Semantic Bootstrap]`, or MCP config checks).
   - An `actionKind: "audit"` run MUST NEVER mint a passing `VerificationReceipt` or flip a project's receipt badge to `Verified @ <sha>`.
5. **Human-vs-Inspector Sanitization Boundary (Resolves `STALE` Contradiction):**
   - **Banned on Human Surfaces:** `1:Hub`, `3:Setup & Harnesses`, `ComposerPill`, Multi-Project Hub Dialog, `TitlebarItem`, and `Slot["window.bottom"]` MUST NEVER render `PageRank`, `[GOD FILE]`, `GOD SYMBOL`, `HIDDEN COUPLING`, `AST estimate`, `FRESH`, `SLICE`, `STALE`, raw `ses_*` IDs, or raw stack traces. All dynamic strings pass through `src/core/index.ts`'s browser-safe human sanitizer (which strips stack traces and banned tokens).
   - **Plain-English Human Copy on `1:Hub`:**
     - `VerificationReceipt` status badge: `PASS` -> **`Verified @ <sha>`** · `STALE` -> **`Outdated`** · `NO_RECEIPT` -> **`No receipt`**.
     - `StalenessVerdict` freshness pill: `VALID` -> **`Up to date`** · `BEHIND_CLEAN` -> **`Behind (clean)`** · `PARTIAL_DRIFT` -> **`Drifted`** · `SUPERSEDED` -> **`Superseded`**.
   - **Raw Inspector Exemption (`2:Graph & DB` Only):** `2:Graph & DB` is a read-only database and graph inspector over `~/.hivemind/control-plane.sqlite` and is explicitly exempt so operators and developers can inspect verbatim canonical enums (`VALID|BEHIND_CLEAN|PARTIAL_DRIFT|SUPERSEDED`, `PASS|STALE|NO_RECEIPT`) and canonical IDs (`prj_*`, `wu_*`, `run_*`, `rcpt_*`).

---

## 4. Global Multi-Project Surfaces (Home, Draft & Active Screens)

Global primitives mount unconditionally on every OpenCode Desktop screen so the Multi-Project Control Center is always reachable without opening a session first:

| Primitive | Placement & Visibility | Live Content & Interactions |
|---|---|---|
| **`TitlebarItem`** | Top Desktop window titlebar (Home, Draft, Active) | Shows live daemon pulse (`Hivemind · N repos · M running`) when connected, or truthful `Hivemind · Daemon Off` when stopped. Clicking opens the Multi-Project Hub Dialog (`ctx.dialogs.open`). |
| **`Slot["window.bottom"]`** | Collapsible bottom status strip (Home, Draft, Active) | Compact pulse bar showing active repository count, running harness count, latest alert count, and a direct `[Start Daemon]` button when offline. Never blocks the composer or forces `"Open a session first"`. |
| **Multi-Project Hub Dialog (`ctx.dialogs.open`)** | Modal opened from `TitlebarItem` or bottom strip | Lists all registered `~/.hivemind/` `Project`s and linked `Worktree`s with current `branch@head_sha`, deduplicated active harness runs, plain-English freshness pills (`Up to date` / `Behind (clean)` / `Drifted` / `Superseded`), plain-English receipt badges (`Verified @ <sha>` / `Outdated` / `No receipt`), `[Open Draft]` (`ctx.layout.draft`), and `[Run Deterministic Init]` (`actionKind: "audit"`). |

---

## 5. Active Session Right Side Panel (`Panel(region: "side", width: 480)`)

Mounted on active sessions via `Panel` (`region: "side"`, default `width: 480`; OpenCode `v2.4.4` supports only `region: "side"`). Renders a sticky header above three focused tabs with zero competing prompt input box:

```text
┌─ [Project Switcher v]  branch@head_sha  ● Daemon  [↻] ───────┐
│  [1:Hub]   [2:Graph & DB]   [3:Setup & Harnesses]            │
├──────────────────────────────────────────────────────────────┤
│  Active tab body (scrollable, responsive flex layout)        │
└──────────────────────────────────────────────────────────────┘
```

### 5.1 Tab `1:Hub` (Default Landing Tab)
1. **Conditional Prerequisite Alert Strip:** Visible only when daemon is offline, repository lacks Stage A init, or MCP wiring is missing; offers direct jump to `3:Setup & Harnesses` or `[Start Daemon]`.
2. **Deduplicated Cross-Harness `ExecutionRun` Tree:** Sorted by `last_active_at DESC`; unifies Steward-bridged runs with underlying Antigravity trajectories via `ForeignRunLink` (never double-counted); displays harness label, role/mode, active model, and plain-English freshness pill (`Up to date` / `Behind (clean)` / `Drifted` / `Superseded`).
3. **Typed `CommitBatch` & Material `WorkingTreeDelta` Card:** Shows recent ordered `CommitBatch`es by sector/module alongside material tracked edits; untracked workspace noise (such as `.claude/skills/...`) is collapsed in a separate expandable disclosure and never added to the material tracked count.
4. **Truthful Receipt Status Strip:** Displays plain-English `VerificationReceipt` badge (`Verified @ <sha>` / `Outdated` / `No receipt`) bound strictly to real `actionKind: "test"` runs.

### 5.2 Tab `2:Graph & DB` (Read-Only Inspector Exemption)
- Live read-only inspector over `~/.hivemind/control-plane.sqlite` (served via `main(ctx)` IPC -> daemon `/api/*`; zero `bun:sqlite` in GUI).
- Displays per-table row counts across the `16` relational tables + `hivemind_fts`, interactive FTS5 search input, and 1–2 hop graph traversal cards displaying verbatim canonical enums (`VALID|BEHIND_CLEAN|PARTIAL_DRIFT|SUPERSEDED`, `PASS|STALE|NO_RECEIPT`) and canonical IDs (`prj_*`, `wu_*`, `run_*`, `rcpt_*`, `ep_*`, `pat_*`, `dec_*`, `retro_*`).

### 5.3 Tab `3:Setup & Harnesses` (Interactive Onboarding & Steward Co-Surface)
- **Live Prerequisite Checklist:** Daemon health (`[Start Daemon]` if stopped), Stage A initialization status, accurate per-harness MCP config check (fixing `~/.config/opencode/opencode.json` JSON/JSONC parsing), and Hybrid ACP Registry status (`ADR-005`: `sha256-verified` / `local-override` / `unpinned-upstream` + `Quarantined Harness` indicator).
- **Stage A Inline Bootstrap (`[Run Deterministic Init]`):** Triggers Stage A deterministic scan via daemon RPC (`actionKind: "audit"`, `< 5 s`) and updates panel state live via SSE.
- **Stage B Live Streaming Session (`[Run Agent Semantic Bootstrap]`):** Spawns and focuses a live streaming OpenCode session (`actionKind: "audit"`) using exact `v2.4.4` SDK signatures:
  1. `server.client.session.create({ location: { directory }, model?, agent? })`
  2. `ctx.tabs.open({ server: server.id, id }, { focus: true })`
  3. `server.client.session.prompt({ sessionID: id, text })`
- **Steward Settings Co-Surface Deep-Link:** Exposes `[Open ACP Harnesses Settings]` calling `ctx.layout.settings("steward-acp-harnesses")` to open Steward's live `SettingsPage`. Substrate MUST NOT register any `SettingsPage` with a `steward-*` ID and MUST NOT register colliding `/acp-harnesses`, `/harnesses`, or `/acp` slash commands.

---

## 6. Steward-Aware `ComposerPill` & Auto-Split Interaction Flow (`D4`)

The center OpenCode/Steward composer remains the sole prompt input surface. `ComposerPill` augments it without duplicating controls:

1. **Truthful Identity & Quiet-When-Clean Default:**
   - Reads the active composer model from `screen.composer.model()` (handling `ComposerModel.modelID` vs `ModelRef.id` explicitly) combined with read-only Steward `kv` bindings from the daemon.
   - Stays visually quiet (`stay` verdict: `Up to date` and healthy context window). Never displays fabricated `Lead · Working` status.
   - Pulses only when the deterministic 4-signal `Auto-Split Decision Engine` (`< 5 ms`, `0` LLM) emits `suggest_split` or `strong_split` (`STALE_RESUMPTION`, `WINDOW_FATIGUE` against the active model's true context limit, `TOPIC_SWITCH`, or `MULTI_SLICE_SPLIT`), summarizing the plain-English reason (e.g. `Drifted: 6 newer commits touched 2 of your files`).
2. **Three Separated SDK-Valid Interactive Split Actions (Default `suggest` Mode):**
   - **`[Send in Fresh Linked Session]` (Direct Submit):**
     1. Captures `draftText = screen.composer.text()`.
     2. Calls `server.client.session.create({ location: { directory }, model?, agent?, metadata })` (required whenever passing `metadata`; `server.data.session.create` omits `metadata`).
     3. Focuses the new tab via `ctx.tabs.open({ server: server.id, id }, { focus: true })`.
     4. Submits the `< 600`-tok `Git Continuity Packet` + `draftText` via `server.client.session.prompt({ sessionID: id, text: packet + draftText })`.
     5. Clears the source composer (`screen.composer.setText("")`) **only after `session.prompt` succeeds** — leaving the source draft untouched on cancel or error, and never calling `screen.composer.attach` on the old routed `screen`.
   - **`[Open Fresh Draft]` (Review Before Sending):**
     - Calls `ctx.layout.draft({ server: server.id, directory, prompt: packet + draftText })` seeded with the `< 600`-tok `Git Continuity Packet` + captured draft text so the operator can edit, switch models, or cancel before sending.
   - **`[Continue Here + Attach Drift Summary]` (Stay in Current Session):**
     - Calls `screen.composer.attach(ComposerNote)` on the currently routed `screen` with a `< 600`-tok plain-English drift note so the current session reconciles cleanly.
   - **`[Switch Harness / Model]` (Wave 3 MVP, `D7-1`):** Invokes `screen.composer.setModel` / `screen.composer.setVariant` on the current screen when the user prefers switching harness/model before sending.

---

## 7. Locked Wave 3 MVP Discovery Shortcuts (`D7-1`) & Optional Polish

Ratified under `decisions.tsv` `#23` (`SPEC.md` §9):

- **Included in Wave 3 (`E33`) MVP:**
  - **Global Command & Keybind:** `Command` (`id: "hivemind-control-center"`, `bind: "mod+shift+h"`, `palette: true`, `slash: { name: "hivemind" }`) opening the Multi-Project Hub Dialog on Home/Draft or toggling `Panel(region: "side")` on Active sessions (never colliding with `/acp-harnesses`, `/harnesses`, or `/acp`).
  - **Session Panel Menu Entrypoint:** `MenuItem` (`menu: "session.panel"`) opening or toggling the side panel cleanly.
  - **`1:Hub` Quick-Action Shortcuts:** Inline buttons `[+ Fresh Session]`, `[Attach Orient Chip]`, `[Run Impacted Tests]` (`actionKind: "test"`), and `[Stage Handoff Packet]` directly beneath the receipt strip.
- **Optional Lightweight Polish (Non-Blocking):**
  - Compact `Slot["session.header"]` toggle badge reflecting active run/attention count.
  - `Panel.mobile` metadata (`{ title: "Hivemind", order: 50, kind: "tab", icon: "status" }`).
