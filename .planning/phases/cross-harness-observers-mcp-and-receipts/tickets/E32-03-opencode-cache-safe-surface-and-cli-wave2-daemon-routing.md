---
kind: ticket
id: E32-03
uri: hm://coding-projects/hivemind-substrate/tickets/E32-03
phase: cross-harness-observers-mcp-and-receipts
title: "src/surfaces/opencode.ts Cache-Safe Plugin + src/cli/ Wave 2 Commands (mcp-stdio, daemon, hook, setup) & Daemon-Client Routing"
status: engineering_verified
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [VS-3]
requirements: [REQ-E3-08, REQ-E3-09, REQ-E3-12]
spec_requirements: [REQ-E3-08, REQ-E3-09, REQ-E3-12]
adr_anchors: [ADR-004, ADR-007, ADR-008]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: [E31-05, E32-02]
write_lease: [src/surfaces/opencode.ts, src/surfaces/lib/opencode/hooks.ts, src/surfaces/lib/opencode/orientation.ts, src/cli/index.ts, src/cli/lib/commands-daemon.ts, src/cli/lib/mcp-stdio.ts, src/cli/lib/setup.ts, test/opencode-surface.test.ts]
file_surface: [src/surfaces/opencode.ts, src/surfaces/lib/opencode/hooks.ts, src/surfaces/lib/opencode/orientation.ts, src/cli/index.ts, src/cli/lib/commands-daemon.ts, src/cli/lib/mcp-stdio.ts, src/cli/lib/setup.ts, test/opencode-surface.test.ts]
code_anchors: [src/surfaces/opencode.ts, src/surfaces/lib/opencode/hooks.ts, src/surfaces/lib/opencode/orientation.ts, src/cli/index.ts, src/cli/lib/commands-daemon.ts, src/cli/lib/mcp-stdio.ts, src/cli/lib/setup.ts]
test_anchors: [test/opencode-surface.test.ts]
proves: "bun test test/opencode-surface.test.ts && bun run typecheck"
validation_grep: "STEWARD_OWNED_PROVIDERS|shouldYieldCompaction|instructions.entry.put|mcp-stdio|daemon.lock @ src/surfaces/opencode.ts src/surfaces/lib/opencode/ src/cli/ test/opencode-surface.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW-E3.md, .planning/research/RF-SUB-10-e3-architecture-remediation-and-patterns.md]
tdd: true
github_issue: null
---

# E32-03: `src/surfaces/opencode.ts` Cache-Safe Plugin + `src/cli/` Wave 2 Commands (`mcp-stdio`, `daemon`, `hook`, `setup`) & Daemon-Client Routing

## Requirements / user outcome

- **Requirements:** `REQ-E3-08`, `REQ-E3-09`, `REQ-E3-12` · **Slices:** `VS-3` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-004`, `ADR-007`, `ADR-008`
- **Outcome:** Build the thin KV-prefix-cache-safe OpenCode plugin (`src/surfaces/opencode.ts` + `src/surfaces/lib/opencode/`, importing only `src/core/index.ts`, `src/daemon/client.ts`, and `import type @opencode/*` — zero `event.messages`/`event.system[0]` mutations, skipping all 7 `STEWARD_OWNED_PROVIDERS`, yielding compaction on `event.result !== undefined`, delivering bounded Hop-0 via async `ctx.session.instructions.entry.put`), and extend `src/cli/` with Wave 2 commands (`mcp-stdio`, `daemon {start,stop,status}`, `hook <claude|cursor|codex>`, `setup [--global | --project <dir>] [--check]`) plus live-daemon routing through `src/daemon/client.ts` and safe `daemon.lock` quiesce/restart on `hivemind rebuild`.

## Scope / non-goals

- **Included:**
  - `src/surfaces/opencode.ts` and `src/surfaces/lib/opencode/{hooks,orientation}.ts`.
  - `src/cli/index.ts` (add `mcp-stdio`, `daemon`, `hook`, `setup`; route `init`/`ingest-map`/`record`/`run`/`orient`/`traverse`/`impact` through `src/daemon/client.ts` when daemon is live; quiesce/checkpoint/restart active daemon via `daemon.lock` during `rebuild`), `src/cli/lib/{commands-daemon,mcp-stdio}.ts`, `src/cli/lib/setup.ts` (standalone harness MCP/hook config merges with `.bak` pre-write backups and fail-closed JSON/TOML/hooks merging).
  - `test/opencode-surface.test.ts` (all `setup` tests isolated to temp `HOME`/`--project`, never touching real `~/`).
- **Excluded (non-goals):**
  - Modifying real `~/`, `/Users/MAC/Documents/coding-projects/opencode.json`, `~/.config/opencode/opencode.json`, or sibling `../hivemind-steward-oc-devin-dev`.
  - Cutting over `index.ts` / `scripts/build.ts` or deleting legacy backend directories (deferred to `E32-04`).

## Blocked by

- `E31-05`, `E32-02`

## Owner / write set

- **Owner role:** `executor` (`tdd` red -> green -> refactor)
- **Write lease:** `src/surfaces/opencode.ts`, `src/surfaces/lib/opencode/{hooks,orientation}.ts`, `src/cli/index.ts`, `src/cli/lib/{commands-daemon,mcp-stdio,setup}.ts`, `test/opencode-surface.test.ts`
- **Shared-write serialization:** Updates `src/cli/index.ts` and `src/cli/lib/setup.ts` after `E31-05`, and establishes `src/surfaces/opencode.ts` before `E32-04` cutover.

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/opencode-surface.test.ts && bun run typecheck`
- **Failing direction (RED):** Fails if `src/surfaces/opencode.ts` mutates `event.messages` or `event.system[0]`; if any of the 7 `STEWARD_OWNED_PROVIDERS` is not skipped; if `shouldYieldCompaction` does not yield when `event.result !== undefined`; if `hivemind mcp-stdio` emits `"type"` on `claude-agent-acp` stdio entries or fails to auto-start stopped daemon; if CLI writes bypass a live daemon without emitting SSE or `hivemind rebuild` replaces SQLite while an active daemon holds it open; if `hivemind setup` corrupts TOML/hooks/JSON or touches real `~/` in unit tests; or if `src/surfaces/opencode.ts` imports `bun:sqlite` or `src/daemon/index.ts`.
- [x] `REQ-E3-08`: `src/surfaces/opencode.ts` + `lib/opencode/` imports only `src/core/index.ts`, `src/daemon/client.ts`, and `import type` `@opencode/*`; never mutates `event.messages` or `event.system[0]`; skips all 7 `STEWARD_OWNED_PROVIDERS`; yields compaction on `event.result !== undefined`; publishes bounded Hop-0 (`<= 300` tok) via async `ctx.session.instructions.entry.put` on task transitions.
- [x] `REQ-E3-08` / `REQ-E3-09`: `hivemind mcp-stdio` auto-starts a stopped daemon and omits `"type"` on `claude-agent-acp` stdio entries; `hivemind daemon {start,stop,status}` and `hivemind hook <claude|cursor|codex>` operate cleanly; `hivemind setup` creates `.bak` backups and merges JSON/TOML/hooks idempotently in isolated temp dirs.
- [x] `REQ-E3-08` / `REQ-E3-12`: Live-daemon CLI write/query commands route via `src/daemon/client.ts` (preserving single-writer WAL and emitting SSE) and `hivemind rebuild` cleanly quiesces/restarts a live daemon via `daemon.lock`.
- [x] Verification: `bun test test/opencode-surface.test.ts && bun run typecheck` passes with 0 errors.

## Runtime / UAT

- **Real journey:** OpenCode sessions receive KV-cache-safe Hop-0 orientation while CLI, stdio MCP, and standalone harness configs share one live daemon without WAL contention.
- **Gate status:** `engineering_verified` (`bun test test/opencode-surface.test.ts test/cli-wave1.test.ts test/daemon-e3.test.ts` -> 18 pass / 0 fail / 434 expect(); `bun run typecheck` -> exit 0; `bun run lint:boundaries` -> 0 violations across 223 modules).
