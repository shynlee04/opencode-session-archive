export interface HumanSessionFilterInput {
  readonly depth?: number | null
  readonly parent_run_id?: string | null
  readonly parentRunId?: string | null
  readonly title?: string | null
  readonly promptText?: string | null
  readonly role?: string | null
  readonly harness?: string | null
}

const BARE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const INTERNAL_ID_TITLE_RE = /^(?:ses_[A-Za-z0-9_-]+|run_[a-z0-9-]+_[0-9a-f]{8,}|conv_[A-Za-z0-9_-]+)$/i
export const SUBAGENT_PROMPT_PREFIX_RE =
  /^(?:you are (?:a |an |the )?(?:subagent|delegated|autonomous|tdd|code-review|research|planner|executor|reviewer)\b|you are running as a subagent\b|\[subagent\b|<subagent\b|role:\s*(?:executor|researcher|reviewer|planner|judge|verifier)\b)/i
export const AUTOMATED_PROMPT_PREFIX_RE =
  /^(?:run hivemind stage b\b|#\s*handoff packet\b|orient on\b|you are running as\b)/i
export const BARE_CONTINUATION_RE =
  /^(?:please\s+)?(?:continue|resume|proceed|keep\s+going|go\s+on|next(?:\s+step)?|carry\s+on)(?:\s+with(?:\s+this|\s+that|\s+it)?)?[.!?]*$/i
const NOISE_SESSION_TITLE_RE =
  /^(?:what(?:'s| is)?\s+next\??|ok|okay|yes|no|hi|hello|ping|test|status|thanks?)[.!?]*$/i

export function isHumanTopLevelSession(run: HumanSessionFilterInput): boolean {
  if (typeof run.depth === "number" && Number.isFinite(run.depth) && run.depth > 0) {
    return false
  }
  const parentId = (run.parent_run_id ?? run.parentRunId ?? "").trim()
  if (parentId.length > 0) {
    return false
  }
  if ((run.role ?? "").trim().toLowerCase() === "subagent") {
    return false
  }
  const title = (run.title ?? "").replace(/\s+/g, " ").trim()
  const prompt = (run.promptText ?? "").replace(/\s+/g, " ").trim()
  const primary = title || prompt
  if (!primary) return false
  if (BARE_UUID_RE.test(primary) || INTERNAL_ID_TITLE_RE.test(primary)) return false
  if (SUBAGENT_PROMPT_PREFIX_RE.test(primary) || AUTOMATED_PROMPT_PREFIX_RE.test(primary)) return false
  if (prompt && (SUBAGENT_PROMPT_PREFIX_RE.test(prompt) || AUTOMATED_PROMPT_PREFIX_RE.test(prompt))) return false
  if (NOISE_SESSION_TITLE_RE.test(primary) || BARE_CONTINUATION_RE.test(primary)) return false
  return true
}
