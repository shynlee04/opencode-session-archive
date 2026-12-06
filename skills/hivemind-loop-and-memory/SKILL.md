---
name: hivemind-loop-and-memory
description: Operating guide for session warm-up, hybrid code and decision search, pre-edit impact checks, recording checkpoints and verification receipts, and clean git commit closure using Hivemind's 4 MCP tools and CLI.
---

# Hivemind Loop & Memory

Use Hivemind's progressive context workflow, local semantic + full-text search (`vectors.sqlite`), and **4 cross-platform MCP tools** (`hivemind_orient`, `hivemind_search`, `hivemind_traverse`, `hivemind_record`) alongside native disk and Git tools (`read`, `rg`, `glob`, `git`).

## 1. Fast Session Warm-Up (Main Sessions & Subagents)

- **Main Session (`<= 500` tokens):** Start with `hivemind_orient` (`mode: "main"`) or `hivemind warmup --repo <dir> --mode main` (or read `~/.hivemind/projects/<slug>/00-WARMUP.md`) to see the live Git status, verification receipt health, active workstreams, recent commits, rejected approaches (`DO NOT RE-PROPOSE`), and relevant prior/sibling sessions.
- **Spawning Subagents (`<= 450` tokens):** Call `hivemind_orient` with `mode: "subagent"`, `role`, `prompt_hint`, and `scope_paths` (or `hivemind warmup --mode subagent --role <role> --hint "<task>" --paths <csv>`) to surface owning module contracts, test commands, nested `AGENTS.md`/`GLOSSARY.md` constraints, known pitfalls, parent rejections, and overlapping sibling work.

## 2. Scoped Project Views & Impact Checks (`<= 800` tokens)

- Read `~/.hivemind/projects/<slug>/{modules,artifacts,loops,workstreams,deliverables,patterns}/*.md` directly with `read_file` or `rg`.
- Before editing shared modules, run `hivemind impact --repo <dir> --paths <p1,p2>` or invoke `hivemind_traverse` (`mode: "impact" | "lineage" | "artifacts" | "loops" | "tunnels"`).

## 3. Natural-Language Hybrid Search (`<= 800` tokens)

- Call `hivemind_search` (or `hivemind search "<query>" --repo <dir> [--room <module>] [--hall <category>] [--history]`) for relevance-gated semantic + BM25 + graph recall across past sessions, decisions, artifacts, and cross-project links. Local dense fallback embeddings work offline out of the box.
- Optionally run `hivemind models prefetch` to download the local quantized ONNX embedding model (~23 MB under `~/.hivemind/models/`) for higher semantic precision.

## 4. Recording Checkpoints, Gates & Clean Commits

- Call `hivemind_record` (`kind: "checkpoint" | "decision" | "pattern" | "receipt" | "loop_gate" | "workstream_reassign"`) to persist verified checkpoints, decisions, gate outcomes, and workstream updates.
- Keep Git commits atomic with traceable trailers (`Ticket:`, `Issue:`, `ADR:`, `Spec:`, `TDD:`, `Finding:`, `Verified-by:`).
- **Explicit-Only GitHub Sync:** Hivemind indexes trailers and issue references passively and never modifies remote GitHub issues without explicit approval.

## Exit Verification

Run verification and health checks before closing a slice or handoff:

```sh
hivemind run --repo <dir> -- <project-verification-command>
hivemind doctor --strict --json
hivemind orient --repo <dir> --json
```
