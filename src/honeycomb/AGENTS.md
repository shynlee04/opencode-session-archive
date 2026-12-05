<!-- agents-md: class=subsystem -->
# src/honeycomb — Legacy L1 Structural Graph & E2 WAL Storage

> **E3 Disposition (`FREEZE -> DELETE W2`):** Frozen against new inbound imports in `E3.1` (`.dependency-cruiser.cjs` 3-Wave Ratchet) and hard-deleted in `E3.2`. Salvage polyglot `cochange.ts` (minus TypeScript symbol edges) into `git-intel` during `E3.1`; do not add new features here. Full E2 history is preserved at local Git ref `archive/e2-baseline` (`e00d212`).

Canonical domain terms: [GLOSSARY.md](../../GLOSSARY.md)

## OVERVIEW
Legacy E2 pure-Bun Tier-0 structural intelligence, E2 15-table SQLite WAL schema/outbox owner, and agent-only `substrate.intel` engine exposed via [`index.ts`](./index.ts). Superseded in `E3.1`–`E3.2` by zero-YAML polyglot manifest/co-change intelligence in `git-intel` and the 16-table + `hivemind_fts` `~/.hivemind/control-plane.sqlite` schema in `store`.

## MEMBER CATALOG
| Member | Source File | E3 Salvage / Retirement Status |
|---|---|---|
| Polyglot co-change miner | `cochange.ts` | Salvage 3-sector `git log` temporal co-change logic (without TS symbol edges) into `git-intel` (`E3.1`), then delete in `E3.2` |
| E2 schema & WAL repos | `schema-ddl.ts`, `outbox-repo.ts`, `watermark-repo.ts` | Superseded by `store` (`~/.hivemind/control-plane.sqlite`); frozen in `E3.1`, hard-deleted in `E3.2` |
| TS-only AST, PageRank & `intel.*` | `analyzer-contract.ts`, `ts-bun-analyzer.ts`, `skeleton-renderer.ts`, `ast-skeleton.ts`, `intel-queries.ts`, `intel-drift.ts`, `pagerank.ts`, `index.ts` | Retired under `ADR-007` (`D2`); frozen in `E3.1`, hard-deleted in `E3.2` |

## SUBTREE INVARIANTS (UNTIL WAVE 2 DELETION)
- **Freeze Rule:** Never add new imports from `core`, `store`, `git-intel`, `observers`, `cli`, or `surfaces` into `src/honeycomb/`.
- **Keep Green Until Cutover:** Preserve existing pure-Bun isolation, `BEGIN IMMEDIATE` transactions, and read-only `intel-queries.ts` / `intel-drift.ts` behavior until the `E3.2` deletion ticket retires this subtree and its legacy tests cleanly.

## COMMANDS
```sh
bun test test/ast-skeleton.test.ts test/pagerank-cochange.test.ts test/outbox-wal.test.ts test/intel-tools.test.ts
```
