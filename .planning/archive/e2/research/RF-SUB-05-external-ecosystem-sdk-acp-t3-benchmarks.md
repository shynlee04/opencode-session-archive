---
id: RF-SUB-05
kind: research
uri: hm://coding-projects/hivemind-substrate/research/RF-SUB-05
title: "External Primary Sources, Ecosystem SDKs, ACP, T3 Code, Benchmarks & Code-Intel/Retrieval Landscape"
status: complete
date: 2026-12-04
---

# RF-SUB-05 — External Primary Sources, Ecosystem SDKs, ACP, T3 Code, Benchmarks & Code-Intel/Retrieval Landscape

**Campaign:** `hivemind-substrate` Redirection Research & Wayfinder Campaign (`W1-B`)
**Date:** `2026-12-04`
**Scope:** Live primary-source documentation fetches (cross-checked against local reference checkouts and installed `node_modules`), non-OpenCode/non-ACP-native peer harness interfaces, coding-agent benchmark evidence, and comparative technical stack analysis for Layer 1 (Code & Test Intelligence) and Layer 4 (Local Hybrid Retrieval).

---

## Executive Summary

1. **OpenCode V2 moved rapidly beyond our pinned local checkout (`2.0.32` / `opencode@v2@4617210822`)**: Live documentation (`2026-12-04`) and the sibling repo's `@opencode/plugin@2.4.2` reveal first-class GUI plugins (`@opencode/plugin/gui` with Electron `main` + Solid window `setup`, `Panel`, `Slot`, `SettingsPage`, `Server`, `Contract`/`Ipc`/`Registry`, and `WebContentsView` embeds), TUI `session.panel` slots (`@opencode/plugin/tui`), `ctx.session.hook("context" | "compaction" | ...)` hooks, `codemode: true` tool options, `ctx.session.instructions.entry`, and `@opencode/sdk` (`OpenCode.create()` embedded host). However, **OpenCode GUI plugins only extend OpenCode Desktop (Electron) and OpenCode Web** — they do not run inside or project non-OpenCode harnesses unless bridged via RPC or a contributed `Server` source.
2. **ACP is splitting cleanly between v1 (production) and v2 Preview**: `agentclientprotocol.com` v2 Preview overhauls the turn lifecycle (`session/prompt` acknowledges user-message insertion with `messageId`, while completion moves to `state_update`), removes Client `fs/*` and `terminal/*` in favor of Client-supplied MCP servers (`mcpServers`) plus Agent-owned display terminals (`terminal_update`), promotes `subagent_update` to baseline, and replaces `modes` with `configOptions`. Meanwhile, **most shipping agents (`opencode acp` in `v2@4617210822`, `cursor-agent acp`, `devin acp`, `agy_acp_server.par`) still speak v1 or opt-in preview**, making dual-stack v1+v2 adapters (as in T3 Code's `packages/provider-acp` and `@agentclientprotocol/sdk` `protocol-router.ts`) mandatory.
3. **Peer harnesses expose heterogeneous telemetry surfaces**:
   - **Claude Code** provides 20+ rich lifecycle hooks (`PreToolUse`, `PostToolUse`, `PostToolBatch`, `SubagentStart`/`SubagentStop`, `PreCompact`/`PostCompact`, `FileChanged`, `WorktreeCreate`, `SessionStart`/`SessionEnd`), TypeScript/Python Agent SDKs, `-p --output-format stream-json`, and `@agentclientprotocol/claude-agent-acp` (`0.114.0`). Its local `~/.claude/projects/<project>/<session-id>.jsonl` format is explicitly documented as unstable/internal.
   - **Cursor** exposes native `agent acp` (`v2026.12.02`) with `cursor/*` extensions (`cursor/ask_question`, `cursor/create_plan`, `cursor/task`, `cursor/update_todos`) and subagent child sessions, plus `.cursor/hooks.json` (including `preToolUse`, `postToolUse`, `subagentStart`/`subagentStop`, `afterFileEdit`, `preCompact`, `workspaceOpen`, and Tab hooks) passing `transcript_path` / `CURSOR_TRANSCRIPT_PATH`.
   - **Codex** exposes an open-source JSON-RPC 2.0 `codex app-server` (`stdio`, experimental `ws://`, `unix://`) with explicit `thread/*`, `turn/*`, `item/*`, `externalAgentConfig/*`, and `thread/inject_items` primitives, `@openai/codex-sdk`, `hooks.json`/`config.toml` lifecycle hooks (`PreModelRequest`, `PostModelRequest`, `PreToolUse`, `PostToolUse`, `SubagentStart`/`SubagentStop`, `PreCompact`/`PostCompact`, `Interrupt`), and `@agentclientprotocol/codex-acp` (`2.13.0`), while `codex mcp-server` was removed on `2026-09-05`.
4. **Benchmarks prove the harness/context layer moves pass rates and dominates rollback cost**: On Artificial Analysis Coding Agent Index snapshots mirrored by BenchLM (`2026-11-27` and `2026-07-14`), holding the host model constant (`Opus 4.7`) shifted index scores by **8 points across harnesses** (`OpenCode 65`, `Cursor CLI 60`, `Claude Code 57`). BenchLM's methodology highlights **rollback burden after failure**, **interventions per run**, **diff size vs reference fix**, and **token cache vs uncached mix** as decisive operational metrics — directly validating `hivemind-substrate`'s attribution/provenance/verification thesis over naive chat search.
5. **Single-file bundle vs. Daemon technical boundary (empirically verified on macOS)**:
   - `hivemind-substrate`'s current `scripts/build.ts` bundles into a single `.ts` file rejecting any non-`bun:`/non-`node:` import, and uses `Bun.Transpiler.scan()` + lexical regex scanning (`src/honeycomb/ast-skeleton.ts`) plus built-in SQLite FTS5 (`ENABLE_FTS5` on SQLite `3.54.0`).
   - Empirically verified on this machine (`Bun 1.4.5`, macOS arm64): `bun:sqlite` `db.loadExtension()` **fails** with `"This build of sqlite3 does not support dynamic extension loading"` unless `Database.setCustomSQLite("/opt/homebrew/opt/sqlite/lib/libsqlite3.dylib")` is called **before any `Database` opens in the process** — which is unsafe/blocked inside an in-process OpenCode plugin where OpenCode already opened `opencode.db`. Thus native addons (`sqlite-vec`, `@ast-grep/napi`, `onnxruntime`/`fastembed`) and multi-language WASM/LSP/SCIP indexers belong in a **standalone local daemon / sidecar**, while a thin in-process plugin stays pure Bun + FTS5 + `Bun.Transpiler` + pure-TS cosine (or calls the daemon over HTTP/Unix socket/RPC).

---

## 1. Live Primary-Source Documentation & Local Checkout Cross-Check

### 1.1 OpenCode GUI, TUI, and Server Plugin APIs

**Live primary sources fetched (`2026-12-04`):**
- [GUI | OpenCode](https://opencode.ai/docs/build/plugins/gui/) (fetched `2026-12-04`, sections "GUI", "One file, two processes", "Build with Vite", "Shared modules", "Define the GUI plugin", "Window context", "Registries", "Main context", "Define and provide an Ipc", "Embedded web views", "Lifetimes and cleanup")
- [Building TUI plugins | OpenCode](https://opencode.ai/docs/build/plugins/cli/) (fetched `2026-12-04`, sections "Building TUI plugins", "Context", "Events", "Sessions", "Commands and keymaps", "Slots", "Session panels", "Publish and load")
- [Server | OpenCode](https://opencode.ai/docs/build/plugins/server/) (fetched `2026-12-04`, sections "Server", "Transforms", "Tool", "VCS", "Worktrees", "Events", "Hooks", "Permission hooks", "Push", "Shell", "Dual V1 and V2 support")

**Local checkout cross-check:**
- `opencode-plugins-docs@4617210822:services/www/src/docs/content/build/plugins/` contains `index.mdx`, `cli.mdx`, `rpc.mdx`, `effect.mdx`, `migrate-v1.mdx` — **it does NOT contain `gui.mdx` or `server.mdx`**, confirming the local `@v2` cache (`4617210822`) lags behind `v2.4.2+` and live `opencode.ai/docs`.
- Installed `node_modules/@opencode/plugin@2.0.32/package.json:12-37` (in `hivemind-substrate`) exports only `.`, `./effect`, `./host`, `./runtime`, `./tui`, `./*`. By contrast, `../hivemind-steward-oc-devin-dev/node_modules/@opencode/plugin@2.4.2/package.json:12-55` exports `./gui`, `./gui/main`, `./gui/file`, `./gui/review`, `./gui/browser` (confirming the GUI SDK exists in v2.4.2+).

#### Verified GUI Plugin Architecture (`@opencode/plugin/gui`)
- **Package entrypoint:** `./gui-experimental` in `package.json` `exports`, prebuilt as a **single CommonJS bundle** (`dist/gui-experimental.cjs`) using Vite preset `gui()` from `@opencode/plugin/gui/vite` + `vite-plugin-solid` (cannot emit dynamic chunks; must keep shared modules external).
- **Dual-process single-file evaluation:** Desktop evaluates the same `./gui-experimental` bundle in both:
  1. **Window (`setup(ctx)`):** Runs in every OpenCode Desktop window (and Web tab, where `ctx.app.platform === "web"` and `ctx.desktop === undefined`). Must be **synchronous** (Solid owner); `electron` and `node:*` built-ins are replaced with inert placeholders.
  2. **Electron Main (`main(ctx)`):** Runs once as a desktop singleton with full `electron` and `node:*` access, `MainStorage` (synchronous SQLite-backed store), `ctx.windows`, `ctx.embeds` (`WebContentsView` embedding via `<ctx.embeds.View>`), `MenubarItem`, and `ctx.serverEndpoints`. On Web, `main` never runs and `ctx.main(ipc)` calls reject.
- **Shared Modules constraint:** Only `effect`, `@opencode/plugin/gui*`, `@opencode/plugin/rpc`, `@opencode/schema/rpc`, `@opencode/client*`, `solid-js*`, and (in `main`) `electron` + `node:*` are provided by the host. Importing subpaths like `effect/Schema` fails the Vite build.
- **UI & Extension Primitives:**
  - `Panel` (`region: "side"` tabs, draggable to bottom pane, `width: number | "narrow"`, `closed`/`restore` for `Cmd+Shift+T`, `mobile` narrow view).
  - `Slot` (`"window.bottom"`, `"session.header"`, `"session.location.menu"`, `"session.panel.end"`).
  - `SettingsPage` (custom tab or rows injected into `"general"` / `"servers"` with searchable `SettingEntry[]`).
  - `Command` (palette + keybinds + `/` slash menu), `MenuItem` (`"session.panel"`, `"server.add"`, `"server.row"`), `TitlebarItem`, `ComposerPill`, `CodeBlock` / `CodeBlockAction`, `LinkHandler`, `Style`, `Theme`.
  - **`Server` registry:** Allows a plugin to contribute external server endpoints (`http: { url, password }`, `state`, `reconnect`, `connect`, `remove`, custom `row`/`cover` JSX).
  - **Cross-plugin/cross-process contracts:** `Contract.define` (window-to-window components/APIs with `bindPlugin`), `Ipc.define` (Effect `Schema`-validated state/methods/events between `main` and windows), and `Registry.define` (extensible lists).
  - **Built-in host contracts:** `@opencode/plugin/gui/file` (`FileTree`, `OpenInApp`, `FileViewer`), `@opencode/plugin/gui/review` (`Changes` diffs/kinds/focus), `@opencode/plugin/gui/browser` (`Browser` desktop-only pane).
- **Host coupling limitation:** Desktop loads `./gui-experimental` **only from its own background server (`"sidecar"`)** (`"A plugin whose server part fails to load has no GUI"`). Thus a GUI plugin cannot exist independently of an OpenCode server plugin configuration.

#### Verified TUI Plugin (`@opencode/plugin/tui`) & Server Plugin (`@opencode/plugin`) Capabilities (v2.4.x)
- **TUI Slots & Panels (`cli/`):** Slots at `app`, `home.footer`, `home.footer.status`, `prompt.footer`, `prompt.footer.status`, `prompt.footer.file`, `session.composer.top`, `sidebar.content`, `sidebar.footer`, and **`session.panel`** (side/fullscreen panel owned by host layout, invoked via `context.ui.panel.open("acme.review")`). Note: live `cli/` and `opencode-plugins-docs@4617210822:services/www/src/docs/content/build/plugins/cli.mdx:509-586` both document `session.panel`, whereas `hivemind-substrate` currently pins `@opencode/plugin@2.0.32` / `@opentui/solid@0.5.17` (`package.json:66-69`).
- **TUI-to-Server RPC (`rpc.mdx`):** `Rpc.define` (`@opencode/plugin/rpc`) using JSON Schema or Standard Schema (Zod/Valibot/ArkType) exposes typed HTTP routes (`POST /api/rpc/{rpcID}/{method}`) and live-only event streams (`events.subscribe` / `events.on`) callable from TUI, GUI, or external `@opencode/client` consumers.
- **Server Hooks & Primitives (`server/`):**
  - `ctx.session.hook(...)`: `prompt`, `context`, `compaction` (supports `event.result = { summary }` override to skip model call), `generate`, `title`, `experimental.model.resolve`, `model.request`, `http.request`/`http.response`, `experimental.ws.*`, `retry`. Multiple plugins chain in registration order.
  - `ctx.session.instructions.entry.{put,list,remove}`: Keyed `<context key="...">` blocks in session instructions updated at step boundaries without queuing a turn.
  - `ctx.tool.transform`: Supports `editor.namespace(...)`, `options: { namespace, codemode: true }`, and `freeform` inputs (`text`, `regex`, `lark`).
  - `ctx.tool.hook("execute.before" | "execute.after")`, `ctx.shell.hook("create.before")`, `ctx.permission.hook("evaluate")`, `ctx.reference.transform`, `ctx.skill.transform`, `ctx.mcp.transform`, `ctx.worktree.transform`.

---

### 1.2 OpenCode Embedded SDK & Network Client (`@opencode/sdk`, `@opencode/client`)

**Live primary sources fetched (`2026-12-04`):**
- [SDK overview | OpenCode](https://opencode.ai/docs/build/sdk/) (fetched `2026-12-04`, sections "SDK overview")
- [JavaScript | OpenCode](https://opencode.ai/docs/build/client/) (fetched `2026-12-04`, sections "JavaScript", "Plugin RPC", "Local background service")

**Local checkout cross-check:**
- `opencode-v2-docs@4617210822:services/www/src/docs/content/build/sdk/index.mdx:1-99` matches the live `opencode.ai/docs/build/sdk/` text verbatim (including `OpenCode.create()`, `await using`, `worktree.create/refresh/remove`, `events.subscribe()`, and `plugins: [plugin]` customization).
- `opencode-v2-docs@4617210822:services/www/src/docs/content/build/client/index.mdx:1-178` matches `opencode.ai/docs/build/client/` verbatim (including `OpenCode.make({ baseUrl, headers })`, `client.rpc(...)`, and `@opencode/client/service` `Service.ensure()`).
- `sdk-types@4617210822:packages/sdk/src/` exposes `opencode.ts`, `promise.ts`, `effect/`, `contracts.ts`, `workerd.ts`.

#### Key Architectural Facts for Form-Factor & Control-Plane Design
1. **In-Memory Embedded Host (`@opencode/sdk`):** `OpenCode.create({ plugins })` assembles the OpenCode server inside the caller's Bun/Node/Cloudflare Durable Object process and routes calls through its HTTP router **in memory** with zero TCP port and zero network hop.
2. **Network Client & Service Discovery (`@opencode/client` + `@opencode/client/service`):** Browser-safe `OpenCode.make({ baseUrl, headers })` connects over HTTP; in Node/Bun desktop apps, `Service.discover()` / `Service.ensure()` manages a shared local background `opencode serve --service` instance.
3. **Live-Only Event Streams (Critical Limitation):** Both `client.event.subscribe()` and `acme.events.subscribe()` are **live-only with no replay or automatic reconnection** (`build/client/index.mdx:74-76,128-130`). A late subscriber receives only `server.connected`, and any disconnect/backpressure failure drops the stream. Therefore, a Trajectory Control Plane **cannot rely solely on live SSE/event streams** for durable session archival — it must reconcile against persisted SQLite/transcripts or a daemon-owned replay log.
4. **Worktree Semantics:** `worktree.create` and `worktree.refresh` load configuration and plugins from the project's saved **canonical checkout**, while `remove` requires the original recorded strategy.

---

### 1.3 T3 Code Architecture & ACP Provider Model

**Live primary source fetched (`2026-12-04`):**
- [ACP providers | T3 Code](https://t3.codes/docs/providers-acp) (fetched `2026-12-04`, sections "ACP providers", "Add an agent", "Installation and updates", "Sign in", "Models, commands, and native sessions", "Permissions and terminals", "Checkpoints")

**Local checkout cross-check:**
- `t3code-docs@7b7ca65f9a:docs/user/providers-acp.md:1-45` matches `https://t3.codes/docs/providers-acp` verbatim.
- `t3code-docs@7b7ca65f9a:docs/internals/01_architecture.md:1-74` and `t3code-docs@7b7ca65f9a:docs/internals/03_providers.md:1-111` plus `t3code@7b7ca65f9a:packages/effect-acp/src/` and `packages/provider-acp/src/` document the exact internal mechanics.

#### Verified T3 Code Architecture Patterns
- **Strict Server Ownership (`01_architecture.md:3-15`):** `apps/server` owns provider processes, terminals, Git, checkpoints, durable state (`statev2.sqlite`), and project files. Web, Electron desktop, and mobile clients communicate over authenticated RPC (`packages/contracts` + `packages/client-runtime`). Native helpers never load on the Electron main startup path (`01_architecture.md:67-72`).
- **Event-Sourced Outbox + Bounded Replay (`01_architecture.md:30-47`):** `Orchestrator` serializes commands and decides events without I/O; `EventSink` atomically commits events, persisted projections, command receipts, and outbox effects in one SQLite transaction; `EffectWorker` runs external I/O (provider calls, Git checkpoints) asynchronously after commit and feeds results back as commands.
- **ACP Negotiation & Registry (`providers-acp.md:1-31`, `03_providers.md:14-25`):**
  - T3 Code negotiates **ACP v2 preview** when supported and falls back to **ACP v1** automatically (`CLAUDE_AGENT_ACP_EXPERIMENTAL_V2=0` forces v1 for `claude-agent-acp`).
  - Installs official ACP Registry agents under `<t3-home>/tools/<agent-id>/<version>/` with SHA-256 verification, or spawns arbitrary local ACP commands (`dsh --profile acp`).
  - **Strict ACP compliance rule (`03_providers.md:14-21`):** Generic ACP integration forbids agent-ID checks, vendor extensions, or reading vendor CLI credentials/history; capability gaps degrade via declared adapter capabilities rather than per-agent hacks.
  - **Honest Permissions & Terminals (`providers-acp.md:33-42`):** Maps thread modes (`Supervised`, `Auto-accept edits`, `Auto`, `Full access`) to `session/request_permission` responses; file reads/searches never block; Devin runs commands in T3 Code terminals while other agents manage their own terminals.
  - **Checkpoints (`providers-acp.md:43-45`, `01_architecture.md:49-63`):** Uses hidden Git refs for turn-end snapshots without polluting user branches. Because ACP agents cannot rewind conversation state natively, T3 Code either rejects rollback before touching files (`03_providers.md:62-63`) or starts a fresh ACP session seeded with kept conversation history (`providers-acp.md:45`).

---

### 1.4 Official ACP v1 & v2 Preview Protocol

**Live primary sources fetched (`2026-12-04`):**
- [Introduction - Agent Client Protocol](https://agentclientprotocol.com/) (fetched `2026-12-04`, sections "Why ACP?", "Overview")
- [Migrating from v1 - Agent Client Protocol](https://agentclientprotocol.com/protocol/v2/migration) (fetched `2026-12-04`, sections "Scope: stable v2 and draft features", "Version negotiation", "Initialization", "Authentication", "The new prompt lifecycle", "Messages and message IDs", "Tool calls", "Diff content", "Permission requests", "Elicitation", "Plans", "Session setup and lifecycle", "Subagents", "Session modes become config options", "Client file system and terminal execution removed", "MCP server configuration", "Slash commands", "Extensibility and forward compatibility", "Transports", "Errors", "Supporting v1 and v2 side by side")

**Local checkout cross-check:**
- `acp-protocol@2c5a7601e8:schema/v1/` and `schema/v2/` confirm the dual schema layout; `acp-ts-sdk@89a878b231:src/` contains `v1/`, `v2/`, `protocol-router.ts`, and `mcp/`.
- `opencode-v2-docs@4617210822:services/www/src/docs/content/cli/acp.mdx:80-377` documents OpenCode's current ACP implementation (`opencode acp`).

#### Critical ACP v1 vs. v2 Preview Wire Deltas (and OpenCode Parity)

| Dimension | ACP v1 (Current Production Default) | ACP v2 Preview (`protocolVersion: 2`) | OpenCode `opencode acp` (`v2@4617210822`) |
|---|---|---|---|
| **Turn Completion** | `session/prompt` stays pending for the whole turn and returns `{ stopReason }`. | `session/prompt` responds immediately upon message insertion with `{ messageId }` (+ `idempotencyKey`); foreground progress/completion move to `session/update` `state_update` (`running`, `idle`, `requires_action`, `unknown` + `stopReason` / `error`). | **ACP v1 only** (`protocolVersion: 1`; one active prompt at a time; returns `stopReason` + draft `usage`). |
| **Client FS & Terminal** | Client can expose `fs/read_text_file`, `fs/write_text_file`, `terminal/create|output|release|wait_for_exit|kill`. | **Removed.** Client-side tools must be passed as **MCP servers** (`mcpServers` with `type: "stdio" \| "http"`, SSE removed). Terminals are Agent-owned display streams (`terminal_update` + `terminal_output_chunk` + opt-in `terminal/cancel`). | No MCP-over-ACP; accepts stdio/HTTP `mcpServers` on `session/new` (`cli/acp.mdx:219-225`). |
| **Session Resume & Replay** | `session/load` (replays full history) vs `session/resume` (reattaches without replay). | `session/load` **removed**. Single `session/resume` with optional `replayFrom: { type: "start" }` + `replay_complete` end marker. | Supports `session/load` (replay), `session/resume`, `session/fork`, `session/list`, `session/close`, `session/delete` (`cli/acp.mdx:95-106`). |
| **Subagents** | Opt-in via `subagents` client capability or custom `_meta` / vendor extensions. | **Baseline** (no capability required): parent emits `subagent_update`, child sends `session/update` on its own `sessionId`, inter-session msgs use `session_message`. | Uses v1 `_meta["opencode/child-session"]` on parent `session/update` + prefixed `<childSessionId>:<toolCallId>` (`cli/acp.mdx:306-331`). |
| **Tool Calls & Diffs** | `tool_call` + `tool_call_update`; diff is `{ path, oldText, newText }`. | Single `tool_call_update` upsert (omit/`null`/value patch semantics) + `tool_call_content_chunk`; diff is structured `changes[]` (`add`/`delete`/`modify`/`move`/`copy`) + absolute-path `git_patch`. | Uses v1 `tool_call` + `diff` preview on permission requests. |
| **Modes & Config** | Dedicated `modes`, `session/set_mode`, `current_mode_update`. | **Removed.** Unified into `configOptions` (`category: "mode" \| "model" \| "model_config" \| "thought_level"`, `configId`) + `session/set_config_option` (`type: "id" \| "boolean"`). | Exposes both `configOptions` (`model`, `effort`, `mode`) and legacy `session/set_mode` (`cli/acp.mdx:160-176`). |
| **Compaction & Background** | Ad-hoc / RFD drafts. | `compaction_update` / `compaction_summary_chunk` + `state_update.background[]` + per-item `capabilities.cancel`. | Supports draft `session.compaction` (`compaction_update`) or `_meta["opencode/compaction"]` (`cli/acp.mdx:271-288,357-377`). |
| **Version Negotiation** | `clientCapabilities`/`clientInfo` vs `agentCapabilities`/`agentInfo`. | Role-agnostic `capabilities` (object `{}` markers instead of booleans) + required `info`. Dual-stack agents negotiate highest version `<=` requested or return `-32022`. | Speaks v1; dual-stack recommended by ACP v2 migration guide. |

---

### 1.5 Non-OpenCode / Non-ACP-Native Peer Harnesses (R3.4 Coverage)

`ORIGINAL_REQUEST.md` R3.4 requires a standardized trajectory schema across **OpenCode, Antigravity, Claude Code, Cursor, Devin, T3-Code, Codex, and ACP agents**. Below are the verified primary-source interfaces for **Claude Code**, **Cursor**, and **Codex** (with OpenCode, Antigravity, Devin, T3-Code, and ACP covered in `RF-SUB-04` and §§1.1–1.4 above).

#### A. Claude Code (Anthropic)

**Live primary sources fetched (`2026-12-04`):**
- [Hooks reference - Claude Code Docs](https://code.claude.com/docs/en/hooks) (fetched `2026-12-04`, sections "Hook lifecycle", "Configuration", "Hook input and output", "Hook events")
- [Manage sessions - Claude Code Docs](https://code.claude.com/docs/en/sessions) (fetched `2026-12-04`, sections "Resume a session", "Export and locate session data", "Where transcripts are stored")
- [Agent SDK overview - Claude Code Docs](https://code.claude.com/docs/en/agent-sdk/overview) & [Intercept and control agent behavior with hooks](https://code.claude.com/docs/en/agent-sdk/hooks) (fetched `2026-12-04`)

**Local ACP Registry cross-check:**
- `acp-registry@127ea139e7:claude-acp/agent.json:1-59` lists `claude-acp` (`@agentclientprotocol/claude-agent-acp@0.114.0`, preview `0.114.1-preview.3`, MIT/proprietary wrapper by Anthropic, Zed Industries, and JetBrains).

**Verified Interfaces & Trajectory Extraction Constraints:**
1. **Transcript storage (`sessions`):** Stored locally as JSONL at `~/.claude/projects/<project>/<session-id>.jsonl` (where `<project>` replaces non-alphanumeric chars with `-`, truncated at 200 chars + hash; subagent transcripts nest in a `subagents/` folder per `hooks` doc). **Critical caveat:** Official docs explicitly warn *"The entry format is internal to Claude Code and changes between versions, so scripts that parse these files directly can break on any release."* Specific internal JSONL record keys/schemas beyond what hooks expose are **`UNKNOWN / UNVERIFIED`**.
2. **Official programmatic & hook surfaces:**
   - **Hooks (`.claude/settings.json`, plugin `hooks`, skill/agent frontmatter):** 20+ lifecycle events (`SessionStart`, `Setup`, `InstructionsLoaded`, `UserPromptSubmit`, `UserPromptExpansion`, `MessageDisplay`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PostToolUseFailure`, `PostToolBatch`, `PermissionDenied`, `Notification`, `SubagentStart`, `SubagentStop`, `TaskCreated`, `TaskCompleted`, `TeammateIdle`, `ConfigChange`, `CwdChanged`, `DirectoryAdded`, `FileChanged`, `WorktreeCreate`, `WorktreeRemove`, `PreCompact`, `PostCompact`, `PreModelSwitch`, `PostModelSwitch`, `SessionEnd`, `Stop`, `StopFailure`, `Elicitation`, `ElicitationResult`).
   - **Hook transports:** `command` (stdin/stdout JSON, `async: true` / `asyncRewake`), `http` (POST JSON), `mcp_tool` (calls configured MCP server tool), `prompt` (LLM eval), `agent` (subagent verifier). Common input includes `session_id`, `transcript_path`, `cwd`, `agent_id`, `agent_type`. `PostToolBatch` receives the full resolved tool batch once per model step; `PostToolUse` on `Bash` (v2.1.269+) can emit `tool_response.bashEditDiff`; `additionalContext` is capped at 10,000 chars (spills to session dir above cap).
   - **Headless CLI & Agent SDK:** `claude -p --output-format json|stream-json` (supports `--resume`, `--fork-session`, `--no-session-persistence`) and TypeScript/Python Agent SDK (in-process `options.hooks` callbacks + `AbortSignal`, `canUseTool`, `PostToolUse.classifierContext`, session storage adapters).
   - **ACP adapter:** `@agentclientprotocol/claude-agent-acp` (v0.114.0; `t3.codes/docs/providers-acp` notes `CLAUDE_AGENT_ACP_EXPERIMENTAL_V2=0` if v1 is needed).

#### B. Cursor (CLI & IDE)

**Live primary sources fetched (`2026-12-04`):**
- [ACP | Cursor Docs](https://cursor.com/docs/cli/acp) (fetched `2026-12-04`, sections "Overview", "Start ACP server", "Transport and message format", "Sessions, modes, and permissions", "MCP servers", "Cursor extension methods")
- [Hooks | Cursor Docs](https://cursor.com/docs/hooks) (fetched `2026-12-04`, sections "Hook categories", "Cloud agent support", "Hook Types", "Configuration", "Reference", "Hook events")
- Search snippet from [Cursor CLI changelog | Cursor Docs](https://cursor.com/docs/cli/changelog) (fetched `2026-12-04`, sections "Hooks and subagents", "ACP")

**Local ACP Registry cross-check:**
- `acp-registry@127ea139e7:cursor/agent.json:1-44` lists `cursor` (`2026.12.02`, executing `./dist-package/cursor-agent acp`).

**Verified Interfaces & Trajectory Extraction Constraints:**
1. **Native ACP (`agent acp`):** Runs JSON-RPC 2.0 over `stdio` (NDJSON), supports `session/new`, `session/load`, `modes` (`agent`, `plan`, `ask`), `session/request_permission` (`allow-once`, `allow-always`, `reject-once`), project/user `.cursor/mcp.json`, plus ACP `subagents` child sessions (and legacy `cursor/task` notifications). Defines custom blocking/notification methods: `cursor/ask_question`, `cursor/create_plan`, `cursor/update_todos`, `cursor/task`, `cursor/generate_image`.
2. **Hooks (`.cursor/hooks.json`, `~/.cursor/hooks.json`, Enterprise/Team):** Spawns `command` or `prompt` hooks over stdio JSON; explicitly compatible with Claude Code hook formats.
   - **Agent hooks:** `sessionStart`, `sessionEnd`, `preToolUse`, `postToolUse`, `postToolUseFailure`, `subagentStart`, `subagentStop`, `beforeShellExecution`, `afterShellExecution`, `beforeMCPExecution`, `afterMCPExecution`, `beforeReadFile`, `afterFileEdit`, `beforeSubmitPrompt`, `preCompact`, `stop`, `afterAgentResponse`, `afterAgentThought`.
   - **Tab & App hooks:** `beforeTabFileRead`, `afterTabFileEdit`, `workspaceOpen` (can return `pluginPaths[]`).
   - **Common hook input:** `conversation_id`, `generation_id`, `model`, `model_id`, `model_params`, `hook_event_name`, `cursor_version`, `workspace_roots`, `user_email`, `transcript_path` (plus `CURSOR_TRANSCRIPT_PATH` / `CURSOR_PROJECT_DIR`, and `agent_transcript_path` inside `subagents/` per CLI changelog).
3. **Uninspected internal stores (`UNKNOWN / UNVERIFIED`):** Cursor Desktop's internal workspace SQLite/State DB (`state.vscdb` / `~/.cursor/projects/` / `acp-sessions/`) and exact on-disk transcript JSONL/text schema were not queried or documented in public API specs and are therefore **`UNKNOWN / UNVERIFIED`** — integration should treat **ACP (`agent acp`) and `.cursor/hooks.json` payloads** as the stable ingestion seams rather than coupling to private IDE storage.

#### C. OpenAI Codex (CLI, App Server & SDK)

**Live primary sources fetched (`2026-12-04`):**
- [Codex App Server | OpenAI Developers](https://developers.openai.com/codex/app-server) (fetched `2026-12-04`, sections "Protocol", "Getting started", "Core primitives", "Lifecycle overview", "API overview", "Threads", "Turns", "Events", "Items", "Approvals", "Skills", "Apps", "Detect and import external agent config")
- [Codex SDK | OpenAI Developers](https://developers.openai.com/codex/codex-sdk) (fetched `2026-12-04`, sections "TypeScript library", "Python library")
- [Hooks | OpenAI Developers](https://developers.openai.com/codex/hooks) (fetched `2026-12-04`, sections "Where Codex looks for hooks", "Config shape", "MCP tool hooks", "Tool coverage", "Common input fields", "Large hook output", "Hooks")
- [Model Context Protocol | OpenAI Developers](https://developers.openai.com/codex/mcp) (fetched `2026-12-04`)

**Local ACP Registry cross-check:**
- `acp-registry@127ea139e7:codex-acp/agent.json:1-27` lists `codex-acp` (`@agentclientprotocol/codex-acp@2.13.0`, preview `2.13.1-preview.1`, Apache-2.0 wrapper by OpenAI, JetBrains, and Zed Industries).

**Verified Interfaces & Trajectory Extraction Constraints:**
1. **Codex App Server (`codex app-server`, open source at `openai/codex/codex-rs/app-server`):** Rich bidirectional JSON-RPC 2.0 protocol (`stdio` default, experimental `ws://` with capability/signed-bearer auth, `unix://` socket; omits `"jsonrpc":"2.0"` header on wire; can generate exact TS/JSON schemas via `codex app-server generate-ts`).
   - **Thread/Turn/Item primitives:** `thread/start|resume|fork|read|list|turns/list|items/list|loaded/list|archive|unarchive|delete|unsubscribe|compact/start|revert|name/set|goal/set|metadata/update|inject_items`, `turn/start|steer|interrupt`, `review/start`, `command/exec`, `fs/watch|readFile|...`.
   - **`thread/inject_items`** appends prebuilt Responses API items into loaded thread history without starting a user turn — a first-class seam for substrate context injection.
   - **Cross-agent import API:** `externalAgentConfig/detect` and `externalAgentConfig/import` explicitly detect/migrate `AGENTS_MD`, `CONFIG`, `SKILLS`, `PLUGINS`, `MCP_SERVER_CONFIG`, `SUBAGENTS`, `HOOKS`, `COMMANDS`, `SESSIONS` (e.g., from `claude-code`).
   - **Note on MCP removal:** `codex mcp-server` and the standalone binary were deprecated `2026-08-24` and removed `2026-09-05` (`codex-sdk` doc); integrations must use `codex app-server`, `@openai/codex-sdk`, or `@agentclientprotocol/codex-acp`.
2. **Codex SDK (`@openai/codex-sdk`, `openai-codex` Python):** Wraps `codex app-server` for CI/programmatic threads (`startThread`, `resumeThread`, `ExternalMessage`, `Sandbox` presets).
3. **Hooks (`~/.codex/hooks.json`, `<repo>/.codex/hooks.json`, `config.toml` `[hooks]`):** Supports `command` (incl. `async: true`) and `mcp_tool` handlers (`prompt`/`agent` parsed but skipped; non-managed hooks require hash-based trust approval via `/hooks` or `--dangerously-bypass-hook-trust`).
   - **Events:** `SessionStart` (`startup|resume|clear|compact|fork`), `SessionEnd`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PreModelRequest` / `PostModelRequest` (includes `token_usage`, `status`), `PreCompact`, `PostCompact`, `UserPromptSubmit`, `SubagentStart`, `SubagentStop`, `Stop`, `Interrupt`.
   - **Large-output spilling:** `additionalContext` defaults to ~2,500 tokens (`additionalContextLimit`), spilling overflow to `/hook_outputs/<id>.txt` with a head/tail preview.
4. **Uninspected internal stores (`UNKNOWN / UNVERIFIED`):** Although `SessionEnd` doc examples show `transcript_path` pointing to a rollout `.jsonl` (and a third-party developer gist notes `~/.codex/sessions/.../rollout-*.jsonl` and `session_index.jsonl`), and `~/.codex/` on disk contains local SQLite files (`state_5.sqlite`, `logs_2.sqlite`, `thread_history_1.sqlite`), the Codex `hooks` doc explicitly warns *"the transcript format isn't a stable interface for hooks and may change over time"*, and internal SQLite table schemas were not queried or officially documented — internal disk formats are **`UNKNOWN / UNVERIFIED`**. Stable ingestion should use **`codex app-server` (`thread/list`, `thread/turns/list`, `thread/items/list`, `item/*` notifications), hooks, or `codex-acp`**.

---

### 1.6 Coding-Agent Benchmarks & Failure Signals (`benchlm.ai`, `artificialanalysis.ai`)

**Live primary sources fetched (`2026-12-04`):**
- [LLM Leaderboard & AI Model Benchmarks — Nov 2026 | BenchLM](https://benchlm.ai/) (fetched `2026-12-04`, sections "Reading the table", "BenchAlign v6.0")
- [AA Coding Agents Leaderboard & Scores — November 2026 | BenchLM](https://benchlm.ai/benchmarks/aacodingagents) (fetched `2026-12-04`, sections "Index score on AA Coding Agents", "Index score table (66 models)", "How AA Coding Agents is shown here")
- [AI Coding Agents Need Receipts | BenchLM.ai](https://benchlm.ai/blog/posts/ai-coding-agents) (fetched `2026-12-04`, sections "What the one real cross-agent table shows", "Six numbers that would actually decide it", "The fixture we are running")
- [Best LLM for Coding (November 2026) | BenchLM](https://benchlm.ai/coding) & [Best LLMs for Agentic | BenchLM](https://benchlm.ai/agentic) (fetched `2026-12-04`)
- [AI Coding Agent Benchmarks & Leaderboard | Artificial Analysis](https://artificialanalysis.ai/agents/coding-agents) (fetched `2026-12-04`, sections "Artificial Analysis Coding Agent Index", "Token Usage", "Cost", "Execution Time", "Safety Refusals", "Reward Hacking", "Harness Comparison")
- [Coding Agent Index v1.5 Methodology | Artificial Analysis](https://artificialanalysis.ai/methodology/coding-agents-benchmarking) (fetched `2026-12-04`, sections "Index Components", "Safety Refusals", "Reward Hacking", "Efficiency Metrics", "Version History")

**Extraction Limitations (`UNKNOWN / UNVERIFIED`):**
- On `https://artificialanalysis.ai/agents/coding-agents`, the live interactive chart series and per-row token/cost/wall-time numbers are client-side JS-rendered and expose `"No publicly available API"`, while the `"Harness Comparison"` section explicitly reads `"Coming soon"`. Per-row live chart metrics directly on `artificialanalysis.ai` are therefore **`UNKNOWN / UNVERIFIED`**.
- However, `https://benchlm.ai/benchmarks/aacodingagents` mirrors Artificial Analysis's `2026-11-27` Coding Agent Index snapshot (66 harness+model configurations), and `https://benchlm.ai/blog/posts/ai-coding-agents` reports AA's June/July 2026 snapshot rows (`34 rows`) with cost/time comparisons.

#### Key Verified Findings & Substrate Design Implications

1. **Benchmark Axes (`artificialanalysis.ai/methodology/coding-agents-benchmarking` & `benchlm.ai/coding`):**
   - **Artificial Analysis Coding Agent Index** combines three distinct capabilities (mean pass@1 over 3 attempts):
     1. *Long-horizon repo implementation/patching*: **DeepSWE v1.1** (113 tasks; v2.1 page updates to **FrontierCode-AA 2.0**, 132 tasks, graded against blocking and non-blocking checks with internet blocked).
     2. *Agentic terminal workflows*: **Terminal-Bench 4.0 / 4.1** (66 tasks spanning SWE, ML, security, sysadmin).
     3. *Repository comprehension without editing*: **SWE-Atlas-QnA-AA** (124 tasks; tasks that mutate tracked files fail automatically).
   - **BenchLM Coding & Agentic Benchmarks** add high-signal task shapes directly relevant to `hivemind-substrate`:
     - **NL2Repo** (4% coding weight): maps natural-language requests onto the exact code locations and system changes (Layer 1/2 alignment).
     - **Bug Hunt Bench** (5% coding weight): 105 planted bugs across two production TypeScript repos.
     - **SWE-sweep** (display-only agentic): finding and fixing multiple bugs without issue descriptions while preserving existing behavior (cross-file overview & regression prevention).
     - **Next.js Evals** (scored): explicitly measures execution time and pass@4 **with bundled documentation through `AGENTS.md`** (validating Layer 2/3 context injection).
     - **ProgramBench** (`benchlm.ai/blog/posts/programbench-cleanroom-coding-benchmark`): cleanroom program reconstruction with source/scaffolding hidden scored **0% fully resolved** across frontier models (`3.0%` almost-resolved), underscoring how critically agents depend on structured investigation & codebase scaffolding.

2. **Empirical Proof That Harness Engineering Moves Benchmark Scores:**
   - In the AA Coding Agent Index `2026-11-27` snapshot mirrored on `benchlm.ai/benchmarks/aacodingagents`, the top 10 span multiple harnesses (`Antigravity CLI - Gemini 4 Neon (Xhigh)` **58.6%**, `Claude Code - Claude Fable 5.2 (Xhigh)` **58.5%**, `Devin Fusion CLI` **58.4%**, `Muse Code` **54.5%**, `Codex - GPT-6.2 Astra (Max)` **53.5%**), with `OpenCode - GLM-5.3 (Max)` at **40.1%** (`38.5%` on Flash) and `Devin CLI - GPT-6 Luna` at **18.0%**.
   - Crucially, `benchlm.ai/blog/posts/ai-coding-agents` documents an apples-to-apples AA comparison holding the **same host model (`Opus 4.7`) constant**: **OpenCode 65, Cursor CLI 60, Claude Code 57** — an **8-point swing purely from the harness**, and notes that *"the harness that wins with one model is not the harness winning the headline table with another."*

3. **Failure & Cost Signals That Should Drive Substrate Design (`benchlm.ai/blog/posts/ai-coding-agents` Table 2 & `artificialanalysis.ai`):**
   - **Rollback burden after failure:** BenchLM highlights that failed runs dominate real engineering cost when an agent edits unrelated files/CI configs or leaves services running. This directly reinforces `hivemind-substrate`'s `src/changes/` attribution (`pre-existing` vs `session` dirty isolation) and checkpoint/revert discipline.
   - **Interventions per run:** Distinguishing permission approvals vs clarifying questions vs human rescue after a wrong turn (`grabbing the wheel`).
   - **Diff size vs. reference fix:** Measuring whether an agent made a surgical fix or remodeled unrelated modules (architectural drift).
   - **Token mix & prompt-cache hygiene:** Artificial Analysis explicitly separates uncached input, cached input, cache-write, reasoning, and output tokens because cache-hit rates dominate effective cost. **Direct implication for Layer 1–4 hooks:** Mutating early system prompt blocks mid-session busts prompt caches; dynamic substrate context should either inject via append-only user/tool context or keyed `instructions.entry` blocks cleanly separated from stable prefix instructions.
   - **Safety refusals & reward hacking:** AA uses Harbor's `harbor analyze` trajectory judge to zero out attempts that tamper with tests/verifiers or pull solutions externally — reinforcing tamper-evident verification receipts (`verification_receipt`) and trajectory provenance.

---

## 2. Comparative Technical Landscape: Code & Test Intelligence (Layer 1)

### 2.1 Verified Current Baseline in `hivemind-substrate`

Inspected files confirm the current runtime constraints and implementation:
- `package.json:55-57`: Only runtime dependency is `jsonc-parser` (`^3.3.1`); zero native AST, tree-sitter, or vector packages are installed. `devDependencies` include `@opencode/plugin@2.0.32`, `@opentui/core@0.5.17`, `@opentui/solid@0.5.17`, `typescript@7.0.2` (resolved from `"latest"` in `node_modules/typescript/package.json:3`), and `@types/bun`.
- `scripts/build.ts:7-39`: Builds `src/plugin.ts` via `Bun.build({ target: "bun", format: "esm", external: ["bun:*", "node:*"] })` and **aborts the build if any non-builtin import survives** (`forbidden.length > 0`). By contrast, `scripts/local-build.mjs:117-192,490-496` creates content-addressed multi-file snapshots under `.local-builds/<sha>/` with a symlinked `node_modules`.
- `src/honeycomb/ast-skeleton.ts:239-240,1054-1200`: Currently uses `new Bun.Transpiler({ loader: "ts" | "tsx" }).scan(sourceText)` for static import/export discovery paired with a hand-written TypeScript/TSX lexical brace/paren scanner (`scanLexicalLines` + regexes) for depth-1/depth-2 symbol skeletons, stored in SQLite tables `code_file`, `code_symbol`, `code_import_edge`, and `git_cochange` (`src/archive/index-db.ts:522-570`).
- **Baseline limitations:** TS/TSX-only (`Bun.Transpiler` cannot parse Python, Rust, Go, Java, Swift, SQL, or shell); no call-graph or cross-file type/reference edges (imports only); no test-to-source impact edge table; no structural duplicate/drift detector.

### 2.2 AST / Symbol / Call-Graph / Test-Impact Stack Comparison

| Option | Runtime / Packaging Fit | Language Coverage | Call-Graph & Type Accuracy | Incremental Speed | Single-File Bundle (`scripts/build.ts`) vs. Daemon |
|---|---|---|---|---|---|
| **`Bun.Transpiler` + Lexical Scan** *(current baseline)* | Built into Bun (`bun:*` zero deps) | TS / TSX / JS / JSX only | Imports/exports + line-span skeletons; **no** type resolution or call edges | Sub-ms per file | **Works in single-file bundle** (`0` external deps) |
| **`web-tree-sitter` + WASM grammars** | Pure JS + `.wasm` assets (`web-tree-sitter@0.26/0.27`) | 40+ languages (TS, Python, Go, Rust, C/C++, etc.) | Full syntax CST, queries (`(call_expression)`), structural hashes; **no** cross-file type resolution | Fast (~1–5ms/file); incremental edit trees | **Fails single-file `.ts`** unless `.wasm` files are sidecar/base64-embedded; **clean in `.local-build` / daemon** |
| **`@ast-grep/napi`** *(Rust tree-sitter N-API)* | Native `.node` addon (`@ast-grep/napi@0.51.x`) | Multi-language + built-in YAML/JS structural pattern matching & rewrite rules | Syntax + structural pattern/rule matching (ideal for drift/anti-pattern lints); **no** type checker | Very fast (Rust core + parallel file walk) | **Incompatible with single-file bundle**; requires platform prebuilds in `node_modules` -> **Daemon / sidecar only** |
| **TypeScript Compiler API (`typescript`) / `tsgo` (`typescript@7` / `@typescript/native-preview`)** | JS (`tsc` API) or Go binary (`tsgo` / LSP) | TS / JS / TSX / JSX | **Full semantic resolution:** definitions, implementations, call hierarchy, diagnostics, unused exports | Classic `ts.createProgram` heavy in-process; `tsgo` Go engine dramatically faster (note `typescript@7` changes programmatic API per `typescript-native-bridge` docs) | `typescript` is huge for single-file; **`tsgo` / LSP child process fits Daemon / CLI** |
| **LSP (`typescript-language-server`, `pyright`, `rust-analyzer`, `tsgo --lsp`)** | External daemon/stdio child processes | Any language with an LSP server | Compiler-accurate `textDocument/definition`, `references`, `callHierarchy`, `documentSymbol` | High warm-cache speed; slow cold start per repo | **Daemon-only** (long-lived process pool; violates `<2ms` plugin hook budget if cold-started in-turn) |
| **SCIP (`@sourcegraph/scip-typescript`, `scip-python`, `rust-analyzer scip`)** | Offline/hook CLI indexer -> Protobuf index | Multi-language (TS/JS/Svelte, Python, Rust, Go, Java) | **Exact compiler-accurate** definitions, references, and implementations across files/packages | Batch/repo-level (seconds); heavier for single-keystroke incremental updates | **Daemon / Git-hook / CI batch indexer** (not single-file plugin) |

### 2.3 Structural, Architectural Drift, Duplicate-Overlap, and Test-Impact Signals

Research (`RF-SUB-01..03` and `benchlm.ai`) shows agents already excel at literal text search with `rg`, `glob`, and `read`. An intelligence layer **loses** if it tries to replace `rg` or dump full ASTs/files into context. It **wins** when it computes **relational & structural facts that `rg` cannot answer in one hop**:

1. **Test-Impact Mapping (`changed file/symbol -> minimal test set`):**
   - Static reverse-import BFS (`code_import_edge` already exists!) combined with test-runner file discovery (`*.test.ts`, `test_*.py`, `*_test.go`) and **observed test-to-source coverage/import closure** + `git_cochange` edges.
   - Output to agent: *exact 2–5 test files/commands to run first* instead of blind full-suite runs or skipping tests.
2. **Architectural Drift & Boundary Enforcement:**
   - Encode module ownership and forbidden dependency edges (e.g., `src/tui/*` must not import `bun:sqlite`, or `packages/provider-acp` must not import `apps/server`, cf. `t3code` `03_providers.md:22-26`).
   - Run structural queries (`ast-grep` rules or import-graph diff on `git diff` / `PostToolUse`) to flag **layer violations, new circular dependencies, and un-indexed/orphan files > LOC threshold** (e.g., `>700` / `>1000` LOC warning per repo standards).
3. **Overlapping / Redundant / Stale Code Detection:**
   - **Normalized AST / token-shingle fingerprinting (Winnowing / MinHash or tree-sitter normalized subtree hashes)** per exported/depth-1 function + **symbol signature + docstring FTS5/embedding similarity** across files.
   - Before an agent writes a new helper (e.g., `estimateTokens`, `sha256Hex`, `normalizePath`), a lightweight pre-edit/search signal surfaces: *"Existing helper `estimateTokens` at `src/archive/primitives.ts:XX` (92% structural/signature match)"* — directly preventing duplicate multi-slice utilities.
   - **Stale / dead export detection:** Symbols with `exported = 1` and `in_degree = 0` across `code_import_edge` + `rg`/reference check (excluding package `exports` entrypoints).
4. **Cross-File Overview Restoration (Augmenting `rg`/`glob`/`code-mode`):**
   - Return **bounded structural cards** (`<= 400–800` tokens): top PageRank hubs, reverse-import blast radius (`who breaks if I change X`), co-change partners without static imports (`git_cochange` where `has_static_edge = 0`), and line-anchored symbol ranges (`[L120-L185]`) so the agent immediately uses `read` with exact `offset`/`limit` or `rg` with exact scope.

---

## 3. Comparative Technical Landscape: Local-First Vector & Hybrid Retrieval (Layer 1 & Layer 4)

### 3.1 Empirical `bun:sqlite` Constraints on macOS (Verified `2026-12-04`)

Running `bun` (`v1.4.5`, darwin-arm64) directly against `:memory:` established:
- `sqlite_version`: **`3.54.0`**
- `PRAGMA compile_options`: **`ENABLE_FTS5` is compiled in and active out of the box** (supporting BM25 ranking with `porter unicode61`, already used by `substrate_fts` in `src/archive/index-db.ts:515-521`).
- `db.loadExtension("/nonexistent.dylib")` throws **`"This build of sqlite3 does not support dynamic extension loading"`**.
- Per Bun/SQLite documentation and ecosystem issue trackers (`tobi/qmd#184`, `oven-sh/bun#38647`, `alexgarcia.xyz/sqlite-vec/js.html`, `OpenLtm`), Apple's system `libsqlite3.dylib` compiles with `SQLITE_OMIT_LOAD_EXTENSION`. Loading native extensions like `sqlite-vec` on macOS requires calling `Database.setCustomSQLite("/opt/homebrew/opt/sqlite/lib/libsqlite3.dylib")` (present locally at `/opt/homebrew/opt/sqlite/lib/libsqlite3.dylib -> libsqlite3.3.54.1.dylib`) **once per process before any `Database` instance is created**.
- **Architectural consequence:** Calling `Database.setCustomSQLite()` inside an in-process OpenCode plugin fails whenever the OpenCode host has already opened `opencode.db` (`"SQLite already loaded"`), and breaks portability on macOS machines without Homebrew `sqlite`. By contrast, a **standalone daemon process** owns its own process lifecycle and can either call `setCustomSQLite()` cleanly at startup or avoid C extensions altogether.

### 3.2 Retrieval & Embedding Options Matrix

| Component | Option | Mechanism & Footprint | Scale / Latency | Bundle vs. Daemon Fit |
|---|---|---|---|---|
| **Lexical Sparse Search** | **SQLite FTS5 BM25** *(existing)* | Built into `bun:sqlite`; `porter unicode61` + column weights (`bm25(tbl, w1, w2, ...)`). | Sub-2ms for 100k+ chunks; zero extra RAM. | **Works everywhere** (single-file plugin & daemon). |
| **Dense Vector Storage** | **Pure-TS Cosine over SQLite `BLOB` (`Float32Array`)** | Store quantized `Int8` or `Float32` embeddings in SQLite; dot-product scan in Bun/TypedArray (or cached in-memory `Float32Array` matrix in daemon). | ~1–4ms for 10k–50k vectors (384–768d) in memory; linear `O(N)`. | **Zero native deps; works in single-file plugin & daemon.** |
| **Dense Vector ANN** | **`sqlite-vec` (`vec0`)** | SQLite virtual table extension (`vec0.dylib`), supports `int8`/binary quantization + KNN in SQL. | Sub-5ms up to ~500k vectors; disk-backed. | **Daemon-only on macOS** (requires `setCustomSQLite` + Homebrew SQLite or Node 22+ `node:sqlite`). |
| **Dense Vector HNSW** | **`usearch`** (or Rust/C++ daemon HNSW) | Native HNSW index persisted to `.usearch` file + SQLite rowid mapping. | Sub-ms at 100k–1M+ vectors. | **Daemon-only** (native addon). |
| **Local Embedding Model** | **Ollama (`http://127.0.0.1:11434/api/embed`)** *(installed at `/opt/homebrew/bin/ollama`)* | Local HTTP daemon serving e.g. `nomic-embed-text`, `bge-m3`, `qwen3-embedding`; zero JS native addons. | ~5–30ms/query; batchable on GPU/Metal. | **Works from plugin or daemon via `fetch()`**, graceful fallback to FTS5 if offline. |
| **Local Embedding Model** | **`@huggingface/transformers` / `fastembed`** | In-process ONNX Runtime (`onnxruntime-node` / WASM) + quantized tokenizers. | ~10–50ms/query; ~100–400MB RAM. | **Daemon-only** (native ONNX bindings / model cache; `Anush008/fastembed-js` archived in favor of `qdrant-labs/fastembed-js`). |
| **Local Embedding Model** | **Apple MLX sidecar (`mlx-embeddings`)** | Python/Swift Apple Silicon Metal unified-memory inference over local HTTP/Unix socket. | Fastest throughput on M-series Macs; zero JS heap pressure. | **macOS-only optional backend behind daemon embedder interface.** |

### 3.3 Hybrid Ranking Strategy (RRF + Structural & Temporal Priors)

For both **Layer 1 (Code/Artifact retrieval)** and **Layer 4 (Cross-harness Trajectory recall)**, pure vector search alone underperforms on exact identifiers (`toolCallId`, `ADR-004`, `session/request_permission`), while pure BM25 misses conceptual queries (`"where we resolved hook collision"`). The consensus local-first architecture combines three signals via **Reciprocal Rank Fusion (RRF)**:

$$\text{score}(d) = \sum_{r \in \{\text{FTS5}, \text{Vector}, \text{Graph}\}} \frac{w_r}{k + \text{rank}_r(d)} \quad (k = 60)$$

1. **Ranker 1 — FTS5 BM25 (exact symbol/path/error/ID match):** Weighted across `title/symbol_or_path > tags/namespace > body`.
2. **Ranker 2 — Local Dense Cosine (semantic/intent match):** Optional when an embedder (Ollama / ONNX / MLX) is healthy; degrades gracefully to 2-way (FTS5 + Graph) when offline or inside a zero-dep plugin.
3. **Ranker 3 — Relational / Graph & Recency Prior:** Boosts items linked via `provenance_edge` / `code_import_edge` / `git_cochange` to the active slice, file, or session lineage, plus exponential recency decay for trajectory memory.

---

## 4. Form-Factor Architectural Implications (Handoff to Wave 2)

1. **Why Pure Single-File OpenCode Plugin (`FF1`) Hits Hard Ceilings:**
   - Cannot load native addons (`sqlite-vec`, `@ast-grep/napi`, `onnxruntime`) due to `scripts/build.ts` single-file restriction and macOS `bun:sqlite` `setCustomSQLite()` process-lock conflict against `opencode.db`.
   - OpenCode GUI plugins (`@opencode/plugin/gui`) require a loaded OpenCode server plugin and only render inside OpenCode Desktop/Web — they have no standalone lifecycle when a user works in Claude Code, Cursor, Codex, or T3 Code.
   - `client.event.subscribe()` is live-only (no replay), and `ctx.session.hook("context")` is on the `<2 ms` synchronous LLM prompt critical path.
2. **Why a Local Daemon + Thin Harness Adapters (`FF3` or `FF2` Standalone Control Plane) Unlocks All Four Layers:**
   - **Daemon** cleanly owns: (a) background file/git watchers + multi-language AST/symbol/test-impact indexers (`web-tree-sitter` / `@ast-grep/napi` / `tsgo` / LSP / SCIP), (b) SQLite WAL store + `setCustomSQLite()` / `sqlite-vec` or in-memory `Float32Array` + FTS5 + Ollama/MLX embeddings, (c) cross-harness ingestion (OpenCode `opencode.db` + plugin hooks, ACP v1/v2 streams via `acp-ts-sdk` / `hivemind-steward`, Claude Code hooks/stream-json, Cursor `agent acp` + hooks, Codex `app-server` + hooks), and (d) exposes a local HTTP/Unix/MCP/ACP server + optional standalone UI (Web/Electron/TUI) and thin OpenCode TUI/GUI/Server plugins (`@opencode/plugin/gui` `Server` + `Panel`, `@opencode/plugin/tui` `session.panel`).
3. **Exact Next-Wave Dependencies:**
   - Wave 2A (`RF-SUB-06`) should evaluate `FF1` (OpenCode GUI/TUI Plugin), `FF2` (Standalone T3-Code-like App via `@opencode/sdk` + ACP), and `FF3` (Hybrid Daemon + Thin Plugin + UI) directly against these verified OpenCode `2.4.x`, ACP v1/v2, T3 Code, and `bun:sqlite`/macOS constraints.
   - Wave 2B (`RF-SUB-07`) should design the Layer 4 standardized trajectory schema to normalize all 8 harnesses via their **documented stable seams** (OpenCode hooks/DB, ACP v1/v2 + `hivemind-steward`, Claude Code hooks/SDK, Cursor ACP/hooks, Codex `app-server`/hooks) without assuming stability of undocumented private transcript internals (`UNKNOWN / UNVERIFIED`).

---

## 5. Source Ledger

| Source | Type | Verified Date / Ref | Key Sections / Evidence Used |
|---|---|---|---|
| [GUI \| OpenCode](https://opencode.ai/docs/build/plugins/gui/) | Live official doc | Fetched `2026-12-04` | Dual-process `setup`/`main`, Vite preset, `Panel`, `Slot`, `SettingsPage`, `Server`, `Contract`, `Ipc`, `WebContentsView` |
| [Building TUI plugins \| OpenCode](https://opencode.ai/docs/build/plugins/cli/) | Live official doc | Fetched `2026-12-04` | `@opencode/plugin/tui`, `session.panel`, `keymap.layer`, `storage` |
| [Server \| OpenCode](https://opencode.ai/docs/build/plugins/server/) | Live official doc | Fetched `2026-12-04` | `ctx.session.hook`, `instructions.entry`, `tool.transform` (`codemode`, `freeform`), transforms |
| [SDK overview \| OpenCode](https://opencode.ai/docs/build/sdk/) | Live official doc | Fetched `2026-12-04` | `OpenCode.create()` in-memory host, `worktree`, `events.subscribe` |
| [JavaScript \| OpenCode](https://opencode.ai/docs/build/client/) | Live official doc | Fetched `2026-12-04` | `OpenCode.make`, `client.rpc`, live-only event caveats, `Service.ensure()` |
| `opencode-v2-docs` / `opencode-plugins-docs` / `sdk-types` | Local cache | `@4617210822` | `cli.mdx`, `rpc.mdx`, `sdk/index.mdx`, `client/index.mdx`, `cli/acp.mdx`; confirmed `gui.mdx` absent at `4617210822` |
| Installed `@opencode/plugin` | Local `node_modules` | `2.0.32` vs `2.4.2` (`hivemind-steward`) | Verified `./gui*` exports in `2.4.2` vs absent in `2.0.32` |
| [ACP providers \| T3 Code](https://t3.codes/docs/providers-acp) | Live official doc | Fetched `2026-12-04` | ACP v2 preview negotiation + v1 fallback, Registry install, permissions, checkpoints |
| `t3code-docs` / `t3code` | Local cache | `@7b7ca65f9a` | `01_architecture.md`, `03_providers.md`, `providers-acp.md`, `packages/effect-acp`, `packages/provider-acp` |
| [Introduction](https://agentclientprotocol.com/) & [Migrating from v1](https://agentclientprotocol.com/protocol/v2/migration) | Live official docs | Fetched `2026-12-04` | ACP v2 `state_update`, `messageId` ack, MCP-for-Client-tools, `session/resume`, `subagent_update`, `configOptions`, dual-stack |
| `acp-protocol`, `acp-ts-sdk`, `acp-registry` | Local caches | `@2c5a7601e8`, `@89a878b231`, `@127ea139e7` | `schema/v1`, `schema/v2`, `protocol-router.ts`, `claude-acp`, `codex-acp`, `cursor`, `opencode`, `devin`, `antigravity-acp` |
| [Claude Code Hooks](https://code.claude.com/docs/en/hooks), [Sessions](https://code.claude.com/docs/en/sessions), [Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview), [Agent SDK Hooks](https://code.claude.com/docs/en/agent-sdk/hooks) | Live official docs | Fetched `2026-12-04` | 20+ hook events, `transcript_path` (`~/.claude/projects/`), `-p --output-format stream-json`, internal JSONL caveat |
| [Cursor ACP](https://cursor.com/docs/cli/acp), [Cursor Hooks](https://cursor.com/docs/hooks), [Cursor CLI Changelog](https://cursor.com/docs/cli/changelog) | Live official docs | Fetched `2026-12-04` | `agent acp`, `cursor/*` extensions, `.cursor/hooks.json`, `transcript_path` / `agent-transcripts/` |
| [Codex App Server](https://developers.openai.com/codex/app-server), [Codex SDK](https://developers.openai.com/codex/codex-sdk), [Codex Hooks](https://developers.openai.com/codex/hooks), [Codex MCP](https://developers.openai.com/codex/mcp) | Live official docs | Fetched `2026-12-04` | JSON-RPC `thread/*`/`turn/*`/`item/*`, `thread/inject_items`, `externalAgentConfig/*`, hooks, `codex mcp-server` removal |
| [BenchLM](https://benchlm.ai/), [AA Coding Agents](https://benchlm.ai/benchmarks/aacodingagents), [AI Coding Agents Need Receipts](https://benchlm.ai/blog/posts/ai-coding-agents), [BenchLM Coding](https://benchlm.ai/coding), [BenchLM Agentic](https://benchlm.ai/agentic) | Live benchmark sites | Fetched `2026-12-04` | 66-row AA snapshot (`2026-11-27`), `Opus 4.7` 8-pt harness delta, 6 operational decision metrics, NL2Repo/Bug Hunt Bench/Next.js Evals |
| [Artificial Analysis Coding Agents](https://artificialanalysis.ai/agents/coding-agents) & [Methodology v1.5](https://artificialanalysis.ai/methodology/coding-agents-benchmarking) | Live benchmark site | Fetched `2026-12-04` | DeepSWE/Terminal-Bench/SWE-Atlas-QnA, cache vs uncached token mix, Harbor reward-hacking; JS-rendered chart series marked `UNKNOWN / UNVERIFIED` |
| `hivemind-substrate` (`package.json`, `scripts/build.ts`, `scripts/local-build.mjs`, `src/honeycomb/ast-skeleton.ts`, `src/archive/index-db.ts`) & local `bun 1.4.5` probes | Local repo & runtime | Verified `2026-12-04` | Single-file `Bun.build` restriction, `Bun.Transpiler.scan`, `substrate_fts`, macOS `bun:sqlite` `3.54.0` `loadExtension` error |
