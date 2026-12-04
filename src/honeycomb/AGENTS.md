<!-- agents-md: class=subsystem -->
# src/honeycomb — L1 Structural Graph, WAL Storage & Agent Intelligence

**Generated:** 2026-12-04

## OVERVIEW
Pure-Bun Tier-0 structural intelligence, SQLite WAL schema/outbox owner, and agent-only `substrate.intel` query engine exposed via [`index.ts`](./index.ts). Domain terms live in [`GLOSSARY.md`](../../GLOSSARY.md); module map lives in [`STRUCTURE.md`](../../STRUCTURE.md).

## MEMBER CATALOG
| Member | Source File | Responsibility |
|---|---|---|
| Schema & WAL repos | `schema-ddl.ts`, `outbox-repo.ts`, `watermark-repo.ts` | 15-table E2 DDL, `BEGIN IMMEDIATE`, atomic `.writer.lock`, coalesced outbox, watermarks |
| Analyzer & skeletons | `analyzer-contract.ts`, `ts-bun-analyzer.ts`, `skeleton-renderer.ts`, `ast-skeleton.ts` | Tier-0 `CodeLanguageAnalyzer` (`Bun.Transpiler`), 3-sector parity, compact skeletons (81-LOC barrel) |
| Agent `intel.*` | `intel-queries.ts`, `intel-drift.ts` | Strictly read-only `overview`, ranked `impact`, behavioral MinHash `similar`, and Blueprint §5 `drift` |
| Graph & co-change | `pagerank.ts`, `cochange.ts`, `index.ts` | CSR `Float64Array` PageRank RepoMap and 3-sector `git log` temporal co-change miner |

## INVARIANTS
- **Agent-Only Persona Rule:** All PageRank, AST symbol outline, similarity, and coupling outputs route exclusively to agent tools (`substrate.intel`), never human TUI views.
- **Zero Native Addons in Plugin Path:** Keep `src/honeycomb/` 100% pure Bun (`bun:sqlite`, `Bun.Transpiler`, `node:*`); optional native Tier-1/2 analyzers live in `src/daemon/native-engines.ts`.
- **Single-Writer WAL & Read-Only Queries:** All writes use `runImmediateTransaction` (`BEGIN IMMEDIATE`); `intel-queries.ts` and `intel-drift.ts` stay strictly `{ readonly: true }`.

## COMMANDS
```sh
bun test test/ast-skeleton.test.ts test/pagerank-cochange.test.ts test/outbox-wal.test.ts test/intel-tools.test.ts
```
