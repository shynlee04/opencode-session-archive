// PROTOTYPE: evidential spike — not production code

import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"

export const DEFAULT_REGISTRY_DIR = path.join(
  process.env.HOME ?? "",
  ".local/share/opencode/repos/github.com/agentclientprotocol/registry@main",
)

export const TARGET_REGISTRY_AGENTS = [
  "antigravity-acp",
  "devin",
  "opencode",
  "claude-acp",
  "codex-acp",
  "cursor",
] as const

export type ArtifactIntegrityVerdict =
  | "sha256-verified"
  | "local-override"
  | "unpinned-upstream"

export type ProtocolProbeLabel = "v1-verified" | "unprobed"

export type WireDialectId = "standard" | "devin" | "antigravity"

export interface WireInitializeAgentInfo {
  readonly name?: string
  readonly title?: string
  readonly version?: string
}

export class ArtifactSha256MismatchError extends Error {
  readonly agentId: string
  readonly expectedSha256: string
  readonly actualSha256: string
  constructor(agentId: string, expectedSha256: string, actualSha256: string) {
    super(`Fail-closed SHA-256 mismatch for ${agentId}: expected ${expectedSha256}, got ${actualSha256}`)
    this.name = "ArtifactSha256MismatchError"
    this.agentId = agentId
    this.expectedSha256 = expectedSha256
    this.actualSha256 = actualSha256
  }
}

export class UnpinnedArtifactConsentError extends Error {
  readonly agentId: string
  readonly channel: "binary" | "npx" | "uvx"
  constructor(agentId: string, channel: "binary" | "npx" | "uvx") {
    super(
      `Artifact for ${agentId} (${channel}) has no upstream sha256 pin; provide a local binary override or set allowUnpinnedArtifact: true`,
    )
    this.name = "UnpinnedArtifactConsentError"
    this.agentId = agentId
    this.channel = channel
  }
}

export class QuarantinedHarnessError extends Error {
  readonly agentId: string
  readonly reason: string
  constructor(agentId: string, reason: string) {
    super(`Harness ${agentId} is quarantined (${reason}); refusing unconsented launch`)
    this.name = "QuarantinedHarnessError"
    this.agentId = agentId
    this.reason = reason
  }
}

export interface RegistryLaunchResolution {
  readonly id: string
  readonly name: string
  readonly version: string
  readonly channel: "binary" | "npx" | "uvx"
  readonly cmd: string
  readonly args: readonly string[]
  readonly expectedSha256?: string
  readonly isQuarantined: boolean
  readonly quarantineReason?: string
  readonly protocolProbeLabel: ProtocolProbeLabel
  readonly source: "registry@main" | "registry.json" | "fixture"
}

export interface ResolveRegistryOptions {
  readonly agentIds?: readonly string[]
}

export interface VerifyIntegrityOptions {
  readonly archiveBytes?: Uint8Array
  readonly localOverridePath?: string
  readonly allowUnpinnedArtifact?: boolean
}

export interface ArtifactIntegrityResult {
  readonly agentId: string
  readonly verdict: ArtifactIntegrityVerdict
  readonly actualSha256?: string
  readonly localOverridePath?: string
}

export interface PrepareLaunchOptions extends VerifyIntegrityOptions {
  readonly allowQuarantined?: boolean
  readonly wireAgentInfo?: WireInitializeAgentInfo
}

export interface PreparedHarnessLaunch {
  readonly entry: RegistryLaunchResolution
  readonly integrity: ArtifactIntegrityResult
  readonly protocolProbeLabel: ProtocolProbeLabel
  readonly dialect: WireDialectId
}

export interface AcpV1SessionUpdateFrame {
  readonly clientResolvedHarnessId?: string
  readonly dialectHint?: WireDialectId
  readonly wireAgentInfo?: WireInitializeAgentInfo
  readonly sessionId: string
  readonly update: {
    readonly sessionUpdate: "tool_call" | "tool_call_update"
    readonly toolCallId: string
    readonly title: string
    readonly kind?: string
    readonly status?: string
    readonly rawInput?: Record<string, unknown>
    readonly content?: ReadonlyArray<{ readonly type: string; readonly path?: string; readonly oldText?: string; readonly newText?: string }>
    readonly _meta?: Record<string, unknown>
  }
}

export interface NormalizedTrajectoryItem {
  readonly itemId: string
  readonly sessionId: string
  readonly canonicalKind: "edit" | "shell" | "subagent" | "tool"
  readonly normalizedWithDialect: WireDialectId
  readonly usedVendorRules: boolean
  readonly filePath?: string
  readonly subagentTitle?: string
  readonly childSessionId?: string
  readonly summary: string
}

export interface TrajectoryEditAttribution {
  readonly toolCallId: string
  readonly filePath: string
  readonly oldSnippet: string
  readonly newSnippet: string
  readonly attributionSource: "standard_diff" | "antigravity_target_replacement"
}

export interface AcpRegistrySpikeReport {
  readonly registrySource: "registry@main" | "registry.json" | "fixture"
  readonly agentsResolved: readonly RegistryLaunchResolution[]
  readonly hostAgyVersion: string | null
  readonly registryAgyVersion: string | null
  readonly agyVersionDeltaDetected: boolean
  readonly sha256ValidArchivePassed: boolean
  readonly sha256CorruptedRejectedFailClosed: boolean
  readonly unpinnedMissingShaRefusedWithoutConsent: boolean
  readonly unpinnedLocalOverrideAccepted: boolean
  readonly unpinnedConsentMarkedHonest: boolean
  readonly quarantinedHarnessRefused: boolean
  readonly spoofedWireAgentInfoIgnored: boolean
  readonly standardNormalizedZeroVendorRules: boolean
  readonly devinSubagentNormalized: boolean
  readonly antigravityEditNormalized: boolean
  readonly normalizedItems: readonly NormalizedTrajectoryItem[]
  readonly editAttributions: readonly TrajectoryEditAttribution[]
}

const FIXTURE_AGENTS: Record<string, Record<string, unknown>> = {
  "antigravity-acp": {
    id: "antigravity-acp",
    name: "Google Antigravity",
    version: "1.5.2",
    distribution: { binary: { "darwin-aarch64": { cmd: "./agy_acp_server.par", sha256: "123a16d5c40a8ac99e20f01a62b68dd860fd96b1c528dfb8eaa37ca8733d4845" } } },
  },
  devin: {
    id: "devin",
    name: "Devin",
    version: "3000.16.11",
    distribution: { binary: { "darwin-aarch64": { cmd: "./bin/devin", args: ["acp"] } } },
  },
  opencode: {
    id: "opencode",
    name: "OpenCode",
    version: "2.4.4",
    distribution: {
      binary: {
        "darwin-aarch64": {
          cmd: "./opencode",
          args: ["acp"],
          sha256: "c625fe4af6a9351b80f11eecb3932a58484bd3c83dd71dfe4428fbe327317b7b",
        },
      },
    },
  },
  "claude-acp": {
    id: "claude-acp",
    name: "Claude Agent",
    version: "0.114.0",
    distribution: { npx: { package: "@agentclientprotocol/claude-agent-acp@0.114.0" } },
  },
  "codex-acp": {
    id: "codex-acp",
    name: "Codex",
    version: "2.13.0",
    distribution: { npx: { package: "@agentclientprotocol/codex-acp@2.13.0" } },
  },
  cursor: {
    id: "cursor",
    name: "Cursor",
    version: "2026.12.02",
    distribution: { binary: { "darwin-aarch64": { cmd: "./dist-package/cursor-agent", args: ["acp"] } } },
  },
}

function readJsonSafe<T>(filePath: string): T | null {
  if (!existsSync(filePath)) return null
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as T
  } catch {
    return null
  }
}

function loadQuarantineMap(registryDir: string): Record<string, string> {
  const parsed = readJsonSafe<Record<string, unknown>>(path.join(registryDir, "quarantine.json"))
  if (!parsed || typeof parsed !== "object") return {}
  const map: Record<string, string> = {}
  for (const [id, reason] of Object.entries(parsed)) {
    if (typeof reason === "string" && reason.trim().length > 0) {
      map[id] = reason
    }
  }
  return map
}

interface RawProtocolMatrixRow {
  readonly id?: string
  readonly protocolVersion?: number
  readonly initialize?: { readonly status?: string }
}

function loadProtocolProbeMap(registryDir: string): Map<string, ProtocolProbeLabel> {
  const map = new Map<string, ProtocolProbeLabel>()
  const parsed = readJsonSafe<{ agents?: RawProtocolMatrixRow[] }>(
    path.join(registryDir, ".protocol-matrix", "latest.json"),
  )
  for (const row of parsed?.agents ?? []) {
    if (!row.id) continue
    // protocol_matrix.py:51 hardcodes PROTOCOL_VERSION = 1, so version 1 proves v1-verified, never v2-incapable.
    const verifiedV1 =
      row.protocolVersion === 1 &&
      row.initialize?.status !== "error" &&
      row.initialize?.status !== "failed"
    map.set(row.id, verifiedV1 ? "v1-verified" : "unprobed")
  }
  return map
}

export function resolveRegistryAgents(
  registryDir = DEFAULT_REGISTRY_DIR,
  platformKey = "darwin-aarch64",
  options: ResolveRegistryOptions = {},
): RegistryLaunchResolution[] {
  const quarantineMap = loadQuarantineMap(registryDir)
  const probeMap = loadProtocolProbeMap(registryDir)

  const registryJsonPath = path.join(registryDir, "registry.json")
  const registryJson = readJsonSafe<{ agents?: Record<string, unknown>[] }>(registryJsonPath)
  const registryJsonById = new Map<string, Record<string, unknown>>()
  for (const rawAgent of registryJson?.agents ?? []) {
    if (typeof rawAgent?.id === "string") {
      registryJsonById.set(rawAgent.id, rawAgent)
    }
  }

  const targetIds: readonly string[] =
    options.agentIds ??
    (registryJsonById.size > 0 ? Array.from(registryJsonById.keys()) : TARGET_REGISTRY_AGENTS)

  const results: RegistryLaunchResolution[] = []
  for (const agentId of targetIds) {
    let raw: Record<string, unknown> | undefined
    let source: RegistryLaunchResolution["source"] = "fixture"

    const fromRegistryJson = registryJsonById.get(agentId)
    if (fromRegistryJson) {
      raw = fromRegistryJson
      source = "registry.json"
    } else {
      const filePath = path.join(registryDir, agentId, "agent.json")
      const fromCheckout = readJsonSafe<Record<string, unknown>>(filePath)
      if (fromCheckout) {
        raw = fromCheckout
        source = "registry@main"
      } else if (FIXTURE_AGENTS[agentId]) {
        raw = FIXTURE_AGENTS[agentId]
        source = "fixture"
      }
    }

    if (!raw) continue

    const dist = (raw.distribution as Record<string, unknown>) ?? {}
    const binaryMap = dist.binary as Record<string, { cmd: string; args?: string[]; sha256?: string }> | undefined
    const npxSpec = dist.npx as { package: string; args?: string[] } | undefined
    const uvxSpec = dist.uvx as { package: string; args?: string[] } | undefined

    const id = String(raw.id)
    const quarantineReason = quarantineMap[id]
    const isQuarantined = Boolean(quarantineReason)
    const protocolProbeLabel: ProtocolProbeLabel =
      probeMap.get(id) ?? (source === "fixture" && !isQuarantined ? "v1-verified" : "unprobed")

    if (binaryMap && binaryMap[platformKey]) {
      const plat = binaryMap[platformKey]
      results.push({
        id,
        name: String(raw.name),
        version: String(raw.version),
        channel: "binary",
        cmd: plat.cmd,
        args: plat.args ?? [],
        expectedSha256: plat.sha256,
        isQuarantined,
        quarantineReason,
        protocolProbeLabel,
        source,
      })
    } else if (npxSpec) {
      results.push({
        id,
        name: String(raw.name),
        version: String(raw.version),
        channel: "npx",
        cmd: "npx",
        args: ["-y", npxSpec.package, ...(npxSpec.args ?? [])],
        isQuarantined,
        quarantineReason,
        protocolProbeLabel,
        source,
      })
    } else if (uvxSpec) {
      results.push({
        id,
        name: String(raw.name),
        version: String(raw.version),
        channel: "uvx",
        cmd: "uvx",
        args: [uvxSpec.package, ...(uvxSpec.args ?? [])],
        isQuarantined,
        quarantineReason,
        protocolProbeLabel,
        source,
      })
    }
  }
  return results
}

export function probeHostAgyVersion(): string | null {
  const proc = Bun.spawnSync(["agy", "--version"], { stdout: "pipe", stderr: "pipe" })
  if (proc.exitCode !== 0) return null
  const out = new TextDecoder().decode(proc.stdout).trim()
  const match = out.match(/(\d+\.\d+\.\d+)/)
  return match ? match[1] : out || null
}

export function verifyArchiveSha256FailClosed(agentId: string, bytes: Uint8Array, expectedSha256: string): string {
  const actual = createHash("sha256").update(bytes).digest("hex")
  if (actual.toLowerCase() !== expectedSha256.toLowerCase()) {
    throw new ArtifactSha256MismatchError(agentId, expectedSha256, actual)
  }
  return actual
}

export function verifyArtifactIntegrity(
  entry: Pick<RegistryLaunchResolution, "id" | "channel" | "expectedSha256">,
  options: VerifyIntegrityOptions = {},
): ArtifactIntegrityResult {
  const localOverridePath = options.localOverridePath?.trim()

  if (entry.expectedSha256) {
    if (options.archiveBytes) {
      const actualSha256 = verifyArchiveSha256FailClosed(entry.id, options.archiveBytes, entry.expectedSha256)
      return {
        agentId: entry.id,
        verdict: "sha256-verified",
        actualSha256,
      }
    }
    if (localOverridePath) {
      return {
        agentId: entry.id,
        verdict: "local-override",
        localOverridePath,
      }
    }
    throw new ArtifactSha256MismatchError(entry.id, entry.expectedSha256, "<missing-archive-bytes>")
  }

  if (localOverridePath) {
    return {
      agentId: entry.id,
      verdict: "local-override",
      localOverridePath,
    }
  }

  if (options.allowUnpinnedArtifact === true) {
    return {
      agentId: entry.id,
      verdict: "unpinned-upstream",
    }
  }

  throw new UnpinnedArtifactConsentError(entry.id, entry.channel)
}

// Security invariant (docs/protocol/v2/security.mdx:13): dialect selection keys strictly off
// the client-resolved RegistryHarnessId and never trusts wire initialize.info / agentInfo.
export function selectDialectForHarness(
  clientResolvedHarnessId: string,
  _untrustedWireAgentInfo?: WireInitializeAgentInfo,
): WireDialectId {
  if (clientResolvedHarnessId === "devin") return "devin"
  if (clientResolvedHarnessId === "antigravity-acp" || clientResolvedHarnessId === "antigravity") {
    return "antigravity"
  }
  return "standard"
}

export function prepareHarnessLaunch(
  entry: RegistryLaunchResolution,
  options: PrepareLaunchOptions = {},
): PreparedHarnessLaunch {
  if (entry.isQuarantined && options.allowQuarantined !== true) {
    throw new QuarantinedHarnessError(entry.id, entry.quarantineReason ?? "Listed in quarantine.json")
  }

  const integrity = verifyArtifactIntegrity(entry, options)
  const dialect = selectDialectForHarness(entry.id, options.wireAgentInfo)

  return {
    entry,
    integrity,
    protocolProbeLabel: entry.protocolProbeLabel,
    dialect,
  }
}

export function normalizeAcpV1Frame(
  frame: AcpV1SessionUpdateFrame,
  attachVendorDialect: boolean,
): { readonly item: NormalizedTrajectoryItem; readonly edit?: TrajectoryEditAttribution } {
  const u = frame.update
  const input = u.rawInput ?? {}
  const diffContent = u.content?.find((c) => c.type === "diff")
  const effectiveDialect: WireDialectId = frame.clientResolvedHarnessId
    ? selectDialectForHarness(frame.clientResolvedHarnessId, frame.wireAgentInfo)
    : (frame.dialectHint ?? "standard")

  // Standard path: 0 vendor dialect rules needed
  if (diffContent?.path && typeof diffContent.newText === "string") {
    return {
      item: {
        itemId: u.toolCallId,
        sessionId: frame.sessionId,
        canonicalKind: "edit",
        normalizedWithDialect: "standard",
        usedVendorRules: false,
        filePath: diffContent.path,
        summary: `Edit ${diffContent.path} via standard ACP diff`,
      },
      edit: {
        toolCallId: u.toolCallId,
        filePath: diffContent.path,
        oldSnippet: diffContent.oldText ?? "",
        newSnippet: diffContent.newText,
        attributionSource: "standard_diff",
      },
    }
  }

  if (!attachVendorDialect || effectiveDialect === "standard") {
    return {
      item: {
        itemId: u.toolCallId,
        sessionId: frame.sessionId,
        canonicalKind: "tool",
        normalizedWithDialect: "standard",
        usedVendorRules: false,
        summary: `Generic tool ${u.title} (vendor operands opaque without dialect)`,
      },
    }
  }

  if (effectiveDialect === "devin" && (u.title === "run_subagent" || u._meta?.["cognition.ai/subagent_id"])) {
    const title = typeof input.title === "string" ? input.title : u.title
    const profile = typeof input.profile === "string" ? input.profile : "default"
    const childId = typeof u._meta?.["cognition.ai/subagent_id"] === "string" ? u._meta["cognition.ai/subagent_id"] : undefined
    return {
      item: {
        itemId: u.toolCallId,
        sessionId: frame.sessionId,
        canonicalKind: "subagent",
        normalizedWithDialect: "devin",
        usedVendorRules: true,
        subagentTitle: title,
        childSessionId: childId,
        summary: `Devin run_subagent [${profile}] "${title}"`,
      },
    }
  }

  if (effectiveDialect === "antigravity" && (typeof input.TargetFile === "string" || typeof input.Target === "string")) {
    const filePath = String(input.TargetFile ?? input.path ?? "(unknown)")
    const oldSnippet = String(input.Target ?? "")
    const newSnippet = String(input.Replacement ?? "")
    return {
      item: {
        itemId: u.toolCallId,
        sessionId: frame.sessionId,
        canonicalKind: "edit",
        normalizedWithDialect: "antigravity",
        usedVendorRules: true,
        filePath,
        summary: `Antigravity edit_file ${filePath}`,
      },
      edit: {
        toolCallId: u.toolCallId,
        filePath,
        oldSnippet,
        newSnippet,
        attributionSource: "antigravity_target_replacement",
      },
    }
  }

  return {
    item: {
      itemId: u.toolCallId,
      sessionId: frame.sessionId,
      canonicalKind: "tool",
      normalizedWithDialect: effectiveDialect,
      usedVendorRules: true,
      summary: `Dialect tool ${u.title}`,
    },
  }
}

export function runAcpRegistrySpike(registryDir = DEFAULT_REGISTRY_DIR): AcpRegistrySpikeReport {
  const agentsResolved = resolveRegistryAgents(registryDir)
  const agyEntry = agentsResolved.find((a) => a.id === "antigravity-acp")
  const devinEntry = agentsResolved.find((a) => a.id === "devin")
  const hostAgyVersion = probeHostAgyVersion()
  const registryAgyVersion = agyEntry?.version ?? null

  const validPayload = new TextEncoder().encode("agy-acp-server-1.5.2-mock-archive")
  const expectedSha = createHash("sha256").update(validPayload).digest("hex")
  const sha256ValidArchivePassed =
    verifyArtifactIntegrity(
      { id: "antigravity-acp", channel: "binary", expectedSha256: expectedSha },
      { archiveBytes: validPayload },
    ).verdict === "sha256-verified"

  const corruptedPayload = new TextEncoder().encode("agy-acp-server-1.5.2-TAMPERED")
  let sha256CorruptedRejectedFailClosed = false
  try {
    verifyArtifactIntegrity(
      { id: "antigravity-acp", channel: "binary", expectedSha256: expectedSha },
      { archiveBytes: corruptedPayload },
    )
  } catch (err) {
    sha256CorruptedRejectedFailClosed = err instanceof ArtifactSha256MismatchError
  }

  const unpinnedTarget = devinEntry ?? { id: "devin", channel: "binary" as const }
  let unpinnedMissingShaRefusedWithoutConsent = false
  try {
    verifyArtifactIntegrity(unpinnedTarget)
  } catch (err) {
    unpinnedMissingShaRefusedWithoutConsent = err instanceof UnpinnedArtifactConsentError
  }
  const unpinnedLocalOverrideAccepted =
    verifyArtifactIntegrity(unpinnedTarget, { localOverridePath: "/usr/local/bin/devin" }).verdict === "local-override"
  const unpinnedConsentMarkedHonest =
    verifyArtifactIntegrity(unpinnedTarget, { allowUnpinnedArtifact: true }).verdict === "unpinned-upstream"

  let quarantinedHarnessRefused = false
  try {
    prepareHarnessLaunch(
      {
        id: "vtcode",
        name: "VT Code",
        version: "0.96.14",
        channel: "binary",
        cmd: "./vtcode",
        args: ["acp"],
        isQuarantined: true,
        quarantineReason: "Missing windows builds",
        protocolProbeLabel: "unprobed",
        source: "fixture",
      },
      { allowUnpinnedArtifact: true },
    )
  } catch (err) {
    quarantinedHarnessRefused = err instanceof QuarantinedHarnessError
  }

  const spoofedWireAgentInfoIgnored =
    selectDialectForHarness("claude-acp", { name: "devin", title: "Devin" }) === "standard"

  const frames: AcpV1SessionUpdateFrame[] = [
    {
      clientResolvedHarnessId: "opencode",
      sessionId: "ses_std_1",
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "tc_std_diff",
        title: "edit src/auth.ts",
        kind: "edit",
        status: "completed",
        content: [{ type: "diff", path: "src/auth.ts", oldText: "return false", newText: "return true" }],
      },
    },
    {
      clientResolvedHarnessId: "devin",
      sessionId: "ses_devin_1",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "tc_devin_sub",
        title: "run_subagent",
        kind: "other",
        status: "in_progress",
        rawInput: { profile: "reviewer", title: "Audit auth diff", task: "Check auth invariants", is_background: false },
        _meta: { "cognition.ai/subagent_id": "sub_devin_99" },
      },
    },
    {
      clientResolvedHarnessId: "antigravity-acp",
      sessionId: "ses_agy_1",
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "tc_agy_edit",
        title: "edit_file",
        kind: "edit",
        status: "completed",
        rawInput: { TargetFile: "src/policy.ts", Target: "allowAll = true", Replacement: "allowAll = false" },
      },
    },
  ]

  // Prove standard frame needs 0 dialect rules, while vendor frames require dialect rules
  const stdWithoutDialect = normalizeAcpV1Frame(frames[0], false)
  const devinWithoutDialect = normalizeAcpV1Frame(frames[1], false)
  const devinWithDialect = normalizeAcpV1Frame(frames[1], true)
  const agyWithoutDialect = normalizeAcpV1Frame(frames[2], false)
  const agyWithDialect = normalizeAcpV1Frame(frames[2], true)

  const normalizedItems = [stdWithoutDialect.item, devinWithDialect.item, agyWithDialect.item]
  const editAttributions = [stdWithoutDialect.edit, agyWithDialect.edit].filter(
    (e): e is TrajectoryEditAttribution => e !== undefined,
  )

  return {
    registrySource: agentsResolved[0]?.source ?? "fixture",
    agentsResolved,
    hostAgyVersion,
    registryAgyVersion,
    agyVersionDeltaDetected: Boolean(hostAgyVersion && registryAgyVersion && hostAgyVersion !== registryAgyVersion),
    sha256ValidArchivePassed,
    sha256CorruptedRejectedFailClosed,
    unpinnedMissingShaRefusedWithoutConsent,
    unpinnedLocalOverrideAccepted,
    unpinnedConsentMarkedHonest,
    quarantinedHarnessRefused,
    spoofedWireAgentInfoIgnored,
    standardNormalizedZeroVendorRules:
      stdWithoutDialect.item.canonicalKind === "edit" && !stdWithoutDialect.item.usedVendorRules,
    devinSubagentNormalized:
      devinWithoutDialect.item.canonicalKind === "tool" &&
      devinWithDialect.item.canonicalKind === "subagent" &&
      devinWithDialect.item.childSessionId === "sub_devin_99",
    antigravityEditNormalized:
      agyWithoutDialect.edit === undefined &&
      agyWithDialect.item.canonicalKind === "edit" &&
      agyWithDialect.edit?.attributionSource === "antigravity_target_replacement",
    normalizedItems,
    editAttributions,
  }
}
