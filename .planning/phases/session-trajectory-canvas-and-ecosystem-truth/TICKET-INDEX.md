---
id: TICKET-INDEX-E46
kind: ticket-index
uri: hm://coding-projects/hivemind-substrate/phases/session-trajectory-canvas-and-ecosystem-truth/TICKET-INDEX
title: "Ticket Index: Phase E4.6 — session-trajectory-canvas-and-ecosystem-truth"
status: engineering_verified
uat_status: uat_pending
phase: session-trajectory-canvas-and-ecosystem-truth
date: 2026-12-07
---

# Ticket Index: Phase E4.6 — `session-trajectory-canvas-and-ecosystem-truth`

- **Specs:** [`.planning/SPEC.md`](../../SPEC.md) (`SPEC-E4-01` Rev 2, `approved`: `REQ-E4-13`, `REQ-E4-14`, `REQ-E4-11`, `REQ-E4-12`, `J5`, `S15..S20`), [`.planning/UI-SPEC.md`](../../UI-SPEC.md) (`UI-SPEC-E4-01` Rev 2, `approved`)
- **Review & Evidence:** [`SPEC-REVIEW-E4-REV2.md`](../../reviews/SPEC-REVIEW-E4-REV2.md) (Pass #2 **`PASS`**), [`RF-SUB-13`](../../research/RF-SUB-13-pure-code-adversarial-and-live-stress-audit.md)
- **ADRs:** [`ADR-014`](../../architecture/ADR-014-session-bound-trajectory-canvas-mention-and-ecosystem-truth.md) (`accepted`), amending [`ADR-011`](../../architecture/ADR-011-stage-boundary-auto-split-durable-handoff-bundles-and-workstream-gui.md), [`ADR-012`](../../architecture/ADR-012-living-artifact-skills-nested-loops-and-ecosystem-laws.md), and [`ADR-013`](../../architecture/ADR-013-local-vector-memory-palace-warmup-and-minimal-mcp-surface.md) while preserving [`ADR-004`](../../architecture/ADR-004-hybrid-daemon-and-steward-coplugin-boundary.md), [`ADR-005`](../../architecture/ADR-005-acp-registry-hybrid-and-tiered-harness-rollout.md), [`ADR-007`](../../architecture/ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md), and [`ADR-008`](../../architecture/ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md)

## Dependency Graph & Frontier

```mermaid
graph TD
  E4601["E46-01: Core Trajectory Domain, Sanitize/Artifact/Closeout/AutoSplit Truth, Git-Intel Fixes, ACP Spellings & Dead-Code Deletion (REQ-E4-12, REQ-E4-13, REQ-E4-14)"]
  E4602["E46-02: Store Session Trajectory/Canvas Queries, idx_commit_batch_project_time, Latest-Per-Scope Staleness, +embed_model=? Vector Isolation, Batched Lookup & View Fixes (REQ-E4-12, REQ-E4-13, REQ-E4-14)"]
  E4603["E46-03: Observers Quote-Aware Receipts, Root & Child turn_anchor I/O, Clean DO NOT RE-PROPOSE, Antigravity/T3 6h Ceiling & Tail-1MB Read, Dead-Code Deletion (REQ-E4-12, REQ-E4-13, REQ-E4-14)"]
  E4604["E46-04: Daemon Trajectory/Canvas/Prefetch Routes, Poller Hygiene, fallback:local-dense-384 & Batched Search (<50ms), Unified record-ops/MCP Parity, Hooks/CLI/Install & Plain-NL Skills (REQ-E4-11, REQ-E4-12, REQ-E4-13, REQ-E4-14)"]
  E4605["E46-05: 3-Tab Session-Bound Desktop GUI (1:Trajectory, 2:Map, 3:Setup), Retire hub-tab & 3 Obsolete IPC Methods (13 Live), @ Mention Chips, ComposerPill, Launcher, adr014 Boundaries & J5/S15..S20 Gate (REQ-E4-11, REQ-E4-12, REQ-E4-13, REQ-E4-14)"]
  E4601 --> E4602
  E4601 --> E4603
  E4602 --> E4604
  E4603 --> E4604
  E4604 --> E4605
```

- **Parallel Execution Frontier:** `E46-02` (`src/store/**`, `test/store.test.ts`) and `E46-03` (`src/observers/**`, `test/observers.test.ts`, `test/tier2-adapters.test.ts`) have **strictly disjoint `write_lease`s** and run **in parallel** immediately after `E46-01` passes its automated gate.
- **LOC Ceiling Headroom Guard (`< 1,000` LOC global; `< 400` LOC in `src/git-intel/lib/`):** All planned extractions landed (`commit-module-map.ts`, `living-artifact-helpers.ts`, `queries-trajectory*.ts`, `safe-read.ts`, `opencode-subagent-io.ts`, `rejection-filter.ts`, `antigravity-protobuf-tail.ts`, `tier2-{turns,bundle}.ts`, `poller-{hygiene,tier2}.ts`, `local-dense-embedder.ts`, `memory-chunks.ts`, `handoff-stage.ts`, `impact-helper.ts`, `mcp-traverse.ts`, `repo-resolution.ts`, `tunnels-noise.ts`, `commands-{doctor,search}.ts`, `codex-toml.ts`, `panel-body.tsx`, `trajectory-mappers.ts`, `blank-session-view.tsx`); at `HEAD 41a0ed2`, all `149` active TS/TSX files stay `< 1,000` LOC and all `src/git-intel/lib/*.ts` stay `< 400` LOC.
- **Cross-Module Hardening & Verifier Landed:** Whole-codebase blast-radius & interrogate remediation landed at `8689c25`, and project-local verifier `.agents/skills/verify-hivemind-substrate/` (Drives A–D) landed at `41a0ed2`.

## Ticket Frontier Table

| ID | Title | Requirements | Depends on | Write Lease | Automated Check | Commit(s) | Status |
|---|---|---|---|---|---|---|---|
| [`E46-01`](./tickets/E46-01.md) | Core Trajectory Domain, Newline-Preserving Sanitizer, Artifact/Closeout/AutoSplit Truth, Git-Intel Fixes, ACP Spellings & Dead-Code Deletion | `REQ-E4-12`, `REQ-E4-13`, `REQ-E4-14` | — | `src/core/**`, `src/git-intel/**`, `packages/acp-contract/spellings.ts`, `test/core.test.ts`, `test/git-intel.test.ts` | `bun test test/core.test.ts test/git-intel.test.ts && bun run lint:boundaries && bun run typecheck` | `03600b4`, `8689c25` | `engineering_verified` (`uat_pending`) |
| [`E46-02`](./tickets/E46-02.md) | Store Session Trajectory/Canvas Queries, `idx_commit_batch_project_time`, Latest-Per-Scope Staleness, `+embed_model = ?` Vector Isolation, Batched Lookup & View Fixes | `REQ-E4-12`, `REQ-E4-13`, `REQ-E4-14` | `E46-01` | `src/store/**`, `test/store.test.ts` | `bun test test/store.test.ts && bun run lint:boundaries && bun run typecheck` | `d1507fc`, `8689c25` | `engineering_verified` (`uat_pending`) |
| [`E46-03`](./tickets/E46-03.md) | Observers Quote-Aware Receipts, Root & Child `turn_anchor` I/O, Clean `DO NOT RE-PROPOSE`, Antigravity/T3 6h Ceiling & Tail-1MB Read, & Dead-Code Deletion | `REQ-E4-12`, `REQ-E4-13`, `REQ-E4-14` | `E46-01` | `src/observers/**`, `test/observers.test.ts`, `test/tier2-adapters.test.ts` | `bun test test/observers.test.ts test/tier2-adapters.test.ts && bun run lint:boundaries && bun run typecheck` | `e6cd0ec`, `8689c25` | `engineering_verified` (`uat_pending`) |
| [`E46-04`](./tickets/E46-04.md) | Daemon Trajectory/Canvas/Prefetch Routes, Poller Hygiene, `fallback:local-dense-384` & `< 50 ms` Search, Unified `record-ops`/MCP Parity, Hooks/CLI/Install & Plain-NL Skills | `REQ-E4-11`, `REQ-E4-12`, `REQ-E4-13`, `REQ-E4-14` | `E46-02`, `E46-03` | `src/daemon/**`, `src/cli/**`, `src/surfaces/opencode.ts`, `src/surfaces/lib/opencode/**`, `bin/**`, `skills/**`, `test/daemon-e3.test.ts`, `test/cli-wave1.test.ts`, `test/opencode-surface.test.ts` | `bun test test/daemon-e3.test.ts test/cli-wave1.test.ts test/opencode-surface.test.ts && bun run lint:boundaries && bun run typecheck` | `4438221`, `8689c25` | `engineering_verified` (`uat_pending`) |
| [`E46-05`](./tickets/E46-05.md) | 3-Tab Session-Bound Desktop Control Center (`1:Trajectory`, `2:Map`, `3:Setup`), Retire `hub-tab.tsx` & 3 Obsolete IPC Methods (`13` Live), `@ Mention` Chips, `ComposerPill`, `launcher.ts`, `adr014` Boundaries & `J5`/`S15..S20` Proof | `REQ-E4-11`, `REQ-E4-12`, `REQ-E4-13`, `REQ-E4-14` | `E46-04` | `src/surfaces/gui.tsx`, `src/surfaces/gui-bridge.ts`, `src/surfaces/lib/gui/**`, `test/gui-ipc.test.ts`, `test/gui-plugin.test.ts`, `test/e2e-control-plane.test.ts`, `test/boundaries.test.ts` | `bun run prepublishOnly && node scripts/local-build.mjs list` | `824d797`, `8689c25`, `41a0ed2` | `engineering_verified` (`uat_pending`) |

## Phase Exit & UAT Policy

1. **Automated Engineering Gate (`E46-05` + `8689c25` + `41a0ed2`, `PASSED`):** `bun run prepublishOnly` (`typecheck` [`tsc --noEmit && tsc -p tsconfig.gui.json --noEmit`] + `lint:boundaries` [`196` modules / `1,046` deps across `src packages index.ts scripts bin test`] + `build` + full `test/` including `adr014` in `test/boundaries.test.ts`, strict 3-arg window-sandbox eval of `dist/gui-experimental.cjs`, and `J5`/`S15..S20` regressions) + `node scripts/local-build.mjs list` + project-local verifier `.agents/skills/verify-hivemind-substrate/` Drives A & B.
2. **Opt-In Live Runtime Proofs (`verify-work` / `verify-hivemind-substrate` Drives C & D):** `ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts`, live-scale `< 20 ms` trajectory / `< 50 ms` batched Wing search / `with_vec > 0`, `hivemind doctor --ecosystem --strict`, `hivemind setup --global --check` (`0` git repo pollution).
3. **Human UAT Gate (`UAT_PENDING`):** Materialize `.planning/phases/session-trajectory-canvas-and-ecosystem-truth/UAT.md` as `ENGINEERING_VERIFIED` / `UAT_PENDING`; only owner acceptance on OpenCode Desktop (`J5`) marks `DONE`.
