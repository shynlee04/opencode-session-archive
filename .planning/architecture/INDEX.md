---
id: ARCHITECTURE-INDEX
kind: architecture-index
uri: hm://coding-projects/hivemind-substrate/architecture/INDEX
title: "Architecture Index — Active E4 Redesign Proposals, E3 As-Built Baseline & Preserved ADRs"
status: current
updated: 2026-12-06
---

# Architecture Index (`hivemind-substrate`)

Clean navigation across **proposed Epic `E4` redesign architecture**, **as-built Epic `E3` baseline**, **preserved cross-epic ADRs**, and **archived `E1`/`E2`/`E3` historical design docs**.

## 1. Epic `E4` Redesign Suite *(Decisions `D-E4-1..D-E4-8` Ratified; `SPEC-E4-01` & `ADR-009..013` Accepted)*

| Artifact | Discipline | Status | Purpose |
|---|---|---|---|
| [`PRODUCT-REDESIGN-E4.md`](./PRODUCT-REDESIGN-E4.md) | `/product-manager` | `approved_for_spec` | Dual-lens (PM + Systems Architect) redesign packet: Connected Dual-Engine Ecosystem paradigm, shipped `.agents/skills/**` pack, 3 consumer contracts, Journeys `J1..J4`, non-goals, vertical slices `E4.1..E4.5`, and ratified decisions `D-E4-1..D-E4-8` (`D-E4-7` spike-confirmed `GO` in [`RF-SUB-12`](../research/RF-SUB-12-bun-onnx-embedder-spike.md)). |
| [`DOMAIN-MODEL-E4.md`](./DOMAIN-MODEL-E4.md) | `/domain-modeling` | `approved_for_spec` | Sharpened domain aggregates (`LivingArtifact` across 9 families with `covered_digest`, normalized `classification_tag` facet index, nested `WorkflowLoop` Macro/Meso/Micro nodes, `Workstream`, `TurnAnchor`, `TaskDispatch`, `DeliverableCard`, `CodeAtlasEntry`, `HandoffBundle`, `MemoryPalace` `Wing`/`Room`/`Hall`/`Drawer`/dual `tunnel_structural`+`tunnel_similar` `Tunnel` + relevance-gated 4-signal RRF, `SessionWarmUp`), 5-timestamp liveness + multi-lane/timing-sound `PassiveReceipt` laws, `EQL-1..EQL-5`, 6-factor staleness/conflict propagation, and `14` adversarial stress-test scenarios (`S1..S14`). |
| [`CODEBASE-DESIGN-E4.md`](./CODEBASE-DESIGN-E4.md) | `/codebase-design` | `approved_for_spec` | Deepening E3's proven 7-module acyclic DAG shell, 5 Design-It-Twice seam comparisons (grounded in live `opencode@v2` `913k`-LOC Atlas benchmark + live `bun:sqlite` `vectors.sqlite` palace scan benchmark: `9.63 MB` / `20k` chunks, `1.19 ms` cold room / `0.89 ms` warm [`7.25 ms` cold] wing / `6.98 ms` warm [`24.49 ms` cold] 10-repo + pre-`E4.4` ONNX spike [`RF-SUB-12`](../research/RF-SUB-12-bun-onnx-embedder-spike.md)), TypeScript public interfaces, complete **25-object** Zero-Orphan Ecosystem Qualification Matrix (`23` relational incl. normalized `classification_tag` + `hivemind_fts` in `control-plane.sqlite` + `memory_chunk` in disposable `vectors.sqlite`, live `bun:sqlite` verified: `0` FK errors, `0` unindexed `SCAN`s), 3-layer `EQL-3` enforcement, relevance-gated 4-signal RRF + dual `tunnel_structural`/`tunnel_similar`, 4-skill pack, strict 4-tool cross-platform MCP contract (`ctx.mcp.transform`), and behavioral verification surfaces. |
| [`ADR-009`](./ADR-009-dual-engine-code-atlas-and-zero-ceremony-programmatic-projection.md) | `ADR` | `accepted` | Git-blob-SHA-cached Polyglot Code Atlas (Engine A), passive multi-lane `VerificationReceipt` capture, terminal-native atomic Markdown views, `eager: true` removal, and `< 15 MB` SQLite/FTS5 hygiene. |
| [`ADR-010`](./ADR-010-two-axis-trajectory-turn-dispatch-anchors-and-stage-namespacing.md) | `ADR` | `accepted` | Two-axis canonical trajectory graph (Engine B), 1-to-1 mirror collapse, 5-timestamp + duration liveness, first-class `TurnAnchor` & `TaskDispatch`, automatic stage-loop namespacing, and `/atomic-git-commit` attribution. |
| [`ADR-011`](./ADR-011-stage-boundary-auto-split-durable-handoff-bundles-and-workstream-gui.md) | `ADR` | `accepted` | 6-signal workflow-boundary Auto-Split, evidence-first durable `HandoffBundle` with native attachment preservation, truthful Workstream/Loop/Artifact Desktop GUI mirror (demoting `2:Graph & DB`), and unified CLI packaging/setup. |
| [`ADR-012`](./ADR-012-living-artifact-skills-nested-loops-and-ecosystem-laws.md) | `ADR` | `accepted` | Shipped 4-skill `.agents/skills/**` pack, strict Two-Tier `LivingArtifact` admission (`9` canonical families, multi-level `PRD -> Epic -> Arch -> Spec -> Plan -> Ticket <-> GitHub`, `covered_digest`, nested `AGENTS.md`/`GLOSSARY.md`), first-class nested `WorkflowLoop` nodes (`/teamwork`/`/boost`/`/swarm`/`/workflow`/TDD/debug/UAT), `25`-object ecosystem (`23` relational incl. normalized `classification_tag` + `hivemind_fts` + `memory_chunk`), 3-layer `EQL-3` enforcement, and the 5 Ecosystem Qualification Laws (`EQL-1..EQL-5`) + 6-factor staleness/conflict engine. |
| [`ADR-013`](./ADR-013-local-vector-memory-palace-warmup-and-minimal-mcp-surface.md) | `ADR` | `accepted` | MemPalace-inspired thin local-run vector memory palace (`vectors.sqlite` `int8` BLOBs + lazy `onnxruntime-node` `device: "cpu"` + `@huggingface/tokenizers` / Ollama / fallback + relevance-gated 4-signal RRF + dual `tunnel_structural`/`tunnel_similar` cross-wing Tunnels), Dual Main/Subagent L0/L1 Session Warm-Up (`<= 500` / `<= 450` tok, `instructions.entry.put` + `ctx.session.synthetic` fallback), and Terminal-First + strict `4`-tool cross-platform MCP cap (`orient`, `search`, `traverse`, `record`, wired via `ctx.mcp.transform`). |

*Primary empirical evidence:* [`RF-SUB-11`](../research/RF-SUB-11-live-session-forensics-and-e3-premise-failure.md), [`RF-SUB-12`](../research/RF-SUB-12-bun-onnx-embedder-spike.md).

---

## 2. Preserved Cross-Epic ADRs *(Active Invariants Carried into E4)*

| ID | Status | Scope Preserved |
|---|---|---|
| [`ADR-004`](./ADR-004-hybrid-daemon-and-steward-coplugin-boundary.md) | `accepted` *(partial)* | `DEC-02` Option A disjoint co-plugin custody with `hivemind-steward-oc-devin-dev` and single-writer WAL discipline. |
| [`ADR-005`](./ADR-005-acp-registry-hybrid-and-tiered-harness-rollout.md) | `accepted` | Hybrid ACP Agents Registry discovery, explicit `quarantine.json` merge, client-resolved `RegistryHarnessId`, 3-state `ArtifactIntegrityVerdict`, zero-dep `packages/acp-contract/`, and AST-banned private stores. |

---

## 3. As-Built Epic `E3` Baseline *(Live Codebase at `HEAD 73292a4`; Live-Test Enforced Until `SPEC-E4-01`)*

| Artifact | Status | Notes |
|---|---|---|
| [`CONTROL-PLANE-BLUEPRINT.md`](./CONTROL-PLANE-BLUEPRINT.md) | `as_built_e3` *(proposed supersession by `CODEBASE-DESIGN-E4.md`)* | Enforces the live `16`-table + `hivemind_fts` E3 DDL and 7-module DAG checked by `test/boundaries.test.ts`. |
| [`ADR-007`](./ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md) | `accepted_e3` *(proposed amendment by `ADR-009`, `ADR-010`, `ADR-012`, `ADR-013`)* | Out-of-repo `~/.hivemind/`, passive `.git/` watch, `O(dirty)` digest, `Adaptive Read-Only Opener`, KV-prefix-cache protection. |
| [`ADR-008`](./ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md) | `accepted_e3` *(proposed supersession by `ADR-011`)* | Electron `main(ctx)` `Ipc.define` bridge, OpenTUI retirement, Steward co-surface boundary, E3 GUI & 4-signal Auto-Split. |

---

## 4. Archived Historical Architecture Docs

All superseded E1, E2, and early E3 redesign artifacts live cleanly under [`.planning/archive/`](../archive/README.md):
- `ADR-001`, `ADR-002`, `ADR-003`, `ADR-006`, `DEEP-MODULE-DESIGN.md`, `FEATURE-MAP.md` -> [`.planning/archive/e1-e2/architecture/`](../archive/e1-e2/architecture/)
- Early E3 redesign thesis (`hivemind-substrate-first-principles-redesign.md`) -> [`.planning/archive/e3/hivemind-substrate-first-principles-redesign-e3.md`](../archive/e3/hivemind-substrate-first-principles-redesign-e3.md)
