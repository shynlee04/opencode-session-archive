---
id: ROADMAP
kind: roadmap
uri: hm://coding-projects/hivemind-substrate/roadmap
title: "Roadmap: hivemind-substrate"
status: active
updated: 2026-12-06
---

# Roadmap: hivemind-substrate

Updated: 2026-12-06. One row per phase; authoritative E3 requirements live in [`.planning/SPEC.md`](./SPEC.md) (`SPEC-E3-01`), UI contracts in [`.planning/UI-SPEC.md`](./UI-SPEC.md) (`UI-SPEC-E3-01`), and deep-module seams in [`.planning/architecture/CONTROL-PLANE-BLUEPRINT.md`](./architecture/CONTROL-PLANE-BLUEPRINT.md).
Status values: `planned`, `active`, `done`, `empty`, `superseded`, `deferred`.

---

## E4 Dual-Engine Connected Ecosystem Control Plane (`planned` — Decisions `D-E4-1..D-E4-8` Ratified; Pre-`E4.4` ONNX Spike & `SPEC-E4-01` Authorized)

- **PM lens:** Replace E3's hollow write-waiting control plane (falsified in live UAT, [`RF-SUB-11`](./research/RF-SUB-11-live-session-forensics-and-e3-premise-failure.md)) with a connected, zero-orphan dual-engine ecosystem (`EQL-1..EQL-5`) feeding terminal-native atomic Markdown views (`~/.hivemind/projects/<slug>/`), a shipped 4-skill cross-platform `.agents/skills/**` pack, a MemPalace-inspired local vector memory palace (`vectors.sqlite`) powering Main & Subagent L0/L1 Session Warm-Up, a strict `4`-tool cross-platform MCP surface (`hivemind_orient`, `hivemind_search`, `hivemind_traverse`, `hivemind_record`), and a slim Workstream/Loop/Artifact Desktop mirror: **Engine A** (Git-blob-SHA-cached polyglot Code/Contract/Test Atlas + Two-Tier `LivingArtifact` ecosystem covering multi-level `PRD -> Epic -> Arch -> Spec -> Plan -> Ticket <-> GitHub`, nested `AGENTS.md`/`GLOSSARY.md`, `gsd-core` & `mattpocock/skills` living artifacts + passive multi-lane `VerificationReceipt` capture) and **Engine B** (1-to-1 mirror-collapsed `ExecutionTree` + nested `WorkflowLoop` nodes spanning orthogonal `orchestration_pattern` (`/teamwork`/`/boost`/`/swarm`/`/workflow`) & `loop_kind` (`tdd`/`debug`/`review_remediate`/`uat`) + `TurnAnchor` & `TaskDispatch` anchors + 6-factor staleness/conflict propagation + `/atomic-git-commit` attribution + 6-signal Stage-Boundary Auto-Split with durable `HandoffBundle` attachments). See [`PRODUCT-REDESIGN-E4.md`](./architecture/PRODUCT-REDESIGN-E4.md), [`DOMAIN-MODEL-E4.md`](./architecture/DOMAIN-MODEL-E4.md), [`CODEBASE-DESIGN-E4.md`](./architecture/CODEBASE-DESIGN-E4.md), and proposed [`ADR-009..013`](./architecture/INDEX.md).
- **Slices (Preview — not yet ticketed until `SPEC-E4-01` independent review):** `E4.1` (Truthful 5-timestamp observers, `< 15 MB` DB hygiene, passive multi-lane receipts, zero `eager: true`) -> `E4.2` (Engine A Code Atlas + Two-Tier `LivingArtifact` ecosystem w/ `covered_digest` & normalized `classification_tag` + `25`-object `EQL` strict validator) -> `E4.3` (Engine B nested `WorkflowLoop`s, `TurnAnchor`/`TaskDispatch`, stage namespacing, 6-factor staleness/conflict, commit attribution, 6-signal Auto-Split + durable `HandoffBundle`) -> `E4.4` (Local Vector Memory Palace `vectors.sqlite` + Daemon ONNX/Ollama/fallback cron, relevance-gated 4-signal RRF & Dual Structural/Semantic Tunnel Builder + Dual Main/Subagent Warm-Up + Strict 4-Tool Cross-Platform MCP via `ctx.mcp.transform` + Shipped 4-Skill `.agents/skills/**` Pack) -> `E4.5` (Workstream/Loop/Artifact Desktop mirror, unified CLI packaging/setup, Diátaxis docs).

---

## E3 Repo/Git-First Multi-Project Control Plane & Desktop Control Center (`active` as-built; live UAT failed -> redesigning in `E4`)

- **PM lens:** Give human engineering leads and multi-harness coding agents one truthful, KV-cache-safe control plane anchored on Repository + Git history under `~/.hivemind/` — delivering zero-pollution onboarding (`< 5 s` on `500k+` LOC repos without YAML frontmatter), 4 universal loopback HTTP/stdio MCP + `hivemind` CLI tools (`< 20 ms` p95), deduplicated cross-harness `ExecutionRun` trees (`>= 95%` Steward FK join), tamper-evident `VerificationReceipt`s, a truthful OpenCode Desktop Multi-Project Control Center (`1:Hub`, `2:Graph & DB`, `3:Setup & Harnesses`), and a quiet 4-signal `Auto-Split` `ComposerPill` (`suggest` default). **Success signal:** `0` KV-prefix mutations, `0` fabricated GUI statuses, `< 15 MB` multi-repo WAL, and `~28k` LOC of retired E1/E2 bloat cleanly deleted behind `archive/e2-baseline`. **Non-goals:** `WorkingSetValve`, `substrate.resolve`, TS-only AST/PageRank, raw transcript mirroring, mandatory YAML frontmatter, OpenTUI maintenance (`15` files retired), or Electron IDE duplication.
- **Architect lens:** Converge onto `packages/acp-contract/` (zero deps) plus 7 acyclic depth-2 deep modules with private `lib/` internals: `src/core/{index.ts,crypto.ts}` (browser-safe `index.ts`), `src/store/{index.ts,readonly.ts}` (`16` tables + `hivemind_fts`), `src/git-intel/index.ts`, `src/observers/index.ts` (`Adaptive Read-Only Opener` + Hybrid ACP Registry), `src/daemon/{index.ts,client.ts}` (`0600` `daemon.lock`/`daemon.json`/`token`, strict `Host` `403`, `/mcp`, `/api/*`, `/hooks/*`, `/events` SSE), `src/cli/index.ts` (`hivemind`), and `src/surfaces/{opencode.ts,gui.tsx}` (`main(ctx)` `Ipc.define({ id: "hivemind-substrate.daemon" })` + sync `setup(ctx)`).
- **Mudball guard:** `E3.1` lands `.dependency-cruiser.cjs` (`bun run lint:boundaries`) and migrated `test/boundaries.test.ts` AST rules as a **3-Wave Ratchet** (freezing all legacy E2 directories against new inbound imports and blocking `**/lib/**` reach-ins) **before** any Wave 2 observers or Wave 3 UI surfaces are authored. Once `E3.2` deletes 12 legacy backend dirs/files and `E3.3` deletes the remaining 6 legacy UI dirs/files, `E3.3` removes the temporary ratchet rules and leaves strict 7-module DAG enforcement permanently active.
- **Depends on:** Independent `spec-review` Pass #2 **`PASS`** ([`.planning/reviews/SPEC-REVIEW-E3.md`](./reviews/SPEC-REVIEW-E3.md)), accepted `ADR-007` & `ADR-008`, preserved `ADR-004` & `ADR-005`, Wave 0 stop-the-bleeding (`9995c7d`), and Spikes `S1`–`S4` (`RF-SUB-10`).

| Phase | Slug | Prefix | Vertical Slice / Focus | Status | Depends on | Requirements |
|---|---|---|---|---|---|---|
| `E3.0` | `wave-0-kv-cache-valve-protection` | — | Stop-the-bleeding landed at `9995c7d`: pin `archive/e2-baseline` (`e00d212`), disable `WorkingSetValve` auto-arming by default, expand `STEWARD_OWNED_PROVIDERS` to skip all 7 Steward providers | `done` | `SPEC-REVIEW-E3.md` (`PASS`) | Wave 0 gate |
| `E3.1` | `repo-git-first-core-and-zero-yaml-intel` | `E31` | Wave 1 (`VS-1`): `src/{core,store,git-intel,cli}/`, `"hivemind"` CLI (`init`, `rebuild`, `ingest-map`), `~/.hivemind/control-plane.sqlite`, passive `.git/` watch, `patch-id`, `O(dirty)` digest, opt-in `--portable` + secret/PII scrubber, `.dependency-cruiser.cjs` 3-Wave Ratchet freezing legacy E2 dirs | `engineering_verified` (`uat_pending`) | `E3.0` | `REQ-E3-01`, `REQ-E3-02`, `REQ-E3-03`, `REQ-E3-04`, `REQ-E3-12` |
| `E3.2` | `cross-harness-observers-mcp-and-receipts` | `E32` | Wave 2 (`VS-2`, `VS-3`): `src/observers/` (`Adaptive Read-Only Opener`, OpenCode + Antigravity + T3 + Tier-2 hooks + `ADR-005` ACP Registry, `step_type=23`, `StalenessVerdict`), refactored `src/daemon/{index.ts,client.ts}` (`/mcp` 4 tools, `/api/*`, `/hooks/*`, `/events` SSE), `VerificationReceipt` + `LearnedPattern`, `src/surfaces/opencode.ts`, cut over `index.ts` & server bundle, mass hard-delete 12 legacy backend dirs/files | `engineering_verified` (`uat_pending`) | `E3.1` | `REQ-E3-05`, `REQ-E3-06`, `REQ-E3-07`, `REQ-E3-08`, `REQ-E3-09`, `REQ-E3-12` |
| `E3.3` | `desktop-control-center-autosplit-and-cutover` | `E33` | Wave 3 (`VS-4`): `src/surfaces/gui.tsx` (`main(ctx)` `Ipc.define({ id: "hivemind-substrate.daemon" })` + sync `setup(ctx)`), global `TitlebarItem`/`Slot["window.bottom"]`/Dialog, 3-tab `Panel(region:"side")`, 4-signal `Auto-Split` `ComposerPill`, `tsconfig.gui.json`, `scripts/build.ts`/`package.json`/`bin/install.mjs` cutover, hard-delete 6 remaining legacy UI dirs/files (incl. 15 OpenTUI files / `4,815` LOC), remove `.dependency-cruiser.cjs` ratchet | `engineering_verified` (`uat_pending`) | `E3.2` | `REQ-E3-10`, `REQ-E3-11`, `REQ-E3-12` |

---

## E2 Cross-Harness Dual-Persona Control Plane (`superseded` by `E3` / `SPEC-E3-01`)

> **Disposition (`2026-12-06`, `D2` / `ADR-007`):** All `17/17` tickets (`CTL0-01..CTL5-03`) reached `engineering_verified` (`363 pass, 1 skip, 0 fail`) and are preserved intact at local Git safety ref `archive/e2-baseline` (`e00d212`). Superseded in place by Epic `E3` (`SPEC-E3-01`) following live forensics (`RF-SUB-10`); reusable modules (`packages/acp-contract/`, SHA-256 attribution, polyglot co-change, Steward UTF-16BE `kv` decoder, ACP Registry, closeout gate, sanitizer) migrate into `E3.1`–`E3.3`.

| Phase | Slug | Prefix | Status | Depends on | Historical Spec / Artifacts |
|---|---|---|---|---|---|
| `E2.0` | `core-stabilization-and-steward-coexistence` | `CTL0` | `superseded` | — | `.planning/archive/e2/phases/core-stabilization-and-steward-coexistence/` (`engineering_verified`) |
| `E2.1` | `human-coordination-cockpit-and-nl-steering` | `CTL1` | `superseded` | `E2.0` | `.planning/archive/e2/phases/human-coordination-cockpit-and-nl-steering/` (`engineering_verified`) |
| `E2.2` | `cross-harness-handoff-and-acp-registry` | `CTL2` | `superseded` | `E2.0`, `E2.1` | `.planning/archive/e2/phases/cross-harness-handoff-and-acp-registry/` (`engineering_verified`) |
| `E2.3` | `agent-code-and-test-intelligence` | `CTL3` | `superseded` | `E2.0` | `.planning/archive/e2/phases/agent-code-and-test-intelligence/` (`engineering_verified`) |
| `E2.4` | `living-governance-kb-and-action-automation` | `CTL4` | `superseded` | `E2.1`, `E2.3` | `.planning/archive/e2/phases/living-governance-kb-and-action-automation/` (`engineering_verified`) |
| `E2.5` | `hybrid-daemon-rrf-recall-and-tier2-harnesses` | `CTL5` | `superseded` | `E2.2`, `E2.3`, `E2.4` | `.planning/archive/e2/phases/hybrid-daemon-rrf-recall-and-tier2-harnesses/` (`engineering_verified`) |

---

## E1 Unified Context & Working-Memory Substrate (`superseded` by `DEC-06`)

| Phase | Slug | Prefix | Status | Depends on | Historical Spec |
|---|---|---|---|---|---|
| `E1.1` | `trajectory-working-memory` | `TWM` | `superseded` | none | `.planning/archive/e1/phases/trajectory-working-memory/SPEC.md` |
| `E1.2` | `codebase-structural-graph` | `CSG` | `superseded` | `E1.1` | `.planning/archive/e1/phases/codebase-structural-graph/SPEC.md` |
| `E1.3` | `viewport-synthesis-compaction` | `VSC` | `superseded` | `E1.1`, `E1.2` | `.planning/archive/e1/phases/viewport-synthesis-compaction/SPEC.md` |

---

## Deferred

- **Post-MVP standalone browser Hub (`http://127.0.0.1:<port>/`):** Deferred beyond E3 MVP (`D6`, `ADR-008`) so Wave 3 focuses cleanly on the OpenCode Desktop Control Center and `hivemind` CLI; daemon loopback HTTP/SSE API stays decoupled so the browser Hub mounts cleanly without schema rework. Would join Epic `E3` / `E4`.
- **Post-Plan 05 sibling Steward `~15`-LOC unconditional loopback MCP passthrough (`D5`):** Deferred until `../hivemind-steward-oc-devin-dev` completes Plan 05 UAT (`REQ-E3-09`, `ADR-004`/`ADR-008`) to honor disjoint repo custody during Waves 1–2; bypasses all 3 subagent-bridge early returns behind a fast PID / `< 100 ms` `/health` guard. Would join `E3.2` / `E3.3` post-Plan 05 handoff.
