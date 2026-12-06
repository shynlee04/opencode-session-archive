---
kind: ticket
id: E45-03
uri: hm://coding-projects/hivemind-substrate/tickets/E45-03
phase: workstream-desktop-gui-packaging-and-docs
title: "Unified Node/Bun CLI Launcher (bin/hivemind.mjs), setup Cutover, Diátaxis Docs & Full E4 prepublishOnly Closeout"
status: done
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [E4.5]
requirements: [REQ-E4-11, REQ-E4-12]
spec_requirements: [REQ-E4-11, REQ-E4-12]
adr_anchors: [ADR-011, ADR-012]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, .planning/SPEC.md]
dependencies: [E45-02]
write_lease: [bin/install.mjs, bin/hivemind.mjs, scripts/build.ts, scripts/local-build.mjs, package.json, README.md, STRUCTURE.md, docs/guides/quickstart.md, docs/reference/cli-and-mcp.md, test/cli-wave1.test.ts, test/boundaries.test.ts]
file_surface: [bin/install.mjs, bin/hivemind.mjs, scripts/build.ts, scripts/local-build.mjs, package.json, README.md, STRUCTURE.md, docs/guides/quickstart.md, docs/reference/cli-and-mcp.md, test/cli-wave1.test.ts, test/boundaries.test.ts]
code_anchors: [bin/install.mjs, bin/hivemind.mjs, scripts/build.ts, scripts/local-build.mjs, package.json]
test_anchors: [test/cli-wave1.test.ts, test/boundaries.test.ts]
proves: "bun run prepublishOnly && node scripts/local-build.mjs list"
validation_grep: "hivemind.mjs|setup-skills|doctor --ecosystem|hivemind_search @ bin/ package.json README.md docs/ test/cli-wave1.test.ts"
probe_anchors: [.planning/SPEC.md, .planning/UI-SPEC.md]
tdd: true
github_issue: null
---

# E45-03: Unified Node/Bun CLI Launcher (`bin/hivemind.mjs`), `setup` Cutover, Diátaxis Docs & Full E4 `prepublishOnly` Closeout

## Requirements / user outcome

- **Requirements:** `REQ-E4-11`, `REQ-E4-12` · **Slice:** `E4.5` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-011`, `ADR-012`
- **Outcome:** Ship a Node-or-Bun safe `hivemind` CLI entrypoint (`bin/hivemind.mjs`) that works reliably outside the repo checkout (`npx hivemind-substrate` / global install), unify `bin/install.mjs` + `setup` + `setup-skills` into one idempotent flow (zero `eager: true`), update `scripts/{build.ts,local-build.mjs}` & `package.json`, sync `STRUCTURE.md` & `README.md` + Diátaxis end-user/agent docs (`docs/guides/quickstart.md`, `docs/reference/cli-and-mcp.md`), and verify the complete Epic E4 `bun run prepublishOnly` + local wiring gates.

## Scope / non-goals

- **Included:**
  - `bin/hivemind.mjs` + `package.json` (`"bin": { "hivemind": "bin/hivemind.mjs", "hivemind-substrate": "bin/install.mjs" }`, `"files"` including `bin/hivemind.mjs` + all 4 `skills/*`): Node wrapper invoking Bun (`resolveLaunchdBunCommand` logic) cleanly with helpful message if Bun is absent, working from any external directory.
  - `bin/install.mjs` + `scripts/{build.ts,local-build.mjs}`: unified idempotent setup (`hivemind setup` + `hivemind setup-skills`) and updated snapshot manifest inputs.
  - `README.md`, `STRUCTURE.md`, `docs/guides/quickstart.md`, `docs/reference/cli-and-mcp.md`: Diátaxis onboarding & reference docs aligned to E4 (`4` MCP tools, `4` `.agents/skills/**`, `2`-tab GUI, `vectors.sqlite`, `hivemind doctor --ecosystem --strict`).
  - `test/cli-wave1.test.ts`: outside-repo `bin/hivemind.mjs --help` / `doctor --ecosystem --strict` / `setup-skills` smoke checks + `boundaries.test.ts` packaging parity alignment if `bin.hivemind` changes.
- **Excluded (non-goals):** Remote `git push`, `npm publish`, GitHub tracker writes, or sibling `hivemind-steward-oc-devin-dev` edits.

## Blocked by

- `E45-02`

## Owner / write set

- **Owner role:** `executor`
- **Write lease:** `bin/{install.mjs,hivemind.mjs}`, `scripts/{build.ts,local-build.mjs}`, `package.json`, `README.md`, `STRUCTURE.md`, `docs/{guides/quickstart,reference/cli-and-mcp}.md`, `test/{cli-wave1,boundaries}.test.ts`

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun run prepublishOnly && node scripts/local-build.mjs list`
- **Failing direction (RED):** Fails if `node bin/hivemind.mjs --help` fails outside the repo checkout, if `npx hivemind-substrate` skips `setup-skills` or emits `eager: true`, if `STRUCTURE.md` / `README.md` reference stale E3 `17`-object counts or `2:Graph & DB`, or if `bun run prepublishOnly` fails.
- [x] `REQ-E4-11`: `node bin/hivemind.mjs` executes cleanly outside the repo directory; `bin/install.mjs` unifies `setup` + `setup-skills` idempotently; Diátaxis docs & `STRUCTURE.md` match as-built E4.
- [x] `REQ-E4-12`: `bun run prepublishOnly` (`typecheck`, `lint:boundaries`, `build`, `test`) and `node scripts/local-build.mjs list` pass with `0` violations.
- [x] Verification: `bun run prepublishOnly && node scripts/local-build.mjs list` exits `0`.

## Runtime / UAT

- **Real journey:** Fresh user runs single-command install + `setup-skills` across harnesses and reaches `UAT_PENDING` for Epic E4.
- **Gate status:** `engineering_verified`.
