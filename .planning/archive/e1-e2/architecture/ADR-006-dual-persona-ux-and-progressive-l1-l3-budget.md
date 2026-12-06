---
id: ADR-006
kind: adr
uri: hm://coding-projects/hivemind-substrate/architecture/ADR-006
title: "Dual-Persona UX Split, Agent-Only intel.*, and Progressive L1-L3 Budget (DEC-04, DEC-05)"
status: accepted
date: 2026-12-04
---

# ADR-006: Dual-Persona UX Split, Agent-Only `intel.*`, and Progressive L1–L3 Budget (`DEC-04`, `DEC-05`)

> **Disposition Note (2026-12-06):** Superseded in Epic `E3` by [`ADR-007`](./ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md) (retires AST/PageRank `intel.*`, YAML `hm://` readiness gating, and OpenCode-only `codemode`) and [`ADR-008`](./ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md) (retires OpenTUI Human Coordination Cockpit in favor of the OpenCode Desktop Multi-Project Control Center while preserving human-surface sanitization).

- **Status:** `accepted` (settled via `R2` Dual-Persona redesign, `DEC-04` Option C, `DEC-05` Option C, `DEC-06` Option C; grounded in `RF-SUB-07`, `RF-SUB-09`, `prototype/human-cockpit/`, `prototype/agent-intel-daemon/`)
- **Date:** 2026-12-04
- **Spec Linkage:** [`.planning/SPEC.md`](../SPEC.md) (`REQ-CTL-05`, `REQ-CTL-06`, `REQ-CTL-08`, `REQ-CTL-09`) · [`CONTROL-PLANE-BLUEPRINT.md`](./CONTROL-PLANE-BLUEPRINT.md)
- **Supersedes / Extends:** [`ADR-002`](./ADR-002-step-watermark-valve-and-breadcrumb-handles.md) & [`ADR-003`](./ADR-003-bun-native-codebase-structural-graph.md) (preserves `WorkingSetValve` + Bun-native L1 core while moving graph/AST/PageRank telemetry off human TUI onto agent tools and adding Tier-1/2 daemon progression)
- **Evidence:** [`RF-SUB-09`](../research/RF-SUB-09-pm-ux-pivot-and-dec-settlement.md), [`RF-SUB-07`](../research/RF-SUB-07-four-layer-substrate-architecture-and-directives.md), [`prototype/human-cockpit/`](../../prototype/human-cockpit/README.md), [`prototype/agent-intel-daemon/`](../../prototype/agent-intel-daemon/README.md)

## Context

Baseline screenshot (`.planning/screenshots/Screenshot 2026-12-04 at 03.31.20.png`) and `src/tui/{view,panel,sidebar,status,commands}.tsx` proved the `E1` UI suffered from a persona inversion: human operators saw clipped PageRank tables, raw TypeScript symbol outlines, `[GOD FILE]` warnings, and `AST estimate` percentages instead of coordination controls, while AI agents lacked `intel.impact`, `intel.similar`, `intel.drift`, cache-safe `instructions.entry` onboarding, and tamper-evident closeout gates.

## Decision

1. **Strict Dual-Persona Separation (`R2`):**
   - **Human End-User Surfaces (`tui.tsx`, `src/tui/*`, standalone Web/CLI Inspector):** Banned from rendering `PageRank`, `GOD FILE`, `GOD SYMBOL`, `HIDDEN COUPLING`, `AST estimate`, `FRESH/SLICE/STALE`, raw `interface ` outlines, clipped tabs, or opaque `ses_` primary labels. Exposes strictly 4 coordination views (`1:Agents`, `2:Timeline`, `3:Actions`, `4:Harnesses`), 4-row plain-English sidebar, `<= 65`-char status pill, single-keystroke approvals/handoffs/test runs, honest outcome badges (`Verified pass` vs `Claimed done — check failed`), and a plain-English NL intent router (`steer`, `handoff`, `cancel_and_summarize`, `clarify` with zero silent guessing).
   - **Agent/Subagent Surfaces (`intel.*`, `trace`, `recall`, `resolve`, `valve`, `gov.verify`):** Exclusively receives bounded (`<= 600–800` tok) `[path:L1-L2]` structural intelligence (`intel.{overview,impact,similar,drift}`), `<= 180`-tok `execute.after` JIT read footers, `src/changes/` attribution, and 3-way RRF recall (`k = 60`), failing loudly on unknown actions.
2. **Tiered Progressive L1/L3 Runtime Budget (`DEC-04` Option C):**
   - Phase `E2.0–E2.3` runs Tier-0 `Bun.Transpiler` + lexical scan + `git_cochange` + FTS5 + `Float32Array` cosine behind `CodeLanguageAnalyzer` and `HybridRetriever` interfaces (zero native addons).
   - Phase `E2.5` daemon unlocks Tier-1/2 `web-tree-sitter` (40+ langs), `@ast-grep/napi`, `tsgo`/LSP, and `sqlite-vec` + Ollama/MLX with automatic 2-way `(FTS5 + Graph)` offline degradation.
3. **Dual-Mode L2 Governance & Cache-Safe Context Budget (`DEC-05` Option C):**
   - Pin static `AGENTS.md`/`STRUCTURE.md` at `SessionStart`; push dynamic L2/L3 task pointers (`<= 600` tok) asynchronously on prompt/task/idle transitions via `await ctx.session.instructions.entry.put({ sessionID, key: "substrate.onboarding", value })` (never mutating `event.system[0]` mid-turn).
   - Keep active coding unblocked; surface plain-English stale-test/drift nudges to `3:Actions`; enforce `verifyCloseoutReceipt` (`worktree_tree_sha`, `test_files_sha256`, `req_anchors`, `exit_code = 0`) at `engineering_verified` / `done` closeout.

## Consequences & Verification Evidence

- **Prototype `human-cockpit/cockpit.test.ts`:** `8 pass, 0 fail` across `1,029 expect()` calls proving `0` banned strings or clipped tabs at `100x32` and `120x36`, `<= 65`-char pill, honest verified/claimed separation, dynamic catalog NL target resolution, quarantine/unpinned honesty, and `< 1,200`-tok handoffs.
- **Prototype `agent-intel-daemon/agent-intel.ts` & `hooks-coexistence.ts`:** Proved `intel.similar` catches real `estimateTokens` duplication (`src/archive/primitives.ts` vs `src/changes/model.ts`), `intel.drift` flags `9` `> 1,000` LOC monoliths, `formatJitReadFooter` stays `55` tok (`<= 180`), `"bogus"` throws `IntelValidationError`, `verifyCloseoutReceipt` blocks stale trees, and `instructions.entry` stays `51` tok (`<= 600`) with byte-identical `event.system[0]`.
