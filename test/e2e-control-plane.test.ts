import { afterEach, describe, expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import net from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import { transformAsync } from "@babel/core"
import babelPresetTypescript from "@babel/preset-typescript"
import babelPresetSolid from "babel-preset-solid"
import type { Cleanup, IpcProvider, IpcSpec, MainContext } from "@opencode/plugin/gui/main"
import { runCli } from "../src/cli/index.ts"
import type { CompactionEpochRecord, ExecutionRunRecord } from "../src/core/index.ts"
import { startControlPlaneDaemon, type ControlPlaneDaemonHandle } from "../src/daemon/index.ts"
import { runStageADeterministicScan } from "../src/git-intel/index.ts"
import {
  checkpointAndClose,
  openControlPlaneStore,
  runImmediate,
  upsertCompactionEpoch,
  upsertExecutionRun,
} from "../src/store/index.ts"
import {
  DaemonIpc,
  createDaemonMainBridge,
  type DaemonBridgeState,
  type DaemonMainBridgeHandle,
  type HubUpdatedEvent,
} from "../src/surfaces/gui-bridge.ts"

const REPO_ROOT = path.resolve(import.meta.dir, "..")

const tempDirs: string[] = []
const activeDaemons: ControlPlaneDaemonHandle[] = []
const activeChildProcs: Array<ReturnType<typeof Bun.spawn>> = []
const activeBridges: DaemonMainBridgeHandle[] = []
const activeCleanups: Array<() => void> = []

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)))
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

function createTempGitRepo(prefix = "hm-e2e-repo-"): { readonly repoDir: string; readonly headSha: string } {
  const repoDir = makeTempDir(prefix)
  runGit(repoDir, ["init", "-b", "main"])
  runGit(repoDir, ["config", "user.name", "Hivemind E2E"])
  runGit(repoDir, ["config", "user.email", "e2e@example.com"])

  mkdirSync(path.join(repoDir, "src"), { recursive: true })
  mkdirSync(path.join(repoDir, "test"), { recursive: true })
  writeFileSync(
    path.join(repoDir, "package.json"),
    JSON.stringify({ name: "e2e-demo", version: "1.0.0", scripts: { test: "bun test" } }, null, 2),
    "utf8",
  )
  writeFileSync(path.join(repoDir, "src", "alpha.ts"), "export const alpha = () => 42\n", "utf8")
  writeFileSync(path.join(repoDir, "src", "beta.ts"), "export const beta = () => 7\n", "utf8")
  writeFileSync(path.join(repoDir, "src", "gamma.ts"), "export const gamma = () => 1\n", "utf8")
  writeFileSync(
    path.join(repoDir, "test", "alpha.test.ts"),
    'import { expect, test } from "bun:test"\nimport { alpha } from "../src/alpha.ts"\ntest("alpha", () => { expect(alpha()).toBe(42) })\n',
    "utf8",
  )
  runGit(repoDir, ["add", "."])
  runGit(repoDir, ["commit", "-m", "feat: initial e2e repo"])
  const headSha = runGit(repoDir, ["rev-parse", "HEAD"])
  return { repoDir, headSha }
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await Bun.sleep(15)
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for E2E condition`)
}

async function callDaemonMcp<T = Record<string, unknown>>(
  baseUrl: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<T> {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: Date.now(),
      method: "tools/call",
      params: { name, arguments: args },
    }),
  })
  expect(res.status).toBe(200)
  const json = (await res.json()) as {
    result?: { structuredContent?: T }
    error?: { message?: string }
  }
  if (json.error) throw new Error(`MCP ${name} failed: ${json.error.message ?? "unknown error"}`)
  return json.result!.structuredContent as T
}

// ---------------------------------------------------------------------------
// Minimal Solid-DOM + compiled src/surfaces/gui.tsx loader (zero mocks on IPC)
// ---------------------------------------------------------------------------

class MiniNode {
  nodeType: number
  nodeName: string
  parentNode: MiniNode | null = null
  childNodes: MiniNode[] = []
  textContentValue = ""

  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType
    this.nodeName = nodeName
  }

  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null
  }

  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null
    const idx = this.parentNode.childNodes.indexOf(this)
    return idx >= 0 && idx + 1 < this.parentNode.childNodes.length
      ? (this.parentNode.childNodes[idx + 1] ?? null)
      : null
  }

  get textContent(): string {
    if (this.nodeType === 3 || this.nodeType === 8) return this.textContentValue
    return this.childNodes.map((c) => c.textContent).join("")
  }

  set textContent(val: string) {
    for (const c of this.childNodes) c.parentNode = null
    this.childNodes = []
    if (val) this.appendChild(new MiniText(String(val)))
  }

  get data(): string {
    return this.textContentValue
  }

  set data(val: string) {
    this.textContentValue = String(val)
  }

  appendChild<T extends MiniNode>(child: T): T {
    return this.insertBefore(child, null)
  }

  insertBefore<T extends MiniNode>(newNode: T, refNode: MiniNode | null): T {
    if (newNode instanceof MiniDocumentFragment) {
      for (const k of [...newNode.childNodes]) this.insertBefore(k, refNode)
      return newNode
    }
    if (newNode.parentNode) newNode.parentNode.removeChild(newNode)
    newNode.parentNode = this
    if (!refNode) {
      this.childNodes.push(newNode)
    } else {
      const idx = this.childNodes.indexOf(refNode)
      if (idx === -1) this.childNodes.push(newNode)
      else this.childNodes.splice(idx, 0, newNode)
    }
    return newNode
  }

  replaceChild<T extends MiniNode>(newChild: MiniNode, oldChild: T): T {
    this.insertBefore(newChild, oldChild)
    this.removeChild(oldChild)
    return oldChild
  }

  removeChild<T extends MiniNode>(child: T): T {
    const idx = this.childNodes.indexOf(child)
    if (idx !== -1) {
      this.childNodes.splice(idx, 1)
      child.parentNode = null
    }
    return child
  }

  remove(): void {
    this.parentNode?.removeChild(this)
  }

  cloneNode(_deep?: boolean): MiniNode {
    return new MiniNode(this.nodeType, this.nodeName)
  }
}

class MiniText extends MiniNode {
  constructor(text: string) {
    super(3, "#text")
    this.textContentValue = text
  }
  override cloneNode(): MiniText {
    return new MiniText(this.textContentValue)
  }
}

class MiniComment extends MiniNode {
  constructor(text: string) {
    super(8, "#comment")
    this.textContentValue = text
  }
  override cloneNode(): MiniComment {
    return new MiniComment(this.textContentValue)
  }
}

class MiniDocumentFragment extends MiniNode {
  constructor() {
    super(11, "#document-fragment")
  }
  override cloneNode(deep?: boolean): MiniDocumentFragment {
    const frag = new MiniDocumentFragment()
    if (deep) {
      for (const c of this.childNodes) frag.appendChild(c.cloneNode(true))
    }
    return frag
  }
}

class MiniElement extends MiniNode {
  attrs = new Map<string, string>()
  listeners = new Map<string, Array<(ev: unknown) => void>>()
  value = ""
  disabled = false
  type = ""
  open = false
  contentFragment: MiniDocumentFragment | null = null

  constructor(tagName: string) {
    super(1, tagName.toUpperCase())
  }

  get tagName(): string {
    return this.nodeName
  }

  get className(): string {
    return this.attrs.get("class") ?? ""
  }

  set className(val: string) {
    this.attrs.set("class", val)
  }

  get content(): MiniDocumentFragment {
    if (!this.contentFragment) this.contentFragment = new MiniDocumentFragment()
    return this.contentFragment
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value))
    if (name === "disabled") this.disabled = true
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name)
    if (name === "disabled") this.disabled = false
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? []
    arr.push(fn)
    this.listeners.set(type, arr)
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? []
    this.listeners.set(
      type,
      arr.filter((f) => f !== fn),
    )
  }

  set innerHTML(html: string) {
    const target = this.nodeName === "TEMPLATE" ? this.content : this
    for (const c of target.childNodes) c.parentNode = null
    target.childNodes = []
    parseHtmlInto(html, target)
  }

  override cloneNode(deep?: boolean): MiniElement {
    const el = new MiniElement(this.nodeName)
    for (const [k, v] of this.attrs) el.attrs.set(k, v)
    el.disabled = this.disabled
    el.type = this.type
    el.value = this.value
    if (deep) {
      for (const c of this.childNodes) el.appendChild(c.cloneNode(true))
    }
    return el
  }
}

function decodeHtml(s: string): string {
  return s.replaceAll("&amp;", "&").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"')
}

function parseHtmlInto(html: string, root: MiniNode): void {
  const stack: MiniNode[] = [root]
  let i = 0
  while (i < html.length) {
    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4)
      stack[stack.length - 1]!.appendChild(new MiniComment(end === -1 ? html.slice(i + 4) : html.slice(i + 4, end)))
      i = end === -1 ? html.length : end + 3
      continue
    }
    if (html[i] === "<") {
      if (html[i + 1] === "!") {
        const end = html.indexOf(">", i + 2)
        stack[stack.length - 1]!.appendChild(new MiniComment(""))
        i = end === -1 ? html.length : end + 1
        continue
      }
      if (html[i + 1] === "/") {
        const end = html.indexOf(">", i + 2)
        if (stack.length > 1) stack.pop()
        i = end === -1 ? html.length : end + 1
        continue
      }
      const end = html.indexOf(">", i + 1)
      const rawTag = end === -1 ? html.slice(i + 1) : html.slice(i + 1, end)
      const selfClose = rawTag.endsWith("/")
      const tagBody = selfClose ? rawTag.slice(0, -1).trim() : rawTag.trim()
      const spaceIdx = tagBody.search(/\s/)
      const tagName = spaceIdx === -1 ? tagBody : tagBody.slice(0, spaceIdx)
      const attrPart = spaceIdx === -1 ? "" : tagBody.slice(spaceIdx + 1)
      const el = new MiniElement(tagName)
      for (const m of attrPart.matchAll(/([^\s=]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
        el.setAttribute(m[1]!, m[2] ?? m[3] ?? m[4] ?? "")
      }
      stack[stack.length - 1]!.appendChild(el)
      const voidTag = tagName.toLowerCase() === "input" || tagName.toLowerCase() === "br"
      if (!selfClose && !voidTag) stack.push(el)
      i = end === -1 ? html.length : end + 1
      continue
    }
    const next = html.indexOf("<", i)
    const text = next === -1 ? html.slice(i) : html.slice(i, next)
    if (text.length > 0) stack[stack.length - 1]!.appendChild(new MiniText(decodeHtml(text)))
    i = next === -1 ? html.length : next
  }
}

class MiniDocument {
  listeners = new Map<string, Array<(ev: unknown) => void>>()
  createElement(tag: string): MiniElement {
    return new MiniElement(tag)
  }
  createElementNS(_ns: string, tag: string): MiniElement {
    return new MiniElement(tag)
  }
  createTextNode(text: string): MiniText {
    return new MiniText(text)
  }
  createComment(text: string): MiniComment {
    return new MiniComment(text)
  }
  createDocumentFragment(): MiniDocumentFragment {
    return new MiniDocumentFragment()
  }
  importNode<T extends MiniNode>(node: T, deep?: boolean): T {
    return node.cloneNode(deep) as T
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? []
    arr.push(fn)
    this.listeners.set(type, arr)
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? []
    this.listeners.set(
      type,
      arr.filter((f) => f !== fn),
    )
  }
  dispatchEvent(ev: { type: string; target: MiniNode; cancelBubble?: boolean }): void {
    for (const fn of this.listeners.get(ev.type) ?? []) fn(ev)
  }
}

function queryAll(root: MiniNode, predicate: (el: MiniElement) => boolean): MiniElement[] {
  const out: MiniElement[] = []
  const walk = (n: MiniNode) => {
    if (n instanceof MiniElement && predicate(n)) out.push(n)
    for (const c of n.childNodes) walk(c)
  }
  walk(root)
  return out
}

function queryByTestId(root: MiniNode, id: string): MiniElement | undefined {
  return queryAll(root, (el) => el.getAttribute("data-testid") === id)[0]
}

function clickElement(doc: MiniDocument, el: MiniElement): void {
  const target =
    el.tagName !== "BUTTON" && (el.listeners.get("click")?.length ?? 0) === 0
      ? (queryAll(el, (c) => c.tagName === "BUTTON")[0] ?? el)
      : el
  const event = {
    type: "click",
    target,
    cancelBubble: false,
    stopPropagation() {
      this.cancelBubble = true
    },
    preventDefault() {},
  }
  let cur: MiniNode | null = target
  while (cur) {
    if (cur instanceof MiniElement) {
      for (const fn of cur.listeners.get("click") ?? []) fn(event)
      for (const fn of cur.listeners.get("$$click") ?? []) fn(event)
    }
    if (event.cancelBubble) break
    cur = cur.parentNode
  }
  if (!event.cancelBubble) doc.dispatchEvent(event)
}

function inputElement(el: MiniElement, value: string): void {
  el.value = value
  const event = { target: el, currentTarget: el, preventDefault() {} }
  for (const fn of el.listeners.get("input") ?? []) fn(event)
}

let cachedGuiCode: string | null = null
let cachedSdkCode: string | null = null

async function compileGuiBundle(): Promise<string> {
  if (cachedGuiCode) return cachedGuiCode
  const solidPlugin: import("bun").BunPlugin = {
    name: "e2e-solid-dom-compiler",
    setup(build) {
      build.onLoad({ filter: /[\\/]src[\\/]surfaces[\\/](?:gui\.tsx|lib[\\/]gui[\\/].*\.tsx)$/ }, async (args) => {
        const source = await Bun.file(args.path).text()
        const out = await transformAsync(source, {
          filename: args.path,
          babelrc: false,
          configFile: false,
          presets: [
            [babelPresetTypescript, { isTSX: true, allExtensions: true }],
            [babelPresetSolid, { generate: "dom", hydratable: false }],
          ],
        })
        return { contents: out?.code ?? source, loader: "js" }
      })
      build.onLoad({ filter: /\.css$/ }, async (args) => {
        const css = await Bun.file(args.path).text()
        return { contents: `export default ${JSON.stringify(css)}`, loader: "js" }
      })
    },
  }

  const built = await Bun.build({
    entrypoints: [path.join(REPO_ROOT, "src/surfaces/gui.tsx")],
    target: "browser",
    format: "cjs",
    plugins: [solidPlugin],
    external: [
      "effect",
      "@opencode/plugin/gui",
      "@opencode/plugin/gui/main",
      "solid-js",
      "solid-js/web",
      "solid-js/store",
      "@opencode/client",
      "@opencode/client/solid",
      "node:*",
      "electron",
    ],
  })
  if (!built.success) {
    throw new Error(`GUI compile failed: ${built.logs.map((l) => l.message).join("\n")}`)
  }
  cachedGuiCode = await built.outputs[0]!.text()
  return cachedGuiCode
}

async function compileGuiSdkBundle(): Promise<string> {
  if (cachedSdkCode) return cachedSdkCode
  const built = await Bun.build({
    entrypoints: [path.join(REPO_ROOT, "node_modules/@opencode/plugin/dist/gui/index.js")],
    target: "browser",
    format: "cjs",
    external: ["effect", "solid-js", "solid-js/store"],
  })
  if (!built.success) {
    throw new Error(`GUI SDK compile failed: ${built.logs.map((l) => l.message).join("\n")}`)
  }
  cachedSdkCode = await built.outputs[0]!.text()
  return cachedSdkCode
}

function loadCjsModule<T>(filePath: string, reqFn: (id: string) => unknown): T {
  const mod = { exports: {} as T }
  new Function("require", "module", "exports", readFileSync(filePath, "utf8"))(reqFn, mod, mod.exports)
  return mod.exports
}

interface RealBridgeImpl {
  state(window: number): DaemonBridgeState
  getHub(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<Record<string, unknown>>
  queryGraph(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<Record<string, unknown>>
  runStageAInit(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<Record<string, unknown>>
  evaluateAutoSplit(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<Record<string, unknown>>
  startDaemon(input: undefined, caller: { window: number; signal: AbortSignal }): Promise<Record<string, unknown>>
  getSetupReadiness(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<Record<string, unknown>>
  runImpactedTests(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<Record<string, unknown>>
  stageHandoffPacket(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<Record<string, unknown>>
  getOrientChip(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<Record<string, unknown>>
}

async function mountRealGuiWithLiveBridge(opts: {
  readonly homeDir: string
  readonly directory: string
}) {
  const [code, sdkCode] = await Promise.all([compileGuiBundle(), compileGuiSdkBundle()])
  const doc = new MiniDocument()
  ;(globalThis as unknown as { document: unknown }).document = doc
  ;(globalThis as unknown as { window: unknown }).window = { document: doc }

  const solid = loadCjsModule<typeof import("solid-js")>(
    path.join(REPO_ROOT, "node_modules/solid-js/dist/solid.cjs"),
    () => ({}),
  )
  const solidStore = loadCjsModule<typeof import("solid-js/store")>(
    path.join(REPO_ROOT, "node_modules/solid-js/store/dist/store.cjs"),
    (id) => {
      if (id === "solid-js") return solid
      throw new Error(`Unexpected solid-js/store require: ${id}`)
    },
  )
  const solidWeb = loadCjsModule<typeof import("solid-js/web")>(
    path.join(REPO_ROOT, "node_modules/solid-js/web/dist/web.cjs"),
    (id) => {
      if (id === "solid-js") return solid
      throw new Error(`Unexpected solid-js/web require: ${id}`)
    },
  )
  const effect = await import("effect")
  const guiSdkMod = { exports: {} as Record<string, unknown> }
  new Function("require", "module", "exports", sdkCode)(
    (id: string) => {
      if (id === "solid-js") return solid
      if (id === "solid-js/store") return solidStore
      if (id === "effect") return effect
      throw new Error(`Unexpected gui SDK require: ${id}`)
    },
    guiSdkMod,
    guiSdkMod.exports,
  )

  const guiMod = { exports: {} as { default: { setup: (ctx: unknown) => void } } }
  new Function("require", "module", "exports", code)(
    (id: string) => {
      if (id === "solid-js") return solid
      if (id === "solid-js/web") return solidWeb
      if (id === "solid-js/store") return solidStore
      if (id === "@opencode/plugin/gui" || id === "@opencode/plugin/gui/main") return guiSdkMod.exports
      if (id === "effect") return effect
      throw new Error(`Unexpected GUI bundle require("${id}")`)
    },
    guiMod,
    guiMod.exports,
  )

  // Connect REAL createDaemonMainBridge to reactive Solid signal + live SSE fan-out
  const [bridgeState, setBridgeState] = solid.createSignal<DaemonBridgeState>({
    status: "stopped",
    repoCount: 0,
    runningCount: 0,
    attentionCount: 0,
    daemonPort: null,
    lastError: null,
    updatedAt: 0,
  })
  const hubListeners = new Set<(ev: HubUpdatedEvent) => void>()
  const mainCleanups: Cleanup[] = []
  let capturedImpl: RealBridgeImpl | null = null
  let disposed = false

  const mainCtx = {
    id: "hivemind-substrate",
    onCleanup(fn: Cleanup) {
      mainCleanups.push(fn)
    },
    provide(token: unknown, impl: RealBridgeImpl): IpcProvider<IpcSpec> {
      expect(token).toBe(DaemonIpc)
      capturedImpl = impl
      setBridgeState(impl.state(1))
      return {
        changed() {
          if (!disposed) setBridgeState(impl.state(1))
        },
        emit(name: string, data: unknown) {
          if (!disposed && name === "hubUpdated") {
            for (const fn of hubListeners) fn(data as HubUpdatedEvent)
          }
        },
        dispose() {
          disposed = true
        },
      }
    },
  } as unknown as MainContext

  const bridge = createDaemonMainBridge(mainCtx, {
    homeDir: opts.homeDir,
    reconnectDelayMs: 40,
    maxReconnectDelayMs: 120,
  })
  activeBridges.push(bridge)
  await waitFor(() => bridge.getState().status === "running")

  const impl = capturedImpl!
  const callOpts = (extra?: { signal?: AbortSignal }) => ({
    window: 1,
    signal: extra?.signal ?? new AbortController().signal,
  })

  const liveIpcClient = {
    state: () => bridgeState(),
    on(name: string, fn: (ev: HubUpdatedEvent) => void) {
      if (name === "hubUpdated") hubListeners.add(fn)
      return () => {
        hubListeners.delete(fn)
      }
    },
    getHub: (input: unknown, extra?: { signal?: AbortSignal }) => impl.getHub(input, callOpts(extra)),
    queryGraph: (input: unknown, extra?: { signal?: AbortSignal }) => impl.queryGraph(input, callOpts(extra)),
    runStageAInit: (input: unknown, extra?: { signal?: AbortSignal }) => impl.runStageAInit(input, callOpts(extra)),
    evaluateAutoSplit: (input: unknown, extra?: { signal?: AbortSignal }) =>
      impl.evaluateAutoSplit(input, callOpts(extra)),
    startDaemon: (_input?: unknown, extra?: { signal?: AbortSignal }) => impl.startDaemon(undefined, callOpts(extra)),
    getSetupReadiness: (input: unknown, extra?: { signal?: AbortSignal }) =>
      impl.getSetupReadiness(input, callOpts(extra)),
    runImpactedTests: (input: unknown, extra?: { signal?: AbortSignal }) =>
      impl.runImpactedTests(input, callOpts(extra)),
    stageHandoffPacket: (input: unknown, extra?: { signal?: AbortSignal }) =>
      impl.stageHandoffPacket(input, callOpts(extra)),
    getOrientChip: (input: unknown, extra?: { signal?: AbortSignal }) => impl.getOrientChip(input, callOpts(extra)),
  }

  const [draftText, setDraftText] = solid.createSignal("")
  const registrations: Array<{ registryId: string; value: unknown }> = []

  const serverRef = {
    id: "sidecar",
    name: "Local Server",
    url: "http://127.0.0.1:4096",
    local: true,
    builtin: true,
    compatible: true,
    connected: true,
    client: {
      session: {
        async create() {
          return { id: "ses_e2e_created" }
        },
        async prompt() {
          return { ok: true }
        },
      },
    },
    data: {
      session: {
        get: (id: string) => ({
          id,
          projectID: "prj_e2e",
          cost: 0,
          tokens: { input: 500, output: 100, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: 1000, updated: 2000 },
          location: { directory: opts.directory },
        }),
        message: { list: () => [] },
      },
      location: {
        model: {
          list: () => [
            {
              id: "gemini-4-neon",
              modelID: "gemini-4-neon",
              providerID: "google",
              name: "Gemini 4 Neon",
              variants: [{ id: "high" }],
              limit: { context: 200000, output: 16000 },
            },
          ],
        },
      },
    },
  }

  const sessionObj = {
    key: "sidecar\nses_e2e_1",
    id: "ses_e2e_1",
    tab: "tab_e2e_1",
    server: serverRef,
    pending: false,
    location: { directory: opts.directory },
    visit: {},
    project: undefined,
    listedProject: undefined,
    directory: opts.directory,
    local: true,
    background: [],
  }

  const screenObj = {
    file: { root: opts.directory },
    comment: { list: () => [] },
    composer: {
      text: () => draftText(),
      setText: (next: string) => setDraftText(next),
      insert: (t: string) => setDraftText((prev) => `${prev}${t}`),
      model: () => ({ providerID: "google", modelID: "gemini-4-neon", variant: "high" }),
      setModel: () => true,
      setVariant: () => true,
      attach: () => {},
      quotable: () => true,
      focus: () => {},
      update: () => {},
      detach: () => {},
      delivery: () => "send",
      send: () => {},
      focused: () => false,
    },
  }

  const uiCtx = {
    id: "hivemind-substrate",
    options: {},
    signal: new AbortController().signal,
    desktop: { os: "macos", zoom: () => 1, pick: async () => [] },
    app: { name: "opencode", version: "2.4.4", channel: "dev", platform: "desktop", packaged: false },
    main: () => liveIpcClient,
    add(registry: { id: string }, item: unknown) {
      registrations.push({ registryId: registry.id, value: item })
      return () => {}
    },
    list: () => [],
    t: (k: string) => k,
    plural: (k: string, n: number) => `${n} ${k}`,
    servers: { list: () => ["sidecar"], get: () => serverRef },
    sessions: { list: () => [sessionObj], current: () => sessionObj },
    screen: { current: () => screenObj },
    layout: {
      narrow: () => false,
      ready: () => true,
      open: () => {},
      close: () => {},
      toggle: () => {},
      hide: () => {},
      state: () => "closed",
      stored: () => [],
      side: { opened: () => false, toggle: () => {}, menu: () => [], width: () => 480, resize: () => {} },
      sidebar: { opened: () => false },
      scroll: { get: () => undefined, set: () => {} },
      settings: () => {},
      project: () => {},
      draft: () => {},
    },
    tabs: { list: () => [], open: () => {}, focus: () => {}, move: () => {}, close: () => {} },
    dialogs: {
      open: () => ({ close: () => {} }),
      active: () => false,
      confirm: async () => true,
      alert: async () => {},
      prompt: async () => undefined,
      select: async () => undefined,
    },
    toast: { show: () => ({ dismiss: () => {} }) },
    system: { copy: async () => {}, save: async () => true, openExternal: () => {} },
    keybinds: { keybind: () => [], keys: () => [], matches: () => false },
    ui: {
      Icon: (props: { name: string }) => {
        const el = new MiniElement("span")
        el.setAttribute("data-icon", props.name)
        return el
      },
      Button: (props: { children?: unknown; onClick?: (ev: unknown) => void; disabled?: boolean }) => {
        const el = new MiniElement("button")
        if (props.disabled) el.disabled = true
        if (props.onClick) el.addEventListener("click", (ev) => props.onClick?.(ev))
        if (typeof props.children === "string") el.appendChild(new MiniText(props.children))
        else if (props.children instanceof MiniNode) el.appendChild(props.children)
        return el
      },
      IconButton: (props: { icon: string; label: string; onClick?: (ev: unknown) => void }) => {
        const el = new MiniElement("button")
        el.setAttribute("aria-label", props.label)
        el.setAttribute("data-icon", props.icon)
        if (props.onClick) el.addEventListener("click", (ev) => props.onClick?.(ev))
        return el
      },
      Dialog: (props: { title: string; children?: unknown }) => {
        const el = new MiniElement("div")
        el.textContent = props.title
        if (props.children instanceof MiniNode) el.appendChild(props.children)
        return el
      },
      TextInput: (props: { value: string; label: string; onInput: (v: string) => void }) => {
        const el = new MiniElement("input")
        el.setAttribute("aria-label", props.label)
        el.value = props.value
        el.addEventListener("input", (ev) => {
          const t = (ev as { target?: MiniElement }).target
          props.onInput(t?.value ?? "")
        })
        return el
      },
      Select: (props: { label: string; value?: string; options: ReadonlyArray<{ value: string; label: string }>; onChange: (v: string) => void }) => {
        const el = new MiniElement("select")
        el.setAttribute("aria-label", props.label)
        el.value = props.value ?? ""
        for (const opt of props.options) {
          const o = new MiniElement("option")
          o.setAttribute("value", opt.value)
          o.textContent = opt.label
          el.appendChild(o)
        }
        el.addEventListener("change", (ev) => {
          const t = (ev as { target?: MiniElement }).target
          if (t?.value) props.onChange(t.value)
        })
        return el
      },
      Loader: () => new MiniElement("span"),
    },
  }

  const disposeRoot = solid.createRoot((dispose) => {
    guiMod.exports.default.setup(uiCtx)
    return dispose
  })
  activeCleanups.push(() => {
    disposeRoot()
    for (const fn of [...mainCleanups].reverse()) {
      void fn()
    }
  })

  const panelDef = registrations.find((r) => r.registryId === "panel")?.value as {
    list: (input: { open: string[]; session: typeof sessionObj }) => Array<{ id: string }>
    render: (input: { tab: { id: string }; session: typeof sessionObj; screen: typeof screenObj }) => unknown
  }
  const pillDef = registrations.find((r) => r.registryId === "composer-pill")?.value as {
    show: (input: { session: typeof sessionObj; screen: typeof screenObj }) =>
      | { label: string; icon?: string; tone?: string; title?: string }
      | undefined
    menu: (input: { session: typeof sessionObj; screen: typeof screenObj; close: () => void }) => unknown
  }

  return {
    doc,
    solid,
    solidWeb,
    bridge,
    impl,
    liveIpcClient,
    sessionObj,
    screenObj,
    setDraftText,
    panelDef,
    pillDef,
  }
}

afterEach(async () => {
  while (activeCleanups.length > 0) {
    activeCleanups.pop()?.()
  }
  while (activeBridges.length > 0) {
    activeBridges.pop()?.dispose()
  }
  while (activeDaemons.length > 0) {
    await activeDaemons.pop()?.stop()
  }
  while (activeChildProcs.length > 0) {
    const child = activeChildProcs.pop()!
    try {
      child.kill("SIGTERM")
      await Promise.race([child.exited, Bun.sleep(2000)])
    } catch {
      // intentional: child process may already have terminated
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true })
  }
})

describe("PLAN-E33-STAB-01 Real Unmocked End-to-End Control Plane Integration", () => {
  test("1. Quarantined ACP Harness parity: isolated daemon + quarantine.json -> createDaemonMainBridge -> Solid-DOM 3:Setup & Harnesses", async () => {
    const fakeHome = makeTempDir("hm-e2e-quarantine-home-")
    const hivemindHome = makeTempDir("hm-e2e-quarantine-hm-")
    const { repoDir } = createTempGitRepo("hm-e2e-quarantine-repo-")

    const quarantineReason = "Unverified upstream binary blocked by operator policy"
    const registryDir = path.join(
      fakeHome,
      ".local",
      "share",
      "opencode",
      "repos",
      "github.com",
      "agentclientprotocol",
      "registry@main",
    )
    mkdirSync(registryDir, { recursive: true })
    writeFileSync(
      path.join(registryDir, "registry.json"),
      JSON.stringify(
        {
          agents: [
            {
              id: "devin",
              name: "Devin",
              version: "1.0.0",
              description: "Devin ACP",
              distribution: { npx: { package: "@cognition/devin-acp" } },
            },
            {
              id: "vtcode",
              name: "VTCode",
              version: "0.4.0",
              description: "Quarantined ACP harness",
              distribution: { npx: { package: "vtcode-acp" } },
            },
          ],
        },
        null,
        2,
      ),
      "utf8",
    )
    const quarantinePayload = JSON.stringify({ vtcode: quarantineReason }, null, 2)
    writeFileSync(path.join(hivemindHome, "quarantine.json"), quarantinePayload, "utf8")

    // Spawn real daemon subprocess so DEFAULT_ACP_REGISTRY_DIR resolves cleanly inside isolated fakeHome
    const child = Bun.spawn(
      [process.execPath, "run", path.join(REPO_ROOT, "src/daemon/index.ts"), "--home", hivemindHome, "--port", "0"],
      {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          HOME: fakeHome,
          HIVEMIND_HOME: hivemindHome,
          HIVEMIND_DAEMON_PRINT_READY: "1",
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    activeChildProcs.push(child)

    const reader = child.stdout.getReader()
    const decoder = new TextDecoder()
    let readyBuf = ""
    const readyDeadline = Date.now() + 8000
    while (Date.now() < readyDeadline && !readyBuf.includes("\n")) {
      const chunk = await Promise.race([reader.read(), Bun.sleep(100).then(() => null)])
      if (chunk && !chunk.done && chunk.value) {
        readyBuf += decoder.decode(chunk.value, { stream: true })
      }
    }
    reader.releaseLock()
    const readyLine = readyBuf.trim().split(/\r?\n/)[0] ?? ""
    const readyJson = JSON.parse(readyLine) as { ok: boolean; port: number }
    expect(readyJson.ok).toBe(true)
    expect(readyJson.port).toBeGreaterThan(0)

    const gui = await mountRealGuiWithLiveBridge({ homeDir: hivemindHome, directory: repoDir })
    const setupData = (await gui.liveIpcClient.getSetupReadiness(undefined)) as {
      ok: boolean
      acp_registry: {
        available: boolean
        quarantined_count: number
        entries: Array<{ id: string; isQuarantined?: boolean; quarantine?: { reason?: string } }>
      }
    }
    expect(setupData.ok).toBe(true)
    expect(setupData.acp_registry.available).toBe(true)
    expect(setupData.acp_registry.quarantined_count).toBe(1)
    const vt = setupData.acp_registry.entries.find((e) => e.id === "vtcode")
    expect(vt?.isQuarantined).toBe(true)
    expect(vt?.quarantine?.reason).toBe(quarantineReason)

    // Render real Solid-DOM 3:Setup & Harnesses tab and assert quarantined badge + exact reason render visibly
    const panelRoot = new MiniElement("div")
    const tab = gui.panelDef.list({ open: ["control-center"], session: gui.sessionObj })[0]!
    const disposePanel = gui.solidWeb.render(
      () =>
        gui.panelDef.render({
          tab,
          session: gui.sessionObj,
          screen: gui.screenObj,
        }) as unknown as import("solid-js").JSX.Element,
      panelRoot as unknown as Element,
    )
    activeCleanups.push(disposePanel)

    const setupBtn = queryByTestId(panelRoot, "tab-btn-setup")
    expect(setupBtn).toBeDefined()
    clickElement(gui.doc, setupBtn!)

    await waitFor(() => {
      const card = queryByTestId(panelRoot, "setup-acp-registry-card")
      return Boolean(card && card.textContent.includes("Quarantined Harness"))
    }, 4000)

    const registryText = queryByTestId(panelRoot, "setup-acp-registry-card")!.textContent
    expect(registryText).toContain("1 quarantined")
    expect(registryText).toContain("VTCode")
    expect(registryText).toContain("Quarantined Harness")
    expect(registryText).toContain(quarantineReason)
  })

  test("2. Real daemon -> createDaemonMainBridge -> Solid-DOM gui.tsx: paths_json TOPIC_SWITCH, FTS5 rank > 0, and live dirty-tree receipt invalidation", async () => {
    const hivemindHome = makeTempDir("hm-e2e-main-home-")
    const { repoDir, headSha } = createTempGitRepo("hm-e2e-main-repo-")

    const daemon = await startControlPlaneDaemon({
      homeDir: hivemindHome,
      port: 0,
      pollIntervalMs: 60_000,
      installSignalHandlers: false,
    })
    activeDaemons.push(daemon)

    const gui = await mountRealGuiWithLiveBridge({ homeDir: hivemindHome, directory: repoDir })

    // 2a. Register repo via real Stage A init through createDaemonMainBridge
    const initRes = (await gui.liveIpcClient.runStageAInit({ repoPath: repoDir })) as {
      ok: boolean
      project_id: string
    }
    expect(initRes.ok).toBe(true)
    const projectId = initRes.project_id

    // Verify SQLite commit_batches[].paths_json is a real JSON string containing "src/alpha.ts"
    const initialHub = (await gui.liveIpcClient.getHub({ projectId })) as {
      ok: boolean
      commit_batches: Array<{ paths_json?: unknown }>
    }
    expect(initialHub.ok).toBe(true)
    expect(initialHub.commit_batches.length).toBeGreaterThanOrEqual(1)
    expect(typeof initialHub.commit_batches[0]!.paths_json).toBe("string")
    expect(JSON.parse(initialHub.commit_batches[0]!.paths_json as string)).toContain("src/alpha.ts")

    // Mount real Solid-DOM panel so hubByDirectory[repoDir] hydrates from live getHub
    const panelRoot = new MiniElement("div")
    const tab = gui.panelDef.list({ open: ["control-center"], session: gui.sessionObj })[0]!
    const disposePanel = gui.solidWeb.render(
      () =>
        gui.panelDef.render({
          tab,
          session: gui.sessionObj,
          screen: gui.screenObj,
        }) as unknown as import("solid-js").JSX.Element,
      panelRoot as unknown as Element,
    )
    activeCleanups.push(disposePanel)

    await waitFor(() => {
      const changesCard = queryByTestId(panelRoot, "hub-changes-card")
      return Boolean(changesCard && changesCard.textContent.includes("feat: initial e2e repo"))
    }, 4000)

    // 2b. Real paths_json -> ComposerPill TOPIC_SWITCH: zero false positive on matching path, accurate trigger on unrelated path
    gui.setDraftText("Update src/alpha.ts return constant")
    const matchingView = gui.pillDef.show({ session: gui.sessionObj, screen: gui.screenObj })
    expect(matchingView).toBeUndefined()

    gui.setDraftText("Rewrite infra/billing/ledger.ts migration pipeline")
    const unrelatedView = gui.pillDef.show({ session: gui.sessionObj, screen: gui.screenObj })
    expect(unrelatedView).toBeDefined()
    expect(unrelatedView!.tone).toBe("warning")
    expect(unrelatedView!.label).toContain("infra/billing/ledger.ts")

    const pillMenuRoot = new MiniElement("div")
    const disposePillMenu = gui.solidWeb.render(
      () =>
        gui.pillDef.menu({
          session: gui.sessionObj,
          screen: gui.screenObj,
          close: () => {},
        }) as unknown as import("solid-js").JSX.Element,
      pillMenuRoot as unknown as Element,
    )
    activeCleanups.push(disposePillMenu)
    const menuEl = queryByTestId(pillMenuRoot, "composer-pill-menu")
    expect(menuEl?.getAttribute("data-verdict")).toBe("suggest_split")
    expect(menuEl?.textContent).toContain("0% overlap")

    // 2c. Real FTS5 Search rank > 0 via daemon hivemind_record -> createDaemonMainBridge.queryGraph -> 2:Graph & DB tab
    const recRes = await callDaemonMcp<{ ok: boolean; id: string }>(daemon.baseUrl, daemon.token, "hivemind_record", {
      repo: repoDir,
      kind: "decision",
      payload: {
        summary: "Prefer atomic WAL checkpoint swap during rebuilds",
        target_ref: "src/alpha.ts",
        evidence_ref: headSha,
      },
    })
    expect(recRes.ok).toBe(true)
    expect(recRes.id).toMatch(/^dec_/)

    const graphRes = (await gui.liveIpcClient.queryGraph({
      projectId,
      query: "atomic WAL checkpoint",
      depth: 1,
    })) as {
      ok: boolean
      ftsHits: Array<{ entityId: string; entityKind: string; title: string; body: string; rank: number }>
    }
    expect(graphRes.ok).toBe(true)
    expect(graphRes.ftsHits.length).toBeGreaterThanOrEqual(1)
    const decHit = graphRes.ftsHits.find((h) => h.entityId === recRes.id)
    expect(decHit).toBeDefined()
    expect(decHit!.rank).toBeGreaterThan(0)

    // Verify rendered 2:Graph & DB tab surfaces the FTS hit cleanly
    clickElement(gui.doc, queryByTestId(panelRoot, "tab-btn-graph")!)
    await waitFor(() => Boolean(queryByTestId(panelRoot, "graph-tab-body")), 3000)
    const searchInput = queryAll(panelRoot, (el) => el.tagName === "INPUT")[0]
    expect(searchInput).toBeDefined()
    inputElement(searchInput!, "atomic WAL checkpoint")
    await waitFor(() => panelRoot.textContent.includes("atomic WAL checkpoint"), 3000)

    // Return to 1:Hub tab before verifying receipt lifecycle
    clickElement(gui.doc, queryByTestId(panelRoot, "tab-btn-hub")!)
    await waitFor(() => Boolean(queryByTestId(panelRoot, "hub-receipt-badge")), 3000)

    // 2d. Live Dirty-Tree Receipt Invalidation: passing run -> Verified @ <sha> -> unstaged edit -> Outdated everywhere
    const runRes = (await gui.liveIpcClient.runImpactedTests({
      projectId,
      command: "bun test",
      paths: ["src/alpha.ts", "test/alpha.test.ts"],
    })) as { ok: boolean; receipt: { outcome: string; git_head_sha: string } }
    expect(runRes.ok).toBe(true)
    expect(runRes.receipt.outcome).toBe("pass")

    await waitFor(() => {
      const badge = queryByTestId(panelRoot, "hub-receipt-badge")
      return Boolean(badge && badge.textContent.startsWith("Verified @ "))
    }, 4000)

    // Unstaged edit to tracked src/alpha.ts MUST immediately invalidate receipt across every surface
    writeFileSync(path.join(repoDir, "src", "alpha.ts"), "export const alpha = () => 99\n", "utf8")

    const projectsAfter = (await (
      await fetch(`${daemon.baseUrl}/api/projects`, {
        headers: { Authorization: `Bearer ${daemon.token}` },
      })
    ).json()) as { projects: Array<{ project_id: string; receipt_badge: string }> }
    const projSummary = projectsAfter.projects.find((p) => p.project_id === projectId)
    expect(projSummary?.receipt_badge).toBe("Outdated")

    const hubAfter = (await (
      await fetch(`${daemon.baseUrl}/api/projects/${encodeURIComponent(projectId)}/hub`, {
        headers: { Authorization: `Bearer ${daemon.token}` },
      })
    ).json()) as {
      receipt_badge: string
      latest_receipt: { is_stale: number }
      closeout_gate: { verified: boolean; reason: string }
    }
    expect(hubAfter.receipt_badge).toBe("Outdated")
    expect(hubAfter.latest_receipt.is_stale).toBe(1)
    expect(hubAfter.closeout_gate.verified).toBe(false)

    const orientAfter = await callDaemonMcp<{ ok: boolean; receipt: string }>(
      daemon.baseUrl,
      daemon.token,
      "hivemind_orient",
      { repo: repoDir },
    )
    expect(orientAfter.ok).toBe(true)
    expect(orientAfter.receipt).toBe("Outdated")

    // Trigger panel refresh button and verify rendered Solid-DOM 1:Hub reports "Outdated" without raw enum leakage
    const refreshBtn = queryAll(panelRoot, (el) => el.getAttribute("aria-label") === "Refresh control center")[0]
    expect(refreshBtn).toBeDefined()
    clickElement(gui.doc, refreshBtn!)

    await waitFor(() => {
      const badge = queryByTestId(panelRoot, "hub-receipt-badge")
      return Boolean(badge && badge.textContent === "Outdated")
    }, 4000)

    const hubDomText = queryByTestId(panelRoot, "hub-tab-body")!.textContent
    expect(hubDomText).toContain("Outdated")
    expect(hubDomText).not.toContain("Verified @")
    expect(hubDomText).not.toContain("stale_dirty_tree_digest")
  })

  test("3. Real StalenessVerdict (BEHIND_CLEAN, PARTIAL_DRIFT, SUPERSEDED) with exact newer_commits > 0 across /api/projects/:id/hub and hivemind_orient", async () => {
    const hivemindHome = makeTempDir("hm-e2e-stale-home-")
    const { repoDir, headSha: c1 } = createTempGitRepo("hm-e2e-stale-repo-")

    // Seed Stage A + 3 runs anchored to C1 before landing C2 and C3
    const db = openControlPlaneStore({ homeDir: hivemindHome })
    let projectId = ""
    try {
      const scan = runStageADeterministicScan({ repoRoot: repoDir, db })
      projectId = scan.project.project_id
      const worktreeId = scan.worktrees[0]!.worktree_id
      const baseTs = Date.now() - 10_000

      const makeRun = (id: string, harness: string, offsetMs: number): ExecutionRunRecord => ({
        run_id: id,
        project_id: projectId,
        work_unit_id: null,
        root_run_id: id,
        parent_run_id: null,
        supersedes_run_id: null,
        depth: 0,
        harness,
        driver: harness,
        mode: "interactive",
        role: "executor",
        model_ref: "gemini-4-neon",
        worktree_id: worktreeId,
        title: id,
        status: "idle",
        native_uri: `test://${id}`,
        start_head_sha: c1,
        last_head_sha: c1,
        step_count: 2,
        tok_in: 100,
        tok_cache_read: 0,
        tok_out: 50,
        started_at: baseTs + offsetMs,
        last_active_at: baseTs + offsetMs,
      })

      const makeEpoch = (epochId: string, runId: string, touched: readonly string[]): CompactionEpochRecord => ({
        epoch_id: epochId,
        project_id: projectId,
        run_id: runId,
        seq: 1,
        kind: "checkpoint",
        git_head_sha: c1,
        worktree_tree_sha: c1,
        touched_paths_json: JSON.stringify(touched),
        summary_md: `Anchored at ${c1.slice(0, 7)}`,
        decisions_json: "[]",
        open_blockers_json: "[]",
        raw_source_ref: null,
        created_at: baseTs + 50,
      })

      runImmediate(db, () => {
        upsertExecutionRun(db, makeRun("run_clean_000001", "opencode", 100))
        upsertExecutionRun(db, makeRun("run_drift_000002", "claude-code", 200))
        upsertExecutionRun(db, makeRun("run_old_00000003", "cursor", 300))
        upsertCompactionEpoch(db, makeEpoch("ep_clean_000001", "run_clean_000001", ["src/alpha.ts"]))
        upsertCompactionEpoch(db, makeEpoch("ep_drift_000002", "run_drift_000002", ["src/alpha.ts", "src/beta.ts"]))
      })
    } finally {
      checkpointAndClose(db)
    }

    // Land 2 subsequent commits: C2 modifies src/beta.ts (overlaps run_drift), C3 modifies src/gamma.ts
    writeFileSync(path.join(repoDir, "src", "beta.ts"), "export const beta = () => 77\n", "utf8")
    runGit(repoDir, ["add", "src/beta.ts"])
    runGit(repoDir, ["commit", "-m", "feat: update beta"])

    writeFileSync(path.join(repoDir, "src", "gamma.ts"), "export const gamma = () => 99\n", "utf8")
    runGit(repoDir, ["add", "src/gamma.ts"])
    runGit(repoDir, ["commit", "-m", "feat: update gamma"])

    const daemon = await startControlPlaneDaemon({
      homeDir: hivemindHome,
      port: 0,
      pollIntervalMs: 60_000,
      installSignalHandlers: false,
    })
    activeDaemons.push(daemon)

    // Re-scan commits C2 & C3 via live daemon init
    const reinitRes = await fetch(`${daemon.baseUrl}/api/projects/${encodeURIComponent(projectId)}/init`, {
      method: "POST",
      headers: { Authorization: `Bearer ${daemon.token}`, "content-type": "application/json" },
      body: JSON.stringify({ repo_path: repoDir }),
    })
    expect(reinitRes.status).toBe(200)

    // Create a real superseding run via POST /api/projects/:id/handoff
    const handoffRes = await fetch(`${daemon.baseUrl}/api/projects/${encodeURIComponent(projectId)}/handoff`, {
      method: "POST",
      headers: { Authorization: `Bearer ${daemon.token}`, "content-type": "application/json" },
      body: JSON.stringify({
        source_run_id: "run_old_00000003",
        target_harness_id: "devin",
        create_successor_run: true,
        goal: "Take over after handoff",
      }),
    })
    expect(handoffRes.status).toBe(200)
    const handoffJson = (await handoffRes.json()) as { ok: boolean; successor_run_id: string }
    expect(handoffJson.ok).toBe(true)
    expect(handoffJson.successor_run_id).toMatch(/^run_/)

    // Assert /api/projects/:id/hub verdicts & exact newer_commits === 2
    const hubJson = (await (
      await fetch(`${daemon.baseUrl}/api/projects/${encodeURIComponent(projectId)}/hub`, {
        headers: { Authorization: `Bearer ${daemon.token}` },
      })
    ).json()) as {
      runs: Array<{
        run_id: string
        staleness_verdict: string
        newer_commits: number
        staleness: { verdict: string; newerCommits: number; externalOverlapRatio: number }
      }>
    }
    const byId = new Map(hubJson.runs.map((r) => [r.run_id, r]))

    expect(byId.get("run_clean_000001")?.staleness_verdict).toBe("BEHIND_CLEAN")
    expect(byId.get("run_clean_000001")?.newer_commits).toBe(2)

    expect(byId.get("run_drift_000002")?.staleness_verdict).toBe("PARTIAL_DRIFT")
    expect(byId.get("run_drift_000002")?.newer_commits).toBe(2)
    expect(byId.get("run_drift_000002")?.staleness.externalOverlapRatio).toBeGreaterThan(0)

    expect(byId.get("run_old_00000003")?.staleness_verdict).toBe("SUPERSEDED")
    expect(byId.get("run_old_00000003")?.newer_commits).toBe(2)

    expect(byId.get(handoffJson.successor_run_id)?.staleness_verdict).toBe("VALID")
    expect(byId.get(handoffJson.successor_run_id)?.newer_commits).toBe(0)

    // Assert MCP hivemind_orient exposes the exact same real verdicts
    const orient = await callDaemonMcp<{
      ok: boolean
      recent_runs: Array<{ run_id: string; verdict: string }>
    }>(daemon.baseUrl, daemon.token, "hivemind_orient", { repo: repoDir, max_tokens: 600 })
    expect(orient.ok).toBe(true)
    const orientById = new Map(orient.recent_runs.map((r) => [r.run_id, r.verdict]))
    expect(orientById.get("run_clean_000001")).toBe("BEHIND_CLEAN")
    expect(orientById.get("run_drift_000002")).toBe("PARTIAL_DRIFT")
    expect(orientById.get("run_old_00000003")).toBe("SUPERSEDED")
  })

  test("4. Real macOS launchd minimal-PATH + Antigravity SessionStart hook end-to-end (Git repo and non-Git dir)", async () => {
    const fakeHome = makeTempDir("hm-e2e-launchd-home-")
    const hivemindHome = makeTempDir("hm-e2e-launchd-hm-")
    const { repoDir } = createTempGitRepo("hm-e2e-launchd-repo-")
    const nonGitDir = makeTempDir("hm-e2e-nongit-")

    const setupRes = await runCli(["setup", "--global", "--harnesses", "gemini", "--json"], {
      homeDir: fakeHome,
      hivemindHome,
    })
    expect(setupRes.exitCode).toBe(0)

    const hooksPath = path.join(fakeHome, ".gemini", "config", "hooks.json")
    expect(existsSync(hooksPath)).toBe(true)
    const hooksJson = JSON.parse(readFileSync(hooksPath, "utf8")) as {
      "hivemind-substrate": { SessionStart: Array<{ command: string }> }
    }
    const hookCommand = hooksJson["hivemind-substrate"].SessionStart[0]!.command
    expect(hookCommand).toContain("hook antigravity")

    const minimalEnv = {
      HOME: fakeHome,
      HIVEMIND_HOME: hivemindHome,
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    }
    const nonGitCwd = path.join(fakeHome, ".gemini", "config")

    // Git workspace under minimal launchd PATH & non-Git cwd -> valid injectSteps JSON with <hivemind_orient>
    const gitHookProc = Bun.spawnSync(["/bin/sh", "-c", hookCommand], {
      cwd: nonGitCwd,
      env: minimalEnv,
      stdin: Buffer.from(JSON.stringify({ conversationId: "conv-1", workspacePaths: [repoDir] }), "utf8"),
      stdout: "pipe",
      stderr: "pipe",
    })
    expect(gitHookProc.exitCode).toBe(0)
    const gitOut = JSON.parse(gitHookProc.stdout.toString("utf8")) as {
      injectSteps: Array<{ systemMessage: { systemMessage: string } }>
    }
    expect(Array.isArray(gitOut.injectSteps)).toBe(true)
    expect(gitOut.injectSteps.length).toBe(1)
    const msg = gitOut.injectSteps[0]!.systemMessage.systemMessage
    expect(msg).toContain("<hivemind_orient>")
    expect(msg).toContain("</hivemind_orient>")
    expect(msg).toContain(path.basename(repoDir))

    // Non-Git workspace under minimal launchd PATH -> exit 0 and clean {} JSON
    const nonGitHookProc = Bun.spawnSync(["/bin/sh", "-c", hookCommand], {
      cwd: nonGitCwd,
      env: minimalEnv,
      stdin: Buffer.from(JSON.stringify({ conversationId: "conv-2", workspacePaths: [nonGitDir] }), "utf8"),
      stdout: "pipe",
      stderr: "pipe",
    })
    expect(nonGitHookProc.exitCode).toBe(0)
    expect(JSON.parse(nonGitHookProc.stdout.toString("utf8"))).toEqual({})
  })

  test("5. Real daemon /health p95 < 20 ms across 20 probes & live /events SSE event: resync under TCP backpressure", async () => {
    const hivemindHome = makeTempDir("hm-e2e-perf-home-")
    const { repoDir } = createTempGitRepo("hm-e2e-perf-repo-")

    const daemon = await startControlPlaneDaemon({
      homeDir: hivemindHome,
      port: 0,
      maxSseQueueSize: 2,
      pollIntervalMs: 60_000,
      installSignalHandlers: false,
    })
    activeDaemons.push(daemon)

    // Warm up one probe, then measure 20 consecutive /health probes
    const warmup = await fetch(`${daemon.baseUrl}/health`)
    expect(warmup.status).toBe(200)

    const samplesMs: number[] = []
    for (let i = 0; i < 20; i += 1) {
      const t0 = performance.now()
      const res = await fetch(`${daemon.baseUrl}/health`)
      const body = (await res.json()) as { ok: boolean }
      const elapsed = performance.now() - t0
      expect(res.status).toBe(200)
      expect(body.ok).toBe(true)
      samplesMs.push(elapsed)
    }
    const sorted = [...samplesMs].sort((a, b) => a - b)
    const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]!
    expect(p95).toBeLessThan(20)

    // Register repo + seed one run so live POST /api/projects/:id/handoff publishes real SSE frames
    const initJson = (await (
      await fetch(`${daemon.baseUrl}/api/projects/bootstrap/init`, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemon.token}`, "content-type": "application/json" },
        body: JSON.stringify({ repo_path: repoDir }),
      })
    ).json()) as { project_id: string }

    await fetch(`${daemon.baseUrl}/hooks/claude`, {
      method: "POST",
      headers: { Authorization: `Bearer ${daemon.token}`, "content-type": "application/json" },
      body: JSON.stringify({
        hook_event_name: "PostToolUse",
        session_id: "sse_source_run",
        cwd: repoDir,
        tool_name: "Edit",
        tool_input: { file_path: path.join(repoDir, "src", "alpha.ts") },
      }),
    })
    const hub = (await (
      await fetch(`${daemon.baseUrl}/api/projects/${encodeURIComponent(initJson.project_id)}/hub`, {
        headers: { Authorization: `Bearer ${daemon.token}` },
      })
    ).json()) as { runs: Array<{ run_id: string }> }
    const sourceRunId = hub.runs[0]!.run_id

    // Open real /events SSE TCP stream and pause reads to exert live TCP backpressure
    const sock = net.createConnection({ host: "127.0.0.1", port: daemon.port })
    await new Promise<void>((resolve, reject) => {
      sock.once("connect", () => resolve())
      sock.once("error", reject)
    })
    sock.pause()
    sock.write(
      `GET /events HTTP/1.1\r\nHost: 127.0.0.1:${daemon.port}\r\nAuthorization: Bearer ${daemon.token}\r\nConnection: keep-alive\r\n\r\n`,
    )
    await Bun.sleep(60)

    // Publish overflow events while subscriber is paused so SseBroker drops queued frames and queues event: resync
    const pad = "x".repeat(65_536)
    for (let i = 0; i < 40; i += 1) {
      const hRes = await fetch(`${daemon.baseUrl}/api/projects/${encodeURIComponent(initJson.project_id)}/handoff`, {
        method: "POST",
        headers: { Authorization: `Bearer ${daemon.token}`, "content-type": "application/json" },
        body: JSON.stringify({
          source_run_id: sourceRunId,
          target_harness_id: "devin",
          create_successor_run: true,
          successor_run_id: `run_devin_${i}_${pad}`,
        }),
      })
      expect(hRes.status).toBe(200)
    }

    const chunks: Buffer[] = []
    sock.on("data", (d: Buffer) => chunks.push(d))
    sock.resume()
    await waitFor(() => Buffer.concat(chunks).toString("utf8").includes("event: resync"), 4000)
    sock.destroy()

    const streamText = Buffer.concat(chunks).toString("utf8")
    expect(streamText).toContain("event: resync")
    const resyncMatch = /event: resync\ndata: (\{[^\n]+\})/.exec(streamText)
    expect(resyncMatch).not.toBeNull()
    const resyncPayload = JSON.parse(resyncMatch![1]!) as { reason: string; dropped: number }
    expect(resyncPayload.reason).toBe("queue_overflow")
    expect(resyncPayload.dropped).toBeGreaterThan(0)
  })
})
