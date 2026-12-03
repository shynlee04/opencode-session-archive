<!-- agents-md: class=subsystem -->
# src/honeycomb — Codebase Structural Graph & Co-Change Engine

**Generated:** 2026-12-04

## OVERVIEW
Pure-Bun Tier-0 structural intelligence subsystem exposing AST symbol skeletonization, `Float64Array` PageRank centrality, and `git log` temporal co-change coupling via [`index.ts`](./index.ts). Domain terms are governed by root [`GLOSSARY.md`](../../GLOSSARY.md); target E2 decomposition lives in [`STRUCTURE.md`](../../STRUCTURE.md).

## MEMBER CATALOG
| Member | Source File | Responsibility |
|---|---|---|
| Barrel exports | `src/honeycomb/index.ts` | Public facade for skeleton, PageRank, and co-change queries |
| AST skeletonizer | `src/honeycomb/ast-skeleton.ts` | Depth-2 closure-factory `Bun.Transpiler` skeletonizer and JIT footer builder |
| PageRank RepoMap | `src/honeycomb/pagerank.ts` | Pure-TS CSR `Float64Array` PageRank solver and bounded RepoMap renderer |
| Temporal co-change | `src/honeycomb/cochange.ts` | Incremental `git log` co-change miner surfacing hidden couplings |

## INVARIANTS & ACCEPTED DEBT
- **Agent-Only Persona Rule:** All PageRank, AST symbol outline, and coupling outputs belong exclusively to agent-facing tools (`substrate.intel`), never human TUI views.
- **Zero Native Addons in Plugin Path:** Keep this subtree pure Bun (`bun:sqlite`, `Bun.Transpiler`, `node:*`); native multi-language analyzers live in the E2.5 daemon.
- **Tracked Debt (`CTL0-04`, `CTL3-01`):** `src/honeycomb/ast-skeleton.ts` exceeds the module size ceiling and will split into analyzer-contract, ts-bun-analyzer, and skeleton-renderer modules while removing `src/`-only default filters for three-sector parity.

## COMMANDS
```sh
bun test test/ast-skeleton.test.ts test/pagerank-cochange.test.ts
```
