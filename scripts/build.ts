import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { builtinModules, isBuiltin } from "node:module"
import path from "node:path"
import { pathToFileURL } from "node:url"
import * as babel from "@babel/core"
import presetTypescript from "@babel/preset-typescript"
import presetSolid from "babel-preset-solid"
import ts from "typescript"

const root = path.dirname(import.meta.dir)

// ---------------------------------------------------------------------------
// 1. Cache-safe OpenCode V2 server bundle (`src/surfaces/opencode.ts` -> `dist/session-archive.ts`)
// ---------------------------------------------------------------------------

const result = await Bun.build({
  entrypoints: [path.join(root, "src/surfaces/opencode.ts")],
  target: "bun",
  format: "esm",
  external: ["bun:*", "node:*"],
})

if (!result.success) {
  for (const log of result.logs) console.error(log)
  process.exit(1)
}

const output = result.outputs[0]
if (!output) {
  console.error("build: missing server bundle output")
  process.exit(1)
}
const code = await output.text()

// The installed plugin is a single self-contained file: the host provides
// "@opencode/plugin" only as types, so every import it uses at runtime is
// type-only and erased. Any runtime import that survives the bundle must be a
// bun:/node: builtin — anything else is a packaging bug. Bun may emit builtins
// without the node: prefix ("fs", "path"), so bare builtin names count too.
const forbidden = [...code.matchAll(/(?:import|export)[^'"]*from\s+['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]/g)]
  .map((m) => m[1] ?? m[2])
  .filter(
    (spec): spec is string =>
      typeof spec === "string" &&
      !spec.startsWith("bun:") &&
      !spec.startsWith("node:") &&
      !builtinModules.includes(spec) &&
      !builtinModules.includes(`node:${spec}`),
  )
if (forbidden.length > 0) {
  console.error(`build: non-builtin imports survived the bundle: ${forbidden.join(", ")}`)
  process.exit(1)
}

const header = [
  "// @ts-nocheck",
  "// session-archive — OpenCode V2 plugin (generated bundle; do not edit).",
  "// Install: copy this file into <project>/.opencode/plugins/ (project scope)",
  "// or ~/.config/opencode/plugins/ (global).",
  "",
].join("\n")

const bundledServerCode = header + code

const distDir = path.join(root, "dist")
mkdirSync(distDir, { recursive: true })

// Clean up any stale Wave 2/3 legacy artifacts under dist/
const staleDistTui = path.join(distDir, "tui.tsx")
if (existsSync(staleDistTui)) {
  rmSync(staleDistTui, { force: true })
}
const staleDistSrc = path.join(distDir, "src")
if (existsSync(staleDistSrc)) {
  rmSync(staleDistSrc, { recursive: true, force: true })
}

const target = path.join(distDir, "session-archive.ts")
writeFileSync(target, bundledServerCode)

const legacySingleFilePlugin = path.join(root, ".opencode/plugins/session-archive.ts")
if (existsSync(legacySingleFilePlugin)) {
  rmSync(legacySingleFilePlugin, { force: true })
}
const legacyDirPlugin = path.join(root, ".opencode/plugins/hivemind-substrate")
if (existsSync(legacyDirPlugin)) {
  rmSync(legacyDirPlugin, { recursive: true, force: true })
}

console.log(`wrote ${path.relative(root, target)} (${Buffer.byteLength(bundledServerCode)} bytes)`)

// ---------------------------------------------------------------------------
// 2. Desktop GUI bundle (`src/surfaces/gui.tsx` -> `dist/gui-experimental.cjs`, Solid DOM CJS)
// ---------------------------------------------------------------------------

const guiModulesUrl = pathToFileURL(path.join(root, "node_modules/@opencode/plugin/dist/gui/modules.js")).href
const guiModuleLists = (await import(guiModulesUrl)) as {
  readonly pluginSharedModules: readonly string[]
  readonly pluginWindowModules: readonly string[]
}
const allowedGuiModules = new Set<string>([
  ...guiModuleLists.pluginSharedModules,
  ...guiModuleLists.pluginWindowModules,
])

const guiSolidPlugin: import("bun").BunPlugin = {
  name: "opencode-gui-solid-dom",
  setup(build) {
    build.onResolve({ filter: /\.css(?:\?inline)?$/ }, (args) => {
      const rel = args.path.replace(/\?inline$/, "")
      const resolved = path.resolve(path.dirname(args.importer), rel)
      const repoRel = path.relative(root, resolved).split(path.sep).join("/")
      return { path: repoRel, namespace: "css-inline" }
    })

    build.onLoad({ filter: /.*/, namespace: "css-inline" }, (args) => {
      const css = readFileSync(path.resolve(root, args.path), "utf8")
      return { contents: `export default ${JSON.stringify(css)}`, loader: "js" }
    })

    build.onResolve({ filter: /^(?:effect|solid-js|@opencode)(?:\/|$)/ }, (args) => {
      if (allowedGuiModules.has(args.path)) {
        return { path: args.path, external: true }
      }
      throw new Error(
        `build: "${args.path}" is not an OpenCode GUI host-provided module (${[...allowedGuiModules].join(", ")})`,
      )
    })

    build.onLoad({ filter: /[\\/]src[\\/]surfaces[\\/](?:gui\.tsx|lib[\\/]gui[\\/].*\.tsx)$/ }, async (args) => {
      const source = readFileSync(args.path, "utf8")
      const transformed = await babel.transformAsync(source, {
        filename: args.path,
        babelrc: false,
        configFile: false,
        presets: [
          [presetSolid, { generate: "dom", hydratable: false }],
          [presetTypescript, { isTSX: true, allExtensions: true }],
        ],
      })
      if (!transformed?.code) {
        throw new Error(`build: Babel Solid-DOM transform produced empty output for ${args.path}`)
      }
      return { contents: transformed.code, loader: "js" }
    })
  },
}

const guiBuildResult = await Bun.build({
  entrypoints: [path.join(root, "src/surfaces/gui.tsx")],
  target: "browser",
  format: "cjs",
  external: [...allowedGuiModules, "electron", "node:*"],
  plugins: [guiSolidPlugin],
})

if (!guiBuildResult.success) {
  for (const log of guiBuildResult.logs) console.error(log)
  process.exit(1)
}

if (guiBuildResult.outputs.length !== 1) {
  console.error(`build: expected single CJS GUI chunk, got ${guiBuildResult.outputs.length}`)
  process.exit(1)
}

const guiCode = await guiBuildResult.outputs[0]!.text()

// AST check on generated CJS: zero disallowed require(...), zero dynamic import(...)
const guiAst = ts.createSourceFile("gui-experimental.cjs", guiCode, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
const guiRequires: string[] = []
const guiDynamicImports: string[] = []

function scanGuiAst(node: ts.Node): void {
  if (ts.isCallExpression(node)) {
    const firstArg = node.arguments[0]
    if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      guiDynamicImports.push(firstArg && ts.isStringLiteralLike(firstArg) ? firstArg.text : "<dynamic>")
    } else if (ts.isIdentifier(node.expression) && node.expression.text === "require") {
      if (firstArg && ts.isStringLiteralLike(firstArg)) {
        guiRequires.push(firstArg.text)
      } else {
        guiRequires.push("<non-literal>")
      }
    }
  }
  ts.forEachChild(node, scanGuiAst)
}
scanGuiAst(guiAst)

if (guiDynamicImports.length > 0) {
  console.error(`build: dynamic import() forbidden in dist/gui-experimental.cjs: ${guiDynamicImports.join(", ")}`)
  process.exit(1)
}

const disallowedGuiRequires = guiRequires.filter(
  (spec) => !allowedGuiModules.has(spec) && spec !== "electron" && !isBuiltin(spec),
)
if (disallowedGuiRequires.length > 0) {
  console.error(`build: disallowed requires in dist/gui-experimental.cjs: ${disallowedGuiRequires.join(", ")}`)
  process.exit(1)
}

// Window-sandbox verification: provide ONLY host-allowed GUI modules, ZERO node:*/electron stubs
const solidCjs = loadCjsText(path.join(root, "node_modules/solid-js/dist/solid.cjs"), () => ({}))
const solidStoreCjs = loadCjsText(path.join(root, "node_modules/solid-js/store/dist/store.cjs"), (id) => {
  if (id === "solid-js") return solidCjs
  throw new Error(`build: unexpected solid-js/store require(${id})`)
})
const solidWebCjs = loadCjsText(path.join(root, "node_modules/solid-js/web/dist/web.cjs"), (id) => {
  if (id === "solid-js") return solidCjs
  throw new Error(`build: unexpected solid-js/web require(${id})`)
})
const effectMod = await import("effect")
const pluginGuiSdkBuild = await Bun.build({
  entrypoints: [path.join(root, "node_modules/@opencode/plugin/dist/gui/index.js")],
  target: "browser",
  format: "cjs",
  external: ["effect", "solid-js", "solid-js/store"],
})
if (!pluginGuiSdkBuild.success || pluginGuiSdkBuild.outputs.length !== 1) {
  console.error("build: failed to compile @opencode/plugin/gui for window-sandbox verification")
  process.exit(1)
}
const pluginGuiSdkCode = await pluginGuiSdkBuild.outputs[0]!.text()
const pluginGuiMod = { exports: {} as Record<string, unknown> }
new Function("require", "module", "exports", pluginGuiSdkCode)(
  (id: string) => {
    if (id === "solid-js") return solidCjs
    if (id === "solid-js/store") return solidStoreCjs
    if (id === "effect") return effectMod
    throw new Error(`build: unexpected @opencode/plugin/gui require(${id})`)
  },
  pluginGuiMod,
  pluginGuiMod.exports,
)

const sandboxModules: Record<string, unknown> = {
  effect: effectMod,
  "solid-js": solidCjs,
  "solid-js/web": solidWebCjs,
  "solid-js/store": solidStoreCjs,
  "@opencode/plugin/gui": pluginGuiMod.exports,
  "@opencode/plugin/gui/main": pluginGuiMod.exports,
}

const evalMod = { exports: {} as { default?: { main?: unknown; setup?: unknown } } }
const prevWindowDesc = Object.getOwnPropertyDescriptor(globalThis, "window")
const prevDocumentDesc = Object.getOwnPropertyDescriptor(globalThis, "document")
const minimalDoc = { addEventListener() {}, removeEventListener() {} }
Object.defineProperty(globalThis, "document", { value: minimalDoc, configurable: true, writable: true })
Object.defineProperty(globalThis, "window", { value: { document: minimalDoc }, configurable: true, writable: true })
try {
  new Function("require", "module", "exports", guiCode)(
    (id: string) => {
      if (id in sandboxModules) return sandboxModules[id]
      if (allowedGuiModules.has(id)) return {}
      throw new Error(`build: window-sandbox evaluation forbade require("${id}") at top level`)
    },
    evalMod,
    evalMod.exports,
  )
} finally {
  if (prevWindowDesc) Object.defineProperty(globalThis, "window", prevWindowDesc)
  else Reflect.deleteProperty(globalThis, "window")
  if (prevDocumentDesc) Object.defineProperty(globalThis, "document", prevDocumentDesc)
  else Reflect.deleteProperty(globalThis, "document")
}

if (typeof evalMod.exports.default?.setup !== "function" || typeof evalMod.exports.default?.main !== "function") {
  console.error("build: dist/gui-experimental.cjs default export must expose setup() and main() functions")
  process.exit(1)
}

function loadCjsText(filePath: string, reqFn: (id: string) => unknown): unknown {
  const cjsCode = readFileSync(filePath, "utf8")
  const m = { exports: {} as unknown }
  new Function("require", "module", "exports", cjsCode)(reqFn, m, m.exports)
  return m.exports
}

const guiTarget = path.join(distDir, "gui-experimental.cjs")
writeFileSync(guiTarget, guiCode)
console.log(`wrote ${path.relative(root, guiTarget)} (${Buffer.byteLength(guiCode)} bytes)`)

// ---------------------------------------------------------------------------
// 3. Packaging parity verification (launchers + 4-skill pack)
// ---------------------------------------------------------------------------

const launcherTargets = ["bin/hivemind.mjs", "bin/install.mjs"]
for (const rel of launcherTargets) {
  const abs = path.join(root, rel)
  if (!existsSync(abs)) {
    console.error(`build: missing CLI launcher ${rel}`)
    process.exit(1)
  }
  chmodSync(abs, 0o755)
}

const bundledSkills = [
  "skills/hivemind-workflow-init/SKILL.md",
  "skills/hivemind-project-init/SKILL.md",
  "skills/hivemind-breakdown-and-spec/SKILL.md",
  "skills/hivemind-loop-and-memory/SKILL.md",
]
for (const rel of bundledSkills) {
  const abs = path.join(root, rel)
  if (!existsSync(abs)) {
    console.error(`build: missing bundled skill ${rel}`)
    process.exit(1)
  }
}

