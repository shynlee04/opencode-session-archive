<!-- agents-md: class=root -->
# AGENTS.md

Repo/Git-first, multi-project Trajectory Control Plane and OpenCode Desktop Control Center (`hivemind-substrate`).

> **Current Stage (`2026-12-06`):** Epic `E3` (`SPEC-E3-01`, `UI-SPEC-E3-01`, accepted `ADR-007` & `ADR-008`) Wave 1–3 cutover + `PLAN-E33-STAB-01` stabilization complete (`91` active TS/TSX files / `30,605` LOC across `packages/acp-contract/` + 7 acyclic depth-2 modules; `0` legacy E2/OpenTUI files). Global `.dependency-cruiser.cjs` (`ACTIVE_WAVE = 3`) and `test/boundaries.test.ts` enforce the full DAG, browser/GUI isolation, and packaging parity. Rollback safety refs preserved at `archive/e2-baseline` (`e00d212`) and `archive/e2-gui-wip` (`1150534`).

Read [`GLOSSARY.md`](./GLOSSARY.md) (ubiquitous domain terms; never redefine them here), [`STRUCTURE.md`](./STRUCTURE.md) (as-built 7-module topology + file/LOC inventory), and [`.planning/architecture/CONTROL-PLANE-BLUEPRINT.md`](./.planning/architecture/CONTROL-PLANE-BLUEPRINT.md) (seams, DDL, IPC/MCP contracts) before editing or renaming anything.

## Agent skills

- **Issue tracker:** Local ticket files under `.planning/phases/<slug>/tickets/` (`github_issue: null` until remote/labels authorized). See [`docs/agents/issue-tracker.md`](./docs/agents/issue-tracker.md).
- **Labels:** `ticket` + `phase:<slug>`; no separate triage label vocabulary. See [`docs/agents/triage-labels.md`](./docs/agents/triage-labels.md).
- **Domain docs:** Single context (`E3`); root `GLOSSARY.md` (5 clusters), `STRUCTURE.md`, `.planning/SPEC.md`, `.planning/UI-SPEC.md`, `.planning/architecture/`, and `.planning/decisions.tsv`. See [`docs/agents/domain.md`](./docs/agents/domain.md).
- **Artifacts:** `.planning/` root (`PROJECT.md`, `ROADMAP.md`, `STATE.md`), active `E3` prefixes `E31`–`E33`. See [`docs/agents/artifacts.md`](./docs/agents/artifacts.md).
- **Harness & agents:** Antigravity `.agents/{rules,skills}.json`, `opencode.json` parent inheritance + 17 references, verified `2.4.4`/`1.4.5`/`5.9.3` stack bundles, and 5-role `inherit` routing. See [`docs/agents/harness-and-agents.md`](./docs/agents/harness-and-agents.md).

## WHERE TO LOOK

| Module / Surface | Entrypoint(s) | Responsibility |
|---|---|---|
| Shared ACP contract | `packages/acp-contract/index.ts` | Zero-runtime-dep ACP events, `RegistryHarnessId`, `ArtifactIntegrityVerdict`, vendor spellings, Steward `kv` decoder |
| Pure domain core | `src/core/index.ts`, `src/core/crypto.ts` | Browser-safe IDs, `StalenessVerdict`, 4-signal `Auto-Split`, fail-closed scrubber, human sanitizer, closeout gate |
| Out-of-repo SQLite store | `src/store/index.ts`, `src/store/readonly.ts` | `~/.hivemind/control-plane.sqlite` (`16` tables + `hivemind_fts`), single-writer WAL `BEGIN IMMEDIATE`, atomic views, rebuild |
| Git & polyglot intel | `src/git-intel/index.ts` | Passive `.git/` watch, `CommitBatch` + `patch-id`, `O(dirty)` digest, SHA-256 delta attribution, co-change, Stage A/B, `--portable` |
| Read-only observers | `src/observers/index.ts` | `Adaptive Read-Only Opener`, OpenCode `v2.4.4`, Antigravity + Steward FK join, T3 `statev2.sqlite`, Tier-2 hooks, ACP Registry |
| Loopback HTTP/MCP daemon | `src/daemon/index.ts`, `src/daemon/client.ts` | Single-instance `~/.hivemind/` daemon (`Host` `403`, Bearer `401`, `/mcp` 4 tools, `/api/*`, `/hooks/*`, `/events` SSE); see [`src/daemon/AGENTS.md`](./src/daemon/AGENTS.md) |
| Universal CLI | `src/cli/index.ts` | `hivemind` binary (`init`, `orient`, `traverse`, `impact`, `record`, `run`, `ingest-map`, `rebuild`, `mcp-stdio`, `daemon`, `hook`, `setup`, `setup-skills`) |
| Host surfaces | `index.ts`, `src/surfaces/opencode.ts`, `src/surfaces/gui.tsx`, `src/surfaces/gui-bridge.ts` | Cache-safe OpenCode V2 server bundle (`dist/session-archive.ts`) + Solid-DOM Desktop Control Center (`dist/gui-experimental.cjs`) |
| Build, snapshot & gates | `scripts/build.ts`, `scripts/local-build.mjs`, `bin/install.mjs`, `test/boundaries.test.ts` | Dual bundle compiler + window-sandbox check, content-addressed `.local-builds/`, OpenCode installer, global AST/SCC gates |
| Historical spikes | `prototype/human-cockpit/`, `prototype/agent-intel-daemon/` | Leaf guides in [`prototype/human-cockpit/AGENTS.md`](./prototype/human-cockpit/AGENTS.md) and [`prototype/agent-intel-daemon/AGENTS.md`](./prototype/agent-intel-daemon/AGENTS.md) |

## ARCHITECTURE & HOST CONTRACTS

- **Out-of-Repo Storage & Passive Git Custody (`ADR-007`):** Default state lives strictly at `~/.hivemind/` (`control-plane.sqlite` with `16` relational tables + `hivemind_fts`, single-writer WAL `BEGIN IMMEDIATE`, atomic temp-file-and-rename markdown views, `0600` `daemon.lock`/`daemon.json`/`token`). Watch `.git/` passively; never mutate `core.hooksPath` or write repo files unless `--portable` is opted in (mandatory fail-closed secret/PII scrubbing).
- **KV-Prefix-Cache Protection (`REQ-E3-08`):** Never mutate `event.messages` or `event.system[0]` mid-session. Skip all 10 `STEWARD_OWNED_PROVIDERS` (including `github-copilot-acp`, leaving first-party `github-copilot` oriented), push cache-safe Hop-0 asynchronously via `ctx.session.instructions.entry.put` on transitions, yield `compaction` when `event.result !== undefined`, and register the 4 universal tools (`hivemind_orient`, `hivemind_traverse`, `hivemind_impact`, `hivemind_record`) in OpenCode via `ctx.tool.transform` alongside loopback `127.0.0.1` HTTP MCP (`Host` `403`, `timingSafeEqual` Bearer `401`, zero wildcard CORS, `fetch`-based Bearer SSE) and `hivemind mcp-stdio`.
- **Adaptive Read-Only Opener & Bounded Host Observation (`ADR-007`):** Open external SQLite DBs (`opencode.db`, authorized `~/.gemini/{antigravity,antigravity-cli,antigravity-acp}/` DBs, bounded Steward `accounts/*/*/antigravity-acp/` allowlist, T3 `statev2.sqlite`) exclusively through `openExternalSqliteReadOnly` (`pathToFileURL` immutable fallback, `{ readonly: true }`, zero `-shm`/`-wal` creation). Keep `ADR-005` Hybrid ACP Registry (`quarantine.json`, 3-state integrity, client-resolved `RegistryHarnessId`) intact.
- **Desktop Control Center & Electron IPC Bridge (`ADR-008`):** `./gui-experimental` (`dist/gui-experimental.cjs`, typechecked by `tsconfig.gui.json`) pairs `main(ctx)` `Ipc.define({ id: "hivemind-substrate.daemon" })` with synchronous `setup(ctx)` (`TitlebarItem`, `Slot["window.bottom"]`, `ctx.dialogs.open`, 3-tab `Panel(region: "side")`, Steward-aware `ComposerPill` with 4-signal `Auto-Split`). Browser-safe `src/core/index.ts` and GUI renderer code never import `bun:sqlite`, `node:*` FS/process modules, or `@opentui/*`, and never leak mechanical telemetry (`PageRank`, `[GOD FILE]`, `AST estimate`, `FRESH`/`SLICE`/`STALE`) or fabricated statuses.
- **Global Acyclic 7-Module DAG (`REQ-E3-12`):** `.dependency-cruiser.cjs` (`ACTIVE_WAVE = 3`) and `test/boundaries.test.ts` enforce depth-2 public entrypoints (zero reach-ins to `**/lib/**`), zero Tarjan file/directory cycles, `< 1,000` LOC ceiling (`< 400` LOC in `src/git-intel/lib/`), and zero unexempt empty `catch {}` blocks.

## COMMANDS & GATES

```sh
bun run prepublishOnly                            # Full gate: typecheck + lint:boundaries + build + test
bun run test                                      # Unit + integration tests (test/)
bun run typecheck                                 # tsc --noEmit && tsc -p tsconfig.gui.json --noEmit
bun run lint:boundaries                           # Global .dependency-cruiser.cjs (ACTIVE_WAVE = 3)
bun run build                                     # Bundles dist/session-archive.ts & dist/gui-experimental.cjs
node scripts/local-build.mjs list                 # Inspect snapshot manifest inputs and local builds
ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts    # Opt-in read-only smoke drive on live host DBs
```

## RULES

- Commit locally using `atomic-git-commit` only when authorized; never push remotes or mutate GitHub issues without separate explicit approval.
- Never write, `VACUUM`, or create `-shm`/`-wal` sidecars in `~/.local/share/opencode/**`, `~/.gemini/**`, `~/.t3/**`, `~/.local/share/opencode/repos/**`, or sibling `../hivemind-steward-oc-devin-dev`.
- Never read AST-banned private stores (`.claude/projects/*.jsonl`, `state.vscdb`, `.codex/*.sqlite`, `.codex/sessions/*.jsonl`, `userdata/{secrets,clerk}`) or Steward OAuth/credential/auth-state files (`auth-state*`, non-trajectory `accounts/` files).
- Preserve all protected paths (`*-rollback-*`, `.hivemind-extracted/`, `.planning/notes-for-human-used-only/**`, `.planning/human-used-prompting/**`, `session-*.{md,json}`) and local Git safety refs `archive/e2-baseline` (`e00d212`) and `archive/e2-gui-wip` (`1150534`).
- Keep fixture DDL synced to OpenCode `v2.4.4`; schema drift must fail loudly (`SessionPartSchemaDriftError`), never silently.
