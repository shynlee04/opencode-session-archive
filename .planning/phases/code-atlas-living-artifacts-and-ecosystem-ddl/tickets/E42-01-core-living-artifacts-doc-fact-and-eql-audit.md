---
kind: ticket
id: E42-01
uri: hm://coding-projects/hivemind-substrate/tickets/E42-01
phase: code-atlas-living-artifacts-and-ecosystem-ddl
title: "src/core/ 9-Family LivingArtifact Classifier, DocFactVerdict & EQL-1..5 Audit Types"
status: todo
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [E4.2]
requirements: [REQ-E4-05, REQ-E4-12]
spec_requirements: [REQ-E4-05, REQ-E4-12]
adr_anchors: [ADR-009, ADR-012]
domain_context_anchors: [GLOSSARY.md, .planning/architecture/DOMAIN-MODEL-E4.md]
dependencies: [E41-04]
write_lease: [src/core/index.ts, src/core/lib/living-artifacts.ts, src/core/lib/ecosystem-audit.ts, src/core/lib/scrubber.ts, src/core/lib/types.ts, test/core.test.ts]
file_surface: [src/core/index.ts, src/core/lib/living-artifacts.ts, src/core/lib/ecosystem-audit.ts, src/core/lib/scrubber.ts, src/core/lib/types.ts, test/core.test.ts]
code_anchors: [src/core/index.ts, src/core/lib/living-artifacts.ts, src/core/lib/ecosystem-audit.ts]
test_anchors: [test/core.test.ts]
proves: "bun test test/core.test.ts && bun run lint:boundaries && bun run typecheck"
validation_grep: "classifyLivingArtifact|LivingArtifactFamily|DocFactVerdict|CANONICAL_E4_SCHEMA_OBJECTS @ src/core/ test/core.test.ts"
probe_anchors: [.planning/architecture/ADR-012-living-artifact-skills-nested-loops-and-ecosystem-laws.md, .planning/reviews/SPEC-REVIEW-E4.md]
tdd: true
github_issue: null
---

# E42-01: `src/core/` 9-Family `LivingArtifact` Classifier, `DocFactVerdict` & `EQL-1..5` Audit Types

## Requirements / user outcome

- **Requirements:** `REQ-E4-05`, `REQ-E4-12` · **Slice:** `E4.2` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-009`, `ADR-012`
- **Outcome:** Implement pure browser-safe 9-family `LivingArtifact` path/contract classification (admitting `constitution`, `skeleton`, `domain_vocabulary`, `architecture_decision`, `product_breakdown`, `execution_plan`, `ticket`, `discovery_research`, `quality_loop_artifact`; rejecting `.audit/`, archives, scratch notes, and `session-*.{md,json}` pre-insert as `NOISE`), mechanical `DocFactVerdict` grading, `classification_tag` facet extraction (GitHub labels, 5 triage roles, loop labels), `EQL-1..5` audit registry (`25` objects), and E4 ID minters (`art_*`, `loop_*`, `turn_*`, `td_*`, `ho_*`, `ws_*`).

## Scope / non-goals

- **Included:**
  - `src/core/lib/living-artifacts.ts`: `classifyLivingArtifact(relPath, contract)` mapping both `gsd-core` runtime paths (`.planning/**`) and `breakdown-*` paths (`docs/ways-of-work/plan/**`) + root/nested `**/AGENTS.md` and `**/GLOSSARY.md`; `gradeDocFactVerdict(...)` (`GROUNDED | PARTIAL_DRIFT | CONTRADICTS_CODE`); extract `covered_digest`, `github_issue_num`, and `classification_tag` facets.
  - `src/core/lib/ecosystem-audit.ts`: declared `25`-object `EQL-1..5` schema registry (`control-plane.sqlite` 24 objects + `vectors.sqlite` `memory_chunk`) and staged audit evaluator (`E4.2` / `E4.3` / `E4.4`).
  - `src/core/lib/{scrubber,types}.ts` + `src/core/index.ts`: add new E4 ID minter exemptions in `scrubber.ts` and browser-safe exports.
- **Excluded (non-goals):** SQLite DDL or disk scanning (`E42-02`, `E42-03`).

## Blocked by

- `E41-04`

## Owner / write set

- **Owner role:** `executor`
- **Write lease:** `src/core/{index.ts,lib/{living-artifacts,ecosystem-audit,scrubber,types}.ts}`, `test/core.test.ts`

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/core.test.ts && bun run lint:boundaries && bun run typecheck`
- **Failing direction (RED):** Fails if `.audit/foo.md`, `.planning/archive/bar.md`, or `notes/scratch.md` returns non-null from `classifyLivingArtifact`, if nested `src/daemon/AGENTS.md` or `docs/ways-of-work/plan/e1/epic.md` fails classification, or if `src/core/index.ts` imports `node:*`/`bun:*`.
- [ ] `REQ-E4-05`: `classifyLivingArtifact` admits all 9 families (`docs/ways-of-work/plan/**`, `.planning/**`, nested `**/AGENTS.md`/`**/GLOSSARY.md`) and returns `null` (`NOISE`) on `.audit/`, archives, scratch notes, and `session-*.{md,json}`.
- [ ] `REQ-E4-05`: `ecosystem-audit.ts` encodes the complete `25`-object `EQL-1..5` registry and staged check rules.
- [ ] Verification: `bun test test/core.test.ts && bun run lint:boundaries && bun run typecheck` exits `0`.

## Runtime / UAT

- **Real journey:** Eliminates E3's `1,555` `.audit/` noise files from polluting active artifact tables (`S11`).
- **Gate status:** `todo`.
