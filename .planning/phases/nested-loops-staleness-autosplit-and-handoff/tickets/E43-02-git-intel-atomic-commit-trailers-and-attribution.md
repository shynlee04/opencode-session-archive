---
kind: ticket
id: E43-02
uri: hm://coding-projects/hivemind-substrate/tickets/E43-02
phase: nested-loops-staleness-autosplit-and-handoff
title: "src/git-intel/ /atomic-git-commit Forensic Trailer Attribution (commit-trailers.ts), patch-id & Delta Attribution"
status: todo
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [E4.3]
requirements: [REQ-E4-07, REQ-E4-12]
spec_requirements: [REQ-E4-07, REQ-E4-12]
adr_anchors: [ADR-010, ADR-012]
domain_context_anchors: [GLOSSARY.md, .planning/architecture/DOMAIN-MODEL-E4.md]
dependencies: [E43-01]
write_lease: [src/git-intel/lib/commit-batch.ts, src/git-intel/lib/commit-trailers.ts, src/git-intel/lib/commit-rewrites.ts, src/git-intel/lib/delta-attr.ts, test/git-intel.test.ts]
file_surface: [src/git-intel/lib/commit-batch.ts, src/git-intel/lib/commit-trailers.ts, src/git-intel/lib/commit-rewrites.ts, src/git-intel/lib/delta-attr.ts, test/git-intel.test.ts]
code_anchors: [src/git-intel/lib/commit-batch.ts, src/git-intel/lib/commit-trailers.ts, src/git-intel/lib/commit-rewrites.ts, src/git-intel/lib/delta-attr.ts]
test_anchors: [test/git-intel.test.ts]
proves: "bun test test/git-intel.test.ts && bun run lint:boundaries && bun run typecheck"
validation_grep: "parseCommitTrailers|attributeCommitBatch|Verified-by|patch-id @ src/git-intel/ test/git-intel.test.ts"
probe_anchors: [.planning/research/RF-SUB-11-live-session-forensics-and-e3-premise-failure.md, .planning/reviews/SPEC-REVIEW-E4.md]
tdd: true
github_issue: null
---

# E43-02: `src/git-intel/` `/atomic-git-commit` Forensic Trailer Attribution (`commit-trailers.ts`), `patch-id` & Delta Attribution

## Requirements / user outcome

- **Requirements:** `REQ-E4-07`, `REQ-E4-12` · **Slice:** `E4.3` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-010`, `ADR-012`
- **Outcome:** Lift commit attribution from E3's `0 / 680` to `>= 90%` by extracting `/atomic-git-commit` conventional headers + forensic trailers (`Ticket:`, `Issue:`, `ADR:`, `Spec:`, `TDD:`, `Finding:`, `Verified-by:`) in a dedicated `< 400`-LOC `commit-trailers.ts` helper, attributing `CommitBatch`es across `Workstream`, `WorkflowLoop`, `ExecutionRun`, and `LivingArtifact` via deterministic priority, and preserving lineage across rebases/amends via `git patch-id --stable` (`S7`).

## Scope / non-goals

- **Included:**
  - `src/git-intel/lib/commit-trailers.ts` (`< 400` LOC): parse conventional `type(scope): outcome` headers and trailers (`Ticket:`, `Issue:`, `ADR:`, `Spec:`, `TDD:`, `Finding:`, `Verified-by:`, optional `--portable` `Work-Unit:`/`Harness:`), plus closure signal detection (`docs(state)`, `Verified-by:`, `UAT`, vs mid-burst `TDD: red`).
  - `src/git-intel/lib/{commit-batch,commit-rewrites,delta-attr}.ts`: deterministic 4-tier attribution (`trailer/hook 1.0 -> window [created_at - 5s, completed_at + 120s] + >= 50% path/SHA overlap 0.90 -> single active writer 0.75 -> external_git`), `authored_at`/`cycle_duration_ms`, and `patch-id` rewrite survival (`S7`).
- **Excluded (non-goals):** Observer extraction (`E43-03`) or store views (`E43-04`).

## Blocked by

- `E43-01`

## Owner / write set

- **Owner role:** `executor`
- **Write lease:** `src/git-intel/lib/{commit-batch,commit-trailers,commit-rewrites,delta-attr}.ts`, `test/git-intel.test.ts` *(disjoint from `E43-03`; every `src/git-intel/lib/*.ts` `< 400` LOC)*

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/git-intel.test.ts && bun run lint:boundaries && bun run typecheck`
- **Failing direction (RED):** Fails if `/atomic-git-commit` trailers are dropped, if `TDD: red` is misclassified as stage closure, if rebase breaks `patch-id` supersession (`S7`), or if any `src/git-intel/lib/*.ts` file hits `>= 400` LOC.
- [ ] `REQ-E4-07`: Parses all forensic trailers (`Ticket:`, `Issue:`, `ADR:`, `Spec:`, `TDD:`, `Finding:`, `Verified-by:`), attributes `>= 90%` of run-window/trailer commits, and preserves lineage across `git rebase` (`S7`).
- [ ] `REQ-E4-12`: Every `src/git-intel/lib/*.ts` file stays `< 400` LOC.
- [ ] Verification: `bun test test/git-intel.test.ts && bun run lint:boundaries && bun run typecheck` exits `0`.

## Runtime / UAT

- **Real journey:** Turns Git history into "Commits That Tell" linked to workstreams, loops, and artifacts (`J3`, `S6`, `S7`).
- **Gate status:** `todo`.
