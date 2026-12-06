---
id: UI-SPEC-E4-01
kind: ui-spec
uri: hm://coding-projects/hivemind-substrate/spec/UI-SPEC-E4-01
title: "Hivemind Substrate — Workstream/Loop/Artifact-First Desktop Control Center UI Specification (E4)"
status: approved
epic: E4
supersedes: UI-SPEC-E3-01
date: 2026-12-06
requirements: [REQ-E4-01, REQ-E4-06, REQ-E4-07, REQ-E4-10, REQ-E4-11, REQ-E4-12]
adr_anchors: [ADR-004, ADR-005, ADR-008, ADR-011, ADR-012, ADR-013]
depends_on:
  - SPEC-E4-01
  - ADR-008
  - ADR-011
---

# Hivemind Substrate — Workstream/Loop/Artifact-First Desktop Control Center UI Specification (`UI-SPEC-E4-01`)

> **Subordinate Companion Notice:** This document is a subordinate UX, interaction, and visual design companion to the sole authoritative product specification [`.planning/SPEC.md`](./SPEC.md) (`SPEC-E4-01`) and [`ADR-011`](./architecture/ADR-011-stage-boundary-auto-split-durable-handoff-bundles-and-workstream-gui.md). It introduces **zero competing requirements**; if any detail conflicts, `SPEC-E4-01` governs.
>
> **Runtime Target (`E4.5`):** OpenCode Desktop GUI (`@opencode/plugin@2.4.4/gui` -> `./gui-experimental` CJS bundle `dist/gui-experimental.cjs`, `solid-js@1.9.17`, `effect@4.1.0` devDep for host-shared `Schema`) plus the unified `hivemind` CLI binary.

---

## 1. E3 Surface Corrections & Demotions (`ADR-011`, `RF-SUB-11`)

Live Desktop forensics ([`RF-SUB-11`](./research/RF-SUB-11-live-session-forensics-and-e3-premise-failure.md)) proved four UI/bridge failures in `UI-SPEC-E3-01` that `UI-SPEC-E4-01` eliminates:

- **Demote `2:Graph & DB` Out of Default Human Tabs:** Raw SQLite table row counters (`git_file_event: 1265`, `work_unit: 0`) are developer diagnostics, NOT a primary human operator workflow. The side panel converges strictly to **2 primary tabs**: **`1:Workstreams`** (default) and **`2:Setup & Harnesses`**. Raw ecosystem/DB diagnostics move to CLI (`hivemind doctor --db --ecosystem`) and an optional opt-in `[Ecosystem Diagnostics]` modal button inside `2:Setup & Harnesses`.
- **Replace Flat Run Cards With Workstream/Loop/Artifact Collapsible Trees:** Replace `96` flat identical `antigravity · subagent · subagent` rows with canonical **`Workstream` -> Nested `WorkflowLoop` -> `LivingArtifact` Chain -> `TurnAnchor` Arc -> Collapsible `Depth 0..3` (`D0..D3`) `ExecutionTree` -> `CommitBatch`es**, showing real titles, real executed models, `TaskDispatch` prompt-to-deliverable cards, and 1-click workstream reassignment when `assignment_state === "ambiguous"`.
- **Eliminate False `Behind (clean)` Bleed & Mislabeled `Outdated` Receipts:** Project-level staleness MUST aggregate strictly over **active** (`running | waiting_human | compacting`) runs, active `Workstream`s, and active `LivingArtifact` conflicts — never finished historical sessions. Multi-lane `ReceiptHealth` badges MUST strictly separate `Failed (full gate)`, `Timed out`, `Cancelled`, `Partial pass (targeted)`, `Stale (new edits/commits)`, `Verified @ <sha>`, and `No receipt`.
- **Fix Silent Buttons & Lobotomized Handoffs:** Every button (`[Init / Refresh Atlas]`, `[Run Impacted Tests]`, `[Split + Bundle Handoff]`, `[Start Daemon]`, `[Wire Harnesses]`, `[Focus]`) MUST bind per-action `busy` spinners and `ctx.toast.show` feedback; `ComposerPill` MUST preserve raw-Markdown `HandoffBundle` `MANIFEST.md` (zero `sanitizeHumanText()`, zero duplicated `draftText`) and pass durable `file://` attachments natively via `PromptInput.Prompt.files` (`PromptInput.FileAttachment[]`).

---

## 2. Preserved `ADR-008` Electron Dual-Process Boundary & Daemon Bridge

All proven `ADR-008` Electron/Solid-DOM isolation guarantees remain strictly intact:

1. **Dual-Process Entrypoint & Typed IPC (`src/surfaces/gui.tsx`, `src/surfaces/gui-bridge.ts`, `src/surfaces/lib/gui/ipc-contract.ts`):**
   - Export `Plugin.define({ main(ctx), setup(ctx) })` from `src/surfaces/gui.tsx` using `Ipc.define({ id: "hivemind-substrate.daemon", ... })` and host-shared `{ Schema } from "effect"` (`effect@4.1.0` devDep; zero `effect/*` subpath imports).
   - **E4 `DaemonIpc` Schema & Method Extensions (`ipc-contract.ts`):**
     - `HubResponseSchema` includes `workstreams`, `workflow_loops`, `living_artifacts`, `turn_anchors`, `task_dispatches`, `active_staleness`, `receipt_health` (multi-lane), and `active_count` (`N active`), plus `active_only` project staleness aggregation.
     - `SetupReadinessResponseSchema` adds `skills` readiness (`4` `.agents/skills/**` pack) and optional `diagnostics` summary.
     - `StageHandoffPacketResponseSchema` adds `manifest_markdown` (raw Markdown, zero `sanitizeHumanText()`), `bundle_path`, and `attachments: Array<{ sha256, fileUri, filename, mime, exists, supported }>`.
     - Add IPC methods: `reassignWorkstream` (`{ projectId, runId, targetWorkstreamId }`), `installSkills` (`{ scope: "global" | "project", projectId? }`), `wireHarnesses` (`{ projectId? }`), and `getEcosystemDiagnostics` (`{ projectId? }` for the tucked Diagnostics modal).
2. **Main-Process Owner (`main(ctx)`):**
   - Lazy CJS `require("node:*")` strictly inside `main(ctx)` (`src/surfaces/lib/gui/main-bridge.ts`) — **zero top-level `node:*` imports** and **zero dynamic `import(...)`**. Keep `lazyNodeRequires` strictly within `["node:child_process", "node:fs", "node:os", "node:path"]` (`test/boundaries.test.ts` parity; construct `file://` attachment URIs using `node:path` without adding `node:url` — or update `test/boundaries.test.ts` explicitly in `E4.5` if `node:url` is added).
   - Reads `~/.hivemind/{daemon.json,token}` (`0600`), spawns `hivemind daemon start` on `[Start Daemon]`, maintains one Node `fetch`-based Bearer SSE stream (`Authorization: Bearer <token>`) to `http://127.0.0.1:<port>/events` (re-reading daemon files on `401`/drop/port-rotation), and fans out live snapshots to windows. `ctx.onCleanup` aborts SSE within `<= 3 s` without killing the background daemon.
3. **Synchronous Window Setup (`setup(ctx)`) & Web Fallback:**
   - `setup(ctx)` MUST remain strictly synchronous. Uses `ctx.main(HivemindDaemonIpc)` when `ctx.desktop !== undefined`; renders an honest informational notice when `ctx.desktop === undefined` (Web mode).
4. **Build, Sandbox & CSS Invariants:**
   - Dedicated `tsconfig.gui.json` (`jsxImportSource: "solid-js"`, DOM `lib`, `0` errors, `0 any`, `0` casts); `scripts/build.ts` compiles `src/surfaces/gui.tsx` -> `dist/gui-experimental.cjs` (`format: "cjs"`, `target: "browser"`) passing the strict `new Function(...)` window-sandbox test.
   - Styled exclusively with OpenCode Desktop semantic CSS tokens via `?inline` (`styles.css`), `createKeyed` tab stability, `createLatest` error/retry recovery, `userSelectedTab` anti-jump latch, and `actionKind: "test" | "audit"` separation (`audit` actions NEVER mint passing receipts).

---

## 3. Human-vs-Inspector Sanitization & Multi-Lane `ReceiptHealth` Copy

### 3.1 Banned Mechanical Tokens on All Human Surfaces
`1:Workstreams`, `2:Setup & Harnesses`, `ComposerPill`, Multi-Project Hub Dialog, `TitlebarItem`, and `Slot["window.bottom"]` MUST NEVER render `PageRank`, `[GOD FILE]`, `GOD SYMBOL`, `HIDDEN COUPLING`, `AST estimate`, `FRESH`, `SLICE`, `STALE`, raw `ses_*` IDs, or raw stack traces.
- **Critical Raw-Markdown Exception (`HandoffBundle`):** `sanitizeHumanText()` applies **ONLY** to human UI labels/cards — it MUST **NEVER** be called on agent-bound `HandoffBundle` `MANIFEST.md` payloads sent via `ComposerPill`!

### 3.2 Multi-Lane `ReceiptHealth` & `MultiFactorStaleness` Copy Table

| Domain Signal | Human Surface Badge / Pill | Tone |
|---|---|---|
| `PASS` + `current` (covering changed modules) | **`Verified @ <sha>`** | `success` |
| `FAIL` (`full_gate` / `suite_test` / `typecheck` / `lint` / `build`) | **`Failed (<scope>)`** | `error` |
| `TIMEOUT` | **`Timed out`** *(NEVER `"Outdated"`!)* | `error` |
| `CANCELLED` | **`Cancelled`** | `warning` / `neutral` |
| `PASS` (`targeted_test`) while `full_gate` missing or failed | **`Partial pass (targeted)`** | `warning` |
| `stale_by_edit` / `stale_by_commit` | **`Stale (new edits/commits)`** | `warning` |
| Missing | **`No receipt`** | `neutral` |
| `VALID` (active-only repo / workstream) | **`Up to date`** | `success` |
| `BEHIND_CLEAN` (active run only) | **`Behind (clean)`** | `neutral` |
| `PARTIAL_DRIFT` | **`Drifted`** | `warning` |
| `PRECEDENT_INVALIDATED` | **`Precedent invalidated`** | `error` |
| `CONCURRENT_WRITER_OVERLAP` / `ARTIFACT_CODE_CONTRADICTION` / `DECISION_CONTRADICTION` / `GATE_REGRESSION` | **`Conflict: <plain reason>`** | `error` / `warning` |

---

## 4. Global Surfaces & 2-Tab Side Panel (`Panel(region: "side", width: 480)`)

### 4.1 Global Multi-Project Surfaces (Home, Draft, Active)
- **`TitlebarItem` & `Slot["window.bottom"]`:** Show live pulse (`Hivemind · N repos · M active`, exact live count — never `1292 running`) or truthful `Daemon Off` with `[Start Daemon]` (`busy` + toast). Clicking opens Multi-Project Hub Dialog (`ctx.dialogs.open`).
- **Multi-Project Hub Dialog:** Lists registered `~/.hivemind/` projects + worktrees, `branch@head_sha`, **active-only** staleness pill, multi-lane `ReceiptHealth` badge, active `Workstream` count, `[Open Draft]`, and `[Init / Refresh Atlas]` (`actionKind: "audit"`, `busy` + toast metrics).
- **Global Command & Menu:** `Command` (`id: "hivemind-control-center"`, `bind: "mod+shift+h"`, `palette: true`, `slash: { name: "hivemind" }`) and `MenuItem` (`menu: "session.panel"`).

### 4.2 Two-Tab Side Panel Header & Layout

```text
┌─ [Project Switcher v]  branch@head_sha  ● Daemon  [↻] ───────┐
│  [1:Workstreams]   [2:Setup & Harnesses]                     │
├──────────────────────────────────────────────────────────────┤
│  Active tab body (scrollable, responsive flex layout)        │
└──────────────────────────────────────────────────────────────┘
```

#### Tab `1:Workstreams` (Default Landing Tab)
1. **Repo & Multi-Lane Receipt Truth Strip:** `branch@HEAD`, material dirty count (noise collapsed), active-only project staleness pill, multi-lane `ReceiptHealth` badge, truthful active count (`N active`), and conditional Prerequisite Alert Strip when daemon/Atlas/skills need setup.
2. **Quick Action Bar (All `busy` + `ctx.toast.show` Feedback):** `[Init / Refresh Atlas]` (`audit`), `[Run Impacted Tests]` (`test`), `[+ Fresh Session]`, `[Attach Warm-Up]`, and `[Stage Handoff Bundle]`.
3. **Active Workstreams, Nested Loops & Collapsible Trees:**
   - Top-level cards grouped by **`<workstream-slug>`** (`DevelopmentStage`, `MultiFactorStaleness` / `ConflictVerdict` pill, plus `[Reassign Workstream]` selector when `assignment_state === "ambiguous"`).
   - Expanding a Workstream reveals:
     - **Nested `WorkflowLoop`s:** `orchestration_pattern` (`/teamwork`, `/boost`, `/swarm`, `/workflow`) + `loop_kind` (`tdd`, `debug`, `review_remediate`, `uat`) + preflight/exit gate badges.
     - **Linked `LivingArtifact` Chain:** `PRD -> Epic -> Arch -> Spec -> Plan -> Ticket <-> GitHub #N` with `DocFactVerdict` (`CONTRADICTS_CODE` / `PARTIAL_DRIFT` callouts).
     - **`TurnAnchor` & Collapsible `D0..D3` `ExecutionTree`:** Human turn intent pivots + `DO NOT RE-PROPOSE` rejections alongside deduplicated canonical runs (`human title`, `actual model_ref`, `5-timestamp duration`, `TaskDispatch` prompt-anchor -> `DeliverableCard` links).
4. **Commits That Tell & Material Deltas:** Attributed `/atomic-git-commit` `CommitBatch`es with conventional summary + forensic trailers (`Ticket:`, `Issue:`, `ADR:`, `Verified-by:`) and collapsed noise deltas.

#### Tab `2:Setup & Harnesses` (Onboarding, Skills, Steward Co-Surface & Tucked Diagnostics)
- **Live Readiness Checklist:** Daemon health (`[Start Daemon]`), Code Atlas & Living Artifact status (`[Init / Refresh Atlas]`), `.agents/skills/**` 4-skill pack status (`[Install 4 Skills]`), accurate per-harness MCP config check (zero `eager: true`!), and `ADR-005` Hybrid ACP Registry (`sha256-verified | local-override | unpinned-upstream` + `Quarantined Harness`).
- **Stage B Live Streaming Session:** `[Run Agent Semantic Bootstrap]` launches and focuses a live session (`server.client.session.create({ location: { directory }, model?, agent? })` -> `ctx.tabs.open({ server: server.id, id }, { focus: true })` -> `server.client.session.prompt`).
- **`[Focus]` Behavior:** Opens the side panel reliably with toast feedback while staying overridable by active directory switching.
- **Tucked Diagnostics Modal (`[Ecosystem Diagnostics]`):** Optional developer-only modal displaying the `25`-object `hivemind doctor --ecosystem --strict` report (`control-plane.sqlite` + `vectors.sqlite` health), kept completely out of default tabs.
- **Steward Co-Surface Deep-Link (`ADR-004` / `ADR-008`):** `[Open ACP Harnesses Settings]` -> `ctx.layout.settings("steward-acp-harnesses")`. Never registers `steward-*` pages or `/acp-harnesses`, `/harnesses`, `/acp` commands.

---

## 5. `ComposerPill` Raw-Markdown `HandoffBundle` & `FileAttachment[]` Flow (`D-E4-4`)

The center OpenCode/Steward composer remains the sole prompt input surface:

1. **Quiet-When-Clean Default & 6-Signal Pulse:** Reads `screen.composer.model()` + Steward `kv` identity; stays quiet on `stay` and pulses on `suggest_split` or `strong_split` (`COMMIT_STAGE_CLOSED`, `STAGE_TRANSITION`, `INTENT_PIVOT`, `STALE_RESUMPTION`, `WINDOW_FATIGUE`, `MULTI_SLICE_SPLIT`) with plain-English rationale.
2. **Unsent-Composer-Image Notice:** Because `@opencode/plugin/gui` `Composer.text()` does not include unsent images currently sitting inside the source composer input box before send, `ComposerPill` displays an explicit inline hint (*"Sent session attachments & deliverables auto-bundle; drag any unsent composer image if attached before sending"*) while automatically carrying `100%` of sent session attachments.
3. **Separated SDK-Valid Actions (`busy` + Toast Feedback):**
   - **`[Split + Bundle Handoff]` (Direct Submit):**
     1. Captures `draftText = screen.composer.text()`.
     2. Requests `HandoffBundle` (`manifest_markdown <= 800` tok raw Markdown + durable SHA-256 `attachments[]`) from `main(ctx)` IPC — **never** calling `sanitizeHumanText()` on `MANIFEST.md` and **never** duplicating `draftText`.
     3. **Attachment Resilience Filter (`main-bridge.ts` / `ComposerPill`):** Before passing `files: fileAttachments` to `session.prompt`, verify each entry **both** exists on disk (`existsSync` + regular readable file via `statSync(p).isFile()` — preventing `opencode@v2` `SessionPrompt.readFileAttachment` `AttachmentError` from aborting the split if an attachment was GC'd) **and** matches OpenCode's supported MIME types (`image/*`, `application/pdf`, `text/plain` — preventing silent drops by `to-llm-message.ts`). All attachment paths/SHA-256 refs MUST remain listed in `MANIFEST.md` regardless of filter outcome.
     4. Calls `server.client.session.create({ location: { directory }, model?, agent?, metadata })` -> `ctx.tabs.open({ server: server.id, id }, { focus: true })`.
     5. Calls `server.client.session.prompt({ sessionID: id, text: manifestMarkdown + "\n\n" + draftText, files: filteredFileAttachments })` passing verified durable `file://` URIs via `@opencode/schema` **`PromptInput.Prompt.files` (`PromptInput.FileAttachment[]`)**.
     6. Clears source composer (`screen.composer.setText("")`) **only after `session.prompt` succeeds** and shows completion toast.
   - **`[Open Fresh Draft]` (Review Before Sending):** Calls `ctx.layout.draft({ server: server.id, directory, prompt: manifestMarkdown + "\n\n" + draftText })` (embedding durable local attachment paths in `MANIFEST.md` since `layout.draft` accepts `prompt: string` only).
   - **`[Continue Here + Attach Drift Summary]`:** Calls `screen.composer.attach(ComposerNote)` on the current `screen`.
   - **`[Switch Harness / Model]`:** Invokes `screen.composer.setModel` / `screen.composer.setVariant` on the current `screen`.
