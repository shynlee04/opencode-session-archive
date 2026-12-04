import { existsSync, readFileSync, statSync } from "node:fs"
import path from "node:path"

export const STATE_MAX_LINES = 60

export const REQUIRED_WORKFLOW_DOCS = [
  "docs/agents/issue-tracker.md",
  "docs/agents/triage-labels.md",
  "docs/agents/domain.md",
  "docs/agents/artifacts.md",
  "docs/agents/harness-and-agents.md",
] as const

export const ANTIGRAVITY_BRIDGE_MANIFESTS = [
  ".agents/rules.json",
  ".agents/skills.json",
] as const

export type GovernanceReadinessStatus = "complete" | "partial" | "uninitialized"

export type GovernanceCheckCategory =
  | "steering"
  | "workflow_docs"
  | "skeleton"
  | "domain"
  | "antigravity_bridge"
  | "references"

export interface TildePathViolation {
  readonly file: string
  readonly jsonPath: string
  readonly value: string
  readonly detail: string
}

export interface GovernanceCheckItem {
  readonly key: string
  readonly category: GovernanceCheckCategory
  readonly present: boolean
  readonly resolvedPath: string | null
  readonly detail?: string
}

export interface GovernanceReferencesSummary {
  readonly configPath: string | null
  readonly valid: boolean
  readonly referenceCount: number
  readonly referenceAliases: readonly string[]
  readonly error?: string
}

export interface StateLineBudgetSummary {
  readonly path: string | null
  readonly lineCount: number | null
  readonly maxLines: number
  readonly withinLimit: boolean
}

export interface GovernanceReadinessReport {
  readonly projectRoot: string
  readonly status: GovernanceReadinessStatus
  readonly present: readonly string[]
  readonly missing: readonly string[]
  readonly warnings: readonly string[]
  readonly tildePathViolations: readonly TildePathViolation[]
  readonly checks: readonly GovernanceCheckItem[]
  readonly references: GovernanceReferencesSummary
  readonly stateBudget: StateLineBudgetSummary
  readonly summary: string
}

const TILDE_PATH_RE = /^\s*~(?:[\\/]|$)/

function isRegularFile(absPath: string): boolean {
  if (!existsSync(absPath)) return false
  try {
    return statSync(absPath).isFile()
  } catch {
    return false
  }
}

function findFirstExisting(projectRoot: string, candidates: readonly string[]): string | null {
  for (const rel of candidates) {
    if (isRegularFile(path.join(projectRoot, rel))) return rel
  }
  return null
}

function countFileLines(raw: string): number {
  if (raw.length === 0) return 0
  return raw.replace(/\r?\n$/, "").split(/\r?\n/).length
}

/** Strips JSONC comments and trailing commas while preserving quoted string literals (such as https:// URLs). */
export function stripJsoncCommentsAndTrailingCommas(input: string): string {
  const withoutComments: string[] = []
  let inString = false
  let escaped = false
  let i = 0
  while (i < input.length) {
    const ch = input[i]!
    const next = input[i + 1]
    if (inString) {
      withoutComments.push(ch)
      if (escaped) {
        escaped = false
      } else if (ch === "\\") {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      i += 1
      continue
    }
    if (ch === '"') {
      inString = true
      withoutComments.push(ch)
      i += 1
      continue
    }
    if (ch === "/" && next === "/") {
      i += 2
      while (i < input.length && input[i] !== "\n" && input[i] !== "\r") i += 1
      continue
    }
    if (ch === "/" && next === "*") {
      i += 2
      while (i < input.length && !(input[i] === "*" && input[i + 1] === "/")) i += 1
      if (i >= input.length) {
        throw new SyntaxError("Unterminated block comment")
      }
      i += 2
      continue
    }
    withoutComments.push(ch)
    i += 1
  }

  const raw = withoutComments.join("")
  const out: string[] = []
  inString = false
  escaped = false
  for (let j = 0; j < raw.length; j += 1) {
    const ch = raw[j]!
    if (inString) {
      out.push(ch)
      if (escaped) escaped = false
      else if (ch === "\\") escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      out.push(ch)
      continue
    }
    if (ch === ",") {
      let k = j + 1
      while (k < raw.length && /\s/.test(raw[k]!)) k += 1
      if (raw[k] === "}" || raw[k] === "]") continue
    }
    out.push(ch)
  }
  return out.join("")
}

export function parseJsonc(raw: string): unknown {
  return JSON.parse(stripJsoncCommentsAndTrailingCommas(raw))
}

function collectTildePathViolations(
  file: string,
  value: unknown,
  jsonPath: string,
  violations: TildePathViolation[],
): void {
  if (typeof value === "string") {
    if (TILDE_PATH_RE.test(value)) {
      violations.push({
        file,
        jsonPath: jsonPath || "$",
        value,
        detail: `${file} (${jsonPath || "$"}): Antigravity bridge manifest forbids tilde path "${value}"; use an absolute path`,
      })
    }
    return
  }
  if (Array.isArray(value)) {
    for (let idx = 0; idx < value.length; idx += 1) {
      collectTildePathViolations(file, value[idx], `${jsonPath}[${idx}]`, violations)
    }
    return
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const nextPath = jsonPath ? `${jsonPath}.${k}` : k
      collectTildePathViolations(file, v, nextPath, violations)
    }
  }
}

function inspectBridgeManifest(
  projectRoot: string,
  relPath: string,
  warnings: string[],
  tildePathViolations: TildePathViolation[],
): { readonly present: boolean; readonly valid: boolean; readonly detail?: string } {
  const absPath = path.join(projectRoot, relPath)
  if (!isRegularFile(absPath)) return { present: false, valid: false }
  try {
    const parsed = parseJsonc(readFileSync(absPath, "utf8"))
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      const msg = `${relPath}: expected JSON object at root`
      warnings.push(msg)
      return { present: true, valid: false, detail: msg }
    }
    const before = tildePathViolations.length
    collectTildePathViolations(relPath, parsed, "", tildePathViolations)
    const added = tildePathViolations.length - before
    if (added > 0) {
      warnings.push(`${relPath}: ${added} tilde (~/) path violation(s) found`)
      return { present: true, valid: false, detail: `${added} tilde path violation(s)` }
    }
    return { present: true, valid: true, detail: "valid JSON, 0 tilde paths" }
  } catch (err) {
    const msg = `${relPath}: invalid JSON (${err instanceof Error ? err.message : String(err)})`
    warnings.push(msg)
    return { present: true, valid: false, detail: msg }
  }
}

function inspectOpencodeReferences(
  projectRoot: string,
  warnings: string[],
): GovernanceReferencesSummary {
  const configPath = findFirstExisting(projectRoot, ["opencode.json", "opencode.jsonc"])
  if (!configPath) {
    return { configPath: null, valid: false, referenceCount: 0, referenceAliases: [] }
  }
  try {
    const parsed = parseJsonc(readFileSync(path.join(projectRoot, configPath), "utf8"))
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      const error = `${configPath}: root must be a JSON object`
      warnings.push(error)
      return { configPath, valid: false, referenceCount: 0, referenceAliases: [], error }
    }
    const refs = (parsed as Record<string, unknown>).references
    if (!refs || typeof refs !== "object" || Array.isArray(refs)) {
      const error = `${configPath}: missing or invalid 'references' object`
      warnings.push(error)
      return { configPath, valid: false, referenceCount: 0, referenceAliases: [], error }
    }
    const aliases = Object.keys(refs as Record<string, unknown>).sort()
    if (aliases.length === 0) {
      warnings.push(`${configPath}: 'references' block has 0 entries`)
    }
    return {
      configPath,
      valid: true,
      referenceCount: aliases.length,
      referenceAliases: aliases,
    }
  } catch (err) {
    const error = `${configPath}: invalid JSON/JSONC (${err instanceof Error ? err.message : String(err)})`
    warnings.push(error)
    return { configPath, valid: false, referenceCount: 0, referenceAliases: [], error }
  }
}

/**
 * Strictly non-destructive L2 GovernanceReadiness assessment (REQ-CTL-09 inv. 1).
 * Never creates, writes, or mutates any file in `projectRoot`.
 */
export function assessGovernanceReadiness(projectRoot: string): GovernanceReadinessReport {
  const resolvedRoot = path.resolve(projectRoot)
  const checks: GovernanceCheckItem[] = []
  const present: string[] = []
  const missing: string[] = []
  const warnings: string[] = []
  const tildePathViolations: TildePathViolation[] = []

  const recordFileCheck = (
    key: string,
    category: GovernanceCheckCategory,
    candidates: readonly string[],
    detail?: string,
  ): string | null => {
    const found = findFirstExisting(resolvedRoot, candidates)
    checks.push({ key, category, present: found !== null, resolvedPath: found, ...(detail ? { detail } : {}) })
    if (found !== null) present.push(key)
    else missing.push(key)
    return found
  }

  // 1. Root steering
  recordFileCheck("AGENTS.md", "steering", ["AGENTS.md"])

  // 2. Workflow docs under docs/agents/*.md
  for (const docPath of REQUIRED_WORKFLOW_DOCS) {
    recordFileCheck(docPath, "workflow_docs", [docPath])
  }

  // 3. Project skeleton (PROJECT.md, ROADMAP.md, STATE.md <= 60 lines)
  recordFileCheck("PROJECT.md", "skeleton", ["PROJECT.md", ".planning/PROJECT.md"])
  recordFileCheck("ROADMAP.md", "skeleton", ["ROADMAP.md", ".planning/ROADMAP.md"])
  const statePath = recordFileCheck("STATE.md", "skeleton", ["STATE.md", ".planning/STATE.md"])

  let stateBudget: StateLineBudgetSummary = {
    path: statePath,
    lineCount: null,
    maxLines: STATE_MAX_LINES,
    withinLimit: false,
  }
  if (statePath) {
    try {
      const lineCount = countFileLines(readFileSync(path.join(resolvedRoot, statePath), "utf8"))
      const withinLimit = lineCount <= STATE_MAX_LINES
      stateBudget = { path: statePath, lineCount, maxLines: STATE_MAX_LINES, withinLimit }
      if (!withinLimit) {
        warnings.push(`${statePath}: ${lineCount} lines exceeds ${STATE_MAX_LINES}-line budget`)
      }
    } catch (err) {
      warnings.push(`${statePath}: unable to read (${err instanceof Error ? err.message : String(err)})`)
    }
  }

  // 4. Domain & structure docs
  recordFileCheck("GLOSSARY.md", "domain", ["GLOSSARY.md", "GLOSSARY-MAP.md"])
  recordFileCheck("STRUCTURE.md", "domain", ["STRUCTURE.md"])

  // 5. Antigravity bridge manifests (.agents/rules.json, .agents/skills.json — zero ~/ paths)
  let allBridgeValid = true
  for (const manifestPath of ANTIGRAVITY_BRIDGE_MANIFESTS) {
    const inspected = inspectBridgeManifest(resolvedRoot, manifestPath, warnings, tildePathViolations)
    checks.push({
      key: manifestPath,
      category: "antigravity_bridge",
      present: inspected.present,
      resolvedPath: inspected.present ? manifestPath : null,
      ...(inspected.detail ? { detail: inspected.detail } : {}),
    })
    if (inspected.present) present.push(manifestPath)
    else missing.push(manifestPath)
    if (!inspected.valid) allBridgeValid = false
  }

  // 6. opencode.json / opencode.jsonc references block
  const references = inspectOpencodeReferences(resolvedRoot, warnings)
  checks.push({
    key: "opencode.json",
    category: "references",
    present: references.configPath !== null,
    resolvedPath: references.configPath,
    detail: references.valid
      ? `${references.referenceCount} reference(s)`
      : references.error ?? "missing opencode.json/opencode.jsonc",
  })
  if (references.configPath !== null) present.push("opencode.json")
  else missing.push("opencode.json")

  let status: GovernanceReadinessStatus
  if (present.length === 0) {
    status = "uninitialized"
  } else if (missing.length === 0 && tildePathViolations.length === 0 && allBridgeValid && references.valid) {
    status = "complete"
  } else {
    status = "partial"
  }

  const summaryParts = [
    `readiness=${status} (${present.length}/${checks.length} artifacts)`,
    `refs=${references.referenceCount}`,
  ]
  if (tildePathViolations.length > 0) summaryParts.push(`tilde_violations=${tildePathViolations.length}`)
  if (warnings.length > 0) summaryParts.push(`warnings=${warnings.length}`)

  return {
    projectRoot: resolvedRoot,
    status,
    present,
    missing,
    warnings,
    tildePathViolations,
    checks,
    references,
    stateBudget,
    summary: summaryParts.join(" · "),
  }
}
