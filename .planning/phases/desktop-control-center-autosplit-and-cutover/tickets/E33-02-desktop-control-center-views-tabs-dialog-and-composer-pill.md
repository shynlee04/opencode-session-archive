---
kind: ticket
id: E33-02
uri: hm://coding-projects/hivemind-substrate/tickets/E33-02
phase: desktop-control-center-autosplit-and-cutover
title: "Desktop Control Center Views (src/surfaces/gui.tsx, 1:Hub, 2:Graph & DB, 3:Setup & Harnesses, Dialog, ComposerPill, D7-1 Shortcuts)"
status: engineering_verified
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [VS-4]
requirements: [REQ-E3-10, REQ-E3-11]
spec_requirements: [REQ-E3-10, REQ-E3-11]
adr_anchors: [ADR-008]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, .planning/UI-SPEC.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: [E33-01]
write_lease: [src/surfaces/gui.tsx, src/surfaces/lib/gui/dialog.tsx, src/surfaces/lib/gui/hub-tab.tsx, src/surfaces/lib/gui/graph-tab.tsx, src/surfaces/lib/gui/setup-tab.tsx, src/surfaces/lib/gui/composer-pill.tsx, test/gui-plugin.test.ts]
file_surface: [src/surfaces/gui.tsx, src/surfaces/lib/gui/dialog.tsx, src/surfaces/lib/gui/hub-tab.tsx, src/surfaces/lib/gui/graph-tab.tsx, src/surfaces/lib/gui/setup-tab.tsx, src/surfaces/lib/gui/composer-pill.tsx, test/gui-plugin.test.ts]
code_anchors: [src/surfaces/gui.tsx, src/surfaces/lib/gui/dialog.tsx, src/surfaces/lib/gui/hub-tab.tsx, src/surfaces/lib/gui/graph-tab.tsx, src/surfaces/lib/gui/setup-tab.tsx, src/surfaces/lib/gui/composer-pill.tsx]
test_anchors: [test/gui-plugin.test.ts]
proves: "bun test test/gui-plugin.test.ts && tsc -p tsconfig.gui.json --noEmit"
validation_grep: "TitlebarItem|window.bottom|userSelectedTab|steward-acp-harnesses|ComposerPill|hivemind-control-center @ src/surfaces/ test/gui-plugin.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW-E3.md, .planning/UI-SPEC.md]
tdd: true
github_issue: null
---

# E33-02: Desktop Control Center Views (`src/surfaces/gui.tsx`, `1:Hub`, `2:Graph & DB`, `3:Setup & Harnesses`, `Dialog`, `ComposerPill`, `D7-1` Shortcuts)

## Requirements / user outcome

- **Requirements:** `REQ-E3-10`, `REQ-E3-11` · **Slices:** `VS-4` ([`.planning/SPEC.md`](../../../SPEC.md), [`.planning/UI-SPEC.md`](../../../UI-SPEC.md))
- **ADRs:** `ADR-008`
- **Outcome:** Implement the truthful OpenCode Desktop Multi-Project Control Center (`src/surfaces/gui.tsx` + Solid components): strictly synchronous `setup(ctx)` (`Web` fallback when `ctx.desktop === undefined`), global `TitlebarItem` + collapsible `Slot["window.bottom"]` + Multi-Project Hub Dialog (`ctx.dialogs.open`, active on Home/Draft/Active with zero `"Open a session first"` traps), `Command` (`id: "hivemind-control-center"`, `bind: "mod+shift+h"`, `slash: { name: "hivemind" }`) & `MenuItem("session.panel")`, 3-tab `Panel(region: "side", width: 480)` (`1:Hub` with plain-English badges + `D7-1` shortcuts, `2:Graph & DB` raw SQLite inspector, `3:Setup & Harnesses` with live streaming Stage B session + `ctx.layout.settings("steward-acp-harnesses")`), and Steward-aware `ComposerPill` with all 3 separated SDK-valid split actions + `[Switch Harness / Model]`.

## Scope / non-goals

- **Included:**
  - `src/surfaces/gui.tsx` (`Plugin.define({ main, setup })`; CSS imported as `import stylesCss from "./lib/gui/styles.css"` without `?inline`; `if (Style !== undefined) ctx.add(Style, stylesCss)`).
  - `src/surfaces/lib/gui/{dialog,hub-tab,graph-tab,setup-tab,composer-pill}.tsx` (`createKeyed`, `createLatest` error+`[Retry]`, `userSelectedTab` anti-jump latch, `actionKind: "test" | "audit"` separation).
  - `test/gui-plugin.test.ts` verifying sync `setup(ctx)`, Web fallback, zero banned telemetry tokens on human surfaces, plain-English `1:Hub` copy vs `2:Graph & DB` raw inspector, zero fabricated `Lead · Working` / `"OpenCode"` defaults, `userSelectedTab` preservation under SSE, Stage B `server.client.session.create({ location: { directory } })` -> `ctx.tabs.open({ server: server.id, id }, { focus: true })` -> `session.prompt`, non-colliding Steward settings deep-link, and all 3 `ComposerPill` split actions (clearing source composer only after `session.prompt` succeeds).
- **Excluded (non-goals):**
  - Modifying `scripts/build.ts` / `package.json` or deleting legacy `tui.tsx` / `src/tui/` / `src/control/` / `src/rpc.ts` (deferred to `E33-03`).
  - Registering any `steward-*` `SettingsPage` or `/acp-harnesses`, `/harnesses`, `/acp` slash commands.

## Blocked by

- `E33-01`

## Owner / write set

- **Owner role:** `executor` (`tdd` red -> green -> refactor)
- **Write lease:** `src/surfaces/gui.tsx`, `src/surfaces/lib/gui/{dialog,hub-tab,graph-tab,setup-tab,composer-pill}.tsx`, `test/gui-plugin.test.ts`
- **Shared-write serialization:** Completes all Desktop Control Center Solid components before `E33-03` bundles `dist/gui-experimental.cjs` and removes legacy OpenTUI/Control/RPC.

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/gui-plugin.test.ts && tsc -p tsconfig.gui.json --noEmit`
- **Failing direction (RED):** Fails if `setup(ctx)` returns a Promise/thenable; if `ctx.desktop === undefined` crashes instead of rendering honest Web fallback; if Home/Draft screens show `"Open a session first"`; if `1:Hub`, `3:Setup & Harnesses`, `ComposerPill`, `TitlebarItem`, `Slot["window.bottom"]`, or Dialog render `PageRank`/`[GOD FILE]`/`AST estimate`/`FRESH`/`SLICE`/`STALE`/raw `ses_*`/stack traces or fabricated `Lead · Working` / `"OpenCode"` defaults; if `actionKind: "audit"` mints a `VerificationReceipt`; if live SSE resets `userSelectedTab`; if `3:Setup & Harnesses` registers a `steward-*` `SettingsPage` or `/acp-harnesses`/`/harnesses`/`/acp` commands instead of `ctx.layout.settings("steward-acp-harnesses")`; if Stage B fails exact `server.client.session.create({ location: { directory } })` -> `ctx.tabs.open(..., { focus: true })` -> `session.prompt` flow; or if `[Send in Fresh Linked Session]` clears source composer on failed/cancelled prompt.
- [x] `REQ-E3-10`: `src/surfaces/gui.tsx` exports sync `setup(ctx)`, handles `ctx.desktop === undefined` Web fallback, mounts global `TitlebarItem` + `Slot["window.bottom"]` + Dialog + `Command("hivemind-control-center", "mod+shift+h", "/hivemind")` + `MenuItem("session.panel")`, and renders `Panel(region: "side", width: 480)` with `createKeyed`, `createLatest` `[Retry]`, `userSelectedTab`, `1:Hub` (`D7-1` shortcuts, plain-English badges, noise collapsed), `2:Graph & DB` (raw SQLite/graph inspector), and `3:Setup & Harnesses` (Stage A + live streaming Stage B + `ctx.layout.settings("steward-acp-harnesses")`).
- [x] `REQ-E3-11`: `composer-pill.tsx` reads real `screen.composer.model()` + Steward `kv`, stays quiet when clean, surfaces `Auto-Split` reasons in plain English, and executes `[Send in Fresh Linked Session]` (recording `supersedes_run_id`, clearing source composer only after `session.prompt` succeeds), `[Open Fresh Draft]` (`ctx.layout.draft`), `[Continue Here + Attach Drift Summary]` (`screen.composer.attach`), and `[Switch Harness / Model]`.
- [x] Verification: `bun test test/gui-plugin.test.ts && tsc -p tsconfig.gui.json --noEmit` passes with `0` errors, `0 any`, `0` casts.

## Runtime / UAT

- **Real journey:** Human lead opens OpenCode Desktop on Home, Draft, or Active session, inspects multi-repo status/graph/setup, runs Stage B semantic init, and executes 1-click Auto-Split session handoffs cleanly.
- **Gate status:** `engineering_verified` (`bun test test/gui-plugin.test.ts test/gui-ipc.test.ts` -> `37 pass, 0 fail`, `384 expect()`; `bun run typecheck` -> `tsc --noEmit && tsc -p tsconfig.gui.json --noEmit` exit `0`; `bun run lint:boundaries` -> `0` violations across `139` modules / `574` dependencies; `node scripts/local-build.mjs list` -> exit `0`).
