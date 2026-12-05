---
kind: ticket
id: E31-03
uri: hm://coding-projects/hivemind-substrate/tickets/E31-03
phase: repo-git-first-core-and-zero-yaml-intel
title: "src/store/ Out-of-Repo 16-Table + hivemind_fts SQLite WAL Store, Views & Rebuild"
status: engineering_verified
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [VS-1]
requirements: [REQ-E3-01, REQ-E3-03]
spec_requirements: [REQ-E3-01, REQ-E3-03]
adr_anchors: [ADR-007]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: [E31-02]
write_lease: [src/store/index.ts, src/store/readonly.ts, src/store/lib/ddl.ts, src/store/lib/wal.ts, src/store/lib/views.ts, src/store/lib/queries.ts, src/store/lib/fts.ts, src/store/lib/rebuild.ts, test/store.test.ts]
file_surface: [src/store/index.ts, src/store/readonly.ts, src/store/lib/ddl.ts, src/store/lib/wal.ts, src/store/lib/views.ts, src/store/lib/queries.ts, src/store/lib/fts.ts, src/store/lib/rebuild.ts, test/store.test.ts]
code_anchors: [src/store/index.ts, src/store/readonly.ts, src/store/lib/ddl.ts, src/store/lib/wal.ts, src/store/lib/views.ts, src/store/lib/queries.ts, src/store/lib/fts.ts, src/store/lib/rebuild.ts]
test_anchors: [test/store.test.ts]
proves: "bun test test/store.test.ts && bun run lint:boundaries && bun run typecheck"
validation_grep: "openControlPlaneStore|openReadOnlyControlPlane|hivemind_fts|BEGIN IMMEDIATE|wal_checkpoint|writeMarkdownViews @ src/store/ test/store.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW-E3.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
tdd: true
github_issue: null
---

# E31-03: `src/store/` Out-of-Repo 16-Table + `hivemind_fts` SQLite WAL Store, Views & Rebuild

## Requirements / user outcome

- **Requirements:** `REQ-E3-01`, `REQ-E3-03` · **Slices:** `VS-1` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-007`
- **Outcome:** Implement the out-of-repo `~/.hivemind/control-plane.sqlite` store (`HIVEMIND_HOME` overridable) with exact single-writer WAL pragmas, `BEGIN IMMEDIATE` serialization, `PRAGMA wal_checkpoint(TRUNCATE)` closeout, exact `16` relational tables + `hivemind_fts` (`17` logical objects), strictly `{ readonly: true }` query surface (`src/store/readonly.ts`), atomic temp-file-and-rename markdown views (`<= 400–500` tok), and deterministic `rebuildControlPlane` recovery.

## Scope / non-goals

- **Included:**
  - `src/store/index.ts` (`openControlPlaneStore`, `runImmediate`, `checkpointAndClose`, `writeMarkdownViews`, `rebuildControlPlane`, repository upsert/mutation helpers, typed `StoreLockError`/`SchemaDriftError`).
  - `src/store/readonly.ts` (`openReadOnlyControlPlane`, `queryHubSnapshot`, `queryGraphInspect`, `searchFts5`, `queryOrientData`, `queryImpactData`, `listTableRowCounts` over all `16` tables + `hivemind_fts`).
  - `src/store/lib/{ddl,wal,views,queries,fts,rebuild}.ts`.
  - `test/store.test.ts` testing DDL completeness, WAL/FK pragmas, `BEGIN IMMEDIATE`, read-only isolation, atomic markdown view writes, and full delete-and-rebuild recovery (including `retrospective_note(kind='decision')` <-> `--portable` `.hivemind/decisions.jsonl`).
- **Excluded (non-goals):**
  - Git subprocess indexing (`src/git-intel/`), external host DB observers (`src/observers/`), or HTTP daemon sockets (`src/daemon/`).

## Blocked by

- `E31-02`

## Owner / write set

- **Owner role:** `executor` (`tdd` red -> green -> refactor)
- **Write lease:** `src/store/index.ts`, `src/store/readonly.ts`, `src/store/lib/{ddl,wal,views,queries,fts,rebuild}.ts`, `test/store.test.ts`
- **Shared-write serialization:** Owns the canonical 16-table + FTS5 SQLite schema before `src/git-intel/`, `src/observers/`, `src/daemon/`, and `src/cli/`.

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/store.test.ts && bun run lint:boundaries && bun run typecheck`
- **Failing direction (RED):** Fails if `sqlite_master` does not match the exact `16` relational tables + `hivemind_fts` (`17` objects); if `PRAGMA journal_mode` != `wal` or `foreign_keys` != `1`; if writes occur outside `BEGIN IMMEDIATE`; if `src/store/readonly.ts` opens a writable DB or mutates on read; if markdown view writes are non-atomic or exceed token cap; or if deleting `control-plane.sqlite` and running `rebuild` loses rows or fails to restore `retrospective_note(kind='decision')`.
- [x] `REQ-E3-01`: `openControlPlaneStore` initializes `0700` dir, `WAL`/`NORMAL`/`foreign_keys=ON`/`busy_timeout=5000`, all `16` relational tables + `hivemind_fts` matching `CONTROL-PLANE-BLUEPRINT.md` §2, `runImmediate` (`BEGIN IMMEDIATE`), and `checkpointAndClose` (`TRUNCATE`).
- [x] `REQ-E3-01`: `src/store/readonly.ts` opens `{ readonly: true }` with zero writes on read and covers `listTableRowCounts`, `searchFts5`, `queryHubSnapshot`, `queryGraphInspect`, `queryOrientData`, and `queryImpactData`.
- [x] `REQ-E3-01` / `REQ-E3-03`: `writeMarkdownViews` writes `~/.hivemind/projects/<slug>-<sha8>/{00-INDEX.md, work-units/wu_*.md, epochs/ep_*.md, patterns/pat_*.md}` atomically (`<= 400–500` tok) and `rebuildControlPlane` restores SQLite state cleanly after deletion.
- [x] Verification: `bun test test/store.test.ts && bun run lint:boundaries && bun run typecheck` passes with 0 errors.

## Runtime / UAT

- **Real journey:** Deleting `~/.hivemind/control-plane.sqlite` is completely recoverable via deterministic rebuild while progressive markdown views remain atomic and bounded.
- **Gate status:** `engineering_verified` (`bun test test/store.test.ts` -> 6 pass, 0 fail, 117 expect(); `bun test test/boundaries.test.ts` -> 37 pass, 0 fail, 260 expect(); `bun run lint:boundaries` -> 0 violations across 173 modules / 947 deps; `bun run typecheck` -> exit 0; independent review `PASS`).
