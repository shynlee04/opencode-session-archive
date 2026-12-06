---
kind: ticket
id: E41-01
uri: hm://coding-projects/hivemind-substrate/tickets/E41-01
phase: observers-sqlite-hygiene-and-passive-receipts
title: "src/core/ & src/cli/ Unified Noise Exclusions, Multi-Lane ReceiptHealth & Zero eager:true/alwaysLoad"
status: todo
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [E4.1]
requirements: [REQ-E4-02, REQ-E4-03, REQ-E4-12]
spec_requirements: [REQ-E4-02, REQ-E4-03, REQ-E4-12]
adr_anchors: [ADR-009, ADR-013]
domain_context_anchors: [GLOSSARY.md, .planning/architecture/CODEBASE-DESIGN-E4.md]
dependencies: []
write_lease: [src/core/index.ts, src/core/lib/noise.ts, src/core/lib/patterns.ts, src/core/lib/closeout.ts, src/core/lib/mcp-schemas.ts, src/core/lib/types.ts, src/cli/lib/setup.ts, src/cli/lib/mcp-stdio.ts, test/core.test.ts]
file_surface: [src/core/index.ts, src/core/lib/noise.ts, src/core/lib/patterns.ts, src/core/lib/closeout.ts, src/core/lib/mcp-schemas.ts, src/core/lib/types.ts, src/cli/lib/setup.ts, src/cli/lib/mcp-stdio.ts, test/core.test.ts]
code_anchors: [src/core/index.ts, src/core/lib/noise.ts, src/core/lib/closeout.ts, src/core/lib/mcp-schemas.ts, src/cli/lib/setup.ts, src/cli/lib/mcp-stdio.ts]
test_anchors: [test/core.test.ts]
proves: "bun test test/core.test.ts && bun run lint:boundaries && bun run typecheck"
validation_grep: "evaluateReceiptHealth|isExcludedNoisePath|VerificationScope @ src/core/ src/cli/ test/core.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW-E4.md, .planning/research/RF-SUB-11-live-session-forensics-and-e3-premise-failure.md]
tdd: true
github_issue: null
---

# E41-01: `src/core/` & `src/cli/` Unified Noise Exclusions, Multi-Lane `ReceiptHealth` & Zero `eager:true`/`alwaysLoad`

## Requirements / user outcome

- **Requirements:** `REQ-E4-02`, `REQ-E4-03`, `REQ-E4-12` · **Slice:** `E4.1` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-009`, `ADR-013`
- **Outcome:** Establish E4's browser-safe core primitives (`noise.ts` shared across all modules, multi-lane `VerificationScope` + `CaptureTiming` + `ReceiptHealth` + `CloseoutReceiptGate` in `closeout.ts`/`types.ts`) and eliminate the `agy 1.5.25` tool-drop bug by removing all `eager: true` and `_meta: { "antigravity/alwaysLoad": true }` flags across `setup.ts`, `mcp-stdio.ts`, and `mcp-schemas.ts`.

## Scope / non-goals

- **Included:**
  - `src/core/lib/noise.ts` (`isExcludedNoisePath`, `isCochangeExcludedPath`) banning `.git/`, `node_modules/`, `.hivemind/`, `.audit/`, `.planning/archive/`, `.planning/screenshots/`, `.planning/human-used-prompting/`, `.obsidian/`, `dist/`, `build/`, `.next/`, `target/`, `vendor/`, `.local-builds/`, `session-*.{md,json}`, `*.lock`, `.DS_Store`, plus `STATE.md`/`STRUCTURE.md`/`UAT.md` from co-change pairs.
  - `src/core/lib/{types,closeout,patterns}.ts` + `src/core/index.ts`: `VerificationScope` (`full_gate | suite_test | targeted_test | typecheck | lint | build`), `CaptureTiming` (`synchronous | polled_log`), `ReceiptFreshness` (`current | stale_by_commit | stale_by_edit | missing`), `evaluateReceiptHealth` (ensuring failing `full_gate`/`suite_test`/`typecheck`/`lint`/`build` dominates passing `targeted_test`), `classifyTestCommandScope`, and `CloseoutReceiptGate`.
  - Remove `_meta: { "antigravity/alwaysLoad": true }` from `src/core/lib/mcp-schemas.ts` and remove all `eager: true` / `eagerOrient` emissions from `src/cli/lib/setup.ts` and `src/cli/lib/mcp-stdio.ts`.
- **Excluded (non-goals):** SQLite DDL (`E41-02`/`E42-02`), observer log polling (`E41-03`), or retiring `hivemind_impact` from MCP (`E44-01`).

## Blocked by

- None.

## Owner / write set

- **Owner role:** `executor`
- **Write lease:** `src/core/{index.ts,lib/{noise,patterns,closeout,mcp-schemas,types}.ts}`, `src/cli/lib/{setup,mcp-stdio}.ts`, `test/core.test.ts`

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/core.test.ts && bun run lint:boundaries && bun run typecheck`
- **Failing direction (RED):** Fails if `.audit/foo.md` or `session-1.json` passes `noise.ts`, if `targeted_test = pass` clears a failing `full_gate` in `evaluateReceiptHealth`, if `src/core/index.ts` imports `node:*`/`bun:*`, or if `eager: true` / `alwaysLoad` remains in `setup.ts`, `mcp-stdio.ts`, or `mcp-schemas.ts`.
- [ ] `REQ-E4-02`: `src/core/lib/noise.ts` excludes all banned directories/files deterministically with zero `node:*`/`bun:*` imports in `src/core/index.ts`.
- [ ] `REQ-E4-03`: Multi-lane `evaluateReceiptHealth` and `CloseoutReceiptGate` prevent `targeted_test` from masking failed `full_gate`/`suite_test`/`typecheck`/`lint`/`build`.
- [ ] `REQ-E4-12`: `0` occurrences of `eager: true` or `antigravity/alwaysLoad` in `src/cli/lib/{setup,mcp-stdio}.ts` and `src/core/lib/mcp-schemas.ts`.
- [ ] Verification: `bun test test/core.test.ts && bun run lint:boundaries && bun run typecheck` exits `0`.

## Runtime / UAT

- **Real journey:** Eliminates `agy 1.5.25` silent MCP tool drop and prevents partial tests from forging green closeout gates (`S9`).
- **Gate status:** `todo`.
