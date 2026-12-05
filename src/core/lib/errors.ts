export class ValidationError extends Error {
  readonly code = "VALIDATION_ERROR" as const
  readonly field?: string

  constructor(message: string, field?: string) {
    super(message)
    this.name = "ValidationError"
    this.field = field
  }
}

export class NotAGitRepoError extends Error {
  readonly code = "NOT_A_GIT_REPO" as const
  readonly path: string

  constructor(repoPath: string, message?: string) {
    super(message ?? `Path is not inside a Git repository: ${repoPath}`)
    this.name = "NotAGitRepoError"
    this.path = repoPath
  }
}

export class StoreLockError extends Error {
  readonly code = "STORE_LOCK_ERROR" as const
  readonly lockPath?: string

  constructor(message: string, lockPath?: string) {
    super(message)
    this.name = "StoreLockError"
    this.lockPath = lockPath
  }
}

export class SchemaDriftError extends Error {
  readonly code = "SCHEMA_DRIFT_ERROR" as const
  readonly table?: string

  constructor(message: string, table?: string) {
    super(message)
    this.name = "SchemaDriftError"
    this.table = table
  }
}

export class SecretRedactionRefusalError extends Error {
  readonly code = "SECRET_REDACTION_REFUSAL" as const
  readonly classes: readonly string[]

  constructor(message: string, classes: readonly string[] = []) {
    super(message)
    this.name = "SecretRedactionRefusalError"
    this.classes = [...classes]
  }
}

export function estimateTokens(text: string): number {
  if (!text) return 0
  return Math.ceil(text.length / 4)
}

export function normalizeRepoPath(filePath: string, canonicalRoot?: string): string {
  if (!filePath || typeof filePath !== "string") return ""
  let cleaned = filePath.trim()
  if (cleaned.startsWith("file://")) {
    try {
      cleaned = decodeURIComponent(new URL(cleaned).pathname)
    } catch {
      // intentional: fall back to raw slice when malformed file:// URI cannot be parsed
      cleaned = cleaned.slice("file://".length)
    }
  }
  cleaned = cleaned.replace(/\\/g, "/")
  if (canonicalRoot && canonicalRoot.trim().length > 0) {
    const normRoot = canonicalRoot.trim().replace(/\\/g, "/").replace(/\/+$/, "")
    if (cleaned === normRoot) return "."
    if (cleaned.startsWith(`${normRoot}/`)) {
      cleaned = cleaned.slice(normRoot.length + 1)
    }
  }
  return cleaned.replace(/^\.\//, "").replace(/^\/+/, "")
}

export interface BudgetedSection {
  readonly text: string
  readonly tokens: number
  readonly truncated: boolean
}

export function budgetPromptSection(text: string, maxTokens: number): BudgetedSection {
  if (!Number.isFinite(maxTokens) || maxTokens < 0) {
    throw new ValidationError(`maxTokens must be a finite non-negative number (received ${String(maxTokens)})`, "maxTokens")
  }
  const budget = Math.floor(maxTokens)
  if (!text || budget === 0) {
    return { text: "", tokens: 0, truncated: text.length > 0 }
  }
  const initialTokens = estimateTokens(text)
  if (initialTokens <= budget) {
    return { text, tokens: initialTokens, truncated: false }
  }
  const maxChars = budget * 4
  if (maxChars <= 3) {
    const sliced = text.slice(0, maxChars)
    return { text: sliced, tokens: estimateTokens(sliced), truncated: true }
  }
  const lines = text.split(/\r?\n/)
  const kept: string[] = []
  let usedChars = 0
  const reserve = 4 // "\n..." or "..."
  for (const line of lines) {
    const addition = kept.length === 0 ? line.length : line.length + 1
    if (usedChars + addition + reserve <= maxChars) {
      kept.push(line)
      usedChars += addition
    } else {
      break
    }
  }
  if (kept.length > 0) {
    const candidate = `${kept.join("\n").trimEnd()}\n...`
    if (estimateTokens(candidate) <= budget) {
      return { text: candidate, tokens: estimateTokens(candidate), truncated: true }
    }
  }
  const hard = `${text.slice(0, maxChars - 3).trimEnd()}...`
  return { text: hard, tokens: estimateTokens(hard), truncated: true }
}
