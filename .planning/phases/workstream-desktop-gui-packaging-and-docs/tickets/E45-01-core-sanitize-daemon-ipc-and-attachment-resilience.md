---
kind: ticket
id: E45-01
uri: hm://coding-projects/hivemind-substrate/tickets/E45-01
phase: workstream-desktop-gui-packaging-and-docs
title: "src/core/lib/sanitize.ts, DaemonIpc E4 Extensions & Attachment Existence/MIME Filter"
status: done
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [E4.5]
requirements: [REQ-E4-10, REQ-E4-12]
spec_requirements: [REQ-E4-10, REQ-E4-12]
adr_anchors: [ADR-008, ADR-011]
domain_context_anchors: [GLOSSARY.md, .planning/UI-SPEC.md]
dependencies: [E44-03, E44-04]
write_lease: [src/core/lib/sanitize.ts, src/surfaces/gui-bridge.ts, src/surfaces/lib/gui/ipc-contract.ts, src/surfaces/lib/gui/main-bridge.ts, src/surfaces/lib/gui/response-mappers.ts, test/gui-ipc.test.ts]
file_surface: [src/core/lib/sanitize.ts, src/surfaces/gui-bridge.ts, src/surfaces/lib/gui/ipc-contract.ts, src/surfaces/lib/gui/main-bridge.ts, src/surfaces/lib/gui/response-mappers.ts, test/gui-ipc.test.ts]
code_anchors: [src/core/lib/sanitize.ts, src/surfaces/gui-bridge.ts, src/surfaces/lib/gui/ipc-contract.ts, src/surfaces/lib/gui/main-bridge.ts, src/surfaces/lib/gui/response-mappers.ts]
test_anchors: [test/gui-ipc.test.ts]
proves: "bun test test/gui-ipc.test.ts && tsc -p tsconfig.gui.json --noEmit && bun run lint:boundaries"
validation_grep: "reassignWorkstream|installSkills|getEcosystemDiagnostics|manifest_markdown|lazyNodeRequires @ src/surfaces/ test/gui-ipc.test.ts"
probe_anchors: [.planning/UI-SPEC.md, .planning/reviews/SPEC-REVIEW-E4.md]
tdd: true
github_issue: null
---

# E45-01: `src/core/lib/sanitize.ts`, `DaemonIpc` E4 Extensions & Attachment Existence/MIME Filter

## Requirements / user outcome

- **Requirements:** `REQ-E4-10`, `REQ-E4-12` · **Slice:** `E4.5` ([`.planning/SPEC.md`](../../../SPEC.md), [`.planning/UI-SPEC.md`](../../../UI-SPEC.md))
- **ADRs:** `ADR-008`, `ADR-011`
- **Outcome:** Upgrade `sanitize.ts` + `response-mappers.ts` for truthful multi-lane `ReceiptHealth` (`Failed (<scope>)`, `Timed out`, `Cancelled`, `Partial pass (targeted)`, `Stale (new edits/commits)`, `Verified @ <sha>`, `No receipt`) and active-only project staleness, extend `DaemonIpc` (`ipc-contract.ts` + `main-bridge.ts` + `gui-bridge.ts`) with E4 Workstream/Loop/Artifact/Diagnostics/Skill/Reassign contracts, keep `lazyNodeRequires` strictly `["node:child_process", "node:fs", "node:os", "node:path"]`, and implement existence + supported MIME (`image/*`, `application/pdf`, `text/plain`) filtering for `PromptInput.FileAttachment[]` while preserving raw-Markdown `manifest_markdown`.

## Scope / non-goals

- **Included:**
  - `src/core/lib/sanitize.ts`: multi-lane `ReceiptHealth` badge formatter (`timeout` -> `"Timed out"`, never `"Outdated"`) + active-only staleness formatter.
  - `src/surfaces/lib/gui/ipc-contract.ts`: extend `HubResponseSchema` (`workstreams`, `workflow_loops`, `living_artifacts`, `turn_anchors`, `task_dispatches`, `active_staleness`, `receipt_health`, `active_count`), `SetupReadinessResponseSchema` (`skills`, `diagnostics`), `StageHandoffPacketResponseSchema` (`manifest_markdown`, `bundle_path`, `attachments`), and add `reassignWorkstream`, `installSkills`, `wireHarnesses`, `getEcosystemDiagnostics`.
  - `src/surfaces/{gui-bridge.ts,lib/gui/{main-bridge,response-mappers}.ts}`: implement new IPC methods lazily using only `["node:child_process", "node:fs", "node:os", "node:path"]`, filter `attachments[]` via `existsSync` + `statSync(p).isFile()` + supported MIME (`image/*`, `application/pdf`, `text/plain`) without altering raw-Markdown `manifest_markdown` (zero `sanitizeHumanText()`).
  - `test/gui-ipc.test.ts`: IPC contract tests including missing-file/unsupported-MIME attachment filter resilience and raw-Markdown preservation.
- **Excluded (non-goals):** Solid-DOM tab/pill UI components (`E45-02`).

## Blocked by

- `E44-03`, `E44-04`

## Owner / write set

- **Owner role:** `executor`
- **Write lease:** `src/core/lib/sanitize.ts`, `src/surfaces/{gui-bridge.ts,lib/gui/{ipc-contract,main-bridge,response-mappers}.ts}`, `test/gui-ipc.test.ts`

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/gui-ipc.test.ts && tsc -p tsconfig.gui.json --noEmit && bun run lint:boundaries`
- **Failing direction (RED):** Fails if `timeout` formats as `"Outdated"`, if `manifest_markdown` passes through `sanitizeHumanText()`, if a GC'd/missing or `.zip` file passes into `PromptInput.FileAttachment[]` (risking `AttachmentError` on `session.prompt`), or if `main-bridge.ts` adds `node:url` or top-level `node:*` imports.
- [x] `REQ-E4-10`: `DaemonIpc` schemas & `main-bridge.ts` expose all E4 Workstream/Loop/Skill/Diagnostics/HandoffBundle methods cleanly with `lazyNodeRequires` strictly `["node:child_process", "node:fs", "node:os", "node:path"]`.
- [x] `REQ-E4-10`: `attachments[]` filters missing/unreadable files and unsupported MIMEs while keeping every path inside raw-Markdown `manifest_markdown`.
- [x] Verification: `bun test test/gui-ipc.test.ts && tsc -p tsconfig.gui.json --noEmit && bun run lint:boundaries` exits `0`.

## Runtime / UAT

- **Real journey:** Prevents `AttachmentError` crashes on split and preserves 100% raw-Markdown handoffs (`S3`, `J3`).
- **Gate status:** `engineering_verified`.
