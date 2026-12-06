---
kind: ticket
id: E32-04
uri: hm://coding-projects/hivemind-substrate/tickets/E32-04
phase: cross-harness-observers-mcp-and-receipts
title: "Wave 2 Cutover (index.ts, scripts/build.ts, package.json, .dependency-cruiser.cjs W2) & Mass Hard-Delete of 12 Legacy Backend Dirs/Files + Backend-Coupled Tests"
status: engineering_verified
type: refactor
owner: executor
spec_anchor: .planning/SPEC.md
slices: [VS-2, VS-3]
requirements: [REQ-E3-05, REQ-E3-08, REQ-E3-12]
spec_requirements: [REQ-E3-05, REQ-E3-08, REQ-E3-12]
adr_anchors: [ADR-005, ADR-007]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: [E32-03]
write_lease: [index.ts, scripts/build.ts, package.json, .dependency-cruiser.cjs, test/helpers.ts, test/boundaries.test.ts, test/acp-registry.test.ts, test/realdb.test.ts, test/tier2-adapters.test.ts, .planning/phases/cross-harness-observers-mcp-and-receipts/UAT.md]
file_surface: [index.ts, scripts/build.ts, package.json, .dependency-cruiser.cjs, test/helpers.ts, test/boundaries.test.ts, test/acp-registry.test.ts, test/realdb.test.ts, test/tier2-adapters.test.ts, src/archive/, src/changes/, src/honeycomb/, src/spine/, src/viewports/, src/governance/, src/kb/, src/registry/, src/opencode/, src/daemon/adapters/, src/daemon/native-engines.ts, src/daemon/effect-worker.ts, src/daemon/daemon-ctl.ts, src/daemon/mcp.ts, src/daemon/server.ts, src/plugin.ts, src/cli.ts, src/cli-renderers.ts, scripts/trace-live.ts, .planning/phases/cross-harness-observers-mcp-and-receipts/UAT.md]
code_anchors: [index.ts, scripts/build.ts, package.json, .dependency-cruiser.cjs]
test_anchors: [test/boundaries.test.ts, test/acp-registry.test.ts, test/realdb.test.ts, test/tier2-adapters.test.ts]
proves: "bun run typecheck && bun run lint:boundaries && bun run build && bun run test && ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts && node scripts/local-build.mjs list"
validation_grep: "ACTIVE_WAVE = 2|surfaces/opencode|readonly: true|ARCHIVE_REAL_DB @ .dependency-cruiser.cjs index.ts scripts/build.ts test/boundaries.test.ts test/realdb.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW-E3.md, .planning/research/RF-SUB-10-e3-architecture-remediation-and-patterns.md]
tdd: true
github_issue: null
---

# E32-04: Wave 2 Cutover (`index.ts`, `scripts/build.ts`, `package.json`, `.dependency-cruiser.cjs` W2) & Mass Hard-Delete of 12 Legacy Backend Dirs/Files + Backend-Coupled Tests

## Requirements / user outcome

- **Requirements:** `REQ-E3-05`, `REQ-E3-08`, `REQ-E3-12` · **Slices:** `VS-2`, `VS-3` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-005`, `ADR-007`
- **Outcome:** Cut over the server entrypoint (`index.ts` -> `./src/surfaces/opencode.ts`, `scripts/build.ts` -> `dist/session-archive.ts`, `package.json` `"substrate": "bun src/cli/index.ts"`, drop `"trace"`, add `"dist/session-archive.ts"` to `"files"`), advance `.dependency-cruiser.cjs` to `ACTIVE_WAVE = 2` (covering `core|store|git-intel|observers|daemon|cli|surfaces/opencode`), migrate `test/{boundaries,acp-registry,realdb,tier2-adapters}.test.ts` + `test/helpers.ts`, hard-delete all 12 retired legacy backend dirs/files + all 25 backend-coupled legacy tests cleanly on `main` (while keeping legacy `tui.tsx`/`src/tui/*`/`src/control/*`/`src/rpc.ts` compiling until `E33-03`), pass the opt-in `ARCHIVE_REAL_DB=1` live host DB smoke drive (`>= 95%` Steward FK join, `0` `-shm`/`-wal`), and close Wave 2 with `UAT.md`.

## Scope / non-goals

- **Included:**
  - Modify: `index.ts`, `scripts/build.ts` (server entry -> `src/surfaces/opencode.ts`), `package.json` (update `"substrate"`, drop `"trace"`, add `"dist/session-archive.ts"` to `"files"`), `.dependency-cruiser.cjs` (`ACTIVE_WAVE = 2`), `test/helpers.ts` (prune E1/E2 helpers), `test/{boundaries,acp-registry,realdb,tier2-adapters}.test.ts` (narrow `CTL5-01` bundle check to forbid `["src/daemon/index.ts", "src/daemon/lib/", "bun:sqlite", "src/store/", "src/observers/", "src/git-intel/"]`, drop retired backend `CTL*` checks, split `CTL2-02` `src/viewports/` checks while retaining `src/control/handoff.ts`, enforce `{ readonly: true }` AST guard across `src/observers/**` + `surfaces/opencode.ts` isolation, expand empty-`catch {}` ban + Tarjan SCC to Wave 2 E3 scope).
  - Hard-delete 12 legacy backend dirs/files: (1) `src/archive/` (`10`), (2) `src/changes/` (`8`), (3) `src/honeycomb/` (`12` TS + `AGENTS.md`), (4) `src/spine/` (`5`), (5) `src/viewports/` (`13` TS + `AGENTS.md`), (6) `src/governance/` (`5`), (7) `src/kb/` (`3`), (8) `src/registry/` (`2`), (9) `src/opencode/` (`4`), (10) `src/daemon/{adapters/,native-engines.ts,effect-worker.ts,daemon-ctl.ts,mcp.ts,server.ts}`, (11) `src/plugin.ts`, `src/cli.ts`, `src/cli-renderers.ts`, (12) `scripts/trace-live.ts`.
  - Hard-delete 25 retired backend-coupled test files: `test/{ast-skeleton,brief,cockpit-control,compaction-continuity,continuity,daemon-live-gate,governance-closeout-kb,governance-l2,handoff,intel-tools,live-gate-e20,normalize,outbox-wal,pagerank-cochange,persist,plugin,primitives,rrf-recall,semantic-digest,snapshots-spills,source,trace-action,tui-cli,tui-rpc,valve}.test.ts`.
  - Create `.planning/phases/cross-harness-observers-mcp-and-receipts/UAT.md`.
- **Excluded (non-goals):**
  - Deleting `tui.tsx`, `src/tui/*`, `src/control/*`, or `src/rpc.ts`, or cutting over `./gui-experimental` (deferred to `E33-03`).
  - Modifying `../hivemind-steward-oc-devin-dev` or global/parent `opencode.json`.

## Blocked by

- `E32-03`

## Owner / write set

- **Owner role:** `executor` (`tdd` red -> green -> refactor)
- **Write lease:** `index.ts`, `scripts/build.ts`, `package.json`, `.dependency-cruiser.cjs`, `test/helpers.ts`, `test/{boundaries,acp-registry,realdb,tier2-adapters}.test.ts`, deletion of the 12 legacy backend dirs/files and 25 backend-coupled test files, `.planning/phases/cross-harness-observers-mcp-and-receipts/UAT.md`
- **Shared-write serialization:** Advances `package.json`, `.dependency-cruiser.cjs`, `scripts/build.ts`, and `test/boundaries.test.ts` to Wave 2 before `E33-01` and `E33-03`.

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun run typecheck && bun run lint:boundaries && bun run build && bun run test && ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts && node scripts/local-build.mjs list`
- **Failing direction (RED):** Fails if any deleted legacy backend file survives; if `dist/session-archive.ts` contains `src/daemon/index.ts`, `src/daemon/lib/`, `bun:sqlite`, or non-builtin/native imports; if `test/boundaries.test.ts` permits non-`{ readonly: true }` SQLite opens in `src/observers/**`; if `ARCHIVE_REAL_DB=1` creates `-shm`/`-wal` in host DBs or achieves `< 95%` Steward FK join; or if legacy `tui.tsx`/`src/tui/*`/`src/control/*`/`src/rpc.ts` fail `tsc` or `build`.
- [x] `REQ-E3-12`: `index.ts`, `scripts/build.ts`, `package.json`, and `.dependency-cruiser.cjs` (`ACTIVE_WAVE = 2`) cut over cleanly to `src/surfaces/opencode.ts` -> `dist/session-archive.ts` with all 12 legacy backend dirs/files and 25 retired tests deleted and zero `E3.3` UI compilation breakages.
- [x] `REQ-E3-05` / `REQ-E3-08`: Migrated `test/boundaries.test.ts` enforces `{ readonly: true }` across `src/observers/**`, narrowed `dist/session-archive.ts` / `surfaces/opencode.ts` isolation, and Wave 2 Tarjan SCC + empty-`catch {}` gates; `test/{acp-registry,tier2-adapters}.test.ts` pass against `src/observers/` and `src/daemon/`.
- [x] `REQ-E3-05`: `ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts` passes read-only over live host DBs with `>= 95%` Steward FK join and `0` created `-shm`/`-wal` sidecars; `node scripts/local-build.mjs list` exits `0` and `UAT.md` is authored.

## Runtime / UAT

- **Real journey:** Installed server bundle (`dist/session-archive.ts`) and `hivemind` daemon run cleanly with `~20k+` LOC of legacy backend bloat removed and live host DB reads verified read-only.
- **Gate status:** `engineering_verified` (`bun run prepublishOnly` -> `tsc --noEmit` exit `0`, `depcruise` `ACTIVE_WAVE = 2` `0` violations across `118` modules / `513` deps, `bun scripts/build.ts` -> `dist/session-archive.ts` `38,026` bytes, `bun test test/` -> `112 pass, 1 skip, 0 fail, 1691 expect()`; `ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts` -> `1 pass, 0 fail` with `97.84%` (`454/464`) Steward FK join & `0` `-shm`/`-wal` sidecars; `node scripts/local-build.mjs list` -> exit `0`; Wave 2 `/verify-work` live daemon/HTTP MCP/`hivemind run` smoke drive green & `UAT.md` recorded).
