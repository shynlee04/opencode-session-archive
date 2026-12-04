import { estimateTokens, sha256Hex } from "../archive/primitives.ts"

export { estimateTokens }

export type Kind =
  | "source"
  | "test"
  | "governance"
  | "config"
  | "docs"
  | "generated"
  | "vendored"
  | "archive"
  | "secret"
  | "ignore"
  | "unknown"

export type Attribution =
  | "agent"
  | "agent_sealed"
  | "agent_fragment"
  | "agent_shell"
  | "agent_then_changed"
  | "other_session"
  | "owner_or_external"
  | "pre_existing"
  | "unknown"

export type Materiality = "material" | "context" | "noise" | "blocked"
export type Fresh = "fresh" | "stale" | "missing"
export type ChangeState = "dirty" | "committed" | "merged"
export type Op = "add" | "modify" | "delete" | "rename"
export type LedgerScope = "file" | "fragment" | "none"

export interface Proof {
  rule: "commit" | "ledger" | "ledger-fragment" | "shell" | "other-session" | "baseline" | "mtime" | "none"
  current: string | null
  expected: string | null
  equal: boolean
  session?: string
  t?: number
  tool?: string
  command?: string
  baseline?: string | null
  scope?: LedgerScope
}

export interface FileChange {
  path: string
  op: Op
  before: string | null
  after: string | null
  adds?: number
  dels?: number
  worktree: string
  kind: Kind
  attribution: Attribution
  materiality: Materiality
  fresh: Fresh
  proof: Proof
  diffExcerpt?: string
}

export interface WorktreeState {
  root: string
  branch: string
  base: string
  dirty: number
  ahead: number
  behind: number
  mergedInto?: string
}

export interface LedgerEntry {
  session: string
  root: string
  parent?: string
  path: string
  op: Op
  tool: "write" | "edit" | "patch" | "read" | "shell"
  before: string | null
  after: string | null
  scope: LedgerScope
  t: number
  callId?: string
  command?: string
  newSnippet?: string
}

export interface ShellWrite {
  t: number
  known: boolean
  after?: string | null
  command: string
}

export interface EvidenceState {
  command: string
  exit: number
  revision: string
  outcome: "pass" | "fail" | "unknown"
  session?: string
  t?: number
  fresh?: Fresh
  summary?: string
  blob?: string
}

export interface RelatedSession {
  session: string
  root: string
  reason: "path" | "commit"
  handle: string
  t: number
}

export interface HistoryEntry {
  commit: string
  subject: string
  worktree: string
  t: number
}

export interface Actor {
  session: string
  parent?: string
  depth: number
  role: string
  harness: string
  model: string
  worktree: string
  title?: string
  updatedAt?: number
  filesTouched?: number
  paths?: string[]
  checksRun?: number
  lastCheck?: "pass" | "fail" | "none"
  conclusion?: string
}

export interface Counts {
  files: number
  material: number
  context: number
  noise: number
  blocked: number
  byKind: Partial<Record<Kind, number>>
  byAttribution: Partial<Record<Attribution, number>>
}

export interface Change {
  id: string
  state: ChangeState
  worktree: string
  branch: string
  base: string
  commit?: string
  sealedFrom?: string
  session: string
  root: string
  t: number
  summary: string
  counts: Counts
  files: FileChange[]
  preExisting: string[]
  worktrees: WorktreeState[]
  actors: Actor[]
  evidence: EvidenceState[]
  related: RelatedSession[]
  history: HistoryEntry[]
}

export interface RawChange {
  path: string
  op: Op
  before: string | null
  after: string | null
  adds?: number
  dels?: number
  diffExcerpt?: string
}

export interface BuildInput {
  worktree: string
  branch: string
  base: string
  state: ChangeState
  commit?: string
  sealedFrom?: string
  session: string
  root: string
  t: number
  changes: RawChange[]
  baseline: Map<string, string | null>
  runLedger: LedgerEntry[]
  otherLedger: LedgerEntry[]
  shellWrites?: Map<string, ShellWrite>
  runStart: number
  headCommitMs?: number
  mtimes?: Map<string, number>
  commitFiles?: Map<string, string | null>
  diskContents?: Map<string, string>
  evidence?: EvidenceState[]
  related?: RelatedSession[]
  worktrees?: WorktreeState[]
  actors?: Actor[]
  history?: HistoryEntry[]
  preExisting?: string[]
  focus?: string[]
}

export interface BranchView {
  name: string
  count: number
  top: unknown[]
  handle: string
}

export interface PackageView {
  change: {
    id: string
    state: ChangeState
    worktree: string
    branch: string
    base: string
    commit?: string
    sealedFrom?: string
    session: string
    root: string
    t: number
    summary: string
  }
  counts: Counts
  branches: BranchView[]
}

export interface AttributeInput {
  path: string
  current: string | null
  currentContent?: string
  baseline: Map<string, string | null>
  runLedger: LedgerEntry[]
  otherLedger: LedgerEntry[]
  shellWrites: Map<string, ShellWrite>
  runStart: number
  headCommitMs?: number
  mtime: number
  commitFiles?: Map<string, string | null>
}

export interface AttributeResult {
  attribution: Attribution
  fresh: Fresh
  proof: Proof
}

export interface PatchUpdateChunk {
  readonly oldLines: readonly string[]
  readonly newLines: readonly string[]
  readonly changeContext?: string
  readonly endOfFile?: boolean
  readonly oldStartHint?: number
}

export interface ParsedPatchBlock {
  readonly rawPath: string
  readonly movePath?: string
  readonly op: "add" | "modify" | "delete"
  readonly addedLines?: readonly string[]
  readonly chunks?: readonly PatchUpdateChunk[]
  readonly newSnippet?: string
}

export function fullHash(text: string | Uint8Array): string {
  return sha256Hex(text)
}

export function shortHash(hex: string, length = 12): string {
  return hex.slice(0, length)
}

export function countBy<T extends string>(items: readonly T[]): Partial<Record<T, number>> {
  const out: Partial<Record<T, number>> = {}
  for (const item of items) out[item] = (out[item] ?? 0) + 1
  return out
}
