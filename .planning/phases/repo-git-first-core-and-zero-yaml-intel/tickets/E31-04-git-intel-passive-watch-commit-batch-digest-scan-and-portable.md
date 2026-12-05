---
kind: ticket
id: E31-04
uri: hm://coding-projects/hivemind-substrate/tickets/E31-04
phase: repo-git-first-core-and-zero-yaml-intel
title: "src/git-intel/ Passive .git/ Watch, CommitBatch/patch-id, O(dirty) Digest, Stage A/B & --portable"
status: engineering_verified
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [VS-1]
requirements: [REQ-E3-02, REQ-E3-03, REQ-E3-04, REQ-E3-07]
spec_requirements: [REQ-E3-02, REQ-E3-03, REQ-E3-04, REQ-E3-07]
adr_anchors: [ADR-007]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: [E31-02, E31-03]
write_lease: [src/git-intel/index.ts, src/git-intel/lib/git-watch.ts, src/git-intel/lib/commit-batch.ts, src/git-intel/lib/delta-attr.ts, src/git-intel/lib/cochange.ts, src/git-intel/lib/project-scan.ts, src/git-intel/lib/receipt-digest.ts, src/git-intel/lib/portable.ts, test/git-intel.test.ts]
file_surface: [src/git-intel/index.ts, src/git-intel/lib/git-watch.ts, src/git-intel/lib/commit-batch.ts, src/git-intel/lib/delta-attr.ts, src/git-intel/lib/cochange.ts, src/git-intel/lib/project-scan.ts, src/git-intel/lib/receipt-digest.ts, src/git-intel/lib/portable.ts, test/git-intel.test.ts]
code_anchors: [src/git-intel/index.ts, src/git-intel/lib/git-watch.ts, src/git-intel/lib/commit-batch.ts, src/git-intel/lib/delta-attr.ts, src/git-intel/lib/cochange.ts, src/git-intel/lib/project-scan.ts, src/git-intel/lib/receipt-digest.ts, src/git-intel/lib/portable.ts]
test_anchors: [test/git-intel.test.ts]
proves: "bun test test/git-intel.test.ts && bun run lint:boundaries && bun run typecheck"
validation_grep: "patch-id|lstatSync|is_reachable|superseded_by_sha|validateAndIngestStageBMap|merge=union @ src/git-intel/ test/git-intel.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW-E3.md, .planning/research/RF-SUB-10-e3-architecture-remediation-and-patterns.md]
tdd: true
github_issue: null
---

# E31-04: `src/git-intel/` Passive `.git/` Watch, `CommitBatch`/`patch-id`, `O(dirty)` Digest, Stage A/B & `--portable`

## Requirements / user outcome

- **Requirements:** `REQ-E3-02`, `REQ-E3-03`, `REQ-E3-04`, `REQ-E3-07` · **Slices:** `VS-1` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-007`
- **Outcome:** Build the polyglot Git-first intelligence module (`< 400` LOC per file in `src/git-intel/lib/*.ts`): passive `.git/` FS watcher (`500 ms` debounce, zero `core.hooksPath` mutation), linked worktree enumeration, ordered `CommitBatch` + `git_file_event` indexer with 50-sync/450-async `git patch-id --stable` rewrite tracking, salvaged SHA-256 `WorkingTreeDelta` materiality classifier isolating untracked noise, polyglot 6-sector `CoChangeEdge` graph, deterministic Stage A + Git-validated Stage B scanner (`validateAndIngestStageBMap`), Parallel Method 1 `O(dirty)` receipt digest (zero `git write-tree`, safe on gitlinks/symlinks), and scrubbed opt-in `--portable` `.hivemind/` layer (`merge=union`).

## Scope / non-goals

- **Included:**
  - `src/git-intel/index.ts` and `src/git-intel/lib/{git-watch,commit-batch,delta-attr,cochange,project-scan,receipt-digest,portable}.ts` (every `lib/*.ts` strictly `< 400` LOC).
  - Read-only salvage from `src/changes/hash-chain-solver.ts` and `src/honeycomb/cochange.ts` (minus TS symbol edges).
  - `test/git-intel.test.ts` with real temporary `git init` repos, linked worktrees, rebase/amend/squash rewrites, submodule gitlink (`160000`) & symlink fixtures, hallucinated Stage B payloads, and `--portable` secret-rejection tests.
- **Excluded (non-goals):**
  - TS-only AST/PageRank analysis, modifying `core.hooksPath`/`.git/hooks/*`, invoking `git write-tree`, or touching/deleting legacy `src/changes/` or `src/honeycomb/`.

## Blocked by

- `E31-02`, `E31-03`

## Owner / write set

- **Owner role:** `executor` (`tdd` red -> green -> refactor)
- **Write lease:** `src/git-intel/index.ts`, `src/git-intel/lib/{git-watch,commit-batch,delta-attr,cochange,project-scan,receipt-digest,portable}.ts`, `test/git-intel.test.ts`
- **Shared-write serialization:** Feeds Git truth, polyglot intel, and `O(dirty)` digests into `src/cli/` (`E31-05`) and `src/daemon/` (`E32-02`).

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/git-intel.test.ts && bun run lint:boundaries && bun run typecheck`
- **Failing direction (RED):** Fails if any `src/git-intel/lib/*.ts` file is `>= 400` LOC; if `git-watch` modifies `core.hooksPath` or `.git/hooks/*`; if rebase/amend/squash fails `patch-id` `is_reachable = 0, superseded_by_sha`; if `receipt-digest` invokes `git write-tree` or crashes on gitlinks (`160000`) / symlinks; if Stage A creates in-repo files without `--portable`; if Stage B accepts a hallucinated path or commit SHA; or if `--portable` fails to add `merge=union` or writes unscrubbed secrets.
- [x] `REQ-E3-02`: `git-watch`, `commit-batch`, and `delta-attr` observe `.git/` passively (`0` `core.hooksPath` mutations), mark rebased/squashed commits `is_reachable = 0, superseded_by_sha` via `git patch-id --stable`, parse Git trailers, and isolate untracked `.claude/skills/...` noise from material tracked changes.
- [x] `REQ-E3-03` / `REQ-E3-07`: `project-scan`, `cochange`, and `receipt-digest` classify manifests + zero-YAML `RepoDoc` freshness (`current|code_drifted|stale`), reject hallucinated Stage B paths/SHAs loudly (`ValidationError`), compute canonical `path_a < path_b` polyglot co-change edges, and compute Parallel Method 1 `O(dirty)` digests safely over gitlinks/symlinks without `git write-tree`.
- [x] `REQ-E3-04` / `REQ-E3-12`: `portable` writes scrubbed `.hivemind/{map.md, decisions.jsonl, patterns.jsonl}` + `.gitattributes` `*.jsonl merge=union` only on `--portable`, enforcing `scrubPortableRecord` fail-closed; every `src/git-intel/lib/*.ts` file is `< 400` LOC.
- [x] Verification: `bun test test/git-intel.test.ts && bun run lint:boundaries && bun run typecheck` passes with 0 errors.

## Runtime / UAT

- **Real journey:** Any polyglot Git repo initializes cleanly with zero repo pollution, survives teammate rebases/squashes, and computes `< 50 ms` dirty tree digests.
- **Gate status:** `engineering_verified` (`bun test test/git-intel.test.ts` -> 10 pass, 0 fail, 109 expect(); `bun test test/boundaries.test.ts` -> 37 pass, 0 fail, 260 expect(); `bun run lint:boundaries` -> 0 violations across 186 modules / 1012 deps; `bun run typecheck` -> exit 0; all 11 `src/git-intel/lib/*.ts` files `< 400` LOC, max 331 LOC; `opencode@v2` Stage A smoke `4,616 ms`; independent review `PASS`).
