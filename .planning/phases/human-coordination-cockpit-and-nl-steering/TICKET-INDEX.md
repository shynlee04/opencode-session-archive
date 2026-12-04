---
id: TICKET-INDEX-CTL1
kind: ticket-index
uri: hm://coding-projects/hivemind-substrate/phases/human-coordination-cockpit-and-nl-steering/TICKET-INDEX
title: "Ticket Index: Phase E2.1 — human-coordination-cockpit-and-nl-steering"
status: engineering_verified
phase: human-coordination-cockpit-and-nl-steering
date: 2026-12-04
---

# Ticket Index: Phase E2.1 — `human-coordination-cockpit-and-nl-steering`

- **Spec:** [`.planning/SPEC.md`](../../SPEC.md) (`SPEC-CTL-01`: `REQ-CTL-05`, `REQ-CTL-06`)
- **Independent Review:** [`SPEC-REVIEW.md`](../../reviews/SPEC-REVIEW.md) (`PASS`)
- **ADRs:** [`ADR-006`](../../architecture/ADR-006-dual-persona-ux-and-progressive-l1-l3-budget.md)

## Dependency Graph & Frontier

```mermaid
graph TD
  CTL101["CTL1-01: Live Gate: @opencode/client@2.4.4 dispatch, dynamic NL intent router, async [y] runner & Cockpit RPC (REQ-CTL-05, REQ-CTL-06)"]
  CTL006 --> CTL101
  CTL102["CTL1-02: Zero-leak 4-tab Human Coordination Cockpit, 4-row sidebar, <= 65-char pill & KeymapLayer scoping (REQ-CTL-05, REQ-CTL-06)"]
  CTL101 --> CTL102
```

| ID | Title | Requirements | Depends on | Write Lease | Automated Check | Status |
|---|---|---|---|---|---|---|
| [`CTL1-01`](./tickets/CTL1-01-live-gate-client-dispatch-nl-router-and-cockpit-rpc.md) | Live Gate: @opencode/client@2.4.4 dispatch, dynamic NL intent router, async [y] runner & Cockpit RPC | `REQ-CTL-05`, `REQ-CTL-06` | `CTL0-06` | `src/rpc.ts`, `src/control/cockpit-state.ts`, `src/control/intent-router.ts`, `src/control/action-dispatch.ts`, +2 more | `bun test test/cockpit-control.test.ts test/boundaries.test.ts && bun run typecheck` | `engineering_verified` |
| [`CTL1-02`](./tickets/CTL1-02-zero-leak-4tab-human-coordination-cockpit-tui.md) | Zero-leak 4-tab Human Coordination Cockpit, 4-row sidebar, <= 65-char pill & KeymapLayer scoping | `REQ-CTL-05`, `REQ-CTL-06` | `CTL1-01` | `tui.tsx`, `src/tui/cockpit-view.tsx`, `src/tui/agents-tab.tsx`, `src/tui/timeline-tab.tsx`, +11 more | `bun test test/tui-rpc.test.ts test/tui-cli.test.ts test/boundaries.test.ts && bun run typecheck && bun run build` | `engineering_verified` |
