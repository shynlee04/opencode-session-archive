---
id: TICKET-INDEX-CTL3
kind: ticket-index
uri: hm://coding-projects/hivemind-substrate/phases/agent-code-and-test-intelligence/TICKET-INDEX
title: "Ticket Index: Phase E2.3 — agent-code-and-test-intelligence"
status: engineering_verified
phase: agent-code-and-test-intelligence
date: 2026-12-04
---

# Ticket Index: Phase E2.3 — `agent-code-and-test-intelligence`

- **Spec:** [`.planning/SPEC.md`](../../SPEC.md) (`SPEC-CTL-01`: `REQ-CTL-04`, `REQ-CTL-08`)
- **Independent Review:** [`SPEC-REVIEW.md`](../../reviews/SPEC-REVIEW.md) (`PASS`)
- **ADRs:** [`ADR-003`](../../architecture/ADR-003-bun-native-codebase-structural-graph.md), [`ADR-006`](../../architecture/ADR-006-dual-persona-ux-and-progressive-l1-l3-budget.md)

## Dependency Graph & Frontier

```mermaid
graph TD
  CTL301["CTL3-01: CodeLanguageAnalyzer seam, ast-skeleton.ts split (< 600 LOC), 3-sector graph parity & outbox L1 indexing (REQ-CTL-04, REQ-CTL-08)"]
  CTL006 --> CTL301
  CTL302["CTL3-02: Agent-only substrate.intel.{overview,impact,similar,drift}, <= 180-tok JIT read footer & trace/brief parity (REQ-CTL-08)"]
  CTL301 --> CTL302
```

| ID | Title | Requirements | Depends on | Write Lease | Automated Check | Status |
|---|---|---|---|---|---|---|
| [`CTL3-01`](./tickets/CTL3-01-code-language-analyzer-3sector-parity-and-ast-split.md) | CodeLanguageAnalyzer seam, ast-skeleton.ts split (< 600 LOC), 3-sector graph parity & outbox L1 indexing | `REQ-CTL-04`, `REQ-CTL-08` | `CTL0-06` | `src/honeycomb/analyzer-contract.ts`, `src/honeycomb/ts-bun-analyzer.ts`, `src/honeycomb/skeleton-renderer.ts`, `src/honeycomb/ast-skeleton.ts`, +6 more | `bun test test/ast-skeleton.test.ts test/pagerank-cochange.test.ts test/boundaries.test.ts && bun run typecheck` | `engineering_verified` |
| [`CTL3-02`](./tickets/CTL3-02-agent-intel-tools-and-jit-read-footer.md) | Agent-only substrate.intel.{overview,impact,similar,drift}, <= 180-tok JIT read footer & trace/brief parity | `REQ-CTL-08` | `CTL3-01` | `src/honeycomb/intel-queries.ts`, `src/honeycomb/index.ts`, `src/opencode/tool-router.ts`, `src/opencode/lifecycle-hooks.ts`, +3 more | `bun test test/intel-tools.test.ts test/brief.test.ts && bun run typecheck` | `engineering_verified` |
