# Glossary

Canonical domain terms for `hivemind-substrate`. Read before naming types, tables, tools, or documents.

## Memory Boundaries & The Box of Context

- **Box of Context:** The finite linear token buffer sent to the model on a single request, partitioned into System Invariants, Ambient Topological Map, Active Task & Dialogue, and JIT Snippets.
- **Active Context:** The outgoing `event.messages` and `event.system` payload assembled by the host harness for a single LLM step.
- **Keyed Onboarding Block:** A non-prefix instruction slot updated at task or slice transitions without mutating the immutable session-start system prefix, preserving provider prompt-cache hit rates.
- **Persisted Record:** Raw rows and files written by a host harness or tool runtime (such as OpenCode session parts, host key-value bindings, shadow Git trees, or spill files).
- **Retrievable Memory:** Structured, content-addressed records in the Substrate archive and SQLite index queryable deterministically across sessions, harnesses, and compactions.
- **Continuation State:** Harness-owned session binding and checkpoint state required to resume execution on the original foreign trajectory (`devin`, `antigravity`, or `opencode`). Distinct from Retrievable Memory.

## The Four-Layer Control Plane (`Epic E2`)

- **Code & Test Intelligence (Layer 1):** Event-driven structural graph of files, symbols, import/call edges, normalized code fingerprints, temporal co-change probabilities, and test-impact edges delivered exclusively to AI agents.
- **Living Core Governance (Layer 2):** Standardized YAML-frontmatter and canonical URI graph linking specifications, ADRs, glossary domains, tickets, code anchors, and verification receipts, combining advisory in-turn context with gated closeout verification.
- **Governance Readiness:** Non-destructive three-state assessment (`complete`, `partial`, or `uninitialized`) reporting whether a repository's core steering, skeleton, domain, workflow, and reference artifacts are present and valid without mutating files.
- **Closeout Receipt Gate:** Tamper-evident verification check enforced strictly when transitioning a slice or ticket to engineering-verified or done status, proving passing exit status, non-empty requirement anchors, intact test file digests, and a matching workspace tree digest over code, test, and configuration paths (excluding planning and archive directories).
- **Project Synthesis Knowledge-Base (Layer 3):** Event-driven, task-conditional index over pinned reference checkouts, skills, research artifacts, and grounded failure-to-repair error patterns.
- **Trajectory Control Plane (Layer 4):** Single-writer event-sourced projection normalizing multi-harness sessions, turns, items, hash-chained edit attributions, and verification receipts alongside 3-way hybrid retrieval.
- **The Spine (Historical E1 Layer 1):** Append-only physical ground truth (content-addressed blobs, JSONL transcripts, shadow Git trees, repository `.git` history, and workspace files). Never dumped raw into Active Context.
- **The Honeycomb (Historical E1 Layer 2):** Queryable relational and structural SQLite graph index unifying sessions, delegations, file touches, provenance chains, AST skeletons, PageRank scores, and co-change couplings.
- **Artifacts & Viewports (Historical E1 Layer 3):** Token-budgeted, role-specific projections synthesized from The Honeycomb and The Spine.

## Dual-Persona Surfaces & Human Coordination

- **Human Coordination Cockpit:** The human-facing operator interface (`Agents`, `Timeline`, `Actions`, `Harnesses`) presenting active agents in charge, plain-English trajectory milestones, pending approvals or workflow nudges, and natural-language steering without raw mechanical compiler telemetry.
- **Agent-Only Intelligence:** Bounded structural, test-impact, duplicate-similarity, and architectural-drift signals (`overview`, `impact`, `similar`, `drift`) reserved exclusively for AI agent tools and never rendered onto human operator views.
- **Natural-Language Intent Router:** The deterministic parser classifying plain-English operator directives into explicit steering, cross-harness handoff, pause-and-summarize cancellation, or clarification prompts without silent guessing.
- **Workflow Nudge:** A plain-English actionable recommendation surfaced in the operator inbox when workspace edits invalidate prior test receipts, violate architectural boundaries, or match a recurring error pattern.
- **Handoff Packet:** A token-budgeted cross-harness transfer summary containing the active goal, verified files, unverified files, and unresolved blockers, launching a fresh native trajectory on the target harness with zero foreign session ID transplanting.

## Cross-Harness Ingestion, ACP Registry & Daemon Outbox

- **ACP Agents Registry:** The official public catalog of ACP-implementing agents supplying identity metadata, distribution commands, archive checksums, and authentication eligibility, complemented by local host overrides and vendor dialect adapters.
- **Hybrid Registry Strategy:** Using the official ACP Registry for generic discovery, distribution metadata, and baseline auth capabilities while retaining host-preferred CLI precedence, vendor tool dialects, multi-account auth state, and detached child observers where the Registry is silent.
- **Artifact Integrity Verdict:** The three-state provenance classification (`sha256-verified`, `local-override`, or `unpinned-upstream`) assigned to a resolved agent artifact so fail-closed checksum verification, local executable precedence, and explicit user opt-in for unpinned upstream distributions remain distinct.
- **Shared ACP Contract:** A zero-runtime-dependency contract seam defining canonical ACP event shapes, registry provenance types, declarative vendor tool spellings, and typed binding schemas across co-plugins while keeping execution and control-plane custody disjoint.
- **Canonical Trajectory Projection:** The harness-agnostic relational model (`Session`, `Turn`, `Item`, `EditAttribution`, `VerificationReceipt`, `ProvenanceEdge`) normalizing events from Tier-1 and Tier-2 harnesses without coupling to unstable private stores.
- **Command-to-Outbox Loop:** Single-writer SQLite WAL discipline in which serialized commands atomically commit projections, idempotency receipts, and leased outbox work items executed asynchronously outside database locks.
- **Three-Way RRF Recall:** Hybrid retrieval fusing sparse BM25 full-text matches, optional local dense-vector cosine similarity, and graph/recency priors via Reciprocal Rank Fusion (`k = 60`), degrading cleanly to two-way sparse-plus-graph ranking offline.

## Trajectory, Delegation & Provenance

- **Semantic Session Digest:** The materialized natural-language identity card for a session tree enabling meaning-based search rather than opaque ID hunting.
- **Intent Pivot:** A classified human message along a session trajectory linked to its lossless content-addressed prompt text.
- **Delegation Turn:** A single parent-to-child stop interval keyed by `(parent_session_id, call_id, turn_index)` preserving every `spawn`, `send`, and `continue` turn without overwriting prior turns.
- **Trajectory Milestone:** A discrete stopped turn, user redirect, delegation handoff, or compaction checkpoint linking prompt, response, tool calls, step snapshots, and outcome classifications.
- **Snapshot Artifact:** A working-tree file draft extracted from OpenCode's shadow Git bare repository preserving uncommitted edits across garbage collection.
- **Spill Artifact:** An untruncated tool or shell output file captured before host retention sweeps and stored content-addressed.
- **Provenance Chain:** The verifiable causal graph connecting `AuditFinding -> DecisionOrRedirect -> ProposedRepair -> FileTouch/Commit -> VerificationReceipt`.
- **Step Snapshot:** The pair of shadow Git tree SHAs (`start_tree`, `end_tree`) captured before and after an assistant step.
- **Reported Outcome:** What a child session or assistant message claims in prose or host idle status, which may diverge from actual tool or test execution.
- **Verified Outcome:** Deterministic proof anchored to an executed command, exit code, output digest, Git `head_sha`, `worktree_tree_sha`, and test file hashes, automatically downgraded to stale when a covered path is later edited without a newer passing receipt.

## Working-Set Valve & Code Intelligence

- **Assistant Step Watermark:** The pruning boundary anchored to the `N`-th most recent assistant message ID rather than the latest user message, enabling mid-turn pruning during long autonomous runs.
- **Fact Breadcrumb:** The compact replacement stub injected for thinned tool calls and outputs, preserving tool name, target range, character count, and content-addressed blob handle.
- **Working-Memory Manifest:** The compact ledger summarizing read files (fresh, slice, or stale), modified files, loaded skills, and co-change alerts for agent consumption.
- **File Read Slice (`FileReadCapture`):** Normalized capture of a host file read separating the raw tool output blob from the line-slice content hash used for staleness reconciliation.
- **JIT Read Skeleton Footer:** The compact structural zoom-out footer appended when a host file read is truncated, surfacing symbol line spans and temporal co-change hints for targeted follow-up reads.
- **Compaction Continuation Packet:** The deterministic `< 1,200`-token post-compaction brief synthesized read-only from pre-synced projections across intent pivots, working memory, delegations, provenance, and structural entrypoints.
- **AST Code Skeleton:** A deterministic syntax outline defaulting to exported declarations and Depth-2 class/factory members with single `[Lstart-Lend]` anchors.
- **Code Fingerprint:** Normalized syntax token digest and MinHash signature per symbol enabling pre-authoring duplicate detection across modules.
- **Test-Impact Edge:** A weighted relationship mapping a source file or symbol to the minimal test files impacted via observed coverage, static imports, or temporal co-change.
- **Temporal Co-Change Coupling:** The conditional probability $P(F_A \mid F_B) = \frac{\text{Commits}(F_A \cap F_B)}{\text{Commits}(F_B)}$ that file $F_A$ changes alongside $F_B$ across repository commit history.
- **Three-Sector Co-Change Graph:** A unified structural and temporal coupling graph linking planning governance documents, implementation source code, and test suites as first-class sectors so edits in any sector surface affected artifacts across all three.
