---
id: STATE
kind: state
uri: hm://coding-projects/hivemind-substrate/state
title: "State — hivemind-substrate"
status: READY_FOR_SPEC
uat_status: UAT_FAILED_E4_APPROVED_FOR_SPEC
updated: 2026-12-06
---

# State — `hivemind-substrate`

Updated: 2026-12-06. Rewritten in place (`<= 60` lines strict).

## Position

- **Epic / phase:** `E3` (`E3.0..E3.3` + `PLAN-E33-STAB-01` as-built at `73292a4`; live UAT failed per [`RF-SUB-11`](./research/RF-SUB-11-live-session-forensics-and-e3-premise-failure.md)) -> **Epic `E4` redesign approved for `SPEC-E4-01`** (`D-E4-1..D-E4-8` ratified in [`decisions.tsv`](./decisions.tsv) `#24`; `ADR-009..013` remain `proposed` until `SPEC-E4-01` independent `spec-review`)
- **Status:** `READY_FOR_SPEC` *(decisions `D-E4-1..D-E4-8` settled; `D-E4-7` pending pre-`E4.4` Bun ONNX spike)* · **Owner acceptance:** `UAT_FAILED` (E3 premise & backend falsified; E4 approved for spec)
- **Git anchors:** `main` (`73292a4` as-built E3) · rollback refs `archive/e2-baseline` (`e00d212`) & `archive/e2-gui-wip` (`1150534`)
- **Snapshot:** `.local-builds/42ad5d6d9db9e90855c8c56e27489ced89eb6f52a5bcdd5a10abb0a77f5f2f39`

## Last Landed & Forensic Redesign Snapshot

- **Live UAT Forensics ([`RF-SUB-11`](./research/RF-SUB-11-live-session-forensics-and-e3-premise-failure.md)):** Dissected `session-1.json` (`quiet-engine`), `session-2.json` (`cosmic-rocket`), live `opencode.db` (`0` truly live-busy vs `1,293` phantom `"running"`), live `control-plane.sqlite` (`69.7 MB`, `work_unit=0`, `0/680` attributed commits, `module_node=1`, `learned_pattern=0`, `verification_receipt=0` on substrate / `timeout` mislabeled `"Outdated"` on steward, `1,555` `.audit/` noise rows), `handoff.ts` + `composer-pill.tsx:360` bugs, `project-routes.ts` `Behind (clean)` bleed, and `agy 1.5.25` `eager: true` MCP drop. Empirical benchmarks verified: `opencode@v2` `913k`-LOC Atlas (`286–838 ms` cold / `2.24 ms` inc / `2.66 MB`) and Bun `vectors.sqlite` `int8` palace scan (`9.63 MB` / `20k` chunks / `10` repos; `1.19 ms` cold room / `0.89 ms` warm [`7.25 ms` cold] wing / `6.98 ms` warm [`24.49 ms` cold] 10-repo).
- **Ratified E4 Redesign Suite (`approved_for_spec`):** [`PRODUCT-REDESIGN-E4.md`](./architecture/PRODUCT-REDESIGN-E4.md) (`J1..J4`, `E4.1..E4.5`, `D-E4-1..D-E4-8` ratified), [`DOMAIN-MODEL-E4.md`](./architecture/DOMAIN-MODEL-E4.md) (`9` `LivingArtifact` families, nested `WorkflowLoop`s, `EQL-1..EQL-5`, 6-factor staleness/conflict, `MemoryPalace` + Dual Main/Subagent `SessionWarmUp`, `S1..S14` + refreshed [`GLOSSARY.md`](../GLOSSARY.md)), [`CODEBASE-DESIGN-E4.md`](./architecture/CODEBASE-DESIGN-E4.md) (`25`-object Zero-Orphan Ecosystem Matrix verified in `bun:sqlite` with `0` FK errors / `0` unindexed `SCAN`s, relevance-gated 4-signal RRF, `control-plane.sqlite` + `vectors.sqlite`, 4-skill `.agents/skills/**` pack, strict `4`-tool MCP via `ctx.mcp.transform`), and proposed [`ADR-009..013`](./architecture/INDEX.md).
- **`.planning/` Housekeeping:** Archived `9` superseded E1/E2 phase directories, `9` E1/E2 research dossiers (`RF-SUB-01..09`), `6` E1/E2 architecture docs, and early E3 redesign doc into [`.planning/archive/`](./archive/README.md); added [`architecture/INDEX.md`](./architecture/INDEX.md) and [`phases/INDEX.md`](./phases/INDEX.md). As-built E3 `CONTROL-PLANE-BLUEPRINT.md`, `ADR-007`, `ADR-008`, and `SPEC.md` remain intact for live `test/boundaries.test.ts`.

## Blockers & Human Gates

- **Settled E4 decisions (`decisions.tsv` `#24`):** `D-E4-1..D-E4-8` ratified (`2026-12-06`) using `PRODUCT-REDESIGN-E4.md` §8 recommended defaults (`D-E4-7` pending pre-`E4.4` Bun ONNX spike confirmation for `LocalEmbedder` real encoding latency & corpus `R@5`).
- **External / protected gates still requiring explicit authorization:** remote `git push`, GitHub tracker writes, sibling `../hivemind-steward-oc-devin-dev` `D5` passthrough, and stale worktree `hivemind-substrate-prototype-change-trace`.

## Next Action

- Run the **pre-`E4.4` Bun ONNX spike** (`all-MiniLM-L6-v2` int8 encoding latency & corpus `R@5`) and author `.planning/SPEC.md` (`SPEC-E4-01` via `to-spec`) -> independent `spec-review` -> `ADR-009..013` acceptance -> `/to-tickets` (`E4.1..E4.5`).
