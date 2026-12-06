import type { Database } from "bun:sqlite"
import {
  evaluateStalenessVerdict,
  type CompactionEpochRecord,
  type ExecutionRunRecord,
  type StalenessEvaluation,
  type WorkingTreeDeltaRecord,
} from "../../core/index.ts"

export interface EvaluateProjectRunsStalenessInput {
  readonly projectId: string
  readonly currentHeadSha: string | null
  readonly runs: readonly ExecutionRunRecord[]
  readonly epochs?: readonly CompactionEpochRecord[]
  readonly deltas?: readonly WorkingTreeDeltaRecord[]
}

export type ProjectRunStaleness = StalenessEvaluation & {
  readonly newerCommits: number
  readonly anchorHeadSha: string | null
}

interface CommitBatchMeta {
  readonly commit_sha: string
  readonly seq_order: number
  readonly is_reachable: number
  readonly superseded_by_sha: string | null
}

function safeParsePaths(rawJson: string): string[] {
  try {
    const parsed = JSON.parse(rawJson)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : []
  } catch {
    // intentional: malformed touched_paths_json falls back to empty list
    return []
  }
}

export function evaluateProjectRunsStaleness(
  db: Database,
  input: EvaluateProjectRunsStalenessInput,
): Map<string, ProjectRunStaleness> {
  const results = new Map<string, ProjectRunStaleness>()
  if (input.runs.length === 0) return results

  const supersededRows = db
    .query(
      "SELECT DISTINCT supersedes_run_id FROM execution_run WHERE project_id = ? AND supersedes_run_id IS NOT NULL",
    )
    .all(input.projectId) as Array<{ supersedes_run_id: string }>
  const supersededRunIds = new Set(supersededRows.map((r) => r.supersedes_run_id))

  const batchRows = db
    .query(
      "SELECT commit_sha, seq_order, is_reachable, superseded_by_sha FROM commit_batch WHERE project_id = ?",
    )
    .all(input.projectId) as CommitBatchMeta[]
  const batchBySha = new Map<string, CommitBatchMeta>()
  const reachableBatches: CommitBatchMeta[] = []
  for (const row of batchRows) {
    batchBySha.set(row.commit_sha, row)
    if (row.is_reachable === 1) reachableBatches.push(row)
  }

  const headSha = input.currentHeadSha?.trim() || null
  const headBatch = headSha ? (batchBySha.get(headSha) ?? null) : null

  const epochs: readonly CompactionEpochRecord[] =
    input.epochs ??
    (db
      .query("SELECT * FROM compaction_epoch WHERE project_id = ? ORDER BY created_at DESC")
      .all(input.projectId) as CompactionEpochRecord[])

  const deltas: readonly WorkingTreeDeltaRecord[] =
    input.deltas ??
    (db
      .query(
        `SELECT d.* FROM working_tree_delta d
         JOIN worktree w ON w.worktree_id = d.worktree_id
         WHERE w.project_id = ?`,
      )
      .all(input.projectId) as WorkingTreeDeltaRecord[])

  const touchedByRun = new Map<string, Set<string>>()
  const addTouched = (runId: string, relPath: string) => {
    let set = touchedByRun.get(runId)
    if (!set) {
      set = new Set<string>()
      touchedByRun.set(runId, set)
    }
    set.add(relPath)
  }

  for (const ep of epochs) {
    for (const relPath of safeParsePaths(ep.touched_paths_json)) {
      addTouched(ep.run_id, relPath)
    }
  }
  for (const delta of deltas) {
    if (delta.attributing_run_id && delta.materiality !== "noise") {
      addTouched(delta.attributing_run_id, delta.rel_path)
    }
  }

  const runMeta = new Map<
    string,
    {
      readonly anchor: string | null
      readonly anchorBatch: CommitBatchMeta | null
      readonly newerCommits: number
      readonly newerShas: readonly string[]
    }
  >()
  const allNeededShas = new Set<string>()

  for (const run of input.runs) {
    const anchor = run.last_head_sha ?? run.start_head_sha ?? null
    const anchorBatch = anchor ? (batchBySha.get(anchor) ?? null) : null
    let newerCommits = 0
    let newerShas: string[] = []

    if (anchor && headSha && anchor !== headSha) {
      if (anchorBatch && headBatch) {
        if (headBatch.seq_order > anchorBatch.seq_order) {
          const newer = reachableBatches.filter(
            (b) => b.seq_order > anchorBatch.seq_order && b.seq_order <= headBatch.seq_order,
          )
          newerCommits = newer.length
          newerShas = newer.map((b) => b.commit_sha)
          for (const sha of newerShas) allNeededShas.add(sha)
        }
      } else {
        newerCommits = 1
      }
    }

    runMeta.set(run.run_id, { anchor, anchorBatch, newerCommits, newerShas })
  }

  const committedPathsBySha = new Map<string, string[]>()
  const neededList = [...allNeededShas]
  for (let i = 0; i < neededList.length; i += 400) {
    const chunk = neededList.slice(i, i + 400)
    const placeholders = chunk.map(() => "?").join(", ")
    const rows = db
      .query(
        `SELECT gfe.commit_sha, gfe.rel_path
         FROM git_file_event gfe
         JOIN commit_batch cb ON cb.project_id = gfe.project_id AND cb.commit_sha = gfe.commit_sha
         WHERE gfe.project_id = ? AND cb.is_reachable = 1 AND gfe.commit_sha IN (${placeholders})`,
      )
      .all(input.projectId, ...chunk) as Array<{ commit_sha: string; rel_path: string }>
    for (const row of rows) {
      let arr = committedPathsBySha.get(row.commit_sha)
      if (!arr) {
        arr = []
        committedPathsBySha.set(row.commit_sha, arr)
      }
      arr.push(row.rel_path)
    }
  }

  for (const run of input.runs) {
    const meta = runMeta.get(run.run_id)!
    const externallyChanged = new Set<string>()
    for (const sha of meta.newerShas) {
      for (const relPath of committedPathsBySha.get(sha) ?? []) {
        externallyChanged.add(relPath)
      }
    }
    for (const delta of deltas) {
      if (delta.materiality === "material" && delta.attributing_run_id !== run.run_id) {
        externallyChanged.add(delta.rel_path)
      }
    }

    const touchedPaths = [...(touchedByRun.get(run.run_id) ?? [])]
    const superseded =
      run.status === "stale_snapshot" ||
      supersededRunIds.has(run.run_id) ||
      Boolean(meta.anchorBatch && (meta.anchorBatch.is_reachable === 0 || meta.anchorBatch.superseded_by_sha))

    const evaluation = evaluateStalenessVerdict({
      anchorHeadSha: meta.anchor,
      currentHeadSha: headSha,
      newerCommits: meta.newerCommits,
      touchedPaths,
      externallyChangedPaths: [...externallyChanged],
      superseded,
    })

    results.set(run.run_id, {
      ...evaluation,
      newerCommits: evaluation.newerCommits,
      anchorHeadSha: meta.anchor,
    })
  }

  return results
}
