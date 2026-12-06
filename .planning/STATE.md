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

- **Epic / phase:** `E3` (`E3.0` `done`; `E3.1`–`E3.3` + `PLAN-E33-STAB-01` `engineering_verified` / `UAT_PENDING`)
- **Status:** `ENGINEERING_VERIFIED` · **Owner acceptance:** `UAT_PENDING`
- **Git anchors:** `main` (`e92d042` code/docs + closeout) · rollback refs `archive/e2-baseline` (`e00d212`) & `archive/e2-gui-wip` (`1150534`)
- **Snapshot:** `.local-builds/42ad5d6d9db9e90855c8c56e27489ced89eb6f52a5bcdd5a10abb0a77f5f2f39`

## Last Landed & Verification Snapshot

- **Stabilization (`PLAN-E33-STAB-01`, `e7ae05e`..`e92d042`):** Fixed all P0.1–P0.4 & P1 audit defects + 2-axis independent review findings: strict `-shm` retry guard, fail-closed Base64/JSON/64-hex scrubber, atomic `DELETE`+`renameSync` FK-safe rebuild, incremental `sinceMs`/`json_extract`/mtime-cached daemon polling, compiled-Bun host + launchd PATH safety, `ctx.session.get({ sessionID })`, 10-provider `STEWARD_OWNED_PROVIDERS`, `ctx.tool.transform` 4-tool OpenCode registration, `~/.hivemind/quarantine.json` override, live dirty-tree receipt & `StalenessVerdict` anchoring, Desktop GUI wire parity (`tsconfig.gui.json` zero `bun-types`), Antigravity/Claude/Cursor JSON hooks, and E3 README/metadata/prototype fixes.
- **Automated Gates:** `bun run prepublishOnly` -> `169 pass, 1 skip, 0 fail` (`2,922` expects, `0` TS/depcruise/sandbox errors across `132` modules / `598` deps); `bun run test:all` -> `185 pass, 1 skip, 0 fail` (`4,039` expects); `ARCHIVE_REAL_DB=1` -> `1 pass, 0 fail` (`3,156` expects, `0` `-shm`/`-wal` sidecars).
- **Live Runtime & Host Wiring:** Live daemon `PID 58068` (`127.0.0.1:62464`) 45s soak -> `80/80` `/health` (`0.18–0.23 ms` p50, `0.60–0.66 ms` p95), `0.1%–0.3%` idle CPU, `268.3 MB` plateau RSS (down from `2,010 MB` / `39.3%` CPU), `96/96` live runs anchored with HEAD SHA. `~/.config/opencode/opencode.json` upgraded to E3 snapshot `42ad5d6d...`; all `8/8` global standalone configs (`gemini`, `cursor`, `claude`, `codex`, `devin`) `up_to_date: true` with launchd-safe absolute paths (`SessionStart` verified exit `0` under minimal `PATH`).
- **Post-stabilization codebase:** `91` active TS/TSX files (`30,605` LOC) across `packages/acp-contract/` + 7 acyclic depth-2 modules (`0` cycles, `0` files `>= 1,000` LOC).

## Blockers & Human Gates

- **Technical blockers:** `0` · **Open design decisions:** `0`
- **External / protected gates still requiring explicit authorization:** remote `git push`, GitHub tracker writes, sibling `../hivemind-steward-oc-devin-dev` `D5` passthrough, stale worktree `hivemind-substrate-prototype-change-trace` disposition (contains 2 untracked Oct 20 files), and owner UAT (`UAT_PENDING` -> `DONE`).

## Next Action

- Reload OpenCode Desktop (now wired to snapshot `42ad5d6d...` in `~/.config/opencode/opencode.json`) and walk through `.planning/phases/desktop-control-center-autosplit-and-cutover/UAT.md`, then authorize `DONE` and optional `git push`.
