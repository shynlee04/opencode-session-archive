---
id: STATE
kind: state
uri: hm://coding-projects/hivemind-substrate/state
title: "State — hivemind-substrate"
status: E3_WAVE3_CUTOVER_CODE_VERIFIED
updated: 2026-12-06
---

# State — `hivemind-substrate`

Updated: 2026-12-06. Rewritten in place (`<= 60` lines strict).

## Position

- **Epic / phase:** `E3` (`E3.0`, `E3.1`, `E3.2` `done`; `E3.3` code/cutover complete, awaiting `R5` global-user wiring & `/verify-work`)
- **Status:** `E3_WAVE3_CUTOVER_CODE_VERIFIED`
- **Git anchors:** `main` (`2187d9c` + Wave 3 cutover) · rollback refs `archive/e2-baseline` (`e00d212`) & `archive/e2-gui-wip` (`1150534`)
- **Frontier:** Review `E33-03` cutover diff, execute scoped `R5` global-user wiring + live smoke checks, and close Wave 3 into `UAT.md` (`ENGINEERING_VERIFIED` + `UAT_PENDING`)

## Last Landed & Verification Snapshot

- **Wave 1 (`E31-01..05`) & Wave 2 (`E32-01..04`):** Pure browser-safe `core`, `16`-table + `hivemind_fts` SQLite `store`, polyglot `git-intel`, read-only `observers` (`>= 95%` Steward FK join), loopback HTTP/MCP/SSE `daemon`, `hivemind` CLI + `mcp-stdio`, and cache-safe `src/surfaces/opencode.ts` (`12` legacy backend dirs/files + `25` legacy tests deleted).
- **Wave 3 (`E33-01..03` code cutover):** `Ipc.define("hivemind-substrate.daemon")` + `main(ctx)` bridge, Solid-DOM Desktop Control Center (`1:Hub`, `2:Graph & DB`, `3:Setup & Harnesses`, `Dialog`, `ComposerPill`), dual bundle `scripts/build.ts` (`dist/session-archive.ts` + `dist/gui-experimental.cjs`), `package.json`/`tsconfig.json`/`bin/install.mjs` cutover (zero `@opentui/*`), `17` legacy UI files deleted, `.dependency-cruiser.cjs` at `ACTIVE_WAVE = 3`, global `test/boundaries.test.ts` + strict window-sandbox eval green.
- **Post-cutover codebase:** `81` active TS/TSX files (`25,292` LOC) across `packages/acp-contract/` + 7 acyclic depth-2 modules (`0` cycles, `0` files `>= 1,000` LOC, `0` legacy dirs).

## Blockers & Human Gates

- **Technical blockers:** `0` · **Open design decisions:** `0`
- **External / protected gates still requiring explicit authorization:** remote `git push`, GitHub tracker writes, global `opencode.json` promotion, sibling `../hivemind-steward-oc-devin-dev` edits (strictly after Steward Plan 05 UAT per `D5`), and final human UAT acceptance (`UAT_PENDING` -> `DONE`)

## Next Action

- Complete `E33-03` review, run scoped `R5` global-user CLI/skills/standalone-MCP wiring + `local-build.mjs build` + live daemon smoke checks, author Wave 3 `UAT.md`, and run `/verify-work` to reach `ENGINEERING_VERIFIED` + `UAT_PENDING`.
