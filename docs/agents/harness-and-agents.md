# Harness, Discovery & 5-Role Agent Alignment

Read this to see how `hivemind-substrate` bridges global and workspace rules, skills, permissions, local references, and the 5-role agent workflow across **Antigravity (App, IDE, CLI `agy`)**, **Gemini.app**, **OpenCode V2**, and peer coding harnesses.

## 1. Instruction & Skill Precedence

1. **Global:** `/Users/MAC/.agents/AGENTS.md` (symlinked at `~/.gemini/AGENTS.md`) + `/Users/MAC/.agents/skills/` + `/Users/MAC/.agents/rules/`.
2. **Workspace HQ:** `/Users/MAC/Documents/coding-projects/AGENTS.md` + `/Users/MAC/Documents/coding-projects/.agents/skills/` + `/Users/MAC/Documents/coding-projects/opencode.json` + `/Users/MAC/Documents/coding-projects/.opencode/agents/`.
3. **Project-local (closest wins):** `AGENTS.md` (plus nested `src/**/AGENTS.md`), `STRUCTURE.md`, `GLOSSARY.md`, `docs/agents/*.md`, `.planning/SPEC.md`, `.planning/UI-SPEC.md`, and `.agents/skills/`.

## 2. Antigravity `.git`-Boundary Bridge & `opencode.json` References

- Antigravity stops walking upward at `.git`. This repository bridges workspace HQ cleanly via `.agents/rules.json` (pointing to `/Users/MAC/Documents/coding-projects/AGENTS.md`) and `.agents/skills.json` (inheriting `/Users/MAC/Documents/coding-projects/.agents/skills.json`, elevating repo-local `stack-{opencode,bun,typescript}` pinned to `2.4.4`/`1.4.5`/`5.9.3`, and elevating HQ `ultra-principles`, `stack-zod`, `acp-*`, and `opencode-v2-*` skills using absolute paths only, zero `~/`).
- `opencode.json` inherits `plugins`, `agents`, `permissions`, and `experimental` cleanly from parent `/Users/MAC/Documents/coding-projects/opencode.json` and declares **17** local read-only references (`12` visible plus `5` hidden diagnostic aliases).
- **Anti-drift warning:** Live host and verified stack pins are **`@opencode/{plugin,client}@2.4.4`** (`5b84793faccfc258d866080ae3d9bdc3586c6ae9`), **`solid-js@1.9.17`**, **`effect@4.1.0`**, **`bun@1.4.5`** (`bun-types@1.4.5` excluded from browser `tsconfig.gui.json`), and **`typescript@5.9.3`**, with zero `@opentui/*` or `@opencode/theme` runtime dependencies. Verify load-bearing contracts against installed `node_modules/@opencode/*@2.4.4` `.d.ts` + exact-tag reads (`resolve-references.mjs inspect-ref`) + live `opencode.ai/docs`.
- **Read-only host guardrails:** Never write, `VACUUM`, or create `-shm`/`-wal` sidecars in `/Users/MAC/.local/share/opencode/repos/**`, `~/.local/share/opencode/**`, `~/.gemini/**`, `~/.t3/userdata/statev2.sqlite`, or sibling `../hivemind-steward-oc-devin-dev`.

## 3. 5-Role Agent Routing

Per `/Users/MAC/.agents/rules/subagent-model-policy.md`, every custom agent, `invoke_subagent`, `/run-workflow` worker, and `/swarm` worker defaults to **`inherit`** (inheriting the active parent frontier model, e.g., `Gemini 4 Neon (XHigh)`). Never downgrade to `flash`, `flash_lite`, or `gemini-4-hydrogen*` unless explicitly requested by the owner.

| Logical Role | Antigravity Custom Agent & Model | `invoke_subagent` Tier | OpenCode Mapping |
|---|---|---|---|
| `orchestrator` | `orchestrator` (`inherit` / parent frontier) | `inherit` (`mainAgent: true`) | `@ultra` |
| `planner` | `planner` (`inherit`) | `inherit` | `@general` |
| `executor` | `executor` (`inherit`) | `inherit` | `@general` / `@executor` |
| `researcher` | `researcher` (`inherit`) | `inherit` | `@researcher` / `@researcher-2` |
| `reviewer` | `reviewer` (`inherit`) | `inherit` | `@reviewer` / `@reviewer-2` (`@judge`) |

## 4. Repo-Local Skills, Protected Paths & Verification Gates

- **Authoring, architecture & hygiene:** `to-spec`, `spec-review`, `to-tickets`, `domain-modeling`, `codebase-design`, `setup-ts-deep-modules` (global `.dependency-cruiser.cjs` `ACTIVE_WAVE = 3` DAG enforced across all active modules and `test/`), `tdd`, `atomic-git-commit`, `agentmd-deep-init`.
- **Verified stack bundles:** Repo-local `stack-opencode` (`2.4.4`), `stack-bun` (`1.4.5`), `stack-typescript` (`5.9.3`), plus HQ `stack-zod`, `acp-v1-protocol`, `acp-v2-protocol`, `acp-v2-steward-guidelines` (zero OpenTUI dependencies; browser `tsconfig.gui.json` excludes `bun-types`).
- **Protected paths (never modify, stage, or delete):** `../hivemind-steward-oc-devin-dev`, `~/.local/share/opencode/**`, `~/.gemini/**`, `~/.t3/**`, `*-rollback-*`, `.hivemind-extracted/`, `.planning/notes-for-human-used-only/**`, `.planning/human-used-prompting/**`, untracked session exports (`session-*.{json,md}`), and local Git refs `archive/e2-baseline` (`e00d212`) and `archive/e2-gui-wip` (`1150534`). Permanently AST-banned private stores: `.claude/projects/*.jsonl`, `state.vscdb`, `.codex/*.sqlite`, `.codex/sessions/*.jsonl`, `userdata/{secrets,clerk}`, and Steward OAuth/credential/auth-state files.
- **Verification commands (`Epic E4` Rev 2 — `E4.1..E4.6`):**
  - Full release gate: `bun run prepublishOnly` (`typecheck` + `lint:boundaries` + `build` + `test`)
  - Unit, integration & E2E suites: `bun run test` (all `test/` + `test/boundaries.test.ts` `checkE4DocConsistency`; with `prototype/`: `bun run test:all`)
  - Typecheck (`typescript@5.9.3`): `bun run typecheck` (`tsc --noEmit && tsc -p tsconfig.gui.json --noEmit`)
  - Deep-module boundary lint: `bun run lint:boundaries` (global `.dependency-cruiser.cjs`, `ACTIVE_WAVE = 3`)
  - Bundle build & local snapshot: `bun run build` and `node scripts/local-build.mjs list`
  - Real-DB read-only opt-in smoke drive: `ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts`
  - Live ecosystem & wiring health check: `hivemind doctor --ecosystem --strict` (`25` canonical objects, `0` orphans, `with_vec > 0`)
