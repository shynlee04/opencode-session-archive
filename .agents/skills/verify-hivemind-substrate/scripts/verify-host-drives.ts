// Audited read-only host drives (Drive C realdb sidecars & Drive D OpenCode snapshot/live daemon parity).
// Drive A (`--drive a-dist`) lives in `./verify-drive-a.ts` and is re-exported here for callers.
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { mapHubResponse } from "../../../../src/surfaces/lib/gui/response-mappers.ts"
import {
  assertCheck,
  collectRevision,
  redactReport,
  runAsync,
  runSync,
  type CheckResult,
  type EvidenceReport,
} from "./verify-fixtures.ts"
import {
  createSchemaValidatingMainContext,
  evaluateGuiBundleIn3ArgSandbox,
  EXPECTED_DAEMON_IPC_ID,
  EXPECTED_DAEMON_IPC_METHODS,
  HIVEMIND_DAEMON_PS_RE,
  readProcessArgs,
  restoreEnvMap,
  roundTripEffectSchema,
  type SandboxIpcToken,
} from "./verify-sandbox.ts"

export { runDriveADist } from "./verify-drive-a.ts"

const MAX_TRAJECTORY_BYTES = 50 * 1024
const LOCAL_BUILD_DIGEST_RE = /\.local-builds\/([0-9a-f]{64})(?:\/|$|\s)/i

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

function extractPluginSpec(raw: unknown): string {
  if (typeof raw === "string") return raw.trim()
  if (raw && typeof raw === "object" && typeof (raw as { package?: unknown }).package === "string") {
    return String((raw as { package: string }).package).trim()
  }
  return ""
}

function resolveSnapshotDirFromCheckEntries(
  configPath: string,
  entries: ReadonlyArray<{ readonly plugin?: unknown; readonly status?: string }> | undefined,
): string | null {
  if (!Array.isArray(entries)) return null
  const candidate = entries.find(
    (e) =>
      (e.status === "fresh" ||
        e.status === "stale" ||
        e.status === "source" ||
        e.status === "unmanaged" ||
        e.status === "error") &&
      extractPluginSpec(e.plugin).length > 0,
  )
  if (!candidate) return null
  const spec = extractPluginSpec(candidate.plugin)
  if (!spec) return null
  let resolved: string
  if (/^file:/i.test(spec)) {
    try {
      resolved = fileURLToPath(spec)
    } catch {
      return null
    }
  } else if (spec === "~") {
    resolved = homedir()
  } else if (spec.startsWith("~/")) {
    resolved = path.join(homedir(), spec.slice(2))
  } else {
    resolved = path.resolve(path.dirname(configPath), spec)
  }
  try {
    return existsSync(resolved) ? realpathSync(resolved) : resolved
  } catch {
    return resolved
  }
}

async function inspectSnapshotIpcChannel(
  repoRoot: string,
  snapshotDir: string,
): Promise<{
  readonly token: SandboxIpcToken | null
  readonly effectMod: typeof import("effect") | null
  readonly noResolve: boolean
  readonly error: string | null
}> {
  const distPath = path.join(snapshotDir, "dist/gui-experimental.cjs")
  if (!existsSync(distPath)) {
    return { token: null, effectMod: null, noResolve: false, error: `missing ${distPath}` }
  }
  const sandbox = await evaluateGuiBundleIn3ArgSandbox(repoRoot, distPath)
  if (!sandbox.ok || typeof sandbox.exports.default?.main !== "function") {
    return {
      token: null,
      effectMod: sandbox.effectMod,
      noResolve: sandbox.noResolveOnRequire,
      error: sandbox.error ?? "snapshot default.main missing",
    }
  }
  const tmpHmHome = realpathSync(mkdtempSync(path.join(tmpdir(), "hm-verify-d-ipc-")))
  const savedEnv: Record<string, string | undefined> = {
    HIVEMIND_HOME: process.env.HIVEMIND_HOME,
    HIVEMIND_NO_AUTOSTART: process.env.HIVEMIND_NO_AUTOSTART,
  }
  const mainCtx = createSchemaValidatingMainContext(sandbox.effectMod)
  try {
    process.env.HIVEMIND_HOME = tmpHmHome
    process.env.HIVEMIND_NO_AUTOSTART = "1"
    sandbox.setInMain(true)
    sandbox.exports.default.main(mainCtx.ctx)
    return {
      token: mainCtx.getToken(),
      effectMod: sandbox.effectMod,
      noResolve: sandbox.noResolveOnRequire,
      error: null,
    }
  } catch (err) {
    return {
      token: mainCtx.getToken(),
      effectMod: sandbox.effectMod,
      noResolve: sandbox.noResolveOnRequire,
      error: err instanceof Error ? err.message : String(err),
    }
  } finally {
    try {
      sandbox.setInMain(false)
    } catch {
      // intentional: isolate teardown step
    }
    try {
      await mainCtx.disposeAll()
    } catch {
      // intentional: isolate teardown step
    }
    try {
      restoreEnvMap(savedEnv)
    } catch {
      // intentional: isolate env restoration
    }
    try {
      rmSync(tmpHmHome, { recursive: true, force: true })
    } catch {
      // intentional: best-effort temp cleanup
    }
  }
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
  let activeSnapshotDir: string | null = null
  try {
    const parsed = JSON.parse(lbRes.stdout) as {
      status?: string
      entries?: Array<{ plugin?: unknown; status?: string }>
    }
    lbStatus = parsed.status ?? "unknown"
    activeSnapshotDir = resolveSnapshotDirFromCheckEntries(configPath, parsed.entries)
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
    { active_snapshot_dir: activeSnapshotDir },
  )

  // Inspect promoted snapshot's dist/gui-experimental.cjs in exact 3-arg sandbox (read-only!)
  let snapshotHubResponseSchema: unknown = null
  let snapshotEffectMod: typeof import("effect") | null = null
  {
    const tSnap = performance.now()
    if (!activeSnapshotDir) {
      checks.push({
        proves: "driveD.snapshot_ipc_channel_v2",
        status: lbRes.exitCode === 2 ? "blocked" : "fail",
        expected: 'Active snapshot dist/gui-experimental.cjs exposes DaemonIpc.id === "hivemind-substrate.daemon.v2"',
        actual: "No active hivemind-substrate snapshot path resolved from config",
        elapsed_ms: Math.round((performance.now() - tSnap) * 100) / 100,
      })
    } else {
      const inspected = await inspectSnapshotIpcChannel(repoRoot, activeSnapshotDir)
      snapshotEffectMod = inspected.effectMod
      snapshotHubResponseSchema = inspected.token?.spec.methods.getHub?.output ?? null
      const methodNames = Object.keys(inspected.token?.spec.methods ?? {}).sort()
      const methodsExact = JSON.stringify(methodNames) === JSON.stringify([...EXPECTED_DAEMON_IPC_METHODS])
      const passed =
        inspected.error === null &&
        inspected.noResolve &&
        inspected.token?.id === EXPECTED_DAEMON_IPC_ID &&
        methodsExact
      assertCheck(
        checks,
        "driveD.snapshot_ipc_channel_v2",
        'Active snapshot dist/gui-experimental.cjs loads in 3-arg sandbox with DaemonIpc.id === "hivemind-substrate.daemon.v2" and exact 13 methods',
        inspected.error ??
          `id=${inspected.token?.id ?? "null"}, methods=${methodNames.length}(exact=${methodsExact}), noResolve=${inspected.noResolve}`,
        passed,
        performance.now() - tSnap,
        {
          snapshot_dir: activeSnapshotDir,
          ipc_id: inspected.token?.id ?? null,
          method_count: methodNames.length,
          methods_exact: methodsExact,
        },
      )
    }
  }

  const liveHmHome = process.env.HIVEMIND_HOME?.trim() || path.join(homedir(), ".hivemind")
  const statusRes = await runAsync(["bun", cliBin, "daemon", "status", "--home", liveHmHome, "--json"], { repoRoot })
  let running = false
  let baseUrl = ""
  let statusPid = 0
  try {
    const parsed = JSON.parse(statusRes.stdout) as { running?: boolean; base_url?: string; pid?: number }
    running = parsed.running === true
    baseUrl = String(parsed.base_url ?? "")
    statusPid = Number(parsed.pid ?? 0)
  } catch {
    running = false
  }

  if (!running || !baseUrl) {
    const blockedMsg = "BLOCKED: ~/.hivemind daemon is stopped (read-only Drive D refuses to start operator daemon)"
    for (const [proves, expected] of [
      ["driveD.live_daemon_api_version_v2", "Live daemon GET /health reports api_version >= 2 and non-empty capabilities"],
      [
        "driveD.live_daemon_snapshot_parity",
        "Live daemon launch path symmetrically matches active .local-builds/<sha> snapshot or source checkout in opencode.json",
      ],
      [
        "driveD.live_hub_effect_schema_decode",
        "Live GET /api/projects/:id/hub maps cleanly through mapHubResponse & snapshot HubResponseSchema round-trip",
      ],
      ["driveD.live_daemon_health_and_routes", "Active ~/.hivemind daemon responds cleanly to /health, blank trajectory, and hivemind_search"],
    ] as const) {
      checks.push({ proves, status: "blocked", expected, actual: blockedMsg, elapsed_ms: statusRes.elapsedMs })
    }
  } else {
    const tokenPath = path.join(liveHmHome, "token")
    const token = existsSync(tokenPath) ? readFileSync(tokenPath, "utf8").trim() : ""
    if (token) secretsToRedact.push(token)

    // 1. Live daemon api_version >= 2 & capabilities check
    const tHealth = performance.now()
    let healthStatus = 0
    let healthError: string | null = null
    let healthJson: {
      ok?: boolean
      pid?: number
      version?: string
      api_version?: number
      capabilities?: unknown
    } = {}
    try {
      const healthRes = await fetch(`${baseUrl}/health`)
      healthStatus = healthRes.status
      const rawHealthText = await healthRes.text()
      try {
        healthJson = JSON.parse(rawHealthText) as typeof healthJson
      } catch (parseErr) {
        healthError = `non-JSON /health response (HTTP ${healthStatus}): ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`
      }
    } catch (err) {
      healthError = `fetch /health failed: ${err instanceof Error ? err.message : String(err)}`
    }
    const livePid = Number(healthJson.pid ?? statusPid)
    const caps = Array.isArray(healthJson.capabilities) ? healthJson.capabilities : []
    const apiV2Ok =
      healthError === null &&
      healthStatus === 200 &&
      healthJson.ok === true &&
      typeof healthJson.api_version === "number" &&
      healthJson.api_version >= 2 &&
      caps.length > 0
    assertCheck(
      checks,
      "driveD.live_daemon_api_version_v2",
      "Live daemon GET /health returns HTTP 200 with api_version >= 2 and non-empty capabilities",
      healthError ??
        `status=${healthStatus}, ok=${healthJson.ok}, api_version=${healthJson.api_version ?? "missing"}, capabilities=${caps.length}`,
      apiV2Ok,
      performance.now() - tHealth,
      { pid: livePid, api_version: healthJson.api_version ?? null, capabilities: caps },
    )

    // 2. Read-only /bin/ps -ww -p <pid> -o args= symmetric snapshot/source parity check
    {
      const tPs = performance.now()
      const ps = livePid > 0 ? readProcessArgs(livePid) : { ok: false, args: "" }
      const psArgs = ps.ok ? ps.args : ""
      const liveMatch = LOCAL_BUILD_DIGEST_RE.exec(psArgs)
      const cfgMatch = LOCAL_BUILD_DIGEST_RE.exec(activeSnapshotDir ?? "")
      const liveDigest = liveMatch?.[1]?.toLowerCase() ?? null
      const cfgDigest = cfgMatch?.[1]?.toLowerCase() ?? null
      const psValid = ps.ok && HIVEMIND_DAEMON_PS_RE.test(psArgs)
      let parityOk = false
      if (psValid) {
        if (cfgDigest !== null) {
          // Config pins a .local-builds/<sha> snapshot: fail loudly if live daemon runs from source or another digest
          parityOk = liveDigest !== null && liveDigest === cfgDigest
        } else if (activeSnapshotDir !== null) {
          // Config pins a direct source checkout: require non-snapshot daemon running from that checkout
          let activeReal = activeSnapshotDir
          try {
            activeReal = realpathSync(activeSnapshotDir)
          } catch {
            // intentional: keep resolved logical path fallback
          }
          parityOk = liveDigest === null && (psArgs.includes(activeSnapshotDir) || psArgs.includes(activeReal))
        }
      }
      assertCheck(
        checks,
        "driveD.live_daemon_snapshot_parity",
        "Live daemon launch path symmetrically matches active .local-builds/<sha> snapshot (matching digest) or source checkout (non-snapshot path containing checkout dir) in opencode.json",
        `pid=${livePid}, liveDigest=${liveDigest?.slice(0, 12) ?? "non-snapshot"}, configDigest=${cfgDigest?.slice(0, 12) ?? (activeSnapshotDir ? "source" : "none")}, psValid=${psValid}`,
        parityOk,
        performance.now() - tPs,
        { pid: livePid, live_digest: liveDigest, config_digest: cfgDigest, active_snapshot_dir: activeSnapshotDir },
      )
    }

    const tRoutes = performance.now()
    let projStatus = 0
    let projError: string | null = null
    let projJson: {
      ok?: boolean
      projects?: Array<Record<string, unknown> & { project_id: string; canonical_root: string }>
    } = {}
    try {
      const projRes = await fetch(`${baseUrl}/api/projects`, { headers: { Authorization: `Bearer ${token}` } })
      projStatus = projRes.status
      const rawProjText = await projRes.text()
      try {
        projJson = JSON.parse(rawProjText) as typeof projJson
      } catch (parseErr) {
        projError = `non-JSON /api/projects response (HTTP ${projStatus}): ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`
      }
    } catch (err) {
      projError = `fetch /api/projects failed: ${err instanceof Error ? err.message : String(err)}`
    }
    const projectsOk =
      projError === null && projStatus === 200 && projJson.ok !== false && Array.isArray(projJson.projects)
    const firstProj = projectsOk ? projJson.projects?.[0] : undefined

    // 3. Live GET /api/projects/:id/hub -> mapHubResponse -> snapshot's real Effect 4 HubResponseSchema round-trip
    {
      const tHub = performance.now()
      if (!projectsOk) {
        assertCheck(
          checks,
          "driveD.live_hub_effect_schema_decode",
          "Live GET /api/projects/:id/hub passes mapHubResponse + snapshot Effect 4 HubResponseSchema encode/decode round-trip",
          projError ?? `GET /api/projects returned HTTP ${projStatus}`,
          false,
          performance.now() - tHub,
        )
      } else if (!firstProj) {
        checks.push({
          proves: "driveD.live_hub_effect_schema_decode",
          status: "blocked",
          expected:
            "Live GET /api/projects/:id/hub passes mapHubResponse + snapshot Effect 4 HubResponseSchema encode/decode round-trip",
          actual: "BLOCKED: live daemon has 0 indexed projects",
          elapsed_ms: Math.round((performance.now() - tHub) * 100) / 100,
        })
      } else if (!snapshotHubResponseSchema || !snapshotEffectMod) {
        assertCheck(
          checks,
          "driveD.live_hub_effect_schema_decode",
          "Snapshot HubResponseSchema available to round-trip live /hub payload",
          "Snapshot HubResponseSchema unavailable (snapshot_ipc_channel_v2 did not load schema)",
          false,
          performance.now() - tHub,
        )
      } else {
        let decodeOk = false
        let decodeDetail = ""
        try {
          const hubRes = await fetch(`${baseUrl}/api/projects/${encodeURIComponent(firstProj.project_id)}/hub`, {
            headers: { Authorization: `Bearer ${token}` },
          })
          const rawHubText = await hubRes.text()
          let rawHub: Record<string, unknown>
          try {
            rawHub = JSON.parse(rawHubText) as Record<string, unknown>
          } catch (parseErr) {
            throw new Error(
              `non-JSON /hub response (HTTP ${hubRes.status}): ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
            )
          }
          if (hubRes.status !== 200 || rawHub.ok !== true) {
            decodeDetail = `HTTP ${hubRes.status}, ok=${String(rawHub.ok)}`
          } else {
            const mapped = mapHubResponse(rawHub, projJson.projects ?? [])
            const roundTripped = roundTripEffectSchema<{ ok: boolean; projects: unknown[] }>(
              snapshotEffectMod,
              snapshotHubResponseSchema,
              mapped,
            )
            decodeOk = roundTripped.ok === true && Array.isArray(roundTripped.projects)
            decodeDetail = `status=${hubRes.status}, ok=${roundTripped.ok}, projects=${roundTripped.projects.length}`
          }
        } catch (err) {
          decodeDetail = `Schema round-trip failed: ${err instanceof Error ? err.message : String(err)}`
        }
        assertCheck(
          checks,
          "driveD.live_hub_effect_schema_decode",
          "Live GET /api/projects/:id/hub passes mapHubResponse + snapshot Effect 4 HubResponseSchema encode/decode round-trip",
          decodeDetail,
          decodeOk,
          performance.now() - tHub,
        )
      }
    }

    // 4. Existing live daemon health + blank trajectory + clean hivemind_search check
    if (healthError !== null || healthStatus !== 200 || !projectsOk) {
      assertCheck(
        checks,
        "driveD.live_daemon_health_and_routes",
        "Active ~/.hivemind daemon /health=200, blank trajectory HTTP 200 <50KB, search clean (0 results dup)",
        `health=${healthError ?? healthStatus}, projects=${projError ?? `HTTP ${projStatus}`}`,
        false,
        performance.now() - tRoutes,
      )
    } else if (!firstProj) {
      checks.push({
        proves: "driveD.live_daemon_health_and_routes",
        status: "blocked",
        expected: "Active ~/.hivemind daemon /health=200, blank trajectory HTTP 200 <50KB, search clean (0 results dup)",
        actual: `BLOCKED: live daemon has 0 indexed projects (health=${healthStatus}, projects=0)`,
        elapsed_ms: Math.round((performance.now() - tRoutes) * 100) / 100,
      })
    } else {
      let trajOk = false
      let searchOk = false
      let trajSummary = "untested"
      let searchSummary = "untested"

      const tTraj = performance.now()
      try {
        const tr = await fetch(
          `${baseUrl}/api/projects/${encodeURIComponent(firstProj.project_id)}/sessions/unobserved-blank/trajectory`,
          { headers: { Authorization: `Bearer ${token}` } },
        )
        const trText = await tr.text()
        const trMs = performance.now() - tTraj
        const trBytes = Buffer.byteLength(trText, "utf8")
        try {
          const trJson = JSON.parse(trText) as { ok?: boolean; state?: string }
          trajOk = tr.status === 200 && trJson.ok === true && trJson.state === "blank" && trBytes < MAX_TRAJECTORY_BYTES
          trajSummary = `status=${tr.status}, state=${trJson.state}, bytes=${trBytes}, ms=${trMs.toFixed(2)}`
        } catch (parseErr) {
          trajSummary = `non-JSON trajectory (HTTP ${tr.status}): ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`
        }
      } catch (err) {
        trajSummary = `fetch trajectory failed: ${err instanceof Error ? err.message : String(err)}`
      }

      const tSearch = performance.now()
      try {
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
        const srText = await sr.text()
        const srMs = performance.now() - tSearch
        try {
          const srJson = JSON.parse(srText) as { result?: { structuredContent?: { ok?: boolean; results?: unknown } } }
          const sc = srJson.result?.structuredContent ?? {}
          searchOk = sr.status === 200 && sc.ok === true && !("results" in sc)
          searchSummary = `status=${sr.status}, ok=${sc.ok}, hasResultsDup=${"results" in sc}, ms=${srMs.toFixed(2)}`
        } catch (parseErr) {
          searchSummary = `non-JSON /mcp response (HTTP ${sr.status}): ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`
        }
      } catch (err) {
        searchSummary = `fetch /mcp failed: ${err instanceof Error ? err.message : String(err)}`
      }

      assertCheck(
        checks,
        "driveD.live_daemon_health_and_routes",
        "Active ~/.hivemind daemon /health=200, blank trajectory HTTP 200 <50KB, search clean (0 results dup)",
        `health=${healthStatus}, projects=${projJson.projects?.length ?? 0}, traj=(${trajSummary}), search=(${searchSummary})`,
        trajOk && searchOk,
        performance.now() - tRoutes,
      )
    }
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
