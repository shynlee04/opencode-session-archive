---
kind: ticket
id: CTL5-03
uri: hm://coding-projects/hivemind-substrate/tickets/CTL5-03
phase: hybrid-daemon-rrf-recall-and-tier2-harnesses
title: "Tier-2 8-harness TrajectoryAdapters (Claude, Codex, Cursor, T3 Code) & live Tier-2 handoff automation"
status: engineering_verified
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [VS-5, VS-2]
requirements: [REQ-CTL-11, REQ-CTL-07]
spec_requirements: [REQ-CTL-11, REQ-CTL-07]
adr_anchors: [ADR-005]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: [CTL5-01, CTL5-02]
write_lease: [src/daemon/adapters/claude-code.ts, src/daemon/adapters/codex.ts, src/daemon/adapters/cursor.ts, src/daemon/adapters/t3code.ts, src/daemon/adapters/acp-generic.ts, src/daemon/adapters/index.ts, src/daemon/server.ts, test/tier2-adapters.test.ts, test/boundaries.test.ts]
file_surface: [src/daemon/adapters/claude-code.ts, src/daemon/adapters/codex.ts, src/daemon/adapters/cursor.ts, src/daemon/adapters/t3code.ts, src/daemon/adapters/acp-generic.ts, src/daemon/adapters/index.ts, src/daemon/server.ts, test/tier2-adapters.test.ts, test/boundaries.test.ts]
code_anchors: [src/daemon/adapters/claude-code.ts, src/daemon/adapters/codex.ts, src/daemon/adapters/cursor.ts, src/daemon/adapters/t3code.ts, src/daemon/adapters/acp-generic.ts]
test_anchors: [test/tier2-adapters.test.ts]
proves: "bun test test/tier2-adapters.test.ts test/boundaries.test.ts && bun run typecheck"
validation_grep: "CTL5-03|claude_code|codex|cursor|t3code|thread/inject_items|UNKNOWN_UNVERIFIED @ test/tier2-adapters.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW.md]
tdd: true
github_issue: null
---

# CTL5-03: Tier-2 8-harness TrajectoryAdapters (Claude, Codex, Cursor, T3 Code) & live Tier-2 handoff automation

## Requirements / user outcome

- **Requirements:** `REQ-CTL-11`, `REQ-CTL-07` · **Slices:** `VS-5`, `VS-2` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-005`
- **Outcome:** Implement canonical TrajectoryAdapter ingestion and live Tier-2 handoff/steering inside substrate-daemon across Claude Code (HTTP/command hooks PostToolBatch/FileChanged + SDK/claude-acp), Codex (codex app-server thread/*/item/*/thread/inject_items + hooks.json), Cursor (agent acp + .cursor/hooks.json), T3 Code (strictly { readonly: true } ~/.t3/userdata/statev2.sqlite), and generic ACP v1/v2 peers — normalizing all 8 harnesses into trajectory_* + trajectory_edit_attribution while enforcing zero coupling to UNKNOWN / UNVERIFIED private stores.

## Scope / non-goals

- **Included:** `src/daemon/adapters/claude-code.ts`, `src/daemon/adapters/codex.ts`, `src/daemon/adapters/cursor.ts`, `src/daemon/adapters/t3code.ts`, `src/daemon/adapters/acp-generic.ts`, `src/daemon/adapters/index.ts`, `src/daemon/server.ts`, `test/tier2-adapters.test.ts`, `test/boundaries.test.ts`
- **Excluded (non-goals):**
  - Parsing ~/.claude/projects/.../*.jsonl, Cursor state.vscdb, ~/.codex/*.sqlite, or ~/.t3/userdata/{secrets,clerk}/** (permanently forbidden).

## Blocked by

- `CTL5-01`, `CTL5-02`

## Owner / write set

- **Owner role:** `executor` (`tdd` red -> green -> refactor)
- **Write lease:** `src/daemon/adapters/claude-code.ts`, `src/daemon/adapters/codex.ts`, `src/daemon/adapters/cursor.ts`, `src/daemon/adapters/t3code.ts`, `src/daemon/adapters/acp-generic.ts`, `src/daemon/adapters/index.ts`, `src/daemon/server.ts`, `test/tier2-adapters.test.ts`, `test/boundaries.test.ts`
- **Shared-write serialization:** Final ticket of Epic E2; closes the 8-harness control-plane loop for verify-work and owner UAT.

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/tier2-adapters.test.ts test/boundaries.test.ts && bun run typecheck`
- **Failing direction (RED):** Fails if any Tier-2 adapter reads forbidden private stores (.jsonl / state.vscdb / ~/.codex/*.sqlite / userdata/secrets), writes to ~/.t3/userdata/statev2.sqlite, drops canonical trajectory_* normalization fields, or transplants foreign session IDs during Tier-2 handoff.
- [x] REQ-CTL-11: Claude Code, Codex, Cursor, T3 Code (strictly { readonly: true } statev2.sqlite), and generic ACP v1/v2 adapters project captured P0-5 wire fixtures cleanly into canonical trajectory_session, trajectory_turn, trajectory_item, and trajectory_edit_attribution.
- [x] REQ-CTL-07: Live Tier-2 handoff dispatches < 1,200-tok HandoffPacket via Codex thread/inject_items, Claude SDK/claude-acp, Cursor agent acp, and T3 RPC with transplantedForeignSessionId === false.
- [x] REQ-CTL-11 / REQ-CTL-04: Structural boundary test confirms zero references to forbidden private stores (.claude/projects/*.jsonl, state.vscdb, .codex/*.sqlite, userdata/secrets) across src/.
- [x] Verification: bun test test/tier2-adapters.test.ts test/boundaries.test.ts && bun run typecheck pass with 0 errors.

## Runtime / UAT

- **Real journey:** Trajectories across all 8 supported harnesses appear unified in 1:Agents, 2:Timeline, and substrate.recall with one-keystroke cross-harness handoff.
- **Gate status:** `ENGINEERING_VERIFIED` (`84a838b`, `UAT_PENDING` in `../UAT.md`).
