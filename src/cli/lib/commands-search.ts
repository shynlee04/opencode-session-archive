import path from "node:path"
import {
  NotAGitRepoError,
  ValidationError,
  type PalaceHall,
} from "../../core/index.ts"
import { inspectRepositoryGitIdentity } from "../../git-intel/index.ts"
import { resolveHivemindHome } from "../../store/index.ts"
import {
  closeReadOnlyControlPlane,
  openReadOnlyControlPlane,
  openReadOnlyVectorPalace,
} from "../../store/readonly.ts"
import { callMcpTool, discoverDaemon } from "../../daemon/client.ts"
import {
  craftSessionWarmupAsync,
  createLocalEmbedder,
  runHybridPalaceSearch,
} from "../../daemon/index.ts"
import { ensureRepoBootstrappedIfCold } from "./commands-query.ts"
import type { ParsedCliArgs } from "./parse.ts"
import {
  SEARCH_TOKEN_CEILING,
  WARMUP_MAIN_TOKEN_CEILING,
  WARMUP_SUBAGENT_TOKEN_CEILING,
  clampTokenBudget,
  renderBudgetedText,
  serializeBudgetedJson,
  type CliCommandOutcome,
} from "./render.ts"

const VALID_PALACE_HALLS: ReadonlySet<string> = new Set<PalaceHall>([
  "code_contracts",
  "living_artifacts",
  "glossary_terms",
  "loops_gates",
  "turns_intents",
  "deliverables",
  "commits_trailers",
  "decisions_patterns",
])

export async function runSearchCommand(args: ParsedCliArgs, homeDirInput?: string): Promise<CliCommandOutcome> {
  const homeDir = resolveHivemindHome(args.hivemindHome ?? homeDirInput)
  const query = (args.query ?? args.positionals.join(" ")).trim()
  if (!query) throw new ValidationError("search requires a non-empty query", "query")

  const hallRaw = args.hall?.trim()
  if (hallRaw && !VALID_PALACE_HALLS.has(hallRaw)) {
    throw new ValidationError(`Invalid PalaceHall "${hallRaw}"`, "--hall")
  }
  const hall = hallRaw as PalaceHall | undefined
  const limit = Math.max(1, Math.min(50, args.limit ?? 10))
  const maxTokens = clampTokenBudget(args.maxTokens, SEARCH_TOKEN_CEILING)
  const explicitWing = args.wing?.trim() || undefined

  const explicitRepoRequested = args.repoSpecified || args.repo !== "."
  let repoRoot: string | undefined
  let activeWingId = explicitWing
  if (!explicitWing) {
    if (explicitRepoRequested) {
      const id = inspectRepositoryGitIdentity(args.repo)
      repoRoot = id.canonicalRoot
      activeWingId = id.projectId
    } else {
      try {
        const id = inspectRepositoryGitIdentity(".")
        repoRoot = id.canonicalRoot
        activeWingId = id.projectId
      } catch (err) {
        if (!(err instanceof NotAGitRepoError)) throw err
      }
    }
  }

  const formatSearchText = (res: {
    mode: string
    total_hits: number
    hits: ReadonlyArray<{ id: string; kind: string; title: string; snippet: string; score: number; badges?: readonly string[] }>
  }) =>
    renderBudgetedText(
      [
        `Search (${res.mode}, hits=${res.total_hits}): ${query}`,
        ...res.hits.map(
          (h) =>
            `- [${h.kind}] ${h.id} (score=${h.score}${h.badges?.length ? `, ${h.badges.join("|")}` : ""}): ${h.title} — ${h.snippet}`,
        ),
      ],
      maxTokens,
    ).text

  const liveDaemon = await discoverDaemon({ homeDir })
  if (liveDaemon) {
    const res = await callMcpTool<{
      ok: boolean
      mode: string
      total_hits: number
      hits: Array<{ id: string; kind: string; title: string; snippet: string; score: number; badges?: readonly string[] }>
    }>(
      "hivemind_search",
      {
        query,
        ...(explicitRepoRequested && repoRoot ? { repo: repoRoot } : {}),
        ...(explicitWing ? { wing_project_id: explicitWing } : {}),
        ...(!explicitWing && !explicitRepoRequested && activeWingId
          ? { active_wing_project_id: activeWingId }
          : {}),
        ...(args.room ? { room_id: args.room } : {}),
        ...(hall ? { hall } : {}),
        ...(args.includeHistory ? { include_history: true } : {}),
        limit,
        max_tokens: maxTokens,
      },
      { homeDir },
    )
    return {
      exitCode: 0,
      stdout: args.json ? `${JSON.stringify(res)}\n` : formatSearchText(res),
      stderr: "",
    }
  }

  const roDb = openReadOnlyControlPlane(path.join(homeDir, "control-plane.sqlite"))
  const roVecDb = openReadOnlyVectorPalace(path.join(homeDir, "vectors.sqlite"))
  try {
    if (!roDb) {
      const empty = {
        ok: true,
        query,
        mode: "tier2_offline_fallback",
        embedder_id: "fallback:trigram-sparse",
        embedder_available: false,
        relevance_gated: true,
        active_wing_project_id: activeWingId ?? null,
        wing_project_id: activeWingId ?? null,
        include_history: args.includeHistory,
        total_hits: 0,
        hits: [] as Array<Record<string, unknown>>,
      }
      return {
        exitCode: 0,
        stdout: args.json ? serializeBudgetedJson(empty, maxTokens, []).json : formatSearchText({ mode: empty.mode, total_hits: 0, hits: [] }),
        stderr: "",
      }
    }
    const embedder = await createLocalEmbedder({ homeDir })
    const result = await runHybridPalaceSearch(roDb, roVecDb, embedder, {
      query,
      activeWingProjectId: activeWingId,
      explicitWingProjectId: explicitWing ?? (args.repoSpecified ? activeWingId : undefined),
      roomId: args.room,
      hall,
      includeHistory: args.includeHistory,
      limit,
    })
    const hits = [...result.hits]
    if (args.json) {
      const { json } = serializeBudgetedJson({ ok: true, ...result, hits }, maxTokens, [
        () => (hits.length > 3 ? (hits.pop(), true) : false),
        () => (hits.length > 1 ? (hits.pop(), true) : false),
        () => (hits.length > 0 ? (hits.pop(), true) : false),
      ])
      return { exitCode: 0, stdout: json, stderr: "" }
    }
    return {
      exitCode: 0,
      stdout: formatSearchText(result as unknown as Parameters<typeof formatSearchText>[0]),
      stderr: "",
    }
  } finally {
    closeReadOnlyControlPlane(roVecDb)
    closeReadOnlyControlPlane(roDb)
  }
}

export async function runWarmupCommand(args: ParsedCliArgs, homeDirInput?: string): Promise<CliCommandOutcome> {
  const homeDir = resolveHivemindHome(args.hivemindHome ?? homeDirInput)
  const identity = inspectRepositoryGitIdentity(args.repo)
  const mode: "main" | "subagent" = args.mode ?? "main"
  const ceiling = mode === "subagent" ? WARMUP_SUBAGENT_TOKEN_CEILING : WARMUP_MAIN_TOKEN_CEILING
  const maxTokens = clampTokenBudget(args.maxTokens, ceiling)
  const promptHint = args.hint ?? args.query ?? (args.positionals.length > 0 ? args.positionals.join(" ") : undefined)

  const liveDaemon = await discoverDaemon({ homeDir })
  if (liveDaemon) {
    const res = await callMcpTool<Record<string, unknown>>(
      "hivemind_orient",
      {
        repo: identity.canonicalRoot,
        mode,
        ...(args.role ? { role: args.role } : {}),
        ...(promptHint ? { prompt_hint: promptHint } : {}),
        ...(args.paths.length > 0 ? { scope_paths: args.paths } : {}),
        ...(args.runId ? { run_id: args.runId } : {}),
        max_tokens: maxTokens,
      },
      { homeDir },
    )
    if (args.json) return { exitCode: 0, stdout: `${JSON.stringify(res)}\n`, stderr: "" }
    const md = typeof res.summary_markdown === "string" ? res.summary_markdown : JSON.stringify(res)
    return { exitCode: 0, stdout: renderBudgetedText([md], maxTokens).text, stderr: "" }
  }

  ensureRepoBootstrappedIfCold(identity.canonicalRoot, identity.projectId, homeDir)
  const roDb = openReadOnlyControlPlane(path.join(homeDir, "control-plane.sqlite"))!
  const roVecDb = openReadOnlyVectorPalace(path.join(homeDir, "vectors.sqlite"))
  try {
    const embedder = promptHint ? await createLocalEmbedder({ homeDir }) : undefined
    const packet = await craftSessionWarmupAsync(
      roDb,
      roVecDb,
      {
        repoPath: identity.canonicalRoot,
        projectId: identity.projectId,
        mode,
        role: args.role,
        promptHint,
        scopePaths: args.paths,
        runId: args.runId,
        maxTokens,
      },
      { liveHeadSha: identity.headSha, embedder },
    )
    if (!args.json) {
      return { exitCode: 0, stdout: renderBudgetedText([packet.summaryMarkdown], maxTokens).text, stderr: "" }
    }
    const recentCommits = [...packet.recentCommits]
    const relevantSessions = [...packet.relevantSessions]
    const rejectedClaims = [...packet.rejectedClaims]
    const contracts = [...packet.contracts]
    const matchedArtifacts = [...packet.matchedArtifacts]
    const pitfalls = [...packet.pitfalls]
    const overlappingDeliverables = [...packet.overlappingDeliverables]
    const tunnels = [...packet.tunnels]
    const payload: Record<string, unknown> = {
      ok: true,
      mode: packet.mode,
      ...(packet.role ? { role: packet.role } : {}),
      project_id: packet.projectId,
      repo: packet.repoName,
      branch: packet.branch,
      head_sha: packet.headSha ? packet.headSha.slice(0, 12) : null,
      ...(packet.activeLoopSummary ? { active_loop: packet.activeLoopSummary } : {}),
      ...(packet.skeletonPath ? { skeleton_path: packet.skeletonPath } : {}),
      summary_markdown: packet.summaryMarkdown,
      recent_commits: recentCommits,
      relevant_sessions: relevantSessions,
      rejected_claims: rejectedClaims,
      ...(mode === "subagent" ? { contracts, matched_artifacts: matchedArtifacts, pitfalls, overlapping_deliverables: overlappingDeliverables } : {}),
      ...(tunnels.length > 0 ? { tunnels } : {}),
    }
    const { json } = serializeBudgetedJson(payload, maxTokens, [
      () => (tunnels.length > 0 ? (tunnels.pop(), true) : false),
      () => (overlappingDeliverables.length > 0 ? (overlappingDeliverables.pop(), true) : false),
      () => (matchedArtifacts.length > 0 ? (matchedArtifacts.pop(), true) : false),
      () => (pitfalls.length > 0 ? (pitfalls.pop(), true) : false),
      () => (contracts.length > 0 ? (contracts.pop(), true) : false),
      () => (recentCommits.length > 0 ? (recentCommits.pop(), true) : false),
      () => (relevantSessions.length > 0 ? (relevantSessions.pop(), true) : false),
      () => (rejectedClaims.length > 0 ? (rejectedClaims.pop(), true) : false),
    ])
    return { exitCode: 0, stdout: json, stderr: "" }
  } finally {
    closeReadOnlyControlPlane(roVecDb)
    closeReadOnlyControlPlane(roDb)
  }
}
