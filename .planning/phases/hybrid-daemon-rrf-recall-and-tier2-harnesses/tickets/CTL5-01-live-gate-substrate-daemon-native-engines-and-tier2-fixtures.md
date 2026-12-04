---
kind: ticket
id: CTL5-01
uri: hm://coding-projects/hivemind-substrate/tickets/CTL5-01
phase: hybrid-daemon-rrf-recall-and-tier2-harnesses
title: "Live Gate: substrate-daemon (setCustomSQLite/WAL/MCP/HTTP-WS replay), native engines & Tier-2 wire fixtures"
status: engineering_verified
type: gate
owner: executor
spec_anchor: .planning/SPEC.md
slices: [VS-5]
requirements: [REQ-CTL-10, REQ-CTL-11]
spec_requirements: [REQ-CTL-10, REQ-CTL-11]
adr_anchors: [ADR-004, ADR-006]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: [CTL2-02, CTL3-02, CTL4-02]
write_lease: [src/daemon/server.ts, src/daemon/daemon-ctl.ts, src/daemon/effect-worker.ts, src/daemon/mcp.ts, src/daemon/native-engines.ts, test/daemon-live-gate.test.ts, test/fixtures/tier2-wire/README.md]
file_surface: [src/daemon/server.ts, src/daemon/daemon-ctl.ts, src/daemon/effect-worker.ts, src/daemon/mcp.ts, src/daemon/native-engines.ts, test/daemon-live-gate.test.ts, test/fixtures/tier2-wire/README.md]
code_anchors: [src/daemon/server.ts, src/daemon/daemon-ctl.ts, src/daemon/effect-worker.ts, src/daemon/mcp.ts, src/daemon/native-engines.ts]
test_anchors: [test/daemon-live-gate.test.ts]
proves: "bun test test/daemon-live-gate.test.ts && bun run typecheck"
validation_grep: "CTL5-01|setCustomSQLite|replay|SQLITE_BUSY|degradedCapabilities|MCP @ test/daemon-live-gate.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW.md]
tdd: true
github_issue: null
---

# CTL5-01: Live Gate: substrate-daemon (setCustomSQLite/WAL/MCP/HTTP-WS replay), native engines & Tier-2 wire fixtures

## Requirements / user outcome

- **Requirements:** `REQ-CTL-10`, `REQ-CTL-11` · **Slices:** `VS-5` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-004`, `ADR-006`
- **Outcome:** Prove the E2.5 Live Gate and stand up substrate-daemon as sole WAL writer (calling Database.setCustomSQLite before opening any DB on macOS when Homebrew sqlite is present, degrading cleanly to Float32Array cosine when absent; loading optional web-tree-sitter/@ast-grep/napi/Ollama behind CodeLanguageAnalyzer & HybridRetriever with graceful offline fallback), exposing bearer-authenticated loopback HTTP/WS (127.0.0.1:<port> + ~/.hivemind/substrate.sock) with monotonic sequence cursor replay + MCP substrate_* parity, CLI daemon {start,stop,status} control, and captured live Tier-2 wire fixtures (P0-5).

## Scope / non-goals

- **Included:** `src/daemon/server.ts`, `src/daemon/daemon-ctl.ts`, `src/daemon/effect-worker.ts`, `src/daemon/mcp.ts`, `src/daemon/native-engines.ts`, `test/daemon-live-gate.test.ts`, `test/fixtures/tier2-wire/README.md`
- **Excluded (non-goals):**
  - Bundling native addons or setCustomSQLite into the thin OpenCode server plugin (dist/session-archive.ts stays 100% pure Bun).
  - Parsing UNKNOWN / UNVERIFIED private harness stores.

## Blocked by

- `CTL2-02`, `CTL3-02`, `CTL4-02`

## Owner / write set

- **Owner role:** `executor` (`tdd` red -> green -> refactor)
- **Write lease:** `src/daemon/server.ts`, `src/daemon/daemon-ctl.ts`, `src/daemon/effect-worker.ts`, `src/daemon/mcp.ts`, `src/daemon/native-engines.ts`, `test/daemon-live-gate.test.ts`, `test/fixtures/tier2-wire/README.md`
- **Shared-write serialization:** Establishes single-writer daemon ownership before CTL5-02 and CTL5-03 mount recall and Tier-2 adapters onto it.

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/daemon-live-gate.test.ts && bun run typecheck`
- **Failing direction (RED):** Fails if daemon hits SQLITE_BUSY under concurrent readonly readers, crashes when Homebrew sqlite/sqlite-vec/Ollama/web-tree-sitter is absent instead of degrading with degradedCapabilities metadata, loses WS events on reconnect cursor replay, lacks bearer auth on loopback routes, or leaks native imports into dist/session-archive.ts.
- [x] REQ-CTL-10: src/daemon/server.ts initializes setCustomSQLite before opening SQLite (falling back cleanly to Float32Array cosine), serves bearer-authenticated /rpc/*, /mcp, /hooks/{claude,cursor,codex}, and WebSocket replay cursor with 0 SQLITE_BUSY under 50 concurrent readonly readers.
- [x] REQ-CTL-10 / REQ-CTL-08: src/daemon/native-engines.ts loads Tier-1/2 web-tree-sitter / @ast-grep/napi / Ollama embeddings when present and degrades gracefully offline with explicit degradedCapabilities.
- [x] REQ-CTL-11: Live Tier-2 wire fixtures (P0-5) captured for Claude Code (PostToolBatch/FileChanged), Cursor (.cursor/hooks.json), and Codex (app-server thread/inject_items) under test/fixtures/tier2-wire/.
- [x] Verification: bun test test/daemon-live-gate.test.ts && bun run typecheck && bun run build pass with 0 errors.

## Runtime / UAT

- **Real journey:** Running substrate daemon start boots the single-writer control-plane daemon with MCP, HTTP/WS replay, and zero-stall concurrent readers.
- **Gate status:** `ENGINEERING_VERIFIED` (`a488784`, `UAT_PENDING` in `../UAT.md`).
