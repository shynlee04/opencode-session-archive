---
id: PLAN-CTL1
kind: plan
uri: hm://coding-projects/hivemind-substrate/phases/human-coordination-cockpit-and-nl-steering/PLAN
title: "Phase E2.1 Plan — Human Coordination Cockpit & Natural-Language Steering"
status: ready_for_tdd
phase: human-coordination-cockpit-and-nl-steering
date: 2026-12-04
requirements: [REQ-CTL-05, REQ-CTL-06]
adr_anchors: [ADR-006]
---

# Phase E2.1 Plan — Human Coordination Cockpit & Natural-Language Steering (`human-coordination-cockpit-and-nl-steering`)

- **Authoritative Spec:** [`.planning/SPEC.md`](../../SPEC.md) (`SPEC-CTL-01`: `REQ-CTL-05`, `REQ-CTL-06`)
- **Blueprint & ADRs:** [`CONTROL-PLANE-BLUEPRINT.md`](../../architecture/CONTROL-PLANE-BLUEPRINT.md) · `ADR-006`
- **Independent Spec Review:** [`SPEC-REVIEW.md`](../../reviews/SPEC-REVIEW.md) (`PASS`)
- **Ticket Index:** [`TICKET-INDEX.md`](./TICKET-INDEX.md) (2 tracer-bullet TDD tickets)

## Phase Objective

Replace the mechanical E1 TUI with the zero-leak 4-tab Human Coordination Cockpit (1:Agents, 2:Timeline, 3:Actions, 4:Harnesses), 4-row plain-English sidebar, <= 65-char pill, dynamic NL intent router, live @opencode/client@2.4.4 permission/steer/interrupt dispatch, and bounded async [y] impacted-test runner.

## Execution Order & Shared-Write Serialization

- **Serialization:** `src/rpc.ts`, `tui.tsx`, and `scripts/build.ts` serialize CTL1-01 -> CTL1-02.
- **TDD Discipline:** Every ticket executes RED -> GREEN -> refactor through public module seams (`tdd`), followed by 1 independent `code-review`, at most 1 consolidated remediation, project verification gate (`bun test && bun run typecheck && bun run build`), and `atomic-git-commit`.

| Order | Ticket | Type | Depends On | Automated Gate |
|---|---|---|---|---|
| 1 | [`CTL1-01`](./tickets/CTL1-01-live-gate-client-dispatch-nl-router-and-cockpit-rpc.md) | `gate` | `CTL0-06` | `bun test test/cockpit-control.test.ts test/boundaries.test.ts && bun run typecheck` |
| 2 | [`CTL1-02`](./tickets/CTL1-02-zero-leak-4tab-human-coordination-cockpit-tui.md) | `feature` | `CTL1-01` | `bun test test/tui-rpc.test.ts test/tui-cli.test.ts test/boundaries.test.ts && bun run typecheck && bun run build` |
