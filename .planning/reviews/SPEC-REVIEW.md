---
id: SPEC-REVIEW-CTL-01
kind: review
uri: hm://coding-projects/hivemind-substrate/reviews/SPEC-REVIEW
title: "Independent Stage-1 Specification Review (SPEC-CTL-01) — Final Verdict (PASS)"
status: pass
date: 2026-12-04
---

# Independent Stage-1 Specification Review (`SPEC-CTL-01`) — Final Verdict (`PASS`)

- **Verdict:** **`PASS`** (Hardened Pass #2 — `0 BLOCKER`; `2 MAJOR` (`SR-01`, `SR-02`) and `3 MINOR` (`SR-03..SR-05`) all resolved in the post-`PASS` consolidation pass; ready for `/to-tickets` and E2E TDD under `E2.0..E2.5`)
- **Reviewed Revision:** `.planning/SPEC.md` (`SPEC-CTL-01`, `2026-12-04`, hardened revision), `.planning/architecture/CONTROL-PLANE-BLUEPRINT.md`, `.planning/ROADMAP.md`, `.planning/STATE.md`, `.planning/decisions.tsv` (`#1..14`), `ADR-004..006`, `ADR-001..003` disposition notes, `.planning/wayfinder/{REDIRECTION-DECISION-MAP,WF-SUB-12-redirection-directives,MAP-HIVEMIND-SUBSTRATE}.md`, `WF-SUB-10`, `RF-SUB-08`, `RF-SUB-09`, `research/INDEX.md`, `PROJECT.md`, `AGENTS.md`, `GLOSSARY.md`, `STRUCTURE.md`, `docs/agents/*`, `.agents/{rules,skills}.json`, `prototype/{human-cockpit,agent-intel-daemon}/`
- **Independent Reviewer Identity (Hardened Pass #2):** Read-only `reviewer` subagent (`118e0cea-e31d-4e8e-a996-2283214e7a4a`, distinct from spec author and prior Pass #1 reviewer `69ee5487-2fc2-4974-9abe-9fab06c30780`)
- **Date:** 2026-12-04

---

## 1. Boundary, Freeze & Runtime Verification (`PASS`)

- `git diff -- src/ test/ tui.tsx index.ts package.json` returned empty (`FROZEN_OK`).
- `../hivemind-steward-oc-devin-dev/` remained untouched (`0` edits during the hardening window).
- `bun test prototype/human-cockpit/` passed: `8 pass, 0 fail, 1,029 expect()` (zero mechanical leaks at `100x32` & `120x36`, dynamic catalog NL routing, `quarantine.json` refusal, `v1-verified` + 3-state `integrityPolicy`, `< 1,200`-tok handoffs).
- `bun test prototype/agent-intel-daemon/verify.test.ts` passed: `8 pass, 0 fail, 85 expect()` (`48` ordinal `session_part` rows + `200` Steward `kv` rows read-only, `< 2 ms` Steward-scoped `context` hook, `intel.*` + `verifyCloseoutReceipt`, `setCustomSQLite` `3.54.1` + WAL `0` `SQLITE_BUSY`, 3-state `ArtifactIntegrityVerdict`, explicit `quarantine.json` merge, client-resolved `RegistryHarnessId` dialect isolation).
- `bun run typecheck` and direct strict `bunx tsc --noEmit` across `prototype/{human-cockpit,agent-intel-daemon}/*.ts` exited `0`; frozen `E1` `bun test test/` passed (`128 pass, 1 skip, 0 fail, 1,481 expect()`).
- Live `bun:sqlite` `:memory:` execution of `CONTROL-PLANE-BLUEPRINT.md:87-300` created all 15 tables cleanly and proved `idx_outbox_pending_dedup` (`WHERE status = 'pending'`) coalescing + sequential `'completed'` retention (`OUTBOX_ROWS=2`).
- `.agents/rules.json` and `.agents/skills.json` validated as valid JSON with `0` `~/` paths and all referenced absolute paths & `SKILL.md` files present on disk; `GLOSSARY.md` passed zero-code-path / zero-ID purity scan; `docs/agents/harness-and-agents.md` verified `inherit` across all 5 roles.

---

## 2. Final Disposition of Pass #1 Findings (Findings 1–6) & Pass #2 Findings (`SR-01..SR-05`)

### Pass #1 Dispositions (`69ee5487`, Baseline Synthesis)
| ID | Severity | Disposition | Verification Evidence |
|---|---|---|---|
| **Finding 1** | `BLOCKER` | **`RESOLVED`** | Async `await ctx.session.instructions.entry.put({ sessionID, key, value })` aligned to transitions (`@opencode/client@2.4.2`); synchronous `< 2 ms` `context` hook (`0` I/O); `event.system[0]` immutable (`SPEC.md`, `CONTROL-PLANE-BLUEPRINT.md`, `ADR-006`, `AGENTS.md`). |
| **Finding 2** | `BLOCKER` | **`RESOLVED`** | Per-tier dispatch/permission APIs, `KeymapLayer` focus scoping, async `[y]` runner (`120 s` `AbortSignal`), `E2.2` Tier-1 live / Tier-2 staged vs `E2.5` Tier-2 live handoff, and dynamic NL target resolution locked in `SPEC.md` and `CONTROL-PLANE-BLUEPRINT.md`. |
| **Finding 3** | `BLOCKER` | **`RESOLVED`** | `BEGIN IMMEDIATE`, `E2.0–E2.4` `.writer.lock`, `max_attempts = 3` -> `dead_letter`, and `worktree_tree_sha` scoped excluding `.planning/**` & `.session-archive/**` locked in `REQ-CTL-03` & `REQ-CTL-09`. |
| **Finding 4** | `MAJOR` | **`RESOLVED`** | `codemode: true` `substrate.{intel,trace,recall,resolve,valve,gov}`, pure `buildImplementorViewportBrief`, `zoom` -> `resolve`, and `E2.0` retirement of legacy aliases locked in `SPEC.md:132-144`. |
| **Finding 5** | `MAJOR` | **`RESOLVED`** | `AGENTS.md`, `WF-SUB-12`, `REDIRECTION-DECISION-MAP.md`, `MAP-HIVEMIND-SUBSTRATE.md`, and `SPEC.md` §9 aligned with explicit prototype scope nuances and First-Ticket Live Gates (`CTL0-01`, `CTL1-01`, `CTL5-01`). |
| **Finding 6** | `BLOCKER` | **`RESOLVED`** | Partial unique index `idx_outbox_pending_dedup ON effect_outbox(effect_type, dedup_key) WHERE status = 'pending'` verified live in `bun:sqlite`. |

### Pass #2 Dispositions (`118e0cea`, Hardened Spec + ACP Registry + 6 `src/changes/` Bugs)
| ID | Severity | Disposition | Verification Evidence |
|---|---|---|---|
| **SR-01** | `MAJOR` | **`RESOLVED`** | Updated `SPEC.md:149,153` to match `@opencode/client@2.4.2` `PermissionReplyInput` (`{ sessionID, requestID, decision: "once" \| "always" \| "reject" }`) and `@opencode/plugin@2.4.2` `KeymapLayer` (`enabled` / `target` predicate). |
| **SR-02** | `MAJOR` | **`RESOLVED`** | Added `'agent_then_changed'` and `'owner_or_external'` to `trajectory_edit_attribution.attribution_kind` DDL enum comment in `CONTROL-PLANE-BLUEPRINT.md:258`. |
| **SR-03** | `MINOR` | **`RESOLVED`** | Clarified `local-override` vs pinned upstream `sha256-verified` vs `unpinned-upstream` precedence in `SPEC.md:242-244`. |
| **SR-04** | `MINOR` | **`RESOLVED`** | Corrected `RF-SUB-08:106` row 6 so ACP v2 `subagent_update` is described as unprobed by the v1-only matrix rather than `0/41`. |
| **SR-05** | `MINOR` | **`RESOLVED`** | Synced `decisions.tsv` `#1..14` / `#8..14` across `docs/agents/domain.md`, `REDIRECTION-DECISION-MAP.md`, `WF-SUB-12`, and `STATE.md`, and flipped post-`PASS` status banners in `SPEC.md`, `AGENTS.md`, `ROADMAP.md`, `WF-SUB-12`, and `docs/agents/harness-and-agents.md`. |

---

## 3. Handoff Gate

`.planning/SPEC.md` (`SPEC-CTL-01`, `status: approved_ready_for_ticketing`) and its supporting architecture, ADR, Wayfinder, research, governance-bridge, and hardened Wave 2 prototype package pass all `spec-review` criteria. Ready for `/to-tickets` (`E2.0..E2.5`, prefixes `CTL0..CTL5`) and E2E TDD execution.
