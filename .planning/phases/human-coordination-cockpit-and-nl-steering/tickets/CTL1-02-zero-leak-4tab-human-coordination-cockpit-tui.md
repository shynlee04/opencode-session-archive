---
kind: ticket
id: CTL1-02
uri: hm://coding-projects/hivemind-substrate/tickets/CTL1-02
phase: human-coordination-cockpit-and-nl-steering
title: "Zero-leak 4-tab Human Coordination Cockpit, 4-row sidebar, <= 65-char pill & KeymapLayer scoping"
status: engineering_verified
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [VS-1]
requirements: [REQ-CTL-05, REQ-CTL-06]
spec_requirements: [REQ-CTL-05, REQ-CTL-06]
adr_anchors: [ADR-006]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: [CTL1-01]
write_lease: [tui.tsx, src/tui/cockpit-view.tsx, src/tui/agents-tab.tsx, src/tui/timeline-tab.tsx, src/tui/actions-tab.tsx, src/tui/harnesses-tab.tsx, src/tui/sidebar.tsx, src/tui/status.tsx, src/tui/commands.tsx, src/tui/view.tsx, src/tui/panel.tsx, scripts/build.ts, test/tui-rpc.test.ts, test/tui-cli.test.ts, test/boundaries.test.ts]
file_surface: [tui.tsx, src/tui/cockpit-view.tsx, src/tui/agents-tab.tsx, src/tui/timeline-tab.tsx, src/tui/actions-tab.tsx, src/tui/harnesses-tab.tsx, src/tui/sidebar.tsx, src/tui/status.tsx, src/tui/commands.tsx, src/tui/view.tsx, src/tui/panel.tsx, scripts/build.ts, test/tui-rpc.test.ts, test/tui-cli.test.ts, test/boundaries.test.ts]
code_anchors: [tui.tsx, src/tui/cockpit-view.tsx, src/tui/agents-tab.tsx, src/tui/timeline-tab.tsx, src/tui/actions-tab.tsx, src/tui/harnesses-tab.tsx, src/tui/sidebar.tsx, src/tui/status.tsx, src/tui/commands.tsx]
test_anchors: [test/tui-rpc.test.ts, test/tui-cli.test.ts]
proves: "bun test test/tui-rpc.test.ts test/tui-cli.test.ts test/boundaries.test.ts && bun run typecheck && bun run build"
validation_grep: "CTL1-02|1:Agents|2:Timeline|3:Actions|4:Harnesses|Verified pass|Claimed done @ test/tui-rpc.test.ts test/tui-cli.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW.md]
tdd: true
github_issue: null
---

# CTL1-02: Zero-leak 4-tab Human Coordination Cockpit, 4-row sidebar, <= 65-char pill & KeymapLayer scoping

## Requirements / user outcome

- **Requirements:** `REQ-CTL-05`, `REQ-CTL-06` · **Slices:** `VS-1` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-006`
- **Outcome:** Retire the legacy E1 Mudball Advisor / AST / PageRank TUI views and ship the 4-tab Human Coordination Cockpit (1:Agents, 2:Timeline, 3:Actions, 4:Harnesses), 4-row plain-English sidebar (Lead & Harnesses, Current Goal, Attention Needed, Latest Outcome), <= 65-char footer pill, and focus-scoped @opencode/plugin@2.4.4 KeymapLayer (1-4, j/k, Enter, a/A/d, y, h, p, /, x), verified at 100x32 and 120x36 under @opentui/solid@0.9.12 nativeSceneVerify: true with zero banned mechanical strings and zero clipped tabs.

## Scope / non-goals

- **Included:** `tui.tsx`, `src/tui/cockpit-view.tsx`, `src/tui/agents-tab.tsx`, `src/tui/timeline-tab.tsx`, `src/tui/actions-tab.tsx`, `src/tui/harnesses-tab.tsx`, `src/tui/sidebar.tsx`, `src/tui/status.tsx`, `src/tui/commands.tsx`, `src/tui/view.tsx`, `src/tui/panel.tsx`, `scripts/build.ts`, `test/tui-rpc.test.ts`, `test/tui-cli.test.ts`, `test/boundaries.test.ts`
- **Excluded (non-goals):**
  - Standalone browser/Web SPA inspector (deferred to E2.5 daemon).
  - Live ACP Registry file parsing (wired into 4:Harnesses in CTL2-01).

## Blocked by

- `CTL1-01`

## Owner / write set

- **Owner role:** `executor` (`tdd` red -> green -> refactor)
- **Write lease:** `tui.tsx`, `src/tui/cockpit-view.tsx`, `src/tui/agents-tab.tsx`, `src/tui/timeline-tab.tsx`, `src/tui/actions-tab.tsx`, `src/tui/harnesses-tab.tsx`, `src/tui/sidebar.tsx`, `src/tui/status.tsx`, `src/tui/commands.tsx`, `src/tui/view.tsx`, `src/tui/panel.tsx`, `scripts/build.ts`, `test/tui-rpc.test.ts`, `test/tui-cli.test.ts`, `test/boundaries.test.ts`
- **Shared-write serialization:** Updates scripts/build.ts TUI file copy list alongside the new src/tui/*.tsx modules.

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/tui-rpc.test.ts test/tui-cli.test.ts test/boundaries.test.ts && bun run typecheck && bun run build`
- **Failing direction (RED):** Fails if any rendered frame at 100x32 or 120x36 contains banned mechanical terms (PageRank, GOD FILE, GOD SYMBOL, HIDDEN COUPLING, AST estimate, FRESH, SLICE, STALE, raw 'interface ', opaque ses_ primary labels), clips any tab label mid-word, exceeds 65 chars in footer pill, shadows OpenCode base composer keys when unfocused, or fails nativeSceneVerify: true.
- [ ] REQ-CTL-05: 4-tab Cockpit (1:Agents, 2:Timeline, 3:Actions, 4:Harnesses), 4-row sidebar, and <= 65-char footer pill render cleanly at 100x32 and 120x36 with 0 banned strings and 0 mid-word clipped tab labels under @opentui/solid@0.9.12 nativeSceneVerify: true + await screen.dispose().
- [ ] REQ-CTL-05: Agents tab distinguishes Verified pass from Claimed done — check failed / Blocked and displays plain-English task + changed-files summaries.
- [ ] REQ-CTL-06: Focus-scoped KeymapLayer binds 1-4, j/k, Enter, a/A/d, y, h, p, /, x strictly when substrate route/panel is active (yielding all keys when unfocused); src/tui/** has 0 bun:sqlite imports.
- [ ] Verification: bun test test/tui-rpc.test.ts test/tui-cli.test.ts test/boundaries.test.ts && bun run typecheck && bun run build pass with 0 errors.

## Runtime / UAT

- **Real journey:** Human operator opens /substrate or ctrl+shift+s in OpenCode v2.4.4 and coordinates agents, approves permissions, triggers impacted tests, and steers in plain English with zero mechanical noise.
- **Gate status:** `ENGINEERING_VERIFIED` (`UAT_PENDING`; see `../UAT.md`).
