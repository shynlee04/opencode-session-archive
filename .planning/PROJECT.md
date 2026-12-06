---
id: PROJECT
kind: project
uri: hm://coding-projects/hivemind-substrate/project
title: "Hivemind Substrate (`hivemind-substrate`)"
status: active
updated: 2026-12-07
---

# Hivemind Substrate (`hivemind-substrate`)

<!-- Stable facts only. Volatile status belongs in STATE.md. -->

## What it is

`hivemind-substrate` is a **Repo/Git-first, multi-project Trajectory Control Plane & Session-Bound Desktop Control Center** (`Epic E4`, `SPEC-E4-01` Rev 2) backed by a single out-of-repo local daemon (`~/.hivemind/`), **25 canonical derived SQLite objects** (`control-plane.sqlite` `23` relational tables + `hivemind_fts` + disposable sibling `vectors.sqlite` `memory_chunk`), **terminal-first atomic Markdown views**, **strictly 4 cross-platform loopback HTTP/stdio MCP + `hivemind` CLI tools**, a shipped **4-skill `.agents/skills/**` pack**, a thin cache-safe OpenCode V2 server plugin (`ctx.mcp.transform`), and a **3-tab active-session OpenCode Desktop Control Center (`1:Trajectory`, `2:Map`, `3:Setup`)** with Click-to-`@ Mention` `ComposerNote` chips and `ComposerPill` stage-boundary handoffs.

## Core value

Every human operator gets a calm, active-session-bound trajectory timeline, interactive cross-harness relationship canvas, and 1-click `@ Mention` composer chips (with zero artifact walls, raw bash dumps, or duplicate session lists), while every AI coding harness automatically shares one truthful, KV-prefix-cache-safe, local-vector-backed connected ecosystem (`EQL-1..EQL-5`) across corporate-scale polyglot repos (`500k+` LOC) without polluting repositories or mutating prompt caches.

## Users and journeys

- **Human operator (OpenCode Desktop Control Center & `hivemind` CLI):** Clicks any native or Steward-bridged session in OpenCode's left sidebar to inspect its `1:Trajectory` progressive-disclosure turn/loop/subagent timeline and related cross-harness runs, explores visual relationships in `2:Map` (pan/zoom/fit, docked inspector, `Open Session`), clicks `@ Mention` on any node to attach a newline-preserved `ComposerNote` chip directly into native or Steward-hosted chats, uses `3:Setup` for clean global-default harness wiring and local model prefetching, and splits cleanly at stage boundaries via `ComposerPill` (`FileAttachment[]` + raw-Markdown `HandoffBundle`).
- **Orchestrator & role subagents (OpenCode, Antigravity, Claude Code, Codex, Cursor, Devin, Copilot):** Consume terminal-first `L0/L1` `SessionWarmUp` (`00-WARMUP.md`, `SessionStart`, `instructions.entry.put` / `synthetic`, or `ComposerNote` `@ Mention` chips across Steward providers), read scoped `L2` atomic views natively, and invoke strictly 4 plain-NL cross-platform MCP tools (`hivemind_orient`, `hivemind_search`, `hivemind_traverse`, `hivemind_record`) over loopback HTTP MCP or `hivemind mcp-stdio` in `< 50 ms` with local vector + FTS5 + graph/tunnel recall (`with_vec > 0`).
- **External teammates & CI/CD:** Work on clean repositories with zero `.hivemind/` footprint, `--global` setup default, and untouched `core.hooksPath`; opt-in `--portable` teams share secret/PII-scrubbed `.hivemind/{map.md, decisions.jsonl, patterns.jsonl}` (`merge=union`) and `/atomic-git-commit` trailers.

## Constraints

- **Architecture & storage (`ADR-004`, `ADR-005`, `ADR-007..014`):** Out-of-repo `~/.hivemind/` single-writer WAL (`control-plane.sqlite` `user_version = 4` `23` tables + `hivemind_fts`, `< 15 MB` + disposable `vectors.sqlite` `memory_chunk`, `< 10 MB`), `0600` `daemon.lock`/`daemon.json`/`token`, strict `127.0.0.1` binding with `Host` `403` and `timingSafeEqual` Bearer `401`, passive `.git/` watch, `Adaptive Read-Only Opener`, and 7 acyclic depth-2 modules (`packages/acp-contract/` + `src/{core,store,git-intel,observers,daemon,cli,surfaces}/`, `< 1,000` LOC ceiling).
- **Host & runtime:** `@opencode/{plugin,client}@2.4.4`, `solid-js@1.9.17`, `effect@4.1.0` (devDep), `Bun 1.4.5` (`bun-types@1.4.5`), `TypeScript 5.9.3`, `bun:sqlite`, local `LocalEmbedder` (`onnxruntime-node` `device: "cpu"` + `@huggingface/tokenizers` / Ollama / local semantic fallback; zero `511 MB` `@huggingface/transformers` hard bloat, zero Python/ChromaDB, zero `sqlite-vec`).
- **Strict read-only host sources & forbidden stores:** Never write, `VACUUM`, or create `-shm`/`-wal` sidecars in `~/.local/share/opencode/**`, `~/.gemini/**`, `~/.t3/**`, or `~/.local/share/opencode/repos/**`. Permanently AST-ban `.claude/projects/*.jsonl`, `state.vscdb`, `.codex/*.sqlite`, `.codex/sessions/*.jsonl`, `userdata/{secrets,clerk}`, and Steward OAuth/credential/auth-state files.
- **Disjoint Steward boundary (`ADR-004` `DEC-02`, `ADR-005`):** `hivemind-steward-oc-devin-dev` remains a separate read-only sibling co-plugin owning ACP `Harness-as-Model` execution and OAuth custody; `packages/acp-contract/` stays zero-dependency and `ADR-005` Hybrid ACP Registry invariants stay intact.

## Non-goals

- Living artifact chains, raw code-intelligence walls, raw git commit logs, raw bash command wrappers, permanent uninstalled-harness banners, or duplicate flat session/workstream lists in the Desktop sidebar.
- In-place prompt pruning (`WorkingSetValve`), mid-session `event.messages`/`system[0]` mutations, `> 4` MCP tools, `eager: true` flags, Python/ChromaDB sidecars, `sqlite-vec` C extensions, OpenTUI maintenance (`15` files retired), silent `core.hooksPath` takeover, or default in-repo setup pollution.

## Decisions and terms

Glossary: [`GLOSSARY.md`](../GLOSSARY.md) · Structure: [`STRUCTURE.md`](../STRUCTURE.md) · Spec: [`.planning/SPEC.md`](./SPEC.md) (`SPEC-E4-01` Rev 2) · UI Spec: [`.planning/UI-SPEC.md`](./UI-SPEC.md) (`UI-SPEC-E4-01` Rev 2) · Blueprint: [`.planning/architecture/CONTROL-PLANE-BLUEPRINT.md`](./architecture/CONTROL-PLANE-BLUEPRINT.md) · ADRs & Decision Log: [`.planning/architecture/INDEX.md`](./architecture/INDEX.md) (`ADR-004`, `ADR-005`, `ADR-007..014`) and [`.planning/decisions.tsv`](./decisions.tsv).

## Gates

- **Agent gate:** `bun run prepublishOnly` (`typecheck` [`tsc --noEmit && tsc -p tsconfig.gui.json --noEmit`] + `lint:boundaries` [`.dependency-cruiser.cjs` global `ACTIVE_WAVE = 3`] + `build` + `test` including `test/boundaries.test.ts` `checkE4DocConsistency`).
- **Build for install:** `bun run build` (`dist/session-archive.ts` & `dist/gui-experimental.cjs` with strict window-sandbox eval) + `node scripts/local-build.mjs list`.
- **Runtime proof:** Opt-in read-only live host check (`ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts`), end-to-end Journeys `J1..J5` + adversarial regressions `S1..S20`, and human owner UAT (`UAT_PENDING` -> `DONE` only on owner acceptance).
