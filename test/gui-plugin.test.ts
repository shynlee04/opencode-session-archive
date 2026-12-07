import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { transformAsync } from "@babel/core"
import babelPresetTypescript from "@babel/preset-typescript"
import babelPresetSolid from "babel-preset-solid"
import ts from "typescript"
import type {
  DaemonBridgeState,
  GetEcosystemDiagnosticsInput,
  GetEcosystemDiagnosticsResponse,
  GetRecentHumanSessionsInput,
  GetSessionTrajectoryInput,
  HubResponse,
  InstallSkillsInput,
  InstallSkillsResponse,
  PrefetchModelsInput,
  PrefetchModelsResponse,
  ProjectRefInput,
  ReassignWorkstreamInput,
  ReassignWorkstreamResponse,
  RecentHumanSessionDto,
  RecentHumanSessionsResponse,
  RunImpactedTestsInput,
  RunImpactedTestsResponse,
  RunStageAInitInput,
  RunStageAInitResponse,
  SessionTrajectoryDto,
  SessionTrajectoryResponse,
  SetupReadinessResponse,
  StageHandoffPacketInput,
  StageHandoffPacketResponse,
  StartDaemonResponse,
  WireHarnessesInput,
  WireHarnessesResponse,
} from "../src/surfaces/gui-bridge.ts"
import { checkBoundaries, checkE3EmptyCatchBlocks, countLoc, extractModuleReferences } from "./boundaries.test.ts"

const REPO_ROOT = path.resolve(import.meta.dir, "..")

const BANNED_HUMAN_STRINGS = [
  "PageRank",
  "[GOD FILE]",
  "GOD FILE",
  "GOD SYMBOL",
  "HIDDEN COUPLING",
  "AST estimate",
  "AST est.",
  "FRESH",
  "SLICE",
  "STALE",
  "LIVING ARTIFACT CHAIN",
  "WORKSTREAMS (",
  "/private/var/folders/",
  "ses_",
  "Open a session first",
  "Lead · Working",
] as const

// ---------------------------------------------------------------------------
// Minimal DOM implementation for real solid-js/web Solid-DOM execution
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
    return idx >= 0 && idx + 1 < this.parentNode.childNodes.length ? (this.parentNode.childNodes[idx + 1] ?? null) : null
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
    el.checked = this.checked
    el.type = this.type
    el.value = this.value
    if (deep) {
      for (const c of this.childNodes) el.appendChild(c.cloneNode(true))
    }
    return el
  }

  contains(other: MiniNode | null): boolean {
    let cur = other
    while (cur) {
      if (cur === this) return true
      cur = cur.parentNode
    }
    return false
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

function dispatchDomEvent(doc: MiniDocument, el: MiniElement, type: string, extra: Record<string, unknown> = {}): void {
  const event = {
    type,
    target: el,
    currentTarget: el,
    cancelBubble: false,
    stopPropagation() {
      this.cancelBubble = true
    },
    preventDefault() {},
    ...extra,
  }
  let cur: MiniNode | null = el
  while (cur) {
    if (cur instanceof MiniElement) {
      for (const fn of cur.listeners.get(type) ?? []) fn(event)
      for (const fn of cur.listeners.get(`$$${type}`) ?? []) fn(event)
    }
    if (event.cancelBubble) break
    cur = cur.parentNode
  }
  if (!event.cancelBubble) doc.dispatchEvent(event)
}

function clickElement(doc: MiniDocument, el: MiniElement): void {
  const target =
    el.tagName !== "BUTTON" && (el.listeners.get("click")?.length ?? 0) === 0
      ? (queryAll(el, (c) => c.tagName === "BUTTON")[0] ?? el)
      : el
  dispatchDomEvent(doc, target, "click")
}

function changeSelect(el: MiniElement, value: string): void {
  el.value = value
  const event = { target: el, currentTarget: el, preventDefault() {} }
  for (const fn of el.listeners.get("change") ?? []) fn(event)
  for (const fn of el.listeners.get("$$change") ?? []) fn(event)
}

function toggleCheckbox(el: MiniElement, checked: boolean): void {
  el.checked = checked
  const event = { target: el, currentTarget: el, preventDefault() {} }
  for (const fn of el.listeners.get("change") ?? []) fn(event)
  for (const fn of el.listeners.get("$$change") ?? []) fn(event)
}

function inputElement(doc: MiniDocument, el: MiniElement, value: string): void {
  el.value = value
  dispatchDomEvent(doc, el, "input")
}

function collectText(root: MiniNode): string {
  return root.textContent
}

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve()
    await Bun.sleep(5)
  }
}

// ---------------------------------------------------------------------------
// Compile src/surfaces/gui.tsx into Solid-DOM CJS bundle (matching scripts/build.ts)
// ---------------------------------------------------------------------------

let compiledBundleCode: string | null = null
let compiledGuiSdkCode: string | null = null

async function compileGuiBundle(): Promise<string> {
  if (compiledBundleCode) return compiledBundleCode
  const solidPlugin: import("bun").BunPlugin = {
    name: "solid-dom-test-compiler",
    setup(build) {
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
    throw new Error(`GUI bundle compilation failed:\n${built.logs.map((l) => l.message).join("\n")}`)
  }
  compiledBundleCode = await built.outputs[0]!.text()
  return compiledBundleCode
}

async function compileGuiSdkBundle(): Promise<string> {
  if (compiledGuiSdkCode) return compiledGuiSdkCode
  const built = await Bun.build({
    entrypoints: [path.join(REPO_ROOT, "node_modules/@opencode/plugin/dist/gui/index.js")],
    target: "browser",
    format: "cjs",
    external: ["effect", "solid-js", "solid-js/store"],
  })
  if (!built.success) {
    throw new Error(`GUI SDK compilation failed: ${built.logs.map((l) => l.message).join("\n")}`)
  }
  compiledGuiSdkCode = await built.outputs[0]!.text()
  return compiledGuiSdkCode
}

interface LoadedGuiModule {
  default: {
    main?: (ctx: unknown) => unknown
    setup?: (ctx: unknown) => unknown
  }
}

function loadCjsModule<T>(filePath: string, reqFn: (id: string) => unknown): T {
  const code = readFileSync(filePath, "utf8")
  const mod = { exports: {} as T }
  new Function("require", "module", "exports", code)(reqFn, mod, mod.exports)
  return mod.exports
}

async function loadGuiPluginInSandbox(opts: { readonly allowNodeRequire?: boolean } = {}): Promise<{
  plugin: LoadedGuiModule["default"]
  solid: typeof import("solid-js")
  solidWeb: typeof import("solid-js/web")
  doc: MiniDocument
  win: {
    document: MiniDocument
    addEventListener: (type: string, fn: (ev: unknown) => void) => void
    removeEventListener: (type: string, fn: (ev: unknown) => void) => void
    dispatchEvent: (ev: { type: string; [key: string]: unknown }) => void
    listenerCount: (type?: string) => number
  }
  nodeRequiresDuringEval: string[]
}> {
  const [code, sdkCode] = await Promise.all([compileGuiBundle(), compileGuiSdkBundle()])
  const doc = new MiniDocument()
  const winListeners = new Map<string, Array<(ev: unknown) => void>>()
  const win = {
    document: doc,
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const arr = winListeners.get(type) ?? []
      arr.push(fn)
      winListeners.set(type, arr)
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      const arr = winListeners.get(type) ?? []
      winListeners.set(
        type,
        arr.filter((f) => f !== fn),
      )
    },
    dispatchEvent(ev: { type: string; [key: string]: unknown }) {
      for (const fn of [...(winListeners.get(ev.type) ?? [])]) fn(ev)
    },
    listenerCount(type?: string): number {
      if (type) return (winListeners.get(type) ?? []).length
      let total = 0
      for (const arr of winListeners.values()) total += arr.length
      return total
    },
  }
  ;(globalThis as unknown as { document: unknown }).document = doc
  ;(globalThis as unknown as { window: unknown }).window = win

  const solid = loadCjsModule<typeof import("solid-js")>(
    path.join(REPO_ROOT, "node_modules/solid-js/dist/solid.cjs"),
    () => ({}),
  )
  const solidStore = loadCjsModule<typeof import("solid-js/store")>(
    path.join(REPO_ROOT, "node_modules/solid-js/store/dist/store.cjs"),
    (id) => {
      if (id === "solid-js") return solid
      throw new Error(`Unexpected store.cjs require: ${id}`)
    },
  )
  const solidWeb = loadCjsModule<typeof import("solid-js/web")>(
    path.join(REPO_ROOT, "node_modules/solid-js/web/dist/web.cjs"),
    (id) => {
      if (id === "solid-js") return solid
      throw new Error(`Unexpected web.cjs require: ${id}`)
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

  const nodeRequiresDuringEval: string[] = []
  const mod = { exports: {} as LoadedGuiModule }
  const sandboxRequire = (id: string): unknown => {
    if (id.startsWith("node:")) {
      nodeRequiresDuringEval.push(id)
      if (!opts.allowNodeRequire) throw new Error(`Window sandbox forbids node builtin require("${id}") during evaluation`)
      return require(id)
    }
    if (id === "solid-js") return solid
    if (id === "solid-js/web") return solidWeb
    if (id === "solid-js/store") return solidStore
    if (id === "@opencode/plugin/gui" || id === "@opencode/plugin/gui/main") return guiSdkMod.exports
    if (id === "effect") return effect
    throw new Error(`Unexpected external require("${id}") in GUI bundle`)
  }

  new Function("require", "module", "exports", code)(sandboxRequire, mod, mod.exports)
  return { plugin: mod.exports.default, solid, solidWeb, doc, win, nodeRequiresDuringEval }
}

// ---------------------------------------------------------------------------
// Mock Host & Sample Rev 2 Fixtures
// ---------------------------------------------------------------------------

interface MockSessionModel {
  providerID: string
  modelID: string
  variant?: string
}

interface FakeHostOptions {
  readonly desktop?: boolean
  readonly desktopPickImpl?: (opts: unknown) => Promise<string[]>
  readonly serverProjects?: ReadonlyArray<Record<string, unknown>>
  readonly extraSessions?: ReadonlyArray<{ readonly key: string; readonly id: string; readonly location?: { readonly directory: string }; readonly directory?: string }>
  readonly mountedSession?: boolean
  readonly sessionId?: string
  readonly directory?: string
  readonly initialModel?: MockSessionModel
  readonly initialDraftText?: string
  readonly sessionMessages?: ReadonlyArray<Record<string, unknown>>
  readonly initialBridgeState?: DaemonBridgeState
  readonly hubHandler?: (input: ProjectRefInput, callOpts?: { readonly signal?: AbortSignal }) => Promise<HubResponse>
  readonly trajectoryHandler?: (
    input: GetSessionTrajectoryInput,
    callOpts?: { readonly signal?: AbortSignal },
  ) => Promise<SessionTrajectoryResponse>
  readonly recentSessionsHandler?: (input: GetRecentHumanSessionsInput) => Promise<RecentHumanSessionsResponse>
  readonly prefetchModelsHandler?: (input: PrefetchModelsInput) => Promise<PrefetchModelsResponse>
  readonly setupHandler?: (input: ProjectRefInput) => Promise<SetupReadinessResponse>
  readonly stageAHandler?: (input: RunStageAInitInput) => Promise<RunStageAInitResponse>
  readonly impactedTestsHandler?: (input: RunImpactedTestsInput) => Promise<RunImpactedTestsResponse>
  readonly stageHandoffHandler?: (input: StageHandoffPacketInput) => Promise<StageHandoffPacketResponse>
  readonly startDaemonHandler?: () => Promise<StartDaemonResponse>
  readonly reassignWorkstreamHandler?: (input: ReassignWorkstreamInput) => Promise<ReassignWorkstreamResponse>
  readonly installSkillsHandler?: (input: InstallSkillsInput) => Promise<InstallSkillsResponse>
  readonly wireHarnessesHandler?: (input: WireHarnessesInput) => Promise<WireHarnessesResponse>
  readonly ecosystemDiagnosticsHandler?: (input: GetEcosystemDiagnosticsInput) => Promise<GetEcosystemDiagnosticsResponse>
  readonly sessionCreateImpl?: (input: Record<string, unknown>) => Promise<{ id: string }>
  readonly sessionPromptImpl?: (input: { sessionID: string; text: string; files?: ReadonlyArray<Record<string, unknown>> }) => Promise<unknown>
}

function makeDefaultHub(overrides: Partial<HubResponse> = {}): HubResponse {
  return {
    ok: true,
    daemonStatus: "running",
    projects: [
      {
        project_id: "prj_alpha_12345678",
        name: "alpha-repo",
        canonical_root: "/workspace/alpha-repo",
        default_branch: "main",
        head_sha: "abc1234deadbeef",
        init_stage: "B_enriched",
        active_runs_count: 1,
        material_dirty_count: 1,
        receipt_badge: "Verified @ abc1234",
      },
    ],
    project: {
      project_id: "prj_alpha_12345678",
      name: "alpha-repo",
      canonical_root: "/workspace/alpha-repo",
      default_branch: "main",
      last_head_sha: "abc1234deadbeef",
      init_stage: "B_enriched",
    },
    worktrees: [
      {
        worktree_id: "wt_main",
        project_id: "prj_alpha_12345678",
        path: "/workspace/alpha-repo",
        branch: "main",
        head_sha: "abc1234deadbeef",
        material_dirty_count: 1,
        noise_dirty_count: 0,
      },
    ],
    material_deltas: [
      { worktree_id: "wt_main", rel_path: "src/surfaces/gui.tsx", op: "M", sector: "code", materiality: "material" },
    ],
    patterns: [{ pattern_id: "pat_1", fix_rule: "Preserve raw multi-line Markdown in mentions" }],
    active_staleness: {
      verdict: "VALID",
      reason: "Up to date",
      newer_commits: 0,
      freshness_pill: "Up to date",
      affected_run_ids: [],
    },
    receipt_health: {
      status: "pass",
      outcome: "pass",
      freshness: "current",
      dominantScope: "full_gate",
      gitHeadSha: "abc1234deadbeef",
    },
    active_count: 1,
    closeout_gate: { passed: true, verified: true, reason: "All receipts verified at HEAD" },
    setup: null,
    ...overrides,
  }
}

function makeDefaultTrajectoryDto(overrides: Partial<SessionTrajectoryDto> = {}): SessionTrajectoryDto {
  return {
    projectId: "prj_alpha_12345678",
    sessionId: "ses_active_1",
    runId: "run_opencode_active01",
    opencodeSessionId: "ses_active_1",
    workstreamId: "ws_traj_01",
    workstreamTitle: "Session Trajectory Canvas",
    assignmentState: "confirmed",
    candidateWorkstreamIds: [],
    title: "Implement Trajectory Canvas & Mentions",
    harness: "antigravity",
    modelRef: "gemini-4-neon",
    branch: "main",
    headSha: "abc1234deadbeef",
    shortSha: "abc1234",
    status: "running",
    statusLabel: "Running",
    statusTone: "ok",
    startedAt: 1700000000000,
    endedAt: null,
    durationMs: 42000,
    turns: [
      {
        turnId: "turn_01",
        runId: "run_opencode_active01",
        turnSeq: 1,
        startedAt: 1700000000000,
        endedAt: 1700000018000,
        durationMs: 18000,
        pivotKind: "initial",
        intentClass: "slice_implementation",
        promptHeadline: "Build 1:Trajectory progressive disclosure",
        inputPrompt: "Build 1:Trajectory\nKeep turns collapsed by default\nAdd Click-to-Mention",
        assistantOutcomeSummary: "Implemented TrajectoryTab\nWired buildTrajectoryMentionNote",
        agentLabel: "executor",
        harness: "antigravity",
        loopKind: "tdd",
        loopStatus: "passed",
        loops: [
          {
            workflowLoopId: "loop_tdd_01",
            parentLoopId: null,
            loopKind: "tdd",
            orchestrationPattern: "interactive",
            stage: "implement",
            exitGateStatus: "passed",
            startedAt: 1700000001000,
            endedAt: 1700000017000,
            durationMs: 16000,
          },
        ],
        subagents: [
          {
            dispatchId: "disp_sub_01",
            childRunId: "run_sub_01",
            parentRunId: "run_opencode_active01",
            turnSeq: 1,
            role: "reviewer",
            harness: "opencode",
            modelRef: "claude-sonnet-4-5",
            title: "Verify mention formatting",
            status: "completed",
            inputPrompt: "Check multi-line ComposerNote subject preservation",
            outputSummary: "Verified raw multi-line subject preserved",
            touchedFiles: ["src/surfaces/lib/gui/trajectory-tab.tsx"],
            commitShas: ["abc1234deadbeef"],
            deliverableCardPath: "deliverables/review-01.md",
            startedAt: 1700000004000,
            endedAt: 1700000010000,
            durationMs: 6000,
          },
        ],
        commits: [
          {
            commitSha: "abc1234deadbeef",
            shortSha: "abc1234",
            summary: "feat: build session trajectory view",
            sector: "code",
            committedAt: 1700000015000,
            fileCount: 2,
            paths: ["src/surfaces/lib/gui/trajectory-tab.tsx", "src/surfaces/gui.tsx"],
          },
        ],
        touchedFiles: ["src/surfaces/lib/gui/trajectory-tab.tsx", "src/surfaces/gui.tsx"],
        counts: { commits: 1, files: 2, subagents: 1 },
      },
    ],
    relatedRuns: [
      {
        runId: "run_devin_rel01",
        opencodeSessionId: "ses_related_oc",
        title: "Refactor daemon trajectory route",
        harness: "devin",
        modelRef: "devin-2",
        branch: "main",
        headSha: "abc1234deadbeef",
        status: "completed",
        edgeKind: "edited_same_files",
        edgeLabel: "edited same files",
        sharedTargets: ["src/surfaces/gui.tsx"],
        startedAt: 1699999000000,
        endedAt: 1699999500000,
        durationMs: 500000,
        summary: "Exposed trajectory HTTP endpoint",
      },
    ],
    touchedFiles: ["src/surfaces/lib/gui/trajectory-tab.tsx", "src/surfaces/gui.tsx"],
    commits: [
      {
        commitSha: "abc1234deadbeef",
        shortSha: "abc1234",
        summary: "feat: build session trajectory view",
        sector: "code",
        committedAt: 1700000015000,
        fileCount: 2,
        paths: ["src/surfaces/lib/gui/trajectory-tab.tsx", "src/surfaces/gui.tsx"],
      },
    ],
    totalSubagents: 1,
    foreignBridge: {
      hostRunId: "run_opencode_active01",
      foreignRunId: "run_ag_foreign01",
      foreignHarness: "antigravity",
      bridgeKind: "steward_binding",
    },
    ...overrides,
  }
}

function makeDefaultTrajectoryResponse(
  overrides: Partial<SessionTrajectoryResponse> = {},
  trajOverrides: Partial<SessionTrajectoryDto> = {},
): SessionTrajectoryResponse {
  const traj = overrides.state === "blank" ? null : makeDefaultTrajectoryDto(trajOverrides)
  return {
    ok: true,
    daemonStatus: "running",
    state: traj ? "active" : "blank",
    project_id: "prj_alpha_12345678",
    session_id: traj?.sessionId ?? "ses_blank_1",
    trajectory: traj,
    pulse: {
      repoName: "alpha-repo",
      branch: "main",
      headSha: "abc1234deadbeef",
      shortSha: "abc1234",
      verificationLabel: "Verified @ abc1234",
      verificationTone: "ok",
      materialDirtyCount: 1,
      activeRunCount: 1,
    },
    recent_sessions: [],
    canvas: null,
    ...overrides,
  }
}

function makeDefaultRecentSessions(): RecentHumanSessionDto[] {
  return [
    {
      runId: "run_human_01",
      sessionId: "ses_human_01",
      opencodeSessionId: "ses_human_01",
      title: "Fix SSE reconnect loop",
      harness: "opencode",
      modelRef: "gemini-4-neon",
      branch: "main",
      headSha: "abc1234deadbeef",
      moduleScope: "src/daemon",
      stage: "verify",
      workstreamId: "ws_1",
      workstreamTitle: "Daemon Stability",
      tickets: ["E46-04"],
      verificationStatus: "Verified @ abc1234",
      verificationTone: "ok",
      status: "completed",
      startedAt: 1700000000000,
      endedAt: 1700000060000,
      durationMs: 60000,
      turnCount: 3,
      subagentCount: 1,
      commitCount: 2,
      summary: "Resolved SSE port rotation race\nAll tests green",
      touchedFiles: ["src/daemon/index.ts"],
    },
    {
      runId: "run_noise_sub01",
      sessionId: "ses_noise_01",
      opencodeSessionId: null,
      title: "You are a subagent reviewing ticket E46-05",
      harness: "opencode",
      modelRef: null,
      branch: "main",
      headSha: null,
      moduleScope: null,
      stage: "intake",
      workstreamId: null,
      workstreamTitle: null,
      tickets: [],
      verificationStatus: "No receipt",
      verificationTone: "neutral",
      status: "completed",
      startedAt: 1700000000000,
      endedAt: 1700000001000,
      durationMs: 1000,
      turnCount: 0,
      subagentCount: 0,
      commitCount: 0,
      summary: "You are a delegated reviewer checking diff",
      touchedFiles: [],
    },
  ]
}

function createFakeHost(solid: typeof import("solid-js"), opts: FakeHostOptions = {}) {
  const registrations: Array<{ registryId: string; value: unknown }> = []
  const openedDialogs: Array<{ render: (dialog: { close: () => void }) => unknown; closed: boolean }> = []
  const openedTabs: Array<{ session: { server: string; id: string }; options?: { focus?: boolean } }> = []
  const openedDrafts: Array<{ server: string; directory: string; prompt: string }> = []
  const layoutToggles: Array<{ key: string; sessionKey: string }> = []
  const layoutOpens: Array<{ key: string; sessionKey: string }> = []
  const settingsOpened: string[] = []
  const toastsShown: Array<{ title: string; description?: string; variant?: string }> = []
  const attachedParts: Array<Record<string, unknown>> = []
  const sessionCreates: Array<Record<string, unknown>> = []
  const sessionPrompts: Array<{ sessionID: string; text: string; files?: ReadonlyArray<Record<string, unknown>> }> = []
  let composerFocusCount = 0

  const [bridgeState, setBridgeState] = solid.createSignal<DaemonBridgeState>(
    opts.initialBridgeState ?? {
      status: "running",
      repoCount: 1,
      runningCount: 1,
      attentionCount: 0,
      daemonPort: 45123,
      lastError: null,
      updatedAt: 1000,
    },
  )
  const [draftText, setDraftText] = solid.createSignal(opts.initialDraftText ?? "")
  const [composerModel, setComposerModel] = solid.createSignal<MockSessionModel | undefined>(
    opts.initialModel ?? { providerID: "google", modelID: "gemini-4-neon", variant: "high" },
  )
  const [activeDirectory, setActiveDirectory] = solid.createSignal(opts.directory ?? "/workspace/alpha-repo")
  const [activeSessionId, setActiveSessionId] = solid.createSignal(opts.sessionId ?? "ses_active_1")

  const hubListeners = new Set<(ev: { projectId?: string | null; kind: string; ts: number }) => void>()
  let mainCalled = false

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
        async create(input: Record<string, unknown>) {
          sessionCreates.push(input)
          if (opts.sessionCreateImpl) return await opts.sessionCreateImpl(input)
          return { id: `ses_created_${sessionCreates.length}` }
        },
        async prompt(input: { sessionID: string; text: string; files?: ReadonlyArray<Record<string, unknown>> }) {
          sessionPrompts.push(input)
          if (opts.sessionPromptImpl) return await opts.sessionPromptImpl(input)
          return { ok: true }
        },
      },
    },
    data: {
      ...(opts.serverProjects !== undefined ? { project: { list: () => opts.serverProjects! } } : {}),
      session: {
        get: (id: string) => ({
          id,
          projectID: "prj_alpha",
          cost: 0,
          tokens: { input: 1000, output: 200, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: 1000, updated: 2000 },
          location: { directory: activeDirectory() },
        }),
        message: { list: () => opts.sessionMessages ?? [] },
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
              limit: { context: 100000, output: 16000 },
            },
          ],
        },
      },
    },
  }

  const sessionObj = {
    get key() {
      return `sidecar\n${activeSessionId()}`
    },
    get id() {
      return activeSessionId()
    },
    tab: "tab_1",
    server: serverRef,
    pending: false,
    get location() {
      return { directory: activeDirectory() }
    },
    visit: {},
    project: undefined,
    listedProject: undefined,
    get directory() {
      return activeDirectory()
    },
    local: true,
    background: [],
  }

  const screenObj = {
    file: { root: opts.directory ?? "/workspace/alpha-repo" },
    comment: { list: () => [] },
    composer: {
      text: () => draftText(),
      setText: (next: string) => setDraftText(next),
      insert: (t: string) => setDraftText((prev) => `${prev}${t}`),
      model: () => composerModel(),
      setModel: (m: MockSessionModel) => {
        setComposerModel(m)
        return true
      },
      setVariant: (v: string | undefined) => {
        const cur = composerModel()
        if (cur) setComposerModel({ ...cur, variant: v })
        return true
      },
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

  const ipcClient = {
    state: () => bridgeState(),
    on(name: string, fn: (data: { projectId?: string | null; kind: string; ts: number }) => void) {
      if (name === "hubUpdated") hubListeners.add(fn)
      return () => {
        hubListeners.delete(fn)
      }
    },
    async getHub(input: ProjectRefInput, callOpts?: { readonly signal?: AbortSignal }): Promise<HubResponse> {
      return opts.hubHandler ? await opts.hubHandler(input, callOpts) : makeDefaultHub()
    },
    async getSessionTrajectory(
      input: GetSessionTrajectoryInput,
      callOpts?: { readonly signal?: AbortSignal },
    ): Promise<SessionTrajectoryResponse> {
      return opts.trajectoryHandler ? await opts.trajectoryHandler(input, callOpts) : makeDefaultTrajectoryResponse()
    },
    async getRecentHumanSessions(input: GetRecentHumanSessionsInput): Promise<RecentHumanSessionsResponse> {
      if (opts.recentSessionsHandler) return await opts.recentSessionsHandler(input)
      const sessions = makeDefaultRecentSessions()
      return { ok: true, daemonStatus: "running", project_id: "prj_alpha_12345678", sessions, total: sessions.length }
    },
    async prefetchModels(input: PrefetchModelsInput): Promise<PrefetchModelsResponse> {
      if (opts.prefetchModelsHandler) return await opts.prefetchModelsHandler(input)
      return {
        ok: true,
        prefetch_ok: true,
        cached: true,
        active_model: "Xenova/bge-small-en-v1.5",
        onnx_available: true,
        requeued: 2,
        embedded: 10,
        with_vec: 10,
        total_chunks: 10,
      }
    },
    async runStageAInit(input: RunStageAInitInput): Promise<RunStageAInitResponse> {
      if (opts.stageAHandler) return await opts.stageAHandler(input)
      return {
        ok: true,
        project_id: "prj_alpha_12345678",
        canonical_root: input.repoPath,
        name: "alpha-repo",
        head_sha: "abc1234deadbeef",
        init_stage: "A_deterministic",
        worktrees: 1,
        commits_indexed: 12,
        modules: 4,
      }
    },
    async startDaemon(): Promise<StartDaemonResponse> {
      if (opts.startDaemonHandler) return await opts.startDaemonHandler()
      setBridgeState((prev) => ({ ...prev, status: "running", daemonPort: 45123, lastError: null }))
      return { ok: true, status: "running", port: 45123, pid: 9999 }
    },
    async getSetupReadiness(input: ProjectRefInput): Promise<SetupReadinessResponse> {
      if (opts.setupHandler) return await opts.setupHandler(input)
      return {
        ok: true,
        daemonStatus: "running",
        daemon: { ok: true, pid: 9999, host: "127.0.0.1", port: 45123 },
        projects_count: 1,
        project: { project_id: "prj_alpha_12345678", init_stage: "B_enriched", canonical_root: activeDirectory() },
        harnesses: [
          { harness: "opencode", config_path: "/tmp/opencode.json", exists: true, installed: true, wired: true },
          { harness: "cursor", config_path: "/tmp/cursor.json", exists: false, installed: false, wired: false },
        ],
        installed_harnesses: [
          { harness: "opencode", config_path: "/tmp/opencode.json", exists: true, installed: true, wired: true },
        ],
        uninstalled_harnesses: [
          { harness: "cursor", config_path: "/tmp/cursor.json", exists: false, installed: false, wired: false },
        ],
        embedder: {
          active_model: "Xenova/bge-small-en-v1.5",
          with_vec: 14,
          total_chunks: 16,
          onnx_available: true,
        },
        acp_registry: {
          available: true,
          entry_count: 2,
          quarantined_count: 1,
          v1_verified_count: 1,
          entries: [
            { id: "devin", name: "Devin", integrity: "sha256-verified", quarantined: false },
            { id: "custom-agent", name: "Custom", integrity: "unpinned-upstream", quarantined: true, quarantine_reason: "Checksum mismatch" },
          ],
        },
        skills: {
          scope: "global",
          installed: true,
          up_to_date: true,
          skills_count: 4,
          skills: [
            { name: "hivemind-workflow-init", installed: true, up_to_date: true, target_path: "/tmp/s1" },
            { name: "hivemind-project-init", installed: true, up_to_date: true, target_path: "/tmp/s2" },
            { name: "hivemind-breakdown-and-spec", installed: true, up_to_date: true, target_path: "/tmp/s3" },
            { name: "hivemind-loop-and-memory", installed: true, up_to_date: true, target_path: "/tmp/s4" },
          ],
        },
        diagnostics: null,
      }
    },
    async runImpactedTests(input: RunImpactedTestsInput): Promise<RunImpactedTestsResponse> {
      if (opts.impactedTestsHandler) return await opts.impactedTestsHandler(input)
      return { ok: true, actionKind: "test", receipt: { receipt_id: "rcpt_test_1", outcome: "pass" }, stale_invalidated: 0 }
    },
    async stageHandoffPacket(input: StageHandoffPacketInput): Promise<StageHandoffPacketResponse> {
      if (opts.stageHandoffHandler) return await opts.stageHandoffHandler(input)
      return {
        ok: true,
        project_id: input.projectId,
        handoff_id: "ho_default_1",
        packet: { markdown: "# Handoff Manifest\n\n## Goal\nContinue work cleanly." },
        manifest_markdown: "# Handoff Manifest\n\n## Intent Pivot\n- Continue trajectory canvas",
        bundle_path: "/tmp/handoffs/ho_default_1/MANIFEST.md",
        attachments: [],
        successor_run_id: input.createSuccessorRun ? "run_opencode_successor01" : null,
        supersedes_run_id: input.sourceRunId ?? null,
      }
    },
    async reassignWorkstream(input: ReassignWorkstreamInput): Promise<ReassignWorkstreamResponse> {
      if (opts.reassignWorkstreamHandler) return await opts.reassignWorkstreamHandler(input)
      return {
        ok: true,
        project_id: input.projectId,
        run_id: input.runId,
        workstream_id: input.targetWorkstreamId,
        canonical_namespace: `alpha-repo/${input.targetWorkstreamId}/implement#01`,
        assignment_state: "confirmed",
        updated_loops: 1,
        updated_commits: 1,
        updated_receipts: 1,
      }
    },
    async installSkills(input: InstallSkillsInput): Promise<InstallSkillsResponse> {
      if (opts.installSkillsHandler) return await opts.installSkillsHandler(input)
      return { ok: true, scope: input.scope, installed_count: 4, skills: [] }
    },
    async wireHarnesses(input: WireHarnessesInput): Promise<WireHarnessesResponse> {
      if (opts.wireHarnessesHandler) return await opts.wireHarnessesHandler(input)
      return { ok: true, updated_count: 2, targets: [] }
    },
    async getEcosystemDiagnostics(input: GetEcosystemDiagnosticsInput): Promise<GetEcosystemDiagnosticsResponse> {
      if (opts.ecosystemDiagnosticsHandler) return await opts.ecosystemDiagnosticsHandler(input)
      return {
        ok: true,
        healthy: true,
        total_objects: 25,
        checks: [{ name: "SQLite storage", detail: "All tables readable and WAL healthy" }],
        summary: "All local health checks passed",
        report: { checked_objects: 25 },
      }
    },
  }

  const abortCtrl = new AbortController()
  const mounted = opts.mountedSession !== false

  const ctx = {
    id: "hivemind-substrate",
    options: {},
    signal: abortCtrl.signal,
    desktop: opts.desktop === false ? undefined : { os: "macos", zoom: () => 1, pick: opts.desktopPickImpl ?? (async () => []) },
    app: { name: "opencode", version: "2.4.4", channel: "dev", platform: opts.desktop === false ? "web" : "desktop", packaged: false },
    main() {
      mainCalled = true
      return ipcClient
    },
    add(registry: { id: string }, item: unknown) {
      registrations.push({ registryId: registry.id, value: item })
      return () => {}
    },
    list: () => [],
    t: (key: string) => key,
    plural: (key: string, count: number) => `${count} ${key}`,
    servers: {
      list: () => ["sidecar"],
      get: (id: string) => (id === "sidecar" ? serverRef : undefined),
    },
    sessions: {
      list: () => [...(mounted ? [sessionObj] : []), ...(opts.extraSessions ?? [])],
      current: () => (mounted ? sessionObj : undefined),
    },
    screen: { current: () => (mounted ? screenObj : undefined) },
    layout: {
      narrow: () => false,
      ready: () => true,
      open: (key: string, s: { key: string }) => layoutOpens.push({ key, sessionKey: s.key }),
      close: () => {},
      toggle: (key: string, s: { key: string }) => layoutToggles.push({ key, sessionKey: s.key }),
      hide: () => {},
      state: () => "closed",
      stored: () => [],
      side: { opened: () => false, toggle: () => {}, menu: () => [], width: () => 480, resize: () => {} },
      sidebar: { opened: () => false },
      scroll: { get: () => undefined, set: () => {} },
      settings: (page?: string) => {
        if (page) settingsOpened.push(page)
      },
      project: () => {},
      draft: (input: { server: string; directory: string; prompt: string }) => openedDrafts.push(input),
    },
    tabs: {
      list: () => [],
      open: (session: { server: string; id: string }, options?: { focus?: boolean }) => openedTabs.push({ session, options }),
      focus: () => {},
      move: () => {},
      close: () => {},
    },
    dialogs: {
      open(render: (dialog: { close: () => void }) => unknown) {
        const entry = { render, closed: false }
        openedDialogs.push(entry)
        return {
          close: () => {
            entry.closed = true
          },
        }
      },
      active: () => openedDialogs.some((d) => !d.closed),
      confirm: async () => true,
      alert: async () => {},
      prompt: async () => undefined,
      select: async (selOpts: { options: ReadonlyArray<{ value: unknown }> }) => selOpts.options[0]?.value,
    },
    toast: {
      show: (toastOpts: { title: string; description?: string; variant?: string }) => {
        toastsShown.push(toastOpts)
        return { dismiss: () => {} }
      },
    },
    system: { copy: async () => {}, save: async () => true, openExternal: () => {} },
    keybinds: { keybind: () => [], keys: () => [], matches: () => false },
    ui: {
      Icon: (props: { name: string }) => {
        const el = new MiniElement("span")
        el.setAttribute("data-icon", props.name)
        return el
      },
      Button: (props: { children?: unknown; onClick?: (ev: unknown) => void; disabled?: boolean; busy?: boolean }) => {
        const el = new MiniElement("button")
        if (props.disabled) el.disabled = true
        if (props.busy) el.setAttribute("data-busy", "true")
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
      Dialog: (props: { title: string; description?: string; children?: unknown; footer?: unknown }) => {
        const el = new MiniElement("div")
        el.setAttribute("data-component", "ui-dialog")
        const h = new MiniElement("h2")
        h.textContent = props.title
        el.appendChild(h)
        if (props.description) {
          const p = new MiniElement("p")
          p.textContent = props.description
          el.appendChild(p)
        }
        if (props.children instanceof MiniNode) el.appendChild(props.children)
        else if (Array.isArray(props.children)) {
          for (const c of props.children) if (c instanceof MiniNode) el.appendChild(c)
        }
        if (props.footer instanceof MiniNode) el.appendChild(props.footer)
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
      Loader: () => {
        const el = new MiniElement("span")
        el.setAttribute("data-loader", "true")
        return el
      },
    },
  }

  return {
    ctx,
    sessionObj,
    screenObj,
    serverRef,
    registrations,
    openedDialogs,
    openedTabs,
    openedDrafts,
    layoutToggles,
    layoutOpens,
    settingsOpened,
    toastsShown,
    attachedParts,
    sessionCreates,
    sessionPrompts,
    getComposerFocusCount: () => composerFocusCount,
    getMainCalled: () => mainCalled,
    setBridgeState,
    setDraftText,
    setComposerModel,
    setActiveDirectory,
    setActiveSessionId,
    emitHubUpdated(kind = "receipt", projectId: string | null = "prj_alpha_12345678") {
      for (const fn of hubListeners) fn({ projectId, kind, ts: Date.now() })
    },
    getRegistrations(registryId: string) {
      return registrations.filter((r) => r.registryId === registryId).map((r) => r.value)
    },
  }
}

function assertZeroBannedHumanStrings(text: string, contextLabel: string): void {
  for (const banned of BANNED_HUMAN_STRINGS) {
    if (text.includes(banned)) {
      throw new Error(`Banned human string "${banned}" appeared in ${contextLabel}:\n${text}`)
    }
  }
}

const cleanups: Array<() => void> = []

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.()
})

describe("E46-05: 3-Tab Session Trajectory Control Center, Interactive Map, Click-to-@ Mention & Global Setup", () => {
  test("static hygiene: hub-tab.tsx & graph-tab.tsx deleted, < 700 LOC target, 0 any/casts/empty-catch, ?inline CSS zero leak, zero steward-* settings", async () => {
    expect(existsSync(path.join(REPO_ROOT, "src/surfaces/lib/gui/hub-tab.tsx"))).toBe(false)
    expect(existsSync(path.join(REPO_ROOT, "src/surfaces/lib/gui/graph-tab.tsx"))).toBe(false)

    const guiRelPaths = [
      "src/surfaces/gui.tsx",
      "src/surfaces/lib/gui/panel-body.tsx",
      "src/surfaces/lib/gui/dialog.tsx",
      "src/surfaces/lib/gui/trajectory-tab.tsx",
      "src/surfaces/lib/gui/blank-session-view.tsx",
      "src/surfaces/lib/gui/canvas-tab.tsx",
      "src/surfaces/lib/gui/setup-tab.tsx",
      "src/surfaces/lib/gui/composer-pill.tsx",
      "src/surfaces/lib/gui/trajectory-mappers.ts",
    ]
    const snapshots = guiRelPaths.map((relPath) => ({
      relPath,
      content: readFileSync(path.join(REPO_ROOT, relPath), "utf8"),
    }))

    expect(checkBoundaries(snapshots)).toEqual([])
    expect(checkE3EmptyCatchBlocks(snapshots)).toEqual([])

    const guiEntrySrc = snapshots[0]!.content
    const panelBodySrc = snapshots[1]!.content
    expect(guiEntrySrc).toContain('import stylesCss from "./lib/gui/styles.css"')
    expect(guiEntrySrc).not.toContain(".css?inline")
    expect(panelBodySrc).toContain("1:Trajectory")
    expect(panelBodySrc).toContain("2:Map")
    expect(panelBodySrc).toContain("3:Setup")
    expect(guiEntrySrc).not.toContain("hub-tab")
    expect(guiEntrySrc).not.toContain("steward-")
    expect(panelBodySrc).not.toContain("hub-tab")
    expect(panelBodySrc).not.toContain("steward-")

    const compiled = await compileGuiBundle()
    expect(compiled).not.toContain("styles.css?inline")
    expect(compiled).not.toContain("var __dirname =")

    for (const snap of snapshots) {
      expect(countLoc(snap.content)).toBeLessThan(700)
      const refs = extractModuleReferences(snap.relPath, snap.content)
      expect(refs.some((r) => r.specifier.startsWith("node:") || r.specifier === "bun:sqlite" || r.specifier.startsWith("@opentui/"))).toBe(false)
      expect(refs.some((r) => r.resolvedPath?.includes("core/crypto") || r.resolvedPath?.includes("surfaces/opencode"))).toBe(false)

      const sf = ts.createSourceFile(snap.relPath, snap.content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
      let hasAny = false
      let hasCast = false
      const visit = (node: ts.Node): void => {
        if (node.kind === ts.SyntaxKind.AnyKeyword) hasAny = true
        if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) hasCast = true
        ts.forEachChild(node, visit)
      }
      visit(sf)
      expect(hasAny).toBe(false)
      expect(hasCast).toBe(false)
    }
  })

  test("sandbox evaluation succeeds with 0 node:* calls during window load, setup(ctx) is synchronous, and Web fallback mounts cleanly", async () => {
    const { plugin, solid, solidWeb, nodeRequiresDuringEval } = await loadGuiPluginInSandbox({ allowNodeRequire: false })
    expect(nodeRequiresDuringEval).toEqual([])
    expect(typeof plugin.main).toBe("function")
    expect(typeof plugin.setup).toBe("function")

    const host = createFakeHost(solid, { desktop: false, mountedSession: false })
    let setupResult: unknown
    solid.createRoot((d) => {
      cleanups.push(d)
      setupResult = plugin.setup!(host.ctx)
    })

    expect(setupResult === undefined || typeof setupResult === "function").toBe(true)
    expect(host.getMainCalled()).toBe(false)
    expect(String(host.getRegistrations("style")[0])).toContain('[data-component="hivemind-control-center"]')

    const titlebarFn = host.getRegistrations("titlebar-item")[0] as () => { label: string; run?: () => void } | undefined
    expect(titlebarFn()?.label).toBe("Hivemind · Web Mode")

    const bottomSlot = host.getRegistrations("slot").find((s) => (s as { at: string }).at === "window.bottom") as {
      render: (input: Record<string, never>) => MiniNode
    }
    const bottomRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(() => bottomSlot.render({}) as unknown as import("solid-js").JSX.Element, bottomRoot as unknown as Element)
    })
    const bottomText = collectText(bottomRoot)
    expect(bottomText).toContain("Desktop daemon bridge unavailable in Web mode")
    assertZeroBannedHumanStrings(bottomText, "Web fallback window.bottom")
  })

  test("Home/Draft global mounts, compact collapsed Slot[window.bottom], and Multi-Project Hub Dialog preserve rawCanonicalRoot", async () => {
    const { plugin, solid, solidWeb, doc } = await loadGuiPluginInSandbox()
    const rawRoot = "/tmp/my_project/sub dir"
    const stageACalls: RunStageAInitInput[] = []
    const host = createFakeHost(solid, {
      desktop: true,
      mountedSession: false,
      initialBridgeState: { status: "stopped", repoCount: 0, runningCount: 0, attentionCount: 0, daemonPort: null, lastError: null, updatedAt: 1000 },
      hubHandler: async () =>
        makeDefaultHub({
          projects: [
            {
              project_id: "prj_raw_1",
              name: "raw-repo",
              canonical_root: rawRoot,
              default_branch: "main",
              head_sha: "abc1234",
              init_stage: "A_deterministic",
              active_runs_count: 0,
            },
          ],
          active_staleness: {
            verdict: "PRECEDENT_INVALIDATED",
            reason: "Precedent invalidated · Conflict: concurrent edits",
            newer_commits: 2,
            freshness_pill: "Precedent invalidated · Conflict: concurrent edits",
            affected_run_ids: [],
          },
        }),
      stageAHandler: async (input) => {
        stageACalls.push(input)
        return { ok: true, project_id: "prj_raw_1", canonical_root: input.repoPath, name: "raw-repo", modules: 2, commits_indexed: 5 }
      },
    })

    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(host.ctx)
    })

    const bottomSlot = host.getRegistrations("slot").find((s) => (s as { at: string }).at === "window.bottom") as {
      render: (input: Record<string, never>) => MiniNode
    }
    const bottomRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(() => bottomSlot.render({}) as unknown as import("solid-js").JSX.Element, bottomRoot as unknown as Element)
    })
    const strip = queryByTestId(bottomRoot, "window-bottom-strip")!
    expect(strip.getAttribute("data-collapsed")).toBe("false")

    // Collapsing compacts window.bottom into a minimal expand toggle with no Open Hub bar
    clickElement(doc, queryByTestId(bottomRoot, "window-bottom-toggle-collapse")!)
    await flushMicrotasks()
    expect(strip.getAttribute("data-collapsed")).toBe("true")
    expect(queryByTestId(bottomRoot, "window-bottom-open-hub")).toBeUndefined()
    clickElement(doc, queryByTestId(bottomRoot, "window-bottom-toggle-collapse")!)
    await flushMicrotasks()
    expect(strip.getAttribute("data-collapsed")).toBe("false")

    // Start daemon & open Hub dialog
    clickElement(doc, queryByTestId(bottomRoot, "window-bottom-start-daemon")!)
    await flushMicrotasks()
    expect(host.toastsShown.some((t) => t.title.includes("daemon started"))).toBe(true)

    clickElement(doc, queryByTestId(bottomRoot, "window-bottom-open-hub")!)
    expect(host.openedDialogs.length).toBe(1)
    const dialogRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => host.openedDialogs[0]!.render({ close: () => {} }) as unknown as import("solid-js").JSX.Element,
        dialogRoot as unknown as Element,
      )
    })
    await flushMicrotasks()
    clickElement(doc, queryByTestId(dialogRoot, "dialog-init-prj_raw_1")!)
    await flushMicrotasks()
    expect(stageACalls[0]?.repoPath).toBe(rawRoot)

    clickElement(doc, queryByTestId(dialogRoot, "dialog-open-draft-prj_raw_1")!)
    expect(host.openedDrafts[0]?.directory).toBe(rawRoot)
  })

  test("1:Trajectory active session (J5/S15/S17): Steward bridge, combined error tone, default-collapsed turns/subagents/related, reassignWorkstream, [Run Checks], and Click-to-@ Mention", async () => {
    const { plugin, solid, solidWeb, doc } = await loadGuiPluginInSandbox()
    const reassignCalls: ReassignWorkstreamInput[] = []
    const checkCalls: RunImpactedTestsInput[] = []

    const host = createFakeHost(solid, {
      hubHandler: async () =>
        makeDefaultHub({
          active_staleness: {
            verdict: "PRECEDENT_INVALIDATED",
            reason: "Precedent invalidated · Conflict: src/surfaces/gui.tsx modified",
            newer_commits: 2,
            freshness_pill: "Precedent invalidated · Conflict: src/surfaces/gui.tsx modified",
            affected_run_ids: ["run_opencode_active01"],
          },
          receipt_health: {
            status: "stale",
            outcome: "pass",
            freshness: "stale_by_edit",
            dominantScope: "targeted_test",
            gitHeadSha: "abc1234",
          },
          closeout_gate: { passed: false, verified: false, reason: "Receipt stale" },
        }),
      trajectoryHandler: async () =>
        makeDefaultTrajectoryResponse(
          {},
          {
            assignmentState: "ambiguous",
            candidateWorkstreamIds: ["ws_traj_01", "ws_other_02"],
          },
        ),
      reassignWorkstreamHandler: async (input) => {
        reassignCalls.push(input)
        return { ok: true, project_id: input.projectId, run_id: input.runId, workstream_id: input.targetWorkstreamId, canonical_namespace: "alpha-repo/ws_other_02/implement" }
      },
      impactedTestsHandler: async (input) => {
        checkCalls.push(input)
        return { ok: true, actionKind: "test", receipt: { receipt_id: "rcpt_ok", outcome: "pass" } }
      },
    })

    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(host.ctx)
    })

    const panelDef = host.getRegistrations("panel")[0] as { render: (p: { session: unknown; screen: unknown }) => MiniNode }
    const panelRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => panelDef.render({ session: host.sessionObj, screen: host.screenObj }) as unknown as import("solid-js").JSX.Element,
        panelRoot as unknown as Element,
      )
    })
    await flushMicrotasks()

    const initialText = collectText(panelRoot)
    expect(initialText).toContain("1:Trajectory")
    expect(initialText).toContain("2:Map")
    expect(initialText).toContain("3:Setup")
    expect(initialText).toContain("Steward bridge · antigravity")
    assertZeroBannedHumanStrings(initialText, "1:Trajectory active session")

    // Combined verdict "Precedent invalidated · Conflict: ..." MUST render red data-tone="error" (NEVER neutral!)
    const statusBadge = queryByTestId(panelRoot, "trajectory-status-badge")!
    expect(statusBadge.getAttribute("data-tone")).toBe("error")
    expect(statusBadge.textContent).toContain("Precedent invalidated")

    // Turns, subagents, and related cross-harness runs are DEFAULT COLLAPSED
    expect(queryByTestId(panelRoot, "turn-detail-1")).toBeUndefined()
    expect(queryByTestId(panelRoot, "trajectory-related-list")).toBeUndefined()

    // Expand turn -> shows multi-line Input Prompt, loops, Output Summary, and default-collapsed subagent
    clickElement(doc, queryByTestId(panelRoot, "turn-toggle-1")!)
    await flushMicrotasks()
    expect(queryByTestId(panelRoot, "turn-detail-1")).toBeDefined()
    expect(queryByTestId(panelRoot, "turn-input-1")!.textContent).toContain("Build 1:Trajectory\nKeep turns collapsed by default")
    expect(queryByTestId(panelRoot, "subagent-detail-disp_sub_01")).toBeUndefined()

    // Expand nested subagent
    clickElement(doc, queryByTestId(panelRoot, "subagent-toggle-disp_sub_01")!)
    await flushMicrotasks()
    expect(queryByTestId(panelRoot, "subagent-detail-disp_sub_01")!.textContent).toContain("Verified raw multi-line subject preserved")

    // Click-to-@ Mention across session, turn, loop, subagent preserves raw multi-line subject & focuses composer
    clickElement(doc, queryByTestId(panelRoot, "mention-session-btn")!)
    clickElement(doc, queryByTestId(panelRoot, "mention-turn-1")!)
    clickElement(doc, queryByTestId(panelRoot, "mention-loop-loop_tdd_01")!)
    clickElement(doc, queryByTestId(panelRoot, "mention-subagent-disp_sub_01")!)
    expect(host.attachedParts.length).toBe(4)
    expect(host.getComposerFocusCount()).toBe(4)
    for (const part of host.attachedParts) {
      expect(part.type).toBe("note")
      expect(part.origin).toBe("hivemind-substrate")
      expect(String(part.subject)).toContain("\n")
    }

    // Expand Related Cross-Harness Activity -> @ Mention + Open Session
    clickElement(doc, queryByTestId(panelRoot, "trajectory-related-toggle")!)
    await flushMicrotasks()
    expect(collectText(queryByTestId(panelRoot, "trajectory-related-list")!)).toContain("edited same files")
    clickElement(doc, queryByTestId(panelRoot, "mention-related-run_devin_rel01")!)
    expect(host.attachedParts.length).toBe(5)
    clickElement(doc, queryByTestId(panelRoot, "open-related-run_devin_rel01")!)
    expect(host.openedTabs[0]).toEqual({ session: { server: "sidecar", id: "ses_related_oc" }, options: { focus: true } })

    // Inline reassignWorkstream (S8) + Run Checks
    changeSelect(queryByTestId(panelRoot, "trajectory-reassign-select")!, "ws_other_02")
    clickElement(doc, queryByTestId(panelRoot, "btn-reassign-workstream")!)
    await flushMicrotasks()
    expect(reassignCalls[0]?.targetWorkstreamId).toBe("ws_other_02")

    clickElement(doc, queryByTestId(panelRoot, "btn-run-checks")!)
    await flushMicrotasks()
    expect(checkCalls.length).toBe(1)
  })

  test("1:Trajectory blank session (S15/S18): HTTP 200 pulse + 4-layer searchable Recent Human Sessions picker excludes internal noise runs", async () => {
    const { plugin, solid, solidWeb, doc } = await loadGuiPluginInSandbox()
    const recentQueries: GetRecentHumanSessionsInput[] = []
    const sampleRecent = makeDefaultRecentSessions()

    const host = createFakeHost(solid, {
      sessionId: "ses_blank_1",
      trajectoryHandler: async () =>
        makeDefaultTrajectoryResponse({
          state: "blank",
          trajectory: null,
          recent_sessions: sampleRecent,
        }),
      recentSessionsHandler: async (input) => {
        recentQueries.push(input)
        return { ok: true, daemonStatus: "running", project_id: "prj_alpha_12345678", sessions: [sampleRecent[0]!], total: 1 }
      },
    })

    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(host.ctx)
    })

    const panelDef = host.getRegistrations("panel")[0] as { render: (p: { session: unknown; screen: unknown }) => MiniNode }
    const panelRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => panelDef.render({ session: host.sessionObj, screen: host.screenObj }) as unknown as import("solid-js").JSX.Element,
        panelRoot as unknown as Element,
      )
    })
    await flushMicrotasks()

    expect(queryByTestId(panelRoot, "trajectory-error-banner")).toBeUndefined()
    expect(queryByTestId(panelRoot, "blank-session-pulse")).toBeDefined()
    expect(queryByTestId(panelRoot, "recent-session-run_human_01")).toBeDefined()
    // Internal title-generator noise run MUST be filtered out by isHumanTopLevelSession
    expect(queryByTestId(panelRoot, "recent-session-run_noise_sub01")).toBeUndefined()

    // Search + 4-layer facet filters invoke DaemonIpc.getRecentHumanSessions
    inputElement(doc, queryByTestId(panelRoot, "recent-sessions-search")!, "SSE")
    changeSelect(queryByTestId(panelRoot, "filter-stage")!, "verify")
    await flushMicrotasks()
    expect(recentQueries.some((q) => q.query === "SSE")).toBe(true)
    expect(recentQueries.some((q) => q.stage === "verify")).toBe(true)

    // Expand recent session + @ Mention + Open Session
    clickElement(doc, queryByTestId(panelRoot, "recent-toggle-run_human_01")!)
    await flushMicrotasks()
    expect(queryByTestId(panelRoot, "recent-detail-run_human_01")!.textContent).toContain("Resolved SSE port rotation race")
    clickElement(doc, queryByTestId(panelRoot, "mention-recent-run_human_01")!)
    expect(host.attachedParts.length).toBe(1)
    expect(host.getComposerFocusCount()).toBe(1)
    clickElement(doc, queryByTestId(panelRoot, "open-recent-run_human_01")!)
    expect(host.openedTabs[0]?.session.id).toBe("ses_human_01")
  })

  test("2:Map interactive SVG+HTML canvas (REQ-E4-12/S16): pan/zoom/fit/expand/collapse, labeled cross-harness edges, docked node inspector, @ Mention & Open Session", async () => {
    const { plugin, solid, solidWeb, doc } = await loadGuiPluginInSandbox()
    const host = createFakeHost(solid)

    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(host.ctx)
    })

    const panelDef = host.getRegistrations("panel")[0] as { render: (p: { session: unknown; screen: unknown }) => MiniNode }
    const panelRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => panelDef.render({ session: host.sessionObj, screen: host.screenObj }) as unknown as import("solid-js").JSX.Element,
        panelRoot as unknown as Element,
      )
    })
    await flushMicrotasks()

    // Switch to 2:Map and confirm userSelectedTab anti-jump latch survives hubUpdated SSE
    clickElement(doc, queryByTestId(panelRoot, "tab-btn-map")!)
    await flushMicrotasks()
    host.emitHubUpdated("turn_complete")
    await flushMicrotasks()
    expect(queryByTestId(panelRoot, "tab-btn-map")!.getAttribute("data-active")).toBe("true")
    expect(queryByTestId(panelRoot, "canvas-tab-body")).toBeDefined()

    // SVG edges & HTML nodes rendered; subagent branch collapsed by default
    expect(queryByTestId(panelRoot, "canvas-node-session:run_opencode_active01")).toBeDefined()
    expect(queryByTestId(panelRoot, "canvas-node-turn:turn_01")).toBeDefined()
    expect(queryByTestId(panelRoot, "canvas-node-related:run_devin_rel01")).toBeDefined()
    expect(queryByTestId(panelRoot, "canvas-node-subagent:disp_sub_01")).toBeUndefined()
    expect(collectText(panelRoot)).toContain("edited same files")

    // Zoom + / - / Fit & Expand Active / Collapse All
    clickElement(doc, queryByTestId(panelRoot, "canvas-zoom-in")!)
    expect(queryByTestId(panelRoot, "canvas-zoom-label")!.textContent).toBe("115%")
    clickElement(doc, queryByTestId(panelRoot, "canvas-fit-btn")!)
    clickElement(doc, queryByTestId(panelRoot, "canvas-expand-active-btn")!)
    await flushMicrotasks()
    expect(queryByTestId(panelRoot, "canvas-node-subagent:disp_sub_01")).toBeDefined()

    clickElement(doc, queryByTestId(panelRoot, "canvas-collapse-all-btn")!)
    await flushMicrotasks()
    expect(queryByTestId(panelRoot, "canvas-node-subagent:disp_sub_01")).toBeUndefined()

    // Click related node -> opens Docked Node Inspector with I/O, edges, @ Mention, and Open Session
    clickElement(doc, queryByTestId(panelRoot, "canvas-node-related:run_devin_rel01")!)
    await flushMicrotasks()
    const inspector = queryByTestId(panelRoot, "canvas-inspector")!
    expect(inspector).toBeDefined()
    expect(collectText(inspector)).toContain("Refactor daemon trajectory route")
    expect(collectText(inspector)).toContain("edited same files")

    clickElement(doc, queryByTestId(panelRoot, "inspector-mention-btn")!)
    expect(host.attachedParts.length).toBe(1)
    expect(host.getComposerFocusCount()).toBe(1)
    expect(String(host.attachedParts[0]!.subject)).toContain("\n")

    clickElement(doc, queryByTestId(panelRoot, "inspector-open-session-btn")!)
    expect(host.openedTabs[0]?.session.id).toBe("ses_related_oc")
  })

  test("3:Setup (REQ-E4-14/S18/S19): installed-only primary harnesses, collapsed Other/ACP/Diagnostics drawers, global-default wiring, [Prefetch Models], and Steward deep-link", async () => {
    const { plugin, solid, solidWeb, doc } = await loadGuiPluginInSandbox()
    const wireCalls: WireHarnessesInput[] = []
    const skillCalls: InstallSkillsInput[] = []
    const prefetchCalls: PrefetchModelsInput[] = []

    const host = createFakeHost(solid, {
      wireHarnessesHandler: async (input) => {
        wireCalls.push(input)
        return { ok: true, updated_count: 1, targets: [] }
      },
      installSkillsHandler: async (input) => {
        skillCalls.push(input)
        return { ok: true, scope: input.scope, installed_count: 4, skills: [] }
      },
      prefetchModelsHandler: async (input) => {
        prefetchCalls.push(input)
        return {
          ok: true,
          prefetch_ok: true,
          cached: true,
          active_model: "Xenova/bge-small-en-v1.5",
          onnx_available: true,
          requeued: 1,
          embedded: 16,
          with_vec: 16,
          total_chunks: 16,
        }
      },
    })

    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(host.ctx)
    })

    const panelDef = host.getRegistrations("panel")[0] as { render: (p: { session: unknown; screen: unknown }) => MiniNode }
    const panelRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => panelDef.render({ session: host.sessionObj, screen: host.screenObj }) as unknown as import("solid-js").JSX.Element,
        panelRoot as unknown as Element,
      )
    })
    await flushMicrotasks()

    clickElement(doc, queryByTestId(panelRoot, "tab-btn-setup")!)
    await flushMicrotasks()

    // Installed harness visible in primary list; uninstalled harness hidden inside collapsed drawer
    expect(queryByTestId(panelRoot, "setup-harness-opencode")).toBeDefined()
    expect(queryByTestId(panelRoot, "setup-other-harnesses-drawer")).toBeUndefined()
    expect(queryByTestId(panelRoot, "setup-acp-drawer")).toBeUndefined()
    expect(queryByTestId(panelRoot, "setup-diagnostics-drawer")).toBeUndefined()

    // Expand drawers -> verifies Other Harnesses, Quarantined ACP entry, and Health Diagnostics modal
    clickElement(doc, queryByTestId(panelRoot, "setup-other-harnesses-toggle")!)
    clickElement(doc, queryByTestId(panelRoot, "setup-acp-toggle")!)
    clickElement(doc, queryByTestId(panelRoot, "setup-diagnostics-toggle")!)
    await flushMicrotasks()
    expect(queryByTestId(panelRoot, "setup-uninstalled-harness-cursor")).toBeDefined()
    expect(collectText(queryByTestId(panelRoot, "setup-acp-drawer")!)).toContain("Quarantined Harness")
    expect(collectText(queryByTestId(panelRoot, "setup-acp-drawer")!)).toContain("Checksum mismatch")

    // Global-default wiring & skills; opt-in project toggle switches to project scope
    clickElement(doc, queryByTestId(panelRoot, "btn-wire-harnesses")!)
    clickElement(doc, queryByTestId(panelRoot, "btn-install-skills")!)
    await flushMicrotasks()
    expect(wireCalls[0]?.scope).toBe("global")
    expect(skillCalls[0]?.scope).toBe("global")

    toggleCheckbox(queryByTestId(panelRoot, "toggle-project-scope")!, true)
    await flushMicrotasks()
    clickElement(doc, queryByTestId(panelRoot, "btn-wire-harnesses")!)
    await flushMicrotasks()
    expect(wireCalls[1]?.scope).toBe("project")

    // Local embedder status + [Prefetch Models]
    expect(queryByTestId(panelRoot, "embedder-active-model")!.textContent).toContain("Xenova/bge-small-en-v1.5")
    expect(queryByTestId(panelRoot, "embedder-vector-coverage")!.textContent).toContain("14 / 16")
    clickElement(doc, queryByTestId(panelRoot, "btn-prefetch-models")!)
    await flushMicrotasks()
    expect(prefetchCalls.length).toBe(1)
    expect((prefetchCalls[0] as { repo?: string } | undefined)?.repo).toBeUndefined()

    // Steward deep-link & Health Diagnostics modal
    clickElement(doc, queryByTestId(panelRoot, "btn-open-steward-settings")!)
    expect(host.settingsOpened).toContain("steward-acp-harnesses")

    clickElement(doc, queryByTestId(panelRoot, "btn-ecosystem-diagnostics")!)
    await flushMicrotasks()
    expect(host.openedDialogs.length).toBe(1)
  })

  test("single-fetch SSE deduplication: <= 1 getHub call per SSE hubUpdated tick (eliminates 4x fetch storm)", async () => {
    const { plugin, solid, solidWeb } = await loadGuiPluginInSandbox()
    let hubCallCount = 0
    let trajCallCount = 0

    const host = createFakeHost(solid, {
      hubHandler: async () => {
        hubCallCount += 1
        return makeDefaultHub()
      },
      trajectoryHandler: async () => {
        trajCallCount += 1
        return makeDefaultTrajectoryResponse()
      },
    })

    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(host.ctx)
    })

    const panelDef = host.getRegistrations("panel")[0] as { render: (p: { session: unknown; screen: unknown }) => MiniNode }
    const panelRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => panelDef.render({ session: host.sessionObj, screen: host.screenObj }) as unknown as import("solid-js").JSX.Element,
        panelRoot as unknown as Element,
      )
    })
    await flushMicrotasks()

    const beforeHub = hubCallCount
    const beforeTraj = trajCallCount
    expect(beforeHub).toBeGreaterThanOrEqual(1)
    expect(beforeTraj).toBeGreaterThanOrEqual(1)
    host.emitHubUpdated("receipt")
    await flushMicrotasks()

    expect(hubCallCount - beforeHub).toBe(1)
    expect(trajCallCount - beforeTraj).toBe(1)
  })

  test("ComposerPill binds to SessionTrajectory + slim /hub: reacts to active_staleness, uses sanitizeHumanMarkdown on Continue Here, preserves raw-Markdown MANIFEST + FileAttachment[], and suppresses mid-burst TDD red", async () => {
    const { plugin, solid, solidWeb, doc } = await loadGuiPluginInSandbox()
    let stalenessVerdict: "VALID" | "PRECEDENT_INVALIDATED" = "VALID"
    let tddRedMode = false
    let committedIdleMode = false

    const host = createFakeHost(solid, {
      initialDraftText: "Follow up on trajectory mentions",
      hubHandler: async () =>
        makeDefaultHub({
          material_deltas: tddRedMode
            ? [{ worktree_id: "wt_main", rel_path: "src/surfaces/gui.tsx", op: "M", sector: "code", materiality: "material" }]
            : [],
          active_staleness:
            stalenessVerdict === "PRECEDENT_INVALIDATED"
              ? {
                  verdict: "PRECEDENT_INVALIDATED",
                  reason: "Precedent invalidated by external edits",
                  newer_commits: 4,
                  freshness_pill: "Precedent invalidated",
                  affected_run_ids: ["run_opencode_active01"],
                }
              : { verdict: "VALID", reason: "Up to date", newer_commits: 0, freshness_pill: "Up to date", affected_run_ids: [] },
          closeout_gate: { passed: !tddRedMode, verified: !tddRedMode, reason: tddRedMode ? "TDD red" : "Verified" },
        }),
      trajectoryHandler: async () =>
        makeDefaultTrajectoryResponse(
          {},
          {
            status: committedIdleMode ? "completed" : "running",
            turns: [
              {
                ...makeDefaultTrajectoryDto().turns[0]!,
                loops: [
                  {
                    workflowLoopId: "loop_tdd_01",
                    parentLoopId: null,
                    loopKind: "tdd",
                    orchestrationPattern: "interactive",
                    stage: committedIdleMode ? "commit" : "implement",
                    exitGateStatus: tddRedMode ? "failed" : "passed",
                    startedAt: 1700000001000,
                    endedAt: 1700000017000,
                    durationMs: 16000,
                  },
                ],
              },
            ],
          },
        ),
      stageHandoffHandler: async () => ({
        ok: true,
        project_id: "prj_alpha_12345678",
        handoff_id: "ho_live_1",
        packet: null,
        manifest_markdown: "# Handoff Manifest\n\n## Verified State\n- Green build\n\n## Next Turn Draft\n\nFollow up on trajectory mentions",
        bundle_path: "/tmp/handoffs/ho_live_1/MANIFEST.md",
        attachments: [
          { sha256: "aaa", fileUri: "file:///tmp/valid.png", filename: "valid.png", mime: "image/png", exists: true, supported: true },
          { sha256: "bbb", fileUri: "file:///tmp/missing.png", filename: "missing.png", mime: "image/png", exists: false, supported: true },
          { sha256: "ccc", fileUri: "file:///tmp/archive.zip", filename: "archive.zip", mime: "application/zip", exists: true, supported: false },
        ],
        successor_run_id: "run_succ_1",
        supersedes_run_id: "run_opencode_active01",
      }),
    })

    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(host.ctx)
    })
    await flushMicrotasks()

    const pill = host.getRegistrations("composer-pill")[0] as {
      show: (input: { session: unknown; screen: unknown }) => { label: string; tone: string } | undefined
      menu: (input: { session: unknown; screen: unknown; close: () => void }) => MiniNode
    }

    // 1. Mid-burst TDD red suppresses split suggestion
    tddRedMode = true
    host.emitHubUpdated("delta")
    await flushMicrotasks()
    expect(pill.show({ session: host.sessionObj, screen: host.screenObj })).toBeUndefined()

    // 2. PRECEDENT_INVALIDATED via slim hub.active_staleness fires strong_split
    tddRedMode = false
    stalenessVerdict = "PRECEDENT_INVALIDATED"
    host.emitHubUpdated("commit")
    await flushMicrotasks()
    const view = pill.show({ session: host.sessionObj, screen: host.screenObj })
    expect(view).toBeDefined()
    expect(view?.tone).toBe("danger")

    // 3. Render pill menu -> Continue Here preserves multi-line Markdown (sanitizeHumanMarkdown) + focuses composer
    let menuClosed = false
    const menuRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () =>
          pill.menu({
            session: host.sessionObj,
            screen: host.screenObj,
            close: () => {
              menuClosed = true
            },
          }) as unknown as import("solid-js").JSX.Element,
        menuRoot as unknown as Element,
      )
    })
    expect(queryByTestId(menuRoot, "pill-unsent-image-notice")).toBeDefined()

    clickElement(doc, queryByTestId(menuRoot, "pill-continue-attach")!)
    expect(host.attachedParts.length).toBe(1)
    expect(String(host.attachedParts[0]!.subject)).toContain("\n")
    expect(host.getComposerFocusCount()).toBe(1)
    expect(menuClosed).toBe(true)

    // 4. Split + Bundle Handoff preserves raw-Markdown MANIFEST (no duplicate draftText) + filters FileAttachment[]
    clickElement(doc, queryByTestId(menuRoot, "pill-send-fresh")!)
    await flushMicrotasks()
    expect(host.sessionPrompts.length).toBe(1)
    const sentPrompt = host.sessionPrompts[0]!
    expect(sentPrompt.text).toContain("# Handoff Manifest\n\n## Verified State")
    expect(sentPrompt.text.match(/Follow up on trajectory mentions/g)?.length).toBe(1)
    expect(sentPrompt.files).toEqual([
      { uri: "file:///tmp/valid.png", source: { type: "uri", uri: "file:///tmp/valid.png" }, name: "valid.png" },
    ])
    expect(host.screenObj.composer.text()).toBe("")

    // 5. Signal 1 (COMMIT_STAGE_CLOSED) fires cleanly on completed trajectory with commit & verified gate
    stalenessVerdict = "VALID"
    committedIdleMode = true
    host.emitHubUpdated("commit")
    await flushMicrotasks()
    expect(pill.show({ session: host.sessionObj, screen: host.screenObj })).toBeDefined()
  })

  test("E46-05 remediation: cross-session & cross-repo .latest non-bleed, late-resolving signal.aborted guard, blank-session cross-repo isolation, and cross-session action banner isolation", async () => {
    const { plugin, solid, solidWeb, doc } = await loadGuiPluginInSandbox()
    let holdAlphaRefresh = false
    let resolveHubAStale: ((h: HubResponse) => void) | null = null
    let resolveTrajAStale: ((t: SessionTrajectoryResponse) => void) | null = null
    const staleSignals: { hub?: AbortSignal; traj?: AbortSignal } = {}
    let resolveHubB: ((h: HubResponse) => void) | null = null
    let resolveTrajB: ((t: SessionTrajectoryResponse) => void) | null = null
    let rejectRunCheckA: ((err: Error) => void) | null = null

    const host = createFakeHost(solid, {
      sessionId: "ses_A",
      directory: "/workspace/alpha-repo",
      hubHandler: async (input, callOpts) => {
        const pid = typeof input === "string" ? input : input && typeof input === "object" ? input.projectId : undefined
        if (host.sessionObj.directory === "/workspace/beta-repo" || pid === "prj_beta") {
          return await new Promise<HubResponse>((resolve) => {
            resolveHubB = resolve
          })
        }
        if (holdAlphaRefresh) {
          staleSignals.hub = callOpts?.signal
          return await new Promise<HubResponse>((resolve) => {
            resolveHubAStale = resolve
          })
        }
        return makeDefaultHub({
          active_staleness: {
            verdict: "PRECEDENT_INVALIDATED",
            reason: "Alpha precedent invalidated",
            newer_commits: 3,
            freshness_pill: "Precedent invalidated",
            affected_run_ids: [],
          },
          receipt_health: { status: "stale", outcome: "pass", freshness: "stale_by_edit", dominantScope: "targeted_test", gitHeadSha: "abc1234" },
          closeout_gate: { passed: false, verified: false, reason: "Stale" },
        })
      },
      trajectoryHandler: async (input, callOpts) => {
        if (input.sessionId === "ses_B") {
          return await new Promise<SessionTrajectoryResponse>((resolve) => {
            resolveTrajB = resolve
          })
        }
        if (holdAlphaRefresh) {
          staleSignals.traj = callOpts?.signal
          return await new Promise<SessionTrajectoryResponse>((resolve) => {
            resolveTrajAStale = resolve
          })
        }
        return makeDefaultTrajectoryResponse(
          { session_id: "ses_A" },
          { sessionId: "ses_A", runId: "run_alpha_A", title: "Alpha Exclusive Title" },
        )
      },
      impactedTestsHandler: async () =>
        await new Promise<RunImpactedTestsResponse>((_resolve, reject) => {
          rejectRunCheckA = reject
        }),
    })

    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(host.ctx)
    })

    const panelDef = host.getRegistrations("panel")[0] as { render: (p: { session: unknown; screen: unknown }) => MiniNode }
    const panelRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => panelDef.render({ session: host.sessionObj, screen: host.screenObj }) as unknown as import("solid-js").JSX.Element,
        panelRoot as unknown as Element,
      )
    })
    await flushMicrotasks()
    expect(collectText(panelRoot)).toContain("Alpha Exclusive Title")

    // Queue a pending ses_A refresh (resolveHubAStale / resolveTrajAStale) + slow [Run Checks] BEFORE switching to ses_B
    holdAlphaRefresh = true
    host.emitHubUpdated("delta")
    await flushMicrotasks(2)
    expect(resolveHubAStale).not.toBeNull()
    expect(resolveTrajAStale).not.toBeNull()
    expect(staleSignals.hub?.aborted).toBe(false)
    expect(staleSignals.traj?.aborted).toBe(false)

    clickElement(doc, queryByTestId(panelRoot, "btn-run-checks")!)
    await flushMicrotasks(2)
    expect(rejectRunCheckA).not.toBeNull()

    // Switch to Repo B / Session B while its fetches are still pending -> aborts pending ses_A fetches
    host.setActiveDirectory("/workspace/beta-repo")
    host.setActiveSessionId("ses_B")
    await flushMicrotasks(2)
    expect(staleSignals.hub?.aborted).toBe(true)
    expect(staleSignals.traj?.aborted).toBe(true)

    // MUST NOT bleed Alpha's trajectory or Alpha's hub into Session B while B is loading
    expect(collectText(panelRoot)).not.toContain("Alpha Exclusive Title")
    const pill = host.getRegistrations("composer-pill")[0] as {
      show: (input: { session: unknown; screen: unknown }) => { label: string; tone: string } | undefined
    }
    expect(pill.show({ session: host.sessionObj, screen: host.screenObj })).toBeUndefined()

    // Failing [Run Checks] started on ses_A MUST NOT render an error banner on ses_B
    rejectRunCheckA!(new Error("Bearer secret_token_99999999 /Users/alice/alpha failed"))
    await flushMicrotasks()
    expect(queryByTestId(panelRoot, "trajectory-action-error")).toBeUndefined()
    expect(host.toastsShown.some((t) => (t.description ?? "").includes("secret_token_99999999"))).toBe(false)
    expect(host.toastsShown.some((t) => (t.description ?? "").includes("/Users/alice"))).toBe(false)

    // Resolve Repo B / Session B -> renders Beta cleanly
    resolveHubB!(
      makeDefaultHub({
        project: { project_id: "prj_beta", name: "beta-repo", canonical_root: "/workspace/beta-repo", default_branch: "main", last_head_sha: "def5678" },
      }),
    )
    resolveTrajB!(
      makeDefaultTrajectoryResponse(
        { project_id: "prj_beta", session_id: "ses_B" },
        { projectId: "prj_beta", sessionId: "ses_B", runId: "run_beta_B", title: "Beta Exclusive Title" },
      ),
    )
    await flushMicrotasks()
    expect(collectText(panelRoot)).toContain("Beta Exclusive Title")
    expect(collectText(panelRoot)).not.toContain("Alpha Exclusive Title")

    // Late-resolving aborted ses_A promises MUST NOT pollute Beta's DOM, composer pill, or cached ses_A state
    resolveHubAStale!(
      makeDefaultHub({
        project: { project_id: "prj_stale_alpha", name: "stale-alpha", canonical_root: "/workspace/alpha-repo", default_branch: "main", last_head_sha: "bad0000" },
        active_staleness: {
          verdict: "PRECEDENT_INVALIDATED",
          reason: "Late aborted alpha staleness",
          newer_commits: 9,
          freshness_pill: "Precedent invalidated",
          affected_run_ids: [],
        },
      }),
    )
    resolveTrajAStale!(
      makeDefaultTrajectoryResponse(
        { project_id: "prj_stale_alpha", session_id: "ses_A" },
        { projectId: "prj_stale_alpha", sessionId: "ses_A", runId: "run_alpha_stale", title: "Late Aborted Alpha Polluter" },
      ),
    )
    await flushMicrotasks()
    expect(collectText(panelRoot)).toContain("Beta Exclusive Title")
    expect(collectText(panelRoot)).not.toContain("Late Aborted Alpha Polluter")
    expect(pill.show({ session: host.sessionObj, screen: host.screenObj })).toBeUndefined()

    // Switch back to ses_A while its fresh fetch is pending -> aborted polluter MUST NOT have entered trajectoryBySession cache
    resolveHubAStale = null
    resolveTrajAStale = null
    host.setActiveDirectory("/workspace/alpha-repo")
    host.setActiveSessionId("ses_A")
    await flushMicrotasks(2)
    expect(collectText(panelRoot)).toContain("Alpha Exclusive Title")
    expect(collectText(panelRoot)).not.toContain("Late Aborted Alpha Polluter")

    // Blank sessions (session.id === "") across /workspace/alpha-repo and /workspace/beta-repo MUST NEVER bleed trajectory caches
    let resolveBetaBlankTraj: ((t: SessionTrajectoryResponse) => void) | null = null
    let resolveBetaBlankHub: ((h: HubResponse) => void) | null = null
    const blankHost = createFakeHost(solid, {
      sessionId: "",
      directory: "/workspace/alpha-repo",
      hubHandler: async () => {
        if (blankHost.sessionObj.directory === "/workspace/beta-repo") {
          return await new Promise<HubResponse>((resolve) => {
            resolveBetaBlankHub = resolve
          })
        }
        return makeDefaultHub({
          project: { project_id: "prj_alpha", name: "alpha-repo", canonical_root: "/workspace/alpha-repo", default_branch: "main", last_head_sha: "aaa1111" },
          active_staleness: {
            verdict: "PRECEDENT_INVALIDATED",
            reason: "Alpha blank staleness",
            newer_commits: 4,
            freshness_pill: "Precedent invalidated",
            affected_run_ids: [],
          },
        })
      },
      trajectoryHandler: async (input) => {
        if (input.directory === "/workspace/beta-repo") {
          return await new Promise<SessionTrajectoryResponse>((resolve) => {
            resolveBetaBlankTraj = resolve
          })
        }
        return {
          ok: true,
          daemonStatus: "running",
          state: "blank",
          project_id: "prj_alpha",
          session_id: "",
          trajectory: null,
          pulse: {
            repoName: "Alpha Blank Repo",
            branch: "main",
            headSha: "aaa111122223333",
            shortSha: "aaa1111",
            verificationLabel: "Verified @ aaa1111",
            verificationTone: "ok",
            materialDirtyCount: 0,
            activeRunCount: 0,
          },
          recent_sessions: [
            {
              ...makeDefaultRecentSessions()[0]!,
              runId: "run_alpha_blank_1",
              sessionId: "ses_alpha_blank_1",
              title: "Alpha Blank Recent Work",
            },
          ],
          canvas: null,
        }
      },
    })

    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(blankHost.ctx)
    })
    const blankPanelDef = blankHost.getRegistrations("panel")[0] as { render: (p: { session: unknown; screen: unknown }) => MiniNode }
    const blankRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => blankPanelDef.render({ session: blankHost.sessionObj, screen: blankHost.screenObj }) as unknown as import("solid-js").JSX.Element,
        blankRoot as unknown as Element,
      )
    })
    await flushMicrotasks()
    expect(collectText(blankRoot)).toContain("Alpha Blank Repo")
    expect(collectText(blankRoot)).toContain("Alpha Blank Recent Work")

    // Switch to blank draft in /workspace/beta-repo while Beta fetches are pending
    blankHost.setActiveDirectory("/workspace/beta-repo")
    await flushMicrotasks(2)
    expect(resolveBetaBlankTraj).not.toBeNull()
    expect(resolveBetaBlankHub).not.toBeNull()
    expect(collectText(blankRoot)).not.toContain("Alpha Blank Repo")
    expect(collectText(blankRoot)).not.toContain("Alpha Blank Recent Work")
    const blankPill = blankHost.getRegistrations("composer-pill")[0] as {
      show: (input: { session: unknown; screen: unknown }) => { label: string; tone: string } | undefined
    }
    expect(blankPill.show({ session: blankHost.sessionObj, screen: blankHost.screenObj })).toBeUndefined()

    // Resolve Beta blank draft -> renders Beta cleanly without Alpha bleed
    resolveBetaBlankHub!(
      makeDefaultHub({
        project: { project_id: "prj_beta", name: "beta-repo", canonical_root: "/workspace/beta-repo", default_branch: "main", last_head_sha: "bbb2222" },
      }),
    )
    resolveBetaBlankTraj!({
      ok: true,
      daemonStatus: "running",
      state: "blank",
      project_id: "prj_beta",
      session_id: "",
      trajectory: null,
      pulse: {
        repoName: "Beta Blank Repo",
        branch: "main",
        headSha: "bbb222233334444",
        shortSha: "bbb2222",
        verificationLabel: "Verified @ bbb2222",
        verificationTone: "ok",
        materialDirtyCount: 0,
        activeRunCount: 0,
      },
      recent_sessions: [
        {
          ...makeDefaultRecentSessions()[0]!,
          runId: "run_beta_blank_1",
          sessionId: "ses_beta_blank_1",
          title: "Beta Blank Recent Work",
        },
      ],
      canvas: null,
    })
    await flushMicrotasks()
    expect(collectText(blankRoot)).toContain("Beta Blank Repo")
    expect(collectText(blankRoot)).toContain("Beta Blank Recent Work")
    expect(collectText(blankRoot)).not.toContain("Alpha Blank Repo")
    expect(collectText(blankRoot)).not.toContain("Alpha Blank Recent Work")

    // Switch back to Alpha blank draft -> Alpha blank cache preserved cleanly without Beta bleed
    blankHost.setActiveDirectory("/workspace/alpha-repo")
    await flushMicrotasks()
    expect(collectText(blankRoot)).toContain("Alpha Blank Repo")
    expect(collectText(blankRoot)).toContain("Alpha Blank Recent Work")
    expect(collectText(blankRoot)).not.toContain("Beta Blank Repo")
    expect(collectText(blankRoot)).not.toContain("Beta Blank Recent Work")
  })

  test("E46-05 remediation: TrajectoryTab resets on session switch, caps reassign candidates to 2 & rejects stale target, filters active_staleness by affected_run_ids, and shows orchestrationPattern", async () => {
    const { plugin, solid, solidWeb, doc } = await loadGuiPluginInSandbox()
    const reassignCalls: ReassignWorkstreamInput[] = []
    let candidateList = ["ws_1", "ws_2", "ws_3"]
    let affectedRunIds = ["run_unrelated_99"]

    const host = createFakeHost(solid, {
      sessionId: "ses_traj_1",
      hubHandler: async () =>
        makeDefaultHub({
          active_staleness: {
            verdict: "PRECEDENT_INVALIDATED",
            reason: "Precedent invalidated by external edit",
            newer_commits: 2,
            freshness_pill: "Precedent invalidated",
            affected_run_ids: affectedRunIds,
          },
        }),
      trajectoryHandler: async (input) =>
        makeDefaultTrajectoryResponse(
          { session_id: input.sessionId },
          {
            sessionId: input.sessionId,
            runId: input.sessionId === "ses_traj_1" ? "run_opencode_active01" : "run_opencode_active02",
            assignmentState: "ambiguous",
            candidateWorkstreamIds: candidateList,
          },
        ),
      reassignWorkstreamHandler: async (input) => {
        reassignCalls.push(input)
        return { ok: true, project_id: input.projectId, run_id: input.runId, workstream_id: input.targetWorkstreamId }
      },
    })

    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(host.ctx)
    })

    const panelDef = host.getRegistrations("panel")[0] as { render: (p: { session: unknown; screen: unknown }) => MiniNode }
    const panelRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => panelDef.render({ session: host.sessionObj, screen: host.screenObj }) as unknown as import("solid-js").JSX.Element,
        panelRoot as unknown as Element,
      )
    })
    await flushMicrotasks()

    // 1. Unrelated affected_run_ids MUST NOT taint current session status badge
    const badge = queryByTestId(panelRoot, "trajectory-status-badge")!
    expect(badge.getAttribute("data-tone")).toBe("ok")
    expect(badge.textContent).not.toContain("Precedent invalidated")

    // 2. Foreign bridge run ID in affected_run_ids DOES taint current session status badge
    affectedRunIds = ["run_ag_foreign01"]
    host.emitHubUpdated("commit")
    await flushMicrotasks()
    expect(queryByTestId(panelRoot, "trajectory-status-badge")!.getAttribute("data-tone")).toBe("error")
    expect(queryByTestId(panelRoot, "trajectory-status-badge")!.textContent).toContain("Precedent invalidated")

    // 3. Candidates capped to max 2; stale selection auto-recovers when candidate list changes
    const sel = queryByTestId(panelRoot, "trajectory-reassign-select")!
    const opts = queryAll(sel, (el) => el.tagName === "OPTION")
    expect(opts.map((o) => o.value)).toEqual(["ws_1", "ws_2"])
    changeSelect(sel, "ws_2")

    candidateList = ["ws_3", "ws_4"]
    host.emitHubUpdated("workstream")
    await flushMicrotasks()
    clickElement(doc, queryByTestId(panelRoot, "btn-reassign-workstream")!)
    await flushMicrotasks()
    expect(reassignCalls[0]?.targetWorkstreamId).toBe("ws_3")

    // 4. Expand turn -> shows orchestrationPattern ("interactive"); switching session resets disclosures
    clickElement(doc, queryByTestId(panelRoot, "turn-toggle-1")!)
    clickElement(doc, queryByTestId(panelRoot, "trajectory-related-toggle")!)
    await flushMicrotasks()
    expect(queryByTestId(panelRoot, "turn-detail-1")!.textContent).toContain("interactive")
    expect(queryByTestId(panelRoot, "trajectory-related-list")).toBeDefined()

    host.setActiveSessionId("ses_traj_2")
    await flushMicrotasks()
    expect(queryByTestId(panelRoot, "turn-detail-1")).toBeUndefined()
    expect(queryByTestId(panelRoot, "trajectory-related-list")).toBeUndefined()
  })

  test("E46-05 remediation: BlankSessionView out-of-order search race safety + session reset, CanvasTab statusTone/endedAt/leaf-expandability/right-click & pointercancel cleanup, and Continue Here secret scrubbing", async () => {
    const { plugin, solid, solidWeb, doc, win } = await loadGuiPluginInSandbox()
    let mode: "blank" | "active" = "blank"
    let resolveSlowSearch: ((res: RecentHumanSessionsResponse) => void) | null = null

    const failingRecent: RecentHumanSessionDto = {
      ...makeDefaultRecentSessions()[0]!,
      runId: "run_failed_recent",
      sessionId: "ses_failed_recent",
      title: "Failing verification session",
      status: "completed",
      verificationStatus: "Failed (full_gate)",
      verificationTone: "error",
      startedAt: 1700000000000,
      endedAt: 1700000090000,
      durationMs: 90000,
    }
    const fastRecent: RecentHumanSessionDto = {
      ...makeDefaultRecentSessions()[0]!,
      runId: "run_fast_hit",
      sessionId: "ses_fast_hit",
      title: "Fast search match",
    }
    const slowRecent: RecentHumanSessionDto = {
      ...makeDefaultRecentSessions()[0]!,
      runId: "run_slow_stale",
      sessionId: "ses_slow_stale",
      title: "Stale slow match",
    }

    const host = createFakeHost(solid, {
      sessionId: "ses_blank_race_1",
      initialDraftText: "Continue after Authorization: Bearer secret_leak_token_8888888 in /Users/alice/proj/app.ts",
      hubHandler: async () =>
        makeDefaultHub({
          active_staleness: {
            verdict: "PRECEDENT_INVALIDATED",
            reason: "Stale",
            newer_commits: 3,
            freshness_pill: "Precedent invalidated",
            affected_run_ids: [],
          },
        }),
      trajectoryHandler: async (input) => {
        if (mode === "blank") {
          return makeDefaultTrajectoryResponse({
            state: "blank",
            session_id: input.sessionId,
            trajectory: null,
            recent_sessions: [failingRecent],
          })
        }
        return makeDefaultTrajectoryResponse(
          { session_id: input.sessionId },
          {
            sessionId: input.sessionId,
            turns: [
              makeDefaultTrajectoryDto().turns[0]!,
              {
                ...makeDefaultTrajectoryDto().turns[0]!,
                turnId: "turn_leaf_02",
                turnSeq: 2,
                promptHeadline: "Leaf turn without subagents",
                subagents: [],
                counts: { commits: 0, files: 1, subagents: 0 },
              },
            ],
          },
        )
      },
      recentSessionsHandler: async (input) => {
        if (input.query === "slow") {
          return await new Promise<RecentHumanSessionsResponse>((resolve) => {
            resolveSlowSearch = resolve
          })
        }
        return { ok: true, daemonStatus: "running", project_id: "prj_alpha_12345678", sessions: [fastRecent], total: 1 }
      },
    })

    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(host.ctx)
    })

    const panelDef = host.getRegistrations("panel")[0] as { render: (p: { session: unknown; screen: unknown }) => MiniNode }
    const panelRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => panelDef.render({ session: host.sessionObj, screen: host.screenObj }) as unknown as import("solid-js").JSX.Element,
        panelRoot as unknown as Element,
      )
    })
    await flushMicrotasks()

    // 1. Out-of-order async search race safety in BlankSessionView
    const searchInput = queryByTestId(panelRoot, "recent-sessions-search")!
    inputElement(doc, searchInput, "slow")
    await flushMicrotasks(2)
    expect(resolveSlowSearch).not.toBeNull()
    inputElement(doc, searchInput, "fast")
    await flushMicrotasks()
    expect(queryByTestId(panelRoot, "recent-session-run_fast_hit")).toBeDefined()

    resolveSlowSearch!({ ok: true, daemonStatus: "running", project_id: "prj_alpha_12345678", sessions: [slowRecent], total: 1 })
    await flushMicrotasks()
    expect(queryByTestId(panelRoot, "recent-session-run_fast_hit")).toBeDefined()
    expect(queryByTestId(panelRoot, "recent-session-run_slow_stale")).toBeUndefined()

    // 2. Switch to 2:Map in blank mode -> node.statusTone ("error") preserved despite status "completed", and endedAt shown
    clickElement(doc, queryByTestId(panelRoot, "tab-btn-map")!)
    await flushMicrotasks()
    const failNode = queryByTestId(panelRoot, "canvas-node-session:run_failed_recent")!
    expect(failNode.getAttribute("data-tone")).toBe("error")
    clickElement(doc, failNode)
    await flushMicrotasks()
    expect(queryByTestId(panelRoot, "inspector-status-badge")!.getAttribute("data-tone")).toBe("error")
    expect(queryByTestId(panelRoot, "inspector-timing")!.textContent).toContain("→")

    // 3. Canvas pointer drag: right-click ignored, left-click attaches window listeners, pointercancel cleans up completely
    const viewport = queryByTestId(panelRoot, "canvas-viewport")!
    dispatchDomEvent(doc, viewport, "pointerdown", { button: 2, clientX: 50, clientY: 50 })
    expect(viewport.getAttribute("data-dragging")).toBe("false")
    expect(win.listenerCount()).toBe(0)

    dispatchDomEvent(doc, viewport, "pointerdown", { button: 0, clientX: 50, clientY: 50 })
    expect(viewport.getAttribute("data-dragging")).toBe("true")
    expect(win.listenerCount("pointermove")).toBe(1)
    expect(win.listenerCount("pointercancel")).toBe(1)
    win.dispatchEvent({ type: "pointermove", clientX: 80, clientY: 95 })
    expect(queryByTestId(panelRoot, "canvas-transform")!.style.cssText).toContain("translate(46px, 61px)")
    win.dispatchEvent({ type: "pointercancel" })
    expect(viewport.getAttribute("data-dragging")).toBe("false")
    expect(win.listenerCount()).toBe(0)

    // 4. Active mode Expand Active: only turns with subagents show +/- toggle, never leaf turns or root
    mode = "active"
    host.setActiveSessionId("ses_active_map_2")
    await flushMicrotasks()
    clickElement(doc, queryByTestId(panelRoot, "tab-btn-map")!)
    await flushMicrotasks()
    clickElement(doc, queryByTestId(panelRoot, "canvas-expand-active-btn")!)
    await flushMicrotasks()
    expect(queryByTestId(panelRoot, "canvas-toggle-turn:turn_01")).toBeDefined()
    expect(queryByTestId(panelRoot, "canvas-toggle-turn:turn_leaf_02")).toBeUndefined()
    expect(queryByTestId(panelRoot, "canvas-toggle-session:run_opencode_active01")).toBeUndefined()

    // 5. ComposerPill Continue Here scrubs Bearer token & /Users/<user>/ paths
    const pill = host.getRegistrations("composer-pill")[0] as {
      menu: (input: { session: unknown; screen: unknown; close: () => void }) => MiniNode
    }
    const menuRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => pill.menu({ session: host.sessionObj, screen: host.screenObj, close: () => {} }) as unknown as import("solid-js").JSX.Element,
        menuRoot as unknown as Element,
      )
    })
    clickElement(doc, queryByTestId(menuRoot, "pill-continue-attach")!)
    expect(host.attachedParts.length).toBe(1)
    const subj = String(host.attachedParts[0]!.subject)
    expect(subj).not.toContain("secret_leak_token_8888888")
    expect(subj).not.toContain("/Users/alice")
  })

  test("Lane B (H1/M4/B2/M2/M5/L4): unregistered dir Refresh Atlas + non-bleed, idle hub dialog Up to date, ComposerPill draft/fallback scrubbing, SetupTab objectName + Wired (Project), and semantic CSS rules", async () => {
    const { plugin, solid, solidWeb, doc } = await loadGuiPluginInSandbox()
    const stageACalls: RunStageAInitInput[] = []
    const unregDir = "/tmp/brand-new-unregistered-repo"

    const host = createFakeHost(solid, {
      sessionId: "ses_unreg_1",
      directory: unregDir,
      initialDraftText: "Follow up after Authorization: Bearer sk_secret_live_9876543210 in /Users/bob/secret/app.ts",
      hubHandler: async () =>
        makeDefaultHub({
          projects: [
            {
              project_id: "prj_alpha_12345678",
              name: "alpha-repo",
              canonical_root: "/workspace/alpha-repo",
              default_branch: "main",
              head_sha: "abc1234",
              init_stage: "B_enriched",
              active_runs_count: 0,
              active_staleness: "Stale historical verdict",
            },
          ],
          active_count: 0,
          active_staleness: {
            verdict: "PRECEDENT_INVALIDATED",
            reason: "Historical alpha staleness",
            newer_commits: 4,
            freshness_pill: "Precedent invalidated · historical",
            affected_run_ids: [],
          },
        }),
      trajectoryHandler: async (input) => ({
        ok: true,
        daemonStatus: "running",
        state: "blank",
        project_id: "",
        session_id: input.sessionId,
        trajectory: null,
        pulse: {
          repoName: "brand-new-unregistered-repo",
          branch: null,
          headSha: null,
          shortSha: null,
          verificationLabel: "No receipt",
          verificationTone: "neutral",
          materialDirtyCount: 0,
          activeRunCount: 0,
        },
        recent_sessions: [],
        canvas: null,
      }),
      setupHandler: async () => ({
        ok: true,
        daemonStatus: "running",
        daemon: { pid: 123, port: 45123 },
        projects_count: 1,
        project: { project_id: "prj_alpha_12345678", init_stage: "B_enriched", canonical_root: "/workspace/alpha-repo" },
        harnesses: [
          { harness: "opencode", config_path: "/Users/dev/.config/opencode/opencode.json", exists: true, installed: true, wired: true },
          { harness: "cursor", config_path: `${unregDir}/.cursor/mcp.json`, exists: true, installed: true, wired: true },
        ],
        installed_harnesses: [
          { harness: "opencode", config_path: "/Users/dev/.config/opencode/opencode.json", exists: true, installed: true, wired: true },
          { harness: "cursor", config_path: `${unregDir}/.cursor/mcp.json`, exists: true, installed: true, wired: true },
        ],
        uninstalled_harnesses: [],
        embedder: { active_model: "fallback:local-dense-384", with_vec: 0, total_chunks: 0, onnx_available: false },
        acp_registry: { available: true, entry_count: 0, quarantined_count: 0, v1_verified_count: 0, entries: [] },
        skills: null,
        diagnostics: null,
      }),
      stageAHandler: async (input) => {
        stageACalls.push(input)
        return { ok: true, project_id: "prj_unreg_new", canonical_root: input.repoPath, name: "brand-new-unregistered-repo", modules: 1, commits_indexed: 1 }
      },
      ecosystemDiagnosticsHandler: async () => ({
        ok: true,
        healthy: false,
        total_objects: 25,
        checks: [{ objectName: "learned_pattern", code: "E4_MISSING_EDGE", detail: "Missing edge for learned_pattern" }],
        summary: "1 issue found",
        report: null,
      }),
      stageHandoffHandler: async () => {
        throw new Error("daemon handoff unavailable; force local fallback manifest")
      },
    })

    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(host.ctx)
    })

    const panelDef = host.getRegistrations("panel")[0] as { render: (p: { session: unknown; screen: unknown }) => MiniNode }
    const panelRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => panelDef.render({ session: host.sessionObj, screen: host.screenObj }) as unknown as import("solid-js").JSX.Element,
        panelRoot as unknown as Element,
      )
    })
    await flushMicrotasks()

    // 1. Unregistered dir must NOT trigger false ComposerPill staleness from unrelated prj_alpha
    const pill = host.getRegistrations("composer-pill")[0] as {
      show: (input: { session: unknown; screen: unknown }) => { label: string; tone: string } | undefined
      menu: (input: { session: unknown; screen: unknown; close: () => void }) => MiniNode
    }
    expect(pill.show({ session: host.sessionObj, screen: host.screenObj })).toBeUndefined()

    // 2. 3:Setup on unregistered dir -> [Refresh Atlas] targets session.directory (NOT /workspace/alpha-repo!), wiring scope distinguishes Global vs Project, and Doctor renders objectName
    clickElement(doc, queryByTestId(panelRoot, "tab-btn-setup")!)
    await flushMicrotasks()
    clickElement(doc, queryByTestId(panelRoot, "btn-stage-a-init")!)
    await flushMicrotasks()
    expect(stageACalls.length).toBe(1)
    expect(stageACalls[0]!.repoPath).toBe(unregDir)
    expect(stageACalls[0]!.projectId).toBeUndefined()

    expect(collectText(queryByTestId(panelRoot, "setup-harness-opencode")!)).toContain("Wired (Global)")
    expect(collectText(queryByTestId(panelRoot, "setup-harness-cursor")!)).toContain("Wired (Project)")

    clickElement(doc, queryByTestId(panelRoot, "setup-diagnostics-toggle")!)
    await flushMicrotasks()
    clickElement(doc, queryByTestId(panelRoot, "btn-ecosystem-diagnostics")!)
    await flushMicrotasks()
    expect(host.openedDialogs.length).toBe(1)
    const diagRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => host.openedDialogs[0]!.render({ close: () => {} }) as unknown as import("solid-js").JSX.Element,
        diagRoot as unknown as Element,
      )
    })
    await flushMicrotasks()
    const diagText = collectText(diagRoot)
    expect(diagText).toContain("learned_pattern")
    expect(diagText).not.toContain("E4_MISSING_EDGE")

    // 3. MultiProjectHubDialog: idle repo (0 active) renders "Up to date" even if hub.active_staleness or proj.active_staleness is stale
    const titlebar = host.getRegistrations("titlebar-item")[0] as () => { run: () => void }
    titlebar().run()
    expect(host.openedDialogs.length).toBe(2)
    const hubDialogRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => host.openedDialogs[1]!.render({ close: () => {} }) as unknown as import("solid-js").JSX.Element,
        hubDialogRoot as unknown as Element,
      )
    })
    await flushMicrotasks()
    const rowText = collectText(queryByTestId(hubDialogRoot, "dialog-project-prj_alpha_12345678")!)
    expect(rowText).toContain("0 active")
    expect(rowText).toContain("Up to date")
    expect(rowText).not.toContain("Precedent invalidated")
    expect(rowText).not.toContain("Stale historical verdict")

    // 4. ComposerPill: Open Fresh Draft AND Split + Bundle Handoff (local fallback manifest) scrub secrets & user home paths
    const menuRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => pill.menu({ session: host.sessionObj, screen: host.screenObj, close: () => {} }) as unknown as import("solid-js").JSX.Element,
        menuRoot as unknown as Element,
      )
    })
    clickElement(doc, queryByTestId(menuRoot, "pill-open-draft")!)
    expect(host.openedDrafts.length).toBe(1)
    expect(host.openedDrafts[0]!.prompt).not.toContain("sk_secret_live_9876543210")
    expect(host.openedDrafts[0]!.prompt).not.toContain("/Users/bob")

    clickElement(doc, queryByTestId(menuRoot, "pill-send-fresh")!)
    await flushMicrotasks()
    expect(host.sessionPrompts.length).toBe(1)
    expect(host.sessionPrompts[0]!.text).not.toContain("sk_secret_live_9876543210")
    expect(host.sessionPrompts[0]!.text).not.toContain("/Users/bob")

    // 5. styles.css defines semantic CSS rules for hm-canvas-edge, hm-traj-header, and hm-traj-meta
    const cssSrc = readFileSync(path.join(REPO_ROOT, "src/surfaces/lib/gui/styles.css"), "utf8")
    expect(cssSrc).toContain(".hm-canvas-edge {")
    expect(cssSrc).toContain(".hm-traj-header {")
    expect(cssSrc).toContain(".hm-traj-meta {")

    // 6. Nested repos: longest matching root prefix wins (prj_sub over prj_mono) in findProjectIdForDirectory / fetchHubDeduplicated
    const requestedHubIds: Array<string | null | undefined> = []
    const nestedHost = createFakeHost(solid, {
      sessionId: "ses_nested_sub",
      directory: "/workspace/mono/sub-repo/src",
      hubHandler: async (input) => {
        const pid = typeof input === "string" ? input : input && typeof input === "object" ? input.projectId : undefined
        requestedHubIds.push(pid)
        return makeDefaultHub({
          projects: [
            { project_id: "prj_mono", name: "mono", canonical_root: "/workspace/mono", default_branch: "main", head_sha: "1111111" },
            { project_id: "prj_sub", name: "sub-repo", canonical_root: "/workspace/mono/sub-repo", default_branch: "main", head_sha: "2222222" },
          ],
          project:
            pid === "prj_sub"
              ? { project_id: "prj_sub", name: "sub-repo", canonical_root: "/workspace/mono/sub-repo", default_branch: "main", last_head_sha: "2222222" }
              : { project_id: "prj_mono", name: "mono", canonical_root: "/workspace/mono", default_branch: "main", last_head_sha: "1111111" },
        })
      },
      trajectoryHandler: async () =>
        makeDefaultTrajectoryResponse({ project_id: "", state: "blank", trajectory: null }),
    })
    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(nestedHost.ctx)
    })
    await flushMicrotasks(6)
    expect(requestedHubIds).toContain("prj_sub")
    expect(requestedHubIds).not.toContain("prj_mono")
  })

  test("Final Polish #1: ComposerPill scrubs draftText BEFORE sending goal and draftText to ipc.stageHandoffPacket", async () => {
    const { plugin, solid, solidWeb, doc } = await loadGuiPluginInSandbox()
    const stagedPayloads: Array<Record<string, unknown>> = []
    const leakedSecret = "sk-live-composerSecret1234567890"
    const leakedHome = "/Users/charlie/secret-repo"
    const host = createFakeHost(solid, {
      sessionId: "ses_pill_scrub_1",
      directory: "/workspace/alpha-repo",
      initialDraftText: `Rotate ${leakedSecret} in ${leakedHome}/env.ts`,
      stageHandoffHandler: async (input) => {
        stagedPayloads.push(input as unknown as Record<string, unknown>)
        return {
          ok: true,
          handoff_id: "hb_scrub_01",
          packet: null,
          bundle_path: null,
          manifest_markdown: "# Scrubbed Handoff\n\nSafe body",
          attachments: [],
          successor_run_id: "run_ho_scrub01",
        }
      },
    })

    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(host.ctx)
    })
    await flushMicrotasks(6)

    const pill = host.getRegistrations("composer-pill")[0] as {
      menu: (input: { session: unknown; screen: unknown; close: () => void }) => MiniNode
    }
    const menuRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => pill.menu({ session: host.sessionObj, screen: host.screenObj, close: () => {} }) as unknown as import("solid-js").JSX.Element,
        menuRoot as unknown as Element,
      )
    })
    await flushMicrotasks(4)

    clickElement(doc, queryByTestId(menuRoot, "pill-send-fresh")!)
    await flushMicrotasks(6)

    expect(stagedPayloads.length).toBe(1)
    expect(String(stagedPayloads[0]!.goal ?? "")).not.toContain(leakedSecret)
    expect(String(stagedPayloads[0]!.goal ?? "")).not.toContain("/Users/charlie")
    expect(String(stagedPayloads[0]!.draftText ?? "")).not.toContain(leakedSecret)
    expect(String(stagedPayloads[0]!.draftText ?? "")).not.toContain("/Users/charlie")
  })

  test("Final Polish #4: GUI passes { directory } on initial getHub call and honors symlink-resolved project without wiping hub", async () => {
    const { plugin, solid } = await loadGuiPluginInSandbox()
    const seenHubInputs: Array<ProjectRefInput> = []
    const symlinkDir = "/tmp/symlink-to-alpha"
    const host = createFakeHost(solid, {
      sessionId: "ses_symlink_hub_1",
      directory: symlinkDir,
      hubHandler: async (input) => {
        seenHubInputs.push(input)
        return makeDefaultHub({
          project: {
            project_id: "prj_alpha_12345678",
            name: "alpha-repo",
            canonical_root: "/workspace/alpha-repo",
            resolved_directory: symlinkDir,
            default_branch: "main",
            last_head_sha: "abc1234",
          },
          active_count: 1,
          active_staleness: {
            verdict: "PRECEDENT_INVALIDATED",
            reason: "External commit invalidated active work",
            newer_commits: 2,
            freshness_pill: "Precedent invalidated",
            affected_run_ids: ["run_opencode_active01"],
          },
        })
      },
    })

    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(host.ctx)
    })
    await flushMicrotasks(6)

    expect(seenHubInputs.length).toBe(1)
    expect(seenHubInputs[0]).toEqual({ directory: symlinkDir, openDirectories: [symlinkDir] })
    const pill = host.getRegistrations("composer-pill")[0] as {
      show: (input: { session: unknown; screen: unknown }) => { label: string; tone: string } | undefined
    }
    expect(pill.show({ session: host.sessionObj, screen: host.screenObj })).toBeDefined()
  })

  test("GAP-03: MultiProjectHubDialog stopped/error states hide false 0-repo list, keep Add Repository Folder visible, handle non-Git guidance, and refresh after Start Daemon", async () => {
    const { plugin, solid, solidWeb, doc } = await loadGuiPluginInSandbox()
    let daemonRunning = false
    let startAttempts = 0
    let hubMode: "stopped" | "error" | "empty_running" | "populated_running" = "stopped"
    const pickedPaths: string[] = ["/tmp/not-a-git-folder"]
    const stageACalls: RunStageAInitInput[] = []

    const host = createFakeHost(solid, {
      desktop: true,
      mountedSession: false,
      desktopPickImpl: async () => [pickedPaths[0]!],
      initialBridgeState: {
        status: "stopped",
        repoCount: 0,
        runningCount: 0,
        attentionCount: 0,
        daemonPort: null,
        lastError: null,
        updatedAt: 1000,
      },
      hubHandler: async () => {
        if (hubMode === "stopped") {
          return makeDefaultHub({
            ok: false,
            daemonStatus: "stopped",
            error: "Daemon stopped",
            projects: [],
            project: null,
            worktrees: [],
          })
        }
        if (hubMode === "error") {
          throw new Error("RPC failed for Authorization: Bearer secret_hub_tok_999 at /Users/alice/private")
        }
        if (hubMode === "empty_running") {
          return makeDefaultHub({
            ok: true,
            daemonStatus: "running",
            projects: [],
            project: null,
            worktrees: [],
          })
        }
        return makeDefaultHub({
          ok: true,
          daemonStatus: "running",
        })
      },
      startDaemonHandler: async () => {
        startAttempts += 1
        if (startAttempts === 1) {
          return {
            ok: false,
            status: "error",
            port: null,
            pid: null,
            error: "Spawn failed with Bearer secret_start_tok_777 in /Users/alice/app",
          }
        }
        daemonRunning = true
        hubMode = "populated_running"
        host.setBridgeState({
          status: "running",
          repoCount: 1,
          runningCount: 1,
          attentionCount: 0,
          daemonPort: 45123,
          lastError: null,
          updatedAt: 2000,
        })
        return { ok: true, status: "running", port: 45123, pid: 4321 }
      },
      stageAHandler: async (input) => {
        stageACalls.push(input)
        return { ok: false, error: "NotAGitRepoError: /tmp/not-a-git-folder is not a git repository" }
      },
    })

    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(host.ctx)
    })

    const titlebar = host.getRegistrations("titlebar-item")[0] as () => { run: () => void }
    titlebar().run()
    expect(host.openedDialogs.length).toBe(1)

    const dialogRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => host.openedDialogs[0]!.render({ close: () => {} }) as unknown as import("solid-js").JSX.Element,
        dialogRoot as unknown as Element,
      )
    })
    await flushMicrotasks()

    // 1. Daemon stopped: MUST NOT lie Registered Repositories (0) or "No repositories registered yet", MUST show stopped card + Add Repository Folder
    const stoppedText = collectText(dialogRoot)
    expect(queryByTestId(dialogRoot, "dialog-daemon-off")).toBeDefined()
    expect(queryByTestId(dialogRoot, "dialog-pick-folder")).toBeDefined()
    expect(stoppedText).not.toContain("Registered Repositories (0)")
    expect(stoppedText).not.toContain("No repositories registered yet")
    expect(stoppedText).toContain("stopped")

    // 2. Clicking Add Repository Folder while stopped invokes runStageAInit and renders actionable non-Git guidance
    clickElement(doc, queryByTestId(dialogRoot, "dialog-pick-folder")!)
    await flushMicrotasks()
    expect(stageACalls.length).toBe(1)
    expect(stageACalls[0]!.repoPath).toBe("/tmp/not-a-git-folder")
    const nonGitErr = queryByTestId(dialogRoot, "dialog-action-error")
    expect(nonGitErr).toBeDefined()
    expect(collectText(nonGitErr!)).toContain("Selected folder is not inside a Git repository")

    // 3. Start Daemon failure surfaces scrubbed error in dialog-action-error
    clickElement(doc, queryByTestId(dialogRoot, "dialog-start-daemon-btn")!)
    await flushMicrotasks()
    const startErr = collectText(queryByTestId(dialogRoot, "dialog-action-error")!)
    expect(startErr).not.toContain("secret_start_tok_777")
    expect(startErr).not.toContain("/Users/alice")
    expect(daemonRunning).toBe(false)

    // 4. Start Daemon success refreshes hub automatically and displays registered repositories
    clickElement(doc, queryByTestId(dialogRoot, "dialog-start-daemon-btn")!)
    await flushMicrotasks()
    expect(daemonRunning).toBe(true)
    expect(queryByTestId(dialogRoot, "dialog-daemon-off")).toBeUndefined()
    expect(queryByTestId(dialogRoot, "dialog-project-prj_alpha_12345678")).toBeDefined()
    expect(collectText(dialogRoot)).toContain("Registered Repositories (1)")

    // 5. RPC error state hides Registered Repositories (0) and renders scrubbed error + Retry
    hubMode = "error"
    host.emitHubUpdated("refresh")
    await flushMicrotasks()
    const errText = collectText(dialogRoot)
    const errBanner = queryByTestId(dialogRoot, "dialog-error-banner")
    expect(errBanner).toBeDefined()
    expect(collectText(errBanner!)).not.toContain("secret_hub_tok_999")
    expect(collectText(errBanner!)).not.toContain("/Users/alice")
    expect(errText).not.toContain("Registered Repositories (0)")
    expect(errText).not.toContain("No repositories registered yet")
    expect(queryByTestId(dialogRoot, "dialog-pick-folder")).toBeDefined()

    // 6. Retry into running + 0 repos shows honest Registered Repositories (0)
    hubMode = "empty_running"
    clickElement(doc, queryByTestId(dialogRoot, "dialog-retry-btn")!)
    await flushMicrotasks()
    const emptyText = collectText(dialogRoot)
    expect(queryByTestId(dialogRoot, "dialog-error-banner")).toBeUndefined()
    expect(emptyText).toContain("Registered Repositories (0)")
    expect(emptyText).toContain("No repositories registered yet")
  })

  test("GAP-03: gui.tsx and MultiProjectHubDialog collect .canonical, .sandboxes, and .worktree from server.data.project.list() plus sessions into openDirectories (deduped, <= 16)", async () => {
    const { plugin, solid, solidWeb } = await loadGuiPluginInSandbox()
    const hubInputs: ProjectRefInput[] = []
    const manyProjects: Array<Record<string, unknown>> = [
      { id: "p_1", canonical: "/workspace/sidebar-canonical/", sandboxes: ["/workspace/sidebar-sandbox-1", "/", ""] },
      { id: "p_2", worktree: "/workspace/sidebar-worktree", sandboxes: ["/workspace/sidebar-canonical"] },
    ]
    for (let i = 0; i < 20; i += 1) {
      manyProjects.push({ id: `p_extra_${i}`, canonical: `/workspace/extra-proj-${i}`, sandboxes: [] })
    }

    const host = createFakeHost(solid, {
      desktop: true,
      sessionId: "ses_sidebar_1",
      directory: "/workspace/alpha-repo",
      serverProjects: manyProjects,
      extraSessions: [
        { key: "sidecar\nses_bg_2", id: "ses_bg_2", location: { directory: "/workspace/bg-session-repo" } },
      ],
      hubHandler: async (input) => {
        hubInputs.push(input)
        return makeDefaultHub()
      },
    })

    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(host.ctx)
    })
    await flushMicrotasks(6)

    // 1. gui.tsx sharedHubState forwarded directory + openDirectories (deduped, non-root, capped <= 16)
    expect(hubInputs.length).toBeGreaterThanOrEqual(1)
    const firstGuiInput = hubInputs[0] as { directory?: string; openDirectories?: string[] }
    expect(firstGuiInput.directory).toBe("/workspace/alpha-repo")
    expect(Array.isArray(firstGuiInput.openDirectories)).toBe(true)
    expect(firstGuiInput.openDirectories!.length).toBe(16)
    expect(firstGuiInput.openDirectories).toContain("/workspace/alpha-repo")
    expect(firstGuiInput.openDirectories).toContain("/workspace/sidebar-canonical")
    expect(firstGuiInput.openDirectories).toContain("/workspace/sidebar-sandbox-1")
    expect(firstGuiInput.openDirectories).toContain("/workspace/sidebar-worktree")
    expect(firstGuiInput.openDirectories).not.toContain("/")
    expect(firstGuiInput.openDirectories).not.toContain("")
    expect(new Set(firstGuiInput.openDirectories!).size).toBe(firstGuiInput.openDirectories!.length)

    // 2. MultiProjectHubDialog also forwards active directory + openDirectories on open
    const beforeDialog = hubInputs.length
    const titlebar = host.getRegistrations("titlebar-item")[0] as () => { run: () => void }
    titlebar().run()
    const dialogRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => host.openedDialogs[0]!.render({ close: () => {} }) as unknown as import("solid-js").JSX.Element,
        dialogRoot as unknown as Element,
      )
    })
    await flushMicrotasks(6)
    expect(hubInputs.length).toBeGreaterThan(beforeDialog)
    const dialogInput = hubInputs[beforeDialog] as { directory?: string; openDirectories?: string[] }
    expect(dialogInput.directory).toBe("/workspace/alpha-repo")
    expect(dialogInput.openDirectories).toContain("/workspace/sidebar-canonical")
    expect(dialogInput.openDirectories).toContain("/workspace/sidebar-sandbox-1")
    expect(dialogInput.openDirectories).toContain("/workspace/sidebar-worktree")
    expect(dialogInput.openDirectories!.length).toBeLessThanOrEqual(16)
  })

  test("GAP-03: SetupTab renders safely without throwing when installed_harnesses, uninstalled_harnesses, harnesses, acp_registry, or skills.skills are undefined", async () => {
    const { plugin, solid, solidWeb, doc } = await loadGuiPluginInSandbox()
    const host = createFakeHost(solid, {
      setupHandler: async () =>
        ({
          ok: true,
          daemonStatus: "running",
          daemon: null,
          projects_count: 0,
          project: null,
          embedder: null,
          skills: { scope: "global", installed: false, up_to_date: false, skills_count: 0 },
        }) as unknown as SetupReadinessResponse,
    })

    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(host.ctx)
    })

    const panelDef = host.getRegistrations("panel")[0] as { render: (p: { session: unknown; screen: unknown }) => MiniNode }
    const panelRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => panelDef.render({ session: host.sessionObj, screen: host.screenObj }) as unknown as import("solid-js").JSX.Element,
        panelRoot as unknown as Element,
      )
    })
    await flushMicrotasks()

    clickElement(doc, queryByTestId(panelRoot, "tab-btn-setup")!)
    await flushMicrotasks()

    const setupText = collectText(queryByTestId(panelRoot, "setup-tab-body")!)
    expect(setupText).toContain("Installed Harnesses (0)")
    expect(setupText).toContain("ACP Agent Catalog (0)")
    expect(setupText).toContain("Not installed")
  })

  test("GAP-03 remediation: pickAndInitFolder scrubs rejection without unhandledRejection, suppresses double-click while pending, clears busy on cancel/whitespace, and guards unmount", async () => {
    const { plugin, solid, solidWeb, doc } = await loadGuiPluginInSandbox()
    const stageACalls: RunStageAInitInput[] = []
    let pickCalls = 0
    let activePickImpl: () => Promise<string[]> = async () => []

    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason)
    }
    process.on("unhandledRejection", onUnhandled)

    try {
      const host = createFakeHost(solid, {
        desktop: true,
        mountedSession: false,
        desktopPickImpl: async () => {
          pickCalls += 1
          return await activePickImpl()
        },
        stageAHandler: async (input) => {
          stageACalls.push(input)
          return {
            ok: true,
            project_id: "prj_picked_1",
            canonical_root: input.repoPath,
            name: "picked-repo",
            head_sha: "abc1234deadbeef",
            init_stage: "A_deterministic",
            worktrees: 1,
            commits_indexed: 3,
            modules: 2,
          }
        },
      })

      solid.createRoot((d) => {
        cleanups.push(d)
        plugin.setup!(host.ctx)
      })

      const titlebar = host.getRegistrations("titlebar-item")[0] as () => { run: () => void }
      titlebar().run()

      const dialogRoot = new MiniElement("div")
      const disposeDialog = solidWeb.render(
        () => host.openedDialogs[0]!.render({ close: () => {} }) as unknown as import("solid-js").JSX.Element,
        dialogRoot as unknown as Element,
      )
      cleanups.push(disposeDialog)
      await flushMicrotasks()

      // (a) desktop.pick() rejection scrubbed into dialog-action-error + error toast without unhandled rejection
      activePickImpl = async () => {
        throw new Error("Picker failed for Authorization: Bearer secret_pick_tok_999 at /Users/alice/secret")
      }
      clickElement(doc, queryByTestId(dialogRoot, "dialog-pick-folder")!)
      await flushMicrotasks()
      expect(unhandled).toEqual([])
      expect(stageACalls.length).toBe(0)
      const pickErrBanner = queryByTestId(dialogRoot, "dialog-action-error")
      expect(pickErrBanner).toBeDefined()
      const pickErrText = collectText(pickErrBanner!)
      expect(pickErrText).not.toContain("secret_pick_tok_999")
      expect(pickErrText).not.toContain("/Users/alice")
      const errToast = host.toastsShown.find((t) => t.variant === "error")
      expect(errToast).toBeDefined()
      expect(errToast!.description ?? "").not.toContain("secret_pick_tok_999")
      expect(errToast!.description ?? "").not.toContain("/Users/alice")

      // (b) Double-click suppression while desktop.pick() is pending
      let resolvePendingPick!: (val: string[]) => void
      activePickImpl = () =>
        new Promise<string[]>((resolve) => {
          resolvePendingPick = resolve
        })
      const beforeDoubleClick = pickCalls
      clickElement(doc, queryByTestId(dialogRoot, "dialog-pick-folder")!)
      clickElement(doc, queryByTestId(dialogRoot, "dialog-pick-folder")!)
      expect(pickCalls).toBe(beforeDoubleClick + 1)

      // (c) Cancel [] cleanly clears busy state without calling runStageAInit
      resolvePendingPick([])
      await flushMicrotasks()
      expect(stageACalls.length).toBe(0)

      // Whitespace-only pick ["   "] also clears busy state without calling runStageAInit
      activePickImpl = async () => ["   "]
      clickElement(doc, queryByTestId(dialogRoot, "dialog-pick-folder")!)
      await flushMicrotasks()
      expect(pickCalls).toBe(beforeDoubleClick + 2)
      expect(stageACalls.length).toBe(0)

      // Subsequent valid pick succeeds (proving busyKey was not left stuck)
      activePickImpl = async () => ["/tmp/valid-picked-repo"]
      clickElement(doc, queryByTestId(dialogRoot, "dialog-pick-folder")!)
      await flushMicrotasks()
      expect(stageACalls.length).toBe(1)
      expect(stageACalls[0]!.repoPath).toBe("/tmp/valid-picked-repo")

      // (d) Dialog unmount while desktop.pick() is pending prevents post-close runStageAInit & toasts
      let resolveAfterClose!: (val: string[]) => void
      activePickImpl = () =>
        new Promise<string[]>((resolve) => {
          resolveAfterClose = resolve
        })
      const toastCountBeforeUnmount = host.toastsShown.length
      clickElement(doc, queryByTestId(dialogRoot, "dialog-pick-folder")!)
      disposeDialog()
      resolveAfterClose(["/tmp/picked-after-unmount"])
      await flushMicrotasks()
      expect(stageACalls.length).toBe(1)
      expect(host.toastsShown.length).toBe(toastCountBeforeUnmount)
      expect(unhandled).toEqual([])
    } finally {
      process.off("unhandledRejection", onUnhandled)
    }
  })

  test("GAP-03 remediation: dialog batches post-start refresh (1 getHub call), displays post-start loader before repos resolve, and deduplicates matching actionError", async () => {
    const { plugin, solid, solidWeb, doc } = await loadGuiPluginInSandbox()
    let hubMode: "stopped" | "pending_after_start" = "stopped"
    let hubCallsAfterStart = 0
    let abortedAfterStart = 0
    let resolvePostStartHub!: (res: HubResponse) => void
    let startAttempts = 0

    const host = createFakeHost(solid, {
      desktop: true,
      mountedSession: false,
      initialBridgeState: {
        status: "stopped",
        repoCount: 0,
        runningCount: 0,
        attentionCount: 0,
        daemonPort: null,
        lastError: null,
        updatedAt: 1000,
      },
      hubHandler: async (_input, callOpts) => {
        if (hubMode === "stopped") {
          return makeDefaultHub({
            ok: false,
            daemonStatus: "stopped",
            error: "Daemon stopped",
            projects: [],
            project: null,
            worktrees: [],
          })
        }
        hubCallsAfterStart += 1
        callOpts?.signal?.addEventListener("abort", () => {
          abortedAfterStart += 1
        })
        return await new Promise<HubResponse>((resolve) => {
          resolvePostStartHub = resolve
        })
      },
      startDaemonHandler: async () => {
        startAttempts += 1
        if (startAttempts === 1) {
          const errMsg = "Daemon binary unavailable on host"
          host.setBridgeState({
            status: "error",
            repoCount: 0,
            runningCount: 0,
            attentionCount: 0,
            daemonPort: null,
            lastError: errMsg,
            updatedAt: 1500,
          })
          return { ok: false, status: "error", port: null, pid: null, error: errMsg }
        }
        hubMode = "pending_after_start"
        host.setBridgeState({
          status: "running",
          repoCount: 1,
          runningCount: 1,
          attentionCount: 0,
          daemonPort: 45123,
          lastError: null,
          updatedAt: 2000,
        })
        return { ok: true, status: "running", port: 45123, pid: 4321 }
      },
    })

    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(host.ctx)
    })

    const titlebar = host.getRegistrations("titlebar-item")[0] as () => { run: () => void }
    titlebar().run()

    const dialogRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => host.openedDialogs[0]!.render({ close: () => {} }) as unknown as import("solid-js").JSX.Element,
        dialogRoot as unknown as Element,
      )
    })
    await flushMicrotasks()

    // 1. Failed Start Daemon matching bridgeState.lastError renders error ONCE (deduplicated)
    clickElement(doc, queryByTestId(dialogRoot, "dialog-start-daemon-btn")!)
    await flushMicrotasks()
    expect(queryByTestId(dialogRoot, "dialog-error-banner")).toBeDefined()
    expect(queryByTestId(dialogRoot, "dialog-action-error")).toBeUndefined()

    // 2. Successful Start Daemon fires 1 batched getHub call (0 redundant aborted calls) and shows Loader while pending
    clickElement(doc, queryByTestId(dialogRoot, "dialog-start-daemon-btn")!)
    await flushMicrotasks()
    expect(hubCallsAfterStart).toBe(1)
    expect(abortedAfterStart).toBe(0)
    const loaders = queryAll(dialogRoot, (el) => el.getAttribute("data-loader") === "true")
    expect(loaders.length).toBe(1)
    expect(collectText(dialogRoot)).toContain("Loading registered repositories...")

    // 3. Resolving getHub swaps loader for registered repositories
    resolvePostStartHub(makeDefaultHub({ ok: true, daemonStatus: "running" }))
    await flushMicrotasks()
    expect(queryAll(dialogRoot, (el) => el.getAttribute("data-loader") === "true").length).toBe(0)
    expect(queryByTestId(dialogRoot, "dialog-project-prj_alpha_12345678")).toBeDefined()
  })
})
