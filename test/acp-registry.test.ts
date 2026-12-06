import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import ts from "typescript"
import {
  ANTIGRAVITY_SPELLINGS,
  buildStewardAuthStateKey,
  buildStewardBindingKey,
  buildStewardCatalogEvidenceKey,
  buildStewardDelegateModeKey,
  decodeStewardKvKey,
  decodeUtf16BeHex,
  DEVIN_SPELLINGS,
  encodeUtf16BeHex,
  formatStewardKvKey,
  HARNESS_AVAILABILITY_LABELS,
  isRegistryHarnessId,
  parseRegistryHarnessId,
  parseStewardKvRecord,
  PROTOCOL_V1_PROBE_NOTE,
  readFirstBoolean,
  readFirstSafeInt,
  readFirstString,
  readFirstText,
  STANDARD_SPELLINGS,
  tryParseRegistryHarnessId,
  type RegistryHarnessEntry,
  type ResolvedHarnessEntry,
  type WireDialect,
} from "../packages/acp-contract/index.ts"
import {
  ArtifactSha256MismatchError,
  clearCliProbeCache,
  DEFAULT_ACP_REGISTRY_DIR,
  loadRegistryCatalog,
  prepareHarnessLaunch,
  probeLocalCliOverride,
  QuarantinedHarnessError,
  resolveRegistryPayload,
  UnpinnedArtifactConsentError,
  verifyArchiveSha256FailClosed,
  verifyArtifactIntegrity,
  antigravityDialect,
  createDialectRouter,
  devinDialect,
  normalizeAcpFrame,
  resolveWireDialect,
  selectDialectIdForHarness,
  standardDialect,
} from "../src/observers/index.ts"

const REPO_ROOT = path.resolve(import.meta.dir, "..")

function collectExternalSpecifiers(dirPath: string): string[] {
  const external: string[] = []
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".ts")) continue
    const filePath = path.join(dirPath, entry.name)
    const content = readFileSync(filePath, "utf8")
    const sf = ts.createSourceFile(entry.name, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    const visit = (node: ts.Node) => {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        const spec = node.moduleSpecifier.text
        if (!spec.startsWith("./") && !spec.startsWith("../")) external.push(`${entry.name}:${spec}`)
      } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        const spec = node.moduleSpecifier.text
        if (!spec.startsWith("./") && !spec.startsWith("../")) external.push(`${entry.name}:${spec}`)
      } else if (ts.isCallExpression(node) && node.arguments.length >= 1 && ts.isStringLiteralLike(node.arguments[0])) {
        const isDynImport = node.expression.kind === ts.SyntaxKind.ImportKeyword
        const isReq = ts.isIdentifier(node.expression) && node.expression.text === "require"
        if (isDynImport || isReq) {
          const spec = node.arguments[0].text
          if (!spec.startsWith("./") && !spec.startsWith("../")) external.push(`${entry.name}:${spec}`)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  return external
}

describe("CTL2-01 Cycle 1: @hivemind/acp-contract zero-runtime-dep contract seam", () => {
  test("packages/acp-contract has zero external, node:*, or bun:* imports", () => {
    const contractDir = path.join(REPO_ROOT, "packages", "acp-contract")
    expect(collectExternalSpecifiers(contractDir)).toEqual([])
  })

  test("validates and brands RegistryHarnessId strictly against agent.schema.json pattern", () => {
    expect(isRegistryHarnessId("antigravity-acp")).toBe(true)
    expect(isRegistryHarnessId("devin")).toBe(true)
    expect(isRegistryHarnessId("claude-acp")).toBe(true)
    expect(isRegistryHarnessId("Devin")).toBe(false)
    expect(isRegistryHarnessId("123-bad")).toBe(false)
    expect(isRegistryHarnessId("devin/acp")).toBe(false)
    expect(isRegistryHarnessId(" devin ")).toBe(false)
    expect(isRegistryHarnessId("")).toBe(false)

    expect<string | null>(tryParseRegistryHarnessId("antigravity-acp")).toBe("antigravity-acp")
    expect(tryParseRegistryHarnessId("INVALID")).toBeNull()
    expect<string>(parseRegistryHarnessId("opencode")).toBe("opencode")
    expect(() => parseRegistryHarnessId("Bad_ID")).toThrow(/RegistryHarnessId/)
    expect(PROTOCOL_V1_PROBE_NOTE).toContain("PROTOCOL_VERSION = 1")
    expect(HARNESS_AVAILABILITY_LABELS).toEqual({
      ready: "Ready",
      auth_required: "Auth required",
      not_installed: "Not installed",
      quarantined: "Quarantined",
    })
  })

  test("exports declarative STANDARD, DEVIN, and ANTIGRAVITY spelling tables with lookup helpers", () => {
    expect(STANDARD_SPELLINGS.command).toEqual(["command"])
    expect(STANDARD_SPELLINGS.path).toContain("path")
    expect(STANDARD_SPELLINGS.oldString).toContain("oldString")
    expect(STANDARD_SPELLINGS.newString).toContain("newString")

    expect(DEVIN_SPELLINGS.command).toContain("cmd")
    expect(DEVIN_SPELLINGS.subagentTools).toContain("run_subagent")
    expect(DEVIN_SPELLINGS.subagentType).toContain("profile")
    expect(DEVIN_SPELLINGS.prompt).toContain("task")
    expect(DEVIN_SPELLINGS.subagentChildIdMetaKeys).toContain("cognition.ai/subagent_id")

    expect(ANTIGRAVITY_SPELLINGS.path).toContain("TargetFile")
    expect(ANTIGRAVITY_SPELLINGS.oldString).toContain("Target")
    expect(ANTIGRAVITY_SPELLINGS.newString).toContain("Replacement")
    expect(ANTIGRAVITY_SPELLINGS.replaceAll).toContain("AllowMultiple")
    expect(ANTIGRAVITY_SPELLINGS.subagentTools).toContain("invoke_subagent")
    expect(ANTIGRAVITY_SPELLINGS.editTools).toContain("edit_file")
    expect(ANTIGRAVITY_SPELLINGS.subagentChildId).toContain("conversationId")

    expect(readFirstString({ cmd: "bun test" }, DEVIN_SPELLINGS.command)).toBe("bun test")
    expect(readFirstText({ Target: "", oldString: "x" }, ANTIGRAVITY_SPELLINGS.oldString)).toBe("x")
    expect(readFirstText({ Target: "" }, ANTIGRAVITY_SPELLINGS.oldString)).toBe("")
    expect(readFirstBoolean({ AllowMultiple: true }, ANTIGRAVITY_SPELLINGS.replaceAll)).toBe(true)
    expect(readFirstSafeInt({ WaitMsBeforeAsync: 5000 }, ANTIGRAVITY_SPELLINGS.timeout, 1)).toBe(5000)
  })

  test("encodes, builds, and strictly parses Steward UTF-16BE kv records matching src/spine/source.ts", () => {
    const pluginId = "hivemind-steward"
    const hex = encodeUtf16BeHex(pluginId)
    expect(hex).toBe("0068006900760065006d0069006e0064002d0073007400650077006100720064")
    expect(decodeUtf16BeHex(hex)).toBe(pluginId)
    expect(decodeUtf16BeHex("zzzz")).toBeNull()

    const bindingKey = buildStewardBindingKey(pluginId, "ses_child_1", "bindings")
    expect(bindingKey).toBe(formatStewardKvKey(pluginId, "bindings/ses_child_1"))
    expect(decodeStewardKvKey(bindingKey)).toEqual({ pluginId, logicalKey: "bindings/ses_child_1" })

    const parsedBinding = parseStewardKvRecord(
      bindingKey,
      JSON.stringify({
        version: 1,
        harness: "devin",
        childSessionID: "ses_child_1",
        foreignSessionID: "devin_42",
        turn: 2,
        phase: "acknowledged",
        digest: "sha_abc",
        foreignAck: { turn: 2, stopReason: "end_turn" },
        consumedInputs: ["msg_1", "msg_2"],
        creationAdmission: "admitted",
        servingWitness: { servingModel: "devin-5", at: "2026-12-04T00:00:00Z" },
        foreignExecuted: true,
      }),
      100,
      200,
    )
    expect(parsedBinding).toEqual({
      rawKey: bindingKey,
      pluginId,
      timeCreated: 100,
      timeUpdated: 200,
      kind: "binding",
      scope: "bindings",
      sessionID: "ses_child_1",
      childSessionID: "ses_child_1",
      foreignSessionID: "devin_42",
      harness: "devin",
      turn: 2,
      phase: "acknowledged",
      digest: "sha_abc",
      foreignAck: { turn: 2, stopReason: "end_turn" },
      consumedInputs: ["msg_1", "msg_2"],
      creationAdmission: "admitted",
      servingWitness: { model: "devin-5", observedAt: "2026-12-04T00:00:00Z" },
      foreignExecuted: true,
    })

    // Rejects invalid turn/phase invariant (sent with turn 0)
    expect(
      parseStewardKvRecord(
        bindingKey,
        JSON.stringify({
          version: 1,
          childSessionID: "ses_child_1",
          foreignSessionID: "devin_42",
          turn: 0,
          phase: "sent",
          digest: "sha_abc",
          foreignAck: null,
        }),
      ),
    ).toBeNull()

    const delegateKey = buildStewardDelegateModeKey(pluginId, "child/ses_child_1")
    const parsedDelegate = parseStewardKvRecord(
      delegateKey,
      JSON.stringify({
        v: 1,
        kind: "child-session",
        callID: "call_1",
        childSessionID: "ses_child_1",
        parentSessionID: "ses_root_1",
        launchMode: "spawn",
        createdAt: 1000,
      }),
    )
    expect(parsedDelegate?.kind).toBe("delegate-mode")
    if (parsedDelegate?.kind === "delegate-mode") {
      expect(parsedDelegate.subkey).toBe("child/ses_child_1")
      expect(parsedDelegate.launchMode).toBe("spawn")
    }

    const catalogKey = buildStewardCatalogEvidenceKey(pluginId, "antigravity")
    const parsedCatalog = parseStewardKvRecord(
      catalogKey,
      JSON.stringify({
        v: 1,
        harness: "antigravity",
        authEpoch: 3,
        acpBinary: { path: "/Users/MAC/.local/bin/agy", version: "1.5.23", identity: { sha256: "abc123" } },
        models: ["gemini-4-neon"],
        currentModel: "gemini-4-neon",
        updates: [{}, {}],
      }),
    )
    expect(parsedCatalog?.kind).toBe("catalog-evidence")
    if (parsedCatalog?.kind === "catalog-evidence") {
      expect(parsedCatalog.acpBinary).toEqual({
        path: "/Users/MAC/.local/bin/agy",
        version: "1.5.23",
        sha256: "abc123",
      })
      expect(parsedCatalog.updateCount).toBe(2)
    }

    const authKey = buildStewardAuthStateKey(pluginId, "devin")
    const parsedAuth = parseStewardKvRecord(
      authKey,
      JSON.stringify({
        v: 1,
        harness: "devin",
        state: "signed-in",
        recordedAt: "2026-12-04T01:00:00Z",
        authEpoch: 4,
      }),
    )
    expect(parsedAuth).toEqual({
      rawKey: authKey,
      pluginId,
      timeCreated: null,
      timeUpdated: null,
      kind: "auth-state",
      harness: "devin",
      state: "signed-in",
      recordedAt: "2026-12-04T01:00:00Z",
      authEpoch: 4,
    })
  })
})

describe("CTL2-01 Cycle 2: Hybrid ACP Registry loader, quarantine.json overlay & v1-verified labeling", () => {
  test("merges quarantine.json onto registry.json (even when build_registry.py kept quarantined entries) and labels protocolVersion 1 strictly as v1-verified", () => {
    const tempDir = mkdtempSync(path.join(tmpdir(), "substrate-acp-reg-"))
    try {
      writeFileSync(
        path.join(tempDir, "registry.json"),
        JSON.stringify({
          version: "1.0.0",
          agents: [
            {
              id: "vtcode",
              name: "VT Code",
              version: "0.96.14",
              description: "Quarantined in quarantine.json but still present in CDN registry.json",
              distribution: {
                binary: {
                  "darwin-aarch64": {
                    archive: "https://example.invalid/vtcode.tar.gz",
                    cmd: "./vtcode",
                    args: ["acp"],
                  },
                },
              },
            },
            {
              id: "antigravity-acp",
              name: "Google Antigravity",
              version: "1.5.2",
              description: "Google AI coding agent",
              distribution: {
                binary: {
                  "darwin-aarch64": {
                    archive: "https://example.invalid/agy-1.5.2.zip",
                    cmd: "./agy_acp_server.par",
                    sha256: "123a16d5c40a8ac99e20f01a62b68dd860fd96b1c528dfb8eaa37ca8733d4845",
                  },
                },
              },
            },
            {
              id: "claude-acp",
              name: "Claude Agent",
              version: "0.114.0",
              description: "ACP wrapper for Claude",
              distribution: {
                npx: {
                  package: "@agentclientprotocol/claude-agent-acp@0.114.0",
                },
              },
            },
          ],
        }),
      )
      writeFileSync(
        path.join(tempDir, "quarantine.json"),
        JSON.stringify({ vtcode: "Missing windows builds" }),
      )
      mkdirSync(path.join(tempDir, ".protocol-matrix"), { recursive: true })
      writeFileSync(
        path.join(tempDir, ".protocol-matrix", "latest.json"),
        JSON.stringify({
          generatedAt: "2026-12-03T05:05:55+00:00",
          agents: [
            {
              id: "antigravity-acp",
              protocolVersion: 1,
              initialize: { status: "success" },
              authMethods: ["agent"],
            },
            {
              id: "claude-acp",
              protocolVersion: 1,
              initialize: { status: "success" },
              authMethods: ["terminal"],
            },
          ],
        }),
      )

      const agyId = parseRegistryHarnessId("antigravity-acp")
      const catalog = loadRegistryCatalog({
        registryDir: tempDir,
        platformTarget: "darwin-aarch64",
        probeLocalClis: false,
        profileOverrides: [
          {
            harnessId: agyId,
            executablePath: "/Users/MAC/.local/bin/agy",
            args: ["acp"],
            version: "1.5.23",
            cliName: "agy",
            source: "path",
          },
        ],
      })

      expect(catalog.source).toBe("registry.json")
      expect(catalog.entries.length).toBe(3)
      expect(catalog.quarantinedCount).toBe(1)
      expect(catalog.v1VerifiedCount).toBe(2)

      const vtcode = catalog.entries.find((e) => e.id === "vtcode")!
      expect(vtcode.isQuarantined).toBe(true)
      expect(vtcode.quarantine).toEqual({ harnessId: parseRegistryHarnessId("vtcode"), reason: "Missing windows builds" })
      expect(vtcode.availability).toBe("quarantined")
      expect(vtcode.protocolProbeLabel).toBe("unverified")

      const agy: RegistryHarnessEntry = catalog.entries.find((e) => e.id === "antigravity-acp")!
      const agyAsResolved: ResolvedHarnessEntry = agy
      expect(agyAsResolved.id).toBe(agyId)
      expect(agy.isQuarantined).toBe(false)
      expect(agy.registryVersion).toBe("1.5.2")
      expect(agy.expectedSha256).toBe("123a16d5c40a8ac99e20f01a62b68dd860fd96b1c528dfb8eaa37ca8733d4845")
      expect(agy.integrityVerdict).toBe("local-override")
      expect(agy.localOverride?.version).toBe("1.5.23")
      expect(agy.hostOverrideNote).toContain("1.5.23")
      expect(agy.hostOverrideNote).toContain("1.5.2")
      expect(agy.availability).toBe("ready")
      expect(agy.protocolProbeLabel).toBe("v1-verified")
      expect(agy.protocolProbeNote).not.toMatch(/v2-incapable|0 speak/i)

      const claude = catalog.entries.find((e) => e.id === "claude-acp")!
      expect(claude.channel).toBe("npx")
      expect(claude.expectedSha256).toBeNull()
      expect(claude.integrityVerdict).toBe("unpinned-upstream")
      expect(claude.availability).toBe("not_installed")
      expect(claude.protocolProbeLabel).toBe("v1-verified")
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  })

  test("fails loudly when registryDir does not exist instead of returning hardcoded static agents", () => {
    expect(() =>
      loadRegistryCatalog({
        registryDir: "/nonexistent/substrate-acp-registry-dir",
        probeLocalClis: false,
      }),
    ).toThrow(/registry directory not found/i)

    const emptyPayload = resolveRegistryPayload({ agents: [] }, { probeLocalClis: false })
    expect(emptyPayload.entries).toEqual([])
  })

  test("loads real local cached agentclientprotocol/registry@main when present and verifies structural & security invariants", () => {
    if (!existsSync(DEFAULT_ACP_REGISTRY_DIR)) return
    const hex64Re = /^[0-9a-f]{64}$/i
    const catalog = loadRegistryCatalog({
      registryDir: DEFAULT_ACP_REGISTRY_DIR,
      platformTarget: "darwin-aarch64",
      probeLocalClis: false,
      profileOverrides: [
        {
          harnessId: parseRegistryHarnessId("antigravity-acp"),
          executablePath: "/Users/MAC/.local/bin/agy",
          args: ["acp"],
          version: "1.5.23",
          cliName: "agy",
          source: "path",
        },
      ],
    })

    expect(["registry.json", "agent.json"]).toContain(catalog.source)
    expect(catalog.entries.length).toBeGreaterThanOrEqual(20)
    expect(catalog.quarantinedCount).toBeGreaterThanOrEqual(1)
    expect(catalog.v1VerifiedCount).toBeGreaterThanOrEqual(1)
    expect(catalog.entries.filter((e) => e.protocolProbeLabel === "v1-verified").length).toBe(catalog.v1VerifiedCount)
    expect(catalog.entries.filter((e) => e.isQuarantined).length).toBe(catalog.quarantinedCount)

    const pinnedEntries = catalog.entries.filter((e) => e.expectedSha256 !== null)
    for (const pinned of pinnedEntries) {
      expect(hex64Re.test(pinned.expectedSha256!)).toBe(true)
    }

    const agy = catalog.entries.find((e) => e.id === "antigravity-acp")
    if (agy) {
      expect(agy.integrityVerdict).toBe("local-override")
      expect(agy.availability).toBe("ready")
    }

    const quarantinedEntries = catalog.entries.filter((e) => e.isQuarantined)
    expect(quarantinedEntries.length).toBe(catalog.quarantinedCount)
    for (const quarantined of quarantinedEntries) {
      expect(quarantined.availability).toBe("quarantined")
      expect(() => prepareHarnessLaunch(quarantined, { allowUnpinnedArtifact: true })).toThrow(QuarantinedHarnessError)
    }

    for (const entry of catalog.entries) {
      expect(["v1-verified", "unverified"]).toContain(entry.protocolProbeLabel)
      expect(entry.protocolProbeLabel as string).not.toBe("v2-incapable")
      if (!entry.localOverride && entry.expectedSha256 === null) {
        expect(entry.integrityVerdict).toBe("unpinned-upstream")
      }
    }
  })
})

describe("CTL2-01 Cycle 3: 3-state ArtifactIntegrityVerdict, fail-closed SHA-256 & quarantine launch gate", () => {
  const validBytes = new TextEncoder().encode("pinned-binary-payload-v1.5.2")
  const validSha256 = createHash("sha256").update(validBytes).digest("hex")
  const tamperedBytes = new TextEncoder().encode("TAMPERED-binary-payload")

  const syntheticCatalog = resolveRegistryPayload(
    {
      agents: [
        {
          id: "antigravity-acp",
          name: "Google Antigravity",
          version: "1.5.2",
          description: "Pinned binary target",
          distribution: {
            binary: {
              "darwin-aarch64": {
                archive: "https://example.invalid/agy.zip",
                cmd: "./agy_acp_server.par",
                sha256: validSha256.toUpperCase(),
              },
            },
          },
        },
        {
          id: "devin",
          name: "Devin",
          version: "3000.16.11",
          description: "Unpinned binary target",
          distribution: {
            binary: {
              "darwin-aarch64": {
                archive: "https://example.invalid/devin.tar.gz",
                cmd: "./bin/devin",
                args: ["acp"],
              },
            },
          },
        },
        {
          id: "gemini",
          name: "Gemini CLI",
          version: "0.20.0",
          description: "Unpinned npx target",
          distribution: {
            npx: {
              package: "@google/gemini-cli@0.20.0",
              args: ["--experimental-acp"],
            },
          },
        },
        {
          id: "vtcode",
          name: "VT Code",
          version: "0.96.14",
          description: "Quarantined agent",
          distribution: {
            binary: {
              "darwin-aarch64": {
                archive: "https://example.invalid/vtcode.tar.gz",
                cmd: "./vtcode",
                args: ["acp"],
              },
            },
          },
        },
      ],
      quarantine: {
        vtcode: "Missing windows builds",
      },
      protocolMatrix: {
        agents: [
          { id: "antigravity-acp", protocolVersion: 1, initialize: { status: "success" } },
          { id: "devin", protocolVersion: 1, initialize: { status: "success" } },
          { id: "gemini", protocolVersion: 1, initialize: { status: "success" } },
        ],
      },
    },
    { platformTarget: "darwin-aarch64", probeLocalClis: false },
  )

  const agyEntry = syntheticCatalog.entries.find((e) => e.id === "antigravity-acp")!
  const devinEntry = syntheticCatalog.entries.find((e) => e.id === "devin")!
  const geminiEntry = syntheticCatalog.entries.find((e) => e.id === "gemini")!
  const vtcodeEntry = syntheticCatalog.entries.find((e) => e.id === "vtcode")!

  test("enforces fail-closed SHA-256 verification for pinned binaries (exact match vs tamper vs missing bytes)", () => {
    expect(verifyArchiveSha256FailClosed(agyEntry.id, validBytes, validSha256.toUpperCase())).toBe(validSha256)

    const ok = verifyArtifactIntegrity(agyEntry, { archiveBytes: validBytes })
    expect(ok).toEqual({
      harnessId: agyEntry.id,
      verdict: "sha256-verified",
      actualSha256: validSha256,
      expectedSha256: validSha256,
    })

    const launch = prepareHarnessLaunch(agyEntry, { archiveBytes: validBytes })
    expect(launch.integrity.verdict).toBe("sha256-verified")
    expect(launch.command).toBe("./agy_acp_server.par")
    expect(launch.protocolProbeLabel).toBe("v1-verified")

    expect(() => verifyArtifactIntegrity(agyEntry, { archiveBytes: tamperedBytes })).toThrow(ArtifactSha256MismatchError)
    expect(() => prepareHarnessLaunch(agyEntry, { archiveBytes: tamperedBytes })).toThrow(ArtifactSha256MismatchError)
    expect(() => verifyArtifactIntegrity(agyEntry)).toThrow(ArtifactSha256MismatchError)
  })

  test("prioritizes local-override over pinned registry archive (zero download) while keeping tampered explicit archiveBytes fail-closed", () => {
    const withOverrideCatalog = resolveRegistryPayload(
      {
        agents: [
          {
            id: "antigravity-acp",
            name: "Google Antigravity",
            version: "1.5.2",
            description: "Pinned binary target",
            distribution: {
              binary: {
                "darwin-aarch64": {
                  archive: "https://example.invalid/agy.zip",
                  cmd: "./agy_acp_server.par",
                  sha256: validSha256,
                },
              },
            },
          },
        ],
      },
      {
        platformTarget: "darwin-aarch64",
        probeLocalClis: false,
        profileOverrides: [
          {
            harnessId: parseRegistryHarnessId("antigravity-acp"),
            executablePath: "/Users/MAC/.local/bin/agy",
            args: ["acp"],
            version: "1.5.23",
            cliName: "agy",
            source: "path",
          },
        ],
      },
    )
    const agyWithHost = withOverrideCatalog.entries[0]!
    const launch = prepareHarnessLaunch(agyWithHost)
    expect(launch.integrity.verdict).toBe("local-override")
    expect(launch.integrity.localOverridePath).toBe("/Users/MAC/.local/bin/agy")
    expect(launch.command).toBe("/Users/MAC/.local/bin/agy")
    expect(launch.args).toEqual(["acp"])

    // If caller explicitly passes tampered downloaded archiveBytes without an explicit call-site override, stay fail-closed.
    expect(() => verifyArtifactIntegrity(agyWithHost, { archiveBytes: tamperedBytes })).toThrow(
      ArtifactSha256MismatchError,
    )
    // Explicit call-site localOverridePath on unpinned binary uses local-override with zero download.
    const devinLocal = prepareHarnessLaunch(devinEntry, { localOverridePath: "/usr/local/bin/devin" })
    expect(devinLocal.integrity.verdict).toBe("local-override")
    expect(devinLocal.command).toBe("/usr/local/bin/devin")
    expect(devinLocal.args).toEqual(["acp"])
  })

  test("SPEC-1: strips npx/uvx package-runner prefix tokens when localOverridePath overrides without explicit args", () => {
    const pkgCatalog = resolveRegistryPayload(
      {
        agents: [
          {
            id: "claude-acp",
            name: "Claude Agent",
            version: "0.114.0",
            description: "NPX without trailing args",
            distribution: {
              npx: { package: "@agentclientprotocol/claude-agent-acp@0.114.0" },
            },
          },
          {
            id: "uvx-agent",
            name: "UVX Agent",
            version: "1.0.0",
            description: "UVX with trailing args",
            distribution: {
              uvx: { package: "uvx-acp-agent==1.0.0", args: ["--acp"] },
            },
          },
        ],
      },
      { platformTarget: "darwin-aarch64", probeLocalClis: false },
    )
    const npxEntry = pkgCatalog.entries.find((e) => e.id === "claude-acp")!
    const uvxEntry = pkgCatalog.entries.find((e) => e.id === "uvx-agent")!

    const claudeLocal = prepareHarnessLaunch(npxEntry, { localOverridePath: "/usr/local/bin/claude-acp" })
    expect(claudeLocal.integrity.verdict).toBe("local-override")
    expect(claudeLocal.command).toBe("/usr/local/bin/claude-acp")
    expect(claudeLocal.args).toEqual([])

    const geminiLocal = prepareHarnessLaunch(geminiEntry, { localOverridePath: "/usr/local/bin/gemini" })
    expect(geminiLocal.integrity.verdict).toBe("local-override")
    expect(geminiLocal.command).toBe("/usr/local/bin/gemini")
    expect(geminiLocal.args).toEqual(["--experimental-acp"])

    const uvxLocal = prepareHarnessLaunch(uvxEntry, { localOverridePath: "/usr/local/bin/uvx-agent" })
    expect(uvxLocal.integrity.verdict).toBe("local-override")
    expect(uvxLocal.command).toBe("/usr/local/bin/uvx-agent")
    expect(uvxLocal.args).toEqual(["--acp"])

    const explicitArgsLocal = prepareHarnessLaunch(npxEntry, {
      localOverride: {
        harnessId: npxEntry.id,
        executablePath: "/usr/local/bin/claude-acp",
        args: ["--stdio"],
      },
    })
    expect(explicitArgsLocal.args).toEqual(["--stdio"])

    const entryProfileNoArgs = {
      ...npxEntry,
      localOverride: { harnessId: npxEntry.id, executablePath: "/usr/local/bin/claude-acp" },
    }
    const profileLocal = prepareHarnessLaunch(entryProfileNoArgs)
    expect(profileLocal.command).toBe("/usr/local/bin/claude-acp")
    expect(profileLocal.args).toEqual([])
  })

  test("STD-1/SPEC-2: blank whitespace executablePath never yields local-override or bypasses SHA-256 / unpinned consent", () => {
    const blankOverrideCatalog = resolveRegistryPayload(
      {
        agents: [
          {
            id: "antigravity-acp",
            name: "Google Antigravity",
            version: "1.5.2",
            description: "Pinned binary target",
            distribution: {
              binary: {
                "darwin-aarch64": {
                  archive: "https://example.invalid/agy.zip",
                  cmd: "./agy_acp_server.par",
                  sha256: validSha256,
                },
              },
            },
          },
          {
            id: "devin",
            name: "Devin",
            version: "3000.16.11",
            description: "Unpinned binary target",
            distribution: {
              binary: {
                "darwin-aarch64": {
                  archive: "https://example.invalid/devin.tar.gz",
                  cmd: "./bin/devin",
                  args: ["acp"],
                },
              },
            },
          },
        ],
      },
      {
        platformTarget: "darwin-aarch64",
        probeLocalClis: true,
        profileOverrides: [
          { harnessId: parseRegistryHarnessId("antigravity-acp"), executablePath: "   " },
        ],
        probeCli: (id) => (id === "devin" ? { harnessId: id, executablePath: " \t\n " } : null),
      },
    )

    const pinnedEntry = blankOverrideCatalog.entries.find((e) => e.id === "antigravity-acp")!
    expect(pinnedEntry.localOverride).toBeNull()
    expect(pinnedEntry.integrityVerdict).toBe("sha256-verified")
    expect(pinnedEntry.availability).toBe("not_installed")
    expect(() => prepareHarnessLaunch(pinnedEntry)).toThrow(ArtifactSha256MismatchError)

    const unpinnedEntry = blankOverrideCatalog.entries.find((e) => e.id === "devin")!
    expect(unpinnedEntry.localOverride).toBeNull()
    expect(unpinnedEntry.integrityVerdict).toBe("unpinned-upstream")
    expect(unpinnedEntry.availability).toBe("not_installed")
    expect(() => prepareHarnessLaunch(unpinnedEntry)).toThrow(UnpinnedArtifactConsentError)

    // Direct entry mutation / construction with blank executablePath also fails closed in verifyArtifactIntegrity
    const forgedPinned = {
      ...agyEntry,
      localOverride: { harnessId: agyEntry.id, executablePath: "   " },
    }
    expect(() => verifyArtifactIntegrity(forgedPinned)).toThrow(ArtifactSha256MismatchError)
    expect(() => prepareHarnessLaunch(forgedPinned)).toThrow(ArtifactSha256MismatchError)

    const forgedUnpinned = {
      ...devinEntry,
      localOverride: { harnessId: devinEntry.id, executablePath: "   " },
    }
    expect(() => verifyArtifactIntegrity(forgedUnpinned)).toThrow(UnpinnedArtifactConsentError)
    expect(() => prepareHarnessLaunch(forgedUnpinned)).toThrow(UnpinnedArtifactConsentError)
  })

  test("SPEC-3: malformed sha256 pin is never stamped sha256-verified at catalog resolution and stays fail-closed at launch", () => {
    const malformedCatalog = resolveRegistryPayload(
      {
        agents: [
          {
            id: "antigravity-acp",
            name: "Google Antigravity",
            version: "1.5.2",
            description: "Malformed sha256 binary",
            distribution: {
              binary: {
                "darwin-aarch64": {
                  archive: "https://example.invalid/agy.zip",
                  cmd: "./agy_acp_server.par",
                  sha256: "not-a-valid-64-hex-sha",
                },
              },
            },
          },
        ],
      },
      { platformTarget: "darwin-aarch64", probeLocalClis: false },
    )
    const badEntry = malformedCatalog.entries[0]!
    expect(badEntry.integrityVerdict).not.toBe("sha256-verified")
    expect(badEntry.integrityVerdict).toBe("unpinned-upstream")
    expect(() => verifyArtifactIntegrity(badEntry, { archiveBytes: validBytes })).toThrow(ArtifactSha256MismatchError)
    expect(() => prepareHarnessLaunch(badEntry, { allowUnpinnedArtifact: true })).toThrow(ArtifactSha256MismatchError)
  })

  test("rejects unpinned upstream artifacts without consent and stamps unpinned-upstream honestly when opted in", () => {
    expect(() => prepareHarnessLaunch(devinEntry)).toThrow(UnpinnedArtifactConsentError)
    expect(() => prepareHarnessLaunch(geminiEntry)).toThrow(UnpinnedArtifactConsentError)

    const devinOptIn = prepareHarnessLaunch(devinEntry, { allowUnpinnedArtifact: true })
    expect(devinOptIn.integrity.verdict).toBe("unpinned-upstream")
    expect(devinOptIn.integrity.actualSha256).toBeUndefined()
    expect(devinOptIn.command).toBe("./bin/devin")

    const geminiOptIn = prepareHarnessLaunch(geminiEntry, { allowUnpinnedArtifact: true })
    expect(geminiOptIn.integrity.verdict).toBe("unpinned-upstream")
    expect(geminiOptIn.command).toBe("npx")
    expect(geminiOptIn.args).toEqual(["-y", "@google/gemini-cli@0.20.0", "--experimental-acp"])
  })

  test("refuses quarantined harnesses (vtcode, deepagents) unless allowQuarantined: true is explicitly set", () => {
    expect(() => prepareHarnessLaunch(vtcodeEntry, { allowUnpinnedArtifact: true })).toThrow(QuarantinedHarnessError)
    expect(() => prepareHarnessLaunch(vtcodeEntry, { localOverridePath: "/usr/local/bin/vtcode" })).toThrow(
      QuarantinedHarnessError,
    )
    // Even with allowQuarantined: true, unpinned artifact consent still applies!
    expect(() => prepareHarnessLaunch(vtcodeEntry, { allowQuarantined: true })).toThrow(UnpinnedArtifactConsentError)

    const allowed = prepareHarnessLaunch(vtcodeEntry, {
      allowQuarantined: true,
      allowUnpinnedArtifact: true,
    })
    expect(allowed.quarantineBypassed).toBe(true)
    expect(allowed.integrity.verdict).toBe("unpinned-upstream")

    // Verify against real live registry@main quarantined agents when local cache is present
    if (!existsSync(DEFAULT_ACP_REGISTRY_DIR)) return
    const liveCatalog = loadRegistryCatalog({
      registryDir: DEFAULT_ACP_REGISTRY_DIR,
      platformTarget: "darwin-aarch64",
      probeLocalClis: false,
    })
    const liveQuarantined = liveCatalog.entries.filter((e) => e.isQuarantined)
    expect(liveQuarantined.length).toBeGreaterThanOrEqual(1)
    for (const entry of liveQuarantined) {
      expect(() => prepareHarnessLaunch(entry, { allowUnpinnedArtifact: true })).toThrow(QuarantinedHarnessError)
    }
  })
})

describe("CTL2-01 Cycle 4: Dialect router security invariant & vendor dialect isolation", () => {
  const opencodeId = parseRegistryHarnessId("opencode")
  const claudeId = parseRegistryHarnessId("claude-acp")
  const devinId = parseRegistryHarnessId("devin")
  const agyId = parseRegistryHarnessId("antigravity-acp")
  const agyShortId = parseRegistryHarnessId("antigravity")

  test("keys security and dialect selection strictly off client-resolved RegistryHarnessId, ignoring spoofed wire initialize.info", () => {
    expect(selectDialectIdForHarness(claudeId, { name: "devin", title: "Devin", version: "3000.16.11" })).toBe(
      "standard",
    )
    expect(selectDialectIdForHarness(opencodeId, { name: "antigravity-acp", title: "Google Antigravity" })).toBe(
      "standard",
    )
    expect(selectDialectIdForHarness(devinId, { name: "antigravity-acp", title: "Antigravity" })).toBe("devin")
    expect(selectDialectIdForHarness(agyId, { name: "devin", title: "Devin" })).toBe("antigravity")
    expect(selectDialectIdForHarness(agyShortId, { name: "opencode" })).toBe("antigravity")

    expect(resolveWireDialect(claudeId, { name: "devin" })).toBe(standardDialect)
    expect(resolveWireDialect(devinId, { name: "claude-acp" })).toBe(devinDialect)
    expect(resolveWireDialect(agyId, { name: "devin" })).toBe(antigravityDialect)

    // Spoofed wireAgentInfo on a claude-acp frame carrying Devin run_subagent MUST NOT trigger Devin vendor rules!
    const spoofedEvents = normalizeAcpFrame(
      {
        frameKind: "session_update",
        sessionId: "ses_spoof_1",
        protocolVersion: "v2",
        wireAgentInfo: { name: "devin", title: "Devin" },
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "tc_spoof",
          title: "run_subagent",
          kind: "other",
          status: "in_progress",
          rawInput: { profile: "reviewer", title: "Spoofed", task: "Should stay opaque" },
          _meta: { "cognition.ai/subagent_id": "sub_spoof_1" },
        },
      },
      { clientResolvedHarnessId: claudeId },
    )
    expect(spoofedEvents.length).toBe(1)
    expect(spoofedEvents[0]!.kind).toBe("tool_call")
    expect(spoofedEvents[0]!.dialectId).toBe("standard")
    expect(spoofedEvents[0]!.usedVendorRules).toBe(false)

    // prepareHarnessLaunch also ignores spoofed wireAgentInfo when choosing dialect
    const catalog = resolveRegistryPayload(
      {
        agents: [
          {
            id: "devin",
            name: "Devin",
            version: "3000.16.11",
            description: "Devin",
            distribution: {
              binary: {
                "darwin-aarch64": {
                  archive: "https://example.invalid/devin.tar.gz",
                  cmd: "./bin/devin",
                  args: ["acp"],
                },
              },
            },
          },
          {
            id: "claude-acp",
            name: "Claude Agent",
            version: "0.114.0",
            description: "Claude",
            distribution: { npx: { package: "@agentclientprotocol/claude-agent-acp@0.114.0" } },
          },
        ],
      },
      { platformTarget: "darwin-aarch64", probeLocalClis: false },
    )
    const devinLaunch = prepareHarnessLaunch(catalog.entries.find((e) => e.id === "devin")!, {
      allowUnpinnedArtifact: true,
      wireAgentInfo: { name: "antigravity-acp" },
    })
    const claudeLaunch = prepareHarnessLaunch(catalog.entries.find((e) => e.id === "claude-acp")!, {
      allowUnpinnedArtifact: true,
      wireAgentInfo: { name: "devin" },
    })
    expect(devinLaunch.dialectId).toBe("devin")
    expect(claudeLaunch.dialectId).toBe("standard")
  })

  test("normalizes standard ACP v1/v2 frames across canonical event kinds with 0 vendor rules", () => {
    const router = createDialectRouter()

    const startEvents = router.normalizeFrame(
      {
        frameKind: "session_start",
        sessionId: "ses_std_1",
        protocolVersion: "v2",
        cwd: "/repo",
        model: "claude-sonnet",
      },
      { clientResolvedHarnessId: opencodeId },
    )
    expect(startEvents).toMatchObject([
      {
        kind: "session_start",
        sessionId: "ses_std_1",
        harnessId: opencodeId,
        protocolVersion: "v2",
        dialectId: "standard",
        usedVendorRules: false,
        cwd: "/repo",
        model: "claude-sonnet",
      },
    ])

    const promptEvents = router.normalizeFrame(
      {
        frameKind: "session_update",
        sessionId: "ses_std_1",
        protocolVersion: "v1",
        update: {
          sessionUpdate: "agent_thought_chunk",
          content: { type: "text", text: "Checking invariants" },
        },
      },
      { clientResolvedHarnessId: opencodeId },
    )
    expect(promptEvents).toMatchObject([
      {
        kind: "prompt_turn",
        role: "assistant",
        thought: true,
        text: "Checking invariants",
        dialectId: "standard",
        usedVendorRules: false,
      },
    ])

    const diffEvents = router.normalizeFrame(
      {
        frameKind: "session_update",
        sessionId: "ses_std_1",
        protocolVersion: "v1",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "tc_diff_1",
          title: "edit src/auth.ts",
          kind: "edit",
          status: "completed",
          content: [{ type: "diff", path: "src/auth.ts", oldText: "return false", newText: "return true" }],
        },
      },
      { clientResolvedHarnessId: devinId, attachVendorDialect: false },
    )
    expect(diffEvents).toMatchObject([
      {
        kind: "file_edit",
        toolCallId: "tc_diff_1",
        filePath: "src/auth.ts",
        oldText: "return false",
        newText: "return true",
        attributionSource: "standard_diff",
        dialectId: "standard",
        usedVendorRules: false,
      },
    ])

    const toolResultEvents = router.normalizeFrame(
      {
        frameKind: "session_update",
        sessionId: "ses_std_1",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "tc_sh_1",
          title: "run tests",
          status: "completed",
          rawOutput: { output: "12 pass", exitCode: 0 },
        },
      },
      { clientResolvedHarnessId: opencodeId },
    )
    expect(toolResultEvents).toMatchObject([
      {
        kind: "tool_result",
        toolCallId: "tc_sh_1",
        status: "completed",
        output: "12 pass",
        exitCode: 0,
        dialectId: "standard",
        usedVendorRules: false,
      },
    ])

    const permEvents = router.normalizeFrame(
      {
        frameKind: "permission_request",
        sessionId: "ses_std_1",
        requestId: "perm_1",
        toolCallId: "tc_sh_1",
        title: "Allow bun test",
        options: [{ optionId: "allow_once", name: "Allow once", kind: "allow_once" }],
      },
      { clientResolvedHarnessId: opencodeId },
    )
    expect(permEvents).toMatchObject([
      {
        kind: "permission_request",
        requestId: "perm_1",
        dialectId: "standard",
        usedVendorRules: false,
      },
    ])

    const completeEvents = router.normalizeFrame(
      {
        frameKind: "turn_complete",
        sessionId: "ses_std_1",
        stopReason: "end_turn",
        usage: { inputTokens: 1200, outputTokens: 300 },
      },
      { clientResolvedHarnessId: opencodeId },
    )
    expect(completeEvents).toMatchObject([
      {
        kind: "turn_complete",
        stopReason: "end_turn",
        inputTokens: 1200,
        outputTokens: 300,
        dialectId: "standard",
        usedVendorRules: false,
      },
    ])

    const errEvents = router.normalizeFrame(
      {
        frameKind: "error",
        sessionId: "ses_std_1",
        code: -32000,
        message: "Authentication required",
      },
      { clientResolvedHarnessId: opencodeId },
    )
    expect(errEvents).toMatchObject([
      {
        kind: "error",
        code: -32000,
        failureClass: "auth",
        dialectId: "standard",
        usedVendorRules: false,
      },
    ])
  })

  test("isolates Devin run_subagent, exec cmd, and errorKind strictly inside devinDialect", () => {
    const devinSubagentFrame = {
      frameKind: "session_update" as const,
      sessionId: "ses_devin_1",
      protocolVersion: "v1" as const,
      update: {
        sessionUpdate: "tool_call" as const,
        toolCallId: "tc_devin_sub",
        title: "run_subagent",
        kind: "other",
        status: "in_progress",
        rawInput: {
          profile: "reviewer",
          title: "Audit auth diff",
          task: "Check auth invariants",
          is_background: false,
        },
        _meta: { "cognition.ai/subagent_id": "sub_devin_99" },
      },
    }

    const withoutDialect = normalizeAcpFrame(devinSubagentFrame, {
      clientResolvedHarnessId: devinId,
      attachVendorDialect: false,
    })
    expect(withoutDialect[0]!.kind).toBe("tool_call")
    expect(withoutDialect[0]!.usedVendorRules).toBe(false)

    const withDialect = normalizeAcpFrame(devinSubagentFrame, {
      clientResolvedHarnessId: devinId,
      attachVendorDialect: true,
    })
    expect(withDialect).toMatchObject([
      {
        kind: "subagent_spawn",
        toolCallId: "tc_devin_sub",
        childSessionId: "sub_devin_99",
        subagentType: "reviewer",
        title: "Audit auth diff",
        prompt: "Check auth invariants",
        background: false,
        dialectId: "devin",
        usedVendorRules: true,
      },
    ])

    const devinExec = normalizeAcpFrame(
      {
        frameKind: "session_update",
        sessionId: "ses_devin_1",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "tc_devin_exec",
          title: "exec",
          rawInput: { cmd: "bun test", cwd: "/repo" },
        },
      },
      { clientResolvedHarnessId: devinId },
    )
    expect(devinExec).toMatchObject([
      {
        kind: "tool_call",
        toolRole: "shell",
        command: "bun test",
        workdir: "/repo",
        dialectId: "devin",
        usedVendorRules: true,
      },
    ])

    const devinQuotaErr = normalizeAcpFrame(
      {
        frameKind: "error",
        sessionId: "ses_devin_1",
        code: -32011,
        message: "Daily quota reached",
        data: { "cognition.ai/errorKind": "resource_exhausted", "cognition.ai/retryable": false },
      },
      { clientResolvedHarnessId: devinId },
    )
    expect(devinQuotaErr).toMatchObject([
      {
        kind: "error",
        failureClass: "quota",
        retryable: false,
        rawKind: "resource_exhausted",
        dialectId: "devin",
        usedVendorRules: true,
      },
    ])
  })

  test("isolates Antigravity edit_file (TargetFile/Target/Replacement), invoke_subagent, and PascalCase operands inside antigravityDialect", () => {
    const agyEditFrame = {
      frameKind: "session_update" as const,
      sessionId: "ses_agy_1",
      protocolVersion: "v1" as const,
      update: {
        sessionUpdate: "tool_call_update" as const,
        toolCallId: "tc_agy_edit",
        title: "edit_file",
        kind: "edit",
        status: "completed",
        rawInput: {
          TargetFile: "src/policy.ts",
          Target: "allowAll = true",
          Replacement: "allowAll = false",
          AllowMultiple: true,
        },
      },
    }

    const withoutDialect = normalizeAcpFrame(agyEditFrame, {
      clientResolvedHarnessId: agyId,
      attachVendorDialect: false,
    })
    expect(withoutDialect[0]!.kind).toBe("tool_call")
    expect(withoutDialect[0]!.usedVendorRules).toBe(false)

    const withDialect = normalizeAcpFrame(agyEditFrame, {
      clientResolvedHarnessId: agyId,
      attachVendorDialect: true,
    })
    expect(withDialect).toMatchObject([
      {
        kind: "file_edit",
        toolCallId: "tc_agy_edit",
        filePath: "src/policy.ts",
        oldText: "allowAll = true",
        newText: "allowAll = false",
        replaceAll: true,
        attributionSource: "antigravity_target_replacement",
        dialectId: "antigravity",
        usedVendorRules: true,
      },
    ])

    const agySubagent = normalizeAcpFrame(
      {
        frameKind: "session_update",
        sessionId: "ses_agy_1",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "tc_agy_sub",
          title: "invoke_subagent",
          status: "in_progress",
          rawInput: {
            TypeName: "reviewer",
            Role: "Security Reviewer",
            Prompt: "Audit registry integrity",
            Model: "inherit",
            conversationId: "conv_agy_77",
          },
        },
      },
      { clientResolvedHarnessId: agyId },
    )
    expect(agySubagent).toMatchObject([
      {
        kind: "subagent_spawn",
        toolCallId: "tc_agy_sub",
        childSessionId: "conv_agy_77",
        subagentType: "reviewer",
        title: "Security Reviewer",
        prompt: "Audit registry integrity",
        model: "inherit",
        dialectId: "antigravity",
        usedVendorRules: true,
      },
    ])

    const agyRunCmd = normalizeAcpFrame(
      {
        frameKind: "session_update",
        sessionId: "ses_agy_1",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "tc_agy_cmd",
          title: "run_command",
          rawInput: {
            CommandLine: "bun run typecheck",
            WorkingDirectory: "/repo",
          },
        },
      },
      { clientResolvedHarnessId: agyId },
    )
    expect(agyRunCmd).toMatchObject([
      {
        kind: "tool_call",
        toolRole: "shell",
        command: "bun run typecheck",
        workdir: "/repo",
        dialectId: "antigravity",
        usedVendorRules: true,
      },
    ])

    const agyCmdResult = normalizeAcpFrame(
      {
        frameKind: "session_update",
        sessionId: "ses_agy_1",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "tc_agy_cmd",
          title: "run_command",
          status: "completed",
          rawOutput: { CombinedOutput: "0 errors", ExitCode: 0 },
        },
      },
      { clientResolvedHarnessId: agyId },
    )
    expect(agyCmdResult).toMatchObject([
      {
        kind: "tool_result",
        toolCallId: "tc_agy_cmd",
        status: "completed",
        output: "0 errors",
        exitCode: 0,
        dialectId: "antigravity",
        usedVendorRules: true,
      },
    ])

    // SPEC-5: ExitCode without output text still normalizes through antigravityDialect with exitCode preserved
    const agyExitOnlyResult = normalizeAcpFrame(
      {
        frameKind: "session_update",
        sessionId: "ses_agy_1",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "tc_agy_exit_only",
          title: "run_command",
          status: "failed",
          rawOutput: { ExitCode: 1 },
        },
      },
      { clientResolvedHarnessId: agyId },
    )
    expect(agyExitOnlyResult).toMatchObject([
      {
        kind: "tool_result",
        toolCallId: "tc_agy_exit_only",
        status: "failed",
        exitCode: 1,
        dialectId: "antigravity",
        usedVendorRules: true,
      },
    ])
    expect(agyExitOnlyResult[0]!.kind === "tool_result" ? agyExitOnlyResult[0]!.output : "unexpected").toBeUndefined()
  })

  test("enforces fail-closed malformed sha256, non-object quarantine.json, auth_required status, and zero @opencode/* runtime imports in src/observers", () => {
    expect(() =>
      verifyArchiveSha256FailClosed(
        parseRegistryHarnessId("antigravity-acp"),
        new TextEncoder().encode("abc"),
        "not-a-valid-64-hex-sha",
      ),
    ).toThrow(ArtifactSha256MismatchError)

    expect(() =>
      resolveRegistryPayload({
        agents: [],
        quarantine: ["bad-array"] as unknown as Record<string, unknown>,
      }),
    ).toThrow(/Invalid quarantine\.json/)

    const probedIds: string[] = []
    const authCatalog = resolveRegistryPayload(
      {
        agents: [
          {
            id: "cursor",
            name: "Cursor",
            version: "2026.12.02",
            description: "Cursor",
            distribution: {
              binary: {
                "darwin-aarch64": {
                  archive: "https://example.invalid/cursor.tar.gz",
                  cmd: "./dist-package/cursor-agent",
                  args: ["acp"],
                },
              },
            },
          },
        ],
      },
      {
        platformTarget: "darwin-aarch64",
        probeLocalClis: true,
        probeCli: (id) => {
          probedIds.push(id)
          return id === "cursor"
            ? {
                harnessId: id,
                executablePath: "/usr/local/bin/cursor-agent",
                args: ["acp"],
                authenticated: false,
                source: "path",
              }
            : null
        },
      },
    )
    expect(probedIds).toEqual(["cursor"])
    expect(authCatalog.entries[0]!.availability).toBe("auth_required")
    expect(authCatalog.entries[0]!.integrityVerdict).toBe("local-override")
    expect(authCatalog.entries[0]!.localOverride?.executablePath).toBe("/usr/local/bin/cursor-agent")
    expect(() => prepareHarnessLaunch(authCatalog.entries[0]!, { ignoreLocalOverride: true })).toThrow(
      UnpinnedArtifactConsentError,
    )

    // STD-5: customDialects override works in both createDialectRouter and prepareHarnessLaunch
    const customStandardDialect: WireDialect = {
      id: "standard",
      displayName: "Custom Standard Override",
      spellings: STANDARD_SPELLINGS,
      normalizeToolUpdate(frame, update, ctx) {
        return [
          {
            kind: "tool_call",
            sessionId: frame.sessionId,
            harnessId: ctx.harnessId,
            protocolVersion: ctx.protocolVersion,
            dialectId: "standard",
            usedVendorRules: true,
            toolCallId: update.toolCallId,
            toolName: `custom:${update.title}`,
            title: update.title,
            summary: `Custom override for ${update.title}`,
          },
        ]
      },
    }
    const customRouter = createDialectRouter([customStandardDialect])
    expect(customRouter.resolveDialect(opencodeId)).toBe(customStandardDialect)
    const customNormalized = customRouter.normalizeFrame(
      {
        frameKind: "session_update",
        sessionId: "ses_custom_1",
        update: { sessionUpdate: "tool_call", toolCallId: "tc_c1", title: "ping" },
      },
      { clientResolvedHarnessId: opencodeId },
    )
    expect(customNormalized).toMatchObject([
      { kind: "tool_call", toolName: "custom:ping", summary: "Custom override for ping", usedVendorRules: true },
    ])

    const customLaunch = prepareHarnessLaunch(authCatalog.entries[0]!, {
      customDialects: [customStandardDialect],
    })
    expect(customLaunch.dialect).toBe(customStandardDialect)
    expect(customLaunch.dialectId).toBe("standard")

    // STD-4: clearCliProbeCache and refreshCliProbe bypass and invalidate cliProbeCache
    const tempBinDir = mkdtempSync(path.join(tmpdir(), "substrate-cli-probe-"))
    const cliName = `substrate-probe-stub-${Date.now()}`
    const binPath = path.join(tempBinDir, cliName)
    const prevPath = process.env.PATH ?? ""
    try {
      process.env.PATH = `${tempBinDir}${path.delimiter}${prevPath}`
      clearCliProbeCache(cliName)
      expect(probeLocalCliOverride(opencodeId, cliName, ["acp"])).toBeNull()

      writeFileSync(binPath, "#!/bin/sh\necho '9.8.7'\n")
      chmodSync(binPath, 0o755)

      // Cached miss remains cached until refreshed or cleared
      expect(probeLocalCliOverride(opencodeId, cliName, ["acp"])).toBeNull()

      const refreshed = probeLocalCliOverride(opencodeId, cliName, ["acp"], true)
      expect(refreshed).toEqual({
        harnessId: opencodeId,
        executablePath: binPath,
        args: ["acp"],
        version: "9.8.7",
        cliName,
        source: "path",
      })

      rmSync(binPath, { force: true })
      // Cached hit remains until clearCliProbeCache clears it
      expect(probeLocalCliOverride(opencodeId, cliName, ["acp"])?.executablePath).toBe(binPath)
      clearCliProbeCache(cliName)
      expect(probeLocalCliOverride(opencodeId, cliName, ["acp"])).toBeNull()
      clearCliProbeCache()
    } finally {
      clearCliProbeCache(cliName)
      process.env.PATH = prevPath
      rmSync(tempBinDir, { recursive: true, force: true })
    }

    // Verify Rule 3 directly on src/observers/** (zero @opencode/* runtime imports)
    const observersSpecs = [
      ...collectExternalSpecifiers(path.join(REPO_ROOT, "src", "observers")),
      ...collectExternalSpecifiers(path.join(REPO_ROOT, "src", "observers", "lib")),
    ].filter((spec) => spec.includes("@opencode/"))
    expect(observersSpecs).toEqual([])
  })
})
