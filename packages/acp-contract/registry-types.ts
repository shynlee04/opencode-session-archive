declare const REGISTRY_HARNESS_ID_BRAND: unique symbol

export type RegistryHarnessId = string & {
  readonly [REGISTRY_HARNESS_ID_BRAND]: "RegistryHarnessId"
}

export const REGISTRY_HARNESS_ID_PATTERN = /^[a-z][a-z0-9-]*$/

export type ArtifactIntegrityVerdict =
  | "sha256-verified"
  | "local-override"
  | "unpinned-upstream"

export type ProtocolProbeLabel = "v1-verified" | "unverified"

export const PROTOCOL_V1_PROBE_NOTE =
  "ACP Registry protocol_matrix.py probes PROTOCOL_VERSION = 1 only; v1-verified confirms ACP v1 compatibility and never implies v2 incapability."

export type HarnessAvailabilityStatus =
  | "ready"
  | "auth_required"
  | "not_installed"
  | "quarantined"

export const HARNESS_AVAILABILITY_LABELS: Readonly<Record<HarnessAvailabilityStatus, string>> = {
  ready: "Ready",
  auth_required: "Auth required",
  not_installed: "Not installed",
  quarantined: "Quarantined",
}

export type DistributionChannel = "binary" | "npx" | "uvx"

export type WireDialectId = "standard" | "devin" | "antigravity"

export type RegistryPlatformTarget =
  | "darwin-aarch64"
  | "darwin-x86_64"
  | "linux-aarch64"
  | "linux-aarch64-musl"
  | "linux-x86_64"
  | "linux-x86_64-musl"
  | "windows-aarch64"
  | "windows-x86_64"

export interface RegistryBinaryTarget {
  readonly archive: string
  readonly cmd: string
  readonly args?: readonly string[]
  readonly sha256?: string
  readonly env?: Readonly<Record<string, string>>
}

export interface RegistryPackageTarget {
  readonly package: string
  readonly args?: readonly string[]
  readonly env?: Readonly<Record<string, string>>
}

export interface RegistryDistribution {
  readonly binary?: Readonly<Record<string, RegistryBinaryTarget | undefined>>
  readonly npx?: RegistryPackageTarget
  readonly uvx?: RegistryPackageTarget
}

export interface RegistryPreviewChannel {
  readonly version: string
  readonly distribution: RegistryDistribution
}

export interface RegistryManifestEntry {
  readonly id: RegistryHarnessId
  readonly name: string
  readonly version: string
  readonly description: string
  readonly repository?: string
  readonly website?: string
  readonly authors?: readonly string[]
  readonly license?: string
  readonly licenseUrl?: string
  readonly icon?: string
  readonly distribution: RegistryDistribution
  readonly preview?: RegistryPreviewChannel
}

export interface QuarantineRecord {
  readonly harnessId: RegistryHarnessId
  readonly reason: string
}

export interface ProtocolMatrixCapabilities {
  readonly loadSession?: boolean
  readonly sessionList?: boolean
  readonly sessionFork?: boolean
  readonly sessionResume?: boolean
  readonly sessionStop?: boolean
  readonly setModel?: boolean
}

export interface ProtocolMatrixEntry {
  readonly harnessId: RegistryHarnessId
  readonly protocolVersion: number | null
  readonly probeLabel: ProtocolProbeLabel
  readonly probeNote: string
  readonly initializeStatus: string | null
  readonly authMethods: readonly string[]
  readonly capabilities?: ProtocolMatrixCapabilities
  readonly probedAt?: string
}

export interface HarnessProfileOverride {
  readonly harnessId: RegistryHarnessId
  readonly executablePath: string
  readonly args?: readonly string[]
  readonly version?: string | null
  readonly cliName?: string
  readonly note?: string
  readonly authenticated?: boolean
  readonly source?: "profile" | "path" | "explicit"
}

export interface ArtifactIntegrityResult {
  readonly harnessId: RegistryHarnessId
  readonly verdict: ArtifactIntegrityVerdict
  readonly actualSha256?: string
  readonly expectedSha256?: string
  readonly localOverridePath?: string
  readonly localOverrideVersion?: string | null
}

export interface UntrustedWireInitializeInfo {
  readonly name?: string
  readonly title?: string
  readonly version?: string
}

export interface ResolvedHarnessEntry {
  readonly id: RegistryHarnessId
  readonly name: string
  readonly description: string
  readonly registryVersion: string
  readonly channel: DistributionChannel
  readonly platformTarget: string | null
  readonly archiveUrl: string | null
  readonly command: string
  readonly args: readonly string[]
  readonly env?: Readonly<Record<string, string>>
  readonly installCommand: string
  readonly expectedSha256: string | null
  readonly integrityVerdict: ArtifactIntegrityVerdict
  readonly quarantine: QuarantineRecord | null
  readonly isQuarantined: boolean
  readonly protocolVersion: number | null
  readonly protocolProbeLabel: ProtocolProbeLabel
  readonly protocolProbeNote: string
  readonly authMethods: readonly string[]
  readonly localOverride: HarnessProfileOverride | null
  readonly hostOverrideNote: string | null
  readonly availability: HarnessAvailabilityStatus
  readonly dialectId: WireDialectId
  readonly source: "registry.json" | "agent.json" | "payload"
}

export type RegistryHarnessEntry = ResolvedHarnessEntry

export interface RegistryCatalogSnapshot {
  readonly source: "registry.json" | "agent.json" | "payload"
  readonly registryPath: string | null
  readonly platformTarget: string
  readonly generatedAt: string | null
  readonly entries: readonly ResolvedHarnessEntry[]
  readonly quarantinedCount: number
  readonly v1VerifiedCount: number
}

export function isRegistryHarnessId(value: unknown): value is RegistryHarnessId {
  return typeof value === "string" && REGISTRY_HARNESS_ID_PATTERN.test(value)
}

export function tryParseRegistryHarnessId(value: unknown): RegistryHarnessId | null {
  return isRegistryHarnessId(value) ? value : null
}

export function parseRegistryHarnessId(value: unknown): RegistryHarnessId {
  if (isRegistryHarnessId(value)) return value
  throw new Error(
    `Invalid RegistryHarnessId ${JSON.stringify(value)}: expected lowercase identifier matching ${REGISTRY_HARNESS_ID_PATTERN}`,
  )
}
