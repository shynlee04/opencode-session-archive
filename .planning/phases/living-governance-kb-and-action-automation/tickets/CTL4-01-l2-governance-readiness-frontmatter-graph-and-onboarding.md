---
kind: ticket
id: CTL4-01
uri: hm://coding-projects/hivemind-substrate/tickets/CTL4-01
phase: living-governance-kb-and-action-automation
title: "L2 GovernanceReadiness, YAML + hm:// governance graph, async <= 600-tok onboarding & l2.drift_audit"
status: engineering_verified
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [VS-4]
requirements: [REQ-CTL-09, REQ-CTL-02]
spec_requirements: [REQ-CTL-09, REQ-CTL-02]
adr_anchors: [ADR-006]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: [CTL1-02, CTL3-02]
write_lease: [src/governance/readiness.ts, src/governance/frontmatter-graph.ts, src/governance/onboarding.ts, src/governance/index.ts, src/opencode/lifecycle-hooks.ts, test/governance-l2.test.ts]
file_surface: [src/governance/readiness.ts, src/governance/frontmatter-graph.ts, src/governance/onboarding.ts, src/governance/index.ts, src/opencode/lifecycle-hooks.ts, test/governance-l2.test.ts]
code_anchors: [src/governance/readiness.ts, src/governance/frontmatter-graph.ts, src/governance/onboarding.ts]
test_anchors: [test/governance-l2.test.ts]
proves: "bun test test/governance-l2.test.ts && bun run typecheck"
validation_grep: "CTL4-01|GovernanceReadiness|governance_doc|governance_edge|substrate\.onboarding|l2\.drift_audit @ test/governance-l2.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW.md]
tdd: true
github_issue: null
---

# CTL4-01: L2 GovernanceReadiness, YAML + hm:// governance graph, async <= 600-tok onboarding & l2.drift_audit

## Requirements / user outcome

- **Requirements:** `REQ-CTL-09`, `REQ-CTL-02` · **Slices:** `VS-4` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-006`
- **Outcome:** Build non-destructive GovernanceReadiness (complete | partial | uninitialized across AGENTS.md, docs/agents/*.md, skeleton, GLOSSARY, STRUCTURE, .agents/{rules,skills}.json zero-tilde check, and opencode.json references), index YAML frontmatter + hm:// URIs into governance_doc and governance_edge via outbox, detect drift in l2.drift_audit, and push <= 600-tok task-intent pointers asynchronously via ctx.session.instructions.entry.put({ sessionID, key: 'substrate.onboarding', value }) on transitions without mutating event.system[0].

## Scope / non-goals

- **Included:** `src/governance/readiness.ts`, `src/governance/frontmatter-graph.ts`, `src/governance/onboarding.ts`, `src/governance/index.ts`, `src/opencode/lifecycle-hooks.ts`, `test/governance-l2.test.ts`
- **Excluded (non-goals):**
  - Auto-scaffolding or mutating user governance files (strictly non-destructive read-only assessment).
  - Hard closeout receipt gating and L3 error patterns (owned by CTL4-02).

## Blocked by

- `CTL1-02`, `CTL3-02`

## Owner / write set

- **Owner role:** `executor` (`tdd` red -> green -> refactor)
- **Write lease:** `src/governance/readiness.ts`, `src/governance/frontmatter-graph.ts`, `src/governance/onboarding.ts`, `src/governance/index.ts`, `src/opencode/lifecycle-hooks.ts`, `test/governance-l2.test.ts`
- **Shared-write serialization:** Establishes src/governance/ before CTL4-02 adds closeout-gate.ts and wires substrate.gov.

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/governance-l2.test.ts && bun run typecheck`
- **Failing direction (RED):** Fails if GovernanceReadiness writes any file, misses ~/ paths in .agents/*.json, fails to index hm:// YAML frontmatter into governance_doc/governance_edge, exceeds 600 tokens in substrate.onboarding, or mutates event.system[0] mid-session.
- [x] REQ-CTL-09: src/governance/readiness.ts classifies complete | partial | uninitialized non-destructively across all required steering/skeleton/bridge/reference files and flags tilde paths in .agents/*.json.
- [x] REQ-CTL-09: src/governance/frontmatter-graph.ts indexes YAML frontmatter + hm:// URIs into governance_doc and governance_edge and catches stale code/test anchors or unverified REQ-* in l2.drift_audit.
- [x] REQ-CTL-02 / REQ-CTL-09: src/governance/onboarding.ts updates <= 600-tok key 'substrate.onboarding' asynchronously on prompt/task/idle transitions via ctx.session.instructions.entry.put while keeping event.system[0] byte-identical.
- [x] Verification: bun test test/governance-l2.test.ts && bun run typecheck pass with 0 errors.

## Runtime / UAT

- **Real journey:** Switching slices asynchronously refreshes a <= 600-tok keyed onboarding block pointing to the active SPEC, ADR, write lease, and drift status without busting prompt cache.
- **Gate status:** `ENGINEERING_VERIFIED` (`a8ec9e9`, `UAT_PENDING` pending `CTL4-02` & Phase `E2.4` `UAT.md`).
