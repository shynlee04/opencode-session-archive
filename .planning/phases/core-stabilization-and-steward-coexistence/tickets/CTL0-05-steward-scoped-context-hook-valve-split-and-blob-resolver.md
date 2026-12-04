---
kind: ticket
id: CTL0-05
uri: hm://coding-projects/hivemind-substrate/tickets/CTL0-05
phase: core-stabilization-and-steward-coexistence
title: "Steward-scoped < 2 ms context hook, cache-safe instructions.entry, compaction yield & valve.ts split"
status: engineering_verified
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [VS-1, VS-2]
requirements: [REQ-CTL-02, REQ-CTL-04]
spec_requirements: [REQ-CTL-02, REQ-CTL-04]
adr_anchors: [ADR-004, ADR-006]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: [CTL0-04]
write_lease: [src/viewports/valve-state.ts, src/viewports/context-hook.ts, src/viewports/blob-resolver.ts, src/viewports/index.ts, src/archive/valve.ts, test/valve.test.ts, test/compaction-continuity.test.ts, test/boundaries.test.ts]
file_surface: [src/viewports/valve-state.ts, src/viewports/context-hook.ts, src/viewports/blob-resolver.ts, src/viewports/index.ts, src/archive/valve.ts, test/valve.test.ts, test/compaction-continuity.test.ts, test/boundaries.test.ts]
code_anchors: [src/viewports/valve-state.ts, src/viewports/context-hook.ts, src/viewports/blob-resolver.ts]
test_anchors: [test/valve.test.ts, test/compaction-continuity.test.ts]
proves: "bun test test/valve.test.ts test/compaction-continuity.test.ts test/boundaries.test.ts && bun run typecheck"
validation_grep: "CTL0-05|NATIVE_CONSUMED_KEY|system\[0\]|resolveBlob|maxTokens|event\.result @ test/valve.test.ts test/compaction-continuity.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW.md]
tdd: true
github_issue: null
---

# CTL0-05: Steward-scoped < 2 ms context hook, cache-safe instructions.entry, compaction yield & valve.ts split

## Requirements / user outcome

- **Requirements:** `REQ-CTL-02`, `REQ-CTL-04` · **Slices:** `VS-1`, `VS-2` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-004`, `ADR-006`
- **Outcome:** Guarantee < 2 ms in-memory context hooks that skip Steward-owned providers (preserving NATIVE_CONSUMED_KEY), keep event.system[0] byte-identical across turns (suffix placement + async instructions.entry.put on transitions), yield compaction when event.result !== undefined, retire KEEP_RESULT and persistBlobsToDisk: false, enforce hard maxTokens + query filtering directly inside WorkingSetValve.resolveBlob, and split src/archive/valve.ts (1,955 LOC) into < 600 LOC deep modules.

## Scope / non-goals

- **Included:** `src/viewports/valve-state.ts`, `src/viewports/context-hook.ts`, `src/viewports/blob-resolver.ts`, `src/viewports/index.ts`, `src/archive/valve.ts`, `test/valve.test.ts`, `test/compaction-continuity.test.ts`, `test/boundaries.test.ts`
- **Excluded (non-goals):**
  - Plugin tool registration and CLI split (owned by CTL0-06).
  - L2 governance onboarding content synthesis (owned by CTL4-01).

## Blocked by

- `CTL0-04`

## Owner / write set

- **Owner role:** `executor` (`tdd` red -> green -> refactor)
- **Write lease:** `src/viewports/valve-state.ts`, `src/viewports/context-hook.ts`, `src/viewports/blob-resolver.ts`, `src/viewports/index.ts`, `src/archive/valve.ts`, `test/valve.test.ts`, `test/compaction-continuity.test.ts`, `test/boundaries.test.ts`
- **Shared-write serialization:** Serializes on src/viewports/index.ts and test/boundaries.test.ts before CTL0-06 wires the thin plugin shell.

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/valve.test.ts test/compaction-continuity.test.ts test/boundaries.test.ts && bun run typecheck`
- **Failing direction (RED):** Fails if context hook mutates messages/system on devin-native/antigravity-native/devin/antigravity, unshifts dynamic text into event.system[0], performs SQLite/disk I/O or exceeds 2.0 ms p95, exempts delegation outputs via KEEP_RESULT, drops pruned blobs via persistBlobsToDisk: false, ignores maxTokens/query in resolveBlob, or mutates compaction when event.result !== undefined.
- [ ] REQ-CTL-02: src/viewports/context-hook.ts skips Steward/foreign native providers with 0 mutations to event.messages, event.system, or NATIVE_CONSUMED_KEY, keeps event.system[0] byte-identical across turns, and runs < 2.0 ms p95 with 0 SQLite/disk I/O.
- [ ] REQ-CTL-02: KEEP_RESULT exemptions and persistBlobsToDisk: false are retired; pruned outputs sink cleanly to blobs/<sha256>.txt via outbox persistence; compaction hook yields immediately when event.result !== undefined.
- [ ] REQ-CTL-02 / REQ-CTL-10: src/viewports/blob-resolver.ts enforces hard maxTokens and query filtering directly inside resolveBlob returning truncated: true + continuation handle when clipped.
- [ ] REQ-CTL-04: src/archive/valve.ts (1,955 LOC) is decomposed into src/viewports/{valve-state,context-hook,blob-resolver}.ts (each < 600 LOC).
- [ ] Verification: bun test test/valve.test.ts test/compaction-continuity.test.ts test/boundaries.test.ts && bun run typecheck pass with 0 errors.

## Runtime / UAT

- **Real journey:** Multi-turn OpenCode sessions with Steward Devin/Antigravity delegations retain byte-identical prompt-cache prefixes, intact NATIVE_CONSUMED_KEY hashes, and bounded blob resolution.
- **Gate status:** `ENGINEERING_VERIFIED` (`UAT_PENDING`; see `../UAT.md`).
