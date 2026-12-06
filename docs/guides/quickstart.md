# Quickstart Guide — Hivemind Substrate

Get Hivemind Substrate running across OpenCode V2, Antigravity, Cursor, Claude Code, Codex, and Devin in under two minutes—without writing files into your repositories.

## Prerequisites

- **Bun `>= 1.4.5`** (required at runtime for `bun:sqlite` and the Hivemind CLI/daemon)
- **Node.js `>= 20`** (supported for `npx hivemind-substrate` and global `hivemind` launcher `bin/hivemind.mjs`)
- **Git** (`git` on `PATH`)

## 1. Install and wire everything in one command

Run the unified installer inside a project directory (or pass `--global` for user-wide setup):

```sh
npx hivemind-substrate                 # Project scope: ./opencode.json(c) + project harnesses + 4 skills
npx hivemind-substrate --global        # Global scope: ~/.config/opencode/opencode.json(c) + global harnesses + 4 skills
```

What this does idempotently:
1. Adds `{ "package": "hivemind-substrate" }` to `opencode.json(c)` (preserving JSONC comments, creating a `.bak` backup if modifying an existing file, and never setting `eager: true`).
2. Runs `hivemind setup` to wire launchd-safe `hivemind mcp-stdio` entries and lifecycle hooks into standalone harnesses (`.bak` backups created automatically).
3. Runs `hivemind setup-skills` to install the 4 bundled `.agents/skills/` workflows (`hivemind-workflow-init`, `hivemind-project-init`, `hivemind-breakdown-and-spec`, `hivemind-loop-and-memory`).

To inspect wiring without modifying any files:

```sh
npx hivemind-substrate --check
```

To wire only `opencode.json(c)` and skip standalone harnesses/skills:

```sh
npx hivemind-substrate --only-opencode
```

## 2. Verify the CLI outside a repo checkout

`bin/hivemind.mjs` resolves symlinks and `bun` automatically from any working directory:

```sh
cd /tmp
hivemind --help
```

If you install from a local checkout (`npm link` or global install), `hivemind` and `hivemind-substrate` work from any directory.

## 3. Optional: pre-cache local ONNX embeddings

Hivemind's MemPalace vector engine (`~/.hivemind/vectors.sqlite`) works 100% offline with zero downloads via FTS5 + trigram fallback, or uses local CPU ONNX (`Xenova/all-MiniLM-L6-v2` `q8`, ~23 MB) when cached:

```sh
hivemind models prefetch               # Download/verify quantized ONNX weights under ~/.hivemind/models/
hivemind models status                 # Check local cache status
```

## 4. Index a repository and run your first verification

```sh
cd /path/to/your-repo
hivemind init --repo .                 # Deterministic Stage A Code Atlas + LivingArtifact + CommitBatch scan
hivemind orient --repo .               # Cache-safe L0/L1 warm-up brief (<= 500 tok main / <= 450 tok subagent)
hivemind impact --repo . --paths src/  # Owning contracts, callers, tests, co-change & CONTRADICTS_CODE
hivemind search "session warmup"       # 4-signal relevance-gated hybrid Palace recall
hivemind run --repo . -- bun test      # Run tests and bind a VerificationReceipt to HEAD + dirty-tree digest
```

Notice that `git status` in your repository remains completely clean—all control-plane state lives in `~/.hivemind/` unless you opt into `--portable`.

## 5. Run the strict ecosystem health check

Verify all 25 SQLite objects (`control-plane.sqlite` + `vectors.sqlite`), foreign keys, indexed query plans, and Tunnels:

```sh
hivemind doctor --ecosystem --strict
```

## 6. Use the OpenCode Desktop Control Center

After reloading OpenCode Desktop:
1. Open the side panel with **`Ctrl/Cmd + Shift + H`** or **`/hivemind`**, or click the titlebar/bottom pulse strip to open the **Multi-Project Control Center** dialog.
2. **`1:Workstreams` (default tab):** Inspect active workstreams, nested `WorkflowLoop`s, linked `LivingArtifact` chains, collapsible `D0..D3` execution trees, `/atomic-git-commit` trailers, and multi-lane `ReceiptHealth` badges (`Verified @ <sha>`, `Partial pass (targeted)`, `Stale (new edits/commits)`, `Failed (...)`, `Timed out`).
3. **`2:Setup & Harnesses`:** Check daemon status, Code Atlas stage, the 4-skill pack, native harness MCP configs, the Hybrid ACP Registry, and the tucked **`[Ecosystem Diagnostics]`** modal.
4. **`ComposerPill`:** When a stage closes (`COMMIT_STAGE_CLOSED`), intent pivots, or context fatigues, click **`[Split + Bundle Handoff]`** to open a fresh linked session with a raw-Markdown `HandoffBundle` and verified `file://` attachments.
