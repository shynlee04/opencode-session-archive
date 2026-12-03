# Prototype B — `agent-intel-daemon`

> **PROTOTYPE: evidential spike — not production code.**
> Isolated under `prototype/agent-intel-daemon/`. Leaves `src/`, `test/`, `tui.tsx`, `index.ts`, `package.json`, `.planning/`, and `hivemind-steward-oc-devin-dev` completely untouched.

## Questions Answered

1. **`session_part` + Steward `kv` Ingestion (`part-ingestion.ts`):**
   - Queries `~/.local/share/opencode/opencode.db` strictly `{ readonly: true }` (with deterministic synthetic fallback) and projects `session_part` (ordered by `ordinal`, including `msg_23c839da9001xj2fYgwCYznv35`) + UTF-16BE hex Steward `kv` bindings into an isolated temp-dir `trajectory_session`, `trajectory_turn`, `trajectory_item` schema (`0` host DB writes, loud `SessionPartSchemaDriftError` on missing columns/tables).
2. **Hook Coexistence & Prefix-Cache Safety (`hooks-coexistence.ts`):**
   - Proves `runContextHook` skips `devin-native`, `antigravity-native`, `devin`, and `antigravity` with `0` mutations (`NATIVE_CONSUMED_KEY` SHA-256 100% preserved), keeps `event.system[0]` byte-identical across 5 primary OpenCode turns, pushes L2/L3 pointers (`<= 600` tok) strictly via `instructions.entry.put("substrate.onboarding", ...)`, yields `compaction` when `event.result !== undefined`, and runs `< 2 ms` p95.
3. **Agent-Only `intel.*` + JIT Footer + `gov.verify` (`agent-intel.ts`):**
   - Reads frozen `src/` and `test/` strictly read-only via `Bun.Transpiler` + lexical extraction + `git log` co-change checks:
     - `intel.overview` (`<= 600` tok ranked hubs)
     - `intel.impact` (impacted `test/*.test.ts` + `git` co-changes)
     - `intel.similar` (detects real `estimateTokens` duplication between `src/archive/primitives.ts` and `src/changes/model.ts`)
     - `intel.drift` (flags `> 1,000` LOC monoliths without human UI dumps)
     - `formatJitReadFooter` (`<= 180` tok symbol + co-change footer)
     - Loud `IntelValidationError` on unknown `"bogus"` action (no `status` fallback)
     - Tamper-evident `verifyCloseoutReceipt` (`DEC-05` Option C `worktree_tree_sha` + test hash gate)
4. **Daemon Single-Writer WAL + `setCustomSQLite` + RRF Stress (`daemon-wal.ts`):**
   - Probes `/opt/homebrew/opt/sqlite/lib/libsqlite3.dylib` in a clean child Bun process before any `Database` opens, executes an `EffectWorker` WAL write loop concurrently with 50 `{ readonly: true }` RRF queries (`k = 60`), and proves `0` `SQLITE_BUSY` errors, `< 25 ms` p95 latency, plus 2-way `(FTS5 + Graph)` offline degradation.
5. **ACP Registry vs. Dialect Normalization (`acp-registry-spike.ts`):**
   - Parses `registry@main` `agent.json` and CDN `registry.json` entries (`antigravity-acp`, `devin`, `opencode`, `claude-acp`, `codex-acp`, `cursor`), compares `antigravity-acp` (`1.5.2`) against host `agy --version`, and proves four security/honesty invariants:
     - **3-state `ArtifactIntegrityVerdict` (`sha256-verified` | `local-override` | `unpinned-upstream`):** present `sha256` verifies fail-closed (`ArtifactSha256MismatchError` on tampered bytes); missing `sha256` (`devin`, `cursor`, `npx`/`uvx`) accepts a local binary override (`local-override`), throws `UnpinnedArtifactConsentError` without consent, and reports `unpinned-upstream` honestly when `allowUnpinnedArtifact: true`.
     - **Explicit `quarantine.json` merge (`QuarantinedHarnessError`):** merges `quarantine.json` explicitly onto `registry.json` / manifest entries (`build_registry.py` does not strip quarantined rows) and refuses unconsented launch (`vtcode`, `deepagents`).
     - **Honest protocol probe label (`v1-verified` | `unprobed`):** `.protocol-matrix/latest.json` `protocolVersion: 1` (hardcoded in `protocol_matrix.py:51`) maps to `v1-verified` without ever claiming `v2-incapable`.
     - **Client-resolved dialect isolation (`docs/protocol/v2/security.mdx:13`):** `selectDialectForHarness` and `normalizeAcpV1Frame` key dialect rules strictly off client-resolved `RegistryHarnessId`, ignoring untrusted wire `agentInfo.name`, while `standard` ACP `diff` frames need 0 vendor rules and `devin` `run_subagent` / `antigravity` `edit_file` (`Target`/`Replacement`) normalize cleanly only with thin dialect adapters attached.

## Run Commands

```sh
bun run prototype/agent-intel-daemon/index.ts
bun test prototype/agent-intel-daemon/verify.test.ts
```
