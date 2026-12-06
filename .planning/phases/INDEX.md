---
id: PHASES-INDEX
kind: phases-index
uri: hm://coding-projects/hivemind-substrate/phases/INDEX
title: "Phases Index — Epic E4 Active Frontier, E3 As-Built Baseline & Archived History"
status: current
updated: 2026-12-07
---

# Phases Index (`hivemind-substrate`)

## Active Epic `E4` Phases *(Approved `SPEC-E4-01` & `UI-SPEC-E4-01` — `engineering_verified` / `uat_pending`)*

| Phase | Slug | Prefix | Tickets | Status | Notes |
|---|---|---|---|---|---|
| `E4.1` | [`observers-sqlite-hygiene-and-passive-receipts`](./observers-sqlite-hygiene-and-passive-receipts/TICKET-INDEX.md) | `E41` | `E41-01..E41-04` | `engineering_verified` | 5-timestamp liveness, 1:1 mirror collapse, `auto_vacuum=INCREMENTAL` + bounded FTS5, unified noise rules, zero `eager:true`/`alwaysLoad`, layering-clean passive multi-lane receipts & `LearnedPattern`. |
| `E4.2` | [`code-atlas-living-artifacts-and-ecosystem-ddl`](./code-atlas-living-artifacts-and-ecosystem-ddl/TICKET-INDEX.md) | `E42` | `E42-01..E42-04` | `engineering_verified` | Engine A Git-blob-SHA Code Atlas, Two-Tier `ModuleBoundary`, 9-family `LivingArtifact`, `user_version < 4` cutover (`25`-object DDL incl. `vectors.sqlite` DDL), `CONTROL-PLANE-BLUEPRINT.md` + `test/boundaries.test.ts` migration, staged `doctor --ecosystem --strict` (`J1`). |
| `E4.3` | [`nested-loops-staleness-autosplit-and-handoff`](./nested-loops-staleness-autosplit-and-handoff/TICKET-INDEX.md) | `E43` | `E43-01..E43-05` | `engineering_verified` | Engine B nested `WorkflowLoop`s, `TurnAnchor`/`TaskDispatch`, ambiguity-safe `<project>/<ws>/<stage>#<seq>`, 6-factor staleness/conflict, `/atomic-git-commit` trailers, 6-signal Auto-Split, raw-Markdown `HandoffBundle` (`J2`, `J3`-backend). |
| `E4.4` | [`vector-memory-palace-warmup-mcp-and-skills`](./vector-memory-palace-warmup-mcp-and-skills/TICKET-INDEX.md) | `E44` | `E44-01..E44-04` | `engineering_verified` | `vectors.sqlite` `Int8Array` scan, `LocalEmbedder` (`onnxruntime-node` CPU + `@huggingface/tokenizers`), dual `Tunnel`s, 4-signal RRF (`theta_vec=0.25`), Dual Main/Subagent Warm-Up, 4-tool MCP (`ctx.mcp.transform`), 4 `.agents/skills/**` skills (`J4`). |
| `E4.5` | [`workstream-desktop-gui-packaging-and-docs`](./workstream-desktop-gui-packaging-and-docs/TICKET-INDEX.md) | `E45` | `E45-01..E45-03` | `engineering_verified` | 2-tab Workstream/Loop/Artifact Desktop mirror (`1:Workstreams`, `2:Setup & Harnesses`), `DaemonIpc` extensions, `busy`+toasts, filtered `PromptInput.FileAttachment[]`, Node/Bun CLI launcher, Diátaxis docs (`J3`-GUI). |

## Superseded Epic `E3` Phases *(As-Built Baseline at `73292a4`)*

| Phase | Slug | Prefix | Status | Notes |
|---|---|---|---|---|
| `E3.1` | [`repo-git-first-core-and-zero-yaml-intel`](./repo-git-first-core-and-zero-yaml-intel/) | `E31` | `engineering_verified` (`uat_failed_redesign_e4`) | Wave 1 core, 16-table WAL store, git-intel, CLI, `.dependency-cruiser.cjs` ratchet. |
| `E3.2` | [`cross-harness-observers-mcp-and-receipts`](./cross-harness-observers-mcp-and-receipts/) | `E32` | `engineering_verified` (`uat_failed_redesign_e4`) | Wave 2 read-only observers, daemon HTTP/MCP/SSE, cache-safe OpenCode surface. |
| `E3.3` | [`desktop-control-center-autosplit-and-cutover`](./desktop-control-center-autosplit-and-cutover/) | `E33` | `engineering_verified` (`uat_failed_redesign_e4`) | Wave 3 Desktop Control Center, Auto-Split, OpenTUI retirement, `PLAN-E33-STAB-01` stabilization. Live UAT findings recorded in [`RF-SUB-11`](../research/RF-SUB-11-live-session-forensics-and-e3-premise-failure.md) triggered the Epic `E4` redesign. |

## Archived Superseded Phases

All `9` superseded `E1` (`3`) and `E2` (`6`) phase directories are preserved intact under [`.planning/archive/`](../archive/README.md):
- **Epic `E1` (`TWM`, `CSG`, `VSC`):** [`.planning/archive/e1/phases/`](../archive/e1/phases/)
- **Epic `E2` (`CTL0`–`CTL5`, git ref `archive/e2-baseline` `e00d212`):** [`.planning/archive/e2/phases/`](../archive/e2/phases/)
