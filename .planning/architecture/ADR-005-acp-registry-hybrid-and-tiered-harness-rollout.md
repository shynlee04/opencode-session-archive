---
id: ADR-005
kind: adr
uri: hm://coding-projects/hivemind-substrate/architecture/ADR-005
title: "Hybrid ACP Registry Discovery & Tiered 8-Harness Trajectory Ingestion (DEC-03)"
status: accepted
date: 2026-12-04
---

# ADR-005: Hybrid ACP Registry Discovery & Tiered 8-Harness Trajectory Ingestion (`DEC-03`)

- **Status:** `accepted` (settled via `DEC-03` Option A + `RF-SUB-08` hybrid ACP Registry synthesis; grounded in `registry@main`, `../hivemind-steward-oc-devin-dev`, `prototype/human-cockpit/`, `prototype/agent-intel-daemon/`)
- **Date:** 2026-12-04
- **Spec Linkage:** [`.planning/SPEC.md`](../SPEC.md) (`REQ-CTL-07`, `REQ-CTL-11`) · [`CONTROL-PLANE-BLUEPRINT.md`](./CONTROL-PLANE-BLUEPRINT.md)
- **Evidence:** [`RF-SUB-08`](../archive/e2/research/RF-SUB-08-acp-registry-vs-steward.md), [`RF-SUB-05`](../archive/e2/research/RF-SUB-05-external-ecosystem-sdk-acp-t3-benchmarks.md), [`RF-SUB-07`](../archive/e2/research/RF-SUB-07-four-layer-substrate-architecture-and-directives.md), [`prototype/human-cockpit/registry.ts`](../../prototype/human-cockpit/registry.ts), [`prototype/agent-intel-daemon/acp-registry-spike.ts`](../../prototype/agent-intel-daemon/acp-registry-spike.ts)

## Context

`hivemind-substrate` must coordinate and index trajectories across **8 harnesses** (OpenCode, Antigravity, Devin, Claude Code, Cursor, Codex, T3 Code, and generic ACP agents), while `ORIGINAL_REQUEST.md` R1 specifically asked whether integrating the official **ACP Agents Registry** (`agentclientprotocol/registry`) is simpler and stronger than `hivemind-steward`'s hand-woven adapters.

Primary-source inspection (`RF-SUB-08`) established three complementary truths:
1. Live `registry.json` (`46` agents) + `.protocol-matrix/latest.json` (`42` probed) automate binary/`npx`/`uvx` distribution and CI-verified `authMethods`. However: (a) `.github/workflows/protocol_matrix.py:51,239` hardcodes `PROTOCOL_VERSION = 1`, so **`41/41` proves ACP v1 compatibility (`v1-verified`), NOT absence of v2 Preview support** (e.g., `claude-acp` already supports experimental v2 behind `CLAUDE_AGENT_ACP_EXPERIMENTAL_V2=1`); (b) `sha256` is **optional** in `agent.schema.json:147-150` — only `98/135` binary targets carry pins (`devin` `0/6`, `cursor` `0/6`, and `npx`/`uvx` have none); (c) `build_registry.py` does **not** strip `quarantine.json` from CDN `registry.json` (`quarantine.json` only skips CI in `verify_agents.py:975-1005` / `update_versions.py:167-198`); and (d) the Registry contains **zero** coverage for host CLI overrides (`agy 1.5.23` vs registry `1.5.2 ./agy_acp_server.par`), `#effort` facets (`thinking_level`/`thought_level`), `OAuth/authEpoch`, `kv` durable bindings, permission containment, detached child streaming (`agy` `brain/`), or 18+ vendor tool operand dialects.
2. Quantifying `hivemind-steward-oc-devin-dev` (`148` active `src/` code files / `39,569` LOC + `59,214` LOC `legacy/`) shows **~40% load-bearing protocol & OpenCode bridging** vs **~60% replaceable bloat** (hardcoded `1.4.3` `ANTIGRAVITY_REGISTRY`, `cross-os-archive.mjs`, `< 500`-LOC shredding across `75` `src/opencode/` files, `8/11` unused runtime deps, Freebuff remnants in `src/wire-dialect.ts:29-176`, and `1,168` LOC Antigravity disk watchers inside `src/opencode/`, contrasted with `t3code`'s `devinAcp.ts` `63` LOC & `claudeAcp.ts` `119` LOC flavors).
3. Peer non-ACP harnesses (Claude Code `.jsonl`, Cursor `state.vscdb`, Codex `~/.codex/*.sqlite`/rollouts) explicitly mark their private local disk schemas unstable or remain `UNKNOWN / UNVERIFIED` (`RF-SUB-05` §1.5), whereas their hook/RPC/DB interfaces (Claude hooks/SDK, Codex `app-server`/hooks, Cursor `.cursor/hooks.json`/`agent acp`, T3 `statev2.sqlite`) are stable.

## Decision

1. **Complement, Not Replacement — Hybrid ACP Registry Strategy + Explicit Integrity & Quarantine Rules:**
   - **Use `agentclientprotocol/registry`** as the canonical catalog/distribution resolver for **Human Coordination UI (`4:Harnesses`)** and **generic/Tier-2 ACP agents** (`claude-acp`, `codex-acp`, `cursor`, `gemini`, `grok-build`, etc.): parse `registry.json` / `*/agent.json` and `.protocol-matrix/latest.json` (labeled `v1-verified`, never claiming 0 v2 support), **explicitly fetch/embed `quarantine.json` alongside `registry.json`**, and key security, quarantine, and dialect/quirk lookup strictly by client-resolved **`RegistryHarnessId`** (never self-reported wire `initialize.info` per `agent-client-protocol@main/docs/protocol/v2/security.mdx:13`).
   - **Enforce Explicit 3-State `ArtifactIntegrityVerdict` (`"sha256-verified" | "local-override" | "unpinned-upstream"`):**
     - When `sha256` is present (`98/135` binary targets, e.g., `antigravity-acp` `6/6`) -> verify **fail-closed** (`ArtifactSha256MismatchError` on mismatch) and stamp `"sha256-verified"`.
     - When `sha256` is absent (e.g., `devin` `0/6`, `cursor` `0/6`, `npx`/`uvx`) -> default to local `PATH` / `executableOverride` (`"local-override"`).
     - Require explicit opt-in consent (`allowUnpinnedArtifact: true`) stamped `"unpinned-upstream"` before downloading or running any unpinned upstream artifact — never pretending verification happened.
   - **Define Lightweight Zero-Runtime-Dep `@hivemind/acp-contract` Seam:** Extract a shared pure-TS contract module (`RegistryHarnessId` & `ArtifactIntegrityVerdict` provenance schemas, Canonical ACP v2/v1 event types, declarative `STANDARD`/`DEVIN`/`ANTIGRAVITY_SPELLINGS`, and typed Steward `kv` binding schemas) consumed by both Steward and Substrate — preserving `DEC-02` Option A disjoint runtime custody while eliminating cross-repo schema drift and letting Steward shed its ~60% replaceable bloat.
   - **Retain Steward's Load-Bearing Execution Seams** for OpenCode-hosted `devin` and `antigravity` execution (`HarnessProfile` local CLI priority `agy acp` > `.par`, `WireDialect`, `NativeBinding`, `ScopeAdmission`, `OAuth/authEpoch`, and `DetachedSubagentWatcherPort`).
   - **Keep ACP Core Dialect-Clean:** Generic ACP frames (`standardDialect`) normalize with `0` vendor rules; vendor-specific operands (`devin` `run_subagent`, `antigravity` `edit_file` `TargetFile`/`Target`/`Replacement`) normalize strictly through attachable `WireDialect` adapters.
2. **Tiered 8-Harness Rollout (`DEC-03` Option A):**
   - **Tier 1 (`E2.0–E2.2`):** OpenCode (`opencode.db` `session_part` + `kv` + plugin hooks), Steward-hosted Devin & Antigravity, and generic ACP v1/v2 peers.
   - **Tier 2 (`E2.5`):** Claude Code (HTTP/command hooks `PostToolBatch`/`FileChanged` + Agent SDK/`claude-acp`), Codex (`codex app-server` `thread/*`/`item/*`/`thread/inject_items` + `hooks.json`), Cursor (`agent acp` + `.cursor/hooks.json`), and T3 Code (read-only `~/.t3/userdata/statev2.sqlite`).
   - **Strict Non-Coupling Rule:** Never read or parse private unstable stores marked `UNKNOWN / UNVERIFIED`.

## Consequences & Verification Evidence

- **Prototype `human-cockpit/registry.ts`:** Loaded `46` live `registry@main` entries + `.protocol-matrix/latest.json` (`41/41` `v1-verified`) + explicit `quarantine.json` overlay and surfaced `Host agy CLI (1.5.23) overrides registry 1.5.2 (./agy_acp_server.par)`.
- **Prototype `agent-intel-daemon/acp-registry-spike.ts` (`8 pass, 85 expect()`):** Verified 3-state `ArtifactIntegrityVerdict` (`ArtifactSha256MismatchError` fail-closed on tampered bytes, `UnpinnedArtifactConsentError` on missing SHA without override/consent, `"local-override"`, `"unpinned-upstream"`), explicit `quarantine.json` refusal (`QuarantinedHarnessError`), `v1-verified` matrix label, client-resolved `RegistryHarnessId` dialect isolation (immune to spoofed wire `agentInfo`), `0`-rule normalization for standard ACP `diff` frames, and dialect-isolated normalization for Devin `run_subagent` (`cognition.ai/subagent_id`) and Antigravity `edit_file`. Production `E2.2` extracts the shared `@hivemind/acp-contract` schemas across Substrate and Steward.
