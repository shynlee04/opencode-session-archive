---
id: RESEARCH-INDEX
kind: research-index
uri: hm://coding-projects/hivemind-substrate/research/INDEX
title: "Hivemind Substrate Research & Evidential Prototype Index"
status: current
updated: 2026-12-07
---

# Research & Prototype Evidence Index (`hivemind-substrate`)

Master index separating **active `E4` redesign & post-`E4.5` forensic audits** and **as-built `E3` reference dossiers** from **archived `E1`/`E2` historical research** under [`.planning/archive/`](../archive/README.md).

## 1. Active & As-Built Research Dossiers (`E4` Redesign & `E3` Baseline)

| ID | Date | Tier | Focus & Key Verified Findings | File |
|---|---|---|---|---|
| **`RF-SUB-13`** | `2026-12-07` | **`active_e4_rev2`** | Pure-code reverse map (`159` files / `~58.4k` LOC at `HEAD 057f190`), live `71.0 MB` `control-plane.sqlite` + `2.45 MB` `vectors.sqlite` audit across all `25` objects (`EQL-1..5`), screenshot forensics (`WORKSTREAMS (101)`, `837/837` unclosed active workstreams, `437/437` null `living_artifact.workstream_id` cloned ~10k DOM rows, `0/3,621` embedded vectors, `1,479 ms` `tunnels.ts` `COUNT(*)` stall, `686 MB RSS` daemon, `GATE_REGRESSION` historical latch, `0` `handoff_bundle`/`learned_pattern`, HTTP 500 on 0-workstream handoff, `Antigravity` `Commit undefined: undefined`, `STEWARD_OWNED_PROVIDERS` silent dead zone, `2.1/10` pure-NL agent score), and basis for `ADR-014` (`1:Trajectory`, `2:Map`, `3:Setup` + Click-to-`@ Mention` + 5-law repairs). | [`RF-SUB-13-pure-code-adversarial-and-live-stress-audit.md`](./RF-SUB-13-pure-code-adversarial-and-live-stress-audit.md) |
| **`RF-SUB-12`** | `2026-12-06` | **`active_e4_redesign`** | Pre-`E4.4` Bun ONNX Local Embedder Spike (`D-E4-7` confirmed **`GO`**): `onnxruntime-node@1.30.0` (`device: "cpu"`) + `@huggingface/tokenizers` (`600 KB`, zero `511 MB` `@huggingface/transformers` hard bloat) on `bun@1.4.5` macOS `arm64`: `67.02 ms` cold load, `1.63 ms` p50 single-query, `5.18 ms/chunk` sequential (`device: "coreml"` rejected at `83.8 ms`), `numThreads: 1` WASM fallback caveat (`numThreads: 4` regresses 3.8x), `int8` `maxCosineAbsError = 0.001824`, `100%` top-5 overlap, `R@5 = 1.000`, `MRR = 1.000`, and `theta_vec = 0.25` relevance gate floor. | [`RF-SUB-12-bun-onnx-embedder-spike.md`](./RF-SUB-12-bun-onnx-embedder-spike.md) |
| **`RF-SUB-11`** | `2026-12-06` | **`active_e4_redesign`** | Live UAT forensics across `session-1.json` (`quiet-engine`, 5 turns, 3 audits) & `session-2.json` (`cosmic-rocket`, 7 turns, 4 children), read-only `opencode.db` temporal trace (`2026-12-06`, `11` roots across both repos + parent workspace `kind-cabin`, `calm-comet` 39-child / `11`-commit loop, `0` live-busy vs `1,293` phantom `"running"`), Antigravity `/teamwork`/`/boost`/`brain/` vs `29` manual exports (`148.98 MiB`), backend audit of 4 screenshots (`Behind (clean)` bleed, `work_unit=0`, `0/680` attributed commits, `module_node=1`, `69.7 MB` FTS churn, `handoff.ts` + `composer-pill.tsx:360` bugs, `agy 1.5.25` eager MCP drop), and real `opencode@v2` `913k`-LOC Atlas benchmark (`286–838 ms` cold / `2.24 ms` inc / `2.66 MB` DB). | [`RF-SUB-11-live-session-forensics-and-e3-premise-failure.md`](./RF-SUB-11-live-session-forensics-and-e3-premise-failure.md) |
| **`RF-SUB-10`** | `2026-12-06` | `e3_as_built` | Epic `E3` architecture remediation & structural gates: `dependency-cruiser@18.9.0` Rule 1 (`^src/[^/]+/`) + 5 Bun/ESM/TS fixes, OpenCode `v2.4.4` `oc://renderer` sandbox & `main(ctx)` `Ipc.define`, clean-room `t3code`/`hivemind-steward`/`opencode-v2` patterns, single `GLOSSARY.md` verdict, and 6 structural enforcement rules. | [`RF-SUB-10-e3-architecture-remediation-and-patterns.md`](./RF-SUB-10-e3-architecture-remediation-and-patterns.md) |

## 2. Archived Historical Research Dossiers (`E1` & `E2`)

| ID | Date | Epic | Focus & Key Historical Findings | Archived File |
|---|---|---|---|---|
| `RF-SUB-09` | `2026-12-04` | `archived_e2` | PM/UX baseline audit, Dual-Persona redesign, vertical slices `VS-1..VS-5`, `DEC-01..DEC-06` settlement. | [`archive/e2/research/RF-SUB-09`](../archive/e2/research/RF-SUB-09-pm-ux-pivot-and-dec-settlement.md) |
| `RF-SUB-08` | `2026-12-04` | `archived_e2` | ACP Agents Registry (`46` agents, `41/41` `v1-verified`, `98/135` `sha256` pins, `quarantine.json`) vs quantified Steward audit -> `ADR-005` Hybrid strategy. | [`archive/e2/research/RF-SUB-08`](../archive/e2/research/RF-SUB-08-acp-registry-vs-steward.md) |
| `RF-SUB-07` | `2026-12-04` | `archived_e2` | Four-layer E2 architecture (`L1–L4`), `Command -> Outbox` DDL, 8-harness normalization matrix. | [`archive/e2/research/RF-SUB-07`](../archive/e2/research/RF-SUB-07-four-layer-substrate-architecture-and-directives.md) |
| `RF-SUB-06` | `2026-12-04` | `archived_e2` | Neutral 3-way form-factor evaluation (`FF1` vs `FF2` vs `FF3` Hybrid Daemon). | [`archive/e2/research/RF-SUB-06`](../archive/e2/research/RF-SUB-06-form-factor-and-stack-evaluation.md) |
| `RF-SUB-05` | `2026-12-04` | `archived_e2` | OpenCode GUI/TUI/Server/SDK/Client docs, ACP v1 vs v2, T3 Code, Claude/Cursor/Codex interfaces, prompt-cache benchmarks, macOS `bun:sqlite` lock. | [`archive/e2/research/RF-SUB-05`](../archive/e2/research/RF-SUB-05-external-ecosystem-sdk-acp-t3-benchmarks.md) |
| `RF-SUB-04` | `2026-12-04` | `archived_e2` | E1 codebase audit, Steward `NATIVE_CONSUMED_KEY` collision, `session_part` & `kv` read-only forensics. | [`archive/e2/research/RF-SUB-04`](../archive/e2/research/RF-SUB-04-salvage-retire-steward-and-host-stores.md) |
| `RF-SUB-03` | `2026-10-20` | `archived_e1` | E1 premise attack & design space (`ensureSyncedDb` full-table rebuild on read, blob-persistence bugs). | [`archive/e1/research/RF-SUB-03`](../archive/e1/research/RF-SUB-03-premise-attack-and-design-space.md) |
| `RF-SUB-02` | `2026-10-20` | `archived_e1` | Live E1 archive recall reality check (`122 MiB`, `milestone` 0 rows). | [`archive/e1/research/RF-SUB-02`](../archive/e1/research/RF-SUB-02-archive-recall-reality-check.md) |
| `RF-SUB-01` | `2026-10-20` | `archived_e1` | E1 orchestrator call forensics (`valve` ignored `7/7`, `archive.persist` `29x` no-ops). | [`archive/e1/research/RF-SUB-01`](../archive/e1/research/RF-SUB-01-orchestrator-substrate-call-forensics.md) |

## 3. Historical Wave 2 Evidential Prototypes (Verified)

| Prototype | Path | Automated Command | Measured Evidence |
|---|---|---|---|
| **Human Coordination Cockpit** | [`prototype/human-cockpit/`](../../prototype/human-cockpit/README.md) | `bun test prototype/human-cockpit/` | `8 pass, 0 fail`, strict `tsc` exit `0`; `0` banned mechanical strings; `ADR-005` `quarantine.json` + 3-state integrity + dynamic catalog NL steering. |
| **Agent Intel & Daemon WAL** | [`prototype/agent-intel-daemon/`](../../prototype/agent-intel-daemon/README.md) | `bun test prototype/agent-intel-daemon/verify.test.ts` | `8 pass, 0 fail`, strict `tsc` exit `0`; read-only `session_part` + `kv` decoding, `< 0.1 ms` cache-safe hook, single-writer WAL concurrency, and `ADR-005` dialect isolation. |

## 4. Primary External & Sibling References

- **Sibling Execution Plane (Read-Only):** `../hivemind-steward-oc-devin-dev`
- **Local Cached Reference Checkouts (`~/.local/share/opencode/repos/`):** `anomalyco/opencode@v2`, `anomalyco/opentui@main`, `pingdotgg/t3code@main`, `agentclientprotocol/agent-client-protocol@main`, `agentclientprotocol/typescript-sdk@main`, `agentclientprotocol/registry@main`.
