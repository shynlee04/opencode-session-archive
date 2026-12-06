import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import type { ModuleKind } from "../../core/index.ts"

export const MANIFEST_PRIORITY: Readonly<Record<string, number>> = {
  "package.json": 1,
  "Cargo.toml": 1,
  "go.mod": 1,
  "pyproject.toml": 1,
  "setup.py": 2,
  "pom.xml": 1,
  "build.gradle": 1,
  "build.gradle.kts": 1,
  Gemfile: 2,
  "Package.swift": 2,
  "composer.json": 2,
  "mix.exs": 2,
  "BUILD.bazel": 3,
  "CMakeLists.txt": 3,
  Makefile: 4,
  Dockerfile: 5,
}

export const WORKFLOW_YAML_RE = /^\.github\/workflows\/[^/]+\.ya?ml$/i
export const DOCKERFILE_RE = /(?:^|\/)Dockerfile(?:\.[^/]+)?$/i
export const TF_FILE_RE = /\.tf$/i

export function parseCodeowners(repoRoot: string): Array<{ pattern: string; owner: string }> {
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

export function matchOwnerHint(rootPath: string, rules: ReadonlyArray<{ pattern: string; owner: string }>): string | null {
  const norm = rootPath === "." ? "" : rootPath.replace(/\/+$/, "")
  for (let i = rules.length - 1; i >= 0; i -= 1) {
    const rule = rules[i]!
    const pat = rule.pattern.replace(/\*+$/, "").replace(/\/+$/, "")
    if (!pat && norm === "") return rule.owner
    if (pat && (norm === pat || norm.startsWith(`${pat}/`) || pat.startsWith(`${norm}/`))) return rule.owner
  }
  return null
}

export function inferModuleKind(rootPath: string, manifestName: string, rawManifest: string): ModuleKind {
  if (manifestName === "package.json" && /"workspaces"\s*:/.test(rawManifest)) return "workspace"
  if (manifestName === "Cargo.toml" && /\[workspace\]/.test(rawManifest)) return "workspace"
  if (/^(?:apps?)(?:\/|$)/.test(rootPath)) return "app"
  if (/^(?:services?)(?:\/|$)/.test(rootPath)) return "service"
  if (/^(?:shared|common|libs?)(?:\/|$)/.test(rootPath)) return "shared"
  if (
    /^(?:infra|deploy|k8s|terraform|\.github\/workflows)(?:\/|$)/.test(rootPath) ||
    /(?:^|\/)terraform(?:\/|$)/.test(rootPath) ||
    DOCKERFILE_RE.test(manifestName) ||
    TF_FILE_RE.test(manifestName) ||
    WORKFLOW_YAML_RE.test(manifestName)
  ) {
    return "infra"
  }
  if (/^(?:src\/[^/]+|internal\/[^/]+|domains?\/)/.test(rootPath)) return "domain"
  return "package"
}

export function parseManifestDetails(
  manifestName: string,
  raw: string,
  fallbackName: string,
): { name: string; testCommands: string[]; entrypoints: string[]; langHint: string; workspaceGlobs: string[] } {
  if (manifestName === "package.json") {
    try {
      const pkg = JSON.parse(raw) as {
        name?: string
        main?: string
        bin?: unknown
        scripts?: Record<string, string>
        workspaces?: string[] | { packages?: string[] }
      }
      const testCommands = pkg.scripts?.test ? [pkg.scripts.test] : []
      const entrypoints: string[] = []
      if (typeof pkg.main === "string") entrypoints.push(pkg.main)
      if (typeof pkg.bin === "string") entrypoints.push(pkg.bin)
      else if (pkg.bin && typeof pkg.bin === "object") {
        for (const v of Object.values(pkg.bin as Record<string, unknown>)) if (typeof v === "string") entrypoints.push(v)
      }
      const workspaceGlobs = Array.isArray(pkg.workspaces)
        ? pkg.workspaces.filter((w): w is string => typeof w === "string")
        : Array.isArray(pkg.workspaces?.packages)
          ? pkg.workspaces.packages.filter((w): w is string => typeof w === "string")
          : []
      return { name: pkg.name?.trim() || fallbackName, testCommands, entrypoints, langHint: "typescript", workspaceGlobs }
    } catch {
      // intentional: malformed package.json falls back to directory name
      return { name: fallbackName, testCommands: [], entrypoints: [], langHint: "javascript", workspaceGlobs: [] }
    }
  }
  if (manifestName === "Cargo.toml") {
    const nameMatch = /^\s*name\s*=\s*"([^"]+)"/m.exec(raw)
    const membersMatch = /members\s*=\s*\[([^\]]*)\]/s.exec(raw)
    const workspaceGlobs = membersMatch
      ? [...membersMatch[1]!.matchAll(/["']([^"']+)["']/g)].map((m) => m[1]!)
      : []
    return { name: nameMatch?.[1] ?? fallbackName, testCommands: ["cargo test"], entrypoints: [], langHint: "rust", workspaceGlobs }
  }
  if (manifestName === "pyproject.toml" || manifestName === "setup.py") {
    const nameMatch = /^\s*name\s*=\s*["']([^"']+)["']/m.exec(raw)
    const testCommands = /pytest/i.test(raw) ? ["pytest"] : ["python -m unittest"]
    return { name: nameMatch?.[1] ?? fallbackName, testCommands, entrypoints: [], langHint: "python", workspaceGlobs: [] }
  }
  if (manifestName === "go.mod") {
    const modMatch = /^module\s+(\S+)/m.exec(raw)
    return { name: modMatch?.[1]?.split("/").pop() ?? fallbackName, testCommands: ["go test ./..."], entrypoints: [], langHint: "go", workspaceGlobs: [] }
  }
  if (manifestName === "pom.xml") {
    const artMatch = /<artifactId>([^<]+)<\/artifactId>/.exec(raw)
    return { name: artMatch?.[1]?.trim() || fallbackName, testCommands: ["mvn test"], entrypoints: [], langHint: "java", workspaceGlobs: [] }
  }
  if (manifestName === "build.gradle" || manifestName === "build.gradle.kts") {
    return { name: fallbackName, testCommands: ["./gradlew test"], entrypoints: [], langHint: "kotlin", workspaceGlobs: [] }
  }
  if (manifestName === "Makefile") {
    return { name: fallbackName, testCommands: /^test\s*:/m.test(raw) ? ["make test"] : [], entrypoints: [], langHint: "polyglot", workspaceGlobs: [] }
  }
  if (manifestName === "BUILD.bazel") {
    return { name: fallbackName, testCommands: ["bazel test //..."], entrypoints: [], langHint: "polyglot", workspaceGlobs: [] }
  }
  if (DOCKERFILE_RE.test(manifestName)) return { name: fallbackName, testCommands: [], entrypoints: [], langHint: "docker", workspaceGlobs: [] }
  if (TF_FILE_RE.test(manifestName)) return { name: fallbackName, testCommands: ["terraform validate"], entrypoints: [], langHint: "terraform", workspaceGlobs: [] }
  if (WORKFLOW_YAML_RE.test(manifestName)) return { name: fallbackName, testCommands: [], entrypoints: [], langHint: "yaml", workspaceGlobs: [] }
  return { name: fallbackName, testCommands: [], entrypoints: [], langHint: "unknown", workspaceGlobs: [] }
}

function workspaceGlobToRegex(glob: string): RegExp {
  const clean = glob.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "")
  const escaped = clean
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, ".*")
    .replace(/\*/g, "[^/]+")
  return new RegExp(`^${escaped}$`)
}

export function expandWorkspaceDirs(
  parentRoot: string,
  globs: readonly string[],
  trackedDirs: ReadonlySet<string>,
  manifestByDir: Map<string, string>,
): void {
  for (const rawGlob of globs) {
    const joinedGlob = parentRoot === "." ? rawGlob : `${parentRoot}/${rawGlob}`
    const re = workspaceGlobToRegex(joinedGlob)
    for (const dir of trackedDirs) {
      if (dir !== "." && re.test(dir) && !manifestByDir.has(dir)) {
        manifestByDir.set(dir, "")
      }
    }
  }
}
