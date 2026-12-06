---
id: TICKET-INDEX-E31
kind: ticket-index
uri: hm://coding-projects/hivemind-substrate/phases/repo-git-first-core-and-zero-yaml-intel/TICKET-INDEX
title: "Ticket Index: Phase E3.1 — repo-git-first-core-and-zero-yaml-intel"
status: engineering_verified
phase: repo-git-first-core-and-zero-yaml-intel
date: 2026-12-06
---

# Ticket Index: Phase E3.1 — `repo-git-first-core-and-zero-yaml-intel`

- **Spec:** [`.planning/SPEC.md`](../../SPEC.md) (`SPEC-E3-01`: `REQ-E3-01`, `REQ-E3-02`, `REQ-E3-03`, `REQ-E3-04`, `REQ-E3-06`, `REQ-E3-07`, `REQ-E3-11`, `REQ-E3-12`; `VS-1`)
- **Blueprint:** [`CONTROL-PLANE-BLUEPRINT.md`](../../architecture/CONTROL-PLANE-BLUEPRINT.md)
- **Independent Review:** [`SPEC-REVIEW-E3.md`](../../reviews/SPEC-REVIEW-E3.md) (`PASS`)
- **ADRs:** [`ADR-007`](../../architecture/ADR-007-repo-git-first-control-plane-and-out-of-repo-storage.md), [`ADR-008`](../../architecture/ADR-008-desktop-control-center-steward-cosurface-and-auto-split.md)

## Dependency Graph & Frontier

```mermaid
graph TD
  E3101["E31-01: .dependency-cruiser.cjs Wave 1 Ratchet & test/boundaries.test.ts E3 Structural Gates (REQ-E3-12)"]
  E3102["E31-02: src/core/ Pure Browser-Safe Domain, IDs, Staleness, 4-Signal Auto-Split, Scrubber & Human Sanitizer (REQ-E3-01, REQ-E3-04, REQ-E3-06, REQ-E3-07, REQ-E3-11)"]
  E3101 --> E3102
  E3103["E31-03: src/store/ Out-of-Repo 16-Table + hivemind_fts SQLite WAL Store, Views & Rebuild (REQ-E3-01, REQ-E3-03)"]
  E3102 --> E3103
  E3104["E31-04: src/git-intel/ Passive .git/ Watch, CommitBatch/patch-id, O(dirty) Digest, Stage A/B & --portable (REQ-E3-02, REQ-E3-03, REQ-E3-04, REQ-E3-07)"]
  E3102 --> E3104
  E3103 --> E3104
  E3105["E31-05: src/cli/ Wave 1 Commands (init, rebuild, ingest-map, orient, traverse, impact, record, run, setup-skills) + Bundled Skill + Wave 1 Closeout (REQ-E3-01, REQ-E3-03, REQ-E3-04, REQ-E3-07, REQ-E3-12)"]
  E3103 --> E3105
  E3104 --> E3105
```

| ID | Title | Requirements | Depends on | Write Lease | Automated Check | Status |
|---|---|---|---|---|---|---|
| [`E31-01`](./tickets/E31-01-depcruise-ratchet-and-e3-structural-gates.md) | `.dependency-cruiser.cjs` Wave 1 Ratchet & `test/boundaries.test.ts` E3 Structural Gates | `REQ-E3-12` | none | `.dependency-cruiser.cjs`, `package.json`, `test/boundaries.test.ts` | `bun run lint:boundaries && bun test test/boundaries.test.ts && bun run typecheck` | `engineering_verified` |
| [`E31-02`](./tickets/E31-02-core-browser-safe-domain-ids-staleness-autosplit-and-scrubber.md) | `src/core/` Pure Browser-Safe Domain, IDs, Staleness, 4-Signal Auto-Split, Scrubber & Human Sanitizer | `REQ-E3-01`, `REQ-E3-04`, `REQ-E3-06`, `REQ-E3-07`, `REQ-E3-11` | `E31-01` | `src/core/index.ts`, `src/core/crypto.ts`, `src/core/lib/{ids,staleness,autosplit,scrubber,handoff,patterns,closeout,sanitize}.ts`, `test/core.test.ts` | `bun test test/core.test.ts && bun run lint:boundaries && bun run typecheck` | `engineering_verified` |
| [`E31-03`](./tickets/E31-03-store-out-of-repo-16-table-wal-views-and-rebuild.md) | `src/store/` Out-of-Repo 16-Table + `hivemind_fts` SQLite WAL Store, Views & Rebuild | `REQ-E3-01`, `REQ-E3-03` | `E31-02` | `src/store/index.ts`, `src/store/readonly.ts`, `src/store/lib/{ddl,wal,views,queries,fts,rebuild}.ts`, `test/store.test.ts` | `bun test test/store.test.ts && bun run lint:boundaries && bun run typecheck` | `engineering_verified` |
| [`E31-04`](./tickets/E31-04-git-intel-passive-watch-commit-batch-digest-scan-and-portable.md) | `src/git-intel/` Passive `.git/` Watch, `CommitBatch`/`patch-id`, `O(dirty)` Digest, Stage A/B & `--portable` | `REQ-E3-02`, `REQ-E3-03`, `REQ-E3-04`, `REQ-E3-07` | `E31-02`, `E31-03` | `src/git-intel/index.ts`, `src/git-intel/lib/{git-watch,commit-batch,delta-attr,cochange,project-scan,receipt-digest,portable}.ts`, `test/git-intel.test.ts` | `bun test test/git-intel.test.ts && bun run lint:boundaries && bun run typecheck` | `engineering_verified` |
| [`E31-05`](./tickets/E31-05-cli-wave1-commands-bundled-skill-and-wave1-closeout.md) | `src/cli/` Wave 1 Commands (`init`, `rebuild`, `ingest-map`, `orient`, `traverse`, `impact`, `record`, `run`, `setup-skills`) + Bundled Skill + Wave 1 Closeout | `REQ-E3-01`, `REQ-E3-03`, `REQ-E3-04`, `REQ-E3-07`, `REQ-E3-12` | `E31-03`, `E31-04` | `src/cli/index.ts`, `src/cli/lib/{parse,commands-init,commands-query,commands-record,setup,render}.ts`, `skills/hivemind-project-init/SKILL.md`, `package.json`, +2 more | `bun test test/cli-wave1.test.ts && bun run typecheck && bun run lint:boundaries && bun run build && bun run test && node scripts/local-build.mjs list` | `engineering_verified` |
