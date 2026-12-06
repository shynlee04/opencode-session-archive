#!/usr/bin/env node
// Installer for hivemind-substrate.
//
//   npx hivemind-substrate                   # wire ./opencode.json(c) (project scope)
//   npx hivemind-substrate --project <dir>   # wire <dir>/opencode.json(c)
//   npx hivemind-substrate --project=<dir>   # wire <dir>/opencode.json(c)
//   npx hivemind-substrate --global          # wire ~/.config/opencode/opencode.json(c)
//   npx hivemind-substrate --check           # report only, no writes
//
// Adds a { "package": "hivemind-substrate" } entry to the config's
// "plugins" array, preserving JSONC comments. Idempotent. After the next
// OpenCode reload, the Desktop Control Center (`Ctrl/Cmd+Shift+H` / `/hivemind`),
// cache-safe plugin hooks, and `hivemind` CLI / MCP tools are ready.
//
// Exit codes: 0 ok · 1 usage/io error
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import { applyEdits, modify, parse } from "jsonc-parser"

const PKG = "hivemind-substrate"

const args = process.argv.slice(2)
const flag = (name) => args.includes(name)

function parseProjectFlag(argv) {
  let projectDir = undefined
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i]
    if (tok === "--project") {
      const next = argv[i + 1]
      if (!next || next.startsWith("-")) {
        console.error(`${PKG}: --project requires a directory path`)
        process.exit(1)
      }
      projectDir = next
      i += 1
    } else if (tok.startsWith("--project=")) {
      const val = tok.slice("--project=".length).trim()
      if (!val || val.startsWith("-")) {
        console.error(`${PKG}: --project= requires a valid directory path`)
        process.exit(1)
      }
      projectDir = val
    }
  }
  return projectDir
}

function writeFileAtomic(dstPath, content) {
  const dir = path.dirname(dstPath)
  mkdirSync(dir, { recursive: true })
  const tmpPath = path.join(
    dir,
    `.${path.basename(dstPath)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
  )
  try {
    writeFileSync(tmpPath, content, "utf8")
    renameSync(tmpPath, dstPath)
  } catch (err) {
    try {
      unlinkSync(tmpPath)
    } catch {
      // intentional: best-effort cleanup of temp installer artifact
    }
    throw err
  }
}

if (flag("--help") || flag("-h")) {
  console.log(`Usage: npx ${PKG} [--project <dir> | --project=<dir>] [--global] [--check]`)
  process.exit(0)
}
if (flag("--version")) {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
  console.log(pkg.version)
  process.exit(0)
}

const projectArg = parseProjectFlag(args)
const isGlobal = flag("--global")
if (isGlobal && projectArg !== undefined) {
  console.error(`${PKG}: specify either --global or --project <dir>, not both`)
  process.exit(1)
}

function isMatchingPluginSpec(spec) {
  if (typeof spec !== "string") return false
  const trimmed = spec.trim()
  if (!trimmed) return false
  const normalizedPkg = trimmed.startsWith("npm:") ? trimmed.slice(4) : trimmed
  const atIdx = normalizedPkg.indexOf("@")
  const pkgName = atIdx <= 0 ? normalizedPkg : normalizedPkg.slice(0, atIdx)
  if (pkgName === PKG) return true

  let pathStr = trimmed
  if (pathStr.startsWith("file://")) {
    try {
      pathStr = decodeURIComponent(new URL(pathStr).pathname)
    } catch {
      // intentional: malformed file:// URL treated as non-matching plugin spec
      return false
    }
  }
  const segments = pathStr.replace(/\\/g, "/").replace(/\/+$/, "").split("/").filter(Boolean)
  if (segments[segments.length - 1] === PKG) return true
  const pkgIdx = segments.lastIndexOf(PKG)
  if (pkgIdx !== -1 && segments[pkgIdx + 1] === ".local-builds") {
    return true
  }
  return false
}

const baseDir = isGlobal
  ? path.join(homedir(), ".config", "opencode")
  : path.resolve(projectArg ?? ".")
const jsoncCandidate = path.join(baseDir, "opencode.jsonc")
const jsonCandidate = path.join(baseDir, "opencode.json")
const configPath = existsSync(jsoncCandidate) ? jsoncCandidate : jsonCandidate

const check = flag("--check")
const scope = isGlobal ? "global" : `project ${path.dirname(configPath)}`

const existed = existsSync(configPath)
const before = existed ? readFileSync(configPath, "utf8") : ""

let config = {}
if (before.trim().length > 0) {
  const parseErrors = []
  const parsed = parse(before, parseErrors, { allowTrailingComma: true })
  if (parseErrors.length > 0 || typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    const reason = parseErrors.length > 0 ? "contains invalid JSONC syntax" : "does not hold a JSON object"
    console.error(`${PKG}: ${configPath} ${reason}; edit it by hand`)
    process.exit(1)
  }
  config = parsed
}

if (config.plugins !== undefined && !Array.isArray(config.plugins)) {
  console.error(`${PKG}: ${configPath} has a non-array "plugins" field; edit it by hand`)
  process.exit(1)
}

const plugins = config.plugins ?? []
const installed = plugins.some((entry) =>
  isMatchingPluginSpec(typeof entry === "string" ? entry : entry?.package),
)

if (installed) {
  console.log(`${PKG}: already wired in ${configPath}`)
  process.exit(0)
}
if (check) {
  console.log(`${PKG}: not wired in ${configPath} (${scope}); run without --check to install`)
  process.exit(0)
}

const entry = { package: PKG }
const after =
  before.trim().length === 0
    ? JSON.stringify({ $schema: "https://opencode.ai/config.json", plugins: [entry] }, null, 2) + "\n"
    : applyEdits(
        before,
        modify(before, ["plugins", plugins.length], entry, {
          formattingOptions: { tabSize: 2, insertSpaces: true },
        }),
      )

if (existed) {
  writeFileAtomic(`${configPath}.bak`, before)
}
writeFileAtomic(configPath, after)
console.log(`${PKG}: added plugin entry to ${configPath}`)
console.log(
  `Reload OpenCode (or restart it), then open Hivemind Control Center (Ctrl/Cmd+Shift+H or /hivemind) or use the \`hivemind\` CLI & MCP tools.`,
)
