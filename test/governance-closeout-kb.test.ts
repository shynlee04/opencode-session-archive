import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import path from "node:path"
import type { Plugin } from "@opencode/plugin"
import {
  buildWorkflowNudges,
  computeCodeTreeHash,
  computeExecutedTestFilesHash,
  recordVerificationReceipt,
  verifyCloseoutReceipt,
} from "../src/governance/closeout-gate.ts"
import { runL2DriftAudit, syncGovernanceGraph } from "../src/governance/frontmatter-graph.ts"
import { initSyncDatabase, openReadOnlyIndexDatabase } from "../src/honeycomb/schema-ddl.ts"
import { commitWithOutbox, runEffectWorkerOnce } from "../src/honeycomb/outbox-repo.ts"
import {
  L3_REF_CHECK_EFFECT_TYPE,
  detectReferencePinDrift,
  normalizeErrorSignature,
  processL3RefCheckOutboxEffect,
  queryRecurringErrorPatterns,
  synthesizeErrorPattern,
} from "../src/kb/index.ts"
import { createBackgroundWorker } from "../src/opencode/background-worker.ts"
import { ValidationError, registerSubstrateTools } from "../src/opencode/tool-router.ts"
import { WorkingSetValve } from "../src/viewports/valve-state.ts"
import { buildCockpitSnapshot, createCockpitState, reduceCockpitState } from "../src/control/cockpit-state.ts"
import { makeTmpDir } from "./helpers.ts"

await import("@opentui/solid/preload" as string)
const { createSignal } = await import("solid-js")
const { testRender } = await import("@opentui/solid")
const { CockpitView } = await import("../src/tui/cockpit-view.tsx")

function writeRel(root: string, relPath: string, content: string): void {
  const abs = path.join(root, relPath)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, "utf8")
}

function runGit(cwd: string, args: readonly string[]): void {
  const proc = Bun.spawnSync(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test Runner",
      GIT_AUTHOR_EMAIL: "test@example.local",
      GIT_COMMITTER_NAME: "Test Runner",
      GIT_COMMITTER_EMAIL: "test@example.local",
    },
  })
  if (proc.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(proc.stderr)}`)
  }
}

function initTempGitWorkspace(): string {
  const root = makeTmpDir()
  runGit(root, ["init", "-q"])
  writeRel(root, "package.json", JSON.stringify({ name: "fixture-repo", version: "1.0.0" }, null, 2) + "\n")
  writeRel(root, "src/math.ts", "export const add = (a: number, b: number): number => a + b\n")
  writeRel(root, "test/math.test.ts", "export const verified = true\n")
  writeRel(root, ".planning/STATE.md", "# State\nstatus: in_progress\n")
  writeRel(root, ".planning/phases/p1/tickets/CTL4-02.md", "---\nid: CTL4-02\nstatus: in_progress\n---\n# Ticket\n")
  runGit(root, ["add", "."])
  runGit(root, ["commit", "-q", "-m", "initial fixture"])
  return root
}

describe("CTL4-02: Tamper-evident closeout gate (verifyCloseoutReceipt, worktree_tree_sha, test_files_sha256)", () => {
  test("git workspace: .planning/STATE.md & tickets/*.md edits preserve worktree_tree_sha while code/config/test edits invalidate receipt", () => {
    const root = initTempGitWorkspace()
    const dbPath = path.join(root, ".session-archive", "index.sqlite")
    // Add an untracked test file too — must be covered by both worktree_tree_sha and test_files_sha256
    writeRel(root, "test/untracked-extra.test.ts", "export const extraCheck = 1\n")

    const initialHash = computeCodeTreeHash(root)
    expect(initialHash.mode).toBe("git")
    expect(initialHash.worktreeTreeSha).toMatch(/^[0-9a-f]{64}$/)
    expect(initialHash.fileCount).toBe(4) // package.json, src/math.ts, test/math.test.ts, test/untracked-extra.test.ts

    const rw = initSyncDatabase(dbPath)
    let receiptUri = ""
    try {
      const recorded = recordVerificationReceipt(rw, {
        receiptId: "rcpt-git-pass-1",
        sessionId: "ses_ctl4",
        canonicalRoot: root,
        testCommand: "bun test test/math.test.ts test/untracked-extra.test.ts",
        testPaths: ["test/math.test.ts", "test/untracked-extra.test.ts"],
        exitCode: 0,
        reqAnchors: ["REQ-CTL-09"],
        summary: "2 pass, 0 fail",
      })
      receiptUri = recorded.receiptUri
      expect(recorded.worktreeTreeSha).toBe(initialHash.worktreeTreeSha)
      expect(Object.keys(recorded.testFilesSha256).sort()).toEqual([
        "test/math.test.ts",
        "test/untracked-extra.test.ts",
      ])
    } finally {
      rw.close()
    }

    // Mutate .planning/STATE.md, ticket status, .session-archive artifacts, and protected rollback path
    writeRel(root, ".planning/STATE.md", "# State\nstatus: engineering_verified\nreceipt: rcpt-git-pass-1\n")
    writeRel(root, ".planning/phases/p1/tickets/CTL4-02.md", "---\nid: CTL4-02\nstatus: engineering_verified\n---\n# Ticket\n")
    writeRel(root, ".session-archive/scratch-note.txt", "archive metadata\n")
    writeRel(root, "backup-rollback-snap/ignore.ts", "export const snap = 1\n")

    const afterPlanningHash = computeCodeTreeHash(root)
    expect(afterPlanningHash.worktreeTreeSha).toBe(initialHash.worktreeTreeSha)

    // Strictly read-only verify MUST PASS even after planning/ticket updates
    const ro = openReadOnlyIndexDatabase(dbPath)
    try {
      const passRes = verifyCloseoutReceipt(ro, {
        canonicalRoot: root,
        receiptId: receiptUri,
        reqAnchors: ["REQ-CTL-09"],
      })
      expect(passRes.ok).toBe(true)
      expect(passRes.verified).toBe(true)
      expect(passRes.reason).toBe("verified")
      expect(passRes.wipUnblocked).toBe(true)

      // Edit a code file -> MUST fail loudly with stale_worktree_tree_sha
      writeRel(root, "src/math.ts", "export const add = (a: number, b: number): number => a + b + 1\n")
      const staleRes = verifyCloseoutReceipt(ro, {
        canonicalRoot: root,
        receiptId: receiptUri,
        reqAnchors: ["REQ-CTL-09"],
      })
      expect(staleRes.ok).toBe(false)
      expect(staleRes.reason).toBe("stale_worktree_tree_sha")
      expect(staleRes.liveWorktreeTreeSha).not.toBe(staleRes.expectedWorktreeTreeSha)

      // Restore code file, then tamper with the UNTRACKED test file -> MUST fail loudly with tampered_test_files
      writeRel(root, "src/math.ts", "export const add = (a: number, b: number): number => a + b\n")
      writeRel(root, "test/untracked-extra.test.ts", "export const extraCheck = 999 // tampered\n")
      const tamperedRes = verifyCloseoutReceipt(ro, {
        canonicalRoot: root,
        receiptId: receiptUri,
        reqAnchors: ["REQ-CTL-09"],
      })
      expect(tamperedRes.ok).toBe(false)
      expect(tamperedRes.reason).toBe("tampered_test_files")
      expect(tamperedRes.tamperedTestFiles).toEqual(["test/untracked-extra.test.ts"])

      // Deleting a tracked test file also fails loudly with tampered_test_files
      rmSync(path.join(root, "test/math.test.ts"))
      const deletedRes = verifyCloseoutReceipt(ro, {
        canonicalRoot: root,
        receiptId: receiptUri,
        reqAnchors: ["REQ-CTL-09"],
      })
      expect(deletedRes.ok).toBe(false)
      expect(deletedRes.reason).toBe("tampered_test_files")
      expect([...deletedRes.tamperedTestFiles].sort()).toEqual([
        "test/math.test.ts",
        "test/untracked-extra.test.ts",
      ])
    } finally {
      ro.close()
    }
  })

  test("non-git workspace fallback: deterministic sorted manifest excludes .planning/** & .session-archive/** and invalidates on code edits", () => {
    const root = makeTmpDir()
    writeRel(root, "src/app.ts", "export const version = 1\n")
    writeRel(root, "test/app.test.ts", "export const ok = true\n")
    writeRel(root, ".planning/STATE.md", "# Non-git state\n")
    writeRel(root, "node_modules/fake/index.js", "module.exports = 1\n")

    const snap1 = computeCodeTreeHash(root)
    expect(snap1.mode).toBe("fallback")
    expect(snap1.gitHeadSha).toBe("non-git")
    expect(snap1.fileCount).toBe(2)

    const dbPath = path.join(root, ".session-archive", "index.sqlite")
    const rw = initSyncDatabase(dbPath)
    try {
      recordVerificationReceipt(rw, {
        receiptId: "rcpt-nongit-1",
        sessionId: "ses_nongit",
        canonicalRoot: root,
        testCommand: "bun test test/app.test.ts",
        testPaths: ["test/app.test.ts"],
        exitCode: 0,
        reqAnchors: ["REQ-CTL-09"],
      })
    } finally {
      rw.close()
    }

    // Editing .planning/** & node_modules/** leaves fallback worktree_tree_sha unchanged
    writeRel(root, ".planning/STATE.md", "# Updated state after tests\n")
    writeRel(root, "node_modules/fake/index.js", "module.exports = 2\n")
    expect(computeCodeTreeHash(root).worktreeTreeSha).toBe(snap1.worktreeTreeSha)

    const ro = openReadOnlyIndexDatabase(dbPath)
    try {
      expect(verifyCloseoutReceipt(ro, { canonicalRoot: root, reqAnchors: ["REQ-CTL-09"] }).ok).toBe(true)

      // Editing config/code file invalidates fallback receipt
      writeRel(root, "tsconfig.json", '{"compilerOptions":{"strict":true}}\n')
      const stale = verifyCloseoutReceipt(ro, { canonicalRoot: root, reqAnchors: ["REQ-CTL-09"] })
      expect(stale.ok).toBe(false)
      expect(stale.reason).toBe("stale_worktree_tree_sha")
    } finally {
      ro.close()
    }
  })

  test("rejects ../ test path escapes and refuses nonzero exit, empty req_anchors, or uncovered req_anchors", () => {
    const parent = makeTmpDir()
    const root = path.join(parent, "repo")
    mkdirSync(root, { recursive: true })
    writeRel(parent, "outside.test.ts", "export {}\n")
    writeRel(root, "src/core.ts", "export const x = 1\n")
    writeRel(root, "test/core.test.ts", "export {}\n")

    expect(() => computeExecutedTestFilesHash(root, ["../outside.test.ts"])).toThrow(/escape|outside/i)

    const dbPath = path.join(root, ".session-archive", "index.sqlite")
    const rw = initSyncDatabase(dbPath)
    try {
      // Failing receipt (exit_code = 1)
      recordVerificationReceipt(rw, {
        receiptId: "rcpt-fail",
        sessionId: "ses_gate",
        canonicalRoot: root,
        testCommand: "bun test test/core.test.ts",
        testPaths: ["test/core.test.ts"],
        exitCode: 1,
        reqAnchors: ["REQ-CTL-09"],
      })
      const failCheck = verifyCloseoutReceipt(rw, { canonicalRoot: root, receiptId: "rcpt-fail", reqAnchors: ["REQ-CTL-09"] })
      expect(failCheck.ok).toBe(false)
      expect(failCheck.reason).toBe("nonzero_exit")

      // Passing receipt with empty req_anchors -> MUST refuse closeout
      recordVerificationReceipt(rw, {
        receiptId: "rcpt-no-reqs",
        sessionId: "ses_gate",
        canonicalRoot: root,
        testCommand: "bun test test/core.test.ts",
        testPaths: ["test/core.test.ts"],
        exitCode: 0,
        reqAnchors: [],
      })
      const noReqCheck = verifyCloseoutReceipt(rw, { canonicalRoot: root, receiptId: "rcpt-no-reqs" })
      expect(noReqCheck.ok).toBe(false)
      expect(noReqCheck.reason).toBe("missing_req_anchors")

      // Passing receipt covering REQ-CTL-08, verified against REQ-CTL-09 -> MUST refuse uncovered_req_anchors
      recordVerificationReceipt(rw, {
        receiptId: "rcpt-other-req",
        sessionId: "ses_gate",
        canonicalRoot: root,
        testCommand: "bun test test/core.test.ts",
        testPaths: ["test/core.test.ts"],
        exitCode: 0,
        reqAnchors: ["REQ-CTL-08"],
      })
      const uncoveredCheck = verifyCloseoutReceipt(rw, {
        canonicalRoot: root,
        receiptId: "rcpt-other-req",
        reqAnchors: ["REQ-CTL-08", "REQ-CTL-09"],
      })
      expect(uncoveredCheck.ok).toBe(false)
      expect(uncoveredCheck.reason).toBe("uncovered_req_anchors")
      expect(uncoveredCheck.missingReqAnchors).toEqual(["REQ-CTL-09"])
    } finally {
      rw.close()
    }
  })
})

describe("CTL4-02: Grounded L3 kb_error_pattern synthesis (fail -> repair diff -> pass)", () => {
  test("synthesizes kb_error_pattern only from complete paired chains, normalizes volatile error details, and increments occurrences", () => {
    const root = makeTmpDir()
    writeRel(root, "src/parser.ts", "export const parseNum = (s: string) => Number(s)\n")
    writeRel(root, "test/parser.test.ts", "export const ok = true\n")

    const dbPath = path.join(root, ".session-archive", "index.sqlite")
    const rw = initSyncDatabase(dbPath)
    try {
      // Failing receipt 1
      const fail1 = recordVerificationReceipt(rw, {
        receiptId: "rcpt-kb-fail-1",
        sessionId: "ses_kb",
        canonicalRoot: root,
        testCommand: "bun test test/parser.test.ts",
        testPaths: ["test/parser.test.ts"],
        exitCode: 1,
        reqAnchors: ["REQ-CTL-09"],
        executedAt: 1000,
      })

      // Apply real repairing code edit so worktree_tree_sha advances
      writeRel(root, "src/parser.ts", "export const parseNum = (s: string) => (s.trim() ? Number(s) : 0)\n")
      const pass1 = recordVerificationReceipt(rw, {
        receiptId: "rcpt-kb-pass-1",
        sessionId: "ses_kb",
        canonicalRoot: root,
        testCommand: "bun test test/parser.test.ts",
        testPaths: ["test/parser.test.ts"],
        exitCode: 0,
        reqAnchors: ["REQ-CTL-09"],
        executedAt: 2000,
      })

      const sigA = normalizeErrorSignature(
        "TypeError: Cannot read properties of undefined (reading 'trim')\n    at parseNum (/tmp/run-111/src/parser.ts:14:22)\n    2026-12-04T06:10:00.000Z (42ms)",
      )
      const sigB = normalizeErrorSignature(
        "TypeError: Cannot read properties of undefined (reading 'trim')\n    at parseNum (/var/folders/zz/run-999/src/parser.ts:88:9)\n    2026-12-04T09:55:12.400Z (91ms)",
      )
      expect(sigA.errorClass).toBe("TypeError")
      expect(sigA.errorSignatureHash).toBe(sigB.errorSignatureHash)
      expect(sigA.patternId).toBe(sigB.patternId)

      const first = synthesizeErrorPattern(rw, {
        failingReceiptId: fail1.receiptUri,
        passingReceiptId: pass1.receiptUri,
        rawErrorOutput: "TypeError: Cannot read properties of undefined (reading 'trim')\n    at parseNum (/tmp/run-111/src/parser.ts:14:22)",
        changedFiles: ["src/parser.ts"],
        repairDiffSummary: "Guard blank input before calling trim in parseNum",
        repairDiffContent: "- Number(s)\n+ (s.trim() ? Number(s) : 0)\n",
        promotedCheckUri: "test/parser.test.ts",
        nowMs: 2100,
      })
      expect(first.recorded).toBe(true)
      if (first.recorded) {
        expect(first.created).toBe(true)
        expect(first.pattern.occurrences).toBe(1)
        expect(first.pattern.errorClass).toBe("TypeError")
        expect(first.pattern.codeAnchor).toBe("src/parser.ts")
        expect(first.pattern.failingReceiptUri).toBe(fail1.receiptUri)
        expect(first.pattern.passingReceiptUri).toBe(pass1.receiptUri)
        expect(first.pattern.verifiedByReceiptId).toBe(pass1.receiptUri)
        expect(first.pattern.lastSeenAt).toBe(2100)
      }

      // Second occurrence with different line numbers & paths -> increments occurrences to 2
      writeRel(root, "src/parser.ts", "export const parseNum = (s: string) => Number(s)\n// regress\n")
      const fail2 = recordVerificationReceipt(rw, {
        receiptId: "rcpt-kb-fail-2",
        sessionId: "ses_kb",
        canonicalRoot: root,
        testCommand: "bun test test/parser.test.ts",
        testPaths: ["test/parser.test.ts"],
        exitCode: 1,
        reqAnchors: ["REQ-CTL-09"],
        executedAt: 3000,
      })
      writeRel(root, "src/parser.ts", "export const parseNum = (s?: string) => (s?.trim() ? Number(s) : 0)\n")
      const pass2 = recordVerificationReceipt(rw, {
        receiptId: "rcpt-kb-pass-2",
        sessionId: "ses_kb",
        canonicalRoot: root,
        testCommand: "bun test test/parser.test.ts",
        testPaths: ["test/parser.test.ts"],
        exitCode: 0,
        reqAnchors: ["REQ-CTL-09"],
        executedAt: 4000,
      })
      const second = synthesizeErrorPattern(rw, {
        failingReceiptId: fail2.receiptUri,
        passingReceiptId: pass2.receiptUri,
        rawErrorOutput: "TypeError: Cannot read properties of undefined (reading 'trim')\n    at parseNum (/var/folders/zz/run-999/src/parser.ts:88:9)",
        changedFiles: ["src/parser.ts"],
        repairDiffSummary: "Use optional chaining on s?.trim() in parseNum",
        repairDiffContent: "+ s?.trim()\n",
        nowMs: 4100,
      })
      expect(second.recorded).toBe(true)
      if (second.recorded) {
        expect(second.created).toBe(false)
        expect(second.pattern.occurrences).toBe(2)
        expect(second.pattern.lastSeenAt).toBe(4100)
      }
    } finally {
      rw.close()
    }

    // Strictly read-only query returns recurring pattern with occurrences === 2
    const ro = openReadOnlyIndexDatabase(dbPath)
    try {
      const patterns = queryRecurringErrorPatterns(ro, { minOccurrences: 2 })
      expect(patterns.length).toBe(1)
      expect(patterns[0]!.occurrences).toBe(2)
      expect(patterns[0]!.codeAnchor).toBe("src/parser.ts")
      expect(patterns[0]!.errorClass).toBe("TypeError")
    } finally {
      ro.close()
    }
  })

  test("refuses incomplete, missing-diff, inverted, or unchanged-worktree chains with zero fabricated rows", () => {
    const root = makeTmpDir()
    writeRel(root, "src/item.ts", "export const val = 1\n")
    writeRel(root, "test/item.test.ts", "export {}\n")
    const dbPath = path.join(root, ".session-archive", "index.sqlite")
    const rw = initSyncDatabase(dbPath)
    try {
      const earlyPass = recordVerificationReceipt(rw, {
        receiptId: "rcpt-early-pass",
        sessionId: "ses_refuse",
        canonicalRoot: root,
        testCommand: "bun test test/item.test.ts",
        testPaths: ["test/item.test.ts"],
        exitCode: 0,
        reqAnchors: ["REQ-CTL-09"],
        executedAt: 1000,
      })
      const laterFail = recordVerificationReceipt(rw, {
        receiptId: "rcpt-later-fail",
        sessionId: "ses_refuse",
        canonicalRoot: root,
        testCommand: "bun test test/item.test.ts",
        testPaths: ["test/item.test.ts"],
        exitCode: 1,
        reqAnchors: ["REQ-CTL-09"],
        executedAt: 2000,
      })
      const flakyPassSameTree = recordVerificationReceipt(rw, {
        receiptId: "rcpt-flaky-pass",
        sessionId: "ses_refuse",
        canonicalRoot: root,
        testCommand: "bun test test/item.test.ts",
        testPaths: ["test/item.test.ts"],
        exitCode: 0,
        reqAnchors: ["REQ-CTL-09"],
        executedAt: 3000,
      })
      writeRel(root, "src/item.ts", "export const val = 2\n")
      const repairedPass = recordVerificationReceipt(rw, {
        receiptId: "rcpt-repaired-pass",
        sessionId: "ses_refuse",
        canonicalRoot: root,
        testCommand: "bun test test/item.test.ts",
        testPaths: ["test/item.test.ts"],
        exitCode: 0,
        reqAnchors: ["REQ-CTL-09"],
        executedAt: 4000,
      })

      // 1. Missing failing receipt
      const missingFail = synthesizeErrorPattern(rw, {
        failingReceiptId: "hm://receipt/does-not-exist",
        passingReceiptId: repairedPass.receiptUri,
        rawErrorOutput: "AssertionError: expected 2",
        changedFiles: ["src/item.ts"],
        repairDiffSummary: "fix val",
      })
      expect(missingFail.recorded).toBe(false)
      if (!missingFail.recorded) expect(missingFail.reason).toBe("missing_failing_receipt")

      // 2. Inverted chain (passing receipt predates failing receipt)
      const inverted = synthesizeErrorPattern(rw, {
        failingReceiptId: laterFail.receiptUri,
        passingReceiptId: earlyPass.receiptUri,
        rawErrorOutput: "AssertionError: expected 2",
        changedFiles: ["src/item.ts"],
        repairDiffSummary: "fix val",
      })
      expect(inverted.recorded).toBe(false)
      if (!inverted.recorded) expect(inverted.reason).toBe("inverted_receipt_order")

      // 3. Missing repairing diff (empty changedFiles or summary)
      const missingDiff = synthesizeErrorPattern(rw, {
        failingReceiptId: laterFail.receiptUri,
        passingReceiptId: repairedPass.receiptUri,
        rawErrorOutput: "AssertionError: expected 2",
        changedFiles: [],
        repairDiffSummary: "   ",
      })
      expect(missingDiff.recorded).toBe(false)
      if (!missingDiff.recorded) expect(missingDiff.reason).toBe("missing_repair_diff")

      // 4. Unchanged worktree between failing & passing receipts (flaky retry, not a repair)
      const flaky = synthesizeErrorPattern(rw, {
        failingReceiptId: laterFail.receiptUri,
        passingReceiptId: flakyPassSameTree.receiptUri,
        rawErrorOutput: "AssertionError: flaky",
        changedFiles: ["src/item.ts"],
        repairDiffSummary: "re-ran test without edits",
      })
      expect(flaky.recorded).toBe(false)
      if (!flaky.recorded) expect(flaky.reason).toBe("unchanged_worktree_between_receipts")

      // 5. Passing receipt used as failing leg
      const notFailing = synthesizeErrorPattern(rw, {
        failingReceiptId: earlyPass.receiptUri,
        passingReceiptId: repairedPass.receiptUri,
        rawErrorOutput: "AssertionError: bogus",
        changedFiles: ["src/item.ts"],
        repairDiffSummary: "bogus",
      })
      expect(notFailing.recorded).toBe(false)
      if (!notFailing.recorded) expect(notFailing.reason).toBe("failing_receipt_did_not_fail")

      // Confirm ZERO fabricated rows exist in kb_error_pattern
      expect(queryRecurringErrorPatterns(rw)).toEqual([])
      const count = (rw.query("SELECT COUNT(*) AS c FROM kb_error_pattern").get() as { c: number }).c
      expect(count).toBe(0)
    } finally {
      rw.close()
    }
  })
})

describe("CTL4-02: opencode.json reference pin-drift detection & l3.ref_check outbox handler", () => {
  test("detects pin-drift between opencode.jsonc references / stack skills and installed node_modules, and passes cleanly when aligned", async () => {
    const root = makeTmpDir()
    writeRel(root, "node_modules/@opencode/plugin/package.json", JSON.stringify({ name: "@opencode/plugin", version: "2.4.4" }))
    writeRel(root, "node_modules/@opentui/solid/package.json", JSON.stringify({ name: "@opentui/solid", version: "0.9.12" }))
    writeRel(root, "node_modules/solid-js/package.json", JSON.stringify({ name: "solid-js", version: "1.9.17" }))

    // 1. Drifted JSONC config (explicit tag v2.4.2 vs installed 2.4.4, and description pin @opentui/solid 0.9.10 vs installed 0.9.12)
    writeRel(
      root,
      "opencode.jsonc",
      `{
  // JSONC comments and trailing commas must parse strictly
  "references": {
    "opencode-v2": {
      "repository": "anomalyco/opencode",
      "tag": "v2.4.2",
      "description": "Pinned OpenCode plugin source",
    },
    "opentui-solid": {
      "repository": "anomalyco/opentui",
      "branch": "main",
      "description": "Pinned to @opentui/solid 0.9.10 and solid-js 1.9.17.",
    },
  },
}`,
    )
    writeRel(
      root,
      ".agents/skills/stack-opencode/SKILL.md",
      `---\nname: stack-opencode\n---\n**Pin:** \`stack:@opencode/plugin\` \`version:2.4.0\` \`checked:2026-12-04\`\n`,
    )

    const drifted = detectReferencePinDrift(root)
    expect(drifted.ok).toBe(false)
    expect(drifted.configPath).toBe("opencode.jsonc")
    expect(drifted.checkedPinCount).toBeGreaterThanOrEqual(3)
    expect(drifted.alerts.some((a) => a.alias === "opencode-v2" && a.packageName === "@opencode/plugin" && a.pinnedRef === "v2.4.2" && a.installedVersion === "2.4.4")).toBe(true)
    expect(drifted.alerts.some((a) => a.alias === "opentui-solid" && a.packageName === "@opentui/solid" && a.pinnedRef === "0.9.10" && a.installedVersion === "0.9.12")).toBe(true)
    expect(drifted.alerts.some((a) => a.source === "stack_skill" && a.packageName === "@opencode/plugin" && a.installedVersion === "2.4.4")).toBe(true)
    expect(drifted.alerts.every((a) => a.plainSummary.length > 0 && a.suggestedCommand.length > 0)).toBe(true)

    // Execute via l3.ref_check outbox worker
    const dbPath = path.join(root, ".session-archive", "index.sqlite")
    const rw = initSyncDatabase(dbPath)
    try {
      commitWithOutbox(rw, {
        commandKind: "l3.enqueue_ref_check",
        effects: [{ effectType: L3_REF_CHECK_EFFECT_TYPE, dedupKey: "pins", payload: { projectRoot: root } }],
      })
    } finally {
      rw.close()
    }
    let outboxResult: ReturnType<typeof processL3RefCheckOutboxEffect> | null = null
    const workerStep = await runEffectWorkerOnce(
      dbPath,
      (effect) => {
        outboxResult = processL3RefCheckOutboxEffect(effect, root)
      },
      { leaseOwner: "test-l3-worker", effectTypes: [L3_REF_CHECK_EFFECT_TYPE] },
    )
    expect(workerStep.processed).toBe(true)
    expect(workerStep.outcome).toBe("completed")
    expect(outboxResult!.report.ok).toBe(false)
    expect(outboxResult!.report.alerts.length).toBe(drifted.alerts.length)

    // 2. Align all pins -> zero alerts!
    writeRel(
      root,
      "opencode.jsonc",
      JSON.stringify(
        {
          references: {
            "opencode-v2": { repository: "anomalyco/opencode", tag: "v2.4.4" },
            "opentui-solid": { repository: "anomalyco/opentui", branch: "main", description: "Pinned to @opentui/solid 0.9.12 and solid-js 1.9.17." },
          },
        },
        null,
        2,
      ),
    )
    writeRel(
      root,
      ".agents/skills/stack-opencode/SKILL.md",
      `---\nname: stack-opencode\n---\n**Pin:** \`stack:@opencode/plugin\` \`version:2.4.4\` \`checked:2026-12-04\`\n`,
    )
    const aligned = detectReferencePinDrift(root)
    expect(aligned.ok).toBe(true)
    expect(aligned.alerts).toEqual([])
    expect(aligned.checkedPinCount).toBeGreaterThanOrEqual(3)

    // 3. Live hivemind-substrate repository itself must report aligned (0 false-positive pin-drift alerts)
    const liveRepoRoot = path.resolve(import.meta.dir, "..")
    const liveReport = detectReferencePinDrift(liveRepoRoot)
    expect(liveReport.ok).toBe(true)
    expect(liveReport.checkedPinCount).toBeGreaterThanOrEqual(4)
    expect(liveReport.alerts).toEqual([])
  })
})

const BANNED_HUMAN_STRINGS = [
  "PageRank",
  "GOD FILE",
  "GOD SYMBOL",
  "HIDDEN COUPLING",
  "AST estimate",
  "FRESH",
  "SLICE",
  "STALE",
  "interface ",
  "ses_",
] as const

describe("CTL4-02: Plain-English 3:Actions workflow nudges & live 100x32 OpenTUI render", () => {
  test("renders stale-test, governance drift, pin-drift, and recurring-error nudges at 100x32 with [y] actionability and zero raw compiler dumps or banned tokens", async () => {
    const root = makeTmpDir()
    writeRel(root, "src/auth.ts", "export const ok = true\n")
    writeRel(root, "test/auth.test.ts", "export const pass = true\n")
    writeRel(root, "node_modules/@opencode/plugin/package.json", JSON.stringify({ name: "@opencode/plugin", version: "2.4.4" }))
    writeRel(root, "opencode.json", JSON.stringify({ references: { "opencode-v2": { repository: "anomalyco/opencode", tag: "v2.4.1" } } }))
    writeRel(
      root,
      ".planning/phases/p1/tickets/T-DRIFT.md",
      `---\nid: T-DRIFT\nkind: ticket\nuri: hm://test/tickets/T-DRIFT\ntitle: "Drifted"\nstatus: active\ncode_anchors: [src/missing.ts]\n---\n# Drifted\n`,
    )

    const dbPath = path.join(root, ".session-archive", "index.sqlite")
    const rw = initSyncDatabase(dbPath)
    let nudges: ReturnType<typeof buildWorkflowNudges> = []
    try {
      syncGovernanceGraph(rw, root)
      const failR = recordVerificationReceipt(rw, {
        receiptId: "rcpt-ui-fail",
        sessionId: "ses_ui_1",
        canonicalRoot: root,
        testCommand: "bun test test/auth.test.ts",
        testPaths: ["test/auth.test.ts"],
        exitCode: 1,
        reqAnchors: ["REQ-CTL-09"],
        executedAt: 1000,
      })
      writeRel(root, "src/auth.ts", "export const ok = false\n")
      const passR = recordVerificationReceipt(rw, {
        receiptId: "rcpt-ui-pass",
        sessionId: "ses_ui_1",
        canonicalRoot: root,
        testCommand: "bun test test/auth.test.ts",
        testPaths: ["test/auth.test.ts"],
        exitCode: 0,
        reqAnchors: ["REQ-CTL-09"],
        executedAt: 2000,
      })
      synthesizeErrorPattern(rw, {
        failingReceiptId: failR.receiptUri,
        passingReceiptId: passR.receiptUri,
        rawErrorOutput: "TypeError: Cannot read properties of null\n    at validateAuth (/tmp/ws/src/auth.ts:12:4)",
        changedFiles: ["src/auth.ts"],
        repairDiffSummary: "Check null session before validating auth state",
      })
      // Edit code again after passing receipt so closeout becomes stale
      writeRel(root, "src/auth.ts", "export const ok = true // post-pass edit\n")

      const closeout = verifyCloseoutReceipt(rw, { canonicalRoot: root, reqAnchors: ["REQ-CTL-09"] })
      const driftAudit = runL2DriftAudit(rw, root)
      const pinDrift = detectReferencePinDrift(root)
      const errorPatterns = queryRecurringErrorPatterns(rw)

      nudges = buildWorkflowNudges({
        worktreeRoot: root,
        sessionId: "ses_ui_1",
        testCommand: "bun test test/auth.test.ts",
        closeout,
        driftAudit,
        pinDrift,
        errorPatterns,
      })
    } finally {
      rw.close()
    }

    expect(nudges.length).toBe(4)
    expect(nudges.every((n) => n.kind === "nudge" && n.primaryKey === "y")).toBe(true)

    const [state, setState] = createSignal(
      createCockpitState({
        activeTab: "actions",
        actions: nudges,
        lastReceipt: {
          receiptUri: "hm://verification-receipt/ses_ui_1/rcpt_fail",
          sessionId: "ses_ui_1",
          command: "bun test test/auth.test.ts",
          cwd: root,
          exitCode: 1,
          outcome: "fail",
          checksFresh: false,
          gitHeadSha: "non-git",
          worktreeTreeSha: "a".repeat(64),
          testFilesSha256: {},
          stdoutExcerpt: "",
          stderrExcerpt: "src/auth.ts(12,4): error TS2322: Type 'null' is not assignable\n    at validateAuth (/tmp/ws/src/auth.ts:12:4)",
          durationMs: 42,
          executedAt: "2026-12-04T06:00:00.000Z",
        },
      }),
    )

    let triggeredCount = 0
    let triggeredCommand = ""
    const screen = await testRender(
      () =>
        CockpitView({
          state,
          snapshot: () => buildCockpitSnapshot(state()),
          onDispatch: (evt) => setState((prev) => reduceCockpitState(prev, evt)),
          onRunTests: () => {
            triggeredCount += 1
            const open = state().actions.filter((a) => !a.resolved)
            triggeredCommand = open[state().selectedIndices.actions]?.command ?? ""
          },
        }),
      { width: 100, height: 32 },
    )
    try {
      await screen.renderOnce()
      const frame = screen.captureCharFrame()

      // Plain-English workflow nudge titles & specific badges appear cleanly at 100x32
      expect(frame).toContain("[TESTS]")
      expect(frame).toContain("[DRIFT]")
      expect(frame).toContain("[PINS]")
      expect(frame).toContain("[PATTERN]")
      expect(frame).toContain("Run impacted tests after code edits")
      expect(frame).toContain("Refresh drifted governance anchors")
      expect(frame).toContain("Align pinned reference opencode-v2")
      expect(frame).toContain("Review recurring fix pattern for src/auth.ts")
      expect(frame).toContain("[y]")

      // Zero raw compiler/stack dumps and zero banned mechanical strings
      expect(frame).not.toContain("error TS2322")
      expect(frame).not.toContain("at validateAuth (")
      for (const banned of BANNED_HUMAN_STRINGS) {
        expect(frame).not.toContain(banned)
      }

      // Pressing [y] triggers the selected workflow nudge cleanly
      screen.mockInput.pressKey("y")
      await screen.renderOnce()
      expect(triggeredCount).toBe(1)
      expect(triggeredCommand).toBe("bun test test/auth.test.ts")
    } finally {
      await screen.dispose()
    }
  })
})

describe("CTL4-02: substrate.gov tool router (read-only + ValidationError) & outbox wiring", () => {
  test("routes readiness, drift, verify, onboard, kb, and pin_drift strictly read-only and throws ValidationError on bogus action", async () => {
    const root = makeTmpDir()
    writeRel(root, "AGENTS.md", "# Agents\n")
    writeRel(root, "src/service.ts", "export const run = () => 1\n")
    writeRel(root, "test/service.test.ts", "export const ok = true\n")
    writeRel(root, "node_modules/@opencode/plugin/package.json", JSON.stringify({ name: "@opencode/plugin", version: "2.4.4" }))
    writeRel(
      root,
      "opencode.json",
      JSON.stringify({ references: { "opencode-v2": { repository: "anomalyco/opencode", tag: "v2.4.1" } } }),
    )

    const archiveDir = path.join(root, ".session-archive")
    const indexDbPath = path.join(archiveDir, "index.sqlite")
    const valve = new WorkingSetValve({ readOnlyArchiveDir: archiveDir, canonicalRoot: root })
    const worker = createBackgroundWorker({
      canonicalRoot: root,
      activeWorktreeRoot: root,
      projectID: "proj_gov",
      archiveDir,
      dbPath: path.join(root, "missing-host.db"),
      indexDbPath,
      valve,
      pendingSignals: new Map(),
      getRpcHandle: () => null,
    })

    interface RegisteredToolDef {
      readonly name: string
      readonly execute: (
        input: Record<string, unknown>,
        ctx: { readonly sessionID: string },
      ) => Promise<{ readonly content: string; readonly metadata: Record<string, unknown> }>
    }
    const added: RegisteredToolDef[] = []
    const fakeCtx = {
      tool: {
        transform: async (fn: (editor: { namespace: () => void; add: (def: RegisteredToolDef) => void }) => void) => {
          fn({ namespace: () => {}, add: (def) => added.push(def) })
        },
      },
    } as unknown as Plugin.Context

    await registerSubstrateTools(fakeCtx, {
      activeWorktreeRoot: root,
      dbPath: path.join(root, "missing-host.db"),
      indexDbPath,
      codemode: true,
      valve,
      backgroundWorker: worker,
    })
    const govTool = added.find((t) => t.name === "gov")!
    expect(govTool).toBeDefined()

    // 1. Cold repo: all read-only actions succeed without creating index.sqlite
    const ctx = { sessionID: "ses_gov_tool" }
    const readiness = await govTool.execute({ action: "readiness" }, ctx)
    expect(readiness.metadata.readiness).toBe("partial")
    expect(String(readiness.content)).toContain("AGENTS.md")

    const driftCold = await govTool.execute({ action: "drift" }, ctx)
    expect(driftCold.metadata.driftOk).toBe(true)

    const pinDriftCold = await govTool.execute({ action: "pin_drift" }, ctx)
    expect(pinDriftCold.metadata.aligned).toBe(false)
    expect(pinDriftCold.metadata.alertCount).toBe(1)

    const verifyCold = await govTool.execute({ action: "verify", reqAnchors: ["REQ-CTL-09"] }, ctx)
    expect(verifyCold.metadata.verified).toBe(false)
    expect(verifyCold.metadata.reason).toBe("no_receipt")

    const kbCold = await govTool.execute({ action: "kb" }, ctx)
    expect(kbCold.metadata.patternCount).toBe(0)

    const onboardCold = await govTool.execute({ action: "onboard" }, ctx)
    expect(onboardCold.metadata.tokens as number).toBeLessThanOrEqual(600)

    expect(existsSync(indexDbPath)).toBe(false)

    // 2. Invalid action & invalid params throw typed ValidationError
    await expect(govTool.execute({ action: "bogus" }, ctx)).rejects.toBeInstanceOf(ValidationError)
    await expect(govTool.execute({ action: "verify", reqAnchors: [""] }, ctx)).rejects.toBeInstanceOf(ValidationError)

    // 3. Seed verified receipt + grounded error pattern + l2.drift_audit / l3.ref_check outbox effects
    const rw = initSyncDatabase(indexDbPath)
    try {
      const f = recordVerificationReceipt(rw, {
        receiptId: "rcpt-tool-fail",
        sessionId: "ses_gov_tool",
        canonicalRoot: root,
        testCommand: "bun test test/service.test.ts",
        testPaths: ["test/service.test.ts"],
        exitCode: 1,
        reqAnchors: ["REQ-CTL-09"],
        executedAt: 1000,
      })
      writeRel(root, "src/service.ts", "export const run = () => 2\n")
      const p = recordVerificationReceipt(rw, {
        receiptId: "rcpt-tool-pass",
        sessionId: "ses_gov_tool",
        canonicalRoot: root,
        testCommand: "bun test test/service.test.ts",
        testPaths: ["test/service.test.ts"],
        exitCode: 0,
        reqAnchors: ["REQ-CTL-09"],
        executedAt: 2000,
      })
      synthesizeErrorPattern(rw, {
        failingReceiptId: f.receiptUri,
        passingReceiptId: p.receiptUri,
        rawErrorOutput: "AssertionError: expected 2",
        changedFiles: ["src/service.ts"],
        repairDiffSummary: "Return 2 from run()",
      })
      commitWithOutbox(rw, {
        commandKind: "ctl4.enqueue_checks",
        effects: [
          { effectType: "l2.drift_audit", dedupKey: "ws", payload: { projectRoot: root } },
          { effectType: "l3.ref_check", dedupKey: "pins", payload: { projectRoot: root } },
        ],
      })
    } finally {
      rw.close()
    }

    // Drain outbox via backgroundWorker.syncSession
    await worker.syncSession({ sessionID: "ses_gov_tool" })
    const roCheck = openReadOnlyIndexDatabase(indexDbPath)
    try {
      const statuses = roCheck
        .query("SELECT effect_type, status FROM effect_outbox WHERE effect_type IN ('l2.drift_audit', 'l3.ref_check') ORDER BY effect_type")
        .all() as Array<{ effect_type: string; status: string }>
      expect(statuses).toEqual([
        { effect_type: "l2.drift_audit", status: "completed" },
        { effect_type: "l3.ref_check", status: "completed" },
      ])
      const indexedDocs = (roCheck.query("SELECT COUNT(*) AS c FROM governance_doc").get() as { c: number }).c
      expect(indexedDocs).toBeGreaterThanOrEqual(1)
    } finally {
      roCheck.close()
    }

    // Verify PASS via substrate.gov, then edit code -> Verify FAIL (stale_worktree_tree_sha)
    const verifyPass = await govTool.execute({ action: "verify", reqAnchors: ["REQ-CTL-09"] }, ctx)
    expect(verifyPass.metadata.verified).toBe(true)
    expect(String(verifyPass.content)).toContain("PASS")

    const kbWarm = await govTool.execute({ action: "kb", query: "AssertionError" }, ctx)
    expect(kbWarm.metadata.patternCount).toBe(1)

    writeRel(root, "src/service.ts", "export const run = () => 3\n")
    const verifyStale = await govTool.execute({ action: "verify", reqAnchors: ["REQ-CTL-09"] }, ctx)
    expect(verifyStale.metadata.verified).toBe(false)
    expect(verifyStale.metadata.reason).toBe("stale_worktree_tree_sha")
  })
})

describe("CTL4-02 remediation regressions (4 MAJOR + 5 MINOR)", () => {
  test("MAJOR #1: hashes src/tx-rollback-handler.ts (only excludes top-level *-rollback-*) and isolates cross-worktree receipts", () => {
    const rootA = initTempGitWorkspace()
    const rootB = initTempGitWorkspace()
    writeRel(rootA, "src/tx-rollback-handler.ts", "export const rollbackTx = () => 'v1'\n")
    writeRel(rootA, "foo-rollback-bak/ignored.ts", "export const ignored = 1\n")
    runGit(rootA, ["add", "src/tx-rollback-handler.ts"])
    runGit(rootA, ["commit", "-q", "-m", "add tx rollback handler"])

    const dbPath = path.join(rootA, ".session-archive", "index.sqlite")
    const rw = initSyncDatabase(dbPath)
    try {
      const recA = recordVerificationReceipt(rw, {
        receiptId: "rcpt-ws-a",
        sessionId: "ses_iso",
        canonicalRoot: rootA,
        testCommand: "bun test test/math.test.ts",
        testPaths: ["test/math.test.ts"],
        exitCode: 0,
        reqAnchors: ["REQ-CTL-09"],
      })

      // Mutating top-level foo-rollback-bak/** MUST NOT invalidate worktree_tree_sha
      writeRel(rootA, "foo-rollback-bak/ignored.ts", "export const ignored = 2\n")
      expect(verifyCloseoutReceipt(rw, { canonicalRoot: rootA, reqAnchors: ["REQ-CTL-09"] }).ok).toBe(true)

      // Mutating src/tx-rollback-handler.ts MUST invalidate worktree_tree_sha
      writeRel(rootA, "src/tx-rollback-handler.ts", "export const rollbackTx = () => 'v2'\n")
      const afterNestedRollbackEdit = verifyCloseoutReceipt(rw, {
        canonicalRoot: rootA,
        receiptId: recA.receiptUri,
        reqAnchors: ["REQ-CTL-09"],
      })
      expect(afterNestedRollbackEdit.ok).toBe(false)
      expect(afterNestedRollbackEdit.reason).toBe("stale_worktree_tree_sha")

      // Workspace B has 0 receipts and MUST NOT inherit Workspace A's receipt
      const crossWs = verifyCloseoutReceipt(rw, { canonicalRoot: rootB, reqAnchors: ["REQ-CTL-09"] })
      expect(crossWs.ok).toBe(false)
      expect(crossWs.reason).toBe("no_receipt")
      expect(crossWs.receiptUri).toBeNull()
    } finally {
      rw.close()
    }
  })

  test("MAJOR #2: rejects empty test_files_sha256_json, duplicate normalized keys, absolute paths, dangling escaping symlink, dir path, and missing caller testPaths", () => {
    const parent = makeTmpDir()
    const root = path.join(parent, "repo")
    mkdirSync(root, { recursive: true })
    writeRel(root, "src/a.ts", "export const a = 1\n")
    writeRel(root, "test/a.test.ts", "export const ok = true\n")
    mkdirSync(path.join(root, "test/subdir"), { recursive: true })
    // Dangling symlink pointing outside projectRoot
    symlinkSync(path.join(parent, "missing-outside.test.ts"), path.join(root, "test/dangling-escape.test.ts"))

    expect(() => computeExecutedTestFilesHash(root, ["test/dangling-escape.test.ts"])).toThrow(/escape|outside/i)
    expect(() => computeExecutedTestFilesHash(root, ["test/subdir"])).toThrow(/regular file|directory/i)

    const liveTree = computeCodeTreeHash(root).worktreeTreeSha
    const realHash = computeExecutedTestFilesHash(root, ["test/a.test.ts"]).files["test/a.test.ts"]!

    const dbPath = path.join(root, ".session-archive", "index.sqlite")
    const rw = initSyncDatabase(dbPath)
    try {
      const insertRaw = (uri: string, testFilesJson: string, executedAt: number) => {
        rw.query(
          `INSERT OR REPLACE INTO verification_receipt (
             receipt_uri, session_id, turn_index, command, cwd, exit_code, outcome,
             git_head_sha, worktree_tree_sha, test_files_sha256_json, output_blob_sha, duration_ms, executed_at
           ) VALUES (?, 'ses_tamper', 1, 'bun test', ?, 0, 'pass', 'non-git', ?, ?, null, 5, ?)`,
        ).run(uri, root, liveTree, testFilesJson, executedAt)
        rw.query(
          "INSERT OR REPLACE INTO provenance_edge (src_uri, dst_uri, relation, session_id, created_at) VALUES (?, 'hm://req/REQ-CTL-09', 'verifies', 'ses_tamper', ?)",
        ).run(uri, executedAt)
      }

      // 1. Empty string test_files_sha256_json
      insertRaw("hm://receipt/empty-json", "", 1000)
      expect(verifyCloseoutReceipt(rw, { canonicalRoot: root, receiptId: "hm://receipt/empty-json" }).reason).toBe(
        "tampered_test_files",
      )

      // 2. Duplicate normalized keys (tampered entry shadowed by valid ./ alias)
      insertRaw(
        "hm://receipt/dup-keys",
        JSON.stringify({ "test/a.test.ts": "0".repeat(64), "./test/a.test.ts": realHash }),
        1100,
      )
      expect(verifyCloseoutReceipt(rw, { canonicalRoot: root, receiptId: "hm://receipt/dup-keys" }).reason).toBe(
        "tampered_test_files",
      )

      // 3. Absolute path laundering "/test/a.test.ts"
      insertRaw("hm://receipt/abs-key", JSON.stringify({ "/test/a.test.ts": realHash }), 1200)
      expect(verifyCloseoutReceipt(rw, { canonicalRoot: root, receiptId: "hm://receipt/abs-key" }).reason).toBe(
        "tampered_test_files",
      )

      // 4. Caller-provided testPaths missing from receipt's {}
      insertRaw("hm://receipt/empty-map", "{}", 1300)
      const missingCallerPath = verifyCloseoutReceipt(rw, {
        canonicalRoot: root,
        receiptId: "hm://receipt/empty-map",
        testPaths: ["test/a.test.ts"],
      })
      expect(missingCallerPath.ok).toBe(false)
      expect(missingCallerPath.reason).toBe("tampered_test_files")
      expect(missingCallerPath.tamperedTestFiles).toContain("test/a.test.ts")
    } finally {
      rw.close()
    }
  })

  test("MAJOR #4: synthesizeErrorPattern rejects exit_code=0+unknown, mismatched cwd, and is idempotent on identical (fail, pass) replay", () => {
    const rootA = makeTmpDir()
    const rootB = makeTmpDir()
    writeRel(rootA, "src/x.ts", "export const x = 1\n")
    writeRel(rootA, "test/x.test.ts", "export {}\n")
    writeRel(rootB, "src/x.ts", "export const x = 2\n")
    writeRel(rootB, "test/x.test.ts", "export {}\n")

    const dbPath = path.join(rootA, ".session-archive", "index.sqlite")
    const rw = initSyncDatabase(dbPath)
    try {
      const unknownZero = recordVerificationReceipt(rw, {
        receiptId: "rcpt-unknown-0",
        sessionId: "ses_kb4",
        canonicalRoot: rootA,
        testCommand: "bun test test/x.test.ts",
        testPaths: ["test/x.test.ts"],
        exitCode: 0,
        outcome: "unknown",
        reqAnchors: ["REQ-CTL-09"],
        executedAt: 1000,
      })
      const failA = recordVerificationReceipt(rw, {
        receiptId: "rcpt-fail-a",
        sessionId: "ses_kb4",
        canonicalRoot: rootA,
        testCommand: "bun test test/x.test.ts",
        testPaths: ["test/x.test.ts"],
        exitCode: 1,
        reqAnchors: ["REQ-CTL-09"],
        executedAt: 1500,
      })
      const passB = recordVerificationReceipt(rw, {
        receiptId: "rcpt-pass-b",
        sessionId: "ses_kb4",
        canonicalRoot: rootB,
        testCommand: "bun test test/x.test.ts",
        testPaths: ["test/x.test.ts"],
        exitCode: 0,
        reqAnchors: ["REQ-CTL-09"],
        executedAt: 2000,
      })
      writeRel(rootA, "src/x.ts", "export const x = 3\n")
      const passA = recordVerificationReceipt(rw, {
        receiptId: "rcpt-pass-a",
        sessionId: "ses_kb4",
        canonicalRoot: rootA,
        testCommand: "bun test test/x.test.ts",
        testPaths: ["test/x.test.ts"],
        exitCode: 0,
        reqAnchors: ["REQ-CTL-09"],
        executedAt: 2500,
      })

      // 1. exit_code=0 + outcome="unknown" MUST be rejected as failing leg
      const rUnknown = synthesizeErrorPattern(rw, {
        failingReceiptId: unknownZero.receiptUri,
        passingReceiptId: passA.receiptUri,
        rawErrorOutput: "TypeError: invalid state",
        changedFiles: ["src/x.ts"],
        repairDiffSummary: "fix state",
      })
      expect(rUnknown.recorded).toBe(false)
      if (!rUnknown.recorded) expect(rUnknown.reason).toBe("failing_receipt_did_not_fail")

      // 2. Mismatched workspace cwd between failing and passing receipts MUST be rejected
      const rCrossWs = synthesizeErrorPattern(rw, {
        failingReceiptId: failA.receiptUri,
        passingReceiptId: passB.receiptUri,
        rawErrorOutput: "TypeError: invalid state",
        changedFiles: ["src/x.ts"],
        repairDiffSummary: "fix state",
      })
      expect(rCrossWs.recorded).toBe(false)
      if (!rCrossWs.recorded) expect(rCrossWs.reason).toBe("mismatched_workspace_cwd")

      // 3. First valid synthesis records occurrences=1; replaying exact same (failA, passA) stays occurrences=1!
      const first = synthesizeErrorPattern(rw, {
        failingReceiptId: failA.receiptUri,
        passingReceiptId: passA.receiptUri,
        rawErrorOutput: "TypeError: invalid state",
        changedFiles: ["src/x.ts"],
        repairDiffSummary: "Initialize x before reading",
      })
      expect(first.recorded).toBe(true)
      if (first.recorded) expect(first.pattern.occurrences).toBe(1)

      const replay = synthesizeErrorPattern(rw, {
        failingReceiptId: failA.receiptUri,
        passingReceiptId: passA.receiptUri,
        rawErrorOutput: "TypeError: invalid state",
        changedFiles: ["src/x.ts"],
        repairDiffSummary: "Initialize x before reading",
      })
      expect(replay.recorded).toBe(true)
      if (replay.recorded) {
        expect(replay.created).toBe(false)
        expect(replay.pattern.occurrences).toBe(1)
      }

      // 4. Second DISTINCT (failA2, passA2) pair increments occurrences to 2
      writeRel(rootA, "src/x.ts", "export const x = 4\n")
      const failA2 = recordVerificationReceipt(rw, {
        receiptId: "rcpt-fail-a2",
        sessionId: "ses_kb4",
        canonicalRoot: rootA,
        testCommand: "bun test test/x.test.ts",
        testPaths: ["test/x.test.ts"],
        exitCode: 1,
        reqAnchors: ["REQ-CTL-09"],
        executedAt: 3000,
      })
      writeRel(rootA, "src/x.ts", "export const x = 5\n")
      const passA2 = recordVerificationReceipt(rw, {
        receiptId: "rcpt-pass-a2",
        sessionId: "ses_kb4",
        canonicalRoot: rootA,
        testCommand: "bun test test/x.test.ts",
        testPaths: ["test/x.test.ts"],
        exitCode: 0,
        reqAnchors: ["REQ-CTL-09"],
        executedAt: 3500,
      })
      const distinctSecond = synthesizeErrorPattern(rw, {
        failingReceiptId: failA2.receiptUri,
        passingReceiptId: passA2.receiptUri,
        rawErrorOutput: "TypeError: invalid state",
        changedFiles: ["src/x.ts"],
        repairDiffSummary: "Guard state transition",
      })
      expect(distinctSecond.recorded).toBe(true)
      if (distinctSecond.recorded) expect(distinctSecond.pattern.occurrences).toBe(2)

      // 5. NaN/Infinity options in queryRecurringErrorPatterns degrade safely
      expect(queryRecurringErrorPatterns(rw, { minOccurrences: Number.NaN, limit: Number.POSITIVE_INFINITY }).length).toBe(1)
    } finally {
      rw.close()
    }
  })

  test("MAJOR #3 & MINOR #5: pin-drift uses valid CLI audit command, audit/onboard include pin-drift & KB hints <= 600 tok, and ActionsTab truncates long details with ellipsis at 100x32", async () => {
    const root = makeTmpDir()
    writeRel(root, "AGENTS.md", "# Agents\n")
    writeRel(root, "src/deep/module/path.ts", "export const m = 1\n")
    writeRel(root, "test/path.test.ts", "export {}\n")
    writeRel(root, "node_modules/@opencode/plugin/package.json", JSON.stringify({ name: "@opencode/plugin", version: "2.4.4" }))
    writeRel(
      root,
      "opencode.json",
      JSON.stringify({ references: { "opencode-v2": { repository: "anomalyco/opencode", tag: "v2.4.1" } } }),
    )

    const pinReport = detectReferencePinDrift(root)
    expect(pinReport.ok).toBe(false)
    expect(pinReport.alerts[0]!.suggestedCommand).toBe("bun run substrate gov audit")

    const dbPath = path.join(root, ".session-archive", "index.sqlite")
    const rw = initSyncDatabase(dbPath)
    try {
      const f = recordVerificationReceipt(rw, {
        receiptId: "rcpt-onb-fail",
        sessionId: "ses_onb",
        canonicalRoot: root,
        testCommand: "bun test test/path.test.ts",
        testPaths: ["test/path.test.ts"],
        exitCode: 1,
        reqAnchors: ["REQ-CTL-09"],
        executedAt: 1000,
      })
      writeRel(root, "src/deep/module/path.ts", "export const m = 2\n")
      const p = recordVerificationReceipt(rw, {
        receiptId: "rcpt-onb-pass",
        sessionId: "ses_onb",
        canonicalRoot: root,
        testCommand: "bun test test/path.test.ts",
        testPaths: ["test/path.test.ts"],
        exitCode: 0,
        reqAnchors: ["REQ-CTL-09"],
        executedAt: 2000,
      })
      synthesizeErrorPattern(rw, {
        failingReceiptId: f.receiptUri,
        passingReceiptId: p.receiptUri,
        rawErrorOutput: "RangeError: invalid length in deep path handler",
        changedFiles: ["src/deep/module/path.ts"],
        repairDiffSummary: "Clamp bounds before slicing extraordinarily long workspace configuration buffer path segments safely",
      })

      const { dispatchGovernanceToolAction } = await import("../src/governance/closeout-gate.ts")
      const auditOut = dispatchGovernanceToolAction(rw, root, "audit")
      expect(auditOut.metadata.pinDriftAlertCount).toBe(1)
      expect(auditOut.markdown).toContain("Pin Drift")

      const onboardOut = dispatchGovernanceToolAction(rw, root, "onboard")
      expect(onboardOut.metadata.tokens as number).toBeLessThanOrEqual(600)
      expect(onboardOut.markdown).toContain("opencode-v2")
      expect(onboardOut.markdown).toContain("RangeError")

      const nudges = buildWorkflowNudges({
        worktreeRoot: root,
        pinDrift: pinReport,
        errorPatterns: queryRecurringErrorPatterns(rw),
      })
      expect(nudges[0]!.command).toBe("bun run substrate gov audit")

      const [state, setState] = createSignal(createCockpitState({ activeTab: "actions", actions: nudges }))
      const screen = await testRender(
        () =>
          CockpitView({
            state,
            snapshot: () => buildCockpitSnapshot(state()),
            onDispatch: (evt) => setState((prev) => reduceCockpitState(prev, evt)),
          }),
        { width: 100, height: 32 },
      )
      try {
        await screen.renderOnce()
        const frame = screen.captureCharFrame()
        expect(frame).toContain("[PINS]")
        expect(frame).toContain("[PATTERN]")
        expect(frame).toContain("…")
      } finally {
        await screen.dispose()
      }
    } finally {
      rw.close()
    }
  })
})
