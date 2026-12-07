import { afterEach, describe, expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import path from "node:path"
import ts from "typescript"
import { OpenCode } from "@opencode/client"
import type { Plugin } from "@opencode/plugin"
import { MCP_TOOL_DEFINITIONS } from "../src/core/index.ts"
import { buildMcpStdioServerConfig, runCli } from "../src/cli/index.ts"
import {
  DAEMON_API_VERSION,
  discoverDaemon,
  subscribeDaemonEvents,
  type DaemonConnectionInfo,
} from "../src/daemon/client.ts"
import { addIgnoredRepo, startControlPlaneDaemon } from "../src/daemon/index.ts"
import { queryHubSnapshot } from "../src/store/readonly.ts"
import * as opencodeSurface from "../src/surfaces/opencode.ts"
import plugin, {
  HIVEMIND_WARMUP_SYNTHETIC_SOURCE,
  MAX_HOP0_TOKENS,
  MAX_MAIN_WARMUP_TOKENS,
  MAX_SUBAGENT_WARMUP_TOKENS,
  STEWARD_OWNED_PROVIDERS,
  SUBSTRATE_ONBOARDING_ENTRY_KEY,
  buildHop0OrientationMarkdown,
  createPlugin,
  createWarmupPublisher,
  estimateTokens,
  extractPromptTaskHints,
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
  readonly autoStart?: boolean
  readonly enableInstructions?: boolean
  readonly initialMcpServers?: Readonly<Record<string, Record<string, unknown>>>
  readonly sessionProviders?: Readonly<Record<string, string>>
  readonly sessionInfos?: Readonly<
    Record<string, { readonly providerID?: string; readonly parentID?: string; readonly agent?: string }>
  >
  readonly customSessionGet?: (input: unknown) => Promise<unknown>
}) {
  const sessionHooks = new Map<string, (event: any) => Promise<void> | void>()
  const instructionPuts: Array<{ sessionID: string; key: string; value: string }> = []
  const instructionRemoves: Array<{ sessionID: string; key: string }> = []
  const syntheticCalls: Array<{
    sessionID: string
    text: string
    description?: string | null
    metadata?: Record<string, unknown>
    resume?: boolean | null
  }> = []
  const bufferedEvents: any[] = []
  const pendingResolvers: Array<(res: IteratorResult<any>) => void> = []
  const idleWaiters: Array<() => void> = []
  const sessionGetCalls: unknown[] = []
  const mcpServers = new Map<string, Record<string, unknown>>()
  const mcpTransforms: Array<(editor: any) => void> = []
  let mcpReloadCount = 0
  let mcpTransformDisposed = false
  let toolTransformCalls = 0

  const rebuildMcpServers = () => {
    mcpServers.clear()
    if (options.initialMcpServers) {
      for (const [name, cfg] of Object.entries(options.initialMcpServers)) {
        mcpServers.set(name, structuredClone(cfg))
      }
    }
    const editor = {
      list: () => [...mcpServers.entries()],
      get: (name: string) => mcpServers.get(name),
      set: (name: string, config: Record<string, unknown>) => {
        mcpServers.set(name, structuredClone(config))
      },
      update: (name: string, updater: (cfg: Record<string, unknown>) => void) => {
        const cur = mcpServers.get(name)
        if (cur) updater(cur)
      },
      remove: (name: string) => {
        mcpServers.delete(name)
      },
    }
    for (const fn of mcpTransforms) {
      fn(editor)
    }
  }

  const emitEvent = async (event: any) => {
    const waitUntilIdle = () =>
      new Promise<void>((resolve) => {
        if (pendingResolvers.length > 0 && bufferedEvents.length === 0) {
          resolve()
          return
        }
        const onIdle = () => {
          clearTimeout(timer)
          resolve()
        }
        const timer = setTimeout(() => {
          const idx = idleWaiters.indexOf(onIdle)
          if (idx >= 0) idleWaiters.splice(idx, 1)
          resolve()
        }, 5000)
        idleWaiters.push(onIdle)
      })

    const resolver = pendingResolvers.shift()
    if (resolver) {
      resolver({ value: event, done: false })
    } else {
      bufferedEvents.push(event)
    }
    await waitUntilIdle()
  }

  const ctxOptions: Record<string, unknown> = {}
  if (options.hivemindHome) ctxOptions.hivemindHome = options.hivemindHome
  if (options.autoStart !== undefined) ctxOptions.autoStart = options.autoStart

  const ctx = {
    options: ctxOptions,
    location: { project: { canonical: options.projectRoot }, worktree: options.projectRoot },
    mcp: {
      list: async () => Object.fromEntries(mcpServers.entries()),
      transform: async (fn: (editor: any) => void) => {
        mcpTransforms.push(fn)
        rebuildMcpServers()
        return {
          dispose: async () => {
            mcpTransformDisposed = true
            const idx = mcpTransforms.indexOf(fn)
            if (idx >= 0) mcpTransforms.splice(idx, 1)
            rebuildMcpServers()
          },
        }
      },
      reload: async () => {
        mcpReloadCount += 1
        rebuildMcpServers()
      },
    },
    tool: {
      transform: async () => {
        toolTransformCalls += 1
        return { dispose: async () => {} }
      },
    },
    session: {
      hook: async (name: string, fn: (event: any) => Promise<void> | void) => {
        sessionHooks.set(name, fn)
        return { dispose: async () => {} }
      },
      get: async (input: unknown) => {
        sessionGetCalls.push(input)
        if (options.customSessionGet) {
          return await options.customSessionGet(input)
        }
        if (typeof input !== "object" || input === null || typeof (input as { sessionID?: unknown }).sessionID !== "string") {
          throw new TypeError(`session.get requires { sessionID: string }, received ${typeof input}`)
        }
        const sessionID = (input as { sessionID: string }).sessionID
        const meta = options.sessionInfos?.[sessionID]
        const providerID = meta?.providerID ?? options.sessionProviders?.[sessionID]
        return {
          id: sessionID,
          ...(meta?.parentID ? { parentID: meta.parentID } : {}),
          ...(meta?.agent ? { agent: meta.agent } : {}),
          ...(providerID ? { model: { providerID } } : {}),
        }
      },
      synthetic: async (input: {
        sessionID: string
        text: string
        description?: string | null
        metadata?: Record<string, unknown>
        resume?: boolean | null
      }) => {
        syntheticCalls.push(input)
        return { id: `syn_${syntheticCalls.length}` }
      },
      ...(options.enableInstructions !== false
        ? {
            instructions: {
              entry: {
                put: async (entry: { sessionID: string; key: string; value: string }) => {
                  instructionPuts.push(entry)
                },
                remove: async (entry: { sessionID: string; key: string }) => {
                  instructionRemoves.push(entry)
                },
              },
            },
          }
        : {}),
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
                while (idleWaiters.length > 0) {
                  idleWaiters.shift()!()
                }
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

  return {
    ctx: ctx as unknown as Plugin.Context,
    sessionHooks,
    instructionPuts,
    instructionRemoves,
    syntheticCalls,
    emitEvent,
    sessionGetCalls,
    mcpServers,
    getMcpReloadCount: () => mcpReloadCount,
    isMcpTransformDisposed: () => mcpTransformDisposed,
    getToolTransformCalls: () => toolTransformCalls,
  }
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
  test("1. src/surfaces/opencode.ts & lib/opencode/* maintain narrow deps, zero regex ticket extraction, and exact 10 STEWARD_OWNED_PROVIDERS", () => {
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
      expect(content).not.toContain("TICKET_ID_HINT_RE")
      expect(content).not.toContain("SLICE_HINT_RE")
      expect(content).not.toContain("activeTicketId")
      expect(content).not.toContain("daemon/index")
      expect(content).not.toContain("lib/gui")
      expect(content).not.toContain("gui.tsx")
      expect(content).not.toContain("tool.transform")
      expect(content).not.toContain("hivemind_impact")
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
      "claude",
      "claude-acp",
      "claude-native",
      "cursor",
      "cursor-native",
      "devin",
      "devin-native",
      "github-copilot-acp",
    ])
    expect(STEWARD_OWNED_PROVIDERS.has("github-copilot")).toBe(false)
    expect(plugin.id).toBe("hivemind-substrate")
    expect(typeof createPlugin).toBe("function")
  })

  test("2. opencode surface: zero event.messages/system[0] mutation, exact { sessionID } EndpointSessionGet, skips 10 Steward providers (not github-copilot), no regex ticket hints, and registers 4 hivemind_* tools", async () => {
    const { repoDir } = createTempGitRepo()
    const hivemindHome = makeTempDir("hm-oc-home-")
    trackedDaemonHomes.push(hivemindHome)

    // Polyglot focusPaths extraction from structured prompt files & text without regex ticket extraction
    const polyglotHints = extractPromptTaskHints(
      {
        text: "Fix E32-03 with SHA-256 and ACP-V2-01 in cmd/server/main.go and internal/auth/token.rs (ignore https://example.com/a/b.html)",
        files: [
          { uri: `file://${repoDir}/src/calc.ts`, name: "src/calc.ts" },
          { uri: "pkg/worker/job.py" },
        ],
      },
      repoDir,
    )
    expect("activeTicketId" in polyglotHints).toBe(false)
    expect("activeSlice" in polyglotHints).toBe(false)
    expect(polyglotHints.focusPaths).toContain("src/calc.ts")
    expect(polyglotHints.focusPaths).toContain("pkg/worker/job.py")
    expect(polyglotHints.focusPaths).toContain("cmd/server/main.go")
    expect(polyglotHints.focusPaths).toContain("internal/auth/token.rs")
    expect(polyglotHints.focusPaths.some((p) => p.includes("example.com"))).toBe(false)

    // Stopped daemon degrades gracefully without throwing (even when auto-start fails offline)
    const offlinePlugin = createPlugin({
      ensureDaemonRunning: async () => {
        throw new Error("daemon offline in test")
      },
    })
    const offlineMock = createMockOpenCodeContext({
      projectRoot: repoDir,
      hivemindHome,
      sessionProviders: {
        ses_native: "anthropic",
        ses_copilot_firstparty: "github-copilot",
        "ses_steward_antigravity-native": "antigravity-native",
      },
    })
    const stopOffline = await offlinePlugin.setup(offlineMock.ctx)
    try {
      const contextHook = offlineMock.sessionHooks.get("context")!
      const promptHook = offlineMock.sessionHooks.get("prompt")!
      const compactionHook = offlineMock.sessionHooks.get("compaction")!

      // Zero ctx.tool.transform divergence; offline mcp.transform fails soft cleanly
      expect(offlineMock.getToolTransformCalls()).toBe(0)
      expect(offlineMock.mcpServers.has("hivemind")).toBe(false)
      expect(MCP_TOOL_DEFINITIONS.map((t) => t.name)).toEqual([
        "hivemind_orient",
        "hivemind_search",
        "hivemind_traverse",
        "hivemind_record",
      ])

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

      // Prompt triggers offline Hop-0 <= MAX_MAIN_WARMUP_TOKENS without regex-synthesized Ticket= lines
      await promptHook({ sessionID: "ses_native", prompt: "Implement E32-03 with SHA-256 and ACP-V2-01 in src/calc.ts" })
      expect(offlineMock.instructionPuts.length).toBe(1)
      expect(offlineMock.instructionPuts[0]!.key).toBe(SUBSTRATE_ONBOARDING_ENTRY_KEY)
      expect(estimateTokens(offlineMock.instructionPuts[0]!.value)).toBeLessThanOrEqual(MAX_MAIN_WARMUP_TOKENS)
      expect(offlineMock.instructionPuts[0]!.value).not.toContain("Ticket=")
      expect(offlineMock.instructionPuts[0]!.value).not.toContain("E32-03")
      expect(offlineMock.instructionPuts[0]!.value).not.toContain("SHA-256")
      expect(offlineMock.instructionPuts[0]!.value).not.toContain("ACP-V2-01")
      expect(offlineMock.instructionPuts[0]!.value).not.toContain("hivemind_impact")
      expect(offlineMock.instructionPuts[0]!.value).toContain("hivemind_search")
      expect(offlineMock.instructionPuts[0]!.value).toContain("hivemind_traverse")

      // Duplicate idle transition is deduplicated (no extra put)
      await offlineMock.emitEvent({ type: "session.idle", properties: { sessionID: "ses_native" } })
      expect(offlineMock.instructionPuts.length).toBe(1)

      // First-party OpenCode "github-copilot" is NOT skipped by Steward guard
      await promptHook({ sessionID: "ses_copilot_firstparty", prompt: "Check src/calc.ts" })
      expect(offlineMock.instructionPuts.length).toBe(2)
      expect(offlineMock.sessionGetCalls).toContainEqual({ sessionID: "ses_copilot_firstparty" })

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

      // Compaction yields via session.get({ sessionID }) Steward lookup even without prior context/prompt hooks
      const uncachedStewardComp = {
        sessionID: "ses_steward_antigravity-native",
        system: ["STEWARD_UNCACHED_SYS0"],
      }
      await compactionHook(uncachedStewardComp)
      expect(uncachedStewardComp.system).toEqual(["STEWARD_UNCACHED_SYS0"])
      expect(offlineMock.sessionGetCalls).toContainEqual({ sessionID: "ses_steward_antigravity-native" })

      // All 10 STEWARD_OWNED_PROVIDERS (including github-copilot-acp) are skipped on prompt, idle, and compaction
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
      // Still only the 2 puts from ses_native + ses_copilot_firstparty!
      expect(offlineMock.instructionPuts.length).toBe(2)
    } finally {
      await stopOffline?.()
    }
    expect(offlineMock.isMcpTransformDisposed()).toBe(true)

    // Real @opencode/client@2.4.4 EndpointSessionGet compatibility test
    const requestedSessionUrls: string[] = []
    const realClient = OpenCode.make({
      baseUrl: "http://127.0.0.1:4096",
      fetch: (async (input: RequestInfo | URL) => {
        const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
        requestedSessionUrls.push(urlStr)
        return Response.json({
          data: {
            id: "ses_real_steward_1",
            projectID: "prj_test",
            title: "Steward session",
            version: "2.4.4",
            model: { id: "gemini-4-neon", providerID: "antigravity-native" },
            cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: Date.now(), updated: Date.now() },
            location: { directory: repoDir },
          },
        })
      }) as typeof globalThis.fetch,
    })
    const realClientMock = createMockOpenCodeContext({
      projectRoot: repoDir,
      hivemindHome,
      autoStart: false,
      customSessionGet: (arg) => realClient.session.get(arg as Parameters<typeof realClient.session.get>[0]),
    })
    const stopRealClient = await plugin.setup(realClientMock.ctx)
    try {
      const compEvt = { sessionID: "ses_real_steward_1", system: ["REAL_CLIENT_SYS0"] }
      await realClientMock.sessionHooks.get("compaction")!(compEvt)
      expect(requestedSessionUrls).toEqual(["http://127.0.0.1:4096/api/session/ses_real_steward_1"])
      expect(compEvt.system).toEqual(["REAL_CLIENT_SYS0"])
    } finally {
      await stopRealClient?.()
    }

    // Now start live daemon + record a workstream & decision -> live Hop-0 pulls daemon warmup & ctx.mcp.transform wires loopback HTTP MCP
    const started = await runCli(["daemon", "start", "--json"], { hivemindHome })
    expect(started.exitCode).toBe(0)
    await runCli(["init", "--repo", repoDir, "--json"], { hivemindHome })
    await runCli(
      [
        "record",
        "--repo",
        repoDir,
        "--kind",
        "workstream",
        "--payload",
        JSON.stringify({ title: "Keep calculator pure and deterministic" }),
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
      expect(estimateTokens(hop0)).toBeLessThanOrEqual(MAX_MAIN_WARMUP_TOKENS)
      expect(hop0).toContain(path.basename(repoDir))
      expect(hop0).toContain("hivemind_search")
      expect(hop0).not.toContain("hivemind_impact")

      // ctx.mcp.transform registered loopback HTTP MCP server with exact 4 tools (zero ctx.tool.transform)
      expect(liveMock.getToolTransformCalls()).toBe(0)
      const mcpEntry = liveMock.mcpServers.get("hivemind") as
        | { type: string; url: string; headers: Record<string, string>; oauth: boolean; codemode: boolean }
        | undefined
      expect(mcpEntry).toBeDefined()
      expect(mcpEntry!.type).toBe("remote")
      expect(mcpEntry!.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
      expect(mcpEntry!.headers.Authorization).toMatch(/^Bearer .+/)
      expect(mcpEntry!.headers["X-Hivemind-Repo"]).toBe(repoDir)
      expect(mcpEntry!.oauth).toBe(false)
      expect(mcpEntry!.codemode).toBe(false)

      const listRes = await fetch(mcpEntry!.url, {
        method: "POST",
        headers: { ...mcpEntry!.headers, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      })
      expect(listRes.status).toBe(200)
      const listJson = (await listRes.json()) as { result: { tools: Array<{ name: string }> } }
      expect(listJson.result.tools.map((t) => t.name)).toEqual([
        "hivemind_orient",
        "hivemind_search",
        "hivemind_traverse",
        "hivemind_record",
      ])

      const callRes = await fetch(mcpEntry!.url, {
        method: "POST",
        headers: { ...mcpEntry!.headers, "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "hivemind_orient", arguments: { repo: repoDir } },
        }),
      })
      expect(callRes.status).toBe(200)
      const callJson = (await callRes.json()) as {
        result: { structuredContent: { ok: boolean; repo: string; summary_markdown: string } }
      }
      expect(callJson.result.structuredContent.ok).toBe(true)
      expect(callJson.result.structuredContent.repo).toBe(path.basename(repoDir))
      expect(callJson.result.structuredContent.summary_markdown).toContain("Session Warm-Up")

      // Native compaction appends to tail of system without mutating system[0] or messages
      const nativeComp = {
        sessionID: "ses_live",
        providerID: "openai",
        system: ["IMMUTABLE_SYS_0"] as Array<string | { type: "text"; text: string }>,
        messages: [{ id: "u1", type: "user", content: "hi" }],
      }
      await liveMock.sessionHooks.get("compaction")!(nativeComp)
      expect(nativeComp.system[0]).toBe("IMMUTABLE_SYS_0")
      expect(nativeComp.system.length).toBe(2)
      const appended = nativeComp.system[1] as { type: "text"; text: string }
      expect(appended.type).toBe("text")
      expect(estimateTokens(appended.text)).toBeLessThanOrEqual(1200)
    } finally {
      await stopLive?.()
    }
  })

  test("3. hivemind mcp-stdio omits 'type' for claude-agent-acp, auto-starts stopped daemon, and serves initialize/ping/tools/list/tools/call", async () => {
    const entry = buildMcpStdioServerConfig()
    expect(path.isAbsolute(entry.command)).toBe(true)
    expect(entry.args.slice(-1)).toEqual(["mcp-stdio"])
    expect("type" in entry).toBe(false)
    expect(entry.env?.PATH).toContain(path.join(process.env.HOME?.trim() || homedir(), ".bun", "bin"))
    expect(entry.env?.PATH).toContain("/usr/bin")

    // Regression B1: compiled-Bun process.execPath (e.g. ~/.opencode/bin/opencode) or symlink bun -> opencode
    // MUST NEVER be emitted as the launchd bun binary!
    const fakeBunHome = makeTempDir("hm-stdio-fakebun-")
    const fakeBunBin = path.join(fakeBunHome, ".bun", "bin", "bun")
    const fakeOpencodeBin = path.join(fakeBunHome, ".opencode", "bin", "opencode")
    const fakeSymlinkBun = path.join(fakeBunHome, "symlink-dir", "bun")
    mkdirSync(path.dirname(fakeBunBin), { recursive: true })
    mkdirSync(path.dirname(fakeOpencodeBin), { recursive: true })
    mkdirSync(path.dirname(fakeSymlinkBun), { recursive: true })
    writeFileSync(fakeBunBin, "#!/bin/sh\n", "utf8")
    writeFileSync(fakeOpencodeBin, "#!/bin/sh\n", "utf8")
    symlinkSync(fakeOpencodeBin, fakeSymlinkBun)

    const origExecPathDesc = Object.getOwnPropertyDescriptor(process, "execPath")
    try {
      Object.defineProperty(process, "execPath", { value: fakeOpencodeBin, configurable: true, writable: true })
      const cfgFromCompiled = buildMcpStdioServerConfig({ homeDir: fakeBunHome })
      expect(cfgFromCompiled.command).toBe(realpathSync(fakeBunBin))
      expect(cfgFromCompiled.command).not.toBe(realpathSync(fakeOpencodeBin))

      Object.defineProperty(process, "execPath", { value: fakeSymlinkBun, configurable: true, writable: true })
      const cfgFromSymlink = buildMcpStdioServerConfig({ homeDir: fakeBunHome })
      expect(cfgFromSymlink.command).toBe(realpathSync(fakeBunBin))
    } finally {
      if (origExecPathDesc) {
        Object.defineProperty(process, "execPath", origExecPathDesc)
      }
    }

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
      "hivemind_search",
      "hivemind_traverse",
      "hivemind_record",
    ])
    expect(listResp.result.tools[0]!._meta?.["antigravity/alwaysLoad"]).toBeUndefined()
    expect(listResp.result.tools.every((t) => t._meta?.["antigravity/alwaysLoad"] === undefined)).toBe(true)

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
    const isolatedHome = makeTempDir("hm-cli-userhome-")
    const hivemindHome = makeTempDir("hm-cli-daemon-")
    trackedDaemonHomes.push(hivemindHome)
    const { repoDir, headSha } = createTempGitRepo("hm-cli-daemon-repo-")
    const prevHome = process.env.HOME
    process.env.HOME = isolatedHome
    try {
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

    // ingest-map routes through live daemon POST /api/projects/:id/ingest-map without restarting daemon
    const beforeIngestDaemon = await discoverDaemon({ homeDir: hivemindHome })
    expect(beforeIngestDaemon).not.toBeNull()
    const beforeIngestPid = beforeIngestDaemon!.pid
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
    const ingestJson = JSON.parse(ingestRes.stdout) as { via_daemon: boolean; daemon_restarted: boolean }
    expect(ingestJson.via_daemon).toBe(true)
    expect(ingestJson.daemon_restarted).toBe(false)
    const afterIngestDaemon = await discoverDaemon({ homeDir: hivemindHome })
    expect(afterIngestDaemon).not.toBeNull()
    expect(afterIngestDaemon!.pid).toBe(beforeIngestPid)

    // rebuild quiesces live daemon via daemon.lock, replaces SQLite, restores portable decisions, and restarts daemon
    const prevPid = afterIngestDaemon!.pid
    const rebuildRes = await runCli(["rebuild", "--repo", repoDir, "--json"], {
      hivemindHome,
      homeDir: isolatedHome,
    })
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
    expect(hub.project?.init_stage).toBe("B_enriched")
    expect(hub.modules.some((m) => m.name === "calc-domain" && m.source === "agent_enriched")).toBe(true)
    expect(hub.notes.some((n) => n.kind === "decision" && n.summary.includes("live daemon"))).toBe(true)

    // daemon stop cleans up daemon.lock & daemon.json
    const stopRes = await runCli(["daemon", "stop", "--json"], { hivemindHome })
    expect(stopRes.exitCode).toBe(0)
    expect(JSON.parse(stopRes.stdout).stopped).toBe(true)
    expect(existsSync(path.join(hivemindHome, "daemon.lock"))).toBe(false)
    expect(existsSync(path.join(hivemindHome, "daemon.json"))).toBe(false)
    } finally {
      if (prevHome === undefined) delete process.env.HOME
      else process.env.HOME = prevHome
    }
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
    const checkRes = await runCli(["setup", "--global", "--all", "--check", "--json"], { homeDir: fakeHome })
    expect(checkRes.exitCode).toBe(0)
    const checkJson = JSON.parse(checkRes.stdout) as { targets: Array<{ up_to_date: boolean; path: string }> }
    expect(checkJson.targets.every((t) => t.up_to_date === false)).toBe(true)
    expect(existsSync(path.join(fakeHome, ".codex", "config.toml.bak"))).toBe(false)

    // First setup --global --all writes merged configs + .bak backups
    const firstSetup = await runCli(["setup", "--global", "--all", "--json"], { homeDir: fakeHome })
    expect(firstSetup.exitCode).toBe(0)
    const firstJson = JSON.parse(firstSetup.stdout) as {
      opencode_untouched: boolean
      targets: Array<{ harness: string; kind: string; action: string; path: string; backup_path?: string }>
    }
    expect(firstJson.opencode_untouched).toBe(true)
    expect(readFileSync(opencodePath, "utf8")).toBe(sentinelOpencode)

    const seededPaths = new Set([
      path.join(fakeHome, ".gemini", "config", "mcp_config.json"),
      path.join(fakeHome, ".gemini", "config", "hooks.json"),
      path.join(fakeHome, ".cursor", "mcp.json"),
      path.join(fakeHome, ".claude.json"),
      path.join(fakeHome, ".claude", "settings.json"),
      path.join(fakeHome, ".codex", "config.toml"),
    ])
    const newlyInstalledPaths = new Set([
      path.join(fakeHome, ".cursor", "hooks.json"),
      path.join(fakeHome, ".config", "devin", "mcp_config.json"),
    ])

    expect(new Set(firstJson.targets.map((t) => t.path))).toEqual(
      new Set([...seededPaths, ...newlyInstalledPaths]),
    )
    for (const target of firstJson.targets) {
      if (seededPaths.has(target.path)) {
        expect(target.action).toBe("updated")
        expect(target.backup_path).toBe(`${target.path}.bak`)
        expect(existsSync(target.backup_path!)).toBe(true)
      } else {
        expect(newlyInstalledPaths.has(target.path)).toBe(true)
        expect(target.action).toBe("installed")
        expect(target.backup_path).toBeUndefined()
        expect(existsSync(target.path)).toBe(true)
      }
    }

    // Verify merged contents preserve existing config + launchd-safe stdio entries without "type"
    const geminiMcp = JSON.parse(readFileSync(path.join(fakeHome, ".gemini", "config", "mcp_config.json"), "utf8"))
    expect(geminiMcp.mcpServers.context7).toBeDefined()
    expect(path.isAbsolute(geminiMcp.mcpServers.hivemind.command)).toBe(true)
    expect(geminiMcp.mcpServers.hivemind.args.slice(-1)).toEqual(["mcp-stdio"])
    expect(geminiMcp.mcpServers.hivemind.env?.PATH).toContain(path.join(fakeHome, ".bun", "bin"))
    expect(geminiMcp.mcpServers.hivemind.env?.PATH).toContain("/usr/bin")
    expect("type" in geminiMcp.mcpServers.hivemind).toBe(false)

    const geminiHooks = JSON.parse(readFileSync(path.join(fakeHome, ".gemini", "config", "hooks.json"), "utf8"))
    expect(geminiHooks["opencode-references-discovery"].SessionStart.length).toBe(1)
    expect(geminiHooks["hivemind-substrate"].SessionStart[0].command).toContain("hook antigravity")

    const cursorMcp = JSON.parse(readFileSync(path.join(fakeHome, ".cursor", "mcp.json"), "utf8"))
    expect(cursorMcp.mcpServers.existing).toBeDefined()
    expect(path.isAbsolute(cursorMcp.mcpServers.hivemind.command)).toBe(true)
    expect("type" in cursorMcp.mcpServers.hivemind).toBe(false)

    const cursorHooks = JSON.parse(readFileSync(path.join(fakeHome, ".cursor", "hooks.json"), "utf8"))
    expect(cursorHooks.hooks.afterFileEdit[0].command).toContain("hook cursor")

    const devinMcp = JSON.parse(readFileSync(path.join(fakeHome, ".config", "devin", "mcp_config.json"), "utf8"))
    expect(path.isAbsolute(devinMcp.mcpServers.hivemind.command)).toBe(true)
    expect(devinMcp.mcpServers.hivemind.args.slice(-1)).toEqual(["mcp-stdio"])
    expect("type" in devinMcp.mcpServers.hivemind).toBe(false)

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
    expect(codexToml).toContain('"mcp-stdio"]')
    expect(codexToml).toContain("env = { PATH = ")
    expect(codexToml).not.toContain('type = "stdio"')

    // Second run is strictly idempotent and marks all targets up_to_date
    const secondSetup = await runCli(["setup", "--global", "--all", "--json"], { homeDir: fakeHome })
    expect(secondSetup.exitCode).toBe(0)
    const secondJson = JSON.parse(secondSetup.stdout) as {
      opencode_untouched: boolean
      targets: Array<{ action: string; up_to_date: boolean }>
    }
    expect(secondJson.opencode_untouched).toBe(true)
    expect(secondJson.targets.every((t) => t.action === "unchanged" && t.up_to_date === true)).toBe(true)
    expect(readFileSync(opencodePath, "utf8")).toBe(sentinelOpencode)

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
    expect(mergedMl).toContain('[mcp_servers.hivemind]\ncommand = "')
    expect(mergedMl).toContain('"mcp-stdio"]\nenv = { PATH = ')
    expect(mergedMl).toContain("\nstartup_timeout_sec = 30")
    expect(mergedMl).not.toContain("old-arg-1")
    expect(mergedMl).not.toContain("old-arg-2")
    expect(mergedMl).not.toContain('type = "stdio"')
    const mlRepeat = await runCli(["setup", "--global", "--harnesses", "codex", "--json"], {
      homeDir: multilineTomlHome,
    })
    expect(mlRepeat.exitCode).toBe(0)
    expect(JSON.parse(mlRepeat.stdout).targets[0].action).toBe("unchanged")
  })

  test("6. E44-03: non-blocking ctx.mcp.transform + reload on ready/rotation, user hivemind config preserved, dual main/subagent warmup & ctx.session.synthetic fallback with dedup", async () => {
    const { repoDir } = createTempGitRepo("hm-e44-03-")

    // 1. Non-blocking daemon start -> ctx.mcp.reload() -> port/token rotation
    let currentConn: DaemonConnectionInfo | null = null
    let resolveEnsure!: (conn: DaemonConnectionInfo) => void
    const ensurePromise = new Promise<DaemonConnectionInfo>((resolve) => {
      resolveEnsure = resolve
    })
    const asyncPlugin = createPlugin({
      discoverDaemon: async () => currentConn,
      ensureDaemonRunning: async () => await ensurePromise,
    })
    const asyncHome = makeTempDir("hm-e44-03-async-")
    const asyncMock = createMockOpenCodeContext({
      projectRoot: repoDir,
      hivemindHome: asyncHome,
      sessionProviders: { ses_rot: "anthropic" },
    })

    const t0 = Date.now()
    const stopAsync = await asyncPlugin.setup(asyncMock.ctx)
    try {
      expect(Date.now() - t0).toBeLessThan(250)
      expect(asyncMock.mcpServers.has("hivemind")).toBe(false)
      expect(asyncMock.getMcpReloadCount()).toBe(0)

      // Daemon finishes starting asynchronously -> triggers ctx.mcp.reload()
      currentConn = {
        pid: 1001,
        host: "127.0.0.1",
        port: 41001,
        tokenFile: "/tmp/token",
        token: "tok_v1",
        baseUrl: "http://127.0.0.1:41001",
        version: "0.4.0",
        apiVersion: 2,
        capabilities: [],
        startedAt: Date.now(),
      }
      resolveEnsure(currentConn)
      const deadline = Date.now() + 2000
      while (asyncMock.getMcpReloadCount() < 1 && Date.now() < deadline) {
        await Bun.sleep(10)
      }
      expect(asyncMock.getMcpReloadCount()).toBe(1)
      expect(asyncMock.mcpServers.get("hivemind")).toEqual({
        type: "remote",
        url: "http://127.0.0.1:41001/mcp",
        headers: { Authorization: "Bearer tok_v1", "X-Hivemind-Repo": repoDir },
        oauth: false,
        codemode: false,
      })

      // Port + token rotate -> lifecycle hook discovers rotated connection and triggers ctx.mcp.reload()
      currentConn = {
        ...currentConn,
        pid: 1002,
        port: 42002,
        token: "tok_v2",
        baseUrl: "http://127.0.0.1:42002",
      }
      await asyncMock.sessionHooks.get("prompt")!({
        sessionID: "ses_rot",
        providerID: "anthropic",
        prompt: "Check src/calc.ts",
      })
      expect(asyncMock.getMcpReloadCount()).toBe(2)
      expect(asyncMock.mcpServers.get("hivemind")).toEqual({
        type: "remote",
        url: "http://127.0.0.1:42002/mcp",
        headers: { Authorization: "Bearer tok_v2", "X-Hivemind-Repo": repoDir },
        oauth: false,
        codemode: false,
      })
    } finally {
      await stopAsync?.()
    }

    // 2. Respect existing user editor.get("hivemind") configuration
    const userOverridePlugin = createPlugin({
      discoverDaemon: async () => ({
        pid: 2001,
        host: "127.0.0.1",
        port: 43003,
        tokenFile: "/tmp/token",
        token: "tok_override",
        baseUrl: "http://127.0.0.1:43003",
        version: "0.4.0",
        apiVersion: 2,
        capabilities: [],
        startedAt: Date.now(),
      }),
    })
    const userCustomConfig = {
      type: "remote",
      url: "http://127.0.0.1:59999/mcp",
      headers: { Authorization: "Bearer user-custom-token" },
      oauth: false,
      codemode: true,
    }
    const overrideMock = createMockOpenCodeContext({
      projectRoot: repoDir,
      initialMcpServers: { hivemind: userCustomConfig },
    })
    const stopOverride = await userOverridePlugin.setup(overrideMock.ctx)
    try {
      expect(overrideMock.mcpServers.get("hivemind")).toEqual(userCustomConfig)
      await overrideMock.ctx.mcp.reload()
      expect(overrideMock.mcpServers.get("hivemind")).toEqual(userCustomConfig)
    } finally {
      await stopOverride?.()
    }

    // 3. Dual Main vs Subagent Warm-Up + ctx.session.synthetic({ resume: false, metadata: { source: "hivemind_warmup" } }) + dedup
    const hivemindHome = makeTempDir("hm-e44-03-home-")
    trackedDaemonHomes.push(hivemindHome)
    const started = await runCli(["daemon", "start", "--json"], { hivemindHome })
    expect(started.exitCode).toBe(0)
    await runCli(["init", "--repo", repoDir, "--json"], { hivemindHome })
    await runCli(
      [
        "ingest-map",
        "--repo",
        repoDir,
        "--stdin",
        "--json",
      ],
      {
        hivemindHome,
        stdinText: JSON.stringify({
          modules: [
            {
              root_path: "src",
              name: "calc-core",
              kind: "domain",
              language_primary: "typescript",
              entrypoints: ["src/calc.ts"],
              test_commands: ["bun test test/calc.test.ts"],
            },
          ],
        }),
      },
    )
    await runCli(
      [
        "record",
        "--repo",
        repoDir,
        "--kind",
        "pattern",
        "--payload",
        JSON.stringify({
          symptom: "sum overflows",
          root_cause: "missing clamp",
          fix_rule: "Validate calc inputs in src/calc.ts before summing",
          category: "contract",
        }),
        "--json",
      ],
      { hivemindHome },
    )

    const v2HeadMock = createMockOpenCodeContext({
      projectRoot: repoDir,
      hivemindHome,
      enableInstructions: false,
      sessionInfos: {
        ses_main_1: { providerID: "anthropic" },
        ses_sub_1: { providerID: "anthropic", parentID: "ses_main_1", agent: "executor" },
        ses_steward_1: { providerID: "claude-acp", parentID: "ses_main_1", agent: "executor" },
      },
    })
    const stopV2 = await plugin.setup(v2HeadMock.ctx)
    try {
      // Main session start via session.created -> synthetic fallback
      await v2HeadMock.emitEvent({
        type: "session.created",
        data: { sessionID: "ses_main_1", model: { providerID: "anthropic" } },
      })
      expect(v2HeadMock.instructionPuts.length).toBe(0)
      expect(v2HeadMock.syntheticCalls.length).toBe(1)
      const mainCall = v2HeadMock.syntheticCalls[0]!
      expect(mainCall.sessionID).toBe("ses_main_1")
      expect(mainCall.resume).toBe(false)
      expect(mainCall.metadata?.source).toBe(HIVEMIND_WARMUP_SYNTHETIC_SOURCE)
      expect(mainCall.metadata?.mode).toBe("main")
      expect(estimateTokens(mainCall.text)).toBeLessThanOrEqual(MAX_MAIN_WARMUP_TOKENS)
      expect(mainCall.text).toContain("# Session Warm-Up:")
      expect(mainCall.text).not.toContain("hivemind_impact")
      expect(mainCall.text).toContain("hivemind_search")

      // Duplicate prompt + idle on ses_main_1 with unchanged (sessionID, stage, warmUpFingerprint) -> deduplicated
      await v2HeadMock.sessionHooks.get("prompt")!({ sessionID: "ses_main_1", prompt: "Inspect repository" })
      await v2HeadMock.emitEvent({ type: "session.idle", properties: { sessionID: "ses_main_1" } })
      expect(v2HeadMock.syntheticCalls.length).toBe(1)

      // Compaction transition -> stage="compaction" refreshes warm-up once
      const compEvt = { sessionID: "ses_main_1", system: ["SYS0"] }
      await v2HeadMock.sessionHooks.get("compaction")!(compEvt)
      expect(v2HeadMock.syntheticCalls.length).toBe(2)
      expect(v2HeadMock.syntheticCalls[1]!.resume).toBe(false)
      expect(v2HeadMock.syntheticCalls[1]!.metadata?.source).toBe(HIVEMIND_WARMUP_SYNTHETIC_SOURCE)
      expect(v2HeadMock.syntheticCalls[1]!.metadata?.stage).toBe("compaction")

      // Subagent session detected via parentID + agent -> subagent warm-up <= 450 tok
      await v2HeadMock.emitEvent({
        type: "session.created",
        data: { sessionID: "ses_sub_1", parentID: "ses_main_1", agent: "executor" },
      })
      expect(v2HeadMock.syntheticCalls.length).toBe(3)
      const subCall = v2HeadMock.syntheticCalls[2]!
      expect(subCall.sessionID).toBe("ses_sub_1")
      expect(subCall.resume).toBe(false)
      expect(subCall.metadata?.source).toBe(HIVEMIND_WARMUP_SYNTHETIC_SOURCE)
      expect(subCall.metadata?.mode).toBe("subagent")
      expect(subCall.metadata?.role).toBe("executor")
      expect(estimateTokens(subCall.text)).toBeLessThanOrEqual(MAX_SUBAGENT_WARMUP_TOKENS)
      expect(subCall.text).toContain("# Subagent Warm-Up (executor)")
      expect(subCall.text).toContain("Validate calc inputs")
      expect(subCall.text).not.toContain("hivemind_impact")

      // Steward subagent is still skipped completely
      await v2HeadMock.emitEvent({
        type: "session.created",
        data: { sessionID: "ses_steward_1", parentID: "ses_main_1", agent: "executor" },
      })
      expect(v2HeadMock.syntheticCalls.length).toBe(3)
    } finally {
      await stopV2?.()
    }

    // 4. Unit check for createWarmupPublisher dedup across (sessionID, stage, warmUpFingerprint) & buildHop0OrientationMarkdown 4-tool line
    const synths: Array<{ sessionID: string; resume?: boolean | null; metadata?: Record<string, unknown> }> = []
    const warmupPub = createWarmupPublisher({
      synthetic: async (input) => {
        synths.push(input)
      },
    })
    const r1 = await warmupPub.publish({ sessionID: "s1", stage: "research", value: "Warmup A" })
    const r2 = await warmupPub.publish({ sessionID: "s1", stage: "research", value: "Warmup A" })
    const r3 = await warmupPub.publish({ sessionID: "s1", stage: "implement", value: "Warmup A" })
    const r4 = await warmupPub.publish({ sessionID: "s1", stage: "implement", value: "Warmup B" })
    expect(r1.published).toBe(true)
    expect(r1.channel).toBe("synthetic")
    expect(r2.published).toBe(false)
    expect(r2.reason).toBe("deduplicated")
    expect(r3.published).toBe(true)
    expect(r4.published).toBe(true)
    expect(synths.length).toBe(3)
    expect(synths.every((s) => s.resume === false && s.metadata?.source === HIVEMIND_WARMUP_SYNTHETIC_SOURCE)).toBe(true)

    const offlineSub = buildHop0OrientationMarkdown({
      projectRoot: repoDir,
      orient: null,
      mode: "subagent",
      role: "reviewer",
      hints: { focusPaths: ["src/calc.ts"] },
    })
    expect(offlineSub.markdown).toContain("Subagent Warm-Up (reviewer)")
    expect(offlineSub.markdown).toContain("hivemind_orient")
    expect(offlineSub.markdown).toContain("hivemind_search")
    expect(offlineSub.markdown).toContain("hivemind_traverse")
    expect(offlineSub.markdown).toContain("hivemind_record")
    expect(offlineSub.markdown).not.toContain("hivemind_impact")
  })

  test("E46-04 Step 7: sessionLookedUp provider race fix, >1s cold orient tolerance, dead exports removed, mcp-stdio repo '.' & plain-NL skills", async () => {
    const hivemindHome = makeTempDir("hm-e46-s7-home-")
    trackedDaemonHomes.push(hivemindHome)
    const { repoDir } = createTempGitRepo("hm-e46-s7-repo-")

    // 1. Dead unused exports removed from src/surfaces/opencode.ts
    const exportedKeys = new Set(Object.keys(opencodeSurface))
    expect(exportedKeys.has("publishOnboardingEntry")).toBe(false)
    expect(exportedKeys.has("createOnboardingPublisher")).toBe(false)
    expect(exportedKeys.has("applyCompactionYieldGuard")).toBe(false)

    // 2. sessionLookedUp provider-resolution race: Turn 1 has unresolved provider -> Turn 2 resolves Steward provider -> MUST re-check and SKIP!
    let providerResolved = false
    let sessionGetCalls = 0
    const raceMock = createMockOpenCodeContext({
      projectRoot: repoDir,
      hivemindHome,
      autoStart: false,
      enableInstructions: true,
      customSessionGet: async () => {
        sessionGetCalls += 1
        return providerResolved ? { model: { providerID: "antigravity" } } : {}
      },
    })
    const stopRace = await createPlugin({
      autoStart: false,
      discoverDaemon: async () => null,
    }).setup(raceMock.ctx)
    try {
      await raceMock.sessionHooks.get("prompt")!({
        sessionID: "ses_race_1",
        prompt: "Initial prompt before provider resolves",
      })
      expect(sessionGetCalls).toBe(1)
      const countAfterTurn1 = raceMock.instructionPuts.length
      expect(countAfterTurn1).toBe(1)
      // Fallback markdown must not falsely say "(daemon offline)"
      expect(raceMock.instructionPuts[0]!.value).not.toContain("(daemon offline)")

      // Provider resolves to Steward-owned "antigravity" on Turn 2
      providerResolved = true
      await raceMock.sessionHooks.get("prompt")!({
        sessionID: "ses_race_1",
        prompt: "Second prompt touching src/calc.ts",
      })
      expect(sessionGetCalls).toBeGreaterThanOrEqual(2)
      expect(raceMock.instructionPuts.length).toBe(countAfterTurn1)

      // Compaction also yields for the now-resolved Steward session
      const compEvt = {
        sessionID: "ses_race_1",
        system: ["SYS_0"] as Array<string | { type: "text"; text: string }>,
      }
      await raceMock.sessionHooks.get("compaction")!(compEvt)
      expect(compEvt.system).toEqual(["SYS_0"])
    } finally {
      await stopRace?.()
    }

    // 3. Cold Turn-1 orient >1s (e.g. 1,250ms) does NOT time out at the old 1,000ms cliff!
    const slowServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === "/health") {
          return new Response(JSON.stringify({ ok: true, pid: process.pid, version: "test" }), {
            headers: { "content-type": "application/json" },
          })
        }
        if (url.pathname === "/mcp") {
          await Bun.sleep(1_250)
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              result: {
                structuredContent: {
                  ok: true,
                  repo: "slow-demo",
                  branch: "main",
                  head_sha: "abcdef123456",
                  summary_markdown: "## Session Warm-Up · `slow-demo`\n- Ready after cold index",
                },
              },
            }),
            { headers: { "content-type": "application/json" } },
          )
        }
        return new Response("not found", { status: 404 })
      },
    })
    try {
      const slowPort = slowServer.port ?? 0
      const slowConn: DaemonConnectionInfo = {
        host: "127.0.0.1",
        port: slowPort,
        baseUrl: `http://127.0.0.1:${slowPort}`,
        token: "test-token",
        tokenFile: path.join(hivemindHome, "token"),
        pid: process.pid,
        version: "test",
        apiVersion: 2,
        capabilities: [],
        startedAt: Date.now(),
      }
      // Write daemon descriptor + token so callMcpTool uses the slow server
      writeFileSync(
        path.join(hivemindHome, "daemon.json"),
        JSON.stringify({ host: "127.0.0.1", port: slowPort, pid: process.pid, version: "test" }),
      )
      writeFileSync(path.join(hivemindHome, "token"), "test-token")

      const slowOrient = await opencodeSurface.fetchDaemonOrientSafe({
        projectRoot: repoDir,
        homeDir: hivemindHome,
        discoverDaemon: async () => slowConn,
      })
      expect(slowOrient).not.toBeNull()
      expect(slowOrient?.repo).toBe("slow-demo")
      expect(slowOrient?.summary_markdown).toContain("Ready after cold index")
    } finally {
      slowServer.stop(true)
      rmSync(path.join(hivemindHome, "daemon.json"), { force: true })
      rmSync(path.join(hivemindHome, "token"), { force: true })
    }

    // 4. mcp-stdio resolves `repo: "."` from client CWD + live-daemon Antigravity hook emits 0 "undefined"
    const stdioHome = makeTempDir("hm-e46-s7-stdio-")
    trackedDaemonHomes.push(stdioHome)
    const stdioReq =
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "hivemind_orient", arguments: { repo: "." } },
      }) + "\n"
    const stdioProc = Bun.spawnSync([CLI_ENTRY, "mcp-stdio", "--hivemind-home", stdioHome], {
      cwd: repoDir,
      stdin: Buffer.from(stdioReq, "utf8"),
      stdout: "pipe",
      stderr: "pipe",
    })
    expect(stdioProc.exitCode).toBe(0)
    const stdioParsed = JSON.parse(stdioProc.stdout.toString("utf8").trim()) as {
      result?: { structuredContent?: { ok?: boolean; repo?: string } }
    }
    expect(stdioParsed.result?.structuredContent?.ok).toBe(true)
    expect(stdioParsed.result?.structuredContent?.repo).toBe(path.basename(repoDir))

    // Live daemon is now running in stdioHome: verify Antigravity hook parses E4 orient with 0 "undefined"
    const liveAgyHook = await runCli(["hook", "antigravity"], {
      hivemindHome: stdioHome,
      stdinText: JSON.stringify({ workspacePaths: [repoDir] }),
    })
    expect(liveAgyHook.exitCode).toBe(0)
    expect(liveAgyHook.stdout).toContain("<hivemind_orient>")
    expect(liveAgyHook.stdout).not.toContain("undefined")

    // 5. All 4 bundled skills use plain natural English (ZERO Palace/Stage/Tier/EQL jargon!)
    const bannedJargon = [
      /Palace Wings/i,
      /vector palace/i,
      /\bRooms,\s+and\s+Halls\b/i,
      /\bStage A\+B\b/i,
      /\bTier 0\s*->\s*Tier 1\b/i,
      /\bEQL-3\b/i,
    ]
    for (const skillName of [
      "hivemind-workflow-init",
      "hivemind-project-init",
      "hivemind-breakdown-and-spec",
      "hivemind-loop-and-memory",
    ]) {
      const content = readFileSync(path.join(REPO_ROOT, "skills", skillName, "SKILL.md"), "utf8")
      expect(content.length).toBeGreaterThan(200)
      for (const re of bannedJargon) {
        expect(content).not.toMatch(re)
      }
    }
  })

  test("E46-04 Rem-S7: WarmupPublisher deduplicates concurrent publish(), monotonic generation prevents stale overwrite, compaction warmup catches errors & teardown suppresses iterator.return() rejections", async () => {
    // 1. Concurrent publish() calls with identical payload NEVER double-inject synthetic messages
    let syntheticCount = 0
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const pub = createWarmupPublisher({
      synthetic: async () => {
        syntheticCount += 1
        await firstGate
      },
    })
    const p1 = pub.publish({ sessionID: "ses_conc", stage: "implement", value: "Same warmup payload" })
    const p2 = pub.publish({ sessionID: "ses_conc", stage: "implement", value: "Same warmup payload" })
    releaseFirst()
    const [res1, res2] = await Promise.all([p1, p2])
    expect(syntheticCount).toBe(1)
    expect(res1.published).toBe(true)
    expect(res2.published).toBe(false)
    expect(res2.reason).toBe("deduplicated")

    // 2. Slower session.created warmup NEVER overwrites newer prompt-scoped instructions.entry.put
    const { repoDir } = createTempGitRepo("hm-rem-s7-race-")
    const hivemindHome = makeTempDir("hm-rem-s7-home-")
    let resolveSlowCreated!: () => void
    const slowCreatedGate = new Promise<void>((resolve) => {
      resolveSlowCreated = resolve
    })
    const raceServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === "/health") {
          return new Response(JSON.stringify({ ok: true, pid: process.pid, version: "test" }), {
            headers: { "content-type": "application/json" },
          })
        }
        if (url.pathname === "/mcp") {
          const rpc = (await req.json()) as { id?: number; params?: { arguments?: { prompt_hint?: string } } }
          const hasHint = Boolean(rpc.params?.arguments?.prompt_hint)
          if (!hasHint) {
            await slowCreatedGate
          }
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: rpc.id ?? 1,
              result: {
                structuredContent: {
                  ok: true,
                  repo: "race-demo",
                  branch: "main",
                  head_sha: "abcdef123456",
                  summary_markdown: hasHint
                    ? "## Session Warm-Up\n- FRESH_PROMPT_SCOPED_WARMUP src/calc.ts"
                    : "## Session Warm-Up\n- STALE_SESSION_CREATED_WARMUP",
                },
              },
            }),
            { headers: { "content-type": "application/json" } },
          )
        }
        return new Response("not found", { status: 404 })
      },
    })
    const racePort = raceServer.port ?? 0
    const raceConn: DaemonConnectionInfo = {
      host: "127.0.0.1",
      port: racePort,
      baseUrl: `http://127.0.0.1:${racePort}`,
      token: "race-tok",
      tokenFile: path.join(hivemindHome, "token"),
      pid: process.pid,
      version: "test",
      apiVersion: 2,
      capabilities: [],
      startedAt: Date.now(),
    }
    writeFileSync(
      path.join(hivemindHome, "daemon.json"),
      JSON.stringify({ host: "127.0.0.1", port: racePort, pid: process.pid, version: "test" }),
    )
    writeFileSync(path.join(hivemindHome, "token"), "race-tok")

    const orderMock = createMockOpenCodeContext({
      projectRoot: repoDir,
      hivemindHome,
      enableInstructions: true,
      sessionProviders: { ses_order: "anthropic" },
    })
    const stopOrder = await createPlugin({
      autoStart: false,
      discoverDaemon: async () => raceConn,
    }).setup(orderMock.ctx)
    try {
      const createdPromise = orderMock.emitEvent({
        type: "session.created",
        data: { sessionID: "ses_order", model: { providerID: "anthropic" } },
      })
      await Bun.sleep(25)
      await orderMock.sessionHooks.get("prompt")!({
        sessionID: "ses_order",
        providerID: "anthropic",
        prompt: "Fix src/calc.ts overflow edge case",
      })
      expect(orderMock.instructionPuts.length).toBe(1)
      expect(orderMock.instructionPuts[0]!.value).toContain("FRESH_PROMPT_SCOPED_WARMUP")

      resolveSlowCreated()
      await createdPromise
      await Bun.sleep(25)
      expect(orderMock.instructionPuts.length).toBe(1)
      expect(orderMock.instructionPuts[0]!.value).toContain("FRESH_PROMPT_SCOPED_WARMUP")
      expect(orderMock.instructionPuts[0]!.value).not.toContain("STALE_SESSION_CREATED_WARMUP")
    } finally {
      await stopOrder?.()
      raceServer.stop(true)
      rmSync(path.join(hivemindHome, "daemon.json"), { force: true })
      rmSync(path.join(hivemindHome, "token"), { force: true })
    }

    // 3. Compaction hook catches publishWarmupForSession errors and teardown catches rejecting iterator.return()
    const compMock = createMockOpenCodeContext({
      projectRoot: repoDir,
      hivemindHome,
      enableInstructions: true,
      sessionProviders: { ses_comp_err: "anthropic" },
    })
    const origEntry = (compMock.ctx.session as unknown as { instructions?: { entry?: { put: () => Promise<void> } } }).instructions?.entry
    if (origEntry) {
      origEntry.put = async () => {
        throw new Error("simulated entry.put outage")
      }
    }
    ;(compMock.ctx as unknown as { event: { subscribe: () => AsyncIterable<unknown> } }).event = {
      subscribe: () => ({
        [Symbol.asyncIterator]: () => ({
          next: () => new Promise<IteratorResult<unknown>>(() => {}),
          return: () => Promise.reject(new Error("simulated iterator teardown rejection")),
        }),
      }),
    }
    const stopComp = await createPlugin({
      autoStart: false,
      discoverDaemon: async () => null,
    }).setup(compMock.ctx)
    const compEvt = { sessionID: "ses_comp_err", system: ["SYS0"] as Array<string | { type: "text"; text: string }> }
    await expect(compMock.sessionHooks.get("compaction")!(compEvt)).resolves.toBeUndefined()
    expect(compEvt.system.length).toBe(2)
    await expect(Promise.resolve(stopComp?.())).resolves.toBeUndefined()
  })

  test("B3: session.created defers unknown provider, mid-session Steward switch calls entry.remove, and compaction receives real orient pitfalls", async () => {
    const hivemindHome = makeTempDir("hm-lane-a-b3-home-")
    trackedDaemonHomes.push(hivemindHome)
    const { repoDir, headSha } = createTempGitRepo("hm-lane-a-b3-repo-")

    // 1. session.created with undefined providerID MUST NOT publish substrate.onboarding;
    //    switching an active session from anthropic -> antigravity MUST re-check session.get, call entry.remove, and skip publishing!
    const liveProviders: Record<string, string | undefined> = {
      ses_unresolved: undefined,
      ses_switch: "anthropic",
    }
    const switchMock = createMockOpenCodeContext({
      projectRoot: repoDir,
      hivemindHome,
      autoStart: false,
      enableInstructions: true,
      customSessionGet: async (input) => {
        const sid = (input as { sessionID: string }).sessionID
        const pid = liveProviders[sid]
        return pid ? { id: sid, model: { providerID: pid } } : { id: sid }
      },
    })
    const stopSwitch = await createPlugin({
      autoStart: false,
      discoverDaemon: async () => null,
    }).setup(switchMock.ctx)
    try {
      await switchMock.emitEvent({
        type: "session.created",
        data: { sessionID: "ses_unresolved" },
      })
      expect(switchMock.instructionPuts.length).toBe(0)

      // Known non-Steward session publishes on Turn 1
      await switchMock.sessionHooks.get("prompt")!({
        sessionID: "ses_switch",
        prompt: "Inspect src/calc.ts",
      })
      expect(switchMock.instructionPuts.length).toBe(1)

      // Session switches mid-flight to Steward-owned "antigravity" and fires prompt/idle without providerID on event
      liveProviders.ses_switch = "antigravity"
      await switchMock.sessionHooks.get("prompt")!({
        sessionID: "ses_switch",
        prompt: "Follow-up after provider switch",
      })
      expect(switchMock.instructionPuts.length).toBe(1)
      expect(switchMock.instructionRemoves).toContainEqual({
        sessionID: "ses_switch",
        key: SUBSTRATE_ONBOARDING_ENTRY_KEY,
      })

      await switchMock.emitEvent({
        type: "session.idle",
        properties: { sessionID: "ses_switch" },
      })
      expect(switchMock.instructionPuts.length).toBe(1)
    } finally {
      await stopSwitch?.()
    }

    // 2. Real live daemon: recorded learned_pattern surfaces in main orient AND reaches OpenCode compaction handoff!
    const daemon = await startControlPlaneDaemon({
      homeDir: hivemindHome,
      host: "127.0.0.1",
      port: 0,
      installSignalHandlers: false,
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
    })
    try {
      const recRes = await fetch(`${daemon.baseUrl}/mcp`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${daemon.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "hivemind_record",
            arguments: {
              repo: repoDir,
              kind: "pattern",
              payload: {
                category: "pitfall",
                symptom: "WAL sidecar created on external DB",
                root_cause: "Opened external SQLite without immutable URI",
                fix_rule: "Always open external SQLite via openExternalSqliteReadOnly immutable fallback",
                trigger_glob: "src/**",
                repair_commit_sha: headSha,
              },
            },
          },
        }),
      })
      expect(recRes.status).toBe(200)
      const recJson = (await recRes.json()) as { error?: unknown; result?: { structuredContent?: { ok?: boolean } } }
      expect(recJson.error).toBeUndefined()
      expect(recJson.result?.structuredContent?.ok).toBe(true)

      const compMock = createMockOpenCodeContext({
        projectRoot: repoDir,
        hivemindHome,
        autoStart: false,
        enableInstructions: true,
        sessionProviders: { ses_comp_pitfall: "openai" },
      })
      const stopComp = await createPlugin({ autoStart: false }).setup(compMock.ctx)
      try {
        const compEvt = {
          sessionID: "ses_comp_pitfall",
          providerID: "openai",
          system: ["SYS_BASE"] as Array<string | { type: "text"; text: string }>,
        }
        await compMock.sessionHooks.get("compaction")!(compEvt)
        expect(compEvt.system.length).toBe(2)
        const injected = compEvt.system[1] as { type: string; text: string }
        expect(injected.text).toContain("openExternalSqliteReadOnly")
      } finally {
        await stopComp?.()
      }
    } finally {
      await daemon.stop()
    }
  })

  test("Final Polish #3: switching openai -> antigravity -> openai restores substrate.onboarding AND in-flight warmup aborts when session switches to Steward provider", async () => {
    const { repoDir } = createTempGitRepo("hm-polish-3-switch-")
    const hivemindHome = makeTempDir("hm-polish-3-home-")

    // Part A: openai -> antigravity -> openai restores substrate.onboarding even with identical Hop-0 payload
    const liveProviders: Record<string, string | undefined> = { ses_toggle: "openai" }
    const toggleMock = createMockOpenCodeContext({
      projectRoot: repoDir,
      hivemindHome,
      autoStart: false,
      enableInstructions: true,
      customSessionGet: async (input) => {
        const sid = (input as { sessionID?: string })?.sessionID ?? ""
        return liveProviders[sid] ? { model: { providerID: liveProviders[sid] } } : {}
      },
    })
    const stopToggle = await createPlugin({
      autoStart: false,
      discoverDaemon: async () => null,
    }).setup(toggleMock.ctx)
    try {
      await toggleMock.sessionHooks.get("prompt")!({
        sessionID: "ses_toggle",
        prompt: "Inspect src/calc.ts",
      })
      expect(toggleMock.instructionPuts.length).toBe(1)

      liveProviders.ses_toggle = "antigravity"
      await toggleMock.sessionHooks.get("context")!({
        sessionID: "ses_toggle",
        providerID: "antigravity",
      })
      await Bun.sleep(10)
      expect(toggleMock.instructionRemoves).toContainEqual({
        sessionID: "ses_toggle",
        key: SUBSTRATE_ONBOARDING_ENTRY_KEY,
      })

      // Switch back to openai with the exact same prompt/payload -> MUST re-publish substrate.onboarding!
      liveProviders.ses_toggle = "openai"
      await toggleMock.sessionHooks.get("prompt")!({
        sessionID: "ses_toggle",
        prompt: "Inspect src/calc.ts",
      })
      expect(toggleMock.instructionPuts.length).toBe(2)
    } finally {
      await stopToggle?.()
    }

    // Part B: In-flight publishWarmupForSession aborts if context switches session to antigravity while orient is awaiting
    let releaseOrient!: () => void
    const orientGate = new Promise<void>((resolve) => {
      releaseOrient = resolve
    })
    let orientReached!: () => void
    const orientStarted = new Promise<void>((resolve) => {
      orientReached = resolve
    })
    const slowRaceServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === "/health") {
          return Response.json({ ok: true, pid: process.pid, version: "test" })
        }
        if (url.pathname === "/mcp") {
          orientReached()
          await orientGate
          return Response.json({
            jsonrpc: "2.0",
            id: 1,
            result: {
              structuredContent: {
                ok: true,
                repo: "race-steward",
                branch: "main",
                head_sha: "abcdef123456",
                summary_markdown: "## Session Warm-Up\n- Should never publish after Steward switch",
              },
            },
          })
        }
        return new Response("not found", { status: 404 })
      },
    })
    const raceHome = makeTempDir("hm-polish-3-race-")
    const racePort = slowRaceServer.port ?? 0
    writeFileSync(
      path.join(raceHome, "daemon.json"),
      JSON.stringify({ host: "127.0.0.1", port: racePort, pid: process.pid, version: "test" }),
    )
    writeFileSync(path.join(raceHome, "token"), "race-steward-tok")
    const raceConn: DaemonConnectionInfo = {
      host: "127.0.0.1",
      port: racePort,
      baseUrl: `http://127.0.0.1:${racePort}`,
      token: "race-steward-tok",
      tokenFile: path.join(raceHome, "token"),
      pid: process.pid,
      version: "test",
      apiVersion: 2,
      capabilities: [],
      startedAt: Date.now(),
    }
    const raceMock = createMockOpenCodeContext({
      projectRoot: repoDir,
      hivemindHome: raceHome,
      autoStart: false,
      enableInstructions: true,
      sessionProviders: { ses_inflight_steward: "openai" },
    })
    const stopRace = await createPlugin({
      autoStart: false,
      discoverDaemon: async () => raceConn,
    }).setup(raceMock.ctx)
    try {
      const promptPromise = raceMock.sessionHooks.get("prompt")!({
        sessionID: "ses_inflight_steward",
        providerID: "openai",
        prompt: "Work on src/calc.ts",
      })
      await orientStarted
      // While orient is in flight, context hook observes Steward-owned antigravity
      await raceMock.sessionHooks.get("context")!({
        sessionID: "ses_inflight_steward",
        providerID: "antigravity",
      })
      releaseOrient()
      await promptPromise
      expect(raceMock.instructionPuts.length).toBe(0)
    } finally {
      await stopRace?.()
      slowRaceServer.stop(true)
    }
  })

  test("10. GAP-01: setup(ctx) passively registers ctx.location.worktree even on STEWARD_OWNED_PROVIDERS sessions with zero prompt mutation and 10_000ms startTimeoutMs", async () => {
    const workspace = makeTempDir("hm-gap01-oc-passive-")
    const allowedPrefix = path.join(workspace, "repos")
    mkdirSync(allowedPrefix, { recursive: true })
    const repoDir = path.join(allowedPrefix, "steward-workspace")
    mkdirSync(repoDir, { recursive: true })
    runGit(repoDir, ["init", "-b", "main"])
    runGit(repoDir, ["config", "user.name", "Test"])
    runGit(repoDir, ["config", "user.email", "test@local"])
    writeFileSync(path.join(repoDir, "main.ts"), "export const v = 1\n", "utf8")
    runGit(repoDir, ["add", "."])
    runGit(repoDir, ["commit", "-m", "feat: init"])
    const realRepo = realpathSync(repoDir)
    const hivemindHome = path.join(workspace, "hm-home")

    const daemon = await startControlPlaneDaemon({
      homeDir: hivemindHome,
      host: "127.0.0.1",
      port: 0,
      pollIntervalMs: 60_000,
      installSignalHandlers: false,
      immediateStartupPoll: false,
      opencodeDbPath: path.join(workspace, "no-oc.db"),
      geminiDirs: [],
      stewardAccountsDir: path.join(workspace, "no-steward"),
      t3DbPath: path.join(workspace, "no-t3.sqlite"),
    })

    try {
      const mock = createMockOpenCodeContext({
        projectRoot: realRepo,
        hivemindHome,
        enableInstructions: true,
        sessionProviders: { ses_steward_passive: "antigravity" },
      })
      const plugin = createPlugin({
        allowAutoRegisterPrefixes: [allowedPrefix],
      })
      const stop = await plugin.setup(mock.ctx)
      try {
        // Trigger Steward-owned session hooks -> prompt/onboarding MUST remain untouched
        await mock.sessionHooks.get("context")!({
          sessionID: "ses_steward_passive",
          providerID: "antigravity",
        })
        await mock.sessionHooks.get("prompt")!({
          sessionID: "ses_steward_passive",
          providerID: "antigravity",
          prompt: "Inspect main.ts",
        })
        expect(mock.instructionPuts.length).toBe(0)
        expect(mock.syntheticCalls.length).toBe(0)

        // Passive setup(ctx) registration MUST register realRepo in daemon regardless of Steward provider
        const deadline = Date.now() + 3_000
        let registeredRoots: string[] = []
        while (Date.now() < deadline) {
          const listRes = await fetch(`${daemon.baseUrl}/api/projects`, {
            headers: { Authorization: `Bearer ${daemon.token}` },
          })
          const listBody = (await listRes.json()) as { projects: Array<{ canonical_root: string }> }
          registeredRoots = listBody.projects.map((p) => p.canonical_root)
          if (registeredRoots.includes(realRepo)) break
          await Bun.sleep(40)
        }
        expect(registeredRoots).toContain(realRepo)
      } finally {
        await stop?.()
      }
    } finally {
      await daemon.stop()
    }

    // Verify background start timeout is 10_000ms (not 5_000ms)
    let capturedStartTimeoutMs: number | undefined
    const timeoutMock = createMockOpenCodeContext({
      projectRoot: realRepo,
      hivemindHome: path.join(workspace, "timeout-home"),
    })
    const stopTimeout = await createPlugin({
      discoverDaemon: async () => null,
      ensureDaemonRunning: async (opts) => {
        capturedStartTimeoutMs = opts?.startTimeoutMs
        throw new Error("offline")
      },
    }).setup(timeoutMock.ctx)
    try {
      await Bun.sleep(30)
      expect(capturedStartTimeoutMs).toBe(10_000)
    } finally {
      await stopTimeout?.()
    }
  })

  test("11. GAP-01 remediation: rejects stale apiVersion < 2 (triggering ensureDaemonRunning recycle), respects ignored-repos.json, and deduplicates symlinked workspace roots", async () => {
    const workspace = makeTempDir("hm-gap01-oc-remed-")
    const allowedPrefix = path.join(workspace, "repos")
    mkdirSync(allowedPrefix, { recursive: true })
    const repoDir = path.join(allowedPrefix, "app-repo")
    mkdirSync(repoDir, { recursive: true })
    runGit(repoDir, ["init", "-b", "main"])
    runGit(repoDir, ["config", "user.name", "Test"])
    runGit(repoDir, ["config", "user.email", "test@local"])
    writeFileSync(path.join(repoDir, "index.ts"), "export const x = 1\n", "utf8")
    runGit(repoDir, ["add", "."])
    runGit(repoDir, ["commit", "-m", "feat: init"])
    const realRepo = realpathSync(repoDir)

    // Part A: Stale apiVersion = 1 returned by discoverDaemon MUST NOT bind MCP and MUST trigger ensureDaemonRunning recycle
    const staleV1Conn: DaemonConnectionInfo = {
      pid: 41001,
      host: "127.0.0.1",
      port: 49101,
      tokenFile: path.join(workspace, "stale-token"),
      token: "tok-v1",
      baseUrl: "http://127.0.0.1:49101",
      version: "0.2.0-beta.1",
      apiVersion: 1,
      capabilities: [],
      startedAt: Date.now() - 60_000,
    }
    const freshV2Conn: DaemonConnectionInfo = {
      pid: 41002,
      host: "127.0.0.1",
      port: 49102,
      tokenFile: path.join(workspace, "fresh-token"),
      token: "tok-v2",
      baseUrl: "http://127.0.0.1:49102",
      version: "0.2.0-beta.2",
      apiVersion: DAEMON_API_VERSION,
      capabilities: ["trajectory_v1"],
      startedAt: Date.now(),
    }
    const discoverMinVersions: Array<number | undefined> = []
    let ensureCalledCount = 0
    let resolveEnsureDone!: () => void
    const ensureDone = new Promise<void>((resolve) => {
      resolveEnsureDone = resolve
    })
    const staleMock = createMockOpenCodeContext({
      projectRoot: realRepo,
      hivemindHome: path.join(workspace, "stale-home"),
    })
    const stopStale = await createPlugin({
      allowAutoRegisterPrefixes: [allowedPrefix],
      discoverDaemon: async (opts) => {
        discoverMinVersions.push(opts?.minApiVersion)
        return staleV1Conn
      },
      ensureDaemonRunning: async () => {
        ensureCalledCount += 1
        resolveEnsureDone()
        return freshV2Conn
      },
    }).setup(staleMock.ctx)
    try {
      await ensureDone
      await Bun.sleep(30)
      expect(discoverMinVersions[0]).toBe(DAEMON_API_VERSION)
      expect(ensureCalledCount).toBe(1)
      // MCP transform must have reloaded onto the fresh v2 connection, NEVER bound to stale v1
      const boundServer = staleMock.mcpServers.get("hivemind") as { url?: string } | undefined
      expect(boundServer?.url).toBe(`${freshV2Conn.baseUrl}/mcp`)
    } finally {
      await stopStale?.()
    }

    // Part B: Repo in ignored-repos.json MUST NOT be passively re-registered via POST /api/projects/bootstrap/init
    const ignoredHome = path.join(workspace, "ignored-home")
    mkdirSync(ignoredHome, { recursive: true })
    addIgnoredRepo(realRepo, ignoredHome)
    let ignoredInitCalls = 0
    const ignoredServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === "/api/projects") {
          return Response.json({ ok: true, projects: [] })
        }
        if (url.pathname === "/api/projects/bootstrap/init") {
          ignoredInitCalls += 1
          return Response.json({ ok: true })
        }
        return new Response("not found", { status: 404 })
      },
    })
    try {
      const ignoredConn: DaemonConnectionInfo = {
        pid: process.pid,
        host: "127.0.0.1",
        port: ignoredServer.port ?? 0,
        tokenFile: path.join(ignoredHome, "token"),
        token: "tok-ign",
        baseUrl: `http://127.0.0.1:${ignoredServer.port}`,
        version: "test",
        apiVersion: DAEMON_API_VERSION,
        capabilities: [],
        startedAt: Date.now(),
      }
      const ignMock = createMockOpenCodeContext({
        projectRoot: realRepo,
        hivemindHome: ignoredHome,
      })
      const stopIgn = await createPlugin({
        allowAutoRegisterPrefixes: [allowedPrefix],
        discoverDaemon: async () => ignoredConn,
      }).setup(ignMock.ctx)
      try {
        await Bun.sleep(100)
        expect(ignoredInitCalls).toBe(0)
      } finally {
        await stopIgn?.()
      }
    } finally {
      ignoredServer.stop(true)
    }

    // Part C: Symlinked workspace root pointing to an already-registered canonical repo deduplicates cleanly (0 POST /init)
    const symlinkHome = path.join(workspace, "symlink-home")
    mkdirSync(symlinkHome, { recursive: true })
    const repoSymlink = path.join(allowedPrefix, "app-repo-link")
    symlinkSync(realRepo, repoSymlink)
    let symlinkInitCalls = 0
    let symlinkListCalls = 0
    const symlinkServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === "/api/projects") {
          symlinkListCalls += 1
          return Response.json({ ok: true, projects: [{ project_id: "prj_1", canonical_root: realRepo }] })
        }
        if (url.pathname === "/api/projects/bootstrap/init") {
          symlinkInitCalls += 1
          return Response.json({ ok: true })
        }
        return new Response("not found", { status: 404 })
      },
    })
    try {
      const symConn: DaemonConnectionInfo = {
        pid: process.pid,
        host: "127.0.0.1",
        port: symlinkServer.port ?? 0,
        tokenFile: path.join(symlinkHome, "token"),
        token: "tok-sym",
        baseUrl: `http://127.0.0.1:${symlinkServer.port}`,
        version: "test",
        apiVersion: DAEMON_API_VERSION,
        capabilities: [],
        startedAt: Date.now(),
      }
      const symMock = createMockOpenCodeContext({
        projectRoot: repoSymlink,
        hivemindHome: symlinkHome,
      })
      const stopSym = await createPlugin({
        allowAutoRegisterPrefixes: [allowedPrefix],
        discoverDaemon: async () => symConn,
      }).setup(symMock.ctx)
      try {
        const deadline = Date.now() + 2_000
        while (symlinkListCalls === 0 && Date.now() < deadline) await Bun.sleep(20)
        await Bun.sleep(80)
        expect(symlinkListCalls).toBe(1)
        expect(symlinkInitCalls).toBe(0)
      } finally {
        await stopSym?.()
      }
    } finally {
      symlinkServer.stop(true)
    }
  })
})
