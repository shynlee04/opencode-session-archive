import path from "node:path"
import { ValidationError } from "../../core/index.ts"

export interface RepoResolutionOptions {
  readonly clientRepoHeader?: string | null
  readonly disallowImplicitCwd?: boolean
}

export function isRelativeRepoPath(raw: string): boolean {
  const trimmed = raw.trim()
  return (
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../") ||
    trimmed.startsWith(".\\") ||
    trimmed.startsWith("..\\")
  )
}

export function resolveRelativeRepoInput(
  raw: string,
  options?: RepoResolutionOptions,
  field: "repo" | "repo_path" = "repo",
): string {
  const trimmed = raw.trim()
  if (!isRelativeRepoPath(trimmed)) return trimmed
  const header = options?.clientRepoHeader?.trim() || ""
  if (header) {
    if (!path.isAbsolute(header)) {
      throw new ValidationError(
        "X-Hivemind-Repo header must be an absolute path when resolving relative repo paths.",
        field,
      )
    }
    return path.resolve(header, trimmed)
  }
  if (options?.disallowImplicitCwd) {
    throw new ValidationError(
      "Relative repo path requires X-Hivemind-Repo header over HTTP MCP; pass an absolute repo path or registered project name.",
      field,
    )
  }
  return trimmed
}
