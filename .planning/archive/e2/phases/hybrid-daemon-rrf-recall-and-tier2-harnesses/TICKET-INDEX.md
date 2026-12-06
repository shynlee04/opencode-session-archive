---
id: TICKET-INDEX-CTL5
kind: ticket-index
uri: hm://coding-projects/hivemind-substrate/phases/hybrid-daemon-rrf-recall-and-tier2-harnesses/TICKET-INDEX
title: "Ticket Index: Phase E2.5 — hybrid-daemon-rrf-recall-and-tier2-harnesses"
status: engineering_verified
phase: hybrid-daemon-rrf-recall-and-tier2-harnesses
date: 2026-12-04
---

# Ticket Index: Phase E2.5 — `hybrid-daemon-rrf-recall-and-tier2-harnesses`

- **Spec:** [`.planning/SPEC.md`](../../SPEC.md) (`SPEC-CTL-01`: `REQ-CTL-04`, `REQ-CTL-07`, `REQ-CTL-10`, `REQ-CTL-11`)
- **Independent Review:** [`SPEC-REVIEW.md`](../../reviews/SPEC-REVIEW.md) (`PASS`)
- **ADRs:** [`ADR-004`](../../architecture/ADR-004-hybrid-daemon-and-steward-coplugin-boundary.md), [`ADR-005`](../../architecture/ADR-005-acp-registry-hybrid-and-tiered-harness-rollout.md), [`ADR-006`](../../architecture/ADR-006-dual-persona-ux-and-progressive-l1-l3-budget.md)

## Dependency Graph & Frontier

```mermaid
graph TD
  CTL501["CTL5-01: Live Gate: substrate-daemon (setCustomSQLite/WAL/MCP/HTTP-WS replay), native engines & Tier-2 wire fixtures (REQ-CTL-10, REQ-CTL-11)"]
  CTL202 --> CTL501
  CTL302 --> CTL501
  CTL402 --> CTL501
  CTL502["CTL5-02: Split semantic-digest.ts (< 600 LOC), incremental FTS5, 3-way RRF recall (< 25 ms) & hard-capped resolve (REQ-CTL-04, REQ-CTL-10)"]
  CTL501 --> CTL502
  CTL503["CTL5-03: Tier-2 8-harness TrajectoryAdapters (Claude, Codex, Cursor, T3 Code) & live Tier-2 handoff automation (REQ-CTL-11, REQ-CTL-07)"]
  CTL501 --> CTL503
  CTL502 --> CTL503
```

| ID | Title | Requirements | Depends on | Write Lease | Automated Check | Status |
|---|---|---|---|---|---|---|
| [`CTL5-01`](./tickets/CTL5-01-live-gate-substrate-daemon-native-engines-and-tier2-fixtures.md) | Live Gate: substrate-daemon (setCustomSQLite/WAL/MCP/HTTP-WS replay), native engines & Tier-2 wire fixtures | `REQ-CTL-10`, `REQ-CTL-11` | `CTL2-02`, `CTL3-02`, `CTL4-02` | `src/daemon/server.ts`, `src/daemon/daemon-ctl.ts`, `src/daemon/effect-worker.ts`, `src/daemon/mcp.ts`, +3 more | `bun test test/daemon-live-gate.test.ts && bun run typecheck` | `engineering_verified` |
| [`CTL5-02`](./tickets/CTL5-02-rrf-recall-incremental-fts-and-semantic-digest-split.md) | Split semantic-digest.ts (< 600 LOC), incremental FTS5, 3-way RRF recall (< 25 ms) & hard-capped resolve | `REQ-CTL-04`, `REQ-CTL-10` | `CTL5-01` | `src/viewports/digest-incremental.ts`, `src/viewports/rrf-recall.ts`, `src/viewports/semantic-digest.ts`, `src/viewports/index.ts`, +4 more | `bun test test/semantic-digest.test.ts test/rrf-recall.test.ts test/boundaries.test.ts && bun run typecheck` | `engineering_verified` |
| [`CTL5-03`](./tickets/CTL5-03-tier2-8harness-trajectory-adapters-and-live-handoff.md) | Tier-2 8-harness TrajectoryAdapters (Claude, Codex, Cursor, T3 Code) & live Tier-2 handoff automation | `REQ-CTL-11`, `REQ-CTL-07` | `CTL5-01`, `CTL5-02` | `src/daemon/adapters/claude-code.ts`, `src/daemon/adapters/codex.ts`, `src/daemon/adapters/cursor.ts`, `src/daemon/adapters/t3code.ts`, +5 more | `bun test test/tier2-adapters.test.ts test/boundaries.test.ts && bun run typecheck` | `engineering_verified` |
