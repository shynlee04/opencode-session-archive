import {
  buildWorkflowLoopTree,
  classifyWorkflowLoop,
  createWorkflowLoopNode,
  linkPrecedingLoop,
  mintEcosystemEdgeId,
  mintTaskDispatchId,
  mintTurnAnchorId,
  normalizeRepoPath,
  toWorkflowLoopRecord,
  type ClassificationTagRecord,
  type DevelopmentStage,
  type EcosystemEdgeKind,
  type ExecutionRunRecord,
  type IntentClass,
  type PivotKind,
  type TaskDispatchRecord,
  type TurnAnchorRecord,
  type WorkflowLoopExitStatus,
  type WorkflowLoopKind,
  type WorkflowLoopNode,
  type WorkflowLoopRecord,
  type WorkflowLoopTreeNode,
} from "../../core/index.ts"
import { sha256Hex } from "../../core/crypto.ts"
import {
  asNonEmptyString,
  excerptText,
  sanitizeModelRef,
  type ObservedAttachmentRef,
  type ObservedCommandEvent,
  type ObservedTurnAnchor,
} from "./adapter-shared.ts"

export interface DistilledTurnAnchor extends ObservedTurnAnchor {
  readonly turnId: string
  readonly projectId: string | null
  readonly intentSummary: string
  readonly intentClass: IntentClass
  readonly pivotKind: PivotKind
  readonly rejectedClaims: readonly string[]
  readonly classificationTags: readonly ClassificationTagRecord[]
}

export interface DeliverableCitation {
  readonly path: string
  readonly line: number
  readonly endLine: number | null
  readonly citation: string
}

export interface ObservedTaskDispatch {
  readonly dispatchId: string
  readonly projectId: string | null
  readonly parentRunId: string
  readonly parentSessionId: string
  readonly turnSeq: number
  readonly childRunId: string | null
  readonly childSessionId: string | null
  readonly workflowLoopId: string | null
  readonly role: string
  readonly modelRef: string | null
  readonly taskTitle: string
  readonly taskPromptAnchor: string
  readonly scopePaths: readonly string[]
  readonly reportedOutcome: string
  readonly verifiedOutcome: string
  readonly commitShas: readonly string[]
  readonly deliverableCardPath: string | null
  readonly deliverableSummary: string
  readonly deliverableCitations: readonly DeliverableCitation[]
  readonly invokedSkills: readonly string[]
  readonly startedAt: number
  readonly endedAt: number | null
  readonly durationMs: number
}

export interface DistillTurnAnchorInput {
  readonly sessionId: string
  readonly runId: string
  readonly messageId: string
  readonly turnSeq: number
  readonly displayText: string
  readonly attachments: readonly ObservedAttachmentRef[]
  readonly comments: ObservedTurnAnchor["comments"]
  readonly agentNames: readonly string[]
  readonly skillNames: readonly string[]
  readonly assistantOutcomeSummary: string | null
  readonly startedAt: number
  readonly endedAt: number | null
  readonly durationMs: number
  readonly projectId?: string | null
  readonly hasAtomicCommit?: boolean
}

export interface WorkflowLoopSynthesisInput {
  readonly projectId: string
  readonly workstreamId?: string | null
  readonly rootRunId?: string | null
  readonly runs: readonly ExecutionRunRecord[]
  readonly turnAnchors: readonly DistilledTurnAnchor[]
  readonly taskDispatches: readonly ObservedTaskDispatch[]
  readonly commandEvents?: readonly ObservedCommandEvent[]
  readonly commitShas?: readonly string[]
}

export interface SynthesizedEcosystemEdge {
  readonly edge_id: string
  readonly src_id: string
  readonly dst_id: string
  readonly src_kind: string
  readonly dst_kind: string
  readonly edge_kind: EcosystemEdgeKind
  readonly src_project_id: string | null
  readonly dst_project_id: string | null
  readonly is_tunnel: 0 | 1
  readonly weight: number
  readonly confidence: number
  readonly evidence_ref: string | null
  readonly superseded_by_id: string | null
  readonly created_at: number
  readonly updated_at: number
  readonly valid_from: number
  readonly valid_to: number | null
  readonly duration_ms: number
}

export interface SynthesizedWorkflowLoopBundle {
  readonly loops: readonly WorkflowLoopRecord[]
  readonly loopNodes: readonly WorkflowLoopNode[]
  readonly loopTree: readonly WorkflowLoopTreeNode[]
  readonly classificationTags: readonly ClassificationTagRecord[]
  readonly ecosystemEdges: readonly SynthesizedEcosystemEdge[]
  readonly runToLoopId: ReadonlyMap<string, string>
  readonly turnToLoopId: ReadonlyMap<string, string>
  readonly dispatchToLoopId: ReadonlyMap<string, string>
  readonly commandToLoopId: ReadonlyMap<string, string>
}

export const MAX_TASK_PROMPT_ANCHOR_CHARS = 300
const MAX_INTENT_SUMMARY_CHARS = 240
const MAX_REJECTED_CLAIM_CHARS = 200
const MAX_REJECTED_CLAIMS = 5

const STRONG_REJECT_RE =
  /\b(?:dont\s+see\s+any\s+benefit|don't\s+see\s+any\s+benefit|do\s+not\s+see\s+any\s+benefit|no\s+use|completely\s+clueless|worse\s+than|makes?\s+no\s+senses?|revert\s+them\s+all|reject|scrap\s+this|discard\s+this|wrong\s+approach|do\s+not\s+want|don't\s+want|useless)\b/i
const STRONG_PIVOT_RE =
  /\b(?:no\s+longer|complete\s+rethinking|rethink(?:ing)?|what\s+if\s+now|not\s+enough|instead\s+of\b|switch\s+to\b|change\s+(?:direction|scope|plan|architecture)|never\s+write\s+code\s+without|pivot\b)\b/i
const STEER_RE =
  /^(?:use|switch\s+to|run\s+with|delegate\s+to|offload\s+to|export\s+this|please\s+(?:use|run|delegate|export))\b|\b(?:use\s+the\s+native|run\s+with\s+background|delegate\s+to\s+@)\b/i
const APPROVE_RE =
  /^(?:lgtm|looks?\s+good|approved?|ship\s+it|proceed|go\s+ahead|yes,?\s+(?:proceed|do\s+that|looks?\s+good)|accepted)\b/i
const REJECTED_CLAUSE_RE =
  /\b(?:no\s+use|dont\s+see\s+any\s+benefit|don't\s+see\s+any\s+benefit|do\s+not\s+see\s+any\s+benefit|completely\s+clueless|not\s+enough|no\s+longer|worse\s+than|makes?\s+no\s+senses?|revert|reject|never\s+\w+|won't\s+\w+|don't\s+\w+|do\s+not\s+\w+|useless|broken|trash)\b/i

const PATH_TOKEN_RE =
  /(?:^|[\s(`"'[,])((?:\.{1,2}\/)?(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_*.-]+(?:\{[^}\s]+\}[A-Za-z0-9_*./-]*)?|[A-Za-z0-9_.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|py|go|rs|sql|yaml|yml|toml|sh))\b/g
const CITATION_RE =
  /(?:^|[\s(`"'[,])([A-Za-z0-9_./-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|py|go|rs|sql|yaml|yml|toml|sh)):L?(\d+)(?:-L?(\d+))?(?=[\s)`"',.;:\]]|$)/g
const PAREN_CITATION_RE =
  /(?:^|[\s(`"'[,])([A-Za-z0-9_./-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|py|go|rs|sql|yaml|yml|toml|sh))\((\d+),\s*\d+\)/g

export function stripSkillContentXml(rawText: string): string {
  return rawText.replace(/<skill_content\b[^>]*>[\s\S]*?<\/skill_content>/gi, "").trim()
}

export function distillPromptAnchor(rawPrompt: string | null | undefined, maxChars = MAX_TASK_PROMPT_ANCHOR_CHARS): string {
  const cap = Math.max(16, Math.min(MAX_TASK_PROMPT_ANCHOR_CHARS, Math.trunc(maxChars)))
  if (!rawPrompt) return ""
  const stripped = stripSkillContentXml(rawPrompt).replace(/\s+/g, " ").trim()
  if (!stripped) return ""
  return stripped.length <= cap ? stripped : `${stripped.slice(0, cap - 3).trimEnd()}...`
}

export function extractScopePaths(
  texts: readonly (string | null | undefined)[],
  explicitPaths: readonly string[] = [],
  repoRoot?: string,
): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const pushPath = (raw: string): void => {
    const clean = raw.replace(/[.,;:!?`'")\]]+$/g, "").trim()
    if (!clean || clean.includes("://") || clean.startsWith("http")) return
    const norm = normalizeRepoPath(clean, repoRoot)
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
    const normPath = normalizeRepoPath(rawPath, repoRoot)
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

export function extractRejectedClaims(text: string, pivotKind: PivotKind): string[] {
  const clean = stripSkillContentXml(text).trim()
  if (!clean) return []
  const clauses = clean
    .split(/(?:[.!?\n;]+|\s+-\s+|\s+—\s+)/)
    .map((c) => c.replace(/\s+/g, " ").trim())
    .filter((c) => c.length >= 6)

  const out: string[] = []
  const seen = new Set<string>()
  for (const clause of clauses) {
    if (!REJECTED_CLAUSE_RE.test(clause)) continue
    const bounded = excerptText(clause, MAX_REJECTED_CLAIM_CHARS)
    const key = bounded.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(bounded)
    if (out.length >= MAX_REJECTED_CLAIMS) break
  }
  if (pivotKind === "reject" && out.length === 0) out.push(excerptText(clean, MAX_REJECTED_CLAIM_CHARS))
  return out
}

export function classifyTurnPivotKind(displayText: string, turnSeq: number): PivotKind {
  if (turnSeq <= 1) return "initial"
  const clean = stripSkillContentXml(displayText).trim()
  if (!clean) return "refine"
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
  if (/\b(?:orient|onboard|docs?\b)\b/.test(lower)) return "onboarding"
  if (/\b(?:continue|resume|proceed)\b/.test(lower)) return "continuation"
  if (/\b(?:feature|new\s+capability|design)\b/.test(lower)) return "new_capability"
  return "slice_implementation"
}

export function distillTurnAnchor(input: DistillTurnAnchorInput): DistilledTurnAnchor {
  const cleanText = stripSkillContentXml(input.displayText).replace(/^Attached file:\s*`[^`]+`\s*$/gim, "").trim()
  const effectiveText = cleanText || stripSkillContentXml(input.displayText)
  const intentSummary = excerptText(effectiveText || `Turn ${input.turnSeq}`, MAX_INTENT_SUMMARY_CHARS)
  const pivotKind = classifyTurnPivotKind(effectiveText, input.turnSeq)
  const rejectedClaims = extractRejectedClaims(effectiveText, pivotKind)
  const intentClass = classifyTurnIntentClass({
    displayText: effectiveText,
    skillNames: input.skillNames,
    hasAtomicCommit: input.hasAtomicCommit,
  })
  const turnId = mintTurnAnchorId(sha256Hex(`${input.runId}|${input.turnSeq}|${input.messageId}`).slice(0, 12))

  const classificationTags: ClassificationTagRecord[] = []
  if (input.projectId) {
    for (const skillName of input.skillNames) {
      classificationTags.push({
        project_id: input.projectId,
        entity_kind: "turn_anchor",
        entity_id: turnId,
        tag_namespace: "skill",
        tag_value: skillName,
        source: "host_metadata",
        applied_at: input.startedAt,
        valid_to: null,
        duration_ms: input.durationMs,
      })
    }
    for (const agentName of input.agentNames) {
      classificationTags.push({
        project_id: input.projectId,
        entity_kind: "turn_anchor",
        entity_id: turnId,
        tag_namespace: "actor_role",
        tag_value: agentName,
        source: "host_metadata",
        applied_at: input.startedAt,
        valid_to: null,
        duration_ms: input.durationMs,
      })
    }
  }

  return {
    sessionId: input.sessionId,
    runId: input.runId,
    messageId: input.messageId,
    turnSeq: input.turnSeq,
    displayText: effectiveText,
    attachments: input.attachments,
    comments: input.comments,
    agentNames: input.agentNames,
    skillNames: input.skillNames,
    assistantOutcomeSummary: input.assistantOutcomeSummary,
    startedAt: input.startedAt,
    endedAt: input.endedAt,
    durationMs: input.durationMs,
    turnId,
    projectId: input.projectId ?? null,
    intentSummary,
    intentClass,
    pivotKind,
    rejectedClaims,
    classificationTags,
  }
}

export function toTurnAnchorRecord(
  turn: DistilledTurnAnchor,
  projectId: string,
  workflowLoopId: string | null = null,
): TurnAnchorRecord {
  return {
    turn_id: turn.turnId,
    run_id: turn.runId,
    project_id: projectId,
    workflow_loop_id: workflowLoopId,
    turn_seq: turn.turnSeq,
    pivot_kind: turn.pivotKind,
    intent_class: turn.intentClass,
    intent_summary: turn.intentSummary,
    rejected_claims_json: JSON.stringify(turn.rejectedClaims),
    attachment_refs_json: JSON.stringify(turn.attachments),
    assistant_outcome_summary: turn.assistantOutcomeSummary ?? "",
    started_at: turn.startedAt,
    ended_at: turn.endedAt,
    duration_ms: turn.durationMs,
  }
}

export function toTaskDispatchRecord(
  dispatch: ObservedTaskDispatch,
  projectId: string,
  workflowLoopId: string | null = dispatch.workflowLoopId,
): TaskDispatchRecord {
  return {
    dispatch_id: dispatch.dispatchId,
    project_id: projectId,
    parent_run_id: dispatch.parentRunId,
    turn_seq: dispatch.turnSeq,
    child_run_id: dispatch.childRunId,
    workflow_loop_id: workflowLoopId,
    role: dispatch.role,
    model_ref: sanitizeModelRef(dispatch.modelRef),
    task_title: dispatch.taskTitle,
    task_prompt_anchor: distillPromptAnchor(dispatch.taskPromptAnchor, MAX_TASK_PROMPT_ANCHOR_CHARS),
    scope_paths_json: JSON.stringify(dispatch.scopePaths),
    reported_outcome: dispatch.reportedOutcome,
    verified_outcome: dispatch.verifiedOutcome,
    commit_shas_json: JSON.stringify(dispatch.commitShas),
    deliverable_card_path: dispatch.deliverableCardPath,
    started_at: dispatch.startedAt,
    ended_at: dispatch.endedAt,
    duration_ms: dispatch.durationMs,
  }
}

export function mintDeterministicDispatchId(parentRunId: string, turnSeq: number, key: string): string {
  return mintTaskDispatchId(sha256Hex(`${parentRunId}|${turnSeq}|${key}`).slice(0, 12))
}

type MesoBucket = "discovery" | "research" | "design" | "spec" | "implement" | "verify" | "uat"

interface PhaseClassification {
  readonly mesoBucket: MesoBucket
  readonly microKind: WorkflowLoopKind | null
  readonly loopKind: WorkflowLoopKind
  readonly stage: DevelopmentStage
  readonly intentClass: IntentClass
  readonly actorRole: string
}

const MESO_META: Readonly<Record<MesoBucket, { readonly loopKind: WorkflowLoopKind; readonly stage: DevelopmentStage }>> = {
  discovery: { loopKind: "discovery", stage: "design" },
  research: { loopKind: "research", stage: "research" },
  design: { loopKind: "design", stage: "design" },
  spec: { loopKind: "spec", stage: "spec" },
  implement: { loopKind: "implement", stage: "implement" },
  verify: { loopKind: "verify", stage: "verify" },
  uat: { loopKind: "uat", stage: "uat" },
}

function classifyStructuredPrefix(title: string): PhaseClassification | null {
  const t = title.trim()
  if (/^R\d+[a-z]?(?:[:\s-]|$)/i.test(t)) {
    return { mesoBucket: "research", microKind: null, loopKind: "research", stage: "research", intentClass: "new_capability", actorRole: "researcher" }
  }
  if (/^P\d+[a-z]?(?:[:\s-]|$)/i.test(t)) {
    return { mesoBucket: "design", microKind: null, loopKind: "design", stage: "design", intentClass: "architecture_redesign", actorRole: "planner" }
  }
  if (/^Rev[-_]/i.test(t)) {
    return { mesoBucket: "implement", microKind: "review_remediate", loopKind: "review_remediate", stage: "review", intentClass: "audit_review", actorRole: "reviewer" }
  }
  if (/^[A-Za-z0-9]+-Fix(?:[:\s-]|$)/i.test(t)) {
    return { mesoBucket: "implement", microKind: "review_remediate", loopKind: "review_remediate", stage: "remediate", intentClass: "slice_implementation", actorRole: "executor" }
  }
  if (/^W\d+[A-Z]?(?:[:\s-]|$)/i.test(t)) {
    return { mesoBucket: "implement", microKind: "tdd", loopKind: "implement", stage: "implement", intentClass: "slice_implementation", actorRole: "executor" }
  }
  return null
}

function classifyDispatchPhase(dispatch: ObservedTaskDispatch, childRun?: ExecutionRunRecord): PhaseClassification {
  const roleLower = (asNonEmptyString(dispatch.role) ?? childRun?.role ?? "executor").toLowerCase()
  const prefixClass = classifyStructuredPrefix(dispatch.taskTitle)

  if (dispatch.invokedSkills.length > 0) {
    const sk = classifyWorkflowLoop({ invokedSkills: dispatch.invokedSkills, hasParentRun: true })
    const mesoBucket: MesoBucket =
      sk.loopKind === "research" ? "research"
        : sk.loopKind === "design" || sk.loopKind === "breakdown" ? "design"
          : sk.loopKind === "spec" || sk.loopKind === "ticket_sync" ? "spec"
            : sk.loopKind === "discovery" || sk.loopKind === "triage" ? "discovery"
              : sk.loopKind === "uat" ? "uat"
                : sk.loopKind === "verify" ? "verify"
                  : "implement"
    if (prefixClass) {
      return {
        mesoBucket: prefixClass.mesoBucket,
        microKind: prefixClass.microKind ?? (sk.loopKind === "commit" ? "commit" : null),
        loopKind: sk.loopKind,
        stage: prefixClass.stage,
        intentClass: sk.intentClass,
        actorRole: dispatch.role || prefixClass.actorRole,
      }
    }
    const microKind: WorkflowLoopKind | null =
      sk.loopKind === "tdd" || sk.loopKind === "review_remediate" || sk.loopKind === "debug" || sk.loopKind === "commit"
        ? sk.loopKind
        : null
    return { mesoBucket, microKind, loopKind: sk.loopKind, stage: sk.stage, intentClass: sk.intentClass, actorRole: dispatch.role || sk.actorRoles[0] || "executor" }
  }

  if (prefixClass) return { ...prefixClass, actorRole: dispatch.role || prefixClass.actorRole }
  if (roleLower.includes("research")) return { mesoBucket: "research", microKind: null, loopKind: "research", stage: "research", intentClass: "new_capability", actorRole: dispatch.role }
  if (roleLower.includes("plan") || roleLower.includes("architect") || roleLower.includes("interview")) {
    return { mesoBucket: "design", microKind: null, loopKind: "design", stage: "design", intentClass: "architecture_redesign", actorRole: dispatch.role }
  }
  if (roleLower.includes("review") || roleLower.includes("judge")) {
    return { mesoBucket: "implement", microKind: "review_remediate", loopKind: "review_remediate", stage: "review", intentClass: "audit_review", actorRole: dispatch.role }
  }
  if (roleLower.includes("verif")) {
    return { mesoBucket: "verify", microKind: null, loopKind: "verify", stage: "verify", intentClass: "verification_gate", actorRole: dispatch.role }
  }
  return { mesoBucket: "implement", microKind: "tdd", loopKind: "implement", stage: "implement", intentClass: "slice_implementation", actorRole: dispatch.role || "executor" }
}

function makeLoopEdge(
  projectId: string,
  srcId: string,
  dstId: string,
  dstKind: string,
  edgeKind: EcosystemEdgeKind,
  evidenceRef: string | null,
  timestamp: number,
  durationMs: number,
): SynthesizedEcosystemEdge {
  return {
    edge_id: mintEcosystemEdgeId(sha256Hex(`${srcId}|${dstId}|${edgeKind}`).slice(0, 12)),
    src_id: srcId,
    dst_id: dstId,
    src_kind: "workflow_loop",
    dst_kind: dstKind,
    edge_kind: edgeKind,
    src_project_id: projectId,
    dst_project_id: projectId,
    is_tunnel: 0,
    weight: 1.0,
    confidence: 1.0,
    evidence_ref: evidenceRef,
    superseded_by_id: null,
    created_at: timestamp,
    updated_at: timestamp,
    valid_from: timestamp,
    valid_to: null,
    duration_ms: durationMs,
  }
}

function collectLoopTags(
  projectId: string,
  loopId: string,
  actorRoles: Iterable<string>,
  skills: Iterable<string>,
  extraLoopTags: Iterable<string>,
  appliedAt: number,
  durationMs: number,
): ClassificationTagRecord[] {
  const tags: ClassificationTagRecord[] = []
  const seen = new Set<string>()
  const pushTag = (ns: ClassificationTagRecord["tag_namespace"], val: string, source: string): void => {
    const clean = val.trim()
    if (!clean) return
    const key = `${ns}\0${clean}`
    if (seen.has(key)) return
    seen.add(key)
    tags.push({
      project_id: projectId,
      entity_kind: "workflow_loop",
      entity_id: loopId,
      tag_namespace: ns,
      tag_value: clean,
      source,
      applied_at: appliedAt,
      valid_to: null,
      duration_ms: durationMs,
    })
  }
  for (const role of actorRoles) pushTag("actor_role", role, "structural_dispatch")
  for (const skill of skills) pushTag("skill", skill, "host_metadata")
  for (const lt of extraLoopTags) pushTag("loop_tag", lt, "loop_synthesizer")
  return tags
}

export function synthesizeWorkflowLoops(input: WorkflowLoopSynthesisInput): SynthesizedWorkflowLoopBundle {
  const projectId = input.projectId
  const workstreamId = input.workstreamId ?? null
  const runsById = new Map(input.runs.map((r) => [r.run_id, r]))
  const rootRun =
    (input.rootRunId ? runsById.get(input.rootRunId) : undefined) ??
    input.runs.find((r) => r.parent_run_id === null) ??
    input.runs[0] ??
    null
  const rootRunId = rootRun?.run_id ?? input.rootRunId ?? null
  const childRuns = rootRun ? input.runs.filter((r) => r.run_id !== rootRun.run_id) : [...input.runs]
  const commitShas = input.commitShas ?? []
  const commandEvents = input.commandEvents ?? []

  const allSkills: string[] = []
  for (const t of input.turnAnchors) {
    for (const s of t.skillNames) if (!allSkills.includes(s)) allSkills.push(s)
  }
  for (const d of input.taskDispatches) {
    for (const s of d.invokedSkills) if (!allSkills.includes(s)) allSkills.push(s)
  }

  const allStarts = [
    ...(rootRun ? [rootRun.started_at] : []),
    ...input.turnAnchors.map((t) => t.startedAt),
    ...input.taskDispatches.map((d) => d.startedAt),
    ...commandEvents.map((c) => c.startedAt),
  ]
  const allEnds = [
    ...(rootRun ? [rootRun.last_active_at] : []),
    ...input.turnAnchors.map((t) => t.endedAt ?? t.startedAt),
    ...input.taskDispatches.map((d) => d.endedAt ?? d.startedAt),
    ...commandEvents.map((c) => c.completedAt),
  ]
  const macroStart = allStarts.length > 0 ? Math.min(...allStarts) : 0
  const macroEndRaw = allEnds.length > 0 ? Math.max(...allEnds) : null
  const isRootActive =
    rootRun && (rootRun.status === "running" || rootRun.status === "waiting_human" || rootRun.status === "compacting")
  const macroEnd = isRootActive ? null : macroEndRaw

  const rootHostType =
    rootRun && rootRun.mode !== "interactive" && rootRun.mode !== "subagent" ? rootRun.mode : null
  const macroClass = classifyWorkflowLoop({
    hostTypeName: rootHostType,
    driver: rootRun?.driver ?? null,
    subagentCount: Math.max(childRuns.length, input.taskDispatches.length),
    dispatchFanOut: input.taskDispatches.length,
    invokedSkills: allSkills,
    hasAtomicCommit: commitShas.length > 0,
    hasVerificationReceipt: commandEvents.length > 0,
    isHeadless: rootRun?.mode === "headless",
  })

  const hasRejectedTurn = input.turnAnchors.some((t) => t.pivotKind === "reject")
  const macroLoopKind: WorkflowLoopKind =
    input.taskDispatches.length > 0 || commitShas.length > 0 ? "delivery" : macroClass.loopKind
  const macroExitGate: WorkflowLoopExitStatus =
    rootRun?.status === "failed"
      ? "failed"
      : isRootActive
        ? "open"
        : hasRejectedTurn && commitShas.length === 0 && input.taskDispatches.every((d) => d.verifiedOutcome !== "pass")
          ? "changes_requested"
          : macroEnd !== null
            ? "passed"
            : "open"

  const macroNode = createWorkflowLoopNode({
    projectId,
    workstreamId,
    primaryRunId: rootRunId,
    iterationSeq: 1,
    loopKind: macroLoopKind,
    orchestrationPattern: macroClass.orchestrationPattern,
    intentClass: macroClass.intentClass,
    stage: commitShas.length > 0 ? "commit" : macroClass.stage,
    primaryActorRole: rootRun?.role ?? "orchestrator",
    preflightGateStatus: "none",
    exitGateStatus: macroExitGate,
    startedAt: macroStart,
    endedAt: macroEnd,
  })

  const allNodes: WorkflowLoopNode[] = [macroNode]
  const classificationTags: ClassificationTagRecord[] = []
  const ecosystemEdges: SynthesizedEcosystemEdge[] = []
  const runToLoopId = new Map<string, string>()
  const turnToLoopId = new Map<string, string>()
  const dispatchToLoopId = new Map<string, string>()
  const commandToLoopId = new Map<string, string>()
  if (rootRunId) runToLoopId.set(rootRunId, macroNode.workflowLoopId)

  const macroActorRoles = new Set<string>([macroNode.primaryActorRole, ...input.taskDispatches.map((d) => d.role)])
  classificationTags.push(
    ...collectLoopTags(projectId, macroNode.workflowLoopId, macroActorRoles, allSkills, hasRejectedTurn ? ["rejected_premise"] : [], macroNode.startedAt, macroNode.durationMs),
  )

  const sortedDispatches = [...input.taskDispatches].sort(
    (a, b) => a.startedAt - b.startedAt || a.turnSeq - b.turnSeq || a.dispatchId.localeCompare(b.dispatchId),
  )

  interface MesoGroup {
    readonly bucket: MesoBucket
    readonly dispatches: Array<{ readonly dispatch: ObservedTaskDispatch; readonly cls: PhaseClassification }>
    readonly turns: DistilledTurnAnchor[]
    readonly commands: ObservedCommandEvent[]
  }
  const mesoGroups: MesoGroup[] = []
  const groupByBucket = new Map<MesoBucket, MesoGroup>()
  const ensureGroup = (bucket: MesoBucket): MesoGroup => {
    let g = groupByBucket.get(bucket)
    if (!g) {
      g = { bucket, dispatches: [], turns: [], commands: [] }
      groupByBucket.set(bucket, g)
      mesoGroups.push(g)
    }
    return g
  }

  const dispatchedTurnSeqs = new Set<number>()
  for (const d of sortedDispatches) {
    const cls = classifyDispatchPhase(d, d.childRunId ? runsById.get(d.childRunId) : undefined)
    ensureGroup(cls.mesoBucket).dispatches.push({ dispatch: d, cls })
    dispatchedTurnSeqs.add(d.turnSeq)
  }

  for (const t of input.turnAnchors) {
    if (dispatchedTurnSeqs.has(t.turnSeq) && t.pivotKind !== "reject") {
      const firstMatch = mesoGroups.find((g) => g.dispatches.some((x) => x.dispatch.turnSeq === t.turnSeq))
      if (firstMatch) {
        firstMatch.turns.push(t)
        continue
      }
    }
    if (t.pivotKind === "reject" || t.pivotKind === "pivot") {
      ensureGroup("discovery").turns.push(t)
    } else if (mesoGroups.length > 0 && t.turnSeq > 1) {
      mesoGroups[mesoGroups.length - 1]!.turns.push(t)
    } else if (mesoGroups.length === 0 && input.turnAnchors.length > 1) {
      ensureGroup(t.intentClass === "audit_review" || t.intentClass === "onboarding" ? "research" : "discovery").turns.push(t)
    }
  }

  if (commandEvents.length > 0 && mesoGroups.length > 0) {
    const targetGroup = groupByBucket.get("implement") ?? groupByBucket.get("verify") ?? mesoGroups[mesoGroups.length - 1]!
    targetGroup.commands.push(...commandEvents)
  }

  let prevMeso: WorkflowLoopNode | null = null
  for (let mIdx = 0; mIdx < mesoGroups.length; mIdx += 1) {
    const group = mesoGroups[mIdx]!
    const gStarts = [
      ...group.dispatches.map((x) => x.dispatch.startedAt),
      ...group.turns.map((t) => t.startedAt),
      ...group.commands.map((c) => c.startedAt),
    ]
    const gEnds = [
      ...group.dispatches.map((x) => x.dispatch.endedAt ?? x.dispatch.startedAt),
      ...group.turns.map((t) => t.endedAt ?? t.startedAt),
      ...group.commands.map((c) => c.completedAt),
    ]
    const groupSkills = new Set<string>()
    const groupActors = new Set<string>()
    for (const x of group.dispatches) {
      groupActors.add(x.cls.actorRole)
      for (const sk of x.dispatch.invokedSkills) groupSkills.add(sk)
    }
    for (const t of group.turns) {
      for (const sk of t.skillNames) groupSkills.add(sk)
      for (const ag of t.agentNames) groupActors.add(ag)
    }

    const meta = MESO_META[group.bucket]
    const mesoPattern = classifyWorkflowLoop({
      hostTypeName: rootHostType,
      dispatchFanOut: group.dispatches.length,
      subagentCount: group.dispatches.length,
      invokedSkills: [...groupSkills],
    }).orchestrationPattern
    const groupHasReject = group.turns.some((t) => t.pivotKind === "reject")
    const mesoExit: WorkflowLoopExitStatus = groupHasReject
      ? "changes_requested"
      : group.dispatches.some((x) => x.dispatch.verifiedOutcome === "failed")
        ? "failed"
        : group.dispatches.some((x) => x.dispatch.reportedOutcome === "running")
          ? "open"
          : "passed"

    let mesoNode = createWorkflowLoopNode({
      projectId,
      workstreamId,
      primaryRunId: rootRunId,
      parentLoop: macroNode,
      iterationSeq: mIdx + 1,
      loopKind: meta.loopKind,
      orchestrationPattern: mesoPattern,
      intentClass: group.turns[0]?.intentClass ?? group.dispatches[0]?.cls.intentClass ?? macroClass.intentClass,
      stage: meta.stage,
      primaryActorRole: [...groupActors][0] ?? "orchestrator",
      preflightGateStatus: prevMeso ? (prevMeso.exitGateStatus === "passed" ? "passed" : "pending") : "none",
      exitGateStatus: mesoExit,
      startedAt: gStarts.length > 0 ? Math.min(...gStarts) : macroStart,
      endedAt: gEnds.length > 0 ? Math.max(...gEnds) : null,
    })
    if (prevMeso) {
      mesoNode = linkPrecedingLoop(mesoNode, prevMeso.workflowLoopId)
      ecosystemEdges.push(makeLoopEdge(projectId, prevMeso.workflowLoopId, mesoNode.workflowLoopId, "workflow_loop", "precedes_loop", null, mesoNode.startedAt, mesoNode.durationMs))
    }
    allNodes.push(mesoNode)
    prevMeso = mesoNode

    classificationTags.push(
      ...collectLoopTags(projectId, mesoNode.workflowLoopId, groupActors, groupSkills, groupHasReject ? ["rejected_premise"] : [], mesoNode.startedAt, mesoNode.durationMs),
    )
    for (const t of group.turns) turnToLoopId.set(t.turnId, mesoNode.workflowLoopId)

    if (group.bucket === "implement") {
      const tddDispatches = group.dispatches.filter((x) => x.cls.microKind === "tdd" || (x.cls.microKind === null && x.cls.loopKind === "implement"))
      const revDispatches = group.dispatches.filter((x) => x.cls.microKind === "review_remediate")
      const debugDispatches = group.dispatches.filter((x) => x.cls.microKind === "debug")
      const commitDispatches = group.dispatches.filter((x) => x.cls.microKind === "commit")

      const microSpecs: Array<{
        readonly loopKind: WorkflowLoopKind
        readonly stage: DevelopmentStage
        readonly intentClass: IntentClass
        readonly dispatches: typeof group.dispatches
        readonly cmds: ObservedCommandEvent[]
        readonly actorRole: string
      }> = []
      if (tddDispatches.length > 0 || group.commands.some((c) => c.receiptScope === "suite_test" || c.receiptScope === "targeted_test")) {
        microSpecs.push({ loopKind: "tdd", stage: "implement", intentClass: "slice_implementation", dispatches: tddDispatches, cmds: group.commands.filter((c) => c.receiptScope === "suite_test" || c.receiptScope === "targeted_test"), actorRole: "executor" })
      }
      if (debugDispatches.length > 0) {
        microSpecs.push({ loopKind: "debug", stage: "implement", intentClass: "deep_debug", dispatches: debugDispatches, cmds: [], actorRole: "researcher" })
      }
      if (revDispatches.length > 0) {
        microSpecs.push({ loopKind: "review_remediate", stage: "review", intentClass: "audit_review", dispatches: revDispatches, cmds: [], actorRole: "reviewer" })
      }
      if (commitDispatches.length > 0 || commitShas.length > 0 || allSkills.includes("atomic-git-commit")) {
        microSpecs.push({ loopKind: "commit", stage: "commit", intentClass: "atomic_commit_closure", dispatches: commitDispatches, cmds: group.commands.filter((c) => c.receiptScope === "full_gate" || c.receiptScope === "typecheck" || c.receiptScope === "lint"), actorRole: "executor" })
      }

      let prevMicro: WorkflowLoopNode | null = null
      for (let k = 0; k < microSpecs.length; k += 1) {
        const spec = microSpecs[k]!
        const mStarts = [...spec.dispatches.map((x) => x.dispatch.startedAt), ...spec.cmds.map((c) => c.startedAt)]
        const mEnds = [...spec.dispatches.map((x) => x.dispatch.endedAt ?? x.dispatch.startedAt), ...spec.cmds.map((c) => c.completedAt)]
        const microSkills = new Set<string>()
        const microActors = new Set<string>([spec.actorRole])
        for (const x of spec.dispatches) {
          microActors.add(x.cls.actorRole)
          for (const sk of x.dispatch.invokedSkills) microSkills.add(sk)
        }
        if (spec.loopKind === "commit" && allSkills.includes("atomic-git-commit")) microSkills.add("atomic-git-commit")

        const microPattern = classifyWorkflowLoop({
          dispatchFanOut: spec.dispatches.length,
          subagentCount: spec.dispatches.length,
          invokedSkills: [...microSkills],
          hasAtomicCommit: spec.loopKind === "commit",
        }).orchestrationPattern
        const microFailed =
          spec.cmds.some((c) => c.outcome !== "pass") &&
          !spec.cmds.some((c) => c.outcome === "pass" && c.completedAt >= Math.max(...spec.cmds.map((x) => x.completedAt)))

        let microNode = createWorkflowLoopNode({
          projectId,
          workstreamId,
          primaryRunId: rootRunId,
          parentLoop: mesoNode,
          iterationSeq: k + 1,
          loopKind: spec.loopKind,
          orchestrationPattern: microPattern,
          intentClass: spec.intentClass,
          stage: spec.stage,
          primaryActorRole: [...microActors][0] ?? spec.actorRole,
          preflightGateStatus: prevMicro ? "passed" : "none",
          exitGateStatus: microFailed ? "failed" : "passed",
          startedAt: mStarts.length > 0 ? Math.min(...mStarts) : mesoNode.startedAt,
          endedAt: mEnds.length > 0 ? Math.max(...mEnds) : mesoNode.endedAt,
        })
        if (prevMicro) {
          microNode = linkPrecedingLoop(microNode, prevMicro.workflowLoopId)
          ecosystemEdges.push(makeLoopEdge(projectId, prevMicro.workflowLoopId, microNode.workflowLoopId, "workflow_loop", "precedes_loop", null, microNode.startedAt, microNode.durationMs))
        }
        allNodes.push(microNode)
        prevMicro = microNode

        classificationTags.push(
          ...collectLoopTags(projectId, microNode.workflowLoopId, microActors, microSkills, [], microNode.startedAt, microNode.durationMs),
        )
        for (const x of spec.dispatches) {
          dispatchToLoopId.set(x.dispatch.dispatchId, microNode.workflowLoopId)
          if (x.dispatch.childRunId) runToLoopId.set(x.dispatch.childRunId, microNode.workflowLoopId)
        }
        for (const c of spec.cmds) {
          commandToLoopId.set(c.eventId, microNode.workflowLoopId)
          ecosystemEdges.push(makeLoopEdge(projectId, microNode.workflowLoopId, c.eventId, "verification_receipt", "gated_by_receipt", c.rawSourceRef, c.completedAt, c.durationMs))
        }
      }
    }

    for (const x of group.dispatches) {
      if (!dispatchToLoopId.has(x.dispatch.dispatchId)) dispatchToLoopId.set(x.dispatch.dispatchId, mesoNode.workflowLoopId)
      if (x.dispatch.childRunId && !runToLoopId.has(x.dispatch.childRunId)) runToLoopId.set(x.dispatch.childRunId, mesoNode.workflowLoopId)
    }
    for (const c of group.commands) {
      if (!commandToLoopId.has(c.eventId)) commandToLoopId.set(c.eventId, mesoNode.workflowLoopId)
    }
  }

  for (const t of input.turnAnchors) if (!turnToLoopId.has(t.turnId)) turnToLoopId.set(t.turnId, macroNode.workflowLoopId)
  for (const d of input.taskDispatches) {
    if (!dispatchToLoopId.has(d.dispatchId)) dispatchToLoopId.set(d.dispatchId, macroNode.workflowLoopId)
    if (d.childRunId && !runToLoopId.has(d.childRunId)) runToLoopId.set(d.childRunId, macroNode.workflowLoopId)
  }
  for (const c of commandEvents) if (!commandToLoopId.has(c.eventId)) commandToLoopId.set(c.eventId, macroNode.workflowLoopId)

  const loopTree = buildWorkflowLoopTree(allNodes)
  const orderedNodes = [...allNodes].sort((a, b) => a.depth - b.depth || a.iterationSeq - b.iterationSeq || a.startedAt - b.startedAt)
  const preflightEvidenceByLoop = new Map<string, string>()
  for (const t of input.turnAnchors) {
    const lid = turnToLoopId.get(t.turnId)
    if (lid && t.pivotKind === "reject") {
      preflightEvidenceByLoop.set(lid, JSON.stringify({ rejectedTurnSeq: t.turnSeq, rejectedClaims: t.rejectedClaims }))
    }
  }

  return {
    loops: orderedNodes.map((n) => toWorkflowLoopRecord(n, preflightEvidenceByLoop.get(n.workflowLoopId) ?? "{}")),
    loopNodes: orderedNodes,
    loopTree,
    classificationTags,
    ecosystemEdges,
    runToLoopId,
    turnToLoopId,
    dispatchToLoopId,
    commandToLoopId,
  }
}
