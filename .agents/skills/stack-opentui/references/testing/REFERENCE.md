# Testing

### Mount

**Where:** `node_modules/@opentui/solid/index.bun.js`
**Verify:** `rg -n 'var testRender|mountSolidRoot' node_modules/@opentui/solid/index.bun.js`
**Trap:** `testRender` builds the renderer, mounts, and returns the setup without drawing (`node_modules/@opentui/solid/index.bun.js:1487-1495`). Awaiting it does not attest a drawn frame; drive a frame before asserting, per repository `AGENTS.md`.

### Frame observation

**Where:** `node_modules/@opentui/core/testing/test-renderer.d.ts`
**Verify:** `rg -n 'renderOnce|waitForVisualIdle|captureCharFrame' node_modules/@opentui/core/testing/test-renderer.d.ts`
**Trap:** `renderOnce`, the frame-predicate/visual-idle waits and `captureCharFrame` are distinct checkpoints (`node_modules/@opentui/core/testing/test-renderer.d.ts:47,51,54`); an empty capture is not proof that a component rendered correctly.

### Repository callers

**Where:** `test/`
**Verify:** `rg -n 'testRender|renderOnce|captureCharFrame' test --glob '*.{ts,tsx}'`
**Trap:** the old bundle's debug-only/no-shipped-renderer claim came from another repository. These are the real public render tests (`test/support/drive.ts:7,11`, six files); no replacement smoke harness is authorized.
