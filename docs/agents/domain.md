# Domain context

This repo (`hivemind-substrate`) is a **single context**: one bounded domain covering the Repo/Git-first, multi-project Trajectory Control Plane (`Repository & Change Truth (Layer 0)`, `Project-Wide Intelligence & Custody (Layer 1)`, `Work, Cross-Harness Trajectories & Continuity (Layer 2)`, `Verification Receipts & Self-Learning (Layer 3)`, plus `Human Surfaces, Auto-Split & ACP Interoperability`), one root `GLOSSARY.md` (no `GLOSSARY-MAP.md` split per `domain-modeling`), and ADRs under `.planning/architecture/`.

## Canonical artifacts

- `GLOSSARY.md` — single root glossary grouped into 5 clusters (`Repository & Change Truth (Layer 0)`, `Project-Wide Intelligence & Custody (Layer 1)`, `Work, Cross-Harness Trajectories & Continuity (Layer 2)`, `Verification Receipts & Self-Learning (Layer 3)`, `Human Surfaces, Auto-Split & ACP Interoperability`). Read it before naming anything.
- `STRUCTURE.md` — live active inventory across `packages/acp-contract/` + 7 acyclic depth-2 modules (`0` legacy E2/OpenTUI files; rollback refs archived at `archive/e2-baseline` `e00d212` and `archive/e2-gui-wip` `1150534`).
- `.planning/SPEC.md` — sole authoritative Epic `E4` product and architecture specification (`SPEC-E4-01` Rev 2, `approved` via `SPEC-REVIEW-E4-REV2.md` Pass #2 `PASS`, `REQ-E4-01..14`, `J1..J5`).
- `.planning/UI-SPEC.md` — authoritative Epic `E4` human-surface specification (`UI-SPEC-E4-01` Rev 2, `approved`: active-session-bound `1:Trajectory`, interactive SVG/HTML `2:Map` canvas, clean `3:Setup` + Click-to-`@ Mention` `ComposerNote` chips, and preserved `ComposerPill` `HandoffBundle`).
- `.planning/architecture/INDEX.md` — architecture navigation covering Epic `E4` Rev 2 (`PRODUCT-REDESIGN-E4.md`, `DOMAIN-MODEL-E4.md`, `CODEBASE-DESIGN-E4.md`, `CONTROL-PLANE-BLUEPRINT.md`, accepted `ADR-009..014`), E3 ADRs (`ADR-007`, `ADR-008`), preserved `ADR-004`/`ADR-005`, and archived `E1`/`E2` artifacts under `.planning/archive/`.
- `.planning/architecture/CONTROL-PLANE-BLUEPRINT.md` — authoritative Epic `E4` Rev 2 technical blueprint (`25` canonical SQLite objects: `23` relational + `hivemind_fts` in `control-plane.sqlite` + `memory_chunk` in `vectors.sqlite`, 7 depth-2 modules, `DaemonIpc` + HTTP/MCP/CLI contracts) enforced by `test/boundaries.test.ts`.
- `.planning/architecture/ADR-NNN-slug.md` — architecture decisions: `ADR-014` (`accepted` E4 Rev 2); `ADR-009`, `ADR-010`, `ADR-011`, `ADR-012`, `ADR-013` (`accepted` E4); `ADR-007` & `ADR-008` (`accepted` E3); `ADR-004` & `ADR-005` (`preserved`); archived `ADR-001..003` & `ADR-006` under `.planning/archive/e1-e2/architecture/`.
- `.planning/decisions.tsv` — append-only decision trail (`#1..26`).
- `.planning/research/INDEX.md` — active research (`RF-SUB-13` post-`E4.5` pure-code + live-DB audit, `RF-SUB-12` Bun ONNX spike, `RF-SUB-11` E4 live forensics, `RF-SUB-10` E3 baseline) plus indexed links to archived `RF-SUB-01..09` under `.planning/archive/`.
- `.planning/wayfinder/` — discovery packets (`DECISION-PACKET-E3-REDESIGN.md` plus historical E1/E2 maps).
- `docs/teach-me/` — foundational architecture dossiers.

## Working rules

- **Amend, never fork:** One authoritative `.planning/SPEC.md`, one `.planning/UI-SPEC.md`, one root `GLOSSARY.md`, and one ADR per architectural seam.
- **Cite requirements, never restate:** Requirements live in `.planning/SPEC.md` (`REQ-E4-*`); E4 tickets cite `REQ-E4-*`, `J1..J5`, `S1..S20`, and `ADR-*` anchors rather than copying spec prose.
- **Glossary hygiene:** New domain terms land in `GLOSSARY.md` under the matching cluster without source file paths, code/db extensions, CLI flags, or programmatic ID prefixes (verified by `checkE4DocConsistency`).
- **Flag decision conflicts:** If a design or diff contradicts an accepted or proposed ADR (`ADR-004`, `ADR-005`, `ADR-007..014`), call it out explicitly before editing.
