---
id: STATE
kind: state
uri: hm://coding-projects/hivemind-substrate/state
title: "State — hivemind-substrate"
status: EPIC_E3_SPEC_APPROVED_READY_FOR_TICKETING
updated: 2026-12-06
---

# State — `hivemind-substrate`

## Current Position

- **Stage:** **Epic `E3` Wave 0 landed & `SPEC-E3-01` approved (`PASS`)** — `ADR-007` and `ADR-008` accepted by owner (`2026-12-06`); local safety ref `archive/e2-baseline` pinned at `e00d212`; `WorkingSetValve` auto-arming disabled by default in `src/opencode/lifecycle-hooks.ts` and `STEWARD_OWNED_PROVIDERS` expanded in `src/viewports/context-hook.ts`.
- **Wave 0 Verification Receipt (`2026-12-06`):** `bun test test/valve.test.ts test/boundaries.test.ts` (`54 pass, 0 fail, 729 expects`), `bun run typecheck` (`0` errors), independent `spec-review` Pass #2 **`PASS`** (`0` blocking, `0` major).
- **Empirical Spikes (`S1`–`S4`):** Loopback HTTP MCP (`0.269 ms` seq / `7.237 ms` 50x conc p50, 5/5 harnesses); `@opencode/plugin@2.4.4/gui` types (`tsc@5.9.3` exit `0`, `0 any`, `0` casts); `Adaptive Read-Only Opener` (`50/50` OK, `0` busy, `0` `-shm`, `97.58%` Steward FK join); `949,780` code LOC Stage A init (`1.32 s`, `6.53 MB` WAL DB, `0.928 ms` orient p95, `47.8–49.6 ms` parallel `O(dirty)` receipt).
- **Preserved Workspace WIP:** `48` pre-existing Desktop GUI WIP files and protected owner files (`session-*.md`, `.planning/human-used-prompting/`, `.planning/screenshots/`) remain untouched and unstaged.

## Authoritative Artifacts

- Spec, Review & Decision Packet: [`.planning/SPEC.md`](./SPEC.md) (`SPEC-E3-01`, `approved_ready_for_ticketing`) · [`.planning/reviews/SPEC-REVIEW-E3.md`](./reviews/SPEC-REVIEW-E3.md) (`PASS`) · [`.planning/wayfinder/DECISION-PACKET-E3-REDESIGN.md`](./wayfinder/DECISION-PACKET-E3-REDESIGN.md)
- Settled ADRs, Glossary & Log: [`.planning/decisions.tsv`](./decisions.tsv) (`#1..22`) · [`ADR-004`](./architecture/ADR-004-hybrid-daemon-and-steward-coplugin-boundary.md) (`DEC-02` preserved) · [`ADR-005`](./architecture/ADR-005-acp-registry-hybrid-and-tiered-harness-rollout.md) (preserved) · [`ADR-007`](./architecture/ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md) (`accepted`) · [`ADR-008`](./architecture/ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md) (`accepted`) · [`GLOSSARY.md`](../GLOSSARY.md)

## Next Action

- Run `SR-E3-A7` governance doc sync (`docs/agents/{domain,artifacts}.md`, `AGENTS.md`, `.planning/ROADMAP.md`) and slice `SPEC-E3-01` (`VS-1`–`VS-4`, `REQ-E3-01`–`REQ-E3-12`) into Wave 1–3 tracer-bullet tickets via `/to-tickets` for owner frontier approval. Do not push remotes or promote global OpenCode config until explicitly approved.
