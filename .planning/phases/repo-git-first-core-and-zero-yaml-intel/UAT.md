---
id: UAT-E3-1
kind: uat
uri: hm://coding-projects/hivemind-substrate/phases/repo-git-first-core-and-zero-yaml-intel/UAT
title: "Wave 1 (E3.1) UAT: Repo/Git-First Core, Zero-YAML Intelligence & Wave 1 CLI"
phase: repo-git-first-core-and-zero-yaml-intel
status: ENGINEERING_VERIFIED
uat_status: UAT_PENDING
engineering: ENGINEERING_VERIFIED
acceptance: UAT_PENDING   # UAT_PENDING | PARTIAL | DONE (owner only)
candidate: 2bd4c24ba33a7b5961cc819efadbcda9184b86ac
superseded_by_candidate: e92d042725a9e015a1cde1bd7456b9082f7b9a4c
superseded_by_snapshot: .local-builds/42ad5d6d9db9e90855c8c56e27489ced89eb6f52a5bcdd5a10abb0a77f5f2f39
snapshot: dist/session-archive.ts (941807 bytes via bun run build)
updated: 2026-12-06T04:01:00Z
---

# UAT: Wave 1 (`E3.1` / `VS-1`) — `repo-git-first-core-and-zero-yaml-intel`

- **Engineering Status:** `ENGINEERING_VERIFIED`
- **Owner Acceptance:** `UAT_PENDING` (only human acceptance marks `DONE`)
- **Spec Coverage:** `REQ-E3-01`, `REQ-E3-02`, `REQ-E3-03`, `REQ-E3-04`, `REQ-E3-07`, `REQ-E3-12` (plus pure `src/core/` foundations for `REQ-E3-06` and `REQ-E3-11` landed in `E31-02`)
- **Tickets:** `E31-01`, `E31-02`, `E31-03`, `E31-04`, `E31-05`

## Engineering evidence

| Check | Command | Result |
|---|---|---|
| TypeScript strict check | `bun run typecheck` | Exit `0` (`0` errors) |
| Boundary & DAG ratchet | `bun run lint:boundaries` | Exit `0` (`0` violations across `194` modules, `1059` dependencies) |
| Build bundle | `bun run build` | Exit `0` (`dist/session-archive.ts`, `941807` bytes) |
| Full test suite (clean run) | `bun run test` | `396 pass, 1 skip, 0 fail` (`6466` expects across `33` files, `27.46s`; `realdb.test.ts` skipped without `ARCHIVE_REAL_DB=1`; note an initial full-suite run saw 1 timing-jitter failure in legacy E2 `test/persist.test.ts:539` `2.774ms` vs `< 2ms`, which passed `19/19` isolated and `396/396` on clean re-run) |
| Wave 1 unit & integration suites | `test/{boundaries,core,store,git-intel,cli-wave1}.test.ts` | `boundaries`: `37` pass; `core`: `16` pass; `store`: `7` pass; `git-intel`: `10` pass; `cli-wave1`: `8` pass (incl. `opencode@v2` Stage A init in `1983.32ms`, `< 5s`, `< 15 MB` DB, `0` dirty files) |
| Local build manifest check | `node scripts/local-build.mjs list` | Exit `0` (`11` owned local builds listed, Wave 1 CLI & skill sources tracked) |
| Isolated CLI smoke drive | `HIVEMIND_HOME=<tmp> bun src/cli/index.ts init --repo . --json` & `orient --repo . --json` | Exit `0` (`init`: `759.48ms`, `148` commits, `1840` co-change edges, `176` repo docs; `orient`: `312` tok; `0` dirty repo files added; temp dir cleanly removed) |

## How to start

Wave 1 ships the standalone `hivemind` CLI (`src/cli/index.ts`, `0755`) and bundled `skills/hivemind-project-init/SKILL.md` prior to Wave 2 daemon/OpenCode plugin cutover (`E32-*`) and Wave 3 Desktop GUI cutover (`E33-*`).

1. Run commands directly via `bun src/cli/index.ts <command>` (or install the linked bin in a local shell).
2. To test without touching your primary `~/.hivemind/` state, prefix commands with `HIVEMIND_HOME=/tmp/hm-uat` (and remove `/tmp/hm-uat` afterward).

## Tests

### 1. Out-of-Repo Stage A Init, Clean Git Status & Markdown Views (`REQ-E3-01`, `REQ-E3-03`)

do: Run `bun src/cli/index.ts init --repo . --json` and `bun src/cli/index.ts init --repo ../hivemind-steward-oc-devin-dev --json`, then inspect `git status` in both repos and read `~/.hivemind/projects/*/00-INDEX.md`.
expect: Both invocations complete in `< 5 s` with `init_stage: "A_deterministic"`, `commits_indexed > 0`, `modules >= 1`, `repo_docs >= 1`, zero files created in either repository (`git status` unchanged, no `.hivemind/` folder, `git config core.hooksPath` unchanged), and concise `00-INDEX.md` views (`<= 500` tok) present under `~/.hivemind/projects/`. Re-running `init` is idempotent.
result: pending   # pending | pass | issue | skipped | blocked

### 2. Passive Git Tracking & Rebase/Squash Survival (`REQ-E3-02`)

do: In a disposable temporary Git repo (`git init`), initialize with `hivemind init --repo <tmpRepo> --json`, make two commits, squash or amend one via `git commit --amend` / `git rebase`, then run `hivemind init --repo <tmpRepo> --json` and `hivemind orient --repo <tmpRepo> --json`.
expect: `.git/hooks/*` and `core.hooksPath` remain untouched; `orient` reflects the rewritten `HEAD` without crashing or duplicating active commit batches (`is_reachable = 0, superseded_by_sha` tracked in SQLite).
result: pending   # pending | pass | issue | skipped | blocked

### 3. Polyglot Stage B Enrichment & Anti-Hallucination Validation (`REQ-E3-03`)

do: Pipe a valid Stage B JSON payload (with real `root_path`, `entrypoints`, `test_commands`, and real `HEAD` SHA) into `bun src/cli/index.ts ingest-map --repo . --stdin --json`, then pipe a second payload containing a non-existent path (`src/does-not-exist.ts`) or bogus SHA (`deadbeef...`).
expect: The valid payload exits `0`, updates `init_stage` to `B_enriched`, and enriches `orient`/`impact`; the hallucinated payload exits non-zero loudly with a typed validation error and leaves zero partial writes in SQLite.
result: pending   # pending | pass | issue | skipped | blocked

### 4. Opt-In `--portable` Custody, Secret/PII Scrubbing & Disposable Rebuild (`REQ-E3-01`, `REQ-E3-04`)

do: In a disposable temporary Git repo, run `hivemind init --repo <tmpRepo> --portable --json`, record a `decision` containing a synthetic email/token (e.g. `alice@example.com` + `sk-test-example`), delete `~/.hivemind/control-plane.sqlite` (or `$HIVEMIND_HOME/control-plane.sqlite`), and run `hivemind rebuild --repo <tmpRepo> --json`.
expect: `.hivemind/{map.md, decisions.jsonl, patterns.jsonl}` and `.gitattributes` (`merge=union`) are written only when `--portable` is passed; synthetic email/secret tokens are redacted (`[REDACTED:*]`) while valid SHAs/checksums are preserved; and `rebuild` restores project rows and the `dec_*` decision from `.hivemind/decisions.jsonl`.
result: pending   # pending | pass | issue | skipped | blocked

### 5. Grounded `orient` / `traverse` / `impact` / `record` & `O(dirty)` `run` Receipts (`REQ-E3-03`, `REQ-E3-07`)

do: Run `bun src/cli/index.ts orient --repo . --json`, `traverse --repo . --query "store" --depth 2 --json`, `impact --repo . --paths src/store/index.ts --json`, and in a temp repo run `hivemind run --repo <tmpRepo> --json -- bun test` on a failing then fixed change.
expect: `orient` (`<= 600` tok), `traverse` (`<= 800` tok), `impact` (`<= 600` tok), and `record` (`<= 300` tok) honor token budgets; `hivemind run` writes a `VerificationReceipt` (`rcpt_*`) with an `O(dirty)` digest without creating dangling `.git/objects`, marks prior receipts stale after subsequent edits, and synthesizes a `LearnedPattern` (`pat_*`) only for bounded repairs (`<= 15` files, `<= 400` LOC).
result: pending   # pending | pass | issue | skipped | blocked

### 6. Bundled Skill Installation & Wave 1 Boundary/Cutover Safety (`REQ-E3-03`, `REQ-E3-12`)

do: Run `bun src/cli/index.ts setup-skills --project /tmp/hm-skill-uat --json` twice (then clean up `/tmp/hm-skill-uat`), and verify `bun run lint:boundaries` and `src/cli/index.ts` permissions (`ls -l src/cli/index.ts`).
expect: First `setup-skills` installs `.agents/skills/hivemind-project-init/SKILL.md` matching `skills/hivemind-project-init/SKILL.md`; second run reports `unchanged`; `src/cli/index.ts` is executable (`-rwxr-xr-x`) with `#!/usr/bin/env bun`; `lint:boundaries` reports `0` violations across active Wave 1 modules while frozen E2 legacy surfaces remain unbroken until Wave 2/3.
result: pending   # pending | pass | issue | skipped | blocked

## Manual-only

- **Live multi-repo owner ergonomics (`hivemind-substrate` + `hivemind-steward-oc-devin-dev`):** Inspecting real developer ergonomics of `00-INDEX.md` readability and `orient`/`impact` output across your live local repositories requires owner review outside synthetic temp-repo fixtures.
- **Wave 2/3 surfaces (deferred by design):** Live OpenCode plugin lifecycle hooks, loopback HTTP MCP (`hivemind_orient`/`traverse`/`impact`/`record`), cross-harness SQLite observers, and OpenCode Desktop GUI panels are Wave 2 (`E3.2`) and Wave 3 (`E3.3`) deliverables and are not active yet in Wave 1.

## Dogfooding

- Next session (`E3.2` kickoff): Run `hivemind orient --repo . --json` and `hivemind impact --repo . --paths src/store/index.ts --json` via `bun src/cli/index.ts` against an isolated `HIVEMIND_HOME` or real `~/.hivemind/` to verify live Stage A/B workflow utility while building `src/observers/` and `src/daemon/`.

## Summary

total: 6 · pass: 0 · issue: 0 · pending: 6 · skipped: 0 · blocked: 0

## Gaps

<!--
- truth: "<expected behavior>"
  test: <n>
  severity: <severity>
  reason: "<owner's words>"
  resolved_by: <plan id, written when the plan lands>
-->
