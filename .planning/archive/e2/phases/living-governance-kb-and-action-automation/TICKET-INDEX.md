---
id: TICKET-INDEX-CTL4
kind: ticket-index
uri: hm://coding-projects/hivemind-substrate/phases/living-governance-kb-and-action-automation/TICKET-INDEX
title: "Ticket Index: Phase E2.4 — living-governance-kb-and-action-automation"
status: engineering_verified
phase: living-governance-kb-and-action-automation
date: 2026-12-04
---

# Ticket Index: Phase E2.4 — `living-governance-kb-and-action-automation`

- **Spec:** [`.planning/SPEC.md`](../../SPEC.md) (`SPEC-CTL-01`: `REQ-CTL-02`, `REQ-CTL-09`)
- **Independent Review:** [`SPEC-REVIEW.md`](../../reviews/SPEC-REVIEW.md) (`PASS`)
- **ADRs:** [`ADR-006`](../../architecture/ADR-006-dual-persona-ux-and-progressive-l1-l3-budget.md)

## Dependency Graph & Frontier

```mermaid
graph TD
  CTL401["CTL4-01: L2 GovernanceReadiness, YAML + hm:// governance graph, async <= 600-tok onboarding & l2.drift_audit (REQ-CTL-09, REQ-CTL-02)"]
  CTL102 --> CTL401
  CTL302 --> CTL401
  CTL402["CTL4-02: L3 kb_error_pattern, reference pin-drift, 3:Actions nudges & tamper-evident substrate.gov verify gate (REQ-CTL-09)"]
  CTL401 --> CTL402
```

| ID | Title | Requirements | Depends on | Write Lease | Automated Check | Status |
|---|---|---|---|---|---|---|
| [`CTL4-01`](./tickets/CTL4-01-l2-governance-readiness-frontmatter-graph-and-onboarding.md) | L2 GovernanceReadiness, YAML + hm:// governance graph, async <= 600-tok onboarding & l2.drift_audit | `REQ-CTL-09`, `REQ-CTL-02` | `CTL1-02`, `CTL3-02` | `src/governance/readiness.ts`, `src/governance/frontmatter-graph.ts`, `src/governance/onboarding.ts`, `src/governance/index.ts`, +2 more | `bun test test/governance-l2.test.ts && bun run typecheck` | `engineering_verified` |
| [`CTL4-02`](./tickets/CTL4-02-l3-kb-error-patterns-pin-drift-nudges-and-closeout-gate.md) | L3 kb_error_pattern, reference pin-drift, 3:Actions nudges & tamper-evident substrate.gov verify gate | `REQ-CTL-09` | `CTL4-01` | `src/governance/closeout-gate.ts`, `src/governance/index.ts`, `src/kb/error-patterns.ts`, `src/kb/reference-pins.ts`, +4 more | `bun test test/governance-closeout-kb.test.ts && bun run typecheck` | `engineering_verified` |
