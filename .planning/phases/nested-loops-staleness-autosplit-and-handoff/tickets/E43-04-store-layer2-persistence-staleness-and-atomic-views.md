---
kind: ticket
id: E43-04
uri: hm://coding-projects/hivemind-substrate/tickets/E43-04
phase: nested-loops-staleness-autosplit-and-handoff
title: "src/store/ Layer 2 Persistence, Split queries-loops/rebuild-loops, Staleness Propagation & Atomic Views"
status: todo
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [E4.3]
requirements: [REQ-E4-06, REQ-E4-07, REQ-E4-12]
spec_requirements: [REQ-E4-06, REQ-E4-07, REQ-E4-12]
adr_anchors: [ADR-010, ADR-011, ADR-012]
domain_context_anchors: [GLOSSARY.md, .planning/architecture/CODEBASE-DESIGN-E4.md]
dependencies: [E43-02, E43-03]
write_lease: [src/store/index.ts, src/store/readonly.ts, src/store/lib/queries.ts, src/store/lib/queries-loops.ts, src/store/lib/staleness.ts, src/store/lib/views.ts, src/store/lib/rebuild.ts, src/store/lib/rebuild-loops.ts, test/store.test.ts]
file_surface: [src/store/index.ts, src/store/readonly.ts, src/store/lib/queries.ts, src/store/lib/queries-loops.ts, src/store/lib/staleness.ts, src/store/lib/views.ts, src/store/lib/rebuild.ts, src/store/lib/rebuild-loops.ts, test/store.test.ts]
code_anchors: [src/store/index.ts, src/store/readonly.ts, src/store/lib/queries-loops.ts, src/store/lib/staleness.ts, src/store/lib/views.ts, src/store/lib/rebuild-loops.ts]
test_anchors: [test/store.test.ts]
proves: "bun test test/store.test.ts && bun run lint:boundaries && bun run typecheck"
validation_grep: "workstream|workflow_loop|turn_anchor|task_dispatch|handoff_bundle|MANIFEST @ src/store/ test/store.test.ts"
probe_anchors: [.planning/architecture/CODEBASE-DESIGN-E4.md, .planning/reviews/SPEC-REVIEW-E4.md]
tdd: true
github_issue: null
---

# E43-04: `src/store/` Layer 2 Persistence, Split `queries-loops`/`rebuild-loops`, Staleness Propagation & Atomic Views

## Requirements / user outcome

- **Requirements:** `REQ-E4-06`, `REQ-E4-07`, `REQ-E4-12` · **Slice:** `E4.3` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-010`, `ADR-011`, `ADR-012`
- **Outcome:** Persist `workstream`, `workflow_loop`, `turn_anchor`, `task_dispatch`, `handoff_bundle` (with SHA-256 content-addressed `attachments/<sha256>.<ext>` `<= 10 MB`/file, secret-scrubbed text, 30-day LRU GC), temporal `ecosystem_edge` + `classification_tag` M:N links, and 6-factor staleness/conflict propagation across `ecosystem_edge` & `workflow_loop` chains; project atomic bounded Markdown cards (`workstreams/<ws>.md <= 500` tok, `loops/<id>.md <= 400` tok, `deliverables/<d>.md <= 400` tok, `handoffs/<ho>/MANIFEST.md <= 800` tok, `patterns/<pat>.md <= 400` tok) — split cleanly into `queries-loops.ts` and `rebuild-loops.ts` under `< 1,000` LOC.

## Scope / non-goals

- **Included:**
  - `src/store/lib/{queries,queries-loops,rebuild,rebuild-loops}.ts` + `src/store/{index.ts,readonly.ts}`: CRUD + `EXPLAIN QUERY PLAN`-indexed queries for `workstream`, `workflow_loop`, `turn_anchor`, `task_dispatch`, `handoff_bundle`, `ecosystem_edge`, `classification_tag`, and `hivemind_fts` drawer sync (`turns_intents`, `deliverables`, `loops_gates`, `commits_trailers`).
  - `src/store/lib/staleness.ts`: 6-factor propagation sweep over `ecosystem_edge` (`specifies`, `precedes_loop`, `impacts_downstream`, `touches_module`) + active-only project staleness query.
  - `src/store/lib/views.ts`: atomic temp-file-and-rename Markdown views (`workstreams/*`, `loops/*`, `deliverables/*`, `handoffs/*/MANIFEST.md`, `patterns/*`) + SHA-256 deduplicated attachment storage + 30-day LRU GC helper.
- **Excluded (non-goals):** Vector embeddings (`E44-01`/`E44-02`).

## Blocked by

- `E43-02`, `E43-03`

## Owner / write set

- **Owner role:** `executor`
- **Write lease:** `src/store/{index.ts,readonly.ts,lib/{queries,queries-loops,staleness,views,rebuild,rebuild-loops}.ts}`, `test/store.test.ts`

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/store.test.ts && bun run lint:boundaries && bun run typecheck`
- **Failing direction (RED):** Fails if `workstream` or `workflow_loop` queries trigger full-table `SCAN`s, if upstream `ADR`/`SPEC` edits fail to mark downstream tickets/loops `PARTIAL_DRIFT` (`S12`), if `MANIFEST.md` exceeds `800` tokens or runs `sanitizeHumanText()`, or if any `src/store/**` file reaches `>= 1,000` LOC.
- [ ] `REQ-E4-06` / `REQ-E4-07`: Full Layer 2 + 6-factor staleness/conflict roundtrip passes with `PRAGMA foreign_key_check = 0` and atomic Markdown projections within token caps.
- [ ] `REQ-E4-07`: Attachment store deduplicates by SHA-256, rejects files `> 10 MB`, scrubs text attachments, and prunes unreferenced `> 30d` files on GC.
- [ ] Verification: `bun test test/store.test.ts && bun run lint:boundaries && bun run typecheck` exits `0`.

## Runtime / UAT

- **Real journey:** Persists complete zero-commit and commit-heavy trajectories into atomic terminal-first views (`J2`, `J3`).
- **Gate status:** `todo`.
