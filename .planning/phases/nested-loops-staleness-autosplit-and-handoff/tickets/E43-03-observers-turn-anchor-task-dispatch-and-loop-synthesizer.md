---
kind: ticket
id: E43-03
uri: hm://coding-projects/hivemind-substrate/tickets/E43-03
phase: nested-loops-staleness-autosplit-and-handoff
title: "src/observers/ TurnAnchor, TaskDispatch Prompt-to-Deliverable & Nested WorkflowLoopSynthesizer"
status: done
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [E4.3]
requirements: [REQ-E4-06, REQ-E4-12]
spec_requirements: [REQ-E4-06, REQ-E4-12]
adr_anchors: [ADR-010, ADR-012]
domain_context_anchors: [GLOSSARY.md, .planning/architecture/DOMAIN-MODEL-E4.md]
dependencies: [E43-01]
write_lease: [src/observers/index.ts, src/observers/lib/opencode-db.ts, src/observers/lib/opencode-turns.ts, src/observers/lib/antigravity-db.ts, src/observers/lib/antigravity-protobuf.ts, src/observers/lib/loop-synthesizer.ts, test/observers.test.ts]
file_surface: [src/observers/index.ts, src/observers/lib/opencode-db.ts, src/observers/lib/opencode-turns.ts, src/observers/lib/antigravity-db.ts, src/observers/lib/antigravity-protobuf.ts, src/observers/lib/loop-synthesizer.ts, test/observers.test.ts]
code_anchors: [src/observers/index.ts, src/observers/lib/opencode-turns.ts, src/observers/lib/antigravity-protobuf.ts, src/observers/lib/loop-synthesizer.ts]
test_anchors: [test/observers.test.ts]
proves: "bun test test/observers.test.ts && bun run lint:boundaries && bun run typecheck"
validation_grep: "TurnAnchor|TaskDispatch|WorkflowLoopSynthesizer|task_prompt_anchor @ src/observers/ test/observers.test.ts"
probe_anchors: [.planning/research/RF-SUB-11-live-session-forensics-and-e3-premise-failure.md, .planning/reviews/SPEC-REVIEW-E4.md]
tdd: true
github_issue: null
---

# E43-03: `src/observers/` `TurnAnchor`, `TaskDispatch` Prompt-to-Deliverable & Nested `WorkflowLoopSynthesizer`

## Requirements / user outcome

- **Requirements:** `REQ-E4-06`, `REQ-E4-12` · **Slice:** `E4.3` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-010`, `ADR-012`
- **Outcome:** Implement 100% deterministic (`D-E4-1`, `$0` LLM) extraction of `TurnAnchor` (distilled intent, `pivot_kind`, `DO NOT RE-PROPOSE` rejections, attachment refs, skill names in `classification_tag`, excluding `metadata.source === "hivemind_warmup"`), `TaskDispatch` (main agent's `task_prompt_anchor <= 300` chars, `scope_paths_json`, `reported_outcome` vs `verified_outcome`, `file:line` deliverable citations), and self-nested `WorkflowLoopSynthesizer` (`Macro -> Meso -> Micro` for `/teamwork`, `/boost`, `/swarm`, `/workflow`, TDD, debug, review-remediate, commit, UAT).

## Scope / non-goals

- **Included:**
  - `src/observers/lib/{opencode-db,opencode-turns}.ts`: extract `TurnAnchor` + `TaskDispatch` from OpenCode `session_message` / `session_part` (ignoring `metadata.source === "hivemind_warmup"` and `skills[].text`).
  - `src/observers/lib/{antigravity-db,antigravity-protobuf}.ts`: extract `TurnAnchor` + `TaskDispatch` from Antigravity `transcript.jsonl`, `subagents/*.json`, `annotations/*.pbtxt`, and `.user_uploaded/`.
  - `src/observers/lib/loop-synthesizer.ts` + `src/observers/index.ts`: synthesize nested `WorkflowLoop` nodes (`parent_loop_id`, `root_loop_id`, `preceding_loop_id`, `orchestration_pattern`, `loop_kind`, `intent_class`, `stage`, `actor_role` tags) structurally from host metadata, invoked skills, and dispatch fan-out (zero prose regex).
- **Excluded (non-goals):** SQLite writes (`E43-04`) or daemon poller orchestration (`E43-05`).

## Blocked by

- `E43-01`

## Owner / write set

- **Owner role:** `executor`
- **Write lease:** `src/observers/{index.ts,lib/{opencode-db,opencode-turns,antigravity-db,antigravity-protobuf,loop-synthesizer}.ts}`, `test/observers.test.ts` *(disjoint from `E43-02`; all files `< 1,000` LOC)*

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/observers.test.ts && bun run lint:boundaries && bun run typecheck`
- **Failing direction (RED):** Fails if `hivemind_warmup` synthetic messages create fake `TurnAnchor`s, if `task_prompt_anchor` exceeds `300` chars or drops `scope_paths`, if `quiet-engine` `T2` rejections are missed, or if `calm-comet` 39-child AFK session fails to produce nested `Macro -> Meso -> Micro` `WorkflowLoop` nodes (`S6`).
- [ ] `REQ-E4-06`: Replays `quiet-engine` (`5` turns, `3` audits, rejections) and `calm-comet` (`39` children) into `TurnAnchor`, `TaskDispatch`, and nested `WorkflowLoop` structures deterministically (`$0` LLM).
- [ ] `REQ-E4-12`: All `src/observers/**` files remain `< 1,000` LOC with `0` `node:*` / writable store violations.
- [ ] Verification: `bun test test/observers.test.ts && bun run lint:boundaries && bun run typecheck` exits `0`.

## Runtime / UAT

- **Real journey:** Captures human intent pivots, rejections, and subagent prompt-to-deliverable contracts automatically (`J2`, `J3`, `S6`).
- **Gate status:** `todo`.
