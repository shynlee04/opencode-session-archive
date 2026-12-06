import { existsSync, realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import {
  mintEpochId,
  mintProjectId,
  mintRunId,
  normalizeRepoPath,
  type CaptureTiming,
  type CompactionEpochRecord,
  type ExecutionRunRecord,
  type ForeignRunLinkRecord,
  type GraphEdgeRecord,
  type ReceiptOutcome,
  type VerificationScope,
  type WorkingTreeDeltaRecord,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import type { RegistryHarnessId } from "../../../packages/acp-contract/index.ts"

export const UNKNOWN_UNVERIFIED_STORE_FORBIDDEN = "UNKNOWN_UNVERIFIED_STORE_FORBIDDEN" as const
export const OPAQUE_HOOK_METADATA_KEYS: ReadonlySet<string> = new Set([
  "transcript_path",
  "agent_transcript_path",
])

export class ForbiddenPrivateStoreError extends Error {
  readonly code = UNKNOWN_UNVERIFIED_STORE_FORBIDDEN
  readonly storePath?: string

  constructor(message: string, storePath?: string) {
    super(message)
    this.name = "ForbiddenPrivateStoreError"
    this.storePath = storePath
  }
}

export type ObserverHarnessId =
  | "opencode"
  | "antigravity"
  | "claude_code"
  | "cursor"
  | "devin"
  | "t3code"
  | "codex"
  | "acp"

export type ObserverDriverId =
  | "opencode_db"
  | "steward_acp_v1"
  | "antigravity_db"
  | "acp_v1"
  | "acp_v2"
  | "claude_hooks"
  | "cursor_acp"
  | "codex_app_server"
  | "t3_statev2"

export const ORPHAN_RUNNING_CEILING_MS = 6 * 60 * 60 * 1000

export interface ExecutionRunTimestamps {
  readonly runId: string
  readonly created_at: number
  readonly active_started_at: number | null
  readonly completed_at: number | null
  readonly duration_ms: number
  readonly last_event_at: number
  readonly start_head_sha: string | null
  readonly end_head_sha: string | null
}

export interface ObservedAttachmentRef {
  readonly name: string
  readonly mime: string | null
  readonly path: string | null
}

export interface ObservedTurnComment {
  readonly label: string | null
  readonly text: string
}

export interface ObservedTurnAnchor {
  readonly sessionId: string
  readonly runId: string
  readonly messageId: string
  readonly turnSeq: number
  readonly displayText: string
  readonly attachments: readonly ObservedAttachmentRef[]
  readonly comments: readonly ObservedTurnComment[]
  readonly agentNames: readonly string[]
  readonly skillNames: readonly string[]
  readonly assistantOutcomeSummary: string | null
  readonly startedAt: number
  readonly endedAt: number | null
  readonly durationMs: number
}

export interface ObservedCommandEvent {
  readonly eventId: string
  readonly command: string
  readonly receiptScope: VerificationScope
  readonly captureTiming: CaptureTiming
  readonly outcome: ReceiptOutcome
  readonly exitCode: number
  readonly errorSig: string | null
  readonly outputExcerpt: string
  readonly startedAt: number
  readonly completedAt: number
  readonly durationMs: number
  readonly runId: string | null
  readonly sessionId: string | null
  readonly harness: string
  readonly worktreePath: string | null
  readonly rawSourceRef: string
}

export interface ObservedRunBundle {
  readonly runs: readonly ExecutionRunRecord[]
  readonly foreignRunLinks: readonly ForeignRunLinkRecord[]
  readonly compactionEpochs: readonly CompactionEpochRecord[]
  readonly graphEdges: readonly GraphEdgeRecord[]
  readonly deltas: readonly WorkingTreeDeltaRecord[]
  readonly warnings: readonly string[]
  readonly runTimestampsById?: ReadonlyMap<string, ExecutionRunTimestamps>
  readonly turnAnchors?: readonly ObservedTurnAnchor[]
  readonly commandEvents?: readonly ObservedCommandEvent[]
}

export function isBannedPlaceholderModel(modelRef: string | null | undefined): boolean {
  if (!modelRef) return false
  const clean = modelRef.trim().toLowerCase()
  if (!clean) return false
  return clean === "nd-delegate" || clean.endsWith("/nd-delegate") || clean.includes("/nd-delegate#")
}

export function sanitizeModelRef(modelRef: string | null | undefined): string | null {
  const clean = asNonEmptyString(modelRef)
  if (!clean || isBannedPlaceholderModel(clean)) return null
  return clean
}

export type CanonicalHarnessId = ObserverHarnessId
export type CanonicalDriverId = ObserverDriverId
export type TrajectorySessionStatus =
  | "running"
  | "idle"
  | "requires_action"
  | "compacting"
  | "completed"
  | "error"
  | "unknown"
export type TrajectoryItemKind =
  | "user"
  | "assistant"
  | "reasoning"
  | "tool_call"
  | "subagent_spawn"
  | "diff"
  | "permission"
  | "compaction"
  | "skill"
export type TrajectoryEditOp = "add" | "modify" | "delete" | "rename"
export type TrajectoryAttributionKind =
  | "agent"
  | "agent_sealed"
  | "agent_fragment"
  | "agent_shell"
  | "agent_then_changed"
  | "other_session"
  | "owner_or_external"
  | "pre_existing"
  | "unknown"
export type TrajectoryProofRule = "commit" | "ledger" | "ledger-fragment" | "git_patch" | "shell" | "baseline"

export interface CanonicalTrajectorySession {
  readonly sessionUri: string
  readonly sessionId: string
  readonly rootSessionId: string
  readonly parentSessionId?: string | null
  readonly depth?: number
  readonly harness: CanonicalHarnessId
  readonly driver: CanonicalDriverId
  readonly nativeSessionRef?: string | null
  readonly nativeParentRef?: string | null
  readonly projectRoot: string
  readonly worktreeRoot: string
  readonly branch?: string | null
  readonly modelRef?: string | null
  readonly sliceSlug?: string | null
  readonly ticketId?: string | null
  readonly status: TrajectorySessionStatus
  readonly costUsd?: number
  readonly tokIn?: number
  readonly tokOut?: number
  readonly tokCacheRead?: number
  readonly tokCacheWrite?: number
  readonly createdAt: number
  readonly updatedAt: number
}

export interface CanonicalTrajectoryTurn {
  readonly turnUri: string
  readonly sessionId: string
  readonly turnIndex: number
  readonly nativeTurnId?: string | null
  readonly promptBlobSha?: string | null
  readonly stopReason?: string | null
  readonly startedAt: number
  readonly endedAt?: number | null
}

export interface CanonicalTrajectoryItem {
  readonly itemUri: string
  readonly sessionId: string
  readonly turnUri?: string | null
  readonly turnIndex: number
  readonly ordinal: number
  readonly itemKind: TrajectoryItemKind
  readonly callId?: string | null
  readonly toolName?: string | null
  readonly status?: string | null
  readonly targetPath?: string | null
  readonly summary: string
  readonly payloadBlobSha?: string | null
  readonly rawSourceRef: string
  readonly createdAt: number
}

export interface CanonicalEditAttribution {
  readonly attributionId: string
  readonly sessionId: string
  readonly turnUri?: string | null
  readonly turnIndex?: number | null
  readonly callId?: string | null
  readonly relPath: string
  readonly op: TrajectoryEditOp
  readonly beforeSha256?: string | null
  readonly afterSha256?: string | null
  readonly diskSha256?: string | null
  readonly attributionKind: TrajectoryAttributionKind
  readonly proofRule: TrajectoryProofRule
  readonly commitSha?: string | null
  readonly hiddenCheckpointRef?: string | null
  readonly createdAt: number
}

export interface CanonicalTrajectoryBatch {
  readonly sessions: readonly CanonicalTrajectorySession[]
  readonly turns: readonly CanonicalTrajectoryTurn[]
  readonly items: readonly CanonicalTrajectoryItem[]
  readonly editAttributions: readonly CanonicalEditAttribution[]
}

export interface FileStatStamp {
  readonly mtimeMs: number
  readonly size: number
  readonly walMtimeMs: number | null
  readonly walSize: number | null
}

export interface AdapterNormalizeOptions {
  readonly projectRoot: string
  readonly projectId?: string
  readonly worktreeId?: string | null
  readonly nowMs?: number
  readonly headSha?: string | null
  readonly clientResolvedHarnessId?: RegistryHarnessId
}

const TERMINAL_ITEM_STATUSES = new Set(["completed", "failed", "canceled", "cancelled", "error"])
const IN_PROGRESS_STATUSES = new Set(["inprogress", "in_progress", "running", "pending", "started"])

const STEWARD_DIR_NAME = "hivemind-steward-oc-devin"
const STEWARD_FORBIDDEN_SEGMENT_RE =
  /(?:^|[-_.])(?:auth-state|oauth|credentials?|tokens?|secrets?|provider-secrets)(?:$|[-_.])/i
const SQLITE_EXT_RE = /\.(?:sqlite3?|db)(?:-(?:wal|shm|journal))?$/i
const VSCDB_BASE_RE = new RegExp(`^state\\.${"vscdb"}(?:-(?:wal|shm|journal))?$`, "i")

export const isPlainRecord = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === "object" && !Array.isArray(v)

export const asNonEmptyString = (v: unknown): string | null =>
  typeof v === "string" && v.trim().length > 0 ? v.trim() : null

export const stableShortHash = (input: string): string => sha256Hex(input).slice(0, 16)

export const isStringArray = (v: unknown): v is readonly string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string")

export const excerptText = (text: string, maxChars = 160): string => {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length <= maxChars ? flat : `${flat.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`
}

export function parseTimestampMs(raw: unknown, fallbackMs: number): number {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return raw < 1e12 ? Math.trunc(raw * 1000) : Math.trunc(raw)
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    const num = Number(raw.trim())
    if (Number.isFinite(num) && num > 0) {
      return num < 1e12 ? Math.trunc(num * 1000) : Math.trunc(num)
    }
    const parsed = Date.parse(raw.trim())
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return fallbackMs
}

const SAFE_REALPATH_CACHE_MAX = 2_048
const safeRealpathCache = new Map<string, string>()

function stripTrailingSlashes(p: string): string {
  const norm = p.replace(/\\/g, "/")
  if (norm.length <= 1) return norm || "/"
  return norm.replace(/\/+$/, "") || "/"
}

export function safeRealpath(targetPath: string): string {
  const trimmed = targetPath.trim()
  if (!trimmed) return "/"
  const resolved = path.resolve(trimmed)
  const cached = safeRealpathCache.get(resolved)
  if (cached !== undefined) return cached

  let out: string | null = null
  try {
    out = stripTrailingSlashes(realpathSync(resolved))
  } catch {
    // Walk up to longest existing ancestor so macOS /var -> /private/var resolves even for pending paths
    const tailSegments: string[] = []
    let cursor = resolved
    while (true) {
      const parent = path.dirname(cursor)
      if (parent === cursor) break
      tailSegments.unshift(path.basename(cursor))
      cursor = parent
      try {
        const realAncestor = realpathSync(cursor)
        out = stripTrailingSlashes(path.join(realAncestor, ...tailSegments))
        break
      } catch {
        // intentional: keep walking up until an existing ancestor is found
      }
    }
  }

  const finalPath = out ?? stripTrailingSlashes(resolved)
  if (safeRealpathCache.size >= SAFE_REALPATH_CACHE_MAX) {
    const oldestKey = safeRealpathCache.keys().next().value
    if (oldestKey !== undefined) safeRealpathCache.delete(oldestKey)
  }
  safeRealpathCache.set(resolved, finalPath)
  return finalPath
}

export function readSqliteFileStatStamp(dbPath: string): FileStatStamp | null {
  try {
    const st = statSync(dbPath)
    let walMtimeMs: number | null = null
    let walSize: number | null = null
    try {
      const wst = statSync(`${dbPath}-wal`)
      walMtimeMs = wst.mtimeMs
      walSize = wst.size
    } catch {
      // intentional: -wal sidecar is absent on cleanly-closed DBs
    }
    return {
      mtimeMs: st.mtimeMs,
      size: st.size,
      walMtimeMs,
      walSize,
    }
  } catch {
    // intentional: missing or inaccessible DB returns null stamp
    return null
  }
}

export function isSameFileStatStamp(a: FileStatStamp | undefined | null, b: FileStatStamp | undefined | null): boolean {
  if (!a || !b) return false
  return a.mtimeMs === b.mtimeMs && a.size === b.size && a.walMtimeMs === b.walMtimeMs && a.walSize === b.walSize
}

export function lookupProjectIdByRoot(
  rootPath: string | null | undefined,
  projectIdsByRoot?: ReadonlyMap<string, string>,
): string | undefined {
  if (!rootPath || !projectIdsByRoot || projectIdsByRoot.size === 0) return undefined
  const clean = stripTrailingSlashes(rootPath)
  const direct = projectIdsByRoot.get(clean) ?? projectIdsByRoot.get(rootPath)
  if (direct !== undefined) return direct
  const real = safeRealpath(clean)
  const realHit = projectIdsByRoot.get(real)
  if (realHit !== undefined) return realHit
  for (const [k, v] of projectIdsByRoot.entries()) {
    if (safeRealpath(k) === real) return v
  }
  return undefined
}

export function normalizeObserverPath(
  rawPath: string | null | undefined,
  worktreeRoot?: string,
  projectRoot?: string,
): string | null {
  const trimmed = asNonEmptyString(rawPath)
  if (!trimmed) return null

  let candidate = trimmed
  if (candidate.startsWith("file://")) {
    try {
      candidate = decodeURIComponent(new URL(candidate).pathname)
    } catch {
      // intentional: malformed file:// URI falls back to raw slice
      candidate = candidate.slice("file://".length)
    }
  }

  if (path.isAbsolute(candidate)) {
    const realCandidate = safeRealpath(candidate)
    const roots = [worktreeRoot, projectRoot].filter((r): r is string => Boolean(r && r.trim().length > 0))
    for (const root of roots) {
      const realRoot = safeRealpath(root)
      if (realCandidate === realRoot) return "."
      if (realCandidate.startsWith(`${realRoot}/`)) {
        return realCandidate.slice(realRoot.length + 1)
      }
    }
  }

  return normalizeRepoPath(trimmed, worktreeRoot ?? projectRoot) || normalizeRepoPath(trimmed, projectRoot) || null
}

export function mapEditOp(raw: string | null | undefined): TrajectoryEditOp {
  const v = (raw ?? "").trim().toLowerCase()
  if (v === "add" || v === "added" || v === "create" || v === "created" || v === "write" || v === "new") return "add"
  if (v === "delete" || v === "deleted" || v === "remove" || v === "removed") return "delete"
  if (v === "rename" || v === "renamed" || v === "move" || v === "moved") return "rename"
  return "modify"
}

export function shouldPreserveTerminalStatus(
  existingStatus: string | null | undefined,
  incomingStatus: string | null | undefined,
): boolean {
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

export function deriveProjectIdForRoot(canonicalRoot: string): string {
  const clean = canonicalRoot.replace(/\/+$/, "") || "/"
  const base = path.basename(clean) || "repo"
  return mintProjectId(sha256Hex(clean).slice(0, 8), base)
}

export function deriveRunId(harness: string, nativeUriOrId: string): string {
  return mintRunId(harness, sha256Hex(nativeUriOrId).slice(0, 12))
}

export function deriveEpochId(runId: string, seq: number): string {
  return mintEpochId(runId, Math.max(0, Math.trunc(seq)))
}

export function orderExecutionRunsTopologically(runs: readonly ExecutionRunRecord[]): ExecutionRunRecord[] {
  const byId = new Map(runs.map((r) => [r.run_id, r]))
  const visited = new Set<string>()
  const visiting = new Set<string>()
  const ordered: ExecutionRunRecord[] = []
  const visit = (run: ExecutionRunRecord): void => {
    if (visited.has(run.run_id) || visiting.has(run.run_id)) return
    visiting.add(run.run_id)
    if (run.parent_run_id && byId.has(run.parent_run_id)) {
      visit(byId.get(run.parent_run_id)!)
    }
    if (run.supersedes_run_id && byId.has(run.supersedes_run_id)) {
      visit(byId.get(run.supersedes_run_id)!)
    }
    visiting.delete(run.run_id)
    visited.add(run.run_id)
    ordered.push(run)
  }
  for (const run of runs) visit(run)
  return ordered
}

function canonicalizePathCandidates(raw: string): readonly string[] {
  const trimmed = raw.trim()
  if (!trimmed) return []
  const out = new Set<string>([trimmed])
  let s = trimmed.replace(/^file:\/\/(?:localhost)?/i, "").replace(/[?#].*$/, "")
  for (let pass = 0; pass < 2; pass += 1) {
    try {
      const dec = decodeURIComponent(s)
      if (dec === s) break
      s = dec
    } catch {
      // intentional: malformed percent-encoding falls back to undecoded candidate
      break
    }
  }
  const slashNormalized = path.posix.normalize(s.replace(/\\/g, "/"))
  out.add(slashNormalized)
  if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://")) {
    const resolved = path.resolve(s)
    out.add(resolved.replace(/\\/g, "/"))
    if (existsSync(resolved)) {
      try {
        out.add(realpathSync(resolved).replace(/\\/g, "/"))
      } catch {
        // intentional: broken symlink or permission issue falls back to logical path
      }
    }
    const parentDir = path.dirname(resolved)
    if (existsSync(parentDir)) {
      try {
        out.add(path.join(realpathSync(parentDir), path.basename(resolved)).replace(/\\/g, "/"))
      } catch {
        // intentional: unresolvable parent dir falls back to logical path
      }
    }
  }
  return [...out]
}

function hasConsecutiveSegments(segments: readonly string[], first: string, second: string): boolean {
  for (let i = 0; i < segments.length - 1; i += 1) {
    if (segments[i]!.toLowerCase() === first && segments[i + 1]!.toLowerCase() === second) {
      return true
    }
  }
  return false
}

function isAllowedStewardTrajectorySubpath(segmentsAfterAcp: readonly string[]): boolean {
  if (segmentsAfterAcp.length === 0) return true
  const head = segmentsAfterAcp[0]!
  if (head === "conversation_summaries.db" && segmentsAfterAcp.length === 1) return true
  if (head === "transcript.jsonl" && segmentsAfterAcp.length === 1) return true
  if (head === "conversations") {
    if (segmentsAfterAcp.length === 1) return true
    const leaf = segmentsAfterAcp[1]!
    return segmentsAfterAcp.length === 2 && (leaf.endsWith(".db") || leaf.endsWith(".meta"))
  }
  if (head === "scratch") {
    if (segmentsAfterAcp.length === 1) return false
    return segmentsAfterAcp[1] === "teamwork"
  }
  return false
}

function checkStewardCandidate(candidate: string): string | null {
  const segments = candidate.split("/").filter((s) => s.length > 0)
  const stewardIdx = segments.findIndex((s) => s.toLowerCase() === STEWARD_DIR_NAME)
  if (stewardIdx === -1) return null

  const rest = segments.slice(stewardIdx + 1)
  if (rest.length === 0) {
    return "Direct Steward root directory traversal is forbidden; use bounded accounts/*/*/antigravity-acp/ trajectories"
  }

  for (const seg of rest) {
    if (STEWARD_FORBIDDEN_SEGMENT_RE.test(seg)) {
      return "Steward on-disk OAuth/credential/auth-state path is forbidden"
    }
  }

  if (rest[0]!.toLowerCase() === "accounts") {
    // Expect: accounts / <acct> / <provider> / antigravity-acp / ...
    if (rest.length < 4 || rest[3]!.toLowerCase() !== "antigravity-acp") {
      return "Steward accounts/ path outside bounded antigravity-acp/{conversation_summaries.db,conversations/,transcript.jsonl,scratch/teamwork/} allowlist is forbidden"
    }
    const tail = rest.slice(4)
    if (!isAllowedStewardTrajectorySubpath(tail)) {
      return "Steward antigravity-acp/ subpath is outside the bounded trajectory allowlist"
    }
    return null
  }

  // Only accounts/*/*/antigravity-acp/ is permitted under Steward's data root
  return "Steward path outside bounded accounts/*/*/antigravity-acp/ trajectory allowlist is forbidden"
}

function checkForbiddenPrivateStoreCandidate(candidate: string): string | null {
  const normalized = candidate.replace(/\\/g, "/")
  const segments = normalized.split("/").filter((s) => s.length > 0)
  if (segments.length === 0) return null
  const last = segments[segments.length - 1]!

  // 1. Claude private transcripts (.claude/projects/.../*.jsonl)
  for (let i = 0; i < segments.length - 2; i += 1) {
    if (
      segments[i]!.toLowerCase() === ".claude" &&
      segments[i + 1]!.toLowerCase() === "projects" &&
      last.toLowerCase().endsWith(".jsonl")
    ) {
      return "forbidden UNKNOWN/UNVERIFIED Claude private transcript store"
    }
  }

  // 2. Cursor state.vscdb (incl. -wal/-shm/-journal)
  if (VSCDB_BASE_RE.test(last)) {
    return "forbidden UNKNOWN/UNVERIFIED Cursor state database"
  }

  // 3 & 4. Codex private SQLite stores and sessions/*.jsonl
  const codexIdx = segments.findIndex((s) => s.toLowerCase() === ".codex")
  if (codexIdx !== -1 && codexIdx < segments.length - 1) {
    if (SQLITE_EXT_RE.test(last)) {
      return "forbidden UNKNOWN/UNVERIFIED Codex private SQLite store"
    }
    if (segments[codexIdx + 1]!.toLowerCase() === "sessions" && last.toLowerCase().endsWith(".jsonl")) {
      return "forbidden UNKNOWN/UNVERIFIED Codex private session transcript"
    }
  }

  // 5 & 6. T3 Code userdata/secrets & userdata/clerk
  if (hasConsecutiveSegments(segments, "userdata", "secrets")) {
    return "forbidden T3 private secrets store"
  }
  if (hasConsecutiveSegments(segments, "userdata", "clerk")) {
    return "forbidden T3 private Clerk auth store"
  }

  // Antigravity oauth token / credential files under ~/.gemini/
  if (segments.some((s) => s.toLowerCase() === ".gemini") && STEWARD_FORBIDDEN_SEGMENT_RE.test(last)) {
    return "forbidden Antigravity OAuth/credential file"
  }

  return checkStewardCandidate(normalized)
}

export function findForbiddenExternalPathReason(
  value: unknown,
  options: { readonly opaqueKeys?: ReadonlySet<string>; readonly keyPath?: string; readonly depth?: number } = {},
): string | null {
  const depth = options.depth ?? 0
  const keyPath = options.keyPath ?? "sourcePath"
  if (depth > 16 || value === null || value === undefined) return null

  if (typeof value === "string") {
    for (const candidate of canonicalizePathCandidates(value)) {
      const reason = checkForbiddenPrivateStoreCandidate(candidate)
      if (reason) return `${keyPath} references ${reason}: ${value.trim()}`
    }
    return null
  }

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const hit = findForbiddenExternalPathReason(value[i], {
        opaqueKeys: options.opaqueKeys,
        keyPath: `${keyPath}[${i}]`,
        depth: depth + 1,
      })
      if (hit) return hit
    }
    return null
  }

  if (isPlainRecord(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (options.opaqueKeys?.has(k)) continue
      const hit = findForbiddenExternalPathReason(v, {
        opaqueKeys: options.opaqueKeys,
        keyPath: `${keyPath}.${k}`,
        depth: depth + 1,
      })
      if (hit) return hit
    }
  }

  return null
}

export function assertExternalPathAllowed(rawPath: string, context = "sourcePath"): void {
  const reason = findForbiddenExternalPathReason(rawPath, { keyPath: context })
  if (reason) {
    throw new ForbiddenPrivateStoreError(reason, rawPath)
  }
}

export function assertExternalPayloadAllowed(
  value: unknown,
  options?: { readonly opaqueKeys?: ReadonlySet<string>; readonly keyPath?: string },
): void {
  const reason = findForbiddenExternalPathReason(value, options)
  if (reason) {
    throw new ForbiddenPrivateStoreError(reason)
  }
}

export function resolveOsDataDir(homeDirOverride?: string): string {
  const xdg = process.env.XDG_DATA_HOME?.trim()
  if (xdg) return xdg
  const home = homeDirOverride ?? (process.env.HOME?.trim() || homedir())
  return path.join(home, ".local", "share")
}

export function buildStewardAntigravityAcpPath(
  accountId: string,
  providerId: string,
  subpath?: string,
  osDataDir?: string,
): string {
  const baseDataDir = osDataDir ?? path.join(resolveOsDataDir(), "opencode")
  const acpDir = path.join(baseDataDir, STEWARD_DIR_NAME, "accounts", accountId, providerId, "antigravity-acp")
  const full = subpath ? path.join(acpDir, subpath) : acpDir
  assertExternalPathAllowed(full, "stewardAntigravityPath")
  return full
}
