<!-- agents-md: class=root -->
# AGENTS.md

Cross-agent-harness, four-layer context-management and trajectory orchestration control plane (`hivemind-substrate`).

> **Current Stage (`2026-12-04`):** Stack aligned to `@opencode/{client,plugin,theme}@2.4.4`, `@opentui/{core,solid}@0.9.12`, `solid-js@1.9.17`, `bun@1.4.5` (`bun-types@1.4.5`), and `typescript@5.9.3`. All **17 / 17** Epic `E2` tickets (`CTL0-01..CTL5-03` across `E2.0..E2.5`) are **`ENGINEERING_VERIFIED` · `UAT_PENDING`** (`363 pass, 1 skip, 0 fail`, `0` legacy monoliths remaining; awaiting human owner UAT across `.planning/phases/*/UAT.md`).

Read [`GLOSSARY.md`](./GLOSSARY.md) (ubiquitous domain terms; never redefine them here) and [`STRUCTURE.md`](./STRUCTURE.md) (completed `E2` deep-module map) before naming or restructuring anything.

## Agent skills

- **Issue tracker:** Local ticket files under `.planning/phases/<slug>/tickets/` (`github_issue: null` until remote/labels authorized). See [`docs/agents/issue-tracker.md`](./docs/agents/issue-tracker.md).
- **Labels:** `ticket` + `phase:<slug>`; no separate triage label vocabulary. See [`docs/agents/triage-labels.md`](./docs/agents/triage-labels.md).
- **Domain docs:** Single context; `GLOSSARY.md`, `STRUCTURE.md`, `.planning/SPEC.md`, `.planning/architecture/`, and `.planning/decisions.tsv`. See [`docs/agents/domain.md`](./docs/agents/domain.md).
- **Artifacts:** `.planning/` root (`PROJECT.md`, `ROADMAP.md`, `STATE.md`), `E2` prefixes `CTL0`–`CTL5` (`TWM`/`CSG`/`VSC` superseded per `DEC-06`). See [`docs/agents/artifacts.md`](./docs/agents/artifacts.md).
- **Harness & agents:** Antigravity `.agents/{rules,skills}.json`, `opencode.json` parent inheritance + 17 references, refreshed local `2.4.4`/`0.9.12` stack skills, and 5-role `inherit` routing. See [`docs/agents/harness-and-agents.md`](./docs/agents/harness-and-agents.md).

## WHERE TO LOOK

| Area / Intent | Location | Notes |
|---|---|---|
| Package server entry & thin plugin | `index.ts`, `src/plugin.ts`, `src/opencode/` | `@opencode/plugin@2.4.4` Promise seam; 6 `codemode` tools (`substrate.*`); type-only `@opencode/*` |
| Human Cockpit TUI & control plane | `tui.tsx`, `src/rpc.ts`, `src/tui/`, `src/control/` | `@opentui/solid@0.9.12` 4-tab Cockpit, NL router, `< 1,200`-tok `HandoffPacket`; zero `bun:sqlite` |
| CLI & live change-set trace | `src/cli.ts`, `src/cli-renderers.ts`, `src/changes/` | Project-agnostic git + host-ledger SHA-256 attribution, 2-call trace, `daemon {start,stop,status}` |
| L4 host spine & archive primitives | `src/spine/`, `src/archive/` | Read-only `session_part` + UTF-16BE Steward `kv` ingestion, delegation extractor, blob sink |
| L1 structural graph & `intel.*` | `src/honeycomb/` | Subsystem guide in [`src/honeycomb/AGENTS.md`](./src/honeycomb/AGENTS.md) |
| Valve, continuity & 3-way RRF recall | `src/viewports/` | Subsystem guide in [`src/viewports/AGENTS.md`](./src/viewports/AGENTS.md) |
| L2 governance, L3 KB & ACP registry | `src/governance/`, `src/kb/`, `src/registry/`, `packages/acp-contract/` | `GovernanceReadiness`, `hm://` graph, closeout gate, `kb_error_pattern`, pin-drift, ACP Registry |
| Single-writer daemon & Tier-2 adapters | `src/daemon/`, `src/daemon/adapters/` | Subsystem guide in [`src/daemon/AGENTS.md`](./src/daemon/AGENTS.md) |
| Wave 2 evidential spikes | `prototype/human-cockpit/`, `prototype/agent-intel-daemon/` | Leaf guides in [`prototype/human-cockpit/AGENTS.md`](./prototype/human-cockpit/AGENTS.md) and [`prototype/agent-intel-daemon/AGENTS.md`](./prototype/agent-intel-daemon/AGENTS.md) |
| Build, snapshot & installer | `scripts/build.ts`, `scripts/local-build.mjs`, `bin/install.mjs` | Zero non-builtin / zero daemon / zero native imports in `dist/session-archive.ts` |

## ARCHITECTURE & HOST CONTRACTS

- **Dual-Persona Split (`ADR-006`):** Human UI (`1:Agents`, `2:Timeline`, `3:Actions`, `4:Harnesses`) forbids PageRank, AST outlines, `[GOD FILE]`, `AST estimate`, and `FRESH`/`SLICE`/`STALE`; structural intelligence routes exclusively to agent tools (`substrate.intel`).
- **OpenCode `v2.4.4` Host Contracts:** Read `opencode.db` (`session_part` ordered by `ordinal`, typed UTF-16BE Steward `kv`) strictly `{ readonly: true }`. Use `ctx.event.subscribe({ types: ["session.status", "session.idle"] })` `AsyncIterable`. Keep `ctx.session.hook("context")` synchronous (`< 2 ms`, `0` I/O), skip Steward-owned providers (`devin-native`, `antigravity-native`, `devin`, `antigravity`), never mutate `event.system[0]` mid-turn, push async onboarding via `ctx.session.instructions.entry.put({ sessionID, key, value })` on transitions, and yield `compaction` when `event.result !== undefined`.
- **Single-Writer WAL & Archive Locality:** `.session-archive/` lives at `<canonicalRoot>/.session-archive/` (never inside `.opencode/`). All read queries open `index.sqlite` `{ readonly: true }` with zero sync-on-read; writes serialize via `BEGIN IMMEDIATE` + `.writer.lock` (heartbeat-protected in `src/daemon/effect-worker.ts`).
- **Deep Modules & Forbidden-Store Guard (`REQ-CTL-04`, `REQ-CTL-11`):** `LEGACY_MONOLITH_ALLOWLIST = {}` (`0` files `>= 1,000` LOC; new modules `< 600` LOC). AST guards in `test/boundaries.test.ts` ban reads of `UNKNOWN / UNVERIFIED` private stores (`.claude/projects/*.jsonl`, `state.vscdb`, `.codex/*.sqlite`, `.codex/sessions/*.jsonl`, `userdata/{secrets,clerk}`) and lock T3 Code `statev2.sqlite` strictly `{ readonly: true }`.

## COMMANDS & GATES

```sh
bun test                                          # Full unit, integration & Wave 2 prototype suites
bun run test                                      # Unit + integration tests (test/)
bun run test:prototypes                           # Wave 2 Human Cockpit & Agent Intel spikes
bun run typecheck                                 # TypeScript 5.9.3 strict gate (tsc --noEmit)
bun run build                                     # Bundles src/plugin.ts -> dist/session-archive.ts
node scripts/local-build.mjs list                 # Inspect manifest inputs and snapshot builds
ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts    # Opt-in read-only smoke drive on live host DB
```

## RULES

- Commit locally using `atomic-git-commit` only when authorized; never push remotes or mutate GitHub issues without separate explicit approval.
- Never write to `~/.local/share/opencode/opencode.db`, `~/.local/share/opencode/snapshot/`, `~/.t3/userdata/statev2.sqlite`, `~/.local/share/opencode/repos/**`, or `../hivemind-steward-oc-devin-dev`.
- Keep fixture DDL synced to OpenCode `v2.4.4`; schema drift must fail loudly (`SessionPartSchemaDriftError`), never silently.
