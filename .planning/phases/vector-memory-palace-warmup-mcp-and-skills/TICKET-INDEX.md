---
id: TICKET-INDEX-E44
kind: ticket-index
uri: hm://coding-projects/hivemind-substrate/phases/vector-memory-palace-warmup-mcp-and-skills/TICKET-INDEX
title: "Ticket Index: Phase E4.4 — vector-memory-palace-warmup-mcp-and-skills"
status: planned
phase: vector-memory-palace-warmup-mcp-and-skills
date: 2026-12-06
---

# Ticket Index: Phase E4.4 — `vector-memory-palace-warmup-mcp-and-skills`

- **Spec:** [`.planning/SPEC.md`](../../SPEC.md) (`SPEC-E4-01`: `REQ-E4-08`, `REQ-E4-09`, `REQ-E4-12`)
- **Spike Evidence:** [`RF-SUB-12`](../../research/RF-SUB-12-bun-onnx-embedder-spike.md) (`D-E4-7` `GO`)
- **ADRs:** [`ADR-012`](../../architecture/ADR-012-living-artifact-skills-nested-loops-and-ecosystem-laws.md), [`ADR-013`](../../architecture/ADR-013-local-vector-memory-palace-warmup-and-minimal-mcp-surface.md)

## Dependency Graph & Frontier

```mermaid
graph TD
  E4401["E44-01: Core 4-Signal Palace Ranker, 4-Tool MCP Schemas & Store Int8Array Scan + 00-WARMUP.md (REQ-E4-08, REQ-E4-09, REQ-E4-12)"]
  E4402["E44-02: Daemon LocalEmbedder (onnxruntime-node CPU + tokenizers / Ollama / Fallback), Dual Tunnels, WarmupCrafter & 4-Tool HTTP MCP (REQ-E4-08, REQ-E4-09, REQ-E4-12)"]
  E4403["E44-03: OpenCode Surface ctx.mcp.transform + ctx.mcp.reload(), Dual Warm-Up (instructions.entry.put + synthetic resume:false) & Bundle Isolation (REQ-E4-09, REQ-E4-12)"]
  E4404["E44-04: CLI (search, warmup, models prefetch) + 4-Skill .agents/skills/** Pack + Full E4.4 Doctor & Journey J4 Proof (REQ-E4-08, REQ-E4-09, REQ-E4-12)"]
  E4401 --> E4402
  E4402 --> E4403
  E4402 --> E4404
```

*Parallel Execution Note:* `E44-03` (`src/surfaces/opencode.ts` + `lib/opencode/`) and `E44-04` (`src/cli/` + `skills/`) have strictly disjoint `write_lease`s and run in parallel after `E44-02`.

| ID | Title | Requirements | Depends on | Write Lease | Automated Check | Status |
|---|---|---|---|---|---|---|
| [`E44-01`](./tickets/E44-01-core-palace-ranker-4tool-schemas-and-store-int8-scan.md) | `src/core/` & `src/store/` Relevance-Gated 4-Signal Palace Ranker, 4-Tool MCP Schemas, `vectors.sqlite` Exact `Int8Array` Scan & `00-WARMUP.md` | `REQ-E4-08`, `REQ-E4-09`, `REQ-E4-12` | `E43-05` | `src/core/{index.ts,lib/{palace-ranker,mcp-schemas}.ts}`, `src/store/{index.ts,readonly.ts,lib/{vectors,fts,views,rebuild}.ts}`, `test/{core,store}.test.ts` | `bun test test/core.test.ts test/store.test.ts && bun run lint:boundaries && bun run typecheck` | `todo` |
| [`E44-02`](./tickets/E44-02-daemon-local-embedder-tunnels-warmup-and-4tool-mcp.md) | `src/daemon/` `LocalEmbedder` (`onnxruntime-node` CPU + `@huggingface/tokenizers`), Dual `Tunnel`s, `SessionWarmupCrafter` & Strict 4-Tool HTTP MCP | `REQ-E4-08`, `REQ-E4-09`, `REQ-E4-12` | `E44-01` | `src/daemon/{index.ts,client.ts,lib/{embedder,tunnels,warmup,mcp-server,http-router,poller,record-ops}.ts}`, `package.json`, `test/daemon-e3.test.ts` | `bun test test/daemon-e3.test.ts && bun run lint:boundaries && bun run typecheck` | `todo` |
| [`E44-03`](./tickets/E44-03-opencode-surface-mcp-transform-synthetic-warmup-and-bundle.md) | `src/surfaces/opencode.ts` `ctx.mcp.transform` + `reload()`, Dual Warm-Up (`instructions.entry.put` + `synthetic` `resume:false`) & `dist/session-archive.ts` Isolation | `REQ-E4-09`, `REQ-E4-12` | `E44-02` | `src/surfaces/{opencode.ts,lib/opencode/{hooks,orientation}.ts}`, `test/{opencode-surface,boundaries}.test.ts` | `bun test test/opencode-surface.test.ts test/boundaries.test.ts && bun run build && bun run lint:boundaries && bun run typecheck` | `todo` |
| [`E44-04`](./tickets/E44-04-cli-search-warmup-4skill-pack-and-j4-gate.md) | `src/cli/` (`search`, `warmup`, `models prefetch`), 4-Skill `.agents/skills/**` Pack, Full `E4.4` Doctor & `J4` Proof | `REQ-E4-08`, `REQ-E4-09`, `REQ-E4-12` | `E44-02` | `src/cli/{index.ts,lib/{commands-query,commands-record,commands-init,mcp-stdio,setup,parse,render}.ts}`, `skills/hivemind-{workflow-init,project-init,breakdown-and-spec,loop-and-memory}/SKILL.md`, `test/e2e-control-plane.test.ts` | `bun run prepublishOnly` | `todo` |
