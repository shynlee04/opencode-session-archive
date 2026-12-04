import os from "node:os"
import path from "node:path"
import { estimateTokens } from "../archive/primitives.ts"
import { buildTrace, renderTraceLeaf, renderTracePackage } from "../changes/trace.ts"
import {
  ValidationError, buildCompactionPacketReadOnly, computeLiveFileReadRows, renderProvenanceReadOnly,
  renderStatusReadOnly, renderTimelineReadOnly, resolveSessionIdReadOnly,
  withReadOnlyIndexDb,
} from "../cli-renderers.ts"
import { dispatchGovernanceToolAction, type GovernanceToolAction } from "../governance/closeout-gate.ts"
import { dispatchIntelQuery, type IntelActionVerb } from "../honeycomb/intel-queries.ts"
import { isFreshOrSliceStatus, isSliceStatus } from "../viewports/continuity.ts"
import type { PruningMode } from "../viewports/context-hook.ts"
import { RECALL_ENTITY_KINDS, queryRrfRecall, type RecallEntityKind } from "../viewports/index.ts"
import { WorkingSetValve, renderCompactValveStatus, renderWorkingMemoryManifest } from "../viewports/valve-state.ts"

export const MCP_PROTOCOL_VERSION = "2024-11-05" as const
export const MCP_TOOL_NAMES = [
  "substrate_intel", "substrate_trace", "substrate_recall",
  "substrate_resolve", "substrate_valve", "substrate_gov",
] as const

export type McpToolName = (typeof MCP_TOOL_NAMES)[number]
export type DaemonToolShortName = "intel" | "trace" | "recall" | "resolve" | "valve" | "gov"

export interface JsonRpcRequest {
  readonly jsonrpc?: string; readonly id?: string | number | null; readonly method: string; readonly params?: unknown
}
export interface JsonRpcErrorObject { readonly code: number; readonly message: string; readonly data?: unknown }
export interface JsonRpcResponse {
  readonly jsonrpc: "2.0"; readonly id: string | number | null; readonly result?: unknown; readonly error?: JsonRpcErrorObject
}
export interface McpToolDefinition {
  readonly name: McpToolName; readonly description: string; readonly inputSchema: Readonly<Record<string, unknown>>
}
export interface DaemonMcpDeps {
  readonly projectRoot: string; readonly indexDbPath: string; readonly archiveDir?: string; readonly hostDbPath?: string
  readonly serverName?: string; readonly serverVersion?: string; readonly degradedCapabilities?: () => readonly string[]
}
export interface DaemonToolDispatchOutput {
  readonly ok: boolean; readonly tool: McpToolName; readonly action: string
  readonly markdown: string; readonly tokens: number; readonly metadata: Readonly<Record<string, unknown>>
}
export interface DaemonMcpHandler {
  readonly tools: readonly McpToolDefinition[]
  dispatchTool(toolName: McpToolName | DaemonToolShortName, args: Record<string, unknown>): Promise<DaemonToolDispatchOutput>
  handleRequest(rawRequest: unknown): Promise<JsonRpcResponse | null>
}
export interface StdioMcpHandler {
  handleLine(line: string): Promise<string | null>
  attachStreams(input: AsyncIterable<string | Uint8Array>, writeLine: (line: string) => void | Promise<void>): Promise<void>
}

const INTEL_ACTIONS = new Set<IntelActionVerb>(["overview", "impact", "similar", "drift"])
const TRACE_ACTIONS = new Set(["package", "leaf"] as const)
const RECALL_ACTIONS = new Set(["query", "timeline", "provenance", "compaction", "status"] as const)
const RESOLVE_ACTIONS = new Set(["blob", "ref"] as const)
const VALVE_ACTIONS = new Set(["prune", "status", "reset"] as const)
const GOV_ACTIONS = new Set<GovernanceToolAction>(["audit", "readiness", "drift", "verify", "onboard", "kb", "pin_drift"])
const VALVE_MODES = new Set<PruningMode>(["step-window", "recent", "initial", "all"])
const RECALL_SCOPES = new Set(["session", "project", "all-projects"] as const)
const RECALL_ENTITY_KIND_SET = new Set<string>(RECALL_ENTITY_KINDS)

const SHORT_TO_MCP: Readonly<Record<DaemonToolShortName, McpToolName>> = {
  intel: "substrate_intel", trace: "substrate_trace", recall: "substrate_recall",
  resolve: "substrate_resolve", valve: "substrate_valve", gov: "substrate_gov",
}

const S = { type: "string" } as const
const N = { type: "number" } as const
const B = { type: "boolean" } as const
const SA = { type: "array", items: { type: "string" } } as const

const makeSchema = (properties: Record<string, unknown>) => ({
  type: "object", required: ["action"], additionalProperties: false, properties,
})

export const MCP_TOOL_DEFINITIONS: readonly McpToolDefinition[] = [
  {
    name: "substrate_intel",
    description: "Read-only L1 code & test intelligence (overview | impact | similar | drift) with [path:L1-L2] anchors and hard maxTokens caps.",
    inputSchema: makeSchema({
      action: { type: "string", enum: ["overview", "impact", "similar", "drift"] },
      path: S, paths: SA, focusPaths: SA, symbol: S, symbolName: S, query: S, codeSnippet: S, threshold: N, maxTokens: N,
    }),
  },
  {
    name: "substrate_trace",
    description: "Live 2-call git + host-ledger change-set attribution (package | leaf).",
    inputSchema: makeSchema({
      action: { type: "string", enum: ["package", "leaf"] },
      sessionID: S, change: S, handle: S, branch: S, commit: S, path: S, maxTokens: N,
    }),
  },
  {
    name: "substrate_recall",
    description: "Read-only 3-way RRF cross-session recall & continuity (query | timeline | provenance | compaction | status).",
    inputSchema: makeSchema({
      action: { type: "string", enum: ["query", "timeline", "provenance", "compaction", "status"] },
      query: S, scope: { type: "string", enum: ["session", "project", "all-projects"] },
      sessionID: S, sessionId: S, entityKinds: { type: "array", items: { type: "string", enum: [...RECALL_ENTITY_KINDS] } },
      limit: N, maxTokens: N,
    }),
  },
  {
    name: "substrate_resolve",
    description: "Resolve content-addressed pruned blobs or continuation handles (blob | ref) with hard maxTokens and query filtering.",
    inputSchema: makeSchema({
      action: { type: "string", enum: ["blob", "ref"] },
      blob: S, ref: S, startLine: N, endLine: N, query: S, maxTokens: N, contextLines: N,
    }),
  },
  {
    name: "substrate_valve",
    description: "Control the step-watermark WorkingSetValve (prune | status | reset) with compact < 250-token default manifest.",
    inputSchema: makeSchema({
      action: { type: "string", enum: ["prune", "status", "reset"] },
      mode: { type: "string", enum: ["step-window", "recent", "initial", "all"] }, keepRecentSteps: N, sessionID: S, full: B,
    }),
  },
  {
    name: "substrate_gov",
    description: "Read-only L2/L3 governance readiness, drift audit, onboarding, grounded KB, pin-drift & tamper-evident closeout verification.",
    inputSchema: makeSchema({
      action: { type: "string", enum: ["audit", "readiness", "drift", "verify", "onboard", "kb", "pin_drift"] },
      scope: S, receiptId: S, reqAnchors: SA, sessionID: S, activeSlice: S, activeTicketId: S,
      query: S, codeAnchor: S, minOccurrences: N, limit: N, maxTokens: N,
    }),
  },
]

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v)

function requireAction<T extends string>(tool: string, raw: unknown, allowed: ReadonlySet<T>): T {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new ValidationError(`${tool} requires action: ${[...allowed].join(" | ")}`, { field: "action" })
  }
  const normalized = raw.trim().toLowerCase() as T
  if (!allowed.has(normalized)) {
    throw new ValidationError(`Unknown action "${raw}" for ${tool}; expected ${[...allowed].join(" | ")}`, {
      field: "action", details: { tool, received: raw, allowed: [...allowed] },
    })
  }
  return normalized
}

function optString(raw: unknown, field: string): string | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== "string") throw new ValidationError(`Invalid ${field}; expected string`, { field })
  return raw
}

function optInt(raw: unknown, field: string, min: number): number | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== "number" || !Number.isFinite(raw) || Math.floor(raw) < min) {
    throw new ValidationError(`Invalid ${field} "${String(raw)}"; expected finite integer >= ${min}`, { field })
  }
  return Math.floor(raw)
}

function optNum(raw: unknown, field: string, min: number, max: number): number | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < min || raw > max) {
    throw new ValidationError(`Invalid ${field} "${String(raw)}"; expected finite number in [${min}, ${max}]`, { field })
  }
  return raw
}

function optStringArray(raw: unknown, field: string): readonly string[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw) || raw.some((item) => typeof item !== "string")) {
    throw new ValidationError(`Invalid ${field}; expected string[]`, { field })
  }
  return raw as string[]
}

function optEntityKinds(raw: unknown): readonly RecallEntityKind[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw) || raw.some((item) => typeof item !== "string" || !RECALL_ENTITY_KIND_SET.has(item))) {
    throw new ValidationError(`Invalid entityKinds; expected subset of ${RECALL_ENTITY_KINDS.join(" | ")}`, { field: "entityKinds" })
  }
  return raw as RecallEntityKind[]
}

function normalizeToolName(rawName: string): McpToolName {
  if (rawName in SHORT_TO_MCP) return SHORT_TO_MCP[rawName as DaemonToolShortName]
  if (rawName.startsWith("substrate.")) {
    const short = rawName.slice("substrate.".length)
    if (short in SHORT_TO_MCP) return SHORT_TO_MCP[short as DaemonToolShortName]
  }
  if ((MCP_TOOL_NAMES as readonly string[]).includes(rawName)) return rawName as McpToolName
  throw new ValidationError(`Unknown MCP tool "${rawName}"; expected ${MCP_TOOL_NAMES.join(" | ")}`, { field: "name" })
}

const defaultHostDbPath = (): string =>
  path.join(process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share"), "opencode", "opencode.db")

export function createDaemonMcpHandler(deps: DaemonMcpDeps): DaemonMcpHandler {
  const archiveDir = deps.archiveDir ?? path.dirname(deps.indexDbPath)
  const hostDbPath = deps.hostDbPath ?? process.env.OPENCODE_DB_PATH ?? defaultHostDbPath()
  const serverName = deps.serverName ?? "hivemind-substrate"
  const serverVersion = deps.serverVersion ?? "0.2.0-beta.1"
  const sharedValve = new WorkingSetValve({ readOnlyArchiveDir: archiveDir, canonicalRoot: deps.projectRoot })

  const dispatchTool = async (
    rawToolName: McpToolName | DaemonToolShortName, input: Record<string, unknown>,
  ): Promise<DaemonToolDispatchOutput> => {
    const tool = normalizeToolName(rawToolName)
    const extra = deps.degradedCapabilities ? { degradedCapabilities: deps.degradedCapabilities() } : {}
    const out = (ok: boolean, action: string, markdown: string, meta: Record<string, unknown>, tokens?: number): DaemonToolDispatchOutput => ({
      ok, tool, action, markdown, tokens: tokens ?? estimateTokens(markdown), metadata: { ...extra, ...meta },
    })

    if (tool === "substrate_intel") {
      const action = requireAction(tool, input.action, INTEL_ACTIONS)
      const res = withReadOnlyIndexDb(deps.indexDbPath, (roDb) =>
        dispatchIntelQuery(roDb, action, {
          path: optString(input.path, "path"), paths: optStringArray(input.paths, "paths"),
          focusPaths: optStringArray(input.focusPaths, "focusPaths"), symbol: optString(input.symbol, "symbol"),
          symbolName: optString(input.symbolName, "symbolName"), query: optString(input.query, "query"),
          codeSnippet: optString(input.codeSnippet, "codeSnippet"),
          threshold: optNum(input.threshold, "threshold", 0, 1), maxTokens: optInt(input.maxTokens, "maxTokens", 1),
          rootDir: deps.projectRoot,
        }),
      )
      return out(true, action, res.markdown, { ...res.data, tokens: res.tokens, maxTokens: res.maxTokens, truncated: res.truncated }, res.tokens)
    }

    if (tool === "substrate_trace") {
      const action = requireAction(tool, input.action, TRACE_ACTIONS)
      const maxTokens = optInt(input.maxTokens, "maxTokens", 1)
      const sessionID = optString(input.sessionID, "sessionID")
      const commit = optString(input.commit, "commit")
      const handle = optString(input.handle, "handle")
      const branch = optString(input.branch, "branch")
      const filePath = optString(input.path, "path")
      const change = optString(input.change, "change")
      try {
        const result = buildTrace({
          root: deps.projectRoot, hostDbPath, sessionID, commit, archiveDbPath: deps.indexDbPath,
        })
        const md = action === "leaf"
          ? renderTraceLeaf(result, handle, branch, filePath, maxTokens)
          : renderTracePackage(result, change)
        return out(true, action, md, { changeId: result.change.id, state: result.change.state, counts: result.change.counts })
      } catch (err) {
        if (err instanceof ValidationError) throw err
        const message = err instanceof Error ? err.message : String(err)
        return out(false, action, `trace failed: ${message}`, { error: message })
      }
    }

    if (tool === "substrate_recall") {
      const action = requireAction(tool, input.action, RECALL_ACTIONS)
      const rawScope = optString(input.scope, "scope")
      if (rawScope !== undefined && !RECALL_SCOPES.has(rawScope as "session" | "project" | "all-projects")) {
        throw new ValidationError(`Invalid scope "${rawScope}"; expected session | project | all-projects`, { field: "scope" })
      }
      const scope = rawScope as "session" | "project" | "all-projects" | undefined
      const entityKinds = optEntityKinds(input.entityKinds)
      const maxTokens = optInt(input.maxTokens, "maxTokens", 1)
      const limit = optInt(input.limit, "limit", 1)
      const rawExplicitSession = optString(input.sessionID ?? input.sessionId, "sessionID")
      if (rawExplicitSession !== undefined && rawExplicitSession.trim().length === 0) {
        throw new ValidationError("Invalid sessionID; expected non-empty string", { field: "sessionID" })
      }
      const explicitSession = rawExplicitSession?.trim() || undefined

      if (action === "query") {
        const q = (optString(input.query, "query") ?? "").trim()
        if (!q) throw new ValidationError('substrate_recall({ action: "query" }) requires a non-empty query string', { field: "query" })
        if (scope === "session" && !explicitSession) {
          throw new ValidationError('substrate_recall({ action: "query", scope: "session" }) requires a non-empty sessionID', { field: "sessionID" })
        }
        const res = withReadOnlyIndexDb(deps.indexDbPath, (roDb) =>
          queryRrfRecall(roDb, { query: q, limit, maxTokens: maxTokens ?? 600, sessionId: explicitSession, scope, entityKinds }),
        )
        const mergedDegraded = [...new Set([...(deps.degradedCapabilities?.() ?? []), ...res.degradedCapabilities])]
        return out(
          true, action, res.markdown,
          {
            indexed: res.indexed, matchedCount: res.matchedCount, truncated: res.truncated, query: q,
            scope: res.scope, mode: res.mode, degradedCapabilities: mergedDegraded,
            hits: res.hits, markdown: res.markdown, latencyMs: res.latencyMs,
          },
          res.tokens,
        )
      }

      return withReadOnlyIndexDb(deps.indexDbPath, (roDb) => {
        const sessionID = resolveSessionIdReadOnly(roDb, explicitSession)
        if (action === "timeline") return out(true, action, renderTimelineReadOnly(roDb, sessionID), { sessionID })
        if (action === "provenance") return out(true, action, renderProvenanceReadOnly(roDb, sessionID, deps.projectRoot), { sessionID })
        if (action === "compaction") {
          const pkt = buildCompactionPacketReadOnly(roDb, { sessionID, canonicalRoot: deps.projectRoot, maxTokens: maxTokens ?? 1200 })
          return out(true, action, pkt.markdown, { sessionID: pkt.sessionID, indexed: pkt.indexed, truncated: pkt.truncated }, pkt.tokens)
        }
        const st = renderStatusReadOnly(roDb, sessionID, { canonicalRoot: deps.projectRoot, maxTokens })
        return out(true, action, st.markdown, { sessionID, indexed: st.indexed, deadLetterCount: st.deadLetterCount })
      })
    }

    if (tool === "substrate_resolve") {
      const action = requireAction(tool, input.action, RESOLVE_ACTIONS)
      const rawHandle =
        optString(input.blob, "blob") ??
        optString(input.ref, "ref") ??
        optString(input.blobRef, "blobRef") ??
        optString(input.sha, "sha") ??
        ""
      const handle = rawHandle.trim()
      if (!handle) throw new ValidationError(`${tool}({ action: "${action}" }) requires a non-empty blob or ref handle`, { field: "blob" })
      const startLine = optInt(input.startLine, "startLine", 1)
      const endLine = optInt(input.endLine, "endLine", 1)
      const query = optString(input.query, "query")?.trim() || undefined
      const maxTokens = optInt(input.maxTokens, "maxTokens", 1)
      const contextLines = optInt(input.contextLines, "contextLines", 0)
      let resolved: ReturnType<WorkingSetValve["resolveBlob"]>
      try {
        resolved = sharedValve.resolveBlob(handle, { startLine, endLine, query, maxTokens, contextLines })
      } catch (err) {
        if (err instanceof ValidationError) throw err
        throw new ValidationError(err instanceof Error ? err.message : String(err), { field: "maxTokens" })
      }
      if (!resolved) return out(false, action, `Blob not found: ${handle}`, { found: false, handle })
      return out(true, action, resolved.slice, { found: true, blobRef: resolved.blobRef, truncated: resolved.truncated, continuationHandle: resolved.continuationHandle }, resolved.tokens)
    }

    if (tool === "substrate_valve") {
      const action = requireAction(tool, input.action, VALVE_ACTIONS)
      const full = input.full === true
      const rawMode = optString(input.mode, "mode")
      if (rawMode !== undefined && !VALVE_MODES.has(rawMode as PruningMode)) {
        throw new ValidationError(`Invalid valve mode "${rawMode}"; expected step-window | recent | initial | all`, { field: "mode" })
      }
      const mode: PruningMode = (rawMode as PruningMode | undefined) ?? "step-window"
      const keepRecentSteps = optInt(input.keepRecentSteps, "keepRecentSteps", 1) ?? 1
      const explicitSession = optString(input.sessionID, "sessionID")
      return withReadOnlyIndexDb(deps.indexDbPath, (roDb) => {
        const sessionID = resolveSessionIdReadOnly(roDb, explicitSession)
        if (action === "reset") {
          const r = sharedValve.reset(sessionID)
          return out(true, action, r.summaryMarkdown, { sessionID, reset: r.reset })
        }
        const sqlFiles = computeLiveFileReadRows(roDb, sessionID, deps.projectRoot)
        const filesRead = sqlFiles.map((r) => ({
          path: r.path, normalizedPath: r.normalizedPath, lineRange: r.lineRange, chars: 0, blobSha256: "",
          blobRef: r.blobRef, summary: r.normalizedPath, status: r.stalenessStatus, messageId: "sqlite", sourceSessionId: sessionID,
        }))
        if (action === "status") {
          const compact = renderCompactValveStatus({ armed: false, sessionID, filesRead, filesModified: [], activeSkills: [], delegationOutcomes: [] })
          const fullMd = `${sharedValve.status(sessionID).summaryMarkdown}\n\n${renderWorkingMemoryManifest({ sessionID, filesRead, filesModified: [], activeSkills: [], delegationOutcomes: [] })}`
          return out(true, action, full ? fullMd : compact.slice(0, 880), { sessionID, filesReadCount: filesRead.length })
        }
        const fresh = sqlFiles.filter((f) => isFreshOrSliceStatus(f.stalenessStatus) && !isSliceStatus(f.stalenessStatus)).length
        const slices = sqlFiles.filter((f) => isSliceStatus(f.stalenessStatus)).length
        const stale = sqlFiles.filter((f) => !isFreshOrSliceStatus(f.stalenessStatus)).length
        const summary = [
          `## Working-Set Valve Prune (\`mode=${mode}\`, \`keepRecentSteps=${keepRecentSteps}\`) · \`${sessionID}\``,
          `- **Files Checked:** ${sqlFiles.length} (${fresh} FRESH [${slices} SLICE], ${stale} STALE)`,
        ].join("\n")
        const md = full ? `${summary}\n\n${renderWorkingMemoryManifest({ sessionID, filesRead, filesModified: [], activeSkills: [], delegationOutcomes: [] })}` : summary.slice(0, 880)
        return out(true, action, md, { sessionID, mode, keepRecentSteps, filesChecked: sqlFiles.length })
      })
    }

    const action = requireAction(tool, input.action, GOV_ACTIONS)
    let reqAnchors: string[] | undefined
    if (input.reqAnchors !== undefined) {
      if (!Array.isArray(input.reqAnchors) || input.reqAnchors.some((a) => typeof a !== "string" || a.trim().length === 0)) {
        throw new ValidationError("substrate_gov reqAnchors must be an array of non-empty strings", { field: "reqAnchors" })
      }
      reqAnchors = input.reqAnchors.map((a) => a.trim())
    }
    const govOut = withReadOnlyIndexDb(deps.indexDbPath, (roDb) =>
      dispatchGovernanceToolAction(roDb, deps.projectRoot, action, {
        scope: optString(input.scope, "scope"), receiptId: optString(input.receiptId, "receiptId"), reqAnchors,
        sessionId: optString(input.sessionID ?? input.sessionId, "sessionID"),
        activeSlice: optString(input.activeSlice, "activeSlice"), activeTicketId: optString(input.activeTicketId, "activeTicketId"),
        query: optString(input.query, "query"), codeAnchor: optString(input.codeAnchor, "codeAnchor"),
        minOccurrences: optInt(input.minOccurrences, "minOccurrences", 1), limit: optInt(input.limit, "limit", 1),
        maxTokens: optInt(input.maxTokens, "maxTokens", 1),
      }),
    )
    return out(true, action, govOut.markdown, govOut.metadata)
  }

  const handleRequest = async (rawRequest: unknown): Promise<JsonRpcResponse | null> => {
    if (!isRecord(rawRequest) || typeof rawRequest.method !== "string") {
      return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" } }
    }
    const id = rawRequest.id !== undefined ? (rawRequest.id as string | number | null) : undefined
    const isNotif = id === undefined
    const ok = (result: unknown): JsonRpcResponse | null => (isNotif ? null : { jsonrpc: "2.0", id, result })
    const fail = (code: number, message: string, data?: unknown): JsonRpcResponse | null =>
      isNotif ? null : { jsonrpc: "2.0", id, error: { code, message, ...(data !== undefined ? { data } : {}) } }

    if (rawRequest.method === "notifications/initialized" || rawRequest.method === "notifications/cancelled") {
      return ok({})
    }

    try {
      if (rawRequest.method === "initialize") {
        return ok({ protocolVersion: MCP_PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: serverName, version: serverVersion } })
      }
      if (rawRequest.method === "ping") return ok({})
      if (rawRequest.method === "tools/list") return ok({ tools: MCP_TOOL_DEFINITIONS })
      if (rawRequest.method === "tools/call") {
        if (!isRecord(rawRequest.params) || typeof rawRequest.params.name !== "string") {
          throw new ValidationError("tools/call requires params.name string", { field: "name" })
        }
        const rawArgs = rawRequest.params.arguments
        if (rawArgs !== undefined && !isRecord(rawArgs)) {
          throw new ValidationError("tools/call params.arguments must be an object", { field: "arguments" })
        }
        const dispatched = await dispatchTool(rawRequest.params.name as McpToolName, rawArgs ?? {})
        return ok({
          content: [{ type: "text", text: dispatched.markdown }],
          isError: !dispatched.ok,
          structuredContent: { ok: dispatched.ok, tool: dispatched.tool, action: dispatched.action, tokens: dispatched.tokens, metadata: dispatched.metadata },
        })
      }
      return fail(-32601, `Method not found: ${rawRequest.method}`)
    } catch (err) {
      if (err instanceof ValidationError) {
        return fail(-32602, err.message, { code: err.code, field: err.field, isError: true, ...(err.details ? { details: err.details } : {}) })
      }
      return fail(-32603, err instanceof Error ? err.message : String(err), { isError: true })
    }
  }

  return { tools: MCP_TOOL_DEFINITIONS, dispatchTool, handleRequest }
}

export function createStdioMcpHandler(handler: DaemonMcpHandler): StdioMcpHandler {
  const handleLine = async (rawLine: string): Promise<string | null> => {
    const trimmed = rawLine.trim()
    if (!trimmed) return null
    let parsed: unknown
    try { parsed = JSON.parse(trimmed) } catch {
      return JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error: invalid JSON" } })
    }
    const resp = await handler.handleRequest(parsed)
    return resp ? JSON.stringify(resp) : null
  }

  const attachStreams: StdioMcpHandler["attachStreams"] = async (input, writeLine) => {
    const decoder = new TextDecoder()
    let pending = ""
    for await (const chunk of input) {
      pending += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true })
      let idx = pending.indexOf("\n")
      while (idx !== -1) {
        const out = await handleLine(pending.slice(0, idx))
        pending = pending.slice(idx + 1)
        if (out !== null) await writeLine(out)
        idx = pending.indexOf("\n")
      }
    }
    if (pending.trim().length > 0) {
      const out = await handleLine(pending)
      if (out !== null) await writeLine(out)
    }
  }

  return { handleLine, attachStreams }
}
