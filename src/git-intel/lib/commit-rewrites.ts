import type { Database } from "bun:sqlite"
import type { CommitBatchRecord } from "../../core/index.ts"

export interface SupersededCommitInfo {
  readonly oldCommitSha: string
  readonly supersededBySha: string | null
  readonly migratedWorkUnitId: string | null
  readonly migratedWorkstreamId: string | null
  readonly migratedWorkflowLoopId: string | null
}

function parsePatchIdLines(stdout: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const [patchId, commitSha] = trimmed.split(/\s+/)
    if (patchId && commitSha && /^[0-9a-f]{40}$/i.test(patchId) && /^[0-9a-f]{40}$/i.test(commitSha)) {
      map.set(commitSha.toLowerCase(), patchId.toLowerCase())
    }
  }
  return map
}

export function computeBatchPatchIds(repoRoot: string, commitShas: readonly string[]): Map<string, string> {
  if (commitShas.length === 0) return new Map()
  const stdinText = `${commitShas.join("\n")}\n`
  const logProc = Bun.spawnSync(
    ["git", "log", "--no-walk=unsorted", "--stdin", "-p", "--no-ext-diff", "--no-renames", "--format=From %H Mon Sep 17 00:00:00 2001"],
    { cwd: repoRoot, stdin: Buffer.from(stdinText, "utf8"), stdout: "pipe", stderr: "pipe" },
  )
  if (logProc.exitCode !== 0 || logProc.stdout.byteLength === 0) return new Map()
  const patchProc = Bun.spawnSync(["git", "patch-id", "--stable"], {
    cwd: repoRoot,
    stdin: logProc.stdout,
    stdout: "pipe",
    stderr: "pipe",
  })
  if (patchProc.exitCode !== 0) return new Map()
  return parsePatchIdLines(patchProc.stdout.toString("utf8"))
}

export async function computeBatchPatchIdsAsync(repoRoot: string, commitShas: readonly string[]): Promise<Map<string, string>> {
  if (commitShas.length === 0) return new Map()
  const logProc = Bun.spawn(
    ["git", "log", "--no-walk=unsorted", "--stdin", "-p", "--no-ext-diff", "--no-renames", "--format=From %H Mon Sep 17 00:00:00 2001"],
    { cwd: repoRoot, stdin: new TextEncoder().encode(`${commitShas.join("\n")}\n`), stdout: "pipe", stderr: "pipe" },
  )
  const patchProc = Bun.spawn(["git", "patch-id", "--stable"], {
    cwd: repoRoot,
    stdin: logProc.stdout,
    stdout: "pipe",
    stderr: "pipe",
  })
  const [outText, logExit, patchExit] = await Promise.all([
    new Response(patchProc.stdout).text(),
    logProc.exited,
    patchProc.exited,
  ])
  if (logExit !== 0 || patchExit !== 0) return new Map()
  return parsePatchIdLines(outText)
}

function computeRangeDiffPatchId(repoRoot: string, fromRef: string, toRef: string): string | null {
  const diffProc = Bun.spawnSync(["git", "diff", "--no-ext-diff", "--full-index", fromRef, toRef], {
    cwd: repoRoot,
    stdout: "pipe",
    stderr: "pipe",
  })
  if (diffProc.exitCode !== 0 || diffProc.stdout.byteLength === 0) return null
  const patchProc = Bun.spawnSync(["git", "patch-id", "--stable"], {
    cwd: repoRoot,
    stdin: diffProc.stdout,
    stdout: "pipe",
    stderr: "pipe",
  })
  if (patchProc.exitCode !== 0) return null
  const token = patchProc.stdout.toString("utf8").trim().split(/\s+/)[0]
  return token && /^[0-9a-f]{40}$/i.test(token) ? token.toLowerCase() : null
}

export function reconcileCommitRewrites(
  db: Database,
  repoRoot: string,
  projectId: string,
  reachableSet: ReadonlySet<string>,
  batches: readonly CommitBatchRecord[],
): { readonly superseded: SupersededCommitInfo[]; readonly migratedWorkUnits: number } {
  const existing = db
    .query("SELECT * FROM commit_batch WHERE project_id = ? AND is_reachable = 1")
    .all(projectId) as Array<
    CommitBatchRecord & {
      workstream_id?: string | null
      workflow_loop_id?: string | null
      attribution_method?: string | null
    }
  >
  const unreachable = existing.filter((row) => !reachableSet.has(row.commit_sha))
  if (unreachable.length === 0) return { superseded: [], migratedWorkUnits: 0 }

  const reachableByPatchId = new Map<string, CommitBatchRecord>()
  const reachableByParent = new Map<string, CommitBatchRecord[]>()
  for (const b of batches) {
    if (!reachableSet.has(b.commit_sha)) continue
    if (b.patch_id) reachableByPatchId.set(b.patch_id, b)
    const parents = JSON.parse(b.parent_shas_json) as string[]
    if (parents[0]) {
      const arr = reachableByParent.get(parents[0]) ?? []
      arr.push(b)
      reachableByParent.set(parents[0], arr)
    }
  }

  const superseded: SupersededCommitInfo[] = []
  let migratedWorkUnits = 0
  const markOld = db.query("UPDATE commit_batch SET is_reachable = 0, superseded_by_sha = ? WHERE batch_id = ?")
  const migrateNew = db.query(
    `UPDATE commit_batch
     SET workstream_id = COALESCE(workstream_id, ?),
         workflow_loop_id = COALESCE(workflow_loop_id, ?),
         attributed_harness = CASE WHEN attributed_harness = 'external_git' THEN ? ELSE attributed_harness END,
         attributed_run_id = COALESCE(attributed_run_id, ?),
         attribution_method = CASE WHEN attribution_method = 'external_git' AND ? != 'external_git' THEN ? ELSE attribution_method END
     WHERE batch_id = ?`,
  )
  const updateWuSha = db.query("UPDATE workstream SET latest_commit_sha = ? WHERE project_id = ? AND latest_commit_sha = ?")

  const findSquashOrAmendTarget = (oldRow: CommitBatchRecord): string | null => {
    const oldPaths = new Set(JSON.parse(oldRow.paths_json) as string[])
    const oldParents = JSON.parse(oldRow.parent_shas_json) as string[]
    if (oldParents[0]) {
      for (const cand of reachableByParent.get(oldParents[0]) ?? []) {
        if (cand.commit_sha === oldRow.commit_sha) continue
        const candPaths = JSON.parse(cand.paths_json) as string[]
        if (candPaths.some((p) => oldPaths.has(p)) || cand.committed_at >= oldRow.committed_at) {
          return cand.commit_sha
        }
      }
    }
    const candidates = batches.filter((b) => reachableSet.has(b.commit_sha) && b.committed_at >= oldRow.committed_at)
    for (const cand of candidates) {
      const candPaths = new Set(JSON.parse(cand.paths_json) as string[])
      if (oldPaths.size > 0 && [...oldPaths].every((p) => candPaths.has(p))) return cand.commit_sha
    }
    return null
  }

  const byShaUnreachable = new Map(unreachable.map((u) => [u.commit_sha, u]))
  const squashPatchTarget = new Map<string, string>()
  for (const u of unreachable) {
    const parents = JSON.parse(u.parent_shas_json) as string[]
    let base = parents[0]
    while (base && byShaUnreachable.has(base)) {
      base = (JSON.parse(byShaUnreachable.get(base)!.parent_shas_json) as string[])[0]
    }
    if (!base) continue
    const combinedPatchId = computeRangeDiffPatchId(repoRoot, base, u.commit_sha)
    const matched = combinedPatchId ? reachableByPatchId.get(combinedPatchId) : undefined
    if (matched) squashPatchTarget.set(u.commit_sha, matched.commit_sha)
  }

  for (const oldRow of unreachable) {
    const oldWsId = oldRow.workstream_id ?? oldRow.work_unit_id ?? null
    const oldLoopId = oldRow.workflow_loop_id ?? null
    const oldMethod = oldRow.attribution_method ?? "external_git"
    let targetSha = (oldRow.patch_id ? reachableByPatchId.get(oldRow.patch_id)?.commit_sha : undefined) ?? null
    if (!targetSha) targetSha = squashPatchTarget.get(oldRow.commit_sha) ?? findSquashOrAmendTarget(oldRow)
    markOld.run(targetSha, oldRow.batch_id)
    if (targetSha) {
      const targetBatch = batches.find((b) => b.commit_sha === targetSha)
      if (targetBatch && (oldWsId || oldLoopId || oldRow.attributed_run_id)) {
        migrateNew.run(
          oldWsId,
          oldLoopId,
          oldRow.attributed_harness,
          oldRow.attributed_run_id,
          oldMethod,
          oldMethod,
          targetBatch.batch_id,
        )
        if (oldWsId) updateWuSha.run(targetSha, projectId, oldRow.commit_sha)
        if (oldWsId || oldLoopId) migratedWorkUnits += 1
      }
    }
    superseded.push({
      oldCommitSha: oldRow.commit_sha,
      supersededBySha: targetSha,
      migratedWorkUnitId: targetSha ? oldWsId : null,
      migratedWorkstreamId: targetSha ? oldWsId : null,
      migratedWorkflowLoopId: targetSha ? oldLoopId : null,
    })
  }
  return { superseded, migratedWorkUnits }
}
