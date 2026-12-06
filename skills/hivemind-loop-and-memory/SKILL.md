---
name: hivemind-loop-and-memory
description: Operating protocol for terminal-first L0-L3 memory, dual main/subagent warm-up, strict 4-tool cross-platform MCP, nested WorkflowLoops, and /atomic-git-commit closure.
---

# Hivemind Loop & Memory (Terminal-First + 4-Tool MCP Protocol)

Use Hivemind's 4-tier progressive disclosure (`L0 -> L3`), local quantized vector palace (`vectors.sqlite`), and strict **4-tool cross-platform MCP surface** (`hivemind_orient`, `hivemind_search`, `hivemind_traverse`, `hivemind_record`) alongside native shell/disk tools (`read`, `rg`, `glob`, `git`).

## 1. L0/L1 Dual Session Warm-Up (Main & Subagent)

- **Main Session (`<= 500` tok):** Start with `hivemind_orient` (`mode: "main"`) or `hivemind warmup --repo <dir> --mode main` (or read `~/.hivemind/projects/<slug>/00-WARMUP.md`) to see Git pulse, multi-lane receipt health, active `WorkflowLoop`s, recent attributed commits, `DO NOT RE-PROPOSE` rejections, and relevant prior/sibling session IDs with jump paths.
- **Spawning Subagents (`<= 450` tok):** Call `hivemind_orient` with `mode: "subagent"`, `role`, `prompt_hint`, and `scope_paths` (or `hivemind warmup --mode subagent --role <role> --hint "<task>" --paths <csv>`) to surface owning `ModuleBoundary` contracts, test commands, nested `AGENTS.md`/`GLOSSARY.md` rules, module `LearnedPattern` pitfalls, parent rejections, and overlapping sibling `DeliverableCard`s.

## 2. L2 Scoped Cards & Graph Traversal (`<= 800` tok)

- Read `~/.hivemind/projects/<slug>/{modules,artifacts,loops,workstreams,deliverables,patterns}/*.md` directly via `read_file` / `rg`.
- Before editing shared code, run `hivemind impact --repo <dir> --paths <p1,p2>` (CLI shorthand) or invoke `hivemind_traverse` (`mode: "impact" | "lineage" | "artifacts" | "loops" | "tunnels"`).

## 3. L3 Relevance-Gated Natural-Language Hybrid Recall (`<= 800` tok)

- Invoke `hivemind_search` (or `hivemind search "<nl query>" --repo <dir> [--wing <id>] [--room <id>] [--hall <hall>] [--history]`) for conceptual cross-session or cross-wing recall across verbatim drawers and dual `tunnel_structural` / `tunnel_similar` Tunnels (degrades seamlessly offline to FTS5 + trigram + structural RRF).
- Use `hivemind models prefetch` to pre-cache local quantized ONNX weights (~23 MB under `~/.hivemind/models/`).

## 4. Nested Loops, Explicit Gates & `/atomic-git-commit` Closure

- Use `hivemind_record` (`kind: "checkpoint" | "decision" | "pattern" | "receipt" | "loop_gate" | "workstream_reassign"`) for explicit high-trust gates and decisions.
- Land `/atomic-git-commit` batches with forensic trailers (`Ticket:`, `Issue:`, `ADR:`, `Spec:`, `TDD:`, `Finding:`, `Verified-by:`).
- **Explicit-Only GitHub Sync (`D-E4-6`):** Hivemind attributes trailers and GitHub issue handles passively; never mutate remote GitHub issues/labels without explicit authorization.

## Mandatory `EQL-3` Exit Gate

Run verification and full ecosystem strict audit before closing a slice or handoff:

```sh
hivemind run --repo <dir> -- <project-verification-command>
hivemind doctor --ecosystem --strict --json
hivemind orient --repo <dir> --json
```
