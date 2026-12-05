---
id: RESEARCH-INDEX
kind: research-index
uri: hm://coding-projects/hivemind-substrate/research/INDEX
title: "Hivemind Substrate Research & Evidential Prototype Index"
status: current
updated: 2026-12-06
---

# Research & Prototype Evidence Index (`hivemind-substrate`)

Master index linking all primary-source research dossiers (`RF-SUB-01..10`), Wave 2 runnable validation prototypes, and external primary references backing [`SPEC.md`](../SPEC.md) (`SPEC-E3-01`, superseding `SPEC-CTL-01`), [`CONTROL-PLANE-BLUEPRINT.md`](../architecture/CONTROL-PLANE-BLUEPRINT.md), and [`ADR-004..008`](../architecture/ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md).

## 1. Research Dossiers

| ID | Date | Focus & Key Verified Findings | File |
|---|---|---|---|
| `RF-SUB-01` | `2026-10-20` | Orchestrator call forensics (`ses_ead1e4d2...`, `ses_eae28df6...`): 41 substrate calls, `valve` output ignored 7/7, `archive.persist` 29x no-ops. | [`RF-SUB-01-orchestrator-substrate-call-forensics.md`](./RF-SUB-01-orchestrator-substrate-call-forensics.md) |
| `RF-SUB-02` | `2026-10-20` | Live archive recall reality check (`index.sqlite` 122 MiB, `1,009` sessions): `milestone` 0 rows, `delegation_turn.response_blob` missing from FTS5. | [`RF-SUB-02-archive-recall-reality-check.md`](./RF-SUB-02-archive-recall-reality-check.md) |
| `RF-SUB-03` | `2026-10-20` | Premise attack & design space: `ensureSyncedDb` full-table `DELETE` rebuild on read, `persistBlobsToDisk: false` on auto-prune, hardcoded 2-bug-string decision regexes. | [`RF-SUB-03-premise-attack-and-design-space.md`](./RF-SUB-03-premise-attack-and-design-space.md) |
| `RF-SUB-04` | `2026-12-04` | Codebase audit (`24,420` LOC, `9` `>=1,000`-LOC files), Steward hook collision (`NATIVE_CONSUMED_KEY`), `2.0.32 -> 2.4.2` / `0.5.17 -> 0.9.9` delta, read-only `opencode.db` (`6.4 GiB`, `87,220` `session_part` rows across `516` sessions, `5,905` `kv` rows) & `statev2.sqlite` (`14 MiB`). | [`RF-SUB-04-salvage-retire-steward-and-host-stores.md`](./RF-SUB-04-salvage-retire-steward-and-host-stores.md) |
| `RF-SUB-05` | `2026-12-04` | Live OpenCode GUI/TUI/Server/SDK/Client docs, ACP v1 vs v2 migration, T3 Code `Orchestrator -> EventSink -> EffectOutbox`, Claude Code/Cursor/Codex interfaces, BenchLM & Artificial Analysis (8-pt harness delta, prompt-cache sensitivity), macOS `bun:sqlite` `setCustomSQLite()` process lock, L1/L4 stack matrix. | [`RF-SUB-05-external-ecosystem-sdk-acp-t3-benchmarks.md`](./RF-SUB-05-external-ecosystem-sdk-acp-t3-benchmarks.md) |
| `RF-SUB-06` | `2026-12-04` | Neutral 3-way form-factor evaluation (`FF1` OpenCode Plugin vs `FF2` Standalone T3-Like App vs `FF3` Hybrid Daemon + Thin Plugin + Standalone UI via Phased Path A). | [`RF-SUB-06-form-factor-and-stack-evaluation.md`](./RF-SUB-06-form-factor-and-stack-evaluation.md) |
| `RF-SUB-07` | `2026-12-04` | Four-layer architecture (`L1–L4`), `Command -> Outbox` SQLite DDL (`trajectory_*`, `code_*`, `governance_*`, `kb_error_pattern`), 8-harness normalization matrix, `hm://` URIs, 3-way RRF (`k=60`). | [`RF-SUB-07-four-layer-substrate-architecture-and-directives.md`](./RF-SUB-07-four-layer-substrate-architecture-and-directives.md) |
| `RF-SUB-08` | `2026-12-04` | ACP Agents Registry (`46` agents, `41/41` matrix `v1-verified` under `PROTOCOL_VERSION = 1`, `98/135` `sha256` pins, `quarantine.json` client merge, `agy 1.5.23` vs `1.5.2 .par`) vs quantified Steward audit (`148` `src/` files / `39,569` LOC, ~40% load-bearing vs ~60% bloat); Hybrid complement + `@hivemind/acp-contract` verdict. | [`RF-SUB-08-acp-registry-vs-steward.md`](./RF-SUB-08-acp-registry-vs-steward.md) |
| `RF-SUB-09` | `2026-12-04` | PM/UX baseline audit (`.planning/screenshots/Screenshot 2026-12-04 at 03.31.20.png`, `tui.tsx`, `src/tui/*`), Dual-Persona redesign, vertical slices `VS-1..VS-5`, `DEC-01..DEC-06` settlement & Wave 2 prototype plan. | [`RF-SUB-09-pm-ux-pivot-and-dec-settlement.md`](./RF-SUB-09-pm-ux-pivot-and-dec-settlement.md) |
| `RF-SUB-10` | `2026-12-06` | Epic `E3` architecture remediation & patterns: `dependency-cruiser@18.9.0` Rule 1 (`^src/[^/]+/`) + 5 Bun/ESM/TS fixes, OpenCode `v2.4.4` `oc://renderer` sandbox & `main(ctx)` `Ipc.define` (4 bundler/runtime traps, Steward symbol anchors), clean-room `t3code`/`hivemind-steward`/`opencode-v2` patterns, `111`-file TS/TSX + `38`-file `test/` + `57`-file WIP inventory & `BR-1..BR-10` blast-radius ledger, single `GLOSSARY.md` verdict, `verify.sh` `.local-builds/` diagnosis, and 6 structural enforcement rules. | [`RF-SUB-10-e3-architecture-remediation-and-patterns.md`](./RF-SUB-10-e3-architecture-remediation-and-patterns.md) |

## 2. Wave 2 Evidential Prototypes (Verified)

| Prototype | Path | Automated Command | Measured Evidence |
|---|---|---|---|
| **Human Coordination Cockpit** | [`prototype/human-cockpit/`](../../prototype/human-cockpit/README.md) | `bun test prototype/human-cockpit/` | `8 pass, 0 fail` (`1,029 expect()`), strict `tsc` exit `0`; `0` banned mechanical strings at `100x32` & `120x36`; `46` `registry@main` + `41/41` `v1-verified` matrix + explicit `quarantine.json` merge + 3-state `integrityPolicy` + `agy 1.5.23` override; dynamic catalog NL steering & `< 1,200`-tok handoff (`0` foreign IDs); honest verified vs claimed outcome separation. |
| **Agent Intel & Daemon WAL** | [`prototype/agent-intel-daemon/`](../../prototype/agent-intel-daemon/README.md) | `bun test prototype/agent-intel-daemon/verify.test.ts` | `8 pass, 0 fail` (`85 expect()`), strict `tsc` exit `0`; `msg_23c839da9001xj2fYgwCYznv35` (`48` parts) + `200` Steward `kv` bindings read-only (`0` host writes); `context` hook `0.0702 ms` p95 (`NATIVE_CONSUMED_KEY` intact, byte-identical `system[0]`, `51` tok `instructions.entry`); `intel.*` (`5` real `estimateTokens` dups, `9` monoliths, `55` tok JIT footer, loud errors, `verifyCloseoutReceipt`); `setCustomSQLite` (`3.54.1`) + WAL `0` `SQLITE_BUSY` & `0.413 ms` p95 RRF; 3-state `ArtifactIntegrityVerdict`, `quarantine.json` merge, `v1-verified` probe label, and client-resolved `RegistryHarnessId` dialect isolation proved. |

## 3. Primary External & Sibling References

- **Sibling Execution Plane (Read-Only):** `../hivemind-steward-oc-devin-dev` (`.planning/SPEC.md`, `src/protocol/`, `src/core/`, `src/delegation/native-registration.ts`, `node_modules/@opencode/plugin@2.4.2`).
- **Local Cached Reference Checkouts (`~/.local/share/opencode/repos/`):** `anomalyco/opencode@v2` (`4617210822`), `anomalyco/opentui@main` (`81983f305f`), `pingdotgg/t3code@main` (`7b7ca65f9a`), `agentclientprotocol/agent-client-protocol@main` (`2c5a7601e8`), `agentclientprotocol/typescript-sdk@main` (`89a878b231`), `agentclientprotocol/registry@main` (`127ea13`).
- **Live Fetched Docs (`2026-12-04`):** `opencode.ai/docs/build/{plugins/gui,plugins/cli,plugins/server,sdk,client}`, `agentclientprotocol.com/{get-started/registry,protocol/v2/migration}`, `cdn.agentclientprotocol.com/registry/v1/latest/registry.json`, `t3.codes/docs/providers-acp`, Claude Code/Cursor/Codex docs, `benchlm.ai`, `artificialanalysis.ai`.
