import { existsSync } from "node:fs"
import {
  ValidationError,
  mintDecisionId,
  mintEpochId,
  mintPatternId,
  mintReceiptId,
  mintRetroId,
  mintRunId,
  mintWorkUnitId,
  mintWorkstreamId,
  normalizeErrorSignature,
  scrubPortableText,
  type CompactionEpochKind,
  type LearnedPatternCategory,
  type ReceiptOutcome,
  type RetrospectiveNoteScope,
  type VerificationReceiptRecord,
  type WorkUnitKind,
  type WorkUnitStatus,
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
  propagateEcosystemStaleness,
  resolveHivemindHome,
  resolveVectorDbPath,
  runImmediate,
  upsertCompactionEpoch,
  upsertExecutionRun,
  upsertLearnedPattern,
  upsertRetrospectiveNote,
  upsertVerificationReceipt,
  upsertWorkUnit,
  upsertWorkstream,
} from "../../store/index.ts"
import { callMcpTool, discoverDaemon, fetchDaemonApi } from "../../daemon/client.ts"
import {
  assertGitCommitValid,
  assertRepoPathValid,
  closeDaemonVectorDb,
  enqueueProjectMemoryChunks,
  getOrOpenDaemonVectorDb,
  invalidateStaleReceiptsInTx,
  listTrackedSet,
  synthesizePatternFromChainInTx,
} from "../../daemon/index.ts"
import { isPortableEnabled, refreshProjectViews } from "./commands-init.ts"
import type { ParsedCliArgs } from "./parse.ts"
import { RECORD_TOKEN_CEILING, clampTokenBudget, serializeBudgetedJson, type CliCommandOutcome } from "./render.ts"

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
const VALID_EPOCH_KINDS = new Set<CompactionEpochKind>(["auto", "manual", "checkpoint", "handoff"])
const VALID_SCOPES = new Set<RetrospectiveNoteScope>(["project", "module", "harness"])
const VALID_PATTERN_CATS = new Set<LearnedPatternCategory>(["pitfall", "build", "test", "contract", "tool_quirk"])
const VALID_OUTCOMES = new Set<ReceiptOutcome>(["pass", "fail", "timeout", "cancelled"])
const VALID_WU_KINDS = new Set<WorkUnitKind>(["epic", "milestone", "pr", "ticket", "branch_goal", "adhoc"])
const VALID_WU_STATUSES = new Set<WorkUnitStatus>([
  "discovered",
  "active",
  "blocked",
  "engineering_verified",
  "uat_pending",
  "done",
  "superseded",
])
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
  workUnitId: string | undefined,
  runId: string | undefined,
  skipWorkUnitLookup = false,
): void {
  if (workUnitId && !skipWorkUnitLookup) {
    const row = db
      .query("SELECT workstream_id FROM workstream WHERE workstream_id = ? AND project_id = ?")
      .get(workUnitId, projectId)
    if (!row) throw new ValidationError(`Unknown work_unit_id "${workUnitId}" for project ${projectId}`, "work_unit_id")
  }
  if (runId) {
    const row = db
      .query("SELECT run_id FROM execution_run WHERE run_id = ? AND project_id = ?")
      .get(runId, projectId)
    if (!row) throw new ValidationError(`Unknown run_id "${runId}" for project ${projectId}`, "run_id")
  }
}

function assertScopedModuleId(
  db: ReturnType<typeof openControlPlaneStore>,
  projectId: string,
  rawModuleId: unknown,
): string | null {
  if (typeof rawModuleId !== "string" || !rawModuleId.trim()) return null
  const modId = rawModuleId.trim()
  const row = db
    .query("SELECT module_id FROM module_node WHERE module_id = ? AND project_id = ?")
    .get(modId, projectId)
  if (!row) throw new ValidationError(`Unknown module_id "${modId}" for project ${projectId}`, "module_id")
  return modId
}

function assertScopedReceiptId(
  db: ReturnType<typeof openControlPlaneStore>,
  projectId: string,
  rawReceiptId: unknown,
  field: string,
): string | null {
  if (typeof rawReceiptId !== "string" || !rawReceiptId.trim()) return null
  const rcptId = rawReceiptId.trim()
  const row = db
    .query("SELECT receipt_id FROM verification_receipt WHERE receipt_id = ? AND project_id = ?")
    .get(rcptId, projectId)
  if (!row) throw new ValidationError(`Unknown ${field} "${rcptId}" for project ${projectId}`, field)
  return rcptId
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
  if (!kind || !VALID_RECORD_KINDS.has(kind)) {
    throw new ValidationError(
      `record requires --kind <checkpoint|decision|pattern|receipt|retro|work_unit|workstream|loop_gate|workstream_reassign|workflow_init> (got "${kind ?? ""}")`,
      "--kind",
    )
  }

  const homeDir = resolveHivemindHome(args.hivemindHome ?? homeDirInput)
  const identity = inspectRepositoryGitIdentity(args.repo)
  const trackedSet = listTrackedSet(identity.canonicalRoot)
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

  const now = Date.now()
  const liveHead = identity.headSha ?? UNBORN_SHA
  const portable = isPortableEnabled(identity.canonicalRoot, args.portable)

  const liveDaemon = await discoverDaemon({ homeDir, timeoutMs: 1000 })
  if (liveDaemon) {
    const mergedPayload: Record<string, unknown> = {
      ...rawPayload,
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
        ...(args.workUnitId ? { work_unit_id: args.workUnitId } : {}),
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

  const payloadRunId =
    typeof rawPayload.run_id === "string" && rawPayload.run_id.trim() ? rawPayload.run_id.trim() : undefined
  const effectiveRunId = args.runId ?? payloadRunId
  const digestForReceipt =
    kind === "receipt" ? await computeDirtyTreeDigest(identity.canonicalRoot, { includeUntracked: true }) : null

  const db = openControlPlaneStore({ homeDir })
  try {
    ensureProjectInDb(db, identity.canonicalRoot, identity.projectId)
    assertScopedOptionalFks(
      db,
      identity.projectId,
      args.workUnitId,
      effectiveRunId,
      kind === "work_unit" || kind === "workstream" || kind === "workstream_reassign",
    )

    let mintedId = ""
    let staleInvalidated = 0
    let synthesizedPatternId: string | null = null

    runImmediate(db, () => {
      if (kind === "decision" || kind === "retro") {
        const summary = String(rawPayload.summary ?? args.summary ?? "").trim()
        if (!summary) throw new ValidationError(`${kind} record requires non-empty summary`, "summary")
        const rawTarget = String(rawPayload.target_ref ?? args.target ?? ".").trim() || "."
        const targetRef = rawTarget === "." ? "." : assertRepoPathValid(identity.canonicalRoot, trackedSet, rawTarget, "target_ref")
        const rawEvidence = String(rawPayload.evidence_ref ?? args.evidence ?? "").trim()
        let evidenceRef = ""
        if (rawEvidence) {
          evidenceRef = /^[0-9a-f]{7,40}$/i.test(rawEvidence)
            ? assertGitCommitValid(identity.canonicalRoot, rawEvidence, "evidence_ref")
            : assertRepoPathValid(identity.canonicalRoot, trackedSet, rawEvidence, "evidence_ref")
        }
        const scopeRaw = String(rawPayload.scope ?? args.scope ?? "project") as RetrospectiveNoteScope
        if (!VALID_SCOPES.has(scopeRaw)) throw new ValidationError(`Invalid scope "${scopeRaw}"`, "scope")
        const category = String(rawPayload.category ?? args.category ?? (kind === "decision" ? "architecture" : "learning")).trim() || "architecture"
        const hash12 = sha256Hex(`${identity.projectId}:${kind}:${targetRef}:${summary}`).slice(0, 12)
        mintedId = kind === "decision" ? mintDecisionId(hash12) : mintRetroId(hash12)
        upsertRetrospectiveNote(db, {
          retro_id: mintedId,
          project_id: identity.projectId,
          kind: kind === "decision" ? "decision" : "retrospective",
          scope: scopeRaw,
          target_ref: targetRef,
          category,
          summary,
          evidence_ref: evidenceRef,
          status: "active",
          updated_at: now,
        })
      } else if (kind === "checkpoint") {
        const summaryMd = String(rawPayload.summary_md ?? rawPayload.summary ?? args.summary ?? "").trim()
        if (!summaryMd) throw new ValidationError("checkpoint record requires summary_md or summary", "summary_md")
        const touchedRaw = Array.isArray(rawPayload.touched_paths) ? rawPayload.touched_paths.map(String) : []
        const touchedPaths = touchedRaw.map((p, idx) =>
          assertRepoPathValid(identity.canonicalRoot, trackedSet, p, `touched_paths[${idx}]`),
        )
        const epKindRaw = String(rawPayload.kind ?? "checkpoint") as CompactionEpochKind
        if (!VALID_EPOCH_KINDS.has(epKindRaw)) throw new ValidationError(`Invalid checkpoint kind "${epKindRaw}"`, "kind")
        const gitHeadSha = typeof rawPayload.git_head_sha === "string" && rawPayload.git_head_sha.trim()
          ? assertGitCommitValid(identity.canonicalRoot, rawPayload.git_head_sha, "git_head_sha")
          : liveHead

        let runId = effectiveRunId
        if (!runId) {
          const existingRun = db
            .query("SELECT run_id FROM execution_run WHERE project_id = ? ORDER BY last_event_at DESC LIMIT 1")
            .get(identity.projectId) as { run_id?: string } | null
          if (existingRun?.run_id) {
            runId = existingRun.run_id
          } else {
            runId = mintRunId("cli", sha256Hex(`${identity.projectId}:cli:${now}`).slice(0, 12))
            upsertExecutionRun(db, {
              run_id: runId,
              project_id: identity.projectId,
              work_unit_id: args.workUnitId ?? null,
              root_run_id: runId,
              parent_run_id: null,
              supersedes_run_id: null,
              depth: 0,
              harness: "cli",
              driver: "hivemind-cli",
              mode: "headless",
              role: "lead",
              model_ref: null,
              worktree_id: null,
              title: "CLI checkpoint run",
              status: "running",
              native_uri: `cli://${identity.projectId}/${runId}`,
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

        const maxSeqRow = db
          .query("SELECT COALESCE(MAX(seq), 0) AS max_seq FROM compaction_epoch WHERE run_id = ?")
          .get(runId) as { max_seq?: number } | null
        const nextSeq = Number(maxSeqRow?.max_seq ?? 0) + 1
        mintedId = mintEpochId(runId, nextSeq)
        const decisionsArr = Array.isArray(rawPayload.decisions) ? rawPayload.decisions.map(String) : []
        const blockersArr = Array.isArray(rawPayload.open_blockers) ? rawPayload.open_blockers.map(String) : []
        upsertCompactionEpoch(db, {
          epoch_id: mintedId,
          run_id: runId,
          project_id: identity.projectId,
          seq: nextSeq,
          kind: epKindRaw,
          git_head_sha: gitHeadSha,
          worktree_tree_sha: typeof rawPayload.worktree_tree_sha === "string" ? rawPayload.worktree_tree_sha : gitHeadSha,
          summary_md: summaryMd,
          touched_paths_json: JSON.stringify(touchedPaths),
          decisions_json: JSON.stringify(decisionsArr),
          open_blockers_json: JSON.stringify(blockersArr),
          raw_source_ref: typeof rawPayload.raw_source_ref === "string" ? rawPayload.raw_source_ref : null,
          created_at: now,
        })
      } else if (kind === "pattern") {
        const category = String(rawPayload.category ?? args.category ?? "pitfall") as LearnedPatternCategory
        if (!VALID_PATTERN_CATS.has(category)) throw new ValidationError(`Invalid pattern category "${category}"`, "category")
        const symptom = String(rawPayload.symptom ?? args.summary ?? "").trim()
        const rootCause = String(rawPayload.root_cause ?? "").trim()
        const fixRule = String(rawPayload.fix_rule ?? "").trim()
        if (!symptom || !rootCause || !fixRule) {
          throw new ValidationError("pattern record requires symptom, root_cause, and fix_rule", "payload")
        }
        const repairSha = typeof rawPayload.repair_commit_sha === "string" && rawPayload.repair_commit_sha.trim()
          ? assertGitCommitValid(identity.canonicalRoot, rawPayload.repair_commit_sha, "repair_commit_sha")
          : null
        const moduleId = assertScopedModuleId(db, identity.projectId, rawPayload.module_id)
        const failingReceiptId = assertScopedReceiptId(db, identity.projectId, rawPayload.failing_receipt_id, "failing_receipt_id")
        const passingReceiptId = assertScopedReceiptId(db, identity.projectId, rawPayload.passing_receipt_id, "passing_receipt_id")
        const sig = String(rawPayload.normalized_sig ?? normalizeErrorSignature(symptom).normalizedSignature)
        mintedId = mintPatternId(category, sha256Hex(`${identity.projectId}:${category}:${sig}:${fixRule}`).slice(0, 10))
        upsertLearnedPattern(db, {
          pattern_id: mintedId,
          project_id: identity.projectId,
          module_id: moduleId,
          category,
          trigger_glob: String(rawPayload.trigger_glob ?? "**/*"),
          normalized_sig: sig,
          symptom,
          root_cause: rootCause,
          failing_receipt_id: failingReceiptId,
          repair_diff_summary: String(rawPayload.repair_diff_summary ?? ""),
          repair_commit_sha: repairSha,
          passing_receipt_id: passingReceiptId,
          fix_rule: fixRule,
          occurrences: typeof rawPayload.occurrences === "number" ? Math.max(1, Math.trunc(rawPayload.occurrences)) : 1,
          last_seen_at: now,
        })
      } else if (kind === "receipt") {
        const command = String(rawPayload.command ?? args.commandStr ?? "").trim()
        if (!command) throw new ValidationError("receipt record requires command", "command")
        const exitCode = typeof rawPayload.exit_code === "number" ? Math.trunc(rawPayload.exit_code) : (args.exitCode ?? 0)
        const outcome = String(rawPayload.outcome ?? args.outcome ?? (exitCode === 0 ? "pass" : "fail")) as ReceiptOutcome
        if (!VALID_OUTCOMES.has(outcome)) throw new ValidationError(`Invalid receipt outcome "${outcome}"`, "outcome")
        const gitHeadSha = typeof rawPayload.git_head_sha === "string" && rawPayload.git_head_sha.trim()
          ? assertGitCommitValid(identity.canonicalRoot, rawPayload.git_head_sha, "git_head_sha")
          : (digestForReceipt?.headSha ?? liveHead)
        const coveredRaw = Array.isArray(rawPayload.covered_paths)
          ? rawPayload.covered_paths.map(String)
          : [...args.coveredPaths]
        const validatedCovered = coveredRaw.map((p, idx) =>
          assertRepoPathValid(identity.canonicalRoot, trackedSet, p, `covered_paths[${idx}]`),
        )
        const moduleId = assertScopedModuleId(db, identity.projectId, rawPayload.module_id)
        const coveredSha = computeCoveredPathsSha256(identity.canonicalRoot, validatedCovered)
        const dirtyDigest = typeof rawPayload.dirty_tree_digest === "string" && rawPayload.dirty_tree_digest.trim()
          ? rawPayload.dirty_tree_digest.trim()
          : digestForReceipt!.dirtyTreeDigest
        const rawOutput = String(rawPayload.output_excerpt ?? args.outputText ?? "")
        const scrubbedOutput = scrubPortableText(rawOutput.slice(0, 4096), { allowSecretOnly: true })
        const outputExcerpt = scrubbedOutput.slice(0, 800)
        const rawExplicitSig =
          typeof rawPayload.error_sig_normalized === "string" && rawPayload.error_sig_normalized.trim().length > 0
            ? rawPayload.error_sig_normalized
            : null
        const errorSig =
          outcome === "pass"
            ? null
            : rawExplicitSig !== null
              ? scrubPortableText(rawExplicitSig, { allowSecretOnly: true })
              : normalizeErrorSignature(scrubbedOutput || scrubPortableText(command, { allowSecretOnly: true }))
                  .normalizedSignature
        mintedId = mintReceiptId(sha256Hex(`${identity.projectId}:${command}:${gitHeadSha}:${dirtyDigest}:${now}`).slice(0, 12))
        const newReceipt: VerificationReceiptRecord = {
          receipt_id: mintedId,
          project_id: identity.projectId,
          work_unit_id: args.workUnitId ?? null,
          run_id: effectiveRunId ?? null,
          module_id: moduleId,
          command,
          exit_code: exitCode,
          outcome,
          git_head_sha: gitHeadSha,
          dirty_tree_digest: dirtyDigest,
          covered_paths_sha256_json: JSON.stringify(coveredSha),
          duration_ms: typeof rawPayload.duration_ms === "number" ? Math.max(0, Math.trunc(rawPayload.duration_ms)) : 0,
          error_sig_normalized: errorSig,
          output_excerpt: outputExcerpt,
          origin: rawPayload.origin === "hook" || rawPayload.origin === "ci" ? rawPayload.origin : "cli",
          executed_at: now,
          is_stale: 0,
        }
        const persisted = persistReceiptWithPatternInTx(db, {
          canonicalRoot: identity.canonicalRoot,
          projectId: identity.projectId,
          branch: currentBranchName(identity.canonicalRoot),
          newReceipt,
          dirtyFiles: digestForReceipt?.dirtyFiles ?? [],
        })
        staleInvalidated = persisted.staleInvalidated
        synthesizedPatternId = persisted.synthesizedPatternId
      } else if (kind === "work_unit" || kind === "workstream") {
        const title = String(rawPayload.title ?? rawPayload.goal_summary ?? args.summary ?? "").trim()
        if (!title) throw new ValidationError(`${kind} record requires non-empty title or goal_summary`, "title")
        const rawSlug = String(rawPayload.slug ?? "").trim() || title
        const cleanSlug = rawSlug
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, "-")
          .replace(/-{2,}/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 48)
          .replace(/-+$/g, "")
        if (!cleanSlug) throw new ValidationError(`${kind} slug must contain alphanumeric characters`, "slug")
        const wuKind = String(rawPayload.kind ?? "ticket") as WorkUnitKind
        if (!VALID_WU_KINDS.has(wuKind)) throw new ValidationError(`Invalid ${kind} kind "${wuKind}"`, "kind")
        const wuStatus = String(rawPayload.status ?? "active") as WorkUnitStatus
        if (!VALID_WU_STATUSES.has(wuStatus)) {
          throw new ValidationError(`Invalid ${kind} status "${wuStatus}"`, "status")
        }
        const branchRaw = rawPayload.branch ?? rawPayload.branch_name
        const branch =
          typeof branchRaw === "string" && branchRaw.trim() ? branchRaw.trim() : identity.defaultBranch
        const baseCommitSha =
          typeof rawPayload.base_commit_sha === "string" && rawPayload.base_commit_sha.trim()
            ? assertGitCommitValid(identity.canonicalRoot, rawPayload.base_commit_sha, "base_commit_sha")
            : null
        const latestCommitSha =
          typeof rawPayload.latest_commit_sha === "string" && rawPayload.latest_commit_sha.trim()
            ? assertGitCommitValid(identity.canonicalRoot, rawPayload.latest_commit_sha, "latest_commit_sha")
            : identity.headSha
        const targetModules = Array.isArray(rawPayload.target_modules)
          ? rawPayload.target_modules.map((m) => String(m).trim()).filter(Boolean)
          : []
        const requestedId =
          args.workUnitId ??
          (typeof rawPayload.workstream_id === "string" && rawPayload.workstream_id.trim()
            ? rawPayload.workstream_id.trim()
            : typeof rawPayload.work_unit_id === "string" && rawPayload.work_unit_id.trim()
              ? rawPayload.work_unit_id.trim()
              : undefined)
        const existingBySlug = db
          .query("SELECT workstream_id FROM workstream WHERE project_id = ? AND slug = ?")
          .get(identity.projectId, cleanSlug) as { workstream_id: string } | null
        if (requestedId) {
          if (!/^w(?:u|s)_[a-z0-9-]+_[0-9a-f]{8}$/.test(requestedId)) {
            throw new ValidationError(`Invalid work_unit_id "${requestedId}"`, "work_unit_id")
          }
          const ownerRow = db
            .query("SELECT project_id FROM workstream WHERE workstream_id = ?")
            .get(requestedId) as { project_id: string } | null
          if (ownerRow && ownerRow.project_id !== identity.projectId) {
            throw new ValidationError(`work_unit_id "${requestedId}" belongs to another project`, "work_unit_id")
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
          upsertWorkstream(db, {
            workstream_id: mintedId,
            project_id: identity.projectId,
            parent_workstream_id: null,
            slug: cleanSlug,
            title,
            kind: wuKind,
            external_ref:
              typeof rawPayload.external_ref === "string" && rawPayload.external_ref.trim()
                ? rawPayload.external_ref.trim()
                : null,
            current_stage: "implement",
            status: wuStatus,
            assignment_state: "confirmed",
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
          upsertWorkUnit(db, {
            work_unit_id: mintedId,
            project_id: identity.projectId,
            slug: cleanSlug,
            title,
            kind: wuKind,
            external_ref:
              typeof rawPayload.external_ref === "string" && rawPayload.external_ref.trim()
                ? rawPayload.external_ref.trim()
                : null,
            status: wuStatus,
            branch,
            base_commit_sha: baseCommitSha,
            latest_commit_sha: latestCommitSha,
            target_modules_json: JSON.stringify(targetModules),
            updated_at: now,
          })
        }
      } else if (kind === "loop_gate") {
        const reqLoopId = String(rawPayload.workflow_loop_id ?? "").trim()
        const target = reqLoopId
          ? (db.query("SELECT * FROM workflow_loop WHERE workflow_loop_id = ? AND project_id = ?").get(reqLoopId, identity.projectId) as Record<string, unknown> | null)
          : effectiveRunId
            ? (db.query("SELECT * FROM workflow_loop WHERE primary_run_id = ? AND project_id = ? ORDER BY started_at DESC LIMIT 1").get(effectiveRunId, identity.projectId) as Record<string, unknown> | null)
            : null
        if (!target) throw new ValidationError("loop_gate requires valid workflow_loop_id or run_id", "workflow_loop_id")
        const nextExit = String(rawPayload.exit_gate_status ?? target.exit_gate_status ?? "passed").trim()
        const nextPre = String(rawPayload.preflight_gate_status ?? target.preflight_gate_status ?? "none").trim()
        const endedAt = nextExit === "passed" || nextExit === "failed" || nextExit === "closed" ? now : (target.ended_at as number | null)
        db.query("UPDATE workflow_loop SET exit_gate_status = ?, preflight_gate_status = ?, ended_at = ?, updated_at = ? WHERE workflow_loop_id = ?").run(
          nextExit,
          nextPre,
          endedAt,
          now,
          String(target.workflow_loop_id),
        )
        propagateEcosystemStaleness(db, { projectId: identity.projectId, currentHeadSha: liveHead === UNBORN_SHA ? null : liveHead, respectRejectPivots: true, persist: true })
        mintedId = String(target.workflow_loop_id)
      } else if (kind === "workstream_reassign") {
        const targetRun = effectiveRunId || String(rawPayload.run_id ?? "").trim()
        const targetWs = args.workUnitId || args.workstreamId || String(rawPayload.workstream_id ?? rawPayload.work_unit_id ?? "").trim()
        if (!targetRun || !targetWs) throw new ValidationError("workstream_reassign requires run_id and workstream_id", "workstream_id")
        const ws = db.query("SELECT workstream_id, slug, current_stage FROM workstream WHERE workstream_id = ? AND project_id = ?").get(targetWs, identity.projectId) as { workstream_id: string; slug: string; current_stage: string } | null
        if (!ws) throw new ValidationError(`Unknown workstream_id "${targetWs}"`, "workstream_id")
        db.query("UPDATE execution_run SET workstream_id = ?, assignment_state = 'confirmed', candidate_workstream_ids_json = ? WHERE run_id = ?").run(ws.workstream_id, JSON.stringify([ws.workstream_id]), targetRun)
        db.query("UPDATE workflow_loop SET workstream_id = ?, updated_at = ? WHERE primary_run_id = ? AND project_id = ?").run(ws.workstream_id, now, targetRun, identity.projectId)
        propagateEcosystemStaleness(db, { projectId: identity.projectId, currentHeadSha: liveHead === UNBORN_SHA ? null : liveHead, respectRejectPivots: true, persist: true })
        mintedId = ws.workstream_id
      } else if (kind === "workflow_init") {
        const tier = String(rawPayload.workflow_contract_tier ?? rawPayload.tier ?? "1_standardized").trim() === "0_default" ? "0_default" : "1_standardized"
        db.query("UPDATE project SET workflow_contract_tier = ?, updated_at = ? WHERE project_id = ?").run(tier, now, identity.projectId)
        mintedId = identity.projectId
      }

      if (kind !== "receipt") {
        staleInvalidated = invalidateStaleReceiptsInTx(db, identity.canonicalRoot, identity.projectId, liveHead)
      }
    })

    const views = refreshProjectViews(db, homeDir, identity.projectId, identity.canonicalRoot, portable)
    if (existsSync(resolveVectorDbPath(homeDir))) {
      const vecDb = getOrOpenDaemonVectorDb(db, homeDir)
      enqueueProjectMemoryChunks(db, vecDb, identity.projectId)
      closeDaemonVectorDb(db)
    }

    const ackPayload: Record<string, unknown> = {
      ok: true,
      kind,
      id: mintedId,
      project_id: identity.projectId,
      portable_synced: views.portableExported,
      views_updated: views.viewsWritten.length,
      ...(staleInvalidated > 0 ? { stale_invalidated: staleInvalidated } : {}),
      ...(synthesizedPatternId ? { synthesized_pattern_id: synthesizedPatternId } : {}),
    }
    if (args.json) {
      const { json } = serializeBudgetedJson(ackPayload, maxTokens, [])
      return { exitCode: 0, stdout: json, stderr: "" }
    }
    return {
      exitCode: 0,
      stdout: `Recorded ${kind} ${mintedId} (${identity.projectId})${views.portableExported ? " [portable synced]" : ""}\n`,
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

export async function runVerifyCommand(args: ParsedCliArgs, homeDirInput?: string): Promise<CliCommandOutcome> {
  if (args.runCommand.length === 0) {
    throw new ValidationError("run requires a command after -- (e.g. hivemind run -- bun test)", "command")
  }
  const homeDir = resolveHivemindHome(args.hivemindHome ?? homeDirInput)
  const identity = inspectRepositoryGitIdentity(args.repo)
  const trackedSet = listTrackedSet(identity.canonicalRoot)
  const validatedCovered = args.coveredPaths.map((p, idx) =>
    assertRepoPathValid(identity.canonicalRoot, trackedSet, p, `covered[${idx}]`),
  )
  const branch = currentBranchName(identity.canonicalRoot)

  const liveDaemon = await discoverDaemon({ homeDir, timeoutMs: 1000 })
  if (liveDaemon) {
    const daemonCmd = formatShellCommandForDaemon(args.runCommand)
    const daemonArgv =
      args.runCommand.length === 1 && /\s/.test(args.runCommand[0]!) ? undefined : [...args.runCommand]
    const postRun = () =>
      fetchDaemonApi<{
        ok: boolean
        receipt: VerificationReceiptRecord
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
          ...(args.workUnitId ? { work_unit_id: args.workUnitId } : {}),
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
      via_daemon: true,
    }
    if (args.json) {
      return { exitCode: r.exit_code, stdout: `${JSON.stringify(out)}\n`, stderr: "" }
    }
    const text = [
      `Run "${r.command}" -> ${r.outcome.toUpperCase()} (exit=${r.exit_code}, ${r.duration_ms} ms) [daemon]`,
      `Receipt: ${r.receipt_id} | HEAD: ${r.git_head_sha.slice(0, 12)} | Digest: ${r.dirty_tree_digest.slice(0, 12)} | Invalidated: ${res.stale_invalidated}`,
      ...(res.synthesized_pattern_id ? [`Synthesized LearnedPattern: ${res.synthesized_pattern_id}`] : []),
    ].join("\n") + "\n"
    return { exitCode: r.exit_code, stdout: text, stderr: r.exit_code === 0 ? "" : r.output_excerpt }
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

  const digestResult = await computeDirtyTreeDigest(identity.canonicalRoot, { includeUntracked: true })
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
    sha256Hex(`${identity.projectId}:${commandLabel}:${gitHeadSha}:${digestResult.dirtyTreeDigest}:${executedAt}`).slice(0, 12),
  )

  const newReceipt: VerificationReceiptRecord = {
    receipt_id: receiptId,
    project_id: identity.projectId,
    work_unit_id: args.workUnitId ?? null,
    run_id: args.runId ?? null,
    module_id: null,
    command: commandLabel,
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
    assertScopedOptionalFks(db, identity.projectId, args.workUnitId, args.runId)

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

    const out = {
      ok: exitCode === 0,
      receipt_id: receiptId,
      project_id: identity.projectId,
      command: commandLabel,
      exit_code: exitCode,
      outcome,
      git_head_sha: gitHeadSha,
      dirty_tree_digest: digestResult.dirtyTreeDigest,
      duration_ms: durationMs,
      error_sig_normalized: errorSig,
      stale_invalidated: staleMarkedCount,
      synthesized_pattern_id: synthesizedPatternId,
    }
    if (args.json) {
      return { exitCode, stdout: `${JSON.stringify(out)}\n`, stderr: "" }
    }
    const text = [
      `Run "${commandLabel}" -> ${outcome.toUpperCase()} (exit=${exitCode}, ${durationMs} ms)`,
      `Receipt: ${receiptId} | HEAD: ${gitHeadSha.slice(0, 12)} | Digest: ${digestResult.dirtyTreeDigest.slice(0, 12)} | Invalidated: ${staleMarkedCount}`,
      ...(synthesizedPatternId ? [`Synthesized LearnedPattern: ${synthesizedPatternId}`] : []),
    ].join("\n") + "\n"
    return { exitCode, stdout: text, stderr: cmdStderr }
  } finally {
    checkpointAndClose(db)
  }
}
