<!-- agents-md: class=subsystem -->
# src/daemon — Single-Writer WAL Daemon, MCP Server & Tier-2 Adapters

**Generated:** 2026-12-04

## OVERVIEW
Phase `E2.5` standalone control-plane daemon (`substrate-daemon`) owning single-writer SQLite WAL serialization, macOS `setCustomSQLite`, optional native analyzers/embeddings with offline fallbacks, bearer-authenticated loopback HTTP/WS replay, 6-tool JSON-RPC 2.0 MCP parity, and Tier-2 8-harness `TrajectoryAdapter`s.

## MEMBER CATALOG
| Member | Source File | Responsibility |
|---|---|---|
| Core daemon runtime | `server.ts`, `effect-worker.ts`, `daemon-ctl.ts`, `index.ts` | Loopback + `0o600` Unix socket, constant-time bearer auth, `.writer.lock` heartbeat, WS cursor replay, CLI lifecycle |
| Native engines & MCP | `native-engines.ts`, `mcp.ts` | `setCustomSQLite`, `Float32Array` cosine & Ollama fallback, Tier-1/2 `CodeLanguageAnalyzer`, 6-tool MCP + stdio |
| Tier-2 adapters | `adapters/{index,claude-code,codex,cursor,t3code,acp-generic}.ts` | Canonical `trajectory_*` projection & `< 1,200`-tok live handoff across Claude Code, Codex, Cursor, T3 Code, ACP v1/v2 |

## INVARIANTS
- **Pure Plugin Bundle Isolation:** `dist/session-archive.ts` must NEVER import `src/daemon/**`, `setCustomSQLite`, `web-tree-sitter`, `@ast-grep/napi`, or `sqlite-vec` (locked by `test/boundaries.test.ts`).
- **Forbidden Private Stores & T3 Read-Only:** Reject all reads/paths targeting `.claude/projects/*.jsonl`, `state.vscdb`, `.codex/*.sqlite`, `.codex/sessions/*.jsonl`, `userdata/secrets`, and `userdata/clerk` (including symlinks/percent-encoding); `adapters/t3code.ts` opens `statev2.sqlite` strictly `{ readonly: true }`.
- **Safe Process & Socket Boundaries:** Never unlink non-socket paths at `socketPath`; verify PID ownership before `SIGTERM`/`SIGKILL`; enforce `1 MiB` HTTP body cap and `transplantedForeignSessionId = false` on all handoffs.

## COMMANDS
```sh
bun test test/daemon-live-gate.test.ts test/tier2-adapters.test.ts test/boundaries.test.ts
```
