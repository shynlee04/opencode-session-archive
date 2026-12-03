---
id: PROJECT
kind: project
uri: hm://coding-projects/hivemind-substrate/project
title: "Hivemind Substrate (`hivemind-substrate`)"
status: active
updated: 2026-12-04
---

# Hivemind Substrate (`hivemind-substrate`)

<!-- Stable facts only. Volatile status belongs in STATE.md. -->

## What it is

`hivemind-substrate` is a **cross-agent-harness, four-layer context-management and trajectory orchestration control plane** (`FF3`: Hybrid Local Daemon + Thin OpenCode Plugin + Standalone Inspector UI, Phased Path A). It pairs a plain-English **Human Coordination Cockpit** (active agents/subagents in charge, plain-language timeline, interactive approvals & workflow nudges, NL steering/handoff routing, and ACP Registry catalog) with **agent-centric expert tooling** across **Layer 1** (Code & Test Intelligence: `intel.*`, `src/changes/` attribution), **Layer 2** (Living Core Governance & gated closeout), **Layer 3** (Project Synthesis KB & `kb_error_pattern`), and **Layer 4** (Cross-Harness Trajectory Control Plane & 3-way RRF hybrid recall).

## Core value

Human operators coordinate multi-harness agents effortlessly without deciphering raw PageRank floats, AST symbol outlines, `[GOD FILE]` alerts, or token-math dumps — while AI agents and subagents receive surgical, cache-prefix-safe, token-budgeted code, governance, and trajectory memory across OpenCode, Steward-hosted Devin/Antigravity, generic ACP Registry peers, Claude Code, Codex, Cursor, and T3 Code.

## Dual personas & journeys

- **Human operator (End-User Cockpit):** Sees active agents in charge, honest verified vs. claimed outcomes, plain-English timeline milestones, pending permission/drift actions, and routes natural-language steering or cross-harness handoffs in 1–2 keystrokes or 1 sentence (`VS-1`, `VS-2`, `VS-4`, `VS-5`).
- **Session agent & subagents (Expert Tooling):** Receives `< 2 ms` provider-scoped `context` hook & `<= 600`-tok keyed `ctx.session.instructions.entry` onboarding (zero `event.system[0]` cache busting), `<= 180`-tok `execute.after` JIT skeleton footers, `<= 600–800`-tok `intel.{overview,impact,similar,drift}`, 2-call `src/changes/` `trace`, 3-way RRF `recall` + hard-capped `resolve`, and non-colliding `valve`/`compaction` (`VS-1..VS-5`).

## Constraints

- **Host & runtime:** OpenCode V2 (`@opencode/{plugin,client,theme}@2.4.4`, `@opentui/{core,solid}@0.9.12`, `solid-js@1.9.17`, `Bun 1.4.5` / `bun-types@1.4.5`, `TypeScript 5.9.3`, `bun:sqlite`). Thin OpenCode server plugin keeps zero native addons; `substrate-daemon` isolates `Database.setCustomSQLite()` (`sqlite-vec`), `web-tree-sitter`, `@ast-grep/napi`, and `tsgo`/LSP (`ADR-004`, `ADR-006`).
- **Strict read-only host sources:** `~/.local/share/opencode/opencode.db` (`session_part`, `kv`, `session_v2`), `snapshot/`, `tool-output/`, `shell/`, `~/.t3/userdata/statev2.sqlite`, and `~/.local/share/opencode/repos/**` are strictly `{ readonly: true }`. Never couple to `UNKNOWN / UNVERIFIED` private stores (`~/.claude/.../*.jsonl`, Cursor `state.vscdb`, `~/.codex/*.sqlite`).
- **Single-writer SQLite WAL:** Only `CommandHandler` / `EffectWorker` opens `index.sqlite` / `substrate.sqlite` read-write (`PRAGMA journal_mode = WAL; busy_timeout = 5000`); all read tools, CLI queries, and UI snapshots open `{ readonly: true }`.
- **Steward boundary:** `hivemind-steward-oc-devin-dev` remains a separate co-plugin owning `Harness-as-Model` ACP execution (`REQ-HM-01..24`, zero Settings UI). Substrate skips Steward-owned providers in `context`, yields `compaction` on `event.result`, and reads Steward `kv` read-only.
- **Hook latency & archive locality:** `context` hook stays strictly in-memory (`< 2 ms`); `.session-archive/` stays at `<canonicalRoot>/.session-archive/` (never inside `.opencode/`).

## Non-goals

- Rebuilding a full Electron desktop IDE, chat composer, or PTY multiplexer (`FF2` rejected).
- Replacing `hivemind-steward`'s ACP `Harness-as-Model` execution, `WireDialect`, or `OAuth/authEpoch` custody.
- Exposing raw PageRank, AST outlines, `[GOD FILE]`, or token-compression telemetry on human UI surfaces.
- External LLM API spend during ingestion or indexing.

## Decisions and terms

Glossary: [`GLOSSARY.md`](../GLOSSARY.md) · Structure: [`STRUCTURE.md`](../STRUCTURE.md) · Spec: [`.planning/SPEC.md`](./SPEC.md) · Blueprint: [`.planning/architecture/CONTROL-PLANE-BLUEPRINT.md`](./architecture/CONTROL-PLANE-BLUEPRINT.md) · Decisions & ADRs: [`.planning/decisions.tsv`](./decisions.tsv) and [`.planning/architecture/`](./architecture/).

## Gates

- Agent gate: `bun test` + `bun run typecheck` + structural boundary gate (`< 600` LOC target, `0` files `>= 1,000` LOC)
- Build for install: `bun run build` / `bun run local-build`
- Runtime proof: Wave 2 prototype verification (`prototype/human-cockpit/` + `prototype/agent-intel-daemon/`), live OpenCode + Steward co-load dogfooding, and owner UAT (`UAT_PENDING` -> `DONE` only on human acceptance).
