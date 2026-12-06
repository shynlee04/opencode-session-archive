---
kind: ticket
id: E41-03
uri: hm://coding-projects/hivemind-substrate/tickets/E41-03
phase: observers-sqlite-hygiene-and-passive-receipts
title: "src/observers/ 5-Timestamp Liveness, Antigravity Protobuf/Subagents, 1:1 Collapse & Read-Only PassiveReceipt Events"
status: done
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [E4.1]
requirements: [REQ-E4-01, REQ-E4-03, REQ-E4-12]
spec_requirements: [REQ-E4-01, REQ-E4-03, REQ-E4-12]
adr_anchors: [ADR-005, ADR-009, ADR-010]
domain_context_anchors: [GLOSSARY.md, .planning/architecture/DOMAIN-MODEL-E4.md, .planning/architecture/CODEBASE-DESIGN-E4.md]
dependencies: [E41-01]
write_lease: [packages/acp-contract/index.ts, packages/acp-contract/events.ts, src/observers/index.ts, src/observers/lib/opencode-db.ts, src/observers/lib/opencode-turns.ts, src/observers/lib/antigravity-db.ts, src/observers/lib/antigravity-protobuf.ts, src/observers/lib/antigravity-artifacts.ts, src/observers/lib/antigravity-checkpoint.ts, src/observers/lib/tier2-hooks.ts, src/observers/lib/tier2-receipts.ts, src/observers/lib/readonly-sqlite.ts, src/observers/lib/adapter-shared.ts, src/observers/lib/passive-receipts.ts, test/observers.test.ts, test/tier2-adapters.test.ts]
file_surface: [packages/acp-contract/index.ts, packages/acp-contract/events.ts, src/observers/index.ts, src/observers/lib/opencode-db.ts, src/observers/lib/opencode-turns.ts, src/observers/lib/antigravity-db.ts, src/observers/lib/antigravity-protobuf.ts, src/observers/lib/antigravity-artifacts.ts, src/observers/lib/antigravity-checkpoint.ts, src/observers/lib/tier2-hooks.ts, src/observers/lib/tier2-receipts.ts, src/observers/lib/readonly-sqlite.ts, src/observers/lib/adapter-shared.ts, src/observers/lib/passive-receipts.ts, test/observers.test.ts, test/tier2-adapters.test.ts]
code_anchors: [src/observers/index.ts, src/observers/lib/opencode-db.ts, src/observers/lib/opencode-turns.ts, src/observers/lib/antigravity-db.ts, src/observers/lib/antigravity-protobuf.ts, src/observers/lib/passive-receipts.ts]
test_anchors: [test/observers.test.ts, test/tier2-adapters.test.ts]
proves: "bun test test/observers.test.ts test/tier2-adapters.test.ts && bun run lint:boundaries && bun run typecheck"
validation_grep: "ObservedCommandEvent|time_busy|killed|subagents|passive-receipts @ src/observers/ test/observers.test.ts"
probe_anchors: [.planning/research/RF-SUB-11-live-session-forensics-and-e3-premise-failure.md, .planning/reviews/SPEC-REVIEW-E4.md]
tdd: true
github_issue: null
---

# E41-03: `src/observers/` 5-Timestamp Liveness, Antigravity Protobuf/Subagents, 1:1 Collapse & Read-Only `PassiveReceipt` Events

## Requirements / user outcome

- **Requirements:** `REQ-E4-01`, `REQ-E4-03`, `REQ-E4-12` · **Slice:** `E4.1` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-005`, `ADR-009`, `ADR-010`
- **Outcome:** Eliminate E3's `1,293` phantom `"running"` rows, missing Antigravity protobuf trees/models, `60 KB` `skills[].text` ingestion, and `0`-row passive receipts by implementing the exact 5-timestamp liveness truth table (`time_busy > coalesce(time_idle, -1)` + `6h` orphan ceiling + `time_idle` cursor), Antigravity protobuf (`f5/f6/f17/f8.1/f8.2`) + `subagents/*.json` + `transcript.jsonl` + `killed = 1` decoding, 1-to-1 mirror collapse (`D0..D3`, banning `*/nd-delegate`, deleting `inferMode()` title regex), and strictly read-only `ObservedCommandEvent` extraction in `passive-receipts.ts` — split cleanly into helper files (`opencode-turns.ts`, `antigravity-protobuf.ts`, `tier2-receipts.ts`) so every file stays `< 1,000` LOC.

## Scope / non-goals

- **Included:**
  - `src/observers/lib/{opencode-db,opencode-turns}.ts`: `running <=> time_busy > coalesce(time_idle, -1)` + `6h` orphan ceiling, cursor `max(time_updated, coalesce(time_idle, 0), coalesce(time_busy, 0))` + active-run re-verify; extract `metadata.{displayText,attachments[],comments[]}`, `agents[].name`, `skills[].name` (NEVER `skills[].text`), and exclude `metadata.source === "hivemind_warmup"` from turn anchors.
  - `src/observers/lib/{antigravity-db,antigravity-protobuf,antigravity-artifacts,antigravity-checkpoint}.ts`: read `killed`, protobuf `f5/f6/f17/f8.1/f8.2`, `subagents/*.json`, `transcript.jsonl` (`model_ref` precedence, banning `*/nd-delegate`), `annotations/*.pbtxt`, `.user_uploaded/`, structural `ExecutionMode` (delete `inferMode()` regex), fail-soft `step_type=23`.
  - `src/observers/lib/{passive-receipts,tier2-hooks,tier2-receipts}.ts` + `packages/acp-contract/{index,events}.ts`: strictly read-only `ObservedCommandEvent` emitter (zero `src/git-intel/` or writable `src/store/` imports per `layer-observers-deps` & `readonly-writable-db-import`).
  - Preserve `Adaptive Read-Only Opener` (`0` `-shm`/`-wal`), AST-banned private stores, bounded Steward `accounts/*/*/antigravity-acp/` allowlist, and `ADR-005` Hybrid ACP Registry.
- **Excluded (non-goals):** Post-edit timestamp soundness & SQLite persistence (`E41-04` in `src/daemon/lib/poller.ts`).

## Blocked by

- `E41-01`

## Owner / write set

- **Owner role:** `executor`
- **Write lease:** `packages/acp-contract/{index,events}.ts`, `src/observers/{index.ts,lib/{opencode-db,opencode-turns,antigravity-db,antigravity-protobuf,antigravity-artifacts,antigravity-checkpoint,tier2-hooks,tier2-receipts,readonly-sqlite,adapter-shared,passive-receipts}.ts}`, `test/{observers,tier2-adapters}.test.ts` *(disjoint from `E41-02`)*

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/observers.test.ts test/tier2-adapters.test.ts && bun run lint:boundaries && bun run typecheck`
- **Failing direction (RED):** Fails if `time_busy > 0 && time_idle >= time_busy` or 24-day-old `misty-rocket` reads `"running"`, if `skills[].text` (`60 KB`) enters extracted turn data, if `*/nd-delegate` leaks into `model_ref`, if `inferMode()` title regex survives, if any external DB creates `-shm`/`-wal`, or if `src/observers/**` imports `src/git-intel/` or writable `src/store/`.
- [x] `REQ-E4-01`: Live-shape `opencode.db` + Antigravity protobuf (`S1`, `S2`) produces `0` phantom `"running"` rows, `D0..D3` 1:1 collapsed trees with real models, `skills[].name` only, and `0` `-shm`/`-wal` sidecars.
- [x] `REQ-E4-03`: `src/observers/lib/passive-receipts.ts` emits raw `ObservedCommandEvent`s for OpenCode `session_message` tool parts, Antigravity `transcript.jsonl`, and Tier-2 `PostToolUse` hooks with zero `src/git-intel/` or writable `src/store/` imports.
- [x] `REQ-E4-12`: All files in `src/observers/**` remain `< 1,000` LOC with `0` empty `catch {}` blocks.
- [x] Verification: `bun test test/observers.test.ts test/tier2-adapters.test.ts && bun run lint:boundaries && bun run typecheck` exits `0`.

## Runtime / UAT

- **Real journey:** Fixes `1,293 -> 0` phantom running counts and captures real `bun test` executions passively (`S1`, `S2`, `S4`).
- **Gate status:** `done`.
