---
id: UAT-E2-5
kind: uat
uri: hm://coding-projects/hivemind-substrate/phases/hybrid-daemon-rrf-recall-and-tier2-harnesses/UAT
title: "Phase E2.5 UAT: Hybrid Daemon, 3-Way RRF Recall & Tier-2 Harnesses"
phase: hybrid-daemon-rrf-recall-and-tier2-harnesses
status: uat_pending
engineering_status: ENGINEERING_VERIFIED
updated: 2026-12-04
commit: 84a838b
snapshot: .local-builds/6d5967c9bc839603b3a3da51484e0bfc53e10632a79663f034b6047aece517e7
---

# Phase E2.5 UAT — `hybrid-daemon-rrf-recall-and-tier2-harnesses`

- **Status:** `ENGINEERING_VERIFIED` · `UAT_PENDING` (only human acceptance marks `DONE`)
- **Commits Verified:** `a488784` (`CTL5-01`), `1f9f01f` (`CTL5-02`), `84a838b` (`CTL5-03`)
- **Build Snapshot:** `.local-builds/6d5967c9bc839603b3a3da51484e0bfc53e10632a79663f034b6047aece517e7`
- **Spec Coverage:** `REQ-CTL-04`, `REQ-CTL-07`, `REQ-CTL-08`, `REQ-CTL-10`, `REQ-CTL-11` (`VS-5` + `VS-2`)

## Automated Verification Evidence (Measured)

| Gate | Command | Result |
|---|---|---|
| Full test suite | `bun test` | `363 pass, 1 skip, 0 fail` (`6,846` expects across `31` files) |
| Typecheck | `bun run typecheck` | Exit `0` (`0` errors) |
| Server plugin bundle | `bun run build` | Exit `0` (`dist/session-archive.ts`, `835,721` bytes, `0` non-builtin / `0` daemon / `0` native leaks) |
| Snapshot build | `node scripts/local-build.mjs build` | Exit `0` (`6d5967c9bc83...`) |
| Monolith & AST boundary gate | `bun test test/boundaries.test.ts` | `32 pass, 0 fail` (`LEGACY_MONOLITH_ALLOWLIST = {}`, `0` active `src/` files `>= 1,000` LOC) |

## Ticket Receipts

- **`CTL5-01` (`a488784`):** Single-writer `substrate-daemon` (`src/daemon/{native-engines,effect-worker,mcp,server,daemon-ctl,index}.ts` + CLI `daemon {start,stop,status}` in `src/cli.ts`), macOS `Database.setCustomSQLite` verified in fresh process with clean `Float32Array` cosine & offline Tier-0 `TsBunCodeLanguageAnalyzer` fallbacks (`degradedCapabilities`), live `.writer.lock` heartbeat, `0 SQLITE_BUSY` under `50` concurrent `{ readonly: true }` readers, loopback + `0o600` Unix socket with non-socket protection, constant-time bearer auth, `1 MiB` body cap, future-cursor WS clamp, `6`-tool JSON-RPC 2.0 MCP parity + stdio framing, and sanitized `P0-5` Tier-2 wire fixtures (`test/fixtures/tier2-wire/`, `test/daemon-live-gate.test.ts`).
- **`CTL5-02` (`1f9f01f`):** Final legacy monolith split (`src/viewports/semantic-digest.ts` `1,861 -> 64` LOC barrel into `< 600` LOC `digest-incremental.ts` [`581`], `rrf-recall.ts` [`518`], `digest-vibe.ts` [`568`]; `LEGACY_MONOLITH_ALLOWLIST = {}`), retired unscoped `DELETE` FTS rebuilds and legacy bug-string regexes, incremental FTS5 over `delegation_turn.response_blob` + `trajectory_item.summary` + L1–L3 inside `BEGIN IMMEDIATE`, strictly read-only `< 25 ms` p95 3-way RRF (`k = 60`) with offline 2-way `(FTS5 + Graph)` degradation, zero child->root collapse, fail-closed session scoping, and `substrate.recall` / `substrate_recall` wiring (`test/rrf-recall.test.ts`).
- **`CTL5-03` (`84a838b`):** Tier-2 8-harness `TrajectoryAdapter`s (`src/daemon/adapters/{index,claude-code,codex,cursor,t3code,acp-generic}.ts`, `338..541` LOC) projecting Claude Code hooks, Codex `app-server` v2 frames, Cursor hooks/ACP, T3 Code strictly `{ readonly: true }` `statev2.sqlite` (`chmod 0o444` verified), and client-resolved generic ACP v1/v2 idempotently into canonical `trajectory_*` + `trajectory_edit_attribution`, plus live Tier-2 handoff (`< 1,200` tok, `transplantedForeignSessionId = false`, OpenAI Responses API `thread/inject_items`, Quarantine & RPC `{ error }` enforcement) and AST forbidden-private-store locks (`test/tier2-adapters.test.ts`, `test/boundaries.test.ts`).

## Owner UAT Checklist (Human Acceptance Pending)

1. **Single-Writer Daemon, MCP & WebSocket Replay (`REQ-CTL-10`):**
   - Start `bun run substrate daemon start --state-dir <tmp>` and confirm `status` reports healthy PID, `0o600` token/socket files, `tools/list` returns all 6 `substrate_*` MCP tools, and WS reconnect with `?cursor=<seq>` replays missed events cleanly.
2. **2-Call Recall + Resolve & Offline Degradation (`REQ-CTL-10`):**
   - Run a query matching only a buried `delegation_turn.response_blob` or `kb_error_pattern` and confirm 1 `substrate.recall` call locates it (`< 25 ms` p95, `2way_degraded` offline without crashing) and 1 `substrate.resolve` call fetches exact content `<= maxTokens`.
3. **8-Harness Adapter Ingestion & Forbidden-Store Safety (`REQ-CTL-11`, `REQ-CTL-07`):**
   - Post `P0-5` Claude Code, Cursor, and Codex wire fixtures to `/hooks/{claude,cursor,codex}` and verify canonical `trajectory_*` rows appear in `substrate.recall`; confirm private store paths (`.claude/projects/*.jsonl`, `state.vscdb`, `.codex/*.sqlite`, `userdata/secrets`, `userdata/clerk`) are rejected cleanly and T3 `statev2.sqlite` stays strictly read-only.

## Owner Verdict

- [ ] **PASS** — Mark Phase `E2.5` `done`
- [ ] **GAPS FOUND** — Record gap items into a phase `PLAN.md`
