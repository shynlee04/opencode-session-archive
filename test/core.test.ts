import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import {
  type AutoSplitEvaluation,
  CANONICAL_ID_PREFIXES,
  MCP_TOOL_DEFINITIONS,
  NotAGitRepoError,
  SchemaDriftError,
  SecretRedactionRefusalError,
  StoreLockError,
  ValidationError,
  budgetPromptSection,
  buildGitContinuityPacket,
  buildHandoffPacket,
  classifyTestCommandScope,
  containsForeignSessionId,
  estimateTokens,
  evaluateAutoSplit,
  evaluateReceiptHealth,
  evaluateStalenessVerdict,
  formatFreshnessPillHuman,
  formatReceiptBadgeHuman,
  isCanonicalId,
  isCochangeExcludedPath,
  isExcludedNoisePath,
  mintCommitBatchId,
  mintDecisionId,
  mintDocId,
  mintEpochId,
  mintModuleId,
  mintPatternId,
  mintProjectId,
  mintReceiptId,
  mintRetroId,
  mintRunId,
  mintWorkUnitId,
  mintWorktreeId,
  normalizeErrorSignature,
  normalizeRepoPath,
  sanitizeActionCopy,
  sanitizeHumanText,
  scrubPortableRecord,
  scrubPortableText,
  validateHandoffPacket,
  validateLearnedPatternChain,
  verifyCloseoutReceipts,
  type ReceiptHealth,
  type VerificationReceiptRecord,
  CANONICAL_E4_CONTROL_PLANE_OBJECTS,
  CANONICAL_E4_SCHEMA_OBJECTS,
  CANONICAL_E4_VECTOR_OBJECTS,
  E4_ID_PREFIXES,
  ECOSYSTEM_QUALIFICATION_REGISTRY,
  classifyLivingArtifact,
  evaluateEcosystemAuditReport,
  extractLivingArtifactMetadata,
  gradeDocFactVerdict,
  inspectQueryPlanText,
  isE4ProgrammaticId,
  isProgrammaticId,
  mintArtifactId,
  mintClassificationTagId,
  mintHandoffBundleId,
  mintMemoryChunkId,
  mintTaskDispatchId,
  mintTurnAnchorId,
  mintWorkflowLoopId,
  mintWorkstreamId,
  // E43-01 exports
  aggregateActiveProjectStaleness,
  assignWorkstreamNamespace,
  buildEvidenceFirstHandoffManifest,
  buildWorkflowLoopTree,
  classifyWorkflowLoop,
  computeSemanticAnchorHash,
  createWorkflowLoopNode,
  detectStructuralOrchestrationPattern,
  evaluateMultiFactorStaleness,
  evaluateStageBoundaryAutoSplit,
  flattenWorkflowLoopTree,
  linkPrecedingLoop,
  // E44-01 exports
  DEFAULT_TRIGRAM_RELEVANCE_FLOOR,
  DEFAULT_VECTOR_RELEVANCE_FLOOR,
  charTrigramSimilarity,
  fusePalaceHybridScores,
  // E46-01 exports
  buildTrajectoryMentionNote,
  clampLifecycleSpan,
  clampValidEpochMs,
  classifyHumanStatusTone,
  classifyTestCommandScopeOrNull,
  computeTrajectoryCanvasLayout,
  formatTrajectoryEdgeLabel,
  isExcludedRepoRootPath,
  isHumanTopLevelSession,
  normalizeRecordRequest,
  resolveVectorRelevanceFloor,
  sanitizeHumanMarkdown,
  shouldMintWorkstreamForRun,
  splitShellCommandSegments,
  stripShellRedirections,
  theta_vec_fallback,
  type BlankSessionTrajectoryState,
  type RecentHumanSessionSummary,
  type SessionTrajectory,
  type TrajectoryCanvasGraph,
  type TrajectoryMentionPayload,
} from "../src/core/index.ts"
import { buildMcpStdioServerConfig, runCli } from "../src/cli/index.ts"
import {
  randomTokenHex32,
  sha256Bytes,
  sha256Hex,
  timingSafeTokenEqual,
} from "../src/core/crypto.ts"

const REPO_ROOT = path.resolve(import.meta.dir, "..")

function makeReceipt(overrides: Partial<VerificationReceiptRecord> = {}): VerificationReceiptRecord {
  return {
    receipt_id: "rcpt_0123456789ab",
    project_id: "prj_hivemind_01234567",
    work_unit_id: "wu_core_89abcdef",
    run_id: "run_opencode_0123456789ab",
    module_id: "mod_0123456789ab",
    command: "bun test test/core.test.ts",
    exit_code: 0,
    outcome: "pass",
    git_head_sha: "1111111111111111111111111111111111111111",
    dirty_tree_digest: "a".repeat(64),
    covered_paths_sha256_json: JSON.stringify({
      "test/core.test.ts": "b".repeat(64),
    }),
    duration_ms: 42,
    error_sig_normalized: null,
    output_excerpt: "10 pass, 0 fail",
    origin: "cli",
    executed_at: 2_000_000,
    is_stale: 0,
    ...overrides,
  }
}

describe("E31-02 src/core/: browser-safety, crypto isolation, typed errors & ID minters", () => {
  test("src/core/index.ts and src/core/lib/* have zero node:*, bun:*, @opencode/*, or sibling src/* references", () => {
    const indexSrc = readFileSync(path.join(REPO_ROOT, "src/core/index.ts"), "utf8")
    const libDir = path.join(REPO_ROOT, "src/core/lib")
    const libFiles = readdirSync(libDir).filter((f) => f.endsWith(".ts"))
    expect(libFiles.length).toBeGreaterThanOrEqual(8)

    for (const [name, content] of [
      ["src/core/index.ts", indexSrc],
      ...libFiles.map((f) => [`src/core/lib/${f}`, readFileSync(path.join(libDir, f), "utf8")] as const),
    ]) {
      expect(content).not.toMatch(/from\s+["'](?:node:|bun:|@opencode\/|@opentui\/)/)
      expect(content).not.toMatch(/\brequire\s*\(/)
      expect(content).not.toMatch(/\bprocess\./)
      expect(content).not.toMatch(/\bBun\./)
      expect(name.length).toBeGreaterThan(0)
    }
  })

  test("src/core/crypto.ts provides sha256Hex, sha256Bytes, timingSafeTokenEqual, and randomTokenHex32", () => {
    const hex = sha256Hex("hivemind")
    expect(hex).toMatch(/^[0-9a-f]{64}$/)
    expect(hex).toBe(sha256Hex("hivemind"))

    const bytes = sha256Bytes("hivemind")
    expect(bytes).toBeInstanceOf(Uint8Array)
    expect(bytes.byteLength).toBe(32)

    expect(timingSafeTokenEqual("secret-token-123", "secret-token-123")).toBe(true)
    expect(timingSafeTokenEqual("secret-token-123", "secret-token-124")).toBe(false)
    expect(timingSafeTokenEqual("short", "much-longer-secret")).toBe(false)
    expect(timingSafeTokenEqual("", "")).toBe(false)

    const tok1 = randomTokenHex32()
    const tok2 = randomTokenHex32()
    expect(tok1).toMatch(/^[0-9a-f]{64}$/)
    expect(tok2).toMatch(/^[0-9a-f]{64}$/)
    expect(tok1).not.toBe(tok2)
  })

  test("exports all 5 typed error classes with distinct names and Error prototypes", () => {
    const e1 = new ValidationError("invalid input", "repo")
    const e2 = new NotAGitRepoError("/tmp/not-git")
    const e3 = new StoreLockError("lock held", "/tmp/daemon.lock")
    const e4 = new SchemaDriftError("missing column", "session_part")
    const e5 = new SecretRedactionRefusalError("secret only", ["AWS_KEY"])

    for (const err of [e1, e2, e3, e4, e5]) {
      expect(err).toBeInstanceOf(Error)
      expect(err.message.length).toBeGreaterThan(0)
    }
    expect(e1.name).toBe("ValidationError")
    expect(e1.field).toBe("repo")
    expect(e2.name).toBe("NotAGitRepoError")
    expect(e2.path).toBe("/tmp/not-git")
    expect(e3.name).toBe("StoreLockError")
    expect(e4.name).toBe("SchemaDriftError")
    expect(e5.name).toBe("SecretRedactionRefusalError")
    expect(e5.classes).toEqual(["AWS_KEY"])
  })

  test("mints all 8 canonical IDs and 4 internal deterministic keys with strict validation", () => {
    const digest = sha256Hex("sample-canonical-input")
    const prj = mintProjectId(digest, "Hivemind Substrate!")
    const wu = mintWorkUnitId("E31 Core", digest)
    const run = mintRunId("Claude-ACP", digest)
    const ep = mintEpochId(run, 7)
    const rcpt = mintReceiptId(digest)
    const pat = mintPatternId("tool_quirk", digest)
    const dec = mintDecisionId(digest)
    const retro = mintRetroId(digest)

    expect(prj).toBe(`prj_hivemind-substrate_${digest.slice(0, 8)}`)
    expect(wu).toBe(`wu_e31-core_${digest.slice(0, 8)}`)
    expect(run).toBe(`run_claude-acp_${digest.slice(0, 12)}`)
    expect(ep).toBe(`ep_${digest.slice(0, 8)}_007`)
    expect(rcpt).toBe(`rcpt_${digest.slice(0, 12)}`)
    expect(pat).toBe(`pat_tool_quirk_${digest.slice(0, 10)}`)
    expect(dec).toBe(`dec_${digest.slice(0, 12)}`)
    expect(retro).toBe(`retro_${digest.slice(0, 12)}`)

    for (const id of [prj, wu, run, ep, rcpt, pat, dec, retro]) {
      expect(isCanonicalId(id)).toBe(true)
    }
    expect(CANONICAL_ID_PREFIXES).toEqual(["prj_", "wu_", "run_", "ep_", "rcpt_", "pat_", "dec_", "retro_"])

    expect(mintWorktreeId(digest)).toBe(`wt_${digest.slice(0, 12)}`)
    expect(mintCommitBatchId(digest)).toBe(`cb_${digest.slice(0, 12)}`)
    expect(mintModuleId(digest)).toBe(`mod_${digest.slice(0, 12)}`)
    expect(mintDocId(digest)).toBe(`doc_${digest.slice(0, 12)}`)

    expect(() => mintProjectId("not-hex", "repo")).toThrow(ValidationError)
    expect(() => mintProjectId("abcd123", "repo")).toThrow(ValidationError)
    expect(() => mintRunId("opencode", "short")).toThrow(ValidationError)
    expect(() => mintEpochId("bad", 1)).toThrow(ValidationError)
    expect(() => mintEpochId(digest, -1)).toThrow(ValidationError)
    expect(() => mintPatternId("unknown_cat" as never, digest)).toThrow(ValidationError)
  })
})

describe("E31-02 evaluateStalenessVerdict: exact 0%/1%/79%/80% + superseded transitions", () => {
  test("classifies VALID, BEHIND_CLEAN, PARTIAL_DRIFT, and SUPERSEDED across exact boundary thresholds", () => {
    const files100 = Array.from({ length: 100 }, (_, i) => `src/mod/file-${i}.ts`)

    // 0 newer commits, 0% overlap -> VALID
    const valid = evaluateStalenessVerdict({
      newerCommits: 0,
      touchedPaths: files100,
      externallyChangedPaths: [],
    })
    expect(valid.verdict).toBe("VALID")
    expect(valid.externalOverlapRatio).toBe(0)
    expect(valid.touchedFilesChanged).toEqual([])

    // >0 newer commits, 0% overlap -> BEHIND_CLEAN
    const behind = evaluateStalenessVerdict({
      newerCommits: 4,
      touchedPaths: files100,
      externallyChangedPaths: ["README.md"],
    })
    expect(behind.verdict).toBe("BEHIND_CLEAN")
    expect(behind.newerCommits).toBe(4)
    expect(behind.externalOverlapRatio).toBe(0)

    // 1% overlap (1/100) -> PARTIAL_DRIFT
    const onePct = evaluateStalenessVerdict({
      newerCommits: 1,
      touchedPaths: files100,
      externallyChangedPaths: files100.slice(0, 1),
    })
    expect(onePct.verdict).toBe("PARTIAL_DRIFT")
    expect(onePct.touchedOverlapCount).toBe(1)
    expect(onePct.externalOverlapRatio).toBeCloseTo(0.01, 5)

    // 79% overlap (79/100) -> PARTIAL_DRIFT
    const seventyNinePct = evaluateStalenessVerdict({
      newerCommits: 2,
      touchedPaths: files100,
      externallyChangedPaths: files100.slice(0, 79),
    })
    expect(seventyNinePct.verdict).toBe("PARTIAL_DRIFT")
    expect(seventyNinePct.externalOverlapRatio).toBeCloseTo(0.79, 5)

    // 80% overlap (80/100) -> SUPERSEDED
    const eightyPct = evaluateStalenessVerdict({
      newerCommits: 2,
      touchedPaths: files100,
      externallyChangedPaths: files100.slice(0, 80),
    })
    expect(eightyPct.verdict).toBe("SUPERSEDED")
    expect(eightyPct.externalOverlapRatio).toBeCloseTo(0.8, 5)

    // superseded=true overrides even 0% overlap -> SUPERSEDED
    const forcedSuperseded = evaluateStalenessVerdict({
      newerCommits: 0,
      touchedPaths: files100,
      externallyChangedPaths: [],
      superseded: true,
    })
    expect(forcedSuperseded.verdict).toBe("SUPERSEDED")
    expect(forcedSuperseded.superseded).toBe(true)

    // Uncommitted external overlap with newerCommits=0 -> PARTIAL_DRIFT
    const uncommittedDrift = evaluateStalenessVerdict({
      newerCommits: 0,
      touchedPaths: ["src/a.ts", "src/b.ts"],
      externallyChangedPaths: ["src/a.ts"],
    })
    expect(uncommittedDrift.verdict).toBe("PARTIAL_DRIFT")
    expect(uncommittedDrift.externalOverlapRatio).toBe(0.5)
  })
})

describe("E31-02 evaluateAutoSplit: total 4-signal scorer, safe limits, < 5ms, bounded packets", () => {
  test("returns stay when clean and never divides by zero or falls back to 200_000 on missing/zero/NaN context limit", () => {
    for (const badLimit of [undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const res: AutoSplitEvaluation = evaluateAutoSplit({
        repoName: "hivemind-substrate",
        headSha: "1111111111111111111111111111111111111111",
        goal: "Continue core refactor",
        newerCommits: 2,
        externalOverlapRatio: 0.1,
        compactionEpochs: 1,
        liveTokens: 500_000,
        activeModelContextLimit: badLimit,
        consecutiveFailingToolLoops: 1,
      })
      expect(res.verdict).toBe("stay")
      expect(res.tokenRatio).toBeNull()
      expect(res.activeSignals).toEqual([])
      expect(res.gitContinuityPacket.tokenEstimate).toBeLessThan(600)
      expect(res.afkPacket.tokenEstimate).toBeLessThan(1200)
    }
  })

  test("evaluates token ratio accurately against diverse active model context limits (128k, 200k, 300k, 1M)", () => {
    // 190k / 1M = 0.19 -> stay (proves no 200k fallback!)
    const stay1M = evaluateAutoSplit({
      goal: "Large window task",
      liveTokens: 190_000,
      activeModelContextLimit: 1_000_000,
    })
    expect(stay1M.verdict).toBe("stay")
    expect(stay1M.tokenRatio).toBeCloseTo(0.19, 5)

    // 750k / 1M = 0.75 -> strong_split
    const split1M = evaluateAutoSplit({
      goal: "Large window fatigue",
      liveTokens: 750_000,
      activeModelContextLimit: 1_000_000,
    })
    expect(split1M.verdict).toBe("strong_split")
    expect(split1M.activeSignals).toContain("WINDOW_FATIGUE")

    // 96k / 128k = 0.75 -> strong_split
    expect(
      evaluateAutoSplit({
        goal: "128k window",
        liveTokens: 96_000,
        activeModelContextLimit: 128_000,
      }).verdict,
    ).toBe("strong_split")

    // 225k / 300k = 0.75 -> strong_split
    expect(
      evaluateAutoSplit({
        goal: "300k window",
        liveTokens: 225_000,
        activeModelContextLimit: 300_000,
      }).verdict,
    ).toBe("strong_split")

    // compactionEpochs >= 2 or consecutiveFailingToolLoops >= 4 -> strong_split
    expect(evaluateAutoSplit({ goal: "Compactions", compactionEpochs: 2 }).verdict).toBe("strong_split")
    expect(evaluateAutoSplit({ goal: "Failing loops", consecutiveFailingToolLoops: 4 }).verdict).toBe("strong_split")
  })

  test("enforces STALE_RESUMPTION, TOPIC_SWITCH, MULTI_SLICE_SPLIT, and >= 2 signals -> strong_split", () => {
    // Moderate STALE_RESUMPTION alone -> suggest_split
    expect(
      evaluateAutoSplit({ goal: "Catch up", newerCommits: 5, externalOverlapRatio: 0.1 }).verdict,
    ).toBe("suggest_split")
    expect(
      evaluateAutoSplit({ goal: "Catch up", newerCommits: 1, externalOverlapRatio: 0.3 }).verdict,
    ).toBe("suggest_split")

    // Hard STALE_RESUMPTION (>= 0.50 overlap) -> strong_split
    expect(
      evaluateAutoSplit({ goal: "Heavy conflict", newerCommits: 1, externalOverlapRatio: 0.5 }).verdict,
    ).toBe("strong_split")

    // TOPIC_SWITCH only when explicit paths/modules named
    const noTargets = evaluateAutoSplit({
      goal: "Explain the architecture",
      draftText: "can you summarize our plan so far?",
      sessionAndCochangePaths: ["src/core/index.ts"],
    })
    expect(noTargets.verdict).toBe("stay")

    const topicSwitch = evaluateAutoSplit({
      goal: "Switch slice",
      draftTargets: ["src/billing/invoice.ts"],
      sessionAndCochangePaths: ["src/core/index.ts", "src/store/index.ts"],
    })
    expect(topicSwitch.verdict).toBe("suggest_split")
    expect(topicSwitch.activeSignals).toEqual(["TOPIC_SWITCH"])

    // MULTI_SLICE_SPLIT alone (>= 3 modules) -> suggest_split
    const multiSlice = evaluateAutoSplit({
      goal: "Cross-cutting",
      draftDistinctTargetModules: 3,
    })
    expect(multiSlice.verdict).toBe("suggest_split")
    expect(multiSlice.activeSignals).toEqual(["MULTI_SLICE_SPLIT"])

    // >= 2 moderate signals combined -> strong_split
    const combined = evaluateAutoSplit({
      goal: "Multi-signal",
      newerCommits: 6,
      externalOverlapRatio: 0.2,
      draftTargets: ["src/billing/invoice.ts"],
      sessionAndCochangePaths: ["src/core/index.ts"],
    })
    expect(combined.activeSignals).toEqual(["STALE_RESUMPTION", "TOPIC_SWITCH"])
    expect(combined.verdict).toBe("strong_split")
  })

  test("runs in < 5 ms and strips banned telemetry tokens from reasons & packets", () => {
    const t0 = performance.now()
    const res = evaluateAutoSplit({
      repoName: "corp-monorepo",
      branch: "feat/e3",
      headSha: "abcdef1234567890abcdef1234567890abcdef12",
      goal: `Refactor ${"module ".repeat(300)}`,
      newerCommits: 8,
      externalOverlapRatio: 0.6,
      compactionEpochs: 2,
      draftTargets: ["src/a/1.ts", "src/b/2.ts", "src/c/3.ts"],
      sessionAndCochangePaths: ["src/d/4.ts"],
      draftDistinctTargetModules: 3,
      verifiedFiles: Array.from({ length: 40 }, (_, i) => `src/v/file-${i}.ts`),
      unverifiedFiles: Array.from({ length: 40 }, (_, i) => `src/u/file-${i}.ts`),
      blockers: ["ses_secret_999 failed PageRank [GOD FILE]"],
    })
    const elapsedMs = performance.now() - t0
    expect(elapsedMs).toBeLessThan(5)
    expect(res.gitContinuityPacket.tokenEstimate).toBeLessThan(600)
    expect(res.afkPacket.tokenEstimate).toBeLessThan(1200)
    expect(res.gitContinuityPacket.markdown).not.toContain("ses_secret_999")
    expect(res.reasons.join(" ")).not.toMatch(/PageRank|\[GOD FILE\]|FRESH|SLICE|STALE|ses_/)
  })
})

describe("E31-02 scrubPortableText & scrubPortableRecord: fail-closed secret & PII scrubber", () => {
  test("redacts provider keys, JWTs, auth headers, private keys, URL creds, .env pairs, high-entropy secrets, home paths, and emails", () => {
    const fakeAws = ["AKIA", "IOSFODNN7EXAMPLE"].join("")
    const fakeGh = ["ghp_", "1234567890abcdef1234567890"].join("")
    const fakeOpenAi = ["sk-proj-", "AbCdEfGhIjKlMnOpQrStUvWxYz123456"].join("")
    const fakeGoogle = ["AIza", "SyDaBcDeFgHiJkLmNoPqRsTuVwXyZ12345"].join("")
    const fakeSlack = ["xoxb-", "123456789012-1234567890123-AbCdEfGhIjKlMnOpQrStUvWx"].join("")
    const fakeJwt = [
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
      "eyJzdWIiOiIxMjM0NTY3ODkwIn0",
      "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
    ].join(".")
    const fakePem = [
      ["-----BEGIN RSA", "PRIVATE KEY-----"].join(" "),
      "MIIBOgIBAAJBALeFakeKeyMaterial1234567890",
      ["-----END RSA", "PRIVATE KEY-----"].join(" "),
    ].join("\n")
    const fakeDbPass = ["DB_PASSWORD", '"super-secret-password"'].join("=")
    const fakeApiKey = ["API_KEY", "custom_secret_val"].join("=")
    const highEntropy = "K7mP9xQ2vR4nL8wZ1jF5tB3cY6hN0pD8sA2eG4uV9"

    const sample = [
      `aws=${fakeAws}`,
      `gh=${fakeGh}`,
      `oai=${fakeOpenAi}`,
      `goog=${fakeGoogle}`,
      `slack=${fakeSlack}`,
      `jwt=${fakeJwt}`,
      `Bearer mySecretBearerToken12345`,
      `Basic dXNlcjpwYXNzMTIz`,
      `Authorization: Bearer anotherSecretToken999`,
      `url=https://deployuser:hunter2@git.internal.corp/org/repo.git`,
      fakeDbPass,
      fakeApiKey,
      `COOKIE=sess_cookie_99`,
      `unassigned=${highEntropy}`,
      `mac=/Users/alice/Documents/coding-projects/app/src/index.ts`,
      `linux=/home/bob/work/repo/main.ts`,
      `win=C:\\Users\\charlie\\code\\repo\\app.ts`,
      `contact=alice.dev@example.com`,
      fakePem,
    ].join("\n")

    const scrubbed = scrubPortableText(sample)
    expect(scrubbed).not.toContain(fakeAws)
    expect(scrubbed).not.toContain(fakeGh)
    expect(scrubbed).not.toContain(fakeOpenAi)
    expect(scrubbed).not.toContain(fakeGoogle)
    expect(scrubbed).not.toContain(fakeSlack)
    expect(scrubbed).not.toContain(fakeJwt)
    expect(scrubbed).not.toContain("mySecretBearerToken12345")
    expect(scrubbed).not.toContain("dXNlcjpwYXNzMTIz")
    expect(scrubbed).not.toContain("hunter2")
    expect(scrubbed).not.toContain("super-secret-password")
    expect(scrubbed).not.toContain("custom_secret_val")
    expect(scrubbed).not.toContain("sess_cookie_99")
    expect(scrubbed).not.toContain(highEntropy)
    expect(scrubbed).not.toContain("/Users/alice/")
    expect(scrubbed).not.toContain("/home/bob/")
    expect(scrubbed).not.toContain("C:\\Users\\charlie\\")
    expect(scrubbed).not.toContain("alice.dev@example.com")
    expect(scrubbed).not.toContain("MIIBOgIBAAJBALeFakeKeyMaterial1234567890")

    expect(scrubbed).toContain("[REDACTED:AWS_KEY]")
    expect(scrubbed).toContain("[REDACTED:GITHUB_TOKEN]")
    expect(scrubbed).toContain("[REDACTED:API_KEY]")
    expect(scrubbed).toContain("[REDACTED:GOOGLE_KEY]")
    expect(scrubbed).toContain("[REDACTED:SLACK_TOKEN]")
    expect(scrubbed).toContain("[REDACTED:JWT]")
    expect(scrubbed).toContain("[REDACTED:URL_CREDENTIALS]")
    expect(scrubbed).toContain("[REDACTED:PRIVATE_KEY]")
    expect(scrubbed).toContain("[REDACTED:EMAIL]")
    expect(scrubbed).toContain("~/Documents/coding-projects/app/src/index.ts")
    expect(scrubbed).toContain("~/work/repo/main.ts")
    expect(scrubbed).toContain("~/code/repo/app.ts")
  })

  test("exempts 40-char Git SHAs, 64-char SHA-256 checksum fields, all 8 canonical IDs, and harmless token/author keys", () => {
    const gitSha = "e00d212abcdef0123456789abcdef0123456789a"
    const sha256 = "f".repeat(64)
    const ids = [
      "prj_hivemind-substrate_e00d212a",
      "wu_core-scrubber_12345678",
      "run_opencode_abcdef012345",
      "ep_abcdef01_003",
      "rcpt_0123456789ab",
      "pat_tool_quirk_0123456789",
      "dec_fedcba987654",
      "retro_112233445566",
    ]
    const record = {
      project_id: ids[0],
      work_unit_id: ids[1],
      run_id: ids[2],
      epoch_id: ids[3],
      receipt_id: ids[4],
      pattern_id: ids[5],
      decision_id: ids[6],
      retro_id: ids[7],
      commit_sha: gitSha,
      content_sha256: sha256,
      dirty_tree_digest: sha256,
      covered_paths_sha256_json: JSON.stringify({
        "/Users/alice/repo/test/core.test.ts": sha256,
      }),
      max_tokens: 600,
      tokenEstimate: 120,
      summary: `Verified commit ${gitSha} for ${ids.join(" ")} with max_tokens: 600`,
    }

    const scrubbed = scrubPortableRecord(record)
    expect(scrubbed.commit_sha).toBe(gitSha)
    expect(scrubbed.content_sha256).toBe(sha256)
    expect(scrubbed.dirty_tree_digest).toBe(sha256)
    expect(scrubbed.covered_paths_sha256_json).toBe(
      JSON.stringify({ "~/repo/test/core.test.ts": sha256 }),
    )
    expect(scrubbed.summary).toContain(gitSha)
    for (const id of ids) {
      expect(scrubbed.summary).toContain(id)
    }
    expect(scrubbed.summary).toContain("max_tokens: 600")
  })

  test("throws SecretRedactionRefusalError when payload is secret-only", () => {
    const fakeAws = ["AKIA", "IOSFODNN7EXAMPLE"].join("")
    expect(() => scrubPortableText(fakeAws)).toThrow(SecretRedactionRefusalError)
    expect(() => scrubPortableText(`Bearer ${["sk-proj-", "AbCdEfGhIjKlMnOpQrStUvWxYz123456"].join("")}`)).toThrow(
      SecretRedactionRefusalError,
    )
    expect(() => scrubPortableText(["API_KEY", "super_secret_token_value"].join("="))).toThrow(SecretRedactionRefusalError)
    expect(() => scrubPortableRecord({ summary: fakeAws })).toThrow(SecretRedactionRefusalError)
  })

  test("redacts AWS Secret Access Keys, Base64 '/' and '==' padded secrets while preserving real repository paths", () => {
    const awsSecret = ["wJalrXUtnFEMI", "K7MDENG", "bPxRfiCYEXAMPLEKEY"].join("/")
    const base64Padded = ["wJalrXUtnFEMI", "K7MDENG", "bPxRfiCYz9AbCdEfGhIj=="].join("/")
    const text = [
      `note: inspect src/core/lib/scrubber.ts and packages/acp-contract/registry-types.ts`,
      `pkg: node_modules/@opencode/plugin/dist/index.js`,
      `leaked_aws=${awsSecret}`,
      `standalone ${awsSecret}`,
      `leaked_b64=${base64Padded}`,
    ].join("\n")

    const scrubbed = scrubPortableText(text)
    expect(scrubbed).toContain("src/core/lib/scrubber.ts")
    expect(scrubbed).toContain("packages/acp-contract/registry-types.ts")
    expect(scrubbed).toContain("node_modules/@opencode/plugin/dist/index.js")
    expect(scrubbed).not.toContain(awsSecret)
    expect(scrubbed).not.toContain("bPxRfiCYEXAMPLEKEY")
    expect(scrubbed).not.toContain(base64Padded)
    expect(scrubbed).not.toContain("==")
    expect(scrubbed).toContain("leaked_aws=[REDACTED:HIGH_ENTROPY]")
    expect(scrubbed).toContain("standalone [REDACTED:HIGH_ENTROPY]")
    expect(scrubbed).toContain("leaked_b64=[REDACTED:HIGH_ENTROPY]")
  })

  test("redacts 32-hex and 64-hex secrets via hex entropy threshold while exempting 40-hex Git SHAs and all checksum fields", () => {
    const hex64Secret = "a3f9c2e1b4d80765f1a2c3d4e5f607891a2b3c4d5e6f708192a3b4c5d6e7f809"
    const hex32Secret = "9f86d081884c7d659a2feaa0c55ad015"
    const gitSha40 = "e00d212abcdef0123456789abcdef0123456789a"
    const expectedChecksum = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

    const text = [
      `webhook_hmac=${hex64Secret}`,
      `legacy_md5=${hex32Secret}`,
      `commit=${gitSha40}`,
      `{"expected_sha256": "${expectedChecksum}", "repair_commit_sha": "${expectedChecksum}", "note": "kept"}`,
    ].join("\n")

    const scrubbed = scrubPortableText(text)
    expect(scrubbed).not.toContain(hex64Secret)
    expect(scrubbed).not.toContain(hex32Secret)
    expect(scrubbed).toContain(gitSha40)
    expect(scrubbed).toContain(expectedChecksum)
    expect(scrubbed).toContain("webhook_hmac=[REDACTED:HIGH_ENTROPY]")
    expect(scrubbed).toContain("legacy_md5=[REDACTED:HIGH_ENTROPY]")
  })

  test("redacts JSON-quoted and camelCase secret keys while keeping valid JSON and fail-closed scrubPortableRecord fields", () => {
    const rawJson = JSON.stringify({
      note: "keep this context",
      api_key: "plain-snake-secret",
      apiKey: "plain-camel-secret",
      privateKey: "plain-private-material",
      password: "plain-user-pass",
      Authorization: "Bearer inlineBearerSecret12345",
      max_tokens: 600,
      tokenEstimate: 120,
      token_budget: 800,
      token_count: 42,
      tok_in: 100,
      tok_out: 50,
      author_name: "Alice Builder",
    })

    const scrubbedJson = scrubPortableText(rawJson)
    const parsed = JSON.parse(scrubbedJson) as Record<string, unknown>
    expect(parsed.note).toBe("keep this context")
    expect(parsed.api_key).toBe("[REDACTED:ENV_SECRET]")
    expect(parsed.apiKey).toBe("[REDACTED:ENV_SECRET]")
    expect(parsed.privateKey).toBe("[REDACTED:ENV_SECRET]")
    expect(parsed.password).toBe("[REDACTED:ENV_SECRET]")
    expect(parsed.Authorization).toBe("[REDACTED:AUTH_HEADER]")
    expect(parsed.max_tokens).toBe(600)
    expect(parsed.tokenEstimate).toBe(120)
    expect(parsed.token_budget).toBe(800)
    expect(parsed.token_count).toBe(42)
    expect(parsed.tok_in).toBe(100)
    expect(parsed.tok_out).toBe(50)
    expect(parsed.author_name).toBe("Alice Builder")

    // Secret-only JSON payloads must still fail closed with SecretRedactionRefusalError
    expect(() => scrubPortableText(JSON.stringify({ apiKey: "only-a-secret" }))).toThrow(
      SecretRedactionRefusalError,
    )
    expect(() => scrubPortableText(JSON.stringify({ Authorization: "Bearer onlySecret99" }))).toThrow(
      SecretRedactionRefusalError,
    )

    // scrubPortableRecord redacts sensitive field names fail-closed without touching benign telemetry fields
    const scrubbedRec = scrubPortableRecord({
      summary: "Keep architecture decision",
      apiKey: "low-entropy-secret",
      privateKey: "short-priv",
      password: "pw",
      token_budget: "800",
      token_count: "42",
      tokenEstimate: "120",
      max_tokens: "600",
      tok_in: "100",
      tok_out: "50",
      author_name: "Alice Builder",
    })
    expect(scrubbedRec.apiKey).toBe("[REDACTED:ENV_SECRET]")
    expect(scrubbedRec.privateKey).toBe("[REDACTED:ENV_SECRET]")
    expect(scrubbedRec.password).toBe("[REDACTED:ENV_SECRET]")
    expect(scrubbedRec.token_budget).toBe("800")
    expect(scrubbedRec.token_count).toBe("42")
    expect(scrubbedRec.tokenEstimate).toBe("120")
    expect(scrubbedRec.max_tokens).toBe("600")
    expect(scrubbedRec.tok_in).toBe("100")
    expect(scrubbedRec.tok_out).toBe("50")
    expect(scrubbedRec.author_name).toBe("Alice Builder")
  })

  test("does not allow [REDACTED:...] prefix spoofing to bypass secret redaction", () => {
    const spoofed = [
      `note: keep context`,
      `API_KEY=[REDACTED:FAKE]super_real_secret_value`,
      `"password": "[REDACTED:FAKE]my_real_password"`,
      `Authorization: [REDACTED:FAKE]real_auth_token_123`,
      `SECRET_KEEP=[REDACTED:ENV_SECRET]`,
    ].join("\n")

    const scrubbed = scrubPortableText(spoofed)
    expect(scrubbed).not.toContain("super_real_secret_value")
    expect(scrubbed).not.toContain("my_real_password")
    expect(scrubbed).not.toContain("real_auth_token_123")
    expect(scrubbed).toContain("API_KEY=[REDACTED:ENV_SECRET]")
    expect(scrubbed).toContain('"password": "[REDACTED:ENV_SECRET]"')
    expect(scrubbed).toContain("Authorization: [REDACTED:AUTH_HEADER]")
    expect(scrubbed).toContain("SECRET_KEEP=[REDACTED:ENV_SECRET]")

    const rec = scrubPortableRecord({
      summary: "Keep architecture note",
      apiKey: "[REDACTED:FAKE]actual_secret_suffix",
      password: "[REDACTED:ENV_SECRET]",
    })
    expect(rec.apiKey).toBe("[REDACTED:ENV_SECRET]")
    expect(rec.password).toBe("[REDACTED:ENV_SECRET]")
  })
})

describe("PLAN-E33-STAB-01 / E44-01 core cleanup & strict 4-tool browser-safe MCP_TOOL_DEFINITIONS", () => {
  test("removes unused TUI fitLine/padRight exports and enforces strict 4-tool MCP_TOOL_DEFINITIONS with zero hivemind_impact or eager flags", async () => {
    const coreExports = (await import("../src/core/index.ts")) as Record<string, unknown>
    expect(coreExports.fitLine).toBeUndefined()
    expect(coreExports.padRight).toBeUndefined()

    expect(MCP_TOOL_DEFINITIONS).toHaveLength(4)
    expect(MCP_TOOL_DEFINITIONS.map((t) => t.name)).toEqual([
      "hivemind_orient",
      "hivemind_search",
      "hivemind_traverse",
      "hivemind_record",
    ])
    expect(MCP_TOOL_DEFINITIONS.some((t) => t.name === "hivemind_impact")).toBe(false)
    for (const def of MCP_TOOL_DEFINITIONS) {
      expect(def._meta).toBeUndefined()
      expect((def as unknown as Record<string, unknown>).eager).toBeUndefined()
      expect((def as unknown as Record<string, unknown>).alwaysLoad).toBeUndefined()
    }

    const orientProps = (MCP_TOOL_DEFINITIONS[0]?.inputSchema as { properties?: Record<string, Record<string, unknown>> })?.properties
    expect(orientProps?.mode?.enum).toEqual(["main", "subagent"])
    expect(orientProps?.role?.type).toBe("string")
    expect(orientProps?.prompt_hint?.type).toBe("string")
    expect(orientProps?.scope_paths?.type).toBe("array")

    const searchProps = (MCP_TOOL_DEFINITIONS[1]?.inputSchema as { properties?: Record<string, Record<string, unknown>> })?.properties
    expect(searchProps?.query?.type).toBe("string")
    expect(searchProps?.wing_project_id?.type).toBe("string")
    expect(searchProps?.room_id?.type).toBe("string")
    expect(searchProps?.hall?.enum).toHaveLength(8)
    expect(searchProps?.include_history?.type).toBe("boolean")

    const traverseProps = (MCP_TOOL_DEFINITIONS[2]?.inputSchema as { properties?: Record<string, Record<string, unknown>> })?.properties
    expect(traverseProps?.mode?.enum).toEqual(["impact", "lineage", "artifacts", "loops", "tunnels"])
    expect(traverseProps?.paths?.type).toBe("array")

    const recordDef = MCP_TOOL_DEFINITIONS.find((t) => t.name === "hivemind_record")
    const recordProps = (recordDef?.inputSchema as { properties?: Record<string, Record<string, unknown>> })?.properties
    expect(recordProps?.kind?.enum).toEqual([
      "decision",
      "retro",
      "receipt",
      "pattern",
      "checkpoint",
      "workstream",
      "work_unit",
      "loop_gate",
      "workstream_reassign",
      "workflow_init",
    ])
    expect(typeof recordProps?.payload?.description).toBe("string")
    expect(String(recordProps?.payload?.description)).toContain("workstream")
  })
})

describe("E31-02 sanitizeHumanText, handoff packets, error normalizer & closeout verifier", () => {
  test("sanitizeHumanText & formatters strip banned tokens/stack traces and emit plain-English badges/pills", () => {
    const dirty =
      "PageRank score high on [GOD FILE] src/foo.ts (GOD SYMBOL bar) with HIDDEN COUPLING and AST estimate 42; FRESH SLICE STALE in ses_abc123\n    at evalFoo (/Users/alice/src/foo.ts:12:4)"
    const clean = sanitizeHumanText(dirty)
    expect(clean).not.toMatch(/PageRank|GOD FILE|GOD SYMBOL|HIDDEN COUPLING|AST estimate|FRESH|SLICE|STALE|ses_abc123/)
    expect(clean).not.toContain("at evalFoo")

    const actionClean = sanitizeActionCopy("src/core/index.ts(14,3): error TS2345: Type mismatch at runTest (test.ts:10:2)")
    expect(actionClean).not.toContain("TS2345")
    expect(actionClean).not.toContain("runTest")

    expect(formatReceiptBadgeHuman("PASS", "abcdef1234567890")).toBe("Verified @ abcdef1")
    expect(formatReceiptBadgeHuman("STALE", "abcdef1234567890")).toBe("Outdated")
    expect(formatReceiptBadgeHuman("NO_RECEIPT")).toBe("No receipt")

    expect(formatFreshnessPillHuman("VALID")).toBe("Up to date")
    expect(formatFreshnessPillHuman("BEHIND_CLEAN")).toBe("Behind (clean)")
    expect(formatFreshnessPillHuman("PARTIAL_DRIFT")).toBe("Drifted")
    expect(formatFreshnessPillHuman("SUPERSEDED")).toBe("Superseded")
  })

  test("buildGitContinuityPacket (<= 600 tok) & buildHandoffPacket (<= 1,200 tok) enforce bounds and reject foreign session IDs", () => {
    const continuity = buildGitContinuityPacket({
      repoName: "hivemind-substrate",
      branch: "main",
      headSha: "1111111111111111111111111111111111111111",
      goal: `Continue work from thr_12345 and ses_abc999 ${"extra ".repeat(300)}`,
      verifiedFiles: Array.from({ length: 30 }, (_, i) => `src/v/${i}.ts`),
      unverifiedFiles: Array.from({ length: 30 }, (_, i) => `src/u/${i}.ts`),
      blockers: ["Blocked by thread_999 and cursor_888"],
    })
    expect(continuity.tokenEstimate).toBeLessThanOrEqual(600)
    expect(continuity.transplantedForeignSessionId).toBe(false)
    expect(containsForeignSessionId(continuity.markdown)).toBe(false)

    const handoff = buildHandoffPacket({
      targetHarnessId: "devin",
      sourceHarnessId: "opencode",
      repoName: "hivemind-substrate",
      headSha: "1111111111111111111111111111111111111111",
      goal: `Transfer WorkUnit from conv_abc123 and claude_xyz789 ${"context ".repeat(500)}`,
      verifiedFiles: ["src/core/index.ts"],
      unverifiedFiles: ["src/core/index.ts", "src/store/index.ts"], // unverified wins on conflict
      blockers: ["Wait on thr_55555"],
      focusSpans: [{ path: "src/store/index.ts", startLine: 10, endLine: 45, symbol: "openStore" }],
    })
    expect(handoff.tokenEstimate).toBeLessThanOrEqual(1200)
    expect(handoff.transplantedForeignSessionId).toBe(false)
    expect(handoff.freshNativeTrajectory).toBe(true)
    expect(handoff.verifiedFiles).not.toContain("src/core/index.ts")
    expect(handoff.unverifiedFiles).toContain("src/core/index.ts")
    expect(containsForeignSessionId(handoff.markdown)).toBe(false)
    expect(validateHandoffPacket(handoff).ok).toBe(true)

    expect(() =>
      buildHandoffPacket({
        targetHarnessId: "devin",
        goal: "Illegal transplant",
        transplantedForeignSessionId: true,
      } as never),
    ).toThrow(ValidationError)

    expect(() =>
      buildHandoffPacket({
        targetHarnessId: "devin",
        goal: "Reject prose ID",
        rejectForeignSessionIdsInProse: true,
        blockers: ["Check thr_abc123"],
      }),
    ).toThrow(ValidationError)

    const forged = { ...handoff, goal: "See claude_session_42" }
    expect(validateHandoffPacket(forged).ok).toBe(false)

    const budgeted = budgetPromptSection("line1\nline2\n" + "word ".repeat(200), 40)
    expect(budgeted.tokens).toBeLessThanOrEqual(40)
    expect(budgeted.truncated).toBe(true)
    expect(estimateTokens("")).toBe(0)
    expect(normalizeRepoPath("/repo/src\\core/index.ts", "/repo")).toBe("src/core/index.ts")
  })

  test("normalizeErrorSignature & validateLearnedPatternChain enforce bounded repair chain", () => {
    const sig1 = normalizeErrorSignature(
      "\u001b[31mTypeError: cannot read x at /Users/alice/src/a.ts:12:5 (2026-12-06T01:02:03Z) 123e4567-e89b-12d3-a456-426614174000 (14ms)\u001b[0m",
    )
    const sig2 = normalizeErrorSignature(
      "TypeError: cannot read x at /home/bob/src/a.ts:99:1 (2026-12-07T11:22:33Z) ffffffff-ffff-4fff-8fff-ffffffffffff (88ms)",
    )
    expect(sig1.errorClass).toBe("TypeError")
    expect(sig1.normalizedSignature).toBe(sig2.normalizedSignature)
    expect(sig1.errorSignatureHash).toBe(sig2.errorSignatureHash)
    expect(sig1.errorSignatureHash).toBe(sha256Hex(`${sig1.errorClass}\0${sig1.normalizedSignature}`))

    const failR = makeReceipt({
      receipt_id: "rcpt_fail00000001",
      exit_code: 1,
      outcome: "fail",
      dirty_tree_digest: "1".repeat(64),
      executed_at: 1000,
    })
    const passR = makeReceipt({
      receipt_id: "rcpt_pass00000002",
      exit_code: 0,
      outcome: "pass",
      dirty_tree_digest: "2".repeat(64),
      executed_at: 2000,
    })

    const okChain = validateLearnedPatternChain({
      failingReceipt: failR,
      passingReceipt: passR,
      rawErrorOutput: "TypeError: missing guard",
      changedFiles: ["src/core/lib/ids.ts"],
      changedLoc: 12,
      repairDiffSummary: "Added non-empty check",
      failingBranch: "main",
      passingBranch: "main",
    })
    expect(okChain.valid).toBe(true)

    // > 15 files refused
    const tooManyFiles = validateLearnedPatternChain({
      failingReceipt: failR,
      passingReceipt: passR,
      rawErrorOutput: "TypeError: missing guard",
      changedFiles: Array.from({ length: 16 }, (_, i) => `src/f${i}.ts`),
      changedLoc: 20,
      repairDiffSummary: "Too many files",
    })
    expect(tooManyFiles).toMatchObject({ valid: false, reason: "diff_exceeds_file_limit" })

    // > 400 LOC refused
    const tooManyLoc = validateLearnedPatternChain({
      failingReceipt: failR,
      passingReceipt: passR,
      rawErrorOutput: "TypeError: missing guard",
      changedFiles: ["src/a.ts"],
      changedLoc: 401,
      repairDiffSummary: "Too many lines",
    })
    expect(tooManyLoc).toMatchObject({ valid: false, reason: "diff_exceeds_loc_limit" })

    // Different WorkUnit refused
    const diffWu = validateLearnedPatternChain({
      failingReceipt: { ...failR, work_unit_id: "wu_a_11111111" },
      passingReceipt: { ...passR, work_unit_id: "wu_b_22222222" },
      rawErrorOutput: "TypeError: missing guard",
      changedFiles: ["src/a.ts"],
      changedLoc: 5,
      repairDiffSummary: "Fix",
    })
    expect(diffWu).toMatchObject({ valid: false, reason: "mismatched_branch_or_work_unit" })

    // Inverted timestamps refused
    const inverted = validateLearnedPatternChain({
      failingReceipt: { ...failR, executed_at: 3000 },
      passingReceipt: passR,
      rawErrorOutput: "TypeError: missing guard",
      changedFiles: ["src/a.ts"],
      changedLoc: 5,
      repairDiffSummary: "Fix",
    })
    expect(inverted).toMatchObject({ valid: false, reason: "inverted_receipt_order" })

    // Identical dirty_tree_digest refused (flaky retry)
    const flaky = validateLearnedPatternChain({
      failingReceipt: failR,
      passingReceipt: { ...passR, dirty_tree_digest: failR.dirty_tree_digest },
      rawErrorOutput: "TypeError: missing guard",
      changedFiles: ["src/a.ts"],
      changedLoc: 5,
      repairDiffSummary: "Retry",
    })
    expect(flaky).toMatchObject({ valid: false, reason: "unchanged_tree_digest" })
  })

  test("verifyCloseoutReceipts enforces fresh full_gate/suite_test pass, matching HEAD/digest, and intact test file SHA-256s", () => {
    const head = "1111111111111111111111111111111111111111"
    const digest = "a".repeat(64)
    const testSha = "b".repeat(64)
    const fresh = makeReceipt({
      command: "bun test",
      git_head_sha: head,
      dirty_tree_digest: digest,
    })

    expect(
      verifyCloseoutReceipts({
        receipts: [fresh],
        liveHeadSha: head,
        liveDirtyDigest: digest,
        liveCoveredPathsSha256: { "test/core.test.ts": testSha },
        requiredTestPaths: ["test/core.test.ts"],
      }).ok,
    ).toBe(true)

    // Targeted-only receipt must NOT unlock closeout even with matching HEAD/digest
    const targetedOnly = makeReceipt({
      command: "bun test test/core.test.ts",
      git_head_sha: head,
      dirty_tree_digest: digest,
    })
    const targetedRes = verifyCloseoutReceipts({
      receipts: [targetedOnly],
      liveHeadSha: head,
      liveDirtyDigest: digest,
      liveCoveredPathsSha256: { "test/core.test.ts": testSha },
      requiredTestPaths: ["test/core.test.ts"],
    })
    expect(targetedRes.ok).toBe(false)
    expect(targetedRes.verified).toBe(false)
    expect(targetedRes.reason).toBe("targeted_only_receipt")

    expect(
      verifyCloseoutReceipts({
        receipts: [],
        liveHeadSha: head,
        liveDirtyDigest: digest,
      }).reason,
    ).toBe("no_receipt")

    expect(
      verifyCloseoutReceipts({
        receipts: [{ ...fresh, is_stale: 1 }],
        liveHeadSha: head,
        liveDirtyDigest: digest,
      }).reason,
    ).toBe("stale_receipt")

    expect(
      verifyCloseoutReceipts({
        receipts: [{ ...fresh, git_head_sha: "2".repeat(40) }],
        liveHeadSha: head,
        liveDirtyDigest: digest,
      }).reason,
    ).toBe("stale_head_sha")

    expect(
      verifyCloseoutReceipts({
        receipts: [{ ...fresh, dirty_tree_digest: "9".repeat(64) }],
        liveHeadSha: head,
        liveDirtyDigest: digest,
      }).reason,
    ).toBe("stale_dirty_tree_digest")

    const tampered = verifyCloseoutReceipts({
      receipts: [fresh],
      liveHeadSha: head,
      liveDirtyDigest: digest,
      liveCoveredPathsSha256: { "test/core.test.ts": "c".repeat(64) },
    })
    expect(tampered.ok).toBe(false)
    expect(tampered.reason).toBe("tampered_test_files")
    expect(tampered.tamperedTestFiles).toEqual(["test/core.test.ts"])

    const missingLive = verifyCloseoutReceipts({
      receipts: [fresh],
      liveHeadSha: head,
      liveDirtyDigest: digest,
      liveCoveredPathsSha256: {},
    })
    expect(missingLive.ok).toBe(false)
    expect(missingLive.reason).toBe("tampered_test_files")
    expect(missingLive.missingTestFiles).toEqual(["test/core.test.ts"])
  })
})

describe("E41-01 unified noise exclusions, multi-lane ReceiptHealth, CloseoutReceiptGate & zero eager/alwaysLoad", () => {
  test("isExcludedNoisePath and isCochangeExcludedPath enforce all banned dirs/files and co-change exclusions", () => {
    const bannedPaths = [
      ".git/HEAD",
      "node_modules/zod/index.js",
      "packages/acp-contract/node_modules/foo/bar.ts",
      ".hivemind/map.md",
      ".audit/report-1.md",
      ".planning/archive/e2/SPEC.md",
      ".planning/screenshots/shot1.png",
      ".planning/human-used-prompting/prompt.md",
      ".obsidian/workspace.json",
      "dist/session-archive.ts",
      "packages/web/dist/app.js",
      "build/output.js",
      ".next/server/app.js",
      "target/debug/main",
      "vendor/github.com/pkg/errors/errors.go",
      ".local-builds/snapshots/abc/index.js",
      "session-1.json",
      "notes/session-cosmic-rocket.md",
      "cargo.lock",
      "package-lock.json",
      "bun.lock",
      "pnpm-lock.yaml",
      "yarn.lock",
      ".DS_Store",
      "src/.DS_Store",
      ".\\audit\\win.md".replace(".\\audit", ".audit"),
    ]
    for (const p of bannedPaths) {
      expect(isExcludedNoisePath(p)).toBe(true)
      expect(isCochangeExcludedPath(p)).toBe(true)
    }

    // Living docs STATE.md, STRUCTURE.md, UAT.md are NOT noise, but ARE excluded from co-change pairs
    for (const livingOnly of [
      ".planning/STATE.md",
      "STATE.md",
      "STRUCTURE.md",
      ".planning/phases/e4/UAT.md",
    ]) {
      expect(isExcludedNoisePath(livingOnly)).toBe(false)
      expect(isCochangeExcludedPath(livingOnly)).toBe(true)
    }

    // Real source, tests, and living specs/ADRs are NOT excluded
    for (const valid of [
      "src/core/lib/noise.ts",
      "test/core.test.ts",
      ".planning/SPEC.md",
      ".planning/architecture/ADR-009.md",
      "packages/acp-contract/index.ts",
      "package.json",
    ]) {
      expect(isExcludedNoisePath(valid)).toBe(false)
      expect(isCochangeExcludedPath(valid)).toBe(false)
    }
  })

  test("classifyTestCommandScope classifies all 6 VerificationScopes accurately", () => {
    expect(classifyTestCommandScope("bun run prepublishOnly")).toBe("full_gate")
    expect(classifyTestCommandScope("npm run ci")).toBe("full_gate")
    expect(classifyTestCommandScope("bun run typecheck && bun test")).toBe("full_gate")

    expect(classifyTestCommandScope("bun test")).toBe("suite_test")
    expect(classifyTestCommandScope("npm test")).toBe("suite_test")
    expect(classifyTestCommandScope("pytest")).toBe("suite_test")
    expect(classifyTestCommandScope("go test ./...")).toBe("suite_test")
    expect(classifyTestCommandScope("cargo test --workspace")).toBe("suite_test")

    expect(classifyTestCommandScope("bun test test/core.test.ts")).toBe("targeted_test")
    expect(classifyTestCommandScope("bun test -t 'noise'")).toBe("targeted_test")
    expect(classifyTestCommandScope("pytest tests/test_noise.py::test_a")).toBe("targeted_test")
    expect(classifyTestCommandScope("go test ./pkg/auth -run TestLogin")).toBe("targeted_test")

    expect(classifyTestCommandScope("bun run typecheck")).toBe("typecheck")
    expect(classifyTestCommandScope("tsc --noEmit")).toBe("typecheck")
    expect(classifyTestCommandScope("tsc -p tsconfig.gui.json --noEmit")).toBe("typecheck")
    expect(classifyTestCommandScope("pyright")).toBe("typecheck")

    expect(classifyTestCommandScope("bun run lint:boundaries")).toBe("lint")
    expect(classifyTestCommandScope("eslint src/")).toBe("lint")
    expect(classifyTestCommandScope("cargo clippy")).toBe("lint")

    expect(classifyTestCommandScope("bun run build")).toBe("build")
    expect(classifyTestCommandScope("cargo build")).toBe("build")
  })

  test("evaluateReceiptHealth enforces lane dominance (S9), keeps timeout as timeout (never stale), and checks polled_log edit race", () => {
    const head = "1111111111111111111111111111111111111111"
    const digest = "a".repeat(64)

    // Empty -> missing
    const empty: ReceiptHealth = evaluateReceiptHealth([], head, digest)
    expect(empty.status).toBe("missing")
    expect(empty.outcome).toBe("missing")
    expect(empty.freshness).toBe("missing")
    expect(empty.closeoutReady).toBe(false)

    // S9: full_gate=fail at t=1000 MUST dominate passing targeted_test at t=2000
    const failedFullGate = makeReceipt({
      receipt_id: "rcpt_full00000001",
      command: "bun run prepublishOnly",
      exit_code: 1,
      outcome: "fail",
      git_head_sha: head,
      dirty_tree_digest: digest,
      executed_at: 1000,
      completed_at: 1000,
    })
    const passedTargeted = makeReceipt({
      receipt_id: "rcpt_targ00000002",
      command: "bun test test/boundaries.test.ts",
      exit_code: 0,
      outcome: "pass",
      git_head_sha: head,
      dirty_tree_digest: digest,
      executed_at: 2000,
      completed_at: 2000,
    })
    const s9Health = evaluateReceiptHealth([failedFullGate, passedTargeted], head, digest)
    expect(s9Health.status).toBe("fail")
    expect(s9Health.outcome).toBe("fail")
    expect(s9Health.dominantScope).toBe("full_gate")
    expect(s9Health.closeoutReady).toBe(false)
    expect(s9Health.failingScopes).toContain("full_gate")

    // Failing typecheck/lint/build also dominates passing targeted_test and suite_test
    const passedSuite = makeReceipt({
      receipt_id: "rcpt_suite000003",
      command: "bun test",
      exit_code: 0,
      outcome: "pass",
      git_head_sha: head,
      dirty_tree_digest: digest,
      executed_at: 2500,
      completed_at: 2500,
    })
    const failedLint = makeReceipt({
      receipt_id: "rcpt_lint0000004",
      command: "bun run lint:boundaries",
      exit_code: 1,
      outcome: "fail",
      git_head_sha: head,
      dirty_tree_digest: digest,
      executed_at: 1500,
      completed_at: 1500,
    })
    const lintDomHealth = evaluateReceiptHealth([failedLint, passedSuite, passedTargeted], head, digest)
    expect(lintDomHealth.status).toBe("fail")
    expect(lintDomHealth.dominantScope).toBe("lint")
    expect(lintDomHealth.closeoutReady).toBe(false)

    // Timeout MUST stay "timeout" even when edits occurred later (NEVER "stale")
    const timedOutFull = makeReceipt({
      receipt_id: "rcpt_time0000005",
      command: "bun run prepublishOnly",
      exit_code: 124,
      outcome: "timeout",
      git_head_sha: head,
      dirty_tree_digest: "9".repeat(64),
      executed_at: 1000,
      completed_at: 1000,
    })
    const timeoutHealth = evaluateReceiptHealth([timedOutFull, passedTargeted], head, digest, 5000)
    expect(timeoutHealth.status).toBe("timeout")
    expect(timeoutHealth.outcome).toBe("timeout")
    expect(timeoutHealth.dominantScope).toBe("full_gate")
    expect(timeoutHealth.timedOutScopes).toContain("full_gate")
    expect(timeoutHealth.closeoutReady).toBe(false)

    // polled_log post-edit race: edit after completed_at -> stale_by_edit
    const polledSuite = makeReceipt({
      receipt_id: "rcpt_poll0000006",
      command: "bun test",
      origin: "observed_tool",
      capture_timing: "polled_log",
      receipt_scope: "suite_test",
      exit_code: 0,
      outcome: "pass",
      git_head_sha: head,
      dirty_tree_digest: digest,
      executed_at: 2000,
      completed_at: 2000,
    })
    const racedHealth = evaluateReceiptHealth([polledSuite], head, digest, 2500)
    expect(racedHealth.status).toBe("stale")
    expect(racedHealth.freshness).toBe("stale_by_edit")
    expect(racedHealth.closeoutReady).toBe(false)

    // targeted_test pass alone -> partial_pass (not closeoutReady)
    const partialHealth = evaluateReceiptHealth([passedTargeted], head, digest)
    expect(partialHealth.status).toBe("partial_pass")
    expect(partialHealth.outcome).toBe("pass")
    expect(partialHealth.freshness).toBe("current")
    expect(partialHealth.closeoutReady).toBe(false)
  })

  test("CloseoutReceiptGate blocks targeted_test masking failed full_gate or stale typecheck/lint", () => {
    const head = "1111111111111111111111111111111111111111"
    const digest = "a".repeat(64)
    const testSha = "b".repeat(64)

    const failedFull = makeReceipt({
      receipt_id: "rcpt_fullfail001",
      command: "bun run prepublishOnly",
      exit_code: 1,
      outcome: "fail",
      git_head_sha: head,
      dirty_tree_digest: digest,
      executed_at: 1000,
      completed_at: 1000,
    })
    const passedTargeted = makeReceipt({
      receipt_id: "rcpt_targpass002",
      command: "bun test test/core.test.ts",
      exit_code: 0,
      outcome: "pass",
      git_head_sha: head,
      dirty_tree_digest: digest,
      executed_at: 2000,
      completed_at: 2000,
    })
    const blockedGate = verifyCloseoutReceipts({
      receipts: [failedFull, passedTargeted],
      liveHeadSha: head,
      liveDirtyDigest: digest,
      liveCoveredPathsSha256: { "test/core.test.ts": testSha },
    })
    expect(blockedGate.ok).toBe(false)
    expect(blockedGate.reason).toBe("failing_gate_lane")

    // suite_test pass + stale typecheck -> blocked
    const passedSuite = makeReceipt({
      receipt_id: "rcpt_suitepass03",
      command: "bun test",
      exit_code: 0,
      outcome: "pass",
      git_head_sha: head,
      dirty_tree_digest: digest,
      executed_at: 3000,
      completed_at: 3000,
    })
    const staleTypecheck = makeReceipt({
      receipt_id: "rcpt_tcstale0004",
      command: "bun run typecheck",
      exit_code: 0,
      outcome: "pass",
      git_head_sha: head,
      dirty_tree_digest: "9".repeat(64),
      executed_at: 2000,
      completed_at: 2000,
    })
    const staleTcGate = verifyCloseoutReceipts({
      receipts: [passedSuite, staleTypecheck],
      liveHeadSha: head,
      liveDirtyDigest: digest,
      liveCoveredPathsSha256: { "test/core.test.ts": testSha },
    })
    expect(staleTcGate.ok).toBe(false)
    expect(staleTcGate.reason).toBe("stale_receipt")

    // suite_test pass + current typecheck + current lint -> verified
    const currentTypecheck = { ...staleTypecheck, dirty_tree_digest: digest, executed_at: 3100, completed_at: 3100 }
    const currentLint = makeReceipt({
      receipt_id: "rcpt_lintok00005",
      command: "bun run lint:boundaries",
      exit_code: 0,
      outcome: "pass",
      git_head_sha: head,
      dirty_tree_digest: digest,
      executed_at: 3200,
      completed_at: 3200,
    })
    const okGate = verifyCloseoutReceipts({
      receipts: [passedSuite, currentTypecheck, currentLint],
      liveHeadSha: head,
      liveDirtyDigest: digest,
      liveCoveredPathsSha256: { "test/core.test.ts": testSha },
    })
    expect(okGate.ok).toBe(true)
    expect(okGate.verified).toBe(true)
    expect(okGate.receiptHealth.status).toBe("pass")
  })

  test("zero eager:true or antigravity/alwaysLoad across src/core/, src/cli/lib/{setup,mcp-stdio}.ts, and buildMcpStdioServerConfig", () => {
    const filesToCheck = [
      "src/core/lib/mcp-schemas.ts",
      "src/cli/lib/setup.ts",
      "src/cli/lib/mcp-stdio.ts",
    ]
    for (const rel of filesToCheck) {
      const content = readFileSync(path.join(REPO_ROOT, rel), "utf8")
      expect(content).not.toMatch(/alwaysLoad|eagerOrient|\beager\s*:/)
    }

    const cfg = buildMcpStdioServerConfig({ command: "hivemind" }) as unknown as Record<string, unknown>
    expect(cfg.tools).toBeUndefined()
    expect(JSON.stringify(cfg)).not.toContain("eager")
    expect(typeof runCli).toBe("function")
  })
})

describe("E42-01 E4 ID minters, scrubber exemptions, 9-family LivingArtifact classifier, DocFactVerdict & 25-object EQL-1..5 registry", () => {
  test("mints all 8 E4 IDs deterministically and exempts them + E4 checksum fields from secret mis-redaction", () => {
    const digest = sha256Hex("e4-living-artifact-seed")
    const art = mintArtifactId(digest)
    const ws = mintWorkstreamId("very-long-workstream-slug-for-entropy-test", digest)
    const loop = mintWorkflowLoopId(digest)
    const turn = mintTurnAnchorId(digest)
    const td = mintTaskDispatchId(digest)
    const ho = mintHandoffBundleId(digest)
    const tag = mintClassificationTagId(digest)
    const chunk = mintMemoryChunkId(digest)

    expect(art).toBe(`art_${digest.slice(0, 12)}`)
    expect(ws).toBe(`ws_very-long-workstream-slug-for-entropy-test_${digest.slice(0, 8)}`)
    expect(loop).toBe(`loop_${digest.slice(0, 12)}`)
    expect(turn).toBe(`turn_${digest.slice(0, 12)}`)
    expect(td).toBe(`td_${digest.slice(0, 12)}`)
    expect(ho).toBe(`ho_${digest.slice(0, 12)}`)
    expect(tag).toBe(`tag_${digest.slice(0, 12)}`)
    expect(chunk).toBe(`chunk_${digest.slice(0, 12)}`)

    expect(E4_ID_PREFIXES).toEqual(["art_", "ws_", "loop_", "turn_", "td_", "ho_", "tag_", "chunk_"])
    for (const id of [art, ws, loop, turn, td, ho, tag, chunk]) {
      expect(isE4ProgrammaticId(id)).toBe(true)
      expect(isProgrammaticId(id)).toBe(true)
    }

    expect(() => mintArtifactId("not-hex")).toThrow(ValidationError)
    expect(() => mintWorkstreamId("!!!", digest)).toThrow(ValidationError)

    const fakeGh = ["ghp_", "1234567890abcdef1234567890"].join("")
    const e4Payload = {
      artifact_id: art,
      workstream_id: ws,
      workflow_loop_id: loop,
      turn_anchor_id: turn,
      task_dispatch_id: td,
      handoff_id: ho,
      tag_id: tag,
      chunk_id: chunk,
      covered_digest: digest,
      semantic_hash: digest,
      tree_digest: digest,
      content_fingerprint: digest,
      contract_fingerprint: digest,
      summary: `Linked ${[art, ws, loop, turn, td, ho, tag, chunk].join(" ")} token=${fakeGh}`,
    }

    const scrubbed = scrubPortableRecord(e4Payload)
    expect(scrubbed.artifact_id).toBe(art)
    expect(scrubbed.workstream_id).toBe(ws)
    expect(scrubbed.covered_digest).toBe(digest)
    expect(scrubbed.semantic_hash).toBe(digest)
    expect(scrubbed.content_fingerprint).toBe(digest)
    for (const id of [art, ws, loop, turn, td, ho, tag, chunk]) {
      expect(scrubbed.summary).toContain(id)
    }
    expect(scrubbed.summary).not.toContain(fakeGh)
    expect(scrubbed.summary).toContain("[REDACTED:GITHUB_TOKEN]")
  })

  test("classifyLivingArtifact rejects noise pre-insert (null) and admits all 9 canonical families across gsd-core, breakdown-*, and nested modules", () => {
    const noisePaths = [
      ".audit/foo.md",
      ".audit/nested/report.md",
      ".planning/archive/bar.md",
      ".planning/archive/e2/SPEC.md",
      "milestone-archive.md",
      ".planning/milestone-archive.md",
      "notes/scratch.md",
      "docs/notes/meeting.md",
      "README.md",
      "packages/acp-contract/README.md",
      "CONTRIBUTING.md",
      "session-1.md",
      "session-cosmic.json",
      ".obsidian/workspace.json",
      "docs/random-scratch.md",
      "src/core/index.ts",
    ]
    for (const p of noisePaths) {
      expect(classifyLivingArtifact(p)).toBeNull()
    }

    const expectedFamilies: ReadonlyArray<readonly [string, string, boolean?]> = [
      // 1. constitution
      ["AGENTS.md", "constitution", false],
      ["CLAUDE.md", "constitution", false],
      ["src/daemon/AGENTS.md", "constitution", true],
      ["docs/agents/artifacts.md", "constitution", false],
      // 2. skeleton
      [".planning/PROJECT.md", "skeleton"],
      [".planning/ROADMAP.md", "skeleton"],
      [".planning/MILESTONES.md", "skeleton"],
      [".planning/STATE.md", "skeleton"],
      ["STRUCTURE.md", "skeleton"],
      // 3. domain_vocabulary
      ["GLOSSARY.md", "domain_vocabulary", false],
      ["GLOSSARY-MAP.md", "domain_vocabulary", false],
      ["src/store/GLOSSARY.md", "domain_vocabulary", true],
      // 4. architecture_decision
      [".planning/architecture/ADR-012-living-artifact.md", "architecture_decision"],
      [".planning/decisions.tsv", "architecture_decision"],
      ["docs/ways-of-work/plan/e4/arch.md", "architecture_decision"],
      [".planning/architecture/CODEBASE-DESIGN-E4.md", "architecture_decision"],
      [".planning/architecture/CONTROL-PLANE-BLUEPRINT.md", "architecture_decision"],
      // 5. product_breakdown
      ["docs/ways-of-work/plan/e4/epic.md", "product_breakdown"],
      ["docs/ways-of-work/plan/e4/atlas/prd.md", "product_breakdown"],
      [".planning/SPEC.md", "product_breakdown"],
      [".planning/UI-SPEC.md", "product_breakdown"],
      [".planning/AI-SPEC.md", "product_breakdown"],
      [".planning/phases/e4/e4-SPEC.md", "product_breakdown"],
      [".planning/phases/e4/UI-SPEC.md", "product_breakdown"],
      [".planning/phases/e4/e4-AI-SPEC.md", "product_breakdown"],
      // 6. execution_plan
      ["docs/ways-of-work/plan/e4/atlas/implementation-plan.md", "execution_plan"],
      [".planning/phases/e4/PLAN.md", "execution_plan"],
      [".planning/phases/e4/e4-01-PLAN.md", "execution_plan"],
      [".planning/plans/01-bootstrap.md", "execution_plan"],
      [".planning/phases/e4/TICKET-INDEX.md", "execution_plan"],
      // 7. ticket
      [".planning/phases/e4/tickets/E42-01.md", "ticket"],
      [".planning/phases/code-atlas-living-artifacts-and-ecosystem-ddl/tickets/E42-01-core-living-artifacts-doc-fact-and-eql-audit.md", "ticket"],
      // 8. discovery_research
      [".planning/wayfinder/map.md", "discovery_research"],
      [".planning/research/SUMMARY.md", "discovery_research"],
      [".planning/research/STACK.md", "discovery_research"],
      [".planning/research/RF-SUB-11-live-session-forensics.md", "discovery_research"],
      [".planning/codebase/STACK.md", "discovery_research"],
      [".planning/codebase/ARCHITECTURE.md", "discovery_research"],
      [".planning/phases/e4/e4-RESEARCH.md", "discovery_research"],
      [".planning/phases/e4/CONTEXT.md", "discovery_research"],
      // 9. quality_loop_artifact
      [".planning/phases/e4/e4-VALIDATION.md", "quality_loop_artifact"],
      [".planning/phases/e4/VALIDATION.md", "quality_loop_artifact"],
      [".planning/debug/phantom-runs.md", "quality_loop_artifact"],
      [".planning/phases/e4/e4-VERIFICATION.md", "quality_loop_artifact"],
      [".planning/phases/e4/VERIFICATION.md", "quality_loop_artifact"],
      [".planning/phases/e4/UAT.md", "quality_loop_artifact"],
      [".planning/phases/e4/e4-01-SUMMARY.md", "quality_loop_artifact"],
      [".planning/HANDOFF.md", "quality_loop_artifact"],
      [".planning/phases/e4/continue-here.md", "quality_loop_artifact"],
    ]

    for (const [relPath, family, requiresModuleBinding] of expectedFamilies) {
      const classified = classifyLivingArtifact(relPath)
      expect(classified).not.toBeNull()
      expect(classified!.family).toBe(family as never)
      if (requiresModuleBinding !== undefined) {
        expect(classified!.requiresModuleBinding).toBe(requiresModuleBinding)
      }
    }

    // Tier-1 ProjectArtifactContract custom inclusion & exclusion
    const custom = classifyLivingArtifact("docs/rfcs/RFC-001.md", {
      tier: "1_standardized",
      customFamilyPatterns: { architecture_decision: ["docs/rfcs/*.md"] },
      excludedPatterns: [".planning/wayfinder/draft-*"],
    })
    expect(custom?.family).toBe("architecture_decision")
    expect(custom?.tier).toBe("1_standardized")
    expect(
      classifyLivingArtifact(".planning/wayfinder/draft-scratch.md", {
        excludedPatterns: [".planning/wayfinder/draft-*"],
      }),
    ).toBeNull()
  })

  test("gradeDocFactVerdict & extractLivingArtifactMetadata verify code citations, covered_digest, github_issue_num, parent_ref & classification_tag facets", () => {
    const headPaths = new Set([
      "src/core/index.ts",
      "src/core/lib/ids.ts",
      "src/store/index.ts",
      "packages/acp-contract/index.ts",
      "test/core.test.ts",
    ])
    const headSymbols = new Set(["classifyLivingArtifact", "openControlPlaneStore"])

    expect(
      gradeDocFactVerdict(
        "Uses `src/core/index.ts:10`, `src/core/`, `packages/acp-contract/index.ts`, `bun test test/core.test.ts`, and `classifyLivingArtifact()`. Ignores template `.planning/phases/<slug>/SPEC.md`.",
        headPaths,
        headSymbols,
      ),
    ).toBe("GROUNDED")

    expect(
      gradeDocFactVerdict(
        "Touches `src/core/index.ts`, `src/store/index.ts`, and deleted `src/git-intel/lib/doc-scan.ts`.",
        headPaths,
      ),
    ).toBe("PARTIAL_DRIFT")

    expect(
      gradeDocFactVerdict(
        "Depends on `src/legacy/tui.tsx` and calls `removedTuiRenderer()`.",
        headPaths,
        headSymbols,
      ),
    ).toBe("CONTRADICTS_CODE")

    const ticketMd = [
      "---",
      "kind: ticket",
      "id: E42-01",
      "phase: code-atlas-living-artifacts-and-ecosystem-ddl",
      "spec_anchor: .planning/SPEC.md",
      "github_issue: 128",
      "covered_digest: " + "a".repeat(64),
      "labels: [ticket, phase:code-atlas-living-artifacts-and-ecosystem-ddl, ready-for-agent, loop:review]",
      "triage_role: ready-for-agent",
      "slices: [E4.2]",
      "requirements: [REQ-E4-05, REQ-E4-12]",
      "owner: executor",
      "skills: [tdd, code-review]",
      "---",
      "# E42-01: Living Artifacts",
    ].join("\n")

    const meta = extractLivingArtifactMetadata(
      ".planning/phases/code-atlas-living-artifacts-and-ecosystem-ddl/tickets/E42-01.md",
      ticketMd,
    )
    expect(meta.coveredDigest).toBe("a".repeat(64))
    expect(meta.githubIssueNum).toBe(128)
    expect(meta.parentRef).toBe(".planning/SPEC.md")
    expect(meta.tags).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ namespace: "github_label", value: "ticket" }),
        expect.objectContaining({
          namespace: "github_label",
          value: "phase:code-atlas-living-artifacts-and-ecosystem-ddl",
        }),
        expect.objectContaining({ namespace: "triage_role", value: "ready-for-agent" }),
        expect.objectContaining({ namespace: "loop_tag", value: "loop:review" }),
        expect.objectContaining({ namespace: "domain_facet", value: "E4.2" }),
        expect.objectContaining({ namespace: "domain_facet", value: "REQ-E4-05" }),
        expect.objectContaining({ namespace: "actor_role", value: "executor" }),
        expect.objectContaining({ namespace: "skill", value: "tdd" }),
      ]),
    )
  })

  test("ECOSYSTEM_QUALIFICATION_REGISTRY & evaluateEcosystemAuditReport enforce 25-object EQL-1..5 laws across stages", () => {
    expect(CANONICAL_E4_CONTROL_PLANE_OBJECTS).toHaveLength(24)
    expect(CANONICAL_E4_VECTOR_OBJECTS).toEqual(["memory_chunk"])
    expect(CANONICAL_E4_SCHEMA_OBJECTS).toHaveLength(25)
    expect(CANONICAL_E4_CONTROL_PLANE_OBJECTS).toContain("classification_tag")
    expect(CANONICAL_E4_CONTROL_PLANE_OBJECTS).toContain("living_artifact")
    expect(CANONICAL_E4_CONTROL_PLANE_OBJECTS).toContain("ecosystem_edge")
    expect(CANONICAL_E4_CONTROL_PLANE_OBJECTS).toContain("hivemind_fts")

    for (const name of CANONICAL_E4_SCHEMA_OBJECTS) {
      const spec = ECOSYSTEM_QUALIFICATION_REGISTRY[name]
      expect(spec).toBeDefined()
      expect(spec.hierarchyKey.length).toBeGreaterThan(0)
      expect(spec.crossLayerLinks.length).toBeGreaterThan(0)
      expect(spec.disclosureTiers.length).toBeGreaterThan(0)
      expect(spec.pipelineRole.length).toBeGreaterThan(0)
      expect(spec.activationTrigger.length).toBeGreaterThan(0)
      expect(spec.producers.length).toBeGreaterThan(0)
      expect(spec.consumers.length).toBeGreaterThan(0)
      expect(spec.temporalColumns.length).toBeGreaterThan(0)
      expect(spec.classificationIndexes.length).toBeGreaterThan(0)
    }

    const healthyLayer1Stats = Object.fromEntries(
      CANONICAL_E4_SCHEMA_OBJECTS.map((name) => [
        name,
        ECOSYSTEM_QUALIFICATION_REGISTRY[name].auditStage === "layer1"
          ? { rowCount: 2, producerObserved: true, consumerObserved: true }
          : { rowCount: 0, producerObserved: false, consumerObserved: false },
      ]),
    )

    const layer1Ok = evaluateEcosystemAuditReport(
      {
        controlPlaneObjects: [...CANONICAL_E4_CONTROL_PLANE_OBJECTS],
        vectorObjects: [...CANONICAL_E4_VECTOR_OBJECTS],
        foreignKeyViolations: [],
        queryPlans: [
          inspectQueryPlanText("living_artifact_family", [
            "SEARCH living_artifact USING INDEX idx_living_artifact_family (project_id=? AND artifact_family=?)",
          ]),
        ],
        objectStats: healthyLayer1Stats,
        userVersion: 4,
        autoVacuumMode: 2,
      },
      "layer1",
    )
    expect(layer1Ok.ok).toBe(true)
    expect(layer1Ok.missingObjects).toEqual([])
    expect(layer1Ok.runtimeViolations).toEqual([])

    // Same snapshot fails at full stage because Layer 2 & memory_chunk producers/consumers are not active
    const fullFail = evaluateEcosystemAuditReport(
      {
        controlPlaneObjects: [...CANONICAL_E4_CONTROL_PLANE_OBJECTS],
        vectorObjects: [...CANONICAL_E4_VECTOR_OBJECTS],
        foreignKeyViolations: [],
        queryPlans: [
          inspectQueryPlanText("bad_scan", ["SCAN living_artifact"]),
        ],
        objectStats: healthyLayer1Stats,
        userVersion: 4,
        autoVacuumMode: 2,
      },
      "full",
    )
    expect(fullFail.ok).toBe(false)
    expect(fullFail.runtimeViolations.some((v) => v.law === "EQL-5" && v.code === "UNINDEXED_SCAN")).toBe(true)
    expect(fullFail.runtimeViolations.some((v) => v.objectName === "memory_chunk")).toBe(true)

    // Missing object + FK violation fails even at layer1
    const brokenSchema = evaluateEcosystemAuditReport(
      {
        controlPlaneObjects: CANONICAL_E4_CONTROL_PLANE_OBJECTS.filter((o) => o !== "classification_tag"),
        vectorObjects: [],
        foreignKeyViolations: ["living_artifact row 1 -> missing parent"],
      },
      "layer1",
    )
    expect(brokenSchema.ok).toBe(false)
    expect(brokenSchema.missingObjects).toEqual(["classification_tag", "memory_chunk"])
    expect(brokenSchema.runtimeViolations.some((v) => v.law === "EQL-1" && v.code === "FOREIGN_KEY_VIOLATION")).toBe(
      true,
    )
  })
})

describe("E43-01 nested WorkflowLoop, 6-factor Staleness/Conflict, ambiguity-safe Namespace, 6-signal AutoSplit & evidence-first HandoffBundle", () => {
  test("workflow-loop.ts keeps OrchestrationPattern strictly orthogonal to WorkflowLoopKind (zero prose regex) and builds Macro->Meso->Micro trees", () => {
    // Structural detection ignores title prose like "Investigating /teamwork and /boost regressions"
    const researcherPattern = detectStructuralOrchestrationPattern({
      title: "Researching /teamwork and /boost failure modes",
      hostTypeName: null,
      subagentCount: 0,
      hasParentRun: true,
      invokedSkills: ["research"],
    })
    expect(researcherPattern).toBe("subagent")

    const teamworkPattern = detectStructuralOrchestrationPattern({
      title: "Implement E43",
      hostTypeName: "teamwork",
      subagentCount: 4,
      hasParentRun: false,
      invokedSkills: ["implement-spec"],
    })
    expect(teamworkPattern).toBe("teamwork")

    const swarmPattern = detectStructuralOrchestrationPattern({
      title: "Parallel audit",
      hostTypeName: null,
      subagentCount: 3,
      dispatchFanOut: 3,
      hasParentRun: false,
      invokedSkills: ["code-review"],
    })
    expect(swarmPattern).toBe("swarm")

    const tddLoop = classifyWorkflowLoop({
      title: "Researching /teamwork architecture",
      hostTypeName: "boost",
      subagentCount: 2,
      invokedSkills: ["tdd", "diagnosing-bugs"],
    })
    expect(tddLoop.orchestrationPattern).toBe("boost")
    expect(tddLoop.loopKind).toBe("tdd")
    expect(tddLoop.stage).toBe("implement")
    expect(tddLoop.intentClass).toBe("deep_debug")

    // Macro (0) -> Meso (1) -> Micro (2) tree + sequential preceding_loop_id chain
    const macro = createWorkflowLoopNode({
      projectId: "prj_hivemind_01234567",
      workstreamId: "ws_e4_01234567",
      loopKind: "delivery",
      orchestrationPattern: "teamwork",
      intentClass: "new_capability",
      stage: "implement",
      startedAt: 1000,
    })
    expect(macro.depth).toBe(0)
    expect(macro.rootLoopId).toBe(macro.workflowLoopId)

    const meso1 = createWorkflowLoopNode({
      projectId: "prj_hivemind_01234567",
      workstreamId: "ws_e4_01234567",
      parentLoop: macro,
      loopKind: "research",
      orchestrationPattern: "swarm",
      intentClass: "new_capability",
      stage: "research",
      iterationSeq: 1,
      startedAt: 1100,
    })
    expect(meso1.depth).toBe(1)
    expect(meso1.parentLoopId).toBe(macro.workflowLoopId)
    expect(meso1.rootLoopId).toBe(macro.workflowLoopId)

    const meso2 = linkPrecedingLoop(
      createWorkflowLoopNode({
        projectId: "prj_hivemind_01234567",
        workstreamId: "ws_e4_01234567",
        parentLoop: macro,
        loopKind: "implement",
        orchestrationPattern: "interactive",
        intentClass: "slice_implementation",
        stage: "implement",
        iterationSeq: 2,
        startedAt: 1500,
      }),
      meso1.workflowLoopId,
    )
    expect(meso2.precedingLoopId).toBe(meso1.workflowLoopId)

    const microTdd = createWorkflowLoopNode({
      projectId: "prj_hivemind_01234567",
      workstreamId: "ws_e4_01234567",
      parentLoop: meso2,
      loopKind: "tdd",
      orchestrationPattern: "subagent",
      intentClass: "slice_implementation",
      stage: "implement",
      iterationSeq: 1,
      startedAt: 1600,
    })
    expect(microTdd.depth).toBe(2)
    expect(microTdd.rootLoopId).toBe(macro.workflowLoopId)

    const tree = buildWorkflowLoopTree([microTdd, meso2, meso1, macro])
    expect(tree).toHaveLength(1)
    expect(tree[0]!.children).toHaveLength(2)
    expect(tree[0]!.children[1]!.children[0]!.node.workflowLoopId).toBe(microTdd.workflowLoopId)
    expect(flattenWorkflowLoopTree(tree).map((n) => n.workflowLoopId)).toEqual([
      macro.workflowLoopId,
      meso1.workflowLoopId,
      meso2.workflowLoopId,
      microTdd.workflowLoopId,
    ])
  })

  test("S8: assignWorkstreamNamespace filters repo stopwords and enforces δ_margin to mark bare 'continue' or ties as ambiguous", () => {
    const activeStreams = [
      {
        workstreamId: "ws_auth-oauth_11111111",
        slug: "auth-oauth-fix",
        title: "Fix OAuth callback token exchange in opencode sqlite adapter",
        stage: "implement" as const,
        lastActiveAt: 10_000_000,
        keywords: ["oauth", "callback", "token", "exchange", "opencode", "sqlite", "bug", "test"],
        citedPaths: ["src/observers/lib/opencode-db.ts"],
      },
      {
        workstreamId: "ws_atlas-ui_22222222",
        slug: "atlas-ui-cards",
        title: "Build workstream cards and opencode sqlite bug test telemetry",
        stage: "design" as const,
        lastActiveAt: 10_000_500,
        keywords: ["workstream", "cards", "telemetry", "opencode", "sqlite", "bug", "test"],
        citedPaths: ["src/surfaces/lib/gui/hub-tab.tsx"],
      },
    ]

    // 1. Bare "continue" with >= 2 active workstreams MUST return ambiguous (never silently mis-merge!)
    const bareContinue = assignWorkstreamNamespace({
      projectSlug: "hivemind-substrate",
      promptText: "continue",
      stage: "implement",
      nowMs: 10_001_000,
      activeWorkstreams: activeStreams,
    })
    expect(bareContinue.assignmentState).toBe("ambiguous")
    expect(bareContinue.workstreamId).toBeNull()
    expect(bareContinue.candidateWorkstreamIds).toEqual([
      "ws_atlas-ui_22222222",
      "ws_auth-oauth_11111111",
    ])
    expect(bareContinue.canonicalNamespace).toMatch(/^hivemind-substrate\/[a-z0-9-]+\/implement#\d{2}$/)

    // 2. Prompt sharing only repo stopwords ("opencode sqlite bug test") with >= 2 active workstreams MUST stay ambiguous
    const stopwordTie = assignWorkstreamNamespace({
      projectSlug: "hivemind-substrate",
      promptText: "fix the opencode sqlite bug test",
      stage: "implement",
      nowMs: 10_001_000,
      activeWorkstreams: activeStreams,
    })
    expect(stopwordTie.assignmentState).toBe("ambiguous")
    expect(stopwordTie.workstreamId).toBeNull()
    expect(stopwordTie.candidateWorkstreamIds).toHaveLength(2)

    // 3. Bare "continue" with EXACTLY 1 active workstream in <= 24h auto-attaches cleanly
    const singleStreamContinue = assignWorkstreamNamespace({
      projectSlug: "hivemind-substrate",
      promptText: "continue",
      stage: "implement",
      nowMs: 10_001_000,
      activeWorkstreams: [activeStreams[0]!],
      existingStageSequence: 1,
    })
    expect(singleStreamContinue.assignmentState).toBe("confirmed")
    expect(singleStreamContinue.workstreamId).toBe("ws_auth-oauth_11111111")
    expect(singleStreamContinue.canonicalNamespace).toBe("hivemind-substrate/auth-oauth-fix/implement#02")

    // 4. High-margin topic match ("oauth callback exchange") resolves unambiguously
    const strongTopic = assignWorkstreamNamespace({
      projectSlug: "hivemind-substrate",
      promptText: "debug oauth callback token exchange redirect",
      stage: "verify",
      nowMs: 10_001_000,
      activeWorkstreams: activeStreams,
      existingStageSequence: 2,
    })
    expect(strongTopic.assignmentState).toBe("confirmed")
    expect(strongTopic.workstreamId).toBe("ws_auth-oauth_11111111")
    expect(strongTopic.canonicalNamespace).toBe("hivemind-substrate/auth-oauth-fix/verify#03")
  })

  test("S12: evaluateMultiFactorStaleness handles semantic-anchor hashing, precedent invalidation, 4 conflict classes, and active-only rollup", () => {
    // Whitespace-only edit keeps identical semantic-anchor hash; REQ/ADR edit changes it
    const specBase = [
      "---",
      "id: SPEC-E4-01",
      "status: approved",
      "---",
      "# Spec",
      "- `REQ-E4-06`: assignWorkstreamNamespace must return ambiguous on ties.",
      "- `ADR-010`: 5-timestamp liveness.",
    ].join("\n")
    const specCosmetic = [
      "---",
      "id: SPEC-E4-01",
      "status:   approved  ",
      "---",
      "",
      "#   Spec  ",
      "   ",
      "-   `REQ-E4-06`:   assignWorkstreamNamespace   must return ambiguous on ties.  ",
      "- `ADR-010`: 5-timestamp liveness.",
      "",
    ].join("\r\n")
    const specSemanticChanged = specBase.replace("must return ambiguous on ties.", "auto-merges on ties.")

    expect(computeSemanticAnchorHash(specBase)).toBe(computeSemanticAnchorHash(specCosmetic))
    expect(computeSemanticAnchorHash(specSemanticChanged)).not.toBe(computeSemanticAnchorHash(specBase))

    // Upstream SPEC/ADR semantic-anchor change -> PARTIAL_DRIFT regardless of recent timestamps
    const upstreamDrift = evaluateMultiFactorStaleness({
      anchorHeadSha: "1111111111111111111111111111111111111111",
      currentHeadSha: "1111111111111111111111111111111111111111",
      upstreamArtifacts: [
        {
          artifactId: "art_spec00000001",
          relPath: ".planning/SPEC.md",
          recordedSemanticHash: computeSemanticAnchorHash(specBase),
          liveSemanticHash: computeSemanticAnchorHash(specSemanticChanged),
          factVerdict: "GROUNDED",
        },
      ],
    })
    expect(upstreamDrift.verdict).toBe("PARTIAL_DRIFT")
    expect(upstreamDrift.conflict).toBe("NONE")
    expect(upstreamDrift.factors.some((f) => f.factor === "structural_drift" && f.triggered)).toBe(true)

    // Cosmetic whitespace edit on upstream doc stays VALID
    const cosmeticNoDrift = evaluateMultiFactorStaleness({
      anchorHeadSha: "1111111111111111111111111111111111111111",
      currentHeadSha: "1111111111111111111111111111111111111111",
      upstreamArtifacts: [
        {
          artifactId: "art_spec00000001",
          relPath: ".planning/SPEC.md",
          recordedSemanticHash: computeSemanticAnchorHash(specBase),
          liveSemanticHash: computeSemanticAnchorHash(specCosmetic),
          factVerdict: "GROUNDED",
        },
      ],
    })
    expect(cosmeticNoDrift.verdict).toBe("VALID")

    // Failed precedent loop -> PRECEDENT_INVALIDATED + GATE_REGRESSION when claiming verified
    const precedentFail = evaluateMultiFactorStaleness({
      precedingLoopGateStatus: "failed",
      claimsVerified: true,
      fullGateFailed: true,
    })
    expect(precedentFail.verdict).toBe("PRECEDENT_INVALIDATED")
    expect(precedentFail.conflict).toBe("GATE_REGRESSION")

    // Concurrent writer overlap + decision contradiction + artifact code contradiction
    expect(
      evaluateMultiFactorStaleness({
        concurrentWriters: [
          { runId: "run_a_1", scopePaths: ["src/core/lib/staleness.ts"] },
          { runId: "run_b_2", scopePaths: ["src/core/lib/staleness.ts"] },
        ],
      }).conflict,
    ).toBe("CONCURRENT_WRITER_OVERLAP")

    expect(
      evaluateMultiFactorStaleness({
        decisionContradicted: true,
      }).conflict,
    ).toBe("DECISION_CONTRADICTION")

    expect(
      evaluateMultiFactorStaleness({
        upstreamArtifacts: [
          {
            artifactId: "art_doc1",
            relPath: ".planning/SPEC.md",
            recordedSemanticHash: "a",
            liveSemanticHash: "a",
            factVerdict: "CONTRADICTS_CODE",
          },
        ],
      }).conflict,
    ).toBe("ARTIFACT_CODE_CONTRADICTION")

    // Active-only project rollup MUST NOT be poisoned by finished historical runs
    const rollup = aggregateActiveProjectStaleness({
      runs: [
        { status: "completed", verdict: "BEHIND_CLEAN", conflict: "NONE" },
        { status: "idle", verdict: "PARTIAL_DRIFT", conflict: "CONCURRENT_WRITER_OVERLAP" },
        { status: "running", verdict: "VALID", conflict: "NONE" },
      ],
      workstreams: [
        { status: "done", verdict: "SUPERSEDED", conflict: "GATE_REGRESSION" },
        { status: "active", verdict: "VALID", conflict: "NONE" },
      ],
      artifactConflicts: [],
    })
    expect(rollup.verdict).toBe("VALID")
    expect(rollup.conflict).toBe("NONE")
    expect(rollup.activeEntityCount).toBe(2)
  })

  test("S6: evaluateStageBoundaryAutoSplit guards COMMIT_STAGE_CLOSED against mid-burst TDD: red / dirty tree and handles interactive vs AFK", () => {
    // Mid-burst TDD: red commit MUST NOT trigger COMMIT_STAGE_CLOSED
    const midBurstRed = evaluateStageBoundaryAutoSplit({
      repoName: "hivemind-substrate",
      goal: "Continue TDD wave",
      turnIdle: false,
      atomicCommitCount: 3,
      materialDirtyCount: 0,
      hasPassingGateReceipt: true,
      hasClosureSignal: false,
      hasMidBurstTddRed: true,
      mode: "afk",
    })
    expect(midBurstRed.activeSignals).not.toContain("COMMIT_STAGE_CLOSED")
    expect(midBurstRed.verdict).toBe("stay")
    expect(midBurstRed.autoFork).toBe(false)

    // Dirty tree also blocks COMMIT_STAGE_CLOSED
    const dirtyTree = evaluateStageBoundaryAutoSplit({
      repoName: "hivemind-substrate",
      goal: "Finish slice",
      turnIdle: true,
      atomicCommitCount: 1,
      materialDirtyCount: 2,
      hasPassingGateReceipt: true,
      hasClosureSignal: true,
    })
    expect(dirtyTree.activeSignals).not.toContain("COMMIT_STAGE_CLOSED")

    // Clean turn-idle closure after atomic commit + passing gate -> strong_split
    const closedInteractive = evaluateStageBoundaryAutoSplit({
      repoName: "hivemind-substrate",
      goal: "Start next ticket E43-02",
      turnIdle: true,
      atomicCommitCount: 1,
      materialDirtyCount: 0,
      hasPassingGateReceipt: true,
      hasClosureSignal: true,
      mode: "interactive",
    })
    expect(closedInteractive.verdict).toBe("strong_split")
    expect(closedInteractive.activeSignals).toContain("COMMIT_STAGE_CLOSED")
    expect(closedInteractive.autoFork).toBe(false)
    expect(closedInteractive.recommendedAction).toBe("suggest_pill")

    // Same closure with opt-in AFK mode -> autoFork=true
    const closedAfk = evaluateStageBoundaryAutoSplit({
      repoName: "hivemind-substrate",
      goal: "Start next ticket E43-02",
      turnIdle: true,
      atomicCommitCount: 1,
      materialDirtyCount: 0,
      hasPassingGateReceipt: true,
      hasClosureSignal: true,
      mode: "afk",
    })
    expect(closedAfk.verdict).toBe("strong_split")
    expect(closedAfk.autoFork).toBe(true)
    expect(closedAfk.recommendedAction).toBe("auto_fork")

    // STAGE_TRANSITION & INTENT_PIVOT & STALE_RESUMPTION(PRECEDENT_INVALIDATED)
    const stageTransition = evaluateStageBoundaryAutoSplit({
      repoName: "hivemind-substrate",
      goal: "Move to implement",
      majorLoopExitPassed: true,
      completedDeliverableCount: 2,
    })
    expect(stageTransition.activeSignals).toContain("STAGE_TRANSITION")
    expect(stageTransition.verdict).toBe("suggest_split")

    const rejectPivot = evaluateStageBoundaryAutoSplit({
      repoName: "hivemind-substrate",
      goal: "Reject E3 write-waiting premise",
      pivotKind: "reject",
      precedentInvalidated: true,
    })
    expect(rejectPivot.activeSignals).toEqual(["INTENT_PIVOT", "STALE_RESUMPTION"])
    expect(rejectPivot.verdict).toBe("strong_split")
  })

  test("S3: buildEvidenceFirstHandoffManifest budgets evidence (<= 800 tok) before appending 20 KB draftText once without sanitizeHumanText()", () => {
    const giantDraft = [
      "## New Refactor Instructions",
      "",
      "- Keep `src/core/index.ts` browser-safe",
      "- Do NOT lose [GOD FILE] or ses_original_999 if mentioned in user prose",
      "",
      "Detail: " + "architecture-detail ".repeat(1050), // > 20 KB
    ].join("\n")
    expect(giantDraft.length).toBeGreaterThan(20_000)

    const bundle = buildEvidenceFirstHandoffManifest({
      repoName: "hivemind-substrate",
      branch: "main",
      headSha: "983554b67d7b1111111111111111111111111111",
      workstreamNamespace: "hivemind-substrate/e4-control-plane/design#02",
      stageFrom: "design",
      stageTo: "implement",
      triggerSignal: "STAGE_TRANSITION",
      intentPivots: ["Pivoted from E3 write-waiting mirror to E4 dual-engine trajectory"],
      rejectedClaims: ["DO NOT RE-PROPOSE flat repo_doc table", "DO NOT RE-PROPOSE eager:true MCP"],
      deliverables: [
        {
          dispatchId: "td_0123456789ab",
          role: "researcher",
          modelRef: "anthropic/claude-sonnet-4",
          taskTitle: "Forensics audit RF-SUB-11",
          promptAnchor: "Inspect opencode.db and session-1.json failures",
          cardPath: "deliverables/run1_rf-sub-11.md",
          verdict: "passed",
        },
        {
          dispatchId: "td_abcdef012345",
          role: "reviewer",
          modelRef: "openai/gpt-5",
          taskTitle: "Code atlas verification",
          promptAnchor: "Verify blob_parse_cache isolation across worktrees",
          cardPath: "deliverables/run2_atlas.md",
          verdict: "passed",
        },
        {
          dispatchId: "td_fedcba987654",
          role: "executor",
          modelRef: "google/gemini-4-neon",
          taskTitle: "Draft schema DDL",
          promptAnchor: "Verify 25-object EQL-1..5 DDL",
          cardPath: "deliverables/run3_ddl.md",
          verdict: "passed",
        },
      ],
      recentCommits: ["feat(E4.2): Engine A blob-SHA Code Atlas (Ticket: E42-02)"],
      verifiedFiles: ["src/core/lib/living-artifacts.ts", "src/store/lib/ddl.ts"],
      unverifiedFiles: ["src/core/lib/handoff.ts"],
      attachments: [
        {
          sha256: "a".repeat(64),
          originalName: "screenshot-hub.png",
          durablePath: "~/.hivemind/projects/hivemind-substrate/attachments/" + "a".repeat(64) + ".png",
          mimeType: "image/png",
          bytes: 42_000,
        },
        {
          sha256: "b".repeat(64),
          originalName: "screenshot-setup.png",
          durablePath: "~/.hivemind/projects/hivemind-substrate/attachments/" + "b".repeat(64) + ".png",
          mimeType: "image/png",
          bytes: 38_000,
        },
        {
          sha256: "c".repeat(64),
          originalName: "screenshot-pill.png",
          durablePath: "~/.hivemind/projects/hivemind-substrate/attachments/" + "c".repeat(64) + ".png",
          mimeType: "image/png",
          bytes: 31_000,
        },
      ],
      draftText: giantDraft,
    })

    expect(bundle.transplantedForeignSessionId).toBe(false)
    expect(bundle.freshNativeTrajectory).toBe(true)
    expect(bundle.evidenceTokenEstimate).toBeLessThanOrEqual(800)

    // 20 KB draftText MUST NOT pop evidence!
    expect(bundle.deliverables).toHaveLength(3)
    expect(bundle.attachments).toHaveLength(3)
    expect(bundle.verifiedFiles).toEqual(["src/core/lib/living-artifacts.ts", "src/store/lib/ddl.ts"])
    expect(bundle.unverifiedFiles).toEqual(["src/core/lib/handoff.ts"])
    expect(bundle.rejectedClaims).toHaveLength(2)

    // Raw Markdown newlines & real IDs preserved (never flattened by sanitizeHumanText!)
    expect(bundle.manifestMarkdown).toContain("\n## Intent Pivot & Rejected-Ideas Spine\n")
    expect(bundle.manifestMarkdown).toContain("td_0123456789ab")
    expect(bundle.manifestMarkdown).toContain("screenshot-hub.png")

    // draftText is appended ONCE below the manifest fence and NOT duplicated
    const marker = "Detail: architecture-detail"
    const firstIdx = bundle.fullPromptMarkdown.indexOf(marker)
    const secondIdx = bundle.fullPromptMarkdown.indexOf(marker, firstIdx + 1)
    expect(firstIdx).toBeGreaterThan(bundle.manifestMarkdown.length)
    expect(secondIdx).toBe(-1)
    expect(bundle.manifestMarkdown).not.toContain(marker)
    expect(bundle.fullPromptMarkdown).toContain("## New Refactor Instructions\n\n- Keep `src/core/index.ts` browser-safe")
  })
})

describe("E44-01 src/core/lib/palace-ranker.ts: relevance-gated 4-signal RRF, trigrams & validity weighting", () => {
  test("exports theta_vec = 0.25 and computes symmetric identifier-aware charTrigramSimilarity", () => {
    expect(DEFAULT_VECTOR_RELEVANCE_FLOOR).toBe(0.25)
    expect(DEFAULT_TRIGRAM_RELEVANCE_FLOOR).toBeGreaterThan(0)
    expect(charTrigramSimilarity("", "anything")).toBe(0)
    expect(charTrigramSimilarity("duplicate permission ID", "duplicate permission ID")).toBe(1)

    const camelSim = charTrigramSimilarity("duplicate permission id", "duplicatePermissionId handler")
    const disjointSim = charTrigramSimilarity("duplicate permission id", "postgres migration vacuum")
    expect(camelSim).toBeGreaterThanOrEqual(DEFAULT_TRIGRAM_RELEVANCE_FLOOR)
    expect(disjointSim).toBeLessThan(DEFAULT_TRIGRAM_RELEVANCE_FLOOR)
    expect(charTrigramSimilarity("alpha beta", "beta gamma")).toBeCloseTo(
      charTrigramSimilarity("beta gamma", "alpha beta"),
      10,
    )
  })

  test("negative-proof relevance gate: zero-relevance graphHop=1 active-wing neighbor NEVER outranks exact cross-wing Tunnel hit", () => {
    const activeWing = "prj_substrate_11111111"
    const crossWing = "prj_steward_22222222"

    const hits = fusePalaceHybridScores({
      queryText: "duplicate permission ID bug in OpenCode",
      activeWingProjectId: activeWing,
      candidates: [
        {
          id: "art_noise_neighbor",
          entityKind: "living_artifact",
          entityId: "art_noise_neighbor",
          wingProjectId: activeWing,
          hall: "living_artifacts",
          title: "Unrelated styling theme note",
          text: "Color palette border radius padding CSS",
          vectorCosine: 0.12, // below theta_vec = 0.25
          bm25Score: 0,
          graphHop: 1, // direct active-wing neighbor!
          factVerdict: "GROUNDED",
          stalenessVerdict: "VALID",
        },
        {
          id: "pat_cross_wing_tunnel",
          entityKind: "learned_pattern",
          entityId: "pat_cross_wing_tunnel",
          wingProjectId: crossWing,
          hall: "decisions_patterns",
          title: "Fix duplicate permission ID race in OpenCode ACP bridge",
          text: "Deduplicate pending permission ID requests across reconnect",
          vectorCosine: 0.64,
          bm25Score: 8.5,
          isTunnel: true,
          tunnelKind: "tunnel_structural",
          tunnelScore: 0.92,
          factVerdict: "GROUNDED",
          stalenessVerdict: "VALID",
        },
      ],
    })

    expect(hits).toHaveLength(1)
    expect(hits[0]!.id).toBe("pat_cross_wing_tunnel")
    expect(hits[0]!.badges).toContain("CROSS_WING_TUNNEL")
    expect(hits[0]!.badges).toContain("TUNNEL_STRUCTURAL")
    expect(hits[0]!.passedRelevanceGate).toBe(true)
  })

  test("applies active-wing 1.05 tie-break, filters SUPERSEDED/PRECEDENT_INVALIDATED by default while retaining downranked CONTRADICTS_CODE, and includes all when includeHistory=true", () => {
    const activeWing = "prj_active_aaaaaaaa"
    const otherWing = "prj_other_bbbbbbbb"

    const baseCandidates = [
      {
        id: "hit_active",
        wingProjectId: activeWing,
        hall: "decisions_patterns" as const,
        title: "SQLite WAL busy timeout rule",
        vectorCosine: 0.7,
        bm25Score: 5.0,
        factVerdict: "GROUNDED" as const,
        stalenessVerdict: "VALID" as const,
      },
      {
        id: "hit_other",
        wingProjectId: otherWing,
        hall: "decisions_patterns" as const,
        title: "SQLite WAL busy timeout rule",
        vectorCosine: 0.7,
        bm25Score: 5.0,
        factVerdict: "GROUNDED" as const,
        stalenessVerdict: "VALID" as const,
      },
      {
        id: "hit_contradicts",
        wingProjectId: otherWing,
        hall: "living_artifacts" as const,
        title: "SQLite WAL busy timeout legacy spec",
        vectorCosine: 0.85,
        bm25Score: 9.0,
        factVerdict: "CONTRADICTS_CODE" as const,
        stalenessVerdict: "VALID" as const,
      },
      {
        id: "hit_superseded",
        wingProjectId: otherWing,
        hall: "loops_gates" as const,
        title: "SQLite WAL busy timeout old run",
        vectorCosine: 0.82,
        bm25Score: 8.5,
        validTo: 1_760_000_000_000,
        stalenessVerdict: "SUPERSEDED" as const,
      },
      {
        id: "hit_precedent_inv",
        wingProjectId: otherWing,
        hall: "loops_gates" as const,
        title: "SQLite WAL busy timeout failed loop",
        vectorCosine: 0.8,
        bm25Score: 7.5,
        stalenessVerdict: "PRECEDENT_INVALIDATED" as const,
      },
    ]

    const defaultHits = fusePalaceHybridScores({
      candidates: baseCandidates,
      activeWingProjectId: activeWing,
    })
    // Active healthy hits outrank downranked CONTRADICTS_CODE; SUPERSEDED & PRECEDENT_INVALIDATED stay hidden by default
    expect(defaultHits.map((h) => h.id)).toEqual(["hit_active", "hit_other", "hit_contradicts"])
    expect(defaultHits[0]!.validityGroundingWeight).toBeCloseTo(1.05, 5)
    expect(defaultHits[1]!.validityGroundingWeight).toBeCloseTo(1.0, 5)
    expect(defaultHits[2]!.validityGroundingWeight).toBeCloseTo(0.3, 5)
    expect(defaultHits[0]!.badges).toContain("ACTIVE_WING")
    expect(defaultHits[2]!.badges).toContain("CONTRADICTS_CODE")

    const historyHits = fusePalaceHybridScores({
      candidates: baseCandidates,
      activeWingProjectId: activeWing,
      includeHistory: true,
    })
    expect(historyHits).toHaveLength(5)
    // Healthy hits still outrank higher-vector contradicted/superseded hits!
    expect(historyHits[0]!.id).toBe("hit_active")
    expect(historyHits[1]!.id).toBe("hit_other")

    const contradictsHit = historyHits.find((h) => h.id === "hit_contradicts")!
    const supersededHit = historyHits.find((h) => h.id === "hit_superseded")!
    const precedentHit = historyHits.find((h) => h.id === "hit_precedent_inv")!

    expect(contradictsHit.validityGroundingWeight).toBeGreaterThanOrEqual(0.25)
    expect(contradictsHit.validityGroundingWeight).toBeLessThanOrEqual(0.4)
    expect(contradictsHit.badges).toContain("CONTRADICTS_CODE")

    expect(supersededHit.validityGroundingWeight).toBeGreaterThanOrEqual(0.25)
    expect(supersededHit.validityGroundingWeight).toBeLessThanOrEqual(0.4)
    expect(supersededHit.badges).toContain("SUPERSEDED")
    expect(supersededHit.badges).toContain("HISTORICAL")

    expect(precedentHit.validityGroundingWeight).toBeGreaterThanOrEqual(0.25)
    expect(precedentHit.validityGroundingWeight).toBeLessThanOrEqual(0.4)
    expect(precedentHit.badges).toContain("PRECEDENT_INVALIDATED")
  })
})

describe("E46-01 Core Trajectory Domain & Record Normalization (REQ-E4-13, REQ-E4-14)", () => {
  test("S15/S16: buildTrajectoryMentionNote preserves raw newlines, valid ComposerNote fields, and <= 250 tok budget without sanitizeHumanText flattening", () => {
    const note: TrajectoryMentionPayload = buildTrajectoryMentionNote("hivemind-substrate", {
      kind: "subagent",
      id: "td_0123456789ab",
      title: "Audit Steward auth boundary",
      sessionId: "ses_host_001",
      runId: "run_antigravity_0123456789ab",
      turnSeq: 3,
      role: "reviewer",
      harness: "antigravity",
      modelRef: "gemini-4-neon#xhigh",
      branch: "main",
      headSha: "057f190123456789012345678901234567890123",
      edgeKind: "foreign_bridge",
      files: ["src/core/lib/trajectory.ts", "src/surfaces/lib/gui/canvas-tab.tsx"],
      commitShas: ["057f190123456789012345678901234567890123"],
      summary: "Verified `export interface Foo {}` boundary.\n- Kept zero Node imports\n- Preserved multiline notes",
    })

    expect(note.type).toBe("note")
    expect(note.origin).toBe("hivemind-substrate")
    expect(note.commentID).toBe("hm-mention-subagent-td_0123456789ab")
    expect(note.comment).toBe("")
    expect(note.label).toContain("@")
    expect(note.title).toContain("Audit Steward auth boundary")
    expect(note.subtitle).toContain("main@057f190")
    expect(["sessions-stack", "branch", "task", "link"]).toContain(note.icon)
    // Raw newlines preserved (NEVER flattened by sanitizeHumanText!)
    expect(note.subject).toContain("\n")
    expect(note.subject.split("\n").length).toBeGreaterThanOrEqual(4)
    expect(note.subject).toContain("export interface Foo {}")
    expect(note.subject).toContain("src/core/lib/trajectory.ts")
    expect(note.subject).toContain("057f190")
    expect(estimateTokens(note.subject)).toBeLessThanOrEqual(250)

    // Oversized summary still respects <= 250 tok ceiling while preserving multi-line anchors
    const hugeNote = buildTrajectoryMentionNote("hivemind-substrate", {
      kind: "turn",
      id: "turn_0123456789ab",
      title: "Refactor control plane",
      sessionId: "ses_host_002",
      runId: "run_opencode_0123456789ab",
      turnSeq: 2,
      harness: "opencode",
      branch: "feat/canvas",
      headSha: "abcdef1234567890123456789012345678901234",
      files: ["src/core/lib/trajectory.ts"],
      summary: Array.from({ length: 40 }, (_, i) => `- Bullet ${i}: detailed trajectory rationale line`).join("\n"),
    })
    expect(hugeNote.subject).toContain("\n")
    expect(estimateTokens(hugeNote.subject)).toBeLessThanOrEqual(250)
  })

  test("S15/S16: computeTrajectoryCanvasLayout produces deterministic layered coordinates, +N collapse counts, expanded subagents, and blank-session canvas", () => {
    const sampleTrajectory: SessionTrajectory = {
      projectId: "prj_hivemind_12345678",
      sessionId: "ses_root_001",
      runId: "run_opencode_111111111111",
      opencodeSessionId: "ses_root_001",
      workstreamId: "ws_canvas_12345678",
      workstreamTitle: "Trajectory Canvas",
      assignmentState: "confirmed",
      candidateWorkstreamIds: ["ws_canvas_12345678"],
      title: "Build Session Trajectory Canvas",
      harness: "opencode",
      modelRef: "claude-opus-4",
      branch: "main",
      headSha: "057f190123456789012345678901234567890123",
      shortSha: "057f190",
      status: "idle",
      statusLabel: "Up to date",
      statusTone: "ok",
      startedAt: 1_765_000_000_000,
      endedAt: 1_765_000_120_000,
      durationMs: 120_000,
      touchedFiles: ["src/core/lib/trajectory.ts"],
      commits: [],
      totalSubagents: 2,
      turns: [
        {
          turnId: "turn_000000000001",
          runId: "run_opencode_111111111111",
          turnSeq: 1,
          startedAt: 1_765_000_000_000,
          endedAt: 1_765_000_060_000,
          durationMs: 60_000,
          pivotKind: "initial",
          intentClass: "new_capability",
          promptHeadline: "Design pure trajectory layout",
          inputPrompt: "Design pure trajectory layout in src/core/lib/trajectory.ts",
          assistantOutcomeSummary: "Implemented pure SVG layout",
          agentLabel: "orchestrator",
          harness: "opencode",
          loopKind: "implement",
          loopStatus: "passed",
          loops: [],
          commits: [],
          touchedFiles: ["src/core/lib/trajectory.ts"],
          counts: { commits: 0, files: 1, subagents: 2 },
          subagents: [
            {
              dispatchId: "td_000000000001",
              childRunId: "run_opencode_222222222222",
              parentRunId: "run_opencode_111111111111",
              turnSeq: 1,
              role: "researcher",
              harness: "opencode",
              modelRef: "gemini-4-neon",
              title: "Inspect GUI host APIs",
              status: "completed",
              inputPrompt: "Read host-apis.d.ts",
              outputSummary: "Verified ComposerNote",
              touchedFiles: ["src/surfaces/gui.tsx"],
              commitShas: [],
              deliverableCardPath: null,
              startedAt: 1_765_000_010_000,
              endedAt: 1_765_000_030_000,
              durationMs: 20_000,
            },
            {
              dispatchId: "td_000000000002",
              childRunId: "run_opencode_333333333333",
              parentRunId: "run_opencode_111111111111",
              turnSeq: 1,
              role: "reviewer",
              harness: "antigravity",
              modelRef: "gemini-4-neon",
              title: "Review pure core",
              status: "completed",
              inputPrompt: "Verify browser safety",
              outputSummary: "0 node imports",
              touchedFiles: ["src/core/lib/trajectory.ts"],
              commitShas: [],
              deliverableCardPath: null,
              startedAt: 1_765_000_035_000,
              endedAt: 1_765_000_055_000,
              durationMs: 20_000,
            },
          ],
        },
      ],
      relatedRuns: [
        {
          runId: "run_antigravity_444444444444",
          opencodeSessionId: null,
          title: "Antigravity parallel audit",
          harness: "antigravity",
          modelRef: "gemini-4-neon",
          branch: "main",
          headSha: "057f190123456789012345678901234567890123",
          status: "completed",
          edgeKind: "edited_same_files",
          edgeLabel: formatTrajectoryEdgeLabel("edited_same_files"),
          sharedTargets: ["src/core/lib/trajectory.ts"],
          startedAt: 1_765_000_005_000,
          endedAt: 1_765_000_050_000,
          durationMs: 45_000,
          summary: "Edited trajectory domain types",
        },
      ],
    }

    // Default collapsed: parent session + turn + related cross-harness run; subagents collapsed under turn (+2)
    const collapsed: TrajectoryCanvasGraph = computeTrajectoryCanvasLayout(sampleTrajectory)
    const collapsedRepeat = computeTrajectoryCanvasLayout(sampleTrajectory)
    expect(collapsed).toEqual(collapsedRepeat)
    expect(collapsed.anchorId).toBe("session:run_opencode_111111111111")
    expect(collapsed.width).toBeGreaterThan(0)
    expect(collapsed.height).toBeGreaterThan(0)

    const turnNode = collapsed.nodes.find((n) => n.kind === "turn")!
    expect(turnNode).toBeDefined()
    expect(turnNode.collapsed).toBe(true)
    expect(turnNode.hiddenChildCount).toBe(2)
    expect(collapsed.nodes.filter((n) => n.kind === "subagent")).toHaveLength(0)

    const relatedEdge = collapsed.edges.find((e) => e.kind === "edited_same_files")!
    expect(relatedEdge).toBeDefined()
    expect(relatedEdge.label).toBe("edited same files")

    // Expanding the turn reveals both nested subagents with deterministic non-overlapping coordinates
    const expanded = computeTrajectoryCanvasLayout(sampleTrajectory, [turnNode.id])
    const subNodes = expanded.nodes.filter((n) => n.kind === "subagent")
    expect(subNodes).toHaveLength(2)
    expect(subNodes[0]!.x).toBeGreaterThan(turnNode.x)
    expect(subNodes[0]!.y).not.toBe(subNodes[1]!.y)
    const expandedTurn = expanded.nodes.find((n) => n.id === turnNode.id)!
    expect(expandedTurn.collapsed).toBe(false)
    expect(expandedTurn.hiddenChildCount).toBe(0)

    // Blank session mode anchors on repo_root + recent human sessions
    const recent: RecentHumanSessionSummary[] = [
      {
        runId: "run_opencode_999999999999",
        sessionId: "ses_recent_1",
        opencodeSessionId: "ses_recent_1",
        title: "Harden SQLite FTS",
        harness: "opencode",
        modelRef: "claude-opus-4",
        branch: "main",
        headSha: "057f190123456789012345678901234567890123",
        moduleScope: "src/store",
        stage: "implement",
        workstreamId: "ws_fts_12345678",
        workstreamTitle: "SQLite FTS",
        tickets: ["E46-02"],
        verificationStatus: "Verified @ 057f190",
        verificationTone: "ok",
        status: "idle",
        startedAt: 1_765_000_000_000,
        endedAt: 1_765_000_090_000,
        durationMs: 90_000,
        turnCount: 3,
        subagentCount: 1,
        commitCount: 2,
        summary: "Added composite commit time index",
        touchedFiles: ["src/store/lib/ddl.ts"],
      },
    ]
    const blankCanvas = computeTrajectoryCanvasLayout(null, [], recent, "hivemind-substrate")
    const blankState: BlankSessionTrajectoryState = {
      ok: true,
      state: "blank",
      project_id: "prj_hivemind_12345678",
      session_id: "ses_blank_001",
      trajectory: null,
      pulse: {
        repoName: "hivemind-substrate",
        branch: "main",
        headSha: "057f190123456789012345678901234567890123",
        shortSha: "057f190",
        verificationLabel: "Verified @ 057f190",
        verificationTone: "ok",
        materialDirtyCount: 0,
        activeRunCount: 0,
      },
      recent_sessions: recent,
      canvas: blankCanvas,
    }
    expect(blankState.canvas.nodes.some((n) => n.kind === "repo_root")).toBe(true)
    expect(blankState.canvas.nodes.some((n) => n.kind === "session" && n.opencodeSessionId === "ses_recent_1")).toBe(true)
  })

  test("S15/S16: isHumanTopLevelSession filters depth > 0, parent_run_id != null, subagent prompts, 'what next?', and bare UUID titles", () => {
    expect(isHumanTopLevelSession({ depth: 0, parent_run_id: null, title: "Fix OAuth token refresh flow" })).toBe(true)
    expect(isHumanTopLevelSession({ depth: 1, parent_run_id: null, title: "Fix OAuth token refresh flow" })).toBe(false)
    expect(isHumanTopLevelSession({ depth: 0, parent_run_id: "run_opencode_123456789012", title: "Fix OAuth token refresh flow" })).toBe(false)
    expect(isHumanTopLevelSession({ depth: 0, parent_run_id: null, title: "You are a subagent spawned for another phase" })).toBe(false)
    expect(isHumanTopLevelSession({ depth: 0, parent_run_id: null, title: "what next?" })).toBe(false)
    expect(isHumanTopLevelSession({ depth: 0, parent_run_id: null, title: "550e8400-e29b-41d4-a716-446655440000" })).toBe(false)
    expect(isHumanTopLevelSession({ depth: 0, parent_run_id: null, title: "ses_019abcdef12345" })).toBe(false)
    expect(isHumanTopLevelSession({ depth: 0, parent_run_id: null, title: "   " })).toBe(false)
  })

  test("S19: normalizeRecordRequest unifies all 4 drifted hivemind_record fields plus --workstream parity", () => {
    // 1. decision/retro scope: "loop"
    const dec = normalizeRecordRequest({
      repo: ".",
      kind: "decision",
      workstream: "ws_alpha_12345678",
      payload: { summary: "Use deterministic layout", scope: "loop", target_ref: "src/core/lib/trajectory.ts" },
    })
    expect(dec.kind).toBe("decision")
    expect(dec.workstreamId).toBe("ws_alpha_12345678")
    if (dec.kind === "decision") {
      expect(dec.scope).toBe("loop")
    }

    // 2. loop_gate.gate_status + evidence_ref (matches mcp-schemas.ts)
    const gate = normalizeRecordRequest({
      repo: ".",
      kind: "loop_gate",
      payload: { workflow_loop_id: "loop_0123456789ab", gate_status: "passed", evidence_ref: "rcpt_0123456789ab" },
    })
    expect(gate.kind).toBe("loop_gate")
    if (gate.kind === "loop_gate") {
      expect(gate.workflowLoopId).toBe("loop_0123456789ab")
      expect(gate.gateStatus).toBe("passed")
      expect(gate.evidenceRef).toBe("rcpt_0123456789ab")
    }

    // 3. workstream_reassign.to_workstream_id + from_workstream_id
    const reassign = normalizeRecordRequest({
      repo: ".",
      kind: "workstream_reassign",
      payload: {
        run_id: "run_opencode_0123456789ab",
        to_workstream_id: "ws_target_12345678",
        from_workstream_id: "ws_old_87654321",
      },
    })
    expect(reassign.kind).toBe("workstream_reassign")
    if (reassign.kind === "workstream_reassign") {
      expect(reassign.runId).toBe("run_opencode_0123456789ab")
      expect(reassign.toWorkstreamId).toBe("ws_target_12345678")
      expect(reassign.fromWorkstreamId).toBe("ws_old_87654321")
    }

    // 4. workflow_init.target_modules
    const wfInit = normalizeRecordRequest({
      repo: ".",
      kind: "workflow_init",
      payload: { workflow_contract_tier: "1_standardized", target_modules: ["src/core", "src/store", "src/core"] },
    })
    expect(wfInit.kind).toBe("workflow_init")
    if (wfInit.kind === "workflow_init") {
      expect(wfInit.workflowContractTier).toBe("1_standardized")
      expect(wfInit.targetModules).toEqual(["src/core", "src/store"])
    }

    // Rejects invalid scope loudly
    expect(() =>
      normalizeRecordRequest({
        repo: ".",
        kind: "decision",
        payload: { summary: "Bad scope", scope: "planet" },
      }),
    ).toThrow(ValidationError)
  })
})

describe("E46-01 Sanitizer, Noise, Living Artifacts & Palace Ranker Truth (REQ-E4-14)", () => {
  test("sanitizeHumanText preserves 'interface ', sanitizeHumanMarkdown preserves newlines/code fences while scrubbing leaks, and classifyHumanStatusTone maps combined conflicts to error", () => {
    expect(sanitizeHumanText("export interface Foo { id: string }")).toBe("export interface Foo { id: string }")

    const mdInput = [
      "## Trajectory Drift Summary",
      "",
      "- Checked ses_abc123456 on [GOD FILE] module",
      "- Kept `export interface Foo {}` intact",
      "",
      "```ts",
      "export interface Bar {",
      "  readonly id: string",
      "}",
      "```",
    ].join("\n")
    const mdOut = sanitizeHumanMarkdown(mdInput)
    expect(mdOut).toContain("## Trajectory Drift Summary\n")
    expect(mdOut).toContain("- Checked active session on large module module")
    expect(mdOut).toContain("```ts\nexport interface Bar {\n  readonly id: string\n}\n```")
    expect(mdOut).not.toContain("ses_abc123456")
    expect(mdOut).not.toContain("GOD FILE")

    expect(classifyHumanStatusTone("Precedent invalidated · Conflict: verification gate regression")).toBe("error")
    expect(classifyHumanStatusTone("Conflict: specification contradicts code")).toBe("error")
    expect(classifyHumanStatusTone("Contradicts code")).toBe("error")
    expect(classifyHumanStatusTone("Timed out")).toBe("error")
    expect(classifyHumanStatusTone("Drifted")).toBe("warn")
    expect(classifyHumanStatusTone("Stale (new edits/commits)")).toBe("warn")
    expect(classifyHumanStatusTone("Up to date")).toBe("ok")
    expect(classifyHumanStatusTone("Verified @ 057f190")).toBe("ok")
    expect(classifyHumanStatusTone("No receipt")).toBe("neutral")
  })

  test("S17: noise.ts & living-artifacts.ts exclude .agents/**, skills/**, harness dotfiles, temp dirs, *-FORMAT.md, and stop branding historical ADRs or 1/1 absences CONTRADICTS_CODE", () => {
    expect(isExcludedNoisePath(".agents/skills/domain-modeling/ADR-FORMAT.md")).toBe(true)
    expect(isExcludedNoisePath("/private/var/folders/ab/cd/T/desk-gate3/file.ts")).toBe(true)

    expect(isExcludedRepoRootPath("/Users/alice/.agents")).toBe(true)
    expect(isExcludedRepoRootPath("~/.agents")).toBe(true)
    expect(isExcludedRepoRootPath("/tmp/hm-test-repo")).toBe(true)
    expect(isExcludedRepoRootPath("/private/var/folders/xx/yy/T/.desk-gate3-cold.1234")).toBe(true)
    expect(isExcludedRepoRootPath("/Users/alice/projects/hivemind-substrate")).toBe(false)

    // Skill templates and *-FORMAT.md MUST NEVER be admitted as LivingArtifacts
    expect(classifyLivingArtifact(".agents/skills/domain-modeling/ADR-FORMAT.md")).toBeNull()
    expect(classifyLivingArtifact("skills/domain-modeling/ADR-FORMAT.md")).toBeNull()
    expect(classifyLivingArtifact("skills/hivemind-project-init/SKILL.md")).toBeNull()
    expect(classifyLivingArtifact("docs/ADR-FORMAT.md")).toBeNull()
    expect(classifyLivingArtifact(".planning/architecture/SPEC-TEMPLATE.md")).toBeNull()
    // Real project ADR stays admitted
    expect(classifyLivingArtifact(".planning/architecture/ADR-014-canvas.md")?.family).toBe("architecture_decision")

    const headPaths = new Set(["src/core/index.ts", "src/store/index.ts"])
    const headSymbols = new Set(["openControlPlaneStore"])

    // 1/1 absence MUST grade PARTIAL_DRIFT, never CONTRADICTS_CODE
    expect(gradeDocFactVerdict("Historically referenced `src/legacy/removed.ts`.", headPaths, headSymbols)).toBe(
      "PARTIAL_DRIFT",
    )

    // Historical accepted ADR mentioning retired legacy paths (> 50% absent) MUST grade PARTIAL_DRIFT, never CONTRADICTS_CODE
    const historicalAdr = [
      "---",
      "id: ADR-001",
      "kind: adr",
      "status: accepted",
      "---",
      "# ADR-001: Retire E1 Archive",
      "",
      "Replaces `src/legacy/valve.ts`, `src/legacy/repomap.ts`, and `WorkingSetValve()` while keeping `src/core/index.ts`.",
    ].join("\n")
    expect(gradeDocFactVerdict(historicalAdr, headPaths, headSymbols)).toBe("PARTIAL_DRIFT")
  })

  test("S17/S19: palace-ranker exports theta_vec_fallback = 0.20 and retains downranked CONTRADICTS_CODE hits in default search", () => {
    expect(theta_vec_fallback).toBe(0.2)
    expect(DEFAULT_VECTOR_RELEVANCE_FLOOR).toBe(0.25)
    expect(resolveVectorRelevanceFloor("fallback:local-dense-384")).toBe(0.2)
    expect(resolveVectorRelevanceFloor("onnx:all-MiniLM-L6-v2-int8")).toBe(0.25)

    // Fallback embedder uses theta_vec_fallback = 0.20 (accepts 0.22), while ONNX uses 0.25 (rejects 0.22)
    const fallbackCandidate = {
      id: "art_fallback_hit",
      wingProjectId: "prj_a",
      hall: "living_artifacts" as const,
      title: "Architecture rationale",
      vectorCosine: 0.22,
      factVerdict: "GROUNDED" as const,
    }
    expect(
      fusePalaceHybridScores({
        candidates: [fallbackCandidate],
        embedModel: "fallback:local-dense-384",
      }).map((h) => h.id),
    ).toEqual(["art_fallback_hit"])
    expect(
      fusePalaceHybridScores({
        candidates: [fallbackCandidate],
        embedModel: "onnx:all-MiniLM-L6-v2-int8",
      }),
    ).toEqual([])

    // CONTRADICTS_CODE active ADR is NOT hidden from default search; it is downranked & badged cleanly
    const defaultHits = fusePalaceHybridScores({
      candidates: [
        {
          id: "art_grounded",
          wingProjectId: "prj_a",
          hall: "living_artifacts",
          title: "SQLite WAL policy",
          vectorCosine: 0.65,
          bm25Score: 4.0,
          factVerdict: "GROUNDED",
          stalenessVerdict: "VALID",
        },
        {
          id: "art_adr_contradicts",
          wingProjectId: "prj_a",
          hall: "living_artifacts",
          title: "SQLite WAL ADR-001",
          vectorCosine: 0.85,
          bm25Score: 8.0,
          factVerdict: "CONTRADICTS_CODE",
          stalenessVerdict: "VALID",
        },
        {
          id: "art_superseded",
          wingProjectId: "prj_a",
          hall: "living_artifacts",
          title: "SQLite WAL superseded",
          vectorCosine: 0.9,
          bm25Score: 9.0,
          validTo: 1_760_000_000_000,
          stalenessVerdict: "SUPERSEDED",
        },
      ],
      activeWingProjectId: "prj_a",
      includeHistory: false,
    })
    expect(defaultHits.map((h) => h.id)).toEqual(["art_grounded", "art_adr_contradicts"])
    expect(defaultHits[1]!.badges).toContain("CONTRADICTS_CODE")
    expect(defaultHits[1]!.score).toBeLessThan(defaultHits[0]!.score)
  })
})

describe("E46-01 Closeout, AutoSplit, Workstream-NS, Plain-NL MCP Schemas & Ecosystem Audit (REQ-E4-14)", () => {
  test("S18: closeout.ts performs quote-aware splitting, strips redirections, and rejects non-test segments so 'bun run typecheck; echo ok' is never full_gate", () => {
    expect(classifyTestCommandScope("bun run typecheck; echo ok")).toBe("typecheck")
    expect(classifyTestCommandScope("bun run lint:boundaries && echo done")).toBe("lint")
    expect(classifyTestCommandScope("cd /repo && bun test > /private/var/folders/x/g3d.log 2>&1")).toBe("suite_test")
    expect(classifyTestCommandScope("bun test | tail -n 20")).toBe("suite_test")

    expect(classifyTestCommandScopeOrNull('git commit -m "fix; bun test"')).toBeNull()
    expect(classifyTestCommandScopeOrNull("echo ok")).toBeNull()
    expect(classifyTestCommandScopeOrNull("cd /tmp && ls -la")).toBeNull()
    expect(classifyTestCommandScopeOrNull("bun run typecheck; echo ok")).toBe("typecheck")
    expect(classifyTestCommandScopeOrNull("bun run typecheck && bun test > /tmp/out.log 2>&1")).toBe("full_gate")
  })

  test("autosplit.ts excludes English slash pairs (CI/CD, read/write, input/output, pass/fail, and/or) from file-path targets", () => {
    const proseOnly = evaluateStageBoundaryAutoSplit({
      goal: "Discuss CI/CD read/write and input/output pass/fail checks and/or UI/UX polish",
      draftText:
        "Let's tighten CI/CD read/write caching, verify input/output pass/fail handling and/or client/server sync/async retries.",
      sessionAndCochangePaths: ["src/core/lib/autosplit.ts"],
    })
    expect(proseOnly.verdict).toBe("stay")
    expect(proseOnly.activeSignals).toEqual([])

    const legacyProseOnly = evaluateAutoSplit({
      goal: "Discuss CI/CD read/write",
      draftText: "Review CI/CD, read/write, input/output, pass/fail, and/or yes/no options at https://example.com/a/b",
      sessionAndCochangePaths: ["src/core/lib/autosplit.ts"],
    })
    expect(legacyProseOnly.verdict).toBe("stay")
    expect(legacyProseOnly.activeSignals).toEqual([])

    // Real repo paths still trigger INTENT_PIVOT when disjoint
    const realPivot = evaluateStageBoundaryAutoSplit({
      goal: "Touch billing module",
      draftText: "Update src/billing/invoice.ts and packages/payments/charge.ts",
      sessionAndCochangePaths: ["src/core/lib/autosplit.ts"],
    })
    expect(realPivot.activeSignals).toContain("INTENT_PIVOT")
  })

  test("S17: workstream-ns.ts clamps invalid started_at epochs (Jan 1 2001 / future skew) and blocks subagent/noise workstream minting", () => {
    const now = Date.UTC(2026, 11, 7, 12, 0, 0)
    // Jan 1, 2001 (978307200000) MUST be clamped to fallback!
    expect(clampValidEpochMs(978_307_200_000, now - 60_000, now)).toBe(now - 60_000)
    // Future skew (+30 days) MUST be clamped to fallback!
    expect(clampValidEpochMs(now + 30 * 86_400_000, now - 10_000, now)).toBe(now - 10_000)
    // Valid recent epoch passes untouched
    expect(clampValidEpochMs(now - 3_600_000, now, now)).toBe(now - 3_600_000)

    const span = clampLifecycleSpan({ startedAt: 978_307_200_000, endedAt: now, fallbackMs: now - 30_000, nowMs: now })
    expect(span.startedAt).toBe(now - 30_000)
    expect(span.durationMs).toBe(30_000)

    expect(shouldMintWorkstreamForRun({ depth: 0, parentRunId: null, promptText: "Implement canvas pan and zoom" })).toBe(true)
    expect(shouldMintWorkstreamForRun({ depth: 1, parentRunId: null, promptText: "Implement canvas pan and zoom" })).toBe(false)
    expect(shouldMintWorkstreamForRun({ depth: 0, parentRunId: null, promptText: "what next?" })).toBe(false)

    // Subagent or noise prompt MUST NOT mint a new workstream
    const subagentAttempt = assignWorkstreamNamespace({
      projectSlug: "hivemind-substrate",
      promptText: "You are a subagent spawned for another phase",
      stage: "implement",
      depth: 1,
      parentRunId: "run_opencode_111111111111",
      nowMs: now,
      activeWorkstreams: [],
    })
    expect(subagentAttempt.isNewWorkstream).toBe(false)
    expect(subagentAttempt.workstreamId).toBeNull()

    const noiseAttempt = assignWorkstreamNamespace({
      projectSlug: "hivemind-substrate",
      promptText: "what next?",
      stage: "intake",
      nowMs: now,
      activeWorkstreams: [],
    })
    expect(noiseAttempt.isNewWorkstream).toBe(false)
    expect(noiseAttempt.workstreamId).toBeNull()
  })

  test("S19: mcp-schemas.ts uses plain natural English (zero Palace/Stage/Tier jargon), guides repo='.', locks 4 hivemind_record fields, and emits zero eager/alwaysLoad flags", () => {
    const bannedJargonRe = /\b(?:Palace\s+(?:Wing|Room|Hall)s?|Stage\s+A\+B|Tier\s+0\s*->\s*Tier\s+1|L0\/L1|4-signal\s+relevance-gated)\b/i
    for (const def of MCP_TOOL_DEFINITIONS) {
      expect(def.description).not.toMatch(bannedJargonRe)
      expect(def._meta).toBeUndefined()
      expect((def as unknown as Record<string, unknown>).eager).toBeUndefined()
      const props = (def.inputSchema as { properties?: Record<string, { description?: string }> }).properties ?? {}
      for (const prop of Object.values(props)) {
        if (prop.description) {
          expect(prop.description).not.toMatch(bannedJargonRe)
        }
      }
    }
    const orientRepoDesc = String(
      ((MCP_TOOL_DEFINITIONS[0]?.inputSchema as { properties?: Record<string, { description?: string }> })?.properties?.repo?.description) ?? "",
    )
    expect(orientRepoDesc).toContain(".")

    const recordDef = MCP_TOOL_DEFINITIONS.find((t) => t.name === "hivemind_record")!
    const payloadProps = (
      (recordDef.inputSchema as { properties?: { payload?: { properties?: Record<string, Record<string, unknown>> } } })
        .properties?.payload?.properties ?? {}
    )
    expect(payloadProps.scope?.enum).toEqual(["project", "module", "harness", "loop"])
    expect(payloadProps.gate_status?.type).toBe("string")
    expect(payloadProps.to_workstream_id?.type).toBe("string")
    expect(payloadProps.target_modules?.type).toBe("array")
  })

  test("S19: ecosystem-audit.ts declares idx_commit_batch_project_time(project_id, committed_at DESC) and removes the false living-artifacts producer claim on retrospective_note", () => {
    const commitSpec = ECOSYSTEM_QUALIFICATION_REGISTRY.commit_batch
    expect(commitSpec.classificationIndexes).toContain("idx_commit_batch_project_time(project_id, committed_at DESC)")
    expect(commitSpec.hierarchyKey).toContain("committed_at DESC")

    const retroSpec = ECOSYSTEM_QUALIFICATION_REGISTRY.retrospective_note
    expect(retroSpec.producers).not.toContain("git-intel:living-artifacts")
    expect(retroSpec.producers).toContain("daemon:record-ops")
    expect(retroSpec.producers).toContain("git-intel:stage-b-ingest")
  })
})

describe("E46-01 Consolidated Remediation Regressions (Review Round 1)", () => {
  test("record-normalize.ts enforces DDL gate enums, object input guard, strict string lists, finite exit_code, enum type checks, and loop_gate target", () => {
    // Non-object / array input throws ValidationError instead of TypeError
    expect(() => normalizeRecordRequest(null as unknown as Parameters<typeof normalizeRecordRequest>[0])).toThrow(ValidationError)
    expect(() => normalizeRecordRequest([] as unknown as Parameters<typeof normalizeRecordRequest>[0])).toThrow(ValidationError)

    // Illegal non-DDL loop_gate statuses MUST throw ValidationError
    for (const illegalExit of ["superseded", "abandoned"]) {
      expect(() =>
        normalizeRecordRequest({
          repo: ".",
          kind: "loop_gate",
          payload: { workflow_loop_id: "loop_1234567890ab", gate_status: illegalExit },
        }),
      ).toThrow(ValidationError)
    }
    for (const illegalPre of ["not_required", "bypassed"]) {
      expect(() =>
        normalizeRecordRequest({
          repo: ".",
          kind: "loop_gate",
          payload: { workflow_loop_id: "loop_1234567890ab", preflight_gate_status: illegalPre },
        }),
      ).toThrow(ValidationError)
    }

    // loop_gate requires at least one target (workflowLoopId || runId || workstreamId)
    expect(() =>
      normalizeRecordRequest({
        repo: ".",
        kind: "loop_gate",
        payload: { gate_status: "passed" },
      }),
    ).toThrow(ValidationError)

    // loop_gate succeeds with workstream_id or run_id target even without workflow_loop_id
    const gateByWs = normalizeRecordRequest({
      repo: ".",
      kind: "loop_gate",
      workstream_id: "ws_alpha_12345678",
      payload: { gate_status: "uat_pending", preflight_gate_status: "waived" },
    })
    expect(gateByWs.kind).toBe("loop_gate")
    if (gateByWs.kind === "loop_gate") {
      expect(gateByWs.gateStatus).toBe("uat_pending")
      expect(gateByWs.preflightGateStatus).toBe("waived")
    }

    // Non-finite or non-number exit_code MUST throw ValidationError (never silently become 0 / "pass")
    for (const badExit of ["1", Number.NaN, Number.POSITIVE_INFINITY, null, {}]) {
      expect(() =>
        normalizeRecordRequest({
          repo: ".",
          kind: "receipt",
          payload: { command: "bun test", exit_code: badExit },
        }),
      ).toThrow(ValidationError)
    }

    // Non-string defined enum fields MUST throw ValidationError
    expect(() =>
      normalizeRecordRequest({
        repo: ".",
        kind: "decision",
        payload: { summary: "Valid summary", scope: 123 },
      }),
    ).toThrow(ValidationError)
    expect(() =>
      normalizeRecordRequest({
        repo: ".",
        kind: "loop_gate",
        payload: { workflow_loop_id: "loop_1234567890ab", gate_status: 42 },
      }),
    ).toThrow(ValidationError)
    expect(() =>
      normalizeRecordRequest({
        repo: ".",
        kind: "loop_gate",
        payload: { workflow_loop_id: "loop_1234567890ab", exit_gate_status: true },
      }),
    ).toThrow(ValidationError)
    expect(() =>
      normalizeRecordRequest({
        repo: ".",
        kind: "loop_gate",
        payload: { workflow_loop_id: "loop_1234567890ab", preflight_gate_status: [] },
      }),
    ).toThrow(ValidationError)
    expect(() =>
      normalizeRecordRequest({
        repo: ".",
        kind: "workstream",
        payload: { title: "Bad status type", status: 99 },
      }),
    ).toThrow(ValidationError)
    expect(() =>
      normalizeRecordRequest({
        repo: ".",
        kind: "workstream",
        payload: { title: "Bad kind type", kind: {} },
      }),
    ).toThrow(ValidationError)
    expect(() =>
      normalizeRecordRequest({
        repo: ".",
        kind: "receipt",
        payload: { command: "bun test", outcome: false },
      }),
    ).toThrow(ValidationError)
    expect(() =>
      normalizeRecordRequest({
        repo: ".",
        kind: "receipt",
        payload: { command: "bun test", receipt_scope: 123 },
      }),
    ).toThrow(ValidationError)

    // cleanStringList and outputExcerpt strictly accept strings (never String(obj) or TypeError on Object.create(null))
    const nullProto = Object.create(null) as unknown
    const cp = normalizeRecordRequest({
      repo: ".",
      kind: "checkpoint",
      payload: {
        summary_md: "Checkpoint summary",
        touched_paths: ["src/a.ts", { bad: 1 }, nullProto, 42, "src/b.ts"],
      },
    })
    expect(cp.kind).toBe("checkpoint")
    if (cp.kind === "checkpoint") {
      expect(cp.touchedPaths).toEqual(["src/a.ts", "src/b.ts"])
    }

    const rcpt = normalizeRecordRequest({
      repo: ".",
      kind: "receipt",
      payload: {
        command: "bun test",
        output_excerpt: nullProto,
      },
    })
    expect(rcpt.kind).toBe("receipt")
    if (rcpt.kind === "receipt") {
      expect(rcpt.outputExcerpt).toBe("")
    }
  })

  test("closeout.ts preserves args after 2>&1, strips attached bare redirections, unwraps balanced outer subshells, protects FOO=$(...), and strips env before hivemind run", () => {
    // 2>&1 MUST NOT eat the following test target argument
    expect(stripShellRedirections("bun test 2>&1 test/core.test.ts")).toBe("bun test test/core.test.ts")
    expect(classifyTestCommandScopeOrNull("bun test 2>&1 test/core.test.ts")).toBe("targeted_test")
    expect(stripShellRedirections("bun test 2>&- test/core.test.ts")).toBe("bun test test/core.test.ts")

    // Attached bare redirections without preceding space MUST be stripped while digit-prefixed tokens stay intact
    expect(stripShellRedirections("bun test>/tmp/out.log")).toBe("bun test")
    expect(classifyTestCommandScopeOrNull("bun test>/tmp/out.log")).toBe("suite_test")
    expect(classifyTestCommandScopeOrNull("bun test&>/tmp/out.log")).toBe("suite_test")
    expect(stripShellRedirections("bun test test2>/tmp/out.log")).toBe("bun test test2")

    // Balanced outer subshells unwrap recursively; command substitution FOO=$(...) stays protected
    expect(splitShellCommandSegments("(cd /repo && bun test)")).toEqual(["cd /repo", "bun test"])
    expect(classifyTestCommandScopeOrNull("(cd /repo && bun test)")).toBe("suite_test")
    expect(classifyTestCommandScopeOrNull("(cd /repo && bun run typecheck && bun test) >/tmp/g.log 2>&1")).toBe("full_gate")
    expect(classifyTestCommandScopeOrNull("FOO=$(cd /repo && bun test)")).toBeNull()
    expect(classifyTestCommandScopeOrNull("FOO=$(bun test) echo done")).toBeNull()

    // Leading ENV=val before AND after `hivemind run --`
    expect(classifyTestCommandScopeOrNull("FOO=1 hivemind run -- bun test")).toBe("suite_test")
    expect(classifyTestCommandScopeOrNull("FOO=1 BAR=2 hivemind run --repo . -- BAZ=3 bun test")).toBe("suite_test")
  })

  test("noise.ts does not exclude real source files inside /tmp or /private/var/folders repos when canonicalRoot matches", () => {
    expect(isExcludedNoisePath("/tmp/repo/src/a.ts", "/tmp/repo")).toBe(false)
    expect(isExcludedNoisePath("/private/var/folders/ab/cd/T/demo-repo/src/index.ts", "/private/var/folders/ab/cd/T/demo-repo")).toBe(false)
    // Without matching canonicalRoot, system temp paths remain excluded
    expect(isExcludedNoisePath("/tmp/outside/a.ts", "/Users/alice/my-repo")).toBe(true)
    expect(isExcludedNoisePath("/tmp/outside/a.ts")).toBe(true)
    expect(isExcludedNoisePath("/private/var/folders/ab/cd/T/desk-gate3/file.ts")).toBe(true)
  })

  test("trajectory.ts scrubs secrets, blocks newline/header injection, handles loop & NaN turnSeq, deduplicates canvas nodes, guards counts, and unifies status/human filters", () => {
    const fakeAnthropic = ["sk-ant-", "api03-AbCdEfGhIjKlMnOpQrStUvWxYz123456"].join("")
    const secretNote = buildTrajectoryMentionNote("hivemind-substrate\nInjected: bad", {
      kind: "loop",
      id: "loop_abc\nEvil: injected",
      title: `Inspect key ${fakeAnthropic}`,
      sessionId: "ses_1\r\nFakeSession: x",
      runId: "   ",
      turnSeq: Number.NaN,
      harness: "antigravity\nRole: evil",
      role: "reviewer\tbad",
      modelRef: "gemini-4\nInjected: 1",
      branch: "main\nRelation: spoofed",
      headSha: "abcdef1234567890\nBad: 1",
      loopKind: "review_remediate\nFake: 2",
      files: ["src/core/lib/trajectory.ts\nFiles: /etc/passwd"],
      commitShas: ["abcdef123456\nCommits: deadbee"],
      summary: `Auth used Bearer superSecretBearerToken999 and ${fakeAnthropic}`,
    })
    expect(secretNote.subject).not.toContain(fakeAnthropic)
    expect(secretNote.subject).not.toContain("superSecretBearerToken999")
    expect(secretNote.title).not.toContain(fakeAnthropic)
    expect(secretNote.label).not.toContain(fakeAnthropic)
    expect(secretNote.label).not.toContain("NaN")
    expect(secretNote.subject).not.toContain("#NaN")
    expect(secretNote.subject).not.toContain("(run )")
    expect(secretNote.subject).toContain("Loop: loop_abc")
    expect(secretNote.subject).toContain("review_remediate")
    // Zero newline injection in commentID, subtitle, or header lines
    expect(secretNote.commentID).not.toMatch(/[\r\n\t\x00-\x1f\x7f]/)
    expect(secretNote.subtitle).not.toMatch(/[\r\n\t\x00-\x1f\x7f]/)
    expect(secretNote.subject).not.toContain("\nRelation: spoofed")
    expect(secretNote.subject).not.toContain("\nFiles: /etc/passwd")
    expect(secretNote.subject).not.toContain("\nFakeSession:")

    // inputPrompt and outputSummary fallbacks also scrub secrets cleanly
    const promptSecretNote = buildTrajectoryMentionNote("hivemind-substrate", {
      kind: "turn",
      id: "turn_secret",
      title: "Check prompt secret",
      inputPrompt: `Exported Bearer secretPromptToken98765 and ${fakeAnthropic}`,
    })
    expect(promptSecretNote.subject).not.toContain("secretPromptToken98765")
    expect(promptSecretNote.subject).not.toContain(fakeAnthropic)

    const outputSecretNote = buildTrajectoryMentionNote("hivemind-substrate", {
      kind: "subagent",
      id: "td_secret",
      title: "Check output secret",
      outputSummary: `Returned Bearer secretOutputToken54321`,
    })
    expect(outputSecretNote.subject).not.toContain("secretOutputToken54321")

    // isHumanTopLevelSession rejects explicit role: "subagent" and BARE_CONTINUATION_RE phrases
    expect(isHumanTopLevelSession({ depth: 0, parent_run_id: null, role: "Subagent", title: "Fix OAuth callback" })).toBe(false)
    expect(isHumanTopLevelSession({ depth: 0, parent_run_id: null, title: "please continue" })).toBe(false)
    expect(isHumanTopLevelSession({ depth: 0, parent_run_id: null, title: "keep going with this" })).toBe(false)

    // computeTrajectoryCanvasLayout deduplicates relatedRuns by runId while attaching multiple edges,
    // deduplicates turns/subagents/recent, sanitizes NaN counts, and sets expandable: false on blank cards
    const dupTrajectory: SessionTrajectory = {
      projectId: "prj_hivemind_12345678",
      sessionId: "ses_1",
      runId: "run_opencode_111111111111",
      opencodeSessionId: "ses_1",
      workstreamId: null,
      workstreamTitle: null,
      assignmentState: "confirmed",
      candidateWorkstreamIds: [],
      title: "Dedup check",
      harness: "opencode",
      modelRef: null,
      branch: "main",
      headSha: "1111111111111111111111111111111111111111",
      shortSha: "1111111",
      status: "compacting",
      statusLabel: "Compacting",
      statusTone: "warn",
      startedAt: 1_765_000_000_000,
      endedAt: null,
      durationMs: 0,
      touchedFiles: [],
      commits: [],
      totalSubagents: Number.NaN,
      turns: [
        {
          turnId: "turn_dup",
          runId: "run_opencode_111111111111",
          turnSeq: 1,
          startedAt: 1_765_000_000_000,
          endedAt: null,
          durationMs: 0,
          pivotKind: "initial",
          intentClass: "bug_fix",
          promptHeadline: "Turn 1",
          inputPrompt: "Turn 1",
          assistantOutcomeSummary: "Done",
          agentLabel: "executor",
          harness: "opencode",
          loopKind: "implement",
          loopStatus: "changes_requested",
          loops: [],
          commits: [],
          touchedFiles: [],
          counts: { commits: 0, files: 0, subagents: Number.NaN },
          subagents: [
            {
              dispatchId: "td_dup",
              childRunId: null,
              parentRunId: "run_opencode_111111111111",
              turnSeq: 1,
              role: "reviewer",
              harness: "opencode",
              modelRef: null,
              title: "Sub 1",
              status: "completed",
              inputPrompt: "Check",
              outputSummary: "Ok",
              touchedFiles: [],
              commitShas: [],
              deliverableCardPath: null,
              startedAt: 1_765_000_000_000,
              endedAt: null,
              durationMs: 0,
            },
            {
              dispatchId: "td_dup",
              childRunId: null,
              parentRunId: "run_opencode_111111111111",
              turnSeq: 1,
              role: "reviewer",
              harness: "opencode",
              modelRef: null,
              title: "Sub 1 duplicate",
              status: "completed",
              inputPrompt: "Check",
              outputSummary: "Ok",
              touchedFiles: [],
              commitShas: [],
              deliverableCardPath: null,
              startedAt: 1_765_000_000_000,
              endedAt: null,
              durationMs: 0,
            },
          ],
        },
        {
          turnId: "turn_dup",
          runId: "run_opencode_111111111111",
          turnSeq: 1,
          startedAt: 1_765_000_000_000,
          endedAt: null,
          durationMs: 0,
          pivotKind: "initial",
          intentClass: "bug_fix",
          promptHeadline: "Turn 1 dup",
          inputPrompt: "Turn 1 dup",
          assistantOutcomeSummary: "Done",
          agentLabel: "executor",
          harness: "opencode",
          loopKind: "implement",
          loopStatus: "passed",
          loops: [],
          commits: [],
          touchedFiles: [],
          counts: { commits: 0, files: 0, subagents: 0 },
          subagents: [],
        },
      ],
      relatedRuns: [
        {
          runId: "run_antigravity_shared",
          opencodeSessionId: null,
          title: "Parallel audit",
          harness: "antigravity",
          modelRef: null,
          branch: "main",
          headSha: null,
          status: "completed",
          edgeKind: "edited_same_files",
          edgeLabel: "edited same files",
          sharedTargets: ["src/a.ts"],
          startedAt: 1_765_000_000_000,
          endedAt: null,
          durationMs: 0,
          summary: "Edited files",
        },
        {
          runId: "run_antigravity_shared",
          opencodeSessionId: null,
          title: "Parallel audit",
          harness: "antigravity",
          modelRef: null,
          branch: "main",
          headSha: null,
          status: "completed",
          edgeKind: "same_branch",
          edgeLabel: "same branch",
          sharedTargets: ["src/b.ts"],
          startedAt: 1_765_000_000_000,
          endedAt: null,
          durationMs: 0,
          summary: "Same branch",
        },
      ],
    }
    const graph = computeTrajectoryCanvasLayout(dupTrajectory, ["turn:turn_dup"])
    const nodeIds = graph.nodes.map((n) => n.id)
    expect(new Set(nodeIds).size).toBe(nodeIds.length)
    expect(graph.nodes.filter((n) => n.kind === "turn")).toHaveLength(1)
    expect(graph.nodes.filter((n) => n.kind === "subagent")).toHaveLength(1)
    expect(graph.nodes.filter((n) => n.kind === "related_run")).toHaveLength(1)
    expect(graph.edges.filter((e) => e.toId === "related:run_antigravity_shared")).toHaveLength(2)
    expect(graph.nodes.find((n) => n.kind === "turn")?.statusTone).toBe("warn")

    const blankGraph = computeTrajectoryCanvasLayout(
      null,
      [],
      [
        {
          runId: "run_recent_1",
          sessionId: "ses_r1",
          opencodeSessionId: "ses_r1",
          title: "Recent 1",
          harness: "opencode",
          modelRef: null,
          branch: "main",
          headSha: null,
          moduleScope: null,
          stage: "implement",
          workstreamId: null,
          workstreamTitle: null,
          tickets: [],
          verificationStatus: "No receipt",
          verificationTone: "neutral",
          status: "idle",
          startedAt: 1_765_000_000_000,
          endedAt: null,
          durationMs: 0,
          turnCount: Number.NaN,
          subagentCount: -3,
          commitCount: 0,
          summary: "Summary",
          touchedFiles: [],
        },
        {
          runId: "run_recent_1",
          sessionId: "ses_r1",
          opencodeSessionId: "ses_r1",
          title: "Recent 1 duplicate",
          harness: "opencode",
          modelRef: null,
          branch: "main",
          headSha: null,
          moduleScope: null,
          stage: "implement",
          workstreamId: null,
          workstreamTitle: null,
          tickets: [],
          verificationStatus: "No receipt",
          verificationTone: "neutral",
          status: "idle",
          startedAt: 1_765_000_000_000,
          endedAt: null,
          durationMs: 0,
          turnCount: 4,
          subagentCount: 2,
          commitCount: 1,
          summary: "Summary",
          touchedFiles: [],
        },
      ],
      "hivemind-substrate",
    )
    const blankSessionCards = blankGraph.nodes.filter((n) => n.kind === "session")
    expect(blankSessionCards).toHaveLength(1)
    expect(blankSessionCards[0]!.expandable).toBe(false)
    expect(blankSessionCards[0]!.hiddenChildCount).toBe(0)
  })

  test("sanitize.ts preserves English prose with parentheticals and never grades 'Unverified' or 'Not up to date' as 'ok'", () => {
    expect(sanitizeHumanText("Look at auth (OAuth2 PKCE) flow")).toBe("Look at auth (OAuth2 PKCE) flow")
    expect(sanitizeHumanText("Check behavior at runtime (cold cache)")).toBe("Check behavior at runtime (cold cache)")
    expect(sanitizeHumanMarkdown("Look at auth (OAuth2 PKCE) flow\nat runtime (cold cache)")).toBe(
      "Look at auth (OAuth2 PKCE) flow\nat runtime (cold cache)",
    )
    // Real stack frames are still stripped cleanly
    expect(sanitizeHumanMarkdown("Failed check\n    at evalFoo (/Users/alice/app.ts:12:4)")).toBe("Failed check")
    const strippedInline = sanitizeHumanMarkdown("Failed at runTest (test.ts:10:2) now")
    expect(strippedInline).not.toContain("runTest")
    expect(strippedInline).not.toContain("test.ts")
    expect(strippedInline).toContain("Failed")
    expect(strippedInline).toContain("now")

    expect(classifyHumanStatusTone("Unverified")).not.toBe("ok")
    expect(classifyHumanStatusTone("Not verified")).not.toBe("ok")
    expect(classifyHumanStatusTone("Not up to date")).not.toBe("ok")
    expect(classifyHumanStatusTone("Verified @ 057f190")).toBe("ok")
    expect(classifyHumanStatusTone("Up to date")).toBe("ok")
  })

  test("autosplit.ts ignores HTTP/1.1, TLS/1.3, and red/green/refactor while trimming trailing dots and recognizing Dockerfile/Makefile/docker", () => {
    const protocolProse = evaluateStageBoundaryAutoSplit({
      goal: "Discuss HTTP/1.1 and TLS/1.3 with red/green/refactor workflow",
      draftText: "Keep HTTP/1.1 keep-alive and TLS/1.3 handshake tested via red/green/refactor discipline.",
      sessionAndCochangePaths: ["src/core/lib/autosplit.ts"],
    })
    expect(protocolProse.verdict).toBe("stay")
    expect(protocolProse.activeSignals).toEqual([])

    // Trailing dot on a matching session path must NOT break overlap matching
    const sameFileWithPeriod = evaluateStageBoundaryAutoSplit({
      goal: "Update autosplit",
      draftText: "Tighten regex in src/core/lib/autosplit.ts.",
      sessionAndCochangePaths: ["src/core/lib/autosplit.ts"],
    })
    expect(sameFileWithPeriod.activeSignals).not.toContain("INTENT_PIVOT")

    // Dockerfile, Makefile, and docker/ paths ARE recognized as real targets
    const dockerPivot = evaluateStageBoundaryAutoSplit({
      goal: "Container build",
      draftText: "Update Dockerfile, Makefile, and docker/prod/api",
      sessionAndCochangePaths: ["src/core/lib/autosplit.ts"],
    })
    expect(dockerPivot.activeSignals).toContain("INTENT_PIVOT")
  })

  test("workstream-ns.ts avoids Date.now() leak, returns startedAt across all paths, blocks subagent prompts on feature branches, and rejects 'please continue' minting; living-artifacts.ts handles quoted ADR status", () => {
    const pastNow = Date.UTC(2025, 0, 10, 12, 0, 0)
    const futureRelativeToPastNow = Date.UTC(2025, 6, 1, 0, 0, 0) // > pastNow + 24h, even though < wall clock 2026!

    const branchMatch = assignWorkstreamNamespace({
      projectSlug: "hivemind-substrate",
      promptText: "Implement canvas pan",
      stage: "implement",
      branch: "feat/canvas",
      nowMs: pastNow,
      startedAt: futureRelativeToPastNow,
      activeWorkstreams: [
        {
          workstreamId: "ws_canvas_11111111",
          slug: "canvas",
          title: "Canvas",
          stage: "implement",
          lastActiveAt: pastNow - 1_000,
          branch: "feat/canvas",
        },
      ],
    })
    expect(branchMatch.matchMethod).toBe("branch_or_ticket")
    expect(branchMatch.startedAt).toBe(pastNow)

    const ambiguousWithStarted = assignWorkstreamNamespace({
      projectSlug: "hivemind-substrate",
      promptText: "continue",
      stage: "implement",
      nowMs: pastNow,
      startedAt: pastNow - 5_000,
      activeWorkstreams: [
        {
          workstreamId: "ws_a_11111111",
          slug: "alpha",
          title: "Alpha",
          stage: "implement",
          lastActiveAt: pastNow - 1_000,
        },
        {
          workstreamId: "ws_b_22222222",
          slug: "beta",
          title: "Beta",
          stage: "implement",
          lastActiveAt: pastNow - 2_000,
        },
      ],
    })
    expect(ambiguousWithStarted.matchMethod).toBe("ambiguous_tie")
    expect(ambiguousWithStarted.startedAt).toBe(pastNow - 5_000)

    // Subagent prompt MUST NOT mint even on a feature branch
    const subagentOnBranch = assignWorkstreamNamespace({
      projectSlug: "hivemind-substrate",
      promptText: "You are a subagent auditing SQLite locks",
      stage: "review",
      branch: "feat/sqlite-audit",
      nowMs: pastNow,
      activeWorkstreams: [],
    })
    expect(subagentOnBranch.isNewWorkstream).toBe(false)
    expect(subagentOnBranch.workstreamId).toBeNull()
    expect(subagentOnBranch.matchMethod).toBe("suppressed_noise")

    // Bare continuation phrases must be rejected by shouldMintWorkstreamForRun
    expect(shouldMintWorkstreamForRun({ depth: 0, parentRunId: null, promptText: "please continue" })).toBe(false)
    expect(shouldMintWorkstreamForRun({ depth: 0, parentRunId: null, promptText: "keep going with this" })).toBe(false)

    // Quoted YAML/heading status in historical ADR still grades PARTIAL_DRIFT instead of CONTRADICTS_CODE
    const quotedAdr = [
      "---",
      "id: ADR-002",
      "kind: adr",
      'status: "accepted"',
      "---",
      "# ADR-002: Quoted Status",
      "",
      "Retired `src/old/a.ts` and `src/old/b.ts` while keeping `src/core/index.ts`.",
    ].join("\n")
    expect(gradeDocFactVerdict(quotedAdr, new Set(["src/core/index.ts"]))).toBe("PARTIAL_DRIFT")
  })
})

describe("Lane A Remediation — core handoff scrubbing, trajectory filters & ecosystem audit", () => {
  test("B4/B5: buildEvidenceFirstHandoffManifest and buildHandoffPacket scrub secrets/PII while preserving Markdown", () => {
    const leakedKey = "sk-proj-abcdefghijklmnopqrstuvwxyz123456"
    const leakedBearer = "Authorization: Bearer superSecretToken987654321"
    const leakedEmail = "alice@example.com"
    const leakedHome = "/Users/alice/private/repo"

    const manifest = buildEvidenceFirstHandoffManifest({
      repoName: "hivemind-substrate",
      branch: "main",
      headSha: "1".repeat(40),
      stageFrom: "implement",
      stageTo: "verify",
      triggerSignal: "STAGE_TRANSITION",
      intentPivots: [`Rotated token ${leakedKey} for ${leakedEmail}`],
      blockers: [`Header ${leakedBearer} in ${leakedHome}/config.ts`],
      pitfalls: [`Never embed ${leakedKey}`],
      draftText: `## Next Step\n\nKeep \`src/core/index.ts\` clean and never paste ${leakedKey}.`,
    })
    expect(manifest.manifestMarkdown).toContain("## Intent Pivot & Rejected-Ideas Spine")
    expect(manifest.manifestMarkdown).not.toContain(leakedKey)
    expect(manifest.manifestMarkdown).not.toContain("superSecretToken987654321")
    expect(manifest.manifestMarkdown).not.toContain(leakedEmail)
    expect(manifest.manifestMarkdown).not.toContain("/Users/alice")
    expect(manifest.fullPromptMarkdown).toContain("## Next Step")
    expect(manifest.fullPromptMarkdown).not.toContain(leakedKey)

    const packet = buildHandoffPacket({
      targetHarnessId: "codex",
      repoName: "hivemind-substrate",
      goal: `Fix auth using ${leakedKey} at ${leakedHome}`,
      blockers: [`Leaked ${leakedBearer}`],
      pitfalls: [`Contact ${leakedEmail}`],
    })
    expect(packet.markdown).toContain("## Goal")
    expect(packet.markdown).not.toContain(leakedKey)
    expect(packet.markdown).not.toContain("superSecretToken987654321")
    expect(packet.markdown).not.toContain(leakedEmail)
    expect(packet.markdown).not.toContain("/Users/alice")
  })

  test("H2/M3: isHumanTopLevelSession excludes automated Stage B, Handoff Packet, Orient, and 'You are running as' prompts", () => {
    for (const automated of [
      "Run Hivemind Stage B on hivemind-substrate",
      "# Handoff Packet -> codex (fresh native trajectory)",
      "Orient on src/daemon/lib/poller.ts",
      "You are running as a subagent invoked by parent",
    ]) {
      expect(isHumanTopLevelSession({ depth: 0, parent_run_id: null, title: automated })).toBe(false)
      expect(isHumanTopLevelSession({ depth: 0, parent_run_id: null, title: "Valid title", promptText: automated })).toBe(false)
    }
    expect(isHumanTopLevelSession({ depth: 0, parent_run_id: null, title: "Debug vector drain latency" })).toBe(true)
  })

  test("Blast-Radius M1: evaluateEcosystemQualification downgrades empty learned_pattern (0 rows) to warning so doctor --strict passes on clean DBs", () => {
    const objectStats = Object.fromEntries(
      CANONICAL_E4_SCHEMA_OBJECTS.map((obj) => [
        obj,
        obj === "learned_pattern"
          ? { rowCount: 0, producerObserved: false, consumerObserved: false }
          : { rowCount: 2, producerObserved: true, consumerObserved: true },
      ]),
    )
    const audit = evaluateEcosystemAuditReport(
      {
        controlPlaneObjects: [...CANONICAL_E4_CONTROL_PLANE_OBJECTS],
        vectorObjects: [...CANONICAL_E4_VECTOR_OBJECTS],
        userVersion: 4,
        autoVacuumMode: 2,
        foreignKeyViolations: [],
        queryPlans: [],
        objectStats,
        tunnelCount: 1,
      },
      "full",
    )
    expect(audit.ok).toBe(true)
    expect(audit.runtimeViolations).toEqual([])
    expect(audit.warnings.some((w) => w.objectName === "learned_pattern" && w.code === "INACTIVE_PRODUCER")).toBe(true)
    expect(audit.warnings.some((w) => w.objectName === "learned_pattern" && w.code === "INACTIVE_CONSUMER")).toBe(true)
  })

  test("Final Polish #2: buildGitContinuityPacket scrubs secrets and home paths across all prose fields and markdown", () => {
    const leakedKey = "sk-live-secret1234567890abcdef"
    const leakedBearer = "Authorization: Bearer superSecretToken987654321"
    const leakedEmail = "alice@example.com"
    const leakedHome = "/Users/alice/private-repo"

    const continuity = buildGitContinuityPacket({
      repoName: "hivemind-substrate",
      branch: "main",
      headSha: "1".repeat(40),
      goal: `Rotate ${leakedKey} at ${leakedHome}`,
      blockers: [`Header ${leakedBearer} blocking CI`],
      pitfalls: [`Never mail ${leakedEmail} credentials`],
      recentCommits: [`abc12345 chore: scrub ${leakedKey}`],
      focusSpans: [`${leakedHome}/src/auth.ts:10-20 (${leakedKey})`],
    })
    for (const value of [
      continuity.goal,
      ...continuity.blockers,
      ...continuity.pitfalls,
      ...continuity.recentCommits,
      ...continuity.focusSpans,
      continuity.markdown,
    ]) {
      expect(value).not.toContain(leakedKey)
      expect(value).not.toContain("superSecretToken987654321")
      expect(value).not.toContain(leakedEmail)
      expect(value).not.toContain("/Users/alice")
    }
    expect(continuity.markdown).toContain("## Goal")
  })
})
