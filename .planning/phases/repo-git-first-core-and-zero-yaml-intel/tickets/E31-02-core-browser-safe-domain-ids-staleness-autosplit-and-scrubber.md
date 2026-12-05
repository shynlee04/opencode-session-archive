---
kind: ticket
id: E31-02
uri: hm://coding-projects/hivemind-substrate/tickets/E31-02
phase: repo-git-first-core-and-zero-yaml-intel
title: "src/core/ Pure Browser-Safe Domain, IDs, Staleness, 4-Signal Auto-Split, Scrubber & Human Sanitizer"
status: engineering_verified
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [VS-1]
requirements: [REQ-E3-01, REQ-E3-04, REQ-E3-06, REQ-E3-07, REQ-E3-11]
spec_requirements: [REQ-E3-01, REQ-E3-04, REQ-E3-06, REQ-E3-07, REQ-E3-11]
adr_anchors: [ADR-007, ADR-008]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: [E31-01]
write_lease: [src/core/index.ts, src/core/crypto.ts, src/core/lib/ids.ts, src/core/lib/staleness.ts, src/core/lib/autosplit.ts, src/core/lib/scrubber.ts, src/core/lib/handoff.ts, src/core/lib/patterns.ts, src/core/lib/closeout.ts, src/core/lib/sanitize.ts, test/core.test.ts]
file_surface: [src/core/index.ts, src/core/crypto.ts, src/core/lib/ids.ts, src/core/lib/staleness.ts, src/core/lib/autosplit.ts, src/core/lib/scrubber.ts, src/core/lib/handoff.ts, src/core/lib/patterns.ts, src/core/lib/closeout.ts, src/core/lib/sanitize.ts, test/core.test.ts]
code_anchors: [src/core/index.ts, src/core/crypto.ts, src/core/lib/ids.ts, src/core/lib/staleness.ts, src/core/lib/autosplit.ts, src/core/lib/scrubber.ts, src/core/lib/handoff.ts, src/core/lib/patterns.ts, src/core/lib/closeout.ts, src/core/lib/sanitize.ts]
test_anchors: [test/core.test.ts]
proves: "bun test test/core.test.ts && bun run lint:boundaries && bun run typecheck"
validation_grep: "mintProjectId|evaluateStalenessVerdict|evaluateAutoSplit|scrubPortableText|sanitizeHumanText|verifyCloseoutReceipts @ src/core/ test/core.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW-E3.md, .planning/UI-SPEC.md]
tdd: true
github_issue: null
---

# E31-02: `src/core/` Pure Browser-Safe Domain, IDs, Staleness, 4-Signal Auto-Split, Scrubber & Human Sanitizer

## Requirements / user outcome

- **Requirements:** `REQ-E3-01`, `REQ-E3-04`, `REQ-E3-06`, `REQ-E3-07`, `REQ-E3-11` · **Slices:** `VS-1` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-007`, `ADR-008`
- **Outcome:** Implement the zero-dependency browser-safe `src/core/index.ts` domain engine (plus `node:crypto`-isolated `src/core/crypto.ts`): all domain records & typed errors, all 8 canonical programmatic ID minters (`prj_*`, `wu_*`, `run_*`, `ep_*`, `rcpt_*`, `pat_*`, `dec_*`, `retro_*` plus `wt_*`/`cb_*`/`mod_*`/`doc_*`), deterministic `StalenessVerdict` reducer, total 4-signal `Auto-Split` reducer (`< 5 ms`, `0` LLM, safe on unknown/zero `activeModelContextLimit`), fail-closed Secret & PII scrubber (exempting 40-char SHAs, 64-char SHA-256 digests, and canonical IDs), salvaged human sanitizer, bounded packet/handoff builders, `LearnedPattern` bounds/error normalizer, and pure `Closeout Receipt Gate` verifier.

## Scope / non-goals

- **Included:**
  - `src/core/index.ts` (ZERO `node:*`, ZERO `bun:*`, ZERO `@opencode/*`) and `src/core/crypto.ts` (`sha256Hex`, `sha256Bytes`, `timingSafeTokenEqual`, `randomTokenHex32` via `node:crypto` only).
  - `src/core/lib/{ids,staleness,autosplit,scrubber,handoff,patterns,closeout,sanitize}.ts` (every file `< 1,000` LOC, targeted `300–700` LOC).
  - Read-only salvage from `archive/e2-gui-wip:src/control/sanitize-human.ts`, `src/kb/error-patterns.ts`, `src/governance/closeout-gate.ts`, and `src/control/handoff.ts` without modifying or deleting those legacy files yet.
  - `test/core.test.ts` exercising every domain reducer, boundary threshold, and adversarial payload through `src/core/index.ts` and `src/core/crypto.ts`.
- **Excluded (non-goals):**
  - SQLite I/O (`src/store/`), Git CLI calls (`src/git-intel/`), or modifying/deleting legacy `src/kb/`, `src/governance/`, `src/control/`.

## Blocked by

- `E31-01`

## Owner / write set

- **Owner role:** `executor` (`tdd` red -> green -> refactor)
- **Write lease:** `src/core/index.ts`, `src/core/crypto.ts`, `src/core/lib/{ids,staleness,autosplit,scrubber,handoff,patterns,closeout,sanitize}.ts`, `test/core.test.ts`
- **Shared-write serialization:** Pure leaf dependency for `src/store/`, `src/git-intel/`, `src/observers/`, `src/daemon/`, `src/cli/`, and `src/surfaces/`.

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/core.test.ts && bun run lint:boundaries && bun run typecheck`
- **Failing direction (RED):** Fails if `src/core/index.ts` or `src/core/lib/*` imports `node:*`/`bun:*`; if any of the 8 ID prefixes misformats; if `StalenessVerdict` misses `0%`/`1%`/`79%`/`80%` transitions; if `Auto-Split` divides by zero or falls back to `200,000` on unknown/zero/`NaN` `activeModelContextLimit`, or fails `>= 2` signals -> `strong_split`; if scrubber leaks credentials/JWTs/emails/home paths or corrupts 40-char SHAs / 64-char SHA-256 digests / canonical IDs; if `sanitizeHumanText` leaks `PageRank`/`[GOD FILE]`/`FRESH`/`SLICE`/`STALE`/`ses_*`; or if `buildHandoffPacket` exceeds `1,200` tok or leaks foreign session IDs.
- [x] `REQ-E3-01` / `REQ-E3-06`: `src/core/index.ts` exports all domain records, 5 typed errors, all 8 canonical ID generators (`prj_*`, `wu_*`, `run_*`, `ep_*`, `rcpt_*`, `pat_*`, `dec_*`, `retro_*`), `evaluateStalenessVerdict` (`VALID|BEHIND_CLEAN|PARTIAL_DRIFT|SUPERSEDED`), and `< 1,200`-tok `buildHandoffPacket` (`transplantedForeignSessionId: false`) with zero `node:*`/`bun:*` imports.
- [x] `REQ-E3-11`: `evaluateAutoSplit` implements all 4 signals (`STALE_RESUMPTION`, `WINDOW_FATIGUE`, `TOPIC_SWITCH`, `MULTI_SLICE_SPLIT`), safely skips token ratio when `activeModelContextLimit` is `undefined`/`NaN`/`<= 0`, enforces `>= 2` concurrent signals -> `strong_split`, and emits `< 600`-tok interactive / `< 1,200`-tok AFK packets in `< 5 ms`.
- [x] `REQ-E3-04` / `REQ-E3-07`: `scrubPortableText`/`scrubPortableRecord` fails closed (`SecretRedactionRefusalError` on secret-only payloads, `[REDACTED:<CLASS>]` + `~/` + `[REDACTED:EMAIL]`, exempting 40-char SHAs, structured 64-char SHA-256 digests, and canonical IDs); `normalizeErrorSignature`, `validateLearnedPatternChain` (`<= 15` files / `<= 400` LOC), `verifyCloseoutReceipts`, and `sanitizeHumanText` pass adversarial suites.
- [x] Verification: `bun test test/core.test.ts && bun run lint:boundaries && bun run typecheck` passes with 0 errors.

## Runtime / UAT

- **Real journey:** Pure domain engine powers CLI, daemon, and browser-isolated Desktop GUI identically without Node/SQLite leakage or secret leaks.
- **Gate status:** `engineering_verified` (`bun test test/core.test.ts` -> 16 pass, 0 fail, 274 expect(); `bun run lint:boundaries` -> 0 violations across 164 modules / 897 deps; `bun run typecheck` -> exit 0; `bun test test/boundaries.test.ts` -> 37 pass, 0 fail, 260 expect(); independent review `PASS`).
