---
id: PLAN-CTL5
kind: plan
uri: hm://coding-projects/hivemind-substrate/phases/hybrid-daemon-rrf-recall-and-tier2-harnesses/PLAN
title: "Phase E2.5 Plan — Hybrid Local Daemon, 3-Way RRF Recall & Tier-2 8-Harness Adapters"
status: ready_for_tdd
phase: hybrid-daemon-rrf-recall-and-tier2-harnesses
date: 2026-12-04
requirements: [REQ-CTL-04, REQ-CTL-07, REQ-CTL-10, REQ-CTL-11]
adr_anchors: [ADR-004, ADR-005, ADR-006]
---

# Phase E2.5 Plan — Hybrid Local Daemon, 3-Way RRF Recall & Tier-2 8-Harness Adapters (`hybrid-daemon-rrf-recall-and-tier2-harnesses`)

- **Authoritative Spec:** [`.planning/SPEC.md`](../../SPEC.md) (`SPEC-CTL-01`: `REQ-CTL-04`, `REQ-CTL-07`, `REQ-CTL-10`, `REQ-CTL-11`)
- **Blueprint & ADRs:** [`CONTROL-PLANE-BLUEPRINT.md`](../../architecture/CONTROL-PLANE-BLUEPRINT.md) · `ADR-004`, `ADR-005`, `ADR-006`
- **Independent Spec Review:** [`SPEC-REVIEW.md`](../../reviews/SPEC-REVIEW.md) (`PASS`)
- **Ticket Index:** [`TICKET-INDEX.md`](./TICKET-INDEX.md) (3 tracer-bullet TDD tickets)

## Phase Objective

Extract single-writer substrate-daemon (setCustomSQLite/sqlite-vec + Float32Array fallback, web-tree-sitter/@ast-grep/napi, MCP + loopback HTTP/WS replay cursor), split semantic-digest.ts (< 600 LOC) into incremental FTS5 + 3-way RRF recall (k = 60, < 25 ms p95, zero child->root collapse, 2-way offline fallback) + hard-capped resolve, and ship Tier-2 harness TrajectoryAdapters (Claude Code, Codex, Cursor, T3 Code) without coupling to UNKNOWN/UNVERIFIED private stores.

## Execution Order & Shared-Write Serialization

- **Serialization:** `src/daemon/server.ts`, `src/opencode/tool-router.ts`, and `test/boundaries.test.ts` serialize CTL5-01 -> CTL5-02 -> CTL5-03.
- **TDD Discipline:** Every ticket executes RED -> GREEN -> refactor through public module seams (`tdd`), followed by 1 independent `code-review`, at most 1 consolidated remediation, project verification gate (`bun test && bun run typecheck && bun run build`), and `atomic-git-commit`.

| Order | Ticket | Type | Depends On | Automated Gate |
|---|---|---|---|---|
| 1 | [`CTL5-01`](./tickets/CTL5-01-live-gate-substrate-daemon-native-engines-and-tier2-fixtures.md) | `gate` | `CTL2-02`, `CTL3-02`, `CTL4-02` | `bun test test/daemon-live-gate.test.ts && bun run typecheck` |
| 2 | [`CTL5-02`](./tickets/CTL5-02-rrf-recall-incremental-fts-and-semantic-digest-split.md) | `feature` | `CTL5-01` | `bun test test/semantic-digest.test.ts test/rrf-recall.test.ts test/boundaries.test.ts && bun run typecheck` |
| 3 | [`CTL5-03`](./tickets/CTL5-03-tier2-8harness-trajectory-adapters-and-live-handoff.md) | `feature` | `CTL5-01`, `CTL5-02` | `bun test test/tier2-adapters.test.ts test/boundaries.test.ts && bun run typecheck` |
