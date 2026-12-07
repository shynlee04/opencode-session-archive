---
name: verify-hivemind-substrate
description: "Project-local verifier for hivemind-substrate (E4.6): runs Drive A (release/structural/3-arg Electron Effect 4 Schema/stripped-PATH snapshot gate), Drive B (isolated /tmp cold-start auto-detect + stopped recovery + daemon + CLI + MCP + trajectory/canvas + local vectors), Drive C (opt-in read-only live host DBs), and Drive D (read-only OpenCode snapshot IPC v2 & live daemon parity) with strict cleanup and durable evidence."
disable-model-invocation: false
---

# Verify `hivemind-substrate`

Thin project-local verifier for `hivemind-substrate` (`E4.6` / `PLAN-E46-UAT-GAPS`). Reuses existing repository verification machinery (`package.json`, `scripts/build.ts`, `scripts/local-build.mjs`, `test/boundaries.test.ts`, `test/gui-ipc.test.ts`, `test/gui-plugin.test.ts`, `test/poller-autoreg.test.ts`, `test/e2e-control-plane.test.ts`, `test/realdb.test.ts`) and adds isolated end-to-end runtime drives without duplicating unit tests.

See [Feature Map & Assertion Keys](references/feature-map.md) for every mapped user surface, `proves:` gate key, precondition, and gotcha.

## Existing Verification Machinery & Authorization Envelopes

| Drive | Envelope / Authority | Existing Machinery Reused | Mutates Operator State? |
|---|---|---|---|
| **Drive A** (Release, Sandbox & Stripped-`PATH` Gate) | Standard repo verification + disposable `/tmp/hm-verify-a-*` | `bun run prepublishOnly`, `node scripts/local-build.mjs list`, `--drive a-dist` | **No** (rebuilds `dist/` inside repo; isolated snapshot & daemon under `/tmp/hm-verify-a-*`) |
| **Drive B** (Isolated Multi-Surface Drive) | Isolated disposable `/tmp/hm-verify-b-*` runtime | `bin/hivemind.mjs`, `startControlPlaneDaemon`, `createDaemonMainBridge`, `--drive b` | **No** (100% isolated under `/tmp/hm-verify-b-*`) |
| **Drive C** (Opt-In Live Host DBs) | Explicit opt-in read-only host read (`ARCHIVE_REAL_DB=1`) | `test/realdb.test.ts`, `--drive c-sidecars` | **No** (strictly read-only; verifies 0 new `-shm`/`-wal`) |
| **Drive D** (Snapshot IPC v2 & Live Daemon Parity) | Read-only local host inspection | `scripts/local-build.mjs check`, `bin/hivemind.mjs daemon status`, `mapHubResponse`, `--drive d` | **No** (never builds snapshots, edits configs, or starts/stops `~/.hivemind` daemon) |

**Hard Boundaries:**
- Grants **no** authority to push remotes, publish npm packages, edit `~/.config/opencode/opencode.json`, build/swap operator dogfooding snapshots, start/stop the operator's `~/.hivemind` daemon, or modify product code. Record product failures for their own fix tickets instead of patching around them in the verifier.
- **Desktop Electron Boundary (`J5` / `verify-opencode-runtime`):** Headless Drive A–D runs can establish `ENGINEERING_VERIFIED` only. Live OpenCode Desktop Electron visual rendering (`1:Trajectory`, `2:Map`, `3:Setup`, `ComposerPill`, Click-to-`@ Mention`, and real macOS folder picker) remains human `J5` UAT (`UAT_PENDING` / `BLOCKED` if explicitly required); never substitute unit or headless sandbox tests as live Electron visual proof.
- **Concurrency:** Drive A (`--drive a-dist`) and Drive B (`--drive b`) are fully isolated per invocation (`/tmp/hm-verify-a-*` / `/tmp/hm-verify-b-*` + `port: 0`). Never run concurrent shared drives against `~/.hivemind/` or live host DBs.

## Doctor (Pre-Drive & Failure Triage)

Run read-only environment checks before relevant drives and after any surprising failure:

```sh
git rev-parse --short=12 HEAD && bun --version && node --version
node scripts/local-build.mjs list
bun bin/hivemind.mjs daemon status --json
```

Inside Drive B, the helper runs its own isolated doctor checks (`GET /health` `api_version: 2` + PID identity, `0600` perms on `daemon.lock`/`daemon.json`/`token`, and `hivemind doctor --ecosystem --strict --stage schema_only --json`). Inspecting config/auth state never authorizes changing credentials or wiring.

## Launch (Isolated Drives A & B)

- **Drive A (`--drive a-dist`)** creates disposable `/tmp/hm-verify-a-schema-*` (for stopped + live Effect 4 `Schema` validation with `HIVEMIND_NO_AUTOSTART=1`, isolated `HOME`/`XDG_*`, and unset `HIVEMIND_BIN`) and `/tmp/hm-verify-a-launch-*` (for an isolated `local-build.mjs build` snapshot, `opencode.jsonc`, and trusted `~/.bun/bin/bun` shim launched via a clean Node subprocess under stripped `PATH="/usr/bin:/bin:/usr/sbin:/sbin"`), tearing down every owned PID (via fail-closed `/bin/ps -ww` verification + `daemon.json`/`daemon.lock` tracking) and temp root unconditionally in isolated `finally` blocks.
- **Drive B (`--drive b`)** launches isolated run-owned instances inside a single disposable `/tmp/hm-verify-b-<rand>/` root (isolating both in-process `process.env` and subprocess `env` for `HOME`, `XDG_DATA_HOME`, `XDG_CONFIG_HOME`, `XDG_CACHE_HOME`, `HIVEMIND_HOME`, `HIVEMIND_OFFLINE=1`, and unsetting `HIVEMIND_BIN`/`HIVEMIND_NO_AUTOSTART`, restored unconditionally in `finally`):
  1. **Detached CLI lifecycle probe:** `bun bin/hivemind.mjs daemon start --home <tmp>/probe-daemon-home --port 0 --json`, verified via `daemon status --json` and `GET /health`, then stopped via `daemon stop --json` (confirming `daemon.lock` removal).
  2. **Phase 0 cold-start multi-surface daemon:** `startControlPlaneDaemon({ host: "127.0.0.1", port: 0, homeDir: <tmp>/hivemind-home, opencodeDbPath: <tmp>/user-home/.local/share/opencode/opencode.db, geminiDirs: [], stewardAccountsDir: <tmp>/empty-steward, t3DbPath: <tmp>/missing-t3.sqlite, pollIntervalMs: 60000, immediateStartupPoll: true, allowAutoRegisterPrefixes: [<tmp>/cold-repos], installSignalHandlers: false })`, torn down in `finally` via `daemon.stop()`.
  3. **Stopped-daemon `runStageAInit` recovery probe:** `createDaemonMainBridge` against an initially stopped `<tmp>/recovery-hm-home` (auto-starting cleanly under stripped `PATH`), stopped via `daemon stop` + verified owned-PID cleanup in `finally`.

## Drives

Choose an evidence output path **outside** `/tmp/hm-verify-*` (for example in the session scratch/audit directory, never untracked inside the repo working tree):

### Drive A — Release, Structural, 3-Arg Effect 4 Schema & Stripped-`PATH` Snapshot Gate

```sh
bun run prepublishOnly
node scripts/local-build.mjs list
bun .agents/skills/verify-hivemind-substrate/scripts/verify-isolated-drive.ts \
  --drive a-dist --evidence <evidence-dir>/drive-a-dist.json
```

Assertions proven:
- Outer repo commands: `driveA.prepublish_gate`, `driveA.local_build_manifest`.
- `--drive a-dist` script checks (`4`):
  - `driveA.gui_zero_executable_leaks`: `0` `var __dirname =`, `0` executable `__dirname`, `0` `launcher.json`, and `0` absolute host paths (`repoRoot`, `/Users/...`, `/home/...`) anywhere in `dist/gui-experimental.cjs` (including comments).
  - `driveA.gui_3arg_window_sandbox`: exact 3-arg `new Function("require", "module", "exports", code)` with plain arrow `require` (no `.resolve`, no `__dirname`) and host-allowed GUI modules only, exporting `default.setup` & `default.main`.
  - `driveA.gui_3arg_main_effect_schema`: invokes `def.main(schemaValidatingCtx)` in the 3-arg sandbox with `HIVEMIND_NO_AUTOSTART=1` against BOTH a stopped and a live isolated `$TMP_HOME/.hivemind`, asserting `DaemonIpc.id === "hivemind-substrate.daemon.v2"`, exact `13` sorted live methods, and strict Effect 4 `Schema.encodeUnknownSync` + `Schema.decodeUnknownSync` round-trips across `state()`, `startDaemon` (live), `getHub`, `getSessionTrajectory`, `getRecentHumanSessions({ limit: 5 })` (omitted `directory`), `getSetupReadiness`, `getEcosystemDiagnostics` (`ok: true`, `total_objects: 25` on both stopped & live), and live `hubUpdated` SSE events.
  - `driveA.stripped_path_snapshot_launch`: builds an isolated snapshot via `local-build.mjs build --root <tmp>/builds`, configures `<tmp>/clean-home/.config/opencode/opencode.jsonc` + minimal trusted `<tmp>/clean-home/.bun/bin/bun` shim (zero global `hivemind` binary), runs `def.main(ctx)` under clean Node (`moduleDir: undefined`, `HIVEMIND_NO_AUTOSTART` unset) with stripped `PATH="/usr/bin:/bin:/usr/sbin:/sbin"` + `HOME=<tmp>/clean-home`, proves `startDaemon()` spawns a real snapshot `api_version: 2` daemon AND `bun run <snapshot>/bin/hivemind.mjs daemon status --json` succeeds under stripped `PATH`, then terminates owned PIDs and deletes `<tmp>` in `finally`.

### Drive B — Isolated Phase 0 Cold-Start, Recovery, CLI, Daemon, Trajectory & MCP

```sh
bun .agents/skills/verify-hivemind-substrate/scripts/verify-isolated-drive.ts \
  --drive b --evidence <evidence-dir>/drive-b-isolated.json
```

Script checks (`17`):
- **Phase 0 cold-start & recovery:** `driveB.daemon_cli_lifecycle`, `driveB.daemon_api_version_v2` (`api_version === 2` + non-empty `capabilities`), `driveB.daemon_health_and_0600_perms`, `driveB.cold_start_opencode_autodetect` (`75+` noisy `/private/tmp/steward-*`, `/private/var/folders/.../opencode/uploads/...`, `.hivemind-extracted`, worktree rows rejected while `repoCold` and nested `repoNested/src/sub` auto-register within `<= 3000 ms` via `immediateStartupPoll: true` with zero manual `hivemind init` or `pollObserversNow()`), and `driveB.stopped_run_stage_a_init_recovery` (`runStageAInit` from stopped isolated `HIVEMIND_HOME` auto-starts daemon, initializes Git repo, returns actionable non-Git error without corrupting SQLite).
- **CLI, HTTP, Trajectory, Vectors & MCP:** `driveB.cli_init_out_of_repo`, `driveB.cli_run_forwarding_and_scrub`, `driveB.cli_hook_antigravity`, `driveB.cli_setup_global_check_clean_repo`, `driveB.daemon_security_guards`, `driveB.http_blank_trajectory`, `driveB.http_active_trajectory_subagent_canvas_related`, `driveB.http_slim_10_key_hub`, `driveB.http_models_prefetch_local_dense_384`, `driveB.mcp_4_tools_and_wing_scoped_search`, `driveB.cli_doctor_strict_and_fix_idempotent`, and `driveB.cleanup_isolated_tmp_removed`.

### Drive C — Opt-In Read-Only Live Host DB Drive

Run **only** when opt-in read-only live host DB inspection is authorized:

```sh
bun .agents/skills/verify-hivemind-substrate/scripts/verify-isolated-drive.ts \
  --drive c-sidecars --evidence <evidence-dir>/drive-c-realdb.json
```

Script checks (`2`): `driveC.realdb_test_suite`, `driveC.zero_host_sidecars_created` (snapshots existing `-shm`/`-wal` files under `~/.local/share/opencode`, `~/.gemini`, and `~/.t3`, runs `ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts --timeout 30000`, asserts exit `0` with `0` newly created sidecars).

### Drive D — Read-Only Local OpenCode Snapshot IPC v2 & Live Daemon Parity

```sh
bun .agents/skills/verify-hivemind-substrate/scripts/verify-isolated-drive.ts \
  --drive d --config ~/.config/opencode/opencode.json \
  --evidence <evidence-dir>/drive-d-parity.json
```

Script checks (`6`, strictly read-only):
- `driveD.local_build_snapshot_parity`: read-only `node scripts/local-build.mjs check --config <path>`.
- `driveD.snapshot_ipc_channel_v2`: evaluates the promoted snapshot's `dist/gui-experimental.cjs` in a strict 3-arg sandbox (`HIVEMIND_NO_AUTOSTART=1`, disposable temp `HIVEMIND_HOME`) and asserts `DaemonIpc.id === "hivemind-substrate.daemon.v2"` and the exact `13` sorted `EXPECTED_DAEMON_IPC_METHODS`.
- When `~/.hivemind` daemon is running (or `blocked` / exit `2` when stopped, never auto-starting):
  - `driveD.live_daemon_api_version_v2`: asserts `GET /health` reports `api_version >= 2` and non-empty `capabilities` (fails loudly on stale v0/v1 daemons or non-JSON responses).
  - `driveD.live_daemon_snapshot_parity`: read-only `/bin/ps -ww -p <pid> -o args=` enforcing symmetric parity — when `opencode.json` pins `.local-builds/<sha>`, requires the live daemon to run from that exact `.local-builds/<sha>` (fails loudly if a non-snapshot dev daemon or different snapshot digest is running); when `opencode.json` pins a source checkout (`status: "source"`), requires a non-snapshot live daemon whose args contain that checkout directory.
  - `driveD.live_hub_effect_schema_decode`: asserts live `GET /api/projects/:id/hub` returns `HTTP 200` with `ok: true`, maps it via `mapHubResponse`, and validates full Effect 4 `Schema.encodeUnknownSync` + `Schema.decodeUnknownSync` round-trip through the snapshot's `HubResponseSchema`.
  - `driveD.live_daemon_health_and_routes`: verifies `/health`, `/api/projects`, blank trajectory `< 50 KB`, and clean `hivemind_search` (`0` `results` dup), reporting `status: "blocked"` when `0` projects are indexed and `"fail"` on any HTTP/JSON error.

## Evidence Contract

Every drive emits structured JSON (stdout + optional `--evidence <path>`) recording:
- `revision`: `git_head`, `bun_version`, `node_version`, `timestamp_utc`.
- `checks[]`: per-assertion `proves` key, `status` (`pass` | `fail` | `blocked`), `expected`, `actual`, `elapsed_ms`, and measured sizes/counts.
- `test_doubles[]` & `limitations[]`: explicit labels for synthetic fixtures (`opencode.db`, Claude hook, `HIVEMIND_OFFLINE=1`, isolated `bun` shim, minimal window stub) and remaining unproved boundaries (live Electron Desktop visual rendering `J5` UAT).
- **Redaction:** ephemeral Bearer tokens (including sub-daemons spawned during stripped-`PATH`, detached lifecycle, and recovery checks), synthetic secret payloads (`ghp_*`), and defensive regex patterns (`Bearer <token>`, `ghp_*`) are redacted (`[REDACTED]`) before output or file write.

## Cleanup

- Drive A (`--drive a-dist`) and Drive B (`--drive b`) stop every run-owned daemon handle, read PIDs from both `daemon.json` and `daemon.lock`, verify every PID fail-closed via `/bin/ps -ww -p <pid> -o args=` against the isolated `/tmp/hm-verify-*` root before sending `SIGTERM`/`SIGKILL` (never `pkill` / never signaling unverified PIDs), isolate every teardown step so env restoration and `/tmp/hm-verify-*` removal always execute in `finally`, and record cleanup status (`cleanup.tmp_roots_removed` across both Drive A temp roots; `driveB.cleanup_isolated_tmp_removed` and total `cleanup.owned_pids_checked` in Drive B).
- Confirm zero leftover `/tmp/hm-verify-*` directories, untouched `~/.hivemind/`, clean `git status`, and confirm `--evidence` JSON files survive teardown.

## Audited Helpers

- [scripts/verify-isolated-drive.ts](scripts/verify-isolated-drive.ts): Owned CLI entrypoint and Drive B runner (`--drive a-dist | b | c-sidecars | d`, `--evidence <path>`, `--config <path>`), strictly scoped to `/tmp/hm-verify-b-*` fixtures (`b`) or read-only/disposable drives.
- [scripts/verify-drive-a.ts](scripts/verify-drive-a.ts): Drive A runner (`--drive a-dist`) auditing bundle leaks, 3-arg window sandbox, 3-arg `main(ctx)` Effect 4 `Schema` validation, and stripped-`PATH` isolated snapshot launch.
- [scripts/verify-host-drives.ts](scripts/verify-host-drives.ts): Strictly read-only Drive C `-shm`/`-wal` sidecar audit and Drive D snapshot IPC v2 / live daemon parity checks.
- [scripts/verify-sandbox.ts](scripts/verify-sandbox.ts): Shared 3-arg Electron sandbox evaluator, Effect 4 `Schema` round-trip validator, stopped-daemon `runStageAInit` recovery helper, and owned-PID teardown utilities.
- [scripts/verify-fixtures.ts](scripts/verify-fixtures.ts): Shared evidence/redaction helpers, `waitForCondition`, disposable Git repo builder, and OpenCode `v2.4.4` fixture builders (`seedSyntheticOpencodeDb`, `seedNoisyOpenCodeProjectsFixture`).
- [references/feature-map.md](references/feature-map.md): Feature map and 1:1 `proves:` assertion catalog across Drives A–D and the `J5` Electron boundary.
