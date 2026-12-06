# Domain context

This repo (`hivemind-substrate`) is a **single context**: one bounded domain covering the Repo/Git-first, multi-project Trajectory Control Plane (`Repository & Change Truth (Layer 0)`, `Project-Wide Intelligence & Custody (Layer 1)`, `Work, Cross-Harness Trajectories & Continuity (Layer 2)`, `Verification Receipts & Self-Learning (Layer 3)`, plus `Human Surfaces, Auto-Split & ACP Interoperability`), one root `GLOSSARY.md` (no `GLOSSARY-MAP.md` split per `domain-modeling`), and ADRs under `.planning/architecture/`.

## Canonical artifacts

- `GLOSSARY.md` — single root glossary grouped into 5 clusters (`Repository & Change Truth (Layer 0)`, `Project-Wide Intelligence & Custody (Layer 1)`, `Work, Cross-Harness Trajectories & Continuity (Layer 2)`, `Verification Receipts & Self-Learning (Layer 3)`, `Human Surfaces, Auto-Split & ACP Interoperability`). Read it before naming anything.
- `STRUCTURE.md` — as-built post-Wave 3 stabilized inventory (`91` active TS/TSX source files / `30,605` LOC across `packages/acp-contract/` + 7 acyclic depth-2 modules; `0` legacy E2/OpenTUI files; rollback refs archived at `archive/e2-baseline` `e00d212` and `archive/e2-gui-wip` `1150534`).
- `.planning/SPEC.md` — sole authoritative as-built Epic `E3` product and architecture specification (`SPEC-E3-01`, `engineering_verified` / `uat_failed_redesign_e4` across `VS-1..VS-4`, `REQ-E3-01..12`, superseding `SPEC-CTL-01`; `SPEC-E4-01` authorized after `D-E4-1..D-E4-8` ratification).
- `.planning/UI-SPEC.md` — authoritative Epic `E3` human-surface specification (`UI-SPEC-E3-01`: OpenCode Desktop Multi-Project Control Center, 3-tab side panel, Steward-aware `ComposerPill`, and 4-signal `Auto-Split`).
- `.planning/architecture/INDEX.md` — architecture navigation covering Epic `E4` redesign (`PRODUCT-REDESIGN-E4.md`, `DOMAIN-MODEL-E4.md`, `CODEBASE-DESIGN-E4.md` `approved_for_spec`; `ADR-009..013` `proposed`), as-built Epic `E3` (`CONTROL-PLANE-BLUEPRINT.md`, `ADR-007`, `ADR-008`), preserved `ADR-004`/`ADR-005`, and archived `E1`/`E2` artifacts under `.planning/archive/`.
- `.planning/architecture/CONTROL-PLANE-BLUEPRINT.md` — as-built Epic `E3` technical blueprint (`16` tables + `hivemind_fts`, 7 depth-2 modules) currently enforced by `test/boundaries.test.ts` until `SPEC-E4-01`.
- `.planning/architecture/ADR-NNN-slug.md` — architecture decisions: `ADR-009`, `ADR-010`, `ADR-011`, `ADR-012`, `ADR-013` (`proposed` E4 until `SPEC-E4-01` `spec-review`); `ADR-007` & `ADR-008` (`accepted` E3 as-built); `ADR-004` & `ADR-005` (`preserved`); archived `ADR-001..003` & `ADR-006` under `.planning/archive/e1-e2/architecture/`.
- `.planning/decisions.tsv` — append-only decision trail (`#1..24`).
- `.planning/research/INDEX.md` — active research (`RF-SUB-11` E4 live forensics, `RF-SUB-10` E3 baseline) plus indexed links to archived `RF-SUB-01..09` under `.planning/archive/`.
- `.planning/wayfinder/` — discovery packets (`DECISION-PACKET-E3-REDESIGN.md` plus historical E1/E2 maps).
- `docs/teach-me/` — foundational architecture dossiers.

## Working rules

- **Amend, never fork:** One authoritative `.planning/SPEC.md`, one `.planning/UI-SPEC.md`, one root `GLOSSARY.md`, and one ADR per architectural seam.
- **Cite requirements, never restate:** Requirements live in `.planning/SPEC.md` (`REQ-E3-*`); E3 tickets cite `REQ-E3-*`, `VS-*`, and `ADR-*` anchors rather than copying spec prose.
- **Glossary hygiene:** New domain terms land in `GLOSSARY.md` under the matching cluster without source file paths, shell commands, or implementation details.
- **Flag decision conflicts:** If a design or diff contradicts an accepted ADR (`ADR-004`, `ADR-005`, `ADR-007`, `ADR-008`), call it out explicitly before editing.
