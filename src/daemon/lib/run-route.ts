import { spawn } from "node:child_process"
import {
  EXCLUDED_NOISE_DIRS,
  ValidationError,
  classifyTestCommandScope,
  evaluateReceiptHealth,
  mintReceiptId,
  normalizeErrorSignature,
  scrubPortableText,
  verifyCloseoutReceipts,
  type ModuleNodeRecord,
  type ReceiptOrigin,
  type ReceiptOutcome,
  type VerificationReceiptRecord,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import {
  assertPathContainedInRepo,
  computeCoveredPathsSha256,
  computeDirtyTreeDigest,
  inspectRepositoryGitIdentity,
} from "../../git-intel/index.ts"
import { runImmediate, upsertVerificationReceipt } from "../../store/index.ts"
import { jsonResponse } from "./auth.ts"
import { invalidateStaleReceiptsInTx, refreshProjectViewsFromDb } from "./poller.ts"
import { synthesizePatternFromChainInTx } from "./record-ops.ts"
import {
  readBoundedJsonObject,
  resolveProjectByIdOrThrow,
  safeParseStringArray,
  type DaemonRouterContext,
} from "./project-routes.ts"

const UNBORN_SHA = "0".repeat(40)
const MIN_TIMEOUT_MS = 1_000
const MAX_TIMEOUT_MS = 300_000
const DEFAULT_TIMEOUT_MS = 120_000
const SIGKILL_ESCALATION_MS = 2_000
const MAX_OUTPUT_BYTES = 256 * 1024
const DANGEROUS_SHELL_META_RE = /`|\$\(|;|&&|\|\||\||>|<|\r|\n/

function tokenizeCommandToArgv(command: string): string[] {
  const argv: string[] = []
  let current = ""
  let inSingle = false
  let inDouble = false
  let tokenStarted = false

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!
    if (inSingle) {
      if (ch === "'") {
        inSingle = false
      } else {
        current += ch
      }
      continue
    }
    if (inDouble) {
      if (ch === "\\" && i + 1 < command.length) {
        current += command[++i]!
      } else if (ch === '"') {
        inDouble = false
      } else {
        current += ch
      }
      continue
    }
    if (ch === "'") {
      inSingle = true
      tokenStarted = true
    } else if (ch === '"') {
      inDouble = true
      tokenStarted = true
    } else if (ch === "\\" && i + 1 < command.length) {
      current += command[++i]!
      tokenStarted = true
    } else if (/\s/.test(ch)) {
      if (tokenStarted) {
        argv.push(current)
        current = ""
        tokenStarted = false
      }
    } else {
      current += ch
      tokenStarted = true
    }
  }

  if (inSingle || inDouble) {
    throw new ValidationError("Unclosed quote in command string", "command")
  }
  if (tokenStarted) argv.push(current)
  if (argv.length === 0) {
    throw new ValidationError("Empty command string", "command")
  }
  return argv
}

function selectModuleTestCommand(
  modules: readonly Pick<ModuleNodeRecord, "module_id" | "root_path" | "test_commands_json">[],
  coveredPaths: readonly string[],
): { readonly command: string | null; readonly moduleId: string | null } {
  if (coveredPaths.length > 0) {
    const scored = modules
      .map((m) => {
        const cmds = safeParseStringArray(m.test_commands_json)
        if (cmds.length === 0) return null
        const cleanRoot = m.root_path.replace(/\/+$/, "")
        let bestLen = -1
        for (const p of coveredPaths) {
          if (cleanRoot === "." || p === cleanRoot || p.startsWith(`${cleanRoot}/`)) {
            const len = cleanRoot === "." ? 0 : cleanRoot.length
            if (len > bestLen) bestLen = len
          }
        }
        return bestLen >= 0 ? { moduleId: m.module_id, command: cmds[0]!, score: bestLen } : null
      })
      .filter((x): x is { moduleId: string; command: string; score: number } => x !== null)
      .sort((a, b) => b.score - a.score)

    if (scored.length > 0) {
      return { command: scored[0]!.command, moduleId: scored[0]!.moduleId }
    }
  }

  for (const m of modules) {
    const cmds = safeParseStringArray(m.test_commands_json)
    if (cmds.length > 0) {
      return { command: cmds[0]!, moduleId: m.module_id }
    }
  }
  return { command: null, moduleId: null }
}

function resolveReceiptOrigin(raw: unknown): ReceiptOrigin {
  if (raw === "cli") return "cli"
  if (raw === "ci") return "ci"
  // SQLite verification_receipt.origin CHECK constraint allows ('cli', 'hook', 'ci');
  // HTTP/GUI triggers map cleanly to 'hook' so they never falsely claim 'cli'.
  return "hook"
}

function spawnBoundedCommand(options: {
  readonly bin: string
  readonly args: readonly string[]
  readonly cwd: string
  readonly timeoutMs: number
  readonly signal?: AbortSignal
}): Promise<{
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number
  readonly timedOut: boolean
  readonly cancelled: boolean
}> {
  return new Promise((resolve) => {
    if (options.signal?.aborted) {
      resolve({
        stdout: "",
        stderr: "",
        exitCode: 1,
        timedOut: false,
        cancelled: true,
      })
      return
    }
    const useProcessGroup = process.platform !== "win32"
    const child = spawn(options.bin, [...options.args], {
      cwd: options.cwd,
      detached: useProcessGroup,
      stdio: ["ignore", "pipe", "pipe"],
    })

    let timedOut = false
    let cancelled = false
    let settled = false
    let killEscalationTimer: ReturnType<typeof setTimeout> | null = null

    const killTree = (sig: NodeJS.Signals) => {
      if (child.pid && useProcessGroup) {
        try {
          process.kill(-child.pid, sig)
          return
        } catch {
          // intentional: fall back to direct child kill if group already terminated
        }
      }
      try {
        child.kill(sig)
      } catch {
        // intentional: process may have already exited
      }
    }

    const terminateWithEscalation = () => {
      killTree("SIGTERM")
      if (!killEscalationTimer) {
        killEscalationTimer = setTimeout(() => {
          killTree("SIGKILL")
        }, SIGKILL_ESCALATION_MS)
        killEscalationTimer.unref?.()
      }
    }

    const timer = setTimeout(() => {
      timedOut = true
      terminateWithEscalation()
    }, options.timeoutMs)
    timer.unref?.()

    const onAbort = () => {
      cancelled = true
      terminateWithEscalation()
    }
    options.signal?.addEventListener("abort", onAbort, { once: true })

    let totalBytes = 0
    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []

    const appendBounded = (target: Buffer[], chunk: Buffer) => {
      if (totalBytes >= MAX_OUTPUT_BYTES) return
      const remaining = MAX_OUTPUT_BYTES - totalBytes
      const slice = chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk
      target.push(slice)
      totalBytes += slice.byteLength
    }

    child.stdout?.on("data", (chunk: Buffer) => appendBounded(stdoutChunks, chunk))
    child.stderr?.on("data", (chunk: Buffer) => appendBounded(stderrChunks, chunk))

    const finish = (code: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (killEscalationTimer) clearTimeout(killEscalationTimer)
      options.signal?.removeEventListener("abort", onAbort)
      resolve({
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        exitCode: typeof code === "number" ? code : 1,
        timedOut,
        cancelled,
      })
    }

    child.on("error", (err) => {
      appendBounded(stderrChunks, Buffer.from(`${err.message}\n`, "utf8"))
      finish(127)
    })
    child.on("close", (code) => {
      finish(code)
    })
  })
}

export async function handlePostRun(
  ctx: DaemonRouterContext,
  projectId: string,
  req: Request,
): Promise<Response> {
  const project = resolveProjectByIdOrThrow(ctx.db, projectId)
  const body = await readBoundedJsonObject(req)

  const workUnitId =
    typeof body.workstream_id === "string" && body.workstream_id.trim()
      ? body.workstream_id.trim()
      : typeof body.work_unit_id === "string" && body.work_unit_id.trim()
        ? body.work_unit_id.trim()
        : null
  const runId = typeof body.run_id === "string" && body.run_id.trim() ? body.run_id.trim() : null
  if (workUnitId) {
    const wu = ctx.db
      .query("SELECT workstream_id FROM workstream WHERE workstream_id = ? AND project_id = ?")
      .get(workUnitId, project.project_id)
    if (!wu) {
      throw new ValidationError(`Unknown work_unit_id "${workUnitId}" for project ${project.project_id}`, "work_unit_id")
    }
  }
  if (runId) {
    const run = ctx.db
      .query("SELECT run_id FROM execution_run WHERE run_id = ? AND project_id = ?")
      .get(runId, project.project_id)
    if (!run) {
      throw new ValidationError(`Unknown run_id "${runId}" for project ${project.project_id}`, "run_id")
    }
  }

  const coveredRaw = Array.isArray(body.covered_paths) ? body.covered_paths.map(String) : []
  const validatedCoveredPaths = coveredRaw.map((p) => assertPathContainedInRepo(project.canonical_root, p, "covered_paths"))

  const mods = ctx.db
    .query("SELECT module_id, root_path, test_commands_json FROM module_node WHERE project_id = ?")
    .all(project.project_id) as Array<Pick<ModuleNodeRecord, "module_id" | "root_path" | "test_commands_json">>
  const discoveredCommands = new Set<string>()
  for (const m of mods) {
    for (const c of safeParseStringArray(m.test_commands_json)) {
      discoveredCommands.add(c)
    }
  }

  let matchedModuleId: string | null = null
  if (typeof body.command === "string" && body.command.includes("\0")) {
    throw new ValidationError("Command contains NUL byte", "command")
  }
  let commandLabel = typeof body.command === "string" ? body.command.trim() : ""
  let spawnBin: string
  let spawnArgs: string[]

  if (Array.isArray(body.argv) && body.argv.length > 0) {
    const argv = body.argv.map((item, idx) => {
      if (typeof item !== "string" || item.length === 0 || item.includes("\0")) {
        throw new ValidationError(`argv[${idx}] must be a non-empty string without NUL bytes`, "argv")
      }
      return item
    })
    spawnBin = argv[0]!
    spawnArgs = argv.slice(1)
    if (!commandLabel) commandLabel = argv.join(" ")
  } else {
    if (!commandLabel) {
      const selected = selectModuleTestCommand(mods, validatedCoveredPaths)
      if (!selected.command) {
        throw new ValidationError("No test command provided or discovered on module_node", "command")
      }
      commandLabel = selected.command
      matchedModuleId = selected.moduleId
    }
    if (commandLabel.includes("\0")) {
      throw new ValidationError("Command contains NUL byte", "command")
    }
    if (discoveredCommands.has(commandLabel)) {
      spawnBin = "sh"
      spawnArgs = ["-c", commandLabel]
    } else {
      if (DANGEROUS_SHELL_META_RE.test(commandLabel)) {
        throw new ValidationError(
          "Custom command contains disallowed shell metacharacters; pass explicit argv array or a discovered module test command",
          "command",
        )
      }
      const parsedArgv = tokenizeCommandToArgv(commandLabel)
      spawnBin = parsedArgv[0]!
      spawnArgs = parsedArgv.slice(1)
    }
  }

  const rawTimeout =
    typeof body.timeout_ms === "number" && Number.isFinite(body.timeout_ms) && body.timeout_ms > 0
      ? Math.trunc(body.timeout_ms)
      : DEFAULT_TIMEOUT_MS
  const timeoutMs = Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, rawTimeout))

  const startedAt = Date.now()
  const t0 = performance.now()
  const execResult = await spawnBoundedCommand({
    bin: spawnBin,
    args: spawnArgs,
    cwd: project.canonical_root,
    timeoutMs,
    signal: req.signal,
  })
  const durationMs = Math.max(0, Math.round(performance.now() - t0))
  const outcome: ReceiptOutcome = execResult.cancelled
    ? "cancelled"
    : execResult.timedOut
      ? "timeout"
      : execResult.exitCode === 0
        ? "pass"
        : "fail"

  // Exclude noise/ignored directories (EXCLUDED_NOISE_DIRS + classifyDeltaMateriality noise)
  // while keeping real untracked source files hashed so fail->fix->pass chains synthesize patterns cleanly.
  const digest = await computeDirtyTreeDigest(project.canonical_root, {
    includeUntracked: true,
    excludePrefixes: EXCLUDED_NOISE_DIRS,
  })
  const gitHeadSha = digest.headSha ?? project.last_head_sha ?? UNBORN_SHA
  const coveredSet = new Set<string>(validatedCoveredPaths)
  for (const df of digest.dirtyFiles) {
    if (df.kind === "file") coveredSet.add(df.relPath)
  }
  const coveredShaMap = computeCoveredPathsSha256(project.canonical_root, [...coveredSet])
  const combinedOutput = `${execResult.stderr}\n${execResult.stdout}`.trim()
  const scrubbedFullOutput = scrubPortableText(combinedOutput, { allowSecretOnly: true })
  const scrubbedOutput = scrubbedFullOutput.slice(0, 800)
  const scrubbedCommand = scrubPortableText(commandLabel, { allowSecretOnly: true })
  const errorSig =
    outcome === "pass" ? null : normalizeErrorSignature(scrubbedFullOutput || scrubbedCommand).normalizedSignature
  const executedAt = Date.now()
  const receiptId = mintReceiptId(
    sha256Hex(`${project.project_id}:${scrubbedCommand}:${gitHeadSha}:${digest.dirtyTreeDigest}:${executedAt}`).slice(0, 12),
  )

  const newReceipt: VerificationReceiptRecord = {
    receipt_id: receiptId,
    project_id: project.project_id,
    work_unit_id: workUnitId,
    run_id: runId,
    module_id: matchedModuleId,
    command: scrubbedCommand,
    exit_code: execResult.exitCode,
    outcome,
    git_head_sha: gitHeadSha,
    dirty_tree_digest: digest.dirtyTreeDigest,
    covered_paths_sha256_json: JSON.stringify(coveredShaMap),
    duration_ms: durationMs,
    error_sig_normalized: errorSig,
    output_excerpt: scrubbedOutput,
    origin: resolveReceiptOrigin(body.origin),
    receipt_scope: classifyTestCommandScope(scrubbedCommand),
    capture_timing: "synchronous",
    freshness_state: "current",
    started_at: startedAt,
    completed_at: executedAt,
    executed_at: executedAt,
    is_stale: 0,
  }

  const { staleInvalidated, synthesizedPatternId, receiptsForHealth } = await ctx.runSerialWrite(() => {
    let staleCount = 0
    let patternId: string | null = null
    let recentRows: VerificationReceiptRecord[] = []
    const identity = inspectRepositoryGitIdentity(project.canonical_root)

    runImmediate(ctx.db, () => {
      const prevSameCmdRaw = ctx.db
        .query("SELECT * FROM verification_receipt WHERE project_id = ? AND command = ? ORDER BY completed_at DESC LIMIT 1")
        .get(project.project_id, scrubbedCommand) as Record<string, unknown> | null
      const prevSameCmd: VerificationReceiptRecord | null = prevSameCmdRaw
        ? {
            ...(prevSameCmdRaw as unknown as VerificationReceiptRecord),
            work_unit_id: (prevSameCmdRaw.workstream_id as string | null | undefined) ?? null,
            executed_at: Number(prevSameCmdRaw.completed_at ?? prevSameCmdRaw.executed_at ?? 0),
          }
        : null

      staleCount = invalidateStaleReceiptsInTx(
        ctx.db,
        project.canonical_root,
        project.project_id,
        gitHeadSha,
        digest.dirtyTreeDigest,
        scrubbedCommand,
      )
      upsertVerificationReceipt(ctx.db, newReceipt)
      patternId = synthesizePatternFromChainInTx(ctx.db, {
        canonicalRoot: project.canonical_root,
        projectId: project.project_id,
        branch: identity.defaultBranch,
        command: scrubbedCommand,
        prevSameCmd,
        newReceipt,
        dirtyFiles: digest.dirtyFiles,
      })
      recentRows = (
        ctx.db
          .query("SELECT * FROM verification_receipt WHERE project_id = ? ORDER BY completed_at DESC LIMIT 50")
          .all(project.project_id) as Array<Record<string, unknown>>
      ).map((row) => ({
        ...(row as unknown as VerificationReceiptRecord),
        work_unit_id: (row.workstream_id as string | null | undefined) ?? null,
        executed_at: Number(row.completed_at ?? row.executed_at ?? 0),
      }))
    })

    refreshProjectViewsFromDb(ctx.db, ctx.homeDir, project.project_id, project.canonical_root, false)
    const mergedReceipts = recentRows.some((r) => r.receipt_id === newReceipt.receipt_id)
      ? recentRows.map((r) => (r.receipt_id === newReceipt.receipt_id ? { ...r, ...newReceipt } : r))
      : [newReceipt, ...recentRows]
    return { staleInvalidated: staleCount, synthesizedPatternId: patternId, receiptsForHealth: mergedReceipts }
  })

  const receiptHealth = evaluateReceiptHealth(receiptsForHealth, gitHeadSha, digest.dirtyTreeDigest)
  const closeoutGate = verifyCloseoutReceipts({
    receipts: receiptsForHealth,
    liveHeadSha: gitHeadSha,
    liveDirtyDigest: digest.dirtyTreeDigest,
    liveCoveredPathsSha256: coveredShaMap,
  })

  ctx.sse.publish("hubUpdated", {
    projectId: project.project_id,
    kind: "receipt",
    receiptId,
    outcome,
  })

  const scrubbedStdout = scrubPortableText(execResult.stdout.slice(0, 16_384), { allowSecretOnly: true })
  const scrubbedStderr = scrubPortableText(execResult.stderr.slice(0, 16_384), { allowSecretOnly: true })

  return jsonResponse(200, {
    ok: execResult.exitCode === 0 && outcome === "pass",
    actionKind: "test",
    receipt: newReceipt,
    stdout: scrubbedStdout,
    stderr: scrubbedStderr,
    stale_invalidated: staleInvalidated,
    synthesized_pattern_id: synthesizedPatternId,
    closeout_gate: closeoutGate,
    receipt_health: receiptHealth,
  })
}
