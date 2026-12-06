---
id: UAT-E3-2
kind: uat
uri: hm://coding-projects/hivemind-substrate/phases/cross-harness-observers-mcp-and-receipts/UAT
title: "Wave 2 (E3.2) UAT: Cross-Harness Observers, Loopback HTTP/stdio MCP, Receipts & Legacy Backend Cutover"
phase: cross-harness-observers-mcp-and-receipts
status: ENGINEERING_VERIFIED
uat_status: UAT_PENDING
engineering: ENGINEERING_VERIFIED
acceptance: UAT_PENDING   # UAT_PENDING | PARTIAL | DONE (owner only)
candidate: 30f1c7e4bd46f6e2ec1386088598fccbfa4f2ea3
superseded_by_candidate: e92d042725a9e015a1cde1bd7456b9082f7b9a4c
superseded_by_snapshot: .local-builds/42ad5d6d9db9e90855c8c56e27489ced89eb6f52a5bcdd5a10abb0a77f5f2f39
snapshot: dist/session-archive.ts (38026 bytes via bun run build)
updated: 2026-12-06T04:01:00Z
---

# UAT: Wave 2 (`E3.2` / `VS-2`, `VS-3`) — `cross-harness-observers-mcp-and-receipts`

- **Engineering Status:** `ENGINEERING_VERIFIED`
- **Owner Acceptance:** `UAT_PENDING` (only human acceptance marks `DONE`)
- **Spec Coverage:** `REQ-E3-05`, `REQ-E3-06`, `REQ-E3-07`, `REQ-E3-08`, `REQ-E3-09`, `REQ-E3-12`
- **Tickets:** `E32-01`, `E32-02`, `E32-03`, `E32-04`

## Engineering evidence

| Check | Command | Result |
|---|---|---|
| TypeScript strict check | `bun run typecheck` | Exit `0` (`0` errors across all active `src/`, `packages/`, `test/`, and retained `E3.3` UI files) |
| Boundary & Wave 2 DAG lint | `bun run lint:boundaries` | Exit `0` (`0` violations across `118` modules, `513` dependencies) |
| Bundle build | `bun run build` | Exit `0` (`dist/session-archive.ts`, `38026` bytes — cut over to `src/surfaces/opencode.ts`) |
| Full test suite | `bun run test` | `112 pass, 1 skip, 0 fail` (`1691` expects across `11` files, `19.01s`; `test/realdb.test.ts` skipped without `ARCHIVE_REAL_DB=1`) |
| Live host DB read-only drive | `ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts` | `1 pass, 0 fail` (`3056` expects, `2.62s`); live read-only observation measured `454/464` (**`97.84%`** >= `95%`) Steward Antigravity FK join, `323` `step_type=23` checkpoints, `0` warnings, and **`0` `-shm`/`-wal` sidecars** created across `1526` cleanly-closed host DB files |
| Wave 2 unit & integration suites | `test/{observers,daemon-e3,opencode-surface,tier2-adapters,acp-registry,boundaries}.test.ts` | `observers`: `8` pass; `daemon-e3`: `5` pass; `opencode-surface`: `5` pass; `tier2-adapters`: `9` pass; `acp-registry`: `19` pass; `boundaries`: `25` pass |
| Local build manifest check | `node scripts/local-build.mjs list` | Exit `0` (`11` owned local builds listed; Wave 2 `src/observers/*`, `src/daemon/*`, `src/surfaces/opencode.ts`, `src/surfaces/lib/opencode/*`, `src/cli/*` tracked) |
| Isolated daemon + HTTP MCP + receipt smoke drive | Temp `HIVEMIND_HOME` + temp Git repo (`daemon start`, `/health`, `/mcp`, `hivemind run`, commit watch invalidation, `daemon stop`) | Exit `0`: `0600` `token` & `daemon.json`, `GET /health` `200`, `tools/list` `_meta["antigravity/alwaysLoad"] === true` on `hivemind_orient`, cold `hivemind_orient` `bootstrapped: true` (`120 <= 600` tok), `hivemind run` receipt `rcpt_f768cd555d6b` (`outcome: pass`, `is_stale: 0` -> `1` / `"Outdated"` after `.git/` watch debounce on commit), clean `daemon stop` (`daemon.lock` & `daemon.json` removed) & temp cleanup |

## How to start

Wave 2 cuts over the OpenCode server plugin entrypoint (`index.ts` -> `src/surfaces/opencode.ts` -> `dist/session-archive.ts`) and adds the live `hivemind` daemon (`src/daemon/index.ts`), loopback HTTP/stdio MCP, Tier-2 hook ingestion, and `hivemind setup` CLI. Legacy UI files (`tui.tsx`, `src/tui/*`, `src/control/*`, `src/rpc.ts`) remain until Wave 3 (`E3.3`).

1. Start the local daemon (or isolate with `HIVEMIND_HOME=/tmp/hm-uat`):
   `bun src/cli/index.ts daemon start --json`
2. Inspect daemon health and running status:
   `bun src/cli/index.ts daemon status --json`
3. Reload OpenCode (`dist/session-archive.ts` is already built; never edit global host configs automatically without reviewing `hivemind setup --check` first).

## Tests

### 1. Live Cross-Harness Read-Only Observation & `>= 95%` Steward FK Join (`REQ-E3-05`, `REQ-E3-06`)

do: Run `ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts` and inspect `~/.local/share/opencode/`, `~/.gemini/`, and `~/.t3/` timestamps/sidecars, then start the daemon and inspect `GET /api/projects/<id>/hub` after observing active repos.
expect: `realdb.test.ts` passes (`>= 95%` Steward FK join, `0` `-shm`/`-wal` sidecars created on cleanly-closed host DBs, `0` `SQLITE_BUSY` or throw on `step_type=23` checkpoints), and cross-harness runs deduplicate via `ForeignRunLink` without mirroring raw transcript blobs or touching forbidden private stores / OAuth auth-state files.
result: pending   # pending | pass | issue | skipped | blocked

### 2. Loopback HTTP MCP, `alwaysLoad`, Security Guards & `< 20 ms` Orient (`REQ-E3-08`)

do: With the daemon running, read `~/.hivemind/daemon.json` and `~/.hivemind/token` (check `0600` mode), send an unauthenticated or non-loopback `Host` request to `http://127.0.0.1:<port>/mcp`, then send authenticated `tools/list` and `tools/call` (`hivemind_orient`, `hivemind_traverse`, `hivemind_impact`, `hivemind_record`) from OpenCode or Antigravity (`agy`).
expect: Unauthenticated requests return HTTP `401`, spoofed `Host` headers return HTTP `403`, wildcard CORS is absent, `tools/list` marks `hivemind_orient` with `_meta["antigravity/alwaysLoad"]: true`, cold Git repos auto-bootstrap (`bootstrapped: true`) in `<= 600` tokens, and invalid paths/SHAs on `hivemind_record` fail loudly (`JSON-RPC -32602`).
result: pending   # pending | pass | issue | skipped | blocked

### 3. `hivemind mcp-stdio` Fallback & Standalone Harness Config Wiring (`REQ-E3-08`, `REQ-E3-09`)

do: Run `bun src/cli/index.ts setup --project /tmp/hm-setup-uat --check --json` (or apply to a sandbox project dir) and send JSON-RPC `initialize` + `tools/list` over stdin to `bun src/cli/index.ts mcp-stdio`.
expect: `setup` creates `.bak` backups before writing standalone harness configs, `claude-agent-acp` stdio descriptors omit `"type"`, `mcp-stdio` auto-starts a stopped daemon if needed and serves all 4 tools cleanly, and `opencode.json` / `../hivemind-steward-oc-devin-dev` remain untouched (`D5` Steward passthrough activates post-Plan 05 UAT).
result: pending   # pending | pass | issue | skipped | blocked

### 4. Tamper-Evident `hivemind run` Receipts, Staleness Flip & Bounded `LearnedPattern` (`REQ-E3-07`)

do: In a disposable Git repo, introduce a failing test, run `bun src/cli/index.ts run --repo <tmpRepo> --json -- bun test`, fix the bug (`<= 15` files, `<= 400` LOC), re-run `hivemind run --repo <tmpRepo> --json -- bun test`, then commit an edit to a covered file and call `hivemind orient --repo <tmpRepo> --json`.
expect: Passing run mints a `VerificationReceipt` (`rcpt_*`, `outcome: "pass"`) with `O(dirty)` digest (`0` dangling `.git/objects`), bounded fail -> fix -> pass chain synthesizes a `LearnedPattern` (`pat_*`), and subsequent commit/edit invalidates the prior receipt (`is_stale = 1`, `"Outdated"`).
result: pending   # pending | pass | issue | skipped | blocked

### 5. KV-Prefix-Cache-Safe OpenCode Plugin & Clean Legacy Backend Cutover (`REQ-E3-08`, `REQ-E3-12`)

do: Open an OpenCode session using the built `dist/session-archive.ts` (`index.ts` -> `src/surfaces/opencode.ts`) across both an OpenCode-native provider and a Steward-owned provider (e.g., `devin` or `antigravity`), then inspect `git status` and run `bun run prepublishOnly`.
expect: Zero mid-session `event.messages` or `event.system[0]` mutations occur, Steward-owned providers are skipped cleanly, Hop-0 (`<= 300` tok) delivers asynchronously via `ctx.session.instructions.entry.put` on task transitions, compaction yields when `event.result !== undefined`, and all 12 legacy backend dirs/files + 25 retired tests stay deleted with `prepublishOnly` green.
result: pending   # pending | pass | issue | skipped | blocked

## Manual-only

- **Live OpenCode & Antigravity (`agy`) multi-turn KV prefix cache hit observation (`REQ-E3-08`, `REQ-E3-09`):** Confirming live provider prompt-cache hit ratios and real `alwaysLoad` tool invocation inside interactive OpenCode / `agy` sessions requires live LLM turns and cannot be automated without live provider spend.
- **Post-Plan 05 Steward `D5` cross-plugin MCP passthrough (`REQ-E3-09`):** Deferred by contract (`ADR-004` `DEC-02`, `SPEC.md` `D5`) until Steward Plan 05 UAT clears; sibling `../hivemind-steward-oc-devin-dev` remains unmodified in Wave 2.

## Dogfooding

- Next session (`E3.3` Desktop Control Center & Cutover): Run `hivemind daemon start` locally while building `src/surfaces/gui.tsx` (`E33-01`..`E33-03`) so live `/api/projects/:id/{hub,graph,orient,handoff,autosplit}` and Bearer `/events` SSE endpoints are exercised against real repo activity.

## Summary

total: 5 · pass: 0 · issue: 0 · pending: 5 · skipped: 0 · blocked: 0

## Gaps

<!--
- truth: "<expected behavior>"
  test: <n>
  severity: <severity>
  reason: "<owner's words>"
  resolved_by: <plan id, written when the plan lands>
-->
