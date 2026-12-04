---
id: STRUCTURE
kind: structure
uri: hm://coding-projects/hivemind-substrate/structure
title: "Structure — hivemind-substrate"
status: epic_e2_engineering_verified_uat_pending
updated: 2026-12-04
---

# Structure — `hivemind-substrate`

Maps the completed **Epic `E2` deep-module codebase** (`39,030` LOC across `99` active TypeScript/TSX source files in `index.ts`, `tui.tsx`, `src/**`, and `packages/acp-contract/**`, aligned on `@opencode/*@2.4.4`, `@opentui/*@0.9.12`, `solid-js@1.9.17`, `bun@1.4.5`, and `typescript@5.9.3`). All **9 / 9** legacy monoliths are split (`LEGACY_MONOLITH_ALLOWLIST = {}` — **`0` active files `>= 1,000` LOC** across `src/`, enforced by [`test/boundaries.test.ts`](./test/boundaries.test.ts)).

## 1. Completed Epic `E2` Deep-Module Architecture

```text
index.ts (11)                             # Server composition root
tui.tsx (527)                             # OpenTUI @0.9.12 Human Coordination Cockpit root
packages/acp-contract/                    # Zero-runtime-dep shared ACP/Steward seam (./acp-contract)
├── index.ts (4), registry-types.ts (189), events.ts (273), spellings.ts (176), steward-kv.ts (369)
src/
├── plugin.ts (124)                       # Thin OpenCode V2 server plugin shell
├── rpc.ts (576)                          # Zero-dep StandardSchemaV1 RPC contracts (SUBSTRATE + COCKPIT IDs)
├── cli.ts (574), cli-renderers.ts (595)  # Strict read-only CLI, daemon lifecycle, loud ValidationError
├── opencode/                             # OpenCode V2 wiring (type-only @opencode/* imports)
│   ├── tool-router.ts (569)              # 6 canonical codemode tools: substrate.{intel,trace,recall,resolve,valve,gov}
│   ├── lifecycle-hooks.ts (517)          # Steward-scoped hooks, <= 180-tok JIT footer, shared WeakMap onboarding
│   └── background-worker.ts (415)        # Async .writer.lock outbox drainer + Plugin.Cleanup abort
├── spine/                                # L4 host DB ingestion (read-only session_part + UTF-16BE Steward kv)
│   ├── index.ts (73), source.ts (581), part-normalizer.ts (482), delegation-extractor.ts (499), blob-sink.ts (367)
├── archive/                              # Core primitives, types, layout & compatibility barrels
│   ├── index.ts (964), types.ts (545), primitives.ts (439), layout.ts (17), snapshots.ts (1), spills.ts (1)
│   └── barrels: index-db.ts (33), normalize.ts (32), source.ts (27), valve.ts (95)
├── changes/                              # Live git + host-ledger SHA-256 attribution & 2-call trace
│   ├── host-ledger.ts (884), git.ts (803), hash-chain-solver.ts (579), model.ts (467)
│   └── evidence-classifier.ts (434), store.ts (287), changes-types.ts (286), trace.ts (220)
├── honeycomb/                            # L1 WAL DDL, outbox-repo, CodeLanguageAnalyzer, agent intel.*
│   ├── schema-ddl.ts (552), outbox-repo.ts (593), watermark-repo.ts (448), index.ts (10)
│   ├── analyzer-contract.ts (559), ts-bun-analyzer.ts (582), skeleton-renderer.ts (593), ast-skeleton.ts (81)
│   └── intel-queries.ts (495), intel-drift.ts (398), cochange.ts (986), pagerank.ts (944)
├── viewports/                            # Valve, context hook, compaction, provenance, 3-way RRF recall, brief
│   ├── valve-state.ts (593), context-hook.ts (587), blob-resolver.ts (591), brief.ts (586), index.ts (187)
│   ├── compaction-packet.ts (532), continuity-queries.ts (572), provenance-view.ts (582), continuity.ts (82)
│   └── digest-incremental.ts (581), digest-vibe.ts (568), rrf-recall.ts (518), semantic-digest.ts (64)
├── control/                              # Human Cockpit state, NL intent router, action dispatch, HandoffPacket
│   ├── cockpit-state.ts (563), intent-router.ts (545), action-dispatch.ts (582), handoff.ts (570)
├── registry/                             # Hybrid ACP Registry resolver (quarantine, 3-state integrity, dialects)
│   └── acp-registry.ts (594), dialect-router.ts (552)
├── governance/                           # L2 GovernanceReadiness, frontmatter hm:// graph, onboarding, closeout gate
│   ├── readiness.ts (390), frontmatter-graph.ts (586), onboarding.ts (299), closeout-gate.ts (559), index.ts (68)
├── kb/                                   # L3 grounded kb_error_pattern & opencode.json(c) reference pin-drift
│   └── error-patterns.ts (421), reference-pins.ts (452), index.ts (23)
├── tui/                                  # Zero-leak 4-tab Human Coordination Cockpit (zero bun:sqlite, zero any)
│   ├── cockpit-view.tsx (505), status.tsx (437), commands.tsx (323), panel.tsx (237), sidebar.tsx (224)
│   └── agents-tab.tsx (192), actions-tab.tsx (164), host-bridge.tsx (163), harnesses-tab.tsx (160), timeline-tab.tsx (132), view.tsx (10)
└── daemon/                               # Phase E2.5 single-writer WAL daemon, MCP, HTTP/WS replay, Tier-2 adapters
    ├── native-engines.ts (554), effect-worker.ts (390), server.ts (453), mcp.ts (467), daemon-ctl.ts (430), index.ts (5)
    └── adapters/: index.ts (541), t3code.ts (496), acp-generic.ts (464), codex.ts (422), claude-code.ts (400), cursor.ts (338)
```

## 2. Validated Wave 2 Evidential Prototypes (`prototype/`)

- `prototype/human-cockpit/` — Isolated spike validating the zero-leak 4-tab Human Coordination Cockpit, dynamic catalog NL router, `< 1,200`-tok handoff packet, and ACP Registry catalog (`8 pass`).
- `prototype/agent-intel-daemon/` — Isolated spike validating `session_part` + Steward `kv` ingestion, `< 2 ms` Steward-scoped context hook, agent-only `intel.*` + closeout gate, `setCustomSQLite` WAL + 50-reader stress, and ACP Registry security (`8 pass`).

## 3. Structural Boundary Invariants (Enforced by `test/boundaries.test.ts`)

1. **Zero monoliths:** `LEGACY_MONOLITH_ALLOWLIST = {}` — `0` active files `>= 1,000` LOC across `src/`; all new Epic `E2` modules stay strictly `< 600` LOC (barrels `< 150` LOC).
2. **Dual-persona UI isolation:** `tui.tsx` and `src/tui/**` NEVER import `bun:sqlite`, `src/archive/**`, `src/honeycomb/**`, or `src/plugin.ts`, and forbid mechanical telemetry tokens (`PageRank`, `GOD FILE`, `AST estimate`, `FRESH`/`SLICE`/`STALE`).
3. **Read-only query isolation:** Read-only query modules NEVER import writable SQLite initializers; all read queries open `{ readonly: true }` with zero cold-repo DB creation.
4. **Pure server plugin bundle:** `dist/session-archive.ts` contains `0` non-builtin runtime imports and `0` references to `src/daemon/`, `setCustomSQLite`, `web-tree-sitter`, `@ast-grep/napi`, or `sqlite-vec`.
5. **Host & forbidden-store protection:** Host stores (`~/.local/share/opencode/opencode.db`, `~/.t3/userdata/statev2.sqlite`, `~/.local/share/opencode/repos/**`) are strictly read-only (`t3code.ts` AST-locked to `{ readonly: true }`), and zero production files read forbidden `UNKNOWN / UNVERIFIED` private stores (`.claude/projects/*.jsonl`, `state.vscdb`, `.codex/*.sqlite`, `.codex/sessions/*.jsonl`, `userdata/secrets`, `userdata/clerk`).
