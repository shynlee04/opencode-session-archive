import {
  SUBAGENT_PROMPT_PREFIX_RE,
  classifyWorkflowLoop,
  normalizeRepoPath,
  scrubPortableText,
  type IntentClass,
  type PivotKind,
} from "../../core/index.ts"
import { excerptText } from "./adapter-shared.ts"

export interface DeliverableCitation {
  readonly path: string
  readonly line: number
  readonly endLine: number | null
  readonly citation: string
}

export const MAX_TASK_PROMPT_ANCHOR_CHARS = 300
const MAX_REJECTED_CLAIM_CHARS = 200
const MAX_REJECTED_CLAIMS = 5

const PATH_TOKEN_RE =
  /(?:^|[\s(`"'[,])((?:\.{1,2}\/)?(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_*.-]+(?:\{[^}\s]+\}[A-Za-z0-9_*./-]*)?|[A-Za-z0-9_.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|py|go|rs|sql|yaml|yml|toml|sh))\b/g
const CITATION_RE =
  /(?:^|[\s(`"'[,])([A-Za-z0-9_./-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|py|go|rs|sql|yaml|yml|toml|sh)):L?(\d+)(?:-L?(\d+))?(?=[\s)`"',.;:\]]|$)/g
const PAREN_CITATION_RE =
  /(?:^|[\s(`"'[,])([A-Za-z0-9_./-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|py|go|rs|sql|yaml|yml|toml|sh))\((\d+),\s*\d+\)/g

const STRONG_REJECT_RE =
  /\b(?:dont\s+see\s+any\s+benefit|don't\s+see\s+any\s+benefit|do\s+not\s+see\s+any\s+benefit|no\s+use|completely\s+clueless|worse\s+than|revert\s+them\s+all|reject|scrap\s+this|discard\s+this|wrong\s+approach|do\s+not\s+want|don't\s+want|useless)\b/i
const STRONG_PIVOT_RE =
  /\b(?:no\s+longer|complete\s+rethinking|rethink(?:ing)?|what\s+if\s+now|not\s+enough|instead\s+of\b|switch\s+to\b|change\s+(?:direction|scope|plan|architecture)|never\s+write\s+code\s+without|pivot\b)\b/i
const STEER_RE =
  /^(?:use|switch\s+to|run\s+with|delegate\s+to|offload\s+to|export\s+this|please\s+(?:use|run|delegate|export))\b|\b(?:use\s+the\s+native|run\s+with\s+background|delegate\s+to\s+@)\b/i
const APPROVE_RE =
  /^(?:lgtm|looks?\s+good|approved?|ship\s+it|proceed|go\s+ahead|yes,?\s+(?:proceed|do\s+that|looks?\s+good)|accepted)\b/i
const REJECTED_CLAUSE_RE =
  /\b(?:no\s+use|dont\s+see\s+any\s+benefit|don't\s+see\s+any\s+benefit|do\s+not\s+see\s+any\s+benefit|completely\s+clueless|not\s+enough|no\s+longer|worse\s+than|revert|reject|scrap|discard|never\s+\w+|won't\s+\w+|don't\s+\w+|do\s+not\s+\w+|useless|broken)\b/i

const SUBAGENT_PROMPT_BODY_RE =
  /\bstrict\s+safety\s*:|\b(?:running\s+strictly\s+read[- ]only|strict\s+write\s+lease|you\s+are\s+running\s+as\s+a\s+subagent)\b/i

const GUARDRAIL_CLAUSE_RE =
  /\bstrict\s+safety\s*:|\b(?:running\s+strictly\s+read[- ]only|read[- ]only\s+mode|strict\s+write\s+lease|write\s+lease|protected\s+paths?|ses_[a-zA-Z0-9_-]+)\b|\b(?:do\s+not|don't|never)\s+(?:edit|modify|touch|write(?:\s+to)?|delete|stage|mutate)\s+(?:[`"']?)(?:(?:any|the|other)\s+)?(?:files?|src\/|tests?\/|packages\/|docs\/|scripts\/|\.planning\/|\.agents\/|repo|git|outside|db|sqlite|lockfiles?|(?:[A-Za-z0-9_.*-]+\/)*[A-Za-z0-9_.*-]+\.(?:json|md|ts|tsx|js|jsx|mjs|cjs|lock|yaml|yml|toml|sql|sqlite|db))|\bdo\s+not\s+(?:edit|modify|write|touch|commit|push|delete|stage|mutate)\s+(?:any\s+)?(?:files?|code|src\/|repo|git|outside|db|sqlite)\b|\bnever\s+(?:write,?\s*vacuum|vacuum|write\s+to|edit\s+any|modify\s+any|touch\s+outside|commit|push|mutate)\b/i

const VENT_OR_PROFANITY_CLAUSE_RE =
  /\b(?:bullshit|trash|garbage|crap|fuck(?:ing|ed)?|shit(?:ty)?|wtf|stupid|idiot(?:ic)?|makes?\s+no\s+senses?|do\s+not\s+give\s+me|don't\s+give\s+me|i\s+(?:do\s+not|don't)\s+need)\b/i

export function stripSkillContentXml(rawText: string): string {
  return rawText.replace(/<skill_content\b[^>]*>[\s\S]*?<\/skill_content>/gi, "").trim()
}

export function distillPromptAnchor(rawPrompt: string | null | undefined, maxChars = MAX_TASK_PROMPT_ANCHOR_CHARS): string {
  const cap = Math.max(16, Math.min(MAX_TASK_PROMPT_ANCHOR_CHARS, Math.trunc(maxChars)))
  if (!rawPrompt) return ""
  const scrubbed = scrubPortableText(stripSkillContentXml(rawPrompt), { allowSecretOnly: true })
  const stripped = scrubbed.replace(/\s+/g, " ").trim()
  if (!stripped) return ""
  return stripped.length <= cap ? stripped : `${stripped.slice(0, cap - 3).trimEnd()}...`
}

const ABS_HOME_PATH_RE = /^(?:\/Users\/[^/\s]+|\/home\/[^/\s]+|[A-Za-z]:[\\/]Users[\\/][^\\/\s]+)/

function normalizeSafeScopePath(raw: string, repoRoot?: string): string {
  const clean = raw.replace(/[.,;:!?`'")\]]+$/g, "").trim()
  if (!clean || clean.includes("://") || clean.startsWith("http")) return ""
  const normRoot = repoRoot ? repoRoot.replace(/\\/g, "/").replace(/\/+$/g, "") : ""
  const slashClean = clean.replace(/\\/g, "/")
  const insideRoot = normRoot.length > 0 && (slashClean === normRoot || slashClean.startsWith(`${normRoot}/`))
  const prepared = !insideRoot && ABS_HOME_PATH_RE.test(clean)
    ? scrubPortableText(clean, { allowSecretOnly: true })
    : clean
  return normalizeRepoPath(prepared, repoRoot)
}

export function extractScopePaths(
  texts: readonly (string | null | undefined)[],
  explicitPaths: readonly string[] = [],
  repoRoot?: string,
): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const pushPath = (raw: string): void => {
    const norm = normalizeSafeScopePath(raw, repoRoot)
    if (!norm || norm === "." || seen.has(norm)) return
    seen.add(norm)
    out.push(norm)
  }

  for (const p of explicitPaths) {
    if (typeof p === "string") pushPath(p)
  }
  for (const txt of texts) {
    if (!txt) continue
    for (const m of stripSkillContentXml(txt).matchAll(PATH_TOKEN_RE)) {
      const candidate = m[1]
      if (!candidate) continue
      const brace = candidate.includes("{") && candidate.includes("}") ? /^([^{]*)\{([^}]+)\}(.*)$/.exec(candidate) : null
      if (brace) {
        for (const part of brace[2]!.split(",")) pushPath(`${brace[1]!}${part.trim()}${brace[3]!}`)
        continue
      }
      pushPath(candidate)
    }
  }
  return out.slice(0, 24)
}

export function extractDeliverableCitations(
  text: string | null | undefined,
  maxCitations = 12,
  repoRoot?: string,
): DeliverableCitation[] {
  if (!text) return []
  const out: DeliverableCitation[] = []
  const seen = new Set<string>()
  const addMatch = (rawPath: string, lineStr: string, endLineStr?: string): void => {
    if (out.length >= maxCitations || rawPath.includes("://")) return
    const normPath = normalizeSafeScopePath(rawPath, repoRoot)
    const line = Number.parseInt(lineStr, 10)
    if (!normPath || !Number.isFinite(line) || line <= 0) return
    const endLine = endLineStr ? Number.parseInt(endLineStr, 10) : null
    const citation = endLine && endLine >= line ? `${normPath}:${line}-${endLine}` : `${normPath}:${line}`
    if (seen.has(citation)) return
    seen.add(citation)
    out.push({ path: normPath, line, endLine: endLine && endLine >= line ? endLine : null, citation })
  }
  for (const m of text.matchAll(CITATION_RE)) addMatch(m[1]!, m[2]!, m[3])
  for (const m of text.matchAll(PAREN_CITATION_RE)) addMatch(m[1]!, m[2]!)
  return out
}

export function isSubagentGuardrailPrompt(text: string): boolean {
  const trimmed = text.trim()
  return SUBAGENT_PROMPT_PREFIX_RE.test(trimmed) || SUBAGENT_PROMPT_BODY_RE.test(trimmed)
}

export function isGuardrailClause(clause: string): boolean {
  return GUARDRAIL_CLAUSE_RE.test(clause)
}

export function isProfaneOrVentClause(clause: string): boolean {
  return VENT_OR_PROFANITY_CLAUSE_RE.test(clause)
}

export function extractRejectedClaims(text: string, pivotKind: PivotKind): string[] {
  const clean = scrubPortableText(stripSkillContentXml(text).trim(), { allowSecretOnly: true })
  if (!clean || isSubagentGuardrailPrompt(clean)) return []

  const clauses = clean
    .split(/(?:[.!?]+(?:\s+|$)|[\n;]+|\s+-\s+|\s+—\s+)/)
    .map((c) => c.replace(/\s+/g, " ").trim())
    .filter((c) => c.length >= 6)

  const out: string[] = []
  const seen = new Set<string>()
  for (const clause of clauses) {
    if (!REJECTED_CLAUSE_RE.test(clause)) continue
    if (isGuardrailClause(clause) || isProfaneOrVentClause(clause)) continue
    const bounded = excerptText(clause, MAX_REJECTED_CLAIM_CHARS)
    const key = bounded.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(bounded)
    if (out.length >= MAX_REJECTED_CLAIMS) break
  }

  if (pivotKind === "reject" && out.length === 0) {
    if (!isGuardrailClause(clean) && !isProfaneOrVentClause(clean)) {
      out.push(excerptText(clean, MAX_REJECTED_CLAIM_CHARS))
    }
  }
  return out
}

export function classifyTurnPivotKind(displayText: string, turnSeq: number): PivotKind {
  if (turnSeq <= 1) return "initial"
  const clean = stripSkillContentXml(displayText).trim()
  if (!clean) return "refine"
  if (isSubagentGuardrailPrompt(clean)) return "refine"
  if (STRONG_PIVOT_RE.test(clean)) return "pivot"
  if (STRONG_REJECT_RE.test(clean)) return "reject"
  if (STEER_RE.test(clean)) return "steer"
  if (APPROVE_RE.test(clean)) return "approve"
  return "refine"
}

export function classifyTurnIntentClass(opts: {
  readonly displayText: string
  readonly skillNames: readonly string[]
  readonly hasAtomicCommit?: boolean
}): IntentClass {
  if (opts.skillNames.length > 0 || opts.hasAtomicCommit) {
    return classifyWorkflowLoop({ invokedSkills: opts.skillNames, hasAtomicCommit: opts.hasAtomicCommit }).intentClass
  }
  const lower = opts.displayText.toLowerCase()
  if (/\b(?:rethink|redesign|first[- ]principles|architecture)\b/.test(lower)) return "architecture_redesign"
  if (/\b(?:audit|review|inspect|diagnose)\b/.test(lower)) return "audit_review"
  if (/\b(?:root\s+cause|why\s+it\s+fail|deep\s+debug|debug)\b/.test(lower)) return "deep_debug"
  if (/\b(?:uat|acceptance)\b/.test(lower)) return "uat_acceptance"
  if (/\b(?:commit|atomic-git-commit)\b/.test(lower)) return "atomic_commit_closure"
  if (/\b(?:verify|typecheck|prepublish|test\s+gate)\b/.test(lower)) return "verification_gate"
  if (/\b(?:spec|ticket|breakdown|slice)\b/.test(lower)) return "spec_slicing"
  if (/\b(?:refactor|cleanup)\b/.test(lower)) return "refactor"
  if (/\btriage\b/.test(lower)) return "bug_triage"
  if (/\b(?:fix|bug|regression)\b/.test(lower)) return "bug_fix"
  if (/\b(?:docs?|documentation|readme|changelog|diataxis)\b/.test(lower)) return "doc_alignment"
  if (/\b(?:orient|onboard(?:ing)?)\b/.test(lower)) return "onboarding"
  if (/\b(?:continue|resume|proceed)\b/.test(lower)) return "continuation"
  if (/\b(?:feature|new\s+capability|design)\b/.test(lower)) return "new_capability"
  return "slice_implementation"
}
