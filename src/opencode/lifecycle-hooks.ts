import { existsSync } from "node:fs"
import path from "node:path"
import type { Database } from "bun:sqlite"
import type { Plugin } from "@opencode/plugin"
import { JIT_SKELETON_MARKER, estimateTokens, normalizeRepoPath, resolveDiskPath } from "../archive/primitives.ts"
import {
  boundMarkdownToTokens,
  buildCompactionPacketReadOnly,
  hasTable,
  safeQueryAll,
  safeQueryGet,
  withReadOnlyIndexDb,
} from "../cli-renderers.ts"
import { synthesizeL2OnboardingBlock } from "../governance/onboarding.ts"
import { skeletonizeFile } from "../honeycomb/ast-skeleton.ts"
import {
  MAX_ONBOARDING_ENTRY_TOKENS,
  SUBSTRATE_ONBOARDING_ENTRY_KEY,
  applyCompactionYieldGuard,
  createOnboardingPublisher,
  extractPatchFiles,
  type CompactionHookEventLike,
  type ContextHookEventLike,
  type InstructionsEntryPutFn,
  type WorkingSetValve,
} from "../viewports/index.ts"
import type { PendingSignal, SubstrateBackgroundWorker } from "./background-worker.ts"

export interface HostOnboardingPublisherOptions {
  readonly projectRoot?: string
  readonly indexDbPath?: string
  readonly activeSlice?: string
  readonly activeTicketId?: string
  readonly maxTokens?: number
}

export interface LifecycleHooksDeps {
  readonly activeWorktreeRoot: string
  readonly indexDbPath: string
  readonly valve: WorkingSetValve
  readonly pendingSignals: Map<string, PendingSignal>
  readonly backgroundWorker: SubstrateBackgroundWorker
}

function extractToolResultText(content: unknown): string {
  if (typeof content === "string") return content
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part
        if (part && typeof part === "object" && "text" in part && typeof (part as { text?: unknown }).text === "string") {
          return (part as { text: string }).text
        }
        return ""
      })
      .join("")
  }
  return ""
}

function appendTextToToolResultContent(content: unknown, suffix: string): unknown {
  if (typeof content === "string") return `${content}${suffix}`
  if (Array.isArray(content)) {
    const cloned = content.map((item) => (item && typeof item === "object" ? { ...item } : item))
    for (let i = cloned.length - 1; i >= 0; i--) {
      const part = cloned[i]
      if (part && typeof part === "object" && "text" in part && typeof (part as { text?: unknown }).text === "string") {
        ;(part as { text: string }).text = `${(part as { text: string }).text}${suffix}`
        return cloned
      }
    }
    return [...cloned, { type: "text", text: suffix }]
  }
  return suffix
}

function extractEditedPaths(tool: string, inputObj: Record<string, unknown>): string[] {
  if (tool === "patch" || tool === "apply_patch") {
    const patchText = typeof inputObj.patchText === "string" ? inputObj.patchText : typeof inputObj.patch === "string" ? inputObj.patch : ""
    if (patchText) return extractPatchFiles(patchText).map((p) => p.path).filter(Boolean)
  }
  const single = String(inputObj.filePath ?? inputObj.path ?? inputObj.TargetFile ?? inputObj.file ?? "").trim()
  return single ? [single] : []
}

export function buildJitReadSkeletonFooterReadOnly(
  db: Database | null,
  rootDir: string,
  filePath: string,
  readMeta: {
    readonly startLine: number
    readonly endLine: number
    readonly totalLines: number | null
    readonly isTruncated: boolean
  },
): string | null {
  const isPartial =
    readMeta.isTruncated ||
    readMeta.startLine > 1 ||
    (readMeta.totalLines !== null && readMeta.endLine < readMeta.totalLines)
  if (!isPartial) return null

  const normPath = normalizeRepoPath(filePath, rootDir)
  let symbols: Array<{
    qualified_name: string
    kind: string
    depth: number
    exported: boolean
    start_line: number
    end_line: number
  }> = []
  let totalLoc = readMeta.totalLines ?? 0

  if (hasTable(db, "code_symbol")) {
    const rows = safeQueryAll<{
      qualified_name: string
      name: string
      kind: string
      depth: number
      exported: number
      start_line: number
      end_line: number
    }>(
      db,
      "SELECT qualified_name, name, kind, depth, exported, start_line, end_line FROM code_symbol WHERE path = ? ORDER BY start_line ASC",
      normPath,
    )
    if (rows.length > 0) {
      if (!totalLoc && hasTable(db, "code_file")) {
        totalLoc = safeQueryGet<{ loc: number }>(db, "SELECT loc FROM code_file WHERE path = ? LIMIT 1", normPath)?.loc ?? 0
      }
      symbols = rows.map((r) => ({
        qualified_name: r.qualified_name || r.name,
        kind: r.kind,
        depth: r.depth,
        exported: Boolean(r.exported),
        start_line: r.start_line,
        end_line: r.end_line,
      }))
    }
  }

  if (symbols.length === 0) {
    const absPath = resolveDiskPath(filePath, rootDir)
    if (!existsSync(absPath)) return null
    try {
      const skel = skeletonizeFile(rootDir, normPath)
      totalLoc = totalLoc || skel.loc
      symbols = skel.symbols.map((s) => ({
        qualified_name: s.qualified_name,
        kind: s.kind,
        depth: s.depth,
        exported: s.exported,
        start_line: s.start_line,
        end_line: s.end_line,
      }))
    } catch {
      return null
    }
  }

  const unread = symbols.filter(
    (s) => (s.depth === 1 || s.exported) && (s.start_line < readMeta.startLine || s.end_line > readMeta.endLine),
  )
  if (unread.length === 0) return null

  const coRows = hasTable(db, "git_cochange")
    ? safeQueryAll<{ file_a: string; file_b: string; co_commits: number; has_static_edge: number }>(
        db,
        "SELECT file_a, file_b, co_commits, has_static_edge FROM git_cochange WHERE file_a = ? OR file_b = ? ORDER BY has_static_edge ASC, co_commits DESC LIMIT 3",
        normPath,
        normPath,
      )
    : []
  const coItems = coRows.map((r) => `${r.file_a === normPath ? r.file_b : r.file_a}(${r.co_commits})`)
  // Cap footer at 178 tokens so appending "\n\n" + footer stays strictly <= 180 tokens.
  const maxTokens = 178
  const maxChars = maxTokens * 4
  const hintLine = `Hint: read(offset, limit) or substrate.intel({ action: "impact", paths: ["${normPath}"] })`
  let headerPath = normPath
  let headerLine = `${JIT_SKELETON_MARKER} ${headerPath} (shown L${readMeta.startLine}-L${readMeta.endLine} of ${totalLoc || "?"}; ${unread.length} unread):`
  if (headerLine.length + 1 + hintLine.length > maxChars - 180 && normPath.length > 64) {
    headerPath = `…${normPath.slice(-60)}`
    headerLine = `${JIT_SKELETON_MARKER} ${headerPath} (shown L${readMeta.startLine}-L${readMeta.endLine} of ${totalLoc || "?"}; ${unread.length} unread):`
  }

  const formatBullet = (s: (typeof unread)[number], maxWidth: number): string => {
    const partial =
      s.start_line <= readMeta.endLine && s.end_line > readMeta.endLine
        ? ` (partial L${s.start_line}-L${readMeta.endLine})`
        : ""
    const full = `- [L${s.start_line}-L${s.end_line}] ${s.qualified_name} (${s.kind})${partial}`
    if (full.length <= maxWidth) return full
    const compact = `- [L${s.start_line}-L${s.end_line}] ${s.qualified_name}`
    if (compact.length <= maxWidth) return compact
    const prefix = `- [L${s.start_line}-L${s.end_line}] `
    const avail = Math.max(4, maxWidth - prefix.length - 1)
    return `${prefix}${s.qualified_name.slice(0, avail)}…`
  }

  const reservedBase = headerLine.length + 1 + hintLine.length
  const minCount = Math.min(2, unread.length)
  const maxPerReserved = Math.max(36, Math.min(96, Math.floor((maxChars - reservedBase - 24) / Math.max(1, minCount)) - 1))
  const preformattedMin = unread.slice(0, minCount).map((s) => formatBullet(s, maxPerReserved))
  const minBulletsChars =
    preformattedMin.reduce((sum, line) => sum + 1 + line.length, 0) + (unread.length > minCount ? 22 : 0)

  const coBudget = Math.min(180, maxChars - reservedBase - minBulletsChars - 1)
  let coLine: string | null = null
  if (coItems.length > 0 && coBudget >= 18) {
    const keptCo: string[] = []
    let coLen = "cochange: ".length
    for (const item of coItems) {
      const sep = keptCo.length === 0 ? 0 : 2
      if (coLen + sep + item.length <= coBudget) {
        keptCo.push(item)
        coLen += sep + item.length
      } else if (keptCo.length === 0) {
        const avail = coBudget - coLen - 1
        if (avail >= 8) keptCo.push(`…${item.slice(-avail)}`)
        break
      } else {
        break
      }
    }
    if (keptCo.length > 0) coLine = `cochange: ${keptCo.join(", ")}`
  }

  let usedChars = reservedBase + (coLine ? 1 + coLine.length : 0)
  const bulletLines: string[] = []
  for (let i = 0; i < unread.length; i++) {
    const item = i < preformattedMin.length ? preformattedMin[i]! : formatBullet(unread[i]!, 110)
    const restLine = unread.length - (i + 1) > 0 ? `- ... (+${unread.length - (i + 1)} more)` : ""
    if (usedChars + 1 + item.length + (restLine ? 1 + restLine.length : 0) > maxChars) {
      const more = `- ... (+${unread.length - i} more)`
      if (usedChars + 1 + more.length <= maxChars) bulletLines.push(more)
      break
    }
    bulletLines.push(item)
    usedChars += 1 + item.length
  }

  const assembled = [headerLine, ...bulletLines, ...(coLine ? [coLine] : []), hintLine]
  const footer = assembled.join("\n")
  return estimateTokens(footer) <= maxTokens ? footer : boundMarkdownToTokens(assembled, maxTokens).markdown
}

const TICKET_ID_HINT_RE = /(?<![A-Za-z0-9_-])([A-Z][A-Z0-9]{0,7}(?:-[A-Z][A-Z0-9]{0,7})?-\d{2,})(?![A-Za-z0-9_-])/gi
const EXCLUDED_TICKET_PREFIXES = new Set(["REQ", "ADR", "SPEC", "VS", "DEC", "US"])
const SLICE_HINT_RE = /\b(VS-\d+|E2\.\d+)\b/i

interface SessionOnboardingHint {
  readonly activeTicketId?: string
  readonly activeSlice?: string
}

interface SharedHostOnboardingState {
  readonly publisher: ReturnType<typeof createOnboardingPublisher>
  readonly sessionHints: Map<string, SessionOnboardingHint>
}

const hostOnboardingStates = new WeakMap<Plugin.Context, SharedHostOnboardingState>()

function resolveHostEntryPut(ctx: Plugin.Context): InstructionsEntryPutFn | undefined {
  const entryPut = (ctx.session as unknown as {
    instructions?: { entry?: { put?: InstructionsEntryPutFn } }
  })?.instructions?.entry?.put
  return typeof entryPut === "function" ? (input) => entryPut(input) : undefined
}

function getSharedHostOnboardingState(ctx: Plugin.Context): SharedHostOnboardingState | undefined {
  const existing = hostOnboardingStates.get(ctx)
  if (existing) return existing
  const entryPut = resolveHostEntryPut(ctx)
  if (!entryPut) return undefined
  const state: SharedHostOnboardingState = {
    publisher: createOnboardingPublisher(entryPut),
    sessionHints: new Map(),
  }
  hostOnboardingStates.set(ctx, state)
  return state
}

function resolveHostWorkspacePaths(
  ctx: Plugin.Context,
  options?: HostOnboardingPublisherOptions,
): { readonly projectRoot: string; readonly indexDbPath: string } {
  const loc = (ctx.location ?? {}) as unknown as {
    project?: { canonical?: string }
    worktree?: string
    directory?: string
  }
  const canonicalRoot = loc.project?.canonical || loc.worktree || loc.directory || process.cwd()
  const projectRoot = options?.projectRoot || loc.worktree || loc.directory || canonicalRoot
  if (options?.indexDbPath) return { projectRoot, indexDbPath: options.indexDbPath }
  const dir = typeof ctx.options?.dir === "string" ? ctx.options.dir : undefined
  const archiveDir = !dir
    ? path.join(canonicalRoot, ".session-archive")
    : path.isAbsolute(dir)
      ? path.resolve(dir)
      : path.resolve(canonicalRoot, dir)
  return { projectRoot, indexDbPath: path.join(archiveDir, "index.sqlite") }
}

function extractCompactOnboardingHints(rawValue: string | undefined): readonly string[] {
  if (!rawValue || rawValue.trim().length === 0) return []
  const hints: string[] = []
  for (const rawLine of rawValue.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^-\s*/, "")
    if (!line || line.startsWith("## ") || line.startsWith("Workspace:") || line.startsWith("Tools:")) continue
    hints.push(line)
    if (hints.length >= 2) break
  }
  return hints
}

function extractPromptTransitionHints(prompt: unknown): SessionOnboardingHint {
  const text =
    typeof prompt === "string"
      ? prompt
      : prompt && typeof prompt === "object" && typeof (prompt as { text?: unknown }).text === "string"
        ? (prompt as { text: string }).text
        : ""
  if (!text) return {}
  let activeTicketId: string | undefined
  for (const match of text.matchAll(TICKET_ID_HINT_RE)) {
    const candidate = match[1]!.toUpperCase()
    if (EXCLUDED_TICKET_PREFIXES.has(candidate.split("-", 1)[0]!)) continue
    activeTicketId = candidate
    break
  }
  const sliceMatch = SLICE_HINT_RE.exec(text)
  return {
    ...(activeTicketId ? { activeTicketId } : {}),
    ...(sliceMatch ? { activeSlice: sliceMatch[1]!.toUpperCase() } : {}),
  }
}

export function createHostOnboardingPublisher(
  ctx: Plugin.Context,
  options?: HostOnboardingPublisherOptions,
): ((sessionID: string, value?: string) => Promise<void>) | undefined {
  const onboardingState = getSharedHostOnboardingState(ctx)
  if (!onboardingState) return undefined
  const { projectRoot, indexDbPath } = resolveHostWorkspacePaths(ctx, options)
  const maxTokens = options?.maxTokens ?? MAX_ONBOARDING_ENTRY_TOKENS

  return async (sessionID: string, value?: string) => {
    const extraHints = extractCompactOnboardingHints(value)
    const stickyHint = onboardingState.sessionHints.get(sessionID)
    // Open index.sqlite strictly { readonly: true } (when present) and close before awaiting entry.put.
    const synthesized = withReadOnlyIndexDb(indexDbPath, (roDb) =>
      synthesizeL2OnboardingBlock({
        projectRoot,
        db: roDb,
        activeSlice: options?.activeSlice ?? stickyHint?.activeSlice,
        activeTicketId: options?.activeTicketId ?? stickyHint?.activeTicketId,
        extraHints,
        maxTokens,
      }),
    )
    await onboardingState.publisher.publish({
      sessionID,
      key: SUBSTRATE_ONBOARDING_ENTRY_KEY,
      value: synthesized.markdown,
      maxTokens,
    })
  }
}

export async function registerLifecycleHooks(ctx: Plugin.Context, deps: LifecycleHooksDeps): Promise<void> {
  if (typeof ctx.session?.hook === "function") {
    // 1. < 2 ms in-memory provider-scoped context hook (0 I/O, skips Steward, auto-arm disabled by default to preserve KV cache)
    const allowAutoArm = ctx.options?.enableLegacyValveAutoArm === true
    await ctx.session.hook("context", (event) => {
      const hookEvent = event as unknown as ContextHookEventLike
      const sessionID = typeof hookEvent.sessionID === "string" ? hookEvent.sessionID : undefined
      const pending = sessionID ? deps.pendingSignals.get(sessionID) : undefined
      const tailSignal = pending && !pending.consumed ? pending.text : undefined
      const res = deps.valve.applyContextHookInMemory(hookEvent, {
        allowAutoArm,
        ...(tailSignal ? { tailSignal } : {}),
      })
      if (!res.skipped && pending && tailSignal) {
        pending.consumed = true
      }
      if (res.pendingBlobsCount > 0) {
        deps.backgroundWorker.scheduleBlobFlush()
      }
    })

    // 2. Async prompt-transition L2 onboarding publisher (runs before context hook; never touches event.system[0])
    const onboardingState = getSharedHostOnboardingState(ctx)
    if (onboardingState) {
      await ctx.session.hook("prompt", async (event) => {
        const promptEvt = event as unknown as { readonly sessionID?: string; readonly prompt?: unknown }
        const sessionID = typeof promptEvt.sessionID === "string" ? promptEvt.sessionID : ""
        if (!sessionID) return
        try {
          const extracted = extractPromptTransitionHints(promptEvt.prompt)
          let activeHint = onboardingState.sessionHints.get(sessionID)
          if (extracted.activeTicketId || extracted.activeSlice) {
            activeHint = extracted
            onboardingState.sessionHints.set(sessionID, extracted)
          }
          const synthesized = withReadOnlyIndexDb(deps.indexDbPath, (roDb) =>
            synthesizeL2OnboardingBlock({
              projectRoot: deps.activeWorktreeRoot,
              db: roDb,
              activeTicketId: activeHint?.activeTicketId,
              activeSlice: activeHint?.activeSlice,
              maxTokens: MAX_ONBOARDING_ENTRY_TOKENS,
            }),
          )
          await onboardingState.publisher.publish({
            sessionID,
            key: SUBSTRATE_ONBOARDING_ENTRY_KEY,
            value: synthesized.markdown,
            maxTokens: MAX_ONBOARDING_ENTRY_TOKENS,
          })
        } catch {
          // Non-fatal async onboarding refresh
        }
      })
    }

    // 3. Read-only compaction continuity hook yielding on event.result or Steward-owned providers
    await ctx.session.hook("compaction", (event) => {
      const compEvent = event as unknown as CompactionHookEventLike
      applyCompactionYieldGuard(compEvent, () => {
        const hookSessionID = typeof compEvent.sessionID === "string" ? compEvent.sessionID : undefined
        const packet = withReadOnlyIndexDb(deps.indexDbPath, (roDb) =>
          buildCompactionPacketReadOnly(roDb, {
            sessionID: hookSessionID,
            hookSessionID,
            canonicalRoot: deps.activeWorktreeRoot,
            maxTokens: 1200,
          }),
        )
        if (Array.isArray(compEvent.system)) {
          compEvent.system.push({ type: "text", text: packet.markdown })
        }
        if (typeof compEvent.prompt === "string") {
          compEvent.prompt = `${compEvent.prompt}\n\n${packet.markdown}`
        } else if (!Array.isArray(compEvent.system) && compEvent && typeof compEvent === "object") {
          compEvent.prompt = packet.markdown
        }
        if (Array.isArray(compEvent.context)) {
          compEvent.context.push(packet.markdown)
        }
      })
    })
  }

  // 4. Read-only JIT read skeleton footer + write/edit ledger & outbox enqueue
  if (typeof ctx.tool?.hook === "function") {
    await ctx.tool.hook("execute.after", (event) => {
      if (event.status !== "completed") return
      const rawText = extractToolResultText(event.result?.content)
      const inputObj =
        event.input && typeof event.input === "object" && !Array.isArray(event.input)
          ? (event.input as Record<string, unknown>)
          : {}

      if (
        event.tool === "write" ||
        event.tool === "edit" ||
        event.tool === "patch" ||
        event.tool === "apply_patch" ||
        event.tool === "skill"
      ) {
        try {
          deps.valve.recordToolExecuteAfter({
            sessionID: event.sessionID,
            tool: event.tool,
            callId: event.id,
            input: inputObj,
            outputText: rawText || "",
            canonicalRoot: deps.activeWorktreeRoot,
          })
          if (event.tool !== "skill") {
            const editedPaths = extractEditedPaths(event.tool, inputObj)
            if (editedPaths.length > 0) {
              deps.backgroundWorker.enqueueFileReindex(event.sessionID, editedPaths)
            }
          }
          if (deps.valve.getPendingBlobs().length > 0) deps.backgroundWorker.scheduleBlobFlush()
        } catch {}
        return
      }

      if (event.tool !== "read" || !rawText) return
      const capture = deps.valve.recordReadFromHook({
        sessionID: event.sessionID,
        callId: event.id,
        input: inputObj,
        rawOutput: rawText,
        canonicalRoot: deps.activeWorktreeRoot,
      })
      if (deps.valve.getPendingBlobs().length > 0) deps.backgroundWorker.scheduleBlobFlush()

      const isPartial =
        capture.isTruncated ||
        capture.startLine > 1 ||
        (capture.totalLines !== null && capture.endLine < capture.totalLines)
      if (!isPartial || rawText.includes(JIT_SKELETON_MARKER)) return

      try {
        const footer = withReadOnlyIndexDb(deps.indexDbPath, (roDb) =>
          buildJitReadSkeletonFooterReadOnly(roDb, deps.activeWorktreeRoot, capture.path, capture),
        )
        if (footer && event.result) {
          event.result = {
            ...event.result,
            content: appendTextToToolResultContent(event.result.content, `\n\n${footer}`) as typeof event.result.content,
          }
        }
      } catch {}
    })
  }
}
