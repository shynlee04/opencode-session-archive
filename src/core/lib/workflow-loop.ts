import { mintWorkflowLoopId } from "./ids.ts"
import type {
  ConflictVerdict,
  DevelopmentStage,
  IntentClass,
  MultiFactorStalenessVerdict,
  OrchestrationPattern,
  WorkflowLoopExitStatus,
  WorkflowLoopKind,
  WorkflowLoopPreflightStatus,
  WorkflowLoopRecord,
} from "./types.ts"

export interface StructuralLoopSignalInput {
  readonly title?: string | null
  readonly hostTypeName?: string | null
  readonly driver?: string | null
  readonly subagentCount?: number
  readonly dispatchFanOut?: number
  readonly hasParentRun?: boolean
  readonly isHeadless?: boolean
  readonly invokedSkills?: readonly string[]
}

export interface ClassifyWorkflowLoopInput extends StructuralLoopSignalInput {
  readonly explicitLoopKind?: WorkflowLoopKind
  readonly explicitStage?: DevelopmentStage
  readonly explicitIntentClass?: IntentClass
  readonly hasAtomicCommit?: boolean
  readonly hasVerificationReceipt?: boolean
  readonly isUatGate?: boolean
  readonly isContinuation?: boolean
}

export interface WorkflowLoopClassification {
  readonly loopKind: WorkflowLoopKind
  readonly orchestrationPattern: OrchestrationPattern
  readonly intentClass: IntentClass
  readonly stage: DevelopmentStage
  readonly actorRoles: readonly string[]
}

export interface WorkflowLoopNode {
  readonly workflowLoopId: string
  readonly parentLoopId: string | null
  readonly rootLoopId: string
  readonly precedingLoopId: string | null
  readonly depth: 0 | 1 | 2
  readonly iterationSeq: number
  readonly projectId: string
  readonly workstreamId: string | null
  readonly primaryRunId: string | null
  readonly loopKind: WorkflowLoopKind
  readonly orchestrationPattern: OrchestrationPattern
  readonly intentClass: IntentClass
  readonly stage: DevelopmentStage
  readonly primaryActorRole: string
  readonly preflightGateStatus: WorkflowLoopPreflightStatus
  readonly exitGateStatus: WorkflowLoopExitStatus
  readonly nextRecommendedLoopKind: WorkflowLoopKind | null
  readonly nextContinuationTarget: string | null
  readonly stalenessVerdict: MultiFactorStalenessVerdict
  readonly conflictState: ConflictVerdict
  readonly startedAt: number
  readonly endedAt: number | null
  readonly durationMs: number
  readonly updatedAt: number
}

export interface CreateWorkflowLoopNodeInput {
  readonly workflowLoopId?: string
  readonly projectId: string
  readonly workstreamId?: string | null
  readonly primaryRunId?: string | null
  readonly parentLoop?: Pick<WorkflowLoopNode, "workflowLoopId" | "rootLoopId" | "depth"> | null
  readonly precedingLoopId?: string | null
  readonly iterationSeq?: number
  readonly loopKind: WorkflowLoopKind
  readonly orchestrationPattern: OrchestrationPattern
  readonly intentClass: IntentClass
  readonly stage: DevelopmentStage
  readonly primaryActorRole?: string
  readonly preflightGateStatus?: WorkflowLoopPreflightStatus
  readonly exitGateStatus?: WorkflowLoopExitStatus
  readonly nextRecommendedLoopKind?: WorkflowLoopKind | null
  readonly nextContinuationTarget?: string | null
  readonly stalenessVerdict?: MultiFactorStalenessVerdict
  readonly conflictState?: ConflictVerdict
  readonly startedAt: number
  readonly endedAt?: number | null
  readonly updatedAt?: number
}

export interface WorkflowLoopTreeNode {
  readonly node: WorkflowLoopNode
  readonly children: readonly WorkflowLoopTreeNode[]
}

const HOST_PATTERN_MAP: Readonly<Record<string, OrchestrationPattern>> = {
  teamwork: "teamwork",
  boost: "boost",
  swarm: "swarm",
  workflow: "workflow",
  "run-workflow": "workflow",
  run_workflow: "workflow",
  headless: "headless",
  subagent: "subagent",
  interactive: "interactive",
}

const SKILL_PATTERN_MAP: Readonly<Record<string, OrchestrationPattern>> = {
  teamwork: "teamwork",
  boost: "boost",
  swarm: "swarm",
  "run-workflow": "workflow",
  workflow: "workflow",
}

interface SkillClassificationRule {
  readonly priority: number
  readonly loopKind: WorkflowLoopKind
  readonly stage: DevelopmentStage
  readonly intentClass: IntentClass
  readonly actorRole: string
}

const SKILL_LOOP_RULES: Readonly<Record<string, SkillClassificationRule>> = {
  tdd: {
    priority: 90,
    loopKind: "tdd",
    stage: "implement",
    intentClass: "slice_implementation",
    actorRole: "executor",
  },
  "tdd-bug-fix": {
    priority: 92,
    loopKind: "tdd",
    stage: "implement",
    intentClass: "bug_fix",
    actorRole: "executor",
  },
  "diagnosing-bugs": {
    priority: 95,
    loopKind: "debug",
    stage: "implement",
    intentClass: "deep_debug",
    actorRole: "researcher",
  },
  "atomic-git-commit": {
    priority: 88,
    loopKind: "commit",
    stage: "commit",
    intentClass: "atomic_commit_closure",
    actorRole: "executor",
  },
  "verify-work": {
    priority: 86,
    loopKind: "verify",
    stage: "verify",
    intentClass: "verification_gate",
    actorRole: "verifier",
  },
  "code-review": {
    priority: 84,
    loopKind: "review_remediate",
    stage: "review",
    intentClass: "audit_review",
    actorRole: "reviewer",
  },
  "code-review-and-quality": {
    priority: 84,
    loopKind: "review_remediate",
    stage: "review",
    intentClass: "audit_review",
    actorRole: "reviewer",
  },
  interrogate: {
    priority: 84,
    loopKind: "review_remediate",
    stage: "review",
    intentClass: "audit_review",
    actorRole: "reviewer",
  },
  "review-bugbot": {
    priority: 83,
    loopKind: "review_remediate",
    stage: "review",
    intentClass: "audit_review",
    actorRole: "reviewer",
  },
  "review-security": {
    priority: 83,
    loopKind: "review_remediate",
    stage: "review",
    intentClass: "audit_review",
    actorRole: "reviewer",
  },
  "to-tickets": {
    priority: 80,
    loopKind: "ticket_sync",
    stage: "spec",
    intentClass: "spec_slicing",
    actorRole: "planner",
  },
  "to-spec": {
    priority: 78,
    loopKind: "spec",
    stage: "spec",
    intentClass: "spec_slicing",
    actorRole: "planner",
  },
  "spec-review": {
    priority: 79,
    loopKind: "review_remediate",
    stage: "spec",
    intentClass: "audit_review",
    actorRole: "reviewer",
  },
  "implement-spec": {
    priority: 75,
    loopKind: "implement",
    stage: "implement",
    intentClass: "slice_implementation",
    actorRole: "executor",
  },
  implement: {
    priority: 75,
    loopKind: "implement",
    stage: "implement",
    intentClass: "slice_implementation",
    actorRole: "executor",
  },
  refactor: {
    priority: 74,
    loopKind: "implement",
    stage: "implement",
    intentClass: "refactor",
    actorRole: "executor",
  },
  "domain-modeling": {
    priority: 70,
    loopKind: "design",
    stage: "design",
    intentClass: "architecture_redesign",
    actorRole: "planner",
  },
  "codebase-design": {
    priority: 70,
    loopKind: "design",
    stage: "design",
    intentClass: "architecture_redesign",
    actorRole: "planner",
  },
  architect: {
    priority: 70,
    loopKind: "design",
    stage: "design",
    intentClass: "architecture_redesign",
    actorRole: "planner",
  },
  "improve-codebase-architecture": {
    priority: 70,
    loopKind: "design",
    stage: "design",
    intentClass: "architecture_redesign",
    actorRole: "planner",
  },
  "breakdown-epic-pm": {
    priority: 68,
    loopKind: "breakdown",
    stage: "design",
    intentClass: "new_capability",
    actorRole: "planner",
  },
  "breakdown-epic-arch": {
    priority: 68,
    loopKind: "breakdown",
    stage: "design",
    intentClass: "new_capability",
    actorRole: "planner",
  },
  "breakdown-feature-prd": {
    priority: 68,
    loopKind: "breakdown",
    stage: "design",
    intentClass: "new_capability",
    actorRole: "planner",
  },
  "hivemind-breakdown-and-spec": {
    priority: 68,
    loopKind: "breakdown",
    stage: "spec",
    intentClass: "spec_slicing",
    actorRole: "planner",
  },
  research: {
    priority: 62,
    loopKind: "research",
    stage: "research",
    intentClass: "new_capability",
    actorRole: "researcher",
  },
  "knowledge-base-research": {
    priority: 62,
    loopKind: "research",
    stage: "research",
    intentClass: "new_capability",
    actorRole: "researcher",
  },
  how: {
    priority: 60,
    loopKind: "research",
    stage: "research",
    intentClass: "onboarding",
    actorRole: "researcher",
  },
  why: {
    priority: 60,
    loopKind: "research",
    stage: "research",
    intentClass: "onboarding",
    actorRole: "researcher",
  },
  "hivemind-project-init": {
    priority: 60,
    loopKind: "research",
    stage: "research",
    intentClass: "onboarding",
    actorRole: "researcher",
  },
  "grill-with-docs": {
    priority: 58,
    loopKind: "discovery",
    stage: "intake",
    intentClass: "new_capability",
    actorRole: "interviewer",
  },
  "grill-me": {
    priority: 58,
    loopKind: "discovery",
    stage: "intake",
    intentClass: "new_capability",
    actorRole: "interviewer",
  },
  "product-manager": {
    priority: 58,
    loopKind: "discovery",
    stage: "intake",
    intentClass: "new_capability",
    actorRole: "planner",
  },
  wayfinder: {
    priority: 58,
    loopKind: "discovery",
    stage: "intake",
    intentClass: "new_capability",
    actorRole: "planner",
  },
  triage: {
    priority: 56,
    loopKind: "triage",
    stage: "intake",
    intentClass: "bug_triage",
    actorRole: "reviewer",
  },
  handoff: {
    priority: 54,
    loopKind: "handoff",
    stage: "commit",
    intentClass: "continuation",
    actorRole: "orchestrator",
  },
}

const STAGE_DEFAULT_LOOP_KIND: Readonly<Record<DevelopmentStage, WorkflowLoopKind>> = {
  intake: "discovery",
  research: "research",
  design: "design",
  spec: "spec",
  implement: "implement",
  review: "review_remediate",
  remediate: "review_remediate",
  verify: "verify",
  commit: "commit",
  uat: "uat",
  closed: "delivery",
}

function deterministicHex12(seed: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < seed.length; i += 1) {
    const c = seed.charCodeAt(i)
    h1 ^= c
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= (c + i) & 0xff
    h2 = Math.imul(h2, 0x85ebca6b)
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, "0")
  const part2 = (h2 >>> 0).toString(16).padStart(8, "0").slice(0, 4)
  return `${part1}${part2}`
}

function normalizeToken(raw: string | null | undefined): string {
  return (raw ?? "").trim().toLowerCase().replace(/^\/+/, "")
}

/**
 * Resolves OrchestrationPattern strictly from structural host metadata,
 * invoked skill IDs, and dispatch fan-out — NEVER from prose/title regex.
 */
export function detectStructuralOrchestrationPattern(
  input: StructuralLoopSignalInput,
): OrchestrationPattern {
  const hostToken = normalizeToken(input.hostTypeName)
  if (hostToken && HOST_PATTERN_MAP[hostToken]) {
    return HOST_PATTERN_MAP[hostToken]!
  }

  const driverToken = normalizeToken(input.driver)
  if (driverToken && HOST_PATTERN_MAP[driverToken]) {
    return HOST_PATTERN_MAP[driverToken]!
  }

  const skills = (input.invokedSkills ?? []).map((s) => normalizeToken(s)).filter(Boolean)
  for (const skill of skills) {
    if (SKILL_PATTERN_MAP[skill]) {
      return SKILL_PATTERN_MAP[skill]!
    }
  }

  if (input.isHeadless) {
    return "headless"
  }

  const fanOut = Math.max(input.dispatchFanOut ?? 0, input.subagentCount ?? 0)
  if (fanOut >= 2) {
    return "swarm"
  }

  if (input.hasParentRun) {
    return "subagent"
  }

  return "interactive"
}

export function classifyWorkflowLoop(input: ClassifyWorkflowLoopInput): WorkflowLoopClassification {
  const orchestrationPattern = detectStructuralOrchestrationPattern(input)
  const skills = (input.invokedSkills ?? []).map((s) => normalizeToken(s)).filter(Boolean)

  const matchedRules: SkillClassificationRule[] = []
  const actorRoleSet = new Set<string>()
  for (const skill of skills) {
    const rule = SKILL_LOOP_RULES[skill]
    if (rule) {
      matchedRules.push(rule)
      actorRoleSet.add(rule.actorRole)
    }
  }
  matchedRules.sort((a, b) => b.priority - a.priority)

  const hasDeepDebugSkill = skills.includes("diagnosing-bugs")
  const hasTddSkill = skills.includes("tdd") || skills.includes("tdd-bug-fix")

  let loopKind: WorkflowLoopKind
  let stage: DevelopmentStage
  let intentClass: IntentClass

  if (matchedRules.length > 0) {
    const top = matchedRules[0]!
    // If both tdd and diagnosing-bugs are invoked, keep loopKind="tdd" when tdd is explicit,
    // while carrying deep_debug intentClass cleanly.
    if (hasTddSkill && hasDeepDebugSkill) {
      const tddRule = matchedRules.find((r) => r.loopKind === "tdd")!
      loopKind = tddRule.loopKind
      stage = tddRule.stage
      intentClass = "deep_debug"
    } else {
      loopKind = top.loopKind
      stage = top.stage
      intentClass = top.intentClass
    }
  } else if (input.hasAtomicCommit) {
    loopKind = "commit"
    stage = "commit"
    intentClass = "atomic_commit_closure"
  } else if (input.isUatGate) {
    loopKind = "uat"
    stage = "uat"
    intentClass = "uat_acceptance"
  } else if (input.hasVerificationReceipt) {
    loopKind = "verify"
    stage = "verify"
    intentClass = "verification_gate"
  } else if (input.explicitStage) {
    stage = input.explicitStage
    loopKind = STAGE_DEFAULT_LOOP_KIND[stage]
    intentClass = input.isContinuation ? "continuation" : "slice_implementation"
  } else if ((input.subagentCount ?? 0) >= 1 || orchestrationPattern === "teamwork") {
    loopKind = "delivery"
    stage = "implement"
    intentClass = "new_capability"
  } else {
    loopKind = "implement"
    stage = "implement"
    intentClass = input.isContinuation ? "continuation" : "slice_implementation"
  }

  if (input.explicitLoopKind) {
    loopKind = input.explicitLoopKind
  }
  if (input.explicitStage) {
    stage = input.explicitStage
  }
  if (input.explicitIntentClass) {
    intentClass = input.explicitIntentClass
  }
  if (actorRoleSet.size === 0) {
    actorRoleSet.add(orchestrationPattern === "subagent" ? "executor" : "orchestrator")
  }

  return {
    loopKind,
    orchestrationPattern,
    intentClass,
    stage,
    actorRoles: [...actorRoleSet],
  }
}

export function createWorkflowLoopNode(input: CreateWorkflowLoopNodeInput): WorkflowLoopNode {
  const depth: 0 | 1 | 2 = input.parentLoop
    ? (Math.min(2, input.parentLoop.depth + 1) as 0 | 1 | 2)
    : 0
  const iterationSeq = Math.max(1, Math.trunc(input.iterationSeq ?? 1))
  const startedAt = Math.max(0, Math.trunc(input.startedAt))
  const endedAt =
    typeof input.endedAt === "number" && Number.isFinite(input.endedAt)
      ? Math.max(startedAt, Math.trunc(input.endedAt))
      : null
  const updatedAt = Math.max(startedAt, Math.trunc(input.updatedAt ?? endedAt ?? startedAt))
  const durationMs = endedAt !== null ? Math.max(0, endedAt - startedAt) : 0

  const seed = [
    input.projectId,
    input.workstreamId ?? "",
    input.parentLoop?.workflowLoopId ?? "root",
    String(depth),
    String(iterationSeq),
    input.loopKind,
    input.orchestrationPattern,
    input.stage,
    String(startedAt),
    input.primaryRunId ?? "",
  ].join("|")

  const workflowLoopId = input.workflowLoopId ?? mintWorkflowLoopId(deterministicHex12(seed))
  const rootLoopId = input.parentLoop ? input.parentLoop.rootLoopId : workflowLoopId

  return {
    workflowLoopId,
    parentLoopId: input.parentLoop?.workflowLoopId ?? null,
    rootLoopId,
    precedingLoopId: input.precedingLoopId ?? null,
    depth,
    iterationSeq,
    projectId: input.projectId,
    workstreamId: input.workstreamId ?? null,
    primaryRunId: input.primaryRunId ?? null,
    loopKind: input.loopKind,
    orchestrationPattern: input.orchestrationPattern,
    intentClass: input.intentClass,
    stage: input.stage,
    primaryActorRole: input.primaryActorRole ?? "orchestrator",
    preflightGateStatus: input.preflightGateStatus ?? "none",
    exitGateStatus: input.exitGateStatus ?? "open",
    nextRecommendedLoopKind: input.nextRecommendedLoopKind ?? null,
    nextContinuationTarget: input.nextContinuationTarget ?? null,
    stalenessVerdict: input.stalenessVerdict ?? "VALID",
    conflictState: input.conflictState ?? "NONE",
    startedAt,
    endedAt,
    durationMs,
    updatedAt,
  }
}

export function linkPrecedingLoop(node: WorkflowLoopNode, precedingLoopId: string): WorkflowLoopNode {
  return {
    ...node,
    precedingLoopId,
  }
}

export function buildWorkflowLoopTree(nodes: readonly WorkflowLoopNode[]): readonly WorkflowLoopTreeNode[] {
  const byId = new Map<string, WorkflowLoopNode>()
  for (const node of nodes) {
    byId.set(node.workflowLoopId, node)
  }

  const childrenMap = new Map<string | null, WorkflowLoopNode[]>()
  for (const node of nodes) {
    const parentKey =
      node.parentLoopId && byId.has(node.parentLoopId) && node.parentLoopId !== node.workflowLoopId
        ? node.parentLoopId
        : null
    const bucket = childrenMap.get(parentKey)
    if (bucket) bucket.push(node)
    else childrenMap.set(parentKey, [node])
  }

  const compareNodes = (a: WorkflowLoopNode, b: WorkflowLoopNode): number => {
    if (a.iterationSeq !== b.iterationSeq) return a.iterationSeq - b.iterationSeq
    if (a.startedAt !== b.startedAt) return a.startedAt - b.startedAt
    return a.workflowLoopId.localeCompare(b.workflowLoopId)
  }

  const buildBranch = (node: WorkflowLoopNode, visited: Set<string>): WorkflowLoopTreeNode => {
    visited.add(node.workflowLoopId)
    const rawChildren = [...(childrenMap.get(node.workflowLoopId) ?? [])].sort(compareNodes)
    const children: WorkflowLoopTreeNode[] = []
    for (const child of rawChildren) {
      if (!visited.has(child.workflowLoopId)) {
        children.push(buildBranch(child, visited))
      }
    }
    return { node, children }
  }

  const roots = [...(childrenMap.get(null) ?? [])].sort(compareNodes)
  const visited = new Set<string>()
  return roots.map((root) => buildBranch(root, visited))
}

export function flattenWorkflowLoopTree(roots: readonly WorkflowLoopTreeNode[]): readonly WorkflowLoopNode[] {
  const result: WorkflowLoopNode[] = []
  const visit = (treeNode: WorkflowLoopTreeNode): void => {
    result.push(treeNode.node)
    for (const child of treeNode.children) {
      visit(child)
    }
  }
  for (const root of roots) {
    visit(root)
  }
  return result
}

export function toWorkflowLoopRecord(
  node: WorkflowLoopNode,
  preflightEvidenceJson = "{}",
): WorkflowLoopRecord {
  return {
    workflow_loop_id: node.workflowLoopId,
    parent_loop_id: node.parentLoopId,
    root_loop_id: node.rootLoopId,
    preceding_loop_id: node.precedingLoopId,
    depth: node.depth,
    iteration_seq: node.iterationSeq,
    project_id: node.projectId,
    workstream_id: node.workstreamId,
    primary_run_id: node.primaryRunId,
    loop_kind: node.loopKind,
    orchestration_pattern: node.orchestrationPattern,
    intent_class: node.intentClass,
    stage: node.stage,
    primary_actor_role: node.primaryActorRole,
    preflight_gate_status: node.preflightGateStatus,
    preflight_evidence_json: preflightEvidenceJson,
    exit_gate_status: node.exitGateStatus,
    next_recommended_loop_kind: node.nextRecommendedLoopKind,
    next_continuation_target: node.nextContinuationTarget,
    staleness_verdict: node.stalenessVerdict,
    conflict_state: node.conflictState,
    started_at: node.startedAt,
    ended_at: node.endedAt,
    duration_ms: node.durationMs,
    updated_at: node.updatedAt,
  }
}
