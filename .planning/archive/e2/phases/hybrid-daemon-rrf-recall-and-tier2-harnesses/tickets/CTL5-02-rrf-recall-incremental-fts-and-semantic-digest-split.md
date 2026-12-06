---
kind: ticket
id: CTL5-02
uri: hm://coding-projects/hivemind-substrate/tickets/CTL5-02
phase: hybrid-daemon-rrf-recall-and-tier2-harnesses
title: "Split semantic-digest.ts (< 600 LOC), incremental FTS5, 3-way RRF recall (< 25 ms) & hard-capped resolve"
status: engineering_verified
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [VS-5]
requirements: [REQ-CTL-04, REQ-CTL-10]
spec_requirements: [REQ-CTL-04, REQ-CTL-10]
adr_anchors: [ADR-004, ADR-006]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: [CTL5-01]
write_lease: [src/viewports/digest-incremental.ts, src/viewports/rrf-recall.ts, src/viewports/semantic-digest.ts, src/viewports/index.ts, src/opencode/tool-router.ts, test/semantic-digest.test.ts, test/rrf-recall.test.ts, test/boundaries.test.ts]
file_surface: [src/viewports/digest-incremental.ts, src/viewports/rrf-recall.ts, src/viewports/semantic-digest.ts, src/viewports/index.ts, src/opencode/tool-router.ts, test/semantic-digest.test.ts, test/rrf-recall.test.ts, test/boundaries.test.ts]
code_anchors: [src/viewports/digest-incremental.ts, src/viewports/rrf-recall.ts]
test_anchors: [test/semantic-digest.test.ts, test/rrf-recall.test.ts]
proves: "bun test test/semantic-digest.test.ts test/rrf-recall.test.ts test/boundaries.test.ts && bun run typecheck"
validation_grep: "CTL5-02|rrf|response_blob|child|degradedCapabilities|maxTokens @ test/rrf-recall.test.ts test/semantic-digest.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW.md]
tdd: true
github_issue: null
---

# CTL5-02: Split semantic-digest.ts (< 600 LOC), incremental FTS5, 3-way RRF recall (< 25 ms) & hard-capped resolve

## Requirements / user outcome

- **Requirements:** `REQ-CTL-04`, `REQ-CTL-10` · **Slices:** `VS-5` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-004`, `ADR-006`
- **Outcome:** Decompose the final monolith src/viewports/semantic-digest.ts (1,861 LOC) into < 600 LOC digest-incremental.ts and rrf-recall.ts (retiring full DELETE FTS rebuilds and the 2 hardcoded bug-string regexes), index delegation_turn.response_blob + trajectory_item.summary + L1-L3 entities incrementally without duplicating OpenCode SessionSearchIndex, deliver 3-way RRF (k = 60, < 25 ms p95) substrate.recall with zero child->root collapse and clean 2-way (FTS5 + Graph) offline degradation, and verify 2-call recall + hard-capped resolve (WF-SUB-10 invariants).

## Scope / non-goals

- **Included:** `src/viewports/digest-incremental.ts`, `src/viewports/rrf-recall.ts`, `src/viewports/semantic-digest.ts`, `src/viewports/index.ts`, `src/opencode/tool-router.ts`, `test/semantic-digest.test.ts`, `test/rrf-recall.test.ts`, `test/boundaries.test.ts`
- **Excluded (non-goals):**
  - External cloud embedding API calls (100% local-first).
  - Duplicating OpenCode native SessionSearchIndex generic prose search.

## Blocked by

- `CTL5-01`

## Owner / write set

- **Owner role:** `executor` (`tdd` red -> green -> refactor)
- **Write lease:** `src/viewports/digest-incremental.ts`, `src/viewports/rrf-recall.ts`, `src/viewports/semantic-digest.ts`, `src/viewports/index.ts`, `src/opencode/tool-router.ts`, `test/semantic-digest.test.ts`, `test/rrf-recall.test.ts`, `test/boundaries.test.ts`
- **Shared-write serialization:** Removes the final monolith (semantic-digest.ts) from test/boundaries.test.ts allowlist — achieving 0 files >= 1,000 LOC across all of src/!

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/semantic-digest.test.ts test/rrf-recall.test.ts test/boundaries.test.ts && bun run typecheck`
- **Failing direction (RED):** Fails if any FTS update executes full DELETE rebuilds, if hardcoded bug-string decision regexes remain, if a query matching only delegation_turn.response_blob misses in 1 recall call, if a child-targeted recall collapses to root, if offline mode throws instead of returning 2-way RRF + degradedCapabilities, if p95 exceeds 25 ms, or if any src/ file remains >= 1,000 LOC.
- [x] REQ-CTL-10: src/viewports/digest-incremental.ts updates FTS5 incrementally per session/doc (zero DELETE rebuilds, zero hardcoded bug-string regexes), indexing delegation_turn.response_blob, trajectory_item.summary, L1 code_symbol, L2 governance_doc, and L3 kb_error_pattern.
- [x] REQ-CTL-10: src/viewports/rrf-recall.ts fuses FTS5 BM25 + dense cosine + 1-2 hop graph/recency via RRF (k = 60) in < 25 ms p95, addresses child sessions directly (zero root collapse), degrades cleanly to 2-way (FTS5 + Graph) offline, and pairs with hard-capped substrate.resolve (<= maxTokens).
- [x] REQ-CTL-04: src/viewports/semantic-digest.ts (1,861 LOC) is replaced by < 600 LOC modules and test/boundaries.test.ts asserts 0 active files >= 1,000 LOC with an empty monolith allowlist.
- [x] Verification: bun test test/semantic-digest.test.ts test/rrf-recall.test.ts test/boundaries.test.ts && bun run typecheck pass with 0 errors.

## Runtime / UAT

- **Real journey:** Agent locates a buried delegate report body or prior error-repair pattern in <= 2 bounded calls (substrate.recall + substrate.resolve) in < 25 ms p95, online or offline.
- **Gate status:** `ENGINEERING_VERIFIED` (`1f9f01f`, `UAT_PENDING` in `../UAT.md`).
