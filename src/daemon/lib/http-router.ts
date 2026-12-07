import { NotAGitRepoError, ValidationError } from "../../core/index.ts"
import { ForbiddenPrivateStoreError } from "../../observers/index.ts"
import { queryGraphInspect } from "../../store/readonly.ts"
import { authorizeDaemonRequest, jsonResponse, parseRequestUrl } from "./auth.ts"
import { DAEMON_API_VERSION, DAEMON_CAPABILITIES } from "./client-autostart.ts"
import { handlePostHook } from "./hook-routes.ts"
import { executeOrientTool, executeSearchTool, handleMcpHttpRequest } from "./mcp-server.ts"
import {
  PayloadTooLargeError,
  buildProjectsSummary,
  handleGetHub,
  handlePostAutoSplit,
  handlePostHandoff,
  handlePostIngestMap,
  handlePostInit,
  handlePostReassignWorkstream,
  handlePostStageHandoff,
  readBoundedBodyText,
  readBoundedJsonObject,
  resolveProjectByIdOrThrow,
  type DaemonRouterContext,
} from "./project-routes.ts"
import { handlePostRun } from "./run-route.ts"
import { inspectSetupReadiness } from "./setup-readiness.ts"
import {
  handleGetRecentHumanSessions,
  handleGetSessionTrajectory,
  handlePostModelsPrefetch,
} from "./trajectory-routes.ts"

export type { DaemonRouterContext }

function decodePathSegment(raw: string, field: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    throw new ValidationError(`Malformed percent-encoding in ${field}`, field)
  }
}

export async function routeDaemonHttpRequest(
  req: Request,
  ctx: DaemonRouterContext,
): Promise<Response> {
  try {
    const url = parseRequestUrl(req.url)
    const pathname = url.pathname

    if (req.method === "GET" && pathname === "/health") {
      const auth = authorizeDaemonRequest(req, ctx.token, { requireBearer: false, parsedUrl: url })
      if (!auth.ok) {
        return jsonResponse(auth.status, { ok: false, error: { code: auth.code, message: auth.message } })
      }
      const projects = Number(
        (ctx.db.query("SELECT COUNT(*) AS cnt FROM project").get() as { cnt?: number } | null)?.cnt ?? 0,
      )
      return jsonResponse(200, {
        ok: true,
        pid: process.pid,
        version: ctx.version,
        api_version: DAEMON_API_VERSION,
        capabilities: [...DAEMON_CAPABILITIES],
        projects,
        uptime_ms: Math.max(0, Date.now() - ctx.startedAt),
      })
    }

    const auth = authorizeDaemonRequest(req, ctx.token, { requireBearer: true, parsedUrl: url })
    if (!auth.ok) {
      return jsonResponse(auth.status, { ok: false, error: { code: auth.code, message: auth.message } })
    }

    const hbSessionId = req.headers.get("x-hivemind-session-id")?.trim()
    if (hbSessionId) {
      ctx.recordLiveSessionHeartbeat?.(hbSessionId)
    }

    if (req.method === "POST" && pathname === "/mcp") {
      const rawBody = await readBoundedBodyText(req)
      const clientRepoHeader = req.headers.get("x-hivemind-repo")?.trim() || null
      return await handleMcpHttpRequest(rawBody, ctx, { clientRepoHeader })
    }

    if (req.method === "GET" && pathname === "/events") {
      ctx.setRequestTimeout?.(req, 0)
      return ctx.sse.subscribe(req.signal)
    }

    if (req.method === "GET" && pathname === "/api/setup") {
      return jsonResponse(200, inspectSetupReadiness(ctx.db, ctx))
    }

    if (req.method === "POST" && pathname === "/api/models/prefetch") {
      return await handlePostModelsPrefetch(ctx, req)
    }

    if (req.method === "GET" && pathname === "/api/projects") {
      return jsonResponse(200, { ok: true, projects: await buildProjectsSummary(ctx.db) })
    }

    if (req.method === "POST" && pathname === "/api/handoffs/stage") {
      return await handlePostStageHandoff(ctx, undefined, req)
    }

    if (req.method === "POST" && pathname === "/api/workstreams/reassign") {
      return await handlePostReassignWorkstream(ctx, undefined, req)
    }

    if ((req.method === "GET" || req.method === "POST") && pathname === "/api/search") {
      const repoOptions = {
        clientRepoHeader: req.headers.get("x-hivemind-repo")?.trim() || null,
        disallowImplicitCwd: true,
      }
      const body = req.method === "POST" ? await readBoundedJsonObject(req) : {}
      const qParam = url.searchParams.get("query") ?? url.searchParams.get("q")
      const query =
        typeof body.query === "string"
          ? body.query
          : typeof body.q === "string"
            ? body.q
            : qParam ?? ""
      const repoParam = url.searchParams.get("repo") ?? url.searchParams.get("repo_path")
      const limitParam = url.searchParams.get("limit")
      const maxTokParam = url.searchParams.get("max_tokens")
      const payload = await executeSearchTool(
        ctx,
        {
          ...body,
          query,
          ...(body.repo === undefined && body.repo_path === undefined && repoParam ? { repo: repoParam } : {}),
          ...(body.wing_project_id === undefined && url.searchParams.get("wing_project_id")
            ? { wing_project_id: url.searchParams.get("wing_project_id") }
            : {}),
          ...(body.room_id === undefined && url.searchParams.get("room_id")
            ? { room_id: url.searchParams.get("room_id") }
            : {}),
          ...(body.hall === undefined && url.searchParams.get("hall") ? { hall: url.searchParams.get("hall") } : {}),
          ...(body.include_history === undefined && url.searchParams.get("include_history") === "true"
            ? { include_history: true }
            : {}),
          ...(body.limit === undefined && limitParam ? { limit: Number.parseInt(limitParam, 10) } : {}),
          ...(body.max_tokens === undefined && maxTokParam ? { max_tokens: Number.parseInt(maxTokParam, 10) } : {}),
        },
        repoOptions,
      )
      return jsonResponse(200, payload)
    }

    if ((req.method === "GET" || req.method === "POST") && pathname === "/api/warmup") {
      const repoOptions = {
        clientRepoHeader: req.headers.get("x-hivemind-repo")?.trim() || null,
        disallowImplicitCwd: true,
      }
      const body = req.method === "POST" ? await readBoundedJsonObject(req) : {}
      const repoParam = url.searchParams.get("repo") ?? url.searchParams.get("repo_path")
      const scopeParam = url.searchParams.get("scope_paths") ?? url.searchParams.get("paths")
      const maxTokParam = url.searchParams.get("max_tokens")
      const payload = await executeOrientTool(
        ctx,
        {
          ...body,
          ...(body.repo === undefined && body.repo_path === undefined && repoParam ? { repo: repoParam } : {}),
          ...(body.mode === undefined && url.searchParams.get("mode") ? { mode: url.searchParams.get("mode") } : {}),
          ...(body.role === undefined && url.searchParams.get("role") ? { role: url.searchParams.get("role") } : {}),
          ...(body.prompt_hint === undefined && url.searchParams.get("prompt_hint")
            ? { prompt_hint: url.searchParams.get("prompt_hint") }
            : {}),
          ...(body.run_id === undefined && url.searchParams.get("run_id") ? { run_id: url.searchParams.get("run_id") } : {}),
          ...(body.scope_paths === undefined && body.paths === undefined && scopeParam
            ? { scope_paths: scopeParam.split(",").map((s) => s.trim()).filter(Boolean) }
            : {}),
          ...(body.max_tokens === undefined && maxTokParam ? { max_tokens: Number.parseInt(maxTokParam, 10) } : {}),
        },
        repoOptions,
      )
      return jsonResponse(200, payload)
    }

    const recentSessionsMatch = /^\/api\/projects\/([^/]+)\/sessions\/recent$/.exec(pathname)
    if (recentSessionsMatch && req.method === "GET") {
      const projectId = decodePathSegment(recentSessionsMatch[1]!, "project_id")
      return await handleGetRecentHumanSessions(ctx, projectId, url)
    }

    const sessionTrajectoryMatch = /^\/api\/projects\/([^/]+)\/sessions\/([^/]*)\/trajectory$/.exec(pathname)
    if (sessionTrajectoryMatch && req.method === "GET") {
      const projectId = decodePathSegment(sessionTrajectoryMatch[1]!, "project_id")
      const sessionId = decodePathSegment(sessionTrajectoryMatch[2] ?? "", "session_id")
      return await handleGetSessionTrajectory(ctx, projectId, sessionId)
    }

    const projectNestedMatch =
      /^\/api\/projects\/([^/]+)\/(handoffs\/stage|workstreams\/reassign)$/.exec(pathname)
    if (projectNestedMatch && req.method === "POST") {
      const projectId = decodePathSegment(projectNestedMatch[1]!, "project_id")
      const nestedAction = projectNestedMatch[2]!
      if (nestedAction === "handoffs/stage") return await handlePostStageHandoff(ctx, projectId, req)
      return await handlePostReassignWorkstream(ctx, projectId, req)
    }

    const projectActionMatch =
      /^\/api\/projects\/([^/]+)\/(hub|graph|orient|search|warmup|init|ingest-map|run|handoff|autosplit)$/.exec(pathname)
    if (projectActionMatch) {
      const projectId = decodePathSegment(projectActionMatch[1]!, "project_id")
      const action = projectActionMatch[2]!
      if (req.method === "GET" && action === "hub") return await handleGetHub(ctx, projectId)
      if (req.method === "GET" && action === "graph") {
        const project = resolveProjectByIdOrThrow(ctx.db, projectId)
        const depth: 1 | 2 = url.searchParams.get("depth") === "2" ? 2 : 1
        const kindsParam = url.searchParams.get("kinds")
        const limitParam = url.searchParams.get("limit")
        const parsedLimit = limitParam ? Number.parseInt(limitParam, 10) : 50
        return jsonResponse(
          200,
          queryGraphInspect(ctx.db, {
            projectId: project.project_id,
            nodeId: url.searchParams.get("node_id") ?? undefined,
            query: url.searchParams.get("q") ?? undefined,
            depth,
            kinds: kindsParam ? kindsParam.split(",").map((s) => s.trim()).filter(Boolean) : undefined,
            limit: Number.isFinite(parsedLimit) ? parsedLimit : 50,
          }),
        )
      }
      if (req.method === "GET" && action === "orient") {
        const project = resolveProjectByIdOrThrow(ctx.db, projectId)
        const pathsParam = url.searchParams.get("paths")
        const maxTokParam = url.searchParams.get("max_tokens")
        const payload = await executeOrientTool(ctx, {
          repo: project.canonical_root,
          ...(url.searchParams.get("run_id") ? { run_id: url.searchParams.get("run_id") } : {}),
          ...(pathsParam ? { paths: pathsParam.split(",").map((s) => s.trim()).filter(Boolean) } : {}),
          ...(maxTokParam ? { max_tokens: Number.parseInt(maxTokParam, 10) } : {}),
        })
        return jsonResponse(200, payload)
      }
      if ((req.method === "GET" || req.method === "POST") && action === "warmup") {
        const project = resolveProjectByIdOrThrow(ctx.db, projectId)
        const body = req.method === "POST" ? await readBoundedJsonObject(req) : {}
        const scopeParam = url.searchParams.get("scope_paths") ?? url.searchParams.get("paths")
        const maxTokParam = url.searchParams.get("max_tokens")
        const payload = await executeOrientTool(ctx, {
          ...body,
          repo: project.canonical_root,
          ...(body.mode === undefined && url.searchParams.get("mode") ? { mode: url.searchParams.get("mode") } : {}),
          ...(body.role === undefined && url.searchParams.get("role") ? { role: url.searchParams.get("role") } : {}),
          ...(body.prompt_hint === undefined && url.searchParams.get("prompt_hint")
            ? { prompt_hint: url.searchParams.get("prompt_hint") }
            : {}),
          ...(body.run_id === undefined && url.searchParams.get("run_id") ? { run_id: url.searchParams.get("run_id") } : {}),
          ...(body.scope_paths === undefined && body.paths === undefined && scopeParam
            ? { scope_paths: scopeParam.split(",").map((s) => s.trim()).filter(Boolean) }
            : {}),
          ...(body.max_tokens === undefined && maxTokParam ? { max_tokens: Number.parseInt(maxTokParam, 10) } : {}),
        })
        return jsonResponse(200, payload)
      }
      if ((req.method === "GET" || req.method === "POST") && action === "search") {
        const project = resolveProjectByIdOrThrow(ctx.db, projectId)
        const body = req.method === "POST" ? await readBoundedJsonObject(req) : {}
        const qParam = url.searchParams.get("query") ?? url.searchParams.get("q")
        const query =
          typeof body.query === "string"
            ? body.query
            : typeof body.q === "string"
              ? body.q
              : qParam ?? ""
        const limitParam = url.searchParams.get("limit")
        const maxTokParam = url.searchParams.get("max_tokens")
        const payload = await executeSearchTool(ctx, {
          ...body,
          query,
          repo: project.canonical_root,
          wing_project_id: typeof body.wing_project_id === "string" ? body.wing_project_id : project.project_id,
          ...(body.room_id === undefined && url.searchParams.get("room_id")
            ? { room_id: url.searchParams.get("room_id") }
            : {}),
          ...(body.hall === undefined && url.searchParams.get("hall") ? { hall: url.searchParams.get("hall") } : {}),
          ...(body.include_history === undefined && url.searchParams.get("include_history") === "true"
            ? { include_history: true }
            : {}),
          ...(body.limit === undefined && limitParam ? { limit: Number.parseInt(limitParam, 10) } : {}),
          ...(body.max_tokens === undefined && maxTokParam ? { max_tokens: Number.parseInt(maxTokParam, 10) } : {}),
        })
        return jsonResponse(200, payload)
      }
      if (req.method === "POST" && action === "init") return await handlePostInit(ctx, projectId, req)
      if (req.method === "POST" && action === "ingest-map") return await handlePostIngestMap(ctx, projectId, req)
      if (req.method === "POST" && action === "run") return await handlePostRun(ctx, projectId, req)
      if (req.method === "POST" && action === "handoff") return await handlePostHandoff(ctx, projectId, req)
      if (req.method === "POST" && action === "autosplit") return await handlePostAutoSplit(ctx, projectId, req)
    }

    const hookMatch = /^\/hooks\/([^/]+)$/.exec(pathname)
    if (req.method === "POST" && hookMatch) {
      return await handlePostHook(ctx, decodePathSegment(hookMatch[1]!, "harness"), req, url)
    }

    return jsonResponse(404, {
      ok: false,
      error: { code: "NOT_FOUND", message: `Route not found: ${req.method} ${pathname}` },
    })
  } catch (err) {
    if (err instanceof PayloadTooLargeError) {
      return jsonResponse(413, { ok: false, error: { code: err.code, message: err.message } })
    }
    if (err instanceof URIError) {
      return jsonResponse(400, {
        ok: false,
        error: { code: "VALIDATION_ERROR", message: err.message },
      })
    }
    if (err instanceof ValidationError || err instanceof NotAGitRepoError || err instanceof ForbiddenPrivateStoreError) {
      return jsonResponse(400, {
        ok: false,
        error: { code: err.code, message: err.message },
      })
    }
    return jsonResponse(500, {
      ok: false,
      error: { code: "INTERNAL_ERROR", message: err instanceof Error ? err.message : String(err) },
    })
  }
}
