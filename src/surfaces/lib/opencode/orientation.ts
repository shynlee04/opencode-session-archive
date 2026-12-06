import {
  budgetPromptSection,
  estimateTokens,
  normalizeRepoPath,
  sanitizeHumanText,
} from "../../../core/index.ts"
import { callMcpTool, discoverDaemon } from "../../../daemon/client.ts"

export const SUBSTRATE_ONBOARDING_ENTRY_KEY = "substrate.onboarding"
export const MAX_HOP0_TOKENS = 300
export const MAX_INSTRUCTION_ENTRY_BYTES = 256 * 1024
export const VALID_INSTRUCTION_ENTRY_KEY_RE = /^[a-z0-9][a-z0-9._-]*$/

export interface OnboardingEntryPutInput {
  readonly sessionID: string
  readonly key: string
  readonly value: string
}

export type InstructionsEntryPutFn = (input: OnboardingEntryPutInput) => Promise<void>

export interface PublishOnboardingEntryParams {
  readonly sessionID: string
  readonly key?: string
  readonly value: string
  readonly maxTokens?: number
}

export interface PublishOnboardingEntryResult {
  readonly published: boolean
  readonly key: string
  readonly value: string
  readonly tokens: number
  readonly truncated: boolean
  readonly reason?: "unchanged" | "empty"
}

export interface PromptTaskHints {
  readonly focusPaths: readonly string[]
}

export interface DaemonOrientSummary {
  readonly ok?: boolean
  readonly bootstrapped?: boolean
  readonly project_id?: string
  readonly repo?: string
  readonly branch?: string
  readonly head_sha?: string | null
  readonly receipt?: string
  readonly sibling_overlap_alert?: string
  readonly active_work_units?: ReadonlyArray<{ readonly id: string; readonly title: string; readonly status: string }>
  readonly recent_commits?: ReadonlyArray<{ readonly sha: string; readonly sector: string; readonly summary: string }>
  readonly active_patterns?: ReadonlyArray<{ readonly id: string; readonly category: string; readonly fix_rule: string }>
  readonly active_decisions?: ReadonlyArray<{ readonly id: string; readonly summary: string }>
}

const FILE_PATH_HINT_RE =
  /(?<![A-Za-z0-9_.:/-])((?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,8})(?![A-Za-z0-9_./-])/g

export function boundOnboardingValue(
  value: string,
  maxTokens = MAX_HOP0_TOKENS,
): { readonly value: string; readonly tokens: number; readonly truncated: boolean } {
  if (typeof maxTokens !== "number" || !Number.isFinite(maxTokens) || Math.floor(maxTokens) < 1) {
    throw new RangeError(`maxTokens must be a positive finite number (received ${String(maxTokens)})`)
  }
  const budget = Math.floor(maxTokens)
  const budgeted = budgetPromptSection(value.trim(), budget)
  let bounded = budgeted.text
  let truncated = budgeted.truncated
  while (new TextEncoder().encode(bounded).byteLength > MAX_INSTRUCTION_ENTRY_BYTES) {
    bounded = bounded.slice(0, Math.floor(bounded.length * 0.9))
    truncated = true
  }
  return { value: bounded, tokens: estimateTokens(bounded), truncated }
}

const MAX_DEDUP_CACHE_ENTRIES = 500

export async function publishOnboardingEntry(
  putFn: InstructionsEntryPutFn,
  params: PublishOnboardingEntryParams,
  dedupCache?: Map<string, string>,
): Promise<PublishOnboardingEntryResult> {
  const key = params.key ?? SUBSTRATE_ONBOARDING_ENTRY_KEY
  if (!VALID_INSTRUCTION_ENTRY_KEY_RE.test(key)) {
    throw new RangeError(`Invalid instructions.entry key "${key}": must match ${VALID_INSTRUCTION_ENTRY_KEY_RE.source}`)
  }
  const trimmed = params.value.trim()
  if (trimmed.length === 0) {
    return { published: false, key, value: "", tokens: 0, truncated: false, reason: "empty" }
  }
  const bounded = boundOnboardingValue(trimmed, params.maxTokens ?? MAX_HOP0_TOKENS)
  const cacheKey = `${params.sessionID}\0${key}`
  if (dedupCache && dedupCache.get(cacheKey) === bounded.value) {
    return { published: false, key, ...bounded, reason: "unchanged" }
  }
  await putFn({ sessionID: params.sessionID, key, value: bounded.value })
  if (dedupCache) {
    if (!dedupCache.has(cacheKey) && dedupCache.size >= MAX_DEDUP_CACHE_ENTRIES) {
      const oldest = dedupCache.keys().next()
      if (!oldest.done) dedupCache.delete(oldest.value)
    }
    dedupCache.set(cacheKey, bounded.value)
  }
  return { published: true, key, ...bounded }
}

export function createOnboardingPublisher(putFn: InstructionsEntryPutFn) {
  const cache = new Map<string, string>()
  return {
    publish: (params: PublishOnboardingEntryParams) => publishOnboardingEntry(putFn, params, cache),
    clearSession: (sessionID: string) => {
      for (const k of cache.keys()) {
        if (k.startsWith(`${sessionID}\0`)) cache.delete(k)
      }
    },
  }
}

function readPromptText(prompt: unknown): string {
  if (typeof prompt === "string") return prompt
  if (Array.isArray(prompt)) {
    return prompt.map(readPromptText).filter(Boolean).join("\n")
  }
  if (prompt && typeof prompt === "object") {
    const obj = prompt as Record<string, unknown>
    if (typeof obj.text === "string") return obj.text
    if (Array.isArray(obj.parts)) return readPromptText(obj.parts)
    if (Array.isArray(obj.content)) return readPromptText(obj.content)
  }
  return ""
}

function normalizeAttachmentPath(raw: string, projectRoot?: string): string | null {
  let candidate = raw.trim()
  if (!candidate) return null
  if (candidate.startsWith("file://")) {
    try {
      candidate = decodeURIComponent(candidate.slice("file://".length))
    } catch {
      // intentional: malformed percent-encoding falls back to raw file URI suffix
      candidate = candidate.slice("file://".length)
    }
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) return null
  const normalizedRoot = projectRoot?.trim().replace(/\\/g, "/").replace(/\/+$/, "")
  const slashCandidate = candidate.replace(/\\/g, "/")
  if (normalizedRoot && slashCandidate.startsWith(`${normalizedRoot}/`)) {
    candidate = slashCandidate.slice(normalizedRoot.length + 1)
  } else if (slashCandidate.startsWith("/")) {
    return null
  }
  const norm = normalizeRepoPath(candidate)
  if (!norm || norm.startsWith("../") || norm === "..") return null
  return norm
}

function collectStructuredFileAttachments(prompt: unknown, out: string[], projectRoot?: string): void {
  if (!prompt || typeof prompt !== "object") return
  if (Array.isArray(prompt)) {
    for (const item of prompt) collectStructuredFileAttachments(item, out, projectRoot)
    return
  }
  const obj = prompt as Record<string, unknown>
  if (Array.isArray(obj.files)) {
    for (const file of obj.files) {
      if (!file || typeof file !== "object") continue
      const f = file as Record<string, unknown>
      const source = f.source && typeof f.source === "object" ? (f.source as Record<string, unknown>) : null
      const candidates = [
        typeof f.uri === "string" ? f.uri : "",
        source?.type === "uri" && typeof source.uri === "string" ? source.uri : "",
        typeof f.name === "string" ? f.name : "",
      ]
      for (const raw of candidates) {
        const norm = normalizeAttachmentPath(raw, projectRoot)
        if (norm) {
          out.push(norm)
          break
        }
      }
    }
  }
  if (Array.isArray(obj.parts)) collectStructuredFileAttachments(obj.parts, out, projectRoot)
  if (Array.isArray(obj.content)) collectStructuredFileAttachments(obj.content, out, projectRoot)
}

export function extractPromptTaskHints(prompt: unknown, projectRoot?: string): PromptTaskHints {
  const focusPaths: string[] = []
  const seenPaths = new Set<string>()
  const pushPath = (raw: string | null): void => {
    if (!raw || seenPaths.has(raw) || focusPaths.length >= 6) return
    seenPaths.add(raw)
    focusPaths.push(raw)
  }

  const structured: string[] = []
  collectStructuredFileAttachments(prompt, structured, projectRoot)
  for (const p of structured) pushPath(p)

  const text = readPromptText(prompt)
  if (text && focusPaths.length < 6) {
    for (const match of text.matchAll(FILE_PATH_HINT_RE)) {
      const norm = normalizeRepoPath(match[1]!)
      if (norm && !norm.startsWith("../") && norm !== "..") {
        pushPath(norm)
      }
      if (focusPaths.length >= 6) break
    }
  }

  return { focusPaths }
}

export function buildHop0OrientationMarkdown(params: {
  readonly projectRoot: string
  readonly orient: DaemonOrientSummary | null
  readonly hints?: PromptTaskHints
  readonly maxTokens?: number
}): { readonly markdown: string; readonly tokens: number; readonly truncated: boolean } {
  const maxTokens = Math.min(MAX_HOP0_TOKENS, Math.max(40, Math.floor(params.maxTokens ?? MAX_HOP0_TOKENS)))
  const repoLabel = sanitizeHumanText(
    params.orient?.repo || params.projectRoot.split(/[\\/]/).filter(Boolean).pop() || "repository",
    "repository",
  )

  const lines: string[] = []
  if (params.orient) {
    const branch = sanitizeHumanText(params.orient.branch || "HEAD")
    const head = params.orient.head_sha ? params.orient.head_sha.slice(0, 12) : "unborn"
    lines.push(`## Hivemind Orient · \`${repoLabel}\` (${branch} @ ${head})`)
    if (params.orient.receipt) {
      lines.push(`- Receipt: ${sanitizeHumanText(params.orient.receipt)}`)
    }
    if (params.orient.sibling_overlap_alert) {
      lines.push(`- Overlap: ${sanitizeHumanText(params.orient.sibling_overlap_alert)}`)
    }
    for (const wu of (params.orient.active_work_units ?? []).slice(0, 2)) {
      lines.push(`- WorkUnit [${wu.status}] ${wu.id}: ${sanitizeHumanText(wu.title).slice(0, 72)}`)
    }
    for (const c of (params.orient.recent_commits ?? []).slice(0, 2)) {
      lines.push(`- Commit ${c.sha.slice(0, 8)} [${c.sector}]: ${sanitizeHumanText(c.summary).slice(0, 72)}`)
    }
    for (const p of (params.orient.active_patterns ?? []).slice(0, 2)) {
      lines.push(`- Pitfall (${p.category}): ${sanitizeHumanText(p.fix_rule).slice(0, 80)}`)
    }
    for (const d of (params.orient.active_decisions ?? []).slice(0, 1)) {
      lines.push(`- Decision: ${sanitizeHumanText(d.summary).slice(0, 80)}`)
    }
  } else {
    lines.push(`## Hivemind Orient · \`${repoLabel}\` (daemon offline)`)
  }
  lines.push("- Tools: `hivemind_orient`, `hivemind_traverse`, `hivemind_impact`, `hivemind_record`")

  const bounded = boundOnboardingValue(lines.join("\n"), maxTokens)
  return {
    markdown: bounded.value,
    tokens: bounded.tokens,
    truncated: bounded.truncated,
  }
}

export async function fetchDaemonOrientSafe(options: {
  readonly projectRoot: string
  readonly homeDir?: string
  readonly paths?: readonly string[]
  readonly maxTokens?: number
}): Promise<DaemonOrientSummary | null> {
  try {
    const conn = await discoverDaemon({ homeDir: options.homeDir, timeoutMs: 100 })
    if (!conn) return null
    return await callMcpTool<DaemonOrientSummary>(
      "hivemind_orient",
      {
        repo: options.projectRoot,
        ...(options.paths && options.paths.length > 0 ? { paths: options.paths } : {}),
        max_tokens: Math.min(600, Math.max(80, options.maxTokens ?? MAX_HOP0_TOKENS)),
      },
      { homeDir: options.homeDir, autoStart: false, timeoutMs: 150 },
    )
  } catch {
    // intentional: stopped or unreachable daemon degrades cleanly to offline Hop-0 summary
    return null
  }
}
