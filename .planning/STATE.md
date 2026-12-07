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

- **Epic / phase:** **Epic `E4` Rev 2.1** — `E4.1..E4.5` `engineering_verified` / `uat_pending`; **`E4.6`** (`HEAD 4964dad`) **`UAT_PENDING`** with **`PLAN-E46-UAT-GAPS.md` (`status: authorized`, `GAP-01..GAP-04`)** closing 3 live OpenCode Desktop `v2.4.5` UAT blockers (`RC-1..RC-6`).
- **Spec / ADR gate:** `SPEC-E4-01` Rev 2.1 (`J6`, `S21..S23`), `UI-SPEC-E4-01` Rev 2.1 (`"hivemind-substrate.daemon.v2"`, stopped-daemon matrix), `ADR-014` Rev 2.1 Addendum (`D-14.6..D-14.9`), and `CONTROL-PLANE-BLUEPRINT.md` synced; awaiting independent `/spec-review` on Rev 2.1 gap amendments before AFK execution.
- **Git anchors:** `main` at `4964dad` (`E4.6` series: `c6ef688`..`4964dad`); rollback refs `archive/e2-baseline` (`e00d212`) & `archive/e2-gui-wip` (`1150534`).
- **As-built footprint:** `149` active TS/TSX files / `68,153` LOC (`packages/acp-contract/` + 7 acyclic depth-2 modules; `0` legacy E2/OpenTUI/`hub-tab.tsx`), exact `25` SQLite objects (`user_version = 4`), exact `13` live `DaemonIpc` methods, `4` MCP tools.

## Landed & Verification Ledger

- **Phases `E4.1..E4.5` (`5ca3a9c..057f190`, `engineering_verified` / `uat_pending`):** Core dual-engine atlas, 25-object `user_version=4` DDL, nested loops, 6-factor staleness, Auto-Split, `vectors.sqlite`, 4-tool MCP, 4 skills, initial GUI bridge & docs.
- **Phase `E4.6` (`03600b4..4964dad`, `engineering_verified` / `uat_pending` -> UAT gaps diagnosed):**
  - `E46-01..E46-05` (`03600b4..824d797`), hardening (`8689c25`), verifier (`41a0ed2`), & docs closeout (`4964dad`) landed with `prepublishOnly` + Drives A–D green.
  - **Initial Live OpenCode Desktop `v2.4.5` UAT (`2026-12-07`):** Surfaced 3 blocking gaps recorded verbatim in `UAT.md` (`0a`: stale `IpcClient` `"workstreams"` schema / `setup-tab.tsx` crash / stale `api_version` daemon + sandboxed launcher/stopped-daemon init failure; `0b`: zero cold-start OpenCode project auto-detection).
  - **Authorized Gap Plan (`PLAN-E46-UAT-GAPS.md`):** 4 ordered slices — `GAP-01` (Daemon `api_version: 2`, recycling, fast-listen, immediate poll, recency-first `poller-autoreg`, `opencode.ts` passive reg, `client.ts`), `GAP-02` (`DaemonIpc` `v2`, Effect 4 `Schema` tests, `opencode.json(c)` launcher, `main-bridge` auto-start), `GAP-03` (`dialog.tsx` stopped/error UX, live `server.data.project.list()` discovery, `setup-tab` guards, `J6`), `GAP-04` (`verify-hivemind-substrate` Drives A/B/D upgrade).

## Blockers & Human Gates

- **Open UAT Blockers (`PLAN-E46-UAT-GAPS`):** Checks `0a` & `0b` in `UAT.md` (`RC-1..RC-6`) must close and pass Drives A–D before human Desktop `v2.4.5` re-UAT (`0a`, `0b`, `1–8`).
- **External / protected gates (untouched; require explicit owner authorization):** remote `git push`, npm publish, GitHub tracker mutations, protected untracked paths, and sibling `../hivemind-steward-oc-devin-dev`.

## Next Action

- **Owner:** `reviewer` (`spec-review`) -> `executor` (`GAP-01..GAP-04`) — Run independent `/spec-review` on `ADR-014` Rev 2.1 (`D-14.6..D-14.9`), `SPEC.md`/`UI-SPEC.md`/blueprint amendments, and `PLAN-E46-UAT-GAPS.md`, then execute `GAP-01..GAP-04` AFK.
