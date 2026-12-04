import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"
import type { Plugin } from "@opencode/plugin"
import {
  assessGovernanceReadiness,
  createL2OnboardingTransitionPublisher,
  parseJsonc,
  parseYamlFrontmatter,
  processL2DriftOutboxEffect,
  publishL2OnboardingTransition,
  runL2DriftAudit,
  syncGovernanceGraph,
  synthesizeL2OnboardingBlock,
} from "../src/governance/index.ts"
import { estimateTokens, sha256Hex } from "../src/archive/primitives.ts"
import { commitWithOutbox, runEffectWorkerOnce } from "../src/honeycomb/outbox-repo.ts"
import { initSyncDatabase, openReadOnlyIndexDatabase } from "../src/honeycomb/schema-ddl.ts"
import {
  createHostOnboardingPublisher,
  registerLifecycleHooks,
} from "../src/opencode/lifecycle-hooks.ts"
import {
  SUBSTRATE_ONBOARDING_ENTRY_KEY,
  applyContextHookInMemory,
} from "../src/viewports/context-hook.ts"
import { WorkingSetValve } from "../src/viewports/valve-state.ts"
import { makeTmpDir } from "./helpers.ts"

const REPO_ROOT = path.resolve(import.meta.dir, "..")

function snapshotDirTree(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const abs = path.join(dir, entry.name)
      const rel = path.relative(root, abs)
      if (entry.isDirectory()) {
        out.push(`D:${rel}`)
        walk(abs)
      } else {
        const st = statSync(abs)
        out.push(`F:${rel}:${st.size}:${Math.trunc(st.mtimeMs)}`)
      }
    }
  }
  walk(root)
  return out
}

function seedCompleteGovernanceFixture(root: string, options?: {
  rulesJson?: string
  skillsJson?: string
  opencodeJson?: string
  stateLines?: number
  usePlanningSkeleton?: boolean
  useGlossaryMap?: boolean
  useOpencodeJsonc?: boolean
}): void {
  const mk = (rel: string, content: string) => {
    const abs = path.join(root, rel)
    mkdirSync(path.dirname(abs), { recursive: true })
    writeFileSync(abs, content, "utf8")
  }

  mk("AGENTS.md", "# AGENTS\n")
  for (const doc of [
    "docs/agents/issue-tracker.md",
    "docs/agents/triage-labels.md",
    "docs/agents/domain.md",
    "docs/agents/artifacts.md",
    "docs/agents/harness-and-agents.md",
  ]) {
    mk(doc, `# ${doc}\n`)
  }

  const skeletonPrefix = options?.usePlanningSkeleton === false ? "" : ".planning/"
  mk(`${skeletonPrefix}PROJECT.md`, "# Project\n")
  mk(`${skeletonPrefix}ROADMAP.md`, "# Roadmap\n")
  const stateLineCount = options?.stateLines ?? 12
  mk(
    `${skeletonPrefix}STATE.md`,
    Array.from({ length: stateLineCount }, (_, i) => (i === 0 ? "# State" : `- line ${i + 1}`)).join("\n") + "\n",
  )

  mk(options?.useGlossaryMap ? "GLOSSARY-MAP.md" : "GLOSSARY.md", "# Glossary\n")
  mk("STRUCTURE.md", "# Structure\n")

  mk(
    ".agents/rules.json",
    options?.rulesJson ?? JSON.stringify({ entries: [{ path: "/abs/workspace/AGENTS.md" }] }, null, 2),
  )
  mk(
    ".agents/skills.json",
    options?.skillsJson ??
      JSON.stringify(
        {
          inherits: [{ path: "/abs/workspace/.agents/skills.json" }],
          entries: [{ path: "/abs/repo/.agents/skills" }],
        },
        null,
        2,
      ),
  )

  const ocName = options?.useOpencodeJsonc ? "opencode.jsonc" : "opencode.json"
  mk(
    ocName,
    options?.opencodeJson ??
      JSON.stringify(
        {
          $schema: "https://opencode.ai/config.json",
          references: {
            "opencode-v2": { repository: "anomalyco/opencode", branch: "v2" },
            "steward-local": { path: "../hivemind-steward-oc-devin-dev" },
          },
        },
        null,
        2,
      ),
  )
}

describe("CTL4-01: L2 GovernanceReadiness (non-destructive)", () => {
  test("classifies empty directory as uninitialized and creates zero files on disk", () => {
    const emptyDir = makeTmpDir()
    const before = snapshotDirTree(emptyDir)

    const report = assessGovernanceReadiness(emptyDir)

    const after = snapshotDirTree(emptyDir)
    expect(after).toEqual(before)
    expect(after).toEqual([])
    expect(report.status).toBe("uninitialized")
    expect(report.present).toEqual([])
    expect(report.missing.length).toBeGreaterThanOrEqual(11)
    expect(report.tildePathViolations).toEqual([])
    expect(report.references.referenceCount).toBe(0)
    expect(report.stateBudget.path).toBeNull()
    expect(report.stateBudget.lineCount).toBeNull()
    expect(report.stateBudget.withinLimit).toBe(false)
  })

  test("flags isolated STATE.md > 60 lines without tilde violations, reports withinLimit:false when STATE.md is missing, and rejects unterminated JSONC block comments", () => {
    const overLimitDir = makeTmpDir()
    seedCompleteGovernanceFixture(overLimitDir, { stateLines: 65 })
    const overReport = assessGovernanceReadiness(overLimitDir)
    expect(overReport.tildePathViolations).toEqual([])
    expect(overReport.missing).toEqual([])
    expect(overReport.stateBudget.lineCount).toBe(65)
    expect(overReport.stateBudget.withinLimit).toBe(false)
    expect(overReport.warnings.some((w) => w.includes("65 lines exceeds 60-line budget"))).toBe(true)

    const missingStateDir = makeTmpDir()
    seedCompleteGovernanceFixture(missingStateDir)
    rmSync(path.join(missingStateDir, ".planning/STATE.md"))
    const missingStateReport = assessGovernanceReadiness(missingStateDir)
    expect(missingStateReport.missing).toContain("STATE.md")
    expect(missingStateReport.stateBudget.path).toBeNull()
    expect(missingStateReport.stateBudget.lineCount).toBeNull()
    expect(missingStateReport.stateBudget.withinLimit).toBe(false)

    expect(() => parseJsonc('{ /* unterminated block comment')).toThrow(/Unterminated block comment/i)
    const badJsoncDir = makeTmpDir()
    seedCompleteGovernanceFixture(badJsoncDir, {
      useOpencodeJsonc: true,
      opencodeJson: `{
  "references": { "a": { "path": "/tmp/a" } }
  /* forgot to close this comment
}`,
    })
    const badJsoncReport = assessGovernanceReadiness(badJsoncDir)
    expect(badJsoncReport.references.valid).toBe(false)
    expect(badJsoncReport.references.error).toContain("Unterminated block comment")
    expect(badJsoncReport.status).toBe("partial")
  })

  test("classifies partial fixture with ~/ tilde paths in .agents/*.json and flags tildePathViolations", () => {
    const dir = makeTmpDir()
    seedCompleteGovernanceFixture(dir, {
      rulesJson: JSON.stringify({ entries: [{ path: "~/Documents/coding-projects/AGENTS.md" }] }, null, 2),
      skillsJson: JSON.stringify(
        {
          inherits: [{ path: "~/.agents/skills.json" }],
          entries: [{ path: "/abs/ok/skills" }],
        },
        null,
        2,
      ),
      stateLines: 75,
    })
    const before = snapshotDirTree(dir)

    const report = assessGovernanceReadiness(dir)

    expect(snapshotDirTree(dir)).toEqual(before)
    expect(report.status).toBe("partial")
    expect(report.tildePathViolations.length).toBe(2)
    expect(report.tildePathViolations.map((v) => v.file).sort()).toEqual([
      ".agents/rules.json",
      ".agents/skills.json",
    ])
    expect(report.tildePathViolations.some((v) => v.value.startsWith("~/"))).toBe(true)
    expect(report.stateBudget.withinLimit).toBe(false)
    expect(report.stateBudget.lineCount).toBe(75)
    expect(report.warnings.some((w) => w.includes("60"))).toBe(true)
  })

  test("classifies complete fixture (including JSONC comments + GLOSSARY-MAP.md + root skeleton) as complete", () => {
    const dir = makeTmpDir()
    seedCompleteGovernanceFixture(dir, {
      usePlanningSkeleton: false,
      useGlossaryMap: true,
      useOpencodeJsonc: true,
      opencodeJson: `{
  // Comment with URL https://opencode.ai/config.json should not break parsing
  "$schema": "https://opencode.ai/config.json",
  /* Block comment */
  "references": {
    "ref-a": { "repository": "org/repo", "branch": "main" },
    "ref-b": { "path": "~/.local/share/opencode/log", "hidden": true },
  },
}`,
    })
    const before = snapshotDirTree(dir)

    const report = assessGovernanceReadiness(dir)

    expect(snapshotDirTree(dir)).toEqual(before)
    expect(report.status).toBe("complete")
    expect(report.missing).toEqual([])
    expect(report.tildePathViolations).toEqual([])
    expect(report.references.valid).toBe(true)
    expect(report.references.referenceCount).toBe(2)
    expect(report.stateBudget.withinLimit).toBe(true)
  })

  test("classifies live hivemind-substrate repository as complete with zero tilde violations", () => {
    const report = assessGovernanceReadiness(REPO_ROOT)

    expect(report.status).toBe("complete")
    expect(report.missing).toEqual([])
    expect(report.tildePathViolations).toEqual([])
    expect(report.references.valid).toBe(true)
    expect(report.references.referenceCount).toBeGreaterThanOrEqual(12)
    expect(report.stateBudget.withinLimit).toBe(true)
  })
})

describe("CTL4-01: L2 YAML frontmatter + hm:// governance graph & l2.drift_audit", () => {
  test("parses YAML frontmatter scalars, quoted strings, inline arrays, and block lists with zero external deps", () => {
    const parsed = parseYamlFrontmatter(`---
id: CTL4-01
kind: ticket
uri: hm://coding-projects/hivemind-substrate/tickets/CTL4-01
title: "L2 Governance, Graph & Onboarding"
status: engineering_verified
phase: living-governance-kb-and-action-automation
github_issue: 42
requirements: [REQ-CTL-09, REQ-CTL-02]
adr_anchors:
  - ADR-006
  - "ADR-004"
depends_on:
  - CTL1-02
  - CTL3-02
write_lease: [src/governance/readiness.ts, "src/governance/onboarding.ts"]
code_anchors: [src/governance/readiness.ts]
test_anchors: [test/governance-l2.test.ts]
updated: 2026-12-04
---
# Ticket Body
`)
    expect(parsed.hasFrontmatter).toBe(true)
    expect(parsed.id).toBe("CTL4-01")
    expect(parsed.kind).toBe("ticket")
    expect(parsed.uri).toBe("hm://coding-projects/hivemind-substrate/tickets/CTL4-01")
    expect(parsed.title).toBe("L2 Governance, Graph & Onboarding")
    expect(parsed.status).toBe("engineering_verified")
    expect(parsed.phase).toBe("living-governance-kb-and-action-automation")
    expect(parsed.githubIssue).toBe(42)
    expect(parsed.requirements).toEqual(["REQ-CTL-09", "REQ-CTL-02"])
    expect(parsed.adrAnchors).toEqual(["ADR-006", "ADR-004"])
    expect(parsed.dependencies).toEqual(["CTL1-02", "CTL3-02"])
    expect(parsed.writeLease).toEqual(["src/governance/readiness.ts", "src/governance/onboarding.ts"])
    expect(parsed.codeAnchors).toEqual(["src/governance/readiness.ts"])
    expect(parsed.testAnchors).toEqual(["test/governance-l2.test.ts"])
    expect(parsed.updatedAt).toBe("2026-12-04")

    const zeroIndented = parseYamlFrontmatter(`---
id: ZERO-01
adr_anchors:
- ADR-006
- "ADR-007"
requirements:
- REQ-CTL-09
---
# Zero-indented list body
`)
    expect(zeroIndented.adrAnchors).toEqual(["ADR-006", "ADR-007"])
    expect(zeroIndented.requirements).toEqual(["REQ-CTL-09"])
  })

  test("indexes YAML + hm:// docs into governance_doc/governance_edge, gates on content_sha256, and strictly excludes notes-for-human-used-only", () => {
    const dir = makeTmpDir()
    seedCompleteGovernanceFixture(dir)
    const write = (rel: string, text: string) => {
      const abs = path.join(dir, rel)
      mkdirSync(path.dirname(abs), { recursive: true })
      writeFileSync(abs, text, "utf8")
    }

    write("src/feature.ts", "export const ok = true\n")
    write("test/feature.test.ts", "export {}\n")
    write(
      ".planning/SPEC.md",
      `---
id: SPEC-TEST-01
kind: spec
uri: hm://test/spec/SPEC-TEST-01
title: "Test Spec"
status: approved
date: 2026-12-04
---
# Spec
`,
    )
    write(
      ".planning/architecture/ADR-006.md",
      `---
id: ADR-006
kind: adr
uri: hm://test/architecture/ADR-006
title: "Governance Budget"
status: accepted
date: 2026-12-04
---
# ADR-006
`,
    )
    write(
      ".planning/phases/p1/tickets/T-01.md",
      `---
id: T-01
kind: ticket
uri: hm://test/tickets/T-01
title: "Implement feature"
status: in_progress
phase: p1
github_issue: null
requirements: [REQ-CTL-09]
adr_anchors: [ADR-006]
dependencies: [SPEC-TEST-01]
write_lease: [src/feature.ts, test/feature.test.ts]
code_anchors: [src/feature.ts]
test_anchors: [test/feature.test.ts]
---
# T-01
`,
    )
    write(
      ".planning/notes-for-human-used-only/private-scratch.md",
      `---
id: SECRET-NOTE
kind: note
uri: hm://test/notes/SECRET-NOTE
title: "Private Human Scratch"
status: active
code_anchors: [src/does-not-exist-private.ts]
---
# Never index this folder!
`,
    )

    const dbPath = path.join(dir, ".session-archive", "index.sqlite")
    const db = initSyncDatabase(dbPath)
    try {
      const first = syncGovernanceGraph(db, dir)
      expect(first.upsertedCount).toBeGreaterThanOrEqual(8)
      expect(first.unchangedCount).toBe(0)

      const docs = db.query("SELECT uri, id, kind, rel_path, status FROM governance_doc").all() as Array<{
        uri: string
        id: string
        kind: string
        rel_path: string
        status: string
      }>
      expect(docs.some((d) => d.uri === "hm://test/tickets/T-01" && d.id === "T-01")).toBe(true)
      expect(docs.some((d) => d.uri === "hm://test/architecture/ADR-006")).toBe(true)
      expect(docs.some((d) => d.rel_path === "AGENTS.md")).toBe(true)
      expect(docs.some((d) => d.rel_path.includes("notes-for-human-used-only"))).toBe(false)
      expect(docs.some((d) => d.id === "SECRET-NOTE")).toBe(false)

      const edges = db
        .query("SELECT src_uri, dst_uri, relation FROM governance_edge WHERE src_uri = ? ORDER BY relation, dst_uri")
        .all("hm://test/tickets/T-01") as Array<{ src_uri: string; dst_uri: string; relation: string }>
      expect(edges).toContainEqual({
        src_uri: "hm://test/tickets/T-01",
        dst_uri: "hm://req/REQ-CTL-09",
        relation: "requires",
      })
      expect(edges).toContainEqual({
        src_uri: "hm://test/tickets/T-01",
        dst_uri: "hm://test/architecture/ADR-006",
        relation: "governed_by_adr",
      })
      expect(edges).toContainEqual({
        src_uri: "hm://test/tickets/T-01",
        dst_uri: "hm://test/spec/SPEC-TEST-01",
        relation: "depends_on",
      })
      expect(edges.some((e) => e.relation === "leases_path" && e.dst_uri === "path:src/feature.ts")).toBe(true)
      expect(edges.some((e) => e.relation === "binds_symbol" && e.dst_uri === "path:src/feature.ts")).toBe(true)
      expect(edges.some((e) => e.relation === "verified_by_test" && e.dst_uri === "test:test/feature.test.ts")).toBe(true)

      // Second sync with unchanged files must be content_sha256-gated (0 upserts)
      const second = syncGovernanceGraph(db, dir)
      expect(second.upsertedCount).toBe(0)
      expect(second.deletedCount).toBe(0)
      expect(second.unchangedCount).toBe(first.totalDocs)

      // Deleting a doc removes it cleanly on subsequent sync
      rmSync(path.join(dir, ".planning/phases/p1/tickets/T-01.md"))
      const third = syncGovernanceGraph(db, dir)
      expect(third.deletedCount).toBe(1)
      expect(
        db.query("SELECT COUNT(*) AS c FROM governance_edge WHERE src_uri = ?").get("hm://test/tickets/T-01"),
      ).toEqual({ c: 0 })

      // Reassigning a URI between two existing files keeps BOTH rows intact in governance_doc
      write(".planning/notes/a.md", "---\nid: DOC-A\nuri: hm://x/1\ntitle: A\nstatus: active\n---\n# A\n")
      write(".planning/notes/b.md", "---\nid: DOC-B\nuri: hm://x/2\ntitle: B\nstatus: active\n---\n# B\n")
      syncGovernanceGraph(db, dir)

      // a.md takes b.md's old URI (hm://x/2) while b.md moves to hm://x/3
      write(".planning/notes/a.md", "---\nid: DOC-A\nuri: hm://x/2\ntitle: A2\nstatus: active\n---\n# A2\n")
      write(".planning/notes/b.md", "---\nid: DOC-B\nuri: hm://x/3\ntitle: B3\nstatus: active\n---\n# B3\n")
      syncGovernanceGraph(db, dir)

      const reassigned = db
        .query("SELECT uri, rel_path FROM governance_doc WHERE rel_path IN ('.planning/notes/a.md', '.planning/notes/b.md') ORDER BY rel_path ASC")
        .all() as Array<{ uri: string; rel_path: string }>
      expect(reassigned).toEqual([
        { uri: "hm://x/2", rel_path: ".planning/notes/a.md" },
        { uri: "hm://x/3", rel_path: ".planning/notes/b.md" },
      ])

      // Full swap between two existing files (a.md <-> b.md) also preserves both rows
      write(".planning/notes/a.md", "---\nid: DOC-A\nuri: hm://x/3\ntitle: A3\nstatus: active\n---\n# A3\n")
      write(".planning/notes/b.md", "---\nid: DOC-B\nuri: hm://x/2\ntitle: B2\nstatus: active\n---\n# B2\n")
      syncGovernanceGraph(db, dir)
      const swapped = db
        .query("SELECT uri, rel_path FROM governance_doc WHERE rel_path IN ('.planning/notes/a.md', '.planning/notes/b.md') ORDER BY rel_path ASC")
        .all() as Array<{ uri: string; rel_path: string }>
      expect(swapped).toEqual([
        { uri: "hm://x/3", rel_path: ".planning/notes/a.md" },
        { uri: "hm://x/2", rel_path: ".planning/notes/b.md" },
      ])
    } finally {
      db.close()
    }
  })

  test("runL2DriftAudit & l2.drift_audit outbox worker detect stale anchors, broken edges, unverified REQs, and tilde paths while ignoring superseded docs", async () => {
    const dir = makeTmpDir()
    seedCompleteGovernanceFixture(dir, {
      rulesJson: JSON.stringify({ entries: [{ path: "~/bad/tilde/AGENTS.md" }] }, null, 2),
    })
    const write = (rel: string, text: string) => {
      const abs = path.join(dir, rel)
      mkdirSync(path.dirname(abs), { recursive: true })
      writeFileSync(abs, text, "utf8")
    }

    write("src/real.ts", "export const real = 1\n")
    write("test/real.test.ts", "export {}\n")
    write(
      ".planning/architecture/ADR-006.md",
      `---
id: ADR-006
kind: adr
uri: hm://test/architecture/ADR-006
title: "Valid ADR"
status: accepted
---
# ADR-006
`,
    )
    write(
      ".planning/phases/p1/tickets/T-ACTIVE.md",
      `---
id: T-ACTIVE
kind: ticket
uri: hm://test/tickets/T-ACTIVE
title: "Active verified ticket with drift"
status: engineering_verified
phase: p1
requirements: [REQ-CTL-09, REQ-CTL-02]
adr_anchors: [ADR-006, ADR-999]
dependencies: [hm://test/tickets/NON-EXISTENT]
code_anchors: [src/real.ts, src/missing-code.ts]
test_anchors: [test/real.test.ts, test/missing-test.test.ts]
---
# Active Ticket
`,
    )
    write(
      ".planning/phases/legacy-e1/tickets/TWM-99.md",
      `---
id: TWM-99
kind: ticket
uri: hm://test/tickets/TWM-99
title: "Superseded E1 ticket"
status: superseded
phase: legacy-e1
requirements: [REQ-OLD-01]
adr_anchors: [ADR-404]
dependencies: [MISSING-LEGACY]
code_anchors: [src/deleted-e1.ts]
test_anchors: [test/deleted-e1.test.ts]
---
# Superseded doc should be ignored by drift audit
`,
    )

    const dbPath = path.join(dir, ".session-archive", "index.sqlite")
    const rw = initSyncDatabase(dbPath)
    try {
      commitWithOutbox(rw, {
        commandKind: "l2.enqueue_drift_audit",
        effects: [
          {
            effectType: "l2.drift_audit",
            dedupKey: "workspace",
            payload: { projectRoot: dir },
          },
        ],
      })
    } finally {
      rw.close()
    }

    let workerAudit: ReturnType<typeof processL2DriftOutboxEffect> | null = null
    const workerRes = await runEffectWorkerOnce(
      dbPath,
      (effect) => {
        const db = initSyncDatabase(dbPath)
        try {
          workerAudit = processL2DriftOutboxEffect(db, effect, dir)
        } finally {
          db.close()
        }
      },
      { leaseOwner: "test-l2-worker", effectTypes: ["l2.drift_audit"] },
    )
    expect(workerRes.processed).toBe(true)
    expect(workerRes.outcome).toBe("completed")
    expect(workerAudit).not.toBeNull()

    // Also run strictly against a { readonly: true } DB handle!
    const ro = openReadOnlyIndexDatabase(dbPath)
    try {
      const audit = runL2DriftAudit(ro, dir)
      expect(audit.ok).toBe(false)
      expect(audit.ignoredSupersededCount).toBe(1)

      // (a) Stale code & test anchors flagged ONLY for active docs (TWM-99 ignored)
      expect(audit.staleCodeAnchors.map((a) => a.anchor)).toEqual(["src/missing-code.ts"])
      expect(audit.staleTestAnchors.map((a) => a.anchor)).toEqual(["test/missing-test.test.ts"])

      // (b) Broken ADR-* and hm:// depends_on edges flagged ONLY for active docs
      expect(audit.brokenEdges.some((e) => e.relation === "governed_by_adr" && e.rawRef === "ADR-999")).toBe(true)
      expect(
        audit.brokenEdges.some((e) => e.relation === "depends_on" && e.dstUri === "hm://test/tickets/NON-EXISTENT"),
      ).toBe(true)
      expect(audit.brokenEdges.some((e) => e.srcId === "TWM-99")).toBe(false)

      // (c) Active engineering_verified ticket with 0 passing verification_receipt flagged
      expect(audit.unverifiedReqAnchors.map((u) => u.reqId).sort()).toEqual(["REQ-CTL-02", "REQ-CTL-09"])
      expect(audit.unverifiedReqAnchors.every((u) => u.docId === "T-ACTIVE")).toBe(true)

      // (d) .agents/*.json tilde path violation surfaced
      expect(audit.tildePathViolations.length).toBe(1)
      expect(audit.tildePathViolations[0]!.file).toBe(".agents/rules.json")
    } finally {
      ro.close()
    }

    // Receipt verification: failing receipt leaves REQs unverified; 1 of 2 anchors passing STILL leaves REQs unverified;
    // both declared test_anchors passing clears REQs; a newer failing receipt after an older pass re-flags REQs.
    const rw2 = initSyncDatabase(dbPath)
    try {
      const insertReceipt = rw2.prepare(
        `INSERT INTO verification_receipt (
          receipt_uri, session_id, turn_index, command, cwd, exit_code, outcome,
          git_head_sha, worktree_tree_sha, test_files_sha256_json, output_blob_sha, duration_ms, executed_at
        ) VALUES (?, 'ses_1', ?, ?, ?, ?, ?, 'h1', 't1', ?, null, 10, ?)`,
      )
      insertReceipt.run("hm://receipt/fail_1", 1, "bun test test/real.test.ts", dir, 1, "fail", JSON.stringify({ "test/real.test.ts": "sha1" }), 1000)
      expect(runL2DriftAudit(rw2, dir).unverifiedReqAnchors.length).toBe(2)

      // Only 1 of 2 declared test_anchors (test/real.test.ts) has a passing receipt; test/missing-test.test.ts has 0 receipts
      insertReceipt.run("hm://receipt/pass_1", 2, "bun test test/real.test.ts", dir, 0, "pass", JSON.stringify({ "test/real.test.ts": "sha1" }), 2000)
      expect(runL2DriftAudit(rw2, dir).unverifiedReqAnchors.length).toBe(2)

      // Passing receipt covering the second declared test_anchor clears unverifiedReqAnchors
      insertReceipt.run(
        "hm://receipt/pass_2",
        3,
        "bun test test/missing-test.test.ts",
        dir,
        0,
        "pass",
        JSON.stringify({ "test/missing-test.test.ts": "sha2" }),
        2500,
      )
      expect(runL2DriftAudit(rw2, dir).unverifiedReqAnchors).toEqual([])

      // Newer failing receipt after older pass re-flags unverifiedReqAnchors
      insertReceipt.run("hm://receipt/fail_2", 4, "bun test test/real.test.ts", dir, 1, "fail", JSON.stringify({ "test/real.test.ts": "sha3" }), 3000)
      expect(runL2DriftAudit(rw2, dir).unverifiedReqAnchors.map((u) => u.reqId).sort()).toEqual(["REQ-CTL-02", "REQ-CTL-09"])
    } finally {
      rw2.close()
    }
  })

  test("rejects ../ anchor path escapes outside projectRoot and enforces linked receipt rules when test_anchors is empty", () => {
    const parent = makeTmpDir()
    const proj = path.join(parent, "repo")
    mkdirSync(proj, { recursive: true })
    writeFileSync(path.join(parent, "outside.ts"), "export const escaped = true\n", "utf8")
    writeFileSync(path.join(parent, "outside.test.ts"), "export {}\n", "utf8")
    seedCompleteGovernanceFixture(proj)

    const write = (rel: string, text: string) => {
      const abs = path.join(proj, rel)
      mkdirSync(path.dirname(abs), { recursive: true })
      writeFileSync(abs, text, "utf8")
    }
    write(
      ".planning/phases/p1/tickets/T-ESC.md",
      `---
id: T-ESC
kind: ticket
uri: hm://esc/tickets/T-ESC
title: "Path escape and no-test-anchor ticket"
status: engineering_verified
requirements: [REQ-SEC-01]
code_anchors: [../outside.ts]
test_anchors: [../outside.test.ts]
---
# T-ESC
`,
    )
    write(
      ".planning/phases/p1/tickets/T-NO-ANCHOR.md",
      `---
id: T-NO-ANCHOR
kind: ticket
uri: hm://esc/tickets/T-NO-ANCHOR
title: "No test anchors ticket"
status: done
requirements: [REQ-SEC-02]
receipt_anchors: [hm://receipt/linked_pass]
---
# T-NO-ANCHOR
`,
    )

    const dbPath = path.join(proj, ".session-archive", "index.sqlite")
    const db = initSyncDatabase(dbPath)
    try {
      syncGovernanceGraph(db, proj)
      const initial = runL2DriftAudit(db, proj)
      expect(initial.staleCodeAnchors.some((a) => a.docId === "T-ESC" && a.anchor === "../outside.ts")).toBe(true)
      expect(initial.staleTestAnchors.some((a) => a.docId === "T-ESC" && a.anchor === "../outside.test.ts")).toBe(true)
      expect(initial.unverifiedReqAnchors.some((u) => u.docId === "T-NO-ANCHOR" && u.reqId === "REQ-SEC-02")).toBe(true)

      const insertReceipt = db.prepare(
        `INSERT INTO verification_receipt (
          receipt_uri, session_id, turn_index, command, cwd, exit_code, outcome,
          git_head_sha, worktree_tree_sha, test_files_sha256_json, output_blob_sha, duration_ms, executed_at
        ) VALUES (?, 'ses_esc', ?, ?, ?, ?, ?, 'h1', 't1', '{}', null, 10, ?)`,
      )
      insertReceipt.run("hm://receipt/linked_pass", 1, "bun run verify:esc", proj, 0, "pass", 1000)
      const afterPass = runL2DriftAudit(db, proj)
      expect(afterPass.unverifiedReqAnchors.some((u) => u.docId === "T-NO-ANCHOR")).toBe(false)

      insertReceipt.run("hm://receipt/linked_fail", 2, "bun test T-NO-ANCHOR", proj, 1, "fail", 2000)
      const afterFail = runL2DriftAudit(db, proj)
      expect(afterFail.unverifiedReqAnchors.some((u) => u.docId === "T-NO-ANCHOR" && u.reqId === "REQ-SEC-02")).toBe(true)
    } finally {
      db.close()
    }
  })
})

describe("CTL4-01: Async <= 600-tok L2 substrate.onboarding & cache-prefix invariance", () => {
  test("synthesizes <= 600-tok L2 pointers read-only, refreshes on slice transitions, deduplicates unchanged turns, and keeps event.system[0] SHA-256 byte-identical", async () => {
    const dir = makeTmpDir()
    seedCompleteGovernanceFixture(dir)
    const write = (rel: string, text: string) => {
      const abs = path.join(dir, rel)
      mkdirSync(path.dirname(abs), { recursive: true })
      writeFileSync(abs, text, "utf8")
    }

    write("src/a.ts", "export const a = 1\n")
    write("src/b.ts", "export const b = 2\n")
    write("test/a.test.ts", "export {}\n")
    write("test/b.test.ts", "export {}\n")
    write(
      ".planning/SPEC.md",
      `---
id: SPEC-CTL-01
kind: spec
uri: hm://repo/spec/SPEC-CTL-01
title: "Control Plane Spec"
status: approved
---
# Spec
`,
    )
    write(
      ".planning/architecture/ADR-006.md",
      `---
id: ADR-006
kind: adr
uri: hm://repo/architecture/ADR-006
title: "Dual-Persona Governance"
status: accepted
---
# ADR-006
`,
    )
    write(
      ".planning/phases/s1/tickets/CTL4-01.md",
      `---
id: CTL4-01
kind: ticket
uri: hm://repo/tickets/CTL4-01
title: "L2 Governance & Onboarding"
status: in_progress
phase: living-governance
slices: [VS-4]
requirements: [REQ-CTL-09, REQ-CTL-02]
adr_anchors: [ADR-006]
write_lease: [src/a.ts, test/a.test.ts]
code_anchors: [src/a.ts]
test_anchors: [test/a.test.ts]
---
# CTL4-01
`,
    )
    write(
      ".planning/phases/s2/tickets/CTL4-02.md",
      `---
id: CTL4-02
kind: ticket
uri: hm://repo/tickets/CTL4-02
title: "Closeout Gate"
status: todo
phase: living-governance
slices: [VS-4]
requirements: [REQ-CTL-09]
adr_anchors: [ADR-006]
write_lease: [src/b.ts, test/b.test.ts]
code_anchors: [src/b.ts]
test_anchors: [test/b.test.ts]
---
# CTL4-02
`,
    )

    const dbPath = path.join(dir, ".session-archive", "index.sqlite")
    const rw = initSyncDatabase(dbPath)
    try {
      syncGovernanceGraph(rw, dir)
    } finally {
      rw.close()
    }

    const filterShm = (entries: readonly string[]) => entries.filter((e) => !e.includes("index.sqlite-shm"))
    const beforeTree = filterShm(snapshotDirTree(dir))
    const ro = openReadOnlyIndexDatabase(dbPath)
    try {
      const puts: Array<{ sessionID: string; key: string; value: string }> = []
      const publisher = createL2OnboardingTransitionPublisher(async (entry) => {
        puts.push(entry)
      })

      // Transition 1: CTL4-01
      const t1 = await publisher.publishTransition({
        sessionID: "ses_l2",
        projectRoot: dir,
        db: ro,
        activeTicketId: "CTL4-01",
      })
      expect(t1.published).toBe(true)
      expect(t1.key).toBe("substrate.onboarding")
      expect(t1.key).toBe(SUBSTRATE_ONBOARDING_ENTRY_KEY)
      expect(t1.tokens).toBeLessThanOrEqual(600)
      expect(estimateTokens(t1.value)).toBeLessThanOrEqual(600)
      expect(t1.value).toContain("SPEC-CTL-01")
      expect(t1.value).toContain("CTL4-01")
      expect(t1.value).toContain("REQ-CTL-09")
      expect(t1.value).toContain("ADR-006")
      expect(t1.value).toContain("src/a.ts")
      expect(puts.length).toBe(1)

      // Unchanged repeat transition must dedup (0 extra puts)
      const t1Repeat = await publisher.publishTransition({
        sessionID: "ses_l2",
        projectRoot: dir,
        db: ro,
        activeTicketId: "CTL4-01",
      })
      expect(t1Repeat.published).toBe(false)
      expect(t1Repeat.reason).toBe("unchanged")
      expect(puts.length).toBe(1)

      // Context hook across turns keeps system[0] SHA-256 byte-identical and triggers 0 instruction puts
      const immutablePrefix = "IMMUTABLE_SYSTEM_PREFIX_V244\nPin AGENTS.md + STRUCTURE.md."
      const expectedPrefixHash = sha256Hex(immutablePrefix)
      const putsBeforeContext = puts.length
      for (let turn = 1; turn <= 3; turn += 1) {
        const ctxEvent = {
          sessionID: "ses_l2",
          model: { providerID: "anthropic", id: "claude-sonnet" },
          system: [{ type: "text" as const, text: immutablePrefix }],
          messages: [{ id: `u_${turn}`, role: "user", content: `turn ${turn}` }],
        }
        applyContextHookInMemory(ctxEvent, null, { tailSignal: `[substrate] turn=${turn}` })
        expect(sha256Hex(typeof ctxEvent.system[0] === "string" ? ctxEvent.system[0] : ctxEvent.system[0]!.text)).toBe(
          expectedPrefixHash,
        )
      }
      expect(puts.length).toBe(putsBeforeContext)

      // Transition 2: switch slice/ticket to CTL4-02 -> publishes refreshed onboarding block
      const t2 = await publisher.publishTransition({
        sessionID: "ses_l2",
        projectRoot: dir,
        db: ro,
        activeTicketId: "CTL4-02",
      })
      expect(t2.published).toBe(true)
      expect(t2.value).toContain("CTL4-02")
      expect(t2.value).toContain("src/b.ts")
      expect(estimateTokens(t2.value)).toBeLessThanOrEqual(600)
      expect(puts.length).toBe(2)

      // Hard token cap test with large extraHints (<= 600 default AND tight <= 90)
      const hugeHints = Array.from({ length: 40 }, (_, i) => `hint-${i}: ${"detailed-governance-note-".repeat(8)}`)
      const cappedDefault = synthesizeL2OnboardingBlock({
        projectRoot: dir,
        db: ro,
        activeTicketId: "CTL4-01",
        extraHints: hugeHints,
      })
      expect(cappedDefault.tokens).toBeLessThanOrEqual(600)
      expect(estimateTokens(cappedDefault.markdown)).toBeLessThanOrEqual(600)
      expect(cappedDefault.truncated).toBe(true)

      const cappedTight = await publishL2OnboardingTransition({
        putEntry: async (entry) => {
          puts.push(entry)
        },
        sessionID: "ses_tight",
        projectRoot: dir,
        db: ro,
        activeTicketId: "CTL4-01",
        extraHints: hugeHints,
        maxTokens: 90,
      })
      expect(cappedTight.published).toBe(true)
      expect(cappedTight.tokens).toBeLessThanOrEqual(90)
      expect(estimateTokens(cappedTight.value)).toBeLessThanOrEqual(90)
      expect(cappedTight.truncated).toBe(true)
    } finally {
      ro.close()
    }
    expect(filterShm(snapshotDirTree(dir))).toEqual(beforeTree)
  })

  test("lifecycle-hooks createHostOnboardingPublisher & prompt hook synthesize real L2 onboarding read-only without mutating system[0] or calling put in context", async () => {
    const dir = makeTmpDir()
    seedCompleteGovernanceFixture(dir)
    const write = (rel: string, text: string) => {
      const abs = path.join(dir, rel)
      mkdirSync(path.dirname(abs), { recursive: true })
      writeFileSync(abs, text, "utf8")
    }

    write("src/a.ts", "export const a = 1\n")
    write("src/b.ts", "export const b = 2\n")
    write(
      ".planning/SPEC.md",
      `---
id: SPEC-CTL-01
kind: spec
uri: hm://host/spec/SPEC-CTL-01
title: "Host Spec"
status: approved
---
# Spec
`,
    )
    write(
      ".planning/architecture/ADR-006.md",
      `---
id: ADR-006
kind: adr
uri: hm://host/architecture/ADR-006
title: "Host ADR"
status: accepted
---
# ADR
`,
    )
    write(
      ".planning/phases/s1/tickets/CTL4-01.md",
      `---
id: CTL4-01
kind: ticket
uri: hm://host/tickets/CTL4-01
title: "First ticket"
status: in_progress
phase: living-governance
requirements: [REQ-CTL-09]
adr_anchors: [ADR-006]
write_lease: [src/a.ts]
code_anchors: [src/a.ts]
---
# CTL4-01
`,
    )
    write(
      ".planning/phases/s2/tickets/CTL4-02.md",
      `---
id: CTL4-02
kind: ticket
uri: hm://host/tickets/CTL4-02
title: "Second ticket"
status: todo
phase: living-governance
requirements: [REQ-CTL-09]
adr_anchors: [ADR-006]
write_lease: [src/b.ts]
code_anchors: [src/b.ts]
---
# CTL4-02
`,
    )

    const puts: Array<{ sessionID: string; key: string; value: string }> = []
    const sessionHooks = new Map<string, (event: any) => Promise<void> | void>()
    const fakeCtx = {
      options: {},
      location: { project: { id: "p_host", canonical: dir }, worktree: dir },
      session: {
        hook: async (name: string, fn: (event: any) => Promise<void> | void) => {
          sessionHooks.set(name, fn)
          return { dispose: async () => {} }
        },
        instructions: {
          entry: {
            put: async (entry: { sessionID: string; key: string; value: string }) => {
              puts.push(entry)
            },
          },
        },
      },
      tool: {
        hook: async () => ({ dispose: async () => {} }),
      },
    } as unknown as Plugin.Context

    const indexDbPath = path.join(dir, ".session-archive", "index.sqlite")
    // 1. Cold repo: createHostOnboardingPublisher synthesizes L2 readiness without creating index.sqlite
    const hostPublisher = createHostOnboardingPublisher(fakeCtx)
    expect(hostPublisher).toBeDefined()
    await hostPublisher!("ses_host", "- Live change signal: [substrate] +1 file")
    expect(existsSync(indexDbPath)).toBe(false)
    expect(puts.length).toBe(1)
    expect(puts[0]!.key).toBe(SUBSTRATE_ONBOARDING_ENTRY_KEY)
    expect(puts[0]!.value).toContain("Substrate L2 Governance (`complete`)")
    expect(estimateTokens(puts[0]!.value)).toBeLessThanOrEqual(600)

    // 2. Warm repo: sync governance graph, then verify idle + prompt transitions inject real L2 pointers
    const rw = initSyncDatabase(indexDbPath)
    try {
      syncGovernanceGraph(rw, dir)
    } finally {
      rw.close()
    }

    await hostPublisher!("ses_host", "")
    expect(puts.length).toBe(2)
    expect(puts[1]!.value).toContain("SPEC-CTL-01")
    expect(puts[1]!.value).toContain("CTL4-01")
    expect(puts[1]!.value).toContain("ADR-006")
    expect(puts[1]!.value).toContain("src/a.ts")
    expect(estimateTokens(puts[1]!.value)).toBeLessThanOrEqual(600)

    const valve = new WorkingSetValve({ blobDir: path.join(dir, ".session-archive", "blobs"), canonicalRoot: dir })
    await registerLifecycleHooks(fakeCtx, {
      activeWorktreeRoot: dir,
      indexDbPath,
      valve,
      pendingSignals: new Map(),
      backgroundWorker: {
        scheduleBlobFlush: () => {},
        enqueueFileReindex: () => {},
        syncSession: async () => ({ sessionID: "ses_host" }),
        subscribeHostEvents: async () => () => {},
      },
    })

    // Prompt transition switches to CTL4-02 asynchronously
    const promptHook = sessionHooks.get("prompt")
    expect(promptHook).toBeDefined()
    await promptHook!({
      sessionID: "ses_host",
      messageID: "m_p1",
      prompt: { text: "Now switch to CTL4-02 and implement the closeout gate" },
    })
    expect(puts.length).toBe(3)
    expect(puts[2]!.value).toContain("CTL4-02")
    expect(puts[2]!.value).toContain("src/b.ts")
    expect(estimateTokens(puts[2]!.value)).toBeLessThanOrEqual(600)

    // Synchronous context hook MUST NOT call instructions.entry.put and MUST keep system[0] byte-identical
    const putsBeforeCtx = puts.length
    const basePrefix = "PINNED_HOST_SYSTEM_PREFIX_DO_NOT_MUTATE"
    const baseSha = sha256Hex(basePrefix)
    const contextHook = sessionHooks.get("context")!
    const ctxEvt = {
      sessionID: "ses_host",
      model: { providerID: "openai", id: "gpt-6.2-sol" },
      system: [{ type: "text", text: basePrefix }],
      messages: [{ id: "u1", role: "user", content: "continue" }],
    }
    await contextHook(ctxEvt)
    expect(puts.length).toBe(putsBeforeCtx)
    expect(sha256Hex((ctxEvt.system[0] as { text: string }).text)).toBe(baseSha)
  })

  test("shares onboarding dedup and sticky prompt-selected ticket across prompt -> session.idle -> prompt and extracts project-agnostic ticket IDs", async () => {
    const dir = makeTmpDir()
    seedCompleteGovernanceFixture(dir)
    const write = (rel: string, text: string) => {
      const abs = path.join(dir, rel)
      mkdirSync(path.dirname(abs), { recursive: true })
      writeFileSync(abs, text, "utf8")
    }
    write("src/a.ts", "export const a = 1\n")
    write("src/b.ts", "export const b = 2\n")
    write("src/auth.ts", "export const auth = true\n")
    write(
      ".planning/phases/s1/tickets/CTL4-01.md",
      `---
id: CTL4-01
kind: ticket
uri: hm://host/tickets/CTL4-01
title: "Default active ticket"
status: in_progress
write_lease: [src/a.ts]
---
# CTL4-01
`,
    )
    write(
      ".planning/phases/s2/tickets/CTL4-02.md",
      `---
id: CTL4-02
kind: ticket
uri: hm://host/tickets/CTL4-02
title: "Selected second ticket"
status: todo
write_lease: [src/b.ts]
---
# CTL4-02
`,
    )
    write(
      ".planning/phases/s3/tickets/AUTH-01.md",
      `---
id: AUTH-01
kind: ticket
uri: hm://host/tickets/AUTH-01
title: "Project-agnostic auth ticket"
status: todo
write_lease: [src/auth.ts]
---
# AUTH-01
`,
    )

    const indexDbPath = path.join(dir, ".session-archive", "index.sqlite")
    const rw = initSyncDatabase(indexDbPath)
    try {
      syncGovernanceGraph(rw, dir)
    } finally {
      rw.close()
    }

    const puts: Array<{ sessionID: string; key: string; value: string }> = []
    const sessionHooks = new Map<string, (event: unknown) => Promise<void> | void>()
    const fakeCtx = {
      options: {},
      location: { project: { id: "p_shared", canonical: dir }, worktree: dir },
      session: {
        hook: async (name: string, fn: (event: unknown) => Promise<void> | void) => {
          sessionHooks.set(name, fn)
          return { dispose: async () => {} }
        },
        instructions: {
          entry: {
            put: async (entry: { sessionID: string; key: string; value: string }) => {
              puts.push(entry)
            },
          },
        },
      },
      tool: { hook: async () => ({ dispose: async () => {} }) },
    } as unknown as Plugin.Context

    const hostPublisher = createHostOnboardingPublisher(fakeCtx)!
    const valve = new WorkingSetValve({ blobDir: path.join(dir, ".session-archive", "blobs"), canonicalRoot: dir })
    await registerLifecycleHooks(fakeCtx, {
      activeWorktreeRoot: dir,
      indexDbPath,
      valve,
      pendingSignals: new Map(),
      backgroundWorker: {
        scheduleBlobFlush: () => {},
        enqueueFileReindex: () => {},
        syncSession: async () => ({ sessionID: "ses_shared" }),
        subscribeHostEvents: async () => () => {},
      },
    })
    const promptHook = sessionHooks.get("prompt")!

    // Turn 1: prompt selects CTL4-02
    await promptHook({ sessionID: "ses_shared", prompt: { text: "Work on CTL4-02" } })
    expect(puts.length).toBe(1)
    expect(puts[0]!.value).toContain("CTL4-02")
    expect(puts[0]!.value).toContain("src/b.ts")

    // session.idle without extra hints preserves CTL4-02 and dedups via shared publisher (0 redundant puts)
    await hostPublisher("ses_shared", "")
    expect(puts.length).toBe(1)

    // session.idle with a live change signal preserves CTL4-02 (never clobbers back to CTL4-01)
    await hostPublisher("ses_shared", "- Live change signal: [substrate] +1 file")
    expect(puts.length).toBe(2)
    expect(puts[1]!.value).toContain("CTL4-02")
    expect(puts[1]!.value).toContain("src/b.ts")
    expect(puts[1]!.value).not.toContain("CTL4-01")
    expect(puts[1]!.value).toContain("[substrate] +1 file")

    // Turn 2: prompt("Continue CTL4-02") sees shared dedup state updated by idle and refreshes cleanly (never skips stale)
    await promptHook({ sessionID: "ses_shared", prompt: { text: "Continue CTL4-02" } })
    expect(puts.length).toBe(3)
    expect(puts[2]!.value).toContain("CTL4-02")
    expect(puts[2]!.value).not.toContain("[substrate] +1 file")

    // Immediate identical repeat dedups to 0 extra puts
    await promptHook({ sessionID: "ses_shared", prompt: { text: "Continue CTL4-02" } })
    expect(puts.length).toBe(3)

    // Project-agnostic ticket hint extraction ignores REQ-/ADR-/SPEC-/VS-/DEC-/US- and matches AUTH-01
    await promptHook({
      sessionID: "ses_shared",
      prompt: { text: "Verify REQ-CTL-09, ADR-006, SPEC-CTL-01, DEC-06, US-01 and implement AUTH-01" },
    })
    expect(puts.length).toBe(4)
    expect(puts[3]!.value).toContain("AUTH-01")
    expect(puts[3]!.value).toContain("src/auth.ts")

    // Idle after AUTH-01 preserves AUTH-01
    await hostPublisher("ses_shared", "")
    expect(puts.length).toBe(4)
  })

  test("indexes live hivemind-substrate governance graph into isolated temp DB, handles null DB read-only, and synthesizes <= 600-tok CTL4-01 onboarding", () => {
    // Null DB must work safely without throwing or mutating files
    const nullAudit = runL2DriftAudit(null, REPO_ROOT)
    expect(nullAudit.readiness.status).toBe("complete")
    expect(nullAudit.tildePathViolations).toEqual([])

    const tempDbDir = makeTmpDir()
    const tempDbPath = path.join(tempDbDir, "live-gov.sqlite")
    const db = initSyncDatabase(tempDbPath)
    try {
      const sync1 = syncGovernanceGraph(db, REPO_ROOT)
      expect(sync1.totalDocs).toBeGreaterThanOrEqual(20)
      expect(sync1.upsertedCount).toBe(sync1.totalDocs)
      expect(sync1.edgeCount).toBeGreaterThan(0)

      const sync2 = syncGovernanceGraph(db, REPO_ROOT)
      expect(sync2.upsertedCount).toBe(0)
      expect(sync2.unchangedCount).toBe(sync1.totalDocs)

      const excludedCount = (
        db.query("SELECT COUNT(*) AS c FROM governance_doc WHERE rel_path LIKE '%notes-for-human-used-only%'").get() as {
          c: number
        }
      ).c
      expect(excludedCount).toBe(0)
    } finally {
      db.close()
    }

    const ro = openReadOnlyIndexDatabase(tempDbPath)
    try {
      const synthesized = synthesizeL2OnboardingBlock({
        projectRoot: REPO_ROOT,
        db: ro,
        activeTicketId: "CTL4-01",
      })
      expect(synthesized.key).toBe("substrate.onboarding")
      expect(synthesized.tokens).toBeLessThanOrEqual(600)
      expect(estimateTokens(synthesized.markdown)).toBeLessThanOrEqual(600)
      expect(synthesized.pointers.readinessStatus).toBe("complete")
      expect(synthesized.pointers.specRef).toContain("SPEC-CTL-01")
      expect(synthesized.pointers.activeTicketId).toBe("CTL4-01")
      expect(synthesized.pointers.reqIds).toContain("REQ-CTL-09")
      expect(synthesized.pointers.adrIds).toContain("ADR-006")
      expect(synthesized.pointers.writeLease).toContain("src/governance/readiness.ts")
      expect(synthesized.pointers.tildeViolationCount).toBe(0)
    } finally {
      ro.close()
    }
  })
})
