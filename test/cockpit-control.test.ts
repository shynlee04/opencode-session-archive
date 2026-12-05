import { describe, expect, test } from "bun:test"
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import path from "node:path"
import {
  OpenCode,
  type OpenCodeClient,
  type PermissionReplyInput,
  type SessionInterruptInput,
  type SessionPromptInput,
} from "@opencode/client"
import {
  COCKPIT_RPC,
  COCKPIT_RPC_ID,
  COCKPIT_UPDATED_EVENT,
  SUBSTRATE_RPC_ID,
  cockpitRpcContract,
  type AgentRunSummary,
  type CockpitAction,
  type CockpitActionItem,
  type CockpitSnapshot,
  type IntentRouteResult,
  type PlainTimelineEntry,
  type RegistryHarnessEntry,
  type VerificationReceiptRecord,
} from "../src/rpc.ts"
import {
  MAX_FOOTER_PILL_CHARS,
  buildCockpitSnapshot,
  createCockpitState,
  deriveHonestAgentStatus,
  formatCockpitFooterPill,
  reduceCockpitState,
} from "../src/control/cockpit-state.ts"
import { buildHandoffPacket, routeNaturalLanguageIntent } from "../src/control/intent-router.ts"
import {
  dispatchHandoffSession,
  dispatchPauseAgent,
  dispatchPermissionReply,
  dispatchSteerPrompt,
  runImpactedTestsAsync,
  toPermissionDecision,
  type CockpitDispatchClient,
  type DispatchPauseAgentInput,
  type DispatchPermissionReplyInput,
  type DispatchSteerPromptInput,
} from "../src/control/action-dispatch.ts"
import { createPlugin } from "../src/plugin.ts"
import { DEFAULT_ACP_REGISTRY_DIR } from "../src/registry/acp-registry.ts"
import { initSyncDatabase } from "../src/honeycomb/schema-ddl.ts"
import { recordVerificationReceipt } from "../src/governance/closeout-gate.ts"
import { synthesizeErrorPattern } from "../src/kb/error-patterns.ts"
import { ensureContinuitySchema } from "../src/viewports/continuity.ts"
import { ensureSemanticDigestSchema } from "../src/viewports/semantic-digest.ts"
import type { Plugin } from "@opencode/plugin"

// Compile-time guard: banned mechanical telemetry keys must NOT exist on CockpitSnapshot.
type BannedMechanicalKeys =
  | "topCentralFiles"
  | "mudballHotspots"
  | "tokenEconomics"
  | "freshFiles"
  | "sliceFiles"
  | "staleFiles"
  | "pagerank"
  | "exportedSymbols"
type AssertNever<T extends never> = T
type _NoBannedSnapshotKeys = AssertNever<Extract<keyof CockpitSnapshot, BannedMechanicalKeys>>
type AssertExact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never
type _IntentRouteKinds = AssertExact<
  IntentRouteResult["kind"],
  "steer" | "handoff" | "cancel_and_summarize" | "clarify"
>
type _CockpitActionKinds = AssertExact<
  CockpitAction["kind"],
  "snapshot" | "steer" | "handoff" | "resolveAction" | "pauseAgent"
>
type _CockpitResolveActionAssignable = AssertAssignable<
  CockpitAction,
  { readonly kind: "resolveAction"; readonly actionId: string; readonly decision: "allow_once" }
>

const BANNED_HUMAN_STRINGS = [
  "PageRank",
  "GOD FILE",
  "GOD SYMBOL",
  "HIDDEN COUPLING",
  "AST estimate",
  "FRESH",
  "SLICE",
  "STALE",
  "interface ",
] as const

function makeReceipt(overrides: Partial<VerificationReceiptRecord> = {}): VerificationReceiptRecord {
  return {
    receiptUri: "hm://verification-receipt/ses_1/rcpt_1",
    sessionId: "ses_1",
    command: "bun test test/auth.test.ts",
    cwd: "/tmp/worktree",
    exitCode: 0,
    outcome: "pass",
    checksFresh: true,
    gitHeadSha: "abc1234",
    worktreeTreeSha: "def5678",
    testFilesSha256: { "test/auth.test.ts": "0".repeat(64) },
    stdoutExcerpt: "3 pass, 0 fail",
    stderrExcerpt: "",
    durationMs: 42,
    executedAt: "2026-12-04T04:00:00.000Z",
    ...overrides,
  }
}

function makeSampleAgents(): AgentRunSummary[] {
  return [
    {
      id: "lead-opencode",
      sessionId: "ses_lead",
      name: "OpenCode",
      harness: "opencode",
      harnessLabel: "OpenCode",
      role: "Lead",
      status: "Working",
      currentTask: "Coordinating auth redirect fix",
      changedFilesSummary: "src/auth/session.ts (+1)",
      changedPaths: ["src/auth/session.ts", "src/auth/pkce.ts"],
      latestCheck: "Pending verification",
      verifiedOutcome: false,
      lastUpdated: "1m ago",
    },
    {
      id: "agent-devin",
      sessionId: "ses_devin",
      name: "Devin",
      harness: "devin",
      harnessLabel: "Devin CLI",
      role: "Reviewer",
      status: "Verified pass",
      currentTask: "Audited auth redirect patch",
      changedFilesSummary: "src/auth/redirect.ts",
      changedPaths: ["src/auth/redirect.ts"],
      latestCheck: "Claimed complete, exit 1 on auth-pkce.test.ts",
      verifiedOutcome: false,
      claimedDone: true,
      lastCheckExitCode: 1,
      lastUpdated: "just now",
    },
    {
      id: "agent-agy",
      sessionId: "ses_agy",
      name: "Antigravity",
      harness: "antigravity",
      harnessLabel: "Antigravity",
      role: "Executor",
      status: "Waiting for you",
      currentTask: "Waiting to run integration tests",
      changedFilesSummary: "test/auth-redirect.test.ts",
      changedPaths: ["test/auth-redirect.test.ts"],
      latestCheck: "Needs approval for shell command",
      verifiedOutcome: false,
      lastUpdated: "2m ago",
    },
  ]
}

function makeSampleActions(): CockpitActionItem[] {
  return [
    {
      id: "act-perm-1",
      kind: "permission",
      title: "Run auth integration tests",
      detail: "Antigravity wants to run bun test test/auth-redirect.test.ts",
      sessionId: "ses_agy",
      requestId: "perm_req_1",
      agentId: "agent-agy",
      harness: "antigravity",
      resolved: false,
      primaryKey: "a",
      hint: "[a] allow once  [A] always  [d] deny",
    },
    {
      id: "act-nudge-1",
      kind: "nudge",
      title: "Impacted tests need a fresh run",
      detail: "src/auth/session.ts changed after last passing check",
      command: "bun test test/auth-redirect.test.ts",
      worktreeRoot: "/tmp/worktree",
      resolved: false,
      primaryKey: "y",
      hint: "[y] run impacted tests",
    },
  ]
}

function makeSampleHarnesses(): RegistryHarnessEntry[] {
  return [
    {
      id: "devin",
      name: "Devin",
      registryVersion: "3000.16.11",
      distributionKind: "binary",
      installCommand: "devin acp",
      expectedSha256: null,
      integrityVerdict: "local-override",
      authModes: ["oauth"],
      protocolVersion: 1,
      protocolProbeLabel: "v1-verified",
      localCliPath: "/usr/local/bin/devin",
      localCliVersion: "3000.16.11",
      hostOverrideNote: "Using local devin CLI",
      readiness: "Ready",
      quarantined: false,
      quarantineReason: null,
    },
    {
      id: "antigravity-acp",
      name: "Antigravity",
      registryVersion: "1.5.2",
      distributionKind: "binary",
      installCommand: "agy acp",
      expectedSha256: "a".repeat(64),
      integrityVerdict: "local-override",
      authModes: ["agent"],
      protocolVersion: 1,
      protocolProbeLabel: "v1-verified",
      localCliPath: "/usr/local/bin/agy",
      localCliVersion: "1.5.23",
      hostOverrideNote: "Host agy 1.5.23 overrides registry 1.5.2 .par",
      readiness: "Ready",
      quarantined: false,
      quarantineReason: null,
    },
    {
      id: "kiro",
      name: "Kiro CLI",
      registryVersion: "3.8.1",
      distributionKind: "binary",
      installCommand: "kiro-cli acp",
      expectedSha256: "b".repeat(64),
      integrityVerdict: "sha256-verified",
      authModes: ["terminal"],
      protocolVersion: 1,
      protocolProbeLabel: "v1-verified",
      localCliPath: null,
      localCliVersion: null,
      hostOverrideNote: null,
      readiness: "Not installed",
      quarantined: false,
      quarantineReason: null,
    },
    {
      id: "goose",
      name: "Goose",
      registryVersion: "1.4.0",
      distributionKind: "binary",
      installCommand: "goose acp",
      expectedSha256: "c".repeat(64),
      integrityVerdict: "sha256-verified",
      authModes: ["oauth"],
      protocolVersion: 1,
      protocolProbeLabel: "v1-verified",
      localCliPath: "/usr/local/bin/goose",
      localCliVersion: "1.4.0",
      hostOverrideNote: null,
      readiness: "Auth required",
      quarantined: false,
      quarantineReason: null,
    },
    {
      id: "vtcode",
      name: "VT Code",
      registryVersion: "0.9.0",
      distributionKind: "binary",
      installCommand: "vtcode acp",
      expectedSha256: null,
      integrityVerdict: "unpinned-upstream",
      authModes: ["api_key"],
      protocolVersion: 1,
      protocolProbeLabel: "unprobed",
      localCliPath: null,
      localCliVersion: null,
      hostOverrideNote: null,
      readiness: "Quarantined",
      quarantined: true,
      quarantineReason: "Missing windows builds in registry quarantine.json",
    },
    {
      id: "synthetic-agent",
      name: "Synthetic Agent",
      registryVersion: "0.1.0",
      distributionKind: "binary",
      installCommand: "synthetic-agent acp",
      expectedSha256: null,
      integrityVerdict: "local-override",
      authModes: ["agent"],
      protocolVersion: 1,
      protocolProbeLabel: "unprobed",
      localCliPath: "/usr/local/bin/synthetic-agent",
      localCliVersion: "0.1.0",
      hostOverrideNote: null,
      readiness: "Ready",
      quarantined: false,
      quarantineReason: null,
    },
  ]
}

describe("CTL1-01 Slice 1: Cockpit RPC contract & pure cockpit-state reducer", () => {
  test("exports COCKPIT_RPC method names, portable contract with zero runtime imports, and typed CockpitAction union", () => {
    const rpcSource = readFileSync(path.join(import.meta.dir, "../src/rpc.ts"), "utf8")
    const runtimeImports = rpcSource
      .split("\n")
      .filter((line) => line.startsWith("import ") && !line.startsWith("import type "))
    expect(runtimeImports).toEqual([])

    expect(COCKPIT_RPC).toEqual({
      snapshot: "cockpit:snapshot",
      steer: "cockpit:steer",
      handoff: "cockpit:handoff",
      resolveAction: "cockpit:resolveAction",
      pauseAgent: "cockpit:pauseAgent",
    })
    expect(COCKPIT_UPDATED_EVENT).toBe("cockpit:updated")
    expect(COCKPIT_RPC_ID).toBe("hivemind-substrate-cockpit")
    expect(cockpitRpcContract.id).toBe(COCKPIT_RPC_ID)
    expect(cockpitRpcContract.id).not.toBe(SUBSTRATE_RPC_ID)

    const snapVal = cockpitRpcContract.method[COCKPIT_RPC.snapshot].input["~standard"].validate({
      sessionID: "ses_1",
    })
    expect("value" in snapVal && snapVal.value.sessionID).toBe("ses_1")
    const badSnap = cockpitRpcContract.method[COCKPIT_RPC.snapshot].input["~standard"].validate({
      sessionID: 42,
    })
    expect("issues" in badSnap && (badSnap.issues?.length ?? 0) > 0).toBe(true)

    const validSteer = cockpitRpcContract.method[COCKPIT_RPC.steer].input["~standard"].validate({
      naturalLanguageInput: "Ask Devin to check tests",
    })
    expect("value" in validSteer && validSteer.value.naturalLanguageInput).toBe("Ask Devin to check tests")
    const badSteer = cockpitRpcContract.method[COCKPIT_RPC.steer].input["~standard"].validate({})
    expect("issues" in badSteer && (badSteer.issues?.length ?? 0) > 0).toBe(true)

    const badHandoff = cockpitRpcContract.method[COCKPIT_RPC.handoff].input["~standard"].validate({
      targetHarnessId: "devin",
      confirm: "yes",
    })
    expect("issues" in badHandoff && (badHandoff.issues?.length ?? 0) > 0).toBe(true)

    const badResolve = cockpitRpcContract.method[COCKPIT_RPC.resolveAction].input["~standard"].validate({
      actionId: "act-perm-1",
      decision: "bogus",
    })
    expect("issues" in badResolve && (badResolve.issues?.length ?? 0) > 0).toBe(true)

    const badPause = cockpitRpcContract.method[COCKPIT_RPC.pauseAgent].input["~standard"].validate({
      agentId: "   ",
    })
    expect("issues" in badPause && (badPause.issues?.length ?? 0) > 0).toBe(true)

    const badEvent = cockpitRpcContract.event[COCKPIT_UPDATED_EVENT]["~standard"].validate({
      reason: "",
    })
    expect("issues" in badEvent && (badEvent.issues?.length ?? 0) > 0).toBe(true)
  })

  test("projects honest Verified pass vs Claimed done — check failed (exit N) / Blocked and excludes banned mechanical telemetry", () => {
    const state = createCockpitState({
      leadHarness: "OpenCode",
      currentGoal: "Fix auth redirect loop and verify impacted tests",
      checksFresh: false,
      lastReceipt: null,
      agents: makeSampleAgents(),
      actions: makeSampleActions(),
      harnesses: makeSampleHarnesses(),
    })

    const snapshot = buildCockpitSnapshot(state)
    expect(snapshot.leadHarness).toBe("OpenCode")
    expect(snapshot.currentGoal).toBe("Fix auth redirect loop and verify impacted tests")
    expect(snapshot.attentionCount).toBe(2)
    expect(snapshot.latestOutcomeSummary.length).toBeGreaterThan(0)
    expect(snapshot.footerPillText.length).toBeGreaterThan(0)
    expect(snapshot.footerPillText.length).toBeLessThanOrEqual(MAX_FOOTER_PILL_CHARS)

    // Unverified agent claiming done with exit 1 MUST NOT show "Verified pass"
    const devin = snapshot.agents.find((a) => a.id === "agent-devin")
    expect(devin?.status).toBe("Claimed done — check failed (exit 1)")
    expect(devin?.verifiedOutcome).toBe(false)

    // Recording a fresh passing exit_code=0 receipt unlocks "Verified pass"
    const passingReceipt = makeReceipt({ exitCode: 0, outcome: "pass", checksFresh: true })
    const afterPass = reduceCockpitState(state, {
      type: "record_test_receipt",
      receipt: passingReceipt,
      actionId: "act-nudge-1",
      affectedAgentIds: ["agent-devin"],
    })
    const verifiedSnapshot = buildCockpitSnapshot(afterPass)
    expect(verifiedSnapshot.checksFresh).toBe(true)
    expect(verifiedSnapshot.attentionCount).toBe(1)
    expect(verifiedSnapshot.agents.find((a) => a.id === "agent-devin")?.status).toBe("Verified pass")
    expect(verifiedSnapshot.latestOutcomeSummary).toContain("Verified pass")
    expect(verifiedSnapshot.footerPillText.length).toBeLessThanOrEqual(MAX_FOOTER_PILL_CHARS)

    // Blocked agent stays "Blocked" even if checksFresh is true
    const blockedStatus = deriveHonestAgentStatus(
      {
        ...makeSampleAgents()[1]!,
        status: "Verified pass",
        blocker: "OAuth token expired",
      },
      { checksFresh: true, lastReceipt: passingReceipt },
    )
    expect(blockedStatus).toBe("Blocked")

    // Receipt-less checksFresh=true MUST NOT fabricate "Verified pass" or "Checks passing"
    const receiptlessStatus = deriveHonestAgentStatus(
      {
        ...makeSampleAgents()[1]!,
        status: "Verified pass",
        verifiedOutcome: true,
        claimedDone: true,
        lastCheckExitCode: 0,
      },
      { checksFresh: true, lastReceipt: null },
    )
    expect(receiptlessStatus).toBe("Claimed done — check failed")

    const receiptlessPill = formatCockpitFooterPill({
      agents: makeSampleAgents(),
      actions: [],
      checksFresh: true,
      lastReceipt: null,
    })
    expect(receiptlessPill).toContain("Checks pending")
    expect(receiptlessPill).not.toContain("Checks passing")

    // Blocked agent WITHOUT blocker text MUST stay "Blocked" even when affected by a passing receipt
    const blockedWithoutText: AgentRunSummary = {
      ...makeSampleAgents()[1]!,
      id: "agent-blocked-notext",
      status: "Blocked",
      blocker: undefined,
      verifiedOutcome: false,
      claimedDone: true,
    }
    const afterReceiptOnBlocked = reduceCockpitState(
      createCockpitState({ agents: [blockedWithoutText], actions: makeSampleActions(), harnesses: makeSampleHarnesses() }),
      {
        type: "record_test_receipt",
        receipt: passingReceipt,
        affectedAgentIds: ["agent-blocked-notext"],
      },
    )
    const blockedAgentAfter = afterReceiptOnBlocked.agents.find((a) => a.id === "agent-blocked-notext")
    expect(blockedAgentAfter?.status).toBe("Blocked")
    expect(blockedAgentAfter?.verifiedOutcome).toBe(false)

    // Zero banned mechanical keys or strings on CockpitSnapshot
    const serialized = JSON.stringify(verifiedSnapshot)
    for (const banned of BANNED_HUMAN_STRINGS) {
      expect(serialized.includes(banned)).toBe(false)
    }
    expect("topCentralFiles" in verifiedSnapshot).toBe(false)
    expect("mudballHotspots" in verifiedSnapshot).toBe(false)
    expect("tokenEconomics" in verifiedSnapshot).toBe(false)
  })

  test("guarantees footerPillText <= 65 chars even with many verbose active agents and pending approvals", () => {
    const manyAgents: AgentRunSummary[] = Array.from({ length: 8 }, (_, idx) => ({
      id: `agent-${idx}`,
      name: `SuperVerboseHarnessNameNumber${idx}`,
      harness: `harness-${idx}`,
      harnessLabel: `Verbose Harness ${idx}`,
      role: "Worker",
      status: "Working",
      currentTask: "Running checks",
      changedFilesSummary: "src/index.ts",
      changedPaths: ["src/index.ts"],
      latestCheck: "Running",
      verifiedOutcome: false,
      lastUpdated: "now",
    }))
    const pill = formatCockpitFooterPill({
      agents: manyAgents,
      actions: makeSampleActions(),
      checksFresh: false,
      lastReceipt: makeReceipt({ exitCode: 1, outcome: "fail", checksFresh: false }),
    })
    expect(pill.length).toBeGreaterThan(0)
    expect(pill.length).toBeLessThanOrEqual(65)
    expect(pill).toContain("8 active")

    // Full first-word agent name preserved without mid-word clipping when within 65 chars
    const agyWorking: AgentRunSummary = {
      ...makeSampleAgents()[2]!,
      status: "Working",
    }
    const agyPill = formatCockpitFooterPill({
      agents: [agyWorking],
      actions: [],
      checksFresh: false,
      lastReceipt: null,
    })
    expect(agyPill.length).toBeLessThanOrEqual(65)
    expect(agyPill).toContain("(Antigravity)")
    expect(agyPill).not.toContain("Antigravit)")
  })

  test("enforces normalized quarantine checks on open_handoff (-acp suffix) and guards resolve_permission against non-permission actions", () => {
    const quarantinedAgyHarnesses = makeSampleHarnesses().map((h) =>
      h.id === "antigravity-acp"
        ? { ...h, quarantined: true, readiness: "Quarantined" as const, quarantineReason: "Blocked upstream" }
        : h,
    )
    const state = createCockpitState({
      agents: makeSampleAgents(),
      actions: makeSampleActions(),
      harnesses: quarantinedAgyHarnesses,
    })

    // Selecting "antigravity" (without -acp suffix) MUST match quarantined "antigravity-acp"
    const refusedExplicit = reduceCockpitState(state, { type: "open_handoff", targetHarnessId: "antigravity" })
    expect(refusedExplicit.handoffDraft).toBeNull()
    expect(refusedExplicit.lastNotice).toContain("Quarantined")

    // Selecting agent-agy (harness: "antigravity") and pressing h MUST also refuse when readiness === "Quarantined"
    const readinessOnlyHarnesses = makeSampleHarnesses().map((h) =>
      h.id === "antigravity-acp"
        ? { ...h, quarantined: false, readiness: "Quarantined" as const, quarantineReason: "Readiness quarantined" }
        : h,
    )
    const stateOnAgy = reduceCockpitState(
      reduceCockpitState(
        createCockpitState({ agents: makeSampleAgents(), actions: makeSampleActions(), harnesses: readinessOnlyHarnesses }),
        { type: "key", key: "j" },
      ),
      { type: "key", key: "j" },
    )
    const refusedFromAgent = reduceCockpitState(stateOnAgy, { type: "key", key: "h" })
    expect(refusedFromAgent.handoffDraft).toBeNull()
    expect(refusedFromAgent.lastNotice).toContain("Quarantined")

    // resolve_permission with a nudge actionId MUST NOT resolve the nudge or mutate agents
    const beforeNudge = state.actions.find((a) => a.id === "act-nudge-1")
    const afterBadResolve = reduceCockpitState(state, {
      type: "resolve_permission",
      actionId: "act-nudge-1",
      decision: "allow_once",
    })
    expect(afterBadResolve.actions.find((a) => a.id === "act-nudge-1")?.resolved).toBe(beforeNudge?.resolved)
    expect(afterBadResolve.timeline.length).toBe(state.timeline.length)
  })

  test("pure immutable reducer handles 4-tab switching, j/k cursor wrap, prompt bar p/slash, handoff modal h + Enter", () => {
    const timeline: PlainTimelineEntry[] = [
      { id: "tl-1", time: "10:00", kind: "goal", actor: "You", summary: "Fix auth redirect loop" },
      { id: "tl-2", time: "10:02", kind: "delegation", actor: "OpenCode", summary: "Assigned Devin to audit" },
    ]
    const initial = createCockpitState({
      currentGoal: "Fix auth redirect loop",
      agents: makeSampleAgents(),
      timeline,
      actions: makeSampleActions(),
      harnesses: makeSampleHarnesses(),
    })

    // Immutable tab switch 1..4
    const onTimeline = reduceCockpitState(initial, { type: "key", key: "2" })
    expect(initial.activeTab).toBe("agents")
    expect(onTimeline.activeTab).toBe("timeline")

    const onActions = reduceCockpitState(onTimeline, { type: "key", key: "3" })
    expect(onActions.activeTab).toBe("actions")

    const onHarnesses = reduceCockpitState(onActions, { type: "key", key: "4" })
    expect(onHarnesses.activeTab).toBe("harnesses")

    const backAgents = reduceCockpitState(onHarnesses, { type: "key", key: "1" })
    expect(backAgents.activeTab).toBe("agents")

    // j/k selection cursor with wrap-around
    const down1 = reduceCockpitState(backAgents, { type: "key", key: "j" })
    expect(down1.selectedIndices.agents).toBe(1)
    const upWrap = reduceCockpitState(backAgents, { type: "key", key: "k" })
    expect(upWrap.selectedIndices.agents).toBe(2)

    // Prompt bar open with p or / and typing + backspace + Escape
    const promptOpenP = reduceCockpitState(backAgents, { type: "key", key: "p" })
    expect(promptOpenP.promptMode).toBe(true)
    const typed = reduceCockpitState(
      reduceCockpitState(promptOpenP, { type: "key", key: "h" }),
      { type: "key", key: "i" },
    )
    expect(typed.promptBuffer).toBe("hi")
    const backspaced = reduceCockpitState(typed, { type: "key", key: "Backspace" })
    expect(backspaced.promptBuffer).toBe("h")
    const cancelled = reduceCockpitState(backspaced, { type: "key", key: "Escape" })
    expect(cancelled.promptMode).toBe(false)
    expect(cancelled.promptBuffer).toBe("")

    const promptOpenSlash = reduceCockpitState(backAgents, { type: "key", key: "/" })
    expect(promptOpenSlash.promptMode).toBe(true)

    // Handoff preview modal [h] + confirm [Enter]
    const onDevin = reduceCockpitState(backAgents, { type: "key", key: "j" })
    const handoffOpen = reduceCockpitState(onDevin, { type: "key", key: "h" })
    expect(handoffOpen.handoffDraft).not.toBeNull()
    expect(handoffOpen.handoffDraft?.targetHarnessId).toBe("devin")
    expect(handoffOpen.handoffDraft?.transplantedForeignSessionId).toBe(false)
    expect(handoffOpen.handoffDraft?.freshNativeTrajectory).toBe(true)
    expect(handoffOpen.handoffDraft?.tokenEstimate).toBeLessThan(1200)

    const confirmed = reduceCockpitState(handoffOpen, { type: "key", key: "Enter" })
    expect(confirmed.handoffDraft).toBeNull()
    expect(confirmed.timeline.some((entry) => entry.kind === "handoff")).toBe(true)
  })
})

describe("CTL1-01 Slice 2: Dynamic NL intent router (zero static harness regexes)", () => {
  test("contains zero static hardcoded harness name lists or static agent regexes in src/control/intent-router.ts", () => {
    const routerSource = readFileSync(
      path.join(import.meta.dir, "../src/control/intent-router.ts"),
      "utf8",
    )
    for (const staticName of ["devin", "antigravity", "kiro", "goose", "vtcode", "claude-acp", "codex-acp", "opencode"]) {
      expect(routerSource.toLowerCase().includes(staticName)).toBe(false)
    }
  })

  test("resolves arbitrary live agents and harnesses dynamically for steer, handoff, and cancel_and_summarize", () => {
    const agents = makeSampleAgents()
    const harnesses = makeSampleHarnesses()
    const ctx = {
      agents,
      harnesses,
      goal: "Fix auth redirect loop",
      checksFresh: false,
    }

    // 1. Steer active agent (Devin) with diff + test attachments
    const steerDevin = routeNaturalLanguageIntent(
      "Ask Devin to review the auth diff and run impacted tests",
      ctx,
    )
    expect(steerDevin.kind).toBe("steer")
    if (steerDevin.kind === "steer") {
      expect(steerDevin.targetAgentId).toBe("agent-devin")
      expect(steerDevin.targetSessionId).toBe("ses_devin")
      expect(steerDevin.targetHarness).toBe("devin")
      expect(steerDevin.attachments).toContain("src/changes/")
      expect(steerDevin.attachments).toContain("intel.impact")
    }

    // 2. Steer arbitrary dynamic Ready registry harness ("synthetic-agent") not hardcoded anywhere
    const steerSynthetic = routeNaturalLanguageIntent(
      "Ask Synthetic Agent to inspect auth tests",
      ctx,
    )
    expect(steerSynthetic.kind).toBe("steer")
    if (steerSynthetic.kind === "steer") {
      expect(steerSynthetic.targetHarness).toBe("synthetic-agent")
      expect(steerSynthetic.attachments).toContain("intel.impact")
    }

    // 3. Handoff to dynamic Ready target (with brand-new arbitrary harness added at runtime)
    const runtimeHarnesses: RegistryHarnessEntry[] = [
      ...harnesses.map((entry) =>
        entry.id === "kiro" || entry.id === "goose"
          ? { ...entry, readiness: "Ready" as const }
          : entry,
      ),
      {
        id: "nebula-acp",
        name: "Nebula Runner",
        registryVersion: "0.2.0",
        distributionKind: "binary",
        installCommand: "nebula acp",
        expectedSha256: null,
        integrityVerdict: "local-override",
        authModes: ["agent"],
        protocolVersion: 2,
        protocolProbeLabel: "unprobed",
        localCliPath: "/usr/local/bin/nebula",
        localCliVersion: "0.2.0",
        hostOverrideNote: null,
        readiness: "Ready",
        quarantined: false,
        quarantineReason: null,
      },
    ]

    const kiroHandoff = routeNaturalLanguageIntent("Hand this off to Kiro", {
      ...ctx,
      harnesses: runtimeHarnesses,
    })
    expect(kiroHandoff.kind).toBe("handoff")
    if (kiroHandoff.kind === "handoff") {
      expect(kiroHandoff.packet.targetHarnessId).toBe("kiro")
      expect(kiroHandoff.packet.transplantedForeignSessionId).toBe(false)
      expect(kiroHandoff.packet.freshNativeTrajectory).toBe(true)
      expect(kiroHandoff.packet.tokenEstimate).toBeLessThan(1200)
    }

    const gooseSteer = routeNaturalLanguageIntent("Tell Goose to verify the auth fix", {
      ...ctx,
      harnesses: runtimeHarnesses,
    })
    expect(gooseSteer.kind).toBe("steer")
    if (gooseSteer.kind === "steer") {
      expect(gooseSteer.targetHarness).toBe("goose")
    }

    const nebulaHandoff = routeNaturalLanguageIntent("Transfer work to Nebula", {
      ...ctx,
      harnesses: runtimeHarnesses,
    })
    expect(nebulaHandoff.kind).toBe("handoff")
    if (nebulaHandoff.kind === "handoff") {
      expect(nebulaHandoff.packet.targetHarnessId).toBe("nebula-acp")
      expect(nebulaHandoff.packet.targetHarnessLabel).toBe("Nebula Runner")
    }

    // 4. Cancel & summarize active agent (Antigravity)
    const pauseAgy = routeNaturalLanguageIntent(
      "Pause Antigravity and summarize what's still broken",
      ctx,
    )
    expect(pauseAgy.kind).toBe("cancel_and_summarize")
    if (pauseAgy.kind === "cancel_and_summarize") {
      expect(pauseAgy.targetAgentId).toBe("agent-agy")
      expect(pauseAgy.targetSessionId).toBe("ses_agy")
      expect(pauseAgy.targetHarness).toBe("antigravity")
      expect(pauseAgy.blockerSummary.length).toBeGreaterThan(10)
    }
  })

  test("returns explicit clarify guidance for Not installed, Auth required, Quarantined, Blocked, and Not running targets", () => {
    const ctx = {
      agents: makeSampleAgents(),
      harnesses: makeSampleHarnesses(),
      goal: "Fix auth redirect loop",
      checksFresh: false,
    }

    const kiroNotInstalled = routeNaturalLanguageIntent("Hand this off to Kiro", ctx)
    expect(kiroNotInstalled.kind).toBe("clarify")
    if (kiroNotInstalled.kind === "clarify") {
      expect(kiroNotInstalled.reason).toBe("not_installed")
      expect(kiroNotInstalled.statusLabel).toBe("Not installed")
      expect(kiroNotInstalled.resolvedTarget?.id).toBe("kiro")
      expect(kiroNotInstalled.message).toContain("Not installed")
      expect(kiroNotInstalled.guidance).toContain("kiro-cli acp")
    }

    const gooseAuth = routeNaturalLanguageIntent("Ask Goose to review auth diff", ctx)
    expect(gooseAuth.kind).toBe("clarify")
    if (gooseAuth.kind === "clarify") {
      expect(gooseAuth.reason).toBe("auth_required")
      expect(gooseAuth.statusLabel).toBe("Auth required")
      expect(gooseAuth.resolvedTarget?.id).toBe("goose")
      expect(gooseAuth.message).toContain("Auth required")
    }

    const vtQuarantined = routeNaturalLanguageIntent("Hand this off to VT Code", ctx)
    expect(vtQuarantined.kind).toBe("clarify")
    if (vtQuarantined.kind === "clarify") {
      expect(vtQuarantined.reason).toBe("quarantined")
      expect(vtQuarantined.statusLabel).toBe("Quarantined")
      expect(vtQuarantined.resolvedTarget?.quarantined).toBe(true)
      expect(vtQuarantined.message).toContain("Quarantined")
    }

    const pauseNotRunning = routeNaturalLanguageIntent("Pause Synthetic Agent", ctx)
    expect(pauseNotRunning.kind).toBe("clarify")
    if (pauseNotRunning.kind === "clarify") {
      expect(pauseNotRunning.reason).toBe("not_running")
      expect(pauseNotRunning.statusLabel).toBe("Not running")
    }

    // Active Blocked agent whose registry harness is Ready: steer/handoff refused, pause routes to cancel_and_summarize
    const blockedAgyAgents = makeSampleAgents().map((a) =>
      a.id === "agent-agy"
        ? { ...a, status: "Blocked" as const, blocker: "Waiting on database migration lock" }
        : a,
    )
    const blockedCtx = { ...ctx, agents: blockedAgyAgents }

    const steerBlocked = routeNaturalLanguageIntent("Ask Antigravity to review auth diff", blockedCtx)
    expect(steerBlocked.kind).toBe("clarify")
    if (steerBlocked.kind === "clarify") {
      expect(steerBlocked.statusLabel).toBe("Blocked")
      expect(steerBlocked.message).toContain("Waiting on database migration lock")
    }

    const handoffBlocked = routeNaturalLanguageIntent("Hand this off to Antigravity", blockedCtx)
    expect(handoffBlocked.kind).toBe("clarify")

    const pauseBlocked = routeNaturalLanguageIntent("Pause Antigravity and summarize what's still broken", blockedCtx)
    expect(pauseBlocked.kind).toBe("cancel_and_summarize")
    if (pauseBlocked.kind === "cancel_and_summarize") {
      expect(pauseBlocked.targetAgentId).toBe("agent-agy")
      expect(pauseBlocked.blockerSummary).toContain("Waiting on database migration lock")
    }

    // Multi-space matching for multi-word alias ("Synthetic   Agent")
    const multiSpaceSteer = routeNaturalLanguageIntent("Ask Synthetic   Agent to inspect auth tests", ctx)
    expect(multiSpaceSteer.kind).toBe("steer")
    if (multiSpaceSteer.kind === "steer") {
      expect(multiSpaceSteer.targetHarness).toBe("synthetic-agent")
    }
  })

  test("buildHandoffPacket truly truncates oversized goal/blockers below maxTokenBudget without fake clamping", () => {
    const hugeGoal = `Fix redirect loop: ${"detail ".repeat(1400)}`
    const hugeBlocker = `Stack trace: ${"frame ".repeat(1200)}`
    const agents = makeSampleAgents().map((a, idx) =>
      idx === 0 ? { ...a, blocker: hugeBlocker } : a,
    )
    const packet = buildHandoffPacket({
      targetHarnessId: "devin",
      targetHarnessLabel: "Devin",
      goal: hugeGoal,
      agents,
      checksFresh: false,
      maxTokenBudget: 1200,
    })

    const trueSerializedTokens = Math.ceil(
      JSON.stringify({
        target: packet.targetHarnessId,
        goal: packet.goal,
        verifiedFiles: packet.verifiedFiles,
        unverifiedFiles: packet.unverifiedFiles,
        blockers: packet.blockers,
      }).length / 4,
    )
    expect(packet.goal.length).toBeLessThan(hugeGoal.length)
    expect(packet.tokenEstimate).toBe(trueSerializedTokens)
    expect(packet.tokenEstimate).toBeLessThan(1200)

    // Impossibly tiny budget MUST report true un-clamped estimate instead of fabricating budget - 1
    const tinyBudgetPacket = buildHandoffPacket({
      targetHarnessId: "devin",
      targetHarnessLabel: "Devin",
      goal: "Short goal",
      agents: [],
      checksFresh: true,
      maxTokenBudget: 8,
    })
    expect(tinyBudgetPacket.tokenEstimate).toBeGreaterThanOrEqual(8)
  })

  test("returns clarify with zero silent execution on ambiguous inputs ('do the thing', 'fix it', empty, or tied targets)", () => {
    const ctx = {
      agents: makeSampleAgents(),
      harnesses: makeSampleHarnesses(),
      goal: "Fix auth redirect loop",
      checksFresh: false,
    }

    for (const ambiguous of ["do the thing", "fix it", "", "   ", "hand this off", "pause now"]) {
      const route = routeNaturalLanguageIntent(ambiguous, ctx)
      expect(route.kind).toBe("clarify")
      if (route.kind === "clarify") {
        expect(route.suggestions.length).toBeGreaterThan(0)
      }
    }

    // Multiple active agents sharing one harness -> ambiguous when only harness name is mentioned,
    // exact when distinct agent name is mentioned.
    const twoSharedHarnessAgents: AgentRunSummary[] = [
      {
        ...makeSampleAgents()[0]!,
        id: "worker-alpha",
        name: "Alpha",
        harness: "custom-runner",
        harnessLabel: "Custom Runner",
      },
      {
        ...makeSampleAgents()[0]!,
        id: "worker-beta",
        name: "Beta",
        harness: "custom-runner",
        harnessLabel: "Custom Runner",
      },
    ]
    const tied = routeNaturalLanguageIntent("Ask custom-runner to check tests", {
      agents: twoSharedHarnessAgents,
      harnesses: [],
    })
    expect(tied.kind).toBe("clarify")
    if (tied.kind === "clarify") {
      expect(tied.reason).toBe("ambiguous")
      expect(tied.matchedTargets?.length).toBe(2)
    }

    const specific = routeNaturalLanguageIntent("Ask Beta to check tests", {
      agents: twoSharedHarnessAgents,
      harnesses: [],
    })
    expect(specific.kind).toBe("steer")
    if (specific.kind === "steer") {
      expect(specific.targetAgentId).toBe("worker-beta")
    }

    // Wiring through cockpit-state prompt submission executes cleanly without mutating state on clarify
    let state = createCockpitState({
      agents: makeSampleAgents(),
      harnesses: makeSampleHarnesses(),
      currentGoal: "Fix auth redirect loop",
    })
    const beforeTimelineLen = state.timeline.length
    state = reduceCockpitState(state, { type: "submit_prompt", input: "do the thing" })
    expect(state.lastRoute?.kind).toBe("clarify")
    expect(state.timeline.length).toBe(beforeTimelineLen)

    state = reduceCockpitState(state, {
      type: "submit_prompt",
      input: "Pause Antigravity and summarize what's still broken",
    })
    expect(state.lastRoute?.kind).toBe("cancel_and_summarize")
    expect(state.agents.find((a) => a.id === "agent-agy")?.status).toBe("Paused")
  })
})

// Compile-time @opencode/client@2.4.4 contract assignability guards
type AssertAssignable<To, _From extends To> = true
type _ClientAssignable = AssertAssignable<CockpitDispatchClient, OpenCodeClient>
type _PermissionInputAssignable = AssertAssignable<PermissionReplyInput, DispatchPermissionReplyInput>
type _SteerInputAssignable = AssertAssignable<
  Pick<SessionPromptInput, "sessionID" | "text" | "delivery" | "resume">,
  DispatchSteerPromptInput
>
type _PauseInputAssignable = AssertAssignable<SessionInterruptInput, DispatchPauseAgentInput>

function resolveOpenCodeBinary(): string {
  for (const bin of [
    process.env.OPENCODE_BIN,
    Bun.which("opencode") ?? undefined,
    path.join(homedir(), ".opencode", "bin", "opencode"),
  ]) {
    if (bin && existsSync(bin)) return bin
  }
  throw new Error("OpenCode v2.4.4 binary not found; install opencode or set OPENCODE_BIN")
}

async function startIsolatedOpenCodeServer(options?: {
  readonly configContent?: string
  readonly extraEnv?: Readonly<Record<string, string>>
}) {
  const sandboxRoot = mkdtempSync(path.join(tmpdir(), "substrate-ctl1-e21-"))
  const workdir = path.join(sandboxRoot, "repo")
  mkdirSync(workdir, { recursive: true })
  const dataHome = path.join(sandboxRoot, "data")
  const password = randomBytes(18).toString("base64url")

  const proc = Bun.spawn([resolveOpenCodeBinary(), "serve", "--stdio", "--port", "0"], {
    cwd: workdir,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: {
      PATH: process.env.PATH ?? "",
      HOME: sandboxRoot,
      XDG_DATA_HOME: dataHome,
      XDG_CONFIG_HOME: path.join(sandboxRoot, "config"),
      XDG_STATE_HOME: path.join(sandboxRoot, "state"),
      XDG_CACHE_HOME: path.join(sandboxRoot, "cache"),
      OPENCODE_CONFIG_DIR: path.join(sandboxRoot, "config"),
      OPENCODE_CONFIG_CONTENT: options?.configContent ?? "{}",
      OPENCODE_CONFIG_PROJECT_DISABLE: "1",
      OPENCODE_DISABLE_FILEWATCHER: "1",
      OPENCODE_DISABLE_MODELS_FETCH: "1",
      OPENCODE_PASSWORD: password,
      ...(options?.extraEnv ?? {}),
    },
  })

  const stop = async () => {
    try { proc.stdin.end() } catch {}
    try { proc.kill("SIGTERM") } catch {}
    const exited = await Promise.race([
      proc.exited.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3_000)),
    ])
    if (!exited) {
      try { proc.kill("SIGKILL") } catch {}
      await proc.exited.catch(() => {})
    }
    rmSync(sandboxRoot, { recursive: true, force: true })
  }

  try {
    const reader = proc.stdout.getReader()
    const decoder = new TextDecoder()
    let buf = ""
    let readyLine = ""
    const deadline = Date.now() + 15_000
    while (!readyLine) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) throw new Error("Timed out waiting for isolated opencode serve readiness")
      const chunk = await Promise.race([
        reader.read(),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error("read timeout")), remaining)),
      ])
      if (chunk.done) {
        throw new Error(
          `Isolated opencode serve exited early: ${await new Response(proc.stderr).text().catch(() => "")}`,
        )
      }
      buf += decoder.decode(chunk.value, { stream: true })
      const nl = buf.indexOf("\n")
      if (nl !== -1) readyLine = buf.slice(0, nl).trim()
    }
    void (async () => {
      try { while (!(await reader.read()).done) {} } catch {}
    })()
    void new Response(proc.stderr).text().catch(() => "")

    const { url } = JSON.parse(readyLine) as { readonly url?: unknown }
    if (typeof url !== "string" || !url.startsWith("http")) {
      throw new Error(`Unexpected opencode serve payload: ${readyLine}`)
    }
    const authHeader = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`
    const client = OpenCode.make({
      baseUrl: url,
      headers: { Authorization: authHeader },
    })
    return { client, url, authHeader, workdir, sandboxRoot, stop }
  } catch (error) {
    await stop()
    throw error
  }
}

describe("CTL1-01 Slice 3: @opencode/client@2.4.4 dispatch adapters, async [y] runner & E2.1 Live Gate", () => {
  test("maps CockpitPermissionDecision accurately and handles permission.reply, session.prompt, and session.interrupt adapters", async () => {
    expect(toPermissionDecision("allow_once")).toBe("once")
    expect(toPermissionDecision("allow_always")).toBe("always")
    expect(toPermissionDecision("deny")).toBe("reject")

    const permissionCalls: PermissionReplyInput[] = []
    const promptCalls: SessionPromptInput[] = []
    const interruptCalls: SessionInterruptInput[] = []
    let failAlreadyResolved = false

    const fakeClient: CockpitDispatchClient = {
      permission: {
        async reply(input) {
          permissionCalls.push(input)
          if (failAlreadyResolved) {
            throw Object.assign(new Error("Permission request not found: req_1"), {
              _tag: "PermissionNotFoundError",
            })
          }
        },
      },
      session: {
        async prompt(input) {
          promptCalls.push(input)
          return {
            id: "msg_steer_1",
            sessionID: input.sessionID,
            time: { created: Date.now() },
            type: "user",
            payload: { text: input.text },
            delivery: input.delivery ?? "steer",
          }
        },
        async interrupt(input) {
          interruptCalls.push(input)
          return { interrupted: true }
        },
      },
    }

    const replyOk = await dispatchPermissionReply(fakeClient, {
      sessionID: "ses_1",
      requestID: "req_1",
      decision: "always",
    })
    expect(replyOk.ok).toBe(true)
    expect(replyOk.status).toBe("replied")
    expect(permissionCalls[0]).toEqual({ sessionID: "ses_1", requestID: "req_1", decision: "always" })

    failAlreadyResolved = true
    const replyExpired = await dispatchPermissionReply(fakeClient, {
      sessionID: "ses_1",
      requestID: "req_1",
      decision: "once",
    })
    expect(replyExpired.ok).toBe(true)
    expect(replyExpired.status).toBe("already_resolved")
    expect(replyExpired.notice).toBe("Permission request already resolved")

    const steerRes = await dispatchSteerPrompt(fakeClient, {
      sessionID: "ses_1",
      text: "  Review auth diff and run impacted tests  ",
    })
    expect(steerRes.ok).toBe(true)
    if (steerRes.ok) {
      expect(steerRes.messageID).toBe("msg_steer_1")
      expect(steerRes.delivery).toBe("steer")
    }
    expect(promptCalls[0]?.text).toBe("Review auth diff and run impacted tests")

    const pauseRes = await dispatchPauseAgent(fakeClient, { sessionID: "ses_1" })
    expect(pauseRes.ok).toBe(true)
    expect(pauseRes.interrupted).toBe(true)
    expect(interruptCalls[0]).toEqual({ sessionID: "ses_1" })
  })

  test("runImpactedTestsAsync executes non-blocking in worktreeRoot, separates pass vs exit-1 fail, and honors AbortSignal cancel & timeout", async () => {
    const worktreeRoot = mkdtempSync(path.join(tmpdir(), "substrate-ctl1-runner-"))
    try {
      const sampleTestFile = path.join(worktreeRoot, "sample.test.ts")
      writeFileSync(sampleTestFile, "export const ok = true\n", "utf8")

      // 1. Passing run in worktreeRoot -> Verified pass receipt + streamed output
      const streamed: string[] = []
      const passReceipt = await runImpactedTestsAsync({
        command: [process.execPath, "-e", "console.log('cwd=' + process.cwd()); console.log('2 pass, 0 fail')"],
        worktreeRoot,
        sessionId: "ses_runner",
        testFiles: ["sample.test.ts"],
        onOutput: (chunk) => streamed.push(`${chunk.stream}:${chunk.text}`),
      })
      expect(passReceipt.outcome).toBe("pass")
      expect(passReceipt.exitCode).toBe(0)
      expect(passReceipt.checksFresh).toBe(true)
      expect(passReceipt.stdoutExcerpt).toContain(realpathSync(worktreeRoot))
      expect(passReceipt.testFilesSha256["sample.test.ts"]?.length).toBe(64)
      expect(streamed.some((s) => s.includes("2 pass, 0 fail"))).toBe(true)

      const baseState = createCockpitState({
        agents: makeSampleAgents(),
        actions: makeSampleActions(),
        harnesses: makeSampleHarnesses(),
      })
      const afterPass = buildCockpitSnapshot(
        reduceCockpitState(baseState, {
          type: "record_test_receipt",
          receipt: passReceipt,
          actionId: "act-nudge-1",
          affectedAgentIds: ["agent-devin"],
        }),
      )
      expect(afterPass.agents.find((a) => a.id === "agent-devin")?.status).toBe("Verified pass")
      expect(afterPass.checksFresh).toBe(true)

      // 2. Failing exit 1 -> Claimed done — check failed (exit 1) & checksFresh === false
      const failReceipt = await runImpactedTestsAsync({
        command: [process.execPath, "-e", "console.error('Assertion failed on auth-pkce'); process.exit(1)"],
        worktreeRoot,
        sessionId: "ses_runner",
      })
      expect(failReceipt.outcome).toBe("fail")
      expect(failReceipt.exitCode).toBe(1)
      expect(failReceipt.checksFresh).toBe(false)
      expect(failReceipt.stderrExcerpt).toContain("Assertion failed on auth-pkce")

      const afterFail = buildCockpitSnapshot(
        reduceCockpitState(baseState, {
          type: "record_test_receipt",
          receipt: failReceipt,
          actionId: "act-nudge-1",
          affectedAgentIds: ["agent-devin"],
        }),
      )
      expect(afterFail.agents.find((a) => a.id === "agent-devin")?.status).toBe(
        "Claimed done — check failed (exit 1)",
      )
      expect(afterFail.checksFresh).toBe(false)

      // 3. Event-loop stays non-blocking + real AbortSignal cancellation (x) kills child cleanly
      const controller = new AbortController()
      let ticks = 0
      const interval = setInterval(() => {
        ticks += 1
      }, 15)
      const cancelTimer = setTimeout(() => {
        controller.abort()
      }, 110)

      const cancelStart = performance.now()
      const cancelReceipt = await runImpactedTestsAsync({
        command: [process.execPath, "-e", "setTimeout(() => console.log('should never finish'), 15000)"],
        worktreeRoot,
        sessionId: "ses_runner",
        timeoutMs: 10_000,
        signal: controller.signal,
      })
      const cancelElapsed = performance.now() - cancelStart
      clearInterval(interval)
      clearTimeout(cancelTimer)

      expect(ticks).toBeGreaterThanOrEqual(2)
      expect(cancelElapsed).toBeLessThan(2_500)
      expect(cancelReceipt.outcome).toBe("cancelled")
      expect(cancelReceipt.exitCode).toBeNull()
      expect(cancelReceipt.checksFresh).toBe(false)

      // 4. Bounded timeout kills child process cleanly (including string shell command) & keeps checksFresh === false
      const timeoutStart = performance.now()
      const timeoutReceipt = await runImpactedTestsAsync({
        command: `${JSON.stringify(process.execPath)} -e "setTimeout(() => console.log('too slow'), 15000)"`,
        worktreeRoot,
        sessionId: "ses_runner",
        timeoutMs: 120,
      })
      const timeoutElapsed = performance.now() - timeoutStart
      expect(timeoutElapsed).toBeLessThan(2_500)
      expect(timeoutReceipt.outcome).toBe("timeout")
      expect(timeoutReceipt.exitCode).toBeNull()
      expect(timeoutReceipt.checksFresh).toBe(false)

      // 5. Rejects blank/whitespace string and empty argv commands loudly (never fabricates exit 0)
      for (const badCommand of ["", "   ", [], [""], ["   ", "arg"]] as const) {
        const badReceipt = await runImpactedTestsAsync({
          command: badCommand,
          worktreeRoot,
          sessionId: "ses_runner",
        })
        expect(badReceipt.outcome).toBe("fail")
        expect(badReceipt.exitCode).toBe(1)
        expect(badReceipt.checksFresh).toBe(false)
        expect(badReceipt.stderrExcerpt.length).toBeGreaterThan(0)
      }

      // 6. Compound shell command kills grandchild process group cleanly on AbortSignal cancel & preserves buffered output
      const pidFile = path.join(worktreeRoot, "grandchild.pid")
      const compoundController = new AbortController()
      const grandchildScript = `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); console.log("GRANDCHILD_READY"); setTimeout(() => {}, 30000)`
      const compoundCommand = `echo PRE_OUTPUT && ${JSON.stringify(process.execPath)} -e ${JSON.stringify(grandchildScript)}`
      const compoundReceipt = await runImpactedTestsAsync({
        command: compoundCommand,
        worktreeRoot,
        sessionId: "ses_runner",
        timeoutMs: 10_000,
        signal: compoundController.signal,
        onOutput: (chunk) => {
          if (chunk.text.includes("GRANDCHILD_READY")) compoundController.abort()
        },
      })
      expect(compoundReceipt.outcome).toBe("cancelled")
      expect(compoundReceipt.exitCode).toBeNull()
      expect(compoundReceipt.checksFresh).toBe(false)
      expect(compoundReceipt.stdoutExcerpt).toContain("PRE_OUTPUT")

      const grandchildPid = Number(readFileSync(pidFile, "utf8").trim())
      expect(Number.isInteger(grandchildPid) && grandchildPid > 0).toBe(true)
      let childAliveAfterResolve = false
      try {
        process.kill(grandchildPid, 0)
        childAliveAfterResolve = true
      } catch {
        childAliveAfterResolve = false
      }
      if (childAliveAfterResolve) {
        try { process.kill(grandchildPid, "SIGKILL") } catch {}
      }
      expect(childAliveAfterResolve).toBe(false)

      // 7. worktreeTreeSha reflects real workspace code changes while ignoring .planning/** and .session-archive/**, and accepts injector
      mkdirSync(path.join(worktreeRoot, ".planning"), { recursive: true })
      mkdirSync(path.join(worktreeRoot, ".session-archive"), { recursive: true })
      const codeFile = path.join(worktreeRoot, "app.ts")
      writeFileSync(codeFile, "export const v = 1\n", "utf8")
      const r1 = await runImpactedTestsAsync({ command: [process.execPath, "-e", "process.exit(0)"], worktreeRoot })
      writeFileSync(path.join(worktreeRoot, ".planning", "STATE.md"), "status: engineering_verified\n", "utf8")
      writeFileSync(path.join(worktreeRoot, ".session-archive", "index.sqlite"), "ignored\n", "utf8")
      const r2 = await runImpactedTestsAsync({ command: [process.execPath, "-e", "process.exit(0)"], worktreeRoot })
      expect(r2.worktreeTreeSha).toBe(r1.worktreeTreeSha)

      writeFileSync(codeFile, "export const v = 2\n", "utf8")
      const r3 = await runImpactedTestsAsync({ command: [process.execPath, "-e", "process.exit(0)"], worktreeRoot })
      expect(r3.worktreeTreeSha).not.toBe(r1.worktreeTreeSha)

      const rInjected = await runImpactedTestsAsync({
        command: [process.execPath, "-e", "process.exit(0)"],
        worktreeRoot,
        computeWorktreeTreeSha: () => "custom-tree-sha-1234",
      })
      expect(rInjected.worktreeTreeSha).toBe("custom-tree-sha-1234")

      // 8. Git-backed worktreeTreeSha ignores .planning/** and .session-archive/** while hashing dirty code files
      const gitRun = (args: string[]) => Bun.spawnSync(["git", ...args], { cwd: worktreeRoot, stdout: "ignore", stderr: "ignore" })
      gitRun(["init"])
      gitRun(["config", "user.email", "test@example.com"])
      gitRun(["config", "user.name", "Test"])
      gitRun(["add", "app.ts", "sample.test.ts"])
      gitRun(["commit", "-m", "init"])

      const g1 = await runImpactedTestsAsync({ command: [process.execPath, "-e", "process.exit(0)"], worktreeRoot })
      expect(g1.gitHeadSha).not.toBe("non-git")
      writeFileSync(path.join(worktreeRoot, ".planning", "STATE.md"), "status: updated\n", "utf8")
      const g2 = await runImpactedTestsAsync({ command: [process.execPath, "-e", "process.exit(0)"], worktreeRoot })
      expect(g2.worktreeTreeSha).toBe(g1.worktreeTreeSha)
      writeFileSync(codeFile, "export const v = 3\n", "utf8")
      const g3 = await runImpactedTestsAsync({ command: [process.execPath, "-e", "process.exit(0)"], worktreeRoot })
      expect(g3.worktreeTreeSha).not.toBe(g1.worktreeTreeSha)
    } finally {
      rmSync(worktreeRoot, { recursive: true, force: true })
    }
  })

  test("E2.1 Live Gate: isolated live opencode serve v2.4.4 exercises session.create, permission.reply (ok + 404 already_resolved), session.prompt, and session.interrupt", async () => {
    const server = await startIsolatedOpenCodeServer()
    try {
      const info = await server.client.server.info()
      expect(info.version).toMatch(/^2\.4\.\d+/)

      // 1. Create isolated session with ask-policy for bash permissions
      const createdSession = await server.client.session.create({
        location: { directory: server.workdir },
        title: "ctl1-01-e21-live-gate",
        permissions: [{ action: "bash", resource: "*", effect: "ask" }],
      })
      const sessionID = createdSession.id
      expect(sessionID.length).toBeGreaterThan(0)

      // 2. Create real pending permission request, list it, reply via dispatchPermissionReply
      const asked = await server.client.permission.create({
        sessionID,
        action: "bash",
        resources: ["bun test test/auth-redirect.test.ts"],
      })
      expect(asked.effect).toBe("ask")

      const pendingBefore = await server.client.permission.list({ sessionID })
      expect(pendingBefore.some((req) => req.id === asked.id)).toBe(true)

      const replied = await dispatchPermissionReply(server.client, {
        sessionID,
        requestID: asked.id,
        decision: "once",
      })
      expect(replied.ok).toBe(true)
      expect(replied.status).toBe("replied")

      const pendingAfter = await server.client.permission.list({ sessionID })
      expect(pendingAfter.some((req) => req.id === asked.id)).toBe(false)

      // 3. Replaying permission.reply against an already-resolved request returns non-blocking notice
      const alreadyResolved = await dispatchPermissionReply(server.client, {
        sessionID,
        requestID: asked.id,
        decision: "once",
      })
      expect(alreadyResolved.ok).toBe(true)
      expect(alreadyResolved.status).toBe("already_resolved")
      expect(alreadyResolved.notice).toBe("Permission request already resolved")

      // 4. Steer prompt dispatch via live client.session.prompt (resume: false avoids external LLM calls)
      const steer = await dispatchSteerPrompt(server.client, {
        sessionID,
        text: "Review auth redirect diff and run impacted tests",
        delivery: "steer",
        resume: false,
      })
      expect(steer.ok).toBe(true)
      if (steer.ok) {
        expect(steer.sessionID).toBe(sessionID)
        expect(steer.messageID.length).toBeGreaterThan(0)
        expect(steer.inboxItem.payload.text).toBe("Review auth redirect diff and run impacted tests")
      }
      const inboxItems = await server.client.session.inbox.list({ sessionID })
      expect(inboxItems.length).toBeGreaterThanOrEqual(1)

      // 5. Pause/interrupt dispatch via live client.session.interrupt
      const paused = await dispatchPauseAgent(server.client, { sessionID })
      expect(paused.ok).toBe(true)
      if (paused.ok) {
        expect(typeof paused.interrupted).toBe("boolean")
      }

      // 6. Fresh native handoff trajectory via live client.session.create + prompt (0 foreign IDs transplanted)
      const packet = buildHandoffPacket({
        targetHarnessId: "opencode",
        targetHarnessLabel: "OpenCode",
        goal: "Continue auth redirect verification",
        agents: makeSampleAgents(),
        checksFresh: false,
        confirmed: true,
      })
      const handoff = await dispatchHandoffSession(server.client, {
        worktreeRoot: server.workdir,
        packet,
        resume: false,
      })
      expect(handoff.ok).toBe(true)
      if (handoff.ok) {
        expect(handoff.sessionID).not.toBe(sessionID)
        expect(handoff.transplantedForeignSessionId).toBe(false)
        expect(handoff.messageID.length).toBeGreaterThan(0)
      }
    } finally {
      await server.stop()
    }
  }, 25_000)
})

function makeFixtureRegistryDir(root: string): string {
  const regDir = path.join(root, "acp-registry")
  mkdirSync(regDir, { recursive: true })
  writeFileSync(
    path.join(regDir, "registry.json"),
    JSON.stringify({
      agents: [
        {
          id: "opencode",
          name: "OpenCode",
          version: "2.4.4",
          description: "Lead coordinator harness",
          distribution: { binary: { "darwin-aarch64": { archive: "https://example.invalid/oc.tar.gz", cmd: "opencode", args: ["acp"] } } },
        },
        {
          id: "devin",
          name: "Devin",
          version: "3000.16.11",
          description: "Devin ACP worker",
          distribution: { binary: { "darwin-aarch64": { archive: "https://example.invalid/devin.tar.gz", cmd: "devin", args: ["acp"] } } },
        },
        {
          id: "cursor",
          name: "Cursor",
          version: "0.49.0",
          description: "Cursor CLI",
          distribution: { npx: { package: "@cursor/acp" } },
        },
        {
          id: "vtcode",
          name: "VT Code",
          version: "0.9.0",
          description: "Quarantined agent",
          distribution: { npx: { package: "@vtcode/acp" } },
        },
      ],
    }),
    "utf8",
  )
  writeFileSync(
    path.join(regDir, "quarantine.json"),
    JSON.stringify({ vtcode: "Blocked in registry quarantine.json" }),
    "utf8",
  )
  mkdirSync(path.join(regDir, ".protocol-matrix"), { recursive: true })
  writeFileSync(
    path.join(regDir, ".protocol-matrix", "latest.json"),
    JSON.stringify({
      generatedAt: "2026-12-04T00:00:00.000Z",
      agents: [
        { id: "opencode", protocolVersion: 1, initialize: { status: "success" }, authMethods: ["oauth"] },
        { id: "devin", protocolVersion: 1, initialize: { status: "success" }, authMethods: ["oauth"] },
      ],
    }),
    "utf8",
  )
  return regDir
}

describe("Live Cockpit RPC wiring: dual registration, read-only snapshot, handlers & live OpenCode v2.4.4 HTTP 200", () => {
  test("plugin registers both cockpitRpcContract and substrateRpcContract, keeps cold repos read-only, enforces quarantine refusal, and serves all 5 cockpit RPC methods", async () => {
    const tmpRoot = mkdtempSync(path.join(tmpdir(), "substrate-cockpit-rpc-"))
    const prevRegEnv = process.env.HIVEMIND_ACP_REGISTRY_DIR
    try {
      const regDir = makeFixtureRegistryDir(tmpRoot)
      process.env.HIVEMIND_ACP_REGISTRY_DIR = regDir

      // Seed a mismatched pin in opencode.json + node_modules to prove live L3 pin-drift nudges hydrate in 3:Actions
      mkdirSync(path.join(tmpRoot, "node_modules", "@opencode", "plugin"), { recursive: true })
      writeFileSync(
        path.join(tmpRoot, "node_modules", "@opencode", "plugin", "package.json"),
        JSON.stringify({ name: "@opencode/plugin", version: "2.4.4" }),
        "utf8",
      )
      writeFileSync(
        path.join(tmpRoot, "opencode.json"),
        JSON.stringify({
          references: {
            "opencode-v2": {
              repository: "anomalyco/opencode",
              description: "Pinned to @opencode/plugin@2.4.1",
            },
          },
        }),
        "utf8",
      )

      const registered = new Map<string, { readonly def: unknown; readonly handlers: Record<string, (input: any) => Promise<any>> }>()
      const emittedEvents: Array<{ readonly rpcId: string; readonly event: string; readonly data: Record<string, unknown> }> = []
      const promptCalls: Array<Record<string, unknown>> = []
      const createCalls: Array<Record<string, unknown>> = []
      const interruptCalls: Array<Record<string, unknown>> = []
      const permissionReplies: Array<Record<string, unknown>> = []

      const fakeCtx = {
        options: {},
        location: { project: { id: "proj_rpc", canonical: tmpRoot }, worktree: tmpRoot, directory: tmpRoot },
        session: {
          hook: async () => ({ dispose: async () => {} }),
          context: async () => [],
          get: async (sessionID: string) => ({ id: sessionID, parentID: null }),
          create: async (input: Record<string, unknown>) => {
            createCalls.push(input)
            return { id: "ses_fresh_handoff_live_1", title: String(input?.title ?? "Handoff") }
          },
          prompt: async (input: Record<string, unknown>) => {
            promptCalls.push(input)
            return { id: "msg_live_1", delivery: String(input?.delivery ?? "steer") }
          },
          interrupt: async (input: Record<string, unknown>) => {
            interruptCalls.push(input)
            return { interrupted: true }
          },
          instructions: { entry: { put: async () => {} } },
        },
        permission: {
          reply: async (input: Record<string, unknown>) => {
            permissionReplies.push(input)
          },
        },
        event: {
          subscribe: async () => ({
            [Symbol.asyncIterator]() {
              return {
                next: () => new Promise<IteratorResult<unknown>>(() => {}),
                return: async () => ({ value: undefined, done: true }),
              }
            },
          }),
        },
        tool: {
          hook: async () => ({ dispose: async () => {} }),
          transform: async () => ({ dispose: async () => {} }),
        },
        rpc: {
          register: async (def: { id: string }, handlers: Record<string, (input: any) => Promise<any>>) => {
            registered.set(def.id, { def, handlers })
            return {
              dispose: async () => {},
              events: {
                emit: async (event: string, data: Record<string, unknown>) => {
                  emittedEvents.push({ rpcId: def.id, event, data })
                },
              },
            }
          },
        },
      }

      const pluginInstance = createPlugin()
      const cleanup = await pluginInstance.setup(fakeCtx as unknown as Plugin.Context)
      try {
        // 1. Both RPC contracts registered under distinct IDs
        expect(registered.has(COCKPIT_RPC_ID)).toBe(true)
        expect(registered.has(SUBSTRATE_RPC_ID)).toBe(true)
        const cockpitHandlers = registered.get(COCKPIT_RPC_ID)!.handlers

        // 2. Cold-repo cockpit:snapshot returns real agents, timeline, actions (pin-drift + readiness), harnesses (with quarantine) & creates ZERO index.sqlite
        const indexDbPath = path.join(tmpRoot, ".session-archive", "index.sqlite")
        const snap = (await cockpitHandlers[COCKPIT_RPC.snapshot]!({ sessionID: "ses_cold_1" })) as CockpitSnapshot
        expect(existsSync(indexDbPath)).toBe(false)
        expect(snap.agents.length).toBeGreaterThanOrEqual(1)
        expect(snap.timeline.length).toBeGreaterThanOrEqual(1)
        expect(snap.harnesses.some((h) => h.id === "vtcode" && h.quarantined && h.readiness === "Quarantined")).toBe(true)
        expect(snap.harnesses.some((h) => h.id === "opencode")).toBe(true)
        expect(snap.actions.some((a) => a.id.startsWith("nudge:pin-drift:"))).toBe(true)
        expect(snap.footerPillText.length).toBeLessThanOrEqual(MAX_FOOTER_PILL_CHARS)

        const serialized = JSON.stringify(snap)
        for (const banned of BANNED_HUMAN_STRINGS) {
          expect(serialized.includes(banned)).toBe(false)
        }

        // 3. Fallback catalog works cleanly when registry dir does not exist (zero crash, zero network)
        process.env.HIVEMIND_ACP_REGISTRY_DIR = path.join(tmpRoot, "does-not-exist-registry")
        const fallbackSnap = (await cockpitHandlers[COCKPIT_RPC.snapshot]!({})) as CockpitSnapshot
        expect(fallbackSnap.harnesses.length).toBeGreaterThanOrEqual(6)
        expect(fallbackSnap.harnesses.some((h) => h.id === "opencode")).toBe(true)
        expect(fallbackSnap.harnesses.some((h) => h.id === "devin")).toBe(true)
        process.env.HIVEMIND_ACP_REGISTRY_DIR = regDir

        // 4. cockpit:handoff refuses Quarantined targets, executes Tier-1 live session.create + prompt, and stages Tier-2 portable bundles
        const refusedQuarantined = await cockpitHandlers[COCKPIT_RPC.handoff]!({
          targetHarnessId: "vtcode",
          confirm: true,
        })
        expect(refusedQuarantined.ok).toBe(false)
        expect(refusedQuarantined.notice).toContain("Quarantined")
        expect(createCalls.length).toBe(0)

        const previewHandoff = await cockpitHandlers[COCKPIT_RPC.handoff]!({
          targetHarnessId: "opencode",
          confirm: false,
        })
        expect(previewHandoff.ok).toBe(true)
        expect(previewHandoff.packet).not.toBeNull()
        expect(previewHandoff.packet.tokenEstimate).toBeLessThan(1200)
        expect(previewHandoff.packet.transplantedForeignSessionId).toBe(false)
        expect(createCalls.length).toBe(0)

        const tier1Live = await cockpitHandlers[COCKPIT_RPC.handoff]!({
          targetHarnessId: "opencode",
          confirm: true,
        })
        expect(tier1Live.ok).toBe(true)
        expect(createCalls.length).toBe(1)
        expect(promptCalls.length).toBe(1)
        expect(String(promptCalls[0]!.text)).toContain("## Goal")
        expect(String(promptCalls[0]!.text)).not.toContain("ses_cold_1")

        const tier2Staged = await cockpitHandlers[COCKPIT_RPC.handoff]!({
          targetHarnessId: "cursor",
          confirm: true,
        })
        expect(tier2Staged.ok).toBe(true)
        expect(tier2Staged.notice).toContain("Staged copyable handoff packet")
        expect(createCalls.length).toBe(1)

        // 5. cockpit:steer routes NL input through routeNaturalLanguageIntent & dispatches ctx.session.prompt
        const steerOk = await cockpitHandlers[COCKPIT_RPC.steer]!({
          sessionID: "ses_cold_1",
          naturalLanguageInput: "Ask Lead to review recent diffs and run impacted tests",
        })
        expect(steerOk.ok).toBe(true)
        expect(steerOk.route.kind).toBe("steer")
        expect(steerOk.dispatched).toBe(true)
        expect(promptCalls.length).toBe(2)

        const steerClarify = await cockpitHandlers[COCKPIT_RPC.steer]!({
          naturalLanguageInput: "do the thing",
        })
        expect(steerClarify.ok).toBe(false)
        expect(steerClarify.route.kind).toBe("clarify")
        expect(steerClarify.dispatched).toBe(false)

        // 6. cockpit:pauseAgent dispatches ctx.session.interrupt
        const pauseRes = await cockpitHandlers[COCKPIT_RPC.pauseAgent]!({
          agentId: "lead-opencode",
          sessionID: "ses_cold_1",
        })
        expect(pauseRes.ok).toBe(true)
        expect(pauseRes.interrupted).toBe(true)
        expect(interruptCalls.length).toBe(1)

        // 7. cockpit:resolveAction runs real impacted tests and returns honest VerificationReceiptRecord
        const runPass = await cockpitHandlers[COCKPIT_RPC.resolveAction]!({
          actionId: "nudge:custom-check",
          decision: "run_tests",
          message: undefined,
        })
        expect(runPass.receipt).toBeDefined()
        expect(["resolved", "failed"]).toContain(runPass.status)

        // 8. Indexed workspace with recurring KB error pattern hydrates 3:Actions read-only without mutating index.sqlite
        const rwDb = initSyncDatabase(indexDbPath)
        try {
          ensureContinuitySchema(rwDb)
          ensureSemanticDigestSchema(rwDb)
          writeFileSync(path.join(tmpRoot, "app.ts"), "export const v = 1\n", "utf8")
          const failRec = recordVerificationReceipt(rwDb, {
            receiptId: "rcpt_fail_kb",
            sessionId: "ses_idx_1",
            canonicalRoot: tmpRoot,
            testCommand: "bun test",
            exitCode: 1,
            reqAnchors: ["REQ-CTL-09"],
            executedAt: 1000,
          })
          writeFileSync(path.join(tmpRoot, "app.ts"), "export const v = 2\n", "utf8")
          const passRec = recordVerificationReceipt(rwDb, {
            receiptId: "rcpt_pass_kb",
            sessionId: "ses_idx_1",
            canonicalRoot: tmpRoot,
            testCommand: "bun test",
            exitCode: 0,
            reqAnchors: ["REQ-CTL-09"],
            executedAt: 2000,
          })
          synthesizeErrorPattern(rwDb, {
            failingReceiptId: failRec.receiptUri,
            passingReceiptId: passRec.receiptUri,
            rawErrorOutput: "TypeError: Cannot read properties of undefined (reading 'id')",
            changedFiles: ["app.ts"],
            repairDiffSummary: "Guard null session lookup before reading id",
          })
        } finally {
          rwDb.close()
        }

        const idxSnap = (await cockpitHandlers[COCKPIT_RPC.snapshot]!({ sessionID: "ses_idx_1" })) as CockpitSnapshot
        expect(idxSnap.actions.some((a) => a.id.startsWith("nudge:error-pattern:"))).toBe(true)
        expect(idxSnap.lastReceipt?.exitCode).toBe(0)

        // 9. Background sync notifies BOTH substrate:updated AND cockpit:updated
        const substrateHandlers = registered.get(SUBSTRATE_RPC_ID)!.handlers
        await substrateHandlers.action!({ action: "sync", sessionID: "ses_idx_1" })
        expect(emittedEvents.some((e) => e.rpcId === SUBSTRATE_RPC_ID && e.event === "substrate:updated")).toBe(true)
        expect(emittedEvents.some((e) => e.rpcId === COCKPIT_RPC_ID && e.event === COCKPIT_UPDATED_EVENT)).toBe(true)
      } finally {
        if (typeof cleanup === "function") await cleanup()
      }
    } finally {
      if (prevRegEnv === undefined) delete process.env.HIVEMIND_ACP_REGISTRY_DIR
      else process.env.HIVEMIND_ACP_REGISTRY_DIR = prevRegEnv
      rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  test("Live OpenCode v2.4.4 HTTP 200 gate: POST /api/rpc/hivemind-substrate-cockpit/cockpit:snapshot returns real agents, timeline, actions & harnesses with zero HTTP 400", async () => {
    const repoRoot = path.resolve(import.meta.dir, "..")
    const server = await startIsolatedOpenCodeServer({
      configContent: JSON.stringify({
        plugins: [{ package: repoRoot }],
      }),
      extraEnv: existsSync(DEFAULT_ACP_REGISTRY_DIR)
        ? { HIVEMIND_ACP_REGISTRY_DIR: DEFAULT_ACP_REGISTRY_DIR }
        : {},
    })
    try {
      const info = await server.client.server.info()
      expect(info.version).toMatch(/^2\.4\.\d+/)

      // Wait for cold-location plugin activation on OpenCode v2.4.4 so hivemind-substrate registers its RPC handlers
      const activateDeadline = Date.now() + 8_000
      let pluginActive = false
      while (Date.now() < activateDeadline) {
        const list = await server.client.plugin.list({ location: { directory: server.workdir } })
        if (list.data.some((p) => p.id === SUBSTRATE_RPC_ID && p.state.status === "active")) {
          pluginActive = true
          break
        }
        await new Promise((r) => setTimeout(r, 80))
      }
      expect(pluginActive).toBe(true)

      // 1. Direct HTTP POST /api/rpc/hivemind-substrate-cockpit/cockpit:snapshot returns HTTP 200 (never 400!)
      const rawRes = await fetch(
        `${server.url}/api/rpc/${COCKPIT_RPC_ID}/${COCKPIT_RPC.snapshot}?location[directory]=${encodeURIComponent(server.workdir)}`,
        {
          method: "POST",
          headers: {
            Authorization: server.authHeader,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ input: {} }),
        },
      )
      expect(rawRes.status).toBe(200)
      const body = (await rawRes.json()) as { readonly output?: CockpitSnapshot }
      const snap = body.output
      expect(snap).toBeDefined()
      expect(Array.isArray(snap!.agents)).toBe(true)
      expect(snap!.agents.length).toBeGreaterThanOrEqual(1)
      expect(Array.isArray(snap!.timeline)).toBe(true)
      expect(snap!.timeline.length).toBeGreaterThanOrEqual(1)
      expect(Array.isArray(snap!.actions)).toBe(true)
      expect(snap!.actions.length).toBeGreaterThanOrEqual(1)
      expect(Array.isArray(snap!.harnesses)).toBe(true)
      expect(snap!.harnesses.length).toBeGreaterThanOrEqual(6)

      // 2. Typed @opencode/client RPC caller also succeeds cleanly on the same live server
      const rpcClient = server.client.rpc(cockpitRpcContract)
      const typedSnap = await rpcClient[COCKPIT_RPC.snapshot]({}, { location: { directory: server.workdir } })
      expect(typedSnap.agents.length).toBeGreaterThanOrEqual(1)
      expect(typedSnap.harnesses.length).toBeGreaterThanOrEqual(6)
      expect(typedSnap.footerPillText.length).toBeLessThanOrEqual(MAX_FOOTER_PILL_CHARS)

      // 3. Cold-repo zero-write invariant held on live server
      expect(existsSync(path.join(server.workdir, ".session-archive", "index.sqlite"))).toBe(false)

      // 4. Zero banned mechanical telemetry leaked on live snapshot
      const serialized = JSON.stringify(typedSnap)
      for (const banned of BANNED_HUMAN_STRINGS) {
        expect(serialized.includes(banned)).toBe(false)
      }
    } finally {
      await server.stop()
    }
  }, 30_000)
})
