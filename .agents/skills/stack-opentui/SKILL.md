---
name: stack-opentui
description: Walk tree for hivemind-substrate's installed OpenTUI Solid renderer, Bun preload and frame tests. Use before trusting TUI render evidence or Solid module identity; distinguishes the Bun build, transformed imports and undrawn frames.
---

# OpenTUI (`hivemind-substrate`)

## Pin

**Pin:** `stack:@opentui/solid` `version:0.9.12` `core:0.9.12` `solid:1.9.17` `source:node_modules/@opentui/solid` `checked:2026-12-04`
**Schema:** 2
**Generator:** stack-synthesis

Verified directly against installed `node_modules/@opentui/{solid,core}@0.9.12` and `solid-js@1.9.17` (paired with `@opencode/{plugin,theme}@2.4.4`, with `package.json` overrides pinning `@opencode/theme > @opentui/core: 0.9.12` and `@opentui/solid > solid-js: 1.9.17`).

Run commands from the repository root to verify live Bun conditional exports:

```sh
bun -e 'for (const s of ["@opentui/solid", "@opentui/core/testing", "solid-js"]) console.log(s, import.meta.resolve(s))'
```

## Verified `0.9.12` Testing & Rendering Invariants

- **`nativeSceneVerify: true` default:** `testRender` enables `nativeSceneVerify: true` by default in `0.9.12`, throwing if retained paint diverges from full repaint. Keep layout/paint deterministic so frame tests pass without disabling verification.
- **Async teardown:** Prefer `await screen.dispose()` over legacy `screen.renderer.destroy()` in `try/finally` blocks.
- **Bun preload:** Keep `await import("@opentui/solid/preload")` before importing `.tsx` components in test files so Solid JSX transforms apply cleanly.

## Reading order

1. [Interop](references/interop/REFERENCE.md): preload and module identity.
2. [Testing](references/testing/REFERENCE.md): mount versus frame.
3. [Renderer](references/renderer/REFERENCE.md): JSX and declarations.

## Pointers

`stack-bun`, `stack-opencode`, `opentui`, `principle-prove-it-works`, `tdd`.
