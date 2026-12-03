# Node compatibility

### Declaration boundary

**Where:** `node_modules/@types/node/fs.d.ts`
**Verify:** `rg -n 'watchFile|realpath|statSync' node_modules/@types/node/fs.d.ts`
**Trap:** a Node declaration is not proof of Bun behavior; the runtime and declarations are independently versioned (`node_modules/bun-types/index.d.ts:5`).

### Repository consumers

**Where:** `src/`
**Verify:** `rg -n 'from "node:(fs|crypto|path|os|url)"' src --glob '*.ts'`
**Trap:** filesystem/crypto evidence must bind to the selected real artifact, not a manifest label. Do not transfer former workspace polling tests or credential-fingerprint behavior to this repository without a matching caller.
