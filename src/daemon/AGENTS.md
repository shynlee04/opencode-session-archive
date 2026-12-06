<!-- agents-md: class=subsystem -->
# src/daemon — Single-Instance Loopback Daemon, HTTP/MCP/SSE & Typed Client

Canonical domain terms: [GLOSSARY.md](../../GLOSSARY.md)

## OVERVIEW
Hosts the multi-project `~/.hivemind/` single-writer HTTP/MCP/SSE daemon (`src/daemon/index.ts`), its `bun:sqlite`-free typed client (`src/daemon/client.ts`), and private `src/daemon/lib/` internals. External callers (`src/cli/`, `src/surfaces/opencode.ts`) import only depth-2 entrypoints (`index.ts` or `client.ts`).

## MEMBER CATALOG
| Member | Source File | Responsibility |
|---|---|---|
| Daemon entrypoint | `index.ts` | Single-instance lifecycle startup, loopback `127.0.0.1` server, graceful `SIGTERM`/`SIGINT` WAL `TRUNCATE` |
| Typed client | `client.ts` | Daemon discovery, auto-start/reclaim, authenticated MCP/API calls, `fetch` Bearer SSE (zero `bun:sqlite`) |
| Security & lock | `lib/lock.ts`, `lib/auth.ts` | `0600` `daemon.lock`/`daemon.json`/`token`, stale-PID reclamation, `Host` `403` DNS-rebinding guard, `timingSafeEqual` Bearer `401`, zero wildcard CORS |
| HTTP, MCP & SSE | `lib/http-router.ts`, `lib/mcp-server.ts`, `lib/sse.ts` | `/health`, `/mcp` (4 `hivemind_*` tools, `alwaysLoad` on `hivemind_orient`), `/events` SSE (`20 s` heartbeat, bounded queue) |
| Project & hook ops | `lib/project-routes.ts`, `lib/record-ops.ts`, `lib/hook-routes.ts` | `/api/setup`, `/api/projects/:id/{hub,graph,orient,init,run,handoff,autosplit}`, `/hooks/{claude,cursor,codex}` |
| Observer poller | `lib/poller.ts`, `lib/lifecycle.ts` | Periodic Git watch + read-only OpenCode/Antigravity/T3 polling and lifecycle shutdown cleanup |

## SUBTREE INVARIANTS
- **Surface Isolation:** `src/daemon/client.ts` and `dist/session-archive.ts` never import `bun:sqlite`, `src/store/`, `src/observers/`, `src/git-intel/`, or `src/daemon/index.ts`.
- **Loopback Auth & DNS-Rebinding Guard:** Bind strictly `127.0.0.1`, enforce `0600` permissions on `daemon.lock`/`daemon.json`/`token`, verify Bearer tokens with `crypto.timingSafeEqual`, return HTTP `403` on non-loopback `Host` headers, forbid `?token=` query auth and wildcard CORS.
- **Single-Writer WAL Custody:** All SQLite writes serialize through `runImmediate` (`BEGIN IMMEDIATE`); `hivemind_record` validates paths/SHAs against live Git and never accepts `transplantedForeignSessionId` on handoffs.

## COMMANDS
```sh
bun test test/daemon-e3.test.ts test/tier2-adapters.test.ts test/boundaries.test.ts
```
