# Promise plugin shape and hooks

### Server definition

**Where:** `node_modules/@opencode/plugin/dist/promise/plugin.d.ts`
**Verify:** `rg -n 'interface Context|interface Plugin' node_modules/@opencode/plugin/dist/promise/plugin.d.ts`
**Trap:** the bare export, Effect export and TUI export are different contexts. Establish the export first (`node_modules/@opencode/plugin/package.json`); this repository uses Promise, not Effect.

### Session, permission and tool hooks

**Where:** `node_modules/@opencode/plugin/dist/promise/{session,permission,tool}.d.ts`
**Verify:** `rg -n 'readonly hook|interface .*Hooks' node_modules/@opencode/plugin/dist/promise/{session,permission,tool}.d.ts`
**Trap:** a hook name from a sibling domain is not evidence that this domain supports it; read the selected declaration, not a remembered signature. Export identity is established by `node_modules/@opencode/plugin/package.json`.

### Provider inventory and model resolution

**Where:** `node_modules/@opencode/plugin/dist/promise/provider.d.ts`
**Verify:** `rg -n 'ProviderEditor|readonly models|reload' node_modules/@opencode/plugin/dist/promise/provider.d.ts`
**Trap:** declarations establish the client contract, not host resolution order. Follow `$OC/packages/core/src/model-resolver.ts` and `$OC/packages/core/src/tool/plugin/subagent.ts` for release-specific behavior; do not reuse an earlier witness as 2.4.3 runtime proof.

### Host-substituted runtime modules

**Where:** `node_modules/@opencode/plugin/dist/runtime-modules.js`
**Verify:** `rg -n 'runtimePackages|gui/' node_modules/@opencode/plugin/dist/runtime-modules.js`
**Trap:** loader substitutes only `effect` and `@opencode/plugin` (`runtime-modules.js:4`); other imports resolve from plugin `node_modules` and `gui/` is skipped (`:32-38`). Do not infer the 2.4.3 optional `vite`/`electron`/`vite-plugin-solid` peers (`package.json:92-95,107-118`) load in these lanes.

### VCS

**Where:** `node_modules/@opencode/plugin/dist/promise/vcs.d.ts`
**Verify:** `rg -n 'VcsScope|VcsDomain' node_modules/@opencode/plugin/dist/promise/vcs.d.ts`
**Trap:** this is not the repository's shell/git authority; reading a supported API grants no permission to call it (`AGENTS.md`, authorization gates).
