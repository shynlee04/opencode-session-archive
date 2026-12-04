import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { builtinModules } from "node:module"
import path from "node:path"
import type { Plugin } from "@opencode/plugin"
import plugin, * as pluginExports from "../src/plugin.ts"
import { JIT_SKELETON_MARKER, estimateTokens } from "../src/archive/primitives.ts"
import { recordVerificationReceipt } from "../src/governance/closeout-gate.ts"
import { writerLockPathForDb } from "../src/honeycomb/outbox-repo.ts"
import { initSyncDatabase, openReadOnlyIndexDatabase } from "../src/honeycomb/schema-ddl.ts"
import { NATIVE_CONSUMED_KEY, SUBSTRATE_ONBOARDING_ENTRY_KEY } from "../src/viewports/context-hook.ts"
import { addMessage, addProject, addSession, makeDbFile, makeTmpDir, PROJECT_ID } from "./helpers.ts"

interface AddedTool {
  name: string
  options?: { namespace?: string; codemode?: boolean }
  description: string
  input?: Record<string, unknown>
  execute: (input: any, context: any) => Promise<{ content?: any; metadata?: any }>
}

const setup = async (options: Record<string, unknown>, projectRoot: string, seedMessages: any[] = []) => {
  const namespaces: { name: string; description: string }[] = []
  const added: AddedTool[] = []
  const sessionHooks = new Map<string, (event: any) => Promise<void> | void>()
  const toolHooks = new Map<string, (event: any) => Promise<void> | void>()
  const instructionPuts: Array<{ sessionID: string; key: string; value: string }> = []
  const subscribedEventOptions: Array<{ types?: readonly string[]; signal?: AbortSignal } | undefined> = []
  const pendingEventResolvers: Array<(res: IteratorResult<any>) => void> = []
  const bufferedEvents: any[] = []
  const emitEvent = async (event: any) => {
    const resolver = pendingEventResolvers.shift()
    if (resolver) {
      resolver({ value: event, done: false })
    } else {
      bufferedEvents.push(event)
    }
    await new Promise((r) => setTimeout(r, 40))
  }
  let registeredRpc: { def: any; handlers: any } | null = null

  const ctx = {
    options,
    location: { project: { id: PROJECT_ID, canonical: projectRoot } },
    session: {
      hook: async (name: string, fn: (event: any) => Promise<void> | void) => {
        sessionHooks.set(name, fn)
        return { dispose: async () => {} }
      },
      context: async (_input: { sessionID: string }) => seedMessages,
      get: async (sessionID: string) => ({ id: sessionID, parentID: null }),
      instructions: {
        entry: {
          put: async (entry: { sessionID: string; key: string; value: string }) => {
            instructionPuts.push(entry)
          },
        },
      },
    },
    event: {
      subscribe: async (opts?: { types?: readonly string[]; signal?: AbortSignal }) => {
        subscribedEventOptions.push(opts)
        return {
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
                  pendingEventResolvers.push((res) => {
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
        }
      },
    },
    rpc: {
      register: async (def: any, handlers: any) => {
        registeredRpc = { def, handlers }
        return { emit: () => {}, dispose: async () => {} }
      },
    },
    tool: {
      hook: async (name: string, fn: (event: any) => Promise<void> | void) => {
        toolHooks.set(name, fn)
        return { dispose: async () => {} }
      },
      transform: async (callback: (editor: unknown) => void) => {
        callback({
          list: () => added,
          get: (id: string) =>
            added.find((t) => (t.options?.namespace ? `${t.options.namespace}.${t.name}` : t.name) === id || t.name === id),
          namespace: (ns: { name: string; description: string }) => namespaces.push(ns),
          add: (tool: AddedTool) => added.push(tool),
          update: () => {},
          remove: () => {},
        })
        return { dispose: async () => {} }
      },
    },
  }
  const cleanup = await plugin.setup(ctx as unknown as Plugin.Context)
  const findTool = (qualifiedOrName: string): AddedTool => {
    const found = added.find(
      (t) =>
        (t.options?.namespace ? `${t.options.namespace}.${t.name}` : t.name) === qualifiedOrName ||
        t.name === qualifiedOrName,
    )
    if (!found) throw new Error(`Tool not found: ${qualifiedOrName}`)
    return found
  }
  return {
    namespaces,
    added,
    findTool,
    sessionHooks,
    toolHooks,
    instructionPuts,
    subscribedEventOptions,
    emitEvent,
    registeredRpc,
    cleanup,
  }
}

const toolContext = (sessionID: string) =>
  ({
    sessionID,
    agent: "build",
    messageID: "msg_ctx",
    id: "call_ctx",
    signal: new AbortController().signal,
    progress: async () => {},
  }) as unknown as Parameters<AddedTool["execute"]>[1]

const seedDb = (projectRoot = "/repo") => {
  const dir = makeTmpDir()
  const { db, dbPath } = makeDbFile(dir)
  addProject(db)
  addSession(db, { id: "ses_root", directory: projectRoot, title: "Wave 2 slice 1 architecture review" })
  addMessage(db, {
    id: "m1",
    session_id: "ses_root",
    type: "user",
    seq: 1,
    data: { time: { created: 1 }, text: "Please implement Wave 2 slice 1 and verify bun test passes." },
  })
  addMessage(db, {
    id: "m2",
    session_id: "ses_root",
    type: "assistant",
    seq: 2,
    data: {
      time: { created: 2, completed: 3 },
      content: [
        {
          type: "tool",
          id: "call_read_1",
          name: "read",
          state: {
            status: "completed",
            input: { filePath: "src/sample.ts" },
            content: [{ type: "text", text: "export function computeAlpha(): number { return 42 }\n" }],
          },
        },
      ],
    },
  })
  db.close()
  return dbPath
}

describe("CTL0-06: Thin plugin shell, 6-tool router, zero sync-on-read, Steward-scoped hooks & loud ValidationError", () => {
  test("registers exact 6 canonical codemode:true tools and retires substrate.viewport, archive.persist, and ctx.context-prune", async () => {
    const projectRoot = makeTmpDir()
    const { namespaces, added, findTool } = await setup({ dbPath: seedDb(projectRoot) }, projectRoot)
    expect(namespaces.map((n) => n.name)).toEqual(["substrate"])

    const qualifiedNames = added.map((t) => (t.options?.namespace ? `${t.options.namespace}.${t.name}` : t.name))
    expect(qualifiedNames).toEqual([
      "substrate.intel",
      "substrate.trace",
      "substrate.recall",
      "substrate.resolve",
      "substrate.valve",
      "substrate.gov",
    ])
    for (const id of qualifiedNames) {
      expect(findTool(id).options).toMatchObject({ namespace: "substrate", codemode: true })
    }
    expect(() => findTool("substrate.viewport")).toThrow("Tool not found")
    expect(() => findTool("archive.persist")).toThrow("Tool not found")
    expect(() => findTool("ctx.context-prune")).toThrow("Tool not found")
  })

  test("options.direct registers all 6 tools with codemode: false", async () => {
    const projectRoot = makeTmpDir()
    const { added } = await setup({ dbPath: seedDb(projectRoot), direct: true }, projectRoot)
    expect(added.length).toBe(6)
    for (const tool of added) {
      expect(tool.options).toMatchObject({ namespace: "substrate", codemode: false })
    }
  })

  test("throws typed ValidationError on unknown actions and invalid params across all 6 tools (never falls back to status)", async () => {
    const ValidationErrorCtor = (pluginExports as Record<string, any>).ValidationError
    expect(typeof ValidationErrorCtor).toBe("function")

    const projectRoot = makeTmpDir()
    const { findTool } = await setup({ dbPath: seedDb(projectRoot) }, projectRoot)
    const ctx = toolContext("ses_root")

    for (const id of [
      "substrate.intel",
      "substrate.trace",
      "substrate.recall",
      "substrate.resolve",
      "substrate.valve",
      "substrate.gov",
    ]) {
      let caught: unknown
      try {
        await findTool(id).execute({ action: "bogus" }, ctx)
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(ValidationErrorCtor)
      expect((caught as { code?: string }).code).toBe("VALIDATION_ERROR")
    }

    await expect(findTool("substrate.resolve").execute({ action: "blob" }, ctx)).rejects.toBeInstanceOf(
      ValidationErrorCtor,
    )
    await expect(
      findTool("substrate.resolve").execute({ action: "blob", blob: "deadbeef1234", maxTokens: 0 }, ctx),
    ).rejects.toBeInstanceOf(ValidationErrorCtor)
    await expect(
      findTool("substrate.recall").execute({ action: "query", query: "   " }, ctx),
    ).rejects.toBeInstanceOf(ValidationErrorCtor)
    await expect(
      findTool("substrate.valve").execute({ action: "prune", mode: "bogus" }, ctx),
    ).rejects.toBeInstanceOf(ValidationErrorCtor)
    await expect(
      findTool("substrate.intel").execute({ action: "overview", format: "xml" }, ctx),
    ).rejects.toBeInstanceOf(ValidationErrorCtor)
  })

  test("REQ-CTL-03 zero sync-on-read: cold-repo read tools, RPC snapshot, compaction hook, and execute.after never create or write index.sqlite", async () => {
    const projectRoot = makeTmpDir()
    mkdirSync(path.join(projectRoot, "src"), { recursive: true })
    const bigFile = path.join(projectRoot, "src", "cold.ts")
    const lines = Array.from({ length: 40 }, (_, i) => `export function coldFn${i + 1}(x: number): number { return x + ${i + 1} }`)
    writeFileSync(bigFile, `${lines.join("\n")}\n`, "utf8")

    const indexDbPath = path.join(projectRoot, ".session-archive", "index.sqlite")
    const { findTool, sessionHooks, toolHooks, registeredRpc } = await setup(
      { dbPath: seedDb(projectRoot) },
      projectRoot,
    )
    const ctx = toolContext("ses_root")

    const intelRes = await findTool("substrate.intel").execute({ action: "overview" }, ctx)
    expect(intelRes.metadata.ok).toBe(true)

    const recallStatus = await findTool("substrate.recall").execute({ action: "status" }, ctx)
    expect(recallStatus.metadata.ok).toBe(true)

    const recallQuery = await findTool("substrate.recall").execute({ action: "query", query: "Wave 2" }, ctx)
    expect(recallQuery.metadata.ok).toBe(true)

    const recallTimeline = await findTool("substrate.recall").execute({ action: "timeline" }, ctx)
    expect(recallTimeline.metadata.ok).toBe(true)

    const recallProv = await findTool("substrate.recall").execute({ action: "provenance" }, ctx)
    expect(recallProv.metadata.ok).toBe(true)

    const recallComp = await findTool("substrate.recall").execute({ action: "compaction" }, ctx)
    expect(recallComp.metadata.ok).toBe(true)

    const valveStatus = await findTool("substrate.valve").execute({ action: "status" }, ctx)
    expect(valveStatus.metadata.ok).toBe(true)

    const govAudit = await findTool("substrate.gov").execute({ action: "audit" }, ctx)
    expect(govAudit.metadata.ok).toBe(true)
    expect(govAudit.metadata.readiness).toBe("uninitialized")

    const govVerify = await findTool("substrate.gov").execute({ action: "verify" }, ctx)
    expect(govVerify.metadata.ok).toBe(true)

    const snap = await (registeredRpc as any).handlers.snapshot({ sessionID: "ses_root" })
    expect(snap.resolvedSessionID).toBe("ses_root")

    const compEvent = { sessionID: "ses_root", system: [] as Array<{ type: "text"; text: string }> }
    await sessionHooks.get("compaction")!(compEvent)
    expect(compEvent.system.length).toBe(1)

    const afterEvent = {
      tool: "read",
      sessionID: "ses_root",
      agent: "build",
      messageID: "m_r1",
      id: "call_r1",
      input: { filePath: bigFile },
      status: "completed" as const,
      result: {
        content: [
          `Read file ${bigFile}, lines 1-10`,
          ...lines.slice(0, 10).map((l, idx) => `${idx + 1}: ${l}`),
          "[Output truncated. Continue reading with offset: 11]",
        ].join("\n"),
      },
    }
    await toolHooks.get("execute.after")!(afterEvent)
    expect(String(afterEvent.result.content)).toContain(JIT_SKELETON_MARKER)
    expect(String(afterEvent.result.content)).toContain("coldFn11")
    const footerPart = String(afterEvent.result.content).slice(String(afterEvent.result.content).indexOf(JIT_SKELETON_MARKER))
    expect(estimateTokens(footerPart)).toBeLessThanOrEqual(180)

    // CRITICAL INVARIANT: ZERO read paths created index.sqlite!
    expect(existsSync(indexDbPath)).toBe(false)
  })

  test("REQ-CTL-02 Steward-scoped context & compaction hooks preserve system[0], skip Steward providers, yield on event.result, and publish async onboarding on idle", async () => {
    const projectRoot = makeTmpDir()
    const messages: any[] = [
      { id: "u1", type: "user", content: [{ type: "text", text: "Run autonomous multi-step build" }] },
    ]
    for (let i = 1; i <= 15; i++) {
      messages.push({
        id: `a_${i}`,
        type: "assistant",
        content: [
          {
            type: "tool",
            id: `call_${i}`,
            name: "read",
            state: {
              status: "completed",
              input: { filePath: `src/mod${i}.ts` },
              content: [{ type: "text", text: `// file ${i}\n` + "export const x = 1;\n".repeat(40) }],
            },
          },
        ],
      })
    }

    const { findTool, sessionHooks, instructionPuts, emitEvent } = await setup(
      { dbPath: seedDb(projectRoot) },
      projectRoot,
      messages,
    )
    const valveTool = findTool("substrate.valve")
    const pruneRes = await valveTool.execute(
      { action: "prune", mode: "step-window", keepRecentSteps: 5 },
      toolContext("ses_root"),
    )
    expect(String(pruneRes.content)).toContain("WorkingSetValve armed for session")
    expect(String(pruneRes.content)).toContain("10/15 assistant steps thinned")
    expect(estimateTokens(String(pruneRes.content))).toBeLessThan(250)

    const contextHook = sessionHooks.get("context")!
    const compactionHook = sessionHooks.get("compaction")!

    // 1. Steward-owned providers MUST be skipped with 0 mutations to messages, system, or NATIVE_CONSUMED_KEY
    for (const providerID of ["devin-native", "antigravity-native", "devin", "antigravity"]) {
      const stewardMessages = JSON.parse(JSON.stringify(messages))
      const snapshotBefore = JSON.stringify(stewardMessages)
      const stewardEvent = {
        sessionID: "ses_root",
        model: { providerID, id: "steward-model" },
        options: { [NATIVE_CONSUMED_KEY]: "sha256:native-proof" },
        messages: stewardMessages,
        system: ["IMMUTABLE_STEWARD_PREFIX"],
      }
      await contextHook(stewardEvent)
      expect(stewardEvent.system).toEqual(["IMMUTABLE_STEWARD_PREFIX"])
      expect(stewardEvent.options[NATIVE_CONSUMED_KEY]).toBe("sha256:native-proof")
      expect(JSON.stringify(stewardEvent.messages)).toBe(snapshotBefore)
    }

    // 2. Non-Steward provider keeps system[0] byte-identical, appends manifest to tail, < 2ms, 0 onboarding puts inside context
    const normalEvent = {
      sessionID: "ses_root",
      model: { providerID: "anthropic", id: "claude-sonnet" },
      messages: JSON.parse(JSON.stringify(messages)),
      system: ["IMMUTABLE_BASE_PREFIX"],
    }
    const t0 = performance.now()
    await contextHook(normalEvent)
    expect(performance.now() - t0).toBeLessThan(10)
    expect(normalEvent.system[0]).toBe("IMMUTABLE_BASE_PREFIX")
    expect(normalEvent.system[normalEvent.system.length - 1]).toContain("WorkingMemoryManifest")
    expect(normalEvent.messages[1].content[0].state.content[0].text).toContain("[Pruned read")
    expect(instructionPuts.length).toBe(0)

    // 3. substrate.resolve resolves pruned blob with hard maxTokens enforcement (no post-hoc slicing)
    const match = /blob:([0-9a-f]{12})/.exec(normalEvent.messages[1].content[0].state.content[0].text)
    expect(match).not.toBeNull()
    const resolveFull = await findTool("substrate.resolve").execute(
      { action: "blob", blob: match![1] },
      toolContext("ses_root"),
    )
    expect(String(resolveFull.content)).toContain("export const x = 1;")

    const resolveCapped = await findTool("substrate.resolve").execute(
      { action: "ref", ref: match![1], maxTokens: 20 },
      toolContext("ses_root"),
    )
    expect(resolveCapped.metadata.truncated).toBe(true)
    expect(resolveCapped.metadata.tokens).toBeLessThanOrEqual(20)
    expect(estimateTokens(String(resolveCapped.content))).toBeLessThanOrEqual(20)
    expect(typeof resolveCapped.metadata.continuationHandle).toBe("string")

    // 4. Compaction hook yields immediately when event.result !== undefined or provider is Steward-owned
    const existingResultEvent = {
      sessionID: "ses_root",
      system: ["SYS_PREFIX"],
      result: { summary: "foreign steward summary" },
    }
    await compactionHook(existingResultEvent)
    expect(existingResultEvent.system).toEqual(["SYS_PREFIX"])

    const stewardCompactionEvent = {
      sessionID: "ses_root",
      model: { providerID: "devin-native", id: "devin" },
      system: ["STEWARD_COMPACT_PREFIX"],
    }
    await compactionHook(stewardCompactionEvent)
    expect(stewardCompactionEvent.system).toEqual(["STEWARD_COMPACT_PREFIX"])

    // 5. Idle transition runs background sync AND publishes async onboarding entry via instructions.entry.put
    await emitEvent({
      type: "session.status",
      properties: { sessionID: "ses_root", status: { type: "idle" } },
    })
    expect(existsSync(path.join(projectRoot, ".session-archive", "index.sqlite"))).toBe(true)
    expect(instructionPuts.length).toBeGreaterThanOrEqual(1)
    expect(instructionPuts[0]!.sessionID).toBe("ses_root")
    expect(instructionPuts[0]!.key).toBe(SUBSTRATE_ONBOARDING_ENTRY_KEY)
    expect(estimateTokens(instructionPuts[0]!.value)).toBeLessThanOrEqual(600)

    const resetRes = await valveTool.execute({ action: "reset" }, toolContext("ses_root"))
    expect(String(resetRes.content)).toContain("WorkingSetValve reset")
  })

  test("substrate.valve prune falls back to read-only sqliteSource when ctx.session.context returns empty", async () => {
    const projectRoot = makeTmpDir()
    const dir = makeTmpDir()
    const { db, dbPath } = makeDbFile(dir)
    addProject(db)
    addSession(db, { id: "ses_sql_fallback", directory: projectRoot, title: "SQLite Fallback Session" })
    addMessage(db, {
      id: "m_u1",
      session_id: "ses_sql_fallback",
      type: "user",
      seq: 1,
      data: { time: { created: 1 }, text: "Read and analyze all modules" },
    })
    for (let i = 1; i <= 10; i++) {
      addMessage(db, {
        id: `m_a_${i}`,
        session_id: "ses_sql_fallback",
        type: "assistant",
        seq: i + 1,
        data: {
          time: { created: i + 1, completed: i + 2 },
          content: [
            {
              type: "tool",
              id: `call_sql_${i}`,
              name: "read",
              state: {
                status: "completed",
                input: { filePath: `src/f${i}.ts` },
                content: [{ type: "text", text: `Read file src/f${i}.ts, lines 1-2\n1: export const a = ${i}\n2: export const b = ${i}` }],
              },
            },
          ],
        },
      })
    }
    db.close()

    const { findTool } = await setup({ dbPath }, projectRoot, [])
    const pruneRes = await findTool("substrate.valve").execute(
      { action: "prune", mode: "step-window", keepRecentSteps: 4 },
      toolContext("ses_sql_fallback"),
    )
    expect(String(pruneRes.content)).toContain("6/10 assistant steps thinned")
    expect(String(pruneRes.content)).toContain("src/f1.ts")
  })

  test("after idle background sync, substrate.{intel,recall,gov,valve} query index.sqlite strictly read-only without mutating it", async () => {
    const projectRoot = makeTmpDir()
    mkdirSync(path.join(projectRoot, "src"), { recursive: true })
    writeFileSync(path.join(projectRoot, "AGENTS.md"), "# Agents\n", "utf8")
    writeFileSync(
      path.join(projectRoot, "src", "sample.ts"),
      "export function computeAlpha(x: number): number {\n  return x + 42\n}\n",
      "utf8",
    )
    writeFileSync(
      path.join(projectRoot, "src", "caller.ts"),
      'import { computeAlpha } from "./sample.ts"\nexport function runCaller(): number { return computeAlpha(1) }\n',
      "utf8",
    )

    const { findTool, subscribedEventOptions, emitEvent, registeredRpc } = await setup(
      { dbPath: seedDb(projectRoot) },
      projectRoot,
    )
    expect(subscribedEventOptions[0]?.types).toEqual(["session.status", "session.idle"])
    expect((registeredRpc as any)?.def?.id).toBe("hivemind-substrate")

    await emitEvent({
      type: "session.idle",
      properties: { sessionID: "ses_root" },
    })

    const indexDbPath = path.join(projectRoot, ".session-archive", "index.sqlite")
    expect(existsSync(indexDbPath)).toBe(true)
    const mtimeBefore = statSync(indexDbPath).mtimeMs

    const ctx = toolContext("ses_root")
    const recall = findTool("substrate.recall")
    const intel = findTool("substrate.intel")
    const gov = findTool("substrate.gov")
    const valve = findTool("substrate.valve")

    const statusJson = JSON.parse(String((await recall.execute({ action: "status", format: "json" }, ctx)).content))
    expect(statusJson.ok).toBe(true)
    expect(statusJson.action).toBe("status")
    expect(statusJson.sessionID).toBe("ses_root")
    expect(statusJson.data?.content).toBeUndefined()
    expect(statusJson.data?.markdown).toBeUndefined()

    const queryRes = await recall.execute({ action: "query", query: "Wave 2 slice 1" }, ctx)
    expect(String(queryRes.content)).toContain("ses_root")

    const timelineRes = await recall.execute({ action: "timeline" }, ctx)
    expect(String(timelineRes.content)).toContain("ses_root")

    const provRes = await recall.execute({ action: "provenance" }, ctx)
    expect(String(provRes.content)).toContain("Provenance")

    const compRes = await recall.execute({ action: "compaction", format: "json" }, ctx)
    const compJson = JSON.parse(String(compRes.content))
    expect(compJson.ok).toBe(true)
    expect(compJson.budgetTokens).toBe(1200)
    expect(String(compJson.content)).toContain("Headline & Gate")

    const overviewRes = await intel.execute({ action: "overview", maxTokens: 400 }, ctx)
    expect(String(overviewRes.content)).toContain("src/sample.ts")
    expect(overviewRes.metadata.tokens).toBeLessThanOrEqual(400)

    const impactRes = await intel.execute({ action: "impact", path: "src/sample.ts", maxTokens: 400 }, ctx)
    expect(String(impactRes.content)).toContain("src/caller.ts")

    const similarRes = await intel.execute({ action: "similar", query: "computeAlpha", maxTokens: 400 }, ctx)
    expect(String(similarRes.content)).toContain("computeAlpha")

    const driftRes = await intel.execute({ action: "drift", maxTokens: 400 }, ctx)
    expect(driftRes.metadata.ok).toBe(true)

    const govRes = await gov.execute({ action: "audit" }, ctx)
    expect(govRes.metadata.readiness).toBe("partial")
    expect(String(govRes.content)).toContain("AGENTS.md")

    const valveStatus = await valve.execute({ action: "status" }, ctx)
    expect(estimateTokens(String(valveStatus.content))).toBeLessThan(250)
    expect(String(valveStatus.content)).toContain("src/sample.ts")

    // Read calls must NOT have modified index.sqlite
    expect(statSync(indexDbPath).mtimeMs).toBe(mtimeBefore)
  })

  test("CTL0-06 remediation: hard maxTokens caps, recall scope/sessionID, gov.verify discrimination, error JSON ok:false, outbox drain + lock release, JIT partial/idempotency, and Plugin.Cleanup abort", async () => {
    const ValidationErrorCtor = (pluginExports as Record<string, any>).ValidationError
    const projectRoot = makeTmpDir()
    mkdirSync(path.join(projectRoot, "src"), { recursive: true })
    // Seed 26 files so default intel overview (800 tok) and similar (600 tok) exercise hard bounding
    for (let i = 1; i <= 26; i++) {
      writeFileSync(
        path.join(projectRoot, "src", `module_${String(i).padStart(2, "0")}.ts`),
        [
          `export function computeSubstrateGraphMetric${i}(inputAlpha: number, inputBeta: number): number { return inputAlpha + inputBeta + ${i} }`,
          `export function analyzeArchitecturePipeline${i}(payloadText: string): string { return payloadText.slice(0, ${i}) }`,
          `export function verifyControlPlaneContract${i}(flagValue: boolean): boolean { return flagValue }`,
          `export function reconcileContinuitySnapshot${i}(sessionId: string): string { return sessionId }`,
          `export function renderDeterministicReport${i}(titleText: string): string { return titleText }`,
        ].join("\n") + "\n",
        "utf8",
      )
    }

    const hostDir = makeTmpDir()
    const { db: hostDb, dbPath } = makeDbFile(hostDir)
    addProject(hostDb, PROJECT_ID, projectRoot)
    addSession(hostDb, { id: "ses_alpha_1", directory: projectRoot, title: "Alpha pipeline telemetry review one" })
    addMessage(hostDb, {
      id: "ma1",
      session_id: "ses_alpha_1",
      type: "user",
      seq: 1,
      data: { time: { created: 10 }, text: "Review alpha pipeline telemetry and verify control plane invariants " + "detail ".repeat(40) },
    })
    addSession(hostDb, { id: "ses_alpha_2", directory: projectRoot, title: "Alpha pipeline telemetry review two" })
    addMessage(hostDb, {
      id: "ma2",
      session_id: "ses_alpha_2",
      type: "user",
      seq: 1,
      data: { time: { created: 20 }, text: "Second session focusing on alpha pipeline telemetry for session two isolation" },
    })
    hostDb.close()

    const { findTool, toolHooks, subscribedEventOptions, emitEvent, cleanup } = await setup({ dbPath }, projectRoot)
    const intel = findTool("substrate.intel")
    const recall = findTool("substrate.recall")
    const trace = findTool("substrate.trace")
    const gov = findTool("substrate.gov")
    const ctx1 = toolContext("ses_alpha_1")
    const ctx2 = toolContext("ses_alpha_2")

    // Sync both sessions into index.sqlite
    await emitEvent({ type: "session.idle", properties: { sessionID: "ses_alpha_1" } })
    await emitEvent({ type: "session.idle", properties: { sessionID: "ses_alpha_2" } })

    const indexDbPath = path.join(projectRoot, ".session-archive", "index.sqlite")
    expect(existsSync(indexDbPath)).toBe(true)

    // 1. Hard token caps: default AND explicit tight maxTokens must NEVER be exceeded (including telemetry footer)
    const intelDefaultOverview = await intel.execute({ action: "overview" }, ctx1)
    expect(estimateTokens(String(intelDefaultOverview.content))).toBeLessThanOrEqual(800)

    const intelTightOverview = await intel.execute({ action: "overview", maxTokens: 25 }, ctx1)
    expect(estimateTokens(String(intelTightOverview.content))).toBeLessThanOrEqual(25)

    const intelDefaultSimilar = await intel.execute({ action: "similar", query: "computeSubstrateGraphMetric" }, ctx1)
    expect(estimateTokens(String(intelDefaultSimilar.content))).toBeLessThanOrEqual(600)

    const intelTightSimilar = await intel.execute({ action: "similar", query: "computeSubstrateGraphMetric", maxTokens: 20 }, ctx1)
    expect(estimateTokens(String(intelTightSimilar.content))).toBeLessThanOrEqual(20)

    const recallDefaultQuery = await recall.execute({ action: "query", query: "alpha pipeline telemetry" }, ctx1)
    expect(estimateTokens(String(recallDefaultQuery.content))).toBeLessThanOrEqual(600)

    const recallTightQuery = await recall.execute({ action: "query", query: "alpha pipeline telemetry", maxTokens: 25 }, ctx1)
    expect(estimateTokens(String(recallTightQuery.content))).toBeLessThanOrEqual(25)
    expect(recallTightQuery.metadata.truncated).toBe(true)

    const recallDefaultComp = await recall.execute({ action: "compaction" }, ctx1)
    expect(estimateTokens(String(recallDefaultComp.content))).toBeLessThanOrEqual(1200)

    const recallTightComp = await recall.execute({ action: "compaction", maxTokens: 30 }, ctx1)
    expect(estimateTokens(String(recallTightComp.content))).toBeLessThanOrEqual(30)

    // 2. Recall scope validation & sessionID forwarding
    await expect(
      recall.execute({ action: "query", query: "alpha", scope: "bogus" }, ctx1),
    ).rejects.toBeInstanceOf(ValidationErrorCtor)

    const scopedBySession = await recall.execute(
      { action: "query", query: "alpha pipeline telemetry", sessionID: "ses_alpha_2" },
      ctx1,
    )
    expect(String(scopedBySession.content)).toContain("ses_alpha_2")
    expect(String(scopedBySession.content)).not.toContain("ses_alpha_1")

    const scopedViaScopeFlag = await recall.execute(
      { action: "query", query: "alpha pipeline telemetry", scope: "session" },
      ctx2,
    )
    expect(String(scopedViaScopeFlag.content)).toContain("ses_alpha_2")
    expect(String(scopedViaScopeFlag.content)).not.toContain("ses_alpha_1")

    // 3. formatToolResult error JSON envelope has top-level ok === false and no data.ok
    const traceErr = await trace.execute({ action: "package", format: "json" }, ctx1)
    expect(traceErr.metadata.ok).toBe(false)
    const traceErrJson = JSON.parse(String(traceErr.content))
    expect(traceErrJson.ok).toBe(false)
    expect(traceErrJson.data?.ok).toBeUndefined()

    // 4. gov.verify pass vs fail discrimination (legacy chain + failing receipt MUST NOT pass)
    const rwDb = initSyncDatabase(indexDbPath)
    try {
      rwDb.prepare(`
        INSERT OR REPLACE INTO provenance_chain (
          chain_id, root_session_id, finding_id, finding_summary, child_session_id,
          decision_pivot_seq, target_path, read_or_review_blob_sha, repair_blob_sha,
          verification_command, verification_exit_code, verification_blob_ref,
          disk_blob_sha, staleness_status, updated_at
        ) VALUES ('ch_gov_1', 'ses_alpha_1', 'F-GOV', 'legacy', null, 1, 'src/module_01.ts', 'aaa', 'aaa', 'bun test', 0, 'blob:aaa', 'aaa', 'VERIFIED_FRESH', '2026-12-04T00:00:00Z')
      `).run()
      rwDb.prepare(`
        INSERT INTO verification_receipt (
          receipt_uri, session_id, turn_index, command, cwd, exit_code, outcome,
          git_head_sha, worktree_tree_sha, test_files_sha256_json, output_blob_sha, duration_ms, executed_at
        ) VALUES ('hm://receipt/r_fail', 'ses_alpha_1', 1, 'bun test', ?, 1, 'fail', 'h1', 't1', '{}', null, 10, 1000)
      `).run(projectRoot)
    } finally {
      rwDb.close()
    }
    const govFail = await gov.execute({ action: "verify", reqAnchors: ["REQ-CTL-03"] }, ctx1)
    expect(govFail.metadata.verified).toBe(false)
    expect(String(govFail.content)).toContain("UNVERIFIED")

    // Tampered/fake hash passing receipt (worktree_tree_sha='t1', no REQ anchors) MUST STILL be rejected
    const rwDbTampered = initSyncDatabase(indexDbPath)
    try {
      rwDbTampered.prepare(`
        INSERT INTO verification_receipt (
          receipt_uri, session_id, turn_index, command, cwd, exit_code, outcome,
          git_head_sha, worktree_tree_sha, test_files_sha256_json, output_blob_sha, duration_ms, executed_at
        ) VALUES ('hm://receipt/r_fake', 'ses_alpha_1', 2, 'bun test', ?, 0, 'pass', 'h1', 't1', '{}', null, 10, 2000)
      `).run(projectRoot)
    } finally {
      rwDbTampered.close()
    }
    const govFake = await gov.execute({ action: "verify", reqAnchors: ["REQ-CTL-03"] }, ctx1)
    expect(govFake.metadata.verified).toBe(false)
    expect(String(govFake.content)).toContain("UNVERIFIED")

    // Genuine passing receipt with real worktree_tree_sha + REQ anchor passes tamper-evident verifyCloseoutReceipt
    const rwDb2 = initSyncDatabase(indexDbPath)
    try {
      recordVerificationReceipt(rwDb2, {
        receiptId: "r_pass",
        sessionId: "ses_alpha_1",
        canonicalRoot: projectRoot,
        testCommand: "bun test",
        exitCode: 0,
        reqAnchors: ["REQ-CTL-03"],
        executedAt: 3000,
      })
    } finally {
      rwDb2.close()
    }
    const govPass = await gov.execute({ action: "verify", reqAnchors: ["REQ-CTL-03"] }, ctx1)
    expect(govPass.metadata.verified).toBe(true)
    expect(String(govPass.content)).toContain("PASS")

    // 5. execute.after(write) -> effect_outbox pending enqueue (not skill) -> session.idle drain + .writer.lock release
    const editedFile = path.join(projectRoot, "src", "module_01.ts")
    writeFileSync(editedFile, "export function freshlyWrittenSymbol(): number { return 999 }\n", "utf8")
    await toolHooks.get("execute.after")!({
      tool: "write",
      sessionID: "ses_alpha_1",
      agent: "build",
      messageID: "m_w1",
      id: "call_w1",
      input: { filePath: editedFile },
      status: "completed",
      result: { content: "Wrote src/module_01.ts" },
    })
    await toolHooks.get("execute.after")!({
      tool: "skill",
      sessionID: "ses_alpha_1",
      agent: "build",
      messageID: "m_sk1",
      id: "call_sk1",
      input: { name: "tdd", path: "skills/tdd/SKILL.md" },
      status: "completed",
      result: { content: "# TDD Skill" },
    })
    await new Promise((r) => setTimeout(r, 35))

    const roBeforeIdle = openReadOnlyIndexDatabase(indexDbPath)
    try {
      const pendingRows = roBeforeIdle
        .query("SELECT effect_type, dedup_key, status FROM effect_outbox WHERE effect_type = 'l1.reindex_files'")
        .all() as Array<{ effect_type: string; dedup_key: string; status: string }>
      expect(pendingRows.some((r) => r.dedup_key === "src/module_01.ts" && r.status === "pending")).toBe(true)
      expect(pendingRows.some((r) => r.dedup_key.includes("SKILL.md"))).toBe(false)
    } finally {
      roBeforeIdle.close()
    }
    expect(existsSync(writerLockPathForDb(indexDbPath))).toBe(false)

    await emitEvent({ type: "session.idle", properties: { sessionID: "ses_alpha_1" } })
    expect(existsSync(writerLockPathForDb(indexDbPath))).toBe(false)
    const roAfterIdle = openReadOnlyIndexDatabase(indexDbPath)
    try {
      const rows = roAfterIdle
        .query("SELECT dedup_key, status FROM effect_outbox WHERE dedup_key = 'src/module_01.ts'")
        .all() as Array<{ dedup_key: string; status: string }>
      expect(rows.length).toBeGreaterThanOrEqual(1)
      expect(rows.every((r) => r.status === "completed")).toBe(true)
      const syms = roAfterIdle
        .query("SELECT name FROM code_symbol WHERE path = 'src/module_01.ts'")
        .all() as Array<{ name: string }>
      expect(syms.some((s) => s.name === "freshlyWrittenSymbol")).toBe(true)
    } finally {
      roAfterIdle.close()
    }

    // 6. JIT skeleton footer fires on startLine > 1 (non-truncated tail slice) and is idempotent on already-annotated reads
    const slicedFile = path.join(projectRoot, "src", "sliced.ts")
    const sliceLines = Array.from({ length: 40 }, (_, i) => `export function sliceFn${i + 1}(): number { return ${i + 1} }`)
    writeFileSync(slicedFile, `${sliceLines.join("\n")}\n`, "utf8")
    const tailReadEvent = {
      tool: "read",
      sessionID: "ses_alpha_1",
      agent: "build",
      messageID: "m_tail",
      id: "call_tail",
      input: { filePath: slicedFile, offset: 21, limit: 20 },
      status: "completed" as const,
      result: {
        content: [
          `Read file ${slicedFile}, lines 21-40 (of 40)`,
          ...sliceLines.slice(20, 40).map((l, idx) => `${21 + idx}: ${l}`),
        ].join("\n"),
      },
    }
    await toolHooks.get("execute.after")!(tailReadEvent)
    const annotatedOnce = String(tailReadEvent.result.content)
    expect(annotatedOnce).toContain(JIT_SKELETON_MARKER)
    expect(annotatedOnce).toContain("sliceFn1")

    // Re-running execute.after on already-annotated content must NOT append a second marker
    await toolHooks.get("execute.after")!(tailReadEvent)
    const annotatedTwice = String(tailReadEvent.result.content)
    expect(annotatedTwice).toBe(annotatedOnce)
    expect(annotatedTwice.split(JIT_SKELETON_MARKER).length - 1).toBe(1)

    // 7. plugin.setup returns a Plugin.Cleanup disposer that aborts event.subscribe via AbortController
    expect(typeof cleanup).toBe("function")
    const subSignal = subscribedEventOptions[0]?.signal
    expect(subSignal).toBeInstanceOf(AbortSignal)
    expect(subSignal?.aborted).toBe(false)
    await (cleanup as () => Promise<void> | void)()
    expect(subSignal?.aborted).toBe(true)
  })

  test("rejects options.dir inside .opencode/ to prevent host hot-reload loops", async () => {
    const projectRoot = makeTmpDir()
    await expect(setup({ dbPath: seedDb(projectRoot), dir: ".opencode/archive" }, projectRoot)).rejects.toThrow(
      "archive directory must not reside inside .opencode/",
    )
  })

  test("re-exports buildImplementorViewportBrief, ValidationError, createPlugin, and bundles dist/session-archive.ts with 0 non-builtin runtime imports", () => {
    expect((plugin as { id?: string }).id).toBe("hivemind-substrate")
    expect(typeof (pluginExports as any).buildImplementorViewportBrief).toBe("function")
    expect(typeof (pluginExports as any).ValidationError).toBe("function")
    expect(typeof (pluginExports as any).createPlugin).toBe("function")

    const proc = Bun.spawnSync(["bun", "run", "build"], {
      cwd: path.resolve(import.meta.dir, ".."),
      stdout: "pipe",
      stderr: "pipe",
    })
    expect(proc.exitCode).toBe(0)
    const distPath = path.resolve(import.meta.dir, "../dist/session-archive.ts")
    expect(existsSync(distPath)).toBe(true)
    const distText = readFileSync(distPath, "utf8")
    expect(distText).toContain("buildImplementorViewportBrief")
    expect(distText).toContain("WorkingSetValve")
    expect(distText).toContain("ValidationError")

    const nonBuiltins = [
      ...distText.matchAll(/(?:import|export)[^'"]*from\s+['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]/g),
    ]
      .map((m) => m[1] ?? m[2] ?? "")
      .filter(
        (spec) =>
          !spec.startsWith("bun:") &&
          !spec.startsWith("node:") &&
          !builtinModules.includes(spec) &&
          !builtinModules.includes(`node:${spec}`),
      )
    expect(nonBuiltins).toEqual([])
  })
})
