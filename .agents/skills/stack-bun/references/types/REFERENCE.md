# Type surface

### Bun declarations

**Where:** `node_modules/bun-types/index.d.ts`
**Verify:** `rg -n 'reference' node_modules/bun-types/index.d.ts`
**Trap:** this repository selects `bun-types` directly (`tsconfig.json:10-12`), not the former workspace's `@types/bun` stub. Grep its referenced files, not a guessed isolated-store hash.

### Node declarations

**Where:** `node_modules/bun-types/package.json`
**Verify:** `rg -n '@types/node|typesVersions|version' node_modules/bun-types/package.json`
**Trap:** Bun's reference to Node types (`index.d.ts:5`) does not establish Node runtime behavior under Bun. The resolved declaration version is a separate lock entry.

### Compiler

**Where:** `node_modules/.bin/tsgo`
**Verify:** `node_modules/.bin/tsgo --version`
**Trap:** this is now repo-local, not a home/global compiler. See `stack-typescript` for the separate 5.9.3 package and native-preview gate pins.
