---
id: PLAN-CTL3
kind: plan
uri: hm://coding-projects/hivemind-substrate/phases/agent-code-and-test-intelligence/PLAN
title: "Phase E2.3 Plan — Agent-Only Code & Test Intelligence (L1)"
status: ready_for_tdd
phase: agent-code-and-test-intelligence
date: 2026-12-04
requirements: [REQ-CTL-04, REQ-CTL-08]
adr_anchors: [ADR-003, ADR-006]
---

# Phase E2.3 Plan — Agent-Only Code & Test Intelligence (L1) (`agent-code-and-test-intelligence`)

- **Authoritative Spec:** [`.planning/SPEC.md`](../../SPEC.md) (`SPEC-CTL-01`: `REQ-CTL-04`, `REQ-CTL-08`)
- **Blueprint & ADRs:** [`CONTROL-PLANE-BLUEPRINT.md`](../../architecture/CONTROL-PLANE-BLUEPRINT.md) · `ADR-003`, `ADR-006`
- **Independent Spec Review:** [`SPEC-REVIEW.md`](../../reviews/SPEC-REVIEW.md) (`PASS`)
- **Ticket Index:** [`TICKET-INDEX.md`](./TICKET-INDEX.md) (2 tracer-bullet TDD tickets)

## Phase Objective

Decompose ast-skeleton.ts (< 600 LOC) behind CodeLanguageAnalyzer, enforce 3-sector Planning <-> Code <-> Test parity across cochange and structural graphs, wire async effect_outbox indexing into code_call_edge/test_impact_edge/code_fingerprint, and ship bounded agent-only substrate.intel.{overview,impact,similar,drift} + <= 180-tok execute.after JIT read footers.

## Execution Order & Shared-Write Serialization

- **Serialization:** `src/honeycomb/index.ts` and `src/opencode/tool-router.ts` serialize CTL3-01 -> CTL3-02.
- **TDD Discipline:** Every ticket executes RED -> GREEN -> refactor through public module seams (`tdd`), followed by 1 independent `code-review`, at most 1 consolidated remediation, project verification gate (`bun test && bun run typecheck && bun run build`), and `atomic-git-commit`.

| Order | Ticket | Type | Depends On | Automated Gate |
|---|---|---|---|---|
| 1 | [`CTL3-01`](./tickets/CTL3-01-code-language-analyzer-3sector-parity-and-ast-split.md) | `feature` | `CTL0-06` | `bun test test/ast-skeleton.test.ts test/pagerank-cochange.test.ts test/boundaries.test.ts && bun run typecheck` |
| 2 | [`CTL3-02`](./tickets/CTL3-02-agent-intel-tools-and-jit-read-footer.md) | `feature` | `CTL3-01` | `bun test test/intel-tools.test.ts test/brief.test.ts && bun run typecheck` |
