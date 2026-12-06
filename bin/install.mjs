#!/usr/bin/env node
// Installer for hivemind-substrate.
//
//   npx hivemind-substrate                   # wire ./opencode.json(c) + setup harnesses & 4 skills (project scope)
//   npx hivemind-substrate --project <dir>   # wire <dir>/opencode.json(c) + setup harnesses & 4 skills
//   npx hivemind-substrate --project=<dir>   # wire <dir>/opencode.json(c) + setup harnesses & 4 skills
//   npx hivemind-substrate --global          # wire ~/.config/opencode/opencode.json(c) + global setup & skills
//   npx hivemind-substrate --only-opencode   # wire opencode.json(c) only (skip standalone harnesses & skills)
//   npx hivemind-substrate --skip-opencode   # wire standalone harnesses & 4 skills without touching opencode.json(c)
//   npx hivemind-substrate --check           # report only, no writes
//
// Adds a { "package": "hivemind-substrate" } entry to the config's
// "plugins" array, preserving JSONC comments (never sets eager: true),
// and runs idempotent `hivemind setup` + `hivemind setup-skills` (4 skills).
//
// Exit codes: 0 ok · 1 usage/io error
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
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

function resolveHivemindLauncherPath() {
  const defaultPath = fileURLToPath(new URL("./hivemind.mjs", import.meta.url))
  try {
    const selfReal = realpathSync(fileURLToPath(import.meta.url))
    const sibling = path.resolve(path.dirname(selfReal), "hivemind.mjs")
    if (existsSync(sibling)) return realpathSync(sibling)
  } catch {
    // intentional: fall back to import.meta.url sibling path
  }
  return defaultPath
}

function runHivemindSubcommand(launcherPath, subArgs) {
  const res = spawnSync(process.execPath, [launcherPath, ...subArgs], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  })
  const stdout = typeof res.stdout === "string" ? res.stdout : ""
  const stderr = typeof res.stderr === "string" ? res.stderr : ""
  const missingBun =
    stderr.includes("Bun runtime") ||
    stderr.includes("HIVEMIND_BUN_BIN") ||
    Boolean(res.error)
  if (res.status !== 0) {
    return { ok: false, missingBun, stdout, stderr }
  }
  try {
    return { ok: true, missingBun: false, json: JSON.parse(stdout), stdout, stderr }
  } catch {
    return { ok: true, missingBun: false, json: null, stdout, stderr }
  }
}

if (flag("--help") || flag("-h")) {
  console.log(
    `Usage: npx ${PKG} [--project <dir> | --project=<dir>] [--global] [--only-opencode | --skip-opencode] [--check]`,
  )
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

const projectRoot = path.resolve(projectArg ?? ".")
const baseDir = isGlobal ? path.join(homedir(), ".config", "opencode") : projectRoot
const jsoncCandidate = path.join(baseDir, "opencode.jsonc")
const jsonCandidate = path.join(baseDir, "opencode.json")
const configPath = existsSync(jsoncCandidate) ? jsoncCandidate : jsonCandidate

const check = flag("--check")
const onlyOpencode = flag("--only-opencode")
const skipOpencode = flag("--skip-opencode")
if (onlyOpencode && skipOpencode) {
  console.error(`${PKG}: specify either --only-opencode or --skip-opencode, not both`)
  process.exit(1)
}
const scope = isGlobal ? "global" : `project ${path.dirname(configPath)}`

let existed = false
let before = ""
let plugins = []
let installed = false

if (!skipOpencode) {
  existed = existsSync(configPath)
  before = existed ? readFileSync(configPath, "utf8") : ""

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

  plugins = config.plugins ?? []
  installed = plugins.some((entry) =>
    isMatchingPluginSpec(typeof entry === "string" ? entry : entry?.package),
  )
}

const scopeArgs = isGlobal ? ["--global"] : ["--project", projectRoot]
const launcherPath = resolveHivemindLauncherPath()

if (check) {
  if (skipOpencode) {
    console.log(`${PKG}: skipped opencode.json(c) check (--skip-opencode)`)
  } else if (installed) {
    console.log(`${PKG}: already wired in ${configPath}`)
  } else {
    console.log(`${PKG}: not wired in ${configPath} (${scope}); run without --check to install`)
  }
  if (!onlyOpencode && existsSync(launcherPath)) {
    const setupCheck = runHivemindSubcommand(launcherPath, ["setup", ...scopeArgs, "--check", "--json"])
    const skillsCheck = runHivemindSubcommand(launcherPath, ["setup-skills", ...scopeArgs, "--check", "--json"])
    if (setupCheck.ok && setupCheck.json) {
      const targets = Array.isArray(setupCheck.json.targets) ? setupCheck.json.targets : []
      const upToDate = targets.filter((t) => t?.up_to_date === true).length
      console.log(`${PKG}: harness MCP/hooks check (${scope}): ${upToDate}/${targets.length} up to date`)
    }
    if (skillsCheck.ok && skillsCheck.json) {
      const count = Number(skillsCheck.json.skills_count ?? 0)
      console.log(
        `${PKG}: 4-skill pack check (${scope}): installed=${Boolean(skillsCheck.json.installed)}, up_to_date=${Boolean(skillsCheck.json.up_to_date)} (${count} skills)`,
      )
    }
  }
  process.exit(0)
}

if (skipOpencode) {
  console.log(`${PKG}: skipped opencode.json(c) (--skip-opencode)`)
} else if (installed) {
  console.log(`${PKG}: already wired in ${configPath}`)
} else {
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
}

if (!onlyOpencode && existsSync(launcherPath)) {
  const setupRes = runHivemindSubcommand(launcherPath, ["setup", ...scopeArgs, "--json"])
  const skillsRes = runHivemindSubcommand(launcherPath, ["setup-skills", ...scopeArgs, "--json"])

  if (!setupRes.ok || !skillsRes.ok) {
    if (setupRes.missingBun || skillsRes.missingBun) {
      console.warn(
        `${PKG}: Bun runtime unavailable; skipped standalone harness MCP and 4-skill pack setup. Install Bun and run \`hivemind setup\` + \`hivemind setup-skills\`.`,
      )
    } else {
      const reason = (!setupRes.ok ? setupRes.stderr : skillsRes.stderr).trim()
      console.error(`${PKG}: unified setup failed: ${reason || "unknown error"}`)
      process.exit(1)
    }
  } else {
    const targets = Array.isArray(setupRes.json?.targets) ? setupRes.json.targets : []
    const changed = targets.filter((t) => t?.action === "installed" || t?.action === "updated").length
    const skillsCount = Number(skillsRes.json?.skills_count ?? 4)
    const skillsAction = String(skillsRes.json?.action ?? "installed")
    console.log(
      `${PKG}: harness setup (${scope}): ${changed} updated, ${targets.length - changed} unchanged; skills (${skillsCount}): ${skillsAction}`,
    )
  }
}

console.log(
  `Reload OpenCode (or restart it), then open Hivemind Control Center (Ctrl/Cmd+Shift+H or /hivemind) or use the \`hivemind\` CLI & MCP tools.`,
)
