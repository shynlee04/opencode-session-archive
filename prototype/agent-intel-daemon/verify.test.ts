// PROTOTYPE: evidential spike — not production code

import { Database } from "bun:sqlite"
import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import {
  buildReadOnlyRepoIndex,
  dispatchIntelAction,
  estimateTokens,
  formatJitReadFooter,
  IntelValidationError,
  verifyCloseoutReceipt,
} from "./agent-intel.ts"
import {
  ArtifactSha256MismatchError,
  normalizeAcpV1Frame,
  prepareHarnessLaunch,
  QuarantinedHarnessError,
  resolveRegistryAgents,
  runAcpRegistrySpike,
  selectDialectForHarness,
  UnpinnedArtifactConsentError,
  verifyArtifactIntegrity,
} from "./acp-registry-spike.ts"
import { runDaemonWalStress } from "./daemon-wal.ts"
import { runHookCoexistenceBenchmark } from "./hooks-coexistence.ts"
import {
  createSyntheticOpenCodeDb,
  runPartIngestion,
  SessionPartSchemaDriftError,
  validateOpenCodeSchema,
} from "./part-ingestion.ts"

const repoRoot = path.resolve(import.meta.dir, "../..")

describe("Prototype B — agent-intel-daemon evidential spikes", () => {
  test("1. session_part + Steward kv read-only ingestion and schema drift check", () => {
    const synth = runPartIngestion({ useSynthetic: true })
    expect(synth.hostDbWrites).toBe(0)
    expect(synth.sampleMessageParts).toBe(48)
    expect(synth.sampleOrdinalsMonotonic).toBe(true)
    expect(synth.stewardBindingsDecoded).toBe(1)

    const liveOrFallback = runPartIngestion()
    expect(liveOrFallback.hostDbWrites).toBe(0)
    expect(liveOrFallback.sampleMessageParts).toBeGreaterThanOrEqual(48)
    expect(liveOrFallback.sampleOrdinalsMonotonic).toBe(true)

    const tmp = mkdtempSync(path.join(tmpdir(), "substrate-proto-test-drift-"))
    try {
      const dbPath = path.join(tmp, "bad.sqlite")
      createSyntheticOpenCodeDb(dbPath, true)
      const db = new Database(dbPath, { readonly: true })
      try {
        expect(() => validateOpenCodeSchema(db)).toThrow(SessionPartSchemaDriftError)
      } finally {
        db.close()
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  test("2. Cache-safe scoped context hook and compaction coexistence (< 2ms p95)", () => {
    const report = runHookCoexistenceBenchmark()
    expect(report.systemPrefixByteIdenticalAllTurns).toBe(true)
    expect(report.nativeConsumedHashPreserved).toBe(true)
    expect(report.stewardSkippedZeroMutations).toBe(true)
    expect(report.onboardingEntryWithinCap).toBe(true)
    expect(report.onboardingEntryTokens).toBeLessThanOrEqual(600)
    expect(report.p95ContextMs).toBeLessThan(2)
    expect(report.compactionYieldedWhenResultPresent).toBe(true)
    expect(report.compactionPopulatedWhenResultAbsent).toBe(true)
  })

  test("3. Agent-only intel.*, JIT footer, loud error, and DEC-05 closeout gate", () => {
    // Also verify buildReadOnlyRepoIndex handles live post-E3 repo files including shebang entrypoints cleanly
    const liveIndex = buildReadOnlyRepoIndex(repoRoot)
    const liveOverview = dispatchIntelAction("overview", { maxTokens: 600 }, liveIndex) as {
      tokens: number
      hubs: unknown[]
    }
    expect(liveOverview.tokens).toBeLessThanOrEqual(600)
    expect(liveOverview.hubs.length).toBeGreaterThan(0)

    const syntheticRoot = mkdtempSync(path.join(tmpdir(), "substrate-proto-intel-"))
    try {
      mkdirSync(path.join(syntheticRoot, "src/domain"), { recursive: true })
      mkdirSync(path.join(syntheticRoot, "src/cli"), { recursive: true })
      mkdirSync(path.join(syntheticRoot, "src/a"), { recursive: true })
      mkdirSync(path.join(syntheticRoot, "src/b"), { recursive: true })
      mkdirSync(path.join(syntheticRoot, "test"), { recursive: true })

      writeFileSync(
        path.join(syntheticRoot, "src/domain/primitives.ts"),
        "export function normalizePath(input: string): string {\n  return input.trim()\n}\n",
      )
      writeFileSync(
        path.join(syntheticRoot, "src/domain/model.ts"),
        'import { normalizePath } from "./primitives.ts"\nexport function describeModel(p: string): string {\n  return normalizePath(p)\n}\n',
      )
      writeFileSync(
        path.join(syntheticRoot, "src/cli/entry.ts"),
        '#!/usr/bin/env bun\nimport { describeModel } from "../domain/model.ts"\nexport function runCliEntry(): string {\n  return describeModel("a")\n}\n',
      )
      writeFileSync(
        path.join(syntheticRoot, "test/primitives.test.ts"),
        'import { normalizePath } from "../src/domain/primitives.ts"\nexport const check = () => normalizePath("x")\n',
      )
      writeFileSync(
        path.join(syntheticRoot, "src/a/tokens.ts"),
        "export function estimateTokens(text: string): number {\n  return Math.ceil(text.length / 4)\n}\n",
      )
      writeFileSync(
        path.join(syntheticRoot, "src/b/copy.ts"),
        "export function estimateTokens(input: string): number {\n  return Math.ceil(input.length / 4)\n}\n",
      )
      writeFileSync(
        path.join(syntheticRoot, "src/b/monolith.ts"),
        `${Array.from({ length: 1050 }, (_, i) => `export const line${i} = ${i}`).join("\n")}\n`,
      )

      const synthIndex = buildReadOnlyRepoIndex(syntheticRoot)
      const overview = dispatchIntelAction("overview", { maxTokens: 600 }, synthIndex) as {
        tokens: number
        hubs: unknown[]
      }
      expect(overview.tokens).toBeLessThanOrEqual(600)
      expect(overview.hubs.length).toBeGreaterThan(0)

      const impact = dispatchIntelAction("impact", { paths: ["src/domain/primitives.ts"] }, synthIndex) as {
        impactedTests: string[]
      }
      expect(impact.impactedTests).toContain("test/primitives.test.ts")

      const similar = dispatchIntelAction("similar", { symbolName: "estimateTokens" }, synthIndex) as {
        matches: Array<{ path: string }>
      }
      const paths = similar.matches.map((m) => m.path)
      expect(paths).toContain("src/a/tokens.ts")
      expect(paths).toContain("src/b/copy.ts")

      const drift = dispatchIntelAction("drift", {}, synthIndex) as { monolithCount: number }
      expect(drift.monolithCount).toBe(1)

      const footer = formatJitReadFooter("src/domain/model.ts", true, synthIndex)
      expect(estimateTokens(footer)).toBeLessThanOrEqual(180)
      expect(footer).toContain("--- [substrate.jit-skeleton] ---")
      expect(footer).toContain("describeModel")

      expect(() => dispatchIntelAction("bogus", {}, synthIndex)).toThrow(IntelValidationError)
    } finally {
      rmSync(syntheticRoot, { recursive: true, force: true })
    }

    const stale = verifyCloseoutReceipt(
      {
        receipt_id: "r1",
        git_head_sha: "h1",
        worktree_tree_sha: "old",
        test_files_sha256: { "test/primitives.test.ts": "a" },
        req_anchors: ["REQ-1"],
        exit_code: 0,
      },
      { worktree_tree_sha: "new", current_test_hashes: { "test/primitives.test.ts": "a" } },
    )
    expect(stale.ok).toBe(false)
    expect(stale.reason).toBe("stale_tree")
  })

  test("4. Daemon WAL single-writer + setCustomSQLite + 50 concurrent RRF queries", async () => {
    const wal = await runDaemonWalStress()
    expect(wal.sqliteBusyErrors).toBe(0)
    expect(wal.concurrentReadsExecuted).toBe(50)
    expect(wal.p95ReadLatencyMs).toBeLessThan(25)
    expect(wal.offlineDegradedFlag).toBe(true)
  })

  test("5. ACP Registry resolver + fail-closed SHA-256 + dialect normalization", () => {
    const acp = runAcpRegistrySpike()
    expect(acp.agentsResolved.length).toBe(6)
    expect(acp.sha256ValidArchivePassed).toBe(true)
    expect(acp.sha256CorruptedRejectedFailClosed).toBe(true)
    expect(acp.unpinnedMissingShaRefusedWithoutConsent).toBe(true)
    expect(acp.unpinnedLocalOverrideAccepted).toBe(true)
    expect(acp.unpinnedConsentMarkedHonest).toBe(true)
    expect(acp.quarantinedHarnessRefused).toBe(true)
    expect(acp.spoofedWireAgentInfoIgnored).toBe(true)
    expect(acp.standardNormalizedZeroVendorRules).toBe(true)
    expect(acp.devinSubagentNormalized).toBe(true)
    expect(acp.antigravityEditNormalized).toBe(true)
  })

  test("6. 3-state artifact integrity verdict: fail-closed SHA-256, local-override, and unpinned-upstream consent", () => {
    const validBytes = new TextEncoder().encode("valid-antigravity-archive")
    const validSha = createHash("sha256").update(validBytes).digest("hex")
    const ok = verifyArtifactIntegrity(
      { id: "antigravity-acp", channel: "binary", expectedSha256: validSha },
      { archiveBytes: validBytes },
    )
    expect(ok.verdict).toBe("sha256-verified")
    expect(ok.actualSha256).toBe(validSha)

    const tamperedBytes = new TextEncoder().encode("tampered-antigravity-archive")
    expect(() =>
      verifyArtifactIntegrity(
        { id: "antigravity-acp", channel: "binary", expectedSha256: validSha },
        { archiveBytes: tamperedBytes },
      ),
    ).toThrow(ArtifactSha256MismatchError)

    // Real/fixture manifests: devin & cursor (binary) and codex-acp (npx) omit sha256
    const resolved = resolveRegistryAgents()
    const devinEntry = resolved.find((a) => a.id === "devin")
    const cursorEntry = resolved.find((a) => a.id === "cursor")
    const npxEntry = resolved.find((a) => a.id === "codex-acp")
    expect(devinEntry?.expectedSha256).toBeUndefined()
    expect(cursorEntry?.expectedSha256).toBeUndefined()
    expect(npxEntry?.channel).toBe("npx")
    expect(npxEntry?.expectedSha256).toBeUndefined()

    expect(() => verifyArtifactIntegrity(devinEntry!)).toThrow(UnpinnedArtifactConsentError)
    expect(() => verifyArtifactIntegrity(cursorEntry!)).toThrow(UnpinnedArtifactConsentError)
    expect(() => verifyArtifactIntegrity(npxEntry!)).toThrow(UnpinnedArtifactConsentError)

    const devinLocal = verifyArtifactIntegrity(devinEntry!, { localOverridePath: "/usr/local/bin/devin" })
    expect(devinLocal.verdict).toBe("local-override")

    const cursorUnpinned = verifyArtifactIntegrity(cursorEntry!, { allowUnpinnedArtifact: true })
    expect(cursorUnpinned.verdict).toBe("unpinned-upstream")

    const npxUnpinned = verifyArtifactIntegrity(npxEntry!, { allowUnpinnedArtifact: true })
    expect(npxUnpinned.verdict).toBe("unpinned-upstream")
  })

  test("7. Explicit quarantine.json merge refuses unconsented launch even when agent appears in registry.json", () => {
    const tmp = mkdtempSync(path.join(tmpdir(), "substrate-proto-quarantine-"))
    try {
      writeFileSync(
        path.join(tmp, "registry.json"),
        JSON.stringify({
          agents: [
            {
              id: "vtcode",
              name: "VT Code",
              version: "0.96.14",
              distribution: {
                binary: {
                  "darwin-aarch64": { cmd: "./vtcode", args: ["acp"] },
                },
              },
            },
            {
              id: "deepagents",
              name: "DeepAgents",
              version: "0.1.7",
              distribution: {
                npx: { package: "deepagents-acp@0.1.7" },
              },
            },
          ],
        }),
      )
      writeFileSync(
        path.join(tmp, "quarantine.json"),
        JSON.stringify({
          vtcode: "Missing windows builds",
          deepagents: "Missing npm dependency",
        }),
      )

      const resolved = resolveRegistryAgents(tmp, "darwin-aarch64", { agentIds: ["vtcode", "deepagents"] })
      expect(resolved.length).toBe(2)

      const vtcode = resolved.find((a) => a.id === "vtcode")
      const deepagents = resolved.find((a) => a.id === "deepagents")
      expect(vtcode?.isQuarantined).toBe(true)
      expect(vtcode?.quarantineReason).toBe("Missing windows builds")
      expect(vtcode?.protocolProbeLabel).toBe("unprobed")
      expect(deepagents?.isQuarantined).toBe(true)
      expect(deepagents?.quarantineReason).toBe("Missing npm dependency")

      expect(() => prepareHarnessLaunch(vtcode!, { allowUnpinnedArtifact: true })).toThrow(QuarantinedHarnessError)
      expect(() => prepareHarnessLaunch(deepagents!, { allowUnpinnedArtifact: true })).toThrow(QuarantinedHarnessError)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  test("8. Honest v1-verified protocol label and client-resolved harnessId dialect isolation against spoofed wire agentInfo", () => {
    const agents = resolveRegistryAgents()
    for (const agent of agents) {
      expect(["v1-verified", "unprobed"]).toContain(agent.protocolProbeLabel)
      expect(agent.protocolProbeLabel as string).not.toBe("v2-incapable")
    }
    const agy = agents.find((a) => a.id === "antigravity-acp")
    const codex = agents.find((a) => a.id === "codex-acp")
    expect(agy?.protocolProbeLabel).toBe("v1-verified")

    // Spoofed wire initialize agentInfo cannot hijack dialect selection
    expect(selectDialectForHarness("claude-acp", { name: "devin", title: "Devin" })).toBe("standard")
    expect(selectDialectForHarness("opencode", { name: "antigravity-acp", title: "Google Antigravity" })).toBe("standard")
    expect(selectDialectForHarness("devin", { name: "opencode" })).toBe("devin")
    expect(selectDialectForHarness("antigravity-acp", { name: "claude-acp" })).toBe("antigravity")

    const prepared = prepareHarnessLaunch(codex!, {
      allowUnpinnedArtifact: true,
      wireAgentInfo: { name: "devin", title: "Devin" },
    })
    expect(prepared.dialect).toBe("standard")
    expect(prepared.integrity.verdict).toBe("unpinned-upstream")

    const normalized = normalizeAcpV1Frame(
      {
        clientResolvedHarnessId: "claude-acp",
        wireAgentInfo: { name: "devin", title: "Devin" },
        sessionId: "ses_spoof_1",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "tc_spoof_1",
          title: "run_subagent",
          kind: "other",
          status: "in_progress",
          rawInput: { profile: "reviewer", title: "Hijack attempt" },
          _meta: { "cognition.ai/subagent_id": "sub_hijack" },
        },
      },
      true,
    )
    expect(normalized.item.normalizedWithDialect).toBe("standard")
    expect(normalized.item.canonicalKind).toBe("tool")
    expect(normalized.item.usedVendorRules).toBe(false)
  })
})
