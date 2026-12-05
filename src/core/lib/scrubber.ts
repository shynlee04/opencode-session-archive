import { SecretRedactionRefusalError } from "./errors.ts"
import { isProgrammaticId } from "./ids.ts"

export interface ScrubOptions {
  readonly allowSecretOnly?: boolean
  readonly exemptChecksumField?: boolean
}

const CHECKSUM_FIELD_NAMES = new Set([
  "content_sha256",
  "dirty_tree_digest",
  "covered_paths_sha256_json",
  "tree_sha",
  "commit_sha",
  "git_head_sha",
  "worktree_tree_sha",
  "patch_id",
  "base_head_sha",
  "last_head_sha",
  "start_head_sha",
  "repair_commit_sha",
  "superseded_by_sha",
  "expected_sha256",
  "sha256",
])

const PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|(?=$))/g
const AWS_KEY_RE = /\b(?:AKIA|ASIA|AROA|AIDA)[0-9A-Z]{16}\b/g
const GITHUB_TOKEN_RE = /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g
const OPENAI_STRIPE_KEY_RE = /\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g
const GOOGLE_KEY_RE = /\bAIza[0-9A-Za-z_-]{20,}\b/g
const SLACK_TOKEN_RE = /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g
const JWT_RE = /\beyJ[A-Za-z0-9_-]{4,}\.eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]+\b/g
const URL_CREDS_RE = /\b([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/g
const AUTH_HEADER_PREFIX_RE = /\bAuthorization\s*:\s*(?:Bearer|Basic|Token)\s+[^\r\n,;]+/gi
const AUTH_HEADER_GENERIC_RE = /\bAuthorization\s*:\s*(?!\[REDACTED:)[^\r\n,;]+/gi
const BEARER_RE = /\bBearer\s+(?!\[REDACTED:)[A-Za-z0-9._~+/=-]{8,}/gi
const BASIC_RE = /\bBasic\s+(?!\[REDACTED:)[A-Za-z0-9+/=]{8,}/gi
const ENV_PAIR_RE =
  /(^|[\s,{])([A-Za-z0-9_.-]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY|AUTH|COOKIE)(?:_[0-9A-Za-z]+)*)\s*([:=])\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s,;\r\n}]+)/gi
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g
const HIGH_ENTROPY_TOKEN_RE = /\b[A-Za-z0-9+/_=-]{32,}\b/g
const VALID_40_HEX_RE = /^[0-9a-fA-F]{40}$/
const VALID_64_HEX_RE = /^[0-9a-fA-F]{64}$/
const WINDOWS_HOME_RE = /[A-Za-z]:\\Users\\[^\\/\r\n]+([\\/][^\r\n"'\s,}]*)?/g
const UNIX_HOME_RE = /(?:\/Users|\/home)\/[^/\s"'\r\n,}:]+/g

function shannonEntropy(value: string): number {
  if (value.length === 0) return 0
  const counts = new Map<string, number>()
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!
    counts.set(ch, (counts.get(ch) ?? 0) + 1)
  }
  let entropy = 0
  const len = value.length
  for (const count of counts.values()) {
    const p = count / len
    entropy -= p * Math.log2(p)
  }
  return entropy
}

function isLikelyPathToken(token: string): boolean {
  if (!token.includes("/")) return false
  // Base64 strings can include '/', whereas repo paths start with lowercase segments or contain dots.
  return /^[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)+$/i.test(token) && !token.endsWith("=")
}

function isExemptHighEntropyToken(token: string, precedingContext: string, exemptChecksumField: boolean): boolean {
  if (VALID_40_HEX_RE.test(token)) return true
  if (isProgrammaticId(token)) return true
  if (VALID_64_HEX_RE.test(token) && exemptChecksumField) return true
  if (
    VALID_64_HEX_RE.test(token) &&
    /(?:content_sha256|dirty_tree_digest|covered_paths_sha256_json|tree_sha|commit_sha|git_head_sha|worktree_tree_sha|patch_id|sha256)["']?\s*[:=]\s*["']?$/i.test(
      precedingContext,
    )
  ) {
    return true
  }
  if (isLikelyPathToken(token)) return true
  return false
}

function normalizeHomePaths(raw: string): string {
  let out = raw.replace(UNIX_HOME_RE, "~")
  out = out.replace(WINDOWS_HOME_RE, (_match, rest: string | undefined) => {
    if (!rest) return "~"
    return `~${rest.replace(/\\/g, "/")}`
  })
  return out
}

function isSecretOnlyResidual(scrubbed: string): boolean {
  const withoutPrefixes = scrubbed
    .replace(/\b(?:Authorization\s*:\s*|Bearer\s+|Basic\s+)\[REDACTED:[A-Z0-9_]+\]/gi, "")
    .replace(
      /\b[A-Za-z0-9_.-]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY|AUTH|COOKIE)(?:_[0-9A-Za-z]+)*\s*[:=]\s*\[REDACTED:[A-Z0-9_]+\]/gi,
      "",
    )
    .replace(/\[REDACTED:[A-Z0-9_]+\]/g, "")
    .replace(/[\s"'`={},:;()[\]<>-]+/g, "")
  return withoutPrefixes.length === 0
}

function scrubWithContext(raw: string, opts: ScrubOptions): string {
  const secretClasses = new Set<string>()
  let text = raw

  const trackReplace = (pattern: RegExp, secretClass: string, replacer: string | ((...args: string[]) => string)) => {
    text = text.replace(pattern, (...args: unknown[]) => {
      secretClasses.add(secretClass)
      if (typeof replacer === "string") return replacer
      return replacer(...(args.map((a) => String(a ?? ""))))
    })
  }

  trackReplace(PRIVATE_KEY_RE, "PRIVATE_KEY", "[REDACTED:PRIVATE_KEY]")
  trackReplace(AWS_KEY_RE, "AWS_KEY", "[REDACTED:AWS_KEY]")
  trackReplace(GITHUB_TOKEN_RE, "GITHUB_TOKEN", "[REDACTED:GITHUB_TOKEN]")
  trackReplace(OPENAI_STRIPE_KEY_RE, "API_KEY", "[REDACTED:API_KEY]")
  trackReplace(GOOGLE_KEY_RE, "GOOGLE_KEY", "[REDACTED:GOOGLE_KEY]")
  trackReplace(SLACK_TOKEN_RE, "SLACK_TOKEN", "[REDACTED:SLACK_TOKEN]")
  trackReplace(JWT_RE, "JWT", "[REDACTED:JWT]")

  text = text.replace(URL_CREDS_RE, (_m, scheme: string) => {
    secretClasses.add("URL_CREDENTIALS")
    return `${scheme}[REDACTED:URL_CREDENTIALS]@`
  })

  trackReplace(AUTH_HEADER_PREFIX_RE, "AUTH_HEADER", "Authorization: [REDACTED:AUTH_HEADER]")
  trackReplace(AUTH_HEADER_GENERIC_RE, "AUTH_HEADER", "Authorization: [REDACTED:AUTH_HEADER]")
  trackReplace(BEARER_RE, "BEARER_TOKEN", "Bearer [REDACTED:BEARER_TOKEN]")
  trackReplace(BASIC_RE, "BASIC_AUTH", "Basic [REDACTED:BASIC_AUTH]")

  text = text.replace(ENV_PAIR_RE, (full, prefix: string, key: string, sep: string, val: string) => {
    const trimmedVal = val.replace(/^["']|["']$/g, "")
    if (
      !trimmedVal ||
      trimmedVal === "null" ||
      trimmedVal === "undefined" ||
      trimmedVal.startsWith("[REDACTED:")
    ) {
      return full
    }
    secretClasses.add("ENV_SECRET")
    const spacedSep = sep === ":" ? ": " : "="
    return `${prefix}${key}${spacedSep}[REDACTED:ENV_SECRET]`
  })

  text = text.replace(EMAIL_RE, () => {
    secretClasses.add("EMAIL")
    return "[REDACTED:EMAIL]"
  })

  text = text.replace(HIGH_ENTROPY_TOKEN_RE, (token, offset: number, whole: string) => {
    const before = whole.slice(Math.max(0, offset - 48), offset)
    if (isExemptHighEntropyToken(token, before, opts.exemptChecksumField === true)) {
      return token
    }
    if (shannonEntropy(token) >= 4.5) {
      secretClasses.add("HIGH_ENTROPY")
      return "[REDACTED:HIGH_ENTROPY]"
    }
    return token
  })

  text = normalizeHomePaths(text)

  if (!opts.allowSecretOnly && secretClasses.size > 0 && isSecretOnlyResidual(text)) {
    throw new SecretRedactionRefusalError(
      `Refused secret-only portable payload (${[...secretClasses].join(", ")})`,
      [...secretClasses],
    )
  }

  return text
}

export function scrubPortableText(raw: string, opts: ScrubOptions = {}): string {
  if (typeof raw !== "string") return ""
  if (raw.length === 0) return ""
  return scrubWithContext(raw, opts)
}

function scrubCoveredPathsJson(rawJson: string, opts: ScrubOptions): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    // intentional: malformed JSON falls back to fail-closed text scrubbing
    return scrubWithContext(rawJson, { ...opts, exemptChecksumField: true })
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return scrubWithContext(rawJson, { ...opts, exemptChecksumField: true })
  }
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    const cleanKey = scrubWithContext(k, { ...opts, allowSecretOnly: true })
    if (typeof v === "string" && VALID_64_HEX_RE.test(v)) {
      out[cleanKey] = v
    } else if (typeof v === "string") {
      out[cleanKey] = scrubWithContext(v, { ...opts, exemptChecksumField: true })
    } else {
      out[cleanKey] = scrubWithContext(String(v ?? ""), { ...opts, exemptChecksumField: true })
    }
  }
  return JSON.stringify(out)
}

function scrubValue(value: unknown, fieldName: string | undefined, opts: ScrubOptions): unknown {
  if (typeof value === "string") {
    if (fieldName === "covered_paths_sha256_json") {
      return scrubCoveredPathsJson(value, opts)
    }
    const isChecksum = fieldName !== undefined && CHECKSUM_FIELD_NAMES.has(fieldName)
    if (isChecksum && (VALID_64_HEX_RE.test(value) || VALID_40_HEX_RE.test(value))) {
      return value
    }
    return scrubWithContext(value, { ...opts, exemptChecksumField: isChecksum || opts.exemptChecksumField })
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubValue(item, fieldName, opts))
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = scrubValue(v, k, opts)
    }
    return out
  }
  return value
}

export function scrubPortableRecord<T>(record: T, opts: ScrubOptions = {}): T {
  return scrubValue(record, undefined, opts) as T
}
