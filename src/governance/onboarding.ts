import path from "node:path"
import type { Database } from "bun:sqlite"
import { estimateTokens } from "../archive/primitives.ts"
import {
  MAX_ONBOARDING_ENTRY_TOKENS,
  SUBSTRATE_ONBOARDING_ENTRY_KEY,
  boundOnboardingValue,
  publishOnboardingEntry,
  type InstructionsEntryPutFn,
  type PublishOnboardingEntryResult,
} from "../viewports/context-hook.ts"
import {
  hasTable,
  isSupersededGovernanceStatus,
  runL2DriftAudit,
  safeParseObject,
  type L2DriftAuditReport,
  type ParsedYamlFrontmatter,
} from "./frontmatter-graph.ts"
import type { GovernanceReadinessStatus } from "./readiness.ts"

export interface SynthesizeL2OnboardingInput {
  readonly projectRoot: string
  readonly db?: Database | null
  readonly activeSlice?: string
  readonly activeTicketId?: string
  readonly extraHints?: readonly string[]
  readonly maxTokens?: number
}

export interface L2OnboardingPointers {
  readonly readinessStatus: GovernanceReadinessStatus
  readonly specRef: string | null
  readonly activeTicketId: string | null
  readonly activeTicketUri: string | null
  readonly activePhase: string | null
  readonly reqIds: readonly string[]
  readonly adrIds: readonly string[]
  readonly writeLease: readonly string[]
  readonly driftCount: number
  readonly driftSummary: string
  readonly tildeViolationCount: number
}

export interface SynthesizedL2Onboarding {
  readonly key: typeof SUBSTRATE_ONBOARDING_ENTRY_KEY
  readonly markdown: string
  readonly tokens: number
  readonly maxTokens: number
  readonly truncated: boolean
  readonly pointers: L2OnboardingPointers
  readonly audit: L2DriftAuditReport
}

export interface PublishL2OnboardingTransitionInput extends SynthesizeL2OnboardingInput {
  readonly putEntry: InstructionsEntryPutFn
  readonly sessionID: string
  readonly dedupCache?: Map<string, string>
}

export interface PublishL2OnboardingTransitionResult extends PublishOnboardingEntryResult {
  readonly synthesized: SynthesizedL2Onboarding
}

interface GovDocRow {
  readonly uri: string
  readonly id: string
  readonly kind: string
  readonly rel_path: string
  readonly title: string
  readonly status: string
  readonly phase: string | null
  readonly frontmatter_json: string
}

interface GovEdgeRow {
  readonly dst_uri: string
  readonly relation: string
  readonly metadata_json: string
}

function dedupeList(items: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of items) {
    const trimmed = item.trim()
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed)
      out.push(trimmed)
    }
  }
  return out
}

function selectActiveTicket(
  tickets: readonly GovDocRow[],
  activeTicketId?: string,
  activeSlice?: string,
): GovDocRow | null {
  if (tickets.length === 0) return null
  if (activeTicketId && activeTicketId.trim().length > 0) {
    const needle = activeTicketId.trim().toLowerCase()
    const exact = tickets.find(
      (t) => t.id.toLowerCase() === needle || t.uri.toLowerCase() === needle || t.rel_path.toLowerCase().includes(needle),
    )
    if (exact) return exact
  }
  if (activeSlice && activeSlice.trim().length > 0) {
    const needle = activeSlice.trim().toLowerCase()
    const sliceMatches = tickets.filter((t) => {
      if (t.phase && t.phase.toLowerCase().includes(needle)) return true
      const fm = safeParseObject(t.frontmatter_json) as Partial<ParsedYamlFrontmatter>
      return Array.isArray(fm.slices) && fm.slices.some((s) => s.toLowerCase() === needle)
    })
    if (sliceMatches.length > 0) {
      return (
        sliceMatches.find((t) => t.status.toLowerCase() === "in_progress") ??
        sliceMatches.find((t) => t.status.toLowerCase() === "todo") ??
        sliceMatches[0]!
      )
    }
  }
  const rank = (status: string): number => {
    const s = status.toLowerCase()
    if (s === "in_progress" || s === "active") return 0
    if (s === "todo" || s === "ready" || s === "ready_for_tdd") return 1
    if (s === "engineering_verified") return 2
    return 3
  }
  return [...tickets].sort((a, b) => rank(a.status) - rank(b.status) || a.id.localeCompare(b.id))[0] ?? null
}

function readPointersFromDb(
  db: Database | null | undefined,
  audit: L2DriftAuditReport,
  activeSlice?: string,
  activeTicketId?: string,
): L2OnboardingPointers {
  const docs = hasTable(db, "governance_doc")
    ? (db!.query("SELECT uri, id, kind, rel_path, title, status, phase, frontmatter_json FROM governance_doc ORDER BY rel_path ASC").all() as GovDocRow[])
    : []
  const activeDocs = docs.filter((d) => !isSupersededGovernanceStatus(d.status))
  const docByUri = new Map(activeDocs.map((d) => [d.uri, d]))

  const specDoc =
    activeDocs.find((d) => d.kind.toLowerCase() === "spec" && d.rel_path === ".planning/SPEC.md") ??
    activeDocs.find((d) => d.kind.toLowerCase() === "spec") ??
    null
  const specRef = specDoc ? `${specDoc.id} (${specDoc.rel_path})` : null

  const tickets = activeDocs.filter((d) => d.kind.toLowerCase() === "ticket")
  const selectedTicket = selectActiveTicket(tickets, activeTicketId, activeSlice)

  const reqIds: string[] = []
  const adrIds: string[] = []
  const writeLease: string[] = []

  if (selectedTicket) {
    const fm = safeParseObject(selectedTicket.frontmatter_json) as Partial<ParsedYamlFrontmatter>
    if (Array.isArray(fm.requirements)) reqIds.push(...fm.requirements)
    if (Array.isArray(fm.adrAnchors)) adrIds.push(...fm.adrAnchors)
    if (Array.isArray(fm.writeLease)) writeLease.push(...fm.writeLease)

    if (hasTable(db, "governance_edge")) {
      const edges = db!
        .query("SELECT dst_uri, relation, metadata_json FROM governance_edge WHERE src_uri = ?")
        .all(selectedTicket.uri) as GovEdgeRow[]
      for (const edge of edges) {
        const meta = safeParseObject(edge.metadata_json)
        const rawRef = typeof meta.rawRef === "string" && meta.rawRef.length > 0 ? meta.rawRef : undefined
        if (edge.relation === "requires") {
          reqIds.push(rawRef ?? edge.dst_uri.replace(/^hm:\/\/req\//, ""))
        } else if (edge.relation === "governed_by_adr") {
          const targetDoc = docByUri.get(edge.dst_uri)
          adrIds.push(targetDoc?.id ?? rawRef ?? edge.dst_uri.replace(/^hm:\/\/adr\//, ""))
        } else if (edge.relation === "leases_path") {
          writeLease.push(rawRef ?? edge.dst_uri.replace(/^path:/, ""))
        }
      }
    }
  } else {
    const acceptedAdrs = activeDocs.filter((d) => d.kind.toLowerCase() === "adr" && d.status.toLowerCase() === "accepted")
    for (const adr of acceptedAdrs.slice(0, 4)) adrIds.push(adr.id)
  }

  return {
    readinessStatus: audit.readiness.status,
    specRef,
    activeTicketId: selectedTicket?.id ?? activeTicketId ?? null,
    activeTicketUri: selectedTicket?.uri ?? null,
    activePhase: selectedTicket?.phase ?? activeSlice ?? null,
    reqIds: dedupeList(reqIds),
    adrIds: dedupeList(adrIds),
    writeLease: dedupeList(writeLease),
    driftCount: audit.totalDriftCount,
    driftSummary: audit.summary,
    tildeViolationCount: audit.tildePathViolations.length,
  }
}

/**
 * Synthesizes a compact `<= maxTokens` (default 600) L2 governance onboarding block strictly read-only.
 * Never writes to SQLite or mutates repository files.
 */
export function synthesizeL2OnboardingBlock(input: SynthesizeL2OnboardingInput): SynthesizedL2Onboarding {
  const maxTokens = input.maxTokens ?? MAX_ONBOARDING_ENTRY_TOKENS
  if (typeof maxTokens !== "number" || !Number.isFinite(maxTokens) || Math.floor(maxTokens) < 1) {
    throw new RangeError(`maxTokens must be a positive finite number (received ${String(maxTokens)})`)
  }
  const resolvedRoot = path.resolve(input.projectRoot)
  const audit = runL2DriftAudit(input.db ?? null, resolvedRoot)
  const pointers = readPointersFromDb(input.db ?? null, audit, input.activeSlice, input.activeTicketId)

  const lines: string[] = [
    `## Substrate L2 Governance (\`${pointers.readinessStatus}\`)`,
  ]
  const scopeParts: string[] = []
  if (pointers.specRef) scopeParts.push(`SPEC=\`${pointers.specRef}\``)
  if (pointers.activeTicketId) {
    scopeParts.push(
      pointers.activePhase
        ? `Ticket=\`${pointers.activeTicketId}\` (${pointers.activePhase})`
        : `Ticket=\`${pointers.activeTicketId}\``,
    )
  } else if (pointers.activePhase) {
    scopeParts.push(`Slice=\`${pointers.activePhase}\``)
  }
  if (scopeParts.length > 0) lines.push(`- **Scope:** ${scopeParts.join(" · ")}`)

  if (pointers.reqIds.length > 0 || pointers.adrIds.length > 0) {
    const anchorParts: string[] = []
    if (pointers.reqIds.length > 0) anchorParts.push(`REQs=${pointers.reqIds.join(", ")}`)
    if (pointers.adrIds.length > 0) anchorParts.push(`ADRs=${pointers.adrIds.join(", ")}`)
    lines.push(`- **Anchors:** ${anchorParts.join(" | ")}`)
  }
  if (pointers.writeLease.length > 0) {
    lines.push(`- **Write Lease:** ${pointers.writeLease.join(", ")}`)
  }
  lines.push(`- **L2 Drift:** ${pointers.driftSummary}`)
  if (pointers.tildeViolationCount > 0) {
    const files = dedupeList(audit.tildePathViolations.map((v) => v.file))
    lines.push(`- **Bridge Alert:** ${pointers.tildeViolationCount} tilde (~/) path violation(s) in ${files.join(", ")}`)
  }
  if (audit.readiness.missing.length > 0) {
    lines.push(`- **Missing Steering:** ${audit.readiness.missing.slice(0, 6).join(", ")}${audit.readiness.missing.length > 6 ? ` (+${audit.readiness.missing.length - 6} more)` : ""}`)
  }
  for (const rawHint of input.extraHints ?? []) {
    const hint = rawHint.trim()
    if (hint) lines.push(`- **Hint:** ${hint}`)
  }

  const rawMarkdown = lines.join("\n")
  const bounded = boundOnboardingValue(rawMarkdown, Math.floor(maxTokens))
  return {
    key: SUBSTRATE_ONBOARDING_ENTRY_KEY,
    markdown: bounded.value,
    tokens: estimateTokens(bounded.value),
    maxTokens: Math.floor(maxTokens),
    truncated: bounded.truncated,
    pointers,
    audit,
  }
}

/**
 * Asynchronously pushes the synthesized `<= 600`-tok `"substrate.onboarding"` block via `instructions.entry.put`
 * on prompt/task/idle transitions without ever mutating `event.system[0]`.
 */
export async function publishL2OnboardingTransition(
  input: PublishL2OnboardingTransitionInput,
): Promise<PublishL2OnboardingTransitionResult> {
  const synthesized = synthesizeL2OnboardingBlock(input)
  const published = await publishOnboardingEntry(
    input.putEntry,
    {
      sessionID: input.sessionID,
      key: SUBSTRATE_ONBOARDING_ENTRY_KEY,
      value: synthesized.markdown,
      maxTokens: synthesized.maxTokens,
    },
    input.dedupCache,
  )
  return { ...published, truncated: synthesized.truncated || published.truncated, synthesized }
}

export function createL2OnboardingTransitionPublisher(putEntry: InstructionsEntryPutFn) {
  const dedupCache = new Map<string, string>()
  return {
    publishTransition: (
      params: Omit<PublishL2OnboardingTransitionInput, "putEntry" | "dedupCache">,
    ): Promise<PublishL2OnboardingTransitionResult> =>
      publishL2OnboardingTransition({ ...params, putEntry, dedupCache }),
    clearSession: (sessionID: string): void => {
      for (const k of dedupCache.keys()) {
        if (k.startsWith(`${sessionID}\0`)) dedupCache.delete(k)
      }
    },
  }
}
