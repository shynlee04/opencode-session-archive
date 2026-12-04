import { createHash } from "node:crypto"
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs"
import path from "node:path"
import type { Database } from "bun:sqlite"
import { normalizeRepoPath, sha256Hex } from "../archive/primitives.ts"
import { runImmediateTransaction } from "../honeycomb/schema-ddl.ts"
import { queryRecurringErrorPatterns } from "../kb/error-patterns.ts"
import {
  buildWorkflowNudges,
  detectReferencePinDrift,
  type BuildWorkflowNudgesInput,
} from "../kb/reference-pins.ts"
import { hasTable, runL2DriftAudit } from "./frontmatter-graph.ts"
import { synthesizeL2OnboardingBlock } from "./onboarding.ts"
import { assessGovernanceReadiness } from "./readiness.ts"

export { buildWorkflowNudges, type BuildWorkflowNudgesInput }

export type CodeTreeHashMode = "git" | "fallback"
export type CloseoutFailureReason =
  | "no_receipt" | "nonzero_exit" | "non_pass_outcome"
  | "missing_req_anchors" | "uncovered_req_anchors"
  | "stale_worktree_tree_sha" | "tampered_test_files"
export type GovernanceToolAction = "audit" | "readiness" | "drift" | "verify" | "onboard" | "kb" | "pin_drift"

export interface CodeTreeHashSnapshot {
  readonly worktreeTreeSha: string; readonly mode: CodeTreeHashMode; readonly fileCount: number; readonly gitHeadSha: string
}
export interface ExecutedTestFilesHashResult {
  readonly digest: string; readonly files: Readonly<Record<string, string>>; readonly missingFiles: readonly string[]
}
export interface RecordVerificationReceiptInput {
  readonly receiptId?: string; readonly sessionId: string; readonly canonicalRoot: string
  readonly testCommand: string; readonly testPaths?: readonly string[]; readonly exitCode: number
  readonly outcome?: "pass" | "fail" | "unknown"; readonly reqAnchors: readonly string[]
  readonly summary?: string; readonly turnIndex?: number | null; readonly durationMs?: number
  readonly outputBlobSha?: string | null; readonly executedAt?: number
  readonly worktreeTreeSha?: string; readonly gitHeadSha?: string
}
export interface RecordedVerificationReceipt {
  readonly receiptUri: string; readonly receiptId: string; readonly sessionId: string
  readonly canonicalRoot: string; readonly gitHeadSha: string; readonly worktreeTreeSha: string
  readonly worktreeHashMode: CodeTreeHashMode; readonly testCommand: string
  readonly testFilesSha256: Readonly<Record<string, string>>; readonly testFilesDigest: string
  readonly exitCode: number; readonly outcome: "pass" | "fail" | "unknown"
  readonly reqAnchors: readonly string[]; readonly summary: string; readonly executedAt: number
}
export interface VerifyCloseoutReceiptInput {
  readonly canonicalRoot: string; readonly receiptId?: string
  readonly reqAnchors?: readonly string[]; readonly sessionId?: string
  readonly testPaths?: readonly string[]
}
export interface CloseoutVerificationResult {
  readonly ok: boolean; readonly verified: boolean; readonly reason: "verified" | CloseoutFailureReason
  readonly details: string; readonly receiptUri: string | null; readonly expectedWorktreeTreeSha: string | null
  readonly liveWorktreeTreeSha: string; readonly worktreeHashMode: CodeTreeHashMode
  readonly exitCode: number | null; readonly outcome: string | null
  readonly receiptReqAnchors: readonly string[]; readonly missingReqAnchors: readonly string[]
  readonly tamperedTestFiles: readonly string[]; readonly executedAt: number | null
  readonly wipUnblocked: true
}
export interface GovernanceToolInput {
  readonly scope?: string; readonly receiptId?: string; readonly reqAnchors?: readonly string[]
  readonly testPaths?: readonly string[]; readonly sessionId?: string
  readonly activeSlice?: string; readonly activeTicketId?: string
  readonly query?: string; readonly codeAnchor?: string; readonly minOccurrences?: number
  readonly limit?: number; readonly maxTokens?: number
}
export interface GovernanceToolOutput {
  readonly markdown: string; readonly metadata: Record<string, unknown>
}

interface StoredReceiptRow {
  readonly receipt_uri: string; readonly session_id: string; readonly command: string; readonly cwd: string
  readonly exit_code: number; readonly outcome: string; readonly git_head_sha: string
  readonly worktree_tree_sha: string; readonly test_files_sha256_json: string; readonly executed_at: number
}

const ROOT_ONLY_EXCLUDED_DIRS = new Set([
  ".planning", ".session-archive", ".local-builds", ".worktree", ".hivemind-extracted",
])
const ANY_DEPTH_EXCLUDED_DIRS = new Set([".git", "node_modules"])
const asciiCompare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

function realpathSafe(targetPath: string): string {
  const resolved = path.resolve(targetPath)
  try { return realpathSync(resolved) } catch { return resolved }
}

function isInsideBase(base: string, target: string): boolean {
  const rel = path.relative(base, target)
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel)
}

export function isExcludedCodeTreePath(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "").replace(/\/+$/, "")
  if (!norm) return true
  const segments = norm.split("/").filter(Boolean)
  if (segments.length === 0) return true
  const rootSeg = segments[0]!
  if (ROOT_ONLY_EXCLUDED_DIRS.has(rootSeg) || rootSeg.includes("-rollback-")) return true
  for (const seg of segments) {
    if (ANY_DEPTH_EXCLUDED_DIRS.has(seg)) return true
  }
  return false
}

export function normalizeReceiptUri(rawId: string): string {
  const trimmed = rawId.trim()
  if (!trimmed) throw new Error("closeout-gate: receiptId must be non-empty")
  return trimmed.startsWith("hm://") ? trimmed : `hm://receipt/${trimmed}`
}

function dedupeReqs(anchors: readonly string[] | undefined): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of anchors ?? []) {
    const id = raw.trim().replace(/^hm:\/\/req\//i, "")
    if (id && !seen.has(id)) { seen.add(id); out.push(id) }
  }
  return out
}

function probeGitWorktree(resolvedRoot: string): { readonly isGit: boolean; readonly gitHeadSha: string } {
  const top = Bun.spawnSync(["git", "-C", resolvedRoot, "rev-parse", "--show-toplevel"], { stdout: "pipe", stderr: "pipe" })
  if (top.exitCode !== 0) return { isGit: false, gitHeadSha: "non-git" }
  const toplevel = new TextDecoder().decode(top.stdout).trim()
  if (!toplevel || realpathSafe(toplevel) !== realpathSafe(resolvedRoot)) return { isGit: false, gitHeadSha: "non-git" }
  const head = Bun.spawnSync(["git", "-C", resolvedRoot, "rev-parse", "HEAD"], { stdout: "pipe", stderr: "pipe" })
  const sha = head.exitCode === 0 ? new TextDecoder().decode(head.stdout).trim() : ""
  return { isGit: true, gitHeadSha: sha.length >= 7 ? sha : "unborn" }
}

function hashSortedRelativePaths(resolvedRoot: string, relPaths: readonly string[]): string {
  const hasher = createHash("sha256")
  const canonicalBase = realpathSafe(resolvedRoot)
  for (const rel of relPaths) {
    const abs = path.resolve(resolvedRoot, rel)
    if (!isInsideBase(resolvedRoot, abs)) continue
    hasher.update(rel)
    hasher.update("\0")
    try {
      const stat = lstatSync(abs)
      if (stat.isSymbolicLink()) {
        hasher.update("symlink:")
        hasher.update(readlinkSync(abs))
      } else if (stat.isFile()) {
        hasher.update(isInsideBase(canonicalBase, realpathSafe(abs)) ? readFileSync(abs) : "symlink-outside")
      } else {
        hasher.update("__NONFILE__")
      }
    } catch {
      hasher.update("__DELETED__")
    }
    hasher.update("\0")
  }
  return hasher.digest("hex")
}

function collectFallbackPaths(resolvedRoot: string): string[] {
  const files: string[] = []
  const walk = (dir: string, prefix: string): void => {
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (isExcludedCodeTreePath(rel)) continue
      const abs = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(abs, rel)
      else if (entry.isFile() || entry.isSymbolicLink()) files.push(rel)
    }
  }
  walk(resolvedRoot, "")
  return files.sort(asciiCompare)
}

/** Computes deterministic SHA-256 over code/test/config files, excluding root .planning/** & .session-archive/**. */
export function computeCodeTreeHash(projectRoot: string): CodeTreeHashSnapshot {
  const resolvedRoot = path.resolve(projectRoot)
  const probe = probeGitWorktree(resolvedRoot)
  if (probe.isGit) {
    const listed = Bun.spawnSync(
      ["git", "-C", resolvedRoot, "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
      { stdout: "pipe", stderr: "pipe" },
    )
    if (listed.exitCode === 0) {
      const unique = new Set<string>()
      for (const raw of new TextDecoder().decode(listed.stdout).split("\0")) {
        const norm = raw.replace(/\\/g, "/").replace(/^\.\//, "").trim()
        if (norm && !isExcludedCodeTreePath(norm)) unique.add(norm)
      }
      const sorted = [...unique].sort(asciiCompare)
      return { worktreeTreeSha: hashSortedRelativePaths(resolvedRoot, sorted), mode: "git", fileCount: sorted.length, gitHeadSha: probe.gitHeadSha }
    }
  }
  const fallbackFiles = collectFallbackPaths(resolvedRoot)
  return { worktreeTreeSha: hashSortedRelativePaths(resolvedRoot, fallbackFiles), mode: "fallback", fileCount: fallbackFiles.length, gitHeadSha: "non-git" }
}

function assertAncestorsInsideBase(resolvedRoot: string, canonicalBase: string, absPath: string, rawPath: string): void {
  let cur = path.dirname(absPath)
  while (!existsSync(cur) && cur !== resolvedRoot && cur !== path.dirname(cur)) {
    cur = path.dirname(cur)
  }
  const realCur = realpathSafe(cur)
  if (realCur !== canonicalBase && !isInsideBase(canonicalBase, realCur)) {
    throw new Error(`closeout-gate: test path ancestor symlink escapes projectRoot ("${rawPath}")`)
  }
}

function resolveContainedTestPath(
  resolvedRoot: string,
  canonicalBase: string,
  rawPath: string,
): { readonly relPath: string; readonly absPath: string; readonly exists: boolean } {
  const trimmed = rawPath.trim()
  if (!trimmed) throw new Error("closeout-gate: test path must be non-empty")
  const absPath = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(resolvedRoot, trimmed)
  if (!isInsideBase(resolvedRoot, absPath)) {
    throw new Error(`closeout-gate: test path escapes projectRoot ("${rawPath}")`)
  }
  assertAncestorsInsideBase(resolvedRoot, canonicalBase, absPath, rawPath)
  const relPath = normalizeRepoPath(path.relative(resolvedRoot, absPath))

  let lstat
  try { lstat = lstatSync(absPath) } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return { relPath, absPath, exists: false }
    throw err
  }
  if (lstat.isSymbolicLink()) {
    const resolvedTarget = path.resolve(path.dirname(absPath), readlinkSync(absPath))
    const targetReal = realpathSafe(resolvedTarget)
    if (!isInsideBase(resolvedRoot, resolvedTarget) || !isInsideBase(canonicalBase, targetReal)) {
      throw new Error(`closeout-gate: test path symlink escapes projectRoot ("${rawPath}")`)
    }
    try {
      const targetStat = statSync(absPath)
      if (!targetStat.isFile()) throw new Error(`closeout-gate: test path is not a regular file ("${rawPath}")`)
      return { relPath, absPath, exists: true }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return { relPath, absPath, exists: false }
      throw err
    }
  }
  if (!lstat.isFile()) {
    throw new Error(`closeout-gate: test path is not a regular file ("${rawPath}")`)
  }
  if (!isInsideBase(canonicalBase, realpathSafe(absPath))) {
    throw new Error(`closeout-gate: test path symlink escapes projectRoot ("${rawPath}")`)
  }
  return { relPath, absPath, exists: true }
}

/** Hashes tracked and untracked executed test files deterministically while rejecting escapes and non-files. */
export function computeExecutedTestFilesHash(
  projectRoot: string,
  testPaths: readonly string[],
  options?: { readonly requireExisting?: boolean },
): ExecutedTestFilesHashResult {
  const resolvedRoot = path.resolve(projectRoot)
  const canonicalBase = realpathSafe(resolvedRoot)
  const requireExisting = options?.requireExisting ?? false
  const resolvedMap = new Map<string, { readonly absPath: string; readonly exists: boolean }>()
  for (const raw of testPaths) {
    const resolved = resolveContainedTestPath(resolvedRoot, canonicalBase, raw)
    resolvedMap.set(resolved.relPath, { absPath: resolved.absPath, exists: resolved.exists })
  }

  const sortedPaths = [...resolvedMap.keys()].sort(asciiCompare)
  const files: Record<string, string> = {}
  const missingFiles: string[] = []
  const digestHasher = createHash("sha256")
  for (const relPath of sortedPaths) {
    const entry = resolvedMap.get(relPath)!
    if (!entry.exists) {
      if (requireExisting) throw new Error(`closeout-gate: executed test file does not exist ("${relPath}")`)
      missingFiles.push(relPath)
      digestHasher.update(`${relPath}\0__MISSING__\n`)
      continue
    }
    const fileSha = createHash("sha256").update(readFileSync(entry.absPath)).digest("hex")
    files[relPath] = fileSha
    digestHasher.update(`${relPath}\0${fileSha}\n`)
  }
  return { digest: digestHasher.digest("hex"), files, missingFiles }
}

/** Records a verification_receipt and its REQ-* verifies provenance edges inside BEGIN IMMEDIATE. */
export function recordVerificationReceipt(db: Database, input: RecordVerificationReceiptInput): RecordedVerificationReceipt {
  const sessionId = input.sessionId.trim()
  const testCommand = input.testCommand.trim()
  if (!sessionId) throw new Error("closeout-gate: sessionId must be non-empty")
  if (!testCommand) throw new Error("closeout-gate: testCommand must be non-empty")

  const resolvedRoot = path.resolve(input.canonicalRoot)
  const executedAt = input.executedAt ?? Date.now()
  const tree = computeCodeTreeHash(resolvedRoot)
  const worktreeTreeSha = input.worktreeTreeSha ?? tree.worktreeTreeSha
  const gitHeadSha = input.gitHeadSha ?? tree.gitHeadSha
  const testHash = computeExecutedTestFilesHash(resolvedRoot, input.testPaths ?? [], { requireExisting: true })
  const outcome = input.outcome ?? (input.exitCode === 0 ? "pass" : "fail")
  const reqAnchors = dedupeReqs(input.reqAnchors)
  const summary = (input.summary ?? "").trim()
  const receiptId = input.receiptId?.trim() || `rcpt_${sha256Hex(`${sessionId}:${testCommand}:${executedAt}:${worktreeTreeSha}`).slice(0, 16)}`
  const receiptUri = normalizeReceiptUri(receiptId)
  const outputBlobSha = input.outputBlobSha ?? (summary ? sha256Hex(summary) : null)

  runImmediateTransaction(db, () => {
    db.query(
      `INSERT OR REPLACE INTO verification_receipt (
         receipt_uri, session_id, turn_index, command, cwd, exit_code, outcome,
         git_head_sha, worktree_tree_sha, test_files_sha256_json, output_blob_sha, duration_ms, executed_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      receiptUri, sessionId, input.turnIndex ?? null, testCommand, resolvedRoot,
      input.exitCode, outcome, gitHeadSha, worktreeTreeSha, JSON.stringify(testHash.files),
      outputBlobSha, Math.max(0, Math.floor(input.durationMs ?? 0)), executedAt,
    )
    db.query("DELETE FROM provenance_edge WHERE src_uri = ? AND relation = 'verifies'").run(receiptUri)
    const insertEdge = db.query(
      "INSERT OR REPLACE INTO provenance_edge (src_uri, dst_uri, relation, session_id, created_at) VALUES (?, ?, 'verifies', ?, ?)",
    )
    for (const reqId of reqAnchors) insertEdge.run(receiptUri, `hm://req/${reqId}`, sessionId, executedAt)
  })

  return {
    receiptUri, receiptId, sessionId, canonicalRoot: resolvedRoot, gitHeadSha, worktreeTreeSha,
    worktreeHashMode: tree.mode, testCommand, testFilesSha256: testHash.files, testFilesDigest: testHash.digest,
    exitCode: input.exitCode, outcome, reqAnchors, summary, executedAt,
  }
}

function loadCandidateReceipt(db: Database, resolvedRoot: string, receiptId?: string, sessionId?: string): StoredReceiptRow | null {
  if (!hasTable(db, "verification_receipt")) return null
  const canonicalReal = realpathSafe(resolvedRoot)
  if (receiptId && receiptId.trim().length > 0) {
    const raw = receiptId.trim()
    const row = db.query(
      `SELECT receipt_uri, session_id, command, cwd, exit_code, outcome, git_head_sha,
              worktree_tree_sha, test_files_sha256_json, executed_at
       FROM verification_receipt WHERE receipt_uri = ? OR receipt_uri = ? LIMIT 1`,
    ).get(raw, normalizeReceiptUri(raw)) as StoredReceiptRow | null
    return row && realpathSafe(row.cwd) === canonicalReal ? row : null
  }
  const stmt = db.query(
    `SELECT receipt_uri, session_id, command, cwd, exit_code, outcome, git_head_sha,
            worktree_tree_sha, test_files_sha256_json, executed_at
     FROM verification_receipt WHERE (? IS NULL OR session_id = ?)
     ORDER BY executed_at DESC, rowid DESC`,
  )
  for (const row of stmt.iterate(sessionId ?? null, sessionId ?? null) as Iterable<StoredReceiptRow>) {
    if (realpathSafe(row.cwd) === canonicalReal) return row
  }
  return null
}

function loadReceiptReqAnchors(db: Database, receiptUri: string): string[] {
  if (!hasTable(db, "provenance_edge")) return []
  const rows = db
    .query("SELECT dst_uri FROM provenance_edge WHERE src_uri = ? AND relation = 'verifies' ORDER BY dst_uri ASC")
    .all(receiptUri) as Array<{ dst_uri: string }>
  return dedupeReqs(rows.map((r) => r.dst_uri))
}

function checkTestFilesTampering(
  resolvedRoot: string,
  testFilesJson: string,
  requiredTestPaths?: readonly string[],
): { readonly ok: boolean; readonly tamperedFiles: readonly string[]; readonly detail?: string } {
  if (typeof testFilesJson !== "string" || testFilesJson.trim().length === 0) {
    return { ok: false, tamperedFiles: ["<empty test_files_sha256_json>"], detail: "Receipt test_files_sha256_json is empty" }
  }
  let parsed: unknown
  try { parsed = JSON.parse(testFilesJson) } catch {
    return { ok: false, tamperedFiles: ["<malformed test_files_sha256_json>"], detail: "Receipt test_files_sha256_json is malformed" }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, tamperedFiles: ["<invalid test_files_sha256_json>"], detail: "Receipt test_files_sha256_json must be an object" }
  }
  const canonicalBase = realpathSafe(resolvedRoot)
  const tampered: string[] = []
  const expectedByPath = new Map<string, { readonly absPath: string; readonly exists: boolean; readonly expectedHash: string }>()

  for (const [rawPath, expectedHash] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof expectedHash !== "string" || expectedHash.trim().length === 0) { tampered.push(rawPath); continue }
    let resolved
    try { resolved = resolveContainedTestPath(resolvedRoot, canonicalBase, rawPath) } catch {
      tampered.push(rawPath)
      continue
    }
    if (expectedByPath.has(resolved.relPath)) {
      tampered.push(resolved.relPath)
      continue
    }
    expectedByPath.set(resolved.relPath, { absPath: resolved.absPath, exists: resolved.exists, expectedHash: expectedHash.trim() })
  }

  for (const reqRaw of requiredTestPaths ?? []) {
    try {
      const resolved = resolveContainedTestPath(resolvedRoot, canonicalBase, reqRaw)
      if (!expectedByPath.has(resolved.relPath)) tampered.push(resolved.relPath)
    } catch {
      tampered.push(reqRaw)
    }
  }

  for (const [relPath, entry] of expectedByPath) {
    if (!entry.exists) { tampered.push(relPath); continue }
    try {
      const liveSha = createHash("sha256").update(readFileSync(entry.absPath)).digest("hex")
      if (liveSha !== entry.expectedHash) tampered.push(relPath)
    } catch {
      tampered.push(relPath)
    }
  }

  const uniqueTampered = [...new Set(tampered)].sort(asciiCompare)
  return {
    ok: uniqueTampered.length === 0,
    tamperedFiles: uniqueTampered,
    ...(uniqueTampered.length > 0 ? { detail: `Executed test file(s) changed, invalid, or missing: ${uniqueTampered.join(", ")}` } : {}),
  }
}

/** Strictly read-only closeout verification gate (DEC-05 Option C: gates closeout only, never WIP turns). */
export function verifyCloseoutReceipt(db: Database | null, input: VerifyCloseoutReceiptInput): CloseoutVerificationResult {
  const resolvedRoot = path.resolve(input.canonicalRoot)
  const liveTree = computeCodeTreeHash(resolvedRoot)
  const expectedReqs = dedupeReqs(input.reqAnchors)

  const make = (reason: "verified" | CloseoutFailureReason, details: string, extra?: Partial<CloseoutVerificationResult>): CloseoutVerificationResult => ({
    ok: reason === "verified", verified: reason === "verified", reason, details,
    receiptUri: null, expectedWorktreeTreeSha: null, liveWorktreeTreeSha: liveTree.worktreeTreeSha,
    worktreeHashMode: liveTree.mode, exitCode: null, outcome: null,
    receiptReqAnchors: [], missingReqAnchors: [], tamperedTestFiles: [], executedAt: null, wipUnblocked: true,
    ...extra,
  })

  if (!db) return make("no_receipt", "No verification database found; run verification tests before closeout.")
  const receipt = loadCandidateReceipt(db, resolvedRoot, input.receiptId, input.sessionId)
  if (!receipt) return make("no_receipt", "No verification receipt found for this workspace.")

  const receiptReqAnchors = loadReceiptReqAnchors(db, receipt.receipt_uri)
  const base: Partial<CloseoutVerificationResult> = {
    receiptUri: receipt.receipt_uri, expectedWorktreeTreeSha: receipt.worktree_tree_sha,
    exitCode: receipt.exit_code, outcome: receipt.outcome, receiptReqAnchors, executedAt: receipt.executed_at,
  }
  if (receipt.exit_code !== 0) return make("nonzero_exit", `Receipt ${receipt.receipt_uri} exited with code ${receipt.exit_code}.`, base)
  if (receipt.outcome.trim().toLowerCase() !== "pass") return make("non_pass_outcome", `Receipt ${receipt.receipt_uri} outcome is "${receipt.outcome}" (expected "pass").`, base)
  if (receiptReqAnchors.length === 0) return make("missing_req_anchors", `Receipt ${receipt.receipt_uri} has no REQ-* anchors recorded.`, base)
  if (expectedReqs.length > 0) {
    const covered = new Set(receiptReqAnchors)
    const missing = expectedReqs.filter((req) => !covered.has(req))
    if (missing.length > 0) return make("uncovered_req_anchors", `Receipt ${receipt.receipt_uri} misses requested REQ anchor(s): ${missing.join(", ")}.`, { ...base, missingReqAnchors: missing })
  }

  // Check executed test file hashes before worktree_tree_sha so test tampering reports its exact reason.
  const testCheck = checkTestFilesTampering(resolvedRoot, receipt.test_files_sha256_json, input.testPaths)
  if (!testCheck.ok) return make("tampered_test_files", testCheck.detail ?? "Executed test files changed after receipt.", { ...base, tamperedTestFiles: testCheck.tamperedFiles })
  if (receipt.worktree_tree_sha !== liveTree.worktreeTreeSha) {
    return make("stale_worktree_tree_sha", `Workspace code/test/config tree changed after receipt (${receipt.worktree_tree_sha.slice(0, 12)} != ${liveTree.worktreeTreeSha.slice(0, 12)}).`, base)
  }
  return make("verified", `Verified closeout receipt ${receipt.receipt_uri} (${liveTree.mode} tree ${liveTree.worktreeTreeSha.slice(0, 12)}).`, base)
}

/** Strictly read-only dispatcher for `substrate.gov` tool actions (zero DB writes, cold-repo safe). */
export function dispatchGovernanceToolAction(
  db: Database | null,
  worktreeRoot: string,
  action: GovernanceToolAction,
  input: GovernanceToolInput = {},
): GovernanceToolOutput {
  if (action === "readiness" || action === "audit") {
    const r = assessGovernanceReadiness(worktreeRoot)
    const drift = action === "audit" && db ? runL2DriftAudit(db, worktreeRoot) : null
    const pinDrift = action === "audit" ? detectReferencePinDrift(worktreeRoot) : null
    const lines = [
      `## Governance ${action === "audit" ? "Audit" : "Readiness"} · \`${r.status}\` (${r.present.length}/${r.checks.length} artifacts)`,
      `- **Present:** ${r.present.join(", ") || "none"}`,
      `- **Missing:** ${r.missing.join(", ") || "none"}`,
      `- **References:** ${r.references.referenceCount} (${r.references.configPath ?? "none"})`,
      ...(r.tildePathViolations.length > 0 ? [`- **Tilde Violations:** ${r.tildePathViolations.length}`] : []),
      ...(drift ? [`- **L2 Drift:** ${drift.summary}`] : []),
      ...(pinDrift ? [`- **Pin Drift:** ${pinDrift.summary}`] : []),
    ]
    return {
      markdown: lines.join("\n"),
      metadata: {
        readiness: r.status, present: r.present, missing: r.missing, warnings: r.warnings,
        tildeViolationCount: r.tildePathViolations.length, referenceCount: r.references.referenceCount,
        ...(drift ? { driftCount: drift.totalDriftCount, driftOk: drift.ok } : {}),
        ...(pinDrift ? { pinDriftOk: pinDrift.ok, pinDriftAlertCount: pinDrift.alerts.length, pinDrift } : {}),
        scope: input.scope ?? "workspace",
      },
    }
  }
  if (action === "drift") {
    const a = runL2DriftAudit(db, worktreeRoot)
    return {
      markdown: [`## Governance L2 Drift · \`${a.ok ? "CLEAN" : "DRIFT"}\``, `- **Summary:** ${a.summary}`, `- **Readiness:** ${a.readiness.status}`].join("\n"),
      metadata: {
        driftOk: a.ok, totalDriftCount: a.totalDriftCount, staleCodeAnchors: a.staleCodeAnchors.length,
        staleTestAnchors: a.staleTestAnchors.length, brokenEdges: a.brokenEdges.length,
        unverifiedReqAnchors: a.unverifiedReqAnchors.length, tildeViolationCount: a.tildePathViolations.length,
      },
    }
  }
  if (action === "onboard") {
    const pinDrift = detectReferencePinDrift(worktreeRoot)
    const kbPatterns = queryRecurringErrorPatterns(db, { minOccurrences: 1, limit: 2 })
    const extraHints: string[] = [
      ...pinDrift.alerts.slice(0, 2).map((a) => `Pin drift (${a.alias}): ${a.packageName} pinned ${a.pinnedRef} vs installed ${a.installedVersion}`),
      ...kbPatterns.map((p) => `KB fix (${p.occurrences}x ${p.errorClass} @ ${p.codeAnchor}): ${p.repairDiffSummary || p.symptomSummary}`),
    ]
    const s = synthesizeL2OnboardingBlock({ projectRoot: worktreeRoot, db, activeSlice: input.activeSlice, activeTicketId: input.activeTicketId, extraHints, maxTokens: input.maxTokens })
    return {
      markdown: s.markdown,
      metadata: { key: s.key, tokens: s.tokens, maxTokens: s.maxTokens, truncated: s.truncated, readiness: s.pointers.readinessStatus, activeTicketId: s.pointers.activeTicketId, driftCount: s.pointers.driftCount, pinDriftAlertCount: pinDrift.alerts.length, kbHintCount: kbPatterns.length },
    }
  }
  if (action === "kb") {
    const patterns = queryRecurringErrorPatterns(db, { query: input.query, codeAnchor: input.codeAnchor, minOccurrences: input.minOccurrences, limit: input.limit })
    const lines = [
      `## Grounded KB Error Patterns (${patterns.length})`,
      ...(patterns.length === 0 ? ["- No verified failure-to-repair error patterns recorded yet."] : patterns.map((p) => `- \`${p.patternId}\` (${p.occurrences}x · ${p.errorClass}) \`${p.codeAnchor}\`: ${p.rootCauseSummary}`)),
    ]
    return { markdown: lines.join("\n"), metadata: { patternCount: patterns.length, patterns } }
  }
  if (action === "pin_drift") {
    const rep = detectReferencePinDrift(worktreeRoot)
    const lines = [
      `## Reference Pin Drift · \`${rep.ok ? "ALIGNED" : "DRIFT"}\``,
      `- **Summary:** ${rep.summary}`,
      ...rep.alerts.map((a) => `- [${a.severity}] \`${a.alias}\` (${a.packageName}): pinned \`${a.pinnedRef}\` vs installed \`${a.installedVersion}\``),
    ]
    return { markdown: lines.join("\n"), metadata: { aligned: rep.ok, checkedPinCount: rep.checkedPinCount, alertCount: rep.alerts.length, alerts: rep.alerts } }
  }

  const reqAnchors = input.reqAnchors ?? []
  const res = verifyCloseoutReceipt(db, { canonicalRoot: worktreeRoot, receiptId: input.receiptId, reqAnchors, sessionId: input.sessionId, testPaths: input.testPaths })
  const lines = [
    `## Governance Verify · \`${res.verified ? "PASS" : "FAIL"}\`${res.verified ? "" : " (UNVERIFIED)"}`,
    `- **Reason:** ${res.reason}`,
    `- **Details:** ${res.details}`,
    `- **Worktree Tree SHA:** \`${res.liveWorktreeTreeSha.slice(0, 12)}\` (${res.worktreeHashMode})`,
    `- **Req Anchors:** ${res.receiptReqAnchors.join(", ") || reqAnchors.join(", ") || "none"}`,
    ...(res.tamperedTestFiles.length > 0 ? [`- **Tampered Tests:** ${res.tamperedTestFiles.join(", ")}`] : []),
  ]
  return {
    markdown: lines.join("\n"),
    metadata: {
      verified: res.verified, reason: res.reason, details: res.details, receiptUri: res.receiptUri,
      expectedWorktreeTreeSha: res.expectedWorktreeTreeSha, liveWorktreeTreeSha: res.liveWorktreeTreeSha,
      worktreeHashMode: res.worktreeHashMode, reqAnchors: reqAnchors.length > 0 ? reqAnchors : res.receiptReqAnchors,
      receiptReqAnchors: res.receiptReqAnchors, missingReqAnchors: res.missingReqAnchors,
      tamperedTestFiles: res.tamperedTestFiles, wipUnblocked: res.wipUnblocked,
    },
  }
}
