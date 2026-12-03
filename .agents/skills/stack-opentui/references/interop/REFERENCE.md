# Interop

### Preload selection

**Where:** `bunfig.toml`
**Verify:** `rg -n 'preload' bunfig.toml`
**Trap:** this checkout names `@opentui/solid/preload` at `bunfig.toml:2`, a subpath rather than a script path. The export condition matters: it lands on `node_modules/@opentui/solid/scripts/preload.js:2`, which installs the load transform. Root-cwd tests remain the repository gate.

### Solid transform

**Where:** `node_modules/@opentui/solid/scripts/solid-plugin.js`
**Verify:** `rg -n 'ensureSolidTransformPlugin|server\.js|solid\.js|store\.js' node_modules/@opentui/solid/scripts/solid-plugin.js`
**Trap:** a resolver reporting `solid-js` at `dist/server.js` cannot prove the loaded module stayed server-side: the plugin rewrites that exact specifier at load (`node_modules/@opentui/solid/scripts/solid-plugin.js:45-54`). Only rendered/reactive behavior settles that question.

### Peer identity

**Where:** `node_modules/@opentui/solid/package.json`
**Verify:** `rg -n 'solid-js|peerDependencies' node_modules/@opentui/solid/package.json`
**Trap:** the package declares peer `solid-js: ^1.9.12` (`node_modules/@opentui/solid/package.json:79`) while dev-pinning 1.9.16 (`:75`); this repository overrides the package's copy to 1.9.17 (`bun.lock:46-47`), matching the host catalog. Peer satisfaction is not runtime compatibility proof.
