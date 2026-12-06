import { lstatSync, readFileSync, readlinkSync } from "node:fs"
import path from "node:path"
import { NotAGitRepoError, normalizeRepoPath } from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import { classifyDeltaMateriality } from "./delta-attr.ts"
import { assertPathContainedInRepo } from "./path-safety.ts"

export interface DirtyTreeDigestOptions {
  readonly includeUntracked?: boolean
  readonly excludePrefixes?: readonly string[]
}

export interface DirtyFileDigestEntry {
  readonly relPath: string
  readonly status: string
  readonly kind: "file" | "symlink" | "gitlink_or_dir" | "deleted" | "special"
  readonly sha256: string
}

export interface DirtyTreeDigestResult {
  readonly headSha: string | null
  readonly treeSha: string
  readonly dirtyTreeDigest: string
  readonly dirtyFiles: readonly DirtyFileDigestEntry[]
  readonly elapsedMs: number
}

const DEFAULT_EXCLUDED_PREFIXES = [".hivemind/", ".planning/", ".git/"] as const
const UNBORN_SHA = "0".repeat(40)

function isExcludedDigestPath(
  relPath: string,
  porcelainStatus: string,
  extraPrefixes: readonly string[],
): boolean {
  if (!relPath) return true
  for (const prefix of DEFAULT_EXCLUDED_PREFIXES) {
    const bare = prefix.slice(0, -1)
    if (relPath === bare || relPath.startsWith(prefix)) return true
  }
  for (const rawPrefix of extraPrefixes) {
    const norm = normalizeRepoPath(rawPrefix).replace(/\/+$/, "")
    if (!norm) continue
    if (relPath === norm || relPath.startsWith(`${norm}/`)) return true
  }
  return classifyDeltaMateriality(relPath, porcelainStatus).isNoise
}

async function spawnPipeUtf8(cwd: string, args: readonly string[]): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { exitCode, stdout, stderr }
}

function hashDirtyEntry(repoRoot: string, relPath: string, status: string): DirtyFileDigestEntry {
  const abs = path.join(repoRoot, relPath)
  try {
    const st = lstatSync(abs)
    if (st.isFile()) {
      const digest = new Bun.CryptoHasher("sha256").update(readFileSync(abs)).digest("hex")
      return { relPath, status, kind: "file", sha256: digest }
    }
    if (st.isSymbolicLink()) {
      const target = readlinkSync(abs)
      return { relPath, status, kind: "symlink", sha256: sha256Hex(`symlink:${target}`) }
    }
    if (st.isDirectory()) {
      return { relPath, status, kind: "gitlink_or_dir", sha256: sha256Hex(`gitlink:${relPath}`) }
    }
    return { relPath, status, kind: "special", sha256: sha256Hex(`special:${relPath}`) }
  } catch {
    // intentional: deleted working tree paths or ENOENT hash deterministically as deleted tombstones
    return { relPath, status, kind: "deleted", sha256: sha256Hex(`deleted:${relPath}`) }
  }
}

export function parsePorcelainZStatus(rawStatus: string): Array<{ status: string; relPath: string }> {
  const entries: Array<{ status: string; relPath: string }> = []
  const chunks = rawStatus.split("\0")
  for (const chunk of chunks) {
    if (chunk.length < 4) continue
    const status = chunk.slice(0, 2)
    const relPath = normalizeRepoPath(chunk.slice(3))
    if (!relPath) continue
    entries.push({ status, relPath })
  }
  return entries
}

export async function computeDirtyTreeDigest(
  repoRoot: string,
  options: DirtyTreeDigestOptions = {},
): Promise<DirtyTreeDigestResult> {
  const t0 = performance.now()
  const includeUntracked = options.includeUntracked !== false
  const extraPrefixes = options.excludePrefixes ?? []
  const untrackedFlag = includeUntracked ? "--untracked-files=normal" : "--untracked-files=no"

  // Parallel Method 1 O(dirty): tree SHA + porcelain-z status concurrently, zero git write-tree
  const [treeAndHeadRes, statusRes] = await Promise.all([
    spawnPipeUtf8(repoRoot, ["rev-parse", "HEAD^{tree}", "HEAD"]),
    spawnPipeUtf8(repoRoot, ["status", "--porcelain=v1", "-z", "--no-renames", untrackedFlag]),
  ])

  if (statusRes.exitCode !== 0) {
    throw new NotAGitRepoError(repoRoot, statusRes.stderr.trim() || `git status failed at ${repoRoot}`)
  }

  let treeSha = UNBORN_SHA
  let headSha: string | null = null
  if (treeAndHeadRes.exitCode === 0) {
    const lines = treeAndHeadRes.stdout.trim().split(/\r?\n/).filter(Boolean)
    if (lines[0] && /^[0-9a-f]{40}$/i.test(lines[0])) treeSha = lines[0].toLowerCase()
    if (lines[1] && /^[0-9a-f]{40}$/i.test(lines[1])) headSha = lines[1].toLowerCase()
  }

  const filtered = parsePorcelainZStatus(statusRes.stdout)
    .filter((entry) => !isExcludedDigestPath(entry.relPath, entry.status, extraPrefixes))
    .sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : a.status.localeCompare(b.status)))

  const dirtyFiles: DirtyFileDigestEntry[] = []
  const hasher = new Bun.CryptoHasher("sha256")
  hasher.update(treeSha)
  hasher.update("\0")

  for (const entry of filtered) {
    const hashed = hashDirtyEntry(repoRoot, entry.relPath, entry.status)
    dirtyFiles.push(hashed)
    hasher.update(hashed.relPath)
    hasher.update("\0")
    hasher.update(hashed.status)
    hasher.update("\0")
    hasher.update(hashed.kind)
    hasher.update("\0")
    hasher.update(hashed.sha256)
    hasher.update("\0")
  }

  return {
    headSha,
    treeSha,
    dirtyTreeDigest: hasher.digest("hex"),
    dirtyFiles,
    elapsedMs: performance.now() - t0,
  }
}

export function computeCoveredPathsSha256(
  repoRoot: string,
  paths: readonly string[],
): Record<string, string> {
  const out: Record<string, string> = {}
  const uniquePaths = [
    ...new Set(
      paths
        .filter((p) => typeof p === "string" && p.trim().length > 0)
        .map((p) => assertPathContainedInRepo(repoRoot, p, "covered_paths")),
    ),
  ].sort()
  for (const relPath of uniquePaths) {
    const abs = path.join(repoRoot, relPath)
    try {
      const st = lstatSync(abs)
      if (!st.isFile()) continue
      out[relPath] = new Bun.CryptoHasher("sha256").update(readFileSync(abs)).digest("hex")
    } catch {
      // intentional: non-existent or unreadable covered path is omitted cleanly
    }
  }
  return out
}
