---
kind: ticket
id: CTL4-02
uri: hm://coding-projects/hivemind-substrate/tickets/CTL4-02
phase: living-governance-kb-and-action-automation
title: "L3 kb_error_pattern, reference pin-drift, 3:Actions nudges & tamper-evident substrate.gov verify gate"
status: engineering_verified
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [VS-4]
requirements: [REQ-CTL-09]
spec_requirements: [REQ-CTL-09]
adr_anchors: [ADR-006]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: [CTL4-01]
write_lease: [src/governance/closeout-gate.ts, src/governance/index.ts, src/kb/error-patterns.ts, src/kb/reference-pins.ts, src/kb/index.ts, src/opencode/tool-router.ts, src/tui/actions-tab.tsx, test/governance-closeout-kb.test.ts]
file_surface: [src/governance/closeout-gate.ts, src/governance/index.ts, src/kb/error-patterns.ts, src/kb/reference-pins.ts, src/kb/index.ts, src/opencode/tool-router.ts, src/tui/actions-tab.tsx, test/governance-closeout-kb.test.ts]
code_anchors: [src/governance/closeout-gate.ts, src/kb/error-patterns.ts, src/kb/reference-pins.ts]
test_anchors: [test/governance-closeout-kb.test.ts]
proves: "bun test test/governance-closeout-kb.test.ts && bun run typecheck"
validation_grep: "CTL4-02|verifyCloseoutReceipt|worktree_tree_sha|test_files_sha256|kb_error_pattern|pin-drift @ test/governance-closeout-kb.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW.md]
tdd: true
github_issue: null
---

# CTL4-02: L3 kb_error_pattern, reference pin-drift, 3:Actions nudges & tamper-evident substrate.gov verify gate

## Requirements / user outcome

- **Requirements:** `REQ-CTL-09` · **Slices:** `VS-4` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-006`
- **Outcome:** Synthesize grounded kb_error_pattern strictly from paired (failing receipt -> repairing diff -> passing receipt) chains, detect opencode.json reference pin drift against installed node_modules, surface plain-English stale-test/drift/error nudges in 3:Actions, and enforce tamper-evident substrate.gov verify (verifyCloseoutReceipt) scoping worktree_tree_sha strictly over code/test/config excluding .planning/** & .session-archive/** (with non-git sorted manifest fallback), hashing executed tracked+untracked test files, and refusing stale or tampered closeouts while leaving WIP coding unblocked.

## Scope / non-goals

- **Included:** `src/governance/closeout-gate.ts`, `src/governance/index.ts`, `src/kb/error-patterns.ts`, `src/kb/reference-pins.ts`, `src/kb/index.ts`, `src/opencode/tool-router.ts`, `src/tui/actions-tab.tsx`, `test/governance-closeout-kb.test.ts`
- **Excluded (non-goals):**
  - Blocking WIP/red-TDD coding turns (DEC-05 Option C gates closeout only).
  - Hardcoded regex decision extractors (permanently retired).

## Blocked by

- `CTL4-01`

## Owner / write set

- **Owner role:** `executor` (`tdd` red -> green -> refactor)
- **Write lease:** `src/governance/closeout-gate.ts`, `src/governance/index.ts`, `src/kb/error-patterns.ts`, `src/kb/reference-pins.ts`, `src/kb/index.ts`, `src/opencode/tool-router.ts`, `src/tui/actions-tab.tsx`, `test/governance-closeout-kb.test.ts`
- **Shared-write serialization:** Completes Phase E2.4 and unblocks CTL5-01.

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/governance-closeout-kb.test.ts && bun run typecheck`
- **Failing direction (RED):** Fails if editing .planning/STATE.md or tickets/*.md self-invalidates worktree_tree_sha, if editing code or test files after receipt does NOT fail closeout verification, if exit_code != 0 or empty req_anchors passes, or if kb_error_pattern fabricates records without a paired fail->repair->pass chain.
- [x] REQ-CTL-09: src/governance/closeout-gate.ts (substrate.gov verify) hashes code/test/config excluding .planning/** & .session-archive/** (plus non-git deterministic fallback), verifies worktree_tree_sha, test_files_sha256 (tracked + untracked), exit_code === 0, and non-empty req_anchors, refusing stale/tampered closeouts while never blocking WIP turns.
- [x] REQ-CTL-09: src/kb/error-patterns.ts records kb_error_pattern strictly from paired (failing receipt -> repair diff -> passing receipt) chains; src/kb/reference-pins.ts surfaces opencode.json pin-drift alerts.
- [x] REQ-CTL-09: 3:Actions renders plain-English stale-test, drift, and recurring-error workflow nudges actionable via [y] without raw compiler dumps.
- [x] Verification: bun test test/governance-closeout-kb.test.ts && bun run typecheck pass with 0 errors.

## Runtime / UAT

- **Real journey:** Editing code invalidates prior test receipts and triggers a plain-English nudge in 3:Actions; pressing [y] records a fresh receipt so substrate.gov verify passes even after STATE.md updates.
- **Gate status:** `ENGINEERING_VERIFIED` (`23f32d1`, `UAT_PENDING` in `../UAT.md`).
