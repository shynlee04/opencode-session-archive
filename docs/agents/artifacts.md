# Artifacts: paths and naming

Read this before creating or locating any planning artifact in this repository.
`project-skeleton` decides **which** artifact a piece of work needs; this file
says **where** it lives and **what** it is called. For harness discovery,
5-role agent routing, and verification gates, see [`harness-and-agents.md`](./harness-and-agents.md).

| Artifact | Path | Name / ID |
|---|---|---|
| Project facts | `.planning/PROJECT.md` | — |
| Epics and phase order | `.planning/ROADMAP.md` | epics `E1` (`archived`), `E2` (`archived`), `E3` (`superseded` by `E4`), `E4` (`active`, `E4.1..E4.5` sliced) |
| Current position | `.planning/STATE.md` | `<= 60` lines strict |
| Architecture & module map | `STRUCTURE.md`, `.planning/architecture/INDEX.md`, `CODEBASE-DESIGN-E4.md` (E4 target), `CONTROL-PLANE-BLUEPRINT.md` (as-built E3 until `E4.2`) | — |
| Authoritative product spec | `.planning/SPEC.md` | `SPEC-E4-01` (`approved`, superseding `SPEC-E3-01`) |
| Authoritative UI spec | `.planning/UI-SPEC.md` | `UI-SPEC-E4-01` (`approved`, superseding `UI-SPEC-E3-01`) |
| Ticket graph | `.planning/phases/<slug>/TICKET-INDEX.md` | `.planning/phases/INDEX.md` (`E41..E45` active, `E31..E33` as-built E3; E1/E2 archived under `.planning/archive/`) |
| Ticket | `.planning/phases/<slug>/tickets/<ID>.md` | `<PREFIX>-<NN>`, prefix per phase (`E41`–`E45`, `E31`–`E33`) |
| Gap / bug / refactor plan | `.planning/phases/<slug>/PLAN.md` (or `plans/<NN>-<slug>.md`) | `PLAN-E33-STAB-01` (`desktop-control-center-autosplit-and-cutover/PLAN.md`), `<PREFIX>-P<NN>` |
| UAT record | `.planning/phases/<slug>/UAT.md` | — |
| Reviews / evidence | `.planning/reviews/`, `.planning/phases/<slug>/reviews/`, `.audit/` | `SPEC-REVIEW-E4.md` (`PASS`), `SPEC-REVIEW-E3.md`, etc. |
| Research & prototypes | `.planning/research/INDEX.md` & `prototype/` | `RF-SUB-12` (E4 ONNX spike), `RF-SUB-11` (E4 forensics), `RF-SUB-10` (E3); `RF-SUB-01..09` archived under `.planning/archive/` |
| Historical archive | `.planning/archive/README.md` | Superseded `E1`, `E2`, and early `E3` phases, research, and architecture docs |
| Owner prompt archive | `.planning/human-used-prompting/` | historical prompt & critique archive (protected, read-only) |
| Glossary / ADRs / decision log | see [`domain.md`](./domain.md) | `ADR-004`, `ADR-005` (preserved); `ADR-007`, `ADR-008` (E3); `ADR-009..013` (`accepted` E4); `decisions.tsv` (`#1..25`) |

## Phase prefixes

| Phase / Epic | Slug | Prefix | Status |
|---|---|---|---|
| `E4.1` | `observers-sqlite-hygiene-and-passive-receipts` | `E41` | `planned` (`SPEC-E4-01` sliced) |
| `E4.2` | `code-atlas-living-artifacts-and-ecosystem-ddl` | `E42` | `planned` (`SPEC-E4-01` sliced) |
| `E4.3` | `nested-loops-staleness-autosplit-and-handoff` | `E43` | `planned` (`SPEC-E4-01` sliced) |
| `E4.4` | `vector-memory-palace-warmup-mcp-and-skills` | `E44` | `planned` (`SPEC-E4-01` sliced) |
| `E4.5` | `workstream-desktop-gui-packaging-and-docs` | `E45` | `planned` (`SPEC-E4-01` sliced) |
| `E3.0` | `wave-0-kv-cache-valve-protection` | — | `done` (`9995c7d`) |
| `E3.1` | `repo-git-first-core-and-zero-yaml-intel` | `E31` | `engineering_verified` (`uat_failed_redesign_e4`) |
| `E3.2` | `cross-harness-observers-mcp-and-receipts` | `E32` | `engineering_verified` (`uat_failed_redesign_e4`) |
| `E3.3` | `desktop-control-center-autosplit-and-cutover` | `E33` | `engineering_verified` (`uat_failed_redesign_e4`; `PLAN-E33-STAB-01`) |
| `E2.0..E2.5` | `.planning/archive/e2/phases/*` | `CTL0`–`CTL5` | `archived` / `superseded` (`archive/e2-baseline` `e00d212`) |
| `E1.1..E1.3` | `.planning/archive/e1/phases/*` | `TWM`, `CSG`, `VSC` | `archived` / `superseded` (`DEC-06`) |

## Ticket frontmatter fields the skills read

`id`, `phase`, `status` (`todo`, `in_progress`, `done`, `blocked`, `superseded`), `dependencies` (ticket ids),
`github_issue` (number or `null`; `null` means not yet published).
Standard local ticket frontmatter preserves all 20 canonical keys (`kind`, `id`, `phase`, `title`, `status`, `type`, `owner`, `spec_anchor`, `requirements`, `spec_requirements`, `adr_anchors`, `domain_context_anchors`, `dependencies`, `write_lease`, `file_surface`, `proves`, `validation_grep`, `probe_anchors`, `tdd`, `github_issue`) plus traceability fields (`uri`, `slices`, `code_anchors`, `test_anchors`).
