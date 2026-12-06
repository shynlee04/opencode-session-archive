---
kind: ticket
id: E44-01
uri: hm://coding-projects/hivemind-substrate/tickets/E44-01
phase: vector-memory-palace-warmup-mcp-and-skills
title: "src/core/ & src/store/ Relevance-Gated 4-Signal Palace Ranker, 4-Tool MCP Schemas, vectors.sqlite Exact Int8Array Scan & 00-WARMUP.md"
status: done
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [E4.4]
requirements: [REQ-E4-08, REQ-E4-09, REQ-E4-12]
spec_requirements: [REQ-E4-08, REQ-E4-09, REQ-E4-12]
adr_anchors: [ADR-013]
domain_context_anchors: [GLOSSARY.md, .planning/architecture/CODEBASE-DESIGN-E4.md]
dependencies: [E43-05]
write_lease: [src/core/index.ts, src/core/lib/palace-ranker.ts, src/core/lib/mcp-schemas.ts, src/store/index.ts, src/store/readonly.ts, src/store/lib/vectors.ts, src/store/lib/fts.ts, src/store/lib/views.ts, src/store/lib/rebuild.ts, test/core.test.ts, test/store.test.ts]
file_surface: [src/core/index.ts, src/core/lib/palace-ranker.ts, src/core/lib/mcp-schemas.ts, src/store/index.ts, src/store/readonly.ts, src/store/lib/vectors.ts, src/store/lib/fts.ts, src/store/lib/views.ts, src/store/lib/rebuild.ts, test/core.test.ts, test/store.test.ts]
code_anchors: [src/core/lib/palace-ranker.ts, src/core/lib/mcp-schemas.ts, src/store/lib/vectors.ts, src/store/lib/views.ts]
test_anchors: [test/core.test.ts, test/store.test.ts]
proves: "bun test test/core.test.ts test/store.test.ts && bun run lint:boundaries && bun run typecheck"
validation_grep: "fusePalaceHybridScores|quantizeNormalizedVectorInt8|searchVectorPalaceExact|hivemind_search @ src/core/ src/store/ test/"
probe_anchors: [.planning/research/RF-SUB-12-bun-onnx-embedder-spike.md, .planning/architecture/CODEBASE-DESIGN-E4.md]
tdd: true
github_issue: null
---

# E44-01: `src/core/` & `src/store/` Relevance-Gated 4-Signal Palace Ranker, 4-Tool MCP Schemas, `vectors.sqlite` Exact `Int8Array` Scan & `00-WARMUP.md`

## Requirements / user outcome

- **Requirements:** `REQ-E4-08`, `REQ-E4-09`, `REQ-E4-12` · **Slice:** `E4.4` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-013`
- **Outcome:** Implement the pure browser-safe 4-signal relevance-gated RRF ranker (`fusePalaceHybridScores`, enforcing `theta_vec = 0.25` / `bm25 > 0` / `trigramSim >= theta_tri` before RRF so zero-relevance `graphHop = 1` active-wing nodes NEVER outrank exact cross-wing Tunnel hits, and downranking `CONTRADICTS_CODE`/`SUPERSEDED` unless `include_history: true`), consolidate `MCP_TOOL_DEFINITIONS` strictly to **`4` tools** (`hivemind_orient`, `hivemind_search`, `hivemind_traverse` folding `impact`, `hivemind_record`), and implement `quantizeNormalizedVectorInt8`, `searchVectorPalaceExact` (`< 10 ms` Wing / `< 10 MB` for 10 repos), fingerprinted `memory_chunk` enqueueing, and `00-WARMUP.md` projection in `src/store/`.

## Scope / non-goals

- **Included:**
  - `src/core/lib/palace-ranker.ts`: relevance-gated 4-signal RRF (`vec/trigram 1.0 + bm25 1.0 + graph/tunnel 0.35` * `validity_grounding_weight`), char/identifier trigram sparse fallback, and `theta_vec = 0.25` constant.
  - `src/core/lib/mcp-schemas.ts`: strict `4`-tool `MCP_TOOL_DEFINITIONS` (`hivemind_orient` w/ `mode: "main"|"subagent"`, `hivemind_search`, `hivemind_traverse` w/ `mode: "impact"|"lineage"|"artifacts"|"loops"|"tunnels"`, `hivemind_record`).
  - `src/store/lib/vectors.ts` + `src/store/{index.ts,readonly.ts,lib/{fts,views,rebuild}.ts}`: `quantizeNormalizedVectorInt8`, `searchVectorPalaceExact` (`Int8Array` cosine over palace-scoped BLOBs + top-K drawer join from `control-plane.sqlite`), `memory_chunk` `content_fingerprint` queue, and `00-WARMUP.md` atomic writer.
- **Excluded (non-goals):** `LocalEmbedder` ONNX/Ollama runtime (`E44-02`).

## Blocked by

- `E43-05`

## Owner / write set

- **Owner role:** `executor`
- **Write lease:** `src/core/{index.ts,lib/{palace-ranker,mcp-schemas}.ts}`, `src/store/{index.ts,readonly.ts,lib/{vectors,fts,views,rebuild}.ts}`, `test/{core,store}.test.ts`

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/core.test.ts test/store.test.ts && bun run lint:boundaries && bun run typecheck`
- **Failing direction (RED):** Fails if `MCP_TOOL_DEFINITIONS.length !== 4`, if `hivemind_impact` remains a separate MCP tool, if a zero-relevance `graphHop = 1` neighbor outranks an exact cross-wing Tunnel hit, if `searchVectorPalaceExact` exceeds `10 ms` warm on `2,500`-chunk Wing or `30 ms` cold on `20,000`-chunk 10-repo, or if `vectors.sqlite` duplicates prose.
- [x] `REQ-E4-08`: `vectors.sqlite` exact `Int8Array` scan (`20,000` chunks / `10` repos) meets `< 10 MB` disk and `< 10 ms` Wing / `< 30 ms` 10-repo latencies with `0` `setCustomSQLite()` calls; negative-proof RRF test passes.
- [x] `REQ-E4-09`: `MCP_TOOL_DEFINITIONS.length === 4` with zero `eager: true` / `alwaysLoad`.
- [x] Verification: `bun test test/core.test.ts test/store.test.ts && bun run lint:boundaries && bun run typecheck` exits `0`.

## Runtime / UAT

- **Real journey:** Delivers `< 10 ms` palace-scoped vector search and eliminates MCP tool sprawl (`D-E4-7`, `D-E4-8`).
- **Gate status:** `engineering_verified`.
