import { createHash } from "node:crypto"
import { readdirSync } from "node:fs"
import path from "node:path"
import type {
  OpenCodeClient,
  PermissionReplyInput,
  SessionCreateInput,
  SessionInboxUser,
  SessionInfo,
  SessionInterruptInput,
  SessionInterruptResponse,
  SessionPromptInput,
} from "@opencode/client"
import type {
  CockpitPermissionDecision,
  HandoffPacket,
  VerificationReceiptOutcome,
  VerificationReceiptRecord,
} from "../rpc.ts"

export const DEFAULT_TEST_TIMEOUT_MS = 120_000
export const DEFAULT_MAX_EXCERPT_CHARS = 2000

export interface CockpitPermissionClient {
  readonly permission: {
    readonly reply: (input: PermissionReplyInput) => Promise<void>
  }
}

export interface CockpitSessionClient {
  readonly session: {
    readonly prompt: (input: SessionPromptInput) => Promise<SessionInboxUser>
    readonly interrupt: (input: SessionInterruptInput) => Promise<SessionInterruptResponse>
    readonly create?: (input?: SessionCreateInput) => Promise<SessionInfo>
  }
}

export type CockpitDispatchClient = CockpitPermissionClient & CockpitSessionClient

type AssertAssignable<To, _From extends To> = true
type _VerifyOpenCodeClientAssignable = AssertAssignable<CockpitDispatchClient, OpenCodeClient>

export interface DispatchPermissionReplyInput {
  readonly sessionID: string
  readonly requestID: string
  readonly decision: PermissionReplyInput["decision"]
  readonly message?: string
}

export type DispatchPermissionReplyResult =
  | { readonly ok: true; readonly status: "replied"; readonly sessionID: string; readonly requestID: string; readonly decision: PermissionReplyInput["decision"]; readonly notice: string }
  | { readonly ok: true; readonly status: "already_resolved"; readonly sessionID: string; readonly requestID: string; readonly decision: PermissionReplyInput["decision"]; readonly notice: "Permission request already resolved"; readonly refreshRequired: true }
  | { readonly ok: false; readonly status: "error"; readonly sessionID: string; readonly requestID: string; readonly decision: PermissionReplyInput["decision"]; readonly notice: string; readonly error: string }

export interface DispatchSteerPromptInput {
  readonly sessionID: string
  readonly text: string
  readonly delivery?: "steer" | "queue"
  readonly resume?: boolean
  readonly metadata?: SessionPromptInput["metadata"]
}

export type DispatchSteerPromptResult =
  | { readonly ok: true; readonly sessionID: string; readonly messageID: string; readonly delivery: string; readonly inboxItem: SessionInboxUser; readonly notice: string }
  | { readonly ok: false; readonly sessionID: string; readonly notice: string; readonly error: string }

export interface DispatchPauseAgentInput {
  readonly sessionID: string
  readonly resume?: boolean
}

export type DispatchPauseAgentResult =
  | { readonly ok: true; readonly sessionID: string; readonly interrupted: boolean; readonly notice: string }
  | { readonly ok: false; readonly sessionID: string; readonly interrupted: false; readonly notice: string; readonly error: string }

export interface DispatchHandoffSessionInput {
  readonly worktreeRoot: string
  readonly packet: HandoffPacket
  readonly title?: string
  readonly resume?: boolean
}

export type DispatchHandoffSessionResult =
  | { readonly ok: true; readonly sessionID: string; readonly messageID: string; readonly transplantedForeignSessionId: false; readonly notice: string }
  | { readonly ok: false; readonly notice: string; readonly error: string }

export interface RunImpactedTestsOptions {
  readonly command: string | readonly string[]
  readonly worktreeRoot: string
  readonly sessionId?: string
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
  readonly env?: Record<string, string | undefined>
  readonly maxExcerptChars?: number
  readonly testFiles?: readonly string[]
  readonly computeWorktreeTreeSha?: (worktreeRoot: string, gitHeadSha: string) => Promise<string> | string
  readonly onOutput?: (chunk: { readonly stream: "stdout" | "stderr"; readonly text: string }) => void
}

const sha256Hex = (content: string | Uint8Array): string => createHash("sha256").update(content).digest("hex")

function errorMessageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === "object" && error !== null && "message" in error) {
    return String((error as { readonly message?: unknown }).message ?? error)
  }
  return String(error)
}

function isPermissionAlreadyResolvedError(error: unknown): boolean {
  if (error === null || error === undefined) return false
  if (typeof error === "object") {
    const rec = error as Record<string, unknown>
    if (rec._tag === "PermissionNotFoundError" || rec.name === "PermissionNotFoundError") return true
    if (rec.status === 404 || rec.statusCode === 404) return true
    if (rec.reason === "UnexpectedStatus" && String(rec.detail ?? "") === "404") return true
    if (typeof rec.cause === "object" && rec.cause !== null) {
      const cause = rec.cause as Record<string, unknown>
      if (cause.status === 404 || cause.statusCode === 404) return true
    }
  }
  return /permission request not found|already resolved|expired|not found:\s*perm/i.test(errorMessageOf(error))
}

export function toPermissionDecision(decision: CockpitPermissionDecision): PermissionReplyInput["decision"] {
  if (decision === "allow_once") return "once"
  if (decision === "allow_always") return "always"
  return "reject"
}

export async function dispatchPermissionReply(
  client: CockpitPermissionClient,
  input: DispatchPermissionReplyInput,
): Promise<DispatchPermissionReplyResult> {
  const sessionID = input.sessionID.trim()
  const requestID = input.requestID.trim()
  if (!sessionID || !requestID) {
    return {
      ok: false,
      status: "error",
      sessionID,
      requestID,
      decision: input.decision,
      notice: "Cannot reply to permission request without sessionID and requestID.",
      error: "Missing sessionID or requestID",
    }
  }

  try {
    await client.permission.reply({
      sessionID,
      requestID,
      decision: input.decision,
      ...(input.message !== undefined ? { message: input.message } : {}),
    })
    const label = input.decision === "once" ? "Approved once" : input.decision === "always" ? "Approved always" : "Denied"
    return { ok: true, status: "replied", sessionID, requestID, decision: input.decision, notice: `${label} (${requestID}).` }
  } catch (error) {
    if (isPermissionAlreadyResolvedError(error)) {
      return {
        ok: true,
        status: "already_resolved",
        sessionID,
        requestID,
        decision: input.decision,
        notice: "Permission request already resolved",
        refreshRequired: true,
      }
    }
    const msg = errorMessageOf(error)
    return { ok: false, status: "error", sessionID, requestID, decision: input.decision, notice: `Permission reply failed: ${msg}`, error: msg }
  }
}

export async function dispatchSteerPrompt(
  client: CockpitSessionClient,
  input: DispatchSteerPromptInput,
): Promise<DispatchSteerPromptResult> {
  const sessionID = input.sessionID.trim()
  const text = input.text.trim()
  if (!sessionID || !text) {
    return { ok: false, sessionID, notice: "Cannot steer session without sessionID and prompt text.", error: "Missing sessionID or prompt text" }
  }
  try {
    const inboxItem = await client.session.prompt({
      sessionID,
      text,
      delivery: input.delivery ?? "steer",
      ...(input.resume !== undefined ? { resume: input.resume } : {}),
      ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
    })
    return { ok: true, sessionID, messageID: inboxItem.id, delivery: inboxItem.delivery, inboxItem, notice: `Dispatched steering prompt to ${sessionID}.` }
  } catch (error) {
    const msg = errorMessageOf(error)
    return { ok: false, sessionID, notice: `Failed to steer session: ${msg}`, error: msg }
  }
}

export async function dispatchPauseAgent(
  client: CockpitSessionClient,
  input: DispatchPauseAgentInput,
): Promise<DispatchPauseAgentResult> {
  const sessionID = input.sessionID.trim()
  if (!sessionID) {
    return { ok: false, sessionID, interrupted: false, notice: "Cannot pause agent without sessionID.", error: "Missing sessionID" }
  }
  try {
    const response = await client.session.interrupt({
      sessionID,
      ...(input.resume !== undefined ? { resume: input.resume } : {}),
    })
    return {
      ok: true,
      sessionID,
      interrupted: response.interrupted,
      notice: response.interrupted ? `Interrupted active run on ${sessionID}.` : `Session ${sessionID} is already idle.`,
    }
  } catch (error) {
    const msg = errorMessageOf(error)
    return { ok: false, sessionID, interrupted: false, notice: `Failed to pause agent: ${msg}`, error: msg }
  }
}

function formatHandoffPromptText(packet: HandoffPacket): string {
  return [
    `[Handoff to ${packet.targetHarnessLabel} — fresh native trajectory]`,
    `Goal: ${packet.goal}`,
    `Verified files: ${packet.verifiedFiles.length > 0 ? packet.verifiedFiles.join(", ") : "none"}`,
    `Unverified files: ${packet.unverifiedFiles.length > 0 ? packet.unverifiedFiles.join(", ") : "none"}`,
    `Blockers: ${packet.blockers.length > 0 ? packet.blockers.join(" | ") : "none"}`,
  ].join("\n")
}

export async function dispatchHandoffSession(
  client: CockpitSessionClient,
  input: DispatchHandoffSessionInput,
): Promise<DispatchHandoffSessionResult> {
  if (!client.session.create) {
    return { ok: false, notice: "Host client does not support session.create for live handoff.", error: "session.create unavailable" }
  }
  if (input.packet.tokenEstimate >= input.packet.maxTokenBudget) {
    return {
      ok: false,
      notice: `Handoff packet exceeds budget (${input.packet.tokenEstimate}/${input.packet.maxTokenBudget} tok).`,
      error: "Handoff packet token budget exceeded",
    }
  }
  try {
    const created = await client.session.create({
      location: { directory: input.worktreeRoot },
      title: input.title ?? `Handoff: ${input.packet.goal.slice(0, 64)}`,
    })
    const inboxItem = await client.session.prompt({
      sessionID: created.id,
      text: formatHandoffPromptText(input.packet),
      delivery: "steer",
      ...(input.resume !== undefined ? { resume: input.resume } : {}),
    })
    return {
      ok: true,
      sessionID: created.id,
      messageID: inboxItem.id,
      transplantedForeignSessionId: false,
      notice: `Started fresh native handoff session ${created.id} for ${input.packet.targetHarnessLabel}.`,
    }
  } catch (error) {
    const msg = errorMessageOf(error)
    return { ok: false, notice: `Handoff dispatch failed: ${msg}`, error: msg }
  }
}

function appendBoundedExcerpt(current: string, chunk: string, maxChars: number): string {
  const combined = current + chunk
  return combined.length <= maxChars ? combined : combined.slice(combined.length - maxChars)
}

async function readStreamAsync(
  stream: ReadableStream<Uint8Array> | null | undefined,
  streamKind: "stdout" | "stderr",
  maxChars: number,
  sink: { text: string },
  onOutput?: RunImpactedTestsOptions["onOutput"],
): Promise<string> {
  if (!stream) return ""
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  try {
    while (true) {
      const next = await reader.read()
      if (next.done) break
      const text = decoder.decode(next.value, { stream: true })
      if (text.length > 0) {
        sink.text = appendBoundedExcerpt(sink.text, text, maxChars)
        onOutput?.({ stream: streamKind, text })
      }
    }
    const trailing = decoder.decode()
    if (trailing.length > 0) {
      sink.text = appendBoundedExcerpt(sink.text, trailing, maxChars)
      onOutput?.({ stream: streamKind, text: trailing })
    }
  } catch {
    // Stream aborted when child process group terminates via SIGTERM/SIGKILL.
  } finally {
    try { reader.releaseLock() } catch {}
  }
  return sink.text.trim()
}

async function readGitHeadShaAsync(worktreeRoot: string): Promise<string> {
  try {
    const proc = Bun.spawn(["git", "rev-parse", "HEAD"], { cwd: worktreeRoot, stdout: "pipe", stderr: "ignore" })
    const [stdout, exitCode] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
    const sha = stdout.trim()
    return exitCode === 0 && sha.length >= 7 ? sha : "non-git"
  } catch {
    return "non-git"
  }
}

function isExcludedTreePath(relPath: string): boolean {
  const norm = relPath.split(path.sep).join("/").replace(/^\.\//, "").replace(/^\/+/, "")
  if (!norm) return true
  return (
    norm === ".git" || norm.startsWith(".git/") ||
    norm === ".planning" || norm.startsWith(".planning/") ||
    norm === ".session-archive" || norm.startsWith(".session-archive/") ||
    norm === "node_modules" || norm.startsWith("node_modules/")
  )
}

async function hashFileOrDeleted(worktreeRoot: string, relPath: string): Promise<string> {
  try {
    return sha256Hex(new Uint8Array(await Bun.file(path.resolve(worktreeRoot, relPath)).arrayBuffer()))
  } catch {
    return "deleted"
  }
}

async function defaultComputeWorktreeTreeSha(worktreeRoot: string, gitHeadSha: string): Promise<string> {
  if (gitHeadSha !== "non-git") {
    try {
      const proc = Bun.spawn(["git", "status", "--porcelain=v1", "-z", "--untracked-files=all"], {
        cwd: worktreeRoot,
        stdout: "pipe",
        stderr: "ignore",
      })
      const [stdout, exitCode] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
      if (exitCode === 0) {
        const tokens = stdout.split("\0")
        const dirtySet = new Set<string>()
        for (let i = 0; i < tokens.length; i += 1) {
          const entry = tokens[i]
          if (!entry || entry.length < 4) continue
          const status = entry.slice(0, 2)
          const relPath = entry.slice(3)
          if (!isExcludedTreePath(relPath)) dirtySet.add(relPath)
          if (status.includes("R") || status.includes("C")) {
            const origPath = tokens[i + 1]
            i += 1
            if (origPath && !isExcludedTreePath(origPath)) dirtySet.add(origPath)
          }
        }
        const dirtyEntries = await Promise.all(
          [...dirtySet].sort().map(async (rel) => [rel, await hashFileOrDeleted(worktreeRoot, rel)] as const),
        )
        return sha256Hex(JSON.stringify({ gitHeadSha, dirtyEntries })).slice(0, 16)
      }
    } catch {
      // Fall through to non-git workspace manifest walk.
    }
  }

  const files: string[] = []
  const walk = (dir: string, prefix: string): void => {
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (isExcludedTreePath(rel)) continue
      const abs = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(abs, rel)
      else if (entry.isFile()) files.push(rel)
    }
  }
  walk(worktreeRoot, "")
  files.sort()
  const manifest = await Promise.all(files.map(async (rel) => [rel, await hashFileOrDeleted(worktreeRoot, rel)] as const))
  return sha256Hex(JSON.stringify({ gitHeadSha, manifest })).slice(0, 16)
}

async function hashTestFilesAsync(
  worktreeRoot: string,
  testFiles: readonly string[] | undefined,
): Promise<Readonly<Record<string, string>>> {
  if (!testFiles || testFiles.length === 0) return {}
  const entries = await Promise.all(
    [...new Set(testFiles)].sort().map(async (relPath) => {
      const absPath = path.isAbsolute(relPath) ? relPath : path.resolve(worktreeRoot, relPath)
      try {
        return [relPath, sha256Hex(new Uint8Array(await Bun.file(absPath).arrayBuffer()))] as const
      } catch {
        return [relPath, "missing"] as const
      }
    }),
  )
  return Object.fromEntries(entries)
}

function normalizeSpawnCommand(
  command: string | readonly string[],
): { readonly argv: string[]; readonly display: string } | null {
  if (typeof command === "string") {
    const trimmed = command.trim()
    if (!trimmed) return null
    const hasCompound = /[|;&\n<>`]|&&|\|\|/.test(trimmed)
    return { argv: ["sh", "-c", hasCompound || trimmed.startsWith("exec ") ? trimmed : `exec ${trimmed}`], display: command }
  }
  if (command.length === 0 || typeof command[0] !== "string" || command[0].trim().length === 0) return null
  return { argv: [...command], display: command.join(" ") }
}

export async function runImpactedTestsAsync(options: RunImpactedTestsOptions): Promise<VerificationReceiptRecord> {
  const sessionId = options.sessionId ?? "local"
  const timeoutMs = options.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS
  const maxExcerptChars = options.maxExcerptChars ?? DEFAULT_MAX_EXCERPT_CHARS
  const normalized = normalizeSpawnCommand(options.command)
  const display = normalized ? normalized.display : typeof options.command === "string" ? options.command : options.command.join(" ")
  const startedAt = performance.now()
  const executedAt = new Date().toISOString()
  const receiptUri = `hm://verification-receipt/${sessionId}/${sha256Hex(`${sessionId}:${display}:${executedAt}`).slice(0, 12)}`

  const [gitHeadSha, testFilesSha256] = await Promise.all([
    readGitHeadShaAsync(options.worktreeRoot),
    hashTestFilesAsync(options.worktreeRoot, options.testFiles),
  ])
  const worktreeTreeSha = options.computeWorktreeTreeSha
    ? await options.computeWorktreeTreeSha(options.worktreeRoot, gitHeadSha)
    : await defaultComputeWorktreeTreeSha(options.worktreeRoot, gitHeadSha)

  if (!normalized) {
    return {
      receiptUri,
      sessionId,
      command: display,
      cwd: options.worktreeRoot,
      exitCode: 1,
      outcome: "fail",
      checksFresh: false,
      gitHeadSha,
      worktreeTreeSha,
      testFilesSha256,
      stdoutExcerpt: "",
      stderrExcerpt: "ValidationError: command must be a non-empty string or non-empty argv array.",
      durationMs: 0,
      executedAt,
    }
  }

  if (options.signal?.aborted) {
    return {
      receiptUri,
      sessionId,
      command: display,
      cwd: options.worktreeRoot,
      exitCode: null,
      outcome: "cancelled",
      checksFresh: false,
      gitHeadSha,
      worktreeTreeSha,
      testFilesSha256,
      stdoutExcerpt: "",
      stderrExcerpt: "Cancelled before execution.",
      durationMs: 0,
      executedAt,
    }
  }

  const detachedPosix = process.platform !== "win32"
  const proc = Bun.spawn(normalized.argv, {
    cwd: options.worktreeRoot,
    stdout: "pipe",
    stderr: "pipe",
    ...(detachedPosix ? { detached: true } : {}),
    ...(options.env ? { env: options.env } : {}),
  })

  const signalProcessTree = (sig: "SIGTERM" | "SIGKILL"): void => {
    if (detachedPosix && Number.isInteger(proc.pid) && proc.pid > 0) {
      try {
        process.kill(-proc.pid, sig)
        return
      } catch {
        // Fallback when process group already exited.
      }
    }
    try { proc.kill(sig) } catch {}
  }

  const isProcessGroupAlive = (): boolean => {
    if (!detachedPosix || !Number.isInteger(proc.pid) || proc.pid <= 0) return false
    try {
      process.kill(-proc.pid, 0)
      return true
    } catch {
      return false
    }
  }

  let terminateReason: "cancelled" | "timeout" | null = null
  let forceKillTimer: ReturnType<typeof setTimeout> | null = null
  const terminateChild = (reason: "cancelled" | "timeout") => {
    if (terminateReason !== null) return
    terminateReason = reason
    signalProcessTree("SIGTERM")
    forceKillTimer = setTimeout(() => signalProcessTree("SIGKILL"), 150)
  }

  const onManualAbort = () => terminateChild("cancelled")
  options.signal?.addEventListener("abort", onManualAbort, { once: true })
  const timeoutHandle = Number.isFinite(timeoutMs) && timeoutMs > 0 ? setTimeout(() => terminateChild("timeout"), timeoutMs) : null

  try {
    const stdoutSink = { text: "" }
    const stderrSink = { text: "" }
    const stdoutPromise = readStreamAsync(proc.stdout, "stdout", maxExcerptChars, stdoutSink, options.onOutput)
    const stderrPromise = readStreamAsync(proc.stderr, "stderr", maxExcerptChars, stderrSink, options.onOutput)
    const rawExitCode = await proc.exited

    if (terminateReason !== null && isProcessGroupAlive()) {
      await new Promise((r) => setTimeout(r, 80))
      if (isProcessGroupAlive()) {
        signalProcessTree("SIGKILL")
        for (let i = 0; i < 10 && isProcessGroupAlive(); i += 1) {
          await new Promise((r) => setTimeout(r, 20))
        }
      }
    }

    const settleStreams = Promise.all([stdoutPromise, stderrPromise])
    const [stdoutExcerpt, stderrExcerpt] =
      terminateReason === null
        ? await settleStreams
        : await Promise.race([
            settleStreams,
            new Promise<[string, string]>((r) =>
              setTimeout(() => r([stdoutSink.text.trim(), stderrSink.text.trim()]), 250),
            ),
          ])

    const outcome: VerificationReceiptOutcome =
      terminateReason === "timeout"
        ? "timeout"
        : terminateReason === "cancelled"
          ? "cancelled"
          : rawExitCode === 0
            ? "pass"
            : "fail"
    const exitCode = terminateReason !== null ? null : rawExitCode

    return {
      receiptUri,
      sessionId,
      command: display,
      cwd: options.worktreeRoot,
      exitCode,
      outcome,
      checksFresh: outcome === "pass" && exitCode === 0,
      gitHeadSha,
      worktreeTreeSha,
      testFilesSha256,
      stdoutExcerpt,
      stderrExcerpt,
      durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
      executedAt,
    }
  } finally {
    if (timeoutHandle !== null) clearTimeout(timeoutHandle)
    if (forceKillTimer !== null) clearTimeout(forceKillTimer)
    options.signal?.removeEventListener("abort", onManualAbort)
  }
}
