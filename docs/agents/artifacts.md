# Artifacts: paths and naming

Read this before creating or locating any planning artifact in this repository.
`project-skeleton` decides **which** artifact a piece of work needs; this file
says **where** it lives and **what** it is called. For harness discovery,
5-role agent routing, and verification gates, see [`harness-and-agents.md`](./harness-and-agents.md).

| Artifact | Path | Name / ID |
|---|---|---|
| Project facts | `.planning/PROJECT.md` | — |
| Epics and phase order | `.planning/ROADMAP.md` | epics `E1` (`superseded`), `E2` (`superseded`), `E3` (`active`, `E3.0..E3.3`) |
| Current position | `.planning/STATE.md` | `<= 60` lines strict |
| Architecture & module map | `STRUCTURE.md` & `.planning/architecture/CONTROL-PLANE-BLUEPRINT.md` | — |
| Authoritative product spec | `.planning/SPEC.md` | `SPEC-E3-01`, requirements `REQ-E3-<NN>`, slices `VS-<N>` |
| Authoritative UI spec | `.planning/UI-SPEC.md` | `UI-SPEC-E3-01` |
| Ticket graph | `.planning/phases/<slug>/TICKET-INDEX.md` | — |
| Ticket | `.planning/phases/<slug>/tickets/<ID>.md` | `<PREFIX>-<NN>`, prefix per phase (`E31`, `E32`, `E33`) |
| Gap / bug / refactor plan | `.planning/phases/<slug>/PLAN.md` (or `plans/<NN>-<slug>.md`) | `PLAN-E33-STAB-01` (`desktop-control-center-autosplit-and-cutover/PLAN.md`), `<PREFIX>-P<NN>` |
| UAT record | `.planning/phases/<slug>/UAT.md` | — |
| Reviews / evidence | `.planning/reviews/`, `.planning/phases/<slug>/reviews/`, `.audit/` | `SPEC-REVIEW-E3.md`, etc. |
| Research & prototypes | `.planning/research/INDEX.md` & `prototype/` | `RF-SUB-01..10` |
| Owner prompt archive | `.planning/human-used-prompting/` | historical prompt & critique archive (protected, read-only) |
| Glossary / ADRs / decision log | see [`domain.md`](./domain.md) | `ADR-004`, `ADR-005`, `ADR-007`, `ADR-008` (active), `decisions.tsv` (`#1..23`) |

## Phase prefixes

| Phase / Epic | Slug | Prefix | Status |
|---|---|---|---|
| `E3.0` | `wave-0-kv-cache-valve-protection` | — | `done` (`9995c7d`) |
| `E3.1` | `repo-git-first-core-and-zero-yaml-intel` | `E31` | `engineering_verified` / `uat_pending` (Wave 1, `VS-1`) |
| `E3.2` | `cross-harness-observers-mcp-and-receipts` | `E32` | `engineering_verified` / `uat_pending` (Wave 2, `VS-2`/`VS-3`) |
| `E3.3` | `desktop-control-center-autosplit-and-cutover` | `E33` | `engineering_verified` / `uat_pending` (Wave 3, `VS-4`; stabilized via `PLAN-E33-STAB-01`) |
| `E2.0..E2.5` | `core-stabilization-and-steward-coexistence` .. `hybrid-daemon-rrf-recall-and-tier2-harnesses` | `CTL0`–`CTL5` | `superseded` (`17/17` `engineering_verified`, `archive/e2-baseline` `e00d212`) |
| `E1.1..E1.3` | `trajectory-working-memory`, `codebase-structural-graph`, `viewport-synthesis-compaction` | `TWM`, `CSG`, `VSC` | `superseded` (`DEC-06`) |

## Ticket frontmatter fields the skills read

`id`, `phase`, `status` (`todo`, `in_progress`, `done`, `blocked`, `superseded`), `dependencies` (ticket ids),
`github_issue` (number or `null`; `null` means not yet published).
Standard local ticket frontmatter preserves all 20 canonical keys (`kind`, `id`, `phase`, `title`, `status`, `type`, `owner`, `spec_anchor`, `requirements`, `spec_requirements`, `adr_anchors`, `domain_context_anchors`, `dependencies`, `write_lease`, `file_surface`, `proves`, `validation_grep`, `probe_anchors`, `tdd`, `github_issue`) plus traceability fields (`uri`, `slices`, `code_anchors`, `test_anchors`).
