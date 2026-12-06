---
kind: ticket
id: CTL3-01
uri: hm://coding-projects/hivemind-substrate/tickets/CTL3-01
phase: agent-code-and-test-intelligence
title: "CodeLanguageAnalyzer seam, ast-skeleton.ts split (< 600 LOC), 3-sector graph parity & outbox L1 indexing"
status: engineering_verified
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [VS-3]
requirements: [REQ-CTL-04, REQ-CTL-08]
spec_requirements: [REQ-CTL-04, REQ-CTL-08]
adr_anchors: [ADR-003, ADR-006]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: [CTL0-06]
write_lease: [src/honeycomb/analyzer-contract.ts, src/honeycomb/ts-bun-analyzer.ts, src/honeycomb/skeleton-renderer.ts, src/honeycomb/ast-skeleton.ts, src/honeycomb/cochange.ts, src/honeycomb/pagerank.ts, src/honeycomb/index.ts, test/ast-skeleton.test.ts, test/pagerank-cochange.test.ts, test/boundaries.test.ts]
file_surface: [src/honeycomb/analyzer-contract.ts, src/honeycomb/ts-bun-analyzer.ts, src/honeycomb/skeleton-renderer.ts, src/honeycomb/ast-skeleton.ts, src/honeycomb/cochange.ts, src/honeycomb/pagerank.ts, src/honeycomb/index.ts, test/ast-skeleton.test.ts, test/pagerank-cochange.test.ts, test/boundaries.test.ts]
code_anchors: [src/honeycomb/analyzer-contract.ts, src/honeycomb/ts-bun-analyzer.ts, src/honeycomb/skeleton-renderer.ts, src/honeycomb/cochange.ts, src/honeycomb/pagerank.ts]
test_anchors: [test/ast-skeleton.test.ts, test/pagerank-cochange.test.ts]
proves: "bun test test/ast-skeleton.test.ts test/pagerank-cochange.test.ts test/boundaries.test.ts && bun run typecheck"
validation_grep: "CTL3-01|CodeLanguageAnalyzer|test_impact_edge|code_fingerprint|3-sector|\.planning @ test/ast-skeleton.test.ts test/pagerank-cochange.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW.md]
tdd: true
github_issue: null
---

# CTL3-01: CodeLanguageAnalyzer seam, ast-skeleton.ts split (< 600 LOC), 3-sector graph parity & outbox L1 indexing

## Requirements / user outcome

- **Requirements:** `REQ-CTL-04`, `REQ-CTL-08` · **Slices:** `VS-3` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-003`, `ADR-006`
- **Outcome:** Introduce the Tier-0 -> Tier-1/2 CodeLanguageAnalyzer seam (DEC-04 Option C), split src/honeycomb/ast-skeleton.ts (1,915 LOC) into < 600 LOC deep modules, remove the hardcoded src/-only defaults in cochange.ts:426 and ast-skeleton.ts:1275 so root entrypoints (index.ts, tui.tsx), test/**, and .planning/** participate as first-class 3-sector graph nodes, and wire incremental (path, sha256(bytes))-gated outbox indexing into code_call_edge, test_impact_edge, and code_fingerprint.

## Scope / non-goals

- **Included:** `src/honeycomb/analyzer-contract.ts`, `src/honeycomb/ts-bun-analyzer.ts`, `src/honeycomb/skeleton-renderer.ts`, `src/honeycomb/ast-skeleton.ts`, `src/honeycomb/cochange.ts`, `src/honeycomb/pagerank.ts`, `src/honeycomb/index.ts`, `test/ast-skeleton.test.ts`, `test/pagerank-cochange.test.ts`, `test/boundaries.test.ts`
- **Excluded (non-goals):**
  - Tier-1/2 native daemon analyzers (web-tree-sitter, @ast-grep/napi, tsgo — owned by CTL5-01).
  - substrate.intel tool query formatting (owned by CTL3-02).

## Blocked by

- `CTL0-06`

## Owner / write set

- **Owner role:** `executor` (`tdd` red -> green -> refactor)
- **Write lease:** `src/honeycomb/analyzer-contract.ts`, `src/honeycomb/ts-bun-analyzer.ts`, `src/honeycomb/skeleton-renderer.ts`, `src/honeycomb/ast-skeleton.ts`, `src/honeycomb/cochange.ts`, `src/honeycomb/pagerank.ts`, `src/honeycomb/index.ts`, `test/ast-skeleton.test.ts`, `test/pagerank-cochange.test.ts`, `test/boundaries.test.ts`
- **Shared-write serialization:** Can run in parallel with CTL1-01 and CTL2-01 after CTL0-06; removes ast-skeleton.ts from test/boundaries.test.ts allowlist.

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/ast-skeleton.test.ts test/pagerank-cochange.test.ts test/boundaries.test.ts && bun run typecheck`
- **Failing direction (RED):** Fails if index.ts, tui.tsx, test/**, or .planning/** are omitted by default in cochange or structural indexing, if unchanged (path, sha256) files re-parse unnecessarily, if normalized symbol fingerprints/MinHash or test_impact_edge rows are missing, or if any honeycomb module exceeds 600 LOC (hard ceiling 1,000).
- [ ] REQ-CTL-08: Hardcoded pathPrefix ?? 'src/' in cochange.ts and subDir = 'src' in ast-skeleton.ts are removed; 3-sector Planning <-> Code <-> Test parity indexes root entrypoints, src/**, test/**, and .planning/**.
- [ ] REQ-CTL-08: CodeLanguageAnalyzer Tier-0 Bun.Transpiler + lexical extractor populates code_file, code_symbol, code_import_edge, code_call_edge, test_impact_edge, code_fingerprint (norm_cst_sha256 + MinHash), and git_cochange asynchronously via effect_outbox gated by (path, sha256(bytes)).
- [ ] REQ-CTL-04: src/honeycomb/ast-skeleton.ts (1,915 LOC) is decomposed into analyzer-contract.ts, ts-bun-analyzer.ts, and skeleton-renderer.ts (each < 600 LOC).
- [ ] Verification: bun test test/ast-skeleton.test.ts test/pagerank-cochange.test.ts test/boundaries.test.ts && bun run typecheck pass with 0 errors.

## Runtime / UAT

- **Real journey:** Editing any source, test, or planning doc updates the 3-sector structural graph and test-impact edges incrementally in the background without blocking reads.
- **Gate status:** `ENGINEERING_VERIFIED` (`UAT_PENDING`; see `../UAT.md`).
