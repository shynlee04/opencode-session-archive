import type { Database } from "bun:sqlite"
import { existsSync, lstatSync, readFileSync } from "node:fs"
import path from "node:path"
import {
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
  normalizeRepoPath,
  scrubPortableText,
  validateLearnedPatternChain,
  type CompactionEpochKind,
  type DevelopmentStage,
  type LearnedPatternCategory,
  type ReceiptOutcome,
  type RetrospectiveNoteScope,
  type VerificationReceiptRecord,
  type WorkUnitKind,
  type WorkUnitStatus,
  type WorkstreamKind,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import {
  assertPathContainedInRepo,
  computeCoveredPathsSha256,
  computeDirtyTreeDigest,
  inspectRepositoryGitIdentity,
  runStageADeterministicScan,
} from "../../git-intel/index.ts"
import {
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
import { propagateEcosystemStaleness } from "../../store/index.ts"
import type { SseBroker } from "./sse.ts"
import type { LocalEmbedder } from "./embedder.ts"

export const RECORD_TOKEN_CEILING = 300
const UNBORN_SHA = "0".repeat(40)

const VALID_RECORD_KINDS = new Set([
  "checkpoint",
  "decision",
  "pattern",
  "receipt",
  "retro",
  "work_unit",
  "workstream",
  "loop_gate",
  "workstream_reassign",
  "workflow_init",
])
const VALID_EXIT_GATES = new Set(["open", "passed", "failed", "blocked", "changes_requested", "uat_pending", "closed"])
const VALID_PREFLIGHT_GATES = new Set(["none", "pending", "passed", "failed", "waived"])
const VALID_STAGES = new Set([
  "intake",
  "research",
  "design",
  "spec",
  "implement",
  "review",
  "remediate",
  "verify",
  "commit",
  "uat",
  "closed",
])
const VALID_EPOCH_KINDS = new Set<CompactionEpochKind>(["auto", "manual", "checkpoint", "handoff"])
const VALID_SCOPES = new Set<RetrospectiveNoteScope>(["project", "module", "harness"])
const VALID_PATTERN_CATS = new Set<LearnedPatternCategory>(["pitfall", "build", "test", "contract", "tool_quirk"])
const VALID_OUTCOMES = new Set<ReceiptOutcome>(["pass", "fail", "timeout", "cancelled"])
const VALID_WU_KINDS = new Set<WorkUnitKind>(["epic", "milestone", "pr", "ticket", "branch_goal", "adhoc"])
const VALID_WS_KINDS = new Set<string>([
  "epic",
  "milestone",
  "pr",
  "ticket",
  "branch_goal",
  "adhoc",
  "investigation",
  "feature",
  "bug",
  "refactor",
])
const VALID_WU_STATUSES = new Set<WorkUnitStatus>([
  "discovered",
  "active",
  "blocked",
  "engineering_verified",
  "uat_pending",
  "done",
  "superseded",
])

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

  const category = inferPatternCategoryFromCommand(params.command)
  const patternId = mintPatternId(
    category,
    sha256Hex(`${params.projectId}:${validation.signature.errorSignatureHash}:${params.command}`).slice(0, 10),
  )
  upsertLearnedPattern(db, {
    pattern_id: patternId,
    project_id: params.projectId,
    module_id: null,
    category,
    trigger_glob: diff.files.length === 1 ? diff.files[0]! : "**/*",
    normalized_sig: validation.signature.normalizedSignature,
    symptom: validation.signature.symptomSummary,
    root_cause: `Resolved failure on ${params.command} (${validation.signature.errorClass})`,
    failing_receipt_id: prevSameCmd.receipt_id,
    repair_diff_summary: validation.repairDiffSummary,
    repair_commit_sha: newReceipt.git_head_sha !== UNBORN_SHA ? newReceipt.git_head_sha : null,
    passing_receipt_id: newReceipt.receipt_id,
    fix_rule: `Check ${diff.files.slice(0, 3).join(", ")} and re-run "${params.command}"`,
    occurrences: 1,
    last_seen_at: newReceipt.executed_at,
  })
  return patternId
}

export async function executeRecordTool(
  ctx: McpToolContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const repo = typeof args.repo === "string" ? args.repo.trim() : ""
  if (!repo) throw new ValidationError("hivemind_record requires non-empty repo path", "repo")
  const kind = typeof args.kind === "string" ? args.kind.trim() : ""
  if (!VALID_RECORD_KINDS.has(kind)) {
    throw new ValidationError(`Invalid record kind "${kind}"`, "kind")
  }
  const rawPayload = args.payload
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
    throw new ValidationError("hivemind_record payload must be an object", "payload")
  }
  const payload = rawPayload as Record<string, unknown>
  const workUnitId =
    typeof args.workstream_id === "string" && args.workstream_id.trim()
      ? args.workstream_id.trim()
      : typeof args.work_unit_id === "string" && args.work_unit_id.trim()
        ? args.work_unit_id.trim()
        : undefined
  const runIdArg = typeof args.run_id === "string" && args.run_id.trim() ? args.run_id.trim() : undefined
  const payloadRunId =
    typeof payload.run_id === "string" && payload.run_id.trim() ? payload.run_id.trim() : undefined
  const effectiveRunId = runIdArg ?? payloadRunId
  const explicitPortable = args.portable === true

  const identity = inspectRepositoryGitIdentity(repo)
  const trackedSet = listTrackedSet(identity.canonicalRoot)
  const liveHead = identity.headSha ?? UNBORN_SHA
  const now = Date.now()
  const digestForReceipt = kind === "receipt" ? await computeDirtyTreeDigest(identity.canonicalRoot) : null

  const assertScopedModuleId = (rawModuleId: unknown): string | null => {
    if (typeof rawModuleId !== "string" || !rawModuleId.trim()) return null
    const modId = rawModuleId.trim()
    const row = ctx.db
      .query("SELECT module_id FROM module_node WHERE module_id = ? AND project_id = ?")
      .get(modId, identity.projectId)
    if (!row) {
      throw new ValidationError(`Unknown module_id "${modId}" for project ${identity.projectId}`, "module_id")
    }
    return modId
  }

  const assertScopedReceiptId = (rawReceiptId: unknown, field: string): string | null => {
    if (typeof rawReceiptId !== "string" || !rawReceiptId.trim()) return null
    const rcptId = rawReceiptId.trim()
    const row = ctx.db
      .query("SELECT receipt_id FROM verification_receipt WHERE receipt_id = ? AND project_id = ?")
      .get(rcptId, identity.projectId)
    if (!row) {
      throw new ValidationError(`Unknown ${field} "${rcptId}" for project ${identity.projectId}`, field)
    }
    return rcptId
  }

  const result = await ctx.runSerialWrite(() => {
    const existingProj = ctx.db
      .query("SELECT project_id FROM project WHERE project_id = ?")
      .get(identity.projectId) as { project_id?: string } | null
    if (!existingProj?.project_id) {
      const scan = runStageADeterministicScan({
        repoRoot: identity.canonicalRoot,
        db: ctx.db,
        computeAsyncPatchIds: true,
        scheduleAsyncWrite: (fn) =>
          ctx.runSerialWrite(() => {
            if (ctx.isStopping?.()) return
            fn()
          }),
      })
      if (scan.pendingPatchIdPromise) {
        ctx.trackBackgroundTask?.(scan.pendingPatchIdPromise)
      }
      ctx.poller.ensureWatched(identity.canonicalRoot)
    }

    if (
      workUnitId &&
      kind !== "work_unit" &&
      kind !== "workstream" &&
      kind !== "workstream_reassign" &&
      !ctx.db
        .query("SELECT workstream_id FROM workstream WHERE workstream_id = ? AND project_id = ?")
        .get(workUnitId, identity.projectId)
    ) {
      throw new ValidationError(`Unknown work_unit_id "${workUnitId}" for project ${identity.projectId}`, "work_unit_id")
    }
    if (
      effectiveRunId &&
      !ctx.db
        .query("SELECT run_id FROM execution_run WHERE run_id = ? AND project_id = ?")
        .get(effectiveRunId, identity.projectId)
    ) {
      throw new ValidationError(`Unknown run_id "${effectiveRunId}" for project ${identity.projectId}`, "run_id")
    }

    let mintedId = ""
    let staleInvalidated = 0
    let synthesizedPatternId: string | null = null

    runImmediate(ctx.db, () => {
      if (kind === "decision" || kind === "retro") {
        const summary = String(payload.summary ?? "").trim()
        if (!summary) throw new ValidationError(`${kind} record requires non-empty summary`, "summary")
        const rawTarget = String(payload.target_ref ?? ".").trim() || "."
        const targetRef = rawTarget === "." ? "." : assertRepoPathValid(identity.canonicalRoot, trackedSet, rawTarget, "target_ref")
        const rawEvidence = String(payload.evidence_ref ?? "").trim()
        const evidenceRef = rawEvidence
          ? /^[0-9a-f]{7,40}$/i.test(rawEvidence)
            ? assertGitCommitValid(identity.canonicalRoot, rawEvidence, "evidence_ref")
            : assertRepoPathValid(identity.canonicalRoot, trackedSet, rawEvidence, "evidence_ref")
          : ""
        const scope = String(payload.scope ?? "project") as RetrospectiveNoteScope
        if (!VALID_SCOPES.has(scope)) throw new ValidationError(`Invalid scope "${scope}"`, "scope")
        const category = String(payload.category ?? (kind === "decision" ? "architecture" : "learning")).trim() || "architecture"
        const hash12 = sha256Hex(`${identity.projectId}:${kind}:${targetRef}:${summary}`).slice(0, 12)
        mintedId = kind === "decision" ? mintDecisionId(hash12) : mintRetroId(hash12)
        upsertRetrospectiveNote(ctx.db, {
          retro_id: mintedId,
          project_id: identity.projectId,
          kind: kind === "decision" ? "decision" : "retrospective",
          scope,
          target_ref: targetRef,
          category,
          summary,
          evidence_ref: evidenceRef,
          status: "active",
          updated_at: now,
        })
      } else if (kind === "checkpoint") {
        const summaryMd = String(payload.summary_md ?? payload.summary ?? "").trim()
        if (!summaryMd) throw new ValidationError("checkpoint record requires summary_md or summary", "summary_md")
        const touchedRaw = Array.isArray(payload.touched_paths) ? payload.touched_paths.map(String) : []
        const touchedPaths = touchedRaw.map((p, idx) =>
          assertRepoPathValid(identity.canonicalRoot, trackedSet, p, `touched_paths[${idx}]`),
        )
        const epKind = String(payload.kind ?? "checkpoint") as CompactionEpochKind
        if (!VALID_EPOCH_KINDS.has(epKind)) throw new ValidationError(`Invalid checkpoint kind "${epKind}"`, "kind")
        const gitHeadSha =
          typeof payload.git_head_sha === "string" && payload.git_head_sha.trim()
            ? assertGitCommitValid(identity.canonicalRoot, payload.git_head_sha, "git_head_sha")
            : liveHead

        let runId = effectiveRunId
        if (!runId) {
          const latestRun = ctx.db
            .query("SELECT run_id FROM execution_run WHERE project_id = ? ORDER BY last_event_at DESC LIMIT 1")
            .get(identity.projectId) as { run_id?: string } | null
          if (latestRun?.run_id) {
            runId = latestRun.run_id
          } else {
            runId = mintRunId("mcp", sha256Hex(`${identity.projectId}:mcp:${now}`).slice(0, 12))
            upsertExecutionRun(ctx.db, {
              run_id: runId,
              project_id: identity.projectId,
              work_unit_id: workUnitId ?? null,
              root_run_id: runId,
              parent_run_id: null,
              supersedes_run_id: null,
              depth: 0,
              harness: "mcp",
              driver: "hivemind-daemon",
              mode: "headless",
              role: "lead",
              model_ref: null,
              worktree_id: null,
              title: "MCP checkpoint run",
              status: "running",
              native_uri: `mcp://${identity.projectId}/${runId}`,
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
        const maxSeq = (
          ctx.db.query("SELECT COALESCE(MAX(seq), 0) AS max_seq FROM compaction_epoch WHERE run_id = ?").get(runId) as {
            max_seq?: number
          } | null
        )?.max_seq ?? 0
        const nextSeq = Number(maxSeq) + 1
        mintedId = mintEpochId(runId, nextSeq)
        upsertCompactionEpoch(ctx.db, {
          epoch_id: mintedId,
          run_id: runId,
          project_id: identity.projectId,
          seq: nextSeq,
          kind: epKind,
          git_head_sha: gitHeadSha,
          worktree_tree_sha: typeof payload.worktree_tree_sha === "string" ? payload.worktree_tree_sha : gitHeadSha,
          summary_md: summaryMd,
          touched_paths_json: JSON.stringify(touchedPaths),
          decisions_json: JSON.stringify(Array.isArray(payload.decisions) ? payload.decisions.map(String) : []),
          open_blockers_json: JSON.stringify(Array.isArray(payload.open_blockers) ? payload.open_blockers.map(String) : []),
          raw_source_ref: typeof payload.raw_source_ref === "string" ? payload.raw_source_ref : null,
          created_at: now,
        })
      } else if (kind === "pattern") {
        const category = String(payload.category ?? "pitfall") as LearnedPatternCategory
        if (!VALID_PATTERN_CATS.has(category)) throw new ValidationError(`Invalid pattern category "${category}"`, "category")
        const symptom = String(payload.symptom ?? "").trim()
        const rootCause = String(payload.root_cause ?? "").trim()
        const fixRule = String(payload.fix_rule ?? "").trim()
        if (!symptom || !rootCause || !fixRule) {
          throw new ValidationError("pattern record requires symptom, root_cause, and fix_rule", "payload")
        }
        const repairSha =
          typeof payload.repair_commit_sha === "string" && payload.repair_commit_sha.trim()
            ? assertGitCommitValid(identity.canonicalRoot, payload.repair_commit_sha, "repair_commit_sha")
            : null
        const moduleId = assertScopedModuleId(payload.module_id)
        const failingReceiptId = assertScopedReceiptId(payload.failing_receipt_id, "failing_receipt_id")
        const passingReceiptId = assertScopedReceiptId(payload.passing_receipt_id, "passing_receipt_id")
        const sig = String(payload.normalized_sig ?? normalizeErrorSignature(symptom).normalizedSignature)
        mintedId = mintPatternId(category, sha256Hex(`${identity.projectId}:${category}:${sig}:${fixRule}`).slice(0, 10))
        upsertLearnedPattern(ctx.db, {
          pattern_id: mintedId,
          project_id: identity.projectId,
          module_id: moduleId,
          category,
          trigger_glob: String(payload.trigger_glob ?? "**/*"),
          normalized_sig: sig,
          symptom,
          root_cause: rootCause,
          failing_receipt_id: failingReceiptId,
          repair_diff_summary: String(payload.repair_diff_summary ?? ""),
          repair_commit_sha: repairSha,
          passing_receipt_id: passingReceiptId,
          fix_rule: fixRule,
          occurrences: typeof payload.occurrences === "number" ? Math.max(1, Math.trunc(payload.occurrences)) : 1,
          last_seen_at: now,
        })
      } else if (kind === "receipt") {
        const command = String(payload.command ?? "").trim()
        if (!command) throw new ValidationError("receipt record requires command", "command")
        const exitCode = typeof payload.exit_code === "number" ? Math.trunc(payload.exit_code) : 0
        const outcome = String(payload.outcome ?? (exitCode === 0 ? "pass" : "fail")) as ReceiptOutcome
        if (!VALID_OUTCOMES.has(outcome)) throw new ValidationError(`Invalid receipt outcome "${outcome}"`, "outcome")
        const gitHeadSha =
          typeof payload.git_head_sha === "string" && payload.git_head_sha.trim()
            ? assertGitCommitValid(identity.canonicalRoot, payload.git_head_sha, "git_head_sha")
            : (digestForReceipt?.headSha ?? liveHead)
        const coveredRaw = Array.isArray(payload.covered_paths) ? payload.covered_paths.map(String) : []
        const validatedCovered = coveredRaw.map((p, idx) =>
          assertRepoPathValid(identity.canonicalRoot, trackedSet, p, `covered_paths[${idx}]`),
        )
        const moduleId = assertScopedModuleId(payload.module_id)
        const coveredSha = computeCoveredPathsSha256(identity.canonicalRoot, validatedCovered)
        const dirtyDigest =
          typeof payload.dirty_tree_digest === "string" && payload.dirty_tree_digest.trim()
            ? payload.dirty_tree_digest.trim()
            : digestForReceipt!.dirtyTreeDigest
        const rawOutputExcerpt = String(payload.output_excerpt ?? "")
        const scrubbedFullOutput = scrubPortableText(rawOutputExcerpt, { allowSecretOnly: true })
        const outputExcerpt = scrubbedFullOutput.slice(0, 800)
        const scrubbedCommand = scrubPortableText(command, { allowSecretOnly: true })
        const rawExplicitErrorSig =
          typeof payload.error_sig_normalized === "string" && payload.error_sig_normalized.trim().length > 0
            ? payload.error_sig_normalized.trim()
            : null
        const errorSig =
          outcome === "pass"
            ? null
            : rawExplicitErrorSig !== null
              ? scrubPortableText(rawExplicitErrorSig, { allowSecretOnly: true })
              : normalizeErrorSignature(scrubbedFullOutput || scrubbedCommand).normalizedSignature

        const prevSameCmdRaw = ctx.db
          .query("SELECT * FROM verification_receipt WHERE project_id = ? AND command = ? ORDER BY completed_at DESC LIMIT 1")
          .get(identity.projectId, command) as Record<string, unknown> | null
        const prevSameCmd: VerificationReceiptRecord | null = prevSameCmdRaw
          ? {
              ...(prevSameCmdRaw as unknown as VerificationReceiptRecord),
              work_unit_id: (prevSameCmdRaw.workstream_id as string | null | undefined) ?? null,
              executed_at: Number(prevSameCmdRaw.completed_at ?? prevSameCmdRaw.executed_at ?? 0),
            }
          : null

        staleInvalidated = invalidateStaleReceiptsInTx(
          ctx.db,
          identity.canonicalRoot,
          identity.projectId,
          gitHeadSha,
          dirtyDigest,
          command,
        )

        mintedId = mintReceiptId(sha256Hex(`${identity.projectId}:${command}:${gitHeadSha}:${dirtyDigest}:${now}`).slice(0, 12))
        const newReceipt: VerificationReceiptRecord = {
          receipt_id: mintedId,
          project_id: identity.projectId,
          work_unit_id: workUnitId ?? null,
          run_id: effectiveRunId ?? null,
          module_id: moduleId,
          command,
          exit_code: exitCode,
          outcome,
          git_head_sha: gitHeadSha,
          dirty_tree_digest: dirtyDigest,
          covered_paths_sha256_json: JSON.stringify(coveredSha),
          duration_ms: typeof payload.duration_ms === "number" ? Math.max(0, Math.trunc(payload.duration_ms)) : 0,
          error_sig_normalized: errorSig,
          output_excerpt: outputExcerpt,
          origin: payload.origin === "hook" || payload.origin === "ci" ? payload.origin : "cli",
          executed_at: now,
          is_stale: 0,
        }
        upsertVerificationReceipt(ctx.db, newReceipt)
        synthesizedPatternId = synthesizePatternFromChainInTx(ctx.db, {
          canonicalRoot: identity.canonicalRoot,
          projectId: identity.projectId,
          branch: identity.defaultBranch,
          command,
          prevSameCmd,
          newReceipt,
          dirtyFiles: digestForReceipt?.dirtyFiles ?? [],
        })
      } else if (kind === "work_unit" || kind === "workstream") {
        const title = String(payload.title ?? payload.goal_summary ?? "").trim()
        if (!title) throw new ValidationError(`${kind} record requires non-empty title or goal_summary`, "title")
        const rawSlug = String(payload.slug ?? "").trim() || title
        const cleanSlug = rawSlug
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, "-")
          .replace(/-{2,}/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 48)
          .replace(/-+$/g, "")
        if (!cleanSlug) throw new ValidationError(`${kind} slug must contain alphanumeric characters`, "slug")
        const wuKindRaw = String(payload.kind ?? "ticket").trim()
        const isWs =
          kind === "workstream" ||
          String(payload.workstream_id ?? payload.work_unit_id ?? workUnitId ?? "").startsWith("ws_")
        if (isWs ? !VALID_WS_KINDS.has(wuKindRaw) : !VALID_WU_KINDS.has(wuKindRaw as WorkUnitKind)) {
          throw new ValidationError(`Invalid ${kind} kind "${wuKindRaw}"`, "kind")
        }
        const wuKind = wuKindRaw as WorkUnitKind
        const wuStatus = String(payload.status ?? "active") as WorkUnitStatus
        if (!VALID_WU_STATUSES.has(wuStatus)) {
          throw new ValidationError(`Invalid ${kind} status "${wuStatus}"`, "status")
        }
        const reqStage = typeof payload.current_stage === "string" ? payload.current_stage.trim() : "implement"
        if (!VALID_STAGES.has(reqStage)) {
          throw new ValidationError(`Invalid workstream current_stage "${reqStage}"`, "current_stage")
        }
        const branchRaw = payload.branch ?? payload.branch_name
        const branch =
          typeof branchRaw === "string" && branchRaw.trim() ? branchRaw.trim() : identity.defaultBranch
        const baseCommitSha =
          typeof payload.base_commit_sha === "string" && payload.base_commit_sha.trim()
            ? assertGitCommitValid(identity.canonicalRoot, payload.base_commit_sha, "base_commit_sha")
            : null
        const latestCommitSha =
          typeof payload.latest_commit_sha === "string" && payload.latest_commit_sha.trim()
            ? assertGitCommitValid(identity.canonicalRoot, payload.latest_commit_sha, "latest_commit_sha")
            : identity.headSha
        const targetModules = Array.isArray(payload.target_modules)
          ? payload.target_modules.map((m) => String(m).trim()).filter(Boolean)
          : []
        const requestedId =
          workUnitId ??
          (typeof payload.workstream_id === "string" && payload.workstream_id.trim()
            ? payload.workstream_id.trim()
            : typeof payload.work_unit_id === "string" && payload.work_unit_id.trim()
              ? payload.work_unit_id.trim()
              : undefined)
        const existingBySlug = ctx.db
          .query("SELECT workstream_id FROM workstream WHERE project_id = ? AND slug = ?")
          .get(identity.projectId, cleanSlug) as { workstream_id: string } | null
        if (requestedId) {
          if (!/^w(?:u|s)_[a-z0-9-]+_[0-9a-f]{8}$/.test(requestedId)) {
            throw new ValidationError(`Invalid work_unit_id "${requestedId}"`, "work_unit_id")
          }
          const ownerRow = ctx.db
            .query("SELECT project_id FROM workstream WHERE workstream_id = ?")
            .get(requestedId) as { project_id: string } | null
          if (ownerRow && ownerRow.project_id !== identity.projectId) {
            throw new ValidationError(
              `work_unit_id "${requestedId}" belongs to another project`,
              "work_unit_id",
            )
          }
          if (existingBySlug && existingBySlug.workstream_id !== requestedId) {
            throw new ValidationError(
              `slug "${cleanSlug}" already exists with work_unit_id "${existingBySlug.workstream_id}"`,
              "slug",
            )
          }
          mintedId = requestedId
        } else {
          mintedId =
            existingBySlug?.workstream_id ??
            (kind === "workstream"
              ? mintWorkstreamId(cleanSlug, sha256Hex(`${identity.projectId}:${cleanSlug}`).slice(0, 8))
              : mintWorkUnitId(cleanSlug, sha256Hex(`${identity.projectId}:${cleanSlug}`).slice(0, 8)))
        }
        if (kind === "workstream" || mintedId.startsWith("ws_")) {
          const parentWsId =
            typeof payload.parent_workstream_id === "string" && payload.parent_workstream_id.trim()
              ? payload.parent_workstream_id.trim()
              : null
          upsertWorkstream(ctx.db, {
            workstream_id: mintedId,
            project_id: identity.projectId,
            parent_workstream_id: parentWsId,
            slug: cleanSlug,
            title,
            kind: wuKind as WorkstreamKind,
            external_ref: typeof payload.external_ref === "string" && payload.external_ref.trim() ? payload.external_ref.trim() : null,
            current_stage: reqStage as DevelopmentStage,
            status: wuStatus,
            assignment_state: payload.assignment_state === "ambiguous" ? "ambiguous" : "confirmed",
            candidate_workstream_ids_json: "[]",
            branch,
            base_commit_sha: baseCommitSha,
            latest_commit_sha: latestCommitSha,
            target_modules_json: JSON.stringify(targetModules),
            staleness_verdict: "VALID",
            conflict_state: "NONE",
            started_at: now,
            ended_at: null,
            duration_ms: 0,
            last_active_at: now,
            updated_at: now,
          })
        } else {
          upsertWorkUnit(ctx.db, {
            work_unit_id: mintedId,
            project_id: identity.projectId,
            slug: cleanSlug,
            title,
            kind: wuKind,
            external_ref: typeof payload.external_ref === "string" && payload.external_ref.trim() ? payload.external_ref.trim() : null,
            status: wuStatus,
            branch,
            base_commit_sha: baseCommitSha,
            latest_commit_sha: latestCommitSha,
            target_modules_json: JSON.stringify(targetModules),
            updated_at: now,
          })
        }
      } else if (kind === "loop_gate") {
        const requestedLoopId = String(payload.workflow_loop_id ?? "").trim()
        const targetLoop = requestedLoopId
          ? (ctx.db
              .query("SELECT * FROM workflow_loop WHERE workflow_loop_id = ? AND project_id = ?")
              .get(requestedLoopId, identity.projectId) as Record<string, unknown> | null)
          : effectiveRunId
            ? (ctx.db
                .query("SELECT * FROM workflow_loop WHERE primary_run_id = ? AND project_id = ? ORDER BY started_at DESC LIMIT 1")
                .get(effectiveRunId, identity.projectId) as Record<string, unknown> | null)
            : workUnitId
              ? (ctx.db
                  .query("SELECT * FROM workflow_loop WHERE workstream_id = ? AND project_id = ? ORDER BY started_at DESC LIMIT 1")
                  .get(workUnitId, identity.projectId) as Record<string, unknown> | null)
              : null
        if (!targetLoop) {
          throw new ValidationError("loop_gate requires a valid workflow_loop_id, run_id, or workstream_id", "workflow_loop_id")
        }
        const nextExit = String(payload.exit_gate_status ?? targetLoop.exit_gate_status ?? "passed").trim()
        if (!VALID_EXIT_GATES.has(nextExit)) {
          throw new ValidationError(`Invalid exit_gate_status "${nextExit}"`, "exit_gate_status")
        }
        const nextPre = String(payload.preflight_gate_status ?? targetLoop.preflight_gate_status ?? "none").trim()
        if (!VALID_PREFLIGHT_GATES.has(nextPre)) {
          throw new ValidationError(`Invalid preflight_gate_status "${nextPre}"`, "preflight_gate_status")
        }
        const startedAt = Number(targetLoop.started_at ?? now)
        const terminal = nextExit === "passed" || nextExit === "failed" || nextExit === "closed"
        const endedAt = terminal ? Number(targetLoop.ended_at ?? now) : (targetLoop.ended_at as number | null)
        const durationMs = endedAt ? Math.max(0, endedAt - startedAt) : Number(targetLoop.duration_ms ?? 0)
        const nextKind =
          typeof payload.next_recommended_loop_kind === "string"
            ? payload.next_recommended_loop_kind.trim() || null
            : (targetLoop.next_recommended_loop_kind as string | null)
        const nextTarget =
          typeof payload.next_continuation_target === "string"
            ? payload.next_continuation_target.trim() || null
            : (targetLoop.next_continuation_target as string | null)
        ctx.db
          .query(
            "UPDATE workflow_loop SET exit_gate_status = ?, preflight_gate_status = ?, ended_at = ?, duration_ms = ?, next_recommended_loop_kind = ?, next_continuation_target = ?, updated_at = ? WHERE workflow_loop_id = ?",
          )
          .run(nextExit, nextPre, endedAt, durationMs, nextKind, nextTarget, now, String(targetLoop.workflow_loop_id))
        propagateEcosystemStaleness(ctx.db, {
          projectId: identity.projectId,
          currentHeadSha: liveHead === UNBORN_SHA ? null : liveHead,
          respectRejectPivots: true,
          persist: true,
        })
        mintedId = String(targetLoop.workflow_loop_id)
      } else if (kind === "workstream_reassign") {
        const targetRunId =
          effectiveRunId ||
          (typeof payload.run_id === "string" && payload.run_id.trim() ? payload.run_id.trim() : "")
        const targetWsId =
          workUnitId ||
          (typeof payload.workstream_id === "string" && payload.workstream_id.trim() ? payload.workstream_id.trim() : "") ||
          (typeof payload.work_unit_id === "string" && payload.work_unit_id.trim() ? payload.work_unit_id.trim() : "")
        if (!targetRunId || !targetWsId) {
          throw new ValidationError("workstream_reassign requires run_id and workstream_id", "workstream_id")
        }
        const reassigned = reassignWorkstreamInTx(ctx.db, ctx.homeDir, {
          projectId: identity.projectId,
          runId: targetRunId,
          workstreamId: targetWsId,
        })
        mintedId = reassigned.workstream_id
      } else if (kind === "workflow_init") {
        const rawTier = String(payload.workflow_contract_tier ?? payload.tier ?? "1_standardized").trim()
        const tier = rawTier === "0_default" ? "0_default" : "1_standardized"
        ctx.db
          .query("UPDATE project SET workflow_contract_tier = ?, updated_at = ? WHERE project_id = ?")
          .run(tier, now, identity.projectId)
        if (typeof payload.summary === "string" && payload.summary.trim()) {
          const summary = payload.summary.trim()
          const retroId = mintDecisionId(sha256Hex(`${identity.projectId}:workflow_init:${summary}`).slice(0, 12))
          upsertRetrospectiveNote(ctx.db, {
            retro_id: retroId,
            project_id: identity.projectId,
            kind: "decision",
            scope: "project",
            target_ref: ".",
            category: "workflow",
            summary,
            evidence_ref: "",
            status: "active",
            created_at: now,
            updated_at: now,
          })
        }
        mintedId = identity.projectId
      }

      if (kind !== "receipt") {
        staleInvalidated = invalidateStaleReceiptsInTx(
          ctx.db,
          identity.canonicalRoot,
          identity.projectId,
          liveHead,
        )
      }
    })

    const views = refreshEngineBProjectViews(ctx.db, ctx.homeDir, identity.projectId, identity.canonicalRoot, explicitPortable)
    return {
      mintedId,
      staleInvalidated,
      synthesizedPatternId,
      portableSynced: views.portableExported,
      viewsUpdated: views.viewsWritten.length,
    }
  })

  ctx.sse.publish("hubUpdated", {
    projectId: identity.projectId,
    kind: "record",
    recordKind: kind,
    id: result.mintedId,
  })

  return serializeBoundedPayload(
    {
      ok: true,
      kind,
      id: result.mintedId,
      project_id: identity.projectId,
      portable_synced: result.portableSynced,
      views_updated: result.viewsUpdated,
      ...(result.staleInvalidated > 0 ? { stale_invalidated: result.staleInvalidated } : {}),
      ...(result.synthesizedPatternId ? { synthesized_pattern_id: result.synthesizedPatternId } : {}),
    },
    RECORD_TOKEN_CEILING,
    [],
  )
}
