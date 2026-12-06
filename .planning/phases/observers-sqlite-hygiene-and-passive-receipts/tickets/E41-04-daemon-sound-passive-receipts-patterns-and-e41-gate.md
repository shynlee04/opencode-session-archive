---
kind: ticket
id: E41-04
uri: hm://coding-projects/hivemind-substrate/tickets/E41-04
phase: observers-sqlite-hygiene-and-passive-receipts
title: "src/daemon/ Soundness-Checked PassiveReceipt Persistence, LearnedPattern Synthesis & E4.1 Boundary Gate"
status: todo
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [E4.1]
requirements: [REQ-E4-01, REQ-E4-02, REQ-E4-03, REQ-E4-12]
spec_requirements: [REQ-E4-01, REQ-E4-02, REQ-E4-03, REQ-E4-12]
adr_anchors: [ADR-009, ADR-010]
domain_context_anchors: [GLOSSARY.md, .planning/architecture/CODEBASE-DESIGN-E4.md]
dependencies: [E41-02, E41-03]
write_lease: [src/daemon/lib/poller.ts, src/daemon/lib/run-route.ts, src/daemon/lib/setup-readiness.ts, test/daemon-e3.test.ts, test/boundaries.test.ts]
file_surface: [src/daemon/lib/poller.ts, src/daemon/lib/run-route.ts, src/daemon/lib/setup-readiness.ts, test/daemon-e3.test.ts, test/boundaries.test.ts]
code_anchors: [src/daemon/lib/poller.ts, src/daemon/lib/run-route.ts, src/daemon/lib/setup-readiness.ts]
test_anchors: [test/daemon-e3.test.ts, test/boundaries.test.ts]
proves: "bun run prepublishOnly"
validation_grep: "stale_by_edit|stale_by_commit|runStoreMaintenance|validateLearnedPatternChain @ src/daemon/ test/"
probe_anchors: [.planning/research/RF-SUB-11-live-session-forensics-and-e3-premise-failure.md, .planning/reviews/SPEC-REVIEW-E4.md]
tdd: true
github_issue: null
---

# E41-04: `src/daemon/` Soundness-Checked `PassiveReceipt` Persistence, `LearnedPattern` Synthesis & `E4.1` Boundary Gate

## Requirements / user outcome

- **Requirements:** `REQ-E4-01`, `REQ-E4-02`, `REQ-E4-03`, `REQ-E4-12` · **Slice:** `E4.1` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-009`, `ADR-010`
- **Outcome:** Wire `src/observers/` raw `ObservedCommandEvent`s into `src/daemon/lib/poller.ts` (and `run-route.ts` / `setup-readiness.ts`), enforcing post-edit/post-commit capture-timing soundness (`stale_by_edit` / `stale_by_commit`), multi-lane `ReceiptHealth`, bounded `LearnedPattern` auto-synthesis (`fail -> <= 15 files / <= 400 LOC -> pass`), periodic `runStoreMaintenance`, and active-run orphan reconciliation — closing Phase `E4.1` with a full green `bun run prepublishOnly`.

## Scope / non-goals

- **Included:**
  - `src/daemon/lib/poller.ts`: reconcile open `running` runs on every poll (`time_idle`, `killed`, `6h` orphan ceiling); consume `ObservedCommandEvent`s from `src/observers/` and check `tool.completed_at` against `max(material_delta.mtime_ms)` and `latest_commit_batch.committed_at`, minting `stale_by_edit` / `stale_by_commit` if any edit/commit occurred after completion (`S9`); bind `HEAD` + `O(dirty)` digest; persist `verification_receipt`; synthesize module-scoped `LearnedPattern` on bounded `fail -> repair -> pass` (`S4`); invoke periodic `runStoreMaintenance`.
  - `src/daemon/lib/{run-route,setup-readiness}.ts`: expose multi-lane `ReceiptHealth` and verify `0` `eager: true` in setup readiness.
  - `test/{daemon-e3,boundaries}.test.ts`: add behavioral regressions for `S4`, `S9`, `0` `eager: true` / `alwaysLoad`, and keep `CANONICAL_E3_SCHEMA_OBJECTS` green until `E42-02` DDL migration.
- **Excluded (non-goals):** Migrating `control-plane.sqlite` to `user_version = 4` (`E42-02`).

## Blocked by

- `E41-02`, `E41-03`

## Owner / write set

- **Owner role:** `executor`
- **Write lease:** `src/daemon/lib/{poller,run-route,setup-readiness}.ts`, `test/{daemon-e3,boundaries}.test.ts`

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun run prepublishOnly`
- **Failing direction (RED):** Fails if a `polled_log` test completion followed by a material file edit before poll mints `current` instead of `stale_by_edit` (`S9`), if `fail -> bounded fix -> pass` fails to mint a `LearnedPattern` (`S4`), if `runStoreMaintenance` leaves freelist bloat, or if `bun run prepublishOnly` fails.
- [ ] `REQ-E4-03`: `polled_log` post-edit race (`S9`) mints `stale_by_edit` / `stale_by_commit`, and bounded `fail -> fix -> pass` (`S4`) auto-synthesizes a module-scoped `LearnedPattern`.
- [ ] `REQ-E4-01` / `REQ-E4-02`: Open `running` orphans reconcile cleanly and 20 poll cycles keep `freelist_count == 0` / `< 15 MB`.
- [ ] Verification: `bun run prepublishOnly` (`typecheck`, `lint:boundaries`, `build`, `test`) passes with `0` violations.

## Runtime / UAT

- **Real journey:** Delivers truthful `0`-phantom-running liveness, `< 15 MB` SQLite hygiene, and passive multi-lane receipts without manual `hivemind run --`.
- **Gate status:** `todo`.
