import { normalizeRepoPath } from "./errors.ts"
import type {
  ReceiptFreshness,
  ReceiptHealth,
  ReceiptLaneSummary,
  VerificationReceiptRecord,
  VerificationScope,
} from "./types.ts"

export type CloseoutGateFailureReason =
  | "no_receipt"
  | "stale_receipt"
  | "nonzero_exit"
  | "non_pass_outcome"
  | "stale_head_sha"
  | "stale_dirty_tree_digest"
  | "tampered_test_files"
  | "targeted_only_receipt"
  | "failing_gate_lane"

export interface VerifyCloseoutReceiptsInput {
  readonly receipts: readonly VerificationReceiptRecord[]
  readonly liveHeadSha: string
  readonly liveDirtyDigest: string
  readonly liveCoveredPathsSha256?: Readonly<Record<string, string>>
  readonly requiredTestPaths?: readonly string[]
  readonly latestMaterialEditAt?: number | null
}

export interface VerifyCloseoutReceiptsResult {
  readonly ok: boolean
  readonly verified: boolean
  readonly reason: "verified" | CloseoutGateFailureReason
  readonly details: string
  readonly receiptId: string | null
  readonly tamperedTestFiles: readonly string[]
  readonly missingTestFiles: readonly string[]
  readonly receiptHealth: ReceiptHealth
}

const VALID_SHA256_RE = /^[0-9a-f]{64}$/i
const VERIFICATION_SCOPES: readonly VerificationScope[] = [
  "full_gate",
  "suite_test",
  "targeted_test",
  "typecheck",
  "lint",
  "build",
]
const GATE_PRIORITY_SCOPES: readonly VerificationScope[] = [
  "full_gate",
  "suite_test",
  "typecheck",
  "lint",
  "build",
  "targeted_test",
]

function unwrapBalancedOuterSubshell(raw: string): string | null {
  const s = raw.trim()
  if (s.length < 2 || s[0] !== "(" || s[s.length - 1] !== ")") return null
  let depth = 0
  let quote: "'" | '"' | null = null
  let escaped = false
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i]!
    if (escaped) { escaped = false; continue }
    if (ch === "\\" && quote !== "'") { escaped = true; continue }
    if (quote !== null) { if (ch === quote) quote = null; continue }
    if (ch === "'" || ch === '"') { quote = ch; continue }
    if (ch === "(") depth += 1
    else if (ch === ")") {
      depth -= 1
      if ((depth === 0 && i < s.length - 1) || depth < 0) return null
    }
  }
  return depth === 0 && quote === null ? s.slice(1, -1).trim() : null
}

function stripOneLeadingEnvAssignment(cmd: string): string | null {
  const prefixMatch = /^(?:env\s+)?[A-Za-z_][A-Za-z0-9_]*=/.exec(cmd)
  if (!prefixMatch) return null
  let i = prefixMatch[0].length
  let quote: "'" | '"' | null = null
  let escaped = false
  let subDepth = 0
  while (i < cmd.length) {
    const ch = cmd[i]!
    if (escaped) { escaped = false; i += 1; continue }
    if (ch === "\\" && quote !== "'") { escaped = true; i += 1; continue }
    if (quote !== null) { if (ch === quote) quote = null; i += 1; continue }
    if (ch === "'" || ch === '"') { quote = ch; i += 1; continue }
    if (ch === "$" && cmd[i + 1] === "(") { subDepth += 1; i += 2; continue }
    if (ch === "(" && subDepth > 0) { subDepth += 1; i += 1; continue }
    if (ch === ")" && subDepth > 0) { subDepth -= 1; i += 1; continue }
    if (subDepth === 0 && /\s/.test(ch)) {
      const rest = cmd.slice(i).trim()
      return rest.length > 0 ? rest : null
    }
    i += 1
  }
  return null
}

function stripLeadingEnvAndWrappers(rawCmd: string): string {
  let cmd = rawCmd.trim()
  let prev = ""
  while (cmd !== prev) {
    prev = cmd
    const unwrapped = unwrapBalancedOuterSubshell(cmd)
    if (unwrapped !== null) {
      cmd = unwrapped
      continue
    }
    const afterEnv = stripOneLeadingEnvAssignment(cmd)
    if (afterEnv !== null) {
      cmd = afterEnv
      continue
    }
    const hivemindRunMatch = /^hivemind\s+run(?:\s+[\s\S]*?)?\s--\s+(.+)$/.exec(cmd)
    if (hivemindRunMatch) {
      cmd = hivemindRunMatch[1]!.trim()
      continue
    }
    if (/^(?:time|command|exec)\s+/.test(cmd)) {
      cmd = cmd.replace(/^(?:time|command|exec)\s+/, "").trim()
      continue
    }
  }
  return cmd.trim()
}

export function splitShellCommandSegments(rawCmd: string, depth = 0): string[] {
  const segments: string[] = []
  let current = ""
  let quote: "'" | '"' | null = null
  let escaped = false
  let parenDepth = 0

  const flush = () => {
    const trimmed = current.trim()
    current = ""
    if (!trimmed) return
    if (depth < 8) {
      const inner = unwrapBalancedOuterSubshell(trimmed)
      if (inner !== null) {
        segments.push(...splitShellCommandSegments(inner, depth + 1))
        return
      }
    }
    segments.push(trimmed)
  }

  for (let i = 0; i < rawCmd.length; i += 1) {
    const ch = rawCmd[i]!
    const next = rawCmd[i + 1] ?? ""

    if (escaped) {
      current += ch
      escaped = false
      continue
    }
    if (ch === "\\" && quote !== "'") {
      current += ch
      escaped = true
      continue
    }
    if (quote !== null) {
      current += ch
      if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      current += ch
      continue
    }
    if (ch === "(") {
      parenDepth += 1
      current += ch
      continue
    }
    if (ch === ")" && parenDepth > 0) {
      parenDepth -= 1
      current += ch
      continue
    }
    if (parenDepth === 0) {
      if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) {
        flush()
        i += 1
        continue
      }
      if (ch === ";" || ch === "\n" || ch === "|") {
        flush()
        continue
      }
    }
    current += ch
  }
  flush()
  return segments
}

export function stripShellRedirections(segment: string): string {
  const out: string[] = []
  let quote: "'" | '"' | null = null
  let escaped = false
  let i = 0

  while (i < segment.length) {
    const ch = segment[i]!
    if (escaped) {
      out.push(ch)
      escaped = false
      i += 1
      continue
    }
    if (ch === "\\" && quote !== "'") {
      out.push(ch)
      escaped = true
      i += 1
      continue
    }
    if (quote !== null) {
      out.push(ch)
      if (ch === quote) quote = null
      i += 1
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      out.push(ch)
      i += 1
      continue
    }

    const rest = segment.slice(i)
    const prevCh = i > 0 ? segment[i - 1]! : " "
    const canStartDigitFd = i === 0 || /[\s(]/.test(prevCh)

    // Self-contained fd-duplication/close operators (2>&1, 2>&-, >&2, 0<&3, <&-) never consume the next argument
    const fdDupMatch = /^(?:\d*>&(?:\d+|-)|\d*<&(?:\d+|-))/.exec(rest)
    if (fdDupMatch && (!/^\d/.test(fdDupMatch[0]) || canStartDigitFd)) {
      i += fdDupMatch[0].length
      out.push(" ")
      continue
    }

    // Target-taking redirections (>, >>, <, <<, <<<, &>, &>>, 2>, 2>>, etc.)
    const targetRedirMatch =
      /^(?:\d*&?>>|\d*&?>|\d*<<<?)\s*(?:"(?:[^"\\]|\\.)*"|'[^']*'|[^\s()&|;<>]+)?/.exec(rest)
    if (targetRedirMatch && (!/^\d/.test(targetRedirMatch[0]) || canStartDigitFd)) {
      i += targetRedirMatch[0].length
      out.push(" ")
      continue
    }

    out.push(ch)
    i += 1
  }

  return out.join("").replace(/\s{2,}/g, " ").trim()
}

function classifySingleSegmentScope(segment: string): VerificationScope | null {
  const withoutRedirs = stripShellRedirections(segment)
  const cmd = stripLeadingEnvAndWrappers(withoutRedirs)
  if (!cmd) return null
  const lower = cmd.toLowerCase()

  if (
    /\b(?:prepublishonly|check:all|verify:all)\b/.test(lower) ||
    /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:ci|check|gate|prepublishonly)\b/.test(lower) ||
    /^(?:make|just)\s+(?:check|ci|verify)\b/.test(lower)
  ) {
    return "full_gate"
  }

  if (
    /^(?:(?:npx|bunx)\s+)?(?:tsc|tsgo|pyright|mypy|svelte-check|vue-tsc)\b/.test(lower) ||
    /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?typecheck(?::[^\s]+)?\b/.test(lower) ||
    /^(?:uv\s+run\s+)?ty\s+check\b/.test(lower)
  ) {
    return "typecheck"
  }

  if (
    /^(?:(?:npx|bunx)\s+)?(?:eslint|biome|oxlint|ruff|flake8|golangci-lint|depcruise|dependency-cruiser)\b/.test(lower) ||
    /^(?:cargo\s+clippy|(?:(?:npx|bunx)\s+)?prettier\s+--check)\b/.test(lower) ||
    /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?lint(?::[^\s]+)?\b/.test(lower)
  ) {
    return "lint"
  }

  if (
    /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?build(?::[^\s]+)?\b/.test(lower) ||
    /^(?:(?:npx|bunx)\s+)?(?:vite\s+build|tsup|esbuild|cargo\s+build|go\s+build|mvn\s+compile|gradle\s+build|make\s+build)\b/.test(lower)
  ) {
    return "build"
  }

  const tokens = cmd.match(/"[^"]*"|'[^']*'|\S+/g) ?? []
  const isTestInvocation =
    /^(?:(?:npx|bunx)\s+)?(?:vitest|jest|pytest|mocha|ava)\b/.test(lower) ||
    /^(?:bun)\s+(?:run\s+)?test(?::[^\s]+)?\b/.test(lower) ||
    /^(?:npm|pnpm|yarn)\s+(?:run\s+)?test(?::[^\s]+)?\b/.test(lower) ||
    /^(?:go|cargo)\s+test\b/.test(lower) ||
    /^node\s+--test\b/.test(lower)

  if (!isTestInvocation) {
    return null
  }

  const hasFilterFlag =
    /\s(?:-t|-k|-g|-run|--test-name-pattern|--grep|--filter|--test)\b/.test(lower) ||
    /::/.test(cmd)
  if (hasFilterFlag) {
    return "targeted_test"
  }

  // Extract positional args after runner/subcommand to see if specific files or sub-packages were targeted
  const nonFlagPositionals: string[] = []
  let skipNextValue = false
  const flagsTakingValue = new Set(["-c", "--config", "-p", "--project", "--reporter", "--timeout", "--preload", "--env-file", "-r"])
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]!.replace(/^["']|["']$/g, "")
    if (skipNextValue) {
      skipNextValue = false
      continue
    }
    if (flagsTakingValue.has(tok)) {
      skipNextValue = true
      continue
    }
    if (tok.startsWith("-")) continue
    nonFlagPositionals.push(tok)
  }

  // Strip leading runner command + optional "run"/"test" subcommand
  let argStart = 1
  if (nonFlagPositionals[0] && /^(?:npx|bunx)$/i.test(nonFlagPositionals[0])) {
    argStart = 2
    if (nonFlagPositionals[1] && /^vitest$/i.test(nonFlagPositionals[1]) && nonFlagPositionals[2] === "run") {
      argStart = 3
    }
  } else if (nonFlagPositionals[0] && /^(?:npm|pnpm|yarn|bun|go|cargo)$/i.test(nonFlagPositionals[0])) {
    if (nonFlagPositionals[1] === "run") argStart = 3
    else if (nonFlagPositionals[1] === "test") argStart = 2
  } else if (nonFlagPositionals[0] && /^(?:vitest)$/i.test(nonFlagPositionals[0]) && nonFlagPositionals[1] === "run") {
    argStart = 2
  }
  const targets = nonFlagPositionals.slice(argStart).filter((arg) => arg !== "./..." && arg !== "--workspace")
  if (targets.length > 0) {
    return "targeted_test"
  }

  return "suite_test"
}

export function classifyTestCommandScopeOrNull(cmd: string): VerificationScope | null {
  const trimmed = cmd.trim()
  if (!trimmed) return null

  const rawSegments = splitShellCommandSegments(trimmed)
  if (rawSegments.length === 0) return null

  const segmentScopes: VerificationScope[] = []
  const queue = [...rawSegments]
  let guard = 0
  while (queue.length > 0 && guard < 128) {
    guard += 1
    const seg = queue.shift()!
    const withoutRedirs = stripShellRedirections(seg)
    const unwrapped = unwrapBalancedOuterSubshell(withoutRedirs)
    if (unwrapped !== null) {
      const innerSegs = splitShellCommandSegments(unwrapped)
      if (innerSegs.length > 0) {
        queue.push(...innerSegs)
        continue
      }
    }
    const scope = classifySingleSegmentScope(seg)
    if (scope !== null) segmentScopes.push(scope)
  }

  if (segmentScopes.length === 0) return null
  if (segmentScopes.includes("full_gate")) return "full_gate"

  const hasTests = segmentScopes.includes("suite_test") || segmentScopes.includes("targeted_test")
  const hasStaticOrBuildGate =
    segmentScopes.includes("typecheck") || segmentScopes.includes("lint") || segmentScopes.includes("build")
  if (hasTests && hasStaticOrBuildGate) {
    return "full_gate"
  }

  for (const preferred of ["suite_test", "typecheck", "lint", "build", "targeted_test"] as const) {
    if (segmentScopes.includes(preferred)) return preferred
  }
  return null
}

export function classifyTestCommandScope(cmd: string): VerificationScope {
  return classifyTestCommandScopeOrNull(cmd) ?? "targeted_test"
}

export function computeReceiptFreshness(
  receipt: VerificationReceiptRecord,
  liveHead: string,
  liveDirtyDigest: string,
  latestMaterialEditAt?: number | null,
): ReceiptFreshness {
  if (receipt.freshness_state === "stale_by_commit") return "stale_by_commit"
  if (receipt.freshness_state === "stale_by_edit") return "stale_by_edit"
  if (receipt.freshness_state === "missing") return "missing"

  const completedAt = receipt.completed_at ?? receipt.executed_at
  if (liveHead && receipt.git_head_sha !== liveHead) {
    return "stale_by_commit"
  }
  if (
    typeof latestMaterialEditAt === "number" &&
    Number.isFinite(latestMaterialEditAt) &&
    latestMaterialEditAt > completedAt
  ) {
    return "stale_by_edit"
  }
  if (liveDirtyDigest && receipt.dirty_tree_digest !== liveDirtyDigest) {
    return "stale_by_edit"
  }
  if (receipt.is_stale !== 0) {
    return "stale_by_edit"
  }
  return "current"
}

function receiptTimestamp(r: VerificationReceiptRecord): number {
  return r.completed_at ?? r.executed_at
}

function isSupersededByNewerCoveringPass(
  lane: ReceiptLaneSummary,
  fullGate: ReceiptLaneSummary,
  suiteTest: ReceiptLaneSummary,
): boolean {
  if (lane.scope === "full_gate" || lane.outcome === "missing") return false
  if (lane.freshness === "current") return false

  const laneTime = lane.completedAt ?? lane.executedAt ?? 0
  if (fullGate.outcome === "pass" && fullGate.freshness === "current") {
    const fgTime = fullGate.completedAt ?? fullGate.executedAt ?? 0
    if (fgTime > laneTime) return true
  }
  if (lane.scope === "targeted_test" && suiteTest.outcome === "pass" && suiteTest.freshness === "current") {
    const stTime = suiteTest.completedAt ?? suiteTest.executedAt ?? 0
    if (stTime > laneTime) return true
  }
  return false
}

export function evaluateReceiptHealth(
  receipts: readonly VerificationReceiptRecord[],
  liveHead: string,
  liveDirtyDigest: string,
  latestMaterialEditAt?: number | null,
): ReceiptHealth {
  const byScope = new Map<VerificationScope, VerificationReceiptRecord[]>()
  for (const scope of VERIFICATION_SCOPES) {
    byScope.set(scope, [])
  }
  for (const r of receipts) {
    const scope = r.receipt_scope ?? classifyTestCommandScope(r.command)
    byScope.get(scope)!.push(r)
  }

  const lanesMutable = {} as Record<VerificationScope, ReceiptLaneSummary>
  for (const scope of VERIFICATION_SCOPES) {
    const list = byScope.get(scope)!
    if (list.length === 0) {
      lanesMutable[scope] = {
        scope,
        outcome: "missing",
        freshness: "missing",
        receiptId: null,
        command: null,
        executedAt: null,
        completedAt: null,
        gitHeadSha: null,
      }
      continue
    }
    const sorted = [...list].sort((a, b) => {
      const diff = receiptTimestamp(b) - receiptTimestamp(a)
      return diff !== 0 ? diff : b.executed_at - a.executed_at
    })
    const latest = sorted[0]!
    lanesMutable[scope] = {
      scope,
      outcome: latest.outcome,
      freshness: computeReceiptFreshness(latest, liveHead, liveDirtyDigest, latestMaterialEditAt),
      receiptId: latest.receipt_id,
      command: latest.command,
      executedAt: latest.executed_at,
      completedAt: receiptTimestamp(latest),
      gitHeadSha: latest.git_head_sha,
    }
  }

  const fullGate = lanesMutable.full_gate
  const suiteTest = lanesMutable.suite_test
  const activeLanes = GATE_PRIORITY_SCOPES.map((s) => lanesMutable[s]).filter(
    (lane) => lane.outcome !== "missing" && !isSupersededByNewerCoveringPass(lane, fullGate, suiteTest),
  )

  const failingScopes = activeLanes.filter((l) => l.outcome === "fail").map((l) => l.scope)
  const timedOutScopes = activeLanes.filter((l) => l.outcome === "timeout").map((l) => l.scope)
  const cancelledScopes = activeLanes.filter((l) => l.outcome === "cancelled").map((l) => l.scope)
  const staleScopes = activeLanes
    .filter((l) => l.outcome === "pass" && l.freshness !== "current")
    .map((l) => l.scope)

  if (failingScopes.length > 0) {
    const dom = lanesMutable[failingScopes[0]!]
    return {
      status: "fail",
      outcome: "fail",
      freshness: dom.freshness,
      dominantScope: dom.scope,
      dominantReceiptId: dom.receiptId,
      gitHeadSha: dom.gitHeadSha,
      closeoutReady: false,
      lanes: lanesMutable,
      failingScopes,
      timedOutScopes,
      staleScopes,
      summary: `Failed (${dom.scope})`,
    }
  }

  if (timedOutScopes.length > 0) {
    const dom = lanesMutable[timedOutScopes[0]!]
    return {
      status: "timeout",
      outcome: "timeout",
      freshness: dom.freshness,
      dominantScope: dom.scope,
      dominantReceiptId: dom.receiptId,
      gitHeadSha: dom.gitHeadSha,
      closeoutReady: false,
      lanes: lanesMutable,
      failingScopes,
      timedOutScopes,
      staleScopes,
      summary: "Timed out",
    }
  }

  if (cancelledScopes.length > 0) {
    const dom = lanesMutable[cancelledScopes[0]!]
    return {
      status: "cancelled",
      outcome: "cancelled",
      freshness: dom.freshness,
      dominantScope: dom.scope,
      dominantReceiptId: dom.receiptId,
      gitHeadSha: dom.gitHeadSha,
      closeoutReady: false,
      lanes: lanesMutable,
      failingScopes,
      timedOutScopes,
      staleScopes,
      summary: "Cancelled",
    }
  }

  if (staleScopes.length > 0) {
    const dom = lanesMutable[staleScopes[0]!]
    return {
      status: "stale",
      outcome: "pass",
      freshness: dom.freshness,
      dominantScope: dom.scope,
      dominantReceiptId: dom.receiptId,
      gitHeadSha: dom.gitHeadSha,
      closeoutReady: false,
      lanes: lanesMutable,
      failingScopes,
      timedOutScopes,
      staleScopes,
      summary: "Stale (new edits/commits)",
    }
  }

  if (fullGate.outcome === "pass" && fullGate.freshness === "current") {
    return {
      status: "pass",
      outcome: "pass",
      freshness: "current",
      dominantScope: "full_gate",
      dominantReceiptId: fullGate.receiptId,
      gitHeadSha: fullGate.gitHeadSha,
      closeoutReady: true,
      lanes: lanesMutable,
      failingScopes,
      timedOutScopes,
      staleScopes,
      summary: fullGate.gitHeadSha ? `Verified @ ${fullGate.gitHeadSha.slice(0, 7)}` : "Verified @ HEAD",
    }
  }

  if (suiteTest.outcome === "pass" && suiteTest.freshness === "current") {
    return {
      status: "pass",
      outcome: "pass",
      freshness: "current",
      dominantScope: "suite_test",
      dominantReceiptId: suiteTest.receiptId,
      gitHeadSha: suiteTest.gitHeadSha,
      closeoutReady: true,
      lanes: lanesMutable,
      failingScopes,
      timedOutScopes,
      staleScopes,
      summary: suiteTest.gitHeadSha ? `Verified @ ${suiteTest.gitHeadSha.slice(0, 7)}` : "Verified @ HEAD",
    }
  }

  const partial =
    (lanesMutable.targeted_test.outcome === "pass" ? lanesMutable.targeted_test : null) ??
    activeLanes.find((l) => l.outcome === "pass" && l.freshness === "current") ??
    null
  if (partial) {
    return {
      status: "partial_pass",
      outcome: "pass",
      freshness: "current",
      dominantScope: partial.scope,
      dominantReceiptId: partial.receiptId,
      gitHeadSha: partial.gitHeadSha,
      closeoutReady: false,
      lanes: lanesMutable,
      failingScopes,
      timedOutScopes,
      staleScopes,
      summary: "Partial pass (targeted)",
    }
  }

  return {
    status: "missing",
    outcome: "missing",
    freshness: "missing",
    dominantScope: null,
    dominantReceiptId: null,
    gitHeadSha: null,
    closeoutReady: false,
    lanes: lanesMutable,
    failingScopes,
    timedOutScopes,
    staleScopes,
    summary: "No receipt",
  }
}

function checkCoveredPaths(
  coveredJson: string,
  liveMap: Readonly<Record<string, string>> | undefined,
  requiredPaths: readonly string[] | undefined,
): { readonly ok: boolean; readonly tampered: string[]; readonly missing: string[]; readonly detail?: string } {
  if (typeof coveredJson !== "string" || coveredJson.trim().length === 0) {
    return { ok: false, tampered: ["<empty covered_paths_sha256_json>"], missing: [], detail: "Receipt covered_paths_sha256_json is empty." }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(coveredJson)
  } catch {
    // intentional: malformed JSON in receipt fails closeout loudly as tampered_test_files
    return { ok: false, tampered: ["<malformed covered_paths_sha256_json>"], missing: [], detail: "Receipt covered_paths_sha256_json is malformed." }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, tampered: ["<invalid covered_paths_sha256_json>"], missing: [], detail: "Receipt covered_paths_sha256_json must be a JSON object." }
  }

  const expectedByPath = new Map<string, string>()
  const tampered = new Set<string>()
  const missing = new Set<string>()

  for (const [rawPath, expectedHash] of Object.entries(parsed as Record<string, unknown>)) {
    const rel = normalizeRepoPath(rawPath)
    if (!rel || typeof expectedHash !== "string" || !VALID_SHA256_RE.test(expectedHash.trim())) {
      tampered.add(rel || rawPath)
      continue
    }
    expectedByPath.set(rel, expectedHash.trim().toLowerCase())
  }

  for (const reqRaw of requiredPaths ?? []) {
    const reqPath = normalizeRepoPath(reqRaw)
    if (reqPath && !expectedByPath.has(reqPath)) {
      missing.add(reqPath)
      tampered.add(reqPath)
    }
  }

  if (liveMap !== undefined) {
    const normalizedLive = new Map<string, string>()
    for (const [rawPath, hash] of Object.entries(liveMap)) {
      const rel = normalizeRepoPath(rawPath)
      if (rel) normalizedLive.set(rel, hash.trim().toLowerCase())
    }
    for (const [relPath, expectedHash] of expectedByPath) {
      const liveHash = normalizedLive.get(relPath)
      if (!liveHash) {
        missing.add(relPath)
        tampered.add(relPath)
      } else if (liveHash !== expectedHash) {
        tampered.add(relPath)
      }
    }
  }

  const sortedTampered = [...tampered].sort()
  const sortedMissing = [...missing].sort()
  if (sortedTampered.length > 0) {
    return {
      ok: false,
      tampered: sortedTampered,
      missing: sortedMissing,
      detail: `Covered test file(s) missing or modified since receipt: ${sortedTampered.join(", ")}`,
    }
  }
  return { ok: true, tampered: [], missing: [] }
}

function evaluateSingleReceipt(
  receipt: VerificationReceiptRecord,
  input: VerifyCloseoutReceiptsInput,
  receiptHealth: ReceiptHealth,
): VerifyCloseoutReceiptsResult {
  if (receipt.is_stale !== 0) {
    return {
      ok: false,
      verified: false,
      reason: "stale_receipt",
      details: `Receipt ${receipt.receipt_id} is marked stale (is_stale=${receipt.is_stale}).`,
      receiptId: receipt.receipt_id,
      tamperedTestFiles: [],
      missingTestFiles: [],
      receiptHealth,
    }
  }
  if (receipt.exit_code !== 0) {
    return {
      ok: false,
      verified: false,
      reason: "nonzero_exit",
      details: `Receipt ${receipt.receipt_id} exited with code ${receipt.exit_code}.`,
      receiptId: receipt.receipt_id,
      tamperedTestFiles: [],
      missingTestFiles: [],
      receiptHealth,
    }
  }
  if (receipt.outcome !== "pass") {
    return {
      ok: false,
      verified: false,
      reason: "non_pass_outcome",
      details: `Receipt ${receipt.receipt_id} outcome is "${receipt.outcome}" (expected "pass").`,
      receiptId: receipt.receipt_id,
      tamperedTestFiles: [],
      missingTestFiles: [],
      receiptHealth,
    }
  }

  const coveredCheck = checkCoveredPaths(
    receipt.covered_paths_sha256_json,
    input.liveCoveredPathsSha256,
    input.requiredTestPaths,
  )
  if (!coveredCheck.ok) {
    return {
      ok: false,
      verified: false,
      reason: "tampered_test_files",
      details: coveredCheck.detail ?? "Covered test files changed or missing.",
      receiptId: receipt.receipt_id,
      tamperedTestFiles: coveredCheck.tampered,
      missingTestFiles: coveredCheck.missing,
      receiptHealth,
    }
  }

  if (receipt.git_head_sha !== input.liveHeadSha) {
    return {
      ok: false,
      verified: false,
      reason: "stale_head_sha",
      details: `Receipt ${receipt.receipt_id} anchored at ${receipt.git_head_sha.slice(0, 12)} != live HEAD ${input.liveHeadSha.slice(0, 12)}.`,
      receiptId: receipt.receipt_id,
      tamperedTestFiles: [],
      missingTestFiles: [],
      receiptHealth,
    }
  }

  if (receipt.dirty_tree_digest !== input.liveDirtyDigest) {
    return {
      ok: false,
      verified: false,
      reason: "stale_dirty_tree_digest",
      details: `Receipt ${receipt.receipt_id} dirty tree digest changed since execution.`,
      receiptId: receipt.receipt_id,
      tamperedTestFiles: [],
      missingTestFiles: [],
      receiptHealth,
    }
  }

  const freshness = computeReceiptFreshness(
    receipt,
    input.liveHeadSha,
    input.liveDirtyDigest,
    input.latestMaterialEditAt,
  )
  if (freshness !== "current") {
    return {
      ok: false,
      verified: false,
      reason: "stale_receipt",
      details: `Receipt ${receipt.receipt_id} freshness is "${freshness}".`,
      receiptId: receipt.receipt_id,
      tamperedTestFiles: [],
      missingTestFiles: [],
      receiptHealth,
    }
  }

  return {
    ok: true,
    verified: true,
    reason: "verified",
    details: `Verified closeout receipt ${receipt.receipt_id} at ${input.liveHeadSha.slice(0, 12)}.`,
    receiptId: receipt.receipt_id,
    tamperedTestFiles: [],
    missingTestFiles: [],
    receiptHealth,
  }
}

export function verifyCloseoutReceipts(
  input: VerifyCloseoutReceiptsInput,
): VerifyCloseoutReceiptsResult {
  const receiptHealth = evaluateReceiptHealth(
    input.receipts,
    input.liveHeadSha,
    input.liveDirtyDigest,
    input.latestMaterialEditAt,
  )

  if (input.receipts.length === 0) {
    return {
      ok: false,
      verified: false,
      reason: "no_receipt",
      details: "No verification receipt found for closeout.",
      receiptId: null,
      tamperedTestFiles: [],
      missingTestFiles: [],
      receiptHealth,
    }
  }

  const anchorCandidates = input.receipts
    .filter((r) => {
      const scope = r.receipt_scope ?? classifyTestCommandScope(r.command)
      return scope === "full_gate" || scope === "suite_test"
    })
    .sort((a, b) => {
      const diff = receiptTimestamp(b) - receiptTimestamp(a)
      return diff !== 0 ? diff : b.executed_at - a.executed_at
    })

  // If any gate lane failed/timed out/cancelled in multi-lane health, fail loudly
  if (
    receiptHealth.status === "fail" ||
    receiptHealth.status === "timeout" ||
    receiptHealth.status === "cancelled"
  ) {
    // Preserve single-receipt failure reasons when there is a single anchor candidate with no conflicting passing targeted_test
    const hasPassingTargeted = receiptHealth.lanes.targeted_test.outcome === "pass"
    if (anchorCandidates.length === 1 && !hasPassingTargeted && receiptHealth.dominantReceiptId === anchorCandidates[0]!.receipt_id) {
      return evaluateSingleReceipt(anchorCandidates[0]!, input, receiptHealth)
    }
    return {
      ok: false,
      verified: false,
      reason: "failing_gate_lane",
      details: `Closeout blocked by ${receiptHealth.status} in ${receiptHealth.dominantScope ?? "gate"} lane.`,
      receiptId: receiptHealth.dominantReceiptId,
      tamperedTestFiles: [],
      missingTestFiles: [],
      receiptHealth,
    }
  }

  if (anchorCandidates.length === 0) {
    return {
      ok: false,
      verified: false,
      reason: "targeted_only_receipt",
      details: "CloseoutReceiptGate requires a current passing full_gate or suite_test receipt.",
      receiptId: receiptHealth.dominantReceiptId,
      tamperedTestFiles: [],
      missingTestFiles: [],
      receiptHealth,
    }
  }

  // Required typecheck/lint/build lanes (when present) must also be current passing unless superseded by full_gate
  if (receiptHealth.status === "stale") {
    const staleGateScope = receiptHealth.staleScopes.find((s) => s !== "targeted_test")
    if (staleGateScope && anchorCandidates[0] && (anchorCandidates[0].receipt_scope ?? classifyTestCommandScope(anchorCandidates[0].command)) !== staleGateScope) {
      return {
        ok: false,
        verified: false,
        reason: "stale_receipt",
        details: `Required ${staleGateScope} lane is stale (${receiptHealth.freshness}).`,
        receiptId: receiptHealth.lanes[staleGateScope].receiptId,
        tamperedTestFiles: [],
        missingTestFiles: [],
        receiptHealth,
      }
    }
  }

  let latestFailure: VerifyCloseoutReceiptsResult | null = null
  for (const receipt of anchorCandidates) {
    const res = evaluateSingleReceipt(receipt, input, receiptHealth)
    if (res.ok) return res
    if (latestFailure === null) latestFailure = res
  }

  return latestFailure!
}

export const CloseoutReceiptGate = verifyCloseoutReceipts
