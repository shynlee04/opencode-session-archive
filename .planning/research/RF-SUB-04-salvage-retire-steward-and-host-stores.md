---
id: RF-SUB-04
title: "hivemind-substrate Current-State Audit, Salvage/Refactor/Retire Matrix, Sibling Steward Seams, and Host Store Findings"
status: complete
date: 2026-12-04
owner: W1-A
scope: research-only
---

# RF-SUB-04: Salvage / Refactor / Retire Audit, Steward Seams & Host Store Findings

Primary-source empirical audit across `hivemind-substrate`, sibling `../hivemind-steward-oc-devin-dev`, installed `@opencode/*` & `@opentui/*` packages, cached reference repositories (`~/.local/share/opencode/repos/**`), and read-only host SQLite stores (`~/.local/share/opencode/opencode.db` and `~/.t3/userdata/statev2.sqlite`).

---

## 1. `hivemind-substrate` Current-State Audit & Salvage / Refactor / Retire Matrix

### 1.1 Codebase Footprint & Layer-2 Governance Drift

Across `index.ts`, `tui.tsx`, and `src/**`, `hivemind-substrate` currently contains **24,420 LOC** across **34 TypeScript/TSX source files** (`wc -l`):

- **9 files violate the `< 1,000` LOC deep-module ceiling** (`AGENTS.md` / HQ §6): `src/viewports/continuity.ts` (2,267), `src/archive/valve.ts` (1,955), `src/honeycomb/ast-skeleton.ts` (1,915), `src/viewports/semantic-digest.ts` (1,861), `src/plugin.ts` (1,754), `src/archive/normalize.ts` (1,464), `src/archive/index-db.ts` (1,299), `src/changes/model.ts` (1,254), and `src/cli.ts` (1,230).
- **Active target/runtime drift:** `package.json:65-73` pins `@opencode/plugin@2.0.32`, `@opencode/theme@2.0.32`, `@opentui/core@0.5.17`, and `@opentui/solid@0.5.17` (with transitive `@opencode/client@2.0.32` and `@opencode/schema@2.0.32` in `node_modules/@opencode/`). `opencode.json:3-24` loads both local build `.local-builds/d98f0f41b72286c8d730d99b7a241b05c96d5d497bdc5e9859dd7e12a4a4dc84` (`opencode.json:5`) and sibling `../hivemind-steward-oc-devin-dev/.local-builds/2fa9ffd8f4134570452b349c46320b68ff705ea647fbfe4f54164497b58dcab1` (`opencode.json:8`).
- **Layer-2 skeleton drift:** `.planning/STATE.md:1-27` and `.planning/ROADMAP.md:1-21` are plain Markdown without YAML frontmatter, `STRUCTURE.md` and `GLOSSARY-MAP.md` do not exist yet, and `docs/agents/*` (`artifacts.md:1-33`, `domain.md:1-32`, `issue-tracker.md:1-22`, `triage-labels.md:1-15`) precedes the `setup-project-workflow` 5-file convention (missing `docs/agents/harness-and-agents.md`).

### 1.2 Reconciliation of Oct 19–20 Audits vs Current Implementation (including Oct 20–21 `src/changes/`)

| Audit / Defect Claim | Historical Source | Current State on Disk (`verified current` vs `superseded`) |
|---|---|---|
| `src/changes/` did not exist at Oct 19–20 audits | `(historical 2026-10-19 audit: .planning/research/RF-SUB-01..03, .planning/architecture/FEATURE-MAP.md)` | **Superseded by `61f0626`, `0d628b7`, `11e0976`, `3ebac8f`:** 5 new modules (`src/changes/model.ts` 1,254 LOC, `host-ledger.ts` 864, `git.ts` 740, `store.ts` 287, `trace.ts` 215 = 3,360 LOC) implement a live, read-only change-set & actor trace (`HEAD`-seeded edit hash-chains, worktree reconciliation, verification `evidence`, subagent `actors`) wired into `substrate.viewport({ action: "trace" })` and `idle` signal injection. |
| `resolve` ignores `maxTokens` and always dumps up to 200 lines | `(historical 2026-10-19/20 audit: RF-SUB-03, FEATURE-MAP.md)` | **Partially superseded by `src/plugin.ts:908,942-948,961-964` (`executeViewport`):** `plugin.ts` now honors `maxTokens` (`baseText.slice(0, Math.max(80, Math.floor(maxTokens * 4)))`) and adds `query`/`q` regex+context filtering (`src/plugin.ts:909-940`). **Still current in `src/archive/valve.ts:881-909`:** `WorkingSetValve.resolveBlob` accepts only `{ startLine?, endLine? }`, and `resolve` uses `skipFooter: input?.format === undefined` (`src/plugin.ts:955,971`). |
| Unknown `viewport` `action` silently falls back to `status` | `(historical 2026-10-19 audit: RF-SUB-03)` | **Verified current:** `src/plugin.ts:1299-1315` (`executeViewport`) still falls through (`// Default: status / overview / latest / session`) to `querySubstrateContinuity(db, { action: action as "status", ... })`; `:897` defaults missing `action` to `"status"`. `src/cli.ts:1136-1137` still silently ignores unknown flags. |
| Every read-only `viewport` call implicitly runs `persist()` + `materializeSemanticDigests()` | `(historical 2026-10-19 audit: RF-SUB-03, FEATURE-MAP.md)` | **Verified current for 10/12 actions; bypassed only by `resolve` and `trace`:** `src/plugin.ts:984-1043` (`trace`) explicitly documents `// Read-only live path: real git + the host ledger, never a full archive sync.` (`:985`), and `resolve` skips sync (`:899-983`). Every other action (`compaction`, `repomap`, `skeleton`, `slice`, `coupled`, `brief`, `search`, `timeline`, `provenance`, `status`) still calls `ensureSyncedDb(...)` (`src/plugin.ts:393-448,1047`), triggering full `persist()` + `DELETE FROM session_semantic_digest / intent_pivot / substrate_fts` + full rebuild (`src/viewports/semantic-digest.ts:996-1163`). `src/cli.ts:258,1151` opens `new Database(effectiveDbPath)` read-write on read paths. |
| Dual/unscoped `context` hook mutates all providers; `KEEP_RESULT` exempts delegations; `65%` auto-prune sets `persistBlobsToDisk: false` | `(historical 2026-10-19/20 audit: RF-SUB-03, REPORT-native-vs-substrate.md)` | **Verified current:** `src/plugin.ts:1324-1338` registers an unscoped `ctx.session.hook("context", ...)` calling `valve.applyContextHookInMemory(event)` (mutating `event.messages` in place at `src/archive/valve.ts:1540-1611` and unshifting `WorkingMemoryManifest` into `event.system` at `:1520-1535`), plus unshifting `pendingSignals.get(hookSession).text` (`src/plugin.ts:1335`). `src/archive/valve.ts:21` keeps `KEEP_RESULT = new Set(["subagent", "task", "delegate-devin", "hivemind-delegate"])`, and `:1464,1482` still calls `this.armValve({ ..., persistBlobsToDisk: false })`. |
| FTS5 corpus omits `delegation_turn.response_blob` & prose; `decision` uses 2 hardcoded bug strings; child→root collapse; dead `LIKE` search | `(historical 2026-10-19/20 audit: RF-SUB-03, WF-SUB-10)` | **Verified current:** `src/viewports/semantic-digest.ts:689-702` retains the two historical bug-string regexes as "decision" extractors; `:1081-1159` indexes only `intent_pivot`, `decision`, `delegation` descriptions, `headline`, `touched_file`; `:1323-1329` orders `delegationsStmt` by `t_created DESC LIMIT ?`. `src/viewports/continuity.ts` (`resolveDefaultSessionId` and `:2100-2117` dead `LIKE` branch) remains unchanged. |

### 1.3 Module-by-Module Salvage / Refactor / Retire Matrix

| Module (`LOC`) | Verdict | Key Symbols & Line Citations | Rationale & Disposition |
|---|---|---|---|
| `index.ts` (`11`) | **Salvage** | `index.ts:1-11` (`plugin`, `substrate`) | Clean default export wrapper around `src/plugin.ts` plus `package.json` entry alignment. |
| `src/plugin.ts` (`1,754`) | **Refactor (Split)** | `setup` (`:356-1754`), `ensureSyncedDb` (`:393-448`), `executeViewport` (`:892-1315`), `ctx.session.hook("context")` (`:1324-1338`), `idle` subscriber (`:1510-1595`) | Oversized god module (`1,754 > 1,000` LOC). Remove `ensureSyncedDb` from read paths, reject unknown `action` loudly (no silent `status` fallback), split into tool router, read-only query dispatcher, background incremental indexer, and provider-safe `context` hook. |
| `src/changes/model.ts` (`1,254`) | **Refactor (Split)** | `buildChange` (`:748`), `LedgerEntry`, `EvidenceState`, `Actor`, `fullHash` | Highest-value core logic in repo (live attribution + hash-chain), but 1,254 LOC exceeds deep-module limit. Split domain types, hash-chain attribution solver, and evidence classifier into `< 600` LOC cohesive modules. |
| `src/changes/git.ts` (`740`) | **Salvage** | `readGitSnapshot` (`:525`), linked worktree resolution, `HEAD`-blob reads | Project-agnostic git diff, committed slice inspection, and linked-worktree handling (`11e0976`). Clean seam. |
| `src/changes/host-ledger.ts` (`864`) | **Refactor (Schema Update)** | `HostSession`, `HostLedger`, `readHostLedger` (`:1-864`) | **Critical OpenCode v2.4.x fix needed:** reads only `session_message.data.content`, which is `[]` for all 516 sessions / 87,220 parts stored in `session_part` (see §4.1). Must merge `session_part` rows ordered by `ordinal` and support `workspace`/`worktree` tables. |
| `src/changes/store.ts` (`287`) | **Salvage** | `persistTrace` (`:53`), `readStoredTrace` (`:139`) | Clean JSON artifact persistence for `trace` snapshots. |
| `src/changes/trace.ts` (`215`) | **Salvage** | `buildTrace` (`:88`), `renderTraceLeaf` (`:173`), `renderTracePackage` (`:186`) | Clean 2-call progressive disclosure (`signal` -> `package` -> `leaf`) within token budget. |
| `src/archive/source.ts` (`374`) | **Refactor** | `sqliteSource`, required-column check (`:25-56`) | Read-only `bun:sqlite` loader throws loudly on missing columns (`session-archive: host schema drift`), but ignores `session_part`, `session_inbox`, `instruction_*`, `blob*`, `worktree`, `workspace`, and 12 new `session_v2` columns. |
| `src/archive/index.ts` (`964`) | **Refactor** | `persist()` | Sound watermark gating `(session_id, max_seq, source_updated_at)`, but must stop running synchronously on viewport reads and switch to single-writer background/on-idle incremental updates. |
| `src/archive/index-db.ts` (`1,299`) | **Refactor (Split + Prune)** | `index.sqlite` DDL & watermark sync | Exceeds 1,000 LOC. Drop dead/0-row tables (`milestone`, `snapshot_artifact`, `spill_artifact` per `(historical 2026-10-19 audit: FEATURE-MAP.md)` — verify if any writer ever populates) and extract schema migrations from query helpers. |
| `src/archive/normalize.ts` (`1,464`) | **Refactor (Split + `session_part`)** | `normalizeMessage` (`:718`), delegation/milestone extraction | Must read `session_part` joined by `(session_id, message_id, ordinal)` because `v2.4.x` writes `session_message.data.content = []` (`opencode.db` §4.1). Split parser vs blob/spill sinking (`< 600` LOC). |
| `src/archive/layout.ts` (`17`) | **Salvage** | Archive path & lane classifier | Tiny, clear invariant keeping `.session-archive/` out of `.opencode/`. |
| `src/archive/primitives.ts` (`439`) | **Salvage** | `parseReadToolOutput`, `sha256Hex`, `normalizeRepoPath`, `estimateTokens` (`:1-80`) | Clean shared pure primitives used across `archive/`, `changes/`, and `viewports/`. |
| `src/archive/snapshots.ts` (`181`) | **Refactor / Retire Eval** | Shadow git tree walker | `snapshot_artifact` had 0 rows historically `(historical 2026-10-19 audit: FEATURE-MAP.md)`; evaluate merging shadow-tree diffs directly into `src/changes/git.ts` vs retaining only for historical replay. |
| `src/archive/spills.ts` (`119`) | **Refactor / Align with `blob_ref`** | External `tool-output`/`shell` spill ingester | Keep disk spill ingestion for legacy sessions, add read-only adapter for OpenCode's native `blob` / `blob_ref` / `blob_v2` tables (`§3.2`, `§4.1`). |
| `src/archive/types.ts` (`545`) | **Salvage** | Archive record & index types | Cohesive type definitions; trim unused legacy fields during schema cleanup. |
| `src/archive/valve.ts` (`1,955`) | **Refactor (Split + Fix)** | `KEEP_RESULT` (`:21`), `WorkingSetValve.resolveBlob` (`:881-909`), `armValve` (`:1464,1482`), `applyContextHookInMemory` (`:1520-1611`) | Largest/highest-risk file after `continuity.ts`. Fix `KEEP_RESULT` exemption, fix `persistBlobsToDisk: false`, respect `maxTokens` inside `resolveBlob`, avoid breaking Anthropic prompt-cache stability on non-overflow turns, and guard provider-specific `context` hooks (see §2.3). |
| `src/spine/index.ts` (`35`) | **Salvage** | Thin re-export barrel | Keep or fold into cohesive barrel once `archive/` splits. |
| `src/honeycomb/index.ts` (`4`), `ast-skeleton.ts` (`1,915`), `cochange.ts` (`973`), `pagerank.ts` (`913`) | **Refactor (Split `ast-skeleton`)** | Structural AST skeleton, co-change matrix, PageRank repo map | Valuable unique capability (codebase structural graph not provided by OpenCode or Steward), but `ast-skeleton.ts` (1,915 LOC) must split by language/parser and `cochange`/`pagerank` should move to lazy worker/on-demand indexing rather than blocking read viewports. |
| `src/viewports/index.ts` (`88`) | **Salvage** | Viewport barrel (`:1-88`) | Clean public barrel. |
| `src/viewports/brief.ts` (`558`) | **Salvage** | `buildImplementorViewportBrief` | Focused bounded brief assembly. |
| `src/viewports/semantic-digest.ts` (`1,861`) | **Refactor / Replace Search** | `materializeSemanticDigests` (`:996-1163`), decision regexes (`:689-702`), `delegationsStmt` (`:1323-1329`) | **Retire** hardcoded bug-string "decision" regexes and full `DELETE`-and-rebuild on every read; **align/defer** generic message FTS to OpenCode `v2.4.2` `SessionSearchIndex` (`§3.2`) or restrict Substrate FTS5 to trajectory/delegation turns/artifacts with incremental trigger/watermark updates and real `delegation_turn.response_blob` indexing. |
| `src/viewports/continuity.ts` (`2,267`) | **Refactor (Split + Fix)** | `querySubstrateContinuity`, `resolveDefaultSessionId`, dead `LIKE` search (`:2100-2117`), `applyCompactionContinuityHook` | 2,267 LOC monolith. Delete dead `LIKE` branch, fix child→root collapse for non-root calls, separate compaction-continuity builder (`< 500` LOC) from status/provenance/timeline queries (`< 500` LOC). |
| `src/rpc.ts` (`195`) | **Salvage** | Portable `Rpc.portable(...)` schema/handlers | Clean RPC contract for TUI/CLI; needs explicit error responses instead of `status` fallback. |
| `src/cli.ts` (`1,230`) | **Refactor** | `new Database(effectiveDbPath)` (`:258,1151`), arg parser (`:1136-1137`) | Enforce `{ readonly: true }` for query subcommands, fail loudly on unknown flags, split rendering helpers (`< 600` LOC). |
| `tui.tsx` (`373`) & `src/tui/{panel,view,sidebar,status,commands}.tsx` (`121-637`) | **Refactor (Upgrade to `@opencode/plugin@2.4.2` / `@opentui@0.9.x` or Slim)** | `tui.tsx:1-373`, `src/tui/panel.tsx` (`392`), `view.tsx` (`637`), `sidebar.tsx` (`216`), `status.tsx` (`121`), `commands.tsx` (`160`) | Clean TUI plugin using `ctx.slot.register` / `ctx.ui` / `ctx.storage` (`@opencode/plugin/tui`). Must validate compatibility against `@opencode/plugin@2.4.2` & `@opentui/solid@0.9.x` (`§3.1`, `§3.3`); keep TUI presentation thin over `src/rpc.ts`. |
| `scripts/build.ts` (`73`) | **Salvage** | Bundle builder (`dist/session-archive.ts`) | Small clean bundler; extend only if `./gui-experimental` or multi-entry plugin packaging is adopted. |
| Stale `.opencode/plugins/*.ts` doc refs | **Retire (Doc Cleanup)** | `AGENTS.md` architecture table (`scripts/build.ts:63-70` already deletes legacy `.opencode/plugins/{session-archive.ts,hivemind-substrate}`) | `.opencode/plugins/` is already empty on disk (`ls -la .opencode/plugins/` = 0 entries); retire the stale `AGENTS.md` entries referencing `.opencode/plugins/{context-prune,compaction-continuity}.ts` as prototypes under unification. |

---

## 2. `hivemind-steward-oc-devin-dev` Architecture, Layer-2 Exemplars & Integration Seams

### 2.1 Steward Architecture & Phase 4 De-Bloat Trajectory

- **Canonical ACP v2 Preview spine (`../hivemind-steward-oc-devin-dev/STRUCTURE.md:1-273`, `.planning/SPEC.md:1-360`):** Pure Promise/async runtime with **zero runtime `effect`** (`REQ-HM-20`) and a **6-line no-op `tui.tsx`** (`../hivemind-steward-oc-devin-dev/tui.tsx:1-6`, `REQ-HM-10`). Protocol logic is isolated in `src/protocol/` (`canonical.ts` 499 LOC, `negotiate.ts` 462, `v1-translator.ts` 493, `v2-transport.ts` 486 — pure ACP v1↔v2 normalization) and `src/core/` (`harness-contract.ts` 43, `native-binding.ts` 533, `discovery.ts` 924, `catalog-evidence.ts` 916, `permission-policy.ts` 489).
- **Phase 3 LOC-cap fragmentation -> Phase 4 De-Bloat:** `../hivemind-steward-oc-devin-dev/test/phase3-boundaries.test.ts:64,170` enforced `< 500` LOC per Phase 3 file, producing micro-file scatter (`36,847` active `src/` LOC across 145 files per `../hivemind-steward-oc-devin-dev/.planning/research/2026-12-03-t3code-antigravity-acp-comparison.md:89-135`). Its Part C recommendations target consolidating to `≤ 42` files / `≤ 15,500` LOC, replacing spawned fake-ACP subprocess tests with an in-process Web Streams transport (`455.75s -> ≤ 10s`), unifying `HarnessFlavor` (`≤ 100` LOC per harness), evaluating ACP `terminal/*` containment for Devin, and SPEC-gated deletion of `hivemind-bridge` (`1,563` LOC, already `bridge: false` in live `opencode.json`) and `legacy/`.
- **Host admission & option hygiene exemplars:**
  - `../hivemind-steward-oc-devin-dev/src/opencode/host-capabilities.ts:35-64` (`createHostCapabilities`) refuses startup explicitly if `ctx.permission.assert` is missing (`{ kind: "refused", missingContract: "permission.assert" }`), cleanly wraps `workspaceGuard`, and returns typed `EndpointCapability`.
  - `../hivemind-steward-oc-devin-dev/src/project-options.ts:25-100` (`parseSetupOptions`) validates plugin options strictly, failing loudly on retired keys (`delegate_model`, `delegate_thinking`, `delegate_approve`, `harness_rank`) and conflicting `bin` overrides.

### 2.2 Layer-2 Artifact & YAML Frontmatter Exemplars (`setup-project-workflow`)

- **Workflow skill & template:** `/Users/MAC/Documents/coding-projects/.agents/skills/setup-project-workflow/SKILL.md:1-124` and `templates/artifacts.md:1-30` require root `PROJECT.md`, `ROADMAP.md`, `STATE.md`, `GLOSSARY-MAP.md`, `STRUCTURE.md`, `AGENTS.md`, and 5 `docs/agents/{issue-tracker,triage-labels,domain,artifacts,harness-and-agents}.md` files, plus `.agents/{rules,skills}.json` Antigravity discovery bridges.
- **Steward exemplars to mirror in `hivemind-substrate`:**
  - `../hivemind-steward-oc-devin-dev/STATE.md:1-24`, `STRUCTURE.md:1-273`, `GLOSSARY-MAP.md:1-35`.
  - `../hivemind-steward-oc-devin-dev/.planning/SPEC.md:1-360` (authoritative single living spec with strict YAML frontmatter: `id`, `title`, `status`, `milestone`/`phase`, `requirements`, `dependencies`, `updated` + `REQ-HM-*` table + acceptance criteria).
  - `../hivemind-steward-oc-devin-dev/.planning/phases/acp-v2-canonical-core/tickets/ACP-V2-06.md:1-162` (ticket YAML frontmatter: `id`, `phase`, `status`, `dependencies`, `github_issue`, `write_lease`, `proves`, `requirements`).
  - `../hivemind-steward-oc-devin-dev/docs/agents/{artifacts,domain,harness-and-agents,issue-tracker,triage-labels}.md`.

### 2.3 Integration Seams & Dual-Plugin Hook Collisions

| Seam | Substrate Behavior | Steward Behavior | Collision / Consolidation Opportunity |
|---|---|---|---|
| **Plugin loading (`opencode.json`)** | `hivemind-substrate/opencode.json:3-24` loads BOTH Substrate (`d98f0f41b72286c8d730d99b7a241b05c96d5d497bdc5e9859dd7e12a4a4dc84`) and Steward (`2fa9ffd8f4134570452b349c46320b68ff705ea647fbfe4f54164497b58dcab1`). | `../hivemind-steward-oc-devin-dev/opencode.json:6-8` explicitly **opts OUT** of Substrate (`"-/Users/MAC/Documents/coding-projects/hivemind-substrate/.local-builds/d98f0f41b72286c8d730d99b7a241b05c96d5d497bdc5e9859dd7e12a4a4dc84"`). | Joint verification cannot run from Steward's repo until the `context` hook collision and read-path DB mutation are resolved. |
| **`ctx.session.hook("context", ...)`** | `src/plugin.ts:1324-1338` registers an **unscoped** hook that mutates `event.messages` in place (`src/archive/valve.ts:1540-1611`), unshifts `WorkingMemoryManifest` into `event.system` (`:1520-1535`), and unshifts `[substrate] dirty|commit ...` (`src/plugin.ts:1335`). | Registers **two** hooks: (a) provider-scoped `{ providerID: profile.provider }` (`../hivemind-steward-oc-devin-dev/src/delegation/native-registration.ts:369-443`) computing `NATIVE_CONSUMED_KEY` provenance hashes over `event.messages` & `event.system` (`:390-420`); (b) **unscoped** `context|compaction|generate` sanitizer (`../hivemind-steward-oc-devin-dev/src/delegation/context-replay.ts:79,84-95`) stripping cross-provider `providerExecuted` observation pairs. | **Severe collision:** When Substrate mutates `event.messages` / unshifts `event.system` on `devin-native` or `antigravity-native` sessions before Steward's scoped hook runs, it alters `joinedText` / `modeledWireText` / `baseline` and can break `NATIVE_CONSUMED_KEY` consumption proofs or trigger re-delivery loops, and invalidates Anthropic/provider prompt-cache prefixes on non-overflow turns. Substrate must scope/skip native-delegation providers (or filter by `ctx.session.get` / provider) unless explicitly opted in, and never mutate `event.messages` opportunistically below threshold. |
| **`ctx.session.hook("compaction", ...)`** | `src/plugin.ts:1353-1364` injects continuation summary into `event.system`/`event.prompt`. | `../hivemind-steward-oc-devin-dev/src/delegation/native-registration.ts:444-534` sets `event.result` to skip the host model call for foreign harnesses. | Distinct fields (`system`/`prompt` vs `result`), EXCEPT if Substrate does heavy `ensureSyncedDb` inside compaction or ignores `event.result !== undefined`. Skip Substrate compaction augmentation when `event.result` is already populated. |
| **Delegation bindings & `kv` store** | `src/archive/source.ts`, `normalize.ts`, and `src/changes/host-ledger.ts` parse `kv` keys (`bindings/*`, `delegate-mode/*`, `root-bindings/*`). | Writes `plugin:<id>:bindings/<child>`, `delegate-mode/...`, `root-bindings/...` (`5,799` of `5,905` `kv` rows in `opencode.db`, §4.1). | Read-only shared contract; formalize typed schema against Steward's `src/core/native-binding.ts` rather than ad-hoc string heuristics. |
| **UI surfaces (`tui.tsx` & GUI)** | `tui.tsx:1-373` + `src/tui/*` (`1,526` LOC) registers sidebar/panel/commands. | `../hivemind-steward-oc-devin-dev/tui.tsx:1-6` is a no-op; `../hivemind-steward-oc-devin-dev/.planning/SPEC.md` (`REQ-HM-10` `:183-184`, `REQ-HM-21` `:272-274`, Prohibitions `:339-341`) **explicitly forbids** any Settings page, Settings RPC, or custom session UI (quarantined in `legacy/`; 0 active `SettingsPage` / `@opencode/plugin/gui` uses in `src/`). | Steward exposes no active TUI/GUI surface. Keep **Substrate** owning TUI inspection (`tui.tsx`), and keep any future settings/control-plane UI either in Substrate or contingent on an explicit Steward `SPEC.md` amendment, communicating over `opencode.db` / RPC without duplicating host session UI. |

---

## 3. Installed Packages & Local Reference Checkouts

### 3.1 Installed `node_modules/@opencode/*` & `@opentui/*` (`2.0.32` vs `2.4.2`)

Verified directly against `hivemind-substrate/node_modules/**` vs `../hivemind-steward-oc-devin-dev/node_modules/**`:

| Package | `hivemind-substrate` | `hivemind-steward-oc-devin-dev` | Concrete API / Export Delta |
|---|---|---|---|
| `@opencode/plugin` | `2.0.32` | `2.4.2` | `2.4.2` exports desktop plugin surfaces **`./gui`, `./gui/main`, `./gui/file`, `./gui/review`, `./gui/browser`, `./gui/vite`** while explicitly blocking **`./gui/host`, `./gui/builtin`, `./gui/updater`, `./gui/*`** via `null` (`../hivemind-steward-oc-devin-dev/node_modules/@opencode/plugin/package.json:36-63`); `promise/artifact.d.ts` is also added and `promise/types.d.ts` removed. |
| `@opencode/plugin/promise/tool` | `2.0.32` | `2.4.2` | `ToolHooks` adds `readonly info?: Info` and `readonly codemode: boolean` on `execute.before` / `execute.after`; `ToolContext` drops `cancel` and adds cooperative-stop `readonly signal: AbortSignal` docstring (`../hivemind-steward-oc-devin-dev/node_modules/@opencode/plugin/dist/promise/tool.d.ts:6-49`). |
| `@opencode/plugin/promise/session` | `2.0.32` | `2.4.2` | Adds `SessionRequestMessage` (`metadata`), `SessionModelResolve`, `SessionCompactionResult.native?: SessionMessage.Native` (`session.d.ts:23-77`), `SessionIdle` / `SessionIdleBackground`, and `ExperimentalSessionApi`. |
| `@opencode/plugin/tui/context` | `2.0.32` | `2.4.2` | `Data` adds `readonly job: { list(sessionID: string): JobInfo[] }` (`../hivemind-steward-oc-devin-dev/node_modules/@opencode/plugin/dist/tui/context.d.ts:80-87`). |
| `@opencode/client` & `@opencode/schema` | `2.0.32` | `2.4.2` | `@opencode/client@2.4.2` adds `./mcp`; `@opencode/schema@2.4.2` adds `artifact.ts`, `automation.ts`, `instruction*.ts`, `session-inbox.ts`, `worktree.ts`, `workspace.ts`. |
| `@opentui/core` & `@opentui/solid` | `0.5.17` | `0.9.9` | `0.5.17` -> `0.9.9` is an **18-minor-version jump** (upstream `opentui@main` is already at `0.9.13`). |

### 3.2 `anomalyco/opencode@v2` (`v2.0.25`, `v2.4.2`, `@v2` HEAD `4617210822`)

Verified in `~/.local/share/opencode/repos/github.com/anomalyco/opencode@v2` (note: `v2.4.4` `5b84793fac` is not fetched locally; `anomalyco/opencode` `HEAD` is `4397ee44d0` with `v2.0.32`..`v2.2.7`):

- **Plugin Promise API & GUI/TUI:** `opencode@4617210822:packages/plugin/src/promise/plugin.ts:26-65` exposes `Context` domains including `artifact`, `integration`, `permission`, `reference`, `rpc`, `session`, `storage`, `worktree`. `opencode@v2.4.2:packages/plugin/src/gui/{index.ts,plugin.ts,host-apis.ts,registries.ts}` introduces desktop `Plugin.define({ setup, main })` with `SettingsPage`, `Panel`, `ComposerPill`, `CodeBlockAction`, `Workspaces`, `Files`, `SessionScreen`. `opencode@v2.4.2:packages/sdk/src/promise.ts:1-75` + `contracts.ts:1-26` expose `PromiseSdk` embedded hosts + typed schema contracts (`Worktree`, `Workspace`, `SessionInbox`). Note `services/www` was replaced by `services/site` between `v2.0.25` and `v2.4.2`.
- **Native OpenCode `SessionSearchIndex` & `SessionBlob` (`v2.4.2`):**
  - `opencode@v2.4.2:packages/core/src/session/search-index.ts:1-90` implements a **built-in SQLite FTS5 `session_search` / `session_search_source` index** maintained by SQLite triggers over session titles and `user | assistant | compaction` messages (`MaxText = 64 KiB`), with `compact` (`contentless_delete`, SQLite 3.43+) or `text` fallback.
  - `opencode@v2.4.2:packages/core/src/session/blob.ts:1-90` & `sql.ts` store binary/media refs (`media:<sha256>`) in `blob` + `blob_ref` (`opencode@v2.4.2:packages/core/src/database/migration/20261025123711_blob.ts:1-36`).
  - `opencode@v2.4.2:packages/core/src/database/migration/20261029002625_session_part.ts:1-28` creates **`session_part(message_id, session_id, ordinal, type, call_id, time_created, time_updated, data)`** — moving message parts out of `session_message.data`!
  - `opencode@v2.4.2:packages/core/src/database/migration/20260808023530_workspace_domain.ts:1-21` & `20260812213948_worktree.ts:1-34` formalize `workspace` and `worktree` tables; `compaction-subagents.ts:1-60` snapshots running + up to 10 idle direct subagents natively on compaction.

### 3.3 `anomalyco/opentui@main` (`81983f305f`)

- `opentui@81983f305f:packages/core/package.json` & `packages/solid/package.json` are at **`0.9.13`** (`v0.9.12` commit `00c3a44`, `v0.9.9` commit `c93d6f5`).
- Key advances over Substrate's `0.5.17`: hierarchical **slot tree** (`core`, `solid`, `react` commit `91b1d4e`), `Fragment` container (`4cd002e`), `boxSizing` & percentage `flexBasis` (`e410b8b`), Kitty file image transport & crop (`eb05d42`, `349dad2`), Markdown quote/list rendering parity (`c66d65f`, `e45f43f`), and dropping `babel-plugin-module-resolver` in `@opentui/solid` (`2738bc4`). Substrate's `tui.tsx` & `src/tui/*` must align to `0.9.x` alongside `@opencode/plugin@2.4.x`.

### 3.4 `pingdotgg/t3code@main` (`7b7ca65f9a`)

- **Clean ownership & Trajectory Control Plane (`t3code@7b7ca65f9a:docs/internals/01_architecture.md:1-74`, `03_providers.md:1-111`, `00_glossary.md:1-42`):**
  - **Command -> Event -> Projection + EffectOutbox in 1 SQLite transaction:** `Orchestrator` decides events purely without I/O; `EventSink` commits events, read-model projections, command receipts (idempotency), and outbox effects atomically; `EffectWorker` runs side effects (checkpoints via hidden Git refs, provider turns) outside DB locks and feeds results back as commands.
  - **Turn vs Follow-Up Separation:** Turn completion settles immediately while diff/checkpoint capture runs asynchronously as an outbox effect; late work never skews run status or duration.
  - **Capability-driven Providers:** `packages/effect-acp` (`src/protocol.ts:1-100`, `compat.ts:1-80`), `packages/provider-acp` (`src/server/AcpSessionRuntime.ts:1-100`, `mcpOverAcpBridge.ts:1-80`, `adapter.ts`), `packages/provider-acp-registry` (`src/server/driver.ts:1-100`, `opencodeAcp.ts:1-100`), `packages/provider-opencode` (`src/server/OpenCodeRuntime.ts:1-100`, `adapter.ts`) enforce **app IDs primary / provider IDs scoped refs**, strict passive health checks, and subagent updates routed by subagent rather than active run. **Direct design lesson for `hivemind-substrate`:** Substrate's `ensureSyncedDb` doing heavy archive SQLite writes synchronously inside LLM read tools violates this separation; move indexing/sync to a bounded outbox/background lane and query pre-committed projections + live git/DB read-only.

### 3.5 `agentclientprotocol/agent-client-protocol@main` (`2c5a7601e8`) & `typescript-sdk@main` (`89a878b231`)

- **ACP v1 vs v2 Preview (`agent-client-protocol@2c5a7601e8:docs/announcements/acp-v2-preview.mdx:1-112`, `docs/rfds/v2/overview.mdx:1-150`, `typescript-sdk@89a878b231:src/v1/methods.ts:1-75`, `src/v2/methods.ts:1-70`, `src/examples/dual-version-agent.ts:1-100`):**
  - **Prompt lifecycle decoupled from turn completion:** `v2` `session/prompt` returns `{ messageId }` upon insertion (with optional `idempotencyKey`); foreground activity transitions asynchronously via `state_update` (`running | idle | requires_action | unknown`) + `background` list (for continuing terminals, tool calls, subagents).
  - **Subagents in baseline:** `v2` promotes `subagent_update`, `session_message`, `session_message_chunk`, `tool_call` `session` content, and child `session/cancel` to baseline without Client capability opt-in.
  - **Unified diffs, tools & permissions:** `v2` replaces `tool_call` + `tool_call_update` with single `tool_call` upsert + chunks; replaces `oldText`/`newText` diffs with `git_patch` + structured file states (`add`, `delete`, `modify`, `move`, `copy`, non-text); removes `fs/*` and Client-executed `terminal/*` in favor of Agent-owned display terminal output (`terminal/cancel`, `tool_call/cancel`); replaces `session/load` with `session/resume` + `replayFrom` + `replay_complete`.
  - **Substrate relevance:** Substrate's Trajectory/Actor model can map cleanly onto ACP v2 entities (`messageId`, `toolCallId`, `subagent_update`, `state_update.background`, `git_patch` diff states) when indexing Steward-delegated ACP v2 sessions.

---

## 4. Read-Only Host SQLite Empirical Findings

All inspections below ran strictly read-only (`bun:sqlite` `{ readonly: true }`). Sensitive tables (`account`, `account_state`, `control_account`, `credential`, `issue_tracker_accounts`, `auth_*`) and secret directories (`userdata/secrets/**`, `userdata/clerk/**`) were **never** queried or opened.

### 4.1 `~/.local/share/opencode/opencode.db` (OpenCode Live Host Store)

- **File footprint & mode:** `opencode.db` = **6.4 GiB** (`page_size = 4096`, `page_count = 1,669,739`, `journal_mode = wal`), `opencode.db-wal` = **684 KiB**, `opencode.db-shm` = **64 KiB**.
- **Non-sensitive table inventory (`PRAGMA table_info` + `COUNT(*)`):**

| Table | Live Rows | Key Columns / Observations (`sqlite_master` + `PRAGMA table_info`) |
|---|---|---|
| `project` | 60 | `id`, `worktree`, `vcs`, `time_created`, `time_updated`, `sandboxes`, `commands` (+ icon/name fields) |
| `project_directory` | 0 | `project_id`, `directory`, `strategy`, `type`, `time_created` |
| `workspace` | 0 | `id`, `provider`, `binding` (nullable per migration), `created_at`, `last_used_at` |
| `worktree` | 21 | `project_id`, `directory`, `strategy`, `time_created` |
| `session_v2` | 3,438 | **37 columns total** (see drift below) |
| `session_message` | 117,830 | `id`, `session_id`, `seq`, `type`, `time_created`, `time_updated`, `data` |
| **`session_part`** | **87,220** | `message_id`, `session_id`, `ordinal`, `type` (`tool`: 53,074, `reasoning`: 30,193, `text`: 3,953), `call_id`, `time_created`, `time_updated`, `data`; spans **516 sessions** (`first_part_ms = 1795512884285`, `last_part_ms = 1796311857886`). **Verified smoking gun:** `session_message.data.content` has length **`0` (`[]`)** for sampled `session_part`-backed assistant messages (`msg_23c839da9001xj2fYgwCYznv35` `part_cnt=48`, `msg_23b7f067b001WAA61X6gMMYONJ` `part_cnt=2`, `msg_23b7eddbd00124bIufT63VG0tC` `part_cnt=2`). |
| `session_inbox` | 175 | Queued/pending deliveries per session |
| `kv` | 5,905 | Prefix breakdown (all non-sensitive): `plugin:hivemind-steward-oc-devin:delegate-mode/*` (3,846), `plugin:hivemind-steward-oc-devin:bindings/*` (1,867), `plugin:hivemind-steward-oc-devin:root-bindings/*` (86), `.wave2-slice1:*` (38), `repository-cache:*` (25), `plugin:opencode.goal:session:*` (10), `switched-out/*` (9), `catalog-evidence/*` (5), `config/*` (5), `plugin:context-prune:context-prune:*` (4), `models-dev:*` (2), `catalog-discovery/*` (2), `version-posture/*` (2), `auth-state/*` (2), `chatgpt-agent-host-id` (1). |
| `instruction_entry` | 1 | Session instruction entries (`session_id`, etc.) |
| `instruction_blob` | 842 | Deduplicated instruction text blobs |
| `instruction_state` | 3,329 | Per-session instruction materialization state |
| `blob`, `blob_ref`, `blob_v2` | 0, 0, 0 | Present in host DDL (`blob_v2` adds `id`, `session_id`, `hash`, `mime`, `bytes`, `name`, `width`, `height`, `duration_ms`, `metadata`, `time_created`, `time_updated` beyond `v2.4.2` `blob` — host DB ran on post-`v2.4.2` schema), currently 0 rows. |
| `permission`, `event`, `automation` | 0, 0, 0 | Present in schema; empty in local host DB. Note `session_search*` FTS5 tables/views were **not** present in this host `opencode.db` yet (`SEARCH_OBJECTS` returned only `blob*`, `workspace`, `worktree`). |

- **Exact schema drift vs `hivemind-substrate/src/archive/source.ts:25-56`:**
  1. `source.ts` asserts `project(id, worktree)`, `session_v2` (25 cols), `session_message` (7 cols), and `kv` (4 cols). Because those columns still exist, `sqliteSource()` **does not throw**, giving false confidence.
  2. **`session_v2` added 12 unindexed columns:** `workspace_id`, `slug`, `path`, `version`, `share_url`, `summary_diffs`, `metadata`, `revert`, `permission`, `time_viewed`, `time_suspended`, `time_busy`.
  3. **Silent data loss on recent 516 sessions (`session_part`):** Neither `src/archive/source.ts`/`normalize.ts` nor `src/changes/host-ledger.ts` queries `session_part` (87,220 rows), so every post-`20261029002625_session_part` message reads as `content: []` — blinding both archive ingestion AND live `trace` edit/evidence/actor attribution on all active OpenCode `>= v2.4.x` sessions!

### 4.2 `~/.t3/userdata/statev2.sqlite` (Trajectory Control Plane Empirical Reference)

- **File footprint & mode:** `statev2.sqlite` = **14 MiB**, `-wal` = **81 KiB**, `-shm` = **32 KiB**, `journal_mode = wal`. Note: macOS `sqlite3` CLI lacks `fts5` (`no such module: fts5` on `orchestration_v2_message_search`); `bun:sqlite` `{ readonly: true }` reads all tables cleanly.
- **Observed table schemas & row counts (non-sensitive):**

| Table Group | Table (`Rows`) | Purpose / Key Columns as Empirical Trajectory Control Plane Reference |
|---|---|---|
| **Orchestration Log & Outbox** | `orchestration_v2_events` (`0`), `orchestration_v2_command_receipts` (`0`), `orchestration_v2_effect_outbox` (`10`), `orchestration_v2_legacy_imports` (`0`), `orchestration_events` (`1,436` v1), `orchestration_command_receipts` (`81` v1) | Command idempotency (`command_id`, `result_sequence`, `status`), leased outbox effects (`effect_id`, `effect_type`, `status`, `attempt_count`, `lease_owner`, `lease_expires_at`), and provider-scoped event sequence. |
| **Projections (Threads, Runs, Nodes, Items)** | `orchestration_v2_projection_threads` (`9`), `orchestration_v2_projection_runs` (`3`), `orchestration_v2_projection_run_attempts` (`3`), `orchestration_v2_projection_nodes` (`152`), `orchestration_v2_projection_messages` (`25`), `orchestration_v2_projection_turn_items` (`318`), `orchestration_v2_turn_item_positions` (`318`), `orchestration_v2_projection_thread_item_counts` (`9`), `orchestration_v2_projection_turn_item_counts` (`10`), `orchestration_v2_projection_metadata` (`3`) | Explicit hierarchy `thread -> run -> run_attempt -> execution node (parent_node_id, root_node_id, kind, status, checkpoint_scope_id) -> turn_items (ordinal, inline_work_output)`. Separates execution topology from raw JSON blobs. |
| **Provider & Subagent Custody** | `orchestration_v2_projection_provider_sessions` (`2`), `orchestration_v2_projection_provider_session_bindings` (`1`), `orchestration_v2_projection_provider_threads` (`7`), `orchestration_v2_projection_provider_turns` (`3`), `orchestration_v2_projection_subagents` (`3`), `orchestration_v2_projection_runtime_requests` (`0`), `provider_session_runtime` (`4`) | Cleanly tracks `subagent_id`, `parent_node_id`, `provider_thread_id`, `child_thread_id`, `origin`, `driver`, `provider_instance_id`, `completion_delivery_state` — solving Substrate's child→root collapse and multi-harness lineage cleanly. |
| **Checkpoints, Handoffs & Search** | `orchestration_v2_projection_checkpoint_scopes` (`2`), `orchestration_v2_projection_checkpoints` (`5`), `orchestration_v2_projection_context_handoffs` (`0`), `orchestration_v2_projection_context_transfers` (`0`), `orchestration_v2_projection_plans` (`0`), `orchestration_v2_message_search` (`17`, FTS5), `mcp_app_model_context` (`0`) | First-class tables for `checkpoint_scopes`/`checkpoints` (`ordinal_within_scope`, `app_run_ordinal`), `context_handoffs` (`target_run_id`, `strategy`), `context_transfers` (`source_provider`, `target_provider`), and FTS5 message search. |
| **Legacy Projections & Workflows** | `projection_projects` (`2`), `projection_threads` (`0`), `projection_thread_messages` (`0`), `projection_thread_sessions` (`0`), `projection_thread_pull_requests` (`0`), `orchestration_v2_thread_launch_workflows` (`0`), `workflow_*` (12 tables, all `0` rows) | Durable workflow primitives (`workflow_runs`, `workflow_steps`, `workflow_waits`, `workflow_signals`, `workflow_mail`, `workflow_triggers`, `workflow_marks`) for outbox/long-lived steps. |

---

## 5. Summary of Highest-Leverage Architectural Takeaways

1. **Immediate Correctness P0 (`session_part` blindness):** OpenCode `>= v2.4.x` stores message parts in `session_part` (87,220 rows across 516 sessions in `opencode.db`) leaving `session_message.data.content = []`. Updating `src/archive/source.ts`, `normalize.ts`, and `src/changes/host-ledger.ts` to join `session_part` is required for both `trace` and archive/compaction to see modern turns.
2. **Preserve `src/changes/`, Surgicalize `src/plugin.ts`, Fix the Valve:** `src/changes/*` + `src/archive/primitives.ts` + `src/rpc.ts` + `src/honeycomb/{cochange,pagerank}.ts` are the clearest salvage assets. `src/plugin.ts`, `src/archive/valve.ts`, `src/viewports/semantic-digest.ts`, `src/viewports/continuity.ts`, and `src/honeycomb/ast-skeleton.ts` all require `< 600` LOC decomposition and removal of sync-on-read, `status` fallback, `KEEP_RESULT`, `persistBlobsToDisk: false`, hardcoded bug-string extractors, and unscoped `context` hook mutation.
3. **Coexist cleanly with Steward & Upgrade to `2.4.x` / `0.9.x`:** Keep Substrate as the context/working-memory/TUI-inspector substrate and Steward as the ACP v1/v2 delegation engine; fix `context` hook scoping so Steward's `NATIVE_CONSUMED_KEY` provenance isn't corrupted; upgrade `@opencode/*` (`2.0.32 -> 2.4.x`) and `@opentui/*` (`0.5.17 -> 0.9.x`), defer generic session FTS where OpenCode `SessionSearchIndex` covers it, and adopt `t3code`-style outbox separation for heavy SQLite/AST indexing.
