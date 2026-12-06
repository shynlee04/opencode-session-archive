---
name: hivemind-project-init
description: Perform Stage A+B Code Atlas, living-artifact registration, and research baseline linking on any Git repository, piping verified JSON into hivemind ingest-map with zero hallucinated paths or SHAs.
---

# Hivemind Project Init (Stage A+B Code Atlas & Semantic Enrichment)

Use this workflow to inspect deterministic **Engine A** state (multi-level `ModuleBoundary` nodes, cross-cutting contracts, test ownership, filtered co-change, and `LivingArtifact` `DocFactVerdict`s), link living research baselines, and pipe verified Stage B enrichment into `hivemind ingest-map` without guessing paths or commit SHAs.

## Prerequisites & Policy

- Operate inside a valid Git repository (`git rev-parse --show-toplevel` succeeds).
- Use native disk tools (`read`, `glob`, `rg`, `git`) plus the 4 cross-platform MCP tools (`hivemind_orient`, `hivemind_search`, `hivemind_traverse`, `hivemind_record`).
- **Explicit-Only GitHub Sync (`D-E4-6`):** Hivemind indexes `github_issue`, `labels`, and `Issue:` trailers passively; never mutate remote GitHub issues/labels without explicit operator authorization.

## Workflow

1. **Orient and inspect deterministic Stage A state**

   ```sh
   hivemind orient --repo <path> --json
   ```

   - Or invoke `hivemind_orient` (`mode: "main"`). Cold repos auto-bootstrap Stage A out-of-repo under `~/.hivemind/` with zero repo writes.
   - Check `project_id`, `head_sha`, `branch`, `counts.modules`, `counts.artifacts`, and `active_workstreams`.

2. **Check blast radius, module contracts, and `CONTRADICTS_CODE` warnings**

   ```sh
   hivemind impact --repo <path> --paths <comma-separated-key-paths> --json
   ```

   - Or invoke `hivemind_traverse` with `mode: "impact"` and `paths: [...]` to inspect owning `ModuleBoundary` contracts, nested `AGENTS.md`/`GLOSSARY.md` constraints, cross-module callers, filtered co-change (`co_commits >= 2`), covering test commands, and `CONTRADICTS_CODE` warnings.

3. **Verify real manifests, entrypoints, research baselines, and Git commits**
   - Inspect actual manifests (`package.json`, `Cargo.toml`, `pyproject.toml`, `go.mod`, `Makefile`, `CODEOWNERS`), research baselines (`.planning/research/{SUMMARY,STACK,PITFALLS,FEATURES,ARCHITECTURE}.md`, `.planning/codebase/{STACK,ARCHITECTURE}.md`), and `git log -n 10 --oneline`.
   - **Strict Anti-Hallucination Rule:** Every `root_path`, `manifest_path`, `entrypoints[]`, `target_ref`, and `evidence_ref` MUST exist in live Git. `hivemind ingest-map` fails closed with zero partial writes on unknown paths or SHAs.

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

5. **Confirm enrichment, hybrid recall, and graph links**
   - Query `hivemind_search` (natural-language 4-signal recall) or `hivemind traverse --repo <path> --query "<module-or-decision-term>" --depth 2 --json`.

## Mandatory `EQL-3` Exit Gate

Run these exit checks before completing project initialization:

```sh
hivemind orient --repo <path> --json
hivemind traverse --repo <path> --query "<module-or-decision-term>" --depth 2 --json
hivemind doctor --ecosystem --strict --json
```
