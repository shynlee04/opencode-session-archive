---
kind: ticket
id: E31-01
uri: hm://coding-projects/hivemind-substrate/tickets/E31-01
phase: repo-git-first-core-and-zero-yaml-intel
title: ".dependency-cruiser.cjs Wave 1 Ratchet & test/boundaries.test.ts E3 Structural Gates"
status: engineering_verified
type: gate
owner: executor
spec_anchor: .planning/SPEC.md
slices: [VS-1]
requirements: [REQ-E3-12]
spec_requirements: [REQ-E3-12]
adr_anchors: [ADR-007]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: []
write_lease: [.dependency-cruiser.cjs, package.json, test/boundaries.test.ts]
file_surface: [.dependency-cruiser.cjs, package.json, test/boundaries.test.ts]
code_anchors: [.dependency-cruiser.cjs, package.json]
test_anchors: [test/boundaries.test.ts]
proves: "bun run lint:boundaries && bun test test/boundaries.test.ts && bun run typecheck"
validation_grep: "ACTIVE_WAVE|entrypoint-boundary|Tarjan|FORBIDDEN_STORE_LITERAL_CHECKS|steward @ .dependency-cruiser.cjs test/boundaries.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW-E3.md, .planning/research/RF-SUB-10-e3-architecture-remediation-and-patterns.md]
tdd: true
github_issue: null
---

# E31-01: `.dependency-cruiser.cjs` Wave 1 Ratchet & `test/boundaries.test.ts` E3 Structural Gates

## Requirements / user outcome

- **Requirements:** `REQ-E3-12` · **Slices:** `VS-1` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-007`
- **Outcome:** Establish the Wave 1 3-Wave Ratchet before any E3 production module is authored so legacy E2 directories stay frozen without breaking existing tests, while all new E3 depth-2 modules (`core`, `store`, `git-intel`, `cli`) + `packages/acp-contract/` obey strict acyclic DAG, depth-2 `lib/` encapsulation, `< 1,000` LOC ceiling, scoped empty-`catch {}` bans, `GLOSSARY.md`/schema doc-consistency checks, and Steward credential/store path bans.

## Scope / non-goals

- **Included:**
  - `.dependency-cruiser.cjs` (`PACKAGES_ROOT = "src"`, `ACTIVE_WAVE = 1` covering `core|store|git-intel|cli` + `packages/acp-contract/`, Rule 1 `pathNot: "^src/[^/]+/"`, `bun:*` + `electron` builtins via `doNotFollow: { path: ["node_modules", "^bun:", "^electron$"] }` + `core` ignore/rule targeting, `enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "require", "node", "default"], extensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"], extensionAlias: { ".js": [".ts", ".tsx", ".js"], ".jsx": [".tsx", ".jsx"] } }`, `tsPreCompilationDeps: "specify"`, `tsConfig: { fileName: "tsconfig.json" }`, `cache: false`).
  - `package.json` (`devDependencies["dependency-cruiser"] = "18.9.0"`, `"lint:boundaries": "node ./node_modules/.bin/depcruise --config .dependency-cruiser.cjs src packages index.ts test"`, `"prepublishOnly": "bun run typecheck && bun run lint:boundaries && bun run build && bun run test"`).
  - `test/boundaries.test.ts` (additive E3 gates scoped strictly to active E3 scope `^src/(?:core|store|git-intel|cli)/` + `^packages/acp-contract/` so legacy `src/daemon/` empty `catch {}` blocks and E2 cycles stay frozen without breaking Wave 1: scoped Tarjan SCC, scoped empty `catch {}` ban with `// intentional:` recovery exemption, `GLOSSARY.md`/schema doc-consistency check, retained `FORBIDDEN_STORE_LITERAL_CHECKS` + path-scoped Steward OAuth/credential ban; keep all E2 `CTL*` tests green in Wave 1).
- **Excluded (non-goals):**
  - Deleting or refactoring any legacy E2 directories (`src/{archive,changes,honeycomb,spine,viewports,governance,kb,registry,opencode,daemon,control,tui}` remain frozen until Wave 2/3).
  - Adding `"hivemind"` CLI `bin` or `"skills"` to `package.json` (serialized to `E31-05`).

## Blocked by

- None (first ticket on clean `HEAD eb29aaa`).

## Owner / write set

- **Owner role:** `executor` (`tdd` red -> green -> refactor)
- **Write lease:** `.dependency-cruiser.cjs`, `package.json`, `test/boundaries.test.ts`
- **Shared-write serialization:** Owns Wave 1 initialization of `package.json`, `.dependency-cruiser.cjs`, and `test/boundaries.test.ts` before `E31-02`..`E31-05`, `E32-04`, and `E33-03`.

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun run lint:boundaries && bun test test/boundaries.test.ts && bun run typecheck`
- **Failing direction (RED):** Fails if `bun run lint:boundaries` misses external imports into a Wave 1 probe `src/core/_probe/lib/impl.ts` (`entrypoint-boundary-*`), if `.dependency-cruiser.cjs` flags frozen legacy E2 directories during Wave 1, if `test/boundaries.test.ts` permits an empty `catch {}` without `// intentional:` or a synthetic Steward credential literal inside active E3 scope, or if existing E2 `CTL*` assertions regress in Wave 1.
- [x] `REQ-E3-12`: `.dependency-cruiser.cjs` (`ACTIVE_WAVE = 1`) installs `dependency-cruiser@18.9.0` via Node-invoked `lint:boundaries`, passes on clean tree, and fails RED when a temporary probe file outside `src/core/` imports `src/core/_probe/lib/impl.ts` (and returns PASS after probe removal).
- [x] `REQ-E3-12`: `test/boundaries.test.ts` adds active-E3-scoped Tarjan SCC, `< 1,000` LOC guard, scoped empty-`catch {}` ban (`// intentional:` exempt), `GLOSSARY.md`/schema consistency check, and Steward OAuth/credential path ban while keeping all E2 `CTL*` assertions green.
- [x] Verification: `bun run lint:boundaries && bun test test/boundaries.test.ts && bun run typecheck` passes with 0 errors.

## Runtime / UAT

- **Real journey:** Structural boundary ratchet prevents mudballs, circular imports, and `lib/` reach-ins from Wave 1 day one while keeping the pre-cutover E2 suite green.
- **Gate status:** `engineering_verified` (`bun run lint:boundaries` -> 0 violations across 151 modules / 864 deps + Step 6 probe pass -> `entrypoint-boundary-from-app` fail -> pass; `bun test test/boundaries.test.ts` -> 37 pass, 0 fail, 260 expect(); `bun run typecheck` -> exit 0; `bun run test` -> 355 pass, 1 skip, 0 fail, 5852 expect(); `node scripts/local-build.mjs list` -> exit 0; independent review `PASS`).
