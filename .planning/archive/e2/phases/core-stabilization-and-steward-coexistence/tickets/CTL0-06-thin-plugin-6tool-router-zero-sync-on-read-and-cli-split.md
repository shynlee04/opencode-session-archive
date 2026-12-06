---
kind: ticket
id: CTL0-06
uri: hm://coding-projects/hivemind-substrate/tickets/CTL0-06
phase: core-stabilization-and-steward-coexistence
title: "Thin src/plugin.ts (< 250 LOC) 6-tool router, zero sync-on-read, loud ValidationError & readonly cli.ts split"
status: engineering_verified
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [VS-1, VS-3]
requirements: [REQ-CTL-03, REQ-CTL-04]
spec_requirements: [REQ-CTL-03, REQ-CTL-04]
adr_anchors: [ADR-004, ADR-006]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: [CTL0-03, CTL0-04, CTL0-05]
write_lease: [src/plugin.ts, src/opencode/tool-router.ts, src/opencode/lifecycle-hooks.ts, src/opencode/background-worker.ts, src/cli.ts, src/cli-renderers.ts, src/archive/index.ts, test/plugin.test.ts, test/tui-cli.test.ts, test/boundaries.test.ts]
file_surface: [src/plugin.ts, src/opencode/tool-router.ts, src/opencode/lifecycle-hooks.ts, src/opencode/background-worker.ts, src/cli.ts, src/cli-renderers.ts, src/archive/index.ts, test/plugin.test.ts, test/tui-cli.test.ts, test/boundaries.test.ts]
code_anchors: [src/plugin.ts, src/opencode/tool-router.ts, src/opencode/lifecycle-hooks.ts, src/opencode/background-worker.ts, src/cli.ts, src/cli-renderers.ts]
test_anchors: [test/plugin.test.ts, test/tui-cli.test.ts, test/boundaries.test.ts]
proves: "bun test test/plugin.test.ts test/tui-cli.test.ts test/boundaries.test.ts && bun run typecheck && bun run build"
validation_grep: "CTL0-06|ValidationError|substrate\.intel|substrate\.trace|substrate\.recall|substrate\.resolve|substrate\.valve|substrate\.gov @ test/plugin.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW.md]
tdd: true
github_issue: null
---

# CTL0-06: Thin src/plugin.ts (< 250 LOC) 6-tool router, zero sync-on-read, loud ValidationError & readonly cli.ts split

## Requirements / user outcome

- **Requirements:** `REQ-CTL-03`, `REQ-CTL-04` · **Slices:** `VS-1`, `VS-3` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-004`, `ADR-006`
- **Outcome:** Replace the 1,753-LOC plugin monolith and 17-verb substrate.viewport god-tool with a < 250 LOC src/plugin.ts shell delegating to src/opencode/{tool-router,lifecycle-hooks,background-worker}.ts, register codemode: true substrate.{intel,trace,recall,resolve,valve,gov} (retiring viewport/archive.persist/ctx.context-prune), delete ensureSyncedDb from every read path, fail loudly with typed ValidationError on unknown actions/flags, split src/cli.ts (1,230 LOC) into < 600 LOC readonly CLI + renderers, and verify dist/session-archive.ts builds with 0 non-builtin imports.

## Scope / non-goals

- **Included:** `src/plugin.ts`, `src/opencode/tool-router.ts`, `src/opencode/lifecycle-hooks.ts`, `src/opencode/background-worker.ts`, `src/cli.ts`, `src/cli-renderers.ts`, `src/archive/index.ts`, `test/plugin.test.ts`, `test/tui-cli.test.ts`, `test/boundaries.test.ts`
- **Excluded (non-goals):**
  - Full Human Cockpit UI replacement (owned by CTL1-01..02).
  - Full L1/L2/L3/RRF query engines (wired incrementally in CTL2..CTL5 behind the registered tool routes).

## Blocked by

- `CTL0-03`, `CTL0-04`, `CTL0-05`

## Owner / write set

- **Owner role:** `executor` (`tdd` red -> green -> refactor)
- **Write lease:** `src/plugin.ts`, `src/opencode/tool-router.ts`, `src/opencode/lifecycle-hooks.ts`, `src/opencode/background-worker.ts`, `src/cli.ts`, `src/cli-renderers.ts`, `src/archive/index.ts`, `test/plugin.test.ts`, `test/tui-cli.test.ts`, `test/boundaries.test.ts`
- **Shared-write serialization:** Convergence gate for Phase E2.0; unblocks parallel Phase E2.1 (CTL1-01), E2.2 (CTL2-01), and E2.3 (CTL3-01).

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/plugin.test.ts test/tui-cli.test.ts test/boundaries.test.ts && bun run typecheck && bun run build`
- **Failing direction (RED):** Fails if any read tool or CLI query invokes ensureSyncedDb or opens index.sqlite writable, if an unknown action ('bogus') or unknown CLI flag silently falls back to status instead of throwing ValidationError, if retired legacy aliases remain registered, if src/plugin.ts exceeds 250 LOC or any split file exceeds 600 LOC, or if bun run build leaks non-builtin imports.
- [ ] REQ-CTL-03: ensureSyncedDb is deleted from all read tools and CLI queries; all read queries open index.sqlite strictly { readonly: true } + PRAGMA busy_timeout = 5000; background sync runs via outbox/idle transitions and explicit substrate sync CLI.
- [ ] REQ-CTL-03: codemode: true registers substrate.{intel,trace,recall,resolve,valve,gov}; legacy substrate.viewport, archive.persist, and ctx.context-prune are retired; unknown actions and unknown CLI flags throw typed ValidationError.
- [ ] REQ-CTL-04: src/plugin.ts is < 250 LOC (strict import type for @opencode/*) and src/opencode/{tool-router,lifecycle-hooks,background-worker}.ts + src/cli.ts + src/cli-renderers.ts are each < 600 LOC.
- [ ] Verification: bun test test/plugin.test.ts test/tui-cli.test.ts test/boundaries.test.ts && bun run typecheck && bun run build pass with 0 errors.

## Runtime / UAT

- **Real journey:** Loading the rebuilt plugin in OpenCode v2.4.4 exposes the 6 clean codemode tools with zero sync-on-read stalls, loud validation errors, and clean Steward coexistence.
- **Gate status:** `ENGINEERING_VERIFIED` (`UAT_PENDING`; see `../UAT.md`).
