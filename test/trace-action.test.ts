import { describe, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { existsSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import path from "node:path"
import type { Plugin } from "@opencode/plugin"
import { readHostLedger } from "../src/changes/host-ledger.ts"
import { classify, fullHash } from "../src/changes/model.ts"
import { buildTrace, renderTraceLeaf } from "../src/changes/trace.ts"
import { runSubstrateCli } from "../src/cli.ts"
import plugin from "../src/plugin.ts"
import { SessionPartSchemaDriftError } from "../src/spine/source.ts"
import { addMessage, addProject, addSession, addSessionPart, makeDbFile, makeTmpDir, PROJECT_ID } from "./helpers.ts"

interface AddedTool {
  name: string
  options?: { namespace?: string; codemode?: boolean }
  description: string
  input?: Record<string, unknown>
  execute: (input: any, context: any) => Promise<{ content?: any; metadata?: any }>
}

const setup = async (options: Record<string, unknown>, projectRoot: string) => {
  const added: AddedTool[] = []
  const sessionHooks = new Map<string, (event: any) => Promise<void> | void>()
  const subscribedEventOptions: Array<{ types?: readonly string[] } | undefined> = []
  const pendingEventResolvers: Array<(res: IteratorResult<any>) => void> = []
  const bufferedEvents: any[] = []
  const emitEvent = async (event: any) => {
    const resolver = pendingEventResolvers.shift()
    if (resolver) {
      resolver({ value: event, done: false })
    } else {
      bufferedEvents.push(event)
    }
    await new Promise((r) => setTimeout(r, 30))
  }
  const ctx = {
    options,
    location: { project: { id: PROJECT_ID, canonical: projectRoot } },
    session: {
      hook: async (name: string, fn: (event: any) => Promise<void> | void) => {
        sessionHooks.set(name, fn)
        return { dispose: async () => {} }
      },
      context: async () => [],
      get: async (sessionID: string) => ({ id: sessionID, parentID: null }),
    },
    event: {
      subscribe: async (opts?: { types?: readonly string[] }) => {
        subscribedEventOptions.push(opts)
        return {
          [Symbol.asyncIterator]() {
            return {
              next(): Promise<IteratorResult<any>> {
                if (bufferedEvents.length > 0) {
                  return Promise.resolve({ value: bufferedEvents.shift(), done: false })
                }
                return new Promise((resolve) => {
                  pendingEventResolvers.push(resolve)
                })
              },
            }
          },
        }
      },
    },
    rpc: { register: async () => ({ emit: () => {}, dispose: async () => {} }) },
    tool: {
      hook: async () => ({ dispose: async () => {} }),
      transform: async (callback: (editor: unknown) => void) => {
        callback({
          list: () => added,
          get: (id: string) =>
            added.find((t) => (t.options?.namespace ? `${t.options.namespace}.${t.name}` : t.name) === id || t.name === id),
          namespace: () => {},
          add: (tool: AddedTool) => added.push(tool),
          update: () => {},
          remove: () => {},
        })
        return { dispose: async () => {} }
      },
    },
  }
  await plugin.setup(ctx as unknown as Plugin.Context)
  const findTool = (qualifiedOrName: string): AddedTool => {
    const found = added.find(
      (t) =>
        (t.options?.namespace ? `${t.options.namespace}.${t.name}` : t.name) === qualifiedOrName ||
        t.name === qualifiedOrName,
    )
    if (!found) throw new Error(`Tool not found: ${qualifiedOrName}`)
    return found
  }
  return { added, findTool, sessionHooks, subscribedEventOptions, emitEvent }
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

function git(root: string, args: string[]): string {
  const proc = Bun.spawnSync({
    cmd: ["git", "-C", root, ...args],
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  })
  if (proc.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${Buffer.from(proc.stderr ?? []).toString("utf8")}`)
  }
  return Buffer.from(proc.stdout ?? []).toString("utf8").trim()
}

function initRepo(root: string): void {
  git(root, ["init", "-q"])
  git(root, ["config", "user.email", "trace@example.invalid"])
  git(root, ["config", "user.name", "Trace Test"])
  writeFileSync(path.join(root, "README.md"), "# trace test\n")
  git(root, ["add", "README.md"])
  git(root, ["commit", "-qm", "init"])
}

function toolPart(name: string, id: string, input: Record<string, unknown>, outputText = ""): unknown {
  return {
    type: "tool",
    id,
    name,
    state: {
      status: "completed",
      input,
      content: outputText ? [{ type: "text", text: outputText }] : [],
    },
  }
}

describe("change-set trace action (Iteration 2 — project-agnostic git + host ledger + test evidence + actor leaf)", () => {
  test("write then edit reconstructs the full file and the trace action returns a bounded package plus diff-bearing leaf", async () => {
    const root = makeTmpDir()
    initRepo(root)
    mkdirSync(path.join(root, "src"), { recursive: true })
    const livePath = path.join(root, "src", "live.ts")
    const contentAfter = "export const live = 2\n"
    writeFileSync(livePath, contentAfter)
    writeFileSync(path.join(root, "src", "unattributed.ts"), "export const external = true\n")

    const dir = makeTmpDir()
    const { db, dbPath } = makeDbFile(dir)
    addProject(db)
    addSession(db, { id: "ses_root", directory: root, title: "trace test", time_created: 1000, time_updated: 2000 })
    addMessage(db, {
      id: "m1",
      session_id: "ses_root",
      type: "assistant",
      seq: 1,
      time_created: 2000,
      data: {
        content: [
          toolPart("write", "call_write", {
            path: livePath,
            content: "export const live = 1\n",
          }),
        ],
      },
    })
    addMessage(db, {
      id: "m2",
      session_id: "ses_root",
      type: "assistant",
      seq: 2,
      time_created: 2001,
      data: {
        content: [
          toolPart("edit", "call_edit", {
            path: livePath,
            oldString: "1",
            newString: "2",
          }),
        ],
      },
    })
    db.close()

    const { findTool } = await setup({ dbPath }, root)
    const traceTool = findTool("substrate.trace")
    const packageResult = await traceTool.execute(
      { action: "package", sessionID: "ses_root" },
      toolContext("ses_root"),
    )

    expect(packageResult.metadata.ok).toBe(true)
    expect(packageResult.metadata.state).toBe("dirty")
    expect(packageResult.metadata.source).toBe("git+host-ledger")
    expect(packageResult.metadata.coverage).toMatchObject({
      files: 2,
      actors: 1,
      missingFiles: [],
      missingActors: [],
    })
    expect(packageResult.metadata.counts.byAttribution.agent).toBe(1)
    expect(packageResult.metadata.packageTokens).toBeLessThanOrEqual(800)
    expect(String(packageResult.content)).toContain("src/live.ts")
    expect(String(packageResult.content)).toContain("change ")
    expect(existsSync(path.join(root, ".session-archive", "index.sqlite"))).toBe(false)

    const sourceHandle = (packageResult.metadata.handles as string[]).find((h) => h.endsWith(":source"))
    expect(sourceHandle).toBeString()
    const leafResult = await traceTool.execute(
      { action: "leaf", sessionID: "ses_root", handle: sourceHandle, path: "src/live.ts" },
      toolContext("ses_root"),
    )
    const leaf = JSON.parse(String(leafResult.content)) as {
      file: { path: string; attribution: string; proof: { rule: string; equal: boolean; expected: string; current: string } }
    }
    expect(leaf.file.path).toBe("src/live.ts")
    expect(leaf.file.attribution).toBe("agent")
    expect(leaf.file.proof.rule).toBe("ledger")
    expect(leaf.file.proof.equal).toBe(true)
    expect(leaf.file.proof.expected).toBe(leaf.file.proof.current)

    const branchLeaf = await traceTool.execute(
      { action: "leaf", sessionID: "ses_root", branch: "source", path: "src/live.ts" },
      toolContext("ses_root"),
    )
    const branchFile = JSON.parse(String(branchLeaf.content)) as { file: { path: string } }
    expect(branchFile.file.path).toBe("src/live.ts")

    const superseded = await traceTool.execute(
      { action: "package", sessionID: "ses_root", change: "000000000000" },
      toolContext("ses_root"),
    )
    expect(String(superseded.content)).toContain("requested 000000000000; live")

    const staleHandle = await traceTool.execute(
      { action: "leaf", sessionID: "ses_root", handle: "000000000000:source" },
      toolContext("ses_root"),
    )
    expect((JSON.parse(String(staleHandle.content)) as { error?: string }).error).toBe("stale-handle")
  })

  test("HEAD-seeded edit without full-file read proves agent attribution, pre-existing mtime files stay pre_existing, and child actor + test evidence resolve in 2 calls", async () => {
    const root = makeTmpDir()
    initRepo(root)
    mkdirSync(path.join(root, "src"), { recursive: true })
    const trackedPath = path.join(root, "src", "tracked.ts")
    writeFileSync(trackedPath, "export function calc() {\n  return 10\n}\n")
    const preExistingPath = path.join(root, "src", "old-dirty.ts")
    writeFileSync(preExistingPath, "export const old = 1\n")
    git(root, ["add", "src/tracked.ts", "src/old-dirty.ts"])
    git(root, ["commit", "-qm", "add tracked files"])

    // Dirty old-dirty.ts with an mtime strictly before session runStart (t=5000)
    writeFileSync(preExistingPath, "export const old = 2\n")
    utimesSync(preExistingPath, new Date(1000), new Date(1000))

    // Modify tracked.ts as if edited by a child subagent without a full-file read
    writeFileSync(trackedPath, "export function calc() {\n  return 42\n}\n")

    const dir = makeTmpDir()
    const { db, dbPath } = makeDbFile(dir)
    addProject(db)
    addSession(db, { id: "ses_root", directory: root, title: "orchestrator root", time_created: 5000, time_updated: 7000 })
    addSession(db, {
      id: "ses_child_worker",
      parent_id: "ses_root",
      directory: root,
      title: "Fix calc return value",
      time_created: 5500,
      time_updated: 6500,
    })
    addMessage(db, {
      id: "m_child_1",
      session_id: "ses_child_worker",
      type: "assistant",
      seq: 1,
      time_created: 6000,
      data: {
        content: [
          // Edit WITHOUT any prior full-file read -> seeded from git HEAD blob!
          toolPart("edit", "call_edit_seeded", {
            path: trackedPath,
            oldString: "return 10",
            newString: "return 42",
          }),
          toolPart(
            "bash",
            "call_test_1",
            { command: "bun test test/calc.test.ts" },
            "1 pass\n0 fail\nRan 1 tests across 1 file.\nCommand exited with code 0.",
          ),
          {
            type: "text",
            text: "Updated calc() to return 42 and verified bun test passes.",
          },
        ],
      },
    })
    db.close()

    const { findTool } = await setup({ dbPath }, root)
    const traceTool = findTool("substrate.trace")

    // Call 1: package view
    const pkg = await traceTool.execute({ action: "package", sessionID: "ses_root" }, toolContext("ses_root"))
    expect(pkg.metadata.ok).toBe(true)
    expect(pkg.metadata.counts.byAttribution.agent).toBe(1)
    expect(pkg.metadata.counts.byAttribution.pre_existing).toBe(1)
    expect(pkg.metadata.counts.byAttribution.owner_or_external ?? 0).toBe(0)
    expect(String(pkg.content)).toContain("evidence")
    expect(String(pkg.content)).toContain("pass:bun test test/calc.test.ts")
    expect(String(pkg.content)).toContain("ses_child_worker(delegation 1f 1chk)")

    // Call 2a: zoom into the file leaf -> proves HEAD-seeded edit chain + includes unified git diff
    const fileLeafRes = await traceTool.execute(
      { action: "leaf", sessionID: "ses_root", branch: "source", path: "src/tracked.ts" },
      toolContext("ses_root"),
    )
    const fileLeaf = JSON.parse(String(fileLeafRes.content)) as {
      file: {
        path: string
        attribution: string
        proof: { rule: string; equal: boolean; session: string }
        diffExcerpt?: string
      }
    }
    expect(fileLeaf.file.attribution).toBe("agent")
    expect(fileLeaf.file.proof.rule).toBe("ledger")
    expect(fileLeaf.file.proof.equal).toBe(true)
    expect(fileLeaf.file.proof.session).toBe("ses_child_worker")
    expect(fileLeaf.file.diffExcerpt).toContain("-  return 10")
    expect(fileLeaf.file.diffExcerpt).toContain("+  return 42")

    // Call 2b: zoom into the child actor leaf -> returns touched files, test checks, and final conclusion
    const actorLeafRes = await traceTool.execute(
      { action: "leaf", sessionID: "ses_root", branch: "actors", path: "ses_child_worker" },
      toolContext("ses_root"),
    )
    const actorLeaf = JSON.parse(String(actorLeafRes.content)) as {
      actor: { session: string; title: string; filesTouched: number; checksRun: number; lastCheck: string; conclusion: string }
      files: Array<{ path: string; op: string; attribution: string; fresh: string }>
      evidence: Array<{ command: string; outcome: string }>
    }
    expect(actorLeaf.actor.session).toBe("ses_child_worker")
    expect(actorLeaf.actor.title).toBe("Fix calc return value")
    expect(actorLeaf.actor.filesTouched).toBe(1)
    expect(actorLeaf.actor.checksRun).toBe(1)
    expect(actorLeaf.actor.lastCheck).toBe("pass")
    expect(actorLeaf.actor.conclusion).toContain("Updated calc() to return 42")
    expect(actorLeaf.files).toEqual([{ path: "src/tracked.ts", op: "modify", attribution: "agent", fresh: "fresh" }])
    expect(actorLeaf.evidence[0]?.outcome).toBe("pass")
  })

  test("commit seal reports agent_sealed and the signal names the exact commit call", async () => {
    const root = makeTmpDir()
    initRepo(root)
    mkdirSync(path.join(root, "src"), { recursive: true })
    const livePath = path.join(root, "src", "sealed.ts")
    writeFileSync(livePath, "export const sealed = true\n")

    const dir = makeTmpDir()
    const { db, dbPath } = makeDbFile(dir)
    addProject(db)
    addSession(db, { id: "ses_root", directory: root, title: "trace commit", time_created: 1000, time_updated: 2000 })
    addMessage(db, {
      id: "m1",
      session_id: "ses_root",
      type: "assistant",
      seq: 1,
      time_created: 2000,
      data: {
        content: [
          toolPart("write", "call_write", {
            path: livePath,
            content: "export const sealed = true\n",
          }),
        ],
      },
    })
    db.close()

    git(root, ["add", "src/sealed.ts"])
    git(root, ["commit", "-qm", "seal sealed"])
    const head = git(root, ["rev-parse", "HEAD"])

    const { findTool } = await setup({ dbPath }, root)
    const traceTool = findTool("substrate.trace")
    const result = await traceTool.execute(
      { action: "package", sessionID: "ses_root", commit: head },
      toolContext("ses_root"),
    )

    expect(result.metadata.ok).toBe(true)
    expect(result.metadata.state).toBe("committed")
    expect(result.metadata.counts.byAttribution.agent_sealed).toBe(1)
    expect(result.metadata.coverage.missingFiles).toEqual([])
    expect(String(result.metadata.signal)).toContain(`trace({commit:"${head.slice(0, 12)}"})`)
    expect(String(result.content)).toContain("committed")
  })

  test("idle persists the change and the context hook injects the signal exactly once", async () => {
    const root = makeTmpDir()
    initRepo(root)
    mkdirSync(path.join(root, "src"), { recursive: true })
    writeFileSync(path.join(root, "src", "idle.ts"), "export const idle = true\n")

    const hostDir = makeTmpDir()
    const { db, dbPath } = makeDbFile(hostDir)
    addProject(db)
    addSession(db, { id: "ses_root", directory: root, title: "trace idle", time_created: 1000, time_updated: 2000 })
    addMessage(db, {
      id: "m1",
      session_id: "ses_root",
      type: "assistant",
      seq: 1,
      time_created: 2000,
      data: {
        content: [
          toolPart("write", "call_write", {
            path: path.join(root, "src", "idle.ts"),
            content: "export const idle = true\n",
          }),
        ],
      },
    })
    db.close()

    const { findTool, sessionHooks, subscribedEventOptions, emitEvent } = await setup({ dbPath }, root)
    expect(subscribedEventOptions.length).toBeGreaterThan(0)
    await emitEvent({
      type: "session.status",
      properties: { sessionID: "ses_root", status: { type: "idle" } },
    })

    const hook = sessionHooks.get("context")
    expect(hook).toBeDefined()
    const first = { sessionID: "ses_root", messages: [], system: [] as any[] }
    await hook!(first)
    const injected = first.system.filter(
      (item) => typeof item === "object" && String(item.text ?? "").includes("[substrate]"),
    )
    expect(injected.length).toBe(1)
    expect(String(injected[0].text)).toContain('trace({change:"')

    const second = { sessionID: "ses_root", messages: [], system: [] as any[] }
    await hook!(second)
    const injectedAgain = second.system.filter(
      (item) => typeof item === "object" && String(item.text ?? "").includes("[substrate]"),
    )
    expect(injectedAgain.length).toBe(0)

    // A subsequent idle on the same unchanged change.id must NOT re-arm the already-consumed signal.
    await emitEvent({
      type: "session.status",
      properties: { sessionID: "ses_root", status: { type: "idle" } },
    })
    const third = { sessionID: "ses_root", messages: [], system: [] as any[] }
    await hook!(third)
    const injectedThird = third.system.filter(
      (item) => typeof item === "object" && String(item.text ?? "").includes("[substrate]"),
    )
    expect(injectedThird.length).toBe(0)

    const archivePath = path.join(root, ".session-archive", "index.sqlite")
    expect(existsSync(archivePath)).toBe(true)
    const archive = new Database(archivePath, { readonly: true })
    const row = archive.query("SELECT id, session_id FROM change ORDER BY t DESC LIMIT 1").get() as
      | { id: string; session_id: string }
      | null
    const signal = archive.query("SELECT signal FROM pending_signal ORDER BY created_at DESC LIMIT 1").get() as
      | { signal: string }
      | null
    archive.close()
    expect(row?.session_id).toBe("ses_root")
    expect(String(signal?.signal)).toContain("[substrate]")

    // The archive's own files must not churn the change identity.
    const live = await findTool("substrate.trace").execute(
      { action: "package", sessionID: "ses_root" },
      toolContext("ses_root"),
    )
    expect(live.metadata.changeId).toBe(row?.id)
  })

  test("project-agnostic classifier maps code, tests, scripts, and configs while treating .planning and .audit artifacts as docs context", () => {
    expect(classify(".gitignore")).toBe("config")
    expect(classify("opencode.json")).toBe("config")
    expect(classify("requirements-dev.txt")).toBe("config")
    expect(classify(".planning/decisions.tsv")).toBe("docs")
    expect(classify(".audit/2026-10-19/run.md")).toBe("docs")
    expect(classify(".audit/2026-10-12-architecture-reconciliation/prototype/variant.test.ts")).toBe("docs")
    expect(classify(".agents/skills/agentmd-deep-init/scripts/scan-chunk.sh")).toBe("source")
    expect(classify("src/feature.ts")).toBe("source")
    expect(classify("test/feature.test.ts")).toBe("test")
  })

  test("redacts blocked secret files on any branch and synthesizes diff excerpt for untracked added files", async () => {
    const root = makeTmpDir()
    initRepo(root)
    mkdirSync(path.join(root, "src"), { recursive: true })
    writeFileSync(path.join(root, ".env"), "NPM_HMOC_STEWARD_KEY=super_secret_token_value\n")
    writeFileSync(path.join(root, "src", "added.ts"), "export const added = 123\n")

    const dir = makeTmpDir()
    const { db, dbPath } = makeDbFile(dir)
    addProject(db)
    addSession(db, { id: "ses_root", directory: root, title: "secret & add test", time_created: 1000, time_updated: 2000 })
    addMessage(db, {
      id: "m1",
      session_id: "ses_root",
      type: "assistant",
      seq: 1,
      time_created: 1500,
      data: {
        content: [
          toolPart("write", "call_add", {
            path: path.join(root, "src", "added.ts"),
            content: "export const added = 123\n",
          }),
        ],
      },
    })
    db.close()

    const { findTool } = await setup({ dbPath }, root)
    const traceTool = findTool("substrate.trace")

    // Querying .env via branch:"source" must still redact and never leak secret content or diffExcerpt
    const secretViaSource = await traceTool.execute(
      { action: "leaf", sessionID: "ses_root", branch: "source", path: ".env" },
      toolContext("ses_root"),
    )
    const secretRaw = String(secretViaSource.content)
    expect(secretRaw).not.toContain("super_secret_token_value")
    expect(secretRaw).not.toContain("diffExcerpt")
    const secretParsed = JSON.parse(secretRaw) as {
      branch: string
      file: { path: string; kind: string; materiality: string; blocked: boolean; diffExcerpt?: string }
    }
    expect(secretParsed.branch).toBe("blocked")
    expect(secretParsed.file.blocked).toBe(true)
    expect(secretParsed.file.diffExcerpt).toBeUndefined()

    // Querying untracked added file includes synthetic unified diff
    const addedLeaf = await traceTool.execute(
      { action: "leaf", sessionID: "ses_root", branch: "source", path: "src/added.ts" },
      toolContext("ses_root"),
    )
    const addedParsed = JSON.parse(String(addedLeaf.content)) as {
      file: { path: string; op: string; diffExcerpt?: string }
    }
    expect(addedParsed.file.op).toBe("add")
    expect(addedParsed.file.diffExcerpt).toContain("+export const added = 123")
  })

  test("marks evidence stale after later code mutation, ignores git commit trailers, detects multi-suite failures, walks upward from child sessionID, and rejects unsafe commit flags", async () => {
    const root = makeTmpDir()
    initRepo(root)
    mkdirSync(path.join(root, "src"), { recursive: true })
    const codePath = path.join(root, "src", "service.ts")
    writeFileSync(codePath, "export const v = 2\n")
    utimesSync(codePath, new Date(8000), new Date(8000))

    const dir = makeTmpDir()
    const { db, dbPath } = makeDbFile(dir)
    addProject(db)
    addSession(db, { id: "ses_root", directory: root, title: "root session", time_created: 5000, time_updated: 9000 })
    addSession(db, {
      id: "ses_child",
      parent_id: "ses_root",
      directory: root,
      title: "child worker",
      time_created: 5500,
      time_updated: 8500,
    })
    addMessage(db, {
      id: "m_child",
      session_id: "ses_child",
      type: "assistant",
      seq: 1,
      time_created: 6000,
      data: {
        content: [
          toolPart("bash", "call_test_pass", { command: "bun run test" }, "5 pass\n0 fail\nCommand exited with code 0."),
          toolPart(
            "bash",
            "call_git_commit",
            { command: 'git commit -m "feat" --trailer "Verified-by: bun run test"' },
            "[main abc1234] feat",
          ),
          toolPart(
            "bash",
            "call_multi_fail",
            { command: "bun test" },
            "suite A: 10 pass, 0 fail\nsuite B: 2 pass, 1 fail",
          ),
        ],
      },
    })
    addMessage(db, {
      id: "m_root_later_write",
      session_id: "ses_root",
      type: "assistant",
      seq: 2,
      time_created: 7500,
      data: {
        content: [
          toolPart("write", "call_write_later", {
            path: codePath,
            content: "export const v = 2\n",
          }),
        ],
      },
    })
    db.close()

    const { findTool } = await setup({ dbPath }, root)
    const traceTool = findTool("substrate.trace")

    // Passing child sessionID walks upward to ses_root and includes both actors + root's write
    const pkg = await traceTool.execute({ action: "package", sessionID: "ses_child" }, toolContext("ses_child"))
    expect(pkg.metadata.ok).toBe(true)
    expect(pkg.metadata.coverage.actors).toBe(2)
    expect(pkg.metadata.counts.byAttribution.agent).toBe(1)
    expect(String(pkg.content)).toContain("(stale)")

    const evLeafRes = await traceTool.execute(
      { action: "leaf", sessionID: "ses_child", branch: "evidence" },
      toolContext("ses_child"),
    )
    const evLeaf = JSON.parse(String(evLeafRes.content)) as {
      evidence: Array<{ command: string; outcome: string; fresh: string }>
    }
    // git commit --trailer must not be recorded as verification evidence
    expect(evLeaf.evidence.length).toBe(2)
    expect(evLeaf.evidence[0]?.outcome).toBe("pass")
    expect(evLeaf.evidence[0]?.fresh).toBe("stale")
    expect(evLeaf.evidence[1]?.outcome).toBe("fail")
    expect(evLeaf.evidence[1]?.fresh).toBe("stale")

    // Unsafe git flag injection in commit parameter must be rejected
    const badCommit = await traceTool.execute(
      { action: "package", sessionID: "ses_root", commit: "--output=/tmp/injected" },
      toolContext("ses_root"),
    )
    expect(badCommit.metadata.ok).toBe(false)

    // CLI parity for trace action
    const prevEnv = process.env.OPENCODE_DB_PATH
    process.env.OPENCODE_DB_PATH = dbPath
    try {
      const cliRes = await runSubstrateCli(["trace", "--project-root", root, "--session", "ses_child"])
      expect(cliRes.exitCode).toBe(0)
      expect(cliRes.stdout).toContain("change ")
    } finally {
      if (prevEnv === undefined) delete process.env.OPENCODE_DB_PATH
      else process.env.OPENCODE_DB_PATH = prevEnv
    }
  })

  test("discovers linked git worktree edits, preserves committed session slices as agent_sealed, parses patchText, flags external baseline deletions as owner_or_external, and supports resolve query search", async () => {
    const root = makeTmpDir()
    initRepo(root)
    writeFileSync(path.join(root, ".gitignore"), ".worktree/\n")
    mkdirSync(path.join(root, "src"), { recursive: true })
    writeFileSync(path.join(root, "src", "core.ts"), "export const version = 1\n")
    writeFileSync(path.join(root, "src", "legacy.ts"), "export const legacy = true\n")
    git(root, ["add", ".gitignore", "src/core.ts", "src/legacy.ts"])
    git(root, ["commit", "-qm", "base with core and legacy"])

    // Delete legacy.ts on disk without any ledger touch -> baseline deletion is owner_or_external + stale
    rmSync(path.join(root, "src", "legacy.ts"))

    // Create a linked git worktree under .worktree/lane-a (ignored by root's .gitignore)
    const laneDir = path.join(root, ".worktree", "lane-a")
    mkdirSync(path.join(root, ".worktree"), { recursive: true })
    git(root, ["worktree", "add", laneDir, "-b", "lane/a"])

    // Edit src/core.ts inside the linked worktree
    const laneCorePath = path.join(laneDir, "src", "core.ts")
    writeFileSync(laneCorePath, "export const version = 2\n")

    // Also write and commit a sealed file in root during the session
    const sealedPath = path.join(root, "src", "committed-in-session.ts")
    writeFileSync(sealedPath, "export const sealedSlice = true\n")
    git(root, ["add", "src/committed-in-session.ts"])
    git(root, ["commit", "-qm", "commit slice during session"])

    // Also add a patched doc via OpenCode patchText
    mkdirSync(path.join(root, "docs"), { recursive: true })
    const notePath = path.join(root, "docs", "note.md")
    writeFileSync(notePath, "# Runtime Note\nVerified alignment.\n")

    const dir = makeTmpDir()
    const { db, dbPath } = makeDbFile(dir)
    addProject(db)
    const nowMs = Date.now()
    addSession(db, {
      id: "ses_root",
      directory: root,
      title: "multi-worktree root",
      time_created: nowMs - 10_000,
      time_updated: nowMs,
    })
    addSession(db, {
      id: "ses_lane_worker",
      parent_id: "ses_root",
      directory: root,
      title: "Lane A Worker",
      time_created: nowMs - 8_000,
      time_updated: nowMs - 1_000,
    })
    addMessage(db, {
      id: "m_root_seal",
      session_id: "ses_root",
      type: "assistant",
      seq: 1,
      time_created: nowMs - 9_000,
      data: {
        content: [
          toolPart("write", "call_write_sealed", {
            path: sealedPath,
            content: "export const sealedSlice = true\n",
          }),
          toolPart("patch", "call_patch_doc", {
            patchText: `*** Begin Patch\n*** Add File: ${notePath}\n+# Runtime Note\n+Verified alignment.\n`,
          }),
        ],
      },
    })
    addMessage(db, {
      id: "m_lane_edit",
      session_id: "ses_lane_worker",
      type: "assistant",
      seq: 1,
      time_created: nowMs - 2_000,
      data: {
        content: [
          // Unseeded edit in linked worktree -> seeded on demand from lane worktree HEAD!
          toolPart("edit", "call_lane_edit", {
            path: laneCorePath,
            oldString: "version = 1",
            newString: "version = 2",
          }),
          toolPart("write", "call_tmp_probe", {
            path: "/tmp/ephemeral-probe-outside-repo.ts",
            content: "export const probe = 1\n",
          }),
          toolPart(
            "shell",
            "call_lane_test",
            { command: `cd ${laneDir} && bun test src/core.test.ts 2>&1 | tail -5` },
            "3 pass\n0 fail\nCommand exited with code 0.",
          ),
        ],
      },
    })
    db.close()

    const { findTool } = await setup({ dbPath }, root)
    const traceTool = findTool("substrate.trace")
    const resolveTool = findTool("substrate.resolve")

    const pkg = await traceTool.execute({ action: "package", sessionID: "ses_root" }, toolContext("ses_root"))
    expect(pkg.metadata.ok).toBe(true)
    // Both the dirty linked-worktree file (agent) AND the committed session file (agent_sealed) are material!
    expect(pkg.metadata.counts.material).toBe(2)
    expect(pkg.metadata.counts.byAttribution.agent).toBe(2) // laneCorePath + notePath (via patch)
    expect(pkg.metadata.counts.byAttribution.agent_sealed).toBe(1) // sealedPath
    expect(pkg.metadata.counts.byAttribution.pre_existing ?? 0).toBe(0)
    expect(pkg.metadata.counts.byAttribution.owner_or_external).toBe(1) // deleted legacy.ts
    expect(pkg.metadata.notes).toEqual([]) // 0 fragments and 0 non-scratch outside writes!
    expect(String(pkg.content)).toContain(".worktree/lane-a/src/core.ts")
    expect(String(pkg.content)).toContain("src/committed-in-session.ts sealed")
    expect(String(pkg.content)).toContain("pass:[lane-a] bun test src/core.test.ts")

    // Zoom into linked-worktree file leaf -> returns unified diff from linked worktree
    const laneLeafRes = await traceTool.execute(
      { action: "leaf", sessionID: "ses_root", branch: "source", path: ".worktree/lane-a/src/core.ts" },
      toolContext("ses_root"),
    )
    const laneLeaf = JSON.parse(String(laneLeafRes.content)) as {
      file: { path: string; attribution: string; diffExcerpt?: string }
    }
    expect(laneLeaf.file.attribution).toBe("agent")
    expect(laneLeaf.file.diffExcerpt).toContain("-export const version = 1")
    expect(laneLeaf.file.diffExcerpt).toContain("+export const version = 2")

    // Verify resolve with query filters matching lines with context in 1 call
    mkdirSync(path.join(root, ".session-archive", "blobs"), { recursive: true })
    const sampleBlob = Array.from({ length: 30 }, (_, i) => `line ${i + 1}: ${i === 14 ? "N1 target finding here" : "filler"}`).join("\n")
    writeFileSync(path.join(root, ".session-archive", "blobs", "deadbeef1234.txt"), sampleBlob)
    const resolvedQuery = await resolveTool.execute(
      { action: "blob", blob: "deadbeef1234", query: "N1 target", contextLines: 3 },
      toolContext("ses_root"),
    )
    expect(String(resolvedQuery.content)).toContain("L15: line 15: N1 target finding here")
    expect(String(resolvedQuery.content)).toContain("L12: line 12: filler")
    expect(String(resolvedQuery.content)).not.toContain("L1: line 1: filler")
  })
})

describe("CTL0-03: src/changes/ attribution hardening & 3-sector materiality", () => {
  test("Bug 1: hydrates v2.4.4 session_part rows in ordinal order and applies apply_patch hunks deterministically without circular disk hashing", () => {
    const root = makeTmpDir()
    initRepo(root)
    mkdirSync(path.join(root, "src"), { recursive: true })
    const cleanPatchPath = path.join(root, "src", "clean-patch.ts")
    const tamperedPatchPath = path.join(root, "src", "tampered-patch.ts")
    const unmatchedPatchPath = path.join(root, "src", "unmatched-patch.ts")
    const chainedPath = path.join(root, "src", "chained.ts")

    writeFileSync(cleanPatchPath, "export const a = 1\nexport const b = 2\n")
    writeFileSync(tamperedPatchPath, "export const x = 1\n")
    writeFileSync(unmatchedPatchPath, "export const z = 1\n")
    git(root, ["add", "src/clean-patch.ts", "src/tampered-patch.ts", "src/unmatched-patch.ts"])
    git(root, ["commit", "-qm", "seed files for apply_patch"])

    // On-disk state after agent ran + human tampered tampered-patch.ts
    writeFileSync(chainedPath, "export const step = 2\n")
    writeFileSync(cleanPatchPath, "export const a = 1\nexport const b = 20\n")
    writeFileSync(tamperedPatchPath, "export const x = 999\n")
    writeFileSync(unmatchedPatchPath, "export const z = 1\nexport const extra = 7\n")

    const dir = makeTmpDir()
    const { db, dbPath } = makeDbFile(dir)
    addProject(db)
    addSession(db, { id: "ses_v244", directory: root, title: "v2.4.4 parts", time_created: 1000, time_updated: 3000 })
    // OpenCode v2.4.4 shape: session_message.data.content is empty; all parts live in session_part
    addMessage(db, {
      id: "m_v244_1",
      session_id: "ses_v244",
      type: "assistant",
      seq: 1,
      time_created: 2000,
      data: { content: [] },
    })

    // Insert intentionally OUT OF ORDINAL ORDER to prove ascending (session_id, message_id, ordinal) sort
    addSessionPart(db, {
      message_id: "m_v244_1",
      session_id: "ses_v244",
      ordinal: 1,
      type: "tool",
      call_id: "call_edit_chained",
      data: toolPart("edit", "call_edit_chained", {
        path: chainedPath,
        oldString: "step = 1",
        newString: "step = 2",
      }),
    })
    addSessionPart(db, {
      message_id: "m_v244_1",
      session_id: "ses_v244",
      ordinal: 0,
      type: "tool",
      call_id: "call_write_chained",
      data: toolPart("write", "call_write_chained", {
        path: chainedPath,
        content: "export const step = 1\n",
      }),
    })
    addSessionPart(db, {
      message_id: "m_v244_1",
      session_id: "ses_v244",
      ordinal: 2,
      type: "tool",
      call_id: "call_apply_patch",
      data: toolPart("apply_patch", "call_apply_patch", {
        patchText: [
          "*** Begin Patch",
          `*** Update File: ${cleanPatchPath}`,
          "@@",
          " export const a = 1",
          "-export const b = 2",
          "+export const b = 20",
          `*** Update File: ${tamperedPatchPath}`,
          "@@",
          "-export const x = 1",
          "+export const x = 2",
          `*** Update File: ${unmatchedPatchPath}`,
          "@@",
          "-export const doesNotExist = 0",
          "+export const extra = 7",
          "*** End Patch",
        ].join("\n"),
      }),
    })
    addSessionPart(db, {
      message_id: "m_v244_1",
      session_id: "ses_v244",
      ordinal: 3,
      type: "text",
      data: { type: "text", text: "Applied chained write/edit and apply_patch updates." },
    })
    db.close()

    const trace = buildTrace({ root, hostDbPath: dbPath, sessionID: "ses_v244" })
    const byPath = new Map(trace.change.files.map((f) => [f.path, f]))

    // 1. Out-of-order session_part write(0) -> edit(1) reconstructed full file hash
    const chained = byPath.get("src/chained.ts")
    expect(chained?.attribution).toBe("agent")
    expect(chained?.fresh).toBe("fresh")
    expect(chained?.proof.rule).toBe("ledger")
    expect(chained?.proof.equal).toBe(true)

    // 2. Clean apply_patch applied deterministically to HEAD baseline
    const clean = byPath.get("src/clean-patch.ts")
    expect(clean?.attribution).toBe("agent")
    expect(clean?.fresh).toBe("fresh")
    expect(clean?.proof.rule).toBe("ledger")
    expect(clean?.proof.scope).toBe("file")
    expect(clean?.proof.expected).toBe(fullHash("export const a = 1\nexport const b = 20\n"))
    expect(clean?.proof.equal).toBe(true)

    // 3. Tampered post-patch disk content MUST NOT be circularly hashed as expected after
    const tampered = byPath.get("src/tampered-patch.ts")
    expect(tampered?.attribution).toBe("agent_then_changed")
    expect(tampered?.fresh).toBe("stale")
    expect(tampered?.proof.rule).toBe("ledger")
    expect(tampered?.proof.scope).toBe("file")
    expect(tampered?.proof.expected).toBe(fullHash("export const x = 2\n"))
    expect(tampered?.proof.current).toBe(fullHash("export const x = 999\n"))
    expect(tampered?.proof.equal).toBe(false)

    // 4. Unapplicable hunk MUST stay honest scope:"fragment" (never circular disk hash)
    const unmatched = byPath.get("src/unmatched-patch.ts")
    expect(unmatched?.attribution).toBe("agent_fragment")
    expect(unmatched?.proof.rule).toBe("ledger-fragment")
    expect(unmatched?.proof.scope).toBe("fragment")
    expect(unmatched?.proof.expected).toBeNull()

    // 5. Text part from session_part populates actor conclusion
    expect(trace.change.actors[0]?.conclusion).toContain("Applied chained write/edit")
  })

  test("Bug 2: --commit verifies runLedger provenance and classifies human/external commits as owner_or_external (never agent_sealed)", () => {
    const root = makeTmpDir()
    initRepo(root)
    mkdirSync(path.join(root, "src"), { recursive: true })

    // Commit 1: pure human/external commit with zero session ledger evidence
    writeFileSync(path.join(root, "src", "human-only.ts"), "export const authoredByHuman = true\n")
    git(root, ["add", "src/human-only.ts"])
    git(root, ["commit", "-qm", "human commit without session"])
    const humanSha = git(root, ["rev-parse", "HEAD"])

    // Commit 2: mixed commit with one agent-written file, one human-added file, and one tampered agent file
    const agentFile = path.join(root, "src", "agent-part.ts")
    const humanPart = path.join(root, "src", "human-part.ts")
    const tamperedFile = path.join(root, "src", "tampered-commit.ts")
    writeFileSync(agentFile, "export const fromAgent = 1\n")
    writeFileSync(humanPart, "export const fromHuman = 1\n")
    writeFileSync(tamperedFile, "export const tampered = 999\n")
    git(root, ["add", "src/agent-part.ts", "src/human-part.ts", "src/tampered-commit.ts"])
    git(root, ["commit", "-qm", "mixed commit"])
    const mixedSha = git(root, ["rev-parse", "HEAD"])

    const dir = makeTmpDir()
    const { db, dbPath } = makeDbFile(dir)
    addProject(db)
    addSession(db, { id: "ses_commit_check", directory: root, title: "commit provenance", time_created: 1000, time_updated: 3000 })
    addMessage(db, {
      id: "m_commit_1",
      session_id: "ses_commit_check",
      type: "assistant",
      seq: 1,
      time_created: 2000,
      data: { content: [] },
    })
    addSessionPart(db, {
      message_id: "m_commit_1",
      session_id: "ses_commit_check",
      ordinal: 0,
      type: "tool",
      call_id: "call_w_agent",
      data: toolPart("write", "call_w_agent", {
        path: agentFile,
        content: "export const fromAgent = 1\n",
      }),
    })
    addSessionPart(db, {
      message_id: "m_commit_1",
      session_id: "ses_commit_check",
      ordinal: 1,
      type: "tool",
      call_id: "call_w_tampered",
      data: toolPart("write", "call_w_tampered", {
        path: tamperedFile,
        content: "export const tampered = 1\n",
      }),
    })
    db.close()

    const humanTrace = buildTrace({ root, hostDbPath: dbPath, sessionID: "ses_commit_check", commit: humanSha })
    expect(humanTrace.change.counts.byAttribution.agent_sealed ?? 0).toBe(0)
    expect(humanTrace.change.counts.byAttribution.owner_or_external).toBe(1)
    expect(humanTrace.change.files[0]?.attribution).toBe("owner_or_external")
    expect(humanTrace.change.files[0]?.fresh).toBe("stale")

    const mixedTrace = buildTrace({ root, hostDbPath: dbPath, sessionID: "ses_commit_check", commit: mixedSha })
    const mixedByPath = new Map(mixedTrace.change.files.map((f) => [f.path, f]))
    expect(mixedByPath.get("src/agent-part.ts")?.attribution).toBe("agent_sealed")
    expect(mixedByPath.get("src/agent-part.ts")?.fresh).toBe("fresh")
    expect(mixedByPath.get("src/human-part.ts")?.attribution).toBe("owner_or_external")
    expect(mixedByPath.get("src/human-part.ts")?.fresh).toBe("stale")
    expect(mixedByPath.get("src/tampered-commit.ts")?.attribution).toBe("agent_then_changed")
    expect(mixedByPath.get("src/tampered-commit.ts")?.fresh).toBe("stale")
  })

  test("Bug 3: external baseline deletions (current === null && mtime === 0) classify as owner_or_external + stale, while agent deletions classify as agent + fresh", () => {
    const root = makeTmpDir()
    initRepo(root)
    mkdirSync(path.join(root, "src"), { recursive: true })
    const externalDelPath = path.join(root, "src", "external-deleted.ts")
    const agentDelPath = path.join(root, "src", "agent-deleted.ts")
    writeFileSync(externalDelPath, "export const removeMeExternally = true\n")
    writeFileSync(agentDelPath, "export const removeByAgent = true\n")
    git(root, ["add", "src/external-deleted.ts", "src/agent-deleted.ts"])
    git(root, ["commit", "-qm", "seed deletion targets"])

    rmSync(externalDelPath)
    rmSync(agentDelPath)

    const dir = makeTmpDir()
    const { db, dbPath } = makeDbFile(dir)
    addProject(db)
    const nowMs = Date.now()
    addSession(db, { id: "ses_del", directory: root, title: "deletion check", time_created: nowMs - 5000, time_updated: nowMs })
    addMessage(db, {
      id: "m_del_1",
      session_id: "ses_del",
      type: "assistant",
      seq: 1,
      time_created: nowMs - 2000,
      data: { content: [] },
    })
    addSessionPart(db, {
      message_id: "m_del_1",
      session_id: "ses_del",
      ordinal: 0,
      type: "tool",
      call_id: "call_del_patch",
      data: toolPart("apply_patch", "call_del_patch", {
        patchText: `*** Begin Patch\n*** Delete File: ${agentDelPath}\n*** End Patch`,
      }),
    })
    db.close()

    const trace = buildTrace({ root, hostDbPath: dbPath, sessionID: "ses_del" })
    const byPath = new Map(trace.change.files.map((f) => [f.path, f]))

    const externalDel = byPath.get("src/external-deleted.ts")
    expect(externalDel?.attribution).toBe("owner_or_external")
    expect(externalDel?.fresh).toBe("stale")
    expect(externalDel?.proof.rule).toBe("baseline")
    expect(externalDel?.proof.current).toBeNull()
    expect(externalDel?.proof.equal).toBe(false)

    const agentDel = byPath.get("src/agent-deleted.ts")
    expect(agentDel?.attribution).toBe("agent")
    expect(agentDel?.fresh).toBe("fresh")
    expect(agentDel?.proof.rule).toBe("ledger")
    expect(agentDel?.proof.equal).toBe(true)
  })

  test("Bug 4: narrows secret globs so src/auth/credentials.ts and code modules classify as source while credential data/config files stay blocked secrets", () => {
    for (const srcPath of [
      "src/auth/credentials.ts",
      "src/auth/credentials.tsx",
      "src/auth/credentials.js",
      "src/auth/credentials.mjs",
      "src/auth/credentials.cjs",
      "backend/credentials.py",
      "pkg/credentials.go",
      "crates/auth/credentials.rs",
    ]) {
      expect(classify(srcPath)).toBe("source")
    }
    expect(classify("test/credentials.test.ts")).toBe("test")

    for (const secretPath of [
      ".env",
      "apps/web/.env.local",
      "certs/server.pem",
      "tls/private.key",
      "certs/bundle.p12",
      "credentials.json",
      "config/credentials.yml",
      "deploy/credentials.yaml",
      "config/credentials.toml",
      "ops/credentials.ini",
      "secrets/credentials.env",
      "ops/credentials.txt",
    ]) {
      expect(classify(secretPath)).toBe("secret")
    }

    const root = makeTmpDir()
    initRepo(root)
    mkdirSync(path.join(root, "src", "auth"), { recursive: true })
    mkdirSync(path.join(root, "config"), { recursive: true })
    const authCredsTs = path.join(root, "src", "auth", "credentials.ts")
    const configCredsJson = path.join(root, "config", "credentials.json")
    writeFileSync(authCredsTs, "export function loadCredentials() { return null }\n")
    writeFileSync(configCredsJson, '{"fixture":"redacted-sample"}\n')

    const dir = makeTmpDir()
    const { db, dbPath } = makeDbFile(dir)
    addProject(db)
    addSession(db, { id: "ses_sec", directory: root, title: "secret narrowing", time_created: 1000, time_updated: 3000 })
    addMessage(db, { id: "m_sec_1", session_id: "ses_sec", type: "assistant", seq: 1, time_created: 2000, data: { content: [] } })
    addSessionPart(db, {
      message_id: "m_sec_1",
      session_id: "ses_sec",
      ordinal: 0,
      type: "tool",
      call_id: "call_w_creds_ts",
      data: toolPart("write", "call_w_creds_ts", {
        path: authCredsTs,
        content: "export function loadCredentials() { return null }\n",
      }),
    })
    addSessionPart(db, {
      message_id: "m_sec_1",
      session_id: "ses_sec",
      ordinal: 1,
      type: "tool",
      call_id: "call_w_creds_json",
      data: toolPart("write", "call_w_creds_json", {
        path: configCredsJson,
        content: '{"fixture":"redacted-sample"}\n',
      }),
    })
    db.close()

    const trace = buildTrace({ root, hostDbPath: dbPath, sessionID: "ses_sec" })
    const byPath = new Map(trace.change.files.map((f) => [f.path, f]))
    expect(byPath.get("src/auth/credentials.ts")?.kind).toBe("source")
    expect(byPath.get("src/auth/credentials.ts")?.materiality).toBe("material")
    expect(byPath.get("config/credentials.json")?.kind).toBe("secret")
    expect(byPath.get("config/credentials.json")?.materiality).toBe("blocked")
    expect(trace.change.counts.material).toBe(1)
    expect(trace.change.counts.blocked).toBe(1)
  })

  test("Fix 6: elevates session-edited Layer-2 governance artifacts (.planning/** SPEC/ADR/GLOSSARY/ROADMAP/STATE/PLAN/tickets) from passive context to active governance/material signals", () => {
    for (const govPath of [
      ".planning/SPEC.md",
      ".planning/architecture/ADR-004-hybrid-daemon.md",
      ".planning/phases/core/PLAN.md",
      ".planning/phases/core/tickets/CTL0-03-changes.md",
      ".planning/STATE.md",
      ".planning/ROADMAP.md",
      "GLOSSARY.md",
      "AGENTS.md",
    ]) {
      expect(classify(govPath)).toBe("governance")
    }
    expect(classify(".planning/decisions.tsv")).toBe("docs")
    expect(classify("docs/note.md")).toBe("docs")

    const root = makeTmpDir()
    initRepo(root)
    mkdirSync(path.join(root, ".planning", "phases", "core", "tickets"), { recursive: true })
    mkdirSync(path.join(root, "docs"), { recursive: true })
    const roadmapPath = path.join(root, ".planning", "ROADMAP.md")
    writeFileSync(roadmapPath, "# Roadmap v1\n")
    git(root, ["add", ".planning/ROADMAP.md"])
    git(root, ["commit", "-qm", "seed roadmap"])

    // Pre-existing governance edit (mtime strictly before session runStart) -> remains context
    writeFileSync(roadmapPath, "# Roadmap pre-existing dirty\n")
    utimesSync(roadmapPath, new Date(1000), new Date(1000))

    // Session-edited Layer-2 governance files -> active governance + material
    const specPath = path.join(root, ".planning", "SPEC.md")
    const ticketPath = path.join(root, ".planning", "phases", "core", "tickets", "CTL0-03.md")
    const docNotePath = path.join(root, "docs", "note.md")
    writeFileSync(specPath, "# Authoritative SPEC\n")
    writeFileSync(ticketPath, "# Ticket CTL0-03\n")
    writeFileSync(docNotePath, "# Casual note\n")

    const dir = makeTmpDir()
    const { db, dbPath } = makeDbFile(dir)
    addProject(db)
    addSession(db, { id: "ses_gov", directory: root, title: "governance materiality", time_created: 5000, time_updated: 7000 })
    addMessage(db, { id: "m_gov_1", session_id: "ses_gov", type: "assistant", seq: 1, time_created: 6000, data: { content: [] } })
    addSessionPart(db, {
      message_id: "m_gov_1",
      session_id: "ses_gov",
      ordinal: 0,
      type: "tool",
      call_id: "call_w_spec",
      data: toolPart("write", "call_w_spec", { path: specPath, content: "# Authoritative SPEC\n" }),
    })
    addSessionPart(db, {
      message_id: "m_gov_1",
      session_id: "ses_gov",
      ordinal: 1,
      type: "tool",
      call_id: "call_w_ticket",
      data: toolPart("write", "call_w_ticket", { path: ticketPath, content: "# Ticket CTL0-03\n" }),
    })
    addSessionPart(db, {
      message_id: "m_gov_1",
      session_id: "ses_gov",
      ordinal: 2,
      type: "tool",
      call_id: "call_w_doc",
      data: toolPart("write", "call_w_doc", { path: docNotePath, content: "# Casual note\n" }),
    })
    db.close()

    const trace = buildTrace({ root, hostDbPath: dbPath, sessionID: "ses_gov" })
    const byPath = new Map(trace.change.files.map((f) => [f.path, f]))

    expect(byPath.get(".planning/SPEC.md")?.kind).toBe("governance")
    expect(byPath.get(".planning/SPEC.md")?.materiality).toBe("material")
    expect(byPath.get(".planning/phases/core/tickets/CTL0-03.md")?.kind).toBe("governance")
    expect(byPath.get(".planning/phases/core/tickets/CTL0-03.md")?.materiality).toBe("material")
    expect(byPath.get(".planning/ROADMAP.md")?.attribution).toBe("pre_existing")
    expect(byPath.get(".planning/ROADMAP.md")?.materiality).toBe("context")
    expect(byPath.get("docs/note.md")?.kind).toBe("docs")
    expect(byPath.get("docs/note.md")?.materiality).toBe("context")

    expect(trace.change.counts.material).toBe(2)
    expect(trace.signal).toContain("2 governance")
    const govBranch = trace.packageView.branches.find((b) => b.name === "governance")
    expect(govBranch?.count).toBe(2)
  })

  test("Bug 5: resolves external linked-worktree @wtName/... paths in readFileDiffExcerpt, sealed-commit reconciliation, and HEAD-seeded edits", () => {
    const root = makeTmpDir()
    initRepo(root)
    mkdirSync(path.join(root, "src"), { recursive: true })
    writeFileSync(path.join(root, "src", "ext-dirty.ts"), "export const ext = 1\n")
    git(root, ["add", "src/ext-dirty.ts"])
    git(root, ["commit", "-qm", "seed ext-dirty"])

    // Create linked git worktree OUTSIDE root so canonical paths use @wtName/... prefix
    const externalParent = makeTmpDir()
    const extWtDir = path.join(externalParent, "ext-lane")
    git(root, ["worktree", "add", extWtDir, "-b", "lane/external"])

    // 1. Dirty modified file inside external linked worktree
    const extDirtyPath = path.join(extWtDir, "src", "ext-dirty.ts")
    writeFileSync(extDirtyPath, "export const ext = 2\n")

    // 2. Untracked added file inside external linked worktree
    const extNewPath = path.join(extWtDir, "src", "ext-new.ts")
    writeFileSync(extNewPath, "export const extNew = true\n")

    // 3. Committed/sealed file inside external linked worktree
    const extSealedPath = path.join(extWtDir, "src", "ext-sealed.ts")
    writeFileSync(extSealedPath, "export const extSealed = 42\n")
    git(extWtDir, ["add", "src/ext-sealed.ts"])
    git(extWtDir, ["commit", "-qm", "seal inside external worktree"])

    const dir = makeTmpDir()
    const { db, dbPath } = makeDbFile(dir)
    addProject(db)
    addSession(db, { id: "ses_ext_wt", directory: root, title: "external worktree trace", time_created: 1000, time_updated: 3000 })
    addMessage(db, {
      id: "m_ext_1",
      session_id: "ses_ext_wt",
      type: "assistant",
      seq: 1,
      time_created: 2000,
      data: { content: [] },
    })
    addSessionPart(db, {
      message_id: "m_ext_1",
      session_id: "ses_ext_wt",
      ordinal: 0,
      type: "tool",
      call_id: "call_ext_edit",
      data: toolPart("edit", "call_ext_edit", {
        path: extDirtyPath,
        oldString: "ext = 1",
        newString: "ext = 2",
      }),
    })
    addSessionPart(db, {
      message_id: "m_ext_1",
      session_id: "ses_ext_wt",
      ordinal: 1,
      type: "tool",
      call_id: "call_ext_new",
      data: toolPart("write", "call_ext_new", {
        path: extNewPath,
        content: "export const extNew = true\n",
      }),
    })
    addSessionPart(db, {
      message_id: "m_ext_1",
      session_id: "ses_ext_wt",
      ordinal: 2,
      type: "tool",
      call_id: "call_ext_sealed",
      data: toolPart("write", "call_ext_sealed", {
        path: extSealedPath,
        content: "export const extSealed = 42\n",
      }),
    })
    db.close()

    const trace = buildTrace({ root, hostDbPath: dbPath, sessionID: "ses_ext_wt" })
    const byPath = new Map(trace.change.files.map((f) => [f.path, f]))

    // Dirty modified file in external linked worktree: HEAD-seeded edit + diff excerpt resolved
    const dirtyFile = byPath.get("@ext-lane/src/ext-dirty.ts")
    expect(dirtyFile?.attribution).toBe("agent")
    expect(dirtyFile?.fresh).toBe("fresh")
    const dirtyLeaf = JSON.parse(renderTraceLeaf(trace, undefined, "source", "@ext-lane/src/ext-dirty.ts")) as {
      file: { diffExcerpt?: string }
    }
    expect(dirtyLeaf.file.diffExcerpt).toContain("-export const ext = 1")
    expect(dirtyLeaf.file.diffExcerpt).toContain("+export const ext = 2")

    // Untracked added file in external linked worktree: synthetic unified diff resolved
    const newLeaf = JSON.parse(renderTraceLeaf(trace, undefined, "source", "@ext-lane/src/ext-new.ts")) as {
      file: { diffExcerpt?: string }
    }
    expect(newLeaf.file.diffExcerpt).toContain("+export const extNew = true")

    // Sealed committed file in external linked worktree: reconciled as agent_sealed + commit diff resolved
    const sealedFile = byPath.get("@ext-lane/src/ext-sealed.ts")
    expect(sealedFile?.attribution).toBe("agent_sealed")
    expect(sealedFile?.fresh).toBe("fresh")
    const sealedLeaf = JSON.parse(renderTraceLeaf(trace, undefined, "source", "@ext-lane/src/ext-sealed.ts")) as {
      file: { diffExcerpt?: string }
    }
    expect(sealedLeaf.file.diffExcerpt).toContain("+export const extSealed = 42")
  })

  test("S-1: broken fragment or edit-failure chain never re-seeds from stale HEAD or keeps stale pre-failure content", () => {
    const root = makeTmpDir()
    initRepo(root)
    mkdirSync(path.join(root, "src"), { recursive: true })
    const patchChainPath = path.join(root, "src", "broken-patch-chain.ts")
    const editAfterPatchPath = path.join(root, "src", "broken-edit-after-patch.ts")
    const editFailChainPath = path.join(root, "src", "broken-edit-fail-chain.ts")
    writeFileSync(patchChainPath, "export const a = 1\nexport const b = 2\n")
    writeFileSync(editAfterPatchPath, "export const a = 1\nexport const b = 2\n")
    writeFileSync(editFailChainPath, "export const a = 1\nexport const b = 2\n")
    git(root, ["add", "src/broken-patch-chain.ts", "src/broken-edit-after-patch.ts", "src/broken-edit-fail-chain.ts"])
    git(root, ["commit", "-qm", "seed files for S-1"])

    // Real disk reflects both the unmatched Call 1 mutation AND Call 2 / Call 3 mutation
    writeFileSync(patchChainPath, "export const a = 100\nexport const b = 20\n")
    writeFileSync(editAfterPatchPath, "export const a = 100\nexport const b = 20\n")
    writeFileSync(editFailChainPath, "export const a = 10\nexport const mid = 99\nexport const b = 20\n")

    const dir = makeTmpDir()
    const { db, dbPath } = makeDbFile(dir)
    addProject(db)
    addSession(db, { id: "ses_s1", directory: root, title: "S-1 broken chain", time_created: 1000, time_updated: 3000 })
    addMessage(db, { id: "m_s1", session_id: "ses_s1", type: "assistant", seq: 1, time_created: 2000, data: { content: [] } })

    // 1. Call 1 unapplicable apply_patch (fragment) -> Call 2 apply_patch (matches stale HEAD b=2)
    addSessionPart(db, {
      message_id: "m_s1",
      session_id: "ses_s1",
      ordinal: 0,
      type: "tool",
      call_id: "call_p1_fail",
      data: toolPart("apply_patch", "call_p1_fail", {
        patchText: `*** Begin Patch\n*** Update File: ${patchChainPath}\n@@\n-export const nonexistent = 0\n+export const a = 100\n*** End Patch`,
      }),
    })
    addSessionPart(db, {
      message_id: "m_s1",
      session_id: "ses_s1",
      ordinal: 1,
      type: "tool",
      call_id: "call_p2_follow",
      data: toolPart("apply_patch", "call_p2_follow", {
        patchText: `*** Begin Patch\n*** Update File: ${patchChainPath}\n@@\n-export const b = 2\n+export const b = 20\n*** End Patch`,
      }),
    })

    // 2. Call 1 unapplicable apply_patch (fragment) -> Call 2 edit (matches stale HEAD b=2)
    addSessionPart(db, {
      message_id: "m_s1",
      session_id: "ses_s1",
      ordinal: 2,
      type: "tool",
      call_id: "call_ep1_fail",
      data: toolPart("apply_patch", "call_ep1_fail", {
        patchText: `*** Begin Patch\n*** Update File: ${editAfterPatchPath}\n@@\n-export const nonexistent = 0\n+export const a = 100\n*** End Patch`,
      }),
    })
    addSessionPart(db, {
      message_id: "m_s1",
      session_id: "ses_s1",
      ordinal: 3,
      type: "tool",
      call_id: "call_ep2_edit",
      data: toolPart("edit", "call_ep2_edit", {
        path: editAfterPatchPath,
        oldString: "export const b = 2",
        newString: "export const b = 20",
      }),
    })

    // 3. Call 1 edit succeeds -> Call 2 edit fails (fragment) -> Call 3 edit would match stale Call 1 content
    addSessionPart(db, {
      message_id: "m_s1",
      session_id: "ses_s1",
      ordinal: 4,
      type: "tool",
      call_id: "call_e1_ok",
      data: toolPart("edit", "call_e1_ok", {
        path: editFailChainPath,
        oldString: "export const a = 1",
        newString: "export const a = 10",
      }),
    })
    addSessionPart(db, {
      message_id: "m_s1",
      session_id: "ses_s1",
      ordinal: 5,
      type: "tool",
      call_id: "call_e2_fail",
      data: toolPart("edit", "call_e2_fail", {
        path: editFailChainPath,
        oldString: "export const missing = 0",
        newString: "export const mid = 99",
      }),
    })
    addSessionPart(db, {
      message_id: "m_s1",
      session_id: "ses_s1",
      ordinal: 6,
      type: "tool",
      call_id: "call_e3_follow",
      data: toolPart("edit", "call_e3_follow", {
        path: editFailChainPath,
        oldString: "export const b = 2",
        newString: "export const b = 20",
      }),
    })
    db.close()

    const trace = buildTrace({ root, hostDbPath: dbPath, sessionID: "ses_s1" })
    const byPath = new Map(trace.change.files.map((f) => [f.path, f]))

    for (const rel of [
      "src/broken-patch-chain.ts",
      "src/broken-edit-after-patch.ts",
      "src/broken-edit-fail-chain.ts",
    ]) {
      const f = byPath.get(rel)
      expect(f?.attribution).toBe("agent_fragment")
      expect(f?.fresh).toBe("fresh")
      expect(f?.proof.scope).toBe("fragment")
    }
  })

  test("S-2: --commit ignores superseded earlier fragment when a later full-file entry mismatches human-tampered commit", () => {
    const root = makeTmpDir()
    initRepo(root)
    mkdirSync(path.join(root, "src"), { recursive: true })
    const targetPath = path.join(root, "src", "superseded-frag.ts")
    writeFileSync(targetPath, "export const seed = 0\n")
    git(root, ["add", "src/superseded-frag.ts"])
    git(root, ["commit", "-qm", "seed superseded-frag"])

    // Human tampers with the final full-file write while preserving the earlier fragment's snippet
    writeFileSync(targetPath, "export const kept = 1\nexport const finalVal = 999\n")
    git(root, ["add", "src/superseded-frag.ts"])
    git(root, ["commit", "-qm", "tampered commit after exact write"])
    const tamperedSha = git(root, ["rev-parse", "HEAD"])

    const dir = makeTmpDir()
    const { db, dbPath } = makeDbFile(dir)
    addProject(db)
    addSession(db, { id: "ses_s2", directory: root, title: "S-2 commit supersede", time_created: 1000, time_updated: 3000 })
    addMessage(db, { id: "m_s2", session_id: "ses_s2", type: "assistant", seq: 1, time_created: 2000, data: { content: [] } })

    // r1: fragment whose newSnippet ("export const kept = 1") remains in the committed file
    addSessionPart(db, {
      message_id: "m_s2",
      session_id: "ses_s2",
      ordinal: 0,
      type: "tool",
      call_id: "call_r1_frag",
      data: toolPart("apply_patch", "call_r1_frag", {
        patchText: `*** Begin Patch\n*** Update File: ${targetPath}\n@@\n-export const nonexistent = 0\n+export const kept = 1\n*** End Patch`,
      }),
    })
    // r2: exact full-file write that supersedes r1
    addSessionPart(db, {
      message_id: "m_s2",
      session_id: "ses_s2",
      ordinal: 1,
      type: "tool",
      call_id: "call_r2_write",
      data: toolPart("write", "call_r2_write", {
        path: targetPath,
        content: "export const kept = 1\nexport const finalVal = 2\n",
      }),
    })
    db.close()

    const trace = buildTrace({ root, hostDbPath: dbPath, sessionID: "ses_s2", commit: tamperedSha })
    const file = trace.change.files.find((f) => f.path === "src/superseded-frag.ts")
    expect(file?.attribution).toBe("agent_then_changed")
    expect(file?.fresh).toBe("stale")
    expect(trace.change.counts.byAttribution.agent_sealed ?? 0).toBe(0)
  })

  test("S-3: buildWorktreeRootMap skips nested worktrees so same-basename external @lane-a/... resolves strictly to external worktree", () => {
    const root = makeTmpDir()
    initRepo(root)
    writeFileSync(path.join(root, ".gitignore"), ".worktree/\n")
    mkdirSync(path.join(root, "src"), { recursive: true })
    writeFileSync(path.join(root, "src", "shared.ts"), "export const origin = 'base'\n")
    git(root, ["add", ".gitignore", "src/shared.ts"])
    git(root, ["commit", "-qm", "seed shared.ts"])

    // Nested worktree `.worktree/lane-a` with MORE dirty files so readWorktrees ranks it ahead of extLane
    const nestedLane = path.join(root, ".worktree", "lane-a")
    mkdirSync(path.join(root, ".worktree"), { recursive: true })
    git(root, ["worktree", "add", nestedLane, "-b", "lane/nested-a"])
    writeFileSync(path.join(nestedLane, "src", "shared.ts"), "export const origin = 'nested-only'\n")
    git(nestedLane, ["add", "src/shared.ts"])
    git(nestedLane, ["commit", "-qm", "diverge nested lane-a"])
    writeFileSync(path.join(nestedLane, "src", "shared.ts"), "export const origin = 'nested-dirty'\n")
    writeFileSync(path.join(nestedLane, "src", "nested-extra.ts"), "export const extra = 1\n")

    // External worktree with the SAME basename `lane-a` (1 dirty file + 1 sealed file)
    const extParent = makeTmpDir()
    const extLane = path.join(extParent, "lane-a")
    git(root, ["worktree", "add", extLane, "-b", "lane/external-a"])
    const extShared = path.join(extLane, "src", "shared.ts")
    writeFileSync(extShared, "export const origin = 'external-updated'\n")
    const extSealed = path.join(extLane, "src", "ext-sealed.ts")
    writeFileSync(extSealed, "export const sealedInExt = 7\n")
    git(extLane, ["add", "src/ext-sealed.ts"])
    git(extLane, ["commit", "-qm", "seal inside external lane-a"])

    const dir = makeTmpDir()
    const { db, dbPath } = makeDbFile(dir)
    addProject(db)
    addSession(db, { id: "ses_s3", directory: root, title: "S-3 basename collision", time_created: 1000, time_updated: 3000 })
    addMessage(db, { id: "m_s3", session_id: "ses_s3", type: "assistant", seq: 1, time_created: 2000, data: { content: [] } })
    addSessionPart(db, {
      message_id: "m_s3",
      session_id: "ses_s3",
      ordinal: 0,
      type: "tool",
      call_id: "call_ext_same_base",
      data: toolPart("edit", "call_ext_same_base", {
        path: extShared,
        oldString: "origin = 'base'",
        newString: "origin = 'external-updated'",
      }),
    })
    addSessionPart(db, {
      message_id: "m_s3",
      session_id: "ses_s3",
      ordinal: 1,
      type: "tool",
      call_id: "call_ext_sealed_same_base",
      data: toolPart("write", "call_ext_sealed_same_base", {
        path: extSealed,
        content: "export const sealedInExt = 7\n",
      }),
    })
    db.close()

    const trace = buildTrace({ root, hostDbPath: dbPath, sessionID: "ses_s3" })
    const extFile = trace.change.files.find((f) => f.path === "@lane-a/src/shared.ts")
    expect(extFile?.attribution).toBe("agent")
    expect(extFile?.fresh).toBe("fresh")
    expect(extFile?.proof.rule).toBe("ledger")
    expect(extFile?.proof.equal).toBe(true)

    const sealedFile = trace.change.files.find((f) => f.path === "@lane-a/src/ext-sealed.ts")
    expect(sealedFile?.attribution).toBe("agent_sealed")
    expect(sealedFile?.fresh).toBe("fresh")

    const leaf = JSON.parse(renderTraceLeaf(trace, undefined, "source", "@lane-a/src/shared.ts")) as {
      file: { diffExcerpt?: string }
    }
    expect(leaf.file.diffExcerpt).toContain("-export const origin = 'base'")
    expect(leaf.file.diffExcerpt).toContain("+export const origin = 'external-updated'")
  })

  test("S-4: unified diff headings matching line 1 and no-trailing-newline Patch.derive updates reconstruct exact file hashes", () => {
    const root = makeTmpDir()
    initRepo(root)
    mkdirSync(path.join(root, "src"), { recursive: true })
    const headingPath = path.join(root, "src", "heading.ts")
    const codexNumericPath = path.join(root, "src", "codex-numeric.ts")
    const noNlPath = path.join(root, "src", "no-eof-nl.ts")

    writeFileSync(headingPath, "export function alpha() {\n  return 1\n}\n")
    writeFileSync(codexNumericPath, "export function beta() {\n  return 10\n}\n")
    writeFileSync(noNlPath, "export const n = 1") // intentionally NO trailing newline
    git(root, ["add", "src/heading.ts", "src/codex-numeric.ts", "src/no-eof-nl.ts"])
    git(root, ["commit", "-qm", "seed files for S-4"])

    // On-disk state matching OpenCode v2.4.4 Patch.derive (terminates non-empty update output with \n)
    writeFileSync(headingPath, "export function alpha() {\n  return 2\n}\n")
    writeFileSync(codexNumericPath, "export function beta() {\n  return 20\n}\n")
    writeFileSync(noNlPath, "export const n = 2\n")

    const dir = makeTmpDir()
    const { db, dbPath } = makeDbFile(dir)
    addProject(db)
    addSession(db, { id: "ses_s4", directory: root, title: "S-4 patch parity", time_created: 1000, time_updated: 3000 })
    addMessage(db, { id: "m_s4", session_id: "ses_s4", type: "assistant", seq: 1, time_created: 2000, data: { content: [] } })

    addSessionPart(db, {
      message_id: "m_s4",
      session_id: "ses_s4",
      ordinal: 0,
      type: "tool",
      call_id: "call_unified_heading",
      data: toolPart("apply_patch", "call_unified_heading", {
        patchText: [
          "--- a/src/heading.ts",
          "+++ b/src/heading.ts",
          "@@ -1,3 +1,3 @@ export function alpha() {",
          " export function alpha() {",
          "-  return 1",
          "+  return 2",
          " }",
        ].join("\n"),
      }),
    })
    addSessionPart(db, {
      message_id: "m_s4",
      session_id: "ses_s4",
      ordinal: 1,
      type: "tool",
      call_id: "call_codex_numeric",
      data: toolPart("apply_patch", "call_codex_numeric", {
        patchText: [
          "*** Begin Patch",
          `*** Update File: ${codexNumericPath}`,
          "@@ -1,3 +1,3 @@ export function beta() {",
          " export function beta() {",
          "-  return 10",
          "+  return 20",
          " }",
          `*** Update File: ${noNlPath}`,
          "@@",
          "-export const n = 1",
          "+export const n = 2",
          "*** End Patch",
        ].join("\n"),
      }),
    })
    db.close()

    const trace = buildTrace({ root, hostDbPath: dbPath, sessionID: "ses_s4" })
    const byPath = new Map(trace.change.files.map((f) => [f.path, f]))

    for (const rel of ["src/heading.ts", "src/codex-numeric.ts", "src/no-eof-nl.ts"]) {
      const f = byPath.get(rel)
      expect(f?.attribution).toBe("agent")
      expect(f?.fresh).toBe("fresh")
      expect(f?.proof.rule).toBe("ledger")
      expect(f?.proof.scope).toBe("file")
      expect(f?.proof.equal).toBe(true)
    }
  })

  test("S-5: propagates SessionPartSchemaDriftError on missing session_part/ordinal and treats patch move outside root as delete", () => {
    const root = makeTmpDir()
    initRepo(root)
    mkdirSync(path.join(root, "src"), { recursive: true })
    const movedOutPath = path.join(root, "src", "moved-out.ts")
    writeFileSync(movedOutPath, "export const moved = 1\n")
    git(root, ["add", "src/moved-out.ts"])
    git(root, ["commit", "-qm", "seed moved-out"])

    // 1. Missing session_part table throws SessionPartSchemaDriftError from readHostLedger & buildTrace
    const dirMissingTable = makeTmpDir()
    const { db: db1, dbPath: dbPathMissingTable } = makeDbFile(dirMissingTable)
    db1.exec("DROP TABLE session_part;")
    db1.close()
    expect(() => readHostLedger(dbPathMissingTable, root, "ses_any")).toThrow(SessionPartSchemaDriftError)
    expect(() => buildTrace({ root, hostDbPath: dbPathMissingTable, sessionID: "ses_any" })).toThrow(
      SessionPartSchemaDriftError,
    )

    // 2. Missing session_part.ordinal column throws SessionPartSchemaDriftError from readHostLedger & buildTrace
    const dirMissingOrdinal = makeTmpDir()
    const { db: db2, dbPath: dbPathMissingOrdinal } = makeDbFile(dirMissingOrdinal)
    db2.exec("DROP TABLE session_part;")
    db2.exec(`CREATE TABLE session_part (
      message_id text NOT NULL,
      session_id text NOT NULL,
      type text NOT NULL,
      call_id text,
      time_created integer NOT NULL,
      time_updated integer NOT NULL,
      data text NOT NULL
    );`)
    db2.close()
    expect(() => readHostLedger(dbPathMissingOrdinal, root, "ses_any")).toThrow(SessionPartSchemaDriftError)
    expect(() => buildTrace({ root, hostDbPath: dbPathMissingOrdinal, sessionID: "ses_any" })).toThrow(
      SessionPartSchemaDriftError,
    )

    // 3. Patch move outside root (`block.movePath && !moveRel`) records delete on source + skippedOutsideRoot
    rmSync(movedOutPath)
    const outsideTarget = "/Users/non-scratch-outside-target/moved-out.ts"
    const dirMove = makeTmpDir()
    const { db: db3, dbPath: dbPathMove } = makeDbFile(dirMove)
    addProject(db3)
    addSession(db3, { id: "ses_move_out", directory: root, title: "move outside root", time_created: 1000, time_updated: 3000 })
    addMessage(db3, { id: "m_move_1", session_id: "ses_move_out", type: "assistant", seq: 1, time_created: 2000, data: { content: [] } })
    addSessionPart(db3, {
      message_id: "m_move_1",
      session_id: "ses_move_out",
      ordinal: 0,
      type: "tool",
      call_id: "call_move_out",
      data: toolPart("apply_patch", "call_move_out", {
        patchText: [
          "*** Begin Patch",
          `*** Update File: ${movedOutPath}`,
          `*** Move to: ${outsideTarget}`,
          "@@",
          "-export const moved = 1",
          "+export const moved = 2",
          "*** End Patch",
        ].join("\n"),
      }),
    })
    db3.close()

    const trace = buildTrace({ root, hostDbPath: dbPathMove, sessionID: "ses_move_out" })
    const movedFile = trace.change.files.find((f) => f.path === "src/moved-out.ts")
    expect(movedFile?.attribution).toBe("agent")
    expect(movedFile?.fresh).toBe("fresh")
    expect(movedFile?.proof.equal).toBe(true)
    expect(trace.ledger.skippedOutsideRoot).toBe(1)
  })
})
