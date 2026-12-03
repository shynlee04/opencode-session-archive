---
name: stack-bun
description: Walk tree for Bun runtime and the separately installed bun-types in hivemind-substrate. Use before trusting test-runner, preload, package resolution or Node compatibility evidence; keeps runtime observations distinct from declarations.
---

# Bun (`hivemind-substrate`)

## Pin

**Pin:** `stack:bun-types` `version:1.4.5` `runtime:1.4.5` `source:node_modules/bun-types+local-bun` `checked:2026-12-04`
**Schema:** 2
**Generator:** stack-synthesis

`version` is the locked package key `bun-types@1.4.5` (`tsconfig.json` `"types": ["bun-types"]`); `runtime` was observed directly via `bun --version` (`1.4.5`). Keep runtime observations and declaration checks distinct.

## Reading order

1. [Runtime](references/runtime/REFERENCE.md).
2. [Types](references/types/REFERENCE.md).
3. [Tests](references/test/REFERENCE.md).
4. [Node compatibility](references/node-compat/REFERENCE.md).

## Pointers

`stack-typescript`, `stack-opentui`, `stack-opencode`, `principle-prove-it-works`, `tdd`, `diagnosing-bugs`.
