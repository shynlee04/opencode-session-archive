import { normalizeRepoPath, type ChangeSector, type ModuleNodeRecord } from "../../core/index.ts"

const GENERATED_RE =
  /(?:^|\/)(?:dist|build|out|\.next|coverage)\/|(?:\.min\.(?:js|css)|\.generated\.[^/]+|\.pb\.go|_pb2\.py|\.d\.ts)$|(?:^|\/)(?:package-lock\.json|bun\.lockb?|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|go\.sum)$/i
const TEST_RE = /(?:^|\/)(?:__tests__|tests?)\/|\.(?:test|spec)\.[^/]+$|(?:_test\.(?:go|py|rs)|^test_[^/]+\.py|_spec\.rb)$/i
const INFRA_RE =
  /^(?:\.github|\.gitlab-ci|\.buildkite|deploy|k8s|helm|terraform)\/|(?:^|\/)(?:Dockerfile[^/]*|docker-compose[^/]*|\.dockerignore|Jenkinsfile|Makefile|CMakeLists\.txt|BUILD\.bazel|WORKSPACE[^/]*)$|^(?:scripts|bin)\//i
const DOCS_RE = /\.(?:md|mdx|rst|adoc)$/i
const CONFIG_RE =
  /\.(?:json|jsonc|ya?ml|toml|ini|conf|cfg)$|(?:^|\/)(?:\.env[^/]*|\.eslintrc[^/]*|\.prettierrc[^/]*|\.gitignore|\.gitattributes|CODEOWNERS|tsconfig[^/]*\.json|pyproject\.toml|Cargo\.toml|go\.mod|package\.json)$/i

export function classifyChangeSector(relPath: string): ChangeSector {
  const norm = normalizeRepoPath(relPath)
  if (!norm) return "config"
  if (GENERATED_RE.test(norm)) return "generated"
  if (TEST_RE.test(norm)) return "test"
  if (INFRA_RE.test(norm)) return "infra"
  if (DOCS_RE.test(norm) || norm.startsWith("docs/") || norm.startsWith(".planning/")) return "docs"
  if (CONFIG_RE.test(norm)) return "config"
  return "code"
}

export function resolvePrimarySector(sectors: readonly ChangeSector[]): ChangeSector {
  if (sectors.length === 0) return "code"
  const priority: readonly ChangeSector[] = ["code", "test", "infra", "config", "docs", "generated"]
  const counts = new Set(sectors)
  return priority.find((s) => counts.has(s)) ?? sectors[0]!
}

export interface CommitModuleResolver {
  readonly resolveFileModuleId: (relPath: string) => string | null
  readonly resolvePrimaryBatchModuleId: (fileModuleIds: readonly (string | null)[]) => string | null
}

export function createCommitModuleResolver(modules: readonly ModuleNodeRecord[]): CommitModuleResolver {
  if (modules.length === 0) {
    return {
      resolveFileModuleId: () => null,
      resolvePrimaryBatchModuleId: () => null,
    }
  }

  // Sort specific non-root modules longest-prefix first; place root "." strictly last.
  const ordered = [...modules].sort((a, b) => {
    const rootA = a.root_path.replace(/\/+$/, "")
    const rootB = b.root_path.replace(/\/+$/, "")
    if (rootA === "." && rootB !== ".") return 1
    if (rootB === "." && rootA !== ".") return -1
    return rootB.length - rootA.length || rootA.localeCompare(rootB)
  })

  const rootById = new Map<string, string>()
  for (const mod of ordered) {
    rootById.set(mod.module_id, mod.root_path.replace(/\/+$/, ""))
  }

  const resolveFileModuleId = (relPath: string): string | null => {
    const norm = normalizeRepoPath(relPath)
    if (!norm) return null
    for (const mod of ordered) {
      const root = rootById.get(mod.module_id) ?? "."
      if (root === "." || norm === root || norm.startsWith(`${root}/`)) {
        return mod.module_id
      }
    }
    return null
  }

  const resolvePrimaryBatchModuleId = (fileModuleIds: readonly (string | null)[]): string | null => {
    const counts = new Map<string, number>()
    const firstOrder = new Map<string, number>()
    for (let i = 0; i < fileModuleIds.length; i += 1) {
      const id = fileModuleIds[i]
      if (!id) continue
      counts.set(id, (counts.get(id) ?? 0) + 1)
      if (!firstOrder.has(id)) firstOrder.set(id, i)
    }
    if (counts.size === 0) return null

    // Prefer specific non-root modules over "." when a commit spans both root manifests and a concrete package
    let winner: string | null = null
    let winnerScore = -1
    let winnerNonRoot = false
    let winnerOrder = Infinity
    for (const [id, count] of counts) {
      const isNonRoot = (rootById.get(id) ?? ".") !== "."
      const order = firstOrder.get(id) ?? Infinity
      const better =
        (isNonRoot && !winnerNonRoot) ||
        (isNonRoot === winnerNonRoot &&
          (count > winnerScore || (count === winnerScore && order < winnerOrder)))
      if (better) {
        winner = id
        winnerScore = count
        winnerNonRoot = isNonRoot
        winnerOrder = order
      }
    }
    return winner
  }

  return { resolveFileModuleId, resolvePrimaryBatchModuleId }
}
