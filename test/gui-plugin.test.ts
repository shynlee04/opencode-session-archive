import { afterEach, describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { transformAsync } from "@babel/core"
import babelPresetTypescript from "@babel/preset-typescript"
import babelPresetSolid from "babel-preset-solid"
import ts from "typescript"
import { checkBoundaries, checkE3EmptyCatchBlocks, countLoc, extractModuleReferences } from "./boundaries.test.ts"

type TestDaemonStatus = "running" | "stopped" | "reconnecting" | "error"

interface DaemonBridgeState {
  readonly status: TestDaemonStatus
  readonly repoCount: number
  readonly runningCount: number
  readonly attentionCount: number
  readonly daemonPort: number | null
  readonly lastError: string | null
  readonly updatedAt: number
}

type ProjectRefInput = { readonly projectId?: string | null } | string | undefined

interface HubResponse {
  readonly ok: boolean
  readonly daemonStatus: TestDaemonStatus
  readonly error?: string | null
  readonly projects: Array<Record<string, unknown>>
  readonly project: Record<string, unknown> | null
  readonly worktrees: Array<Record<string, unknown>>
  readonly work_units: Array<Record<string, unknown>>
  readonly runs: Array<Record<string, unknown>>
  readonly foreign_run_links: Array<Record<string, unknown>>
  readonly commit_batches: Array<Record<string, unknown>>
  readonly deltas: Array<Record<string, unknown>>
  readonly material_deltas: Array<Record<string, unknown>>
  readonly noise_deltas: Array<Record<string, unknown>>
  readonly receipts: Array<Record<string, unknown>>
  readonly latest_receipt: Record<string, unknown> | null
  readonly receipt_badge: string
  readonly closeout_gate: Record<string, unknown> | null
  readonly patterns: Array<Record<string, unknown>>
  readonly notes: Array<Record<string, unknown>>
  readonly modules: Array<Record<string, unknown>>
  readonly docs: Array<Record<string, unknown>>
  readonly setup: Record<string, unknown> | null
}

interface QueryGraphInput {
  readonly projectId?: string | null
  readonly query?: string | null
  readonly nodeId?: string | null
  readonly depth?: 1 | 2 | null
}

interface QueryGraphResponse {
  readonly ok: boolean
  readonly exists: boolean
  readonly error?: string | null
  readonly nodes: Array<{
    readonly id: string
    readonly kind: string
    readonly projectId: string | null
    readonly title: string
    readonly summary: string
    readonly paths: string[]
    readonly status?: string
  }>
  readonly edges: Array<{
    readonly src_id: string
    readonly dst_id: string
    readonly edge_kind: string
    readonly source: "graph_edge" | "fk"
    readonly weight: number
    readonly confidence: number
    readonly evidence_ref: string | null
  }>
  readonly ftsHits: Array<{
    readonly entityId: string
    readonly entityKind: string
    readonly projectId: string | null
    readonly title: string
    readonly body: string
    readonly paths: string
    readonly rank: number
  }>
  readonly tableCounts: {
    readonly exists: boolean
    readonly totalRows: number
    readonly tables: Record<string, number>
  }
}

interface RunStageAInitInput {
  readonly repoPath: string
  readonly projectId?: string | null
  readonly portable?: boolean
}

interface RunStageAInitResponse {
  readonly ok: boolean
  readonly error?: string | null
  readonly project_id?: string
  readonly canonical_root?: string
  readonly name?: string
  readonly head_sha?: string | null
  readonly init_stage?: string
  readonly worktrees?: number
  readonly commits_indexed?: number
  readonly modules?: number
  readonly cochange_edges?: number
  readonly repo_docs?: number
  readonly deltas?: number
}

interface EvaluateAutoSplitInput {
  readonly projectId?: string | null
  readonly goal: string
}

interface EvaluateAutoSplitResponse {
  readonly ok: boolean
  readonly error?: string | null
  readonly verdict: "stay" | "suggest_split" | "strong_split"
  readonly activeSignals: string[]
  readonly signals: Array<{ readonly kind: string; readonly active: boolean; readonly severity: "none" | "moderate" | "hard"; readonly reason: string }>
  readonly tokenRatio: number | null
  readonly reasons: string[]
  readonly gitContinuityPacket: Record<string, unknown>
  readonly afkPacket: Record<string, unknown>
  readonly packet: Record<string, unknown>
}

interface StartDaemonResponse {
  readonly ok: boolean
  readonly status: TestDaemonStatus
  readonly port: number | null
  readonly pid: number | null
  readonly error?: string | null
}

interface SetupReadinessResponse {
  readonly ok: boolean
  readonly daemonStatus: TestDaemonStatus
  readonly error?: string | null
  readonly daemon: Record<string, unknown> | null
  readonly projects_count: number
  readonly project: Record<string, unknown> | null
  readonly harnesses: Array<{ readonly harness: string; readonly config_path: string; readonly exists: boolean; readonly wired: boolean }>
  readonly acp_registry: {
    readonly available: boolean
    readonly entry_count: number
    readonly quarantined_count: number
    readonly v1_verified_count: number
    readonly entries: Array<Record<string, unknown>>
  }
}

interface RunImpactedTestsInput {
  readonly projectId: string
  readonly command?: string | null
  readonly paths?: string[] | null
}

interface RunImpactedTestsResponse {
  readonly ok: boolean
  readonly actionKind: "test"
  readonly error?: string | null
  readonly receipt: Record<string, unknown> | null
  readonly stale_invalidated?: number
}

interface StageHandoffPacketInput {
  readonly projectId: string
  readonly createSuccessorRun?: boolean
  readonly sourceRunId?: string | null
  readonly goal?: string
}

interface StageHandoffPacketResponse {
  readonly ok: boolean
  readonly error?: string | null
  readonly project_id?: string
  readonly packet: Record<string, unknown> | null
  readonly successor_run_id?: string | null
  readonly supersedes_run_id?: string | null
}

interface GetOrientChipInput {
  readonly projectId: string
}

interface GetOrientChipResponse {
  readonly ok: boolean
  readonly error?: string | null
  readonly project_id?: string
  readonly repo?: string
  readonly branch?: string | null
  readonly head_sha?: string | null
  readonly receipt?: string
  readonly markdown?: string
}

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
  "ses_",
  "Open a session first",
  "Lead · Working",
] as const

const CANONICAL_SCHEMA_TABLES = [
  "project",
  "worktree",
  "commit_batch",
  "git_file_event",
  "working_tree_delta",
  "module_node",
  "repo_doc",
  "cochange_edge",
  "work_unit",
  "execution_run",
  "foreign_run_link",
  "compaction_epoch",
  "graph_edge",
  "verification_receipt",
  "learned_pattern",
  "retrospective_note",
  "hivemind_fts",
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
    if (val) {
      this.appendChild(new MiniText(String(val)))
    }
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
      const kids = [...newNode.childNodes]
      for (const k of kids) this.insertBefore(k, refNode)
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

  get style(): {
    cssText: string
    setProperty: (k: string, v: string) => void
    removeProperty: (k: string) => void
  } {
    const map = this.styleObj
    return {
      get cssText() {
        return ""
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
      const commentText = end === -1 ? html.slice(i + 4) : html.slice(i + 4, end)
      stack[stack.length - 1]!.appendChild(new MiniComment(commentText))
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
        const attrName = m[1]!
        const attrVal = m[2] ?? m[3] ?? m[4] ?? ""
        el.setAttribute(attrName, attrVal)
      }
      stack[stack.length - 1]!.appendChild(el)
      const voidTag = tagName.toLowerCase() === "input" || tagName.toLowerCase() === "br"
      if (!selfClose && !voidTag) stack.push(el)
      i = end === -1 ? html.length : end + 1
      continue
    }
    const next = html.indexOf("<", i)
    const text = next === -1 ? html.slice(i) : html.slice(i, next)
    if (text.length > 0) {
      stack[stack.length - 1]!.appendChild(new MiniText(decodeHtml(text)))
    }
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
    for (const fn of this.listeners.get(ev.type) ?? []) {
      fn(ev)
    }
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
// Compile src/surfaces/gui.tsx into Solid-DOM CJS bundle (matching Wave 3 build)
// ---------------------------------------------------------------------------

let compiledBundleCode: string | null = null
let compiledGuiSdkCode: string | null = null

async function compileGuiBundle(): Promise<string> {
  if (compiledBundleCode) return compiledBundleCode
  const solidPlugin: import("bun").BunPlugin = {
    name: "solid-dom-test-compiler",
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
    const msgs = built.logs.map((l) => l.message).join("\n")
    throw new Error(`GUI bundle compilation failed:\n${msgs}`)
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
  nodeRequiresDuringEval: string[]
}> {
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
      if (!opts.allowNodeRequire) {
        throw new Error(`Window sandbox forbids node builtin require("${id}") during evaluation`)
      }
      return require(id)
    }
    if (id === "solid-js") return solid
    if (id === "solid-js/web") return solidWeb
    if (id === "solid-js/store") return solidStore
    if (id === "@opencode/plugin/gui" || id === "@opencode/plugin/gui/main") return guiSdkMod.exports
    if (id === "effect") return effect
    throw new Error(`Unexpected external require("${id}") in GUI bundle`)
  }

  const fn = new Function("require", "module", "exports", code)
  fn(sandboxRequire, mod, mod.exports)
  return {
    plugin: mod.exports.default,
    solid,
    solidWeb,
    doc,
    nodeRequiresDuringEval,
  }
}

// ---------------------------------------------------------------------------
// Mock Host Context Builder
// ---------------------------------------------------------------------------

interface MockSessionModel {
  providerID: string
  modelID: string
  variant?: string
}

interface FakeHostOptions {
  readonly desktop?: boolean
  readonly mountedSession?: boolean
  readonly directory?: string
  readonly initialModel?: MockSessionModel
  readonly initialDraftText?: string
  readonly availableModels?: ReadonlyArray<{
    id: string
    modelID: string
    providerID: string
    name: string
    variants: Array<{ id: string; name?: string }>
    limit: { context: number; output: number }
  }>
  readonly sessionMessages?: ReadonlyArray<Record<string, unknown>>
  readonly initialBridgeState?: DaemonBridgeState
  readonly hubHandler?: (input: ProjectRefInput) => Promise<HubResponse>
  readonly graphHandler?: (input: QueryGraphInput) => Promise<QueryGraphResponse>
  readonly setupHandler?: (input: ProjectRefInput) => Promise<SetupReadinessResponse>
  readonly stageAHandler?: (input: RunStageAInitInput) => Promise<RunStageAInitResponse>
  readonly impactedTestsHandler?: (input: RunImpactedTestsInput) => Promise<RunImpactedTestsResponse>
  readonly stageHandoffHandler?: (input: StageHandoffPacketInput) => Promise<StageHandoffPacketResponse>
  readonly orientHandler?: (input: GetOrientChipInput) => Promise<GetOrientChipResponse>
  readonly autoSplitHandler?: (input: EvaluateAutoSplitInput) => Promise<EvaluateAutoSplitResponse>
  readonly startDaemonHandler?: () => Promise<StartDaemonResponse>
  readonly sessionCreateImpl?: (input: Record<string, unknown>) => Promise<{ id: string }>
  readonly sessionPromptImpl?: (input: { sessionID: string; text: string }) => Promise<unknown>
  readonly dialogSelectResult?: unknown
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
        noise_dirty_count: 2,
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
        noise_dirty_count: 2,
      },
    ],
    work_units: [
      {
        work_unit_id: "wu_core_12345678",
        project_id: "prj_alpha_12345678",
        slug: "core-control",
        title: "Build control center",
        kind: "ticket",
        status: "active",
      },
    ],
    runs: [
      {
        run_id: "run_antigravity_111111111111",
        project_id: "prj_alpha_12345678",
        harness: "antigravity",
        driver: "steward-acp",
        mode: "interactive",
        role: "executor",
        model_ref: "gemini-4-neon",
        status: "running",
        native_uri: "ag://conv/111",
        last_active_at: 2000,
        staleness: { verdict: "VALID", newerCommits: 0, externalOverlapRatio: 0, reason: "Up to date" },
        freshness_pill: "Up to date",
        foreign_links: [{ foreign_run_id: "run_opencode_222222222222", harness: "opencode", link_kind: "steward_bridge" }],
      },
      {
        run_id: "run_opencode_222222222222",
        project_id: "prj_alpha_12345678",
        harness: "opencode",
        driver: "opencode",
        mode: "interactive",
        role: "planner",
        model_ref: "claude-sonnet-4-5",
        status: "idle",
        native_uri: "oc://ses_999",
        last_active_at: 1000,
        staleness: { verdict: "BEHIND_CLEAN", newerCommits: 2, externalOverlapRatio: 0, reason: "Behind by 2 commits" },
      },
    ],
    foreign_run_links: [
      {
        host_run_id: "run_antigravity_111111111111",
        foreign_run_id: "run_opencode_222222222222",
        harness: "opencode",
        link_kind: "steward_bridge",
      },
    ],
    commit_batches: [
      {
        batch_id: "cb_1",
        commit_sha: "abc1234deadbeef",
        sector: "code",
        summary: "feat: wire panel tabs",
        additions: 40,
        deletions: 10,
      },
    ],
    deltas: [
      { worktree_id: "wt_main", rel_path: "src/surfaces/gui.tsx", op: "M", sector: "code", materiality: "material" },
      { worktree_id: "wt_main", rel_path: ".claude/skills/noise.md", op: "?", sector: "docs", materiality: "noise" },
      { worktree_id: "wt_main", rel_path: ".claude/skills/other.md", op: "?", sector: "docs", materiality: "noise" },
    ],
    material_deltas: [
      { worktree_id: "wt_main", rel_path: "src/surfaces/gui.tsx", op: "M", sector: "code", materiality: "material" },
    ],
    noise_deltas: [
      { worktree_id: "wt_main", rel_path: ".claude/skills/noise.md", op: "?", sector: "docs", materiality: "noise" },
      { worktree_id: "wt_main", rel_path: ".claude/skills/other.md", op: "?", sector: "docs", materiality: "noise" },
    ],
    receipts: [
      {
        receipt_id: "rcpt_123456789012",
        command: "bun test",
        exit_code: 0,
        outcome: "pass",
        git_head_sha: "abc1234deadbeef",
        is_stale: 0,
      },
    ],
    latest_receipt: {
      receipt_id: "rcpt_123456789012",
      command: "bun test",
      exit_code: 0,
      outcome: "pass",
      git_head_sha: "abc1234deadbeef",
      is_stale: 0,
    },
    receipt_badge: "Verified @ abc1234",
    closeout_gate: { passed: true, reason: "All receipts verified at HEAD" },
    patterns: [],
    notes: [],
    modules: [],
    docs: [],
    setup: {
      ok: true,
      harnesses: [{ harness: "opencode", config_path: "/tmp/opencode.json", exists: true, wired: true }],
      acp_registry: { available: true, entry_count: 2, quarantined_count: 0, v1_verified_count: 2, entries: [] },
    },
    ...overrides,
  }
}

function createFakeHost(
  solid: typeof import("solid-js"),
  opts: FakeHostOptions = {},
) {
  const registrations: Array<{ registryId: string; value: unknown }> = []
  const openedDialogs: Array<{ render: (dialog: { close: () => void }) => unknown; closed: boolean }> = []
  const openedTabs: Array<{ session: { server: string; id: string }; options?: { focus?: boolean } }> = []
  const openedDrafts: Array<{ server: string; directory: string; prompt: string }> = []
  const layoutToggles: Array<{ key: string; sessionKey: string }> = []
  const layoutOpens: Array<{ key: string; sessionKey: string }> = []
  const settingsOpened: string[] = []
  const toastsShown: Array<{ title: string; description?: string; variant?: string }> = []
  const copiedTexts: string[] = []
  const attachedParts: Array<Record<string, unknown>> = []
  const sessionCreates: Array<Record<string, unknown>> = []
  const sessionPrompts: Array<{ sessionID: string; text: string }> = []
  const setModelCalls: Array<MockSessionModel> = []
  const setVariantCalls: Array<string | undefined> = []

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

  const hubListeners = new Set<(ev: { projectId?: string | null; kind: string; ts: number }) => void>()
  let mainCalled = false

  const directory = opts.directory ?? "/workspace/alpha-repo"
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
        async prompt(input: { sessionID: string; text: string }) {
          sessionPrompts.push(input)
          if (opts.sessionPromptImpl) return await opts.sessionPromptImpl(input)
          return { ok: true }
        },
      },
    },
    data: {
      session: {
        get: (id: string) => ({
          id,
          projectID: "prj_alpha",
          cost: 0,
          tokens: { input: 1000, output: 200, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: 1000, updated: 2000 },
          location: { directory },
        }),
        message: {
          list: () => opts.sessionMessages ?? [],
        },
      },
      location: {
        model: {
          list: () =>
            opts.availableModels ?? [
              {
                id: "gemini-4-neon",
                modelID: "gemini-4-neon",
                providerID: "google",
                name: "Gemini 4 Neon",
                variants: [{ id: "high" }, { id: "max" }],
                limit: { context: 100000, output: 16000 },
              },
              {
                id: "claude-sonnet-4-5",
                modelID: "claude-sonnet-4-5",
                providerID: "anthropic",
                name: "Claude Sonnet 4.5",
                variants: [{ id: "default" }],
                limit: { context: 200000, output: 16000 },
              },
            ],
        },
      },
    },
  }

  const sessionObj = {
    key: "sidecar\nses_active_1",
    id: "ses_active_1",
    tab: "tab_1",
    server: serverRef,
    pending: false,
    location: { directory },
    visit: {},
    project: undefined,
    listedProject: undefined,
    directory,
    local: true,
    background: [],
  }

  const screenObj = {
    file: { root: directory },
    comment: { list: () => [] },
    composer: {
      text: () => draftText(),
      setText: (next: string) => setDraftText(next),
      insert: (t: string) => setDraftText((prev) => `${prev}${t}`),
      model: () => composerModel(),
      setModel: (m: MockSessionModel) => {
        setModelCalls.push(m)
        setComposerModel(m)
        return true
      },
      setVariant: (v: string | undefined) => {
        setVariantCalls.push(v)
        const cur = composerModel()
        if (cur) setComposerModel({ ...cur, variant: v })
        return true
      },
      attach: (part: Record<string, unknown>) => {
        attachedParts.push(part)
      },
      quotable: () => true,
      focus: () => {},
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
    async getHub(input: ProjectRefInput): Promise<HubResponse> {
      if (opts.hubHandler) return await opts.hubHandler(input)
      return makeDefaultHub()
    },
    async queryGraph(input: QueryGraphInput): Promise<QueryGraphResponse> {
      if (opts.graphHandler) return await opts.graphHandler(input)
      return {
        ok: true,
        exists: true,
        nodes: [
          {
            id: "wu_core_12345678",
            kind: "work_unit",
            projectId: "prj_alpha_12345678",
            title: "Build control center",
            summary: "VALID work unit",
            paths: ["src/surfaces/gui.tsx"],
            status: "VALID",
          },
          {
            id: "rcpt_123456789012",
            kind: "verification_receipt",
            projectId: "prj_alpha_12345678",
            title: "bun test",
            summary: "PASS at HEAD",
            paths: ["test/gui-plugin.test.ts"],
            status: "PASS",
          },
        ],
        edges: [
          {
            src_id: "wu_core_12345678",
            dst_id: "rcpt_123456789012",
            edge_kind: "verified_by",
            source: "fk",
            weight: 1,
            confidence: 1,
            evidence_ref: null,
          },
        ],
        ftsHits: [
          {
            entityId: "wu_core_12345678",
            entityKind: "work_unit",
            projectId: "prj_alpha_12345678",
            title: "Build control center",
            body: "VALID / PARTIAL_DRIFT inspector",
            paths: "src/surfaces/gui.tsx",
            rank: -1.2,
          },
        ],
        tableCounts: {
          exists: true,
          totalRows: 12,
          tables: { project: 1, worktree: 1, work_unit: 2, execution_run: 2, verification_receipt: 1, hivemind_fts: 5 },
        },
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
        cochange_edges: 8,
        repo_docs: 3,
        deltas: 1,
      }
    },
    async evaluateAutoSplit(input: EvaluateAutoSplitInput): Promise<EvaluateAutoSplitResponse> {
      if (opts.autoSplitHandler) return await opts.autoSplitHandler(input)
      return {
        ok: true,
        verdict: "stay",
        activeSignals: [],
        signals: [],
        tokenRatio: null,
        reasons: [],
        gitContinuityPacket: { markdown: "# Git Continuity" },
        afkPacket: { markdown: "# Handoff Packet" },
        packet: { markdown: "# Git Continuity" },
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
        project: { project_id: "prj_alpha_12345678", init_stage: "B_enriched", canonical_root: directory },
        harnesses: [
          { harness: "opencode", config_path: "/tmp/opencode.json", exists: true, wired: true },
          { harness: "antigravity", config_path: "/tmp/mcp_config.json", exists: true, wired: false },
        ],
        acp_registry: {
          available: true,
          entry_count: 2,
          quarantined_count: 1,
          v1_verified_count: 1,
          entries: [
            { id: "devin", name: "Devin", integrity: "sha256-verified", quarantined: false },
            { id: "custom-agent", name: "Custom", integrity: "unpinned-upstream", quarantined: true },
          ],
        },
      }
    },
    async runImpactedTests(input: RunImpactedTestsInput): Promise<RunImpactedTestsResponse> {
      if (opts.impactedTestsHandler) return await opts.impactedTestsHandler(input)
      return {
        ok: true,
        actionKind: "test",
        receipt: { receipt_id: "rcpt_test_111111111111", outcome: "pass", git_head_sha: "abc1234" },
        stale_invalidated: 0,
      }
    },
    async stageHandoffPacket(input: StageHandoffPacketInput): Promise<StageHandoffPacketResponse> {
      if (opts.stageHandoffHandler) return await opts.stageHandoffHandler(input)
      return {
        ok: true,
        project_id: input.projectId,
        packet: { markdown: "# Handoff Packet\n\n## Goal\nContinue work cleanly." },
        successor_run_id: input.createSuccessorRun ? "run_opencode_successor01" : null,
        supersedes_run_id: input.sourceRunId ?? null,
      }
    },
    async getOrientChip(input: GetOrientChipInput): Promise<GetOrientChipResponse> {
      if (opts.orientHandler) return await opts.orientHandler(input)
      return {
        ok: true,
        project_id: input.projectId,
        repo: "alpha-repo",
        branch: "main",
        head_sha: "abc1234",
        receipt: "Verified @ abc1234",
        markdown: "Orient: alpha-repo (main @ abc1234) | Verified @ abc1234",
      }
    },
  }

  const abortCtrl = new AbortController()
  const mounted = opts.mountedSession !== false

  const ctx = {
    id: "hivemind-substrate",
    options: {},
    signal: abortCtrl.signal,
    desktop: opts.desktop === false ? undefined : { os: "macos", zoom: () => 1, pick: async () => [] },
    app: { name: "opencode", version: "2.4.4", channel: "dev", platform: opts.desktop === false ? "web" : "desktop", packaged: false },
    main() {
      mainCalled = true
      return ipcClient
    },
    add(registry: { id: string }, item: unknown) {
      registrations.push({ registryId: registry.id, value: item })
      return () => {}
    },
    list() {
      return []
    },
    t(key: string) {
      return key
    },
    plural(key: string, count: number) {
      return `${count} ${key}`
    },
    servers: {
      list: () => ["sidecar"],
      get: (id: string) => (id === "sidecar" ? serverRef : undefined),
    },
    sessions: {
      list: () => (mounted ? [sessionObj] : []),
      current: () => (mounted ? sessionObj : undefined),
    },
    screen: {
      current: () => (mounted ? screenObj : undefined),
    },
    layout: {
      narrow: () => false,
      ready: () => true,
      open: (key: string, s: { key: string }) => {
        layoutOpens.push({ key, sessionKey: s.key })
      },
      close: () => {},
      toggle: (key: string, s: { key: string }) => {
        layoutToggles.push({ key, sessionKey: s.key })
      },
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
      draft: (input: { server: string; directory: string; prompt: string }) => {
        openedDrafts.push(input)
      },
    },
    tabs: {
      list: () => [],
      open: (session: { server: string; id: string }, options?: { focus?: boolean }) => {
        openedTabs.push({ session, options })
      },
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
      select: async (selOpts: { options: ReadonlyArray<{ value: unknown }> }) => {
        if (opts.dialogSelectResult !== undefined) return opts.dialogSelectResult
        return selOpts.options[1]?.value ?? selOpts.options[0]?.value
      },
    },
    toast: {
      show: (toastOpts: { title: string; description?: string; variant?: string }) => {
        toastsShown.push(toastOpts)
        return { dismiss: () => {} }
      },
    },
    system: {
      copy: async (text: string) => {
        copiedTexts.push(text)
      },
      save: async () => true,
      openExternal: () => {},
    },
    keybinds: { keybind: () => [], keys: () => [], matches: () => false },
    ui: {
      Icon: (props: { name: string }) => {
        const el = new MiniElement("span")
        el.setAttribute("data-icon", props.name)
        return el
      },
      Button: (props: { children?: unknown; onClick?: (ev: unknown) => void; disabled?: boolean; "data-testid"?: string }) => {
        const el = new MiniElement("button")
        if (props["data-testid"]) el.setAttribute("data-testid", props["data-testid"])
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
      TextInput: (props: { value: string; label: string; placeholder?: string; onInput: (v: string) => void; onSubmit?: (v: string) => void }) => {
        const el = new MiniElement("input")
        el.setAttribute("aria-label", props.label)
        if (props.placeholder) el.setAttribute("placeholder", props.placeholder)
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
    copiedTexts,
    attachedParts,
    sessionCreates,
    sessionPrompts,
    setModelCalls,
    setVariantCalls,
    getMainCalled: () => mainCalled,
    setBridgeState,
    setDraftText,
    setComposerModel,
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
  while (cleanups.length > 0) {
    cleanups.pop()?.()
  }
})

describe("E33-02: Desktop Control Center Views, Tabs, Dialog & ComposerPill", () => {
  test("static hygiene: < 700 LOC target, 0 any, 0 casts, 0 empty catch, CSS without ?inline, zero forbidden imports, zero steward-* settings/commands", () => {
    const guiRelPaths = [
      "src/surfaces/gui.tsx",
      "src/surfaces/lib/gui/dialog.tsx",
      "src/surfaces/lib/gui/hub-tab.tsx",
      "src/surfaces/lib/gui/graph-tab.tsx",
      "src/surfaces/lib/gui/setup-tab.tsx",
      "src/surfaces/lib/gui/composer-pill.tsx",
    ]
    const snapshots = guiRelPaths.map((relPath) => ({
      relPath,
      content: readFileSync(path.join(REPO_ROOT, relPath), "utf8"),
    }))

    expect(checkBoundaries(snapshots)).toEqual([])
    expect(checkE3EmptyCatchBlocks(snapshots)).toEqual([])

    const guiEntrySrc = snapshots[0]!.content
    expect(guiEntrySrc).toContain('import stylesCss from "./lib/gui/styles.css"')
    expect(guiEntrySrc).not.toContain(".css?inline")
    expect(guiEntrySrc).not.toContain("steward-")
    expect(guiEntrySrc).not.toContain('name: "acp-harnesses"')
    expect(guiEntrySrc).not.toContain('name: "harnesses"')
    expect(guiEntrySrc).not.toContain('name: "acp"')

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

  test("sandbox evaluation succeeds with 0 node:* calls during window load, setup(ctx) is strictly synchronous, and Web fallback (ctx.desktop === undefined) mounts cleanly", async () => {
    const { plugin, solid, solidWeb, doc, nodeRequiresDuringEval } = await loadGuiPluginInSandbox({
      allowNodeRequire: false,
    })
    expect(nodeRequiresDuringEval).toEqual([])
    expect(typeof plugin.main).toBe("function")
    expect(typeof plugin.setup).toBe("function")

    const host = createFakeHost(solid, { desktop: false, mountedSession: false })
    let setupResult: unknown
    const dispose = solid.createRoot((d) => {
      cleanups.push(d)
      setupResult = plugin.setup!(host.ctx)
      return d
    })
    cleanups.push(dispose)

    // Strictly synchronous setup (must NOT return a Promise/thenable)
    expect(setupResult === undefined || typeof setupResult === "function").toBe(true)
    expect(typeof (setupResult as { then?: unknown } | undefined)?.then).toBe("undefined")
    // Must not call ctx.main when ctx.desktop === undefined
    expect(host.getMainCalled()).toBe(false)

    // Style registered
    const styles = host.getRegistrations("style")
    expect(styles.length).toBe(1)
    expect(String(styles[0])).toContain("[data-component=\"hivemind-control-center\"]")

    // TitlebarItem shows Web Mode cleanly
    const titlebarFn = host.getRegistrations("titlebar-item")[0] as () => { id: string; label: string; run?: () => void } | undefined
    const tb = titlebarFn()
    expect(tb?.label).toBe("Hivemind · Web Mode")

    // Slot["window.bottom"] shows honest Web fallback with zero "Open a session first"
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

    // Opening dialog on Home in Web mode renders honest informational fallback
    tb?.run?.()
    expect(host.openedDialogs.length).toBe(1)
    const dialogRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => host.openedDialogs[0]!.render({ close: () => {} }) as unknown as import("solid-js").JSX.Element,
        dialogRoot as unknown as Element,
      )
    })
    expect(collectText(dialogRoot)).toContain("Desktop daemon bridge unavailable in Web mode")
    assertZeroBannedHumanStrings(collectText(dialogRoot), "Web fallback dialog")
    void doc
  })

  test("Home/Draft global mounts: TitlebarItem, collapsible window.bottom [Start Daemon], Command(mod+shift+h, /hivemind), MenuItem(session.panel), and Multi-Project Hub Dialog", async () => {
    const { plugin, solid, solidWeb, doc } = await loadGuiPluginInSandbox()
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
    })

    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(host.ctx)
    })

    const titlebarFn = host.getRegistrations("titlebar-item")[0] as () => { id: string; label: string; run?: () => void } | undefined
    expect(titlebarFn()?.label).toBe("Hivemind · Daemon Off")

    // window.bottom shows Start Daemon when stopped
    const bottomSlot = host.getRegistrations("slot").find((s) => (s as { at: string }).at === "window.bottom") as {
      render: (input: Record<string, never>) => MiniNode
    }
    const bottomRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(() => bottomSlot.render({}) as unknown as import("solid-js").JSX.Element, bottomRoot as unknown as Element)
    })
    expect(collectText(bottomRoot)).toContain("Daemon Off")
    assertZeroBannedHumanStrings(collectText(bottomRoot), "Home window.bottom")

    const startBtn = queryByTestId(bottomRoot, "window-bottom-start-daemon")
    expect(startBtn).toBeDefined()
    clickElement(doc, startBtn!)
    await flushMicrotasks()
    expect(titlebarFn()?.label).toBe("Hivemind · 0 repos · 0 running")

    // Update live state -> TitlebarItem updates reactively
    host.setBridgeState({
      status: "running",
      repoCount: 2,
      runningCount: 3,
      attentionCount: 1,
      daemonPort: 45123,
      lastError: null,
      updatedAt: 2000,
    })
    expect(titlebarFn()?.label).toBe("Hivemind · 2 repos · 3 running")

    // Command registration & Home/Draft trigger opens Hub Dialog without "Open a session first"
    const commands = host.getRegistrations("command") as Array<{
      id: string
      bind?: string
      hidden?: boolean
      slash?: { name: string }
      run: () => void
    }>
    expect(commands.length).toBe(1)
    expect(commands[0]!.id).toBe("hivemind-control-center")
    expect(commands[0]!.bind).toBe("mod+shift+h")
    expect(commands[0]!.hidden).not.toBe(true)
    expect(commands[0]!.slash?.name).toBe("hivemind")

    // No colliding steward-* settings pages or /acp-harnesses commands
    expect(host.getRegistrations("settings-page")).toEqual([])

    commands[0]!.run()
    expect(host.openedDialogs.length).toBe(1)
    expect(host.toastsShown.some((t) => (t.description ?? "").includes("Open a session first"))).toBe(false)

    // Render Hub Dialog and test [Open Draft] + [Run Deterministic Init]
    const stageACalls: RunStageAInitInput[] = []
    const hostWithDialog = createFakeHost(solid, {
      desktop: true,
      mountedSession: false,
      stageAHandler: async (input) => {
        stageACalls.push(input)
        return { ok: true, project_id: input.projectId ?? "prj_alpha_12345678", init_stage: "A_deterministic" }
      },
    })
    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(hostWithDialog.ctx)
    })
    const cmd2 = hostWithDialog.getRegistrations("command")[0] as { run: () => void }
    cmd2.run()
    const dialogRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => hostWithDialog.openedDialogs[0]!.render({ close: () => {} }) as unknown as import("solid-js").JSX.Element,
        dialogRoot as unknown as Element,
      )
    })
    await flushMicrotasks()
    const dlgText = collectText(dialogRoot)
    expect(dlgText).toContain("alpha-repo")
    expect(dlgText).toContain("main@abc1234")
    expect(dlgText).toContain("Verified @ abc1234")
    expect(dlgText).toContain("Up to date")
    assertZeroBannedHumanStrings(dlgText, "Hub Dialog")

    const draftBtn = queryByTestId(dialogRoot, "dialog-open-draft-prj_alpha_12345678")
    expect(draftBtn).toBeDefined()
    clickElement(doc, draftBtn!)
    expect(hostWithDialog.openedDrafts.length).toBe(1)
    expect(hostWithDialog.openedDrafts[0]!.directory).toBe("/workspace/alpha-repo")

    const initBtn = queryByTestId(dialogRoot, "dialog-init-prj_alpha_12345678")
    expect(initBtn).toBeDefined()
    expect(initBtn!.getAttribute("data-action-kind")).toBe("audit")
    clickElement(doc, initBtn!)
    await flushMicrotasks()
    expect(stageACalls.length).toBe(1)
    expect(stageACalls[0]!.repoPath).toBe("/workspace/alpha-repo")
  })

  test("3-tab Side Panel: createKeyed, createLatest [Retry], userSelectedTab anti-jump latch, 1:Hub plain-English & D7-1 shortcuts, 2:Graph & DB raw inspector, 3:Setup & Harnesses Stage A/B + Steward link", async () => {
    const { plugin, solid, solidWeb, doc } = await loadGuiPluginInSandbox()

    let hubShouldFail = true
    const impactedTestCalls: RunImpactedTestsInput[] = []
    const stageACalls: RunStageAInitInput[] = []
    const stageHandoffCalls: StageHandoffPacketInput[] = []

    const host = createFakeHost(solid, {
      desktop: true,
      mountedSession: true,
      hubHandler: async () => {
        if (hubShouldFail) {
          throw new Error("Simulated IPC timeout at fn (file.ts:10:2)")
        }
        return makeDefaultHub({
          runs: [
            {
              run_id: "run_antigravity_111111111111",
              project_id: "prj_alpha_12345678",
              harness: "antigravity",
              driver: "steward-acp",
              mode: "",
              role: "",
              model_ref: null,
              status: "running",
              native_uri: "ag://conv/111",
              last_active_at: 3000,
              staleness: { verdict: "PARTIAL_DRIFT", newerCommits: 2, externalOverlapRatio: 0.4, reason: "PageRank [GOD FILE] ses_leak123 STALE" },
              foreign_links: [{ foreign_run_id: "run_opencode_222222222222", harness: "opencode", link_kind: "steward_bridge" }],
            },
            {
              run_id: "run_opencode_222222222222",
              project_id: "prj_alpha_12345678",
              harness: "opencode",
              driver: "opencode",
              mode: "interactive",
              role: "executor",
              model_ref: "claude-sonnet-4-5",
              status: "idle",
              native_uri: "oc://ses_999",
              last_active_at: 1000,
              staleness: { verdict: "VALID", newerCommits: 0, externalOverlapRatio: 0, reason: "Up to date" },
            },
          ],
          latest_receipt: {
            receipt_id: "rcpt_stale_1",
            command: "bun test",
            exit_code: 0,
            outcome: "pass",
            git_head_sha: "abc1234",
            is_stale: 1,
          },
          receipt_badge: "STALE",
        })
      },
      impactedTestsHandler: async (input) => {
        impactedTestCalls.push(input)
        return {
          ok: true,
          actionKind: "test",
          receipt: { receipt_id: "rcpt_new_999", outcome: "pass", git_head_sha: "abc1234" },
          stale_invalidated: 1,
        }
      },
      stageAHandler: async (input) => {
        stageACalls.push(input)
        return { ok: true, project_id: "prj_alpha_12345678", init_stage: "A_deterministic", modules: 5, commits_indexed: 20 }
      },
      stageHandoffHandler: async (input) => {
        stageHandoffCalls.push(input)
        return {
          ok: true,
          project_id: input.projectId,
          packet: { markdown: "# Handoff Packet\n\nTarget: devin (ses_secret123 should be scrubbed)" },
          successor_run_id: null,
          supersedes_run_id: null,
        }
      },
    })

    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(host.ctx)
    })

    // MenuItem(session.panel) toggles panel
    const rawMenuItem = host.getRegistrations("menu-item")[0] as
      | { menu: string; run: () => void }
      | (() => { menu: string; run: () => void } | undefined)
    const menuItem = typeof rawMenuItem === "function" ? rawMenuItem() : rawMenuItem
    expect(menuItem).toBeDefined()
    expect(menuItem!.menu).toBe("session.panel")
    menuItem!.run()
    expect(host.layoutToggles.length).toBe(1)

    const panel = host.getRegistrations("panel")[0] as {
      id: string
      region: string
      width: number
      list: (input: { session: typeof host.sessionObj; screen: typeof host.screenObj; open: string[] }) => Array<{ id: string }>
      render: (props: { tab: { id: string }; session: typeof host.sessionObj; screen: typeof host.screenObj }) => MiniNode
    }
    expect(panel.region).toBe("side")
    expect(panel.width).toBe(480)

    const listedClosed = panel.list({ session: host.sessionObj, screen: host.screenObj, open: [] })
    expect(listedClosed).toEqual([])
    const listed1 = panel.list({ session: host.sessionObj, screen: host.screenObj, open: [panel.id] })
    const listed2 = panel.list({ session: host.sessionObj, screen: host.screenObj, open: [panel.id] })
    expect(listed1.length).toBe(1)
    expect(listed1[0]).toBe(listed2[0]) // cached PanelTab object

    const panelRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => panel.render({ tab: listed1[0]!, session: host.sessionObj, screen: host.screenObj }) as unknown as import("solid-js").JSX.Element,
        panelRoot as unknown as Element,
      )
    })
    await flushMicrotasks()

    // Error + [Retry] banner shown when createLatest rejects
    expect(collectText(panelRoot)).toContain("Simulated IPC timeout")
    assertZeroBannedHumanStrings(collectText(panelRoot), "Hub error banner")
    const retryBtn = queryByTestId(panelRoot, "hub-retry-btn")
    expect(retryBtn).toBeDefined()

    hubShouldFail = false
    clickElement(doc, retryBtn!)
    await flushMicrotasks()

    const hubText = collectText(panelRoot)
    // Plain-English badges on 1:Hub
    expect(hubText).toContain("Outdated")
    expect(hubText).toContain("Drifted")
    // Deduplicated run tree: foreign run run_opencode_222222222222 is nested/deduped, not double-counted as separate top-level card
    const runCards = queryAll(panelRoot, (el) => el.getAttribute("data-testid")?.startsWith("hub-run-card-") ?? false)
    expect(runCards.length).toBe(1)
    expect(runCards[0]!.getAttribute("data-testid")).toBe("hub-run-card-run_antigravity_111111111111")
    // Material delta count is 1; noise (2 files) collapsed separately
    expect(hubText).toContain("Material edits (1)")
    expect(hubText).toContain("Untracked noise (2)")
    expect(hubText.toLowerCase()).not.toContain("workspace noise")
    // Zero banned telemetry strings or fabricated Lead · Working / OpenCode defaults
    assertZeroBannedHumanStrings(hubText, "1:Hub view")

    // Test all 4 D7-1 shortcuts on 1:Hub
    clickElement(doc, queryByTestId(panelRoot, "btn-fresh-session")!)
    await flushMicrotasks()
    expect(host.sessionCreates.length).toBe(1)
    expect(host.openedTabs.length).toBe(1)
    expect(host.openedTabs[0]!.options?.focus).toBe(true)

    clickElement(doc, queryByTestId(panelRoot, "btn-attach-orient")!)
    await flushMicrotasks()
    expect(host.attachedParts.length).toBe(1)
    expect(host.attachedParts[0]!.type).toBe("note")

    const runTestsBtn = queryByTestId(panelRoot, "btn-run-tests")!
    expect(runTestsBtn.getAttribute("data-action-kind")).toBe("test")
    clickElement(doc, runTestsBtn)
    await flushMicrotasks()
    expect(impactedTestCalls.length).toBe(1)

    clickElement(doc, queryByTestId(panelRoot, "btn-stage-handoff")!)
    await flushMicrotasks()
    expect(stageHandoffCalls.length).toBe(1)
    assertZeroBannedHumanStrings(collectText(panelRoot), "1:Hub after handoff")

    // Switch to Tab 2:Graph & DB -> latches userSelectedTab
    const graphTabBtn = queryByTestId(panelRoot, "tab-btn-graph")!
    clickElement(doc, graphTabBtn)
    await flushMicrotasks()

    // Live SSE event MUST NOT jump user back to 1:Hub!
    host.emitHubUpdated("receipt", "prj_alpha_12345678")
    await flushMicrotasks()
    expect(queryByTestId(panelRoot, "tab-btn-graph")!.getAttribute("data-active")).toBe("true")

    const graphText = collectText(panelRoot)
    for (const tbl of CANONICAL_SCHEMA_TABLES) {
      expect(graphText).toContain(tbl)
    }
    // Raw SQLite inspector exemption preserves verbatim enums & IDs
    expect(graphText).toContain("VALID")
    expect(graphText).toContain("PASS")
    expect(graphText).toContain("wu_core_12345678")
    expect(graphText).toContain("rcpt_123456789012")

    // Test FTS5 search input
    const searchInput = queryAll(panelRoot, (el) => el.tagName === "INPUT")[0]
    expect(searchInput).toBeDefined()
    inputElement(searchInput!, "control")
    await flushMicrotasks()

    // Switch to Tab 3:Setup & Harnesses
    clickElement(doc, queryByTestId(panelRoot, "tab-btn-setup")!)
    await flushMicrotasks()

    // Live SSE event again preserves Setup tab
    host.emitHubUpdated("init", "prj_alpha_12345678")
    await flushMicrotasks()
    expect(queryByTestId(panelRoot, "tab-btn-setup")!.getAttribute("data-active")).toBe("true")

    const setupText = collectText(panelRoot)
    expect(setupText).toContain("Quarantined Harness")
    expect(setupText).toContain("sha256-verified")
    expect(setupText).toContain("antigravity")
    assertZeroBannedHumanStrings(setupText, "3:Setup & Harnesses")

    // Stage A Deterministic Init uses actionKind="audit" and never calls runImpactedTests
    const testsBeforeAudit = impactedTestCalls.length
    const stageABtn = queryByTestId(panelRoot, "btn-stage-a-init")!
    expect(stageABtn.getAttribute("data-action-kind")).toBe("audit")
    clickElement(doc, stageABtn)
    await flushMicrotasks()
    expect(stageACalls.length).toBe(1)
    expect(impactedTestCalls.length).toBe(testsBeforeAudit)

    // Stage B Agent Semantic Bootstrap executes exact SDK create -> open -> prompt sequence
    const stageBBtn = queryByTestId(panelRoot, "btn-stage-b-bootstrap")!
    expect(stageBBtn.getAttribute("data-action-kind")).toBe("audit")
    const createsBeforeB = host.sessionCreates.length
    const tabsBeforeB = host.openedTabs.length
    const promptsBeforeB = host.sessionPrompts.length
    clickElement(doc, stageBBtn)
    await flushMicrotasks()
    expect(host.sessionCreates.length).toBe(createsBeforeB + 1)
    expect(host.sessionCreates[createsBeforeB]!.location).toEqual({ directory: "/workspace/alpha-repo" })
    expect(host.openedTabs.length).toBe(tabsBeforeB + 1)
    expect(host.openedTabs[tabsBeforeB]!.options?.focus).toBe(true)
    expect(host.sessionPrompts.length).toBe(promptsBeforeB + 1)
    expect(impactedTestCalls.length).toBe(testsBeforeAudit)

    // [Open ACP Harnesses Settings] deep-links to Steward's SettingsPage
    clickElement(doc, queryByTestId(panelRoot, "btn-open-steward-settings")!)
    expect(host.settingsOpened).toEqual(["steward-acp-harnesses"])
  })

  test("Steward-aware ComposerPill: quiet on stay, pulses on split, executes all 4 actions, preserves source draft when session.prompt fails", async () => {
    const { plugin, solid, solidWeb, doc } = await loadGuiPluginInSandbox()

    let failPrompt = false
    const stageHandoffCalls: StageHandoffPacketInput[] = []

    const host = createFakeHost(solid, {
      desktop: true,
      mountedSession: true,
      initialDraftText: "Refactor src/cli/index.ts and src/store/index.ts and src/observers/index.ts",
      initialModel: { providerID: "google", modelID: "gemini-4-neon", variant: "high" },
      sessionMessages: [
        { role: "compaction", id: "m1" },
        { role: "compaction", id: "m2" },
      ],
      stageHandoffHandler: async (input) => {
        stageHandoffCalls.push(input)
        return {
          ok: true,
          project_id: input.projectId,
          packet: { markdown: "# Git Continuity\n\nSuperseded cleanly." },
          successor_run_id: "run_google_successor99",
          supersedes_run_id: input.sourceRunId ?? null,
        }
      },
      sessionPromptImpl: async () => {
        if (failPrompt) throw new Error("Prompt transport error")
        return { ok: true }
      },
    })

    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(host.ctx)
    })
    await flushMicrotasks()

    const pill = host.getRegistrations("composer-pill")[0] as {
      id: string
      show: (input: { session: typeof host.sessionObj; screen: typeof host.screenObj }) => { label: string; tone?: string } | undefined
      menu: (input: { session: typeof host.sessionObj; screen: typeof host.screenObj; close: () => void }) => MiniNode
    }

    // 1. When clean (no compaction epochs, clean draft), ComposerPill stays silent
    const cleanHost = createFakeHost(solid, {
      desktop: true,
      mountedSession: true,
      initialDraftText: "Fix typo in README",
      sessionMessages: [],
      hubHandler: async () => makeDefaultHub({ runs: [] }),
    })
    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(cleanHost.ctx)
    })
    const cleanPill = cleanHost.getRegistrations("composer-pill")[0] as typeof pill
    expect(cleanPill.show({ session: cleanHost.sessionObj, screen: cleanHost.screenObj })).toBeUndefined()

    // 2. With 2 compaction epochs + 3 modules, ComposerPill pulses strong_split
    const shown = pill.show({ session: host.sessionObj, screen: host.screenObj })
    expect(shown).toBeDefined()
    expect(shown!.tone).toBe("danger")
    assertZeroBannedHumanStrings(shown!.label, "ComposerPill.show label")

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
    await flushMicrotasks()

    const menuText = collectText(menuRoot)
    expect(menuText).toContain("google/gemini-4-neon")
    assertZeroBannedHumanStrings(menuText, "ComposerPill.menu")

    // 3. Action: [Continue Here + Attach Drift Summary]
    clickElement(doc, queryByTestId(menuRoot, "pill-continue-attach")!)
    expect(host.attachedParts.length).toBe(1)
    expect(host.attachedParts[0]!.type).toBe("note")
    expect(menuClosed).toBe(true)

    // 4. Action: [Open Fresh Draft]
    clickElement(doc, queryByTestId(menuRoot, "pill-open-draft")!)
    expect(host.openedDrafts.length).toBe(1)
    expect(host.openedDrafts[0]!.prompt).toContain("Refactor src/cli/index.ts")

    // 5. Action: [Send in Fresh Linked Session] -> fails prompt -> MUST NOT clear source composer!
    failPrompt = true
    const attachedBefore = host.attachedParts.length
    clickElement(doc, queryByTestId(menuRoot, "pill-send-fresh")!)
    await flushMicrotasks()
    expect(host.screenObj.composer.text()).toBe("Refactor src/cli/index.ts and src/store/index.ts and src/observers/index.ts")
    expect(host.attachedParts.length).toBe(attachedBefore) // Never attaches to old screen!

    // 6. Action: [Send in Fresh Linked Session] -> succeeds -> clears source composer & converts modelID -> id
    failPrompt = false
    clickElement(doc, queryByTestId(menuRoot, "pill-send-fresh")!)
    await flushMicrotasks()
    expect(host.sessionCreates.length).toBe(2)
    expect(host.sessionCreates[1]!.model).toEqual({
      id: "gemini-4-neon",
      providerID: "google",
      variant: "high",
    })
    expect(host.openedTabs.some((t) => t.options?.focus === true)).toBe(true)
    expect(host.screenObj.composer.text()).toBe("")
    expect(host.attachedParts.length).toBe(attachedBefore) // Still never calls screen.composer.attach on old screen
    expect(stageHandoffCalls.some((c) => c.createSuccessorRun === true)).toBe(true)

    // 7. Action: [Switch Harness / Model]
    clickElement(doc, queryByTestId(menuRoot, "pill-switch-model")!)
    await flushMicrotasks()
    expect(host.setModelCalls.length).toBe(1)
    expect(host.setModelCalls[0]!.modelID).toBe("claude-sonnet-4-5")
  })

  test("Multi-project directory matching: 1:Hub and ComposerPill resolve beta project when session.directory is /workspace/beta-repo", async () => {
    const { plugin, solid, solidWeb, doc } = await loadGuiPluginInSandbox()

    const alphaProj = {
      project_id: "prj_alpha_11111111",
      name: "alpha-repo",
      canonical_root: "/workspace/alpha-repo",
      default_branch: "main",
      last_head_sha: "aaa1111",
      head_sha: "aaa1111",
      init_stage: "B_enriched",
    }
    const betaProj = {
      project_id: "prj_beta_87654321",
      name: "beta-repo",
      canonical_root: "/workspace/beta-repo",
      default_branch: "feat/beta",
      last_head_sha: "bbb2222",
      head_sha: "bbb2222",
      init_stage: "B_enriched",
    }
    const hubRequests: Array<string | null | undefined> = []
    const impactedProjectIds: string[] = []
    const handoffProjectIds: string[] = []

    const host = createFakeHost(solid, {
      desktop: true,
      mountedSession: true,
      directory: "/workspace/beta-repo",
      initialDraftText: "Refactor beta module",
      sessionMessages: [{ type: "compaction", id: "c1" }, { type: "compaction", id: "c2" }],
      hubHandler: async (input) => {
        const pid = typeof input === "string" ? input : input?.projectId
        hubRequests.push(pid)
        if (pid === "prj_beta_87654321") {
          return makeDefaultHub({
            projects: [alphaProj, betaProj],
            project: betaProj,
            runs: [
              {
                run_id: "run_beta_999999999999",
                project_id: "prj_beta_87654321",
                harness: "devin",
                driver: "steward-acp",
                mode: "interactive",
                role: "executor",
                model_ref: "swe-2",
                status: "running",
                native_uri: "devin://ses_active_1",
                last_active_at: 5000,
                staleness: { verdict: "PARTIAL_DRIFT", newerCommits: 6, externalOverlapRatio: 0.4, reason: "Beta drifted" },
              },
            ],
            foreign_run_links: [],
            receipt_badge: "Verified @ bbb2222",
            latest_receipt: {
              receipt_id: "rcpt_beta_1",
              command: "bun test",
              exit_code: 0,
              outcome: "pass",
              git_head_sha: "bbb2222",
              is_stale: 0,
            },
          })
        }
        return makeDefaultHub({
          projects: [alphaProj, betaProj],
          project: alphaProj,
          runs: [],
          foreign_run_links: [],
        })
      },
      impactedTestsHandler: async (input) => {
        impactedProjectIds.push(input.projectId)
        return { ok: true, actionKind: "test", receipt: null }
      },
      stageHandoffHandler: async (input) => {
        handoffProjectIds.push(input.projectId)
        return {
          ok: true,
          project_id: input.projectId,
          packet: { markdown: "# Beta Handoff" },
          successor_run_id: "run_devin_beta2",
          supersedes_run_id: input.sourceRunId ?? null,
        }
      },
    })

    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(host.ctx)
    })
    await flushMicrotasks()

    // setup(ctx) background createLatest resolved beta for ComposerPill
    expect(hubRequests).toContain("prj_beta_87654321")

    const panel = host.getRegistrations("panel")[0] as {
      id: string
      list: (input: { session: typeof host.sessionObj; screen: typeof host.screenObj; open: string[] }) => Array<{ id: string }>
      render: (props: { tab: { id: string }; session: typeof host.sessionObj; screen: typeof host.screenObj }) => MiniNode
    }
    const tab = panel.list({ session: host.sessionObj, screen: host.screenObj, open: [panel.id] })[0]!
    const panelRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => panel.render({ tab, session: host.sessionObj, screen: host.screenObj }) as unknown as import("solid-js").JSX.Element,
        panelRoot as unknown as Element,
      )
    })
    await flushMicrotasks()

    const hubText = collectText(panelRoot)
    expect(hubText).toContain("feat/beta@bbb2222")
    expect(hubText).toContain("Verified @ bbb2222")
    expect(hubText).toContain("devin")

    clickElement(doc, queryByTestId(panelRoot, "btn-run-tests")!)
    await flushMicrotasks()
    expect(impactedProjectIds).toEqual(["prj_beta_87654321"])

    const pill = host.getRegistrations("composer-pill")[0] as {
      show: (input: { session: typeof host.sessionObj; screen: typeof host.screenObj }) => { label: string } | undefined
      menu: (input: { session: typeof host.sessionObj; screen: typeof host.screenObj; close: () => void }) => MiniNode
    }
    expect(pill.show({ session: host.sessionObj, screen: host.screenObj })).toBeDefined()
    const menuRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => pill.menu({ session: host.sessionObj, screen: host.screenObj, close: () => {} }) as unknown as import("solid-js").JSX.Element,
        menuRoot as unknown as Element,
      )
    })
    await flushMicrotasks()
    expect(collectText(menuRoot)).toContain("devin")

    clickElement(doc, queryByTestId(menuRoot, "pill-send-fresh")!)
    await flushMicrotasks()
    expect(handoffProjectIds).toEqual(["prj_beta_87654321"])
  })

  test("Dialog preserves unmodified rawCanonicalRoot for layout.draft and runStageAInit while sanitizing UI display", async () => {
    const { plugin, solid, solidWeb, doc } = await loadGuiPluginInSandbox()
    const rawPath = "/workspace/ses_demo-repo"
    const stageARepos: string[] = []

    const host = createFakeHost(solid, {
      desktop: true,
      mountedSession: false,
      hubHandler: async () =>
        makeDefaultHub({
          projects: [
            {
              project_id: "prj_ses_demo_12345678",
              name: "ses_demo-repo",
              canonical_root: rawPath,
              default_branch: "main",
              last_head_sha: "def5678",
              init_stage: "A_deterministic",
              // Omit summary fields to verify defensive hub fallback
            },
          ],
          project: {
            project_id: "prj_ses_demo_12345678",
            name: "ses_demo-repo",
            canonical_root: rawPath,
            default_branch: "main",
            last_head_sha: "def5678",
          },
          latest_receipt: {
            receipt_id: "rcpt_demo_1",
            command: "bun test",
            exit_code: 0,
            outcome: "pass",
            git_head_sha: "def5678",
            is_stale: 0,
          },
          runs: [
            {
              run_id: "run_demo_1",
              project_id: "prj_ses_demo_12345678",
              status: "running",
              staleness: { verdict: "BEHIND_CLEAN" },
            },
          ],
          foreign_run_links: [],
        }),
      stageAHandler: async (input) => {
        stageARepos.push(input.repoPath)
        return { ok: true, project_id: input.projectId ?? "prj_ses_demo_12345678" }
      },
    })

    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(host.ctx)
    })
    const cmd = host.getRegistrations("command")[0] as { run: () => void }
    cmd.run()

    const dialogRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => host.openedDialogs[0]!.render({ close: () => {} }) as unknown as import("solid-js").JSX.Element,
        dialogRoot as unknown as Element,
      )
    })
    await flushMicrotasks()

    const dlgText = collectText(dialogRoot)
    // Display text is sanitized (no raw ses_) and falls back to hub receipt/run summaries
    assertZeroBannedHumanStrings(dlgText, "Dialog rawCanonicalRoot test")
    expect(dlgText).toContain("Verified @ def5678")
    expect(dlgText).toContain("Behind (clean)")
    expect(dlgText).toContain("1 running")

    clickElement(doc, queryByTestId(dialogRoot, "dialog-init-prj_ses_demo_12345678")!)
    await flushMicrotasks()
    expect(stageARepos).toEqual([rawPath])

    clickElement(doc, queryByTestId(dialogRoot, "dialog-open-draft-prj_ses_demo_12345678")!)
    expect(host.openedDrafts.length).toBe(1)
    expect(host.openedDrafts[0]!.directory).toBe(rawPath)
  })

  test("Wave 2B wire parity: SetupTab camelCase ACP fields, HubTab closeout_gate Outdated + human details, Dialog per-project freshness & zero GLOSSARY Avoid terms, bottom-strip Start Daemon refresh", async () => {
    const { plugin, solid, solidWeb, doc } = await loadGuiPluginInSandbox()

    let hubGetCount = 0
    const host = createFakeHost(solid, {
      desktop: true,
      mountedSession: true,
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
        hubGetCount += 1
        return makeDefaultHub({
          projects: [
            {
              project_id: "prj_alpha_12345678",
              name: "alpha-repo",
              canonical_root: "/repos/alpha-repo",
              default_branch: "main",
              head_sha: "abc1234deadbeef",
              init_stage: "B_enriched",
              active_runs_count: 1,
              worst_staleness_verdict: "VALID",
              receipt_badge: "Outdated",
            },
            {
              project_id: "prj_beta_22222222",
              name: "beta-repo",
              canonical_root: "/repos/beta-repo",
              default_branch: "main",
              head_sha: "def5678deadbeef",
              init_stage: "A_deterministic",
              active_runs_count: 1,
              worst_staleness_verdict: "PARTIAL_DRIFT",
              receipt_badge: "No receipt",
            },
            {
              project_id: "prj_gamma_33333333",
              name: "gamma-repo",
              canonical_root: "/repos/gamma-repo",
              default_branch: "main",
              head_sha: "999aaaa00001111",
              init_stage: "A_deterministic",
              active_runs_count: 0,
              worst_staleness_verdict: null,
              receipt_badge: "No receipt",
            },
          ],
          project: {
            project_id: "prj_alpha_12345678",
            name: "alpha-repo",
            canonical_root: "/repos/alpha-repo",
            default_branch: "main",
            last_head_sha: "abc1234deadbeef",
            init_stage: "B_enriched",
          },
          worktrees: [
            {
              worktree_id: "wt_main",
              project_id: "prj_alpha_12345678",
              path: "/repos/alpha-repo",
              branch: "main",
              head_sha: "abc1234deadbeef",
              material_dirty_count: 1,
              noise_dirty_count: 2,
            },
          ],
          latest_receipt: {
            receipt_id: "rcpt_dirty_1",
            command: "bun test",
            exit_code: 0,
            outcome: "pass",
            git_head_sha: "abc1234deadbeef",
            is_stale: 0,
          },
          receipt_badge: "Verified @ abc1234",
          closeout_gate: {
            ok: false,
            verified: false,
            reason: "stale_dirty_tree_digest",
            details: "Working tree changed after the latest verification run.",
          },
        })
      },
      setupHandler: async () => ({
        ok: true,
        daemonStatus: "running",
        daemon: { ok: true, pid: 100, host: "127.0.0.1", port: 45123 },
        projects_count: 3,
        project: { project_id: "prj_alpha_12345678", init_stage: "B_enriched", canonical_root: "/repos/alpha-repo" },
        harnesses: [{ harness: "opencode", config_path: "/tmp/opencode.json", exists: true, wired: true }],
        acp_registry: {
          available: true,
          entry_count: 2,
          quarantined_count: 1,
          v1_verified_count: 1,
          entries: [
            {
              id: "antigravity-acp",
              name: "Google Antigravity",
              integrityVerdict: "sha256-verified",
              isQuarantined: false,
              quarantine: null,
            },
            {
              id: "vtcode",
              name: "VT Code",
              integrityVerdict: "unpinned-upstream",
              isQuarantined: true,
              quarantine: { harnessId: "vtcode", reason: "Missing windows builds" },
            },
          ],
        },
      }),
    })

    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(host.ctx)
    })
    await flushMicrotasks()

    // 1. Bottom strip Start Daemon triggers bumpRefresh() so hub re-fetches
    const bottomSlot = host.getRegistrations("slot").find((s) => (s as { at: string }).at === "window.bottom") as {
      render: (input: Record<string, never>) => MiniNode
    }
    const bottomRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(() => bottomSlot.render({}) as unknown as import("solid-js").JSX.Element, bottomRoot as unknown as Element)
    })
    const callsBeforeStart = hubGetCount
    clickElement(doc, queryByTestId(bottomRoot, "window-bottom-start-daemon")!)
    await flushMicrotasks()
    expect(hubGetCount).toBeGreaterThan(callsBeforeStart)

    // 2. HubTab renders Outdated (NEVER Verified @ ...) when closeout_gate.verified === false and hides raw snake_case enum
    const panel = host.getRegistrations("panel")[0] as {
      id: string
      list: (input: { session: typeof host.sessionObj; screen: typeof host.screenObj; open: string[] }) => Array<{ id: string }>
      render: (props: { tab: { id: string }; session: typeof host.sessionObj; screen: typeof host.screenObj }) => MiniNode
    }
    const tab = panel.list({ session: host.sessionObj, screen: host.screenObj, open: [panel.id] })[0]!
    const panelRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => panel.render({ tab, session: host.sessionObj, screen: host.screenObj }) as unknown as import("solid-js").JSX.Element,
        panelRoot as unknown as Element,
      )
    })
    await flushMicrotasks()

    const badgeText = collectText(queryByTestId(panelRoot, "hub-receipt-badge")!)
    expect(badgeText).toBe("Outdated")
    const hubText = collectText(panelRoot)
    expect(hubText).not.toContain("stale_dirty_tree_digest")
    expect(hubText).not.toContain("no_receipt")
    expect(hubText).toContain("Working tree changed after the latest verification run.")
    expect(hubText).not.toContain("Workspace noise")
    expect(hubText).toContain("Untracked noise")

    // 3. SetupTab reads camelCase ResolvedHarnessEntry fields (integrityVerdict, isQuarantined, quarantine.reason)
    clickElement(doc, queryByTestId(panelRoot, "tab-btn-setup")!)
    await flushMicrotasks()
    const setupText = collectText(panelRoot)
    expect(setupText).toContain("Google Antigravity")
    expect(setupText).toContain("sha256-verified")
    expect(setupText).toContain("VT Code")
    expect(setupText).toContain("Quarantined Harness")
    expect(setupText).toContain("Missing windows builds")

    // 4. Dialog renders per-project worst_staleness_verdict ("Drifted"), "No runs" for null/0-run projects, and zero GLOSSARY Avoid terms
    const titlebarFn = host.getRegistrations("titlebar-item")[0] as () => { run?: () => void } | undefined
    titlebarFn()?.run?.()
    const dialogRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => host.openedDialogs[0]!.render({ close: () => {} }) as unknown as import("solid-js").JSX.Element,
        dialogRoot as unknown as Element,
      )
    })
    await flushMicrotasks()

    const dialogText = collectText(dialogRoot)
    expect(dialogText).toContain("worktree handoffs")
    expect(dialogText).toContain("Add Repository Folder")
    expect(dialogText.toLowerCase()).not.toContain("workspace")
    expect(dialogText).not.toContain("Cockpit")
    const betaRowText = collectText(queryByTestId(dialogRoot, "dialog-project-prj_beta_22222222")!)
    expect(betaRowText).toContain("Drifted")
    const gammaRowText = collectText(queryByTestId(dialogRoot, "dialog-project-prj_gamma_33333333")!)
    expect(gammaRowText).toContain("No runs")
    expect(gammaRowText).not.toContain("Up to date")
  })

  test("Wave 2B ComposerPill: parses JSON paths_json for TOPIC_SWITCH, counts consecutiveFailingToolLoops, ignores failed compactions, and resolves Steward binding with exact sessionId suffix", async () => {
    const { plugin, solid, solidWeb } = await loadGuiPluginInSandbox()

    // 1. JSON string paths_json prevents false TOPIC_SWITCH on matching path, while unrelated path triggers TOPIC_SWITCH
    const topicHost = createFakeHost(solid, {
      desktop: true,
      mountedSession: true,
      initialDraftText: "Edit src/alpha/core.ts to refine handler",
      sessionMessages: [],
      hubHandler: async () =>
        makeDefaultHub({
          runs: [],
          material_deltas: [],
          commit_batches: [
            {
              batch_id: "cb_json_1",
              commit_sha: "abc1234deadbeef",
              sector: "code",
              summary: "feat: alpha core",
              paths_json: JSON.stringify(["src/alpha/core.ts"]),
            },
          ],
        }),
    })
    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(topicHost.ctx)
    })
    await flushMicrotasks()
    const topicPill = topicHost.getRegistrations("composer-pill")[0] as {
      show: (input: { session: typeof topicHost.sessionObj; screen: typeof topicHost.screenObj }) => { label: string; tone?: string; title?: string } | undefined
      menu: (input: { session: typeof topicHost.sessionObj; screen: typeof topicHost.screenObj; close: () => void }) => MiniNode
    }
    // Same module/path as commit_batches.paths_json -> stay (no false TOPIC_SWITCH!)
    expect(topicPill.show({ session: topicHost.sessionObj, screen: topicHost.screenObj })).toBeUndefined()
    // Unrelated path -> TOPIC_SWITCH suggests split
    topicHost.setDraftText("Rewrite docs/deployment/guide.md for kubernetes")
    const switched = topicPill.show({ session: topicHost.sessionObj, screen: topicHost.screenObj })
    expect(switched).toBeDefined()
    expect(switched!.tone).toBe("warning")

    // 2. Failed compaction messages MUST be excluded from compactionEpochs, while 4 consecutive failing tool calls trigger WINDOW_FATIGUE
    const loopHost = createFakeHost(solid, {
      desktop: true,
      mountedSession: true,
      initialDraftText: "Continue current task",
      sessionMessages: [
        { type: "compaction", status: "failed", error: { type: "provider", message: "timeout" } },
        { type: "compaction", status: "error", error: { message: "aborted" } },
        { role: "compaction", info: { role: "compaction", error: "failed" } },
      ],
      hubHandler: async () => makeDefaultHub({ runs: [] }),
    })
    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(loopHost.ctx)
    })
    await flushMicrotasks()
    const failedCompPill = loopHost.getRegistrations("composer-pill")[0] as typeof topicPill
    // 3 failed compactions -> 0 valid compactions -> stay!
    expect(failedCompPill.show({ session: loopHost.sessionObj, screen: loopHost.screenObj })).toBeUndefined()

    const failingToolsHost = createFakeHost(solid, {
      desktop: true,
      mountedSession: true,
      initialDraftText: "Retry build",
      sessionMessages: [
        {
          type: "assistant",
          content: [
            { type: "tool", id: "t0", name: "bash", state: { status: "completed" } },
            { type: "tool", id: "t1", name: "bash", state: { status: "error" } },
            { type: "tool", id: "t2", name: "bash", state: { status: "error" } },
          ],
        },
        {
          type: "assistant",
          content: [
            { type: "tool", id: "t3", name: "bash", state: { status: "error" } },
            { type: "tool", id: "t4", name: "bash", state: { status: "error" } },
          ],
        },
      ],
      hubHandler: async () => makeDefaultHub({ runs: [] }),
    })
    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(failingToolsHost.ctx)
    })
    await flushMicrotasks()
    const failingToolsPill = failingToolsHost.getRegistrations("composer-pill")[0] as typeof topicPill
    const loopShown = failingToolsPill.show({ session: failingToolsHost.sessionObj, screen: failingToolsHost.screenObj })
    expect(loopShown).toBeDefined()
    expect(loopShown!.tone).toBe("danger")
    expect(loopShown!.label).toContain("failing tool loops")

    // 3. Exact sessionId suffix match (ses_active_1 MUST NOT match ses_active_10) + Steward fallback via foreign_run_links when metadata.steward is absent
    const stewardHost = createFakeHost(solid, {
      desktop: true,
      mountedSession: true,
      initialDraftText: "Continue Steward task",
      sessionMessages: [
        { type: "compaction", status: "completed" },
        { type: "compaction", status: "completed" },
      ],
      hubHandler: async () =>
        makeDefaultHub({
          runs: [
            {
              run_id: "run_wrong_prefix",
              project_id: "prj_alpha_12345678",
              harness: "wrong-harness",
              native_uri: "opencode://session/ses_active_10",
              last_active_at: 9000,
              staleness: { verdict: "SUPERSEDED", newerCommits: 99, externalOverlapRatio: 1 },
            },
            {
              run_id: "run_steward_host",
              project_id: "prj_alpha_12345678",
              harness: "opencode",
              driver: "opencode",
              native_uri: "opencode://session/ses_active_1",
              last_active_at: 5000,
              staleness: { verdict: "VALID", newerCommits: 0, externalOverlapRatio: 0 },
            },
            {
              run_id: "run_steward_devin",
              project_id: "prj_alpha_12345678",
              harness: "devin",
              driver: "steward-acp",
              native_uri: "devin://conv/dv_42",
              last_active_at: 5100,
              staleness: { verdict: "VALID", newerCommits: 0, externalOverlapRatio: 0 },
            },
          ],
          foreign_run_links: [
            {
              host_run_id: "run_steward_host",
              foreign_run_id: "run_steward_devin",
              harness: "devin",
              link_kind: "steward_bridge",
            },
          ],
        }),
    })
    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(stewardHost.ctx)
    })
    await flushMicrotasks()
    const stewardPill = stewardHost.getRegistrations("composer-pill")[0] as typeof topicPill
    const stewardShown = stewardPill.show({ session: stewardHost.sessionObj, screen: stewardHost.screenObj })
    expect(stewardShown).toBeDefined()
    expect(stewardShown!.title).toContain("devin")
    expect(stewardShown!.title).not.toContain("wrong-harness")

    const stewardMenuRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () =>
          stewardPill.menu({
            session: stewardHost.sessionObj,
            screen: stewardHost.screenObj,
            close: () => {},
          }) as unknown as import("solid-js").JSX.Element,
        stewardMenuRoot as unknown as Element,
      )
    })
    await flushMicrotasks()
    const stewardMenuText = collectText(stewardMenuRoot)
    expect(stewardMenuText).toContain("devin")
    expect(stewardMenuText).not.toContain("wrong-harness")
  })

  test("Remediation B GUI polish: HubTab human run statuses & 2-word snake_case closeout guard, Dialog Active freshness for active_runs_count > 0", async () => {
    const { plugin, solid, solidWeb } = await loadGuiPluginInSandbox()

    const host = createFakeHost(solid, {
      desktop: true,
      mountedSession: true,
      hubHandler: async () =>
        makeDefaultHub({
          projects: [
            {
              project_id: "prj_alpha_12345678",
              name: "alpha-repo",
              canonical_root: "/repos/alpha-repo",
              default_branch: "main",
              head_sha: "abc1234deadbeef",
              init_stage: "B_enriched",
              active_runs_count: 1,
              worst_staleness_verdict: "VALID",
              receipt_badge: "No receipt",
            },
            {
              project_id: "prj_active_nonfocus",
              name: "active-nonfocus",
              canonical_root: "/repos/active-nonfocus",
              default_branch: "main",
              head_sha: "111222333444555",
              init_stage: "A_deterministic",
              active_runs_count: 2,
              worst_staleness_verdict: null,
              receipt_badge: "No receipt",
            },
            {
              project_id: "prj_empty_nonfocus",
              name: "empty-nonfocus",
              canonical_root: "/repos/empty-nonfocus",
              default_branch: "main",
              head_sha: "666777888999000",
              init_stage: "A_deterministic",
              active_runs_count: 0,
              worst_staleness_verdict: null,
              receipt_badge: "No receipt",
            },
          ],
          runs: [
            { run_id: "run_1", project_id: "prj_alpha_12345678", harness: "opencode", status: "running", last_active_at: 8000 },
            { run_id: "run_2", project_id: "prj_alpha_12345678", harness: "devin", status: "waiting_human", last_active_at: 7000 },
            { run_id: "run_3", project_id: "prj_alpha_12345678", harness: "antigravity", status: "compacting", last_active_at: 6000 },
            { run_id: "run_4", project_id: "prj_alpha_12345678", harness: "cursor", status: "idle", last_active_at: 5000 },
            { run_id: "run_5", project_id: "prj_alpha_12345678", harness: "claude", status: "completed", last_active_at: 4000 },
            { run_id: "run_6", project_id: "prj_alpha_12345678", harness: "codex", status: "failed", last_active_at: 3000 },
            { run_id: "run_7", project_id: "prj_alpha_12345678", harness: "t3code", status: "aborted", last_active_at: 2000 },
            { run_id: "run_8", project_id: "prj_alpha_12345678", harness: "opencode", status: "stale_snapshot", last_active_at: 1000 },
          ],
          foreign_run_links: [],
          latest_receipt: null,
          receipt_badge: "No receipt",
          closeout_gate: {
            ok: false,
            verified: false,
            reason: "no_receipt",
            details: "Failed check: no_receipt found for HEAD",
          },
        }),
    })

    solid.createRoot((d) => {
      cleanups.push(d)
      plugin.setup!(host.ctx)
    })
    await flushMicrotasks()

    const panel = host.getRegistrations("panel")[0] as {
      id: string
      list: (input: { session: typeof host.sessionObj; screen: typeof host.screenObj; open: string[] }) => Array<{ id: string }>
      render: (props: { tab: { id: string }; session: typeof host.sessionObj; screen: typeof host.screenObj }) => MiniNode
    }
    const tab = panel.list({ session: host.sessionObj, screen: host.screenObj, open: [panel.id] })[0]!
    const panelRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => panel.render({ tab, session: host.sessionObj, screen: host.screenObj }) as unknown as import("solid-js").JSX.Element,
        panelRoot as unknown as Element,
      )
    })
    await flushMicrotasks()

    const hubText = collectText(panelRoot)
    expect(hubText).toContain("Status: Running")
    expect(hubText).toContain("Status: Needs approval")
    expect(hubText).toContain("Status: Compacting")
    expect(hubText).toContain("Status: Idle")
    expect(hubText).toContain("Status: Completed")
    expect(hubText).toContain("Status: Failed")
    expect(hubText).toContain("Status: Stopped")
    expect(hubText).toContain("Status: Outdated snapshot")
    expect(hubText).not.toContain("waiting_human")
    expect(hubText).not.toContain("stale_snapshot")
    // 2-word snake_case guard on closeout_gate.details must catch "no_receipt" and show human copy
    expect(hubText).not.toContain("no_receipt")
    expect(hubText).toContain("No verification receipt recorded yet.")

    // Dialog freshness: non-focused project with active_runs_count > 0 and null verdict shows "Active", never "No runs"
    const titlebarFn = host.getRegistrations("titlebar-item")[0] as () => { run?: () => void } | undefined
    titlebarFn()?.run?.()
    const dialogRoot = new MiniElement("div")
    solid.createRoot((d) => {
      cleanups.push(d)
      solidWeb.render(
        () => host.openedDialogs[0]!.render({ close: () => {} }) as unknown as import("solid-js").JSX.Element,
        dialogRoot as unknown as Element,
      )
    })
    await flushMicrotasks()

    const activeRowText = collectText(queryByTestId(dialogRoot, "dialog-project-prj_active_nonfocus")!)
    expect(activeRowText).toContain("Active")
    expect(activeRowText).toContain("2 running")
    expect(activeRowText).not.toContain("No runs")

    const emptyRowText = collectText(queryByTestId(dialogRoot, "dialog-project-prj_empty_nonfocus")!)
    expect(emptyRowText).toContain("No runs")
    expect(emptyRowText).not.toContain("Active")
  })
})
