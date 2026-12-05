import { existsSync, readdirSync, realpathSync, watch, type FSWatcher } from "node:fs"
import path from "node:path"
import {
  NotAGitRepoError,
  mintProjectId,
  mintWorktreeId,
  type WorktreeRecord,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"

export interface RepositoryGitIdentity {
  readonly canonicalRoot: string
  readonly gitCommonDir: string
  readonly gitDir: string
  readonly slug: string
  readonly name: string
  readonly projectId: string
  readonly gitRemoteFp: string | null
  readonly defaultBranch: string
  readonly headSha: string | null
}

export interface WorktreeDeltaCounts {
  readonly material: number
  readonly noise: number
  readonly digest: string | null
}

export interface EnumerateWorktreesOptions {
  readonly deltasByWorktreePath?: ReadonlyMap<string, WorktreeDeltaCounts>
  readonly updatedAt?: number
}

export interface GitWatchEvent {
  readonly canonicalRoot: string
  readonly changedPaths: readonly string[]
  readonly timestamp: number
}

export interface GitWatchOptions {
  readonly debounceMs?: number
  readonly onChange: (event: GitWatchEvent) => void
  readonly onError?: (error: Error) => void
}

export interface GitRepositoryWatcher {
  readonly canonicalRoot: string
  readonly watchedPaths: readonly string[]
  close(): void
  stop(): void
  isClosed(): boolean
}

function runGitSync(cwd: string, args: readonly string[]): { ok: boolean; stdout: string; stderr: string } {
  const proc = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  return {
    ok: proc.exitCode === 0,
    stdout: proc.stdout.toString("utf8").trim(),
    stderr: proc.stderr.toString("utf8").trim(),
  }
}

function safeRealpath(targetPath: string): string {
  try {
    return realpathSync(targetPath)
  } catch {
    // intentional: fall back to path.resolve when worktree directory is prunable or missing
    return path.resolve(targetPath)
  }
}

function normalizeRemoteFingerprint(rawUrl: string): string | null {
  const trimmed = rawUrl.trim()
  if (!trimmed) return null
  const scpMatch = /^[^@]+@([^:]+):(.+?)(?:\.git)?\/?$/.exec(trimmed)
  if (scpMatch) {
    return `${scpMatch[1]!.toLowerCase()}/${scpMatch[2]!.replace(/^\/+/, "")}`
  }
  try {
    const parsed = new URL(trimmed)
    const pathname = parsed.pathname.replace(/\.git\/?$/, "").replace(/^\/+|\/+$/g, "")
    return pathname ? `${parsed.host.toLowerCase()}/${pathname}` : parsed.host.toLowerCase()
  } catch {
    // intentional: local or non-URL remote falls back to scrubbed basename
    return trimmed.replace(/\.git\/?$/, "")
  }
}

function sanitizeSlug(name: string): string {
  const cleaned = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
  return cleaned || "repo"
}

export function inspectRepositoryGitIdentity(repoPath: string): RepositoryGitIdentity {
  const resolvedInput = path.resolve(repoPath)
  if (!existsSync(resolvedInput)) {
    throw new NotAGitRepoError(repoPath, `Repository path does not exist: ${repoPath}`)
  }
  const topRes = runGitSync(resolvedInput, ["rev-parse", "--show-toplevel", "--git-dir", "--git-common-dir"])
  if (!topRes.ok) {
    throw new NotAGitRepoError(repoPath, topRes.stderr || undefined)
  }
  const [rawRoot, rawGitDir, rawCommonDir] = topRes.stdout.split(/\r?\n/)
  if (!rawRoot) {
    throw new NotAGitRepoError(repoPath)
  }

  const canonicalRoot = safeRealpath(rawRoot)
  const gitDir = safeRealpath(path.isAbsolute(rawGitDir ?? "") ? rawGitDir! : path.resolve(resolvedInput, rawGitDir ?? ".git"))
  const gitCommonDir = safeRealpath(
    path.isAbsolute(rawCommonDir ?? "") ? rawCommonDir! : path.resolve(resolvedInput, rawCommonDir ?? ".git"),
  )
  const name = path.basename(canonicalRoot) || "repo"
  const slug = sanitizeSlug(name)
  const projectId = mintProjectId(sha256Hex(canonicalRoot).slice(0, 8), slug)

  const remoteRes = runGitSync(canonicalRoot, ["remote", "get-url", "origin"])
  const gitRemoteFp = remoteRes.ok ? normalizeRemoteFingerprint(remoteRes.stdout) : null

  const originHeadRes = runGitSync(canonicalRoot, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])
  const localBranchRes = runGitSync(canonicalRoot, ["symbolic-ref", "--short", "HEAD"])
  const defaultBranch = originHeadRes.ok
    ? originHeadRes.stdout.replace(/^origin\//, "")
    : localBranchRes.ok && localBranchRes.stdout
      ? localBranchRes.stdout
      : "main"

  const headRes = runGitSync(canonicalRoot, ["rev-parse", "--verify", "HEAD"])
  const headSha = headRes.ok && /^[0-9a-f]{40}$/i.test(headRes.stdout) ? headRes.stdout.toLowerCase() : null

  return {
    canonicalRoot,
    gitCommonDir,
    gitDir,
    slug,
    name,
    projectId,
    gitRemoteFp,
    defaultBranch,
    headSha,
  }
}

function readAheadBehind(wtPath: string): { upstreamRef: string | null; ahead: number; behind: number } {
  const upRes = runGitSync(wtPath, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"])
  if (!upRes.ok || !upRes.stdout) {
    return { upstreamRef: null, ahead: 0, behind: 0 }
  }
  const countRes = runGitSync(wtPath, ["rev-list", "--left-right", "--count", `HEAD...${upRes.stdout}`])
  if (!countRes.ok) {
    return { upstreamRef: upRes.stdout, ahead: 0, behind: 0 }
  }
  const [aheadRaw, behindRaw] = countRes.stdout.split(/\s+/)
  return {
    upstreamRef: upRes.stdout,
    ahead: Number.parseInt(aheadRaw ?? "0", 10) || 0,
    behind: Number.parseInt(behindRaw ?? "0", 10) || 0,
  }
}

export function enumerateWorktrees(
  repoRoot: string,
  projectId: string,
  options: EnumerateWorktreesOptions = {},
): WorktreeRecord[] {
  const res = runGitSync(repoRoot, ["worktree", "list", "--porcelain"])
  if (!res.ok) {
    throw new NotAGitRepoError(repoRoot, res.stderr || undefined)
  }

  const now = options.updatedAt ?? Date.now()
  const records: WorktreeRecord[] = []
  const blocks = res.stdout.split(/\r?\n\r?\n/).filter((b) => b.trim().length > 0)

  for (const block of blocks) {
    let wtPath = ""
    let headSha: string | null = null
    let branch: string | null = null
    let isBare = false
    let isPrunable = false

    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("worktree ")) {
        wtPath = safeRealpath(line.slice("worktree ".length).trim())
      } else if (line.startsWith("HEAD ")) {
        const sha = line.slice("HEAD ".length).trim().toLowerCase()
        headSha = /^[0-9a-f]{40}$/.test(sha) && sha !== "0".repeat(40) ? sha : null
      } else if (line.startsWith("branch ")) {
        branch = line.slice("branch ".length).trim().replace(/^refs\/heads\//, "")
      } else if (line === "bare") {
        isBare = true
      } else if (line.startsWith("prunable")) {
        isPrunable = true
      }
    }

    if (!wtPath || isBare || isPrunable || !existsSync(wtPath)) continue
    const div = readAheadBehind(wtPath)
    const counts = options.deltasByWorktreePath?.get(wtPath)
    records.push({
      worktree_id: mintWorktreeId(sha256Hex(`${projectId}:${wtPath}`).slice(0, 12)),
      project_id: projectId,
      path: wtPath,
      branch,
      head_sha: headSha,
      upstream_ref: div.upstreamRef,
      ahead_count: div.ahead,
      behind_count: div.behind,
      material_dirty_count: counts?.material ?? 0,
      noise_dirty_count: counts?.noise ?? 0,
      tree_digest: counts?.digest ?? null,
      updated_at: now,
    })
  }

  return records
}

function collectPassiveWatchTargets(gitCommonDir: string, gitDir: string): string[] {
  const candidates = [
    path.join(gitCommonDir, "HEAD"),
    path.join(gitCommonDir, "index"),
    path.join(gitCommonDir, "logs"),
    path.join(gitCommonDir, "refs"),
    path.join(gitCommonDir, "worktrees"),
    path.join(gitDir, "HEAD"),
    path.join(gitDir, "index"),
  ]

  const addRecursiveDirs = (dir: string, out: Set<string>) => {
    if (!existsSync(dir)) return
    out.add(dir)
    try {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          addRecursiveDirs(path.join(dir, entry.name), out)
        }
      }
    } catch {
      // intentional: directory may disappear concurrently during branch/worktree deletion
    }
  }

  const targets = new Set<string>()
  for (const target of candidates) {
    if (!existsSync(target)) continue
    if (target.endsWith("refs") || target.endsWith("worktrees") || target.endsWith("logs")) {
      addRecursiveDirs(target, targets)
    } else {
      targets.add(target)
    }
  }
  return [...targets].sort()
}

export function watchGitRepository(repoPath: string, options: GitWatchOptions): GitRepositoryWatcher {
  const identity = inspectRepositoryGitIdentity(repoPath)
  const debounceMs = Math.max(25, Math.trunc(options.debounceMs ?? 500))
  const targets = collectPassiveWatchTargets(identity.gitCommonDir, identity.gitDir)

  let closed = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const pendingPaths = new Set<string>()
  const watchers: FSWatcher[] = []

  const flush = () => {
    timer = null
    if (closed || pendingPaths.size === 0) return
    const changedPaths = [...pendingPaths].sort()
    pendingPaths.clear()
    options.onChange({
      canonicalRoot: identity.canonicalRoot,
      changedPaths,
      timestamp: Date.now(),
    })
  }

  const schedule = (relHint: string) => {
    if (closed) return
    pendingPaths.add(relHint)
    if (timer) clearTimeout(timer)
    timer = setTimeout(flush, debounceMs)
  }

  for (const target of targets) {
    try {
      const watcher = watch(target, { persistent: false }, (_eventType, filename) => {
        const joined = filename ? path.join(target, String(filename)) : target
        const rel = path.relative(identity.gitCommonDir, joined) || path.basename(target)
        schedule(rel)
      })
      watcher.on("error", (err) => {
        if (!closed) options.onError?.(err)
      })
      watchers.push(watcher)
    } catch (err) {
      options.onError?.(err instanceof Error ? err : new Error(String(err)))
    }
  }

  const close = () => {
    if (closed) return
    closed = true
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    pendingPaths.clear()
    for (const watcher of watchers) {
      try {
        watcher.close()
      } catch {
        // intentional: FSWatcher may already be closed during teardown
      }
    }
    watchers.length = 0
  }

  return {
    canonicalRoot: identity.canonicalRoot,
    watchedPaths: targets,
    close,
    stop: close,
    isClosed: () => closed,
  }
}
