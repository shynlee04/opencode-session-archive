---
id: ADR-008
kind: adr
uri: hm://coding-projects/hivemind-substrate/architecture/ADR-008
title: "OpenCode Desktop Multi-Project Control Center, Steward Co-Surface MCP Seam & Deterministic Auto-Split Engine (D4, D5, D6)"
status: accepted
date: 2026-12-06
---

# ADR-008: OpenCode Desktop Multi-Project Control Center, Steward Co-Surface MCP Seam & Deterministic Auto-Split Engine (`D4`, `D5`, `D6`)

- **Status / Approver:** `accepted` — Owner ratified underlying decisions `D4`, `D5`, and `D6` and accepted `ADR-008` on `2026-12-06` following independent `spec-review` Pass #2 **`PASS`** ([`SPEC-REVIEW-E3.md`](../reviews/SPEC-REVIEW-E3.md)) of [`.planning/SPEC.md`](../SPEC.md) (`SPEC-E3-01`).
- **Date:** 2026-12-06
- **Spec Linkage:** [`.planning/SPEC.md`](../SPEC.md) (`SPEC-E3-01`: `REQ-E3-08`, `REQ-E3-09`, `REQ-E3-10`, `REQ-E3-11`, `REQ-E3-12`)
- **Supersedes:**
  - Human Coordination Cockpit / OpenTUI surface (`src/tui/*`, `tui.tsx`) portions of [`ADR-006`](./ADR-006-dual-persona-ux-and-progressive-l1-l3-budget.md)
  - Draft [`.planning/UI-SPEC.md`](../UI-SPEC.md)
- **Preserves:**
  - [`ADR-004`](./ADR-004-hybrid-daemon-and-steward-coplugin-boundary.md) `DEC-02` Option A (separate co-plugin custody with `hivemind-steward-oc-devin-dev`; Steward retains `Harness-as-Model` execution, `OAuth/authEpoch`, and zero Settings UI per `REQ-HM-10`/`REQ-HM-21`)
  - [`ADR-005`](./ADR-005-acp-registry-hybrid-and-tiered-harness-rollout.md) (Hybrid ACP Registry discovery, explicit `quarantine.json` overlay, and 3-state `ArtifactIntegrityVerdict` surfaced in `3:Setup & Harnesses`)
- **Evidence:** [`hivemind-substrate-first-principles-redesign.md`](./hivemind-substrate-first-principles-redesign.md), [`DECISION-PACKET-E3-REDESIGN.md`](../wayfinder/DECISION-PACKET-E3-REDESIGN.md), Spikes `S1`, `S2`, `S3`, and live inspection of `../hivemind-steward-oc-devin-dev/src/opencode/runtime/mcp-bridge-session.ts`.

## Context

Four verified constraints shape the E3 human surface, Steward co-surface integration, and session-splitting workflow:

1. **Fabricated Desktop GUI & Dual-UI Maintenance Tax:** Live screenshots (`21.07.57`, `22.47.35`, `22.48.04`, `22.48.27`) exposed a Desktop GUI that hardcoded `leadHarness: "OpenCode"` and `[Working]` while the composer ran idle `Antigravity (native)`, counted untracked `.claude/skills/...` noise as `Tracked: 113`, misread `mcp.servers` (`0 configured`), duplicated the prompt input bar with TUI vim hints, and trapped Draft screens behind `"Open a session first"` toasts. Maintaining both the `15`-file OpenTUI surface (`tui.tsx` + `14` `src/tui/*.tsx`, `4,815` LOC) and the Desktop GUI doubled UI bugs without serving the primary OpenCode Desktop workflow.
2. **OpenCode `v2.4.4` GUI SDK Realities (`S2`):** Typechecking all candidate GUI primitives against `@opencode/plugin@2.4.4/gui` (`tsc@5.9.3 --noEmit`, `0` errors, `0 any`, `0` casts) confirmed four hard SDK rules:
   - `Panel` supports only `region: "side"` (no `"dock"`), and `ctx.screen.current()`, `Panel`, and `ComposerPill` are `undefined` / unmounted on Home and Draft screens.
   - `ComposerModel.modelID` differs from `ModelRef.id`, and `session.prompt({ sessionID, text })` does not accept inline `model`/`agent` overrides (which must be configured on `session.create` or `switchModel`).
   - Plugin `setup(ctx)` must be **synchronous** (never `async`).
   - GUI sources require a dedicated `tsconfig.gui.json` (`jsxImportSource: "solid-js"`, DOM `lib`) and single-chunk CJS `./gui-experimental` bundling (verified working in `scripts/build.ts` against `node_modules/@opencode/plugin/dist/gui/modules.js` host allowlist, or `@opencode/plugin/gui/vite`).
3. **Steward ACP Loopback HTTP MCP Asymmetry (`S1` + Live Steward Code Validation):** Spike `S1` proved loopback HTTP MCP (`127.0.0.1`) works across all 5 Steward harnesses (`devin`, `cursor-agent`, `claude-agent-acp` advertise `mcpCapabilities.http: true`; `agy 1.5.24` accepts unadvertised HTTP MCP + `_meta: {"antigravity/alwaysLoad": true}`; `copilot` omits `stdio` and accepts HTTP). Direct inspection of `../hivemind-steward-oc-devin-dev/src/opencode/runtime/mcp-bridge-session.ts:40-75` confirmed `openRuntimeSessionMcpBridge` has **three** subagent-bridge early returns returning `{}` before building `mcpServers`: `port === undefined` (`:41`), `!isBridgeEnabled(runtime.options.bridge)` (`:42`), and `!hasSameProviderCustomAgents(...)` (`:58-61` under `bridge === "same-provider-auto"`). Therefore Substrate's loopback MCP passthrough must run independently of all three early returns whenever `sessionAcceptsHttpMcp` holds and `~/.hivemind/daemon.json` + bearer token pass a fast daemon liveness check (so a dead daemon never fails Steward session startup).
4. **Honest OpenCode Hook Boundary for Session Splitting (`D4`):** `@opencode/plugin@2.4.4/dist/promise/session.d.ts` does not allow `session.hook("prompt")` to silently teleport an already-submitted prompt into a different `sessionID`. Honest splitting must happen either **before submission** in interactive GUI (`ComposerPill` capturing `screen.composer.text()`) or **between autonomous turns/milestones** in opt-in AFK runs.

## Alternatives

### MVP Human Surface Scope (`D6`)
1. **Maintain Both OpenTUI (`src/tui/*`) and Desktop GUI (`./gui-experimental`) (Rejected):** Splits engineering focus across two completely different rendering stacks (`@opentui/solid` terminal vs Solid DOM Electron) and encourages TUI metaphors (vim key hints, cramped ASCII tabs) to leak into Desktop.
2. **Build a Standalone Electron IDE (Rejected):** Duplicates OpenCode Desktop and Steward's composer, model selector, and permission UX.
3. **OpenCode Desktop GUI (`./gui-experimental`) + `hivemind` CLI for MVP; Retire OpenTUI; Keep Daemon HTTP/SSE Clean for Post-MVP Web Hub (Chosen):** Focuses 100% of GUI quality on the primary operator surface while preserving CLI ergonomics and keeping the daemon loopback HTTP/SSE API clean so a post-MVP standalone browser Hub drops on top with zero daemon/schema rework.

### Cross-Plugin Steward MCP Delivery (`D5`)
1. **Merge Steward and Substrate Into One Plugin (Rejected):** Violates `ADR-004` `DEC-02` Option A custody isolation and Steward's de-bloat / zero-Settings-UI constraints.
2. **Standalone Harness MCP Configs Only (Rejected):** Leaves Steward-bridged ACP sessions inside OpenCode unable to call `hivemind_*` tools automatically.
3. **Native Harness MCP Configs in Wave 2 + ~15-LOC Zero-Dep `~/.hivemind/daemon.json` Passthrough in Steward Post-Plan 05 UAT (Chosen):** Delivers standalone harness reach immediately in Wave 2 and full Steward ACP parity right after Plan 05 UAT with zero npm dependency coupling between repos.

### Session Split UX (`D4`)
1. **Silent Automatic Fork on Every Interactive Prompt Crossing Threshold (Rejected):** Hijacks user agency mid-thought and is technically unsupported inside `session.hook("prompt")`.
2. **Manual Export & Re-Prompt Only (Rejected):** Leaves the `139,194`-line transcript export failure mode unsolved.
3. **Deterministic 4-Signal Scorer (`< 5 ms`, `0` LLM) with Interactive `suggest` Default + Opt-In AFK `auto-fork` (Chosen):** Quiet when clean; 1-click non-intrusive `ComposerPill` split in interactive Desktop; automated checkpoint-and-fork for autonomous AFK goals.

## Decision

1. **Ship the OpenCode Desktop Multi-Project Control Center (`./gui-experimental`) & Retire OpenTUI (`D6`, `S2`):**
   - **Global Surface (Mounts on Home, Draft, and Active Session Screens):**
     - `TitlebarItem` + collapsible `Slot["window.bottom"]` displaying live multi-project daemon pulse (`Hivemind · N repos · M running`) and opening the **Multi-Project Control Center Dialog (`ctx.dialogs.open`)** — eliminating `"Open a session first"` dead ends.
   - **Active Session Right Side Panel (`Panel(region: "side")`, `width = 480`, 3 Tabs):**
     - Sticky header: Project Switcher (defaulting to `props.session.directory`, switching across all registered `~/.hivemind/` repos), `branch@head_sha`, daemon health badge, manual refresh.
     - **`1:Hub` (Default):** Conditional Prerequisite Alert Strip -> Deduplicated Cross-Harness ExecutionRun Tree sorted by `last_active_at DESC` (unifying Steward `foreignSessionID == antigravity.conversation_id` via `ForeignRunLink`, `97.58%` join from `S3`) with `VALID` / `BEHIND_CLEAN` / `PARTIAL_DRIFT` / `SUPERSEDED` badges -> Typed `CommitBatch` & material `WorkingTreeDelta` widget (untracked noise collapsed separately) + truthful `VerificationReceipt` badge (`PASS @ <sha>` vs `STALE` vs `NO RECEIPT`) -> Quick shortcuts (`[+ Fresh Session]`, `[Attach Orient Chip]`, `[Run Impacted Tests]`, `[Stage Handoff Packet]`).
     - **`2:Graph & DB`:** Read-only live SQLite table & graph inspector over `~/.hivemind/control-plane.sqlite` (row counts, FTS5 search, node-edge traversal).
     - **`3:Setup & Harnesses`:** Live prerequisite checklist (Daemon status, Stage A init, MCP wiring per harness fixing `~/.config/opencode/opencode.json` parsing, Hybrid ACP Registry & Steward harness health from `ADR-005`). Clicking `[Run Deterministic Init]` runs Stage A via daemon RPC (`< 5 s`); clicking `[Run Agent Semantic Bootstrap]` launches a **live streaming OpenCode session** via `server.client.session.create({ location: { directory }, model?, agent? })` (or `server.data.session.create({ location: { directory }, model?, agent? })`) -> `ctx.tabs.open({ server: server.id, id }, { focus: true })` -> `server.client.session.prompt({ sessionID: id, text })` (with `model`/`agent` configured on `session.create` or `switchModel` per `S2`).
   - **Strict Truthfulness & Deletion of Competing Controls:** Delete the competing right-panel prompt box and TUI vim hints (`[0-4]`, `[j/k]`, `[a/A/d]`). Never fabricate `Lead · Working`, never hardcode `"OpenCode"`, never count untracked noise as tracked files, and never render banned mechanical telemetry (`PageRank`, `[GOD FILE]`, `AST estimate`, `FRESH`/`SLICE`/`STALE`).
   - **SDK, SSE & Build Discipline (`S2`):** Keep GUI plugin `setup(ctx)` strictly synchronous; maintain dedicated `tsconfig.gui.json` (`jsxImportSource: "solid-js"`, DOM `lib`); migrate `scripts/build.ts` to drop TUI/`src/control` copies, compile `src/surfaces/gui/index.tsx` -> `dist/gui-experimental.cjs` with Babel Solid-DOM filter `/[\\/]src[\\/]surfaces[\\/]gui[\\/].*\.tsx$/` against the `@opencode/plugin/dist/gui/modules.js` host allowlist, and bundle `src/surfaces/opencode/` -> `dist/session-archive.ts`. Stream daemon events via **`fetch`-based SSE** carrying `Authorization: Bearer <token>` (never browser `EventSource` with query-param tokens) against strict `127.0.0.1`/`localhost` `Host`-validated loopback endpoints with zero wildcard CORS. Update `test/boundaries.test.ts` so `src/surfaces/gui/**` never imports `bun:sqlite`, `@opentui/*`, or disallowed host modules.
   - **OpenTUI Retirement & Post-MVP Web Readiness:** Hard-delete all `15` OpenTUI files (`tui.tsx` + `14` files in `src/tui/*.tsx`, `4,815` LOC) and retire `"./tui"` / `"./rpc"` package exports in Wave 3 (`D2`/`D6`). Keep the daemon's authenticated loopback HTTP/SSE endpoints (`127.0.0.1:<port>`) transport-agnostic so a post-MVP standalone browser Hub mounts cleanly without schema or daemon changes.
2. **Wire Steward Co-Surface Read Awareness & Cross-Plugin Loopback MCP (`D5`, `S1`):**
   - `ComposerPill` reads live model/harness identity from `screen.composer.model()` (respecting `ComposerModel.modelID` vs `ModelRef.id`) combined with read-only Steward `kv` bindings, staying silent when clean and offering JSX menu actions (`[Continue Here + Attach Drift Summary]` via `screen.composer.attach(ComposerNote)`, `[Open Fresh Draft]` via `ctx.layout.draft`, `[Send in Fresh Linked Session]`, and `[Switch Harness / Model]` via `screen.composer.setModel`/`setVariant`) only on actionable states.
   - Wave 2 automates native MCP wiring for standalone harnesses (`opencode`, `antigravity` with `_meta: {"antigravity/alwaysLoad": true}`, `claude`, `cursor`, `codex`/`devin`).
   - Post-Plan 05 UAT adds a `~15`-LOC zero-dependency helper in `hivemind-steward-oc-devin-dev/src/opencode/runtime/mcp-bridge-session.ts` that runs **independently of all three subagent-bridge early returns** (`:41` `port === undefined`, `:42` `!isBridgeEnabled`, `:58-61` `!hasSameProviderCustomAgents`), verifies `~/.hivemind/daemon.json` + `~/.hivemind/token` AND **daemon liveness** (`process.kill(pid, 0)` + `< 100 ms` loopback `/health` probe), and appends Substrate's loopback HTTP `McpServerEntry` whenever `sessionAcceptsHttpMcp(session, runtime.options.profile.dialect.acceptsUnadvertisedHttpMcp)` is true — skipping silently if the daemon is offline/stale so a dead daemon never fails Steward session startup, while preserving `ADR-004` `DEC-02` Option A disjoint custody.
3. **Implement the Total Deterministic 4-Signal Auto-Split Decision Engine (`D4`):**
   - Pure, zero-I/O evaluator (`src/core/staleness.ts`, `< 5 ms`, `0` LLM) scoring 4 signals into a total verdict (`stay | suggest_split | strong_split`):
     1. `STALE_RESUMPTION`: `>= 5` newer commits on repo/branch OR `>= 30%` session-touched files modified externally (hard trigger when external overlap `>= 50%`).
     2. `WINDOW_FATIGUE`: `>= 2` `CompactionEpoch`s OR (`activeModelContextLimit > 0` and live token fill `>= 75%` of the **active model's actual** context limit — if `activeModelContextLimit` is unknown/unavailable/non-positive, skip the token-ratio sub-signal cleanly without dividing by zero or falling back to hardcoded `200,000`) OR `>= 4` consecutive failing tool loops.
     3. `TOPIC_SWITCH`: Draft prompt (`screen.composer.text()`) explicitly names paths/modules with `< 15%` overlap with active session + co-change neighborhood.
     4. `MULTI_SLICE_SPLIT`: Draft prompt spans `>= 3` disjoint services/modules.
   - **Total Verdict Rule:** `0` active signals -> `stay`; `>= 2` concurrent active signals (any combination) OR `WINDOW_FATIGUE` OR (`STALE_RESUMPTION` with `>= 50%` external overlap) -> `strong_split`; exactly `1` moderate active signal (`STALE_RESUMPTION < 50%`, `TOPIC_SWITCH`, or `MULTI_SLICE_SPLIT`) -> `suggest_split`.
   - **Interactive Mode (`suggest`, default — Three Separated SDK-Valid Actions):**
     1. **`[Send in Fresh Linked Session]` (direct submit):** captures `screen.composer.text()`, creates the linked session (`server.client.session.create({ location: { directory }, model?, agent?, metadata })` or `server.data.session.create(...)`), focuses its tab (`ctx.tabs.open({ server: server.id, id }, { focus: true })`), delivers the `< 600`-tok Git Continuity Packet + captured draft text via `session.prompt({ sessionID: id, text })` (optionally pairing server-side `instructions.entry.put`), and clears the source composer (`screen.composer.setText("")`) only after `session.prompt` succeeds (leaving the source draft untouched on cancel/error; never calling `screen.composer.attach` on the old routed `screen`).
     2. **`[Open Fresh Draft]` (review/cancel before send):** opens a reviewable draft tab via `ctx.layout.draft({ server: server.id, directory, prompt })` seeded with the `< 600`-tok Git Continuity Packet + captured draft text.
     3. **`[Continue Here + Attach Drift Summary]` (stay in current session):** calls `screen.composer.attach(ComposerNote)` on the currently routed `screen`.
   - **Autonomous AFK Mode (`auto-fork`, opt-in):** On `WINDOW_FATIGUE` or milestone closeout, the orchestrator calls `hivemind_record(checkpoint)`, seals the `CompactionEpoch`, and spawns a fresh successor linked via nullable `execution_run.supersedes_run_id` (mirrored in `graph_edge(edge_kind = 'supersedes')`) seeded strictly with a `< 1,200`-tok Git Continuity Packet (zero foreign session ID transplanting).

## Consequences & Verification Evidence

- **SDK Compilation Proof (`S2`):** `tsc@5.9.3 --noEmit` exit `0` with `0 any` and `0` casts across `TitlebarItem`, `Slot["window.bottom" | "session.header" | "session.location.menu" | "session.panel.end"]`, `ctx.dialogs.open`, `Panel(region: "side")`, `ComposerPill`, `ComposerNote`, `screen.composer.*`, `ctx.layout.draft`, `ctx.tabs.open`, and streaming session spawn.
- **Cross-Harness Transport & Join Proof (`S1`, `S3`):** Loopback HTTP MCP works across all 5 Steward harnesses (`0.269 / 0.480 ms` seq p50/p95, `7.237 / 7.317 ms` 50x concurrent p50/p95, `0` errors), and `ForeignRunLink` deduplicates `403/413` (`97.58%`) of live Steward Antigravity runs.
- **Risks & Mitigations:**
  - *Experimental GUI API evolution:* OpenCode `./gui-experimental` is explicitly marked experimental in `v2.4.4`; confining all `@opencode/plugin/gui` calls behind `src/surfaces/gui/` keeps core, store, daemon, and CLI completely insulated from upstream GUI API churn.
  - *Steward sequencing (`D5`):* No edits occur in `../hivemind-steward-oc-devin-dev` until Steward Plan 05 UAT closes; standalone harnesses work immediately in Wave 2 via native MCP config wiring.
  - *Live Electron Desktop Verification:* Automated `tsc` + DOM unit tests validate types and pure state transitions, while real visual/interactive behavior in OpenCode Desktop requires a Wave 3 live GUI UAT pass before marking `DONE`.
