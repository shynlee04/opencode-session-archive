---
name: stack-opencode
description: Walk tree for hivemind-substrate's OpenCode V2 Promise, TUI and host contracts. Use before trusting plugin, client, config or host-source evidence; distinguishes installed dist files from exact-tag source and the moving reference cache.
---

# OpenCode V2 (`hivemind-substrate`)

## Pin

**Pin:** `stack:@opencode/plugin` `version:2.4.4` `source:node_modules/@opencode/plugin+anomalyco/opencode@v2.4.4` `checked:2026-12-04`
**Schema:** 2
**Generator:** stack-synthesis

Verified directly against installed `node_modules/@opencode/{plugin,client,theme}@2.4.4/dist/` and live `opencode v2.4.4` (`5b84793faccfc258d866080ae3d9bdc3586c6ae9`), paired with `@opentui/{core,solid}@0.9.12` and `solid-js@1.9.17`. Declared types and `>=2.4.0 <3` peers are not host runtime equivalence.

Run installed-file checks from the repository root (`dist/`, not upstream `src/`):

```sh
bun -e 'for (const s of ["@opencode/plugin", "@opencode/plugin/tui", "@opencode/client"]) console.log(s, import.meta.resolve(s))'
```

For exact-tag host source verification, bind `$OC`:

```sh
OC=https://raw.githubusercontent.com/anomalyco/opencode/5b84793faccfc258d866080ae3d9bdc3586c6ae9
```

The shared cached checkout at `/Users/MAC/.local/share/opencode/repos/github.com/anomalyco/opencode@v2` lags `v2.4.4` (`HEAD 4617210822`, newest cached tag `v2.4.2`). Treat it as read-only orientation; verify load-bearing contracts against installed `node_modules/@opencode/*@2.4.4/dist/` and `$OC`.

## Verified `2.4.4` Seams & Traps

- **Event subscriptions (`ctx.event.subscribe`):** Accepts `options?: { types?, signal?, onActivity? }` returning `AsyncIterable<SelectedEvent<...>>` (never pass a callback function). Valid session lifecycle event types include `"session.status"` and `"session.idle"` (there is no `"session.compacted"` event type; compaction uses `ctx.session.hook("compaction", ...)`).
- **Async keyed onboarding (`ctx.session.instructions.entry.put`):** Async `Promise<void>` taking `{ sessionID, key, value }`. Run on task/prompt/idle transitions before the next turn's synchronous `< 2 ms` `context` hook; never mutate `event.system[0]` mid-turn.
- **Compaction yield:** `SessionCompactionResult.native` replaces legacy `providerState`; yield immediately when `event.result !== undefined`.
- **TUI context & permissions:** `SlotMap` includes `"app"`, `"session.panel"`, `"sidebar.content"`, `"prompt.footer.status"`; `Data` includes `session.permission.list` and `job.list`; `ctx.client.permission.reply({ sessionID, requestID, decision })` handles approvals; `KeymapLayer` uses `enabled` / `target` focus predicates.

## Reading order

1. [Plugin contracts](references/plugin-contracts/REFERENCE.md): Promise server seam.
2. [TUI plugin](references/tui-plugin/REFERENCE.md): separate UI context.
3. [Host runtime](references/host-runtime/REFERENCE.md): exact-tag implementation.

### Documentation generations

**Where:** `$OC/services/site/src/docs/content/build/index.mdx`
**Verify:** `curl -fsSL "$OC/services/site/src/docs/content/build/index.mdx" | rg -n 'title|plugin'`
**Trap:** V2 docs live under `services/site/src/docs/content/**` at `v2.4.4` (pre-2.4 checkouts used `services/www/src/docs/content/**`).

## Pointers

`opencode-v2-build-and-plugin-sdk`, `opencode-v2-client-platform`, `stack-opentui`, `stack-bun`, `stack-typescript`, `principle-boundary-discipline`, `principle-prove-it-works`.
