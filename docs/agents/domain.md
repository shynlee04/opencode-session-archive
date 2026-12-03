# Domain context

This repo (`hivemind-substrate`) is a **single context**: one bounded domain covering the Cross-Harness, Four-Layer Context-Management & Trajectory Control Plane (L1 Code & Test Intelligence, L2 Living Core Governance, L3 Project Synthesis KB, L4 Cross-Harness Trajectory & Hybrid Recall, plus the Human Coordination Cockpit), one `GLOSSARY.md`, and ADRs under `.planning/architecture/`.

## Canonical artifacts

- `GLOSSARY.md` - canonical domain terms grouped by cluster (`Memory Boundaries & The Box of Context`, `The Four-Layer Control Plane`, `Dual-Persona Surfaces & Human Coordination`, `Cross-Harness Ingestion, ACP Registry & Daemon Outbox`, `Trajectory, Delegation & Provenance`, `Working-Set Valve & Code Intelligence`). Read it before naming anything.
- `STRUCTURE.md` - frozen `E1` baseline inventory, Wave 2 prototype paths, target `E2` `< 600` LOC deep-module tree, and structural boundary invariants.
- `.planning/SPEC.md` - sole authoritative specification (`SPEC-CTL-01`, `REQ-CTL-01..11`, `VS-1..VS-5`).
- `.planning/architecture/CONTROL-PLANE-BLUEPRINT.md` - `E2` decomposition map, SQLite DDL delta, RPC/daemon IPC contracts, and structural boundary test rules (superseding historical `DEEP-MODULE-DESIGN.md` for `E2`).
- `.planning/architecture/ADR-NNN-slug.md` - architecture decisions (`ADR-001..003` historical `E1`, `ADR-004..006` active `E2`).
- `.planning/decisions.tsv` - append-only decision trail (`#1..14`).
- `.planning/research/INDEX.md` - indexed research dossiers (`RF-SUB-01..09`) and Wave 2 evidential prototypes.
- `.planning/wayfinder/` - discovery maps (`REDIRECTION-DECISION-MAP.md`, `WF-SUB-12-redirection-directives.md`, `MAP-HIVEMIND-SUBSTRATE.md`).
- `docs/teach-me/` - foundational architecture dossiers.

## Working rules

- Amend, never fork: one authoritative `.planning/SPEC.md`, one ADR per seam, one glossary term per concept.
- Requirements live in `.planning/SPEC.md` (`REQ-CTL-*`); `E2` tickets cite `REQ-CTL-*` and `VS-*` IDs rather than restating behavior.
- New domain terms land in `GLOSSARY.md` in the right cluster without code paths or requirements.
