---
id: PLAN-CTL2
kind: plan
uri: hm://coding-projects/hivemind-substrate/phases/cross-harness-handoff-and-acp-registry/PLAN
title: "Phase E2.2 Plan — Cross-Harness Handoff & Hybrid ACP Registry"
status: ready_for_tdd
phase: cross-harness-handoff-and-acp-registry
date: 2026-12-04
requirements: [REQ-CTL-04, REQ-CTL-07, REQ-CTL-11]
adr_anchors: [ADR-004, ADR-005]
---

# Phase E2.2 Plan — Cross-Harness Handoff & Hybrid ACP Registry (`cross-harness-handoff-and-acp-registry`)

- **Authoritative Spec:** [`.planning/SPEC.md`](../../SPEC.md) (`SPEC-CTL-01`: `REQ-CTL-04`, `REQ-CTL-07`, `REQ-CTL-11`)
- **Blueprint & ADRs:** [`CONTROL-PLANE-BLUEPRINT.md`](../../architecture/CONTROL-PLANE-BLUEPRINT.md) · `ADR-004`, `ADR-005`
- **Independent Spec Review:** [`SPEC-REVIEW.md`](../../reviews/SPEC-REVIEW.md) (`PASS`)
- **Ticket Index:** [`TICKET-INDEX.md`](./TICKET-INDEX.md) (2 tracer-bullet TDD tickets)

## Phase Objective

Extract the shared zero-runtime-dep @hivemind/acp-contract seam, ship the Hybrid ACP Registry loader (quarantine.json merge, v1-verified matrix caveat, client-resolved RegistryHarnessId keying, 3-state ArtifactIntegrityVerdict, HarnessProfile local overrides), split continuity.ts (< 600 LOC), and deliver < 1,200-tok HandoffPacket + read-only CompactionContinuationPacket.

## Execution Order & Shared-Write Serialization

- **Serialization:** `package.json` subpath export `./acp-contract` in CTL2-01; `src/viewports/index.ts` and `src/tui/harnesses-tab.tsx` serialize CTL2-01 -> CTL2-02.
- **TDD Discipline:** Every ticket executes RED -> GREEN -> refactor through public module seams (`tdd`), followed by 1 independent `code-review`, at most 1 consolidated remediation, project verification gate (`bun test && bun run typecheck && bun run build`), and `atomic-git-commit`.

| Order | Ticket | Type | Depends On | Automated Gate |
|---|---|---|---|---|
| 1 | [`CTL2-01`](./tickets/CTL2-01-acp-contract-and-hybrid-acp-registry-resolver.md) | `feature` | `CTL0-06` | `bun test test/acp-registry.test.ts test/boundaries.test.ts && bun run typecheck` |
| 2 | [`CTL2-02`](./tickets/CTL2-02-handoff-packet-compaction-continuity-and-continuity-split.md) | `feature` | `CTL1-02`, `CTL2-01` | `bun test test/continuity.test.ts test/handoff.test.ts test/boundaries.test.ts && bun run typecheck` |
