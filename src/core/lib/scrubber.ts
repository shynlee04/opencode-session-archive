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
  "end_head_sha",
  "checked_at_head_sha",
  "repair_commit_sha",
  "superseded_by_sha",
  "expected_sha256",
  "sha256",
  "covered_digest",
  "semantic_hash",
  "tree_digest",
  "content_fingerprint",
  "contract_fingerprint",
])

const INLINE_CHECKSUM_KEY_RE = new RegExp(
  `(?:${[...CHECKSUM_FIELD_NAMES].join("|")})["']?\\s*[:=]\\s*["']?$`,
  "i",
)

const BENIGN_TOKEN_QUALIFIERS = new Set([
  "max",
  "min",
  "live",
  "input",
  "output",
  "prompt",
  "completion",
  "cache",
  "total",
  "estimate",
  "budget",
  "count",
  "limit",
  "ceiling",
  "ratio",
  "usage",
  "window",
  "size",
  "cap",
])
const SENSITIVE_KEY_WORDS = new Set([
  "secret",
  "secrets",
  "password",
  "passwords",
  "passwd",
  "auth",
  "authorization",
  "cookie",
  "cookies",
  "apikey",
  "apikeys",
  "privatekey",
  "privatekeys",
  "accesskey",
  "accesskeys",
  "authtoken",
  "accesstoken",
  "refreshtoken",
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
const AUTH_HEADER_PREFIX_RE =
  /(["']?)Authorization\1\s*:\s*(?:(["'])(?:Bearer|Basic|Token)\s+(?:[^"'\\\r\n]|\\.)+\2|(?:Bearer|Basic|Token)\s+[^\r\n,;]+)/gi
const AUTH_HEADER_GENERIC_RE =
  /(["']?)Authorization\1\s*:\s*(?:(["'])(?!\[REDACTED:[A-Z0-9_]+\]\2)(?:[^"'\\\r\n]|\\.)+\2|(?!["']?\[REDACTED:[A-Z0-9_]+\](?:["']|[,;\r\n]|$))[^\r\n,;]+)/gi
const BEARER_RE = /\bBearer\s+(?!\[REDACTED:[A-Z0-9_]+\](?:\s|[,;\r\n]|$))[A-Za-z0-9._~+/=-]{8,}/gi
const BASIC_RE = /\bBasic\s+(?!\[REDACTED:[A-Z0-9_]+\](?:\s|[,;\r\n]|$))[A-Za-z0-9+/=]{8,}/gi
const REDACTED_PLACEHOLDER_RE = /^\[REDACTED:[A-Z0-9_]+\]$/
const ENV_PAIR_RE =
  /(^|[\s,{])(["']?)([A-Za-z][A-Za-z0-9_.-]{1,63})\2\s*([:=])\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s,;\r\n}]+)/g
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g
const HIGH_ENTROPY_TOKEN_RE =
  /(?<![A-Za-z0-9+/_-])(?=[A-Za-z0-9+/_=-]{32,})[A-Za-z0-9+/_-]+={0,2}(?![A-Za-z0-9+/_=-])/g
const PURE_HEX_32_RE = /^[0-9a-fA-F]{32,}$/
const VALID_40_HEX_RE = /^[0-9a-fA-F]{40}$/
const VALID_64_HEX_RE = /^[0-9a-fA-F]{64}$/
const LOWER_PATH_SEGMENT_RE = /^(?:\.{1,2}|[a-z0-9_.-]+)$/
const PASCAL_DIR_SEGMENT_RE = /^[A-Z][a-z]+(?:[-_]?[A-Z][a-z]+)*$/
const PASCAL_FILE_SEGMENT_RE = /^[A-Z][a-z]+(?:[-_]?[A-Z][a-z]+)*(?:\.[a-z][a-z0-9]{0,7})?$/
const UPPER_DOC_FILE_RE = /^[A-Z][A-Z0-9_-]*\.[a-z][a-z0-9]{0,7}$/
const STANDARD_EXT_RE = /\.[a-z][a-z0-9]{0,7}$/
const WINDOWS_HOME_RE = /[A-Za-z]:\\Users\\[^\\/\r\n]+([\\/][^\r\n"'\s,}]*)?/g
const UNIX_HOME_RE = /(?:\/Users|\/home)\/[^/\s"'\r\n,}:]+/g

function splitKeyWords(rawKey: string): string[] {
  return rawKey
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

function isSensitiveKeyName(rawKey: string): boolean {
  const words = splitKeyWords(rawKey)
  if (words.length === 0 || words[0] === "tok") return false
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i]!
    if (SENSITIVE_KEY_WORDS.has(word)) return true
    if (
      (word === "api" || word === "private" || word === "access" || word === "signing") &&
      (words[i + 1] === "key" || words[i + 1] === "keys")
    ) {
      return true
    }
  }
  if (words.includes("token")) {
    return !words.some((w) => BENIGN_TOKEN_QUALIFIERS.has(w))
  }
  return false
}

function hasUpperLowerDigit(value: string): boolean {
  return /[A-Z]/.test(value) && /[a-z]/.test(value) && /[0-9]/.test(value)
}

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
  if (!token.includes("/") || token.includes("=") || token.includes("+") || token.includes("//")) {
    return false
  }
  const trimmed = token.startsWith("/") ? token.slice(1) : token
  if (!trimmed || trimmed.endsWith("/")) return false
  const segments = trimmed.split("/")
  if (segments.length < 2 || segments.some((s) => s.length === 0)) return false

  const dirSegments = segments.slice(0, -1)
  const fileSegment = segments[segments.length - 1]!
  const allLowerDirs = dirSegments.every((seg) => LOWER_PATH_SEGMENT_RE.test(seg))

  for (const seg of segments) {
    if (seg.length >= 10 && hasUpperLowerDigit(seg)) return false
  }

  for (const seg of dirSegments) {
    if (LOWER_PATH_SEGMENT_RE.test(seg)) continue
    if (PASCAL_DIR_SEGMENT_RE.test(seg) && !hasUpperLowerDigit(seg)) continue
    return false
  }

  const validFileSegment =
    LOWER_PATH_SEGMENT_RE.test(fileSegment) ||
    (PASCAL_FILE_SEGMENT_RE.test(fileSegment) && !hasUpperLowerDigit(fileSegment)) ||
    UPPER_DOC_FILE_RE.test(fileSegment)
  if (!validFileSegment) return false

  if (hasUpperLowerDigit(token) && shannonEntropy(token) >= 4.0) {
    if (!(allLowerDirs && STANDARD_EXT_RE.test(fileSegment))) {
      return false
    }
  }
  return true
}

function isExemptHighEntropyToken(token: string, precedingContext: string, exemptChecksumField: boolean): boolean {
  if (VALID_40_HEX_RE.test(token)) return true
  if (isProgrammaticId(token)) return true
  if (VALID_64_HEX_RE.test(token) && exemptChecksumField) return true
  if (VALID_64_HEX_RE.test(token) && INLINE_CHECKSUM_KEY_RE.test(precedingContext)) {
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
    .replace(/(["']?)Authorization\1\s*:\s*(["']?)\[REDACTED:[A-Z0-9_]+\]\2/gi, "")
    .replace(/\b(?:Bearer|Basic)\s+\[REDACTED:[A-Z0-9_]+\]/gi, "")
    .replace(
      /(["']?)([A-Za-z][A-Za-z0-9_.-]{0,63})\1\s*[:=]\s*(["']?)\[REDACTED:[A-Z0-9_]+\]\3/g,
      (full, _kq: string, key: string) => (isSensitiveKeyName(key) ? "" : full),
    )
    .replace(/\[REDACTED:[A-Z0-9_]+\]/g, "")
    .replace(/[\s"'`={},:;()[\]<>-]+/g, "")
  return withoutPrefixes.length === 0
}

function formatAuthHeaderReplacement(keyQuote: string, valQuote: string): string {
  const kq = keyQuote || ""
  const vq = valQuote || kq
  const formattedKey = kq ? `${kq}Authorization${kq}` : "Authorization"
  const formattedVal = vq ? `${vq}[REDACTED:AUTH_HEADER]${vq}` : "[REDACTED:AUTH_HEADER]"
  return `${formattedKey}: ${formattedVal}`
}

function scrubWithContext(raw: string, opts: ScrubOptions): string {
  const secretClasses = new Set<string>()
  let text = raw

  const trackReplace = (pattern: RegExp, secretClass: string, replacer: string | ((...args: string[]) => string)) => {
    text = text.replace(pattern, (...args: unknown[]) => {
      secretClasses.add(secretClass)
      if (typeof replacer === "string") return replacer
      return replacer(...args.map((a) => String(a ?? "")))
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

  trackReplace(AUTH_HEADER_PREFIX_RE, "AUTH_HEADER", (_m, kq, vq) => formatAuthHeaderReplacement(kq, vq))
  trackReplace(AUTH_HEADER_GENERIC_RE, "AUTH_HEADER", (_m, kq, vq) => formatAuthHeaderReplacement(kq, vq))
  trackReplace(BEARER_RE, "BEARER_TOKEN", "Bearer [REDACTED:BEARER_TOKEN]")
  trackReplace(BASIC_RE, "BASIC_AUTH", "Basic [REDACTED:BASIC_AUTH]")

  text = text.replace(
    ENV_PAIR_RE,
    (full, prefix: string, keyQuote: string, key: string, sep: string, val: string) => {
      if (!isSensitiveKeyName(key)) return full
      const valQuote =
        (val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")) ? val[0]! : ""
      const trimmedVal = valQuote ? val.slice(1, -1) : val
      if (
        !trimmedVal ||
        trimmedVal === "null" ||
        trimmedVal === "undefined" ||
        REDACTED_PLACEHOLDER_RE.test(trimmedVal)
      ) {
        return full
      }
      secretClasses.add("ENV_SECRET")
      const spacedSep = sep === ":" ? ": " : "="
      const formattedKey = keyQuote ? `${keyQuote}${key}${keyQuote}` : key
      const formattedVal = keyQuote
        ? `${valQuote || keyQuote}[REDACTED:ENV_SECRET]${valQuote || keyQuote}`
        : "[REDACTED:ENV_SECRET]"
      return `${prefix}${formattedKey}${spacedSep}${formattedVal}`
    },
  )

  text = text.replace(EMAIL_RE, () => {
    secretClasses.add("EMAIL")
    return "[REDACTED:EMAIL]"
  })

  text = text.replace(HIGH_ENTROPY_TOKEN_RE, (token, offset: number, whole: string) => {
    const before = whole.slice(Math.max(0, offset - 64), offset)
    if (isExemptHighEntropyToken(token, before, opts.exemptChecksumField === true)) {
      return token
    }
    const entropy = shannonEntropy(token)
    const isHighEntropy = PURE_HEX_32_RE.test(token) ? entropy >= 3.0 : entropy >= 4.5
    if (isHighEntropy) {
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
    if (fieldName !== undefined && isSensitiveKeyName(fieldName)) {
      const trimmed = value.trim()
      if (!trimmed || REDACTED_PLACEHOLDER_RE.test(trimmed)) return value
      return "[REDACTED:ENV_SECRET]"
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
