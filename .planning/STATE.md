---
id: STATE
kind: state
uri: hm://coding-projects/hivemind-substrate/state
title: "State — hivemind-substrate"
status: EPIC_E3_FULLY_ALIGNED_READY_FOR_TEAMWORK
updated: 2026-12-06
---

# State — `hivemind-substrate`

Updated: 2026-12-06. Rewritten in place (`<= 60` lines strict).

## Position

- **Epic / phase:** `E3` (`E3.0` `done`; `E3.1`–`E3.3` `planned`, zero open decisions, ready for `/to-tickets` + Waves 1–3 execution)
- **Status:** `EPIC_E3_FULLY_ALIGNED_READY_FOR_TEAMWORK`
- **Git anchors:** `main` (clean working tree) · Wave 0 `9995c7d` · rollback refs `archive/e2-baseline` (`e00d212`) & `archive/e2-gui-wip` (`1150534`)
- **Frontier:** Slice `SPEC-E3-01` & `CONTROL-PLANE-BLUEPRINT.md` into `E31`, `E32`, `E33` tickets and execute Waves 1–3 (`VS-1..VS-4`)

## Last Landed & Aligned Governance Suite

- Decisions `#1..23` (`D1`–`D6` + `D7-1`–`D7-6` fully signed off: Wave 3 MVP `mod+shift+h`/shortcuts, bundled `skills/hivemind-project-init/SKILL.md` + `hivemind setup-skills`, auto-Stage-A cold-repo `hivemind_orient`, `dependency-cruiser@18.9.0` waiver for `E31-01`)
- Aligned E3 suite committed atomically: [`.planning/SPEC.md`](./SPEC.md), [`.planning/UI-SPEC.md`](./UI-SPEC.md), [`CONTROL-PLANE-BLUEPRINT.md`](./architecture/CONTROL-PLANE-BLUEPRINT.md), [`RF-SUB-10`](./research/RF-SUB-10-e3-architecture-remediation-and-patterns.md), `ADR-001..008`, [`GLOSSARY.md`](../GLOSSARY.md) (`38` terms / `66` lines), [`STRUCTURE.md`](../STRUCTURE.md), [`PROJECT.md`](./PROJECT.md), [`ROADMAP.md`](./ROADMAP.md), `docs/agents/*`, and `AGENTS.md` hierarchy (`6/6` `PASS` in `verify.sh`)

## Clean Pre-Wave 1 Baseline

- Clean `main`: `100` active TS/TSX files (`39,483` LOC); `test/` `30` TS (`29,117` LOC, `34` total); `prototype/` `17` TS (`6,127` LOC); `scripts/`+`bin/` `4` (`1,166` LOC)
- Uncommitted residual: **`0` dirty code/test/config files** (`39` pre-E3 WIP files archived at `archive/e2-gui-wip` `1150534`; `16` protected untracked owner/forensic artifacts untouched on disk)

## Blockers & Human Gates

- **Technical blockers:** `0` · **Open design decisions:** `0`
- **External / protected gates still requiring explicit authorization:** remote `git push`, GitHub tracker writes, global `opencode.json` promotion, sibling `../hivemind-steward-oc-devin-dev` edits (strictly after Steward Plan 05 UAT per `D5`), and final human UAT acceptance (`UAT_PENDING` -> `DONE`)

## Next Action

- Run `/to-tickets` over `.planning/SPEC.md` and `.planning/architecture/CONTROL-PLANE-BLUEPRINT.md` to generate `E31`/`E32`/`E33` tickets, then execute Wave 1 (`E31-01` `.dependency-cruiser.cjs` ratchet + `core`/`store`/`git-intel`/`cli`), Wave 2 (`observers`/`daemon`/`surfaces/opencode.ts` + 12 backend deletes), and Wave 3 (`surfaces/gui.tsx` + 4 UI deletes) cleanly to `ENGINEERING_VERIFIED` + `UAT_PENDING` (owner: `orchestrator` / `planner` + `executor` + `reviewer`).
