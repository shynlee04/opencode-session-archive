<!-- agents-md: class=root -->
# AGENTS.md

Repo/Git-first, multi-project Trajectory Control Plane and OpenCode Desktop Control Center (`hivemind-substrate`).

> **Current Stage (`2026-12-07`, `HEAD 41a0ed2`):** Epic `E4` Rev 2 / Phase `E4.6` (`SPEC-E4-01` Rev 2, `UI-SPEC-E4-01` Rev 2, accepted `ADR-009..014`, tickets `E46-01..E46-05` + cross-module hardening `8689c25` + project-local verifier `verify-hivemind-substrate` `41a0ed2`) is **`ENGINEERING_VERIFIED` / `UAT_PENDING`** (only human acceptance marks `DONE`). Active codebase: **`149` TS/TSX files / `68,153` LOC** across `packages/acp-contract/` + 7 acyclic depth-2 modules (`0` legacy E2/OpenTUI/`hub-tab.tsx` files). Global `.dependency-cruiser.cjs` (`ACTIVE_WAVE = 3`; `196` modules, `1,046` deps across `src packages index.ts scripts bin test`) and `test/boundaries.test.ts` enforce the full DAG, browser/GUI isolation, `25`-object SQLite parity, and packaging parity. Rollback safety refs preserved at `archive/e2-baseline` (`e00d212`) and `archive/e2-gui-wip` (`1150534`).

Read [`GLOSSARY.md`](./GLOSSARY.md) (ubiquitous domain terms; never redefine them here), [`STRUCTURE.md`](./STRUCTURE.md) (as-built 7-module topology + exact live file/LOC inventory), and [`.planning/architecture/CONTROL-PLANE-BLUEPRINT.md`](./.planning/architecture/CONTROL-PLANE-BLUEPRINT.md) (seams, 25-object DDL, IPC/MCP contracts) before editing or renaming anything.

## Agent skills

- **Issue tracker:** Local ticket files under `.planning/phases/<slug>/tickets/` (`github_issue: null` until remote/labels authorized). See [`docs/agents/issue-tracker.md`](./docs/agents/issue-tracker.md).
- **Labels:** `ticket` + `phase:<slug>`; no separate triage label vocabulary. See [`docs/agents/triage-labels.md`](./docs/agents/triage-labels.md).
- **Domain docs:** Single context (`E4` Rev 2); root `GLOSSARY.md`, `STRUCTURE.md`, `.planning/SPEC.md`, `.planning/UI-SPEC.md`, `.planning/architecture/`, and `.planning/decisions.tsv`. See [`docs/agents/domain.md`](./docs/agents/domain.md).
- **Artifacts:** `.planning/` root (`PROJECT.md`, `ROADMAP.md`, `STATE.md`), active `E4` prefixes `E41`–`E46`. See [`docs/agents/artifacts.md`](./docs/agents/artifacts.md).
- **Harness & agents:** Antigravity `.agents/{rules,skills}.json`, `opencode.json` parent inheritance + 17 references, verified `2.4.4`/`1.4.5`/`5.9.3` stack bundles, and 5-role `inherit` routing. See [`docs/agents/harness-and-agents.md`](./docs/agents/harness-and-agents.md).
- **Project verifier:** [`.agents/skills/verify-hivemind-substrate/SKILL.md`](./.agents/skills/verify-hivemind-substrate/SKILL.md) (Drives A–D: release/dist sandbox, isolated `/tmp` multi-surface daemon+CLI+MCP+vectors, opt-in read-only live host DBs, and read-only snapshot/daemon parity).

## WHERE TO LOOK

| Module / Surface | Entrypoint(s) | Responsibility |
|---|---|---|
| Shared ACP contract | `packages/acp-contract/index.ts` | Zero-runtime-dep ACP events, `RegistryHarnessId`, `ArtifactIntegrityVerdict`, vendor spellings, Steward `kv` decoder |
| Pure domain core | `src/core/index.ts`, `src/core/crypto.ts` | Browser-safe IDs, `SessionTrajectory`/Canvas/`@ Mention`, `record-normalize`, 6-factor staleness, 6-signal `Auto-Split`, Palace RRF, `LivingArtifact`, scrubber, `sanitizeHumanMarkdown`, closeout gate, 4-tool `mcp-schemas` |
| Out-of-repo SQLite store | `src/store/index.ts`, `src/store/readonly.ts` | `~/.hivemind/control-plane.sqlite` (`23` relational tables + `hivemind_fts`) & `vectors.sqlite` (`memory_chunk`) = `25` objects (`user_version = 4`, `auto_vacuum = INCREMENTAL`), WAL `BEGIN IMMEDIATE`, `+embed_model = ?` isolation, trajectory queries, atomic views, rebuild |
| Git & polyglot intel | `src/git-intel/index.ts` | Passive `.git/` watch, `CommitBatch` + `patch-id` + `/atomic-git-commit` trailers, `O(dirty)` digest, blob-SHA Code Atlas, 9-family `LivingArtifact`, filtered co-change, Stage A/B, `--portable` |
| Read-only observers | `src/observers/index.ts` | `Adaptive Read-Only Opener`, 5-timestamp OpenCode `v2.4.4` + child subagent I/O, Antigravity tail-1MB protobuf + Steward FK join, T3 `statev2.sqlite`, Tier-2 hooks, quote-aware passive receipts, `WorkflowLoop` synthesizer, ACP Registry |
| Loopback HTTP/MCP daemon | `src/daemon/index.ts`, `src/daemon/client.ts` | Single-instance `~/.hivemind/` daemon (`Host` `403`, Bearer `401`, fail-closed `X-Hivemind-Repo` HTTP MCP header, `/mcp` 4 tools, `/api/*` incl. trajectory/recent/prefetch, `/hooks/*`, `/events` SSE, `fallback:local-dense-384` + ONNX/Ollama embedder, dual `SessionWarmUp`, Tunnels); see [`src/daemon/AGENTS.md`](./src/daemon/AGENTS.md) |
| Universal CLI | `src/cli/index.ts` | `hivemind` binary via `bin/hivemind.mjs` (`init`, `orient`, `search`, `warmup`, `models`, `traverse`, `impact`, `record`, `run`, `workstream`, `ingest-map`, `ignore`, `doctor`, `rebuild`, `mcp-stdio`, `daemon`, `hook`, `setup`, `setup-skills`) |
| Host surfaces | `index.ts`, `src/surfaces/opencode.ts`, `src/surfaces/gui.tsx`, `src/surfaces/gui-bridge.ts` | Cache-safe OpenCode V2 server bundle (`dist/session-archive.ts`, `ctx.mcp.transform`) + 3-tab Desktop Control Center (`1:Trajectory`, `2:Map`, `3:Setup` + Click-to-`@ Mention` `ComposerNote`, exact `13` live `DaemonIpc` methods -> `dist/gui-experimental.cjs`) |
| Build, snapshot & skills | `scripts/build.ts`, `scripts/local-build.mjs`, `bin/install.mjs`, `skills/`, `test/boundaries.test.ts` | Dual bundle compiler + 3-arg window-sandbox check, content-addressed `.local-builds/`, OpenCode + 4-skill installer, global AST/SCC/`25`-object doc-consistency gates |
| Historical spikes | `prototype/human-cockpit/`, `prototype/agent-intel-daemon/` | Leaf guides in [`prototype/human-cockpit/AGENTS.md`](./prototype/human-cockpit/AGENTS.md) and [`prototype/agent-intel-daemon/AGENTS.md`](./prototype/agent-intel-daemon/AGENTS.md) |

## ARCHITECTURE & HOST CONTRACTS

- **Out-of-Repo Storage & Passive Git Custody (`ADR-007`, `ADR-009`, `ADR-013`):** Default state lives strictly at `~/.hivemind/` across `25` canonical SQLite objects: `control-plane.sqlite` (`23` relational tables + `hivemind_fts`, `user_version = 4`) and disposable sibling `vectors.sqlite` (`memory_chunk` with strict `+embed_model = ?` isolation and `fallback:local-dense-384` / ONNX / Ollama tiers), `auto_vacuum = INCREMENTAL`, single-writer WAL `BEGIN IMMEDIATE`, atomic temp-file-and-rename markdown views, and `0600` `daemon.lock`/`daemon.json`/`token`. Watch `.git/` passively; `hivemind setup` defaults strictly to `--global`; never mutate `core.hooksPath` or write repo files unless `--portable` is opted in (mandatory fail-closed secret/PII scrubbing).
- **KV-Prefix-Cache Protection & Strict 4-Tool MCP (`ADR-004`, `ADR-013`, `ADR-014`):** Never mutate `event.messages` or `event.system[0]` mid-session. Skip all 10 `STEWARD_OWNED_PROVIDERS` (including `github-copilot-acp`, leaving first-party `github-copilot` oriented; defer onboarding while `providerID` is unresolved and re-check on model switches), push cache-safe `L0/L1` warm-up asynchronously via `ctx.session.instructions?.entry?.put` (`synthetic` fallback), yield `compaction` when `event.result !== undefined`, and register the **4 universal MCP tools** (`hivemind_orient`, `hivemind_search`, `hivemind_traverse`, `hivemind_record` — `hivemind_impact` retired into `hivemind_traverse(mode="impact")`; zero `eager: true` / `antigravity/alwaysLoad`) via `ctx.mcp.transform` alongside loopback `127.0.0.1` HTTP MCP (`Host` `403`, `timingSafeEqual` Bearer `401`, fail-closed `X-Hivemind-Repo` header for relative `repo` paths, zero wildcard CORS, `fetch`-based Bearer SSE) and `hivemind mcp-stdio`.
- **Adaptive Read-Only Opener & Bounded Host Observation (`ADR-007`, `ADR-010`, `ADR-014`):** Open external SQLite DBs (`opencode.db`, authorized `~/.gemini/{antigravity,antigravity-cli,antigravity-acp}/` DBs, bounded Steward `accounts/*/*/antigravity-acp/` allowlist, T3 `statev2.sqlite`) exclusively through `openExternalSqliteReadOnly` (`pathToFileURL` immutable fallback, `{ readonly: true }`, zero `-shm`/`-wal` creation). Enforce 5-timestamp liveness + `6h` orphan ceiling, tail-1MB Antigravity protobuf reads, zero-DDL child `turn_anchor(run_id = child_run_id, turn_seq = 1)` I/O, and `ADR-005` Hybrid ACP Registry (`quarantine.json`, 3-state integrity, client-resolved `RegistryHarnessId`).
- **Desktop Control Center & Electron IPC Bridge (`ADR-008`, `ADR-011`, `ADR-014`):** `./gui-experimental` (`dist/gui-experimental.cjs`, typechecked by `tsconfig.gui.json`) pairs `main(ctx)` `Ipc.define({ id: "hivemind-substrate.daemon" })` (exact **`13` live zero-orphan `DaemonIpc` methods**) with synchronous `setup(ctx)` (`TitlebarItem`, `Slot["window.bottom"]`, `ctx.dialogs.open`, active-session-bound 3-tab `Panel(region: "side")` **`1:Trajectory` / `2:Map` / `3:Setup`**, Click-to-`@ Mention` raw multi-line `ComposerNote` chips across native & Steward providers, and Steward-aware `ComposerPill` with 6-signal `Auto-Split` + newline-preserving `sanitizeHumanMarkdown()`). Browser-safe `src/core/index.ts` and GUI renderer code never import `bun:sqlite`, bare/non-lazy `node:*` builtins, or `@opentui/*`, and never leak mechanical telemetry (`PageRank`, `[GOD FILE]`, `AST estimate`, `FRESH`/`SLICE`/`STALE`) or fabricated statuses.
- **Global Acyclic 7-Module DAG (`REQ-E4-12`):** `.dependency-cruiser.cjs` (`ACTIVE_WAVE = 3`; `lint:boundaries` covers `src packages index.ts scripts bin test`) and `test/boundaries.test.ts` enforce depth-2 public entrypoints (zero reach-ins to `**/lib/**`), zero Tarjan file/directory cycles, `< 1,000` LOC ceiling (`< 400` LOC in `src/git-intel/lib/`), zero unexempt empty `catch {}` blocks, zero unexempt non-literal dynamic `import(...)` calls, and `25`-object DDL / `ADR-007..014` doc consistency.

## COMMANDS & GATES

```sh
bun run prepublishOnly                                                             # Full gate: typecheck + lint:boundaries + build + test
bun run test                                                                       # Unit + integration + E2E J1..J5 tests (test/)
bun run typecheck                                                                  # tsc --noEmit && tsc -p tsconfig.gui.json --noEmit
bun run lint:boundaries                                                            # depcruise across src packages index.ts scripts bin test
bun run build                                                                      # Bundles dist/session-archive.ts & dist/gui-experimental.cjs
node scripts/local-build.mjs list                                                  # Inspect snapshot manifest inputs and local builds
bun .agents/skills/verify-hivemind-substrate/scripts/verify-isolated-drive.ts --drive b  # Isolated /tmp multi-surface Drive B check
ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts                                     # Opt-in read-only smoke drive on live host DBs
```

## RULES

- Commit locally using `atomic-git-commit` only when authorized; never push remotes or mutate GitHub issues without separate explicit approval.
- Never write, `VACUUM`, or create `-shm`/`-wal` sidecars in `~/.local/share/opencode/**`, `~/.gemini/**`, `~/.t3/**`, `~/.local/share/opencode/repos/**`, or sibling `../hivemind-steward-oc-devin-dev`.
- Never read AST-banned private stores (`.claude/projects/*.jsonl`, `state.vscdb`, `.codex/*.sqlite`, `.codex/sessions/*.jsonl`, `userdata/{secrets,clerk}`) or Steward OAuth/credential/auth-state files (`auth-state*`, non-trajectory `accounts/` files).
- Preserve all protected paths (`*-rollback-*`, `.hivemind-extracted/`, `.planning/notes-for-human-used-only/**`, `.planning/human-used-prompting/**`, `.planning/screenshots/**`, `session-*.{md,json}`) and local Git safety refs `archive/e2-baseline` (`e00d212`) and `archive/e2-gui-wip` (`1150534`).
- Keep fixture DDL synced to OpenCode `v2.4.4`; schema drift must fail loudly (`SessionPartSchemaDriftError`), never silently.
