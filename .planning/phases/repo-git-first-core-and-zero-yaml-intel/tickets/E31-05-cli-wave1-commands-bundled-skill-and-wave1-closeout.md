---
kind: ticket
id: E31-05
uri: hm://coding-projects/hivemind-substrate/tickets/E31-05
phase: repo-git-first-core-and-zero-yaml-intel
title: "src/cli/ Wave 1 Commands (init, rebuild, ingest-map, orient, traverse, impact, record, run, setup-skills) + Bundled Skill + Wave 1 Closeout"
status: engineering_verified
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [VS-1]
requirements: [REQ-E3-01, REQ-E3-03, REQ-E3-04, REQ-E3-07, REQ-E3-12]
spec_requirements: [REQ-E3-01, REQ-E3-03, REQ-E3-04, REQ-E3-07, REQ-E3-12]
adr_anchors: [ADR-007]
domain_context_anchors: [GLOSSARY.md, STRUCTURE.md, .planning/architecture/CONTROL-PLANE-BLUEPRINT.md]
dependencies: [E31-03, E31-04]
write_lease: [src/cli/index.ts, src/cli/lib/parse.ts, src/cli/lib/commands-init.ts, src/cli/lib/commands-query.ts, src/cli/lib/commands-record.ts, src/cli/lib/setup.ts, src/cli/lib/render.ts, skills/hivemind-project-init/SKILL.md, package.json, test/cli-wave1.test.ts, .planning/phases/repo-git-first-core-and-zero-yaml-intel/UAT.md]
file_surface: [src/cli/index.ts, src/cli/lib/parse.ts, src/cli/lib/commands-init.ts, src/cli/lib/commands-query.ts, src/cli/lib/commands-record.ts, src/cli/lib/setup.ts, src/cli/lib/render.ts, skills/hivemind-project-init/SKILL.md, package.json, test/cli-wave1.test.ts, .planning/phases/repo-git-first-core-and-zero-yaml-intel/UAT.md]
code_anchors: [src/cli/index.ts, src/cli/lib/parse.ts, src/cli/lib/commands-init.ts, src/cli/lib/commands-query.ts, src/cli/lib/commands-record.ts, src/cli/lib/setup.ts, src/cli/lib/render.ts, skills/hivemind-project-init/SKILL.md, package.json]
test_anchors: [test/cli-wave1.test.ts]
proves: "bun test test/cli-wave1.test.ts && bun run typecheck && bun run lint:boundaries && bun run build && bun run test && node scripts/local-build.mjs list"
validation_grep: "#!/usr/bin/env bun|setup-skills|ingest-map|hivemind-project-init|hivemind @ src/cli/ skills/hivemind-project-init/SKILL.md package.json test/cli-wave1.test.ts"
probe_anchors: [.planning/reviews/SPEC-REVIEW-E3.md, .planning/research/RF-SUB-10-e3-architecture-remediation-and-patterns.md]
tdd: true
github_issue: null
---

# E31-05: `src/cli/` Wave 1 Commands (`init`, `rebuild`, `ingest-map`, `orient`, `traverse`, `impact`, `record`, `run`, `setup-skills`) + Bundled Skill + Wave 1 Closeout

## Requirements / user outcome

- **Requirements:** `REQ-E3-01`, `REQ-E3-03`, `REQ-E3-04`, `REQ-E3-07`, `REQ-E3-12` · **Slices:** `VS-1` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-007`
- **Outcome:** Ship the executable `"hivemind"` Wave 1 CLI (`src/cli/index.ts` with `#!/usr/bin/env bun` + `0755` mode, using explicit `.ts` imports so legacy `src/cli.ts` does not shadow) exposing `init`, `rebuild`, `ingest-map`, `orient`, `traverse`, `impact`, `record`, `run`, and `setup-skills` alongside bundled `skills/hivemind-project-init/SKILL.md` (`D7-2`), verify corporate-scale `opencode@v2` Stage A init (`< 5 s`, `< 15 MB` DB, `0` dirty files), and close Wave 1 (`VS-1`) with `UAT.md`.

## Scope / non-goals

- **Included:**
  - `src/cli/index.ts` (`#!/usr/bin/env bun`, `0755`) + `src/cli/lib/{parse,commands-init,commands-query,commands-record,setup,render}.ts`.
  - `skills/hivemind-project-init/SKILL.md` (bundled Stage B semantic bootstrap skill) and `setup-skills [--global | --project <dir>]` idempotent installer.
  - `package.json` (`bin["hivemind"] = "src/cli/index.ts"`, add `"skills"` to `"files"`).
  - `test/cli-wave1.test.ts` (all `setup-skills` tests isolated to temp `HOME`/`--project`, never touching real `~/`, plus `opencode@v2` scale gate when local cached ref is present using temp `HIVEMIND_HOME` only).
  - `.planning/phases/repo-git-first-core-and-zero-yaml-intel/UAT.md` (Wave 1 `ENGINEERING_VERIFIED` + `UAT_PENDING` checklist).
- **Excluded (non-goals):**
  - Wave 2 daemon/MCP/hook CLI subcommands (`mcp-stdio`, `daemon`, `hook`, `setup` — deferred to `E32-03`).
  - Modifying real `~/` or deleting legacy `src/cli.ts` (deferred to `E32-04`).

## Blocked by

- `E31-03`, `E31-04`

## Owner / write set

- **Owner role:** `executor` (`tdd` red -> green -> refactor)
- **Write lease:** `src/cli/index.ts`, `src/cli/lib/{parse,commands-init,commands-query,commands-record,setup,render}.ts`, `skills/hivemind-project-init/SKILL.md`, `package.json`, `test/cli-wave1.test.ts`, `.planning/phases/repo-git-first-core-and-zero-yaml-intel/UAT.md`
- **Shared-write serialization:** Advances `package.json` (`hivemind` bin + `skills` in `files`) after `E31-01` and before `E32-04`.

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun test test/cli-wave1.test.ts && bun run typecheck && bun run lint:boundaries && bun run build && bun run test && node scripts/local-build.mjs list`
- **Failing direction (RED):** Fails if `src/cli/index.ts` lacks `#!/usr/bin/env bun` or `0755` executable mode; if `hivemind init --repo <gitRepo> --json` dirties `git status` without `--portable` or fails idempotency; if `init` on a non-Git dir exits `0` or corrupts SQLite; if `ingest-map` exits `0` on hallucinated path/SHA; if `setup-skills` fails to install `skills/hivemind-project-init/SKILL.md` idempotently into isolated temp `HOME/.agents/skills/hivemind-project-init/SKILL.md`; or if extensionless imports collide with legacy `src/cli.ts`.
- [x] `REQ-E3-01` / `REQ-E3-03`: `hivemind init --repo <path> [--portable] [--json]`, `rebuild`, and `ingest-map --stdin` work idempotently, reject non-Git dirs and hallucinated Stage B paths/SHAs with non-zero exit, and pass the `opencode@v2` scale gate (`< 5 s`, `< 15 MB` DB, `0` dirty files).
- [x] `REQ-E3-04` / `REQ-E3-07`: `hivemind orient`, `traverse`, `impact`, `record`, and `run -- <cmd>` execute cleanly through `src/{core,store,git-intel}` and respect `--portable` scrubbing and `O(dirty)` verification receipts.
- [x] `REQ-E3-03` / `REQ-E3-12`: `hivemind setup-skills` installs `skills/hivemind-project-init/SKILL.md` idempotently in isolated temp dirs; `src/cli/index.ts` has `#!/usr/bin/env bun` + `0755`; full Wave 1 chain (`typecheck`, `lint:boundaries`, `build`, `test`, `local-build.mjs list`) passes green and `UAT.md` is authored.

## Runtime / UAT

- **Real journey:** Developer runs `hivemind init` on any repo (`opencode@v2` scale), inspects `~/.hivemind/projects/*/00-INDEX.md` and `hivemind orient`, and runs `hivemind run -- bun test` with clean `git status`.
- **Gate status:** `engineering_verified` (`bun test test/cli-wave1.test.ts` -> 8 pass, 0 fail, 107 expect() incl. `opencode@v2` Stage A init in `1983.32 ms`; `bun run typecheck` -> exit 0; `bun run lint:boundaries` -> 0 violations across 194 modules / 1059 deps; `bun run build` -> exit 0; `bun run test` -> 396 pass, 1 skip, 0 fail, 6466 expect() across 33 files; `node scripts/local-build.mjs list` -> exit 0; `UAT.md` authored `ENGINEERING_VERIFIED` / `UAT_PENDING`).
