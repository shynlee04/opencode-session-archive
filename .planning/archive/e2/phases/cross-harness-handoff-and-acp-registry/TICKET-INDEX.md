---
id: TICKET-INDEX-CTL2
kind: ticket-index
uri: hm://coding-projects/hivemind-substrate/phases/cross-harness-handoff-and-acp-registry/TICKET-INDEX
title: "Ticket Index: Phase E2.2 — cross-harness-handoff-and-acp-registry"
status: engineering_verified
phase: cross-harness-handoff-and-acp-registry
date: 2026-12-04
---

# Ticket Index: Phase E2.2 — `cross-harness-handoff-and-acp-registry`

- **Spec:** [`.planning/SPEC.md`](../../SPEC.md) (`SPEC-CTL-01`: `REQ-CTL-04`, `REQ-CTL-07`, `REQ-CTL-11`)
- **Independent Review:** [`SPEC-REVIEW.md`](../../reviews/SPEC-REVIEW.md) (`PASS`)
- **ADRs:** [`ADR-004`](../../architecture/ADR-004-hybrid-daemon-and-steward-coplugin-boundary.md), [`ADR-005`](../../architecture/ADR-005-acp-registry-hybrid-and-tiered-harness-rollout.md)

## Dependency Graph & Frontier

```mermaid
graph TD
  CTL201["CTL2-01: Shared @hivemind/acp-contract seam & Hybrid ACP Registry resolver (quarantine, 3-state integrity, overrides) (REQ-CTL-11)"]
  CTL006 --> CTL201
  CTL202["CTL2-02: Split continuity.ts (< 600 LOC), read-only compaction packet & one-keystroke cross-harness HandoffPacket (REQ-CTL-04, REQ-CTL-07)"]
  CTL102 --> CTL202
  CTL201 --> CTL202
```

| ID | Title | Requirements | Depends on | Write Lease | Automated Check | Status |
|---|---|---|---|---|---|---|
| [`CTL2-01`](./tickets/CTL2-01-acp-contract-and-hybrid-acp-registry-resolver.md) | Shared @hivemind/acp-contract seam & Hybrid ACP Registry resolver (quarantine, 3-state integrity, overrides) | `REQ-CTL-11` | `CTL0-06` | `packages/acp-contract/index.ts`, `packages/acp-contract/registry-types.ts`, `packages/acp-contract/events.ts`, `packages/acp-contract/spellings.ts`, +6 more | `bun test test/acp-registry.test.ts test/boundaries.test.ts && bun run typecheck` | `engineering_verified` |
| [`CTL2-02`](./tickets/CTL2-02-handoff-packet-compaction-continuity-and-continuity-split.md) | Split continuity.ts (< 600 LOC), read-only compaction packet & one-keystroke cross-harness HandoffPacket | `REQ-CTL-04`, `REQ-CTL-07` | `CTL1-02`, `CTL2-01` | `src/viewports/compaction-packet.ts`, `src/viewports/continuity-queries.ts`, `src/viewports/provenance-view.ts`, `src/viewports/continuity.ts`, +6 more | `bun test test/continuity.test.ts test/handoff.test.ts test/boundaries.test.ts && bun run typecheck` | `engineering_verified` |
