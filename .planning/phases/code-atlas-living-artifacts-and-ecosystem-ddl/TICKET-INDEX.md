---
id: TICKET-INDEX-E42
kind: ticket-index
uri: hm://coding-projects/hivemind-substrate/phases/code-atlas-living-artifacts-and-ecosystem-ddl/TICKET-INDEX
title: "Ticket Index: Phase E4.2 — code-atlas-living-artifacts-and-ecosystem-ddl"
status: planned
phase: code-atlas-living-artifacts-and-ecosystem-ddl
date: 2026-12-06
---

# Ticket Index: Phase E4.2 — `code-atlas-living-artifacts-and-ecosystem-ddl`

- **Spec:** [`.planning/SPEC.md`](../../SPEC.md) (`SPEC-E4-01`: `REQ-E4-04`, `REQ-E4-05`, `REQ-E4-12`)
- **Blueprint & Design:** [`CODEBASE-DESIGN-E4.md`](../../architecture/CODEBASE-DESIGN-E4.md), [`CONTROL-PLANE-BLUEPRINT.md`](../../architecture/CONTROL-PLANE-BLUEPRINT.md)
- **ADRs:** [`ADR-007`](../../architecture/ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md), [`ADR-009`](../../architecture/ADR-009-dual-engine-code-atlas-and-zero-ceremony-programmatic-projection.md), [`ADR-012`](../../architecture/ADR-012-living-artifact-skills-nested-loops-and-ecosystem-laws.md)

## Dependency Graph & Frontier

```mermaid
graph TD
  E4201["E42-01: Core 9-Family LivingArtifact Classifier, DocFactVerdict & EQL-1..5 Types (REQ-E4-05, REQ-E4-12)"]
  E4202["E42-02: Store 25-Object DDL + vectors.sqlite DDL, user_version < 4 Cutover, Blueprint & boundaries.test.ts Migration (REQ-E4-04, REQ-E4-05, REQ-E4-12)"]
  E4203["E42-03: Git-Intel Blob-SHA Polyglot Code Atlas, Two-Tier ModuleBoundary, Filtered CoChange & LivingArtifactScanner (REQ-E4-04, REQ-E4-05, REQ-E4-12)"]
  E4204["E42-04: Daemon Auto-Registration + CLI ignore & Staged doctor --ecosystem --strict + Journey J1 (REQ-E4-04, REQ-E4-05, REQ-E4-12)"]
  E4201 --> E4202
  E4202 --> E4203
  E4203 --> E4204
```

| ID | Title | Requirements | Depends on | Write Lease | Automated Check | Status |
|---|---|---|---|---|---|---|
| [`E42-01`](./tickets/E42-01-core-living-artifacts-doc-fact-and-eql-audit.md) | `src/core/` 9-Family `LivingArtifact` Classifier, `DocFactVerdict` & `EQL-1..5` Audit Types | `REQ-E4-05`, `REQ-E4-12` | `E41-04` | `src/core/{index.ts,lib/{living-artifacts,ecosystem-audit,scrubber,types}.ts}`, `test/core.test.ts` | `bun test test/core.test.ts && bun run lint:boundaries && bun run typecheck` | `todo` |
| [`E42-02`](./tickets/E42-02-store-25-object-ddl-migration-blueprint-and-boundaries.md) | `src/store/` 25-Object DDL (`control-plane.sqlite` `user_version=4` + `vectors.sqlite` DDL), `user_version < 4` Cutover & `CONTROL-PLANE-BLUEPRINT.md` + `boundaries.test.ts` Migration | `REQ-E4-04`, `REQ-E4-05`, `REQ-E4-12` | `E42-01` | `src/store/{index.ts,readonly.ts,lib/{ddl,vectors,queries,queries-atlas,queries-artifacts,rebuild,rebuild-atlas,views,ecosystem-audit}.ts}`, `.planning/architecture/CONTROL-PLANE-BLUEPRINT.md`, `test/{store,boundaries}.test.ts` | `bun test test/store.test.ts test/boundaries.test.ts && bun run lint:boundaries && bun run typecheck` | `todo` |
| [`E42-03`](./tickets/E42-03-git-intel-blob-atlas-modules-cochange-and-living-artifacts.md) | `src/git-intel/` Blob-SHA Polyglot Code Atlas, Two-Tier `ModuleBoundary`, Filtered CoChange & `LivingArtifactScanner` | `REQ-E4-04`, `REQ-E4-05`, `REQ-E4-12` | `E42-02` | `src/git-intel/{index.ts,lib/{module-scan,blob-atlas,living-artifacts,cochange,project-scan,git-watch,portable,path-safety}.ts}` *(retire `doc-scan.ts`)*, `test/git-intel.test.ts` | `bun test test/git-intel.test.ts && bun run lint:boundaries && bun run typecheck` | `todo` |
| [`E42-04`](./tickets/E42-04-daemon-autoreg-cli-doctor-strict-and-j1-gate.md) | `src/daemon/` & `src/cli/` Auto-Registration + `ignore`, Staged `doctor --ecosystem --strict` & `J1` Proof | `REQ-E4-04`, `REQ-E4-05`, `REQ-E4-12` | `E42-03` | `src/daemon/lib/{poller,project-routes}.ts`, `src/cli/{index.ts,lib/{commands-init,commands-query,parse,render}.ts}`, `test/cli-wave1.test.ts` | `bun run prepublishOnly` | `todo` |
