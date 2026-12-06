---
kind: ticket
id: E41-02
uri: hm://coding-projects/hivemind-substrate/tickets/E41-02
phase: observers-sqlite-hygiene-and-passive-receipts
title: "src/store/ SQLite auto_vacuum=INCREMENTAL Migration, Fingerprinted FTS5, <= 4 KB Epoch Cap & wal-maintenance"
status: done
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [E4.1]
requirements: [REQ-E4-02, REQ-E4-12]
spec_requirements: [REQ-E4-02, REQ-E4-12]
adr_anchors: [ADR-009]
domain_context_anchors: [GLOSSARY.md, .planning/architecture/CODEBASE-DESIGN-E4.md]
dependencies: [E41-01]
write_lease: [src/store/lib/wal.ts, src/store/lib/wal-maintenance.ts, src/store/lib/fts.ts, src/store/lib/views.ts, test/store.test.ts]
file_surface: [src/store/lib/wal.ts, src/store/lib/wal-maintenance.ts, src/store/lib/fts.ts, src/store/lib/views.ts, test/store.test.ts]
code_anchors: [src/store/lib/wal.ts, src/store/lib/wal-maintenance.ts, src/store/lib/fts.ts, src/store/lib/views.ts]
test_anchors: [test/store.test.ts]
proves: "bun test test/store.test.ts && bun run lint:boundaries && bun run typecheck"
validation_grep: "auto_vacuum|incremental_vacuum|content_fingerprint|optimize @ src/store/ test/store.test.ts"
probe_anchors: [.planning/research/RF-SUB-11-live-session-forensics-and-e3-premise-failure.md, .planning/reviews/SPEC-REVIEW-E4.md]
tdd: true
github_issue: null
---

# E41-02: `src/store/` SQLite `auto_vacuum = INCREMENTAL` Migration, Fingerprinted FTS5, `<= 4 KB` Epoch Cap & `wal-maintenance`

## Requirements / user outcome

- **Requirements:** `REQ-E4-02`, `REQ-E4-12` · **Slice:** `E4.1` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-009`
- **Outcome:** Stop the `69.7 MB` FTS5 segment/freelist bloat observed in `RF-SUB-11`: migrate existing `auto_vacuum = 0` DBs cleanly to `PRAGMA auto_vacuum = INCREMENTAL`, gate FTS5 writes with SHA-256 `content_fingerprint` (`0` unchanged re-upserts across 20 poll cycles), enforce a hard `<= 4 KB` cap on indexed `compaction_epoch` summaries, and run periodic `hivemind_fts('optimize')` + `PRAGMA incremental_vacuum`.

## Scope / non-goals

- **Included:**
  - `src/store/lib/wal.ts` + new helper `src/store/lib/wal-maintenance.ts` (`< 1,000` LOC): enable `PRAGMA auto_vacuum = INCREMENTAL` on fresh DBs and migrate existing DBs where `PRAGMA auto_vacuum !== 2` via `PRAGMA auto_vacuum = INCREMENTAL; VACUUM;` (or atomic recreate) inside single-writer lock; expose bounded periodic `runStoreMaintenance(db)` (`INSERT INTO hivemind_fts(hivemind_fts) VALUES('optimize')` + `PRAGMA incremental_vacuum`).
  - `src/store/lib/fts.ts`: SHA-256 `content_fingerprint` differential upsert skipping unchanged rows (zero FTS churn on repeated polls) + hard `<= 4 KB` cap on `compaction_epoch` summary bodies.
  - `src/store/lib/views.ts`: shared noise exclusion import from `src/core/index.ts` and atomic view write hygiene.
- **Excluded (non-goals):** Switching DDL to the 25-object E4 schema (`user_version = 4` lands in `E42-02` so E3 `CANONICAL_E3_SCHEMA_OBJECTS` stays green in `E4.1`).

## Blocked by

- `E41-01`

## Owner / write set

- **Owner role:** `executor`
- **Write lease:** `src/store/lib/{wal,wal-maintenance,fts,views}.ts`, `test/store.test.ts` *(disjoint from `E41-03`)*

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/store.test.ts && bun run lint:boundaries && bun run typecheck`
- **Failing direction (RED):** Fails if an existing `auto_vacuum = 0` DB stays at `auto_vacuum = 0` after opening, if 20 unchanged poll cycles trigger FTS5 rewrites or non-zero `freelist_count`, or if a `108 KB` `compaction_epoch` exceeds `4 KB` in FTS5.
- [x] `REQ-E4-02`: Opening an `auto_vacuum = 0` SQLite DB migrates it to `auto_vacuum = 2` (`INCREMENTAL`), and `runStoreMaintenance` leaves `freelist_count == 0`.
- [x] `REQ-E4-02`: 20 consecutive unchanged poll upserts perform `0` FTS5 rewrites, and `compaction_epoch` bodies truncate cleanly to `<= 4 KB`.
- [x] Verification: `bun test test/store.test.ts && bun run lint:boundaries && bun run typecheck` exits `0`.

## Runtime / UAT

- **Real journey:** Shrinks multi-repo `~/.hivemind/control-plane.sqlite` from `69.7 MB` down to `< 15 MB` with zero freelist churn.
- **Gate status:** `done`.
