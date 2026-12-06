---
kind: ticket
id: E44-04
uri: hm://coding-projects/hivemind-substrate/tickets/E44-04
phase: vector-memory-palace-warmup-mcp-and-skills
title: "src/cli/ (search, warmup, models prefetch), 4-Skill .agents/skills/** Pack, Full E4.4 Doctor & J4 Proof"
status: done
type: feature
owner: executor
spec_anchor: .planning/SPEC.md
slices: [E4.4]
requirements: [REQ-E4-08, REQ-E4-09, REQ-E4-12]
spec_requirements: [REQ-E4-08, REQ-E4-09, REQ-E4-12]
adr_anchors: [ADR-012, ADR-013]
domain_context_anchors: [GLOSSARY.md, .planning/architecture/PRODUCT-REDESIGN-E4.md]
dependencies: [E44-02]
write_lease: [src/cli/index.ts, src/cli/lib/commands-query.ts, src/cli/lib/commands-record.ts, src/cli/lib/commands-init.ts, src/cli/lib/mcp-stdio.ts, src/cli/lib/setup.ts, src/cli/lib/parse.ts, src/cli/lib/render.ts, skills/hivemind-workflow-init/SKILL.md, skills/hivemind-project-init/SKILL.md, skills/hivemind-breakdown-and-spec/SKILL.md, skills/hivemind-loop-and-memory/SKILL.md, test/e2e-control-plane.test.ts]
file_surface: [src/cli/index.ts, src/cli/lib/commands-query.ts, src/cli/lib/commands-record.ts, src/cli/lib/commands-init.ts, src/cli/lib/mcp-stdio.ts, src/cli/lib/setup.ts, src/cli/lib/parse.ts, src/cli/lib/render.ts, skills/hivemind-workflow-init/SKILL.md, skills/hivemind-project-init/SKILL.md, skills/hivemind-breakdown-and-spec/SKILL.md, skills/hivemind-loop-and-memory/SKILL.md, test/e2e-control-plane.test.ts]
code_anchors: [src/cli/index.ts, src/cli/lib/commands-query.ts, src/cli/lib/setup.ts, skills/hivemind-workflow-init/SKILL.md, skills/hivemind-project-init/SKILL.md, skills/hivemind-breakdown-and-spec/SKILL.md, skills/hivemind-loop-and-memory/SKILL.md]
test_anchors: [test/e2e-control-plane.test.ts]
proves: "bun run prepublishOnly"
validation_grep: "setup-skills|models prefetch|hivemind-workflow-init|hivemind-loop-and-memory @ src/cli/ skills/ test/"
probe_anchors: [.planning/architecture/PRODUCT-REDESIGN-E4.md, .planning/architecture/ADR-012-living-artifact-skills-nested-loops-and-ecosystem-laws.md]
tdd: true
github_issue: null
---

# E44-04: `src/cli/` (`search`, `warmup`, `models prefetch`), 4-Skill `.agents/skills/**` Pack, Full `E4.4` Doctor & `J4` Proof

## Requirements / user outcome

- **Requirements:** `REQ-E4-08`, `REQ-E4-09`, `REQ-E4-12` · **Slice:** `E4.4` ([`.planning/SPEC.md`](../../../SPEC.md))
- **ADRs:** `ADR-012`, `ADR-013`
- **Outcome:** Expose `hivemind search`, `hivemind warmup [--mode main|subagent]`, `hivemind models prefetch`, and `hivemind impact` CLI shorthand alongside the 4-tool stdio MCP bridge; author and bundle all **4 cross-platform `.agents/skills/**` skills** (`hivemind-workflow-init`, `hivemind-project-init`, `hivemind-breakdown-and-spec`, `hivemind-loop-and-memory`) installed via `hivemind setup-skills [--global | --project <dir>] [--check]`; pass full `E4.4` `hivemind doctor --ecosystem --strict` (`25`-object zero-orphan + `vectors.sqlite` + Tunnels) and **Journey `J4`** end-to-end.

## Scope / non-goals

- **Included:**
  - `src/cli/{index.ts,lib/{commands-query,commands-record,commands-init,mcp-stdio,setup,parse,render}.ts}`: `search`, `warmup`, `models prefetch`, `impact` shorthand, `setup-skills` installing all 4 skills atomically (removing stale E3-only MCP references like `hivemind_impact` from skill docs).
  - `skills/hivemind-workflow-init/SKILL.md`, `skills/hivemind-project-init/SKILL.md`, `skills/hivemind-breakdown-and-spec/SKILL.md`, `skills/hivemind-loop-and-memory/SKILL.md` (with mandatory `EQL-3` skill exit-gate commands and explicit-only GitHub sync policy `D-E4-6`).
  - `test/e2e-control-plane.test.ts`: full unmocked **Journey `J4`** + `S13` + `S14` tests (`4` skills installed, `0` noise rows, `PARTIAL_DRIFT`/`PRECEDENT_INVALIDATED`, `< 10 ms` Wing vector recall, `subagent <= 450` tok warm-up, `4`-tool MCP parity, full `E4.4` `doctor --ecosystem --strict`).
- **Excluded (non-goals):** Desktop GUI mirror (`E45-01`/`E45-02`) or external Node/Bun launcher wrapper (`E45-03`).

## Blocked by

- `E44-02`

## Owner / write set

- **Owner role:** `executor`
- **Write lease:** `src/cli/{index.ts,lib/{commands-query,commands-record,commands-init,mcp-stdio,setup,parse,render}.ts}`, `skills/hivemind-{workflow-init,project-init,breakdown-and-spec,loop-and-memory}/SKILL.md`, `test/e2e-control-plane.test.ts` *(disjoint from `E44-03`)*

## Acceptance (Nyquist-sampled)

- **Automated command:** `bun run prepublishOnly`
- **Failing direction (RED):** Fails if `hivemind setup-skills --project` installs fewer than `4` skills or references obsolete `hivemind_impact` MCP tool names, if `hivemind search` fails offline (`S13`), if `doctor --ecosystem --strict` fails `E4.4` Tunnel/`vectors.sqlite` checks, or if `Journey J4` assertions fail.
- [x] `REQ-E4-09`: `hivemind setup-skills --project` and `--global` install all 4 cohesive `.agents/skills/**` skills atomically (`--check` verifies parity).
- [x] `REQ-E4-08` / `REQ-E4-09`: **Journey `J4`** passes end-to-end in `test/e2e-control-plane.test.ts`, including full `E4.4` `hivemind doctor --ecosystem --strict` (`0` orphans across `25` objects).
- [x] Verification: `bun run prepublishOnly` exits `0`.

## Runtime / UAT

- **Real journey:** Delivers **Journey `J4`** standardized multi-level artifact ecosystem, local vector warm-up, and cross-harness 4-tool parity.
- **Gate status:** `engineering_verified`.
