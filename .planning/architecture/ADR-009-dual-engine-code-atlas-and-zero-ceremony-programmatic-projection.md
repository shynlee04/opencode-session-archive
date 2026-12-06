---
id: ADR-009
kind: adr
uri: hm://coding-projects/hivemind-substrate/architecture/ADR-009
title: "Dual-Engine Code Atlas, Passive Verification Receipt Capture & Terminal-Native Atomic Markdown Projections"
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
  - .planning/architecture/PRODUCT-REDESIGN-E4.md
  - .planning/architecture/DOMAIN-MODEL-E4.md
  - .planning/architecture/CODEBASE-DESIGN-E4.md
---

# ADR-009: Dual-Engine Code Atlas, Passive Verification Receipt Capture & Terminal-Native Atomic Markdown Projections

- **Status:** `accepted` — Accepted on `2026-12-06` following owner HITL ratification of `D-E4-1..D-E4-8`, pre-`E4.4` Bun ONNX spike confirmation ([`RF-SUB-12`](../research/RF-SUB-12-bun-onnx-embedder-spike.md)), and independent `spec-review` Pass #2 `PASS` ([`SPEC-REVIEW-E4.md`](../reviews/SPEC-REVIEW-E4.md)) on `SPEC-E4-01`. Harmonized with [`ADR-012`](./ADR-012-living-artifact-skills-nested-loops-and-ecosystem-laws.md) and [`ADR-013`](./ADR-013-local-vector-memory-palace-warmup-and-minimal-mcp-surface.md).
- **Date:** 2026-12-06
- **Amends / Partially Supersedes:** [`ADR-007`](./ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md) (replaces manifest-only `module_node`, manual-only `VerificationReceipt`, noisy `minCoCommits=1` co-change, uncapped 15s FTS5 epoch churn, and MCP-first `eager: true` tool delivery).
- **Preserves:** [`ADR-004`](./ADR-004-hybrid-daemon-and-steward-coplugin-boundary.md) (`DEC-02` Steward co-plugin isolation, single-writer WAL), [`ADR-005`](./ADR-005-acp-registry-hybrid-and-tiered-harness-rollout.md) (Hybrid ACP Registry, `quarantine.json`, `ArtifactIntegrityVerdict`, AST-banned private stores), and `ADR-007`'s core custody invariants (out-of-repo `~/.hivemind/`, passive `.git/` watch, `O(dirty)` SHA-256 receipt digest, `Adaptive Read-Only Opener`, zero KV-prefix mutation, opt-in `--portable`).

## Context

Live UAT on `2026-12-06` ([`RF-SUB-11`](../research/RF-SUB-11-live-session-forensics-and-e3-premise-failure.md)) proved four structural failures in `ADR-007`'s Layer 1, Layer 3, and delivery design:

1. **Blind on Day-1 500k LOC Corporate Takeovers:** Manifest-only `module_node` discovery collapsed `hivemind-substrate`'s 8-module architecture into `module_node = 1`. `cochange_edge` (`2,153` rows on substrate, `4,346` on steward) stored single-commit bulk noise (`minCoCommits = 1`), and `repo_doc` indexed `1,555` `.audit/` files without checking whether any doc contradicted live code.
2. **Write-Waiting Semantic Tables (`0` Value Without Manual Ceremony):** `verification_receipt` stayed at `0` on `hivemind-substrate` (and `1` timed-out manual run on `hivemind-steward`) despite dozens of real `bun test`/`prepublishOnly` runs, leaving `learned_pattern = 0` permanently.
3. **Database Fragmentation & Bloat (`69.7 MB` for 2 Repos):** Unfingerprinted 15s re-upserts of uncapped `compaction_epoch` summaries (up to `108.5 KB`) into FTS5 with `auto_vacuum = 0` produced `2,112` FTS segments and `33.2 MB` of dead freelist pages (`47.7%` of DB size).
4. **Fragile MCP-Only Tool Visibility (`agy 1.5.25` Eager Drop):** Global `mcp_config.json` `eager: true` / `antigravity/alwaysLoad: true` caused Antigravity `1.5.25` ACP sessions to drop `hivemind_orient` from both `Lazy:` and `Eager:` tool lists, proving MCP alone cannot be the sole delivery channel.

## Alternatives Considered

1. **Option A — Heavy Native AST/LSP Daemon (`web-tree-sitter` + `tsgo` + `pyright` + `gopls`):** High single-language symbol precision, but introduces multi-GB RAM overhead, native/WASM packaging hazards, `30–120 s` cold scans on `950k` LOC, and still misses cross-cutting SQL/YAML/CI/route contracts.
2. **Option B — Fix E3 Bugs Only (Keep Manifest-Only Layer 1 & Explicit `hivemind run --`):** Fixes bloat and status bugs, but leaves agents completely blind to cross-module imports, contracts, covering tests, stale contradicting docs, and passive test outcomes.
3. **Option C — Normalized Git-Blob-SHA-Cached Polyglot Code Atlas + Scope/Timing-Sound Passive Receipt Observer + Terminal-Native Atomic Markdown Projections *(Proposed)*:** Zero native deps, empirically verified **`286–838 ms`** cold / **`2.24 ms`** incremental / **`2.66 MB`** DB on `opencode@v2` (`913,832` LOC), zero manual bookkeeping ceremony, and 100% harness-independent consumption via plain `read`/`rg`/`glob`/`hivemind`.

## Decision

1. **Add Engine A — Normalized Git-Blob-SHA-Cached Polyglot Code, Contract & Test Atlas (`blob_parse_cache` + `worktree_file_entry`):**
   - Separate the immutable parse cache **`blob_parse_cache(blob_sha, extractor_version)`** (reusable across all branches and linked worktrees with zero cache clobber; bumping `extractor_version` cleanly invalidates stale parses) from the mutable per-worktree index **`worktree_file_entry(worktree_id, rel_path)`** behind a narrow `BlobExtractor` interface covering Tier-1 polyglot files (`TS/JS`, `Python`, `Go`, `Rust`, `Java/Kotlin`, `SQL`, `YAML/CI`, `Docker`, `Terraform`).
   - Expand `module_node` discovery to **two deterministic tiers**: workspace/build manifests (`package.json` expanding `"workspaces"`, `go.mod`, `Cargo.toml`, `pyproject.toml`, `pom.xml`, `Makefile`, `BUILD.bazel`, `.github/workflows`, `CODEOWNERS`) **plus** depth-2 architectural packages (`src/<pkg>/`, `packages/<pkg>/`, `services/<svc>/`, `apps/<app>/`, `internal/<pkg>/`) linked via `parent_module_id`.
   - Extract exports, cross-module imports, cross-cutting contract tokens (HTTP routes, IPC/RPC channel IDs, SQL tables, env keys, CI jobs), and code-to-test ownership edges combined with statistically filtered co-change (`co_commits >= 2`, `max_files_per_commit <= 15`, unified noise exclusions).
   - Grade every candidate living artifact mechanically against live `HEAD` paths/symbols using `DocFactVerdict` (`GROUNDED | PARTIAL_DRIFT | CONTRADICTS_CODE` on admitted `living_artifact` rows; raw candidate files graded `NOISE` are rejected before insertion, governed by [`ADR-012`](./ADR-012-living-artifact-skills-nested-loops-and-ecosystem-laws.md)'s Two-Tier Living Artifact Contract — binding nested `sub-AGENTS.md` and `**/GLOSSARY.md` to owning `ModuleBoundary` nodes while keeping non-living notes and `.audit/` noise out of active tables).
2. **Enable Sound Passive `VerificationReceipt` Capture, Multi-Lane `VerificationScope` & Auto-Synthesized `LearnedPattern`s:**
   - Passively observe recognized test/typecheck/lint/build command executions from OpenCode `session_message` tool parts, Antigravity `transcript.jsonl`, and Tier-2 `PostToolUse` hooks, minting `VerificationReceipt` rows (`origin = 'observed_tool'`, classified by `receipt_scope`: `full_gate | suite_test | targeted_test | typecheck | lint | build` and `capture_timing`: `synchronous | polled_log`).
   - **Capture-Timing Soundness Invariant:** Synchronous hooks (`PostToolUse` / `hivemind run`) bind live `git_head_sha` + `O(dirty)` digest; asynchronous polled logs MUST check `tool.completed_at` against `max(material_delta.mtime)` and `latest_commit.committed_at`, minting `stale_by_edit` / `stale_by_commit` whenever any edit or commit landed after `tool.completed_at` (preventing forged green proof over untested changes!).
   - **Multi-Lane Closeout Invariant:** `evaluateReceiptHealth` aggregates across lanes (never single latest row), ensuring a passing `targeted_test` can NEVER mask a failing `full_gate` or unlock `CloseoutReceiptGate`.
   - Keep `hivemind run --` (`origin = 'cli'`) and CI webhook/CLI ingestion (`origin = 'ci'`) as explicit higher-trust tiers.
   - Automatically synthesize bounded module-scoped `LearnedPattern`s whenever a failing receipt (`error_sig_normalized`) is followed by a passing receipt of the same command within a bounded repair diff (`<= 15` files, `<= 400` changed LOC).
3. **Promote Terminal-Native Atomic Markdown Views (`~/.hivemind/projects/<slug>/`) to Primary Agent Surface, Pair With Strict 4-Tool MCP + Local Vector Memory & Fix SQLite Hygiene:**
   - Atomically project bounded Markdown jump cards (`00-WARMUP.md <= 500` tok, `00-INDEX.md <= 250` tok, `01-ATLAS.md <= 800` tok, `modules/<mod>.md <= 400` tok, `artifacts/<id>.md <= 400` tok, `loops/<id>.md <= 400` tok, `workstreams/<ws>.md <= 500` tok, `deliverables/<d>.md <= 400` tok, `handoffs/<ho>/MANIFEST.md <= 800` tok, `patterns/<pat>.md <= 400` tok) so any model with `read`, `rg`, `glob`, or `hivemind` CLI gets `100%` of control-plane value without depending on MCP.
   - Remove `eager: true` / `antigravity/alwaysLoad: true` from global MCP setups to eliminate the `agy 1.5.25` eager-drop bug, capping custom cross-platform MCP tools strictly at **`4`** (`hivemind_orient`, `hivemind_search`, `hivemind_traverse`, `hivemind_record` per [`ADR-013`](./ADR-013-local-vector-memory-palace-warmup-and-minimal-mcp-surface.md)) backed by sibling local vector store `vectors.sqlite` and paired with `.agents/skills/**` ([`ADR-012`](./ADR-012-living-artifact-skills-nested-loops-and-ecosystem-laws.md)).
   - Enforce `PRAGMA auto_vacuum = INCREMENTAL`, SHA-256 content fingerprinting before every SQLite/FTS5/vector upsert (zero unchanged FTS/vector rewrites), hard `<= 4 KB` cap on indexed epoch summaries, unified noise exclusions across all scanners, and periodic `PRAGMA incremental_vacuum` + `INSERT INTO hivemind_fts(hivemind_fts) VALUES('optimize')` to hold multi-repo `control-plane.sqlite` strictly **`< 15 MB`** (with disposable `vectors.sqlite` `< 10 MB` across 10 repos).

## Consequences & Risks

- **Positive:** Solves Day-1 500k LOC corporate takeover (**Journey J1**), eliminates the `0`-row receipt/pattern dead zone, cuts DB size by `> 80%`, and immunizes agents against host MCP quirks.
- **Risk — Lexical Extraction Precision:** Zero-dep lexical extractors may miss dynamic metaprogramming or complex type-only re-exports. *Mitigation:* All extractors sit behind `BlobExtractor`; a targeted `web-tree-sitter` adapter can plug into the same seam later without touching callers, schema, or views if real benchmarks justify it.
- **Risk — Noisy Passive Command Classification or Post-Edit Race:** A partial single-file test or a delayed log poll after subsequent edits must never masquerade as a current full-suite closeout gate. *Mitigation:* Enforce `receipt_scope` multi-lane aggregation (`targeted_test` never clears failed `full_gate`), `capture_timing` post-edit timestamp verification (`polled_log` downgrades to `stale_by_edit` if `max_delta_mtime > completed_at`), and `CloseoutReceiptGate` scope verification against owning module's `fast_test_cmd`/`ci_test_cmd`.
