---
id: STRUCTURE
kind: structure
uri: hm://coding-projects/hivemind-substrate/structure
title: "Structure — hivemind-substrate"
status: aligned_244_ready_for_e2_implementation
updated: 2026-12-04
---

# Structure — `hivemind-substrate`

Maps both the **pre-E2.0 source baseline** (`24,420` LOC across `34` source files, now aligned on `@opencode/*@2.4.4`, `@opentui/*@0.9.12`, `bun-types@1.4.5`, and `typescript@5.9.3` with legacy `scratch/prototypes/`, stale `.opencode/` copies, and the 80 MB `v2.0.18` XML dump purged) and the **target `E2` deep-module layout** (`< 600` LOC per module, `< 1,000` hard ceiling) specified in [`.planning/SPEC.md`](./.planning/SPEC.md) and [`.planning/architecture/CONTROL-PLANE-BLUEPRINT.md`](./.planning/architecture/CONTROL-PLANE-BLUEPRINT.md).

## 1. Current Pre-E2.0 Source Baseline (`src/`, `tui.tsx`, `index.ts`)

- `index.ts` (`11` LOC) — package entrypoint re-exporting `src/plugin.ts`.
- `tui.tsx` (`373` LOC) + `src/tui/{commands,panel,sidebar,status,view}.tsx` (`1,526` LOC) — `E1` OpenTUI surface compiled on `@opentui/solid@0.9.12` (replaced by the `E2.1` Human Coordination Cockpit in `CTL1-02`).
- `src/plugin.ts` (`1,753` LOC, **monolith**) — OpenCode V2 server plugin (`@opencode/plugin@2.4.4`, V2 `AsyncIterable` event subscription fixed; split `< 250` LOC in `CTL0-06`).
- `src/rpc.ts` (`195` LOC) — Portable RPC contract between plugin server and TUI (evolved to `CockpitSnapshot` / `CockpitAction` in `CTL1-01`).
- `src/cli.ts` (`1,230` LOC, **monolith**) — CLI runner and `buildSubstrateSnapshot` (split in `CTL0-06`).
- `src/archive/` — `index.ts` (`964`), `index-db.ts` (`1,299`, **monolith**), `layout.ts` (`17`), `normalize.ts` (`1,464`, **monolith**), `primitives.ts` (`439`), `snapshots.ts` (`181`), `source.ts` (`374`), `spills.ts` (`119`), `types.ts` (`545`), `valve.ts` (`1,955`, **monolith**).
- `src/changes/` (`3,360` LOC) — `model.ts` (`1,254`, **monolith**), `host-ledger.ts` (`864`), `git.ts` (`740`), `store.ts` (`287`), `trace.ts` (`215`).
- `src/honeycomb/` — `index.ts` (`4`), `ast-skeleton.ts` (`1,915`, **monolith**), `cochange.ts` (`973`), `pagerank.ts` (`913`).
- `src/spine/` — `index.ts` (`35`).
- `src/viewports/` — `index.ts` (`88`), `brief.ts` (`558`), `continuity.ts` (`2,267`, **monolith**), `semantic-digest.ts` (`1,861`, **monolith**).
- *(Purged `2026-12-04`: legacy `scratch/prototypes/wf-sub-01..07`, stale `.opencode/` copies/broken symlinks, and `80 MB` `v2.0.18` XML dump.)*

## 2. Validated Wave 2 Evidential Prototypes (`prototype/`)

- `prototype/human-cockpit/` — Isolated spike proving the zero-leak 4-tab Human Coordination Cockpit, dynamic catalog NL intent router, `< 1,200`-tok handoff packet, and `registry@main` + `quarantine.json` + 3-state `integrityPolicy` + host CLI override catalog (`8 pass, 1,029 expect()`).
- `prototype/agent-intel-daemon/` — Isolated spike proving `session_part` + Steward `kv` read-only ingestion, `< 2 ms` Steward-scoped `context` hook, agent-only `intel.*` + `verifyCloseoutReceipt`, `setCustomSQLite` WAL + 50-query RRF stress, and 3-state `ArtifactIntegrityVerdict` / `quarantine.json` / client-resolved dialect isolation (`8 pass, 85 expect()`).

## 3. Target `E2` Deep-Module Layout (`< 600` LOC Ceiling per Module)

```text
index.ts                                  # Server composition root
tui.tsx                                   # OpenTUI @0.9.x Coordination Cockpit composition root
src/
├── plugin.ts                             # Thin shell (<250 LOC): wires opencode/ + outbox
├── rpc.ts                                # Typed CockpitSnapshot & CockpitAction RPC contracts
├── cli.ts / cli-renderers.ts             # Strict read-only CLI + loud flag validation
├── spine/                                # Host ingestion (session_part, typed Steward kv, blob sink)
├── changes/                              # Live git + host-ledger SHA-256 attribution & trace
├── honeycomb/                            # Single-owner WAL DDL, outbox-repo, CodeLanguageAnalyzer, PageRank, cochange
├── viewports/                            # Context-hook, valve-state, blob-resolver, compaction-packet, rrf-recall, brief
├── control/                              # Cockpit state machine, NL intent router, cross-harness HandoffPacket
├── registry/                             # ACP Registry loader + fail-closed SHA-256 + HarnessProfile overrides
├── governance/                           # L2 GovernanceReadiness, frontmatter hm:// graph, closeout receipt gate
├── kb/                                   # L3 grounded kb_error_pattern & resolve-references pin-drift scanner
├── tui/                                  # Human Coordination Cockpit views (1:Agents..4:Harnesses, zero bun:sqlite)
└── daemon/                               # Phase E2.5 substrate-daemon (WAL EffectWorker, MCP, HTTP/WS, Tier-2 adapters)
```

## 4. Structural Boundary Invariants

1. `src/tui/**` and standalone UI modules NEVER import `bun:sqlite`, `src/archive/**`, `src/honeycomb/**`, or `src/plugin.ts`.
2. Read-only query modules NEVER import writable SQLite initializers; all read queries open `{ readonly: true }`.
3. `src/changes/`, `src/registry/`, and `src/control/` NEVER import `@opencode/plugin` runtime code.
4. Host stores (`~/.local/share/opencode/opencode.db`, `~/.t3/userdata/statev2.sqlite`, `~/.local/share/opencode/repos/**`) are strictly read-only.
