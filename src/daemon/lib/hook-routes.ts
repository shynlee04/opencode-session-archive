import { existsSync } from "node:fs"
import path from "node:path"
import { inspectRepositoryGitIdentity, runStageADeterministicScan } from "../../git-intel/index.ts"
import {
  OPAQUE_HOOK_METADATA_KEYS,
  assertExternalPayloadAllowed,
  isPlainRecord,
  normalizeTier2HookPayload,
  type Tier2HookHarness,
} from "../../observers/index.ts"
import { runImmediate, upsertWorkingTreeDelta } from "../../store/index.ts"
import { jsonResponse } from "./auth.ts"
import {
  persistObservedBundles,
  persistObservedCommandEventsInTx,
  prepareLiveProjectGitSnapshots,
} from "./poller.ts"
import { persistTier2TurnAnchorsAndDispatchesInTx } from "./poller-tier2.ts"
import { readBoundedBodyText, type DaemonRouterContext } from "./project-routes.ts"

function isPlausibleHookPayloadForAutoInit(harness: Tier2HookHarness, payload: unknown): boolean {
  const rawList = Array.isArray(payload)
    ? payload
    : isPlainRecord(payload) && Array.isArray(payload.events)
      ? payload.events
      : isPlainRecord(payload) && Array.isArray(payload.frames)
        ? payload.frames
        : [payload]
  if (rawList.length === 0 || !rawList.every(isPlainRecord)) return false
  for (let i = 0; i < rawList.length; i += 1) {
    const rec = rawList[i]!
    assertExternalPayloadAllowed(rec, { opaqueKeys: OPAQUE_HOOK_METADATA_KEYS, keyPath: `${harness}.payload[${i}]` })
    const hasEvent =
      typeof rec.hook_event_name === "string" || typeof rec.method === "string" || typeof rec.frameKind === "string"
    if (!hasEvent) return false
  }
  return true
}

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
  let headSha: string | null = null
  let worktreeId: string | null = null

  if (projectRoot && existsSync(projectRoot)) {
    try {
      const identity = inspectRepositoryGitIdentity(projectRoot)
      projectRoot = identity.canonicalRoot
      projectId = identity.projectId
      headSha = identity.headSha
    } catch {
      // intentional: non-git cwd may still normalize against fallback project
    }
  }

  if (!projectRoot) {
    const firstProj = ctx.db
      .query("SELECT project_id, canonical_root, last_head_sha FROM project ORDER BY updated_at DESC LIMIT 1")
      .get() as { project_id: string; canonical_root: string; last_head_sha: string | null } | null
    if (firstProj) {
      projectRoot = firstProj.canonical_root
      projectId = firstProj.project_id
      headSha = firstProj.last_head_sha
    }
  }

  if (projectId && projectRoot && existsSync(projectRoot)) {
    const existingProj = ctx.db.query("SELECT project_id FROM project WHERE project_id = ?").get(projectId)
    if (!existingProj && isPlausibleHookPayloadForAutoInit(harness, payload)) {
      try {
        await ctx.runSerialWrite(() => {
          const scan = runStageADeterministicScan({
            repoRoot: projectRoot,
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

  const normalized = normalizeTier2HookPayload(harness, payload, {
    projectRoot: projectRoot || "/",
    projectId,
    worktreeId,
    headSha,
    turnSeqOffset: 0,
  })
  const bundle = normalized.bundle
  const commandEvents = normalized.commandEvents
  const snapshots =
    projectId && commandEvents.length > 0
      ? await prepareLiveProjectGitSnapshots(ctx.db, [projectId])
      : new Map()

  const { runsPersisted, receiptsPersisted, turnsPersisted, dispatchesPersisted } = await ctx.runSerialWrite(() => {
    const count = persistObservedBundles(ctx.db, [bundle])
    if (worktreeId && bundle.deltas.length > 0) {
      runImmediate(ctx.db, () => {
        for (const d of bundle.deltas) {
          upsertWorkingTreeDelta(ctx.db, d)
        }
      })
    }
    const tier2Res =
      projectId && (normalized.turnAnchors.length > 0 || normalized.taskDispatches.length > 0)
        ? persistTier2TurnAnchorsAndDispatchesInTx(
            ctx.db,
            projectId,
            normalized.turnAnchors,
            normalized.taskDispatches,
          )
        : { turnsPersisted: 0, dispatchesPersisted: 0 }
    const rcptRes =
      projectId && commandEvents.length > 0
        ? persistObservedCommandEventsInTx(ctx.db, commandEvents, snapshots, projectId)
        : { receiptsPersisted: 0, patternsSynthesized: 0 }
    return {
      runsPersisted: count,
      receiptsPersisted: rcptRes.receiptsPersisted,
      turnsPersisted: tier2Res.turnsPersisted,
      dispatchesPersisted: tier2Res.dispatchesPersisted,
    }
  })

  ctx.sse.publish("hubUpdated", {
    projectId: projectId ?? null,
    kind: "hook",
    harness,
    runsUpdated: runsPersisted,
    deltasUpdated: bundle.deltas.length,
    receiptsUpdated: receiptsPersisted,
    turnsUpdated: turnsPersisted,
    dispatchesUpdated: dispatchesPersisted,
  })

  return jsonResponse(200, {
    ok: true,
    harness,
    project_id: projectId ?? null,
    runs_updated: runsPersisted,
    deltas_updated: bundle.deltas.length,
    receipts_updated: receiptsPersisted,
    turns_updated: turnsPersisted,
    dispatches_updated: dispatchesPersisted,
  })
}
