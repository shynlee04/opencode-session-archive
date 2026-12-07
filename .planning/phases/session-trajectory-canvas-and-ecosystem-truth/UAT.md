---
id: UAT-E46
kind: uat
uri: hm://coding-projects/hivemind-substrate/phases/session-trajectory-canvas-and-ecosystem-truth/UAT
title: "Phase E4.6 UAT: Session-Bound Trajectory, Interactive Map Canvas, Clean Setup, @ Mention & 5-Law Ecosystem Truth"
phase: session-trajectory-canvas-and-ecosystem-truth
status: uat_pending
engineering_status: engineering_verified
engineering: ENGINEERING_VERIFIED
acceptance: UAT_PENDING   # UAT_PENDING | PARTIAL | DONE (owner only)
candidate: 41a0ed2
commit_range: c6ef688..41a0ed2
snapshot: .local-builds/aaea72e0970f3b43ca80f99c8b849e6fdbbaf6254ca07ff3d5cd021097ad253a
date: 2026-12-07
updated: 2026-12-07T07:40:00Z
---

# UAT: Phase `E4.6` — `session-trajectory-canvas-and-ecosystem-truth`

- **Engineering Status:** `ENGINEERING_VERIFIED`
- **Owner Acceptance:** `UAT_PENDING` *(only human acceptance marks `DONE`)*
- **Spec & Architecture Anchors:** [`SPEC-E4-01` Rev 2](../../SPEC.md) (`REQ-E4-11`, `REQ-E4-12`, `REQ-E4-13`, `REQ-E4-14`, `J5`, `S15..S20`), [`UI-SPEC-E4-01` Rev 2](../../UI-SPEC.md), [`ADR-014`](../../architecture/ADR-014-session-bound-trajectory-canvas-mention-and-ecosystem-truth.md), [`TICKET-INDEX.md`](./TICKET-INDEX.md)
- **Promoted Snapshot:** `.local-builds/aaea72e0970f3b43ca80f99c8b849e6fdbbaf6254ca07ff3d5cd021097ad253a` (wired in `~/.config/opencode/opencode.json`)

---

## Engineering evidence

### Commit & Review Ledger (`c6ef688..41a0ed2` + pending docs closeout)

| Commit | Scope | Independent Review & Gate Status |
|---|---|---|
| `c6ef688` | `ADR-014` accepted, `SPEC-E4-01` Rev 2 & `UI-SPEC-E4-01` Rev 2 approved, Phase `E4.6` sliced (`E46-01..E46-05`) | Independent `/spec-review` Pass #2 **`PASS`** |
| `03600b4` | `E46-01`: Core trajectory/`@ Mention`/`record-normalize` domain, newline-preserving sanitizer, artifact/closeout/auto-split truth, git-intel fixes, ACP spellings, dead-code deletion | 2-instance independent `/code-review` (`Spec` + `Standards/Security`) -> BOTH **`PASS`** |
| `d1507fc` | `E46-02`: Store session trajectory/canvas queries, `idx_commit_batch_project_time`, latest-per-scope staleness, `+embed_model = ?` vector isolation, batched lookup, view fixes | 2-instance independent `/code-review` (`Spec` + `Standards/Security`) -> BOTH **`PASS`** |
| `e6cd0ec` | `E46-03`: Observers quote-aware receipts, root & child `turn_anchor` I/O, clean `DO NOT RE-PROPOSE`, Antigravity/T3 6h ceiling & tail-1MB read, dead-code deletion | 2-instance independent `/code-review` (`Spec` + `Standards/Security`) -> BOTH **`PASS`** |
| `4438221` | `E46-04`: Daemon trajectory/canvas/prefetch routes, poller hygiene, `fallback:local-dense-384` & `< 50 ms` search, unified `record-ops`/MCP parity, hooks/CLI/install & plain-NL skills | 2-instance independent `/code-review` (`Spec` + `Standards/Security`) -> BOTH **`PASS`** |
| `824d797` | `E46-05`: 3-tab session-bound Desktop GUI (`1:Trajectory`, `2:Map`, `3:Setup`), retire `hub-tab.tsx` & 3 obsolete IPC methods (`13` live), `@ Mention` chips, `ComposerPill`, `launcher.ts`, `adr014` boundaries, `J5`/`S15..S20` proof | 2-instance independent `/code-review` (`Spec` + `Standards/Security`) -> BOTH **`PASS`** |
| `8689c25` | Whole-codebase remediation wave from `/blast-radius` + 2× `/interrogate`: HTTP `X-Hivemind-Repo`, pure-NL `hivemind_traverse` edges & opt-in `tableCounts`, OpenCode Steward guard & compaction fixes, attachment/handoff/title scrubbing, `/handoffs/stage` successor run, unified 5-signal `hasObservedSessionActivity`, `gui.tsx` -> `panel-body.tsx` split, unregistered-dir isolation, fail-closed `launcher.ts`, Codex TOML validation, expanded `.dependency-cruiser.cjs` & `test/boundaries.test.ts` gates | Full `prepublishOnly` **`PASS`** |
| `41a0ed2` | Project-local verifier skill [`.agents/skills/verify-hivemind-substrate/`](../../../.agents/skills/verify-hivemind-substrate/SKILL.md) (registered in `.agents/skills.json`) | Drives A–D **`PASS`** |

### Automated Gates & Live Dogfooding Proofs

| Check / Drive | Command / Surface | Verified Result |
|---|---|---|
| Full release gate (`prepublishOnly`) | `bun run prepublishOnly` | **PASS** — `tsc --noEmit && tsc -p tsconfig.gui.json --noEmit` (`0` errors); `depcruise` (`0` violations across `196` modules / `1,046` deps including `scripts` and `bin`); dual bundles built (`dist/session-archive.ts` `90,188` B, `dist/gui-experimental.cjs` `429,002` B, `0` `__dirname`/host-path/`launcher.json` leaks, 3-arg `new Function` window sandbox pass); `bun test test/` (`330 pass, 1 opt-in skip, 0 fail, 6,615 expect() calls` across `14` files) |
| Verifier **Drive A** (`a-dist`) | Release / dist sandbox check | **PASS (`2/2`)** — `0` executable host/path leaks; 3-arg `new Function` window sandbox green |
| Verifier **Drive B** (`isolated /tmp`) | `verify-isolated-drive.ts --drive b` | **PASS (`14/14`)** — daemon lifecycle, `0600` perms, `init`, `run` flag/stdout forwarding + scrub, `hook antigravity` (`0` `Commit undefined`), `setup --global --check` (`0` repo dirtying), auth `403`/`401`, blank session `HTTP 200`, active trajectory + subagent I/O + canvas + related runs, slim `10`-key `/hub`, `fallback:local-dense-384` (`14/14` `with_vec`), Wing-scoped MCP search (`0` `results === hits` dup), `doctor --strict` & `--fix` idempotent, `/tmp` cleaned |
| Verifier **Drive C** (`ARCHIVE_REAL_DB=1`) | `ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts` | **PASS** — `3,386` assertions in `8.43s`; `0` new `-shm`/`-wal` sidecars across live `~/.local/share/opencode`, `~/.gemini`, and `~/.t3` |
| Verifier **Drive D** (Live Host Snapshot & Daemon Parity) | Snapshot promotion + live daemon + live repos | **PASS** — snapshot `aaea72e0970f3b43ca80f99c8b849e6fdbbaf6254ca07ff3d5cd021097ad253a` promoted to `~/.config/opencode/opencode.json` (`local-build.mjs check`: `status: "clean"`, `fresh`); all `4` global plain-English skills updated (`setup-skills --global`); `setup --global --check` (`0` repo pollution); live `doctor --fix` (`25/25` objects pass, `812` legacy stale workstreams closed, `4` non-living `.agents/**`/`*-FORMAT.md` rows purged); E4.6 daemon running (`fallback:local-dense-384`, `with_vec: 128` immediately); live `hivemind-steward-oc-devin-dev` (`firstTitle: "Wave 2 Handoff And Ship"`, `traj: 200 active 29.7 KB`, `blank: 200`, `search: hybrid_vector`, `hasResultsDup=false`) and `hivemind-substrate` (`traj: 200 active 32.2 KB`, `hook antigravity`: `0` `Commit undefined`) |

### Requirement Coverage Map (`E4.6` Scope)

| Requirement | Automated Proof | Human Visual / Interactive UAT (`J5`) |
|---|---|---|
| `REQ-E4-11` (Packaging, global-default setup, docs) | `prepublishOnly`, Drive A, Drive B (`setup --global --check`, `run` flag/stdout), Drive D (`setup-skills --global`) | Test `6` (`3:Setup` installed-only + global wiring UX) |
| `REQ-E4-12` (7-module DAG, `25`-object DDL, bundle isolation, dead-code deletion) | `prepublishOnly` (`depcruise` `196` modules / `1,046` deps, `test/boundaries.test.ts`, 3-arg sandbox), Drive A, Drive D (`25/25` objects) | Automated-complete (zero visual-only requirement beyond bundle load verified across Tests `1–8`) |
| `REQ-E4-13` (`1:Trajectory`, `2:Map`, `3:Setup`, `@ Mention`, exact `13` IPC methods, `ComposerPill`) | `test/gui-ipc.test.ts`, `test/gui-plugin.test.ts`, `test/e2e-control-plane.test.ts`, Drive B, Drive D (`traj: 200`, `blank: 200`) | Tests `1`, `2`, `3`, `4`, `5`, `6`, `8` |
| `REQ-E4-14` (5-Law `EQL-1..5`, `< 50 ms` scoped search, `fallback:local-dense-384`, pure-NL auto-retrieval) | `test/core.test.ts`, `test/store.test.ts`, `test/observers.test.ts`, `test/daemon-e3.test.ts`, `test/opencode-surface.test.ts`, Drives B–D | Tests `2`, `6`, `7` |

---

## How to start

The promoted snapshot (`aaea72e0970f3b43ca80f99c8b849e6fdbbaf6254ca07ff3d5cd021097ad253a`), global skills, and E4.6 daemon are already active on this machine. The agent never restarts your host app:

1. **Restart or reload OpenCode Desktop** so it loads the promoted `aaea72e0970f...` GUI/server snapshot.
2. Open **`hivemind-steward-oc-devin-dev`** (or **`hivemind-substrate`**) in OpenCode Desktop.
3. Toggle the right-hand Hivemind Control Center via **`Cmd + Shift + H`** or **`/hivemind`**.

---

## Tests

> Only human-only visual, interactive, and live OpenCode Desktop feel checks (`J5`) are listed below. All backend, DB, MCP, CLI, bundle, and live-API contracts are already verified in the Engineering Evidence section above.

### 1. Clean 3-Tab Shell & Zero Legacy Wall Spam (`REQ-E4-13`, `J5`, `S15`)

do: After reloading OpenCode Desktop, open `hivemind-steward-oc-devin-dev` (or `hivemind-substrate`) and open the right-hand Hivemind panel.
expect: The panel displays exactly **`1:Trajectory`**, **`2:Map`**, and **`3:Setup`** with clean OpenCode-native styling — zero `WORKSTREAMS (101)` lists, zero `LIVING ARTIFACT CHAIN` blocks, zero raw `/private/var/folders/...` bash dumps, and zero neutral grey error badges.
result: pending   # pending | pass | issue | skipped | blocked

### 2. Active-Session Trajectory & Progressive Disclosure (`REQ-E4-13`, `REQ-E4-14`, `J5`, `S15`)

do: Click a past multi-turn session on OpenCode's left sidebar, inspect `1:Trajectory`, expand a turn, expand one of its nested subagents, and expand Related Cross-Harness Activity (if present).
expect: `1:Trajectory` automatically switches to that exact session with a compact header and one honest status badge; turns start collapsed -> expanding shows Input Prompt, Tasks & Loops, Assistant Output Summary, default-collapsed Nested Subagents (expanding reveals subagent Input Prompt & Output Summary), and default-collapsed Related Cross-Harness Activity.
result: pending   # pending | pass | issue | skipped | blocked

### 3. Click-to-`@ Mention` Across Native & Steward Providers (`REQ-E4-13`, `J5`, `S16`)

do: Click **`@ Mention`** on a turn, nested subagent, or related cross-harness run inside `1:Trajectory` (or `2:Map`), and test attaching in both a native OpenCode chat and a Steward-hosted chat (e.g., Antigravity or Devin).
expect: A native composer note chip attaches cleanly into the composer, focuses the composer input automatically, preserves structured anchor context without flattened text garbage, and submits cleanly across both native OpenCode and Steward providers.
result: pending   # pending | pass | issue | skipped | blocked

### 4. Blank 0-Turn Session Picker & Context Pull (`REQ-E4-13`, `J5`, `S15`, `S16`)

do: Open a brand-new blank session (`0` turns) and interact with the search/filter pills and **`@ Mention`** inside `1:Trajectory`.
expect: `1:Trajectory` loads cleanly (no error banner) with a calm Repo/Branch/Verification pulse and a searchable 4-layer Recent Human Sessions picker free of subagent prompt junk (`You are a subagent...`) or 0-turn dead clicks; clicking **`@ Mention`** attaches the chosen prior session directly into the new blank chat.
result: pending   # pending | pass | issue | skipped | blocked

### 5. Interactive `2:Map` Relationship Canvas & Docked Inspector (`REQ-E4-13`, `J5`)

do: Switch to **`2:Map`**, drag to pan, zoom with wheel and `[+]`/`[-]`/`[Fit]`, click a `+N` branch toggle, and click a node to open the Docked Node Inspector.
expect: The SVG/HTML relationship canvas renders smoothly without layout clipping; pan, zoom, `[Fit]`, and `+N` branch expansion respond crisply; clicking any node opens the Docked Node Inspector with accurate timeline (`started_at -> ended_at`), I/O details, **`@ Mention in Chat`**, and **`Open Session`**.
result: pending   # pending | pass | issue | skipped | blocked

### 6. Clean `3:Setup` Installed-Only View & Collapsed Utility Drawers (`REQ-E4-11`, `REQ-E4-13`, `REQ-E4-14`, `J5`, `S20`)

do: Switch to **`3:Setup`** and scan the primary layout, then expand `Other Harnesses`, `ACP Agent Catalog`, and `Health Diagnostics (Doctor)` if desired.
expect: Only installed harnesses appear in the primary list (uninstalled harnesses are tucked inside collapsed `Other Harnesses`, with zero permanent false yellow banners); Local Vector Embedder shows live `with_vec / total_chunks` and `[Prefetch Models]`; `ACP Agent Catalog` and `Health Diagnostics (Doctor)` start collapsed cleanly.
result: pending   # pending | pass | issue | skipped | blocked

### 7. Pure Natural-Language Agent Auto-Retrieval (`REQ-E4-14`, `J5`, `S17..S19`)

do: In a fresh chat, prompt an agent using pure natural language with **zero** Hivemind tool names (for example, ask what files/decisions relate to a feature or reference a past session by topic).
expect: The agent automatically discovers and invokes Hivemind MCP tools/skills from plain natural language and grounds its answer in real project history, files, and decisions cleanly.
result: pending   # pending | pass | issue | skipped | blocked

### 8. Compact Bottom Bar Collapse (`REQ-E4-13`, `J5`)

do: Toggle collapse on the bottom Hivemind status bar (`Slot["window.bottom"]`) in OpenCode Desktop.
expect: The bottom bar compacts cleanly into a slim collapsed state without leaving a tall blank placeholder bar eating viewport height.
result: pending   # pending | pass | issue | skipped | blocked

---

## Manual-only

- **Live OpenCode Desktop Electron rendering, pointer/wheel ergonomics, composer chip visual attachment & focus feel (`Tests 1–6, 8`):** Solid-DOM, IPC contracts, window-sandbox eval, and live daemon HTTP responses are automated, but actual Electron CSS rendering, pan/zoom smoothness, Steward composer-chip visual fidelity, and bottom-bar collapse geometry require human visual inspection in OpenCode Desktop.
- **Live LLM natural-language tool/skill triggering (`Test 7`):** Schema wording, skill installation, and Wing-scoped MCP responses are automated; verifying that a real interactive model organically chooses Hivemind tools from pure natural language requires a live host turn.
- **Unapproved external/remote operations:** Remote `git push`, `npm publish`, GitHub issue tracker sync, and edits to sibling `../hivemind-steward-oc-devin-dev` remain intentionally out of scope pending separate owner authorization.

---

## Dogfooding

- Promoted snapshot `.local-builds/aaea72e0970f3b43ca80f99c8b849e6fdbbaf6254ca07ff3d5cd021097ad253a` active in `~/.config/opencode/opencode.json` (`local-build.mjs check`: `clean` / `fresh`), all `4` plain-English global skills updated (`~/.agents/skills/`), live `doctor --fix` clean (`25/25` objects), and E4.6 daemon running with `fallback:local-dense-384` (`with_vec: 128`) on both `hivemind-steward-oc-devin-dev` and `hivemind-substrate`.
- Next real OpenCode Desktop sessions on `hivemind-steward-oc-devin-dev` and `hivemind-substrate` will continuously dogfood `1:Trajectory`, `2:Map`, `3:Setup`, Click-to-`@ Mention`, and pure-NL MCP retrieval.

---

## Summary

total: 8 · pass: 0 · issue: 0 · pending: 8 · skipped: 0 · blocked: 0

---

## Gaps

<!--
- truth: "<expected behavior>"
  test: <n>
  severity: <blocker|major|minor|cosmetic>
  reason: "<owner's verbatim words>"
  resolved_by: <plan id, written when the plan lands>
-->

---

## Owner Sign-Off

> Mark acceptance only after completing the visual & interactive checks above in OpenCode Desktop.

- **Decision:** `[ ] Accepted (promote E4.6 to DONE)`  |  `[ ] Gaps Found (record verbatim under ## Gaps and route to gap PLAN.md)`
- **Reviewed by:** _pending owner_
- **Date:** _pending_
- **Notes:** _none_
