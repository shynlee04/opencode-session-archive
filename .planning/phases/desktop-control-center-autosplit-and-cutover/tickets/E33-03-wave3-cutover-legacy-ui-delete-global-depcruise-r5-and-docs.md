---
kind: ticket
id: E33-03
uri: hm://coding-projects/hivemind-substrate/tickets/E33-03
phase: desktop-control-center-autosplit-and-cutover
title: "Wave 3 Cutover (scripts/build.ts, package.json, bin/install.mjs), Hard-Delete Remaining Legacy UI, Global .dependency-cruiser.cjs, R5 Global-User Wiring & Docs Refresh"
status: engineering_verified
type: refactor
owner: executor
spec_anchor: .planning/SPEC.md
slices: [VS-4]
requirements: [REQ-E3-08, REQ-E3-09, REQ-E3-10, REQ-E3-12]
spec_requirements: [REQ-E3-08, REQ-E3-09, REQ-E3-10, REQ-E3-12]
adr_anchors: [ADR-007, ADR-008]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, AGENTS.md, .planning/STATE.md, .planning/UI-SPEC.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: [E33-02]
write_lease: [scripts/build.ts, package.json, tsconfig.json, bin/install.mjs, .dependency-cruiser.cjs, test/boundaries.test.ts, AGENTS.md, STRUCTURE.md, .planning/STATE.md, .agents/deep-init.json, .planning/phases/desktop-control-center-autosplit-and-cutover/UAT.md]
file_surface: [scripts/build.ts, package.json, tsconfig.json, bin/install.mjs, .dependency-cruiser.cjs, test/boundaries.test.ts, AGENTS.md, STRUCTURE.md, .planning/STATE.md, .agents/deep-init.json, tui.tsx, src/tui/, src/control/, src/rpc.ts, .planning/phases/desktop-control-center-autosplit-and-cutover/UAT.md]
code_anchors: [scripts/build.ts, package.json, tsconfig.json, bin/install.mjs, .dependency-cruiser.cjs]
test_anchors: [test/boundaries.test.ts]
proves: "bun run prepublishOnly && tsc -p tsconfig.gui.json --noEmit && node scripts/local-build.mjs list && node scripts/local-build.mjs build"
validation_grep: "ACTIVE_WAVE = 3|dist/gui-experimental.cjs|isGuiFile|new Function @ .dependency-cruiser.cjs scripts/build.ts package.json test/boundaries.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW-E3.md, .planning/UI-SPEC.md, .planning/research/RF-SUB-10-e3-architecture-remediation-and-patterns.md]
tdd: true
github_issue: null
---

# E33-03: Wave 3 Cutover (`scripts/build.ts`, `package.json`, `bin/install.mjs`), Hard-Delete Remaining Legacy UI, Global `.dependency-cruiser.cjs`, `R5` Global-User Wiring & Docs Refresh

## Requirements / user outcome

- **Requirements:** `REQ-E3-08`, `REQ-E3-09`, `REQ-E3-10`, `REQ-E3-12` (+ `R5`) · **Slices:** `VS-4` ([`.planning/SPEC.md`](../../../SPEC.md), [`.planning/UI-SPEC.md`](../../../UI-SPEC.md))
- **ADRs:** `ADR-007`, `ADR-008`
- **Outcome:** Cut over the `./gui-experimental` CJS bundle (`scripts/build.ts` -> `dist/gui-experimental.cjs`), `package.json` (`"./gui-experimental"`, remove `"./tui"`, `"./rpc"`, `"tui.tsx"`, `"substrate"`, and `@opentui/*` deps), `tsconfig.json` (remove `tui.tsx` and `@opentui/solid`), and `bin/install.mjs`; hard-delete all 17 remaining legacy UI files (`tui.tsx`, `11` tracked `src/tui/*.tsx`, `4` `src/control/*.ts`, `src/rpc.ts`); advance `.dependency-cruiser.cjs` to `ACTIVE_WAVE = 3` (100% global enforcement, zero ratchet) and migrate `test/boundaries.test.ts` (`isGuiFile` + strict window-sandbox `new Function(...)` eval check without `node:path` bypass); refresh `AGENTS.md`, `STRUCTURE.md`, `.planning/STATE.md`, and `.agents/deep-init.json`; execute scoped `R5` global-user CLI/skill/standalone-MCP wiring + local snapshot/installer/live daemon smoke checks; and author Wave 3 `UAT.md` (`ENGINEERING_VERIFIED` + `UAT_PENDING`).

## Scope / non-goals

- **Included:**
  - Modify:
    - `scripts/build.ts` (update Babel regex to `/[\\/]src[\\/]surfaces[\\/](?:gui\.tsx|lib[\\/]gui[\\/].*\.tsx)$/`, build `src/surfaces/gui.tsx` -> `dist/gui-experimental.cjs`, remove legacy `tui.tsx`/`src/rpc.ts`/`src/tui/*`/`src/control/*` `copyFileSync` loops, enforce `@opencode/plugin/dist/gui/modules.js` allowlist + single-chunk CJS + zero top-level `node:*`/dynamic `import`).
    - `package.json` (add `"./gui-experimental": "./dist/gui-experimental.cjs"` export + `"dist/gui-experimental.cjs"` in `"files"`; drop `"./tui"`, `"./rpc"`, `"tui.tsx"`, `"substrate"`, and `@opentui/{core,solid}` peer/devDeps/overrides while keeping pinned `@babel/*` + `babel-preset-solid` + `"hivemind"` CLI `bin`).
    - `tsconfig.json` (remove `"tui.tsx"`, drop `"jsxImportSource": "@opentui/solid"`, keep GUI exclusion so `tsconfig.gui.json` owns browser DOM JSX).
    - `bin/install.mjs` (update help/instructions for E3 Desktop Control Center & `hivemind` CLI).
    - `.dependency-cruiser.cjs` (`ACTIVE_WAVE = 3` — 100% global enforcement, zero ratchet allow-scope).
    - `test/boundaries.test.ts` (update `isGuiFile`, add strict window-sandbox `new Function(...)` eval test without `node:path` bypass, drop retired `CTL1-01`/`CTL1-02`/`CTL2-02` UI file checks, enforce global Tarjan SCC & empty-`catch {}` ban).
    - Refresh docs: `AGENTS.md`, `STRUCTURE.md`, `.planning/STATE.md`, `.agents/deep-init.json` (audit `AGENTS.md` parity while filtering `.local-builds/` snapshots per `RF-SUB-10` §3.3).
    - Create `.planning/phases/desktop-control-center-autosplit-and-cutover/UAT.md`.
  - Hard-delete 17 remaining legacy UI files: `tui.tsx`, `src/tui/` (`11` tracked `.tsx` files), `src/control/` (`4` `.ts` files), `src/rpc.ts`.
  - Scoped `R5` global-user wiring (strictly after all code gates pass):
    1. Link `hivemind` binary on user PATH (`which hivemind`, `hivemind --help`, `hivemind daemon status`).
    2. Run `hivemind setup-skills --global` (`~/.agents/skills/hivemind-project-init/SKILL.md`, plus `--project` check in temp repo).
    3. Run `hivemind setup` with pre-write `.bak` backups and non-destructive merge across `~/.gemini/config/mcp_config.json` (never creating `~/.gemini/antigravity/mcp_config.json`), `~/.gemini/config/hooks.json`, `~/.cursor/mcp.json`, `~/.claude/settings.json` / `~/.claude.json`, and `~/.codex/config.toml`.
    4. Run `node scripts/local-build.mjs list`, `node scripts/local-build.mjs build`, and `node bin/install.mjs --check --project <temp>` / `--project <temp>`.
    5. Start `hivemind daemon start` and verify `GET /health`, `hivemind init --repo . --json`, `hivemind orient --repo . --json`, and authenticated `POST /mcp`.
- **Excluded (non-goals):**
  - Modifying `/Users/MAC/Documents/coding-projects/opencode.json`, `~/.config/opencode/opencode.json` plugin entries, or sibling `../hivemind-steward-oc-devin-dev` (`R5` / `D5` boundary).
  - Creating `~/.gemini/antigravity/mcp_config.json` or running `git push` / GitHub issue writes.

## Blocked by

- `E33-02`

## Owner / write set

- **Owner role:** `executor` (`tdd` red -> green -> refactor)
- **Write lease:** `scripts/build.ts`, `package.json`, `tsconfig.json`, `bin/install.mjs`, `.dependency-cruiser.cjs`, `test/boundaries.test.ts`, `AGENTS.md`, `STRUCTURE.md`, `.planning/STATE.md`, `.agents/deep-init.json`, deletion of `tui.tsx`, `src/tui/*`, `src/control/*`, `src/rpc.ts`, `.planning/phases/desktop-control-center-autosplit-and-cutover/UAT.md`
- **Shared-write serialization:** Final Wave 3 cutover ticket closing Epic `E3` into `ENGINEERING_VERIFIED` + `UAT_PENDING`.

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun run prepublishOnly && tsc -p tsconfig.gui.json --noEmit && node scripts/local-build.mjs list && node scripts/local-build.mjs build`
- **Failing direction (RED):** Fails if any legacy OpenTUI (`tui.tsx`, `src/tui/*`), `src/control/*`, or `src/rpc.ts` survives; if `dist/gui-experimental.cjs` fails strict window-sandbox `new Function(...)` load without Node stubs; if `bun run lint:boundaries` (`ACTIVE_WAVE = 3`) detects any cycle or boundary leak; if `node scripts/local-build.mjs list` exits non-zero; or if `R5` global-user CLI/skills/MCP wiring smoke checks fail.
- [x] `REQ-E3-10` / `REQ-E3-12`: `scripts/build.ts` builds single-chunk CJS `dist/gui-experimental.cjs` passing strict window-sandbox `new Function(...)` evaluation (`0` top-level `node:*`, `0` dynamic `import`, host allowlist clean); `package.json`, `tsconfig.json`, and `bin/install.mjs` cut over cleanly with all 17 legacy UI files deleted.
- [x] `REQ-E3-12`: `.dependency-cruiser.cjs` (`ACTIVE_WAVE = 3`) and `test/boundaries.test.ts` pass globally across all 7 depth-2 modules + `packages/acp-contract/` (`0` cycles, `0` files `>= 1,000` LOC, `0` unexempt empty `catch {}`), and docs (`AGENTS.md`, `STRUCTURE.md`, `.planning/STATE.md`, `.agents/deep-init.json`) match the as-built tree.
- [x] `REQ-E3-08` / `REQ-E3-09` (`R5`): `hivemind` PATH bin, `hivemind setup-skills --global`, `hivemind setup` (`.bak` preserved, parent/global `opencode.json` & Steward untouched), `local-build.mjs build`, `bin/install.mjs` isolated temp check, and live daemon `GET /health` + `POST /mcp` smoke checks all pass; `UAT.md` is authored at `ENGINEERING_VERIFIED` + `UAT_PENDING`.

## Runtime / UAT

- **Real journey:** Complete end-to-end Epic E3 stack (`hivemind` CLI, daemon, HTTP/stdio MCP, standalone harness configs, `dist/session-archive.ts`, `dist/gui-experimental.cjs`) is installed, snapshot-verified, and ready for human OpenCode Desktop click-through UAT.
- **Gate status:** `engineering_verified` (`bun run prepublishOnly` -> `123 pass, 1 skip, 0 fail` / `2005` expects; `ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts` -> `1 pass, 0 fail` / `3072` expects / `97.85%` Steward FK join / `0` `-shm`/`-wal` sidecars; `agentmd-deep-init/scripts/verify.sh` -> `0 FAIL`; `R5` global CLI + `setup-skills --global --check` + `setup --global --check --json` all `up_to_date: true` & `opencode_untouched: true`; snapshot `.local-builds/64bca69110b93f0c05cb19b4727308e29c93a3259057feb91599e1bded2ee41a` verified; `UAT.md` authored at `ENGINEERING_VERIFIED` + `UAT_PENDING`).
