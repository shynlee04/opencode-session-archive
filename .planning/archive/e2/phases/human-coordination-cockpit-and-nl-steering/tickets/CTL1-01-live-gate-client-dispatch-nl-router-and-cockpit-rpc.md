---
kind: ticket
id: CTL1-01
uri: hm://coding-projects/hivemind-substrate/tickets/CTL1-01
phase: human-coordination-cockpit-and-nl-steering
title: "Live Gate: @opencode/client@2.4.4 dispatch, dynamic NL intent router, async [y] runner & Cockpit RPC"
status: engineering_verified
type: gate
owner: executor
spec_anchor: .planning/SPEC.md
slices: [VS-1]
requirements: [REQ-CTL-05, REQ-CTL-06]
spec_requirements: [REQ-CTL-05, REQ-CTL-06]
adr_anchors: [ADR-006]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: [CTL0-06]
write_lease: [src/rpc.ts, src/control/cockpit-state.ts, src/control/intent-router.ts, src/control/action-dispatch.ts, test/cockpit-control.test.ts, test/boundaries.test.ts]
file_surface: [src/rpc.ts, src/control/cockpit-state.ts, src/control/intent-router.ts, src/control/action-dispatch.ts, test/cockpit-control.test.ts, test/boundaries.test.ts]
code_anchors: [src/rpc.ts, src/control/cockpit-state.ts, src/control/intent-router.ts, src/control/action-dispatch.ts]
test_anchors: [test/cockpit-control.test.ts]
proves: "bun test test/cockpit-control.test.ts test/boundaries.test.ts && bun run typecheck"
validation_grep: "CTL1-01|permission\.reply|session\.prompt|session\.interrupt|routeNaturalLanguageIntent|AbortSignal @ test/cockpit-control.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW.md]
tdd: true
github_issue: null
---

# CTL1-01: Live Gate: @opencode/client@2.4.4 dispatch, dynamic NL intent router, async [y] runner & Cockpit RPC

## Requirements / user outcome

- **Requirements:** `REQ-CTL-05`, `REQ-CTL-06` · **Slices:** `VS-1` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-006`
- **Outcome:** Prove the E2.1 Live Gate and build the pure src/control/ state machine + evolved src/rpc.ts (CockpitSnapshot / CockpitAction, excluding mechanical PageRank/mudball/FRESH-SLICE-STALE fields): live @opencode/client@2.4.4 dispatch for permission.reply({ sessionID, requestID, decision }), session.prompt, and session.interrupt; dynamic NL target resolution against live AgentRunSummary[] + RegistryHarnessEntry[] (zero static regex lists); honest Verified pass vs Claimed done — check failed separation; and bounded async Bun.spawn [y] runner (cwd: worktree_root, 120 s AbortSignal timeout & cancellation).

## Scope / non-goals

- **Included:** `src/rpc.ts`, `src/control/cockpit-state.ts`, `src/control/intent-router.ts`, `src/control/action-dispatch.ts`, `test/cockpit-control.test.ts`, `test/boundaries.test.ts`
- **Excluded (non-goals):**
  - OpenTUI JSX tab rendering (owned by CTL1-02).
  - Live ACP Registry file/HTTP loader (owned by CTL2-01; accepts injected RegistryHarnessEntry[] seam).

## Blocked by

- `CTL0-06`

## Owner / write set

- **Owner role:** `executor` (`tdd` red -> green -> refactor)
- **Write lease:** `src/rpc.ts`, `src/control/cockpit-state.ts`, `src/control/intent-router.ts`, `src/control/action-dispatch.ts`, `test/cockpit-control.test.ts`, `test/boundaries.test.ts`
- **Shared-write serialization:** Evolves src/rpc.ts contract before CTL1-02 replaces src/tui/*.tsx.

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/cockpit-control.test.ts test/boundaries.test.ts && bun run typecheck`
- **Failing direction (RED):** Fails if CockpitSnapshot still projects PageRank/mudballHotspots/tokenEconomics/FRESH-SLICE-STALE fields, if NL routing uses static hardcoded harness regexes or silently guesses on ambiguous input ('do the thing'), if permission.reply uses wrong argument shape, or if [y] test execution blocks the event loop or ignores AbortSignal cancellation/timeout.
- [ ] REQ-CTL-05: src/rpc.ts defines CockpitSnapshot and CockpitAction RPC contracts excluding all mechanical telemetry and separating Verified pass (fresh exit_code=0 receipt) from Claimed done — check failed / Blocked.
- [ ] REQ-CTL-06: src/control/intent-router.ts resolves targets dynamically against live AgentRunSummary[] and RegistryHarnessEntry[] into { steer | handoff | cancel_and_summarize | clarify }, surfacing Not installed / Auth required / Quarantined guidance and never silently guessing on ambiguous input.
- [ ] REQ-CTL-06: src/control/action-dispatch.ts wires @opencode/client@2.4.4 permission.reply({ sessionID, requestID, decision }), session.prompt, session.interrupt, and non-blocking async Bun.spawn [y] runner (cwd: worktree_root, 120 s AbortSignal timeout, cancellable via x) recording verification_receipt.
- [ ] REQ-CTL-04: src/control/** imports zero @opencode/plugin runtime code and zero bun:sqlite; all modules stay < 600 LOC.
- [ ] Verification: bun test test/cockpit-control.test.ts test/boundaries.test.ts && bun run typecheck pass with 0 errors.

## Runtime / UAT

- **Real journey:** Operator directives and approval/test actions dispatch cleanly through typed Cockpit RPC without blocking the UI or fabricating outcomes.
- **Gate status:** `ENGINEERING_VERIFIED` (`UAT_PENDING`; see `../UAT.md`).
