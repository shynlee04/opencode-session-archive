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
candidate: f20a1508a8f56ec61460247db55583fd425d5469
snapshot: .local-builds/64bca69110b93f0c05cb19b4727308e29c93a3259057feb91599e1bded2ee41a
updated: 2026-12-06T01:33:00Z
---

# UAT: Wave 3 (`E3.3` / `VS-4`) — `desktop-control-center-autosplit-and-cutover`

- **Engineering Status:** `ENGINEERING_VERIFIED`
- **Owner Acceptance:** `UAT_PENDING` (only human acceptance marks `DONE`)
- **Spec Coverage:** `REQ-E3-08`, `REQ-E3-09`, `REQ-E3-10`, `REQ-E3-11`, `REQ-E3-12` (+ `R5` global-user wiring)
- **Tickets:** `E33-01`, `E33-02`, `E33-03`
- **Snapshot:** `.local-builds/64bca69110b93f0c05cb19b4727308e29c93a3259057feb91599e1bded2ee41a` (`dist/session-archive.ts` `38,026` B + `dist/gui-experimental.cjs` `198,309` B)

## Engineering evidence

| Check | Command | Result |
|---|---|---|
| Full canonical gate | `bun run prepublishOnly` | Exit `0` (`typecheck` incl. `tsconfig.gui.json`: `0` errors; `lint:boundaries` `ACTIVE_WAVE=3`: `0` violations across `117` modules / `508` deps; `build`: `dist/session-archive.ts` `38026` B + `dist/gui-experimental.cjs` `198309` B; `test`: **`123 pass, 1 skip, 0 fail`**, `2005` expects across `13` files in `20.91s`) |
| Live host DB read-only drive | `ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts` | Exit `0` (`1 pass, 0 fail`, `3072` expects in `2.73s`; live observation: `200` OpenCode runs, `455/465` (**`97.85%`** >= `95%`) Steward FK join, `1573` Antigravity runs, `324` `step_type=23` checkpoints, `0` warnings, **`0` `-shm`/`-wal` sidecars** created across `1551` cleanly-closed host DB files) |
| Wave 3 GUI & structural suites | `test/gui-ipc.test.ts`, `test/gui-plugin.test.ts`, `test/boundaries.test.ts` | `gui-ipc`: `5` pass (+ `24` boundary checks); `gui-plugin`: `7` pass (+ `24` boundary checks); `boundaries`: `24` pass (`142` expects, strict window-sandbox `new Function` eval, Tarjan SCC `0` cycles, `0` bare empty `catch {}`, `17` legacy UI files deleted) |
| Local build snapshot & manifest | `node scripts/local-build.mjs list` | Exit `0`; `.local-builds/64bca69110b93f0c05cb19b4727308e29c93a3259057feb91599e1bded2ee41a/MANIFEST.json` verified (`12` owned local builds) |
| AGENTS.md parity check | `sh .../agentmd-deep-init/scripts/verify.sh \| grep -v '/\.local-builds/'` | Exit `0`: `PASS` on all 4 repo `AGENTS.md` files (`0 FAIL`) |
| `R5` global CLI, skills & MCP wiring | `which hivemind`, `hivemind daemon status --json`, `hivemind setup-skills --global --check`, `hivemind setup --global --check --json` | `/Users/MAC/.bun/bin/hivemind` live; daemon running (`127.0.0.1:61633`, `v0.2.0-beta.1`); `~/.agents/skills/hivemind-project-init/SKILL.md` up to date; all `6` standalone configs (`~/.gemini/config/{mcp_config,hooks}.json`, `~/.cursor/mcp.json`, `~/.claude.json`, `~/.claude/settings.json`, `~/.codex/config.toml`) `up_to_date: true` with `opencode_untouched: true`, zero `~/.gemini/antigravity/mcp_config.json`, untouched `/Users/MAC/Documents/coding-projects/opencode.json` & `~/.config/opencode/opencode.json`, and untouched `../hivemind-steward-oc-devin-dev` |

## How to start

1. Confirm the local daemon and CLI are healthy:
   `which hivemind && hivemind daemon status --json`
2. To test the Wave 3 OpenCode Desktop Control Center (`./gui-experimental` + `./server`) in OpenCode Desktop **without** prematurely promoting global config before UAT, point a disposable or local OpenCode Desktop test workspace at the verified snapshot path:
   `/Users/MAC/Documents/coding-projects/hivemind-substrate/.local-builds/64bca69110b93f0c05cb19b4727308e29c93a3259057feb91599e1bded2ee41a`
   (or copy its `package` path after reviewing `~/.config/opencode/opencode.json` — the agent never promotes global `opencode.json` or restarts your host automatically).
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
