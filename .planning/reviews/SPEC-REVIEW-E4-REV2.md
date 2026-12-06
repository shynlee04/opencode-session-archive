---
id: SPEC-REVIEW-E4-REV2
kind: spec-review
uri: hm://coding-projects/hivemind-substrate/reviews/SPEC-REVIEW-E4-REV2
title: "Independent Specification Review — Epic E4 Rev 2 (SPEC-E4-01 Rev 2, UI-SPEC-E4-01 Rev 2 & ADR-014)"
status: pass
date: 2026-12-07
epic: E4
verdict: PASS
baseline_commit: 057f190
---

# Independent Specification Review (`SPEC-E4-01` Rev 2, `UI-SPEC-E4-01` Rev 2 & `ADR-014`)

- **Pass #2 Verdict (`2026-12-07`):** **`PASS`** (`0` blocking findings, `0` major findings, `1` minor editorial typo in `ADR-014` line 70 fixed on acceptance) *(Pass #1 returned **`FAIL`** with `5` blocking findings + `4` non-blocking notes — all `9/9` verified resolved in Pass #2)*.
- **Verified Baseline:** `main` @ `057f190` (`27/27` `test/boundaries.test.ts` passing, `0` volatile sibling line citations across `ADR-007..014` and `CONTROL-PLANE-BLUEPRINT.md`, `0` `GLOSSARY.md` purity leaks).
- **Scope Audited:** `.planning/SPEC.md` (`SPEC-E4-01` Rev 2: `REQ-E4-13`, `REQ-E4-14`, `J5`, `S15..S20`), `.planning/UI-SPEC.md` (`UI-SPEC-E4-01` Rev 2: `1:Trajectory`, `2:Map`, `3:Setup` + Click-to-`@ Mention` `ComposerNote` chips), `.planning/architecture/ADR-014-session-bound-trajectory-canvas-mention-and-ecosystem-truth.md`, `.planning/architecture/{PRODUCT-REDESIGN-E4,DOMAIN-MODEL-E4,CODEBASE-DESIGN-E4,CONTROL-PLANE-BLUEPRINT,INDEX}.md`, `.planning/research/RF-SUB-13-pure-code-adversarial-and-live-stress-audit.md`, `GLOSSARY.md`, `.planning/{PROJECT,ROADMAP,STATE}.md`, `docs/agents/{artifacts,domain}.md`, `.dependency-cruiser.cjs`, and `test/boundaries.test.ts`.
- **Reviewer Boundary:** Strictly read-only review; zero production or test files modified.

---

## Pass #1 (`FAIL`) -> Pass #2 (`PASS`) Resolution Ledger

### Blocking Findings (`5 / 5` Resolved)

| # | Pass #1 Blocking Finding | Pass #2 Verification | Status |
|---|---|---|---|
| **B1** | **Unreconciled Rev 1 GUI ghosts (`1:Workstreams` / `Living Artifact Chains`):** Sections in `SPEC.md`, `PRODUCT-REDESIGN-E4.md`, `CODEBASE-DESIGN-E4.md`, and `CONTROL-PLANE-BLUEPRINT.md` still described `1:Workstreams` and `Living Artifact Chains` as active Desktop surfaces without supersession notices. | All Rev 1 GUI clauses explicitly marked superseded by Rev 2 (`1:Trajectory`, `2:Map`, `3:Setup`, Click-to-`@ Mention`, Journey `J5`, `REQ-E4-13`, `ADR-014`) across `SPEC.md`, `UI-SPEC.md`, `PRODUCT-REDESIGN-E4.md`, `CODEBASE-DESIGN-E4.md`, and `CONTROL-PLANE-BLUEPRINT.md`. | **RESOLVED** |
| **B2** | **Unindexed `commit_batch` `committed_at DESC` sort (`TEMP B-TREE` risk under `EQL-5`):** Switching `queries.ts` from `seq_order DESC` to `committed_at DESC` lacked a matching composite index in the authoritative DDL and hot-query audit. | Added additive index `idx_commit_batch_project_time` on `commit_batch(project_id, committed_at DESC)` in `CONTROL-PLANE-BLUEPRINT.md`, `CODEBASE-DESIGN-E4.md`, `SPEC.md`, and `ADR-014` (`EXPLAIN QUERY PLAN` `0` `TEMP B-TREE` sorts, preserving exact `25` canonical SQLite objects). | **RESOLVED** |
| **B3** | **Mixed vector-space dot products & stalled fallback-to-ONNX upgrade:** Introducing an out-of-the-box zero-dep local dense fallback alongside `onnx:all-MiniLM-L6-v2-int8` risked mixing incompatible vector spaces or stranding chunks on fallback vectors after prefetch. | Locked canonical `fallback:local-dense-384` (384-dim signed random-projection / char-3-gram+token hash int8, `theta_vec_fallback = 0.20` distinct from ONNX/Ollama `theta_vec = 0.25`), mandated `+embed_model = ?` isolation in `searchVectorPalaceExact` (unary `+` preserving `idx_memory_chunk_wing`/`idx_memory_chunk_room`), and mandated `UPDATE memory_chunk SET embed_status = 'pending' WHERE embed_model IS NULL OR embed_model != ?` on embedder promotion / `POST /api/models/prefetch`. | **RESOLVED** |
| **B4** | **`ComposerPill` slim-`/hub` break & orphaned `DaemonIpc` methods:** Removing `work_units`/`notes`/`modules`/`docs` from `/hub` left `ComposerPill`'s data source and `getOrientChip` / `reassignWorkstream` / `runImpactedTests` callers unspecified, and `handleContinueHereAttach` still called `sanitizeHumanText()`. | Bound `ComposerPill` explicitly to active `SessionTrajectory` + slim `/hub` (`project`, `worktrees`, `material_deltas`, `patterns`, `active_staleness`, `receipt_health`, `active_count`, `closeout_gate`, `setup`), switched `handleContinueHereAttach` to newline-preserving `sanitizeHumanMarkdown()`, retired all `3` obsolete IPC methods (`queryGraph`, `evaluateAutoSplit`, `getOrientChip`), and mapped explicit UI callers for all `13` live zero-orphan `DaemonIpc` methods (wiring `reassignWorkstream` and `runImpactedTests` into `1:Trajectory`'s compact header). | **RESOLVED** |
| **B5** | **Unspecified zero-DDL child subagent I/O storage & blank-session HTTP `404` trap:** Subagent input/output expansion lacked a zero-DDL storage binding, and `GET /api/projects/:id/sessions/:sessionId/trajectory` risked returning `404` on brand-new 0-turn sessions. | Specified zero-DDL persistence in existing `turn_anchor(run_id = child_run_id, turn_seq = 1)` (with `execution_run.depth = 0` root filtering in workstream/loop aggregators and `deliverable_card_path`/`hivemind_fts` fallback) and locked `HTTP 200` `{ ok: true, state: "blank", project_id, session_id, trajectory: null, pulse, recent_sessions, canvas }` for empty/unobserved `sessionId` (reserving `HTTP 404` strictly for unknown `projectId`). | **RESOLVED** |

### Non-Blocking Notes (`4 / 4` Resolved)

| # | Pass #1 Non-Blocking Note | Pass #2 Verification | Status |
|---|---|---|---|
| **N1** | **Layering-clean `record-ops` / `commands-record` unification:** Avoid moving SQLite helpers into browser-safe `src/core/` or reaching into `src/daemon/lib/*` from `src/cli/`. | Pure record argument normalization placed in `src/core/index.ts`; shared SQLite record executor exported from depth-2 `src/daemon/index.ts` and consumed by both HTTP MCP (`record-ops.ts`) and offline CLI (`commands-record.ts`) per `.dependency-cruiser.cjs`. | **RESOLVED** |
| **N2** | **Honest separation of automated fixtures, live proofs, and human UAT in `E4.6`:** Do not conflate unit gates with live DB drives or human acceptance. | `SPEC-E4-01` §7 `E4.6` cleanly separates (1) automated fixture checks (`bun run prepublishOnly`), (2) opt-in live runtime proofs (`ARCHIVE_REAL_DB=1`, `< 20 ms` trajectory, `< 50 ms` Wing search, `with_vec > 0`, `doctor --ecosystem --strict`), and (3) human Desktop UAT (`UAT_PENDING` -> `DONE` only on owner acceptance). | **RESOLVED** |
| **N3** | **`ADR-014` doc-consistency guard in `test/boundaries.test.ts`:** `checkE4DocConsistency` currently checks `ADR-007..013`. | `ADR-014` grep-verified `0` volatile sibling line citations today; wiring `adr014` into `test/boundaries.test.ts` is explicitly scheduled in `E4.6` (`E46-05`). | **RESOLVED** |
| **N4** | **Minor editorial count in `ADR-014` §2 Law 1 (`2 dead IPC methods` vs `3 obsolete IPC methods`):** Line 66 lists all `3` retired IPC methods (`queryGraph`, `evaluateAutoSplit`, `getOrientChip`), while line 70 still wrote `2 dead IPC methods`. | Polished during Stage 3 acceptance in `.planning/architecture/ADR-014-session-bound-trajectory-canvas-mention-and-ecosystem-truth.md`. | **RESOLVED** |

---

## Automated Boundary & Hygiene Verification (`main` @ `057f190`)

- `bun test test/boundaries.test.ts`: **`27 pass, 0 fail`** (`0` `doc-consistency-violation`s, `0` `GLOSSARY.md` leaks, `25/25` schema objects matched).
- Volatile sibling line citations (`hivemind-steward-oc-devin-dev/<path>:<line>`) across `ADR-007..014` and `CONTROL-PLANE-BLUEPRINT.md`: **`0`**.
- Production/test working tree delta during review: **`0` files modified**.

## Gate Clearance

`SPEC-E4-01` Rev 2, `UI-SPEC-E4-01` Rev 2, and `ADR-014` are **CLEARED (`PASS`)** for:
1. Promoting `ADR-014` from `proposed` -> **`accepted`** and `SPEC-E4-01` Rev 2 / `UI-SPEC-E4-01` Rev 2 from `review_pending` -> **`approved`**.
2. Slicing Phase `E4.6` (`session-trajectory-canvas-and-ecosystem-truth`) into disjoint tracer-bullet tickets (`E46-01..E46-05`) with Nyquist acceptance checks and LOC headroom plans.
