# Plugin configuration

### Config key versus runtime state

**Where:** `node_modules/@opencode/schema/dist/config/plugin.js`
**Verify:** `rg -n 'Plugins|Entry' node_modules/@opencode/schema/dist/config/plugin.js`
**Trap:** `node_modules/@opencode/schema/dist/plugin.js:1` is runtime plugin state, not the config-entry schema. The `config/` path segment disambiguates them; do not copy state fields into `opencode.json`.

### Owning root config

**Where:** `node_modules/@opencode/schema/dist/config.js`
**Verify:** `rg -n 'plugins:' node_modules/@opencode/schema/dist/config.js`
**Trap:** `https://opencode.ai/config.json` may reflect V1; use installed V2 schema (`config.js:107`) or exact-tag source. See V2-only policy in `opencode-v2-client-platform`.
