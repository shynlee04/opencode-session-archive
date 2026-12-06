---
id: STRUCTURE
kind: structure
uri: hm://coding-projects/hivemind-substrate/structure
title: "Structure — hivemind-substrate"
status: epic_e3_wave3_stabilized
updated: 2026-12-06
---

# Structure — `hivemind-substrate`

Maps the **post-Wave 3 stabilized Epic `E3` codebase** (`91` active TS/TSX source files / `30,605` LOC across `packages/acp-contract/` + 7 acyclic depth-2 modules; `0` legacy E2/OpenTUI files; `15` TS files / `19,518` LOC in `test/` + `4` wire fixtures; `17` TS files / `6,161` LOC in `prototype/`; `4` files / `1,316` LOC in `scripts/` + `bin/`, including `scripts/babel.d.ts`'s `21` LOC). Rollback safety refs remain pinned at `archive/e2-baseline` (`e00d212`) and `archive/e2-gui-wip` (`1150534`). Full seam contracts and SQLite DDL (`16` relational tables + `hivemind_fts`) live in [`.planning/architecture/CONTROL-PLANE-BLUEPRINT.md`](./.planning/architecture/CONTROL-PLANE-BLUEPRINT.md).

## 1. As-Built Post-Stabilization Inventory

Aligned to `@opencode/{client,plugin}@2.4.4`, `solid-js@1.9.17`, `effect@4.1.0`, `bun@1.4.5`, and `typescript@5.9.3` (zero `@opentui/*` or `@opencode/theme` dependencies):

| Path | Files | LOC | Role & Entrypoints |
|---|---:|---:|---|
| `index.ts` | 1 | 11 | Root package entry re-exporting cache-safe `src/surfaces/opencode.ts` |
| `packages/acp-contract/` | 5 | 1,011 | Zero-runtime-dep shared ACP/Steward seam (`index`, `events`, `registry-types`, `spellings`, `steward-kv`) |
| `src/core/` | 13 | 2,566 | `index.ts` (100% browser-safe domain, IDs, staleness, 4-signal auto-split, fail-closed scrubber, sanitizer, closeout gate, pattern bounds, `lib/mcp-schemas.ts`) + `crypto.ts` + `lib/*` |
| `src/store/` | 9 | 3,457 | `index.ts` (WAL `BEGIN IMMEDIATE`, `16` tables + `hivemind_fts`, atomic views, atomic rebuild) + `readonly.ts` (`{ readonly: true }` queries) + `lib/*` (including shared `lib/staleness.ts`) |
| `src/git-intel/` | 13 | 2,836 | `index.ts` + `lib/*` (every `lib/*.ts` `< 400` LOC: passive `.git/` dir watch, `CommitBatch` + async `patch-id`, `O(dirty)` digest, `lib/path-safety.ts`, co-change, Stage A/B, `--portable`) |
| `src/observers/` | 11 | 5,930 | `index.ts` + `lib/*` (`Adaptive Read-Only Opener`, incremental OpenCode `v2.4.4`, Antigravity + Steward FK join + `lib/antigravity-artifacts.ts`, T3 `statev2.sqlite`, Tier-2 hooks, Hybrid ACP Registry) |
| `src/daemon/` | 14 | 5,344 | `index.ts` (`127.0.0.1` HTTP/MCP/SSE daemon) + `client.ts` (zero `bun:sqlite`, launchd-safe launcher) + `lib/*` (including `lib/run-route.ts` and `lib/setup-readiness.ts`) |
| `src/cli/` | 10 | 4,218 | `index.ts` (`#!/usr/bin/env bun` `0755`, `"hivemind"` binary) + `lib/*` (`init`, `orient`, `traverse`, `impact`, `record`, `run`, `ingest-map`, `rebuild`, `mcp-stdio`, `daemon`, `lib/commands-hook.ts`, `setup`, `setup-skills`) |
| `src/surfaces/` | 15 | 5,232 | `opencode.ts` (-> `dist/session-archive.ts`) + `gui.tsx` (-> `dist/gui-experimental.cjs`) + `gui-bridge.ts` (depth-2 Electron IPC seam) + `lib/opencode/*` + `lib/gui/*` (including `launcher.ts`, `response-mappers.ts`, and `styles.css`) |
| **Total Active TS/TSX** | **91** | **30,605** | **100% E3 target topology (`0` legacy E2 or OpenTUI files remaining)** |

Non-production & support trees:
- `test/` (`15` TS files / `19,518` LOC + `4` `test/fixtures/tier2-wire/*` fixtures) — unit, integration, GUI Solid-DOM + IPC, unmocked end-to-end control-plane suite (`test/e2e-control-plane.test.ts`), and global AST/SCC/packaging gates (`test/boundaries.test.ts`).
- `prototype/` (`17` TS files / `6,161` LOC) — historical Wave 2 E2 spikes (`prototype/human-cockpit/`, `prototype/agent-intel-daemon/`), unreferenced by production code.
- `scripts/` + `bin/` (`4` files / `1,316` LOC, including `scripts/babel.d.ts`'s `21` LOC) — `scripts/build.ts` (builds `dist/session-archive.ts` & `dist/gui-experimental.cjs` with window-sandbox verification), `scripts/local-build.mjs`, `bin/install.mjs`.
- `skills/hivemind-project-init/SKILL.md` — bundled Stage B semantic enrichment skill installed via `hivemind setup-skills`.

## 2. Acyclic 7-Module Deep-Module Topology

```text
packages/acp-contract/                    # 5 files / 1,011 LOC, zero deps (shared ACP/Steward contract)
src/
├── core/                                 # Zero-I/O domain logic, IDs, staleness, 4-signal auto-split, scrubber, MCP schemas
│   ├── index.ts                          # 100% browser-safe public seam (zero bun:*/node:* imports)
│   ├── crypto.ts                         # Node/Bun SHA-256 & timing-safe helpers
│   └── lib/                              # Private pure reducers, sanitizer, closeout gate, error normalizer, mcp-schemas.ts
├── store/                                # ~/.hivemind/control-plane.sqlite (16 tables + hivemind_fts)
│   ├── index.ts                          # Single-writer WAL (BEGIN IMMEDIATE) + atomic markdown views + atomic rebuild
│   ├── readonly.ts                       # Strictly { readonly: true } query seam for CLI/UI/MCP reads
│   └── lib/                              # Private schema DDL, WAL, FTS5 queries, views, rebuild, staleness.ts
├── git-intel/                            # Layer 0 & Layer 1 Git truth + zero-YAML polyglot intelligence
│   ├── index.ts                          # Passive .git/ dir watch, CommitBatch, async patch-id, O(dirty) digest, modules, co-change
│   └── lib/                              # Private git runners, hash-chain solver, manifests, --portable writer (< 400 LOC/file)
├── observers/                            # Layer 2 read-only cross-harness observers + Hybrid ACP Registry
│   ├── index.ts                          # Adaptive Read-Only Opener, OpenCode, Antigravity, T3, Tier-2 hooks, ACP Registry
│   └── lib/                              # Private SQLite openers, Steward FK join, antigravity-artifacts.ts, step_type=23 decoder, dialects
├── daemon/                               # Multi-project ~/.hivemind/ single-writer HTTP/MCP/SSE daemon
│   ├── index.ts                          # daemon.lock/daemon.json/token (0600), Host 403, /health, /mcp (4 tools), /api/*, /hooks/*, /events SSE
│   ├── client.ts                         # Typed authenticated daemon client + launchd-safe auto-start/reclaim (zero bun:sqlite)
│   └── lib/                              # Private lock, auth, MCP server, SSE hub, poller, project/record/hook routes, run-route.ts, setup-readiness.ts
├── cli/                                  # Universal `hivemind` CLI binary
│   ├── index.ts                          # init, orient, traverse, impact, record, run, ingest-map, rebuild, mcp-stdio, daemon, hook, setup, setup-skills
│   └── lib/                              # Private command parsers, handlers, commands-hook.ts, stdio bridge, launchd-safe setup, renderers
└── surfaces/                             # Thin host adapters (zero business logic duplication)
    ├── opencode.ts                       # Cache-safe OpenCode V2 server plugin -> dist/session-archive.ts
    ├── gui.tsx                           # Desktop Control Center: main(ctx) Ipc.define("hivemind-substrate.daemon") + sync setup(ctx) -> dist/gui-experimental.cjs
    ├── gui-bridge.ts                     # Depth-2 public IPC contract & createDaemonMainBridge seam
    └── lib/                              # Private Solid DOM views (1:Hub, 2:Graph & DB, 3:Setup & Harnesses, ComposerPill, Dialog, MainBridge, launcher.ts, response-mappers.ts)
```

## 3. Global Structural Enforcement Gates

Enforced globally across all `91` active TS/TSX files and `15` test files by `.dependency-cruiser.cjs` (`ACTIVE_WAVE = 3`, `bun run lint:boundaries`) and `test/boundaries.test.ts`:
1. **Acyclic 7-module DAG & test-bypass ban:** `packages/acp-contract` + `src/core/` <- `src/store/`, `src/git-intel/`, `src/observers/` <- `src/daemon/` <- `src/cli/`, `src/surfaces/`; external callers and tests import only depth-2 entrypoints, never `**/lib/**`. Zero file-level or directory-level Tarjan SCC cycles, and AST checks ban non-literal dynamic `import(...)` expressions in `test/**/*.ts`.
2. **Browser-safe & GUI window-sandbox isolation:** `src/core/index.ts`, `tsconfig.gui.json` (zero `bun-types`), and `src/surfaces/gui.tsx` (`src/surfaces/lib/gui/**`) never import `bun:sqlite` or `@opentui/*`; `dist/gui-experimental.cjs` evaluates cleanly in a strict `new Function` window sandbox with zero top-level `node:*`/`electron` requires and zero dynamic `import()`, loading `node:*` lazily only inside `main(ctx)`.
3. **Pure server bundle, LOC & empty-catch ceilings:** `dist/session-archive.ts` ships zero non-builtin runtime imports and zero daemon/store/observer/git-intel leaks; every active file stays `< 1,000` LOC (`< 400` LOC in `src/git-intel/lib/*.ts`), and bare empty `catch {}` blocks are banned unless annotated `// intentional:`.
4. **Read-only host & forbidden-store locks:** All external SQLite opens in `src/observers/` pass `{ readonly: true }` with zero `encodeURI()` and zero `-shm`/`-wal` sidecar creation; AST guards permanently ban `.claude/projects/*.jsonl`, `state.vscdb`, `.codex/*.sqlite`, `.codex/sessions/*.jsonl`, `userdata/{secrets,clerk}`, and Steward OAuth/credential/auth-state files.
