---
id: RF-SUB-11
kind: research
uri: hm://coding-projects/hivemind-substrate/research/RF-SUB-11
title: "Live Session Forensics, Temporal Event Trace, Screenshot Backend Audit & E3 Premise Failure"
status: current
date: 2026-12-06
evidence_sources:
  - session-1.json (ses_db5c1d65bffeEvoJrHVmMDnizO / quiet-engine)
  - session-2.json (ses_db5992b73ffebPuc2weQ61dTvU / cosmic-rocket)
  - ~/.local/share/opencode/opencode.db (read-only)
  - ~/.hivemind/control-plane.sqlite (read-only)
  - ~/.gemini/{antigravity,antigravity-cli}/conversation_summaries.db (read-only)
  - .planning/human-used-prompting/self-validation-criticism/antigravity-teamwork-run-example.md
  - .planning/human-used-prompting/self-validation-criticism/antigravity-brain-model.md
  - ../hivemind-steward-oc-devin-dev/session-*.{md,json} (29 exports)
  - 4 live OpenCode Desktop screenshots (2026-12-06)
---

# RF-SUB-11: Live Session Forensics, Temporal Event Trace, Screenshot Backend Audit & E3 Premise Failure

- **Executive Verdict:** Epic `E3` (`SPEC-E3-01`, `HEAD 73292a4`) passed `169` automated tests and built an acyclic 7-module shell (`30,605` LOC, `0` cycles), yet **failed catastrophic live UAT** on `2026-12-06`. Live forensic inspection of `session-1.json`, `session-2.json`, `~/.local/share/opencode/opencode.db`, `~/.hivemind/control-plane.sqlite`, Antigravity stores, `29` manual OpenCode exports (`148.98 MiB` / `156.2 MB`), and `4` Desktop screenshots proves the failure is **not cosmetic UX/UI**: the underlying backend data model, lifecycle invariants, and feature premise are fundamentally broken — and even the final proposal in `session-2.json` left **five structural gaps** unsolved.

---

## 1. Forensic Dissection of `session-1.json` & `session-2.json` (Turns, Intent Shifts & Subagent Prompt Anchors)

Both primary dogfooding sessions ran on `2026-12-06` in `/Users/MAC/Documents/coding-projects/hivemind-substrate` (`HEAD 73292a49101e`, `agent=ultra`, `antigravity/gemini-4-neon#xhigh`):

- **Session 1 (`quiet-engine`, `ses_db5c1d65bffeEvoJrHVmMDnizO`):** `14:25:18 -> 15:06:29` (`41m 11s`, `5` human turns, `3` completed parallel subagent audits, `3` uploaded screenshots, `0` commits).
- **Session 2 (`cosmic-rocket`, `ses_db5992b73ffebPuc2weQ61dTvU`):** `15:09:42 -> 15:52:21` (`42m 39s`, `7` human turns, `2` cancelled Antigravity-delegated subagents + `2` completed native OpenCode subagents, `1` uploaded screenshot, `0` commits). Linked to Session 1 via `metadata.hivemind_verdict = "strong_split"` (`hivemind_supersedes_run_id = run_antigravity_94c9e8d9849d`).

### 1.1 Chronological Human Prompting Arc & Incremental Intent Shifts (`12` Turns)

| Session | Turn & Time | Attachments | Human Prompt Intent (Distilled) | Pivot Kind | What Shifted / What Was Rejected |
|---|---|---|---|---|---|
| `quiet-engine` | `T1` (`14:25:18`) | `image.png` (Control Center modal) | Orient on `main@73292a4`, audit until production-ready, then write end-user & agent onboarding docs. *"Hit Run Deterministic Init, unsure whether it ran — completely clueless."* | `initial` | Starts as **Ship-Readiness Audit + Docs**. |
| `quiet-engine` | `T2` (`14:38:48`) | `2x image.png` (`1:Hub` & `2:Graph & DB`) + Orient Chip | *"seriously still dont see any benefit and completely clueless... let's say they are working - I find they have no use to both me or you as the agent HOW? WHAT USES?"* | `reject` | **Rejects** pure bug-fix/docs framing; challenges utility of the entire product even if bug-free. |
| `quiet-engine` | `T3` (`14:39:46`) | — | *"No longer just UXUI - the complete rethinking of features ???"* | `pivot` | Escalates from UX polish to **first-principles feature rethink**. |
| `quiet-engine` | `T4` (`14:54:49`) | Broken `Git Continuity` chip (echoed prompt!) | **4/4 Corporate Extreme Stress Test:** 500k+ LOC code + 1M+ LOC tests, chaotic docs (zero YAML), messy Git/CI, 4–5 devs across 8 AI harnesses, handed to solo dev. *"Code and tests are the focus... agent won't rescan whole codebase... never write code without knowing whole codebase context."* | `pivot` | **Rejects** chat-recall-only swing; demands **Day-1 whole-codebase structural & cross-cutting truth** with zero prior chat logs. |
| `quiet-engine` | `T5` (`15:04:52`) | — | *"no this is not enough... what if now I start a new session in Antigravity and prompt 'Continue with the rethinking product designs why it fail'"* | `pivot` | **Rejects** code-atlas-only swing; demands **zero-commit cross-harness mind** alongside Living Code Truth. |
| **SPLIT** | **`15:09:42`** | **0 attachments carried!** | User triggers `strong_split` -> `cosmic-rocket`. **`handoff.ts` shrink-order bug erases ALL `verifiedFiles`, `blockers`, `pitfalls`, `recentCommits`, ALL `3` completed audit reports (`90.5 KB`), and ALL `3` screenshots!** | **`broken_handoff`** | **Catastrophic continuity failure:** new session burns `778/1200` tokens echoing the user's new prompt and re-runs duplicate audits from scratch! |
| `cosmic-rocket` | `T6` (`15:09:42`) | Broken `Handoff Packet` (`0` files/audits) | `/product-manager` view of orchestrator vs executor hierarchies across harnesses, analyzing Antigravity `/teamwork` (`9263dbd4`) vs `/boost` (`cfcca710`) and `opencode.db`. | `initial` (post-split) | Demands cohesive pipeline of **hierarchy, actors, owners, prerequisites, and multi-project reality**. |
| `cosmic-rocket` | `T7` (`15:16:42`) | `image.png` (`1:Hub` flat cards) | *"look on the right hand side whether these 'tell any context' at all? they are worse than the manual export"* | `reject` | Proves `1:Hub` is strictly worse than static manual exports. |
| `cosmic-rocket` | `T8` (`15:16:42`) | — | *"Use the native OpenCode subagent to run with background"* | `steer` | Switches delegation from `antigravity-delegate` (`ses_fsub*`) to native OpenCode `@researcher` / `@reviewer-2`. |
| `cosmic-rocket` | `T9` (`15:22:37`) | — | *"The sessions/thread/conversation is not structured correctly - each naming, itself hierarchy and run are all trash - let alone when they are crossed harness"* | `pivot` | Pinpoints **canonical naming, vertical hierarchy, and cross-harness collapse** as core domain failures. |
| `cosmic-rocket` | `T10` (`15:27:25`) | — | Defines **4 Backend Pillars** (Git+commits that tell; Project-wide trajectory navigation; Programmatic local pipeline + multi-project/multi-harness GUI mirror; Auto-updated checkpoints/intel/patterns/retrospectives embedded thin for progressive disclosure). *"THEY ARE NOT THE UIUX -> THEY ARE What the models as agents can utilize no extra toolings, with terminal commands"* | `pivot` | **Core architectural constraint:** terminal-native, zero-extra-tooling consumption first; GUI is strictly a live mirror. |
| `cosmic-rocket` | `T11` (`15:35:25`) | — | *"export this whole session and the previous main session deep ingest because the whole thing makes no senses"* | `steer` | Exposes failure of automated continuity: user forced back into manual export (`482 KB`–`6 MB` files). |
| `cosmic-rocket` | `T12` (`15:49:52`) | Broken `Drift Summary` chip (`436/599 tok` echoing prompt!) + `antigravity-teamwork-run-example.md`, `antigravity-brain-model.md`, `28` cited `session-*.{md,json}` | *"jump anchor to my prompting - structure session/conversation/thread on hierarchy and linage think deeply what important"* | `pivot` | Demands unifying `/teamwork` jump anchors, `brain/` UUID graveyards, and flat OpenCode exports into one structured graph. |

> **Verified OpenCode V2 Message Payload Structure (`session_message.data`):** Across all `4` uploaded screenshots in `session-1.json` and `session-2.json`, OpenCode V2 stored user attachments in `metadata.attachments[]` (`{ name, mime, path }`) plus inline `Attached file: \`...\`` text (`files[]` was empty `0`), stored Hivemind chips in `metadata.comments[]`, and expanded every invoked `@skill` into **`~60 KB` of full `<skill_content>` XML** inside `skills[].text` (e.g., `kind-cabin`'s `186`-char prompt serialized to `77 KB`). Observers MUST read `metadata.displayText`, `metadata.attachments[]`, `metadata.comments[]`, `agents[].name`, and `skills[].name` — NEVER raw `skills[].text`.

### 1.2 Subagent Runs: Main-Agent Input Prompts Are the Structural Context Anchors

A critical insight directly observed in `session-1.json`, `session-2.json`, and `opencode.db`: **the main orchestrator's subagent input prompt (`description` + `agent` + scoped `prompt`) is the cleanest machine-extractable representation of task decomposition in the entire session**, while the subagent's final `<background-result>` is its bounded deliverable. E3 discarded **both**.

| Session | Subagent Child ID | Role & Driver | Window (`Start -> End`) | Main-Agent Input Prompt Anchor (Structured Scope) | Outcome & Deliverable Size | What E3 Stored |
|---|---|---|---|---|---|---|
| `quiet-engine` | `ses_fsub4924...` | `researcher` (`antigravity-delegate`) | `14:27:11 -> 14:33:31` (`380s`) | **GUI UX Auditor:** audit `src/surfaces/gui*.ts(x)`, `lib/gui/**`, `UI-SPEC.md`, diagnose `1282 running`, `[Behind (clean)]`, `[Up to date]`/`[Outdated]`, silent `[Run Deterministic Init]`. | `completed` (`27.4 KB`, `P0-1..P0-8`, `P1-1..P1-4`) | Title dropped in `1:Hub`; `model_ref="antigravity/nd-delegate"`; deliverable unindexed & lost on split. |
| `quiet-engine` | `ses_fsub10fd...` | `researcher` (`antigravity-delegate`) | `14:27:11 -> 14:36:50` (`579s`) | **CLI & Packaging Auditor:** audit `package.json`, `bin/install.mjs`, `src/cli/**`, `src/surfaces/opencode.ts`, `skills/**`, fresh user & agent install/setup UX. | `completed` (`26.6 KB`, not shippable verdict, fractured `setup`/`install` flow) | Same: flat card, zero prompt anchor, zero deliverable card, lost on split. |
| `quiet-engine` | `ses_fsubf237...` | `researcher` (`antigravity-delegate`) | `14:27:11 -> 14:38:48` (`697s`) | **Backend & DB Auditor:** audit `src/{observers,git-intel,store,core,daemon}/**`, diagnose `3,031` runs / `1,283` running, `69.7 MB` DB, `2,773` docs, `hivemind_orient` visibility. | `completed` (`36.6 KB`, `P0-1..P0-8` exact `file:line` proofs) | Same: 36.6 KB of root-cause proofs completely invisible to `cosmic-rocket` 3 minutes later! |
| `cosmic-rocket` | `ses_fsub11d9...` | `researcher` (`antigravity-delegate`) | `15:11:01 -> 15:16:29` (`328s`) | **Harness Artifact Forensics Researcher:** read-only forensics of `/teamwork` `9263dbd4` vs `/boost` `cfcca710` & `opencode.db`. | `cancelled` (user switched to native subagent) | Appeared as `antigravity · antigravity-delegate · subagent` with `Model: antigravity/nd-delegate`. |
| `cosmic-rocket` | `ses_fsub7453...` | `researcher` (`antigravity-delegate`) | `15:11:01 -> 15:16:28` (`327s`) | **Codebase E3 Architecture Auditor:** inspect 16 tables + FTS, observers, gaps in E3. | `cancelled` (user switched to native subagent) | Same. |
| `cosmic-rocket` | `ses_db591c71...` | `researcher` (native OC, `gemini-4-neon#xhigh`) | `15:17:47 -> 15:25:54` (`487s`) | **Forensics: AGY teamwork/boost vs OpenCode DB:** inspect protobuf `f5/f6/f17/f8.1/f8.2`, `subagents/*.json`, `transcript.jsonl`, workspace repos. | `completed` (`32.7 KB`, 25-node `/teamwork` & 9-node `/boost` matrices) | **Mislabeled `mode="teamwork"`** purely because title contained `"teamwork"`; stuck `running` in `00-INDEX.md`! |
| `cosmic-rocket` | `ses_db591c6e...` | `reviewer-2` (native OC, `gemini-4-neon#xhigh`) | `15:17:47 -> 15:31:46` (`839s`) | **Audit 1:Hub screenshot & live DB context gaps:** exact `file:line` root causes of `1292 running`, `69.75 MB` DB bloat, `handoff.ts` shrink bug, `agy 1.5.25` eager MCP drop. | `completed` (`52.2 KB`, verified every root cause) | Stuck `running` in `00-INDEX.md`; zero deliverable card; `work_unit = 0`. |

---

## 2. Temporal Trace of All Main Sessions Started Today (`2026-12-06`) in `opencode.db` & Antigravity

Strictly read-only SQLite inspection of `/Users/MAC/.local/share/opencode/opencode.db` (`3,568` total `session_v2` rows, `389` roots, **`0` truly live-busy sessions** — the sole row with `time_busy > coalesce(time_idle, -1)` is a 24-day-old crashed session `misty-rocket` from `2026-11-12`!) + Antigravity `conversation_summaries.db` + `git log --since="2026-12-06T00:00:00+07:00"` reveals the exact multi-harness workflow cadence across **both** active repositories (`11` root OpenCode sessions started today across `hivemind-substrate`, `hivemind-steward-oc-devin-dev`, and parent workspace `/Users/MAC/Documents/coding-projects`).

### 2.1 `hivemind-substrate` Timeline (`2026-12-06`, Local `+07:00` — `62` Total Commits Today)

| Window | Harness / Root ID | Slug / Title | Children | Commits Landed | Inferred Dev Stage | Actual Lifecycle & Key Events |
|---|---|---|---|---|---|---|
| `02:59`–`08:35` | Antigravity native (`E3` wave runs) | Epic `E3` Spec, Blueprint, Waves 1–3 | Multi-wave workers | **`55` commits** (`187f9cd..bdcb51c`: `8` @ `02:59`, `14` @ `05:35`, `33` @ `06:05–08:35`) | `spec -> implement -> commit` | `E3.0`, `E3.1`, `E3.2`, `E3.3` implemented & atomically committed in 3 wave bursts. |
| `08:45:33 -> 09:03:10` (`17m 36s`) | OpenCode `ses_db6f8e0e...` (`antigravity/gemini-4-neon#xhigh`) | `happy-otter` (`title=NULL`) | `6` children (`reviewer-2`, `executor-2`, `researcher`, `executor`, `2x antigravity-delegate`) | `0` (read-only audit) | `review + verify` | `T1 @ 08:45:34` (`@code-review @verify-work @blast-radius`) -> 6 parallel audits `08:48:48..09:00:34` -> synthesized report `09:03:10` (`idle_outcome=succeeded`). **Exposed P0/P1 stabilization bugs.** |
| `09:21 -> 11:03` (`1h 42m`, UTC `02:21->04:03`) | Antigravity App `cacd5312-f` (`agent_name=orchestrator`) | `Epic E3 Substrate Audit And Stabilization` | `13` children (`3 researcher`, `8 executor`, `2 reviewer`) | **`7` atomic commits** (`e7ae05e..73292a4`, `10:57:25..11:01:04`) | `plan -> implement -> review -> commit` | Fixed stabilization findings (`PLAN-E33-STAB-01`), ran `prepublishOnly` (`169 pass`), updated `STATE.md`/`UAT.md`. **Zero commits attributed to `cacd5312-f` in `control-plane.sqlite`!** |
| `14:25:18 -> 15:06:29` (`41m 11s`) | OpenCode `ses_db5c1d65...` | `quiet-engine` (`title=NULL`) | `3` `antigravity-delegate` researchers (`14:27:11..14:38:48`) | `0` | `uat -> audit -> premise_attack` | `5` user turns, `3` screenshots, `90.5 KB` audits; escalated to 500k LOC corporate + zero-commit Antigravity test case. |
| `15:09:42 -> 15:52:21` (`42m 39s`) | OpenCode `ses_db5992b7...` | `cosmic-rocket` (`title=NULL`) | `2` cancelled `fsub` + `2` native OC (`15:17:47..15:31:46`) | `0` | `discovery -> architecture_rethink` | Split from `quiet-engine` via broken `strong_split` handoff; `7` user turns; defined 4 terminal-native pillars & jump-anchor lineage. |

### 2.2 `hivemind-steward-oc-devin-dev` & Parent-Workspace Timeline (`2026-12-06`, Local `+07:00` — `16` Total Commits Today)

| Window | OpenCode Root ID | Slug / Title | Children | Commits Landed | Inferred Dev Stage | Pattern Observed |
|---|---|---|---|---|---|---|
| `00:12`–`05:13` | Prior sessions (`e97ee81a`..`cc4946a7`) | Plan 05 Checkpoint 192 & ADR-015 remediation | — | **`5` commits** (`e97ee81a` @ `00:12`, `cb8c8dc1..3e783d81` @ `04:03–04:06`, `cc4946a7` @ `05:13`) | `implement -> commit` | Pre-`calm-comet` commits on `main` earlier in the morning. |
| `00:21:23 -> 00:47:51` | `ses_db8c673b...` | `glowing-otter` (`title=NULL`) | `5` (`4 fsub` + `1 reviewer-2`) | `0` | `review` | `@code-review @verify-work @interrogate @spec-review`. |
| `05:19:48 -> 05:22:xx` | `ses_db7b53dd...` *(parent dir `coding-projects/`)* | `kind-cabin` (`title=NULL`) | `0` | `0` | `intake` *(mis-rooted)* | User launched the exact `crisp-engine` swarm-audit prompt inside non-git parent directory `/Users/MAC/Documents/coding-projects` 3 min before restarting inside `hivemind-steward-oc-devin-dev` — proves parent-workspace session edge case! |
| `05:22:57 -> 05:42:01` | `ses_db7b25d7...` | `crisp-engine` (`title=NULL`) | `9` (`W1..W6` + `W2b/W4b/W6b` fallbacks on GPT quota) | `0` | `audit` | Swarm project-wide audit (`@blast-radius @code-review @interrogate`). |
| `05:46:25 -> 05:50:02` | `ses_db79ce15...` | `hidden-wolf` (`Remediate project-wide audit findings`) | `0` | `0` | `aborted` | User manually pasted `crisp-engine` output; wrong model edited directly; user interrupted: *"revert them all you suppose to orchestrate"* (`idle_outcome=interrupted`). |
| `05:52:43 -> 08:22:41` (`2h 30m`) | `ses_db7971f3...` | `calm-comet` (`title=NULL`) | **`39` children** (`R1..R3`, `P1/P1b`, `W1A..W5D`, `Rev-W1..Rev-W5BC`, `W1-Fix..W5B-Fix`) | **`11` atomic commits** (`799070bd..e1211e87`, `08:17:17–08:21:55`) | `research -> design -> implement -> review -> remediate -> commit` | Canonical multi-wave AFK orchestration! User intervened once at `07:01:28` to offload `@executor` rate limit to `@executor-2`. **Every child's title & input prompt cleanly encoded its stage (`R1`, `P1`, `W1A`, `Rev-W1`, `W1-Fix`), yet E3 discarded the structure and attributed `0/11` commits!** |
| `10:39:18 -> 11:13:09` | `ses_db690bce...` | `quiet-knight` (`title=NULL`) | `6` (`executor`, `executor-2`, `researcher`, `2x reviewer-2`, `@judge`) | `0` | `verify + judge` | Post-commit full verification + cross-model `@judge` verdict on `HEAD e1211e87`. |
| `12:12:15 -> 12:13:23` | `ses_db63ba42...` | `glowing-forest` (`title=NULL`) | `0` | `0` | `orient` | Clicked Hivemind orient draft (`Orient on hivemind-steward... — No receipt`). |
| `12:40:51 -> 12:43:58` | `ses_db621732...` | `mighty-meadow` (`title=NULL`) | `0` | `0` | `stage_b_init` | Ran Stage B semantic enrichment (`9` decisions ingested; `0` work units). |

### 2.3 Empirical Timing & Liveness Law Discovered in `opencode.db`

1. **`time_busy` is NEVER cleared to `NULL` on completion.** Across all `3,568` `session_v2` rows in `opencode.db`, **`1,589`** rows retain non-null `time_busy`, while only **one single row** (`ses_e3166e2d1ffedp3N5ECdaJZANX` / `misty-rocket`) satisfies `time_busy > coalesce(time_idle, -1)` — and that row has `time_busy = 2026-11-12` (24 days old!) with `time_idle IS NULL` from a crashed run. Thus **`0` OpenCode sessions are truly live-busy**, proving both that `time_busy > coalesce(time_idle, -1)` is mandatory AND that a `6h` orphan/heartbeat ceiling is load-bearing to catch crashed sessions! (`time_compacting > 0` had `0` rows.)
2. **`projectIdle` does NOT advance `time_updated`.** Incremental polling with `WHERE time_updated >= sinceMs` (`src/observers/lib/opencode-db.ts:695-698`) permanently misses busy-to-idle transitions!
3. **Antigravity liveness & structure live outside SQLite `conversation_parents`.** In live `~/.gemini/antigravity/conversation_summaries.db`, `conversation_parents` has `0` rows, `killed = 1` marks terminated workers, and true hierarchy (`f5` parent, `f6` root, `f17` depth, `f8.1` structural `typeName`, `f8.2` semantic `role`, `f8.12` model tier) lives in `trajectory_metadata_blob`, `brain/<parent>/.system_generated/subagents/<child>.json`, `brain/<recipient>/.system_generated/messages/*.json`, `transcript.jsonl` (actual model + tokens), and `annotations/<cid>.pbtxt`.

---

## 3. Three-Way Artifact Comparison: `brain/` vs `29` Manual Exports vs `/teamwork`

Comparing `antigravity-brain-model.md`, `antigravity-teamwork-run-example.md`, and the `29` `session-*.{md,json}` files in `hivemind-steward-oc-devin-dev/` (`2.2 KB` to `22.32 MiB` / `23.41 MB`, totaling **`148.98 MiB` / `156.2 MB`**):

1. **`antigravity-brain-model.md` (`488` flat UUID directories):** Zero project grouping, zero parent/child directory nesting, zero human titles, zero git commit anchors, zero stage labels.
2. **Manual OpenCode exports (`29` flat `session-<uuid>.{md,json}` files):** Same flat UUID graveyard — worse, the user had to **re-export the exact same session 3 to 4 times** as it grew (`ses_dddc07a39ffewPPrERr7Mjf787` exported `5` times as `.md`/`.json` from `2.2 MB` up to `14.6 MB`; `ses_dd947b5cbffeGv71bLX2Zt1vUS` exported `3` times up to `23.4 MB`!) purely because no living control plane tracked incremental progress across turns, subagent reports, and commits.
3. **`antigravity-teamwork-run-example.md` (`scratch/teamwork/<L1>/.agents/teamwork/`):** Succeeded inside one run because it materialized **six bounded jump files** (`ORIGINAL_REQUEST.md`, `BRIEFING.md`/`handoff.md`, `PEERS.md`, `SPEC.md`, `messages/<child>/*.md`, `GATE_RESULT.md`). **Yet it still failed across runs** because: (a) it had zero git commit/rebase tracking, (b) it relied on the LLM to type UUID folder paths (causing the spliced orphan directory `af8ad52e-608d-4ad8-9b8f-105dbe25fcd9` vs real `af8ad52e-608d-4842-8be7-76fb7ac8e8ff`), and (c) it died the instant the user switched harnesses or opened a new chat.

---

## 4. Backend-Through-Screenshots Audit (Why the 4 Screenshots Expose Broken Features, Not Just Bad UI)

Measured live state of `~/.hivemind/control-plane.sqlite` (`66.52–69.75 MB` + `8.5 MB` WAL for just `2` repos) directly explains every defect in the `4` uploaded screenshots:

| Live DB Metric | `hivemind-substrate` | `hivemind-steward-oc-devin-dev` | Visual Symptom in Screenshots 1–4 | Fundamental Backend / Feature Flaw |
|---|---:|---:|---|---|
| `execution_run` (`status='running'`) | **`19`** (actual: `0`) | **`1,274`** (actual: `0–1`) | `"1282 running"`, `"1288 active"`, `"1292 active"`, `"ACTIVE HARNESS RUNS (96)"` | `opencode-db.ts:276` checks `time_busy > 0` before `time_idle`; `poller.ts` misses idle transitions; `antigravity-db.ts` ignores `killed`; `project-routes.ts:561` inserts permanent `"running"` handoff rows. |
| `work_unit` | **`0`** | **`0`** | Screenshot 3 (`work_unit: 0`); Screenshot 2/4 flat contextless cards | **Write-waiting museum:** E3 has ZERO automatic workstream synthesis; waits for agents to manually call `hivemind_record` (which never happens). |
| `commit_batch` (`attributed_run_id IS NOT NULL`) | **`0 / 180`** (`0%`) | **`0 / 500`** (`0%`) | Every card repeats `"Up to date with repository head and untouched externally"` | Observers stamp **live `HEAD`** onto historical runs (`opencode-db.ts:801`, `antigravity-db.ts:648`) and never link commits to runs via timestamps, diffs, or `/atomic-git-commit` trailers. |
| `verification_receipt` | **`0`** | **`1`** (`timeout`, `exit=1`) | Screenshot 1: `[No receipt]` on substrate, `[Up to date]` next to `[Outdated]` on steward! | E3 only mints receipts via manual `hivemind run --` (ignoring all real `bun test`/`prepublishOnly` runs!); `sanitize.ts:61-67` collapses `timeout`/`fail` into `"Outdated"`. |
| `learned_pattern` / `retrospective_note` | **`0` / `0`** | **`0` / `9`** | Screenshot 3 (`learned_pattern: 0`, `retrospective_note: 0`) | Zero passive receipt capture -> zero `fail -> fix -> pass` loop detection -> `learned_pattern` permanently dead. |
| `module_node` | **`1`** (monolith!) | `11` | Screenshot 3 (`module_node: 1`) | `module-scan.ts` ONLY reads manifest filenames (`package.json`), collapsing an 8-module architecture (`packages/acp-contract` + `7` `src/*` modules) into `1` useless blob; zero import/contract/test-map extraction. |
| `repo_doc` / `cochange_edge` | `179` / `2,153` | `2,594` / `4,346` | Screenshot 3 (`repo_doc: 179`, `cochange_edge: 2153`); `69.7 MB` DB bloat | `doc-scan.ts` indexes `1,555` `.audit/` noise files; `cochange.ts` uses `minCoCommits=1` with no bulk-commit or noise exclusions; `poller.ts` re-upserts `446` uncapped `compaction_epoch` blobs (up to `108 KB`) into FTS5 every `15s`, creating `33 MB` dead freelist pages (`auto_vacuum=0`). |
| `execution_run` cards & `00-INDEX.md` | `cosmic-rocket`, `8e30f709...`, `antigravity/nd-delegate`, `Model unset` | `mighty-meadow`, `hidden-wizard` | Screenshots 2 & 4: `antigravity · subagent · subagent` repeated identically | `hub-tab.tsx:34-46` drops `title`/tree/files; `antigravity-db.ts:643` hardcodes `model_ref: null`; `opencode-db.ts` leaks `antigravity/nd-delegate`; `inferMode()` uses naive substring regex (`"teamwork"` in title -> `mode="teamwork"`). |
| `HandoffPacket` (`handoff.ts:191-269` & `composer-pill.tsx:359-428`) | `Verified Files (0) - none` | N/A | Prompt continuity chip echoed user's own prompt as 1 unformatted line, duplicated the 14 KB draft, and dropped all prior context | `shrinkArraysAndGoal()` pops ALL evidence arrays (`verifiedFiles`, `blockers`, `recentCommits`, `intentPivots`) down to `0` BEFORE ever truncating `goal`; `composer-pill.tsx:360` then runs `sanitizeHumanText()` on the Markdown (flattening all `\r\n\t` to spaces and rewriting `ses_*` to `"active session"`) and re-appends `draftText` after `stageHandoffPacket()` already put `draftText` into `## Goal`; zero `metadata.attachments[]` or `PromptInput.FileAttachment[]` carried. |
| Project Staleness (`project-routes.ts`) | `Behind (clean)` @ `main@73292a4` | `Up to date` next to `Outdated` | Screenshot 1: active `main@73292a4` repo with `0` material edits labeled `Behind (clean)`! | `worstStalenessVerdict = worstVerdictFromMap(stalenessByRun.values())` aggregates staleness across ALL `visibleRuns` including finished historical runs from earlier commits, poisoning the whole project card. |
| Antigravity MCP (`agy 1.5.25`) | `hivemind_orient` invisible | `hivemind_orient` invisible | Agent cannot call `hivemind_orient` in Antigravity ACP | `setup.ts:587` sets `eager: true` / `antigravity/alwaysLoad: true` in global `mcp_config.json`, triggering `agy 1.5.25`'s eager-tool omission bug. |

### 4.1 Empirical Scale Benchmark on Real `opencode@v2` (`913,832` LOC)

To validate that Engine A's Git-blob-SHA-cached polyglot Code Atlas is physically sound on a massive monorepo before specification, we ran a read-only end-to-end benchmark against the local `opencode@v2` reference checkout (`8,762` tracked blobs, `5,417` candidate code/test/config files, `913,832` LOC, `34.28 MB`):
- `git ls-tree -r -z HEAD`: **`70 ms`**
- Cold full polyglot lexical parse (`26,205` imports, `13,411` exports, `1,759` contracts, `1,299` test files) + SQLite insert into normalized `blob_parse_cache` + `worktree_file_entry`: **`286 ms`** (warm cache) / **`838 ms`** (cold page cache) — **6–17x faster** than the `< 5 s` budget.
- Incremental 5-file update + SQLite commit: **`2.24 ms`** (**22x faster** than `< 50 ms`).
- Total Atlas SQLite disk footprint for `5,417` parsed files (`913k` LOC): **`2.66 MB`**.

---

## 5. Why Even `session-2.json`'s Final Suggestion Was Not Enough

The final message of `session-2.json` proposed adding a `WorkUnit` brief (`work-units/wu_<slug>.md`) + `DeliverableRef` + `6` jump anchors on top of E3. That was still **a patch on a flawed backend** because it missed **five foundational requirements**:

1. **No First-Class `TurnAnchor` & `TaskDispatch` Model:** It treated an `ExecutionRun` as an opaque blob with one final output instead of modeling the causal spine: **Human Turn (`TurnAnchor` + intent pivot + rejected claims + attachments) -> Subagent Dispatch (`TaskDispatch`: main agent's input prompt as structured task anchor -> bounded deliverable card + touched files + exit status)**.
2. **No Automatic Canonical Namespacing or Development Stage/Loop Machine:** It left sessions named `quiet-engine` / `cosmic-rocket` / `calm-comet` with no deterministic `<project>/<workstream>/<stage>#<seq>` namespace and no stage-loop classifier (`research -> design -> spec -> implement -> review -> remediate -> verify -> commit -> uat`).
3. **No `/atomic-git-commit` Loop Bridge or Mandatory Stage-Boundary Auto-Split with Auto-Bundled Attachments:** It kept E3's mechanical 4-signal `autosplit.ts` (blind to zero-commit intent pivots, stage transitions, and `/atomic-git-commit` closures) and failed to define a **durable Handoff Bundle** that automatically preserves user media/file attachments, subagent deliverable cards, rejected ideas, and commit trailers across session splits without letting the new prompt crowd out prior evidence.
4. **No Day-1 Code, Contract & Test-Map Atlas for 500k LOC Corporate Takeovers:** It relied only on Stage A manifest scanning (`module_node = 1` on `hivemind-substrate`!) + noisy git co-change + manual Stage B prompts, leaving agents blind to cross-module imports, shared contracts (routes, IPC, DB schemas, CI jobs), exact covering tests, and contradicting docs on Day 1 of an inherited 500k LOC repo.
5. **Still Kept the Write-Waiting Museum & Developer Debug GUI (`2:Graph & DB`):** It kept 17 SQLite table row counts as a primary human tab instead of making **zero-ceremony programmatic terminal views (`~/.hivemind/projects/<slug>/`)** the primary agent truth surface and a slim **Workstream-First & Git-First Hub** the sole human GUI mirror.

---

## 6. Next Routing

All empirical findings in `RF-SUB-11` directly ground the Epic `E4` redesign suite:
- Product framing & acceptance journeys: [`PRODUCT-REDESIGN-E4.md`](../architecture/PRODUCT-REDESIGN-E4.md)
- Domain model, invariants & state machines: [`DOMAIN-MODEL-E4.md`](../architecture/DOMAIN-MODEL-E4.md)
- Deep-module architecture & schema delta: [`CODEBASE-DESIGN-E4.md`](../architecture/CODEBASE-DESIGN-E4.md)
- Proposed material ADRs: [`ADR-009`](../architecture/ADR-009-dual-engine-code-atlas-and-zero-ceremony-programmatic-projection.md), [`ADR-010`](../architecture/ADR-010-two-axis-trajectory-turn-dispatch-anchors-and-stage-namespacing.md), [`ADR-011`](../architecture/ADR-011-stage-boundary-auto-split-durable-handoff-bundles-and-workstream-gui.md)
