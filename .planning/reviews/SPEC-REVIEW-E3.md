---
id: SPEC-REVIEW-E3
kind: review
uri: hm://coding-projects/hivemind-substrate/reviews/SPEC-REVIEW-E3
title: "Independent Specification Review (SPEC-E3-01) — Pass #2 Final Verdict (PASS)"
status: pass
date: 2026-12-06
---

# Independent Specification Review (`SPEC-E3-01`) — Pass #2 Final Verdict (`PASS`)

- **Final Verdict (Pass #2):** **`PASS`** (`0 BLOCKING`, `0 MAJOR`, `0` newly introduced contradictions; `3` non-blocking `INFO` implementation/sequencing notes)
- **Pass #2 Independent Reviewer Identity:** Read-only `reviewer` subagent (`93f6771e-5ae8-4414-87bb-4bcb9891e934`; independent from both the `planner` author/remediator and Pass #1 reviewer `884490a8-ca63-4b25-bb73-71fee86d1039`; zero edits made to any candidate document or source file)
- **Pinned Baseline & Working Tree Context:** `HEAD` / local Git ref `archive/e2-baseline` verified at `e00d212c7701eab4cb5839d532ff3a85a9a15890`; working tree contains remediated draft E3 specification package
- **Governance Status Invariants Verified (Untouched Pending Owner Gate):**
  - [`.planning/SPEC.md`](../SPEC.md): `status: draft_pending_spec_review` (`284` lines) — **VERIFIED**
  - [`.planning/architecture/ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md`](../architecture/ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md): `status: proposed` (`93` lines) — **VERIFIED**
  - [`.planning/architecture/ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md`](../architecture/ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md): `status: proposed` (`90` lines) — **VERIFIED**
  - [`.planning/wayfinder/DECISION-PACKET-E3-REDESIGN.md`](../wayfinder/DECISION-PACKET-E3-REDESIGN.md): `status: ratified_ready_for_spec_review` (`135` lines) — **VERIFIED**
  - [`GLOSSARY.md`](../../GLOSSARY.md): `59` lines, `29` domain terms — **PURE** (`0` file paths, `0` requirement/ADR/ticket IDs, `0` CLI flags, `0` retired E1/E2 terms)

---

## Pass #2 Verification Ledger (`SR-E3-01..05` & `SR-E3-A1..A7`)

### Blocking Findings Audit (`5 / 5 RESOLVED`)

| ID | Pass #1 Defect | Pass #2 Verification & Exact Evidence | Status |
|---|---|---|---|
| `SR-E3-01` | `14` vs `16` table count contradiction; unmapped `hivemind_record(kind: "decision")`; missing `dec_*`/`retro_*` prefixes; missing `supersedes_run_id` | Unified to **`16` relational tables + `1` FTS5 (`hivemind_fts`) = `17` logical objects** (`5 + 3 + 5 + 3 = 16`, `0` remaining `14 canonical`/`14 tables` hits) across `SPEC.md:126,141,143-148`, `ADR-007:56-60`, `DECISION-PACKET:113`. Mapped `hivemind_record(kind: "decision")` to `retrospective_note(kind = 'decision' \| 'retrospective')` with `dec_*` IDs, `hivemind_fts` indexing, and 1:1 `--portable` `.hivemind/decisions.jsonl` + `hivemind rebuild` projection (`SPEC.md:148,170,172,239,241,249`, `ADR-007:60`, `GLOSSARY.md:48`). Completed all 8 ID prefixes (`prj_*`, `wu_*`, `run_*`, `ep_*`, `rcpt_*`, `pat_*`, `dec_*`, `retro_*`) across `SPEC.md:126,157,238`, `ADR-007:61`, `DECISION-PACKET:113`. Added nullable `execution_run.supersedes_run_id` mirrored in `graph_edge(edge_kind = 'supersedes')` (`SPEC.md:115,136,147`, `ADR-007:59`, `ADR-008:81`). | **RESOLVED** |
| `SR-E3-02` | Invalid `session.create({ directory })` and `ctx.tabs.open({ server, id })` SDK signatures; impossible cross-tab `ComposerNote` auto-split flow | Fixed all calls across `SPEC.md:72,114-115,135,196,207-209,242`, `ADR-008:62,67,77-80`, and `DECISION-PACKET:41,74` to verified `@opencode/{client,plugin}@2.4.4` `.d.ts` signatures: `session.create({ location: { directory }, model?, agent?, metadata? })` (`types.d.ts:4577-4598`), `ctx.tabs.open({ server: server.id, id }, { focus: true })` (`host-apis.d.ts:1535-1546`), `ctx.layout.draft({ server: server.id, directory, prompt })` (`host-apis.d.ts:960-967`), and `session.prompt({ sessionID: id, text })` (`types.d.ts:4658-4699`). Separated the 3 interactive `ComposerPill` actions cleanly (`[Send in Fresh Linked Session]` clearing source composer only after `session.prompt` succeeds and never calling `attach` on the old `screen`; `[Open Fresh Draft]` via `ctx.layout.draft`; `[Continue Here + Attach Drift Summary]` via `screen.composer.attach(ComposerNote)`). | **RESOLVED** |
| `SR-E3-03` | Broken `encodeURI` SQLite URI; unbounded Steward `--gemini-dir` allowlist; invalid `PRAGMA data_version` Wave 2 gate | Replaced `encodeURI` with `` `${pathToFileURL(dbPath).href}?mode=ro&immutable=1` `` (`node:url`) and banned `encodeURI()` across `SPEC.md:73,130,181-182,240`, `ADR-007:75`, `DECISION-PACKET:86`. Bounded Steward observation strictly to `<osDataDir>/hivemind-steward-oc-devin/accounts/*/*/antigravity-acp/{conversation_summaries.db, conversations/*.{db,meta}, transcript.jsonl, scratch/teamwork/}` (`<osDataDir>` = `${XDG_DATA_HOME:-~/.local/share}/opencode`, live-verified against `../hivemind-steward-oc-devin-dev/src/cross-os-platform.mjs:142-151`, `oauth-integration.ts:187,230,247`, and on-disk `/Users/MAC/.local/share/opencode/hivemind-steward-oc-devin/accounts/antigravity`) while AST-banning Steward OAuth/credential/secret/auth-state files (`SPEC.md:61,100,130,184,228,240,243,265-266`, `ADR-007:72-74`, `DECISION-PACKET:40,89`). Replaced `PRAGMA data_version` (`0` remaining hits) with the sound 3-part Wave 2 read-only proof (`SPEC.md:240,250`). | **RESOLVED** |
| `SR-E3-04` | Unspecified `hivemind` CLI `bin` & `./tui` export cutover; broken `scripts/build.ts` reuse; inaccurate `11`-file OpenTUI count; incomplete legacy `src/*` disposition & `test/boundaries.test.ts` cutover | Added `package.json` `"bin": { "hivemind": ..., "hivemind-substrate": "bin/install.mjs" }`, `"./tui"`/`"./rpc"`/`"tui.tsx"` retirement, and full `scripts/build.ts` cutover (dropping `tui.tsx`/`src/rpc.ts`/`src/tui/*`/`src/control/*` copy loops; server entry `src/surfaces/opencode/` -> `dist/session-archive.ts`; GUI entry `src/surfaces/gui/index.tsx` -> `dist/gui-experimental.cjs` with Babel filter `/[\\/]src[\\/]surfaces[\\/]gui[\\/].*\.tsx$/`) across `SPEC.md:60,64,116,135,137,198,251`, `ADR-007:78,81`, `ADR-008:64-65`, `DECISION-PACKET:39,43`. Corrected OpenTUI count everywhere (`0` remaining `11-file`/`11 OpenTUI` hits) to **`14` files in `src/tui/*.tsx` + `tui.tsx` = `15` files (`4,815` LOC)** (re-verified live). Enumerated complete wave-by-wave disposition for **14 / 14** live top-level `src/*` directories/files + `tui.tsx` (`SPEC.md:214-227`) and exact Wave 1–3 `test/boundaries.test.ts` migration (`SPEC.md:228,243`, `ADR-007:74`, `ADR-008:64`). | **RESOLVED** |
| `SR-E3-05` | Incomplete Auto-Split multi-signal & unknown-limit rules; missing `daemon.lock`/crash recovery/atomic views; missing Steward `D5` liveness guard & 3rd early return | Made Auto-Split reducer provably total (`0` -> `stay`; `>= 2` concurrent signals OR `WINDOW_FATIGUE` OR `STALE_RESUMPTION >= 50%` -> `strong_split`; single moderate signal -> `suggest_split`) and guarded unknown/`undefined`/`NaN`/`<= 0` `activeModelContextLimit` cleanly without dividing by zero or falling back to `200,000` (`SPEC.md:200-205,238`, `ADR-008:71-76`). Added `~/.hivemind/daemon.lock` (`0600`), atomic temp-file-and-rename `daemon.json` and markdown views, stale-PID/health reclamation (`ESRCH` or `< 100 ms` `/health` failure), and graceful `SIGTERM`/`SIGINT` WAL `TRUNCATE` + cleanup (`SPEC.md:126,150,165,239,241,250`, `ADR-007:63`). Updated Steward `D5` passthrough to bypass all 3 verified early returns (`mcp-bridge-session.ts:41`, `:42`, `:58-61`) behind a fast `process.kill(pid, 0)` + `< 100 ms` `/health` liveness guard (`SPEC.md:63,134,192`, `ADR-008:33,69`, `DECISION-PACKET:42`). | **RESOLVED** |

### Advisory Findings Audit (`6 / 6 REMEDIABLE RESOLVED`; `1` Post-Approval Gate Retained)

| ID | Pass #1 Advisory | Pass #2 Verification | Status |
|---|---|---|---|
| `SR-E3-A1` | Glossary naming alignment (`Adaptive Read-Only Opener`, `RegistryHarnessId`, `CoChangeEdge`) | Unified on `Adaptive Read-Only Opener` (`0` remaining `Adaptive Two-Tier` hits across all 5 files), added `RegistryHarnessId` (`GLOSSARY.md:56`), cross-referenced `CoChangeEdge` (`GLOSSARY.md:21`), aligned `RetrospectiveNote` (`GLOSSARY.md:48`), and verified `0` paths/IDs/flags in `GLOSSARY.md`. | **RESOLVED** |
| `SR-E3-A2` | Reconcile `S1` `665–824` vs `<= 600` tok and `418` vs `413` Steward IDs | Explicitly reconciled both deltas in `SPEC.md:34,71,73,169`, `ADR-007:35`, and `DECISION-PACKET:30,68,88`. | **RESOLVED** |
| `SR-E3-A3` | `ADR-007` partial supersession of `ADR-004` `DEC-01` & remove `--install-git-hooks` | Added explicit partial supersession of `ADR-004` `DEC-01` native engines in `ADR-007:19` while preserving `DEC-02` (`ADR-007:22`); removed `--install-git-hooks` (`0` hits across all 5 files; `ADR-007:64` pure passive watch). | **RESOLVED** |
| `SR-E3-A4` | `fetch`-based Bearer SSE + loopback `Host` validation & no wildcard CORS | Explicitly specified across `SPEC.md:109,133,135,165,197,241-242`, `ADR-007:78`, `ADR-008:64`. | **RESOLVED** |
| `SR-E3-A5` | Exempt 64-char structured SHA-256 digests in Secret Scrubber | Explicitly exempted `content_sha256`, `dirty_tree_digest`, and `covered_paths_sha256_json` in `SPEC.md:129,157,238,249` and `ADR-007:66`. | **RESOLVED** |
| `SR-E3-A6` | Explicit `src/surfaces/opencode/` custody for Hop-0 cache-safe helpers | Explicitly assigned `STEWARD_OWNED_PROVIDERS`, `shouldYieldCompaction`, and async `ctx.session.instructions.entry.put` to `src/surfaces/opencode/` across `SPEC.md:109,133,222-223,241` and `ADR-007:79`. | **RESOLVED** |
| `SR-E3-A7` | Post-approval governance docs sync before `/to-tickets` | Properly deferred until after Pass #2 `PASS` and owner ADR acceptance: sync `docs/agents/domain.md`, `docs/agents/artifacts.md`, `AGENTS.md`, `.planning/ROADMAP.md`, `.planning/STATE.md`, and `.planning/decisions.tsv` prior to `/to-tickets`. | **POST-APPROVAL PREREQ** |

### Pass #2 Contradiction Scan & Non-Blocking Implementation Notes (`0 BLOCKING`, `3 INFO`)

No newly introduced contradictions or requirement gaps were found across `SPEC.md`, `ADR-007`, `ADR-008`, `DECISION-PACKET-E3-REDESIGN.md`, and `GLOSSARY.md`. Three lightweight `INFO` notes for downstream ticketing and implementation:

1. **`INFO-1` (`server.client.session.create` vs `server.data.session.create`):** `SPEC.md:196` and `ADR-008:78` correctly designate `server.client.session.create({ location: { directory }, model?, agent?, metadata? })` first and mention `server.data.session.create(...)` parenthetically. Wave 3 implementers should use `server.client.session.create` whenever passing `metadata`, because `server.data.session.create` (`node_modules/@opencode/client/dist/solid/data.d.ts:78-88`) omits `metadata` and returns `{ id, request: Promise<SessionInfo> }`.
2. **`INFO-2` (Root `index.ts` Cutover):** Root `index.ts:2,11` currently re-exports `./src/plugin.ts`. When `src/plugin.ts` retires into `src/surfaces/opencode/` (`SPEC.md:223`), update `index.ts` in the same Wave 2–3 ticket so `"."` and `"./server"` package exports remain valid.
3. **`INFO-3` (Post-Approval Gate Order):** Advance `ADR-007` and `ADR-008` from `proposed` -> `accepted` and `SPEC.md` from `draft_pending_spec_review` -> `approved` only on explicit owner disposition, then run the `SR-E3-A7` governance doc sync before invoking `/to-tickets`.

### Pass #2 Checks Executed (Read-Only Evidence)

| Command / Verification | Exit Code | Observed Result |
|---|---|---|
| `git status -sb && git rev-parse HEAD` | `0` | `main`, `HEAD = e00d212c7701eab4cb5839d532ff3a85a9a15890` |
| `rg -n "Adaptive Two-Tier\|14 canonical\|14 tables\|11-file\|11 OpenTUI\|encodeURI\|PRAGMA data_version\|--install-git-hooks" <5 candidate files>` | `0` | `0` stale hits (only the 2 intentional `never encodeURI()` bans in `SPEC.md:181` & `ADR-007:75`) |
| `rg -n '(\./\|src/\|packages/\|test/\|\.planning/\|~/\|REQ-\|ADR-\|DEC-\|CTL\|US-\|VS-\|--[a-z])' GLOSSARY.md` | `0` | `0` hits (`GLOSSARY.md` 100% pure domain prose) |
| `find src -maxdepth 2 -mindepth 1 \| sort && ls -1 src/tui/*.tsx \| wc -l && wc -l src/tui/*.tsx tui.tsx` | `0` | `14` `src/tui/*.tsx` + `tui.tsx` = `15` files / `4,815` LOC; all `14` live `src/*` top-level entries accounted for in `SPEC.md:214-227` |
| Direct `.d.ts` cross-check (`@opencode/client/dist/promise/generated/types.d.ts:4577-4699`, `solid/data.d.ts:78-97`, `@opencode/plugin/dist/gui/host-apis.d.ts:551-679,960-967,1535-1546`) | N/A | All `SPEC.md` / `ADR-008` SDK signatures verified exact |
| Direct Steward & host path cross-check (`../hivemind-steward-oc-devin-dev/src/{cross-os-platform.mjs:142-151, opencode/oauth-integration.ts:187,230,247, opencode/runtime/mcp-bridge-session.ts:40-75}` + `find ~/.local/share/opencode/hivemind-steward-oc-devin/accounts`) | N/A | Verified `<osDataDir> = ${XDG_DATA_HOME:-~/.local/share}/opencode`, `accounts/*/*/antigravity-acp/` depth, and all 3 early returns (`:41`, `:42`, `:58-61`) |

---

## Pass #1 Historical Archive (`CHANGES_REQUESTED` — All Blocking & Remediable Advisory Items Closed in Pass #2)

- **Pass #1 Verdict:** **`CHANGES_REQUESTED`** (`5 BLOCKING`, `7 ADVISORY`) — **Superseded by Pass #2 `PASS`**
- **Independent Reviewer Identity:** Read-only `reviewer` subagent (`884490a8-ca63-4b25-bb73-71fee86d1039`; did not author `SPEC-E3-01`, `DECISION-PACKET-E3-REDESIGN`, `ADR-007`, `ADR-008`, or `GLOSSARY.md`)
- **Pinned Baseline & Working Tree Context:** Local Git ref `archive/e2-baseline` verified at `e00d212`; working tree contains uncommitted Wave 0 / draft E3 spec artifacts (zero candidate files modified by reviewer)
- **Reviewed Scope (Candidate Package):**
  1. [`.planning/SPEC.md`](../SPEC.md) (`SPEC-E3-01`, `status: draft_pending_spec_review`, `263` lines)
  2. [`.planning/wayfinder/DECISION-PACKET-E3-REDESIGN.md`](../wayfinder/DECISION-PACKET-E3-REDESIGN.md) (`status: ratified_ready_for_spec_review`, `135` lines)
  3. [`.planning/architecture/ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md`](../architecture/ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md) (`status: proposed`, `89` lines)
  4. [`.planning/architecture/ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md`](../architecture/ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md) (`status: proposed`, `86` lines)
  5. [`GLOSSARY.md`](../../GLOSSARY.md) (`58` lines)
- **Cross-Checked Primary Sources & Live Code:**
  - `docs/agents/domain.md`, `docs/agents/artifacts.md`, `.planning/decisions.tsv`, `.planning/architecture/{ADR-004,ADR-005,ADR-006,hivemind-substrate-first-principles-redesign}.md`
  - `src/opencode/lifecycle-hooks.ts`, `src/viewports/context-hook.ts`, `src/gui.tsx`, `scripts/build.ts`, `package.json`, `tsconfig.json`, `bin/install.mjs`, `test/boundaries.test.ts`, `test/valve.test.ts`, `test/realdb.test.ts`
  - `node_modules/@opencode/plugin/dist/gui/{context,plugin,registries,host-apis,core}.d.ts`, `node_modules/@opencode/plugin/dist/gui/modules.js`, `node_modules/@opencode/plugin/dist/promise/session.d.ts`, `node_modules/@opencode/client/dist/promise/generated/{client,types}.d.ts`, `node_modules/@opencode/client/dist/solid/data.d.ts`
  - Read-only sibling cross-check: `../hivemind-steward-oc-devin-dev/src/opencode/runtime/mcp-bridge-session.ts`, `../hivemind-steward-oc-devin-dev/src/opencode/oauth-integration.ts`, `../hivemind-steward-oc-devin-dev/src/acp-model-selection.ts`

---

## 1. Axis Scorecard & Verified Baseline Facts

| Review Axis | Verdict | Summary |
|---|---|---|
| **1. Decision Fidelity (`D1`–`D6`)** | `CHANGES_REQUESTED` | All 6 HITL decisions trace cleanly with zero unauthorized scope overrides, but `D2`/`D6` omit CLI `bin`/build cutover (`SR-E3-04`), `D3` leaves Steward `--gemini-dir` allowlist unbounded (`SR-E3-03`), `D4` has incomplete reducer edge cases and impossible GUI split wiring (`SR-E3-02`, `SR-E3-05`), and `D5` lacks a daemon liveness guard + misses a 3rd early return in `mcp-bridge-session.ts` (`SR-E3-05`). |
| **2. Empirical Grounding (`S1`–`S4`, Wave 0)** | `CHANGES_REQUESTED` | Wave 0 receipts (`archive/e2-baseline = e00d212`, `lifecycle-hooks.ts:374`, `context-hook.ts:20-28`, `valve.test.ts` `21/21` / `462` expects, `boundaries.test.ts` `33/33` / `267` expects, `tsc --noEmit` `0` errors) verified live. However, `ADR-008:62` misstates `session.create` / `ctx.tabs.open` SDK signatures (`SR-E3-02`), `SPEC.md:181` uses broken `encodeURI` for SQLite URIs (`SR-E3-03`), OpenTUI file count is `14` in `src/tui/` + `tui.tsx` (not `11`, `SR-E3-04`), and `S1` token size (`665–824` vs `<= 600`) & `418` vs `413` Steward IDs need brief explanation (`SR-E3-A2`). |
| **3. Domain & Glossary Hygiene** | `PASS` (with Advisory) | `GLOSSARY.md` is strictly pure domain language (`0` file paths, `0` requirement IDs, `0` CLI flags, `0` retired E1/E2 terms). Minor naming sync needed for `Adaptive Read-Only Opener` vs `Adaptive Two-Tier Opener` and `RegistryHarnessId` (`SR-E3-A1`). |
| **4. Falsifiability, Security & Boundaries** | `CHANGES_REQUESTED` | Schema table count contradicts itself (`14` vs `16`) and leaves `kind: "decision"` / `supersedes_run_id` unmapped (`SR-E3-01`); Wave 2 `PRAGMA data_version` read-only gate is invalid SQLite semantics (`SR-E3-03`); `hivemind` CLI binary & `test/boundaries.test.ts` transition are unspecified (`SR-E3-04`); daemon crash recovery / lock / `D5` liveness are unspecified (`SR-E3-05`). |
| **5. ADR Status & Governance Integrity** | `PASS` (with Advisory) | Both `ADR-007` and `ADR-008` correctly remain `status: proposed` pending independent `spec-review` and cleanly preserve `ADR-004` `DEC-02` and `ADR-005`. Recommend noting partial supersession of `ADR-004` `DEC-01` native engines and removing/specifying `--install-git-hooks` (`SR-E3-A3`). |

---

## 2. Blocking Findings (`5` — Must Resolve Before `PASS` & ADR Acceptance)

### `SR-E3-01` (`BLOCKING`) — Canonical Schema Table Count Contradiction (`14` vs `16`), Unmapped `hivemind_record(kind: "decision")` Storage & Missing `supersedes_run_id`

- **Locations:**
  - `.planning/SPEC.md:126` (`REQ-E3-01`), `:141`, `:143`, `:145-148`, `:161`, `:172`
  - `.planning/architecture/ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md:55-60`
  - `.planning/architecture/ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md:77`
  - `.planning/wayfinder/DECISION-PACKET-E3-REDESIGN.md:113`
- **Evidence:**
  1. `SPEC.md:126,141,143` and `ADR-007:55` declare **"14 canonical tables + 1 FTS5 virtual table"**, but the schema tables listed immediately underneath (`SPEC.md:145-148`, `ADR-007:56-59`) enumerate **16 logical tables + 1 FTS5 virtual table**:
     - Layer 0 (`5`): `project`, `worktree`, `commit_batch`, `git_file_event`, `working_tree_delta`
     - Layer 1 (`3`): `module_node`, `repo_doc`, `cochange_edge`
     - Layer 2 (`5`): `work_unit`, `execution_run`, `foreign_run_link`, `compaction_epoch`, `graph_edge` (+ `hivemind_fts`)
     - Layer 3 (`3`): `verification_receipt`, `learned_pattern`, `retrospective_note`
     *(Origin: `hivemind-substrate-first-principles-redesign.md:237-295` had 14 numbered bullets where bullets #10 and #11 packed `foreign_run_link` and `graph_edge` alongside primary tables.)*
  2. `SPEC.md:172` exposes `hivemind_record({ kind: "checkpoint" | "decision" | "pattern" | "receipt" | "retro", ... })` and `SPEC.md:161` requires canonical `dec_*` IDs for `.hivemind/decisions.jsonl`, yet `~/.hivemind/control-plane.sqlite` (`SPEC.md:145-148`) defines **no `decision` table** (leaving default non-`--portable` persistence, `hivemind_traverse` recall, and `hivemind rebuild` mapping of `kind: "decision"` undefined), and programmatic ID prefix lists (`SPEC.md:126`, `ADR-007:60`, `DECISION-PACKET:113`) omit `dec_*` and `retro_*`.
  3. `ADR-008:77` states that opt-in AFK `auto-fork` *"spawns a fresh successor linked via `supersedes_run_id`"*, yet `execution_run` (`SPEC.md:147`) defines only `(root_run_id, parent_run_id, ...)` with no `supersedes_run_id` column (and no `graph_edge(edge_kind = 'supersedes')` mapping).
- **Consequence:** Wave 1 SQLite DDL tickets, Wave 2 `hivemind_record` tickets, and Wave 3 `auto-fork` tickets will contradict the authoritative spec and fail schema acceptance checks.
- **Smallest Concrete Correction:**
  1. Update the schema count across `SPEC.md:126,141,143` and `ADR-007:55` to **`16` canonical tables + `hivemind_fts`** (or **`17` canonical tables + `hivemind_fts`** if adding a dedicated `decision` table; alternatively, explicitly map `hivemind_record(kind: "decision")` to `retrospective_note` with `category = 'decision'` + `dec_*` ID and define its `--portable` `decisions.jsonl` projection).
  2. Complete the canonical programmatic ID prefix list (`prj_*`, `wu_*`, `run_*`, `ep_*`, `rcpt_*`, `pat_*`, `dec_*`, `retro_*`) consistently in `SPEC.md`, `ADR-007`, and `DECISION-PACKET`.
  3. Add `supersedes_run_id` to `execution_run` in `SPEC.md:147` (or explicitly specify `graph_edge(edge_kind = 'supersedes')` in both `SPEC.md:147` and `ADR-008:77`).
- **Author Disposition / Re-Review:** `resolved` — verified closed in Pass #2 (`93f6771e-5ae8-4414-87bb-4bcb9891e934`).

---

### `SR-E3-02` (`BLOCKING`) — Broken `@opencode/plugin@2.4.4/gui` SDK Signatures (`session.create`, `ctx.tabs.open`) & Impossible `ComposerNote` Auto-Split Sequence

- **Locations:**
  - `.planning/architecture/ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md:62`, `:76`
  - `.planning/SPEC.md:114`, `:115`, `:195`
  - `.planning/wayfinder/DECISION-PACKET-E3-REDESIGN.md:41`
- **Evidence (Verified directly against installed `@opencode/client@2.4.4` and `@opencode/plugin@2.4.4/gui` `.d.ts`):**
  1. `ADR-008:62` prescribes: `server.client.session.create({ directory }) -> ctx.tabs.open({ server, id }, { focus: true }) -> server.client.session.prompt({ sessionID, text })`.
     - In `node_modules/@opencode/client/dist/promise/generated/types.d.ts:4577-4589` (`SessionCreateInput`) and `node_modules/@opencode/client/dist/solid/data.d.ts:78-85`, **neither** `server.client.session.create` nor `server.data.session.create` accepts top-level `directory`; both require **`location: { directory }`**.
     - In `node_modules/@opencode/plugin/dist/gui/host-apis.d.ts:1535-1540`, `ctx.tabs.open` requires **`{ server: server.id, id }`** (`server` is `ServerRef.id: string`, not a `ServerRef` object).
  2. `SPEC.md:115` and `ADR-008:76` prescribe for `[Send in Fresh Linked Session]`: *"captures draft text, creates a fresh tab (`session.create` + `ctx.tabs.open`), attaches a `< 600`-tok Git Continuity Packet (`ComposerNote`), and submits cleanly (or cancels safely without mutating the source session)"*.
     - In `node_modules/@opencode/plugin/dist/gui/host-apis.d.ts:547-671`, `screen.composer.attach(ComposerNote)` attaches only to the **currently routed** session's draft composer and **never submits** (*"Nothing here sends the prompt; the user does, or `send` sends one attached part when the user asks"*, where `composer.send(commentID)` sends *only* that single attached note and *"nothing else from the draft"*).
     - `SessionPromptInput` (`types.d.ts:4658-4699`) has **no `ComposerNote` / `notes` parameter** (only `{ sessionID, text, files?, agents?, skills?, metadata?, delivery?, resume? }`). Calling `screen.composer.attach(ComposerNote)` after `session.create` + `ctx.tabs.open` attaches to the **old** routed `screen` (mutating the source session's draft!) rather than the new tab.
- **Consequence:** Wave 3 GUI tickets (`REQ-E3-10`, `REQ-E3-11`) cannot compile under strict `tsc -p tsconfig.gui.json --noEmit` (`0 any`, `0` casts) or execute the 1-click split flow without corrupting the source session's draft.
- **Smallest Concrete Correction:**
  1. Fix `ADR-008:62` (and `SPEC.md:114,195`) to exact `v2.4.4` signatures: `server.client.session.create({ location: { directory }, model, agent })` (or `server.data.session.create(...)`) -> `ctx.tabs.open({ server: server.id, id }, { focus: true })` -> `server.client.session.prompt({ sessionID: id, text })`.
  2. Separate the SDK-valid `ComposerPill` split actions cleanly in `SPEC.md:115`, `ADR-008:76`, and `DECISION-PACKET:41`:
     - **`[Send in Fresh Linked Session]` (direct submit):** captures `screen.composer.text()`, creates the linked session (`session.create({ location: { directory }, model, agent, metadata })`), focuses its tab (`ctx.tabs.open({ server: server.id, id }, { focus: true })`), delivers the `< 600`-tok Git Continuity Packet via `instructions.entry.put` or structured prompt preamble + captured draft text in `session.prompt({ sessionID: id, text })`, and clears the source composer only after `session.prompt` succeeds (leaving the source draft untouched on cancel/failure).
     - **`[Open Fresh Draft]` (review/cancel before send):** calls `ctx.layout.draft({ server: server.id, directory, prompt })` seeded with the `< 600`-tok Git Continuity Packet + captured draft text.
     - **`[Continue Here + Attach Drift Summary]` (stay in current session):** calls `screen.composer.attach(ComposerNote)` on the current `screen`.
- **Author Disposition / Re-Review:** `resolved` — verified closed in Pass #2 (`93f6771e-5ae8-4414-87bb-4bcb9891e934`).

---

### `SR-E3-03` (`BLOCKING`) — Adaptive Two-Tier SQLite URI Encoding Bug, Unbounded Steward `--gemini-dir` Allowlist & Invalid `PRAGMA data_version` Live Gate

- **Locations:**
  - `.planning/SPEC.md:61`, `:100`, `:130`, `:180-183`, `:229`, `:244`
  - `.planning/architecture/ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md:69-72`
  - `.planning/wayfinder/DECISION-PACKET-E3-REDESIGN.md:86`, `:89`
- **Evidence:**
  1. **Empirical `bun@1.4.5` URI probe failure:** `SPEC.md:181` specifies `new Database(\`file:${encodeURI(dbPath)}?mode=ro&immutable=1\`, { readonly: true })`. Direct execution in `bun@1.4.5` proved `encodeURI()` does not percent-encode `#` or `?` and throws `SQLiteError: unable to open database file` on paths containing `#`, whereas `new Database(\`${pathToFileURL(dbPath).href}?mode=ro&immutable=1\`, { readonly: true })` opens cleanly and creates `0` `-shm` files on a cleanly-closed WAL DB.
  2. **Unbounded Steward `--gemini-dir` read scope (security boundary gap):** `SPEC.md:61,100` and `ADR-007:69-70` authorize reading *"Steward `--gemini-dir`/`--app-data-dir`"*, without naming the canonical directory root — verified in `../hivemind-steward-oc-devin-dev/src/opencode/oauth-integration.ts:186-187,213,230` as `<osDataDir>/hivemind-steward-oc-devin/accounts/<harnessId>/<accountId>/` — and without restricting reads strictly to Antigravity trajectory files (`antigravity-acp/{conversation_summaries.db,conversations/*.{db,meta}}`, `transcript.jsonl`, `scratch/teamwork/`) while explicitly excluding OAuth/credential/auth-state files stored inside Steward account directories.
  3. **Non-falsifiable `PRAGMA data_version` gate (`SPEC.md:229`):** Wave 2's live gate asserts *"0 host DB writes (`PRAGMA data_version` invariant)"* under `ARCHIVE_REAL_DB=1`. In SQLite, `PRAGMA data_version` does **not** increment when the *same* connection writes, **does** increment whenever *external* host processes (running OpenCode/`agy`) write during the smoke drive, and is constant on `immutable=1` connections — yielding both false positives and false negatives.
- **Consequence:** `REQ-E3-05` ships a path-encoding crash bug, leaves the `D3` read allowlist dangerously broad inside OAuth account folders, and defines an unsound Wave 2 live verification gate.
- **Smallest Concrete Correction:**
  1. Replace `file:${encodeURI(dbPath)}?mode=ro&immutable=1` in `SPEC.md:181` (and `DECISION-PACKET:86`) with `` `${pathToFileURL(dbPath).href}?mode=ro&immutable=1` `` (`node:url`).
  2. Explicitly scope Steward isolated account reads in `SPEC.md:100,244` and `ADR-007:69-70` to `<osDataDir>/hivemind-steward-oc-devin/accounts/*/antigravity-acp/{conversation_summaries.db,conversations/*.{db,meta}}` (plus explicit `transcript.jsonl` / `scratch/teamwork/` allowlist), explicitly banning reads of OAuth/token/credential files inside Steward account directories.
  3. Replace `PRAGMA data_version` in `SPEC.md:229` with a sound three-part check: (a) AST enforcement of `{ readonly: true }` across all external SQLite opens in `src/observers/**`, (b) runtime proof on isolated fixture copies that write attempts fail with `SQLITE_READONLY` and file `mtime`/`size` stay unchanged, and (c) `0` new `-shm`/`-wal` sidecars created on cleanly-closed host DBs during `ARCHIVE_REAL_DB=1`.
- **Author Disposition / Re-Review:** `resolved` — verified closed in Pass #2 (`93f6771e-5ae8-4414-87bb-4bcb9891e934`).

---

### `SR-E3-04` (`BLOCKING`) — Unspecified `hivemind` CLI Binary Packaging, `scripts/build.ts` Cutover, OpenTUI File Count (`14` vs `11`), and `test/boundaries.test.ts` Transition (`REQ-E3-10`, `REQ-E3-12`)

- **Locations:**
  - `.planning/SPEC.md:48`, `:60`, `:64`, `:116`, `:135`, `:137`, `:205-207`, `:221-222`, `:228-230`
  - `.planning/architecture/ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md:70`, `:77`
  - `.planning/architecture/ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md:27`, `:64-65`
  - `.planning/wayfinder/DECISION-PACKET-E3-REDESIGN.md:43`
- **Evidence (Verified directly in `package.json`, `scripts/build.ts`, `src/tui/`, and `test/boundaries.test.ts`):**
  1. **Missing `hivemind` binary & `./tui` export cutover:** Every user story (`US-1.1..3.2`) and Wave 1–3 UAT walkthrough (`SPEC.md:228-230`) runs `hivemind init`, `hivemind orient`, `hivemind run`, `hivemind rebuild`, `hivemind ingest-map`, and `hivemind mcp-stdio`. Yet `package.json:10-28` only exposes `"bin": { "hivemind-substrate": "bin/install.mjs" }` (no `"hivemind"` CLI binary), still exports `"./tui": "./tui.tsx"` and `"./rpc": "./src/rpc.ts"`, and lists `"tui.tsx"` in `"files"`. Neither `SPEC.md` nor `ADR-007`/`ADR-008` specifies the `package.json` `bin` / `exports` / `files` migration.
  2. **Broken `scripts/build.ts` reuse assumption:** `SPEC.md:60` claims to *"reuse only working `./gui-experimental` CJS build wiring (`scripts/build.ts`)"* while moving GUI to `src/surfaces/gui/` and deleting `tui.tsx`, `src/tui/*`, and `src/control/*`. In `scripts/build.ts:72-79,129,149`, `build.ts` currently hard-copies `tui.tsx`, `src/rpc.ts`, `src/tui/*`, and `src/control/*` (will crash with `ENOENT` on Wave 3 deletion) and hardcodes entrypoint `src/gui.tsx` plus Babel filter `/[\\/]src[\\/](?:gui\.tsx|gui[\\/].*\.tsx)$/` (will fail to compile `src/surfaces/gui/**`).
  3. **Inaccurate OpenTUI file count & incomplete deletion / `test/boundaries.test.ts` transition:**
     - All 4 docs repeatedly cite **"11-file OpenTUI (`src/tui/*`, `tui.tsx`)"**, whereas `ls -1 src/tui/*.tsx` proves `src/tui/` contains **14 files** (`4,266` LOC) + `tui.tsx` (`549` LOC) = **15 files (`4,815` LOC)** (`inspector-pane.tsx`, `overview-tab.tsx`, `steering-bar.tsx` are already in `src/tui/`).
     - `SPEC.md:207` enumerates only a partial list of retired files, leaving disposition of the remaining legacy `src/{archive,changes,control,governance,gui,honeycomb,kb,opencode,registry,spine,viewports}/` modules implicit relative to the 7-module target DAG (`src/{core,store,git-intel,observers,daemon,cli,surfaces}/`).
     - `test/boundaries.test.ts:1019-1479` hard-asserts exact E2 file lists (`src/spine/*.ts`, `src/tui/cockpit-view.tsx`, `src/governance/readiness.ts`, `src/gui/cockpit-panel.tsx`, `src/daemon/adapters/t3code.ts` having `t3DbOpens > 0`), and `FORBIDDEN_STORE_LITERAL_CHECKS` (`:432-439`) does not currently contain Antigravity patterns (so `ADR-007:70`'s phrasing "allowlist these read-only Antigravity paths" misdescribes the actual AST change needed).
- **Consequence:** Wave 1–3 implementation will break `bun run build` and `test/boundaries.test.ts` and fail `spec-review` Step 3 (real installed `hivemind` CLI user path).
- **Smallest Concrete Correction:**
  1. Add `package.json` (`"bin": { "hivemind": ..., "hivemind-substrate": "bin/install.mjs" }`, retiring `"./tui"` export and `"tui.tsx"` from `files`) and `scripts/build.ts` migration (removing TUI/control copies; updating GUI entrypoint + Solid-DOM Babel filter to `src/surfaces/gui/**` and server entrypoint to `src/surfaces/opencode/`) explicitly to `REQ-E3-10` and `REQ-E3-12`.
  2. Fix the OpenTUI count to **`14` files in `src/tui/` + `tui.tsx` (`15` files / `4,815` LOC)** across `SPEC.md`, `ADR-008`, and `DECISION-PACKET`, and specify complete wave-by-wave retirement/relocation of legacy `src/*` directories into the 7 target modules.
  3. Specify the exact `test/boundaries.test.ts` E3 gate transition: replace E2 file-inventory tests with the 7-module acyclic DAG check, extend the `{ readonly: true }` AST guard across all of `src/observers/**` (including the shared Adaptive Read-Only Opener), update `isGuiFile` to `src/surfaces/gui/**`, and retain all 6 `FORBIDDEN_STORE_LITERAL_CHECKS` regexes.
- **Author Disposition / Re-Review:** `resolved` — verified closed in Pass #2 (`93f6771e-5ae8-4414-87bb-4bcb9891e934`).

---

### `SR-E3-05` (`BLOCKING`) — Underspecified Auto-Split Edge Cases, Single-Instance Daemon Crash Recovery & `D5` Steward Liveness / Early-Return Guards

- **Locations:**
  - `.planning/SPEC.md:165`, `:175`, `:191`, `:197-203`
  - `.planning/architecture/ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md:33`, `:69`, `:71-77`
- **Evidence:**
  1. **Incomplete `Auto-Split` decision table (`SPEC.md:198-203`, `ADR-008:71-75`):**
     - `SPEC.md:203` defines `strong_split` only for *"Any single `WINDOW_FATIGUE` or `STALE_RESUMPTION` with `>= 50%` overlap"*, leaving **multi-signal combinations** (e.g., `STALE_RESUMPTION` + `TOPIC_SWITCH`, or `TOPIC_SWITCH` + `MULTI_SLICE_SPLIT`) ambiguous (`suggest_split` vs `strong_split`).
     - Behavior when `activeModelContextLimit` is unknown (`undefined` or `<= 0`) is unspecified (risking division-by-zero or falling back to banned `200,000`).
  2. **Missing daemon single-instance lock & stale `daemon.json` crash recovery (`SPEC.md:165,175`):** Neither `REQ-E3-01` nor `REQ-E3-08` specifies a single-instance daemon lock (`~/.hivemind/daemon.lock`), stale-PID/port `daemon.json` reclamation after `SIGKILL`/crash, atomic temp-file-and-rename for `~/.hivemind/projects/*/*.md` views, or graceful `SIGTERM`/`SIGINT` WAL `TRUNCATE` checkpoint + `daemon.json` cleanup.
  3. **Steward `D5` liveness hazard & 3rd early return (`SPEC.md:191`, `ADR-008:33,69`):**
     - Direct inspection of `../hivemind-steward-oc-devin-dev/src/opencode/runtime/mcp-bridge-session.ts:40-62` confirms **three** early returns before returning `mcpServers`: `port === undefined` (`:41`), `!isBridgeEnabled(runtime.options.bridge)` (`:42`), AND `!hasSameProviderCustomAgents(...)` (`:58-61`, omitted by `ADR-008:33`).
     - Without a fast PID/liveness check (e.g., `process.kill(pid, 0)` or `< 50 ms` loopback `/health` probe) before appending Substrate's HTTP `McpServerEntry`, a stale `~/.hivemind/daemon.json` left by a crashed daemon would inject an unreachable HTTP MCP endpoint into every Steward ACP `session/new` across all 5 harnesses.
- **Consequence:** Leaves critical crash-recovery, idempotency, and Steward ACP session-startup failure modes undefined prior to ticketing (`principle-make-operations-idempotent`, `spec-review` Step 2).
- **Smallest Concrete Correction:**
  1. Complete the `Auto-Split` decision table in `SPEC.md:198-203` and `ADR-008:71-75`: define `>= 2` concurrent signals -> `strong_split`, and specify that unknown/missing `activeModelContextLimit` skips the token-ratio sub-signal (never substituting `200,000`).
  2. Add single-instance `~/.hivemind/daemon.lock`, stale-PID/port `daemon.json` reclamation on startup (`hivemind init` / `mcp-stdio` / Desktop `[Start Daemon]`), atomic temp-file-and-rename for markdown views, and graceful `SIGTERM`/`SIGINT` WAL checkpoint + `daemon.json` removal to `REQ-E3-01` / `REQ-E3-08`.
  3. Update `SPEC.md:191` and `ADR-008:33,69` so Steward's `D5` helper verifies daemon liveness before attaching Substrate's HTTP `McpServerEntry` and explicitly bypasses all **three** subagent-bridge early returns (`:41`, `:42`, `:58-61` in `mcp-bridge-session.ts`).
- **Author Disposition / Re-Review:** `resolved` — verified closed in Pass #2 (`93f6771e-5ae8-4414-87bb-4bcb9891e934`).

---

## 3. Advisory Findings (`7` — Consolidate in Same Cleanup Pass)

1. **`SR-E3-A1` (`ADVISORY`) — Glossary Term Alignment (`GLOSSARY.md` vs `SPEC.md`/`ADR-007`):**
   - `GLOSSARY.md` passed pure-domain hygiene cleanly (`0` code paths, `0` requirement IDs, `0` CLI flags, `0` retired E1/E2 terms).
   - However, `GLOSSARY.md:39` defines **`Adaptive Read-Only Opener`** while `SPEC.md`, `ADR-007`, and `DECISION-PACKET` use **`Adaptive Two-Tier Opener`** / **`Adaptive Two-Tier Read-Only Opener`**; `RegistryHarnessId` (`SPEC.md:103,130,219`, `ADR-005`, `ADR-007:22`) is omitted from `GLOSSARY.md`; and `CoChangeEdge` (`SPEC.md:95,108,128,171`) could be cross-referenced cleanly under `Temporal Co-Change Coupling`. Align to one canonical spelling across all 5 files.
2. **`SR-E3-A2` (`ADVISORY`) — Quantitative Consistency (`principle-explain-the-number`):**
   - `SPEC.md:71` & `DECISION-PACKET:68` report Spike `S1` `hivemind_orient` output as `~665–824` tok while `SPEC.md:169` & `ADR-007:74` set the ceiling at **`<= 600` tok**. Add a 1-sentence note that `S1` measured untruncated spike output and production `hivemind_orient` enforces priority-ordered `max_tokens = 600` budgeting with `truncated: true`.
   - `SPEC.md:34` & `DECISION-PACKET:30` cite **`418`** Steward `foreignSessionID`s while `SPEC.md:73`, `DECISION-PACKET:88-89`, and `ADR-007:34,85` cite **`403/413` (`97.58%`)**. Explain the 5-row denominator delta explicitly.
3. **`SR-E3-A3` (`ADVISORY`) — `ADR-007` Supersession Precision & `--install-git-hooks` Scope Hygiene:**
   - `ADR-007:15-22` lists `ADR-004` only under **Preserves**, whereas `ADR-007` partially supersedes `ADR-004` `DEC-01`'s native engine stack (`web-tree-sitter`, `@ast-grep/napi`, `sqlite-vec`, `EffectOutbox`, per-repo `.session-archive/`). Record that partial supersession explicitly.
   - `ADR-007:63` mentions `--install-git-hooks`, which never appears in `SPEC.md`. Remove `--install-git-hooks` from `ADR-007:63` (`principle-laziness-protocol`) unless intentionally added to `REQ-E3-02`.
4. **`SR-E3-A4` (`ADVISORY`) — Loopback SSE Bearer Auth & DNS-Rebinding Hardening (`REQ-E3-08`, `REQ-E3-10`):**
   - Standard browser/Electron `EventSource` cannot send custom `Authorization: Bearer <token>` headers. Explicitly specify `fetch`-based SSE streaming (carrying `Authorization: Bearer <token>`, never placing the bearer token in URL query params) for both Wave 3 Desktop GUI and post-MVP Web Hub.
   - Require strict `Host` header validation (`127.0.0.1` / `localhost`) and forbid `Access-Control-Allow-Origin: *` on the loopback HTTP daemon to prevent DNS-rebinding attacks.
5. **`SR-E3-A5` (`ADVISORY`) — Secret Scrubber SHA-256 Digest Exemption (`REQ-E3-04`):**
   - `SPEC.md:157` exempts 40-char Git SHAs from high-entropy redaction (`>= 32` chars, entropy `>= 4.5` bits/char). Also exempt 64-char hex SHA-256 digests (`content_sha256`, `dirty_tree_digest`) in structured receipt/pattern fields so valid checksums are not false-positively redacted in `--portable` JSONL.
6. **`SR-E3-A6` (`ADVISORY`) — Explicit `src/surfaces/opencode/` Custody for Cache-Safe Hop-0 Primitives:**
   - `SPEC.md:207` deletes `src/viewports/context-hook.ts` while `US-3.3` (`SPEC.md:109`) retains `STEWARD_OWNED_PROVIDERS`, `shouldYieldCompaction`, and `ctx.session.instructions.entry.put`. Note explicitly in `REQ-E3-08`/`REQ-E3-12` that `src/surfaces/opencode/` owns those thin helpers with zero `context` hook mutation. *(Also note that in Wave 0, `src/viewports/context-hook.ts:494` still defaults `allowAutoArm ?? true` locally while `src/opencode/lifecycle-hooks.ts:374` sets `false` by default for the live plugin, matching the citation.)*
7. **`SR-E3-A7` (`ADVISORY`) — Post-Approval Governance Docs Sync Before `/to-tickets`:**
   - Once `SPEC-E3-01` passes re-review and `ADR-007`/`ADR-008` advance to `accepted`, update `docs/agents/domain.md`, `docs/agents/artifacts.md` (adding `E3` phase slugs and ticket prefixes), `AGENTS.md`, `.planning/ROADMAP.md`, `.planning/STATE.md`, and `.planning/decisions.tsv` before invoking `/to-tickets`.

---

## 4. Checks Executed (Read-Only Evidence)

| Command / Probe | Exit Code | Key Observed Result |
|---|---|---|
| `git rev-parse --short archive/e2-baseline` | `0` | `e00d212` (matches `SPEC.md` & `DECISION-PACKET`) |
| `bun test test/valve.test.ts` | `0` | `21 pass, 0 fail, 462 expect()` (matches Wave 0 claim) |
| `bun test test/boundaries.test.ts` | `0` | `33 pass, 0 fail, 267 expect()` (matches Wave 0 claim) |
| `bun run typecheck` (`tsc --noEmit`) | `0` | `0` errors (matches Wave 0 claim) |
| `wc -l src/tui/*.tsx tui.tsx` & `find src packages ...` | `0` | `14` files in `src/tui/` (`4,266` LOC) + `tui.tsx` (`549` LOC) = `15` files (`4,815` LOC); `109` active files across `src/` + `packages/` |
| `bun -e` SQLite URI `#` encoding & cleanly-closed `-shm` probe | `0` | `file:${encodeURI("...test#1.db")}?mode=ro&immutable=1` threw `SQLiteError: unable to open database file`; `${pathToFileURL(dbPath).href}?mode=ro&immutable=1` with `{ readonly: true }` succeeded with `0` `-shm` files created |
| Direct inspection of `@opencode/{plugin,client}@2.4.4` `.d.ts` | N/A | Verified `SessionCreateInput.location: { directory }`, `Tabs.open({ server: string, id })`, `ComposerNote` non-submitting semantics, `SessionPromptInput` fields, `ComposerModel.modelID` vs `ModelRef.id`, sync `Plugin.Setup` |
| Direct read-only inspection of `../hivemind-steward-oc-devin-dev/src/opencode/{runtime/mcp-bridge-session,oauth-integration}.ts` | N/A | Confirmed 3 early returns (`:41`, `:42`, `:58-61`), `sessionAcceptsHttpMcp`, and Steward isolated account root `<osDataDir>/hivemind-steward-oc-devin/accounts/<harnessId>/<accountId>/` |

---

## 5. Pass #1 Next Input Required (Completed) -> Pass #2 Ready Gate

All Pass #1 remediations (**`SR-E3-01`..`SR-E3-05`** and **`SR-E3-A1`..`SR-E3-A6`**) were applied by `planner` and independently verified closed in Pass #2 (`PASS`). The specification package (`SPEC-E3-01`, `ADR-007`, `ADR-008`, `DECISION-PACKET-E3-REDESIGN`, `GLOSSARY.md`) is now ready for **owner ADR disposition** (`ADR-007`/`ADR-008`: `proposed` -> `accepted`; `SPEC-E3-01`: `draft_pending_spec_review` -> `approved`), followed by the `SR-E3-A7` governance docs sync and `/to-tickets`.
