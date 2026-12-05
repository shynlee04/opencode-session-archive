import { existsSync, lstatSync, readFileSync } from "node:fs"
import path from "node:path"
import {
  NotAGitRepoError,
  mintModuleId,
  normalizeRepoPath,
  type ModuleKind,
  type ModuleNodeRecord,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"

export interface ScanModulesOptions {
  readonly repoRoot: string
  readonly projectId: string
  readonly headSha?: string | null
  readonly trackedFiles?: readonly string[]
}

const MANIFEST_NAMES = new Set([
  "package.json",
  "Cargo.toml",
  "pyproject.toml",
  "setup.py",
  "go.mod",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "Gemfile",
  "Package.swift",
  "composer.json",
  "mix.exs",
  "Makefile",
  "CMakeLists.txt",
  "BUILD.bazel",
])

const EXT_TO_LANG: Readonly<Record<string, string>> = {
  ".ts": "typescript",
  ".tsx": "typescript",
  ".js": "javascript",
  ".jsx": "javascript",
  ".rs": "rust",
  ".py": "python",
  ".go": "go",
  ".java": "java",
  ".kt": "kotlin",
  ".rb": "ruby",
  ".swift": "swift",
  ".php": "php",
  ".ex": "elixir",
  ".exs": "elixir",
  ".c": "c",
  ".cpp": "cpp",
}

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

function parseCodeowners(repoRoot: string): Array<{ pattern: string; owner: string }> {
  const rules: Array<{ pattern: string; owner: string }> = []
  for (const rel of [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"]) {
    const abs = path.join(repoRoot, rel)
    if (!existsSync(abs)) continue
    try {
      for (const rawLine of readFileSync(abs, "utf8").split(/\r?\n/)) {
        const line = rawLine.trim()
        if (!line || line.startsWith("#")) continue
        const parts = line.split(/\s+/)
        if (parts.length >= 2) {
          rules.push({ pattern: parts[0]!.replace(/^\/+/, "").replace(/\/+$/, ""), owner: parts.slice(1).join(" ") })
        }
      }
      break
    } catch {
      // intentional: unreadable CODEOWNERS falls back to empty owner hints
    }
  }
  return rules
}

function matchOwnerHint(rootPath: string, rules: ReadonlyArray<{ pattern: string; owner: string }>): string | null {
  const norm = rootPath === "." ? "" : rootPath.replace(/\/+$/, "")
  for (let i = rules.length - 1; i >= 0; i -= 1) {
    const rule = rules[i]!
    const pat = rule.pattern.replace(/\*+$/, "").replace(/\/+$/, "")
    if (!pat && norm === "") return rule.owner
    if (pat && (norm === pat || norm.startsWith(`${pat}/`) || pat.startsWith(`${norm}/`))) return rule.owner
  }
  return null
}

function inferModuleKind(rootPath: string, manifestName: string, rawManifest: string): ModuleKind {
  if (manifestName === "package.json" && /"workspaces"\s*:/.test(rawManifest)) return "workspace"
  if (manifestName === "Cargo.toml" && /\[workspace\]/.test(rawManifest)) return "workspace"
  if (/^(?:apps?)\//.test(rootPath)) return "app"
  if (/^(?:services?)\//.test(rootPath)) return "service"
  if (/^(?:shared|common|libs?)\//.test(rootPath)) return "shared"
  if (/^(?:infra|deploy|k8s|terraform)\//.test(rootPath)) return "infra"
  if (/^(?:src\/[^/]+|domains?\/)/.test(rootPath)) return "domain"
  return "package"
}

function parseManifestDetails(
  manifestName: string,
  raw: string,
  fallbackName: string,
): { name: string; testCommands: string[]; entrypoints: string[]; langHint: string } {
  if (manifestName === "package.json") {
    try {
      const pkg = JSON.parse(raw) as { name?: string; main?: string; bin?: unknown; scripts?: Record<string, string> }
      const testCommands = pkg.scripts?.test ? [pkg.scripts.test] : []
      const entrypoints: string[] = []
      if (typeof pkg.main === "string") entrypoints.push(pkg.main)
      if (typeof pkg.bin === "string") entrypoints.push(pkg.bin)
      else if (pkg.bin && typeof pkg.bin === "object") {
        for (const v of Object.values(pkg.bin as Record<string, unknown>)) if (typeof v === "string") entrypoints.push(v)
      }
      return { name: pkg.name?.trim() || fallbackName, testCommands, entrypoints, langHint: "typescript" }
    } catch {
      // intentional: malformed package.json falls back to directory name
      return { name: fallbackName, testCommands: [], entrypoints: [], langHint: "javascript" }
    }
  }
  if (manifestName === "Cargo.toml") {
    const nameMatch = /^\s*name\s*=\s*"([^"]+)"/m.exec(raw)
    return { name: nameMatch?.[1] ?? fallbackName, testCommands: ["cargo test"], entrypoints: [], langHint: "rust" }
  }
  if (manifestName === "pyproject.toml" || manifestName === "setup.py") {
    const nameMatch = /^\s*name\s*=\s*["']([^"']+)["']/m.exec(raw)
    const testCommands = /pytest/i.test(raw) ? ["pytest"] : ["python -m unittest"]
    return { name: nameMatch?.[1] ?? fallbackName, testCommands, entrypoints: [], langHint: "python" }
  }
  if (manifestName === "go.mod") {
    const modMatch = /^module\s+(\S+)/m.exec(raw)
    return { name: modMatch?.[1]?.split("/").pop() ?? fallbackName, testCommands: ["go test ./..."], entrypoints: [], langHint: "go" }
  }
  if (manifestName === "Makefile") {
    return { name: fallbackName, testCommands: /^test\s*:/m.test(raw) ? ["make test"] : [], entrypoints: [], langHint: "polyglot" }
  }
  if (manifestName === "BUILD.bazel") {
    return { name: fallbackName, testCommands: ["bazel test //..."], entrypoints: [], langHint: "polyglot" }
  }
  return { name: fallbackName, testCommands: [], entrypoints: [], langHint: "unknown" }
}

export function scanModuleNodes(options: ScanModulesOptions): ModuleNodeRecord[] {
  const { repoRoot, projectId } = options
  const tracked = options.trackedFiles ?? listTrackedRepoFiles(repoRoot)
  const ownerRules = parseCodeowners(repoRoot)
  const manifestByDir = new Map<string, string>()

  for (const rel of tracked) {
    const base = path.posix.basename(rel)
    if (!MANIFEST_NAMES.has(base)) continue
    const dir = path.posix.dirname(rel)
    if (!manifestByDir.has(dir)) manifestByDir.set(dir, rel)
  }
  if (manifestByDir.size === 0) manifestByDir.set(".", "")

  const filesByModule = new Map<string, string[]>()
  const sortedRoots = [...manifestByDir.keys()].sort((a, b) => (a === "." ? 1 : b === "." ? -1 : b.length - a.length))
  for (const rel of tracked) {
    const ownerDir = sortedRoots.find((r) => r === "." || rel === r || rel.startsWith(`${r}/`)) ?? "."
    const list = filesByModule.get(ownerDir) ?? []
    list.push(rel)
    filesByModule.set(ownerDir, list)
  }

  const modules: ModuleNodeRecord[] = []
  for (const [rootPath, manifestPath] of [...manifestByDir.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const manifestName = manifestPath ? path.posix.basename(manifestPath) : ""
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
    let totalBytes = 0
    for (const rel of dirFiles) {
      const lang = EXT_TO_LANG[path.posix.extname(rel).toLowerCase()]
      if (lang) langCounts.set(lang, (langCounts.get(lang) ?? 0) + 1)
      try {
        const st = lstatSync(path.join(repoRoot, rel))
        if (st.isFile()) totalBytes += st.size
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

    modules.push({
      module_id: mintModuleId(sha256Hex(`${projectId}:${rootPath}`).slice(0, 12)),
      project_id: projectId,
      root_path: rootPath,
      name: parsed.name,
      kind: inferModuleKind(rootPath, manifestName, rawManifest),
      language_primary: languagePrimary,
      manifest_path: manifestPath || null,
      entrypoints_json: JSON.stringify(parsed.entrypoints),
      test_commands_json: JSON.stringify(parsed.testCommands),
      owner_hint: matchOwnerHint(rootPath, ownerRules),
      loc_approx: totalBytes > 0 ? Math.max(1, Math.round(totalBytes / 38)) : 0,
      source: "deterministic",
      updated_commit_sha: options.headSha ?? null,
    })
  }
  return modules
}
