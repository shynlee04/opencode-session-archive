import { existsSync, realpathSync, statSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  discoverDaemon,
  ensureDaemonRunning,
  type DaemonConnectionInfo,
} from "../../daemon/client.ts"
import { resolveHivemindHome } from "../../store/index.ts"
import type { ParsedCliArgs } from "./parse.ts"
import type { CliCommandOutcome } from "./render.ts"

export interface LaunchdLauncherInfo {
  readonly bunBin: string
  readonly cliEntry: string
  readonly pathEnv: string
}

export interface McpStdioEntryConfig {
  readonly command: string
  readonly args: readonly string[]
  readonly env?: Readonly<Record<string, string>>
}

const BUN_BINARY_BASENAME_RE = /^bun(?:\.exe)?$/i

function safeRealpathOrSame(target: string): string {
  try {
    return realpathSync(target)
  } catch {
    // intentional: missing or unresolvable symlink keeps logical absolute path
    return target
  }
}

function isRegularFile(target: string): boolean {
  try {
    return statSync(target).isFile()
  } catch {
    // intentional: missing or inaccessible candidate path is treated as absent
    return false
  }
}

export function isBunBinaryPath(candidate: string): boolean {
  const trimmed = candidate.trim()
  if (!trimmed || !isRegularFile(trimmed)) return false
  if (!BUN_BINARY_BASENAME_RE.test(path.basename(trimmed))) return false
  const resolved = safeRealpathOrSame(trimmed)
  return BUN_BINARY_BASENAME_RE.test(path.basename(resolved))
}

export function resolveLaunchdBunCommand(userHome: string): string {
  const homeBun = path.join(userHome, ".bun", "bin", "bun")
  const whichBun = typeof Bun.which === "function" ? Bun.which("bun") : null
  const trustedCandidates = [homeBun, "/opt/homebrew/bin/bun", "/usr/local/bin/bun"]
  const rawBun =
    (typeof process.versions.bun === "string" && isBunBinaryPath(process.execPath) ? process.execPath : null) ??
    trustedCandidates.find((candidate) => isRegularFile(candidate)) ??
    (whichBun && isRegularFile(whichBun) ? whichBun : null) ??
    homeBun
  return safeRealpathOrSame(rawBun)
}

export function resolveLaunchdLauncher(homeDirOverride?: string): LaunchdLauncherInfo {
  const userHome = homeDirOverride?.trim() || process.env.HOME?.trim() || os.homedir()
  const bunBin = resolveLaunchdBunCommand(userHome)

  const cliSourceCandidate = path.resolve(import.meta.dir, "../index.ts")
  const whichHivemind = typeof Bun.which === "function" ? Bun.which("hivemind") : null
  const rawCli = isRegularFile(cliSourceCandidate)
    ? cliSourceCandidate
    : (whichHivemind && isRegularFile(whichHivemind) ? whichHivemind : cliSourceCandidate)
  const cliEntry = safeRealpathOrSame(rawCli)

  const pathParts: string[] = []
  const seen = new Set<string>()
  const addDir = (dir: string) => {
    const clean = dir.trim()
    if (!clean || seen.has(clean)) return
    seen.add(clean)
    pathParts.push(clean)
  }
  addDir(path.dirname(bunBin))
  addDir(path.join(userHome, ".bun", "bin"))
  addDir("/opt/homebrew/bin")
  addDir("/usr/local/bin")
  addDir("/usr/bin")
  addDir("/bin")
  addDir("/usr/sbin")
  addDir("/sbin")

  return {
    bunBin,
    cliEntry,
    pathEnv: pathParts.join(path.delimiter),
  }
}

export function buildMcpStdioServerConfig(options: {
  readonly command?: string
  readonly hivemindHome?: string
  readonly homeDir?: string
  readonly includeEnv?: boolean
} = {}): McpStdioEntryConfig {
  const tailArgs = options.hivemindHome
    ? ["mcp-stdio", "--hivemind-home", options.hivemindHome]
    : ["mcp-stdio"]

  // Omit "type" on stdio entries for claude-agent-acp compatibility
  if (options.command?.trim()) {
    return {
      command: options.command.trim(),
      args: tailArgs,
    }
  }

  const launcher = resolveLaunchdLauncher(options.homeDir)
  return {
    command: launcher.bunBin,
    args: ["run", launcher.cliEntry, ...tailArgs],
    ...(options.includeEnv !== false ? { env: { PATH: launcher.pathEnv } } : {}),
  }
}

async function postRawMcp(conn: DaemonConnectionInfo, rawBody: string): Promise<Response> {
  return await fetch(`${conn.baseUrl}/mcp`, {
    method: "POST",
    headers: {
      Host: `${conn.host}:${conn.port}`,
      Authorization: `Bearer ${conn.token}`,
      "content-type": "application/json",
    },
    body: rawBody,
  })
}

function resolveMcpRepoArgument(raw: string, cwd: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return raw
  if (trimmed === "." || trimmed === ".." || trimmed.startsWith("./") || trimmed.startsWith("../")) {
    return safeRealpathOrSame(path.resolve(cwd, trimmed))
  }
  if (path.isAbsolute(trimmed)) return trimmed
  if (trimmed.includes("/") || trimmed.includes("\\")) {
    const candidate = path.resolve(cwd, trimmed)
    if (existsSync(candidate)) return safeRealpathOrSame(candidate)
  }
  return trimmed
}

function rewriteMcpStdioPayloadForClientCwd(parsed: unknown, rawTrimmed: string, cwd: string): string {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return rawTrimmed
  const req = parsed as Record<string, unknown>
  if (req.method !== "tools/call") return rawTrimmed
  const params = req.params
  if (!params || typeof params !== "object" || Array.isArray(params)) return rawTrimmed
  const args = (params as Record<string, unknown>).arguments
  if (!args || typeof args !== "object" || Array.isArray(args)) return rawTrimmed
  const argsRec = args as Record<string, unknown>

  let mutated = false
  const nextArgs: Record<string, unknown> = { ...argsRec }
  for (const key of ["repo", "repo_path"] as const) {
    const val = nextArgs[key]
    if (typeof val === "string" && val.trim().length > 0) {
      const resolved = resolveMcpRepoArgument(val, cwd)
      if (resolved !== val) {
        nextArgs[key] = resolved
        mutated = true
      }
    }
  }
  if (!mutated) return rawTrimmed
  return JSON.stringify({
    ...req,
    params: {
      ...(params as Record<string, unknown>),
      arguments: nextArgs,
    },
  })
}

export async function processMcpStdioLine(
  rawLine: string,
  homeDir: string,
  cachedConn?: DaemonConnectionInfo,
  clientCwd: string = process.cwd(),
): Promise<{ readonly responseLine: string | null; readonly conn: DaemonConnectionInfo }> {
  const trimmed = rawLine.trim()
  let activeConn = cachedConn ?? (await ensureDaemonRunning({ homeDir }))

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    // intentional: invalid JSON-RPC line produces standard -32700 parse error without crashing bridge
    return {
      responseLine: JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error: invalid JSON" },
      }),
      conn: activeConn,
    }
  }

  const outboundBody = rewriteMcpStdioPayloadForClientCwd(parsed, trimmed, clientCwd)

  const isNotification =
    Boolean(parsed) &&
    typeof parsed === "object" &&
    !Array.isArray(parsed) &&
    (parsed as Record<string, unknown>).id === undefined &&
    typeof (parsed as Record<string, unknown>).method === "string"

  let res: Response
  try {
    res = await postRawMcp(activeConn, outboundBody)
  } catch {
    // intentional: daemon may have restarted on a new port; re-ensure connection once
    activeConn = await ensureDaemonRunning({ homeDir })
    res = await postRawMcp(activeConn, outboundBody)
  }

  if (res.status === 401) {
    activeConn = (await discoverDaemon({ homeDir })) ?? (await ensureDaemonRunning({ homeDir }))
    res = await postRawMcp(activeConn, outboundBody)
  }

  const bodyText = await res.text()
  if (isNotification) {
    return { responseLine: null, conn: activeConn }
  }

  if (!res.ok) {
    const reqId =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? ((parsed as Record<string, unknown>).id ?? null)
        : null
    return {
      responseLine: JSON.stringify({
        jsonrpc: "2.0",
        id: reqId,
        error: { code: -32603, message: `Daemon HTTP ${res.status}: ${bodyText.slice(0, 200)}` },
      }),
      conn: activeConn,
    }
  }

  return { responseLine: bodyText.trim(), conn: activeConn }
}

export async function runMcpStdioCommand(
  args: ParsedCliArgs,
  stdinText: string | undefined,
  homeDirInput?: string,
): Promise<CliCommandOutcome> {
  const homeDir = resolveHivemindHome(args.hivemindHome ?? homeDirInput)
  let conn = await ensureDaemonRunning({ homeDir })

  if (stdinText !== undefined) {
    const outLines: string[] = []
    for (const line of stdinText.split(/\r?\n/)) {
      if (!line.trim()) continue
      const res = await processMcpStdioLine(line, homeDir, conn)
      conn = res.conn
      if (res.responseLine !== null) {
        outLines.push(`${res.responseLine}\n`)
      }
    }
    return { exitCode: 0, stdout: outLines.join(""), stderr: "" }
  }

  const reader = Bun.stdin.stream().getReader()
  const decoder = new TextDecoder()
  let buffer = ""

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      buffer += decoder.decode(value, { stream: true })
      let nlIdx = buffer.indexOf("\n")
      while (nlIdx !== -1) {
        const line = buffer.slice(0, nlIdx)
        buffer = buffer.slice(nlIdx + 1)
        if (line.trim().length > 0) {
          const res = await processMcpStdioLine(line, homeDir, conn)
          conn = res.conn
          if (res.responseLine !== null) {
            process.stdout.write(`${res.responseLine}\n`)
          }
        }
        nlIdx = buffer.indexOf("\n")
      }
    }
    buffer += decoder.decode()
    if (buffer.trim().length > 0) {
      const res = await processMcpStdioLine(buffer, homeDir, conn)
      conn = res.conn
      if (res.responseLine !== null) {
        process.stdout.write(`${res.responseLine}\n`)
      }
    }
  } finally {
    reader.releaseLock()
  }

  return { exitCode: 0, stdout: "", stderr: "" }
}
