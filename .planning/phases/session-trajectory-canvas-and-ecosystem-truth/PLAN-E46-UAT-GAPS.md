---
id: PLAN-E46-UAT-GAPS
kind: plan
uri: hm://coding-projects/hivemind-substrate/phases/session-trajectory-canvas-and-ecosystem-truth/PLAN-E46-UAT-GAPS
title: "Phase E4.6 UAT Gap Closure Plan: Versioned IPC v2, Daemon Wire Handshake, Sandboxed Launcher, Stopped-Daemon Recovery & 3-Layer OpenCode Auto-Detection"
phase: session-trajectory-canvas-and-ecosystem-truth
spec: .planning/SPEC.md
ui_spec: .planning/UI-SPEC.md
uat_ref: .planning/phases/session-trajectory-canvas-and-ecosystem-truth/UAT.md
adr_anchors: [ADR-007, ADR-008, ADR-014]
requirements: [REQ-E4-11, REQ-E4-12, REQ-E4-13, REQ-E4-14]
journeys: [J5, J6]
scenarios: [S21, S22, S23]
status: authorized
created: 2026-12-07
base_commit: 4964dad
---

# Phase `E4.6` UAT Gap Closure Plan (`PLAN-E46-UAT-GAPS`)

> **Authorization & Placement (`verify-work` Step 5 & `project-skeleton` Rule 4):** Restores live OpenCode Desktop `v2.4.5` behaviors already required by approved [`SPEC-E4-01`](../../SPEC.md) Rev 2.1, [`UI-SPEC-E4-01`](../../UI-SPEC.md) Rev 2.1, and accepted [`ADR-014`](../../architecture/ADR-014-session-bound-trajectory-canvas-mention-and-ecosystem-truth.md) (`D-14.6..D-14.9`) following the owner's verbatim UAT failure report recorded in [`UAT.md`](./UAT.md) (`status: authorized`, `acceptance: UAT_PENDING`).
>
> **Preserved Structural Invariants:** Zero new SQLite tables (exact **`25`** canonical objects, `user_version = 4`), exact **`13` live zero-orphan `DaemonIpc` methods** (additive optional fields only; channel bumped to **`"hivemind-substrate.daemon.v2"`**), strict **`4` MCP tools**, **7-module acyclic DAG** (`< 1,000` LOC ceiling; `< 400` LOC in `src/git-intel/lib/`), **zero `launcher.json`** or host-path leaks in `dist/`, and **zero** edits to protected paths or sibling `../hivemind-steward-oc-devin-dev`.

---

## 1. Forensic Root-Cause Traceability Matrix (`RC-1..RC-6`)

| Verbatim Owner UAT Failure ([`UAT.md`](./UAT.md)) | Proved Root Causes | Governing `ADR-014` Decisions | Closing Slice(s) |
|---|---|---|---|
| `"stale (Or borken? key \"workstreams\"???)"` + `setup-tab.tsx` `TypeError` on `undefined.length` | **`RC-1`:** OpenCode `v2.4.5` `createIpcClients` permanently caches `IpcClient` by `token.id` across hot-reloads; unversioned `"hivemind-substrate.daemon"` decoded Rev 2 payloads with stale cached schema.<br>**`RC-1b`:** `GetRecentHumanSessionsInputSchema.directory` required while `main-bridge.ts` treats it as optional.<br>**`RC-2`:** Live daemon ran stale E4.4–E4.5 code returning HTTP `404` on Rev 2 routes while advertising identical semver `"0.2.0-beta.1"` (no `api_version` / `capabilities` handshake). | `D-14.6`, `D-14.7` | `GAP-01`, `GAP-02`, `GAP-03` |
| `"Even try to add this folder's folder as project repo -> fail to start deamon ; fail to init"` | **`RC-3`:** Electron 3-arg sandbox exposes `require` with no `.resolve` and no `__dirname` (`moduleDir === undefined`); `launcher.ts` scanned `~/.hivemind/.local-builds/*` instead of `~/.config/opencode/opencode.json{,c}` roots, missed shim dirs in `trustedBunDirs`, exited `127` on `#!/usr/bin/env node` under bare macOS GUI `PATH`, swallowed stderr (`stdio: "ignore"`), and timed out at `5000 ms` while `lifecycle.ts` synchronously attached 11+ Git watchers before `Bun.serve`; `client.ts` failed `isOwnSourceDaemonDir` inside bundled `dist/session-archive.ts`.<br>**`RC-4`:** `dialog.tsx` hid `Add Repository Folder` while stopped, showed false `Registered Repositories (0)` when stopped/errored, and `runStageAInit` failed immediately instead of auto-starting the daemon. | `D-14.7`, `D-14.8` | `GAP-01`, `GAP-02`, `GAP-03` |
| `"No auto detection of what have been running as project already on OpenCOde"` | **`RC-5`:** `poller.ts` waited `15_000 ms` with zero startup poll; `poller-autoreg.ts` queried `opencode.db` unordered and sliced to `64` **before** filtering noise (`46/64` wasted on `/private/tmp/*`, `/var/folders/*`, worktrees), lacked `.hivemind-extracted`, and rejected nested subdirs without direct `.git`; `opencode.ts` never registered `ctx.location`; Desktop GUI never forwarded `ctx.servers.get(id)?.data.project.list()` live open projects. | `D-14.9` | `GAP-01`, `GAP-02`, `GAP-03` |
| False-green tests & verifier blind spots | **`RC-6`:** `test/gui-ipc.test.ts` discarded `token.spec` (zero Effect 4 `Schema` validation); launcher tests mocked `spawn` + injected `moduleDir`; zero tests for `poller-autoreg.ts`; `verify-hivemind-substrate` Drives A–D omitted 3-arg `main(ctx)` Effect `Schema` check, unmocked stripped-`PATH` snapshot launch, cold-start 75-noise `opencode.db` auto-detection, and live daemon `api_version` parity. | `D-14.6..D-14.9` | `GAP-01`, `GAP-02`, `GAP-03`, `GAP-04` |

---

## 2. Slice Dependency Graph & Execution Protocol

```text
GAP-01 (Daemon Wire v2, Recycling, Fast-Listen, Poller Auto-Reg, opencode.ts, client.ts)
  └──> GAP-02 (DaemonIpc v2, Effect 4 Schema Enforcement, Sandboxed Launcher, main-bridge Auto-Start & Recycling)
         └──> GAP-03 (Dialog Stopped/Error UX, Live Sidebar Project Discovery, setup-tab Guards, J6 E2E & Boundary Gates)
                └──> GAP-04 (verify-hivemind-substrate Upgrade: Drives A, B, D Parity & Evidence Closure)
```

**Mandatory Per-Slice AFK Loop (Direct on `main`, Zero Re-Review Churn):**
1. **TDD (`tdd`, `principle-test-behavior-not-implementation`):** Write failing behavioral RED tests at the public seam first, then implement minimal root-cause code to turn GREEN, keeping every modified file `< 1,000` LOC (split proactively if approaching `850` LOC) and zero unexempt empty `catch {}` blocks.
2. **Nyquist Gate:** Run the slice's exact Nyquist command (`< 60 s`, no watch mode) plus `bun run typecheck && bun run lint:boundaries`.
3. **Independent 2-Instance `/code-review` (`Spec` + `Standards/Security`):** One parallel review pass -> 1 consolidated remediation if findings exist -> re-run slice gate -> `atomic-git-commit` -> advance immediately.

---

## 3. Ordered Vertical Slices (`GAP-01..GAP-04`)

### `GAP-01` — Daemon Wire Capability Handshake (`v2`), Stale Recycling, Fast Post-Listen Startup, Recency-First `poller-autoreg` & `opencode.ts` Passive Registration

- **Anchors:** `REQ-E4-11`, `REQ-E4-14`, `ADR-014` (`D-14.7`, `D-14.8`, `D-14.9`), `J6`, `S21`, `S23`, `RC-2`, `RC-3`, `RC-5`, `RC-6`.
- **Write Lease (Strict):**
  - `src/daemon/index.ts`
  - `src/daemon/client.ts` *(currently `921` LOC — extract autostart/config-discovery/fail-closed PID recycle helpers into `src/daemon/lib/client-autostart.ts` so `client.ts` stays **`< 850` LOC**)*
  - `src/daemon/lib/client-autostart.ts` *(new — zero `bun:sqlite`, zero `store`/`git-intel`/`observers`/`daemon/index.ts`, compliant with `.dependency-cruiser.cjs:115-119`)*
  - `src/daemon/lib/lock.ts`
  - `src/daemon/lib/http-router.ts`
  - `src/daemon/lib/lifecycle.ts`
  - `src/daemon/lib/poller.ts`
  - `src/daemon/lib/poller-autoreg.ts` *(currently `766` LOC — keep `< 950` LOC; extract pure path/candidate helper inside `src/daemon/lib/` if needed)*
  - `src/cli/lib/commands-daemon.ts`
  - `src/surfaces/opencode.ts`
  - `test/poller-autoreg.test.ts` *(new)*
  - `test/daemon-e3.test.ts`
  - `test/opencode-surface.test.ts`
  - `test/e2e-control-plane.test.ts` *(strictly lines `1163`, `1492`, `1655`, `3046` ONLY for un-isolated `startControlPlaneDaemon` calls so `bun run test` stays 100% green after `GAP-01`)*
- **Implementation Contract:**
  1. **Wire Capability Handshake & Fail-CLOSED PID Kill Verifier (`lock.ts`, `http-router.ts`, `lifecycle.ts`, `daemon/index.ts`, `client.ts`, `client-autostart.ts`, `commands-daemon.ts`):**
     - Define and export `DAEMON_API_VERSION = 2` and `DAEMON_CAPABILITIES = ["trajectory_v1", "recent_sessions_v1", "slim_hub_v2", "models_prefetch_v1", "setup_v2"] as const`.
     - Include `api_version: DAEMON_API_VERSION` and `capabilities: [...DAEMON_CAPABILITIES]` in both `GET /health` (`http-router.ts`) and `~/.hivemind/daemon.json` (`writeDaemonDescriptorAtomic` in `lifecycle.ts` + `DaemonDescriptor` / `DaemonHealthPayload` in `lock.ts` + `DaemonConnectionInfo` in `client.ts`).
     - In `discoverDaemon()` (`client.ts`), expose `apiVersion` (`number`, defaulting `0` when absent) and `capabilities` (`readonly string[]`). Add optional `minApiVersion?: number` (default `DAEMON_API_VERSION` for `ensureDaemonRunning()`, optional for raw inspection) so legacy `api_version < 2` daemons are detected as stale-incompatible rather than silently accepted.
     - Keep `isHivemindDaemonProcess` (`src/daemon/lib/lock.ts:77-97`) strictly for lock-theft protection (since it intentionally fails OPEN when `ps` fails, and `lock.ts` imports `store/`). Implement a separate **fail-CLOSED** kill verifier `isVerifiedHivemindDaemonPidForSignal(pid)` in `src/daemon/lib/client-autostart.ts` (consumed by `src/daemon/client.ts` & `src/cli/lib/commands-daemon.ts`): executes `/bin/ps` (or augmented-`PATH` `ps`), rejects `pid === process.pid`, returns **`false`** on any error/timeout/non-zero exit/empty stdout, and authorizes `SIGTERM` ONLY when `HIVEMIND_DAEMON_CMD_RE.test(cmd)` explicitly matches **AND** `/health` verified `health.pid === pid`.
     - In `ensureDaemonRunning()` (`client.ts`) and `startDaemonDetached()` (`commands-daemon.ts`), when a live daemon is discovered with `apiVersion < DAEMON_API_VERSION`, call `isVerifiedHivemindDaemonPidForSignal(pid)` (failing closed if `false`), send `SIGTERM`, wait boundedly for exit + lock release (capped at **1 recycle attempt** per call so corrupt configs never infinite-loop), and then launch the current daemon. Raise detached startup wait default in `commands-daemon.ts` and `client.ts` to `10_000 ms`.
  2. **Fast Post-Listen Startup, Immediate Non-Blocking Startup Poll & 36-Site Test Isolation (`lifecycle.ts`, `poller.ts`, existing tests):**
     - Add `deferStart?: boolean` (or explicit `poller.start()` called **after** `Bun.serve` binds and `writeDaemonDescriptorAtomic` succeeds in `lifecycle.ts`) and **`immediateStartupPoll?: boolean`** on `StartControlPlaneDaemonOptions` and `DaemonPollerOptions` (default **`true`** in production) so `startControlPlaneDaemon()` binds the HTTP listener and writes `daemon.json` **before** iterating synchronous multi-repo `syncWatchedProjects()`.
     - Schedule `syncWatchedProjects()` and (when `immediateStartupPoll !== false`) one immediate non-blocking `pollObserversNow()` via `startupTimer = setTimeout(..., 0)` (`.unref?.()`) right after listen so `GET /health` responds in `< 200 ms` even with 15+ registered repos and cold-start auto-detection begins immediately instead of waiting `15_000 ms`. **Cancel `startupTimer` cleanly inside `poller.stop()` before `checkpointAndClose(db)`** so stopping a daemon never races with a pending startup tick. Keep existing `pollIntervalMs` interval timer active afterward.
     - Update all **36** existing un-isolated `startControlPlaneDaemon` test sites with `immediateStartupPoll: false` (or isolated observer paths) across `test/daemon-e3.test.ts` (`31` sites), `test/opencode-surface.test.ts` (line `1831`), and `test/e2e-control-plane.test.ts` (lines `1163`, `1492`, `1655`, `3046`) so no existing test scans live host DBs and `bun run test` stays 100% green after `GAP-01`.
  3. **Recency-First Pre-Cap `poller-autoreg.ts`, Git-Root Walk-Up & Explicit `allowAutoRegisterPrefixes` Seam:**
     - Add `".hivemind-extracted"` to `AUTOREG_EXCLUDED_SEGMENTS` (alongside existing `.desk-gate*`, `/tmp`, `/private/tmp`, `/var/folders`, `.local`, etc.) and explicitly exclude OpenCode internal worktree caches (`/.local/share/opencode/worktree/`).
     - Add **`allowAutoRegisterPrefixes?: readonly string[]`** (default `[]`, preserving 100% strict production filtering) on `AutoRegisterObservedReposOptions`, `DaemonPollerOptions`, `StartControlPlaneDaemonOptions`, and `OpenCodePluginDeps`. Inside `isAutoRegisterExcludedPath(candidate, allowPrefixes)`, exempt **ONLY** the system-temp root prefix check (`/tmp`, `/private/tmp`, `/var/folders`, `/private/var/folders`, `/var/tmp`, `/private/var/tmp`) when `candidate` is strictly inside an allowed prefix, while **STILL** enforcing ALL segment exclusions (`.hivemind-extracted`, `.desk-gate*`, `-rollback-`, `.local`, `.git`, etc.) everywhere — so isolated `tmpdir()` tests, `J6`, and Drive B simultaneously prove temp/worktree noise is blocked AND real isolated Git repos inside `tmpdir()` auto-register cleanly.
     - Query `opencode.db` `project` (`SELECT worktree FROM project WHERE ... ORDER BY time_updated DESC`, guarding gracefully if `time_updated` column is absent in minimal test schemas) and `session_v2` (`SELECT directory FROM session_v2 WHERE ... ORDER BY time_updated DESC`), plus T3 (`ORDER BY updated_at DESC` when available).
     - Filter every candidate with `isAutoRegisterExcludedPath(candidate, allowAutoRegisterPrefixes)` and `isIgnoredRepoPath(candidate, ignoredPaths)` **BEFORE** enforcing `MAX_CANDIDATE_ROOTS_PER_POLL` (`64`), preserving recency order so `75+` `/private/tmp/*` / worktree rows NEVER starve real repositories!
     - Replace the brittle direct `existsSync(path.join(normalizedCandidate, ".git"))` check with a bounded upward directory walk (`findEnclosingGitRoot(dir)`) stopping at filesystem root / home dir / excluded root and checking `existsSync(path.join(cur, ".git"))` (handling both `.git` directories and linked-worktree `.git` files) before passing to `inspectRepositoryGitIdentity`.
  4. **Bundled `client-autostart.ts` Snapshot Discovery & `opencode.ts` Passive Project Registration:**
     - Extract `resolveAutoStartCommand()`, validated `opencode.json{,c}` config discovery, and fail-closed `isVerifiedHivemindDaemonPidForSignal()` into `src/daemon/lib/client-autostart.ts` (zero `bun:sqlite`, zero `store`/`git-intel`/`observers`/`daemon/index.ts`, keeping `src/daemon/client.ts` **`< 850` LOC**). Scan validated `hivemind-substrate` package roots from `~/.config/opencode/opencode.json{,c}` (and `XDG_CONFIG_HOME/opencode/opencode.json{,c}`, strict `realpathSync` + `package.json` `name === "hivemind-substrate"`, zero `launcher.json`) and expand `trustedBinaryDirs()` (`~/.mise/shims`, `~/.asdf/shims`) so single-file `dist/session-archive.ts` starts the daemon cleanly under bare `PATH`.
     - In `src/surfaces/opencode.ts`, raise/omit the hardcoded `startTimeoutMs: 5000` at line `167` to **`10_000`** (matching `ensureDaemonRunning()` default), forward `deps.allowAutoRegisterPrefixes`, and once `activeConnection` is available (at `setup(ctx)` or right after `startDaemonInBackground()` resolves), fire a single deduplicated non-blocking `POST /api/projects/bootstrap/init` (`{ repo_path: projectRoot }`) if `projectRoot` is not excluded and not already registered (check `GET /api/projects` first or keep idempotent/fast, failing soft on `NotAGitRepoError` or offline daemon). Run this registration unconditionally for **every** OpenCode workspace — including sessions using `STEWARD_OWNED_PROVIDERS` — without mutating prompts, `event.messages`, or `system[0]`.
- **TDD Behavioral Tests (RED -> GREEN):**
  - `test/poller-autoreg.test.ts`: (a) seed synthetic `opencode.db` with `75` `/private/tmp/*`, `/private/var/folders/*`, `.hivemind-extracted`, `.desk-gate-run`, and OpenCode worktree rows plus `2` real recent Git repos inside an `allowAutoRegisterPrefixes`-scoped temp dir (including a nested subfolder `packages/sub` without direct `.git`, PLUS a `.hivemind-extracted` / `.desk-gate-run` subdir inside that same allowed prefix) -> assert both real repos are discovered & auto-registered within `< 64` cap while `0` temp or segment-excluded noise rows register; (b) assert recency ordering puts newest real repos first; (c) assert `ignored-repos.json` still blocks muted repos.
  - `test/daemon-e3.test.ts`: (a) `GET /health` & `daemon.json` expose `api_version: 2` and `capabilities`; (b) `startControlPlaneDaemon` responds to `/health` quickly, triggers immediate startup poll when `immediateStartupPoll: true` without waiting `15 s`, and cancels `startupTimer` cleanly on `stop()`; (c) `ensureDaemonRunning()` detects a mock live HTTP server advertising `api_version: 1` (or missing `api_version`), recycles it once ONLY when fail-closed `isVerifiedHivemindDaemonPidForSignal(pid)` passes (and sends **zero** `SIGTERM` when `pid === process.pid`, `ps` fails/returns empty, command does not match `HIVEMIND_DAEMON_CMD_RE`, or `health.pid !== pid`), and verifies `client.ts` (`< 850` LOC) resolves validated `opencode.jsonc` snapshot roots.
  - `test/opencode-surface.test.ts`: assert `createPlugin().setup(ctx)` passively registers `ctx.location.worktree` (using `allowAutoRegisterPrefixes` for temp test repo) against the daemon even when the active session runs on a `STEWARD_OWNED_PROVIDERS` model (`antigravity`), while still skipping prompt/onboarding mutation for Steward and using `10_000 ms` start timeout.
- **Nyquist Gate (`GAP-01`):**
  - **Command:** `bun test test/poller-autoreg.test.ts test/daemon-e3.test.ts test/opencode-surface.test.ts test/e2e-control-plane.test.ts && bun run typecheck && bun run lint:boundaries`
  - **Fails when:** `GET /health` omits `api_version: 2`, fail-closed `isVerifiedHivemindDaemonPidForSignal` fails open or fails to recycle verified stale `api_version < 2` daemons, `src/daemon/client.ts >= 850` LOC or `client-autostart.ts` violates `.dependency-cruiser.cjs`, startup blocks on watcher init or leaks `startupTimer` after `stop()`, any of the 36 existing `startControlPlaneDaemon` test sites leaks host polls, `75` noisy `opencode.db` rows starve real repos or nested subdirs fail to walk up to `.git`, or `opencode.ts` fails to passively register `ctx.location` on Steward sessions.

---

### `GAP-02` — Versioned `DaemonIpc` (`"hivemind-substrate.daemon.v2"`), Effect 4 `Schema` Enforcement, Sandboxed `launcher.ts` & `main-bridge.ts` Auto-Start / Recycling

- **Anchors:** `REQ-E4-11`, `REQ-E4-12`, `REQ-E4-13`, `ADR-014` (`D-14.6`, `D-14.7`, `D-14.8`, `D-14.9`), `J6`, `S21`, `S22`, `RC-1`, `RC-1b`, `RC-2`, `RC-3`, `RC-4`, `RC-6`.
- **Write Lease (Strict):**
  - `src/surfaces/lib/gui/ipc-contract.ts`
  - `src/surfaces/lib/gui/launcher.ts` *(currently `581` LOC — keep `< 850` LOC)*
  - `src/surfaces/lib/gui/daemon-lifecycle.ts` *(new — pure DI, zero `require("node:*")`, zero `any`/`as` casts matching `test/boundaries.test.ts:275` and `test/gui-ipc.test.ts:337-349`)*
  - `src/surfaces/lib/gui/main-bridge.ts` *(currently `746` LOC — keep strictly **`< 800` LOC** matching `test/gui-ipc.test.ts:327`; extract fail-closed PID kill verifier, stale-daemon recycle, and boot auto-start helpers into pure-DI `src/surfaces/lib/gui/daemon-lifecycle.ts` and `opencode.json(c)` parser into `launcher.ts`!)*
  - `src/surfaces/lib/gui/response-mappers.ts` *(only for `extractOpenDirectories` helper if needed)*
  - `bin/hivemind.mjs` *(add `~/.mise/shims` and `~/.asdf/shims` at lines `61-66` matching `launcher.ts`)*
  - `test/gui-ipc.test.ts`
- **Implementation Contract:**
  1. **Versioned `DaemonIpc` (`ipc-contract.ts`, `main-bridge.ts`):**
     - Bump `DaemonIpc.id` from `"hivemind-substrate.daemon"` to **`"hivemind-substrate.daemon.v2"`**.
     - Preserve the **exact `13` live method keys** (`getHub`, `getSessionTrajectory`, `getRecentHumanSessions`, `getSetupReadiness`, `runStageAInit`, `runImpactedTests`, `stageHandoffPacket`, `reassignWorkstream`, `installSkills`, `wireHarnesses`, `prefetchModels`, `getEcosystemDiagnostics`, `startDaemon`).
     - Fix `GetRecentHumanSessionsInputSchema`: change `directory: Schema.String` -> `directory: Schema.optional(Schema.NullOr(Schema.String))` (`RC-1b`), and narrow **`input.directory ?? undefined`** at `src/surfaces/lib/gui/main-bridge.ts:522` when calling `resolveProjectIdForRequest`.
     - Extend `ProjectRefInputSchema` struct variant additively with `openDirectories: Schema.optional(Schema.Array(Schema.String))` (accepting live OpenCode sidebar directories on `getHub` without adding a 14th IPC method).
  2. **Sandboxed `opencode.json(c)` Package Discovery, Direct `bunAbs` Launch & SIGPIPE-Safe Stderr Capture (`launcher.ts`, `bin/hivemind.mjs`):**
     - Add validated config discovery inside `resolveInstalledCliCandidate()` (running BEFORE stale `~/.hivemind/.local-builds/*` and global `PATH` fallback): read `~/.config/opencode/opencode.json`, `~/.config/opencode/opencode.jsonc`, and `$XDG_CONFIG_HOME/opencode/opencode.json{,c}` (when set); strip `//` and `/* */` JSONC comments safely (respecting string literals); extract plugin entries (`string` or `{ package: string }`); expand `file://` URLs and leading `~`; resolve relative paths against the config directory; and validate every candidate through `probePackageRoot(dir, null, fsMod, pathMod)` enforcing strict `realpathSync` + `package.json` `name === "hivemind-substrate"` (**zero `launcher.json`**, zero unverified paths!).
     - Expand `trustedBunDirs()` to include `~/.bun/bin`, `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, `~/.mise/shims`, `~/.asdf/shims`, `~/.volta/bin` — and add `~/.mise/shims` and `~/.asdf/shims` to `bin/hivemind.mjs:61-66` so CLI and GUI launcher discovery match 1:1; expand `buildAugmentedPath()` to include `~/.mise/shims`, `~/.asdf/shims`, `~/.volta/bin`, `~/.local/bin`, `~/.bun/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, plus active `~/.nvm`/`~/.fnm` default shims if present.
     - Always prefer direct `bunAbs` (`[bunAbs, "run", cliEntryOrBinScript, "daemon", "start", "--home", homeDir]`) over executing `bin/hivemind.mjs` via its `#!/usr/bin/env node` shebang so fnm/nvm macOS hosts never exit `127` under bare Electron `PATH`.
     - Upgrade `spawnDaemonDetached()` to capture bounded scrubbed stderr (`<= 4 KB`) **SIGPIPE-safely**: either pipe stderr ONLY for a short-lived CLI wrapper with `child.stderr?.unref?.()` + bounded buffer, or redirect stderr to a `0600` temp startup log file unlinked on readiness/exit (so a long-lived detached daemon never receives `SIGPIPE` when Electron detaches/closes the pipe), keeping **`SpawnedProcessLike.stderr` optional** for mock compatibility. Surface scrubbed startup error excerpts in `StartDaemonResponse.error` and `currentState.lastError`.
  3. **Fail-CLOSED Stale-Daemon Recycling, Boot Auto-Start Opt-Out, `runStageAInit` Auto-Start & `openDirectories` Registration (`daemon-lifecycle.ts`, `main-bridge.ts`):**
     - Extract pure-DI helpers into `src/surfaces/lib/gui/daemon-lifecycle.ts` (zero `require("node:*")`, zero `any`/`as` casts matching `test/boundaries.test.ts:275` & `test/gui-ipc.test.ts:337-349`, keeping `main-bridge.ts` strictly **`< 800` LOC** matching `test/gui-ipc.test.ts:327`).
     - Implement **fail-CLOSED** `isVerifiedHivemindDaemonPidForSignal(pid)` in `daemon-lifecycle.ts` via DI `childProcMod`: executes `/bin/ps` (or augmented-`PATH` `ps`), rejects `pid === process.pid`, returns **`false`** on any error/timeout/non-zero exit/empty stdout, and authorizes `SIGTERM` ONLY when `HIVEMIND_DAEMON_CMD_RE.test(cmd)` explicitly matches **AND** `/health` verified `health.pid === pid`.
     - Require `api_version >= 2` (`DAEMON_API_VERSION`) inside `probeDaemon()`. When `GET /health` responds `200` with missing or `< 2` `api_version`, verify ownership via fail-closed `isVerifiedHivemindDaemonPidForSignal(pid)`, cleanly send `SIGTERM` + bounded exit wait (**max 1 recycle attempt per boot/action** to prevent restart loops), and spawn the new daemon cleanly.
     - Raise default `startTimeoutMs` from `5000` to **`10_000`** ms.
     - Add **`autoStartOnBoot?: boolean`** on `DaemonMainBridgeOptions` (default **`true`** unless `envObj.HIVEMIND_NO_AUTOSTART === "1"`, and strictly gated by `!disposed` before scheduling or spawning): attempt one non-blocking daemon auto-start on `createDaemonMainBridge` boot when initial `probeDaemon()` reports stopped or stale `api_version < 2`; keep `dispose()` clean within `<= 3 s` and never kill the daemon on dispose.
     - Add **`allowAutoRegisterPrefixes?: readonly string[]`** (default `[]`) on `DaemonMainBridgeOptions`: `getHub({ openDirectories })` exempts ONLY the system-temp root prefix check inside allowed prefixes while still enforcing all segment exclusions everywhere.
     - Update `runStageAInit`: if daemon is stopped or stale `api_version < 2`, invoke the internal `ensureDaemonStarted(caller.signal)` helper first before posting `/api/projects/:id/init`; surface actionable scrubbed copy if daemon start fails or `NotAGitRepoError` is returned (and let `inspectRepositoryGitIdentity` resolve nested subfolders to their enclosing Git root cleanly).
     - Update `getHub`: when `input` includes `openDirectories` (capped at `<= 16` unique normalized dirs, skipped if excluded via path filters or already matched in `projects` or previously failed in a per-bridge `attemptedAutoInitDirs` set), trigger passive out-of-repo registration (`POST /api/projects/bootstrap/init`) for newly discovered open Git repos and return the updated project list cleanly (failing soft per directory so a non-Git open folder never breaks `getHub`!).
     - Keep `src/surfaces/lib/gui/main-bridge.ts` strictly within `["node:child_process", "node:fs", "node:os", "node:path"]` lazy `require("node:*")` allowlist (`test/boundaries.test.ts` `gui-forbidden-import`).
- **TDD Behavioral Tests (RED -> GREEN in `test/gui-ipc.test.ts`):**
  - Upgrade `createFakeMainContext()` to **mandatory Effect 4 `Schema` enforcement mirroring OpenCode Desktop's exact codec (`Schema.encodeUnknownSync` + `Schema.decodeUnknownSync`)**: wrap `state()`, every `methods[name](input, caller)` call, and every `emit("hubUpdated", data)`, PLUS add a dedicated test proving that passing missing/extra required fields throws an Effect `Schema` parse error!
  - Update all **14 existing mock `/health` handlers** in `test/gui-ipc.test.ts` to include `api_version: 2`, alongside adding stale `api_version: 1` recycle + fail-closed `isVerifiedHivemindDaemonPidForSignal` negative tests (`pid === process.pid`, `ps` error/non-zero/empty stdout, non-matching cmd, or `health.pid !== pid` sends zero `SIGTERM`).
  - Include `src/surfaces/lib/gui/daemon-lifecycle.ts` in the static zero-`any`/zero-`as`/zero-`node:*` check (`test/gui-ipc.test.ts:316-350`) and verify `countLoc(main-bridge.ts) < 800`.
  - Assert `DaemonIpc.id === "hivemind-substrate.daemon.v2"`, exact 13 sorted method names, and `getRecentHumanSessions({ projectId })` (omitting `directory` and passing `directory: null`) passes real Effect 4 `Schema` validation (`RC-1b`).
  - Add an **unmocked subprocess launcher test** (zero mocked `childProcess.spawn`, `moduleDir: undefined`, stripped `PATH: "/usr/bin:/bin:/usr/sbin:/sbin"`, temp `HOME` with `~/.config/opencode/opencode.jsonc` pointing to a real local package root + real `bun` symlink in temp `~/.bun/bin` or real resolved `bun`) proving `createDaemonMainBridge` starts a real detached daemon in temp `HIVEMIND_HOME` and completes `getHub` + `runStageAInit` cleanly!
  - Add tests for: (a) stale `api_version: 1` mock daemon detection & single-attempt recycle + fail-closed PID check; (b) `autoStartOnBoot: false`, `HIVEMIND_NO_AUTOSTART: "1"`, and `disposed` guard suppressing boot spawns; (c) `runStageAInit` auto-starting a stopped daemon before initializing a Git repo & resolving a nested subfolder to its enclosing Git root while returning clear error on a non-Git dir; (d) `getHub({ openDirectories })` with `allowAutoRegisterPrefixes` passively registering an unregistered isolated `tmpdir()` Git repo once while blocking excluded temp/segment noise and failing soft on a non-Git dir; (e) SIGPIPE-safe bounded stderr capture surfaced when spawn fails early (and existing mocks omitting `stderr` stay compatible).
- **Nyquist Gate (`GAP-02`):**
  - **Command:** `bun test test/gui-ipc.test.ts && bun run typecheck && bun run lint:boundaries`
  - **Fails when:** `DaemonIpc.id !== "hivemind-substrate.daemon.v2"`, any of the 13 methods fails real Effect 4 `Schema.encodeUnknownSync` / `Schema.decodeUnknownSync` round-trip (including `getRecentHumanSessions` without `directory` or `getHub` with `openDirectories`), fail-closed PID verifier fails open, `autoStartOnBoot`/`HIVEMIND_NO_AUTOSTART` fails to suppress boot spawn, `moduleDir === undefined` + stripped `PATH` fails to start a real daemon via `opencode.json(c)`, `runStageAInit` fails when daemon starts stopped, `main-bridge.ts >= 800` LOC, or `daemon-lifecycle.ts` imports `node:*` / contains `any` or `as` casts.

---

### `GAP-03` — Truthful `dialog.tsx` Stopped/Error UX, Live Sidebar Project Discovery (`gui.tsx`), Defensive `setup-tab.tsx`, `J6` E2E & Boundary Parity

- **Anchors:** `REQ-E4-12`, `REQ-E4-13`, `UI-SPEC-E4-01` §2 & §3.1, `ADR-014` (`D-14.6`, `D-14.8`, `D-14.9`), `J6`, `S21`, `S22`, `S23`, `RC-1`, `RC-4`, `RC-5`, `RC-6`.
- **Write Lease (Strict):**
  - `src/surfaces/gui.tsx`
  - `src/surfaces/lib/gui/dialog.tsx`
  - `src/surfaces/lib/gui/setup-tab.tsx`
  - `src/surfaces/lib/gui/trajectory-mappers.ts` *(if `fetchHubDeduplicated` forwards `openDirectories`)*
  - `test/gui-plugin.test.ts`
  - `test/e2e-control-plane.test.ts`
  - `test/boundaries.test.ts` *(add 3-arg sandbox `main(ctx)` Effect 4 `Schema` check & `DaemonIpc.id === "hivemind-substrate.daemon.v2"` assertion without regressing existing `checkE4DocConsistency`)*
- **Implementation Contract:**
  1. **Live OpenCode Sidebar Project Collection (`gui.tsx` & `dialog.tsx`):**
     - Add a pure, defensive helper `collectOpenDesktopDirectories(ctx)` reading:
       - `ctx.servers.list()` -> `ctx.servers.get(id)?.data?.project?.list?.() ?? []` -> extract `p.canonical` (verified in `@opencode/client/dist/promise/generated/types.d.ts:1236-1245`), `p.sandboxes ?? []`, and a defensive runtime property guard (`"worktree" in p && typeof p.worktree === "string"` — zero `as` cast!).
       - `ctx.sessions.current()?.directory` and `ctx.sessions.list().map(s => s.location?.directory)`.
     - Deduplicate, strip empty/root `/` strings, cap at `16`, and forward as `openDirectories` into `ipc.getHub({ projectId, directory, openDirectories })` from both `gui.tsx` (`sharedHubState` / `fetchHubDeduplicated`) and `dialog.tsx` (`MultiProjectHubDialog`).
  2. **Truthful Degraded States & Always-Visible `Add Repository Folder` (`dialog.tsx`):**
     - Remove `!daemonStopped()` guard hiding `Add Repository Folder` in `dialog.tsx` footer (`Show when={props.desktopAvailable}`) so users can ALWAYS pick a Git folder (even while the daemon is stopped; `runStageAInit` auto-starts the daemon cleanly in `GAP-02`!).
     - Gate `Registered Repositories (N)` and `"No repositories registered yet"` strictly behind `!daemonStopped() && !errorText()` so a stopped daemon or hub error NEVER displays a false `Registered Repositories (0)`!
     - When `daemonStopped()` is true, display calm stopped copy (`"Hivemind daemon is currently stopped. Start the daemon or click Add Repository Folder to launch and index automatically."`) alongside `[Start Daemon]` and `[Add Repository Folder]`.
     - When `errorText()` is non-null, display the scrubbed error banner with `[Retry]` (and `[Start Daemon]` if connection/daemon error) without rendering a fake empty repository list underneath.
     - When `runStageAInit` returns a `NotAGitRepoError` / `"not a git repository"` error, render clear, actionable guidance (`"Selected folder is not inside a Git repository. Choose a Git repository folder or subfolder."`).
  3. **Defensive `setup-tab.tsx` Guards (`RC-1` crash hardening):**
     - Guard lines `138-150` (`setup.installed_harnesses`, `setup.uninstalled_harnesses`, `setup.harnesses`) AND lines `154`, `496`, `509` (`props.setup?.acp_registry?.entries`, `props.setup?.acp_registry?.quarantined_count`, `skillsPack()?.skills`) with optional chaining + `Array.isArray(...)` fallbacks so partial/degraded responses can NEVER throw `TypeError: Cannot read properties of undefined (reading 'length')`.
  4. **3-Arg Sandbox + Effect 4 `Schema` Gate in `test/boundaries.test.ts` & `J6` E2E (`test/e2e-control-plane.test.ts`, `test/gui-plugin.test.ts`):**
     - In `test/gui-plugin.test.ts`: test all 4 `UI-SPEC-E4-01` §3.1 degraded states (stopped daemon keeps `Add Repository Folder` visible & hides false `Registered Repositories (0)`, error state hides false `Registered Repositories (0)`, non-Git error guidance, `setup-tab` defensive rendering with missing/partial harness arrays, missing `acp_registry`, and missing `skillsPack().skills`, and `gui.tsx` + `dialog.tsx` forwarding `server.data.project.list()` `.canonical` dirs into `getHub({ openDirectories })`).
     - In `test/e2e-control-plane.test.ts`: add end-to-end **Journey `J6`** test exercising cold-start `~/.hivemind` (`0` projects) + real noisy `opencode.db` (`75` temp/worktree/segment-excluded noise rows + `2` real Git repos inside an `allowAutoRegisterPrefixes`-scoped temp workspace) + real `startControlPlaneDaemon` (`api_version: 2`, `immediateStartupPoll: true`, `allowAutoRegisterPrefixes`) + real `createDaemonMainBridge` (`"hivemind-substrate.daemon.v2"`, `allowAutoRegisterPrefixes`, `Schema.encodeUnknownSync` + `Schema.decodeUnknownSync` validated) + `setup(ctx)` live sidebar `openDirectories` + stopped-daemon `runStageAInit` recovery!
     - In `test/boundaries.test.ts`: extend Gate `#4` (`dist/gui-experimental.cjs` 3-arg sandbox test) with **`HIVEMIND_NO_AUTOSTART = "1"`** (so schema validation never spawns background daemons) to verify `def.main(mockMainCtx)` provides `DaemonIpc` with `id === "hivemind-substrate.daemon.v2"` and passes real Effect 4 `Schema.encodeUnknownSync` + `Schema.decodeUnknownSync` round-trip validation on the bundled module.
- **Nyquist Gate (`GAP-03`):**
  - **Command:** `bun run build && bun test test/gui-plugin.test.ts test/e2e-control-plane.test.ts test/boundaries.test.ts && bun run typecheck && bun run lint:boundaries`
  - **Fails when:** `dialog.tsx` renders `Registered Repositories (0)` while stopped or errored, hides `Add Repository Folder` while stopped, `setup-tab.tsx` throws on partial setup payload, `gui.tsx`/`dialog.tsx` fail to forward `server.data.project.list()` `.canonical` paths, `J6` E2E fails, or bundled `dist/gui-experimental.cjs` fails 3-arg sandbox `main(ctx)` Effect 4 `Schema` validation.

---

### `GAP-04` — Project-Local Verifier Upgrade (`/maintain-verification-skill` on `.agents/skills/verify-hivemind-substrate/`)

- **Anchors:** `REQ-E4-11`, `REQ-E4-12`, `REQ-E4-13`, `REQ-E4-14`, `CONTROL-PLANE-BLUEPRINT.md` §6 Gate `#10`, `J6`, `S21..S23`, `RC-6`.
- **Write Lease (Strict):**
  - `.agents/skills/verify-hivemind-substrate/SKILL.md`
  - `.agents/skills/verify-hivemind-substrate/references/feature-map.md`
  - `.agents/skills/verify-hivemind-substrate/scripts/verify-isolated-drive.ts`
  - `.agents/skills/verify-hivemind-substrate/scripts/verify-fixtures.ts`
  - `.agents/skills/verify-hivemind-substrate/scripts/verify-host-drives.ts`
- **Implementation Contract (Load `maintain-verification-skill` before editing):**
  1. **Drive A (`--drive a-dist` in `verify-host-drives.ts`):**
     - Keep `driveA.gui_zero_executable_leaks` (incl. zero `launcher.json` leaks!) and `driveA.gui_3arg_window_sandbox`.
     - Add **`driveA.gui_3arg_main_effect_schema`**: with **`HIVEMIND_NO_AUTOSTART = "1"`** (preventing stray background daemon spawns), execute `def.main(mockMainCtx)` directly from the built `dist/gui-experimental.cjs` inside the 3-arg sandbox, assert provided channel `id === "hivemind-substrate.daemon.v2"` and `13` method keys, and validate live Effect 4 `Schema.encodeUnknownSync` + `Schema.decodeUnknownSync` on `state()`, `getHub`, `getSessionTrajectory`, `getRecentHumanSessions` (without `directory`), `getSetupReadiness`, and `startDaemon`.
     - Add **`driveA.stripped_path_snapshot_launch`**: inside a disposable `/tmp/hm-verify-a-*` directory (strictly cleaned in `finally`), write a temp `~/.config/opencode/opencode.jsonc` pointing to the built package root, leave **`HIVEMIND_NO_AUTOSTART` unset**, run the `dist/gui-experimental.cjs` `main(ctx)` `startDaemon()` under `moduleDir === undefined` and stripped `PATH="/usr/bin:/bin:/usr/sbin:/sbin"` (with `HIVEMIND_HOME` in `/tmp`), assert the real daemon starts (`api_version >= 2`), stop all run-owned daemon PIDs cleanly in `finally`, and remove `/tmp/hm-verify-a-*`.
  2. **Drive B (`--drive b` in `verify-isolated-drive.ts` & `verify-fixtures.ts`):**
     - Add **Phase 0 Cold-Start Auto-Detection & Stopped-Daemon Recovery** (`driveB.cold_start_75_noise_autodetect` & `driveB.stopped_daemon_run_stage_a_init`):
       - Before any manual `hivemind init`, seed the isolated `opencode.db` with `75` noisy `/private/tmp/*` / `/private/var/folders/*` / `.hivemind-extracted` / `.desk-gate-*` / worktree rows plus `2` real Git repos inside an `allowAutoRegisterPrefixes`-scoped `/tmp/hm-verify-b-*/repos` prefix (one referenced via a nested subfolder, plus a segment-excluded `.hivemind-extracted` dir inside that same prefix), launch a fresh `0`-project daemon (`api_version === 2`, `immediateStartupPoll: true`, `allowAutoRegisterPrefixes`), wait boundedly for the immediate startup poll (without waiting `15 s`), and assert both real repos auto-register and `0` noise paths register.
       - Verify `createDaemonMainBridge` `runStageAInit` (with `allowAutoRegisterPrefixes`) against a stopped isolated daemon auto-starts the daemon and initializes a fresh Git repo cleanly, while rejecting a non-Git temp dir with a truthful `NotAGitRepoError` message.
     - Keep all 14 existing Drive B assertions green and clean up all owned `/tmp/hm-verify-b-*` dirs & PIDs in `finally`.
  3. **Drive D (`--drive d` in `verify-host-drives.ts`):**
     - Keep read-only posture (never mutates host config, never starts/stops `~/.hivemind` daemon).
     - Add **`driveD.live_daemon_api_version_v2`**: assert live `~/.hivemind` daemon `GET /health` reports `api_version >= 2` and required `capabilities` (fail loudly with exit `1` if a stale pre-Rev-2 daemon is running instead of silently reporting pass!).
     - Add **`driveD.snapshot_ipc_channel_parity`**: inspect the promoted snapshot's `dist/gui-experimental.cjs` referenced by `--config` and verify it contains `"hivemind-substrate.daemon.v2"` and matches current `HEAD` freshness (`local-build.mjs check` `status: "clean"`).
  4. **Docs Sync:** Update `SKILL.md` and `references/feature-map.md` with every new `proves:` key, preconditions, and cleanup contract.
- **Nyquist Gate (`GAP-04`):**
  - **Command:** `bun run prepublishOnly && bun .agents/skills/verify-hivemind-substrate/scripts/verify-isolated-drive.ts --drive a-dist && bun .agents/skills/verify-hivemind-substrate/scripts/verify-isolated-drive.ts --drive b`
  - **Fails when:** `dist/gui-experimental.cjs` fails 3-arg `main(ctx)` Effect 4 `Schema` validation or stripped-`PATH` snapshot launch, Drive B Phase 0 fails cold-start `0`-project 75-noise auto-detection or stopped-daemon `runStageAInit`, any `/tmp/hm-verify-*` artifact leaks after teardown, or `prepublishOnly` fails.

---

## 4. Phase Closeout & Human Re-UAT Gate (Post-`GAP-04`)

Once `GAP-01..GAP-04` land and pass their individual 2-instance `/code-review` + Nyquist gates:
1. Run full release gate: `bun run prepublishOnly`.
2. Rebuild and verify clean immutable snapshot (`node scripts/local-build.mjs build` + `check`; update `~/.config/opencode/opencode.json` & recycle live `~/.hivemind` daemon per local dogfooding workflow if authorized by orchestrator).
3. Run `verify-hivemind-substrate` Drives A, B, C (opt-in read-only `ARCHIVE_REAL_DB=1`), and D (read-only live snapshot + `api_version >= 2` parity) and retain durable evidence.
4. Update `.planning/STATE.md` (`<= 60` lines) and `.planning/phases/session-trajectory-canvas-and-ecosystem-truth/UAT.md` (`ENGINEERING_VERIFIED` / `UAT_PENDING`, ready for owner re-test of Checks `0a`, `0b`, `1–8` in OpenCode Desktop `v2.4.5`).
5. **Only human owner acceptance marks `E4.6` `DONE`.**
