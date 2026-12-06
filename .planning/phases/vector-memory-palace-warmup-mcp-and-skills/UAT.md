---
id: UAT-E4-4
kind: uat
uri: hm://coding-projects/hivemind-substrate/phases/vector-memory-palace-warmup-mcp-and-skills/UAT
title: "Phase E4.4 UAT: MemPalace vectors.sqlite, LocalEmbedder, Dual Warm-Up, 4-Tool MCP & 4-Skill Pack"
phase: vector-memory-palace-warmup-mcp-and-skills
status: ENGINEERING_VERIFIED
uat_status: UAT_PENDING
engineering: ENGINEERING_VERIFIED
acceptance: UAT_PENDING   # UAT_PENDING | PARTIAL | DONE (owner only)
candidate: 7f079a54aa16
head_candidate: 3090e39
snapshot: .local-builds/67102b828505912bbad2059bb32f37fd60fbb13b69b7c42e7b1adcd74225dc62
updated: 2026-12-07T00:32:00Z
---

# UAT: Phase `E4.4` — `vector-memory-palace-warmup-mcp-and-skills`

- **Engineering Status:** `ENGINEERING_VERIFIED`
- **Owner Acceptance:** `UAT_PENDING` (only human acceptance marks `DONE`)
- **Spec Coverage:** `REQ-E4-08`, `REQ-E4-09`, `REQ-E4-12`
- **Tickets:** `E44-01`, `E44-02`, `E44-03`, `E44-04`

## Engineering evidence

| Check | Command | Result |
|---|---|---|
| TypeScript strict check | `bun run typecheck` | Exit `0` (`tsc --noEmit` + `tsc -p tsconfig.gui.json --noEmit`) |
| Boundary & DAG lint | `bun run lint:boundaries` | Exit `0` (`0` violations across `161` modules, `818` dependencies) |
| Bundle isolation & build | `bun run build` | Exit `0` (`dist/session-archive.ts` excludes `onnxruntime-node`/`@huggingface/tokenizers`/`bun:sqlite`/daemon; `dist/gui-experimental.cjs` passes strict window sandbox) |
| Full test suite | `bun run test` | `235 pass, 1 skip, 0 fail` (`4769` expects across `14` files, including `J4`, `S13`, `S14`) |
| Live host DB read-only drive | `ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts` | Clean (`0` `-shm`/`-wal` sidecars created across live host DBs) |
| Full ecosystem audit | `hivemind doctor --ecosystem --strict --json` | Exit `0` (`25` SQLite objects verified: `24` in `control-plane.sqlite` + `memory_chunk` in `vectors.sqlite`, `0` FKs/scans, live Tunnels) |
| Global 4-skill & harness setup | `hivemind setup-skills --global --check` | Installed & verified (`4/4`: `hivemind-workflow-init`, `hivemind-project-init`, `hivemind-breakdown-and-spec`, `hivemind-loop-and-memory`), zero `eager: true` |

## How to start

1. Check or refresh cached local ONNX model weights (`~23 MB` under `~/.hivemind/models/`, optional — Tier-2 offline FTS5+trigram works without download):
   `hivemind models status && hivemind models prefetch`
2. Verify all 4 global skills and ecosystem integrity:
   `hivemind setup-skills --global --check && hivemind doctor --ecosystem --strict`
3. Reload OpenCode to pick up snapshot `.local-builds/67102b828505912bbad2059bb32f37fd60fbb13b69b7c42e7b1adcd74225dc62` (`ctx.mcp.transform` + `ctx.mcp.reload()`).

## Tests

### 1. Journey `J1` + `J4` — Day-1 Code Atlas, 9-Family Living Artifacts & Strict 4-Tool MCP (`REQ-E4-08`, `REQ-E4-09`)

do: Run `hivemind init --repo .`, `hivemind impact --repo . --paths src/core/index.ts`, and `hivemind doctor --ecosystem --strict --json`; inspect MCP tools registered in OpenCode / Antigravity / Cursor / Claude Code.
expect: Exactly `4` MCP tools (`hivemind_orient`, `hivemind_search`, `hivemind_traverse`, `hivemind_record`) appear across harnesses with zero `eager: true` flags, `0` `.audit/` or scratch rows in `living_artifact`, and `hivemind doctor --ecosystem --strict` reports `25` healthy objects.
result: pending   # pending | pass | issue | skipped | blocked

### 2. Journey `J2` & `J4` — Dual Main/Subagent Warm-Up & Relevance-Gated 4-Signal Vector Search (`REQ-E4-08`, `REQ-E4-09`)

do: Run `hivemind warmup --repo . --mode main` and `hivemind warmup --repo . --mode subagent --role executor --hint "vector scan" --paths src/store/index.ts`, then run `hivemind search "cache-safe warmup and synthetic resume"` and retry with `HIVEMIND_EMBEDDER=none`.
expect: Main warm-up stays `<= 500` tokens with exact session IDs and jump paths; subagent warm-up stays `<= 450` tokens with module contracts, tests, pitfalls, and `DO NOT RE-PROPOSE` rejections; hybrid search returns relevant drawers + Tunnels in `< 15 ms` and degrades gracefully offline under `HIVEMIND_EMBEDDER=none` (`S13`).
result: pending   # pending | pass | issue | skipped | blocked

### 3. OpenCode `ctx.mcp.transform` + Cache-Safe `instructions.entry.put` / `synthetic` Fallback (`REQ-E4-09`, `REQ-E4-12`)

do: Start an interactive OpenCode session (and spawn a subagent turn) on a repo with Hivemind enabled; inspect MCP server status and session prompt-cache behavior.
expect: `ctx.mcp.transform` wires loopback HTTP `hivemind` MCP cleanly without blocking OpenCode startup, warm-up arrives without mutating `event.messages` or `system[0]`, Steward-owned providers are skipped, and `synthetic` fallback (`resume: false`, `metadata.source === "hivemind_warmup"`) never triggers infinite turn loops or `TurnAnchor` pollution (`S14`).
result: pending   # pending | pass | issue | skipped | blocked

### 4. 4-Skill Pack & Explicit-Only GitHub Policy (`REQ-E4-09`, `D-E4-6`)

do: Run `hivemind setup-skills --project /tmp/hm-uat-proj` (or inspect `~/.agents/skills/`), invoke `hivemind-workflow-init` / `hivemind-project-init` / `hivemind-breakdown-and-spec` / `hivemind-loop-and-memory`, and verify GitHub tracker safety.
expect: All `4` skills install idempotently, list `EQL-3` exit-gate commands, reference strictly the `4` MCP tools, and never mutate remote GitHub issues/labels without explicit operator authorization.
result: pending   # pending | pass | issue | skipped | blocked

## Manual-only

- **Live multi-turn KV prefix cache hit ratio (`S14`) & interactive Antigravity (`agy`) / OpenCode tool invocation:** Requires live LLM provider turns to confirm prompt-cache preservation and cross-harness `hivemind_search` ergonomics.
- **Post-Plan 05 Steward `D5` passthrough:** Sibling `../hivemind-steward-oc-devin-dev` remains untouched until separate authorization.

## Dogfooding

- Local OpenCode snapshot `.local-builds/67102b828505912bbad2059bb32f37fd60fbb13b69b7c42e7b1adcd74225dc62` is built and fresh; `4` global skills are installed under `~/.agents/skills/`.

## Summary

total: 4 · pass: 0 · issue: 0 · pending: 4 · skipped: 0 · blocked: 0

## Gaps

<!--
- truth: "<expected behavior>"
  test: <n>
  severity: <severity>
  reason: "<owner's words>"
  resolved_by: <plan id, written when the plan lands>
-->
