---
id: RF-SUB-10
name: RF-SUB-10-e3-architecture-remediation-and-patterns
kind: research
uri: hm://coding-projects/hivemind-substrate/research/RF-SUB-10
title: "Epic E3 Architecture Remediation, Deep-Module Enforcement, Desktop GUI Sandbox, Clean-Room Patterns & Blast-Radius Ledger"
description: "Verifies dependency-cruiser@18.9.0 Bun/TS deep-module rules, OpenCode v2.4.4 oc://renderer and main(ctx) Ipc boundaries, clean-room patterns, the 111-file live AST/cycle/WIP inventory, BR-1..BR-10 cutover risks, single-glossary custody, and 6 structural enforcement rules for Epic E3."
chain: e3-architecture-remediation
parent: RF-SUB-09-pm-ux-pivot-and-dec-settlement.md
status: complete
date: 2026-12-06
owner: planner
depends_on:
  - RF-SUB-01
  - RF-SUB-02
  - RF-SUB-03
  - RF-SUB-04
  - RF-SUB-05
  - RF-SUB-06
  - RF-SUB-07
  - RF-SUB-08
  - RF-SUB-09
  - SPEC-E3-01
  - ADR-007
  - ADR-008
---

# RF-SUB-10: Epic `E3` architecture remediation, deep-module enforcement, Desktop GUI sandbox & blast-radius ledger

Primary-source research and empirical codebase audit grounding [`CONTROL-PLANE-BLUEPRINT.md`](../architecture/CONTROL-PLANE-BLUEPRINT.md) for Epic `E3` ([`SPEC-E3-01`](../SPEC.md), accepted [`ADR-007`](../architecture/ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md) and [`ADR-008`](../architecture/ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md), preserved [`ADR-004`](../architecture/ADR-004-hybrid-daemon-and-steward-coplugin-boundary.md) and [`ADR-005`](../architecture/ADR-005-acp-registry-hybrid-and-tiered-harness-rollout.md)).

Every load-bearing claim below carries an explicit evidence tag:
- **`[VERIFIED]`** — directly executed, parsed, or inspected in the live repository, installed `node_modules`, npm registry, or cached reference checkouts during this audit.
- **`[CITED]`** — drawn from an existing primary-source dossier (`RF-SUB-01..09`), approved specification (`SPEC-E3-01`), or accepted ADR (`ADR-004`, `ADR-005`, `ADR-007`, `ADR-008`).
- **`[ASSUMED]`** — bounded design expectation pending Wave 1–3 runtime verification.

---

## 1. Reuse-first audit of `RF-SUB-01..09` (read-first disposition)

Per the read-first rule, prior research dossiers were audited against Epic `E3` before opening new investigation paths:

| Dossier | Prior Established Evidence | Current Epic `E3` Status |
|---|---|---|
| `RF-SUB-01..03` | Live `opencode.db` and `index.sqlite` call forensics (`WorkingSetValve` negative ROI, `DELETE`-on-read FTS rebuilds, dead E1 tables) `[CITED]`. | **Retained as root-cause evidence** backing `ADR-007` retirement of `WorkingSetValve`, `substrate.resolve`, and raw transcript mirroring `[CITED]`. |
| `RF-SUB-04` | Codebase monolith inventory, Steward `NATIVE_CONSUMED_KEY` hook collision, read-only `opencode.db` (`session_part`, UTF-16BE `kv`) and T3 `statev2.sqlite` schemas `[CITED]`. | **Partially superseded** on LOC/monolith counts (all `>= 1,000`-LOC files were split in E2; live baseline re-measured in §2.3 below); read-only `opencode.db` and T3 schemas remain valid `[VERIFIED]`. |
| `RF-SUB-05..07` | External harness SDKs, T3 `Orchestrator -> EventSink -> EffectOutbox`, OpenCode `v2.4.x` contracts, E2 44-table DDL, native engines (`web-tree-sitter`, `@ast-grep/napi`, `sqlite-vec`) `[CITED]`. | **Superseded on E2 storage & AST stack** by `ADR-007` (16-table + `hivemind_fts` `~/.hivemind/control-plane.sqlite`, zero custom AST/PageRank/vectors); harness protocol facts and `DEC-02` co-plugin boundary remain valid `[CITED]`. |
| `RF-SUB-08` | ACP Agents Registry (`46` agents, `quarantine.json`, `v1-verified` matrix, `sha256` pins) vs Steward (`@hivemind/acp-contract` hybrid strategy) `[CITED]`. | **Preserved verbatim** under `ADR-005` and `packages/acp-contract/` (`5` files / `1,011` LOC) `[VERIFIED]`. |
| `RF-SUB-09` | Dual-persona human UX critique and `DEC-01..06` settlement `[CITED]`. | **Superseded on OpenTUI surface** by `ADR-008` (`D6` retires all `15` OpenTUI files in Wave 3 in favor of OpenCode Desktop `./gui-experimental` + `hivemind` CLI); dual-persona ban on mechanical telemetry remains active `[CITED]`. |

---

## 2. Investigation stream (empirical codebase, host & reference probes)

### 2.1 `dependency-cruiser@18.9.0` legitimacy, Rule 1 `^src/[^/]+/` bug & 5 Bun/ESM/TS fixes

1. **Package legitimacy and runtime check `[VERIFIED]`:** Querying npm via `npm view dependency-cruiser version dist-tags.latest engines --json` returned `version: "18.9.0"`, `dist-tags.latest: "18.9.0"`, and `engines: { "node": "^22||^24||>=26" }`. The package aligns directly with the `setup-ts-deep-modules` template (`PACKAGES_ROOT` depth-2 entrypoints, private internals inside subfolders such as `lib/`).
2. **Rule 1 (`entrypoint-boundary-from-app`) blind spot under `PACKAGES_ROOT = "src"` `[VERIFIED]`:**
   - The stock `setup-ts-deep-modules` template (`dependency-cruiser.config.cjs`) assumes `PACKAGES_ROOT = "src/packages"`, where Rule 1 sets `from: { pathNot: "^src/packages/" }` and Rule 2 sets `from: { path: "^src/packages/([^/]+)/" }`.
   - When `PACKAGES_ROOT` is set to `"src"`, flat depth-1 files directly under `src/` (`src/plugin.ts`, `src/cli.ts`, `src/cli-renderers.ts`, `src/rpc.ts`, `src/gui.tsx` — all present during Waves 1–2) match `^src/` so Rule 1 ignores them, yet lack a second path segment so Rule 2 (`^src/([^/]+)/`) also ignores them. Any flat file under `src/` could therefore deep-import `src/core/lib/*` unchecked.
   - **Required fix `[VERIFIED]`:** Change Rule 1's exclusion to `from: { pathNot: "^src/[^/]+/" }`. Depth-1 files under `src/`, root files (`index.ts`), `scripts/`, and root `test/` tests all fall cleanly under Rule 1, while depth-2+ files inside `src/<pkg>/` fall under Rules 2–3.
3. **Depth-2 entrypoint harmonization for `src/surfaces/` `[VERIFIED]`:**
   - `SPEC-E3-01` §6.4 originally drafted `src/surfaces/gui/index.tsx` (depth 3 under `src/`), which matches `PACKAGE_INTERNALS = ^src/[^/]+/[^/]+/` and would be rejected as a private internal by Rule 1/Rule 2.
   - Placing both surface entrypoints at depth 2 — `src/surfaces/opencode.ts` and `src/surfaces/gui.tsx` — with private internals under `src/surfaces/lib/opencode/` and `src/surfaces/lib/gui/` (plus an explicit layering rule forbidding cross-imports between `lib/opencode/` and `lib/gui/`) preserves one uniform depth-2 rule across all 7 modules with zero regex exceptions.
4. **Five Bun / ESM / TypeScript configuration fixes required for `hivemind-substrate` `[VERIFIED]`:**
   - **Fix 1 (`bun:*` built-in specifier handling):** `enhanced-resolve` inside `dependency-cruiser` recognizes Node built-ins (`node:*`), not Bun built-ins (`bun:sqlite`, `bun:test`). Configure `options.doNotFollow: { path: ["node_modules", "^bun:"] }` and `options.exclude: { path: ["^bun:"] }` (or `core` ignore) so `bun:sqlite` does not trigger false unresolvable-module errors while still remaining visible to `forbidden` rules targeting `to: { path: "^bun:sqlite$" }`.
   - **Fix 2 (Bun/TS `allowImportingTsExtensions` + `verbatimModuleSyntax` resolution):** Root `tsconfig.json` enables `"moduleResolution": "bundler"`, `"allowImportingTsExtensions": true`, and `"verbatimModuleSyntax": true`, and source files use explicit `.ts`/`.tsx` extensions. Set `tsPreCompilationDeps: true` (so `import type` edges are resolved and can be separated via `dependencyTypesNot: ["type-only"]` where appropriate), `tsConfig: { fileName: "tsconfig.json" }`, `enhancedResolveOptions.extensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"]`, and `extensionAlias: { ".js": [".ts", ".tsx", ".js"], ".jsx": [".tsx", ".jsx"] }`.
   - **Fix 3 (`.dependency-cruiser.cjs` under `"type": "module"`):** `package.json` sets `"type": "module"`. The configuration file must use the `.cjs` extension so `module.exports` executes cleanly without `ERR_REQUIRE_ESM`.
   - **Fix 4 (Multi-root scan covering `packages/acp-contract/` and root `test/`):** Invoke `depcruise src packages index.ts test` (with `packages/acp-contract/` enforcing zero imports outside `^packages/acp-contract/`). Scanning root `test/` ensures Rule 1 (`^src/[^/]+/`) enforces public-seam imports for both co-located `src/<pkg>/tests/` and root `test/*.test.ts`.
   - **Fix 5 (3-Wave scoped ratchet + `cache: false`):** Live `src/` currently contains 2 file cycles and 3 directory cycles (§2.3). Running unscoped `no-circular` in Wave 1 fails immediately on frozen E2 code. Scope `dependency-cruiser` rules to Wave 1 packages (`core|store|git-intel|cli` + `packages/acp-contract`) in Ticket `E31-01`, expand in Wave 2 (`+observers|daemon|surfaces/opencode.ts`), and drop the ratchet scope in Wave 3 for 100% global enforcement. Set `cache: false` in `options` so cached dependency graphs never mask newly introduced cycles.

### 2.2 OpenCode `v2.4.4` Desktop `oc://renderer` sandbox, `main(ctx)` `Ipc.define`, 4 bundler/runtime traps & Steward symbol anchors

Direct inspection of installed `node_modules/@opencode/plugin@2.4.4/package.json`, `dist/gui/{modules.js,vite.js,plugin.d.ts,main.d.ts,core.d.ts,context.d.ts}`, `opencode@v2` (`packages/desktop/src/main/{windows/headers.ts,extension/module.ts,extension/archive.ts}`, `packages/gui-extensions/README.md`), live `dist/gui-experimental.cjs`, and sibling `hivemind-steward-oc-devin-dev` confirmed the exact Desktop execution model:

1. **Dual-process `./gui-experimental` execution boundary `[VERIFIED]`:**
   - OpenCode loads one single-chunk CommonJS bundle (`dist/gui-experimental.cjs`) via `new Function("require", "module", "exports", source)` in **two distinct processes**:
     - **Electron Main (`main(ctx)`):** Provides `pluginSharedModules` (`effect`, `@opencode/plugin/gui`, `@opencode/plugin/gui/main`, `@opencode/plugin/rpc`, `@opencode/schema/rpc`, `@opencode/client`, `@opencode/client/effect`), `electron`, and Node built-ins (`isBuiltin(name)`), while substituting inert placeholders for `pluginWindowModules` (`packages/desktop/src/main/extension/module.ts`, `node_modules/@opencode/plugin/dist/gui/modules.js`).
     - **Electron Renderer Window (`setup(ctx)` at `oc://renderer`):** Runs in a browser-sandboxed window at origin `oc://renderer` (`packages/desktop/src/main/windows/headers.ts`). It provides **only** `pluginSharedModules` and `pluginWindowModules` (`solid-js`, `solid-js/web`, `solid-js/store`, `@opencode/plugin/gui/{file,review,browser}`, `@opencode/client/solid`). It provides **no** `node:*` built-ins and **no** `electron`, and cannot read `~/.hivemind/daemon.json` or `~/.hivemind/token` from disk.
2. **`Ipc.define` main-to-window bridge `[VERIFIED]`:**
   - `Ipc.define({ id: "hivemind-substrate.daemon", state, methods, events })` (`node_modules/@opencode/plugin/dist/gui/core.d.ts`) uses `Schema` from `"effect"` (`"effect": "4.1.0"` in `node_modules/@opencode/plugin/package.json`).
   - `main(ctx)` calls `ctx.provide(DaemonIpc, impl)` to read `~/.hivemind/{daemon.json,token}`, check daemon health, spawn `hivemind daemon start` when stopped, perform Bearer-authenticated loopback HTTP requests and `fetch`-based SSE streaming to `127.0.0.1:<port>`, and push state/events to windows via `provider.changed()` / `provider.emit()`.
   - `setup(ctx)` calls `ctx.main(DaemonIpc)` — keeping the bearer token, filesystem reads, child-process spawns, and all `node:*` modules completely out of `oc://renderer`.
3. **Four verified bundler and runtime traps `[VERIFIED]`:**
   - **Trap 1 — Top-level `require("node:*")` crashes the renderer window:** Inspecting the live `dist/gui-experimental.cjs` with `rg` showed four top-level requires: `require("@opencode/plugin/gui")`, `require("node:path")`, `require("solid-js")`, and `require("solid-js/web")`. The `node:path` leak originates in `src/control/intent-router.ts` and `src/control/action-dispatch.ts` and was previously masked by `if (id === "node:path") return path` in `test/boundaries.test.ts`. In E3, `src/core/index.ts` must have zero `node:*` or `bun:*` imports (isolating `node:crypto` into `src/core/crypto.ts`), and `src/surfaces/gui.tsx` must load Node built-ins strictly via lazy `require("node:*")` inside `main(ctx)` — never at module top level.
   - **Trap 2 — Dynamic `import(...)` breaks single-chunk CJS loading:** `node_modules/@opencode/plugin/dist/gui/vite.js` requires `inlineDynamicImports: true` because OpenCode loads exactly one CommonJS chunk (`guiBuildResult.outputs.length === 1`) inside `new Function("require", "module", "exports", source)`. Any `import(...)` surviving into `dist/gui-experimental.cjs` fails either chunk-count checks or runtime evaluation.
   - **Trap 3 — Babel `onLoad` filter and `jsxImportSource` mismatch:** Root `tsconfig.json` specifies `"jsxImportSource": "@opentui/solid"` (for Wave 1–2 TUI compatibility), and `scripts/build.ts` currently matches `/[\\/]src[\\/](?:gui\.tsx|gui[\\/].*\.tsx)$/`. Under Epic E3, GUI compilation requires: (a) a dedicated `tsconfig.gui.json` (`"jsxImportSource": "solid-js"`, DOM `lib`, `"effect": "4.1.0"` devDep) chained into `package.json` `typecheck` and `prepublishOnly`, and (b) updating `scripts/build.ts`'s Babel filter to `/[\\/]src[\\/]surfaces[\\/](?:gui\.tsx|lib[\\/]gui[\\/].*\.tsx)$/`.
   - **Trap 4 — `oc://renderer` cross-origin and shared `effect` module identity:** `packages/desktop/src/main/windows/headers.ts` confirms `oc://renderer` is cross-origin to loopback servers (`127.0.0.1`), and `packages/desktop/src/main/extension/module.ts` requires `"effect"` to remain external (provided by `pluginSharedModules`) so `Schema` / `Ipc` instances match the host's copy. Bundling a private copy of `effect` breaks schema identity across the IPC bridge.
4. **Steward live symbol anchors (symbol-named, zero volatile line numbers) `[VERIFIED]`:**
   - `../hivemind-steward-oc-devin-dev/src/gui.tsx`: exports `STEWARD_ACP_SETTINGS_PAGE_ID = "steward-acp-harnesses"` and registers `SettingsPage` + `Command` (`steward-acp-harnesses-runtime`, `steward-acp-harnesses-env`) — Substrate's `3:Setup & Harnesses` tab can link users directly to Steward's settings page via `ctx.layout.settings("steward-acp-harnesses")` without duplicating Steward's OAuth UI.
   - `../hivemind-steward-oc-devin-dev/src/opencode/runtime/mcp-bridge-session.ts`: `openRuntimeSessionMcpBridge` contains three subagent-bridge early returns (`runtime.options.subagentPort === undefined`, `!isBridgeEnabled(runtime.options.bridge)`, and `!hasSameProviderCustomAgents(...)` under `bridge === "same-provider-auto"`) alongside `isClosedOrDeleted` and `sessionAcceptsHttpMcp`. Line numbers in this sibling file already shifted during Steward's Plan 05 commits; all E3 docs and tickets must reference symbol names only (`openRuntimeSessionMcpBridge`, `sessionAcceptsHttpMcp`, `isBridgeEnabled`, `hasSameProviderCustomAgents`), never line numbers.
   - `../hivemind-steward-oc-devin-dev/src/opencode/harness-auth-state.ts` & `packages/acp-contract/steward-kv.ts`: `AUTH_STATE_PREFIX = "auth-state/"` is a logical key prefix inside OpenCode's `kv` SQLite table (`StewardAuthStateRecord`: `{ harness, state: "signed-in" | "signed-out", recordedAt, authEpoch }`, containing zero secrets or OAuth tokens). Disk-based OAuth credential files live separately under `<osDataDir>/hivemind-steward-oc-devin/accounts/`.

### 2.3 Complete live codebase inventory (`111` active TS/TSX files, `38` test files, `57` WIP paths) & live Tarjan SCC cycles

Measured directly against the working tree (`HEAD = d09e7e7`, Wave 0 committed at `9995c7d`, `archive/e2-baseline` pinned at `e00d212`, plus pre-existing uncommitted Desktop GUI/TUI WIP) via TypeScript Compiler API AST scan and `git status --porcelain -uall` `[VERIFIED]`:

#### Active source inventory (`111` TS/TSX files / `43,061` LOC; `108` total files under `src/`)

| Location | TS/TSX Files | LOC | Extra Non-TS Files | Wave Disposition |
|---|---:|---:|---|---|
| `packages/acp-contract/` | 5 | 1,011 | — | **KEEP** (flat zero-dep leaf package; `./acp-contract`) |
| `index.ts` | 1 | 11 | — | **MIGRATE W2** (re-export `./src/surfaces/opencode.ts`) |
| `tui.tsx` | 1 | 549 | — | **DELETE W3** (`D2`/`D6`) |
| `src/(root)` (`cli.ts`, `cli-renderers.ts`, `gui.tsx`, `plugin.ts`, `rpc.ts`) | 5 | 1,953 | — | **DELETE W2** (`cli.ts`, `cli-renderers.ts`, `plugin.ts`); **DELETE W3** (`gui.tsx`, `rpc.ts`) |
| `src/archive/` | 10 | 2,154 | — | **FREEZE W1 -> DELETE W2** (44 `src/` callers; 62 incl. tests/scripts) |
| `src/changes/` | 8 | 3,960 | — | **SALVAGE W1 -> DELETE W2** (4 `src/` callers; 6 incl. `scripts/trace-live.ts` & test) |
| `src/honeycomb/` | 12 | 6,241 | `AGENTS.md` (25) | **SALVAGE `cochange` W1 -> DELETE W2** (17 `src/` callers; 32 incl. tests/scripts) |
| `src/spine/` | 5 | 2,002 | — | **SALVAGE UTF-16BE/`session_part` W2 -> DELETE W2** |
| `src/viewports/` | 13 | 6,048 | `AGENTS.md` (25) | **SALVAGE cache-safe helpers W2 -> DELETE W2** |
| `src/governance/` | 5 | 1,902 | — | **SALVAGE `closeout-gate` W1/W2 -> DELETE W2** |
| `src/kb/` | 3 | 901 | — | **SALVAGE `error-patterns` W1/W2 -> DELETE W2** |
| `src/registry/` | 2 | 1,146 | — | **RELOCATE INTO `src/observers/` W2 -> DELETE W2** |
| `src/opencode/` | 5 | 2,109 | — | **REPLACE WITH `src/surfaces/opencode.ts` W2 -> DELETE W2** |
| `src/daemon/` (`6` core + `6` `adapters/`) | 12 | 4,960 | `AGENTS.md` (26) | **REWRITE IN PLACE W2** (delete `adapters/`, `native-engines.ts`, `effect-worker.ts`) |
| `src/control/` | 7 | 2,971 | — | **SALVAGE `sanitize-human`/`handoff` W1 -> DELETE W3** (`0` backend imports) |
| `src/gui/` | 3 | 877 | `styles.css` (262) | **REPLACE WITH `src/surfaces/gui.tsx` W3 -> DELETE W3** (`0` backend imports) |
| `src/tui/` | 14 | 4,266 | — | **DELETE W3** (`14` files + `tui.tsx` = `15` files / `4,815` LOC; `0` backend imports) |
| **Total** | **111** | **43,061** | **4 files (338 lines)** | Converges to `packages/acp-contract` + `7` acyclic `src/` deep modules |

#### Live Tarjan SCC cycles verified in AST `[VERIFIED]`

- **File-level cycles (`2`):**
  1. `src/honeycomb/skeleton-renderer.ts` <-> `src/honeycomb/ts-bun-analyzer.ts` — eliminated by Wave 2 deletion of `src/honeycomb/`.
  2. 6-file star cycle `src/daemon/adapters/{index,acp-generic,claude-code,codex,cursor,t3code}.ts` — eliminated in Wave 2 by extracting shared contracts into `src/observers/lib/adapter-shared.ts` and deleting `src/daemon/adapters/`.
- **Directory-level cycles (`3`):**
  1. `src/archive` <-> `src/cli-renderers.ts` <-> `src/honeycomb` <-> `src/spine` <-> `src/viewports` (5-node tangle) — eliminated in Wave 2.
  2. `src/governance` <-> `src/kb` — eliminated in Wave 2.
  3. `src/control` <-> `src/rpc.ts` — eliminated in Wave 3.
- **UI -> Backend isolation proof `[VERIFIED]`:** Static AST scan across all legacy UI files (`tui.tsx`, `src/tui/*`, `src/gui.tsx`, `src/gui/*`, `src/control/*`, `src/rpc.ts`) confirmed **`0` imports** into any of the 12 backend directories deleted in Wave 2 (`UI -> Backend edges: []`). Legacy UI compiles untouched throughout Wave 2.

#### Live `test/` inventory (`38` files = `34` `.ts` + `4` `test/fixtures/tier2-wire/*`) `[VERIFIED]`

- **Retain & migrate incrementally (Waves 1–3) (`6` files + `4` fixtures):** `test/boundaries.test.ts` (evolved every wave), `test/acp-registry.test.ts` (repoint to `src/observers/` in W2), `test/realdb.test.ts` (repoint to Adaptive Read-Only Opener in W2), `test/tier2-adapters.test.ts` + `test/fixtures/tier2-wire/{README.md,claude-code-hooks.json,codex-app-server.json,cursor-hooks.json}` (repoint to `src/observers/` & `/hooks/*` in W2), `test/helpers.ts` (prune E1/E2 helpers in W2), `test/gui-plugin.test.ts` (replace with E3 `src/surfaces/gui.tsx` tests in W3).
- **Retire in Wave 2 alongside backend mass hard-delete (`21` files):** `test/ast-skeleton.test.ts`, `test/brief.test.ts`, `test/compaction-continuity.test.ts`, `test/continuity.test.ts`, `test/daemon-live-gate.test.ts`, `test/governance-closeout-kb.test.ts`, `test/governance-l2.test.ts`, `test/intel-tools.test.ts`, `test/live-gate-e20.test.ts`, `test/normalize.test.ts`, `test/outbox-wal.test.ts`, `test/pagerank-cochange.test.ts`, `test/persist.test.ts`, `test/plugin.test.ts`, `test/primitives.test.ts`, `test/rrf-recall.test.ts`, `test/semantic-digest.test.ts`, `test/snapshots-spills.test.ts`, `test/source.test.ts`, `test/trace-action.test.ts`, `test/valve.test.ts`. *(Replaced by new E3 public-seam tests in Waves 1–2.)*
- **Retire in Wave 3 alongside legacy UI hard-delete (`7` files):** `test/cockpit-control.test.ts`, `test/gate2-regressions.test.ts`, `test/handoff.test.ts`, `test/tui-cli.test.ts`, `test/tui-rpc.test.ts`, `test/visual-render-harness.ts`, `test/visual-ui-verify.test.ts`.

#### Live uncommitted WIP inventory (`57` pre-cleanup expanded paths -> archived to `archive/e2-gui-wip` `1150534`) `[VERIFIED]`

- **Post-cleanup clean `main` resolution (`D7-4`, `D7-5`, `decisions.tsv` `#23`):** All `39` code/test/build WIP paths (`22` modified tracked + `16` untracked `src/`/`test/` + `scripts/babel.d.ts`) were archived cleanly to local Git ref **`archive/e2-gui-wip`** (`1150534`) and cleaned from `main` so Wave 1 starts with **`100` active TS/TSX files (`39,483` LOC)** and **`0` dirty code/test/config files** (reusable `D2` files retrievable via `git show archive/e2-gui-wip:<path>`). The manual package-legitimacy waiver for `dependency-cruiser@18.9.0` (`E31-01`) was approved. Historical pre-cleanup breakdown preserved below for provenance:
- **Modified tracked (`22` files, archived at `1150534`):** `package.json`, `scripts/build.ts`, `src/control/{action-dispatch,cockpit-state}.ts`, `src/kb/reference-pins.ts`, `src/opencode/cockpit-rpc.ts`, `src/rpc.ts`, `tui.tsx`, `src/tui/{actions-tab,agents-tab,cockpit-view,commands,harnesses-tab,host-bridge,panel,sidebar,status,timeline-tab}.tsx`, `test/{boundaries,cockpit-control,tui-cli,tui-rpc}.test.ts`.
- **Untracked legacy GUI/TUI/test WIP (`16` files, archived at `1150534`):** `src/control/{cockpit-types,sanitize-human,workspace-insights}.ts` (`3`), `src/gui.tsx` (`1`), `src/gui/{cockpit-panel.tsx,cockpit-tabs.tsx,css.d.ts,styles.css}` (`4`), `src/opencode/workspace-probe.ts` (`1`), `src/tui/{inspector-pane,overview-tab,steering-bar}.tsx` (`3`), `test/{gate2-regressions.test,gui-plugin.test,visual-render-harness,visual-ui-verify.test}.ts` (`4`).
- **Untracked build helper (`1` file, archived at `1150534` for Wave 3 reuse):** `scripts/babel.d.ts` (type declarations required by `scripts/build.ts` Solid-DOM bundle).
- **Planning docs (`2` files, committed on `main`):** `.planning/UI-SPEC.md`, `.planning/architecture/hivemind-substrate-first-principles-redesign.md`.
- **Untracked protected/forensic owner artifacts (`16` files — NEVER MODIFY, STAGE, OR DELETE):** `session-0f02ab71-744d-4f55-a66f-70ad1731f3ff.md`, `session-1d2da931-e99b-4b39-8688-29022520ae6f.md`, `7` files under `.planning/human-used-prompting/self-validation-criticism/**`, and `7` untracked screenshots under `.planning/screenshots/**` (`8` total on disk incl. `1` tracked).

### 2.4 Blast-radius ledger (`BR-1..BR-10`) `[VERIFIED]`

| ID | Verified Hazard & Evidence | Failure Mode if Unmitigated | Wave-Locked Mitigation |
|---|---|---|---|
| `BR-1` | `src/archive/` has **44** internal `src/` callers (**62** incl. tests/scripts). | Deleting `src/archive/` in Wave 1 breaks `spine`, `honeycomb`, `viewports`, `changes`, `opencode`, `daemon`, `cli.ts`, and `tsc`. | Freeze all legacy E2 dirs in Wave 1 (`0` legacy deletions); hard-delete `src/archive/` in Wave 2 after backend cutover. |
| `BR-2` | `src/honeycomb/` has **17** internal `src/` callers (**32** incl. tests/scripts) + `skeleton-renderer <-> ts-bun-analyzer` cycle. | Early deletion breaks `opencode`, `viewports`, `governance`, `daemon`, `cli.ts`. | Salvage polyglot `cochange.ts` logic into `src/git-intel/lib/cochange.ts` in Wave 1; delete `src/honeycomb/` in Wave 2. |
| `BR-3` | `src/changes/` has **4** internal `src/` callers (**6** incl. `scripts/trace-live.ts` and `test/trace-action.test.ts`). | Deleting `src/changes/` breaks `scripts/trace-live.ts` (`package.json` `"trace"` script) and `src/opencode/`. | Salvage SHA-256 hash-chain & materiality logic into `src/git-intel/lib/delta-attr.ts` in Wave 1; delete `src/changes/` + `scripts/trace-live.ts` in Wave 2; drop `"trace"` script in Wave 3. |
| `BR-4` | `src/cli.ts` shadows `src/cli/index.ts` under extensionless relative imports during Waves 1–2. | Importing `"./cli"` or `"../cli"` resolves to legacy `src/cli.ts` instead of new `src/cli/index.ts`. | Use explicit `.ts` imports (`./src/cli/index.ts`) throughout Waves 1–2; delete `src/cli.ts` and `src/cli-renderers.ts` in Wave 2. |
| `BR-5` | `2` live file SCC cycles + `3` live directory SCC cycles fail unscoped `dependency-cruiser`. | Enabling `no-circular` globally in Wave 1 blocks Ticket `E31-01` immediately. | Deploy `.dependency-cruiser.cjs` as a 3-wave scoped ratchet (`E31-01` -> Wave 2 expand -> Wave 3 global); break 6-file adapter cycle via `src/observers/lib/adapter-shared.ts`. |
| `BR-6` | `test/boundaries.test.ts` hard-asserts exact E2 file paths (`CTL0-02..CTL5-03`). | Deleting legacy files in Waves 2–3 fails legacy inventory assertions unless migrated in lockstep. | Keep E2 assertions green in Wave 1 while adding E3 DAG/LOC checks; migrate `CTL0..CTL5` assertions into E3 structural gates in Waves 2 and 3. |
| `BR-7` | `scripts/build.ts` hardcodes `src/plugin.ts`, `src/gui.tsx`, Babel regex `/[\\/]src[\\/](?:gui\.tsx|gui[\\/].*\.tsx)$/`, and `copyFileSync` loops for `tui.tsx`, `src/rpc.ts`, `src/tui/*`, `src/control/*`. | Deleting `src/plugin.ts` (W2) or TUI/control files (W3) crashes `bun run build` with `ENOENT`. | Cut over server entrypoint (`index.ts`, `scripts/build.ts` -> `src/surfaces/opencode.ts`) atomically in Wave 2; cut over GUI entrypoint (`src/surfaces/gui.tsx`), Babel regex, `package.json`, and `bin/install.mjs` atomically in Wave 3. |
| `BR-8` | Live `dist/gui-experimental.cjs` leaks top-level `require("node:path")` from `src/control/` (masked by `test/boundaries.test.ts`). | Crashes OpenCode Desktop window sandbox (`oc://renderer`, no `node:*`). | Keep `src/core/index.ts` 100% browser-safe (`node:crypto` in `src/core/crypto.ts`), confine lazy `require("node:*")` inside `main(ctx)`, and enforce a strict window-sandbox bundle eval test with zero `node:*` stubs. |
| `BR-9` | `57` expanded dirty WIP paths mix `38` code/test WIP edits with `16` untracked protected/forensic owner artifacts and `3` keep files (`scripts/babel.d.ts`, `UI-SPEC.md`, `redesign.md`). | Wholesale cleanup or `git clean` destroys owner artifacts or breaks Wave 3 transition. | Preserve all `16` protected artifacts untouched forever; keep `scripts/babel.d.ts` and planning docs; retire legacy code/test WIP strictly across Waves 2–3 after replacements pass gates. |
| `BR-10` | (a) Naive `/auth-state/i` ban false-positives on `packages/acp-contract/steward-kv.ts` (`auth-state/` KV); (b) `agentmd-deep-init/scripts/verify.sh` scans `.local-builds/<sha64>/**/AGENTS.md`; `local-build.mjs` `completeness()` checks `package.json` `exports`/`bin`/`files`. | False boundary test failures on valid KV schemas, false `verify.sh` failures on cached snapshots, or broken snapshot completeness after file deletions. | Scope Steward OAuth/credential ban strictly to on-disk account/credential paths; account for `.local-builds/` in `AGENTS.md` checks (§3.3); gate `local-build.mjs list` completeness in `test/boundaries.test.ts`. |

---

## 3. Knowledge stream (clean-room patterns, glossary custody & structural rules)

### 3.1 Clean-room comparative patterns (`t3code`, `hivemind-steward`, `opencode-v2`)

1. **From `pingdotgg/t3code@main` (MIT, clean-room pattern study only — zero `effect` runtime imports in `core`/`store`/`daemon`) `[VERIFIED]`:**
   - *Resilient SSE framing (`apps/server/src/eventStreamResponse.ts`):* Emit periodic `: ping\n\n` heartbeats (`20 s`), send `cache-control: no-store, no-transform` and `x-accel-buffering: no` to defeat proxy/runtime buffering, and isolate per-event serialization errors so one malformed event logs a warning without killing the stream. Adopt this exact framing in `src/daemon/lib/sse.ts`.
   - *Shared-checkout worktree guard (`apps/server/src/git/sharedCheckoutGuard.ts`):* Distinguish active runs operating in the same canonical checkout vs linked worktrees before mutating refs or surfacing sibling-collision alerts. Adopt the canonical-path matching discipline inside `src/git-intel/` and `src/core/` collision alerts.
   - *Typed actionable storage errors (`apps/server/src/persistence/DatabaseMaintenance.ts`):* Replace generic SQLite catch-alls with explicit typed failure variants naming the owning PID or path (`DatabaseMissingError`, `DatabaseInUseError`, `DatabaseInspectError`). Adopt typed `ValidationError` / `StoreLockError` / `SchemaDriftError` classes in `src/core/` and `src/store/`.
2. **From sibling `hivemind-steward-oc-devin-dev` `[VERIFIED]`:**
   - *Strict GUI builtin guard (`scripts/build-npm.ts`):* Resolve allowed host modules dynamically from `node_modules/@opencode/plugin/dist/gui/modules.js` and reject disallowed `@opencode/*`, `solid-js/*`, or `effect/*` subpath imports at build time.
   - *Immutable content-addressed snapshot completeness (`scripts/local-build.mjs`):* Keep `package.json` `files`, `exports`, and `bin` statically complete so `node scripts/local-build.mjs list` validates every relative import without drift.
   - *Disjoint co-plugin GUI custody (`src/gui.tsx`):* Respect `STEWARD_ACP_SETTINGS_PAGE_ID = "steward-acp-harnesses"` as Steward's owned OAuth/runtime settings page rather than re-implementing harness auth forms in Substrate.
3. **From `anomalyco/opencode@v2` (`packages/gui-extensions/README.md`, `packages/desktop/src/main/extension/module.ts`) `[VERIFIED]`:**
   - *Two-process `Plugin.define({ main(ctx), setup(ctx) })` + `Ipc.define`:* Keep `setup(ctx)` synchronous, put async fetches in `createLatest`, scope IPC listeners to provider generations via `createKeyed`, never destructure reactive getters (`props.session`, `input.session`), and externalize `"effect"` (`4.1.0`) so host and plugin share one `Schema` instance across the IPC bridge.

### 3.2 Single `GLOSSARY.md` vs `GLOSSARY-MAP.md` verdict `[VERIFIED]`

- **Observed comparison:** Sibling `hivemind-steward-oc-devin-dev` introduced a 7-file `GLOSSARY-MAP.md` (Decision 175) because it carries **205 canonical terms** across 6 active architectural contexts plus a 56-term `legacy/GLOSSARY.md` quarantine. By contrast, `hivemind-substrate` is explicitly a **single bounded context** (`docs/agents/domain.md`), and its aligned `GLOSSARY.md` holds **38 pure domain terms across 66 lines** (`0` file paths, `0` requirement/ADR IDs, `0` retired E1/E2 terms).
- **Verdict (`principle-laziness-protocol`, `principle-minimize-reader-load`):** **Keep one single root `GLOSSARY.md`.** Do **not** create `GLOSSARY-MAP.md` or per-module glossaries in `hivemind-substrate`. Splitting 38 terms across 7 files adds indirection without resolving any term collision.

### 3.3 `agentmd-deep-init` `verify.sh` `.local-builds/` diagnosis `[VERIFIED]`

- Inspecting `/Users/MAC/Documents/coding-projects/.agents/skills/agentmd-deep-init/scripts/verify.sh` confirmed two facts:
  1. `EXCLUDED_DIRS` and the `find . -name AGENTS.md` command exclude `node_modules`, `.git`, `$SCRATCH`, `.worktrees`, and `.agents-md-init`, **but do not exclude `.local-builds/`**.
  2. Live inspection found `20+` copied `AGENTS.md` files inside `.local-builds/<sha64>/{AGENTS.md,src/*/AGENTS.md}` created by `scripts/local-build.mjs` (which copies `package.json` `files` including `AGENTS.md` and `src/`).
- **Consequence & handling:** Running `verify.sh` directly in a repo with `.local-builds/` scans immutable historical build snapshots and emits false warnings/failures against old `AGENTS.md` copies. Until `agentmd-deep-init/scripts/verify.sh` adds `-not -path './.local-builds/*'`, filter `.local-builds/` lines when auditing live repo `AGENTS.md` files (or clean stale snapshots outside active verification) and keep `test/boundaries.test.ts` doc-consistency checks scoped strictly to tracked repo paths.

### 3.4 Six structural enforcement rules (`reflect` -> `principle-encode-lessons-in-structure`) `[VERIFIED]`

Every recurring E1/E2 failure mode converts into an executable gate across `.dependency-cruiser.cjs`, `tsconfig.gui.json`, and `test/boundaries.test.ts`:

1. **Acyclic deep-module enforcement:** `.dependency-cruiser.cjs` 3-wave ratchet (`PACKAGES_ROOT = "src"`, depth-2 entrypoints, private `lib/`, `^src/[^/]+/` Rule 1 fix) paired with a live Tarjan SCC test in `test/boundaries.test.ts`.
2. **Strict GUI window-sandbox runtime eval & typecheck chain:** Chain `tsc -p tsconfig.gui.json --noEmit` into `package.json` `typecheck` and `prepublishOnly`; evaluate `dist/gui-experimental.cjs` in `test/boundaries.test.ts` with a strict window-sandbox `require` stub providing **only** `pluginSharedModules` + `pluginWindowModules` (failing on any top-level `require("node:*")`, `require("electron")`, or dynamic `import(...)`).
3. **Empty `catch {}` ban on E3 production code:** Live scan detected `51` single-line empty `catch {}` blocks across legacy E1/E2 code (directly responsible for the 3-week silent sync freeze in `src/opencode/background-worker.ts`). AST-ban empty `catch {}` blocks in E3 `src/` modules inside `test/boundaries.test.ts` unless annotated with an explicit named recovery comment (`// intentional: ...`) on a documented fail-soft seam.
4. **Universal `{ readonly: true }` observer guard & scoped Steward credential ban:** Extend `test/boundaries.test.ts` so every external SQLite open in `src/observers/**` (including `src/observers/lib/readonly-sqlite.ts`) requires `{ readonly: true }`, retain all 6 `FORBIDDEN_STORE_LITERAL_CHECKS` regexes, and enforce a path-scoped Steward OAuth/credential/secret ban that protects `<osDataDir>/hivemind-steward-oc-devin/accounts/` outside `antigravity-acp/` without false-positiving on `opencode.db`'s `"auth-state/"` KV key prefix.
5. **Exact 16-table + `hivemind_fts` schema & doc-consistency gate:** Initialize a scratch DB via `src/store/index.ts` inside `test/boundaries.test.ts` and assert `sqlite_master` contains the exact 16 canonical base tables + `hivemind_fts` (zero legacy E1/E2 zombie tables), alongside locked constant/path consistency checks.
6. **Packaging & snapshot completeness parity:** Assert `package.json` `exports`, `bin`, and `files` resolve cleanly on disk (`node scripts/local-build.mjs list` exit `0`) and match `scripts/build.ts` entrypoints so deleted legacy modules never break distribution or local snapshots.
