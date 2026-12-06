import { existsSync, lstatSync, readFileSync } from "node:fs"
import path from "node:path"
import {
  ValidationError,
  mintDecisionId,
  mintEpochId,
  mintPatternId,
  mintReceiptId,
  mintRetroId,
  mintRunId,
  normalizeErrorSignature,
  normalizeRepoPath,
  validateLearnedPatternChain,
  type CompactionEpochKind,
  type LearnedPatternCategory,
  type LearnedPatternRecord,
  type ReceiptOutcome,
  type RetrospectiveNoteScope,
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
  runImmediate,
  upsertCompactionEpoch,
  upsertExecutionRun,
  upsertLearnedPattern,
  upsertRetrospectiveNote,
  upsertVerificationReceipt,
} from "../../store/index.ts"
import { callMcpTool, discoverDaemon, fetchDaemonApi } from "../../daemon/client.ts"
import { isPortableEnabled, refreshProjectViews } from "./commands-init.ts"
import type { ParsedCliArgs } from "./parse.ts"
import { RECORD_TOKEN_CEILING, clampTokenBudget, serializeBudgetedJson, type CliCommandOutcome } from "./render.ts"

const VALID_RECORD_KINDS = new Set(["checkpoint", "decision", "pattern", "receipt", "retro"])
const VALID_EPOCH_KINDS = new Set<CompactionEpochKind>(["auto", "manual", "checkpoint", "handoff"])
const VALID_SCOPES = new Set<RetrospectiveNoteScope>(["project", "module", "harness"])
const VALID_PATTERN_CATS = new Set<LearnedPatternCategory>(["pitfall", "build", "test", "contract", "tool_quirk"])
const VALID_OUTCOMES = new Set<ReceiptOutcome>(["pass", "fail", "timeout", "cancelled"])
const UNBORN_SHA = "0".repeat(40)

function listTrackedSet(repoRoot: string): Set<string> {
  const proc = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: repoRoot, stdout: "pipe", stderr: "pipe" })
  if (proc.exitCode !== 0) return new Set()
  return new Set(proc.stdout.toString("utf8").split("\0").map((s) => normalizeRepoPath(s)).filter(Boolean))
}

function assertRepoPathValid(repoRoot: string, trackedSet: ReadonlySet<string>, rawPath: string, field: string): string {
  const norm = normalizeRepoPath(rawPath, repoRoot)
  if (!norm || norm.includes("..")) {
    throw new ValidationError(`Invalid or escaping repository path "${rawPath}"`, field)
  }
  if (norm === "." || trackedSet.has(norm) || existsSync(path.join(repoRoot, norm))) {
    return norm
  }
  throw new ValidationError(`Referenced repository path does not exist: "${rawPath}"`, field)
}

function assertGitCommitValid(repoRoot: string, rawSha: string, field: string): string {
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

function assertOptionalFkExists(
  db: ReturnType<typeof openControlPlaneStore>,
  workUnitId: string | undefined,
  runId: string | undefined,
): void {
  if (workUnitId) {
    const row = db.query("SELECT work_unit_id FROM work_unit WHERE work_unit_id = ?").get(workUnitId)
    if (!row) throw new ValidationError(`Unknown work_unit_id "${workUnitId}"`, "work_unit_id")
  }
  if (runId) {
    const row = db.query("SELECT run_id FROM execution_run WHERE run_id = ?").get(runId)
    if (!row) throw new ValidationError(`Unknown run_id "${runId}"`, "run_id")
  }
}

function currentBranchName(repoRoot: string): string | null {
  const proc = Bun.spawnSync(["git", "symbolic-ref", "--short", "HEAD"], { cwd: repoRoot, stdout: "pipe", stderr: "pipe" })
  if (proc.exitCode !== 0) return null
  const out = proc.stdout.toString("utf8").trim()
  return out || null
}

function collectDiffStats(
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
          const lines = readFileSync(abs, "utf8").split(/\r?\n/).length
          totalLoc += lines
        }
      } catch {
        // intentional: unreadable or disappeared dirty file adds 0 LOC
      }
    }
  }

  return { files: [...fileSet].sort(), loc: totalLoc }
}

function inferPatternCategory(command: string): LearnedPatternCategory {
  const lower = command.toLowerCase()
  if (/\b(?:test|vitest|jest|pytest|mocha)\b/.test(lower)) return "test"
  if (/\b(?:build|tsc|typecheck|compile|cargo\s+build|go\s+build)\b/.test(lower)) return "build"
  return "pitfall"
}

export async function runRecordCommand(
  args: ParsedCliArgs,
  stdinText: string | undefined,
  homeDirInput?: string,
): Promise<CliCommandOutcome> {
  const kind = args.kind?.trim()
  if (!kind || !VALID_RECORD_KINDS.has(kind)) {
    throw new ValidationError(
      `record requires --kind <checkpoint|decision|pattern|receipt|retro> (got "${kind ?? ""}")`,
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

  const liveDaemon = await discoverDaemon({ homeDir })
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

  const db = openControlPlaneStore({ homeDir })
  try {
    ensureProjectInDb(db, identity.canonicalRoot, identity.projectId)
    assertOptionalFkExists(db, args.workUnitId, args.runId)

    let mintedId = ""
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

        let runId = args.runId ?? (typeof rawPayload.run_id === "string" ? rawPayload.run_id : undefined)
        if (!runId) {
          const existingRun = db
            .query("SELECT run_id FROM execution_run WHERE project_id = ? ORDER BY last_active_at DESC LIMIT 1")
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
        const sig = String(rawPayload.normalized_sig ?? normalizeErrorSignature(symptom).normalizedSignature)
        mintedId = mintPatternId(category, sha256Hex(`${identity.projectId}:${category}:${sig}:${fixRule}`).slice(0, 10))
        upsertLearnedPattern(db, {
          pattern_id: mintedId,
          project_id: identity.projectId,
          module_id: typeof rawPayload.module_id === "string" ? rawPayload.module_id : null,
          category,
          trigger_glob: String(rawPayload.trigger_glob ?? "**/*"),
          normalized_sig: sig,
          symptom,
          root_cause: rootCause,
          failing_receipt_id: typeof rawPayload.failing_receipt_id === "string" ? rawPayload.failing_receipt_id : null,
          repair_diff_summary: String(rawPayload.repair_diff_summary ?? ""),
          repair_commit_sha: repairSha,
          passing_receipt_id: typeof rawPayload.passing_receipt_id === "string" ? rawPayload.passing_receipt_id : null,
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
          : liveHead
        const coveredRaw = Array.isArray(rawPayload.covered_paths)
          ? rawPayload.covered_paths.map(String)
          : [...args.coveredPaths]
        const validatedCovered = coveredRaw.map((p, idx) =>
          assertRepoPathValid(identity.canonicalRoot, trackedSet, p, `covered_paths[${idx}]`),
        )
        const coveredSha = computeCoveredPathsSha256(identity.canonicalRoot, validatedCovered)
        const dirtyDigest = typeof rawPayload.dirty_tree_digest === "string" && rawPayload.dirty_tree_digest.trim()
          ? rawPayload.dirty_tree_digest.trim()
          : sha256Hex(`${gitHeadSha}:${JSON.stringify(coveredSha)}`)
        const outputExcerpt = String(rawPayload.output_excerpt ?? args.outputText ?? "").slice(0, 600)
        const errorSig = outcome === "pass"
          ? null
          : String(rawPayload.error_sig_normalized ?? normalizeErrorSignature(outputExcerpt || command).normalizedSignature)
        mintedId = mintReceiptId(sha256Hex(`${identity.projectId}:${command}:${gitHeadSha}:${dirtyDigest}:${now}`).slice(0, 12))
        upsertVerificationReceipt(db, {
          receipt_id: mintedId,
          project_id: identity.projectId,
          work_unit_id: args.workUnitId ?? null,
          run_id: args.runId ?? null,
          module_id: typeof rawPayload.module_id === "string" ? rawPayload.module_id : null,
          command,
          exit_code: exitCode,
          outcome,
          git_head_sha: gitHeadSha,
          dirty_tree_digest: dirtyDigest,
          covered_paths_sha256_json: JSON.stringify(coveredSha),
          duration_ms: typeof rawPayload.duration_ms === "number" ? Math.max(0, Math.trunc(rawPayload.duration_ms)) : 0,
          error_sig_normalized: errorSig,
          output_excerpt: outputExcerpt,
          origin: "cli",
          executed_at: now,
          is_stale: 0,
        })
      }
    })

    const portable = isPortableEnabled(identity.canonicalRoot, args.portable)
    const views = refreshProjectViews(db, homeDir, identity.projectId, identity.canonicalRoot, portable)

    const ackPayload: Record<string, unknown> = {
      ok: true,
      kind,
      id: mintedId,
      project_id: identity.projectId,
      portable_synced: views.portableExported,
      views_updated: views.viewsWritten.length,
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

  const liveDaemon = await discoverDaemon({ homeDir })
  if (liveDaemon) {
    const daemonCmd = formatShellCommandForDaemon(args.runCommand)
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
          actionKind: "test",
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

  const digestResult = await computeDirtyTreeDigest(identity.canonicalRoot)
  const gitHeadSha = digestResult.headSha ?? identity.headSha ?? UNBORN_SHA
  const coveredSet = new Set<string>(validatedCovered)
  for (const df of digestResult.dirtyFiles) {
    if (df.kind === "file") coveredSet.add(df.relPath)
  }
  const coveredShaMap = computeCoveredPathsSha256(identity.canonicalRoot, [...coveredSet])
  const outcome: ReceiptOutcome = exitCode === 0 ? "pass" : "fail"
  const combinedOutput = `${cmdStderr}\n${cmdStdout}`.trim()
  const errorSig = outcome === "pass" ? null : normalizeErrorSignature(combinedOutput || commandLabel).normalizedSignature
  const outputExcerpt = combinedOutput.slice(0, 800)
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
    assertOptionalFkExists(db, args.workUnitId, args.runId)

    runImmediate(db, () => {
      // Check prior failing receipt BEFORE inserting new passing receipt
      const prevSameCmd = db
        .query(
          "SELECT * FROM verification_receipt WHERE project_id = ? AND command = ? ORDER BY executed_at DESC LIMIT 1",
        )
        .get(identity.projectId, commandLabel) as VerificationReceiptRecord | null

      // Auto-invalidate stale receipts whenever HEAD, tree digest, or covered file SHA changed
      const activeReceipts = db
        .query("SELECT * FROM verification_receipt WHERE project_id = ? AND is_stale = 0")
        .all(identity.projectId) as VerificationReceiptRecord[]
      const liveAllCovered = computeCoveredPathsSha256(
        identity.canonicalRoot,
        activeReceipts.flatMap((r) => {
          try {
            return Object.keys(JSON.parse(r.covered_paths_sha256_json) as Record<string, string>)
          } catch {
            // intentional: malformed covered_paths_sha256_json treated as empty
            return []
          }
        }),
      )
      const markStale = db.query("UPDATE verification_receipt SET is_stale = 1 WHERE receipt_id = ?")
      for (const r of activeReceipts) {
        let coveredChanged = false
        try {
          const prevCovered = JSON.parse(r.covered_paths_sha256_json) as Record<string, string>
          for (const [rel, hash] of Object.entries(prevCovered)) {
            if (liveAllCovered[rel] !== hash) {
              coveredChanged = true
              break
            }
          }
        } catch {
          // intentional: treat malformed covered map as stale
          coveredChanged = true
        }
        if (
          r.git_head_sha !== gitHeadSha ||
          r.dirty_tree_digest !== digestResult.dirtyTreeDigest ||
          coveredChanged ||
          r.command === commandLabel
        ) {
          markStale.run(r.receipt_id)
          staleMarkedCount += 1
        }
      }

      upsertVerificationReceipt(db, newReceipt)

      if (
        outcome === "pass" &&
        prevSameCmd &&
        (prevSameCmd.exit_code !== 0 || prevSameCmd.outcome === "fail")
      ) {
        const diff = collectDiffStats(
          identity.canonicalRoot,
          prevSameCmd.git_head_sha,
          gitHeadSha,
          digestResult.dirtyFiles,
        )
        const repairDiffSummary = `${diff.files.length} file(s), ${diff.loc} LOC changed`
        const validation = validateLearnedPatternChain({
          failingReceipt: prevSameCmd,
          passingReceipt: newReceipt,
          rawErrorOutput: prevSameCmd.output_excerpt || prevSameCmd.error_sig_normalized || "",
          changedFiles: diff.files,
          changedLoc: diff.loc,
          repairDiffSummary,
          failingBranch: branch,
          passingBranch: branch,
        })
        if (validation.valid) {
          const category = inferPatternCategory(commandLabel)
          const patternId = mintPatternId(
            category,
            sha256Hex(`${identity.projectId}:${validation.signature.errorSignatureHash}:${commandLabel}`).slice(0, 10),
          )
          const pattern: LearnedPatternRecord = {
            pattern_id: patternId,
            project_id: identity.projectId,
            module_id: null,
            category,
            trigger_glob: diff.files.length === 1 ? diff.files[0]! : "**/*",
            normalized_sig: validation.signature.normalizedSignature,
            symptom: validation.signature.symptomSummary,
            root_cause: `Resolved failure on ${commandLabel} (${validation.signature.errorClass})`,
            failing_receipt_id: prevSameCmd.receipt_id,
            repair_diff_summary: validation.repairDiffSummary,
            repair_commit_sha: gitHeadSha !== UNBORN_SHA ? gitHeadSha : null,
            passing_receipt_id: newReceipt.receipt_id,
            fix_rule: `Check ${diff.files.slice(0, 3).join(", ")} and re-run "${commandLabel}"`,
            occurrences: 1,
            last_seen_at: executedAt,
          }
          upsertLearnedPattern(db, pattern)
          synthesizedPatternId = patternId
        }
      }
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
