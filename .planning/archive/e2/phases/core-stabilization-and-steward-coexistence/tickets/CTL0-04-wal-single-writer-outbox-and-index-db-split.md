---
kind: ticket
id: CTL0-04
uri: hm://coding-projects/hivemind-substrate/tickets/CTL0-04
phase: core-stabilization-and-steward-coexistence
title: "Single-writer WAL BEGIN IMMEDIATE + .writer.lock, coalesced effect_outbox & index-db.ts split"
status: engineering_verified
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [VS-1, VS-5]
requirements: [REQ-CTL-03, REQ-CTL-04]
spec_requirements: [REQ-CTL-03, REQ-CTL-04]
adr_anchors: [ADR-004]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: [CTL0-02]
write_lease: [src/honeycomb/schema-ddl.ts, src/honeycomb/watermark-repo.ts, src/honeycomb/outbox-repo.ts, src/honeycomb/index.ts, src/archive/index-db.ts, test/persist.test.ts, test/outbox-wal.test.ts, test/boundaries.test.ts]
file_surface: [src/honeycomb/schema-ddl.ts, src/honeycomb/watermark-repo.ts, src/honeycomb/outbox-repo.ts, src/honeycomb/index.ts, src/archive/index-db.ts, test/persist.test.ts, test/outbox-wal.test.ts, test/boundaries.test.ts]
code_anchors: [src/honeycomb/schema-ddl.ts, src/honeycomb/watermark-repo.ts, src/honeycomb/outbox-repo.ts]
test_anchors: [test/persist.test.ts, test/outbox-wal.test.ts]
proves: "bun test test/persist.test.ts test/outbox-wal.test.ts test/boundaries.test.ts && bun run typecheck"
validation_grep: "CTL0-04|BEGIN IMMEDIATE|idx_outbox_pending_dedup|dead_letter|writer\.lock @ test/outbox-wal.test.ts test/persist.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW.md]
tdd: true
github_issue: null
---

# CTL0-04: Single-writer WAL BEGIN IMMEDIATE + .writer.lock, coalesced effect_outbox & index-db.ts split

## Requirements / user outcome

- **Requirements:** `REQ-CTL-03`, `REQ-CTL-04` · **Slices:** `VS-1`, `VS-5` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-004`
- **Outcome:** Centralize all Epic E2 SQLite DDL (command_receipt, effect_outbox with partial unique index idx_outbox_pending_dedup, L1 code_*, L2 governance_*, L3 kb_error_pattern, L4 trajectory_* + verification_receipt + embedding_vector), enforce BEGIN IMMEDIATE + advisory <canonicalRoot>/.session-archive/.writer.lock with stale-PID recovery, implement leased outbox execution with max_attempts = 3 -> dead_letter, and split src/archive/index-db.ts (1,299 LOC) into < 600 LOC deep modules.

## Scope / non-goals

- **Included:** `src/honeycomb/schema-ddl.ts`, `src/honeycomb/watermark-repo.ts`, `src/honeycomb/outbox-repo.ts`, `src/honeycomb/index.ts`, `src/archive/index-db.ts`, `test/persist.test.ts`, `test/outbox-wal.test.ts`, `test/boundaries.test.ts`
- **Excluded (non-goals):**
  - Standalone substrate-daemon HTTP/WS server process (owned by CTL5-01).
  - Vector search ranking queries (owned by CTL5-02).

## Blocked by

- `CTL0-02`

## Owner / write set

- **Owner role:** `executor` (`tdd` red -> green -> refactor)
- **Write lease:** `src/honeycomb/schema-ddl.ts`, `src/honeycomb/watermark-repo.ts`, `src/honeycomb/outbox-repo.ts`, `src/honeycomb/index.ts`, `src/archive/index-db.ts`, `test/persist.test.ts`, `test/outbox-wal.test.ts`, `test/boundaries.test.ts`
- **Shared-write serialization:** Owns SQLite DDL schema evolution for all downstream tickets; blocks CTL0-05 and CTL0-06.

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/persist.test.ts test/outbox-wal.test.ts test/boundaries.test.ts && bun run typecheck`
- **Failing direction (RED):** Fails if write transactions use deferred BEGIN instead of BEGIN IMMEDIATE, if burst duplicate (effect_type, dedup_key) enqueues fail to coalesce while pending or collide with historical completed/dead_letter rows, if a failing effect exceeds max_attempts = 3 without moving to dead_letter, if concurrent readers hit SQLITE_BUSY, or if any split module exceeds 600 LOC.
- [ ] REQ-CTL-03: src/honeycomb/schema-ddl.ts creates all 15 Epic E2 DDL tables cleanly under PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000, including idx_outbox_pending_dedup ON effect_outbox(effect_type, dedup_key) WHERE status = 'pending'.
- [ ] REQ-CTL-03: src/honeycomb/outbox-repo.ts acquires <canonicalRoot>/.session-archive/.writer.lock (with PID/timestamp stale-lease recovery), executes all writes via BEGIN IMMEDIATE, coalesces burst pending effects while preserving completed history, and transitions poison-pill effects after max_attempts = 3 to dead_letter.
- [ ] REQ-CTL-04: src/archive/index-db.ts (1,299 LOC) is decomposed into src/honeycomb/{schema-ddl,watermark-repo,outbox-repo}.ts (each < 600 LOC) with 0 SQLITE_BUSY under concurrent { readonly: true } readers.
- [ ] Verification: bun test test/persist.test.ts test/outbox-wal.test.ts test/boundaries.test.ts && bun run typecheck pass with 0 errors.

## Runtime / UAT

- **Real journey:** Concurrent plugin/CLI writes serialize cleanly via .writer.lock + BEGIN IMMEDIATE while read-only query handles observe projections with 0 SQLITE_BUSY errors.
- **Gate status:** `ENGINEERING_VERIFIED` (`UAT_PENDING`; see `../UAT.md`).
