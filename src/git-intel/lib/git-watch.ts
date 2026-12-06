import { existsSync, lstatSync, readdirSync, realpathSync, watch, type FSWatcher } from "node:fs"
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

const RELEVANT_GIT_META_FILES = new Set([
  "HEAD",
  "index",
  "packed-refs",
  "MERGE_HEAD",
  "REBASE_HEAD",
  "CHERRY_PICK_HEAD",
  "ORIG_HEAD",
])

function isRelevantGitMetaPath(rawRel: string): boolean {
  const norm = rawRel.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "")
  if (!norm || norm.endsWith(".lock") || norm === "FETCH_HEAD") return false
  if (norm === "objects" || norm.startsWith("objects/")) return false
  if (RELEVANT_GIT_META_FILES.has(norm)) return true
  return (
    norm === "refs" ||
    norm.startsWith("refs/") ||
    norm === "logs" ||
    norm.startsWith("logs/") ||
    norm === "worktrees" ||
    norm.startsWith("worktrees/")
  )
}

export function watchGitRepository(repoPath: string, options: GitWatchOptions): GitRepositoryWatcher {
  const identity = inspectRepositoryGitIdentity(repoPath)
  const debounceMs = Math.max(25, Math.trunc(options.debounceMs ?? 500))
  const supportsRecursive = process.platform === "darwin" || process.platform === "win32"
  const baseRoots =
    identity.gitDir !== identity.gitCommonDir ? [identity.gitCommonDir, identity.gitDir] : [identity.gitCommonDir]

  let closed = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const pendingPaths = new Set<string>()
  const watchers = new Map<string, FSWatcher>()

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

  const attachDir = (dir: string, rootDir: string, watchOpts: { persistent: false; recursive?: boolean }, dynamicChildren: boolean) => {
    if (closed || watchers.has(dir) || !existsSync(dir)) return
    try {
      const watcher = watch(dir, watchOpts, (_eventType, filename) => {
        if (closed) return
        const relFromDir = filename ? String(filename) : ""
        const joined = relFromDir ? path.join(dir, relFromDir) : dir
        const relFromRoot = path.relative(rootDir, joined).replace(/\\/g, "/")
        if (!watchOpts.recursive && relFromDir) {
          const isMetaSubdir =
            dynamicChildren || relFromRoot === "refs" || relFromRoot === "logs" || relFromRoot === "worktrees"
          if (isMetaSubdir && !watchers.has(joined)) {
            try {
              if (lstatSync(joined).isDirectory()) attachSubtree(joined, rootDir)
            } catch {
              // intentional: transient git subdir may disappear concurrently during ref/worktree cleanup
            }
          }
        }
        if (!isRelevantGitMetaPath(relFromRoot)) return
        const displayRel = path.relative(identity.gitCommonDir, joined).replace(/\\/g, "/") || relFromRoot
        schedule(displayRel)
      })
      watcher.on("error", (err) => {
        if (!closed) options.onError?.(err)
      })
      watchers.set(dir, watcher)
    } catch (err) {
      options.onError?.(err instanceof Error ? err : new Error(String(err)))
    }
  }

  const attachSubtree = (dir: string, rootDir: string) => {
    if (closed || !existsSync(dir)) return
    attachDir(dir, rootDir, { persistent: false }, true)
    try {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) attachSubtree(path.join(dir, entry.name), rootDir)
      }
    } catch {
      // intentional: directory may disappear concurrently during branch/worktree deletion
    }
  }

  for (const rootDir of baseRoots) {
    if (supportsRecursive) {
      attachDir(rootDir, rootDir, { persistent: false, recursive: true }, false)
    } else {
      attachDir(rootDir, rootDir, { persistent: false }, false)
      for (const sub of ["refs", "logs", "worktrees"]) {
        attachSubtree(path.join(rootDir, sub), rootDir)
      }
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
    for (const watcher of watchers.values()) {
      try {
        watcher.close()
      } catch {
        // intentional: FSWatcher may already be closed during teardown
      }
    }
    watchers.clear()
  }

  return {
    canonicalRoot: identity.canonicalRoot,
    watchedPaths: [...watchers.keys()].sort(),
    close,
    stop: close,
    isClosed: () => closed,
  }
}
