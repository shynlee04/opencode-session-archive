import { existsSync, realpathSync } from "node:fs"
import path from "node:path"
import {
  EXCLUDED_NOISE_DIRS,
  ValidationError,
  budgetPromptSection,
  formatReceiptBadgeHuman,
  sanitizeHumanText,
} from "../../core/index.ts"
import { callMcpTool, discoverDaemon, fetchDaemonApi } from "../../daemon/client.ts"
import { computeDirtyTreeDigest, inspectRepositoryGitIdentity } from "../../git-intel/index.ts"
import { resolveHivemindHome } from "../../store/index.ts"
import {
  closeReadOnlyControlPlane,
  openReadOnlyControlPlane,
  queryOrientData,
} from "../../store/readonly.ts"
import { startDaemonDetached } from "./commands-daemon.ts"
import type { ParsedCliArgs } from "./parse.ts"
import type { CliCommandOutcome } from "./render.ts"

const VALID_HOOK_HARNESSES = new Set(["antigravity", "gemini", "claude", "cursor", "codex"])

function safeResolveRealpath(rawPath: string): string {
  const abs = path.resolve(rawPath)
  try {
    return realpathSync(abs)
  } catch {
    // intentional: missing or unresolvable workspace path falls back to resolved path
    return abs
  }
}

interface OrientBrief {
  readonly repo: string
  readonly projectId: string
  readonly branch: string
  readonly headSha: string | null
  readonly receipt: string
  readonly siblingOverlapAlert?: string
  readonly activeWorkUnits: ReadonlyArray<{ readonly id: string; readonly status: string; readonly title: string }>
  readonly recentCommits: ReadonlyArray<{ readonly sha: string; readonly summary: string }>
  readonly activePatterns: ReadonlyArray<{ readonly category: string; readonly fixRule: string }>
  readonly activeDecisions: ReadonlyArray<{ readonly summary: string }>
}

function normalizeOrientCommits(
  raw: unknown,
): Array<{ readonly sha: string; readonly summary: string }> {
  if (!Array.isArray(raw)) return []
  const out: Array<{ readonly sha: string; readonly summary: string }> = []
  for (const item of raw) {
    if (typeof item === "string") {
      const trimmed = sanitizeHumanText(item).trim()
      if (!trimmed) continue
      const match = /^([0-9a-f]{7,40})\s+(.*)$/i.exec(trimmed)
      if (match) {
        out.push({ sha: match[1]!.slice(0, 12), summary: match[2]!.trim().slice(0, 80) })
      } else {
        out.push({ sha: "", summary: trimmed.slice(0, 90) })
      }
      continue
    }
    if (item && typeof item === "object") {
      const rec = item as Record<string, unknown>
      const sha = typeof rec.sha === "string" ? rec.sha.trim().slice(0, 12) : ""
      const summary = sanitizeHumanText(String(rec.summary ?? "")).trim().slice(0, 80)
      if (sha || summary) {
        out.push({ sha, summary: summary || "(no message)" })
      }
    }
  }
  return out
}

function normalizeOrientPatterns(
  rawPatterns: unknown,
  rawPitfalls: unknown,
): Array<{ readonly category: string; readonly fixRule: string }> {
  const out: Array<{ readonly category: string; readonly fixRule: string }> = []
  if (Array.isArray(rawPatterns)) {
    for (const item of rawPatterns) {
      if (!item || typeof item !== "object") continue
      const rec = item as Record<string, unknown>
      const category = typeof rec.category === "string" && rec.category.trim() ? rec.category.trim() : "pitfall"
      const fixRule = sanitizeHumanText(String(rec.fix_rule ?? rec.fixRule ?? "")).trim().slice(0, 90)
      if (fixRule) out.push({ category, fixRule })
    }
  }
  if (out.length === 0 && Array.isArray(rawPitfalls)) {
    for (const item of rawPitfalls) {
      if (typeof item === "string") {
        const clean = sanitizeHumanText(item).trim().slice(0, 90)
        if (clean) out.push({ category: "pitfall", fixRule: clean })
      } else if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>
        const category = typeof rec.category === "string" && rec.category.trim() ? rec.category.trim() : "pitfall"
        const fixRule = sanitizeHumanText(String(rec.fix_rule ?? rec.summary ?? "")).trim().slice(0, 90)
        if (fixRule) out.push({ category, fixRule })
      }
    }
  }
  return out
}

function normalizeOrientWorkItems(
  rawWorkUnits: unknown,
  rawWorkstreams: unknown,
): Array<{ readonly id: string; readonly status: string; readonly title: string }> {
  const source = Array.isArray(rawWorkstreams) && rawWorkstreams.length > 0 ? rawWorkstreams : rawWorkUnits
  if (!Array.isArray(source)) return []
  const out: Array<{ readonly id: string; readonly status: string; readonly title: string }> = []
  for (const item of source) {
    if (!item || typeof item !== "object") continue
    const rec = item as Record<string, unknown>
    const id = String(rec.id ?? rec.workstream_id ?? rec.work_unit_id ?? "").trim()
    const status = String(rec.status ?? rec.stage ?? "active").trim()
    const title = sanitizeHumanText(String(rec.title ?? rec.slug ?? "")).trim().slice(0, 80)
    if (id && title) out.push({ id, status, title })
  }
  return out
}

function formatAntigravityOrientBlock(brief: OrientBrief): string {
  const lines = [
    `Repo: ${brief.repo} (${brief.projectId}) | Branch: ${brief.branch} | HEAD: ${brief.headSha ?? "unborn"} | Verification: ${brief.receipt}`,
    ...(brief.siblingOverlapAlert ? [`Alert: ${brief.siblingOverlapAlert}`] : []),
    ...brief.activeWorkUnits.slice(0, 4).map((wu) => `- Workstream [${wu.status}] ${wu.id}: ${wu.title}`),
    ...brief.recentCommits.slice(0, 3).map((c) => (c.sha ? `- Commit ${c.sha}: ${c.summary}` : `- Commit: ${c.summary}`)),
    ...brief.activePatterns.slice(0, 3).map((p) => `- Pitfall (${p.category}): ${p.fixRule}`),
    ...brief.activeDecisions.slice(0, 3).map((d) => `- Decision: ${d.summary}`),
    "Use hivemind_orient, hivemind_search, hivemind_traverse, and hivemind_record MCP tools for live repo context.",
  ]
  const body = budgetPromptSection(lines.join("\n"), 420).text
  return `<hivemind_orient>\n${body}\n</hivemind_orient>`
}

async function resolveOrientBriefForAntigravity(
  repoRoot: string,
  homeDir: string,
): Promise<OrientBrief | null> {
  let identity: ReturnType<typeof inspectRepositoryGitIdentity>
  try {
    identity = inspectRepositoryGitIdentity(repoRoot)
  } catch {
    // intentional: workspace path is not a Git repository
    return null
  }

  try {
    const live = await discoverDaemon({ homeDir, timeoutMs: 1_000 })
    if (live) {
      const res = await callMcpTool<Record<string, unknown>>(
        "hivemind_orient",
        { repo: identity.canonicalRoot, max_tokens: 450 },
        { homeDir, timeoutMs: 2_500 },
      )
      const pulse =
        res.git_pulse && typeof res.git_pulse === "object"
          ? (res.git_pulse as Record<string, unknown>)
          : null
      const decisionsRaw = Array.isArray(res.active_decisions) ? res.active_decisions : []
      const activeDecisions = decisionsRaw
        .map((d) => {
          if (typeof d === "string") return { summary: sanitizeHumanText(d).trim().slice(0, 90) }
          if (d && typeof d === "object") {
            const s = sanitizeHumanText(String((d as Record<string, unknown>).summary ?? "")).trim().slice(0, 90)
            return { summary: s }
          }
          return { summary: "" }
        })
        .filter((d) => d.summary.length > 0)
      return {
        repo: (typeof res.repo === "string" && res.repo.trim()) || identity.name,
        projectId: (typeof res.project_id === "string" && res.project_id.trim()) || identity.projectId,
        branch:
          (typeof res.branch === "string" && res.branch.trim()) ||
          (typeof pulse?.branch === "string" && pulse.branch.trim()) ||
          identity.defaultBranch,
        headSha:
          (typeof res.head_sha === "string" && res.head_sha.trim() ? res.head_sha.trim().slice(0, 12) : null) ??
          (typeof pulse?.head_sha === "string" && pulse.head_sha.trim() ? pulse.head_sha.trim().slice(0, 12) : null) ??
          (identity.headSha ? identity.headSha.slice(0, 12) : null),
        receipt:
          (typeof res.receipt === "string" && res.receipt.trim()) ||
          (typeof pulse?.receipt_badge === "string" && pulse.receipt_badge.trim()) ||
          "No receipt",
        siblingOverlapAlert:
          typeof res.sibling_overlap_alert === "string" && res.sibling_overlap_alert.trim()
            ? res.sibling_overlap_alert.trim()
            : undefined,
        activeWorkUnits: normalizeOrientWorkItems(res.active_work_units, res.active_workstreams),
        recentCommits: normalizeOrientCommits(res.recent_commits),
        activePatterns: normalizeOrientPatterns(res.active_patterns, res.pitfalls),
        activeDecisions,
      }
    }
  } catch {
    // intentional: daemon error falls back cleanly to local read-only SQLite orient
  }

  try {
    const dbPath = path.join(homeDir, "control-plane.sqlite")
    const roDb = openReadOnlyControlPlane(dbPath)
    let data: ReturnType<typeof queryOrientData> | null = null
    if (roDb) {
      try {
        data = queryOrientData(roDb, {
          projectId: identity.projectId,
          canonicalRoot: identity.canonicalRoot,
        })
      } finally {
        closeReadOnlyControlPlane(roDb)
      }
    }
    if (data?.project) {
      let liveHead = identity.headSha
      const latestReceipt = data.recentReceipts[0] ?? null
      let effectiveReceipt = latestReceipt
      if (
        latestReceipt &&
        latestReceipt.is_stale === 0 &&
        latestReceipt.exit_code === 0 &&
        latestReceipt.outcome === "pass"
      ) {
        let drifted = Boolean(liveHead && latestReceipt.git_head_sha !== liveHead)
        if (!drifted && existsSync(identity.canonicalRoot)) {
          try {
            const liveDigest = await computeDirtyTreeDigest(identity.canonicalRoot, {
              includeUntracked: true,
              excludePrefixes: EXCLUDED_NOISE_DIRS,
            })
            if (liveDigest.headSha) liveHead = liveDigest.headSha
            if (
              (liveDigest.headSha && latestReceipt.git_head_sha !== liveDigest.headSha) ||
              liveDigest.dirtyTreeDigest !== latestReceipt.dirty_tree_digest
            ) {
              drifted = true
            }
          } catch {
            // intentional: unreadable repo checkout falls back to stored receipt state
          }
        }
        if (drifted) {
          effectiveReceipt = { ...latestReceipt, is_stale: 1 as const }
        }
      }
      return {
        repo: identity.name,
        projectId: identity.projectId,
        branch: identity.defaultBranch,
        headSha: liveHead ? liveHead.slice(0, 12) : null,
        receipt: formatReceiptBadgeHuman(effectiveReceipt),
        activeWorkUnits: data.activeWorkUnits.slice(0, 4).map((wu) => ({
          id: wu.work_unit_id,
          status: wu.status,
          title: sanitizeHumanText(wu.title),
        })),
        recentCommits: data.recentCommits.slice(0, 3).map((cb) => ({
          sha: cb.commit_sha.slice(0, 12),
          summary: sanitizeHumanText(cb.summary).slice(0, 80),
        })),
        activePatterns: data.activePatterns.slice(0, 3).map((p) => ({
          category: p.category,
          fixRule: sanitizeHumanText(p.fix_rule).slice(0, 90),
        })),
        activeDecisions: data.activeDecisions.slice(0, 3).map((d) => ({
          summary: sanitizeHumanText(d.summary).slice(0, 90),
        })),
      }
    }
  } catch {
    // intentional: unreadable local SQLite falls back to minimal Git-anchored orient brief
  }

  return {
    repo: identity.name,
    projectId: identity.projectId,
    branch: identity.defaultBranch,
    headSha: identity.headSha ? identity.headSha.slice(0, 12) : null,
    receipt: "No receipt",
    activeWorkUnits: [],
    recentCommits: [],
    activePatterns: [],
    activeDecisions: [],
  }
}

async function runAntigravitySessionStartHook(
  args: ParsedCliArgs,
  stdinText: string | undefined,
  homeDirInput?: string,
): Promise<CliCommandOutcome> {
  const emptyOk: CliCommandOutcome = { exitCode: 0, stdout: "{}\n", stderr: "" }
  const homeDir = resolveHivemindHome(args.hivemindHome ?? homeDirInput)

  let rawText = ""
  try {
    rawText = stdinText !== undefined ? stdinText : await new Response(Bun.stdin.stream()).text()
  } catch {
    // intentional: unreadable stdin fails soft with empty hook payload
    return emptyOk
  }

  const candidatePaths: string[] = []
  if (args.repo && args.repo !== ".") {
    candidatePaths.push(args.repo)
  }

  if (rawText.trim()) {
    try {
      const parsed = JSON.parse(rawText) as Record<string, unknown>
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        if (Array.isArray(parsed.workspacePaths)) {
          for (const p of parsed.workspacePaths) {
            if (typeof p === "string" && p.trim()) candidatePaths.push(p.trim())
          }
        }
        if (typeof parsed.cwd === "string" && parsed.cwd.trim()) {
          candidatePaths.push(parsed.cwd.trim())
        }
      }
    } catch {
      // intentional: malformed Antigravity hook stdin fails soft without crashing SessionStart
      return emptyOk
    }
  }

  const dedupedRoots: string[] = []
  const seen = new Set<string>()
  for (const rawPath of candidatePaths) {
    if (!existsSync(rawPath)) continue
    const real = safeResolveRealpath(rawPath)
    if (!seen.has(real)) {
      seen.add(real)
      dedupedRoots.push(real)
    }
  }

  for (const candidate of dedupedRoots) {
    const brief = await resolveOrientBriefForAntigravity(candidate, homeDir)
    if (brief) {
      const systemMessage = formatAntigravityOrientBlock(brief)
      return {
        exitCode: 0,
        stdout: `${JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage } }] })}\n`,
        stderr: "",
      }
    }
  }

  return emptyOk
}

export async function runHookCommand(
  args: ParsedCliArgs,
  stdinText: string | undefined,
  homeDirInput?: string,
): Promise<CliCommandOutcome> {
  const harness = args.positionals[0]?.trim().toLowerCase() ?? ""
  if (!VALID_HOOK_HARNESSES.has(harness)) {
    throw new ValidationError(
      `hook requires harness <antigravity|claude|cursor|codex> (got "${harness}")`,
      "harness",
    )
  }

  if (harness === "antigravity" || harness === "gemini") {
    return await runAntigravitySessionStartHook(args, stdinText, homeDirInput)
  }

  const strictJsonMode = args.json
  const failSoftOutput: CliCommandOutcome = { exitCode: 0, stdout: "{}\n", stderr: "" }

  let rawText = ""
  try {
    rawText = stdinText !== undefined ? stdinText : await new Response(Bun.stdin.stream()).text()
  } catch (err) {
    if (strictJsonMode) throw err
    return failSoftOutput
  }

  if (!rawText.trim()) {
    if (strictJsonMode) {
      throw new ValidationError(`hook ${harness} requires JSON payload on stdin`, "stdin")
    }
    return failSoftOutput
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (err) {
    if (strictJsonMode) {
      throw new ValidationError(
        `Invalid ${harness} hook JSON: ${err instanceof Error ? err.message : String(err)}`,
        "stdin",
      )
    }
    return failSoftOutput
  }
  if (!parsed || typeof parsed !== "object") {
    if (strictJsonMode) {
      throw new ValidationError(`hook ${harness} payload must be a JSON object or event array`, "stdin")
    }
    return failSoftOutput
  }

  const homeDir = resolveHivemindHome(args.hivemindHome ?? homeDirInput)
  try {
    await startDaemonDetached(homeDir)
    const repoParam = args.repo && args.repo !== "." ? `?repo=${encodeURIComponent(path.resolve(args.repo))}` : ""
    const res = await fetchDaemonApi<{
      ok: boolean
      harness: string
      project_id: string | null
      runs_updated: number
      deltas_updated: number
    }>(`/hooks/${harness}${repoParam}`, {
      homeDir,
      method: "POST",
      body: parsed,
      timeoutMs: 3_000,
    })

    if (strictJsonMode) {
      return { exitCode: 0, stdout: `${JSON.stringify(res)}\n`, stderr: "" }
    }
    if (harness === "claude" || harness === "cursor") {
      return failSoftOutput
    }
    return {
      exitCode: 0,
      stdout: `Hook ${harness}: project=${res.project_id ?? "unmatched"}, runs_updated=${res.runs_updated}, deltas_updated=${res.deltas_updated}\n`,
      stderr: "",
    }
  } catch (err) {
    if (strictJsonMode) throw err
    return failSoftOutput
  }
}
