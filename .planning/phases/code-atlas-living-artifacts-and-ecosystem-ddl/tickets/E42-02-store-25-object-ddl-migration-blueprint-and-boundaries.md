---
kind: ticket
id: E42-02
uri: hm://coding-projects/hivemind-substrate/tickets/E42-02
phase: code-atlas-living-artifacts-and-ecosystem-ddl
title: "src/store/ 25-Object DDL (user_version=4 + vectors.sqlite DDL), user_version < 4 Cutover & Blueprint/Boundaries Migration"
status: todo
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [E4.2]
requirements: [REQ-E4-04, REQ-E4-05, REQ-E4-12]
spec_requirements: [REQ-E4-04, REQ-E4-05, REQ-E4-12]
adr_anchors: [ADR-009, ADR-012, ADR-013]
domain_context_anchors: [GLOSSARY.md, .planning/architecture/CODEBASE-DESIGN-E4.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: [E42-01]
write_lease: [src/store/index.ts, src/store/readonly.ts, src/store/lib/ddl.ts, src/store/lib/vectors.ts, src/store/lib/queries.ts, src/store/lib/queries-atlas.ts, src/store/lib/queries-artifacts.ts, src/store/lib/rebuild.ts, src/store/lib/rebuild-atlas.ts, src/store/lib/views.ts, src/store/lib/ecosystem-audit.ts, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md, test/store.test.ts, test/boundaries.test.ts]
file_surface: [src/store/index.ts, src/store/readonly.ts, src/store/lib/ddl.ts, src/store/lib/vectors.ts, src/store/lib/queries.ts, src/store/lib/queries-atlas.ts, src/store/lib/queries-artifacts.ts, src/store/lib/rebuild.ts, src/store/lib/rebuild-atlas.ts, src/store/lib/views.ts, src/store/lib/ecosystem-audit.ts, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md, test/store.test.ts, test/boundaries.test.ts]
code_anchors: [src/store/index.ts, src/store/readonly.ts, src/store/lib/ddl.ts, src/store/lib/vectors.ts, src/store/lib/ecosystem-audit.ts]
test_anchors: [test/store.test.ts, test/boundaries.test.ts]
proves: "bun test test/store.test.ts test/boundaries.test.ts && bun run lint:boundaries && bun run typecheck"
validation_grep: "user_version|memory_chunk|blob_parse_cache|living_artifact|classification_tag|CANONICAL_E4_SCHEMA_OBJECTS @ src/store/ .planning/architecture/CONTROL-PLANE-BLUEPRINT.md test/boundaries.test.ts"
probe_anchors: [.planning/architecture/CODEBASE-DESIGN-E4.md, .planning/reviews/SPEC-REVIEW-E4.md]
tdd: true
github_issue: null
---

# E42-02: `src/store/` 25-Object DDL (`user_version=4` + `vectors.sqlite` DDL), `user_version < 4` Cutover & Blueprint/Boundaries Migration

## Requirements / user outcome

- **Requirements:** `REQ-E4-04`, `REQ-E4-05`, `REQ-E4-12` · **Slice:** `E4.2` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-009`, `ADR-012`, `ADR-013`
- **Outcome:** Materialize the complete **25-object Zero-Orphan Ecosystem DDL** (`23` relational tables incl. `blob_parse_cache`, `worktree_file_entry`, `living_artifact`, `workstream`, `workflow_loop`, `turn_anchor`, `task_dispatch`, `handoff_bundle`, `ecosystem_edge`, `classification_tag` + `hivemind_fts` in `control-plane.sqlite` `PRAGMA user_version = 4; auto_vacuum = INCREMENTAL; foreign_keys = ON;`, plus `memory_chunk` DDL + composite palace indexes in `src/store/lib/vectors.ts` for `~/.hivemind/vectors.sqlite`), implement the deterministic `user_version < 4` atomic recreation cutover preserving operator `retrospective_note` / `learned_pattern` rows, split `queries`/`rebuild` helpers under `< 1,000` LOC, sync `.planning/architecture/CONTROL-PLANE-BLUEPRINT.md` to the 25-object E4 DDL, and migrate `test/boundaries.test.ts` (`checkE3DocConsistency` -> `checkE4DocConsistency`, `CANONICAL_E4_SCHEMA_OBJECTS`).

## Scope / non-goals

- **Included:**
  - `src/store/lib/ddl.ts`: `24`-object `control-plane.sqlite` DDL (`user_version = 4`) + composite sort/filter indexes (`0` unindexed `SCAN`s).
  - `src/store/lib/vectors.ts`: disposable `~/.hivemind/vectors.sqlite` opener (`auto_vacuum = INCREMENTAL`, `memory_chunk` table + `(wing_project_id, valid_to, room_id, hall)`, `(wing_project_id, valid_to, hall)`, `(valid_to, hall, wing_project_id)`, `(embed_status, updated_at)`, `(entity_kind, entity_id, chunk_seq)` indexes).
  - `src/store/index.ts` + `lib/{queries,queries-atlas,queries-artifacts,rebuild,rebuild-atlas,views,ecosystem-audit}.ts` + `readonly.ts`: `user_version < 4` atomic cutover preserving operator notes/patterns; `01-ATLAS.md`, `modules/<mod>.md`, `artifacts/<id>.md` atomic Markdown projections; `EcosystemConnectivityCheck` (`PRAGMA foreign_key_check = 0`, `EXPLAIN QUERY PLAN` `SCAN` check, staged `E4.2` Layer 0/1 check).
  - `.planning/architecture/CONTROL-PLANE-BLUEPRINT.md` + `test/boundaries.test.ts`: update blueprint DDL to 25 objects and migrate `checkE3DocConsistency` -> `checkE4DocConsistency` / `CANONICAL_E4_SCHEMA_OBJECTS`.
- **Excluded (non-goals):** Populating `vectors.sqlite` embeddings (`E44-01`/`E44-02`) or Layer 2 loop synthesis (`E43-04`).

## Blocked by

- `E42-01`

## Owner / write set

- **Owner role:** `executor`
- **Write lease:** `src/store/{index.ts,readonly.ts,lib/{ddl,vectors,queries,queries-atlas,queries-artifacts,rebuild,rebuild-atlas,views,ecosystem-audit}.ts}`, `.planning/architecture/CONTROL-PLANE-BLUEPRINT.md`, `test/{store,boundaries}.test.ts`

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/store.test.ts test/boundaries.test.ts && bun run lint:boundaries && bun run typecheck`
- **Failing direction (RED):** Fails if `sqlite_master` misses any of the 25 objects across `control-plane.sqlite` + `vectors.sqlite`, if `PRAGMA foreign_key_check` is non-empty, if `EXPLAIN QUERY PLAN` shows an unindexed `SCAN` on hot queries, if upgrading a `user_version = 3` DB drops operator `decision`/`retrospective` rows, or if `test/boundaries.test.ts` fails `checkE4DocConsistency`.
- [ ] `REQ-E4-05`: `control-plane.sqlite` (`24` objects, `user_version = 4`, `auto_vacuum = 2`) and `vectors.sqlite` (`memory_chunk`) pass `PRAGMA foreign_key_check = 0` and `EXPLAIN QUERY PLAN` zero-`SCAN` checks.
- [ ] `REQ-E4-02` / `REQ-E4-05`: Existing `user_version < 4` DB migration atomically recreates schema while preserving operator-authored `retrospective_note` and `learned_pattern` rows.
- [ ] `REQ-E4-12`: `CONTROL-PLANE-BLUEPRINT.md` and `test/boundaries.test.ts` (`CANONICAL_E4_SCHEMA_OBJECTS`) pass 100%, with all `src/store/**` files `< 1,000` LOC.
- [ ] Verification: `bun test test/store.test.ts test/boundaries.test.ts && bun run lint:boundaries && bun run typecheck` exits `0`.

## Runtime / UAT

- **Real journey:** Upgrades existing host `~/.hivemind/control-plane.sqlite` seamlessly to E4's 25-object schema without losing operator notes (`S11`).
- **Gate status:** `todo`.
