---
kind: uat
phase: agent-code-and-test-intelligence
engineering: ENGINEERING_VERIFIED
acceptance: UAT_PENDING
candidate: c6f45e4
snapshot: .local-builds/c566808fba1cf0b165c97ba270142984d593531861fd6a523ceac5b96104145b
updated: 2026-12-04T12:52:00+07:00
---

# UAT: Phase E2.3 — Agent Code and Test Intelligence

## Engineering evidence

| Check | Command | Result |
|---|---|---|
| L1 analyzer & 3-sector graph | `bun test test/ast-skeleton.test.ts test/pagerank-cochange.test.ts` | `26 pass, 0 fail, 353 expect()` |
| Agent-only `intel.*` & brief | `bun test test/intel-tools.test.ts test/brief.test.ts test/plugin.test.ts` | `23 pass, 0 fail` |
| Structural boundaries & LOC | `bun test test/boundaries.test.ts` | `25 pass, 0 fail` (`ast-skeleton.ts` `81` LOC, `intel-{queries,drift}.ts` `495`/`398` LOC) |
| Full repo suite & build | `bun run test && bun run typecheck && bun run build` | `266 pass, 1 skip, 0 fail`, `tsc` exit `0`, `dist/session-archive.ts` clean |
| Build snapshot | `node scripts/local-build.mjs build` | `.local-builds/c566808fba1cf0b165c97ba270142984d593531861fd6a523ceac5b96104145b` |

## How to start

Load snapshot `.local-builds/c566808fba1cf0b165c97ba270142984d593531861fd6a523ceac5b96104145b` in OpenCode V2 and run `bun src/cli.ts sync` on a workspace before querying `substrate.intel` or reading large files.

## Tests

### 1. Bounded `substrate.intel.{overview,impact,similar,drift}` (REQ-CTL-08)

do: Call `substrate.intel` with `overview`, `impact` (targeting a source file), `similar`, `drift`, and invalid `bogus`.
expect: Valid verbs stay strictly within `maxTokens` (`600–800`) returning `[path:L1-L2]` anchors, 3-sector (`Planning <-> Code <-> Test`) couplings, behavioral-symbol clone clusters without 1-line constant flooding, and accurate boundary/cycle/monolith drift; `"bogus"` throws `ValidationError`.
result: pending

### 2. Idempotent `<= 180`-tok JIT read skeleton footer (REQ-CTL-08)

do: Have an agent run a partial/truncated `read` on a source file with indexed symbols and `git_cochange` couplings.
expect: `execute.after` appends `--- [substrate.jit-skeleton] ---` (`<= 180` tok) once with `[Lstart-Lend]` symbol ranges and `git_cochange` hints, never duplicating on re-run and never mutating `index.sqlite`.
result: pending

## Manual-only

- Live multi-turn LLM tool-use inspection confirming agents switch from full-file reads to targeted `read(offset, limit)` after seeing the JIT footer.

## Dogfooding

- Agent coding/review turns invoking `substrate.intel` and `substrate.trace` in live OpenCode V2 sessions.

## Summary

total: 2 · pass: 0 · issue: 0 · pending: 2 · skipped: 0 · blocked: 0

## Gaps
