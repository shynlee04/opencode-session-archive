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

- **Epic / phase:** **Epic `E4` Rev 2** — `E4.1..E4.6` (`E41`–`E46`) all **`engineering_verified` / `uat_pending`** at `HEAD 41a0ed2` (zero phases marked `done` until human OpenCode Desktop `J5` UAT acceptance).
- **Spec / ADR gate:** `SPEC-E4-01` Rev 2 (`REQ-E4-13`, `REQ-E4-14`, `J5`, `S15..S20`) & `UI-SPEC-E4-01` Rev 2 (`1:Trajectory`, `2:Map`, `3:Setup` + Click-to-`@ Mention`) `approved`; `ADR-009..014` `accepted` (`SPEC-REVIEW-E4-REV2.md` Pass #2 `PASS`).
- **Git anchors:** `main` at `41a0ed2` (`E4.6` series: `c6ef688` planning, `03600b4`..`824d797` `E46-01..05`, `8689c25` hardening, `41a0ed2` verifier skill); rollback refs `archive/e2-baseline` (`e00d212`) & `archive/e2-gui-wip` (`1150534`).
- **As-built footprint:** `149` active TS/TSX files / `68,153` LOC (`packages/acp-contract/` + 7 acyclic depth-2 modules; `0` legacy E2/OpenTUI/`hub-tab.tsx`), `25` SQLite objects (`23` relational + `hivemind_fts` + `memory_chunk`), exact `13` live `DaemonIpc` methods, `4` MCP tools (`hivemind_orient`, `hivemind_search`, `hivemind_traverse`, `hivemind_record`).

## Landed & Verification Ledger

- **Phases `E4.1..E4.5` (`5ca3a9c..057f190`, `engineering_verified` / `uat_pending`):** Core dual-engine atlas, 25-object `user_version=4` DDL, nested loops, 6-factor staleness, Auto-Split, `vectors.sqlite`, 4-tool MCP, 4 skills, initial GUI bridge & docs.
- **Phase `E4.6` (`03600b4..41a0ed2`, `engineering_verified` / `uat_pending`):**
  - `E46-01` (`03600b4`): Core `SessionTrajectory`/Canvas/`@ Mention`/`record-normalize`, `sanitizeHumanMarkdown()`, artifact/closeout/autosplit/git-intel truth repairs.
  - `E46-02` (`d1507fc`): Store `queries-trajectory*`, `idx_commit_batch_project_time`, latest-per-scope `GATE_REGRESSION`, `+embed_model = ?` isolation, batched lookup, safe views.
  - `E46-03` (`e6cd0ec`): Quote-aware passive receipts, child `turn_anchor` I/O, `rejection-filter`, Antigravity tail-1MB + 6h ceiling, T3/Tier-2 observers.
  - `E46-04` (`4438221`): Trajectory/prefetch routes, `fallback:local-dense-384` (`with_vec > 0`), poller hygiene, unified `record-ops`, global-default setup, plain-NL skills.
  - `E46-05` (`824d797`): 3-tab Desktop GUI (`1:Trajectory`, `2:Map`, `3:Setup`), `hub-tab.tsx` deleted, `13` live `DaemonIpc` methods, `@ Mention` chips, `J5`/`S15..S20` proof.
  - **Hardening (`8689c25`) & Verifier (`41a0ed2`):** Fail-closed `X-Hivemind-Repo`, Steward guard, attachment/handoff scrubbing, `codex-toml.ts`, `panel-body.tsx`, 5-signal `hasObservedSessionActivity`, `lint:boundaries` (`196` modules / `1,046` deps across `src packages index.ts scripts bin test`), and `.agents/skills/verify-hivemind-substrate/` (Drives A–D).

## Blockers & Human Gates

- **Human UAT gate (`UAT_PENDING`):** Live OpenCode Desktop Electron UAT (`J5`: `1:Trajectory`, `2:Map`, `3:Setup`, Click-to-`@ Mention`, `ComposerPill`) required before marking `DONE`.
- **External / protected gates (untouched; require explicit owner authorization):** remote `git push`, npm publish, GitHub tracker mutations, protected untracked paths, and sibling `../hivemind-steward-oc-devin-dev`.

## Next Action

- **Owner:** `orchestrator` -> human owner — Commit doc/state sync atomically, close `verify-work` with `UAT.md` + local snapshot verification, and await human OpenCode Desktop `J5` UAT sign-off.
