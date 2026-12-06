# Prototype A: Human Coordination Cockpit (`prototype/human-cockpit/`)

**Status:** Evidential prototype spike (not production code).
**Purpose:** Empirically validate the pivoted **Human End-User Persona** UX defined in `.planning/archive/e2/research/RF-SUB-09-pm-ux-pivot-and-dec-settlement.md` (§3.1, §4, §6.2) and `.planning/archive/e2/research/RF-SUB-08-acp-registry-vs-steward.md` (§1, §4) before amending `.planning/SPEC.md`.

## Design Questions Answered

1. **Zero-Leak Coordination at `100x32` and `120x36`:**
   Can a 4-tab Coordination Cockpit (`1:Agents`, `2:Timeline`, `3:Actions`, `4:Harnesses`) + 4-row sidebar summary + `<= 65`-char plain-English footer pill render cleanly without mid-word clipped tab labels or raw agent-only telemetry (`PageRank`, `[GOD FILE]`, `AST estimate`, `FRESH/SLICE/STALE`, opaque `ses_...` IDs)?
2. **Honest Outcome Separation:**
   Can the agent list clearly distinguish a verified passing run (`Verified pass`) from an unverified false-positive completion (`Claimed done — check failed (exit 1)`)?
3. **Low-Friction Approvals, Drift Nudges & NL Routing:**
   Can an operator resolve permissions (`a`/`A`/`d`), trigger impacted tests to clear a stale-test nudge with a `verification_receipt` (`y`), stage a cross-harness handoff with zero foreign session ID transplanting (`h`), and route plain-English instructions (`p`/`/`) in 1–2 keystrokes or 1 sentence?
4. **Live ACP Registry, Honest Integrity/Protocol Labels & Dynamic Target Routing:**
   Can `loadRegistryCatalog` read real `agentclientprotocol/registry@main` manifests (`*/agent.json`, `registry.json`, `.protocol-matrix/latest.json`, `quarantine.json`), label matrix `protocolVersion: 1` honestly as `v1-verified` (never `v2-incapable`) and absent rows as `unprobed`, record 3-state `integrityPolicy` (`sha256-verified` | `local-override` | `unpinned-upstream`) based on actual `sha256` presence (`devin`/`cursor`/`npx` marked `unpinned-upstream` unless locally overridden), and feed **dynamic target resolution** in `routeNaturalLanguageIntent` against live `AgentRun[]` and `RegistryHarnessEntry[]` (resolving non-hardcoded harnesses such as `kiro`, `goose`, or synthetic entries, surfacing explicit `Not installed` / `Auth required` / `Quarantined` status guidance without fabricating readiness, and refusing quarantined harnesses such as `vtcode` and `deepagents`)?

## How to Run

From `/Users/MAC/Documents/coding-projects/hivemind-substrate`:

```sh
# Interactive TTY mode
bun run prototype/human-cockpit/index.ts

# Non-interactive render at exact dimensions (100x32 or 120x36)
bun run prototype/human-cockpit/index.ts --render --tab 1 --width 100 --height 32
bun run prototype/human-cockpit/index.ts --render --tab 4 --width 120 --height 36

# Scripted state-transition drive
bun run prototype/human-cockpit/index.ts --script "3,a,y,p:Ask Devin to review the auth diff and run impacted tests,2" --width 120 --height 36

# Inspect parsed ACP Registry + local CLI overrides
bun run prototype/human-cockpit/index.ts --catalog

# Automated black-box verification tests
bun test prototype/human-cockpit/
```

## Module Layout

| File | Responsibility |
|---|---|
| `types.ts` | Domain types for agents, timeline, actions, registry entries, receipts, handoff packets, and intent routes |
| `registry.ts` | Read-only loader for `agentclientprotocol/registry@main` (`*/agent.json` & `registry.json`), `.protocol-matrix/latest.json`, `quarantine.json`, and `PATH` CLI probes |
| `intent.ts` | Deterministic plain-English `routeNaturalLanguageIntent` (`steer`, `handoff`, `cancel_and_summarize`, `clarify`) and `< 1,200`-tok `HandoffPacket` builder |
| `state.ts` | Pure `createCockpitState` and `handleKeyInput` state machine |
| `render.ts` | Fixed-viewport (`100x32` / `120x36`) zero-leak renderer and `<= 65`-char footer pill formatter |
| `index.ts` | Public exports + interactive TTY / `--render` / `--script` / `--catalog` CLI |
| `cockpit.test.ts` | Automated black-box verification suite |
