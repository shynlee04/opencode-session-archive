---
kind: ticket
id: CTL2-01
uri: hm://coding-projects/hivemind-substrate/tickets/CTL2-01
phase: cross-harness-handoff-and-acp-registry
title: "Shared @hivemind/acp-contract seam & Hybrid ACP Registry resolver (quarantine, 3-state integrity, overrides)"
status: engineering_verified
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [VS-5]
requirements: [REQ-CTL-11]
spec_requirements: [REQ-CTL-11]
adr_anchors: [ADR-005]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: [CTL0-06]
write_lease: [packages/acp-contract/index.ts, packages/acp-contract/registry-types.ts, packages/acp-contract/events.ts, packages/acp-contract/spellings.ts, packages/acp-contract/steward-kv.ts, src/registry/acp-registry.ts, src/registry/dialect-router.ts, package.json, test/acp-registry.test.ts, test/boundaries.test.ts]
file_surface: [packages/acp-contract/index.ts, packages/acp-contract/registry-types.ts, packages/acp-contract/events.ts, packages/acp-contract/spellings.ts, packages/acp-contract/steward-kv.ts, src/registry/acp-registry.ts, src/registry/dialect-router.ts, package.json, test/acp-registry.test.ts, test/boundaries.test.ts]
code_anchors: [packages/acp-contract/index.ts, src/registry/acp-registry.ts, src/registry/dialect-router.ts]
test_anchors: [test/acp-registry.test.ts]
proves: "bun test test/acp-registry.test.ts test/boundaries.test.ts && bun run typecheck"
validation_grep: "CTL2-01|ArtifactIntegrityVerdict|QuarantinedHarnessError|ArtifactSha256MismatchError|UnpinnedArtifactConsentError|v1-verified @ test/acp-registry.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW.md]
tdd: true
github_issue: null
---

# CTL2-01: Shared @hivemind/acp-contract seam & Hybrid ACP Registry resolver (quarantine, 3-state integrity, overrides)

## Requirements / user outcome

- **Requirements:** `REQ-CTL-11` · **Slices:** `VS-5` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-005`
- **Outcome:** Build the pure-TS zero-runtime-dependency @hivemind/acp-contract seam (exported via package.json './acp-contract' for Substrate and Steward co-plugin consumption under DEC-02 Option A) and src/registry/acp-registry.ts + dialect-router.ts implementing explicit quarantine.json overlay, honest v1-verified protocol-matrix labeling, client-resolved RegistryHarnessId keying (immune to spoofed wire initialize.info), 3-state ArtifactIntegrityVerdict (local-override -> sha256-verified fail-closed -> opt-in unpinned-upstream), and dialect-isolated normalization for standard ACP vs Devin/Antigravity frames.

## Scope / non-goals

- **Included:** `packages/acp-contract/index.ts`, `packages/acp-contract/registry-types.ts`, `packages/acp-contract/events.ts`, `packages/acp-contract/spellings.ts`, `packages/acp-contract/steward-kv.ts`, `src/registry/acp-registry.ts`, `src/registry/dialect-router.ts`, `package.json`, `test/acp-registry.test.ts`, `test/boundaries.test.ts`
- **Excluded (non-goals):**
  - Modifying ../hivemind-steward-oc-devin-dev (Steward adopts @hivemind/acp-contract separately).
  - Tier-2 non-ACP daemon adapters (owned by CTL5-03).

## Blocked by

- `CTL0-06`

## Owner / write set

- **Owner role:** `executor` (`tdd` red -> green -> refactor)
- **Write lease:** `packages/acp-contract/index.ts`, `packages/acp-contract/registry-types.ts`, `packages/acp-contract/events.ts`, `packages/acp-contract/spellings.ts`, `packages/acp-contract/steward-kv.ts`, `src/registry/acp-registry.ts`, `src/registry/dialect-router.ts`, `package.json`, `test/acp-registry.test.ts`, `test/boundaries.test.ts`
- **Shared-write serialization:** Can run in parallel with CTL1-01 after CTL0-06; exports clean RegistryHarnessEntry[] consumed by CTL2-02 and 4:Harnesses.

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/acp-registry.test.ts test/boundaries.test.ts && bun run typecheck`
- **Failing direction (RED):** Fails if quarantined agents (vtcode, deepagents) launch without explicit consent despite appearing in registry.json, if tampered pinned bytes bypass ArtifactSha256MismatchError, if unpinned upstream artifacts (devin/cursor/npx) launch without local-override or allowUnpinnedArtifact: true, if protocolVersion: 1 matrix rows claim v2-incapable instead of v1-verified, or if spoofed wire agentInfo switches dialect rules.
- [ ] REQ-CTL-11: packages/acp-contract/ has 0 runtime dependencies and exports RegistryHarnessId, ArtifactIntegrityVerdict, canonical ACP v2/v1 event types, declarative STANDARD/DEVIN/ANTIGRAVITY_SPELLINGS, and typed Steward kv schemas.
- [ ] REQ-CTL-11: src/registry/acp-registry.ts parses registry.json / */agent.json, explicitly merges quarantine.json (throwing QuarantinedHarnessError on unconsented launch), labels .protocol-matrix/latest.json as v1-verified (never v2-incapable), and enforces local-override -> sha256-verified fail-closed -> opt-in unpinned-upstream precedence.
- [ ] REQ-CTL-11: src/registry/dialect-router.ts keys all security/dialect lookups strictly off client-resolved RegistryHarnessId (ignoring wire initialize.info), normalizes standard ACP frames with 0 vendor rules, and isolates Devin/Antigravity operands inside attachable WireDialect adapters.
- [ ] Verification: bun test test/acp-registry.test.ts test/boundaries.test.ts && bun run typecheck pass with 0 errors.

## Runtime / UAT

- **Real journey:** Opening 4:Harnesses in the Cockpit lists live ACP Registry agents with honest v1-verified badges, host agy CLI overrides, quarantine refusal, and 3-state integrity verdicts.
- **Gate status:** `ENGINEERING_VERIFIED` (`UAT_PENDING`; see `../UAT.md`).
