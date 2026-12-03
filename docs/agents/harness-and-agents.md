# Harness, Discovery & 5-Role Agent Alignment

Read this to see how `hivemind-substrate` bridges global and workspace rules, skills, permissions, local references, and the 5-role agent workflow across **Antigravity (App, IDE, CLI `agy`)**, **Gemini.app**, **OpenCode V2**, and peer coding harnesses.

## 1. Instruction & Skill Precedence

1. **Global:** `/Users/MAC/.agents/AGENTS.md` (symlinked at `~/.gemini/AGENTS.md`) + `/Users/MAC/.agents/skills/` + `/Users/MAC/.agents/rules/`.
2. **Workspace HQ:** `/Users/MAC/Documents/coding-projects/AGENTS.md` + `/Users/MAC/Documents/coding-projects/.agents/skills/` + `/Users/MAC/Documents/coding-projects/opencode.json` + `/Users/MAC/Documents/coding-projects/.opencode/agents/`.
3. **Project-local (closest wins):** `AGENTS.md` (plus nested `src/**/AGENTS.md`), `STRUCTURE.md`, `GLOSSARY.md`, `docs/agents/*.md`, `.planning/SPEC.md`, and `.agents/skills/`.

## 2. Antigravity `.git`-Boundary Bridge & `opencode.json` References

- Antigravity stops walking upward at `.git`. This repository bridges workspace HQ cleanly via `.agents/rules.json` (pointing to `/Users/MAC/Documents/coding-projects/AGENTS.md`) and `.agents/skills.json` (inheriting `/Users/MAC/Documents/coding-projects/.agents/skills.json`, elevating repo-local `stack-{opencode,opentui,bun,typescript}` pinned to `2.4.4`/`0.9.12`/`1.4.5`/`5.9.3`, and elevating HQ `ultra-principles`, `stack-zod`, `acp-*`, and `opencode-v2-*` skills using absolute paths only, zero `~/`).
- `opencode.json` inherits `plugins`, `agents`, `permissions`, and `experimental` cleanly from parent `/Users/MAC/Documents/coding-projects/opencode.json` (zero stale child `plugins` and zero stale local `.opencode/` shadowing) and declares **17** local references (`12` visible: `hivemind-steward`, `opencode-v2`, `opencode-v2-docs`, `opencode-plugins-docs`, `sdk-types`, `opentui-solid`, `opentui`, `acp-registry`, `acp-protocol`, `acp-ts-sdk`, `t3code`, `antigravity-cli`; `5` hidden diagnostic aliases: `opencode-host-log`, `opencode-host-storage`, `opencode-host-tool-output`, `opencode-host-repos`, `t3code-local-storage`).
- **Anti-drift warning:** Live host and installed packages are **`opencode v2.4.4`** (`5b84793faccfc258d866080ae3d9bdc3586c6ae9`), `@opentui/{core,solid}@0.9.12`, `solid-js@1.9.17`, `bun-types@1.4.5`, and `typescript@5.9.3`. Local cached `anomalyco/opencode@v2` (`4617210822`) lags `v2.4.4`; verify load-bearing contracts against installed `node_modules/@opencode/*@2.4.4` `.d.ts` + exact-tag raw reads + live `opencode.ai/docs`.
- **Read-only guardrails:** Never modify `/Users/MAC/.local/share/opencode/repos/**`, `~/.local/share/opencode/opencode.db`, `~/.t3/userdata/statev2.sqlite`, or sibling `../hivemind-steward-oc-devin-dev`.

## 3. 5-Role Agent Routing

Per `/Users/MAC/.agents/rules/subagent-model-policy.md`, every custom agent, `invoke_subagent`, `/run-workflow` worker, and `/swarm` worker defaults to **`inherit`** (inheriting the active parent frontier model, e.g., `Gemini 4 Neon (XHigh)`). Never downgrade to `flash`, `flash_lite`, or `gemini-4-hydrogen*` unless explicitly requested by the owner.

| Logical Role | Antigravity Custom Agent & Model | `invoke_subagent` Tier | OpenCode Mapping |
|---|---|---|---|
| `orchestrator` | `orchestrator` (`inherit` / parent frontier) | `inherit` (`mainAgent: true`) | `@ultra` |
| `planner` | `planner` (`inherit`) | `inherit` | `@general` |
| `executor` | `executor` (`inherit`) | `inherit` | `@general` / `@executor` |
| `researcher` | `researcher` (`inherit`) | `inherit` | `@researcher` / `@researcher-2` |
| `reviewer` | `reviewer` (`inherit`) | `inherit` | `@reviewer` / `@reviewer-2` (`@judge`) |

## 4. Repo-Local Skill & Verification Gates

- **Authoring & design:** `to-spec`, `spec-review`, `to-tickets`, `domain-modeling`, `codebase-design`, `product-manager`, `tdd`, `atomic-git-commit`, `agentmd-deep-init`.
- **Repo-local verified stack bundles:** `stack-opencode` (`2.4.4`), `stack-opentui` (`0.9.12`), `stack-bun` (`1.4.5`), `stack-typescript` (`5.9.3`), plus HQ `stack-zod`, `acp-v1-protocol`, `acp-v2-protocol`, `acp-v2-steward-guidelines`.
- **Protected paths:** Never mutate `../hivemind-steward-oc-devin-dev`, `~/.local/share/opencode/opencode.db`, `~/.t3/userdata/statev2.sqlite`, `*-rollback-*`, `.hivemind-extracted/`, or untracked session exports (`session-*.{json,md}`).
- **Verification commands:**
  - Full test suite (unit + prototypes): `bun test`
  - Unit/integration only: `bun run test`
  - Wave 2 prototypes: `bun run test:prototypes`
  - Typecheck (`typescript@5.9.3`): `bun run typecheck`
  - Bundle build: `bun run build`
  - Real-DB read-only opt-in: `ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts`
