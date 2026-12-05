import { describe, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import path from "node:path"
import {
  OpenCode,
  type ExperimentalSessionInstructionsEntryListInput,
  type ExperimentalSessionInstructionsEntryPutInput,
  type ExperimentalSessionInstructionsEntryRemoveInput,
  type InstructionEntryInfo,
} from "@opencode/client"
import type { Plugin } from "@opencode/plugin"
import type { SessionCompaction, SessionCompactionResult, SessionContext } from "@opencode/plugin/promise/session"
import type { KeymapCommand, KeymapLayer, Route } from "@opencode/plugin/tui/context"
import type { KeyEvent, Renderable as RenderableType } from "@opentui/core"
import type { JSX } from "@opentui/solid"
import { estimateTokens, sha256Hex } from "../src/archive/primitives.ts"

// Must precede any runtime import of solid-js or @opentui/solid so Bun rewrites solid-js to its client build.
await import("@opentui/solid/preload" as string)
const { Renderable } = await import("@opentui/core")
const { createSignal } = await import("solid-js")
const { createElement, insert, setProp, testRender, useKeyboard } = await import("@opentui/solid")

type AssertAssignable<To, _From extends To> = true
type _PutContract = AssertAssignable<(i: ExperimentalSessionInstructionsEntryPutInput) => Promise<void>, Plugin.Context["session"]["instructions"]["entry"]["put"]>
type _ListContract = AssertAssignable<(i: ExperimentalSessionInstructionsEntryListInput) => Promise<InstructionEntryInfo[]>, Plugin.Context["session"]["instructions"]["entry"]["list"]>
type _RemoveContract = AssertAssignable<(i: ExperimentalSessionInstructionsEntryRemoveInput) => Promise<void>, Plugin.Context["session"]["instructions"]["entry"]["remove"]>
type _CompactionNativeField = AssertAssignable<{ summary: string; native?: SessionCompactionResult["native"] }, SessionCompactionResult>
type _EventSubscribeContract = AssertAssignable<(o?: { readonly types?: ReadonlyArray<"session.status" | "session.idle"> }) => AsyncIterable<unknown>, Plugin.Context["event"]["subscribe"]>

const SUBSTRATE_ONBOARDING_KEY = "substrate.onboarding"
const MAX_ONBOARDING_TOKENS = 600
const INSTRUCTION_MAX_VALUE_BYTES = 256 * 1024
const STEWARD_PROVIDERS = new Set(["devin-native", "antigravity-native", "devin", "antigravity"])
const STEWARD_ROOT = path.resolve(import.meta.dir, "../../hivemind-steward-oc-devin-dev")
const COCKPIT_SHORTCUTS: ReadonlyArray<readonly [string, string]> = [
  ["substrate.tab.agents", "1"], ["substrate.tab.timeline", "2"], ["substrate.tab.actions", "3"], ["substrate.tab.harnesses", "4"],
  ["substrate.nav.down", "j"], ["substrate.nav.up", "k"], ["substrate.action.allowOnce", "a"], ["substrate.action.allowAlways", "shift+a"],
  ["substrate.action.deny", "d"], ["substrate.action.runTests", "y"], ["substrate.action.handoff", "h"],
  ["substrate.prompt.open", "p"], ["substrate.prompt.slash", "/"], ["substrate.agent.pause", "x"],
]

function resolveOpenCodeBinary(): string {
  for (const bin of [process.env.OPENCODE_BIN, Bun.which("opencode") ?? undefined, path.join(homedir(), ".opencode", "bin", "opencode")]) {
    if (bin && existsSync(bin)) return bin
  }
  throw new Error("OpenCode v2.4.4 binary not found; install opencode or set OPENCODE_BIN")
}

async function startIsolatedOpenCodeServer() {
  const sandboxRoot = mkdtempSync(path.join(tmpdir(), "substrate-gate1-oc-"))
  const workdir = path.join(sandboxRoot, "repo")
  mkdirSync(workdir, { recursive: true })
  const dataHome = path.join(sandboxRoot, "data")
  const dbPath = path.join(dataHome, "opencode", "opencode.db")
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
      OPENCODE_CONFIG_CONTENT: "{}",
      OPENCODE_CONFIG_PROJECT_DISABLE: "1",
      OPENCODE_DISABLE_FILEWATCHER: "1",
      OPENCODE_DISABLE_MODELS_FETCH: "1",
      OPENCODE_PASSWORD: password,
    },
  })

  const stop = async () => {
    try { proc.stdin.end() } catch {}
    try { proc.kill("SIGTERM") } catch {}
    const exited = await Promise.race([proc.exited.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 3_000))])
    if (!exited) { try { proc.kill("SIGKILL") } catch {}; await proc.exited.catch(() => {}) }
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
      const chunk = await Promise.race([reader.read(), new Promise<never>((_, rej) => setTimeout(() => rej(new Error("read timeout")), remaining))])
      if (chunk.done) throw new Error(`Isolated opencode serve exited early: ${await new Response(proc.stderr).text().catch(() => "")}`)
      buf += decoder.decode(chunk.value, { stream: true })
      const nl = buf.indexOf("\n")
      if (nl !== -1) readyLine = buf.slice(0, nl).trim()
    }
    // Keep draining stdout/stderr so later server writes never stall on pipe backpressure.
    void (async () => { try { while (!(await reader.read()).done) {} } catch {} })()
    void new Response(proc.stderr).text().catch(() => "")

    const { url } = JSON.parse(readyLine) as { readonly url?: unknown }
    if (typeof url !== "string" || !url.startsWith("http")) throw new Error(`Unexpected opencode serve payload: ${readyLine}`)
    const client = OpenCode.make({ baseUrl: url, headers: { Authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` } })
    return { client, workdir, sandboxRoot, dbPath, stop }
  } catch (error) {
    await stop()
    throw error
  }
}

async function* transitionEventStream(events: ReadonlyArray<{ readonly type: "session.status" | "session.idle"; readonly sessionID: string }>) {
  for (const event of events) yield event
}

async function* abortableEventStream(signal?: AbortSignal): AsyncGenerator<{ readonly type: string; readonly data: Record<string, unknown> }> {
  if (!signal || signal.aborted) return
  await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }))
}

function makeBoundedOnboarding(specAnchor: string, reqs: readonly string[], lease: readonly string[]): string {
  const text = `[substrate.l2] spec=${specAnchor} req=${reqs.join(",")} lease=${lease.join(",")}`
  return text.length > MAX_ONBOARDING_TOKENS * 4 ? text.slice(0, MAX_ONBOARDING_TOKENS * 4) : text
}

function makeSessionContext(params: {
  readonly sessionID: string
  readonly agent: string
  readonly providerID: string
  readonly modelID: string
  readonly system: Array<{ type: "text"; text: string }>
  readonly messages?: SessionContext["messages"]
}): SessionContext {
  return {
    sessionID: params.sessionID as SessionContext["sessionID"],
    agent: params.agent as SessionContext["agent"],
    model: {
      providerID: params.providerID as SessionContext["model"]["providerID"],
      id: params.modelID as SessionContext["model"]["id"],
    },
    system: params.system,
    messages: params.messages ?? [],
    options: {},
    tools: {},
  }
}

function createSubstrateScopedHooks(putEntry?: (input: ExperimentalSessionInstructionsEntryPutInput) => Promise<void>) {
  const lastWritten = new Map<string, string>()
  const putIfChanged = async (sessionID: string, value: string): Promise<void> => {
    if (!putEntry || lastWritten.get(sessionID) === value) return
    await putEntry({ sessionID, key: SUBSTRATE_ONBOARDING_KEY, value })
    lastWritten.set(sessionID, value)
  }

  return {
    onPromptTransition: (sessionID: string, card: string) => putIfChanged(sessionID, card),
    onIdleTransition: (sessionID: string, card: string) => putIfChanged(sessionID, card),
    onContext(event: SessionContext, tailSignal?: string): { readonly skipped: boolean } {
      if (STEWARD_PROVIDERS.has(String(event.model.providerID)) || event.options["nativeHarnessCustody"] === true) {
        return { skipped: true }
      }
      if (tailSignal) event.system.push({ type: "text", text: tailSignal })
      return { skipped: false }
    },
    onCompaction(event: SessionCompaction, preSyncedSummary?: string): { readonly yielded: boolean } {
      if (event.result !== undefined || STEWARD_PROVIDERS.has(String(event.model.providerID))) return { yielded: true }
      if (!preSyncedSummary) return { yielded: false }
      event.result = { summary: preSyncedSummary, metadata: { source: "hivemind-substrate", mode: "pre-synced-readonly" } }
      return { yielded: false }
    },
  }
}

interface RegisteredSessionHook {
  readonly owner: string
  readonly name: string
  readonly callback: (event: unknown) => void | Promise<void>
  readonly scope?: { readonly providerID?: string }
}

function createSharedCoLoadHost(params: {
  readonly directory: string
  readonly stored: Readonly<Record<string, unknown>>
  readonly contextBySession: Readonly<Record<string, readonly Record<string, unknown>[]>>
}) {
  const kv = new Map<string, unknown>(Object.entries(params.stored))
  const providers = new Map<string, { provider: Record<string, unknown>; models: Map<string, Record<string, unknown>> }>()
  const sessionHooks: RegisteredSessionHook[] = []
  let activeOwner = "steward"
  const noop = { dispose: async () => {} }
  const toModels = (rows?: readonly Record<string, unknown>[]) => new Map((rows ?? []).map((m) => [String(m.id), m] as const))

  const ctx = {
    app: { version: "2.4.4" },
    location: { directory: params.directory },
    options: {} as Record<string, unknown>,
    storage: {
      get: async (key: string) => kv.get(key),
      set: async (key: string, value: unknown) => { kv.set(key, value) },
      remove: async (key: string) => { kv.delete(key) },
      scan: async ({ prefix, limit, after }: { readonly prefix: string; readonly limit?: number; readonly after?: string }) => {
        const keys = [...kv.keys()].filter((k) => k.startsWith(prefix)).sort()
        const start = after === undefined ? 0 : keys.indexOf(after) + 1
        const slice = keys.slice(start, limit === undefined ? undefined : start + limit)
        const entries = slice.map((key) => ({ key, value: kv.get(key) }))
        return start + slice.length < keys.length ? { entries, next: slice.at(-1) } : { entries }
      },
    },
    tool: {
      transform: async (cb: (editor: Record<string, unknown>) => void) => {
        cb({ get: () => ({ input: { type: "object" }, output: { type: "object" }, execute: async () => ({}) }), add: () => {} })
        return noop
      },
      hook: async () => noop,
      list: async (): Promise<unknown[]> => [],
    },
    provider: {
      transform: async (cb: (editor: Record<string, unknown>) => void) => {
        cb({
          get: (id: string) => providers.get(id),
          add: (input: { info: Record<string, unknown>; models?: readonly Record<string, unknown>[] }) => {
            providers.set(String(input.info.id), { provider: input.info, models: toModels(input.models) })
          },
          models: {
            set: (id: string, rows: readonly Record<string, unknown>[]) => {
              providers.set(id, { provider: providers.get(id)?.provider ?? { id }, models: toModels(rows) })
            },
          },
        })
        return noop
      },
      reload: async () => {},
      get: async (input?: { readonly providerID?: string }) => {
        const row = input?.providerID ? providers.get(input.providerID) : undefined
        return { data: row ? { ...row.provider, models: Object.fromEntries(row.models) } : undefined }
      },
    },
    model: { list: async () => ({ data: [] as unknown[] }) },
    agent: {
      transform: async (cb: (editor: Record<string, unknown>) => void) => {
        cb({ get: () => undefined, update: (_id: string, mutate: (row: object) => void) => mutate({}) })
        return noop
      },
      get: async () => ({ data: undefined }),
      list: async () => ({ data: [] as unknown[] }),
    },
    aisdk: { hook: async (_name: string, cb: (event: { language?: unknown }) => void) => { cb({}); return noop } },
    command: {},
    permission: { assert: async () => {}, hook: async () => noop, reply: async () => {} },
    session: {
      hook: async (name: string, callback: (event: unknown) => void | Promise<void>, scope?: { readonly providerID?: string }) => {
        const entry: RegisteredSessionHook = { owner: activeOwner, name, callback, ...(scope ? { scope } : {}) }
        sessionHooks.push(entry)
        return { dispose: async () => { const i = sessionHooks.indexOf(entry); if (i >= 0) sessionHooks.splice(i, 1) } }
      },
      get: async () => { throw new Error("session not found") },
      prompt: async () => {},
      context: async ({ sessionID }: { readonly sessionID: string }) => params.contextBySession[sessionID] ?? [],
    },
    event: { subscribe: (options?: { readonly signal?: AbortSignal }) => abortableEventStream(options?.signal) },
  }

  return {
    ctx,
    sessionHooks,
    setOwner: (owner: string) => { activeOwner = owner },
    async fireSessionHook<T>(name: string, event: T, providerID: string): Promise<T> {
      for (const hook of sessionHooks) {
        if (hook.name !== name) continue
        if (hook.scope?.providerID !== undefined && hook.scope.providerID !== providerID) continue
        await hook.callback(event)
      }
      return event
    },
  }
}

type StewardSharedHostContext = ReturnType<typeof createSharedCoLoadHost>["ctx"]

function gitStatusPorcelain(repoDir: string): string {
  const proc = Bun.spawnSync(["git", "-C", repoDir, "status", "--porcelain"])
  if (proc.exitCode !== 0) throw new Error(`git status failed for ${repoDir}: ${proc.stderr.toString()}`)
  return proc.stdout.toString()
}

// Mirrors packages/tui/src/context/keymap.tsx:253-275 command-shape validation rules.
function validateKeymapLayerCommands(layer: KeymapLayer): { readonly named: number; readonly inline: number } {
  let named = 0
  let inline = 0
  for (const command of layer.commands ?? []) {
    if (command.id !== undefined) {
      if (!command.id) throw new Error("Keymap command IDs cannot be empty")
      if (typeof command.bind === "string" && !command.bind) throw new Error("Keymap command bindings cannot be empty")
      named += 1
      continue
    }
    if (command.palette) throw new Error("Palette commands require an ID")
    if (command.slash) throw new Error("Slash commands require an ID")
    if (typeof command.bind !== "string") throw new Error("Inline keymap commands require bind")
    if (!command.bind) throw new Error("Keymap command bindings cannot be empty")
    inline += 1
  }
  return { named, inline }
}

function dispatchKeymapLayer(layer: KeymapLayer, event: KeyEvent): boolean {
  validateKeymapLayerCommands(layer)
  if (!(typeof layer.enabled === "function" ? layer.enabled() : (layer.enabled ?? true))) return false
  if (layer.target) {
    const target = layer.target()
    if (!target || !target.focused) return false
  }
  const stroke = event.shift && event.name.length === 1 && /^[a-z]$/.test(event.name) ? `shift+${event.name}` : (event.name || event.sequence)
  for (const cmd of layer.commands ?? []) {
    if (typeof cmd.bind !== "string") continue
    if (!(typeof cmd.enabled === "function" ? cmd.enabled() : (cmd.enabled ?? true)) || cmd.bind !== stroke) continue
    if (cmd.run(undefined, event) !== false) return true
  }
  return false
}

describe("CTL0-01 Live Gate: OpenCode v2.4.4 instructions.entry, Steward co-load, and OpenTUI 0.9.12 KeymapLayer", () => {
  test("Gate 1: real isolated opencode v2.4.4 instructions.entry CRUD + validation + synchronous context prefix invariance", async () => {
    const server = await startIsolatedOpenCodeServer()
    try {
      expect((await server.client.server.info()).version).toMatch(/^2\.4\.\d+/)
      expect(path.resolve(server.dbPath).startsWith(path.resolve(server.sandboxRoot) + path.sep)).toBe(true)

      const { id: sessionID } = await server.client.session.create({ location: { directory: server.workdir }, title: "ctl0-01-gate1" })
      let totalPutCalls = 0
      let putCallsDuringContext = 0
      let inSyncContext = false
      const gate = createSubstrateScopedHooks(async (input) => {
        totalPutCalls += 1
        if (inSyncContext) putCallsDuringContext += 1
        await server.client.session.instructions.entry.put(input)
      })

      const card1 = makeBoundedOnboarding(".planning/SPEC.md#VS-1", ["REQ-CTL-02"], ["test/live-gate-e20.test.ts"])
      const card2 = makeBoundedOnboarding(".planning/SPEC.md#VS-4", ["REQ-CTL-02", "REQ-CTL-04"], ["src/plugin.ts"])
      expect(estimateTokens(card1)).toBeLessThanOrEqual(MAX_ONBOARDING_TOKENS)
      expect(estimateTokens(card2)).toBeLessThanOrEqual(MAX_ONBOARDING_TOKENS)

      await gate.onPromptTransition(sessionID, card1)
      expect(await server.client.session.instructions.entry.list({ sessionID })).toEqual([{ key: SUBSTRATE_ONBOARDING_KEY, value: card1 }])
      expect(existsSync(server.dbPath)).toBe(true)

      const readDbRow = () => {
        const db = new Database(server.dbPath, { readonly: true })
        try {
          return db
            .query("SELECT key, value, removed FROM instruction_entry WHERE session_id = ? AND key = ?")
            .get(sessionID, SUBSTRATE_ONBOARDING_KEY) as { key: string; value: string | null; removed: number } | null
        } finally {
          db.close()
        }
      }
      expect(readDbRow()?.removed).toBe(0)
      expect(JSON.parse(readDbRow()!.value!)).toBe(card1)

      const immutablePrefix = "OpenCode Orchestrator base system prompt — cache prefix anchor."
      const expectedPrefixSha = sha256Hex(immutablePrefix)
      const systemHashes: string[] = []

      for (let turn = 1; turn <= 3; turn++) {
        if (turn === 2) {
          for await (const evt of transitionEventStream([{ type: "session.status", sessionID }, { type: "session.idle", sessionID }])) {
            if (evt.type === "session.idle") await gate.onIdleTransition(evt.sessionID, card2)
          }
        }
        const entries = await server.client.session.instructions.entry.list({ sessionID })
        const event = makeSessionContext({
          sessionID,
          agent: "orchestrator",
          providerID: "openai",
          modelID: "gpt-6.2-sol",
          system: [
            { type: "text", text: immutablePrefix },
            { type: "text", text: entries.map((e) => `<context key="${e.key}">\n${String(e.value)}\n</context>`).join("\n") },
          ],
        })
        inSyncContext = true
        const t0 = performance.now()
        const res = gate.onContext(event, `[substrate] turn=${turn} verified`)
        const elapsedMs = performance.now() - t0
        inSyncContext = false

        expect(res.skipped).toBe(false)
        expect(elapsedMs).toBeLessThan(2.0)
        expect(event.system.length).toBe(3)
        systemHashes.push(sha256Hex(event.system[0]!.text))
      }

      expect(systemHashes).toEqual([expectedPrefixSha, expectedPrefixSha, expectedPrefixSha])
      expect(totalPutCalls).toBe(2)
      expect(putCallsDuringContext).toBe(0)
      expect(await server.client.session.instructions.entry.list({ sessionID })).toEqual([{ key: SUBSTRATE_ONBOARDING_KEY, value: card2 }])
      expect(JSON.parse(readDbRow()!.value!)).toBe(card2)

      await expect(server.client.session.instructions.entry.put({ sessionID, key: "bad/key", value: "invalid" })).rejects.toThrow(
        /\^\[a-z0-9\]\[a-z0-9\._-\]\*\$|InvalidRequestError/,
      )
      await expect(
        server.client.session.instructions.entry.put({ sessionID, key: "substrate.oversized", value: "x".repeat(INSTRUCTION_MAX_VALUE_BYTES + 64) }),
      ).rejects.toThrow(/262144|limit is 262144/)

      await server.client.session.instructions.entry.remove({ sessionID, key: SUBSTRATE_ONBOARDING_KEY })
      expect(await server.client.session.instructions.entry.list({ sessionID })).toEqual([])
      expect(readDbRow()?.removed).toBe(1)
    } finally {
      await server.stop()
    }
  })

  test("Gate 2: real Steward default.setup(ctx) co-load in both load orders preserves NATIVE_CONSUMED_KEY, context-replay, and compaction", async () => {
    expect(existsSync(STEWARD_ROOT)).toBe(true)
    const stewardGitBefore = gitStatusPorcelain(STEWARD_ROOT)
    const sandboxRoot = mkdtempSync(path.join(tmpdir(), "substrate-gate2-steward-"))
    const prevXdgDataHome = process.env.XDG_DATA_HOME
    const prevStartupDiscovery = process.env.HMOC_STEWARD_STARTUP_DISCOVERY
    process.env.XDG_DATA_HOME = path.join(sandboxRoot, "xdg-data")
    process.env.HMOC_STEWARD_STARTUP_DISCOVERY = "0"

    try {
      const stewardPluginModule = (await import(path.join(STEWARD_ROOT, "index.ts"))) as {
        readonly default: { readonly id: string; readonly setup: (ctx: StewardSharedHostContext) => Promise<(() => Promise<void>) | void> }
      }
      const stewardWire = (await import(path.join(STEWARD_ROOT, "src/opencode/inputs/wire-text.ts"))) as { readonly NATIVE_CONSUMED_KEY: string }
      const stewardProfiles = (await import(path.join(STEWARD_ROOT, "src/harness-profile.ts"))) as {
        readonly RUNTIME_PROFILES: ReadonlyArray<{ readonly provider: string; readonly historicalProviders?: readonly string[] }>
      }

      const NATIVE_CONSUMED_KEY = stewardWire.NATIVE_CONSUMED_KEY
      expect(NATIVE_CONSUMED_KEY).toBe("nd-consumed")
      expect(stewardPluginModule.default.id).toBe("hivemind-steward-oc-devin")
      const stewardProviders = stewardProfiles.RUNTIME_PROFILES.flatMap((p) => [p.provider, ...(p.historicalProviders ?? [])])
      for (const expectedProvider of STEWARD_PROVIDERS) {
        expect(stewardProviders).toContain(expectedProvider)
      }

      const storedBindings: Record<string, unknown> = {
        "bindings/ses_devin": {
          version: 1, childSessionID: "ses_devin", foreignSessionID: "devin-foreign-1",
          turn: 2, phase: "acknowledged", digest: "d".repeat(64), foreignAck: { turn: 2, stopReason: "end_turn" }, consumedInputs: ["msg_u1"],
        },
        "bindings/ses_agy": {
          version: 1, childSessionID: "ses_agy", foreignSessionID: "agy-foreign-1", harness: "antigravity",
          turn: 1, phase: "acknowledged", digest: "a".repeat(64), foreignAck: { turn: 1, stopReason: "end_turn" }, consumedInputs: ["msg_u1"],
        },
      }
      const contextBySession: Record<string, readonly Record<string, unknown>[]> = {
        ses_devin: [{ id: "msg_u1", type: "user", text: "Execute Devin task" }, { id: "msg_u2", type: "user", text: "Owed Devin" }],
        ses_agy: [{ id: "msg_u1", type: "user", text: "Execute Agy task" }, { id: "msg_u2", type: "user", text: "Owed Agy" }],
      }

      const makeReplayEvent = (): SessionContext =>
        makeSessionContext({
          sessionID: "ses_replay",
          agent: "orchestrator",
          providerID: "openai",
          modelID: "gpt-6.2-sol",
          system: [{ type: "text", text: "Primary system anchor" }],
          messages: [{
            role: "assistant",
            content: [
              { type: "text", text: "Checked file" },
              { type: "tool-call", id: "call_obs", name: "read", input: { file: "a.ts" }, providerExecuted: true, providerMetadata: { devin: {} } },
              { type: "tool-result", id: "call_obs", name: "read", result: { type: "text", value: "ok" }, providerExecuted: true, providerMetadata: { devin: {} } },
            ],
          }],
        })

      const runScenario = async (mode: "steward-only" | "steward-first" | "substrate-first" | "legacy-corrupt") => {
        const workdir = path.join(sandboxRoot, mode)
        mkdirSync(workdir, { recursive: true })
        const host = createSharedCoLoadHost({ directory: workdir, stored: storedBindings, contextBySession })
        const substrate = createSubstrateScopedHooks()
        const registerSubstrate = async () => {
          host.setOwner("substrate")
          await host.ctx.session.hook("context", (evt) => {
            const event = evt as SessionContext
            if (mode === "legacy-corrupt") { event.system.unshift({ type: "text", text: "[legacy-unshift] dynamic onboarding" }); return }
            const t0 = performance.now()
            substrate.onContext(event, "[substrate] tail signal")
            expect(performance.now() - t0).toBeLessThan(2.0)
          })
          await host.ctx.session.hook("compaction", (evt) => {
            substrate.onCompaction(evt as SessionCompaction, "## Substrate Continuity\nPre-synced read-only packet")
          })
        }

        let disposeSteward: (() => Promise<void>) | void = undefined
        try {
          if (mode === "substrate-first" || mode === "legacy-corrupt") await registerSubstrate()
          host.setOwner("steward")
          disposeSteward = await stewardPluginModule.default.setup(host.ctx)
          if (mode === "steward-first") await registerSubstrate()

          expect(host.sessionHooks.some((h) => h.owner === "steward" && h.name === "context" && h.scope?.providerID === "devin")).toBe(true)
          expect(host.sessionHooks.some((h) => h.owner === "steward" && h.name === "context" && h.scope === undefined)).toBe(true)
          expect(host.sessionHooks.some((h) => h.owner === "steward" && h.name === "compaction" && h.scope?.providerID === "antigravity")).toBe(true)

          const contextByProvider: Record<string, { stampSha: string; systemText: string[]; hasStamp: boolean }> = {}
          const compactionByProvider: Record<string, SessionCompaction["result"]> = {}
          for (const provider of ["devin", "antigravity", "devin-native", "antigravity-native"] as const) {
            const sid = provider.startsWith("antigravity") ? "ses_agy" : "ses_devin"
            const ctxEvt = makeSessionContext({
              sessionID: sid,
              agent: "build",
              providerID: provider,
              modelID: "nd-delegate",
              system: [{ type: "text", text: `Steward canonical prompt for ${provider}` }],
              messages: [Object.assign({ role: "user" as const, content: [{ type: "text" as const, text: sid === "ses_agy" ? "Execute Agy task" : "Execute Devin task" }] }, { id: "msg_u1" })],
            })
            await host.fireSessionHook("context", ctxEvt, provider)
            const stamp = ctxEvt.options[NATIVE_CONSUMED_KEY]
            contextByProvider[provider] = { hasStamp: stamp !== undefined, stampSha: sha256Hex(JSON.stringify(stamp ?? null)), systemText: ctxEvt.system.map((p) => p.text) }

            const compEvt: SessionCompaction = makeSessionContext({
              sessionID: sid,
              agent: provider.startsWith("antigravity") ? "antigravity-delegate" : "devin-delegate",
              providerID: provider,
              modelID: "nd-delegate",
              system: [{ type: "text", text: `Steward prompt for ${provider}` }],
              messages: [{ role: "user", content: [{ type: "text", text: "Execute task" }] }],
            })
            compactionByProvider[provider] = (await host.fireSessionHook("compaction", compEvt, provider)).result
          }

          const replayToOpenAI = await host.fireSessionHook("context", makeReplayEvent(), "openai")
          const primaryCompaction: SessionCompaction = makeSessionContext({
            sessionID: "ses_primary",
            agent: "orchestrator",
            providerID: "openai",
            modelID: "gpt-6.2-sol",
            system: [{ type: "text", text: "Primary prompt" }],
          })
          await host.fireSessionHook("compaction", primaryCompaction, "openai")
          return {
            contextByProvider,
            compactionByProvider,
            replayOpenAiPartTypes: replayToOpenAI.messages[0]!.content.map((p) => p.type),
            replayOpenAiSystemCount: replayToOpenAI.system.length,
            primaryCompaction,
          }
        } finally {
          await disposeSteward?.()
        }
      }

      const baseline = await runScenario("steward-only")
      expect(baseline.contextByProvider["devin"]?.hasStamp).toBe(true)
      expect(baseline.contextByProvider["antigravity"]?.hasStamp).toBe(true)
      expect(baseline.replayOpenAiPartTypes).toEqual(["text"])
      expect(baseline.compactionByProvider["devin"]?.metadata?.source).toBe("native-delegation")
      expect(baseline.compactionByProvider["devin"]?.summary).toContain("Devin delegation checkpoint")
      expect(baseline.compactionByProvider["antigravity"]?.metadata?.source).toBe("native-delegation")
      expect(baseline.compactionByProvider["antigravity"]?.summary).toContain("Antigravity delegation checkpoint")
      expect(baseline.primaryCompaction.result).toBeUndefined()

      for (const order of ["steward-first", "substrate-first"] as const) {
        const result = await runScenario(order)
        for (const provider of ["devin", "antigravity", "devin-native", "antigravity-native"] as const) {
          expect(result.contextByProvider[provider]).toEqual(baseline.contextByProvider[provider])
          expect(sha256Hex(JSON.stringify(result.compactionByProvider[provider] ?? null))).toBe(
            sha256Hex(JSON.stringify(baseline.compactionByProvider[provider] ?? null)),
          )
        }
        expect(result.replayOpenAiPartTypes).toEqual(["text"])
        expect(result.replayOpenAiSystemCount).toBe(2)
        expect(result.primaryCompaction.result?.summary).toContain("Substrate Continuity")
      }

      const corrupted = await runScenario("legacy-corrupt")
      expect(corrupted.contextByProvider["devin"]?.stampSha).not.toBe(baseline.contextByProvider["devin"]?.stampSha)
      expect(corrupted.contextByProvider["antigravity"]?.stampSha).not.toBe(baseline.contextByProvider["antigravity"]?.stampSha)
    } finally {
      if (prevXdgDataHome === undefined) delete process.env.XDG_DATA_HOME
      else process.env.XDG_DATA_HOME = prevXdgDataHome
      if (prevStartupDiscovery === undefined) delete process.env.HMOC_STEWARD_STARTUP_DISCOVERY
      else process.env.HMOC_STEWARD_STARTUP_DISCOVERY = prevStartupDiscovery
      rmSync(sandboxRoot, { recursive: true, force: true })
    }

    expect(gitStatusPorcelain(STEWARD_ROOT)).toBe(stewardGitBefore)
  })

  test("Gate 3: @opentui/solid@0.9.12 KeymapLayer command-shape rules and scoped base vs global layer under nativeSceneVerify: true", async () => {
    const [activeRoute, setActiveRoute] = createSignal<Route>({ type: "plugin", id: "hivemind-substrate", name: "substrate" })
    const [activeTab, setActiveTab] = createSignal("1:Agents")
    const [commandCount, setCommandCount] = createSignal(0)
    const [composerText, setComposerText] = createSignal("")
    const triggeredCommands: string[] = []
    let cockpitBox: RenderableType | null = null
    let composerBox: RenderableType | null = null

    const commands: KeymapCommand[] = COCKPIT_SHORTCUTS.map(([id, bind]) => ({
      id,
      bind,
      run: () => {
        triggeredCommands.push(id)
        setCommandCount((c) => c + 1)
        const tabByCmd: Record<string, string> = {
          "substrate.tab.agents": "1:Agents", "substrate.tab.timeline": "2:Timeline",
          "substrate.tab.actions": "3:Actions", "substrate.tab.harnesses": "4:Harnesses",
        }
        if (tabByCmd[id]) setActiveTab(tabByCmd[id])
      },
    }))

    const scopedLayer: KeymapLayer = {
      mode: "base",
      enabled: () => { const r = activeRoute(); return r.type === "plugin" && r.name === "substrate" },
      target: () => cockpitBox,
      commands,
    }
    const globalLayer: KeymapLayer = { mode: "global", commands }

    expect(validateKeymapLayerCommands(scopedLayer)).toEqual({ named: 14, inline: 0 })
    expect(validateKeymapLayerCommands(globalLayer)).toEqual({ named: 14, inline: 0 })
    expect(() => validateKeymapLayerCommands({ commands: [{ id: "", bind: "a", run: () => {} }] })).toThrow("Keymap command IDs cannot be empty")
    expect(() => validateKeymapLayerCommands({ commands: [{ id: "substrate.x", bind: "", run: () => {} }] })).toThrow("Keymap command bindings cannot be empty")
    expect(() => validateKeymapLayerCommands({ commands: [{ palette: true, bind: "a", run: () => {} }] })).toThrow("Palette commands require an ID")
    expect(() => validateKeymapLayerCommands({ commands: [{ slash: { name: "sub" }, bind: "a", run: () => {} }] })).toThrow("Slash commands require an ID")
    expect(() => validateKeymapLayerCommands({ commands: [{ run: () => {} }] })).toThrow("Inline keymap commands require bind")

    const makeFocusBox = (height: number, textFn: () => string): RenderableType => {
      const box = createElement("box")
      setProp(box, "focusable", true)
      setProp(box, "height", height)
      if (!(box instanceof Renderable)) throw new Error("expected box element to be Renderable")
      const label = createElement("text")
      insert(label, textFn)
      insert(box, label)
      return box
    }

    let activeLayer: KeymapLayer = scopedLayer
    const screen = await testRender(
      () => {
        const root = createElement("box")
        setProp(root, "flexDirection", "column")
        setProp(root, "width", "100%")
        setProp(root, "height", "100%")
        cockpitBox = makeFocusBox(4, () => `Substrate Cockpit [${activeTab()}] cmds=${commandCount()}`)
        composerBox = makeFocusBox(3, () => `OpenCode Composer: ${composerText()}`)
        useKeyboard((event) => {
          if (dispatchKeymapLayer(activeLayer, event)) return
          if (composerBox?.focused && event.sequence.length === 1) setComposerText((prev) => prev + event.sequence)
        })
        insert(root, [cockpitBox, composerBox])
        return root as unknown as JSX.Element
      },
      { width: 100, height: 32, nativeSceneVerify: true },
    )

    try {
      await screen.renderOnce()
      cockpitBox!.focus()

      const allShortcuts = ["1", "2", "3", "4", "j", "k", "a", "A", "d", "y", "h", "p", "/", "x"] as const
      for (const key of allShortcuts) screen.mockInput.pressKey(key)
      await screen.renderOnce()
      expect(triggeredCommands).toEqual(COCKPIT_SHORTCUTS.map(([id]) => id))
      expect(composerText()).toBe("")
      expect(screen.captureCharFrame()).toContain("Substrate Cockpit [4:Harnesses] cmds=14")

      // Shifting focus onto composer on the substrate route must yield via KeymapLayer.target().
      composerBox!.focus()
      triggeredCommands.length = 0
      screen.mockInput.pressKey("a")
      await screen.renderOnce()
      expect(triggeredCommands).toEqual([])
      expect(composerText()).toBe("a")

      setComposerText("")
      setActiveRoute({ type: "session", sessionID: "ses_host_1" })
      composerBox!.focus()
      for (const key of allShortcuts) screen.mockInput.pressKey(key)
      await screen.renderOnce()
      expect(triggeredCommands).toEqual([])
      expect(composerText()).toBe("1234jkaAdyhp/x")
      expect(screen.captureCharFrame()).toContain("OpenCode Composer: 1234jkaAdyhp/x")

      // Contrast with an unscoped mode: "global" layer — it hijacks composer typing on a session route.
      activeLayer = globalLayer
      setComposerText("")
      triggeredCommands.length = 0
      screen.mockInput.pressKey("a")
      await screen.renderOnce()
      expect(triggeredCommands).toEqual(["substrate.action.allowOnce"])
      expect(composerText()).toBe("")
    } finally {
      await screen.dispose()
    }
  })
})
