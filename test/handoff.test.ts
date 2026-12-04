import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { ResolvedHarnessEntry } from "../packages/acp-contract/index.ts"
import { parseRegistryHarnessId } from "../packages/acp-contract/index.ts"
import type { CockpitSessionClient } from "../src/control/action-dispatch.ts"
import {
  HandoffBoundaryError,
  MAX_HANDOFF_PACKET_TOKENS,
  classifyHandoffExecutionTier,
  createHandoffPacket,
  evaluateMidTurnSteerCapability,
  executeCrossHarnessHandoff,
  projectRegistryCatalogToCockpitHarnesses,
  renderPortableHandoffMarkdown,
  toCockpitHarnessEntry,
} from "../src/control/handoff.ts"
import { resolveRegistryPayload } from "../src/registry/acp-registry.ts"
import type { AgentRunSummary, RegistryHarnessEntry } from "../src/rpc.ts"

function sampleAgents(): readonly AgentRunSummary[] {
  return [
    {
      id: "claude-acp",
      sessionId: "ses_foreign_claude_123",
      name: "Claude Code",
      harness: "claude-acp",
      harnessLabel: "ACP claude-acp",
      role: "PKCE Specialist",
      status: "Verified pass",
      currentTask: "Implemented PKCE verifier checks",
      changedFilesSummary: "src/auth/pkce.ts (+1 file)",
      changedPaths: ["src/auth/pkce.ts", "test/auth-pkce.test.ts"],
      latestCheck: "Exit 0 · 6/6 PKCE tests passed",
      verifiedOutcome: true,
      claimedDone: true,
      lastCheckExitCode: 0,
      lastUpdated: "2m ago",
    },
    {
      id: "devin",
      sessionId: "ses_foreign_devin_999",
      name: "Devin",
      harness: "devin",
      harnessLabel: "Steward devin",
      role: "Auth Reviewer",
      status: "Claimed done — check failed (exit 1)",
      currentTask: "Updated OAuth redirect guard",
      changedFilesSummary: "src/auth/oauth.ts",
      changedPaths: ["src/auth/oauth.ts"],
      latestCheck: "Exit 1 · test_oauth_redirect failed",
      verifiedOutcome: false,
      claimedDone: true,
      lastCheckExitCode: 1,
      lastUpdated: "1m ago",
      blocker: "OAuth redirect URI validation fails on trailing slash",
    },
  ]
}

function makeFakeSessionClient(overrides?: {
  readonly failPrompt?: boolean
  readonly missingCreate?: boolean
}): {
  readonly client: CockpitSessionClient
  readonly createdCalls: Array<Record<string, unknown> | undefined>
  readonly promptCalls: Array<Record<string, unknown>>
} {
  const createdCalls: Array<Record<string, unknown> | undefined> = []
  const promptCalls: Array<Record<string, unknown>> = []

  const client: CockpitSessionClient = {
    session: {
      ...(overrides?.missingCreate
        ? {}
        : {
            async create(input) {
              createdCalls.push(input as Record<string, unknown> | undefined)
              return {
                id: "ses_fresh_native_target_01",
                title: input?.title ?? "Handoff",
              } as never
            },
          }),
      async prompt(input) {
        promptCalls.push(input as unknown as Record<string, unknown>)
        if (overrides?.failPrompt) throw new Error("Simulated transport failure")
        return {
          id: "msg_handoff_01",
          delivery: input.delivery ?? "steer",
        } as never
      },
      async interrupt() {
        return { interrupted: true } as never
      },
    },
  }

  return { client, createdCalls, promptCalls }
}

describe("CTL2-02: cross-harness HandoffPacket, Tier-1/Tier-2 dispatch, ACP v1 steer honesty & Registry projection", () => {
  test("1. REQ-CTL-07: createHandoffPacket stays < 1,200 tokens, partitions verified/unverified/blockers/pivots/[path:L1-L2], and forbids foreign session ID transplanting", () => {
    const packet = createHandoffPacket({
      targetHarnessId: "devin",
      targetHarnessLabel: "Devin",
      sourceHarnessId: "opencode",
      goal: "Finish OAuth redirect fix started in ses_foreign_devin_999 without losing verified PKCE work",
      agents: sampleAgents(),
      checksFresh: true,
      verifiedFiles: ["src/auth/pkce.ts"],
      unverifiedFiles: ["src/auth/oauth.ts", "src/auth/pkce.ts"], // unverified must win on conflict
      intentPivots: [
        "Initial goal: harden OAuth PKCE redirect handling",
        "Course correction from ses_foreign_claude_123: preserve trailing-slash compatibility",
      ],
      focusSpans: [
        { path: "src/auth/oauth.ts", startLine: 42, endLine: 88, symbol: "validateRedirectUri" },
        "src/auth/pkce.ts:L10-L35",
      ],
      stripSessionIds: ["ses_custom_foreign_42"],
    })

    expect(packet.maxTokenBudget).toBe(MAX_HANDOFF_PACKET_TOKENS)
    expect(packet.tokenEstimate).toBeLessThan(1200)
    expect(packet.transplantedForeignSessionId).toBe(false)
    expect(packet.freshNativeTrajectory).toBe(true)

    // Unverified wins over verified when the same path appears in both
    expect(packet.unverifiedFiles).toContain("src/auth/oauth.ts")
    expect(packet.unverifiedFiles).toContain("src/auth/pkce.ts")
    expect(packet.verifiedFiles).not.toContain("src/auth/pkce.ts")
    expect(packet.verifiedFiles).toContain("test/auth-pkce.test.ts")

    expect(packet.blockers.some((b) => b.includes("trailing slash"))).toBe(true)
    expect(packet.intentPivotSummary).toHaveLength(2)
    expect(packet.focusSpans).toContain("[src/auth/oauth.ts:L42-L88] (validateRedirectUri)")
    expect(packet.focusSpans).toContain("[src/auth/pkce.ts:L10-L35]")

    // Foreign session IDs are stripped from goal, pivots, and rendered markdown
    const md = renderPortableHandoffMarkdown(packet)
    expect(md).not.toContain("ses_foreign_devin_999")
    expect(md).not.toContain("ses_foreign_claude_123")
    expect(md).toContain("[src/auth/oauth.ts:L42-L88]")
    expect(md).toContain("Foreign session IDs copied: 0")

    // Refuses explicit attempt to transplant a foreign session ID or disable freshNativeTrajectory
    expect(() =>
      createHandoffPacket({
        targetHarnessId: "devin",
        goal: "Illegal transplant",
        transplantedForeignSessionId: true,
      } as never),
    ).toThrow(/foreign session id/i)

    expect(() =>
      createHandoffPacket({
        targetHarnessId: "devin",
        goal: "Non-fresh trajectory",
        freshNativeTrajectory: false,
      } as never),
    ).toThrow(HandoffBoundaryError)

    // Enforces 64 <= maxTokenBudget <= MAX_HANDOFF_PACKET_TOKENS (1200)
    expect(() =>
      createHandoffPacket({
        targetHarnessId: "devin",
        goal: "Budget too high",
        maxTokenBudget: 1201,
      }),
    ).toThrow(HandoffBoundaryError)
    expect(() =>
      createHandoffPacket({
        targetHarnessId: "devin",
        goal: "Budget too low",
        maxTokenBudget: 63,
      }),
    ).toThrow(HandoffBoundaryError)
    expect(() =>
      createHandoffPacket({
        targetHarnessId: "devin",
        goal: "Budget non-finite",
        maxTokenBudget: Number.NaN,
      }),
    ).toThrow(HandoffBoundaryError)

    // Extreme payload (including huge targetHarnessLabel) still trims honestly < 1,200 tokens without fake clamping
    const hugePacket = createHandoffPacket({
      targetHarnessId: "claude-acp",
      targetHarnessLabel: `SuperLongHarnessLabel ${"extra ".repeat(400)}`,
      goal: `Refactor control plane ${"details ".repeat(400)}`,
      verifiedFiles: Array.from({ length: 80 }, (_, i) => `src/verified/module-${i}.ts`),
      unverifiedFiles: Array.from({ length: 80 }, (_, i) => `src/unverified/module-${i}.ts`),
      blockers: Array.from({ length: 40 }, (_, i) => `Blocker ${i}: ${"failure context ".repeat(15)}`),
      intentPivots: Array.from({ length: 30 }, (_, i) => `Pivot ${i}: ${"direction shift ".repeat(12)}`),
      focusSpans: Array.from({ length: 40 }, (_, i) => ({
        path: `src/focus/file-${i}.ts`,
        startLine: i + 1,
        endLine: i + 40,
      })),
    })
    expect(hugePacket.tokenEstimate).toBeLessThan(1200)
    expect(Math.ceil(hugePacket.markdown.length / 4)).toBeLessThan(1200)
    expect(hugePacket.markdown).not.toContain("...(truncated)")
    expect(hugePacket.targetHarnessLabel.length).toBeLessThan(200)
    expect(hugePacket.tokenEstimate).toBeGreaterThanOrEqual(Math.ceil(hugePacket.markdown.length / 4))

    // Throws HandoffBoundaryError when minimal required fields still cannot fit under maxTokenBudget
    expect(() =>
      createHandoffPacket({
        targetHarnessId: `harness-${"x".repeat(200)}`,
        goal: "Minimal goal",
        maxTokenBudget: 64,
      }),
    ).toThrow(HandoffBoundaryError)
  })

  test("2. REQ-CTL-07: classifyHandoffExecutionTier separates Tier-1 live peers from Tier-2 staged CLIs", () => {
    expect(classifyHandoffExecutionTier("opencode")).toBe("tier1_live")
    expect(classifyHandoffExecutionTier("devin")).toBe("tier1_live")
    expect(classifyHandoffExecutionTier("devin-native")).toBe("tier1_live")
    expect(classifyHandoffExecutionTier("antigravity")).toBe("tier1_live")
    expect(classifyHandoffExecutionTier("antigravity-acp")).toBe("tier1_live")
    expect(classifyHandoffExecutionTier("claude-acp")).toBe("tier1_live")

    expect(classifyHandoffExecutionTier("claude")).toBe("tier2_staged")
    expect(classifyHandoffExecutionTier("codex")).toBe("tier2_staged")
    expect(classifyHandoffExecutionTier("cursor")).toBe("tier2_staged")
    expect(classifyHandoffExecutionTier("t3code")).toBe("tier2_staged")
  })

  test("3. REQ-CTL-07: Tier-1 executes live via session.create + session.prompt, Tier-2 stages copyable bundle, and Quarantined targets are refused", async () => {
    // A. Tier-1 live handoff preserves intentPivotSummary and [path:L1-L2] focusSpans directly in prompt text
    const tier1Packet = createHandoffPacket({
      targetHarnessId: "claude-acp",
      targetHarnessLabel: "Claude Code ACP",
      goal: "Verify OAuth redirect edge cases",
      agents: sampleAgents(),
      checksFresh: false,
      intentPivots: ["Course correction: preserve trailing-slash compatibility"],
      focusSpans: [{ path: "src/auth/oauth.ts", startLine: 10, endLine: 45 }],
    })
    const { client, createdCalls, promptCalls } = makeFakeSessionClient()
    const liveRes = await executeCrossHarnessHandoff({
      packet: tier1Packet,
      targetHarness: "claude-acp",
      directory: "/tmp/worktree-auth",
      title: "Custom Handoff Title",
      resume: false,
      client,
    })

    expect(liveRes.ok).toBe(true)
    expect(liveRes.mode).toBe("tier1_live_dispatched")
    expect(liveRes.tier).toBe("tier1_live")
    expect(liveRes.transplantedForeignSessionId).toBe(false)
    expect(liveRes.freshNativeTrajectory).toBe(true)
    expect(liveRes.sourceSessionMutated).toBe(false)
    if (liveRes.ok && liveRes.mode === "tier1_live_dispatched") {
      expect(liveRes.sessionID).toBe("ses_fresh_native_target_01")
      expect(liveRes.messageID).toBe("msg_handoff_01")
    }
    expect(createdCalls).toHaveLength(1)
    expect(createdCalls[0]).toEqual({
      location: { directory: "/tmp/worktree-auth" },
      title: "Custom Handoff Title",
    })
    expect(promptCalls).toHaveLength(1)
    expect(promptCalls[0]?.sessionID).toBe("ses_fresh_native_target_01")
    expect(promptCalls[0]?.delivery).toBe("steer")
    expect(promptCalls[0]?.resume).toBe(false)
    const sentPromptText = String(promptCalls[0]?.text ?? "")
    expect(sentPromptText).toContain("[src/auth/oauth.ts:L10-L45]")
    expect(sentPromptText).toContain("Course correction: preserve trailing-slash compatibility")
    expect(sentPromptText).not.toContain("ses_foreign_devin_999")

    // Missing session.create fails cleanly with failed_dispatch
    const { client: noCreateClient } = makeFakeSessionClient({ missingCreate: true })
    const noCreateRes = await executeCrossHarnessHandoff({
      packet: tier1Packet,
      targetHarness: "claude-acp",
      directory: "/tmp/worktree-auth",
      client: noCreateClient,
    })
    expect(noCreateRes.ok).toBe(false)
    expect(noCreateRes.mode).toBe("failed_dispatch")
    if (!noCreateRes.ok) {
      expect(noCreateRes.error).toContain("session.create")
    }

    // B. Tier-2 external native CLI stages copyable Markdown + JSON bundle without calling client
    const tier2Packet = createHandoffPacket({
      targetHarnessId: "codex",
      targetHarnessLabel: "Codex CLI",
      goal: "Continue cookie expiry fixes",
      agents: sampleAgents(),
      checksFresh: false,
    })
    const { client: unusedClient, createdCalls: t2Creates } = makeFakeSessionClient()
    const stagedRes = await executeCrossHarnessHandoff({
      packet: tier2Packet,
      targetHarness: "codex",
      directory: "/tmp/worktree-auth",
      client: unusedClient,
    })
    expect(stagedRes.ok).toBe(true)
    expect(stagedRes.mode).toBe("staged_copyable")
    expect(stagedRes.tier).toBe("tier2_staged")
    expect(stagedRes.transplantedForeignSessionId).toBe(false)
    expect(stagedRes.freshNativeTrajectory).toBe(true)
    expect(t2Creates).toHaveLength(0)
    if (stagedRes.ok && stagedRes.mode === "staged_copyable") {
      expect(stagedRes.clipboardText).toContain("# Handoff Packet -> Codex CLI")
      expect(stagedRes.clipboardText).toContain("Foreign session IDs copied: 0")
      const parsed = JSON.parse(stagedRes.jsonBundle) as Record<string, unknown>
      expect(parsed.transplantedForeignSessionId).toBe(false)
      expect(parsed.freshNativeTrajectory).toBe(true)
    }

    // C. Quarantined target is refused loudly and preserves packet without mutating source session
    const quarantinedTarget: RegistryHarnessEntry = {
      id: "goose-legacy",
      name: "Goose Legacy",
      registryVersion: "0.9.1",
      distributionKind: "uvx",
      installCommand: "uvx goose-acp",
      expectedSha256: null,
      integrityVerdict: "unpinned-upstream",
      authModes: ["api-key"],
      protocolVersion: 1,
      protocolProbeLabel: "unprobed",
      localCliPath: null,
      localCliVersion: null,
      hostOverrideNote: null,
      readiness: "Quarantined",
      quarantined: true,
      quarantineReason: "Blocked in registry quarantine.json",
    }
    const { client: qClient, createdCalls: qCreates } = makeFakeSessionClient()
    const refused = await executeCrossHarnessHandoff({
      packet: tier1Packet,
      targetHarness: quarantinedTarget,
      directory: "/tmp/worktree-auth",
      client: qClient,
    })
    expect(refused.ok).toBe(false)
    expect(refused.mode).toBe("refused_quarantined")
    expect(refused.sourceSessionMutated).toBe(false)
    expect(refused.packet).toEqual(tier1Packet)
    expect(refused.notice).toContain("Quarantined")
    expect(qCreates).toHaveLength(0)

    // D. Failed Tier-1 dispatch preserves packet without mutating source session
    const { client: failingClient } = makeFakeSessionClient({ failPrompt: true })
    const failed = await executeCrossHarnessHandoff({
      packet: tier1Packet,
      targetHarness: "devin",
      directory: "/tmp/worktree-auth",
      client: failingClient,
    })
    expect(failed.ok).toBe(false)
    expect(failed.mode).toBe("failed_dispatch")
    expect(failed.sourceSessionMutated).toBe(false)
    expect(failed.packet).toEqual(tier1Packet)
  })

  test("3b. REQ-CTL-07: executeCrossHarnessHandoff refuses forged oversized packets, maxTokenBudget > 1200, non-fresh flags, and foreign session IDs in prose", async () => {
    const validPacket = createHandoffPacket({
      targetHarnessId: "claude-acp",
      targetHarnessLabel: "Claude Code ACP",
      goal: "Verify OAuth redirect edge cases",
      verifiedFiles: ["src/auth/pkce.ts"],
      unverifiedFiles: ["src/auth/oauth.ts"],
      blockers: ["Trailing slash mismatch"],
      intentPivots: ["Keep strict origin match"],
      focusSpans: [{ path: "src/auth/oauth.ts", startLine: 10, endLine: 45 }],
    })

    const forgedCases = [
      // Forged oversized prose with lied low tokenEstimate
      { ...validPacket, goal: `Oversized forged goal ${"payload ".repeat(900)}`, tokenEstimate: 80 },
      // Forged maxTokenBudget above 1200 hard cap
      { ...validPacket, maxTokenBudget: 2400 },
      // Forged freshNativeTrajectory === false
      { ...validPacket, freshNativeTrajectory: false as unknown as true },
      // Forged transplantedForeignSessionId === true
      { ...validPacket, transplantedForeignSessionId: true as unknown as false },
      // Foreign session ID smuggled into goal
      { ...validPacket, goal: "Resume ses_forged_goal_01 immediately" },
      // Foreign session ID smuggled into targetHarnessLabel
      { ...validPacket, targetHarnessLabel: "Claude ses_forged_label_02" },
      // Foreign session ID smuggled into blockers
      { ...validPacket, blockers: ["Blocked on thread_forged_blk_03"] },
      // Foreign session ID smuggled into intentPivotSummary
      { ...validPacket, intentPivotSummary: ["Pivot from conv_forged_piv_04"] },
      // Foreign session ID smuggled into focusSpans
      { ...validPacket, focusSpans: ["[src/auth/oauth.ts:L10-L20] ses_forged_span_05"] },
      // Foreign session ID smuggled into verifiedFiles / unverifiedFiles
      { ...validPacket, verifiedFiles: ["src/ses_forged_file_06.ts"] },
      { ...validPacket, unverifiedFiles: ["src/conversation_forged_07.ts"] },
    ]

    for (const forged of forgedCases) {
      const { client, createdCalls, promptCalls } = makeFakeSessionClient()
      const res = await executeCrossHarnessHandoff({
        packet: forged,
        targetHarness: "claude-acp",
        directory: "/tmp/worktree-auth",
        client,
      })
      expect(res.ok).toBe(false)
      expect(res.mode).toBe("refused_invalid_packet")
      expect(res.sourceSessionMutated).toBe(false)
      expect(createdCalls).toHaveLength(0)
      expect(promptCalls).toHaveLength(0)
    }
  })

  test("4. REQ-CTL-07 (US-2.3): ACP v1 mid-turn steer honestly offers 'Cancel & reprompt with carried context'", () => {
    const carried = createHandoffPacket({
      targetHarnessId: "antigravity-acp",
      targetHarnessLabel: "Antigravity",
      goal: "Switch focus to PKCE token tests",
      verifiedFiles: ["src/auth/pkce.ts"],
      unverifiedFiles: ["src/auth/oauth.ts"],
      blockers: ["Mid-turn redirection requested"],
    })

    const v1Fallback = evaluateMidTurnSteerCapability({
      protocolLabel: "v1-verified",
      protocolVersion: 1,
      supportsInFlightSteer: false,
      targetLabel: "Antigravity",
      targetHarnessId: "antigravity-acp",
      packet: carried,
    })

    expect(v1Fallback.supported).toBe(false)
    if (!v1Fallback.supported) {
      expect(v1Fallback.fallbackAction).toBe("cancel_and_reprompt")
      expect(v1Fallback.offerLabel).toBe("Cancel & reprompt with carried context")
      expect(v1Fallback.carriedPacket).toEqual(carried)
    }

    const liveSteer = evaluateMidTurnSteerCapability({
      protocolLabel: "v2-native",
      protocolVersion: 2,
      supportsInFlightSteer: true,
      targetLabel: "OpenCode",
      targetHarnessId: "opencode",
      packet: carried,
    })
    expect(liveSteer.supported).toBe(true)
  })

  test("5. REQ-CTL-11 / VS-2: projectRegistryCatalogToCockpitHarnesses maps live ACP Registry entries into 4:Harnesses entries preserving v1-verified, 3-state integrity, host override & quarantine", () => {
    const snapshot = resolveRegistryPayload(
      {
        agents: [
          {
            id: "antigravity-acp",
            name: "Antigravity",
            version: "1.5.2",
            description: "Antigravity ACP",
            distribution: {
              binary: {
                "darwin-aarch64": {
                  archive: "https://example.invalid/agy.tar.gz",
                  cmd: "antigravity-acp",
                  sha256: "a".repeat(64),
                },
              },
            },
          },
          {
            id: "claude-acp",
            name: "Claude Code",
            version: "0.114.0",
            description: "Claude ACP",
            distribution: {
              binary: {
                "darwin-aarch64": {
                  archive: "https://example.invalid/claude.tar.gz",
                  cmd: "claude-acp",
                  sha256: "b".repeat(64),
                },
              },
            },
          },
          {
            id: "goose-legacy",
            name: "Goose Legacy",
            version: "0.9.0",
            description: "Quarantined agent",
            distribution: {
              npx: { package: "@goose/legacy-acp" },
            },
          },
        ],
        quarantine: {
          "goose-legacy": "Broken framing in upstream release",
        },
        protocolMatrix: {
          agents: [
            {
              id: "antigravity-acp",
              protocolVersion: 1,
              initialize: { status: "success" },
              authMethods: ["agent"],
            },
            {
              id: "claude-acp",
              protocolVersion: 1,
              initialize: { status: "success" },
              authMethods: ["oauth", "api-key"],
            },
          ],
        },
      },
      {
        platformTarget: "darwin-aarch64",
        probeLocalClis: false,
        profileOverrides: [
          {
            harnessId: parseRegistryHarnessId("antigravity-acp"),
            executablePath: "/usr/local/bin/agy",
            args: ["acp"],
            version: "1.5.23",
            cliName: "agy",
            source: "profile",
          },
        ],
      },
    )

    const cockpitEntries = projectRegistryCatalogToCockpitHarnesses(snapshot)
    expect(cockpitEntries).toHaveLength(3)

    const agy = cockpitEntries.find((e) => e.id === "antigravity-acp")!
    expect(agy.integrityVerdict).toBe("local-override")
    expect(agy.protocolProbeLabel).toBe("v1-verified")
    expect(agy.localCliPath).toBe("/usr/local/bin/agy")
    expect(agy.localCliVersion).toBe("1.5.23")
    expect(agy.hostOverrideNote).toContain("1.5.23")
    expect(agy.readiness).toBe("Ready")
    expect(agy.quarantined).toBe(false)

    const claude = cockpitEntries.find((e) => e.id === "claude-acp")!
    expect(claude.integrityVerdict).toBe("sha256-verified")
    expect(claude.protocolProbeLabel).toBe("v1-verified")
    expect(claude.readiness).toBe("Not installed")

    const goose = cockpitEntries.find((e) => e.id === "goose-legacy")!
    expect(goose.integrityVerdict).toBe("unpinned-upstream")
    expect(goose.protocolProbeLabel).toBe("unprobed")
    expect(goose.readiness).toBe("Quarantined")
    expect(goose.quarantined).toBe(true)
    expect(goose.quarantineReason).toContain("Broken framing")

    // Single-entry adapter matches catalog projection
    const singleResolved: ResolvedHarnessEntry = snapshot.entries[0]!
    expect(toCockpitHarnessEntry(singleResolved)).toEqual(cockpitEntries[0]!)
  })

  test("6. REQ-CTL-04: src/control/handoff.ts stays < 600 LOC with zero bun:sqlite and zero runtime @opencode/* imports", () => {
    const content = readFileSync(join(import.meta.dir, "..", "src/control/handoff.ts"), "utf8")
    const loc = content.replace(/\r?\n$/, "").split(/\r?\n/).length
    expect(loc).toBeLessThan(600)
    expect(content).not.toContain('from "bun:sqlite"')
    expect(content).not.toMatch(/^import\s+(?!type\b).*from\s+["']@opencode\//m)
  })

  test("7. REQ-CTL-11: HarnessesTab renders split <= 78-char Protocol/Integrity and Auth/Handoff rows at 100x32 without mid-word clipping or banned tokens", async () => {
    await import("@opentui/solid/preload" as string)
    const { createSignal } = await import("solid-js")
    const { testRender } = await import("@opentui/solid")
    const { HarnessesTab } = await import("../src/tui/harnesses-tab.tsx")
    const { resolveSubstrateColors } = await import("../src/tui/status.tsx")

    const entries: readonly RegistryHarnessEntry[] = [
      {
        id: "claude-acp",
        name: "Claude Code",
        registryVersion: "0.114.0",
        distributionKind: "npx",
        installCommand: "npx -y @agentclientprotocol/claude-agent-acp@0.114.0",
        expectedSha256: "a".repeat(64),
        integrityVerdict: "sha256-verified",
        authModes: ["oauth", "api-key"],
        protocolVersion: 1,
        protocolProbeLabel: "v1-verified",
        localCliPath: "/usr/local/bin/claude",
        localCliVersion: "2.1.0",
        hostOverrideNote: null,
        readiness: "Ready",
        quarantined: false,
        quarantineReason: null,
      },
      {
        id: "goose-legacy",
        name: "Goose Legacy",
        registryVersion: "0.9.1",
        distributionKind: "uvx",
        installCommand: "uvx goose-acp",
        expectedSha256: null,
        integrityVerdict: "unpinned-upstream",
        authModes: ["api-key"],
        protocolVersion: 1,
        protocolProbeLabel: "v1-verified",
        localCliPath: null,
        localCliVersion: null,
        hostOverrideNote: null,
        readiness: "Quarantined",
        quarantined: true,
        quarantineReason: "Blocked in registry quarantine.json",
      },
    ]

    const bannedTokens = ["PageRank", "GOD FILE", "GOD SYMBOL", "AST estimate", "FRESH", "SLICE", "STALE", "ses_"] as const
    const colors = resolveSubstrateColors()
    const [selectedIndex, setSelectedIndex] = createSignal(0)

    const screen = await testRender(
      () =>
        HarnessesTab({
          colors: () => colors,
          harnesses: () => entries,
          selectedIndex,
        }),
      { width: 100, height: 32, nativeSceneVerify: true },
    )
    try {
      await screen.renderOnce()
      const readyFrame = screen.captureCharFrame()
      for (const banned of bannedTokens) {
        expect(readyFrame.includes(banned)).toBe(false)
      }
      const readyLines = readyFrame.split("\n").map((l) => l.trim()).filter((l) => l.length > 0)
      const readyProto = readyLines.find((l) => l.startsWith("Protocol:"))
      const readyAuth = readyLines.find((l) => l.startsWith("Auth:"))
      expect(readyProto).toBeDefined()
      expect(readyAuth).toBeDefined()
      expect(readyProto!).toContain("Integrity: sha256-verified")
      expect(readyProto!).not.toContain("Auth:")
      expect(readyProto!.length).toBeLessThanOrEqual(78)
      expect(readyAuth!).toContain("Auth: oauth, api-key")
      expect(readyAuth!).toContain("[h] Handoff")
      expect(readyAuth!).not.toContain("Quarantined")
      expect(readyAuth!.length).toBeLessThanOrEqual(78)

      setSelectedIndex(1)
      await screen.renderOnce()
      const quarantinedFrame = screen.captureCharFrame()
      for (const banned of bannedTokens) {
        expect(quarantinedFrame.includes(banned)).toBe(false)
      }
      const qLines = quarantinedFrame.split("\n").map((l) => l.trim()).filter((l) => l.length > 0)
      const qProto = qLines.find((l) => l.startsWith("Protocol:"))
      const qAuth = qLines.find((l) => l.startsWith("Auth:"))
      expect(qProto).toBeDefined()
      expect(qAuth).toBeDefined()
      expect(qProto!).toContain("Integrity: unpinned-upstream")
      expect(qProto!).not.toContain("Auth:")
      expect(qProto!.length).toBeLessThanOrEqual(78)
      expect(qAuth!).toContain("Auth: api-key")
      expect(qAuth!).toContain("[h] Handoff refused (Quarantined)")
      expect(qAuth!.length).toBeLessThanOrEqual(78)
    } finally {
      await screen.dispose()
    }
  })
})
