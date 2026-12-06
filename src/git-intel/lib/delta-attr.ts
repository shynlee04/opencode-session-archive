import { lstatSync, readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import {
  NotAGitRepoError,
  normalizeRepoPath,
  type ChangeSector,
  type DeltaMateriality,
  type ModuleNodeRecord,
  type WorkingTreeDeltaRecord,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import type { WorkingTreeDeltaE4Input } from "../../store/index.ts"
import { classifyChangeSector } from "./commit-batch.ts"
import { applyPatchBlock, parsePatchBlocks, type ParsedPatchBlock } from "./patch-solver.ts"

export { applyPatchBlock, parsePatchBlocks, type ParsedPatchBlock }

export type DeltaAttributionKind =
  | "agent"
  | "agent_sealed"
  | "agent_fragment"
  | "agent_shell"
  | "agent_then_changed"
  | "other_session"
  | "owner_or_external"
  | "pre_existing"
  | "unknown"

export interface DeltaLedgerEntry {
  readonly session: string
  readonly path: string
  readonly op: "add" | "modify" | "delete" | "rename"
  readonly tool: string
  readonly before: string | null
  readonly after: string | null
  readonly scope: "file" | "fragment" | "none"
  readonly t: number
  readonly newSnippet?: string
}

export interface DeltaShellWrite {
  readonly t: number
  readonly known: boolean
  readonly after?: string | null
  readonly command: string
}

export interface DeltaAttributionInput {
  readonly path: string
  readonly current: string | null
  readonly currentContent?: string
  readonly baseline: ReadonlyMap<string, string | null>
  readonly runLedger: readonly DeltaLedgerEntry[]
  readonly otherLedger: readonly DeltaLedgerEntry[]
  readonly shellWrites: ReadonlyMap<string, DeltaShellWrite>
  readonly runStart: number
  readonly headCommitMs?: number
  readonly mtime: number
  readonly commitFiles?: ReadonlyMap<string, string | null>
}

export interface DeltaAttributionResult {
  readonly attribution: DeltaAttributionKind
  readonly fresh: "fresh" | "stale"
  readonly session?: string
  readonly rule: string
}

export interface DeltaMaterialityClassification {
  readonly materiality: DeltaMateriality
  readonly sector: ChangeSector
  readonly isNoise: boolean
  readonly isBlocked: boolean
  readonly reason: string
}

export interface ScanWorkingTreeOptions {
  readonly repoRoot: string
  readonly worktreeId: string
  readonly runId?: string | null
  readonly workstreamId?: string | null
  readonly workflowLoopId?: string | null
  readonly runContextByRunId?: ReadonlyMap<string, { readonly workstreamId?: string | null; readonly workflowLoopId?: string | null }>
  readonly previousDeltas?: readonly WorkingTreeDeltaE4Input[]
  readonly runStart?: number
  readonly headCommitMs?: number
  readonly runLedger?: readonly DeltaLedgerEntry[]
  readonly otherLedger?: readonly DeltaLedgerEntry[]
  readonly shellWrites?: ReadonlyMap<string, DeltaShellWrite>
  readonly modules?: readonly ModuleNodeRecord[]
  readonly nowMs?: number
}

export interface ScanWorkingTreeResult {
  readonly deltas: readonly WorkingTreeDeltaE4Input[]
  readonly clearedDeltas: readonly WorkingTreeDeltaE4Input[]
  readonly materialDirtyCount: number
  readonly noiseDirtyCount: number
  readonly contextDirtyCount: number
  readonly blockedDirtyCount: number
  readonly baseHeadSha: string | null
}

export interface DeltaCommitChainInput {
  readonly deltas: readonly WorkingTreeDeltaE4Input[]
  readonly commitSha: string
  readonly committedAt: number
  readonly committedFileHashes: ReadonlyMap<string, string | null>
}

export interface DeltaCommitChainMatch {
  readonly relPath: string
  readonly commitSha: string
  readonly contentSha256: string | null
  readonly shaMatched: boolean
  readonly workstreamId: string | null
  readonly workflowLoopId: string | null
  readonly attributingRunId: string | null
  readonly firstDirtyAt: number
  readonly clearedAt: number
  readonly dirtyDurationMs: number
}

const NOISE_PATH_RE =
  /^(?:\.(?:claude|cursor|codex|gemini|opencode|hivemind|session-archive|local-builds|worktree|cache)\/|\.planning\/(?:screenshots|human-used-prompting|notes-for-human-used-only)\/|session-[^/]+\.(?:md|json)$|.*-rollback-|\.hivemind-extracted\/|(?:node_modules|dist|build|coverage|tmp)\/)|(?:^|\/)(?:\.DS_Store|Thumbs\.db|.*\.sw[po]|.*\.log)$/i
const BLOCKED_SECRET_RE =
  /(?:^|\/)(?:\.env(?!\.(?:example|template|sample)$)(?:\.[^/]+)?|auth-state[^/]*|.*\.(?:pem|key|p12)|.*(?:credentials|secret).*)$/i
const CONFLICT_CODES = new Set(["UU", "AA", "DD", "AU", "UA", "DU", "UD"])

export function classifyDeltaMateriality(relPath: string, porcelainStatus = " M"): DeltaMaterialityClassification {
  const norm = normalizeRepoPath(relPath)
  const sector = classifyChangeSector(norm)
  if (CONFLICT_CODES.has(porcelainStatus)) {
    return { materiality: "blocked", sector, isNoise: false, isBlocked: true, reason: "merge_conflict" }
  }
  if (BLOCKED_SECRET_RE.test(norm)) {
    return { materiality: "blocked", sector, isNoise: false, isBlocked: true, reason: "secret_or_credential_path" }
  }
  if (NOISE_PATH_RE.test(norm) || (porcelainStatus === "??" && /^\.(?:idea|vscode)\//.test(norm))) {
    return { materiality: "noise", sector, isNoise: true, isBlocked: false, reason: "workspace_or_harness_noise" }
  }
  if (sector === "docs") {
    return { materiality: "context", sector, isNoise: false, isBlocked: false, reason: "documentation_context" }
  }
  return { materiality: "material", sector, isNoise: false, isBlocked: false, reason: "tracked_or_source_delta" }
}

export function attributeDelta(input: DeltaAttributionInput): DeltaAttributionResult {
  const { path: relPath, current, currentContent, baseline, runLedger, otherLedger, shellWrites, runStart, headCommitMs = 0, mtime, commitFiles } = input
  const rows = runLedger.filter((e) => e.path === relPath && e.scope !== "none")
  const latest = rows[rows.length - 1]
  let lastExactIdx = -1
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (rows[i]!.scope === "file") { lastExactIdx = i; break }
  }

  if (commitFiles?.has(relPath)) {
    const expected = commitFiles.get(relPath) ?? null
    const exactMatch = [...rows].reverse().find((r) => r.scope === "file" && r.after === expected)
    if (exactMatch) return { attribution: "agent_sealed", fresh: expected === current ? "fresh" : "stale", session: exactMatch.session, rule: "commit" }
    const frag = rows.slice(lastExactIdx + 1).reverse().find((r) => r.scope === "fragment" && r.newSnippet && currentContent?.includes(r.newSnippet))
    if (frag) return { attribution: "agent_sealed", fresh: expected === current ? "fresh" : "stale", session: frag.session, rule: "commit" }
    const sw = shellWrites.get(relPath)
    if (sw && (!sw.known || sw.after === expected)) return { attribution: "agent_sealed", fresh: expected === current ? "fresh" : "stale", rule: "commit" }
    if (latest) return { attribution: "agent_then_changed", fresh: "stale", session: latest.session, rule: "commit" }
    return { attribution: "owner_or_external", fresh: "stale", rule: "commit" }
  }

  const exact = lastExactIdx >= 0 ? rows[lastExactIdx] : undefined
  if (exact) {
    if (latest && latest.scope === "fragment" && rows.length - 1 > lastExactIdx) {
      const ok = Boolean(latest.newSnippet && currentContent?.includes(latest.newSnippet))
      return { attribution: ok ? "agent_fragment" : "agent_then_changed", fresh: ok ? "fresh" : "stale", session: latest.session, rule: "ledger-fragment" }
    }
    const laterShell = shellWrites.get(relPath)
    if (exact.after !== current && laterShell && laterShell.t >= exact.t) {
      return { attribution: "agent_shell", fresh: "fresh", session: exact.session, rule: "shell" }
    }
    return { attribution: exact.after === current ? "agent" : "agent_then_changed", fresh: exact.after === current ? "fresh" : "stale", session: exact.session, rule: "ledger" }
  }
  if (latest) {
    const ok = Boolean(latest.newSnippet && currentContent?.includes(latest.newSnippet))
    return { attribution: ok ? "agent_fragment" : "agent_then_changed", fresh: ok ? "fresh" : "stale", session: latest.session, rule: "ledger-fragment" }
  }
  const sw = shellWrites.get(relPath)
  if (sw && sw.t >= runStart) {
    return { attribution: "agent_shell", fresh: !sw.known || sw.after === current ? "fresh" : "stale", rule: "shell" }
  }
  const effBase = Math.max(runStart, headCommitMs)
  const other = otherLedger.find((e) => e.path === relPath && (effBase === 0 || e.t >= effBase))
  if (other) return { attribution: "other_session", fresh: other.after === current ? "fresh" : "stale", session: other.session, rule: "other-session" }
  if (baseline.has(relPath)) {
    const base = baseline.get(relPath) ?? null
    if (base === current || (effBase > 0 && mtime > 0 && mtime < effBase)) return { attribution: "pre_existing", fresh: "fresh", rule: "baseline" }
    return { attribution: "owner_or_external", fresh: "stale", rule: "baseline" }
  }
  if (effBase > 0 && mtime > 0 && mtime < effBase) return { attribution: "pre_existing", fresh: "fresh", rule: "mtime" }
  if (mtime >= effBase && mtime > 0) return { attribution: "owner_or_external", fresh: "stale", rule: "mtime" }
  return { attribution: "unknown", fresh: "stale", rule: "none" }
}

function expandCollapsedPlanningDir(repoRoot: string, relDir: string): string[] {
  const out: string[] = []
  const walk = (dirRel: string) => {
    if (out.length >= 200) return
    const abs = path.join(repoRoot, dirRel)
    try {
      for (const entry of readdirSync(abs, { withFileTypes: true })) {
        const childRel = `${dirRel.replace(/\/+$/, "")}/${entry.name}`
        if (entry.isDirectory()) walk(childRel)
        else if (entry.isFile()) out.push(childRel)
      }
    } catch {
      // intentional: skip unreadable untracked directory entries
    }
  }
  walk(relDir)
  return out.length > 0 ? out : [relDir]
}

export function linkWorkingTreeDeltaChain(input: DeltaCommitChainInput): readonly DeltaCommitChainMatch[] {
  const byPath = new Map<string, WorkingTreeDeltaE4Input>()
  for (const d of input.deltas) {
    const norm = normalizeRepoPath(d.rel_path)
    if (norm) byPath.set(norm, d)
  }
  const matches: DeltaCommitChainMatch[] = []
  for (const [rawPath, committedSha] of input.committedFileHashes) {
    const relPath = normalizeRepoPath(rawPath)
    if (!relPath) continue
    const delta = byPath.get(relPath)
    if (!delta) continue
    const firstDirtyAt = delta.first_dirty_at && delta.first_dirty_at > 0 ? delta.first_dirty_at : delta.updated_at
    const clearedAt = Math.max(firstDirtyAt, input.committedAt)
    const shaMatched = Boolean(delta.content_sha256 && committedSha && delta.content_sha256 === committedSha)
    matches.push({
      relPath,
      commitSha: input.commitSha,
      contentSha256: delta.content_sha256,
      shaMatched,
      workstreamId: delta.workstream_id ?? null,
      workflowLoopId: delta.workflow_loop_id ?? null,
      attributingRunId: delta.attributing_run_id,
      firstDirtyAt,
      clearedAt,
      dirtyDurationMs: Math.max(0, clearedAt - firstDirtyAt),
    })
  }
  return matches
}

export function scanWorkingTreeDeltas(options: ScanWorkingTreeOptions): ScanWorkingTreeResult {
  const { repoRoot, worktreeId } = options
  const statusProc = Bun.spawnSync(["git", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=normal"], {
    cwd: repoRoot, stdout: "pipe", stderr: "pipe",
  })
  if (statusProc.exitCode !== 0) throw new NotAGitRepoError(repoRoot, statusProc.stderr.toString("utf8").trim())
  const headProc = Bun.spawnSync(["git", "rev-parse", "--verify", "HEAD"], { cwd: repoRoot, stdout: "pipe", stderr: "pipe" })
  const baseHeadSha = headProc.exitCode === 0 ? headProc.stdout.toString("utf8").trim().toLowerCase() : null
  const now = options.nowMs ?? Date.now()
  const modules = [...(options.modules ?? [])].sort((a, b) => b.root_path.length - a.root_path.length)
  const deltas: WorkingTreeDeltaE4Input[] = []
  const clearedDeltas: WorkingTreeDeltaE4Input[] = []
  const prevByPath = new Map<string, WorkingTreeDeltaE4Input>()
  for (const prev of options.previousDeltas ?? []) {
    if (prev.worktree_id === worktreeId) prevByPath.set(normalizeRepoPath(prev.rel_path), prev)
  }
  const earliestLedgerByPath = new Map<string, number>()
  for (const entry of [...(options.runLedger ?? []), ...(options.otherLedger ?? [])]) {
    const np = normalizeRepoPath(entry.path)
    if (!np || entry.t <= 0 || entry.t > now) continue
    const cur = earliestLedgerByPath.get(np)
    if (cur === undefined || entry.t < cur) earliestLedgerByPath.set(np, entry.t)
  }
  let materialDirtyCount = 0
  let noiseDirtyCount = 0
  let contextDirtyCount = 0
  let blockedDirtyCount = 0

  const expandedEntries: Array<{ op: string; relPath: string }> = []
  for (const chunk of statusProc.stdout.toString("utf8").split("\0")) {
    if (chunk.length < 4) continue
    const op = chunk.slice(0, 2)
    const relPath = normalizeRepoPath(chunk.slice(3))
    if (!relPath) continue
    if (op === "??" && relPath === ".planning/") {
      for (const child of expandCollapsedPlanningDir(repoRoot, relPath)) expandedEntries.push({ op, relPath: child })
    } else {
      expandedEntries.push({ op, relPath })
    }
  }

  const activePaths = new Set<string>()
  for (const { op, relPath } of expandedEntries) {
    activePaths.add(relPath)
    const cls = classifyDeltaMateriality(relPath, op)
    if (cls.materiality === "material") materialDirtyCount += 1
    else if (cls.materiality === "noise") noiseDirtyCount += 1
    else if (cls.materiality === "context") contextDirtyCount += 1
    else blockedDirtyCount += 1

    const abs = path.join(repoRoot, relPath)
    let contentSha: string | null = null
    let currentContent: string | undefined
    let mtime = 0
    try {
      const st = lstatSync(abs)
      mtime = st.mtimeMs
      if (st.isFile()) {
        const bytes = readFileSync(abs)
        contentSha = sha256Hex(bytes)
        if (bytes.byteLength <= 262_144) currentContent = bytes.toString("utf8")
      }
    } catch {
      // intentional: deleted working tree paths do not exist on disk
    }

    const baselineMap = new Map<string, string | null>()
    if (baseHeadSha && op !== "??") {
      const showProc = Bun.spawnSync(["git", "show", `HEAD:${relPath}`], { cwd: repoRoot, stdout: "pipe", stderr: "pipe" })
      if (showProc.exitCode === 0) baselineMap.set(relPath, sha256Hex(showProc.stdout))
    }

    const attr = attributeDelta({
      path: relPath,
      current: contentSha,
      currentContent,
      baseline: baselineMap,
      runLedger: options.runLedger ?? [],
      otherLedger: options.otherLedger ?? [],
      shellWrites: options.shellWrites ?? new Map(),
      runStart: options.runStart ?? 0,
      headCommitMs: options.headCommitMs,
      mtime,
    })

    const matchedMod = modules.find((m) => {
      const root = m.root_path.replace(/\/+$/, "")
      return root === "." || relPath === root || relPath.startsWith(`${root}/`)
    })

    const prev = prevByPath.get(relPath)
    const attributingRunId = attr.session ?? (attr.attribution.startsWith("agent") ? (options.runId ?? null) : null)
    const runCtx = attributingRunId ? options.runContextByRunId?.get(attributingRunId) : undefined
    const allowContext = attributingRunId !== null || cls.materiality === "material" || cls.materiality === "context"
    const workstreamId = runCtx?.workstreamId ?? (allowContext ? options.workstreamId : null) ?? prev?.workstream_id ?? null
    const workflowLoopId = runCtx?.workflowLoopId ?? (allowContext ? options.workflowLoopId : null) ?? prev?.workflow_loop_id ?? null
    const firstDirtyAt = prev && prev.cleared_at == null
      ? (prev.first_dirty_at && prev.first_dirty_at > 0 ? prev.first_dirty_at : prev.updated_at)
      : (earliestLedgerByPath.get(relPath) ?? now)

    deltas.push({
      worktree_id: worktreeId, rel_path: relPath, base_head_sha: baseHeadSha, op, sector: cls.sector,
      module_id: matchedMod?.module_id ?? null, workstream_id: workstreamId, workflow_loop_id: workflowLoopId,
      materiality: cls.materiality, attribution_kind: attr.attribution, attributing_run_id: attributingRunId,
      content_sha256: contentSha, first_dirty_at: firstDirtyAt, cleared_at: null,
      dirty_duration_ms: Math.max(0, now - firstDirtyAt), updated_at: now,
    })
  }

  for (const [relPath, prev] of prevByPath) {
    if (activePaths.has(relPath) || prev.cleared_at != null) continue
    const firstDirtyAt = prev.first_dirty_at && prev.first_dirty_at > 0 ? prev.first_dirty_at : prev.updated_at
    clearedDeltas.push({
      ...prev, first_dirty_at: firstDirtyAt, cleared_at: now,
      dirty_duration_ms: Math.max(0, now - firstDirtyAt), updated_at: now,
    })
  }

  return { deltas, clearedDeltas, materialDirtyCount, noiseDirtyCount, contextDirtyCount, blockedDirtyCount, baseHeadSha }
}
