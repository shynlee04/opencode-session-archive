---
id: ADR-012
kind: adr
uri: hm://coding-projects/hivemind-substrate/architecture/ADR-012
title: "Shipped-Along .agents/skills/** Workflow Pack, Living Canonical Artifact Registry, Nested WorkflowLoop Nodes & Five Ecosystem Qualification Laws"
status: proposed
date: 2026-12-06
epic: E4
amends:
  - ADR-007
  - ADR-009
  - ADR-010
preserves:
  - ADR-004
  - ADR-005
evidence:
  - .planning/research/RF-SUB-11-live-session-forensics-and-e3-premise-failure.md
  - .planning/architecture/PRODUCT-REDESIGN-E4.md
  - .planning/architecture/DOMAIN-MODEL-E4.md
  - .planning/architecture/CODEBASE-DESIGN-E4.md
---

# ADR-012: Shipped-Along `.agents/skills/**` Workflow Pack, Living Canonical Artifact Registry, Nested `WorkflowLoop` Nodes & Five Ecosystem Qualification Laws

- **Status:** `proposed` — Drafted as part of Epic `E4` first-principles redesign; final acceptance occurs only after owner HITL resolution of `D-E4-1..D-E4-8` and independent `spec-review` of `SPEC-E4-01`.
- **Date:** 2026-12-06
- **Amends / Refines:** [`ADR-007`](./ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md) (`repo_doc` and `graph_edge`), [`ADR-009`](./ADR-009-dual-engine-code-atlas-and-zero-ceremony-programmatic-projection.md) (promotes flat `repo_doc` into strict Living Artifact admission + multi-level spec hierarchy), and [`ADR-010`](./ADR-010-two-axis-trajectory-turn-dispatch-anchors-and-stage-namespacing.md) (elevates flat `stage` strings into first-class nested `WorkflowLoop` nodes and 6-factor staleness/conflict propagation).
- **Preserves:** [`ADR-004`](./ADR-004-hybrid-daemon-and-steward-coplugin-boundary.md), [`ADR-005`](./ADR-005-acp-registry-hybrid-and-tiered-harness-rollout.md), and zero-ceremony Day-1 Stage A / Code Atlas operation on uninitialized brownfield repositories (Journey `J1`).

## Context

Three architectural weaknesses remained even after drafting the initial E4 packet (`ADR-009..011`):

1. **Flat Document Indexing Without Living Artifact Standardization:** Indexing every markdown file into a flat `repo_doc` table repeats E3's noise trap (`2,594` rows on `hivemind-steward`, `1,555` of them `.audit/` logs). Real large-scale engineering projects do **not** have a single monolithic `SPEC.md` and do **not** treat one-off notes as living system truth. Instead, they evolve through standardized, living, iterative artifacts:
   - **Multi-level specification breakdowns** (`PRD / Epic PRD` -> `Epic Architecture` -> `Feature PRD / Phase SPEC / UI-SPEC / AI-SPEC` -> `Implementation Plan` -> `Tickets` synced with GitHub Issues & Labels, following `breakdown-*` skills).
   - **Domain & constitution keys** (root `AGENTS.md` + module-scoped **nested sub-`AGENTS.md`**, root `GLOSSARY.md` or `GLOSSARY-MAP.md` + **nested `**/GLOSSARY.md`** bound to `ModuleBoundary`, `ADR-*`, `decisions.tsv`, `wayfinder/*`, following `mattpocock/skills` `engineering`/`productivity`/`misc`).
   - **Living skeleton, research-init & loop artifacts** (`.planning/{PROJECT,ROADMAP,MILESTONES,STATE}.md`, `STRUCTURE.md`, `.planning/phases/<slug>/{phase}-{SPEC,UI-SPEC,AI-SPEC,VALIDATION,RESEARCH,VERIFICATION,UAT}.md` or unprefixed phase files, `.planning/debug/<slug>.md`, `.planning/research/{SUMMARY,STACK,PITFALLS,FEATURES,ARCHITECTURE}.md`, `.planning/codebase/{STACK,ARCHITECTURE}.md` — matching the actual runtime output paths of all `18` `gsd-core` templates plus `verification-report.md`).
2. **Flat `stage` Strings Cannot Model Nested Iterative Loops:** Treating `DevelopmentStage` as a single string column on `execution_run` hides the true structure of modern agent execution (`/teamwork`, `/boost`, `/swarm`, `/workflow`, TDD `RED -> GREEN -> REFACTOR`, `review -> CHANGES_REQUESTED -> remediate -> verify`, active `DEBUG.md` hypothesis cycles, and `UAT -> gap PLAN -> fix -> re-UAT`). Real loops are **nested graph nodes** linking user intent classification, preflight/exit gates, agent actor roles, living artifacts formed or mutated, verification receipts, downstream impacts, and next-loop continuation.
3. **No Formal Law Preventing Orphan Tables or Timestamp-Only Staleness:** E3 produced `4` dead semantic tables (`work_unit = 0`, `learned_pattern = 0`, `0/680` attributed commits, `verification_receipt = 0` on substrate) and judged staleness naively from timestamps or live `HEAD` alone. Without formal ecosystem qualification laws enforced across every table in every layer, schema drift silently creates dead rows and misses causal staleness across relationships, precedent loops, and hierarchies.

## Alternatives Considered

1. **Option A — Keep Generic Heuristic `repo_doc` Scraping and Flat `execution_run.stage`:** Zero init skills required, but leaves non-living docs polluting tables, breaks on multi-level `PRD -> Epic -> Arch -> Spec -> Plan -> Ticket` repositories, loses GitHub issue/label bindings, and cannot model nested `/teamwork` / `/boost` / `/swarm` / `tdd` / `debug` loops or precedent-loop invalidation.
2. **Option B — Hardcode One Rigid Monolithic Repo Layout (`SPEC.md` Only, Mandatory YAML Frontmatter):** Breaks on Day-1 500k LOC corporate takeovers (violating Journey `J1`) and fails on large multi-epic projects that slice `PRD -> Epic -> Arch -> Feature PRD -> Plan -> Tickets`.
3. **Option C — Shipped-Along Cross-Platform `.agents/skills/**` Pack + Two-Tier Living Artifact Admission + First-Class Nested `WorkflowLoop` Nodes + Five Ecosystem Qualification Laws *(Proposed)*:** Preserves Day-1 zero-ceremony brownfield scanning (Tier 0) while giving initialized projects (Tier 1) a standardized cross-platform skill pack, canonical living artifact graph + GitHub sync, nested loop nodes, and formal zero-orphan ecosystem enforcement.

## Decision

### 1. Ship a Modular Cross-Platform Skill Pack into `.agents/skills/**` (`hivemind setup-skills`)
- Expand bundled `skills/` (installed via `hivemind setup-skills [--global | --project <dir>]` into `~/.agents/skills/**` or `<repo>/.agents/skills/**` — the shared cross-platform skill root read across Antigravity, OpenCode, Claude Code, Codex, Cursor, Devin, and GitHub Copilot) into **4 cohesive shipped-along skills**:
  1. **`hivemind-workflow-init`** *(Standardization & GitHub Sync Setup)*: Establishes and records project workflow conventions under `docs/agents/{artifacts,domain,issue-tracker,triage-labels,harness-and-agents}.md` + `.agents/{rules,skills}.json` bridges (compatible with `mattpocock/skills` `setup-project-workflow` and `project-skeleton`): canonical artifact paths, naming patterns, frontmatter/ID schemas, parent-child relationships, root + nested sub-`AGENTS.md` and `GLOSSARY-MAP.md` / nested `GLOSSARY.md` module keys, and GitHub Issues + Labels (`ticket`, `epic:<slug>`, `phase:<slug>`, `plan`, `wayfinder:map`/`wayfinder:<type>`, canonical 5 `triage` roles `needs-triage | needs-info | ready-for-agent | ready-for-human | wontfix` — or documented non-label tracker expressions per `triage-labels.md` — plus optional loop labels `loop:debug`, `loop:research`, `loop:review`, `loop:uat`, native sub-issues & `blocked_by` edges; remote writes stay explicitly owner-authorized).
  2. **`hivemind-project-init`** *(Stage A+B Code Atlas, Living Artifact Registration & Research Baseline)*: Runs deterministic Stage A + Code Atlas + Living Artifact scan, validates optional Stage B semantic enrichment (`hivemind ingest-map`), and links living project/codebase research baselines (`.planning/research/{SUMMARY,STACK,PITFALLS,FEATURES,ARCHITECTURE}.md`, `.planning/codebase/{STACK,ARCHITECTURE}.md`) against live Git `HEAD`.
  3. **`hivemind-breakdown-and-spec`** *(Multi-Level Slicing & Living Artifact Lineage)*: Integrates `breakdown-epic-pm` (`docs/ways-of-work/plan/<epic>/epic.md`), `breakdown-epic-arch` (`docs/ways-of-work/plan/<epic>/arch.md`), `breakdown-feature-prd` (`docs/ways-of-work/plan/<epic>/<feature>/prd.md`), `breakdown-feature-implementation` (`docs/ways-of-work/plan/<epic>/<feature>/implementation-plan.md`), `domain-modeling`, `to-spec`, `to-tickets`, `wayfinder`, `triage`, `diagnosing-bugs`, and `verify-work` so multi-level hierarchies (`PRD -> Epic -> Arch -> Feature PRD / Spec / UI-SPEC / AI-SPEC -> Plan -> Ticket <-> GitHub Issue`) and quality loop files (`VALIDATION.md`, `.planning/debug/<slug>.md`, `VERIFICATION.md`, `UAT.md`) stay deterministically linked rather than flattened into one monolithic `SPEC.md`.
  4. **`hivemind-loop-and-memory`** *(Terminal-First + 4-Tool MCP Operating Protocol)*: Standardizes how main and subagent runs consume `L0/L1` session warm-up context, traverse `L2` atomic Markdown views via terminal tools (`read`/`rg`/`glob`/`git`), invoke the strict 4-tool cross-platform MCP surface (`ADR-013`), record loop gates, and land `/atomic-git-commit` forensic trailers (`Ticket:`, `Issue:`, `Spec:`, `ADR:`, `TDD:`, `Finding:`, `Verified-by:`).

### 2. Enforce Strict Two-Tier Living Artifact Admission (`living_artifact` Replaces Flat `repo_doc`)
- **Only living, iterative canonical artifacts enter the `living_artifact` table** — never one-off scratch notes, meeting dumps, archived phases, `.audit/` logs, or session exports.
- Every admitted `living_artifact` classifies into one of **9 canonical families** with explicit parent hierarchy (`parent_artifact_id`), owning `owning_module_id` (mandatory for nested sub-`AGENTS.md` and nested `**/GLOSSARY.md`), `lifecycle_status`, optional `github_issue_num` (with all multi-valued GitHub labels & triage roles indexed in normalized `classification_tag` — zero unindexed JSON `LIKE` scans!), `last_mutating_loop_id`, `covered_digest` (directly binding `{phase}-VERIFICATION.md`'s `covered_files`/`covered_digest`/`behavior_unverified` to `VerificationReceipt`), `DocFactVerdict` (`GROUNDED | PARTIAL_DRIFT | CONTRADICTS_CODE` on admitted rows; raw candidate files graded `NOISE` are rejected before insertion), full lifecycle timing (`created_at`, `updated_at`, `ended_at`, `lifecycle_duration_ms`, `last_verified_at`), and multi-factor staleness/conflict state:
  1. `constitution`: root `AGENTS.md` / `CLAUDE.md` + nested module-scoped `**/AGENTS.md` + `docs/agents/{artifacts,domain,issue-tracker,triage-labels,harness-and-agents}.md`
  2. `skeleton`: `.planning/{PROJECT,ROADMAP,MILESTONES,STATE}.md`, `STRUCTURE.md`
  3. `domain_vocabulary`: root `GLOSSARY.md` / `GLOSSARY-MAP.md` + nested module-scoped `**/GLOSSARY.md`
  4. `architecture_decision`: `ADR-*`, `decisions.tsv`, `docs/ways-of-work/plan/<epic>/arch.md`, `CODEBASE-DESIGN*.md`, `CONTROL-PLANE-BLUEPRINT.md`
  5. `product_breakdown`: `docs/ways-of-work/plan/<epic>/epic.md`, `docs/ways-of-work/plan/<epic>/<feature>/prd.md`, `.planning/SPEC.md` / `{phase}-SPEC.md`, `UI-SPEC.md` / `{phase}-UI-SPEC.md`, `AI-SPEC.md` / `{phase}-AI-SPEC.md`
  6. `execution_plan`: `docs/ways-of-work/plan/<epic>/<feature>/implementation-plan.md`, `PLAN.md` / `{phase}-{plan}-PLAN.md` / `plans/<NN>-<slug>.md`, `TICKET-INDEX.md`
  7. `ticket`: `<PREFIX>-<NN>.md` (canonical file <-> GitHub issue handle + indexed `classification_tag` labels/triage roles + `ecosystem_edge` `blocks` edges)
  8. `discovery_research`: `.planning/wayfinder/*`, `.planning/research/{SUMMARY,STACK,PITFALLS,FEATURES,ARCHITECTURE}.md`, `.planning/codebase/{STACK,ARCHITECTURE}.md`, `.planning/phases/<slug>/{phase}-RESEARCH.md`, `CONTEXT.md`, active `RF-*.md`
  9. `quality_loop_artifact`: `{phase}-VALIDATION.md` / `VALIDATION.md` (`nyquist_compliant`, `wave_0_complete`, quick/full test commands), `.planning/debug/<slug>.md` / `DEBUG.md` (`status`, `bug_class`, `hypothesis`, `next_action`), `{phase}-VERIFICATION.md` / `VERIFICATION.md` (`covered_files`, `covered_digest`, `behavior_unverified`), `{phase}-UAT.md` / `UAT.md` (`source` summaries), `{phase}-{plan}-SUMMARY.md`, `HANDOFF.md` / `continue-here.md`

#### Exact Template-to-Runtime Artifact Path Mapping (`gsd-core` + `breakdown-*` + `mattpocock/skills`)
To prevent scanners from confusing upstream template names with real repository files, Tier-0 defaults and `hivemind-workflow-init` map each source workflow template strictly to its **actual runtime project path**:

| Source Template / Skill | Actual Runtime Project Path(s) | `artifact_family` | Parent / Scope Binding |
|---|---|---|---|
| `gsd-core/templates/{project,roadmap,milestone,state}.md` | `.planning/{PROJECT,ROADMAP,MILESTONES,STATE}.md` | `skeleton` | Project root |
| `gsd-core/templates/{spec,UI-SPEC,AI-SPEC}.md` | `.planning/{SPEC,UI-SPEC,AI-SPEC}.md`, `.planning/phases/<slug>/{phase}-{SPEC,UI-SPEC,AI-SPEC}.md` | `product_breakdown` | Epic / Phase |
| `breakdown-{epic-pm,feature-prd}` | `docs/ways-of-work/plan/<epic>/epic.md`, `docs/ways-of-work/plan/<epic>/<feature>/prd.md` | `product_breakdown` | `epic.md -> prd.md` |
| `breakdown-epic-arch` | `docs/ways-of-work/plan/<epic>/arch.md` | `architecture_decision` | Child of `epic.md` |
| `breakdown-feature-implementation` | `docs/ways-of-work/plan/<epic>/<feature>/implementation-plan.md` | `execution_plan` | Child of `prd.md` |
| `gsd-core/templates/research-project/{SUMMARY,STACK,PITFALLS,FEATURES,ARCHITECTURE}.md` | `.planning/research/{SUMMARY,STACK,PITFALLS,FEATURES,ARCHITECTURE}.md` | `discovery_research` | Project baseline |
| `gsd-core/templates/codebase/{stack,architecture}.md` | `.planning/codebase/{STACK,ARCHITECTURE}.md` | `discovery_research` | Codebase baseline |
| `gsd-core/templates/research.md` | `.planning/phases/<slug>/{phase}-RESEARCH.md` | `discovery_research` | Phase / Spec |
| `gsd-core/templates/{VALIDATION,DEBUG,UAT,verification-report}.md` | `.planning/phases/<slug>/{phase}-{VALIDATION,VERIFICATION,UAT}.md`, `.planning/debug/<slug>.md` | `quality_loop_artifact` | Phase / Active Loop |
| `mattpocock/skills` (`domain-modeling`, `setup-project-workflow`, `to-tickets`, `wayfinder`, `triage`) | `AGENTS.md`, `**/AGENTS.md`, `GLOSSARY.md` / `GLOSSARY-MAP.md` + `**/GLOSSARY.md`, `ADR-*`, `decisions.tsv`, `TICKET-INDEX.md`, `tickets/<ID>.md`, `.planning/wayfinder/*` | `constitution`, `domain_vocabulary`, `architecture_decision`, `execution_plan`, `ticket`, `discovery_research` | Root + owning `ModuleBoundary` + GitHub issue/labels |

- **Two Onboarding Tiers:** Uninitialized brownfield repos (**Tier 0**) use built-in canonical filename/manifest rules with zero repo writes so Day-1 Journey `J1` works immediately; running `hivemind-workflow-init` promotes a repo to **Tier 1 (Standardized Living Contract)** governed by `docs/agents/artifacts.md` + GitHub label/issue mapping.
- Non-living markdown files (`README.md`, generic guides) stay outside `living_artifact` (`ephemeral_reference`: checked lightly on demand for broken code paths in `01-ATLAS.md`, never bloating the relational artifact ecosystem); archives (`.planning/archive/**`, `milestone-archive.md`) and `.audit/**` stay excluded from active tables (`include_history: true` only for archives).

### 3. Make Nested Iterative Loops (`workflow_loop`) First-Class Graph Nodes
- Every iterative engineering run is modeled as a self-nested `workflow_loop` node (`parent_loop_id`, `root_loop_id`, `depth` `0|1|2`, `iteration_seq`, `preceding_loop_id`) linking:
  - **User Intent Classification (`IntentClass`):** `new_capability | architecture_redesign | bug_fix | bug_triage | deep_debug | spec_slicing | slice_implementation | audit_review | refactor | verification_gate | atomic_commit_closure | uat_acceptance | doc_alignment | onboarding | continuation`.
  - **Orchestration Pattern (`OrchestrationPattern` — strictly orthogonal to `WorkflowLoopKind`):** `interactive | teamwork | boost | swarm | workflow | subagent | headless` (directly normalizing Antigravity `/teamwork`, `/boost`, `/swarm`, `/workflow` alongside OpenCode native delegation and single subagent runs, while `WorkflowLoopKind` separately classifies `delivery | discovery | research | design | breakdown | spec | ticket_sync | implement | tdd | review_remediate | debug | verify | commit | uat | triage | handoff`).
  - **Actors, Labels & Gate Traversal (Zero Unindexed JSON Tag Blobs):** `primary_run_id`, `primary_actor_role`, `preflight_gate_status`, `exit_gate_status`, `next_recommended_loop_kind`, `next_continuation_target` — while all multi-valued actor roles, GitHub labels, triage roles, invoked skills, and loop tags live canonically in indexed **`classification_tag`** (`(project_id, tag_namespace, tag_value, valid_to, applied_at DESC)`) so facet queries execute as `O(log N)` index seeks with dwell-time `duration_ms`!
  - **Single-Source-of-Truth Artifact, Code, Receipt & Impact Causality (`ecosystem_edge`):** To obey `EQL-1` & `EQL-5` with zero unindexed duplicate `*_ids_json` shadow blobs, all many-to-many loop relationships live canonically in indexed **`ecosystem_edge`** rows (`reads_artifact`, `mutates_artifact`, `touches_module`, `produces_commit`, `gated_by_receipt`, `impacts_downstream`, `precedes_loop`) so both forward impact queries and reverse 6-factor staleness lookups execute in `O(log N)` via SQLite indexes!
  - **Full Temporal Lifecycle:** `started_at`, `ended_at`, `duration_ms`, `updated_at`, plus precedent-loop invalidation propagation!

### 4. Enforce the Five Ecosystem Qualification Laws (`EQL-1..EQL-5`) Across Every Table of Every Layer
Every table across all **`25` objects** in `control-plane.sqlite` (`23` relational + `hivemind_fts`) and `vectors.sqlite` (`memory_chunk`) MUST pass all five laws — verified continuously by `hivemind doctor --ecosystem --strict` and automated boundary tests:
1. **`EQL-1` (Connected Hierarchy, Zero-Orphan & Zero-Redundant-Field Law):** Every table has an explicit internal hierarchy/ordering key, explicit cross-layer FK / `ecosystem_edge` connections (zero duplicate `*_ids_json` edge arrays!), AND at least one active programmatic producer AND active consumer. An unlinked, redundant, or permanently empty table/column is a hard schema defect.
2. **`EQL-2` (4-Tier Progressive Disclosure `L0–L3` & Loop Contribution Law):** Every table maps explicitly to 4-tier progressive disclosure (`L0` identity/pulse -> `L1` session warm-up -> `L2` scoped structural/artifact/loop cards & traversal -> `L3` deep verbatim drawers, hybrid recall & disk inspection) and feeds iterative loops.
3. **`EQL-3` (Pipeline Participation & 4-Mechanism Deterministic Activation + Enforcement Law):** Every table declares its pipeline role (`actor | consumer | gate_enforcer | trigger_source`) and activation path: programmatic `hook`, `event_driven` watcher, `routined_cron` daemon job, OR `deterministic_enforced_tool` backed by **3 concrete enforcement mechanisms**: (a) mandatory skill exit-gate commands embedded in `.agents/skills/**`, (b) fail-closed input/Git/label validators in `hivemind ingest-map` & `hivemind_record` (rejecting hallucinated paths, unknown SHAs, unlisted labels, or missing evidence refs with zero partial writes), and (c) `CloseoutReceiptGate` + `hivemind doctor --ecosystem --strict` non-zero CI/review gate checks.
4. **`EQL-4` (Temporal Start/End/Duration + 6-Factor Multi-Factor Staleness & Conflict Law):** Every lifecycle entity tracks explicit start, end, and duration (`started_at`/`created_at`, `ended_at`/`completed_at`, `duration_ms`, `updated_at`, plus `valid_from` / `valid_to` on temporal facts, tags, edges, and memory chunks). Staleness and conflict verdicts NEVER rely on timestamps alone — they combine **6 factors**: (1) temporal window/validity, (2) Git ancestry & `O(dirty)` delta, (3) upstream structural relationship drift (`ADR`/`SPEC`/`ModuleBoundary` -> downstream `Ticket`/`Test`/`Loop`), (4) precedent loop reopening/gate failure (`PRECEDENT_INVALIDATED`), (5) parent/child hierarchy propagation, and (6) cross-harness multi-writer/decision contradiction (`CONCURRENT_WRITER_OVERLAP`, `ARTIFACT_CODE_CONTRADICTION`, `DECISION_CONTRADICTION`, `GATE_REGRESSION`).
5. **`EQL-5` (Indexed Classification, Fast Sorting & Hybrid NL Vector Eligibility Law):** Every table defines scalar classifications + composite sort/query indexes (`0` unindexed full-table `SCAN`s on hot queries; multi-valued GitHub labels, triage roles, actor roles, and skills normalized in `classification_tag`), and every semantically meaningful entity projects into the thin local vector + FTS5 memory spine (`ADR-013`).

## Consequences & Risks

- **Positive:** Eliminates flat doc bloat (`2,594 -> ~30–120` high-signal living artifacts), handles real multi-level enterprise breakdown hierarchies (`PRD -> Epic -> Arch -> Spec -> Plan -> Ticket <-> GitHub`), captures real nested `/teamwork` / `/boost` / `/swarm` / `tdd` / `debug` loops with causal gate propagation, and structurally forbids dead/orphan tables from ever returning.
- **Risk — Rigid Artifact Rules Missing Custom Corporate Doc Layouts:** Teams with bespoke planning paths (`docs/ways-of-work/plan/<epic>/...` vs `.planning/phases/<slug>/...`) might miss Tier-0 defaults. *Mitigation:* `hivemind-workflow-init` records the repo's exact path globs in `docs/agents/artifacts.md` (and out-of-repo `workflow-contract.json` if zero-footprint), explicitly supporting both `.planning/**` (`gsd-core`/`mattpocock`) and `docs/ways-of-work/plan/**` (`breakdown-*`) out of the box!
- **Risk — Over-Aggressive Multi-Factor Staleness Cascading:** A minor typo fix in `SPEC.md` should not falsely invalidate 40 passing tickets. *Mitigation:* Propagate `PARTIAL_DRIFT` vs `PRECEDENT_INVALIDATED` using structural section/requirement-ID diffing (`REQ-*`, `ADR-*`, contract symbols) and gate outcomes rather than raw whitespace diffs.
