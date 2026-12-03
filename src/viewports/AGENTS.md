<!-- agents-md: class=subsystem -->
# src/viewports — Continuity, Semantic Digest & Implementor Briefs

**Generated:** 2026-12-04

## OVERVIEW
Read-side synthesis subsystem producing bounded compaction continuation packets, provenance staleness views, semantic session digests, and cross-harness implementor briefs via [`index.ts`](./index.ts). Domain definitions live in root [`GLOSSARY.md`](../../GLOSSARY.md); E2 target splits live in [`STRUCTURE.md`](../../STRUCTURE.md).

## MEMBER CATALOG
| Member | Source File | Responsibility |
|---|---|---|
| Barrel exports | `src/viewports/index.ts` | Public exports for continuity, digest, and brief helpers |
| Continuity & compaction | `src/viewports/continuity.ts` | Provenance staleness reconciliation, default session resolution, and compaction packets |
| Semantic digest & FTS5 | `src/viewports/semantic-digest.ts` | Intent pivot classification, session digests, and FTS5 retrieval |
| Implementor brief | `src/viewports/brief.ts` | Pure `buildImplementorViewportBrief` helper for cross-harness child delegation |

## INVARIANTS & ACCEPTED DEBT
- **Read-Only Discipline:** Viewports must query `.session-archive/index.sqlite` read-only without triggering synchronous host syncs or full FTS rebuilds.
- **Token Budgets:** Compaction continuation packets remain under 1,200 tokens; `resolve` enforces hard `maxTokens` caps.
- **Tracked Debt (`CTL0-05`, `CTL2-02`, `CTL5-02`):** `src/viewports/continuity.ts` and `src/viewports/semantic-digest.ts` exceed the module size ceiling; upcoming tickets split them into compaction-packet, continuity-queries, provenance-view, digest-incremental, and 3-way RRF recall modules while retiring full `DELETE` FTS rebuilds and hardcoded regex extractors.

## COMMANDS
```sh
bun test test/continuity.test.ts test/compaction-continuity.test.ts test/semantic-digest.test.ts test/brief.test.ts
```
