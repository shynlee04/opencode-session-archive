# Runtime

### Executable

**Where:** `bun` on PATH
**Verify:** `bun --version`
**Trap:** package declarations do not attest this binary; record binary version separately from `bun-types`. This refresh observed 1.4.3, not test behavior.

### Test preload

**Where:** `bunfig.toml`
**Verify:** `rg -n 'preload' bunfig.toml`
**Trap:** the repository gate must run from its root (`AGENTS.md`, Commands). The preload here is an export subpath at `bunfig.toml:2`, not the old workspace's absolute/direct path.

### Build owner

**Where:** `scripts/local-build.mjs`
**Verify:** `rg -n 'build|snapshot|external' scripts/local-build.mjs`
**Trap:** building/selecting a snapshot is not activating it in an existing TUI; coordinator-owned build/wiring follows green gates and writer release (`AGENTS.md`, Development binary updates).
