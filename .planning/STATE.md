---
id: STATE
kind: state
uri: hm://coding-projects/hivemind-substrate/state
title: "State — hivemind-substrate"
status: SPEC_REVIEWED_PASS_READY_FOR_TICKETING
updated: 2026-12-04
---

# State — `hivemind-substrate`

## Current Position

- **Stage:** **`SPEC_REVIEWED_PASS_READY_FOR_TICKETING`** (`PROTOTYPE_VERIFIED` + fresh independent hardened `spec-review: PASS` at [`.planning/reviews/SPEC-REVIEW.md`](./reviews/SPEC-REVIEW.md)). Wave 1 research (`RF-SUB-04..09`), `DEC-01..DEC-06` + Hybrid ACP Registry & `src/changes/` hardening (`decisions.tsv` `#8–14`, `ADR-004..006`), Wave 2 hardened prototypes (`prototype/human-cockpit/`, `prototype/agent-intel-daemon/`), authoritative `.planning/SPEC.md` (`SPEC-CTL-01`, `REQ-CTL-01..11`, `status: approved_ready_for_ticketing`), `CONTROL-PLANE-BLUEPRINT.md`, and Antigravity `.agents/{rules,skills}.json` bridges are complete and verified.
- **Frozen Product Boundary:** `src/`, `test/`, `tui.tsx`, `index.ts`, `package.json`, and sibling `../hivemind-steward-oc-devin-dev` remain untouched until `/to-tickets` slices `E2.0` (`CTL0-*`) and E2E TDD begins.
- **Disposition of Legacy `E1` (`DEC-06`):** `E1.1..E1.3` `2.0.32` UAT and `WF-SUB-10` are `superseded_folded_into_spec` (`REQ-CTL-01..11`). Frozen `E1` `bun test test/` (`128 pass, 1 skip, 0 fail`), `bun run typecheck`, and `dist/session-archive.ts` (`2.0.32`) remain intact. *(Bare `bun test` also scans historical Oct-2026 `scratch/prototypes/wf-sub-*.test.ts`.)*

## Wave 1–3 Verification & Prototype Evidence

1. **Wave 1 Research (`RF-SUB-04..09`, indexed at `.planning/research/INDEX.md`):**
   - Verified `opencode.db` (`6.4 GiB`, `87,220` `session_part` rows across `516` sessions, `5,905` `kv` rows), Steward `NATIVE_CONSUMED_KEY` collision, `registry@main` (`46` agents, `41/41` `v1-verified` matrix, `98/135` optional `sha256`, unstripped `quarantine.json`, `agy 1.5.23` vs `1.5.2 .par`), `setCustomSQLite()` process lock, 6 frozen `src/changes/` + `src/honeycomb/` defects, and baseline TUI failure (`.planning/screenshots/Screenshot 2026-12-04 at 03.31.20.png`).
2. **Wave 2 Hardened Prototypes (`PROTOTYPE_VERIFIED` — `16 pass, 0 fail, 1,114 expect()`):**
   - `prototype/human-cockpit/`: `8 pass, 0 fail` (`1,029 expect()`), strict `tsc` exit `0`; `0` banned mechanical strings across `100x32` & `120x36`; `46` `registry@main` + `41/41` `v1-verified` + `quarantine.json` refusal + 3-state `integrityPolicy` + `agy` override; dynamic catalog NL steering & `< 1,200`-tok handoff (`0` foreign IDs); honest `"Verified pass"` vs `"Claimed done — check failed (exit 1)"`.
   - `prototype/agent-intel-daemon/`: `8 pass, 0 fail` (`85 expect()`), strict `tsc` exit `0`; `msg_23c839da9001xj2fYgwCYznv35` (`48` parts) + `200` Steward `kv` rows read-only (`0` host writes); `context` hook `< 2 ms` p95 (`NATIVE_CONSUMED_KEY` intact, byte-identical `system[0]`, `51` tok onboarding, `compaction` yield); `intel.*` (`5` `estimateTokens` dups, `9` monoliths, `55` tok JIT footer, loud `"bogus"` error, `verifyCloseoutReceipt`); `setCustomSQLite` (`3.54.1`) + WAL `0` `SQLITE_BUSY` & `< 1 ms` p95 RRF; 3-state `ArtifactIntegrityVerdict`, `quarantine.json` merge, and client-resolved `RegistryHarnessId` dialect isolation.

## Authoritative Artifacts (Ready for `/to-tickets`)

- Spec, Review & Blueprint: [`.planning/SPEC.md`](./SPEC.md) (`SPEC-CTL-01`) · [`.planning/reviews/SPEC-REVIEW.md`](./reviews/SPEC-REVIEW.md) (`PASS`) · [`.planning/architecture/CONTROL-PLANE-BLUEPRINT.md`](./architecture/CONTROL-PLANE-BLUEPRINT.md)
- Settled ADRs & Log: [`.planning/decisions.tsv`](./decisions.tsv) (`#1..14`) · [`ADR-004`](./architecture/ADR-004-hybrid-daemon-and-steward-coplugin-boundary.md) · [`ADR-005`](./architecture/ADR-005-acp-registry-hybrid-and-tiered-harness-rollout.md) · [`ADR-006`](./architecture/ADR-006-dual-persona-ux-and-progressive-l1-l3-budget.md)
- Skeleton, Bridges & Guidelines: [`.planning/PROJECT.md`](./PROJECT.md) · [`.planning/ROADMAP.md`](./ROADMAP.md) (`E2.0..E2.5`) · [`STRUCTURE.md`](../STRUCTURE.md) · [`GLOSSARY.md`](../GLOSSARY.md) · [`docs/agents/harness-and-agents.md`](../docs/agents/harness-and-agents.md) · [`.agents/rules.json`](../.agents/rules.json) · [`.agents/skills.json`](../.agents/skills.json)

## Next Step (Next Team Pickup)

1. Authorize atomic commit of the verified `E2` planning + prototype package (if desired), then run `/to-tickets` over `Epic E2` (`E2.0..E2.5`, prefixes `CTL0..CTL5`) and start E2E TDD execution with `E2.0` (`CTL0-01` Live Gate + `REQ-CTL-01..04`).
