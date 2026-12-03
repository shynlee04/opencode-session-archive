<!-- agents-md: class=leaf -->
# prototype/agent-intel-daemon — Wave 2 Evidential Spike (Agent Intel & WAL)

**Generated:** 2026-12-04

## OVERVIEW
Isolated Wave 2 validation spike proving E2 backend seams before production TDD implementation (`index.ts` exports all spike runners). Not imported by production `src/`; domain concepts live in root [`GLOSSARY.md`](../../GLOSSARY.md).

## KEY FILES & INTERFACES
| File | Role / Export |
|---|---|
| `prototype/agent-intel-daemon/index.ts` | CLI entry point and spike barrel exports |
| `prototype/agent-intel-daemon/part-ingestion.ts` | Read-only `session_part` + UTF-16BE Steward `kv` projector and drift guard |
| `prototype/agent-intel-daemon/hooks-coexistence.ts` | Steward-scoped `< 2 ms` context hook and cache-prefix invariance probe |
| `prototype/agent-intel-daemon/agent-intel.ts` | Agent-only `intel.*`, JIT read footer, and `verifyCloseoutReceipt` gate |
| `prototype/agent-intel-daemon/daemon-wal.ts` | `setCustomSQLite` probe, single-writer WAL outbox, and 3-way RRF stress harness |
| `prototype/agent-intel-daemon/acp-registry-spike.ts` | 3-state `ArtifactIntegrityVerdict`, explicit `quarantine.json` merge, and client-resolved dialect isolation |
| `prototype/agent-intel-daemon/verify.test.ts` | Automated 8-test black-box verification suite |

## INVARIANTS & GOTCHAS
- **Read-Only Host Boundary:** Always open `~/.local/share/opencode/opencode.db` strictly `{ readonly: true }`; never mutate host stores or cached registry checkouts.
- **Security Keying:** Dialect and quarantine selection keys strictly off client-resolved `RegistryHarnessId`, never wire `initialize.info`.
- **Spike Scope:** Mocked seams (real `@opencode/plugin@2.4.4` `instructions.entry`, real `sqlite-vec`/Ollama/Tier-2 captures) are gated in `CTL0-01` and `CTL5-01`.

## COMMANDS & VERIFICATION
```sh
bun test prototype/agent-intel-daemon/verify.test.ts
```
