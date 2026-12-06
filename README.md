# hivemind-substrate

Repo/Git-first, multi-project Trajectory Control Plane and OpenCode Desktop Control Center (`hivemind` CLI, loopback MCP daemon, and OpenCode V2 plugin).

## What it does

`hivemind-substrate` anchors cross-harness AI coding activity to real Git history, working-tree deltas, and tamper-evident verification receipts (`Epic E3`, specification at [`.planning/SPEC.md`](./.planning/SPEC.md)):

- **Out-of-repo control plane (`~/.hivemind/`):** Stores normalized repository history (`CommitBatch`, `GitFileEvent`, `WorkingTreeDelta`), manifest-derived `ModuleNode` and zero-YAML `RepoDoc` maps, `CoChangeEdge` coupling, cross-harness `ExecutionRun` trees, `CompactionEpoch` checkpoints, `VerificationReceipt` records, and `LearnedPattern` / `RetrospectiveNote` ledgers in `~/.hivemind/control-plane.sqlite` (`16` relational tables + `hivemind_fts`). Repositories remain untouched unless you opt into `--portable`.
- **Single-instance loopback daemon (`127.0.0.1`):** Serves the 4-tool JSON-RPC 2.0 MCP endpoint (`/mcp`), REST API (`/api/*`), Tier-2 hook ingress (`/hooks/*`), and live SSE stream (`/events`) with `Host` header validation (`403`), constant-time Bearer token auth (`401`), and `0600` lock/descriptor/token files.
- **Universal `hivemind` CLI & `mcp-stdio` bridge:** Works from any terminal or MCP-capable coding harness (`Antigravity`, `Claude Code`, `Cursor`, `Codex`, `Devin`, `OpenCode`, `T3 Code`), with `launchd`-safe absolute executable paths and `PATH` injection.
- **Dual OpenCode V2 surfaces:**
  - **Cache-safe server plugin (`./` / `./server` -> `dist/session-archive.ts`):** Never mutates `event.messages` or `event.system[0]`, skips all 10 Steward-owned providers, pushes Hop-0 orientation asynchronously via `ctx.session.instructions.entry.put`, yields `compaction` when `event.result !== undefined`, and registers the 4 `hivemind_*` tools.
  - **Desktop Control Center (`./gui-experimental` -> `dist/gui-experimental.cjs`):** Electron IPC bridge (`Ipc.define({ id: "hivemind-substrate.daemon" })`) feeding the titlebar pulse, bottom strip, Multi-Project Hub dialog, 3-tab side panel (`1:Hub`, `2:Graph & DB`, `3:Setup & Harnesses`), and Steward-aware `ComposerPill` with 4-signal `Auto-Split`.

## Quick start

### 1. Index a repository and run verification

```sh
hivemind init --repo .                 # Stage A deterministic Git, module, doc, and co-change scan
hivemind orient --repo .               # <= 600-token live Repo/Git orientation brief
hivemind run --repo . -- bun test      # Execute tests and mint a HEAD + dirty-tree VerificationReceipt
hivemind daemon start                  # Start the single-instance loopback daemon (optional; auto-starts)
```

### 2. Wire OpenCode V2 and peer harnesses

```sh
npx hivemind-substrate                 # Wire ./opencode.json(c) (project scope)
npx hivemind-substrate --global        # Wire ~/.config/opencode/opencode.json(c)
npx hivemind-substrate --check         # Report OpenCode wiring status without writing

hivemind setup --global                # Wire Antigravity, Cursor, Claude Code, Codex, and Devin with .bak backups
hivemind setup --global --check        # Dry-run wiring check across standalone harnesses
hivemind setup-skills --global         # Install bundled hivemind-project-init Stage B enrichment skill
```

`hivemind setup` leaves `opencode.json(c)` untouched by default. Pass `--include-opencode` only when you explicitly want `hivemind setup` to edit OpenCode configuration.

## CLI & 4-tool MCP reference

### CLI commands

| Command | Purpose |
|---|---|
| `hivemind init [--repo <path>] [--portable] [--json]` | Run deterministic Stage A indexing into `~/.hivemind/control-plane.sqlite`. |
| `hivemind orient [--repo <path>] [--run-id <id>] [--paths <p1,p2>] [--json]` | Return a `<= 600`-token brief with HEAD, `WorkUnit`s, `StalenessVerdict`s, receipts, and pitfalls. |
| `hivemind traverse [--repo <path>] [--node-id <id> \| --query <q>] [--depth <1\|2>]` | Traverse 1–2 graph hops and FTS5 recall hits (`<= 800` tokens). |
| `hivemind impact [--repo <path>] --paths <p1,p2>` | Inspect `CoChangeEdge` neighbors, affected `ModuleNode` test commands, receipts, and pitfalls (`<= 600` tokens). |
| `hivemind record [--repo <path>] --kind <kind> [--payload <json> \| --stdin]` | Git-validated atomic write for `checkpoint`, `decision`, `pattern`, `receipt`, `retro`, or `work_unit`. |
| `hivemind run [--repo <path>] [--covered <p1,p2>] -- <cmd...>` | Run a command, bind a `VerificationReceipt` to HEAD + dirty digest, invalidate stale receipts, and synthesize `LearnedPattern` rules on fail-to-pass chains. |
| `hivemind ingest-map [--repo <path>] (--stdin \| --payload <json>) [--portable]` | Validate and store Stage B semantic architecture enrichment against live Git paths and SHAs. |
| `hivemind rebuild [--repo <path>] [--only-repo]` | Quiesce the daemon and atomically rebuild `~/.hivemind/control-plane.sqlite` from Git history, portable `.hivemind/` views, and read-only host observers. |
| `hivemind mcp-stdio [--hivemind-home <dir>]` | JSON-RPC 2.0 MCP stdio bridge (auto-starts the daemon when stopped; omits `"type"` for `claude-agent-acp` compatibility). |
| `hivemind daemon <start\|stop\|status> [--foreground] [--port <n>]` | Manage the single-instance loopback control-plane daemon. |
| `hivemind hook <antigravity\|claude\|cursor\|codex>` | Ingest harness lifecycle hook payloads (`antigravity` emits `SessionStart` `injectSteps` JSON; `claude`/`cursor` emit `{}` by default). |
| `hivemind setup [--global \| --project <dir>] [--harnesses <list>] [--check]` | Idempotently merge launchd-safe MCP server and hook entries with `.bak` backups. |
| `hivemind setup-skills [--global \| --project <dir>] [--check]` | Install or check the bundled `hivemind-project-init` Stage B skill. |

### Universal MCP tools

Served identically over loopback `POST http://127.0.0.1:<port>/mcp`, `hivemind mcp-stdio`, and the OpenCode V2 server plugin:

| Tool | Budget | Behavior |
|---|---|---|
| `hivemind_orient` | `<= 600` tok | Live Repo/Git status, active `WorkUnit`s, sibling-harness overlap alerts, recent `CommitBatch`es, run `StalenessVerdict`s, receipts, and pitfalls. Auto-bootstraps cold Git repos. |
| `hivemind_traverse` | `<= 800` tok | 1–2 hop graph traversal across `WorkUnit`, `CommitBatch`, `ExecutionRun`, `CompactionEpoch`, `VerificationReceipt`, `LearnedPattern`, `RetrospectiveNote`, and `RepoDoc`, plus FTS5 search. |
| `hivemind_impact` | `<= 600` tok | Polyglot temporal co-change neighbors, owning `ModuleNode` test commands, verification status, matching `LearnedPattern` rules, and linked `RepoDoc` freshness. |
| `hivemind_record` | `<= 300` tok ack | Git-validated atomic write for `checkpoint`, `decision`, `pattern`, `receipt`, `retro`, and `work_unit` payloads (optional `portable: true` writes secret-scrubbed `.hivemind/` ledgers). |

## Architecture overview

The codebase is organized as `packages/acp-contract/` plus 7 acyclic depth-2 modules enforced by `.dependency-cruiser.cjs` (`ACTIVE_WAVE = 3`) and `test/boundaries.test.ts`:

- **`packages/acp-contract/`:** Zero-runtime-dependency shared ACP event types, `RegistryHarnessId`, `ArtifactIntegrityVerdict`, vendor tool spellings, and Steward `kv` decoder.
- **`src/core/`:** Pure browser-safe domain core (`index.ts`) for IDs, `StalenessVerdict`, 4-signal `Auto-Split`, fail-closed scrubber, human sanitizer, closeout gate, and MCP tool schemas, plus Node/Bun crypto helpers (`crypto.ts`).
- **`src/store/`:** Out-of-repo SQLite store (`~/.hivemind/control-plane.sqlite`, `16` tables + `hivemind_fts`), single-writer WAL `BEGIN IMMEDIATE`, atomic markdown views, atomic rebuild, and a strictly `{ readonly: true }` query seam (`readonly.ts`).
- **`src/git-intel/`:** Passive `.git/` directory watcher, `CommitBatch` + async `patch-id` identity, `O(dirty)` digests, SHA-256 delta attribution, co-change edges, Stage A/B scanners, and opt-in `--portable` export.
- **`src/observers/`:** Strictly read-only cross-harness observers (`Adaptive Read-Only Opener`) for OpenCode `v2.4.4`, Antigravity + Steward FK joins, T3 `statev2.sqlite`, Tier-2 hooks, and the Hybrid ACP Registry (`quarantine.json` overlay + 3-state `ArtifactIntegrityVerdict`).
- **`src/daemon/`:** Loopback `127.0.0.1` HTTP/MCP/SSE daemon (`index.ts`) with incremental stat-gated observer polling and a SQLite-free authenticated client (`client.ts`).
- **`src/cli/`:** Universal `hivemind` CLI binary and launchd-safe setup/hook/stdio commands.
- **`src/surfaces/`:** Thin host adapters: `opencode.ts` (-> `dist/session-archive.ts`) and `gui.tsx` + `gui-bridge.ts` (-> `dist/gui-experimental.cjs`, Solid-DOM CJS evaluated inside a strict window sandbox with zero top-level `node:*` or `electron` requires).

### Desktop Control Center surfaces

- **Navigation:** Titlebar pulse item, `window.bottom` pulse strip, `session.header` toggle, `Ctrl/Cmd+Shift+H` or `/hivemind` command, and `session.panel` menu entry.
- **3-tab side panel (`1:Hub`, `2:Graph & DB`, `3:Setup & Harnesses`):** Live multi-project switcher, deduplicated cross-harness `ExecutionRun` trees ordered by real activity, truthful `VerificationReceipt` badges (`Verified @ <sha>`, `Outdated`, `No receipt`), read-only FTS5 and graph inspector, Stage A/B bootstrap triggers, and Hybrid ACP Registry status including `Quarantined Harness` reasons.
- **Steward-aware `ComposerPill`:** Evaluates 4 deterministic `Auto-Split` signals (`STALE_RESUMPTION`, `WINDOW_FATIGUE`, `TOPIC_SWITCH`, `MULTI_SLICE_SPLIT`) and opens fresh linked runs seeded with a `< 600`-token `Git Continuity Packet` without transplanting foreign session IDs.

## Security & read-only host guarantees

- **Loopback-only authenticated daemon:** Binds strictly to `127.0.0.1`, rejects non-loopback `Host` headers (`403`), requires `timingSafeEqual` Bearer tokens (`401`), emits zero wildcard CORS headers, and writes `daemon.lock`, `daemon.json`, and `token` with `0600` permissions.
- **Zero foreign DB sidecars or writes:** Every external SQLite open (`opencode.db`, `~/.gemini/**`, bounded Steward `accounts/*/*/antigravity-acp/` trajectories, T3 `statev2.sqlite`) goes through `openExternalSqliteReadOnly` (`{ readonly: true }`, `pathToFileURL` immutable fallback) and never writes, `VACUUM`s, or creates `-shm`/`-wal` sidecars.
- **AST-banned private stores:** `test/boundaries.test.ts` permanently rejects access to `.claude/projects/*.jsonl`, `state.vscdb`, `.codex/*.sqlite`, `.codex/sessions/*.jsonl`, `userdata/{secrets,clerk}`, and Steward OAuth/credential/auth-state files.
- **Fail-closed portable scrubbing:** Portable `.hivemind/` exports scrub secrets, high-entropy tokens, JSON-quoted credentials, and personal paths before writing, and fail closed if scrubbing leaves prohibited patterns behind.

## Verified stack & development gates

- **Runtime & tooling:** Bun `1.4.5+`, TypeScript `5.9.3` (`tsconfig.json` + browser-only `tsconfig.gui.json` with zero `bun-types`), `dependency-cruiser` `18.9.0`.
- **Host & UI peers:** `@opencode/plugin` `>=2.4.0 <3` (verified at `2.4.4`), `solid-js` `>=1.9.0` (`1.9.17`), and optional `effect` `>=4.0.0 <5` (`4.1.0`).

```sh
bun run prepublishOnly                          # Full gate: typecheck + lint:boundaries + build + test
bun run test                                    # Unit, integration, GUI Solid-DOM, and E2E suites (test/)
bun run test:all                                # All test/ suites + historical prototype/ suites
bun run typecheck                               # tsc --noEmit && tsc -p tsconfig.gui.json --noEmit
bun run lint:boundaries                         # Global .dependency-cruiser.cjs (ACTIVE_WAVE = 3)
bun run build                                   # Compile dist/session-archive.ts and dist/gui-experimental.cjs
node scripts/local-build.mjs list               # Inspect snapshot manifest and staged local builds
ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts  # Opt-in read-only smoke drive against live host DBs
```

## Documentation

- Domain Glossary: [`GLOSSARY.md`](./GLOSSARY.md)
- Module Inventory & Enforcement Gates: [`STRUCTURE.md`](./STRUCTURE.md)
- Agent Steering & Host Rules: [`AGENTS.md`](./AGENTS.md)
- Product Specification (`SPEC-E3-01`): [`.planning/SPEC.md`](./.planning/SPEC.md)
- Human Surface Specification (`UI-SPEC-E3-01`): [`.planning/UI-SPEC.md`](./.planning/UI-SPEC.md)
- Technical Blueprint & DDL: [`.planning/architecture/CONTROL-PLANE-BLUEPRINT.md`](./.planning/architecture/CONTROL-PLANE-BLUEPRINT.md)
- Architecture Decision Records: [ADR-007](./.planning/architecture/ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md) · [ADR-008](./.planning/architecture/ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md) · [`.planning/decisions.tsv`](./.planning/decisions.tsv)
