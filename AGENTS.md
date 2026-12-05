<!-- agents-md: class=root -->
# AGENTS.md

Repo/Git-first, multi-project Trajectory Control Plane and OpenCode Desktop Control Center (`hivemind-substrate`).

> **Current Stage (`2026-12-06`):** Epic `E3` (`SPEC-E3-01`, `UI-SPEC-E3-01`, accepted `ADR-007` & `ADR-008`) is **`approved_ready_for_ticketing`** with all sequencing decisions settled (`decisions.tsv` `#23`). Wave 0 (`E3.0`, commit `9995c7d`) disabled `WorkingSetValve` auto-arming by default, expanded `STEWARD_OWNED_PROVIDERS` to all 7 Steward providers, and pinned `E2` (`17/17` `engineering_verified`, superseded) at `archive/e2-baseline` (`e00d212`) plus pre-E3 GUI/TUI WIP at `archive/e2-gui-wip` (`1150534`). Clean pre-Wave 1 tree: `100` active TS/TSX files (`39,483` LOC) ready for 3-wave cutover (`E3.1`–`E3.3`) into 7 acyclic deep modules (`core`, `store`, `git-intel`, `observers`, `daemon`, `cli`, `surfaces`).

Read [`GLOSSARY.md`](./GLOSSARY.md) (ubiquitous domain terms; never redefine them here), [`STRUCTURE.md`](./STRUCTURE.md) (as-built Wave 1–3 disposition + target 7-module tree), and [`.planning/architecture/CONTROL-PLANE-BLUEPRINT.md`](./.planning/architecture/CONTROL-PLANE-BLUEPRINT.md) (seams, DDL, IPC/MCP contracts, and `.dependency-cruiser.cjs` 3-Wave Ratchet activating in `E3.1` via `setup-ts-deep-modules`) before editing or renaming anything.

## Agent skills

- **Issue tracker:** Local ticket files under `.planning/phases/<slug>/tickets/` (`github_issue: null` until remote/labels authorized). See [`docs/agents/issue-tracker.md`](./docs/agents/issue-tracker.md).
- **Labels:** `ticket` + `phase:<slug>`; no separate triage label vocabulary. See [`docs/agents/triage-labels.md`](./docs/agents/triage-labels.md).
- **Domain docs:** Single context (`E3`); root `GLOSSARY.md` (5 clusters), `STRUCTURE.md`, `.planning/SPEC.md`, `.planning/UI-SPEC.md`, `.planning/architecture/`, and `.planning/decisions.tsv` (`#1..23`). See [`docs/agents/domain.md`](./docs/agents/domain.md).
- **Artifacts:** `.planning/` root (`PROJECT.md`, `ROADMAP.md`, `STATE.md`), active `E3` prefixes `E31`–`E33` (`CTL0`–`CTL5` & `TWM`/`CSG`/`VSC` superseded). See [`docs/agents/artifacts.md`](./docs/agents/artifacts.md).
- **Harness & agents:** Antigravity `.agents/{rules,skills}.json`, `opencode.json` parent inheritance + 17 references, verified `2.4.4`/`1.4.5`/`5.9.3` stack bundles, and 5-role `inherit` routing. See [`docs/agents/harness-and-agents.md`](./docs/agents/harness-and-agents.md).

## WHERE TO LOOK

| Area / Intent | As-Built Location | E3 Wave Disposition & Notes |
|---|---|---|
| Server entry & shared ACP seam | `index.ts`, `packages/acp-contract/` | `KEEP` — zero-dep ACP/Steward seam (`5` files); `index.ts` cuts over in `E3.2` |
| Multi-project daemon & adapters | `src/daemon/`, `src/daemon/adapters/` | `MIGRATE/SPLIT` (`E3.2`) — see [`src/daemon/AGENTS.md`](./src/daemon/AGENTS.md) |
| CLI entry & renderers | `src/cli.ts`, `src/cli-renderers.ts` | `MIGRATE/SPLIT` (`E3.1`–`E3.2`) — replaced by `hivemind` CLI module |
| Legacy L0–L4 & OpenCode backend | `src/archive/`, `src/changes/`, `src/spine/`, `src/registry/`, `src/governance/`, `src/kb/`, `src/opencode/`, `src/plugin.ts` | `FREEZE -> DELETE W2` — salvage SHA-256 attribution, UTF-16BE `kv`, ACP Registry, closeout gate, error normalizer, then delete in `E3.2` |
| Legacy structural graph (L1) | `src/honeycomb/` | `FREEZE -> DELETE W2` — see [`src/honeycomb/AGENTS.md`](./src/honeycomb/AGENTS.md) |
| Legacy valve, continuity & recall | `src/viewports/` | `FREEZE -> DELETE W2` — see [`src/viewports/AGENTS.md`](./src/viewports/AGENTS.md) |
| Legacy TUI, Control & RPC | `src/control/`, `src/rpc.ts`, `tui.tsx`, `src/tui/` | `FREEZE -> DELETE W3` — replaced by E3 Desktop Control Center in `E3.3` (`12` tracked OpenTUI files / `3,102` LOC retired; pre-E3 GUI WIP archived at `archive/e2-gui-wip` `1150534`) |
| Historical Wave 2 spikes | `prototype/human-cockpit/`, `prototype/agent-intel-daemon/` | Leaf guides in [`prototype/human-cockpit/AGENTS.md`](./prototype/human-cockpit/AGENTS.md) and [`prototype/agent-intel-daemon/AGENTS.md`](./prototype/agent-intel-daemon/AGENTS.md) |
| Build, snapshot, installer & gates | `scripts/build.ts`, `scripts/local-build.mjs`, `bin/install.mjs`, `test/boundaries.test.ts` | Cut over in `E3.2`–`E3.3` (`dist/session-archive.ts`, `dist/gui-experimental.cjs`, `hivemind` binary) |

*(Target E3 depth-2 tree — `core`, `store`, `git-intel`, `observers`, `daemon`, `cli`, `surfaces` with private `lib/` — is specified in [`STRUCTURE.md`](./STRUCTURE.md) and [`.planning/architecture/CONTROL-PLANE-BLUEPRINT.md`](./.planning/architecture/CONTROL-PLANE-BLUEPRINT.md).)*

## ARCHITECTURE & HOST CONTRACTS

- **Out-of-Repo Storage & Passive Git Custody (`ADR-007`, `D1`):** Default state lives strictly at `~/.hivemind/` (`control-plane.sqlite` with `16` relational tables + `hivemind_fts`, single-writer WAL `BEGIN IMMEDIATE`, atomic temp-file-and-rename markdown views, `0600` `daemon.lock`/`daemon.json`/`token`). Watch `.git/` passively; never mutate `core.hooksPath` or write repo files unless `--portable` is opted in (mandatory fail-closed secret/PII scrubbing).
- **KV-Prefix-Cache Protection & Wave 0 Truth (`REQ-E3-08`):** Never mutate `event.messages` or `event.system[0]` mid-session (`WorkingSetValve` auto-arming disabled at `9995c7d`, retiring in `E3.2`). Skip all 7 Steward providers, push cache-safe Hop-0 asynchronously via `ctx.session.instructions.entry.put` on transitions, and yield `compaction` when `event.result !== undefined`. Serve 4 universal tools (`hivemind_orient`, `hivemind_traverse`, `hivemind_impact`, `hivemind_record`) over loopback `127.0.0.1` HTTP MCP (strict `Host` `403`, `timingSafeEqual` Bearer auth, zero wildcard CORS, `fetch`-based Bearer SSE) and `hivemind mcp-stdio`.
- **Adaptive Read-Only Opener & Bounded Host Observation (`ADR-007`, `D3`):** Open external SQLite DBs (`opencode.db`, authorized `~/.gemini/{antigravity,antigravity-cli,antigravity-acp}/` DBs, bounded Steward `accounts/*/*/antigravity-acp/` allowlist, T3 `statev2.sqlite`) exclusively through the `Adaptive Read-Only Opener` (`pathToFileURL` immutable fallback, zero `-shm`/`-wal` creation). Keep `ADR-005` Hybrid ACP Registry (`quarantine.json`, 3-state integrity, client-resolved `RegistryHarnessId`) intact.
- **Desktop Control Center & Electron IPC Bridge (`ADR-008`, `D4`/`D6`):** `./gui-experimental` (`dist/gui-experimental.cjs`, dedicated `tsconfig.gui.json` in `E3.3`) pairs `main(ctx)` `Ipc.define({ id: "hivemind-substrate.daemon" })` with synchronous `setup(ctx)` (`TitlebarItem`, `Slot["window.bottom"]`, `ctx.dialogs.open`, 3-tab `Panel(region: "side")`, Steward-aware `ComposerPill` with 4-signal `Auto-Split`). Browser-safe `core` and GUI renderer code never import `bun:sqlite` or `@opentui/*` and never leak mechanical telemetry (`PageRank`, `[GOD FILE]`, `AST estimate`, `FRESH`/`SLICE`/`STALE`) or fabricated statuses.
- **3-Wave Deep-Module Ratchet (`REQ-E3-12`):** `E3.1` introduces `.dependency-cruiser.cjs` (`bun run lint:boundaries`) alongside migrated `test/boundaries.test.ts` AST gates to freeze legacy E2 dirs, enforce `< 1,000` LOC per file, block reach-ins to private `lib/`, and lock the acyclic 7-module DAG before Wave 2/3 deletions remove the ratchet.

## COMMANDS & GATES

```sh
bun test                                          # Unit, integration & historical Wave 2 spike suites
bun run test                                      # Unit + integration tests (test/)
bun run typecheck                                 # TypeScript 5.9.3 strict gate (tsc --noEmit)
tsc -p tsconfig.gui.json --noEmit                 # Desktop GUI Solid-DOM typecheck (Wave 3)
bun run lint:boundaries                           # .dependency-cruiser.cjs 3-Wave Ratchet (Wave 1+)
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
