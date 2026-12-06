---
id: ADR-004
kind: adr
uri: hm://coding-projects/hivemind-substrate/architecture/ADR-004
title: "Hybrid Local Daemon (FF3 Path A), Single-Writer Outbox & Steward Co-Plugin Boundary"
status: accepted
date: 2026-12-04
---

# ADR-004: Hybrid Local Daemon (`FF3` Path A), Single-Writer Outbox & Steward Co-Plugin Boundary

> **Disposition Note (2026-12-06):** Partially superseded in Epic `E3` by [`ADR-007`](./ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md) (retires `DEC-01` native AST/vector engines, `EffectOutbox`, and per-repo `.session-archive/` custody); `DEC-02` Option A Steward co-plugin isolation and single-writer WAL discipline are preserved by `ADR-007` and [`ADR-008`](./ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md).

- **Status:** `accepted` (settled via `DEC-01` Option C, `DEC-02` Option A, `DEC-06` Option C; grounded in `RF-SUB-04..09` and `prototype/agent-intel-daemon/`)
- **Date:** 2026-12-04
- **Spec Linkage:** [`.planning/SPEC.md`](../SPEC.md) (`REQ-CTL-01`, `REQ-CTL-02`, `REQ-CTL-03`, `REQ-CTL-10`) · [`CONTROL-PLANE-BLUEPRINT.md`](./CONTROL-PLANE-BLUEPRINT.md)
- **Supersedes / Extends:** [`ADR-001`](../archive/e1-e2/architecture/ADR-001-three-layer-context-substrate.md) (expands single-plugin `E1` architecture into `FF3` Hybrid Daemon + Thin Plugin + Standalone Inspector while preserving read-only host isolation)
- **Evidence:** [`RF-SUB-04`](../archive/e2/research/RF-SUB-04-salvage-retire-steward-and-host-stores.md), [`RF-SUB-05`](../archive/e2/research/RF-SUB-05-external-ecosystem-sdk-acp-t3-benchmarks.md), [`RF-SUB-06`](../archive/e2/research/RF-SUB-06-form-factor-and-stack-evaluation.md), [`prototype/agent-intel-daemon/`](../../prototype/agent-intel-daemon/README.md)

## Context

Three empirical constraints broke the `E1` single-process OpenCode plugin model:
1. **macOS `bun:sqlite` Process Lock (`RF-SUB-05` §3.1):** `Database.setCustomSQLite("/opt/homebrew/opt/sqlite/lib/libsqlite3.dylib")` (needed for `sqlite-vec` / dynamic extensions) must execute before any `Database` instance opens in the process — impossible inside OpenCode once `opencode.db` is open. Meanwhile `scripts/build.ts` forbids non-builtin imports in the single-file plugin bundle.
2. **Sync-on-Read & Hook Collisions (`RF-SUB-04` §§1.2, 2.3):** `src/plugin.ts:1047` ran `ensureSyncedDb()` + full `DELETE` FTS rebuilds on 10/12 read `viewport` calls, and `src/plugin.ts:1324-1338` ran an unscoped `context` hook mutating `event.messages` and `event.system[0]`, corrupting `hivemind-steward-oc-devin-dev`'s `NATIVE_CONSUMED_KEY` hashes (`../hivemind-steward-oc-devin-dev/opencode.json:6-8` opted out of Substrate) and invalidating provider prompt caches.
3. **Cross-Harness Reach & `session_part` Blindness (`RF-SUB-04` §4.1, `RF-SUB-06` §4.2):** OpenCode `v2.4.x` moved `87,220` message parts into `session_part` (`516` sessions), and a pure OpenCode plugin cannot natively observe or inject context into Claude Code, Cursor IDE, Codex CLI, or T3 Code.

## Decision

1. **Form Factor `FF3` via Phased Path A (`DEC-01`):**
   - **Phase `E2.0–E2.4` (Thin-Plugin Stabilization & Cockpit Pivot):** Keep `hivemind-substrate` as a pure-Bun thin OpenCode plugin (`@opencode/*@2.4.4`, `@opentui/solid@0.9.12`, `solid-js@1.9.17`, `bun-types@1.4.5`, `typescript@5.9.3`, zero native addons), fix `session_part` + typed `kv` ingestion, delete `ensureSyncedDb` from all read paths, enforce `{ readonly: true }` on reads, introduce `Command -> Event -> Projection + EffectOutbox` WAL writes, and ship the dual-persona UI/tool split behind clean `src/rpc.ts` contracts.
   - **Phase `E2.5` (Extract `substrate-daemon`):** Move the single-writer WAL `CommandHandler` / `EffectWorker`, `setCustomSQLite()` (`sqlite-vec` with `Float32Array` fallback), multi-language L1 (`web-tree-sitter`, `@ast-grep/napi`, `tsgo`/LSP), MCP server, loopback HTTP/WS with replay cursor, and standalone Web/TUI Trajectory Inspector into `substrate-daemon`.
2. **Co-Plugin Boundary with `hivemind-steward-oc-devin-dev` (`DEC-02`):**
   - Keep **two separate repositories/plugins** (`Option A`): Steward owns `Harness-as-Model` execution, ACP v1/v2 runtime, `WireDialect`, `OAuth/authEpoch`, and keeps `tui.tsx` no-op with zero Settings UI (`REQ-HM-10`, `REQ-HM-21`). Substrate owns L1–L4 memory, intelligence, governance, cross-harness trajectory projection, and Human Coordination UI.
   - Substrate's `context` hook **skips** Steward-owned providers (`devin-native`, `antigravity-native`, `devin`, `antigravity`), never mutates `event.system[0]` mid-turn, yields `compaction` when `event.result !== undefined`, and reads Steward `kv` rows strictly read-only.
3. **Targeted Fold (`DEC-06`):** Mark legacy `2.0.32` `E1.1..E1.3` UAT and `WF-SUB-10` superseded, folding `src/changes/`, `primitives.ts`, `rpc.ts`, and `WF-SUB-10`'s 2-call / hard-`maxTokens` / `response_blob` FTS / no-child-collapse / loud-error invariants into `SPEC-CTL-01`.

## Consequences & Verification Evidence

- **Prototype `hooks-coexistence.ts`:** `context` hook measured **`0.0702 ms` p95** (`< 2 ms`), `event.system[0]` byte-identical across 5 turns, `100%` `NATIVE_CONSUMED_KEY` preservation across 4 Steward provider IDs, `compaction` yield on `event.result` verified.
- **Prototype `daemon-wal.ts`:** `Database.setCustomSQLite("/opt/homebrew/opt/sqlite/lib/libsqlite3.dylib")` (`3.54.1`) + concurrent `EffectWorker` WAL writes + `50` `{ readonly: true }` RRF queries yielded **`0` `SQLITE_BUSY` errors** and **`0.413 ms` p95** latency.
- **Prototype `part-ingestion.ts`:** Recovered `48` ordinal-ordered parts from `msg_23c839da9001xj2fYgwCYznv35` and decoded `200` Steward UTF-16BE `kv` rows with `0` host DB writes.
