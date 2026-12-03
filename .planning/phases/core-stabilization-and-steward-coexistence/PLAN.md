---
id: PLAN-CTL0
kind: plan
uri: hm://coding-projects/hivemind-substrate/phases/core-stabilization-and-steward-coexistence/PLAN
title: "Phase E2.0 Plan — Core Stabilization & Steward Coexistence"
status: ready_for_tdd
phase: core-stabilization-and-steward-coexistence
date: 2026-12-04
requirements: [REQ-CTL-01, REQ-CTL-02, REQ-CTL-03, REQ-CTL-04]
adr_anchors: [ADR-004, ADR-006]
---

# Phase E2.0 Plan — Core Stabilization & Steward Coexistence (`core-stabilization-and-steward-coexistence`)

- **Authoritative Spec:** [`.planning/SPEC.md`](../../SPEC.md) (`SPEC-CTL-01`: `REQ-CTL-01`, `REQ-CTL-02`, `REQ-CTL-03`, `REQ-CTL-04`)
- **Blueprint & ADRs:** [`CONTROL-PLANE-BLUEPRINT.md`](../../architecture/CONTROL-PLANE-BLUEPRINT.md) · `ADR-004`, `ADR-006`
- **Independent Spec Review:** [`SPEC-REVIEW.md`](../../reviews/SPEC-REVIEW.md) (`PASS`)
- **Ticket Index:** [`TICKET-INDEX.md`](./TICKET-INDEX.md) (6 tracer-bullet TDD tickets)

## Phase Objective

Fix P0 session_part/kv blindness, harden all 5 src/changes/ bugs, eliminate sync-on-read via BEGIN IMMEDIATE + .writer.lock + coalesced effect_outbox, enforce < 2 ms Steward-scoped context hook + cache-safe instructions.entry.put + compaction yield, split core monoliths < 600 LOC, and ship the thin 6-tool plugin & readonly CLI.

## Execution Order & Shared-Write Serialization

- **Serialization:** `src/honeycomb/schema-ddl.ts`, `src/archive/types.ts`, `src/plugin.ts`, and `test/helpers.ts` serialize along the CTL0-01 -> CTL0-02 -> {CTL0-03, CTL0-04} -> CTL0-05 -> CTL0-06 dependency chain.
- **TDD Discipline:** Every ticket executes RED -> GREEN -> refactor through public module seams (`tdd`), followed by 1 independent `code-review`, at most 1 consolidated remediation, project verification gate (`bun test && bun run typecheck && bun run build`), and `atomic-git-commit`.

| Order | Ticket | Type | Depends On | Automated Gate |
|---|---|---|---|---|
| 1 | [`CTL0-01`](./tickets/CTL0-01-live-gate-v244-steward-coload-and-boundary-guard.md) | `gate` | none | `bun test test/boundaries.test.ts test/live-gate-e20.test.ts && bun run typecheck` |
| 2 | [`CTL0-02`](./tickets/CTL0-02-session-part-steward-kv-and-spine-split.md) | `feature` | `CTL0-01` | `bun test test/source.test.ts test/normalize.test.ts test/snapshots-spills.test.ts test/boundaries.test.ts && bun run typecheck` |
| 3 | [`CTL0-03`](./tickets/CTL0-03-changes-attribution-hardening-and-model-split.md) | `feature` | `CTL0-02` | `bun test test/trace-action.test.ts test/boundaries.test.ts && bun run typecheck` |
| 4 | [`CTL0-04`](./tickets/CTL0-04-wal-single-writer-outbox-and-index-db-split.md) | `feature` | `CTL0-02` | `bun test test/persist.test.ts test/outbox-wal.test.ts test/boundaries.test.ts && bun run typecheck` |
| 5 | [`CTL0-05`](./tickets/CTL0-05-steward-scoped-context-hook-valve-split-and-blob-resolver.md) | `feature` | `CTL0-04` | `bun test test/valve.test.ts test/compaction-continuity.test.ts test/boundaries.test.ts && bun run typecheck` |
| 6 | [`CTL0-06`](./tickets/CTL0-06-thin-plugin-6tool-router-zero-sync-on-read-and-cli-split.md) | `feature` | `CTL0-03`, `CTL0-04`, `CTL0-05` | `bun test test/plugin.test.ts test/tui-cli.test.ts test/boundaries.test.ts && bun run typecheck && bun run build` |
