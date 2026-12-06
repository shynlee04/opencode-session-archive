---
id: PLAN-E33-STAB-01
kind: plan
phase: desktop-control-center-autosplit-and-cutover
spec: .planning/SPEC.md
ui_spec: .planning/UI-SPEC.md
status: authorized
created: 2026-12-06
base_commit: bdcb51cbea6c905835d862c9bef715b5a560b11d
---

# Pre-UAT Stabilization Plan (`PLAN-E33-STAB-01`)

Restores production runtime safety, bounded daemon resource usage, Git-anchored truth, Desktop GUI wire parity, launchd-safe global harness wiring, and release hygiene required by approved `SPEC-E3-01`, `UI-SPEC-E3-01`, `ADR-007`, and `ADR-008`.

## Wave 1 — Foundations, Data Integrity & Non-Blocking Observers

### Unit 1A (`src/core/**`, `src/store/**`, `src/git-intel/**`)
- **Scrubber fail-closed parity (`src/core/lib/scrubber.ts`):** Fix Base64 `/` bypass in `isLikelyPathToken`, fix `\b` padding strip on `HIGH_ENTROPY_TOKEN_RE`, redact JSON-quoted secrets & camelCase keys (`apiKey`/`privateKey`) in `ENV_PAIR_RE`/`AUTH_HEADER_*`/`scrubValue`, and apply alphabet-aware hex entropy threshold (`>= 3.0` for 32+ pure hex while preserving 40-hex Git SHA & checksum exemptions).
- **Core cleanup & shared tool schemas (`src/core/lib/sanitize.ts`, `src/core/lib/mcp-schemas.ts`, `src/core/index.ts`):** Delete dead `fitLine`/`padRight` TUI leftovers; export pure browser-safe `MCP_TOOL_DEFINITIONS` schemas (including `kind: "work_unit"` on `hivemind_record`) for both `daemon/mcp-server.ts` and `surfaces/opencode.ts`.
- **Store integrity & atomic rebuild (`src/store/lib/rebuild.ts`, `src/store/lib/views.ts`, `src/store/lib/queries.ts`, `src/store/readonly.ts`):**
  - Preserve `project.init_stage = 'B_enriched'` and `module_node.source = 'agent_enriched'` during Stage A upserts.
  - Latch `execution_run.start_head_sha` via `COALESCE` and advance `last_head_sha` only when `excluded.last_active_at > execution_run.last_active_at`.
  - Remap/null foreign `project_id`, `module_id`, `failing_receipt_id`, `passing_receipt_id`, and dangling optional FKs during `rebuildControlPlane`; break cyclic run FKs safely.
  - Replace destructive `rmSync(dbPath)`-before-`renameSync` with `PRAGMA wal_checkpoint(TRUNCATE)` + `PRAGMA journal_mode = DELETE` + atomic `renameSync(tmpDbPath, dbPath)` + post-swap `-wal`/`-shm` cleanup and error cleanup of `tmpDbPath`.
  - Strict `resolveProject` (never fall back to unrelated project when explicit `projectId`/`canonicalRoot` is missing); project-scoped `queryGraphInspectFromDb` with fallback default seeds when `work_unit` is empty; shared `evaluateProjectRunsStaleness` computing real `newerCommits`, committed `git_file_event` paths, material deltas, and `supersedes_run_id`/unreachable commits.
  - Sanitize `ep.epoch_id` filename + `path.resolve` containment guard + Steward `foreign_run_link` deduplication in `views.ts`.
- **Git-intel truth (`src/git-intel/lib/{commit-batch,receipt-digest,git-watch,project-scan}.ts`):**
  - Parse `Work-Unit:` only from trailing Git trailer paragraph and validate against live `work_unit` rows (nulling absent IDs instead of crashing with `SQLITE_CONSTRAINT_FOREIGNKEY`).
  - Route `computeBatchPatchIdsAsync` writes through optional `scheduleAsyncWrite` + expose `pendingPatchIdPromise` so daemon serial writes and shutdown drain safely enable the 450-commit async backfill.
  - Reuse `delta-attr.ts` noise filtering in `receipt-digest.ts` so `.DS_Store`, `session-*.md`, `.local-builds/` do not invalidate valid receipts.
  - Watch `.git/` directories (`gitCommonDir`/`gitDir`, recursive on macOS/Win, dynamic child attach on Linux) instead of direct `.git/HEAD`/`index` files; ignore `*.lock` & `objects/**`.
- **Nyquist Gate 1A:** `bun test test/core.test.ts test/store.test.ts test/git-intel.test.ts` (fails if any Base64/JSON/64-hex secret leaks, `Work-Unit:` crashes cold init, portable rebuild crashes on foreign FKs or deletes DB before rename, Stage A wipes `B_enriched`, or `.git/HEAD` rename breaks watcher).

### Unit 1B (`src/observers/**`, `src/daemon/lib/{lock,sse}.ts`, `src/daemon/client.ts`)
- **Host read-only safety (`src/observers/lib/readonly-sqlite.ts`):** Classify `SQLITE_ERROR`/schema errors as permanent; allow `openDirectReadOnly` retry ONLY when `opened.mode === "immutable-ro"` AND `existsSync("${resolvedPath}-shm")` is `true` AND error is a WAL-race corruption or uncheckpointed `no such table`; eliminate double-close; apply `PRAGMA cache_size = -2000`.
- **Incremental, symlink-safe, Git-anchored observers (`src/observers/lib/{adapter-shared,opencode-db,antigravity-db,t3code-db,tier2-hooks}.ts`):**
  - Add cached `safeRealpath` across all 4 observers and `normalizeObserverPath`.
  - Pass `headShaByProjectId` / `headSha` to populate real `start_head_sha` and `last_head_sha` across all 4 observers.
  - `opencode-db.ts`: fix `github-copilot-acp` vs `github-copilot` and historical Steward aliases; add `sinceMs` + stat-gating + `WHERE key LIKE 'plugin:%'` with SQLite `json_extract` excluding `sentText` (eliminates ~927 MB transient RSS spike); scope `session_message` `COUNT(*)` and `type = 'compaction'` to `WHERE session_id IN (...)`.
  - `antigravity-db.ts`: sort `.db`/`.meta` newest `mtimeMs` first before applying `limit`; add per-file `{ mtimeMs, size }` cache; fall back timestamps to `stat.birthtimeMs`/`mtimeMs` (never `Date.now()`); observe allowlisted `transcript.jsonl` & `scratch/teamwork/` (`mode: "teamwork"`).
  - `t3code-db.ts`: stat-gate, fix empty `threadIdSet` guard, add `includeBatch?: boolean`, precompute `turnCountByThread`.
- **Daemon lock, SSE backpressure & hardened client (`src/daemon/lib/{lock,sse}.ts`, `src/daemon/client.ts`):**
  - `lock.ts`: structured `${pid} ${ts} ${nonce}`, startup grace, `ps` PID identity verify, `1_000 ms` health probe timeout, never unlink a live daemon lock.
  - `sse.ts`: `CountQueuingStrategy`, `pull()`, `(desiredSize ?? 0) > 0` gating, reachable `event: resync` on overflow, `.unref()` heartbeat.
  - `client.ts`: remove sibling `index.ts` hijack (strict repo-root guard), launchd-safe `HIVEMIND_BIN` + trusted bin search + augmented `PATH`, `child.on("error"|"exit")` fast-fail, and enforce `AbortSignal.timeout` + `AbortSignal.any` in `postMcpRpc` & `fetchDaemonApi`.
- **Nyquist Gate 1B:** `bun test test/observers.test.ts test/tier2-adapters.test.ts` (fails if `-shm` is created on cleanly-closed DB error, `github-copilot` is misclassified, Antigravity stamps `Date.now()` or drops newest DBs, or SSE overflow never emits `event: resync`).

## Wave 2 — Daemon Stability, CLI Parity, R5 Launchd Hooks & Desktop Surfaces

### Unit 2A (`src/daemon/lib/**`, `src/cli/**`, `bin/install.mjs`, `scripts/local-build.mjs`)
- **Non-blocking incremental poller & lifecycle (`src/daemon/lib/{poller,lifecycle,http-router,auth,hook-routes}.ts`):**
  - File-stat change gating + `sinceMs` watermarks + cooperative yielding (`await Bun.sleep(0)`) between observers and chunked Antigravity batches + diff-gated run persistence to keep live RSS `< 150 MB`, idle CPU `< 2%`, and `/health` `< 20 ms`.
  - Pass `headShaByProjectId` to observers; enable `computeAsyncPatchIds: true` via `runSerialWrite` + drain on `stop()`; fix cyclic FK (`knownRunIds.has(id)` only) and filter `graph_edge` to registered runs; safe `parseRequestUrl` / `decodePathSegment` returning HTTP 400 on `URIError`/`TypeError`; add `POST /api/projects/:id/ingest-map`; single-pass `hook-routes.ts` passing `identity.headSha`.
- **Routes, MCP & Record parity (`src/daemon/lib/{project-routes,record-ops,mcp-server}.ts`):**
  - Use shared `evaluateProjectRunsStaleness` everywhere; reconcile `receipt_badge` against live `closeoutGate` / `computeDirtyTreeDigest`; deduplicate `foreign_run_link.foreign_run_id` in `/api/projects` & `hivemind_orient`; filter `sibling_overlap_alert` to active runs; include per-project `worst_staleness_verdict` in `/api/projects`.
  - Structural JSON/JSONC/TOML `inspectSetupReadiness` checking `~/.claude.json` and exact `hivemind-substrate` plugin.
  - Harden `handlePostRun` (cap `timeout_ms`, process-group `SIGKILL` escalation, 256 KiB output cap, scrubbed excerpt, project-scoped FKs, module-matched test commands, symlink-contained `covered_paths`, command policy).
  - Project-scoped FK checks across all `record-ops.ts` kinds, preserve `payload.run_id` on receipts, and add `kind: "work_unit"` writer.
- **CLI & R5 launchd wiring (`src/cli/lib/{commands-daemon,commands-init,commands-query,commands-record,setup,mcp-stdio,parse}.ts`, `bin/install.mjs`, `scripts/local-build.mjs`):**
  - Fix foreground SIGTERM/SIGINT shutdown race (`installSignalHandlers: false` + `await handle.stop()`), PID-verified `quiesceLiveDaemon` with 1000 ms probe, `ingest-map` via daemon `POST /api/projects/by-path/ingest-map`, `rebuild` invoking `src/observers/` and preserving multi-project entries, offline `commands-record.ts` using `computeDirtyTreeDigest` + invalidation + pattern synthesis + `work_unit`, remove `[STALE]` telemetry from `commands-query.ts`.
  - Add `hivemind hook antigravity` (reads stdin `{ workspacePaths }`, outputs `{ injectSteps: [{ systemMessage: { systemMessage } }] }` or `{}` exit 0); emit `{}` JSON by default for Claude/Cursor hooks; emit launchd-safe absolute `bun` + `cli` entrypoint + `PATH` across Gemini, Claude, Cursor (including `~/.cursor/hooks.json` & `.cursor/rules/hivemind.mdc`), Codex, and Devin (`~/.config/devin/mcp_config.json`); fix `--include-opencode`; update `parse.ts` E3 help & subcommand `--help`.
  - Harden `bin/install.mjs` (`--project=<dir>`, `opencode.jsonc`, atomic `.bak`) and `scripts/local-build.mjs` (`~` expansion).
- **Nyquist Gate 2A:** `bun test test/daemon-e3.test.ts test/cli-wave1.test.ts` (fails if `ingest-map` kills daemon, SSE resync fails, malformed URL returns 500, offline receipt digest drifts, or Antigravity/Claude/Cursor hooks emit invalid JSON).

### Unit 2B (`src/surfaces/**`, `tsconfig.gui.json`, `package.json`, `prototype/**`)
- **OpenCode server plugin (`src/surfaces/opencode.ts`, `src/surfaces/lib/opencode/{hooks,orientation}.ts`):**
  - Fix `ctx.session.get({ sessionID })`; set exact 10-provider `STEWARD_OWNED_PROVIDERS` (`"github-copilot-acp"` in, `"github-copilot"` out); delete banned regex ticket extraction in `orientation.ts`; register all 4 `hivemind_*` tools via `ctx.tool.transform` with plain JSON schemas (zero non-builtin runtime imports).
- **Desktop GUI wire parity & isolation (`src/surfaces/gui.tsx`, `src/surfaces/gui-bridge.ts`, `src/surfaces/lib/gui/*.{ts,tsx}`, `tsconfig.gui.json`):**
  - Remove CWD hijack in `main-bridge.ts`; use launchd-safe `bun` + `hivemind` + augmented `PATH` + `child.on("exit")` fast-fail; read `score ?? rank` for FTS hits; stop flagging optional Stage B as permanent `attentionCount`.
  - Fix `setup-tab.tsx` camelCase ACP fields (`integrityVerdict`, `isQuarantined`, `quarantine.reason`); fix `composer-pill.tsx` (`JSON.parse` `paths_json`, `consecutiveFailingToolLoops`, exclude failed compactions, Steward binding fallback via `hub.runs`/`foreign_run_links`, exact `sessionId` suffix match); fix `hub-tab.tsx` live `closeout_gate` badge & human details; fix `dialog.tsx` per-project freshness & GLOSSARY terms; fix `gui.tsx` bottom-strip `Start Daemon` refresh.
  - Remove `bun-types` from browser `tsconfig.gui.json`; export `DaemonIpc` + `createDaemonMainBridge` from depth-2 `src/surfaces/gui-bridge.ts` and eliminate `pathToFileURL` bypass in `test/gui-ipc.test.ts`.
- **Prototypes & real E2E tests (`prototype/**`, `test/e2e-control-plane.test.ts`, `test/boundaries.test.ts`):**
  - Fix `prototype/agent-intel-daemon/` shebang & synthetic fixture + `prototype/human-cockpit/cockpit.test.ts` semver assertion so `bun run test:all` passes 100%.
  - Add real `startControlPlaneDaemon -> main-bridge -> gui.tsx` integration test, real `@opencode/protocol@2.4.4` `EndpointSessionGet` test, launchd minimal-PATH probe test, and `bin/install.mjs` behavioral test.
  - Ban non-literal `import(...)` in `test/` inside `test/boundaries.test.ts`.
- **Nyquist Gate 2B:** `bun run typecheck && bun run lint:boundaries && bun run build && bun run test:all`.

## Wave 3 — Docs, Independent Review, Live Soak, Snapshot & Host Re-Wiring
- Rewrite `README.md`, `package.json` metadata (remove unused `@opencode/theme`), `docs/agents/{artifacts,domain,harness-and-agents}.md`, `STRUCTURE.md`, `.agents/deep-init.json`.
- Independent 2-axis `reviewer` (Spec + Standards) -> 1 consolidated remediation.
- Full verification (`bun run prepublishOnly`, `bun run test:all`, `ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts`, live daemon soak `< 150 MB` RSS & `< 20 ms` `/health`, Antigravity `SessionStart` & launchd PATH probes).
- Atomic commits -> clean snapshot via `node scripts/local-build.mjs build` -> global re-wiring (`hivemind setup --global`, `setup-skills --global`, `~/.config/opencode/opencode.json` E2->E3 snapshot upgrade, live daemon restart) -> stale worktree cleanup -> final `STATE.md` / `UAT.md` commit.
