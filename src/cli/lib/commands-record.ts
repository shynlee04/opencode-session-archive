import { existsSync } from "node:fs"
import {
  EXCLUDED_NOISE_DIRS,
  ValidationError,
  mintReceiptId,
  normalizeErrorSignature,
  scrubPortableText,
  type RawRecordRequestInput,
  type ReceiptOutcome,
  type VerificationReceiptRecord,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import {
  computeCoveredPathsSha256,
  computeDirtyTreeDigest,
  inspectRepositoryGitIdentity,
  runStageADeterministicScan,
} from "../../git-intel/index.ts"
import {
  checkpointAndClose,
  openControlPlaneStore,
  resolveHivemindHome,
  resolveVectorDbPath,
  runImmediate,
  upsertVerificationReceipt,
} from "../../store/index.ts"
import { callMcpTool, discoverDaemon, fetchDaemonApi } from "../../daemon/client.ts"
import {
  assertRepoPathValid,
  closeDaemonVectorDb,
  enqueueProjectMemoryChunks,
  executeRecordOperation,
  getOrOpenDaemonVectorDb,
  invalidateStaleReceiptsInTx,
  listTrackedSet,
  synthesizePatternFromChainInTx,
} from "../../daemon/index.ts"
import { isPortableEnabled, refreshProjectViews } from "./commands-init.ts"
import type { ParsedCliArgs } from "./parse.ts"
import { RECORD_TOKEN_CEILING, clampTokenBudget, type CliCommandOutcome } from "./render.ts"

const UNBORN_SHA = "0".repeat(40)

function ensureProjectInDb(
  db: ReturnType<typeof openControlPlaneStore>,
  canonicalRoot: string,
  projectId: string,
): void {
  const existing = db.query("SELECT project_id FROM project WHERE project_id = ?").get(projectId) as {
    project_id?: string
  } | null
  if (!existing?.project_id) {
    runStageADeterministicScan({ repoRoot: canonicalRoot, db, computeAsyncPatchIds: false })
  }
}

function assertScopedOptionalFks(
  db: ReturnType<typeof openControlPlaneStore>,
  projectId: string,
  workstreamId: string | undefined,
  runId: string | undefined,
): void {
  if (workstreamId) {
    const row = db
      .query("SELECT workstream_id FROM workstream WHERE workstream_id = ? AND project_id = ?")
      .get(workstreamId, projectId)
    if (!row) throw new ValidationError(`Unknown work_unit_id "${workstreamId}" for project ${projectId}`, "work_unit_id")
  }
  if (runId) {
    const row = db
      .query("SELECT run_id FROM execution_run WHERE run_id = ? AND project_id = ?")
      .get(runId, projectId)
    if (!row) throw new ValidationError(`Unknown run_id "${runId}" for project ${projectId}`, "run_id")
  }
}

function currentBranchName(repoRoot: string): string | null {
  const proc = Bun.spawnSync(["git", "symbolic-ref", "--short", "HEAD"], { cwd: repoRoot, stdout: "pipe", stderr: "pipe" })
  if (proc.exitCode !== 0) return null
  const out = proc.stdout.toString("utf8").trim()
  return out || null
}

function persistReceiptWithPatternInTx(
  db: ReturnType<typeof openControlPlaneStore>,
  params: {
    readonly canonicalRoot: string
    readonly projectId: string
    readonly branch: string | null
    readonly newReceipt: VerificationReceiptRecord
    readonly dirtyFiles: ReadonlyArray<{ readonly relPath: string; readonly kind: string }>
  },
): { readonly staleInvalidated: number; readonly synthesizedPatternId: string | null } {
  const { newReceipt } = params
  const prevSameCmdRaw = db
    .query("SELECT * FROM verification_receipt WHERE project_id = ? AND command = ? ORDER BY completed_at DESC LIMIT 1")
    .get(params.projectId, newReceipt.command) as Record<string, unknown> | null
  const prevSameCmd: VerificationReceiptRecord | null = prevSameCmdRaw
    ? {
        ...(prevSameCmdRaw as unknown as VerificationReceiptRecord),
        work_unit_id: (prevSameCmdRaw.workstream_id as string | null | undefined) ?? null,
        executed_at: Number(prevSameCmdRaw.completed_at ?? prevSameCmdRaw.executed_at ?? 0),
      }
    : null

  const staleInvalidated = invalidateStaleReceiptsInTx(
    db,
    params.canonicalRoot,
    params.projectId,
    newReceipt.git_head_sha,
    newReceipt.dirty_tree_digest,
    newReceipt.command,
  )
  upsertVerificationReceipt(db, newReceipt)

  const synthesizedPatternId = synthesizePatternFromChainInTx(db, {
    canonicalRoot: params.canonicalRoot,
    projectId: params.projectId,
    branch: params.branch ?? "main",
    command: newReceipt.command,
    prevSameCmd,
    newReceipt,
    dirtyFiles: params.dirtyFiles,
  })
  return { staleInvalidated, synthesizedPatternId }
}

export async function runRecordCommand(
  args: ParsedCliArgs,
  stdinText: string | undefined,
  homeDirInput?: string,
): Promise<CliCommandOutcome> {
  const kind = args.kind?.trim()
  if (!kind) {
    throw new ValidationError(
      "record requires --kind <checkpoint|decision|pattern|receipt|retro|work_unit|workstream|loop_gate|workstream_reassign|workflow_init>",
      "--kind",
    )
  }

  const homeDir = resolveHivemindHome(args.hivemindHome ?? homeDirInput)
  const identity = inspectRepositoryGitIdentity(args.repo)
  const maxTokens = clampTokenBudget(args.maxTokens, RECORD_TOKEN_CEILING, 60)

  let rawPayload: Record<string, unknown> = {}
  let jsonSource = args.payload ?? ""
  if (!jsonSource && args.stdin) {
    jsonSource = stdinText ?? (await new Response(Bun.stdin.stream()).text())
  }
  if (jsonSource.trim()) {
    let parsed: unknown
    try {
      parsed = JSON.parse(jsonSource)
    } catch (err) {
      throw new ValidationError(`Invalid --payload JSON: ${err instanceof Error ? err.message : String(err)}`, "--payload")
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new ValidationError("record payload must be a JSON object", "--payload")
    }
    rawPayload = parsed as Record<string, unknown>
  }

  const portable = isPortableEnabled(identity.canonicalRoot, args.portable)
  const effectiveWorkstreamId = args.workstreamId ?? args.workUnitId
  const payloadWithTitleFallback: Record<string, unknown> = {
    ...rawPayload,
    ...((kind === "work_unit" || kind === "workstream") &&
    args.summary !== undefined &&
    rawPayload.title === undefined &&
    rawPayload.goal_summary === undefined
      ? { title: args.summary }
      : {}),
  }
  const cliOverrides: NonNullable<RawRecordRequestInput["cliOverrides"]> = {
    ...(args.summary !== undefined ? { summary: args.summary } : {}),
    ...(args.target !== undefined ? { target: args.target } : {}),
    ...(args.evidence !== undefined ? { evidence: args.evidence } : {}),
    ...(args.scope !== undefined ? { scope: args.scope } : {}),
    ...(args.category !== undefined ? { category: args.category } : {}),
    ...(args.commandStr !== undefined ? { command: args.commandStr } : {}),
    ...(args.exitCode !== undefined ? { exitCode: args.exitCode } : {}),
    ...(args.outcome !== undefined ? { outcome: args.outcome } : {}),
    ...(args.outputText !== undefined ? { outputText: args.outputText } : {}),
    ...(args.coveredPaths.length > 0 ? { coveredPaths: [...args.coveredPaths] } : {}),
  }

  const liveDaemon = await discoverDaemon({ homeDir, timeoutMs: 1000 })
  if (liveDaemon) {
    const mergedPayload: Record<string, unknown> = {
      ...payloadWithTitleFallback,
      ...(args.summary !== undefined && rawPayload.summary === undefined ? { summary: args.summary } : {}),
      ...(args.target !== undefined && rawPayload.target_ref === undefined ? { target_ref: args.target } : {}),
      ...(args.evidence !== undefined && rawPayload.evidence_ref === undefined ? { evidence_ref: args.evidence } : {}),
      ...(args.scope !== undefined && rawPayload.scope === undefined ? { scope: args.scope } : {}),
      ...(args.category !== undefined && rawPayload.category === undefined ? { category: args.category } : {}),
      ...(args.commandStr !== undefined && rawPayload.command === undefined ? { command: args.commandStr } : {}),
      ...(args.exitCode !== undefined && rawPayload.exit_code === undefined ? { exit_code: args.exitCode } : {}),
      ...(args.outcome !== undefined && rawPayload.outcome === undefined ? { outcome: args.outcome } : {}),
      ...(args.outputText !== undefined && rawPayload.output_excerpt === undefined ? { output_excerpt: args.outputText } : {}),
      ...(args.coveredPaths.length > 0 && rawPayload.covered_paths === undefined
        ? { covered_paths: [...args.coveredPaths] }
        : {}),
    }
    const ack = await callMcpTool<{
      ok: boolean
      kind: string
      id: string
      project_id: string
      portable_synced?: boolean
      views_updated?: number
      stale_invalidated?: number
      synthesized_pattern_id?: string
      truncated?: boolean
      token_estimate?: number
    }>(
      "hivemind_record",
      {
        repo: identity.canonicalRoot,
        kind,
        ...(effectiveWorkstreamId ? { workstream_id: effectiveWorkstreamId } : {}),
        ...(args.runId ? { run_id: args.runId } : {}),
        portable,
        payload: mergedPayload,
      },
      { homeDir },
    )
    if (args.json) {
      return { exitCode: 0, stdout: `${JSON.stringify(ack)}\n`, stderr: "" }
    }
    return {
      exitCode: 0,
      stdout: `Recorded ${ack.kind} ${ack.id} (${ack.project_id})${ack.portable_synced ? " [portable synced]" : ""}\n`,
      stderr: "",
    }
  }

  const db = openControlPlaneStore({ homeDir })
  try {
    const ack = await executeRecordOperation(
      {
        db,
        homeDir,
        computeAsyncPatchIds: false,
        checkpointDriver: "hivemind-cli",
        checkpointHarness: "cli",
        maxTokens,
      },
      {
        repo: identity.canonicalRoot,
        kind,
        payload: payloadWithTitleFallback,
        ...(effectiveWorkstreamId ? { workstream_id: effectiveWorkstreamId } : {}),
        ...(args.runId ? { run_id: args.runId } : {}),
        portable,
        cliOverrides,
      },
    )
    if (existsSync(resolveVectorDbPath(homeDir))) {
      const vecDb = getOrOpenDaemonVectorDb(db, homeDir)
      enqueueProjectMemoryChunks(db, vecDb, identity.projectId)
      closeDaemonVectorDb(db)
    }

    if (args.json) {
      return { exitCode: 0, stdout: `${JSON.stringify(ack)}\n`, stderr: "" }
    }
    return {
      exitCode: 0,
      stdout: `Recorded ${ack.kind} ${ack.id} (${ack.project_id})${ack.portable_synced ? " [portable synced]" : ""}\n`,
      stderr: "",
    }
  } finally {
    checkpointAndClose(db)
  }
}

function formatShellCommandForDaemon(parts: readonly string[]): string {
  if (parts.length === 1) return parts[0]!
  return parts
    .map((tok) => (/^[A-Za-z0-9_./:@%+=,-]+$/.test(tok) ? tok : `'${tok.replace(/'/g, `'\\''`)}'`))
    .join(" ")
}

function combineChildStdoutWithSummary(childStdout: string, summaryBlock: string): string {
  if (!childStdout) return summaryBlock
  const prefix = childStdout.endsWith("\n") ? childStdout : `${childStdout}\n`
  return `${prefix}${summaryBlock}`
}

export async function runVerifyCommand(args: ParsedCliArgs, homeDirInput?: string): Promise<CliCommandOutcome> {
  if (args.runCommand.length === 0) {
    throw new ValidationError("run requires a command (e.g. hivemind run bun test or hivemind run -- bun test)", "command")
  }
  const homeDir = resolveHivemindHome(args.hivemindHome ?? homeDirInput)
  const identity = inspectRepositoryGitIdentity(args.repo)
  const trackedSet = listTrackedSet(identity.canonicalRoot)
  const validatedCovered = args.coveredPaths.map((p, idx) =>
    assertRepoPathValid(identity.canonicalRoot, trackedSet, p, `covered[${idx}]`),
  )
  const branch = currentBranchName(identity.canonicalRoot)
  const effectiveWorkstreamId = args.workstreamId ?? args.workUnitId

  const liveDaemon = await discoverDaemon({ homeDir, timeoutMs: 1000 })
  if (liveDaemon) {
    const daemonCmd = formatShellCommandForDaemon(args.runCommand)
    const daemonArgv =
      args.runCommand.length === 1 && /\s/.test(args.runCommand[0]!) ? undefined : [...args.runCommand]
    const postRun = () =>
      fetchDaemonApi<{
        ok: boolean
        receipt: VerificationReceiptRecord
        stdout?: string
        stderr?: string
        stale_invalidated: number
        synthesized_pattern_id: string | null
      }>(`/api/projects/${encodeURIComponent(identity.projectId)}/run`, {
        homeDir,
        method: "POST",
        body: {
          command: daemonCmd,
          ...(daemonArgv ? { argv: daemonArgv } : {}),
          actionKind: "test",
          origin: "cli",
          ...(effectiveWorkstreamId ? { workstream_id: effectiveWorkstreamId } : {}),
          ...(args.runId ? { run_id: args.runId } : {}),
          ...(validatedCovered.length > 0 ? { covered_paths: validatedCovered } : {}),
        },
      })

    let res: Awaited<ReturnType<typeof postRun>>
    try {
      res = await postRun()
    } catch (err) {
      if (err instanceof Error && /Unknown project/i.test(err.message)) {
        await fetchDaemonApi("/api/projects/by-path/init", {
          homeDir,
          method: "POST",
          body: { repo_path: identity.canonicalRoot, portable: isPortableEnabled(identity.canonicalRoot, args.portable) },
        })
        res = await postRun()
      } else {
        throw err
      }
    }

    const r = res.receipt
    const childStdout = typeof res.stdout === "string" ? res.stdout : ""
    const childStderr = typeof res.stderr === "string" ? res.stderr : r.exit_code === 0 ? "" : r.output_excerpt
    const out = {
      ok: r.exit_code === 0,
      receipt_id: r.receipt_id,
      project_id: identity.projectId,
      command: r.command,
      exit_code: r.exit_code,
      outcome: r.outcome,
      git_head_sha: r.git_head_sha,
      dirty_tree_digest: r.dirty_tree_digest,
      duration_ms: r.duration_ms,
      error_sig_normalized: r.error_sig_normalized,
      stale_invalidated: res.stale_invalidated,
      synthesized_pattern_id: res.synthesized_pattern_id,
      stdout: childStdout,
      stderr: childStderr,
      via_daemon: true,
    }
    if (args.json) {
      return { exitCode: r.exit_code, stdout: `${JSON.stringify(out)}\n`, stderr: "" }
    }
    const summaryBlock =
      [
        `Run "${r.command}" -> ${r.outcome.toUpperCase()} (exit=${r.exit_code}, ${r.duration_ms} ms) [daemon]`,
        `Receipt: ${r.receipt_id} | HEAD: ${r.git_head_sha.slice(0, 12)} | Digest: ${r.dirty_tree_digest.slice(0, 12)} | Invalidated: ${res.stale_invalidated}`,
        ...(res.synthesized_pattern_id ? [`Synthesized LearnedPattern: ${res.synthesized_pattern_id}`] : []),
      ].join("\n") + "\n"
    return {
      exitCode: r.exit_code,
      stdout: combineChildStdoutWithSummary(childStdout, summaryBlock),
      stderr: childStderr,
    }
  }

  const spawnArgs =
    args.runCommand.length === 1 && /\s/.test(args.runCommand[0]!)
      ? ["sh", "-c", args.runCommand[0]!]
      : [...args.runCommand]
  const commandLabel = args.runCommand.join(" ")

  const t0 = performance.now()
  const proc = Bun.spawn(spawnArgs, { cwd: identity.canonicalRoot, stdout: "pipe", stderr: "pipe" })
  const [cmdStdout, cmdStderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  const durationMs = Math.max(0, Math.round(performance.now() - t0))

  const digestResult = await computeDirtyTreeDigest(identity.canonicalRoot, {
    includeUntracked: true,
    excludePrefixes: EXCLUDED_NOISE_DIRS,
  })
  const gitHeadSha = digestResult.headSha ?? identity.headSha ?? UNBORN_SHA
  const coveredSet = new Set<string>(validatedCovered)
  for (const df of digestResult.dirtyFiles) {
    if (df.kind === "file") coveredSet.add(df.relPath)
  }
  const coveredShaMap = computeCoveredPathsSha256(identity.canonicalRoot, [...coveredSet])
  const outcome: ReceiptOutcome = exitCode === 0 ? "pass" : "fail"
  const combinedOutput = `${cmdStderr}\n${cmdStdout}`.trim()
  const scrubbedOutput = scrubPortableText(combinedOutput.slice(0, 4096), { allowSecretOnly: true })
  const scrubbedCommand = scrubPortableText(commandLabel, { allowSecretOnly: true })
  const outputExcerpt = scrubbedOutput.slice(0, 800)
  const errorSig = outcome === "pass" ? null : normalizeErrorSignature(scrubbedOutput || scrubbedCommand).normalizedSignature
  const executedAt = Date.now()
  const receiptId = mintReceiptId(
    sha256Hex(`${identity.projectId}:${scrubbedCommand}:${gitHeadSha}:${digestResult.dirtyTreeDigest}:${executedAt}`).slice(0, 12),
  )

  const newReceipt: VerificationReceiptRecord = {
    receipt_id: receiptId,
    project_id: identity.projectId,
    work_unit_id: effectiveWorkstreamId ?? null,
    run_id: args.runId ?? null,
    module_id: null,
    command: scrubbedCommand,
    exit_code: exitCode,
    outcome,
    git_head_sha: gitHeadSha,
    dirty_tree_digest: digestResult.dirtyTreeDigest,
    covered_paths_sha256_json: JSON.stringify(coveredShaMap),
    duration_ms: durationMs,
    error_sig_normalized: errorSig,
    output_excerpt: outputExcerpt,
    origin: "cli",
    executed_at: executedAt,
    is_stale: 0,
  }

  let staleMarkedCount = 0
  let synthesizedPatternId: string | null = null

  const db = openControlPlaneStore({ homeDir })
  try {
    ensureProjectInDb(db, identity.canonicalRoot, identity.projectId)
    assertScopedOptionalFks(db, identity.projectId, effectiveWorkstreamId, args.runId)

    runImmediate(db, () => {
      const persisted = persistReceiptWithPatternInTx(db, {
        canonicalRoot: identity.canonicalRoot,
        projectId: identity.projectId,
        branch,
        newReceipt,
        dirtyFiles: digestResult.dirtyFiles,
      })
      staleMarkedCount = persisted.staleInvalidated
      synthesizedPatternId = persisted.synthesizedPatternId
    })

    const portable = isPortableEnabled(identity.canonicalRoot, args.portable)
    refreshProjectViews(db, homeDir, identity.projectId, identity.canonicalRoot, portable)

    const scrubbedStdout = scrubPortableText(cmdStdout.slice(0, 16_384), { allowSecretOnly: true })
    const scrubbedStderr = scrubPortableText(cmdStderr.slice(0, 16_384), { allowSecretOnly: true })
    const out = {
      ok: exitCode === 0,
      receipt_id: receiptId,
      project_id: identity.projectId,
      command: scrubbedCommand,
      exit_code: exitCode,
      outcome,
      git_head_sha: gitHeadSha,
      dirty_tree_digest: digestResult.dirtyTreeDigest,
      duration_ms: durationMs,
      error_sig_normalized: errorSig,
      stale_invalidated: staleMarkedCount,
      synthesized_pattern_id: synthesizedPatternId,
      stdout: scrubbedStdout,
      stderr: scrubbedStderr,
    }
    if (args.json) {
      return { exitCode, stdout: `${JSON.stringify(out)}\n`, stderr: "" }
    }
    const summaryBlock =
      [
        `Run "${scrubbedCommand}" -> ${outcome.toUpperCase()} (exit=${exitCode}, ${durationMs} ms)`,
        `Receipt: ${receiptId} | HEAD: ${gitHeadSha.slice(0, 12)} | Digest: ${digestResult.dirtyTreeDigest.slice(0, 12)} | Invalidated: ${staleMarkedCount}`,
        ...(synthesizedPatternId ? [`Synthesized LearnedPattern: ${synthesizedPatternId}`] : []),
      ].join("\n") + "\n"
    return {
      exitCode,
      stdout: combineChildStdoutWithSummary(scrubbedStdout, summaryBlock),
      stderr: scrubbedStderr,
    }
  } finally {
    checkpointAndClose(db)
  }
}
