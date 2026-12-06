---
id: TICKET-INDEX-E41
kind: ticket-index
uri: hm://coding-projects/hivemind-substrate/phases/observers-sqlite-hygiene-and-passive-receipts/TICKET-INDEX
title: "Ticket Index: Phase E4.1 — observers-sqlite-hygiene-and-passive-receipts"
status: planned
phase: observers-sqlite-hygiene-and-passive-receipts
date: 2026-12-06
---

# Ticket Index: Phase E4.1 — `observers-sqlite-hygiene-and-passive-receipts`

- **Spec:** [`.planning/SPEC.md`](../../SPEC.md) (`SPEC-E4-01`: `REQ-E4-01`, `REQ-E4-02`, `REQ-E4-03`, `REQ-E4-12`)
- **Independent Review:** [`SPEC-REVIEW-E4.md`](../../reviews/SPEC-REVIEW-E4.md) (`PASS`)
- **ADRs:** [`ADR-005`](../../architecture/ADR-005-acp-registry-hybrid-and-tiered-harness-rollout.md), [`ADR-009`](../../architecture/ADR-009-dual-engine-code-atlas-and-zero-ceremony-programmatic-projection.md), [`ADR-010`](../../architecture/ADR-010-two-axis-trajectory-turn-dispatch-anchors-and-stage-namespacing.md)

## Dependency Graph & Frontier

```mermaid
graph TD
  E4101["E41-01: Core Noise, Multi-Lane ReceiptHealth, Closeout & Zero eager/alwaysLoad (REQ-E4-02, REQ-E4-03, REQ-E4-12)"]
  E4102["E41-02: Store SQLite auto_vacuum=INCREMENTAL, Fingerprinted FTS5 & 4KB Epoch Cap (REQ-E4-02, REQ-E4-12)"]
  E4103["E41-03: Observers 5-Timestamp Liveness, Antigravity Protobuf, 1:1 Collapse & Read-Only PassiveReceipts (REQ-E4-01, REQ-E4-03, REQ-E4-12)"]
  E4104["E41-04: Daemon Poller Timing-Sound Receipt Persistence, LearnedPattern Synthesis & E4.1 Gate (REQ-E4-01..03, REQ-E4-12)"]
  E4101 --> E4102
  E4101 --> E4103
  E4102 --> E4104
  E4103 --> E4104
```

*Parallel Execution Note:* `E41-02` (`src/store/`) and `E41-03` (`packages/acp-contract/` + `src/observers/`) have strictly disjoint `write_lease`s and run in parallel after `E41-01`.

| ID | Title | Requirements | Depends on | Write Lease | Automated Check | Status |
|---|---|---|---|---|---|---|
| [`E41-01`](./tickets/E41-01-core-noise-multilane-receipts-and-zero-eager.md) | `src/core/` & `src/cli/` Unified Noise Exclusions, Multi-Lane `ReceiptHealth` & Zero `eager:true`/`alwaysLoad` | `REQ-E4-02`, `REQ-E4-03`, `REQ-E4-12` | none | `src/core/{index.ts,lib/{noise,patterns,closeout,mcp-schemas,types}.ts}`, `src/cli/lib/{setup,mcp-stdio}.ts`, `test/core.test.ts` | `bun test test/core.test.ts && bun run lint:boundaries && bun run typecheck` | `todo` |
| [`E41-02`](./tickets/E41-02-store-sqlite-hygiene-incremental-vacuum-and-fts.md) | `src/store/` `auto_vacuum=INCREMENTAL` Migration, Fingerprinted FTS5, `<= 4 KB` Epoch Cap & `wal-maintenance` | `REQ-E4-02`, `REQ-E4-12` | `E41-01` | `src/store/lib/{wal,wal-maintenance,fts,views}.ts`, `test/store.test.ts` | `bun test test/store.test.ts && bun run lint:boundaries && bun run typecheck` | `todo` |
| [`E41-03`](./tickets/E41-03-observers-5ts-liveness-protobuf-collapse-and-passive-events.md) | `src/observers/` 5-Timestamp Liveness, Antigravity Protobuf/Subagents, 1:1 Collapse & Read-Only `PassiveReceipt` Events | `REQ-E4-01`, `REQ-E4-03`, `REQ-E4-12` | `E41-01` | `packages/acp-contract/{index,events}.ts`, `src/observers/{index.ts,lib/{opencode-db,opencode-turns,antigravity-db,antigravity-protobuf,antigravity-artifacts,antigravity-checkpoint,tier2-hooks,tier2-receipts,readonly-sqlite,adapter-shared,passive-receipts}.ts}`, `test/{observers,tier2-adapters}.test.ts` | `bun test test/observers.test.ts test/tier2-adapters.test.ts && bun run lint:boundaries && bun run typecheck` | `todo` |
| [`E41-04`](./tickets/E41-04-daemon-sound-passive-receipts-patterns-and-e41-gate.md) | `src/daemon/` Soundness-Checked `PassiveReceipt` Persistence, `LearnedPattern` Synthesis & `E4.1` Boundary Gate | `REQ-E4-01`, `REQ-E4-02`, `REQ-E4-03`, `REQ-E4-12` | `E41-02`, `E41-03` | `src/daemon/lib/{poller,run-route,setup-readiness}.ts`, `test/{daemon-e3,boundaries}.test.ts` | `bun run prepublishOnly` | `todo` |
