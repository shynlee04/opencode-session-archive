---
id: ARCHITECTURE-INDEX
kind: architecture-index
uri: hm://coding-projects/hivemind-substrate/architecture/INDEX
title: "Architecture Index — Active E4 Rev 2 Accepted ADRs, E3 Baseline & Preserved ADRs"
status: current
updated: 2026-12-07
---

# Architecture Index (`hivemind-substrate`)

Clean navigation across **active Epic `E4` Rev 2 architecture (`ADR-009..014` accepted)**, **preserved cross-epic ADRs**, and **archived `E1`/`E2`/`E3` historical design docs**.

## 1. Epic `E4` Architecture Suite *(Rev 2 `SPEC-E4-01` & `UI-SPEC-E4-01` `approved`; `ADR-009..014` `accepted`; cleared via [`SPEC-REVIEW-E4-REV2.md`](../reviews/SPEC-REVIEW-E4-REV2.md))*

| Artifact | Discipline | Status | Purpose |
|---|---|---|---|
| [`ADR-014`](./ADR-014-session-bound-trajectory-canvas-mention-and-ecosystem-truth.md) | `ADR` | **`accepted`** | **Rev 2 Paradigm Shift & 5-Law Repairs (`RF-SUB-13`):** Partially supersedes `ADR-011` GUI (`1:Workstreams` -> active-session-bound `1:Trajectory`, interactive SVG/HTML `2:Map` canvas, clean `3:Setup` + Click-to-`@ Mention` `ComposerNote` chips across native & Steward providers) and amends `ADR-012`/`ADR-013` with live-DB `EQL-1..5` producer/consumer/staleness/search/vector/hook/CLI/skill repairs (preserving exact `25`-object DDL & `7`-module DAG). |
| [`PRODUCT-REDESIGN-E4.md`](./PRODUCT-REDESIGN-E4.md) | `/product-manager` | `approved_for_spec` *(Rev 2)* | Dual-lens (PM + Systems Architect) redesign packet including Rev 2 Post-Audit Addendum (`RF-SUB-13`, active-session `1:Trajectory` + `2:Map` + `3:Setup` + `@ Mention`, Journey `J5`, `E4.6`, owner mandate `D-E4-9`). |
| [`DOMAIN-MODEL-E4.md`](./DOMAIN-MODEL-E4.md) | `/domain-modeling` | `approved_for_spec` *(Rev 2)* | Sharpened domain aggregates (`LivingArtifact`, `classification_tag`, nested `WorkflowLoop`, `Workstream`, `TurnAnchor`, `TaskDispatch`, `DeliverableCard`, `CodeAtlasEntry`, `HandoffBundle`, `MemoryPalace`, `SessionWarmUp`, plus Rev 2 `SessionTrajectory`, `TrajectoryCanvas`, `TrajectoryMentionChip`), 5-timestamp liveness + multi-lane `PassiveReceipt` laws, `EQL-1..EQL-5`, 6-factor staleness/conflict propagation, and `20` adversarial scenarios (`S1..S20`). |
| [`CODEBASE-DESIGN-E4.md`](./CODEBASE-DESIGN-E4.md) | `/codebase-design` | `approved_for_spec` *(Rev 2)* | Deepening the 7-module acyclic DAG shell, 6 Design-It-Twice seam comparisons (incl. Seam 6: Session-Bound Trajectory, Canvas & `@ Mention` `ComposerNote` chips), TypeScript public interfaces (`trajectory.ts`, `queries-trajectory.ts`, `trajectory-routes.ts`, `lookupGraphNodesLiteFromDb`, `DaemonIpc.getSessionTrajectory`), dead-code/IPC subtraction list, complete **25-object** Zero-Orphan Ecosystem Qualification Matrix, and behavioral verification surfaces. |
| [`CONTROL-PLANE-BLUEPRINT.md`](./CONTROL-PLANE-BLUEPRINT.md) | `blueprint` | `accepted` *(Rev 2)* | Authoritative 7-module topology, exact **25-object** E4 SQLite DDL (`23` relational + `hivemind_fts` + `memory_chunk`), updated HTTP/MCP/CLI/Electron `DaemonIpc` contracts (`getSessionTrajectory`, `prefetchModels`), `.dependency-cruiser.cjs`, and `test/boundaries.test.ts` gates. |
| [`ADR-009`](./ADR-009-dual-engine-code-atlas-and-zero-ceremony-programmatic-projection.md) | `ADR` | `accepted` | Git-blob-SHA-cached Polyglot Code Atlas (Engine A), passive multi-lane `VerificationReceipt` capture, terminal-native atomic Markdown views, `eager: true` removal, and `< 15 MB` SQLite/FTS5 hygiene. |
| [`ADR-010`](./ADR-010-two-axis-trajectory-turn-dispatch-anchors-and-stage-namespacing.md) | `ADR` | `accepted` | Two-axis canonical trajectory graph (Engine B), 1-to-1 mirror collapse, 5-timestamp + duration liveness, first-class `TurnAnchor` & `TaskDispatch`, automatic stage-loop namespacing, and `/atomic-git-commit` attribution. |
| [`ADR-011`](./ADR-011-stage-boundary-auto-split-durable-handoff-bundles-and-workstream-gui.md) | `ADR` | `accepted` *(GUI partially superseded by `ADR-014`)* | 6-signal workflow-boundary Auto-Split, evidence-first durable `HandoffBundle` with native attachment preservation, Desktop GUI mirror (GUI layout superseded by `ADR-014`), and unified CLI packaging/setup. |
| [`ADR-012`](./ADR-012-living-artifact-skills-nested-loops-and-ecosystem-laws.md) | `ADR` | `accepted` *(amended by `ADR-014`)* | Shipped 4-skill `.agents/skills/**` pack, strict Two-Tier `LivingArtifact` admission (`9` canonical families, multi-level `PRD -> Epic -> Arch -> Spec -> Plan -> Ticket <-> GitHub`, `covered_digest`, nested `AGENTS.md`/`GLOSSARY.md`), first-class nested `WorkflowLoop` nodes, `25`-object ecosystem, 3-layer `EQL-3` enforcement, and `EQL-1..EQL-5` + 6-factor staleness/conflict engine. |
| [`ADR-013`](./ADR-013-local-vector-memory-palace-warmup-and-minimal-mcp-surface.md) | `ADR` | `accepted` *(amended by `ADR-014`)* | MemPalace-inspired thin local-run vector memory palace (`vectors.sqlite` `int8` BLOBs + lazy `onnxruntime-node` `device: "cpu"` + `@huggingface/tokenizers` / Ollama / fallback + relevance-gated 4-signal RRF + dual `tunnel_structural`/`tunnel_similar` cross-wing Tunnels), Dual Main/Subagent L0/L1 Session Warm-Up, and Terminal-First + strict `4`-tool cross-platform MCP cap (`ctx.mcp.transform`). |

*Primary empirical evidence:* [`RF-SUB-13`](../research/RF-SUB-13-pure-code-adversarial-and-live-stress-audit.md), [`RF-SUB-12`](../research/RF-SUB-12-bun-onnx-embedder-spike.md), [`RF-SUB-11`](../research/RF-SUB-11-live-session-forensics-and-e3-premise-failure.md).

---

## 2. Preserved Cross-Epic ADRs *(Active Invariants Carried into E4)*

| ID | Status | Scope Preserved |
|---|---|---|
| [`ADR-004`](./ADR-004-hybrid-daemon-and-steward-coplugin-boundary.md) | `accepted` *(partial)* | `DEC-02` Option A disjoint co-plugin custody with `hivemind-steward-oc-devin-dev` and single-writer WAL discipline. |
| [`ADR-005`](./ADR-005-acp-registry-hybrid-and-tiered-harness-rollout.md) | `accepted` | Hybrid ACP Agents Registry discovery, explicit `quarantine.json` merge, client-resolved `RegistryHarnessId`, 3-state `ArtifactIntegrityVerdict`, zero-dep `packages/acp-contract/`, and AST-banned private stores. |

---

## 3. Historical Epic `E3` ADRs *(Amended / Superseded by Epic `E4`)*

| Artifact | Status | Notes |
|---|---|---|
| [`ADR-007`](./ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md) | `accepted_e3` *(amended by `ADR-009`, `ADR-010`, `ADR-012`, `ADR-013`, `ADR-014`)* | Out-of-repo `~/.hivemind/`, passive `.git/` watch, `O(dirty)` digest, `Adaptive Read-Only Opener`, KV-prefix-cache protection. |
| [`ADR-008`](./ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md) | `accepted_e3` *(partially superseded by `ADR-011` & `ADR-014`)* | Electron `main(ctx)` `Ipc.define` bridge, OpenTUI retirement, Steward co-surface boundary, E3 GUI & 4-signal Auto-Split. |

---

## 4. Archived Historical Architecture Docs

All superseded E1, E2, and early E3 redesign artifacts live cleanly under [`.planning/archive/`](../archive/README.md):
- `ADR-001`, `ADR-002`, `ADR-003`, `ADR-006`, `DEEP-MODULE-DESIGN.md`, `FEATURE-MAP.md` -> [`.planning/archive/e1-e2/architecture/`](../archive/e1-e2/architecture/)
- Early E3 redesign thesis (`hivemind-substrate-first-principles-redesign.md`) -> [`.planning/archive/e3/hivemind-substrate-first-principles-redesign-e3.md`](../archive/e3/hivemind-substrate-first-principles-redesign-e3.md)
