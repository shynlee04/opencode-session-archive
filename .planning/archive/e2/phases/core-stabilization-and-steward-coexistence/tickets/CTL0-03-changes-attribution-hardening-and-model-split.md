---
kind: ticket
id: CTL0-03
uri: hm://coding-projects/hivemind-substrate/tickets/CTL0-03
phase: core-stabilization-and-steward-coexistence
title: "Fix all 5 verified src/changes/ attribution bugs, 3-sector materiality & split model.ts (< 600 LOC)"
status: engineering_verified
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [VS-1, VS-3]
requirements: [REQ-CTL-01, REQ-CTL-04, REQ-CTL-08]
spec_requirements: [REQ-CTL-01, REQ-CTL-04, REQ-CTL-08]
adr_anchors: [ADR-004, ADR-006]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: [CTL0-02]
write_lease: [src/changes/changes-types.ts, src/changes/hash-chain-solver.ts, src/changes/evidence-classifier.ts, src/changes/model.ts, src/changes/host-ledger.ts, src/changes/git.ts, src/changes/trace.ts, test/trace-action.test.ts, test/boundaries.test.ts]
file_surface: [src/changes/changes-types.ts, src/changes/hash-chain-solver.ts, src/changes/evidence-classifier.ts, src/changes/model.ts, src/changes/host-ledger.ts, src/changes/git.ts, src/changes/trace.ts, test/trace-action.test.ts, test/boundaries.test.ts]
code_anchors: [src/changes/changes-types.ts, src/changes/hash-chain-solver.ts, src/changes/evidence-classifier.ts, src/changes/host-ledger.ts, src/changes/git.ts]
test_anchors: [test/trace-action.test.ts, test/boundaries.test.ts]
proves: "bun test test/trace-action.test.ts test/boundaries.test.ts && bun run typecheck"
validation_grep: "CTL0-03|owner_or_external|credentials\.ts|@wtName|apply_patch|governance @ test/trace-action.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW.md]
tdd: true
github_issue: null
---

# CTL0-03: Fix all 5 verified src/changes/ attribution bugs, 3-sector materiality & split model.ts (< 600 LOC)

## Requirements / user outcome

- **Requirements:** `REQ-CTL-01`, `REQ-CTL-04`, `REQ-CTL-08` · **Slices:** `VS-1`, `VS-3` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-004`, `ADR-006`
- **Outcome:** Fix all 5 verified attribution/security/worktree defects in src/changes/ alongside session_part-aware host-ledger ingestion, elevate session-edited Layer-2 .planning/** governance docs from passive context to active governance/material signals, delete the duplicate estimateTokens helper, and split src/changes/model.ts (1,254 LOC) into < 600 LOC deep modules.

## Scope / non-goals

- **Included:** `src/changes/changes-types.ts`, `src/changes/hash-chain-solver.ts`, `src/changes/evidence-classifier.ts`, `src/changes/model.ts`, `src/changes/host-ledger.ts`, `src/changes/git.ts`, `src/changes/trace.ts`, `test/trace-action.test.ts`, `test/boundaries.test.ts`
- **Excluded (non-goals):**
  - SQLite outbox DDL changes (owned by CTL0-04).
  - src/honeycomb/ co-change & AST 3-sector defaults (owned by CTL3-01).

## Blocked by

- `CTL0-02`

## Owner / write set

- **Owner role:** `executor` (`tdd` red -> green -> refactor)
- **Write lease:** `src/changes/changes-types.ts`, `src/changes/hash-chain-solver.ts`, `src/changes/evidence-classifier.ts`, `src/changes/model.ts`, `src/changes/host-ledger.ts`, `src/changes/git.ts`, `src/changes/trace.ts`, `test/trace-action.test.ts`, `test/boundaries.test.ts`
- **Shared-write serialization:** Disjoint write set from CTL0-04 (can run in parallel with CTL0-04 after CTL0-02 except removing model.ts from test/boundaries.test.ts allowlist).

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/trace-action.test.ts test/boundaries.test.ts && bun run typecheck`
- **Failing direction (RED):** Fails if patch/apply_patch circularly hashes current disk bytes instead of applying hunks to prior/baseline content, if --commit without runLedger stamps agent_sealed instead of owner_or_external, if external baseline deletions classify as pre_existing+fresh instead of owner_or_external+stale, if src/auth/credentials.ts classifies as secret instead of source, if @wtName/... worktree paths fail diff/commit resolution, or if session-edited .planning/SPEC.md stays passive context.
- [ ] REQ-CTL-01: src/changes/host-ledger.ts joins session_part ordered by ordinal and computes expected patch/apply_patch after-hashes by applying hunks to baseline/prior content (or honest scope: 'fragment' when unapplicable), never circularly hashing disk bytes.
- [ ] REQ-CTL-01: --commit without runLedger/actor provenance classifies as owner_or_external (never agent_sealed); external baseline deletions (current === null && mtime === 0) classify as owner_or_external + stale.
- [ ] REQ-CTL-01: Secret globs classify credentials.{json,yml,yaml,toml,ini,env,txt}, .env*, *.{pem,key,p12} as secret while sparing real source files like src/auth/credentials.ts; src/changes/git.ts resolves @wtName/... linked-worktree paths in readFileDiffExcerpt and sealed-commit reconciliation.
- [ ] REQ-CTL-08 / REQ-CTL-04: Session-edited Layer-2 governance artifacts (.planning/** SPEC/ADR/GLOSSARY/tickets) elevate to active governance/material signals; duplicate estimateTokens is deleted in favor of src/archive/primitives.ts; src/changes/model.ts is split into changes-types.ts, hash-chain-solver.ts, and evidence-classifier.ts (each < 600 LOC).
- [ ] Verification: bun test test/trace-action.test.ts test/boundaries.test.ts && bun run typecheck pass with 0 errors.

## Runtime / UAT

- **Real journey:** Running trace against a repo with linked worktrees, patched edits, human commits, external deletions, src/auth/credentials.ts, and edited .planning/SPEC.md produces truthful attribution and <= 800-tok progressive disclosure.
- **Gate status:** `ENGINEERING_VERIFIED` (`UAT_PENDING`; see `../UAT.md`).
