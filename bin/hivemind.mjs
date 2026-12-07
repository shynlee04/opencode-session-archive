#!/usr/bin/env node
// Node-or-Bun safe CLI launcher for hivemind-substrate.
// Works reliably from any external directory, global install, npx cache, or symlinked bin.
import { spawnSync } from "node:child_process"
import { existsSync, realpathSync, statSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const BUN_BINARY_BASENAME_RE = /^bun(?:\.exe)?$/i

function safeRealpath(target) {
  try {
    return realpathSync(target)
  } catch {
    return target
  }
}

function isRegularFile(target) {
  if (!target) return false
  try {
    return statSync(target).isFile()
  } catch {
    return false
  }
}

function isBunBinary(candidate) {
  const trimmed = typeof candidate === "string" ? candidate.trim() : ""
  if (!trimmed || !isRegularFile(trimmed)) return false
  if (!BUN_BINARY_BASENAME_RE.test(path.basename(trimmed))) return false
  const resolved = safeRealpath(trimmed)
  return BUN_BINARY_BASENAME_RE.test(path.basename(resolved))
}

function resolveBunExecutable() {
  if (process.env.HIVEMIND_BUN_BIN !== undefined) {
    const override = process.env.HIVEMIND_BUN_BIN.trim()
    return override && isBunBinary(override) ? safeRealpath(override) : null
  }

  if (typeof process.versions?.bun === "string" && isBunBinary(process.execPath)) {
    return safeRealpath(process.execPath)
  }

  const userHome = process.env.HOME?.trim() || os.homedir()
  const names = process.platform === "win32" ? ["bun.exe", "bun"] : ["bun"]
  const candidateDirs = []
  const seenDirs = new Set()
  const addDir = (dir) => {
    const clean = typeof dir === "string" ? dir.trim() : ""
    if (!clean || seenDirs.has(clean)) return
    seenDirs.add(clean)
    candidateDirs.push(clean)
  }

  for (const part of (process.env.PATH ?? "").split(path.delimiter)) {
    addDir(part)
  }
  if (process.env.BUN_INSTALL?.trim()) {
    addDir(path.join(process.env.BUN_INSTALL.trim(), "bin"))
  }
  addDir(path.join(userHome, ".bun", "bin"))
  addDir(path.join(userHome, ".local", "bin"))
  addDir("/opt/homebrew/bin")
  addDir("/usr/local/bin")
  addDir(path.join(userHome, ".mise", "shims"))
  addDir(path.join(userHome, ".asdf", "shims"))
  addDir(path.join(userHome, ".volta", "bin"))
  addDir(path.join(userHome, ".npm-global", "bin"))

  for (const dir of candidateDirs) {
    for (const name of names) {
      const candidate = path.join(dir, name)
      if (isBunBinary(candidate)) {
        return safeRealpath(candidate)
      }
    }
  }

  return null
}

function resolveCliEntrypoint() {
  const selfReal = safeRealpath(fileURLToPath(import.meta.url))
  const defaultUrl = new URL("../src/cli/index.ts", import.meta.url)
  const siblingCandidate = path.resolve(path.dirname(selfReal), "../src/cli/index.ts")
  const rawEntry = existsSync(siblingCandidate) ? siblingCandidate : fileURLToPath(defaultUrl)
  return safeRealpath(rawEntry)
}

function buildChildPath(existingPath, bunDir) {
  const seen = new Set()
  const parts = []
  const add = (dir) => {
    const clean = typeof dir === "string" ? dir.trim() : ""
    if (!clean || seen.has(clean)) return
    seen.add(clean)
    parts.push(clean)
  }
  add(bunDir)
  for (const p of (existingPath ?? "").split(path.delimiter)) {
    add(p)
  }
  return parts.join(path.delimiter)
}

const bunBin = resolveBunExecutable()
if (!bunBin) {
  process.stderr.write(
    [
      "hivemind: Bun runtime (>= 1.4.5) is required to run the Hivemind CLI.",
      'Install Bun from https://bun.sh/ (e.g. `curl -fsSL https://bun.sh/install | bash`) and ensure "bun" is on PATH,',
      "or set HIVEMIND_BUN_BIN=/path/to/bun.",
    ].join("\n") + "\n",
  )
  process.exit(1)
}

const cliEntry = resolveCliEntrypoint()
if (!isRegularFile(cliEntry)) {
  process.stderr.write(`hivemind: CLI entrypoint not found at ${cliEntry}\n`)
  process.exit(1)
}

const childEnv = {
  ...process.env,
  PATH: buildChildPath(process.env.PATH, path.dirname(bunBin)),
}

const result = spawnSync(bunBin, ["run", cliEntry, ...process.argv.slice(2)], {
  stdio: "inherit",
  env: childEnv,
})

if (result.error) {
  process.stderr.write(`hivemind: failed to execute ${bunBin}: ${result.error.message}\n`)
  process.exit(1)
}

if (result.signal) {
  try {
    process.kill(process.pid, result.signal)
  } catch {
    process.exit(1)
  }
  process.exit(1)
}

process.exit(result.status ?? 1)
