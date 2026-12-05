<!-- agents-md: class=subsystem -->
# src/daemon — Single-Writer WAL Daemon, MCP Server & Tier-2 Adapters

> **E3 Disposition (`MIGRATE/SPLIT` — `E3.2`):** Refactor in place during Wave 2 (`E3.2`) into multi-project `~/.hivemind/` daemon entrypoints (`index.ts`, `client.ts`) + private `lib/` (`/health`, `/mcp` 4 `hivemind_*` tools, `/api/*`, `/hooks/*`, `/events` SSE, `0600` `daemon.lock`/`daemon.json`/`token`, strict `Host` `403`). Delete `native-engines.ts` and relocate `src/daemon/adapters/` into the `observers` module in `E3.2`.

Canonical domain terms: [GLOSSARY.md](../../GLOSSARY.md)

## OVERVIEW
Currently hosts the E2 single-writer WAL daemon (`substrate-daemon`), bearer-authenticated loopback HTTP/WS replay, 6-tool MCP server, optional native engine hooks, and Tier-2 harness adapters. In `E3.2` this subtree becomes the thin multi-project daemon shell over `store`, `git-intel`, and `observers`.

## MEMBER CATALOG
| Member | Source File | Responsibility & E3 Disposition |
|---|---|---|
| Core daemon runtime | `server.ts`, `effect-worker.ts`, `daemon-ctl.ts`, `index.ts` | `MIGRATE/SPLIT` (`E3.2`) -> multi-project `~/.hivemind/` HTTP/SSE/lock/token runtime + typed daemon client |
| MCP & native engines | `mcp.ts`, `native-engines.ts` | `mcp.ts` migrates to 4 universal `hivemind_*` tools (`alwaysLoad: true`); `native-engines.ts` deleted in `E3.2` |
| Tier-2 adapters | `adapters/index.ts`, `adapters/claude-code.ts`, `adapters/codex.ts`, `adapters/cursor.ts`, `adapters/t3code.ts`, `adapters/acp-generic.ts` | Relocate to `observers` module in `E3.2` (`t3code.ts` adopts `Adaptive Read-Only Opener`); delete `src/daemon/adapters/` |

## SUBTREE INVARIANTS
- **Pure Server Plugin Bundle Isolation:** `dist/session-archive.ts` must never import `src/daemon/`, `setCustomSQLite`, `web-tree-sitter`, `@ast-grep/napi`, or `sqlite-vec` (enforced by `test/boundaries.test.ts`).
- **Loopback Auth & DNS-Rebinding Guard (`E3.2`):** Bind strictly `127.0.0.1`, enforce `0600` `daemon.lock`/`daemon.json`/`token`, verify Bearer tokens with `crypto.timingSafeEqual`, return HTTP `403` on non-loopback `Host` headers, forbid wildcard CORS, and stream SSE via `fetch` Bearer headers (never query tokens).
- **Safe Process & Socket Hygiene:** Verify PID ownership before signaling or reclaiming stale `daemon.lock`/`daemon.json`, never unlink non-socket paths, enforce `1 MiB` HTTP body cap, and keep `transplantedForeignSessionId = false` on handoffs.

## COMMANDS
```sh
bun test test/daemon-live-gate.test.ts test/tier2-adapters.test.ts test/boundaries.test.ts
```
