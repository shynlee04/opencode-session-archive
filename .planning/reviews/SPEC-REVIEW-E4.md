# Stage-1 Independent Specification Audit (`SPEC-E4-01`, `UI-SPEC-E4-01`, Teamwork `SPEC.md`)

- **Pass #2 Verdict (`2026-12-06`):** **`PASS`** *(Pass #1 `CHANGES_REQUESTED` -> all 7 findings verified resolved in revised `.planning/SPEC.md`, `.planning/UI-SPEC.md`, and Teamwork `orchestrator/SPEC.md`)*
- **Scope Audited:** `ORIGINAL_REQUEST.md`, Teamwork `orchestrator/SPEC.md`, `.planning/SPEC.md` (`SPEC-E4-01`), `.planning/UI-SPEC.md` (`UI-SPEC-E4-01`), `.planning/architecture/{PRODUCT-REDESIGN-E4,DOMAIN-MODEL-E4,CODEBASE-DESIGN-E4,CONTROL-PLANE-BLUEPRINT}.md`, `.planning/architecture/ADR-009`..`ADR-013`, `.planning/research/{RF-SUB-11,RF-SUB-12}.md`, `.dependency-cruiser.cjs`, `test/boundaries.test.ts`, `package.json`, `GLOSSARY.md`, `scripts/build.ts`, `src/**`, and installed `node_modules/@opencode/{plugin,client,schema}@2.4.4` + cached `opencode@v2` reference sources.
- **Note on Repository Edits:** Zero repository files or `SPEC.md` files were modified during this audit; zero shared-workspace builds were run.

---

## Pass #2 Verification Summary (`7 / 7` Resolved)

Re-auditing `.planning/SPEC.md` (`SPEC-E4-01`), `.planning/UI-SPEC.md` (`UI-SPEC-E4-01`), and Teamwork `orchestrator/SPEC.md` confirms **zero remaining actionable gaps or cross-document contradictions**:

| # | Pass #1 Finding | Verification in Revised Specs (`Pass #2`) | Status |
|---|---|---|---|
| **1** | `E4.2` file ownership (`vectors.ts`), `CONTROL-PLANE-BLUEPRINT.md` doc-gate, & `EQL-1` staging | `src/store/lib/vectors.ts` (`memory_chunk` DDL/indexes), `.planning/architecture/CONTROL-PLANE-BLUEPRINT.md` (25-object DDL), and `checkE3DocConsistency -> checkE4DocConsistency` / `CANONICAL_E4_SCHEMA_OBJECTS` are assigned to `E4.2` (`SPEC-E4-01` §4 `REQ-E4-05`, §7 line 235; Teamwork `SPEC.md` §3.2, §4 line 108); `hivemind doctor --ecosystem --strict` is explicitly staged across `E4.2` (25 DDL objects, FKs, indexes, declared registry, live Layer 0/1) -> `E4.3` (live Layer 2) -> `E4.4` (live `vectors.sqlite` + Tunnels) (`SPEC-E4-01` §5.2 lines 154–157). All 17 `CANONICAL_E3_SCHEMA_OBJECTS` names remain intact in §5.1 backticks so `E4.1` passes `test/boundaries.test.ts`. | **RESOLVED** |
| **2** | Missing `user_version < 4` & `PRAGMA auto_vacuum = INCREMENTAL` migration contract | `SPEC-E4-01` §4 `REQ-E4-02`, `REQ-E4-05`, §5.0 (lines 119–122) and Teamwork `SPEC.md` §3.2 (lines 62–64) specify `E4.1` `auto_vacuum !== 2` -> `PRAGMA auto_vacuum = INCREMENTAL; VACUUM;` (or atomic recreate) and `E4.2` `user_version < 4` atomic temp-file-and-rename cutover preserving operator-authored `retrospective_note` (`decision`/`retrospective`) and `learned_pattern` rows. | **RESOLVED** |
| **3** | Disjoint leases vs `< 1,000` / `< 400` LOC ceilings | `SPEC-E4-01` §7 (lines 234–236) and Teamwork `SPEC.md` §4 (lines 107–109) include companion helper splits (`wal-maintenance.ts`, `opencode-turns.ts`, `antigravity-protobuf.ts`, `tier2-receipts.ts`, `queries-{atlas,artifacts,loops}.ts`, `rebuild-{atlas,loops}.ts`, `commit-trailers.ts`) keeping `src/git-intel/lib/*.ts < 400` LOC and all active files `< 1,000` LOC. | **RESOLVED** |
| **4** | `E4.1` `eager: true` / `antigravity/alwaysLoad: true` removal | `SPEC-E4-01` §7 `E4.1` (line 234) and Teamwork `SPEC.md` §3.3 (line 75), §4 `E4.1` (line 107) include `src/cli/lib/mcp-stdio.ts` and `src/core/lib/mcp-schemas.ts` (removing `_meta: { "antigravity/alwaysLoad": true }`) in `E4.1`. | **RESOLVED** |
| **5** | OpenCode `ctx.session.synthetic` fallback & `ctx.mcp.transform` sync/reload contract | `SPEC-E4-01` §6.4 (lines 206–208) and Teamwork `SPEC.md` §3.3 (lines 72, 88) mandate `resume: false`, once-per-`(sessionID, stage, warmUpFingerprint)` dedup, and `metadata: { source: "hivemind_warmup" }` exclusion from `TurnAnchor`, plus non-blocking `ctx.mcp.transform`, async `ensureDaemonRunning()` + `ctx.mcp.reload()` on port/token discovery/rotation, narrow `RemoteConfig` type assertion under `surfaces-opencode-type-only`, and offline fail-soft. | **RESOLVED** |
| **6** | `PassiveReceiptObserver` module-layering split (`REQ-E4-03`) | `SPEC-E4-01` §4 `REQ-E4-03` (line 102), §6.1 (line 170), and Teamwork `SPEC.md` §3.3 (lines 77–79) keep `src/observers/lib/passive-receipts.ts` strictly read-only emitting raw `ObservedCommandEvent`s, while `src/daemon/lib/poller.ts` performs post-edit/commit timing soundness, `O(dirty)` digest, persistence, and `LearnedPattern` synthesis. | **RESOLVED** |
| **7** | `UI-SPEC-E4-01` `DaemonIpc` contract, `lazyNodeRequires` parity, & `FileAttachment[]` resilience | `UI-SPEC-E4-01` §2 (lines 43–49), §5 (lines 131–133), and Teamwork `SPEC.md` §3.3 (line 91) specify the concrete `DaemonIpc` schema/method additions, preserve `lazyNodeRequires` as `["node:child_process", "node:fs", "node:os", "node:path"]`, and require existence (`existsSync` + `statSync(p).isFile()`) and supported-MIME (`image/*`, `application/pdf`, `text/plain`) filtering before passing `PromptInput.FileAttachment[]` to `session.prompt` while retaining all paths in `MANIFEST.md`. | **RESOLVED** |

---

## Gate Readiness

- `SPEC-E4-01`, `UI-SPEC-E4-01`, and Teamwork `SPEC.md` are **cleared (`PASS`)** for `ADR-009..013` acceptance and `/to-tickets` slicing (`E4.1..E4.5`).
- Ready to copy into `.planning/reviews/SPEC-REVIEW-E4.md`.

---

## Checked Files & Evidence Ledger
- Caller / State: `/Users/MAC/.gemini/antigravity/brain/bb6bc1c3-4f24-4185-a88c-858a088acac8/scratch/.agents/teamwork/{ORIGINAL_REQUEST.md,orchestrator/SPEC.md}`
- Authoritative Specs & Architecture: `.planning/{SPEC.md,UI-SPEC.md,STATE.md,ROADMAP.md,decisions.tsv}`, `.planning/architecture/{PRODUCT-REDESIGN-E4.md,DOMAIN-MODEL-E4.md,CODEBASE-DESIGN-E4.md,CONTROL-PLANE-BLUEPRINT.md,ADR-009..013}`, `.planning/research/{RF-SUB-11,RF-SUB-12}.md`, `GLOSSARY.md`
- Repo Contracts & Source: `.dependency-cruiser.cjs`, `test/boundaries.test.ts`, `package.json`, `tsconfig.json`, `tsconfig.gui.json`, `scripts/build.ts`, `bin/install.mjs`, `src/{core,store,git-intel,observers,daemon,cli,surfaces}/**`
- Installed & Reference SDKs: `node_modules/@opencode/{plugin,client,schema}@2.4.4/**`, `~/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/{core,plugin}/**`
