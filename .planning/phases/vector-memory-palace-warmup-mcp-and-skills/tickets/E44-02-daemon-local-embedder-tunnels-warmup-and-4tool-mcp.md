---
kind: ticket
id: E44-02
uri: hm://coding-projects/hivemind-substrate/tickets/E44-02
phase: vector-memory-palace-warmup-mcp-and-skills
title: "src/daemon/ LocalEmbedder (onnxruntime-node CPU + @huggingface/tokenizers), Dual Tunnels, SessionWarmupCrafter & 4-Tool HTTP MCP"
status: done
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [E4.4]
requirements: [REQ-E4-08, REQ-E4-09, REQ-E4-12]
spec_requirements: [REQ-E4-08, REQ-E4-09, REQ-E4-12]
adr_anchors: [ADR-013]
domain_context_anchors: [GLOSSARY.md, .planning/architecture/CODEBASE-DESIGN-E4.md]
dependencies: [E44-01]
write_lease: [src/daemon/index.ts, src/daemon/client.ts, src/daemon/lib/embedder.ts, src/daemon/lib/tunnels.ts, src/daemon/lib/warmup.ts, src/daemon/lib/mcp-server.ts, src/daemon/lib/http-router.ts, src/daemon/lib/poller.ts, src/daemon/lib/record-ops.ts, package.json, test/daemon-e3.test.ts]
file_surface: [src/daemon/index.ts, src/daemon/client.ts, src/daemon/lib/embedder.ts, src/daemon/lib/tunnels.ts, src/daemon/lib/warmup.ts, src/daemon/lib/mcp-server.ts, src/daemon/lib/http-router.ts, src/daemon/lib/poller.ts, src/daemon/lib/record-ops.ts, package.json, test/daemon-e3.test.ts]
code_anchors: [src/daemon/lib/embedder.ts, src/daemon/lib/tunnels.ts, src/daemon/lib/warmup.ts, src/daemon/lib/mcp-server.ts, src/daemon/client.ts]
test_anchors: [test/daemon-e3.test.ts]
proves: "bun test test/daemon-e3.test.ts && bun run lint:boundaries && bun run typecheck"
validation_grep: "LocalEmbedder|onnxruntime-node|craftSessionWarmup|tunnel_structural|tunnel_similar|hivemind_search @ src/daemon/ package.json test/daemon-e3.test.ts"
probe_anchors: [.planning/research/RF-SUB-12-bun-onnx-embedder-spike.md, .planning/reviews/SPEC-REVIEW-E4.md]
tdd: true
github_issue: null
---

# E44-02: `src/daemon/` `LocalEmbedder` (`onnxruntime-node` CPU + `@huggingface/tokenizers`), Dual `Tunnel`s, `SessionWarmupCrafter` & 4-Tool HTTP MCP

## Requirements / user outcome

- **Requirements:** `REQ-E4-08`, `REQ-E4-09`, `REQ-E4-12` · **Slice:** `E4.4` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-013`
- **Outcome:** Implement the daemon's `LocalEmbedder` (`D-E4-7` `GO`: lazy/optional `onnxruntime-node` `device: "cpu"` + `@huggingface/tokenizers` over cached `Xenova/all-MiniLM-L6-v2` `q8`, zero `511 MB` `@huggingface/transformers` hard dep, `numThreads: 1` WASM fallback with local `wasmPaths`, Ollama endpoint, and Tier-2 offline FTS5+trigram fallback), daemon cron sequential batching (`1..8` with `setTimeout` yields), Dual `Tunnel` Builder (`tunnel_structural` + `tunnel_similar` cosine `>= 0.78`), Dual Main (`<= 500` tok) / Subagent (`<= 450` tok) `craftSessionWarmup`, and the strict `4`-tool HTTP MCP + `/api/search` + `/api/warmup` endpoints.

## Scope / non-goals

- **Included:**
  - `package.json`: declare `onnxruntime-node` + `@huggingface/tokenizers` as `optionalDependencies` (or lazy runtime loader under `~/.hivemind/runtime/`) — NEVER adding `@huggingface/transformers` (`511 MB` bloat).
  - `src/daemon/lib/embedder.ts`: `LocalEmbedder` (`HIVEMIND_EMBEDDER=onnx|ollama|none`), `device: "cpu"` (never `coreml`), `numThreads: 1` if WASM fallback, graceful Tier-2 offline degradation (`S13`), and daemon cron `1..8` sequential batching with `setTimeout` yields.
  - `src/daemon/lib/tunnels.ts`: mine `tunnel_structural` (offline contract/error/slug/cross-repo matches) and `tunnel_similar` (`cos >= 0.78`) into `ecosystem_edge` (`is_tunnel = 1`).
  - `src/daemon/lib/warmup.ts`: `craftSessionWarmup` (`mode: "main"` `<= 500` tok with relevant session IDs, jump paths & suggested next action; `mode: "subagent"` `<= 450` tok with owning module contracts, covering tests, nested `AGENTS.md`/`GLOSSARY.md`, matched artifacts/`DEBUG.md`, pitfalls, `DO NOT RE-PROPOSE`, and overlapping sibling `DeliverableCard` IDs).
  - `src/daemon/{index.ts,client.ts,lib/{mcp-server,http-router,poller,record-ops}.ts}`: serve strict `4` MCP tools (`hivemind_orient`, `hivemind_search`, `hivemind_traverse`, `hivemind_record`) + typed client methods (`search`, `warmup`, `traverse`).
- **Excluded (non-goals):** OpenCode plugin hooks (`E44-03`) or CLI/skills (`E44-04`).

## Blocked by

- `E44-01`

## Owner / write set

- **Owner role:** `executor`
- **Write lease:** `src/daemon/{index.ts,client.ts,lib/{embedder,tunnels,warmup,mcp-server,http-router,poller,record-ops}.ts}`, `package.json`, `test/daemon-e3.test.ts`

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/daemon-e3.test.ts && bun run lint:boundaries && bun run typecheck`
- **Failing direction (RED):** Fails if `@huggingface/transformers` is added to `package.json`, if `device: "coreml"` or `numThreads: 4` is used, if offline `LocalEmbedder` throws instead of degrading cleanly to Tier-2 FTS5+trigram+`tunnel_structural`, if `craftSessionWarmup` exceeds `500` tok (`main`) / `450` tok (`subagent`), or if MCP exposes `!= 4` tools.
- [x] `REQ-E4-08`: Offline `LocalEmbedder` (`S13`) degrades seamlessly to Tier-2 RRF + `tunnel_structural`, while mock/real embedder backfills `vectors.sqlite` and discovers `tunnel_similar` (`cos >= 0.78`).
- [x] `REQ-E4-09`: `craftSessionWarmup` obeys strict `<= 500` / `<= 450` token caps with exact session/deliverable IDs, and `/mcp` serves strictly `4` tools (`< 20 ms` p95).
- [x] Verification: `bun test test/daemon-e3.test.ts && bun run lint:boundaries && bun run typecheck` exits `0`.

## Runtime / UAT

- **Real journey:** Powers `< 15 ms` local NL vector search, cross-repo Tunnels, and laser-scoped Main & Subagent warm-ups (`J2`, `J4`, `S13`).
- **Gate status:** `engineering_verified`.
