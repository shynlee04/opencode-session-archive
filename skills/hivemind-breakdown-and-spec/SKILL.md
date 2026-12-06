---
name: hivemind-breakdown-and-spec
description: Maintain linked specifications from epic and architecture through PRD, plan, ticket, and verification files, keeping module glossaries and staleness links accurate. Use when writing or updating specs, ADRs, plans, or tickets.
---

# Hivemind Breakdown & Spec

Author and evolve connected project specifications (`Epic -> Architecture -> Feature PRD / Phase Spec -> Plan -> Ticket <-> GitHub Issue`) and quality-check files (`VALIDATION.md`, `DEBUG.md`, `VERIFICATION.md`, `UAT.md`) while keeping parent-child links intact and excluding scratch files.

## Document Hierarchy & Ownership

1. **Product & Architecture Hierarchy:**
   - `docs/ways-of-work/plan/<epic>/epic.md` -> `arch.md` -> `<feature>/prd.md` -> `<feature>/implementation-plan.md`
   - `.planning/{PROJECT,ROADMAP,MILESTONES,STATE}.md` -> `.planning/{SPEC,UI-SPEC,AI-SPEC}.md` / `.planning/phases/<slug>/{phase}-{SPEC,UI-SPEC,AI-SPEC,RESEARCH}.md` -> `PLAN.md` -> `TICKET-INDEX.md` -> `tickets/<PREFIX>-<NN>.md`
2. **Module Rules & Vocabulary:**
   - Place module-specific guidelines and terms in nested `**/AGENTS.md` and `**/GLOSSARY.md` inside their owning module directories.
3. **Verification & Debug Files:**
   - `{phase}-VALIDATION.md` (`nyquist_compliant`, `wave_0_complete`), `.planning/debug/<slug>.md` (`status`, `bug_class`, `hypothesis`, `next_action`), `{phase}-VERIFICATION.md` (`covered_files`, `covered_digest`, `behavior_unverified`), `{phase}-UAT.md`.
4. **Explicit-Only GitHub Sync:**
   - Keep `github_issue: null` locally until remote issue sync is explicitly authorized. Hivemind indexes `github_issue` and `labels` passively and never modifies remote GitHub issues on its own.

## Workflow

1. **Check prior specs, ADRs, contradictions, and cross-project links**
   - Call `hivemind_orient` (`mode: "main"`), `hivemind_search` (filter with `hall: "living_artifacts"`, `"glossary_terms"`, or `"decisions_patterns"`), and `hivemind_traverse` (`mode: "artifacts"` or `mode: "tunnels"`) before adding new requirements.
   - Review any `PARTIAL_DRIFT`, `PRECEDENT_INVALIDATED`, or `CONTRADICTS_CODE` warnings on existing ADRs or specs.

2. **Preserve parent-child links & Git-anchored verification**
   - Include accurate `parent`, `spec_anchor`, `adr_anchors`, `write_lease`, and `proves` metadata in plan/ticket frontmatter so documents and graph links stay connected with zero orphan nodes.
   - Anchor `covered_digest` on `VERIFICATION.md` to real Git `HEAD` and working-tree digests via `hivemind run -- <gate-cmd>`.

3. **Record high-trust decisions**
   - Save material architectural choices with `hivemind_record` (`kind: "decision"`, anchored to a real `target_ref` and `evidence_ref` commit SHA or doc path).

## Exit Verification

Verify document connectivity and index health:

```sh
hivemind search "<epic-or-spec-term>" --repo <path> --hall living_artifacts --json
hivemind traverse --repo <path> --query "<ticket-or-spec-id>" --depth 2 --json
hivemind doctor --strict --json
```
