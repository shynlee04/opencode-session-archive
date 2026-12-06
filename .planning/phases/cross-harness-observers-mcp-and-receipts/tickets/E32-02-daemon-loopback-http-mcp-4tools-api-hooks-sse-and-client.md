---
kind: ticket
id: E32-02
uri: hm://coding-projects/hivemind-substrate/tickets/E32-02
phase: cross-harness-observers-mcp-and-receipts
title: "src/daemon/ Single-Instance Loopback HTTP, /mcp (4 Tools), /api/*, /hooks/*, SSE & client.ts"
status: engineering_verified
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [VS-2, VS-3]
requirements: [REQ-E3-07, REQ-E3-08]
spec_requirements: [REQ-E3-07, REQ-E3-08]
adr_anchors: [ADR-007, ADR-008]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: [E31-04, E32-01]
write_lease: [src/daemon/index.ts, src/daemon/client.ts, src/daemon/lib/lock.ts, src/daemon/lib/auth.ts, src/daemon/lib/http-router.ts, src/daemon/lib/mcp-server.ts, src/daemon/lib/sse.ts, src/daemon/lib/poller.ts, src/daemon/lib/lifecycle.ts, test/daemon-e3.test.ts]
file_surface: [src/daemon/index.ts, src/daemon/client.ts, src/daemon/lib/lock.ts, src/daemon/lib/auth.ts, src/daemon/lib/http-router.ts, src/daemon/lib/mcp-server.ts, src/daemon/lib/sse.ts, src/daemon/lib/poller.ts, src/daemon/lib/lifecycle.ts, test/daemon-e3.test.ts]
code_anchors: [src/daemon/index.ts, src/daemon/client.ts, src/daemon/lib/lock.ts, src/daemon/lib/auth.ts, src/daemon/lib/http-router.ts, src/daemon/lib/mcp-server.ts, src/daemon/lib/sse.ts, src/daemon/lib/poller.ts, src/daemon/lib/lifecycle.ts]
test_anchors: [test/daemon-e3.test.ts]
proves: "bun test test/daemon-e3.test.ts && bun run typecheck"
validation_grep: "hivemind_orient|hivemind_traverse|hivemind_impact|hivemind_record|alwaysLoad|timingSafeEqual|daemon.lock @ src/daemon/ test/daemon-e3.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW-E3.md, .planning/research/RF-SUB-10-e3-architecture-remediation-and-patterns.md]
tdd: true
github_issue: null
---

# E32-02: `src/daemon/` Single-Instance Loopback HTTP, `/mcp` (4 Tools), `/api/*`, `/hooks/*`, SSE & `client.ts`

## Requirements / user outcome

- **Requirements:** `REQ-E3-07`, `REQ-E3-08` · **Slices:** `VS-2`, `VS-3` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-007`, `ADR-008`
- **Outcome:** Implement the new E3 single-instance daemon (`src/daemon/index.ts` + `lib/*`) and zero-`bun:sqlite` loopback client (`src/daemon/client.ts`): `0600` `daemon.lock`/`daemon.json`/`token` with stale-PID/health reclamation and graceful `SIGTERM`/`SIGINT` WAL `TRUNCATE`, strict `127.0.0.1` bind, `Host` `403` DNS-rebinding guard, `timingSafeEqual` Bearer `401` (rejecting `?token=`, zero wildcard CORS), `/mcp` JSON-RPC 2.0 serving the 4 bounded tools (`hivemind_{orient,traverse,impact,record}` with `_meta: { "antigravity/alwaysLoad": true }`, `< 20 ms` p95 `orient`, cold Git auto-Stage-A `bootstrapped: true`), `/api/*` + `/hooks/*`, Bearer SSE `/events`, `VerificationReceipt` auto-invalidation + `Closeout Receipt Gate` + bounded `LearnedPattern` (`<= 15` files / `<= 400` LOC).

## Scope / non-goals

- **Included:**
  - `src/daemon/index.ts`, `src/daemon/client.ts`, `src/daemon/lib/{lock,auth,http-router,mcp-server,sse,poller,lifecycle}.ts`.
  - `test/daemon-e3.test.ts` testing lock/PID reclamation, `SIGTERM` WAL `TRUNCATE`, `401`/`403`/CORS security, 50x concurrent `hivemind_orient` (`< 20 ms` p95, `<= 600` tok), cold auto-Stage-A vs non-Git `-32602`/`NOT_A_GIT_REPO`, hallucinated `hivemind_record` rejection, `VerificationReceipt` staleness flip + `Closeout Receipt Gate`, bounded `LearnedPattern` auto-synthesis, and `fetch`-based Bearer SSE + `client.ts` isolation.
- **Excluded (non-goals):**
  - Deleting legacy `src/daemon/{adapters/,native-engines.ts,effect-worker.ts,daemon-ctl.ts,mcp.ts,server.ts}` (deferred to `E32-04`; new files are strictly disjoint from legacy E2 daemon files).
  - OpenCode plugin (`src/surfaces/opencode.ts` -> `E32-03`) or Desktop GUI (`E33-01..E33-02`).

## Blocked by

- `E31-04`, `E32-01`

## Owner / write set

- **Owner role:** `executor` (`tdd` red -> green -> refactor)
- **Write lease:** `src/daemon/index.ts`, `src/daemon/client.ts`, `src/daemon/lib/{lock,auth,http-router,mcp-server,sse,poller,lifecycle}.ts`, `test/daemon-e3.test.ts`
- **Shared-write serialization:** Establishes `src/daemon/client.ts` and loopback HTTP/MCP/SSE endpoints before `E32-03` (`opencode.ts` + CLI routing) and `E33-01` (`main-bridge.ts`).

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/daemon-e3.test.ts && bun run typecheck`
- **Failing direction (RED):** Fails if daemon binds non-`127.0.0.1`, accepts bad/missing Bearer token (non-`401`), accepts `?token=` query auth, accepts non-loopback `Host` (non-`403`), emits wildcard CORS, fails stale-PID `daemon.lock`/`daemon.json` reclamation or `SIGTERM` WAL `TRUNCATE`; if `tools/list` omits `_meta: { "antigravity/alwaysLoad": true }` on `hivemind_orient`; if `hivemind_orient` exceeds `600` tok, omits `bootstrapped: true` on cold Git repo, or fails to reject non-Git repo loudly; if `50x` concurrent `hivemind_orient` exceeds `20 ms` p95; if `hivemind_record` commits hallucinated SHAs/paths; if `VerificationReceipt` fails to mark `is_stale = 1` on file edit or `Closeout Receipt Gate` passes stale/tampered receipts; if `LearnedPattern` auto-synthesizes on `> 15` files or `> 400` LOC; or if `src/daemon/client.ts` imports `bun:sqlite`.
- [x] `REQ-E3-08`: Loopback daemon enforces `0600` `daemon.lock`/`daemon.json`/`token`, stale-PID reclamation, `SIGTERM`/`SIGINT` WAL `TRUNCATE`, `127.0.0.1` bind, `Host` `403`, `timingSafeEqual` `401` (rejecting `?token=`), zero wildcard CORS, and bounded `/events` SSE (`20 s` heartbeat, per-subscriber drop/resync).
- [x] `REQ-E3-08`: `/mcp` serves the 4 universal tools (`hivemind_{orient,traverse,impact,record}`) with `_meta: { "antigravity/alwaysLoad": true }` on `hivemind_orient`, deterministic token caps (`<= 600`/`800`/`600`/`300` tok), cold Git auto-Stage-A (`bootstrapped: true`), `< 20 ms` p95 on `50x` concurrent `orient`, and loud `JSON-RPC -32602` errors; `/api/*` & `/hooks/*` expose setup, projects, hub, graph, orient, init, run, handoff, autosplit, and Tier-2 hooks.
- [x] `REQ-E3-07`: `POST /api/projects/:id/run` and `hivemind_record` enforce `O(dirty)` receipt digests, automatic `is_stale = 1` invalidation on file edits/commits, `Closeout Receipt Gate`, and bounded `LearnedPattern` (`<= 15` files, `<= 400` LOC); `src/daemon/client.ts` has zero `bun:sqlite` or `src/daemon/index.ts` imports.
- [x] Verification: `bun test test/daemon-e3.test.ts && bun run typecheck` passes with 0 errors (`5 pass, 0 fail, 122 expect()`; `bun run lint:boundaries` `0` violations across `217` modules / `1216` edges).

## Runtime / UAT

- **Real journey:** Single background `hivemind` daemon coordinates passive Git watches, cross-harness observers, authenticated HTTP MCP, SSE streams, and tamper-evident receipts across multiple projects.
- **Gate status:** `engineering_verified` (Reviewer `E32-02` `PASS`; polish applied for `listMcpTools` port-rotation retry and `payload.run_id` pre-validation).
