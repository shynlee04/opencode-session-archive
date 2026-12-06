---
kind: ticket
id: CTL0-01
uri: hm://coding-projects/hivemind-substrate/tickets/CTL0-01
phase: core-stabilization-and-steward-coexistence
title: "Live Gate: OpenCode v2.4.4 instructions.entry, Steward co-load, OpenTUI 0.9.12 KeymapLayer & boundary gate"
status: engineering_verified
type: gate
owner: executor
spec_anchor: .planning/SPEC.md
slices: [VS-1]
requirements: [REQ-CTL-02, REQ-CTL-04]
spec_requirements: [REQ-CTL-02, REQ-CTL-04]
adr_anchors: [ADR-004, ADR-006]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: []
write_lease: [test/boundaries.test.ts, test/live-gate-e20.test.ts]
file_surface: [test/boundaries.test.ts, test/live-gate-e20.test.ts]
code_anchors: [src/plugin.ts, tui.tsx, package.json]
test_anchors: [test/boundaries.test.ts, test/live-gate-e20.test.ts]
proves: "bun test test/boundaries.test.ts test/live-gate-e20.test.ts && bun run typecheck"
validation_grep: "CTL0-01|NATIVE_CONSUMED_KEY|instructions.entry|KeymapLayer|boundaries @ test/boundaries.test.ts test/live-gate-e20.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW.md]
tdd: true
github_issue: null
---

# CTL0-01: Live Gate: OpenCode v2.4.4 instructions.entry, Steward co-load, OpenTUI 0.9.12 KeymapLayer & boundary gate

## Requirements / user outcome

- **Requirements:** `REQ-CTL-02`, `REQ-CTL-04` · **Slices:** `VS-1` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-004`, `ADR-006`
- **Outcome:** Prove the unproven Wave 2 E2.0 live host seams before downstream implementation: real @opencode/plugin@2.4.4 async ctx.session.instructions.entry.put({ sessionID, key, value }) on transitions, co-load compatibility with ../hivemind-steward-oc-devin-dev (NATIVE_CONSUMED_KEY intact, 0 mutations to foreign native providers), @opentui/solid@0.9.12 KeymapLayer focus scoping with nativeSceneVerify: true and await screen.dispose(), plus automated structural boundary/LOC enforcement in test/boundaries.test.ts.

## Scope / non-goals

- **Included:** `test/boundaries.test.ts`, `test/live-gate-e20.test.ts`
- **Excluded (non-goals):**
  - Splitting the 9 monolith files (executed in CTL0-02..CTL0-06, CTL2-02, CTL3-01, CTL5-02; test/boundaries.test.ts tracks the explicit remaining allowlist that shrinks to 0).
  - Mutating ../hivemind-steward-oc-devin-dev or ~/.local/share/opencode/opencode.db.

## Blocked by

- none (frontier root)

## Owner / write set

- **Owner role:** `executor` (`tdd` red -> green -> refactor)
- **Write lease:** `test/boundaries.test.ts`, `test/live-gate-e20.test.ts`
- **Shared-write serialization:** Frontier root; creates new test/boundaries.test.ts and test/live-gate-e20.test.ts with zero write conflict.

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/boundaries.test.ts test/live-gate-e20.test.ts && bun run typecheck`
- **Failing direction (RED):** test/boundaries.test.ts fails if any src/tui/** file imports bun:sqlite or src/plugin.ts, if src/plugin.ts introduces a non-type @opencode/* import, or if an unallowed file reaches >= 1,000 LOC; test/live-gate-e20.test.ts fails if instructions.entry.put is called synchronously inside context, if Steward NATIVE_CONSUMED_KEY hash mutates, or if KeymapLayer leaks keys outside focused scope under nativeSceneVerify.
- [ ] REQ-CTL-04: test/boundaries.test.ts enforces zero bun:sqlite/src/honeycomb/src/archive imports in src/tui/**, type-only @opencode/* imports in src/plugin.ts, read-only query isolation, and the < 1,000 LOC hard ceiling (with an explicit burn-down allowlist for the 9 legacy monoliths).
- [ ] REQ-CTL-02: test/live-gate-e20.test.ts verifies real @opencode/plugin@2.4.4 async instructions.entry.put({ sessionID, key, value }) on prompt/idle transitions, Steward provider exclusion (devin-native, antigravity-native, devin, antigravity) with intact NATIVE_CONSUMED_KEY, and compaction yield when event.result !== undefined.
- [ ] REQ-CTL-02 / REQ-CTL-04: @opentui/solid@0.9.12 KeymapLayer focus predicate test compiles and renders cleanly under default nativeSceneVerify: true with await screen.dispose() teardown.
- [ ] Verification: bun test test/boundaries.test.ts test/live-gate-e20.test.ts && bun run typecheck pass with 0 errors.

## Runtime / UAT

- **Real journey:** Live OpenCode v2.4.4 plugin load alongside hivemind-steward-oc-devin-dev confirms zero hook collisions and passing OpenTUI 0.9.12 frame verification before CTL0-02..06 refactor production modules.
- **Gate status:** `ENGINEERING_VERIFIED` (`UAT_PENDING`; see `../UAT.md`).
