import { closeSync, lstatSync, openSync, readSync, realpathSync } from "node:fs"
import path from "node:path"

export function isStrictlyContainedPath(realRoot: string, realTarget: string): boolean {
  const rel = path.relative(realRoot, realTarget)
  return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel)
}

export function tryRealpath(targetPath: string): string | null {
  try {
    return realpathSync(targetPath)
  } catch {
    // intentional: non-existent or inaccessible path has no canonical realpath
    return null
  }
}

export function isRealRegularFile(filePath: string): boolean {
  try {
    const st = lstatSync(filePath)
    return st.isFile() && !st.isSymbolicLink()
  } catch {
    // intentional: missing or unreadable path is not a regular file
    return false
  }
}

export function isRealFileInsideRoot(rootPath: string, filePath: string): boolean {
  const resolvedRoot = path.resolve(rootPath)
  const resolvedFile = path.resolve(filePath)
  if (!isStrictlyContainedPath(resolvedRoot, resolvedFile)) return false
  if (!isRealRegularFile(resolvedFile)) return false
  const realRoot = tryRealpath(resolvedRoot)
  const realFile = tryRealpath(resolvedFile)
  return Boolean(realRoot && realFile && isStrictlyContainedPath(realRoot, realFile))
}

export function isRealDirInsideRoot(rootPath: string, dirPath: string): boolean {
  const resolvedRoot = path.resolve(rootPath)
  const resolvedDir = path.resolve(dirPath)
  if (!isStrictlyContainedPath(resolvedRoot, resolvedDir)) return false
  try {
    const st = lstatSync(resolvedDir)
    if (!st.isDirectory() || st.isSymbolicLink()) return false
  } catch {
    // intentional: missing or unreadable directory cannot be traversed
    return false
  }
  const realRoot = tryRealpath(resolvedRoot)
  const realDir = tryRealpath(resolvedDir)
  return Boolean(realRoot && realDir && isStrictlyContainedPath(realRoot, realDir))
}

export function readSafeContainedTextFile(
  candidatePaths: readonly string[],
  allowedRoots: readonly string[],
  maxBytes: number,
): string {
  const cap = Math.max(1, Math.trunc(maxBytes))
  const realRoots: string[] = []
  for (const root of allowedRoots) {
    const resolved = tryRealpath(path.resolve(root))
    if (resolved) realRoots.push(resolved)
  }
  if (realRoots.length === 0) return ""

  for (const candidate of candidatePaths) {
    const absPath = path.resolve(candidate)
    let fileSize = 0
    try {
      const st = lstatSync(absPath)
      if (!st.isFile() || st.isSymbolicLink() || st.size <= 0) continue
      fileSize = st.size
    } catch {
      // intentional: missing or unreadable candidate file skipped
      continue
    }
    const realTarget = tryRealpath(absPath)
    if (!realTarget || !realRoots.some((root) => isStrictlyContainedPath(root, realTarget))) {
      continue
    }

    let fd: number | null = null
    try {
      const toRead = Math.min(fileSize, cap)
      const buf = Buffer.allocUnsafe(toRead)
      fd = openSync(realTarget, "r")
      const bytesRead = readSync(fd, buf, 0, toRead, 0)
      const slice = buf.subarray(0, bytesRead)
      if (bytesRead <= 0 || slice.includes(0)) continue
      const text = slice.toString("utf8")
      if (text.trim()) return text
    } catch {
      // intentional: unreadable text file skipped cleanly
    } finally {
      if (fd !== null) {
        try {
          closeSync(fd)
        } catch {
          // intentional: best-effort fd close
        }
      }
    }
  }
  return ""
}
