---
kind: uat
phase: human-coordination-cockpit-and-nl-steering
engineering: ENGINEERING_VERIFIED
acceptance: UAT_PENDING
candidate: cadbfac
snapshot: .local-builds/c566808fba1cf0b165c97ba270142984d593531861fd6a523ceac5b96104145b
updated: 2026-12-04T12:52:00+07:00
---

# UAT: Phase E2.1 — Human Coordination Cockpit and NL Steering

## Engineering evidence

| Check | Command | Result |
|---|---|---|
| Cockpit control & live v2.4.4 gate | `bun test test/cockpit-control.test.ts` | `13 pass, 0 fail` (isolated `opencode serve v2.4.4` dispatch verified) |
| OpenTUI 0.9.12 frame & keymap suite | `bun test test/tui-rpc.test.ts test/tui-cli.test.ts` | `19 pass, 0 fail, 838 expect()` (`100x32` & `120x36` `nativeSceneVerify: true`) |
| Structural boundaries & LOC | `bun test test/boundaries.test.ts` | `25 pass, 0 fail` (0 `bun:sqlite` in TUI/control, all `< 600` LOC) |
| Full repo suite & build | `bun run test && bun run typecheck && bun run build` | `266 pass, 1 skip, 0 fail`, `tsc` exit `0`, `dist/session-archive.ts` clean |
| Build snapshot | `node scripts/local-build.mjs build` | `.local-builds/c566808fba1cf0b165c97ba270142984d593531861fd6a523ceac5b96104145b` |

## How to start

Load snapshot `.local-builds/c566808fba1cf0b165c97ba270142984d593531861fd6a523ceac5b96104145b` in OpenCode V2 (`>= 100x32` terminal) and open `/substrate` (`ctrl+shift+s`) or the session panel (`ctrl+alt+s`).

## Tests

### 1. Zero-leak 4-tab layout, 4-row sidebar, and footer pill (REQ-CTL-05)

do: Open `/substrate` at `100x32` and cycle tabs `1`..`4` (`1:Agents`, `2:Timeline`, `3:Actions`, `4:Harnesses`) while checking the session sidebar and footer pill.
expect: All 4 tabs render unclipped, sidebar shows 4 plain-English rows (`Lead & Harnesses`, `Current Goal`, `Attention Needed`, `Latest Outcome`), footer pill stays `<= 65` chars, and zero mechanical terms (`PageRank`, `GOD FILE`, `AST estimate`, `FRESH`/`SLICE`/`STALE`, `interface `, opaque `ses_`) appear.
result: pending

### 2. Honest outcomes, approvals, and non-blocking impacted tests (REQ-CTL-05, REQ-CTL-06)

do: Inspect `1:Agents` after a failing child run, open `3:Actions` to approve/deny a pending permission (`a`/`A`/`d`), and trigger impacted tests (`y`, optionally cancelling mid-run with `x`).
expect: Failing children render `Claimed done — check failed (exit N)` instead of `Verified pass`, permissions dispatch via `permission.reply`, and `[y]` runs asynchronously without freezing UI keys.
result: pending

### 3. Dynamic NL steering and host key isolation (REQ-CTL-06)

do: Press `p` or `/` to type `"do the thing"` (ambiguous) and a live agent directive; then open OpenCode's Command Palette or composer and type `a`, `h`, `p`, `1`.
expect: Ambiguous input prompts for clarification without silent execution; live directives resolve dynamically; host dialogs/composer receive all keystrokes with zero key hijacking from `CockpitView` or `SubstratePanel`.
result: pending

## Manual-only

- Visual ergonomics inside live terminal emulators with native OpenCode V2 `@opentui/keymap` integration.

## Dogfooding

- Live OpenCode V2 sessions using `/substrate`, session panel, sidebar, and footer pill on daily development workflows.

## Summary

total: 3 · pass: 0 · issue: 0 · pending: 3 · skipped: 0 · blocked: 0

## Gaps
