// PROTOTYPE: evidential spike — not production code

import { Database } from "bun:sqlite"
import { mkdtempSync, rmSync } from "node:fs"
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
import { runAcpRegistrySpike } from "./acp-registry-spike.ts"
import { runDaemonWalStress } from "./daemon-wal.ts"
import { runHookCoexistenceBenchmark } from "./hooks-coexistence.ts"
import {
  createSyntheticOpenCodeDb,
  runPartIngestion,
  SessionPartSchemaDriftError,
  validateOpenCodeSchema,
} from "./part-ingestion.ts"

function assert(cond: boolean, message: string): void {
  if (!cond) throw new Error(`Prototype B assertion failed: ${message}`)
}

async function main() {
  const repoRoot = path.resolve(import.meta.dir, "../..")

  // 1. session_part + Steward kv read-only ingestion + schema drift probe
  const ingest = runPartIngestion()
  const driftTmpDir = mkdtempSync(path.join(tmpdir(), "substrate-proto-drift-"))
  let schemaDriftCaught = false
  try {
    const badDbPath = path.join(driftTmpDir, "missing-session-part.db")
    createSyntheticOpenCodeDb(badDbPath, true)
    const badDb = new Database(badDbPath, { readonly: true })
    try {
      validateOpenCodeSchema(badDb)
    } catch (err) {
      schemaDriftCaught = err instanceof SessionPartSchemaDriftError
    } finally {
      badDb.close()
    }
  } finally {
    rmSync(driftTmpDir, { recursive: true, force: true })
  }

  assert(ingest.hostDbWrites === 0, "opencode.db had non-zero writes")
  assert(ingest.sampleMessageParts >= 48, `expected >= 48 parts, got ${ingest.sampleMessageParts}`)
  assert(ingest.sampleOrdinalsMonotonic, "sample message ordinals must be monotonic")
  assert(ingest.stewardBindingsDecoded >= 1, "expected >= 1 Steward kv binding decoded")
  assert(schemaDriftCaught, "expected SessionPartSchemaDriftError when session_part is missing")

  // 2. Cache-safe scoped context hook + compaction coexistence
  const hooks = runHookCoexistenceBenchmark()
  assert(hooks.systemPrefixByteIdenticalAllTurns, "event.system[0] changed across turns")
  assert(hooks.nativeConsumedHashPreserved, "Steward NATIVE_CONSUMED_KEY hash perturbed")
  assert(hooks.stewardSkippedZeroMutations, "Steward provider turn was mutated")
  assert(hooks.onboardingEntryWithinCap, `onboarding entry exceeded 600 tok (${hooks.onboardingEntryTokens})`)
  assert(hooks.p95ContextMs < 2, `context hook p95 ${hooks.p95ContextMs}ms >= 2ms`)
  assert(hooks.compactionYieldedWhenResultPresent, "compaction did not yield when event.result set")
  assert(hooks.compactionPopulatedWhenResultAbsent, "compaction did not populate primary result")

  // 3. Agent-only intel.* + JIT footer + loud validation + DEC-05 closeout gate
  const repoIndex = buildReadOnlyRepoIndex(repoRoot)
  const overview = dispatchIntelAction("overview", { maxTokens: 600 }, repoIndex) as {
    tokens: number
    hubs: Array<{ file: string; span: string }>
  }
  const impact = dispatchIntelAction("impact", { paths: ["src/archive/primitives.ts"], maxTokens: 600 }, repoIndex) as {
    impactedTests: string[]
    coChanged: Array<{ path: string; commits: number }>
    tokens: number
  }
  const similar = dispatchIntelAction("similar", { symbolName: "estimateTokens", maxTokens: 600 }, repoIndex) as {
    matches: Array<{ path: string; span: string; similarity: number }>
    tokens: number
  }
  const drift = dispatchIntelAction("drift", { maxTokens: 600 }, repoIndex) as {
    monolithCount: number
    findings: Array<{ file: string; loc: number }>
    tokens: number
  }
  const jitFooter = formatJitReadFooter("src/changes/model.ts", true, repoIndex)

  let bogusThrewTypedError = false
  try {
    dispatchIntelAction("bogus", {}, repoIndex)
  } catch (err) {
    bogusThrewTypedError = err instanceof IntelValidationError && err.code === "UNKNOWN_ACTION"
  }

  const validCloseout = verifyCloseoutReceipt(
    {
      receipt_id: "rcpt_1",
      git_head_sha: "abc123",
      worktree_tree_sha: "tree_ok",
      test_files_sha256: { "test/primitives.test.ts": "hash_a" },
      req_anchors: ["REQ-INTEL-01"],
      exit_code: 0,
    },
    { worktree_tree_sha: "tree_ok", current_test_hashes: { "test/primitives.test.ts": "hash_a" } },
  )
  const staleCloseout = verifyCloseoutReceipt(
    {
      receipt_id: "rcpt_2",
      git_head_sha: "abc123",
      worktree_tree_sha: "tree_old",
      test_files_sha256: { "test/primitives.test.ts": "hash_a" },
      req_anchors: ["REQ-INTEL-01"],
      exit_code: 0,
    },
    { worktree_tree_sha: "tree_new", current_test_hashes: { "test/primitives.test.ts": "hash_a" } },
  )

  const similarPaths = new Set(similar.matches.map((m) => m.path))
  assert(overview.tokens <= 600 && overview.hubs.length > 0, "intel.overview failed token cap or hubs")
  assert(impact.impactedTests.includes("test/primitives.test.ts"), "intel.impact missed test/primitives.test.ts")
  assert(
    similarPaths.has("src/archive/primitives.ts") && similarPaths.has("src/changes/model.ts"),
    "intel.similar failed to detect estimateTokens duplicate across primitives.ts and model.ts",
  )
  assert(drift.monolithCount >= 8, `expected >= 8 >1000 LOC monoliths, got ${drift.monolithCount}`)
  assert(estimateTokens(jitFooter) <= 180 && jitFooter.includes("substrate.jit-skeleton"), "JIT footer invalid")
  assert(bogusThrewTypedError, "unknown intel action did not throw IntelValidationError")
  assert(validCloseout.ok && !staleCloseout.ok && staleCloseout.reason === "stale_tree", "closeout receipt gate failed")

  // 4. Daemon single-writer WAL + setCustomSQLite + 50 concurrent RRF queries
  const wal = await runDaemonWalStress()
  assert(wal.sqliteBusyErrors === 0, `expected 0 SQLITE_BUSY errors, got ${wal.sqliteBusyErrors}`)
  assert(wal.concurrentReadsExecuted === 50, `expected 50 reads, got ${wal.concurrentReadsExecuted}`)
  assert(wal.p95ReadLatencyMs < 25, `RRF p95 ${wal.p95ReadLatencyMs}ms >= 25ms`)
  assert(wal.offlineDegradedFlag, "offline 2-way degradation flag not set")

  // 5. ACP Registry resolver + SHA-256 fail-closed + dialect normalization
  const acp = runAcpRegistrySpike()
  assert(acp.agentsResolved.length === 6, `expected 6 registry agents resolved, got ${acp.agentsResolved.length}`)
  assert(acp.sha256ValidArchivePassed && acp.sha256CorruptedRejectedFailClosed, "SHA-256 fail-closed check failed")
  assert(acp.standardNormalizedZeroVendorRules, "standard ACP frame used vendor rules")
  assert(acp.devinSubagentNormalized, "Devin run_subagent dialect normalization failed")
  assert(acp.antigravityEditNormalized, "Antigravity Target/Replacement normalization failed")

  const report = {
    status: "ALL_PROBES_PASSED",
    ingestion: {
      sourceMode: ingest.sourceMode,
      hostDbWrites: ingest.hostDbWrites,
      sessionsProjected: ingest.sessionsProjected,
      turnsProjected: ingest.turnsProjected,
      itemsProjected: ingest.itemsProjected,
      sampleMessageParts: ingest.sampleMessageParts,
      sampleOrdinalsMonotonic: ingest.sampleOrdinalsMonotonic,
      stewardBindingsDecoded: ingest.stewardBindingsDecoded,
      schemaDriftCaught,
    },
    hooks,
    intel: {
      overviewHubs: overview.hubs.length,
      overviewTokens: overview.tokens,
      impactedTests: impact.impactedTests,
      impactCoChangedCount: impact.coChanged.length,
      similarEstimateTokensMatches: similar.matches.map((m) => m.span),
      driftMonolithCount: drift.monolithCount,
      jitFooterTokens: estimateTokens(jitFooter),
      bogusThrewTypedError,
      closeoutGate: { validOk: validCloseout.ok, staleRejectedReason: staleCloseout.reason },
    },
    daemonWal: wal,
    acpRegistry: {
      registrySource: acp.registrySource,
      agentsCount: acp.agentsResolved.length,
      registryAgyVersion: acp.registryAgyVersion,
      hostAgyVersion: acp.hostAgyVersion,
      agyVersionDeltaDetected: acp.agyVersionDeltaDetected,
      sha256ValidArchivePassed: acp.sha256ValidArchivePassed,
      sha256CorruptedRejectedFailClosed: acp.sha256CorruptedRejectedFailClosed,
      standardNormalizedZeroVendorRules: acp.standardNormalizedZeroVendorRules,
      devinSubagentNormalized: acp.devinSubagentNormalized,
      antigravityEditNormalized: acp.antigravityEditNormalized,
    },
  }

  console.log(JSON.stringify(report, null, 2))
}

await main()
