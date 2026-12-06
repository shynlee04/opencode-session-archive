---
name: hivemind-workflow-init
description: Set up standardized repository documentation conventions, nested module guides and glossaries, and read-only GitHub issue metadata rules for Hivemind Substrate. Use when standardizing a repo's specs, ADRs, tickets, and agent steering docs.
---

# Hivemind Workflow Init

Configure a repository with standardized living-document paths, module-scoped `AGENTS.md` and `GLOSSARY.md` bindings, and explicit-only GitHub issue rules without introducing scratch-file clutter.

## Canonical Document Families

Store repo conventions under `docs/agents/{artifacts,domain,issue-tracker,triage-labels,harness-and-agents}.md` and `.agents/{rules,skills}.json`:

| Document Role | Standard Paths |
|---|---|
| Agent steering (`constitution`) | Root `AGENTS.md` / `CLAUDE.md`, module `**/AGENTS.md`, `docs/agents/*.md` |
| Project overview (`skeleton`) | `.planning/{PROJECT,ROADMAP,MILESTONES,STATE}.md`, `STRUCTURE.md` |
| Domain terms (`domain_vocabulary`) | Root `GLOSSARY.md` / `GLOSSARY-MAP.md`, module `**/GLOSSARY.md` |
| Architecture decisions (`architecture_decision`) | `ADR-*`, `decisions.tsv`, `docs/ways-of-work/plan/<epic>/arch.md`, blueprints |
| Specs & PRDs (`product_breakdown`) | `docs/ways-of-work/plan/<epic>/epic.md`, `<feature>/prd.md`, `.planning/{SPEC,UI-SPEC,AI-SPEC}.md`, `.planning/phases/<slug>/{phase}-{SPEC,UI-SPEC,AI-SPEC}.md` |
| Plans (`execution_plan`) | `<feature>/implementation-plan.md`, `PLAN.md`, `plans/<NN>-<slug>.md`, `TICKET-INDEX.md` |
| Tickets (`ticket`) | `.planning/phases/<slug>/tickets/<PREFIX>-<NN>.md` (`id`, `phase`, `status`, `dependencies`, `github_issue`) |
| Research (`discovery_research`) | `.planning/wayfinder/*`, `.planning/research/*`, `.planning/codebase/*`, `{phase}-RESEARCH.md`, `RF-*.md` |
| Verification & handoffs (`quality_loop_artifact`) | `{phase}-{VALIDATION,VERIFICATION,UAT}.md`, `.planning/debug/<slug>.md`, `HANDOFF.md` |

- **Automatically excluded from living documents:** scratch notes, `.agents/**`, `skills/**`, `*-FORMAT.md` / `*-TEMPLATE.md`, `.audit/**`, `.planning/archive/**`, `milestone-archive.md`, and session exports (`session-*.{md,json}`).

## Explicit-Only GitHub Policy

- Hivemind reads `github_issue`, `labels`, `Issue:`, and `Ticket:` metadata passively into its local index and tags (`ticket`, `epic:<slug>`, `phase:<slug>`, `plan`, `wayfinder:*`, triage roles `needs-triage | needs-info | ready-for-agent | ready-for-human | wontfix`, and optional loop tags `loop:debug | loop:research | loop:review | loop:uat`).
- Hivemind **never** creates, edits, or labels remote GitHub issues automatically. Remote GitHub changes require explicit operator or tool invocation.

## Workflow

1. **Install the bundled skills and check current repo status**

   ```sh
   hivemind setup-skills --project <repo> --json
   hivemind orient --repo <repo> --json
   ```

2. **Align `docs/agents/*.md`, `.agents/{rules,skills}.json`, and module docs**
   - Place module `**/AGENTS.md` and `**/GLOSSARY.md` inside real module directories so ownership binds cleanly.
   - Reference only the 4 cross-platform MCP tools (`hivemind_orient`, `hivemind_search`, `hivemind_traverse`, `hivemind_record`) in agent guidance.

3. **Record standardized workflow initialization**
   - Call `hivemind_record` with `kind: "workflow_init"`, `payload: { workflow_contract_tier: "1_standardized", target_modules: ["..."] }` (or run `hivemind record --repo <repo> --kind workflow_init --payload '{"workflow_contract_tier":"1_standardized"}' --json`).

## Exit Verification

Run these three commands before finishing workflow initialization:

```sh
hivemind setup-skills --project <repo> --check --json
hivemind init --repo <repo> --json
hivemind doctor --strict --json
```
