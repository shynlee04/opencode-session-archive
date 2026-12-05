---
id: ADR-007
kind: adr
uri: hm://coding-projects/hivemind-substrate/architecture/ADR-007
title: "Repo/Git-First Multi-Project Control Plane, Out-of-Repo Storage Custody & Adaptive Read-Only Cross-Harness Observation (D1, D2, D3)"
status: accepted
date: 2026-12-06
---

# ADR-007: Repo/Git-First Multi-Project Control Plane, Out-of-Repo Storage Custody & Adaptive Read-Only Cross-Harness Observation (`D1`, `D2`, `D3`)

- **Status / Approver:** `accepted` — Owner ratified underlying decisions `D1`, `D2`, and `D3` and accepted `ADR-007` on `2026-12-06` following independent `spec-review` Pass #2 **`PASS`** ([`SPEC-REVIEW-E3.md`](../reviews/SPEC-REVIEW-E3.md)) of [`.planning/SPEC.md`](../SPEC.md) (`SPEC-E3-01`).
- **Date:** 2026-12-06
- **Spec Linkage:** [`.planning/SPEC.md`](../SPEC.md) (`SPEC-E3-01`: `REQ-E3-01`, `REQ-E3-02`, `REQ-E3-03`, `REQ-E3-04`, `REQ-E3-05`, `REQ-E3-06`, `REQ-E3-07`, `REQ-E3-08`, `REQ-E3-12`)
- **Supersedes:**
  - [`ADR-001`](./ADR-001-three-layer-context-substrate.md) (retires raw E1 session-archive blob mirroring and per-repo `.session-archive/` custody)
  - [`ADR-002`](./ADR-002-step-watermark-valve-and-breadcrumb-handles.md) (retires `WorkingSetValve` in-place `event.messages` pruning, `FactBreadcrumb` tombstones, and `substrate.resolve`)
  - [`ADR-003`](./ADR-003-bun-native-codebase-structural-graph.md) (retires TS-only `Bun.Transpiler` AST skeletonizer, `PageRank` RepoMap, and `JIT_SKELETON_MARKER` read footers)
  - Partially supersedes [`ADR-004`](./ADR-004-hybrid-daemon-and-steward-coplugin-boundary.md) `DEC-01` (retires `E2.5` native language/vector engine assumptions — `web-tree-sitter`, `@ast-grep/napi`, `tsgo`/LSP, `sqlite-vec`/`setCustomSQLite()`, `EffectOutbox`, and per-repo `.session-archive/` custody — in favor of zero-AST polyglot Git intelligence and `~/.hivemind/control-plane.sqlite`)
  - `DEC-04` and `DEC-05` runtime-budget and YAML-readiness portions of [`ADR-006`](./ADR-006-dual-persona-ux-and-progressive-l1-l3-budget.md) (retires AST/PageRank `intel.*`, mandatory YAML `hm://` readiness gating, and OpenCode-only `codemode` tool routing)
- **Preserves:**
  - [`ADR-004`](./ADR-004-hybrid-daemon-and-steward-coplugin-boundary.md) `DEC-02` Option A (disjoint separate co-plugin custody with `hivemind-steward-oc-devin-dev`) and single-writer WAL discipline
  - [`ADR-005`](./ADR-005-acp-registry-hybrid-and-tiered-harness-rollout.md) (Hybrid ACP Registry discovery, explicit `quarantine.json` merge, client-resolved `RegistryHarnessId`, 3-state `ArtifactIntegrityVerdict`, zero-dependency `@hivemind/acp-contract`, and AST-enforced bans on forbidden private stores)
- **Evidence:** [`hivemind-substrate-first-principles-redesign.md`](./hivemind-substrate-first-principles-redesign.md), [`DECISION-PACKET-E3-REDESIGN.md`](../wayfinder/DECISION-PACKET-E3-REDESIGN.md), Wave 0 verification, Spikes `S1`, `S3`, `S4`.

## Context

Live production forensics across `~/.local/share/opencode/opencode.db`, both `.session-archive/index.sqlite` stores, `~/.gemini/antigravity*/`, and exported transcripts proved that anchoring `hivemind-substrate` (`109` active files / `42,492` LOC, `44` logical SQLite tables) on session transcripts inverted reality and actively harmed coding agents:

1. **KV Prefix Cache Destruction & Negative-ROI Tooling:** Across `56,825` tool calls, **`71/71` (`100%`)** of `substrate.*` invocations were `substrate.resolve` recovering local markdown files that `WorkingSetValve` pruned off disk (`0` calls to `intel`, `trace`, `recall`, `valve`, or `gov`; `0/213` follow-through on `JIT_SKELETON_MARKER` footers). In-place `event.messages` mutation invalidated a measured **`96.67%`** prompt prefix cache hit rate (`289,481,408` cached vs `9,983,533` uncached input tokens).
2. **Dead E2 Runtime & `281.8 MB` Single-Repo Mirror Bloat:** `hivemind-steward-oc-devin-dev/.session-archive/index.sqlite` reached **`281.8 MB`** (`281,755,648` B) of mirrored E1 raw parts, froze at `2026-11-14T12:31:47Z` behind bare `catch {}` blocks, and had **`0` rows** across all E2 tables.
3. **Corporate 4/4 Scale Failure Modes:** Real corporate monorepos (`100k–500k+` polyglot LOC, 4–5 engineers rebasing/squashing simultaneously, zero YAML frontmatter, Husky/lefthook hooks, 8 heterogeneous AI harnesses) cannot tolerate repo-root `.session-archive/` clutter, clobbered `core.hooksPath`, TS-only AST analyzers, or OpenCode-only `codemode` tools.
4. **Empirical Spike Constraints (`S1`, `S3`, `S4`):**
   - `S1` proved loopback HTTP MCP (`127.0.0.1`) is the sole transport accepted across all 5 Steward harnesses (`devin`, `cursor-agent`, `claude-agent-acp` advertise `mcpCapabilities.http: true`; `agy 1.5.24` accepts unadvertised HTTP MCP + `_meta: {"antigravity/alwaysLoad": true}`; `copilot` drops `stdio`).
   - `S3` disproved two naïve Antigravity assumptions: (a) plain `{ readonly: true }` fails `50/50` (`SQLITE_CANTOPEN (14)`) without `-shm`, while blind `mode=ro&immutable=1` skips uncommitted WAL frames (`100/125`) and hits `10 SQLITE_CORRUPT + 42 SQLITE_ERROR` under checkpointing; (b) `conversation_summaries.db` alone joins only `27/413` (`6.54%`) of live Steward `bindings/*` + `root-bindings/*` `foreignSessionID`s (vs `418` in the earlier snapshot including 5 non-binding/archived `kv` rows) because `antigravity-acp` stores `conversations/<uuid>.{db,meta}` without summary rows, and `conversation_parents` holds `0` rows.
   - `S4` benchmarked `opencode@v2` (`949,780` code LOC, `8,762` tracked files), proving that parallel `O(dirty)` receipt hashing (`47.8–49.6 ms` p95, `0` `.git/objects` pollution) decisively beats temp-index `git write-tree` (`67.75–80 ms` + dangling objects), and revealed that `git ls-files` emits submodule gitlinks (`160000`) and symlinks that throw `EISDIR` unless guarded by `lstatSync(p).isFile()`.

## Alternatives

### Storage & Observation Custody (`D1`)
1. **Option A — Stateless Git-Native CLI & Markdown:** Zero background state, but `2–8 s` per query on 500k LOC, no FTS5, no cross-repo live status, and no real-time Desktop GUI feed.
2. **Option B+ — Out-of-Repo Multi-Project Graph Daemon (`~/.hivemind/`) + Passive `.git/` Watch + Opt-In `--portable` Layer (Chosen):** Zero repo pollution by default, `< 15 ms` multi-project graph queries, disposable derived SQLite (`hivemind rebuild`), rebase/squash resilience via `patch-id`, and merge-safe opt-in team layer (`.hivemind/{map.md, decisions.jsonl, patterns.jsonl}` with `merge=union` + Git trailers).
3. **Option C — In-Repo `git notes` / Orphan Ledger Branch:** Causes painful multi-developer merge conflicts, breaks on rebase/squash, gets blocked by corporate ref protection rules, and remains blind to uncommitted edits and local runs.

### Legacy `E1`/`E2` Code Disposition (`D2`)
1. **Hard Delete on `main` Backed by Local Git Ref `archive/e2-baseline` (Chosen):** Eliminates `~28k` LOC of negative-ROI valve/AST/PageRank/codemode/mirror bloat directly across Waves 1–3 (`principle-subtract-before-you-add`), while `archive/e2-baseline` (`e00d212`) preserves instant rollback and forensic reference.
2. **`legacy/` Quarantine Directory (Rejected):** Doubles audit surface, risks stale imports, and adds zero runtime value once `archive/e2-baseline` is pinned.

### Antigravity Local Observation (`D3`)
1. **Hooks-Only Integration (Rejected):** Cannot observe retroactive multi-level `/teamwork` or `/boost` execution trees, cannot deduplicate Steward `foreignSessionID` runs, and misses `step_type = 23` CHECKPOINT summaries.
2. **Blind `{ readonly: true }` or Blind `immutable=1` SQLite Access (Rejected — Falsified by `S3`):** Fails `50/50` without `-shm` or corrupts/drops WAL frames under live writes.
3. **Authorized Fail-Soft Read-Only Observation via Adaptive Read-Only Opener (Chosen):** Matches the T3 Code read-only precedent in `test/boundaries.test.ts` while preserving AST bans on forbidden private stores; achieves `50/50` OK (`0` `SQLITE_BUSY`, `0` corrupt, `0` `-shm` created) and `97.58%` Steward FK deduplication.

## Decision

1. **Invert the Control Plane Around Repo + Git History (4 Layers, 16 Relational Tables + `hivemind_fts` = 17 Logical Objects):**
   - **Layer 0 (Immutable Reality Anchor — 5 tables):** `project`, `worktree`, `commit_batch`, `git_file_event`, `working_tree_delta`. Every `CommitBatch`, `CompactionEpoch`, and `VerificationReceipt` binds `(git_head_sha, worktree_tree_sha)`.
   - **Layer 1 (Polyglot Zero-YAML Intelligence — 3 tables):** `module_node` (manifest/build/CODEOWNERS driven, zero custom language AST), `repo_doc` (zero mandatory YAML frontmatter), `cochange_edge` (polyglot git temporal co-change). All file scanners guard `git ls-files` output with `lstatSync(p).isFile()` to skip gitlinks (`160000`) and symlinks.
   - **Layer 2 (Cross-Harness Trajectory Lenses — 5 tables + `hivemind_fts`):** `work_unit`, `execution_run` (including nullable `supersedes_run_id`), `foreign_run_link`, `compaction_epoch`, `graph_edge`, plus FTS5 virtual table `hivemind_fts`. Never mirror raw 200+ MB message/tool payloads; store thin normalized summaries and `native_uri` pointers.
   - **Layer 3 (Grounded Receipts & Self-Learning — 3 tables):** `verification_receipt`, `learned_pattern`, `retrospective_note` (discriminated by `kind [decision | retrospective]`, storing `hivemind_record(kind: "decision")` with `dec_*` IDs — indexed in `hivemind_fts` and projected 1:1 to/from opt-in `--portable` `.hivemind/decisions.jsonl` — alongside local `retro_*` operational notes). Auto-synthesize a `LearnedPattern` **only** when a failing receipt (`error_sig_normalized` on `module_id`) is followed on the same branch/`WorkUnit` by a passing receipt of the same command within a bounded repair diff (`<= 15` files, `<= 400` changed LOC).
   - **Programmatic ID Minting Only:** Canonical IDs (`prj_*`, `wu_*`, `run_*`, `ep_*`, `rcpt_*`, `pat_*`, `dec_*`, `retro_*`) are generated deterministically by daemon/CLI code, never invented by LLMs.
2. **Enforce Out-of-Repo Storage Custody (`D1`), Crash-Safe Single-Instance Daemon & Non-Mutating Git Observation:**
   - Default local state lives strictly under `~/.hivemind/` (`daemon.lock` `0600` single-instance lock, `daemon.json` `0600`, `token` `0600`, single-writer WAL `control-plane.sqlite`, and atomic temp-file-and-rename progressive-disclosure markdown views under `~/.hivemind/projects/<slug>-<sha8>/`). Startup reclaims stale-PID `daemon.lock`/`daemon.json` after crashes, graceful `SIGTERM`/`SIGINT` drains active writes + runs `PRAGMA wal_checkpoint(TRUNCATE)` + removes `daemon.json`/`daemon.lock`, and `hivemind rebuild` reconstructs `control-plane.sqlite` deterministically from `.git`, repo docs, optional `--portable` JSONL, and read-only harness stores.
   - Observe Git passively by watching `.git/{HEAD, logs/HEAD, refs/**, worktrees/*/HEAD, index}` (`500 ms` debounce) and running incremental `git rev-list <last>..HEAD`. Never modify `core.hooksPath`, never write `.git/hooks/*`, and never clobber existing Git hooks (`D1` pure passive watch).
   - During Stage A cold init (`500` commits via `--all --date-order`), compute `git patch-id --stable` synchronously for the newest `50` commits (`1.32 s` measured on `opencode@v2`) and backfill commits `51..500` asynchronously in the daemon to preserve rebase/amend/squash provenance (`is_reachable = 0, superseded_by_sha`).
   - Opt-in `--portable` team layer writes `.hivemind/{map.md, decisions.jsonl, patterns.jsonl}` (`merge=union` in `.gitattributes`) + standard Git trailers (`Work-Unit:`, `Harness:`, `Verified-By:`) strictly behind a mandatory fail-closed secret/PII scrubber (`REQ-E3-04`, exempting valid 40-char Git SHAs and 64-char structured SHA-256 digests).
3. **Adopt Parallel Method 1 `O(dirty)` Receipt Digest (`S4` Winner):**
   - Compute `VerificationReceipt` tree digests by running `git rev-parse HEAD^{tree}` in parallel with `git status --porcelain=v1 -z --no-renames` and hashing dirty code/test/config files with `Bun.CryptoHasher("sha256")`. Never run temp-index `git write-tree` (avoids dangling `.git/objects` pollution and cuts latency by ~35–60%).
4. **Authorize Fail-Soft Read-Only Antigravity Observation via Adaptive Read-Only Opener (`D3`, `S3`):**
   - Authorize strictly read-only inspection of:
     - `~/.gemini/{antigravity, antigravity-cli, antigravity-acp}/` (`conversation_summaries.db`, `conversations/<uuid>.{db,meta}`, `transcript.jsonl`, `scratch/teamwork/`), and
     - Steward isolated Antigravity trajectories strictly under `<osDataDir>/hivemind-steward-oc-devin/accounts/*/*/antigravity-acp/{conversation_summaries.db, conversations/*.{db,meta}, transcript.jsonl, scratch/teamwork/}` (where `<osDataDir>` defaults to `${XDG_DATA_HOME:-~/.local/share}/opencode`), plus on-demand `step_type = 23` CHECKPOINT decoding.
   - Explicitly **ban** reading Steward OAuth tokens, credentials, secrets, `auth-state*`, or any file outside that `antigravity-acp/` trajectory allowlist inside Steward `accounts/` directories.
   - Update `test/boundaries.test.ts` to enforce `{ readonly: true }` across all external SQLite opens in `src/observers/**` (covering `opencode.db`, authorized Antigravity paths, T3 Code `statev2.sqlite`, and the shared `Adaptive Read-Only Opener`) and enforce the Steward OAuth/credential ban, while keeping all 6 existing `FORBIDDEN_STORE_LITERAL_CHECKS` regexes (`.claude/projects/*.jsonl`, Cursor `state.vscdb`, `.codex/*.sqlite`, `.codex/sessions/*.jsonl`, `userdata/secrets`, `userdata/clerk`) strictly AST-banned.
   - **Mandatory Adaptive Read-Only Opener:** When `existsSync(dbPath + "-shm")` is true, open `new Database(dbPath, { readonly: true })` + `PRAGMA busy_timeout = 200` (falling back to ``new Database(`${pathToFileURL(dbPath).href}?mode=ro&immutable=1`, { readonly: true })`` on `SQLITE_CANTOPEN`); otherwise open the `pathToFileURL` `immutable=1` URI with `{ readonly: true }` (retrying once via `{ readonly: true }` + `busy_timeout = 200` if a live writer creates `-shm` mid-read). Never construct SQLite URIs with `encodeURI()`.
   - **Parent & FK Linkage Rules:** Resolve Antigravity parent edges via `COALESCE(NULLIF(cs.parent_conversation_id, ''), cp.parent_id)` and include `antigravity-acp/conversations/<uuid>.{db,meta}` + authorized Steward `accounts/*/*/antigravity-acp/` trajectories in FK matching to achieve `97.58%` Steward deduplication. Parse `step_type = 23` CHECKPOINT protobufs fail-soft with UTF-8 `<summary>` extraction fallback (`0` throws on schema drift/corruption).
5. **Replace OpenCode-Only `codemode` & `WorkingSetValve` with 4 Universal Loopback HTTP/stdio MCP + CLI Tools (`S1`):**
   - Serve `hivemind_orient` (`<= 600` tok deterministic cap, `_meta: {"antigravity/alwaysLoad": true}`), `hivemind_traverse` (`<= 800` tok), `hivemind_impact` (`<= 600` tok), and `hivemind_record` over `http://127.0.0.1:<port>/mcp` (Bearer `0600` token checked via `crypto.timingSafeEqual`, strict `127.0.0.1`/`localhost` `Host` validation, zero wildcard CORS, `fetch`-based SSE carrying `Authorization: Bearer` header rather than query-token `EventSource`) plus `hivemind mcp-stdio` fallback and matching `hivemind` CLI binary (`package.json` `"bin": { "hivemind": ... }`).
   - Permanently ban mid-session `event.messages` or `event.system[0]` mutation (`WorkingSetValve` retired; Wave 0 already disabled auto-arming by default); `src/surfaces/opencode/` retains thin `STEWARD_OWNED_PROVIDERS`, `shouldYieldCompaction`, and async `instructions.entry.put` helpers.
6. **Hard-Delete Retired E1/E2 Modules Across Waves 1–3 (`D2`):**
   - Delete `~28k` LOC of retired E1/E2 modules (`WorkingSetValve`, `substrate.resolve`, TS-only AST/PageRank/skeletons, raw E1 archive mirror, `codemode` router, 14-file hardcoded readiness, legacy `src/{archive,changes,control,governance,gui,honeycomb,kb,opencode,registry,spine,viewports}/` after salvage, and the `15`-file OpenTUI surface `tui.tsx` + `14` `src/tui/*.tsx` / `4,815` LOC) while salvaging proven primitives (`packages/acp-contract`, `src/spine/source.ts` UTF-16BE decoder, `src/changes/` SHA-256 hash-chain attribution, `src/honeycomb/cochange.ts` minus TS symbol edges, `src/governance/closeout-gate.ts`, `src/kb/error-patterns.ts`, `src/registry/acp-registry.ts`, `src/daemon/adapters/t3code.ts`, and `test/boundaries.test.ts` migrated to E3 DAG rules) into **7 acyclic deep modules** (`core`, `store`, `git-intel`, `observers`, `daemon`, `cli`, `surfaces`; `300–700` LOC target, `< 1,000` LOC hard ceiling), updating `package.json` and `scripts/build.ts` in lockstep.

## Consequences & Verification Evidence

- **Measured Scale & Performance (`S1`, `S3`, `S4`):**
  - Cold Stage A init on `opencode@v2` (`949,780` code LOC, `8,762` tracked files, `500` commits): **`1.32 s`** with 50-commit sync `patch-id` (`2.27 s` full 500), SQLite WAL footprint **`6.53 MB`** (vs `281.8 MB` legacy E1 single-repo mirror), orient query **`0.539 / 0.928 ms`** p50/p95, incremental 1-commit update **`21.41 ms`** p50 (`0.32 ms` WAL upsert).
  - Loopback HTTP MCP (`bun@1.4.5`, 2 repos, `292` files, `50` trials): cold **`0.726 ms`**, seq p50/p95 **`0.269 / 0.480 ms`**, `50x` concurrent p50/p95 **`7.237 / 7.317 ms`**, `0` errors.
  - Parallel `O(dirty)` receipt digest: **`47.8–49.6 ms`** p95 tracked+untracked (`20.66 ms` p95 tracked-only `-uno`, `0` `.git/objects` pollution).
  - Adaptive Read-Only Opener on Antigravity DBs: **`50/50` OK**, **`0` `SQLITE_BUSY`**, **`0` corrupt**, **`0` `-shm` created**, **`0.35–0.61 ms` p95**; Steward FK join **`403/413` (`97.58%`)**; `step_type=23` decoding **`15/15` (`100%`)** real DBs + **`0/6`** throws on adversarial protobufs.
- **Risks & Reversibility:**
  - Hard deletion on `main` is reversible via local Git ref `archive/e2-baseline` (`e00d212`).
  - `~/.hivemind/control-plane.sqlite` is explicitly disposable (`hivemind rebuild`), preventing silent schema-drift lock-in.
  - Antigravity schema changes degrade gracefully to UTF-8 `<summary>` fallback or Git-only Layer 0 observation without breaking core control-plane reads.
