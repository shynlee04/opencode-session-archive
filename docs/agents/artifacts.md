# Artifacts: paths and naming

Read this before creating or locating any planning artifact in this repository.
`project-skeleton` decides **which** artifact a piece of work needs; this file
says **where** it lives and **what** it is called.

| Artifact | Path | Name / ID |
|---|---|---|
| Project facts | `.planning/PROJECT.md` | - |
| Epics and phase order | `.planning/ROADMAP.md` | epics `E1` (superseded), `E2` (`active`), phases `E2.0..E2.5` |
| Current position | `.planning/STATE.md` | `<= 60` lines |
| Architecture & module map | `STRUCTURE.md` & `.planning/architecture/CONTROL-PLANE-BLUEPRINT.md` | - |
| Authoritative product spec | `.planning/SPEC.md` | `SPEC-CTL-01`, requirements `REQ-CTL-<NN>`, slices `VS-<N>` |
| Ticket graph (`E2`) | `.planning/phases/<slug>/TICKET-INDEX.md` | - |
| Ticket (`E2`) | `.planning/phases/<slug>/tickets/<ID>.md` | `<PREFIX>-<NN>`, prefix per phase |
| Gap / bug / refactor plan | `.planning/phases/<slug>/plans/<NN>-<slug>.md` | `<PREFIX>-P<NN>` |
| UAT record | `.planning/phases/<slug>/UAT.md` | - |
| Reviews / evidence | `.planning/phases/<slug>/reviews/` and `.audit/` | - |
| Research & prototypes | `.planning/research/INDEX.md` & `prototype/` | `RF-SUB-<NN>` |
| Owner prompt archive | `.planning/human-used-prompting/` | historical prompt design notes (read-only) |
| Glossary / ADRs / decision log | see `domain.md` | `ADR-001..006`, `decisions.tsv` |

## Phase prefixes

| Phase / Epic | Slug | Prefix | Status |
|---|---|---|---|
| `E2.0` | `core-stabilization-and-steward-coexistence` | `CTL0` | `planned` |
| `E2.1` | `human-coordination-cockpit-and-nl-steering` | `CTL1` | `planned` |
| `E2.2` | `cross-harness-handoff-and-acp-registry` | `CTL2` | `planned` |
| `E2.3` | `agent-code-and-test-intelligence` | `CTL3` | `planned` |
| `E2.4` | `living-governance-kb-and-action-automation` | `CTL4` | `planned` |
| `E2.5` | `hybrid-daemon-rrf-recall-and-tier2-harnesses` | `CTL5` | `planned` |
| `E1.1..E1.3` | `trajectory-working-memory`, `codebase-structural-graph`, `viewport-synthesis-compaction` | `TWM`, `CSG`, `VSC` | `superseded` (`DEC-06`) |

## Ticket frontmatter fields the skills read

`id`, `phase`, `status` (`todo`, `in_progress`, `done`, `blocked`, `superseded`), `dependencies` (ticket ids),
`github_issue` (number or `null`; `null` means not yet published).
Standard local `E2` ticket frontmatter preserves all 20 canonical keys (`kind`, `id`, `phase`, `title`, `status`, `type`, `owner`, `spec_anchor`, `requirements`, `spec_requirements`, `adr_anchors`, `domain_context_anchors`, `dependencies`, `write_lease`, `file_surface`, `proves`, `validation_grep`, `probe_anchors`, `tdd`, `github_issue`) plus L2 graph fields (`uri`, `slices`, `code_anchors`, `test_anchors`).
