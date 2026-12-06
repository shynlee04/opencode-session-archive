---
name: hivemind-breakdown-and-spec
description: Maintain multi-level living-artifact lineage (Epic -> Arch -> PRD/SPEC -> Plan -> Ticket <-> GitHub), nested module glossaries, and quality-loop files with 6-factor staleness awareness.
---

# Hivemind Breakdown & Spec (Multi-Level Living Artifact Lineage)

Structure and evolve multi-level specifications (`Epic -> Arch -> Feature PRD / Phase SPEC -> Plan -> Ticket <-> GitHub Issue`) and quality-loop artifacts (`VALIDATION.md`, `DEBUG.md`, `VERIFICATION.md`, `UAT.md`) without flattening hierarchies or polluting `living_artifact`.

## Canonical Hierarchy & Bindings

1. **Product & Architecture Breakdown:**
   - `docs/ways-of-work/plan/<epic>/epic.md` -> `arch.md` -> `<feature>/prd.md` -> `<feature>/implementation-plan.md`
   - `.planning/{PROJECT,ROADMAP,MILESTONES,STATE}.md` -> `.planning/{SPEC,UI-SPEC,AI-SPEC}.md` / `.planning/phases/<slug>/{phase}-{SPEC,UI-SPEC,AI-SPEC,RESEARCH}.md` -> `PLAN.md` -> `TICKET-INDEX.md` -> `tickets/<PREFIX>-<NN>.md`
2. **Module Vocabulary & Rules:**
   - Bind module-specific rules and terms in nested `**/AGENTS.md` and `**/GLOSSARY.md` inside owning `ModuleBoundary` paths (`owning_module_id`).
3. **Quality Loop Artifacts:**
   - `{phase}-VALIDATION.md` (`nyquist_compliant`, `wave_0_complete`), `.planning/debug/<slug>.md` (`status`, `bug_class`, `hypothesis`, `next_action`), `{phase}-VERIFICATION.md` (`covered_files`, `covered_digest`, `behavior_unverified`), `{phase}-UAT.md`.
4. **Explicit-Only GitHub Sync (`D-E4-6`):**
   - Keep `github_issue: null` locally until remote sync is explicitly authorized; Hivemind indexes `github_issue` and `labels` passively (`classification_tag`) and never mutates GitHub issues/labels autonomously.

## Workflow

1. **Recall prior specs, ADRs, contradictions, and cross-wing tunnels**
   - Invoke `hivemind_orient` (`mode: "main"`), `hivemind_search` (scope to `hall: "living_artifacts"` or `"glossary_terms"` or `"decisions_patterns"`), and `hivemind_traverse` (`mode: "artifacts"` or `mode: "tunnels"`) before authoring new requirements.
   - Check for `PARTIAL_DRIFT`, `PRECEDENT_INVALIDATED`, or `CONTRADICTS_CODE` on upstream `ADR-*`/`SPEC` docs.

2. **Preserve parent-child links & semantic anchors**
   - Include accurate `parent` / `spec_anchor` / `adr_anchors` / `write_lease` / `proves` metadata in ticket/plan frontmatter so `living_artifact` and `ecosystem_edge` stay connected with `0` orphan nodes.
   - Bind `covered_digest` on `VERIFICATION.md` to real Git `HEAD` + dirty digest via `hivemind run -- <gate-cmd>`.

3. **Record high-trust decisions**
   - Persist material architectural choices via `hivemind_record` (`kind: "decision"`, grounded to real `target_ref` and `evidence_ref` commit SHA or doc path).

## Mandatory `EQL-3` Exit Gate

Verify zero-orphan artifact connectivity and clean index health:

```sh
hivemind search "<epic-or-spec-term>" --repo <path> --hall living_artifacts --json
hivemind traverse --repo <path> --query "<ticket-or-spec-id>" --depth 2 --json
hivemind doctor --ecosystem --strict --json
```
