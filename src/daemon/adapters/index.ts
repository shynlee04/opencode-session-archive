import path from "node:path"
import type { Database } from "bun:sqlite"
import {
  parseRegistryHarnessId, type AcpProtocolVersion, type AcpWireFrame, type RegistryHarnessId,
} from "../../../packages/acp-contract/index.ts"
import { estimateTokens, normalizeRepoPath, sha256Hex } from "../../archive/primitives.ts"
import { ValidationError } from "../../cli-renderers.ts"
import { MAX_HANDOFF_PACKET_TOKENS, renderPortableHandoffMarkdown, type PortableHandoffPacket } from "../../control/handoff.ts"
import { runImmediateTransaction } from "../../honeycomb/schema-ddl.ts"
import type { HandoffPacket } from "../../rpc.ts"
import { acpGenericAdapter, normalizeAcpEventWithDialect, type AcpSessionTransport } from "./acp-generic.ts"
import { claudeCodeAdapter, type ClaudeLiveHandoffTransport } from "./claude-code.ts"
import { codexAdapter, type CodexAppServerTransport } from "./codex.ts"
import { cursorAdapter, type CursorAcpTransport } from "./cursor.ts"
import { ingestT3CodeStateDb, t3CodeAdapter, type T3CodeRpcTransport } from "./t3code.ts"
export { QuarantinedHarnessError } from "../../registry/acp-registry.ts"
export * from "./claude-code.ts"
export * from "./codex.ts"
export * from "./cursor.ts"
export * from "./t3code.ts"
export * from "./acp-generic.ts"

export const UNKNOWN_UNVERIFIED_STORE_FORBIDDEN = "UNKNOWN_UNVERIFIED_STORE_FORBIDDEN" as const
export const OPAQUE_HOOK_METADATA_KEYS: ReadonlySet<string> = new Set(["transcript_path", "agent_transcript_path"])
export const FORBIDDEN_PRIVATE_STORE_PATTERNS: readonly RegExp[] = [
  /(?:^|[\\/])\.claude[\\/]projects[\\/].*\.jsonl$/i,
  /(?:^|[\\/])state\.vscdb(?:-(?:wal|shm|journal))?$/i,
  /(?:^|[\\/])\.codex[\\/].*\.(?:sqlite3?|db)(?:-(?:wal|shm|journal))?$/i,
  /(?:^|[\\/])\.codex[\\/]sessions[\\/].*\.jsonl$/i,
  /(?:^|[\\/])userdata[\\/]secrets(?:$|[\\/])/i,
  /(?:^|[\\/])userdata[\\/]clerk(?:$|[\\/])/i,
]
export const TIER2_FOREIGN_SESSION_ID_RE =
  /\b(?:(?:ses|thr|thread|conv|conversation)_[A-Za-z0-9_-]{2,}|claude_(?!code\b|hooks\b|acp\b)[A-Za-z0-9_-]{2,}|cursor_(?!acp\b|hooks\b|agent\b)[A-Za-z0-9_-]{2,})\b/i

const VALID_HARNESS_ID_RE = /^[a-z][a-z0-9_-]*$/i
const ACP_WIRE_FRAME_KINDS = new Set(["session_start", "session_update", "permission_request", "turn_complete", "error"])

export type CanonicalHarnessId = "opencode" | "antigravity" | "claude_code" | "cursor" | "devin" | "t3code" | "codex" | "acp"
export type CanonicalDriverId = "opencode_db" | "steward_acp_v1" | "acp_v1" | "acp_v2" | "claude_hooks" | "cursor_acp" | "codex_app_server" | "t3_statev2"
export type TrajectorySessionStatus = "running" | "idle" | "requires_action" | "compacting" | "completed" | "error" | "unknown"
export type TrajectoryItemKind = "user" | "assistant" | "reasoning" | "tool_call" | "subagent_spawn" | "diff" | "permission" | "compaction" | "skill"
export type TrajectoryEditOp = "add" | "modify" | "delete" | "rename"
export type TrajectoryAttributionKind =
  | "agent" | "agent_sealed" | "agent_fragment" | "agent_shell" | "agent_then_changed"
  | "other_session" | "owner_or_external" | "pre_existing" | "unknown"
export type TrajectoryProofRule = "commit" | "ledger" | "ledger-fragment" | "git_patch" | "shell" | "baseline"
export type AdapterTier = "tier1" | "tier2"

export interface CanonicalTrajectorySession {
  readonly sessionUri: string; readonly sessionId: string; readonly rootSessionId: string
  readonly parentSessionId?: string | null; readonly depth?: number
  readonly harness: CanonicalHarnessId; readonly driver: CanonicalDriverId
  readonly nativeSessionRef?: string | null; readonly nativeParentRef?: string | null
  readonly projectRoot: string; readonly worktreeRoot: string
  readonly branch?: string | null; readonly modelRef?: string | null
  readonly sliceSlug?: string | null; readonly ticketId?: string | null; readonly status: TrajectorySessionStatus
  readonly costUsd?: number; readonly tokIn?: number; readonly tokOut?: number
  readonly tokCacheRead?: number; readonly tokCacheWrite?: number
  readonly createdAt: number; readonly updatedAt: number
}
export interface CanonicalTrajectoryTurn {
  readonly turnUri: string; readonly sessionId: string; readonly turnIndex: number
  readonly nativeTurnId?: string | null; readonly promptBlobSha?: string | null
  readonly stopReason?: string | null; readonly startedAt: number; readonly endedAt?: number | null
}
export interface CanonicalTrajectoryItem {
  readonly itemUri: string; readonly sessionId: string; readonly turnUri?: string | null
  readonly turnIndex: number; readonly ordinal: number; readonly itemKind: TrajectoryItemKind
  readonly callId?: string | null; readonly toolName?: string | null; readonly status?: string | null
  readonly targetPath?: string | null; readonly summary: string; readonly payloadBlobSha?: string | null
  readonly rawSourceRef: string; readonly createdAt: number
}
export interface CanonicalEditAttribution {
  readonly attributionId: string; readonly sessionId: string; readonly turnUri?: string | null
  readonly turnIndex?: number | null; readonly callId?: string | null
  readonly relPath: string; readonly op: TrajectoryEditOp
  readonly beforeSha256?: string | null; readonly afterSha256?: string | null; readonly diskSha256?: string | null
  readonly attributionKind: TrajectoryAttributionKind; readonly proofRule: TrajectoryProofRule
  readonly commitSha?: string | null; readonly hiddenCheckpointRef?: string | null; readonly createdAt: number
}
export interface CanonicalTrajectoryBatch {
  readonly sessions: readonly CanonicalTrajectorySession[]; readonly turns: readonly CanonicalTrajectoryTurn[]
  readonly items: readonly CanonicalTrajectoryItem[]; readonly editAttributions: readonly CanonicalEditAttribution[]
}
export interface PersistTrajectoryBatchResult {
  readonly sessionsUpserted: number; readonly turnsUpserted: number
  readonly itemsUpserted: number; readonly attributionsUpserted: number
  readonly sessionIds: readonly string[]; readonly itemUris: readonly string[]
}
export interface TrajectoryAdapterNormalizeOptions {
  readonly projectRoot: string; readonly nowMs?: number; readonly clientResolvedHarnessId?: RegistryHarnessId
}
export interface Tier2HandoffTargetEntry {
  readonly id?: string; readonly name?: string
  readonly isQuarantined?: boolean; readonly quarantine?: { readonly reason: string } | null; readonly availability?: string
  readonly quarantined?: boolean; readonly quarantineReason?: string | null; readonly readiness?: string
}
export interface Tier2HandoffValidationOptions {
  readonly targetEntry?: Tier2HandoffTargetEntry; readonly quarantinedIds?: readonly string[]
  readonly quarantined?: boolean; readonly quarantineReason?: string | null; readonly allowQuarantined?: boolean
}
export type Tier2HandoffValidationResult =
  | { readonly ok: true; readonly markdown: string; readonly tokenEstimate: number; readonly maxTokenBudget: number }
  | { readonly ok: false; readonly mode: "refused_quarantined" | "refused_invalid_packet"; readonly errorCode: string; readonly error: string }
export interface Tier2LiveHandoffInput<TTransport = unknown> extends Tier2HandoffValidationOptions {
  readonly packet: HandoffPacket | PortableHandoffPacket; readonly worktreeRoot: string
  readonly transport?: TTransport; readonly title?: string
  readonly protocolVersion?: AcpProtocolVersion; readonly supportsInFlightSteer?: boolean
}
interface Tier2HandoffInvariants {
  readonly transplantedForeignSessionId: false; readonly freshNativeTrajectory: true; readonly sourceSessionMutated: false
}
export type Tier2LiveHandoffResult =
  | (Tier2HandoffInvariants & {
      readonly ok: true; readonly mode: "tier2_live_dispatched"; readonly harnessId: string; readonly protocol: string
      readonly nativeSessionId: string; readonly dispatchId: string; readonly markdown: string; readonly tokenEstimate: number
      readonly wireRequest?: Readonly<Record<string, unknown>>; readonly notice: string
    })
  | (Tier2HandoffInvariants & {
      readonly ok: true; readonly mode: "staged_copyable"; readonly harnessId: string; readonly protocol: string
      readonly markdown: string; readonly tokenEstimate: number; readonly notice: string
    })
  | (Tier2HandoffInvariants & {
      readonly ok: false; readonly mode: "refused_quarantined" | "refused_invalid_packet" | "failed_dispatch"
      readonly harnessId: string; readonly errorCode: string; readonly error: string; readonly notice: string
    })
export interface TrajectoryAdapter<TEvent = unknown, TTransport = unknown> {
  readonly harnessId: CanonicalHarnessId | "acp_generic"; readonly canonicalHarness: CanonicalHarnessId
  readonly driver: CanonicalDriverId; readonly tier: AdapterTier; readonly supportsLiveHandoff: boolean
  normalizeEvents(events: readonly TEvent[] | TEvent, options: TrajectoryAdapterNormalizeOptions): CanonicalTrajectoryBatch
  dispatchLiveHandoff(input: Tier2LiveHandoffInput<TTransport>): Promise<Tier2LiveHandoffResult>
}
export interface DaemonAdapterTransports {
  readonly claude_code?: ClaudeLiveHandoffTransport; readonly codex?: CodexAppServerTransport
  readonly cursor?: CursorAcpTransport; readonly t3code?: T3CodeRpcTransport; readonly acp_generic?: AcpSessionTransport
}

export class ForbiddenPrivateStoreError extends Error {
  readonly code = UNKNOWN_UNVERIFIED_STORE_FORBIDDEN
  constructor(message: string, readonly storePath?: string) {
    super(message)
    this.name = "ForbiddenPrivateStoreError"
  }
}

const HANDOFF_INVARIANTS: Tier2HandoffInvariants = {
  transplantedForeignSessionId: false, freshNativeTrajectory: true, sourceSessionMutated: false,
}
const TERMINAL_ITEM_STATUSES = new Set(["completed", "failed", "canceled", "cancelled", "error"])
const IN_PROGRESS_STATUSES = new Set(["inprogress", "in_progress", "running", "pending", "started"])

export const isPlainRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v)
export const asNonEmptyString = (v: unknown): string | null => (typeof v === "string" && v.trim().length > 0 ? v.trim() : null)
export const stableShortHash = (input: string): string => sha256Hex(input).slice(0, 16)
export const isStringArray = (v: unknown): v is readonly string[] => Array.isArray(v) && v.every((x) => typeof x === "string")
export const excerptText = (text: string, maxChars = 160): string => {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length <= maxChars ? flat : `${flat.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`
}
export function parseTimestampMs(raw: unknown, fallbackMs: number): number {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return raw < 1e12 ? Math.trunc(raw * 1000) : Math.trunc(raw)
  if (typeof raw === "string" && raw.trim().length > 0) {
    const num = Number(raw.trim())
    if (Number.isFinite(num) && num > 0) return num < 1e12 ? Math.trunc(num * 1000) : Math.trunc(num)
    const parsed = Date.parse(raw.trim())
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return fallbackMs
}
export function normalizeAdapterPath(rawPath: string | null | undefined, worktreeRoot?: string, projectRoot?: string): string | null {
  const trimmed = asNonEmptyString(rawPath)
  if (!trimmed) return null
  return normalizeRepoPath(trimmed, worktreeRoot ?? projectRoot) || normalizeRepoPath(trimmed, projectRoot) || null
}
export function mapEditOp(raw: string | null | undefined): TrajectoryEditOp {
  const v = (raw ?? "").trim().toLowerCase()
  if (v === "add" || v === "added" || v === "create" || v === "created" || v === "write" || v === "new") return "add"
  if (v === "delete" || v === "deleted" || v === "remove" || v === "removed") return "delete"
  if (v === "rename" || v === "renamed" || v === "move" || v === "moved") return "rename"
  return "modify"
}
export function shouldPreserveTerminalStatus(existingStatus: string | null | undefined, incomingStatus: string | null | undefined): boolean {
  const prev = (existingStatus ?? "").trim().toLowerCase()
  const next = (incomingStatus ?? "").trim().toLowerCase()
  return TERMINAL_ITEM_STATUSES.has(prev) && (!next || IN_PROGRESS_STATUSES.has(next))
}
export function assertNoRpcError(response: unknown, context: string): void {
  if (!isPlainRecord(response) || response.error === undefined || response.error === null) return
  const err = response.error
  if (isPlainRecord(err)) {
    const code = err.code !== undefined ? `code=${String(err.code)} ` : ""
    const msg = asNonEmptyString(err.message) ?? JSON.stringify(err)
    throw new Error(`${context} returned RPC error (${code}${msg})`)
  }
  throw new Error(`${context} returned RPC error: ${String(err)}`)
}

function canonicalizeStoreCandidates(raw: string): readonly string[] {
  const trimmed = raw.trim()
  if (!trimmed) return []
  let s = trimmed.replace(/^file:\/\/(?:localhost)?/i, "").replace(/[?#].*$/, "")
  for (let pass = 0; pass < 2; pass += 1) {
    try {
      const dec = decodeURIComponent(s)
      if (dec === s) break
      s = dec
    } catch { break }
  }
  const normalized = path.posix.normalize(s.replace(/\\/g, "/"))
  return normalized === trimmed ? [trimmed] : [trimmed, normalized]
}

export function findForbiddenPrivateStorePath(
  value: unknown,
  options: { readonly opaqueKeys?: ReadonlySet<string>; readonly keyPath?: string; readonly depth?: number } = {},
): string | null {
  const depth = options.depth ?? 0; const keyPath = options.keyPath ?? "payload"
  if (depth > 16 || value === null || value === undefined) return null
  if (typeof value === "string") {
    for (const candidate of canonicalizeStoreCandidates(value)) {
      for (const pattern of FORBIDDEN_PRIVATE_STORE_PATTERNS) {
        if (pattern.test(candidate)) return `${keyPath} references forbidden UNKNOWN/UNVERIFIED private store: ${value.trim()}`
      }
    }
    return null
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const hit = findForbiddenPrivateStorePath(value[i], { opaqueKeys: options.opaqueKeys, keyPath: `${keyPath}[${i}]`, depth: depth + 1 })
      if (hit) return hit
    }
    return null
  }
  if (isPlainRecord(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (options.opaqueKeys?.has(k)) continue
      const hit = findForbiddenPrivateStorePath(v, { opaqueKeys: options.opaqueKeys, keyPath: `${keyPath}.${k}`, depth: depth + 1 })
      if (hit) return hit
    }
  }
  return null
}
export function assertNoForbiddenPrivateStorePath(rawPath: string, context = "sourcePath"): void {
  const hit = findForbiddenPrivateStorePath(rawPath, { keyPath: context })
  if (hit) throw new ForbiddenPrivateStoreError(hit, rawPath)
}
export function assertNoForbiddenPrivateStorePayload(
  value: unknown, options?: { readonly opaqueKeys?: ReadonlySet<string>; readonly keyPath?: string },
): void {
  const hit = findForbiddenPrivateStorePath(value, options)
  if (hit) throw new ForbiddenPrivateStoreError(hit)
}

export function validateHandoffPacketForTier2(
  packet: HandoffPacket | PortableHandoffPacket, options: Tier2HandoffValidationOptions = {},
): Tier2HandoffValidationResult {
  const raw = isPlainRecord(packet as unknown) ? (packet as unknown as Record<string, unknown>) : null
  const targetIdLower = (options.targetEntry?.id ?? asNonEmptyString(raw?.targetHarnessId) ?? "").trim().toLowerCase()
  const inQuarantinedIds = Boolean(targetIdLower && options.quarantinedIds?.some((id) => id.trim().toLowerCase() === targetIdLower))
  const isQuarantined =
    options.quarantined === true || options.targetEntry?.isQuarantined === true || options.targetEntry?.quarantined === true ||
    options.targetEntry?.availability === "quarantined" || options.targetEntry?.readiness === "Quarantined" || inQuarantinedIds
  if (isQuarantined && options.allowQuarantined !== true) {
    const reason = options.quarantineReason ?? options.targetEntry?.quarantine?.reason ?? options.targetEntry?.quarantineReason ?? "Listed in registry quarantine.json"
    return { ok: false, mode: "refused_quarantined", errorCode: "quarantined_harness", error: `Refused Tier-2 handoff: target harness is quarantined (${reason}).` }
  }
  if (!raw) return { ok: false, mode: "refused_invalid_packet", errorCode: "invalid_packet", error: "Handoff packet must be an object." }
  if (
    !asNonEmptyString(raw.targetHarnessId) || !VALID_HARNESS_ID_RE.test(asNonEmptyString(raw.targetHarnessId)!) ||
    !asNonEmptyString(raw.goal) || !isStringArray(raw.verifiedFiles) || !isStringArray(raw.unverifiedFiles) || !isStringArray(raw.blockers) ||
    (raw.intentPivotSummary !== undefined && !isStringArray(raw.intentPivotSummary)) ||
    (raw.focusSpans !== undefined && !isStringArray(raw.focusSpans))
  ) {
    return {
      ok: false, mode: "refused_invalid_packet", errorCode: "invalid_packet_shape",
      error: "Handoff packet requires valid targetHarnessId, goal, and string[] verifiedFiles/unverifiedFiles/blockers.",
    }
  }
  if (
    raw.transplantedForeignSessionId !== false || raw.freshNativeTrajectory !== true ||
    raw.transplantSessionId === true || asNonEmptyString(raw.foreignSessionId) !== null || asNonEmptyString(raw.transplantForeignSessionId) !== null
  ) {
    return {
      ok: false, mode: "refused_invalid_packet", errorCode: "foreign_session_transplant_forbidden",
      error: "Cross-harness handoff requires transplantedForeignSessionId === false and freshNativeTrajectory === true.",
    }
  }
  const maxTokenBudget = typeof packet.maxTokenBudget === "number" && Number.isFinite(packet.maxTokenBudget) ? Math.floor(packet.maxTokenBudget) : -1
  if (maxTokenBudget < 64 || maxTokenBudget > MAX_HANDOFF_PACKET_TOKENS) {
    return { ok: false, mode: "refused_invalid_packet", errorCode: "invalid_token_budget", error: `Handoff maxTokenBudget must be between 64 and ${MAX_HANDOFF_PACKET_TOKENS}.` }
  }
  const markdown = renderPortableHandoffMarkdown(packet)
  const measuredTokens = estimateTokens(markdown)
  const rawMdTokens = typeof raw.markdown === "string" && raw.markdown.length > 0 ? estimateTokens(raw.markdown) : 0
  if (
    typeof packet.tokenEstimate !== "number" || !Number.isFinite(packet.tokenEstimate) || packet.tokenEstimate < 0 ||
    packet.tokenEstimate >= maxTokenBudget || measuredTokens >= maxTokenBudget || rawMdTokens >= maxTokenBudget
  ) {
    return {
      ok: false, mode: "refused_invalid_packet", errorCode: "token_budget_exceeded",
      error: `Handoff packet exceeds strict < ${maxTokenBudget} token budget (estimate=${packet.tokenEstimate}, rendered=${measuredTokens}).`,
    }
  }
  const portable = packet as Partial<PortableHandoffPacket>
  const proseFields: unknown[] = [
    packet.goal, packet.targetHarnessLabel, ...packet.verifiedFiles, ...packet.unverifiedFiles, ...packet.blockers,
    ...(portable.intentPivotSummary ?? []), ...(portable.focusSpans ?? []),
    ...(typeof portable.markdown === "string" ? [portable.markdown] : []), markdown,
  ]
  for (const field of proseFields) {
    if (typeof field === "string") {
      const match = TIER2_FOREIGN_SESSION_ID_RE.exec(field)
      if (match) {
        return {
          ok: false, mode: "refused_invalid_packet", errorCode: "foreign_session_id_detected",
          error: `Refused handoff packet: detected foreign session identifier "${match[0]}" in prose fields.`,
        }
      }
    }
  }
  return { ok: true, markdown, tokenEstimate: Math.max(packet.tokenEstimate, measuredTokens), maxTokenBudget }
}

export const buildRefusedHandoffResult = (
  harnessId: string, v: Extract<Tier2HandoffValidationResult, { readonly ok: false }>,
): Tier2LiveHandoffResult => ({
  ok: false, mode: v.mode, harnessId, errorCode: v.errorCode, error: v.error, notice: v.error, ...HANDOFF_INVARIANTS,
})
export const buildFailedHandoffResult = (harnessId: string, error: unknown): Tier2LiveHandoffResult => {
  const msg = error instanceof Error ? error.message : String(error)
  return {
    ok: false, mode: "failed_dispatch", harnessId, errorCode: "transport_dispatch_failed", error: msg,
    notice: `Tier-2 handoff dispatch to ${harnessId} failed: ${msg}`, ...HANDOFF_INVARIANTS,
  }
}
export const buildStagedHandoffResult = (
  harnessId: string, protocol: string, markdown: string, tokenEstimate: number, reason?: string,
): Tier2LiveHandoffResult => ({
  ok: true, mode: "staged_copyable", harnessId, protocol, markdown, tokenEstimate,
  notice: reason ?? `Staged portable < 1,200-tok handoff packet for ${harnessId} (${protocol} transport unavailable).`,
  ...HANDOFF_INVARIANTS,
})
export const buildLiveDispatchedHandoffResult = (params: {
  readonly harnessId: string; readonly protocol: string; readonly nativeSessionId: string; readonly dispatchId: string
  readonly markdown: string; readonly tokenEstimate: number; readonly wireRequest?: Readonly<Record<string, unknown>>; readonly notice?: string
}): Tier2LiveHandoffResult => ({
  ok: true, mode: "tier2_live_dispatched", harnessId: params.harnessId, protocol: params.protocol,
  nativeSessionId: params.nativeSessionId, dispatchId: params.dispatchId, markdown: params.markdown, tokenEstimate: params.tokenEstimate,
  ...(params.wireRequest ? { wireRequest: params.wireRequest } : {}),
  notice: params.notice ?? `Dispatched fresh native ${params.harnessId} trajectory ${params.nativeSessionId} via ${params.protocol}.`,
  ...HANDOFF_INVARIANTS,
})

export function persistCanonicalTrajectoryBatch(db: Database, batch: CanonicalTrajectoryBatch): PersistTrajectoryBatchResult {
  const sessionIds = new Set<string>(); const itemUris: string[] = []
  let sessionsUpserted = 0; let turnsUpserted = 0; let itemsUpserted = 0; let attributionsUpserted = 0

  runImmediateTransaction(db, () => {
    const upsertSession = db.query(
      `INSERT INTO trajectory_session (session_uri, session_id, root_session_id, parent_session_id, depth, harness, driver, native_session_ref, native_parent_ref, project_root, worktree_root, branch, model_ref, slice_slug, ticket_id, status, cost_usd, tok_in, tok_out, tok_cache_read, tok_cache_write, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(session_id) DO UPDATE SET
         parent_session_id = COALESCE(excluded.parent_session_id, trajectory_session.parent_session_id),
         depth = MAX(trajectory_session.depth, excluded.depth),
         native_session_ref = COALESCE(excluded.native_session_ref, trajectory_session.native_session_ref),
         native_parent_ref = COALESCE(excluded.native_parent_ref, trajectory_session.native_parent_ref),
         worktree_root = CASE WHEN length(excluded.worktree_root) > 0 THEN excluded.worktree_root ELSE trajectory_session.worktree_root END,
         branch = COALESCE(excluded.branch, trajectory_session.branch), model_ref = COALESCE(excluded.model_ref, trajectory_session.model_ref),
         slice_slug = COALESCE(excluded.slice_slug, trajectory_session.slice_slug), ticket_id = COALESCE(excluded.ticket_id, trajectory_session.ticket_id),
         status = excluded.status, cost_usd = MAX(trajectory_session.cost_usd, excluded.cost_usd),
         tok_in = MAX(trajectory_session.tok_in, excluded.tok_in), tok_out = MAX(trajectory_session.tok_out, excluded.tok_out),
         tok_cache_read = MAX(trajectory_session.tok_cache_read, excluded.tok_cache_read), tok_cache_write = MAX(trajectory_session.tok_cache_write, excluded.tok_cache_write),
         created_at = MIN(trajectory_session.created_at, excluded.created_at), updated_at = MAX(trajectory_session.updated_at, excluded.updated_at)`,
    )
    for (const s of batch.sessions) {
      upsertSession.run(
        s.sessionUri, s.sessionId, s.rootSessionId, s.parentSessionId ?? null, s.depth ?? 0, s.harness, s.driver,
        s.nativeSessionRef ?? s.sessionId, s.nativeParentRef ?? null, s.projectRoot, s.worktreeRoot,
        s.branch ?? null, s.modelRef ?? null, s.sliceSlug ?? null, s.ticketId ?? null, s.status,
        s.costUsd ?? 0, s.tokIn ?? 0, s.tokOut ?? 0, s.tokCacheRead ?? 0, s.tokCacheWrite ?? 0, s.createdAt, s.updatedAt,
      )
      sessionIds.add(s.sessionId); sessionsUpserted += 1
    }

    const findTurnByUri = db.query("SELECT turn_index FROM trajectory_turn WHERE turn_uri = ?")
    const findTurnByNative = db.query("SELECT turn_uri, turn_index FROM trajectory_turn WHERE session_id = ? AND native_turn_id = ? LIMIT 1")
    const findTurnBySlot = db.query("SELECT turn_uri FROM trajectory_turn WHERE session_id = ? AND turn_index = ?")
    const maxTurnIdxQuery = db.query("SELECT COALESCE(MAX(turn_index), -1) AS max_idx FROM trajectory_turn WHERE session_id = ?")
    const insTurn = db.query("INSERT INTO trajectory_turn (turn_uri, session_id, turn_index, native_turn_id, prompt_blob_sha, stop_reason, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    const updTurn = db.query("UPDATE trajectory_turn SET native_turn_id = COALESCE(?, native_turn_id), prompt_blob_sha = COALESCE(?, prompt_blob_sha), stop_reason = COALESCE(?, stop_reason), started_at = MIN(started_at, ?), ended_at = COALESCE(?, ended_at) WHERE turn_uri = ?")
    const resolvedTurnByUri = new Map<string, number>(); const resolvedTurnByPair = new Map<string, number>()

    for (const t of batch.turns) {
      const byUri = findTurnByUri.get(t.turnUri) as { turn_index: number } | null
      const byNat = !byUri && t.nativeTurnId ? (findTurnByNative.get(t.sessionId, t.nativeTurnId) as { turn_uri: string; turn_index: number } | null) : null
      let idx: number
      if (byUri || byNat) {
        idx = byUri ? byUri.turn_index : byNat!.turn_index
        updTurn.run(t.nativeTurnId ?? null, t.promptBlobSha ?? null, t.stopReason ?? null, t.startedAt, t.endedAt ?? null, byUri ? t.turnUri : byNat!.turn_uri)
      } else {
        const slot = findTurnBySlot.get(t.sessionId, t.turnIndex) as { turn_uri: string } | null
        idx = slot ? ((maxTurnIdxQuery.get(t.sessionId) as { max_idx: number } | null)?.max_idx ?? -1) + 1 : t.turnIndex
        insTurn.run(t.turnUri, t.sessionId, idx, t.nativeTurnId ?? null, t.promptBlobSha ?? null, t.stopReason ?? null, t.startedAt, t.endedAt ?? null)
      }
      resolvedTurnByUri.set(t.turnUri, idx); resolvedTurnByPair.set(`${t.sessionId}\0${t.turnIndex}`, idx); turnsUpserted += 1
    }

    const findItemByUri = db.query("SELECT turn_index, ordinal, status, summary FROM trajectory_item WHERE item_uri = ?")
    const findItemBySlot = db.query("SELECT item_uri FROM trajectory_item WHERE session_id = ? AND turn_index = ? AND ordinal = ?")
    const maxOrdQuery = db.query("SELECT COALESCE(MAX(ordinal), 0) AS max_ord FROM trajectory_item WHERE session_id = ? AND turn_index = ?")
    const insItem = db.query("INSERT INTO trajectory_item (item_uri, session_id, turn_index, ordinal, item_kind, call_id, tool_name, status, target_path, summary, payload_blob_sha, raw_source_ref, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    const updItem = db.query("UPDATE trajectory_item SET item_kind = ?, call_id = COALESCE(?, call_id), tool_name = COALESCE(?, tool_name), status = ?, target_path = COALESCE(?, target_path), summary = ?, payload_blob_sha = COALESCE(?, payload_blob_sha), raw_source_ref = ? WHERE item_uri = ?")

    for (const it of batch.items) {
      const turnIdx = (it.turnUri ? resolvedTurnByUri.get(it.turnUri) : undefined) ?? resolvedTurnByPair.get(`${it.sessionId}\0${it.turnIndex}`) ?? it.turnIndex
      const existing = findItemByUri.get(it.itemUri) as { turn_index: number; ordinal: number; status: string | null; summary: string } | null
      if (existing) {
        const keepPrev = shouldPreserveTerminalStatus(existing.status, it.status)
        updItem.run(it.itemKind, it.callId ?? null, it.toolName ?? null, keepPrev ? existing.status : (it.status ?? existing.status), it.targetPath ?? null, keepPrev && existing.summary.length > 0 ? existing.summary : it.summary, it.payloadBlobSha ?? null, it.rawSourceRef, it.itemUri)
      } else {
        const slot = findItemBySlot.get(it.sessionId, turnIdx, it.ordinal) as { item_uri: string } | null
        const ord = slot ? ((maxOrdQuery.get(it.sessionId, turnIdx) as { max_ord: number } | null)?.max_ord ?? 0) + 1 : it.ordinal
        insItem.run(it.itemUri, it.sessionId, turnIdx, ord, it.itemKind, it.callId ?? null, it.toolName ?? null, it.status ?? null, it.targetPath ?? null, it.summary, it.payloadBlobSha ?? null, it.rawSourceRef, it.createdAt)
      }
      itemUris.push(it.itemUri); itemsUpserted += 1
    }

    const upsertAttr = db.query(
      `INSERT INTO trajectory_edit_attribution (attribution_id, session_id, turn_index, call_id, rel_path, op, before_sha256, after_sha256, disk_sha256, attribution_kind, proof_rule, commit_sha, hidden_checkpoint_ref, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(attribution_id) DO UPDATE SET
         turn_index = COALESCE(excluded.turn_index, trajectory_edit_attribution.turn_index),
         before_sha256 = COALESCE(excluded.before_sha256, trajectory_edit_attribution.before_sha256),
         after_sha256 = COALESCE(excluded.after_sha256, trajectory_edit_attribution.after_sha256),
         disk_sha256 = COALESCE(excluded.disk_sha256, trajectory_edit_attribution.disk_sha256),
         commit_sha = COALESCE(excluded.commit_sha, trajectory_edit_attribution.commit_sha),
         hidden_checkpoint_ref = COALESCE(excluded.hidden_checkpoint_ref, trajectory_edit_attribution.hidden_checkpoint_ref)`,
    )
    for (const a of batch.editAttributions) {
      const turnIdx = (a.turnUri ? resolvedTurnByUri.get(a.turnUri) : undefined)
        ?? (a.turnIndex !== null && a.turnIndex !== undefined ? resolvedTurnByPair.get(`${a.sessionId}\0${a.turnIndex}`) ?? a.turnIndex : null)
      upsertAttr.run(a.attributionId, a.sessionId, turnIdx, a.callId ?? null, a.relPath, a.op, a.beforeSha256 ?? null, a.afterSha256 ?? null, a.diskSha256 ?? null, a.attributionKind, a.proofRule, a.commitSha ?? null, a.hiddenCheckpointRef ?? null, a.createdAt)
      attributionsUpserted += 1
    }
  })

  return { sessionsUpserted, turnsUpserted, itemsUpserted, attributionsUpserted, sessionIds: [...sessionIds], itemUris }
}

export function normalizeDaemonHookPayload(
  harness: "claude" | "cursor" | "codex", payload: Record<string, unknown>, projectRoot: string,
): CanonicalTrajectoryBatch {
  if (harness === "claude") return claudeCodeAdapter.normalizeEvents(payload, { projectRoot })
  if (harness === "cursor") return cursorAdapter.normalizeEvents(payload, { projectRoot })
  return codexAdapter.normalizeEvents(payload, { projectRoot })
}

export function ingestDaemonAdapterRequest(
  db: Database, projectRoot: string, params: Record<string, unknown>,
): { readonly ok: true; readonly harness: string; readonly persisted: PersistTrajectoryBatchResult; readonly tablesRead?: readonly string[] } {
  const rawHarness = asNonEmptyString(params.harness ?? params.harnessId)?.toLowerCase()
  if (!rawHarness) throw new ValidationError("adapters.ingest requires non-empty harness", { field: "harness" })

  if (rawHarness === "t3code" || rawHarness === "t3") {
    const dbPath = asNonEmptyString(params.dbPath ?? params.t3DbPath)
    if (dbPath) {
      const res = ingestT3CodeStateDb(dbPath, { projectRoot, targetDb: db })
      return { ok: true, harness: "t3code", persisted: res.persisted!, tablesRead: res.tablesRead }
    }
  }

  const rawInput = params.events ?? (params.event !== undefined ? [params.event] : params.frames)
  assertNoForbiddenPrivateStorePayload(rawInput, { opaqueKeys: OPAQUE_HOOK_METADATA_KEYS, keyPath: "adapters.ingest" })
  if (!Array.isArray(rawInput) || rawInput.length === 0 || !rawInput.every(isPlainRecord)) {
    throw new ValidationError("adapters.ingest requires a non-empty array of event/frame objects", { field: "events" })
  }
  const records = rawInput as readonly Record<string, unknown>[]

  if (rawHarness === "t3code" || rawHarness === "t3") {
    return { ok: true, harness: "t3code", persisted: persistCanonicalTrajectoryBatch(db, t3CodeAdapter.normalizeEvents(records, { projectRoot })) }
  }
  if (rawHarness === "claude" || rawHarness === "claude_code" || rawHarness === "claude-code") {
    return { ok: true, harness: "claude_code", persisted: persistCanonicalTrajectoryBatch(db, claudeCodeAdapter.normalizeEvents(records, { projectRoot })) }
  }
  if (rawHarness === "codex") {
    return { ok: true, harness: "codex", persisted: persistCanonicalTrajectoryBatch(db, codexAdapter.normalizeEvents(records, { projectRoot })) }
  }
  if (rawHarness === "cursor") {
    return { ok: true, harness: "cursor", persisted: persistCanonicalTrajectoryBatch(db, cursorAdapter.normalizeEvents(records, { projectRoot })) }
  }
  if (rawHarness === "acp" || rawHarness === "acp_generic") {
    let clientResolvedHarnessId: RegistryHarnessId
    try { clientResolvedHarnessId = parseRegistryHarnessId(asNonEmptyString(params.clientResolvedHarnessId) ?? "acp-generic") }
    catch (err) { throw new ValidationError(err instanceof Error ? err.message : String(err), { field: "clientResolvedHarnessId" }) }
    for (const f of records) {
      if (typeof f.frameKind !== "string" || !ACP_WIRE_FRAME_KINDS.has(f.frameKind) || !asNonEmptyString(f.sessionId)) {
        throw new ValidationError("Invalid ACP wire frame: requires valid frameKind and non-empty sessionId", { field: "frames" })
      }
    }
    const batch = normalizeAcpEventWithDialect(records as unknown as readonly AcpWireFrame[], { projectRoot, clientResolvedHarnessId })
    return { ok: true, harness: clientResolvedHarnessId, persisted: persistCanonicalTrajectoryBatch(db, batch) }
  }
  throw new ValidationError(`Unsupported adapter harness "${rawHarness}"`, { field: "harness" })
}

export async function dispatchDaemonHandoffRequest(
  params: Record<string, unknown>,
  options: { readonly defaultWorktreeRoot: string; readonly transports?: DaemonAdapterTransports },
): Promise<Tier2LiveHandoffResult> {
  if (!isPlainRecord(params.packet)) {
    return buildRefusedHandoffResult("unknown", { ok: false, mode: "refused_invalid_packet", errorCode: "missing_packet", error: "RPC handoff requires a HandoffPacket object." })
  }
  const packet = params.packet as unknown as HandoffPacket | PortableHandoffPacket
  const hasExplicit = "targetHarness" in params || "harnessId" in params
  const rawExplicit = "targetHarness" in params ? params.targetHarness : params.harnessId
  const targetStr = hasExplicit ? asNonEmptyString(rawExplicit) : asNonEmptyString((params.packet as Record<string, unknown>).targetHarnessId)
  if (!targetStr || !VALID_HARNESS_ID_RE.test(targetStr)) {
    return buildRefusedHandoffResult(targetStr ?? "unknown", {
      ok: false, mode: "refused_invalid_packet", errorCode: "invalid_target_harness",
      error: `Invalid or missing targetHarness "${String(hasExplicit ? rawExplicit : (params.packet as Record<string, unknown>).targetHarnessId ?? "")}".`,
    })
  }
  const targetLower = targetStr.toLowerCase()
  const shared: Omit<Tier2LiveHandoffInput, "transport"> = {
    packet,
    worktreeRoot: asNonEmptyString(params.worktreeRoot) ?? options.defaultWorktreeRoot,
    ...(isPlainRecord(params.targetEntry) ? { targetEntry: params.targetEntry as Tier2HandoffTargetEntry } : {}),
    ...(isStringArray(params.quarantinedIds) ? { quarantinedIds: params.quarantinedIds } : {}),
    ...(typeof params.quarantined === "boolean" ? { quarantined: params.quarantined } : {}),
    ...(typeof params.quarantineReason === "string" ? { quarantineReason: params.quarantineReason } : {}),
    ...(typeof params.allowQuarantined === "boolean" ? { allowQuarantined: params.allowQuarantined } : {}),
    ...(asNonEmptyString(params.title) ? { title: asNonEmptyString(params.title)! } : {}),
    ...(params.protocolVersion === "v1" || params.protocolVersion === "v2" ? { protocolVersion: params.protocolVersion } : {}),
  }
  if (targetLower === "claude" || targetLower === "claude_code" || targetLower === "claude-code") return claudeCodeAdapter.dispatchLiveHandoff({ ...shared, transport: options.transports?.claude_code })
  if (targetLower === "codex") return codexAdapter.dispatchLiveHandoff({ ...shared, transport: options.transports?.codex })
  if (targetLower === "cursor" || targetLower === "cursor-agent") return cursorAdapter.dispatchLiveHandoff({ ...shared, transport: options.transports?.cursor })
  if (targetLower === "t3code" || targetLower === "t3") return t3CodeAdapter.dispatchLiveHandoff({ ...shared, transport: options.transports?.t3code })
  return acpGenericAdapter.dispatchLiveHandoff({ ...shared, transport: options.transports?.acp_generic })
}
