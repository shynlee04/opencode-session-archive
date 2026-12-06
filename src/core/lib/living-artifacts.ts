import { normalizeRepoPath } from "./errors.ts"
import { isExcludedLivingArtifactPath } from "./noise.ts"
import type {
  AdmittedDocFactVerdict,
  ArtifactLifecycleStatus,
  ClassificationTagNamespace,
  LivingArtifactFamily,
  TriageRole,
  WorkflowContractTier,
} from "./types.ts"

export const LIVING_ARTIFACT_FAMILIES: readonly LivingArtifactFamily[] = [
  "constitution",
  "skeleton",
  "domain_vocabulary",
  "architecture_decision",
  "product_breakdown",
  "execution_plan",
  "ticket",
  "discovery_research",
  "quality_loop_artifact",
] as const

export const CANONICAL_TRIAGE_ROLES: readonly TriageRole[] = [
  "needs-triage",
  "needs-info",
  "ready-for-agent",
  "ready-for-human",
  "wontfix",
] as const

const TRIAGE_ROLE_SET: ReadonlySet<string> = new Set(CANONICAL_TRIAGE_ROLES)

const CANONICAL_ACTOR_ROLES = new Set([
  "orchestrator",
  "planner",
  "executor",
  "researcher",
  "reviewer",
  "verifier",
  "judge",
  "interviewer",
  "human",
])

export interface ProjectArtifactContract {
  readonly tier?: WorkflowContractTier
  readonly customFamilyPatterns?: Readonly<Partial<Record<LivingArtifactFamily, readonly string[]>>>
  readonly excludedPatterns?: readonly string[]
  readonly moduleRoots?: readonly string[]
}

export interface LivingArtifactClassification {
  readonly relPath: string
  readonly family: LivingArtifactFamily
  readonly subtype: string
  readonly scopeLevel: "root" | "module" | "epic" | "feature" | "phase" | "project"
  readonly expectedParentHint: string | null
  readonly requiresModuleBinding: boolean
  readonly tier: WorkflowContractTier
}

export interface DocFactAnalysis {
  readonly verdict: AdmittedDocFactVerdict
  readonly citedPaths: readonly string[]
  readonly missingPaths: readonly string[]
  readonly citedSymbols: readonly string[]
  readonly missingSymbols: readonly string[]
}

export interface ExtractedClassificationTag {
  readonly namespace: ClassificationTagNamespace
  readonly value: string
  readonly source: "frontmatter" | "header" | "path"
}

export interface ExtractedLivingArtifactMetadata {
  readonly title: string | null
  readonly lifecycleStatus: string | null
  readonly coveredDigest: string | null
  readonly githubIssueNum: number | null
  readonly parentRef: string | null
  readonly tags: readonly ExtractedClassificationTag[]
}

const NON_LIVING_BASENAMES = new Set([
  "readme.md",
  "contributing.md",
  "changelog.md",
  "license.md",
  "code_of_conduct.md",
  "security.md",
  "milestone-archive.md",
])

const NON_LIVING_DIR_RE = /(?:^|\/)(?:notes|scratch|\.planning\/notes-for-human-used-only)(?:\/|$)/i
const README_VARIANT_RE = /^readme(?:[-_.].+)?\.md$/i

function globToRegExp(glob: string): RegExp {
  const norm = glob.trim().replace(/\\/g, "/").replace(/^\.\//, "")
  let out = "^"
  for (let i = 0; i < norm.length; i += 1) {
    const ch = norm[i]!
    if (ch === "*") {
      if (norm[i + 1] === "*") {
        if (norm[i + 2] === "/") {
          out += "(?:.+/)?"
          i += 2
        } else {
          out += ".*"
          i += 1
        }
      } else {
        out += "[^/]*"
      }
    } else if (ch === "?") {
      out += "[^/]"
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&")
    }
  }
  out += "$"
  return new RegExp(out, "i")
}

function matchesAnyGlob(relPath: string, patterns: readonly string[] | undefined): boolean {
  if (!patterns || patterns.length === 0) return false
  return patterns.some((pat) => globToRegExp(pat).test(relPath))
}

function basenameOf(relPath: string): string {
  const idx = relPath.lastIndexOf("/")
  return idx >= 0 ? relPath.slice(idx + 1) : relPath
}

function classifyBuiltInArtifact(relPath: string, tier: WorkflowContractTier): LivingArtifactClassification | null {
  const lower = relPath.toLowerCase()
  const base = basenameOf(relPath)
  const baseLower = base.toLowerCase()

  const make = (
    family: LivingArtifactFamily,
    subtype: string,
    scopeLevel: LivingArtifactClassification["scopeLevel"],
    expectedParentHint: string | null = null,
    requiresModuleBinding = false,
  ): LivingArtifactClassification => ({
    relPath,
    family,
    subtype,
    scopeLevel,
    expectedParentHint,
    requiresModuleBinding,
    tier,
  })

  // 1. constitution
  if (/^(?:agents|claude)\.md$/i.test(relPath)) {
    return make("constitution", baseLower === "claude.md" ? "claude_md" : "agents_md", "root", null, false)
  }
  if (/^.+\/(?:agents|claude)\.md$/i.test(relPath)) {
    return make("constitution", "nested_agents_md", "module", "AGENTS.md", true)
  }
  if (/^docs\/agents\/[a-z0-9_-]+\.md$/i.test(relPath)) {
    return make("constitution", "agent_workflow_doc", "root", "AGENTS.md", false)
  }

  // 3. domain_vocabulary (before generic .md checks)
  if (/^(?:glossary|glossary-map)\.md$/i.test(relPath)) {
    return make("domain_vocabulary", baseLower === "glossary-map.md" ? "glossary_map" : "root_glossary", "root")
  }
  if (/^.+\/glossary\.md$/i.test(relPath)) {
    return make("domain_vocabulary", "nested_glossary", "module", "GLOSSARY.md", true)
  }

  // 2. skeleton
  if (/^(?:\.planning\/)?(?:project|roadmap|milestones|state|structure)\.md$/i.test(relPath)) {
    return make("skeleton", baseLower.replace(/\.md$/, ""), "root")
  }

  // 8. discovery_research (check .planning/research/* and .planning/codebase/* BEFORE architecture_decision)
  if (/^\.planning\/wayfinder\/.+$/i.test(relPath)) {
    return make("discovery_research", "wayfinder", "project")
  }
  if (/^\.planning\/research\/[a-z0-9_.-]+\.md$/i.test(relPath)) {
    const sub = /^rf-/i.test(base) ? "research_finding" : baseLower.replace(/\.md$/, "")
    return make("discovery_research", sub, "project")
  }
  if (/^\.planning\/codebase\/[a-z0-9_.-]+\.md$/i.test(relPath)) {
    return make("discovery_research", `codebase_${baseLower.replace(/\.md$/, "")}`, "project")
  }
  if (/^\.planning\/phases\/([^/]+)\/(?:[^/]+-)?(?:research|context)\.md$/i.test(relPath)) {
    const phaseSlug = relPath.split("/")[2]!
    return make(
      "discovery_research",
      baseLower.endsWith("context.md") ? "phase_context" : "phase_research",
      "phase",
      `.planning/phases/${phaseSlug}/${phaseSlug}-SPEC.md`,
    )
  }
  if (/^(?:\.planning\/)?context\.md$/i.test(relPath) || /(?:^|\/)rf-[a-z0-9_-]+\.md$/i.test(relPath)) {
    return make("discovery_research", /^rf-/i.test(base) ? "research_finding" : "context", "project")
  }

  // 4. architecture_decision
  if (/(?:^|\/)adr-[a-z0-9_-]+\.md$/i.test(relPath)) {
    return make("architecture_decision", "adr", "project")
  }
  if (/^(?:\.planning\/)?decisions\.tsv$/i.test(relPath)) {
    return make("architecture_decision", "decisions_ledger", "project")
  }
  const archBreakdownMatch = /^docs\/ways-of-work\/plan\/([^/]+)\/arch\.md$/i.exec(relPath)
  if (archBreakdownMatch) {
    return make(
      "architecture_decision",
      "epic_arch",
      "epic",
      `docs/ways-of-work/plan/${archBreakdownMatch[1]}/epic.md`,
    )
  }
  if (/^(?:\.planning\/architecture\/)?(?:codebase-design(?:-[a-z0-9_-]+)?|control-plane-blueprint|domain-model(?:-[a-z0-9_-]+)?)\.md$/i.test(relPath)) {
    return make("architecture_decision", "architecture_design", "project")
  }

  // 5. product_breakdown
  const epicBreakdownMatch = /^docs\/ways-of-work\/plan\/([^/]+)\/epic\.md$/i.exec(relPath)
  if (epicBreakdownMatch) {
    return make("product_breakdown", "epic", "epic")
  }
  const prdBreakdownMatch = /^docs\/ways-of-work\/plan\/([^/]+)\/([^/]+)\/prd\.md$/i.exec(relPath)
  if (prdBreakdownMatch) {
    return make(
      "product_breakdown",
      "prd",
      "feature",
      `docs/ways-of-work/plan/${prdBreakdownMatch[1]}/epic.md`,
    )
  }
  if (/^(?:\.planning\/)?(?:spec|ui-spec|ai-spec)\.md$/i.test(relPath)) {
    return make("product_breakdown", baseLower.replace(/\.md$/, ""), "project")
  }
  if (/^\.planning\/phases\/([^/]+)\/(?:[^/]+-)?(?:spec|ui-spec|ai-spec)\.md$/i.test(relPath)) {
    const sub = baseLower.includes("ui-spec") ? "ui-spec" : baseLower.includes("ai-spec") ? "ai-spec" : "spec"
    return make("product_breakdown", sub, "phase", ".planning/SPEC.md")
  }
  if (/^\.planning\/architecture\/product-redesign(?:-[a-z0-9_-]+)?\.md$/i.test(relPath)) {
    return make("product_breakdown", "product_redesign", "project")
  }

  // 6. execution_plan
  const implBreakdownMatch = /^docs\/ways-of-work\/plan\/([^/]+)\/([^/]+)\/implementation-plan\.md$/i.exec(relPath)
  if (implBreakdownMatch) {
    return make(
      "execution_plan",
      "implementation_plan",
      "feature",
      `docs/ways-of-work/plan/${implBreakdownMatch[1]}/${implBreakdownMatch[2]}/prd.md`,
    )
  }
  if (/^(?:\.planning\/)?plan\.md$/i.test(relPath) || /^(?:\.planning\/)?plans\/\d+-[a-z0-9_-]+\.md$/i.test(relPath)) {
    return make("execution_plan", "plan", "project", ".planning/SPEC.md")
  }
  if (/^\.planning\/phases\/([^/]+)\/(?:(?:[^/]+-)?plan|ticket-index)\.md$/i.test(relPath)) {
    const phaseSlug = relPath.split("/")[2]!
    return make(
      "execution_plan",
      baseLower === "ticket-index.md" ? "ticket_index" : "phase_plan",
      "phase",
      `.planning/phases/${phaseSlug}/${phaseSlug}-SPEC.md`,
    )
  }
  if (/^(?:.planning\/)?ticket-index\.md$/i.test(relPath)) {
    return make("execution_plan", "ticket_index", "project")
  }

  // 7. ticket
  const ticketMatch = /^(?:(.*)\/)?tickets\/([a-z][a-z0-9]*-\d+(?:-[a-z0-9._-]+)?)\.md$/i.exec(relPath)
  if (ticketMatch) {
    const parentDir = ticketMatch[1] ? `${ticketMatch[1]}/TICKET-INDEX.md` : "TICKET-INDEX.md"
    return make(
      "ticket",
      "ticket",
      ticketMatch[1]?.startsWith(".planning/phases/") ? "phase" : "project",
      parentDir,
    )
  }

  // 9. quality_loop_artifact
  if (/^\.planning\/debug\/[a-z0-9_-]+\.md$/i.test(relPath) || /^(?:\.planning\/(?:phases\/[^/]+\/)?)?debug\.md$/i.test(relPath)) {
    return make("quality_loop_artifact", "debug", lower.includes("/phases/") ? "phase" : "project")
  }
  if (/^(?:\.planning\/(?:phases\/[^/]+\/)?)?(?:[^/]+-)?validation\.md$/i.test(relPath)) {
    return make("quality_loop_artifact", "validation", lower.includes("/phases/") ? "phase" : "project")
  }
  if (/^(?:\.planning\/(?:phases\/[^/]+\/)?)?(?:[^/]+-)?verification\.md$/i.test(relPath)) {
    return make("quality_loop_artifact", "verification", lower.includes("/phases/") ? "phase" : "project")
  }
  if (/^(?:\.planning\/(?:phases\/[^/]+\/)?)?(?:[^/]+-)?uat\.md$/i.test(relPath)) {
    return make("quality_loop_artifact", "uat", lower.includes("/phases/") ? "phase" : "project")
  }
  if (/^\.planning\/phases\/[^/]+\/(?:[^/]+-)?summary\.md$/i.test(relPath)) {
    return make("quality_loop_artifact", "phase_summary", "phase")
  }
  if (/^(?:\.planning\/(?:phases\/[^/]+\/)?)?(?:(?:next-session-)?handoff|continue-here)\.md$/i.test(relPath)) {
    return make("quality_loop_artifact", "handoff", lower.includes("/phases/") ? "phase" : "project")
  }

  return null
}

export function classifyLivingArtifact(
  relPath: string,
  contract: ProjectArtifactContract = {},
): LivingArtifactClassification | null {
  const norm = normalizeRepoPath(relPath)
  if (!norm || norm === ".") return null
  if (isExcludedLivingArtifactPath(norm)) return null
  if (NON_LIVING_DIR_RE.test(norm)) return null

  const baseLower = basenameOf(norm).toLowerCase()
  if (NON_LIVING_BASENAMES.has(baseLower) || README_VARIANT_RE.test(baseLower)) {
    return null
  }
  if (matchesAnyGlob(norm, contract.excludedPatterns)) {
    return null
  }

  const tier: WorkflowContractTier = contract.tier ?? "0_default"

  if (contract.customFamilyPatterns) {
    for (const family of LIVING_ARTIFACT_FAMILIES) {
      const patterns = contract.customFamilyPatterns[family]
      if (matchesAnyGlob(norm, patterns)) {
        return {
          relPath: norm,
          family,
          subtype: "custom_contract",
          scopeLevel: "project",
          expectedParentHint: null,
          requiresModuleBinding: family === "constitution" || family === "domain_vocabulary",
          tier,
        }
      }
    }
  }

  return classifyBuiltInArtifact(norm, tier)
}

const REPO_PATH_PREFIX_RE =
  /^(?:src|packages|test|scripts|bin|skills|docs|\.planning|prototype)\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\/?$/
const KNOWN_ROOT_FILES = new Set([
  "AGENTS.md",
  "CLAUDE.md",
  "GLOSSARY.md",
  "GLOSSARY-MAP.md",
  "STRUCTURE.md",
  "package.json",
  "tsconfig.json",
  "tsconfig.gui.json",
  "index.ts",
])
const TEMPLATE_OR_GLOB_RE = /[*<>{}$[\]]|\.\.\.|^~\/|^\/(?:Users|home|tmp)\/|^https?:\/\//
const BUILTIN_CALL_EXEMPTIONS = new Set([
  "coalesce",
  "max",
  "min",
  "count",
  "sum",
  "avg",
  "require",
  "import",
  "fetch",
  "describe",
  "test",
  "it",
  "expect",
  "main",
  "setup",
])

function cleanCandidatePath(rawToken: string): string | null {
  let token = rawToken.trim().replace(/^[("'[]+|[)"'.,:;!?]+$/g, "")
  if (!token || TEMPLATE_OR_GLOB_RE.test(token)) return null
  token = token.replace(/#L\d+(?:-L?\d+)?$/i, "").replace(/:\d+(?::\d+)?$/, "")
  if (token.startsWith("./")) token = token.slice(2)
  if (!token) return null
  if (REPO_PATH_PREFIX_RE.test(token) || KNOWN_ROOT_FILES.has(token)) {
    return token
  }
  return null
}

function buildHeadPathIndexes(headPaths: ReadonlySet<string> | readonly string[]): {
  files: Set<string>
  dirs: Set<string>
} {
  const files = new Set<string>()
  const dirs = new Set<string>()
  for (const raw of headPaths) {
    const norm = normalizeRepoPath(raw).replace(/\/+$/, "")
    if (!norm) continue
    files.add(norm)
    const parts = norm.split("/")
    for (let i = 1; i < parts.length; i += 1) {
      const dir = parts.slice(0, i).join("/")
      dirs.add(dir)
      dirs.add(`${dir}/`)
    }
  }
  return { files, dirs }
}

export interface DocFactAnalysisOptions {
  readonly artifactFamily?: LivingArtifactFamily
  readonly lifecycleStatus?: ArtifactLifecycleStatus | string | null
  readonly relPath?: string
}

const HISTORICAL_STATUS_RE = /^(?:accepted|verified|superseded|archived|deprecated|historical)$/i
const INLINE_ADR_HISTORICAL_STATUS_RE =
  /(?:^status:\s*["'`]?(?:accepted|verified|superseded|archived|deprecated|historical)\b["'`]?|\*\*Status[^*]*:\*\*\s*["'`]?(?:accepted|verified|superseded|archived|deprecated|historical)\b["'`]?|^##\s+Status[ \t]*\r?\n+["'`*]*(?:accepted|verified|superseded|archived|deprecated|historical)\b["'`*]*)/im
const ADR_DOCUMENT_SIGNAL_RE = /(?:^kind:\s*adr\b|^id:\s*ADR-\d+|^#\s+ADR-\d+)/im

function isHistoricalAdrDocument(content: string, options?: DocFactAnalysisOptions): boolean {
  const statusFromOpts = options?.lifecycleStatus
    ? options.lifecycleStatus.trim().replace(/^["'`]+|["'`]+$/g, "").trim()
    : ""
  const relPathIsAdr = Boolean(options?.relPath && /(?:^|\/)adr-[a-z0-9_-]+\.md$/i.test(options.relPath))
  const isAdrDoc =
    options?.artifactFamily === "architecture_decision" || relPathIsAdr || ADR_DOCUMENT_SIGNAL_RE.test(content)
  if (!isAdrDoc) return false
  if (statusFromOpts && HISTORICAL_STATUS_RE.test(statusFromOpts)) return true
  if (INLINE_ADR_HISTORICAL_STATUS_RE.test(content)) return true
  return false
}

export function analyzeDocFactVerdict(
  content: string,
  headPaths: ReadonlySet<string> | readonly string[],
  headSymbols?: ReadonlySet<string> | readonly string[],
  options?: DocFactAnalysisOptions,
): DocFactAnalysis {
  const { files, dirs } = buildHeadPathIndexes(headPaths)
  const citedPathSet = new Set<string>()
  const citedSymbolSet = new Set<string>()

  const addPathToken = (raw: string) => {
    const cleaned = cleanCandidatePath(raw)
    if (cleaned) citedPathSet.add(cleaned)
  }

  const backtickRe = /`([^`\r\n]{2,180})`/g
  let m: RegExpExecArray | null
  while ((m = backtickRe.exec(content)) !== null) {
    const inside = m[1]!.trim()
    for (const part of inside.split(/\s+/)) {
      addPathToken(part)
    }
    const callMatch = /^([A-Za-z_][A-Za-z0-9_]{2,})\(\)$/.exec(inside)
    if (callMatch && !BUILTIN_CALL_EXEMPTIONS.has(callMatch[1]!)) {
      citedSymbolSet.add(callMatch[1]!)
    }
  }

  const mdLinkRe = /\[[^\]]*\]\(([^)\s]+)\)/g
  while ((m = mdLinkRe.exec(content)) !== null) {
    addPathToken(m[1]!)
  }

  const barePathRe =
    /(?:^|[\s(,;])((?:src|packages|test|scripts|bin|skills|docs|\.planning|prototype)\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\/?)/g
  while ((m = barePathRe.exec(content)) !== null) {
    addPathToken(m[1]!)
  }

  const citedPaths = [...citedPathSet].sort()
  const missingPaths = citedPaths.filter((p) => {
    const withoutSlash = p.replace(/\/+$/, "")
    if (files.has(withoutSlash)) return false
    if (dirs.has(p) || dirs.has(withoutSlash)) return false
    return true
  })

  const symbolSet = headSymbols ? new Set(headSymbols) : null
  const citedSymbols = symbolSet && symbolSet.size > 0 ? [...citedSymbolSet].sort() : []
  const missingSymbols = symbolSet && symbolSet.size > 0
    ? citedSymbols.filter((sym) => !symbolSet.has(sym))
    : []

  const total = citedPaths.length + citedSymbols.length
  const missing = missingPaths.length + missingSymbols.length

  let verdict: AdmittedDocFactVerdict = "GROUNDED"
  if (missing > 0 && total > 0) {
    if (total === 1 || isHistoricalAdrDocument(content, options)) {
      verdict = "PARTIAL_DRIFT"
    } else {
      verdict = missing === total || missing / total > 0.5 ? "CONTRADICTS_CODE" : "PARTIAL_DRIFT"
    }
  }

  return { verdict, citedPaths, missingPaths, citedSymbols, missingSymbols }
}

export function gradeDocFactVerdict(
  content: string,
  headPaths: ReadonlySet<string> | readonly string[],
  headSymbols?: ReadonlySet<string> | readonly string[],
  options?: DocFactAnalysisOptions,
): AdmittedDocFactVerdict {
  return analyzeDocFactVerdict(content, headPaths, headSymbols, options).verdict
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

function parseFrontmatterBlock(content: string): Record<string, string | string[]> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content)
  if (!match) return {}
  const out: Record<string, string | string[]> = {}
  let activeArrayKey: string | null = null

  for (const line of match[1]!.split(/\r?\n/)) {
    const listItem = /^\s+-\s+(.+)$/.exec(line)
    if (listItem && activeArrayKey) {
      const existing = out[activeArrayKey]
      const arr = Array.isArray(existing) ? existing : []
      arr.push(unquoteYamlScalar(listItem[1]!))
      out[activeArrayKey] = arr
      continue
    }
    const kv = /^([A-Za-z_][A-Za-z0-9_-]*):\s*(.*)$/.exec(line)
    if (!kv) {
      activeArrayKey = null
      continue
    }
    const key = kv[1]!.toLowerCase()
    const rawVal = kv[2]!.trim()
    if (!rawVal) {
      out[key] = []
      activeArrayKey = key
      continue
    }
    activeArrayKey = null
    if (rawVal.startsWith("[") && rawVal.endsWith("]")) {
      const inner = rawVal.slice(1, -1).trim()
      out[key] = inner
        ? inner.split(",").map((item) => unquoteYamlScalar(item)).filter(Boolean)
        : []
    } else {
      out[key] = unquoteYamlScalar(rawVal)
    }
  }
  return out
}

function asArray(val: string | string[] | undefined): string[] {
  if (!val) return []
  if (Array.isArray(val)) return val
  return val.split(",").map((v) => v.trim()).filter(Boolean)
}

function asScalar(val: string | string[] | undefined): string | null {
  if (typeof val !== "string") return null
  const trimmed = val.trim()
  if (!trimmed || trimmed === "null" || trimmed === "~") return null
  return trimmed
}

function parseIssueNumber(raw: string | null): number | null {
  if (!raw) return null
  const m = /^#?(\d+)$/.exec(raw.trim())
  if (!m) return null
  const n = Number.parseInt(m[1]!, 10)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

export function extractLivingArtifactMetadata(
  relPath: string,
  content: string,
): ExtractedLivingArtifactMetadata {
  const norm = normalizeRepoPath(relPath)
  const fm = parseFrontmatterBlock(content)

  let headingTitle: string | null = null
  let headerCoveredDigest: string | null = null
  let headerIssueNum: number | null = null
  let headerParentRef: string | null = null

  for (const line of content.split(/\r?\n/).slice(0, 60)) {
    if (!headingTitle) {
      const h = /^#\s+(.+?)\s*#*$/.exec(line.trim())
      if (h) headingTitle = h[1]!.trim()
    }
    const digestM = /\bcovered_digest\b[*`:\s]+([0-9a-f]{40,64})/i.exec(line)
    if (digestM && !headerCoveredDigest) {
      headerCoveredDigest = digestM[1]!.toLowerCase()
    }
    const issueM = /\b(?:github_issue(?:_num)?|issue)\b[*`:\s]+#?(\d+)\b/i.exec(line)
    if (issueM && headerIssueNum === null) {
      headerIssueNum = parseIssueNumber(issueM[1]!)
    }
    const parentM = /^\s*[-*]?\s*\*\*(?:Parent|Spec|Epic|PRD):\*\*\s*`?([^`\s)]+)`?/i.exec(line)
    if (parentM && !headerParentRef) {
      headerParentRef = parentM[1]!.trim()
    }
  }

  const title = asScalar(fm.title) ?? headingTitle ?? (norm ? basenameOf(norm) : null)
  const lifecycleStatus = asScalar(fm.status) ?? asScalar(fm.lifecycle_status) ?? null
  const fmDigest = asScalar(fm.covered_digest)
  const coveredDigest =
    fmDigest && /^[0-9a-f]{40,64}$/i.test(fmDigest) ? fmDigest.toLowerCase() : headerCoveredDigest
  const githubIssueNum =
    parseIssueNumber(asScalar(fm.github_issue_num) ?? asScalar(fm.github_issue)) ?? headerIssueNum

  const classified = norm ? classifyLivingArtifact(norm) : null
  const parentRef =
    asScalar(fm.parent_ref) ??
    asScalar(fm.parent_artifact) ??
    asScalar(fm.parent) ??
    asScalar(fm.spec_anchor) ??
    asScalar(fm.prd_ref) ??
    asScalar(fm.epic_ref) ??
    headerParentRef ??
    classified?.expectedParentHint ??
    null

  const tags: ExtractedClassificationTag[] = []
  const seenTags = new Set<string>()
  const pushTag = (
    namespace: ClassificationTagNamespace,
    rawVal: string,
    source: ExtractedClassificationTag["source"],
  ) => {
    const value = rawVal.trim()
    if (!value) return
    const dedupeKey = `${namespace}\0${value.toLowerCase()}`
    if (seenTags.has(dedupeKey)) return
    seenTags.add(dedupeKey)
    tags.push({ namespace, value, source })
  }

  for (const label of [...asArray(fm.labels), ...asArray(fm.github_labels)]) {
    const lower = label.toLowerCase()
    if (TRIAGE_ROLE_SET.has(lower)) {
      pushTag("triage_role", lower, "frontmatter")
      pushTag("github_label", lower, "frontmatter")
    } else if (lower.startsWith("loop:")) {
      pushTag("loop_tag", lower, "frontmatter")
      pushTag("github_label", lower, "frontmatter")
    } else {
      pushTag("github_label", label, "frontmatter")
    }
  }

  for (const role of [...asArray(fm.triage_role), ...asArray(fm.triage)]) {
    const lower = role.toLowerCase()
    if (TRIAGE_ROLE_SET.has(lower)) {
      pushTag("triage_role", lower, "frontmatter")
    }
  }

  for (const loopTag of [...asArray(fm.loop_tag), ...asArray(fm.loop_tags), ...asArray(fm.loop_kind)]) {
    const normalized = loopTag.toLowerCase().startsWith("loop:") ? loopTag.toLowerCase() : `loop:${loopTag.toLowerCase()}`
    pushTag("loop_tag", normalized, "frontmatter")
  }

  for (const facet of [
    ...asArray(fm.domain_facet),
    ...asArray(fm.domain_facets),
    ...asArray(fm.slices),
    ...asArray(fm.requirements),
    ...asArray(fm.adr_anchors),
    ...asArray(fm.bug_class),
  ]) {
    pushTag("domain_facet", facet, "frontmatter")
  }

  for (const actor of [...asArray(fm.owner), ...asArray(fm.actor_role), ...asArray(fm.actor_roles)]) {
    const lower = actor.toLowerCase()
    if (CANONICAL_ACTOR_ROLES.has(lower)) {
      pushTag("actor_role", lower, "frontmatter")
    }
  }

  for (const skill of [...asArray(fm.skill), ...asArray(fm.skills)]) {
    pushTag("skill", skill, "frontmatter")
  }

  // Derive structural tags from path/frontmatter if absent
  if (classified?.family === "ticket") {
    pushTag("github_label", "ticket", "path")
  }
  const fmPhase = asScalar(fm.phase)
  if (fmPhase) {
    pushTag("github_label", `phase:${fmPhase}`, "frontmatter")
  }
  const fmEpic = asScalar(fm.epic)
  if (fmEpic) {
    pushTag("github_label", `epic:${fmEpic}`, "frontmatter")
  }

  return {
    title,
    lifecycleStatus,
    coveredDigest,
    githubIssueNum,
    parentRef,
    tags,
  }
}
