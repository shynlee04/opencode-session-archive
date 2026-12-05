---
id: DECISION-PACKET-E3-REDESIGN
kind: wayfinder
uri: hm://coding-projects/hivemind-substrate/wayfinder/DECISION-PACKET-E3-REDESIGN
title: "hivemind-substrate Epic E3 Decision Packet — Repo/Git-First Redesign, Ratified Decisions (D1-D6) & Spike Evidence (S1-S4)"
status: approved_spec_and_adrs_accepted
date: 2026-12-06
owner: Planner-Lead-Architect
depends_on:
  - hivemind-substrate-first-principles-redesign
  - ADR-004
  - ADR-005
---

# Epic E3 Decision Packet — `hivemind-substrate` First-Principles Redesign

> **Disposition (`2026-12-06`):** All six material product and architecture decisions (`D1`–`D6`) were ratified by the owner in HITL discovery, Wave 0 stop-the-bleeding mitigations landed and verified green, all four empirical spikes (`S1`–`S4`) completed with measured receipts, independent `spec-review` Pass #2 returned **`PASS`** ([`SPEC-REVIEW-E3.md`](../reviews/SPEC-REVIEW-E3.md)), and the owner approved [`.planning/SPEC.md`](../SPEC.md) (`SPEC-E3-01`) and accepted [`ADR-007`](../architecture/ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md) and [`ADR-008`](../architecture/ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md) alongside refreshed [`GLOSSARY.md`](../../GLOSSARY.md).

---

## 1. Triggering Production Forensics & Facts

Live inspection of `~/.local/share/opencode/opencode.db`, both `.session-archive/index.sqlite` stores, `~/.gemini/antigravity*/`, exported transcripts (`session-8a8d214a...json`, `139,194` lines), and 4 live Desktop GUI screenshots (`.planning/human-used-prompting/self-validation-criticism/`) established six root failures in the `E1`/`E2` session-anchored architecture (`111` active TS/TSX files / `43,061` LOC across `index.ts`, `tui.tsx`, `src/`, and `packages/`, `44` logical SQLite tables):

1. **Inverted Anchor (Session > Git):** Users had to export a `139,194`-line JSON transcript manually and ask `GPT-6.2 Sol` to reconcile stale session assumptions against newer Git commits because Substrate anchored indexing, onboarding, and handoffs on session IDs instead of Repository + Git history.
2. **Negative-ROI Context Valve & KV Cache Destruction:** Across `56,825` tool calls in `opencode.db`, **`71/71` (`100%`)** of `substrate.*` invocations were `substrate.resolve` recovering local markdown files that `WorkingSetValve` pruned off disk; **`0` calls** ever reached `intel`, `trace`, `recall`, `valve`, or `gov`. In-place `event.messages` mutation and trailing system rewrites (`src/viewports/context-hook.ts`) invalidated a measured **`96.67%`** prompt prefix cache hit rate (`289,481,408` cached vs `9,983,533` uncached input tokens) while hardcoding a `200,000` token ceiling.
3. **Zero-ROI Footers & Dead E2 Tables (`281.8 MB` E1 Bloat):** `213` `read` calls received `JIT_SKELETON_MARKER` footers with **`0/213` (`0%`)** follow-through. `hivemind-steward-oc-devin-dev/.session-archive/index.sqlite` grew to **`281.8 MB`** (`281,755,648` B) of mirrored E1 raw parts, froze at `sync_watermark = 2026-11-14T12:31:47Z` (missing `~774` of `3,123` sessions) due to bare `catch {}` in `src/opencode/background-worker.ts`, carried **`0` rows** across all E2 tables (`trajectory_*`, `governance_*`, `kb_error_pattern`, `verification_receipt`, `provenance_edge`, `code_call_edge`, `test_impact_edge`), and accumulated `21` stuck `pending` outbox rows (`attempt_count = 0`).
4. **Split-Brain Context & Wrong Prompt Heuristics:** `src/opencode/lifecycle-hooks.ts` regex-extracted stale ticket IDs (`ACP-V2-01`) from prompt text while `src/governance/onboarding.ts` queried empty `governance_doc` (`0 active docs`) as `workspace-probe.ts` read disk (`14/14 docs`).
5. **Fabricated Desktop GUI Telemetry:** `src/opencode/cockpit-rpc.ts` hardcoded `leadHarness: "OpenCode"`, synthesized `lead-opencode` as `[Working]` while the composer ran idle `Antigravity (native)`, reported `Tracked: 113` from untracked `.claude/skills/...` noise, misread `mcp.servers` (`0 configured`), duplicated the prompt composer with TUI vim hints, and trapped Draft screens behind `"Open a session first"` toasts (`src/gui.tsx`).
6. **Unjoined Cross-Harness Identity & LLM ID Drift:** The prior forensic snapshot of Steward `kv` held `418` unique Antigravity `foreignSessionID`s (`413` strictly within live `bindings/*` + `root-bindings/*` in Spike `S3`, plus `5` non-binding/archived rows in the earlier snapshot) unlinked to external Antigravity conversation trees, while freehand LLM UUID splicing fractured scratch paths (`antigravity-teamwork-run-example.md`).

---

## 2. Ratified Owner Decisions (`D1`–`D6`, `2026-12-06`)

| ID | Decision Topic | Ratified Choice | Rejected Alternative(s) & Tradeoff Rationale | Target ADR / Spec |
|---|---|---|---|---|
| **`D1`** | **Storage Custody & Corporate Repo Hygiene** | Strictly out-of-repo **`~/.hivemind/`** (`control-plane.sqlite` + progressive-disclosure markdown views) + passive filesystem watching on `.git/{HEAD,logs/HEAD,refs/**,worktrees/*/HEAD,index}` by default (zero repo files, never mutates `core.hooksPath` or clobbers Husky/lefthook). Opt-in **`--portable`** team layer writes `.hivemind/{map.md, decisions.jsonl, patterns.jsonl}` (`merge=union`, mandatory secret/PII scrubbing) + standard Git trailers (`Work-Unit:`, `Harness:`, `Verified-By:`). | Rejected: default in-repo `.hivemind/` scaffolding (pollutes corporate repos & `git status`); rejected in-repo `git notes` / orphan branches (merge conflicts across 4–5 devs & branch protection blocks). | `ADR-007` · `REQ-E3-01`, `REQ-E3-02`, `REQ-E3-04` |
| **`D2`** | **Cutover & Legacy Disposition (`~28k` LOC)** | **Hard-delete** retired E1/E2 modules (`WorkingSetValve`, `substrate.resolve`, TS-only AST/PageRank/skeletons, `codemode` tool router, raw E1 archive mirror, 14-file hardcoded readiness, and `15` OpenTUI files) on `main` across Waves 1–3, backed by local Git ref **`archive/e2-baseline`** pinned at **`e00d212`** (created in Wave 0). Migrate `scripts/build.ts` (`src/surfaces/gui.tsx` -> `dist/gui-experimental.cjs`, `src/surfaces/opencode.ts` -> `dist/session-archive.ts`), add `"hivemind"` CLI `bin` in `package.json`, and leave all protected user files untouched. | Rejected: `legacy/` quarantine folder (doubles maintenance/audit surface and breaks `principle-subtract-before-you-add`). Git ref `archive/e2-baseline` preserves full rollback/forensic access at zero LOC cost. | `ADR-007` · `REQ-E3-12` |
| **`D3`** | **Antigravity Read-Only Store Observation** | Authorize **fail-soft read-only observation** in `ADR-007` and `test/boundaries.test.ts` (matching the T3 Code read-only precedent while keeping forbidden private stores `.claude/projects/*.jsonl`, `state.vscdb`, `.codex/*.sqlite`, `.codex/sessions/*.jsonl`, `userdata/{secrets,clerk}` and Steward OAuth/credential/auth-state files AST-banned) covering `~/.gemini/{antigravity, antigravity-cli, antigravity-acp}/`, Steward isolated trajectories strictly under `<osDataDir>/hivemind-steward-oc-devin/accounts/*/*/antigravity-acp/{conversation_summaries.db, conversations/*.{db,meta}, transcript.jsonl, scratch/teamwork/}`, and on-demand `step_type=23` CHECKPOINT decoding via the **Adaptive Read-Only Opener**. | Rejected: hooks-only Antigravity integration (loses retroactive multi-level `/teamwork` and `/boost` trees, `97.58%` Steward FK deduplication, and `step_type=23` CHECKPOINT continuity). | `ADR-007` · `REQ-E3-05`, `REQ-E3-06` |
| **`D4`** | **Session Auto-Split Policy** | Total deterministic 4-signal scorer (`stay \| suggest_split \| strong_split`, `< 5 ms`, `0` LLM). Interactive OpenCode Desktop defaults to **`suggest`** with three clean SDK-valid `ComposerPill` actions (`[Send in Fresh Linked Session]` via `session.create({ location: { directory } })` + `ctx.tabs.open({ server: server.id, id }, { focus: true })` + `session.prompt`, `[Open Fresh Draft]` via `ctx.layout.draft`, and `[Continue Here + Attach Drift Summary]` via `screen.composer.attach(ComposerNote)`), paired with opt-in **`auto-fork`** for autonomous AFK runs/goals. | Rejected: silent mid-turn prompt teleportation (unsupported by `@opencode/plugin@2.4.4` `session.hook("prompt")`); rejected mandatory auto-fork in interactive chat (disrupts operator agency). | `ADR-008` · `REQ-E3-11` |
| **`D5`** | **Steward Cross-Plugin MCP Seam** | Wire native harness MCP configs in Wave 2 for standalone harnesses **and** schedule a `~15`-LOC zero-dependency `~/.hivemind/daemon.json` passthrough (with fast PID / `< 100 ms` loopback liveness guard, independent of all 3 subagent-bridge early returns) in `hivemind-steward-oc-devin-dev/src/opencode/runtime/mcp-bridge-session.ts` **after Plan 05 UAT**, preserving `ADR-004` `DEC-02` Option A separate co-plugin custody. | Rejected: merging Steward and Substrate plugins (violates `ADR-004` `DEC-02` & Steward LOC/UI boundaries); rejected manual per-harness configs alone (leaves Steward-bridged ACP sessions blind to Substrate MCP). | `ADR-008` · `REQ-E3-09` |
| **`D6`** | **MVP Human UI Surface Scope** | **OpenCode Desktop GUI** (`./gui-experimental`: `TitlebarItem` + `Slot["window.bottom"]` + `ctx.dialogs.open` Multi-Project Hub + 3-tab `Panel(region:"side")` + Steward-aware `ComposerPill`) + **`hivemind` CLI** (`package.json` `"bin": { "hivemind": ... }`) for MVP. Retire all `15` legacy OpenTUI files (`tui.tsx` + `14` `src/tui/*.tsx`, `4,815` LOC) and `"./tui"` export in Wave 3. Keep daemon loopback HTTP/SSE API decoupled so a post-MVP standalone browser Hub mounts cleanly without schema/daemon rework. | Rejected: dual maintenance of OpenTUI + Desktop GUI (doubles UI defect surface for zero MVP value); rejected building a standalone Electron IDE. | `ADR-008` · `REQ-E3-10`, `REQ-E3-12` |

---

## 3. Wave 0 Verification & Empirical Spike Ledger (`S1`–`S4`)

Every metric below pairs measured output with workload parameters, error count, and physical limiter (`principle-explain-the-number`).

### 3.1 Wave 0 Stop-the-Bleeding (Landed & Verified Green)

| Action | Live Code / Git Anchor | Verification Receipt |
|---|---|---|
| Baseline rollback ref pinned | Local Git ref `archive/e2-baseline` -> `e00d212` | Verified via `git rev-parse --short archive/e2-baseline` = `e00d212` |
| `WorkingSetValve` auto-arming disabled by default | `src/opencode/lifecycle-hooks.ts:374` (`allowAutoArm = ctx.options?.enableLegacyValveAutoArm === true`) | `test/valve.test.ts`: `21/21 pass` (`462` expects) |
| Steward provider exclusion expanded | `src/viewports/context-hook.ts:20-28` (`STEWARD_OWNED_PROVIDERS` includes `"claude-acp"`, `"cursor"`, `"github-copilot"`) | `test/boundaries.test.ts`: `33/33 pass` (`267` expects); `tsc --noEmit`: `0` errors |

### 3.2 Spike `S1` — Live ACP `mcpCapabilities` & Loopback HTTP MCP Performance

- **Live read-only binary `initialize` probe results:**
  - `devin 3000.16.16`, `cursor-agent 2026.12.02`, `claude-agent-acp 0.107.0`: all advertise `mcpCapabilities: { http: true, sse: true }`.
  - `agy 1.5.24`: omits `mcpCapabilities`, returns `_meta.antigravity: { tier: true, systemPrompt: { append: true } }`, accepts unadvertised HTTP MCP (`acceptsUnadvertisedHttpMcp: true`), and honors `_meta: { "antigravity/alwaysLoad": true }` on `tools/list`.
  - `copilot` (code-verified via Steward): drops `stdio` (`omitStdioMcpServers: true`) and accepts HTTP MCP.
  - `claude-agent-acp` stdio wire quirk: stdio entries must omit `"type"` on the wire.
  - **Architectural conclusion:** Loopback HTTP MCP (`127.0.0.1`, Bearer auth, `timingSafeEqual`) is the **sole transport viable across all 5 Steward harnesses** (with `hivemind mcp-stdio` as fallback where needed).
- **Measured loopback HTTP MCP latency (`bun@1.4.5`, 2 live repos, `292` files, `50` trials, `0` errors):**
  - Cold `hivemind_orient`: **`0.726 ms`** (`~665–824` tokens of **unbudgeted raw spike output**; production `hivemind_orient` enforces priority-ordered deterministic truncation to `max_tokens <= 600` with `truncated: true`).
  - Sequential p50 / p95: **`0.269 ms` / `0.480 ms`** (`0` errors; limiter = JSON serialization + single indexed SQLite read).
  - `50x` concurrent p50 / p95: **`7.237 ms` / `7.317 ms`** (`0` errors; limiter = Bun HTTP socket fan-in queue; still `2.7x` under `< 20 ms` target).

### 3.3 Spike `S2` — OpenCode `v2.4.4` Desktop GUI SDK Verification

- **Typecheck proof:** `tsc@5.9.3 --noEmit` exited **`0`** with **`0 any` and `0` type casts** across all target primitives: `TitlebarItem`, `Slot["window.bottom" | "session.header" | "session.location.menu" | "session.panel.end"]`, `ctx.dialogs.open`, `ctx.servers.get(id).{client, data}`, `Panel(region: "side")`, `ComposerPill` + JSX `menu`, `ComposerNote`, `screen.composer.{text, setText, model, setModel, setVariant, attach}`, `ctx.layout.draft({ server: server.id, directory, prompt })`, `ctx.tabs.open({ server: server.id, id }, { focus: true })`, and streaming session spawn (`server.client.session.create({ location: { directory }, model?, agent? })` + `ctx.tabs.open({ server: server.id, id }, { focus: true })` + `server.client.session.prompt({ sessionID: id, text })` or `server.data.session.{create, prompt}`).
- **Four mandatory SDK constraints discovered and locked into `ADR-008` / `SPEC-E3-01`:**
  1. `Panel` supports only `region: "side"` (no `"dock"`), and `ctx.screen.current()`, `Panel`, and `ComposerPill` are `undefined` / unmounted on Home and Draft screens — global multi-project entrypoints **must** mount via `TitlebarItem` + `Slot["window.bottom"]` + `ctx.dialogs.open`.
  2. Field-name asymmetry: `ComposerModel.modelID` vs `ModelRef.id`, and `session.prompt({ sessionID, text })` does not accept inline `model`/`agent` overrides (set in `session.create` or via `switchModel`).
  3. Plugin `setup(ctx)` must be **synchronous** (never `async`).
  4. GUI sources require a dedicated `tsconfig.gui.json` (`jsxImportSource: "solid-js"`, DOM `lib`) and single-chunk CJS `./gui-experimental` bundling (via `scripts/build.ts` host-module allowlist or `@opencode/plugin/gui/vite`).

### 3.4 Spike `S3` — Antigravity Read-Only Concurrency & Steward FK Join (Two Disproved Assumptions Corrected)

- **Disproved Assumption #1 (SQLite Read-Only Mode):**
  - Plain `{ readonly: true }` failed **`50/50`** with `SQLITE_CANTOPEN (14)` on cleanly-closed WAL databases lacking a `-shm` file.
  - Blind `file:<path>?mode=ro&immutable=1` silently skipped uncommitted WAL frames (`100/125` visible) and hit **`10 SQLITE_CORRUPT + 42 SQLITE_ERROR`** under concurrent checkpointing.
  - **Verified Fix — Adaptive Read-Only Opener:** Check `existsSync(dbPath + "-shm")`: if present, open `new Database(dbPath, { readonly: true })` + `PRAGMA busy_timeout = 200` (falling back to ``new Database(`${pathToFileURL(dbPath).href}?mode=ro&immutable=1`, { readonly: true })`` on `SQLITE_CANTOPEN`); if absent, open the `pathToFileURL` `immutable=1` URI read-only (retrying via `{ readonly: true }` on transient corrupt/error when a writer just created `-shm`). Measured result: **`50/50` OK, `0` `SQLITE_BUSY`, `0` corrupt, `0` `-shm` files created, `0.35–0.61 ms` p95**.
- **Disproved Assumption #2 (Steward FK Join Coverage & Parent Linkage):**
  - Reading `conversation_summaries.db` alone matched only **`27/413` (`6.54%`)** live Steward `bindings/*` + `root-bindings/*` `foreignSessionID`s (vs `418` in the prior snapshot that included 5 non-binding/archived `kv` rows) because `antigravity-acp` does not write `conversation_summaries.db`.
  - Scanning `~/.gemini/antigravity-acp/conversations/<uuid>.{db,meta}` (where `.meta` supplies `{cwd, mode_id}`) plus authorized Steward trajectories under `<osDataDir>/hivemind-steward-oc-devin/accounts/*/*/antigravity-acp/{conversation_summaries.db, conversations/*.{db,meta}}` lifted FK join coverage to **`403/413` (`97.58%`)**.
  - `conversation_parents` held **`0` rows** in both live summary DBs — parent trees must use `COALESCE(NULLIF(cs.parent_conversation_id, ''), cp.parent_id)`.
- **`step_type = 23` CHECKPOINT Fail-Soft Decoding:** **`15/15` (`100%`)** real DB checkpoints decoded cleanly (`cfcca710` `idx=247` extracted a `31,027`-char `<summary>` in **`1.08 ms`**); **`0/6` throws** against adversarial corrupted/drifted protobufs via UTF-8 `<summary>` fallback.

### 3.5 Spike `S4` — Corporate-Scale Benchmark (`opencode@v2`, `949,780` Code LOC, `8,762` Tracked Files)

- **Stage A Cold Init (`500` commits via `git rev-list --all --date-order`):**
  - Core walk + modules + docs + co-change: **`1.07 s`**.
  - With `50`-commit pipelined `git patch-id --stable`: **`1.32 s`** (`3.8x` under `< 5 s` gate).
  - With full `500`-commit pipelined `patch-id`: **`2.27 s`**.
  - **Policy locked:** Compute `50` recent `patch-id`s synchronously during Stage A (`1.32 s`) and backfill commits `51..500` asynchronously in the daemon.
- **SQLite Storage & Query Performance:**
  - Scratch SQLite WAL size after `TRUNCATE` checkpoint: **`6.53 MB`** (`2.3x` under `< 15 MB` budget; `43x` smaller than the `281.8 MB` legacy E1 single-repo mirror).
  - Composite orient query p50 / p95: **`0.539 ms` / `0.928 ms`** (`15x+` under `< 15 ms` target).
  - Incremental 1-commit update p50: **`21.41 ms`** (`0.32 ms` SQLite WAL upsert; limiter = `git` subprocess spawn).
- **Receipt Digest Benchmark (Clean Winner — Parallel Method 1 `O(dirty)`):**
  - **Method 1 (Chosen):** `git rev-parse HEAD^{tree}` in parallel with `git status --porcelain=v1 -z --no-renames` + `Bun.CryptoHasher("sha256")` over dirty code/test/config files = **`47.8–49.6 ms` p95** tracked+untracked (**`20.66 ms` p95** tracked-only `-uno`, **`1.39 ms`** SHA-256 over 50 files, **zero `.git/objects` pollution**).
  - **Method 2 (Rejected):** Temp-index `git write-tree` = **`67.75 ms`** clean / **`~80 ms`** with 50 dirty files + pollutes `.git/objects` with dangling tree blobs.
- **Scanner Safety Guard Discovered:** `git ls-files` emits submodule gitlinks (`160000`) and symlinks that throw `EISDIR` on read; all file scanners must guard paths with `lstatSync(p).isFile()`.

---

## 4. Core Invariants, Ownership & Prototype Disposition

- **Eight Non-Negotiable Invariants:** (1) Git-First Truth (`(git_head_sha, worktree_tree_sha)` on every batch, epoch, and receipt); (2) Zero Raw Transcript Mirroring; (3) Zero Prompt Prefix Cache Mutation (`event.messages` / `event.system[0]` immutable mid-session); (4) Zero-YAML Corporate Survival; (5) Single-Writer Control Plane (`~/.hivemind/control-plane.sqlite`, `16` relational tables + `hivemind_fts` = `17` logical objects) + Strictly Read-Only Foreign Stores (`Adaptive Read-Only Opener` + AST-banned forbidden private stores & Steward OAuth/credential files); (6) Programmatic ID Minting Only (`prj_*`, `wu_*`, `run_*`, `ep_*`, `rcpt_*`, `pat_*`, `dec_*`, `retro_*`); (7) Fresh-Trajectory Handoff (`< 1,200`-tok Git packet, zero foreign session ID transplanting); (8) Truthful UI Reporting (zero fabricated statuses, counts, or agents).
- **Target Deep-Module Topology:** `packages/acp-contract` (`5` files / `1,011` LOC, zero-dep, retained) + 7 acyclic `src/` deep modules (`core`, `store`, `git-intel`, `observers`, `daemon`, `cli`, `surfaces`; `300–700` LOC per module, `< 1,000` LOC hard ceiling, `~3,500–4,800` LOC total vs `43,061` LOC today).
- **Prototype Disposition:**
  - Spikes `S1`–`S4` served as throwaway empirical verification probes whose findings are recorded above and codified into `ADR-007`, `ADR-008`, and `SPEC-E3-01`; no scratch spike scripts enter production `src/`.
  - Historical Wave 2 E2 prototypes (`prototype/human-cockpit/`, `prototype/agent-intel-daemon/`) remain untouched during specification and are retired or superseded per Wave 3 cleanup policy only when explicitly ticketed.

---

## 5. Risks, Non-Goals, Protected Paths & Open Non-Blocking Items

### Risks & Mitigations
- **Antigravity Protobuf Drift:** Mitigated by fail-soft `step_type=23` decoder with UTF-8 `<summary>` fallback (`0/6` throws on adversarial inputs in `S3`) and treating Antigravity local DBs strictly as enrichment lenses over Layer 0 Git truth.
- **Secret Leakage in Opt-In `--portable` JSONL:** Mitigated by mandatory fail-closed secret/PII scrubbing (`REQ-E3-04`) rejecting or redacting tokens, API keys, private keys, emails, and absolute home paths before appending to `.hivemind/{decisions,patterns}.jsonl`.
- **Steward Timing Coupling (`D5`):** Mitigated by wiring standalone native harness MCP configs in Wave 2 so Substrate functions across standalone harnesses immediately, sequencing the `~15`-LOC Steward `mcp-bridge-session.ts` passthrough strictly after Steward Plan 05 UAT.

### Explicit Non-Goals & Protected Paths
- **Out of Scope:** In-place message pruning (`WorkingSetValve`), TS-only AST/PageRank/skeleton engines, raw 200+ MB transcript mirroring, mandatory YAML frontmatter readiness gates, silent `core.hooksPath` mutation, standalone Electron IDE, LLM spend during background ingestion, and reading AST-banned private stores (`.claude/projects/*.jsonl`, `state.vscdb`, `.codex/*.sqlite`, `.codex/sessions/*.jsonl`, `userdata/{secrets,clerk}`).
- **Protected Paths (Never Modify or Stage):** `*-rollback-*`, `.hivemind-extracted/`, `.planning/notes-for-human-used-only/**`, `.planning/human-used-prompting/**`, untracked user session exports (`session-*.md`, `*.json`), `~/.local/share/opencode/**`, `~/.t3/**`, `~/.gemini/**`, and sibling `../hivemind-steward-oc-devin-dev` (until explicitly authorized post-Plan 05 UAT for `D5`).

### Post-Approval Status & Settled Sign-Off (`2026-12-06`, `decisions.tsv` `#23`)
1. `SPEC-E3-01` passed independent `spec-review` Pass #2 (`PASS`) and is `approved_ready_for_ticketing`, with `ADR-007` and `ADR-008` `accepted`, `UI-SPEC-E3-01` + `CONTROL-PLANE-BLUEPRINT.md` + `RF-SUB-10` aligned, and `0` open design forks remaining.
2. All Wave 1–3 sequencing choices are locked (`D7-1`–`D7-5`): Wave 3 MVP includes `mod+shift+h` / `MenuItem("session.panel")` / `1:Hub` quick shortcuts / `[Switch Harness / Model]`; `hivemind-project-init` ships bundled at `skills/hivemind-project-init/SKILL.md` + `hivemind setup-skills`; cold-repo `hivemind_orient` auto-runs deterministic Stage A (`bootstrapped: true`, `NOT_A_GIT_REPO` outside Git); `dependency-cruiser@18.9.0` waiver is approved for `E31-01`; all `39` pre-E3 Desktop GUI/TUI WIP files are archived cleanly at local Git ref `archive/e2-gui-wip` (`1150534`), leaving clean `main` at `100` active TS/TSX files (`39,483` LOC).
3. Post-MVP standalone browser Control Center (`http://127.0.0.1:<port>`) and post-Plan 05 UAT sibling Steward `D5` passthrough remain cleanly sequenced per `D5` and `D6`.
