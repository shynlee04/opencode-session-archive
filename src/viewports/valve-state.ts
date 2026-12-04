import { existsSync, readFileSync } from "node:fs"
import { isAbsolute } from "node:path"
import type { Database } from "bun:sqlite"
import {
  computeDiskSliceSha, formatStalenessStatus, normalizeRepoPath, parseReadToolOutput,
  resolveDiskPath, sha256Hex, splitDiskLines, type FileReadCapture,
} from "../archive/primitives.ts"
import {
  ACTIVE_SKILL_BREADCRUMB_STATUS, ACTIVE_SKILL_STATUS, BlobStore, DELEGATION_TOOLS, FRESH_STATUS, STALE_STATUS,
  extractPatchFiles, extractReadLineRange, extractShellCatSlices, extractTargetLabel, formatFactBreadcrumb,
  normalizeExplicitLineRange, resolveBlob, summarizeReadOutput, summarizeSkillOutput, summarizeToolOutput,
  type BlobFlushResult, type BlobStoreOptions, type FactBreadcrumb, type FreshnessStatus, type PendingBlobRecord,
  type ResolveBlobOptions, type ResolvedBlobResult,
} from "./blob-resolver.ts"
import {
  DEFAULT_AUTO_KEEP_RECENT_STEPS, DEFAULT_AUTO_PRUNE_THRESHOLD_RATIO, DEFAULT_KEEP_RECENT_STEPS,
  DEFAULT_MODEL_CONTEXT_WINDOW_TOKENS, KEEP_INPUT, applyContextHookInMemory, computeStepWatermark,
  isCompactionMessage, thinInputShapePreserving, type AssistantStepWatermark, type ContextHookApplyOptions,
  type ContextHookApplyResult, type ContextHookEventLike, type PruningMode, type ValveContextHost,
  type ValveContextLedgerLike,
} from "./context-hook.ts"

export { normalizeRepoPath }

const SKILL_TAG_RE = /<skill_content\b[^>]*>[\s\S]*?<\/skill_content>/g
const SKILL_NAME_RE = /name="([^"]+)"/
const SKILL_PATH_RE = /\/skills\/([^/]+)\/SKILL\.md$/
const CONTINUITY_FILES = new Set(["STATE.md", "AGENTS.md", ".opencode/AGENTS.md", "GLOSSARY.md"])
const WRITE_TOOL_NAMES = new Set(["write", "edit", "patch", "apply_patch", "multi_edit", "write_to_file", "replace_file_content"])

type ModOp = "add" | "update" | "write" | "edit"

export interface ManifestFileReadEntry {
  readonly path: string; readonly normalizedPath: string; readonly lineRange: string
  readonly startLine?: number; readonly endLine?: number; readonly totalLines?: number | null; readonly isTruncated?: boolean
  readonly chars: number; readonly blobSha256: string; readonly sliceSha256?: string; readonly blobRef: string
  readonly summary: string; readonly status: FreshnessStatus; readonly messageId: string; readonly sourceSessionId: string
}

export interface ManifestFileModifiedEntry {
  readonly path: string; readonly normalizedPath: string; readonly operation: ModOp
  readonly tool: string; readonly messageId: string; readonly blobRef: string; readonly status: "COMMITTED_OR_APPLIED"
}

export interface ManifestSkillEntry {
  readonly name: string; readonly chars: number; readonly blobSha256: string; readonly blobRef: string
  readonly summary: string; readonly status: typeof ACTIVE_SKILL_STATUS; readonly messageId: string; readonly sourceSessionId: string
}

export interface ManifestDelegationEntry {
  readonly callId: string; readonly childSessionID: string | null; readonly tool: string; readonly harness: string
  readonly agent: string; readonly description: string; readonly reportedStatus: string
  readonly verifiedStatus: "unverified_in_flight" | "completed_report_only" | "verified_or_reconciled"; readonly blobRef: string
}

export interface WorkingMemoryManifest {
  readonly sessionID: string; readonly filesRead: readonly ManifestFileReadEntry[]
  readonly filesModified: readonly ManifestFileModifiedEntry[]; readonly activeSkills: readonly ManifestSkillEntry[]
  readonly delegationOutcomes: readonly ManifestDelegationEntry[]; readonly renderedMarkdown: string; readonly markdown: string
}

export interface ValveMetrics {
  readonly toolPartsThinned: number; readonly rawOutputCharsBefore: number; readonly breadcrumbCharsAfter: number
  readonly rawInputCharsBefore: number; readonly thinnedInputCharsAfter: number; readonly manifestChars: number
  readonly netCharsFreed: number; readonly rawOutputTokensFreed: number; readonly netTokensFreed: number
  readonly blobsWritten: number; readonly blobsReused: number; readonly blobsPending: number
}

export interface ValveExecutionLedger extends Omit<ValveContextLedgerLike, "manifest"> {
  readonly manifest: WorkingMemoryManifest; readonly metrics: ValveMetrics; readonly at: string
}

export type ArmedValveState = ValveExecutionLedger

export interface ValveOptions extends Omit<BlobStoreOptions, "persistToDisk"> {
  readonly canonicalRoot?: string; readonly keepRecentSteps?: number; readonly autoKeepRecentSteps?: number
  readonly autoPruneThresholdRatio?: number; readonly modelContextWindowTokens?: number
  readonly diskHashesByPath?: ReadonlyMap<string, string>
  /** @deprecated Retired in CTL0-05 (REQ-CTL-02); only `true` is accepted during CTL0-06 transition. */
  readonly persistBlobsToDisk?: true
  readonly priorWorktreeMessages?: readonly { readonly sessionID: string; readonly messages: readonly Record<string, any>[] }[]
  readonly includeWorktreeArchive?: boolean; readonly maxCutTimestamp?: number
}

const isCrossSessionContinuityArtifact = (p: string): boolean =>
  CONTINUITY_FILES.has(p) || p.startsWith(".audit/") || p.startsWith(".planning/human-used-prompting/") || p.includes("/skills/")

function assertPersistBlobsNotDisabled(flag: unknown): void {
  if (flag === false) throw new RangeError("persistBlobsToDisk: false is retired (REQ-CTL-02); pruned blobs always sink or queue for atomic flush")
}

function resolveExistingDiskPath(rawPath: string, canonicalRoot?: string): string | null {
  if (!((typeof canonicalRoot === "string" && canonicalRoot.length > 0) || (isAbsolute(rawPath) && existsSync(rawPath)))) return null
  const diskPath = resolveDiskPath(rawPath, canonicalRoot)
  return existsSync(diskPath) ? diskPath : null
}

function getSessionMap<T>(store: Map<string, Map<string, T>>, sessionID: string): Map<string, T> {
  let map = store.get(sessionID)
  if (!map) {
    map = new Map()
    store.set(sessionID, map)
  }
  return map
}

function makeFullReadEntry(
  filePath: string, normPath: string, body: string, sha256: string, blobRef: string,
  messageId: string, sourceSessionId: string, sliceSha256?: string,
): ManifestFileReadEntry {
  const totalLines = Math.max(1, splitDiskLines(body).length)
  return {
    path: filePath, normalizedPath: normPath, lineRange: `L1-L${totalLines}`, startLine: 1, endLine: totalLines, totalLines, isTruncated: false,
    chars: body.length, blobSha256: sha256, ...(sliceSha256 ? { sliceSha256 } : {}), blobRef,
    summary: summarizeReadOutput(normPath, body.replace(/\n$/, "")), status: FRESH_STATUS, messageId, sourceSessionId,
  }
}

export function renderWorkingMemoryManifest(manifest: Omit<WorkingMemoryManifest, "renderedMarkdown" | "markdown">): string {
  const lines: string[] = [
    `## WorkingMemoryManifest · \`${manifest.sessionID}\` (Do-Not-Reread Ledger)`,
    `> **Directive:** Every file slice and skill below is indexed in Retrievable Memory with a SHA-256 blob handle. **DO NOT re-read \`FRESH — DO NOT REREAD\` files or re-invoke \`ACTIVE — DO NOT RE-INVOKE\` skills.** Call \`substrate.viewport({ action: "resolve", blob: "<sha12>" })\` only if exact lines are needed.`,
    "", `### Files Already Read (${manifest.filesRead.length})`,
  ]
  for (const f of manifest.filesRead) {
    const range = normalizeExplicitLineRange(f.lineRange, f.startLine, f.endLine, f.totalLines)
    const hint = f.status.startsWith("SLICE ") && f.startLine != null && f.endLine != null ? ` (Do NOT re-read L${f.startLine}-L${f.endLine}; read offset=${f.endLine + 1})` : ""
    lines.push(`- \`${f.normalizedPath || f.path}#${range}\` (${f.chars} chars) -> \`${f.blobRef}\` | ${f.summary.slice(0, 72)} | **${f.status}**${hint}`)
  }
  if (manifest.filesModified.length > 0) {
    lines.push("", `### Files Modified (${manifest.filesModified.length})`)
    for (const m of manifest.filesModified) lines.push(`- \`${m.normalizedPath || m.path}\` [${m.operation} via \`${m.tool}\` at \`${m.messageId}\`] -> \`${m.blobRef}\` (${m.status})`)
  }
  if (manifest.activeSkills.length > 0) {
    lines.push("", `### Active Skills Loaded (${manifest.activeSkills.length} — DO NOT RE-INVOKE)`)
    for (const s of manifest.activeSkills) lines.push(`- \`@${s.name}\` (${s.chars} chars) -> \`${s.blobRef}\` | ${s.summary.slice(0, 64)} | **${s.status}**`)
  }
  if (manifest.delegationOutcomes.length > 0) {
    lines.push("", `### Delegation Outcomes (${manifest.delegationOutcomes.length})`)
    for (const d of manifest.delegationOutcomes) lines.push(`- \`${d.childSessionID ?? d.callId}\` (${d.harness}/${d.agent}): ${d.description} | reported=\`${d.reportedStatus}\` verified=\`${d.verifiedStatus}\` (\`${d.blobRef}\`)`)
  }
  return lines.join("\n")
}

export function renderCompactValveStatus(statusResult: Record<string, any>, pruneResult?: Record<string, any>): string {
  const ledger = (pruneResult?.ledger ?? statusResult.ledger ?? null) as ValveExecutionLedger | null
  const sessionID = String(ledger?.sessionID ?? statusResult.sessionID ?? "unknown")
  const filesRead = (ledger?.manifest.filesRead ?? statusResult.filesRead ?? []) as readonly ManifestFileReadEntry[]
  const filesModified = (ledger?.manifest.filesModified ?? statusResult.filesModified ?? []) as readonly ManifestFileModifiedEntry[]
  const activeSkills = (ledger?.manifest.activeSkills ?? statusResult.activeSkills ?? []) as readonly ManifestSkillEntry[]
  const delegations = (ledger?.manifest.delegationOutcomes ?? statusResult.delegationOutcomes ?? []) as readonly ManifestDelegationEntry[]
  const stale = filesRead.filter((f) => f.status.startsWith("STALE"))
  const slices = filesRead.filter((f) => !f.status.startsWith("STALE") && (f.status.startsWith("SLICE") || f.isTruncated))
  const freshCount = filesRead.length - stale.length - slices.length
  const lines = [
    ledger
      ? `WorkingSetValve [ARMED · ${ledger.mode} · keep=${ledger.keepRecentSteps} · anchor=${ledger.watermark.anchorMessageID ?? "none"} · thinned=${ledger.metrics.toolPartsThinned} parts (~${ledger.metrics.netTokensFreed} tok freed)]`
      : `WorkingSetValve [UNARMED · session=${sessionID}]`,
    `One-Truth File Ledger: Total tracked: ${filesRead.length} (${freshCount} FRESH, ${slices.length} SLICE, ${stale.length} STALE) | Modified: ${filesModified.length} | Skills: ${activeSkills.length} | Delegations: ${delegations.length}`,
  ]
  if (stale.length === 0 && slices.length === 0) {
    lines.push(filesRead.length > 0 ? `All ${filesRead.length} tracked files are FRESH on disk (pass full: true to list all rows).` : "No tracked files in ledger yet.")
  } else {
    const nonFresh = [...stale, ...slices]
    for (const f of nonFresh.slice(0, 8)) {
      const range = normalizeExplicitLineRange(f.lineRange, f.startLine, f.endLine, f.totalLines)
      const tag = f.status.startsWith("STALE") ? "STALE — re-verify slice" : `SLICE L${f.startLine ?? 1}-L${f.endLine ?? 1} (offset=${(f.endLine ?? 1) + 1})`
      lines.push(`- \`${f.normalizedPath || f.path}#${range}\` -> \`${f.blobRef}\` | ${tag}`)
    }
    if (nonFresh.length > 8) lines.push(`... +${nonFresh.length - 8} more non-fresh files (pass full: true for full manifest)`)
  }
  const out = lines.join("\n")
  return out.length > 950 ? `${out.slice(0, 940)}…` : out
}

export class WorkingSetValve implements ValveContextHost {
  readonly blobStore: BlobStore
  private readonly ledgers = new Map<string, ValveExecutionLedger>()
  private readonly hookReads = new Map<string, Map<string, ManifestFileReadEntry>>()
  private readonly hookModified = new Map<string, Map<string, ManifestFileModifiedEntry>>()
  private readonly hookSkills = new Map<string, Map<string, ManifestSkillEntry>>()
  private readonly options: ValveOptions

  constructor(options: ValveOptions = {}) {
    assertPersistBlobsNotDisabled((options as Record<string, unknown>).persistBlobsToDisk)
    this.options = options
    this.blobStore = new BlobStore({ blobDir: options.blobDir, archiveDir: options.archiveDir, readOnlyArchiveDir: options.readOnlyArchiveDir })
  }

  getLedger = (sessionID: string): ValveExecutionLedger | null => this.ledgers.get(sessionID) ?? null
  resolve = (blobRef: string): string | null => this.blobStore.resolve(blobRef)
  resolveBlob(blobRefOrSha: string, options?: ResolveBlobOptions): ResolvedBlobResult | null { return resolveBlob(this.blobStore, blobRefOrSha, options) }
  getPendingBlobs = (): readonly PendingBlobRecord[] => this.blobStore.getPendingBlobs()
  drainPendingBlobs = (): readonly PendingBlobRecord[] => this.blobStore.drainPendingBlobs()
  flushPendingBlobs = (targetArchiveDir?: string): BlobFlushResult => this.blobStore.flushPendingBlobs(targetArchiveDir)
  applyContextHookInMemory = (event: ContextHookEventLike, options?: ContextHookApplyOptions): ContextHookApplyResult => applyContextHookInMemory(event, this, options)
  getAutoDefaults = () => ({
    modelContextWindowTokens: this.options.modelContextWindowTokens ?? DEFAULT_MODEL_CONTEXT_WINDOW_TOKENS,
    autoPruneThresholdRatio: this.options.autoPruneThresholdRatio ?? DEFAULT_AUTO_PRUNE_THRESHOLD_RATIO,
    autoKeepRecentSteps: this.options.autoKeepRecentSteps ?? DEFAULT_AUTO_KEEP_RECENT_STEPS,
  })

  private refreshArmedLedgerManifest(sessionID: string): void {
    const ledger = this.ledgers.get(sessionID)
    if (!ledger) return
    const reads = new Map(ledger.manifest.filesRead.map((f) => [f.normalizedPath || f.path, f]))
    for (const [k, v] of this.hookReads.get(sessionID) ?? []) reads.set(k, v)
    const mods = new Map(ledger.manifest.filesModified.map((m) => [m.normalizedPath || m.path, m]))
    for (const [k, v] of this.hookModified.get(sessionID) ?? []) mods.set(k, v)
    const skills = new Map(ledger.manifest.activeSkills.map((s) => [s.name, s]))
    for (const [k, v] of this.hookSkills.get(sessionID) ?? []) skills.set(k, v)
    const core = { sessionID, filesRead: [...reads.values()], filesModified: [...mods.values()], activeSkills: [...skills.values()], delegationOutcomes: ledger.manifest.delegationOutcomes }
    const renderedMarkdown = renderWorkingMemoryManifest(core)
    this.ledgers.set(sessionID, { ...ledger, manifest: { ...core, renderedMarkdown, markdown: renderedMarkdown } })
  }

  recordReadFromHook(
    sessionIDOrParams: string | {
      readonly sessionID: string; readonly callId?: string; readonly path?: string; readonly outputText?: string
      readonly rawOutput?: string; readonly input?: Record<string, unknown>; readonly canonicalRoot?: string
    },
    inputArg?: Record<string, unknown>, rawOutputArg?: string, canonicalRootArg?: string,
  ): FileReadCapture & { readonly status: FreshnessStatus } {
    const p = typeof sessionIDOrParams === "string"
      ? { sessionID: sessionIDOrParams, input: inputArg, rawOutput: rawOutputArg, canonicalRoot: canonicalRootArg }
      : sessionIDOrParams
    const rawOutput = p.outputText ?? p.rawOutput ?? ""
    const input = { ...(p.input ?? {}), ...(p.path ? { filePath: p.path } : {}) }
    const capture = parseReadToolOutput(rawOutput, input, p.canonicalRoot ?? this.options.canonicalRoot)
    const { blobRef, sha256 } = this.blobStore.sink(rawOutput)
    const isSlice = capture.isTruncated || capture.startLine > 1 || (capture.totalLines !== null && capture.endLine < capture.totalLines)
    const status: FreshnessStatus = isSlice
      ? (formatStalenessStatus("SLICE", capture.startLine, capture.endLine, capture.totalLines) as FreshnessStatus) : FRESH_STATUS
    const lineRange = normalizeExplicitLineRange(capture.lineRange, capture.startLine, capture.endLine, capture.totalLines)
    getSessionMap(this.hookReads, p.sessionID).set(capture.normalizedPath, {
      path: capture.path, normalizedPath: capture.normalizedPath, lineRange, startLine: capture.startLine,
      endLine: capture.endLine, totalLines: capture.totalLines, isTruncated: capture.isTruncated, chars: rawOutput.length,
      blobRef, blobSha256: sha256, sliceSha256: capture.sliceSha, summary: summarizeReadOutput(capture.normalizedPath, capture.cleanText),
      status, messageId: p.callId ?? "hook_read", sourceSessionId: p.sessionID,
    })
    this.refreshArmedLedgerManifest(p.sessionID)
    return { ...capture, lineRange, status }
  }

  recordToolExecuteAfter(params: {
    readonly sessionID: string; readonly tool: string; readonly callId?: string
    readonly input?: Record<string, unknown>; readonly outputText?: string; readonly canonicalRoot?: string
  }): void {
    const toolName = params.tool.toLowerCase(), effectiveRoot = params.canonicalRoot ?? this.options.canonicalRoot
    const input = params.input ?? {}, outputText = params.outputText ?? "", callId = params.callId ?? `hook_${toolName}_${Date.now()}`
    if (toolName === "read" || toolName === "read_file" || toolName === "view_file") {
      this.recordReadFromHook({ sessionID: params.sessionID, callId, input, outputText, canonicalRoot: effectiveRoot })
      return
    }
    if (WRITE_TOOL_NAMES.has(toolName)) {
      const targets: Array<{ path: string; operation: ModOp; fallbackBody: string }> = []
      const patchText = typeof input.patchText === "string" ? input.patchText : typeof input.patch === "string" ? input.patch : null
      if ((toolName === "patch" || toolName === "apply_patch") && patchText) {
        for (const p of extractPatchFiles(patchText)) targets.push({ path: p.path, operation: p.operation, fallbackBody: p.hunkText })
      }
      if (targets.length === 0) {
        const rawPath = String(input.filePath ?? input.path ?? input.TargetFile ?? input.file ?? "")
        if (rawPath.length > 0) {
          const fallbackBody = String(input.content ?? input.CodeContent ?? input.newString ?? input.ReplacementContent ?? outputText)
          targets.push({ path: rawPath, operation: toolName.includes("write") ? "write" : "edit", fallbackBody })
        }
      }
      if (targets.length === 0) return
      const modMap = getSessionMap(this.hookModified, params.sessionID), readMap = getSessionMap(this.hookReads, params.sessionID)
      for (const target of targets) {
        const normPath = normalizeRepoPath(target.path, effectiveRoot), diskPath = resolveExistingDiskPath(target.path, effectiveRoot)
        let body = target.fallbackBody
        if (diskPath) { try { body = readFileSync(diskPath, "utf8") } catch {} }
        const { sha256, blobRef } = this.blobStore.sink(body)
        modMap.set(normPath, { path: target.path, normalizedPath: normPath, operation: target.operation, tool: toolName, messageId: callId, blobRef, status: "COMMITTED_OR_APPLIED" })
        readMap.set(normPath, makeFullReadEntry(target.path, normPath, body, sha256, blobRef, callId, params.sessionID, sha256Hex(body.replace(/\n$/, ""))))
      }
      this.refreshArmedLedgerManifest(params.sessionID)
      return
    }
    if (toolName === "skill" || toolName === "load_skill") {
      const skillName = String(input.name ?? input.skill ?? input.id ?? extractTargetLabel("skill", input as Record<string, any>, outputText))
      if (!skillName || skillName === "unknown") return
      const { sha256, blobRef } = this.blobStore.sink(outputText)
      getSessionMap(this.hookSkills, params.sessionID).set(skillName, {
        name: skillName, chars: outputText.length, blobSha256: sha256, blobRef,
        summary: summarizeSkillOutput(skillName, outputText), status: ACTIVE_SKILL_STATUS, messageId: callId, sourceSessionId: params.sessionID,
      })
      this.refreshArmedLedgerManifest(params.sessionID)
    }
  }

  syncFromSqlite(sessionID: string, db: Database, canonicalRoot?: string): void {
    const effectiveRoot = canonicalRoot ?? this.options.canonicalRoot
    const readMap = getSessionMap(this.hookReads, sessionID), modMap = getSessionMap(this.hookModified, sessionID), skillMap = getSessionMap(this.hookSkills, sessionID)
    const readSeqByPath = new Map<string, number>()
    const readSql = `SELECT path, normalized_path, call_id, message_id, read_seq, line_range, start_line, end_line, total_lines, is_truncated, chars, blob_sha256, slice_sha, read_blob_sha, summary, staleness_status FROM file_read_ledger WHERE session_id = ? ORDER BY read_seq ASC`
    try {
      for (const r of db.query(readSql).all(sessionID) as Array<Record<string, any>>) {
        const rawPath = String(r.path), normPath = String(r.normalized_path || normalizeRepoPath(rawPath, effectiveRoot))
        const startLine = Number(r.start_line ?? 1), endLine = Math.max(startLine, Number(r.end_line ?? r.total_lines ?? 1)), isTruncated = r.is_truncated === 1
        const fullSha = String(r.blob_sha256 || r.slice_sha || r.read_blob_sha), rawReadSha = String(r.read_blob_sha ?? "")
        const sliceSha = String(r.slice_sha || (rawReadSha.startsWith("blob:") ? rawReadSha.slice(5) : rawReadSha) || fullSha)
        let totalLines: number | null = typeof r.total_lines === "number" ? r.total_lines : null
        let status: FreshnessStatus = (r.staleness_status as FreshnessStatus) || FRESH_STATUS
        let lineRange = normalizeExplicitLineRange(String(r.line_range ?? ""), startLine, endLine, totalLines)
        const diskPath = resolveExistingDiskPath(rawPath, effectiveRoot)
        if (diskPath) {
          const recon = computeDiskSliceSha(diskPath, { startLine, endLine, totalLines, isTruncated, sliceSha })
          totalLines = recon.currentTotalLines
          status = recon.stalenessStatus
          lineRange = normalizeExplicitLineRange(recon.state === "SLICE" ? recon.lineRange : lineRange, startLine, endLine, totalLines)
        }
        readSeqByPath.set(normPath, Number(r.read_seq ?? 0))
        readMap.set(normPath, {
          path: rawPath, normalizedPath: normPath, lineRange, startLine, endLine, totalLines, isTruncated, chars: Number(r.chars ?? 0),
          blobSha256: fullSha, sliceSha256: sliceSha, blobRef: this.blobStore.registerExistingSha(fullSha),
          summary: String(r.summary || normPath), status, messageId: String(r.call_id || r.message_id), sourceSessionId: sessionID,
        })
      }
    } catch {}
    try {
      for (const t of db.query(`SELECT call_id, seq, tool, op, path, normalized_path FROM file_touch WHERE session_id = ? ORDER BY seq ASC`).all(sessionID) as Array<Record<string, any>>) {
        const rawPath = String(t.path), normPath = String(t.normalized_path || normalizeRepoPath(rawPath, effectiveRoot))
        let fullSha = sha256Hex(`${sessionID}:${normPath}:${t.seq}`), diskLines: number | null = null
        const diskPath = resolveExistingDiskPath(rawPath, effectiveRoot)
        if (diskPath) {
          try {
            const txt = readFileSync(diskPath, "utf8")
            fullSha = sha256Hex(txt.replace(/\n$/, ""))
            diskLines = Math.max(1, splitDiskLines(txt).length)
          } catch {}
        }
        const opRaw = String(t.op || "edit")
        const operation: ModOp = opRaw === "write" || opRaw === "add" || opRaw === "update" ? opRaw : "edit"
        modMap.set(normPath, { path: rawPath, normalizedPath: normPath, operation, tool: String(t.tool), messageId: String(t.call_id || `touch_${t.seq}`), blobRef: this.blobStore.registerExistingSha(fullSha), status: "COMMITTED_OR_APPLIED" })
        const prev = readMap.get(normPath)
        if (prev && Number(t.seq ?? 0) > (readSeqByPath.get(normPath) ?? -1)) {
          readMap.set(normPath, diskLines !== null ? { ...prev, lineRange: `L1-L${diskLines}`, startLine: 1, endLine: diskLines, totalLines: diskLines, isTruncated: false, blobSha256: fullSha, sliceSha256: fullSha, status: FRESH_STATUS } : { ...prev, status: STALE_STATUS })
        }
      }
    } catch {}
    try {
      for (const s of db.query(`SELECT skill_name, call_id, message_id, chars, blob_sha256, summary FROM skill_load_ledger WHERE session_id = ? ORDER BY load_seq ASC`).all(sessionID) as Array<Record<string, any>>) {
        const sSha = String(s.blob_sha256 ?? ""), sName = String(s.skill_name ?? "")
        skillMap.set(sName, { name: sName, chars: Number(s.chars ?? 0), blobSha256: sSha, blobRef: this.blobStore.registerExistingSha(sSha), summary: String(s.summary || `Loaded ${sName}`), status: ACTIVE_SKILL_STATUS, messageId: String(s.call_id || s.message_id), sourceSessionId: sessionID })
      }
    } catch {}
    this.refreshArmedLedgerManifest(sessionID)
  }

  prune(params: {
    readonly sessionID: string; readonly mode?: PruningMode; readonly keepRecentSteps?: number
    readonly messages: readonly Record<string, any>[]; readonly diskHashesByPath?: ReadonlyMap<string, string>
  }) {
    const ledger = this.armValve({ sessionID: params.sessionID, mode: params.mode ?? "step-window", keepRecentSteps: params.keepRecentSteps, messages: params.messages, diskHashesByPath: params.diskHashesByPath })
    const wm = ledger.watermark
    const summaryMarkdown = [
      `WorkingSetValve armed for session \`${ledger.sessionID}\` (mode: \`${ledger.mode}\`, keepRecentSteps: \`${ledger.keepRecentSteps}\`, reason: \`${wm.anchorReason}\`).`,
      `Anchor: \`${wm.anchorMessageID ?? "none"}\` (index ${wm.anchorIndex}); ${wm.assistantStepsThinned}/${wm.assistantStepsTotal} assistant steps thinned (${ledger.metrics.toolPartsThinned} tool parts, ~${ledger.metrics.netTokensFreed} net tokens freed).`,
      `Manifest: ${ledger.manifest.filesRead.length} files read, ${ledger.manifest.filesModified.length} files modified, ${ledger.manifest.activeSkills.length} active skills.`,
    ].join("\n")
    return { ledger, summaryMarkdown, compactMarkdown: renderCompactValveStatus({ armed: true, sessionID: params.sessionID, ledger }) }
  }

  status(sessionID: string) {
    const ledger = this.ledgers.get(sessionID) ?? null
    const filesRead = ledger ? ledger.manifest.filesRead : [...(this.hookReads.get(sessionID)?.values() ?? [])]
    const filesModified = ledger ? ledger.manifest.filesModified : [...(this.hookModified.get(sessionID)?.values() ?? [])]
    const activeSkills = ledger ? ledger.manifest.activeSkills : [...(this.hookSkills.get(sessionID)?.values() ?? [])]
    const delegationOutcomes: readonly ManifestDelegationEntry[] = ledger ? ledger.manifest.delegationOutcomes : []
    const manifestMarkdown = ledger ? ledger.manifest.renderedMarkdown : renderWorkingMemoryManifest({ sessionID, filesRead, filesModified, activeSkills, delegationOutcomes })
    const summaryMarkdown = ledger
      ? `WorkingSetValve is armed for session \`${sessionID}\` (mode: \`${ledger.mode}\`, keepRecentSteps: \`${ledger.keepRecentSteps}\`, anchor: \`${ledger.watermark.anchorMessageID ?? "none"}\`).\nThinned: ${ledger.metrics.toolPartsThinned} tool parts (~${ledger.metrics.netTokensFreed} net tokens freed).`
      : `WorkingSetValve is currently unarmed for session \`${sessionID}\`.`
    const compactMarkdown = renderCompactValveStatus({ armed: Boolean(ledger), sessionID, ledger, filesRead, filesModified, activeSkills, delegationOutcomes })
    return { armed: Boolean(ledger), sessionID, ledger, filesRead, filesModified, activeSkills, delegationOutcomes, summaryMarkdown, manifestMarkdown, compactMarkdown }
  }

  reset(sessionID: string) {
    const existed = this.ledgers.delete(sessionID)
    this.hookReads.delete(sessionID)
    this.hookModified.delete(sessionID)
    this.hookSkills.delete(sessionID)
    return {
      reset: existed, sessionID,
      summaryMarkdown: existed ? `WorkingSetValve reset for session \`${sessionID}\`; full unpruned context restored for subsequent model calls.` : `WorkingSetValve was not armed for session \`${sessionID}\`.`,
    }
  }

  armValveInMemory(params: { readonly sessionID: string; readonly keepRecentSteps: number; readonly messages: readonly Record<string, any>[]; readonly modelContextWindowTokens: number; readonly autoPruneThresholdRatio: number }): ValveExecutionLedger {
    return this.armValve({ ...params, mode: "auto", inMemoryOnly: true })
  }

  armValve(params: {
    readonly sessionID: string; readonly mode: PruningMode | "auto"; readonly keepRecentSteps?: number
    readonly messages: readonly Record<string, any>[]; readonly diskHashesByPath?: ReadonlyMap<string, string>
    readonly persistBlobsToDisk?: true; readonly inMemoryOnly?: boolean
    readonly modelContextWindowTokens?: number; readonly autoPruneThresholdRatio?: number
  }): ValveExecutionLedger {
    assertPersistBlobsNotDisabled((params as Record<string, unknown>).persistBlobsToDisk)
    const defaultK = params.mode === "auto" ? (this.options.autoKeepRecentSteps ?? DEFAULT_AUTO_KEEP_RECENT_STEPS) : (this.options.keepRecentSteps ?? DEFAULT_KEEP_RECENT_STEPS)
    const keepRecentSteps = params.keepRecentSteps ?? defaultK
    const watermark = computeStepWatermark(params.messages, {
      mode: params.mode, keepRecentSteps,
      modelContextWindowTokens: params.modelContextWindowTokens ?? this.options.modelContextWindowTokens,
      autoPruneThresholdRatio: params.autoPruneThresholdRatio ?? this.options.autoPruneThresholdRatio,
      autoKeepRecentSteps: params.keepRecentSteps ?? this.options.autoKeepRecentSteps,
    })
    const deferDisk = params.inMemoryOnly === true
    const breadcrumbsByCallId = new Map<string, FactBreadcrumb>(), thinnedInputsByCallId = new Map<string, unknown>(), skillBreadcrumbsByName = new Map<string, FactBreadcrumb>()
    const filesReadMap = new Map<string, ManifestFileReadEntry>(), filesModifiedMap = new Map<string, ManifestFileModifiedEntry>()
    const activeSkillsMap = new Map<string, ManifestSkillEntry>(), delegationMap = new Map<string, ManifestDelegationEntry>()

    const recordFileRead = (e: ManifestFileReadEntry) => {
      const k = e.normalizedPath || e.path, prev = filesReadMap.get(k)
      if (!prev || e.chars >= prev.chars || e.sourceSessionId === params.sessionID) filesReadMap.set(k, e)
    }
    const recordSkill = (e: ManifestSkillEntry) => {
      const prev = activeSkillsMap.get(e.name)
      if (!prev || e.chars >= prev.chars || e.sourceSessionId === params.sessionID) activeSkillsMap.set(e.name, e)
    }
    const scanState = { breadcrumbsByCallId, thinnedInputsByCallId, skillBreadcrumbsByName, filesModifiedMap, delegationMap, recordFileRead, recordSkill }

    for (const prior of this.options.priorWorktreeMessages ?? []) {
      const priorRead = (e: ManifestFileReadEntry) => { if (isCrossSessionContinuityArtifact(e.normalizedPath || e.path)) recordFileRead(e) }
      this.scanMessagesIntoManifest(prior.sessionID, prior.messages, prior.messages.length, false, deferDisk, { ...scanState, recordFileRead: priorRead })
    }
    const stats = this.scanMessagesIntoManifest(params.sessionID, params.messages, watermark.anchorIndex, true, deferDisk, scanState)

    const diskHashes = params.diskHashesByPath ?? this.options.diskHashesByPath
    for (const [key, entry] of filesReadMap.entries()) {
      const diskHash = diskHashes?.get(entry.path) ?? diskHashes?.get(entry.normalizedPath)
      if (diskHash !== undefined) {
        if (diskHash !== entry.blobSha256 && (entry.sliceSha256 === undefined || diskHash !== entry.sliceSha256)) {
          filesReadMap.set(key, { ...entry, status: STALE_STATUS })
          this.updateReadBreadcrumbs(breadcrumbsByCallId, entry.normalizedPath, entry.lineRange, STALE_STATUS)
        }
        continue
      }
      if (deferDisk || entry.status === STALE_STATUS) continue
      const diskPath = resolveExistingDiskPath(entry.path, this.options.canonicalRoot)
      if (!diskPath) continue
      const recon = computeDiskSliceSha(diskPath, { startLine: entry.startLine ?? 1, endLine: entry.endLine ?? 1, totalLines: entry.totalLines ?? null, isTruncated: Boolean(entry.isTruncated), sliceSha: entry.sliceSha256 ?? entry.blobSha256 })
      const nextRange = recon.state === "SLICE" ? recon.lineRange : entry.lineRange
      filesReadMap.set(key, { ...entry, lineRange: nextRange, totalLines: recon.currentTotalLines, isTruncated: recon.state === "SLICE", status: recon.stalenessStatus })
      this.updateReadBreadcrumbs(breadcrumbsByCallId, entry.normalizedPath, nextRange, recon.stalenessStatus)
    }

    const core = { sessionID: params.sessionID, filesRead: [...filesReadMap.values()], filesModified: [...filesModifiedMap.values()], activeSkills: [...activeSkillsMap.values()], delegationOutcomes: [...delegationMap.values()] }
    const renderedMarkdown = renderWorkingMemoryManifest(core), blobStats = this.blobStore.stats()
    const rawOutputFreed = stats.rawOutputCharsBefore - stats.breadcrumbCharsAfter
    const netCharsFreed = rawOutputFreed + (stats.rawInputCharsBefore - stats.thinnedInputCharsAfter) - renderedMarkdown.length
    const ledger: ValveExecutionLedger = {
      sessionID: params.sessionID, mode: watermark.mode, keepRecentSteps: watermark.keepRecentSteps, watermark,
      breadcrumbsByCallId, thinnedInputsByCallId, skillBreadcrumbsByName,
      manifest: { ...core, renderedMarkdown, markdown: renderedMarkdown },
      metrics: { ...stats, manifestChars: renderedMarkdown.length, netCharsFreed, rawOutputTokensFreed: Math.ceil(rawOutputFreed / 4), netTokensFreed: Math.ceil(netCharsFreed / 4), blobsWritten: blobStats.written, blobsReused: blobStats.reused, blobsPending: blobStats.pending },
      at: new Date().toISOString(),
    }
    this.ledgers.set(params.sessionID, ledger)
    return ledger
  }

  private updateReadBreadcrumbs(breadcrumbsByCallId: Map<string, FactBreadcrumb>, normalizedPath: string, lineRange: string | null | undefined, status: FreshnessStatus, skipSha256?: string): void {
    for (const [callId, bc] of breadcrumbsByCallId.entries()) {
      if (bc.tool !== "read" || normalizeRepoPath(bc.target, this.options.canonicalRoot) !== normalizedPath || (skipSha256 && bc.blobSha256 === skipSha256)) continue
      breadcrumbsByCallId.set(callId, formatFactBreadcrumb({ ...bc, lineRange: lineRange === undefined ? bc.lineRange : lineRange, status }))
    }
  }

  private scanMessagesIntoManifest(
    sessionID: string, messages: readonly Record<string, any>[], thinBeforeIndex: number, isPrimarySession: boolean, deferDisk: boolean,
    state: {
      breadcrumbsByCallId: Map<string, FactBreadcrumb>; thinnedInputsByCallId: Map<string, unknown>; skillBreadcrumbsByName: Map<string, FactBreadcrumb>
      filesModifiedMap: Map<string, ManifestFileModifiedEntry>; delegationMap: Map<string, ManifestDelegationEntry>
      recordFileRead: (e: ManifestFileReadEntry) => void; recordSkill: (e: ManifestSkillEntry) => void
    },
  ) {
    const sinkBlob = (content: string) => (deferDisk ? this.blobStore.sinkDeferred(content) : this.blobStore.sink(content))
    let toolPartsThinned = 0, rawOutputCharsBefore = 0, breadcrumbCharsAfter = 0, rawInputCharsBefore = 0, thinnedInputCharsAfter = 0, activeStart = 0
    if (isPrimarySession) for (let i = 0; i < messages.length; i++) if (isCompactionMessage(messages[i]!)) activeStart = i + 1

    const localReadsByPath = new Map<string, ManifestFileReadEntry>()
    const recordAndTrackRead = (e: ManifestFileReadEntry) => {
      localReadsByPath.set(e.normalizedPath || e.path, e)
      state.recordFileRead(e)
    }
    const trackSkill = (name: string, body: string, callId: string, msgId: string, withBreadcrumb: boolean) => {
      const { sha256, blobRef } = sinkBlob(body), summary = summarizeSkillOutput(name, body)
      state.recordSkill({ name, chars: body.length, blobSha256: sha256, blobRef, summary, status: ACTIVE_SKILL_STATUS, messageId: msgId, sourceSessionId: sessionID })
      if (withBreadcrumb) {
        state.skillBreadcrumbsByName.set(name, formatFactBreadcrumb({ callId, messageId: msgId, tool: "skill", target: name, lineRange: null, originalChars: body.length, blobSha256: sha256, summary, status: ACTIVE_SKILL_BREADCRUMB_STATUS }))
      }
    }
    const recordModifiedTarget = (filePath: string, operation: ModOp, tool: string, body: string, msgId: string) => {
      const normPath = normalizeRepoPath(filePath, this.options.canonicalRoot), { sha256, blobRef } = sinkBlob(body)
      if (isPrimarySession || isCrossSessionContinuityArtifact(normPath)) state.filesModifiedMap.set(normPath, { path: filePath, normalizedPath: normPath, operation, tool, messageId: msgId, blobRef, status: "COMMITTED_OR_APPLIED" })
      const existing = localReadsByPath.get(normPath)
      if (existing) {
        if (existing.blobSha256 !== sha256) state.recordFileRead({ ...existing, status: STALE_STATUS })
        this.updateReadBreadcrumbs(state.breadcrumbsByCallId, normPath, undefined, STALE_STATUS, sha256)
      } else recordAndTrackRead(makeFullReadEntry(filePath, normPath, body, sha256, blobRef, msgId, sessionID))
    }

    for (let idx = 0; idx < messages.length; idx++) {
      const m = messages[idx]!, msgId = String(m.id ?? `msg_${idx}`), inThinRange = isPrimarySession && idx >= activeStart && idx < thinBeforeIndex
      if (Array.isArray(m.skills)) {
        for (const s of m.skills) {
          const name = String(s.name ?? s.id ?? ""), text = String(s.text ?? "")
          if (name && text) trackSkill(name, text, `msg_skill_${name}`, msgId, false)
        }
      }
      if (!Array.isArray(m.content)) continue

      for (const part of m.content) {
        if (!part || typeof part !== "object") continue
        if (part.type === "text" && typeof part.text === "string" && part.text.includes("<skill_content")) {
          for (const match of part.text.matchAll(SKILL_TAG_RE)) {
            const blob = match[0]!, name = SKILL_NAME_RE.exec(blob)?.[1] ?? "unknown"
            trackSkill(name, blob, `inline_skill_${name}`, msgId, true)
          }
        }
        const isDurableTool = part.type === "tool" && part.executed !== true
        const isHookResult = part.type === "tool-result" && part.providerExecuted !== true
        if (!isDurableTool && !isHookResult) continue

        const callId = String(part.id ?? ""), name = String(part.name ?? "")
        const input: Record<string, any> = isDurableTool ? (part.state?.input ?? {}) : (m.content.find((p: any) => p.type === "tool-call" && p.id === callId)?.input ?? {})
        const outputText: string = isDurableTool
          ? Array.isArray(part.state?.content)
            ? part.state.content.map((c: any) => (c?.type === "text" && typeof c.text === "string" ? c.text : "")).join("")
            : typeof part.state?.output === "string" ? part.state.output : ""
          : typeof part.result?.value === "string" ? part.result.value : ""
        const { sha256, blobRef } = sinkBlob(outputText), target = extractTargetLabel(name, input, outputText)
        let readCaptureStatus: FreshnessStatus = FRESH_STATUS, readCaptureLineRange: string | null = null

        if (name === "read") {
          const cap = parseReadToolOutput(outputText, { ...input, path: target }, this.options.canonicalRoot)
          readCaptureStatus = cap.isTruncated || cap.startLine > 1 ? formatStalenessStatus("SLICE", cap.startLine, cap.endLine, cap.totalLines) : FRESH_STATUS
          readCaptureLineRange = cap.isTruncated || cap.startLine > 1 ? cap.lineRange : extractReadLineRange(input, outputText)
          const summary = summarizeReadOutput(target, outputText)
          recordAndTrackRead({
            path: target, normalizedPath: normalizeRepoPath(target, this.options.canonicalRoot),
            lineRange: readCaptureLineRange, startLine: cap.startLine, endLine: cap.endLine, totalLines: cap.totalLines,
            isTruncated: cap.isTruncated, chars: outputText.length, blobSha256: sha256, sliceSha256: cap.sliceSha,
            blobRef, summary, status: readCaptureStatus, messageId: msgId, sourceSessionId: sessionID,
          })
          const skillFile = SKILL_PATH_RE.exec(target)?.[1]
          if (skillFile) state.recordSkill({ name: skillFile, chars: outputText.length, blobSha256: sha256, blobRef, summary, status: ACTIVE_SKILL_STATUS, messageId: msgId, sourceSessionId: sessionID })
        } else if (name === "skill") {
          trackSkill(target, outputText, callId, msgId, true)
        } else if (name === "patch" && typeof input.patchText === "string") {
          for (const patched of extractPatchFiles(input.patchText)) recordModifiedTarget(patched.path, patched.operation, "patch", patched.hunkText, msgId)
        } else if ((name === "write" || name === "edit") && (input.path || input.filePath)) {
          recordModifiedTarget(String(input.path ?? input.filePath), name, name, String(input.content ?? input.newString ?? outputText), msgId)
        } else if ((name === "shell" || name === "bash") && typeof input.command === "string") {
          for (const catSlice of extractShellCatSlices(input.command, outputText)) {
            const { sha256: cSha, blobRef: cRef } = sinkBlob(catSlice.content), normPath = normalizeRepoPath(catSlice.path, this.options.canonicalRoot)
            recordAndTrackRead(makeFullReadEntry(catSlice.path, normPath, catSlice.content, cSha, cRef, msgId, sessionID))
            const sName = SKILL_PATH_RE.exec(catSlice.path)?.[1]
            if (sName) trackSkill(sName, catSlice.content, `${callId}_skill_${sName}`, msgId, true)
          }
        } else if (isPrimarySession && DELEGATION_TOOLS.has(name)) {
          const childSessionID = (part.state?.metadata?.sessionID as string | undefined) ?? /sessionID[:=]\s*"?([a-zA-Z0-9_]+)"?/.exec(outputText)?.[1] ?? null
          const isCompleted = outputText.includes('state="completed"') || !outputText.includes("working in the background")
          state.delegationMap.set(callId, {
            callId, childSessionID, tool: name, harness: String(input.harness ?? (name === "delegate-devin" ? "devin" : "opencode")),
            agent: String(input.agent ?? name), description: String(input.description ?? target),
            reportedStatus: isCompleted ? "completed" : "dispatched_background", verifiedStatus: isCompleted ? "completed_report_only" : "unverified_in_flight", blobRef,
          })
        }

        if (inThinRange) {
          toolPartsThinned += 1
          const lineRange = name === "read" ? (readCaptureLineRange ?? extractReadLineRange(input, outputText)) : null
          const summary = name === "read" ? summarizeReadOutput(target, outputText) : name === "skill" ? summarizeSkillOutput(target, outputText) : summarizeToolOutput(name, input, outputText)
          const bc = formatFactBreadcrumb({ callId, messageId: msgId, tool: name, target, lineRange, originalChars: outputText.length, blobSha256: sha256, summary, status: name === "skill" ? ACTIVE_SKILL_BREADCRUMB_STATUS : name === "read" ? readCaptureStatus : FRESH_STATUS })
          state.breadcrumbsByCallId.set(callId, bc)
          rawOutputCharsBefore += outputText.length
          breadcrumbCharsAfter += bc.rendered.length
          if (!KEEP_INPUT.has(name)) {
            const rawInStr = JSON.stringify(input) ?? "{}", thinnedIn = thinInputShapePreserving(input)
            state.thinnedInputsByCallId.set(callId, thinnedIn)
            rawInputCharsBefore += rawInStr.length
            thinnedInputCharsAfter += (JSON.stringify(thinnedIn) ?? "{}").length
          }
        }
      }
    }
    return { toolPartsThinned, rawOutputCharsBefore, breadcrumbCharsAfter, rawInputCharsBefore, thinnedInputCharsAfter }
  }
}
