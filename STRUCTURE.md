---
id: STRUCTURE
kind: structure
uri: hm://coding-projects/hivemind-substrate/structure
title: "Structure — hivemind-substrate"
status: epic_e4_complete
updated: 2026-12-07
---

# Structure — `hivemind-substrate`

Maps the **as-built Epic `E4` codebase** (`119` active TS/TSX source files / `56,158` LOC across `packages/acp-contract/` + 7 acyclic depth-2 modules; `0` legacy E2/OpenTUI/Graph-tab files; `15` TS files / `30,083` LOC in `test/` + `4` wire fixtures; `17` TS files / `6,161` LOC in `prototype/`; `5` files / `1,576` LOC in `scripts/` + `bin/`; `4` `SKILL.md` files / `220` LOC in `skills/`). Rollback safety refs remain pinned at `archive/e2-baseline` (`e00d212`) and `archive/e2-gui-wip` (`1150534`). Full seam contracts and `25`-object SQLite DDL (`23` relational tables + `hivemind_fts` in `control-plane.sqlite` + `memory_chunk` in `vectors.sqlite`) live in [`.planning/architecture/CONTROL-PLANE-BLUEPRINT.md`](./.planning/architecture/CONTROL-PLANE-BLUEPRINT.md).

## 1. As-Built Epic E4 Inventory

Aligned to `@opencode/{client,plugin}@2.4.4`, `solid-js@1.9.17`, `effect@4.1.0`, `bun@1.4.5`, and `typescript@5.9.3` (zero `@opentui/*` or `@opencode/theme` dependencies; optional `onnxruntime-node` + `@huggingface/tokenizers`):

| Path | Files | LOC | Role & Entrypoints |
|---|---:|---:|---|
| `index.ts` | 1 | 11 | Root package entry re-exporting cache-safe `src/surfaces/opencode.ts` |
| `packages/acp-contract/` | 5 | 1,013 | Zero-runtime-dep shared ACP/Steward seam (`index`, `events`, `registry-types`, `spellings`, `steward-kv`) |
| `src/core/` | 19 | 8,054 | `index.ts` (100% browser-safe domain: IDs, 6-factor staleness/conflict, 6-signal auto-split, Palace RRF ranker, LivingArtifact taxonomy, EQL audit registry, scrubber, multi-lane receipt sanitizer, closeout gate, 4-tool `mcp-schemas.ts`) + `crypto.ts` + `lib/*` |
| `src/store/` | 17 | 9,392 | `index.ts` (WAL `BEGIN IMMEDIATE`, `auto_vacuum = INCREMENTAL`, `user_version = 4`, `24`-object `control-plane.sqlite` + `vectors.sqlite` `memory_chunk`, atomic views, atomic rebuild, EQL audit) + `readonly.ts` (`{ readonly: true }` queries) + `lib/*` |
| `src/git-intel/` | 18 | 4,603 | `index.ts` + `lib/*` (every `lib/*.ts` `< 400` LOC: passive `.git/` watch, `CommitBatch` + async `patch-id` + `/atomic-git-commit` trailers, `O(dirty)` digest, blob-SHA Code Atlas, 9-family `LivingArtifact` scanner, co-change `>= 2`, Stage A/B, `--portable`) |
| `src/observers/` | 16 | 9,853 | `index.ts` + `lib/*` (`Adaptive Read-Only Opener`, 5-timestamp OpenCode `v2.4.4` + turns, Antigravity + protobuf + Steward FK join, T3 `statev2.sqlite`, Tier-2 hooks, passive multi-lane receipts, deterministic `WorkflowLoop` synthesizer, Hybrid ACP Registry) |
| `src/daemon/` | 19 | 11,121 | `index.ts` (`127.0.0.1` HTTP/MCP/SSE daemon) + `client.ts` (zero `bun:sqlite`, launchd-safe launcher) + `lib/*` (`LocalEmbedder`, dual `SessionWarmUp`, Tunnel linker, poller, 4-tool MCP server, HTTP/project/run/hook routes, `record-ops`, `setup-readiness`) |
| `src/cli/` | 10 | 5,391 | `index.ts` (`#!/usr/bin/env bun` `0755`, invoked via Node-or-Bun `bin/hivemind.mjs`) + `lib/*` (`init`, `orient`, `search`, `warmup`, `models`, `traverse`, `impact`, `record`, `run`, `workstream`, `ingest-map`, `ignore`, `doctor`, `rebuild`, `mcp-stdio`, `daemon`, `hook`, `setup`, `setup-skills`) |
| `src/surfaces/` | 14 | 6,720 | `opencode.ts` (`ctx.mcp.transform` + `instructions.entry.put` / `synthetic` fallback -> `dist/session-archive.ts`) + `gui.tsx` (`1:Workstreams` & `2:Setup & Harnesses` + Diagnostics modal -> `dist/gui-experimental.cjs`) + `gui-bridge.ts` + `lib/opencode/*` + `lib/gui/*` |
| **Total Active TS/TSX** | **119** | **56,158** | **100% Epic E4 target topology (`0` legacy E2/OpenTUI/`graph-tab.tsx` files remaining)** |

Non-production & support trees:
- `test/` (`15` TS files / `30,083` LOC + `4` `test/fixtures/tier2-wire/*` fixtures) — unit, integration, GUI Solid-DOM + IPC, unmocked end-to-end control-plane Journeys `J1..J4` (`test/e2e-control-plane.test.ts`), and global AST/SCC/packaging gates (`test/boundaries.test.ts`).
- `prototype/` (`17` TS files / `6,161` LOC) — historical Wave 2 E2 spikes (`prototype/human-cockpit/`, `prototype/agent-intel-daemon/`), unreferenced by production code.
- `scripts/` + `bin/` (`5` files / `1,576` LOC) — `bin/hivemind.mjs` (`#!/usr/bin/env node` external-cwd-safe CLI wrapper), `bin/install.mjs` (unified `opencode.json(c)` + `setup` + 4-skill `setup-skills` installer), `scripts/build.ts` (builds `dist/session-archive.ts` & `dist/gui-experimental.cjs` with window-sandbox + packaging parity checks), `scripts/local-build.mjs`, `scripts/babel.d.ts`.
- `skills/` (`4` `SKILL.md` files / `220` LOC) — bundled 4-skill pack (`hivemind-workflow-init`, `hivemind-project-init`, `hivemind-breakdown-and-spec`, `hivemind-loop-and-memory`) installed via `npx hivemind-substrate` or `hivemind setup-skills`.

## 2. Acyclic 7-Module Deep-Module Topology

```text
packages/acp-contract/                    # 5 files / 1,013 LOC, zero deps (shared ACP/Steward contract)
src/
├── core/                                 # Zero-I/O domain logic, IDs, 6-factor staleness, 6-signal auto-split, RRF, scrubber, 4-tool MCP schemas
│   ├── index.ts                          # 100% browser-safe public seam (zero bun:*/node:* imports)
│   ├── crypto.ts                         # Node/Bun SHA-256 & timing-safe helpers
│   └── lib/                              # Private pure reducers, living-artifacts, ecosystem-audit, palace-ranker, sanitizer, closeout, mcp-schemas
├── store/                                # ~/.hivemind/{control-plane.sqlite (24 objs), vectors.sqlite (memory_chunk)}
│   ├── index.ts                          # Single-writer WAL (BEGIN IMMEDIATE) + auto_vacuum=INCREMENTAL + atomic views + atomic rebuild + EQL audit
│   ├── readonly.ts                       # Strictly { readonly: true } query seam for CLI/UI/MCP reads
│   └── lib/                              # Private DDL, vectors, FTS5, queries-*, rebuild-*, views, staleness, ecosystem-audit
├── git-intel/                            # Layer 0 & Layer 1 Git truth + Engine A Code Atlas + 9-family LivingArtifact scanner
│   ├── index.ts                          # Passive .git/ watch, CommitBatch + trailers, O(dirty) digest, blob atlas, living artifacts, co-change
│   └── lib/                              # Private git runners, blob extractors, hash-chain solver, manifests, --portable writer (< 400 LOC/file)
├── observers/                            # Layer 2 read-only cross-harness observers + deterministic WorkflowLoop synthesizer + Hybrid ACP Registry
│   ├── index.ts                          # Adaptive Read-Only Opener, OpenCode, Antigravity, T3, Tier-2 hooks, passive receipts, ACP Registry
│   └── lib/                              # Private SQLite openers, Steward FK join, protobuf decoder, loop-synthesizer, passive-receipts, dialects
├── daemon/                               # Multi-project ~/.hivemind/ single-writer HTTP/MCP/SSE daemon + MemPalace embedder/warmup
│   ├── index.ts                          # daemon.lock/daemon.json/token (0600), Host 403, /health, /mcp (4 tools), /api/*, /hooks/*, /events SSE
│   ├── client.ts                         # Typed authenticated daemon client + launchd-safe auto-start/reclaim (zero bun:sqlite)
│   └── lib/                              # Private lock, auth, embedder, tunnels, warmup, mcp-server, sse, poller-*, routes, record-ops, setup-readiness
├── cli/                                  # Universal `hivemind` CLI (wrapped by bin/hivemind.mjs)
│   ├── index.ts                          # init, orient, search, warmup, models, traverse, impact, record, run, workstream, doctor, ignore, rebuild, mcp-stdio, daemon, hook, setup, setup-skills
│   └── lib/                              # Private command parsers, handlers, stdio bridge, launchd-safe setup, renderers
└── surfaces/                             # Thin host adapters (zero business logic duplication)
    ├── opencode.ts                       # Cache-safe OpenCode V2 server plugin (ctx.mcp.transform + instructions.entry.put) -> dist/session-archive.ts
    ├── gui.tsx                           # Desktop Control Center: main(ctx) Ipc.define("hivemind-substrate.daemon") + sync setup(ctx) -> dist/gui-experimental.cjs
    ├── gui-bridge.ts                     # Depth-2 public IPC contract & createDaemonMainBridge seam
    └── lib/                              # Private Solid DOM views (1:Workstreams, 2:Setup & Harnesses + Diagnostics modal, ComposerPill, Dialog, MainBridge, launcher, response-mappers)
```

## 3. Global Structural Enforcement Gates

Enforced globally across all `119` active TS/TSX files and `15` test files by `.dependency-cruiser.cjs` (`ACTIVE_WAVE = 3`, `bun run lint:boundaries`) and `test/boundaries.test.ts`:
1. **Acyclic 7-module DAG & test-bypass ban:** `packages/acp-contract` + `src/core/` <- `src/store/`, `src/git-intel/`, `src/observers/` <- `src/daemon/` <- `src/cli/`, `src/surfaces/`; external callers and tests import only depth-2 entrypoints, never `**/lib/**`. Zero file-level or directory-level Tarjan SCC cycles, and AST checks ban non-literal dynamic `import(...)` expressions in `test/**/*.ts`.
2. **Browser-safe & GUI window-sandbox isolation:** `src/core/index.ts`, `tsconfig.gui.json` (zero `bun-types`), and `src/surfaces/gui.tsx` (`src/surfaces/lib/gui/**`) never import `bun:sqlite` or `@opentui/*`; `dist/gui-experimental.cjs` evaluates cleanly in a strict `new Function` window sandbox with zero top-level `node:*`/`electron` requires and zero dynamic `import()`, loading `node:*` lazily only inside `main(ctx)`.
3. **Pure server bundle, LOC & empty-catch ceilings:** `dist/session-archive.ts` ships zero non-builtin runtime imports and zero daemon/store/observer/git-intel/ONNX/tokenizer leaks; every active file stays `< 1,000` LOC (`< 400` LOC in `src/git-intel/lib/*.ts`), and bare empty `catch {}` blocks are banned unless annotated `// intentional:`.
4. **Read-only host, zero `eager: true`, & forbidden-store locks:** All external SQLite opens in `src/observers/` pass `{ readonly: true }` with zero `encodeURI()` and zero `-shm`/`-wal` sidecar creation; AST guards permanently ban `.claude/projects/*.jsonl`, `state.vscdb`, `.codex/*.sqlite`, `.codex/sessions/*.jsonl`, `userdata/{secrets,clerk}`, Steward OAuth/credential/auth-state files, and any `eager: true` / `antigravity/alwaysLoad` MCP emission.
5. **25-object schema & packaging parity:** `test/boundaries.test.ts` checks `control-plane.sqlite` (`24` objects) + `vectors.sqlite` (`memory_chunk`), `EQL-1..5` registry parity, `GLOSSARY.md` purity, `CONTROL-PLANE-BLUEPRINT.md` DDL parity, `package.json` `bin`/`files`/`exports`, and `scripts/local-build.mjs list` completeness.
