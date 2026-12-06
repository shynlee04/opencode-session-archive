---
id: STRUCTURE
kind: structure
uri: hm://coding-projects/hivemind-substrate/structure
title: "Structure — hivemind-substrate"
status: epic_e3_wave3_cutover_complete
updated: 2026-12-06
---

# Structure — `hivemind-substrate`

Maps the **clean post-Wave 3 Epic `E3` codebase** (`81` active TS/TSX source files / `25,292` LOC across `packages/acp-contract/` + 7 acyclic depth-2 modules; `0` legacy E2/OpenTUI files; `14` TS files / `13,547` LOC in `test/` + `4` wire fixtures; `17` TS files / `6,127` LOC in `prototype/`; `4` files / `1,228` LOC in `scripts/` + `bin/`, including `scripts/babel.d.ts`'s `21` LOC). Rollback safety refs remain pinned at `archive/e2-baseline` (`e00d212`) and `archive/e2-gui-wip` (`1150534`). Full seam contracts and SQLite DDL (`16` relational tables + `hivemind_fts`) live in [`.planning/architecture/CONTROL-PLANE-BLUEPRINT.md`](./.planning/architecture/CONTROL-PLANE-BLUEPRINT.md).

## 1. As-Built Post-Cutover Inventory

Aligned to `@opencode/{client,plugin,theme}@2.4.4`, `solid-js@1.9.17`, `effect@4.1.0`, `bun@1.4.5`, and `typescript@5.9.3` (zero `@opentui/*` dependencies):

| Path | Files | LOC | Role & Entrypoints |
|---|---:|---:|---|
| `index.ts` | 1 | 11 | Root package entry re-exporting cache-safe `src/surfaces/opencode.ts` |
| `packages/acp-contract/` | 5 | 1,011 | Zero-runtime-dep shared ACP/Steward seam (`index`, `events`, `registry-types`, `spellings`, `steward-kv`) |
| `src/core/` | 12 | 2,296 | `index.ts` (100% browser-safe domain, IDs, staleness, 4-signal auto-split, scrubber, sanitizer, closeout gate, pattern bounds) + `crypto.ts` + `lib/*` |
| `src/store/` | 8 | 2,852 | `index.ts` (WAL `BEGIN IMMEDIATE`, `16` tables + `hivemind_fts`, atomic views, rebuild) + `readonly.ts` (`{ readonly: true }` queries) + `lib/*` |
| `src/git-intel/` | 12 | 2,611 | `index.ts` + `lib/*` (every `lib/*.ts` `< 400` LOC: passive `.git/` watch, `CommitBatch` + `patch-id`, `O(dirty)` digest, co-change, Stage A/B, `--portable`) |
| `src/observers/` | 10 | 4,833 | `index.ts` + `lib/*` (`Adaptive Read-Only Opener`, OpenCode `v2.4.4`, Antigravity + Steward FK join, T3 `statev2.sqlite`, Tier-2 hooks, Hybrid ACP Registry) |
| `src/daemon/` | 12 | 3,784 | `index.ts` (`127.0.0.1` HTTP/MCP/SSE daemon) + `client.ts` (zero `bun:sqlite`) + `lib/*` |
| `src/cli/` | 9 | 3,326 | `index.ts` (`#!/usr/bin/env bun` `0755`, `"hivemind"` binary) + `lib/*` (`init`, `orient`, `traverse`, `impact`, `record`, `run`, `ingest-map`, `rebuild`, `mcp-stdio`, `daemon`, `hook`, `setup`, `setup-skills`) |
| `src/surfaces/` | 12 | 4,568 | `opencode.ts` (-> `dist/session-archive.ts`) + `gui.tsx` (-> `dist/gui-experimental.cjs`) + `lib/{opencode,gui}/*` |
| **Total Active TS/TSX** | **81** | **25,292** | **100% E3 target topology (`0` legacy E2 or OpenTUI files remaining)** |

Non-production & support trees:
- `test/` (`14` TS files / `13,547` LOC + `4` `test/fixtures/tier2-wire/*` fixtures) — unit, integration, GUI Solid-DOM + IPC, and global AST/SCC/packaging gates (`test/boundaries.test.ts`).
- `prototype/` (`17` TS files / `6,127` LOC) — historical Wave 2 E2 spikes (`prototype/human-cockpit/`, `prototype/agent-intel-daemon/`), unreferenced by production code.
- `scripts/` + `bin/` (`4` files / `1,228` LOC, including `scripts/babel.d.ts`'s `21` LOC) — `scripts/build.ts` (builds `dist/session-archive.ts` & `dist/gui-experimental.cjs` with window-sandbox verification), `scripts/local-build.mjs`, `bin/install.mjs`.
- `skills/hivemind-project-init/SKILL.md` — bundled Stage B semantic enrichment skill installed via `hivemind setup-skills`.

## 2. Acyclic 7-Module Deep-Module Topology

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
│   └── lib/                              # Private schema DDL, WAL, FTS5 queries, views, rebuild projection
├── git-intel/                            # Layer 0 & Layer 1 Git truth + zero-YAML polyglot intelligence
│   ├── index.ts                          # Passive .git/ watch, CommitBatch, patch-id, O(dirty) digest, modules, co-change
│   └── lib/                              # Private git runners, hash-chain solver, manifests, --portable writer (< 400 LOC/file)
├── observers/                            # Layer 2 read-only cross-harness observers + Hybrid ACP Registry
│   ├── index.ts                          # Adaptive Read-Only Opener, OpenCode, Antigravity, T3, Tier-2 hooks, ACP Registry
│   └── lib/                              # Private SQLite openers, Steward FK join, step_type=23 decoder, dialects
├── daemon/                               # Multi-project ~/.hivemind/ single-writer HTTP/MCP/SSE daemon
│   ├── index.ts                          # daemon.lock/daemon.json/token (0600), Host 403, /health, /mcp (4 tools), /api/*, /hooks/*, /events SSE
│   ├── client.ts                         # Typed authenticated daemon client + auto-start/reclaim (zero bun:sqlite)
│   └── lib/                              # Private lock, auth, MCP server, SSE hub, poller, project/record/hook routes
├── cli/                                  # Universal `hivemind` CLI binary
│   ├── index.ts                          # init, orient, traverse, impact, record, run, ingest-map, rebuild, mcp-stdio, daemon, hook, setup, setup-skills
│   └── lib/                              # Private command parsers, handlers, stdio bridge, setup, renderers
└── surfaces/                             # Thin host adapters (zero business logic duplication)
    ├── opencode.ts                       # Cache-safe OpenCode V2 server plugin -> dist/session-archive.ts
    ├── gui.tsx                           # Desktop Control Center: main(ctx) Ipc.define("hivemind-substrate.daemon") + sync setup(ctx) -> dist/gui-experimental.cjs
    └── lib/                              # Private Solid DOM views (1:Hub, 2:Graph & DB, 3:Setup & Harnesses, ComposerPill, Dialog, MainBridge)
```

## 3. Global Structural Enforcement Gates

Enforced globally across all `81` active TS/TSX files by `.dependency-cruiser.cjs` (`ACTIVE_WAVE = 3`, `bun run lint:boundaries`) and `test/boundaries.test.ts`:
1. **Acyclic 7-module DAG:** `packages/acp-contract` + `src/core/` <- `src/store/`, `src/git-intel/`, `src/observers/` <- `src/daemon/` <- `src/cli/`, `src/surfaces/`; external callers import only depth-2 entrypoints, never `**/lib/**`. Zero file-level or directory-level Tarjan SCC cycles.
2. **Browser-safe & GUI window-sandbox isolation:** `src/core/index.ts` and `src/surfaces/gui.tsx` (`src/surfaces/lib/gui/**`) never import `bun:sqlite` or `@opentui/*`; `dist/gui-experimental.cjs` evaluates cleanly in a strict `new Function` window sandbox with zero top-level `node:*`/`electron` requires and zero dynamic `import()`, loading `node:*` lazily only inside `main(ctx)`.
3. **Pure server bundle, LOC & empty-catch ceilings:** `dist/session-archive.ts` ships zero non-builtin runtime imports and zero daemon/store/observer/git-intel leaks; every active file stays `< 1,000` LOC (`< 400` LOC in `src/git-intel/lib/*.ts`), and bare empty `catch {}` blocks are banned unless annotated `// intentional:`.
4. **Read-only host & forbidden-store locks:** All external SQLite opens in `src/observers/` pass `{ readonly: true }` with zero `encodeURI()` and zero `-shm`/`-wal` sidecar creation; AST guards permanently ban `.claude/projects/*.jsonl`, `state.vscdb`, `.codex/*.sqlite`, `.codex/sessions/*.jsonl`, `userdata/{secrets,clerk}`, and Steward OAuth/credential/auth-state files.
