---
id: PROJECT
kind: project
uri: hm://coding-projects/hivemind-substrate/project
title: "Hivemind Substrate (`hivemind-substrate`)"
status: active
updated: 2026-12-06
---

# Hivemind Substrate (`hivemind-substrate`)

<!-- Stable facts only. Volatile status belongs in STATE.md. -->

## What it is

`hivemind-substrate` is a **Repo/Git-first, multi-project Trajectory Control Plane** (`Epic E3`, `SPEC-E3-01`) backed by a single out-of-repo local daemon (`~/.hivemind/`), **4 universal loopback HTTP/stdio MCP + CLI tools**, a thin cache-safe OpenCode V2 server plugin, and a truthful **OpenCode Desktop Multi-Project Control Center**. It anchors all intelligence on **Layer 0** (immutable Git identity, linked `Worktree`s, `CommitBatch`es with `patch-id` rebase/squash survival, and SHA-256 `WorkingTreeDelta`), **Layer 1** (zero-YAML polyglot `ModuleNode`s, `RepoDoc` freshness, and `CoChangeEdge`s), **Layer 2** (cross-harness `ExecutionRun` trees deduplicated via `ForeignRunLink`, fail-soft `CompactionEpoch`s, and deterministic `StalenessVerdict`s), and **Layer 3** (tamper-evident `VerificationReceipt`s, `Closeout Receipt Gate`, and bounded `LearnedPattern`s).

## Core value

Every human lead and every AI coding harness shares one truthful, KV-prefix-cache-safe source of live repository and cross-harness trajectory truth across corporate-scale polyglot repos (`500k+` LOC) without polluting repositories, mutating prompt caches, or fabricating telemetry.

## Users and journeys

- **Human operator (OpenCode Desktop Control Center & `hivemind` CLI):** Opens the global `TitlebarItem` / `Slot["window.bottom"]` / Multi-Project Dialog on Home, Draft, or Active screens to inspect real multi-repo status, deduplicated cross-harness `ExecutionRun` trees, typed `CommitBatch`es, honest `VerificationReceipt`s, and live streaming Stage B bootstrap sessions, and acts on quiet `ComposerPill` split suggestions (`suggest` default) without competing composers or mechanical telemetry.
- **Orchestrator & role subagents (OpenCode, Antigravity, Claude Code, Codex, Cursor, Devin, Copilot):** Receive cache-safe Hop-0 orientation (`<= 300` tok via async `instructions.entry.put`, zero `event.messages` / `event.system[0]` mutation), invoke the same 4 universal tools (`hivemind_orient`, `hivemind_traverse`, `hivemind_impact`, `hivemind_record`) over loopback HTTP MCP or `hivemind mcp-stdio` in `< 20 ms` p95, and rely on native disk tools for Hop-2 inspection.
- **External teammates & CI/CD:** Work on clean repositories with zero `.hivemind/` footprint and untouched `core.hooksPath` by default; opt-in `--portable` teams share secret/PII-scrubbed `.hivemind/{map.md, decisions.jsonl, patterns.jsonl}` (`merge=union`) and Git trailers.

## Constraints

- **Ratified E3 decisions (`D1`–`D6`):** Out-of-repo `~/.hivemind/` + passive `.git/` watch default and opt-in `--portable` (`D1`, `ADR-007`); 3-wave hard-deletion of retired `~28k` LOC E1/E2 bloat behind local Git ref `archive/e2-baseline` `e00d212` (`D2`, `ADR-007`); fail-soft read-only observation of `~/.gemini/{antigravity, antigravity-cli, antigravity-acp}/` and bounded Steward `accounts/*/*/antigravity-acp/` via `Adaptive Read-Only Opener` (`D3`, `ADR-007`); total deterministic 4-signal `Auto-Split Decision Engine` with `suggest` default + opt-in AFK `auto-fork` (`D4`, `ADR-008`); native harness MCP wiring in Wave 2 plus deferred post-Plan 05 Steward `~15`-LOC loopback MCP passthrough (`D5`, `ADR-004`/`ADR-008`); OpenCode Desktop GUI (`./gui-experimental`) + `hivemind` CLI MVP retiring all `15` OpenTUI files (`D6`, `ADR-008`).
- **Host & runtime:** `@opencode/{plugin,client,theme}@2.4.4`, `solid-js@1.9.17`, `Bun 1.4.5` (`bun-types@1.4.5`), `TypeScript 5.9.3`, `bun:sqlite`. Single-writer WAL at `~/.hivemind/control-plane.sqlite` (`16` tables + `hivemind_fts`), `daemon.lock`/`daemon.json`/`token` (`0600`), strict loopback `127.0.0.1` binding with `Host` `403` DNS-rebinding guard and `timingSafeEqual` Bearer auth.
- **Strict read-only host sources & forbidden stores:** Never write, `VACUUM`, or create `-shm`/`-wal` sidecars in `~/.local/share/opencode/**`, `~/.gemini/**`, `~/.t3/**`, or `~/.local/share/opencode/repos/**`. Permanently AST-ban `.claude/projects/*.jsonl`, `state.vscdb`, `.codex/*.sqlite`, `.codex/sessions/*.jsonl`, `userdata/{secrets,clerk}`, and Steward OAuth/credential/auth-state files.
- **Disjoint Steward boundary (`ADR-004` `DEC-02`, `ADR-005`):** `hivemind-steward-oc-devin-dev` remains a separate co-plugin owning ACP `Harness-as-Model` execution and OAuth custody; `packages/acp-contract/` remains zero-dependency and `ADR-005` Hybrid ACP Registry invariants stay intact.

## Non-goals

- In-place prompt pruning (`WorkingSetValve`), opaque SHA blob paging (`substrate.resolve`), or `JIT_SKELETON_MARKER` read footers.
- Language-specific AST/PageRank/`[GOD FILE]` telemetry, OpenCode-only `codemode` tool routers, or raw 200+ MB transcript mirroring.
- Mandatory YAML frontmatter, rigid `.planning/` layouts, silent `core.hooksPath` takeover, or default in-repo `.hivemind/` files.
- OpenTUI maintenance (`15` OpenTUI files retired in `E3.3`), standalone Electron IDE builds, or background LLM indexing spend.

## Decisions and terms

Glossary: [`GLOSSARY.md`](../GLOSSARY.md) · Structure: [`STRUCTURE.md`](../STRUCTURE.md) · Spec: [`.planning/SPEC.md`](./SPEC.md) (`SPEC-E3-01`) · UI Spec: [`.planning/UI-SPEC.md`](./UI-SPEC.md) (`UI-SPEC-E3-01`) · Blueprint: [`.planning/architecture/CONTROL-PLANE-BLUEPRINT.md`](./architecture/CONTROL-PLANE-BLUEPRINT.md) · ADRs & Decision Log: [`.planning/architecture/`](./architecture/) (`ADR-004`, `ADR-005`, `ADR-007`, `ADR-008`) and [`.planning/decisions.tsv`](./decisions.tsv) (`#1..23`).

## Gates

- **Agent gate:** `bun test` + `bun run typecheck` + `tsc -p tsconfig.gui.json --noEmit` *(Wave 3)* + `bun run lint:boundaries` *(`.dependency-cruiser.cjs` 3-Wave Ratchet, Wave 1+)* + `test/boundaries.test.ts` (`< 1,000` LOC ceiling, acyclic 7-module DAG, read-only & forbidden-store AST guards).
- **Build for install:** `bun run build` (`dist/session-archive.ts` & `dist/gui-experimental.cjs`) + `node scripts/local-build.mjs list`.
- **Runtime proof:** Opt-in read-only live host check (`ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts`), Wave 1–3 Nyquist live gates (`opencode@v2` `< 5 s` Stage A init, loopback HTTP MCP `< 20 ms` p95, OpenCode Desktop visual walkthrough), and human owner UAT (`UAT_PENDING` -> `DONE` only on owner acceptance).
