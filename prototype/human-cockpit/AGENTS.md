<!-- agents-md: class=leaf -->
# prototype/human-cockpit — Wave 2 Evidential Spike (Human Cockpit)

**Generated:** 2026-12-04

## OVERVIEW
Isolated Wave 2 UX spike proving the zero-leak 4-tab Human Coordination Cockpit, dynamic natural-language intent router, `< 1,200`-token handoff packet, and ACP Registry catalog (`index.ts` exports all state, intent, registry, and render seams). Not imported by production `src/`; domain terms live in root [`GLOSSARY.md`](../../GLOSSARY.md).

## KEY FILES & INTERFACES
| File | Role / Export |
|---|---|
| `prototype/human-cockpit/index.ts` | Public exports plus `--render`, `--script`, and `--catalog` CLI modes |
| `prototype/human-cockpit/types.ts` | Domain types for agents, timeline, actions, registry entries, and handoffs |
| `prototype/human-cockpit/state.ts` | Pure `createCockpitState` and `handleKeyInput` state machine |
| `prototype/human-cockpit/transitions.ts` | Approval, impacted-test, handoff, and pause transition handlers |
| `prototype/human-cockpit/intent.ts` | Dynamic `routeNaturalLanguageIntent` against live agents and registry catalog |
| `prototype/human-cockpit/registry.ts` | Read-only ACP Registry + `quarantine.json` + `.protocol-matrix` loader |
| `prototype/human-cockpit/render.ts` | Fixed-viewport (`100x32` / `120x36`) zero-leak frame renderer and footer pill |
| `prototype/human-cockpit/render-views.ts` | Tab body renderers (`1:Agents`, `2:Timeline`, `3:Actions`, `4:Harnesses`) |
| `prototype/human-cockpit/cockpit.test.ts` | Automated 8-test black-box verification suite |

## INVARIANTS & GOTCHAS
- **Zero Mechanical Leaks:** Never render PageRank floats, AST outlines, `[GOD FILE]`, `AST estimate`, `FRESH`/`SLICE`/`STALE`, or opaque `ses_` primary labels.
- **Dynamic Catalog Routing:** Never hardcode static agent/harness matchers; resolve targets dynamically against live `AgentRunSummary[]` and `RegistryHarnessEntry[]`.
- **Spike Scope:** Live `@opencode/client` mutations and `@opentui/solid` `KeymapLayer` bindings are gated in `CTL0-01` and `CTL1-01`.

## COMMANDS & VERIFICATION
```sh
bun test prototype/human-cockpit/
```
