# hivemind-substrate

Repo/Git-first, multi-project Trajectory Control Plane, Local Vector Memory Palace, and OpenCode Desktop Control Center (`hivemind` CLI, loopback MCP daemon, and OpenCode V2 plugin).

## What it does

`hivemind-substrate` anchors cross-harness AI coding activity to real Git history, working-tree deltas, living artifact lineage, and timing-sound verification receipts (`Epic E4`, specification at [`.planning/SPEC.md`](./.planning/SPEC.md)):

- **Out-of-repo 25-object control plane (`~/.hivemind/`):**
  - `control-plane.sqlite` (`user_version = 4`, `PRAGMA auto_vacuum = INCREMENTAL`, `23` relational tables + `hivemind_fts` = `24` objects): stores Git `CommitBatch` + `patch-id` history, `WorkingTreeDelta`s, Engine A Git-blob-SHA-cached polyglot Code/Contract/Test Atlas (`module_node`, `blob_parse_cache`, `worktree_file_entry`, `cochange_edge`), Two-Tier 9-family `LivingArtifact` chains with `DocFactVerdict`, Engine B nested `WorkflowLoop`s (`Macro -> Meso -> Micro`), `Workstream`s, `TurnAnchor`/`TaskDispatch` spines, `D0..D3` `ExecutionRun` trees, multi-lane `VerificationReceipt`s, `LearnedPattern`s, `RetrospectiveNote`s, `HandoffBundle`s, normalized `classification_tag`s, and `ecosystem_edge`s.
  - `vectors.sqlite` (`memory_chunk` = `1` object): disposable MemPalace sibling store holding `384`-dim `int8` quantized embeddings across 8 Palace Halls for sub-10 ms local Wing recall (`LocalEmbedder` via optional `onnxruntime-node` CPU + `@huggingface/tokenizers`, optional Ollama, or zero-dep FTS5 + trigram fallback).
  - Repositories remain completely clean on disk unless you explicitly opt into `--portable`.
- **Single-instance loopback daemon (`127.0.0.1`):** Serves the strict 4-tool JSON-RPC 2.0 MCP endpoint (`/mcp`), REST API (`/api/*`), Tier-2 hook ingress (`/hooks/*`), and live SSE stream (`/events`) with `Host` header validation (`403`), constant-time Bearer token auth (`401`), and `0600` lock/descriptor/token files.
- **Node-or-Bun universal `hivemind` CLI & `mcp-stdio` bridge:** `bin/hivemind.mjs` (`#!/usr/bin/env node`) resolves `src/cli/index.ts` and `bun` reliably from any external directory, symlinked global bin, or `npx` cache across `Antigravity`, `Claude Code`, `Cursor`, `Codex`, `Devin`, `OpenCode`, and `T3 Code` (zero `eager: true`).
- **Dual OpenCode V2 surfaces:**
  - **Cache-safe server plugin (`./` / `./server` -> `dist/session-archive.ts`):** Never mutates `event.messages` or `event.system[0]`, skips all 10 Steward-owned providers, pushes Hop-0 dual `main`/`subagent` warm-up asynchronously via `ctx.session.instructions.entry.put` (`ctx.session.synthetic` `resume: false` fallback), yields `compaction` when `event.result !== undefined`, and wires loopback MCP cleanly via `ctx.mcp.transform` + `ctx.mcp.reload()`.
  - **2-tab Desktop Control Center (`./gui-experimental` -> `dist/gui-experimental.cjs`):** Electron IPC bridge (`Ipc.define({ id: "hivemind-substrate.daemon" })`) feeding the titlebar pulse, `window.bottom` strip, Multi-Project Hub dialog, 2-tab side panel (`1:Workstreams` default and `2:Setup & Harnesses` with a tucked `[Ecosystem Diagnostics]` modal), multi-lane `ReceiptHealth` badges, active-only staleness, and Steward-aware `ComposerPill` with 6-signal `Auto-Split` and `PromptInput.FileAttachment[]` handoffs.

## Quick start

### 1. Unified single-command install (OpenCode + harnesses + 4-skill pack)

```sh
npx hivemind-substrate                 # Wire ./opencode.json(c) + project harness MCP/hooks + 4 skills
npx hivemind-substrate --global        # Wire ~/.config/opencode/opencode.json(c) + global harnesses + 4 skills
npx hivemind-substrate --check         # Report OpenCode, harness, and 4-skill pack status (read-only)
```

`npx hivemind-substrate` wires OpenCode without `eager: true` and runs idempotent `hivemind setup` and `hivemind setup-skills` (pass `--only-opencode` to skip standalone harnesses and skills). Standalone `hivemind setup` continues to protect `opencode.json(c)` unless `--include-opencode` is passed.

### 2. Index a repository, verify, and search

```sh
hivemind init --repo .                 # Deterministic Stage A Git, Code Atlas, LivingArtifact & co-change scan
hivemind orient --repo .               # <= 500-token (main) / <= 450-token (subagent) L0/L1 warm-up brief
hivemind search "auth token" --repo .  # 4-signal relevance-gated hybrid Palace search (<= 800 tokens)
hivemind impact --repo . --paths src/index.ts  # Owning contracts, callers, tests, co-change & contradictions
hivemind run --repo . -- bun test      # Execute tests and mint a HEAD + dirty-tree VerificationReceipt
hivemind doctor --ecosystem --strict   # Verify all 25 SQLite objects, FKs, query plans, vectors & Tunnels
```

See the [Quickstart Guide](./docs/guides/quickstart.md) for full onboarding and the [CLI & MCP Reference](./docs/reference/cli-and-mcp.md) for all commands, schemas, and environment variables.

## Strict 4-tool cross-platform MCP surface

Served identically over loopback `POST http://127.0.0.1:<port>/mcp`, `hivemind mcp-stdio`, and OpenCode's `ctx.mcp.transform`:

| Tool | Budget | Behavior |
|---|---|---|
| `hivemind_orient` | `<= 500` / `<= 450` tok | Dual `main` (`<= 500` tok) and `subagent` (`<= 450` tok) cache-safe L0/L1 warm-up with Git pulse, active workstreams, relevant sessions, contracts, pitfalls, and `DO NOT RE-PROPOSE` rejections. Auto-bootstraps cold Git repos. |
| `hivemind_search` | `<= 800` tok | Relevance-gated (`theta_vec = 0.25`) 4-signal hybrid Palace recall (`vector + FTS5 BM25 + graph/tunnel + validity`) across Wings, Rooms, and 8 Halls (`code_contracts`, `living_artifacts`, `glossary_terms`, `loops_gates`, `turns_intents`, `deliverables`, `commits_trailers`, `decisions_patterns`). |
| `hivemind_traverse` | `<= 800` tok | Unified deterministic traversal across `mode`: `"impact"` (blast radius, contracts, tests, co-change, `CONTRADICTS_CODE`), `"lineage"`, `"artifacts"`, `"loops"`, or `"tunnels"` (CLI keeps `hivemind impact` shorthand). |
| `hivemind_record` | `<= 300` tok ack | Fail-closed Git-validated atomic write for `decision`, `retro`, `pattern`, `receipt`, `checkpoint`, `workstream`, `work_unit`, `loop_gate`, `workstream_reassign`, and `workflow_init` (optional `portable: true`). |

## Bundled 4-skill pack (`.agents/skills/`)

Installed globally or per-project via `npx hivemind-substrate` or `hivemind setup-skills`:

- `hivemind-workflow-init` — Tier-0 -> Tier-1 living-artifact conventions, nested `AGENTS.md`/`GLOSSARY.md` bindings, and explicit-only GitHub sync policy.
- `hivemind-project-init` — Stage A+B Code Atlas inspection and anti-hallucination `hivemind ingest-map` enrichment.
- `hivemind-breakdown-and-spec` — Multi-level living-artifact lineage (`Epic -> Arch -> PRD/SPEC -> Plan -> Ticket <-> GitHub Issue`) and quality-loop tracking.
- `hivemind-loop-and-memory` — Terminal-first L0–L3 memory protocol, dual warm-up, 4-tool MCP usage, nested loops, and `/atomic-git-commit` closure.

## Architecture overview

The codebase is organized as `packages/acp-contract/` plus 7 acyclic depth-2 modules enforced by `.dependency-cruiser.cjs` (`ACTIVE_WAVE = 3`) and `test/boundaries.test.ts`:

- **`packages/acp-contract/`:** Zero-runtime-dependency shared ACP event types, `RegistryHarnessId`, `ArtifactIntegrityVerdict`, vendor tool spellings, and Steward `kv` decoder.
- **`src/core/`:** Pure browser-safe domain core (`index.ts`) for IDs, 6-factor staleness/conflict, 6-signal `Auto-Split`, Palace RRF ranker, LivingArtifact taxonomy, EQL audit registry, fail-closed scrubber, human sanitizer, closeout gate, and 4-tool MCP schemas, plus Node/Bun crypto helpers (`crypto.ts`).
- **`src/store/`:** Out-of-repo SQLite stores (`control-plane.sqlite` `24` objects + `vectors.sqlite` `memory_chunk`), single-writer WAL `BEGIN IMMEDIATE`, `auto_vacuum = INCREMENTAL`, atomic markdown views, atomic rebuild, and `{ readonly: true }` queries (`readonly.ts`).
- **`src/git-intel/`:** Passive `.git/` watch, `CommitBatch` + async `patch-id` + `/atomic-git-commit` trailers, `O(dirty)` digests, SHA-256 delta attribution, Git-blob-SHA Code Atlas, 9-family `LivingArtifact` scanner, co-change edges (`co_commits >= 2`), Stage A/B scanners, and opt-in `--portable` export.
- **`src/observers/`:** Strictly read-only cross-harness observers (`Adaptive Read-Only Opener`) for OpenCode `v2.4.4`, Antigravity + Steward FK joins, T3 `statev2.sqlite`, Tier-2 hooks, passive multi-lane receipts, deterministic `WorkflowLoop`/`TurnAnchor`/`TaskDispatch` synthesizer, and the Hybrid ACP Registry.
- **`src/daemon/`:** Loopback `127.0.0.1` HTTP/MCP/SSE daemon (`index.ts`), `LocalEmbedder`, dual `SessionWarmUp`, Tunnel linker, incremental stat-gated poller, and SQLite-free authenticated client (`client.ts`).
- **`src/cli/`:** Universal `hivemind` CLI (`src/cli/index.ts`, wrapped for Node-or-Bun via `bin/hivemind.mjs`), `mcp-stdio` bridge, `search`/`warmup`/`models`/`doctor`, and launchd-safe `setup`/`setup-skills`.
- **`src/surfaces/`:** Thin host adapters: `opencode.ts` (-> `dist/session-archive.ts`) and `gui.tsx` + `gui-bridge.ts` (-> `dist/gui-experimental.cjs`, Solid-DOM CJS evaluated inside a strict window sandbox with zero top-level `node:*` or `electron` requires).

## Security & read-only host guarantees

- **Loopback-only authenticated daemon:** Binds strictly to `127.0.0.1`, rejects non-loopback `Host` headers (`403`), requires `timingSafeEqual` Bearer tokens (`401`), emits zero wildcard CORS headers, and writes `daemon.lock`, `daemon.json`, and `token` with `0600` permissions.
- **Zero foreign DB sidecars or writes:** Every external SQLite open (`opencode.db`, `~/.gemini/**`, bounded Steward `accounts/*/*/antigravity-acp/` trajectories, T3 `statev2.sqlite`) goes through `openExternalSqliteReadOnly` (`{ readonly: true }`, `pathToFileURL` immutable fallback) and never writes, `VACUUM`s, or creates `-shm`/`-wal` sidecars.
- **AST-banned private stores:** `test/boundaries.test.ts` permanently rejects access to `.claude/projects/*.jsonl`, `state.vscdb`, `.codex/*.sqlite`, `.codex/sessions/*.jsonl`, `userdata/{secrets,clerk}`, and Steward OAuth/credential/auth-state files.
- **Fail-closed portable scrubbing:** Portable `.hivemind/` exports and `HandoffBundle` manifests scrub secrets, high-entropy tokens, JSON-quoted credentials, and personal paths before writing, and fail closed if scrubbing leaves prohibited patterns behind.

## Verified stack & development gates

- **Runtime & tooling:** Bun `1.4.5+`, Node.js ESM (`bin/hivemind.mjs`, `bin/install.mjs`), TypeScript `5.9.3` (`tsconfig.json` + browser-only `tsconfig.gui.json` with zero `bun-types`), `dependency-cruiser` `18.9.0`.
- **Host & UI peers:** `@opencode/plugin` `>=2.4.0 <3` (verified at `2.4.4`), `solid-js` `>=1.9.0` (`1.9.17`), optional `effect` `>=4.0.0 <5` (`4.1.0`), and optional `onnxruntime-node` + `@huggingface/tokenizers`.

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

- Onboarding & How-To Guide: [`docs/guides/quickstart.md`](./docs/guides/quickstart.md)
- Complete CLI, MCP, Skills & Doctor Reference: [`docs/reference/cli-and-mcp.md`](./docs/reference/cli-and-mcp.md)
- Domain Glossary: [`GLOSSARY.md`](./GLOSSARY.md)
- Module Inventory & Enforcement Gates: [`STRUCTURE.md`](./STRUCTURE.md)
- Agent Steering & Host Rules: [`AGENTS.md`](./AGENTS.md)
- Product Specification (`SPEC-E4-01`): [`.planning/SPEC.md`](./.planning/SPEC.md)
- Human Surface Specification (`UI-SPEC-E4-01`): [`.planning/UI-SPEC.md`](./.planning/UI-SPEC.md)
- Technical Blueprint & DDL (`25` objects): [`.planning/architecture/CONTROL-PLANE-BLUEPRINT.md`](./.planning/architecture/CONTROL-PLANE-BLUEPRINT.md)
- Architecture Decision Records: [ADR-007](./.planning/architecture/ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md) · [ADR-008](./.planning/architecture/ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md) · [ADR-009](./.planning/architecture/ADR-009-dual-engine-code-atlas-and-zero-ceremony-programmatic-projection.md) · [ADR-010](./.planning/architecture/ADR-010-two-axis-trajectory-turn-dispatch-anchors-and-stage-namespacing.md) · [ADR-011](./.planning/architecture/ADR-011-stage-boundary-auto-split-durable-handoff-bundles-and-workstream-gui.md) · [ADR-012](./.planning/architecture/ADR-012-living-artifact-skills-nested-loops-and-ecosystem-laws.md) · [ADR-013](./.planning/architecture/ADR-013-local-vector-memory-palace-warmup-and-minimal-mcp-surface.md) · [`.planning/decisions.tsv`](./.planning/decisions.tsv)
