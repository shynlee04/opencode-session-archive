---
id: UAT-E3-3
kind: uat
uri: hm://coding-projects/hivemind-substrate/phases/desktop-control-center-autosplit-and-cutover/UAT
title: "Wave 3 (E3.3) UAT: OpenCode Desktop Control Center, Auto-Split, Legacy Cutover & R5 Wiring"
phase: desktop-control-center-autosplit-and-cutover
status: ENGINEERING_VERIFIED
uat_status: UAT_PENDING
engineering: ENGINEERING_VERIFIED
acceptance: UAT_PENDING   # UAT_PENDING | PARTIAL | DONE (owner only)
candidate: e92d042725a9e015a1cde1bd7456b9082f7b9a4c
snapshot: .local-builds/42ad5d6d9db9e90855c8c56e27489ced89eb6f52a5bcdd5a10abb0a77f5f2f39
updated: 2026-12-06T04:01:00Z
---

# UAT: Wave 3 (`E3.3` / `VS-4`) — `desktop-control-center-autosplit-and-cutover`

- **Engineering Status:** `ENGINEERING_VERIFIED`
- **Owner Acceptance:** `UAT_PENDING` (only human acceptance marks `DONE`)
- **Spec Coverage:** `REQ-E3-08`, `REQ-E3-09`, `REQ-E3-10`, `REQ-E3-11`, `REQ-E3-12` (+ `R5` global-user wiring)
- **Tickets:** `E33-01`, `E33-02`, `E33-03`, `PLAN-E33-STAB-01`
- **Snapshot:** `.local-builds/42ad5d6d9db9e90855c8c56e27489ced89eb6f52a5bcdd5a10abb0a77f5f2f39` (`dist/session-archive.ts` `53,551` B + `dist/gui-experimental.cjs` `217,457` B)

## Engineering evidence

| Check | Command | Result |
|---|---|---|
| Full canonical gate | `bun run prepublishOnly` | Exit `0` (`typecheck` incl. `tsconfig.gui.json` with `"types": []`: `0` errors; `lint:boundaries` `ACTIVE_WAVE=3`: `0` violations across `132` modules / `598` deps; `build`: `dist/session-archive.ts` `53,553` B + `dist/gui-experimental.cjs` `217,495` B; `test`: **`169 pass, 1 skip, 0 fail`**, `2,922` expects across `14` files including unmocked `test/e2e-control-plane.test.ts`) |
| Full test + prototypes | `bun run test:all` | Exit `0` (`185 pass, 1 skip, 0 fail`, `4,039` expects across `16` files; `prototype/` `16 pass, 0 fail`) |
| Live host DB read-only drive | `ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts` | Exit `0` (`1 pass, 0 fail`, `3,156` expects in `2.53s`; **`0` `-shm`/`-wal` sidecars** created across live host DBs; `97.87%` Steward FK join) |
| Live daemon 45s soak (`PID 58068`) | `127.0.0.1:62464` across 3x15s poll cycles | `80/80` `/health` (`0.18–0.23 ms` p50, `0.60–0.66 ms` p95, `0` flaps), `0.1%–0.3%` idle CPU, `268.3 MB` plateau RSS (down from `2,010 MB` / `39.3%` CPU), `96/96` live hub runs anchored with HEAD SHA, `11` Steward foreign links |
| Live launchd `SessionStart` hook probe | `env -i HOME="$HOME" PATH="/usr/bin:/bin:/usr/sbin:/sbin" /bin/sh -c "<hook>"` | Exit `0` from non-Git `~/.gemini/config`: returns valid `{"injectSteps":[{"systemMessage":{"systemMessage":"<hivemind_orient>..."}}]}` for Git repo and `{}` for non-Git workspace |
| `R5` global CLI, skills & host wiring | `hivemind setup-skills --global --json`, `hivemind setup --global --check --json`, live `/api/setup` | `/Users/MAC/.bun/bin/hivemind` live; `~/.agents/skills/hivemind-project-init/SKILL.md` up to date; `8/8` standalone configs (`gemini`, `cursor`, `claude`, `codex`, `devin`) `up_to_date: true` with launchd-safe absolute paths; `~/.config/opencode/opencode.json` upgraded from stale E2 `4fb8974c...` to E3 `42ad5d6d...` (`.bak` saved); all `6/6` harnesses report `wired: true` on live `/api/setup` |

## How to start

1. Confirm the local daemon and CLI are healthy:
   `which hivemind && hivemind daemon status --json`
2. `~/.config/opencode/opencode.json` is now pointed at the verified E3 snapshot (`.bak` preserved):
   `/Users/MAC/Documents/coding-projects/hivemind-substrate/.local-builds/42ad5d6d9db9e90855c8c56e27489ced89eb6f52a5bcdd5a10abb0a77f5f2f39`
3. Reload OpenCode Desktop to exercise the Home, Draft, stale past session, and Active Session walkthrough below.

## Tests

### 1. Home & Draft Global Surfaces, Multi-Project Hub Dialog & Daemon Recovery (`REQ-E3-10`, `REQ-E3-12`)

do: Open OpenCode Desktop on the **Home** screen and then open a **New Draft** screen (with no active session opened). Inspect the top `TitlebarItem` (`Hivemind · N repos · M running` or `Hivemind · Daemon Off`) and bottom `Slot["window.bottom"]` strip, click to open the Multi-Project Hub Dialog, test `[Collapse]`/`[Expand]`, and (if daemon is stopped) click `[Start Daemon]` or `[Open Draft]` / `[Run Deterministic Init]`.
expect: Both `TitlebarItem` and `Slot["window.bottom"]` render live multi-project counts (zero `"Open a session first"` dead ends on Home or Draft), `[Start Daemon]` boots `~/.hivemind/` cleanly via `main(ctx)` without exposing `node:*` in renderer code, and the Multi-Project Hub Dialog lists registered projects/worktrees with plain-English freshness pills (`Up to date` / `Behind (clean)` / `Drifted` / `Superseded`) and receipt badges (`Verified @ <sha>` / `Outdated` / `No receipt`).
result: pending   # pending | pass | issue | skipped | blocked

### 2. Stale Past Session & Steward-Aware `ComposerPill` Auto-Split (`REQ-E3-11`, `REQ-E3-09`)

do: Open an older stale past session (where newer commits have landed on the branch) and also compare against a clean fresh session on an up-to-date repository. Observe the center composer `ComposerPill` identity and test the three split actions (`[Send in Fresh Linked Session]`, `[Open Fresh Draft]`, `[Continue Here + Attach Drift Summary]`) plus `[Switch Harness / Model]`.
expect: Clean sessions keep `ComposerPill` visually quiet (`stay` — zero fabricated `Lead · Working` or `"OpenCode"` defaults). Stale/fatigued sessions surface plain-English drift reasons (zero `PageRank`/`[GOD FILE]`/`AST estimate`/`FRESH`/`SLICE`/`STALE`/raw `ses_*` tokens). `[Send in Fresh Linked Session]` opens/focuses the new session, submits `< 600`-tok Git continuity + draft text, and clears the source composer **only** after `session.prompt` succeeds; `[Open Fresh Draft]` opens a seeded editable draft tab; `[Continue Here + Attach Drift Summary]` attaches a `ComposerNote` cleanly.
result: pending   # pending | pass | issue | skipped | blocked

### 3. Active Session Side Panel — `1:Hub` Truthful Tree, Noise Isolation & `D7-1` Shortcuts (`REQ-E3-10`)

do: Open an active session in `hivemind-substrate`, open the right `Panel(region: "side", width: 480)`, inspect `1:Hub` (Project Switcher, `ExecutionRun` tree, `CommitBatch`es, tracked vs collapsed untracked noise, receipt badge), and exercise the 4 `D7-1` shortcuts (`[+ Fresh Session]`, `[Attach Orient Chip]`, `[Run Impacted Tests]`, `[Stage Handoff Packet]`).
expect: `1:Hub` shows deduplicated cross-harness runs sorted by `last_active_at DESC` (`ForeignRunLink`), isolates untracked noise inside its collapsed disclosure, renders only plain-English receipt/freshness copy (`Verified @ <sha>` / `Outdated` / `No receipt`), `[Attach Orient Chip]` attaches a `ComposerNote` without mutating `event.messages`, `[Run Impacted Tests]` runs `actionKind: "test"` to mint a real `VerificationReceipt`, and `[Stage Handoff Packet]` stages a `< 1,200`-tok packet without `transplantedForeignSessionId`.
result: pending   # pending | pass | issue | skipped | blocked

### 4. Active Session Side Panel — `2:Graph & DB` Raw SQLite & FTS5 Inspector (`REQ-E3-10`, `REQ-E3-08`)

do: Click tab `2:Graph & DB`, verify row counts across the `16` relational tables + `hivemind_fts`, run an FTS5 search (e.g. `store` or `daemon`), and inspect 1–2 hop graph traversal cards.
expect: `2:Graph & DB` queries `~/.hivemind/control-plane.sqlite` strictly via IPC -> daemon `/api/*` (zero `bun:sqlite` in GUI), displays accurate per-table counts, and exposes verbatim canonical enums (`VALID|BEHIND_CLEAN|PARTIAL_DRIFT|SUPERSEDED`, `PASS|STALE|NO_RECEIPT`) and canonical IDs (`prj_*`, `wu_*`, `run_*`, `rcpt_*`, `ep_*`, `pat_*`, `dec_*`, `retro_*`) solely inside this exempt raw inspector tab.
result: pending   # pending | pass | issue | skipped | blocked

### 5. Active Session Side Panel — `3:Setup & Harnesses`, Stage A/B & Steward Deep-Link (`REQ-E3-09`, `REQ-E3-10`)

do: Click tab `3:Setup & Harnesses`, verify the live checklist (daemon health, Stage A state, per-harness MCP readiness, Hybrid ACP Registry integrity badges), click `[Run Deterministic Init]` (`actionKind: "audit"`), then click `[Run Agent Semantic Bootstrap]` and `[Open ACP Harnesses Settings]`. Also verify switching sessions or receiving SSE updates does not reset your selected tab.
expect: `[Run Deterministic Init]` completes Stage A inline without flipping `VerificationReceipt` badges (`audit` != `test`); `[Run Agent Semantic Bootstrap]` creates, focuses, and prompts a live streaming Stage B OpenCode session; `[Open ACP Harnesses Settings]` navigates to `steward-acp-harnesses`; and `userSelectedTab` prevents SSE refreshes from jumping off your active tab.
result: pending   # pending | pass | issue | skipped | blocked

### 6. Global Shortcuts (`mod+shift+h` / `/hivemind`), `hivemind` CLI & `R5` Standalone Wiring (`REQ-E3-08`, `REQ-E3-09`, `REQ-E3-12`)

do: Press `mod+shift+h` (or invoke `/hivemind` / `session.panel` MenuItem) on both Home/Draft and Active screens, and run `hivemind setup --global --check --json`, `hivemind setup-skills --global --check`, and `hivemind orient --repo . --json` in a shell.
expect: `mod+shift+h` / `/hivemind` opens the Multi-Project Hub Dialog on Home/Draft and toggles the right side panel on Active sessions without colliding with `/acp-harnesses`, `/harnesses`, or `/acp`; `hivemind` resolves on PATH with all 6 standalone configs `up_to_date: true` and `opencode_untouched: true`; and `git -C ../hivemind-steward-oc-devin-dev status -s` shows zero substrate changes.
result: pending   # pending | pass | issue | skipped | blocked

## Manual-only

- **Live macOS OpenCode Desktop Electron visual layout, CSS token fidelity & interactive click-through (`REQ-E3-10`, `REQ-E3-11`):** While Solid-DOM rendering, IPC schemas, `new Function` window-sandbox evaluation, and `tsc -p tsconfig.gui.json --noEmit` are verified automatically, actual macOS Electron rendering, `oc://renderer` CSS variable theming, focus management, and keyboard shortcuts (`mod+shift+h`) require interactive owner walkthrough in OpenCode Desktop.
- **Post-Plan 05 Steward `D5` cross-plugin MCP passthrough (`REQ-E3-09`):** Deferred by contract (`ADR-004` `DEC-02`, `SPEC.md` `D5`) until sibling `../hivemind-steward-oc-devin-dev` clears Plan 05 UAT.

## Dogfooding

- **Verified snapshot path:** `.local-builds/64bca69110b93f0c05cb19b4727308e29c93a3259057feb91599e1bded2ee41a` (`dist/session-archive.ts` + `dist/gui-experimental.cjs` + `bin/install.mjs` `755`).
- After owner UAT passes (`UAT_PENDING` -> `DONE`), explicitly authorize promoting the snapshot into `~/.config/opencode/opencode.json` (and `/Users/MAC/Documents/coding-projects/opencode.json` if desired) plus running the post-Plan 05 `D5` Steward passthrough.

## Summary

total: 6 · pass: 0 · issue: 0 · pending: 6 · skipped: 0 · blocked: 0

## Gaps

<!--
- truth: "<expected behavior>"
  test: <n>
  severity: <severity>
  reason: "<owner's words>"
  resolved_by: <plan id, written when the plan lands>
-->
