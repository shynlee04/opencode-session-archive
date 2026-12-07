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
import { Schema } from "effect"
import net from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import { transformAsync } from "@babel/core"
import babelPresetTypescript from "@babel/preset-typescript"
import babelPresetSolid from "babel-preset-solid"
import type { Cleanup, IpcProvider, IpcSpec, MainContext } from "@opencode/plugin/gui/main"
import { runCli } from "../src/cli/index.ts"
import { estimateTokens, type CompactionEpochRecord, type ExecutionRunRecord } from "../src/core/index.ts"
import { callMcpTool, fetchDaemonApi } from "../src/daemon/client.ts"
import {
  startControlPlaneDaemon,
  enqueueProjectMemoryChunks,
  getOrOpenDaemonVectorDb,
  mineDualMemoryTunnels,
  resolveModelsCacheDir,
  type ControlPlaneDaemonHandle,
} from "../src/daemon/index.ts"
import { runStageADeterministicScan } from "../src/git-intel/index.ts"
import {
  checkpointAndClose,
  markMemoryChunksEmbedded,
  openControlPlaneStore,
  propagateEcosystemStaleness,
  quantizeNormalizedVectorInt8,
  resolveProjectViewDirName,
  runImmediate,
  upsertCompactionEpoch,
  upsertExecutionRun,
  upsertForeignRunLink,
  upsertTaskDispatch,
  upsertTurnAnchor,
  upsertWorkflowLoop,
} from "../src/store/index.ts"
import {
  closeReadOnlyControlPlane,
  evaluateProjectRunsStaleness,
  openReadOnlyControlPlane,
  openReadOnlyVectorPalace,
  searchVectorPalaceExact,
} from "../src/store/readonly.ts"
import { addProject, addSession, addStewardKv, makeDbFile } from "./helpers.ts"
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

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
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
  styleObj: Record<string, string> = {}
  value = ""
  checked = false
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

  get style(): { cssText: string; setProperty: (k: string, v: string) => void; removeProperty: (k: string) => void } {
    const map = this.styleObj
    return {
      get cssText() {
        return Object.entries(map)
          .map(([k, v]) => `${k}: ${v}`)
          .join("; ")
      },
      set cssText(_v: string) {},
      setProperty: (k: string, v: string) => {
        map[k] = v
      },
      removeProperty: (k: string) => {
        delete map[k]
      },
    }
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
      const voidTag = tagName.toLowerCase() === "input" || tagName.toLowerCase() === "br" || tagName.toLowerCase() === "path"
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
  const hasOwnClick = (el.listeners.get("click")?.length ?? 0) > 0 || "$$click" in el
  const target =
    el.tagName !== "BUTTON" && !hasOwnClick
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
      build.onResolve({ filter: /\.css(?:\?inline)?$/ }, (args) => {
        const cleanPath = args.path.replace(/\?inline$/, "")
        return {
          path: path.resolve(path.dirname(args.importer), cleanPath),
          namespace: "css-inline",
        }
      })
      build.onLoad({ filter: /.*/, namespace: "css-inline" }, async (args) => {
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
  getSessionTrajectory(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<Record<string, unknown>>
  getRecentHumanSessions(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<Record<string, unknown>>
  prefetchModels(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<Record<string, unknown>>
  runStageAInit(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<Record<string, unknown>>
  startDaemon(input: undefined, caller: { window: number; signal: AbortSignal }): Promise<Record<string, unknown>>
  getSetupReadiness(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<Record<string, unknown>>
  runImpactedTests(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<Record<string, unknown>>
  stageHandoffPacket(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<Record<string, unknown>>
  reassignWorkstream(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<Record<string, unknown>>
  installSkills(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<Record<string, unknown>>
  wireHarnesses(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<Record<string, unknown>>
  getEcosystemDiagnostics(input: unknown, caller: { window: number; signal: AbortSignal }): Promise<Record<string, unknown>>
}

async function mountRealGuiWithLiveBridge(opts: {
  readonly homeDir: string
  readonly directory: string
  readonly sessionId?: string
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

  let getHubCallCount = 0
  const attachedParts: Array<Record<string, unknown>> = []
  const openedTabs: Array<{ session: { server: string; id: string }; options?: { focus?: boolean } }> = []
  let composerFocusCount = 0

  const liveIpcClient = {
    state: () => bridgeState(),
    on(name: string, fn: (ev: HubUpdatedEvent) => void) {
      if (name === "hubUpdated") hubListeners.add(fn)
      return () => {
        hubListeners.delete(fn)
      }
    },
    getHub: (input: unknown, extra?: { signal?: AbortSignal }) => {
      getHubCallCount += 1
      return impl.getHub(input, callOpts(extra))
    },
    getSessionTrajectory: (input: unknown, extra?: { signal?: AbortSignal }) =>
      impl.getSessionTrajectory(input, callOpts(extra)),
    getRecentHumanSessions: (input: unknown, extra?: { signal?: AbortSignal }) =>
      impl.getRecentHumanSessions(input, callOpts(extra)),
    prefetchModels: (input: unknown, extra?: { signal?: AbortSignal }) => impl.prefetchModels(input, callOpts(extra)),
    runStageAInit: (input: unknown, extra?: { signal?: AbortSignal }) => impl.runStageAInit(input, callOpts(extra)),
    startDaemon: (_input?: unknown, extra?: { signal?: AbortSignal }) => impl.startDaemon(undefined, callOpts(extra)),
    getSetupReadiness: (input: unknown, extra?: { signal?: AbortSignal }) =>
      impl.getSetupReadiness(input, callOpts(extra)),
    runImpactedTests: (input: unknown, extra?: { signal?: AbortSignal }) =>
      impl.runImpactedTests(input, callOpts(extra)),
    stageHandoffPacket: (input: unknown, extra?: { signal?: AbortSignal }) =>
      impl.stageHandoffPacket(input, callOpts(extra)),
    reassignWorkstream: (input: unknown, extra?: { signal?: AbortSignal }) =>
      impl.reassignWorkstream(input, callOpts(extra)),
    installSkills: (input: unknown, extra?: { signal?: AbortSignal }) => impl.installSkills(input, callOpts(extra)),
    wireHarnesses: (input: unknown, extra?: { signal?: AbortSignal }) => impl.wireHarnesses(input, callOpts(extra)),
    getEcosystemDiagnostics: (input: unknown, extra?: { signal?: AbortSignal }) =>
      impl.getEcosystemDiagnostics(input, callOpts(extra)),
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

  const initialSid = opts.sessionId ?? "ses_e2e_1"
  const [activeSid, setActiveSid] = solid.createSignal(initialSid)
  const sessionObj = {
    get key() {
      return `sidecar\n${activeSid()}`
    },
    get id() {
      return activeSid()
    },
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
      attach: (part: Record<string, unknown>) => {
        attachedParts.push(part)
      },
      quotable: () => true,
      focus: () => {
        composerFocusCount += 1
      },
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
    tabs: {
      list: () => [],
      open: (session: { server: string; id: string }, options?: { focus?: boolean }) => openedTabs.push({ session, options }),
      focus: () => {},
      move: () => {},
      close: () => {},
    },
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
    setActiveSid,
    panelDef,
    pillDef,
    attachedParts,
    openedTabs,
    getComposerFocusCount: () => composerFocusCount,
    getHubCallCount: () => getHubCallCount,
    emitHubUpdated: (kind = "receipt") => {
      for (const fn of hubListeners) fn({ projectId: null, kind, ts: Date.now() })
    },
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
    const readyTimeout = Bun.sleep(20_000).then(() => null)
    while (!readyBuf.includes("\n")) {
      const chunk = await Promise.race([reader.read(), readyTimeout])
      if (!chunk || chunk.done) break
      if (chunk.value) {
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
      return Boolean(card && card.textContent.includes("1 Quarantined"))
    }, 4000)

    const acpToggle = queryByTestId(panelRoot, "setup-acp-toggle")
    expect(acpToggle).toBeDefined()
    clickElement(gui.doc, acpToggle!)

    await waitFor(() => {
      const card = queryByTestId(panelRoot, "setup-acp-registry-card")
      return Boolean(card && card.textContent.includes("Quarantined Harness"))
    }, 4000)

    const registryText = queryByTestId(panelRoot, "setup-acp-registry-card")!.textContent
    expect(registryText).toContain("1 Quarantined")
    expect(registryText).toContain("VTCode")
    expect(registryText).toContain("Quarantined Harness")
    expect(registryText).toContain(quarantineReason)
  }, 25_000)

  test("2. Real daemon -> createDaemonMainBridge -> Solid-DOM gui.tsx: paths_json TOPIC_SWITCH, FTS5 rank > 0, and live dirty-tree receipt invalidation", async () => {
    const hivemindHome = makeTempDir("hm-e2e-main-home-")
    const { repoDir, headSha } = createTempGitRepo("hm-e2e-main-repo-")

    const daemon = await startControlPlaneDaemon({
      homeDir: hivemindHome,
      port: 0,
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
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

    // Verify SQLite commit_batch.paths_json is a real JSON string containing "src/alpha.ts"
    const roCommitDb = openReadOnlyControlPlane(path.join(hivemindHome, "control-plane.sqlite"))!
    try {
      const cbRow = roCommitDb
        .query("SELECT paths_json FROM commit_batch WHERE project_id = ? LIMIT 1")
        .get(projectId) as { paths_json?: unknown } | null
      expect(typeof cbRow?.paths_json).toBe("string")
      expect(JSON.parse(cbRow!.paths_json as string)).toContain("src/alpha.ts")
    } finally {
      closeReadOnlyControlPlane(roCommitDb)
    }

    // Seed an active session run bound to ses_e2e_1 with a turn touching src/alpha.ts so 1:Trajectory & ComposerPill hydrate live
    const seedDb = openControlPlaneStore({ homeDir: hivemindHome })
    try {
      const nowSeed = Date.now()
      runImmediate(seedDb, () => {
        upsertExecutionRun(seedDb, {
          run_id: "run_opencode_e2e2",
          project_id: projectId,
          work_unit_id: null,
          root_run_id: "run_opencode_e2e2",
          parent_run_id: null,
          supersedes_run_id: null,
          depth: 0,
          harness: "opencode",
          driver: "opencode",
          mode: "interactive",
          role: "lead",
          model_ref: "google/gemini-4-neon",
          worktree_id: null,
          title: "Refine alpha module",
          status: "running",
          native_uri: "opencode://session/ses_e2e_1",
          start_head_sha: headSha,
          last_head_sha: headSha,
          step_count: 1,
          tok_in: 100,
          tok_cache_read: 0,
          tok_out: 50,
          started_at: nowSeed - 2000,
          last_active_at: nowSeed,
        })
        upsertTurnAnchor(seedDb, {
          turn_id: "turn_e2e2_1",
          project_id: projectId,
          run_id: "run_opencode_e2e2",
          workflow_loop_id: null,
          turn_seq: 1,
          pivot_kind: "initial",
          intent_class: "slice_implementation",
          intent_summary: "Update src/alpha.ts",
          assistant_outcome_summary: "Updated alpha return constant",
          rejected_claims_json: "[]",
          attachment_refs_json: "[]",
          started_at: nowSeed - 2000,
          ended_at: nowSeed - 1000,
          duration_ms: 1000,
        })
        upsertCompactionEpoch(seedDb, {
          epoch_id: "ep_e2e2_1",
          project_id: projectId,
          run_id: "run_opencode_e2e2",
          seq: 1,
          kind: "checkpoint",
          git_head_sha: headSha,
          worktree_tree_sha: headSha,
          touched_paths_json: JSON.stringify(["src/alpha.ts"]),
          summary_md: "Touched src/alpha.ts",
          decisions_json: "[]",
          open_blockers_json: "[]",
          raw_source_ref: null,
          created_at: nowSeed - 1000,
        })
      })
    } finally {
      checkpointAndClose(seedDb)
    }

    const initialHub = (await gui.liveIpcClient.getHub({ projectId })) as { ok: boolean }
    expect(initialHub.ok).toBe(true)

    // Mount real Solid-DOM panel so shared hub + trajectory hydrate live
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
      const header = queryByTestId(panelRoot, "trajectory-header")
      return Boolean(header && header.textContent.includes("Refine alpha module"))
    }, 4000)

    // 2b. Real session touchedFiles -> ComposerPill TOPIC_SWITCH: zero false positive on matching path, accurate trigger on unrelated path
    gui.setDraftText("Update src/alpha.ts return constant")
    const matchingView = gui.pillDef.show({ session: gui.sessionObj, screen: gui.screenObj })
    expect(matchingView).toBeUndefined()

    gui.setDraftText("Rewrite infra/billing/ledger.ts migration pipeline")
    const unrelatedView = gui.pillDef.show({ session: gui.sessionObj, screen: gui.screenObj })
    expect(unrelatedView).toBeDefined()
    expect(unrelatedView!.tone).toBe("warning")
    expect(unrelatedView!.label).toContain("0% overlap")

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

    // 2c. Real FTS5 Search via daemon hivemind_record -> hivemind_search MCP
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

    const searchRes = await callDaemonMcp<{
      ok: boolean
      hits: Array<{ id: string; kind: string; score: number }>
    }>(daemon.baseUrl, daemon.token, "hivemind_search", {
      repo: repoDir,
      query: "atomic WAL checkpoint",
    })
    expect(searchRes.ok).toBe(true)
    const decHit = searchRes.hits.find((h) => h.id === recRes.id)
    expect(decHit).toBeDefined()
    expect(decHit!.score).toBeGreaterThan(0)

    // Verify Rev 2 3-tab GUI (1:Trajectory, 2:Map, 3:Setup — zero 2:Graph & DB or 1:Workstreams) + collapsed diagnostics drawer
    expect(queryByTestId(panelRoot, "tab-btn-graph")).toBeUndefined()
    expect(queryByTestId(panelRoot, "tab-btn-workstreams")).toBeUndefined()
    expect(queryByTestId(panelRoot, "tab-btn-trajectory")).toBeDefined()
    expect(queryByTestId(panelRoot, "tab-btn-map")).toBeDefined()
    clickElement(gui.doc, queryByTestId(panelRoot, "tab-btn-setup")!)
    await waitFor(() => Boolean(queryByTestId(panelRoot, "setup-diagnostics-toggle")), 3000)
    clickElement(gui.doc, queryByTestId(panelRoot, "setup-diagnostics-toggle")!)
    await waitFor(() => Boolean(queryByTestId(panelRoot, "btn-ecosystem-diagnostics")), 3000)

    const diagRes = (await gui.liveIpcClient.getEcosystemDiagnostics({
      projectId,
      strict: true,
    })) as { ok: boolean; healthy: boolean; total_objects: number; summary: string }
    expect(diagRes.total_objects).toBe(25)
    expect(diagRes.summary.length).toBeGreaterThan(0)

    // Return to 1:Trajectory tab before verifying multi-lane receipt lifecycle
    clickElement(gui.doc, queryByTestId(panelRoot, "tab-btn-trajectory")!)
    await waitFor(() => Boolean(queryByTestId(panelRoot, "trajectory-receipt-badge")), 3000)

    // 2d. Live Dirty-Tree Receipt Invalidation: passing run -> Verified @ <sha> -> unstaged edit -> Outdated everywhere
    const runRes = (await gui.liveIpcClient.runImpactedTests({
      projectId,
      command: "bun test",
      paths: ["src/alpha.ts", "test/alpha.test.ts"],
    })) as { ok: boolean; receipt: { outcome: string; git_head_sha: string } }
    expect(runRes.ok).toBe(true)
    expect(runRes.receipt.outcome).toBe("pass")

    await waitFor(() => {
      const badge = queryByTestId(panelRoot, "trajectory-receipt-badge")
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
      receipt_health: { status: string; freshness: string }
      closeout_gate: { verified: boolean; reason: string }
    }
    expect(hubAfter.receipt_health.status).toBe("stale")
    expect(hubAfter.receipt_health.freshness).toBe("stale_by_edit")
    expect(hubAfter.closeout_gate.verified).toBe(false)

    const orientAfter = await callDaemonMcp<{ ok: boolean; receipt: string }>(
      daemon.baseUrl,
      daemon.token,
      "hivemind_orient",
      { repo: repoDir },
    )
    expect(orientAfter.ok).toBe(true)
    expect(orientAfter.receipt).toBe("Outdated")

    // Trigger panel refresh button and verify rendered Solid-DOM 1:Trajectory reports multi-lane "Stale (new edits/commits)" without raw enum leakage
    const refreshBtn = queryAll(panelRoot, (el) => el.getAttribute("aria-label") === "Refresh control center")[0]
    expect(refreshBtn).toBeDefined()
    clickElement(gui.doc, refreshBtn!)

    await waitFor(() => {
      const badge = queryByTestId(panelRoot, "trajectory-receipt-badge")
      return Boolean(badge && badge.textContent === "Stale (new edits/commits)")
    }, 4000)

    const trajDomText = queryByTestId(panelRoot, "trajectory-tab-body")!.textContent
    expect(trajDomText).toContain("Stale (new edits/commits)")
    expect(trajDomText).not.toContain("Verified @")
    expect(trajDomText).not.toContain("stale_dirty_tree_digest")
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
      immediateStartupPoll: false,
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

    // Assert MCP hivemind_orient exposes BEHIND_CLEAN & PARTIAL_DRIFT within its strict 600-token ceiling before adding successor
    const orientBefore = await callDaemonMcp<{
      ok: boolean
      recent_runs: Array<{ run_id: string; verdict: string }>
    }>(daemon.baseUrl, daemon.token, "hivemind_orient", { repo: repoDir, max_tokens: 600 })
    expect(orientBefore.ok).toBe(true)
    const orientBeforeById = new Map(orientBefore.recent_runs.map((r) => [r.run_id, r.verdict]))
    expect(orientBeforeById.get("run_clean_000001")).toBe("BEHIND_CLEAN")
    expect(orientBeforeById.get("run_drift_000002")).toBe("PARTIAL_DRIFT")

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

    // Assert slim /api/projects/:id/hub active_staleness & exact per-run staleness verdicts + newer_commits === 2
    const hubJson = (await (
      await fetch(`${daemon.baseUrl}/api/projects/${encodeURIComponent(projectId)}/hub`, {
        headers: { Authorization: `Bearer ${daemon.token}` },
      })
    ).json()) as {
      ok: boolean
      active_staleness: { verdict: string; newer_commits: number; affected_run_ids: string[] }
    }
    expect(hubJson.ok).toBe(true)
    // All seeded behind runs have status="idle", so active-only staleness reports VALID (0 active commits behind)
    expect(hubJson.active_staleness.verdict).toBe("VALID")

    const roStaleDb = openReadOnlyControlPlane(path.join(hivemindHome, "control-plane.sqlite"))!
    try {
      const projRow = roStaleDb
        .query("SELECT last_head_sha FROM project WHERE project_id = ?")
        .get(projectId) as { last_head_sha: string | null } | null
      const runRows = roStaleDb
        .query("SELECT * FROM execution_run WHERE project_id = ?")
        .all(projectId) as ExecutionRunRecord[]
      const epochRows = roStaleDb
        .query("SELECT * FROM compaction_epoch WHERE project_id = ?")
        .all(projectId) as CompactionEpochRecord[]
      const byId = evaluateProjectRunsStaleness(roStaleDb, {
        projectId,
        currentHeadSha: projRow?.last_head_sha ?? null,
        runs: runRows,
        epochs: epochRows,
      })

      expect(byId.get("run_clean_000001")?.verdict).toBe("BEHIND_CLEAN")
      expect(byId.get("run_clean_000001")?.newerCommits).toBe(2)

      expect(byId.get("run_drift_000002")?.verdict).toBe("PARTIAL_DRIFT")
      expect(byId.get("run_drift_000002")?.newerCommits).toBe(2)
      expect(byId.get("run_drift_000002")?.externalOverlapRatio).toBeGreaterThan(0)

      expect(byId.get("run_old_00000003")?.verdict).toBe("SUPERSEDED")
      expect(byId.get("run_old_00000003")?.newerCommits).toBe(2)

      expect(byId.get(handoffJson.successor_run_id)?.verdict).toBe("VALID")
      expect(byId.get(handoffJson.successor_run_id)?.newerCommits).toBe(0)
    } finally {
      closeReadOnlyControlPlane(roStaleDb)
    }

    // Assert MCP hivemind_orient exposes SUPERSEDED & VALID after handoff within its strict 600-token ceiling
    const orient = await callDaemonMcp<{
      ok: boolean
      recent_runs: Array<{ run_id: string; verdict: string }>
    }>(daemon.baseUrl, daemon.token, "hivemind_orient", { repo: repoDir, max_tokens: 600 })
    expect(orient.ok).toBe(true)
    const orientById = new Map(orient.recent_runs.map((r) => [r.run_id, r.verdict]))
    expect(orientById.get("run_drift_000002")).toBe("PARTIAL_DRIFT")
    expect(orientById.get("run_old_00000003")).toBe("SUPERSEDED")
    expect(orientById.get(handoffJson.successor_run_id)).toBe("VALID")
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
      immediateStartupPoll: false,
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
    let sourceRunId = ""
    const roSseDb = openReadOnlyControlPlane(path.join(hivemindHome, "control-plane.sqlite"))!
    try {
      const row = roSseDb
        .query("SELECT run_id FROM execution_run WHERE project_id = ? LIMIT 1")
        .get(initJson.project_id) as { run_id: string } | null
      sourceRunId = row?.run_id ?? ""
    } finally {
      closeReadOnlyControlPlane(roSseDb)
    }
    expect(sourceRunId).toMatch(/^run_/)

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

  test("6. E43-05 J2: Zero-commit OpenCode debate (3 screenshots, 3 subagent audits, 2 rejections) -> Antigravity Continue with... continuation", async () => {
    const { repoDir, headSha } = createTempGitRepo("hm-e43-j2-repo-")
    const homeDir = makeTempDir("hm-e43-j2-home-")
    const ocDir = makeTempDir("hm-e43-j2-oc-")
    const geminiDir = makeTempDir("hm-e43-j2-agy-")
    mkdirSync(geminiDir, { recursive: true })
    const { db: ocDb, dbPath: ocDbPath } = makeDbFile(ocDir)
    const now = Date.now()

    const shotsDir = path.join(repoDir, ".shots")
    mkdirSync(shotsDir, { recursive: true })
    writeFileSync(path.join(repoDir, ".git", "info", "exclude"), ".shots/\n", "utf8")
    const shotPaths: string[] = []
    for (let i = 1; i <= 3; i += 1) {
      const p = path.join(shotsDir, `debate-shot-${i}.png`)
      writeFileSync(p, Buffer.from(`FAKE_PNG_BYTES_${i}_${"x".repeat(64)}`))
      shotPaths.push(p)
    }

    addProject(ocDb, "oc_j2_proj", repoDir)
    addSession(ocDb, {
      id: "ses_j2_debate",
      project_id: "oc_j2_proj",
      directory: repoDir,
      title: "Architecture debate on src/alpha.ts concurrency & polling",
      time_created: now - 30_000,
      time_updated: now - 5_000,
    })

    // Turn 1: initial debate + 3 screenshots + rejection 1
    ocDb
      .query("INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(
        "msg_j2_u1",
        "ses_j2_debate",
        "user",
        1,
        now - 28_000,
        now - 28_000,
        JSON.stringify({
          metadata: {
            displayText: "Audit src/alpha.ts concurrency model; reject coarse mutex locking across requests",
            agent: "architect",
            attachments: shotPaths.map((p, idx) => ({
              name: `debate-shot-${idx + 1}.png`,
              mime: "image/png",
              path: p,
            })),
          },
          agents: ["architect"],
        }),
      )
    ocDb
      .query("INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(
        "msg_j2_a1",
        "ses_j2_debate",
        "assistant",
        2,
        now - 20_000,
        now - 20_000,
        JSON.stringify({ text: "Ran 3 parallel audits and rejected coarse mutex + 10ms SQLite polling." }),
      )

    // Turn 2: explicit rejection 2
    ocDb
      .query("INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(
        "msg_j2_u2",
        "ses_j2_debate",
        "user",
        3,
        now - 15_000,
        now - 15_000,
        JSON.stringify({
          metadata: {
            displayText: "Reject polling SQLite every 10ms — no use wasting CPU; pivot to event-driven FTS5 & views",
            agent: "architect",
          },
        }),
      )

    // 3 completed subagent audits on Turn 1/2
    const audits = [
      { id: "call_j2_1", role: "planner", title: "Audit src/alpha.ts ownership seams", prompt: "Map module ownership boundaries", out: "Ownership mapped to src/alpha.ts" },
      { id: "call_j2_2", role: "researcher", title: "Compare lock-free WAL read patterns", prompt: "Inspect readonly WAL benchmarks", out: "Verified read-only snapshot safety" },
      { id: "call_j2_3", role: "reviewer", title: "Review screenshot topology & regressions", prompt: "Check debate screenshots against spec", out: "Confirmed 2 rejected paths recorded" },
    ]
    for (const [idx, a] of audits.entries()) {
      ocDb
        .query("INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(
          "msg_j2_a1",
          "ses_j2_debate",
          idx + 1,
          "tool",
          a.id,
          now - 25_000 + idx * 1000,
          now - 21_000 + idx * 1000,
          JSON.stringify({
            name: "task",
            state: {
              status: "completed",
              input: { description: a.title, prompt: a.prompt, subagent_type: a.role },
              output: a.out,
            },
          }),
        )
    }
    ocDb.close()

    const daemon = await startControlPlaneDaemon({
      homeDir,
      port: 0,
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
      opencodeDbPath: ocDbPath,
      geminiDirs: [geminiDir],
      stewardAccountsDir: path.join(homeDir, "no-steward"),
      t3DbPath: path.join(homeDir, "no-t3.sqlite"),
    })
    activeDaemons.push(daemon)

    // Register isolated tmpdir repo explicitly (poller-autoreg skips /private/var/folders/ implicitly)
    const initJ2 = await runCli(["init", "--repo", repoDir, "--home", homeDir, "--json"])
    expect(initJ2.exitCode).toBe(0)

    // First poll: OpenCode zero-commit debate auto-distilled WITHOUT any hivemind_record call!
    const poll1 = await daemon.pollObserversNow()
    expect(poll1.updated).toBe(true)
    expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(headSha)
    expect(runGit(repoDir, ["status", "--porcelain"])).toBe("")

    const projList = await fetchDaemonApi<{ projects: Array<{ project_id: string; canonical_root: string }> }>("/api/projects", { homeDir })
    const matchedProj = projList.projects.find((p) => p.canonical_root === realpathSync(repoDir))!
    expect(matchedProj).toBeDefined()

    const hub1 = await fetchDaemonApi<{
      project: {
        project_id: string
        canonical_root: string
        name: string
        git_remote_fp: string | null
        default_branch: string
        init_stage: "A_deterministic" | "B_enriched"
        last_head_sha: string | null
        updated_at: number
      }
    }>(`/api/projects/${encodeURIComponent(matchedProj.project_id)}/hub`, { homeDir })

    const roJ2Db = openReadOnlyControlPlane(path.join(homeDir, "control-plane.sqlite"))!
    let ws!: { workstream_id: string; slug: string; assignment_state: string }
    let dispatches1: Array<{ dispatch_id: string; deliverable_card_path: string | null }> = []
    try {
      const workstreams = roJ2Db
        .query("SELECT workstream_id, slug, assignment_state FROM workstream WHERE project_id = ?")
        .all(matchedProj.project_id) as Array<{ workstream_id: string; slug: string; assignment_state: string }>
      const loops = roJ2Db
        .query("SELECT workflow_loop_id, workstream_id FROM workflow_loop WHERE project_id = ?")
        .all(matchedProj.project_id) as Array<{ workflow_loop_id: string; workstream_id: string | null }>
      const turnAnchors = roJ2Db
        .query("SELECT turn_id, rejected_claims_json FROM turn_anchor WHERE project_id = ?")
        .all(matchedProj.project_id) as Array<{ turn_id: string; rejected_claims_json: string }>
      dispatches1 = roJ2Db
        .query("SELECT dispatch_id, deliverable_card_path FROM task_dispatch WHERE project_id = ?")
        .all(matchedProj.project_id) as Array<{ dispatch_id: string; deliverable_card_path: string | null }>

      expect(workstreams.length).toBe(1)
      ws = workstreams[0]!
      expect(loops.length).toBeGreaterThanOrEqual(1)
      expect(dispatches1.length).toBe(3)
      const allRejected = turnAnchors.flatMap((t) => JSON.parse(t.rejected_claims_json) as string[])
      expect(allRejected.length).toBeGreaterThanOrEqual(2)
      expect(allRejected.some((r) => r.toLowerCase().includes("coarse mutex"))).toBe(true)
      expect(allRejected.some((r) => r.toLowerCase().includes("polling sqlite every 10ms"))).toBe(true)
    } finally {
      closeReadOnlyControlPlane(roJ2Db)
    }

    const viewDir = path.join(homeDir, "projects", resolveProjectViewDirName(hub1.project))
    const wsCard = path.join(viewDir, "workstreams", `${ws.slug}.md`)
    expect(existsSync(wsCard)).toBe(true)
    expect(estimateTokens(readFileSync(wsCard, "utf8"))).toBeLessThanOrEqual(500)
    for (const d of dispatches1) {
      expect(d.deliverable_card_path).toMatch(/^deliverables\/.+\.md$/)
      const cardPath = path.join(viewDir, d.deliverable_card_path!)
      expect(existsSync(cardPath)).toBe(true)
      expect(estimateTokens(readFileSync(cardPath, "utf8"))).toBeLessThanOrEqual(400)
    }

    // Verify all 3 screenshots rescued into content-addressed SHA-256 attachments/
    const stageRes = await fetchDaemonApi<{
      ok: boolean
      tokens: number
      manifest_path: string
      attachments: Array<{ sha256: string; durablePath: string }>
    }>("/api/handoffs/stage", {
      homeDir,
      method: "POST",
      body: { project_id: hub1.project.project_id, workstream_id: ws.workstream_id, trigger_signal: "STAGE_TRANSITION" },
    })
    expect(stageRes.attachments.length).toBe(3)
    expect(stageRes.tokens).toBeLessThanOrEqual(800)

    // Now fresh Antigravity session arrives continuing the concurrency work on the same repo (still 0 commits!)
    writeFileSync(
      path.join(geminiDir, "transcript.jsonl"),
      JSON.stringify({
        conversation_id: "agy_j2_continue",
        cwd: repoDir,
        title: "Continue with src/alpha.ts concurrency & polling audit",
        updated_at: now + 5_000,
        mode: "interactive",
        model: "gemini-4-neon",
      }) + "\n",
      "utf8",
    )

    const poll2 = await daemon.pollObserversNow()
    expect(poll2.updated).toBe(true)

    const roDb = openReadOnlyControlPlane(path.join(homeDir, "control-plane.sqlite"))!
    try {
      const wsCountRow = roDb
        .query("SELECT COUNT(*) as c FROM workstream WHERE project_id = ?")
        .get(hub1.project.project_id) as { c: number }
      expect(wsCountRow.c).toBe(1) // Continued into SAME workstream!
      const agyRun = roDb
        .query("SELECT workstream_id, assignment_state FROM execution_run WHERE project_id = ? AND harness = 'antigravity' LIMIT 1")
        .get(hub1.project.project_id) as { workstream_id: string | null; assignment_state: string } | null
      expect(agyRun?.workstream_id).toBe(ws.workstream_id)
      expect(agyRun?.assignment_state).toBe("confirmed")
    } finally {
      closeReadOnlyControlPlane(roDb)
    }

    // Fresh Antigravity querying hivemind orient & traverse picks up prior IDs, rejections, deliverables, and jump paths
    const orientCli = await runCli(["orient", "--repo", repoDir, "--home", homeDir, "--json"])
    expect(orientCli.exitCode).toBe(0)
    const orientJson = JSON.parse(orientCli.stdout) as { active_work_units: Array<{ id: string }> }
    expect(orientJson.active_work_units.some((u) => u.id === ws.workstream_id)).toBe(true)

    const travCli = await runCli(["traverse", "--repo", repoDir, "--query", "coarse mutex", "--home", homeDir, "--json"])
    expect(travCli.exitCode).toBe(0)
    expect(travCli.stdout).toContain("coarse mutex")
    expect(runGit(repoDir, ["rev-parse", "HEAD"])).toBe(headSha)
  })

  test("7. E43-05 J3 (Backend): multi-stage audit->implement->verify, mid-burst TDD: red protection, /atomic-git-commit trailers (>= 90%), HandoffBundle & strict Layer 2 Doctor", async () => {
    const { repoDir } = createTempGitRepo("hm-e43-j3-repo-")
    writeFileSync(path.join(repoDir, "AGENTS.md"), "# J3 Agent Guide\n\nPrimary module `src/alpha.ts`.\n", "utf8")
    writeFileSync(path.join(repoDir, "README.md"), "# J3 Spec & Architecture\n\nPrimary module `src/alpha.ts`.\n", "utf8")
    writeFileSync(path.join(repoDir, "src", "alpha.ts"), "export const alpha = () => 43\n", "utf8")
    writeFileSync(
      path.join(repoDir, "test", "alpha.test.ts"),
      'import { expect, test } from "bun:test"\nimport { alpha } from "../src/alpha.ts"\ntest("alpha", () => { expect(alpha()).toBe(43) })\n',
      "utf8",
    )
    runGit(repoDir, ["add", "."])
    runGit(repoDir, ["commit", "-m", "docs(spec): seed living doc and co-change pair"])

    const homeDir = makeTempDir("hm-e43-j3-home-")
    const ocDir = makeTempDir("hm-e43-j3-oc-")
    const geminiDir = makeTempDir("hm-e43-j3-agy-")
    mkdirSync(geminiDir, { recursive: true })
    const { db: ocDb, dbPath: ocDbPath } = makeDbFile(ocDir)
    const now = Date.now()

    const j3ShotsDir = path.join(repoDir, ".shots")
    mkdirSync(j3ShotsDir, { recursive: true })
    writeFileSync(path.join(repoDir, ".git", "info", "exclude"), ".shots/\n", "utf8")
    const screenshotPath = path.join(j3ShotsDir, "j3-verify-screen.png")
    writeFileSync(screenshotPath, Buffer.from("J3_VERIFY_PNG_BYTES"))

    // Seed dirty WIP delta so working_tree_delta has live row during init before commits clear it
    writeFileSync(path.join(repoDir, "src", "wip-temp.ts"), "export const tmpWip = true\n", "utf8")
    const initCli = await runCli(["init", "--repo", repoDir, "--home", homeDir, "--json"])
    expect(initCli.exitCode).toBe(0)
    const initPayload = JSON.parse(initCli.stdout) as { project_id: string }

    addProject(ocDb, "oc_j3_proj", repoDir)
    addSession(ocDb, {
      id: "ses_j3_impl",
      project_id: "oc_j3_proj",
      directory: repoDir,
      title: "Implement parser milestone src/alpha.ts",
      time_created: now - 30_000,
      time_updated: now - 2_000,
    })
    ocDb
      .query("INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(
        "msg_j3_u1",
        "ses_j3_impl",
        "user",
        1,
        now - 25_000,
        now - 25_000,
        JSON.stringify({
          metadata: {
            displayText: "Implement src/alpha.ts parser & verify with bun test",
            agent: "executor",
            attachments: [{ name: "j3-verify-screen.png", mime: "image/png", path: screenshotPath }],
          },
        }),
      )
    ocDb
      .query("INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(
        "msg_j3_u1",
        "ses_j3_impl",
        1,
        "tool",
        "call_j3_1",
        now - 24_000,
        now - 20_000,
        JSON.stringify({
          name: "task",
          state: {
            status: "completed",
            input: { description: "Implement parser", prompt: "Write parser + red/green tests", subagent_type: "executor" },
            output: "Parser tests written",
          },
        }),
      )
    addStewardKv(ocDb, {
      logicalKey: "bindings/ses_j3_impl",
      value: {
        foreignSessionID: "agy_j3_link",
        harness: "antigravity",
        model: "gemini-4-neon",
        observedAt: now - 10_000,
      },
    })
    ocDb.close()

    writeFileSync(
      path.join(geminiDir, "transcript.jsonl"),
      JSON.stringify({
        conversation_id: "agy_j3_link",
        cwd: repoDir,
        title: "Implement parser milestone src/alpha.ts",
        updated_at: now - 8_000,
        mode: "subagent",
        model: "gemini-4-neon",
      }) + "\n",
      "utf8",
    )

    const daemon = await startControlPlaneDaemon({
      homeDir,
      port: 0,
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
      opencodeDbPath: ocDbPath,
      geminiDirs: [geminiDir],
      stewardAccountsDir: path.join(homeDir, "no-steward"),
      t3DbPath: path.join(homeDir, "no-t3.sqlite"),
    })
    activeDaemons.push(daemon)
    await daemon.pollObserversNow()

    let ws!: { workstream_id: string; slug: string }
    let primaryRunId = ""
    const roJ3Init = openReadOnlyControlPlane(path.join(homeDir, "control-plane.sqlite"))!
    try {
      ws = roJ3Init
        .query("SELECT workstream_id, slug FROM workstream WHERE project_id = ? LIMIT 1")
        .get(initPayload.project_id) as { workstream_id: string; slug: string }
      const r = roJ3Init
        .query("SELECT run_id FROM execution_run WHERE project_id = ? LIMIT 1")
        .get(initPayload.project_id) as { run_id: string }
      primaryRunId = r.run_id
    } finally {
      closeReadOnlyControlPlane(roJ3Init)
    }

    // Seed checkpoint + decision + failing->passing receipt chain to populate Layer 2 tables organically
    await callMcpTool("hivemind_record", { repo: repoDir, kind: "checkpoint", run_id: primaryRunId, payload: { summary_md: "Audit stage complete", kind: "checkpoint" } }, { homeDir })
    await callMcpTool("hivemind_record", { repo: repoDir, kind: "decision", run_id: primaryRunId, payload: { summary: "Use deterministic parser state machine", target_ref: "src/alpha.ts" } }, { homeDir })
    await callMcpTool("hivemind_record", { repo: repoDir, kind: "receipt", run_id: primaryRunId, payload: { command: "bun test", exit_code: 1, outcome: "fail", output_excerpt: "TypeError: expected 99", covered_paths: ["src/alpha.ts"] } }, { homeDir })

    // Mid-burst TDD: red commit (MUST NOT split or materialize HandoffBundle!)
    writeFileSync(path.join(repoDir, "test", "alpha.test.ts"), 'import { expect, test } from "bun:test"\nimport { alpha } from "../src/alpha.ts"\ntest("alpha", () => { expect(alpha()).toBe(99) })\n', "utf8")
    runGit(repoDir, ["add", "test/alpha.test.ts"])
    runGit(repoDir, ["commit", "-m", "test(alpha): red regression for 99", "-m", `TDD: red\nTicket: E43-05\nWorkstream: ${ws.slug}`])

    await daemon.pollObserversNow()
    const midSplit = await fetchDaemonApi<{ verdict: string; autoFork: boolean }>(
      `/api/projects/${encodeURIComponent(initPayload.project_id)}/autosplit`,
      {
        homeDir,
        method: "POST",
        body: { stage_boundary: true, mode: "afk", turnIdle: true, atomicCommitCount: 1, hasClosureSignal: true, hasMidBurstTddRed: true, goal: "Mid burst red" },
      },
    )
    expect(midSplit.autoFork).toBe(false)
    const roJ3Mid = openReadOnlyControlPlane(path.join(homeDir, "control-plane.sqlite"))!
    try {
      const hbMid = roJ3Mid
        .query("SELECT COUNT(*) as c FROM handoff_bundle WHERE project_id = ?")
        .get(initPayload.project_id) as { c: number }
      expect(hbMid.c).toBe(0)
    } finally {
      closeReadOnlyControlPlane(roJ3Mid)
    }

    // Multi-commit /atomic-git-commit green wave (18 attributed commits across implement->verify vs 2 setup commits => >= 90% attribution!) + passing receipt + docs(state) closure
    for (let step = 1; step <= 18; step += 1) {
      writeFileSync(path.join(repoDir, "src", "alpha.ts"), `export const alpha = () => ${99 + step}\n`, "utf8")
      runGit(repoDir, ["add", "src/alpha.ts", ...(step === 1 ? ["src/wip-temp.ts"] : [])])
      runGit(repoDir, ["commit", "-m", `feat(alpha): implement slice step ${step}`, "-m", `TDD: green\nTicket: E43-05\nWorkstream: ${ws.slug}`])
    }
    await callMcpTool("hivemind_record", { repo: repoDir, kind: "receipt", run_id: primaryRunId, payload: { command: "bun test", exit_code: 0, outcome: "pass", covered_paths: ["src/alpha.ts"] } }, { homeDir })

    runGit(repoDir, ["commit", "--allow-empty", "-m", "docs(state): verify parser milestone complete", "-m", `Verified-By: bun test\nTicket: E43-05\nWorkstream: ${ws.slug}`])
    await daemon.pollObserversNow()

    const hubClosed = await fetchDaemonApi<{
      project: {
        project_id: string
        canonical_root: string
        name: string
        git_remote_fp: string | null
        default_branch: string
        init_stage: "A_deterministic" | "B_enriched"
        last_head_sha: string | null
        updated_at: number
      }
    }>(`/api/projects/${encodeURIComponent(initPayload.project_id)}/hub`, { homeDir })

    let hb!: { handoff_id: string; trigger_signal: string; manifest_path: string }
    const roJ3Closed = openReadOnlyControlPlane(path.join(homeDir, "control-plane.sqlite"))!
    try {
      const livingArtifacts = roJ3Closed
        .query("SELECT artifact_id, rel_path FROM living_artifact WHERE project_id = ?")
        .all(initPayload.project_id) as Array<{ artifact_id: string; rel_path: string }>
      const commitBatches = roJ3Closed
        .query("SELECT commit_sha, workstream_id, attribution_method FROM commit_batch WHERE project_id = ?")
        .all(initPayload.project_id) as Array<{ commit_sha: string; workstream_id?: string | null; attribution_method?: string }>
      const handoffBundles = roJ3Closed
        .query("SELECT handoff_id, trigger_signal, manifest_path FROM handoff_bundle WHERE project_id = ? ORDER BY created_at DESC")
        .all(initPayload.project_id) as Array<{ handoff_id: string; trigger_signal: string; manifest_path: string }>

      expect(livingArtifacts.length).toBeGreaterThan(0)
      const attributed = commitBatches.filter((c) => c.workstream_id === ws.workstream_id)
      expect(attributed.length / commitBatches.length).toBeGreaterThanOrEqual(0.9)
      expect(handoffBundles.length).toBeGreaterThanOrEqual(1)
      hb = handoffBundles[0]!
      expect(hb.trigger_signal).toBe("COMMIT_STAGE_CLOSED")
    } finally {
      closeReadOnlyControlPlane(roJ3Closed)
    }

    const viewDir = path.join(homeDir, "projects", resolveProjectViewDirName(hubClosed.project))
    const manifestAbs = path.join(viewDir, hb.manifest_path)
    expect(existsSync(manifestAbs)).toBe(true)
    const manifestMd = readFileSync(manifestAbs, "utf8")
    expect(estimateTokens(manifestMd)).toBeLessThanOrEqual(800)
    expect(manifestMd).toContain("j3-verify-screen.png")

    // Staged E4.3 Doctor audit (--ecosystem --strict --stage layer2) MUST exit 0 with 0 runtime violations!
    const doctorOutcome = await runCli(["doctor", "--ecosystem", "--strict", "--stage", "layer2", "--home", homeDir, "--json"])
    const doctorJson = JSON.parse(doctorOutcome.stdout) as { ok: boolean; stage: string; runtime_violations: unknown[] }
    expect(doctorJson.runtime_violations).toEqual([])
    expect(doctorOutcome.exitCode).toBe(0)
    expect(doctorJson.ok).toBe(true)
    expect(doctorJson.stage).toBe("layer2")
  })

  test("8. E44-04 J4 + S13 + S14: 4-skill setup-skills, 0 noise rows, 6-factor PARTIAL_DRIFT/PRECEDENT_INVALIDATED, <10ms Wing recall, S13 offline fallback, subagent <=450 tok warmup, 4-tool MCP & full E4.4 doctor", async () => {
    const homeDir = makeTempDir("hm-e44-j4-home-")
    const fakeUserHome = makeTempDir("hm-e44-j4-user-")
    const repoA = makeTempDir("hm-e44-j4-repo-a-")
    const repoB = makeTempDir("hm-e44-j4-repo-b-")

    const setupRepo = (dir: string, pkgName: string) => {
      runGit(dir, ["init", "-b", "main"])
      runGit(dir, ["config", "user.name", "Hivemind J4"])
      runGit(dir, ["config", "user.email", "j4@example.com"])
      mkdirSync(path.join(dir, "packages/auth/src"), { recursive: true })
      mkdirSync(path.join(dir, "packages/auth/test"), { recursive: true })
      mkdirSync(path.join(dir, ".planning/phases/p1/tickets"), { recursive: true })
      mkdirSync(path.join(dir, ".planning/debug"), { recursive: true })
      mkdirSync(path.join(dir, ".planning/archive"), { recursive: true })
      mkdirSync(path.join(dir, "docs/ways-of-work/plan/e4/auth"), { recursive: true })
      mkdirSync(path.join(dir, "notes"), { recursive: true })
      mkdirSync(path.join(dir, ".audit"), { recursive: true })

      writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: pkgName, workspaces: ["packages/*"] }, null, 2))
      writeFileSync(path.join(dir, "packages/auth/package.json"), JSON.stringify({ name: `@${pkgName}/auth`, scripts: { test: "bun test packages/auth" } }, null, 2))
      writeFileSync(path.join(dir, "packages/auth/src/index.ts"), 'export function verifyJwtToken(tok: string): boolean { return tok.length > 0 }\nexport const AUTH_ENDPOINT = "/api/v1/auth/verify"\n')
      writeFileSync(path.join(dir, "packages/auth/test/index.test.ts"), 'import { verifyJwtToken } from "../src/index.ts"\nconsole.log(verifyJwtToken("ok"))\n')
      writeFileSync(path.join(dir, "AGENTS.md"), `# ${pkgName} Root Rules\n\nFollow verifyJwtToken contracts.\n`)
      writeFileSync(path.join(dir, "GLOSSARY.md"), `# ${pkgName} Glossary\n\n- **TokenLease**: short-lived auth token.\n`)
      writeFileSync(path.join(dir, "packages/auth/AGENTS.md"), "# Auth Module Rules\n\nAll callers use `verifyJwtToken`.\n")
      writeFileSync(path.join(dir, "packages/auth/GLOSSARY.md"), "# Auth Glossary\n\n- **JwtGuard**: stateless auth verification.\n")
      writeFileSync(path.join(dir, ".planning/PROJECT.md"), `# ${pkgName} Project\n`)
      writeFileSync(path.join(dir, ".planning/ROADMAP.md"), "# Roadmap\n\n- E4: Auth & Memory\n")
      writeFileSync(path.join(dir, ".planning/STATE.md"), "# State\n\nActive phase: p1\n")
      writeFileSync(path.join(dir, ".planning/SPEC.md"), "# REQ-AUTH-01: Verify JWT Token Spec\n\nREQ-AUTH-01: verifyJwtToken validates non-empty tokens.\n")
      writeFileSync(path.join(dir, ".planning/phases/p1/p1-SPEC.md"), "# P1 Spec\n\nparent: .planning/SPEC.md\nREQ-AUTH-01\n")
      writeFileSync(path.join(dir, ".planning/phases/p1/p1-VALIDATION.md"), "---\nnyquist_compliant: true\n---\n# Validation\n\nbun test packages/auth\n")
      writeFileSync(path.join(dir, ".planning/phases/p1/p1-VERIFICATION.md"), "---\ncovered_files: [packages/auth/src/index.ts]\ncovered_digest: clean\n---\n# Verification\n")
      writeFileSync(path.join(dir, ".planning/phases/p1/p1-UAT.md"), "# UAT\n\nPending owner check.\n")
      writeFileSync(path.join(dir, ".planning/phases/p1/tickets/P1-01.md"), "---\nid: P1-01\nparent: .planning/phases/p1/p1-SPEC.md\ngithub_issue: 42\nlabels: [ticket, phase:p1, ready-for-agent, loop:debug]\n---\n# P1-01: Harden verifyJwtToken\n")
      writeFileSync(path.join(dir, ".planning/debug/token-leak.md"), "---\nstatus: investigating\nbug_class: auth\n---\n# Token Leak Debug\n\nHypothesis: empty token bypass.\n")
      writeFileSync(path.join(dir, "docs/ways-of-work/plan/e4/epic.md"), "# Epic E4\n")
      writeFileSync(path.join(dir, "docs/ways-of-work/plan/e4/arch.md"), "---\nparent: docs/ways-of-work/plan/e4/epic.md\n---\n# Epic Arch\n")
      writeFileSync(path.join(dir, "docs/ways-of-work/plan/e4/auth/prd.md"), "---\nparent: docs/ways-of-work/plan/e4/epic.md\n---\n# Auth PRD\n")
      writeFileSync(path.join(dir, "docs/ways-of-work/plan/e4/auth/implementation-plan.md"), "---\nparent: docs/ways-of-work/plan/e4/auth/prd.md\n---\n# Auth Implementation Plan\n")
      // Noise files that MUST stay out of living_artifact
      writeFileSync(path.join(dir, "notes/scratch.md"), "# Scratch notes\n")
      writeFileSync(path.join(dir, ".audit/trace-1.md"), "# Audit noise\n")
      writeFileSync(path.join(dir, ".planning/archive/old-spec.md"), "# Archived spec\n")
      writeFileSync(path.join(dir, "session-export-999.md"), "# Session export\n")

      runGit(dir, ["add", "."])
      runGit(dir, ["commit", "-m", "feat(auth): seed J4 multi-level living ecosystem"])
      writeFileSync(path.join(dir, "packages/auth/src/index.ts"), 'export function verifyJwtToken(tok: string): boolean { return tok.trim().length > 0 }\nexport const AUTH_ENDPOINT = "/api/v1/auth/verify"\n')
      writeFileSync(path.join(dir, "packages/auth/test/index.test.ts"), 'import { verifyJwtToken } from "../src/index.ts"\nconsole.log(verifyJwtToken("ok"))\n// cochange commit 2\n')
      runGit(dir, ["add", "packages/auth/src/index.ts", "packages/auth/test/index.test.ts"])
      runGit(dir, ["commit", "-m", "fix(auth): trim token whitespace"])
      writeFileSync(path.join(dir, "packages/auth/src/index.ts"), 'export function verifyJwtToken(tok: string): boolean { return tok.trim().length >= 1 }\nexport const AUTH_ENDPOINT = "/api/v1/auth/verify"\n')
      writeFileSync(path.join(dir, "packages/auth/test/index.test.ts"), 'import { verifyJwtToken } from "../src/index.ts"\nconsole.log(verifyJwtToken("ok"))\n// cochange commit 3\n')
      runGit(dir, ["add", "packages/auth/src/index.ts", "packages/auth/test/index.test.ts"])
      runGit(dir, ["commit", "-m", "fix(auth): enforce non-empty trimmed token"])
    }

    setupRepo(repoA, "j4-alpha")
    setupRepo(repoB, "j4-beta")

    // 1. Atomic 4-skill pack installation + check + Cursor rule check (0 stale hivemind_impact / eager:true)
    const skillsRes = await runCli(["setup-skills", "--project", repoA, "--json"], { hivemindHome: homeDir, homeDir: fakeUserHome })
    expect(skillsRes.exitCode).toBe(0)
    const skillsJson = JSON.parse(skillsRes.stdout) as {
      ok: boolean
      skills_count: number
      installed: boolean
      up_to_date: boolean
      skills: Array<{ name: string; target_path: string }>
    }
    expect(skillsJson.ok).toBe(true)
    expect(skillsJson.skills_count).toBe(4)
    expect(skillsJson.installed).toBe(true)
    expect(skillsJson.up_to_date).toBe(true)
    const expectedSkillNames = [
      "hivemind-workflow-init",
      "hivemind-project-init",
      "hivemind-breakdown-and-spec",
      "hivemind-loop-and-memory",
    ]
    expect(skillsJson.skills.map((s) => s.name)).toEqual(expectedSkillNames)
    for (const sk of skillsJson.skills) {
      expect(existsSync(sk.target_path)).toBe(true)
      const md = readFileSync(sk.target_path, "utf8")
      expect(md).not.toContain("hivemind_impact")
      expect(md).not.toContain("alwaysLoad")
      expect(md).not.toContain("eager: true")
      expect(md).toContain("hivemind_traverse")
      expect(md).toContain("hivemind doctor --strict --json")
    }

    const skillsCheck = await runCli(["setup-skills", "--project", repoA, "--check", "--json"], { hivemindHome: homeDir, homeDir: fakeUserHome })
    expect(skillsCheck.exitCode).toBe(0)
    expect(JSON.parse(skillsCheck.stdout)).toMatchObject({ installed: true, up_to_date: true, skills_count: 4 })

    const cursorSetup = await runCli(["setup", "--project", repoA, "--harnesses", "cursor", "--json"], { homeDir: fakeUserHome })
    expect(cursorSetup.exitCode).toBe(0)
    const cursorRule = readFileSync(path.join(repoA, ".cursor/rules/hivemind.mdc"), "utf8")
    expect(cursorRule).toContain("hivemind_traverse")
    expect(cursorRule).toContain("hivemind_search")
    expect(cursorRule).not.toContain("hivemind_impact")
    // Commit skill/setup files or reset working tree? Keep repoA clean by removing untracked setup files after checking!
    rmSync(path.join(repoA, ".agents"), { recursive: true, force: true })
    rmSync(path.join(repoA, ".cursor"), { recursive: true, force: true })

    // 2. Initialize Repo A + Repo B and seed OpenCode debate + nested loops + multi-harness data
    const ocDir = makeTempDir("hm-e44-j4-oc-")
    const { db: ocDb, dbPath: ocDbPath } = makeDbFile(ocDir)
    const now = Date.now()
    const shotPath = path.join(ocDir, "j4-shot.png")
    writeFileSync(shotPath, Buffer.from("J4_PNG_BYTES"))

    addProject(ocDb, "oc_j4_a", repoA)
    addSession(ocDb, {
      id: "ses_j4_main",
      project_id: "oc_j4_a",
      directory: repoA,
      title: "Harden verifyJwtToken and auth guard",
      time_created: now - 40_000,
      time_updated: now - 5_000,
    })
    ocDb
      .query("INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(
        "msg_j4_u1",
        "ses_j4_main",
        "user",
        1,
        now - 38_000,
        now - 38_000,
        JSON.stringify({
          metadata: {
            displayText: "Audit packages/auth/src/index.ts; reject global wildcard token cache bypass",
            agent: "architect",
            attachments: [{ name: "j4-shot.png", mime: "image/png", path: shotPath }],
          },
          agents: ["architect"],
        }),
      )
    ocDb
      .query("INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(
        "msg_j4_u1",
        "ses_j4_main",
        1,
        "tool",
        "call_j4_1",
        now - 30_000,
        now - 20_000,
        JSON.stringify({
          name: "task",
          state: {
            status: "completed",
            input: {
              description: "Audit packages/auth/src/index.ts token guard",
              prompt: "Check packages/auth/src/index.ts against auth AGENTS.md",
              subagent_type: "researcher",
            },
            output: "Confirmed JwtGuard contract at packages/auth/src/index.ts:1",
          },
        }),
      )
    ocDb.close()

    await runCli(["init", "--repo", repoA, "--home", homeDir, "--json"])
    await runCli(["init", "--repo", repoB, "--home", homeDir, "--json"])

    // Deterministic basis vector for <10ms Wing scan + tunnel_similar
    const basisAuth = new Float32Array(384)
    basisAuth[0] = 0.98
    basisAuth[1] = 0.2

    const daemon = await startControlPlaneDaemon({
      homeDir,
      port: 0,
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
      opencodeDbPath: ocDbPath,
      geminiDirs: [path.join(homeDir, "no-agy")],
      stewardAccountsDir: path.join(homeDir, "no-steward"),
      t3DbPath: path.join(homeDir, "no-t3.sqlite"),
    })
    activeDaemons.push(daemon)

    await daemon.pollObserversNow()

    const projList = await fetchDaemonApi<{ projects: Array<{ project_id: string; canonical_root: string }> }>("/api/projects", { homeDir })
    const projA = projList.projects.find((p) => p.canonical_root === realpathSync(repoA))!
    const projB = projList.projects.find((p) => p.canonical_root === realpathSync(repoB))!
    expect(projA).toBeDefined()
    expect(projB).toBeDefined()

    // Seed dirty delta, checkpoint, decision, fail->pass receipt (LearnedPattern), and stage handoff so ALL 25 objects are live
    writeFileSync(path.join(repoA, "packages/auth/src/wip.ts"), "export const wip = true\n")
    await runCli(["init", "--repo", repoA, "--home", homeDir, "--json"])
    let runAId = ""
    let wsAId = ""
    const roJ4A = openReadOnlyControlPlane(path.join(homeDir, "control-plane.sqlite"))!
    try {
      runAId = (roJ4A.query("SELECT run_id FROM execution_run WHERE project_id = ? LIMIT 1").get(projA.project_id) as { run_id: string }).run_id
      wsAId = (roJ4A.query("SELECT workstream_id FROM workstream WHERE project_id = ? LIMIT 1").get(projA.project_id) as { workstream_id: string }).workstream_id
    } finally {
      closeReadOnlyControlPlane(roJ4A)
    }

    await callMcpTool("hivemind_record", { repo: repoA, kind: "workflow_init", payload: { workflow_contract_tier: "1_standardized" } }, { homeDir })
    await callMcpTool("hivemind_record", { repo: repoA, kind: "checkpoint", run_id: runAId, payload: { summary_md: "J4 checkpoint" } }, { homeDir })
    await callMcpTool("hivemind_record", { repo: repoA, kind: "decision", run_id: runAId, payload: { summary: "Keep JwtGuard pure in packages/auth", target_ref: "packages/auth/src/index.ts" } }, { homeDir })
    await callMcpTool("hivemind_record", { repo: repoA, kind: "receipt", run_id: runAId, payload: { command: "bun test packages/auth", exit_code: 1, outcome: "fail", output_excerpt: "AuthError: empty token", covered_paths: ["packages/auth/src/index.ts"] } }, { homeDir })
    writeFileSync(path.join(repoA, "packages/auth/src/index.ts"), 'export function verifyJwtToken(tok: string): boolean { return tok.trim().length > 1 }\nexport const AUTH_ENDPOINT = "/api/v1/auth/verify"\n')
    await callMcpTool("hivemind_record", { repo: repoA, kind: "receipt", run_id: runAId, payload: { command: "bun test packages/auth", exit_code: 0, outcome: "pass", covered_paths: ["packages/auth/src/index.ts"] } }, { homeDir })
    await fetchDaemonApi("/api/handoffs/stage", {
      homeDir,
      method: "POST",
      body: { project_id: projA.project_id, workstream_id: wsAId, trigger_signal: "STAGE_TRANSITION" },
    })

    // Seed foreign_run_link + precedent loop failure + PARTIAL_DRIFT / PRECEDENT_INVALIDATED + dual Tunnels
    const cpDb = openControlPlaneStore({ homeDir })
    const vecDb = getOrOpenDaemonVectorDb(cpDb, homeDir)
    try {
      const modAuth = cpDb
        .query("SELECT module_id FROM module_node WHERE project_id = ? AND root_path = 'packages/auth'")
        .get(projA.project_id) as { module_id: string }
      const ticketArt = cpDb
        .query("SELECT artifact_id FROM living_artifact WHERE project_id = ? AND rel_path = '.planning/phases/p1/tickets/P1-01.md'")
        .get(projA.project_id) as { artifact_id: string }

      runImmediate(cpDb, () => {
        upsertExecutionRun(cpDb, {
          run_id: "run_j4_foreign_1",
          project_id: projA.project_id,
          work_unit_id: wsAId,
          root_run_id: runAId,
          parent_run_id: runAId,
          supersedes_run_id: null,
          depth: 1,
          harness: "antigravity",
          driver: "steward",
          mode: "subagent",
          role: "researcher",
          model_ref: "gemini-4-neon",
          worktree_id: null,
          title: "Steward foreign sub-run",
          status: "completed",
          native_uri: "antigravity://conversation/j4_foreign_1",
          start_head_sha: runGit(repoA, ["rev-parse", "HEAD"]),
          last_head_sha: runGit(repoA, ["rev-parse", "HEAD"]),
          step_count: 2,
          tok_in: 100,
          tok_cache_read: 0,
          tok_out: 50,
          started_at: now - 10_000,
          last_active_at: now - 5_000,
        })
        upsertForeignRunLink(cpDb, {
          host_run_id: runAId,
          foreign_run_id: "run_j4_foreign_1",
          project_id: projA.project_id,
          harness: "antigravity",
          link_kind: "steward_kv",
          foreign_harness: "antigravity",
          bridge_kind: "steward_binding",
          observed_at: now,
          linked_at: now,
          last_verified_at: now,
        })

        upsertWorkflowLoop(cpDb, {
          workflow_loop_id: "loop_j4_precedent_fail",
          project_id: projA.project_id,
          workstream_id: wsAId,
          parent_loop_id: null,
          root_loop_id: "loop_j4_precedent_fail",
          preceding_loop_id: null,
          depth: 0,
          iteration_seq: 1,
          loop_kind: "debug",
          orchestration_pattern: "interactive",
          intent_class: "deep_debug",
          stage: "verify",
          primary_run_id: runAId,
          primary_actor_role: "executor",
          preflight_gate_status: "passed",
          preflight_evidence_json: "{}",
          exit_gate_status: "failed",
          next_recommended_loop_kind: "implement",
          next_continuation_target: null,
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          started_at: now - 10_000,
          ended_at: now - 5_000,
          duration_ms: 5_000,
          updated_at: now - 5_000,
        })
        upsertWorkflowLoop(cpDb, {
          workflow_loop_id: "loop_j4_downstream",
          project_id: projA.project_id,
          workstream_id: wsAId,
          parent_loop_id: null,
          root_loop_id: "loop_j4_downstream",
          preceding_loop_id: "loop_j4_precedent_fail",
          depth: 0,
          iteration_seq: 2,
          loop_kind: "implement",
          orchestration_pattern: "subagent",
          intent_class: "slice_implementation",
          stage: "implement",
          primary_run_id: runAId,
          primary_actor_role: "executor",
          preflight_gate_status: "passed",
          preflight_evidence_json: "{}",
          exit_gate_status: "open",
          next_recommended_loop_kind: "verify",
          next_continuation_target: null,
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          started_at: now - 4_000,
          ended_at: null,
          duration_ms: 0,
          updated_at: now - 4_000,
        })

        // Upstream module contract / semantic hash drifted -> triggers PARTIAL_DRIFT on ticket & PRECEDENT_INVALIDATED on loop
        cpDb.query("UPDATE living_artifact SET owning_module_id = ?, updated_at = ? WHERE artifact_id = ?").run(modAuth.module_id, now, ticketArt.artifact_id)
        const staleRes = propagateEcosystemStaleness(cpDb, {
          projectId: projA.project_id,
          currentHeadSha: runGit(repoA, ["rev-parse", "HEAD"]),
          liveSemanticHashes: { [ticketArt.artifact_id]: "drifted_hash_v2" },
          respectRejectPivots: true,
          persist: true,
        })
        expect(staleRes.loops.get("loop_j4_downstream")?.verdict).toBe("PRECEDENT_INVALIDATED")
        expect(staleRes.artifacts.get(ticketArt.artifact_id)?.verdict).toBe("PARTIAL_DRIFT")
      })

      // Verify 0 noise rows in living_artifact and classification_tag populated
      const noiseRows = cpDb
        .query("SELECT rel_path FROM living_artifact WHERE project_id = ? AND (rel_path LIKE 'notes/%' OR rel_path LIKE '.audit/%' OR rel_path LIKE '.planning/archive/%' OR rel_path LIKE 'session-%')")
        .all(projA.project_id)
      expect(noiseRows).toEqual([])
      const tagRows = cpDb
        .query("SELECT tag_namespace, tag_value FROM classification_tag WHERE project_id = ?")
        .all(projA.project_id) as Array<{ tag_namespace: string; tag_value: string }>
      expect(tagRows.some((t) => t.tag_namespace === "triage_role" && t.tag_value === "ready-for-agent")).toBe(true)

      enqueueProjectMemoryChunks(cpDb, vecDb, projA.project_id)
      enqueueProjectMemoryChunks(cpDb, vecDb, projB.project_id)
      const qVec = quantizeNormalizedVectorInt8(basisAuth)
      const allVecChunks = vecDb.query("SELECT chunk_id, content_fingerprint FROM memory_chunk").all() as Array<{ chunk_id: string; content_fingerprint: string }>
      expect(allVecChunks.length).toBeGreaterThan(0)
      markMemoryChunksEmbedded(
        vecDb,
        allVecChunks.map((c) => ({
          chunkId: c.chunk_id,
          contentFingerprint: c.content_fingerprint,
          vec: qVec.bytes,
          scale: qVec.scale,
          embedModel: "test:deterministic-minilm",
          embedStatus: "ready" as const,
          embeddedAt: now,
          embedDurationMs: 1,
        })),
      )

      const tunnelsRes = mineDualMemoryTunnels(cpDb, vecDb)
      expect(tunnelsRes.totalTunnels).toBeGreaterThan(0)
      expect(tunnelsRes.structuralEdges).toBeGreaterThan(0)
      expect(tunnelsRes.semanticEdges).toBeGreaterThan(0)
    } finally {
      checkpointAndClose(cpDb)
    }

    // 3. < 10 ms Wing vector recall benchmark (read-only vectors.sqlite)
    const roVec = openReadOnlyVectorPalace(path.join(homeDir, "vectors.sqlite"))!
    try {
      const t0 = performance.now()
      const wingHits = searchVectorPalaceExact(roVec, basisAuth, { wingProjectId: projA.project_id, limit: 10 })
      const elapsedMs = performance.now() - t0
      expect(wingHits.length).toBeGreaterThan(0)
      expect(elapsedMs).toBeLessThan(10)
    } finally {
      closeReadOnlyControlPlane(roVec)
    }

    // 4. Subagent <= 450 tok & Main <= 500 tok warm-up via CLI & MCP
    const subWarmup = await runCli(
      [
        "warmup",
        "--repo",
        repoA,
        "--mode",
        "subagent",
        "--role",
        "executor",
        "--paths",
        "packages/auth/src/index.ts",
        "--hint",
        "jwt token guard",
        "--home",
        homeDir,
        "--json",
      ],
    )
    expect(subWarmup.exitCode).toBe(0)
    expect(estimateTokens(subWarmup.stdout)).toBeLessThanOrEqual(450)
    const subJson = JSON.parse(subWarmup.stdout) as {
      ok: boolean
      mode: string
      summary_markdown: string
      contracts: Array<{ testCommands: string[]; constraintDocs: string[] }>
      pitfalls: string[]
      rejected_claims: string[]
      overlapping_deliverables: Array<{ dispatchId: string }>
    }
    expect(subJson.ok).toBe(true)
    expect(subJson.mode).toBe("subagent")
    expect(estimateTokens(subWarmup.stdout)).toBeLessThanOrEqual(450)
    expect(estimateTokens(subJson.summary_markdown)).toBeLessThanOrEqual(450)

    const mainWarmup = await runCli(["warmup", "--repo", repoA, "--mode", "main", "--home", homeDir, "--json"])
    expect(mainWarmup.exitCode).toBe(0)
    expect(estimateTokens(mainWarmup.stdout)).toBeLessThanOrEqual(500)

    // 5. hivemind search (hybrid + S13 offline fallback), hivemind impact CLI shorthand (routes via hivemind_traverse), hivemind models prefetch
    const liveSearch = await runCli(["search", "wildcard token cache bypass", "--repo", repoA, "--home", homeDir, "--json"])
    expect(liveSearch.exitCode).toBe(0)
    const liveSearchJson = JSON.parse(liveSearch.stdout) as { ok: boolean; mode: string; total_hits: number; hits: Array<{ id: string }> }
    expect(liveSearchJson.ok).toBe(true)
    expect(liveSearchJson.total_hits).toBeGreaterThan(0)

    const impactCli = await runCli(["impact", "--repo", repoA, "--paths", "packages/auth/src/index.ts", "--home", homeDir, "--json"])
    expect(impactCli.exitCode).toBe(0)
    expect(estimateTokens(impactCli.stdout)).toBeLessThanOrEqual(800)
    const impactJson = JSON.parse(impactCli.stdout) as { ok: boolean; mode?: string; affected_modules: Array<{ name: string }> }
    expect(impactJson.ok).toBe(true)
    expect(impactJson.mode).toBe("impact")
    expect(impactJson.affected_modules.length).toBeGreaterThanOrEqual(1)

    // S14: mcp-stdio strictly serves 4 tools and rejects stale hivemind_impact
    const stdioOut = await runCli(["mcp-stdio", "--hivemind-home", homeDir], {
      stdinText: [
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
        JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
        JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "hivemind_traverse", arguments: { repo: repoA, mode: "tunnels" } } }),
        JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "hivemind_impact", arguments: { repo: repoA, paths: ["packages/auth/src/index.ts"] } } }),
      ].join("\n"),
    })
    expect(stdioOut.exitCode).toBe(0)
    const rpcLines = stdioOut.stdout.trim().split(/\r?\n/).map((l) => JSON.parse(l) as { id: number; result?: { tools?: Array<{ name: string }>; structuredContent?: { edges?: unknown[] } }; error?: { code: number; message: string } })
    expect(rpcLines[1]!.result!.tools!.map((t) => t.name)).toEqual([
      "hivemind_orient",
      "hivemind_search",
      "hivemind_traverse",
      "hivemind_record",
    ])
    expect((rpcLines[2]!.result!.structuredContent?.edges?.length ?? 0)).toBeGreaterThan(0)
    expect(rpcLines[3]!.error?.code).toBe(-32602)

    // Full E4.4 doctor --ecosystem --strict (default stage = "full": 25 objects, 0 violations, 0 warnings, live tunnels)
    const fullDoctor = await runCli(["doctor", "--ecosystem", "--strict", "--home", homeDir, "--json"])
    const fullDocJson = JSON.parse(fullDoctor.stdout) as {
      ok: boolean
      stage: string
      checked_objects: number
      tunnel_count: number
      registry_violations: unknown[]
      runtime_violations: unknown[]
      warnings: unknown[]
    }
    expect(fullDocJson.registry_violations).toEqual([])
    expect(fullDocJson.runtime_violations).toEqual([])
    expect(fullDocJson.warnings).toEqual([])
    expect(fullDoctor.exitCode).toBe(0)
    expect(fullDocJson.ok).toBe(true)
    expect(fullDocJson.stage).toBe("full")
    expect(fullDocJson.checked_objects).toBe(25)
    expect(fullDocJson.tunnel_count).toBeGreaterThan(0)

    // Stop daemon and test S13 offline search + offline subagent <=450 tok warmup + offline models prefetch/cached check
    await daemon.stop()
    activeDaemons.pop()

    const prevEmb = process.env.HIVEMIND_EMBEDDER
    const prevOffline = process.env.HIVEMIND_OFFLINE
    process.env.HIVEMIND_EMBEDDER = "none"
    process.env.HIVEMIND_OFFLINE = "1"
    try {
      const offlineSubWarmup = await runCli([
        "warmup",
        "--repo",
        repoA,
        "--mode",
        "subagent",
        "--role",
        "executor",
        "--paths",
        "packages/auth/src/index.ts",
        "--hint",
        "jwt token guard",
        "--home",
        homeDir,
      ])
      expect(offlineSubWarmup.exitCode).toBe(0)
      expect(estimateTokens(offlineSubWarmup.stdout)).toBeLessThanOrEqual(450)
      expect(offlineSubWarmup.stdout).toContain("bun test packages/auth")
      expect(offlineSubWarmup.stdout).toContain("packages/auth/AGENTS.md")
      expect(offlineSubWarmup.stdout.toLowerCase()).toContain("wildcard")
      expect(offlineSubWarmup.stdout).toContain("deliverables/")

      const offlineSearch = await runCli(["search", "wildcard token cache bypass", "--repo", repoA, "--home", homeDir, "--json"])
      expect(offlineSearch.exitCode).toBe(0)
      const offJson = JSON.parse(offlineSearch.stdout) as { ok: boolean; mode: string; total_hits: number }
      expect(offJson.ok).toBe(true)
      expect(offJson.mode).toBe("tier2_offline_fallback")
      expect(offJson.total_hits).toBeGreaterThan(0)

      const offlinePrefetch = await runCli(["models", "prefetch", "--home", homeDir, "--json"])
      expect(offlinePrefetch.exitCode).toBe(1)
      const offPrefetchJson = JSON.parse(offlinePrefetch.stdout) as { ok: boolean; cached: boolean; error?: string }
      expect(offPrefetchJson.ok).toBe(false)
      expect(offPrefetchJson.cached).toBe(false)
      expect(offPrefetchJson.error).toContain("Offline")

      const modelsDir = resolveModelsCacheDir(homeDir)
      mkdirSync(modelsDir, { recursive: true })
      writeFileSync(path.join(modelsDir, "model_quantized.onnx"), "FAKE_ONNX")
      writeFileSync(path.join(modelsDir, "tokenizer.json"), "{}")
      const cachedPrefetch = await runCli(["models", "prefetch", "--home", homeDir, "--json"])
      expect(cachedPrefetch.exitCode).toBe(0)
      expect(JSON.parse(cachedPrefetch.stdout)).toMatchObject({ ok: true, cached: true })

      const modelsStatus = await runCli(["models", "status", "--home", homeDir, "--json"])
      expect(modelsStatus.exitCode).toBe(0)
      expect(JSON.parse(modelsStatus.stdout)).toMatchObject({ ok: true, action: "status", cached: true })

      const scopedSearch = await runCli([
        "search",
        "wildcard token cache bypass",
        "--wing",
        projA.project_id,
        "--hall",
        "turns_intents",
        "--history",
        "--limit",
        "3",
        "--max-tokens",
        "400",
        "--home",
        homeDir,
        "--json",
      ])
      expect(scopedSearch.exitCode).toBe(0)
      const scopedJson = JSON.parse(scopedSearch.stdout) as { ok: boolean; include_history: boolean; hits: Array<{ hall: string }> }
      expect(scopedJson.ok).toBe(true)
      expect(scopedJson.include_history).toBe(true)
      expect(scopedJson.hits.every((h) => h.hall === "turns_intents")).toBe(true)

      const badHall = await runCli(["search", "auth", "--hall", "unknown_hall", "--home", homeDir, "--json"])
      expect(badHall.exitCode).toBe(1)
      const badMode = await runCli(["warmup", "--repo", repoA, "--mode", "invalid_mode", "--home", homeDir, "--json"])
      expect(badMode.exitCode).toBe(1)
    } finally {
      if (prevEmb === undefined) delete process.env.HIVEMIND_EMBEDDER
      else process.env.HIVEMIND_EMBEDDER = prevEmb
      if (prevOffline === undefined) delete process.env.HIVEMIND_OFFLINE
      else process.env.HIVEMIND_OFFLINE = prevOffline
    }
  }, 20_000)

  test("9. E46-05 J5 + S15..S20 (Unmocked): session-bound 1:Trajectory + Steward bridge, 2:Map canvas + inspector, Click-to-@ Mention, blank-session picker, 3:Setup Prefetch Models, and <=1 /hub per SSE tick", async () => {
    const hivemindHome = makeTempDir("hm-e46-j5-home-")
    const { repoDir, headSha } = createTempGitRepo("hm-e46-j5-repo-")

    // Seed offline cached model files so live POST /api/models/prefetch via [Prefetch Models] succeeds offline deterministically
    const modelsDir = resolveModelsCacheDir(hivemindHome)
    mkdirSync(modelsDir, { recursive: true })
    writeFileSync(path.join(modelsDir, "model_quantized.onnx"), "FAKE_ONNX_J5")
    writeFileSync(path.join(modelsDir, "tokenizer.json"), "{}")

    const db = openControlPlaneStore({ homeDir: hivemindHome })
    let projectId = ""
    const now = Date.now()
    try {
      const scan = runStageADeterministicScan({ repoRoot: repoDir, db })
      projectId = scan.project.project_id
      runImmediate(db, () => {
        // Active OpenCode host run + Steward-bridged Antigravity foreign run
        upsertExecutionRun(db, {
          run_id: "run_j5_host",
          project_id: projectId,
          work_unit_id: null,
          root_run_id: "run_j5_host",
          parent_run_id: null,
          supersedes_run_id: null,
          depth: 0,
          harness: "opencode",
          driver: "opencode",
          mode: "interactive",
          role: "lead",
          model_ref: "google/gemini-4-neon",
          worktree_id: null,
          title: "Build Session Trajectory Canvas",
          status: "running",
          native_uri: "opencode://session/ses_j5_live",
          start_head_sha: headSha,
          last_head_sha: headSha,
          step_count: 2,
          tok_in: 800,
          tok_cache_read: 0,
          tok_out: 300,
          started_at: now - 30_000,
          last_active_at: now,
        })
        upsertExecutionRun(db, {
          run_id: "run_j5_foreign_ag",
          project_id: projectId,
          work_unit_id: null,
          root_run_id: "run_j5_host",
          parent_run_id: null,
          supersedes_run_id: null,
          depth: 0,
          harness: "antigravity",
          driver: "steward",
          mode: "interactive",
          role: "executor",
          model_ref: "gemini-4-neon",
          worktree_id: null,
          title: "Build Session Trajectory Canvas",
          status: "running",
          native_uri: "antigravity://conversation/j5_ag_1",
          start_head_sha: headSha,
          last_head_sha: headSha,
          step_count: 2,
          tok_in: 400,
          tok_cache_read: 0,
          tok_out: 200,
          started_at: now - 28_000,
          last_active_at: now,
        })
        upsertForeignRunLink(db, {
          host_run_id: "run_j5_host",
          foreign_run_id: "run_j5_foreign_ag",
          project_id: projectId,
          harness: "antigravity",
          link_kind: "steward_kv",
          foreign_harness: "antigravity",
          bridge_kind: "steward_binding",
          observed_at: now,
          linked_at: now,
          last_verified_at: now,
        })
        upsertWorkflowLoop(db, {
          workflow_loop_id: "loop_j5_tdd",
          parent_loop_id: null,
          root_loop_id: "loop_j5_tdd",
          preceding_loop_id: null,
          depth: 0,
          iteration_seq: 1,
          project_id: projectId,
          workstream_id: null,
          primary_run_id: "run_j5_host",
          loop_kind: "tdd",
          orchestration_pattern: "interactive",
          intent_class: "slice_implementation",
          stage: "implement",
          primary_actor_role: "executor",
          preflight_gate_status: "passed",
          preflight_evidence_json: "{}",
          exit_gate_status: "passed",
          next_recommended_loop_kind: null,
          next_continuation_target: null,
          staleness_verdict: "VALID",
          conflict_state: "NONE",
          started_at: now - 25_000,
          ended_at: now - 5_000,
          duration_ms: 20_000,
          updated_at: now - 5_000,
        })
        upsertTurnAnchor(db, {
          turn_id: "turn_j5_1",
          project_id: projectId,
          run_id: "run_j5_host",
          workflow_loop_id: "loop_j5_tdd",
          turn_seq: 1,
          pivot_kind: "initial",
          intent_class: "slice_implementation",
          intent_summary: "Build 1:Trajectory\nAdd 2:Map canvas\nWire Click-to-Mention for src/alpha.ts",
          assistant_outcome_summary: "Implemented TrajectoryTab and CanvasTab\nVerified raw multi-line mention notes",
          rejected_claims_json: "[]",
          attachment_refs_json: "[]",
          started_at: now - 25_000,
          ended_at: now - 5_000,
          duration_ms: 20_000,
        })
        upsertTaskDispatch(db, {
          dispatch_id: "disp_j5_sub1",
          project_id: projectId,
          parent_run_id: "run_j5_host",
          turn_seq: 1,
          child_run_id: null,
          workflow_loop_id: "loop_j5_tdd",
          role: "reviewer",
          model_ref: "claude-sonnet-4-5",
          task_title: "Audit Click-to-Mention contract",
          task_prompt_anchor: "Check raw multi-line subject preservation",
          scope_paths_json: JSON.stringify(["src/alpha.ts"]),
          reported_outcome: "completed",
          verified_outcome: "completed",
          commit_shas_json: JSON.stringify([headSha]),
          deliverable_card_path: null,
          started_at: now - 20_000,
          ended_at: now - 10_000,
          duration_ms: 10_000,
        })
        // Related cross-harness run touching the same file (src/alpha.ts)
        upsertExecutionRun(db, {
          run_id: "run_j5_devin_rel",
          project_id: projectId,
          work_unit_id: null,
          root_run_id: "run_j5_devin_rel",
          parent_run_id: null,
          supersedes_run_id: null,
          depth: 0,
          harness: "devin",
          driver: "devin",
          mode: "interactive",
          role: "executor",
          model_ref: "devin-2",
          worktree_id: null,
          title: "Harden alpha module types",
          status: "completed",
          native_uri: "opencode://session/ses_j5_rel_oc",
          start_head_sha: headSha,
          last_head_sha: headSha,
          step_count: 1,
          tok_in: 200,
          tok_cache_read: 0,
          tok_out: 100,
          started_at: now - 120_000,
          last_active_at: now - 90_000,
        })
        upsertTurnAnchor(db, {
          turn_id: "turn_j5_rel_1",
          project_id: projectId,
          run_id: "run_j5_devin_rel",
          workflow_loop_id: null,
          turn_seq: 1,
          pivot_kind: "initial",
          intent_class: "refactor",
          intent_summary: "Harden src/alpha.ts types",
          assistant_outcome_summary: "Tightened exported signature",
          rejected_claims_json: "[]",
          attachment_refs_json: "[]",
          started_at: now - 120_000,
          ended_at: now - 90_000,
          duration_ms: 30_000,
        })
        upsertCompactionEpoch(db, {
          epoch_id: "ep_j5_host",
          project_id: projectId,
          run_id: "run_j5_host",
          seq: 1,
          kind: "checkpoint",
          git_head_sha: headSha,
          worktree_tree_sha: headSha,
          touched_paths_json: JSON.stringify(["src/alpha.ts"]),
          summary_md: "Host edited src/alpha.ts",
          decisions_json: "[]",
          open_blockers_json: "[]",
          raw_source_ref: null,
          created_at: now - 10_000,
        })
        upsertCompactionEpoch(db, {
          epoch_id: "ep_j5_rel",
          project_id: projectId,
          run_id: "run_j5_devin_rel",
          seq: 1,
          kind: "checkpoint",
          git_head_sha: headSha,
          worktree_tree_sha: headSha,
          touched_paths_json: JSON.stringify(["src/alpha.ts"]),
          summary_md: "Devin edited src/alpha.ts",
          decisions_json: "[]",
          open_blockers_json: "[]",
          raw_source_ref: null,
          created_at: now - 90_000,
        })
        // Internal subagent noise run (MUST be excluded from blank-session Recent Human Sessions picker!)
        upsertExecutionRun(db, {
          run_id: "run_j5_noise",
          project_id: projectId,
          work_unit_id: null,
          root_run_id: "run_j5_host",
          parent_run_id: "run_j5_host",
          supersedes_run_id: null,
          depth: 1,
          harness: "opencode",
          driver: "opencode",
          mode: "subagent",
          role: "subagent",
          model_ref: null,
          worktree_id: null,
          title: "You are a subagent checking internal state",
          status: "completed",
          native_uri: "opencode://session/ses_j5_noise",
          start_head_sha: headSha,
          last_head_sha: headSha,
          step_count: 1,
          tok_in: 50,
          tok_cache_read: 0,
          tok_out: 20,
          started_at: now - 15_000,
          last_active_at: now - 14_000,
        })
      })
    } finally {
      checkpointAndClose(db)
    }

    const daemon = await startControlPlaneDaemon({
      homeDir: hivemindHome,
      port: 0,
      pollIntervalMs: 60_000,
      immediateStartupPoll: false,
      installSignalHandlers: false,
    })
    activeDaemons.push(daemon)

    const gui = await mountRealGuiWithLiveBridge({
      homeDir: hivemindHome,
      directory: repoDir,
      sessionId: "ses_j5_live",
    })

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

    // S15: 1:Trajectory resolves live session + Steward bridge + default-collapsed turns/related
    await waitFor(() => Boolean(queryByTestId(panelRoot, "trajectory-header")), 4000)
    expect(queryByTestId(panelRoot, "trajectory-header")!.textContent).toContain("Build Session Trajectory Canvas")
    expect(queryByTestId(panelRoot, "trajectory-bridge-chip")!.textContent).toContain("antigravity")
    expect(queryByTestId(panelRoot, "turn-detail-1")).toBeUndefined()
    expect(queryByTestId(panelRoot, "trajectory-related-list")).toBeUndefined()

    // Expand turn + nested subagent + related cross-harness activity
    clickElement(gui.doc, queryByTestId(panelRoot, "turn-toggle-1")!)
    await waitFor(() => Boolean(queryByTestId(panelRoot, "turn-detail-1")), 2000)
    expect(queryByTestId(panelRoot, "turn-input-1")!.textContent).toContain("Build 1:Trajectory\nAdd 2:Map canvas")

    clickElement(gui.doc, queryByTestId(panelRoot, "subagent-toggle-disp_j5_sub1")!)
    await waitFor(() => Boolean(queryByTestId(panelRoot, "subagent-detail-disp_j5_sub1")), 2000)

    // S17: Click-to-@ Mention attaches raw multi-line ComposerNote & calls screen.composer.focus()
    clickElement(gui.doc, queryByTestId(panelRoot, "mention-turn-1")!)
    expect(gui.attachedParts.length).toBe(1)
    expect(gui.getComposerFocusCount()).toBe(1)
    expect(gui.attachedParts[0]!.type).toBe("note")
    expect(String(gui.attachedParts[0]!.subject)).toContain("\n")

    clickElement(gui.doc, queryByTestId(panelRoot, "trajectory-related-toggle")!)
    await waitFor(() => Boolean(queryByTestId(panelRoot, "trajectory-related-list")), 2000)
    expect(queryByTestId(panelRoot, "trajectory-related-list")!.textContent).toContain("Harden alpha module types")
    clickElement(gui.doc, queryByTestId(panelRoot, "open-related-run_j5_devin_rel")!)
    expect(gui.openedTabs[0]?.session.id).toBe("ses_j5_rel_oc")

    // S16: 2:Map renders live SVG+HTML canvas, expands active subagent, and opens Docked Node Inspector
    clickElement(gui.doc, queryByTestId(panelRoot, "tab-btn-map")!)
    await waitFor(() => Boolean(queryByTestId(panelRoot, "canvas-node-turn:turn_j5_1")), 3000)
    expect(queryByTestId(panelRoot, "canvas-node-subagent:disp_j5_sub1")).toBeUndefined()
    clickElement(gui.doc, queryByTestId(panelRoot, "canvas-expand-active-btn")!)
    await waitFor(() => Boolean(queryByTestId(panelRoot, "canvas-node-subagent:disp_j5_sub1")), 2000)
    clickElement(gui.doc, queryByTestId(panelRoot, "canvas-node-turn:turn_j5_1")!)
    await waitFor(() => Boolean(queryByTestId(panelRoot, "canvas-inspector")), 2000)
    clickElement(gui.doc, queryByTestId(panelRoot, "inspector-mention-btn")!)
    expect(gui.attachedParts.length).toBe(2)
    expect(gui.getComposerFocusCount()).toBe(2)

    // S19: 3:Setup renders embedder status & [Prefetch Models] triggers live POST /api/models/prefetch
    clickElement(gui.doc, queryByTestId(panelRoot, "tab-btn-setup")!)
    await waitFor(() => Boolean(queryByTestId(panelRoot, "btn-prefetch-models")), 3000)
    clickElement(gui.doc, queryByTestId(panelRoot, "btn-prefetch-models")!)
    await waitFor(() => {
      const status = queryByTestId(panelRoot, "setup-action-status")
      return Boolean(status && status.textContent.includes("vectors ready"))
    }, 4000)

    // S20: Single-fetch SSE deduplication (exact 1 getHub call per live hubUpdated tick after settling)
    await Bun.sleep(150)
    const hubCallsBeforeSse = gui.getHubCallCount()
    gui.emitHubUpdated("receipt")
    await waitFor(() => gui.getHubCallCount() >= hubCallsBeforeSse + 1, 2000)
    await Bun.sleep(150)
    expect(gui.getHubCallCount() - hubCallsBeforeSse).toBe(1)

    // S15 + S18: Blank session returns HTTP 200 pulse + Recent Human Sessions excluding noise run
    const blankTraj = (await gui.liveIpcClient.getSessionTrajectory({
      projectId,
      sessionId: "ses_j5_blank",
      directory: repoDir,
    })) as { ok: boolean; state: string; recent_sessions: Array<{ runId: string }> }
    expect(blankTraj.ok).toBe(true)
    expect(blankTraj.state).toBe("blank")
    expect(blankTraj.recent_sessions.some((s) => s.runId === "run_j5_host")).toBe(true)
    expect(blankTraj.recent_sessions.some((s) => s.runId === "run_j5_noise")).toBe(false)
  }, 25_000)

  test("J6: Cold-Start Desktop Launch — 0 projects + 75-noise opencode.db + 3-arg dist/gui-experimental.cjs + real Effect 4 Schema + sidebar openDirectories + mid-session stop & runStageAInit recovery", async () => {
    const wsDir = makeTempDir("hm-j6-ws-")
    const hivemindHome = path.join(wsDir, "hivemind-home")
    const fakeUserHome = path.join(wsDir, "fake-home")
    const allowedPrefix = path.join(wsDir, "repos")
    mkdirSync(hivemindHome, { recursive: true })
    mkdirSync(path.join(fakeUserHome, ".config", "opencode"), { recursive: true })
    mkdirSync(path.join(fakeUserHome, ".bun", "bin"), { recursive: true })
    mkdirSync(allowedPrefix, { recursive: true })
    symlinkSync(process.execPath, path.join(fakeUserHome, ".bun", "bin", "bun"))
    writeFileSync(
      path.join(fakeUserHome, ".config", "opencode", "opencode.jsonc"),
      `// J6 cold-start config\n{\n  "plugins": [${JSON.stringify(REPO_ROOT)}],\n}\n`,
      "utf8",
    )

    const initLocalRepo = (dir: string, label: string): string => {
      mkdirSync(dir, { recursive: true })
      runGit(dir, ["init", "-b", "main"])
      runGit(dir, ["config", "user.name", "Hivemind J6"])
      runGit(dir, ["config", "user.email", "j6@example.com"])
      writeFileSync(path.join(dir, "index.ts"), `export const repo = ${JSON.stringify(label)}\n`, "utf8")
      runGit(dir, ["add", "."])
      runGit(dir, ["commit", "-m", `feat: seed ${label}`])
      return realpathSync(dir)
    }

    const repoActive = initLocalRepo(path.join(allowedPrefix, "active-app"), "active-app")
    const repoNested = initLocalRepo(path.join(allowedPrefix, "nested-app"), "nested-app")
    const nestedSubdir = path.join(repoNested, "packages", "sub")
    mkdirSync(nestedSubdir, { recursive: true })
    const repoSidebarOnly = initLocalRepo(path.join(allowedPrefix, "sidebar-only"), "sidebar-only")
    const repoRecovery = initLocalRepo(path.join(allowedPrefix, "manual-recovery"), "manual-recovery")
    const noiseExtractedRepo = initLocalRepo(path.join(allowedPrefix, ".hivemind-extracted", "backup-noise"), "noise")
    const plainNonGitDir = path.join(allowedPrefix, "plain-non-git")
    mkdirSync(plainNonGitDir, { recursive: true })

    // Seed noisy opencode.db with 75 temp/var/worktree rows + 1 segment-excluded repo AHEAD of 2 real repos
    const { db: ocDb, dbPath: ocDbPath } = makeDbFile(wsDir)
    try {
      const baseTs = Date.now()
      const insProj = ocDb.query(
        "INSERT INTO project (id, worktree, sandboxes, time_created, time_updated) VALUES (?, ?, '[]', ?, ?)",
      )
      for (let i = 0; i < 30; i += 1) {
        insProj.run(`p_tmp_${i}`, `/private/tmp/hm-j6-noise-${i}`, baseTs + 1000 + i, baseTs + 1000 + i)
      }
      for (let i = 0; i < 25; i += 1) {
        insProj.run(`p_var_${i}`, `/private/var/folders/zz/j6/T/noise-${i}`, baseTs + 1100 + i, baseTs + 1100 + i)
      }
      for (let i = 0; i < 20; i += 1) {
        addSession(ocDb, {
          id: `ses_j6_wt_${i}`,
          project_id: "p_tmp_0",
          directory: `/Users/dev/.local/share/opencode/worktree/j6/wt-${i}`,
          time_created: baseTs + 1200 + i,
          time_updated: baseTs + 1200 + i,
        })
      }
      insProj.run("p_extracted_noise", noiseExtractedRepo, baseTs + 2000, baseTs + 2000)
      insProj.run("p_real_active", repoActive, baseTs + 10, baseTs + 10)
      insProj.run("p_real_nested", nestedSubdir, baseTs + 15, baseTs + 15)
      addSession(ocDb, {
        id: "ses_j6_nested",
        project_id: "p_real_nested",
        directory: nestedSubdir,
        time_created: baseTs + 20,
        time_updated: baseTs + 20,
      })
    } finally {
      ocDb.close()
    }

    // 1. Cold-start daemon with 0 registered projects & immediateStartupPoll: true
    const daemon = await startControlPlaneDaemon({
      homeDir: hivemindHome,
      host: "127.0.0.1",
      port: 0,
      pollIntervalMs: 60_000,
      immediateStartupPoll: true,
      installSignalHandlers: false,
      opencodeDbPath: ocDbPath,
      geminiDirs: [],
      stewardAccountsDir: path.join(wsDir, "no-steward"),
      t3DbPath: path.join(wsDir, "no-t3.sqlite"),
      allowAutoRegisterPrefixes: [allowedPrefix],
    })
    activeDaemons.push(daemon)

    const health = await fetchDaemonApi<{
      ok: boolean
      api_version?: number
      capabilities?: string[]
    }>("/health", { homeDir: hivemindHome })
    expect(health.ok).toBe(true)
    expect(health.api_version).toBe(2)
    expect(health.capabilities).toContain("trajectory_v1")
    expect(health.capabilities).toContain("slim_hub_v2")

    // Immediate startup poll discovers both real repos without waiting 15s and blocks all 75+ noise entries
    await waitFor(async () => {
      const res = await fetchDaemonApi<{ projects: Array<{ canonical_root: string }> }>("/api/projects", {
        homeDir: hivemindHome,
      })
      const roots = res.projects.map((p) => p.canonical_root)
      return roots.includes(repoActive) && roots.includes(repoNested)
    }, 6000)

    const afterPoll = await fetchDaemonApi<{ projects: Array<{ canonical_root: string }> }>("/api/projects", {
      homeDir: hivemindHome,
    })
    expect(afterPoll.projects.map((p) => p.canonical_root).sort()).toEqual([repoActive, repoNested].sort())

    // 2. Load real dist/gui-experimental.cjs in strict 3-arg sandbox (plain arrow require with NO .resolve, NO __dirname)
    const distGuiPath = path.join(REPO_ROOT, "dist/gui-experimental.cjs")
    expect(existsSync(distGuiPath)).toBe(true)
    const distGuiCode = readFileSync(distGuiPath, "utf8")
    const sdkCode = await compileGuiSdkBundle()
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
    const effectMod = await import("effect")
    const guiSdkMod = { exports: {} as Record<string, unknown> }
    new Function("require", "module", "exports", sdkCode)(
      (id: string) => {
        if (id === "solid-js") return solid
        if (id === "solid-js/store") return solidStore
        if (id === "effect") return effectMod
        throw new Error(`Unexpected gui SDK require: ${id}`)
      },
      guiSdkMod,
      guiSdkMod.exports,
    )

    const sandboxRequire = (id: string): unknown => {
      if (id === "solid-js") return solid
      if (id === "solid-js/web") return solidWeb
      if (id === "solid-js/store") return solidStore
      if (id === "@opencode/plugin/gui" || id === "@opencode/plugin/gui/main") return guiSdkMod.exports
      if (id === "effect") return effectMod
      throw new Error(`Strict 3-arg sandbox forbids require("${id}")`)
    }
    expect("resolve" in sandboxRequire).toBe(false)

    const guiMod = { exports: {} as { default: { main: (ctx: unknown) => void; setup: (ctx: unknown) => void } } }
    new Function("require", "module", "exports", distGuiCode)(sandboxRequire, guiMod, guiMod.exports)

    // 3. Enforce REAL Effect 4 Schema.encodeUnknownSync / Schema.decodeUnknownSync on every IPC state, method & event
    const roundTripSchema = <T>(schema: unknown, value: unknown): T => {
      const codec = schema as NonNullable<IpcSpec["state"]>
      const encoded = Schema.encodeUnknownSync(codec)(value)
      return Schema.decodeUnknownSync(codec)(encoded) as T
    }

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
    let providedId = ""
    let validatedImpl: RealBridgeImpl | null = null
    let schemaRoundTrips = 0
    let bridgeDisposed = false

    const schemaMainCtx = {
      id: "hivemind-substrate",
      onCleanup(fn: Cleanup) {
        mainCleanups.push(fn)
      },
      provide(token: { readonly id: string; readonly spec: IpcSpec }, rawImpl: RealBridgeImpl): IpcProvider<IpcSpec> {
        providedId = token.id
        const spec = token.spec
        const rawMethods = rawImpl as unknown as Record<
          string,
          (input: unknown, caller: { window: number; signal: AbortSignal }) => Promise<unknown>
        >
        const wrapped: Record<string, unknown> = {
          state(window: number): DaemonBridgeState {
            schemaRoundTrips += 1
            return spec.state ? roundTripSchema<DaemonBridgeState>(spec.state, rawImpl.state(window)) : rawImpl.state(window)
          },
        }
        for (const [name, mSpec] of Object.entries(spec.methods)) {
          const fn = rawMethods[name]!
          wrapped[name] = async (input: unknown, caller: { window: number; signal: AbortSignal }) => {
            schemaRoundTrips += 1
            const decodedIn = mSpec.input ? roundTripSchema(mSpec.input, input) : undefined
            const rawOut = await fn(decodedIn, caller)
            return mSpec.output ? roundTripSchema(mSpec.output, rawOut) : undefined
          }
        }
        validatedImpl = wrapped as unknown as RealBridgeImpl
        setBridgeState(validatedImpl.state(1))
        return {
          changed() {
            if (!bridgeDisposed && validatedImpl) setBridgeState(validatedImpl.state(1))
          },
          emit(name: string, data: unknown) {
            if (!bridgeDisposed && name === "hubUpdated") {
              const evSchema = spec.events?.hubUpdated
              const parsed = evSchema ? roundTripSchema<HubUpdatedEvent>(evSchema, data) : (data as HubUpdatedEvent)
              schemaRoundTrips += 1
              for (const fn of hubListeners) fn(parsed)
            }
          },
          dispose() {
            bridgeDisposed = true
          },
        }
      },
    } as unknown as MainContext

    const strippedEnv: Record<string, string | undefined> = {
      HOME: fakeUserHome,
      XDG_DATA_HOME: path.join(fakeUserHome, ".local", "share"),
      XDG_CONFIG_HOME: path.join(fakeUserHome, ".config"),
      HIVEMIND_HOME: hivemindHome,
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    }

    const bridge = createDaemonMainBridge(schemaMainCtx, {
      homeDir: hivemindHome,
      allowAutoRegisterPrefixes: [allowedPrefix],
      autoStartOnBoot: true,
      reconnectDelayMs: 40,
      maxReconnectDelayMs: 120,
      startTimeoutMs: 10_000,
      deps: {
        moduleDir: undefined,
        env: strippedEnv,
      },
    })
    activeBridges.push(bridge)
    expect(providedId).toBe("hivemind-substrate.daemon.v2")
    await waitFor(() => bridge.getState().status === "running", 4000)

    const impl = validatedImpl!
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
      getSessionTrajectory: (input: unknown, extra?: { signal?: AbortSignal }) =>
        impl.getSessionTrajectory(input, callOpts(extra)),
      getRecentHumanSessions: (input: unknown, extra?: { signal?: AbortSignal }) =>
        impl.getRecentHumanSessions(input, callOpts(extra)),
      prefetchModels: (input: unknown, extra?: { signal?: AbortSignal }) => impl.prefetchModels(input, callOpts(extra)),
      runStageAInit: (input: unknown, extra?: { signal?: AbortSignal }) => impl.runStageAInit(input, callOpts(extra)),
      startDaemon: (_input?: unknown, extra?: { signal?: AbortSignal }) => impl.startDaemon(undefined, callOpts(extra)),
      getSetupReadiness: (input: unknown, extra?: { signal?: AbortSignal }) =>
        impl.getSetupReadiness(input, callOpts(extra)),
      runImpactedTests: (input: unknown, extra?: { signal?: AbortSignal }) =>
        impl.runImpactedTests(input, callOpts(extra)),
      stageHandoffPacket: (input: unknown, extra?: { signal?: AbortSignal }) =>
        impl.stageHandoffPacket(input, callOpts(extra)),
      reassignWorkstream: (input: unknown, extra?: { signal?: AbortSignal }) =>
        impl.reassignWorkstream(input, callOpts(extra)),
      installSkills: (input: unknown, extra?: { signal?: AbortSignal }) => impl.installSkills(input, callOpts(extra)),
      wireHarnesses: (input: unknown, extra?: { signal?: AbortSignal }) => impl.wireHarnesses(input, callOpts(extra)),
      getEcosystemDiagnostics: (input: unknown, extra?: { signal?: AbortSignal }) =>
        impl.getEcosystemDiagnostics(input, callOpts(extra)),
    }

    const registrations: Array<{ registryId: string; value: unknown }> = []
    const openedDialogs: Array<{ render: (dialog: { close: () => void }) => unknown }> = []
    let pickTarget = repoRecovery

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
            return { id: "ses_j6_created" }
          },
          async prompt() {
            return { ok: true }
          },
        },
      },
      data: {
        project: {
          list: () => [
            { id: "p_sb_active", canonical: repoActive, sandboxes: [] },
            { id: "p_sb_only", canonical: repoSidebarOnly, sandboxes: [] },
          ],
        },
        session: {
          get: (id: string) => ({
            id,
            projectID: "p_sb_active",
            cost: 0,
            tokens: { input: 100, output: 50, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: 1000, updated: 2000 },
            location: { directory: repoActive },
          }),
          message: { list: () => [] },
        },
        location: { model: { list: () => [] } },
      },
    }

    const sessionObj = {
      key: "sidecar\nses_j6_live",
      id: "ses_j6_live",
      tab: "tab_j6_1",
      server: serverRef,
      pending: false,
      location: { directory: repoActive },
      visit: {},
      project: undefined,
      listedProject: undefined,
      directory: repoActive,
      local: true,
      background: [],
    }

    const screenObj = {
      file: { root: repoActive },
      comment: { list: () => [] },
      composer: {
        text: () => "",
        setText: () => {},
        insert: () => {},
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
      desktop: { os: "macos", zoom: () => 1, pick: async () => [pickTarget] },
      app: { name: "opencode", version: "2.4.5", channel: "dev", platform: "desktop", packaged: false },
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
        open(render: (dialog: { close: () => void }) => unknown) {
          openedDialogs.push({ render })
          return { close: () => {} }
        },
        active: () => openedDialogs.length > 0,
        confirm: async () => true,
        alert: async () => {},
        prompt: async () => undefined,
        select: async () => undefined,
      },
      toast: { show: () => ({ dismiss: () => {} }) },
      system: { copy: async () => {}, save: async () => true, openExternal: () => {} },
      keybinds: { keybind: () => [], keys: () => [], matches: () => false },
      ui: {
        Icon: () => new MiniElement("span"),
        Button: (props: { children?: unknown; onClick?: (ev: unknown) => void; disabled?: boolean }) => {
          const el = new MiniElement("button")
          if (props.disabled) el.disabled = true
          if (props.onClick) el.addEventListener("click", (ev) => props.onClick?.(ev))
          if (typeof props.children === "string") el.appendChild(new MiniText(props.children))
          else if (props.children instanceof MiniNode) el.appendChild(props.children)
          return el
        },
        IconButton: (props: { onClick?: (ev: unknown) => void }) => {
          const el = new MiniElement("button")
          if (props.onClick) el.addEventListener("click", (ev) => props.onClick?.(ev))
          return el
        },
        Dialog: (props: { title: string; children?: unknown; footer?: unknown }) => {
          const el = new MiniElement("div")
          const h = new MiniElement("h2")
          h.textContent = props.title
          el.appendChild(h)
          if (props.children instanceof MiniNode) el.appendChild(props.children)
          if (props.footer instanceof MiniNode) el.appendChild(props.footer)
          return el
        },
        Select: (props: { label: string; options: ReadonlyArray<{ value: string; label: string }> }) => {
          const el = new MiniElement("select")
          el.setAttribute("aria-label", props.label)
          for (const opt of props.options) {
            const o = new MiniElement("option")
            o.setAttribute("value", opt.value)
            o.textContent = opt.label
            el.appendChild(o)
          }
          return el
        },
        Loader: () => new MiniElement("span"),
      },
    }

    const disposeSetup = solid.createRoot((dispose) => {
      guiMod.exports.default.setup(uiCtx)
      return dispose
    })
    activeCleanups.push(() => {
      disposeSetup()
      for (const fn of [...mainCleanups].reverse()) void fn()
    })

    try {
      // 4. Open MultiProjectHubDialog -> verifies active-app, nested-app AND sidebar-only auto-surface with 0 manual hivemind init
      const titlebarFn = registrations.find((r) => r.registryId === "titlebar-item")?.value as () => { run: () => void }
      titlebarFn().run()
      expect(openedDialogs.length).toBe(1)

      const dialogRoot = new MiniElement("div")
      const disposeDialog = solidWeb.render(
        () => openedDialogs[0]!.render({ close: () => {} }) as unknown as import("solid-js").JSX.Element,
        dialogRoot as unknown as Element,
      )
      activeCleanups.push(disposeDialog)

      await waitFor(() => {
        const text = dialogRoot.textContent
        return text.includes("active-app") && text.includes("nested-app") && text.includes("sidebar-only")
      }, 6000)

      const hubDialogText = dialogRoot.textContent
      expect(hubDialogText).toContain("Registered Repositories (3)")
      expect(hubDialogText).not.toContain("hm-j6-noise")
      expect(hubDialogText).not.toContain("backup-noise")

      // 5. Render 1:Trajectory panel -> verifies active repo auto-surfaces with 0 schema errors (incl. getRecentHumanSessions without directory)
      const panelDef = registrations.find((r) => r.registryId === "panel")?.value as {
        list: (input: { open: string[]; session: typeof sessionObj }) => Array<{ id: string }>
        render: (input: { tab: { id: string }; session: typeof sessionObj; screen: typeof screenObj }) => unknown
      }
      const panelRoot = new MiniElement("div")
      const tab = panelDef.list({ open: ["control-center"], session: sessionObj })[0]!
      const disposePanel = solidWeb.render(
        () => panelDef.render({ tab, session: sessionObj, screen: screenObj }) as unknown as import("solid-js").JSX.Element,
        panelRoot as unknown as Element,
      )
      activeCleanups.push(disposePanel)

      await waitFor(() => Boolean(queryByTestId(panelRoot, "blank-session-pulse")), 4000)
      expect(queryByTestId(panelRoot, "blank-session-pulse")!.textContent).toContain("active-app")

      const recentNoDir = (await liveIpcClient.getRecentHumanSessions({ limit: 5 })) as { ok: boolean; sessions: unknown[] }
      expect(recentNoDir.ok).toBe(true)
      expect(Array.isArray(recentNoDir.sessions)).toBe(true)
      expect(schemaRoundTrips).toBeGreaterThanOrEqual(6)

      // 6. Mid-session daemon stop -> transitions cleanly to "stopped" (does NOT auto-restart unexpectedly) and hides false 0-repo list
      await daemon.stop()
      await waitFor(() => bridge.getState().status === "stopped", 4000)
      await waitFor(() => Boolean(queryByTestId(dialogRoot, "dialog-daemon-off")), 3000)
      const stoppedDialogText = dialogRoot.textContent
      expect(stoppedDialogText).not.toContain("Registered Repositories (0)")
      expect(stoppedDialogText).not.toContain("No repositories registered yet")
      expect(queryByTestId(dialogRoot, "dialog-pick-folder")).toBeDefined()

      // 7. Clicking Add Repository Folder while stopped triggers runStageAInit -> auto-starts real daemon under stripped PATH via opencode.jsonc & registers manual-recovery!
      pickTarget = repoRecovery
      clickElement(doc, queryByTestId(dialogRoot, "dialog-pick-folder")!)
      await waitFor(() => {
        const text = dialogRoot.textContent
        return (
          bridge.getState().status === "running" &&
          text.includes("Registered Repositories (4)") &&
          text.includes("manual-recovery")
        )
      }, 12_000)
      expect(queryByTestId(dialogRoot, "dialog-daemon-off")).toBeUndefined()
      expect(dialogRoot.textContent).toContain("Registered Repositories (4)")

      // 8. Selecting a non-Git folder surfaces actionable NotAGitRepoError guidance
      pickTarget = plainNonGitDir
      clickElement(doc, queryByTestId(dialogRoot, "dialog-pick-folder")!)
      await waitFor(() => Boolean(queryByTestId(dialogRoot, "dialog-action-error")), 4000)
      expect(queryByTestId(dialogRoot, "dialog-action-error")!.textContent).toContain(
        "Selected folder is not inside a Git repository",
      )
    } finally {
      // Stop any detached daemon auto-started during step 7 so zero orphan PIDs remain
      const descPath = path.join(hivemindHome, "daemon.json")
      if (existsSync(descPath)) {
        try {
          const parsed = JSON.parse(readFileSync(descPath, "utf8")) as { pid?: number }
          if (typeof parsed.pid === "number" && parsed.pid > 0 && parsed.pid !== process.pid) {
            process.kill(parsed.pid, "SIGTERM")
            const deadline = Date.now() + 3000
            while (Date.now() < deadline) {
              try {
                process.kill(parsed.pid, 0)
                await Bun.sleep(40)
              } catch {
                break
              }
            }
          }
        } catch {
          // intentional: best-effort cleanup of detached J6 daemon
        }
      }
    }
  }, 30_000)
})
