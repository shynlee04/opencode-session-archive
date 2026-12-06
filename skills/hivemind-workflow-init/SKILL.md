---
name: hivemind-workflow-init
description: Standardize repository living-artifact conventions, nested module AGENTS/GLOSSARY bindings, and explicit-only GitHub issue/label contracts for Hivemind Substrate (Tier 0 -> Tier 1).
---

# Hivemind Workflow Init (Tier 0 -> Tier 1 Standardization)

Promote any repository to **Tier 1** (`workflow_contract_tier: "1_standardized"`) by establishing canonical living-artifact paths, nested module bindings, and explicit-only GitHub issue/label rules without creating orphan or non-living markdown bloat.

## Living Artifact Contract (9 Canonical Families)

Record repo conventions under `docs/agents/{artifacts,domain,issue-tracker,triage-labels,harness-and-agents}.md` and `.agents/{rules,skills}.json`:

| Family | Canonical Paths |
|---|---|
| `constitution` | Root `AGENTS.md` / `CLAUDE.md`, nested module `**/AGENTS.md`, `docs/agents/*.md` |
| `skeleton` | `.planning/{PROJECT,ROADMAP,MILESTONES,STATE}.md`, `STRUCTURE.md` |
| `domain_vocabulary` | Root `GLOSSARY.md` / `GLOSSARY-MAP.md`, nested module `**/GLOSSARY.md` |
| `architecture_decision` | `ADR-*`, `decisions.tsv`, `docs/ways-of-work/plan/<epic>/arch.md`, blueprints |
| `product_breakdown` | `docs/ways-of-work/plan/<epic>/epic.md`, `<feature>/prd.md`, `.planning/{SPEC,UI-SPEC,AI-SPEC}.md`, `.planning/phases/<slug>/{phase}-{SPEC,UI-SPEC,AI-SPEC}.md` |
| `execution_plan` | `<feature>/implementation-plan.md`, `PLAN.md`, `plans/<NN>-<slug>.md`, `TICKET-INDEX.md` |
| `ticket` | `.planning/phases/<slug>/tickets/<PREFIX>-<NN>.md` (`id`, `phase`, `status`, `dependencies`, `github_issue`) |
| `discovery_research` | `.planning/wayfinder/*`, `.planning/research/*`, `.planning/codebase/*`, `{phase}-RESEARCH.md`, `RF-*.md` |
| `quality_loop_artifact` | `{phase}-{VALIDATION,VERIFICATION,UAT}.md`, `.planning/debug/<slug>.md`, `HANDOFF.md` |

- **Excluded from `living_artifact`:** scratch notes, `.audit/**`, `.planning/archive/**`, `milestone-archive.md`, and session exports (`session-*.{md,json}`).

## Explicit-Only GitHub Sync Policy (`D-E4-6`)

- The Hivemind daemon **reads** `github_issue`, `labels`, `Issue:`, and `Ticket:` metadata passively into `living_artifact` and `classification_tag` (`ticket`, `epic:<slug>`, `phase:<slug>`, `plan`, `wayfinder:*`, 5 canonical `triage` roles `needs-triage | needs-info | ready-for-agent | ready-for-human | wontfix`, and optional `loop:debug | loop:research | loop:review | loop:uat`).
- The daemon **never** creates, edits, or labels remote GitHub issues automatically. Remote GitHub writes require explicit operator/skill invocation (e.g., `to-tickets` or authorized `gh` CLI).

## Workflow

1. **Install the 4-skill pack & inspect current repo state**

   ```sh
   hivemind setup-skills --project <repo> --json
   hivemind orient --repo <repo> --json
   ```

2. **Align `docs/agents/*.md`, `.agents/{rules,skills}.json`, and nested module docs**
   - Ensure nested `**/AGENTS.md` and `**/GLOSSARY.md` sit inside real `ModuleBoundary` roots so `owning_module_id` binds deterministically.
   - Use strictly the 4 cross-platform MCP tools (`hivemind_orient`, `hivemind_search`, `hivemind_traverse`, `hivemind_record`) in agent guidance.

3. **Record Tier-1 standardization in the control plane**
   - Call `hivemind_record` with `kind: "workflow_init"`, `payload: { workflow_contract_tier: "1_standardized", target_modules: ["..."] }` (or `hivemind record --repo <repo> --kind workflow_init --payload '{"workflow_contract_tier":"1_standardized"}' --json`).

## Mandatory `EQL-3` Exit Gate

Run all three commands before declaring workflow initialization complete:

```sh
hivemind setup-skills --project <repo> --check --json
hivemind init --repo <repo> --json
hivemind doctor --ecosystem --strict --json
```
