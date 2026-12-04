<!-- agents-md: class=subsystem -->
# src/viewports — Valve, Continuity, Incremental FTS5 & 3-Way RRF Recall

**Generated:** 2026-12-04

## OVERVIEW
Context-valve, compaction-continuity, incremental FTS5, `< 25 ms` 3-way RRF `recall`, and implementor-brief subsystem exposed via [`index.ts`](./index.ts). All legacy monoliths (`valve.ts`, `continuity.ts`, `semantic-digest.ts`) are decomposed into `< 600` LOC deep modules with `< 150` LOC compatibility barrels.

## MEMBER CATALOG
| Member | Source File | Responsibility |
|---|---|---|
| Working-set valve & hook | `valve-state.ts`, `context-hook.ts`, `blob-resolver.ts` | Steward-scoped `< 2 ms` `context` hook, byte-identical `system[0]`, `@L<n>:C<offset>` `resolveBlob` |
| Continuity & compaction | `compaction-packet.ts`, `continuity-queries.ts`, `provenance-view.ts`, `continuity.ts` | Read-only `< 1,200`-tok compaction packets, child-preserving resolution, `BEGIN IMMEDIATE` provenance |
| Incremental FTS5 & RRF | `digest-incremental.ts`, `rrf-recall.ts`, `digest-vibe.ts`, `semantic-digest.ts` | Per-entity FTS5 (`delegation_turn.response_blob` + L1–L3), 3-way RRF (`k = 60`), offline 2-way fallback |
| Implementor brief & barrel | `brief.ts`, `index.ts` | Read-only `buildImplementorViewportBrief` and subsystem facade |

## INVARIANTS
- **Read-Only Queries & Contained Blobs:** `compaction-packet.ts`, `continuity-queries.ts`, `rrf-recall.ts`, `digest-vibe.ts`, and `brief.ts` open SQLite strictly `{ readonly: true }` with zero DB creation; blob and transcript reads enforce hex/root containment inside `.session-archive/`.
- **No Unscoped Rebuilds or Child Collapse:** Incremental FTS5 never runs unscoped `DELETE` rebuilds or hardcoded bug-string regexes; `rrf-recall.ts` addresses child sessions directly without root collapse and fails closed on `scope: "session"` without `sessionId`.

## COMMANDS
```sh
bun test test/continuity.test.ts test/compaction-continuity.test.ts test/semantic-digest.test.ts test/rrf-recall.test.ts test/brief.test.ts
```
