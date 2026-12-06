---
kind: ticket
id: CTL0-02
uri: hm://coding-projects/hivemind-substrate/tickets/CTL0-02
phase: core-stabilization-and-steward-coexistence
title: "Read-only session_part + Steward UTF-16BE kv ingestion, v2.4.4 fixture DDL & src/spine/ split"
status: engineering_verified
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [VS-1]
requirements: [REQ-CTL-01, REQ-CTL-04]
spec_requirements: [REQ-CTL-01, REQ-CTL-04]
adr_anchors: [ADR-004]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: [CTL0-01]
write_lease: [src/spine/source.ts, src/spine/part-normalizer.ts, src/spine/delegation-extractor.ts, src/spine/blob-sink.ts, src/spine/index.ts, src/archive/source.ts, src/archive/normalize.ts, src/archive/spills.ts, src/archive/snapshots.ts, test/helpers.ts, test/source.test.ts, test/normalize.test.ts, test/boundaries.test.ts]
file_surface: [src/spine/source.ts, src/spine/part-normalizer.ts, src/spine/delegation-extractor.ts, src/spine/blob-sink.ts, src/spine/index.ts, src/archive/source.ts, src/archive/normalize.ts, src/archive/spills.ts, src/archive/snapshots.ts, test/helpers.ts, test/source.test.ts, test/normalize.test.ts, test/boundaries.test.ts]
code_anchors: [src/spine/source.ts, src/spine/part-normalizer.ts, src/spine/delegation-extractor.ts, src/spine/blob-sink.ts]
test_anchors: [test/helpers.ts, test/source.test.ts, test/normalize.test.ts]
proves: "bun test test/source.test.ts test/normalize.test.ts test/snapshots-spills.test.ts test/boundaries.test.ts && bun run typecheck"
validation_grep: "CTL0-02|session_part|SessionPartSchemaDriftError|ordinal|ReportedOutcome|VerifiedOutcome @ test/source.test.ts test/normalize.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW.md]
tdd: true
github_issue: null
---

# CTL0-02: Read-only session_part + Steward UTF-16BE kv ingestion, v2.4.4 fixture DDL & src/spine/ split

## Requirements / user outcome

- **Requirements:** `REQ-CTL-01`, `REQ-CTL-04` · **Slices:** `VS-1` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-004`
- **Outcome:** Eliminate P0 session_part blindness on OpenCode v2.4.4 by reading session_part joined in ascending (session_id, message_id, ordinal) order, decoding Steward UTF-16BE kv bindings via exact PK lookups strictly { readonly: true }, throwing loud SessionPartSchemaDriftError on missing required columns, updating test/helpers.ts to verbatim v2.4.4 DDL (37-col session_v2 + session_part), and decomposing src/archive/normalize.ts (1,464 LOC) into < 600 LOC deep modules under src/spine/.

## Scope / non-goals

- **Included:** `src/spine/source.ts`, `src/spine/part-normalizer.ts`, `src/spine/delegation-extractor.ts`, `src/spine/blob-sink.ts`, `src/spine/index.ts`, `src/archive/source.ts`, `src/archive/normalize.ts`, `src/archive/spills.ts`, `src/archive/snapshots.ts`, `test/helpers.ts`, `test/source.test.ts`, `test/normalize.test.ts`, `test/boundaries.test.ts`
- **Excluded (non-goals):**
  - Mutating ~/.local/share/opencode/opencode.db or writing outside .session-archive/.
  - Changing src/changes/ attribution solver (owned by CTL0-03).

## Blocked by

- `CTL0-01`

## Owner / write set

- **Owner role:** `executor` (`tdd` red -> green -> refactor)
- **Write lease:** `src/spine/source.ts`, `src/spine/part-normalizer.ts`, `src/spine/delegation-extractor.ts`, `src/spine/blob-sink.ts`, `src/spine/index.ts`, `src/archive/source.ts`, `src/archive/normalize.ts`, `src/archive/spills.ts`, `src/archive/snapshots.ts`, `test/helpers.ts`, `test/source.test.ts`, `test/normalize.test.ts`, `test/boundaries.test.ts`
- **Shared-write serialization:** Owns test/helpers.ts v2.4.4 DDL upgrade and removes normalize.ts from the monolith allowlist in test/boundaries.test.ts before CTL0-03 and CTL0-04 branch in parallel.

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/source.test.ts test/normalize.test.ts test/snapshots-spills.test.ts test/boundaries.test.ts && bun run typecheck`
- **Failing direction (RED):** Fails when session_message.data.content is [] and parts live only in session_part, when a required session_part/session_v2/kv column is absent without throwing SessionPartSchemaDriftError, when Steward UTF-16BE bindings/* or root-bindings/* keys fail typed decoding, or when any src/spine/*.ts module exceeds 600 LOC (hard ceiling 1,000).
- [ ] REQ-CTL-01: src/spine/source.ts opens opencode.db strictly { readonly: true }, validates project, 37-col session_v2, session_message, session_part(message_id, session_id, ordinal, type, call_id, time_created, time_updated, data), and kv upfront, throwing SessionPartSchemaDriftError on any missing column.
- [ ] REQ-CTL-01: src/spine/part-normalizer.ts joins session_part ordered by ordinal whenever session_message.data.content is empty/partial and decodes Steward UTF-16BE kv rows via PK lookups.
- [ ] REQ-CTL-01 / REQ-CTL-04: src/archive/normalize.ts (1,464 LOC) is decomposed into src/spine/{source,part-normalizer,delegation-extractor,blob-sink}.ts (each < 600 LOC), separating ReportedOutcome from VerifiedOutcome and sinking blobs content-addressed.
- [ ] Verification: bun test test/source.test.ts test/normalize.test.ts test/snapshots-spills.test.ts test/boundaries.test.ts && bun run typecheck pass with 0 errors.

## Runtime / UAT

- **Real journey:** Replaying a modern v2.4.4 session whose message parts reside exclusively in session_part (plus opt-in ARCHIVE_REAL_DB=1 read-only smoke check with PRAGMA data_version invariance) recovers all tool calls, edits, and Steward bindings with 0 host DB writes.
- **Gate status:** `ENGINEERING_VERIFIED` (`UAT_PENDING`; see `../UAT.md`).
