---
kind: ticket
id: CTL3-02
uri: hm://coding-projects/hivemind-substrate/tickets/CTL3-02
phase: agent-code-and-test-intelligence
title: "Agent-only substrate.intel.{overview,impact,similar,drift}, <= 180-tok JIT read footer & trace/brief parity"
status: engineering_verified
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [VS-3]
requirements: [REQ-CTL-08]
spec_requirements: [REQ-CTL-08]
adr_anchors: [ADR-006]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: [CTL3-01]
write_lease: [src/honeycomb/intel-queries.ts, src/honeycomb/index.ts, src/opencode/tool-router.ts, src/opencode/lifecycle-hooks.ts, src/viewports/brief.ts, test/intel-tools.test.ts, test/brief.test.ts]
file_surface: [src/honeycomb/intel-queries.ts, src/honeycomb/index.ts, src/opencode/tool-router.ts, src/opencode/lifecycle-hooks.ts, src/viewports/brief.ts, test/intel-tools.test.ts, test/brief.test.ts]
code_anchors: [src/honeycomb/intel-queries.ts, src/opencode/tool-router.ts, src/opencode/lifecycle-hooks.ts, src/viewports/brief.ts]
test_anchors: [test/intel-tools.test.ts, test/brief.test.ts]
proves: "bun test test/intel-tools.test.ts test/brief.test.ts && bun run typecheck"
validation_grep: "CTL3-02|intel\.overview|intel\.impact|intel\.similar|intel\.drift|substrate\.jit-skeleton|ValidationError @ test/intel-tools.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW.md]
tdd: true
github_issue: null
---

# CTL3-02: Agent-only substrate.intel.{overview,impact,similar,drift}, <= 180-tok JIT read footer & trace/brief parity

## Requirements / user outcome

- **Requirements:** `REQ-CTL-08` · **Slices:** `VS-3` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-006`
- **Outcome:** Deliver the 4 bounded agent-only intelligence verbs under substrate.intel (overview, impact, similar, drift — each <= 600-800 tok with [path:L1-L2] anchors, tokens, truncated: boolean, and loud ValidationError on unknown actions), attach idempotent <= 180-tok execute.after JIT skeleton + git_cochange footers on truncated reads, and maintain substrate.trace + pure buildImplementorViewportBrief parity.

## Scope / non-goals

- **Included:** `src/honeycomb/intel-queries.ts`, `src/honeycomb/index.ts`, `src/opencode/tool-router.ts`, `src/opencode/lifecycle-hooks.ts`, `src/viewports/brief.ts`, `test/intel-tools.test.ts`, `test/brief.test.ts`
- **Excluded (non-goals):**
  - Surfacing any intel.* output in Human Coordination Cockpit UI (explicitly banned by ADR-006).

## Blocked by

- `CTL3-01`

## Owner / write set

- **Owner role:** `executor` (`tdd` red -> green -> refactor)
- **Write lease:** `src/honeycomb/intel-queries.ts`, `src/honeycomb/index.ts`, `src/opencode/tool-router.ts`, `src/opencode/lifecycle-hooks.ts`, `src/viewports/brief.ts`, `test/intel-tools.test.ts`, `test/brief.test.ts`
- **Shared-write serialization:** Wires substrate.intel handlers inside src/opencode/tool-router.ts after CTL3-01 lands L1 tables; unblocks CTL4-01 and CTL5-01.

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/intel-tools.test.ts test/brief.test.ts && bun run typecheck`
- **Failing direction (RED):** Fails if any intel.* response exceeds maxTokens without truncated: true, if intel.similar misses duplicate helper bodies, if intel.drift misses > 700 / >= 1,000 LOC monoliths or boundary violations, if unknown action ('bogus') does not throw ValidationError, or if execute.after appends duplicate JIT footers or exceeds 180 tokens.
- [ ] REQ-CTL-08: substrate.intel exposes overview (PageRank hubs + [path:L1-L2] spans), impact (minimal impacted tests + 2-hop blast radius + hidden git_cochange), similar (MinHash/normalized duplicate check), and drift (boundary violations, cycles, > 700 / >= 1,000 LOC monoliths, dead exports), each strictly <= 600-800 tok with truncated: boolean.
- [ ] REQ-CTL-08: ctx.tool.hook('execute.after') appends <= 180-tok --- [substrate.jit-skeleton] --- footer once per truncated read (idempotent via JIT_SKELETON_MARKER).
- [ ] REQ-CTL-08 / REQ-CTL-03: Unknown intel action throws typed ValidationError; pure buildImplementorViewportBrief remains exported for Steward delegation.
- [ ] Verification: bun test test/intel-tools.test.ts test/brief.test.ts && bun run typecheck pass with 0 errors.

## Runtime / UAT

- **Real journey:** Coding and review agents query substrate.intel and truncated read footers for exact [path:L1-L2] spans and minimal impacted tests while human UI stays 100% free of mechanical telemetry.
- **Gate status:** `ENGINEERING_VERIFIED` (`UAT_PENDING`; see `../UAT.md`).
