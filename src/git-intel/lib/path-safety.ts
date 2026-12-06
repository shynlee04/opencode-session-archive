import { lstatSync, readlinkSync, realpathSync } from "node:fs"
import path from "node:path"
import { ValidationError, normalizeRepoPath } from "../../core/index.ts"

const MAX_SYMLINK_HOPS = 16

function isContained(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(`${root}${path.sep}`)
}

function stripRootPrefix(cleaned: string, root: string): string | null {
  const normRoot = root.replace(/\\/g, "/").replace(/\/+$/, "")
  if (!normRoot) return null
  if (cleaned === normRoot) return "."
  return cleaned.startsWith(`${normRoot}/`) ? cleaned.slice(normRoot.length + 1) : null
}

function resolveRepoRealRoot(repoRoot: string): string {
  try {
    return realpathSync(repoRoot)
  } catch {
    // intentional: fall back to logical resolved path if repoRoot is not yet materialized
    return path.resolve(repoRoot)
  }
}

export function assertPathContainedInRepo(repoRoot: string, rawPath: string, field = "path"): string {
  if (typeof rawPath !== "string" || rawPath.includes("\0")) {
    throw new ValidationError("Invalid path containing NUL byte", field)
  }
  let cleaned = rawPath.trim()
  if (!cleaned) throw new ValidationError("Empty repository path", field)
  if (cleaned.startsWith("file://")) {
    try {
      cleaned = decodeURIComponent(new URL(cleaned).pathname)
    } catch {
      throw new ValidationError(`Malformed file URI path "${rawPath}"`, field)
    }
    if (cleaned.includes("\0")) throw new ValidationError("Invalid path containing NUL byte", field)
  }

  const repoRealRoot = resolveRepoRealRoot(repoRoot)
  const repoResolvedRoot = path.resolve(repoRoot)
  const slashCleaned = cleaned.replace(/\\/g, "/")
  let norm: string
  if (path.isAbsolute(cleaned) || /^[A-Za-z]:\//.test(slashCleaned)) {
    const stripped = stripRootPrefix(slashCleaned, repoRealRoot) ?? stripRootPrefix(slashCleaned, repoResolvedRoot)
    if (stripped === null) throw new ValidationError(`Path "${rawPath}" escapes repository root`, field)
    norm = stripped === "." ? "." : normalizeRepoPath(stripped)
  } else {
    norm = normalizeRepoPath(slashCleaned, repoRealRoot)
  }
  if (!norm) throw new ValidationError(`Invalid repository path "${rawPath}"`, field)
  if (norm === ".") return "."

  const rawSegments = norm.split("/")
  if (rawSegments.includes("..")) throw new ValidationError(`Escaping repository path "${rawPath}"`, field)
  const segments = rawSegments.filter((seg) => seg.length > 0 && seg !== ".")
  if (segments.length === 0) return "."

  let currentDir = repoRealRoot
  let remaining = [...segments]
  let hops = 0
  while (remaining.length > 0) {
    const seg = remaining.shift()!
    if (!seg || seg === ".") continue
    if (seg === "..") {
      currentDir = path.dirname(currentDir)
      if (!isContained(repoRealRoot, currentDir)) {
        throw new ValidationError(`Path "${rawPath}" escapes repository root via symlink`, field)
      }
      continue
    }
    const nextPath = path.resolve(currentDir, seg)
    if (!isContained(repoRealRoot, nextPath)) throw new ValidationError(`Path "${rawPath}" escapes repository root`, field)

    let st: ReturnType<typeof lstatSync>
    try {
      st = lstatSync(nextPath)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code === "ENOENT" || code === "ENOTDIR") {
        let lexical = nextPath
        for (const tail of remaining) {
          lexical = path.resolve(lexical, tail)
          if (!isContained(repoRealRoot, lexical)) {
            throw new ValidationError(`Path "${rawPath}" escapes repository root via symlink`, field)
          }
        }
        break
      }
      throw new ValidationError(`Unresolvable path "${rawPath}"`, field)
    }

    if (st.isSymbolicLink()) {
      hops += 1
      if (hops > MAX_SYMLINK_HOPS) throw new ValidationError(`Symlink loop in path "${rawPath}"`, field)
      let linkTarget: string
      try {
        linkTarget = readlinkSync(nextPath)
      } catch {
        throw new ValidationError(`Unreadable symlink in path "${rawPath}"`, field)
      }
      const resolvedTarget = path.isAbsolute(linkTarget) ? path.resolve(linkTarget) : path.resolve(currentDir, linkTarget)
      if (!isContained(repoRealRoot, resolvedTarget)) {
        throw new ValidationError(`Path "${rawPath}" escapes repository root via symlink`, field)
      }
      const relFromRoot = path.relative(repoRealRoot, resolvedTarget)
      currentDir = repoRealRoot
      remaining = [...(relFromRoot ? relFromRoot.split(path.sep).filter(Boolean) : []), ...remaining]
      continue
    }
    currentDir = nextPath
  }
  return segments.join("/")
}
