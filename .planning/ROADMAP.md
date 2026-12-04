---
id: ROADMAP
kind: roadmap
uri: hm://coding-projects/hivemind-substrate/roadmap
title: "Roadmap: hivemind-substrate"
status: active
updated: 2026-12-04
---

# Roadmap: hivemind-substrate

Updated: 2026-12-04. One row per phase; authoritative requirements live in [`.planning/SPEC.md`](./SPEC.md) (`SPEC-CTL-01`).
Status values: `planned`, `active`, `done`, `empty`, `superseded`, `deferred`.

---

## E2 Cross-Harness Dual-Persona Control Plane (`active`)

- **Outcome (PM):** Transform `hivemind-substrate` (`FF3` Phased Path A) into a dual-persona, four-layer context-management and trajectory orchestration control plane across 8 harnesses—giving human operators a zero-leak 4-tab Coordination Cockpit, NL steering/handoff routing, interactive approvals/drift nudges, and an ACP Registry catalog (`VS-1..VS-5`), while giving AI agents `< 2 ms` Steward-compatible hooks, `session_part` visibility, `intel.*` structural intelligence, `src/changes/` attribution, cache-safe `instructions.entry` onboarding, gated closeout receipts, and 3-way RRF `recall` (`REQ-CTL-01..11`).
- **Non-goals:** Rebuilding a full Electron IDE/composer (`FF2`); absorbing Steward's ACP `Harness-as-Model` execution (`DEC-02`); parsing `UNKNOWN / UNVERIFIED` private harness stores; external LLM indexing spend.
- **Seams (architect):** `src/spine/` + `src/changes/` (L4 ingestion & SHA-256 attribution), `src/honeycomb/` (L1 `CodeLanguageAnalyzer`, `outbox-repo`, WAL), `src/governance/` & `src/kb/` (L2/L3), `src/control/` & `src/tui/` (Human Coordination Cockpit & NL Intent Router), `src/registry/` (ACP Registry Hybrid + `HarnessProfile` overrides), `src/daemon/` (Phase `E2.5` single-writer WAL, MCP, HTTP/WS, Tier-2 adapters). See [`CONTROL-PLANE-BLUEPRINT.md`](./architecture/CONTROL-PLANE-BLUEPRINT.md).
- **Depends on:** Independent Stage-1 `spec-review` **`PASS`** recorded at [`.planning/reviews/SPEC-REVIEW.md`](./reviews/SPEC-REVIEW.md); all `17 / 17` tickets (`CTL0-01..CTL5-03`) are `engineering_verified` and awaiting human owner UAT.

| Phase | Slug | Vertical Slice / Focus | Status | Depends on | Requirements |
|---|---|---|---|---|---|
| `E2.0` | `core-stabilization-and-steward-coexistence` | `session_part` + typed `kv` fix, `< 2 ms` Steward-scoped `context` hook, `0` sync-on-read, `Command -> Outbox`, `< 600` LOC split of core monoliths, `@opencode/*@2.4.4` + `@opentui@0.9.12` (landed), boundary tests (`CTL0-01..06`) | `engineering_verified` | `SPEC-REVIEW.md` (`PASS`) | `REQ-CTL-01`, `REQ-CTL-02`, `REQ-CTL-03`, `REQ-CTL-04` |
| `E2.1` | `human-coordination-cockpit-and-nl-steering` | `VS-1`: 4-tab Coordination Cockpit (`1:Agents..4:Harnesses`), 4-row sidebar, `<= 65`-char pill, zero mechanical leaks, honest verified/claimed labels, NL intent router & keybinds (`CTL1-01..02`) | `engineering_verified` | `E2.0` | `REQ-CTL-05`, `REQ-CTL-06` |
| `E2.2` | `cross-harness-handoff-and-acp-registry` | `VS-2` + Tier-1 `VS-5`: `< 1,200`-tok `HandoffPacket` (0 foreign IDs; live across Tier-1 OpenCode/Steward/opted-in ACP + staged/copyable for Tier-2 CLIs), `compaction` continuity, `@hivemind/acp-contract`, ACP Registry loader + fail-closed SHA-256 + host CLI overrides (`CTL2-01..02`) | `engineering_verified` | `E2.0`, `E2.1` | `REQ-CTL-07`, `REQ-CTL-11` |
| `E2.3` | `agent-code-and-test-intelligence` | `VS-3`: Agent-only `intel.{overview,impact,similar,drift}`, `<= 180`-tok `execute.after` JIT footer, `src/changes/` `trace`, 3-sector parity, `CodeLanguageAnalyzer` Tier-0 -> outbox (`CTL3-01..02`) | `engineering_verified` | `E2.0` | `REQ-CTL-08` |
| `E2.4` | `living-governance-kb-and-action-automation` | `VS-4`: `GovernanceReadiness`, YAML + `hm://` `governance_*` graph, `<= 600`-tok `instructions.entry`, `kb_error_pattern`, Action Inbox nudges, `verifyCloseoutReceipt` gate (`CTL4-01..02`) | `engineering_verified` | `E2.1`, `E2.3` | `REQ-CTL-09` |
| `E2.5` | `hybrid-daemon-rrf-recall-and-tier2-harnesses` | `VS-5` Full: `substrate-daemon` (`setCustomSQLite`/`sqlite-vec` + `Float32Array`, MCP, HTTP/WS replay), 3-way RRF `recall` + `WF-SUB-10` invariants, Tier-1/2 `CodeLanguageAnalyzer`, Tier-2 harnesses (Claude/Codex/Cursor/T3) (`CTL5-01..03`) | `engineering_verified` | `E2.2`, `E2.3`, `E2.4` | `REQ-CTL-10`, `REQ-CTL-11` |

---

## E1 Unified Context & Working-Memory Substrate (`superseded` by `DEC-06` -> folded into `E2`)

> **Disposition (`DEC-06` Option C, 2026-12-04):** Legacy `E1.1..E1.3` `2.0.32` UAT and `WF-SUB-10` are superseded and folded into `Epic E2` (`SPEC-CTL-01`). Core `src/changes/`, `primitives.ts`, `rpc.ts`, `cochange`/`pagerank`, and `WF-SUB-10` invariants carry forward.

| Phase | Slug | Status | Depends on | Historical Spec |
|---|---|---|---|---|
| E1.1 | `trajectory-working-memory` | `superseded` | none | `.planning/phases/trajectory-working-memory/SPEC.md` |
| E1.2 | `codebase-structural-graph` | `superseded` | E1.1 | `.planning/phases/codebase-structural-graph/SPEC.md` |
| E1.3 | `viewport-synthesis-compaction` | `superseded` | E1.1, E1.2 | `.planning/phases/viewport-synthesis-compaction/SPEC.md` |
