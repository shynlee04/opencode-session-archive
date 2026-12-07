import { ValidationError, type ProjectRecord } from "../../core/index.ts"
import { requeueMismatchedEmbedModel } from "../../store/index.ts"
import {
  queryRecentHumanSessionsFromDb,
  querySessionTrajectoryFromDb,
} from "../../store/readonly.ts"
import { jsonResponse } from "./auth.ts"
import {
  DEFAULT_ONNX_HF_REPO,
  createLocalEmbedder,
  enqueueProjectMemoryChunks,
  getOrOpenDaemonVectorDb,
  invalidateCachedEmbedders,
  prefetchOnnxModel,
  processPendingEmbeddingsBatch,
  readVectorChunkCounts,
} from "./embedder.ts"
import { readBoundedJsonObject, type DaemonRouterContext } from "./project-routes.ts"
import { mineDualMemoryTunnels } from "./tunnels.ts"

const MAX_PREFETCH_EMBED_BATCHES = 8
const PREFETCH_BATCH_SIZE = 16
const ALLOWED_HTTP_PREFETCH_REPOS = new Set<string>([DEFAULT_ONNX_HF_REPO])
const inflightHttpPrefetches = new Map<string, Promise<Record<string, unknown>>>()

export async function handleGetSessionTrajectory(
  ctx: DaemonRouterContext,
  projectId: string,
  sessionId: string,
): Promise<Response> {
  const normalizedSessionId =
    sessionId === "_" || sessionId === "blank" ? "" : sessionId.trim()
  const result = querySessionTrajectoryFromDb(ctx.db, {
    projectId,
    sessionId: normalizedSessionId,
    homeDir: ctx.homeDir,
  })
  if (result.state === "project_not_found") {
    return jsonResponse(404, {
      ok: false,
      error: {
        code: "PROJECT_NOT_FOUND",
        message: `Unknown project "${projectId}"`,
      },
    })
  }
  return jsonResponse(200, {
    ...result,
    ok: true,
  })
}

export async function handleGetRecentHumanSessions(
  ctx: DaemonRouterContext,
  projectId: string,
  url: URL,
): Promise<Response> {
  const project = ctx.db
    .query("SELECT * FROM project WHERE project_id = ?")
    .get(projectId) as ProjectRecord | null
  if (!project) {
    return jsonResponse(404, {
      ok: false,
      error: {
        code: "PROJECT_NOT_FOUND",
        message: `Unknown project "${projectId}"`,
      },
    })
  }
  const limitRaw = url.searchParams.get("limit")
  const parsedLimit = limitRaw ? Number.parseInt(limitRaw, 10) : 25
  const sessions = queryRecentHumanSessionsFromDb(ctx.db, {
    projectId: project.project_id,
    query: url.searchParams.get("q") ?? url.searchParams.get("query") ?? undefined,
    branch: url.searchParams.get("branch") ?? undefined,
    moduleId: url.searchParams.get("module") ?? url.searchParams.get("module_id") ?? undefined,
    stage: url.searchParams.get("stage") ?? undefined,
    status: url.searchParams.get("status") ?? undefined,
    harness: url.searchParams.get("harness") ?? undefined,
    limit: Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(100, parsedLimit) : 25,
  })
  return jsonResponse(200, {
    ok: true,
    project_id: project.project_id,
    sessions,
    total: sessions.length,
  })
}

export async function handlePostModelsPrefetch(
  ctx: DaemonRouterContext,
  req: Request,
): Promise<Response> {
  const body = await readBoundedJsonObject(req)

  const offline = body.offline === true || process.env.HIVEMIND_OFFLINE === "1"
  let repo: string | undefined
  if (body.repo !== undefined && body.repo !== null) {
    if (typeof body.repo !== "string") {
      throw new ValidationError("Model repo must be a string", "repo")
    }
    const trimmedRepo = body.repo.trim()
    if (trimmedRepo.length > 0) {
      if (!ALLOWED_HTTP_PREFETCH_REPOS.has(trimmedRepo)) {
        throw new ValidationError(
          `Unsupported ONNX model repo "${trimmedRepo}"; only "${DEFAULT_ONNX_HF_REPO}" is permitted`,
          "repo",
        )
      }
      repo = trimmedRepo
    }
  }

  const dedupKey = `${ctx.homeDir}\0${offline ? "offline" : "online"}\0${repo ?? DEFAULT_ONNX_HF_REPO}`
  const existingTask = inflightHttpPrefetches.get(dedupKey)
  if (existingTask) {
    const sharedPayload = await existingTask
    return jsonResponse(200, sharedPayload)
  }

  const runTask = async (): Promise<Record<string, unknown>> => {
    const offlineFetch = Object.assign(
      async () => {
        throw new Error("Offline mode enabled (prefetch skipped)")
      },
      { preconnect: fetch.preconnect },
    ) as typeof fetch

    const prefetchRes = await prefetchOnnxModel(undefined, {
      homeDir: ctx.homeDir,
      ...(repo ? { repo } : {}),
      ...(offline ? { fetchImpl: offlineFetch, timeoutMs: 2_000 } : { timeoutMs: 30_000 }),
    })

    // Always clear cached fallback embedder state so upgraded ONNX/Ollama/local-dense tiers resolve immediately
    invalidateCachedEmbedders()
    const embedder = await createLocalEmbedder({ homeDir: ctx.homeDir })
    const vecDb = getOrOpenDaemonVectorDb(ctx.db, ctx.homeDir)

    const initialCounts = readVectorChunkCounts(vecDb)
    if (initialCounts.total_chunks === 0) {
      await ctx.runSerialWrite(() => {
        if (ctx.isStopping?.()) return
        const projects = ctx.db.query("SELECT project_id FROM project").all() as Array<{ project_id: string }>
        for (const proj of projects) {
          enqueueProjectMemoryChunks(ctx.db, vecDb, proj.project_id)
        }
      })
    }

    const requeueRes = await ctx.runSerialWrite(() => {
      if (ctx.isStopping?.()) return { requeued: 0, targetModel: embedder.id }
      return requeueMismatchedEmbedModel(vecDb, embedder.id)
    })

    let embedded = 0
    if (embedder.available) {
      for (let batch = 0; batch < MAX_PREFETCH_EMBED_BATCHES; batch += 1) {
        if (ctx.isStopping?.()) break
        const batchRes = await processPendingEmbeddingsBatch(ctx.db, vecDb, embedder, {
          batchSize: PREFETCH_BATCH_SIZE,
          yieldMs: 2,
          skipRequeue: true,
          runSerialWrite: ctx.runSerialWrite,
        })
        embedded += batchRes.embedded
        if (batchRes.processed < PREFETCH_BATCH_SIZE) break
      }
      if (embedded > 0 && !ctx.isStopping?.()) {
        await ctx.runSerialWrite(() => {
          if (!ctx.isStopping?.()) mineDualMemoryTunnels(ctx.db, vecDb)
        })
      }
    }

    const finalCounts = readVectorChunkCounts(vecDb)
    ctx.sse.publish("hubUpdated", {
      kind: "models_prefetch",
      active_model: embedder.id,
      requeued: requeueRes.requeued,
      embedded,
    })

    return {
      ok: prefetchRes.ok || embedder.available,
      prefetch_ok: prefetchRes.ok,
      cached: prefetchRes.cached,
      active_model: embedder.id,
      onnx_available: embedder.id.startsWith("onnx:"),
      requeued: requeueRes.requeued,
      embedded,
      with_vec: finalCounts.with_vec,
      total_chunks: finalCounts.total_chunks,
      ...(prefetchRes.error ? { error: prefetchRes.error } : {}),
    }
  }

  const taskPromise = runTask()
  inflightHttpPrefetches.set(dedupKey, taskPromise)
  try {
    const payload = await taskPromise
    return jsonResponse(200, payload)
  } finally {
    if (inflightHttpPrefetches.get(dedupKey) === taskPromise) {
      inflightHttpPrefetches.delete(dedupKey)
    }
  }
}
