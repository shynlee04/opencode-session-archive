---
kind: ticket
id: E43-05
uri: hm://coding-projects/hivemind-substrate/tickets/E43-05
phase: nested-loops-staleness-autosplit-and-handoff
title: "src/daemon/ & src/cli/ Engine B Pipeline, workstream reassign, E4.3 Doctor & J2/J3-Backend Proof"
status: todo
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [E4.3]
requirements: [REQ-E4-06, REQ-E4-07, REQ-E4-12]
spec_requirements: [REQ-E4-06, REQ-E4-07, REQ-E4-12]
adr_anchors: [ADR-010, ADR-011, ADR-012]
domain_context_anchors: [GLOSSARY.md, .planning/architecture/PRODUCT-REDESIGN-E4.md]
dependencies: [E43-04]
write_lease: [src/daemon/lib/poller.ts, src/daemon/lib/project-routes.ts, src/daemon/lib/record-ops.ts, src/cli/index.ts, src/cli/lib/commands-query.ts, src/cli/lib/commands-record.ts, src/cli/lib/parse.ts, src/cli/lib/render.ts, test/daemon-e3.test.ts, test/e2e-control-plane.test.ts]
file_surface: [src/daemon/lib/poller.ts, src/daemon/lib/project-routes.ts, src/daemon/lib/record-ops.ts, src/cli/index.ts, src/cli/lib/commands-query.ts, src/cli/lib/commands-record.ts, src/cli/lib/parse.ts, src/cli/lib/render.ts, test/daemon-e3.test.ts, test/e2e-control-plane.test.ts]
code_anchors: [src/daemon/lib/poller.ts, src/daemon/lib/project-routes.ts, src/daemon/lib/record-ops.ts, src/cli/index.ts, src/cli/lib/commands-record.ts]
test_anchors: [test/daemon-e3.test.ts, test/e2e-control-plane.test.ts]
proves: "bun run prepublishOnly"
validation_grep: "reassign|doctor --gc|HandoffBundle|assignment_state @ src/daemon/ src/cli/ test/"
probe_anchors: [.planning/architecture/PRODUCT-REDESIGN-E4.md, .planning/reviews/SPEC-REVIEW-E4.md]
tdd: true
github_issue: null
---

# E43-05: `src/daemon/` & `src/cli/` Engine B Pipeline, `workstream reassign`, `E4.3` Doctor & `J2`/`J3`-Backend Proof

## Requirements / user outcome

- **Requirements:** `REQ-E4-06`, `REQ-E4-07`, `REQ-E4-12` · **Slice:** `E4.3` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-010`, `ADR-011`, `ADR-012`
- **Outcome:** Wire Engine B end-to-end inside `src/daemon/` and `src/cli/`: automatic `Workstream` / `WorkflowLoop` / `TurnAnchor` / `TaskDispatch` / `HandoffBundle` distillation on poller + `/atomic-git-commit` attribution, `hivemind workstream reassign`, `hivemind doctor --gc` (30-day attachment prune), `E4.3` staged `hivemind doctor --ecosystem --strict` (live Layer 2), and end-to-end **Journey `J2`** (zero-commit Antigravity continuation) and **Journey `J3` (backend)** proofs.

## Scope / non-goals

- **Included:**
  - `src/daemon/lib/{poller,project-routes,record-ops}.ts`: continuous Engine B distillation, 6-factor staleness sweep, `/atomic-git-commit` attribution, 6-signal Auto-Split evaluation + `HandoffBundle` API endpoints (`/api/workstreams/reassign`, `/api/handoffs/stage`), and `loop_gate` / `workstream_reassign` / `workflow_init` record ops.
  - `src/cli/{index.ts,lib/{commands-query,commands-record,parse,render}.ts}`: `hivemind workstream reassign`, `hivemind doctor --gc`, and `E4.3` staged `doctor --ecosystem --strict`.
  - `test/{daemon-e3,e2e-control-plane}.test.ts`: full unmocked **Journey `J2`** & **Journey `J3` (backend)** behavioral suites (`S3`, `S5`–`S8`, `S12`).
- **Excluded (non-goals):** Local ONNX vector search & OpenCode `ctx.mcp.transform` (`E4.4`) or Desktop GUI (`E4.5`).

## Blocked by

- `E43-04`

## Owner / write set

- **Owner role:** `executor`
- **Write lease:** `src/daemon/lib/{poller,project-routes,record-ops}.ts`, `src/cli/{index.ts,lib/{commands-query,commands-record,parse,render}.ts}`, `test/{daemon-e3,e2e-control-plane}.test.ts`

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun run prepublishOnly`
- **Failing direction (RED):** Fails if 0-commit OpenCode debate + 3 uploads + 3 audits + 2 rejections fails to materialize `workstreams/<ws>.md` + `deliverables/*` for zero-commit Antigravity continuation (`J2`), if `/atomic-git-commit` trailer attribution drops below `90%`, or if `E4.3` `doctor --ecosystem --strict` fails Layer 2 connectivity.
- [ ] `REQ-E4-06` / `REQ-E4-07`: **Journey `J2`** and **Journey `J3` (backend)** pass unmocked in `test/e2e-control-plane.test.ts` (`>= 90%` commit attribution, mid-burst `TDD: red` non-split, `COMMIT_STAGE_CLOSED` `HandoffBundle` + attachments).
- [ ] `REQ-E4-05`: `E4.3` staged `hivemind doctor --ecosystem --strict` passes across Layers 0–2 with `0` orphans.
- [ ] Verification: `bun run prepublishOnly` exits `0`.

## Runtime / UAT

- **Real journey:** Proves zero-commit cross-harness continuation (`J2`) and full commit-attributed loop closure (`J3`-backend).
- **Gate status:** `todo`.
