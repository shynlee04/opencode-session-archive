---
id: STATE
kind: state
uri: hm://coding-projects/hivemind-substrate/state
title: "State — hivemind-substrate"
status: ENGINEERING_VERIFIED
uat_status: UAT_PENDING
updated: 2026-12-06
---

# State — `hivemind-substrate`

Updated: 2026-12-06. Rewritten in place (`<= 60` lines strict).

## Position

- **Epic / phase:** `E3` (`E3.0` `done`; `E3.1`, `E3.2`, `E3.3` `engineering_verified` / `UAT_PENDING`)
- **Status:** `ENGINEERING_VERIFIED` · **Owner acceptance:** `UAT_PENDING`
- **Git anchors:** `main` (`f20a150`) · rollback refs `archive/e2-baseline` (`e00d212`) & `archive/e2-gui-wip` (`1150534`)
- **Snapshot:** `.local-builds/64bca69110b93f0c05cb19b4727308e29c93a3259057feb91599e1bded2ee41a`

## Last Landed & Verification Snapshot

- **Wave 1 (`E31-01..05`) & Wave 2 (`E32-01..04`):** Pure `core`, `16`-table + `hivemind_fts` SQLite `store`, polyglot `git-intel`, read-only `observers`, loopback HTTP/MCP/SSE `daemon`, `hivemind` CLI + `mcp-stdio`, cache-safe `src/surfaces/opencode.ts` (`12` legacy backend dirs/files + `25` tests deleted).
- **Wave 3 (`E33-01..03`) & `R5` Wiring:** `Ipc.define("hivemind-substrate.daemon")` + `main(ctx)` bridge, Solid-DOM Desktop Control Center (`1:Hub`, `2:Graph & DB`, `3:Setup & Harnesses`, `Dialog`, `ComposerPill`), `dist/session-archive.ts` + `dist/gui-experimental.cjs`, `17` legacy UI files deleted, `.dependency-cruiser.cjs` `ACTIVE_WAVE = 3`, global `hivemind` PATH bin + `setup-skills --global` + `setup --global` (`6` standalone configs `up_to_date`, `opencode_untouched: true`).
- **Final Gate 1:** `bun run prepublishOnly` -> `123 pass, 1 skip, 0 fail` (`2005` expects, `0` boundary/type/sandbox errors); `ARCHIVE_REAL_DB=1` -> `1 pass, 0 fail` (`3072` expects, `97.85%` Steward FK join, `0` `-shm`/`-wal` sidecars across `1551` DBs); `agentmd` `verify.sh` -> `0 FAIL`.
- **Post-cutover codebase:** `81` active TS/TSX files (`25,292` LOC) across `packages/acp-contract/` + 7 acyclic depth-2 modules (`0` cycles, `0` files `>= 1,000` LOC).

## Blockers & Human Gates

- **Technical blockers:** `0` · **Open design decisions:** `0`
- **External / protected gates still requiring explicit authorization:** remote `git push`, GitHub tracker writes, global `opencode.json` promotion, sibling `../hivemind-steward-oc-devin-dev` `D5` passthrough (post-Plan 05 UAT), and owner UAT (`UAT_PENDING` -> `DONE`).

## Next Action

- Walk through `.planning/phases/desktop-control-center-autosplit-and-cutover/UAT.md` in OpenCode Desktop against snapshot `.local-builds/64bca69110b93f0c05cb19b4727308e29c93a3259057feb91599e1bded2ee41a`, then authorize `DONE` + optional global `opencode.json` promotion / `git commit` / `git push`.
