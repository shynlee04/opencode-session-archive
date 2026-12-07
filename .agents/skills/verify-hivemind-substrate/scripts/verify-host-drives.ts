// Audited read-only drives (Drive A dist sandbox, Drive C realdb sidecars, Drive D dogfooding parity).
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import {
  assertCheck,
  collectRevision,
  redactReport,
  runSync,
  type CheckResult,
  type EvidenceReport,
} from "./verify-fixtures.ts"

const MAX_TRAJECTORY_BYTES = 50 * 1024

export async function runDriveADist(repoRoot: string): Promise<{ report: EvidenceReport; exitCode: number }> {
  const checks: CheckResult[] = []
  const distPath = path.join(repoRoot, "dist/gui-experimental.cjs")

  const t0 = performance.now()
  if (!existsSync(distPath)) {
    assertCheck(checks, "driveA.gui_bundle_exists", "dist/gui-experimental.cjs exists", "missing", false, performance.now() - t0)
  } else {
    const distCode = readFileSync(distPath, "utf8")
    const executableCode = distCode
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("//"))
      .join("\n")
    const hasVarDirname = distCode.includes("var __dirname =")
    const hasExecDirname = executableCode.includes("__dirname")
    const hasRepoRootLeak = executableCode.includes(repoRoot)
    assertCheck(
      checks,
      "driveA.gui_zero_executable_leaks",
      "0 var __dirname, 0 executable __dirname, 0 REPO_ROOT leaks",
      `varDirname=${hasVarDirname}, execDirname=${hasExecDirname}, repoRootLeak=${hasRepoRootLeak}`,
      !hasVarDirname && !hasExecDirname && !hasRepoRootLeak,
      performance.now() - t0,
      { bundle_bytes: Buffer.byteLength(distCode, "utf8") },
    )

    const t1 = performance.now()
    const guiModulesUrl = pathToFileURL(path.join(repoRoot, "node_modules/@opencode/plugin/dist/gui/modules.js")).href
    const guiModuleLists = (await import(guiModulesUrl)) as {
      readonly pluginSharedModules: readonly string[]
      readonly pluginWindowModules: readonly string[]
    }
    const allowed = new Set<string>([...guiModuleLists.pluginSharedModules, ...guiModuleLists.pluginWindowModules])
    const loadCjs = (filePath: string, reqFn: (id: string) => unknown): Record<string, unknown> => {
      const m = { exports: {} as Record<string, unknown> }
      new Function("require", "module", "exports", readFileSync(filePath, "utf8"))(reqFn, m, m.exports)
      return m.exports
    }
    const solidCjs = loadCjs(path.join(repoRoot, "node_modules/solid-js/dist/solid.cjs"), () => ({}))
    const solidStoreCjs = loadCjs(path.join(repoRoot, "node_modules/solid-js/store/dist/store.cjs"), (id) => {
      if (id === "solid-js") return solidCjs
      throw new Error(`unexpected solid-js/store require(${id})`)
    })
    const solidWebCjs = loadCjs(path.join(repoRoot, "node_modules/solid-js/web/dist/web.cjs"), (id) => {
      if (id === "solid-js") return solidCjs
      throw new Error(`unexpected solid-js/web require(${id})`)
    })
    const effectMod = await import("effect")
    const sdkBuild = await Bun.build({
      entrypoints: [path.join(repoRoot, "node_modules/@opencode/plugin/dist/gui/index.js")],
      target: "browser",
      format: "cjs",
      external: ["effect", "solid-js", "solid-js/store"],
    })
    const sdkCode = sdkBuild.success && sdkBuild.outputs[0] ? await sdkBuild.outputs[0].text() : ""
    const sdkMod = { exports: {} as Record<string, unknown> }
    new Function("require", "module", "exports", sdkCode)(
      (id: string) => {
        if (id === "solid-js") return solidCjs
        if (id === "solid-js/store") return solidStoreCjs
        if (id === "effect") return effectMod
        throw new Error(`unexpected @opencode/plugin/gui require(${id})`)
      },
      sdkMod,
      sdkMod.exports,
    )
    const sandboxModules: Record<string, unknown> = {
      effect: effectMod,
      "solid-js": solidCjs,
      "solid-js/web": solidWebCjs,
      "solid-js/store": solidStoreCjs,
      "@opencode/plugin/gui": sdkMod.exports,
      "@opencode/plugin/gui/main": sdkMod.exports,
    }
    const evalMod = { exports: {} as { default?: { setup?: unknown; main?: unknown } } }
    const prevWindow = Object.getOwnPropertyDescriptor(globalThis, "window")
    const prevDoc = Object.getOwnPropertyDescriptor(globalThis, "document")
    const minimalDoc = { addEventListener() {}, removeEventListener() {} }
    Object.defineProperty(globalThis, "document", { value: minimalDoc, configurable: true, writable: true })
    Object.defineProperty(globalThis, "window", { value: { document: minimalDoc }, configurable: true, writable: true })
    let sandboxError: string | null = null
    try {
      new Function("require", "module", "exports", distCode)(
        (id: string) => {
          if (id in sandboxModules) return sandboxModules[id]
          if (allowed.has(id)) return {}
          throw new Error(`forbidden top-level require("${id}") in 3-arg window sandbox`)
        },
        evalMod,
        evalMod.exports,
      )
    } catch (err) {
      sandboxError = err instanceof Error ? err.message : String(err)
    } finally {
      if (prevWindow) Object.defineProperty(globalThis, "window", prevWindow)
      else Reflect.deleteProperty(globalThis, "window")
      if (prevDoc) Object.defineProperty(globalThis, "document", prevDoc)
      else Reflect.deleteProperty(globalThis, "document")
    }
    const exportsOk =
      sandboxError === null &&
      typeof evalMod.exports.default?.setup === "function" &&
      typeof evalMod.exports.default?.main === "function"
    assertCheck(
      checks,
      "driveA.gui_3arg_window_sandbox",
      "3-arg new Function loads with host-allowed GUI modules only and exposes default.setup & default.main",
      sandboxError ?? `setup=${typeof evalMod.exports.default?.setup}, main=${typeof evalMod.exports.default?.main}`,
      exportsOk,
      performance.now() - t1,
    )
  }

  const allPass = checks.every((c) => c.status === "pass")
  const report: EvidenceReport = {
    drive: "a-dist",
    ok: allPass,
    status: allPass ? "pass" : "fail",
    timestamp_utc: new Date().toISOString(),
    revision: collectRevision(repoRoot),
    test_doubles: ["Minimal window/document stub for 3-arg CJS top-level sandbox evaluation"],
    limitations: [
      "Proves bundle hygiene and top-level sandbox contract; does not replace live Electron OpenCode Desktop rendering (J5 UAT).",
    ],
    checks,
  }
  return { report, exitCode: allPass ? 0 : 1 }
}

function listSqliteSidecarsUnder(roots: readonly string[]): Set<string> {
  const found = new Set<string>()
  const walk = (dir: string, depth: number) => {
    if (depth > 5 || !existsSync(dir)) return
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (entry.name === "repos" || entry.name === "node_modules") continue
        walk(abs, depth + 1)
      } else if (entry.isFile() && (entry.name.endsWith("-shm") || entry.name.endsWith("-wal"))) {
        found.add(abs)
      }
    }
  }
  for (const r of roots) walk(r, 0)
  return found
}

export async function runDriveCSidecars(repoRoot: string): Promise<{ report: EvidenceReport; exitCode: number }> {
  const checks: CheckResult[] = []
  const userHome = homedir()
  const watchedRoots = [
    path.join(userHome, ".local", "share", "opencode"),
    path.join(userHome, ".gemini"),
    path.join(userHome, ".t3"),
  ]
  const beforeSidecars = listSqliteSidecarsUnder(watchedRoots)
  const res = runSync(["bun", "test", "test/realdb.test.ts", "--timeout", "30000"], {
    repoRoot,
    env: { ...process.env, ARCHIVE_REAL_DB: "1" },
  })
  const afterSidecars = listSqliteSidecarsUnder(watchedRoots)
  const newlyCreated = [...afterSidecars].filter((p) => !beforeSidecars.has(p))

  assertCheck(
    checks,
    "driveC.realdb_test_suite",
    "ARCHIVE_REAL_DB=1 bun test test/realdb.test.ts exits 0",
    `exit=${res.exitCode}`,
    res.exitCode === 0,
    res.elapsedMs,
  )
  assertCheck(
    checks,
    "driveC.zero_host_sidecars_created",
    "0 newly created -shm/-wal sidecars under ~/.local/share/opencode, ~/.gemini, ~/.t3",
    `newlyCreated=${newlyCreated.length}`,
    newlyCreated.length === 0,
    0,
    { newly_created_count: newlyCreated.length },
  )

  const allPass = checks.every((c) => c.status === "pass")
  const report: EvidenceReport = {
    drive: "c-sidecars",
    ok: allPass,
    status: allPass ? "pass" : "fail",
    timestamp_utc: new Date().toISOString(),
    revision: collectRevision(repoRoot),
    test_doubles: [],
    limitations: [
      "Read-only host DB smoke drive; concurrent active apps (OpenCode/Antigravity) may independently hold existing -wal/-shm files recorded in beforeSidecars.",
    ],
    checks,
  }
  return { report, exitCode: allPass ? 0 : 1 }
}

export async function runDriveD(
  repoRoot: string,
  cliBin: string,
  configPath: string,
): Promise<{ report: EvidenceReport; exitCode: number }> {
  const checks: CheckResult[] = []
  const secretsToRedact: string[] = []

  const lbRes = runSync(["node", path.join(repoRoot, "scripts/local-build.mjs"), "check", "--config", configPath], {
    repoRoot,
  })
  let lbStatus = "unknown"
  try {
    const parsed = JSON.parse(lbRes.stdout) as { status?: string }
    lbStatus = parsed.status ?? "unknown"
  } catch {
    lbStatus = "unparseable"
  }
  assertCheck(
    checks,
    "driveD.local_build_snapshot_parity",
    "local-build.mjs check exits 0 (status=clean)",
    `exit=${lbRes.exitCode}, status=${lbStatus}`,
    lbRes.exitCode === 0,
    lbRes.elapsedMs,
  )

  const liveHmHome = path.join(homedir(), ".hivemind")
  const statusRes = runSync(["bun", cliBin, "daemon", "status", "--home", liveHmHome, "--json"], { repoRoot })
  let running = false
  let baseUrl = ""
  try {
    const parsed = JSON.parse(statusRes.stdout) as { running?: boolean; base_url?: string }
    running = parsed.running === true
    baseUrl = String(parsed.base_url ?? "")
  } catch {
    running = false
  }

  if (!running || !baseUrl) {
    checks.push({
      proves: "driveD.live_daemon_health_and_routes",
      status: "blocked",
      expected: "Active ~/.hivemind daemon responds cleanly to /health, blank trajectory, and hivemind_search",
      actual: "BLOCKED: ~/.hivemind daemon is stopped (read-only Drive D refuses to start operator daemon)",
      elapsed_ms: statusRes.elapsedMs,
    })
  } else {
    const tokenPath = path.join(liveHmHome, "token")
    const token = existsSync(tokenPath) ? readFileSync(tokenPath, "utf8").trim() : ""
    if (token) secretsToRedact.push(token)
    const t0 = performance.now()
    const healthRes = await fetch(`${baseUrl}/health`)
    const projRes = await fetch(`${baseUrl}/api/projects`, { headers: { Authorization: `Bearer ${token}` } })
    const projJson = (await projRes.json()) as {
      ok?: boolean
      projects?: Array<{ project_id: string; canonical_root: string }>
    }
    const firstProj = projJson.projects?.[0]
    let trajOk = false
    let searchOk = false
    let trajSummary = "no projects indexed"
    let searchSummary = "no projects indexed"
    if (firstProj) {
      const tTraj = performance.now()
      const tr = await fetch(
        `${baseUrl}/api/projects/${encodeURIComponent(firstProj.project_id)}/sessions/unobserved-blank/trajectory`,
        { headers: { Authorization: `Bearer ${token}` } },
      )
      const trText = await tr.text()
      const trMs = performance.now() - tTraj
      const trBytes = Buffer.byteLength(trText, "utf8")
      const trJson = JSON.parse(trText) as { ok?: boolean; state?: string }
      trajOk = tr.status === 200 && trJson.ok === true && trJson.state === "blank" && trBytes < MAX_TRAJECTORY_BYTES
      trajSummary = `status=${tr.status}, state=${trJson.state}, bytes=${trBytes}, ms=${trMs.toFixed(2)}`

      const tSearch = performance.now()
      const sr = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "hivemind_search", arguments: { repo: firstProj.canonical_root, query: "architecture" } },
        }),
      })
      const srJson = (await sr.json()) as { result?: { structuredContent?: { ok?: boolean; results?: unknown } } }
      const srMs = performance.now() - tSearch
      const sc = srJson.result?.structuredContent ?? {}
      searchOk = sr.status === 200 && sc.ok === true && !("results" in sc)
      searchSummary = `status=${sr.status}, ok=${sc.ok}, hasResultsDup=${"results" in sc}, ms=${srMs.toFixed(2)}`
    }
    assertCheck(
      checks,
      "driveD.live_daemon_health_and_routes",
      "Active ~/.hivemind daemon /health=200, blank trajectory HTTP 200 <50KB, search clean (0 results dup)",
      `health=${healthRes.status}, projects=${projJson.projects?.length ?? 0}, traj=(${trajSummary}), search=(${searchSummary})`,
      healthRes.status === 200 && projRes.status === 200 && (!firstProj || (trajOk && searchOk)),
      performance.now() - t0,
    )
  }

  const hasFail = checks.some((c) => c.status === "fail")
  const hasBlocked = checks.some((c) => c.status === "blocked")
  const status: "pass" | "fail" | "blocked" = hasFail ? "fail" : hasBlocked ? "blocked" : "pass"
  const rawReport: EvidenceReport = {
    drive: "d",
    ok: status === "pass",
    status,
    timestamp_utc: new Date().toISOString(),
    revision: collectRevision(repoRoot),
    test_doubles: [],
    limitations: [
      "Read-only dogfooding parity check; never builds snapshots, edits opencode.json, or auto-starts ~/.hivemind daemon.",
    ],
    checks,
  }
  const report = redactReport(rawReport, secretsToRedact) as EvidenceReport
  return { report, exitCode: status === "pass" ? 0 : status === "blocked" ? 2 : 1 }
}
