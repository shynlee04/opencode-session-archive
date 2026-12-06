---
name: hivemind-project-init
description: Perform Stage B semantic enrichment for Hivemind Substrate on any Git repository by inspecting live manifests, code, and git history, then piping strictly verified JSON into hivemind ingest-map.
---

# Hivemind Project Init (Stage B Semantic Enrichment)

Use this workflow after or alongside Stage A deterministic scanning to enrich a repository's `ModuleNode` boundaries, test commands, entrypoints, and grounded architectural `decision` records in `~/.hivemind/control-plane.sqlite` without guessing or hallucinating paths or commit SHAs.

## Prerequisites

- Ensure `hivemind` is available (or invoke `bun src/cli/index.ts` inside `hivemind-substrate`).
- Operate inside a valid Git repository (`git rev-parse --show-toplevel` succeeds).

## Workflow

1. **Orient and inspect deterministic Stage A state**

   ```sh
   hivemind orient --repo <path> --json
   ```

   - On a cold Git repository, `hivemind orient` transparently runs Stage A deterministic initialization (`bootstrapped: true`) with zero files written inside the repository.
   - Check `project_id`, `head_sha`, `branch`, `counts.modules`, `counts.docs`, and `active_decisions`.

2. **Check co-change coupling and impacted test commands**

   ```sh
   hivemind impact --repo <path> --paths <comma-separated-key-paths> --json
   ```

   - Inspect `affected_modules`, `cochange_neighbors`, `matching_patterns`, and `linked_docs`.

3. **Verify real manifests, entrypoints, docs, and Git commits**

   - Read actual repository manifests (`package.json`, `Cargo.toml`, `pyproject.toml`, `go.mod`, `Makefile`, `BUILD.bazel`, `CODEOWNERS`), architecture docs/ADRs, and entrypoint files directly with disk tools (`read`, `glob`, `rg`).
   - Run `git log -n 10 --oneline` or `git rev-parse HEAD` to obtain real commit SHAs.
   - **Strict Anti-Hallucination Rule:** Every `root_path`, `manifest_path`, `entrypoints[]` entry, `target_ref`, and `evidence_ref` (file path or 7–40 hex Git commit SHA) MUST exist in the live repository or Git object database. `hivemind ingest-map` rejects unknown paths or unknown commit SHAs loudly with zero partial writes.

4. **Pipe verified Stage B JSON into `hivemind ingest-map`**

   ```sh
   cat <<'JSON' | hivemind ingest-map --repo <path> --stdin --json
   {
     "base_commit_sha": "<real-git-head-sha>",
     "modules": [
       {
         "root_path": "<verified-relative-dir-or-.>",
         "name": "<module-name>",
         "kind": "workspace|app|service|package|domain|shared|infra",
         "language_primary": "<language>",
         "manifest_path": "<verified-manifest-relpath>",
         "entrypoints": ["<verified-entrypoint-relpath>"],
         "test_commands": ["<verified-test-command>"],
         "owner_hint": "<team-or-handle-from-CODEOWNERS>",
         "updated_commit_sha": "<real-commit-sha>"
       }
     ],
     "decisions": [
       {
         "target_ref": "<verified-relpath-or-.>",
         "evidence_ref": "<real-commit-sha-or-verified-doc-relpath>",
         "category": "architecture",
         "summary": "<concise grounded invariant or boundary decision>"
       }
     ]
   }
   JSON
   ```

5. **Confirm enrichment and FTS recall**

   ```sh
   hivemind orient --repo <path> --json
   hivemind traverse --repo <path> --query "<module-or-decision-term>" --depth 2 --json
   ```

   - Confirm `init_stage` is updated (`B_enriched`), `git status` remains clean (unless `--portable` was explicitly requested), and enriched modules/decisions are recallable via `traverse`.
