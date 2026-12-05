# Glossary

Canonical domain terms for `hivemind-substrate`. Read before naming types, entities, tools, or documents.

## Repository & Change Truth (Layer 0)

- **Project:** A canonical Git repository registered with the control plane and identified by its canonical root path and remote fingerprint.
  _Avoid_: workspace (use Worktree for a checked-out directory or editor window).
- **Worktree:** A checked-out working directory attached to a Project (primary or linked), tracking its branch, head commit, upstream divergence, and live working-tree deltas.
- **CommitBatch:** An ordered unit of repository history anchored to a Git commit, parent links, tree digest, stable patch identity, primary change sector, module ownership, attribution metadata, and reachability state so provenance survives rebases, amends, and squash merges.
  _Avoid_: raw commit log, flat diff.
- **GitFileEvent:** An indexed per-file modification record belonging to a CommitBatch that links a repository-relative path and Change Sector to its commit timestamp, enabling fast path-history lookups and co-change analysis.
- **Change Sector:** The coarse functional classification of a repository path (`code`, `test`, `docs`, `config`, `infra`, or `generated`) used to group changes and separate material edits from noise.
- **WorkingTreeDelta:** An uncommitted file change inside a Worktree classified by materiality (`material`, `context`, `noise`, or `blocked`) and attributed via content-hash chains to an active harness run or external editor, isolating untracked workspace noise from real tracked changes.
  _Avoid_: dirty count (when conflating untracked noise with material tracked edits).

## Project-Wide Intelligence & Custody (Layer 1)

- **ModuleNode:** A language-agnostic architectural unit within a Project (workspace, app, service, package, domain, shared library, or infrastructure component) discovered from repository manifests, build definitions, and ownership metadata without requiring custom syntax parsers.
- **RepoDoc:** A repository documentation artifact discovered without mandatory YAML frontmatter, classified by inferred kind, headings, module linkage, and code-relative freshness state (`current`, `code_drifted`, or `stale`).
  _Avoid_: governance doc (when implying mandatory frontmatter metadata).
- **Temporal Co-Change Coupling (CoChangeEdge):** The conditional probability $P(F_A \mid F_B) = \frac{\text{Commits}(F_A \cap F_B)}{\text{Commits}(F_B)}$ that file $F_A$ changes alongside $F_B$ across repository commit history, surfacing hidden cross-sector dependencies across code, tests, configuration, and infrastructure.
- **Deterministic Bootstrap (Stage A):** The zero-LLM, reproducible initial scan of a Project that indexes recent CommitBatches, Worktrees, manifest-derived ModuleNodes, zero-YAML RepoDocs, and Temporal Co-Change Coupling in seconds without mutating the repository.
- **Semantic Enrichment (Stage B):** An optional, agent-authored refinement of architectural summaries, module boundaries, and domain notes that is validated against live Git paths and commits before entering the control plane.
- **Portable Team Layer:** An optional, merge-safe, secret-scrubbed in-repository knowledge layer combining a concise module map, append-only team decision and pattern ledgers, and standard Git commit trailers; disabled by default so the control plane leaves zero repository footprint unless explicitly opted in.

## Work, Cross-Harness Trajectories & Continuity (Layer 2)

- **Trajectory Control Plane:** The multi-project, Git-anchored control plane normalizing repository history, cross-harness execution trees, compaction continuity, verification receipts, and learned patterns inside a single out-of-repo derived store, where Layer 2 trajectories act strictly as decaying lenses over Layer 0 Git truth.
- **WorkUnit:** A durable goal or slice of work within a Project (epic, milestone, pull request, ticket, branch goal, or ad-hoc task) anchoring related CommitBatches, ExecutionRuns, VerificationReceipts, and blockers.
- **ExecutionRun:** A normalized record of a single agent session or delegated worker across any supported harness, linked into a multi-level parent-child hierarchy with its harness, execution mode, role, active model reference, status, and Git head anchor.
  _Avoid_: session, conversation, thread, session transcript, raw message log.
- **ForeignRunLink:** A deterministic cross-harness equivalence edge unifying a host-bridged session with its underlying external harness trajectory so bridged runs appear once in the execution tree without double-counting.
- **CompactionEpoch:** A bounded continuity checkpoint produced when an ExecutionRun compacts, checkpoints, or hands off, anchored to the live Git head and working-tree digest alongside touched paths, decisions, and open blockers.
  _Avoid_: raw transcript dump, semantic session digest.
- **StalenessVerdict:** A deterministic read-time classification (`VALID`, `BEHIND_CLEAN`, `PARTIAL_DRIFT`, or `SUPERSEDED`) comparing a prior ExecutionRun or CompactionEpoch against the current repository head and external edits on its touched paths.
- **Git Continuity Packet:** A token-budgeted, Git-verified orientation summary (active goal, repository head, verified and unverified paths, recent CommitBatches, open blockers, and active pitfalls) seeded into a newly split or cross-harness session without transplanting foreign session identifiers.
- **Handoff Packet:** A Git Continuity Packet prepared specifically to transfer active ownership of a WorkUnit from one harness to a fresh native trajectory on another harness.
  _Avoid_: foreign session transplant, raw transcript export.
- **Continuation State:** Harness-owned session binding and checkpoint state required by a host or adapter to resume execution on an existing native trajectory. Distinct from derived control-plane memory.
- **Progressive Context Hop:** The three-tier token-budgeted disclosure model separating Hop-0 (cache-safe ambient orientation), Hop-1 (on-demand graph orientation, traversal, and impact queries), and Hop-2 (direct native repository inspection).
- **Keyed Onboarding Block:** A cache-safe, non-prefix instruction block updated asynchronously at task or slice transitions without mutating the immutable session-start system prefix.
- **Adaptive Read-Only Opener:** A strictly read-only database access discipline for external harness stores that adapts cleanly between active shared-memory mode and cleanly-closed immutable mode without creating sidecar files, mutating foreign state, or stalling live writers.

## Verification Receipts & Self-Learning (Layer 3)

- **VerificationReceipt:** A tamper-evident execution record for a test, typecheck, lint, or build command binding exit status, normalized error signature, duration, Git head commit, and covered dirty-tree digest, automatically invalidated to stale whenever a newer commit or edit alters covered files.
  _Avoid_: command receipt, audit check, prose claim.
- **Reported Outcome:** What an agent or child session claims in prose or idle status, which may diverge from actual command or test execution.
- **Verified Outcome:** Deterministic proof grounded in a fresh passing VerificationReceipt over the current repository tree.
- **Closeout Receipt Gate:** The integrity check refusing to advance a WorkUnit to engineering-verified or done status unless fresh passing VerificationReceipts cover the live repository tree and intact test files.
- **LearnedPattern:** A bounded, reusable failure-to-fix rule scoped to a Project or ModuleNode and automatically synthesized only when a failing VerificationReceipt is followed on the same branch or WorkUnit by a passing receipt of the same command within a bounded repair diff.
- **RetrospectiveNote:** A categorized operational lesson or recorded decision scoped to a Project, ModuleNode, or harness, backed by a concrete evidence reference and tracked through active, promoted, superseded, or obsolete lifecycle states.

## Human Surfaces, Auto-Split & ACP Interoperability

- **Multi-Project Control Center:** The human-facing control surface presenting live status across all registered Projects, deduplicated cross-harness ExecutionRun trees ordered by real activity, typed CommitBatches, truthful VerificationReceipt states, interactive setup flows, and read-only graph inspection without fabricated statuses or mechanical compiler telemetry.
  _Avoid_: Human Coordination Cockpit, Cockpit.
- **Auto-Split Decision Engine:** The deterministic multi-signal evaluator scoring repository drift, context or compaction fatigue, scope discontinuity, and multi-slice overload (`stay`, `suggest_split`, or `strong_split`); it defaults to non-intrusive interactive split suggestions before submission and supports opt-in autonomous auto-forking between milestones into a fresh linked ExecutionRun seeded with a Git Continuity Packet.
  _Avoid_: git fork, mid-turn prompt teleportation.
- **ACP Agents Registry:** The official public catalog of ACP-implementing agents supplying identity metadata, distribution commands, archive checksums, and authentication capabilities, complemented by local host overrides and vendor dialect adapters.
- **RegistryHarnessId:** The canonical client-resolved harness identifier assigned from the ACP Agents Registry or local host override catalog so vendor dialect rules, capabilities, and trajectories stay isolated without trusting self-declared remote strings.
- **Hybrid Registry Strategy:** Combining the official ACP Agents Registry for generic discovery, distribution metadata, and baseline authentication with host-preferred local CLI overrides, vendor tool dialects, multi-account authentication state, and detached child observers where the Registry is silent.
- **Quarantined Harness:** An ACP harness explicitly isolated from automatic discovery or execution by local operator policy due to unverified provenance, protocol defects, or security risk, while remaining visible with its quarantine status.
- **Artifact Integrity Verdict:** The three-state provenance classification (`sha256-verified`, `local-override`, or `unpinned-upstream`) separating fail-closed checksum verification, local executable precedence, and explicit opt-in consent for unpinned upstream distributions.
- **Shared ACP Contract:** A zero-runtime-dependency contract seam defining canonical ACP event shapes, registry provenance types, declarative vendor tool spellings, and typed host binding schemas across co-plugins while keeping execution custody and control-plane custody disjoint.
