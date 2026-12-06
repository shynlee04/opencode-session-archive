---
id: PLAN-CTL4
kind: plan
uri: hm://coding-projects/hivemind-substrate/phases/living-governance-kb-and-action-automation/PLAN
title: "Phase E2.4 Plan — Living Governance (L2), Grounded KB (L3) & Action Automation"
status: ready_for_tdd
phase: living-governance-kb-and-action-automation
date: 2026-12-04
requirements: [REQ-CTL-02, REQ-CTL-09]
adr_anchors: [ADR-006]
---

# Phase E2.4 Plan — Living Governance (L2), Grounded KB (L3) & Action Automation (`living-governance-kb-and-action-automation`)

- **Authoritative Spec:** [`.planning/SPEC.md`](../../SPEC.md) (`SPEC-CTL-01`: `REQ-CTL-02`, `REQ-CTL-09`)
- **Blueprint & ADRs:** [`CONTROL-PLANE-BLUEPRINT.md`](../../architecture/CONTROL-PLANE-BLUEPRINT.md) · `ADR-006`
- **Independent Spec Review:** [`SPEC-REVIEW.md`](../../reviews/SPEC-REVIEW.md) (`PASS`)
- **Ticket Index:** [`TICKET-INDEX.md`](./TICKET-INDEX.md) (2 tracer-bullet TDD tickets)

## Phase Objective

Implement non-destructive L2 GovernanceReadiness, YAML + hm:// governance_doc/governance_edge graph, async <= 600-tok cache-safe instructions.entry onboarding, L3 grounded kb_error_pattern and resolve-references pin-drift detection, 3:Actions workflow nudges, and the tamper-evident substrate.gov verify closeout receipt gate.

## Execution Order & Shared-Write Serialization

- **Serialization:** `src/opencode/tool-router.ts`, `src/opencode/lifecycle-hooks.ts`, and `src/tui/actions-tab.tsx` serialize CTL4-01 -> CTL4-02.
- **TDD Discipline:** Every ticket executes RED -> GREEN -> refactor through public module seams (`tdd`), followed by 1 independent `code-review`, at most 1 consolidated remediation, project verification gate (`bun test && bun run typecheck && bun run build`), and `atomic-git-commit`.

| Order | Ticket | Type | Depends On | Automated Gate |
|---|---|---|---|---|
| 1 | [`CTL4-01`](./tickets/CTL4-01-l2-governance-readiness-frontmatter-graph-and-onboarding.md) | `feature` | `CTL1-02`, `CTL3-02` | `bun test test/governance-l2.test.ts && bun run typecheck` |
| 2 | [`CTL4-02`](./tickets/CTL4-02-l3-kb-error-patterns-pin-drift-nudges-and-closeout-gate.md) | `feature` | `CTL4-01` | `bun test test/governance-closeout-kb.test.ts && bun run typecheck` |
