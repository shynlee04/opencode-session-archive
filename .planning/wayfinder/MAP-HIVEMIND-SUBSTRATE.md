---
id: MAP-HIVEMIND-SUBSTRATE
kind: wayfinder
uri: hm://coding-projects/hivemind-substrate/wayfinder/MAP-HIVEMIND-SUBSTRATE
title: "Wayfinder Map — hivemind-substrate"
status: redirected_to_E2_spec_ready
date: 2026-12-04
---

# Wayfinder Map — `hivemind-substrate`

- **Status:** `redirected_to_E2_spec_ready` (Wave 1 `RF-SUB-04..09`, Wave 2 `prototype/human-cockpit/` & `prototype/agent-intel-daemon/`, `DEC-01..DEC-06` settled, `.planning/SPEC.md` `SPEC-CTL-01` & `ADR-004..006` drafted)
- **Updated:** 2026-12-04

## Destination

Build `hivemind-substrate` as a **dual-persona, cross-agent-harness, four-layer context-management and trajectory orchestration control plane** (`Epic E2`, `FF3` Hybrid Local Daemon + Thin OpenCode Plugin + Standalone Inspector UI) integrated cleanly with `hivemind-steward-oc-devin-dev` and `agentclientprotocol/registry`. Human operators coordinate agents, steer in plain English, approve/unblock actions, and trigger automated cross-harness handoffs without raw compiler/graph telemetry leaks, while AI agents/subagents consume bounded `intel.*`, `trace`, `recall`, `valve`, and cache-safe `instructions.entry` tooling across all 8 harnesses.

## Notes

- **Historical `E1` Note (superseded by `Epic E2` / `SPEC-CTL-01`):** Prior to the `2026-12-04` redirection (`REDIRECTION-DECISION-MAP.md`, `WF-SUB-12`), `WF-SUB-01..08` unified [`src/plugin.ts`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/src/plugin.ts), `.opencode/plugins/context-prune.ts`, and `.opencode/plugins/compaction-continuity.ts` into the `E1.1..E1.3` plugin baseline. Those legacy `E1` specs and `WF-SUB-10` are now folded into [`.planning/SPEC.md`](../SPEC.md) (`REQ-CTL-01..11`).
- **Research Records Completed:**
  - [`WF-SUB-R01-forensic-dual-plugin-collision.md`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/.planning/wayfinder/research/WF-SUB-R01-forensic-dual-plugin-collision.md)
  - [`WF-SUB-R02-host-storage-kv-snapshots-spills.md`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/.planning/wayfinder/research/WF-SUB-R02-host-storage-kv-snapshots-spills.md)
  - [`WF-SUB-R03-codebase-memory-ast-pagerank-cochange.md`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/.planning/wayfinder/research/WF-SUB-R03-codebase-memory-ast-pagerank-cochange.md)
  - [`WF-SUB-R04-domain-model-and-viewport-matrix.md`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/.planning/wayfinder/research/WF-SUB-R04-domain-model-and-viewport-matrix.md)
- **Historical `E1` ADRs (Verified by `WF-SUB-01..07` & Approved in `WF-SUB-08`; extended/amended for `E2` by `ADR-004..006`):**
  - [`ADR-001-three-layer-context-substrate.md`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/.planning/architecture/ADR-001-three-layer-context-substrate.md) (`historical E1 — extended by ADR-004`)
  - [`ADR-002-step-watermark-valve-and-breadcrumb-handles.md`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/.planning/architecture/ADR-002-step-watermark-valve-and-breadcrumb-handles.md) (`historical E1 — amended by ADR-006`)
  - [`ADR-003-bun-native-codebase-structural-graph.md`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/.planning/architecture/ADR-003-bun-native-codebase-structural-graph.md) (`historical E1 — extended by ADR-006`)

## Redirection & Settled Wave 1–3 Records (2026-12-04)

- **Decision Map & Directives:** [`REDIRECTION-DECISION-MAP.md`](./REDIRECTION-DECISION-MAP.md) (`DEC-01..DEC-06` settled), [`WF-SUB-12-redirection-directives.md`](./WF-SUB-12-redirection-directives.md) (`active_spec_ready`)
- **Research & Prototypes:** [`research/INDEX.md`](../research/INDEX.md) (`RF-SUB-01..09`, `prototype/human-cockpit/`, `prototype/agent-intel-daemon/`)
- **Authoritative Spec & Blueprint:** [`SPEC.md`](../SPEC.md) (`SPEC-CTL-01`, `REQ-CTL-01..11`), [`CONTROL-PLANE-BLUEPRINT.md`](../architecture/CONTROL-PLANE-BLUEPRINT.md), [`ADR-004..006`](../architecture/ADR-004-hybrid-daemon-and-steward-coplugin-boundary.md)
- **Disposition of `E1` (`DEC-06` Option C):** Legacy `E1.1..E1.3` specs/UAT and `WF-SUB-10` are superseded and folded into `SPEC-CTL-01` (`E2.0..E2.5`).

## Historical `E1` Decisions (`2026-10-18`) & `WF-SUB-01..08`

| # | Decision | Evidence / Reference |
|---|---|---|
| 1 | Stand up `/Users/MAC/Documents/coding-projects/hivemind-substrate` as a dedicated repository in the multi-root workspace holding all three prototypes (`session-archive`, `context-prune`, `compaction-continuity`) and architecture dossiers. | `.planning/decisions.tsv` (`1-3`) |
| 2 | Keep `hivemind-substrate` in `/wayfinder` prototype/experimental mode (`WF-SUB-01..08`) until each mechanism is tested against the exported session failures (`ses_eb2eabb14ffeCXsCwb845rtffb` and `ses_eb23bfbf0ffesn5kT0yJI06h35`) and `.session-archive/index.sqlite`. | [`WF-SUB-R01`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/.planning/wayfinder/research/WF-SUB-R01-forensic-dual-plugin-collision.md) |
| 3 | Reject `ts.createSourceFile` (broken in `typescript@7.0.2` `tsgo`) and external `.wasm` binaries in favor of zero-dependency `Bun.Transpiler.scan()` + Depth-2 closure-factory skeletonization (`+4.2 KB`), `Float64Array` PageRank (`+3.1 KB`), and `git log` co-change mining (`+2.4 KB`). | [`WF-SUB-R03`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/.planning/wayfinder/research/WF-SUB-R03-codebase-memory-ast-pagerank-cochange.md), [`ADR-003`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/.planning/architecture/ADR-003-bun-native-codebase-structural-graph.md) |

## Frontier

| Ticket | Kind | Question / Prototype Spike | Depends on | Status |
|---|---|---|---|---|
| [`WF-SUB-01`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/.planning/wayfinder/tickets/WF-SUB-01-semantic-session-digest-and-vibe-navigation.md) | `wayfinder:prototype` | Can a deterministic semantic session digest + `intent_pivot` + FTS5 layer over `.session-archive/index.sqlite` replace opaque `ses_id` navigation and eliminate ad-hoc Python JSONL scraping (`S2 msg[124..125]`)? | — | `resolved` |
| [`WF-SUB-02`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/.planning/wayfinder/tickets/WF-SUB-02-intra-turn-step-watermark-and-breadcrumb-valve.md) | `wayfinder:prototype` | Does assistant step-watermark slicing (`keepRecentSteps: K`) + `blob:<sha256>` `FactBreadcrumb`s + `WorkingMemoryManifest` solve both the 45-step auto-run `0`-byte prune (`S1 msg[45]`) and the post-prune re-read spiral (`S2 msg[125..130]`)? | `WF-SUB-01` | `resolved` |
| [`WF-SUB-03`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/.planning/wayfinder/tickets/WF-SUB-03-spine-kv-snapshot-and-spill-ingestion.md) | `wayfinder:prototype` | Can we ingest `opencode.db` `kv` bindings, sink uncommitted shadow Git snapshot blobs (`~/.local/share/opencode/snapshot/`), capture `tool-output`/`shell` spills, and separate `ReportedOutcome` from `VerifiedOutcome` across the 11 false-positive Antigravity children? | — | `resolved` |
| [`WF-SUB-04`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/.planning/wayfinder/tickets/WF-SUB-04-incremental-sync-and-hook-latency-budget.md) | `wayfinder:prototype` | Does watermark-gated incremental SQLite sync run in `< 150 ms` on `compaction`/`idle` against the `2.15 GB` `opencode.db` while keeping the `context` hook `< 2 ms` in-memory? | `WF-SUB-03` | `resolved` |
| [`WF-SUB-05`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/.planning/wayfinder/tickets/WF-SUB-05-bun-transpiler-depth2-ast-skeletonizer.md) | `wayfinder:prototype` | Does the `+4.2 KB` `Bun.Transpiler` + Depth-2 closure-factory skeletonizer index all `51` `src/**/*.ts` files (`>= 88%` compression) and expose inner helpers of `createNativeDelegationDriver` (`[L839-L3727]`)? | — | `resolved` |
| [`WF-SUB-06`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/.planning/wayfinder/tickets/WF-SUB-06-pagerank-repomap-and-git-cochange-couplings.md) | `wayfinder:prototype` | Does `Float64Array` PageRank + `git log` temporal co-change mining produce `< 1,000`-token Tier-1 RepoMaps and accurate coupling warnings (`devin-executable <-> harness-antigravity` `66.7%`)? | `WF-SUB-05` | `resolved` |
| [`WF-SUB-07`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/.planning/wayfinder/tickets/WF-SUB-07-compaction-continuity-and-provenance-reconciler.md) | `wayfinder:prototype` | Can a SQLite-backed `compaction` hook + `ProvenanceChain` staleness reconciler retire `.opencode/compaction-history/*.jsonl` and inject a `< 1,200`-token continuation packet with `FRESH` vs `STALE` file status? | `WF-SUB-01`, `WF-SUB-02`, `WF-SUB-03`, `WF-SUB-05` | `resolved` |
| [`WF-SUB-08`](file:///Users/MAC/Documents/coding-projects/hivemind-substrate/.planning/wayfinder/tickets/WF-SUB-08-substrate-surface-and-cross-harness-switching-grill.md) | `wayfinder:grilling` | Owner HITL grill gate on the prototype results (`WF-SUB-01..07`), the 2-tool surface (`substrate` + `viewport`), auto-thinning thresholds, and locking `ADR-001..003` before `to-spec`. | `WF-SUB-01..07` | `resolved` |

## Resolved in `WF-SUB-08` & Transitioned to Phase `SPEC.md`

- **Tool Surface (`Q1`):** Unified `substrate.valve` + `substrate.viewport` primary tools with backwards-compatible delegating aliases (`archive.persist` and `ctx.context-prune`, plus direct `substrate` and `viewport` action entry points) and deterministic `sessionID` defaulting.
- **Auto-Watermark Threshold (`Q2`):** Hybrid activation combining explicit `substrate.valve` (`keepRecentSteps = 8`) and automatic `context` hook watermark activation at `65%` of the model window (`keepRecentSteps = 12`).
- **Cross-Harness Brief Packing (`Q3`):** Pure exported helper `buildImplementorViewportBrief(db, options)` packing Tier-1 `RepoMap`, Tier-2 `AstSkeleton`, Tier-3 `SymbolSlice`, and Tier-4 `CoChangeCoupling` warnings for `delegate-devin` and `hivemind-delegate`.

## Out of scope

- Mutating `~/.local/share/opencode/opencode.db` (always opened `{ readonly: true }`).
- External LLM API calls or vector embedding spend inside `hivemind-substrate` hooks.
- Native C++ Tree-sitter bindings or external `.wasm` files inside the **thin OpenCode plugin bundle** (per `DEC-04` Option C, native/WASM analyzers such as `web-tree-sitter`, `@ast-grep/napi`, and `sqlite-vec` are excluded from the single-file plugin bundle and allowed exclusively inside the isolated `E2.5` `substrate-daemon` process).
