---
kind: ticket
id: E32-01
uri: hm://coding-projects/hivemind-substrate/tickets/E32-01
phase: cross-harness-observers-mcp-and-receipts
title: "src/observers/ Adaptive Read-Only Opener, OpenCode/Antigravity/T3/Tier-2 Observers & Hybrid ACP Registry"
status: engineering_verified
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [VS-2]
requirements: [REQ-E3-05, REQ-E3-06, REQ-E3-09]
spec_requirements: [REQ-E3-05, REQ-E3-06, REQ-E3-09]
adr_anchors: [ADR-005, ADR-007]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: [E31-02, E31-03]
write_lease: [src/observers/index.ts, src/observers/lib/readonly-sqlite.ts, src/observers/lib/adapter-shared.ts, src/observers/lib/opencode-db.ts, src/observers/lib/antigravity-db.ts, src/observers/lib/antigravity-checkpoint.ts, src/observers/lib/t3code-db.ts, src/observers/lib/tier2-hooks.ts, src/observers/lib/acp-registry.ts, src/observers/lib/dialect-router.ts, test/observers.test.ts]
file_surface: [src/observers/index.ts, src/observers/lib/readonly-sqlite.ts, src/observers/lib/adapter-shared.ts, src/observers/lib/opencode-db.ts, src/observers/lib/antigravity-db.ts, src/observers/lib/antigravity-checkpoint.ts, src/observers/lib/t3code-db.ts, src/observers/lib/tier2-hooks.ts, src/observers/lib/acp-registry.ts, src/observers/lib/dialect-router.ts, test/observers.test.ts]
code_anchors: [src/observers/index.ts, src/observers/lib/readonly-sqlite.ts, src/observers/lib/adapter-shared.ts, src/observers/lib/opencode-db.ts, src/observers/lib/antigravity-db.ts, src/observers/lib/antigravity-checkpoint.ts, src/observers/lib/t3code-db.ts, src/observers/lib/tier2-hooks.ts, src/observers/lib/acp-registry.ts, src/observers/lib/dialect-router.ts]
test_anchors: [test/observers.test.ts]
proves: "bun test test/observers.test.ts && bun run typecheck"
validation_grep: "openExternalSqliteReadOnly|pathToFileURL|assertExternalPathAllowed|SessionPartSchemaDriftError|antigravity-acp @ src/observers/ test/observers.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW-E3.md, .planning/research/RF-SUB-10-e3-architecture-remediation-and-patterns.md]
tdd: true
github_issue: null
---

# E32-01: `src/observers/` Adaptive Read-Only Opener, OpenCode/Antigravity/T3/Tier-2 Observers & Hybrid ACP Registry

## Requirements / user outcome

- **Requirements:** `REQ-E3-05`, `REQ-E3-06`, `REQ-E3-09` · **Slices:** `VS-2` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-005`, `ADR-007`
- **Outcome:** Implement `src/observers/` with the sole **`Adaptive Read-Only Opener`** (`pathToFileURL`, zero `-shm`/`-wal` creation on cleanly closed DBs, zero `SQLITE_BUSY` under concurrent WAL writers), strict external path allowlist/denylist (`assertExternalPathAllowed` bounding Steward reads to `accounts/*/*/antigravity-acp/` trajectories while banning OAuth/credential/auth-state files and AST-banned private stores), OpenCode `v2.4.4` + UTF-16BE Steward `kv` observer, Antigravity + Steward `>= 95%` FK-joined parent-tree observer (`COALESCE(NULLIF(cs.parent_conversation_id, ''), cp.parent_id)`), fail-soft `step_type=23` checkpoint decoder, T3 read-only observer, Claude/Cursor/Codex hook normalizers, and relocated `ADR-005` Hybrid ACP Registry + dialect router.

## Scope / non-goals

- **Included:**
  - `src/observers/index.ts` and `src/observers/lib/{readonly-sqlite,adapter-shared,opencode-db,antigravity-db,antigravity-checkpoint,t3code-db,tier2-hooks,acp-registry,dialect-router}.ts`.
  - Read-only salvage from `src/spine/{source,part-normalizer,delegation-extractor}.ts`, `src/registry/{acp-registry,dialect-router}.ts`, and `src/daemon/adapters/*`.
  - `test/observers.test.ts` proving 50-trial concurrent WAL safety, `#`-path `pathToFileURL` handling, `0` `-shm`/`-wal` creation, `SQLITE_READONLY` write rejection + unchanged `mtime`/`size`, `SessionPartSchemaDriftError`, Steward path allowlist/ban, fail-soft corrupted `step_type=23` protobufs, and `ADR-005` `quarantine.json` + 3-state `ArtifactIntegrityVerdict`.
- **Excluded (non-goals):**
  - Modifying or deleting legacy `src/spine/`, `src/registry/`, or `src/daemon/adapters/` (deferred to `E32-04`).
  - Reading forbidden private stores or writing/vacuuming any external host SQLite DB.

## Blocked by

- `E31-02`, `E31-03` (can run in parallel with `E31-04`/`E31-05` after `E31-03` lands, or right at Wave 2 start).

## Owner / write set

- **Owner role:** `executor` (`tdd` red -> green -> refactor)
- **Write lease:** `src/observers/index.ts`, `src/observers/lib/{readonly-sqlite,adapter-shared,opencode-db,antigravity-db,antigravity-checkpoint,t3code-db,tier2-hooks,acp-registry,dialect-router}.ts`, `test/observers.test.ts`
- **Shared-write serialization:** Feeds normalized `ExecutionRun` / `ForeignRunLink` / `CompactionEpoch` / Tier-2 hooks and Hybrid ACP Registry into `src/daemon/` (`E32-02`).

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/observers.test.ts && bun run typecheck`
- **Failing direction (RED):** Fails if `readonly-sqlite.ts` uses `encodeURI()` instead of `pathToFileURL`, creates `-shm`/`-wal` on a cleanly closed DB, or fails under concurrent WAL writer (`50` trials); if any external DB open omits `{ readonly: true }`; if Steward path allowlist permits reading OAuth/credential/auth-state files outside `accounts/*/*/antigravity-acp/{conversation_summaries.db,conversations/*.{db,meta},transcript.jsonl,scratch/teamwork/}`; if `step_type=23` corrupted protobufs throw instead of falling back to `<summary>`; if `opencode.db` schema drift fails silently instead of throwing `SessionPartSchemaDriftError`; or if `ADR-005` `quarantine.json` / 3-state `ArtifactIntegrityVerdict` regresses.
- [x] `REQ-E3-05`: `openExternalSqliteReadOnly` uses `node:url` `pathToFileURL` + `{ readonly: true }` with transient `SQLITE_CORRUPT`/`SQLITE_ERROR` single retry, creates `0` `-shm`/`-wal` sidecars on cleanly closed DBs, passes 50-trial concurrent WAL stress, and proves `SQLITE_READONLY` on write attempts.
- [x] `REQ-E3-05` / `REQ-E3-06`: `opencode-db`, `antigravity-db`, `antigravity-checkpoint`, `t3code-db`, and `tier2-hooks` enforce `assertExternalPathAllowed` (strict Steward allowlist + banned private stores), fail loudly on `v2.4.4` `session_part` schema drift, resolve multi-level Antigravity parent trees via `COALESCE(NULLIF(cs.parent_conversation_id, ''), cp.parent_id)`, and decode corrupted `step_type=23` protobufs fail-soft with `<summary>` fallback (`0` throws).
- [x] `REQ-E3-05` / `REQ-E3-09`: `acp-registry` and `dialect-router` preserve `ADR-005` (`quarantine.json`, `v1-verified` matrix caveat, 3-state `ArtifactIntegrityVerdict`, client-resolved `RegistryHarnessId` keying).
- [x] Verification: `bun test test/observers.test.ts && bun run typecheck` passes with 0 errors (`8 pass, 0 fail, 184 expect()`; `test/boundaries.test.ts` `37 pass`; `bun run lint:boundaries` `0` violations).

## Runtime / UAT

- **Real journey:** Cross-harness runs from OpenCode, Steward ACP, standalone Antigravity, T3 Code, and Tier-2 hooks appear deduplicated without touching or corrupting any host DB.
- **Gate status:** `engineering_verified` (Reviewer `E32-01` `PASS`; live host smoke `441/451` = `97.78%` Steward Antigravity FK join, `323` `step_type=23` checkpoints, `0` warnings).
