---
id: UAT-E2-2
kind: uat
uri: hm://coding-projects/hivemind-substrate/phases/cross-harness-handoff-and-acp-registry/UAT
title: "Phase E2.2 UAT: Cross-Harness Handoff & ACP Registry"
phase: cross-harness-handoff-and-acp-registry
status: uat_pending
engineering_status: ENGINEERING_VERIFIED
updated: 2026-12-04
commit: a8ec9e9
snapshot: .local-builds/1a86bd5d5da2704318c553b0e2f513817bb43686237f56e4f39fd36e4d7954dd
---

# Phase E2.2 UAT — `cross-harness-handoff-and-acp-registry`

- **Status:** `ENGINEERING_VERIFIED` · `UAT_PENDING` (only human acceptance marks `DONE`)
- **Commit Verified:** `a8ec9e9` (includes `CTL2-01` `0eff769`, `CTL2-02` `1603373`, and `CTL4-01` `a8ec9e9`)
- **Build Snapshot:** `.local-builds/1a86bd5d5da2704318c553b0e2f513817bb43686237f56e4f39fd36e4d7954dd`
- **Spec Coverage:** `REQ-CTL-04`, `REQ-CTL-05`, `REQ-CTL-07`, `REQ-CTL-11` (`VS-2` + Tier-1 `VS-5`)

## Automated Verification Evidence (Measured)

| Gate | Command | Result |
|---|---|---|
| Full test suite | `bun test` | `309 pass, 1 skip, 0 fail` (`5,781` expects across `27` files) |
| Typecheck | `bun run typecheck` | Exit `0` (`0` errors) |
| Server plugin bundle | `bun run build` | Exit `0` (`dist/session-archive.ts`, `747,941` bytes, `0` non-builtin runtime imports) |
| Snapshot build | `node scripts/local-build.mjs build` | Exit `0` (`1a86bd5d5da2...`) |
| Monolith & boundary guard | `bun test test/boundaries.test.ts` | `27 pass, 0 fail` (`continuity.ts` `2,267 -> 82` LOC barrel; `8 / 9` legacy monoliths split) |

## Ticket Receipts

- **`CTL2-01` (`0eff769`):** Zero-runtime-dep `packages/acp-contract/` (`@hivemind/acp-contract` exported at `./acp-contract`), `src/registry/{acp-registry,dialect-router}.ts` (`594/552` LOC), explicit `quarantine.json` overlay (`QuarantinedHarnessError`), honest `v1-verified` vs `unprobed` matrix labels, fail-closed 3-state `ArtifactIntegrityVerdict` (`local-override` > `sha256-verified` > opt-in `unpinned-upstream`), and client-resolved `RegistryHarnessId` dialect keying (`test/acp-registry.test.ts`).
- **`CTL2-02` (`1603373`):** Split `src/viewports/continuity.ts` (`2,267 -> 82` LOC barrel) into `< 600` LOC `compaction-packet.ts` (`532`), `continuity-queries.ts` (`572`), and `provenance-view.ts` (`582`) with `BEGIN IMMEDIATE`, read-only compaction/provenance, child-session preservation, and dead `LIKE` branch removal; shipped `src/control/handoff.ts` (`570` LOC) enforcing `< 1,200`-tok `HandoffPacket` budgets, zero foreign session ID transplantation, Quarantine refusal, Tier-1 live `session.create + prompt` dispatch carrying `intentPivotSummary` and `[path:L1-L2]` spans, Tier-2 portable staging, and honest ACP v1 mid-turn steer fallback; updated `src/tui/harnesses-tab.tsx` (`160` LOC) for zero-clipping `100x32` rendering (`test/handoff.test.ts`, `test/continuity.test.ts`).

## Owner UAT Checklist (Human Acceptance Pending)

1. **ACP Registry & Quarantine Safety (`REQ-CTL-11`):**
   - Inspect `4:Harnesses` at `100x32`: verify each entry shows `v1-verified` vs `unprobed`, 3-state artifact integrity (`Local override` / `SHA-256 verified` / `Unpinned upstream`), and split `<= 78`-char metadata rows with zero mid-word clipping or mechanical leaks.
   - Attempt `[h]` handoff to a quarantined harness and confirm immediate refusal (`[h] Handoff refused (Quarantined)`).
2. **Cross-Harness Handoff Without Foreign Session Transplantation (`REQ-CTL-07`):**
   - Trigger Tier-1 live handoff and confirm the target session receives `< 1,200` tokens containing separated verified files, unverified files, blockers, `IntentPivot` summary, and `[path:L1-L2]` spans with `transplantedForeignSessionId = false` and `freshNativeTrajectory = true`.
   - Trigger Tier-2 CLI handoff and confirm a portable copyable Markdown + JSON bundle stages cleanly without mutating the source session.
3. **Read-Only Compaction Continuity (`REQ-CTL-04`, `REQ-CTL-07`):**
   - Confirm compaction packets synthesize strictly `{ readonly: true }` with `0` DB writes, yield when `event.result !== undefined` or Steward owns the provider, and preserve explicit child sessions without unintended root collapse.

## Owner Verdict

- [ ] **PASS** — Mark Phase `E2.2` `done`
- [ ] **GAPS FOUND** — Record gap items into a phase `PLAN.md`
