---
kind: ticket
id: CTL2-02
uri: hm://coding-projects/hivemind-substrate/tickets/CTL2-02
phase: cross-harness-handoff-and-acp-registry
title: "Split continuity.ts (< 600 LOC), read-only compaction packet & one-keystroke cross-harness HandoffPacket"
status: engineering_verified
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [VS-2]
requirements: [REQ-CTL-04, REQ-CTL-07]
spec_requirements: [REQ-CTL-04, REQ-CTL-07]
adr_anchors: [ADR-004, ADR-005]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: [CTL1-02, CTL2-01]
write_lease: [src/viewports/compaction-packet.ts, src/viewports/continuity-queries.ts, src/viewports/provenance-view.ts, src/viewports/continuity.ts, src/viewports/index.ts, src/control/handoff.ts, src/tui/harnesses-tab.tsx, test/continuity.test.ts, test/handoff.test.ts, test/boundaries.test.ts]
file_surface: [src/viewports/compaction-packet.ts, src/viewports/continuity-queries.ts, src/viewports/provenance-view.ts, src/viewports/continuity.ts, src/viewports/index.ts, src/control/handoff.ts, src/tui/harnesses-tab.tsx, test/continuity.test.ts, test/handoff.test.ts, test/boundaries.test.ts]
code_anchors: [src/viewports/compaction-packet.ts, src/viewports/continuity-queries.ts, src/viewports/provenance-view.ts, src/control/handoff.ts]
test_anchors: [test/continuity.test.ts, test/handoff.test.ts]
proves: "bun test test/continuity.test.ts test/handoff.test.ts test/boundaries.test.ts && bun run typecheck"
validation_grep: "CTL2-02|transplantedForeignSessionId|freshNativeTrajectory|HandoffPacket|CompactionContinuationPacket @ test/continuity.test.ts test/handoff.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW.md]
tdd: true
github_issue: null
---

# CTL2-02: Split continuity.ts (< 600 LOC), read-only compaction packet & one-keystroke cross-harness HandoffPacket

## Requirements / user outcome

- **Requirements:** `REQ-CTL-04`, `REQ-CTL-07` · **Slices:** `VS-2` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-004`, `ADR-005`
- **Outcome:** Decompose src/viewports/continuity.ts (2,267 LOC) into < 600 LOC deep modules (deleting the dead LIKE branch at :2100-2117), deliver read-only < 1,200-tok CompactionContinuationPacket (yielding on event.result, zero ensureSyncedDb), wire live ACP Registry catalog into 4:Harnesses, and ship one-keystroke cross-harness HandoffPacket (< 1,200 tok, verifiedFiles/unverifiedFiles/blockers, transplantedForeignSessionId: false, live Tier-1 dispatch via ctx.client.session.create + prompt, copyable export for Tier-2 CLIs, and honest Cancel & reprompt fallback on ACP v1 mid-turn steer).

## Scope / non-goals

- **Included:** `src/viewports/compaction-packet.ts`, `src/viewports/continuity-queries.ts`, `src/viewports/provenance-view.ts`, `src/viewports/continuity.ts`, `src/viewports/index.ts`, `src/control/handoff.ts`, `src/tui/harnesses-tab.tsx`, `test/continuity.test.ts`, `test/handoff.test.ts`, `test/boundaries.test.ts`
- **Excluded (non-goals):**
  - Live Tier-2 daemon launch/injection (Codex thread/inject_items, Claude/Cursor hooks — owned by CTL5-03).

## Blocked by

- `CTL1-02`, `CTL2-01`

## Owner / write set

- **Owner role:** `executor` (`tdd` red -> green -> refactor)
- **Write lease:** `src/viewports/compaction-packet.ts`, `src/viewports/continuity-queries.ts`, `src/viewports/provenance-view.ts`, `src/viewports/continuity.ts`, `src/viewports/index.ts`, `src/control/handoff.ts`, `src/tui/harnesses-tab.tsx`, `test/continuity.test.ts`, `test/handoff.test.ts`, `test/boundaries.test.ts`
- **Shared-write serialization:** Removes continuity.ts from the monolith allowlist in test/boundaries.test.ts; bridges CTL1-02 and CTL2-01 into Phase E2.5.

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/continuity.test.ts test/handoff.test.ts test/boundaries.test.ts && bun run typecheck`
- **Failing direction (RED):** Fails if HandoffPacket or CompactionContinuationPacket exceeds 1,200 tokens, transplants any foreign session ID across harnesses, triggers ensureSyncedDb during compaction, accepts a Quarantined target harness, retains the dead LIKE query branch, or leaves continuity modules >= 600 LOC.
- [x] REQ-CTL-07: src/control/handoff.ts builds < 1,200-tok HandoffPacket separating verifiedFiles, unverifiedFiles, blockers, IntentPivot summary, and [path:L1-L2] spans with transplantedForeignSessionId === false and freshNativeTrajectory === true.
- [x] REQ-CTL-07: Live Tier-1 handoff executes via ctx.client.session.create + prompt, Tier-2 CLIs stage a copyable portable packet, Quarantined targets are refused, and ACP v1 mid-turn steer honestly offers 'Cancel & reprompt with carried context'.
- [x] REQ-CTL-07 / REQ-CTL-04: src/viewports/continuity.ts (2,267 LOC) is split into compaction-packet.ts, continuity-queries.ts, and provenance-view.ts (each < 600 LOC), deleting the dead LIKE branch and reading index.sqlite strictly { readonly: true }.
- [x] Verification: bun test test/continuity.test.ts test/handoff.test.ts test/boundaries.test.ts && bun run typecheck pass with 0 errors.

## Runtime / UAT

- **Real journey:** Operator presses h in the Cockpit, previews the bounded HandoffPacket, and hands off cleanly to a fresh Tier-1 trajectory (or copies a staged Tier-2 packet) while compaction stays seamless and read-only.
- **Gate status:** `ENGINEERING_VERIFIED` (`1603373`, `UAT_PENDING` in `../UAT.md`).
