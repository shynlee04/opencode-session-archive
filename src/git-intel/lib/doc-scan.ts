import { lstatSync, readFileSync } from "node:fs"
import path from "node:path"
import {
  mintDocId,
  normalizeRepoPath,
  type ModuleNodeRecord,
  type RepoDocFreshness,
  type RepoDocKind,
  type RepoDocRecord,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import { listTrackedRepoFiles } from "./module-scan.ts"

export interface ScanRepoDocsOptions {
  readonly repoRoot: string
  readonly projectId: string
  readonly modules?: readonly ModuleNodeRecord[]
  readonly trackedFiles?: readonly string[]
  readonly nowMs?: number
}

export function inferRepoDocKind(relPath: string, title = ""): RepoDocKind {
  const norm = normalizeRepoPath(relPath).toLowerCase()
  const base = path.posix.basename(norm)
  if (/^(?:agents|claude|glossary|structure|contributing|security)\.md$/.test(base)) return "constitution"
  if (/(?:^|\/)(?:adr|decisions)\//.test(norm) || /^adr[-_]/.test(base)) return "adr"
  if (/(?:architecture|blueprint|design|system)\.md$|architecture|blueprint/.test(norm)) return "architecture"
  if (/^\.github\/workflows\/|^\.gitlab-ci|^jenkinsfile$|\/ci\//.test(norm)) return "ci"
  if (/(?:^|\/)(?:tickets?|issues?)\//.test(norm)) return "ticket"
  if (/spec|prd|rfc/.test(norm)) return "spec"
  if (/plan|roadmap|state\.md$|project\.md$/.test(norm)) return "plan"
  if (/runbook|playbook|troubleshoot|ops/.test(norm)) return "runbook"
  if (/^readme/.test(base)) return "readme"
  if (/notes|scratch|handoff|session-/.test(norm) || /notes/i.test(title)) return "notes"
  return "unknown"
}

function isRepoDocFile(relPath: string): boolean {
  const norm = normalizeRepoPath(relPath)
  if (!norm || norm.startsWith("node_modules/") || norm.startsWith(".hivemind/")) return false
  if (/\.(?:md|mdx|rst|adoc)$/i.test(norm)) return true
  return /^\.github\/workflows\/[^/]+\.ya?ml$/i.test(norm)
}

function collectRecentFileCommitPositions(repoRoot: string): Map<string, { idx: number; sha: string }> {
  const fileToPos = new Map<string, { idx: number; sha: string }>()
  const proc = Bun.spawnSync(["git", "log", "-n", "200", "--pretty=format:COMMIT:%H", "--name-only"], {
    cwd: repoRoot, stdout: "pipe", stderr: "pipe",
  })
  if (proc.exitCode !== 0) return fileToPos
  let idx = -1
  let sha = ""
  for (const rawLine of proc.stdout.toString("utf8").split(/\r?\n/)) {
    if (rawLine.startsWith("COMMIT:")) {
      idx += 1
      sha = rawLine.slice(7).trim().toLowerCase()
    } else if (idx >= 0) {
      const rel = normalizeRepoPath(rawLine.trim())
      if (rel && !fileToPos.has(rel)) fileToPos.set(rel, { idx, sha })
    }
  }
  return fileToPos
}

export function scanRepoDocs(options: ScanRepoDocsOptions): RepoDocRecord[] {
  const { repoRoot, projectId } = options
  const tracked = options.trackedFiles ?? listTrackedRepoFiles(repoRoot)
  const modules = options.modules ?? []
  const now = options.nowMs ?? Date.now()
  const fileToPos = collectRecentFileCommitPositions(repoRoot)
  const sortedModuleRoots = modules
    .map((m) => m.root_path)
    .filter((r) => r !== ".")
    .sort((a, b) => b.length - a.length)
  const moduleRootById = new Map(modules.map((m) => [m.module_id, m.root_path]))
  let globalMinCodeIdx = Number.POSITIVE_INFINITY
  const minCodeIdxByRoot = new Map<string, number>()

  for (const [fPath, fPos] of fileToPos) {
    if (isRepoDocFile(fPath)) continue
    if (fPos.idx < globalMinCodeIdx) globalMinCodeIdx = fPos.idx
    for (const root of sortedModuleRoots) {
      if (fPath === root || fPath.startsWith(`${root}/`)) {
        const prev = minCodeIdxByRoot.get(root)
        if (prev === undefined || fPos.idx < prev) minCodeIdxByRoot.set(root, fPos.idx)
      }
    }
  }
  const hasRootDot = modules.some((m) => m.root_path === ".")
  if (hasRootDot && globalMinCodeIdx < Number.POSITIVE_INFINITY) {
    minCodeIdxByRoot.set(".", globalMinCodeIdx)
  }

  const docs: RepoDocRecord[] = []

  for (const relPath of tracked.filter(isRepoDocFile).sort()) {
    const abs = path.join(repoRoot, relPath)
    let raw = ""
    try {
      const st = lstatSync(abs)
      if (!st.isFile() || st.size > 524_288) continue
      raw = readFileSync(abs, "utf8")
    } catch {
      // intentional: skip unreadable or missing doc file
      continue
    }

    const headings: string[] = []
    let summary = ""
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed || trimmed === "---") continue
      const h = /^#{1,4}\s+(.+?)\s*#*$/.exec(trimmed)
      if (h) {
        if (headings.length < 20) headings.push(h[1]!.slice(0, 100))
        continue
      }
      if (!summary && !trimmed.startsWith("```") && !/^[a-z_]+:\s/.test(trimmed)) {
        summary = trimmed.slice(0, 180)
      }
    }

    const title = headings[0] ?? path.posix.basename(relPath)
    const kind = inferRepoDocKind(relPath, title)
    const linkedModules = modules
      .filter((m) => {
        if (m.root_path !== "." && (relPath.startsWith(`${m.root_path}/`) || raw.includes(m.root_path))) return true
        return m.name.length > 2 && raw.includes(m.name)
      })
      .map((m) => m.module_id)

    const docPos = fileToPos.get(relPath)
    let freshness: RepoDocFreshness = "current"
    if (/\b(?:deprecated|superseded|obsolete)\b/i.test(title)) {
      freshness = "stale"
    } else if (docPos) {
      let minCodeIdx = Number.POSITIVE_INFINITY
      if (linkedModules.length === 0) {
        minCodeIdx = globalMinCodeIdx
      } else {
        for (const modId of linkedModules) {
          const root = moduleRootById.get(modId)
          if (!root) continue
          const rootIdx = minCodeIdxByRoot.get(root)
          if (rootIdx !== undefined && rootIdx < minCodeIdx) minCodeIdx = rootIdx
        }
      }
      if (minCodeIdx < docPos.idx) {
        freshness = docPos.idx - minCodeIdx >= 15 ? "stale" : "code_drifted"
      }
    }

    docs.push({
      doc_id: mintDocId(sha256Hex(`${projectId}:${relPath}`).slice(0, 12)),
      project_id: projectId,
      rel_path: relPath,
      inferred_kind: kind,
      title,
      headings_json: JSON.stringify(headings),
      summary_1line: summary,
      content_sha256: sha256Hex(raw),
      last_commit_sha: docPos?.sha ?? null,
      linked_modules_json: JSON.stringify(linkedModules),
      freshness_state: freshness,
      updated_at: now,
    })
  }
  return docs
}
