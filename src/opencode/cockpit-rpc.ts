import { existsSync } from "node:fs"
import path from "node:path"
import type { Database } from "bun:sqlite"
import type { Plugin } from "@opencode/plugin"
import { buildSubstrateSnapshotFromDb, hasTable, safeQueryAll, safeQueryGet, withReadOnlyIndexDb } from "../cli-renderers.ts"
import {
  dispatchPauseAgent, dispatchPermissionReply, dispatchSteerPrompt, runImpactedTestsAsync, toPermissionDecision,
  type CockpitPermissionClient, type CockpitSessionClient,
} from "../control/action-dispatch.ts"
import { buildCockpitSnapshot, createCockpitState } from "../control/cockpit-state.ts"
import { createHandoffPacket, executeCrossHarnessHandoff, projectRegistryCatalogToCockpitHarnesses } from "../control/handoff.ts"
import { normalizeHarnessKey, routeNaturalLanguageIntent } from "../control/intent-router.ts"
import { runL2DriftAudit } from "../governance/frontmatter-graph.ts"
import { assessGovernanceReadiness } from "../governance/readiness.ts"
import { queryRecurringErrorPatterns } from "../kb/error-patterns.ts"
import { buildWorkflowNudges, detectReferencePinDrift, type CloseoutNudgeSignal } from "../kb/reference-pins.ts"
import { DEFAULT_ACP_REGISTRY_DIR, loadRegistryCatalog, resolveRegistryPayload, type RawRegistryPayload } from "../registry/acp-registry.ts"
import {
  COCKPIT_RPC, COCKPIT_UPDATED_EVENT, cockpitRpcContract,
  type AgentRunStatus, type AgentRunSummary, type CockpitActionItem, type CockpitSnapshot,
  type CockpitUpdatedEvent, type PlainTimelineEntry, type RegistryHarnessEntry,
  type SubstrateSnapshotOutput, type VerificationReceiptOutcome, type VerificationReceiptRecord,
} from "../rpc.ts"

export interface BuildLiveCockpitSnapshotInput {
  readonly projectRoot: string; readonly archiveDir: string; readonly indexDbPath: string
  readonly sessionID?: string; readonly registryDir?: string; readonly probeLocalClis?: boolean
  readonly bypassRegistryCache?: boolean; readonly lastReceipt?: VerificationReceiptRecord | null
  readonly resolvedActionIds?: ReadonlySet<string>; readonly lastNotice?: string
}
export interface RegisterCockpitRpcDeps {
  readonly activeWorktreeRoot: string; readonly archiveDir: string; readonly indexDbPath: string
  readonly registryDir?: string; readonly probeLocalClis?: boolean; readonly bypassRegistryCache?: boolean
}
export interface CockpitRpcEmitHandle { readonly emitUpdated: (sessionID: string | undefined, reason: string) => void }
interface RawRpcRegistration {
  readonly emit?: (event: string, data: Record<string, unknown>) => unknown
  readonly events?: { readonly emit?: (event: string, data: Record<string, unknown>) => unknown }
}
interface DbReceiptRow {
  readonly receipt_uri: string; readonly session_id: string; readonly command: string; readonly cwd: string
  readonly exit_code: number; readonly outcome: string; readonly git_head_sha: string
  readonly worktree_tree_sha: string; readonly test_files_sha256_json: string; readonly duration_ms: number; readonly executed_at: number
}
interface DbDelegationRow {
  readonly call_id: string; readonly child_session_id: string; readonly harness: string
  readonly agent: string | null; readonly verified_outcome: string; readonly blocker_summary: string | null; readonly tool_error_count: number
}

const REGISTRY_CACHE_TTL_MS = 60_000
const registryCache = new Map<string, { readonly loadedAt: number; readonly harnesses: readonly RegistryHarnessEntry[] }>()

const SANITIZE_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/hm:\/\/verification-receipt\/ses_[A-Za-z0-9_-]+\/([A-Za-z0-9_-]+)/g, "receipt $1"],
  [/\s*\(ses_[A-Za-z0-9_-]+\)/g, ""], [/\bses_[A-Za-z0-9_-]+\b/g, "active session"],
  [/\b(?:pagerank|mudball)\b/gi, "coordination"], [/\bgod\s+(?:file|symbol)s?\b/gi, "large module"],
  [/\bhidden\s+coupling\b/gi, "linked file"], [/\bast\s+est(?:imate|\.)?/gi, "summary"],
  [/(?<![A-Z])(?:VERIFIED_)?FRESH(?![A-Z])/g, "verified"], [/(?<![A-Z])(?:VERIFIED_)?SLICE(?![A-Z])/g, "partial"],
  [/(?<![A-Z])(?:VERIFIED_)?STALE(?![A-Z])/g, "outdated"], [/\binterface\s+(?=[A-Za-z_])/g, "type "],
]
const HARNESS_LABELS: Readonly<Record<string, string>> = {
  opencode: "OpenCode", devin: "Devin", antigravity: "Antigravity", claude: "Claude Code", codex: "Codex", cursor: "Cursor",
}
const FALLBACK_REGISTRY_PAYLOAD: RawRegistryPayload = {
  source: "payload",
  agents: ([
    ["opencode", "OpenCode", "2.4.4", "opencode"], ["devin", "Devin", "local", "devin"],
    ["antigravity-acp", "Antigravity", "local", "antigravity-acp"],
    ["claude-acp", "Claude Code", "local", "@agentclientprotocol/claude-agent-acp"],
    ["codex-acp", "Codex", "local", "@agentclientprotocol/codex-acp"], ["cursor", "Cursor", "local", "@cursor/acp"],
  ] as const).map(([id, name, version, pkg]) => ({
    id, name, version, description: `${name} harness`, distribution: { npx: { package: pkg } },
  })),
}
const sanitizeHumanCopy = (raw: string | null | undefined, fallback = ""): string => {
  if (!raw) return fallback
  let cleaned = raw.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim()
  if (!cleaned) return fallback
  for (const [pattern, replacement] of SANITIZE_RULES) cleaned = cleaned.replace(pattern, replacement)
  return cleaned.replace(/\s{2,}/g, " ").trim() || fallback
}
export const clearCockpitRegistryCache = (): void => registryCache.clear()

function loadCachedCockpitHarnesses(registryDir?: string, probeLocalClis = true, bypassCache = false): readonly RegistryHarnessEntry[] {
  const resolvedDir = registryDir?.trim() || process.env.HIVEMIND_ACP_REGISTRY_DIR?.trim() || DEFAULT_ACP_REGISTRY_DIR
  const cacheKey = `${resolvedDir}\0${probeLocalClis ? "1" : "0"}`
  const cached = bypassCache ? undefined : registryCache.get(cacheKey)
  if (cached && Date.now() - cached.loadedAt < REGISTRY_CACHE_TTL_MS) return cached.harnesses

  let catalog
  try {
    catalog = existsSync(resolvedDir)
      ? loadRegistryCatalog({ registryDir: resolvedDir, probeLocalClis })
      : resolveRegistryPayload(FALLBACK_REGISTRY_PAYLOAD, { probeLocalClis })
  } catch {
    catalog = resolveRegistryPayload(FALLBACK_REGISTRY_PAYLOAD, { probeLocalClis })
  }
  const harnesses = projectRegistryCatalogToCockpitHarnesses(catalog)
  registryCache.set(cacheKey, { loadedAt: Date.now(), harnesses })
  return harnesses
}

const normalizeReceiptOutcome = (raw: string, exitCode: number | null): VerificationReceiptOutcome => {
  const lower = raw.trim().toLowerCase()
  return lower === "pass" && exitCode === 0 ? "pass" : lower === "cancelled" || lower === "timeout" ? lower : "fail"
}
function readLatestDbReceipt(roDb: Database | null, sessionID: string, staleCount: number): VerificationReceiptRecord | null {
  if (!roDb || !hasTable(roDb, "verification_receipt")) return null
  const cols = "receipt_uri, session_id, command, cwd, exit_code, outcome, git_head_sha, worktree_tree_sha, test_files_sha256_json, duration_ms, executed_at"
  const row = (sessionID !== "unknown" ? safeQueryGet<DbReceiptRow>(roDb, `SELECT ${cols} FROM verification_receipt WHERE session_id = ? ORDER BY executed_at DESC, rowid DESC LIMIT 1`, sessionID) : null)
    ?? safeQueryGet<DbReceiptRow>(roDb, `SELECT ${cols} FROM verification_receipt ORDER BY executed_at DESC, rowid DESC LIMIT 1`)
  if (!row) return null
  let testFilesSha256: Record<string, string> = {}
  try { const p = JSON.parse(row.test_files_sha256_json || "{}") as unknown; if (p && typeof p === "object" && !Array.isArray(p)) testFilesSha256 = p as Record<string, string> } catch {}
  const outcome = normalizeReceiptOutcome(row.outcome, row.exit_code)
  return {
    receiptUri: row.receipt_uri, sessionId: row.session_id, command: sanitizeHumanCopy(row.command, "bun test"),
    cwd: row.cwd, exitCode: row.exit_code, outcome, checksFresh: outcome === "pass" && row.exit_code === 0 && staleCount === 0,
    gitHeadSha: row.git_head_sha, worktreeTreeSha: row.worktree_tree_sha, testFilesSha256,
    stdoutExcerpt: "", stderrExcerpt: "", durationMs: row.duration_ms ?? 0,
    executedAt: Number.isFinite(row.executed_at) ? new Date(row.executed_at).toISOString() : new Date().toISOString(),
  }
}
const summarizeChangedPaths = (paths: readonly string[], trackedCount: number): string =>
  paths.length === 0 ? `${trackedCount} tracked files` : paths.length === 1 ? path.basename(paths[0]!) : `${path.basename(paths[0]!)} (+${paths.length - 1} files)`
const formatHarnessLabel = (harness: string): string => HARNESS_LABELS[normalizeHarnessKey(harness)] ?? sanitizeHumanCopy(harness, "Worker")
function readChangedPathsReadOnly(roDb: Database | null, sessionID: string): readonly string[] {
  if (!roDb || sessionID === "unknown") return []
  if (hasTable(roDb, "file_touch")) {
    const touched = safeQueryAll<{ normalized_path: string }>(roDb, "SELECT DISTINCT normalized_path FROM file_touch WHERE session_id = ? AND op IN ('write','edit','patch','apply_patch') ORDER BY t DESC LIMIT 8", sessionID).map((r) => r.normalized_path).filter(Boolean)
    if (touched.length > 0) return touched
  }
  return hasTable(roDb, "file_read_ledger")
    ? safeQueryAll<{ normalized_path: string }>(roDb, "SELECT normalized_path FROM file_read_ledger WHERE session_id = ? ORDER BY read_seq DESC LIMIT 8", sessionID).map((r) => r.normalized_path).filter(Boolean)
    : []
}

function projectAgentsAndTimeline(
  roDb: Database | null, legacy: SubstrateSnapshotOutput, currentGoal: string,
  effectiveReceipt: VerificationReceiptRecord | null, checksFresh: boolean,
): { readonly agents: readonly AgentRunSummary[]; readonly timeline: readonly PlainTimelineEntry[] } {
  const sid = legacy.resolvedSessionID
  const trackedCount = legacy.counts.freshFiles + legacy.counts.sliceFiles + legacy.counts.staleFiles
  const leadPaths = readChangedPathsReadOnly(roDb, sid)
  const leadFailed = effectiveReceipt !== null && effectiveReceipt.outcome === "fail"
  const leadStatus: AgentRunStatus = checksFresh ? "Verified pass"
    : leadFailed ? (effectiveReceipt.exitCode ? `Claimed done — check failed (exit ${effectiveReceipt.exitCode})` : "Claimed done — check failed") : "Working"
  const leadCheck = checksFresh ? `Verified pass: ${effectiveReceipt?.command ?? "checks"} (exit 0)`
    : leadFailed ? `Check failed (exit ${effectiveReceipt?.exitCode ?? 1}): ${effectiveReceipt?.command ?? "checks"}` : "Checks pending for current edits"

  const agents: AgentRunSummary[] = [{
    id: "lead-opencode", ...(sid !== "unknown" ? { sessionId: sid } : {}),
    name: "Lead", harness: "opencode", harnessLabel: "OpenCode", role: "Coordinator",
    status: leadStatus, currentTask: currentGoal,
    changedFilesSummary: summarizeChangedPaths(leadPaths, trackedCount), changedPaths: leadPaths,
    latestCheck: sanitizeHumanCopy(leadCheck, "Checks pending"), verifiedOutcome: checksFresh,
    claimedDone: checksFresh || leadFailed, lastCheckExitCode: effectiveReceipt?.exitCode ?? null, lastUpdated: "just now",
  }]

  const timeline: PlainTimelineEntry[] = [...legacy.recentPivots].reverse().slice(-8).map((p, idx) => ({
    id: `tl-pivot-${p.seq}-${idx}`, time: `${String(idx + 1).padStart(2, "0")}:00`,
    kind: p.pivotKind.includes("goal") ? "goal" : p.pivotKind.includes("verif") ? "verified" : p.pivotKind.includes("handoff") ? "handoff" : "user",
    actor: "You", summary: sanitizeHumanCopy(p.excerpt, "Updated task direction"),
  }))

  if (roDb && sid !== "unknown" && hasTable(roDb, "delegation_turn")) {
    const turns = safeQueryAll<DbDelegationRow>(
      roDb, "SELECT call_id, child_session_id, harness, agent, verified_outcome, blocker_summary, tool_error_count FROM delegation_turn WHERE parent_session_id = ? ORDER BY turn_index DESC, rowid DESC LIMIT 8", sid,
    )
    const seen = new Set<string>()
    for (const row of turns) {
      const id = row.child_session_id || row.call_id
      if (!id || seen.has(id)) continue
      seen.add(id)
      const childPaths = row.child_session_id ? readChangedPathsReadOnly(roDb, row.child_session_id) : []
      const blocked = Boolean(row.blocker_summary?.trim()) || row.verified_outcome === "blocked_in_text"
      const failed = row.tool_error_count > 0 || row.verified_outcome === "tool_error_inside"
      const label = formatHarnessLabel(row.harness || "opencode")
      const name = sanitizeHumanCopy(row.agent || label, label)
      agents.push({
        id, ...(row.child_session_id ? { sessionId: row.child_session_id } : {}),
        name, harness: row.harness || "opencode", harnessLabel: label, role: sanitizeHumanCopy(row.agent || "Subagent", "Subagent"),
        status: blocked ? "Blocked" : failed ? "Claimed done — check failed" : checksFresh ? "Verified pass" : "Working",
        currentTask: sanitizeHumanCopy(row.blocker_summary || `Delegated run on ${label}`, `Delegated run on ${label}`),
        changedFilesSummary: summarizeChangedPaths(childPaths, childPaths.length), changedPaths: childPaths,
        latestCheck: blocked ? sanitizeHumanCopy(row.blocker_summary, "Blocked") : failed ? `Check failed (${row.tool_error_count} tool error(s))` : checksFresh ? "Verified pass" : "In progress",
        verifiedOutcome: !blocked && !failed && checksFresh, claimedDone: failed || checksFresh,
        ...(row.blocker_summary ? { blocker: sanitizeHumanCopy(row.blocker_summary) } : {}), lastUpdated: "recent",
      })
      timeline.push({
        id: `tl-del-${id}`, time: "recent", kind: blocked || failed ? "warning" : "delegation", actor: name,
        summary: sanitizeHumanCopy(blocked ? `${name} blocked: ${row.blocker_summary ?? "needs attention"}` : `Delegated work to ${name}`, `Delegated work to ${name}`),
      })
    }
  }

  if (effectiveReceipt) {
    const ok = effectiveReceipt.outcome === "pass" && effectiveReceipt.exitCode === 0
    timeline.push({
      id: "tl-receipt-latest", time: effectiveReceipt.executedAt.slice(11, 16) || "now",
      kind: ok ? "verified" : "warning", actor: "Checks",
      summary: sanitizeHumanCopy(ok ? `Verified pass: ${effectiveReceipt.command} (exit 0)` : `Check ${effectiveReceipt.outcome}: ${effectiveReceipt.command}`),
    })
  }
  if (timeline.length === 0) timeline.push({ id: "tl-goal-initial", time: "now", kind: "goal", actor: "Lead", summary: currentGoal })
  return { agents, timeline }
}

function projectActions(
  roDb: Database | null, projectRoot: string, legacy: SubstrateSnapshotOutput,
  effectiveReceipt: VerificationReceiptRecord | null, resolvedActionIds?: ReadonlySet<string>,
): readonly CockpitActionItem[] {
  const readiness = assessGovernanceReadiness(projectRoot)
  const driftAudit = roDb ? runL2DriftAudit(roDb, projectRoot) : null
  const pinDrift = detectReferencePinDrift(projectRoot)
  const errorPatterns = roDb ? queryRecurringErrorPatterns(roDb, { minOccurrences: 1, limit: 3 }) : []
  const staleCount = legacy.counts.staleFiles + legacy.counts.staleChains
  const closeout: CloseoutNudgeSignal | null =
    effectiveReceipt && (effectiveReceipt.outcome !== "pass" || effectiveReceipt.exitCode !== 0)
      ? { ok: false, reason: "nonzero_exit", exitCode: effectiveReceipt.exitCode, tamperedTestFiles: [] }
      : staleCount > 0 ? { ok: false, reason: "stale_worktree_tree_sha", exitCode: effectiveReceipt?.exitCode ?? null, tamperedTestFiles: [] } : null
  const sid = legacy.resolvedSessionID !== "unknown" ? legacy.resolvedSessionID : undefined
  const nudges: CockpitActionItem[] = [...buildWorkflowNudges({ worktreeRoot: projectRoot, sessionId: sid, closeout, driftAudit, pinDrift, errorPatterns })]
  if (!nudges.some((n) => n.id === "nudge:gov-drift") && (readiness.status !== "complete" || readiness.tildePathViolations.length > 0)) {
    const hasTilde = readiness.tildePathViolations.length > 0
    nudges.push({
      id: "nudge:gov-readiness", kind: "nudge", sessionId: sid, command: "bun run substrate gov audit", worktreeRoot: projectRoot,
      title: hasTilde ? "Replace tilde paths in .agents bridge manifests" : readiness.status === "uninitialized" ? "Initialize project governance workflow docs" : "Complete missing governance workflow artifacts",
      detail: hasTilde ? `${readiness.tildePathViolations.length} tilde path violation(s) found` : `${readiness.missing.length} governance artifact(s) missing (${readiness.present.length}/${readiness.checks.length} ready)`,
      resolved: false, primaryKey: "y", hint: "[y] Audit governance readiness",
    })
  }
  return nudges.map((item) => ({
    ...item, title: sanitizeHumanCopy(item.title, item.title), detail: sanitizeHumanCopy(item.detail, item.detail),
    hint: sanitizeHumanCopy(item.hint, item.hint), resolved: resolvedActionIds?.has(item.id) ? true : item.resolved,
  }))
}

const toJsonSafe = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
function selectEffectiveReceipt(mem: VerificationReceiptRecord | null, db: VerificationReceiptRecord | null, sid: string): VerificationReceiptRecord | null {
  if (!mem || !db) return mem ?? db
  if (sid !== "unknown" && (mem.sessionId === sid) !== (db.sessionId === sid)) return mem.sessionId === sid ? mem : db
  const dbTs = Date.parse(db.executedAt), memTs = Date.parse(mem.executedAt)
  return Number.isFinite(dbTs) && Number.isFinite(memTs) && dbTs > memTs ? db : mem
}

export function buildLiveCockpitSnapshot(input: BuildLiveCockpitSnapshotInput): CockpitSnapshot {
  return withReadOnlyIndexDb(input.indexDbPath, (roDb) => {
    const legacy = buildSubstrateSnapshotFromDb(roDb, {
      projectRoot: input.projectRoot, archiveDir: input.archiveDir, indexDbPath: input.indexDbPath, sessionID: input.sessionID,
    })
    const staleCount = legacy.counts.staleFiles + legacy.counts.staleChains
    const rawGoal = legacy.resolvedSessionID !== "unknown" && legacy.sessionTitle !== `Session ${legacy.resolvedSessionID}` ? legacy.sessionTitle : ""
    const currentGoal = sanitizeHumanCopy(rawGoal, "Coordinate active agents and verify changes")
    const effectiveReceipt = selectEffectiveReceipt(input.lastReceipt ?? null, readLatestDbReceipt(roDb, legacy.resolvedSessionID, staleCount), legacy.resolvedSessionID)
    const checksFresh = Boolean(effectiveReceipt && effectiveReceipt.outcome === "pass" && effectiveReceipt.exitCode === 0 && effectiveReceipt.checksFresh && staleCount === 0)
    const { agents, timeline } = projectAgentsAndTimeline(roDb, legacy, currentGoal, effectiveReceipt, checksFresh)
    const actions = projectActions(roDb, input.projectRoot, legacy, effectiveReceipt, input.resolvedActionIds)
    const harnesses = loadCachedCockpitHarnesses(input.registryDir, input.probeLocalClis ?? true, input.bypassRegistryCache ?? false)
    const snap = buildCockpitSnapshot(createCockpitState({
      leadHarness: "OpenCode", currentGoal, checksFresh, lastReceipt: effectiveReceipt,
      agents, timeline, actions, harnesses,
      ...(input.lastNotice ? { lastNotice: sanitizeHumanCopy(input.lastNotice) } : {}), updatedAt: legacy.updatedAt,
    }))
    return toJsonSafe({
      ...snap,
      latestOutcomeSummary: sanitizeHumanCopy(snap.latestOutcomeSummary, snap.latestOutcomeSummary),
      footerPillText: sanitizeHumanCopy(snap.footerPillText, snap.footerPillText).slice(0, 65),
      lastNotice: sanitizeHumanCopy(snap.lastNotice, snap.lastNotice),
    })
  })
}

function makeHostSessionClient(ctx: Plugin.Context): CockpitSessionClient | null {
  const s = ctx.session as Partial<CockpitSessionClient["session"]> | undefined
  if (typeof s?.prompt !== "function" || typeof s?.interrupt !== "function") return null
  return { session: { prompt: (i) => s.prompt!(i), interrupt: (i) => s.interrupt!(i), ...(typeof s.create === "function" ? { create: (i) => s.create!(i) } : {}) } }
}

function makeHostPermissionClient(ctx: Plugin.Context): CockpitPermissionClient | null {
  const p = ctx.permission as Partial<CockpitPermissionClient["permission"]> | undefined
  return typeof p?.reply === "function" ? { permission: { reply: (i) => p.reply!(i) } } : null
}

export async function registerCockpitRpc(ctx: Plugin.Context, deps: RegisterCockpitRpcDeps): Promise<CockpitRpcEmitHandle | null> {
  if (typeof ctx.rpc?.register !== "function") return null

  let lastReceipt: VerificationReceiptRecord | null = null
  let lastNotice: string | undefined
  const resolvedActionIds = new Set<string>()
  let registration: RawRpcRegistration | null = null
  const note = (msg: string): string => (lastNotice = sanitizeHumanCopy(msg))

  const emitUpdated = (sessionID: string | undefined, reason: string): void => {
    const fn = registration?.events?.emit ?? registration?.emit
    if (typeof fn !== "function") return
    const payload: CockpitUpdatedEvent = { ...(sessionID ? { sessionID } : {}), reason: reason.trim() || "updated", updatedAt: new Date().toISOString() }
    try { void Promise.resolve(fn(COCKPIT_UPDATED_EVENT, payload)).catch(() => {}) } catch {}
  }

  const readLiveSnapshot = (sessionID?: string): CockpitSnapshot =>
    buildLiveCockpitSnapshot({
      projectRoot: deps.activeWorktreeRoot, archiveDir: deps.archiveDir, indexDbPath: deps.indexDbPath,
      sessionID, registryDir: deps.registryDir, probeLocalClis: deps.probeLocalClis,
      bypassRegistryCache: deps.bypassRegistryCache, lastReceipt, resolvedActionIds, lastNotice,
    })

  registration = (await ctx.rpc.register(cockpitRpcContract, {
    [COCKPIT_RPC.snapshot]: async (input) => readLiveSnapshot(input?.sessionID),

    [COCKPIT_RPC.steer]: async (input) => {
      const snap = readLiveSnapshot(input.sessionID)
      const route = routeNaturalLanguageIntent(input.naturalLanguageInput, { agents: snap.agents, harnesses: snap.harnesses, goal: snap.currentGoal, checksFresh: snap.checksFresh })
      const client = makeHostSessionClient(ctx)
      if (route.kind === "clarify") return toJsonSafe({ ok: false, route, dispatched: false, notice: note(route.message), snapshot: readLiveSnapshot(input.sessionID) })
      if (route.kind === "steer" || route.kind === "cancel_and_summarize") {
        const sid = route.targetSessionId ?? input.sessionID
        if (sid && client) {
          const res = route.kind === "steer"
            ? await dispatchSteerPrompt(client, { sessionID: sid, text: route.instruction })
            : await dispatchPauseAgent(client, { sessionID: sid })
          if (res.ok) emitUpdated(sid, route.kind === "steer" ? "steer" : "pause")
          return toJsonSafe({ ok: res.ok, route, dispatched: res.ok, notice: note(res.notice), snapshot: readLiveSnapshot(input.sessionID) })
        }
      }
      return toJsonSafe({ ok: true, route, dispatched: false, notice: note(route.summary), snapshot: readLiveSnapshot(input.sessionID) })
    },

    [COCKPIT_RPC.handoff]: async (input) => {
      const snap = readLiveSnapshot()
      const targetKey = normalizeHarnessKey(input.targetHarnessId)
      const matched = snap.harnesses.find((h) => h.id === input.targetHarnessId || normalizeHarnessKey(h.id) === targetKey)
      if (matched && (matched.quarantined || matched.readiness === "Quarantined")) {
        return toJsonSafe({ ok: false, packet: null, notice: note(`${matched.name} (${matched.id}) is Quarantined (${matched.quarantineReason ?? "Listed in registry quarantine.json"}) — refusing handoff.`), snapshot: snap })
      }
      const focusPaths = [...new Set(snap.agents.flatMap((a) => a.changedPaths))].slice(0, 6)
      const packet = createHandoffPacket({
        targetHarnessId: matched?.id ?? input.targetHarnessId, targetHarnessLabel: matched?.name ?? input.targetHarnessId,
        goal: snap.currentGoal, agents: snap.agents, checksFresh: snap.checksFresh,
        intentPivots: snap.timeline.slice(-5).map((entry) => ({ kind: entry.kind, summary: entry.summary })),
        focusSpans: focusPaths.map((filePath) => ({ path: filePath, startLine: 1, endLine: 1 })), confirmed: input.confirm,
      })
      if (!input.confirm) return toJsonSafe({ ok: true, packet, notice: note(`Handoff preview ready for ${packet.targetHarnessLabel} (${packet.tokenEstimate}/${packet.maxTokenBudget} tok).`), snapshot: snap })
      const res = await executeCrossHarnessHandoff({ packet, targetHarness: matched ?? input.targetHarnessId, worktreeRoot: deps.activeWorktreeRoot, client: makeHostSessionClient(ctx) ?? undefined })
      if (res.ok) emitUpdated(undefined, "handoff")
      return toJsonSafe({ ok: res.ok, packet: res.packet, notice: note(res.notice), snapshot: readLiveSnapshot() })
    },

    [COCKPIT_RPC.resolveAction]: async (input) => {
      const snap = readLiveSnapshot()
      const action = snap.actions.find((a) => a.id === input.actionId)
      if (input.decision === "run_tests") {
        const receipt = await runImpactedTestsAsync({ command: action?.command ?? "bun test", worktreeRoot: action?.worktreeRoot ?? deps.activeWorktreeRoot, sessionId: action?.sessionId ?? "local" })
        lastReceipt = receipt
        const passed = receipt.outcome === "pass" && receipt.exitCode === 0 && receipt.checksFresh
        if (passed) resolvedActionIds.add(input.actionId)
        const status = passed ? "resolved" : receipt.outcome === "cancelled" ? "cancelled" : receipt.outcome === "timeout" ? "timeout" : "failed"
        const notice = note(passed ? `Verified pass: ${receipt.command} (exit 0)` : `Check ${receipt.outcome}: ${receipt.command}${receipt.exitCode !== null ? ` (exit ${receipt.exitCode})` : ""}`)
        emitUpdated(action?.sessionId, "verify")
        return toJsonSafe({ ok: passed, actionId: input.actionId, decision: input.decision, status, notice, receipt, snapshot: readLiveSnapshot() })
      }
      if (resolvedActionIds.has(input.actionId)) {
        return toJsonSafe({ ok: true, actionId: input.actionId, decision: input.decision, status: "already_resolved", notice: "Permission request already resolved", snapshot: snap })
      }
      const permClient = makeHostPermissionClient(ctx)
      if (action?.sessionId && action?.requestId && permClient) {
        const res = await dispatchPermissionReply(permClient, { sessionID: action.sessionId, requestID: action.requestId, decision: toPermissionDecision(input.decision), message: input.message })
        const notice = note(res.notice)
        if (res.status === "already_resolved") {
          resolvedActionIds.add(input.actionId)
          return toJsonSafe({ ok: true, actionId: input.actionId, decision: input.decision, status: "already_resolved", notice, snapshot: readLiveSnapshot() })
        }
        if (!res.ok) return toJsonSafe({ ok: false, actionId: input.actionId, decision: input.decision, status: "failed", notice, snapshot: snap })
      }
      resolvedActionIds.add(input.actionId)
      emitUpdated(action?.sessionId, "permission")
      return toJsonSafe({ ok: true, actionId: input.actionId, decision: input.decision, status: "resolved", notice: note(`Resolved action ${input.actionId} (${input.decision}).`), snapshot: readLiveSnapshot() })
    },

    [COCKPIT_RPC.pauseAgent]: async (input) => {
      const snap = readLiveSnapshot(input.sessionID)
      const agent = snap.agents.find((a) => a.id === input.agentId || a.sessionId === input.agentId)
      const sid = input.sessionID ?? agent?.sessionId ?? (input.agentId.startsWith("ses_") ? input.agentId : undefined)
      const client = makeHostSessionClient(ctx)
      if (!sid) return toJsonSafe({ ok: false, agentId: input.agentId, interrupted: false, notice: note(`No active session found to pause for ${input.agentId}.`), snapshot: snap })
      if (!client) return toJsonSafe({ ok: false, agentId: input.agentId, interrupted: false, notice: note("Host session interrupt API is unavailable."), snapshot: snap })
      const res = await dispatchPauseAgent(client, { sessionID: sid })
      if (res.ok) emitUpdated(sid, "pause")
      return toJsonSafe({ ok: res.ok, agentId: input.agentId, interrupted: res.interrupted, notice: note(res.notice), snapshot: readLiveSnapshot(input.sessionID) })
    },
  })) as unknown as RawRpcRegistration

  return { emitUpdated }
}
