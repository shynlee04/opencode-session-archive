---
id: PHASES-INDEX
kind: phases-index
uri: hm://coding-projects/hivemind-substrate/phases/INDEX
title: "Phases Index — Active / As-Built Phases & Archived History"
status: current
updated: 2026-12-06
---

# Phases Index (`hivemind-substrate`)

## Active / As-Built Epic `E3` Phases *(In-Tree)*

| Phase | Slug | Prefix | Status | Notes |
|---|---|---|---|---|
| `E3.1` | [`repo-git-first-core-and-zero-yaml-intel`](./repo-git-first-core-and-zero-yaml-intel/) | `E31` | `engineering_verified` (`uat_failed_redesign_e4`) | Wave 1 core, 16-table WAL store, git-intel, CLI, `.dependency-cruiser.cjs` ratchet. |
| `E3.2` | [`cross-harness-observers-mcp-and-receipts`](./cross-harness-observers-mcp-and-receipts/) | `E32` | `engineering_verified` (`uat_failed_redesign_e4`) | Wave 2 read-only observers, daemon HTTP/MCP/SSE, cache-safe OpenCode surface. |
| `E3.3` | [`desktop-control-center-autosplit-and-cutover`](./desktop-control-center-autosplit-and-cutover/) | `E33` | `engineering_verified` (`uat_failed_redesign_e4`) | Wave 3 Desktop Control Center, Auto-Split, OpenTUI retirement, `PLAN-E33-STAB-01` stabilization. Live UAT findings recorded in [`RF-SUB-11`](../research/RF-SUB-11-live-session-forensics-and-e3-premise-failure.md) triggered the Epic `E4` redesign. |

## Upcoming Epic `E4` Phases *(Not Yet Sliced — Decisions `D-E4-1..D-E4-8` Ratified -> Pre-`E4.4` ONNX Spike & `SPEC-E4-01` -> `/to-tickets`)*

Proposed vertical slices (`E4.1..E4.5`) are outlined in [`PRODUCT-REDESIGN-E4.md`](../architecture/PRODUCT-REDESIGN-E4.md) §7. Phase directories will be created after pre-`E4.4` Bun ONNX spike confirmation, `SPEC-E4-01` authoring, and independent `spec-review`.

## Archived Superseded Phases

All `9` superseded `E1` (`3`) and `E2` (`6`) phase directories are preserved intact under [`.planning/archive/`](../archive/README.md):
- **Epic `E1` (`TWM`, `CSG`, `VSC`):** [`.planning/archive/e1/phases/`](../archive/e1/phases/)
- **Epic `E2` (`CTL0`–`CTL5`, git ref `archive/e2-baseline` `e00d212`):** [`.planning/archive/e2/phases/`](../archive/e2/phases/)
