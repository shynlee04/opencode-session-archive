---
id: TICKET-INDEX-E45
kind: ticket-index
uri: hm://coding-projects/hivemind-substrate/phases/workstream-desktop-gui-packaging-and-docs/TICKET-INDEX
title: "Ticket Index: Phase E4.5 — workstream-desktop-gui-packaging-and-docs"
status: planned
phase: workstream-desktop-gui-packaging-and-docs
date: 2026-12-06
---

# Ticket Index: Phase E4.5 — `workstream-desktop-gui-packaging-and-docs`

- **Specs:** [`.planning/SPEC.md`](../../SPEC.md) (`SPEC-E4-01`: `REQ-E4-10`, `REQ-E4-11`, `REQ-E4-12`), [`.planning/UI-SPEC.md`](../../UI-SPEC.md) (`UI-SPEC-E4-01`)
- **ADRs:** [`ADR-008`](../../architecture/ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md), [`ADR-011`](../../architecture/ADR-011-stage-boundary-auto-split-durable-handoff-bundles-and-workstream-gui.md)

## Dependency Graph & Frontier

```mermaid
graph TD
  E4501["E45-01: Core Multi-Lane Sanitize, DaemonIpc E4 Extensions, Main-Bridge & Attachment Existence/MIME Filter (REQ-E4-10, REQ-E4-12)"]
  E4502["E45-02: 2-Tab Workstream/Loop/Artifact Desktop Control Center, Demoted Diagnostics Modal, busy+Toasts & ComposerPill FileAttachment[] (REQ-E4-10, REQ-E4-12)"]
  E4503["E45-03: Unified Node/Bun CLI Launcher (bin/hivemind.mjs), Scripts/Package Cutover, Diátaxis Docs & Final E4 Closeout (REQ-E4-11, REQ-E4-12)"]
  E4501 --> E4502
  E4502 --> E4503
```

| ID | Title | Requirements | Depends on | Write Lease | Automated Check | Status |
|---|---|---|---|---|---|---|
| [`E45-01`](./tickets/E45-01-core-sanitize-daemon-ipc-and-attachment-resilience.md) | `src/core/lib/sanitize.ts`, `DaemonIpc` E4 Extensions & Attachment Existence/MIME Filter | `REQ-E4-10`, `REQ-E4-12` | `E44-03`, `E44-04` | `src/core/lib/sanitize.ts`, `src/surfaces/{gui-bridge.ts,lib/gui/{ipc-contract,main-bridge,response-mappers}.ts}`, `test/gui-ipc.test.ts` | `bun test test/gui-ipc.test.ts && tsc -p tsconfig.gui.json --noEmit && bun run lint:boundaries` | `todo` |
| [`E45-02`](./tickets/E45-02-workstream-2tab-gui-composer-pill-and-sandbox-gate.md) | `src/surfaces/gui.tsx` & `lib/gui/**` 2-Tab Workstream Control Center, `busy`+Toasts, `ComposerPill` `FileAttachment[]` & `J3`-GUI Gate | `REQ-E4-10`, `REQ-E4-12` | `E45-01` | `src/surfaces/{gui.tsx,lib/gui/{hub-tab,setup-tab,composer-pill,dialog,launcher,styles}.*}` *(retire `graph-tab.tsx` primary tab)*, `test/{gui-plugin,boundaries}.test.ts` | `bun test test/gui-plugin.test.ts test/boundaries.test.ts && tsc -p tsconfig.gui.json --noEmit && bun run build && bun run lint:boundaries` | `todo` |
| [`E45-03`](./tickets/E45-03-unified-cli-launcher-packaging-docs-and-e4-closeout.md) | Unified Node/Bun CLI Launcher (`bin/hivemind.mjs`), `setup` Cutover, Diátaxis Docs & Full E4 `prepublishOnly` Closeout | `REQ-E4-11`, `REQ-E4-12` | `E45-02` | `bin/{install,hivemind}.mjs`, `scripts/{build.ts,local-build.mjs}`, `package.json`, `README.md`, `STRUCTURE.md`, `docs/**`, `test/{cli-wave1,boundaries}.test.ts` | `bun run prepublishOnly && node scripts/local-build.mjs list` | `todo` |
