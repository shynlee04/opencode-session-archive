# CLI, MCP, Skills & Doctor Reference

Authoritative reference for `hivemind` CLI subcommands, the 4-tool cross-platform MCP surface, bundled skills, `doctor --ecosystem --strict`, and `~/.hivemind/` storage layout.

## 1. CLI Entrypoints & Global Flags

- **`hivemind` (`bin/hivemind.mjs` -> `src/cli/index.ts`):** Node-or-Bun safe CLI launcher (`#!/usr/bin/env node`). Works from any directory, `npx`, or symlinked global `PATH`. Resolves `bun` across `HIVEMIND_BUN_BIN`, `PATH`, `~/.bun/bin`, `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, `~/.volta/bin`, and `~/.npm-global/bin`.
- **`hivemind-substrate` (`bin/install.mjs`):** Unified installer wiring `opencode.json(c)` + `hivemind setup` + `hivemind setup-skills` (zero `eager: true`).

### Global Flags

| Flag | Effect |
|---|---|
| `--home <dir>`, `--hivemind-home <dir>` | Override `~/.hivemind` control-plane storage directory (also `HIVEMIND_HOME`). |
| `--json` | Emit deterministic machine-readable JSON output. |
| `--help`, `-h` | Show top-level or per-subcommand help (e.g. `hivemind search --help`). |
| `--version`, `-v` | Print `hivemind-substrate` version. |

## 2. CLI Subcommands

### Indexing & Architecture

| Command | Options & Behavior |
|---|---|
| `hivemind init` | `[--repo <path>] [--portable] [--json]` — Deterministic Stage A scan (Code Atlas `module_node`s, `blob_parse_cache`, `worktree_file_entry`, `cochange_edge` `>= 2`, 9-family `living_artifact` + `DocFactVerdict`, `commit_batch`). Routes via live daemon when running; writes zero repo files unless `--portable`. |
| `hivemind ingest-map` | `[--repo <path>] (--stdin \| --payload <json>) [--portable] [--json]` — Fail-closed Stage B semantic architecture enrichment validated against live Git paths & SHAs. |
| `hivemind rebuild` | `[--repo <path>] [--only-repo] [--json]` — Quiesce daemon and atomically rebuild `~/.hivemind/control-plane.sqlite` from Git, portable `.hivemind/` views, and read-only host observers (preserving registered projects unless `--only-repo`). |
| `hivemind ignore` | `[<path> \| --repo <path>] [--unignore] [--list] [--json]` — Mute or unmute repository paths in `~/.hivemind/ignored-repos.json` so auto-registration skips them. |

### Query, Warm-Up & Hybrid Palace Search

| Command | Options & Behavior |
|---|---|
| `hivemind orient` | `[--repo <path>] [--mode <main\|subagent>] [--role <role>] [--hint <text>] [--run-id <id>] [--paths <p1,p2>] [--max-tokens <n>] [--json]` — Cache-safe L0/L1 warm-up (`<= 500` tok main / `<= 450` tok subagent); auto-bootstraps cold Git repos. |
| `hivemind warmup` | `[--repo <dir>] [--mode <main\|subagent>] [--role <role>] [--hint <text>] [--paths <csv>] [--max-tokens <n>] [--json]` — Craft dual `SessionWarmUp` summary for main orchestrators or role-scoped subagents. |
| `hivemind search` | `<query> [--repo <dir>] [--wing <id>] [--room <id>] [--hall <hall>] [--history] [--limit <n>] [--max-tokens <n>] [--json]` — Relevance-gated (`theta_vec = 0.25`) 4-signal hybrid Palace recall (`<= 800` tok). |
| `hivemind traverse` | `[--repo <path>] [--node-id <id> \| --query <q>] [--depth <1\|2>] [--kinds <k1,k2>] [--max-tokens <n>] [--json]` — Walk 1–2 graph hops and FTS5 hits (`<= 800` tok). |
| `hivemind impact` | `[--repo <path>] --paths <p1,p2> [--max-tokens <n>] [--json]` — CLI shorthand for `hivemind_traverse(mode="impact")`: owning `ModuleBoundary` contracts, nested `AGENTS.md`/`GLOSSARY.md` constraints, cross-module callers, filtered co-change (`>= 2`), test commands, patterns, and `CONTRADICTS_CODE` warnings (`<= 800` tok). |
| `hivemind models` | `<prefetch\|status> [--json]` — Pre-cache or inspect local quantized ONNX embedding weights (`Xenova/all-MiniLM-L6-v2` `q8`, `~23 MB`) under `~/.hivemind/models/`. |

### Recording, Verification & Workstreams

| Command | Options & Behavior |
|---|---|
| `hivemind record` | `[--repo <path>] --kind <kind> [--payload <json> \| --stdin] [--portable] [--json]` — Atomic Git-validated write (`<= 300` tok ack). Supported `--kind`: `decision`, `retro`, `pattern`, `receipt`, `checkpoint`, `workstream`, `work_unit`, `loop_gate`, `workstream_reassign`, `workflow_init`. Convenience flags: `--work-unit-id`, `--run-id`, `--summary`, `--target`, `--evidence`, `--scope`, `--category`, `--command`, `--exit-code`, `--outcome`, `--output`, `--covered`. |
| `hivemind run` | `[--repo <path>] [--work-unit-id <id>] [--run-id <id>] [--covered <p1,p2>] [--json] -- <cmd...>` — Execute command, mint `VerificationReceipt` bound to `HEAD` + `O(dirty)` digest, invalidate stale receipts, and auto-synthesize bounded `LearnedPattern` (`<= 15` files, `<= 400` LOC) on fail-to-pass repairs. |
| `hivemind workstream` | `reassign --run <id> --workstream <id> [--repo <path>] [--json]` — Confirm or reassign an ambiguous run (and its loops/commits/receipts) to a target `Workstream`. |

### Daemon, Hooks, Diagnostics & Harness Setup

| Command | Options & Behavior |
|---|---|
| `hivemind daemon` | `<start\|stop\|status> [--foreground] [--host 127.0.0.1] [--port <n>] [--json]` — Manage the single-instance loopback HTTP/MCP/SSE daemon. |
| `hivemind mcp-stdio` | `[--hivemind-home <dir>]` — JSON-RPC 2.0 MCP stdio bridge (auto-starts daemon if stopped; omits `"type"` for `claude-agent-acp` compatibility). |
| `hivemind hook` | `<antigravity\|claude\|cursor\|codex> [--repo <path>] [--json]` — Ingest harness lifecycle hook payloads from stdin (`antigravity` emits `SessionStart` `injectSteps` JSON; `claude`/`cursor` capture passive receipts/commits and emit `{}` by default). |
| `hivemind setup` | `[--global \| --project <dir>] [--harnesses <gemini,cursor,claude,codex,devin,opencode>] [--include-opencode] [--check] [--json]` — Idempotently merge launchd-safe MCP stdio servers and hooks with `.bak` backups (never emits `eager: true`). OpenCode config stays untouched unless `--include-opencode` is passed. |
| `hivemind setup-skills` | `[--global \| --project <dir>] [--check] [--json]` — Atomically install or verify all 4 bundled skills under `.agents/skills/`. |
| `hivemind doctor` | `[--ecosystem] [--strict] [--stage <full\|layer2\|layer1\|schema_only>] [--gc] [--json]` — Staged `EQL-1..5` connectivity, FK, `EXPLAIN QUERY PLAN` index audit, `vectors.sqlite`, and Tunnel verification (`--gc` runs `incremental_vacuum`, `hivemind_fts('optimize')`, and 30-day attachment LRU pruning). |

## 3. Strict 4-Tool Cross-Platform MCP Surface

All harnesses (`OpenCode` via `ctx.mcp.transform`, `Antigravity`, `Claude Code`, `Cursor`, `Codex`, `Devin`) share the exact same 4 tools:

1. **`hivemind_orient`** (`<= 500` tok main / `<= 450` tok subagent)
   - Required: `repo`
   - Optional: `mode` (`"main" | "subagent"`), `role`, `prompt_hint`, `scope_paths` (or `paths`), `run_id`, `max_tokens`
2. **`hivemind_search`** (`<= 800` tok)
   - Required: `query`
   - Optional: `repo` (or `repo_path`), `wing_project_id`, `room_id`, `hall`, `include_history`, `limit` (`1..50`), `max_tokens`
3. **`hivemind_traverse`** (`<= 800` tok)
   - Required: `repo`
   - Optional: `mode` (`"impact" | "lineage" | "artifacts" | "loops" | "tunnels"`), `node_id`, `paths`, `query`, `depth` (`1 | 2`), `kinds`, `max_tokens`
4. **`hivemind_record`** (`<= 300` tok ack)
   - Required: `repo`, `kind` (`"decision" | "retro" | "receipt" | "pattern" | "checkpoint" | "workstream" | "work_unit" | "loop_gate" | "workstream_reassign" | "workflow_init"`), `payload`
   - Optional: `workstream_id`, `work_unit_id`, `run_id`, `portable`

## 4. Palace Halls & Living Artifact Families

- **8 `PalaceHall`s (`--hall` / `hivemind_search.hall`):**
  `code_contracts`, `living_artifacts`, `glossary_terms`, `loops_gates`, `turns_intents`, `deliverables`, `commits_trailers`, `decisions_patterns`.
- **9 `LivingArtifact` families:**
  `constitution`, `skeleton`, `domain_vocabulary`, `architecture_decision`, `product_breakdown`, `execution_plan`, `ticket`, `discovery_research`, `quality_loop_artifact`.
  *(Excluded from `living_artifact`: `.audit/**`, `.planning/archive/**`, `milestone-archive.md`, `session-*.{md,json}`, scratch notes.)*

## 5. `doctor --ecosystem --strict` Stages & `EQL-1..5`

- `--stage schema_only`: verifies all `25` canonical SQLite objects (`23` tables + `hivemind_fts` in `control-plane.sqlite` + `memory_chunk` in `vectors.sqlite`), `PRAGMA foreign_key_check = 0`, `0` unindexed `SCAN`s in `EXPLAIN QUERY PLAN`, and `ECOSYSTEM_QUALIFICATION_REGISTRY` completeness.
- `--stage layer1`: adds live Layer 0/1 verification (Engine A Code Atlas, `LivingArtifact`, `classification_tag`, `ecosystem_edge`, `hivemind_fts`).
- `--stage layer2`: adds live Layer 2 verification (`workstream`, `workflow_loop`, `turn_anchor`, `task_dispatch`, `handoff_bundle`).
- `--stage full` *(default)*: adds live `vectors.sqlite` (`memory_chunk`) and cross-wing `Tunnel` (`tunnel_structural` / `tunnel_similar`) verification.

## 6. Out-of-Repo Storage & Environment Variables

Default root: `~/.hivemind/` (override via `HIVEMIND_HOME` or `--home <dir>`):

```text
~/.hivemind/
├── control-plane.sqlite        # 24 objects (WAL, auto_vacuum = INCREMENTAL, user_version = 4)
├── vectors.sqlite              # Disposable 384-dim int8 vector palace (memory_chunk)
├── daemon.lock                 # 0600 single-instance lock
├── daemon.json                 # 0600 { pid, host, port, token_file, started_at }
├── token                       # 0600 loopback Bearer secret
├── ignored-repos.json          # Muted repo roots (`hivemind ignore`)
├── models/                     # Optional cached ONNX model + tokenizer (~23 MB)
└── projects/<slug>/            # Atomic Markdown cards (00-WARMUP.md, 00-INDEX.md, 01-ATLAS.md, modules/*, artifacts/*, loops/*, workstreams/*, deliverables/*, handoffs/*/MANIFEST.md + attachments/, patterns/*)
```

| Env Variable | Purpose |
|---|---|
| `HIVEMIND_HOME` | Override `~/.hivemind` storage root. |
| `HIVEMIND_BUN_BIN` | Override Bun binary path used by `bin/hivemind.mjs`. |
| `HIVEMIND_EMBEDDER` | Select embedder tier (`onnx`, `ollama`, `none`). |
| `HIVEMIND_OFFLINE` | Set `1` to block network calls during `hivemind models prefetch`. |
| `HIVEMIND_SKIP_HOST_OBSERVERS` | Set `1` to skip reading host OpenCode/Antigravity/T3 DBs during `rebuild`. |
| `ARCHIVE_REAL_DB` | Set `1` to run `test/realdb.test.ts` read-only smoke checks against live local DBs. |
