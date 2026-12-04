---
kind: uat
phase: core-stabilization-and-steward-coexistence
engineering: ENGINEERING_VERIFIED
acceptance: UAT_PENDING
candidate: 1c5db9c
snapshot: .local-builds/a142e8da82e55948df6bc94630bdf6af86bd2c943f5ec0b5ed0ec597611cc8ae
updated: 2026-12-04T11:25:00+07:00
---

# UAT: Phase E2.0 — Core Stabilization and Steward Coexistence

## Engineering evidence

| Check | Command | Result |
|---|---|---|
| Core test suite | `bun run test` | `200 pass, 1 skip (ARCHIVE_REAL_DB), 0 fail, 2,619 expect()` across 20 files |
| Wave 2 prototypes | `bun run test:prototypes` | `16 pass, 0 fail, 1,114 expect()` across 2 files |
| Live host DB read-only smoke | `ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts` | `1 pass, 0 fail, 732 expect()` (0 host writes) |
| Strict typecheck | `bun run typecheck` | `tsc --noEmit` exit `0` |
| Plugin bundle | `bun run build` | `dist/session-archive.ts` (`653,177` bytes, `0` non-builtin imports) |
| Build snapshot | `node scripts/local-build.mjs build` | `.local-builds/a142e8da82e55948df6bc94630bdf6af86bd2c943f5ec0b5ed0ec597611cc8ae` |

## How to start

Point OpenCode V2 at snapshot `.local-builds/a142e8da82e55948df6bc94630bdf6af86bd2c943f5ec0b5ed0ec597611cc8ae` (or reload your local OpenCode V2 session inheriting workspace HQ) alongside `hivemind-steward-oc-devin-dev`.

## Tests

### 1. Live Steward co-load and byte-identical prompt-cache prefix (REQ-CTL-02)

do: Start an OpenCode V2 session with both `hivemind-substrate` and `hivemind-steward-oc-devin-dev` loaded, run a normal turn, then delegate to `devin-native` or `antigravity-native`.
expect: Delegated Steward turns succeed with zero hook conflicts (`NATIVE_CONSUMED_KEY` intact), normal turns preserve `event.system[0]` byte-identically, and `substrate.onboarding` updates asynchronously via `instructions.entry`.
result: pending

### 2. Six canonical codemode tools and loud validation errors (REQ-CTL-03)

do: Inspect registered `substrate.*` tools in OpenCode V2 and invoke `substrate.intel({ action: "bogus" })` plus `bun src/cli.ts status --bogus-flag`.
expect: Exactly `substrate.{intel,trace,recall,resolve,valve,gov}` appear (`substrate.viewport`, `archive.persist`, `ctx.context-prune` are absent), and invalid actions or flags fail loudly with `ValidationError` instead of falling back to `status`.
result: pending

### 3. Zero sync-on-read and `session_part` visibility (REQ-CTL-01, REQ-CTL-03)

do: Run `bun src/cli.ts status` on a fresh repo without `.session-archive/index.sqlite`, then run `bun src/cli.ts sync` and `substrate.trace({ action: "package" })` on an active `v2.4.4` session with `apply_patch` edits and edited `.planning/` docs.
expect: Cold reads do not create or touch `index.sqlite`; after sync, modern `session_part` tool edits and session-edited Layer-2 `.planning/` governance files appear truthfully attributed.
result: pending

## Manual-only

- Live OpenCode TUI host `@opentui/keymap` key-routing interaction inside a running OpenCode V2 terminal binary: `@opentui/keymap` is compiled into the host binary rather than published in `node_modules`.
- Live provider prompt-cache hit-rate inspection against remote model billing telemetry: requires a live paid provider turn outside local test harnesses.

## Dogfooding

- Live workspace sessions running against OpenCode `v2.4.4` with Steward co-loaded and CLI `bun run substrate <subcommand>` invocations.

## Summary

total: 3 · pass: 0 · issue: 0 · pending: 3 · skipped: 0 · blocked: 0

## Gaps
