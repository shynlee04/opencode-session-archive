---
name: hivemind-project-init
description: Index a Git repository's module boundaries, contracts, living docs, and architecture decisions into Hivemind, piping verified JSON into hivemind ingest-map with zero guessed paths or commit SHAs. Use when onboarding or re-indexing a codebase.
---

# Hivemind Project Init

Index a repository's module layout, public entrypoints, test commands, co-change pairs, and living docs, then enrich the index with verified architecture decisions via `hivemind ingest-map` without guessing any file paths or commit SHAs.

## Prerequisites & Rules

- Run inside a valid Git repository (`git rev-parse --show-toplevel` succeeds).
- Pair native file/search tools (`read`, `glob`, `rg`, `git`) with the 4 MCP tools (`hivemind_orient`, `hivemind_search`, `hivemind_traverse`, `hivemind_record`).
- **Read-Only GitHub Metadata:** Hivemind passively reads `github_issue`, `labels`, and `Issue:` trailers; never mutate remote GitHub issues or labels without explicit approval.

## Workflow

1. **Bootstrap and inspect the deterministic Git & module scan**

   ```sh
   hivemind orient --repo <path> --json
   ```

   - Or call `hivemind_orient` (`mode: "main"`). Unindexed repos bootstrap automatically under `~/.hivemind/` with zero files written into the repo.
   - Review `project_id`, `head_sha`, `branch`, `counts.modules`, `counts.artifacts`, and `active_workstreams`.

2. **Check blast radius, module contracts, and doc-vs-code warnings**

   ```sh
   hivemind impact --repo <path> --paths <comma-separated-key-paths> --json
   ```

   - Or call `hivemind_traverse` with `mode: "impact"` and `paths: [...]` to inspect owning module contracts, nested `AGENTS.md`/`GLOSSARY.md` rules, cross-module callers, co-change neighbors, covering test commands, and `CONTRADICTS_CODE` warnings.

3. **Verify real manifests, entrypoints, research docs, and Git commits**
   - Inspect actual manifests (`package.json`, `Cargo.toml`, `pyproject.toml`, `go.mod`, `Makefile`, `CODEOWNERS`), research docs (`.planning/research/{SUMMARY,STACK,PITFALLS,FEATURES,ARCHITECTURE}.md`, `.planning/codebase/{STACK,ARCHITECTURE}.md`), and `git log -n 10 --oneline`.
   - **Zero-Hallucination Rule:** Every `root_path`, `manifest_path`, `entrypoints[]`, `target_ref`, and `evidence_ref` MUST exist in live Git. `hivemind ingest-map` rejects unknown paths or SHAs atomically with zero partial writes.

4. **Pipe verified architecture enrichment JSON into `hivemind ingest-map`**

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

5. **Confirm search recall and graph links**
   - Run `hivemind_search` (natural-language hybrid search) or `hivemind traverse --repo <path> --query "<module-or-decision-term>" --depth 2 --json`.

## Exit Verification

Run these checks before completing project initialization:

```sh
hivemind orient --repo <path> --json
hivemind traverse --repo <path> --query "<module-or-decision-term>" --depth 2 --json
hivemind doctor --strict --json
```
