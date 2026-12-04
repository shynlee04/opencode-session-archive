---
id: TICKET-INDEX-CTL0
kind: ticket-index
uri: hm://coding-projects/hivemind-substrate/phases/core-stabilization-and-steward-coexistence/TICKET-INDEX
title: "Ticket Index: Phase E2.0 — core-stabilization-and-steward-coexistence"
status: engineering_verified
phase: core-stabilization-and-steward-coexistence
date: 2026-12-04
---

# Ticket Index: Phase E2.0 — `core-stabilization-and-steward-coexistence`

- **Spec:** [`.planning/SPEC.md`](../../SPEC.md) (`SPEC-CTL-01`: `REQ-CTL-01`, `REQ-CTL-02`, `REQ-CTL-03`, `REQ-CTL-04`)
- **Independent Review:** [`SPEC-REVIEW.md`](../../reviews/SPEC-REVIEW.md) (`PASS`)
- **ADRs:** [`ADR-004`](../../architecture/ADR-004-hybrid-daemon-and-steward-coplugin-boundary.md), [`ADR-006`](../../architecture/ADR-006-dual-persona-ux-and-progressive-l1-l3-budget.md)

## Dependency Graph & Frontier

```mermaid
graph TD
  CTL001["CTL0-01: Live Gate: OpenCode v2.4.4 instructions.entry, Steward co-load, OpenTUI 0.9.12 KeymapLayer & boundary gate (REQ-CTL-02, REQ-CTL-04)"]
  CTL002["CTL0-02: Read-only session_part + Steward UTF-16BE kv ingestion, v2.4.4 fixture DDL & src/spine/ split (REQ-CTL-01, REQ-CTL-04)"]
  CTL001 --> CTL002
  CTL003["CTL0-03: Fix all 5 verified src/changes/ attribution bugs, 3-sector materiality & split model.ts (< 600 LOC) (REQ-CTL-01, REQ-CTL-04, REQ-CTL-08)"]
  CTL002 --> CTL003
  CTL004["CTL0-04: Single-writer WAL BEGIN IMMEDIATE + .writer.lock, coalesced effect_outbox & index-db.ts split (REQ-CTL-03, REQ-CTL-04)"]
  CTL002 --> CTL004
  CTL005["CTL0-05: Steward-scoped < 2 ms context hook, cache-safe instructions.entry, compaction yield & valve.ts split (REQ-CTL-02, REQ-CTL-04)"]
  CTL004 --> CTL005
  CTL006["CTL0-06: Thin src/plugin.ts (< 250 LOC) 6-tool router, zero sync-on-read, loud ValidationError & readonly cli.ts split (REQ-CTL-03, REQ-CTL-04)"]
  CTL003 --> CTL006
  CTL004 --> CTL006
  CTL005 --> CTL006
```

| ID | Title | Requirements | Depends on | Write Lease | Automated Check | Status |
|---|---|---|---|---|---|---|
| [`CTL0-01`](./tickets/CTL0-01-live-gate-v244-steward-coload-and-boundary-guard.md) | Live Gate: OpenCode v2.4.4 instructions.entry, Steward co-load, OpenTUI 0.9.12 KeymapLayer & boundary gate | `REQ-CTL-02`, `REQ-CTL-04` | none | `test/boundaries.test.ts`, `test/live-gate-e20.test.ts` | `bun test test/boundaries.test.ts test/live-gate-e20.test.ts && bun run typecheck` | `engineering_verified` |
| [`CTL0-02`](./tickets/CTL0-02-session-part-steward-kv-and-spine-split.md) | Read-only session_part + Steward UTF-16BE kv ingestion, v2.4.4 fixture DDL & src/spine/ split | `REQ-CTL-01`, `REQ-CTL-04` | `CTL0-01` | `src/spine/source.ts`, `src/spine/part-normalizer.ts`, `src/spine/delegation-extractor.ts`, `src/spine/blob-sink.ts`, +9 more | `bun test test/source.test.ts test/normalize.test.ts test/snapshots-spills.test.ts test/boundaries.test.ts && bun run typecheck` | `engineering_verified` |
| [`CTL0-03`](./tickets/CTL0-03-changes-attribution-hardening-and-model-split.md) | Fix all 5 verified src/changes/ attribution bugs, 3-sector materiality & split model.ts (< 600 LOC) | `REQ-CTL-01`, `REQ-CTL-04`, `REQ-CTL-08` | `CTL0-02` | `src/changes/changes-types.ts`, `src/changes/hash-chain-solver.ts`, `src/changes/evidence-classifier.ts`, `src/changes/model.ts`, +5 more | `bun test test/trace-action.test.ts test/boundaries.test.ts && bun run typecheck` | `engineering_verified` |
| [`CTL0-04`](./tickets/CTL0-04-wal-single-writer-outbox-and-index-db-split.md) | Single-writer WAL BEGIN IMMEDIATE + .writer.lock, coalesced effect_outbox & index-db.ts split | `REQ-CTL-03`, `REQ-CTL-04` | `CTL0-02` | `src/honeycomb/schema-ddl.ts`, `src/honeycomb/watermark-repo.ts`, `src/honeycomb/outbox-repo.ts`, `src/honeycomb/index.ts`, +4 more | `bun test test/persist.test.ts test/outbox-wal.test.ts test/boundaries.test.ts && bun run typecheck` | `engineering_verified` |
| [`CTL0-05`](./tickets/CTL0-05-steward-scoped-context-hook-valve-split-and-blob-resolver.md) | Steward-scoped < 2 ms context hook, cache-safe instructions.entry, compaction yield & valve.ts split | `REQ-CTL-02`, `REQ-CTL-04` | `CTL0-04` | `src/viewports/valve-state.ts`, `src/viewports/context-hook.ts`, `src/viewports/blob-resolver.ts`, `src/viewports/index.ts`, +4 more | `bun test test/valve.test.ts test/compaction-continuity.test.ts test/boundaries.test.ts && bun run typecheck` | `engineering_verified` |
| [`CTL0-06`](./tickets/CTL0-06-thin-plugin-6tool-router-zero-sync-on-read-and-cli-split.md) | Thin src/plugin.ts (< 250 LOC) 6-tool router, zero sync-on-read, loud ValidationError & readonly cli.ts split | `REQ-CTL-03`, `REQ-CTL-04` | `CTL0-03`, `CTL0-04`, `CTL0-05` | `src/plugin.ts`, `src/opencode/tool-router.ts`, `src/opencode/lifecycle-hooks.ts`, `src/opencode/background-worker.ts`, +6 more | `bun test test/plugin.test.ts test/tui-cli.test.ts test/boundaries.test.ts && bun run typecheck && bun run build` | `engineering_verified` |
