import {
  budgetPromptSection,
  estimateTokens,
  normalizeRepoPath,
  sanitizeHumanText,
} from "../../../core/index.ts"
import { callMcpTool, discoverDaemon, type DaemonConnectionInfo } from "../../../daemon/client.ts"

export const SUBSTRATE_ONBOARDING_ENTRY_KEY = "substrate.onboarding"
export const HIVEMIND_WARMUP_SYNTHETIC_SOURCE = "hivemind_warmup"
export const MAX_MAIN_WARMUP_TOKENS = 500
export const MAX_SUBAGENT_WARMUP_TOKENS = 450
export const MAX_HOP0_TOKENS = MAX_MAIN_WARMUP_TOKENS
export const MAX_INSTRUCTION_ENTRY_BYTES = 256 * 1024
export const VALID_INSTRUCTION_ENTRY_KEY_RE = /^[a-z0-9][a-z0-9._-]*$/

const WARMUP_TOOLS_LINE = "- Tools: `hivemind_orient`, `hivemind_search`, `hivemind_traverse`, `hivemind_record`"

export interface OnboardingEntryPutInput {
  readonly sessionID: string
  readonly key: string
  readonly value: string
}

export type InstructionsEntryPutFn = (input: OnboardingEntryPutInput) => Promise<void>

export interface SessionSyntheticInputLike {
  readonly sessionID: string
  readonly text: string
  readonly description?: string | null
  readonly metadata?: Readonly<Record<string, unknown>>
  readonly resume?: boolean | null
}

export type SessionSyntheticFn = (input: SessionSyntheticInputLike) => Promise<unknown>

export interface WarmupPublisherTargets {
  readonly entryPut?: InstructionsEntryPutFn
  readonly synthetic?: SessionSyntheticFn
}

export interface PublishWarmupParams {
  readonly sessionID: string
  readonly stage?: string
  readonly mode?: "main" | "subagent"
  readonly role?: string
  readonly value: string
  readonly key?: string
  readonly maxTokens?: number
  readonly generation?: number
}

export interface PublishWarmupResult {
  readonly published: boolean
  readonly channel: "instructions_entry" | "synthetic" | "none"
  readonly stage: string
  readonly fingerprint: string
  readonly value: string
  readonly tokens: number
  readonly truncated: boolean
  readonly reason?: "deduplicated" | "empty" | "no_channel" | "superseded"
}

export interface PromptTaskHints {
  readonly focusPaths: readonly string[]
}

export interface DaemonOrientSummary {
  readonly ok?: boolean
  readonly bootstrapped?: boolean
  readonly mode?: "main" | "subagent"
  readonly role?: string
  readonly project_id?: string
  readonly repo?: string
  readonly branch?: string
  readonly head_sha?: string | null
  readonly receipt?: string
  readonly sibling_overlap_alert?: string
  readonly active_loop?: string
  readonly skeleton_path?: string
  readonly summary_markdown?: string
  readonly recent_commits?: ReadonlyArray<string | { readonly sha: string; readonly sector: string; readonly summary: string }>
  readonly relevant_sessions?: ReadonlyArray<{
    readonly workstreamId?: string | null
    readonly canonicalNamespace?: string | null
    readonly runId: string
    readonly nativeSessionId?: string | null
    readonly harness?: string
    readonly status?: string
    readonly stage?: string
    readonly stalenessVerdict?: string
    readonly conflictState?: string
    readonly jumpPath?: string | null
    readonly suggestedNextAction?: string
  }>
  readonly rejected_claims?: readonly string[]
  readonly pitfalls?: readonly string[]
  readonly active_work_units?: ReadonlyArray<{ readonly id: string; readonly title: string; readonly status: string }>
  readonly active_patterns?: ReadonlyArray<{ readonly id: string; readonly category: string; readonly fix_rule: string }>
  readonly active_decisions?: ReadonlyArray<{ readonly id: string; readonly summary: string }>
}

const FILE_PATH_HINT_RE =
  /(?<![A-Za-z0-9_.:/-])((?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,8})(?![A-Za-z0-9_./-])/g

export function fingerprintWarmupText(text: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    h1 ^= code
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= code + ((i + 1) & 0xff)
    h2 = Math.imul(h2, 0x85ebca6b)
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`
}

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

function setBoundedCache<K, V>(cache: Map<K, V>, key: K, value: V): void {
  if (!cache.has(key) && cache.size >= MAX_DEDUP_CACHE_ENTRIES) {
    const oldest = cache.keys().next()
    if (!oldest.done) cache.delete(oldest.value)
  }
  cache.set(key, value)
}

export function createWarmupPublisher(targets: WarmupPublisherTargets) {
  const seenKeys = new Map<string, string>()
  const inflightKeys = new Map<string, Promise<PublishWarmupResult>>()
  const latestGenBySession = new Map<string, number>()

  return {
    async publish(params: PublishWarmupParams): Promise<PublishWarmupResult> {
      const mode: "main" | "subagent" = params.mode === "subagent" ? "subagent" : "main"
      const defaultBudget = mode === "subagent" ? MAX_SUBAGENT_WARMUP_TOKENS : MAX_MAIN_WARMUP_TOKENS
      const stage = params.stage?.trim() || "default"
      const trimmed = params.value.trim()
      if (trimmed.length === 0) {
        return {
          published: false,
          channel: "none",
          stage,
          fingerprint: "",
          value: "",
          tokens: 0,
          truncated: false,
          reason: "empty",
        }
      }

      const bounded = boundOnboardingValue(trimmed, params.maxTokens ?? defaultBudget)
      const fingerprint = fingerprintWarmupText(bounded.value)

      if (typeof params.generation === "number" && Number.isFinite(params.generation)) {
        const latestGen = latestGenBySession.get(params.sessionID) ?? 0
        if (params.generation < latestGen) {
          return {
            published: false,
            channel: "none",
            stage,
            fingerprint,
            ...bounded,
            reason: "superseded",
          }
        }
        setBoundedCache(latestGenBySession, params.sessionID, params.generation)
      }

      const dedupKey = `${params.sessionID}\0${stage}\0${fingerprint}`
      if (seenKeys.has(dedupKey)) {
        return {
          published: false,
          channel: "none",
          stage,
          fingerprint,
          ...bounded,
          reason: "deduplicated",
        }
      }

      const existingInflight = inflightKeys.get(dedupKey)
      if (existingInflight) {
        await existingInflight.catch(() => undefined)
        return {
          published: false,
          channel: "none",
          stage,
          fingerprint,
          ...bounded,
          reason: "deduplicated",
        }
      }

      const executePublish = async (): Promise<PublishWarmupResult> => {
        if (targets.entryPut) {
          const key = params.key ?? SUBSTRATE_ONBOARDING_ENTRY_KEY
          if (!VALID_INSTRUCTION_ENTRY_KEY_RE.test(key)) {
            throw new RangeError(
              `Invalid instructions.entry key "${key}": must match ${VALID_INSTRUCTION_ENTRY_KEY_RE.source}`,
            )
          }
          await targets.entryPut({ sessionID: params.sessionID, key, value: bounded.value })
          setBoundedCache(seenKeys, dedupKey, bounded.value)
          return {
            published: true,
            channel: "instructions_entry",
            stage,
            fingerprint,
            ...bounded,
          }
        }

        if (targets.synthetic) {
          await targets.synthetic({
            sessionID: params.sessionID,
            text: bounded.value,
            description:
              mode === "subagent"
                ? `Hivemind L0/L1 subagent warm-up${params.role ? ` (${params.role})` : ""}`
                : "Hivemind L0/L1 session warm-up",
            metadata: {
              source: HIVEMIND_WARMUP_SYNTHETIC_SOURCE,
              mode,
              ...(params.role ? { role: params.role } : {}),
              stage,
              fingerprint,
            },
            resume: false,
          })
          setBoundedCache(seenKeys, dedupKey, bounded.value)
          return {
            published: true,
            channel: "synthetic",
            stage,
            fingerprint,
            ...bounded,
          }
        }

        return {
          published: false,
          channel: "none",
          stage,
          fingerprint,
          ...bounded,
          reason: "no_channel",
        }
      }

      const promise = executePublish()
      inflightKeys.set(dedupKey, promise)
      try {
        return await promise
      } finally {
        if (inflightKeys.get(dedupKey) === promise) inflightKeys.delete(dedupKey)
      }
    },
    clearSession(sessionID: string): void {
      latestGenBySession.delete(sessionID)
      for (const k of seenKeys.keys()) {
        if (k.startsWith(`${sessionID}\0`)) seenKeys.delete(k)
      }
      for (const k of inflightKeys.keys()) {
        if (k.startsWith(`${sessionID}\0`)) inflightKeys.delete(k)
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

export function extractPromptHintText(prompt: unknown): string | undefined {
  const raw = readPromptText(prompt).replace(/\s+/g, " ").trim()
  if (!raw) return undefined
  const clean = sanitizeHumanText(raw)
  return clean ? clean.slice(0, 240) : undefined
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
  readonly mode?: "main" | "subagent"
  readonly role?: string
  readonly hints?: PromptTaskHints
  readonly maxTokens?: number
}): { readonly markdown: string; readonly tokens: number; readonly truncated: boolean } {
  const effectiveMode: "main" | "subagent" =
    params.mode === "subagent" || params.orient?.mode === "subagent" ? "subagent" : "main"
  const ceiling = effectiveMode === "subagent" ? MAX_SUBAGENT_WARMUP_TOKENS : MAX_MAIN_WARMUP_TOKENS
  const maxTokens = Math.min(ceiling, Math.max(40, Math.floor(params.maxTokens ?? ceiling)))
  const repoLabel = sanitizeHumanText(
    params.orient?.repo || params.projectRoot.split(/[\\/]/).filter(Boolean).pop() || "repository",
    "repository",
  )

  if (params.orient?.summary_markdown && params.orient.summary_markdown.trim().length > 0) {
    const rawSummary = params.orient.summary_markdown.trim()
    const withTools = rawSummary.includes("hivemind_search") && rawSummary.includes("hivemind_traverse")
      ? rawSummary
      : `${rawSummary}\n${WARMUP_TOOLS_LINE}`
    const bounded = boundOnboardingValue(withTools, maxTokens)
    return {
      markdown: bounded.value,
      tokens: bounded.tokens,
      truncated: bounded.truncated,
    }
  }

  const lines: string[] = []
  if (params.orient) {
    const branch = sanitizeHumanText(params.orient.branch || "HEAD")
    const head = params.orient.head_sha ? params.orient.head_sha.slice(0, 12) : "unborn"
    if (effectiveMode === "subagent") {
      const roleLabel = sanitizeHumanText(params.role || params.orient.role || "subagent")
      lines.push(`## Hivemind Subagent Warm-Up (${roleLabel}) · \`${repoLabel}\` (${branch} @ ${head})`)
    } else {
      lines.push(`## Hivemind Orient · \`${repoLabel}\` (${branch} @ ${head})`)
    }
    if (params.orient.receipt) {
      lines.push(`- Receipt: ${sanitizeHumanText(params.orient.receipt)}`)
    }
    if (params.orient.active_loop) {
      lines.push(`- Loop: ${sanitizeHumanText(params.orient.active_loop)}`)
    }
    if (params.orient.sibling_overlap_alert) {
      lines.push(`- Overlap: ${sanitizeHumanText(params.orient.sibling_overlap_alert)}`)
    }
    for (const wu of (params.orient.active_work_units ?? []).slice(0, 2)) {
      lines.push(`- WorkUnit [${wu.status}] ${wu.id}: ${sanitizeHumanText(wu.title).slice(0, 72)}`)
    }
    for (const c of (params.orient.recent_commits ?? []).slice(0, 2)) {
      if (typeof c === "string") {
        lines.push(`- Commit: ${sanitizeHumanText(c).slice(0, 96)}`)
      } else {
        lines.push(`- Commit ${c.sha.slice(0, 8)} [${c.sector}]: ${sanitizeHumanText(c.summary).slice(0, 72)}`)
      }
    }
    const patternPitfalls = (params.orient.active_patterns ?? []).map(
      (p) => `(${p.category}): ${sanitizeHumanText(p.fix_rule).slice(0, 80)}`,
    )
    const fallbackPitfalls =
      patternPitfalls.length > 0
        ? patternPitfalls
        : (params.orient.pitfalls ?? []).map((p) => sanitizeHumanText(p).slice(0, 96))
    for (const p of fallbackPitfalls.slice(0, 2)) {
      lines.push(`- Pitfall ${p}`)
    }
    for (const d of (params.orient.active_decisions ?? []).slice(0, 1)) {
      lines.push(`- Decision: ${sanitizeHumanText(d.summary).slice(0, 80)}`)
    }
  } else {
    if (effectiveMode === "subagent") {
      const roleLabel = params.role ? ` (${sanitizeHumanText(params.role)})` : ""
      lines.push(`## Hivemind Subagent Warm-Up${roleLabel} · \`${repoLabel}\` (warming up)`)
      if (params.hints && params.hints.focusPaths.length > 0) {
        lines.push(`- Scope: ${params.hints.focusPaths.slice(0, 4).map((p) => `\`${p}\``).join(", ")}`)
      }
    } else {
      lines.push(`## Hivemind Orient · \`${repoLabel}\` (warming up)`)
    }
  }
  lines.push(WARMUP_TOOLS_LINE)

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
  readonly mode?: "main" | "subagent"
  readonly role?: string
  readonly promptHint?: string
  readonly paths?: readonly string[]
  readonly maxTokens?: number
  readonly discoverTimeoutMs?: number
  readonly orientTimeoutMs?: number
  readonly discoverDaemon?: (opts?: { readonly homeDir?: string; readonly timeoutMs?: number }) => Promise<DaemonConnectionInfo | null>
  readonly waitForDaemonStart?: () => Promise<DaemonConnectionInfo | null>
  readonly onConnection?: (conn: DaemonConnectionInfo | null) => Promise<void> | void
}): Promise<DaemonOrientSummary | null> {
  try {
    const discover = options.discoverDaemon ?? discoverDaemon
    let conn = await discover({ homeDir: options.homeDir, timeoutMs: options.discoverTimeoutMs ?? 800 })
    if (!conn && options.waitForDaemonStart) {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        conn = await Promise.race([
          options.waitForDaemonStart().catch(() => null),
          new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), 2_500)
            timer.unref?.()
          }),
        ])
      } finally {
        if (timer !== undefined) clearTimeout(timer)
      }
    }
    if (options.onConnection) {
      try {
        await options.onConnection(conn)
      } catch {
        // intentional: MCP reload callback must never break orientation fetch
      }
    }
    if (!conn) return null
    const mode: "main" | "subagent" = options.mode === "subagent" ? "subagent" : "main"
    const ceiling = mode === "subagent" ? MAX_SUBAGENT_WARMUP_TOKENS : MAX_MAIN_WARMUP_TOKENS
    return await callMcpTool<DaemonOrientSummary>(
      "hivemind_orient",
      {
        repo: options.projectRoot,
        mode,
        ...(options.role ? { role: options.role } : {}),
        ...(options.promptHint ? { prompt_hint: options.promptHint } : {}),
        ...(options.paths && options.paths.length > 0 ? { scope_paths: options.paths, paths: options.paths } : {}),
        max_tokens: Math.min(ceiling, Math.max(80, options.maxTokens ?? ceiling)),
      },
      { homeDir: options.homeDir, autoStart: false, timeoutMs: options.orientTimeoutMs ?? 4_500 },
    )
  } catch {
    // intentional: stopped or unreachable daemon degrades cleanly to minimal Hop-0 summary
    return null
  }
}
