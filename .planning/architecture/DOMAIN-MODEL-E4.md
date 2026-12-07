---
id: DOMAIN-MODEL-E4
kind: domain-model
uri: hm://coding-projects/hivemind-substrate/architecture/DOMAIN-MODEL-E4
title: "Epic E4 Domain Model — Connected Dual-Engine Ecosystem, Living Artifacts, Nested Iterative Loops, 6-Factor Staleness, Session-Bound Trajectory & Local Vector Memory Palace"
status: approved_for_spec
date: 2026-12-07
epic: E4
evidence_ref: .planning/research/RF-SUB-13-pure-code-adversarial-and-live-stress-audit.md
product_ref: .planning/architecture/PRODUCT-REDESIGN-E4.md
glossary_ref: GLOSSARY.md
adrs:
  - ADR-009
  - ADR-010
  - ADR-011
  - ADR-012
  - ADR-013
  - ADR-014
---

# Epic E4 Domain Model (`/domain-modeling`)

> **Skill Posture:** Active domain modeling grounded in real code, live runtime forensics ([`RF-SUB-11`](../research/RF-SUB-11-live-session-forensics-and-e3-premise-failure.md), [`RF-SUB-13`](../research/RF-SUB-13-pure-code-adversarial-and-live-stress-audit.md)), large-project workflow conventions (`mattpocock/skills`, `breakdown-*`, `gsd-core`), and MemPalace spatial memory mechanics. Sharpens overloaded terms, defines explicit aggregate ownership and invariants, models real temporal, nested-loop, and multi-factor staleness state machines, and stress-tests `20` adversarial scenarios (`S1..S20`). Root vocabulary lives in [`GLOSSARY.md`](../../GLOSSARY.md).

---

## 1. Vocabulary Conflicts Resolved from E3 Forensics & Workflow Reality

Live inspection and multi-project workflow analysis exposed nine overloaded or missing concepts that caused direct backend, data-model, and UX failures:

| Overloaded / Broken E3 Term | What Went Wrong in E3 | Sharpened E4 Term & Crisp Distinction |
|---|---|---|
| `RepoDoc` *(flat scanner over all `.md` files)* | Indexed `2,594` docs on `hivemind-steward` (`1,555` `.audit/` noise files), treated one-off notes identically to living specs/ADRs/tickets, ignored nested `sub-AGENTS.md`/`**/GLOSSARY.md` module bindings, and assumed one flat `SPEC.md`. | **`LivingArtifact`** *(governed by **`ArtifactContract`** via shipped `.agents/skills/**`)*: ONLY canonical iterative living artifacts (`9` families: `constitution`, `skeleton`, `domain_vocabulary`, `architecture_decision`, `product_breakdown`, `execution_plan`, `ticket`, `discovery_research`, `quality_loop_artifact`) enter the active ecosystem graph with `parent_artifact_id`, owning `ModuleBoundary`, `covered_digest`, GitHub issue handles (multi-valued labels & triage roles indexed in **`classification_tag`**), loop bindings, and `DocFactVerdict` (`NOISE` rejected pre-insert). One-off notes, `.audit/`, archives, and session exports never pollute active tables. |
| `WorkUnit` *(too narrow & write-waiting)* | Implied a formal ticket/PR manually created via `hivemind_record`; stayed at **`0` rows**, leaving zero-commit research/design arcs ungrouped. | **`Workstream`** *(self-hierarchical: Epic workstream -> Feature/Slice workstream)*: a durable, **automatically synthesized** goal or investigation arc spanning zero-commit debates, multi-session implementation waves, `/atomic-git-commit` batches, and UAT across any harness. External tickets/PRs attach via `LivingArtifact` links, never as creation gates. |
| Flat `stage` string *(no loop structure)* | Collapsed multi-agent `/teamwork`, `/boost`, `/swarm`, `/workflow`, TDD (`RED -> GREEN -> REFACTOR`), `review -> remediate`, and `debug` cycles into a flat run label with zero gate/artifact/impact tracking. | **`WorkflowLoop`** *(first-class self-hierarchical nested graph node: Macro -> Meso -> Micro)*: explicitly models user `intent_class`, strictly orthogonal `orchestration_pattern` (`interactive | teamwork | boost | swarm | workflow | subagent | headless`) AND `loop_kind` (`delivery`, `discovery`, `research`, `design`, `breakdown`, `spec`, `ticket_sync`, `implement`, `tdd`, `review_remediate`, `debug`, `verify`, `commit`, `uat`, `triage`, `handoff`), agent actor roles (indexed in `classification_tag`), preflight/exit gates, `LivingArtifact`s read & mutated, downstream impact propagation, `started_at`/`ended_at`/`duration_ms`, and next-loop continuation! |
| `ExecutionRun` *(flat row conflating turns, subagents & host mirrors)* | Mixed OpenCode roots, Steward `ses_fsub*` mirrors, Antigravity foreign runs, and raw subagent steps into flat cards with animal slugs or UUIDs. | **Canonical `ExecutionTree`** composed of mirror-collapsed **`ExecutionRun`** nodes (`Depth 0..3` / `D0..D3`) + first-class **`TurnAnchor`** (human prompt turn, intent shift, rejections, attachments) + **`TaskDispatch`** (main agent's subagent input prompt anchor -> bounded **`DeliverableCard`**). |
| `mode` *(broken title substring regex)* | `inferMode()` grepped `title` for `"teamwork"`/`"boost"`, mislabeling a researcher studying teamwork as `mode = "teamwork"` while labeling real `/teamwork` runs as `"interactive"`. | **`ExecutionMode`** (strictly structural from host protobuf `f8.1` / `parent_id`, zero prose regex) separated cleanly from **`DevelopmentStage`** and **`WorkflowLoop.orchestration_pattern`**. |
| Timestamp-only `StalenessVerdict` & `"Outdated"` receipt badge | Conflated `timeout`/`fail` with `stale`, poisoned clean `HEAD` with finished historical runs (`Behind (clean)`), and ignored upstream `SPEC`/`ADR` edits, failed precedent loops, or concurrent multi-writer edits. | **`MultiFactorStaleness`** (`VALID | BEHIND_CLEAN | PARTIAL_DRIFT | PRECEDENT_INVALIDATED | SUPERSEDED`) + **`ConflictVerdict`** (`NONE | CONCURRENT_WRITER_OVERLAP | ARTIFACT_CODE_CONTRADICTION | DECISION_CONTRADICTION | GATE_REGRESSION`) + multi-lane **`ReceiptHealth`** (`VerificationOutcome` x `ReceiptFreshness` x `VerificationScope`). |
| Untyped `graph_edge` & flat `hivemind_fts` | Stored ad-hoc untyped edges with zero validity windows and keyword-only FTS5 with zero natural-language semantic recall or cross-project discovery. | **`TemporalKnowledgeEdge` (`ecosystem_edge`)** carrying `valid_from`/`valid_to`/`superseded_by_id` + normalized **`classification_tag`** facet index + **`MemoryPalace` (`vectors.sqlite`)** mapping `Wing` (`Project`) -> `Room` (`ModuleBoundary`/`Workstream`) -> `Hall` (semantic kind) -> `Closet` (Markdown card) -> `Drawer` (verbatim anchor) -> **dual `Tunnel`** (`tunnel_structural` + `tunnel_similar` cross-room/cross-wing bridges) powering **relevance-gated** 4-signal hybrid RRF and **`SessionWarmUp`** for both main AND subagent runs! |
| `HandoffPacket` *(goal-dominated single-line string)* | Stuffed user's new draft into `goal`, popped all evidence arrays to `0`, flattened Markdown via `sanitizeHumanText()`, duplicated the draft, and dropped screenshots & subagent audits. | **`HandoffBundle`**: durable evidence-first split package preserving raw Markdown, budgeting historical evidence **before** appending the new draft once, linking `DeliverableCard`s, rejected claims, commit trailers, and content-addressed durable **`AttachmentRef`**s. |
| Host-divergent tools (`ctx.tool.transform` vs MCP `eager: true`) | Built OpenCode-only tools unavailable in Steward/Antigravity/Claude/Cursor/Devin, triggered `agy 1.5.25` eager-drop bug, and lacked shared cross-platform skills. | **Terminal-First + Strict 4-Tool Cross-Platform MCP (`hivemind_orient`, `hivemind_search`, `hivemind_traverse`, `hivemind_record`) Paired With Shipped-Along `.agents/skills/**` Pack.** |

---

## 2. Single Bounded Context, Connected Ecosystem Architecture

`hivemind-substrate` remains a **single bounded context** uniting two 100%-programmatic truth engines, a cross-layer temporal ecosystem graph, a thin local-run vector Memory Palace, and a terminal-first consumption surface:

```mermaid
flowchart TB
    SKILLS["Shipped-Along .agents/skills/** Pack (Global or Project)\nhivemind-workflow-init · hivemind-project-init\nhivemind-breakdown-and-spec · hivemind-loop-and-memory"]

    subgraph E_A["Engine A: Living Code, Contract, Test & Artifact Truth (Layer 0 + Layer 1 + Layer 3A)"]
        L0["Layer 0: Repository & Change Truth\nProject · Worktree · CommitBatch (patch-id + trailers)\nGitFileEvent · WorkingTreeDelta"]
        L1["Layer 1: Polyglot Atlas & Living Artifacts\nModuleBoundary (hierarchy) · blob_parse_cache · worktree_file_entry\nFiltered CoChangeEdge · LivingArtifact (9 families, PRD->Ticket<->GH,\nnested AGENTS.md & GLOSSARY.md, DocFactVerdict)"]
        L3A["Layer 3A: Verification & Self-Learning\nPassiveReceipt + ExplicitReceipt (Multi-Lane Scope)\nCloseoutReceiptGate · LearnedPattern · RetrospectiveNote"]
    end

    subgraph E_B["Engine B: Structured Workstream, Nested Loops & Trajectory Mind (Layer 2 + Layer 3B)"]
        L2V["Vertical Execution Tree (Collapsed 1:1)\nExecutionRun (Depth 0..3, 5 timestamps + duration)\nForeignRunLink · TurnAnchor · TaskDispatch · DeliverableCard"]
        L2H["Horizontal Workstreams & Nested Iterative Loops\nWorkstream (hierarchy) · WorkflowLoop (Macro->Meso->Micro)\nCanonicalRunNamespace · CompactionEpoch · HandoffBundle · AttachmentRef"]
    end

    subgraph ECO["Connected Ecosystem Spine & Thin Local Vector Memory Palace"]
        EDGE["Temporal Ecosystem Graph (ecosystem_edge) & Facets (classification_tag)\nvalid_from / valid_to · Multi-Factor Staleness & Conflict Propagation\nDual Cross-Room & Cross-Wing Tunnels (tunnel_structural + tunnel_similar)"]
        PALACE["Local Vector Memory Palace (vectors.sqlite + hivemind_fts)\nWing(Project) -> Room(Module/Workstream) -> Hall -> Drawer -> Tunnel\nDaemon ONNX/Ollama/Fallback Cron · 0.89ms warm / 7.25ms cold Wing · Relevance-Gated 4-Signal RRF"]
    end

    SURF["Terminal-First Consumption Surface (~/.hivemind/projects/<slug>/)\nL0/L1 Main & Subagent SessionWarmUp (00-WARMUP.md)\nAtomic L2 Views (00-INDEX · 01-ATLAS · modules · artifacts · loops · workstreams · deliverables)\n+ Universal hivemind CLI + Strict 4-Tool Cross-Platform MCP + Slim Desktop Mirror"]

    SKILLS -. standardizes Tier-1 contract .-> L1
    SKILLS -. guides loops & MCP use .-> SURF
    L0 --> L1
    L0 --> L2H
    L0 --> L3A
    L1 --> EDGE
    L2V --> L2H
    L2H --> EDGE
    L3A --> EDGE
    EDGE --> PALACE
    L1 --> PALACE
    L2H --> PALACE
    L3A --> PALACE
    EDGE --> SURF
    PALACE --> SURF
```

---

## 3. Temporal Lifecycle, Liveness & 6-Factor Staleness/Conflict Model

### 3.1 Five-Timestamp + Duration Liveness Contract (`ExecutionRun` & All Lifecycle Entities)

Every lifecycle entity (`ExecutionRun`, `WorkflowLoop`, `TurnAnchor`, `TaskDispatch`, `VerificationReceipt`, `Workstream`, `LivingArtifact`, `HandoffBundle`) MUST record explicit temporal bounds: **`started_at` (`created_at`), `ended_at` (`completed_at`, nullable while active), `duration_ms` (`lifecycle_duration_ms` on `LivingArtifact`), and `updated_at`**. Every mutable fact, tag, link, or edge (`ecosystem_edge`, `retrospective_note`, `learned_pattern`, `memory_chunk`, plus `classification_tag` via `applied_at`/`valid_to`/`duration_ms` and `foreign_run_link` via `linked_at`/`valid_to`/`duration_ms`) MUST additionally carry explicit temporal validity **`valid_from` (or `applied_at`/`linked_at`), `valid_to` (nullable = active truth), and `superseded_by_id`** where supersession chains apply.

For `ExecutionRun` specifically, the **5-Timestamp + Historical Git Anchor Invariant** prevents E3's `1,293` phantom `"running"` rows and fake `"Up to date"` stamps:
1. **`created_at` (`started_at`, Immutable Birth):** First timestamp the host created the session. Never mutated on later polls.
2. **`active_started_at`:** Latest active turn start (`session_v2.time_busy`).
3. **`completed_at` (`ended_at`, Nullable):** Latest turn end (`session_v2.time_idle`, Antigravity idle/killed `last_modified_time`); derives `duration_ms = max(0, completed_at - created_at)`.
4. **`last_event_at` (Monotonic Observation Watermark):** `max(created_at, active_started_at ?? 0, completed_at ?? 0, updated_at ?? 0, latest_child_event_at ?? 0)`. Incremental pollers MUST cursor on `max(time_updated, coalesce(time_idle, 0), coalesce(time_busy, 0))` AND re-verify all open `running` rows (catching OpenCode `projectIdle` which never bumps `time_updated`).
5. **Immutable Historical Git Anchors (`start_head_sha`, `end_head_sha`):** Captured at birth and completion — NEVER overwritten by live `HEAD` on future polls.

#### Exact Liveness Truth Table (`RunStatus`)

| Host Source | Condition | Canonical `RunStatus` |
|---|---|---|
| **OpenCode (`session_v2`)** | `time_compacting > 0 && time_compacting >= coalesce(time_idle, -1)` | `compacting` |
| **OpenCode (`session_v2`)** | `time_busy > coalesce(time_idle, -1)` *(AND live heartbeat or `< 6h` orphan ceiling)* | `running` |
| **OpenCode (`session_v2`)** | `idle_outcome == 'failed'` | `failed` |
| **OpenCode (`session_v2`)** | `idle_outcome == 'interrupted'` | `cancelled` |
| **OpenCode (`session_v2`)** | `time_idle >= coalesce(time_busy, 0)` with `idle_outcome == 'succeeded'` (or `null`) | `idle` *(root)* / `completed` *(child)* |
| **Antigravity (`conversation_summaries` + `subagents/*.json`)** | `killed == 1` or `subagent.state == 'KILLED'` | `completed` *(deliverable present)* / `cancelled` *(aborted)* |
| **Antigravity** | `status == 'CASCADE_RUN_STATUS_RUNNING' && killed == 0` | `running` |
| **Antigravity** | `status == 'CASCADE_RUN_STATUS_WAITING_FOR_USER'` | `waiting_human` |
| **Antigravity** | `status == 'CASCADE_RUN_STATUS_IDLE'` (or empty) | `idle` *(root)* / `completed` *(child)* |
| **Synthetic Handoff Placeholder** | Bound on native run creation, or expired after `60s` TTL | `pending_handoff` -> **merged into real native run** |

### 3.2 Passive Receipt Capture-Timing Soundness & Multi-Lane Aggregation Law

1. **Capture-Timing Soundness (`CaptureTiming`: `synchronous` vs `polled_log`):** Synchronous hooks (`PostToolUse`, `hivemind run --`) bind live `git_head_sha` + `O(dirty)` digest. Asynchronous log pollers (`opencode.db`, Antigravity `transcript.jsonl`) MUST compare `tool.completed_at` against `max(material_working_tree_delta.mtime_ms)` and `latest_commit_batch.committed_at`: if ANY edit or commit occurred after `tool.completed_at`, the receipt MUST be minted `stale_by_edit` or `stale_by_commit` — NEVER forged green!
2. **Multi-Lane `VerificationScope` Aggregation (`CloseoutReceiptGate`):** Classifies commands into `full_gate | suite_test | targeted_test | typecheck | lint | build`. Any current failing/timed-out `full_gate`/`suite_test`/`typecheck`/`lint`/`build` lane dominates a newer passing `targeted_test`. `CloseoutReceiptGate` unlocks `engineering_verified` ONLY when a current passing `full_gate` or complete `suite_test` + required `typecheck`/`lint` lanes cover all dirty/changed modules with intact test files.

### 3.3 Six-Factor Staleness & Conflict Propagation Law (`EQL-4`)

**Staleness and conflict detection are NEVER computed from timestamps alone.** Every active entity (`Workstream`, `WorkflowLoop`, `LivingArtifact`, `ExecutionRun`, `TaskDispatch`, `VerificationReceipt`, `HandoffBundle`) computes a composite **`MultiFactorStaleness`** verdict + **`ConflictVerdict`** from **six orthogonal factors**:

| Factor | Signal Evaluated | Propagated Verdict |
|---|---|---|
| **1. Temporal Window & Validity** | `started_at`, `ended_at`, `duration_ms`, `valid_from`/`valid_to`, `6h` orphan ceiling | `SUPERSEDED` (when `valid_to IS NOT NULL`), orphan timeout handling |
| **2. Git Ancestry & Dirty Delta** | `end_head_sha` vs live `HEAD`, `patch_id` rebase supersession, `O(dirty)` digest on `touched_paths` / `scope_paths`, post-tool edit race | `BEHIND_CLEAN` (other files moved) vs `PARTIAL_DRIFT` (touched files changed) vs `stale_by_edit`/`stale_by_commit` |
| **3. Structural Relationship Drift** | Semantic-anchor hash change on upstream `LivingArtifact` (`PRD`, `Epic`, `SPEC`, `ADR`) or `ModuleBoundary` contract edges (`imports`, `contract_ref`, `specifies`) | Downstream `Ticket`, `PLAN`, `VALIDATION`, `TaskDispatch`, and active `WorkflowLoop` inherit **`PARTIAL_DRIFT`** (cosmetic whitespace edits ignored via semantic-anchor hashing!) |
| **4. Precedent Loop & Gate Causality** | An earlier (`preceding_loop_id`) or enclosing (`parent_loop_id`) `WorkflowLoop` failed its exit gate, was reopened, or had its premise rejected (`TurnAnchor.pivot_kind == 'reject'`) | Downstream loops, un-committed deliverables, and dependent drafts flip to **`PRECEDENT_INVALIDATED`** |
| **5. Hierarchy Propagation** | Parent `Workstream` pivot, parent `Epic` supersession, or parent `ExecutionRun` cancellation (`Depth 0 -> Depth 1 -> Depth 2 -> Depth 3`) | Child runs, child loops, and child artifacts inherit parent invalidation / supersession cleanly |
| **6. Concurrent-Writer & Contradiction Detection (`ConflictVerdict`)** | (a) `>= 2` active runs/worktrees editing overlapping `scope_paths`/`ModuleBoundary`; (b) `LivingArtifact` `DocFactVerdict == 'CONTRADICTS_CODE'`; (c) active `Decision`/`TurnAnchor` contradicting an active `DO NOT RE-PROPOSE` or `ADR`; (d) failing `full_gate` while slice claims verified | Emits typed `ConflictVerdict`: `CONCURRENT_WRITER_OVERLAP`, `ARTIFACT_CODE_CONTRADICTION`, `DECISION_CONTRADICTION`, or `GATE_REGRESSION` |

*Project-Level Scope Invariant:* Multi-Project Control Center repo staleness aggregates strictly over **active (`running | waiting_human | compacting`) runs, active `Workstream`s, and active `LivingArtifact` conflicts** — NEVER poisoned by finished historical sessions from earlier commits (eliminating Screenshot 1's false `Behind (clean)`).

---

## 4. Two-Axis Trajectory Model + Nested Iterative Loops (`WorkflowLoop`)

### 4.1 Axis 1 — Vertical Execution Tree (`Depth 0 -> Depth 1 -> Depth 2 -> Depth 3`) & 1-to-1 Mirror Collapse
- **`D0` (Depth 0) Front-Facing Root** -> **`D1` Coordinator / Investigator** (`/teamwork` coordinator, `/boost` `DeepInvestigator`, OpenCode top-level subagent) -> **`D2` Orchestrator / Interviewer** -> **`D3` Role Workers** (`researcher`, `planner`, `executor`, `reviewer`, `verifier`, `judge`). *(Note: `D0..D3` denotes tree depth; `L0..L3` is reserved strictly for MemPalace-aligned progressive disclosure tiers in §7!)*
- **Canonical Collapse Invariant:** OpenCode root/child + Steward `kv` binding + `ses_fsub*` mirror + Antigravity/Devin/Claude/Cursor/Copilot foreign run collapse 1-to-1 into **ONE canonical `ExecutionRun`**.
- **Field Precedence:** `model_ref` prefers `transcript.jsonl` -> `binding.model` -> `session_v2.model` (banning `*/nd-delegate`); `mode` strictly structural from protobuf `f8.1` / `parent_id` (zero title regex); `role` from protobuf `f8.2` / `subagents/*.json` / OpenCode `agent`; `title` from `TaskDispatch.description` / `annotations/*.pbtxt` / distilled Turn-1 intent (never raw UUIDs or bare animal slugs).

### 4.2 Axis 2 — First-Class `TurnAnchor` & `TaskDispatch` Spine
1. **`TurnAnchor` (Owned by Root `ExecutionRun`, Plus Zero-DDL Child Subagent I/O Binding):** For root runs (`execution_run.depth = 0`), extracts OpenCode `metadata.displayText`, `metadata.attachments[]`, `metadata.comments[]`, `agents[].name`, and `skills[].name` (**NEVER** raw `60 KB` `skills[].text` XML bodies!) plus Antigravity `.user_uploaded/`, recording `turn_seq = 1..N`, `started_at`, `ended_at`, `duration_ms`, `intent_summary`, `intent_class`, `pivot_kind` (`initial | refine | pivot | reject | approve | steer`), `rejected_claims_json`, `attachment_refs_json`, and `assistant_outcome_summary`, while indexing invoked skill names canonically in **`classification_tag`** (`tag_namespace = 'skill'`, zero unindexed JSON shadow arrays!). For child/subagent `ExecutionRun`s (`depth > 0`), persists the subagent's distilled input prompt & output summary zero-DDL into existing `turn_anchor` (`run_id = child_run_id, turn_seq = 1`, `intent_summary` = input prompt anchor, `assistant_outcome_summary` = concise output summary, with `deliverable_card_path` / `hivemind_fts` fallback when absent); root workstream/loop/turn aggregators MUST explicitly filter `execution_run.depth = 0` so child I/O anchors never inflate root turn counts or mint root workstreams.
2. **`TaskDispatch` (Subagent Prompt-to-Deliverable Anchor):** Captures the main agent's **input prompt anchor (`task_prompt_anchor` `<= 300` chars + target `scope_paths_json` + write lease)**, `role`, actual `model_ref`, `started_at`/`ended_at`/`duration_ms`, `reported_outcome` vs `verified_outcome`, `workflow_loop_id`, and atomic `DeliverableCard` (`deliverables/<run8>_<slug>.md <= 400` tok with verdict bullets and `file:line` citations; produced commits stay canonically linked via `commit_batch.attributed_run_id` -> `child_run_id` and `ecosystem_edge(produces_commit)` with zero duplicate `*_json` shadow arrays).

### 4.3 Axis 3 — First-Class Nested Iterative Loops (`WorkflowLoop`)

Modern AI engineering does NOT happen in flat single-stage sessions — it happens in **nested iterative loops** (explicitly matching Antigravity `/teamwork`, `/boost`, `/swarm`, `/workflow`, OpenCode multi-wave runs like `calm-comet`, TDD cycles, debug loops, and UAT feedback cycles):

```mermaid
flowchart TB
    M0["Macro Loop (Depth 0): Epic / Milestone Delivery Loop\nintent: new_capability · artifacts: epic.md -> arch.md -> SPEC -> UAT"]
    M1A["Meso Loop (Depth 1): /swarm Research & Audit Loop\nactors: researcher, reviewer-2 · preflight: passed\nmutates: .planning/research/*, RF-SUB-11 -> impacts: arch.md"]
    M1B["Meso Loop (Depth 1): /teamwork Breakdown & Spec Loop\nactors: interviewer, planner, reviewer · gate: spec-review PASS\nmutates: SPEC.md, UI-SPEC.md, TICKET-INDEX, tickets/* <-> GH Issues"]
    M1C["Meso Loop (Depth 1): Implement Wave Loop (e.g. calm-comet)\nactors: orchestrator, executor, reviewer, judge · preflight: ticket ready"]
    M2A["Micro Loop (Depth 2): TDD Cycle\nRED test -> GREEN impl -> REFACTOR\nreceipt: targeted_test -> suite_test"]
    M2B["Micro Loop (Depth 2): Review-Remediate Cycle\nreviewer CHANGES_REQUESTED -> 1 fix -> re-verify"]
    M2C["Micro Loop (Depth 2): /atomic-git-commit Closure\nfull_gate pass -> trailers (Ticket:/ADR:/Verified-by:)\n-> triggers COMMIT_STAGE_CLOSED Auto-Split"]
    M1D["Meso Loop (Depth 1): /boost Debug or UAT Feedback Loop\nmutates: DEBUG.md / UAT.md -> spawns gap PLAN.md if FAIL"]

    M0 --> M1A --> M1B --> M1C --> M1D
    M1C --> M2A --> M2B --> M2C
    M1D -. "UAT fail / premise attack (PRECEDENT_INVALIDATED)" .-> M1A
```

Every `WorkflowLoop` node (`workflow_loop`) captures the exact causal chain:
- **Nesting & Order:** `loop_id`, `parent_loop_id` (self-FK!), `root_loop_id`, `preceding_loop_id` (sequential chain!), `depth` (`0` Macro | `1` Meso | `2` Micro), `iteration_seq` (`1..N`).
- **Classification:**
  - `loop_kind`: `delivery | discovery | research | design | breakdown | spec | ticket_sync | implement | tdd | review_remediate | debug | verify | commit | uat | triage | handoff`
  - `orchestration_pattern`: `interactive | teamwork | boost | swarm | workflow | subagent | headless` (strictly decoded from structural host metadata / invoked skills / dispatch fan-out — never prose substring regex, and strictly orthogonal to `loop_kind`!)
  - `intent_class`: `new_capability | architecture_redesign | bug_fix | bug_triage | deep_debug | spec_slicing | slice_implementation | audit_review | refactor | verification_gate | atomic_commit_closure | uat_acceptance | doc_alignment | onboarding | continuation`
  - `stage`: `DevelopmentStage` (`intake | research | design | spec | implement | review | remediate | verify | commit | uat | closed`)
- **Actors, Labels & Gate Traversal (Normalized in `classification_tag`):** `primary_run_id`, `primary_actor_role`, `preflight_gate_status` (`not_required | pending | passed | failed | bypassed`), `preflight_evidence_json`, `exit_gate_status` (`open | passed | failed | blocked | superseded | abandoned`), `next_recommended_loop_kind`, `next_continuation_target`. All multi-valued actor roles, GitHub labels (`ticket`, `phase:<slug>`, `epic:<slug>`, `plan`, `wayfinder:*`, `loop:debug`, `loop:research`, `loop:review`, `loop:uat`), canonical 5 triage roles (`needs-triage | needs-info | ready-for-agent | ready-for-human | wontfix`), and invoked skills live canonically in indexed **`classification_tag`** (zero unindexed JSON `LIKE` scans, with dwell-time `duration_ms`!).
- **Single-Source-of-Truth Artifact, Code, Receipt & Next-Loop Causality (`ecosystem_edge`):** Many-to-many loop relationships are stored canonically in indexed **`ecosystem_edge`** rows (`reads_artifact`, `mutates_artifact`, `touches_module`, `produces_commit`, `gated_by_receipt`, `impacts_downstream`, `precedes_loop`) rather than redundant unindexed `*_ids_json` shadow arrays — guaranteeing zero drift and `O(log N)` reverse staleness propagation!
- **Lifecycle Timing:** `started_at`, `ended_at`, `duration_ms`, `updated_at`, `staleness_verdict`, `conflict_state`.

### 4.4 Canonical Run Namespacing & Ambiguity-Safe `Workstream` Assignment
- **Namespace Format:** `<project-slug>/<workstream-slug>/<stage>#<seq>` (e.g. `hivemind-steward/waves-1-6-remediation/implement#02`).
- **Automatic Grouping Precedence (Across All Linked Worktrees + Parent-Workspace Path Citations):**
  1. Explicit split/lineage metadata (`confidence = 1.0`, `confirmed`).
  2. Active feature branch / ticket / `LivingArtifact` / `/atomic-git-commit` trailer match (`0.95`, `confirmed`).
  3. Artifact handoff reference citing a recent (`<= 72h`) deliverable/manifest/living doc (`0.90`, `confirmed`).
  4. **Disambiguated Zero-Commit Continuation (Hybrid BM25 + Local Vector Similarity + Repo Stop-Vocabulary Filter + Margin Guard):** Excludes high-frequency repo stack nouns (`opencode`, `sqlite`, `bug`, `test`). Auto-attaches ONLY when `topScore >= θ_join` AND separation margin `topScore - secondScore >= δ_margin` (or bare `"continue"` with **exactly `1`** active workstream in `<= 24h`). Whenever **`>= 2`** concurrent workstreams tie or a bare `"continue"` is ambiguous, sets `assignment_state = 'ambiguous'`, stores `candidate_workstream_ids_json`, surfaces top-2 candidates in L0/L1 warm-up (zero silent mis-merge!), and allows 1-click GUI/CLI reassign.
  5. Otherwise mints a new `Workstream` derived deterministically from Turn-1 intent or active branch.

---

## 5. The `/atomic-git-commit` Loop Bridge, 6-Signal Auto-Split & Durable `HandoffBundle`

### 5.1 Multi-Signal `/atomic-git-commit` Attribution (`>= 90%` vs E3's `0%`)
- Parses conventional headers (`type(scope): outcome`) and forensic trailers (`Ticket:`, `Issue:`, `Spec:`, `ADR:`, `TDD:`, `Finding:`, `Verified-by:`, optional `--portable` `Work-Unit:`/`Harness:`).
- Attributes `CommitBatch`es to `Workstream`, `WorkflowLoop`, `ExecutionRun`, and `LivingArtifact` via deterministic priority: (1) explicit trailer / `PostToolUse` hook (`1.0`), (2) timestamp window `[created_at - 5s, completed_at + 120s]` + `>= 50%` touched-path / `WorkingTreeDelta` SHA-256 overlap (`0.90`), (3) single active writer in worktree (`0.75`), (4) `external_git` (still indexed and triggers staleness!). `git patch-id --stable` preserves lineage across rebases/amends/squashes.

### 5.2 Six-Signal Workflow-Boundary & Drift Auto-Split Engine
1. **`COMMIT_STAGE_CLOSED` (`strong_split`):** Turn-idle after `>= 1` `/atomic-git-commit` batch + clean tree (`material_dirty = 0`) + current passing `full_gate`/`suite_test` receipt + closure signal (`docs(state)` / `Verified-by:` / `UAT` trailer or draft targeting a new slice — never interrupting mid-burst `TDD: red` commits!).
2. **`STAGE_TRANSITION` (`suggest_split` / `strong_split`):** Major `WorkflowLoop` exit gate passed (`research/review -> design`, `design -> spec`, `spec -> implement`, `implement -> verify/uat`) with `>= 2` completed `TaskDispatch` deliverables or `>= 10` steps.
3. **`INTENT_PIVOT` (`suggest_split` / `strong_split`):** Zero-commit scope pivot (`TurnAnchor.pivot_kind == 'reject'`, conflicting stage skill, or `< 15%` path overlap).
4. **`STALE_RESUMPTION` (`moderate` / `hard`):** `>= 5` external commits after `end_head_sha`, `>= 30%` touched-path drift, OR `PRECEDENT_INVALIDATED`.
5. **`WINDOW_FATIGUE` (`hard`):** `>= 2` `CompactionEpoch`s, `>= 75%` model context limit, or `>= 4` failing tool loops.
6. **`MULTI_SLICE_SPLIT` (`moderate`):** Draft targets `>= 3` disjoint `ModuleBoundary` units simultaneously.

### 5.3 Mandatory Evidence-First `HandoffBundle` Contract
- Persists `~/.hivemind/projects/<slug>/handoffs/<ho_id>/MANIFEST.md` (`<= 800` tok) + SHA-256 deduplicated, secret-scanned `attachments/` (rescued from OpenCode `metadata.attachments[]` / ephemeral tmp uploads, Antigravity `brain/<uuid>/.user_uploaded/`, and cited living artifacts).
- **Strict Invariants:** Never budgets user's new draft inside continuity evidence; never duplicates `draftText`; **NEVER** runs `sanitizeHumanText()` on agent-bound `MANIFEST.md` (preserving raw Markdown newlines & IDs); passes preserved `file://` attachments via `PromptInput.Prompt.files` (`FileAttachment[]`) on `session.prompt` (and durable paths inside `MANIFEST.md` for `ctx.layout.draft`, noting OpenCode's unsent-composer-image limitation honestly).

---

## 6. Living Code Atlas + Shipped-Along Workflow Skills & Two-Tier Living Artifact Ecosystem

### 6.1 Living Code, Contract & Test Atlas (Engine A)
- **`ModuleBoundary` (`module_node`):** Two deterministic tiers — **Tier A** manifests & expanded workspaces (`package.json`, `go.mod`, `Cargo.toml`, `pyproject.toml`, `pom.xml`, `Makefile`, `BUILD.bazel`, `Dockerfile`, `.github/workflows/*.yml`, `terraform/`, `CODEOWNERS`) + **Tier B** depth-2 architectural packages (`src/<pkg>/`, `packages/<pkg>/`, `services/<svc>/`, `apps/<app>/`, `internal/<pkg>/`) linked via `parent_module_id`.
- **Normalized Content-Addressed Blob Cache:** `blob_parse_cache(blob_sha, extractor_version)` (immutable, shared across all branches/worktrees) + `worktree_file_entry(worktree_id, rel_path)` (per-worktree isolation). Extracts exports, imports, cross-cutting contract tokens (HTTP routes, IPC/RPC channels, SQL tables, env keys, CI jobs), and test targets (`286–838 ms` cold / `2.24 ms` inc / `2.66 MB` on `opencode@v2` `913k` LOC).
- **Filtered `CoChangeEdge` & `TestCoverageEdge`:** `co_commits >= 2`, `max_files_per_commit <= 15`, strict unified noise exclusions (banning `.audit/**`, lockfiles, `.planning/archive/**`, `session-*.{md,json}`, `STATE.md`/`STRUCTURE.md`/`UAT.md` from co-change pairs).

### 6.2 Shipped-Along `.agents/skills/**` Pack & Two-Tier Living Artifact Contract (`LivingArtifact`)

Large engineering projects NEVER live inside one monolithic `SPEC.md`, and NOT every markdown file belongs in a relational table. Hivemind ships **4 cross-platform skills** installed into shared `.agents/skills/**` (`~/.agents/skills/**` global or `<project>/.agents/skills/**` project):
1. **`hivemind-workflow-init`** (composing `mattpocock/skills` `setup-project-workflow`, `project-skeleton`, `triage`, `wayfinder`) — standardizes paths, naming, frontmatter/ID schemas, parent-child artifact links, nested `AGENTS.md`/`GLOSSARY.md` module bindings, and **GitHub Issues + Labels + Sub-Issue / `blocked_by` Dependency Sync** (`ticket`, `epic:<slug>`, `phase:<slug>`, `plan`, `wayfinder:map`/`wayfinder:<type>`, canonical 5 triage roles `needs-triage | needs-info | ready-for-agent | ready-for-human | wontfix` — or documented non-label tracker expressions per `triage-labels.md` — plus optional loop labels `loop:debug`, `loop:research`, `loop:review`, `loop:uat`).
2. **`hivemind-project-init`** — Stage A+B Code Atlas + living project/codebase research baseline (`.planning/research/{SUMMARY,STACK,PITFALLS,FEATURES,ARCHITECTURE}.md`, `.planning/codebase/{STACK,ARCHITECTURE}.md`).
3. **`hivemind-breakdown-and-spec`** (composing `breakdown-epic-pm`, `breakdown-epic-arch`, `breakdown-feature-prd`, `breakdown-feature-implementation`, `domain-modeling`, `to-spec`, `to-tickets`, `gsd-core` templates) — binds multi-level planning hierarchies (`docs/ways-of-work/plan/<epic>/{epic,arch}.md`, `<feature>/{prd,implementation-plan}.md`, `.planning/phases/<slug>/{phase}-SPEC.md`) and living quality contracts (`{phase}-VALIDATION.md`, `.planning/debug/<slug>.md`, `{phase}-VERIFICATION.md`, `{phase}-UAT.md`).
4. **`hivemind-loop-and-memory`** — standardizes terminal-first `L0–L3` progressive consumption, the `4` cross-platform MCP tools, and `/atomic-git-commit` trailer discipline.

#### The Nine Canonical `LivingArtifact` Families (Tier A = In Ecosystem Graph; Everything Else = Excluded / Tier B)

| # | `artifact_family` | Canonical Subtypes & Actual Runtime Paths | Module / Scope Binding | Producer & Consumer Loops | Tracker / Label Sync |
|---|---|---|---|---|---|
| 1 | **`constitution`** | Root `AGENTS.md` / `CLAUDE.md` -> **nested sub-`AGENTS.md`** (`parent_artifact_id`) + `docs/agents/{artifacts,domain,issue-tracker,triage-labels,harness-and-agents}.md` | **Keyed directly to owning `ModuleBoundary`!** | `discovery`, `implement`, `review_remediate` (loaded into subagent warm-up!) | — |
| 2 | **`skeleton`** | `.planning/{PROJECT,ROADMAP,MILESTONES,STATE}.md`, `STRUCTURE.md` | Project root | `delivery`, `commit`, `uat`, `handoff` (anchors `L0/L1` warm-up!) | Milestone / Epic refs |
| 3 | **`domain_vocabulary`** | Root `GLOSSARY.md` OR `GLOSSARY-MAP.md` -> **nested `**/GLOSSARY.md`** | **Each nested glossary keyed to owning `ModuleBoundary`!** | `design`, `spec`, `implement`, `review_remediate` | — |
| 4 | **`architecture_decision`** | `ADR-*`, `decisions.tsv`, `docs/ways-of-work/plan/<epic>/arch.md`, `CODEBASE-DESIGN*.md`, `CONTROL-PLANE-BLUEPRINT.md` | Project or `ModuleBoundary` | `design`, `spec`, `implement`, `review_remediate` (changes propagate `PARTIAL_DRIFT`!) | `ADR:` commit trailers |
| 5 | **`product_breakdown`** | Multi-level tree: **`docs/ways-of-work/plan/<epic>/epic.md` -> `<feature>/prd.md` / `.planning/{SPEC,UI-SPEC,AI-SPEC}.md` & `.planning/phases/<slug>/{phase}-{SPEC,UI-SPEC,AI-SPEC}.md`** | Epic / Phase / Module | `discovery`, `breakdown`, `spec`, `verify` (`spec-review` gate) | Parent GitHub Issue (`epic:<slug>`, `phase:<slug>`) |
| 6 | **`execution_plan`** | `docs/ways-of-work/plan/<epic>/<feature>/implementation-plan.md`, `PLAN.md` / `{phase}-{plan}-PLAN.md` / `plans/<NN>-<slug>.md`, `TICKET-INDEX.md` | Phase / Feature | `breakdown`, `implement`, `uat` (gap plans) | `plan` label |
| 7 | **`ticket`** | `.planning/phases/<slug>/tickets/<PREFIX>-<NN>.md` (child of `SPEC`/`PLAN`; `blocked_by` DAG!) | `ModuleBoundary` (`write_lease`) | `ticket_sync`, `implement`, `tdd`, `review_remediate`, `commit` | **Canonical local file <-> GitHub Issue handle** (`ticket`, `phase:<slug>`, 5 triage roles in `classification_tag`, native sub-issue & `blocked_by`) |
| 8 | **`discovery_research`** | `.planning/wayfinder/*`, `.planning/research/{SUMMARY,STACK,PITFALLS,FEATURES,ARCHITECTURE}.md`, `.planning/codebase/{STACK,ARCHITECTURE}.md`, `.planning/phases/<slug>/{phase}-RESEARCH.md`, `CONTEXT.md`, active `RF-*.md` | Project / Domain / Phase | `discovery`, `research`, `design` | `wayfinder:map`/`wayfinder:<type>`, `loop:research` |
| 9 | **`quality_loop_artifact`** | `{phase}-VALIDATION.md` / `VALIDATION.md` (`nyquist_compliant`, quick/full commands), `.planning/debug/<slug>.md` / `DEBUG.md` (`bug_class`, `hypothesis`), `{phase}-VERIFICATION.md` / `VERIFICATION.md` (`covered_digest`, `behavior_unverified`), `{phase}-UAT.md` / `UAT.md`, `{phase}-{plan}-SUMMARY.md`, `HANDOFF.md` / `continue-here.md` | Phase / Loop / Workstream | `debug`, `verify`, `uat`, `handoff` (directly gates loop exit!) | `loop:debug`, `loop:uat`, `ready-for-human` |

*Strict Boundary on Non-Living Docs:* Generic guides (`README.md`, `CONTRIBUTING.md`) stay Tier-B lightweight references (only surfaced as a warning if `CONTRADICTS_CODE`); `.planning/archive/**`, `milestone-archive.md`, `.audit/**`, `session-*.{md,json}`, scratch notes, and `.obsidian/**` NEVER enter `living_artifact` or default vector recall!

---

## 7. Ecosystem Qualification Laws (`EQL-1..EQL-5`) & MemPalace-Inspired Local Vector Memory Palace

### 7.1 The Five Ecosystem Qualification Laws (Mandatory for Every Table Across Layers 0..3)
1. **`EQL-1` (Connected Ecosystem & Zero-Orphan Law):** Every table across all `25` objects (`23` relational + `hivemind_fts` in `control-plane.sqlite` + `memory_chunk` in `vectors.sqlite`) declares its own hierarchy/ordering key, explicit cross-layer foreign keys / `ecosystem_edge` connections (zero duplicate `*_ids_json` shadow arrays!), at least one programmatic producer, and at least one active consumer. Zero dead tables or unconsumed rows allowed (`hivemind doctor --ecosystem --strict` fails loudly on violations).
2. **`EQL-2` (Progressive Disclosure `L0 -> L3`):** Every table maps cleanly to `L0` (ambient pulse), `L1` (warm-up briefing), `L2` (scoped structural card / graph traversal), or `L3` (verbatim drawer / hybrid semantic search / native disk read).
3. **`EQL-3` (Pipeline Role & Deterministic Activation + 3-Layer Enforcement Law):** Every table declares its role (`actor | consumer | gate_enforcer | trigger_source`) and deterministic trigger (`hook`, `event_driven`, `routined_cron`, or `deterministic_enforced_tool` enforced via skill exit gates in `.agents/skills/**`, fail-closed input/Git/label validators, and `CloseoutReceiptGate` + `hivemind doctor --ecosystem --strict`).
4. **`EQL-4` (Temporal Start/End/Duration + 6-Factor Staleness & Conflict Law):** Full start/end/duration timestamps (`started_at`/`created_at`, `ended_at`/`completed_at`, `duration_ms`, `updated_at`, plus `valid_from`/`valid_to` for facts/edges/tags/chunks) feeding 6-factor staleness & conflict propagation.
5. **`EQL-5` (Indexed Classification, Sort Indexes & Hybrid NL Vector Eligibility):** Deterministic composite sort/filter indexes (`0` unindexed full-table scans on hot queries; multi-valued labels/triage roles/actor roles/skills normalized in `classification_tag`) + thin natural-language vector + FTS5 projection for every semantic entity.

### 7.2 Spatial Memory Palace Coordinates & Local Vector Pipeline (Learned from `mempalace/mempalace`)
Rather than searching flat unstructured text or burning LLM calls on lossy summaries, E4 maps MemPalace's proven spatial-hierarchical memory model directly onto real software engineering aggregates:
- **`Palace`** = Out-of-repo `~/.hivemind/` multi-project control plane (`control-plane.sqlite` + disposable sibling `vectors.sqlite`).
- **`PalaceWing`** = Registered `Project` (`prj_<slug>_<sha8>`). Scoping search to the active Wing narrows exact cosine search from `~20,000` chunks (10 repos: `6.98 ms` warm / `24.49 ms` cold `bun:sqlite`) down to `~2,000–2,500` chunks (`0.89 ms` warm / `7.25 ms` cold `bun:sqlite`; `1.19 ms` per 200-chunk Room!).
- **`PalaceRoom`** = Owning `ModuleBoundary` (code/contract/test/pattern side) OR `Workstream` / `Epic` (loop/turn/deliverable/artifact side).
- **`PalaceHall`** = Semantic memory class (`8` canonical halls: `code_contracts`, `living_artifacts`, `glossary_terms`, `loops_gates`, `turns_intents`, `deliverables`, `commits_trailers`, `decisions_patterns`).
- **`MemoryCloset`** = Bounded atomic Markdown jump card (`<= 400–500` tok) projected under `~/.hivemind/projects/<slug>/`.
- **`MemoryDrawer`** = Verbatim structured thin anchor (`<= 512` tok) stored canonically **once** in `control-plane.sqlite` (`hivemind_fts` + Layer 0–3 source rows, preserving exact `file:line`, rejections, trailers, and prompt anchors — NEVER lossy LLM paraphrase!), paired 1-to-1 with a compact coordinate + `content_fingerprint` + `valid_from`/`valid_to` + quantized `384 B` `int8` vector row in `vectors.sqlite` (`memory_chunk`, zero duplicated prose so `20,000` chunks stay `9.63 MB`!).
- **`MemoryTunnel`** = Dual cross-room and cross-wing bridge stored in `ecosystem_edge` (`src_project_id`, `dst_project_id`, `is_tunnel = 1`): deterministic **`tunnel_structural`** (shared contract tokens, shared error signatures, shared room slugs, cross-repo citations — working `100%` offline!) PLUS semantic **`tunnel_similar`** (daemon `routined_cron` cosine `>= 0.78`), linking related concepts across modules or sibling repositories (e.g., connecting a `hivemind-substrate` MCP bridge defect to the exact `hivemind-steward` commit/ADR that governs it!).
- **Relevance-Gated 4-Signal Hybrid Ranking (Daemon-Enhanced Relevancy):** Candidates MUST first pass a content-relevance gate (`vectorCosine >= θ_vec`, `bm25 > 0`, or offline `trigramSim >= θ_tri`) so zero-relevance `graphHop = 1` active-wing nodes NEVER outrank exact cross-wing Tunnel hits; matched candidates are then ranked by `(RRF_vec(w=1.0) + RRF_bm25(w=1.0) + RRF_graph_tunnel(w=0.35)) * validity_grounding_weight` — clearly badging and downranking `valid_to IS NOT NULL` / `CONTRADICTS_CODE` / `SUPERSEDED` facts unless `include_history: true` is requested.

### 7.3 Dual Main & Subagent `SessionWarmUp` Framing Contract (`L0 + L1`)
Crafted dynamically by the daemon combining relational DB + graph + local vector similarity (and materialized at `00-WARMUP.md` + cache-safe `SessionStart` / feature-detected `ctx.session.instructions?.entry?.put` on `2.4.4` with automatic `ctx.session.synthetic` fallback on newer `opencode@v2` HEAD):
1. **Main Session Warm-Up (`<= 500` tok):**
   - **L0 Identity & Truth Pulse:** `project`, `branch@HEAD`, material dirty count, multi-lane `ReceiptHealth`, active `WorkflowLoop` & gate status, living skeleton position (`STATE.md` / active `Milestone` / `Epic`).
   - **L1 Latest Code, Tests & Loop Commits:** Last 3–5 attributed `/atomic-git-commit` batches with trailers & test verification state + impacted `ModuleBoundary` nodes.
   - **L1 Relevant Sessions, Threads & Workstreams (With Exact IDs & Actionable Suggestions):** Top 2–3 active or semantically relevant prior/sibling sessions/workstreams (ranked by recency + vector/graph similarity), showing canonical namespace, exact session/run/workstream IDs, `StalenessVerdict`/`ConflictVerdict`, jump file path (`workstreams/*.md`), and 1-line suggested next action (`continue loop`, `resolve PRECEDENT_INVALIDATED`, `run full_gate`, `check DO NOT RE-PROPOSE`).
2. **Subagent Run Warm-Up (`<= 450` tok, scoped to `role` + `task_prompt_anchor` + `scope_paths`):**
   - Owning `ModuleBoundary` contracts, covering test commands, and **nested `sub-AGENTS.md` + `**/GLOSSARY.md`** constraints for `scope_paths`.
   - Graph + NL-vector-matched `LivingArtifact` requirements (`ADR-*`, `SPEC` `REQ-*`, `Ticket`, active `DEBUG.md` hypothesis).
   - Module `LearnedPattern` pitfalls + parent **`DO NOT RE-PROPOSE`** rejected claims.
   - Overlapping sibling/prior `TaskDispatch` / `DeliverableCard` IDs & paths so the subagent never repeats already-completed audits or collides on write leases!

---

## 8. Stress-Tested Adversarial Scenarios & Failure-Mode Ownership (`S1..S20`)

| # | Adversarial Scenario | Broken in E3? | E4 Invariant & Responsible Owner |
|---|---|---|---|
| **S1** | **OpenCode `projectIdle` completes without bumping `time_updated`, while `time_busy` remains non-null; crashed `misty-rocket` is 24 days old.** | YES (`1,293` stuck `running`!) | `opencode-db` enforces `running <=> time_busy > coalesce(time_idle, -1)` + `6h` orphan ceiling; poller cursors `max(time_updated, time_idle, time_busy)` + re-checks open `running` IDs. |
| **S2** | **Antigravity `/teamwork` LLM hallucinates a spliced UUID folder name.** | YES (orphan dir) | `antigravity-db` keys nodes strictly by `conversation_id` + protobuf `f5`/`f6` + `subagents/*.json`, quarantining unmatched scratch dirs as warnings. |
| **S3** | **User splits `quiet-engine` -> `cosmic-rocket` with a 14 KB prompt after 3 completed subagent audits and 3 screenshots.** | YES (`Verified Files (0)`, all audits & screenshots lost, Markdown flattened!) | `HandoffBundleBuilder` budgets historical evidence **exclusively** before appending the new prompt once, preserves raw Markdown (never `sanitizeHumanText()`), links all 3 `DeliverableCard`s, and passes durable screenshots natively via `PromptInput.FileAttachment[]` + `MANIFEST.md`. |
| **S4** | **Agent runs `bun test` directly (not via `hivemind run --`), fails, fixes 3 files, reruns `bun test`, passes.** | YES (`0` receipts, `0` patterns!) | `PassiveReceiptObserver` captures both runs -> mints multi-lane `fail` then `pass` receipts -> auto-synthesizes a module-scoped `LearnedPattern`. |
| **S5** | **Fresh Antigravity session (`agy 1.5.25`, MCP disabled/lazy) starts with `0` commits: `"Continue with the rethinking product designs why it fail"`.** | YES (`100%` blind!) | L0/L1 `SessionWarmUp` (`SessionStart <= 500` tok) points directly to `workstreams/<ws>.md` + prior session IDs + suggested next action; 1 native `read_file` loads full pivot arc, rejections, and deliverables with zero MCP dependency. |
| **S6** | **39-child AFK session (`calm-comet`) hits `@executor` rate limit mid-wave and lands `11` `/atomic-git-commit` commits over `4m 38s`.** | YES (39 flat cards, `0/11` commits linked!) | Synthesizes nested `WorkflowLoop` tree (`delivery -> research/implement -> tdd/review_remediate/commit`), records real models (`deepseek-v4.1-flash` vs `gemini-4-neon#xhigh`), attributes all `11` commits, and guards `COMMIT_STAGE_CLOSED` against mid-burst splits until closure/turn-idle. |
| **S7** | **Teammate force-pushes/rebases branch after local `VerificationReceipt` passed.** | Partially handled | `CommitBatch` `patch-id` links rebased commits (`is_reachable=0, superseded_by_sha`), `O(dirty)` digest flips `ReceiptFreshness -> stale_by_commit`, and `MultiFactorStaleness` surfaces exact drifted files. |
| **S8** | **Two zero-commit workstreams are simultaneously active on `main` within `24h`, and user opens a new chat typing `"continue"`.** | N/A (`work_unit = 0`) | Repo stop-vocabulary filter + BM25/vector margin guard (`δ_margin`) sets `assignment_state = 'ambiguous'`, surfaces top-2 candidate jump paths in warm-up without silent mis-merge, and enables 1-click GUI/CLI reassign. |
| **S9** | **Agent runs `bun run prepublishOnly` (fails), then passes 1-file `bun test test/boundaries.test.ts`, then edits a file before the 15s poller reads logs.** | YES (masks red gate & forges green!) | Multi-lane `VerificationScope` keeps `full_gate = fail` dominant over `targeted_test = pass`; `CaptureTiming = polled_log` detects `file.mtime > tool.completed_at` and marks receipt `stale_by_edit`. |
| **S10** | **Repo has 2 linked worktrees on different branches + parent-workspace session (`kind-cabin`).** | YES (cache clobber & `Behind (clean)` bleed) | Normalized `blob_parse_cache(blob_sha, extractor_version)` + `worktree_file_entry(worktree_id, rel_path)` isolates worktrees; active-only project staleness eliminates historical bleed; parent-workspace path citations link cleanly. |
| **S11** | **Repo accumulates `1,500` `.audit/` reports, scratch meeting notes, and `.planning/archive/` folders alongside real multi-level `PRD -> Epic -> Arch -> Spec -> Plan -> Ticket` & nested `sub-AGENTS.md`/`GLOSSARY.md`.** | YES (`2,594` polluted `repo_doc` rows!) | Two-Tier `LivingArtifact` contract admits ONLY the 9 living artifact families (`0` `.audit/`/archive/scratch rows in `living_artifact`), binds nested `sub-AGENTS.md` and `src/*/GLOSSARY.md` directly to their owning `ModuleBoundary`, binds `{phase}-VERIFICATION.md` `covered_digest` to `VerificationReceipt`, and preserves `parent_artifact_id` + GitHub issue/label lineage (indexed in `classification_tag`). |
| **S12** | **Upstream `ADR-012` or `SPEC` requirement changes, OR a precedent `review_remediate` loop fails its gate after downstream tickets/deliverables were already drafted.** | YES (timestamp-only checks show "fresh"!) | **6-Factor Staleness & Conflict Engine** hashes semantic anchors and traverses `ecosystem_edge` (`specifies`, `precedes_loop`), flagging downstream `Ticket`s, loops, and subagent warm-ups as `PARTIAL_DRIFT` or `PRECEDENT_INVALIDATED` regardless of recent timestamps! |
| **S13** | **Air-gapped / offline corporate laptop has no cached ONNX weights on Day 1; later connects and enables local embeddings across 10 repos.** | N/A (no vector memory) | `LocalEmbedder` degrades cleanly with zero crash to FTS5 BM25 + identifier-trigram sparse + relevance-gated graph & `tunnel_structural` RRF; once local ONNX/Ollama is available, daemon cron backfills `vectors.sqlite` incrementally by `content_fingerprint` (`1.19 ms` cold room / `0.89 ms` warm [`7.25 ms` cold] wing / `6.98 ms` warm [`24.49 ms` cold] 10-repo Tunnel scan in `9.63 MB`) with zero disruption to `control-plane.sqlite`. |
| **S14** | **User switches seamlessly between OpenCode (native + Steward Antigravity/Devin), standalone Antigravity CLI, Claude Code, Cursor, and Codex on the same repo.** | YES (OpenCode-only tools & broken `eager: true` MCP!) | Every harness reads the exact same `.agents/skills/**` pack, atomic `~/.hivemind/projects/<slug>/` views, `hivemind` CLI, and strictly `4` cross-platform MCP tools (`orient`, `search`, `traverse`, `record`, zero `eager: true`), delivering identical L0/L1 warm-up and NL recall everywhere. |
| **S15** | **User clicks any OpenCode session (native OR Steward-bridged Antigravity/Devin) on the left sidebar on a 2,600-session repo (`hivemind-steward-oc-devin-dev`).** | YES (E4.5 showed `WORKSTREAMS (101)`, `~10,000` cloned artifact rows, grey error pill, 4 duplicate stale pills, raw 412-char bash script!) | `SessionTrajectory` binds directly to `MountedSession.id` (resolving Steward bridges via `foreign_run_link`), rendering ONLY that session's compact header (one status badge), default-collapsed turn/loop/subagent I/O timeline, and collapsed related cross-harness runs — zero duplicate session lists, zero artifact chains, zero raw shell wrappers. |
| **S16** | **User opens a brand-new blank session (0 turns, including Steward-hosted Antigravity) and clicks `@ Mention` on a past session turn, subagent run, or related Antigravity run in `1:Trajectory` or `2:Map`.** | YES (E4.5 had 0 warm-up on `STEWARD_OWNED_PROVIDERS`, flattened newlines via `sanitizeHumanText`, and zero `@ Mention` chip!) | Clicking `@ Mention` attaches a native OpenCode `TrajectoryMentionChip` (`ComposerNote` via `screen.composer.attach` + `focus()`) carrying newline-preserved structured trajectory anchors (session/run/turn/subagent/harness/branch/files/summary — NEVER flattened by `sanitizeHumanText`). Because OpenCode forwards `ComposerNote` inside the user prompt to EVERY provider (native + Steward), the agent auto-retrieves connected ecosystem context and fills all gaps immediately. |
| **S17** | **Heavy brownfield repo accumulates 100+ historical sessions, 4 ancient failed receipts, 10 latest passing receipts, and `.agents/skills/domain-modeling/ADR-FORMAT.md`.** | YES (E4.5 minted 837 immortal `active` workstreams with `2001-01-01` timestamps, admitted `ADR-FORMAT.md`, marked 26.1% ADRs `CONTRADICTS_CODE`, and latched `GATE_REGRESSION` forever!) | Only root non-noise human sessions mint/join workstreams (all 4 matching precedences wired + auto-close inactive workstreams + valid epoch clamp); `.agents/**`, `skills/**`, and `*-FORMAT.md` templates are excluded from `living_artifact`; `living_artifact.workstream_id` & `ecosystem_edge` bind from touched sessions/commits; `DocFactVerdict` never suppresses valid historical ADRs from default search; `store/lib/staleness.ts` evaluates **latest receipt per scope** (eliminating permanent `GATE_REGRESSION` latching). |
| **S18** | **Observed bash command contains quoted semicolons (`git commit -m "fix; bun test"`), shell wrappers (`cd ... > /private/var/folders/.../g3d.log ...`), or `bun run typecheck; echo ok` / `EXIT=1`.** | YES (E4.5 forged fake PASS receipts, promoted `typecheck; echo ok` to `full_gate`, missed `EXIT=1`, and dumped 412-char `/private/var/folders/...` wrappers!) | `passive-receipts.ts` and `closeout.ts` perform quote-aware command splitting, strip redirections before scope classification, return `null` for non-test segments (never promoting `echo ok` to `full_gate`), detect `EXIT=<non-zero>` / never default missing exit to `pass`, and store clean concise command labels. |
| **S19** | **Agent calls `hivemind_search` with `repo: "."`, `repo: "hivemind-substrate"`, or natural-language queries on a 10-repo store (`vectors.sqlite` + `tunnels.ts`), or calls `hivemind_orient` / `hivemind_record` / `hivemind_traverse(mode="impact")`.** | YES (E4.5 stalled `1.5s` on `~1,150 COUNT(*)`, leaked wrong-repo hits, wasted 50% tokens on `results === hits`, had `0/3,621` embedded vectors, returned 40-commit-old commits via `seq_order DESC`, and broke 4 `hivemind_record` fields!) | `tunnels.ts` uses batched `lookupGraphNodesLiteFromDb` (`< 30 ms`, zero `COUNT(*)` storm); `repo` enforces strict Wing filtering and resolves `"."` from client CWD + project names; `room_id` rejects non-matching nulls; `execution_run` maps to `PalaceHall`; `queries.ts` orders commits by `committed_at DESC`; `orient` eliminates markdown+JSON double-budgeting and `search` removes `results === hits`; `record-ops.ts` + `commands-record.ts` unify on exact `mcp-schemas.ts` parity; `LocalEmbedder` retries cleanly on availability and indexes artifact bodies + turn summaries so `with_vec > 0`. |
| **S20** | **Human runs `hivemind setup` / `npx hivemind-substrate` / `hivemind run bun --version` / Desktop `[Wire Harnesses]` / `[Stage Handoff Bundle]` on a 0-workstream or non-OpenCode repo.** | YES (E4.5 dumped 8–12 untracked files into git, wrote `./opencode.json` unconditionally, crashed HTTP 500 on 0-workstream handoff, broke Desktop buttons with `ENOENT`, and swallowed `hivemind run` stdout & `--version`!) | `hivemind setup` & Desktop `[Wire Harnesses]` default to `--global` matching `/api/setup` (`0` git repo pollution); `bin/install.mjs` adds `--skip-opencode`; `launcher.ts` resolves packaged local binary without requiring global `npx` PATH; `stageHandoffBundleInTx` resolves/synthesizes a workstream cleanly without HTTP 500; `hivemind run` streams stdout and forwards flags like `bun --version`; `commands-hook.ts` parses E4 orient schema (`0` `- Commit undefined: undefined`). |

---

## 9. Revision 2 Domain Refinements: Session-Bound Trajectory, Visual Map Canvas, Click-to-Mention & 5-Law Live-DB Repairs (`RF-SUB-13`, `ADR-014`)

Post-`E4.5` pure-code and live-DB forensics ([`RF-SUB-13`](../research/RF-SUB-13-pure-code-adversarial-and-live-stress-audit.md)) proved that surfacing internal agent-memory tables (`living_artifact` chains, 837 prompt-minted workstreams, raw bash wrappers) in the human Desktop sidebar inverted consumer ownership while leaving 5-law live-DB gaps (`0` embedded vectors, `0` `handoff_bundle`s, `0` `learned_pattern`s, `437/437` null `living_artifact.workstream_id`, permanent `GATE_REGRESSION` latching, `1.5s` tunnel `COUNT(*)` storms, and `STEWARD_OWNED_PROVIDERS` silence). Revision 2 locks four domain invariants without altering the 25-object schema or 7-module DAG:

### 9.1 `SessionTrajectory` Aggregate (Active-Session-Bound Human Read Model)
- **Identity & Binding:** Anchored strictly to the active host session (`MountedSession.id` in OpenCode Desktop), resolving both native OpenCode `ExecutionRun`s (`native_uri` / `run_id`) AND Steward-bridged Antigravity/Devin/external runs via `ForeignRunLink` (`foreign_run_link`) so one canonical root trajectory loads immediately on left-sidebar click.
- **Hierarchical Structure (Default-Collapsed Progressive Disclosure):**
  1. **Compact Session Header:** Human session title, `branch@shortSha`, harness & actual `model_ref`, valid `started_at`/`duration_ms` (clamped against epoch corruption — never Jan 1, 2001 / 25.9-yr durations), and **one** calm high-level status badge (no duplicate stale pills, no grey fallback on combined conflict verdicts, no raw shell wrappers).
  2. **Turn Timeline (`TurnAnchor` nodes, default collapsed):** Collapsed row displays turn index, timestamp/duration, prompt headline, agent/harness, loop kind/status, and compact `{commits, files, subagents}` counts. Expanding reveals: **Input Prompt**, **Tasks & Nested `WorkflowLoop`s**, **Real `assistant_outcome_summary`**, **Nested Subagent `TaskDispatch` Runs** (each default-collapsed with role, harness, model, duration, status -> expand reveals subagent's **Input Prompt** & **Output Summary** persisted zero-DDL in existing `turn_anchor(run_id = child_run_id, turn_seq = 1)` with `deliverable_card_path` / `hivemind_fts` fallback while root workstream/loop aggregators filter `execution_run.depth = 0`, touched files, and linked commit SHAs), and high-level linked `CommitBatch`es/files.
  3. **Related Cross-Harness / Cross-Session Activity (default collapsed):** Deterministically links other runs across harnesses (Antigravity, Devin, Claude Code, Cursor, Codex, T3, or sibling OpenCode sessions) via typed relationship edges: `edited_same_files` (shared `git_file_event` / `working_tree_delta` / `scope_paths`), `foreign_bridge` (`foreign_run_link`), `shared_artifact` (shared `living_artifact` / ticket citation via `ecosystem_edge`), and `same_branch` (same worktree/branch & overlapping temporal window).
  4. **Fresh Blank Session State (0 observed activity — `HTTP 200` Contract):** Whenever `sessionId` is empty, brand-new, unobserved in `execution_run`, or has zero observed activity under the unified 5-signal **`hasObservedSessionActivity`** predicate (`turnCount`, `commitCount`, `subagentCount`, `touchedFileCount`, `hasRunReceipt` — applied identically across trajectory and recent-session queries), `GET /api/projects/:id/sessions/:sessionId/trajectory` returns **`HTTP 200`** `{ ok: true, state: "blank", project_id, session_id, trajectory: null, pulse, recent_sessions, canvas }` (never `404`; `404` is reserved strictly for unknown `projectId`), rendering a minimal repo/branch status pulse plus a searchable, **4-layer categorized Recent Human Sessions** picker (Layer 0 Repo/Branch, Layer 1 Module/Scope, Layer 2 Session Frame/Stage/Tickets, Layer 3 Verification Status) strictly filtering out subagent prompt runs (`depth > 0`, `parent_run_id IS NOT NULL`, prompt-noise titles like `"You are a subagent..."` or `"what next?"`) so the human can expand any past session and `@ Mention` it straight into the new chat.

### 9.2 `TrajectoryCanvas` & `TrajectoryMentionChip` Invariants
- **`TrajectoryCanvas` (`2:Map`):** Projects the exact same `SessionTrajectory` read model (or repo skeleton + top recent human sessions on a blank session) into a deterministic, browser-safe node-and-edge graph (`parent_session -> skeleton/branches/turns -> subagent_runs` + `related_cross_harness_runs` connected by labeled `edited same files`, `foreign bridge`, `shared artifact`, `same branch` edges). Branches default collapsed with `+N` expand toggles; clicking any node opens a docked inspector with timeline (start/end/duration), input & output messages, files/commits, relationship edges, expand/collapse children, **`@ Mention in Chat`**, and **`Open Session`** (when backed by an OpenCode session).
- **`TrajectoryMentionChip` (Universal Click-to-`@ Mention` Continuity):** Every node in `1:Trajectory` and `2:Map` (session, turn, loop, subagent, related cross-harness run, canvas node) supports 1-click `@ Mention` attaching a native OpenCode `ComposerNote` (`screen.composer.attach(...)` + `screen.composer.focus()`) whose `subject` preserves raw multi-line structured trajectory anchors (`Session`, `Run/Turn/Subagent ID`, `Harness/Model`, `Branch@SHA`, `Files/Commits`, `Distilled Summary`) with **zero `sanitizeHumanText` newline stripping**. Because OpenCode injects `ComposerNote` directly into the outgoing user prompt across **all** providers, this bridges native AND `STEWARD_OWNED_PROVIDERS` (Antigravity/Devin) without mutating `system[0]` or conflicting with Steward's KV-prefix custody!

### 9.3 Five-Law Ecosystem Truth Invariants Restored on Live Data (`EQL-1..EQL-5`)
1. **Workstream & Living Artifact Hygiene (`EQL-1`):** Only root non-noise human sessions (`depth === 0`, `parent_run_id === null`, non-subagent prompt text) may mint/join a `workstream`; enable all 4 matching precedences (`branch`, `citedArtifactPaths`, `vectorScores`, explicit lineage) without premature candidate blinding; auto-close inactive workstreams after inactivity/closure; exclude `.agents/**`, `skills/**`, harness dotfiles, and template files (`*-FORMAT.md`) from `living_artifact`; bind `living_artifact.workstream_id` and `ecosystem_edge` from touched sessions/commits; eliminate dead `work-units/` view duplication & broken `01-ATLAS.md` links; wire non-crashing producers/consumers for `handoff_bundle` (zero HTTP 500 when 0 workstreams exist), `learned_pattern`, and `retrospective_note`.
2. **Truthful Timestamps, Receipts, Staleness & Loop Distillation (`EQL-4`):** Clamp invalid `started_at` epochs (zero Jan 1, 2001 timestamps); evaluate `GATE_REGRESSION` strictly from the **latest receipt per `VerificationScope`** (zero permanent historical latching); parse observed commands with quote-aware splitting, redirection stripping, clean wrapper-stripped command labels, `EXIT=<non-zero>` failure detection, and strict non-test rejection (`typecheck; echo ok` never becomes `full_gate`); prevent `DocFactVerdict` from suppressing historical ADRs from default search; prevent `loop-synthesizer` from scraping angry user vents or subagent safety guardrails into `DO NOT RE-PROPOSE`; lift `antigravity-protobuf` 4 MB cliff via tail-read + extract assistant output summaries + fix `poller.ts` SQLite `MAX(..., NULL)` orphan reaper; exclude English slash pairs (`CI/CD`, `read/write`) from `autosplit.ts` file paths.
3. **Fast, Scoped, Vector-Backed Pure-NL Retrieval (`EQL-2`, `EQL-3`, `EQL-5`):** Replace per-tunnel `queryGraphInspect` with batched `lookupGraphNodesLiteFromDb` (`0` `COUNT(*)` storm; `queryGraphInspectFromDb` gates `tableCounts` opt-in); enforce strict `repo` Wing scoping + fail-closed `X-Hivemind-Repo` absolute-path header resolution for relative `repo` paths over HTTP MCP/API (plus client CWD + project-name resolution over stdio); fix `room_id` null bypass & add `execution_run` to `entityKindToHall`; order `commit_batch` by `committed_at DESC`; stop `blob-extractors.ts` SQL stopword false positives and `.agents`/`expect(received)` noise tunnels (expiring stale/noisy tunnels); add FTS5 `AND -> OR` fallback before seed expansion in `traverse(query)` + CLI/MCP `impact` parity; eliminate `orient` markdown+JSON double-budgeting and `search` `results === hits` duplication; make `LocalEmbedder` retry cleanly when runtime/model becomes available, index artifact bodies & turn summaries, and ship an out-of-the-box working CPU ONNX or fast deterministic local semantic embedder (`fallback:local-dense-384`, time-sliced CPU backfill) so `with_vec > 0`; rewrite `skills/hivemind-*/SKILL.md` and `mcp-schemas.ts` in plain natural language!
