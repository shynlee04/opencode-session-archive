---
name: stack-typescript
description: Walk tree for hivemind-substrate's installed TypeScript 5.9.3 compiler and root tsconfig.json gate. Use before running or changing typecheck, or when compiler and lockfile versions appear inconsistent.
---

# TypeScript (`hivemind-substrate`)

## Pin

**Pin:** `stack:typescript` `version:5.9.3` `source:node_modules/typescript` `checked:2026-12-04`
**Schema:** 2
**Generator:** stack-synthesis

Pinned `typescript@5.9.3` in `package.json` `devDependencies` (replacing floating `"typescript": "latest"` which previously pulled experimental `7.0.2`). Run all commands from the repository root.

## Walk tree

### Gate selection

**Where:** `package.json`
**Verify:** `rg -n 'typecheck|typescript' package.json`
**Trap:** Always run `bun run typecheck` (`tsc --noEmit`) rather than global `tsc` or `bunx` which may resolve a different compiler version.

### Local compiler executable

**Where:** `node_modules/.bin/tsc`
**Verify:** `./node_modules/.bin/tsc --version`
**Trap:** Version check is not the typecheck gate; run `bun run typecheck` against root `tsconfig.json`.

### Root configuration

**Where:** `tsconfig.json`
**Verify:** `rg -n 'strict|types|include|jsxImportSource' tsconfig.json`
**Trap:** `tsconfig.json` uses `"types": ["bun-types"]` (matching `bun-types@1.4.5`) and includes `index.ts`, `src`, `tui.tsx`, `test`, `scripts`. Check `prototype/` separately with `--types bun-types` when editing spikes.

## Pointers

`stack-bun`, `stack-opencode`, `stack-opentui`, `principle-type-system-discipline`.
