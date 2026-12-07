---
name: verify-hivemind-substrate
description: "Project-local verifier for hivemind-substrate (E4.6): runs Drive A (release/structural/bundle sandbox gate), Drive B (isolated /tmp daemon + CLI + MCP + trajectory/canvas + local vectors), Drive C (opt-in read-only live host DBs), and Drive D (read-only OpenCode snapshot & live daemon parity) with strict cleanup and durable evidence."
disable-model-invocation: false
---

# Verify `hivemind-substrate`

Thin project-local verifier for `hivemind-substrate` (`E4.6`). Reuses existing repository verification machinery (`package.json`, `scripts/build.ts`, `scripts/local-build.mjs`, `test/boundaries.test.ts`, `test/gui-ipc.test.ts`, `test/e2e-control-plane.test.ts`, `test/realdb.test.ts`) and adds an isolated end-to-end runtime drive without duplicating unit tests.

See [Feature Map & Assertion Keys](references/feature-map.md) for every mapped user surface, `proves:` gate key, precondition, and gotcha.

## Existing Verification Machinery & Authorization Envelopes

| Drive | Envelope / Authority | Existing Machinery Reused | Mutates Operator State? |
|---|---|---|---|
| **Drive A** (Release & Structural Gate) | Standard repo verification | `bun run prepublishOnly`, `node scripts/local-build.mjs list`, `--drive a-dist` | No (rebuilds `dist/` inside repo) |
| **Drive B** (Isolated Multi-Surface Drive) | Isolated disposable `/tmp` runtime | `bin/hivemind.mjs`, `startControlPlaneDaemon`, `--drive b` | **No** (100% isolated under `/tmp/hm-verify-b-*`) |
| **Drive C** (Opt-In Live Host DBs) | Explicit opt-in read-only host read (`ARCHIVE_REAL_DB=1`) | `test/realdb.test.ts`, `--drive c-sidecars` | **No** (strictly read-only; verifies 0 new `-shm`/`-wal`) |
| **Drive D** (Snapshot & Live Daemon Parity) | Read-only local host inspection | `scripts/local-build.mjs check`, `bin/hivemind.mjs daemon status`, `--drive d` | **No** (never builds snapshots, edits configs, or starts daemon) |

**Hard Boundaries:**
- Grants **no** authority to push remotes, publish npm packages, edit `~/.config/opencode/opencode.json`, build/swap dogfooding snapshots, start/stop the operator's `~/.hivemind` daemon, or modify product code. Record product failures for their own fix tickets instead of patching around them in the verifier.
- **Desktop Electron Boundary (`J5` / `verify-opencode-runtime`):** Headless Drive A–D runs can establish `ENGINEERING_VERIFIED` only. If live OpenCode Desktop Electron rendering is required and no live desktop verifier is available, preserve `UAT_PENDING` / `BLOCKED` honestly; never substitute unit/sandbox tests as live Electron proof.
- **Concurrency:** Drive B is fully isolated per invocation (`/tmp/hm-verify-b-<rand>` + `port: 0`). Never run concurrent shared drives against `~/.hivemind/` or live host DBs.

## Doctor (Pre-Drive & Failure Triage)

Run read-only environment checks before relevant drives and after any surprising failure:

```sh
git rev-parse --short=12 HEAD && bun --version && node --version
node scripts/local-build.mjs list
bun bin/hivemind.mjs daemon status --json
```

Inside Drive B, the helper runs its own isolated doctor checks (`GET /health` PID identity, `0600` perms on `daemon.lock`/`daemon.json`/`token`, and `hivemind doctor --ecosystem --strict --stage schema_only --json`). Inspecting config/auth state never authorizes changing credentials or wiring.

## Launch (Isolated Drive B)

Drive B launches two run-owned instances inside a single disposable `/tmp/hm-verify-b-<rand>/` root (with `HOME`, `XDG_DATA_HOME`, `XDG_CONFIG_HOME`, `HIVEMIND_HOME`, and `HIVEMIND_OFFLINE=1` scoped exclusively to `/tmp`):
1. **Detached CLI lifecycle probe:** `bun bin/hivemind.mjs daemon start --home <tmp>/probe-daemon-home --port 0 --json`, verified via `daemon status --json` and `GET /health`, then stopped via `daemon stop --json` (confirming `daemon.lock` removal).
2. **Owned multi-surface daemon:** `startControlPlaneDaemon({ host: "127.0.0.1", port: 0, homeDir: <tmp>/hivemind-home, opencodeDbPath: <tmp>/user-home/.local/share/opencode/opencode.db, geminiDirs: [], stewardAccountsDir: <tmp>/empty-steward, t3DbPath: <tmp>/missing-t3.sqlite, pollIntervalMs: 60000, installSignalHandlers: false })`, torn down in `finally` via `daemon.stop()`.

## Drives

Choose an evidence output path **outside** `/tmp/hm-verify-*` (for example in the session scratch/audit directory, never untracked inside the repo working tree):

### Drive A — Release, Structural & Bundle Sandbox Gate

```sh
bun run prepublishOnly
node scripts/local-build.mjs list
bun .agents/skills/verify-hivemind-substrate/scripts/verify-isolated-drive.ts \
  --drive a-dist --evidence <evidence-dir>/drive-a-dist.json
```

Assertions proven: `driveA.prepublish_gate`, `driveA.local_build_manifest`, `driveA.gui_zero_executable_leaks` (0 `var __dirname =`, 0 executable `__dirname`, 0 build-host path leaks), `driveA.gui_3arg_window_sandbox` (exact 3-arg `new Function("require", "module", "exports", code)` with host-allowed GUI modules only, exporting `default.setup` & `default.main`).

### Drive B — Isolated Multi-Surface Daemon + CLI + MCP + Trajectory/Canvas + Local Vectors

```sh
bun .agents/skills/verify-hivemind-substrate/scripts/verify-isolated-drive.ts \
  --drive b --evidence <evidence-dir>/drive-b-isolated.json
```

Exercises real user entry points (`bin/hivemind.mjs` spawned asynchronously, loopback HTTP `/api/*`, `/hooks/claude`, `/mcp`) against two fresh Git repos and a labeled synthetic OpenCode `v2.4.4` DB ingested via the real observer pipeline (`pollObserversNow()`):
- `hivemind daemon start/status/stop`, `hivemind init` (0 repo pollution), `hivemind run bun --version` (flag/stdout forwarding via daemon + secret scrubbing), `hivemind hook antigravity` (real HEAD, 0 `- Commit undefined`), `hivemind setup --global --check` (0 repo pollution, `opencode_untouched: true`), `hivemind doctor --ecosystem --strict --stage schema_only --json` + `doctor --fix` idempotence.
- Loopback security (`Host` `403`, missing Bearer `401`, `?token=` rejected), blank trajectory (`HTTP 200`, `state: "blank"`, `< 50 KB`, `< 20 ms`, excludes subagent noise), active trajectory (nested subagent I/O + `canvas` + cross-harness `relatedRuns`), slim 10-data-key `/hub`, `POST /api/models/prefetch` (`fallback:local-dense-384`, `with_vec > 0`), and 4-tool `/mcp` (`0` `alwaysLoad`, `< 50 ms` Wing-scoped `hivemind_search`, `0` `results` dup).

### Drive C — Opt-In Read-Only Live Host DB Drive

Run **only** when opt-in read-only live host DB inspection is authorized:

```sh
bun .agents/skills/verify-hivemind-substrate/scripts/verify-isolated-drive.ts \
  --drive c-sidecars --evidence <evidence-dir>/drive-c-realdb.json
```

Snapshots existing `-shm`/`-wal` files under `~/.local/share/opencode`, `~/.gemini`, and `~/.t3`, runs `ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts --timeout 30000`, and asserts exit `0` with `0` newly created sidecars.

### Drive D — Read-Only Local OpenCode Snapshot & Live Daemon Parity

```sh
bun .agents/skills/verify-hivemind-substrate/scripts/verify-isolated-drive.ts \
  --drive d --config ~/.config/opencode/opencode.json \
  --evidence <evidence-dir>/drive-d-parity.json
```

Runs `node scripts/local-build.mjs check --config ~/.config/opencode/opencode.json` (read-only) and inspects `~/.hivemind` daemon status (`/health`, blank trajectory, and `hivemind_search` when running; reports exit `2` / `blocked` honestly when stopped without starting or mutating anything).

## Evidence Contract

Every drive emits structured JSON (stdout + optional `--evidence <path>`) recording:
- `revision`: `git_head`, `bun_version`, `node_version`, `timestamp_utc`.
- `checks[]`: per-assertion `proves` key, `status` (`pass` | `fail` | `blocked`), `expected`, `actual`, `elapsed_ms`, and measured sizes/counts.
- `test_doubles[]` & `limitations[]`: explicit labels for synthetic fixtures (`opencode.db`, Claude hook, `HIVEMIND_OFFLINE=1`, minimal window stub) and remaining unproved boundaries (live Electron Desktop `J5`).
- **Redaction:** ephemeral Bearer tokens and synthetic secret payloads (`ghp_*`) are redacted (`[REDACTED]`) before output or file write.

## Cleanup

- Drive B stops its owned daemon handle, terminates only run-owned probe PIDs if still alive (never `pkill` / never kill by process name), deletes only its own `/tmp/hm-verify-b-*` directory in `finally`, and records `driveB.cleanup_isolated_tmp_removed`.
- Confirm zero leftover `/tmp/hm-verify-*` directories, untouched `~/.hivemind/`, clean `git status`, and confirm `--evidence` JSON files survive teardown.

## Audited Helpers

- [scripts/verify-isolated-drive.ts](scripts/verify-isolated-drive.ts): Owned CLI entrypoint and Drive B runner (`--drive a-dist | b | c-sidecars | d`, `--evidence <path>`, `--config <path>`), strictly scoped to `/tmp/hm-verify-b-*` fixtures (`b`) or read-only checks.
- [scripts/verify-fixtures.ts](scripts/verify-fixtures.ts): Shared evidence/redaction helpers and disposable Git + OpenCode `v2.4.4` fixture builders for Drive B.
- [scripts/verify-host-drives.ts](scripts/verify-host-drives.ts): Read-only Drive A dist sandbox, Drive C `-shm`/`-wal` sidecar audit, and Drive D snapshot/live daemon parity checks.
- [references/feature-map.md](references/feature-map.md): Feature map and `proves:` assertion catalog across Drives A–D and the `J5` Electron boundary.
