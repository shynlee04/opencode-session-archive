---
id: TICKET-INDEX-E32
kind: ticket-index
uri: hm://coding-projects/hivemind-substrate/phases/cross-harness-observers-mcp-and-receipts/TICKET-INDEX
title: "Ticket Index: Phase E3.2 — cross-harness-observers-mcp-and-receipts"
status: engineering_verified
phase: cross-harness-observers-mcp-and-receipts
date: 2026-12-06
---

# Ticket Index: Phase E3.2 — `cross-harness-observers-mcp-and-receipts`

- **Spec:** [`.planning/SPEC.md`](../../SPEC.md) (`SPEC-E3-01`: `REQ-E3-05`, `REQ-E3-06`, `REQ-E3-07`, `REQ-E3-08`, `REQ-E3-09`, `REQ-E3-12`; `VS-2`, `VS-3`)
- **Blueprint:** [`CONTROL-PLANE-BLUEPRINT.md`](../../architecture/CONTROL-PLANE-BLUEPRINT.md)
- **Independent Review:** [`SPEC-REVIEW-E3.md`](../../reviews/SPEC-REVIEW-E3.md) (`PASS`)
- **ADRs:** [`ADR-004`](../../architecture/ADR-004-hybrid-daemon-and-steward-coplugin-boundary.md), [`ADR-005`](../../architecture/ADR-005-acp-registry-hybrid-and-tiered-harness-rollout.md), [`ADR-007`](../../architecture/ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md), [`ADR-008`](../../architecture/ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md)

## Dependency Graph & Frontier

```mermaid
graph TD
  E3201["E32-01: src/observers/ Adaptive Read-Only Opener, OpenCode/Antigravity/T3/Tier-2 Observers & Hybrid ACP Registry (REQ-E3-05, REQ-E3-06, REQ-E3-09)"]
  E3102 --> E3201
  E3103 --> E3201
  E3202["E32-02: src/daemon/ Single-Instance Loopback HTTP, /mcp (4 Tools), /api/*, /hooks/*, SSE & client.ts (REQ-E3-07, REQ-E3-08)"]
  E3104 --> E3202
  E3201 --> E3202
  E3203["E32-03: src/surfaces/opencode.ts Cache-Safe Plugin + src/cli/ Wave 2 Commands & Daemon-Client Routing (REQ-E3-08, REQ-E3-09, REQ-E3-12)"]
  E3105 --> E3203
  E3202 --> E3203
  E3204["E32-04: Wave 2 Cutover (index.ts, scripts/build.ts, package.json, .dependency-cruiser.cjs W2) & Hard-Delete 12 Legacy Backend Dirs/Files + 25 Tests (REQ-E3-05, REQ-E3-08, REQ-E3-12)"]
  E3203 --> E3204
```

| ID | Title | Requirements | Depends on | Write Lease | Automated Check | Status |
|---|---|---|---|---|---|---|
| [`E32-01`](./tickets/E32-01-observers-adaptive-readonly-harnesses-and-acp-registry.md) | `src/observers/` Adaptive Read-Only Opener, OpenCode/Antigravity/T3/Tier-2 Observers & Hybrid ACP Registry | `REQ-E3-05`, `REQ-E3-06`, `REQ-E3-09` | `E31-02`, `E31-03` | `src/observers/index.ts`, `src/observers/lib/{readonly-sqlite,adapter-shared,opencode-db,antigravity-db,antigravity-checkpoint,t3code-db,tier2-hooks,acp-registry,dialect-router}.ts`, `test/observers.test.ts` | `bun test test/observers.test.ts && bun run typecheck` | `engineering_verified` |
| [`E32-02`](./tickets/E32-02-daemon-loopback-http-mcp-4tools-api-hooks-sse-and-client.md) | `src/daemon/` Single-Instance Loopback HTTP, `/mcp` (4 Tools), `/api/*`, `/hooks/*`, SSE & `client.ts` | `REQ-E3-07`, `REQ-E3-08` | `E31-04`, `E32-01` | `src/daemon/index.ts`, `src/daemon/client.ts`, `src/daemon/lib/{lock,auth,http-router,mcp-server,sse,poller,lifecycle}.ts`, `test/daemon-e3.test.ts` | `bun test test/daemon-e3.test.ts && bun run typecheck` | `engineering_verified` |
| [`E32-03`](./tickets/E32-03-opencode-cache-safe-surface-and-cli-wave2-daemon-routing.md) | `src/surfaces/opencode.ts` Cache-Safe Plugin + `src/cli/` Wave 2 Commands (`mcp-stdio`, `daemon`, `hook`, `setup`) & Daemon-Client Routing | `REQ-E3-08`, `REQ-E3-09`, `REQ-E3-12` | `E31-05`, `E32-02` | `src/surfaces/opencode.ts`, `src/surfaces/lib/opencode/{hooks,orientation}.ts`, `src/cli/index.ts`, `src/cli/lib/{commands-daemon,mcp-stdio,setup}.ts`, +1 more | `bun test test/opencode-surface.test.ts && bun run typecheck` | `engineering_verified` |
| [`E32-04`](./tickets/E32-04-wave2-cutover-and-hard-delete-legacy-backend.md) | Wave 2 Cutover (`index.ts`, `scripts/build.ts`, `package.json`, `.dependency-cruiser.cjs` W2) & Mass Hard-Delete of 12 Legacy Backend Dirs/Files + Backend-Coupled Tests | `REQ-E3-05`, `REQ-E3-08`, `REQ-E3-12` | `E32-03` | `index.ts`, `scripts/build.ts`, `package.json`, `.dependency-cruiser.cjs`, `test/{helpers,boundaries,acp-registry,realdb,tier2-adapters}.test.ts`, +12 backend dirs/25 tests deleted | `bun run typecheck && bun run lint:boundaries && bun run build && bun run test && ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts && node scripts/local-build.mjs list` | `engineering_verified` |
