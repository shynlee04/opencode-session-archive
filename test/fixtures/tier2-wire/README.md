# Tier-2 Harness Wire Fixtures (`P0-5` / `REQ-CTL-11`)

Sanitized, deterministic wire payload fixtures for Tier-2 cross-harness ingestion and control-plane testing (`CTL5-01` Live Gate and downstream `CTL5-03` adapters).

## Provenance & Schema Basis

Captured and normalized on `2026-12-04` against primary-source documentation recorded in `.planning/archive/e2/research/RF-SUB-05-external-ecosystem-sdk-acp-t3-benchmarks.md` (§1.5) and clean-room protocol inspection of `t3code@main` (`CodexAdapterV2`):

| Fixture File | Harness | Documented Wire Contract | Included Events / Methods |
|---|---|---|---|
| `claude-code-hooks.json` | Claude Code | Official Hooks API (`.claude/settings.json` `http` / `command` hook payloads) | `PostToolUse`, `PostToolBatch`, `FileChanged` |
| `cursor-hooks.json` | Cursor CLI / IDE | Official `.cursor/hooks.json` stdio/HTTP hook payloads | `afterFileEdit`, `afterShellExecution`, `stop` |
| `codex-app-server.json` | OpenAI Codex | Official `codex app-server` JSON-RPC 2.0 wire frames (omits `"jsonrpc"` header on wire per app-server spec) | `thread/started`, `item/started`, `item/completed`, `thread/inject_items` |

## Non-Coupling Boundary (`UNKNOWN / UNVERIFIED` Private Stores)

Per `SPEC-CTL-01` (`REQ-CTL-11`, §8) and `ADR-005`, `hivemind-substrate` ingests Tier-2 harnesses **strictly** through documented hook, ACP, and app-server seams. Substrate MUST NEVER parse or couple to unstable private harness disk stores:

- **Forbidden Claude Code private store:** `~/.claude/projects/<project>/<session-id>.jsonl` (any `transcript_path` field in hook payloads is treated strictly as opaque metadata and never read from disk).
- **Forbidden Cursor private stores:** Cursor Desktop `state.vscdb`, `~/.cursor/projects/`, and internal `acp-sessions/` state files.
- **Forbidden Codex private stores:** `~/.codex/*.sqlite` (`state_5.sqlite`, `logs_2.sqlite`, `thread_history_1.sqlite`) and internal rollout `.jsonl` files.

## Sanitization Rules

All fixtures in this directory use:
- Synthetic repository root `/workspace/sample-project` (zero local usernames or real home paths).
- Synthetic session, thread, turn, and tool call identifiers (`ses_tier2_*`, `thr_codex_*`, `tc_*`).
- Zero credentials, bearer tokens, email addresses, or private project data.
