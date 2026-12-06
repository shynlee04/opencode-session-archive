---
id: TICKET-INDEX-E43
kind: ticket-index
uri: hm://coding-projects/hivemind-substrate/phases/nested-loops-staleness-autosplit-and-handoff/TICKET-INDEX
title: "Ticket Index: Phase E4.3 — nested-loops-staleness-autosplit-and-handoff"
status: planned
phase: nested-loops-staleness-autosplit-and-handoff
date: 2026-12-06
---

# Ticket Index: Phase E4.3 — `nested-loops-staleness-autosplit-and-handoff`

- **Spec:** [`.planning/SPEC.md`](../../SPEC.md) (`SPEC-E4-01`: `REQ-E4-06`, `REQ-E4-07`, `REQ-E4-12`)
- **Domain Model:** [`DOMAIN-MODEL-E4.md`](../../architecture/DOMAIN-MODEL-E4.md) (§3–5, `S3`, `S5`–`S8`, `S12`)
- **ADRs:** [`ADR-010`](../../architecture/ADR-010-two-axis-trajectory-turn-dispatch-anchors-and-stage-namespacing.md), [`ADR-011`](../../architecture/ADR-011-stage-boundary-auto-split-durable-handoff-bundles-and-workstream-gui.md), [`ADR-012`](../../architecture/ADR-012-living-artifact-skills-nested-loops-and-ecosystem-laws.md)

## Dependency Graph & Frontier

```mermaid
graph TD
  E4301["E43-01: Core Nested WorkflowLoops, 6-Factor Staleness/Conflict, Ambiguity-Safe Namespace, 6-Signal AutoSplit & Raw-MD HandoffBundle (REQ-E4-06, REQ-E4-07, REQ-E4-12)"]
  E4302["E43-02: Git-Intel /atomic-git-commit Trailer Attribution, patch-id & Delta Attribution (REQ-E4-07, REQ-E4-12)"]
  E4303["E43-03: Observers TurnAnchor, TaskDispatch Prompt-to-Deliverable & WorkflowLoopSynthesizer (REQ-E4-06, REQ-E4-12)"]
  E4304["E43-04: Store Layer 2 Persistence, Split queries-loops/rebuild-loops, Staleness Propagation & Atomic Views (REQ-E4-06, REQ-E4-07, REQ-E4-12)"]
  E4305["E43-05: Daemon & CLI Engine B Pipeline, Reassign, Staged E4.3 Doctor & J2/J3-Backend Proof (REQ-E4-06, REQ-E4-07, REQ-E4-12)"]
  E4301 --> E4302
  E4301 --> E4303
  E4302 --> E4304
  E4303 --> E4304
  E4304 --> E4305
```

*Parallel Execution Note:* `E43-02` (`src/git-intel/`) and `E43-03` (`src/observers/`) have strictly disjoint `write_lease`s and run in parallel after `E43-01`.

| ID | Title | Requirements | Depends on | Write Lease | Automated Check | Status |
|---|---|---|---|---|---|---|
| [`E43-01`](./tickets/E43-01-core-nested-loops-6factor-staleness-autosplit-and-handoff.md) | `src/core/` Nested `WorkflowLoop`, 6-Factor Staleness/Conflict, Ambiguity-Safe Namespace, 6-Signal AutoSplit & `HandoffBundle` | `REQ-E4-06`, `REQ-E4-07`, `REQ-E4-12` | `E42-04` | `src/core/{index.ts,lib/{workflow-loop,staleness,autosplit,handoff,workstream-ns,types}.ts}`, `test/core.test.ts` | `bun test test/core.test.ts && bun run lint:boundaries && bun run typecheck` | `todo` |
| [`E43-02`](./tickets/E43-02-git-intel-atomic-commit-trailers-and-attribution.md) | `src/git-intel/` `/atomic-git-commit` Forensic Trailer Attribution (`commit-trailers.ts`), `patch-id` & Delta Attribution | `REQ-E4-07`, `REQ-E4-12` | `E43-01` | `src/git-intel/lib/{commit-batch,commit-trailers,commit-rewrites,delta-attr}.ts`, `test/git-intel.test.ts` | `bun test test/git-intel.test.ts && bun run lint:boundaries && bun run typecheck` | `todo` |
| [`E43-03`](./tickets/E43-03-observers-turn-anchor-task-dispatch-and-loop-synthesizer.md) | `src/observers/` `TurnAnchor`, `TaskDispatch` Prompt-to-Deliverable & Nested `WorkflowLoopSynthesizer` | `REQ-E4-06`, `REQ-E4-12` | `E43-01` | `src/observers/{index.ts,lib/{opencode-db,opencode-turns,antigravity-db,antigravity-protobuf,loop-synthesizer}.ts}`, `test/observers.test.ts` | `bun test test/observers.test.ts && bun run lint:boundaries && bun run typecheck` | `todo` |
| [`E43-04`](./tickets/E43-04-store-layer2-persistence-staleness-and-atomic-views.md) | `src/store/` Layer 2 Persistence, Split `queries-loops`/`rebuild-loops`, Staleness Propagation & `workstreams/*`/`loops/*` Views | `REQ-E4-06`, `REQ-E4-07`, `REQ-E4-12` | `E43-02`, `E43-03` | `src/store/{index.ts,readonly.ts,lib/{queries,queries-loops,staleness,views,rebuild,rebuild-loops}.ts}`, `test/store.test.ts` | `bun test test/store.test.ts && bun run lint:boundaries && bun run typecheck` | `todo` |
| [`E43-05`](./tickets/E43-05-daemon-cli-engine-b-reassign-doctor-and-j2-j3.md) | `src/daemon/` & `src/cli/` Engine B Pipeline, `workstream reassign`, `E4.3` Doctor & `J2`/`J3`-Backend Proof | `REQ-E4-06`, `REQ-E4-07`, `REQ-E4-12` | `E43-04` | `src/daemon/lib/{poller,project-routes,record-ops}.ts`, `src/cli/{index.ts,lib/{commands-query,commands-record,parse,render}.ts}`, `test/{daemon-e3,e2e-control-plane}.test.ts` | `bun run prepublishOnly` | `todo` |
