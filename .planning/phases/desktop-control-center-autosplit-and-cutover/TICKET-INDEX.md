---
id: TICKET-INDEX-E33
kind: ticket-index
uri: hm://coding-projects/hivemind-substrate/phases/desktop-control-center-autosplit-and-cutover/TICKET-INDEX
title: "Ticket Index: Phase E3.3 — desktop-control-center-autosplit-and-cutover"
status: engineering_verified
phase: desktop-control-center-autosplit-and-cutover
date: 2026-12-06
---

# Ticket Index: Phase E3.3 — `desktop-control-center-autosplit-and-cutover`

- **Spec:** [`.planning/SPEC.md`](../../SPEC.md) (`SPEC-E3-01`: `REQ-E3-08`, `REQ-E3-09`, `REQ-E3-10`, `REQ-E3-11`, `REQ-E3-12`; `VS-4`)
- **UI Spec:** [`.planning/UI-SPEC.md`](../../UI-SPEC.md) (`UI-SPEC-E3-01`)
- **Blueprint:** [`CONTROL-PLANE-BLUEPRINT.md`](../../architecture/CONTROL-PLANE-BLUEPRINT.md)
- **Independent Review:** [`SPEC-REVIEW-E3.md`](../../reviews/SPEC-REVIEW-E3.md) (`PASS`)
- **ADRs:** [`ADR-007`](../../architecture/ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md), [`ADR-008`](../../architecture/ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md)

## Dependency Graph & Frontier

```mermaid
graph TD
  E3301["E33-01: GUI Build Config (effect@4.1.0, tsconfig.gui.json), Ipc.define(hivemind-substrate.daemon) & Electron main(ctx) Bridge (REQ-E3-10, REQ-E3-12)"]
  E3204 --> E3301
  E3302["E33-02: Desktop Control Center Views (src/surfaces/gui.tsx, 1:Hub, 2:Graph & DB, 3:Setup & Harnesses, Dialog, ComposerPill, D7-1 Shortcuts) (REQ-E3-10, REQ-E3-11)"]
  E3301 --> E3302
  E3303["E33-03: Wave 3 Cutover (scripts/build.ts, package.json, bin/install.mjs), Hard-Delete Legacy UI, Global .dependency-cruiser.cjs, R5 Global Wiring & Docs Refresh (REQ-E3-08..12, R5)"]
  E3302 --> E3303
```

| ID | Title | Requirements | Depends on | Write Lease | Automated Check | Status |
|---|---|---|---|---|---|---|
| [`E33-01`](./tickets/E33-01-gui-build-config-ipc-contract-and-main-bridge.md) | GUI Build Config (`effect@4.1.0`, `tsconfig.gui.json`), `Ipc.define("hivemind-substrate.daemon")` & Electron `main(ctx)` Bridge | `REQ-E3-10`, `REQ-E3-12` | `E32-04` | `package.json`, `tsconfig.json`, `tsconfig.gui.json`, `scripts/babel.d.ts`, `src/surfaces/lib/gui/{css.d.ts,styles.css,ipc-contract.ts,main-bridge.ts}`, `test/gui-ipc.test.ts` | `bun test test/gui-ipc.test.ts && tsc -p tsconfig.gui.json --noEmit && bun run typecheck` | `engineering_verified` |
| [`E33-02`](./tickets/E33-02-desktop-control-center-views-tabs-dialog-and-composer-pill.md) | Desktop Control Center Views (`src/surfaces/gui.tsx`, `1:Hub`, `2:Graph & DB`, `3:Setup & Harnesses`, `Dialog`, `ComposerPill`, `D7-1` Shortcuts) | `REQ-E3-10`, `REQ-E3-11` | `E33-01` | `src/surfaces/gui.tsx`, `src/surfaces/lib/gui/{dialog,hub-tab,graph-tab,setup-tab,composer-pill}.tsx`, `test/gui-plugin.test.ts` | `bun test test/gui-plugin.test.ts && tsc -p tsconfig.gui.json --noEmit` | `engineering_verified` |
| [`E33-03`](./tickets/E33-03-wave3-cutover-legacy-ui-delete-global-depcruise-r5-and-docs.md) | Wave 3 Cutover (`scripts/build.ts`, `package.json`, `bin/install.mjs`), Hard-Delete Remaining Legacy UI, Global `.dependency-cruiser.cjs`, `R5` Global-User Wiring & Docs Refresh | `REQ-E3-08`, `REQ-E3-09`, `REQ-E3-10`, `REQ-E3-12`, `R5` | `E33-02` | `scripts/build.ts`, `package.json`, `tsconfig.json`, `bin/install.mjs`, `.dependency-cruiser.cjs`, `test/boundaries.test.ts`, +docs +17 legacy UI files deleted | `bun run prepublishOnly && tsc -p tsconfig.gui.json --noEmit && node scripts/local-build.mjs list && node scripts/local-build.mjs build` | `engineering_verified` |
