---
id: STRUCTURE
kind: structure
uri: hm://coding-projects/hivemind-substrate/structure
title: "Structure — hivemind-substrate"
status: e46_engineering_verified_uat_pending
updated: 2026-12-07
---

# Structure — `hivemind-substrate`

Maps the **as-built Epic `E4` Rev 2 / Phase `E4.6` codebase at `HEAD 41a0ed2`** (`149` active TS/TSX source files / `68,153` LOC across `packages/acp-contract/` + 7 acyclic depth-2 modules + root `index.ts`; `0` legacy E2/OpenTUI/`graph-tab.tsx`/`hub-tab.tsx` files; `15` TS files / `43,215` LOC in `test/` + `4` wire fixtures; `17` TS files / `6,161` LOC in `prototype/`; `5` files / `1,593` LOC in `scripts/` + `bin/`; `4` `SKILL.md` files / `220` LOC in `skills/`; `5` files / `1,537` LOC in `.agents/skills/verify-hivemind-substrate/`). Rollback safety refs remain pinned at `archive/e2-baseline` (`e00d212`) and `archive/e2-gui-wip` (`1150534`). Full seam contracts and the `25`-object SQLite DDL (`23` relational tables + `hivemind_fts` in `control-plane.sqlite` + `memory_chunk` in `vectors.sqlite`) live in [`.planning/architecture/CONTROL-PLANE-BLUEPRINT.md`](./.planning/architecture/CONTROL-PLANE-BLUEPRINT.md).

## 1. As-Built Epic E4.6 Inventory (`HEAD 41a0ed2`)

Aligned to `@opencode/{client,plugin}@2.4.4`, `solid-js@1.9.17`, `effect@4.1.0`, `bun@1.4.5`, and `typescript@5.9.3` (zero `@opentui/*` or `@opencode/theme` dependencies; optional `onnxruntime-node` + `@huggingface/tokenizers`):

| Path | Files | LOC | Role & Entrypoints |
|---|---:|---:|---|
| `index.ts` | 1 | 11 | Root package entry re-exporting cache-safe `src/surfaces/opencode.ts` |
| `packages/acp-contract/` | 5 | 1,029 | Zero-runtime-dep shared ACP/Steward seam (`index`, `events`, `registry-types`, `spellings`, `steward-kv`) |
| `src/core/` | 22 | 10,391 | `index.ts` (100% browser-safe domain: IDs, `trajectory`/`trajectory-filters` + `ComposerNote` `@ Mention`, `record-normalize`, 6-factor staleness/conflict, 6-signal auto-split, Palace RRF ranker + `theta_vec_fallback`, `LivingArtifact` taxonomy, EQL audit registry, scrubber, newline-preserving `sanitizeHumanMarkdown`, closeout gate, plain-NL 4-tool `mcp-schemas.ts`) + `crypto.ts` + `lib/*` |
| `src/store/` | 20 | 11,818 | `index.ts` (WAL `BEGIN IMMEDIATE`, `auto_vacuum = INCREMENTAL`, `user_version = 4`, `24`-object `control-plane.sqlite` incl. `idx_commit_batch_project_time` + `vectors.sqlite` `memory_chunk` with `+embed_model = ?` isolation & `requeueMismatchedEmbedModel`, atomic views, atomic rebuild, EQL audit) + `readonly.ts` (`{ readonly: true }` queries, `queries-trajectory*`, `safe-read`, batched `lookupGraphNodesLiteFromDb`) + `lib/*` |
| `src/git-intel/` | 20 | 5,033 | `index.ts` + `lib/*` (every `lib/*.ts` `< 400` LOC: passive `.git/` watch, `CommitBatch` + `commit-module-map` + async `patch-id` + `/atomic-git-commit` trailers, `O(dirty)` digest, blob-SHA Code Atlas, 9-family `LivingArtifact` + `living-artifact-helpers`, pre-cap noise-filtered co-change `>= 2`, source-only LOC `module-scan`, Stage A/B, `--portable`) |
| `src/observers/` | 21 | 11,747 | `index.ts` + `lib/*` (`Adaptive Read-Only Opener`, 5-timestamp OpenCode `v2.4.4` + `opencode-subagent-io` child `turn_anchor` I/O + `waiting_human`, Antigravity + `antigravity-protobuf-tail` 1 MB tail-read + 6h ceiling + Steward FK join, T3 `statev2.sqlite`, Tier-2 `tier2-{hooks,receipts,turns,bundle}`, quote-aware `passive-receipts`, `loop-synthesizer` + `rejection-filter`, Hybrid ACP Registry) |
| `src/daemon/` | 29 | 14,234 | `index.ts` (`127.0.0.1` HTTP/MCP/SSE daemon + fail-closed `X-Hivemind-Repo` `repo-resolution`) + `client.ts` (zero `bun:sqlite`, launchd-safe launcher) + `lib/*` (`embedder` + `local-dense-embedder` `fallback:local-dense-384`, `memory-chunks`, `tunnels` + `tunnels-noise`, dual `SessionWarmUp`, `poller` + `poller-{loops,autoreg,hygiene,tier2}`, 4-tool `mcp-server` + `mcp-traverse` + `impact-helper`, `trajectory-routes`, `handoff-stage`, `project-routes`, `run-route`, `hook-routes`, unified `record-ops`, `setup-readiness`) |
| `src/cli/` | 13 | 5,360 | `index.ts` (`#!/usr/bin/env bun` `0755`, invoked via Node-or-Bun `bin/hivemind.mjs`) + `lib/*` (`init`, `orient`, `search`, `warmup`, `models`, `traverse`, `impact`, `record`, `run`, `workstream`, `ingest-map`, `ignore`, `doctor` [`commands-doctor`], `rebuild`, `mcp-stdio`, `daemon`, `hook`, global-default `setup` + `codex-toml`, `setup-skills`) |
| `src/surfaces/` | 18 | 8,530 | `opencode.ts` (`ctx.mcp.transform` + `instructions.entry.put` / `synthetic` fallback + `X-Hivemind-Repo` -> `dist/session-archive.ts`) + `gui.tsx` & `panel-body.tsx` (active-session-bound `1:Trajectory` [`trajectory-tab`, `blank-session-view`], `2:Map` [`canvas-tab`], `3:Setup` [`setup-tab`], Click-to-`@ Mention` `ComposerNote`, `trajectory-mappers`, `composer-pill`, `dialog`, `launcher`, exact `13` live `DaemonIpc` methods; `hub-tab.tsx` deleted -> `dist/gui-experimental.cjs`) + `gui-bridge.ts` + `lib/opencode/*` + `lib/gui/*` *(plus non-TS `styles.css`)* |
| **Total Active TS/TSX** | **149** | **68,153** | **100% Epic `E4.6` target topology (`0` legacy E2/OpenTUI/`graph-tab.tsx`/`hub-tab.tsx` files remaining)** |

Non-production & support trees:
- `test/` (`15` TS files / `43,215` LOC + `4` `test/fixtures/tier2-wire/*` fixtures) — unit, integration, GUI Solid-DOM + IPC (`test/gui-ipc.test.ts`, `test/gui-plugin.test.ts`), unmocked end-to-end control-plane Journeys `J1..J5` & `S15..S20` (`test/e2e-control-plane.test.ts`), opt-in live DB smoke (`test/realdb.test.ts`), and global AST/SCC/doc-consistency/packaging gates (`test/boundaries.test.ts`).
- `prototype/` (`17` TS files / `6,161` LOC) — historical Wave 2 E2 spikes (`prototype/human-cockpit/`, `prototype/agent-intel-daemon/`), unreferenced by production code.
- `scripts/` + `bin/` (`5` files / `1,593` LOC) — `bin/hivemind.mjs` (`146`), `bin/install.mjs` (`278`, unified `opencode.json(c)` + `--skip-opencode` + `setup` + 4-skill `setup-skills`), `scripts/build.ts` (`312`, dual bundler + 3-arg window-sandbox + packaging parity checks), `scripts/local-build.mjs` (`836`), `scripts/babel.d.ts` (`21`).
- `skills/` (`4` `SKILL.md` files / `220` LOC) — plain-NL bundled 4-skill pack (`hivemind-workflow-init`, `hivemind-project-init`, `hivemind-breakdown-and-spec`, `hivemind-loop-and-memory`) installed via `npx hivemind-substrate` or `hivemind setup-skills`.
- `.agents/skills/verify-hivemind-substrate/` (`5` files / `1,537` LOC) — project-local E4.6 verifier (`SKILL.md` `110`, `references/feature-map.md` `141`, `scripts/verify-isolated-drive.ts` `588`, `scripts/verify-fixtures.ts` `357`, `scripts/verify-host-drives.ts` `341`) running Drives A–D with strict isolation and cleanup.

## 2. Acyclic 7-Module Deep-Module Topology & Exact File/LOC Ledger (`HEAD 41a0ed2`)

```text
index.ts (11)                                        # Root package export -> src/surfaces/opencode.ts
packages/acp-contract/ (5 files / 1,029 LOC)         # Zero-dep leaf: index(4), events(275), registry-types(189), spellings(192), steward-kv(369)
src/
├── core/ (22 files / 10,391 LOC)                    # Zero-I/O browser-safe domain + node:crypto isolated in crypto.ts
│   ├── index.ts (19), crypto.ts (20)
│   └── lib/                                         # autosplit(704), closeout(948), ecosystem-audit(889), errors(127), handoff(838),
│                                                    # ids(189), living-artifacts(721), mcp-schemas(267), noise(146), palace-ranker(390),
│                                                    # patterns(334), record-normalize(609), sanitize(340), scrubber(387), staleness(557),
│                                                    # trajectory-filters(42), trajectory(924), types(677), workflow-loop(681), workstream-ns(582)
├── store/ (20 files / 11,818 LOC)                   # ~/.hivemind/{control-plane.sqlite (24 objs), vectors.sqlite (memory_chunk)}
│   ├── index.ts (523), readonly.ts (297)
│   └── lib/                                         # ddl(919), ecosystem-audit(292), fts(494), queries-artifacts(880), queries-atlas(295),
│                                                    # queries-loops(438), queries-trajectory-helpers(811), queries-trajectory(848), queries(720),
│                                                    # rebuild-atlas(640), rebuild-loops(696), rebuild(840), safe-read(125), staleness(849),
│                                                    # vectors(902), views(934), wal-maintenance(85), wal(230)
├── git-intel/ (20 files / 5,033 LOC; all lib < 400) # Layer 0 & Layer 1 Git truth + Engine A Code Atlas + 9-family LivingArtifact scanner
│   ├── index.ts (134)
│   └── lib/                                         # blob-atlas(365), blob-extractors(375), cochange(228), commit-batch(353),
│                                                    # commit-module-map(103), commit-rewrites(194), commit-trailers(382), delta-attr(371),
│                                                    # git-watch(360), living-artifact-helpers(246), living-artifacts(316), module-manifests(172),
│                                                    # module-scan(300), patch-solver(180), path-safety(116), portable(233), project-scan(264),
│                                                    # receipt-digest(175), stage-b-ingest(166)
├── observers/ (21 files / 11,747 LOC)               # Layer 2 read-only cross-harness observers + WorkflowLoop synthesizer + Hybrid ACP Registry
│   ├── index.ts (182)
│   └── lib/                                         # acp-registry(643), adapter-shared(693), antigravity-artifacts(732),
│                                                    # antigravity-checkpoint(264), antigravity-db(858), antigravity-protobuf-tail(491),
│                                                    # antigravity-protobuf(701), dialect-router(552), loop-synthesizer(842), opencode-db(806),
│                                                    # opencode-subagent-io(602), opencode-turns(686), passive-receipts(581), readonly-sqlite(150),
│                                                    # rejection-filter(212), t3code-db(844), tier2-bundle(292), tier2-hooks(731),
│                                                    # tier2-receipts(402), tier2-turns(483)
├── daemon/ (29 files / 14,234 LOC)                  # Multi-project ~/.hivemind/ single-writer HTTP/MCP/SSE daemon + MemPalace embedder/warmup
│   ├── index.ts (131), client.ts (921)
│   └── lib/                                         # auth(148), embedder(687), handoff-stage(802), hook-routes(204), http-router(321),
│                                                    # impact-helper(182), lifecycle(259), local-dense-embedder(141), lock(421), mcp-server(842),
│                                                    # mcp-traverse(323), memory-chunks(388), poller-autoreg(766), poller-hygiene(735),
│                                                    # poller-loops(934), poller-tier2(342), poller(627), project-routes(875), record-ops(911),
│                                                    # repo-resolution(45), run-route(504), setup-readiness(534), sse(177), trajectory-routes(208),
│                                                    # tunnels-noise(48), tunnels(938), warmup(820)
├── cli/ (13 files / 5,360 LOC)                      # Universal `hivemind` CLI (wrapped by bin/hivemind.mjs)
│   ├── index.ts (175)
│   └── lib/                                         # codex-toml(309), commands-daemon(284), commands-doctor(159), commands-hook(441),
│                                                    # commands-init(799), commands-query(626), commands-record(496), commands-search(267),
│                                                    # mcp-stdio(312), parse(630), render(144), setup(718)
└── surfaces/ (18 TS/TSX files / 8,530 LOC)          # Thin host adapters (`hub-tab.tsx` deleted in E46-05)
    ├── opencode.ts (229), gui.tsx (372), gui-bridge.ts (59)
    └── lib/
        ├── opencode/                                # hooks(516), orientation(542)
        └── gui/                                     # blank-session-view.tsx(321), canvas-tab.tsx(594), composer-pill.tsx(602), css.d.ts(9),
                                                     # dialog.tsx(396), ipc-contract.ts(641), launcher.ts(581), main-bridge.ts(746),
                                                     # panel-body.tsx(355), response-mappers.ts(734), setup-tab.tsx(554), styles.css,
                                                     # trajectory-mappers.ts(689), trajectory-tab.tsx(590)
```

## 3. Global Structural Enforcement Gates

Enforced globally across all `149` active TS/TSX files, `scripts/`, `bin/`, and `15` test files by `.dependency-cruiser.cjs` (`ACTIVE_WAVE = 3`, `bun run lint:boundaries` cruising **`196` modules / `1,046` dependencies** with `0` violations across `src packages index.ts scripts bin test`) and `test/boundaries.test.ts`:
1. **Acyclic 7-module DAG & dynamic-import ratchet:** `packages/acp-contract` + `src/core/` <- `src/store/`, `src/git-intel/`, `src/observers/` <- `src/daemon/` <- `src/cli/`, `src/surfaces/`; external callers, `scripts/`, `bin/`, and tests import only depth-2 entrypoints, never `**/lib/**`. Zero file-level or directory-level Tarjan SCC cycles, and AST checks ban non-literal dynamic `import(...)` expressions across both `test/**/*.ts` and `src/**` (sole justified exemption: `src/daemon/lib/embedder.ts` optional native/WASM runtime loader).
2. **Browser-safe & GUI window-sandbox isolation:** `src/core/index.ts`, `tsconfig.gui.json` (zero `bun-types`), `src/surfaces/gui.tsx`, `src/surfaces/gui-bridge.ts`, and `src/surfaces/lib/gui/**` never import `bun:sqlite`, bare or non-lazy `node:*` builtins, or `@opentui/*`; `dist/gui-experimental.cjs` evaluates cleanly in a strict 3-arg `new Function("require", "module", "exports", code)` window sandbox with zero top-level `node:*`/`electron` requires, zero executable `__dirname`/build-host path leaks, and zero dynamic `import()`, loading `node:*` lazily only inside `main(ctx)`.
3. **Pure server bundle, LOC & empty-catch ceilings:** `dist/session-archive.ts` ships zero non-builtin runtime imports and zero daemon/store/observer/git-intel/ONNX/tokenizer leaks; every active file stays `< 1,000` LOC (`< 400` LOC in `src/git-intel/lib/*.ts`), and bare empty `catch {}` blocks are banned unless annotated `// intentional:`.
4. **Read-only host, zero `eager: true`, & forbidden-store locks:** All external SQLite opens in `src/observers/` pass `{ readonly: true }` with zero `encodeURI()` and zero `-shm`/`-wal` sidecar creation; AST guards permanently ban `.claude/projects/*.jsonl`, `state.vscdb`, `.codex/*.sqlite`, `.codex/sessions/*.jsonl`, `userdata/{secrets,clerk}`, Steward OAuth/credential/auth-state files, and any `eager: true` / `antigravity/alwaysLoad` MCP emission.
5. **25-object schema, `ADR-007..014`, 13-method IPC & packaging parity:** `test/boundaries.test.ts` checks `control-plane.sqlite` (`24` objects) + `vectors.sqlite` (`memory_chunk`), `EQL-1..5` registry parity, `GLOSSARY.md` purity, `CONTROL-PLANE-BLUEPRINT.md` DDL parity, zero volatile sibling line citations across `ADR-007..014` & blueprint, deletion of `hub-tab.tsx`, exact `13` live `DaemonIpc` methods, `package.json` `bin`/`files`/`exports`, and `scripts/local-build.mjs list` completeness.
