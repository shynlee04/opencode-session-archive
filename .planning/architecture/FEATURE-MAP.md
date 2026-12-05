---
id: FEATURE-MAP
kind: architecture
uri: hm://coding-projects/hivemind-substrate/architecture/FEATURE-MAP
title: "Feature Map — hivemind-substrate (Historical E1 Forensic Audit)"
status: historical_e1
date: 2026-10-19
---

# Feature Map — `hivemind-substrate`

> **Disposition Banner (2026-12-06, Epic E3):** Historical `E1` forensic capability map (`2026-10-19`). Superseded by **Epic `E3`** ([`.planning/SPEC.md`](../SPEC.md) `SPEC-E3-01`, [`CONTROL-PLANE-BLUEPRINT.md`](./CONTROL-PLANE-BLUEPRINT.md), and [`hivemind-substrate-first-principles-redesign.md`](./hivemind-substrate-first-principles-redesign.md)). Preserved as primary evidence for retired `E1` defects.

Every distinct capability the plugin actually performs, decomposed so each can be judged on its own.
Each card answers: **what context** it operates on, **what for**, **what purpose** it serves, **when** it is
used, **what triggers** it, **who acts** on it, **what it produces**, **what it costs**, and **whether it
delivers**.

**Status vocabulary**
`WORKS` · `WORKS-BUT-UNUSED` (works, nobody calls it) · `PARTIAL` (works for a subset) ·
`FAILS` (does not deliver its stated purpose) · `DEAD` (declared, never populated, or populated, never reachable) ·
`UNVERIFIED` (not exercised by available evidence).

**Evidence base**
Live archive `/Users/MAC/Documents/coding-projects/hivemind-steward-oc-devin-dev/.session-archive/index.sqlite`
(1,009 sessions · 23,825 messages · 1,315 delegations · 68,057 tool calls · 9,225 FTS rows).
Transcripts `ses_ead1e4d2fffedglSPWcm1QJEz8` (880 msgs) and `ses_eae28df6fffenA7M2uEWJrLUHX` (171 msgs).
Research: `RF-SUB-01` (call forensics), `RF-SUB-02` (archive recall reality check), `RF-SUB-03` (premise attack).

**Actor key** — `ORCH` orchestrator/strategist agent · `DELEG` child delegate/worker agent · `HUMAN` human operator · `HOST` OpenCode runtime · `PLUG` the plugin itself, acting with no agent in the loop.

---

## Layer S — STORE

Writes only. No agent call. Nothing here can be "used" incorrectly because nothing here is exposed.

#### S1 · Incremental archive write — `persist()`
- **Context** read-only host `opencode.db` (`session_v2`, `session_message`, `kv`) + shadow snapshot repos + external spill dirs.
- **For** turning live session history into a durable, queryable local ledger.
- **Serves** the promise that nothing a session ever did is lost.
- **Used when** automatically, on every idle/compacted event and on every substrate tool call (see A7).
- **Trigger** `ctx.event.subscribe` idle/compacted · `ensureSyncedDb` · manual `archive.persist`.
- **Actor** `PLUG` (auto) · `ORCH` (manual, redundant).
- **Produces** `sessions/**.jsonl`, `blobs/<sha256>.txt`, rows across 9 relational tables.
- **Cost** 1.4–4.5 s per call; **grew ×1.56** as the archive grew (1,951 ms → 3,040 ms).
- **Status** `WORKS`. Biggest root holds 14,497 files.

#### S2 · Host DB reader — `sqliteSource()`
- **Context** `~/.local/share/opencode/opencode.db`.
- **For** reading host state without owning it.
- **Serves** "the host database is strictly read-only to this plugin."
- **Used when** every archive write and every query.
- **Trigger** `persist()`.
- **Actor** `PLUG`.
- **Produces** validated row accessors; throws `session-archive: host schema drift` on missing columns.
- **Cost** open/close per call.
- **Status** `WORKS`.

#### S3 · Record normalisation — `normalize.ts`
- **Context** `session_message` rows.
- **For** turning free-form host messages into typed archive records.
- **Serves** a schema the recall layer can query.
- **Used when** during `persist()`.
- **Trigger** `persist()`.
- **Actor** `PLUG`.
- **Produces** `message`, `delegation`, `delegation_turn`, `milestone`, `file_touch` rows; blob sinks.
- **Cost** write-time.
- **Status** `PARTIAL` — messages and delegations normalize; **`milestone` is never written** (DDL at `index-db.ts:501`, SELECT at `semantic-digest.ts:721`, **no INSERT anywhere** → 0 rows).

#### S4 · Relational index — `index-db.ts`
- **Context** normalized records.
- **For** making the archive queryable by relation, not just by text.
- **Serves** the "Honeycomb" lineage model.
- **Used when** during `persist()` and schema ensure.
- **Trigger** `initSyncDatabase` / `writeIncrementalIndex`.
- **Actor** `PLUG`.
- **Produces** `session` (depth/root_id), `delegation`, `delegation_turn`, `provenance_chain` (13,809), `file_read_ledger` (14,903), `kv_binding` (727), `intent_pivot` (1,839).
- **Cost** write-time.
- **Status** `WORKS`.

#### S5 · Shadow-worktree snapshot capture — `sinkShadowSnapshots()`
- **Context** OpenCode's shadow bare repo (`~/.local/share/opencode/snapshot/<project>/<sha1(dir)>/`).
- **For** capturing uncommitted file state at each assistant snapshot.
- **Serves** "recover uncommitted drafts after a compaction."
- **Used when** during `persist()`.
- **Trigger** `persist()`.
- **Actor** `PLUG`.
- **Produces** `snapshot_artifact` rows.
- **Cost** write-time.
- **Status** `DEAD` — table exists, **0 rows** after a 980-minute session with 68,057 tool calls. The advertised "uncommitted draft recovery" never ran.

#### S6 · External spill capture — `sinkExternalSpills()`
- **Context** `~/.local/share/opencode/tool-output/` and `~/.local/share/opencode/shell/`.
- **For** capturing large tool outputs that the host spilled to disk instead of returning inline.
- **Serves** completeness of the ledger for oversized outputs.
- **Used when** during `persist()`.
- **Trigger** `persist()`.
- **Actor** `PLUG`.
- **Produces** `spill_artifact` rows.
- **Cost** write-time.
- **Status** `DEAD` — table exists, **0 rows**.

#### S7 · Lane classification — `laneOf()`
- **Context** a session's directory vs. the canonical project root.
- **For** deciding where a session's files belong under `sessions/`.
- **Serves** correct on-disk layout for root / nested-worktree / external sessions.
- **Used when** during `persist()`.
- **Trigger** `persist()`.
- **Actor** `PLUG`.
- **Produces** `sessions/<id>/` vs `sessions/<id>/subagents/<child>/`.
- **Cost** negligible.
- **Status** `WORKS`.

#### S8 · Host `kv` ingestion — `ingestHostKv()`
- **Context** `opencode.db` table `kv` (UTF-16BE-hex keys).
- **For** recovering foreign-session bindings the host recorded.
- **Serves** cross-harness child lineage.
- **Used when** during `persist()`.
- **Trigger** `persist()`.
- **Actor** `PLUG`.
- **Produces** 727 `kv_binding` rows.
- **Cost** write-time.
- **Status** `WORKS`.

---

## Layer A — AUTOMATION

Host-driven. The agent never asks. These are the capabilities that can deliver value at zero call cost.

#### A1 · Context-hook thinning — `ctx.session.hook("context")` → `applyContextHookInMemory()`
- **Context** `event.messages` (the live prompt) + `event.system`.
- **For** shrinking the prompt that is about to be sent.
- **Serves** "run 45+ step turns without context-window thrashing."
- **Used when** every primary LLM step.
- **Trigger** the host, synchronously, on the critical path (budget < 2 ms).
- **Actor** `HOST` + `PLUG`.
- **Produces** a rewritten `event.messages` (old tool results replaced by `FactBreadcrumb` text) plus an unshifted Working-Memory Manifest.
- **Cost** < 2 ms; frees claimed at ~40k–118k tokens.
- **Status** `FAILS` its stated purpose. The claim is **window-local, not cumulative**: a later `status` read 283 tool parts / ~99k tokens "freed" after an earlier read claimed 128 parts / ~118k — more parts, fewer tokens. Measured live context (`input`+`cache.read`) **grew 3.9×** across the session (peak 179,840 → 379,904). `cache.write` stayed 0 throughout, so no re-write followed a shrink. Two exemptions blunt it further: `KEEP_RESULT = {subagent, task, delegate-devin, hivemind-delegate}` keeps **every delegate output at full size**, and only parts before the anchor are thinned, so the live window's size is unbounded.

#### A2 · Compaction continuity packet — `ctx.session.hook("compaction")`
- **Context** `compaction_continuation_ledger`, provenance, manifest, repo map.
- **For** carrying working memory across a context wipe.
- **Serves** "zero post-compaction amnesia."
- **Used when** at a compaction boundary only.
- **Trigger** host compaction event.
- **Actor** `HOST` + `PLUG` → the agent.
- **Produces** a <1,200-token packet pushed onto `event.system`; 15 ledger rows.
- **Cost** 0.35 ms.
- **Status** `WORKS` — but only at a boundary. It is a **push** that arrives unasked, and no evidence shows the agent using it.

#### A3 · File-modified ledger — `execute.after` → `recordToolExecuteAfter()`
- **Context** write/edit/patch tool calls.
- **For** knowing what changed.
- **Serves** "know which files you touched, and whether they are still fresh."
- **Used when** after every mutation tool.
- **Trigger** host tool execution.
- **Actor** `HOST` + `PLUG`.
- **Produces** `file_touch` rows (4,525) + manifest "modified" entries.
- **Cost** in-memory.
- **Status** `WORKS`.

#### A4 · File-read ledger — `execute.after` → `recordReadFromHook()`
- **Context** read tool calls and their output text.
- **For** knowing what was already read.
- **Serves** "Do-Not-Reread" and stale-file detection.
- **Used when** after every read.
- **Trigger** host tool execution.
- **Actor** `HOST` + `PLUG`.
- **Produces** `file_read_ledger` rows (14,903) with FRESH/SLICE/STALE status.
- **Cost** in-memory.
- **Status** `PARTIAL` — DB rows are clean (0 rows with path `unknown`), but the **in-memory** manifest can record the literal path `"unknown"` when the host's read input shape differs (`valve.ts:529`), producing manifest entries like `unknown#SLICE L112-L125`.

#### A5 · JIT skeleton footer — `execute.after` → `buildJitReadSkeletonFooter()`
- **Context** a truncated/partial read.
- **For** telling the agent the shape of the file it just partially read.
- **Serves** "read less, know more."
- **Used when** a read returns fewer lines than the file has.
- **Trigger** host tool execution.
- **Actor** `HOST` + `PLUG`.
- **Produces** a `[substrate.jit-skeleton]` footer appended to the read result.
- **Cost** AST index + footer render.
- **Status** `WORKS` — confirmed live: this footer appeared on the author's own tool output during this investigation.

#### A6 · Idle/compacted subscriber
- **Context** `session.status idle` / `session.compacted` events.
- **For** keeping the archive warm and the TUI live.
- **Serves** "the archive is current without anyone asking."
- **Used when** whenever a session goes idle or compacts.
- **Trigger** host event stream.
- **Actor** `HOST` → `PLUG`.
- **Produces** a sync pass + `substrate:updated` RPC event.
- **Cost** one sync pass per idle.
- **Status** `WORKS`.

#### A7 · Implicit sync on every substrate call — `ensureSyncedDb()`
- **Context** host DB + project archive.
- **For** guaranteeing any query sees fresh data.
- **Serves** "one source of truth."
- **Used when** **every** substrate tool call, both hooks, and the event subscriber.
- **Trigger** internal — the agent cannot see or control it.
- **Actor** `PLUG`.
- **Produces** a full `persist()` pass, schema ensure, digest materialisation, provenance reconcile.
- **Cost** **1.4–4.5 s per substrate tool call**, growing with archive size.
- **Status** `WORKS` — and it is the reason the explicit `archive.persist` call is redundant: the root session was synced **89 times** while the agent asked for only **24**.

---

## Layer V — VALVE (agent-driven)

#### V1 · Arm/Prune — `substrate.valve({action:"prune"})`
- **Context** the session's messages + the current watermark.
- **For** deciding how much history stays live.
- **Serves** "control your context budget."
- **Used when** an agent decides its context is too big.
- **Trigger** agent call only.
- **Actor** `ORCH`.
- **Produces** an armed ledger + a manifest report.
- **Cost** one implicit sync (A7) + report.
- **Status** `WORKS-BUT-UNUSED` — 7 calls in 880 messages; the manifest was **ignored every time**, including a recurring `STATE.md` STALE warning.

#### V2 · Status — `substrate.valve({action:"status"})`
- **Context** the in-memory ledger + `file_read_ledger`.
- **For** reporting what is fresh, sliced, stale, modified, and active.
- **Serves** "know what you may not re-read."
- **Used when** an agent wants to check its working set.
- **Trigger** agent call only.
- **Actor** `ORCH`.
- **Produces** a 3-state manifest with counts.
- **Cost** one implicit sync.
- **Status** `WORKS-BUT-UNUSED` — 2 calls; one returned `null` at the `execute` boundary.

#### V3 · Reset — `substrate.valve({action:"reset"})`
- **Context** the in-memory ledger.
- **For** un-arming the valve.
- **Serves** "restore full context."
- **Used when** an agent wants the raw history back.
- **Trigger** agent call only.
- **Actor** `ORCH`.
- **Produces** a cleared ledger.
- **Cost** trivial.
- **Status** `WORKS` — never called (0 occurrences).

---

## Layer R — RECALL (agent-driven)

This is the layer the whole feature exists to serve. It is also the layer with the worst coverage.

#### R1 · Ranked branch search — `substrate.viewport({action:"search"})`
- **Context** `substrate_fts` (9,225 rows), `session_semantic_digest` (1,009), `intent_pivot` (1,839), `delegation` (1,315).
- **For** an agent that lost a fact and needs it back without re-reading files.
- **Serves** "recover a prior decision in ≤2 calls, cheaper than grep."
- **Used when** an agent asks "what did we decide / what did the delegate report about X".
- **Trigger** agent call only. No automatic trigger exists anywhere.
- **Actor** `ORCH` (delegates may call; human via CLI).
- **Produces** ranked root sessions with coverage/bm25 scores, intent-pivot excerpts with `blob:` handles, child-delegation summaries with `reported`→`verified` status, touched files, compaction notes.
- **Cost** 400–600 tokens, 1.5–46 ms. Measured: right session, 580 tokens, 46 ms.
- **Status** `PARTIAL` — **the FTS corpus holds prompts, delegation *descriptions*, headlines, file paths and regex-extracted decisions. It does not hold delegate report bodies.** The NBR-08 report exists (8,441 bytes / ~2,089 tokens) in `delegation_turn.response_blob`, which **no action reads**. Asking "what did the delegate report about NBR-08?" therefore cannot be answered by search — the answer is absent, not mis-ranked. Also: `search` emitted 432 tokens against a 350-token budget.

#### R2 · Leaf zoom — `substrate.viewport({action:"resolve"})`
- **Context** `blobs/<sha256>.txt` by hash.
- **For** pulling one artifact's full text.
- **Serves** "go from a ranked branch to the exact bytes, cheaply."
- **Used when** an agent has a handle and needs the content.
- **Trigger** agent call only.
- **Actor** `ORCH`.
- **Produces** the blob's text.
- **Cost** unbounded.
- **Status** `FAILS` — **`maxTokens` is silently dropped.** `resolveBlob()` accepts only `{startLine, endLine}` (`valve.ts:881`); the tool schema advertises `maxTokens`, and the implementation never receives it. Measured: `maxTokens: 100` → 4,035 bytes; `maxTokens: 5000` → byte-identical 4,035 bytes. All 3 recorded calls resolved **skill documents**, not session content, and one was a byte-identical retry. Separately, auto-prune breadcrumbs are process-local (`valve.ts:652-667`) so `resolve` on a breadcrumb returns `Blob not found`.

#### R3 · Intent timeline — `substrate.viewport({action:"timeline"})`
- **Context** `intent_pivot` for the resolved session.
- **For** showing how the intent evolved.
- **Serves** "understand the arc of the session."
- **Used when** an agent wants the shape of a session.
- **Trigger** agent call only.
- **Actor** `ORCH`.
- **Produces** pivot list with kinds and blob handles.
- **Cost** ~444 tokens.
- **Status** `PARTIAL` — `resolveDefaultSessionId` **collapses any child session to its root** (`continuity.ts:837-848`); `timeline` and `status <childID>` both return the root. A delegate's own timeline is unreachable.

#### R4 · Provenance / staleness — `substrate.viewport({action:"provenance"})`
- **Context** `provenance_chain` (13,809) + `file_read_ledger` (14,903) reconciled against on-disk SHA-256.
- **For** deciding what must be re-verified.
- **Serves** "never trust a stale verification receipt."
- **Used when** an agent must re-check its own work.
- **Trigger** agent call only.
- **Actor** `ORCH` / `HUMAN`.
- **Produces** Finding → Decision → ProposedRepair → FileTouch → VerificationReceipt chains.
- **Cost** **12,559 tokens** measured — 20× over a 600-token budget.
- **Status** `PARTIAL` — the reasoning is right; the output is far too large to be worth a call.

#### R5 · Continuity status — `substrate.viewport({action:"status"})`
- **Context** digests, manifest, gate state.
- **For** "where am I and is my work verified."
- **Serves** an overview of the current session's evidence.
- **Used when** an agent wants orientation.
- **Trigger** agent call only.
- **Actor** `ORCH` / `HUMAN`.
- **Produces** headline, gate, counts.
- **Cost** 730 ms / 1,199 tokens via CLI.
- **Status** `PARTIAL` — same child→root collapse; also collides with R1's name space.

#### R6 · Compaction preview — `substrate.viewport({action:"compaction"})`
- **Context** `compaction_continuation_ledger`.
- **For** previewing the continuity packet before a compaction.
- **Serves** "know what you will keep."
- **Used when** an agent anticipates compaction.
- **Trigger** agent call only.
- **Actor** `ORCH` / `HUMAN`.
- **Produces** the <1,200-token packet.
- **Cost** 0.35 ms.
- **Status** `WORKS`.

#### R7 · Implementor brief — `substrate.viewport({action:"brief"})`
- **Context** repo map + AST skeletons + symbol slices + co-change + provenance.
- **For** packing structural context for a delegate about to write code.
- **Serves** "hand a worker exactly the structure it needs, bounded."
- **Used when** an orchestrator is about to delegate an implementation.
- **Trigger** agent call only.
- **Actor** `ORCH`.
- **Produces** a ≤`maxTokens` (default 1,500) 5-section brief.
- **Cost** ≤1,500 tokens, <5 ms.
- **Status** `UNVERIFIED` — never called in the observed session.

#### R8 · Repo map — `substrate.viewport({action:"repomap"})`
- **Context** `code_file` (27), `code_symbol` (556), PageRank.
- **For** showing which files matter most.
- **Serves** "navigate the codebase by importance."
- **Used when** an agent needs orientation in an unfamiliar repo.
- **Trigger** agent call only.
- **Actor** `ORCH` / `DELEG`.
- **Produces** a ranked file list within a token budget.
- **Cost** ≤1,000 tokens.
- **Status** `UNVERIFIED` in the live session — and the index is thin: **27 files** for a repo with 26 source modules, because the graph is built per project and the consuming repo's archive holds only its own.

#### R9 · AST skeleton — `substrate.viewport({action:"skeleton"})`
- **Context** `Bun.Transpiler` depth-2 parse of one file.
- **For** learning a file's shape without reading it.
- **Serves** "zoom one file to symbols, not lines."
- **Used when** an agent needs a file's structure.
- **Trigger** agent call only.
- **Actor** `ORCH` / `DELEG`.
- **Produces** symbol outline.
- **Cost** parse + index write.
- **Status** `UNVERIFIED` in the live session.

#### R10 · Symbol slice — `substrate.viewport({action:"slice"})`
- **Context** `code_symbol` spans.
- **For** reading exactly one function.
- **Serves** "the smallest possible read."
- **Used when** an agent knows the symbol but not the file.
- **Trigger** agent call only.
- **Actor** `ORCH` / `DELEG`.
- **Produces** the symbol's source lines.
- **Cost** bounded by the symbol.
- **Status** `UNVERIFIED` in the live session.

#### R11 · Co-change couplings — `substrate.viewport({action:"coupled"})`
- **Context** `git_cochange` (218) mined from git history.
- **For** warning which files move together.
- **Serves** "do not change one and forget its partner."
- **Used when** an agent is about to edit a coupled file.
- **Trigger** agent call only.
- **Actor** `ORCH` / `DELEG`.
- **Produces** coupling warnings for hidden edges.
- **Cost** git log scan + query.
- **Status** `UNVERIFIED` in the live session.

#### R12 · Manual sync — `substrate.viewport({action:"sync"|"persist"})` / `archive.persist`
- **Context** the whole session tree.
- **For** forcing the archive to disk.
- **Serves** "nothing is lost."
- **Used when** an agent believes it must save.
- **Trigger** agent call only.
- **Actor** `ORCH`.
- **Produces** a one-line summary ("persisted 51 sessions, 800 messages, 73 delegations").
- **Cost** 1.4–4.5 s.
- **Status** `WORKS-BUT-UNUSED` — 24–29 calls, **59.2 s** burned, output **ignored every time**. Fully redundant with A7.

---

## Layer X — PRESENTATION (human-driven)

#### X1 · OpenTUI Solid inspector — `tui.tsx`, `src/tui/*`
- **Context** the RPC snapshot.
- **For** letting the human see and steer the substrate.
- **Serves** "the human can watch the agent's working set."
- **Used when** the human opens the panel, sidebar, status pill, `/substrate` route, or palette command.
- **Trigger** human UI action; refresh via the `substrate:updated` event.
- **Actor** `HUMAN`.
- **Produces** docked panel, full-screen route, status pill, Mudball & Architecture Advisor.
- **Cost** one RPC snapshot.
- **Status** `WORKS` (repaired under VSC-R6). 1,036 lines of Solid/TSX — **the largest human-facing surface in the repo, for the layer nobody used**.

#### X2 · CLI — `bun run substrate <action>`
- **Context** a project archive.
- **For** inspecting outside the host.
- **Serves** "any human or script can query the archive."
- **Used when** from a terminal.
- **Trigger** shell invocation.
- **Actor** `HUMAN` / script.
- **Produces** markdown or JSON per action.
- **Cost** 310–730 ms typical; `provenance` 12,559 tokens.
- **Status** `PARTIAL` — **it opens the database read-write** and rebuilds the code graph on invocation, so a read-only query mutates the archive; and **unknown flags are silently ignored** (`--archive` was accepted and dropped with no warning, silently reading the wrong database).

#### X3 · RPC contract — `src/rpc.ts`
- **Context** snapshot + action inputs.
- **For** letting the TUI and CLI share one engine.
- **Serves** "one implementation, many faces."
- **Used when** by TUI, CLI, and the plugin's own tool handlers.
- **Trigger** host RPC, CLI dispatch, or plugin-internal call.
- **Actor** `PLUG` / `HUMAN`.
- **Produces** `SubstrateSnapshot`, action results.
- **Cost** in-process.
- **Status** `WORKS`.

---

## Coverage against the owner's four stated failure factors

| Factor | Capabilities that should satisfy it | Reality |
|---|---|---|
| **Context executed to store, never recalled anywhere** | R1, R2, R3, R5 (recall); S1, S4 (store) | Store is complete. **Recall is absent from the agent's behaviour: 0 of 41 substrate calls in 880 messages touched archived session content.** Every `resolve` returned a skill document. |
| **Recall takes more than 2 calls, or is worse than native tooling** | R1 (1 call), R2 (2nd call) | R1 is 1 call / 580 tokens / 46 ms — **27× cheaper than `grep`** (2,410 ms, ~72,001 tok with first file read). But R2 cannot reach delegate report bodies, so the *actual* answer needed 2 hand-written SQL calls + a manual blob read (~2,630 tok). The cheap path exists in the data and is not shipped. |
| **Confusing callers — wrong calls, retries, errors** | A7 (hidden cost), R2 (budget), X2 (flags) | Confirmed: 3 catalog `search()` probes to recover a tool signature; `maxTokens` 1900→2500 retry returning byte-identical bytes; `{archived: r !== null}` tautologies; **an unrecognised `action` silently falls through to `status` (`plugin.ts:1186-1191`) — a wrong call succeeds wrongly**; unknown CLI flags silently ignored. |
| **Regressions to downstream — later turns, child sessions** | A1 (pruning), S5/S6 (drafts), R3 (child addressing) | The valve's saving is window-local and live context grew 3.9×. `snapshot_artifact` and `spill_artifact` are both empty, so "recover uncommitted drafts" never ran. **Child sessions are captured but unaddressable** — every action collapses them to the root. Delegation output blobs are written and never read. |

## Dead surface and unreachable data

| Kind | Item | Size |
|---|---|---|
| Declared, never populated | `milestone` (DDL + SELECT, no INSERT) | 0 rows |
| Declared, never populated | `snapshot_artifact` | 0 rows |
| Declared, never populated | `spill_artifact` | 0 rows |
| Written, never read | `delegation_turn.response_blob` | 1,039 rows / ~1,028 blobs — **the delegate reports** |
| Written, never read | `tool_call` | 68,057 rows, no output surface |
| Written, never read | `session.transcript_path` | 1,012 rows pointing at 2,050 files / 219 MB |
| Unreferenced | blob files not reachable via any scanned column | 48,569 of 59,913 |
| Dangling | references pointing at nothing | 5,253 |

## Who acts, who benefits

| Actor | Calls made | Value received | Cost paid |
|---|---|---|---|
| `ORCH` | 41 in 880 messages | **none** — every output ignored | 59 s persist + 8.6 s prune + one implicit sync on every substrate call |
| `DELEG` | 0 observed | none observed | — |
| `HUMAN` | 0 observed in the transcript | valve + compaction continuity work with zero calls; TUI exists | — |
| `HOST` | fires every step | A5 (JIT footer) works; A1 does not deliver its claim | — |
| `PLUG` | — | — | 1.4–4.5 s implicit sync per call, growing ×1.56 with archive size |

## Open questions this map does not settle

1. Is A1 (context thinning) in scope? Its claim is contradicted by measurement, and the valve's exemptions (all delegate outputs, unbounded live window) explain why.
2. Should the recall surface read the **current project** only, or also sibling projects (the steward's stated goal of one archive across repos)?
3. Is the answer supposed to be **pushed** (A2-style, unasked) or **pulled** (R1-style, on request)? The current design is entirely pull, and 41 pull calls produced zero recall.
4. Does `archive.persist` remain on the agent surface at all, given A7 already syncs?
