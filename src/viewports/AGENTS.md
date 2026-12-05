<!-- agents-md: class=subsystem -->
# src/viewports — Legacy Valve, Continuity, FTS5 & RRF Recall

> **E3 Disposition (`FREEZE -> DELETE W2`):** Frozen against new inbound imports in `E3.1` (`.dependency-cruiser.cjs` 3-Wave Ratchet) and hard-deleted in `E3.2`. Wave 0 (`9995c7d`) already disabled `WorkingSetValve` auto-arming and expanded `STEWARD_OWNED_PROVIDERS` to all 7 Steward providers; extract only cache-safe Steward skip/yield helpers into the thin OpenCode surface in `E3.2`, then delete this directory.

Canonical domain terms: [GLOSSARY.md](../../GLOSSARY.md)

## OVERVIEW
Legacy E2 context-valve, compaction-continuity, incremental FTS5, 3-way RRF `recall`, and implementor-brief subsystem exposed via [`index.ts`](./index.ts). Superseded in `E3.2` by KV-prefix-cache-safe Hop-0 orientation and the 4 universal `hivemind_*` MCP/CLI tools backed by `store` and `daemon`.

## MEMBER CATALOG
| Member | Source File | E3 Salvage / Retirement Status |
|---|---|---|
| Steward skip & yield helpers | `context-hook.ts` | Extract `STEWARD_OWNED_PROVIDERS`, `shouldYieldCompaction`, and async `instructions.entry.put` patterns into the thin OpenCode surface (`E3.2`); retire mid-session `context` mutation |
| Working-set valve & blobs | `valve-state.ts`, `blob-resolver.ts` | Retired under `ADR-007` (`D2`, KV-cache protection); frozen in `E3.1`, hard-deleted in `E3.2` |
| Continuity, FTS5, RRF & brief | `compaction-packet.ts`, `continuity-queries.ts`, `provenance-view.ts`, `continuity.ts`, `digest-incremental.ts`, `digest-vibe.ts`, `rrf-recall.ts`, `semantic-digest.ts`, `brief.ts`, `index.ts` | Superseded by Git-anchored `CompactionEpoch`, `StalenessVerdict`, and `hivemind_traverse`; frozen in `E3.1`, hard-deleted in `E3.2` |

## SUBTREE INVARIANTS (UNTIL WAVE 2 DELETION)
- **Zero KV-Prefix Regression:** Never re-enable `WorkingSetValve` auto-arming by default or reintroduce mid-turn `event.messages` / `event.system[0]` mutation.
- **Freeze Rule:** Never add new imports from E3 modules into `src/viewports/`; keep existing read-only query containment and legacy tests green until `E3.2` retires the subtree.

## COMMANDS
```sh
bun test test/valve.test.ts test/continuity.test.ts test/compaction-continuity.test.ts test/semantic-digest.test.ts test/rrf-recall.test.ts test/brief.test.ts
```
