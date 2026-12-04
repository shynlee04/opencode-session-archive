export type StewardBindingPhase = "bound" | "sent" | "accepted" | "acknowledged"
export type StewardBindingScope = "bindings" | "root-bindings"
export type StewardCreationAdmission = "pending" | "admitted" | "refused"
export type StewardAuthStateValue = "signed-in" | "signed-out"

export interface StewardKvBase {
  readonly rawKey: string
  readonly pluginId: string
  readonly timeCreated: number | null
  readonly timeUpdated: number | null
}

export interface StewardForeignAck {
  readonly turn: number
  readonly stopReason: string
}

export interface StewardServingWitness {
  readonly model?: string
  readonly observedAt?: string
}

export interface StewardBindingRecord extends StewardKvBase {
  readonly kind: "binding"
  readonly scope: StewardBindingScope
  readonly sessionID: string
  readonly childSessionID: string
  readonly foreignSessionID: string
  readonly harness: string
  readonly turn: number
  readonly phase: StewardBindingPhase
  readonly digest: string
  readonly foreignAck: StewardForeignAck | null
  readonly recoveredAt?: string
  readonly sentText?: string
  readonly consumedInputs?: readonly string[]
  readonly creationAdmission?: StewardCreationAdmission
  readonly creationRefusal?: string
  readonly servingWitness?: StewardServingWitness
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

export interface StewardAcpBinaryEvidence {
  readonly path: string
  readonly version: string | null
  readonly sha256?: string
}

export interface StewardCatalogEvidenceRecord extends StewardKvBase {
  readonly kind: "catalog-evidence"
  readonly harness: string
  readonly observedAt?: string
  readonly authEpoch?: number
  readonly cwd?: string
  readonly acpBinary?: StewardAcpBinaryEvidence
  readonly models?: readonly string[]
  readonly currentModel?: string
  readonly thinking?: readonly string[]
  readonly currentThinking?: string
  readonly updateCount: number
}

export interface StewardAuthStateRecord extends StewardKvBase {
  readonly kind: "auth-state"
  readonly harness: string
  readonly state: StewardAuthStateValue
  readonly recordedAt: string
  readonly authEpoch: number
}

export type StewardKvRecord =
  | StewardBindingRecord
  | StewardDelegateModeRecord
  | StewardCatalogEvidenceRecord
  | StewardAuthStateRecord

export const STEWARD_KV_PREFIXES: Readonly<Record<StewardKvRecord["kind"], readonly string[]>> = {
  binding: ["bindings/", "root-bindings/"],
  "delegate-mode": ["delegate-mode/"],
  "catalog-evidence": ["catalog-evidence/"],
  "auth-state": ["auth-state/"],
}

const HEX_RE = /^[0-9a-fA-F]+$/

const asRec = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined

const nonEmpty = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined

const asFiniteNum = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined

const asSafeInt = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined

const isStringArray = (value: unknown, allowEmpty = false): value is readonly string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string" && (allowEmpty || item.length > 0))

const pickDefined = <T extends Record<string, unknown>>(obj: T): Partial<T> =>
  Object.fromEntries(Object.entries(obj).filter(([, value]) => value !== undefined)) as Partial<T>

function parseJsonObject(text: string): Record<string, unknown> | undefined {
  try {
    return asRec(JSON.parse(text))
  } catch {
    return undefined
  }
}

export function encodeUtf16BeHex(input: string): string {
  let out = ""
  for (let i = 0; i < input.length; i += 1) {
    out += input.charCodeAt(i).toString(16).padStart(4, "0")
  }
  return out
}

export function decodeUtf16BeHex(hex: string): string | null {
  if (hex.length === 0 || hex.length % 4 !== 0 || !HEX_RE.test(hex)) return null
  let out = ""
  for (let i = 0; i < hex.length; i += 4) {
    out += String.fromCharCode(Number.parseInt(hex.slice(i, i + 4), 16))
  }
  return out
}

export function formatStewardKvKey(pluginId: string, logicalKey: string): string {
  return `plugin:${encodeUtf16BeHex(pluginId)}:${logicalKey}`
}

export function decodeStewardKvKey(
  rawKey: string,
): { readonly pluginId: string; readonly logicalKey: string } | null {
  if (!rawKey.startsWith("plugin:")) return null
  const secondColon = rawKey.indexOf(":", 7)
  if (secondColon <= 7) return null
  const hexPart = rawKey.slice(7, secondColon)
  const pluginId = decodeUtf16BeHex(hexPart)
  if (!pluginId) return null
  return { pluginId, logicalKey: rawKey.slice(secondColon + 1) }
}

export function buildStewardBindingKey(
  pluginId: string,
  sessionID: string,
  scope: StewardBindingScope = "bindings",
): string {
  return formatStewardKvKey(pluginId, `${scope}/${sessionID}`)
}

export function buildStewardDelegateModeKey(pluginId: string, subkey: string): string {
  return formatStewardKvKey(pluginId, `delegate-mode/${subkey}`)
}

export function buildStewardCatalogEvidenceKey(pluginId: string, harness: string): string {
  return formatStewardKvKey(pluginId, `catalog-evidence/${harness}`)
}

export function buildStewardAuthStateKey(pluginId: string, harness: string): string {
  return formatStewardKvKey(pluginId, `auth-state/${harness}`)
}

function parseBindingRecord(
  base: StewardKvBase,
  scope: StewardBindingScope,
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

  let foreignAck: StewardForeignAck | null = null
  if (rec.foreignAck !== undefined && rec.foreignAck !== null) {
    const ack = asRec(rec.foreignAck)
    const ackTurn = asSafeInt(ack?.turn)
    const ackStop = nonEmpty(ack?.stopReason)
    if (ackTurn === undefined || !ackStop) return null
    foreignAck = { turn: ackTurn, stopReason: ackStop }
  }

  if (rec.consumedInputs !== undefined && !isStringArray(rec.consumedInputs)) return null
  const rawAdm = rec.creationAdmission === undefined ? undefined : nonEmpty(rec.creationAdmission)
  if (
    rec.creationAdmission !== undefined &&
    rawAdm !== "pending" &&
    rawAdm !== "admitted" &&
    rawAdm !== "refused"
  ) {
    return null
  }
  const creationAdmission = rawAdm as StewardCreationAdmission | undefined
  const creationRefusal = rec.creationRefusal === undefined ? undefined : nonEmpty(rec.creationRefusal)
  if (rec.creationRefusal !== undefined && creationRefusal === undefined) return null
  if (rec.foreignExecuted !== undefined && rec.foreignExecuted !== true) return null

  const rawWitness = rec.servingWitness === undefined ? undefined : asRec(rec.servingWitness)
  if (rec.servingWitness !== undefined && !rawWitness) return null
  const servingWitness = rawWitness
    ? (pickDefined({
        model: nonEmpty(rawWitness.model) ?? nonEmpty(rawWitness.servingModel),
        observedAt: nonEmpty(rawWitness.observedAt) ?? nonEmpty(rawWitness.at),
      }) as StewardServingWitness)
    : undefined

  return {
    ...base,
    kind: "binding",
    scope,
    sessionID: keySessionID,
    childSessionID,
    foreignSessionID,
    harness,
    turn,
    phase,
    digest: digest ?? "",
    foreignAck,
    ...pickDefined({
      recoveredAt: nonEmpty(rec.recoveredAt),
      sentText: nonEmpty(rec.sentText),
      consumedInputs: rec.consumedInputs as readonly string[] | undefined,
      creationAdmission,
      creationRefusal,
      servingWitness,
      foreignExecuted: rec.foreignExecuted === true ? (true as const) : undefined,
    }),
  }
}

function parseDelegateModeRecord(
  base: StewardKvBase,
  subkey: string,
  rec: Record<string, unknown>,
): StewardDelegateModeRecord | null {
  const entryKind = nonEmpty(rec.kind)
  if (!subkey || rec.v !== 1 || !entryKind) return null
  return {
    ...base,
    kind: "delegate-mode",
    subkey,
    entryKind,
    ...pickDefined({
      subject: nonEmpty(rec.subject),
      callID: nonEmpty(rec.callID),
      childSessionID: nonEmpty(rec.childSessionID),
      parentSessionID: nonEmpty(rec.parentSessionID),
      launchMode: nonEmpty(rec.launchMode),
      reason: nonEmpty(rec.reason),
      createdAt: asFiniteNum(rec.createdAt),
      releasedAt: asFiniteNum(rec.releasedAt),
    }),
  }
}

function parseCatalogEvidenceRecord(
  base: StewardKvBase,
  expectedHarness: string,
  rec: Record<string, unknown>,
): StewardCatalogEvidenceRecord | null {
  const harness = nonEmpty(rec.harness)
  if (rec.v !== 1 || !harness || harness !== expectedHarness) return null
  if (rec.models !== undefined && !isStringArray(rec.models, true)) return null
  if (rec.thinking !== undefined && !isStringArray(rec.thinking, true)) return null
  if (rec.authEpoch !== undefined && asSafeInt(rec.authEpoch) === undefined) return null
  if (rec.cwd !== undefined && !nonEmpty(rec.cwd)) return null
  if (rec.observedAt !== undefined && !nonEmpty(rec.observedAt)) return null
  if (rec.currentModel !== undefined && !nonEmpty(rec.currentModel)) return null
  if (rec.currentThinking !== undefined && !nonEmpty(rec.currentThinking)) return null

  let acpBinary: StewardAcpBinaryEvidence | undefined
  if (rec.acpBinary !== undefined) {
    const bin = asRec(rec.acpBinary)
    const binPath = nonEmpty(bin?.path)
    if (!bin || !binPath) return null
    const sha256 = nonEmpty(asRec(bin.identity)?.sha256)
    acpBinary = {
      path: binPath,
      version: typeof bin.version === "string" ? bin.version : null,
      ...(sha256 ? { sha256 } : {}),
    }
  }

  return {
    ...base,
    kind: "catalog-evidence",
    harness,
    updateCount: Array.isArray(rec.updates) ? rec.updates.length : 0,
    ...pickDefined({
      observedAt: nonEmpty(rec.observedAt),
      authEpoch: asSafeInt(rec.authEpoch),
      cwd: nonEmpty(rec.cwd),
      acpBinary,
      models: rec.models as readonly string[] | undefined,
      currentModel: nonEmpty(rec.currentModel),
      thinking: rec.thinking as readonly string[] | undefined,
      currentThinking: nonEmpty(rec.currentThinking),
    }),
  }
}

function parseAuthStateRecord(
  base: StewardKvBase,
  expectedHarness: string,
  rec: Record<string, unknown>,
): StewardAuthStateRecord | null {
  const harness = nonEmpty(rec.harness)
  const state = nonEmpty(rec.state)
  const recordedAt = nonEmpty(rec.recordedAt)
  const authEpoch = rec.authEpoch === undefined ? 0 : asSafeInt(rec.authEpoch)
  if (rec.v !== 1 || !harness || harness !== expectedHarness || !recordedAt || authEpoch === undefined) return null
  if (state !== "signed-in" && state !== "signed-out") return null
  return { ...base, kind: "auth-state", harness, state, recordedAt, authEpoch }
}

export function parseStewardKvRecord(
  rawKey: string,
  valueText: string,
  timeCreated: number | null = null,
  timeUpdated: number | null = null,
): StewardKvRecord | null {
  const decoded = decodeStewardKvKey(rawKey)
  if (!decoded) return null
  const rec = parseJsonObject(valueText)
  if (!rec) return null
  const base: StewardKvBase = { rawKey, pluginId: decoded.pluginId, timeCreated, timeUpdated }

  if (decoded.logicalKey.startsWith("bindings/")) {
    return parseBindingRecord(base, "bindings", decoded.logicalKey.slice(9), rec)
  }
  if (decoded.logicalKey.startsWith("root-bindings/")) {
    return parseBindingRecord(base, "root-bindings", decoded.logicalKey.slice(14), rec)
  }
  if (decoded.logicalKey.startsWith("delegate-mode/")) {
    return parseDelegateModeRecord(base, decoded.logicalKey.slice(14), rec)
  }
  if (decoded.logicalKey.startsWith("catalog-evidence/")) {
    return parseCatalogEvidenceRecord(base, decoded.logicalKey.slice(17), rec)
  }
  if (decoded.logicalKey.startsWith("auth-state/")) {
    return parseAuthStateRecord(base, decoded.logicalKey.slice(11), rec)
  }
  return null
}
