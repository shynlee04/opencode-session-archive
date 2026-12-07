---
id: ROADMAP
kind: roadmap
uri: hm://coding-projects/hivemind-substrate/roadmap
title: "Roadmap: hivemind-substrate"
status: active
updated: 2026-12-07
---

# Roadmap: hivemind-substrate

Updated: 2026-12-07. One row per phase; authoritative E4 Rev 2 requirements live in [`.planning/SPEC.md`](./SPEC.md) (`SPEC-E4-01` Rev 2, `approved`), UI contracts in [`.planning/UI-SPEC.md`](./UI-SPEC.md) (`UI-SPEC-E4-01` Rev 2, `approved`), deep-module design in [`.planning/architecture/CODEBASE-DESIGN-E4.md`](./architecture/CODEBASE-DESIGN-E4.md), and 25-object schema/IPC blueprint in [`.planning/architecture/CONTROL-PLANE-BLUEPRINT.md`](./architecture/CONTROL-PLANE-BLUEPRINT.md).
Status values: `planned`, `active`, `done`, `empty`, `superseded`, `deferred`.

---

## E4 Dual-Engine Connected Ecosystem Control Plane (`engineering_verified` / `uat_pending` — `E4.1..E4.5` at `057f190`; Rev 2 `E4.6` landed at `HEAD 41a0ed2`, cleared via `SPEC-REVIEW-E4-REV2.md` `PASS` & accepted `ADR-014`)

- **PM lens:** Unite a **calm, active-session-bound 3-tab Desktop Control Center** (`1:Trajectory`, `2:Map` interactive SVG/HTML relationship canvas, `3:Setup` installed-only global wiring + `[Prefetch Models]`, plus universal Click-to-`@ Mention` `ComposerNote` chips across native & Steward providers — zero living-artifact chains, raw bash dumps, or duplicate session/workstream lists) with a **true 5-law connected dual-engine ecosystem (`EQL-1..EQL-5`)**: **Engine A** (Git-blob-SHA-cached polyglot Code/Contract/Test Atlas + Two-Tier 9-family `LivingArtifact` ecosystem + passive multi-lane `VerificationReceipt` capture), **Engine B** (1-to-1 mirror-collapsed `ExecutionTree` + nested `WorkflowLoop` nodes + `TurnAnchor` & `TaskDispatch` anchors + 6-factor staleness/conflict + `/atomic-git-commit` attribution + 6-signal Stage-Boundary Auto-Split with durable `HandoffBundle`), **MemPalace Local Vector Memory** (`vectors.sqlite` with working out-of-the-box local embeddings `with_vec > 0` + `< 50 ms` batched Wing-scoped hybrid search), and **Terminal-First + Plain-NL 4-Tool MCP + 4-Skill Pack**.
- **Depends on:** Owner HITL decisions `D-E4-1..D-E4-8` (`decisions.tsv` `#24`), `RF-SUB-12` `GO`, `SPEC-REVIEW-E4.md` (`PASS`), accepted [`ADR-009..013`](./architecture/INDEX.md), post-`E4.5` forensic audit [`RF-SUB-13`](./research/RF-SUB-13-pure-code-adversarial-and-live-stress-audit.md), owner Rev 2 mandate `D-E4-9` (`decisions.tsv` `#26`), independent `spec-review` Pass #2 **`PASS`** ([`SPEC-REVIEW-E4-REV2.md`](./reviews/SPEC-REVIEW-E4-REV2.md)), and accepted [`ADR-014`](./architecture/ADR-014-session-bound-trajectory-canvas-mention-and-ecosystem-truth.md).

| Phase | Slug | Prefix | Vertical Slice / Focus | Status | Depends on | Requirements |
|---|---|---|---|---|---|---|
| `E4.1` | `observers-sqlite-hygiene-and-passive-receipts` | `E41` | 5-timestamp liveness (`time_busy > coalesce(time_idle,-1)`, `6h` ceiling, protobuf `f5/f6/f17/f8.1/f8.2`, `subagents/*.json`, `killed=1`), 1:1 mirror collapse, `auto_vacuum=INCREMENTAL` + bounded FTS5, unified noise rules, zero `eager:true`/`alwaysLoad`, layering-clean passive multi-lane `VerificationReceipt` + `LearnedPattern` | `engineering_verified` | `SPEC-REVIEW-E4.md` (`PASS`) | `REQ-E4-01`, `REQ-E4-02`, `REQ-E4-03`, `REQ-E4-12` |
| `E4.2` | `code-atlas-living-artifacts-and-ecosystem-ddl` | `E42` | Engine A Git-blob-SHA Code Atlas (`blob_parse_cache` + `worktree_file_entry`), Two-Tier `ModuleBoundary`, filtered `CoChangeEdge`, 9-family `LivingArtifact` + `classification_tag` + `DocFactVerdict`, `user_version < 4` atomic cutover (`25`-object DDL incl. `vectors.sqlite` DDL), `CONTROL-PLANE-BLUEPRINT.md` + `test/boundaries.test.ts` migration, staged `doctor --ecosystem --strict` (`J1`) | `engineering_verified` | `E4.1` | `REQ-E4-04`, `REQ-E4-05`, `REQ-E4-12` |
| `E4.3` | `nested-loops-staleness-autosplit-and-handoff` | `E43` | Engine B nested `WorkflowLoop`s, `TurnAnchor`/`TaskDispatch`, ambiguity-safe `<project>/<ws>/<stage>#<seq>`, 6-factor `MultiFactorStaleness` + `ConflictVerdict`, `/atomic-git-commit` trailers, 6-signal Auto-Split (mid-burst guarded), durable raw-Markdown `HandoffBundle` (`J2`, `J3`-backend) | `engineering_verified` | `E4.2` | `REQ-E4-06`, `REQ-E4-07`, `REQ-E4-12` |
| `E4.4` | `vector-memory-palace-warmup-mcp-and-skills` | `E44` | `vectors.sqlite` `Int8Array` exact scan, `LocalEmbedder` (`onnxruntime-node` CPU + `@huggingface/tokenizers` / Ollama / offline FTS5+trigram), dual `Tunnel`s, 4-signal relevance-gated RRF (`theta_vec = 0.25`), Dual Main/Subagent Warm-Up (`instructions.entry.put` + `synthetic` `resume:false`), strict 4-tool MCP (`ctx.mcp.transform`), 4 shipped `.agents/skills/**` skills (`J4`) | `engineering_verified` | `E4.3` | `REQ-E4-08`, `REQ-E4-09`, `REQ-E4-12` |
| `E4.5` | `workstream-desktop-gui-packaging-and-docs` | `E45` | Initial 2-tab Desktop GUI bridge, `DaemonIpc`, `busy`+toasts, `PromptInput.FileAttachment[]` + unsent-image notice, Node/Bun CLI launcher (`bin/hivemind.mjs`), Diátaxis docs (`J3`-GUI; primary tabs superseded by `E4.6`) | `engineering_verified` | `E4.4` | `REQ-E4-10`, `REQ-E4-11`, `REQ-E4-12` |
| `E4.6` | `session-trajectory-canvas-and-ecosystem-truth` | `E46` | Active-session-bound `1:Trajectory` (default-collapsed turns/loops/subagent I/O + related cross-harness runs + blank-session 4-layer Recent Human Sessions picker), interactive SVG/HTML `2:Map` canvas + docked inspector, clean `3:Setup` (installed-only + `--global` + `[Prefetch Models]`), universal Click-to-`@ Mention` `ComposerNote` chips (native & Steward), full `EQL-1..EQL-5` live-DB, batched `< 50 ms` search, `with_vec > 0` local vectors, fail-closed `X-Hivemind-Repo` HTTP MCP, hook/CLI/MCP parity, plain-NL skills, dead-code deletion (`03600b4..8689c25`), & `verify-hivemind-substrate` Drives A–D (`41a0ed2`) (`J5`, `S15..S20`, `ADR-014`) | `engineering_verified` (`uat_pending`) | `E4.5`, `SPEC-REVIEW-E4-REV2.md` (`PASS`) | `REQ-E4-13`, `REQ-E4-14`, `REQ-E4-11`, `REQ-E4-12` |

---

## E3 Repo/Git-First Multi-Project Control Plane & Desktop Control Center (`superseded` by `E4` / `SPEC-E4-01`)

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
