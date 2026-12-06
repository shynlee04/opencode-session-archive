---
id: UAT-E2-4
kind: uat
uri: hm://coding-projects/hivemind-substrate/phases/living-governance-kb-and-action-automation/UAT
title: "Phase E2.4 UAT: Living Governance, L3 KB & Action Automation"
phase: living-governance-kb-and-action-automation
status: uat_pending
engineering_status: ENGINEERING_VERIFIED
updated: 2026-12-04
commit: c8d5fa5
snapshot: .local-builds/1327b6a2aa839b325f8ae1316819bdfcdb8a964dd6683e50ae441ba56172610a
---

# Phase E2.4 UAT — `living-governance-kb-and-action-automation`

- **Status:** `ENGINEERING_VERIFIED` · `UAT_PENDING` (only human acceptance marks `DONE`)
- **Commits Verified:** `a8ec9e9` (`CTL4-01`), `23f32d1` (`CTL4-02`), `c8d5fa5` (sibling Steward optional `historicalProviders?` live-gate alignment)
- **Build Snapshot:** `.local-builds/1327b6a2aa839b325f8ae1316819bdfcdb8a964dd6683e50ae441ba56172610a`
- **Spec Coverage:** `REQ-CTL-09`, `REQ-CTL-02`, `REQ-CTL-05`, `REQ-CTL-04` (`VS-4`)

## Automated Verification Evidence (Measured)

| Gate | Command | Result |
|---|---|---|
| Full test suite | `bun test` | `322 pass, 1 skip, 0 fail` (`5,966` expects across `28` files) |
| Typecheck | `bun run typecheck` | Exit `0` (`0` errors) |
| Server plugin bundle | `bun run build` | Exit `0` (`dist/session-archive.ts`, `795,447` bytes, `0` non-builtin runtime imports) |
| Snapshot build | `node scripts/local-build.mjs build` | Exit `0` (`1327b6a2aa83...`) |
| Governance & KB suites | `bun test test/governance-l2.test.ts test/governance-closeout-kb.test.ts` | `25 pass, 0 fail` (`13` L2 + `12` L3/closeout) |

## Ticket Receipts

- **`CTL4-01` (`a8ec9e9`):** Non-destructive `src/governance/readiness.ts` (`390` LOC), YAML + `hm://` `src/governance/frontmatter-graph.ts` (`586` LOC) with `BEGIN IMMEDIATE`, pre-upsert URI-reassignment cleanup, root-contained anchors, protected `.planning/notes-for-human-used-only/**` exclusion, and ordered per-anchor `l2.drift_audit` verification, plus `<= 600`-tok `src/governance/onboarding.ts` (`299` LOC) wired via a shared per-`Plugin.Context` `WeakMap` publisher in `src/opencode/lifecycle-hooks.ts` (`517` LOC) keeping `event.system[0]` byte-identical (`test/governance-l2.test.ts`).
- **`CTL4-02` (`23f32d1`):** Tamper-evident `src/governance/closeout-gate.ts` (`559` LOC) hashing tracked + untracked code/test/config excluding top-level `.planning/**` & `.session-archive/**` (git + non-git fallback), validating `test_files_sha256` with containment/symlink/duplicate-key rejection and strict same-worktree receipt isolation while leaving WIP turns unblocked; idempotent paired `(failing receipt -> repairing diff -> passing receipt)` `src/kb/error-patterns.ts` (`421` LOC); `opencode.json(c)` + stack-skill `src/kb/reference-pins.ts` (`452` LOC, `0` false positives across `16` live pins); read-only `substrate.gov` routing in `src/opencode/tool-router.ts` (`541` LOC), `l2.drift_audit` + `l3.ref_check` outbox wiring in `src/opencode/background-worker.ts` (`415` LOC), and plain-English `[y]`-actionable nudges in `src/tui/actions-tab.tsx` (`164` LOC) (`test/governance-closeout-kb.test.ts`).

## Owner UAT Checklist (Human Acceptance Pending)

1. **Non-Destructive Governance Readiness & `hm://` Graph (`REQ-CTL-09`):**
   - Run `bun run substrate gov audit --json` on the repository and verify `complete` readiness, `0` tilde path violations, `0` false-positive reference pin alerts, and `0` file mutations.
2. **Async Cache-Safe Onboarding (`REQ-CTL-02`, `US-4.2`):**
   - Switch active ticket/slice in a live session and verify `substrate.onboarding` updates asynchronously (`<= 600` tokens) without mutating `event.system[0]` or being clobbered on `session.idle`.
3. **Tamper-Evident Closeout Gate & Plain-English `3:Actions` Nudges (`REQ-CTL-09`, `US-4.3`):**
   - Edit `.planning/STATE.md` after a passing test receipt and verify `substrate.gov verify` still returns `PASS`.
   - Edit a source or test file after a passing receipt and verify `substrate.gov verify` fails (`stale_worktree_tree_sha` / `tampered_test_files`), WIP turns stay unblocked, and `3:Actions` displays a plain-English `[TESTS]` nudge actionable via `[y]` without raw compiler dumps.

## Owner Verdict

- [ ] **PASS** — Mark Phase `E2.4` `done`
- [ ] **GAPS FOUND** — Record gap items into a phase `PLAN.md`
