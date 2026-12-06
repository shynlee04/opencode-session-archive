---
kind: ticket
id: E45-02
uri: hm://coding-projects/hivemind-substrate/tickets/E45-02
phase: workstream-desktop-gui-packaging-and-docs
title: "src/surfaces/gui.tsx & lib/gui/** 2-Tab Workstream Control Center, busy+Toasts, ComposerPill FileAttachment[] & J3-GUI Gate"
status: done
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [E4.5]
requirements: [REQ-E4-10, REQ-E4-12]
spec_requirements: [REQ-E4-10, REQ-E4-12]
adr_anchors: [ADR-008, ADR-011]
domain_context_anchors: [GLOSSARY.md, .planning/UI-SPEC.md]
dependencies: [E45-01]
write_lease: [src/surfaces/gui.tsx, src/surfaces/lib/gui/hub-tab.tsx, src/surfaces/lib/gui/setup-tab.tsx, src/surfaces/lib/gui/composer-pill.tsx, src/surfaces/lib/gui/dialog.tsx, src/surfaces/lib/gui/launcher.ts, src/surfaces/lib/gui/styles.css, test/gui-plugin.test.ts, test/boundaries.test.ts]
file_surface: [src/surfaces/gui.tsx, src/surfaces/lib/gui/hub-tab.tsx, src/surfaces/lib/gui/setup-tab.tsx, src/surfaces/lib/gui/composer-pill.tsx, src/surfaces/lib/gui/dialog.tsx, src/surfaces/lib/gui/launcher.ts, src/surfaces/lib/gui/styles.css, test/gui-plugin.test.ts, test/boundaries.test.ts]
code_anchors: [src/surfaces/gui.tsx, src/surfaces/lib/gui/hub-tab.tsx, src/surfaces/lib/gui/setup-tab.tsx, src/surfaces/lib/gui/composer-pill.tsx, src/surfaces/lib/gui/dialog.tsx]
test_anchors: [test/gui-plugin.test.ts, test/boundaries.test.ts]
proves: "bun test test/gui-plugin.test.ts test/boundaries.test.ts && tsc -p tsconfig.gui.json --noEmit && bun run build && bun run lint:boundaries"
validation_grep: "Workstreams|Setup & Harnesses|FileAttachment|reassignWorkstream|toast @ src/surfaces/ test/gui-plugin.test.ts"
probe_anchors: [.planning/UI-SPEC.md, .planning/research/RF-SUB-11-live-session-forensics-and-e3-premise-failure.md]
tdd: true
github_issue: null
---

# E45-02: `src/surfaces/gui.tsx` & `lib/gui/**` 2-Tab Workstream Control Center, `busy`+Toasts, `ComposerPill` `FileAttachment[]` & `J3`-GUI Gate

## Requirements / user outcome

- **Requirements:** `REQ-E4-10`, `REQ-E4-12` · **Slice:** `E4.5` ([`.planning/SPEC.md`](../../../SPEC.md), [`.planning/UI-SPEC.md`](../../../UI-SPEC.md))
- **ADRs:** `ADR-008`, `ADR-011`
- **Outcome:** Rebuild the OpenCode Desktop Control Center strictly around **2 primary tabs** (`1:Workstreams` default, `2:Setup & Harnesses`), deleting `graph-tab.tsx` as a primary tab (moving diagnostics to an opt-in modal inside `2:Setup & Harnesses`), rendering collapsible Workstream -> Nested `WorkflowLoop` -> `LivingArtifact` -> `TurnAnchor` -> `D0..D3` `ExecutionTree` -> attributed `/atomic-git-commit` `CommitBatch`es, active-only project staleness, multi-lane `ReceiptHealth` badges, per-action `busy` spinners + `ctx.toast.show` feedback on every button, and raw-Markdown `HandoffBundle` `ComposerPill` passing verified `PromptInput.FileAttachment[]` on `session.prompt` + unsent-composer-image notice.

## Scope / non-goals

- **Included:**
  - `src/surfaces/gui.tsx` + `src/surfaces/lib/gui/{hub-tab,setup-tab,composer-pill,dialog,launcher}.ts*` + `styles.css` *(retiring `src/surfaces/lib/gui/graph-tab.tsx`)*: 2-tab `Panel(region: "side", width: 480)`, `1:Workstreams` collapsible Workstream/Loop/Artifact/ExecutionTree + `[Reassign Workstream]`, `2:Setup & Harnesses` (`[Install 4 Skills]`, `[Wire Harnesses]`, `[Focus]` overridable by directory change, tucked `[Ecosystem Diagnostics]` modal, `steward-acp-harnesses` deep-link), `busy` + `ctx.toast.show` on every action, `ComposerPill` raw-Markdown `[Split + Bundle Handoff]` (`files: filteredFileAttachments`, source cleared only on success) + unsent-composer-image hint.
  - `test/{gui-plugin,boundaries}.test.ts`: Solid-DOM tests verifying **Journey `J3` GUI**, zero `2:Graph & DB` primary tab, zero banned mechanical strings, zero duplicated `draftText`, `PromptInput.FileAttachment[]` passing, and window-sandbox `new Function(...)` eval on `dist/gui-experimental.cjs`.
- **Excluded (non-goals):** CLI launcher wrapper or Diátaxis docs (`E45-03`).

## Blocked by

- `E45-01`

## Owner / write set

- **Owner role:** `executor`
- **Write lease:** `src/surfaces/{gui.tsx,lib/gui/{hub-tab,setup-tab,composer-pill,dialog,launcher,styles}.*}` *(deletes `graph-tab.tsx`)*, `test/{gui-plugin,boundaries}.test.ts`

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/gui-plugin.test.ts test/boundaries.test.ts && tsc -p tsconfig.gui.json --noEmit && bun run build && bun run lint:boundaries`
- **Failing direction (RED):** Fails if `2:Graph & DB` remains a primary tab, if `timeout` displays `"Outdated"`, if finished runs poison active repo staleness with `Behind (clean)`, if buttons lack `busy` + `ctx.toast.show`, if `ComposerPill` calls `sanitizeHumanText()` on `MANIFEST.md`, duplicates `draftText`, or drops `files: PromptInput.FileAttachment[]`, or if `dist/gui-experimental.cjs` fails window-sandbox eval.
- [x] `REQ-E4-10`: `1:Workstreams` and `2:Setup & Harnesses` pass all Solid-DOM behavioral checks (`J3`-GUI, active-only staleness, multi-lane badges, `busy`+toasts, `ComposerPill` `FileAttachment[]` + unsent-image notice).
- [x] `REQ-E4-12`: `graph-tab.tsx` is removed, `tsc -p tsconfig.gui.json --noEmit` exits `0` (`0 any`), and `dist/gui-experimental.cjs` passes strict window-sandbox eval.
- [x] Verification: `bun test test/gui-plugin.test.ts test/boundaries.test.ts && tsc -p tsconfig.gui.json --noEmit && bun run build && bun run lint:boundaries` exits `0`.

## Runtime / UAT

- **Real journey:** Delivers **Journey `J3` (GUI)** and clears Desktop Control Center visual/functional defects (`RF-SUB-11`).
- **Gate status:** `engineering_verified`.
