---
id: STRUCTURE
kind: structure
uri: hm://coding-projects/hivemind-substrate/structure
title: "Structure — hivemind-substrate"
status: epic_e3_pre_wave1_aligned
updated: 2026-12-06
---

# Structure — `hivemind-substrate`

Maps the **clean as-built pre-Wave 1 codebase** (`100` active TS/TSX source files / `39,483` LOC; `30` TS files / `29,117` LOC in `test/`, `34` total incl. `4` fixtures; `17` TS files / `6,127` LOC in `prototype/`, `21` total / `6,269` lines; `4` files / `1,166` LOC in `scripts/` + `bin/`; `39` pre-E3 Desktop GUI/TUI WIP files archived at local Git ref `archive/e2-gui-wip` `1150534`) and the **target Epic `E3` 7-module acyclic topology**. Full seam contracts, SQLite DDL (`16` tables + `hivemind_fts`), and the `.dependency-cruiser.cjs` 3-Wave Ratchet live in [`.planning/architecture/CONTROL-PLANE-BLUEPRINT.md`](./.planning/architecture/CONTROL-PLANE-BLUEPRINT.md).

## 1. As-Built Pre-Wave 1 Inventory & Wave 1–3 Disposition

Active TypeScript/TSX source tree on clean `main` before Wave 1 (`E3.1`) coding, aligned to `@opencode/{client,plugin,theme}@2.4.4`, `@opentui/{core,solid}@0.9.12`, `solid-js@1.9.17`, `bun@1.4.5`, and `typescript@5.9.3` (local rollback refs `archive/e2-baseline` `e00d212` and `archive/e2-gui-wip` `1150534`):

| Path | Files | LOC | Wave 1–3 Disposition | Migration / Deletion Notes |
|---|---:|---:|---|---|
| `index.ts` | 1 | 11 | `KEEP` | Server composition root; cuts over in `E3.2` to `src/surfaces/opencode.ts` |
| `packages/acp-contract/` | 5 | 1,011 | `KEEP` | Zero-runtime-dep shared ACP/Steward seam (`events`, `registry-types`, `spellings`, `steward-kv`, `index`) |
| `src/daemon/` (core) | 6 | 2,299 | `MIGRATE/SPLIT` | Refactored in place in `E3.2` into `src/daemon/{index.ts,client.ts}` + private `lib/`; delete `native-engines.ts` (554) |
| `src/daemon/adapters/` | 6 | 2,661 | `MIGRATE/SPLIT` | Relocate `t3code`, `claude-code`, `cursor`, `codex`, `acp-generic`, `index` into `src/observers/lib/` (`E3.2`); delete dir in W2 |
| `src/cli.ts`, `src/cli-renderers.ts` | 2 | 1,169 | `MIGRATE/SPLIT` | Replaced by `src/cli/index.ts` + `lib/` for `"hivemind"` binary (`E3.1`–`E3.2`); delete legacy root files in W2 |
| `src/archive/` | 10 | 2,154 | `FREEZE -> DELETE W2` | Salvage needed pure primitives into `src/core/` & `src/store/` (`E3.1`); hard-delete E1 archive mirror/valve/spills in W2 |
| `src/changes/` | 8 | 3,960 | `FREEZE -> DELETE W2` | Salvage SHA-256 hash-chain solver & materiality classifier into `src/git-intel/` (`E3.1`); delete dir in W2 |
| `src/honeycomb/` | 12 | 6,241 | `FREEZE -> DELETE W2` | Salvage polyglot `cochange.ts` (minus TS symbols) into `src/git-intel/` (`E3.1`); hard-delete AST/PageRank/E2 DDL in W2 |
| `src/spine/` | 5 | 2,002 | `FREEZE -> DELETE W2` | Salvage UTF-16BE Steward `kv` decoder, `part-normalizer`, `delegation-extractor` into `src/observers/` (`E3.2`); delete `blob-sink.ts` |
| `src/registry/` | 2 | 1,146 | `FREEZE -> DELETE W2` | Relocate `acp-registry.ts` + `dialect-router.ts` into `src/observers/` (`E3.2`, preserving `ADR-005`); delete dir in W2 |
| `src/governance/` | 5 | 1,902 | `FREEZE -> DELETE W2` | Salvage `closeout-gate.ts` into `src/core/` (`E3.2`); delete hardcoded readiness, YAML frontmatter graph, and onboarding |
| `src/kb/` | 3 | 896 | `FREEZE -> DELETE W2` | Salvage `error-patterns.ts` normalization into `src/core/` (`E3.2`); retire `reference-pins.ts` and delete dir in W2 |
| `src/viewports/` | 13 | 6,048 | `FREEZE -> DELETE W2` | Extract `STEWARD_OWNED_PROVIDERS`, `shouldYieldCompaction`, async `instructions.entry.put` into `src/surfaces/opencode.ts`; delete valve/RRF/continuity/brief in W2 |
| `src/opencode/` | 4 | 1,899 | `FREEZE -> DELETE W2` | Replace with thin cache-safe `src/surfaces/opencode.ts` (`E3.2`); delete `tool-router`, `cockpit-rpc`, `background-worker`, `lifecycle-hooks` |
| `src/plugin.ts` | 1 | 146 | `FREEZE -> DELETE W2` | Replaced by `src/surfaces/opencode.ts` on `index.ts` & server bundle cutover (`E3.2`) |
| `tui.tsx` | 1 | 555 | `FREEZE -> DELETE W3` | Retired with OpenTUI (`D2`/`D6`; `12` tracked OpenTUI files / `3,102` LOC on `main` deleted in `E3.3`) |
| `src/tui/` | 11 | 2,547 | `FREEZE -> DELETE W3` | All `11` tracked OpenTUI views/tabs retired in `E3.3` along with `"./tui"` package export |
| `src/rpc.ts` | 1 | 576 | `FREEZE -> DELETE W3` | Retired in `E3.3`; replaced by daemon HTTP/SSE + `Ipc.define` in `src/surfaces/gui.tsx` |
| `src/control/` | 4 | 2,260 | `FREEZE -> DELETE W3` | Salvage fresh-trajectory handoff formatting + `archive/e2-gui-wip:src/control/sanitize-human.ts` into `src/core/`; delete legacy cockpit/intent files in W3 |
| **Total Active TS/TSX** | **100** | **39,483** | **Wave 1–3 Cutover** | **12 legacy backend dirs/files deleted in `E3.2`; 4 remaining UI dirs/files deleted in `E3.3` (pre-E3 GUI WIP preserved at `archive/e2-gui-wip` `1150534`)** |

Non-production & support trees (as-built on clean `main`):
- `test/` (`30` TS files / `29,117` LOC; `34` total files incl. `4` tier-2 wire fixtures) — unit, integration, and AST boundary gates (`test/boundaries.test.ts` migrates across Waves 1–3).
- `prototype/` (`17` TS files / `6,127` LOC; `21` total files / `6,269` lines) — historical Wave 2 E2 evidential spikes (`prototype/human-cockpit/`, `prototype/agent-intel-daemon/`), not imported by production code.
- `scripts/` + `bin/` (`4` files / `1,166` LOC) — `scripts/build.ts`, `scripts/local-build.mjs`, `scripts/trace-live.ts`, `bin/install.mjs` (cut over in `E3.2`–`E3.3`; Solid-DOM Babel bundler + `scripts/babel.d.ts` + CSS tokens retrievable from `archive/e2-gui-wip` `1150534`).
- Working tree status: `0` uncommitted code/test/config WIP files on `main`; `16` explicitly protected untracked owner/forensic artifacts remain untouched on disk (`2` `session-*.md`, `7` `.planning/human-used-prompting/**`, `7` untracked `.planning/screenshots/**`).

## 2. Target Epic `E3` 7-Module Acyclic Deep-Module Topology

Depth-2 public entrypoints with private `lib/` internals (zero cycles; `300–700` LOC target per file, `< 1,000` LOC hard ceiling):

```text
packages/acp-contract/                    # 5 files / 1,011 LOC, zero deps (shared ACP/Steward contract)
src/
├── core/                                 # Zero-I/O domain logic, IDs, staleness, 4-signal auto-split, scrubber
│   ├── index.ts                          # 100% browser-safe public seam (zero bun:*/node:* imports)
│   ├── crypto.ts                         # Node/Bun SHA-256 & timing-safe helpers
│   └── lib/                              # Private pure reducers, sanitizer, closeout gate, error normalizer
├── store/                                # ~/.hivemind/control-plane.sqlite (16 tables + hivemind_fts)
│   ├── index.ts                          # Single-writer WAL (BEGIN IMMEDIATE) + atomic markdown views
│   ├── readonly.ts                       # Strictly { readonly: true } query seam for CLI/UI/MCP reads
│   └── lib/                              # Private schema DDL, migrations, FTS5 queries, rebuild projection
├── git-intel/                            # Layer 0 & Layer 1 Git truth + zero-YAML polyglot intelligence
│   ├── index.ts                          # Passive .git/ watch, CommitBatch, patch-id, O(dirty) digest, modules, co-change
│   └── lib/                              # Private git runners, hash-chain solver, manifests, --portable writer
├── observers/                            # Layer 2 read-only cross-harness observers + Hybrid ACP Registry
│   ├── index.ts                          # Adaptive Read-Only Opener, OpenCode, Antigravity, T3, Tier-2 hooks, ACP Registry
│   └── lib/                              # Private SQLite openers, Steward FK join, step_type=23 decoder, dialects
├── daemon/                               # Multi-project ~/.hivemind/ single-writer HTTP/MCP/SSE daemon
│   ├── index.ts                          # daemon.lock/daemon.json/token (0600), Host 403, /health, /mcp (4 tools), /api/*, /hooks/*, /events SSE
│   ├── client.ts                         # Typed authenticated daemon client + auto-start/reclaim
│   └── lib/                              # Private MCP router, SSE hub, outbox scheduler, hook ingress
├── cli/                                  # Universal `hivemind` CLI binary
│   ├── index.ts                          # init, orient, traverse, impact, record, run, ingest-map, rebuild, mcp-stdio, daemon
│   └── lib/                              # Private command parsers and formatters
└── surfaces/                             # Thin host adapters (zero business logic duplication)
    ├── opencode.ts                       # Cache-safe OpenCode V2 server plugin -> dist/session-archive.ts
    ├── gui.tsx                           # Desktop Control Center: main(ctx) Ipc.define("hivemind-substrate.daemon") + sync setup(ctx) -> dist/gui-experimental.cjs
    └── lib/                              # Private Solid DOM views (1:Hub, 2:Graph & DB, 3:Setup & Harnesses, ComposerPill)
```

## 3. Structural Enforcement Gates

Enforced across Waves 1–3 by `.dependency-cruiser.cjs` (`bun run lint:boundaries`, 3-Wave Ratchet added in `E3.1` and removed in `E3.3` once legacy dirs are gone) and `test/boundaries.test.ts`:
1. **Acyclic 7-module DAG:** `packages/acp-contract` + `src/core/` <- `src/store/`, `src/git-intel/`, `src/observers/` <- `src/daemon/` <- `src/cli/`, `src/surfaces/`; external callers import only depth-2 entrypoints, never `**/lib/**`.
2. **Browser-safe & UI isolation:** `src/core/index.ts` and `src/surfaces/gui.tsx` (`src/surfaces/lib/**`) never import `bun:sqlite`, `node:*` FS/process APIs (in GUI renderer), or `@opentui/*`; `src/surfaces/gui.tsx` bridges the daemon solely via `main(ctx)` `Ipc.define({ id: "hivemind-substrate.daemon" })` and authenticated loopback HTTP/SSE.
3. **Pure server bundle & LOC ceiling:** `dist/session-archive.ts` ships zero non-builtin runtime imports and zero daemon/native leaks; every active `src/` file stays `< 1,000` LOC.
4. **Read-only host & forbidden-store locks:** All external SQLite opens in `src/observers/` use `Adaptive Read-Only Opener` (`{ readonly: true }`, zero `-shm` sidecar creation); AST guards permanently ban `.claude/projects/*.jsonl`, `state.vscdb`, `.codex/*.sqlite`, `.codex/sessions/*.jsonl`, `userdata/{secrets,clerk}`, and Steward OAuth/credential/auth-state files.
