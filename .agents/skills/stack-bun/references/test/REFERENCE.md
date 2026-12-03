# Test runner

### Builtin module

**Where:** `node_modules/bun-types/test.d.ts`
**Verify:** `rg -n 'spyOn|afterEach|mockRestore|setSystemTime' node_modules/bun-types/test.d.ts`
**Trap:** declarations establish available types, not runtime semantics or cleanup. Do not carry another repository's test counts or spy-leak repro forward as fresh 1.4.3 evidence.

### Actual test owners

**Where:** `test/`
**Verify:** `rg -n 'from "bun:test"|mockRestore|restoreAllMocks' test --glob '*.{ts,tsx}'`
**Trap:** a focused pass is not the root suite. Repository `AGENTS.md` requires root-cwd `bun test` plus `bun run typecheck`; neither was run by this documentation worker.
