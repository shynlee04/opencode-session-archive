import type { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import path from "node:path"
import {
  ValidationError,
  mintDecisionId,
  mintModuleId,
  normalizeRepoPath,
  type ModuleKind,
  type ModuleNodeRecord,
  type RetrospectiveNoteRecord,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import {
  runImmediate,
  upsertModuleNode,
  upsertProject,
  upsertRetrospectiveNote,
} from "../../store/index.ts"
import { inspectRepositoryGitIdentity } from "./git-watch.ts"
import { listTrackedRepoFiles } from "./module-scan.ts"

export interface StageBIngestOptions {
  readonly db?: Database
  readonly nowMs?: number
}

export interface StageBIngestResult {
  readonly projectId: string
  readonly modulesUpdated: number
  readonly docsUpdated: number
  readonly decisionsRecorded: number
  readonly baseCommitSha: string | null
}

function assertRepoPathExists(repoRoot: string, trackedSet: ReadonlySet<string>, rawPath: string, field: string): string {
  const norm = normalizeRepoPath(rawPath, repoRoot)
  if (!norm || norm.includes("..")) {
    throw new ValidationError(`Invalid or escaping Stage B path: "${rawPath}"`, field)
  }
  if (norm === "." || trackedSet.has(norm) || existsSync(path.join(repoRoot, norm))) {
    return norm
  }
  throw new ValidationError(`Stage B referenced non-existent path: "${rawPath}"`, field)
}

function assertGitCommitExists(repoRoot: string, rawSha: string, field: string): string {
  const sha = rawSha.trim().toLowerCase()
  if (!/^[0-9a-f]{7,40}$/.test(sha)) {
    throw new ValidationError(`Invalid Stage B commit SHA "${rawSha}"`, field)
  }
  const proc = Bun.spawnSync(["git", "cat-file", "-t", sha], { cwd: repoRoot, stdout: "pipe", stderr: "pipe" })
  if (proc.exitCode !== 0 || proc.stdout.toString("utf8").trim() !== "commit") {
    throw new ValidationError(`Stage B referenced unknown commit SHA "${rawSha}"`, field)
  }
  return sha
}

export function validateAndIngestStageBMap(
  repoRoot: string,
  payload: unknown,
  options: StageBIngestOptions = {},
): StageBIngestResult {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new ValidationError("Stage B map payload must be a JSON object", "payload")
  }
  const identity = inspectRepositoryGitIdentity(repoRoot)
  const trackedSet = new Set(listTrackedRepoFiles(identity.canonicalRoot))
  const obj = payload as Record<string, unknown>
  const now = options.nowMs ?? Date.now()
  const baseCommitSha =
    typeof obj.base_commit_sha === "string" && obj.base_commit_sha.trim()
      ? assertGitCommitExists(identity.canonicalRoot, obj.base_commit_sha, "base_commit_sha")
      : identity.headSha

  const moduleRecords: ModuleNodeRecord[] = []
  if (Array.isArray(obj.modules)) {
    for (let i = 0; i < obj.modules.length; i += 1) {
      const m = obj.modules[i] as Record<string, unknown>
      if (!m || typeof m.root_path !== "string") throw new ValidationError(`modules[${i}].root_path is required`, "modules")
      const rootPath = assertRepoPathExists(identity.canonicalRoot, trackedSet, m.root_path, `modules[${i}].root_path`)
      const entrypoints = Array.isArray(m.entrypoints)
        ? m.entrypoints.map((ep, j) =>
            assertRepoPathExists(identity.canonicalRoot, trackedSet, String(ep ?? ""), `modules[${i}].entrypoints[${j}]`),
          )
        : []
      const updSha =
        typeof m.updated_commit_sha === "string" && m.updated_commit_sha.trim()
          ? assertGitCommitExists(identity.canonicalRoot, m.updated_commit_sha, `modules[${i}].updated_commit_sha`)
          : baseCommitSha
      moduleRecords.push({
        module_id: mintModuleId(sha256Hex(`${identity.projectId}:${rootPath}`).slice(0, 12)),
        project_id: identity.projectId,
        root_path: rootPath,
        name: typeof m.name === "string" && m.name.trim() ? m.name.trim() : path.posix.basename(rootPath),
        kind: (typeof m.kind === "string" ? m.kind : "package") as ModuleKind,
        language_primary: typeof m.language_primary === "string" ? m.language_primary : "unknown",
        manifest_path:
          typeof m.manifest_path === "string"
            ? assertRepoPathExists(identity.canonicalRoot, trackedSet, m.manifest_path, `modules[${i}].manifest_path`)
            : null,
        entrypoints_json: JSON.stringify(entrypoints),
        test_commands_json: JSON.stringify(Array.isArray(m.test_commands) ? m.test_commands.map(String) : []),
        owner_hint: typeof m.owner_hint === "string" ? m.owner_hint : null,
        loc_approx: typeof m.loc_approx === "number" ? m.loc_approx : 0,
        source: "agent_enriched",
        updated_commit_sha: updSha,
      })
    }
  }

  const decisionRecords: RetrospectiveNoteRecord[] = []
  if (Array.isArray(obj.decisions)) {
    for (let i = 0; i < obj.decisions.length; i += 1) {
      const d = obj.decisions[i] as Record<string, unknown>
      if (!d || typeof d.summary !== "string" || !d.summary.trim()) {
        throw new ValidationError(`decisions[${i}].summary is required`, "decisions")
      }
      const targetRef = assertRepoPathExists(identity.canonicalRoot, trackedSet, String(d.target_ref ?? ""), `decisions[${i}].target_ref`)
      const evRefRaw = String(d.evidence_ref ?? "").trim()
      const evidenceRef = /^[0-9a-f]{7,40}$/i.test(evRefRaw)
        ? assertGitCommitExists(identity.canonicalRoot, evRefRaw, `decisions[${i}].evidence_ref`)
        : assertRepoPathExists(identity.canonicalRoot, trackedSet, evRefRaw, `decisions[${i}].evidence_ref`)
      const rawScope = typeof d.scope === "string" ? d.scope.trim() : "project"
      const scope =
        rawScope === "module" || rawScope === "harness" || rawScope === "loop" ? rawScope : "project"
      decisionRecords.push({
        retro_id: mintDecisionId(sha256Hex(`${identity.projectId}:${targetRef}:${d.summary}`).slice(0, 12)),
        project_id: identity.projectId,
        kind: "decision",
        scope,
        target_ref: targetRef,
        category: typeof d.category === "string" && d.category ? d.category : "architecture",
        summary: d.summary.trim(),
        evidence_ref: evidenceRef,
        status: "active",
        updated_at: now,
      })
    }
  }

  if (options.db) {
    runImmediate(options.db, () => {
      upsertProject(options.db!, {
        project_id: identity.projectId,
        canonical_root: identity.canonicalRoot,
        name: identity.name,
        git_remote_fp: identity.gitRemoteFp,
        default_branch: identity.defaultBranch,
        init_stage: "B_enriched",
        last_head_sha: baseCommitSha,
        updated_at: now,
      })
      for (const m of moduleRecords) upsertModuleNode(options.db!, m)
      for (const dec of decisionRecords) upsertRetrospectiveNote(options.db!, dec)
    })
  }

  return {
    projectId: identity.projectId,
    modulesUpdated: moduleRecords.length,
    docsUpdated: 0,
    decisionsRecorded: decisionRecords.length,
    baseCommitSha,
  }
}
