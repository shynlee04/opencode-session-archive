# Domain context

This repo (`hivemind-substrate`) is a **single context**: one bounded domain covering the Repo/Git-first, multi-project Trajectory Control Plane (`Repository & Change Truth (Layer 0)`, `Project-Wide Intelligence & Custody (Layer 1)`, `Work, Cross-Harness Trajectories & Continuity (Layer 2)`, `Verification Receipts & Self-Learning (Layer 3)`, plus `Human Surfaces, Auto-Split & ACP Interoperability`), one root `GLOSSARY.md` (no `GLOSSARY-MAP.md` split per `domain-modeling`), and ADRs under `.planning/architecture/`.

## Canonical artifacts

- `GLOSSARY.md` — single root glossary grouped into 5 clusters (`Repository & Change Truth (Layer 0)`, `Project-Wide Intelligence & Custody (Layer 1)`, `Work, Cross-Harness Trajectories & Continuity (Layer 2)`, `Verification Receipts & Self-Learning (Layer 3)`, `Human Surfaces, Auto-Split & ACP Interoperability`). Read it before naming anything.
- `STRUCTURE.md` — as-built post-Wave 3 stabilized inventory (`91` active TS/TSX source files / `30,605` LOC across `packages/acp-contract/` + 7 acyclic depth-2 modules; `0` legacy E2/OpenTUI files; rollback refs archived at `archive/e2-baseline` `e00d212` and `archive/e2-gui-wip` `1150534`).
- `.planning/SPEC.md` — sole authoritative product and architecture specification (`SPEC-E3-01`, `engineering_verified` / `uat_pending` across `VS-1..VS-4`, `REQ-E3-01..12`, superseding `SPEC-CTL-01`).
- `.planning/UI-SPEC.md` — authoritative Epic `E3` human-surface specification (`UI-SPEC-E3-01`: OpenCode Desktop Multi-Project Control Center, 3-tab side panel, Steward-aware `ComposerPill`, and 4-signal `Auto-Split`).
- `.planning/architecture/CONTROL-PLANE-BLUEPRINT.md` — Epic `E3` technical blueprint detailing the 7 depth-2 deep modules (`packages/acp-contract/` + `src/{core,store,git-intel,observers,daemon,cli,surfaces}/`), `~/.hivemind/control-plane.sqlite` (`16` tables + `hivemind_fts`), loopback HTTP/MCP/SSE + Electron IPC contracts, and global `.dependency-cruiser.cjs` (`ACTIVE_WAVE = 3`) + `test/boundaries.test.ts` AST gates.
- `.planning/architecture/ADR-NNN-slug.md` — architecture decisions: `ADR-007` & `ADR-008` (`accepted` E3), `ADR-004` (`preserved`, partially superseded by `ADR-007`) & `ADR-005` (`preserved`), plus historical `ADR-001..003` & `ADR-006`.
- `.planning/decisions.tsv` — append-only decision trail (`#1..23`).
- `.planning/research/INDEX.md` — indexed research dossiers (`RF-SUB-01..10`), Wave 0 / Spikes `S1`–`S4` evidence, and historical Wave 2 prototypes.
- `.planning/wayfinder/` — discovery packets (`DECISION-PACKET-E3-REDESIGN.md` plus historical E1/E2 maps).
- `docs/teach-me/` — foundational architecture dossiers.

## Working rules

- **Amend, never fork:** One authoritative `.planning/SPEC.md`, one `.planning/UI-SPEC.md`, one root `GLOSSARY.md`, and one ADR per architectural seam.
- **Cite requirements, never restate:** Requirements live in `.planning/SPEC.md` (`REQ-E3-*`); E3 tickets cite `REQ-E3-*`, `VS-*`, and `ADR-*` anchors rather than copying spec prose.
- **Glossary hygiene:** New domain terms land in `GLOSSARY.md` under the matching cluster without source file paths, shell commands, or implementation details.
- **Flag decision conflicts:** If a design or diff contradicts an accepted ADR (`ADR-004`, `ADR-005`, `ADR-007`, `ADR-008`), call it out explicitly before editing.
