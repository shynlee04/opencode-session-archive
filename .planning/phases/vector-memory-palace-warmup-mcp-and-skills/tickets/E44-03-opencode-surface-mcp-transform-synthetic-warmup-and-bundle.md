---
kind: ticket
id: E44-03
uri: hm://coding-projects/hivemind-substrate/tickets/E44-03
phase: vector-memory-palace-warmup-mcp-and-skills
title: "src/surfaces/opencode.ts ctx.mcp.transform + reload(), Dual Warm-Up (instructions.entry.put + synthetic resume:false) & Bundle Isolation"
status: done
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [E4.4]
requirements: [REQ-E4-09, REQ-E4-12]
spec_requirements: [REQ-E4-09, REQ-E4-12]
adr_anchors: [ADR-004, ADR-007, ADR-013]
domain_context_anchors: [GLOSSARY.md, .planning/architecture/CODEBASE-DESIGN-E4.md]
dependencies: [E44-02]
write_lease: [src/surfaces/opencode.ts, src/surfaces/lib/opencode/hooks.ts, src/surfaces/lib/opencode/orientation.ts, test/opencode-surface.test.ts, test/boundaries.test.ts]
file_surface: [src/surfaces/opencode.ts, src/surfaces/lib/opencode/hooks.ts, src/surfaces/lib/opencode/orientation.ts, test/opencode-surface.test.ts, test/boundaries.test.ts]
code_anchors: [src/surfaces/opencode.ts, src/surfaces/lib/opencode/hooks.ts, src/surfaces/lib/opencode/orientation.ts]
test_anchors: [test/opencode-surface.test.ts, test/boundaries.test.ts]
proves: "bun test test/opencode-surface.test.ts test/boundaries.test.ts && bun run build && bun run lint:boundaries && bun run typecheck"
validation_grep: "ctx.mcp.transform|ctx.mcp.reload|synthetic|resume: false|hivemind_warmup @ src/surfaces/ test/"
probe_anchors: [.planning/reviews/SPEC-REVIEW-E4.md, .planning/architecture/ADR-013-local-vector-memory-palace-warmup-and-minimal-mcp-surface.md]
tdd: true
github_issue: null
---

# E44-03: `src/surfaces/opencode.ts` `ctx.mcp.transform` + `reload()`, Dual Warm-Up (`instructions.entry.put` + `synthetic` `resume:false`) & Bundle Isolation

## Requirements / user outcome

- **Requirements:** `REQ-E4-09`, `REQ-E4-12` · **Slice:** `E4.4` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-004`, `ADR-007`, `ADR-013`
- **Outcome:** Converge OpenCode V2 onto the exact same 4-tool loopback HTTP MCP server via synchronous **`ctx.mcp.transform`** + async **`ctx.mcp.reload()`** (retiring OpenCode-only `ctx.tool.transform` custom tools per `D-E4-8`, respecting existing user `hivemind` config, using a narrow `RemoteConfig` shape assertion compatible with `surfaces-opencode-type-only`, starting daemon non-blockingly and reloading on ready/rotation), detect `main` vs `subagent` via `ctx.session.get` (`parentID` + `agent`), push cache-safe `L0/L1` warm-up via `ctx.session.instructions?.entry?.put` (`2.4.4`) with `ctx.session.synthetic` fallback (`resume: false`, once-per-`(sessionID, stage, warmUpFingerprint)` dedup, `metadata: { source: "hivemind_warmup" }`), and lock `test/boundaries.test.ts` so `dist/session-archive.ts` excludes `onnxruntime-node` and `@huggingface/tokenizers`.

## Scope / non-goals

- **Included:**
  - `src/surfaces/opencode.ts` + `src/surfaces/lib/opencode/{hooks,orientation}.ts`: `ctx.mcp.transform` + `ctx.mcp.reload()`, async `ensureDaemonRunning()` + offline fail-soft, `main` vs `subagent` warm-up detection, `instructions.entry.put` + `ctx.session.synthetic({ resume: false, metadata: { source: "hivemind_warmup" } })` fallback, `STEWARD_OWNED_PROVIDERS` + `shouldYieldCompaction` + zero `event.messages`/`system[0]` mutation.
  - `test/{opencode-surface,boundaries}.test.ts`: behavioral tests for `ctx.mcp.transform`, `ctx.session.synthetic` (`resume: false`, dedup, metadata tag), zero KV mutation, and `dist/session-archive.ts` exclusion of `onnxruntime-node`/`@huggingface/tokenizers`/`@huggingface/transformers`.
- **Excluded (non-goals):** Sibling `../hivemind-steward-oc-devin-dev` edits (`D5` untouched).

## Blocked by

- `E44-02`

## Owner / write set

- **Owner role:** `executor`
- **Write lease:** `src/surfaces/{opencode.ts,lib/opencode/{hooks,orientation}.ts}`, `test/{opencode-surface,boundaries}.test.ts` *(disjoint from `E44-04`)*

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/opencode-surface.test.ts test/boundaries.test.ts && bun run build && bun run lint:boundaries && bun run typecheck`
- **Failing direction (RED):** Fails if `opencode.ts` still registers duplicate `ctx.tool.transform` custom tools, if `ctx.mcp.transform` blocks synchronously on daemon startup or overwrites user `editor.get("hivemind")`, if `ctx.session.synthetic` omits `resume: false` or `metadata.source`, if `event.messages`/`system[0]` mutates, or if `dist/session-archive.ts` bundles `onnxruntime-node`/`@huggingface/tokenizers`.
- [x] `REQ-E4-09`: `ctx.mcp.transform` + `ctx.mcp.reload()` wires the 4-tool loopback HTTP MCP cleanly with zero `ctx.tool.transform` divergence and offline fail-soft.
- [x] `REQ-E4-09`: `ctx.session.synthetic` fallback passes `resume: false`, deduplicates per `(sessionID, stage, warmUpFingerprint)`, and attaches `metadata: { source: "hivemind_warmup" }`.
- [x] `REQ-E4-12`: `dist/session-archive.ts` builds with `0` `onnxruntime-node`/`@huggingface/tokenizers`/`bun:sqlite`/`daemon` leaks.
- [x] Verification: `bun test test/opencode-surface.test.ts test/boundaries.test.ts && bun run build && bun run lint:boundaries && bun run typecheck` exits `0`.

## Runtime / UAT

- **Real journey:** Eliminates OpenCode-vs-external MCP tool divergence and preserves 96%+ KV prompt prefix cache (`S14`).
- **Gate status:** `engineering_verified`.
