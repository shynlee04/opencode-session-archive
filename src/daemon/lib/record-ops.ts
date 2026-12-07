import type { Database } from "bun:sqlite"
import { existsSync, lstatSync, readFileSync } from "node:fs"
import path from "node:path"
import {
  EXCLUDED_NOISE_DIRS,
  ValidationError,
  estimateTokens,
  mintDecisionId,
  mintEpochId,
  mintPatternId,
  mintReceiptId,
  mintRetroId,
  mintRunId,
  mintWorkUnitId,
  mintWorkstreamId,
  normalizeErrorSignature,
  normalizeRecordRequest,
  normalizeRepoPath,
  scrubPortableText,
  validateLearnedPatternChain,
  type LearnedPatternCategory,
  type RawRecordRequestInput,
  type VerificationReceiptRecord,
  type WorkUnitKind,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import {
  assertPathContainedInRepo,
  computeCoveredPathsSha256,
  computeDirtyTreeDigest,
  inspectRepositoryGitIdentity,
  runStageADeterministicScan,
  type RepositoryGitIdentity,
} from "../../git-intel/index.ts"
import {
  propagateEcosystemStaleness,
  runImmediate,
  upsertCompactionEpoch,
  upsertExecutionRun,
  upsertLearnedPattern,
  upsertRetrospectiveNote,
  upsertVerificationReceipt,
  upsertWorkUnit,
  upsertWorkstream,
} from "../../store/index.ts"
import {
  invalidateStaleReceiptsInTx,
  reassignWorkstreamInTx,
  refreshEngineBProjectViews,
  type DaemonPoller,
} from "./poller.ts"
import {
  isRelativeRepoPath,
  resolveRelativeRepoInput,
  type RepoResolutionOptions,
} from "./repo-resolution.ts"
import type { SseBroker } from "./sse.ts"
import type { LocalEmbedder } from "./embedder.ts"

export { isRelativeRepoPath, resolveRelativeRepoInput, type RepoResolutionOptions }

export const RECORD_TOKEN_CEILING = 300
const UNBORN_SHA = "0".repeat(40)

export interface McpToolContext {
  readonly db: Database
  readonly vecDb?: Database | null
  readonly embedder?: LocalEmbedder
  readonly homeDir: string
  readonly version: string
  readonly sse: SseBroker
  readonly poller: DaemonPoller
  readonly runSerialWrite: <T>(fn: () => T | Promise<T>) => Promise<T>
  readonly trackBackgroundTask?: (promise: Promise<unknown>) => void
  readonly isStopping?: () => boolean
}

export interface ExecuteRecordOperationDeps {
  readonly db: Database
  readonly homeDir: string
  readonly runSerialWrite?: <T>(fn: () => T | Promise<T>) => Promise<T>
  readonly ensureWatched?: (repoRoot: string) => void
  readonly trackBackgroundTask?: (promise: Promise<unknown>) => void
  readonly isStopping?: () => boolean
  readonly computeAsyncPatchIds?: boolean
  readonly checkpointDriver?: "hivemind-daemon" | "hivemind-cli"
  readonly checkpointHarness?: "mcp" | "cli"
  readonly maxTokens?: number
  readonly clientRepoHeader?: string | null
  readonly disallowImplicitCwd?: boolean
}

export interface ExecuteRecordOperationResult extends Record<string, unknown> {
  readonly ok: true
  readonly kind: string
  readonly id: string
  readonly project_id: string
  readonly portable_synced: boolean
  readonly views_updated: number
  readonly stale_invalidated?: number
  readonly synthesized_pattern_id?: string
  readonly truncated: boolean
  readonly token_estimate: number
}

export function clampBudget(requested: unknown, ceiling: number, floor = 64): number {
  if (requested === undefined || requested === null) return ceiling
  if (typeof requested !== "number" || !Number.isFinite(requested)) {
    throw new ValidationError("max_tokens must be a finite number", "max_tokens")
  }
  return Math.max(floor, Math.min(ceiling, Math.trunc(requested)))
}

export function serializeBoundedPayload<T extends Record<string, unknown>>(
  payload: T,
  maxTokens: number,
  shrinkSteps: ReadonlyArray<() => boolean>,
): T & { truncated: boolean; token_estimate: number } {
  let truncated = false
  const renderObj = (est: number, isTrunc: boolean) => ({
    ...payload,
    truncated: isTrunc,
    token_estimate: est,
  })

  let candidateStr = JSON.stringify(renderObj(maxTokens, false))
  let guardIterations = 0
  const maxIterations = Math.max(64, shrinkSteps.length * 16)
  while (estimateTokens(candidateStr) > maxTokens && guardIterations < maxIterations) {
    guardIterations += 1
    let shrank = false
    for (const step of shrinkSteps) {
      if (step()) {
        shrank = true
        truncated = true
        break
      }
    }
    if (!shrank) break
    const nextStr = JSON.stringify(renderObj(estimateTokens(candidateStr), truncated))
    if (nextStr === candidateStr) break
    candidateStr = nextStr
  }

  let est = estimateTokens(candidateStr)
  let out = renderObj(est, truncated)
  for (let i = 0; i < 2; i += 1) {
    const nextEst = estimateTokens(JSON.stringify(out))
    if (nextEst === est) break
    est = nextEst
    out = renderObj(est, truncated)
  }

  if (estimateTokens(JSON.stringify(out)) > maxTokens) {
    truncated = true
    const minimal: Record<string, unknown> = {
      ok: payload.ok ?? true,
      ...(payload.bootstrapped !== undefined ? { bootstrapped: payload.bootstrapped } : {}),
      ...(payload.project_id !== undefined ? { project_id: payload.project_id } : {}),
      ...(payload.id !== undefined ? { id: payload.id } : {}),
      truncated: true,
      token_estimate: 0,
    }
    const minEst = estimateTokens(JSON.stringify(minimal))
    out = { ...minimal, token_estimate: minEst } as unknown as T & { truncated: boolean; token_estimate: number }
  }

  return out
}

export function listTrackedSet(repoRoot: string): Set<string> {
  const proc = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: repoRoot, stdout: "pipe", stderr: "pipe" })
  if (proc.exitCode !== 0) return new Set()
  return new Set(proc.stdout.toString("utf8").split("\0").map((s) => normalizeRepoPath(s)).filter(Boolean))
}

export function assertRepoPathValid(
  repoRoot: string,
  trackedSet: ReadonlySet<string>,
  rawPath: string,
  field: string,
): string {
  const norm = assertPathContainedInRepo(repoRoot, rawPath, field)
  if (norm === "." || trackedSet.has(norm) || existsSync(path.join(repoRoot, norm))) {
    return norm
  }
  throw new ValidationError(`Referenced repository path does not exist: "${rawPath}"`, field)
}

export function assertGitCommitValid(repoRoot: string, rawSha: string, field: string): string {
  const sha = rawSha.trim().toLowerCase()
  if (!/^[0-9a-f]{7,40}$/.test(sha)) {
    throw new ValidationError(`Invalid commit SHA "${rawSha}"`, field)
  }
  const proc = Bun.spawnSync(["git", "cat-file", "-t", sha], { cwd: repoRoot, stdout: "pipe", stderr: "pipe" })
  if (proc.exitCode !== 0 || proc.stdout.toString("utf8").trim() !== "commit") {
    throw new ValidationError(`Unknown Git commit SHA "${rawSha}"`, field)
  }
  const rev = Bun.spawnSync(["git", "rev-parse", sha], { cwd: repoRoot, stdout: "pipe", stderr: "pipe" })
  return rev.exitCode === 0 ? rev.stdout.toString("utf8").trim().toLowerCase() : sha
}

export function collectDiffStatsForPattern(
  repoRoot: string,
  fromHead: string,
  toHead: string,
  dirtyFiles: ReadonlyArray<{ readonly relPath: string; readonly kind: string }>,
): { readonly files: string[]; readonly loc: number } {
  const fileSet = new Set<string>()
  let totalLoc = 0
  const addNumstat = (raw: string) => {
    for (const line of raw.split(/\r?\n/)) {
      const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line.trim())
      if (!m) continue
      const adds = m[1] === "-" ? 0 : Number.parseInt(m[1]!, 10)
      const dels = m[2] === "-" ? 0 : Number.parseInt(m[2]!, 10)
      const rel = normalizeRepoPath(m[3]!)
      if (rel) {
        fileSet.add(rel)
        totalLoc += adds + dels
      }
    }
  }
  if (fromHead && toHead && fromHead !== UNBORN_SHA && toHead !== UNBORN_SHA && fromHead !== toHead) {
    const diff = Bun.spawnSync(["git", "diff", "--numstat", fromHead, toHead], { cwd: repoRoot, stdout: "pipe", stderr: "pipe" })
    if (diff.exitCode === 0) addNumstat(diff.stdout.toString("utf8"))
  }
  if (toHead && toHead !== UNBORN_SHA) {
    const wtDiff = Bun.spawnSync(["git", "diff", "--numstat", "HEAD"], { cwd: repoRoot, stdout: "pipe", stderr: "pipe" })
    if (wtDiff.exitCode === 0) addNumstat(wtDiff.stdout.toString("utf8"))
  }
  for (const df of dirtyFiles) {
    if (fileSet.has(df.relPath)) continue
    fileSet.add(df.relPath)
    if (df.kind === "file") {
      try {
        const abs = path.join(repoRoot, df.relPath)
        const st = lstatSync(abs)
        if (st.isFile() && st.size <= 512_000) {
          totalLoc += readFileSync(abs, "utf8").split(/\r?\n/).length
        }
      } catch {
        // intentional: unreadable dirty file contributes 0 LOC
      }
    }
  }
  return { files: [...fileSet].sort(), loc: totalLoc }
}

export function inferPatternCategoryFromCommand(command: string): LearnedPatternCategory {
  const lower = command.toLowerCase()
  if (/\b(?:test|vitest|jest|pytest|mocha)\b/.test(lower)) return "test"
  if (/\b(?:build|tsc|typecheck|compile|cargo\s+build|go\s+build)\b/.test(lower)) return "build"
  return "pitfall"
}

export function synthesizePatternFromChainInTx(
  db: Database,
  params: {
    readonly canonicalRoot: string
    readonly projectId: string
    readonly branch: string
    readonly command: string
    readonly prevSameCmd: VerificationReceiptRecord | null
    readonly newReceipt: VerificationReceiptRecord
    readonly dirtyFiles: ReadonlyArray<{ readonly relPath: string; readonly kind: string }>
  },
): string | null {
  const { prevSameCmd, newReceipt } = params
  if (
    newReceipt.outcome !== "pass" ||
    !prevSameCmd ||
    (prevSameCmd.exit_code === 0 && prevSameCmd.outcome !== "fail")
  ) {
    return null
  }
  const diff = collectDiffStatsForPattern(
    params.canonicalRoot,
    prevSameCmd.git_head_sha,
    newReceipt.git_head_sha,
    params.dirtyFiles,
  )
  const validation = validateLearnedPatternChain({
    failingReceipt: prevSameCmd,
    passingReceipt: newReceipt,
    rawErrorOutput: prevSameCmd.output_excerpt || prevSameCmd.error_sig_normalized || "",
    changedFiles: diff.files,
    changedLoc: diff.loc,
    repairDiffSummary: `${diff.files.length} file(s), ${diff.loc} LOC changed`,
    failingBranch: params.branch,
    passingBranch: params.branch,
  })
  if (!validation.valid) return null

  const scrubbedCommand = scrubPortableText(params.command, { allowSecretOnly: true })
  const category = inferPatternCategoryFromCommand(scrubbedCommand)
  const patternId = mintPatternId(
    category,
    sha256Hex(`${params.projectId}:${validation.signature.errorSignatureHash}:${scrubbedCommand}`).slice(0, 10),
  )
  upsertLearnedPattern(db, {
    pattern_id: patternId,
    project_id: params.projectId,
    module_id: null,
    category,
    trigger_glob: diff.files.length === 1 ? diff.files[0]! : "**/*",
    normalized_sig: validation.signature.normalizedSignature,
    symptom: scrubPortableText(validation.signature.symptomSummary, { allowSecretOnly: true }),
    root_cause: scrubPortableText(`Resolved failure on ${scrubbedCommand} (${validation.signature.errorClass})`, { allowSecretOnly: true }),
    failing_receipt_id: prevSameCmd.receipt_id,
    repair_diff_summary: scrubPortableText(validation.repairDiffSummary, { allowSecretOnly: true }),
    repair_commit_sha: newReceipt.git_head_sha !== UNBORN_SHA ? newReceipt.git_head_sha : null,
    passing_receipt_id: newReceipt.receipt_id,
    fix_rule: scrubPortableText(`Check ${diff.files.slice(0, 3).join(", ")} and re-run "${scrubbedCommand}"`, { allowSecretOnly: true }),
    occurrences: 1,
    last_seen_at: newReceipt.executed_at,
  })
  return patternId
}

function slugifyRecordRepoMatch(raw: string): string {
  return raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
}

function resolveRecordRepoIdentity(
  db: Database,
  rawRepo: string,
  options?: RepoResolutionOptions,
): RepositoryGitIdentity {
  const trimmed = resolveRelativeRepoInput(rawRepo, options, "repo")
  if (!trimmed) throw new ValidationError("Repository path or project name is required", "repo")
  const looksExplicitPath = isRelativeRepoPath(trimmed) || path.isAbsolute(trimmed)
  const lookupRegisteredProject = (): RepositoryGitIdentity | null => {
    const rows = db
      .query("SELECT project_id, name, canonical_root FROM project")
      .all() as Array<{ project_id: string; name: string; canonical_root: string }>
    const lower = trimmed.toLowerCase()
    const slug = slugifyRecordRepoMatch(trimmed)
    const matched = rows.find(
      (r) =>
        r.project_id === trimmed ||
        r.canonical_root === trimmed ||
        r.name.toLowerCase() === lower ||
        (slug.length > 0 && slugifyRecordRepoMatch(r.name) === slug),
    )
    return matched ? inspectRepositoryGitIdentity(matched.canonical_root) : null
  }
  if (!looksExplicitPath) {
    const registered = lookupRegisteredProject()
    if (registered) return registered
  }
  if (!path.isAbsolute(trimmed) && options?.disallowImplicitCwd) {
    const header = options.clientRepoHeader?.trim() || ""
    if (header && path.isAbsolute(header)) {
      return inspectRepositoryGitIdentity(path.resolve(header, trimmed))
    }
    throw new ValidationError(
      "Relative repo path requires X-Hivemind-Repo header over HTTP MCP; pass an absolute repo path or registered project name.",
      "repo",
    )
  }
  if (!existsSync(trimmed)) {
    const registered = lookupRegisteredProject()
    if (registered) return registered
  }
  return inspectRepositoryGitIdentity(trimmed)
}

export async function executeRecordOperation(
  deps: ExecuteRecordOperationDeps,
  rawInput: RawRecordRequestInput,
): Promise<ExecuteRecordOperationResult> {
  const normalized = normalizeRecordRequest(rawInput)
  const identity = resolveRecordRepoIdentity(deps.db, normalized.repo, {
    clientRepoHeader: deps.clientRepoHeader,
    disallowImplicitCwd: deps.disallowImplicitCwd,
  })
  const trackedSet = listTrackedSet(identity.canonicalRoot)
  const liveHead = identity.headSha ?? UNBORN_SHA
  const now = Date.now()
  const digestForReceipt =
    normalized.kind === "receipt"
      ? await computeDirtyTreeDigest(identity.canonicalRoot, {
          includeUntracked: true,
          excludePrefixes: EXCLUDED_NOISE_DIRS,
        })
      : null

  const assertScopedModuleId = (rawModuleId: string | undefined): string | null => {
    if (!rawModuleId) return null
    const row = deps.db
      .query("SELECT module_id FROM module_node WHERE module_id = ? AND project_id = ?")
      .get(rawModuleId, identity.projectId)
    if (!row) {
      throw new ValidationError(`Unknown module_id "${rawModuleId}" for project ${identity.projectId}`, "module_id")
    }
    return rawModuleId
  }

  const assertScopedReceiptId = (rawReceiptId: string | undefined, field: string): string | null => {
    if (!rawReceiptId) return null
    const row = deps.db
      .query("SELECT receipt_id FROM verification_receipt WHERE receipt_id = ? AND project_id = ?")
      .get(rawReceiptId, identity.projectId)
    if (!row) {
      throw new ValidationError(`Unknown ${field} "${rawReceiptId}" for project ${identity.projectId}`, field)
    }
    return rawReceiptId
  }

  const runWrite = deps.runSerialWrite ?? (<T>(fn: () => T | Promise<T>) => Promise.resolve(fn()))

  const result = await runWrite(() => {
    const existingProj = deps.db
      .query("SELECT project_id FROM project WHERE project_id = ?")
      .get(identity.projectId) as { project_id?: string } | null
    if (!existingProj?.project_id) {
      const scan = runStageADeterministicScan({
        repoRoot: identity.canonicalRoot,
        db: deps.db,
        computeAsyncPatchIds: deps.computeAsyncPatchIds ?? false,
        scheduleAsyncWrite: deps.runSerialWrite
          ? (fn) =>
              deps.runSerialWrite!(() => {
                if (deps.isStopping?.()) return
                fn()
              })
          : undefined,
      })
      if (scan.pendingPatchIdPromise) {
        deps.trackBackgroundTask?.(scan.pendingPatchIdPromise)
      }
      deps.ensureWatched?.(identity.canonicalRoot)
    }

    if (
      normalized.workstreamId &&
      normalized.kind !== "work_unit" &&
      normalized.kind !== "workstream" &&
      normalized.kind !== "workstream_reassign" &&
      !deps.db
        .query("SELECT workstream_id FROM workstream WHERE workstream_id = ? AND project_id = ?")
        .get(normalized.workstreamId, identity.projectId)
    ) {
      throw new ValidationError(
        `Unknown work_unit_id "${normalized.workstreamId}" for project ${identity.projectId}`,
        "work_unit_id",
      )
    }
    if (
      normalized.runId &&
      !deps.db
        .query("SELECT run_id FROM execution_run WHERE run_id = ? AND project_id = ?")
        .get(normalized.runId, identity.projectId)
    ) {
      throw new ValidationError(`Unknown run_id "${normalized.runId}" for project ${identity.projectId}`, "run_id")
    }

    let mintedId = ""
    let staleInvalidated = 0
    let synthesizedPatternId: string | null = null

    runImmediate(deps.db, () => {
      if (normalized.kind === "decision" || normalized.kind === "retro") {
        const targetRef =
          normalized.targetRef === "."
            ? "."
            : assertRepoPathValid(identity.canonicalRoot, trackedSet, normalized.targetRef, "target_ref")
        const evidenceRef = normalized.evidenceRef
          ? /^[0-9a-f]{7,40}$/i.test(normalized.evidenceRef)
            ? assertGitCommitValid(identity.canonicalRoot, normalized.evidenceRef, "evidence_ref")
            : assertRepoPathValid(identity.canonicalRoot, trackedSet, normalized.evidenceRef, "evidence_ref")
          : ""
        const scrubbedSummary = scrubPortableText(normalized.summary, { allowSecretOnly: true })
        const hash12 = sha256Hex(`${identity.projectId}:${normalized.kind}:${targetRef}:${scrubbedSummary}`).slice(0, 12)
        mintedId = normalized.kind === "decision" ? mintDecisionId(hash12) : mintRetroId(hash12)
        upsertRetrospectiveNote(deps.db, {
          retro_id: mintedId,
          project_id: identity.projectId,
          kind: normalized.kind === "decision" ? "decision" : "retrospective",
          scope: normalized.scope,
          target_ref: targetRef,
          category: normalized.category,
          summary: scrubbedSummary,
          evidence_ref: evidenceRef,
          status: "active",
          updated_at: now,
        })
      } else if (normalized.kind === "checkpoint") {
        const touchedPaths = normalized.touchedPaths.map((p, idx) =>
          assertRepoPathValid(identity.canonicalRoot, trackedSet, p, `touched_paths[${idx}]`),
        )
        const gitHeadSha = normalized.gitHeadSha
          ? assertGitCommitValid(identity.canonicalRoot, normalized.gitHeadSha, "git_head_sha")
          : liveHead
        const harness = deps.checkpointHarness ?? "mcp"
        const driver = deps.checkpointDriver ?? "hivemind-daemon"

        let runId = normalized.runId
        if (!runId) {
          const latestRun = deps.db
            .query("SELECT run_id FROM execution_run WHERE project_id = ? ORDER BY last_event_at DESC LIMIT 1")
            .get(identity.projectId) as { run_id?: string } | null
          if (latestRun?.run_id) {
            runId = latestRun.run_id
          } else {
            runId = mintRunId(harness, sha256Hex(`${identity.projectId}:${harness}:${now}`).slice(0, 12))
            upsertExecutionRun(deps.db, {
              run_id: runId,
              project_id: identity.projectId,
              work_unit_id: normalized.workstreamId ?? null,
              root_run_id: runId,
              parent_run_id: null,
              supersedes_run_id: null,
              depth: 0,
              harness,
              driver,
              mode: "headless",
              role: "lead",
              model_ref: null,
              worktree_id: null,
              title: harness === "cli" ? "CLI checkpoint run" : "MCP checkpoint run",
              status: "running",
              native_uri: `${harness}://${identity.projectId}/${runId}`,
              start_head_sha: gitHeadSha,
              last_head_sha: gitHeadSha,
              step_count: 1,
              tok_in: 0,
              tok_cache_read: 0,
              tok_out: 0,
              started_at: now,
              last_active_at: now,
            })
          }
        }
        const maxSeq =
          (
            deps.db
              .query("SELECT COALESCE(MAX(seq), 0) AS max_seq FROM compaction_epoch WHERE run_id = ?")
              .get(runId) as { max_seq?: number } | null
          )?.max_seq ?? 0
        const nextSeq = Number(maxSeq) + 1
        mintedId = mintEpochId(runId, nextSeq)
        const scrubbedSummaryMd = scrubPortableText(normalized.summaryMd, { allowSecretOnly: true })
        const scrubbedDecisions = normalized.decisions.map((d) => scrubPortableText(d, { allowSecretOnly: true }))
        const scrubbedOpenBlockers = normalized.openBlockers.map((b) => scrubPortableText(b, { allowSecretOnly: true }))
        upsertCompactionEpoch(deps.db, {
          epoch_id: mintedId,
          run_id: runId,
          project_id: identity.projectId,
          seq: nextSeq,
          kind: normalized.epochKind,
          git_head_sha: gitHeadSha,
          worktree_tree_sha: normalized.worktreeTreeSha ?? gitHeadSha,
          summary_md: scrubbedSummaryMd,
          touched_paths_json: JSON.stringify(touchedPaths),
          decisions_json: JSON.stringify(scrubbedDecisions),
          open_blockers_json: JSON.stringify(scrubbedOpenBlockers),
          raw_source_ref: normalized.rawSourceRef,
          created_at: now,
        })
      } else if (normalized.kind === "pattern") {
        const repairSha = normalized.repairCommitSha
          ? assertGitCommitValid(identity.canonicalRoot, normalized.repairCommitSha, "repair_commit_sha")
          : null
        const moduleId = assertScopedModuleId(normalized.moduleId)
        const failingReceiptId = assertScopedReceiptId(normalized.failingReceiptId, "failing_receipt_id")
        const passingReceiptId = assertScopedReceiptId(normalized.passingReceiptId, "passing_receipt_id")
        const scrubbedSymptom = scrubPortableText(normalized.symptom, { allowSecretOnly: true })
        const scrubbedRootCause = scrubPortableText(normalized.rootCause, { allowSecretOnly: true })
        const scrubbedFixRule = scrubPortableText(normalized.fixRule, { allowSecretOnly: true })
        const scrubbedRepairDiffSummary = scrubPortableText(normalized.repairDiffSummary, { allowSecretOnly: true })
        const sig = normalized.normalizedSig
          ? scrubPortableText(normalized.normalizedSig, { allowSecretOnly: true })
          : normalizeErrorSignature(scrubbedSymptom).normalizedSignature
        mintedId = mintPatternId(
          normalized.category,
          sha256Hex(`${identity.projectId}:${normalized.category}:${sig}:${scrubbedFixRule}`).slice(0, 10),
        )
        upsertLearnedPattern(deps.db, {
          pattern_id: mintedId,
          project_id: identity.projectId,
          module_id: moduleId,
          category: normalized.category,
          trigger_glob: normalized.triggerGlob,
          normalized_sig: sig,
          symptom: scrubbedSymptom,
          root_cause: scrubbedRootCause,
          failing_receipt_id: failingReceiptId,
          repair_diff_summary: scrubbedRepairDiffSummary,
          repair_commit_sha: repairSha,
          passing_receipt_id: passingReceiptId,
          fix_rule: scrubbedFixRule,
          occurrences: normalized.occurrences,
          last_seen_at: now,
        })
      } else if (normalized.kind === "receipt") {
        const gitHeadSha = normalized.gitHeadSha
          ? assertGitCommitValid(identity.canonicalRoot, normalized.gitHeadSha, "git_head_sha")
          : (digestForReceipt?.headSha ?? liveHead)
        const validatedCovered = normalized.coveredPaths.map((p, idx) =>
          assertRepoPathValid(identity.canonicalRoot, trackedSet, p, `covered_paths[${idx}]`),
        )
        const moduleId = assertScopedModuleId(normalized.moduleId)
        const coveredSha = computeCoveredPathsSha256(identity.canonicalRoot, validatedCovered)
        const dirtyDigest = normalized.dirtyTreeDigest ?? digestForReceipt!.dirtyTreeDigest
        const scrubbedFullOutput = scrubPortableText(normalized.outputExcerpt.slice(0, 4096), { allowSecretOnly: true })
        const outputExcerpt = scrubbedFullOutput.slice(0, 800)
        const scrubbedCommand = scrubPortableText(normalized.command, { allowSecretOnly: true })
        const errorSig =
          normalized.outcome === "pass"
            ? null
            : normalized.errorSigNormalized !== null
              ? scrubPortableText(normalized.errorSigNormalized, { allowSecretOnly: true })
              : normalizeErrorSignature(scrubbedFullOutput || scrubbedCommand).normalizedSignature

        const prevSameCmdRaw = deps.db
          .query("SELECT * FROM verification_receipt WHERE project_id = ? AND command = ? ORDER BY completed_at DESC LIMIT 1")
          .get(identity.projectId, scrubbedCommand) as Record<string, unknown> | null
        const prevSameCmd: VerificationReceiptRecord | null = prevSameCmdRaw
          ? {
              ...(prevSameCmdRaw as unknown as VerificationReceiptRecord),
              work_unit_id: (prevSameCmdRaw.workstream_id as string | null | undefined) ?? null,
              executed_at: Number(prevSameCmdRaw.completed_at ?? prevSameCmdRaw.executed_at ?? 0),
            }
          : null

        staleInvalidated = invalidateStaleReceiptsInTx(
          deps.db,
          identity.canonicalRoot,
          identity.projectId,
          gitHeadSha,
          dirtyDigest,
          scrubbedCommand,
        )

        mintedId = mintReceiptId(
          sha256Hex(`${identity.projectId}:${scrubbedCommand}:${gitHeadSha}:${dirtyDigest}:${now}`).slice(0, 12),
        )
        const newReceipt: VerificationReceiptRecord = {
          receipt_id: mintedId,
          project_id: identity.projectId,
          work_unit_id: normalized.workstreamId ?? null,
          run_id: normalized.runId ?? null,
          module_id: moduleId,
          command: scrubbedCommand,
          exit_code: normalized.exitCode,
          outcome: normalized.outcome,
          git_head_sha: gitHeadSha,
          dirty_tree_digest: dirtyDigest,
          covered_paths_sha256_json: JSON.stringify(coveredSha),
          duration_ms: normalized.durationMs,
          error_sig_normalized: errorSig,
          output_excerpt: outputExcerpt,
          origin: normalized.origin,
          ...(normalized.receiptScope ? { receipt_scope: normalized.receiptScope } : {}),
          executed_at: now,
          is_stale: 0,
        }
        upsertVerificationReceipt(deps.db, newReceipt)
        synthesizedPatternId = synthesizePatternFromChainInTx(deps.db, {
          canonicalRoot: identity.canonicalRoot,
          projectId: identity.projectId,
          branch: identity.defaultBranch,
          command: scrubbedCommand,
          prevSameCmd,
          newReceipt,
          dirtyFiles: digestForReceipt?.dirtyFiles ?? [],
        })
      } else if (normalized.kind === "work_unit" || normalized.kind === "workstream") {
        const branch = normalized.branch ?? identity.defaultBranch
        const baseCommitSha = normalized.baseCommitSha
          ? assertGitCommitValid(identity.canonicalRoot, normalized.baseCommitSha, "base_commit_sha")
          : null
        const latestCommitSha = normalized.latestCommitSha
          ? assertGitCommitValid(identity.canonicalRoot, normalized.latestCommitSha, "latest_commit_sha")
          : identity.headSha
        const existingBySlug = deps.db
          .query("SELECT workstream_id FROM workstream WHERE project_id = ? AND slug = ?")
          .get(identity.projectId, normalized.slug) as { workstream_id: string } | null
        if (normalized.requestedId) {
          if (!/^w(?:u|s)_[a-z0-9-]+_[0-9a-f]{8}$/.test(normalized.requestedId)) {
            throw new ValidationError(`Invalid work_unit_id "${normalized.requestedId}"`, "work_unit_id")
          }
          const ownerRow = deps.db
            .query("SELECT project_id FROM workstream WHERE workstream_id = ?")
            .get(normalized.requestedId) as { project_id: string } | null
          if (ownerRow && ownerRow.project_id !== identity.projectId) {
            throw new ValidationError(
              `work_unit_id "${normalized.requestedId}" belongs to another project`,
              "work_unit_id",
            )
          }
          if (existingBySlug && existingBySlug.workstream_id !== normalized.requestedId) {
            throw new ValidationError(
              `slug "${normalized.slug}" already exists with work_unit_id "${existingBySlug.workstream_id}"`,
              "slug",
            )
          }
          mintedId = normalized.requestedId
        } else {
          mintedId =
            existingBySlug?.workstream_id ??
            (normalized.kind === "workstream"
              ? mintWorkstreamId(normalized.slug, sha256Hex(`${identity.projectId}:${normalized.slug}`).slice(0, 8))
              : mintWorkUnitId(normalized.slug, sha256Hex(`${identity.projectId}:${normalized.slug}`).slice(0, 8)))
        }
        if (normalized.kind === "workstream" || mintedId.startsWith("ws_")) {
          upsertWorkstream(deps.db, {
            workstream_id: mintedId,
            project_id: identity.projectId,
            parent_workstream_id: normalized.parentWorkstreamId,
            slug: normalized.slug,
            title: normalized.title,
            kind: normalized.itemKind,
            external_ref: normalized.externalRef,
            current_stage: normalized.currentStage,
            status: normalized.status,
            assignment_state: normalized.assignmentState,
            candidate_workstream_ids_json: "[]",
            branch,
            base_commit_sha: baseCommitSha,
            latest_commit_sha: latestCommitSha,
            target_modules_json: JSON.stringify(normalized.targetModules),
            staleness_verdict: "VALID",
            conflict_state: "NONE",
            started_at: now,
            ended_at: null,
            duration_ms: 0,
            last_active_at: now,
            updated_at: now,
          })
        } else {
          upsertWorkUnit(deps.db, {
            work_unit_id: mintedId,
            project_id: identity.projectId,
            slug: normalized.slug,
            title: normalized.title,
            kind: normalized.itemKind as WorkUnitKind,
            external_ref: normalized.externalRef,
            status: normalized.status,
            branch,
            base_commit_sha: baseCommitSha,
            latest_commit_sha: latestCommitSha,
            target_modules_json: JSON.stringify(normalized.targetModules),
            updated_at: now,
          })
        }
      } else if (normalized.kind === "loop_gate") {
        const targetLoop = normalized.workflowLoopId
          ? (deps.db
              .query("SELECT * FROM workflow_loop WHERE workflow_loop_id = ? AND project_id = ?")
              .get(normalized.workflowLoopId, identity.projectId) as Record<string, unknown> | null)
          : normalized.runId
            ? (deps.db
                .query("SELECT * FROM workflow_loop WHERE primary_run_id = ? AND project_id = ? ORDER BY started_at DESC LIMIT 1")
                .get(normalized.runId, identity.projectId) as Record<string, unknown> | null)
            : normalized.workstreamId
              ? (deps.db
                  .query("SELECT * FROM workflow_loop WHERE workstream_id = ? AND project_id = ? ORDER BY started_at DESC LIMIT 1")
                  .get(normalized.workstreamId, identity.projectId) as Record<string, unknown> | null)
              : null
        if (!targetLoop) {
          throw new ValidationError(
            "loop_gate requires a valid workflow_loop_id, run_id, or workstream_id",
            "workflow_loop_id",
          )
        }
        const nextExit = normalized.gateStatus ?? String(targetLoop.exit_gate_status ?? "passed")
        const nextPre = normalized.preflightGateStatus ?? String(targetLoop.preflight_gate_status ?? "none")
        const startedAt = Number(targetLoop.started_at ?? now)
        const terminal = nextExit === "passed" || nextExit === "failed" || nextExit === "closed"
        const endedAt = terminal ? Number(targetLoop.ended_at ?? now) : (targetLoop.ended_at as number | null)
        const durationMs = endedAt ? Math.max(0, endedAt - startedAt) : Number(targetLoop.duration_ms ?? 0)
        const nextKind =
          normalized.nextRecommendedLoopKind !== undefined
            ? normalized.nextRecommendedLoopKind
            : (targetLoop.next_recommended_loop_kind as string | null)
        const nextTarget =
          normalized.nextContinuationTarget !== undefined
            ? normalized.nextContinuationTarget
            : (targetLoop.next_continuation_target as string | null)
        deps.db
          .query(
            "UPDATE workflow_loop SET exit_gate_status = ?, preflight_gate_status = ?, ended_at = ?, duration_ms = ?, next_recommended_loop_kind = ?, next_continuation_target = ?, updated_at = ? WHERE workflow_loop_id = ?",
          )
          .run(nextExit, nextPre, endedAt, durationMs, nextKind, nextTarget, now, String(targetLoop.workflow_loop_id))
        propagateEcosystemStaleness(deps.db, {
          projectId: identity.projectId,
          currentHeadSha: liveHead === UNBORN_SHA ? null : liveHead,
          respectRejectPivots: true,
          persist: true,
        })
        mintedId = String(targetLoop.workflow_loop_id)
      } else if (normalized.kind === "workstream_reassign") {
        const reassigned = reassignWorkstreamInTx(deps.db, deps.homeDir, {
          projectId: identity.projectId,
          runId: normalized.runId,
          workstreamId: normalized.toWorkstreamId,
        })
        mintedId = reassigned.workstream_id
      } else if (normalized.kind === "workflow_init") {
        deps.db
          .query("UPDATE project SET workflow_contract_tier = ?, updated_at = ? WHERE project_id = ?")
          .run(normalized.workflowContractTier, now, identity.projectId)
        const modulesSuffix =
          normalized.targetModules.length > 0 ? ` [target_modules: ${normalized.targetModules.join(", ")}]` : ""
        const rawDecisionSummary = normalized.summary
          ? `${normalized.summary}${modulesSuffix}`
          : normalized.targetModules.length > 0
            ? `Initialized workflow tier ${normalized.workflowContractTier}${modulesSuffix}`
            : null
        const decisionSummary = rawDecisionSummary
          ? scrubPortableText(rawDecisionSummary, { allowSecretOnly: true })
          : null
        if (decisionSummary) {
          const retroId = mintDecisionId(
            sha256Hex(`${identity.projectId}:workflow_init:${decisionSummary}`).slice(0, 12),
          )
          upsertRetrospectiveNote(deps.db, {
            retro_id: retroId,
            project_id: identity.projectId,
            kind: "decision",
            scope: "project",
            target_ref: ".",
            category: "workflow",
            summary: decisionSummary,
            evidence_ref: "",
            status: "active",
            created_at: now,
            updated_at: now,
          })
        }
        mintedId = identity.projectId
      }

      if (normalized.kind !== "receipt") {
        staleInvalidated = invalidateStaleReceiptsInTx(
          deps.db,
          identity.canonicalRoot,
          identity.projectId,
          liveHead,
        )
      }
    })

    const views = refreshEngineBProjectViews(
      deps.db,
      deps.homeDir,
      identity.projectId,
      identity.canonicalRoot,
      normalized.portable,
    )
    return {
      mintedId,
      staleInvalidated,
      synthesizedPatternId,
      portableSynced: views.portableExported,
      viewsUpdated: views.viewsWritten.length,
    }
  })

  return serializeBoundedPayload(
    {
      ok: true as const,
      kind: normalized.kind,
      id: result.mintedId,
      project_id: identity.projectId,
      portable_synced: result.portableSynced,
      views_updated: result.viewsUpdated,
      ...(normalized.kind === "workflow_init" && normalized.targetModules.length > 0
        ? { target_modules: normalized.targetModules }
        : {}),
      ...(result.staleInvalidated > 0 ? { stale_invalidated: result.staleInvalidated } : {}),
      ...(result.synthesizedPatternId ? { synthesized_pattern_id: result.synthesizedPatternId } : {}),
    },
    deps.maxTokens ?? RECORD_TOKEN_CEILING,
    [],
  )
}

export async function executeRecordTool(
  ctx: McpToolContext,
  args: Record<string, unknown>,
  repoOptions?: RepoResolutionOptions,
): Promise<Record<string, unknown>> {
  const ack = await executeRecordOperation(
    {
      db: ctx.db,
      homeDir: ctx.homeDir,
      runSerialWrite: ctx.runSerialWrite,
      ensureWatched: (repoRoot) => ctx.poller.ensureWatched(repoRoot),
      trackBackgroundTask: ctx.trackBackgroundTask,
      isStopping: ctx.isStopping,
      computeAsyncPatchIds: true,
      checkpointDriver: "hivemind-daemon",
      checkpointHarness: "mcp",
      clientRepoHeader: repoOptions?.clientRepoHeader,
      disallowImplicitCwd: repoOptions?.disallowImplicitCwd,
    },
    args as RawRecordRequestInput,
  )

  ctx.sse.publish("hubUpdated", {
    projectId: ack.project_id,
    kind: "record",
    recordKind: ack.kind,
    id: ack.id,
  })
  return ack
}
