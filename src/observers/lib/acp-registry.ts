import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import {
  PROTOCOL_V1_PROBE_NOTE,
  parseRegistryHarnessId,
  tryParseRegistryHarnessId,
  type ArtifactIntegrityResult,
  type ArtifactIntegrityVerdict,
  type DistributionChannel,
  type HarnessAvailabilityStatus,
  type HarnessProfileOverride,
  type ProtocolMatrixCapabilities,
  type ProtocolMatrixEntry,
  type ProtocolProbeLabel,
  type QuarantineRecord,
  type RegistryBinaryTarget,
  type RegistryCatalogSnapshot,
  type RegistryDistribution,
  type RegistryHarnessId,
  type RegistryManifestEntry,
  type RegistryPackageTarget,
  type RegistryPlatformTarget,
  type ResolvedHarnessEntry,
  type UntrustedWireInitializeInfo,
  type WireDialect,
  type WireDialectId,
} from "../../../packages/acp-contract/index.ts"
import { resolveWireDialect, selectDialectIdForHarness } from "./dialect-router.ts"

export function resolveDefaultAcpRegistryDir(): string {
  return path.join(
    process.env.HOME?.trim() || homedir(),
    ".local/share/opencode/repos/github.com/agentclientprotocol/registry@main",
  )
}

export const DEFAULT_ACP_REGISTRY_DIR = resolveDefaultAcpRegistryDir()

export class QuarantinedHarnessError extends Error {
  constructor(readonly harnessId: RegistryHarnessId, readonly reason: string) {
    super(`Harness "${harnessId}" is quarantined (${reason}); refusing launch without allowQuarantined: true`)
    this.name = "QuarantinedHarnessError"
  }
}

export class ArtifactSha256MismatchError extends Error {
  constructor(
    readonly harnessId: RegistryHarnessId,
    readonly expectedSha256: string,
    readonly actualSha256: string,
  ) {
    super(`Fail-closed SHA-256 mismatch for "${harnessId}": expected ${expectedSha256}, got ${actualSha256}`)
    this.name = "ArtifactSha256MismatchError"
  }
}

export class UnpinnedArtifactConsentError extends Error {
  constructor(readonly harnessId: RegistryHarnessId, readonly channel: DistributionChannel) {
    super(
      `Upstream artifact for "${harnessId}" (${channel}) has no sha256 pin; configure a local override or set allowUnpinnedArtifact: true`,
    )
    this.name = "UnpinnedArtifactConsentError"
  }
}

export interface RawRegistryPayload {
  readonly agents: readonly unknown[]
  readonly quarantine?: Readonly<Record<string, unknown>> | null
  readonly protocolMatrix?: unknown
  readonly generatedAt?: string | null
  readonly source?: "registry.json" | "agent.json" | "payload"
  readonly registryPath?: string | null
}

export interface ResolveRegistryOptions {
  readonly platformTarget?: RegistryPlatformTarget | string
  readonly profileOverrides?: readonly HarnessProfileOverride[]
  readonly probeLocalClis?: boolean
  readonly refreshCliProbe?: boolean
  readonly probeCli?: (harnessId: RegistryHarnessId) => HarnessProfileOverride | null
  readonly authStatusByHarness?: Readonly<Record<string, "authenticated" | "auth_required">>
}

export interface LoadRegistryCatalogOptions extends ResolveRegistryOptions {
  readonly registryDir?: string
  readonly localQuarantinePath?: string
}

export interface VerifyArtifactIntegrityOptions {
  readonly archiveBytes?: Uint8Array
  readonly localOverride?: HarnessProfileOverride
  readonly localOverridePath?: string
  readonly ignoreLocalOverride?: boolean
  readonly allowUnpinnedArtifact?: boolean
}

export interface PrepareHarnessLaunchOptions extends VerifyArtifactIntegrityOptions {
  readonly allowQuarantined?: boolean
  readonly wireAgentInfo?: UntrustedWireInitializeInfo
  readonly customDialects?: readonly WireDialect[]
}

export interface PreparedHarnessLaunch {
  readonly entry: ResolvedHarnessEntry
  readonly integrity: ArtifactIntegrityResult
  readonly command: string
  readonly args: readonly string[]
  readonly env?: Readonly<Record<string, string>>
  readonly protocolProbeLabel: ProtocolProbeLabel
  readonly protocolProbeNote: string
  readonly dialect: WireDialect
  readonly dialectId: WireDialectId
  readonly quarantineBypassed: boolean
}

interface SelectedDistribution {
  readonly channel: DistributionChannel
  readonly platformTarget: string | null
  readonly archiveUrl: string | null
  readonly command: string
  readonly args: readonly string[]
  readonly env?: Readonly<Record<string, string>>
  readonly installCommand: string
  readonly expectedSha256: string | null
}

const HEX64_RE = /^[0-9a-f]{64}$/
const DEFAULT_LOCAL_ACP_CLIS: Readonly<Record<string, { readonly cliName: string; readonly args: readonly string[] }>> = {
  "antigravity-acp": { cliName: "agy", args: ["acp"] },
  devin: { cliName: "devin", args: ["acp"] },
  opencode: { cliName: "opencode", args: ["acp"] },
  cursor: { cliName: "cursor-agent", args: ["acp"] },
}
const cliProbeCache = new Map<string, { readonly path: string | null; readonly version: string | null }>()

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
const asNonEmpty = (value: unknown): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : null
const asStringArray = (value: unknown): readonly string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []
const asStringRecord = (value: unknown): Readonly<Record<string, string>> | undefined => {
  const rec = asRecord(value)
  if (!rec) return undefined
  const entries = Object.entries(rec).filter((pair): pair is [string, string] => typeof pair[1] === "string")
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}
const readJsonFile = (filePath: string): unknown =>
  existsSync(filePath) ? (JSON.parse(readFileSync(filePath, "utf8")) as unknown) : null

export function detectCurrentPlatformTarget(): RegistryPlatformTarget {
  if (process.platform === "darwin") return process.arch === "arm64" ? "darwin-aarch64" : "darwin-x86_64"
  if (process.platform === "win32") return process.arch === "arm64" ? "windows-aarch64" : "windows-x86_64"
  return process.arch === "arm64" ? "linux-aarch64" : "linux-x86_64"
}

export function clearCliProbeCache(cliName?: string): void {
  if (cliName) cliProbeCache.delete(cliName)
  else cliProbeCache.clear()
}

export function probeLocalCliOverride(
  harnessId: RegistryHarnessId,
  cliNameOverride?: string,
  argsOverride?: readonly string[],
  refreshCliProbe = false,
): HarnessProfileOverride | null {
  const mapping = DEFAULT_LOCAL_ACP_CLIS[harnessId]
  const cliName = cliNameOverride ?? mapping?.cliName
  if (!cliName) return null
  const args = argsOverride ?? mapping?.args ?? ["acp"]

  let cached = refreshCliProbe ? undefined : cliProbeCache.get(cliName)
  if (!cached) {
    const resolvedPath =
      typeof Bun !== "undefined" ? Bun.which(cliName, process.env.PATH ? { PATH: process.env.PATH } : undefined) : null
    let version: string | null = null
    if (resolvedPath) {
      const out = spawnSync(resolvedPath, ["--version"], { encoding: "utf8", timeout: 1500 })
      if (out.status === 0 && out.stdout) {
        const firstLine = out.stdout.trim().split(/\r?\n/)[0]?.trim() ?? ""
        version = firstLine.match(/\d+\.\d+\.\d+(?:[-+.\w]*)?/)?.[0] ?? (firstLine.slice(0, 32) || null)
      }
    }
    cached = { path: resolvedPath, version }
    cliProbeCache.set(cliName, cached)
  }

  return cached.path
    ? { harnessId, executablePath: cached.path, args, version: cached.version, cliName, source: "path" }
    : null
}

function parseDistribution(rawDist: unknown): RegistryDistribution {
  const rec = asRecord(rawDist)
  if (!rec) return {}
  let binary: Record<string, RegistryBinaryTarget> | undefined
  const rawBinary = asRecord(rec.binary)
  if (rawBinary) {
    binary = {}
    for (const [targetKey, rawTarget] of Object.entries(rawBinary)) {
      const targetRec = asRecord(rawTarget)
      const archive = asNonEmpty(targetRec?.archive)
      const cmd = asNonEmpty(targetRec?.cmd)
      if (!targetRec || !archive || !cmd) continue
      const sha256 = asNonEmpty(targetRec.sha256) ?? undefined
      const args = targetRec.args !== undefined ? asStringArray(targetRec.args) : undefined
      const env = asStringRecord(targetRec.env)
      binary[targetKey] = {
        archive,
        cmd,
        ...(args?.length ? { args } : {}),
        ...(sha256 ? { sha256 } : {}),
        ...(env ? { env } : {}),
      }
    }
  }
  const parsePkg = (rawPkg: unknown): RegistryPackageTarget | undefined => {
    const pkgRec = asRecord(rawPkg)
    const pkg = asNonEmpty(pkgRec?.package)
    if (!pkgRec || !pkg) return undefined
    const args = pkgRec.args !== undefined ? asStringArray(pkgRec.args) : undefined
    const env = asStringRecord(pkgRec.env)
    return { package: pkg, ...(args?.length ? { args } : {}), ...(env ? { env } : {}) }
  }
  const npx = parsePkg(rec.npx)
  const uvx = parsePkg(rec.uvx)
  return {
    ...(binary && Object.keys(binary).length > 0 ? { binary } : {}),
    ...(npx ? { npx } : {}),
    ...(uvx ? { uvx } : {}),
  }
}

function parseManifestEntry(raw: unknown): RegistryManifestEntry | null {
  const rec = asRecord(raw)
  if (!rec) return null
  const id = tryParseRegistryHarnessId(rec.id)
  const name = asNonEmpty(rec.name)
  const version = asNonEmpty(rec.version)
  if (!id || !name || !version) return null

  const distribution = parseDistribution(rec.distribution)
  if (!distribution.binary && !distribution.npx && !distribution.uvx) return null

  const rawPreview = asRecord(rec.preview)
  const previewVersion = asNonEmpty(rawPreview?.version)
  const previewDist = rawPreview ? parseDistribution(rawPreview.distribution) : null
  const preview =
    previewVersion && previewDist && (previewDist.binary || previewDist.npx || previewDist.uvx)
      ? { version: previewVersion, distribution: previewDist }
      : undefined
  const repository = asNonEmpty(rec.repository)
  const website = asNonEmpty(rec.website)
  const license = asNonEmpty(rec.license)
  const licenseUrl = asNonEmpty(rec.license_url)
  const icon = asNonEmpty(rec.icon)

  return {
    id,
    name,
    version,
    description: asNonEmpty(rec.description) ?? "",
    ...(repository ? { repository } : {}),
    ...(website ? { website } : {}),
    ...(Array.isArray(rec.authors) ? { authors: asStringArray(rec.authors) } : {}),
    ...(license ? { license } : {}),
    ...(licenseUrl ? { licenseUrl } : {}),
    ...(icon ? { icon } : {}),
    distribution,
    ...(preview ? { preview } : {}),
  }
}

function extractQuarantineRecord(raw: unknown, label: string): Record<string, unknown> {
  const rec = asRecord(raw)
  if (!rec) {
    throw new Error(`Invalid ${label} payload: expected JSON object keyed by RegistryHarnessId`)
  }
  const nested = asRecord(rec.quarantined)
  if (nested && Object.keys(rec).every((k) => k === "quarantined" || k === "version" || k === "updated_at")) {
    return nested
  }
  return rec
}

function parseQuarantineMap(raw: unknown): ReadonlyMap<RegistryHarnessId, QuarantineRecord> {
  const map = new Map<RegistryHarnessId, QuarantineRecord>()
  if (raw === null || raw === undefined) return map
  const rec = extractQuarantineRecord(raw, "quarantine.json")
  for (const [rawId, rawReason] of Object.entries(rec)) {
    if (rawReason === false || rawReason === null || rawReason === undefined) continue
    const harnessId = tryParseRegistryHarnessId(rawId)
    if (!harnessId) continue
    map.set(harnessId, { harnessId, reason: asNonEmpty(rawReason) ?? "Listed in quarantine.json" })
  }
  return map
}

function parseProtocolMatrix(raw: unknown): {
  readonly generatedAt: string | null
  readonly entries: ReadonlyMap<RegistryHarnessId, ProtocolMatrixEntry>
} {
  const entries = new Map<RegistryHarnessId, ProtocolMatrixEntry>()
  const rec = asRecord(raw)
  if (!rec) return { generatedAt: null, entries }
  const agents = Array.isArray(rec.agents) ? rec.agents : []

  for (const item of agents) {
    const row = asRecord(item)
    const harnessId = tryParseRegistryHarnessId(row?.id)
    if (!row || !harnessId) continue
    const initializeStatus = asNonEmpty(asRecord(row.initialize)?.status)
    const protocolVersion = typeof row.protocolVersion === "number" ? row.protocolVersion : null
    // protocol_matrix.py hardcodes PROTOCOL_VERSION = 1, so success confirms v1-verified without implying v2 incapability.
    const probeLabel: ProtocolProbeLabel =
      protocolVersion === 1 && initializeStatus === "success" ? "v1-verified" : "unverified"
    const capRec = asRecord(row.capabilities)
    const capabilities: ProtocolMatrixCapabilities | undefined = capRec
      ? {
          ...(typeof capRec.loadSession === "boolean" ? { loadSession: capRec.loadSession } : {}),
          ...(typeof capRec.sessionList === "boolean" ? { sessionList: capRec.sessionList } : {}),
          ...(typeof capRec.sessionFork === "boolean" ? { sessionFork: capRec.sessionFork } : {}),
          ...(typeof capRec.sessionResume === "boolean" ? { sessionResume: capRec.sessionResume } : {}),
          ...(typeof capRec.sessionStop === "boolean" ? { sessionStop: capRec.sessionStop } : {}),
          ...(typeof capRec.setModel === "boolean" ? { setModel: capRec.setModel } : {}),
        }
      : undefined
    const probedAt = asNonEmpty(row.probedAt)

    entries.set(harnessId, {
      harnessId,
      protocolVersion,
      probeLabel,
      probeNote: PROTOCOL_V1_PROBE_NOTE,
      initializeStatus,
      authMethods: asStringArray(row.authMethods),
      ...(capabilities ? { capabilities } : {}),
      ...(probedAt ? { probedAt } : {}),
    })
  }
  return { generatedAt: asNonEmpty(rec.generatedAt), entries }
}

function formatBinarySelection(platform: string, target: RegistryBinaryTarget): SelectedDistribution {
  const args = target.args ?? []
  return {
    channel: "binary",
    platformTarget: platform,
    archiveUrl: target.archive,
    command: target.cmd,
    args,
    ...(target.env ? { env: target.env } : {}),
    installCommand: [target.cmd, ...args].join(" "),
    expectedSha256: target.sha256 ?? null,
  }
}

function formatPackageSelection(channel: "npx" | "uvx", target: RegistryPackageTarget): SelectedDistribution {
  const pkgArgs = target.args ?? []
  const args = channel === "npx" ? ["-y", target.package, ...pkgArgs] : [target.package, ...pkgArgs]
  return {
    channel,
    platformTarget: null,
    archiveUrl: null,
    command: channel,
    args,
    ...(target.env ? { env: target.env } : {}),
    installCommand: [channel, target.package, ...pkgArgs].join(" "),
    expectedSha256: null,
  }
}

function selectDistribution(dist: RegistryDistribution, platformTarget: string): SelectedDistribution {
  const direct = dist.binary?.[platformTarget]
  if (direct) return formatBinarySelection(platformTarget, direct)
  if (dist.npx) return formatPackageSelection("npx", dist.npx)
  if (dist.uvx) return formatPackageSelection("uvx", dist.uvx)
  const fallback = dist.binary ? Object.entries(dist.binary).find(([, target]) => target !== undefined) : undefined
  if (fallback?.[1]) return formatBinarySelection(fallback[0], fallback[1])
  throw new Error("Manifest distribution declared no usable binary, npx, or uvx target")
}

function buildHostOverrideNote(
  id: RegistryHarnessId,
  registryVersion: string,
  installCommand: string,
  override: HarnessProfileOverride | null,
): string | null {
  if (!override) return null
  if (override.note) return override.note
  const label = override.cliName ?? id
  return override.version && override.version !== registryVersion
    ? `Host ${label} CLI (${override.version}) overrides registry ${registryVersion} (${installCommand})`
    : `Local override ${override.executablePath} overrides registry ${registryVersion} (${installCommand})`
}

function inferAvailability(
  isQuarantined: boolean,
  localOverride: HarnessProfileOverride | null,
  authStatus: "authenticated" | "auth_required" | undefined,
): HarnessAvailabilityStatus {
  if (isQuarantined) return "quarantined"
  if (!localOverride) return "not_installed"
  if (localOverride.authenticated === false || authStatus === "auth_required") return "auth_required"
  return "ready"
}

function normalizeProfileOverride(override: HarnessProfileOverride | null | undefined): HarnessProfileOverride | null {
  if (!override) return null
  const id = parseRegistryHarnessId(override.harnessId)
  const executablePath = asNonEmpty(override.executablePath)
  return executablePath ? { ...override, harnessId: id, executablePath } : null
}

export function resolveRegistryPayload(
  payload: RawRegistryPayload,
  options: ResolveRegistryOptions = {},
): RegistryCatalogSnapshot {
  const platformTarget = options.platformTarget ?? detectCurrentPlatformTarget()
  const source = payload.source ?? "payload"
  const quarantineMap = parseQuarantineMap(payload.quarantine)
  const matrix = parseProtocolMatrix(payload.protocolMatrix)
  const overridesById = new Map<RegistryHarnessId, HarnessProfileOverride>()
  for (const rawOverride of options.profileOverrides ?? []) {
    const normalized = normalizeProfileOverride(rawOverride)
    if (normalized) overridesById.set(normalized.harnessId, normalized)
  }

  const probeEnabled = options.probeLocalClis ?? true
  const probeFn =
    options.probeCli ??
    ((id: RegistryHarnessId) => probeLocalCliOverride(id, undefined, undefined, options.refreshCliProbe === true))
  const seen = new Set<RegistryHarnessId>()
  const manifests: RegistryManifestEntry[] = []
  for (const rawAgent of payload.agents) {
    const parsed = parseManifestEntry(rawAgent)
    if (!parsed || seen.has(parsed.id)) continue
    seen.add(parsed.id)
    manifests.push(parsed)
  }
  manifests.sort((a, b) => a.id.localeCompare(b.id))

  let quarantinedCount = 0
  let v1VerifiedCount = 0
  const entries: ResolvedHarnessEntry[] = manifests.map((manifest) => {
    const selected = selectDistribution(manifest.distribution, platformTarget)
    const quarantine = quarantineMap.get(manifest.id) ?? null
    const isQuarantined = quarantine !== null
    if (isQuarantined) quarantinedCount += 1

    const matrixRow = matrix.entries.get(manifest.id)
    const protocolProbeLabel: ProtocolProbeLabel = matrixRow?.probeLabel ?? "unverified"
    if (protocolProbeLabel === "v1-verified") v1VerifiedCount += 1

    const localOverride =
      overridesById.get(manifest.id) ?? (probeEnabled ? normalizeProfileOverride(probeFn(manifest.id)) : null)
    const hasValidSha256Pin = selected.expectedSha256 !== null && HEX64_RE.test(selected.expectedSha256.toLowerCase())
    const integrityVerdict: ArtifactIntegrityVerdict = localOverride
      ? "local-override"
      : hasValidSha256Pin
        ? "sha256-verified"
        : "unpinned-upstream"

    return {
      id: manifest.id,
      name: manifest.name,
      description: manifest.description,
      registryVersion: manifest.version,
      channel: selected.channel,
      platformTarget: selected.platformTarget,
      archiveUrl: selected.archiveUrl,
      command: selected.command,
      args: selected.args,
      ...(selected.env ? { env: selected.env } : {}),
      installCommand: selected.installCommand,
      expectedSha256: selected.expectedSha256,
      integrityVerdict,
      quarantine,
      isQuarantined,
      protocolVersion: matrixRow?.protocolVersion ?? null,
      protocolProbeLabel,
      protocolProbeNote: PROTOCOL_V1_PROBE_NOTE,
      authMethods: matrixRow?.authMethods ?? [],
      localOverride,
      hostOverrideNote: buildHostOverrideNote(manifest.id, manifest.version, selected.installCommand, localOverride),
      availability: inferAvailability(isQuarantined, localOverride, options.authStatusByHarness?.[manifest.id]),
      dialectId: selectDialectIdForHarness(manifest.id),
      source,
    }
  })

  return {
    source,
    registryPath: payload.registryPath ?? null,
    platformTarget,
    generatedAt: payload.generatedAt ?? matrix.generatedAt,
    entries,
    quarantinedCount,
    v1VerifiedCount,
  }
}

export function loadRegistryCatalog(options: LoadRegistryCatalogOptions = {}): RegistryCatalogSnapshot {
  const registryDir = options.registryDir ?? resolveDefaultAcpRegistryDir()
  if (!existsSync(registryDir)) throw new Error(`ACP registry directory not found: ${registryDir}`)

  const registryJsonPath = path.join(registryDir, "registry.json")
  let source: "registry.json" | "agent.json" = "agent.json"
  const rawAgents: unknown[] = []

  if (existsSync(registryJsonPath)) {
    const parsed = asRecord(readJsonFile(registryJsonPath))
    if (parsed && Array.isArray(parsed.agents)) {
      source = "registry.json"
      rawAgents.push(...parsed.agents)
    }
  }
  if (rawAgents.length === 0) {
    for (const dirent of readdirSync(registryDir, { withFileTypes: true })) {
      if (!dirent.isDirectory() || dirent.name.startsWith(".")) continue
      const agentJsonPath = path.join(registryDir, dirent.name, "agent.json")
      if (existsSync(agentJsonPath)) rawAgents.push(readJsonFile(agentJsonPath))
    }
  }

  const quarantinePath = path.join(registryDir, "quarantine.json")
  const upstreamQuarantine = existsSync(quarantinePath) ? readJsonFile(quarantinePath) : null
  const localQuarantine =
    options.localQuarantinePath && existsSync(options.localQuarantinePath)
      ? readJsonFile(options.localQuarantinePath)
      : null
  let mergedQuarantine: Record<string, unknown> | null = null
  if (upstreamQuarantine !== null || localQuarantine !== null) {
    mergedQuarantine = {}
    if (upstreamQuarantine !== null) {
      Object.assign(mergedQuarantine, extractQuarantineRecord(upstreamQuarantine, "quarantine.json"))
    }
    if (localQuarantine !== null) {
      Object.assign(mergedQuarantine, extractQuarantineRecord(localQuarantine, "local quarantine.json"))
    }
  }
  const protocolMatrix = readJsonFile(path.join(registryDir, ".protocol-matrix", "latest.json"))

  return resolveRegistryPayload(
    {
      agents: rawAgents,
      quarantine: mergedQuarantine,
      protocolMatrix,
      source,
      registryPath: registryDir,
    },
    options,
  )
}

export function verifyArchiveSha256FailClosed(
  harnessId: RegistryHarnessId,
  archiveBytes: Uint8Array,
  expectedSha256: string,
): string {
  const expected = expectedSha256.trim().toLowerCase()
  const actual = createHash("sha256").update(archiveBytes).digest("hex").toLowerCase()
  if (!HEX64_RE.test(expected) || actual !== expected) {
    throw new ArtifactSha256MismatchError(harnessId, expected, actual)
  }
  return actual
}

export function verifyArtifactIntegrity(
  entry: Pick<ResolvedHarnessEntry, "id" | "channel" | "expectedSha256" | "localOverride">,
  options: VerifyArtifactIntegrityOptions = {},
): ArtifactIntegrityResult {
  const optOverridePath = asNonEmpty(options.localOverride?.executablePath)
  const explicitOverridePath = optOverridePath ?? asNonEmpty(options.localOverridePath)
  if (explicitOverridePath) {
    return {
      harnessId: entry.id,
      verdict: "local-override",
      localOverridePath: explicitOverridePath,
      ...(optOverridePath && options.localOverride?.version !== undefined
        ? { localOverrideVersion: options.localOverride.version }
        : {}),
    }
  }
  if (entry.expectedSha256 && options.archiveBytes !== undefined) {
    const expected = entry.expectedSha256.trim().toLowerCase()
    const actual = verifyArchiveSha256FailClosed(entry.id, options.archiveBytes, expected)
    return { harnessId: entry.id, verdict: "sha256-verified", actualSha256: actual, expectedSha256: expected }
  }
  const entryOverridePath = entry.localOverride?.executablePath?.trim() || null
  if (!options.ignoreLocalOverride && entryOverridePath) {
    return {
      harnessId: entry.id,
      verdict: "local-override",
      localOverridePath: entryOverridePath,
      ...(entry.localOverride?.version !== undefined ? { localOverrideVersion: entry.localOverride.version } : {}),
    }
  }
  if (entry.expectedSha256) {
    throw new ArtifactSha256MismatchError(entry.id, entry.expectedSha256.trim().toLowerCase(), "<missing-archive-bytes>")
  }
  if (options.allowUnpinnedArtifact === true) {
    return { harnessId: entry.id, verdict: "unpinned-upstream" }
  }
  throw new UnpinnedArtifactConsentError(entry.id, entry.channel)
}

export function prepareHarnessLaunch(
  entry: ResolvedHarnessEntry,
  options: PrepareHarnessLaunchOptions = {},
): PreparedHarnessLaunch {
  if (entry.isQuarantined && options.allowQuarantined !== true) {
    throw new QuarantinedHarnessError(entry.id, entry.quarantine?.reason ?? "Listed in quarantine.json")
  }
  const integrity = verifyArtifactIntegrity(entry, options)
  const dialect = resolveWireDialect(entry.id, options.wireAgentInfo, options.customDialects)
  let command = entry.command
  let args = entry.args
  if (integrity.verdict === "local-override") {
    const explicitOverride = asNonEmpty(options.localOverride?.executablePath) ? options.localOverride : null
    const override = explicitOverride ?? (!asNonEmpty(options.localOverridePath) ? entry.localOverride : null)
    command = integrity.localOverridePath ?? asNonEmpty(override?.executablePath) ?? entry.command
    const fallbackArgs =
      entry.channel === "npx" ? entry.args.slice(2) : entry.channel === "uvx" ? entry.args.slice(1) : entry.args
    args = override?.args ?? fallbackArgs
  }
  return {
    entry,
    integrity,
    command,
    args,
    ...(entry.env ? { env: entry.env } : {}),
    protocolProbeLabel: entry.protocolProbeLabel,
    protocolProbeNote: entry.protocolProbeNote,
    dialect,
    dialectId: dialect.id,
    quarantineBypassed: entry.isQuarantined,
  }
}
