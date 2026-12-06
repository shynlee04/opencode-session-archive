---
id: UAT-E4-5
kind: uat
uri: hm://coding-projects/hivemind-substrate/phases/workstream-desktop-gui-packaging-and-docs/UAT
title: "Phase E4.5 UAT: 2-Tab Workstream Desktop Control Center, ComposerPill, CLI Launcher & Diátaxis Docs"
phase: workstream-desktop-gui-packaging-and-docs
status: ENGINEERING_VERIFIED
uat_status: UAT_PENDING
engineering: ENGINEERING_VERIFIED
acceptance: UAT_PENDING   # UAT_PENDING | PARTIAL | DONE (owner only)
candidate: a1a07ec7d007
head_candidate: 3090e39
snapshot: .local-builds/67102b828505912bbad2059bb32f37fd60fbb13b69b7c42e7b1adcd74225dc62
updated: 2026-12-07T00:32:00Z
---

# UAT: Phase `E4.5` — `workstream-desktop-gui-packaging-and-docs`

- **Engineering Status:** `ENGINEERING_VERIFIED`
- **Owner Acceptance:** `UAT_PENDING` (only human acceptance marks `DONE`)
- **Spec Coverage:** `REQ-E4-10`, `REQ-E4-11`, `REQ-E4-12`
- **Tickets:** `E45-01`, `E45-02`, `E45-03`

## Engineering evidence

| Check | Command | Result |
|---|---|---|
| TypeScript strict + GUI browser-only check | `bun run typecheck` | Exit `0` (`tsc --noEmit` + `tsc -p tsconfig.gui.json --noEmit`, `0 any`, `0` `bun-types` in GUI) |
| Boundary & DAG lint | `bun run lint:boundaries` | Exit `0` (`0` violations across `161` modules, `818` dependencies; `graph-tab.tsx` deleted) |
| Server + GUI bundle + window sandbox | `bun run build` | Exit `0` (`dist/session-archive.ts` `70,824` bytes; `dist/gui-experimental.cjs` `327,583` bytes passing strict `new Function` window sandbox; `bin/*.mjs` + 4 `skills/` parity checked) |
| Full test suite | `bun run test` | `235 pass, 1 skip, 0 fail` (`4769` expects across `14` files, including `gui-ipc`, `gui-plugin`, `cli-wave1`, `boundaries`, and `e2e-control-plane` Test 2) |
| Live host DB read-only drive | `ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts` | Clean (`0` `-shm`/`-wal` sidecars created) |
| Snapshot completeness & manifest | `node scripts/local-build.mjs list` | Exit `0` (includes `bin/hivemind.mjs`, `bin/install.mjs`, all 4 `skills/*/SKILL.md`, `dist/session-archive.ts`, `dist/gui-experimental.cjs`) |
| External-CWD Node/Bun CLI smoke | `(cd /tmp && node bin/hivemind.mjs --help)` | Exit `0` (symlink & Bun resolution verified from outside repo) |

## How to start

1. Ensure the local daemon and OpenCode snapshot are active:
   `hivemind daemon status --json`
   `node scripts/local-build.mjs list`
2. Open OpenCode Desktop and toggle the Control Center via **`Ctrl/Cmd + Shift + H`** or **`/hivemind`**.
3. Run the unified installer in a disposable project sandbox to verify onboarding:
   `mkdir -p /tmp/hm-uat-install && npx hivemind-substrate --project /tmp/hm-uat-install`

## Tests

### 1. Journey `J3` (GUI) — 2-Tab Workstream Control Center & Tucked Diagnostics (`REQ-E4-10`)

do: Open the side panel (`Ctrl/Cmd+Shift+H`) and verify tabs, workstream tree expansion, multi-lane receipt badges, and button feedback; switch to `2:Setup & Harnesses` and click `[Ecosystem Diagnostics]`.
expect: Only `1:Workstreams` (default) and `2:Setup & Harnesses` render (`2:Graph & DB` primary tab is gone); active-only staleness ignores finished historical runs; `ExecutionTree` (`D0..D3`), nested `WorkflowLoop`s, `LivingArtifact` chains, and `/atomic-git-commit` batches expand cleanly with `[Reassign Workstream]` on ambiguous runs; every button shows `busy` + `ctx.toast.show`; multi-lane `ReceiptHealth` separates `Verified @ <sha>`, `Partial pass (targeted)`, `Stale (new edits/commits)`, `Failed (...)`, and `Timed out` without leaking `PageRank`/`[GOD FILE]`/`FRESH`/`STALE`; `[Ecosystem Diagnostics]` opens the `25`-object modal on demand.
result: pending   # pending | pass | issue | skipped | blocked

### 2. Journey `J3` (GUI) — `ComposerPill` Raw-Markdown `HandoffBundle` & `FileAttachment[]` (`REQ-E4-10`, `D-E4-4`)

do: Trigger a split condition (e.g., draft targeting an unrelated module path or stage boundary), open the `ComposerPill` menu, verify the unsent-composer-image notice, and click `[Split + Bundle Handoff]`.
expect: Fresh linked OpenCode session opens and focuses; `session.prompt` receives raw-Markdown `MANIFEST.md` (zero `sanitizeHumanText()` flattening, zero duplicated `draftText`) plus verified `PromptInput.FileAttachment[]` (`exists && supported MIME`); source composer clears **only** after `session.prompt` succeeds.
result: pending   # pending | pass | issue | skipped | blocked

### 3. External-CWD `bin/hivemind.mjs` Launcher & Unified `bin/install.mjs` (`REQ-E4-11`)

do: Run `hivemind --help` from `/tmp` (outside any repo), run `npx hivemind-substrate --project /tmp/hm-uat-install --check` and without `--check`, and check generated configs.
expect: `bin/hivemind.mjs` resolves symlinks and `bun` cleanly from `/tmp` (and emits an actionable error if `HIVEMIND_BUN_BIN=""`); `bin/install.mjs` idempotently wires `opencode.json(c)` (zero `eager: true`, `.bak` preserved) + standalone harnesses (`setup`) + all `4` skills (`setup-skills`), while `--check` stays strictly read-only.
result: pending   # pending | pass | issue | skipped | blocked

### 4. Diátaxis Documentation & `STRUCTURE.md` Parity (`REQ-E4-11`, `REQ-E4-12`)

do: Review `README.md`, `STRUCTURE.md`, `docs/guides/quickstart.md`, and `docs/reference/cli-and-mcp.md` against the installed CLI, 4 MCP tools, 4 skills, and 2-tab GUI.
expect: Zero stale E3 references (`17`-object schema, `2:Graph & DB`, `hivemind_impact` MCP tool, 1-skill setup); all commands, flags, 8 Palace Halls, 9 artifact families, and `doctor --ecosystem --strict` stages match live behavior.
result: pending   # pending | pass | issue | skipped | blocked

## Manual-only

- **Live OpenCode Desktop visual rendering & Electron IPC round-trip (`REQ-E4-10`):** Solid-DOM and window-sandbox evaluations are fully automated; live Electron CSS layout, focus restoration, and multi-image drag-and-drop feel require interactive OpenCode Desktop inspection.
- **Remote `git push`, `npm publish`, GitHub tracker sync, and sibling `../hivemind-steward-oc-devin-dev`:** Preserved untouched pending explicit owner authorization.

## Dogfooding

- Built content-addressed snapshot `.local-builds/67102b828505912bbad2059bb32f37fd60fbb13b69b7c42e7b1adcd74225dc62`, wired `hivemind -> bin/hivemind.mjs`, and installed all `4` global skills (`~/.agents/skills/`) with zero `eager: true`.

## Summary

total: 4 · pass: 0 · issue: 0 · pending: 4 · skipped: 0 · blocked: 0

## Gaps

<!--
- truth: "<expected behavior>"
  test: <n>
  severity: <severity>
  reason: "<owner's words>"
  resolved_by: <plan id, written when the plan lands>
-->
