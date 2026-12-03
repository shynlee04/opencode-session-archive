---
id: STATE
kind: state
uri: hm://coding-projects/hivemind-substrate/state
title: "State — hivemind-substrate"
status: TICKETED_READY_FOR_E2_0_IMPLEMENTATION
updated: 2026-12-04
---

# State — `hivemind-substrate`

## Current Position

- **Stage:** **`TICKETED_READY_FOR_E2_0_IMPLEMENTATION`** (Spec `PASS`, pre-ticketing `v2.4.4`/`0.9.12` stack sweep + dead-code cleanup + `opencode.json` inheritance/17 references + refreshed local stack skills + `E2.0..E2.5` `/to-tickets` slicing complete).
- **Verified Stack Baseline:** `@opencode/{client,plugin,theme}@2.4.4`, `@opentui/{core,solid}@0.9.12`, `solid-js@1.9.17`, `bun@1.4.5` (`bun-types@1.4.5`), `typescript@5.9.3`. `bun test` (`144 pass, 1 skip, 0 fail`), `bun run typecheck` (`0` errors), `bun run build` (`dist/session-archive.ts`, `0` non-builtin imports).
- **Active Frontier (`17` TDD tickets, `11/11` `REQ-CTL-01..11` covered, acyclic DAG, `github_issue: null`):**
  - **Frontier Root (`E2.0`):** [`CTL0-01`](./phases/core-stabilization-and-steward-coexistence/tickets/CTL0-01-live-gate-v244-steward-coload-and-boundary-guard.md) (Live Gate: `2.4.4` `instructions.entry`, Steward co-load, `0.9.12` `KeymapLayer` + `test/boundaries.test.ts`), followed by `CTL0-02..06`.
  - **Downstream Phases:** `E2.1` (`CTL1-01..02`), `E2.2` (`CTL2-01..02`), `E2.3` (`CTL3-01..02`), `E2.4` (`CTL4-01..02`), `E2.5` (`CTL5-01..03`).
- **Legacy `E1` Disposition (`DEC-06`):** `E1.1..E1.3` `SPEC`/`PLAN`/`TICKET-INDEX`/`UAT` and `VSC-R6` are marked `superseded` in-place; obsolete `scratch/prototypes/`, legacy `.opencode/`, and `80 MB` `v2.0.18` XML are purged.

## Authoritative Artifacts

- Spec, Review & Blueprint: [`.planning/SPEC.md`](./SPEC.md) (`SPEC-CTL-01`) · [`.planning/reviews/SPEC-REVIEW.md`](./reviews/SPEC-REVIEW.md) (`PASS`) · [`.planning/architecture/CONTROL-PLANE-BLUEPRINT.md`](./architecture/CONTROL-PLANE-BLUEPRINT.md)
- Settled ADRs & Log: [`.planning/decisions.tsv`](./decisions.tsv) (`#1..15`) · [`ADR-004`](./architecture/ADR-004-hybrid-daemon-and-steward-coplugin-boundary.md) · [`ADR-005`](./architecture/ADR-005-acp-registry-hybrid-and-tiered-harness-rollout.md) · [`ADR-006`](./architecture/ADR-006-dual-persona-ux-and-progressive-l1-l3-budget.md)
- Skeleton, Bridges & Research: [`.planning/PROJECT.md`](./PROJECT.md) · [`.planning/ROADMAP.md`](./ROADMAP.md) · [`STRUCTURE.md`](../STRUCTURE.md) · [`GLOSSARY.md`](../GLOSSARY.md) · [`.planning/research/INDEX.md`](./research/INDEX.md) · [`docs/agents/harness-and-agents.md`](../docs/agents/harness-and-agents.md) · [`opencode.json`](../opencode.json)

## Next Session Entry Point

1. Start TDD execution at frontier root **`CTL0-01`** ([`TICKET-INDEX.md`](./phases/core-stabilization-and-steward-coexistence/TICKET-INDEX.md)) and proceed AFK through `E2.0` (`CTL0-01..06`) -> `E2.1..E2.5` (`implement` / `tdd` -> 1-pass `code-review` -> verify -> `atomic-git-commit`).
2. Pending owner housekeeping calls (non-blocking): optional cleanup of untracked `../hivemind-substrate-prototype-change-trace` worktree (`5` Oct-20 files, `0` unmerged commits) and target GitHub remote/labels if syncing `CTL0..CTL5` issues remotely.
