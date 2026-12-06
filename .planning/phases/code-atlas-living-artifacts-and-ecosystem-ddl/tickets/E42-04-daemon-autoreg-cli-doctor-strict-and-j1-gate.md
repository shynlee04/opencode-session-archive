---
kind: ticket
id: E42-04
uri: hm://coding-projects/hivemind-substrate/tickets/E42-04
phase: code-atlas-living-artifacts-and-ecosystem-ddl
title: "src/daemon/ & src/cli/ Auto-Registration + ignore, Staged doctor --ecosystem --strict & Journey J1 Proof"
status: done
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [E4.2]
requirements: [REQ-E4-04, REQ-E4-05, REQ-E4-12]
spec_requirements: [REQ-E4-04, REQ-E4-05, REQ-E4-12]
adr_anchors: [ADR-007, ADR-009, ADR-012]
domain_context_anchors: [GLOSSARY.md, .planning/architecture/PRODUCT-REDESIGN-E4.md]
dependencies: [E42-03]
write_lease: [src/daemon/lib/poller.ts, src/daemon/lib/project-routes.ts, src/cli/index.ts, src/cli/lib/commands-init.ts, src/cli/lib/commands-query.ts, src/cli/lib/parse.ts, src/cli/lib/render.ts, test/cli-wave1.test.ts]
file_surface: [src/daemon/lib/poller.ts, src/daemon/lib/project-routes.ts, src/cli/index.ts, src/cli/lib/commands-init.ts, src/cli/lib/commands-query.ts, src/cli/lib/parse.ts, src/cli/lib/render.ts, test/cli-wave1.test.ts]
code_anchors: [src/daemon/lib/poller.ts, src/daemon/lib/project-routes.ts, src/cli/index.ts, src/cli/lib/commands-init.ts, src/cli/lib/commands-query.ts]
test_anchors: [test/cli-wave1.test.ts]
proves: "bun run prepublishOnly"
validation_grep: "doctor|ecosystem|ignore|impact @ src/cli/ src/daemon/ test/cli-wave1.test.ts"
probe_anchors: [.planning/architecture/PRODUCT-REDESIGN-E4.md, .planning/reviews/SPEC-REVIEW-E4.md]
tdd: true
github_issue: null
---

# E42-04: `src/daemon/` & `src/cli/` Auto-Registration + `ignore`, Staged `doctor --ecosystem --strict` & Journey `J1` Proof

## Requirements / user outcome

- **Requirements:** `REQ-E4-04`, `REQ-E4-05`, `REQ-E4-12` · **Slice:** `E4.2` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-007`, `ADR-009`, `ADR-012`
- **Outcome:** Wire multi-repo live auto-registration (`D-E4-2`, skipping `/tmp`, `*-rollback-*`, `.hivemind`) + `hivemind ignore <path>` mute control, upgrade `hivemind impact <path>` to serve `<= 800`-tok Engine A Code Atlas + nested `AGENTS.md`/`GLOSSARY.md` + `CONTRADICTS_CODE` warnings + test ownership, implement staged `hivemind doctor --ecosystem --strict` (`E4.2` stage verifying all 25 DDL objects, FKs, `0` unindexed `SCAN`s, declared registry, and live Layer 0/1 tables), and prove **Journey `J1`** on the local `opencode@v2` (`913k` LOC) checkout (`< 5 s` cold, `< 50 ms` inc).

## Scope / non-goals

- **Included:**
  - `src/daemon/lib/{poller,project-routes}.ts`: auto-register valid Git repos observed in live harnesses out-of-repo under `~/.hivemind/`, honoring ignored repo paths.
  - `src/cli/{index.ts,lib/{commands-init,commands-query,parse,render}.ts}`: add `hivemind ignore <path>` and `hivemind doctor --ecosystem --strict [--stage layer1|layer2|full]`, and wire `hivemind impact` / `init` to Engine A + `LivingArtifact` projections (`01-ATLAS.md`, `modules/*`, `artifacts/*`).
  - `test/cli-wave1.test.ts`: CLI tests + `J1` scale benchmark proof (`opencode@v2` when available locally).
- **Excluded (non-goals):** Nested `WorkflowLoop`s (`E4.3`) or vector search (`E4.4`).

## Blocked by

- `E42-03`

## Owner / write set

- **Owner role:** `executor`
- **Write lease:** `src/daemon/lib/{poller,project-routes}.ts`, `src/cli/{index.ts,lib/{commands-init,commands-query,parse,render}.ts}`, `test/cli-wave1.test.ts`

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun run prepublishOnly`
- **Failing direction (RED):** Fails if `/tmp` or `*-rollback-*` repos are auto-registered, if `hivemind ignore <path>` fails to mute re-indexing, if `hivemind impact` exceeds `800` tokens or misses nested `AGENTS.md`/`GLOSSARY.md` & `CONTRADICTS_CODE` warnings, or if `hivemind doctor --ecosystem --strict` exits `0` on an unindexed/orphan schema defect.
- [x] `REQ-E4-04`: `J1` completes cold Stage A + Code Atlas on `opencode@v2` in `< 5 s` (`2,797.82 ms`, `0` repo writes) and incremental 1–5 file update passes cleanly; `hivemind impact` returns `<= 800` tokens.
- [x] `REQ-E4-05`: `hivemind doctor --ecosystem --strict` exits `0` on clean Layer 0/1 + `25`-object DDL and non-zero on injected orphan/FK/SCAN defects.
- [x] Verification: `bun run prepublishOnly` passes with `0` errors (`typecheck` 0 errors, `lint:boundaries` 0 violations across 150 modules, `build` 0 errors, `test`: 201 pass, 1 skip, 0 fail).

## Runtime / UAT

- **Real journey:** Proves **Journey `J1`** end-to-end on Day-1 500k+ LOC corporate repositories.
- **Gate status:** `done`.
