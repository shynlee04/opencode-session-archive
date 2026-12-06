---
id: ADR-010
kind: adr
uri: hm://coding-projects/hivemind-substrate/architecture/ADR-010
title: "Two-Axis Canonical Trajectory Graph, Turn & Subagent Prompt-Deliverable Anchors, 5-Timestamp Liveness & Automatic Stage Namespacing"
status: accepted
date: 2026-12-06
epic: E4
amends:
  - ADR-007
preserves:
  - ADR-004
  - ADR-005
evidence:
  - .planning/research/RF-SUB-11-live-session-forensics-and-e3-premise-failure.md
  - .planning/architecture/DOMAIN-MODEL-E4.md
  - .planning/architecture/CODEBASE-DESIGN-E4.md
---

# ADR-010: Two-Axis Canonical Trajectory Graph, Turn & Subagent Prompt-Deliverable Anchors, 5-Timestamp Liveness & Automatic Stage Namespacing

- **Status:** `accepted` — Accepted on `2026-12-06` following owner HITL ratification of `D-E4-1..D-E4-8`, pre-`E4.4` Bun ONNX spike confirmation ([`RF-SUB-12`](../research/RF-SUB-12-bun-onnx-embedder-spike.md)), and independent `spec-review` Pass #2 `PASS` ([`SPEC-REVIEW-E4.md`](../reviews/SPEC-REVIEW-E4.md)) on `SPEC-E4-01`. Extended by [`ADR-012`](./ADR-012-living-artifact-skills-nested-loops-and-ecosystem-laws.md) (nested `WorkflowLoop` nodes & 6-factor staleness/conflict propagation) and [`ADR-013`](./ADR-013-local-vector-memory-palace-warmup-and-minimal-mcp-surface.md) (local vector memory & dual main/subagent warm-up).
- **Date:** 2026-12-06
- **Amends / Partially Supersedes:** [`ADR-007`](./ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md) Layer 2 data model & observer rules (replaces flat un-named `execution_run` rows, write-waiting `work_unit = 0`, title-regex mode heuristics, live-HEAD overwriting on historical runs, and 1-flag liveness).
- **Preserves:** [`ADR-004`](./ADR-004-hybrid-daemon-and-steward-coplugin-boundary.md) (`DEC-02` Steward isolation), [`ADR-005`](./ADR-005-acp-registry-hybrid-and-tiered-harness-rollout.md) (Tiered 8-harness non-coupling), and `ADR-007`'s `Adaptive Read-Only Opener` + zero-transcript-mirroring discipline.

## Context

Forensic tracing of `session-1.json` (`quiet-engine`), `session-2.json` (`cosmic-rocket`), live `opencode.db` (`3,568` sessions, `calm-comet` with `39` subagents), live Antigravity DBs (`9263dbd4` `/teamwork`, `cfcca710` `/boost`, `cacd5312` stabilization), and `29` manual OpenCode exports ([`RF-SUB-11`](../research/RF-SUB-11-live-session-forensics-and-e3-premise-failure.md)) exposed why E3's Layer 2 produced `1,293` phantom `"running"` sessions, `0` work units, `0 / 680` attributed commits, and unusable flat cards:

1. **Broken Liveness & Cursor Math:** OpenCode V2 never clears `time_busy` on idle (`1,589` rows retain `time_busy`, while the sole row with `time_busy > coalesce(time_idle, -1)` is a 24-day-old crashed session `misty-rocket` -> `0` truly live-busy sessions), and `projectIdle` does not bump `time_updated`. Checking `time_busy > 0` before `time_idle` and polling `WHERE time_updated >= sinceMs` froze `1,291+` finished sessions in `"running"`. Meanwhile Antigravity `killed = 1` was ignored, `project-routes.ts` poisoned active repos with `Behind (clean)` from finished historical runs, and synthetic handoff runs stayed `"running"` forever.
2. **Dropped Structural Hierarchy & Real Model Identity:** Antigravity's real tree (`f5` parent, `f6` root, `f17` depth, `f8.1` `typeName`, `f8.2` `role`, `subagents/*.json`, `transcript.jsonl` executed model/tokens) was ignored (`model_ref = null`, `role = "subagent"`, raw UUID titles), while Steward `ses_fsub*` mirrors leaked `antigravity/nd-delegate` and duplicated parent/child rows.
3. **Missing Causal Spine (Human Turns & Subagent Input Prompts):** A single session like `quiet-engine` pivoted `5` times (rejecting 3 approaches), while `calm-comet` dispatched `39` role-typed subagents (`R1..R3`, `P1`, `W1A..W5D`, `Rev-*`, `W*-Fix`) whose **main-agent input prompts** cleanly encoded scope, stage, and file lease — yet E3 discarded both the human turn arc and subagent prompt-to-deliverable contracts.
4. **Zero Automatic Namespacing or `/atomic-git-commit` Attribution:** Sessions appeared as random animal slugs (`cosmic-rocket`) with zero link to development stages (`research`, `design`, `spec`, `implement`, `review`, `verify`, `commit`, `uat`), zero link to zero-commit workstreams (`work_unit = 0`), and `0 / 680` commits linked to the runs that authored them.

## Alternatives Considered

1. **Option A — Flat Session Archive + Manual `hivemind_record` WorkUnits (E3 Status Quo):** Proven failure (`0` work units, `0` attributed commits, blind on zero-commit `"Continue with..."`).
2. **Option B — LLM-Powered Session Classifier Running on Every Turn:** Requires external LLM credentials/spend on every poll, fails offline, and introduces non-deterministic naming churn.
3. **Option C — 100% Deterministic Two-Axis Trajectory Graph (`ExecutionTree` Collapse + `TurnAnchor` + `TaskDispatch` + Automatic `<project>/<workstream>/<stage>#<seq>` Namespacing + `/atomic-git-commit` Attribution) *(Proposed)*:** Zero LLM spend (`< 15 ms` incremental), immune to offline/quota issues, preserves verbatim `file:line` & prompt anchors, and works identically for zero-commit debates and commit-heavy AFK waves.

## Decision

1. **Enforce the 5-Timestamp Liveness, Duration & Immutable Historical Git Anchor Contract:**
   - Track `created_at` (`started_at`), `active_started_at`, `completed_at` (`ended_at`), `duration_ms`, `last_event_at`, plus immutable historical `start_head_sha` and `end_head_sha` (NEVER overwriting completed runs with live `HEAD`). Feed all temporal signals into [`ADR-012`](./ADR-012-living-artifact-skills-nested-loops-and-ecosystem-laws.md)'s 6-factor staleness & conflict engine (relationships, precedent loops, hierarchy, and concurrent writers — never timestamps alone).
   - OpenCode `running <=> time_busy > coalesce(time_idle, -1)` with cursor `max(time_updated, coalesce(time_idle, 0), coalesce(time_busy, 0))` + active-run re-verification.
   - Antigravity reads `killed`, protobuf `f5/f6/f17/f8.1/f8.2`, `brain/<parent>/.system_generated/subagents/<child>.json`, `transcript.jsonl` (actual model + tokens), and `annotations/<cid>.pbtxt` strictly read-only via `Adaptive Read-Only Opener`.
   - Synthetic handoff rows expire cleanly on target-session bind or `60s` TTL.
2. **Collapse Cross-Harness Mirrors 1-to-1 Before Storage/Display:**
   - Unify OpenCode root/child + Steward `kv` binding + `ses_fsub*` synthetic mirror + Antigravity/Devin/Claude/Cursor/Copilot foreign run into **one canonical `ExecutionRun` node** inside a `Depth 0 -> Depth 1 -> Depth 2 -> Depth 3` (`D0..D3`) `ExecutionTree`.
   - Resolve `model_ref` from actual executed telemetry (`transcript.jsonl` -> `binding.model` -> `session_v2.model`), explicitly banning `*/nd-delegate` placeholders.
   - Resolve `ExecutionMode` strictly from structural host signals (`f8.1`, `parent_id`), permanently deleting title-substring regex heuristics.
3. **Make `TurnAnchor` & `TaskDispatch` First-Class Programmatic Entities (Zero Skill-Body Bloat):**
   - Extract a **`TurnAnchor`** for every human prompt turn using OpenCode `metadata.displayText`, `metadata.attachments[]`, `metadata.comments[]`, `agents[].name`, and `skills[].name` (NEVER raw `60 KB` `skills[].text` XML bodies!) plus Antigravity `.user_uploaded/` (`intent_summary`, `pivot_kind`, `rejected_claims_json`, `attachment_refs_json`, `assistant_outcome_summary`, with invoked skill names indexed canonically in `classification_tag` under `tag_namespace = 'skill'`).
   - Extract a **`TaskDispatch`** for every subagent call (`role`, `model_ref`, `task_title`, **`task_prompt_anchor`** distilled from the main agent's input prompt, `scope_paths_json`, `started_at`/`ended_at`/`duration_ms`, `reported_outcome` vs `verified_outcome`, and atomic `deliverables/<run8>_<slug>.md` `DeliverableCard` `<= 400` tok with `file:line` citations).
4. **Automate Canonical Namespacing, Ambiguity-Safe `Workstream` Grouping & `/atomic-git-commit` Attribution:**
   - Assign every root run deterministically across all linked worktrees of `project_id` (and parent-workspace sessions like `kind-cabin` citing a child repo path) via strict precedence: explicit split metadata -> active feature branch/ticket/trailer -> artifact-handoff reference -> **repo-stopword-filtered Hybrid BM25 + Local Vector Similarity continuation matching with margin guard (`topScore >= θ_join` and `margin >= δ_margin`)** -> auto-minted slug.
   - **Ambiguity Safety Invariant:** Bare continuation cues (`"continue"`, `"next step"`) or low-margin topic ties when `>= 2` concurrent workstreams are active MUST set `assignment_state = 'ambiguous'` (recording `candidate_workstream_ids_json` and surfacing top-2 candidate jump paths in `L0/L1` warm-up + 1-click GUI/CLI reassign) — NEVER silently mis-merging unrelated workstreams!
   - Mint the canonical namespace `<project-slug>/<workstream-slug>/<stage>#<seq>` (`DevelopmentStage`: `intake | research | design | spec | implement | review | remediate | verify | commit | uat | closed`), materialize self-hierarchical **`WorkflowLoop`** nodes (Macro -> Meso -> Micro across orthogonal `OrchestrationPattern` `/teamwork`/`/boost`/`/swarm`/`/workflow` and `WorkflowLoopKind` `delivery`/`research`/`implement`/`tdd`/`review_remediate`/`debug`/`commit`/`triage`/`uat` per [`ADR-012`](./ADR-012-living-artifact-skills-nested-loops-and-ecosystem-laws.md)) linking intent, gates, agent actors (normalized in `classification_tag`), mutated living artifacts, and next-loop continuation, plus temporal `ecosystem_edge` links (`continues`, `supersedes`, `splits_from`, `reads_artifact`, `mutates_artifact`, `touches_module`, `produces_commit`, `gated_by_receipt`, `impacts_downstream`, `precedes_loop`), projecting `workstreams/<ws-slug>.md` (`<= 500` tok) and `loops/<loop-id>.md` (`<= 400` tok) atomically on every turn-end, subagent completion, or commit.
   - Parse `/atomic-git-commit` headers & trailers (`Ticket:`, `Issue:`, `ADR:`, `Spec:`, `TDD:`, `Finding:`, `Verified-by:`) and attribute `CommitBatch`es to `Workstream` + `WorkflowLoop` + `ExecutionRun` + `LivingArtifact` via deterministic priority (`trailer/hook -> timestamp+touched-path overlap -> active single-writer worktree -> external_git`).

## Consequences & Risks

- **Positive:** Solves **Journey J2** (`"Continue with..."` zero-commit Antigravity continuation in 1 `read_file`), eliminates `1,293` phantom `"running"` counts, preserves all subagent prompt anchors and deliverables across splits, and attributes real commits to runs/workstreams (`>= 90%` vs `0%`).
- **Risk — Heuristic Workstream Over-Merging or Over-Splitting:** Deterministic topic clustering on short prompts (`"fix it"`, `"continue"`) or shared repo nouns (`"opencode"`, `"sqlite"`) could mis-assign a run if multiple workstreams are simultaneously active in one repo. *Mitigation:* Repo-wide stop-vocabulary filtering + strict separation margin (`δ_margin`) + first-class `assignment_state = 'ambiguous'` surfacing top-2 candidate jump paths in `L0/L1` warm-up instead of silent mis-merge, backed by instant `hivemind workstream reassign` / GUI move override.
- **Risk — Antigravity Protobuf Schema Evolution:** `trajectory_metadata_blob` fields (`f5/f6/f17/f8.1/f8.2`) are internal Antigravity encodings. *Mitigation:* Keep protobuf decoding 100% fail-soft behind `src/observers/lib/antigravity-artifacts.ts` with fallback to `subagents/*.json`, `annotations/*.pbtxt`, and `conversation_summaries.db` columns so host updates never crash polling.
