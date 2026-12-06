---
id: STATE
kind: state
uri: hm://coding-projects/hivemind-substrate/state
title: "State — hivemind-substrate"
status: ENGINEERING_VERIFIED
uat_status: UAT_PENDING
updated: 2026-12-07
---

# State — `hivemind-substrate`

Updated: 2026-12-07. Rewritten in place (`<= 60` lines strict; only human acceptance marks `DONE`).

## Position

- **Epic / phase:** **Epic `E4`** (`SPEC-E4-01` & `UI-SPEC-E4-01` `approved`; `ADR-009..013` `accepted`) — **`E4.1..E4.5` `engineering_verified` (`uat_pending`)**
- **Status:** `ENGINEERING_VERIFIED` · **Owner acceptance:** `UAT_PENDING` (ready for Gate 1 + Gate 2 & human UAT)
- **Git anchors:** `main` (`8f66b86` -> `5ca3a9c` [`E4.1`] -> `983554b` [`E4.2`] -> `8371f86` [`E4.3`] -> `7120a70..7f079a5` [`E4.4`] -> `ee218d5` [`E45-01`] -> `0fea700` [`E45-02`] -> `a1a07ec` [`E45-03`] -> `d1080af` -> `3090e39`); rollback refs `archive/e2-baseline` (`e00d212`) & `archive/e2-gui-wip` (`1150534`)
- **Snapshot:** `.local-builds/67102b828505912bbad2059bb32f37fd60fbb13b69b7c42e7b1adcd74225dc62`

## Landed & Verification Ledger

- **Phases `E4.1..E4.5` (`engineering_verified`, `uat_pending`):**
  - `E4.1` (`5ca3a9c`): 5-ts liveness, `auto_vacuum=INCREMENTAL` + fingerprinted FTS5, unified noise, passive multi-lane receipts, zero `eager: true`.
  - `E4.2` (`983554b`): Engine A blob-SHA Code Atlas, Two-Tier `ModuleBoundary`, 9-family `LivingArtifact`, `25`-object `user_version=4` DDL, staged `doctor`.
  - `E4.3` (`8371f86`): Engine B nested `WorkflowLoop`s, `TurnAnchor`/`TaskDispatch`, 6-factor staleness, `/atomic-git-commit` trailers, 6-signal Auto-Split, `HandoffBundle`.
  - `E4.4` (`7120a70..7f079a5`): `vectors.sqlite` `Int8Array` scan, `LocalEmbedder` (CPU ONNX / Ollama / offline fallback), dual Tunnels, 4-signal RRF, Dual Warm-Up, 4-tool MCP (`ctx.mcp.transform`), 4 `.agents/skills/` pack.
  - `E4.5` (`ee218d5`, `0fea700`, `a1a07ec`) + fixes (`d1080af`, `3090e39`): 2-tab Desktop GUI (`1:Workstreams`, `2:Setup & Harnesses`, tucked Diagnostics modal), `ComposerPill` `FileAttachment[]`, Node/Bun `bin/hivemind.mjs`, unified `bin/install.mjs`, Diátaxis docs.
- **Verification & host wiring:** `bun run prepublishOnly` green (`typecheck`, `lint:boundaries`, `build`, `test` `235 pass, 0 fail`); `ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts` clean (`0` `-shm`/`-wal` sidecars); local host wiring active (`hivemind -> bin/hivemind.mjs`, OpenCode snapshot `.local-builds/67102b828505912bbad2059bb32f37fd60fbb13b69b7c42e7b1adcd74225dc62` fresh, 4 global skills installed, zero `eager: true`).

## Blockers & Human Gates

- **External / protected gates (untouched; require explicit owner authorization):** remote `git push`, npm publish, GitHub tracker mutations, and sibling `../hivemind-steward-oc-devin-dev` (`D5` passthrough).

## Next Action

- Run final **Gate 1 + Gate 2** verification, then present Epic `E4` (`E4.4` & `E4.5` `UAT.md` + `J1..J4`) for human acceptance (`UAT_PENDING` -> `DONE`).
