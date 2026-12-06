import { afterEach, describe, expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import ts from "typescript"
import type { Plugin } from "@opencode/plugin"
import { buildMcpStdioServerConfig, runCli } from "../src/cli/index.ts"
import {
  discoverDaemon,
  subscribeDaemonEvents,
} from "../src/daemon/client.ts"
import { queryHubSnapshot } from "../src/store/readonly.ts"
import plugin, {
  MAX_HOP0_TOKENS,
  STEWARD_OWNED_PROVIDERS,
  SUBSTRATE_ONBOARDING_ENTRY_KEY,
  createOnboardingPublisher,
  createPlugin,
  estimateTokens,
  shouldYieldCompaction,
} from "../src/surfaces/opencode.ts"

const REPO_ROOT = path.resolve(import.meta.dir, "..")
const CLI_ENTRY = path.join(REPO_ROOT, "src/cli/index.ts")

const tempDirs: string[] = []
const trackedDaemonHomes: string[] = []

function makeTempDir(prefix = "hm-e32-03-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function runGit(cwd: string, args: readonly string[]): string {
  const proc = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  if (proc.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${proc.stderr.toString("utf8")}`)
  }
  return proc.stdout.toString("utf8").trim()
}

function createTempGitRepo(prefix = "hm-e32-repo-"): { repoDir: string; headSha: string } {
  const repoDir = makeTempDir(prefix)
  runGit(repoDir, ["init", "-b", "main"])
  runGit(repoDir, ["config", "user.name", "Hivemind Tester"])
  runGit(repoDir, ["config", "user.email", "tester@example.com"])

  mkdirSync(path.join(repoDir, "src"), { recursive: true })
  mkdirSync(path.join(repoDir, "test"), { recursive: true })
  writeFileSync(
    path.join(repoDir, "package.json"),
    JSON.stringify({ name: "e32-demo", version: "1.0.0", scripts: { test: "bun test" } }, null, 2),
  )
  writeFileSync(path.join(repoDir, "src", "calc.ts"), "export const sum = (a: number, b: number) => a + b\n")
  writeFileSync(
    path.join(repoDir, "test", "calc.test.ts"),
    'import { expect, test } from "bun:test"\nimport { sum } from "../src/calc.ts"\ntest("sum", () => { expect(sum(2, 3)).toBe(5) })\n',
  )
  runGit(repoDir, ["add", "."])
  runGit(repoDir, ["commit", "-m", "feat: initial calculator"])
  const headSha = runGit(repoDir, ["rev-parse", "HEAD"])
  return { repoDir, headSha }
}

function createMockOpenCodeContext(options: {
  readonly projectRoot: string
  readonly hivemindHome?: string
  readonly sessionProviders?: Readonly<Record<string, string>>
}) {
  const sessionHooks = new Map<string, (event: any) => Promise<void> | void>()
  const instructionPuts: Array<{ sessionID: string; key: string; value: string }> = []
  const bufferedEvents: any[] = []
  const pendingResolvers: Array<(res: IteratorResult<any>) => void> = []

  const emitEvent = async (event: any) => {
    const resolver = pendingResolvers.shift()
    if (resolver) {
      resolver({ value: event, done: false })
    } else {
      bufferedEvents.push(event)
    }
    await Bun.sleep(40)
  }

  const ctx = {
    options: options.hivemindHome ? { hivemindHome: options.hivemindHome } : {},
    location: { project: { canonical: options.projectRoot }, worktree: options.projectRoot },
    session: {
      hook: async (name: string, fn: (event: any) => Promise<void> | void) => {
        sessionHooks.set(name, fn)
        return { dispose: async () => {} }
      },
      get: async (sessionID: string) => ({
        id: sessionID,
        ...(options.sessionProviders?.[sessionID]
          ? { model: { providerID: options.sessionProviders[sessionID] } }
          : {}),
      }),
      instructions: {
        entry: {
          put: async (entry: { sessionID: string; key: string; value: string }) => {
            instructionPuts.push(entry)
          },
        },
      },
    },
    event: {
      subscribe: async (opts?: { types?: readonly string[]; signal?: AbortSignal }) => ({
        [Symbol.asyncIterator]() {
          return {
            next(): Promise<IteratorResult<any>> {
              if (opts?.signal?.aborted) return Promise.resolve({ value: undefined, done: true })
              if (bufferedEvents.length > 0) {
                return Promise.resolve({ value: bufferedEvents.shift(), done: false })
              }
              return new Promise((resolve) => {
                const onAbort = () => resolve({ value: undefined, done: true })
                opts?.signal?.addEventListener("abort", onAbort, { once: true })
                pendingResolvers.push((res) => {
                  opts?.signal?.removeEventListener("abort", onAbort)
                  resolve(res)
                })
              })
            },
            return(): Promise<IteratorResult<any>> {
              return Promise.resolve({ value: undefined, done: true })
            },
          }
        },
      }),
    },
  }

  return { ctx: ctx as unknown as Plugin.Context, sessionHooks, instructionPuts, emitEvent }
}

afterEach(async () => {
  while (trackedDaemonHomes.length > 0) {
    const home = trackedDaemonHomes.pop()!
    await runCli(["daemon", "stop", "--json"], { hivemindHome: home }).catch(() => {
      // intentional: best-effort daemon teardown in test cleanup
    })
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe("E32-03: Cache-safe src/surfaces/opencode.ts + Wave 2 CLI & live-daemon routing", () => {
  test("1. src/surfaces/opencode.ts & lib/opencode/* maintain narrow deps, zero valve/skeleton, and all 7 STEWARD_OWNED_PROVIDERS", () => {
    const files = [
      "src/surfaces/opencode.ts",
      "src/surfaces/lib/opencode/hooks.ts",
      "src/surfaces/lib/opencode/orientation.ts",
    ]
    for (const rel of files) {
      const content = readFileSync(path.join(REPO_ROOT, rel), "utf8")
      expect(content).not.toContain("bun:sqlite")
      expect(content).not.toContain("WorkingSetValve")
      expect(content).not.toContain("JIT_SKELETON_MARKER")
      expect(content).not.toContain("daemon/index")
      expect(content).not.toContain("lib/gui")
      expect(content).not.toContain("gui.tsx")
      expect(content.split(/\r?\n/).length).toBeLessThan(700)
      const sf = ts.createSourceFile(rel, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
      sf.forEachChild((node) => {
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
          const spec = node.moduleSpecifier.text
          if (spec.startsWith("@opencode/")) {
            expect(node.importClause?.isTypeOnly).toBe(true)
          } else {
            const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec))
            const allowed =
              resolved.startsWith("src/core/index") ||
              resolved.startsWith("src/daemon/client") ||
              resolved.startsWith("src/surfaces/lib/opencode/") ||
              resolved === "src/surfaces/lib/opencode"
            expect(allowed).toBe(true)
          }
        }
      })
    }

    expect([...STEWARD_OWNED_PROVIDERS].sort()).toEqual([
      "antigravity",
      "antigravity-native",
      "claude-acp",
      "cursor",
      "devin",
      "devin-native",
      "github-copilot",
    ])
    expect(plugin.id).toBe("hivemind-substrate")
    expect(typeof createPlugin).toBe("function")
  })

  test("2. opencode surface: zero event.messages/system[0] mutation, skips all 7 Steward providers, yields compaction, and publishes deduped <= 300 tok Hop-0", async () => {
    const { repoDir } = createTempGitRepo()
    const hivemindHome = makeTempDir("hm-oc-home-")
    trackedDaemonHomes.push(hivemindHome)

    // Stopped daemon degrades gracefully without throwing
    const offlineMock = createMockOpenCodeContext({
      projectRoot: repoDir,
      hivemindHome,
      sessionProviders: {
        ses_native: "anthropic",
        "ses_steward_antigravity-native": "antigravity-native",
      },
    })
    const stopOffline = await plugin.setup(offlineMock.ctx)
    try {
      const contextHook = offlineMock.sessionHooks.get("context")!
      const promptHook = offlineMock.sessionHooks.get("prompt")!
      const compactionHook = offlineMock.sessionHooks.get("compaction")!

      const baseMessages = [
        { id: "m1", type: "user", content: [{ type: "text", text: "Hello" }] },
        { id: "m2", type: "assistant", content: [{ type: "text", text: "World" }] },
      ]
      const beforeMsgs = JSON.stringify(baseMessages)
      const ctxEvent = {
        sessionID: "ses_native",
        providerID: "anthropic",
        messages: JSON.parse(beforeMsgs),
        system: ["IMMUTABLE_PREFIX"],
      }
      await contextHook(ctxEvent)
      expect(JSON.stringify(ctxEvent.messages)).toBe(beforeMsgs)
      expect(ctxEvent.system).toEqual(["IMMUTABLE_PREFIX"])

      // Prompt triggers offline Hop-0 <= 300 tok without crashing
      await promptHook({ sessionID: "ses_native", prompt: "Implement E32-03 in src/calc.ts" })
      expect(offlineMock.instructionPuts.length).toBe(1)
      expect(offlineMock.instructionPuts[0]!.key).toBe(SUBSTRATE_ONBOARDING_ENTRY_KEY)
      expect(estimateTokens(offlineMock.instructionPuts[0]!.value)).toBeLessThanOrEqual(MAX_HOP0_TOKENS)
      expect(offlineMock.instructionPuts[0]!.value).toContain("E32-03")

      // Duplicate idle transition is deduplicated (no extra put)
      await offlineMock.emitEvent({ type: "session.idle", properties: { sessionID: "ses_native" } })
      expect(offlineMock.instructionPuts.length).toBe(1)

      // Compaction yields when event.result !== undefined
      expect(shouldYieldCompaction({ result: { summary: "done" }, system: ["SYS0"] })).toEqual({
        yielded: true,
        reason: "existing_result",
      })
      const existingResultEvent = {
        sessionID: "ses_native",
        system: ["SYS0"],
        messages: JSON.parse(beforeMsgs),
        result: { summary: "foreign" },
      }
      await compactionHook(existingResultEvent)
      expect(existingResultEvent.system).toEqual(["SYS0"])
      expect(JSON.stringify(existingResultEvent.messages)).toBe(beforeMsgs)

      // Compaction yields via session.get Steward lookup even without prior context/prompt hooks
      const uncachedStewardComp = {
        sessionID: "ses_steward_antigravity-native",
        system: ["STEWARD_UNCACHED_SYS0"],
      }
      await offlineMock.sessionHooks.get("compaction")!(uncachedStewardComp)
      expect(uncachedStewardComp.system).toEqual(["STEWARD_UNCACHED_SYS0"])

      // All 7 STEWARD_OWNED_PROVIDERS are skipped on prompt, idle, and compaction
      for (const providerID of STEWARD_OWNED_PROVIDERS) {
        const sid = `ses_${providerID}`
        await promptHook({ sessionID: sid, model: { providerID }, prompt: "Continue work" })
        await offlineMock.emitEvent({
          type: "session.status",
          properties: { sessionID: sid, providerID, status: { type: "idle" } },
        })
        const stewardComp = {
          sessionID: sid,
          model: { providerID },
          system: ["STEWARD_SYS0"],
          messages: JSON.parse(beforeMsgs),
        }
        expect(shouldYieldCompaction(stewardComp)).toEqual({
          yielded: true,
          reason: "steward_owned_provider",
        })
        await compactionHook(stewardComp)
        expect(stewardComp.system).toEqual(["STEWARD_SYS0"])
        expect(JSON.stringify(stewardComp.messages)).toBe(beforeMsgs)
      }
      // Still only the 1 put from ses_native!
      expect(offlineMock.instructionPuts.length).toBe(1)
    } finally {
      await stopOffline?.()
    }

    // Now start live daemon + record a decision & pitfall -> live Hop-0 pulls daemon orient data
    const started = await runCli(["daemon", "start", "--json"], { hivemindHome })
    expect(started.exitCode).toBe(0)
    await runCli(["init", "--repo", repoDir, "--json"], { hivemindHome })
    await runCli(
      [
        "record",
        "--repo",
        repoDir,
        "--kind",
        "decision",
        "--payload",
        JSON.stringify({ summary: "Keep calculator pure and deterministic", target_ref: "src/calc.ts" }),
        "--json",
      ],
      { hivemindHome },
    )

    const liveMock = createMockOpenCodeContext({
      projectRoot: repoDir,
      hivemindHome,
      sessionProviders: { ses_live: "openai" },
    })
    const stopLive = await plugin.setup(liveMock.ctx)
    try {
      await liveMock.sessionHooks.get("prompt")!({
        sessionID: "ses_live",
        providerID: "openai",
        prompt: "Review src/calc.ts",
      })
      expect(liveMock.instructionPuts.length).toBe(1)
      const hop0 = liveMock.instructionPuts[0]!.value
      expect(estimateTokens(hop0)).toBeLessThanOrEqual(MAX_HOP0_TOKENS)
      expect(hop0).toContain(path.basename(repoDir))
      expect(hop0).toContain("Keep calculator pure")

      // Native compaction appends to tail without mutating system[0] or messages
      const nativeComp = {
        sessionID: "ses_live",
        providerID: "openai",
        system: ["IMMUTABLE_SYS_0"],
        context: [] as string[],
        messages: [{ id: "u1", type: "user", content: "hi" }],
      }
      await liveMock.sessionHooks.get("compaction")!(nativeComp)
      expect(nativeComp.system[0]).toBe("IMMUTABLE_SYS_0")
      expect(nativeComp.system.length).toBe(2)
      expect(nativeComp.context.length).toBe(1)
      expect(estimateTokens(nativeComp.context[0]!)).toBeLessThanOrEqual(1200)
    } finally {
      await stopLive?.()
    }

    // createOnboardingPublisher validates keys and dedups
    const puts: Array<{ sessionID: string; key: string; value: string }> = []
    const pub = createOnboardingPublisher(async (e) => {
      puts.push(e)
    })
    const firstPub = await pub.publish({ sessionID: "s1", value: "hello world" })
    const secondPub = await pub.publish({ sessionID: "s1", value: "hello world" })
    expect(firstPub.published).toBe(true)
    expect(secondPub.published).toBe(false)
    expect(secondPub.reason).toBe("unchanged")
    expect(puts.length).toBe(1)
  })

  test("3. hivemind mcp-stdio omits 'type' for claude-agent-acp, auto-starts stopped daemon, and serves initialize/ping/tools/list/tools/call", async () => {
    const entry = buildMcpStdioServerConfig()
    expect(entry).toEqual({ command: "hivemind", args: ["mcp-stdio"] })
    expect("type" in entry).toBe(false)

    const hivemindHome = makeTempDir("hm-stdio-home-")
    trackedDaemonHomes.push(hivemindHome)
    const { repoDir } = createTempGitRepo("hm-stdio-repo-")
    expect(await discoverDaemon({ homeDir: hivemindHome })).toBeNull()

    const requests = [
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } }),
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }),
      JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "hivemind_orient", arguments: { repo: repoDir } },
      }),
    ].join("\n") + "\n"

    const proc = Bun.spawnSync([CLI_ENTRY, "mcp-stdio", "--hivemind-home", hivemindHome], {
      cwd: REPO_ROOT,
      stdin: Buffer.from(requests, "utf8"),
      stdout: "pipe",
      stderr: "pipe",
    })
    expect(proc.exitCode).toBe(0)
    const lines = proc.stdout.toString("utf8").trim().split(/\r?\n/)
    // Notification produced no response line -> exactly 4 responses for ids 1..4
    expect(lines.length).toBe(4)

    const initResp = JSON.parse(lines[0]!) as { id: number; result: { serverInfo: { name: string } } }
    expect(initResp.id).toBe(1)
    expect(initResp.result.serverInfo.name).toBe("hivemind-substrate")

    const pingResp = JSON.parse(lines[1]!) as { id: number; result: Record<string, unknown> }
    expect(pingResp.id).toBe(2)

    const listResp = JSON.parse(lines[2]!) as {
      id: number
      result: { tools: Array<{ name: string; _meta?: Record<string, unknown> }> }
    }
    expect(listResp.result.tools.map((t) => t.name)).toEqual([
      "hivemind_orient",
      "hivemind_traverse",
      "hivemind_impact",
      "hivemind_record",
    ])
    expect(listResp.result.tools[0]!._meta?.["antigravity/alwaysLoad"]).toBe(true)

    const callResp = JSON.parse(lines[3]!) as {
      id: number
      result: { structuredContent: { ok: boolean; bootstrapped: boolean; token_estimate: number } }
    }
    expect(callResp.result.structuredContent.ok).toBe(true)
    expect(callResp.result.structuredContent.bootstrapped).toBe(true)
    expect(callResp.result.structuredContent.token_estimate).toBeLessThanOrEqual(600)

    // Stopped daemon was auto-started by mcp-stdio
    const live = await discoverDaemon({ homeDir: hivemindHome })
    expect(live).not.toBeNull()
  })

  test("4. daemon {start,status,stop}, hook <claude|cursor|codex>, live-daemon CLI routing with SSE, and rebuild/ingest-map quiesce+restart", async () => {
    const hivemindHome = makeTempDir("hm-cli-daemon-")
    trackedDaemonHomes.push(hivemindHome)
    const { repoDir, headSha } = createTempGitRepo("hm-cli-daemon-repo-")

    const statusBefore = await runCli(["daemon", "status", "--json"], { hivemindHome })
    expect(statusBefore.exitCode).toBe(0)
    expect(JSON.parse(statusBefore.stdout).running).toBe(false)

    const started = await runCli(["daemon", "start", "--json"], { hivemindHome })
    expect(started.exitCode).toBe(0)
    const startJson = JSON.parse(started.stdout) as { ok: boolean; pid: number; port: number }
    expect(startJson.ok).toBe(true)
    expect(startJson.pid).toBeGreaterThan(0)

    const statusLive = await runCli(["daemon", "status", "--json"], { hivemindHome })
    expect(JSON.parse(statusLive.stdout).running).toBe(true)

    // Subscribe to SSE stream to confirm CLI init/record/run route through live daemon & broadcast SSE
    const sseEvents: Array<{ event: string; data: Record<string, unknown> }> = []
    const sub = subscribeDaemonEvents({
      homeDir: hivemindHome,
      onEvent: (ev) => {
        try {
          sseEvents.push({ event: ev.event, data: JSON.parse(ev.data) as Record<string, unknown> })
        } catch {
          // intentional: ignore non-JSON test event payload
        }
      },
    })
    await Bun.sleep(80)

    try {
      const initRes = await runCli(["init", "--repo", repoDir, "--portable", "--json"], { hivemindHome })
      expect(initRes.exitCode).toBe(0)
      expect(JSON.parse(initRes.stdout).via_daemon).toBe(true)

      const recRes = await runCli(
        [
          "record",
          "--repo",
          repoDir,
          "--kind",
          "decision",
          "--payload",
          JSON.stringify({ summary: "Route CLI writes through live daemon", target_ref: "src/calc.ts", evidence_ref: headSha }),
          "--json",
        ],
        { hivemindHome },
      )
      expect(recRes.exitCode).toBe(0)
      const recId = (JSON.parse(recRes.stdout) as { id: string }).id
      expect(recId).toMatch(/^dec_/)

      // Live failing -> passing run via daemon synthesizes LearnedPattern
      writeFileSync(path.join(repoDir, "src", "calc.ts"), "export const sum = (a: number, b: number) => a - b\n")
      const failRun = await runCli(["run", "--repo", repoDir, "--json", "--", "bun", "test"], { hivemindHome })
      expect(failRun.exitCode).toBe(1)
      expect(JSON.parse(failRun.stdout).via_daemon).toBe(true)

      writeFileSync(path.join(repoDir, "src", "calc.ts"), "export const sum = (a: number, b: number) => a + b\n")
      const passRun = await runCli(["run", "--repo", repoDir, "--json", "--", "bun", "test"], { hivemindHome })
      expect(passRun.exitCode).toBe(0)
      const passJson = JSON.parse(passRun.stdout) as { via_daemon: boolean; synthesized_pattern_id: string | null }
      expect(passJson.via_daemon).toBe(true)
      expect(passJson.synthesized_pattern_id).toMatch(/^pat_/)

      // Query commands route via daemon
      const orientRes = await runCli(["orient", "--repo", repoDir, "--json"], { hivemindHome })
      expect(orientRes.exitCode).toBe(0)
      expect(estimateTokens(orientRes.stdout)).toBeLessThanOrEqual(600)

      const travRes = await runCli(["traverse", "--repo", repoDir, "--query", "live daemon", "--json"], { hivemindHome })
      expect(travRes.exitCode).toBe(0)
      expect(estimateTokens(travRes.stdout)).toBeLessThanOrEqual(800)

      const impRes = await runCli(["impact", "--repo", repoDir, "--paths", "src/calc.ts", "--json"], { hivemindHome })
      expect(impRes.exitCode).toBe(0)
      expect(estimateTokens(impRes.stdout)).toBeLessThanOrEqual(600)

      // Hook ingestion via CLI
      const badHook = await runCli(["hook", "claude", "--json"], { hivemindHome, stdinText: "{bad" })
      expect(badHook.exitCode).not.toBe(0)

      const claudeHook = await runCli(["hook", "claude", "--json"], {
        hivemindHome,
        stdinText: JSON.stringify({
          hook_event_name: "PostToolUse",
          session_id: "claude_cli_1",
          cwd: repoDir,
          tool_name: "Edit",
          tool_input: { file_path: path.join(repoDir, "src", "calc.ts"), old_string: "a", new_string: "b" },
        }),
      })
      expect(claudeHook.exitCode).toBe(0)
      expect(JSON.parse(claudeHook.stdout).runs_updated).toBe(1)

      const cursorHook = await runCli(["hook", "cursor", "--json"], {
        hivemindHome,
        stdinText: JSON.stringify({
          hook_event_name: "afterFileEdit",
          conversation_id: "cursor_cli_1",
          workspace_roots: [repoDir],
          file_path: path.join(repoDir, "src", "calc.ts"),
        }),
      })
      expect(cursorHook.exitCode).toBe(0)

      const codexHook = await runCli(["hook", "codex", "--json"], {
        hivemindHome,
        stdinText: JSON.stringify({
          method: "thread/started",
          params: { thread: { id: "codex_cli_1", cwd: repoDir, status: { type: "running" } } },
        }),
      })
      expect(codexHook.exitCode).toBe(0)

      await Bun.sleep(80)
      const kinds = sseEvents.map((e) => e.data.kind)
      expect(kinds).toContain("init")
      expect(kinds).toContain("record")
      expect(kinds).toContain("receipt")
      expect(kinds).toContain("hook")
    } finally {
      sub.close()
    }

    // ingest-map coordinates single-writer WAL while daemon is live and restarts daemon cleanly
    const ingestRes = await runCli(["ingest-map", "--repo", repoDir, "--stdin", "--json"], {
      hivemindHome,
      stdinText: JSON.stringify({
        base_commit_sha: headSha,
        modules: [
          {
            root_path: "src",
            name: "calc-domain",
            kind: "domain",
            language_primary: "typescript",
            entrypoints: ["src/calc.ts"],
            test_commands: ["bun test"],
          },
        ],
      }),
    })
    expect(ingestRes.exitCode).toBe(0)
    expect(JSON.parse(ingestRes.stdout).daemon_restarted).toBe(true)
    const afterIngestDaemon = await discoverDaemon({ homeDir: hivemindHome })
    expect(afterIngestDaemon).not.toBeNull()

    // rebuild quiesces live daemon via daemon.lock, replaces SQLite, restores portable decisions, and restarts daemon
    const prevPid = afterIngestDaemon!.pid
    const rebuildRes = await runCli(["rebuild", "--repo", repoDir, "--json"], { hivemindHome })
    expect(rebuildRes.exitCode).toBe(0)
    const rebuildJson = JSON.parse(rebuildRes.stdout) as {
      ok: boolean
      decisions_restored: number
      daemon_restarted: boolean
    }
    expect(rebuildJson.ok).toBe(true)
    expect(rebuildJson.decisions_restored).toBeGreaterThanOrEqual(1)
    expect(rebuildJson.daemon_restarted).toBe(true)

    const restartedDaemon = await discoverDaemon({ homeDir: hivemindHome })
    expect(restartedDaemon).not.toBeNull()
    expect(restartedDaemon!.pid).not.toBe(prevPid)
    const hub = queryHubSnapshot(path.join(hivemindHome, "control-plane.sqlite"), { canonicalRoot: repoDir })
    expect(hub.project?.init_stage).toBe("A_deterministic")
    expect(hub.notes.some((n) => n.kind === "decision" && n.summary.includes("live daemon"))).toBe(true)

    // daemon stop cleans up daemon.lock & daemon.json
    const stopRes = await runCli(["daemon", "stop", "--json"], { hivemindHome })
    expect(stopRes.exitCode).toBe(0)
    expect(JSON.parse(stopRes.stdout).stopped).toBe(true)
    expect(existsSync(path.join(hivemindHome, "daemon.lock"))).toBe(false)
    expect(existsSync(path.join(hivemindHome, "daemon.json"))).toBe(false)
  })

  test("5. hivemind setup wires standalone configs idempotently with .bak backups in isolated HOME/--project, fails closed on bad TOML/JSON, and leaves opencode.json untouched", async () => {
    const fakeHome = makeTempDir("hm-setup-home-")
    const projectDir = makeTempDir("hm-setup-proj-")

    // Pre-seed existing configs + protected global opencode.json
    mkdirSync(path.join(fakeHome, ".gemini", "config"), { recursive: true })
    mkdirSync(path.join(fakeHome, ".cursor"), { recursive: true })
    mkdirSync(path.join(fakeHome, ".claude"), { recursive: true })
    mkdirSync(path.join(fakeHome, ".codex"), { recursive: true })
    mkdirSync(path.join(fakeHome, ".config", "opencode"), { recursive: true })

    const sentinelOpencode = '{\n  "sentinel": "must-not-be-touched"\n}\n'
    const opencodePath = path.join(fakeHome, ".config", "opencode", "opencode.json")
    writeFileSync(opencodePath, sentinelOpencode, "utf8")

    writeFileSync(
      path.join(fakeHome, ".gemini", "config", "mcp_config.json"),
      JSON.stringify({ mcpServers: { context7: { url: "https://mcp.context7.com/mcp" } } }, null, 2),
    )
    writeFileSync(
      path.join(fakeHome, ".gemini", "config", "hooks.json"),
      JSON.stringify({
        "opencode-references-discovery": {
          SessionStart: [{ type: "command", command: "echo refs", timeout: 5 }],
        },
      }, null, 2),
    )
    writeFileSync(
      path.join(fakeHome, ".cursor", "mcp.json"),
      JSON.stringify({ mcpServers: { existing: { command: "echo" } } }, null, 2),
    )
    writeFileSync(
      path.join(fakeHome, ".claude.json"),
      JSON.stringify({ numStartups: 5, mcpServers: { existingClaude: { command: "echo" } } }, null, 2),
    )
    writeFileSync(
      path.join(fakeHome, ".claude", "settings.json"),
      JSON.stringify({
        permissions: { allow: ["Read(*)"] },
        hooks: { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: "echo pre" }] }] },
      }, null, 2),
    )
    writeFileSync(
      path.join(fakeHome, ".codex", "config.toml"),
      '# Codex user config\nmodel = "gpt-5"\n\n[mcp_servers.other]\ncommand = "other-mcp"\nargs = ["serve"]\n',
    )

    // --check makes 0 writes and 0 .bak files
    const checkRes = await runCli(["setup", "--global", "--check", "--json"], { homeDir: fakeHome })
    expect(checkRes.exitCode).toBe(0)
    const checkJson = JSON.parse(checkRes.stdout) as { targets: Array<{ up_to_date: boolean; path: string }> }
    expect(checkJson.targets.every((t) => t.up_to_date === false)).toBe(true)
    expect(existsSync(path.join(fakeHome, ".codex", "config.toml.bak"))).toBe(false)

    // First setup --global writes merged configs + .bak backups
    const firstSetup = await runCli(["setup", "--global", "--json"], { homeDir: fakeHome })
    expect(firstSetup.exitCode).toBe(0)
    const firstJson = JSON.parse(firstSetup.stdout) as {
      opencode_untouched: boolean
      targets: Array<{ harness: string; kind: string; action: string; path: string; backup_path?: string }>
    }
    expect(firstJson.opencode_untouched).toBe(true)
    expect(readFileSync(opencodePath, "utf8")).toBe(sentinelOpencode)

    for (const target of firstJson.targets) {
      expect(target.action).toBe("updated")
      expect(target.backup_path).toBe(`${target.path}.bak`)
      expect(existsSync(target.backup_path!)).toBe(true)
    }

    // Verify merged contents preserve existing config + omit "type" on stdio entries
    const geminiMcp = JSON.parse(readFileSync(path.join(fakeHome, ".gemini", "config", "mcp_config.json"), "utf8"))
    expect(geminiMcp.mcpServers.context7).toBeDefined()
    expect(geminiMcp.mcpServers.hivemind.command).toBe("hivemind")
    expect("type" in geminiMcp.mcpServers.hivemind).toBe(false)

    const geminiHooks = JSON.parse(readFileSync(path.join(fakeHome, ".gemini", "config", "hooks.json"), "utf8"))
    expect(geminiHooks["opencode-references-discovery"].SessionStart.length).toBe(1)
    expect(geminiHooks["hivemind-substrate"].SessionStart[0].command).toContain("hivemind")

    const cursorMcp = JSON.parse(readFileSync(path.join(fakeHome, ".cursor", "mcp.json"), "utf8"))
    expect(cursorMcp.mcpServers.existing).toBeDefined()
    expect("type" in cursorMcp.mcpServers.hivemind).toBe(false)

    const claudeJson = JSON.parse(readFileSync(path.join(fakeHome, ".claude.json"), "utf8"))
    expect(claudeJson.numStartups).toBe(5)
    expect(claudeJson.mcpServers.existingClaude).toBeDefined()
    expect("type" in claudeJson.mcpServers.hivemind).toBe(false)

    const claudeSettings = JSON.parse(readFileSync(path.join(fakeHome, ".claude", "settings.json"), "utf8"))
    expect(claudeSettings.permissions.allow).toEqual(["Read(*)"])
    expect(claudeSettings.hooks.PreToolUse.length).toBe(1)
    expect(claudeSettings.hooks.PostToolUse.length).toBe(1)

    const codexToml = readFileSync(path.join(fakeHome, ".codex", "config.toml"), "utf8")
    expect(codexToml).toContain("# Codex user config")
    expect(codexToml).toContain("[mcp_servers.other]")
    expect(codexToml).toContain("[mcp_servers.hivemind]")
    expect(codexToml).toContain('args = ["mcp-stdio"]')
    expect(codexToml).not.toContain('type = "stdio"')

    // Second run is strictly idempotent
    const secondSetup = await runCli(["setup", "--global", "--json"], { homeDir: fakeHome })
    expect(secondSetup.exitCode).toBe(0)
    const secondJson = JSON.parse(secondSetup.stdout) as { targets: Array<{ action: string }> }
    expect(secondJson.targets.every((t) => t.action === "unchanged")).toBe(true)

    // --harnesses opencode without --include-opencode fails loudly
    const opencodeBlocked = await runCli(["setup", "--global", "--harnesses", "opencode", "--json"], {
      homeDir: fakeHome,
    })
    expect(opencodeBlocked.exitCode).not.toBe(0)
    expect(readFileSync(opencodePath, "utf8")).toBe(sentinelOpencode)

    // Fail-closed on malformed TOML and malformed JSON
    const badTomlHome = makeTempDir("hm-bad-toml-")
    mkdirSync(path.join(badTomlHome, ".codex"), { recursive: true })
    const badTomlPath = path.join(badTomlHome, ".codex", "config.toml")
    const badTomlRaw = "[broken-header\ncommand = 1\n"
    writeFileSync(badTomlPath, badTomlRaw, "utf8")
    const badTomlRes = await runCli(["setup", "--global", "--harnesses", "codex", "--json"], {
      homeDir: badTomlHome,
    })
    expect(badTomlRes.exitCode).not.toBe(0)
    expect(readFileSync(badTomlPath, "utf8")).toBe(badTomlRaw)

    const badJsonHome = makeTempDir("hm-bad-json-")
    mkdirSync(path.join(badJsonHome, ".cursor"), { recursive: true })
    const badJsonPath = path.join(badJsonHome, ".cursor", "mcp.json")
    writeFileSync(badJsonPath, "{ malformed json", "utf8")
    const badJsonRes = await runCli(["setup", "--global", "--harnesses", "cursor", "--json"], {
      homeDir: badJsonHome,
    })
    expect(badJsonRes.exitCode).not.toBe(0)
    expect(readFileSync(badJsonPath, "utf8")).toBe("{ malformed json")

    // Project-scoped setup
    const projSetup = await runCli(["setup", "--project", projectDir, "--json"], { homeDir: fakeHome })
    expect(projSetup.exitCode).toBe(0)
    expect(existsSync(path.join(projectDir, ".agents", "mcp_config.json"))).toBe(true)
    expect(existsSync(path.join(projectDir, ".agents", "hooks.json"))).toBe(true)
    expect(existsSync(path.join(projectDir, ".cursor", "mcp.json"))).toBe(true)
    expect(existsSync(path.join(projectDir, ".cursor", "hooks.json"))).toBe(true)
    expect(existsSync(path.join(projectDir, ".mcp.json"))).toBe(true)
    expect(existsSync(path.join(projectDir, ".claude", "settings.json"))).toBe(true)
    expect(existsSync(path.join(projectDir, ".codex", "config.toml"))).toBe(true)

    // Regression: multiline TOML arrays elsewhere and multiline [mcp_servers.hivemind] args = [\n...\n]
    const multilineTomlHome = makeTempDir("hm-ml-toml-")
    mkdirSync(path.join(multilineTomlHome, ".codex"), { recursive: true })
    const mlTomlPath = path.join(multilineTomlHome, ".codex", "config.toml")
    writeFileSync(
      mlTomlPath,
      [
        'matrix = [',
        '  ["a", "b"],',
        ']',
        "",
        "[mcp_servers.other]",
        'command = "other-mcp"',
        "args = [",
        '  "serve",',
        '  "--stdio",',
        "]",
        "",
        "[mcp_servers.hivemind]",
        'type = "stdio"',
        'command = "old-hivemind"',
        "args = [",
        '  "old-arg-1",',
        '  "old-arg-2",',
        "]",
        "startup_timeout_sec = 30",
        "",
      ].join("\n"),
      "utf8",
    )
    const mlRes = await runCli(["setup", "--global", "--harnesses", "codex", "--json"], {
      homeDir: multilineTomlHome,
    })
    expect(mlRes.exitCode).toBe(0)
    const mergedMl = readFileSync(mlTomlPath, "utf8")
    expect(mergedMl).toContain('matrix = [\n  ["a", "b"],\n]')
    expect(mergedMl).toContain('[mcp_servers.other]\ncommand = "other-mcp"\nargs = [\n  "serve",\n  "--stdio",\n]')
    expect(mergedMl).toContain('[mcp_servers.hivemind]\ncommand = "hivemind"\nargs = ["mcp-stdio"]\nstartup_timeout_sec = 30')
    expect(mergedMl).not.toContain("old-arg-1")
    expect(mergedMl).not.toContain("old-arg-2")
    expect(mergedMl).not.toContain('type = "stdio"')
    const mlRepeat = await runCli(["setup", "--global", "--harnesses", "codex", "--json"], {
      homeDir: multilineTomlHome,
    })
    expect(mlRepeat.exitCode).toBe(0)
    expect(JSON.parse(mlRepeat.stdout).targets[0].action).toBe("unchanged")
  })
})
