import { lstatSync, readFileSync } from "node:fs"
import path from "node:path"
import {
  NotAGitRepoError,
  isExcludedNoisePath,
  mintModuleId,
  normalizeRepoPath,
  type ModuleNodeRecord,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import {
  DOCKERFILE_RE,
  MANIFEST_PRIORITY,
  TF_FILE_RE,
  WORKFLOW_YAML_RE,
  expandWorkspaceDirs,
  inferModuleKind,
  matchOwnerHint,
  parseCodeowners,
  parseManifestDetails,
} from "./module-manifests.ts"

export interface ScanModulesOptions {
  readonly repoRoot: string
  readonly projectId: string
  readonly headSha?: string | null
  readonly trackedFiles?: readonly string[]
  readonly nowMs?: number
}

export type ScannedModuleNode = ModuleNodeRecord & {
  readonly parent_module_id: string | null
  readonly contract_fingerprint: string | null
  readonly valid_from: number
  readonly valid_to: number | null
  readonly duration_ms: number
  readonly last_scan_duration_ms: number
  readonly updated_at: number
}

const TIER_B_ROOTS = new Set(["src", "packages", "services", "apps", "internal"])

const EXT_TO_LANG: Readonly<Record<string, string>> = {
  ".ts": "typescript",
  ".tsx": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".js": "javascript",
  ".jsx": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".rs": "rust",
  ".py": "python",
  ".go": "go",
  ".java": "java",
  ".kt": "kotlin",
  ".kts": "kotlin",
  ".sql": "sql",
  ".tf": "terraform",
  ".yml": "yaml",
  ".yaml": "yaml",
  ".rb": "ruby",
  ".swift": "swift",
  ".php": "php",
  ".ex": "elixir",
  ".exs": "elixir",
  ".c": "c",
  ".cpp": "cpp",
}

const SOURCE_LOC_EXTS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".rs",
  ".py",
  ".pyi",
  ".go",
  ".java",
  ".kt",
  ".kts",
  ".sql",
  ".tf",
  ".tfvars",
  ".rb",
  ".swift",
  ".php",
  ".ex",
  ".exs",
  ".c",
  ".h",
  ".cpp",
  ".hpp",
  ".cs",
  ".sh",
  ".bash",
  ".zsh",
  ".vue",
  ".svelte",
  ".css",
  ".scss",
  ".html",
])

export function listTrackedRepoFiles(repoRoot: string): string[] {
  const proc = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: repoRoot, stdout: "pipe", stderr: "pipe" })
  if (proc.exitCode !== 0) {
    throw new NotAGitRepoError(repoRoot, proc.stderr.toString("utf8").trim())
  }
  return proc.stdout
    .toString("utf8")
    .split("\0")
    .map((p) => normalizeRepoPath(p))
    .filter(Boolean)
}

export function resolveOwningModule<T extends Pick<ModuleNodeRecord, "module_id" | "root_path">>(
  relPath: string,
  modules: readonly T[],
): T | null {
  const norm = normalizeRepoPath(relPath)
  if (!norm) return null
  let best: T | null = null
  let bestLen = -1
  for (const mod of modules) {
    if (mod.root_path === ".") {
      if (bestLen < 0) {
        best = mod
        bestLen = 0
      }
      continue
    }
    if (norm === mod.root_path || norm.startsWith(`${mod.root_path}/`)) {
      if (mod.root_path.length > bestLen) {
        best = mod
        bestLen = mod.root_path.length
      }
    }
  }
  return best
}

export function scanModuleNodes(options: ScanModulesOptions): ScannedModuleNode[] {
  const t0 = performance.now()
  const { repoRoot, projectId } = options
  const now = options.nowMs ?? Date.now()
  const rawTracked = options.trackedFiles ?? listTrackedRepoFiles(repoRoot)
  const tracked = rawTracked.filter((rel) => !isExcludedNoisePath(rel))
  const ownerRules = parseCodeowners(repoRoot)
  const manifestByDir = new Map<string, string>()
  const trackedDirs = new Set<string>()

  for (const rel of tracked) {
    const dir = path.posix.dirname(rel)
    const parts = dir === "." ? [] : dir.split("/")
    for (let i = 1; i <= parts.length; i += 1) trackedDirs.add(parts.slice(0, i).join("/"))
    const base = path.posix.basename(rel)
    const isManifest = MANIFEST_PRIORITY[base] !== undefined || DOCKERFILE_RE.test(base)
    const isInfraTrigger = WORKFLOW_YAML_RE.test(rel) || TF_FILE_RE.test(base)
    if (!isManifest && !isInfraTrigger) continue

    const existing = manifestByDir.get(dir)
    if (!existing) {
      manifestByDir.set(dir, rel)
    } else {
      const prevPri = MANIFEST_PRIORITY[path.posix.basename(existing)] ?? 10
      const nextPri = MANIFEST_PRIORITY[base] ?? (isInfraTrigger ? 6 : 10)
      if (nextPri < prevPri) manifestByDir.set(dir, rel)
    }
  }
  if (manifestByDir.size === 0) manifestByDir.set(".", "")

  for (const [rootPath, manifestPath] of [...manifestByDir.entries()]) {
    if (!manifestPath) continue
    const base = path.posix.basename(manifestPath)
    if (base !== "package.json" && base !== "Cargo.toml") continue
    try {
      const raw = readFileSync(path.join(repoRoot, manifestPath), "utf8")
      const details = parseManifestDetails(base, raw, rootPath)
      if (details.workspaceGlobs.length > 0) expandWorkspaceDirs(rootPath, details.workspaceGlobs, trackedDirs, manifestByDir)
    } catch {
      // intentional: unreadable workspace manifest falls back to static discovery
    }
  }

  for (const rel of tracked) {
    const parts = rel.split("/")
    if (parts.length >= 3 && TIER_B_ROOTS.has(parts[0]!)) {
      const pkgDir = `${parts[0]}/${parts[1]}`
      if (!manifestByDir.has(pkgDir)) manifestByDir.set(pkgDir, "")
    }
  }

  const sortedRoots = [...manifestByDir.keys()].sort((a, b) => (a === "." ? 1 : b === "." ? -1 : b.length - a.length))
  const filesByModule = new Map<string, string[]>()
  for (const rel of tracked) {
    const ownerDir = sortedRoots.find((r) => r === "." || rel === r || rel.startsWith(`${r}/`)) ?? "."
    const list = filesByModule.get(ownerDir) ?? []
    list.push(rel)
    filesByModule.set(ownerDir, list)
  }

  const orderedDirs = [...manifestByDir.keys()].sort((a, b) => {
    const depthA = a === "." ? 0 : a.split("/").length
    const depthB = b === "." ? 0 : b.split("/").length
    return depthA - depthB || a.localeCompare(b)
  })
  const moduleIdByRoot = new Map<string, string>()
  for (const rootPath of orderedDirs) {
    moduleIdByRoot.set(rootPath, mintModuleId(sha256Hex(`${projectId}:${rootPath}`).slice(0, 12)))
  }

  const scanDurationMs = Math.max(0, Math.round(performance.now() - t0))
  const modules: ScannedModuleNode[] = []

  for (const rootPath of orderedDirs) {
    const manifestPath = manifestByDir.get(rootPath) ?? ""
    const manifestName = manifestPath ? (WORKFLOW_YAML_RE.test(manifestPath) ? manifestPath : path.posix.basename(manifestPath)) : ""
    let rawManifest = ""
    if (manifestPath) {
      try {
        rawManifest = readFileSync(path.join(repoRoot, manifestPath), "utf8")
      } catch {
        // intentional: unreadable manifest falls back to empty metadata
      }
    }
    const fallbackName = rootPath === "." ? path.basename(repoRoot) : path.posix.basename(rootPath)
    const parsed = parseManifestDetails(manifestName, rawManifest, fallbackName)
    const dirFiles = filesByModule.get(rootPath) ?? []

    const langCounts = new Map<string, number>()
    let sourceBytes = 0
    for (const rel of dirFiles) {
      const ext = path.posix.extname(rel).toLowerCase()
      const lang = EXT_TO_LANG[ext]
      if (lang) langCounts.set(lang, (langCounts.get(lang) ?? 0) + 1)
      if (!SOURCE_LOC_EXTS.has(ext)) continue
      try {
        const st = lstatSync(path.join(repoRoot, rel))
        if (st.isFile()) sourceBytes += st.size
      } catch {
        // intentional: skip missing tracked file during LOC estimation
      }
    }
    let languagePrimary = parsed.langHint
    let maxLangCount = 0
    for (const [lang, cnt] of langCounts) {
      if (cnt > maxLangCount) {
        maxLangCount = cnt
        languagePrimary = lang
      }
    }

    let parentModuleId: string | null = null
    if (rootPath !== ".") {
      const parts = rootPath.split("/")
      for (let len = parts.length - 1; len >= 1; len -= 1) {
        const candidate = parts.slice(0, len).join("/")
        if (moduleIdByRoot.has(candidate)) {
          parentModuleId = moduleIdByRoot.get(candidate)!
          break
        }
      }
      if (!parentModuleId && moduleIdByRoot.has(".")) parentModuleId = moduleIdByRoot.get(".")!
    }

    const contractFingerprint = sha256Hex(
      `${rootPath}\0${manifestPath}\0${parsed.entrypoints.join(",")}\0${parsed.testCommands.join(",")}`,
    ).slice(0, 16)

    modules.push({
      module_id: moduleIdByRoot.get(rootPath)!,
      project_id: projectId,
      parent_module_id: parentModuleId,
      root_path: rootPath,
      name: parsed.name,
      kind: inferModuleKind(rootPath, manifestName, rawManifest),
      language_primary: languagePrimary,
      manifest_path: manifestPath || null,
      entrypoints_json: JSON.stringify(parsed.entrypoints),
      test_commands_json: JSON.stringify(parsed.testCommands),
      owner_hint: matchOwnerHint(rootPath, ownerRules),
      loc_approx: sourceBytes > 0 ? Math.max(1, Math.round(sourceBytes / 38)) : 0,
      source: "deterministic",
      contract_fingerprint: contractFingerprint,
      updated_commit_sha: options.headSha ?? null,
      valid_from: now,
      valid_to: null,
      duration_ms: 0,
      last_scan_duration_ms: scanDurationMs,
      updated_at: now,
    })
  }
  return modules
}
