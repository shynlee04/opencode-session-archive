// PROTOTYPE: evidential spike — not production code

import { describe, expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  createCockpitState,
  formatFooterPill,
  handleKeyInput,
  loadRegistryCatalog,
  renderCockpitScreen,
  routeNaturalLanguageIntent,
} from "./index.ts"
import { DEFAULT_REGISTRY_PATH } from "./registry.ts"
import type { CockpitState, ViewportSize } from "./types.ts"

const BANNED_STRINGS = [
  "PageRank",
  "GOD FILE",
  "GOD SYMBOL",
  "HIDDEN COUPLING",
  "AST estimate",
  "FRESH",
  "SLICE",
  "STALE",
  "interface ",
  "Advis",
  "Stalen",
  "Previ",
  "Viewpo",
  "ses_",
]

const VIEWPORTS: ViewportSize[] = [
  { width: 100, height: 32 },
  { width: 120, height: 36 },
]

function assertCleanScreen(screen: string, viewport: ViewportSize): void {
  const lines = screen.split("\n")
  expect(lines.length).toBe(viewport.height)
  for (const line of lines) {
    expect(line.length).toBeLessThanOrEqual(viewport.width)
  }
  for (const banned of BANNED_STRINGS) {
    expect(screen.includes(banned)).toBe(false)
  }
  expect(screen).toContain("1:Agents")
  expect(screen).toContain("2:Timeline")
  expect(screen).toContain("3:Actions")
  expect(screen).toContain("4:Harnesses")
  expect(screen).toContain("Lead & Harnesses:")
  expect(screen).toContain("Current Goal:")
  expect(screen).toContain("Attention Needed:")
  expect(screen).toContain("Latest Outcome:")
}

describe("Human Coordination Cockpit Prototype", () => {
  test("renders zero-leak human screens across all 4 tabs and overlays at 100x32 and 120x36", () => {
    const base = createCockpitState()

    for (const vp of VIEWPORTS) {
      for (const tab of ["1", "2", "3", "4"] as const) {
        const s = handleKeyInput(base, tab)
        const screen = renderCockpitScreen(s, vp)
        assertCleanScreen(screen, vp)
        const pill = formatFooterPill(s)
        expect(pill.length).toBeLessThanOrEqual(65)
      }

      const inspected = handleKeyInput(base, "Enter")
      assertCleanScreen(renderCockpitScreen(inspected, vp), vp)

      const handoff = handleKeyInput(base, "h")
      assertCleanScreen(renderCockpitScreen(handoff, vp), vp)
    }
  })

  test("honestly separates verified pass from claimed-done failed check", () => {
    const state = createCockpitState()
    const screen = renderCockpitScreen(state, { width: 120, height: 36 })
    expect(screen).toContain("Verified pass")
    expect(screen).toContain("Claimed done — check failed (exit 1)")
  })

  test("supports keybinds: tab switch, j/k selection, permission approval, impacted test run, handoff, and pause", () => {
    let state: CockpitState = createCockpitState()
    expect(formatFooterPill(state).length).toBeLessThanOrEqual(65)
    expect(formatFooterPill(state)).toContain("Checks stale")

    // Navigate Agents tab and inspect
    state = handleKeyInput(state, "j")
    expect(state.selectedIndices[1]).toBe(1)
    state = handleKeyInput(state, "k")
    expect(state.selectedIndices[1]).toBe(0)

    // Switch to Actions and approve pending permission
    state = handleKeyInput(state, "3")
    expect(state.activeTab).toBe(3)
    state = handleKeyInput(state, "a")
    const agy = state.agents.find((a) => a.id === "antigravity")
    expect(agy?.status).toBe("Working")
    expect(formatFooterPill(state).length).toBeLessThanOrEqual(65)

    // Run impacted tests [y] -> produces receipt and clears stale nudge
    state = handleKeyInput(state, "y")
    expect(state.checksFresh).toBe(true)
    expect(state.lastReceipt).not.toBeNull()
    expect(state.lastReceipt?.exitCode).toBe(0)
    expect(
      state.actions.find((a) => a.id === "act-nudge-tests")?.resolved,
    ).toBe(true)
    expect(formatFooterPill(state)).toContain("Checks passing")
    expect(formatFooterPill(state).length).toBeLessThanOrEqual(65)

    // Handoff [h] -> opens summary with 0 foreign IDs copied, Enter confirms
    state = handleKeyInput(state, "h")
    expect(state.handoffDraft).not.toBeNull()
    expect(state.handoffDraft?.transplantedForeignSessionId).toBe(false)
    expect(state.handoffDraft?.tokenEstimate).toBeLessThan(1200)
    state = handleKeyInput(state, "Enter")
    expect(state.handoffDraft).toBeNull()
    expect(
      state.timeline.some((t) =>
        t.summary.includes("0 foreign IDs copied"),
      ),
    ).toBe(true)

    // Pause [x] selected agent on Agents tab
    state = handleKeyInput(state, "1")
    state = handleKeyInput(state, "j")
    state = handleKeyInput(state, "x")
    expect(state.agents[1]?.status).toBe("Paused")
  })

  test("routes natural-language intents accurately and refuses silent guessing on ambiguity", () => {
    const state = createCockpitState()

    const steer = routeNaturalLanguageIntent(
      "Ask Devin to review the auth diff and run impacted tests",
      state,
    )
    expect(steer.kind).toBe("steer")
    if (steer.kind === "steer") {
      expect(steer.targetHarness).toBe("devin")
      expect(steer.attachments).toContain("src/changes/")
      expect(steer.attachments).toContain("intel.impact")
    }

    const handoff = routeNaturalLanguageIntent(
      "Hand this off to Claude Code with current auth context",
      state,
    )
    expect(handoff.kind).toBe("handoff")
    if (handoff.kind === "handoff") {
      expect(handoff.packet.targetHarnessId).toBe("claude-acp")
      expect(handoff.packet.tokenEstimate).toBeLessThan(1200)
      expect(handoff.packet.transplantedForeignSessionId).toBe(false)
    }

    const pause = routeNaturalLanguageIntent(
      "Pause Antigravity and summarize what's still broken",
      state,
    )
    expect(pause.kind).toBe("cancel_and_summarize")
    if (pause.kind === "cancel_and_summarize") {
      expect(pause.targetHarness).toBe("antigravity")
      expect(pause.blockerSummary.length).toBeGreaterThan(10)
    }

    const clarify = routeNaturalLanguageIntent("do the thing", state)
    expect(clarify.kind).toBe("clarify")
    if (clarify.kind === "clarify") {
      expect(clarify.suggestions.length).toBeGreaterThan(0)
    }

    // Also test interactive prompt typing via handleKeyInput ('/' or 'p')
    let typed = handleKeyInput(state, "/")
    expect(typed.promptMode).toBe(true)
    for (const ch of "Pause Antigravity and summarize what's still broken") {
      typed = handleKeyInput(typed, ch)
    }
    typed = handleKeyInput(typed, "Enter")
    expect(typed.promptMode).toBe(false)
    expect(
      typed.agents.find((a) => a.id === "antigravity")?.status,
    ).toBe("Paused")
  })

  test("loads real ACP Registry manifests, detects host CLI overrides, and handles registry.json + missing-path fallback", () => {
    const catalog = loadRegistryCatalog({ registryPath: DEFAULT_REGISTRY_PATH })
    expect(catalog.source).toBe("registry_dir")
    expect(catalog.entries.length).toBeGreaterThanOrEqual(6)

    const agy = catalog.entries.find((e) => e.id === "antigravity-acp")
    expect(agy).toBeDefined()
    expect(agy?.registryVersion).toMatch(/^\d+\.\d+\.\d+/)
    expect(agy?.protocolVersion).toBe(1)
    expect(agy?.authModes).toContain("agent")
    expect(agy?.hostOverrideNote).toContain("agy")

    const devin = catalog.entries.find((e) => e.id === "devin")
    expect(devin?.registryVersion).toMatch(/^\d+\.\d+\.\d+/)
    expect(catalog.entries.find((e) => e.id === "claude-acp")).toBeDefined()
    expect(catalog.entries.find((e) => e.id === "codex-acp")).toBeDefined()
    expect(catalog.entries.find((e) => e.id === "cursor")).toBeDefined()

    // Test registry.json layout support
    const tempDir = mkdtempSync(join(tmpdir(), "acp-reg-test-"))
    try {
      writeFileSync(
        join(tempDir, "registry.json"),
        JSON.stringify({
          agents: [
            {
              id: "claude-acp",
              name: "Claude Agent",
              version: "0.114.0",
              distribution: {
                npx: { package: "@agentclientprotocol/claude-agent-acp@0.114.0" },
              },
            },
          ],
        }),
      )
      const jsonCat = loadRegistryCatalog({
        registryPath: tempDir,
        probeLocalClis: false,
      })
      expect(jsonCat.source).toBe("registry_json")
      expect(jsonCat.entries.length).toBe(1)
      expect(jsonCat.entries[0]?.installCommand).toContain("claude-agent-acp")
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }

    // Missing path fallback reports explicit error
    const missing = loadRegistryCatalog({
      registryPath: join(tmpdir(), "definitely-missing-registry-dir-xyz"),
      probeLocalClis: false,
    })
    expect(missing.source).toBe("synthetic_fallback")
    expect(missing.error).toContain("Registry path not found")
    expect(missing.entries.length).toBeGreaterThanOrEqual(6)
  })

  test("runs non-interactively via --render and --script CLI modes at 100x32", () => {
    const renderProc = Bun.spawnSync(
      [
        "bun",
        "run",
        "prototype/human-cockpit/index.ts",
        "--render",
        "--width",
        "100",
        "--height",
        "32",
      ],
      {
        cwd: "/Users/MAC/Documents/coding-projects/hivemind-substrate",
      },
    )
    expect(renderProc.exitCode).toBe(0)
    const out = renderProc.stdout.toString().replace(/\n$/, "")
    assertCleanScreen(out, { width: 100, height: 32 })

    const scriptProc = Bun.spawnSync(
      [
        "bun",
        "run",
        "prototype/human-cockpit/index.ts",
        "--script",
        "3,a,y,p:Ask Devin to review the auth diff and run impacted tests,2",
        "--width",
        "120",
        "--height",
        "36",
      ],
      {
        cwd: "/Users/MAC/Documents/coding-projects/hivemind-substrate",
      },
    )
    expect(scriptProc.exitCode).toBe(0)
    const scriptOut = scriptProc.stdout.toString().replace(/\n$/, "")
    assertCleanScreen(scriptOut, { width: 120, height: 36 })
    expect(scriptOut).toContain("Checks passing")
    expect(scriptOut).toContain("Ask Devin to review the auth diff")
  })

  test("resolves non-hardcoded registry targets dynamically (kiro, goose, synthetic) with honest readiness guidance", () => {
    const state = createCockpitState({
      registryPath: DEFAULT_REGISTRY_PATH,
      probeLocalClis: false,
    })

    // Kiro is in registry@main but not locally installed -> explicit Not installed guidance
    const kiroNotInstalled = routeNaturalLanguageIntent(
      "Hand this off to Kiro",
      state,
    )
    expect(kiroNotInstalled.kind).toBe("clarify")
    if (kiroNotInstalled.kind === "clarify") {
      expect(kiroNotInstalled.reason).toBe("not_installed")
      expect(kiroNotInstalled.resolvedTarget?.id).toBe("kiro")
      expect(kiroNotInstalled.resolvedTarget?.readiness).toBe("Not installed")
      expect(kiroNotInstalled.message).toContain("Not installed")
    }

    // Goose is in registry@main but not locally installed -> explicit Not installed guidance
    const gooseNotInstalled = routeNaturalLanguageIntent(
      "Ask Goose to check tests",
      state,
    )
    expect(gooseNotInstalled.kind).toBe("clarify")
    if (gooseNotInstalled.kind === "clarify") {
      expect(gooseNotInstalled.reason).toBe("not_installed")
      expect(gooseNotInstalled.resolvedTarget?.id).toBe("goose")
      expect(gooseNotInstalled.resolvedTarget?.readiness).toBe("Not installed")
      expect(gooseNotInstalled.message).toContain("Not installed")
    }

    // Kiro with local CLI present + terminal auth -> explicit Auth required guidance
    const kiroAuthState = createCockpitState({
      registryPath: DEFAULT_REGISTRY_PATH,
      probeLocalClis: false,
      cliProbes: {
        kiro: {
          cliName: "kiro-cli",
          path: "/usr/local/bin/kiro-cli",
          version: "3.8.1",
        },
      },
    })
    const kiroAuthRoute = routeNaturalLanguageIntent(
      "Hand this off to Kiro",
      kiroAuthState,
    )
    expect(kiroAuthRoute.kind).toBe("clarify")
    if (kiroAuthRoute.kind === "clarify") {
      expect(kiroAuthRoute.reason).toBe("auth_required")
      expect(kiroAuthRoute.resolvedTarget?.id).toBe("kiro")
      expect(kiroAuthRoute.resolvedTarget?.readiness).toBe("Auth required")
      expect(kiroAuthRoute.message).toContain("Auth required")
    }

    // When Kiro, Goose, or a brand-new synthetic harness is Ready, dynamic resolution routes cleanly
    const readyState: CockpitState = {
      ...state,
      catalog: {
        ...state.catalog,
        entries: [
          ...state.catalog.entries.map((entry) =>
            entry.id === "kiro" || entry.id === "goose"
              ? { ...entry, readiness: "Ready" as const }
              : entry,
          ),
          {
            id: "zephyr-acp",
            name: "Zephyr Agent",
            registryVersion: "0.1.0",
            distributionKind: "binary",
            installCommand: "./zephyr acp",
            expectedSha256: null,
            integrityPolicy: "local-override",
            authModes: ["agent"],
            protocolVersion: 1,
            protocolProbeLabel: "unprobed",
            localCliPath: "/usr/local/bin/zephyr",
            localCliVersion: "0.1.0",
            hostOverrideNote: null,
            readiness: "Ready",
            quarantined: false,
            quarantineReason: null,
          },
        ],
      },
    }

    const kiroHandoff = routeNaturalLanguageIntent(
      "Hand this off to Kiro",
      readyState,
    )
    expect(kiroHandoff.kind).toBe("handoff")
    if (kiroHandoff.kind === "handoff") {
      expect(kiroHandoff.packet.targetHarnessId).toBe("kiro")
      expect(kiroHandoff.packet.transplantedForeignSessionId).toBe(false)
    }

    const gooseSteer = routeNaturalLanguageIntent(
      "Ask Goose to check tests",
      readyState,
    )
    expect(gooseSteer.kind).toBe("steer")
    if (gooseSteer.kind === "steer") {
      expect(gooseSteer.targetHarness).toBe("goose")
      expect(gooseSteer.attachments).toContain("intel.impact")
    }

    const zephyrHandoff = routeNaturalLanguageIntent(
      "Hand this off to Zephyr",
      readyState,
    )
    expect(zephyrHandoff.kind).toBe("handoff")
    if (zephyrHandoff.kind === "handoff") {
      expect(zephyrHandoff.packet.targetHarnessId).toBe("zephyr-acp")
      expect(zephyrHandoff.packet.targetHarnessLabel).toBe("Zephyr Agent")
    }
  })

  test("refuses Quarantined registry harnesses (vtcode, deepagents) and honestly reports protocolProbeLabel + integrityPolicy", () => {
    const unprobedCatalog = loadRegistryCatalog({
      registryPath: DEFAULT_REGISTRY_PATH,
      probeLocalClis: false,
    })

    const devin = unprobedCatalog.entries.find((e) => e.id === "devin")
    const cursor = unprobedCatalog.entries.find((e) => e.id === "cursor")
    const codex = unprobedCatalog.entries.find((e) => e.id === "codex-acp")
    const agy = unprobedCatalog.entries.find((e) => e.id === "antigravity-acp")
    const kiro = unprobedCatalog.entries.find((e) => e.id === "kiro")
    const vtcode = unprobedCatalog.entries.find((e) => e.id === "vtcode")
    const deepagents = unprobedCatalog.entries.find((e) => e.id === "deepagents")

    // Honest 3-state integrityPolicy based on actual sha256 presence
    expect(devin?.integrityPolicy).toBe("unpinned-upstream")
    expect(cursor?.integrityPolicy).toBe("unpinned-upstream")
    expect(codex?.integrityPolicy).toBe("unpinned-upstream")
    expect(agy?.integrityPolicy).toBe("sha256-verified")
    expect(kiro?.integrityPolicy).toBe("sha256-verified")

    // Honest protocolProbeLabel: matrix protocolVersion 1 -> v1-verified (never v2-incapable); absent -> unprobed
    expect(devin?.protocolProbeLabel).toBe("v1-verified")
    expect(agy?.protocolProbeLabel).toBe("v1-verified")
    expect(kiro?.protocolProbeLabel).toBe("v1-verified")
    expect(vtcode?.protocolProbeLabel).toBe("unprobed")
    expect(deepagents?.protocolProbeLabel).toBe("unprobed")

    // Quarantined entries surface explicit Quarantined readiness and reason
    expect(vtcode?.quarantined).toBe(true)
    expect(vtcode?.readiness).toBe("Quarantined")
    expect(vtcode?.quarantineReason).toContain("Missing windows builds")
    expect(deepagents?.quarantined).toBe(true)
    expect(deepagents?.readiness).toBe("Quarantined")

    // Local binary override upgrades unpinned binary (devin/cursor) to local-override, while npx stays unpinned-upstream
    const overrideCatalog = loadRegistryCatalog({
      registryPath: DEFAULT_REGISTRY_PATH,
      probeLocalClis: false,
      cliProbes: {
        devin: {
          cliName: "devin",
          path: "/usr/local/bin/devin",
          version: "3000.16.11",
        },
        cursor: {
          cliName: "cursor",
          path: "/usr/local/bin/cursor",
          version: "2026.12.02",
        },
        codex: {
          cliName: "codex",
          path: "/usr/local/bin/codex",
          version: "2.13.0",
        },
      },
    })
    expect(
      overrideCatalog.entries.find((e) => e.id === "devin")?.integrityPolicy,
    ).toBe("local-override")
    expect(
      overrideCatalog.entries.find((e) => e.id === "cursor")?.integrityPolicy,
    ).toBe("local-override")
    expect(
      overrideCatalog.entries.find((e) => e.id === "codex-acp")
        ?.integrityPolicy,
    ).toBe("unpinned-upstream")

    // Routing refuses Quarantined agents with explicit Quarantined guidance and renders cleanly
    const state = createCockpitState({
      registryPath: DEFAULT_REGISTRY_PATH,
      probeLocalClis: false,
    })
    const vtRoute = routeNaturalLanguageIntent("Hand this off to VT Code", state)
    expect(vtRoute.kind).toBe("clarify")
    if (vtRoute.kind === "clarify") {
      expect(vtRoute.reason).toBe("quarantined")
      expect(vtRoute.resolvedTarget?.quarantined).toBe(true)
      expect(vtRoute.message).toContain("Quarantined")
    }

    const deepRoute = routeNaturalLanguageIntent(
      "Ask DeepAgents to check tests",
      state,
    )
    expect(deepRoute.kind).toBe("clarify")
    if (deepRoute.kind === "clarify") {
      expect(deepRoute.reason).toBe("quarantined")
      expect(deepRoute.resolvedTarget?.id).toBe("deepagents")
    }

    // Typing a quarantined handoff into the cockpit prompt stays zero-leak on both viewports
    let prompted = handleKeyInput(state, "/")
    for (const ch of "Hand this off to VT Code") {
      prompted = handleKeyInput(prompted, ch)
    }
    prompted = handleKeyInput(prompted, "Enter")
    expect(prompted.handoffDraft).toBeNull()
    expect(prompted.lastNotice).toContain("Quarantined")
    for (const vp of VIEWPORTS) {
      assertCleanScreen(renderCockpitScreen(prompted, vp), vp)
    }
  })
})
