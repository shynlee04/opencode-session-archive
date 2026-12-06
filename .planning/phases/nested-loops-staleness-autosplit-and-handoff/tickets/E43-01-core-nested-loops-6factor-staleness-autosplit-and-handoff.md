---
kind: ticket
id: E43-01
uri: hm://coding-projects/hivemind-substrate/tickets/E43-01
phase: nested-loops-staleness-autosplit-and-handoff
title: "src/core/ Nested WorkflowLoop, 6-Factor Staleness/Conflict, Ambiguity-Safe Namespace, 6-Signal AutoSplit & HandoffBundle"
status: todo
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [E4.3]
requirements: [REQ-E4-06, REQ-E4-07, REQ-E4-12]
spec_requirements: [REQ-E4-06, REQ-E4-07, REQ-E4-12]
adr_anchors: [ADR-010, ADR-011, ADR-012]
domain_context_anchors: [GLOSSARY.md, .planning/architecture/DOMAIN-MODEL-E4.md]
dependencies: [E42-04]
write_lease: [src/core/index.ts, src/core/lib/workflow-loop.ts, src/core/lib/staleness.ts, src/core/lib/autosplit.ts, src/core/lib/handoff.ts, src/core/lib/workstream-ns.ts, src/core/lib/types.ts, test/core.test.ts]
file_surface: [src/core/index.ts, src/core/lib/workflow-loop.ts, src/core/lib/staleness.ts, src/core/lib/autosplit.ts, src/core/lib/handoff.ts, src/core/lib/workstream-ns.ts, src/core/lib/types.ts, test/core.test.ts]
code_anchors: [src/core/index.ts, src/core/lib/workflow-loop.ts, src/core/lib/staleness.ts, src/core/lib/autosplit.ts, src/core/lib/handoff.ts, src/core/lib/workstream-ns.ts]
test_anchors: [test/core.test.ts]
proves: "bun test test/core.test.ts && bun run lint:boundaries && bun run typecheck"
validation_grep: "evaluateMultiFactorStaleness|evaluateStageBoundaryAutoSplit|buildEvidenceFirstHandoffManifest|assignWorkstreamNamespace @ src/core/ test/core.test.ts"
probe_anchors: [.planning/architecture/DOMAIN-MODEL-E4.md, .planning/architecture/CODEBASE-DESIGN-E4.md]
tdd: true
github_issue: null
---

# E43-01: `src/core/` Nested `WorkflowLoop`, 6-Factor Staleness/Conflict, Ambiguity-Safe Namespace, 6-Signal AutoSplit & `HandoffBundle`

## Requirements / user outcome

- **Requirements:** `REQ-E4-06`, `REQ-E4-07`, `REQ-E4-12` · **Slice:** `E4.3` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-010`, `ADR-011`, `ADR-012`
- **Outcome:** Implement all pure browser-safe Engine B reducers: orthogonal nested `WorkflowLoop` classifier (`WorkflowLoopKind` x `OrchestrationPattern` x `IntentClass` x `DevelopmentStage`), 6-factor `evaluateMultiFactorStaleness` + `ConflictVerdict` (with semantic-anchor hashing ignoring whitespace, precedent loop `PRECEDENT_INVALIDATED`, and active-only project rollup), ambiguity-safe `assignWorkstreamNamespace` (repo-stopword filter + `δ_margin` guard setting `assignment_state = 'ambiguous'`), 6-signal `evaluateStageBoundaryAutoSplit` (guarding `COMMIT_STAGE_CLOSED` against mid-burst `TDD: red` commits), and evidence-first raw-Markdown `buildEvidenceFirstHandoffManifest` (budgeting evidence before appending `draftText` once, zero `sanitizeHumanText()`, zero `transplantedForeignSessionId`).

## Scope / non-goals

- **Included:**
  - `src/core/lib/workflow-loop.ts`: orthogonal loop classifier + nesting helpers (`Macro` 0 -> `Meso` 1 -> `Micro` 2).
  - `src/core/lib/workstream-ns.ts`: `<project-slug>/<workstream-slug>/<stage>#<seq>` assignment + stopword-filtered margin guard (`S8`).
  - `src/core/lib/staleness.ts`: 6-factor `MultiFactorStalenessVerdict` (`VALID | BEHIND_CLEAN | PARTIAL_DRIFT | PRECEDENT_INVALIDATED | SUPERSEDED`) + `ConflictVerdict` (`NONE | CONCURRENT_WRITER_OVERLAP | ARTIFACT_CODE_CONTRADICTION | DECISION_CONTRADICTION | GATE_REGRESSION`) (`S12`).
  - `src/core/lib/autosplit.ts`: 6 signals (`COMMIT_STAGE_CLOSED`, `STAGE_TRANSITION`, `INTENT_PIVOT`, `STALE_RESUMPTION`, `WINDOW_FATIGUE`, `MULTI_SLICE_SPLIT`) with mid-burst `TDD: red` negative guard (`S6`).
  - `src/core/lib/handoff.ts`: `buildEvidenceFirstHandoffManifest` preserving raw Markdown newlines, IDs, `DeliverableCard`s, rejected claims, trailers, and attachment refs without duplicating `draftText` (`S3`).
- **Excluded (non-goals):** Git trailer parsing (`E43-02`), DB reads/writes (`E43-04`).

## Blocked by

- `E42-04`

## Owner / write set

- **Owner role:** `executor`
- **Write lease:** `src/core/{index.ts,lib/{workflow-loop,staleness,autosplit,handoff,workstream-ns,types}.ts}`, `test/core.test.ts`

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/core.test.ts && bun run lint:boundaries && bun run typecheck`
- **Failing direction (RED):** Fails if upstream `SPEC`/`ADR` semantic-anchor change misses `PARTIAL_DRIFT` (or whitespace change triggers false drift), if failed precedent loop misses `PRECEDENT_INVALIDATED`, if bare `"continue"` with 2 active workstreams mis-merges instead of returning `assignment_state = "ambiguous"`, if `TDD: red` mid-burst triggers `COMMIT_STAGE_CLOSED`, or if a 20 KB `draftText` pops evidence or runs `sanitizeHumanText()` on `MANIFEST.md`.
- [ ] `REQ-E4-06`: `assignWorkstreamNamespace` sets `assignment_state = "ambiguous"` on low-margin/bare `"continue"` ties and `workflow-loop.ts` keeps `OrchestrationPattern` strictly orthogonal to `WorkflowLoopKind`.
- [ ] `REQ-E4-07`: 6-factor staleness (`S12`), 6-signal AutoSplit with mid-burst guard (`S6`), and evidence-first raw-Markdown `HandoffBundle` (`S3`) pass all unit/negative-proof regressions.
- [ ] Verification: `bun test test/core.test.ts && bun run lint:boundaries && bun run typecheck` exits `0`.

## Runtime / UAT

- **Real journey:** Fixes the exact `quiet-engine -> cosmic-rocket` lobotomized handoff and silent workstream mis-merge bugs (`S3`, `S8`, `S12`).
- **Gate status:** `todo`.
