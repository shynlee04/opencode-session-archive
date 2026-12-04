import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { Database } from "bun:sqlite"
import { sha256Hex } from "../src/archive/primitives.ts"
import {
  buildSubstrateSnapshot,
  executeSubstrateAction,
  runSubstrateCli,
} from "../src/cli.ts"
import { ensureCodeGraphSchema, indexCodebase } from "../src/honeycomb/ast-skeleton.ts"
import { ensureCochangeSchema } from "../src/honeycomb/cochange.ts"
import { computeCodebasePageRank } from "../src/honeycomb/pagerank.ts"
import {
  COCKPIT_RPC,
  COCKPIT_RPC_ID,
  SUBSTRATE_RPC_ID,
  SUBSTRATE_UPDATED_EVENT,
  cockpitRpcContract,
  type AgentRunSummary,
  type CockpitActionItem,
  type CockpitSnapshot,
  type PlainTimelineEntry,
  type RegistryHarnessEntry,
  type SubstrateActionOutput,
  type SubstrateSnapshotOutput,
  substrateRpcContract,
} from "../src/rpc.ts"
import {
  MAX_FOOTER_PILL_CHARS,
  buildCockpitSnapshot,
  createCockpitState,
  reduceCockpitState,
} from "../src/control/cockpit-state.ts"
import { ensureContinuitySchema, shortBlobRef } from "../src/viewports/continuity.ts"
import {
  ensureSemanticDigestSchema,
  materializeSemanticDigests,
} from "../src/viewports/semantic-digest.ts"
import type { KeymapLayer, Route } from "@opencode/plugin/tui/context"
import type { KeyEvent, Renderable as RenderableType } from "@opentui/core"
import type { JSX } from "@opentui/solid"

await import("@opentui/solid/preload" as string)
const { Renderable } = await import("@opentui/core")
const { createSignal } = await import("solid-js")
const { createElement, insert, setProp, testRender, useKeyboard } = await import("@opentui/solid")
const tuiExports = await import("../tui.tsx")
const {
  default: tuiPlugin,
  SUBSTRATE_PANEL_SLOT_ID,
  setup: setupTuiPlugin,
} = tuiExports
const { renderSubstrateSlotHarness } = await import("../src/tui/panel.tsx")
const { ActionsTab } = await import("../src/tui/actions-tab.tsx")
const { resolveSubstrateColors, sanitizeHumanText, selectRowIndex } = await import("../src/tui/status.tsx")

async function waitUntil(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 2000,
  label = "condition",
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error(`waitUntil timed out after ${timeoutMs}ms waiting for ${label}`)
}

const BANNED_HUMAN_STRINGS = [
  "PageRank",
  "GOD FILE",
  "GOD SYMBOL",
  "HIDDEN COUPLING",
  "AST estimate",
  "AST est.",
  "MUDBALL",
  "Mudball",
  "FRESH",
  "SLICE",
  "STALE",
  "interface ",
  "ses_",
] as const

const REQUIRED_TABS = ["1:Agents", "2:Timeline", "3:Actions", "4:Harnesses"] as const
const REQUIRED_SIDEBAR_ROWS = [
  "Lead & Harnesses:",
  "Current Goal:",
  "Attention Needed:",
  "Latest Outcome:",
] as const

function assertZeroLeakFrame(frame: string, opts: { readonly expectTabs?: boolean; readonly expectSidebar?: boolean } = {}): void {
  for (const banned of BANNED_HUMAN_STRINGS) {
    expect(frame.includes(banned)).toBe(false)
  }
  if (opts.expectTabs) {
    for (const tab of REQUIRED_TABS) {
      expect(frame).toContain(tab)
    }
  }
  if (opts.expectSidebar) {
    for (const row of REQUIRED_SIDEBAR_ROWS) {
      expect(frame).toContain(row)
    }
  }
}

function makeRichCockpitFixtures(): {
  readonly agents: AgentRunSummary[]
  readonly timeline: PlainTimelineEntry[]
  readonly actions: CockpitActionItem[]
  readonly harnesses: RegistryHarnessEntry[]
} {
  return {
    agents: [
      {
        id: "lead-opencode",
        sessionId: "ses_lead_01",
        name: "Lead",
        harness: "opencode",
        harnessLabel: "OpenCode",
        role: "Coordinator",
        status: "Working",
        currentTask: "Coordinating OAuth redirect fix across active harnesses",
        changedFilesSummary: "auth/session.ts (+2 files)",
        changedPaths: ["src/auth/session.ts", "src/auth/oauth-callback.ts", "src/tui/panel.tsx"],
        latestCheck: "Impacted tests queued after recent edit",
        verifiedOutcome: false,
        lastUpdated: "just now",
      },
      {
        id: "devin",
        sessionId: "ses_devin_02",
        name: "Devin",
        harness: "devin",
        harnessLabel: "Steward devin",
        role: "Auth Reviewer",
        status: "Working",
        currentTask: "Reviewing OAuth callback token refresh edge cases",
        changedFilesSummary: "auth/oauth-callback.ts",
        changedPaths: ["src/auth/oauth-callback.ts"],
        latestCheck: "Review in progress",
        verifiedOutcome: false,
        lastUpdated: "1m ago",
      },
      {
        id: "claude-acp",
        sessionId: "ses_claude_03",
        name: "Claude Code",
        harness: "claude-acp",
        harnessLabel: "ACP claude-acp",
        role: "PKCE Specialist",
        status: "Verified pass",
        currentTask: "Added PKCE state validation and unit tests",
        changedFilesSummary: "auth/pkce.ts (+1 file)",
        changedPaths: ["src/auth/pkce.ts", "test/auth-pkce.test.ts"],
        latestCheck: "Exit 0 · 6/6 PKCE unit tests passed",
        verifiedOutcome: true,
        claimedDone: true,
        lastCheckExitCode: 0,
        lastUpdated: "3m ago",
      },
      {
        id: "codex-acp",
        sessionId: "ses_codex_04",
        name: "Codex",
        harness: "codex-acp",
        harnessLabel: "ACP codex-acp",
        role: "Cookie Helper",
        status: "Claimed done — check failed (exit 1)",
        currentTask: "Updated session cookie expiry calculation",
        changedFilesSummary: "auth/cookies.ts",
        changedPaths: ["src/auth/cookies.ts"],
        latestCheck: "Exit 1 · test_cookie_expiry failed",
        verifiedOutcome: false,
        claimedDone: true,
        lastCheckExitCode: 1,
        lastUpdated: "5m ago",
      },
      {
        id: "cursor",
        sessionId: "ses_cursor_05",
        name: "Cursor",
        harness: "cursor",
        harnessLabel: "ACP cursor",
        role: "UI Helper",
        status: "Blocked",
        currentTask: "Update auth sign-in banner copy",
        changedFilesSummary: "0 files changed",
        changedPaths: [],
        latestCheck: "Sign-in required for Cursor ACP",
        verifiedOutcome: false,
        blocker: "Cursor ACP requires authentication before launching.",
        lastUpdated: "7m ago",
      },
    ],
    timeline: [
      { id: "tl-1", time: "14:02", kind: "goal", actor: "You", summary: "Fix session auth redirect loop and verify impacted tests" },
      { id: "tl-2", time: "14:04", kind: "delegation", actor: "Devin", summary: "Auditing auth/oauth-callback.ts for refresh races" },
      { id: "tl-3", time: "14:06", kind: "verified", actor: "Claude Code", summary: "Verified pass: PKCE unit tests (6/6 passed)", detail: "auth/pkce.ts (+1 file)" },
      { id: "tl-4", time: "14:08", kind: "warning", actor: "Codex", summary: "Claimed done on cookie expiry, but test_cookie_expiry failed (exit 1)" },
      { id: "tl-5", time: "14:10", kind: "handoff", actor: "Handoff", summary: "Prepared handoff summary for Claude Code (0 foreign IDs copied)" },
      { id: "tl-6", time: "14:12", kind: "user", actor: "You", summary: "Asked Devin to verify redirect state transitions" },
    ],
    actions: [
      {
        id: "act-perm-1",
        kind: "permission",
        title: "Antigravity requests permission to run integration tests",
        detail: "Command: bun test test/auth-redirect.test.ts",
        sessionId: "ses_agy_06",
        requestId: "perm_req_1",
        agentId: "devin",
        harness: "antigravity",
        resolved: false,
        primaryKey: "a",
        hint: "[a] Approve once  [A] Always  [d] Deny",
      },
      {
        id: "act-nudge-1",
        kind: "nudge",
        title: "Impacted auth tests need a fresh passing run",
        detail: "Unchecked edits in auth/session.ts",
        sessionId: "ses_lead_01",
        agentId: "lead-opencode",
        harness: "opencode",
        command: "printf 'ok-impacted-check'",
        resolved: false,
        primaryKey: "y",
        hint: "[y] Run impacted tests  [x] Cancel",
      },
    ],
    harnesses: [
      {
        id: "antigravity-acp",
        name: "Antigravity",
        registryVersion: "1.5.2",
        distributionKind: "binary",
        installCommand: "agy acp",
        expectedSha256: null,
        integrityVerdict: "local-override",
        authModes: ["agent"],
        protocolVersion: 1,
        protocolProbeLabel: "v1-verified",
        localCliPath: "/usr/local/bin/agy",
        localCliVersion: "1.5.23",
        hostOverrideNote: "Host CLI agy 1.5.23 overrides registry 1.5.2 binary",
        readiness: "Ready",
        quarantined: false,
        quarantineReason: null,
      },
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
        id: "cursor",
        name: "Cursor",
        registryVersion: "0.49.0",
        distributionKind: "npx",
        installCommand: "npx -y @cursor/acp",
        expectedSha256: null,
        integrityVerdict: "unpinned-upstream",
        authModes: ["oauth"],
        protocolVersion: 1,
        protocolProbeLabel: "v1-verified",
        localCliPath: null,
        localCliVersion: null,
        hostOverrideNote: null,
        readiness: "Auth required",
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
        protocolProbeLabel: "unprobed",
        localCliPath: null,
        localCliVersion: null,
        hostOverrideNote: null,
        readiness: "Quarantined",
        quarantined: true,
        quarantineReason: "Blocked in registry quarantine.json",
      },
      {
        id: "aider-acp",
        name: "Aider ACP",
        registryVersion: "0.82.0",
        distributionKind: "uvx",
        installCommand: "uvx aider-acp",
        expectedSha256: "b".repeat(64),
        integrityVerdict: "sha256-verified",
        authModes: ["api-key"],
        protocolVersion: 1,
        protocolProbeLabel: "v1-verified",
        localCliPath: null,
        localCliVersion: null,
        hostOverrideNote: null,
        readiness: "Not installed",
        quarantined: false,
        quarantineReason: null,
      },
    ],
  }
}

function dispatchKeymapLayerForTest(layer: KeymapLayer, event: KeyEvent): boolean {
  if (!(typeof layer.enabled === "function" ? layer.enabled() : (layer.enabled ?? true))) return false
  if (layer.target) {
    const target = layer.target()
    if (!target || !target.focused) return false
  }
  const stroke =
    event.shift && event.name.length === 1 && /^[a-z]$/.test(event.name)
      ? `shift+${event.name}`
      : (event.name || event.sequence)
  for (const cmd of layer.commands ?? []) {
    if (typeof cmd.bind !== "string") continue
    if (!(typeof cmd.enabled === "function" ? cmd.enabled() : (cmd.enabled ?? true)) || cmd.bind !== stroke) continue
    if (cmd.run(undefined, event) !== false) {
      event.preventDefault()
      return true
    }
  }
  return false
}

function attachHostKeymapForTest(
  renderer: { readonly keyInput: { on: (ev: string, cb: (evt: KeyEvent) => void) => void; off: (ev: string, cb: (evt: KeyEvent) => void) => void } },
  layers: ReadonlyArray<() => KeymapLayer>,
): () => void {
  const onKeypress = (event: KeyEvent) => {
    if (event.defaultPrevented) return
    for (let i = layers.length - 1; i >= 0; i -= 1) {
      const layer = layers[i]!()
      if (layer.mode === "global") continue
      if (dispatchKeymapLayerForTest(layer, event)) return
    }
  }
  renderer.keyInput.on("keypress", onKeypress)
  return () => renderer.keyInput.off("keypress", onKeypress)
}

const TEST_SESSION_ID = "ses_tui_rpc_root"

describe("VSC-R3: Portable RPC Contract, Native OpenTUI Solid Surface & CLI", () => {
  let tmpRoot: string
  let archiveDir: string
  let dbPath: string
  let db: Database

  beforeAll(() => {
    tmpRoot = join(tmpdir(), `hivemind-tui-rpc-${Date.now()}`)
    archiveDir = join(tmpRoot, ".session-archive")
    dbPath = join(archiveDir, "index.sqlite")
    mkdirSync(join(tmpRoot, "src"), { recursive: true })
    mkdirSync(join(archiveDir, "sessions", TEST_SESSION_ID), { recursive: true })

    const engineCode = [
      "export function executeEngineStep(step: number): string {",
      "  return `step:${step}`",
      "}",
      "",
      "export function verifyEngineReceipt(code: number): boolean {",
      "  return code === 0",
      "}",
      "",
    ].join("\n")

    const workerCode = [
      "import { executeEngineStep } from './engine.ts'",
      "",
      "export function runWorker(step: number): string {",
      "  return executeEngineStep(step)",
      "}",
      "",
    ].join("\n")

    writeFileSync(join(tmpRoot, "src/engine.ts"), engineCode, "utf8")
    writeFileSync(join(tmpRoot, "src/worker.ts"), workerCode, "utf8")

    db = new Database(dbPath)
    ensureContinuitySchema(db)
    ensureSemanticDigestSchema(db)
    ensureCodeGraphSchema(db)
    ensureCochangeSchema(db)

    indexCodebase(db, tmpRoot)
    computeCodebasePageRank(db)

    db.prepare(`
      INSERT INTO session (
        id, root_id, project_id, depth, lane_kind, lane_path, title,
        agent, harness, outcome, message_count, transcript_path, t_created, t_updated
      ) VALUES (?, ?, 'proj_tui', 0, 'root', '', 'TUI & RPC Verification Session', 'ultra', 'opencode', 'succeeded', 6, ?, 1000, 5000)
    `).run(
      TEST_SESSION_ID,
      TEST_SESSION_ID,
      `sessions/${TEST_SESSION_ID}/${TEST_SESSION_ID}.jsonl`,
    )

    writeFileSync(
      join(archiveDir, "sessions", TEST_SESSION_ID, `${TEST_SESSION_ID}.jsonl`),
      [
        JSON.stringify({ kind: "session", id: TEST_SESSION_ID }),
        JSON.stringify({
          id: "msg_1",
          kind: "user",
          t: 1001,
          raw_ref: { session_id: TEST_SESSION_ID, message_id: "msg_1", seq: 1 },
          text: "Build OpenTUI Solid panel and portable RPC contract for hivemind-substrate",
        }),
        JSON.stringify({
          id: "msg_2",
          kind: "user",
          t: 1002,
          raw_ref: { session_id: TEST_SESSION_ID, message_id: "msg_2", seq: 2 },
          text: "run bun test and verify the check gate to prove it works",
        }),
      ].join("\n"),
      "utf8",
    )

    materializeSemanticDigests(db, { archiveDir })

    const engineLines = engineCode.split("\n")
    const sliceSha = sha256Hex(engineLines.slice(0, 3).join("\n"))
    const workerSha = sha256Hex(workerCode)

    const insertFile = db.prepare(`
      INSERT OR REPLACE INTO file_read_ledger (
        session_id, path, normalized_path, line_range, start_line, end_line, total_lines, is_truncated,
        read_blob_sha, read_seq, disk_blob_sha, staleness_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    insertFile.run(
      TEST_SESSION_ID,
      "src/engine.ts",
      "src/engine.ts",
      "SLICE L1-L3 of 8 (truncated)",
      1,
      3,
      engineLines.length,
      1,
      sliceSha,
      1,
      sliceSha,
      "SLICE L1-L3 of 8 — FRESH SLICE",
    )
    insertFile.run(
      TEST_SESSION_ID,
      "src/worker.ts",
      "src/worker.ts",
      "all",
      1,
      workerCode.split("\n").length,
      workerCode.split("\n").length,
      0,
      workerSha,
      2,
      workerSha,
      "FRESH — DO NOT REREAD",
    )

    const skillSha = sha256Hex("skill:opentui")
    db.prepare(`
      INSERT OR REPLACE INTO skill_load_ledger (
        session_id, skill_name, blob_sha, blob_ref, load_seq, status
      ) VALUES (?, 'opentui', ?, ?, 1, 'ACTIVE — DO NOT RE-INVOKE')
    `).run(TEST_SESSION_ID, skillSha, shortBlobRef(skillSha))

    db.prepare(`
      INSERT OR REPLACE INTO provenance_chain (
        chain_id, root_session_id, finding_id, finding_summary, child_session_id,
        decision_pivot_seq, target_path, read_or_review_blob_sha, repair_blob_sha,
        verification_command, verification_exit_code, verification_blob_ref,
        disk_blob_sha, staleness_status, updated_at
      ) VALUES (
        'chain_tui_1', ?, 'F-TUI-RPC-01', 'Verify RPC snapshot and OpenTUI panel rendering',
        null, 1, 'src/worker.ts', ?, ?, 'bun test test/tui-rpc.test.ts', 0, ?, ?, 'VERIFIED_FRESH', '2026-10-18T00:00:00Z'
      )
    `).run(TEST_SESSION_ID, workerSha, workerSha, shortBlobRef(workerSha), workerSha)

    db.prepare(`
      INSERT OR REPLACE INTO git_cochange (
        file_a, file_b, co_commits, commits_a, commits_b,
        prob_a_given_b, prob_b_given_a, jaccard, has_static_edge, recent_subjects_json
      ) VALUES (
        'src/engine.ts', 'src/worker.ts', 4, 5, 4, 0.8, 1.0, 0.8, 0, '["couple engine and worker"]'
      )
    `).run()
  })

  afterAll(() => {
    db?.close()
    if (tmpRoot) rmSync(tmpRoot, { recursive: true, force: true })
  })

  test("1. src/rpc.ts defines a zero-dependency StandardSchemaV1 portable RPC contract", () => {
    const rpcSource = readFileSync(
      join(import.meta.dir, "../src/rpc.ts"),
      "utf8",
    )
    const runtimeImports = rpcSource
      .split("\n")
      .filter((line) => line.startsWith("import ") && !line.startsWith("import type "))
    expect(runtimeImports).toEqual([])

    expect(SUBSTRATE_RPC_ID).toBe("hivemind-substrate")
    expect(substrateRpcContract.id).toBe("hivemind-substrate")

    const snapIn = substrateRpcContract.method.snapshot.input["~standard"].validate({
      sessionID: TEST_SESSION_ID,
    })
    expect("value" in snapIn && snapIn.value.sessionID).toBe(TEST_SESSION_ID)

    const actIn = substrateRpcContract.method.action.input["~standard"].validate({
      action: "repomap",
      maxTokens: 800,
    })
    expect("value" in actIn && actIn.value.action).toBe("repomap")

    const evtVal = substrateRpcContract.event[SUBSTRATE_UPDATED_EVENT]["~standard"].validate({
      sessionID: TEST_SESSION_ID,
      action: "sync",
      updatedAt: "2026-10-18T00:00:00Z",
    })
    expect("value" in evtVal && evtVal.value.action).toBe("sync")
  })

  test("2. CTL1-02: 4-tab Human Coordination Cockpit, 4-row sidebar, <= 65-char pill render zero-leak at 100x32 and 120x36 under nativeSceneVerify: true", async () => {
    expect(tuiPlugin.id).toBe(SUBSTRATE_RPC_ID)
    expect(tuiPlugin.setup).toBe(setupTuiPlugin)
    expect(typeof (tuiExports as any).CockpitView).toBe("function")
    expect(typeof (tuiExports as any).createCockpitKeymapLayer).toBe("function")

    const fixtures = makeRichCockpitFixtures()
    const baseState = createCockpitState({
      leadHarness: "OpenCode",
      currentGoal: "Fix OAuth redirect loop and verify auth checks",
      checksFresh: true,
      lastReceipt: {
        receiptUri: "hm://verification-receipt/ses_claude_03/rcpt01",
        sessionId: "ses_claude_03",
        command: "bun test test/auth-pkce.test.ts",
        cwd: tmpRoot,
        exitCode: 0,
        outcome: "pass",
        checksFresh: true,
        gitHeadSha: "abc1234",
        worktreeTreeSha: "def5678",
        testFilesSha256: {},
        stdoutExcerpt: "6 pass, 0 fail",
        stderrExcerpt: "",
        durationMs: 32,
        executedAt: "2026-12-04T05:00:00.000Z",
      },
      agents: fixtures.agents,
      timeline: fixtures.timeline,
      actions: fixtures.actions,
      harnesses: fixtures.harnesses,
    })

    const CockpitView = (tuiExports as any).CockpitView as (props: any) => JSX.Element
    const SubstrateSidebarSection = tuiExports.SubstrateSidebarSection as (props: any) => JSX.Element
    const SubstrateStatusPill = tuiExports.SubstrateStatusPill as (props: any) => JSX.Element

    for (const vp of [
      { width: 100, height: 32 },
      { width: 120, height: 36 },
    ] as const) {
      const [state, setState] = createSignal(baseState)
      const snapshot = () => buildCockpitSnapshot(state())
      const screen = await testRender(
        () =>
          CockpitView({
            state,
            snapshot,
            loading: () => false,
            error: () => null,
            onDispatch: (evt: any) => setState((prev) => reduceCockpitState(prev, evt)),
          }),
        { width: vp.width, height: vp.height, nativeSceneVerify: true },
      )
      try {
        // Tab 1: Agents — honest outcome separation & plain-English task + changed-files summary
        await screen.renderOnce()
        const frame1 = screen.captureCharFrame()
        assertZeroLeakFrame(frame1, { expectTabs: true, expectSidebar: true })
        expect(frame1).toContain("Verified pass")
        expect(frame1).toContain("Claimed done — check failed (exit 1)")
        expect(frame1).toContain("Blocked")
        expect(frame1).toContain("auth/session.ts (+2 files)")

        // Tab 2: Timeline — goal | delegation | verified | warning | handoff | user
        setState((prev) => reduceCockpitState(prev, { type: "select_tab", tab: "timeline" }))
        await screen.renderOnce()
        const frame2 = screen.captureCharFrame()
        assertZeroLeakFrame(frame2, { expectTabs: true, expectSidebar: true })
        expect(frame2).toContain("[GOAL]")
        expect(frame2).toContain("[WORK]")
        expect(frame2).toContain("[PASS]")
        expect(frame2).toContain("[WARN]")
        expect(frame2).toContain("[HANDOFF]")
        expect(frame2).toContain("[YOU]")

        // Tab 3: Actions — pending permissions & workflow test nudges
        setState((prev) => reduceCockpitState(prev, { type: "select_tab", tab: "actions" }))
        await screen.renderOnce()
        const frame3 = screen.captureCharFrame()
        assertZeroLeakFrame(frame3, { expectTabs: true, expectSidebar: true })
        expect(frame3).toContain("[APPROVAL]")
        expect(frame3).toContain("[NUDGE]")
        expect(frame3).toContain("Approve once")
        expect(frame3).toContain("Run impacted tests")

        // Tab 4: Harnesses — readiness states, v1-verified badge, host override, 3-state integrity verdict
        setState((prev) => reduceCockpitState(prev, { type: "select_tab", tab: "harnesses" }))
        await screen.renderOnce()
        const frame4 = screen.captureCharFrame()
        assertZeroLeakFrame(frame4, { expectTabs: true, expectSidebar: true })
        expect(frame4).toContain("v1-verified")
        expect(frame4).toContain("Ready")
        expect(frame4).toContain("Auth required")
        expect(frame4).toContain("Quarantined")
        expect(frame4).toContain("Not installed")
        expect(frame4).toContain("local-override")
        expect(frame4).toContain("sha256-verified")
        expect(frame4).toContain("unpinned-upstream")
        expect(frame4).toContain("Host CLI agy 1.5.23 overrides registry 1.5.2 binary")

        // Inspect overlay + Handoff overlay zero-leak check
        setState((prev) => reduceCockpitState(prev, { type: "select_tab", tab: "agents" }))
        setState((prev) => reduceCockpitState(prev, { type: "open_inspect", agentId: "codex-acp" }))
        await screen.renderOnce()
        assertZeroLeakFrame(screen.captureCharFrame(), { expectTabs: true, expectSidebar: true })
        setState((prev) => reduceCockpitState(prev, { type: "close_inspect" }))
        setState((prev) => reduceCockpitState(prev, { type: "open_handoff", targetHarnessId: "claude-acp" }))
        await screen.renderOnce()
        const handoffFrame = screen.captureCharFrame()
        assertZeroLeakFrame(handoffFrame, { expectTabs: true, expectSidebar: true })
        expect(handoffFrame).toContain("Foreign session IDs copied: 0")
      } finally {
        await screen.dispose()
      }

      // Standalone sidebar + <= 65-char footer pill slot check
      const snap = buildCockpitSnapshot(baseState)
      expect(snap.footerPillText.length).toBeLessThanOrEqual(MAX_FOOTER_PILL_CHARS)
      const slotScreen = await testRender(
        () =>
          renderSubstrateSlotHarness({
            statusRender: () => SubstrateStatusPill({ snapshot: () => snap }),
            sidebarRender: () => SubstrateSidebarSection({ snapshot: () => snap }),
            panelRender: () => null as any,
          }),
        { width: vp.width, height: vp.height, nativeSceneVerify: true },
      )
      try {
        await slotScreen.renderOnce()
        const slotFrame = slotScreen.captureCharFrame()
        assertZeroLeakFrame(slotFrame, { expectSidebar: true })
        const pillLine = slotFrame
          .split("\n")
          .map((l) => l.trim())
          .find((l) => l.includes("Hivemind"))
        expect(pillLine).toBeDefined()
        expect(pillLine!.length).toBeLessThanOrEqual(MAX_FOOTER_PILL_CHARS)
      } finally {
        await slotScreen.dispose()
      }
    }
  })

  test("2b. CTL1-02: focus-scoped KeymapLayer binds 1-4, j/k, return, a/shift+a/d, y, h, p, /, x strictly when focused and yields to OpenCode composer when unfocused", async () => {
    const createCockpitKeymapLayer = (tuiExports as any).createCockpitKeymapLayer as (opts: any) => KeymapLayer
    expect(typeof createCockpitKeymapLayer).toBe("function")

    const [activeRoute, setActiveRoute] = createSignal<Route>({
      type: "plugin",
      id: SUBSTRATE_RPC_ID,
      name: "substrate",
    })
    const [promptActive, setPromptActive] = createSignal(false)
    const [composerText, setComposerText] = createSignal("")
    const triggered: string[] = []
    let cockpitBox: RenderableType | null = null
    let composerBox: RenderableType | null = null

    const layer = createCockpitKeymapLayer({
      enabled: () => {
        const r = activeRoute()
        return r.type === "plugin" && r.name === "substrate"
      },
      target: () => cockpitBox,
      promptActive,
      handlers: {
        onSelectTab: (tab: string) => triggered.push(`tab:${tab}`),
        onMoveCursor: (delta: number) => triggered.push(`move:${delta}`),
        onConfirmOrInspect: () => triggered.push("confirm"),
        onPermissionDecision: (d: string) => triggered.push(`perm:${d}`),
        onRunTests: () => triggered.push("tests"),
        onHandoff: () => triggered.push("handoff"),
        onOpenPrompt: () => triggered.push("prompt"),
        onPauseOrCancel: () => triggered.push("pause"),
      },
    })

    expect(layer.mode).toBe("base")
    const binds = new Set((layer.commands ?? []).map((c) => c.bind))
    for (const key of ["1", "2", "3", "4", "j", "k", "return", "a", "shift+a", "d", "y", "h", "p", "/", "x"]) {
      expect(binds.has(key)).toBe(true)
    }

    const screen = await testRender(
      () => {
        const root = createElement("box")
        setProp(root, "flexDirection", "column")
        cockpitBox = createElement("box") as RenderableType
        setProp(cockpitBox, "focusable", true)
        setProp(cockpitBox, "height", 4)
        composerBox = createElement("box") as RenderableType
        setProp(composerBox, "focusable", true)
        setProp(composerBox, "height", 4)
        const label = createElement("text")
        insert(label, () => `Composer: ${composerText()}`)
        insert(composerBox, label)
        useKeyboard((evt) => {
          if (dispatchKeymapLayerForTest(layer, evt)) return
          if (composerBox?.focused && evt.sequence.length === 1) {
            setComposerText((prev) => prev + evt.sequence)
          }
        })
        insert(root, [cockpitBox, composerBox])
        return root as unknown as JSX.Element
      },
      { width: 100, height: 32, nativeSceneVerify: true },
    )

    try {
      await screen.renderOnce()
      const mountedCockpit = cockpitBox as unknown as RenderableType | null
      const mountedComposer = composerBox as unknown as RenderableType | null
      expect(mountedCockpit instanceof Renderable).toBe(true)
      mountedCockpit!.focus()

      for (const key of ["1", "2", "3", "4", "j", "k", "a", "A", "d", "y", "h", "p", "/", "x"]) {
        screen.mockInput.pressKey(key)
      }
      if (typeof (screen.mockInput as any).pressEnter === "function") {
        await (screen.mockInput as any).pressEnter()
      } else {
        screen.mockInput.pressKey("\r")
      }
      await screen.renderOnce()
      expect(triggered).toEqual([
        "tab:agents",
        "tab:timeline",
        "tab:actions",
        "tab:harnesses",
        "move:1",
        "move:-1",
        "perm:allow_once",
        "perm:allow_always",
        "perm:deny",
        "tests",
        "handoff",
        "prompt",
        "prompt",
        "pause",
        "confirm",
      ])
      expect(composerText()).toBe("")

      // When focus shifts to OpenCode composer on substrate route, KeymapLayer.target yields!
      triggered.length = 0
      mountedComposer!.focus()
      for (const key of ["1", "2", "3", "4", "j", "k", "a", "A", "d", "y", "h", "p", "/", "x"]) {
        screen.mockInput.pressKey(key)
      }
      await screen.renderOnce()
      expect(triggered).toEqual([])
      expect(composerText()).toBe("1234jkaAdyhp/x")

      // When route is session (unfocused from substrate), even if cockpitBox had focus, enabled() yields!
      triggered.length = 0
      setComposerText("")
      setActiveRoute({ type: "session", sessionID: "ses_other" })
      mountedComposer!.focus()
      screen.mockInput.pressKey("a")
      await screen.renderOnce()
      expect(triggered).toEqual([])
      expect(composerText()).toBe("a")

      // When prompt bar is open, KeymapLayer yields printable shortcuts so user can type freely
      triggered.length = 0
      setActiveRoute({ type: "plugin", id: SUBSTRATE_RPC_ID, name: "substrate" })
      mountedCockpit!.focus()
      setPromptActive(true)
      screen.mockInput.pressKey("a")
      await screen.renderOnce()
      expect(triggered).toEqual([])
    } finally {
      await screen.dispose()
    }
  })

  test("2c. CTL1-02: tui.tsx hydrates live permissions, dispatches permission.reply (a/A/d), runs async impacted tests [y] cancellable via [x], and enforces zero leaks", async () => {
    const registeredSlots = new Map<string, (input: any) => any>()
    const permissionReplies: Array<{ sessionID: string; requestID: string; decision: string }> = []
    const sessionPrompts: Array<{ sessionID: string; text: string; delivery?: string }> = []
    const sessionInterrupts: Array<{ sessionID: string }> = []
    const keymapLayers: Array<() => KeymapLayer> = []
    const fixtures = makeRichCockpitFixtures()
    const baseState = createCockpitState({
      leadHarness: "OpenCode",
      currentGoal: "Coordinate live permissions and async checks",
      agents: fixtures.agents,
      timeline: fixtures.timeline,
      actions: [
        {
          id: "act-nudge-slow",
          kind: "nudge",
          title: "Run impacted auth suite asynchronously",
          detail: "auth/session.ts changed after last check",
          sessionId: TEST_SESSION_ID,
          agentId: "lead-opencode",
          harness: "opencode",
          command: "bun -e 'console.log(\"pass-from-y\"); process.exit(0)'",
          worktreeRoot: tmpRoot,
          resolved: false,
          primaryKey: "y",
          hint: "[y] Run impacted tests  [x] Cancel",
        },
      ],
      harnesses: fixtures.harnesses,
    })

    const fakeContext = {
      location: { directory: tmpRoot, worktree: tmpRoot },
      ui: {
        panel: { current: undefined, open(_name?: string) {}, close() {} },
        toast: { show(_opts: any) {} },
        slot(def: { append?: string; replace?: string; render: (input: any) => any }) {
          registeredSlots.set(def.append ?? def.replace ?? "unknown", def.render)
          return () => {
            registeredSlots.delete(def.append ?? def.replace ?? "unknown")
          }
        },
      },
      keymap: {
        layer(cb: () => KeymapLayer) {
          keymapLayers.push(cb)
        },
      },
      data: {
        on(_type: string, _handler: (evt: any) => void) {
          return () => {}
        },
        session: {
          permission: {
            list(_sessionID: string) {
              return [
                {
                  id: "perm_live_1",
                  sessionID: TEST_SESSION_ID,
                  action: "bash",
                  resources: ["bun test test/auth.test.ts"],
                  message: "Run workspace auth test suite",
                },
              ]
            },
            invalidate(_sessionID: string) {},
            async sync(_sessionID: string) {},
          },
        },
      },
      client: {
        permission: {
          async reply(input: { sessionID: string; requestID: string; decision: string }) {
            permissionReplies.push(input)
          },
        },
        session: {
          async prompt(input: { sessionID: string; text: string }) {
            sessionPrompts.push(input)
            return { id: "msg_steer_1", delivery: "steer" }
          },
          async interrupt(input: { sessionID: string }) {
            sessionInterrupts.push(input)
            return { interrupted: true }
          },
        },
        rpc(def: any) {
          if (def?.id === COCKPIT_RPC_ID) {
            return {
              [COCKPIT_RPC.snapshot]: async (): Promise<CockpitSnapshot> => buildCockpitSnapshot(baseState),
              events: { on: () => () => {} },
            }
          }
          return {
            async snapshot(input: any): Promise<any> {
              return buildSubstrateSnapshot(db, {
                projectRoot: tmpRoot,
                archiveDir,
                indexDbPath: dbPath,
                sessionID: input?.sessionID ?? TEST_SESSION_ID,
              })
            },
            async action(input: any): Promise<any> {
              return executeSubstrateAction(db, input, {
                projectRoot: tmpRoot,
                archiveDir,
                indexDbPath: dbPath,
                sessionID: TEST_SESSION_ID,
              })
            },
            on: () => () => {},
          }
        },
      },
    }

    const cleanup = await setupTuiPlugin(fakeContext as any)

    expect(typeof registeredSlots.get("session.panel")).toBe("function")
    expect(typeof registeredSlots.get("sidebar.content")).toBe("function")
    expect(typeof registeredSlots.get("prompt.footer.status")).toBe("function")
    expect(keymapLayers.length).toBeGreaterThanOrEqual(1)

    const screen = await testRender(
      () =>
        renderSubstrateSlotHarness({
          statusRender: () => registeredSlots.get("prompt.footer.status")!({}),
          sidebarRender: () => registeredSlots.get("sidebar.content")!({ sessionID: TEST_SESSION_ID }),
          panelRender: () =>
            registeredSlots.get("session.panel")!({
              name: SUBSTRATE_PANEL_SLOT_ID,
              sessionID: TEST_SESSION_ID,
              focused: true,
            }),
        }),
      { width: 100, height: 32, nativeSceneVerify: true },
    )
    const detachKeymap = attachHostKeymapForTest(screen.renderer, keymapLayers)

    try {
      await screen.renderOnce()
      const frame1 = screen.captureCharFrame()
      assertZeroLeakFrame(frame1, { expectTabs: true, expectSidebar: true })

      // Switch to 3:Actions and approve live permission via 'a'
      screen.mockInput.pressKey("3")
      await screen.renderOnce()
      const frameActions = screen.captureCharFrame()
      assertZeroLeakFrame(frameActions, { expectTabs: true, expectSidebar: true })
      expect(frameActions).toContain("Run workspace auth test suite")

      screen.mockInput.pressKey("a")
      await waitUntil(() => permissionReplies.length === 1, 2000, "permission reply")
      await screen.renderOnce()
      expect(permissionReplies).toEqual([
        { sessionID: TEST_SESSION_ID, requestID: "perm_live_1", decision: "once" },
      ])

      // Trigger async impacted tests via 'y' and verify receipt passes without blocking TUI
      screen.mockInput.pressKey("y")
      await waitUntil(async () => {
        await screen.renderOnce()
        return screen.captureCharFrame().includes("Checks passing")
      }, 3000, "Checks passing receipt")
      const frameAfterTests = screen.captureCharFrame()
      assertZeroLeakFrame(frameAfterTests, { expectTabs: true, expectSidebar: true })
      expect(frameAfterTests).toContain("Checks passing")

      // Interactive NL prompt bar: press 'p', type plain English directive, submit -> dispatches session.prompt
      screen.mockInput.pressKey("p")
      await screen.renderOnce()
      expect(screen.captureCharFrame()).toContain("Prompt>")
      for (const ch of "Ask Devin to review the auth diff and run impacted tests") {
        screen.mockInput.pressKey(ch)
      }
      await screen.mockInput.pressEnter()
      await waitUntil(() => sessionPrompts.length === 1, 2000, "steer prompt dispatch")
      await screen.renderOnce()
      expect(sessionPrompts).toEqual([
        {
          sessionID: "ses_devin_02",
          text: "Ask Devin to review the auth diff and run impacted tests",
          delivery: "steer",
        },
      ])

      // Ambiguous input via '/' renders clarification suggestion without silent dispatch
      const promptCountBeforeClarify = sessionPrompts.length
      screen.mockInput.pressKey("/")
      await screen.renderOnce()
      for (const ch of "do the thing") screen.mockInput.pressKey(ch)
      await screen.mockInput.pressEnter()
      await waitUntil(async () => {
        await screen.renderOnce()
        return screen.captureCharFrame().includes("Need a clearer target")
      }, 2000, "clarification hint")
      expect(sessionPrompts.length).toBe(promptCountBeforeClarify)
      const clarifyFrame = screen.captureCharFrame()
      expect(clarifyFrame).toContain("Need a clearer target")
      expect(clarifyFrame).toContain("Try:")
    } finally {
      detachKeymap()
      await screen.dispose()
      cleanup()
    }
  })

  test("2d. CTL1-02: async [y] test run cancels cleanly via [x], renders non-zero failure excerpt, handles A/d permission decisions, and builds all dist/src/tui + dist/src/control files", async () => {
    const registeredSlots = new Map<string, (input: any) => any>()
    const permissionReplies: Array<{ sessionID: string; requestID: string; decision: string }> = []
    const createdSessions: Array<{ location?: unknown; title?: string }> = []
    const handoffPrompts: Array<{ sessionID: string; text: string }> = []
    const toasts: Array<{ message: string; variant?: string }> = []
    const keymapLayers: Array<() => KeymapLayer> = []
    const fixtures = makeRichCockpitFixtures()
    const slowState = createCockpitState({
      leadHarness: "OpenCode",
      currentGoal: "Verify cancellation and failing test output rendering",
      agents: fixtures.agents,
      timeline: fixtures.timeline,
      actions: [
        {
          id: "perm:always_1",
          kind: "permission",
          title: "Approve always permission",
          detail: "bash: bun test",
          sessionId: TEST_SESSION_ID,
          requestId: "req_always_1",
          resolved: false,
          primaryKey: "a",
          hint: "[a] Approve once  [A] Always  [d] Deny",
        },
        {
          id: "perm:deny_2",
          kind: "permission",
          title: "Deny dangerous command",
          detail: "bash: rm -rf tmp",
          sessionId: TEST_SESSION_ID,
          requestId: "req_deny_2",
          resolved: false,
          primaryKey: "a",
          hint: "[a] Approve once  [A] Always  [d] Deny",
        },
        {
          id: "nudge:slow",
          kind: "nudge",
          title: "Run slow check (cancellable via x)",
          detail: "auth/session.ts changed",
          sessionId: TEST_SESSION_ID,
          command: "sleep 10",
          worktreeRoot: tmpRoot,
          resolved: false,
          primaryKey: "y",
          hint: "[y] Run impacted tests  [x] Cancel",
        },
        {
          id: "nudge:fail",
          kind: "nudge",
          title: "Run failing auth check",
          detail: "auth/cookies.ts changed",
          sessionId: TEST_SESSION_ID,
          command: "bun -e 'console.error(\"cookie expiry assertion failed\"); process.exit(1)'",
          worktreeRoot: tmpRoot,
          resolved: false,
          primaryKey: "y",
          hint: "[y] Run impacted tests  [x] Cancel",
        },
      ],
      harnesses: fixtures.harnesses,
    })

    const fakeContext = {
      location: { directory: tmpRoot, worktree: tmpRoot },
      ui: {
        panel: { current: undefined, open() {}, close() {} },
        toast: { show(opts: any) { toasts.push(opts) } },
        slot(def: { append?: string; replace?: string; render: (input: any) => any }) {
          registeredSlots.set(def.append ?? def.replace ?? "unknown", def.render)
          return () => registeredSlots.delete(def.append ?? def.replace ?? "unknown")
        },
      },
      keymap: { layer: (cb: () => KeymapLayer) => keymapLayers.push(cb) },
      data: { on: () => () => {} },
      client: {
        permission: {
          async reply(input: { sessionID: string; requestID: string; decision: string }) {
            permissionReplies.push(input)
          },
        },
        session: {
          async create(input: { location?: unknown; title?: string }) {
            createdSessions.push(input)
            return { id: "ses_fresh_handoff_99" }
          },
          async prompt(input: { sessionID: string; text: string }) {
            handoffPrompts.push(input)
            return { id: "msg_handoff_1", delivery: "steer" }
          },
          async interrupt() {
            return { interrupted: true }
          },
        },
        rpc(def: any) {
          if (def?.id === COCKPIT_RPC_ID) {
            return {
              [COCKPIT_RPC.snapshot]: async (): Promise<CockpitSnapshot> => buildCockpitSnapshot(slowState),
              events: { on: () => () => {} },
            }
          }
          return { snapshot: async () => buildCockpitSnapshot(slowState), on: () => () => {} }
        },
      },
    }

    const cleanup = await setupTuiPlugin(fakeContext as any)
    const screen = await testRender(
      () =>
        registeredSlots.get("session.panel")!({
          name: SUBSTRATE_PANEL_SLOT_ID,
          sessionID: TEST_SESSION_ID,
          focused: true,
        }),
      { width: 100, height: 32, nativeSceneVerify: true },
    )
    const detachKeymap = attachHostKeymapForTest(screen.renderer, keymapLayers)

    try {
      await screen.renderOnce()
      screen.mockInput.pressKey("3")
      await screen.renderOnce()

      // 'A' (shift+a) -> allow_always; 'd' -> deny
      screen.mockInput.pressKey("A")
      await waitUntil(() => permissionReplies.length === 1, 2000, "allow_always reply")
      screen.mockInput.pressKey("d")
      await waitUntil(() => permissionReplies.length === 2, 2000, "deny reply")
      expect(permissionReplies).toEqual([
        { sessionID: TEST_SESSION_ID, requestID: "req_always_1", decision: "always" },
        { sessionID: TEST_SESSION_ID, requestID: "req_deny_2", decision: "reject" },
      ])

      // Start slow check via 'y' and immediately cancel via 'x'
      screen.mockInput.pressKey("y")
      await waitUntil(async () => {
        await screen.renderOnce()
        return screen.captureCharFrame().includes("Running checks")
      }, 2000, "Running checks indicator")
      expect(screen.captureCharFrame()).toContain("Running checks")

      screen.mockInput.pressKey("x")
      await waitUntil(async () => {
        await screen.renderOnce()
        return screen.captureCharFrame().includes("Check cancelled")
      }, 3000, "Check cancelled receipt")
      const cancelledFrame = screen.captureCharFrame()
      assertZeroLeakFrame(cancelledFrame, { expectTabs: true })
      expect(cancelledFrame).toContain("Check cancelled")

      // Move to second failing nudge and run via 'y' -> renders Check failed (exit 1) + stderr excerpt
      screen.mockInput.pressKey("j")
      await screen.renderOnce()
      screen.mockInput.pressKey("y")
      await waitUntil(async () => {
        await screen.renderOnce()
        const frame = screen.captureCharFrame()
        return frame.includes("Check failed (exit 1)") && frame.includes("cookie expiry assertion failed")
      }, 3000, "Check failed receipt")
      const failedFrame = screen.captureCharFrame()
      assertZeroLeakFrame(failedFrame, { expectTabs: true })
      expect(failedFrame).toContain("Check failed (exit 1)")
      expect(failedFrame).toContain("cookie expiry assertion failed")

      // Stage handoff via 'h' and confirm via Enter -> creates fresh native trajectory session
      screen.mockInput.pressKey("h")
      await screen.renderOnce()
      const handoffPreview = screen.captureCharFrame()
      assertZeroLeakFrame(handoffPreview, { expectTabs: true })
      expect(handoffPreview).toContain("Foreign session IDs copied: 0")
      await screen.mockInput.pressEnter()
      await waitUntil(() => createdSessions.length === 1 && handoffPrompts.length === 1, 2000, "handoff session creation")
      expect(createdSessions.length).toBe(1)
      expect(handoffPrompts.length).toBe(1)
      expect(handoffPrompts[0]!.sessionID).toBe("ses_fresh_handoff_99")
    } finally {
      detachKeymap()
      await screen.dispose()
      cleanup()
    }

    // Verify dist build copies every new src/tui/*.tsx and src/control/*.ts module cleanly
    const repoRoot = resolve(import.meta.dir, "..")
    const buildProc = Bun.spawnSync(["bun", "run", "build"], { cwd: repoRoot, stdout: "pipe", stderr: "pipe" })
    expect(buildProc.exitCode).toBe(0)
    for (const rel of [
      "dist/session-archive.ts",
      "dist/tui.tsx",
      "dist/src/rpc.ts",
      "dist/src/tui/cockpit-view.tsx",
      "dist/src/tui/agents-tab.tsx",
      "dist/src/tui/timeline-tab.tsx",
      "dist/src/tui/actions-tab.tsx",
      "dist/src/tui/harnesses-tab.tsx",
      "dist/src/tui/host-bridge.tsx",
      "dist/src/tui/sidebar.tsx",
      "dist/src/tui/status.tsx",
      "dist/src/tui/commands.tsx",
      "dist/src/tui/view.tsx",
      "dist/src/tui/panel.tsx",
      "dist/src/control/cockpit-state.ts",
      "dist/src/control/intent-router.ts",
      "dist/src/control/action-dispatch.ts",
    ]) {
      expect(existsSync(join(repoRoot, rel))).toBe(true)
    }
    expect(cockpitRpcContract.id).toBe(COCKPIT_RPC_ID)
  })

  test("2e. CTL1-02 remediation [BLOCKING #1]: sibling focused dialog/composer receives all keys ('ahpx1234') with ZERO CockpitView interception and rootBox auto-focuses on mount", async () => {
    const fixtures = makeRichCockpitFixtures()
    const baseState = createCockpitState({
      leadHarness: "OpenCode",
      currentGoal: "Protect focused dialogs from key stealing",
      agents: fixtures.agents,
      timeline: fixtures.timeline,
      actions: fixtures.actions,
      harnesses: fixtures.harnesses,
    })

    // Case 1: Standalone CockpitView alongside a sibling focused dialog
    {
      const [state, setState] = createSignal(baseState)
      const [dialogText, setDialogText] = createSignal("")
      let permissionCalls = 0
      let pauseCalls = 0
      let dialogBox: RenderableType | null = null

      const screen = await testRender(
        () => {
          const container = createElement("box")
          setProp(container, "flexDirection", "column")
          setProp(container, "width", "100%")
          setProp(container, "height", "100%")
          const viewEl = tuiExports.CockpitView({
            state,
            snapshot: () => buildCockpitSnapshot(state()),
            onDispatch: (evt) => setState((prev) => reduceCockpitState(prev, evt)),
            onPermissionDecision: () => { permissionCalls += 1 },
            onPauseOrCancel: () => { pauseCalls += 1 },
          })
          dialogBox = createElement("box") as RenderableType
          setProp(dialogBox, "focusable", true)
          setProp(dialogBox, "height", 2)
          const label = createElement("text")
          insert(label, () => `Dialog: ${dialogText()}`)
          insert(dialogBox, label)
          useKeyboard((evt) => {
            if (!evt.defaultPrevented && dialogBox?.focused && evt.sequence.length === 1) {
              setDialogText((prev) => prev + evt.sequence)
            }
          })
          insert(container, [viewEl, dialogBox])
          return container as unknown as JSX.Element
        },
        { width: 100, height: 32, nativeSceneVerify: true },
      )

      try {
        await screen.renderOnce()
        expect(screen.renderer.currentFocusedRenderable).not.toBeNull()
        ;(dialogBox as unknown as RenderableType).focus()
        for (const ch of "ahpx1234") {
          screen.mockInput.pressKey(ch)
        }
        await screen.renderOnce()
        expect(permissionCalls).toBe(0)
        expect(pauseCalls).toBe(0)
        expect(state().handoffDraft).toBeNull()
        expect(state().promptMode).toBe(false)
        expect(state().activeTab).toBe("agents")
        expect(dialogText()).toBe("ahpx1234")
      } finally {
        await screen.dispose()
      }
    }

    // Case 2: CockpitView with host KeymapLayer auto-focuses rootBox on mount and yields cleanly when dialog takes focus
    {
      const [state, setState] = createSignal(baseState)
      const [dialogText, setDialogText] = createSignal("")
      const layers: Array<() => KeymapLayer> = []
      let permissionCalls = 0
      let pauseCalls = 0
      let dialogBox: RenderableType | null = null

      const hostCtx = {
        keymap: {
          layer(factory: () => KeymapLayer) {
            layers.push(factory)
          },
        },
      }

      const screen = await testRender(
        () => {
          const container = createElement("box")
          setProp(container, "flexDirection", "column")
          setProp(container, "width", "100%")
          setProp(container, "height", "100%")
          const viewEl = tuiExports.CockpitView({
            context: hostCtx as any,
            state,
            snapshot: () => buildCockpitSnapshot(state()),
            onDispatch: (evt) => setState((prev) => reduceCockpitState(prev, evt)),
            onPermissionDecision: () => { permissionCalls += 1 },
            onPauseOrCancel: () => { pauseCalls += 1 },
          })
          dialogBox = createElement("box") as RenderableType
          setProp(dialogBox, "focusable", true)
          setProp(dialogBox, "height", 2)
          const label = createElement("text")
          insert(label, () => `Dialog: ${dialogText()}`)
          insert(dialogBox, label)
          useKeyboard((evt) => {
            if (!evt.defaultPrevented && dialogBox?.focused && evt.sequence.length === 1) {
              setDialogText((prev) => prev + evt.sequence)
            }
          })
          insert(container, [viewEl, dialogBox])
          return container as unknown as JSX.Element
        },
        { width: 100, height: 32, nativeSceneVerify: true },
      )

      const detachKeymap = attachHostKeymapForTest(screen.renderer, layers)
      try {
        await screen.renderOnce()
        // Auto-focused rootBox works immediately via KeymapLayer target!
        screen.mockInput.pressKey("3")
        await screen.renderOnce()
        expect(state().activeTab).toBe("actions")

        // Moving focus to sibling dialog yields 100% of keystrokes to the dialog
        ;(dialogBox as unknown as RenderableType).focus()
        for (const ch of "ahpx1234") {
          screen.mockInput.pressKey(ch)
        }
        await screen.renderOnce()
        expect(permissionCalls).toBe(0)
        expect(pauseCalls).toBe(0)
        expect(state().handoffDraft).toBeNull()
        expect(state().promptMode).toBe(false)
        expect(state().activeTab).toBe("actions")
        expect(dialogText()).toBe("ahpx1234")
      } finally {
        detachKeymap()
        await screen.dispose()
      }
    }
  })

  test("2f. CTL1-02 remediation [MAJOR #2]: overlay-aware KeymapLayer routes y/n in HandoffPreviewOverlay, suppresses background keys a/1-4, SubstratePanel Enter triggers 3:Actions, and ActionsTab windows around selected index", async () => {
    const fixtures = makeRichCockpitFixtures()
    const baseState = createCockpitState({
      leadHarness: "OpenCode",
      currentGoal: "Overlay keymap parity and actions windowing",
      agents: fixtures.agents,
      timeline: fixtures.timeline,
      actions: fixtures.actions,
      harnesses: fixtures.harnesses,
    })

    // 1. Overlay-aware KeymapLayer on CockpitView: y confirms handoff (not tests), n cancels, a/1-4 inert
    {
      const [state, setState] = createSignal(baseState)
      const layers: Array<() => KeymapLayer> = []
      let runTestsCalls = 0
      let confirmHandoffCalls = 0
      let permissionCalls = 0

      const screen = await testRender(
        () =>
          tuiExports.CockpitView({
            context: { keymap: { layer: (fn: () => KeymapLayer) => layers.push(fn) } } as any,
            state,
            snapshot: () => buildCockpitSnapshot(state()),
            onDispatch: (evt) => setState((prev) => reduceCockpitState(prev, evt)),
            onRunTests: () => { runTestsCalls += 1 },
            onConfirmHandoff: () => {
              confirmHandoffCalls += 1
              setState((prev) => reduceCockpitState(prev, { type: "confirm_handoff" }))
            },
            onPermissionDecision: () => { permissionCalls += 1 },
          }),
        { width: 100, height: 32, nativeSceneVerify: true },
      )
      const detachKeymap = attachHostKeymapForTest(screen.renderer, layers)
      try {
        await screen.renderOnce()
        screen.mockInput.pressKey("h")
        await screen.renderOnce()
        expect(state().handoffDraft).not.toBeNull()

        // Background keys a and 1-4 MUST be inert while handoff overlay is open
        for (const ch of ["a", "2", "3", "4"]) {
          screen.mockInput.pressKey(ch)
        }
        await screen.renderOnce()
        expect(permissionCalls).toBe(0)
        expect(state().activeTab).toBe("agents")
        expect(state().handoffDraft).not.toBeNull()

        // 'n' cancels handoff preview cleanly
        screen.mockInput.pressKey("n")
        await screen.renderOnce()
        expect(state().handoffDraft).toBeNull()
        expect(runTestsCalls).toBe(0)

        // Re-open handoff preview and press 'y' -> confirms handoff, does NOT run tests
        screen.mockInput.pressKey("h")
        await screen.renderOnce()
        expect(state().handoffDraft).not.toBeNull()
        screen.mockInput.pressKey("y")
        await screen.renderOnce()
        expect(confirmHandoffCalls).toBe(1)
        expect(runTestsCalls).toBe(0)
        expect(state().handoffDraft).toBeNull()
      } finally {
        detachKeymap()
        await screen.dispose()
      }
    }

    // 2. SubstratePanel Enter triggers selected 3:Actions item via shared KeymapLayer handlers
    {
      const [state, setState] = createSignal(reduceCockpitState(baseState, { type: "select_tab", tab: "actions" }))
      const layers: Array<() => KeymapLayer> = []
      const decisions: string[] = []
      let runTestsCalls = 0

      const screen = await testRender(
        () =>
          tuiExports.SubstratePanel({
            context: { keymap: { layer: (fn: () => KeymapLayer) => layers.push(fn) } } as any,
            focused: true,
            state,
            snapshot: () => buildCockpitSnapshot(state()),
            onDispatch: (evt) => setState((prev) => reduceCockpitState(prev, evt)),
            onPermissionDecision: (d) => {
              decisions.push(d)
              setState((prev) => reduceCockpitState(prev, { type: "resolve_permission", decision: d }))
            },
            onRunTests: () => { runTestsCalls += 1 },
          }),
        { width: 100, height: 32, nativeSceneVerify: true },
      )
      const detachKeymap = attachHostKeymapForTest(screen.renderer, layers)
      try {
        await screen.renderOnce()
        // Panel KeymapLayer omits child target so PanelHost InteractivityProvider + enabled owns focus
        expect(layers[0]!().target).toBeUndefined()

        // Press Enter on first open action (permission) -> allow_once
        await screen.mockInput.pressEnter()
        await screen.renderOnce()
        expect(decisions).toEqual(["allow_once"])

        // Next remaining open action is the test nudge -> press Enter -> runs tests
        await screen.mockInput.pressEnter()
        await screen.renderOnce()
        expect(runTestsCalls).toBe(1)
      } finally {
        detachKeymap()
        await screen.dispose()
      }
    }

    // 3. ActionsTab uses sliceVisibleWindow so selected index beyond maxOpenVisible scrolls into view
    {
      const manyActions: CockpitActionItem[] = Array.from({ length: 6 }, (_, idx) => ({
        id: `act-win-${idx}`,
        kind: "nudge" as const,
        title: `Windowed action item #${idx + 1}`,
        detail: `detail-${idx + 1}`,
        resolved: false,
        primaryKey: "y" as const,
        hint: "[y] Run tests",
      }))
      const screen = await testRender(
        () =>
          ActionsTab({
            colors: () => resolveSubstrateColors(),
            actions: () => manyActions,
            selectedIndex: () => 5,
            runningCheck: () => false,
            lastReceipt: () => null,
            compact: true,
          }),
        { width: 100, height: 14, nativeSceneVerify: true },
      )
      try {
        await screen.renderOnce()
        const frame = screen.captureCharFrame()
        expect(frame).toContain("Windowed action item #6")
      } finally {
        await screen.dispose()
      }
    }

    // 4. Direct row selection jumps straight to clicked index rather than stepping by ±1
    {
      const [state, setState] = createSignal(baseState)
      selectRowIndex(state().selectedIndices.agents, 3, (evt) =>
        setState((prev) => reduceCockpitState(prev, evt)),
      )
      expect(state().selectedIndices.agents).toBe(3)
      selectRowIndex(state().selectedIndices.agents, 1, (evt) =>
        setState((prev) => reduceCockpitState(prev, evt)),
      )
      expect(state().selectedIndices.agents).toBe(1)
    }
  })

  test("2g. CTL1-02 remediation [MAJOR #3]: session.panel renders reactively via <Show> and createRoot disposes effects on cleanup", async () => {
    const registeredSlots = new Map<string, (input: any) => any>()
    const [panelName, setPanelName] = createSignal<string>("other.plugin.panel")
    const [routeSig, setRouteSig] = createSignal<Route>({ type: "session", sessionID: TEST_SESSION_ID })
    const [livePermsSig, setLivePermsSig] = createSignal<Array<Record<string, unknown>>>([])
    let snapshotCount = 0
    let permListReads = 0

    const fixtures = makeRichCockpitFixtures()
    const baseState = createCockpitState({
      leadHarness: "OpenCode",
      currentGoal: "Reactive panel and createRoot disposal",
      agents: fixtures.agents,
      timeline: fixtures.timeline,
      actions: [],
      harnesses: fixtures.harnesses,
    })

    const fakeContext = {
      location: { directory: tmpRoot, worktree: tmpRoot },
      ui: {
        router: {
          register: () => () => {},
          navigate: () => {},
          current: () => routeSig(),
        },
        panel: { current: () => undefined, open: () => true, close: () => {} },
        toast: { show: () => {} },
        slot(def: { append?: string; replace?: string; render: (input: any) => any }) {
          registeredSlots.set(def.append ?? def.replace ?? "unknown", def.render)
          return () => registeredSlots.delete(def.append ?? def.replace ?? "unknown")
        },
      },
      keymap: { layer: () => {} },
      data: {
        on: () => () => {},
        session: {
          permission: {
            list() {
              permListReads += 1
              return livePermsSig()
            },
          },
        },
      },
      client: {
        rpc(def: any) {
          if (def?.id === COCKPIT_RPC_ID) {
            return {
              [COCKPIT_RPC.snapshot]: async (): Promise<CockpitSnapshot> => {
                snapshotCount += 1
                return buildCockpitSnapshot(baseState)
              },
              events: { on: () => () => {} },
            }
          }
          return { snapshot: async () => buildCockpitSnapshot(baseState), on: () => () => {} }
        },
      },
    }

    const cleanup = await setupTuiPlugin(fakeContext as any)
    const panelSlot = registeredSlots.get("session.panel")!
    const reactivePanelInput = {
      get name() { return panelName() },
      sessionID: TEST_SESSION_ID,
      width: 80,
      presentation: "panel" as const,
      focused: true,
      focus: () => {},
      close: () => {},
      toggleFullscreen: () => {},
    }

    const screen = await testRender(
      () => panelSlot(reactivePanelInput),
      { width: 100, height: 32, nativeSceneVerify: true },
    )
    try {
      await screen.renderOnce()
      expect(screen.captureCharFrame()).not.toContain("Hivemind Coordination Panel")

      // Switching reactive input.name mounts SubstratePanel without re-calling render()
      setPanelName("substrate.inspector")
      await screen.renderOnce()
      expect(screen.captureCharFrame()).toContain("Hivemind Coordination Panel")

      // Updating live permissions signal hydrates reactively inside createRoot effect
      setLivePermsSig([
        {
          id: "perm_reactive_1",
          sessionID: TEST_SESSION_ID,
          action: "bash",
          resources: ["bun test"],
          message: "Reactive live permission approval",
        },
      ])
      await screen.renderOnce()
      expect(screen.captureCharFrame()).toContain("3:Actions (1)")
    } finally {
      await screen.dispose()
      cleanup()
    }

    // After cleanup(), disposed createRoot effects must NOT react to route or permission signal mutations
    const snapsAfterDispose = snapshotCount
    const permReadsAfterDispose = permListReads
    setRouteSig({ type: "session", sessionID: "ses_after_dispose" })
    setLivePermsSig([
      {
        id: "perm_after_dispose",
        sessionID: "ses_after_dispose",
        action: "bash",
        resources: ["echo hi"],
        message: "Should not trigger after dispose",
      },
    ])
    await new Promise((r) => setTimeout(r, 20))
    expect(snapshotCount).toBe(snapsAfterDispose)
    expect(permListReads).toBe(permReadsAfterDispose)
  })

  test("2h. CTL1-02 remediation [MAJOR #4]: failed session.interrupt and session.prompt surface error feedback without fabricating Paused or Directed state", async () => {
    const registeredSlots = new Map<string, (input: any) => any>()
    const layers: Array<() => KeymapLayer> = []
    const toasts: Array<{ title?: string; message: string; variant?: string }> = []
    const fixtures = makeRichCockpitFixtures()
    const baseState = createCockpitState({
      leadHarness: "OpenCode",
      currentGoal: "Verify honest dispatch error handling",
      agents: fixtures.agents,
      timeline: fixtures.timeline,
      actions: [],
      harnesses: fixtures.harnesses,
    })

    const fakeContext = {
      location: { directory: tmpRoot, worktree: tmpRoot },
      ui: {
        panel: { current: () => undefined, open: () => true, close: () => {} },
        toast: { show: (opts: { title?: string; message: string; variant?: string }) => toasts.push(opts) },
        slot(def: { append?: string; replace?: string; render: (input: any) => any }) {
          registeredSlots.set(def.append ?? def.replace ?? "unknown", def.render)
          return () => registeredSlots.delete(def.append ?? def.replace ?? "unknown")
        },
      },
      keymap: { layer: (fn: () => KeymapLayer) => layers.push(fn) },
      data: { on: () => () => {} },
      client: {
        session: {
          async prompt() {
            throw new Error("steer rpc offline")
          },
          async interrupt() {
            throw new Error("interrupt rpc offline")
          },
        },
        rpc(def: any) {
          if (def?.id === COCKPIT_RPC_ID) {
            return {
              [COCKPIT_RPC.snapshot]: async (): Promise<CockpitSnapshot> => buildCockpitSnapshot(baseState),
              events: { on: () => () => {} },
            }
          }
          return { snapshot: async () => buildCockpitSnapshot(baseState), on: () => () => {} }
        },
      },
    }

    const cleanup = await setupTuiPlugin(fakeContext as any)
    const screen = await testRender(
      () =>
        registeredSlots.get("session.panel")!({
          name: SUBSTRATE_PANEL_SLOT_ID,
          sessionID: TEST_SESSION_ID,
          focused: true,
        }),
      { width: 100, height: 32, nativeSceneVerify: true },
    )
    const detachKeymap = attachHostKeymapForTest(screen.renderer, layers)

    try {
      await screen.renderOnce()

      // 1. Press 'x' to pause selected Lead agent -> interrupt throws -> error toast, NOT marked Paused!
      screen.mockInput.pressKey("x")
      await waitUntil(() => toasts.length >= 1, 1000, "pause error toast")
      await screen.renderOnce()
      expect(toasts[0]!.variant).toBe("error")
      expect(toasts[0]!.message).toContain("interrupt rpc offline")
      const afterPauseFail = screen.captureCharFrame()
      expect(afterPauseFail).toContain("interrupt rpc offline")
      expect(afterPauseFail).not.toContain("Paused")

      // 2. Press 'p', steer Devin -> session.prompt throws -> error toast, NO fake 'Directed Devin' timeline entry!
      screen.mockInput.pressKey("p")
      await screen.renderOnce()
      for (const ch of "Ask Devin to fix auth redirect") {
        screen.mockInput.pressKey(ch)
      }
      await screen.mockInput.pressEnter()
      await waitUntil(() => toasts.length >= 2, 1000, "steer error toast")
      await screen.renderOnce()
      expect(toasts[1]!.variant).toBe("error")
      expect(toasts[1]!.message).toContain("steer rpc offline")
      expect(screen.captureCharFrame()).toContain("steer rpc offline")

      // Switch to 2:Timeline -> must NOT contain fabricated 'Directed Devin'
      screen.mockInput.pressKey("2")
      await screen.renderOnce()
      expect(screen.captureCharFrame()).not.toContain("Directed Devin")

      // 3. Prompt cancel_and_summarize -> session.interrupt throws -> error toast, NOT marked Paused!
      screen.mockInput.pressKey("p")
      await screen.renderOnce()
      for (const ch of "Cancel Devin and summarize") {
        screen.mockInput.pressKey(ch)
      }
      await screen.mockInput.pressEnter()
      await waitUntil(() => toasts.length >= 3, 1000, "cancel_and_summarize error toast")
      await screen.renderOnce()
      expect(toasts[2]!.variant).toBe("error")
      expect(toasts[2]!.message).toContain("interrupt rpc offline")
      expect(screen.captureCharFrame()).not.toContain("Paused Devin")
    } finally {
      detachKeymap()
      await screen.dispose()
      cleanup()
    }
  })

  test("2i. CTL1-02 remediation [MINOR #5]: sanitizeHumanText strips underscore-joined banned tokens", () => {
    for (const raw of ["VERIFIED_FRESH", "STALE_DATA", "SLICE_MAP", "prefix_ses_123_suffix"]) {
      const cleaned = sanitizeHumanText(raw)
      expect(cleaned).not.toContain("FRESH")
      expect(cleaned).not.toContain("STALE")
      expect(cleaned).not.toContain("SLICE")
      expect(cleaned).not.toContain("ses_")
    }
  })

  test("3. src/cli.ts supports status, repomap, skeleton, slice, coupled, provenance, timeline, search, brief, prune, and --json", async () => {
    const statusRes = await runSubstrateCli(["status", "--session", TEST_SESSION_ID], {
      projectRoot: tmpRoot,
      archiveDir,
      db,
    })
    expect(statusRes.exitCode).toBe(0)
    expect(statusRes.stdout).toContain("Headline & Gate")
    expect(statusRes.stdout).toContain("SLICE L1-L3 of 7 — FRESH SLICE")

    const jsonStatusRes = await runSubstrateCli(["status", "--json", "--session", TEST_SESSION_ID], {
      projectRoot: tmpRoot,
      archiveDir,
      db,
    })
    expect(jsonStatusRes.exitCode).toBe(0)
    const parsedStatus = JSON.parse(jsonStatusRes.stdout) as SubstrateActionOutput & {
      snapshot: SubstrateSnapshotOutput
    }
    expect(parsedStatus.ok).toBe(true)
    expect(parsedStatus.snapshot.resolvedSessionID).toBe(TEST_SESSION_ID)
    expect(parsedStatus.snapshot.counts.freshFiles).toBe(1)
    expect(parsedStatus.snapshot.counts.sliceFiles).toBe(1)

    const repomapRes = await runSubstrateCli(["repomap"], {
      projectRoot: tmpRoot,
      archiveDir,
      db,
    })
    expect(repomapRes.exitCode).toBe(0)
    expect(repomapRes.stdout).toContain("src/engine.ts")

    const skelRes = await runSubstrateCli(["skeleton", "--path", "src/engine.ts"], {
      projectRoot: tmpRoot,
      archiveDir,
      db,
    })
    expect(skelRes.exitCode).toBe(0)
    expect(skelRes.stdout).toContain("executeEngineStep")

    const sliceRes = await runSubstrateCli(
      ["slice", "--path", "src/engine.ts", "--symbol", "executeEngineStep"],
      {
        projectRoot: tmpRoot,
        archiveDir,
        db,
      },
    )
    expect(sliceRes.exitCode).toBe(0)
    expect(sliceRes.stdout).toContain("executeEngineStep")
    expect(sliceRes.stdout).toContain("L1:")

    const coupledRes = await runSubstrateCli(["coupled", "--path", "src/engine.ts"], {
      projectRoot: tmpRoot,
      archiveDir,
      db,
    })
    expect(coupledRes.exitCode).toBe(0)
    expect(coupledRes.stdout).toContain("src/worker.ts")

    const provRes = await runSubstrateCli(["provenance", "--session", TEST_SESSION_ID], {
      projectRoot: tmpRoot,
      archiveDir,
      db,
    })
    expect(provRes.exitCode).toBe(0)
    expect(provRes.stdout).toContain("F-TUI-RPC-01")
    expect(provRes.stdout).toContain("SLICE L1-L3 of 7 — FRESH SLICE")

    const timelineRes = await runSubstrateCli(["timeline", "--session", TEST_SESSION_ID], {
      projectRoot: tmpRoot,
      archiveDir,
      db,
    })
    expect(timelineRes.exitCode).toBe(0)
    expect(timelineRes.stdout).toContain("[initial_goal]")
    expect(timelineRes.stdout).toContain("[verification_directive]")

    const searchRes = await runSubstrateCli(["search", "--query", "OpenTUI Solid panel RPC"], {
      projectRoot: tmpRoot,
      archiveDir,
      db,
    })
    expect(searchRes.exitCode).toBe(0)
    expect(searchRes.stdout).toContain(TEST_SESSION_ID)
    expect(searchRes.stdout).toMatch(/coverage=\d+\/\d+/)

    const briefRes = await runSubstrateCli(
      ["brief", "--path", "src/engine.ts,src/worker.ts", "--symbol", "executeEngineStep"],
      {
        projectRoot: tmpRoot,
        archiveDir,
        db,
      },
    )
    expect(briefRes.exitCode).toBe(0)
    expect(briefRes.stdout).toContain("# Implementor Viewport Brief")
    expect(briefRes.stdout).toContain("executeEngineStep")

    const pruneRes = await runSubstrateCli(["prune", "--mode", "manual"], {
      projectRoot: tmpRoot,
      archiveDir,
      db,
    })
    expect(pruneRes.exitCode).toBe(0)
    expect(pruneRes.stdout).toContain("Working-Set Valve Prune")
  })
})
