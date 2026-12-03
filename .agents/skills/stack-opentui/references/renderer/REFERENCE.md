# Renderer

### JSX runtime

**Where:** `node_modules/@opentui/solid/jsx-runtime.js`
**Verify:** `rg -n 'from "@opentui/solid"|export function jsx' node_modules/@opentui/solid/jsx-runtime.js`
**Trap:** the subpath imports the bare renderer at `node_modules/@opentui/solid/jsx-runtime.js:1`; reading only this file does not establish the loaded main build. Resolve both specifiers.

### Intrinsics and props

**Where:** `node_modules/@opentui/solid/jsx-runtime.d.ts`
**Verify:** `rg -n 'IntrinsicElements|SelectProps' node_modules/@opentui/solid/jsx-runtime.d.ts`
**Trap:** Solid DOM JSX types are not terminal intrinsic tags, even when their element types appear assignable. This checkout selects the TUI namespace at `tsconfig.json:15`.

### Renderer implementation

**Where:** `node_modules/@opentui/solid/index.bun.js`
**Verify:** `rg -n 'componentCatalogue|mountSolidRoot' node_modules/@opentui/solid/index.bun.js`
**Trap:** the parallel Node build carries the same symbols (`node_modules/@opentui/solid/index.js:93,1423`), so a passing grep does not prove the Bun-selected build. Prove the conditional export using the command in `../../SKILL.md`.

### `markdown` intrinsic

**Where:** `node_modules/@opentui/core/renderables/Markdown.d.ts`
**Verify:** `rg -n 'streaming|tableOptions|renderBlock' node_modules/@opentui/core/renderables/Markdown.d.ts`
**Trap:** the `<markdown>` tag is core's `MarkdownRenderable` mapped through Solid (`node_modules/@opentui/solid/src/elements/catalogue.d.ts:43`); its options are declared in `@opentui/core`, so a prop search inside `@opentui/solid` comes up empty.
