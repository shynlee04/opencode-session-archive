---
kind: ticket
id: E42-03
uri: hm://coding-projects/hivemind-substrate/tickets/E42-03
phase: code-atlas-living-artifacts-and-ecosystem-ddl
title: "src/git-intel/ Blob-SHA Polyglot Code Atlas, Two-Tier ModuleBoundary, Filtered CoChange & LivingArtifactScanner"
status: done
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [E4.2]
requirements: [REQ-E4-04, REQ-E4-05, REQ-E4-12]
spec_requirements: [REQ-E4-04, REQ-E4-05, REQ-E4-12]
adr_anchors: [ADR-007, ADR-009, ADR-012]
domain_context_anchors: [GLOSSARY.md, .planning/architecture/CODEBASE-DESIGN-E4.md]
dependencies: [E42-02]
write_lease: [src/git-intel/index.ts, src/git-intel/lib/module-scan.ts, src/git-intel/lib/blob-atlas.ts, src/git-intel/lib/living-artifacts.ts, src/git-intel/lib/cochange.ts, src/git-intel/lib/project-scan.ts, src/git-intel/lib/git-watch.ts, src/git-intel/lib/portable.ts, src/git-intel/lib/path-safety.ts, test/git-intel.test.ts]
file_surface: [src/git-intel/index.ts, src/git-intel/lib/module-scan.ts, src/git-intel/lib/blob-atlas.ts, src/git-intel/lib/living-artifacts.ts, src/git-intel/lib/cochange.ts, src/git-intel/lib/project-scan.ts, src/git-intel/lib/git-watch.ts, src/git-intel/lib/portable.ts, src/git-intel/lib/path-safety.ts, test/git-intel.test.ts]
code_anchors: [src/git-intel/index.ts, src/git-intel/lib/module-scan.ts, src/git-intel/lib/blob-atlas.ts, src/git-intel/lib/living-artifacts.ts, src/git-intel/lib/cochange.ts]
test_anchors: [test/git-intel.test.ts]
proves: "bun test test/git-intel.test.ts && bun run lint:boundaries && bun run typecheck"
validation_grep: "blob_parse_cache|worktree_file_entry|BlobExtractor|scanLivingArtifacts @ src/git-intel/ test/git-intel.test.ts"
probe_anchors: [.planning/research/RF-SUB-11-live-session-forensics-and-e3-premise-failure.md]
tdd: true
github_issue: null
---

# E42-03: `src/git-intel/` Blob-SHA Polyglot Code Atlas, Two-Tier `ModuleBoundary`, Filtered CoChange & `LivingArtifactScanner`

## Requirements / user outcome

- **Requirements:** `REQ-E4-04`, `REQ-E4-05`, `REQ-E4-12` · **Slice:** `E4.2` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-007`, `ADR-009`, `ADR-012`
- **Outcome:** Replace E3's `module_node = 1` collapse, `minCoCommits = 1` noise, and flat `doc-scan.ts` (`2,594` polluted rows) with Engine A: normalized `blob_parse_cache(blob_sha, extractor_version)` + `worktree_file_entry(worktree_id, rel_path)` behind `BlobExtractor` (`D-E4-5`, `< 5 s` cold / `< 50 ms` inc on `913k` LOC), two-tier `ModuleBoundary` discovery (manifests + depth-2 architectural packages), cross-module imports + contract tokens + test coverage edges, filtered `cochange_edge` (`co_commits >= 2, max_files <= 15`), and strict 9-family `living_artifact` admission (`0` `.audit/`/archive/scratch rows, nested `**/AGENTS.md`/`**/GLOSSARY.md` bound to owning `ModuleBoundary`, `covered_digest`, `classification_tag` labels/triage roles, `DocFactVerdict`) — keeping every `src/git-intel/lib/*.ts` file strictly `< 400` LOC.

## Scope / non-goals

- **Included:**
  - `src/git-intel/lib/blob-atlas.ts`: zero-native-dep polyglot `BlobExtractor` (`TS/JS`, `Python`, `Go`, `Rust`, `Java/Kotlin`, `SQL`, `YAML/CI`, `Docker`, `Terraform`), extracting exports, imports, contract tokens (HTTP, IPC/RPC, SQL, env, CI), and test targets keyed by `(blob_sha, extractor_version)`, plus `worktree_file_entry` per-worktree isolation.
  - `src/git-intel/lib/module-scan.ts`: Tier A manifests (expanding `"workspaces"`) + Tier B depth-2 sub-packages (`src/<pkg>/`, `packages/<pkg>/`, `services/<svc>/`, `apps/<app>/`, `internal/<pkg>/`) linked via `parent_module_id`.
  - `src/git-intel/lib/cochange.ts`: `co_commits >= 2`, `max_files_per_commit <= 15`, unified `noise.ts` + `STATE.md`/`STRUCTURE.md`/`UAT.md` exclusions.
  - `src/git-intel/lib/living-artifacts.ts` *(deleting `src/git-intel/lib/doc-scan.ts`)*: strict 9-family admission, parent hierarchy, `owning_module_id` binding for nested `AGENTS.md`/`GLOSSARY.md`, `covered_digest`, passive GitHub issue/label extraction into `classification_tag`, and mechanical `DocFactVerdict`.
  - `src/git-intel/lib/{project-scan,git-watch,portable,path-safety}.ts` + `src/git-intel/index.ts`: wire full Stage A + incremental blob diffing.
- **Excluded (non-goals):** `/atomic-git-commit` trailer attribution (`E43-02`).

## Blocked by

- `E42-02`

## Owner / write set

- **Owner role:** `executor`
- **Write lease:** `src/git-intel/{index.ts,lib/{module-scan,blob-atlas,living-artifacts,cochange,project-scan,git-watch,portable,path-safety}.ts}` *(retires `doc-scan.ts`)*, `test/git-intel.test.ts`

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/git-intel.test.ts && bun run lint:boundaries && bun run typecheck`
- **Failing direction (RED):** Fails if a single-manifest multi-package repo collapses to `module_node = 1`, if linked worktrees clobber each other's `blob_parse_cache` entries, if `cochange_edge` records `co_commits = 1` or `.audit/` files, if `living_artifact` admits any `.audit/`/archive/scratch file, or if any `src/git-intel/lib/*.ts` file reaches `>= 400` LOC.
- [x] `REQ-E4-04`: Two-tier `ModuleBoundary` + `blob_parse_cache` + `worktree_file_entry` extracts imports, contracts, test coverage, and `co_commits >= 2` co-change across multi-branch worktrees with zero clobber.
- [x] `REQ-E4-05`: `scanLivingArtifacts` admits all 9 canonical families, binds nested `**/AGENTS.md` & `**/GLOSSARY.md` to `owning_module_id`, indexes labels in `classification_tag`, grades `DocFactVerdict`, and admits `0` noise rows.
- [x] `REQ-E4-12`: `doc-scan.ts` is deleted and every `src/git-intel/lib/*.ts` file is `< 400` LOC.
- [x] Verification: `bun test test/git-intel.test.ts && bun run lint:boundaries && bun run typecheck` exits `0`.

## Runtime / UAT

- **Real journey:** Delivers Day-1 500k+ LOC Code & Artifact intelligence (`J1`, `S10`, `S11`) in `< 5 s` cold / `< 50 ms` incremental.
- **Gate status:** `done`.
