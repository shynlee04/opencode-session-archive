import { chmodSync, existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import path from "node:path"
import { ValidationError } from "../../core/index.ts"
import { randomTokenHex32, timingSafeTokenEqual } from "../../core/crypto.ts"
import { ensureDaemonHomeDir } from "./lock.ts"

export interface DaemonTokenPair {
  readonly token: string
  readonly tokenFile: string
}

export type RequestAuthOutcome =
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly status: 401 | 403
      readonly code: "FORBIDDEN_HOST" | "QUERY_TOKEN_FORBIDDEN" | "UNAUTHORIZED"
      readonly message: string
    }

const LOOPBACK_HOST_HEADER_RE = /^(?:127\.0\.0\.1|localhost)(?::(\d{1,5}))?$/i

export function daemonTokenPath(homeDir: string): string {
  return path.join(homeDir, "token")
}

export function assertLoopbackHostBind(host: string): "127.0.0.1" {
  const trimmed = host.trim()
  if (trimmed !== "127.0.0.1") {
    throw new ValidationError(
      `Loopback daemon must bind strictly to 127.0.0.1 (got "${host}")`,
      "host",
    )
  }
  return "127.0.0.1"
}

export function ensureDaemonToken(homeDirInput?: string): DaemonTokenPair {
  const homeDir = ensureDaemonHomeDir(homeDirInput)
  const tokenFile = daemonTokenPath(homeDir)

  if (existsSync(tokenFile)) {
    const existing = readFileSync(tokenFile, "utf8").trim()
    if (existing.length >= 32) {
      chmodSync(tokenFile, 0o600)
      return { token: existing, tokenFile }
    }
  }

  const token = randomTokenHex32()
  const tmpPath = path.join(homeDir, `.token.tmp-${process.pid}-${Date.now()}`)
  try {
    writeFileSync(tmpPath, `${token}\n`, { encoding: "utf8", mode: 0o600 })
    chmodSync(tmpPath, 0o600)
    renameSync(tmpPath, tokenFile)
    chmodSync(tokenFile, 0o600)
  } catch (err) {
    try {
      unlinkSync(tmpPath)
    } catch {
      // intentional: best-effort temp token cleanup
    }
    throw err
  }
  return { token, tokenFile }
}

export function isAllowedLoopbackHostHeader(hostHeader: string | null): boolean {
  if (!hostHeader) return false
  const trimmed = hostHeader.trim()
  const match = LOOPBACK_HOST_HEADER_RE.exec(trimmed)
  if (!match) return false
  if (match[1] !== undefined) {
    const port = Number.parseInt(match[1], 10)
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false
  }
  return true
}

export function parseRequestUrl(rawUrl: string): URL {
  try {
    return new URL(rawUrl)
  } catch (err) {
    throw new ValidationError(
      `Invalid request URL: ${err instanceof Error ? err.message : String(err)}`,
      "url",
    )
  }
}

export function authorizeDaemonRequest(
  req: Request,
  expectedToken: string,
  options: { readonly requireBearer?: boolean; readonly parsedUrl?: URL } = {},
): RequestAuthOutcome {
  const hostHeader = req.headers.get("host")
  if (!isAllowedLoopbackHostHeader(hostHeader)) {
    return {
      ok: false,
      status: 403,
      code: "FORBIDDEN_HOST",
      message: "Forbidden non-loopback Host header",
    }
  }

  const url = options.parsedUrl ?? parseRequestUrl(req.url)
  if (url.searchParams.has("token")) {
    return {
      ok: false,
      status: 401,
      code: "QUERY_TOKEN_FORBIDDEN",
      message: "Query-string ?token= authentication is forbidden",
    }
  }

  if (options.requireBearer === false) {
    return { ok: true }
  }

  const authHeader = req.headers.get("authorization") ?? ""
  const match = /^Bearer\s+(\S+)$/.exec(authHeader.trim())
  if (!match || !timingSafeTokenEqual(expectedToken, match[1]!)) {
    return {
      ok: false,
      status: 401,
      code: "UNAUTHORIZED",
      message: "Missing or invalid Authorization Bearer token",
    }
  }

  return { ok: true }
}

export function jsonResponse(
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...extraHeaders,
    },
  })
}
