---
kind: ticket
id: E33-01
uri: hm://coding-projects/hivemind-substrate/tickets/E33-01
phase: desktop-control-center-autosplit-and-cutover
title: "GUI Build Config (effect@4.1.0, tsconfig.gui.json), Ipc.define(hivemind-substrate.daemon) & Electron main(ctx) Bridge"
status: engineering_verified
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [VS-4]
requirements: [REQ-E3-10, REQ-E3-12]
spec_requirements: [REQ-E3-10, REQ-E3-12]
adr_anchors: [ADR-008]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, .planning/UI-SPEC.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: [E32-04]
write_lease: [package.json, tsconfig.json, tsconfig.gui.json, scripts/babel.d.ts, src/surfaces/lib/gui/css.d.ts, src/surfaces/lib/gui/styles.css, src/surfaces/lib/gui/ipc-contract.ts, src/surfaces/lib/gui/main-bridge.ts, test/gui-ipc.test.ts]
file_surface: [package.json, tsconfig.json, tsconfig.gui.json, scripts/babel.d.ts, src/surfaces/lib/gui/css.d.ts, src/surfaces/lib/gui/styles.css, src/surfaces/lib/gui/ipc-contract.ts, src/surfaces/lib/gui/main-bridge.ts, test/gui-ipc.test.ts]
code_anchors: [package.json, tsconfig.json, tsconfig.gui.json, scripts/babel.d.ts, src/surfaces/lib/gui/ipc-contract.ts, src/surfaces/lib/gui/main-bridge.ts, src/surfaces/lib/gui/styles.css]
test_anchors: [test/gui-ipc.test.ts]
proves: "bun test test/gui-ipc.test.ts && tsc -p tsconfig.gui.json --noEmit && bun run typecheck"
validation_grep: "hivemind-substrate.daemon|runImpactedTests|stageHandoffPacket|getOrientChip|onCleanup @ src/surfaces/lib/gui/ tsconfig.gui.json test/gui-ipc.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW-E3.md, .planning/UI-SPEC.md]
tdd: true
github_issue: null
---

# E33-01: GUI Build Config (`effect@4.1.0`, `tsconfig.gui.json`), `Ipc.define("hivemind-substrate.daemon")` & Electron `main(ctx)` Bridge

## Requirements / user outcome

- **Requirements:** `REQ-E3-10`, `REQ-E3-12` · **Slices:** `VS-4` ([`.planning/SPEC.md`](../../../SPEC.md), [`.planning/UI-SPEC.md`](../../../UI-SPEC.md))
- **ADRs:** `ADR-008`
- **Outcome:** Configure the dedicated Solid-DOM GUI typecheck pipeline (`effect@4.1.0`, `@babel/core@7.29.7`, `@babel/preset-typescript@7.27.1`, `babel-preset-solid@1.9.16`, `tsconfig.gui.json`, `scripts/babel.d.ts`, `tsconfig.json` GUI exclusion), define the typed Electron IPC contract `Ipc.define({ id: "hivemind-substrate.daemon" })` using host-shared `{ Schema } from "effect"`, author OpenCode Desktop semantic CSS tokens, and implement the `oc://renderer`-safe `main(ctx)` bridge with lazy `require("node:*")`, `hivemind daemon start`, Node `fetch`-based Bearer SSE (`401`/drop/port-rotation recovery), and `<= 3 s` `ctx.onCleanup` without killing the background daemon.

## Scope / non-goals

- **Included:**
  - `package.json` (add `"effect": "4.1.0"`, `"@babel/core": "7.29.7"`, `"@babel/preset-typescript": "7.27.1"`, `"babel-preset-solid": "1.9.16"` to `devDependencies`; chain `tsc -p tsconfig.gui.json --noEmit` into `typecheck` & `prepublishOnly`).
  - `tsconfig.json` (add `"exclude": ["src/surfaces/gui.tsx", "src/surfaces/lib/gui"]` so root `@opentui/solid` JSX check does not collide with Solid-DOM JSX).
  - `tsconfig.gui.json` (`"jsxImportSource": "solid-js"`, DOM `lib`, `"include": ["src/surfaces/gui.tsx", "src/surfaces/lib/gui", "src/core/index.ts", "src/core/lib", "scripts/babel.d.ts"]`), `scripts/babel.d.ts` (restored from `archive/e2-gui-wip`).
  - `src/surfaces/lib/gui/{css.d.ts,styles.css,ipc-contract.ts,main-bridge.ts}` (exposing `getHub`, `queryGraph`, `runStageAInit`, `evaluateAutoSplit`, `startDaemon`, `getSetupReadiness(projectId?)`, `runImpactedTests`, `stageHandoffPacket`, `getOrientChip`).
  - `test/gui-ipc.test.ts` proving schema validation, zero top-level `node:*` / dynamic `import(...)`, `401`/port-rotation SSE reconnect, and `<= 3 s` cleanup without daemon termination.
- **Excluded (non-goals):**
  - Solid UI views (`src/surfaces/gui.tsx` and tabs/dialog/pill -> `E33-02`).
  - Adding `"./gui-experimental"` export / `"dist/gui-experimental.cjs"` in `"files"`, updating `scripts/build.ts`, or deleting legacy OpenTUI (`E33-03`).

## Blocked by

- `E32-04`

## Owner / write set

- **Owner role:** `executor` (`tdd` red -> green -> refactor)
- **Write lease:** `package.json`, `tsconfig.json`, `tsconfig.gui.json`, `scripts/babel.d.ts`, `src/surfaces/lib/gui/{css.d.ts,styles.css,ipc-contract.ts,main-bridge.ts}`, `test/gui-ipc.test.ts`
- **Shared-write serialization:** Updates `package.json` and `tsconfig.json` after `E32-04` and before `E33-03`, and establishes `ipc-contract.ts` + `main-bridge.ts` before `E33-02`.

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/gui-ipc.test.ts && tsc -p tsconfig.gui.json --noEmit && bun run typecheck`
- **Failing direction (RED):** Fails if `ipc-contract.ts` uses `effect/*` subpaths instead of `{ Schema } from "effect"`, or omits `runImpactedTests` / `stageHandoffPacket` / `getOrientChip` / optional `projectId?` on `getSetupReadiness`; if `main-bridge.ts` has top-level `node:*` imports or dynamic `import(...)`; if `main(ctx)` fails to re-read `~/.hivemind/{daemon.json,token}` on `401`/SSE drop/port rotation; or if `ctx.onCleanup` exceeds `3 s` or kills the daemon.
- [x] `REQ-E3-12`: `package.json`, `tsconfig.json`, `tsconfig.gui.json`, and `scripts/babel.d.ts` compile cleanly (`0` errors, `0 any`, `0` casts) while preserving pre-cutover `tsconfig.json` green checks.
- [x] `REQ-E3-10`: `ipc-contract.ts` defines `Ipc.define({ id: "hivemind-substrate.daemon" })` using `{ Schema } from "effect"` with all 9 methods (`getHub`, `queryGraph`, `runStageAInit`, `evaluateAutoSplit`, `startDaemon`, `getSetupReadiness`, `runImpactedTests`, `stageHandoffPacket`, `getOrientChip`).
- [x] `REQ-E3-10`: `main-bridge.ts` uses lazy `require("node:*")` strictly inside `main(ctx)`, streams Bearer SSE over Node `fetch`, recovers cleanly from `401`/port rotation, and finishes `ctx.onCleanup` in `<= 3 s` without killing the background daemon.

## Runtime / UAT

- **Real journey:** Electron Desktop main process bridges `oc://renderer` cleanly to the loopback daemon over authenticated SSE without leaking Node globals into renderer code.
- **Gate status:** `engineering_verified` (`bun test test/gui-ipc.test.ts` -> `30 pass, 0 fail`, `209 expect()`; `bun run typecheck` -> `tsc --noEmit && tsc -p tsconfig.gui.json --noEmit` exit `0`; `bun run lint:boundaries` -> `0` violations across `125` modules / `531` dependencies; `node scripts/local-build.mjs list` -> exit `0`).
