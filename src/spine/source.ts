import { Database } from "bun:sqlite"
import type { Harness, KvBindingRow, KvContextPruneRow, KvForeignIndexRow, KvState, MessageRow, ProjectRow, SessionRow } from "../archive/types.ts"

export class SessionPartSchemaDriftError extends Error {
  readonly table: string
  readonly column?: string
  constructor(table: string, column?: string) {
    super(
      column
        ? `session-archive: host schema drift: ${table}.${column} missing`
        : `session-archive: host schema drift: ${table} table missing`,
    )
    this.name = "SessionPartSchemaDriftError"
    this.table = table
    this.column = column
  }
}

export interface SessionPartRow {
  readonly message_id: string
  readonly session_id: string
  readonly ordinal: number
  readonly type: string
  readonly call_id: string | null
  readonly time_created: number
  readonly time_updated: number
  readonly data: unknown
}

export type StewardBindingPhase = "bound" | "sent" | "accepted" | "acknowledged"

interface StewardKvBase {
  readonly rawKey: string
  readonly pluginId: string
  readonly timeCreated: number | null
  readonly timeUpdated: number | null
}

export interface StewardBindingRecord extends StewardKvBase {
  readonly kind: "binding"
  readonly scope: "bindings" | "root-bindings"
  readonly sessionID: string
  readonly childSessionID: string
  readonly foreignSessionID: string
  readonly harness: string
  readonly turn: number
  readonly phase: StewardBindingPhase
  readonly digest: string
  readonly foreignAck: { readonly turn: number; readonly stopReason: string } | null
  readonly recoveredAt?: string
  readonly sentText?: string
  readonly consumedInputs?: readonly string[]
  readonly creationAdmission?: "pending" | "admitted" | "refused"
  readonly creationRefusal?: string
  readonly servingWitness?: { readonly model?: string; readonly observedAt?: string }
  readonly foreignExecuted?: true
}

export interface StewardDelegateModeRecord extends StewardKvBase {
  readonly kind: "delegate-mode"
  readonly subkey: string
  readonly entryKind: string
  readonly subject?: string
  readonly callID?: string
  readonly childSessionID?: string
  readonly parentSessionID?: string
  readonly launchMode?: string
  readonly reason?: string
  readonly createdAt?: number
  readonly releasedAt?: number
}

export interface StewardCatalogEvidenceRecord extends StewardKvBase {
  readonly kind: "catalog-evidence"
  readonly harness: string
  readonly observedAt?: string
  readonly authEpoch?: number
  readonly cwd?: string
  readonly acpBinary?: { readonly path: string; readonly version: string | null; readonly sha256?: string }
  readonly models?: readonly string[]
  readonly currentModel?: string
  readonly thinking?: readonly string[]
  readonly currentThinking?: string
  readonly updateCount: number
}

export interface StewardAuthStateRecord extends StewardKvBase {
  readonly kind: "auth-state"
  readonly harness: string
  readonly state: "signed-in" | "signed-out"
  readonly recordedAt: string
  readonly authEpoch: number
}

export type StewardKvRecord =
  | StewardBindingRecord
  | StewardDelegateModeRecord
  | StewardCatalogEvidenceRecord
  | StewardAuthStateRecord

export interface ListStewardKvOptions {
  readonly pluginId?: string
  readonly kinds?: readonly StewardKvRecord["kind"][]
  readonly sinceTimeUpdated?: number
  readonly limit?: number
}

export interface SessionSource {
  project(id: string): ProjectRow | undefined
  session(id: string): SessionRow | undefined
  children(id: string): SessionRow[]
  messages(sessionID: string, afterSeq?: number): MessageRow[]
  parts?(sessionID: string, messageIDs?: readonly string[]): SessionPartRow[]
  kvState?(sessionIDs: readonly string[], sinceTimeUpdated?: number): KvState
  stewardKvByKey?(rawKey: string): StewardKvRecord | null
  stewardBinding?(pluginId: string, sessionID: string, scope?: "bindings" | "root-bindings"): StewardBindingRecord | null
  stewardDelegateMode?(pluginId: string, subkey: string): StewardDelegateModeRecord | null
  stewardCatalogEvidence?(pluginId: string, harness: string): StewardCatalogEvidenceRecord | null
  stewardAuthState?(pluginId: string, harness: string): StewardAuthStateRecord | null
  listStewardKv?(options?: ListStewardKvOptions): StewardKvRecord[]
  readonly listProjectRootSessions?: (projectId: string, limit?: number) => readonly SessionRow[]
  readonly listAllRootSessions?: (limit?: number) => readonly SessionRow[]
  readonly listProjects?: () => readonly ProjectRow[]
  readonly listAllProjects?: () => readonly ProjectRow[]
}

// Verbatim OpenCode v2.4.4 required tables and columns (37-col session_v2 + 8-col session_part).
const REQUIRED_HOST_SCHEMA: Readonly<Record<string, readonly string[]>> = {
  project: ["id", "worktree", "time_created", "time_updated", "sandboxes"],
  session_v2: [
    "id", "project_id", "workspace_id", "parent_id", "fork_session_id", "fork_boundary",
    "slug", "directory", "path", "title", "version", "share_url",
    "summary_additions", "summary_deletions", "summary_files", "summary_diffs", "metadata",
    "cost", "tokens_input", "tokens_output", "tokens_reasoning", "tokens_cache_read", "tokens_cache_write",
    "revert", "permission", "agent", "model",
    "time_created", "time_updated", "time_idle", "time_viewed", "idle_outcome",
    "time_compacting", "time_archived", "time_suspended", "resume_attempts", "time_busy",
  ],
  session_message: ["id", "session_id", "type", "seq", "time_created", "time_updated", "data"],
  session_part: ["message_id", "session_id", "ordinal", "type", "call_id", "time_created", "time_updated", "data"],
  kv: ["key", "value", "time_created", "time_updated"],
}

type RawKvRow = { key: string; value: string; time_created: number | null; time_updated: number | null }

const parseJson = (text: unknown): unknown => {
  if (typeof text !== "string") return null
  try { return JSON.parse(text) } catch { return text }
}

const asRec = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
export const asObj = (v: unknown): Record<string, unknown> => asRec(v) ?? {}
export const asStr = (v: unknown): string | null => (typeof v === "string" ? v : null)
export const asNum = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null)
export const asArr = (v: unknown): readonly unknown[] => (Array.isArray(v) ? v : [])
const nonEmpty = (v: unknown): string | undefined => (typeof v === "string" && v.length > 0 ? v : undefined)
const asSafeInt = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined
const asBool = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null)
const isStrArr = (v: unknown, allowEmpty = false): v is readonly string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string" && (allowEmpty || x.length > 0))
const pickDefined = <T extends Record<string, unknown>>(obj: T): Partial<T> =>
  Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>

export function inferHarness(value: unknown, agent?: string | null, title?: string | null, providerId?: string | null): Harness {
  if (value === "devin" || value === "antigravity" || value === "opencode") return value
  if (providerId === "devin-native" || providerId === "devin") return "devin"
  if (providerId === "antigravity-native" || providerId === "antigravity") return "antigravity"
  if (agent?.includes("antigravity") || title?.startsWith("Antigravity")) return "antigravity"
  if (agent?.includes("devin") || title?.startsWith("Devin")) return "devin"
  return "opencode"
}

export function encodeUtf16BeHex(input: string): string {
  let out = ""
  for (let i = 0; i < input.length; i += 1) out += input.charCodeAt(i).toString(16).padStart(4, "0")
  return out
}

export function decodeUtf16BeHex(hex: string): string | null {
  if (hex.length === 0 || hex.length % 4 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null
  let out = ""
  for (let i = 0; i < hex.length; i += 4) out += String.fromCharCode(Number.parseInt(hex.slice(i, i + 4), 16))
  return out
}

export const formatStewardKvKey = (pluginId: string, logicalKey: string): string =>
  `plugin:${encodeUtf16BeHex(pluginId)}:${logicalKey}`

export function decodeHostKvKey(
  rawKey: string,
  explicitScope?: string | null,
): { readonly scope: string | null; readonly logicalKey: string } {
  if (explicitScope && explicitScope.length > 0) return { scope: explicitScope, logicalKey: rawKey }
  if (rawKey.startsWith("plugin:")) {
    const secondColon = rawKey.indexOf(":", 7)
    if (secondColon > 7) {
      const hexPart = rawKey.slice(7, secondColon)
      return { scope: `plugin:${decodeUtf16BeHex(hexPart) ?? hexPart}`, logicalKey: rawKey.slice(secondColon + 1) }
    }
  }
  return { scope: null, logicalKey: rawKey }
}

export function validateHostSchema(db: Database): void {
  const tables = new Set(
    (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((r) => r.name),
  )
  for (const [table, columns] of Object.entries(REQUIRED_HOST_SCHEMA)) {
    if (!tables.has(table)) throw new SessionPartSchemaDriftError(table)
    const cols = new Set(
      (db.query("SELECT name FROM pragma_table_info(?)").all(table) as Array<{ name: string }>).map((r) => r.name),
    )
    for (const column of columns) {
      if (!cols.has(column)) throw new SessionPartSchemaDriftError(table, column)
    }
  }
}

function parseBindingKv(
  base: StewardKvBase,
  scope: "bindings" | "root-bindings",
  keySessionID: string,
  rec: Record<string, unknown>,
): StewardBindingRecord | null {
  const childSessionID = nonEmpty(rec.childSessionID)
  const foreignSessionID = nonEmpty(rec.foreignSessionID)
  const turn = asSafeInt(rec.turn)
  const phase = nonEmpty(rec.phase)
  if (!keySessionID || rec.version !== 1 || !childSessionID || !foreignSessionID || turn === undefined) return null
  if (phase !== "bound" && phase !== "sent" && phase !== "accepted" && phase !== "acknowledged") return null
  if (phase !== "bound" && turn === 0) return null
  const digest = nonEmpty(rec.digest)
  const harness = rec.harness === undefined ? "devin" : nonEmpty(rec.harness)
  if ((digest === undefined && (turn !== 0 || phase !== "bound")) || !harness) return null

  let foreignAck: StewardBindingRecord["foreignAck"] = null
  if (rec.foreignAck !== undefined && rec.foreignAck !== null) {
    const ack = asRec(rec.foreignAck), ackTurn = asSafeInt(ack?.turn), ackStop = nonEmpty(ack?.stopReason)
    if (ackTurn === undefined || !ackStop) return null
    foreignAck = { turn: ackTurn, stopReason: ackStop }
  }
  if (rec.consumedInputs !== undefined && !isStrArr(rec.consumedInputs)) return null
  const rawAdm = rec.creationAdmission === undefined ? undefined : nonEmpty(rec.creationAdmission)
  if (rec.creationAdmission !== undefined && rawAdm !== "pending" && rawAdm !== "admitted" && rawAdm !== "refused") return null
  const creationAdmission = rawAdm as StewardBindingRecord["creationAdmission"]
  const creationRefusal = rec.creationRefusal === undefined ? undefined : nonEmpty(rec.creationRefusal)
  if (rec.creationRefusal !== undefined && creationRefusal === undefined) return null
  if (rec.foreignExecuted !== undefined && rec.foreignExecuted !== true) return null
  const sw = rec.servingWitness === undefined ? undefined : asRec(rec.servingWitness)
  if (rec.servingWitness !== undefined && !sw) return null
  const servingWitness = sw ? pickDefined({ model: nonEmpty(sw.model) ?? nonEmpty(sw.servingModel), observedAt: nonEmpty(sw.observedAt) ?? nonEmpty(sw.at) }) : undefined

  return {
    ...base, kind: "binding", scope, sessionID: keySessionID, childSessionID, foreignSessionID, harness, turn, phase,
    digest: digest ?? "", foreignAck,
    ...pickDefined({
      recoveredAt: nonEmpty(rec.recoveredAt), sentText: nonEmpty(rec.sentText),
      consumedInputs: rec.consumedInputs as readonly string[] | undefined, creationAdmission,
      creationRefusal, servingWitness, foreignExecuted: rec.foreignExecuted === true ? (true as const) : undefined,
    }),
  }
}

export function parseStewardKvRow(
  rawKey: string,
  valueText: string,
  timeCreated: number | null = null,
  timeUpdated: number | null = null,
): StewardKvRecord | null {
  const { scope, logicalKey } = decodeHostKvKey(rawKey)
  if (!scope?.startsWith("plugin:")) return null
  const pluginId = scope.slice(7)
  const rec = asRec(parseJson(valueText))
  if (!pluginId || !rec) return null
  const base: StewardKvBase = { rawKey, pluginId, timeCreated, timeUpdated }

  if (logicalKey.startsWith("bindings/")) return parseBindingKv(base, "bindings", logicalKey.slice(9), rec)
  if (logicalKey.startsWith("root-bindings/")) return parseBindingKv(base, "root-bindings", logicalKey.slice(14), rec)
  if (logicalKey.startsWith("delegate-mode/")) {
    const subkey = logicalKey.slice(14)
    const entryKind = nonEmpty(rec.kind)
    if (!subkey || rec.v !== 1 || !entryKind) return null
    return {
      ...base, kind: "delegate-mode", subkey, entryKind,
      ...pickDefined({
        subject: nonEmpty(rec.subject), callID: nonEmpty(rec.callID), childSessionID: nonEmpty(rec.childSessionID),
        parentSessionID: nonEmpty(rec.parentSessionID), launchMode: nonEmpty(rec.launchMode),
        reason: nonEmpty(rec.reason), createdAt: asNum(rec.createdAt) ?? undefined, releasedAt: asNum(rec.releasedAt) ?? undefined,
      }),
    }
  }
  if (logicalKey.startsWith("catalog-evidence/")) {
    const harness = nonEmpty(rec.harness)
    if (rec.v !== 1 || !harness || harness !== logicalKey.slice(17)) return null
    if ((rec.models !== undefined && !isStrArr(rec.models, true)) || (rec.thinking !== undefined && !isStrArr(rec.thinking, true))) return null
    if (rec.authEpoch !== undefined && asSafeInt(rec.authEpoch) === undefined) return null
    if ((rec.cwd !== undefined && !nonEmpty(rec.cwd)) || (rec.observedAt !== undefined && !nonEmpty(rec.observedAt))) return null
    if ((rec.currentModel !== undefined && !nonEmpty(rec.currentModel)) || (rec.currentThinking !== undefined && !nonEmpty(rec.currentThinking))) return null
    let acpBinary: StewardCatalogEvidenceRecord["acpBinary"]
    if (rec.acpBinary !== undefined) {
      const bin = asRec(rec.acpBinary), binPath = nonEmpty(bin?.path)
      if (!bin || !binPath) return null
      const sha256 = nonEmpty(asRec(bin.identity)?.sha256)
      acpBinary = { path: binPath, version: typeof bin.version === "string" ? bin.version : null, ...(sha256 ? { sha256 } : {}) }
    }
    return {
      ...base, kind: "catalog-evidence", harness, updateCount: Array.isArray(rec.updates) ? rec.updates.length : 0,
      ...pickDefined({
        observedAt: nonEmpty(rec.observedAt), authEpoch: asSafeInt(rec.authEpoch), cwd: nonEmpty(rec.cwd),
        acpBinary, models: rec.models as readonly string[] | undefined, currentModel: nonEmpty(rec.currentModel),
        thinking: rec.thinking as readonly string[] | undefined, currentThinking: nonEmpty(rec.currentThinking),
      }),
    }
  }
  if (logicalKey.startsWith("auth-state/")) {
    const harness = nonEmpty(rec.harness)
    const state = nonEmpty(rec.state)
    const recordedAt = nonEmpty(rec.recordedAt)
    const authEpoch = rec.authEpoch === undefined ? 0 : asSafeInt(rec.authEpoch)
    if (rec.v !== 1 || !harness || harness !== logicalKey.slice(11) || !recordedAt || authEpoch === undefined) return null
    if (state !== "signed-in" && state !== "signed-out") return null
    return { ...base, kind: "auth-state", harness, state, recordedAt, authEpoch }
  }
  return null
}

export function readStewardKvByExactKey(db: Database, rawKey: string): StewardKvRecord | null {
  const row = db.query("SELECT key, value, time_created, time_updated FROM kv WHERE key = ?").get(rawKey) as RawKvRow | null
  return row ? parseStewardKvRow(row.key, row.value, row.time_created, row.time_updated) : null
}

const readTypedKv = <K extends StewardKvRecord["kind"]>(
  db: Database, pluginId: string, logicalKey: string, kind: K,
): Extract<StewardKvRecord, { readonly kind: K }> | null => {
  const r = readStewardKvByExactKey(db, formatStewardKvKey(pluginId, logicalKey))
  return r && r.kind === kind ? (r as Extract<StewardKvRecord, { readonly kind: K }>) : null
}

export const readStewardBindingByPk = (db: Database, pluginId: string, sessionID: string, scope: "bindings" | "root-bindings" = "bindings"): StewardBindingRecord | null =>
  readTypedKv(db, pluginId, `${scope}/${sessionID}`, "binding")
export const readStewardDelegateModeByPk = (db: Database, pluginId: string, subkey: string): StewardDelegateModeRecord | null =>
  readTypedKv(db, pluginId, `delegate-mode/${subkey}`, "delegate-mode")
export const readStewardCatalogEvidenceByPk = (db: Database, pluginId: string, harness: string): StewardCatalogEvidenceRecord | null =>
  readTypedKv(db, pluginId, `catalog-evidence/${harness}`, "catalog-evidence")
export const readStewardAuthStateByPk = (db: Database, pluginId: string, harness: string): StewardAuthStateRecord | null =>
  readTypedKv(db, pluginId, `auth-state/${harness}`, "auth-state")

const STEWARD_KIND_PREFIXES: Readonly<Record<StewardKvRecord["kind"], readonly string[]>> = {
  binding: ["bindings/", "root-bindings/"],
  "delegate-mode": ["delegate-mode/"],
  "catalog-evidence": ["catalog-evidence/"],
  "auth-state": ["auth-state/"],
}
const prefixNext = (p: string): string => `${p.slice(0, -1)}${String.fromCharCode(p.charCodeAt(p.length - 1) + 1)}`

export function listStewardKvRecords(db: Database, options: ListStewardKvOptions = {}): StewardKvRecord[] {
  const limit = Math.max(1, Math.min(options.limit ?? 500, 5000))
  const kindSet = options.kinds ? new Set(options.kinds) : null
  if (kindSet && kindSet.size === 0) return []
  const basePrefix = options.pluginId ? `plugin:${encodeUtf16BeHex(options.pluginId)}:` : "plugin:"
  const prefixes = options.pluginId && kindSet
    ? [...new Set([...kindSet].flatMap((k) => STEWARD_KIND_PREFIXES[k]))].sort().map((p) => `${basePrefix}${p}`)
    : [basePrefix]
  const since = options.sinceTimeUpdated
  const stmt = db.query(
    since !== undefined
      ? "SELECT key, value, time_created, time_updated FROM kv WHERE key >= ? AND key < ? AND time_updated > ? ORDER BY key ASC"
      : "SELECT key, value, time_created, time_updated FROM kv WHERE key >= ? AND key < ? ORDER BY key ASC",
  )
  const results: StewardKvRecord[] = []
  for (const prefix of prefixes) {
    const iter = (since !== undefined ? stmt.iterate(prefix, prefixNext(prefix), since) : stmt.iterate(prefix, prefixNext(prefix))) as Iterable<RawKvRow>
    for (const row of iter) {
      const parsed = parseStewardKvRow(row.key, row.value, row.time_created, row.time_updated)
      if (!parsed || (kindSet && !kindSet.has(parsed.kind))) continue
      results.push(parsed)
      if (results.length >= limit) return results
    }
  }
  return results
}

const toSessionRow = (raw: Record<string, unknown>): SessionRow => {
  const m = asRec(parseJson(raw.model))
  const model = m && typeof m.id === "string" && typeof m.providerID === "string"
    ? typeof m.variant === "string" ? { id: m.id, providerID: m.providerID, variant: m.variant } : { id: m.id, providerID: m.providerID }
    : null
  return {
    id: raw.id as string, project_id: raw.project_id as string, parent_id: (raw.parent_id as string | null) ?? null,
    fork_session_id: (raw.fork_session_id as string | null) ?? null, fork_boundary: (raw.fork_boundary as string | null) ?? null,
    directory: raw.directory as string, title: (raw.title as string | null) ?? null, agent: (raw.agent as string | null) ?? null,
    model, idle_outcome: (raw.idle_outcome as string | null) ?? null, cost: (raw.cost as number) ?? 0,
    tokens_input: (raw.tokens_input as number) ?? 0, tokens_output: (raw.tokens_output as number) ?? 0,
    tokens_reasoning: (raw.tokens_reasoning as number) ?? 0, tokens_cache_read: (raw.tokens_cache_read as number) ?? 0,
    tokens_cache_write: (raw.tokens_cache_write as number) ?? 0,
    summary_additions: (raw.summary_additions as number | null) ?? null, summary_deletions: (raw.summary_deletions as number | null) ?? null,
    summary_files: (raw.summary_files as number | null) ?? null, time_created: raw.time_created as number,
    time_updated: raw.time_updated as number, time_idle: (raw.time_idle as number | null) ?? null,
    time_compacting: (raw.time_compacting as number | null) ?? null, time_archived: (raw.time_archived as number | null) ?? null,
    resume_attempts: (raw.resume_attempts as number) ?? 0,
  }
}

const canonicalJson = (v: unknown): string => {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "undefined"
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`
  return `{${Object.entries(v as Record<string, unknown>)
    .filter(([, val]) => val !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, val]) => `${JSON.stringify(k)}:${canonicalJson(val)}`)
    .join(",")}}`
}

const partFingerprint = (item: unknown): string => {
  const obj = asRec(item)
  if (!obj) return `raw:${canonicalJson(item)}`
  const type = asStr(obj.type)
  if (type === "text" && typeof obj.text === "string") return `text:${obj.text}`
  if (type === "reasoning") {
    const text = asStr(obj.text) ?? "", enc = asStr(asRec(obj.state)?.reasoningEncryptedContent) ?? ""
    if (text.length > 0 || enc.length > 0) return `reasoning:${JSON.stringify([text, enc])}`
  }
  return `part:${canonicalJson(obj)}`
}

export function hydrateMessageDataWithParts(data: unknown, parts: readonly SessionPartRow[]): unknown {
  if (parts.length === 0) return data
  const ordered = parts.length <= 1 ? parts : [...parts].sort((a, b) => a.ordinal - b.ordinal)
  const hydrated: Record<string, unknown>[] = []
  const seenCallIds = new Set<string>()
  const seenCounts = new Map<string, number>()
  for (const part of ordered) {
    const partObj = asObj(part.data), partType = asStr(partObj.type) ?? part.type, partId = asStr(partObj.id) ?? part.call_id
    const item = { ...partObj, type: partType, ...(partId !== null ? { id: partId } : {}) }
    if (partType === "tool" && partId) seenCallIds.add(partId)
    else { const fp = partFingerprint(item); seenCounts.set(fp, (seenCounts.get(fp) ?? 0) + 1) }
    hydrated.push(item)
  }
  const dataObj = asObj(data), inline = Array.isArray(dataObj.content) ? dataObj.content : []
  if (inline.length === 0) return { ...dataObj, content: hydrated }
  const trailing = inline.filter((item) => {
    const obj = asRec(item)
    if (obj && obj.type === "tool" && typeof obj.id === "string" && seenCallIds.has(obj.id)) return false
    const fp = partFingerprint(item), rem = seenCounts.get(fp) ?? 0
    if (rem > 0) { seenCounts.set(fp, rem - 1); return false }
    return true
  })
  return { ...dataObj, content: [...hydrated, ...trailing] }
}

export function ingestHostKv(db: Database, sessionIDs?: readonly string[], sinceTimeUpdated = 0): KvState {
  const rows = db
    .query("SELECT key, value, time_created, time_updated FROM kv WHERE time_updated > ? ORDER BY time_updated ASC, key ASC")
    .all(sinceTimeUpdated) as RawKvRow[]
  if (rows.length === 0) return { bindings: [], foreignIndex: [], contextPrunes: [] }

  const sessionFilter = sessionIDs && sessionIDs.length > 0 ? new Set(sessionIDs) : null
  const sessionMap = new Map<string, SessionRow>()
  if (sessionFilter) {
    const stmt = db.query("SELECT * FROM session_v2 WHERE id = ?")
    for (const id of sessionFilter) {
      const row = stmt.get(id)
      if (row !== null) sessionMap.set(id, toSessionRow(row as Record<string, unknown>))
    }
  }

  const bindingsByChild = new Map<string, KvBindingRow>()
  const foreignIndex: KvForeignIndexRow[] = []
  const contextPrunes: KvContextPruneRow[] = []

  for (const row of rows) {
    const { scope, logicalKey } = decodeHostKvKey(row.key)
    const val = asObj(parseJson(row.value))
    const prefix = logicalKey.startsWith("bindings/") ? "bindings/"
      : logicalKey.startsWith("root-bindings/") ? "root-bindings/"
      : logicalKey.startsWith("delegate-mode/child/") ? "delegate-mode/child/" : null
    if (prefix) {
      const targetId = logicalKey.slice(prefix.length)
      if (!targetId || (sessionFilter && !sessionFilter.has(targetId))) continue
      const cs = sessionMap.get(targetId)
      const ack = asObj(val.foreignAck)
      const sw = asObj(val.servingWitness)
      const receipts = asObj(val.receipts)
      const modeRaw = asStr(val.mode)
      const mode = modeRaw === "spawn" || modeRaw === "send" || modeRaw === "continue" ? modeRaw : null
      const prev = bindingsByChild.get(targetId)
      bindingsByChild.set(targetId, {
        child_session_id: targetId, raw_key: row.key, scope: scope ?? prev?.scope ?? null,
        driver_kind: prefix === "root-bindings/" ? "root-binding" : prefix === "bindings/" ? "native-binding" : "delegate-mode",
        harness: inferHarness(val.harness ?? prev?.harness, asStr(val.agent) ?? cs?.agent, asStr(val.title) ?? cs?.title, cs?.model?.providerID),
        foreign_session_id: asStr(val.foreignSessionID) ?? asStr(val.foreignSessionId) ?? prev?.foreign_session_id ?? null,
        parent_session_id: asStr(val.parentSessionID) ?? asStr(val.parentSessionId) ?? cs?.parent_id ?? prev?.parent_session_id ?? null,
        call_id: asStr(val.callID) ?? asStr(val.callId) ?? prev?.call_id ?? null,
        title: asStr(val.title) ?? cs?.title ?? prev?.title ?? null, cwd: asStr(val.cwd) ?? cs?.directory ?? prev?.cwd ?? null,
        agent: asStr(val.agent) ?? cs?.agent ?? prev?.agent ?? null, model: asStr(val.model) ?? cs?.model?.id ?? prev?.model ?? null,
        effort: asStr(val.effort) ?? cs?.model?.variant ?? prev?.effort ?? null, mode: mode ?? prev?.mode ?? null,
        background: asBool(val.background) ?? prev?.background ?? null,
        requested_model: asStr(asObj(receipts.model).requested) ?? asStr(val.requestedModel) ?? prev?.requested_model ?? null,
        confirmed_model: asStr(asObj(receipts.model).applied) ?? asStr(val.confirmedModel) ?? prev?.confirmed_model ?? null,
        confirmed_effort: asStr(asObj(receipts.effort).applied) ?? asStr(val.confirmedEffort) ?? prev?.confirmed_effort ?? null,
        turn: asNum(val.turn) ?? prev?.turn ?? null, phase: asStr(val.phase) ?? prev?.phase ?? null,
        foreign_ack_turn: asNum(ack.turn) ?? prev?.foreign_ack_turn ?? null,
        foreign_ack_stop_reason: asStr(ack.stopReason) ?? prev?.foreign_ack_stop_reason ?? null,
        serving_witness_model: asStr(sw.model) ?? asStr(sw.servingModel) ?? prev?.serving_witness_model ?? null,
        serving_witness_at: asStr(sw.observedAt) ?? asStr(sw.at) ?? prev?.serving_witness_at ?? null,
        consumed_inputs_json: Array.isArray(val.consumedInputs) ? JSON.stringify(val.consumedInputs) : (prev?.consumed_inputs_json ?? null),
        created_at: row.time_created ?? prev?.created_at ?? null, updated_at: row.time_updated ?? prev?.updated_at ?? null,
      })
    } else if (logicalKey === "foreign-session-index") {
      for (const [k, v] of Object.entries(val)) {
        const childId = asStr(v)
        if (!childId || (sessionFilter && !sessionFilter.has(childId))) continue
        const idx = k.indexOf(":")
        foreignIndex.push({ harness: idx > 0 ? k.slice(0, idx) : "unknown", foreign_session_id: idx > 0 ? k.slice(idx + 1) : k, child_session_id: childId, raw_key: row.key })
      }
    } else if (logicalKey.startsWith("context-prune:") || row.key.includes(":context-prune:")) {
      const sessionId = logicalKey.split("context-prune:")[1] ?? ""
      if (!sessionId || (sessionFilter && !sessionFilter.has(sessionId))) continue
      contextPrunes.push({
        session_id: sessionId, raw_key: row.key, scope, mode: asStr(val.mode),
        anchor_message_id: asStr(val.anchorMessageID) ?? asStr(val.anchorMessageId),
        recorded_at: asStr(val.recordedAt), updated_at: row.time_updated,
      })
    }
  }
  return { bindings: [...bindingsByChild.values()], foreignIndex, contextPrunes }
}

export function sqliteSource(dbPath: string): SessionSource & { close(): void } {
  const db = new Database(dbPath, { readonly: true })
  try { validateHostSchema(db) } catch (err) { db.close(); throw err }

  const qProject = db.query("SELECT id, worktree FROM project WHERE id = ?")
  const qSession = db.query("SELECT * FROM session_v2 WHERE id = ?")
  const qChildren = db.query("SELECT * FROM session_v2 WHERE parent_id = ? ORDER BY time_created, id")
  const qParts = db.query("SELECT message_id, session_id, ordinal, type, call_id, time_created, time_updated, data FROM session_part WHERE session_id = ? ORDER BY session_id ASC, message_id ASC, ordinal ASC")
  const qMsgsAll = db.query("SELECT id, session_id, type, seq, time_created, time_updated, data FROM session_message WHERE session_id = ? ORDER BY seq")
  const qMsgsAfter = db.query("SELECT id, session_id, type, seq, time_created, time_updated, data FROM session_message WHERE session_id = ? AND seq > ? ORDER BY seq")

  const loadParts = (sessionID: string, messageIDs?: readonly string[]): SessionPartRow[] => {
    if (messageIDs !== undefined && messageIDs.length === 0) return []
    const rawRows = qParts.all(sessionID) as Array<Omit<SessionPartRow, "data"> & { data: string }>
    const filter = messageIDs ? new Set(messageIDs) : null
    const out: SessionPartRow[] = []
    for (const r of rawRows) if (!filter || filter.has(r.message_id)) out.push({ ...r, data: parseJson(r.data) })
    return out
  }

  return {
    project: (id) => (qProject.get(id) as ProjectRow | null) ?? undefined,
    session: (id) => { const row = qSession.get(id); return row === null ? undefined : toSessionRow(row as Record<string, unknown>) },
    children: (id) => qChildren.all(id).map((r) => toSessionRow(r as Record<string, unknown>)),
    parts: loadParts,
    messages(sessionID, afterSeq) {
      const rows = typeof afterSeq === "number" ? qMsgsAfter.all(sessionID, afterSeq) : qMsgsAll.all(sessionID)
      const parsed = rows.map((row) => { const r = row as Omit<MessageRow, "data"> & { data: string }; return { ...r, data: parseJson(r.data) } })
      if (parsed.length === 0) return parsed
      const parts = loadParts(sessionID, parsed.map((r) => r.id))
      if (parts.length === 0) return parsed
      const byMsg = new Map<string, SessionPartRow[]>()
      for (const p of parts) { const list = byMsg.get(p.message_id); if (list) list.push(p); else byMsg.set(p.message_id, [p]) }
      return parsed.map((m) => { const mp = byMsg.get(m.id); return mp && mp.length > 0 ? { ...m, data: hydrateMessageDataWithParts(m.data, mp) } : m })
    },
    kvState: (sessionIDs, since = 0) => ingestHostKv(db, sessionIDs, since),
    stewardKvByKey: (rawKey) => readStewardKvByExactKey(db, rawKey),
    stewardBinding: (pid, sid, scope = "bindings") => readStewardBindingByPk(db, pid, sid, scope),
    stewardDelegateMode: (pid, subkey) => readStewardDelegateModeByPk(db, pid, subkey),
    stewardCatalogEvidence: (pid, harness) => readStewardCatalogEvidenceByPk(db, pid, harness),
    stewardAuthState: (pid, harness) => readStewardAuthStateByPk(db, pid, harness),
    listStewardKv: (options) => listStewardKvRecords(db, options),
    listProjectRootSessions: (projectId, limit = 2000) =>
      db.query("SELECT * FROM session_v2 WHERE project_id = ? AND parent_id IS NULL ORDER BY time_updated DESC, id ASC LIMIT ?").all(projectId, limit).map((r) => toSessionRow(r as Record<string, unknown>)),
    listAllRootSessions: (limit = 2000) =>
      db.query("SELECT * FROM session_v2 WHERE parent_id IS NULL ORDER BY time_updated DESC, id ASC LIMIT ?").all(limit).map((r) => toSessionRow(r as Record<string, unknown>)),
    listProjects: () => db.query("SELECT id, worktree FROM project ORDER BY id ASC").all() as ProjectRow[],
    listAllProjects: () => db.query("SELECT id, worktree FROM project ORDER BY id ASC").all() as ProjectRow[],
    close: () => db.close(),
  }
}
