import { existsSync } from "node:fs"
import path from "node:path"
import { inspectRepositoryGitIdentity, runStageADeterministicScan } from "../../git-intel/index.ts"
import { normalizeTier2HookPayload, type Tier2HookHarness } from "../../observers/index.ts"
import { runImmediate, upsertWorkingTreeDelta } from "../../store/index.ts"
import { jsonResponse } from "./auth.ts"
import { persistObservedBundles } from "./poller.ts"
import { readBoundedBodyText, type DaemonRouterContext } from "./project-routes.ts"

export async function handlePostHook(
  ctx: DaemonRouterContext,
  harnessRaw: string,
  req: Request,
  url: URL,
): Promise<Response> {
  if (harnessRaw !== "claude" && harnessRaw !== "cursor" && harnessRaw !== "codex") {
    return jsonResponse(404, { ok: false, error: { code: "NOT_FOUND", message: `Unknown hook harness "${harnessRaw}"` } })
  }
  const harness: Tier2HookHarness = harnessRaw
  const rawText = await readBoundedBodyText(req)
  let payload: unknown
  try {
    payload = JSON.parse(rawText)
  } catch (err) {
    return jsonResponse(400, {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: `Malformed ${harness} hook JSON: ${err instanceof Error ? err.message : String(err)}`,
      },
    })
  }

  const firstObj = Array.isArray(payload)
    ? (payload[0] as Record<string, unknown> | undefined)
    : payload && typeof payload === "object" && Array.isArray((payload as Record<string, unknown>).events)
      ? ((payload as Record<string, unknown>).events as Record<string, unknown>[])[0]
      : payload && typeof payload === "object" && Array.isArray((payload as Record<string, unknown>).frames)
        ? ((payload as Record<string, unknown>).frames as Record<string, unknown>[])[0]
        : (payload as Record<string, unknown> | undefined)

  const paramsObj = firstObj?.params && typeof firstObj.params === "object" ? (firstObj.params as Record<string, unknown>) : undefined
  const threadObj = paramsObj?.thread && typeof paramsObj.thread === "object" ? (paramsObj.thread as Record<string, unknown>) : undefined
  const roots = Array.isArray(firstObj?.workspace_roots) ? firstObj?.workspace_roots : []
  const candidateRoot =
    url.searchParams.get("repo") ??
    (typeof firstObj?.cwd === "string" ? firstObj.cwd : null) ??
    (typeof roots[0] === "string" ? roots[0] : null) ??
    (typeof threadObj?.cwd === "string" ? threadObj.cwd : null) ??
    (typeof paramsObj?.cwd === "string" ? paramsObj.cwd : null)

  let projectRoot = candidateRoot ? path.resolve(candidateRoot) : ""
  let projectId: string | undefined
  let worktreeId: string | null = null

  if (projectRoot && existsSync(projectRoot)) {
    try {
      const identity = inspectRepositoryGitIdentity(projectRoot)
      projectRoot = identity.canonicalRoot
      projectId = identity.projectId
    } catch {
      // intentional: non-git cwd may still normalize against fallback project
    }
  }

  if (!projectRoot) {
    const firstProj = ctx.db.query("SELECT project_id, canonical_root FROM project ORDER BY updated_at DESC LIMIT 1").get() as {
      project_id: string
      canonical_root: string
    } | null
    if (firstProj) {
      projectRoot = firstProj.canonical_root
      projectId = firstProj.project_id
    }
  }

  const normalized = normalizeTier2HookPayload(harness, payload, {
    projectRoot: projectRoot || "/",
    projectId,
    worktreeId,
  })

  if (projectId && projectRoot && existsSync(projectRoot)) {
    const existingProj = ctx.db.query("SELECT project_id FROM project WHERE project_id = ?").get(projectId)
    if (!existingProj) {
      try {
        await ctx.runSerialWrite(() => {
          runStageADeterministicScan({ repoRoot: projectRoot, db: ctx.db, computeAsyncPatchIds: false })
          ctx.poller.ensureWatched(projectRoot)
        })
      } catch {
        // intentional: skip auto-init when hook cwd is not a Git repository
      }
    }
    const wtRow = ctx.db
      .query("SELECT worktree_id FROM worktree WHERE project_id = ? ORDER BY updated_at DESC LIMIT 1")
      .get(projectId) as { worktree_id?: string } | null
    worktreeId = wtRow?.worktree_id ?? null
  }

  const withWorktree = worktreeId
    ? normalizeTier2HookPayload(harness, payload, { projectRoot, projectId, worktreeId }).bundle
    : normalized.bundle

  const runsPersisted = await ctx.runSerialWrite(() => {
    const count = persistObservedBundles(ctx.db, [withWorktree])
    if (worktreeId && withWorktree.deltas.length > 0) {
      runImmediate(ctx.db, () => {
        for (const d of withWorktree.deltas) {
          upsertWorkingTreeDelta(ctx.db, d)
        }
      })
    }
    return count
  })

  ctx.sse.publish("hubUpdated", {
    projectId: projectId ?? null,
    kind: "hook",
    harness,
    runsUpdated: runsPersisted,
    deltasUpdated: withWorktree.deltas.length,
  })

  return jsonResponse(200, {
    ok: true,
    harness,
    project_id: projectId ?? null,
    runs_updated: runsPersisted,
    deltas_updated: withWorktree.deltas.length,
  })
}
