import {
  ANTIGRAVITY_SPELLINGS,
  DEVIN_SPELLINGS,
  parseRegistryHarnessId,
  readFirstBoolean,
  readFirstSafeInt,
  readFirstString,
  readFirstText,
  STANDARD_SPELLINGS,
  type AcpCanonicalEvent,
  type AcpDiffContentBlock,
  type AcpFailureClass,
  type AcpFileEditEvent,
  type AcpMessageChunkPayload,
  type AcpProtocolVersion,
  type AcpSubagentSpawnEvent,
  type AcpToolCallUpdatePayload,
  type AcpToolResultEvent,
  type AcpWireFrame,
  type RegistryHarnessId,
  type UntrustedWireInitializeInfo,
  type WireDialect,
  type WireDialectContext,
  type WireDialectErrorClassification,
  type WireDialectId,
} from "../../../packages/acp-contract/index.ts"

export interface NormalizeAcpFrameOptions {
  readonly clientResolvedHarnessId: RegistryHarnessId
  readonly attachVendorDialect?: boolean
  readonly customDialects?: readonly WireDialect[]
}

export interface AcpDialectRouter {
  selectDialectId(
    clientResolvedHarnessId: RegistryHarnessId,
    untrustedWireAgentInfo?: UntrustedWireInitializeInfo,
  ): WireDialectId
  resolveDialect(
    clientResolvedHarnessId: RegistryHarnessId,
    untrustedWireAgentInfo?: UntrustedWireInitializeInfo,
  ): WireDialect
  normalizeFrame(
    frame: AcpWireFrame,
    options: Omit<NormalizeAcpFrameOptions, "customDialects">,
  ): readonly AcpCanonicalEvent[]
}

type TerminalStatus = "completed" | "failed" | "canceled"

const asRecord = (value: unknown): Readonly<Record<string, unknown>> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null

const strField = (rec: Readonly<Record<string, unknown>> | null, key: string): string | undefined =>
  rec && typeof rec[key] === "string" && rec[key].length > 0 ? rec[key] : undefined

const asTerminalStatus = (status: string | undefined): TerminalStatus | null =>
  status === "completed" || status === "failed" || status === "canceled" ? status : null

function isToolCallUpdate(update: unknown): update is AcpToolCallUpdatePayload {
  const rec = asRecord(update)
  return (
    rec !== null &&
    (rec.sessionUpdate === "tool_call" || rec.sessionUpdate === "tool_call_update") &&
    typeof rec.toolCallId === "string" &&
    typeof rec.title === "string"
  )
}

function isMessageChunk(update: unknown): update is AcpMessageChunkPayload {
  const rec = asRecord(update)
  return (
    rec !== null &&
    (rec.sessionUpdate === "user_message_chunk" ||
      rec.sessionUpdate === "agent_message_chunk" ||
      rec.sessionUpdate === "agent_thought_chunk")
  )
}

function extractDiffBlocks(update: AcpToolCallUpdatePayload): readonly AcpDiffContentBlock[] {
  if (!Array.isArray(update.content)) return []
  return update.content.filter(
    (block): block is AcpDiffContentBlock =>
      typeof block === "object" &&
      block !== null &&
      block.type === "diff" &&
      typeof block.path === "string" &&
      block.path.length > 0 &&
      typeof block.newText === "string",
  )
}

function extractChunkText(content: AcpMessageChunkPayload["content"]): string {
  if (typeof content === "string") return content
  return content && typeof content === "object" && typeof content.text === "string" ? content.text : ""
}

function mapSubagentStatus(rawStatus: string | undefined): AcpSubagentSpawnEvent["status"] {
  return rawStatus === "started" || rawStatus === "in_progress" || rawStatus === "completed" || rawStatus === "failed"
    ? rawStatus
    : undefined
}

function classifyStandardJsonRpcCode(code: number | undefined): AcpFailureClass {
  if (code === -32000) return "auth"
  if (code === -32600 || code === -32601 || code === -32602) return "invalid"
  return "unknown"
}

function classifyDevinErrorKind(kind: string): AcpFailureClass | undefined {
  const normalized = kind.replace(/[^a-z0-9]/gi, "").toLowerCase()
  if (/^(quotaexhausted|resourceexhausted|subscriptionlimitreached)$/.test(normalized)) return "quota"
  if (/^(serverrefusal|serversiderefusal|serverrefused|requestrefused|requestrefusal|refusal|refused|contentfilter)$/.test(normalized)) {
    return "refusal"
  }
  if (/^(unauthenticated|authflowerror|authexpired|expiredauthentication|credentialsexpired|authrequired)$/.test(normalized)) {
    return "auth"
  }
  if (/^(permissiondenied|invalidrequest|unsupportedrequest|unsupportedpolicy|unsupportedoperation)$/.test(normalized)) {
    return "invalid"
  }
  return undefined
}

const envelope = (
  sessionId: string,
  ctx: WireDialectContext,
  dialectId: WireDialectId,
  usedVendorRules: boolean,
  timestamp?: string,
) => ({
  sessionId,
  harnessId: ctx.harnessId,
  protocolVersion: ctx.protocolVersion,
  dialectId,
  usedVendorRules,
  ...(timestamp ? { timestamp } : {}),
})

export const standardDialect: WireDialect = {
  id: "standard",
  displayName: "Standard ACP",
  spellings: STANDARD_SPELLINGS,
}

export const devinDialect: WireDialect = {
  id: "devin",
  displayName: "Devin",
  spellings: DEVIN_SPELLINGS,
  envPreserve: /^DEVIN_/i,
  normalizeToolUpdate(frame, update, ctx) {
    const input = update.rawInput ?? {}
    const meta = update._meta ?? {}
    const inferredName = strField(meta, "cognition.ai/inferenceToolName") ?? update.title

    const metaSubagentId = readFirstString(meta, DEVIN_SPELLINGS.subagentChildIdMetaKeys ?? [])
    const startedMeta = asRecord(meta["cognition.ai/subagent_started"])
    const completedMeta = asRecord(meta["cognition.ai/subagent_completed"])
    const contextMeta = asRecord(meta["cognition.ai/subagent_context"])
    const isSubagentCall =
      Boolean(DEVIN_SPELLINGS.subagentTools?.includes(inferredName)) ||
      metaSubagentId !== undefined ||
      startedMeta !== null ||
      completedMeta !== null

    if (isSubagentCall) {
      const childSessionId =
        metaSubagentId ??
        strField(startedMeta, "agentId") ??
        strField(completedMeta, "agentId") ??
        readFirstString(input, DEVIN_SPELLINGS.subagentChildId)
      const rawParent = strField(contextMeta, "parentAgentId")
      const parentSessionId = rawParent && rawParent !== "root" ? rawParent : undefined
      const subagentType = readFirstString(input, DEVIN_SPELLINGS.subagentType) ?? strField(startedMeta, "profile")
      const title = readFirstString(input, DEVIN_SPELLINGS.description) ?? strField(startedMeta, "title") ?? update.title
      const prompt = readFirstString(input, DEVIN_SPELLINGS.prompt) ?? strField(startedMeta, "task")
      const model = readFirstString(input, DEVIN_SPELLINGS.model) ?? strField(startedMeta, "model")
      const background =
        readFirstBoolean(input, DEVIN_SPELLINGS.background ?? []) ??
        (startedMeta && typeof startedMeta.isBackground === "boolean" ? startedMeta.isBackground : undefined)
      const status = completedMeta
        ? completedMeta.success === false
          ? "failed"
          : "completed"
        : mapSubagentStatus(update.status)

      return [
        {
          ...envelope(frame.sessionId, ctx, "devin", true, frame.timestamp),
          kind: "subagent_spawn",
          toolCallId: update.toolCallId,
          ...(childSessionId ? { childSessionId } : {}),
          ...(parentSessionId ? { parentSessionId } : {}),
          ...(subagentType ? { subagentType } : {}),
          title,
          ...(prompt ? { prompt } : {}),
          ...(model ? { model } : {}),
          ...(background !== undefined ? { background } : {}),
          ...(status ? { status } : {}),
          summary: `Devin ${inferredName}${subagentType ? ` [${subagentType}]` : ""} "${title}"`,
        },
      ]
    }

    if (update.sessionUpdate === "tool_call_update" && asTerminalStatus(update.status) && update.rawOutput !== undefined) {
      return null
    }

    const toolRole = DEVIN_SPELLINGS.toolRoles?.[inferredName]
    const hasVendorCmd = typeof input.cmd === "string" && input.cmd.length > 0 && input.command === undefined
    if (!toolRole && !hasVendorCmd) return null

    const command = readFirstString(input, DEVIN_SPELLINGS.command)
    const workdir = readFirstString(input, DEVIN_SPELLINGS.workdir)
    const filePath = readFirstString(input, DEVIN_SPELLINGS.path)
    return [
      {
        ...envelope(frame.sessionId, ctx, "devin", true, frame.timestamp),
        kind: "tool_call",
        toolCallId: update.toolCallId,
        toolName: inferredName,
        ...(toolRole ? { toolRole } : { toolRole: "shell" as const }),
        ...(update.kind ? { acpKind: update.kind } : {}),
        ...(update.status ? { status: update.status } : {}),
        title: update.title,
        ...(filePath ? { filePath } : {}),
        ...(command ? { command } : {}),
        ...(workdir ? { workdir } : {}),
        summary: command ? `Devin ${inferredName}: ${command}` : `Devin ${inferredName}`,
        ...(update.rawInput ? { rawInput: update.rawInput } : {}),
      },
    ]
  },
  classifyError(frame): WireDialectErrorClassification | null {
    const data = frame.data
    if (!data) return null
    const rawKind = strField(data, "cognition.ai/errorKind")
    const retryable = typeof data["cognition.ai/retryable"] === "boolean" ? data["cognition.ai/retryable"] : undefined
    if (rawKind === undefined && retryable === undefined) return null
    const mapped = rawKind ? classifyDevinErrorKind(rawKind) : undefined
    return {
      failureClass: mapped ?? (retryable === true ? "retryable" : classifyStandardJsonRpcCode(frame.code)),
      ...(retryable !== undefined ? { retryable } : {}),
      ...(rawKind ? { rawKind } : {}),
    }
  },
}

export const antigravityDialect: WireDialect = {
  id: "antigravity",
  displayName: "Antigravity",
  spellings: ANTIGRAVITY_SPELLINGS,
  envPreserve: /^(?:AGY|ANTIGRAVITY)_/i,
  normalizeToolUpdate(frame, update, ctx) {
    const input = update.rawInput ?? {}
    const toolName = update.title

    if (ANTIGRAVITY_SPELLINGS.subagentTools?.includes(toolName)) {
      const childSessionId = readFirstString(input, ANTIGRAVITY_SPELLINGS.subagentChildId)
      const subagentType = readFirstString(input, ANTIGRAVITY_SPELLINGS.subagentType)
      const title = readFirstString(input, ANTIGRAVITY_SPELLINGS.description) ?? toolName
      const prompt = readFirstString(input, ANTIGRAVITY_SPELLINGS.prompt)
      const model = readFirstString(input, ANTIGRAVITY_SPELLINGS.model)
      const background = readFirstBoolean(input, ANTIGRAVITY_SPELLINGS.background ?? [])
      const status = mapSubagentStatus(update.status)
      return [
        {
          ...envelope(frame.sessionId, ctx, "antigravity", true, frame.timestamp),
          kind: "subagent_spawn",
          toolCallId: update.toolCallId,
          ...(childSessionId ? { childSessionId } : {}),
          ...(subagentType ? { subagentType } : {}),
          title,
          ...(prompt ? { prompt } : {}),
          ...(model ? { model } : {}),
          ...(background !== undefined ? { background } : {}),
          ...(status ? { status } : {}),
          summary: `Antigravity ${toolName}${subagentType ? ` [${subagentType}]` : ""} "${title}"`,
        },
      ]
    }

    const hasAgyEdit =
      typeof input.TargetFile === "string" ||
      typeof input.Target === "string" ||
      typeof input.TargetContent === "string" ||
      typeof input.Replacement === "string" ||
      typeof input.ReplacementContent === "string"
    if (ANTIGRAVITY_SPELLINGS.editTools?.includes(toolName) || hasAgyEdit) {
      const filePath = readFirstString(input, ANTIGRAVITY_SPELLINGS.path) ?? update.locations?.[0]?.path
      const oldText = readFirstText(input, ANTIGRAVITY_SPELLINGS.oldString)
      const newText = readFirstText(input, ANTIGRAVITY_SPELLINGS.newString)
      if (filePath && (oldText !== undefined || newText !== undefined)) {
        const replaceAll = readFirstBoolean(input, ANTIGRAVITY_SPELLINGS.replaceAll)
        return [
          {
            ...envelope(frame.sessionId, ctx, "antigravity", true, frame.timestamp),
            kind: "file_edit",
            toolCallId: update.toolCallId,
            filePath,
            oldText: oldText ?? "",
            newText: newText ?? "",
            ...(replaceAll !== undefined ? { replaceAll } : {}),
            attributionSource: "antigravity_target_replacement",
            summary: `Antigravity ${toolName} ${filePath}`,
          },
        ]
      }
    }

    const terminalStatus = asTerminalStatus(update.status)
    if (update.sessionUpdate === "tool_call_update" && terminalStatus && update.rawOutput !== undefined) {
      const outRec = asRecord(update.rawOutput)
      const output = outRec ? readFirstText(outRec, ANTIGRAVITY_SPELLINGS.output) : undefined
      const exitCode = outRec ? readFirstSafeInt(outRec, ["exitCode", "exit_code", "ExitCode"], 0) : undefined
      if (output === undefined && exitCode === undefined) return null
      const resultEvent: AcpToolResultEvent = {
        ...envelope(frame.sessionId, ctx, "antigravity", true, frame.timestamp),
        kind: "tool_result",
        toolCallId: update.toolCallId,
        toolName,
        status: terminalStatus,
        ...(output !== undefined ? { output } : {}),
        ...(exitCode !== undefined ? { exitCode } : {}),
        summary: `Antigravity ${toolName} ${terminalStatus}`,
      }
      return [resultEvent]
    }

    const toolRole = ANTIGRAVITY_SPELLINGS.toolRoles?.[toolName]
    const command = readFirstString(input, ANTIGRAVITY_SPELLINGS.command)
    const workdir = readFirstString(input, ANTIGRAVITY_SPELLINGS.workdir)
    const filePath = readFirstString(input, ANTIGRAVITY_SPELLINGS.path) ?? update.locations?.[0]?.path
    if (!toolRole && !command && !filePath) return null

    return [
      {
        ...envelope(frame.sessionId, ctx, "antigravity", true, frame.timestamp),
        kind: "tool_call",
        toolCallId: update.toolCallId,
        toolName,
        ...(toolRole ? { toolRole } : {}),
        ...(update.kind ? { acpKind: update.kind } : {}),
        ...(update.status ? { status: update.status } : {}),
        title: update.title,
        ...(filePath ? { filePath } : {}),
        ...(command ? { command } : {}),
        ...(workdir ? { workdir } : {}),
        summary: command
          ? `Antigravity ${toolName}: ${command}`
          : filePath
            ? `Antigravity ${toolName}: ${filePath}`
            : `Antigravity ${toolName}`,
        ...(update.rawInput ? { rawInput: update.rawInput } : {}),
      },
    ]
  },
}

const BUILTIN_DIALECTS: Readonly<Record<WireDialectId, WireDialect>> = {
  standard: standardDialect,
  devin: devinDialect,
  antigravity: antigravityDialect,
}

// Security invariant (agent-client-protocol@main/docs/protocol/v2/security.mdx):
// initialize.info / agentInfo is self-reported and untrusted; dialect & security
// routing MUST key strictly off client-resolved RegistryHarnessId.
export function selectDialectIdForHarness(
  clientResolvedHarnessId: RegistryHarnessId,
  _untrustedWireAgentInfo?: UntrustedWireInitializeInfo,
): WireDialectId {
  const harnessId = parseRegistryHarnessId(clientResolvedHarnessId)
  if (harnessId === "devin") return "devin"
  if (harnessId === "antigravity-acp" || harnessId === "antigravity") return "antigravity"
  return "standard"
}

export function resolveWireDialect(
  clientResolvedHarnessId: RegistryHarnessId,
  _untrustedWireAgentInfo?: UntrustedWireInitializeInfo,
  customDialects?: readonly WireDialect[],
): WireDialect {
  const dialectId = selectDialectIdForHarness(clientResolvedHarnessId)
  return customDialects?.find((dialect) => dialect.id === dialectId) ?? BUILTIN_DIALECTS[dialectId]
}

function normalizeStandardToolUpdate(
  frame: Extract<AcpWireFrame, { readonly frameKind: "session_update" }>,
  update: AcpToolCallUpdatePayload,
  ctx: WireDialectContext,
): readonly AcpCanonicalEvent[] {
  const terminalStatus = asTerminalStatus(update.status)
  if (update.sessionUpdate === "tool_call_update" && terminalStatus && update.rawOutput !== undefined) {
    const outRec = asRecord(update.rawOutput)
    const output =
      typeof update.rawOutput === "string"
        ? update.rawOutput
        : outRec
          ? readFirstText(outRec, STANDARD_SPELLINGS.output)
          : undefined
    const exitCode = outRec ? readFirstSafeInt(outRec, ["exitCode", "exit_code"], 0) : undefined
    const errorMessage = strField(outRec, "error")
    return [
      {
        ...envelope(frame.sessionId, ctx, "standard", false, frame.timestamp),
        kind: "tool_result",
        toolCallId: update.toolCallId,
        toolName: update.title,
        status: terminalStatus,
        ...(output !== undefined ? { output } : {}),
        ...(exitCode !== undefined ? { exitCode } : {}),
        ...(errorMessage ? { errorMessage } : {}),
        summary: `Tool ${update.title} ${terminalStatus}`,
      },
    ]
  }

  const input = update.rawInput ?? {}
  const filePath = readFirstString(input, STANDARD_SPELLINGS.path) ?? update.locations?.[0]?.path
  const command = readFirstString(input, STANDARD_SPELLINGS.command)
  const workdir = readFirstString(input, STANDARD_SPELLINGS.workdir)
  return [
    {
      ...envelope(frame.sessionId, ctx, "standard", false, frame.timestamp),
      kind: "tool_call",
      toolCallId: update.toolCallId,
      toolName: update.title,
      ...(update.kind ? { acpKind: update.kind } : {}),
      ...(update.status ? { status: update.status } : {}),
      title: update.title,
      ...(filePath ? { filePath } : {}),
      ...(command ? { command } : {}),
      ...(workdir ? { workdir } : {}),
      summary: command ? `Tool ${update.title}: ${command}` : `Tool ${update.title}`,
      ...(update.rawInput ? { rawInput: update.rawInput } : {}),
    },
  ]
}

export function normalizeAcpFrame(
  frame: AcpWireFrame,
  options: NormalizeAcpFrameOptions,
): readonly AcpCanonicalEvent[] {
  const harnessId = parseRegistryHarnessId(options.clientResolvedHarnessId)
  const protocolVersion: AcpProtocolVersion = frame.protocolVersion ?? "v1"
  const ctx: WireDialectContext = { harnessId, protocolVersion }
  const dialect =
    options.attachVendorDialect === false
      ? standardDialect
      : resolveWireDialect(harnessId, undefined, options.customDialects)

  switch (frame.frameKind) {
    case "session_start":
      return [
        {
          ...envelope(frame.sessionId, ctx, "standard", false, frame.timestamp),
          kind: "session_start",
          ...(frame.cwd ? { cwd: frame.cwd } : {}),
          ...(frame.model ? { model: frame.model } : {}),
          ...(frame.effort ? { effort: frame.effort } : {}),
          ...(frame.parentSessionId ? { parentSessionId: frame.parentSessionId } : {}),
          ...(frame.resumed !== undefined ? { resumed: frame.resumed } : {}),
        },
      ]

    case "session_update": {
      const update = frame.update
      if (isMessageChunk(update)) {
        return [
          {
            ...envelope(frame.sessionId, ctx, "standard", false, frame.timestamp),
            kind: "prompt_turn",
            role: update.sessionUpdate === "user_message_chunk" ? "user" : "assistant",
            text: extractChunkText(update.content),
            ...(update.sessionUpdate === "agent_thought_chunk" ? { thought: true } : {}),
          },
        ]
      }
      if (!isToolCallUpdate(update)) return []
      // Standard ACP diff blocks normalize with 0 vendor rules across all harnesses.
      const diffs = extractDiffBlocks(update)
      if (diffs.length > 0) {
        return diffs.map<AcpFileEditEvent>((diff) => ({
          ...envelope(frame.sessionId, ctx, "standard", false, frame.timestamp),
          kind: "file_edit",
          toolCallId: update.toolCallId,
          filePath: diff.path,
          oldText: diff.oldText ?? "",
          newText: diff.newText,
          attributionSource: "standard_diff",
          summary: `Edit ${diff.path} via standard ACP diff`,
        }))
      }
      const dialectEvents = dialect.normalizeToolUpdate?.(frame, update, ctx)
      return dialectEvents?.length ? dialectEvents : normalizeStandardToolUpdate(frame, update, ctx)
    }

    case "permission_request":
      return [
        {
          ...envelope(frame.sessionId, ctx, "standard", false, frame.timestamp),
          kind: "permission_request",
          requestId: frame.requestId,
          ...(frame.toolCallId ? { toolCallId: frame.toolCallId } : {}),
          title: frame.title,
          ...(frame.action ? { action: frame.action } : {}),
          ...(frame.targetPaths ? { targetPaths: frame.targetPaths } : {}),
          options: frame.options,
        },
      ]

    case "turn_complete":
      return [
        {
          ...envelope(frame.sessionId, ctx, "standard", false, frame.timestamp),
          kind: "turn_complete",
          stopReason: frame.stopReason,
          ...(frame.usage?.inputTokens !== undefined ? { inputTokens: frame.usage.inputTokens } : {}),
          ...(frame.usage?.outputTokens !== undefined ? { outputTokens: frame.usage.outputTokens } : {}),
          ...(frame.usage?.cachedReadTokens !== undefined ? { cachedReadTokens: frame.usage.cachedReadTokens } : {}),
          ...(frame.usage?.costUsd !== undefined ? { costUsd: frame.usage.costUsd } : {}),
        },
      ]

    case "error": {
      const refined = dialect.classifyError?.(frame, ctx) ?? null
      const usedVendorRules = refined !== null
      return [
        {
          ...envelope(frame.sessionId, ctx, usedVendorRules ? dialect.id : "standard", usedVendorRules, frame.timestamp),
          kind: "error",
          ...(frame.code !== undefined ? { code: frame.code } : {}),
          failureClass: refined?.failureClass ?? classifyStandardJsonRpcCode(frame.code),
          message: frame.message,
          ...(refined?.retryable !== undefined ? { retryable: refined.retryable } : {}),
          ...(refined?.rawKind ? { rawKind: refined.rawKind } : {}),
        },
      ]
    }
  }
}

export function createDialectRouter(customDialects?: readonly WireDialect[]): AcpDialectRouter {
  return {
    selectDialectId: (id, info) => selectDialectIdForHarness(id, info),
    resolveDialect: (id, info) => resolveWireDialect(id, info, customDialects),
    normalizeFrame: (frame, options) => normalizeAcpFrame(frame, { ...options, customDialects }),
  }
}
