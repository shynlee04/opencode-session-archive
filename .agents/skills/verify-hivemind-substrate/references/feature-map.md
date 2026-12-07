# `hivemind-substrate` Verification Feature Map (`E4.6`)

Baseline: repository checkout at an identified Git `HEAD` SHA (`git rev-parse --short=12 HEAD`), Bun (`>= 1.4.5`), Node (`>= 20`), isolated disposable `/tmp/hm-verify-a-*` / `/tmp/hm-verify-b-*` roots (never mutating `~/.hivemind/` or host DBs), and an explicit `proves:` assertion gate for every claimed check. Naming a `proves:` key is never proof; only an executed check with retained evidence counts.

Evidence lives outside disposable `/tmp/hm-verify-*` scratch directories (passed via `--evidence <path>` or captured from stdout) and survives owned cleanup. Unreachable live host prerequisites (such as a stopped `~/.hivemind` daemon in read-only Drive D or unavailable live OpenCode Desktop Electron visual rendering for `J5`) remain `BLOCKED` or `UAT_PENDING` — never substituted with static or unit tests.

---

## 1. Release Gate, Dual Bundles, 3-Arg Electron Schema & Stripped-`PATH` Launch (Drive A)

### Sub-features
- `driveA.prepublish_gate` *(outer command)*: TypeScript dual check (`tsc --noEmit && tsc -p tsconfig.gui.json --noEmit`), global `.dependency-cruiser.cjs` (`ACTIVE_WAVE = 3`), dual bundle build (`dist/session-archive.ts`, `dist/gui-experimental.cjs`), and full `bun test test/` suite (including `test/boundaries.test.ts`, `test/gui-ipc.test.ts`, `test/gui-plugin.test.ts`, `test/poller-autoreg.test.ts`, `test/e2e-control-plane.test.ts`).
- `driveA.local_build_manifest` *(outer command)*: `node scripts/local-build.mjs list` verifies every declared `package.json` `files`, `exports`, and `bin` input exists with zero missing entries.
- `driveA.gui_zero_executable_leaks` *(`--drive a-dist`)*: `dist/gui-experimental.cjs` contains `0` `var __dirname =`, `0` executable `__dirname`, `0` `launcher.json`, and `0` absolute host paths (`repoRoot`, `/Users/...`, `/home/...`) anywhere in the bundle (including comments).
- `driveA.gui_3arg_window_sandbox` *(`--drive a-dist`)*: `dist/gui-experimental.cjs` evaluates cleanly under OpenCode `v2.4.5`'s exact 3-arg `new Function("require", "module", "exports", code)` sandbox with a plain arrow `require` (no `.resolve`, no `__dirname`), host-allowed GUI modules only (`@opencode/plugin/dist/gui/modules.js`), zero top-level `node:*`/`electron` requires, and exposes `default.setup` & `default.main`.
- `driveA.gui_3arg_main_effect_schema` *(`--drive a-dist`)*: Invokes `def.main(schemaValidatingCtx)` from built `dist/gui-experimental.cjs` inside the 3-arg sandbox with `HIVEMIND_NO_AUTOSTART=1`, isolated `HOME`/`XDG_*`, and unset `HIVEMIND_BIN` (all restored unconditionally in `finally`) against BOTH a stopped isolated `$TMP_HOME/.hivemind` and a live isolated `$TMP_HOME/.hivemind` daemon; asserts `DaemonIpc.id === "hivemind-substrate.daemon.v2"`, exact `13` sorted live methods, and strict Effect 4 `Schema.encodeUnknownSync` + `Schema.decodeUnknownSync` round-trips across `state()`, `startDaemon` (live), `getHub`, `getSessionTrajectory`, `getRecentHumanSessions({ limit: 5 })` (omitted `directory`), `getSetupReadiness`, `getEcosystemDiagnostics` (`ok: true`, `total_objects: 25` on both stopped & live), and live `hubUpdated` SSE events.
- `driveA.stripped_path_snapshot_launch` *(`--drive a-dist`)*: Stages an isolated snapshot via `node scripts/local-build.mjs build --root <tmp>/builds`, writes `<tmp>/clean-home/.config/opencode/opencode.jsonc` pointing to that snapshot plus a minimal trusted `<tmp>/clean-home/.bun/bin/bun` shim (zero global `hivemind` binary), invokes `def.main(ctx)` in a clean Node subprocess (`moduleDir: undefined`, `HIVEMIND_NO_AUTOSTART` unset) under stripped macOS GUI `PATH="/usr/bin:/bin:/usr/sbin:/sbin"` + `HOME=<tmp>/clean-home`, proves `startDaemon()` spawns a real snapshot `api_version: 2` daemon via the shim AND `bun run <snapshot>/bin/hivemind.mjs daemon status --json` succeeds under stripped `PATH`, then stops owned PIDs and deletes `<tmp>` in `finally`.

### How to get to it (user POV)
- Maintainer or CI runs `bun run prepublishOnly`, `node scripts/local-build.mjs list`, and `--drive a-dist` before packaging, snapshotting, or dogfooding.

### Driving it with the actual harness
1. Run `bun run prepublishOnly` (assert exit `0`).
2. Run `node scripts/local-build.mjs list` (assert exit `0`, zero `missing` array).
3. Run `bun .agents/skills/verify-hivemind-substrate/scripts/verify-isolated-drive.ts --drive a-dist --evidence <path>` (assert exit `0`, `ok: true`, all `4` `driveA.*` checks pass and `cleanup.tmp_roots_removed === true`).

### Gotchas
- `driveA.stripped_path_snapshot_launch` runs inside a real `node` subprocess (where `process.versions.bun === undefined`, matching Electron Main) so `launcher.ts` genuinely exercises `opencode.jsonc` discovery and `~/.bun/bin/bun` shim resolution rather than short-circuiting on Bun's `process.execPath`.
- Bundle sandbox + `main(ctx)` checks prove Electron Main IPC and launcher hygiene only; live interactive OpenCode Desktop Electron visual rendering (`J5`) remains human `UAT_PENDING`.

---

## 2. Phase 0 Cold-Start Auto-Detection, Stopped Recovery & CLI Core Lifecycle (Drive B)

### Sub-features
- `driveB.daemon_cli_lifecycle`: Detached `hivemind daemon start --home <isolated> --port 0 --json` -> `daemon status --json` (parsed `running === true` with matching PID) -> `GET /health` -> `daemon stop --json` removes `daemon.lock`.
- `driveB.daemon_api_version_v2`: Cold-start isolated daemon `GET /health` returns HTTP `200`, `api_version === 2`, and non-empty `capabilities`.
- `driveB.cold_start_opencode_autodetect`: Before any manual `hivemind init` or `pollObserversNow()`, seeds an isolated OpenCode `v2.4.4` DB (`seedNoisyOpenCodeProjectsFixture`) with `75+` noisy `/private/tmp/steward-*`, `/private/var/folders/.../opencode/uploads/...`, `.hivemind-extracted`, and OpenCode worktree rows (plus a real `.hivemind-extracted` Git repo inside `allowedRealPrefix`) AHEAD OF `repoCold` and nested `repoNested/src/sub`; launches the `0`-project daemon with `immediateStartupPoll: true` and `allowAutoRegisterPrefixes: [allowedRealPrefix]`; asserts `GET /api/projects` automatically registers BOTH `repoCold` and `repoNested` within `<= 3000 ms` while rejecting all `75+` noise rows.
- `driveB.stopped_run_stage_a_init_recovery`: Invokes `createDaemonMainBridge` (`DaemonIpc` v2 + real Effect 4 `Schema` validation) `runStageAInit` from a completely stopped isolated `HIVEMIND_HOME` under stripped `PATH`; verifies it auto-starts the daemon cleanly, initializes a fresh Git repo, returns an actionable non-Git error on a plain non-Git directory without corrupting SQLite (`doctor --strict --stage schema_only` passes `25/25`), and stops its run-owned daemon PID cleanly in `finally`.
- `driveB.cli_init_out_of_repo`: `hivemind init --repo <repo> --json` registers Git repos out-of-repo with zero working-tree mutations (`git status --porcelain` empty).
- `driveB.cli_run_forwarding_and_scrub`: `hivemind run --repo <repo> bun --version` and `hivemind run --repo <repo> --json -- bun --version` forward flags and stdout cleanly through the live daemon (`via_daemon: true`), persist a passing receipt, and scrub secret tokens (`ghp_*`) before persistence/output.
- `driveB.cli_hook_antigravity`: `hivemind hook antigravity --repo <repo>` reads `{ workspacePaths: [<repo>] }` on stdin and returns `injectSteps[0].systemMessage.systemMessage` containing `<hivemind_orient>`, the live 12-char Git HEAD SHA, and zero `- Commit undefined`.
- `driveB.cli_setup_global_check_clean_repo`: `hivemind setup --global --check --json` executed inside a Git repo reports `scope: "global"`, `check: true`, `opencode_untouched: true`, and leaves zero untracked files in the repo.
- `driveB.cli_doctor_strict_and_fix_idempotent`: `hivemind doctor --ecosystem --strict --stage schema_only --json` validates all 25 canonical objects with zero registry/FK/SCAN violations; `hivemind doctor --strict --json` has zero structural errors; running `hivemind doctor --fix --strict --stage schema_only --json` twice converges cleanly with `0` closed/purged changes on the second pass.
- `driveB.cleanup_isolated_tmp_removed`: Owned daemons and probe PIDs stopped cleanly and `/tmp/hm-verify-b-*` completely removed in `finally`.

### How to get to it (user POV)
- Developer or coding agent starts OpenCode Desktop / `hivemind` from a fresh `0`-project `~/.hivemind` or stopped daemon, expects active OpenCode repos to auto-detect without manual `hivemind init`, expects `[Add Repository Folder]` to auto-start and index cleanly, and runs CLI commands from any project repo.

### Driving it with the actual harness
- Run `bun .agents/skills/verify-hivemind-substrate/scripts/verify-isolated-drive.ts --drive b --evidence <path>` (isolates both in-process `process.env` and subprocess `env` to disposable `/tmp/hm-verify-b-*` `HOME`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME`, `HIVEMIND_HOME`, `HIVEMIND_OFFLINE=1` with `HIVEMIND_BIN`/`HIVEMIND_NO_AUTOSTART` unset, plus isolated cold-start + recovery + alpha/beta Git repos).

### Gotchas
- Never invoke child `hivemind` CLI processes with synchronous `Bun.spawnSync` from the same process hosting an in-process daemon: blocking the JS event loop stalls `/health` discovery for 1 s and forces CLI SQLite fallback (`via_daemon: undefined`). Always spawn asynchronously (`Bun.spawn`).
- `hivemind doctor --strict` defaults to `--stage full`, which intentionally flags unpopulated tables (`INACTIVE_PRODUCER`/`INACTIVE_CONSUMER`) in a minimal brand-new repo. Use `--stage schema_only` for strict schema/FK/index-plan gating on fresh isolated stores, and inspect full-stage output separately for structural vs unpopulated counts.

---

## 3. Loopback Daemon Security, Slim `/hub`, Trajectory & Canvas (Drive B)

### Sub-features
- `driveB.daemon_health_and_0600_perms`: `GET /health` returns HTTP `200` with owned `pid`; `daemon.lock`, `daemon.json`, and `token` carry `0600` permissions.
- `driveB.daemon_security_guards`: Non-loopback `Host` header returns HTTP `403`; missing Bearer returns HTTP `401`; `?token=` query auth is rejected (`401`/`400`).
- `driveB.http_blank_trajectory`: `GET /api/projects/:id/sessions/unobserved-blank/trajectory` returns HTTP `200`, `state: "blank"`, `< 50 KB`, `< 20 ms`, populated `pulse` & `canvas`, and `recent_sessions` containing top-level human sessions while excluding internal subagent noise.
- `driveB.http_active_trajectory_subagent_canvas_related`: `GET /api/projects/:id/sessions/<activeId>/trajectory` returns HTTP `200`, `state: "active"`, `< 50 KB`, `< 20 ms`, populated `trajectory.turns` with nested `subagents` carrying non-empty `inputPrompt` & `outputSummary`, `canvas.nodes`/`edges`, and cross-harness `trajectory.relatedRuns` (from a live `POST /hooks/claude` edit on `src/alpha.ts`).
- `driveB.http_slim_10_key_hub`: `GET /api/projects/:id/hub` returns HTTP `200` with exact 10 data keys + `ok` (`active_count`, `active_staleness`, `closeout_gate`, `material_deltas`, `ok`, `patterns`, `project`, `projects`, `receipt_health`, `setup`, `worktrees`) and zero dropped bloat arrays.

### How to get to it (user POV)
- OpenCode Desktop GUI IPC bridge (`src/surfaces/gui-bridge.ts`) and OpenCode V2 server plugin (`src/surfaces/opencode.ts`) call these loopback HTTP endpoints with `Authorization: Bearer <token>`.

### Driving it with the actual harness
- Executed automatically inside `--drive b` against synthetic OpenCode `v2.4.4` DB fixtures ingested through the real observer pipeline (`immediateStartupPoll` + `pollObserversNow()`) plus a live `POST /hooks/claude` request (zero direct writes to `control-plane.sqlite`).

### Gotchas
- Labeled test doubles (`opencode.db` fixture + synthetic Claude hook payload) must stay documented in the evidence report.
- Always redact the ephemeral Bearer token and synthetic secret strings before emitting or saving evidence JSON.

---

## 4. Local Dense Vectors & 4-Tool Wing-Scoped MCP Surface (Drive B)

### Sub-features
- `driveB.http_models_prefetch_local_dense_384`: `POST /api/models/prefetch` with `{ "offline": true }` resolves `active_model: "fallback:local-dense-384"` with `total_chunks > 0` and `with_vec > 0` without external network access.
- `driveB.mcp_4_tools_and_wing_scoped_search`: `POST /mcp` `tools/list` exposes the exact 4 universal tools (`hivemind_orient`, `hivemind_record`, `hivemind_search`, `hivemind_traverse`) with zero `alwaysLoad` flags; `tools/call` `hivemind_search` scoped to `repo-alpha` completes in `< 50 ms`, returns `hits.length >= 1` strictly inside Wing A (zero Wing B leaks), and omits any duplicate `results` key (`!("results" in payload)`).

### How to get to it (user POV)
- Coding agents (OpenCode, Antigravity, Claude Code, Cursor, Codex, Devin) invoke the 4 MCP tools over loopback HTTP `/mcp` or `hivemind mcp-stdio`; Desktop `3:Setup` triggers `[Prefetch Models]` via `POST /api/models/prefetch`.

### Driving it with the actual harness
- Executed automatically inside `--drive b` with `HIVEMIND_OFFLINE=1` across two indexed Git repos (`repo-alpha`, `repo-beta`) sharing an overlapping sentinel token (`zephyr_verify_sentinel`).

### Gotchas
- Drive B enforces `HIVEMIND_OFFLINE=1` so vector proof is deterministic and network-free (`fallback:local-dense-384`). Online ONNX model downloads (`onnx:all-MiniLM-L6-v2-int8`) require explicit network approval and are out of scope for offline Drive B.

---

## 5. Opt-In Read-Only Live Host DB Observation (Drive C)

### Sub-features
- `driveC.realdb_test_suite`: `ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts --timeout 30000` observes live OpenCode, Antigravity (+ Steward FK join `>= 95%`), and T3 Code DBs into a temporary control-plane SQLite DB.
- `driveC.zero_host_sidecars_created`: Pre/post scan confirms zero newly created `-shm`/`-wal` sidecars under `~/.local/share/opencode`, `~/.gemini`, and `~/.t3`.

### How to get to it (user POV)
- Maintainer runs the opt-in read-only smoke check on a developer host with real OpenCode/Antigravity/T3 databases to verify live schema compatibility and read-only opener invariants.

### Driving it with the actual harness
- Only under explicit opt-in authorization for reading live host DBs:
  `bun .agents/skills/verify-hivemind-substrate/scripts/verify-isolated-drive.ts --drive c-sidecars --evidence <path>`

### Gotchas
- Never write, `VACUUM`, or mutate host DBs. Existing `-wal`/`-shm` files held by already-running host apps are snapshotted *before* the drive; only *newly created* sidecars fail the gate.

---

## 6. Local OpenCode Snapshot IPC v2 & Live Daemon Dogfooding Parity (Drive D)

### Sub-features
- `driveD.local_build_snapshot_parity`: `node scripts/local-build.mjs check --config ~/.config/opencode/opencode.json` reports `clean` (exit `0`) vs `drift`/`stale` (exit `1`) vs `blocked` (exit `2`) without modifying configs or snapshots.
- `driveD.snapshot_ipc_channel_v2`: Evaluates the promoted snapshot's `dist/gui-experimental.cjs` in a strict 3-arg sandbox (`HIVEMIND_NO_AUTOSTART=1`, disposable temp `HIVEMIND_HOME`) and asserts `DaemonIpc.id === "hivemind-substrate.daemon.v2"` and exact `13` sorted `EXPECTED_DAEMON_IPC_METHODS`.
- `driveD.live_daemon_api_version_v2`: Read-only `GET /health` on live `~/.hivemind` daemon asserts `api_version >= 2` and non-empty `capabilities` (fails loudly on stale v0/v1 daemons or non-JSON error responses).
- `driveD.live_daemon_snapshot_parity`: Read-only `/bin/ps -ww -p <pid> -o args=` enforces symmetric parity: when `opencode.json` pins `.local-builds/<sha>`, requires the live daemon to run from that exact `.local-builds/<sha>` (fails loudly when a non-snapshot dev daemon or different snapshot digest is running); when `opencode.json` pins a source checkout (`status: "source"`), requires a non-snapshot live daemon whose args contain that checkout directory.
- `driveD.live_hub_effect_schema_decode`: Asserts live `GET /api/projects/:id/hub` returns `HTTP 200 && ok === true`, maps it via `mapHubResponse`, and validates full Effect 4 `Schema.encodeUnknownSync` + `Schema.decodeUnknownSync` round-trip through the promoted snapshot's `HubResponseSchema`.
- `driveD.live_daemon_health_and_routes`: Read-only probe of active `~/.hivemind` daemon (`daemon status --json`, `/health`, `/api/projects`, blank trajectory `< 50 KB`, and clean `hivemind_search` without `results` dup); reports `status: "blocked"` when `0` projects are indexed and `"fail"` on any HTTP/JSON error.

### How to get to it (user POV)
- Maintainer checks whether the installed OpenCode snapshot in `~/.config/opencode/opencode.json` and the live `~/.hivemind` daemon both run Rev 2 (`DaemonIpc` v2, `api_version >= 2`, matching snapshot digest, valid live `/hub` Effect 4 `Schema` decode) matching current workspace `HEAD`.

### Driving it with the actual harness
- Read-only check (never rebuilds snapshots, edits `opencode.json`, or starts/stops `~/.hivemind` daemon):
  `bun .agents/skills/verify-hivemind-substrate/scripts/verify-isolated-drive.ts --drive d --evidence <path>`

### Gotchas
- If `~/.config/opencode/opencode.json` points to an older `.local-builds/<sha>` snapshot, Drive D honestly reports `drift` (exit `1`) — rebuilding and updating `~/.config/opencode/opencode.json` requires separate snapshot/dogfooding scope.
- If a pre-Rev-2 daemon (`api_version < 2` or missing `api_version`), a non-snapshot dev daemon running against a `.local-builds/<sha>` config, or a skewed `.local-builds/<oldsha>` daemon is still running, `driveD.live_daemon_api_version_v2` and `driveD.live_daemon_snapshot_parity` fail loudly (`exit 1`) instead of masking version or snapshot skew.
- If the operator's `~/.hivemind` daemon is stopped, Drive D marks the 4 live daemon checks `status: "blocked"` (exit `2`) and refuses to start it.

---

## 7. Interactive OpenCode Desktop Control Center (`J5` Human UAT Boundary)

### Sub-features
- Live OpenCode Desktop Electron visual rendering of `1:Trajectory`, `2:Map` SVG+HTML canvas, `3:Setup`, `ComposerPill`, Click-to-`@ Mention`, and real macOS folder picker (`J5`).

### How to get to it (user POV)
- User opens OpenCode Desktop with the fresh local snapshot installed, toggles the Control Center side panel (`TitlebarItem` / `Slot["window.bottom"]`), inspects active/blank sessions, expands subagents, clicks `@ Mention`, tests `[Add Repository Folder]`, and triggers `[Prefetch Models]`.

### Driving it with the actual harness
- Headless Solid-DOM + real Effect 4 `Schema` + live IPC bridge behavior is exercised by `test/gui-plugin.test.ts` and `test/e2e-control-plane.test.ts` (`J6`) inside Drive A (`bun run prepublishOnly`).
- Live Electron Desktop visual rendering requires an interactive OpenCode Desktop session (or an external `verify-opencode-runtime` harness, which is not installed here).

### Gotchas
- Never mark `J5` or human UAT `DONE` based on Drive A/B/C/D alone. Keep `ENGINEERING_VERIFIED` and `UAT_PENDING` (or `BLOCKED` if live Electron visual verification was explicitly required) strictly distinct.
