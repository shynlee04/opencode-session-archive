# hivemind-substrate

Cross-agent-harness, four-layer context-management and trajectory orchestration control plane for OpenCode V2 and peer AI coding harnesses.

## Overview

`hivemind-substrate` separates human operator coordination from agent-only code and memory intelligence (`Epic E2`, authoritative specification at [`.planning/SPEC.md`](./.planning/SPEC.md) `SPEC-CTL-01`):

- **Human Coordination Cockpit (`1:Agents`, `2:Timeline`, `3:Actions`, `4:Harnesses`):** Plain-English view of active agents/subagents in charge, honest verified vs. claimed outcomes, one-keystroke permission approvals and impacted-test controls, natural-language steering, `< 1,200`-token cross-harness handoffs (`transplantedForeignSessionId: false`), and an ACP Registry harness catalog (`quarantine.json` merged, 3-state `ArtifactIntegrityVerdict`).
- **Agent & Subagent Expert Tooling (`L1–L4`):** `< 2 ms` Steward-safe `context` hooks, cache-prefix-safe async `instructions.entry.put` onboarding (`<= 600` tok), bounded `substrate.{intel,trace,recall,resolve,valve,gov}` tools (`codemode: true`), `<= 180`-tok `execute.after` JIT read footers, live SHA-256 `src/changes/` attribution, tamper-evident closeout gates, and 3-way RRF hybrid recall (`k = 60`).
- **Hybrid Form Factor (`FF3` Phased Path A):** Thin zero-native-addon OpenCode plugin (`E2.0..E2.4`) backed by single-writer WAL SQLite outbox extraction into `substrate-daemon` (`E2.5`) for native addons (`sqlite-vec`, `web-tree-sitter`, `@ast-grep/napi`) and Tier-2 harnesses (Claude Code, Codex, Cursor, T3 Code).

## Verified Stack Requirements

- **Runtime:** Bun `1.4.5+` (`bun:sqlite`)
- **OpenCode V2 Host:** `@opencode/{plugin,client,theme}@2.4.4` (`peerDependencies: >=2.4.0 <3`)
- **OpenTUI Solid Surface:** `@opentui/{core,solid}@0.9.12`, `solid-js@1.9.17` (`peerDependencies: >=0.9.0`)
- **Typecheck:** `typescript@5.9.3`, `bun-types@1.4.5`
- **Host Store Boundary:** `~/.local/share/opencode/opencode.db` (`session_part`, `session_v2`, `kv`) and `~/.t3/userdata/statev2.sqlite` are strictly opened `{ readonly: true }`. Archive outputs live at `<canonicalRoot>/.session-archive/` (never inside `.opencode/`).

## Install

```sh
npx hivemind-substrate                 # wire ./opencode.json (project scope)
npx hivemind-substrate --project <dir> # wire <dir>/opencode.json
npx hivemind-substrate --global        # wire ~/.config/opencode/opencode.json
npx hivemind-substrate --check         # report status, no writes
```

## Development & Verification Commands

```sh
bun test                                          # Run test/ + Wave 2 prototypes
bun run test                                      # Run unit & integration suite (test/)
bun run test:prototypes                           # Run Wave 2 Human Cockpit & Agent Intel spikes
bun run typecheck                                 # TypeScript 5.9.3 strict gate (tsc --noEmit)
bun run build                                     # Bundle server plugin -> dist/session-archive.ts
node scripts/local-build.mjs build                # Stage immutable content-addressed snapshot
ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts    # Opt-in read-only drive against live host opencode.db
```

## Architecture & Governance Documents

- Authoritative Specification: [`.planning/SPEC.md`](./.planning/SPEC.md) (`SPEC-CTL-01`, `REQ-CTL-01..11`)
- Control-Plane Blueprint: [`.planning/architecture/CONTROL-PLANE-BLUEPRINT.md`](./.planning/architecture/CONTROL-PLANE-BLUEPRINT.md)
- Architectural Decisions: [`.planning/architecture/ADR-004..006`](./.planning/architecture/ADR-004-hybrid-daemon-and-steward-coplugin-boundary.md) and [`.planning/decisions.tsv`](./.planning/decisions.tsv)
- Domain Glossary & Structure: [`GLOSSARY.md`](./GLOSSARY.md) · [`STRUCTURE.md`](./STRUCTURE.md)
- Roadmap, Tickets & State: [`.planning/ROADMAP.md`](./.planning/ROADMAP.md) · [`.planning/STATE.md`](./.planning/STATE.md)
