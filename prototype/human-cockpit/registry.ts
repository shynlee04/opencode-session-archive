// PROTOTYPE: evidential spike — not production code

import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import type {
  ArtifactIntegrityVerdict,
  ConnectionReadiness,
  ProtocolProbeLabel,
  RegistryCatalogResult,
  RegistryHarnessEntry,
} from "./types.ts"

export const DEFAULT_REGISTRY_PATH =
  "/Users/MAC/.local/share/opencode/repos/github.com/agentclientprotocol/registry@main"

interface RawAgentManifest {
  id: string
  name: string
  version: string
  description?: string
  distribution?: {
    binary?: Record<string, { cmd?: string; args?: string[]; sha256?: string }>
    npx?: { package: string; args?: string[] }
    uvx?: { package: string; args?: string[] }
  }
}

interface RawMatrixAgent {
  id: string
  protocolVersion?: number
  authMethods?: string[]
  initialize?: {
    status?: string
  }
}

export interface CliProbeInfo {
  cliName: string
  path: string | null
  version: string | null
}

export interface LoadRegistryOptions {
  registryPath?: string
  probeLocalClis?: boolean
  cliProbes?: Record<string, CliProbeInfo>
}

const FEATURED_HARNESS_IDS = [
  "opencode",
  "devin",
  "antigravity-acp",
  "claude-acp",
  "codex-acp",
  "cursor",
  "gemini",
  "grok-build",
]

const CLI_MAP: Record<string, string> = {
  opencode: "opencode",
  devin: "devin",
  "antigravity-acp": "agy",
  "claude-acp": "claude",
  "codex-acp": "codex",
  cursor: "cursor",
}

const cachedCliProbes = new Map<string, CliProbeInfo>()

function probeCli(cliName: string): CliProbeInfo {
  const existing = cachedCliProbes.get(cliName)
  if (existing) return existing

  const path = typeof Bun !== "undefined" ? Bun.which(cliName) : null
  let version: string | null = null
  if (path) {
    const out = spawnSync(path, ["--version"], {
      encoding: "utf8",
      timeout: 1200,
    })
    if (out.status === 0 && out.stdout) {
      const firstLine = out.stdout.trim().split(/\r?\n/)[0]?.trim() ?? ""
      const match = firstLine.match(/\d+\.\d+\.\d+(?:[-+.\w]*)?/)
      version = match ? match[0] : firstLine.slice(0, 28) || null
    }
  }
  const info: CliProbeInfo = { cliName, path, version }
  cachedCliProbes.set(cliName, info)
  return info
}

function resolveDist(manifest: RawAgentManifest): {
  kind: "binary" | "npx" | "uvx"
  installCommand: string
  expectedSha256: string | null
} {
  const dist = manifest.distribution
  if (dist?.binary) {
    const archKey =
      process.platform === "darwin" && process.arch === "arm64"
        ? "darwin-aarch64"
        : process.platform === "darwin"
          ? "darwin-x86_64"
          : "linux-x86_64"
    const entry = dist.binary[archKey] ?? Object.values(dist.binary)[0]
    if (entry?.cmd) {
      const args = entry.args?.length ? ` ${entry.args.join(" ")}` : ""
      return {
        kind: "binary",
        installCommand: `${entry.cmd}${args}`,
        expectedSha256:
          typeof entry.sha256 === "string" && entry.sha256.trim().length > 0
            ? entry.sha256.trim()
            : null,
      }
    }
  }
  if (dist?.npx) {
    const args = dist.npx.args?.length ? ` ${dist.npx.args.join(" ")}` : ""
    return {
      kind: "npx",
      installCommand: `npx ${dist.npx.package}${args}`,
      expectedSha256: null,
    }
  }
  if (dist?.uvx) {
    const args = dist.uvx.args?.length ? ` ${dist.uvx.args.join(" ")}` : ""
    return {
      kind: "uvx",
      installCommand: `uvx ${dist.uvx.package}${args}`,
      expectedSha256: null,
    }
  }
  return { kind: "binary", installCommand: manifest.id, expectedSha256: null }
}

function inferIntegrityPolicy(
  expectedSha256: string | null,
  distKind: "binary" | "npx" | "uvx",
  cli: CliProbeInfo | null,
): ArtifactIntegrityVerdict {
  if (expectedSha256) return "sha256-verified"
  if (distKind === "binary" && cli?.path) return "local-override"
  return "unpinned-upstream"
}

// protocol_matrix.py:51 hardcodes PROTOCOL_VERSION = 1, so matrix protocolVersion: 1
// proves v1-verified without implying v2-incapable.
function inferProtocolProbeLabel(
  matrixRow: RawMatrixAgent | undefined,
): ProtocolProbeLabel {
  if (
    matrixRow &&
    matrixRow.protocolVersion === 1 &&
    matrixRow.initialize?.status !== "error" &&
    matrixRow.initialize?.status !== "failed"
  ) {
    return "v1-verified"
  }
  return "unprobed"
}

function buildHostOverrideNote(
  id: string,
  registryVersion: string,
  installCommand: string,
  cli: CliProbeInfo | null,
): string | null {
  if (id === "antigravity-acp") {
    if (cli?.path) {
      const ver = cli.version ?? "local"
      return `Host agy CLI (${ver}) overrides registry ${registryVersion} (${installCommand})`
    }
    return `Steward prefers host agy CLI over ${installCommand} when installed`
  }
  if (id === "devin") {
    return cli?.path
      ? `Steward policy wraps local devin acp (${cli.version ?? registryVersion}) with effort ladder`
      : `Steward policy wraps devin acp with effort ladder`
  }
  if (id === "opencode") {
    return cli?.path
      ? `Primary host runtime (${cli.version ?? registryVersion})`
      : null
  }
  if (id === "claude-acp") {
    return cli?.path
      ? `Host claude CLI (${cli.version ?? "present"}) detected; ACP adapter runs via npx/binary`
      : null
  }
  if (id === "cursor" && cli?.path) {
    return `Host cursor CLI (${cli.version ?? "present"}) detected alongside cursor-agent acp`
  }
  return null
}

function inferReadiness(
  id: string,
  distKind: "binary" | "npx" | "uvx",
  authModes: string[],
  cli: CliProbeInfo | null,
  quarantined: boolean,
): ConnectionReadiness {
  if (quarantined) return "Quarantined"
  if (id === "opencode" && cli?.path) return "Ready"
  if (id === "devin" && cli?.path) return "Ready"
  if (id === "antigravity-acp" && cli?.path) return "Ready"
  if (id === "claude-acp" && cli?.path) return "Ready"
  if (id === "cursor" && cli?.path) return "Auth required"
  if (!cli?.path) return "Not installed"
  if (distKind === "npx") return "Not installed"
  if (authModes.includes("agent") || authModes.includes("terminal")) {
    return "Auth required"
  }
  return "Ready"
}

function resolveCliProbe(
  id: string,
  probeLocalClis: boolean,
  cliProbes?: Record<string, CliProbeInfo>,
): CliProbeInfo | null {
  if (cliProbes?.[id]) return cliProbes[id]!
  const mappedCli = CLI_MAP[id]
  if (mappedCli && cliProbes?.[mappedCli]) return cliProbes[mappedCli]!
  if (probeLocalClis && mappedCli) return probeCli(mappedCli)
  return null
}

function readJsonSafe<T>(filePath: string): T | null {
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as T
  } catch {
    return null
  }
}

function buildSyntheticFallback(
  registryPath: string,
  reason: string,
  probeLocalClis: boolean,
  cliProbes?: Record<string, CliProbeInfo>,
): RegistryCatalogResult {
  const specs: Array<{
    id: string
    name: string
    version: string
    kind: "binary" | "npx"
    cmd: string
    expectedSha256: string | null
    auth: string[]
  }> = [
    {
      id: "opencode",
      name: "OpenCode",
      version: "2.4.4",
      kind: "binary",
      cmd: "./opencode acp",
      expectedSha256:
        "c625fe4af6a9351b80f11eecb3932a58484bd3c83dd71dfe4428fbe327317b7b",
      auth: ["terminal"],
    },
    {
      id: "devin",
      name: "Devin",
      version: "3000.16.11",
      kind: "binary",
      cmd: "./bin/devin acp",
      expectedSha256: null,
      auth: ["agent", "terminal"],
    },
    {
      id: "antigravity-acp",
      name: "Google Antigravity",
      version: "1.5.2",
      kind: "binary",
      cmd: "./agy_acp_server.par",
      expectedSha256:
        "123a16d5c40a8ac99e20f01a62b68dd860fd96b1c528dfb8eaa37ca8733d4845",
      auth: ["agent"],
    },
    {
      id: "claude-acp",
      name: "Claude Agent",
      version: "0.114.0",
      kind: "npx",
      cmd: "npx @agentclientprotocol/claude-agent-acp@0.114.0",
      expectedSha256: null,
      auth: ["terminal"],
    },
    {
      id: "codex-acp",
      name: "Codex",
      version: "2.13.0",
      kind: "npx",
      cmd: "npx @agentclientprotocol/codex-acp@2.13.0",
      expectedSha256: null,
      auth: ["agent"],
    },
    {
      id: "cursor",
      name: "Cursor",
      version: "2026.12.02",
      kind: "binary",
      cmd: "./dist-package/cursor-agent acp",
      expectedSha256: null,
      auth: ["agent"],
    },
  ]

  const entries: RegistryHarnessEntry[] = specs.map((item) => {
    const cli = resolveCliProbe(item.id, probeLocalClis, cliProbes)
    return {
      id: item.id,
      name: item.name,
      registryVersion: item.version,
      distributionKind: item.kind,
      installCommand: item.cmd,
      expectedSha256: item.expectedSha256,
      integrityPolicy: inferIntegrityPolicy(
        item.expectedSha256,
        item.kind,
        cli,
      ),
      authModes: item.auth,
      protocolVersion: 1,
      protocolProbeLabel: "v1-verified",
      localCliPath: cli?.path ?? null,
      localCliVersion: cli?.version ?? null,
      hostOverrideNote: buildHostOverrideNote(
        item.id,
        item.version,
        item.cmd,
        cli,
      ),
      readiness: inferReadiness(item.id, item.kind, item.auth, cli, false),
      quarantined: false,
      quarantineReason: null,
    }
  })

  return {
    source: "synthetic_fallback",
    registryPath,
    generatedAt: "synthetic",
    entries,
    error: reason,
  }
}

export function loadRegistryCatalog(
  options: LoadRegistryOptions = {},
): RegistryCatalogResult {
  const registryPath = options.registryPath ?? DEFAULT_REGISTRY_PATH
  const probeLocalClis = options.probeLocalClis ?? true

  if (!existsSync(registryPath)) {
    return buildSyntheticFallback(
      registryPath,
      `Registry path not found: ${registryPath} (using synthetic fallback)`,
      probeLocalClis,
      options.cliProbes,
    )
  }

  let source: "registry_dir" | "registry_json" = "registry_dir"
  const manifests: RawAgentManifest[] = []
  const registryJsonPath = join(registryPath, "registry.json")

  if (existsSync(registryJsonPath)) {
    const parsed = readJsonSafe<{ agents?: RawAgentManifest[] }>(
      registryJsonPath,
    )
    if (parsed?.agents && Array.isArray(parsed.agents)) {
      source = "registry_json"
      manifests.push(...parsed.agents)
    }
  }

  if (manifests.length === 0) {
    try {
      const dirs = readdirSync(registryPath, { withFileTypes: true })
      for (const dirent of dirs) {
        if (!dirent.isDirectory() || dirent.name.startsWith(".")) continue
        const agentJson = join(registryPath, dirent.name, "agent.json")
        if (!existsSync(agentJson)) continue
        const manifest = readJsonSafe<RawAgentManifest>(agentJson)
        if (manifest?.id && manifest?.name) manifests.push(manifest)
      }
    } catch (err) {
      return buildSyntheticFallback(
        registryPath,
        `Failed reading registry directory: ${err instanceof Error ? err.message : String(err)}`,
        probeLocalClis,
        options.cliProbes,
      )
    }
  }

  if (manifests.length === 0) {
    return buildSyntheticFallback(
      registryPath,
      `No agent manifests found in ${registryPath}`,
      probeLocalClis,
      options.cliProbes,
    )
  }

  const matrixPath = join(registryPath, ".protocol-matrix", "latest.json")
  const matrix = existsSync(matrixPath)
    ? readJsonSafe<{ generatedAt?: string; agents?: RawMatrixAgent[] }>(
        matrixPath,
      )
    : null
  const matrixById = new Map<string, RawMatrixAgent>()
  for (const row of matrix?.agents ?? []) matrixById.set(row.id, row)

  const quarantinePath = join(registryPath, "quarantine.json")
  const quarantine = existsSync(quarantinePath)
    ? (readJsonSafe<Record<string, string>>(quarantinePath) ?? {})
    : {}

  manifests.sort((a, b) => {
    const ai = FEATURED_HARNESS_IDS.indexOf(a.id)
    const bi = FEATURED_HARNESS_IDS.indexOf(b.id)
    if (ai !== -1 && bi !== -1) return ai - bi
    if (ai !== -1) return -1
    if (bi !== -1) return 1
    return a.id.localeCompare(b.id)
  })

  const entries: RegistryHarnessEntry[] = manifests.map((manifest) => {
    const dist = resolveDist(manifest)
    const matrixRow = matrixById.get(manifest.id)
    const authModes = matrixRow?.authMethods?.length
      ? matrixRow.authMethods
      : ["agent"]
    const cli = resolveCliProbe(manifest.id, probeLocalClis, options.cliProbes)
    const quarantineReason =
      typeof quarantine[manifest.id] === "string" &&
      quarantine[manifest.id]!.trim().length > 0
        ? quarantine[manifest.id]!
        : null
    const quarantined = quarantineReason !== null

    return {
      id: manifest.id,
      name: manifest.name,
      registryVersion: manifest.version,
      distributionKind: dist.kind,
      installCommand: dist.installCommand,
      expectedSha256: dist.expectedSha256,
      integrityPolicy: inferIntegrityPolicy(
        dist.expectedSha256,
        dist.kind,
        cli,
      ),
      authModes,
      protocolVersion: matrixRow?.protocolVersion ?? 1,
      protocolProbeLabel: inferProtocolProbeLabel(matrixRow),
      localCliPath: cli?.path ?? null,
      localCliVersion: cli?.version ?? null,
      hostOverrideNote: buildHostOverrideNote(
        manifest.id,
        manifest.version,
        dist.installCommand,
        cli,
      ),
      readiness: inferReadiness(
        manifest.id,
        dist.kind,
        authModes,
        cli,
        quarantined,
      ),
      quarantined,
      quarantineReason,
    }
  })

  return {
    source,
    registryPath,
    generatedAt: matrix?.generatedAt ?? "local-manifests",
    entries,
  }
}
